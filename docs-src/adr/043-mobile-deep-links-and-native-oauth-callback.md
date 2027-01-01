# ADR-043: Mobile Deep Links, App Association, and the Native OAuth Callback

## Status
Accepted (2026-07-15). Revised 2026-07-28 (the Android https App Links leg is recorded as shipped,
the outstanding Android item is restated as the served certificate fingerprint, and the client-flow
attribution is corrected; see Revision below). Revised 2026-08-01 (the served Android fingerprint is
no longer a placeholder, which closes the last outstanding ADC item). Revised 2026-08-07 (the hostname
trade-off now names its three occurrences instead of calling them parameterized). Revised 2026-08-31 (the
Android manifest permission count is corrected from seven to nine, the hostname trade-off separates binary
occurrences from runbook mentions, and the shared exchange call now returns a `Result`; see Revision below).
The framework leg is fully implemented in MMCA.Common: the OAuth custom-scheme returnUrl allowlist in
`CompleteAsync`, the app-association endpoint helper `MapAppAssociationEndpoints`
(`Source/Presentation/MMCA.Common.API/Startup/Endpoints/AppAssociationEndpointExtensions.cs`, with
`AppAssociationOptions` alongside), and the MAUI `MauiExternalAuthBroker`
(`Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs`). The ADC consumer's
deep-link wave has shipped: `MMCA.ADC.UI.Web` serves the two well-known association documents through the
shared helper (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`), the Identity service allow-lists the
`atldevcon` scheme (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json`), and the native
heads register the callback: iOS carries both the custom-scheme URL type
(`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/iOS/Info.plist`) and the associated-domains entitlement
(`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/iOS/Entitlements.plist`), while Android registers the
custom-scheme `WebAuthenticatorCallbackActivity`
(`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/WebAuthenticatorCallbackActivity.cs`). Android's
`AutoVerify` https App Links intent filter is in place too, declared as a C# attribute on `MainActivity`
rather than in XML (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs`, with the public
web host constant, and the verified link handed to the framework's `PlatformDeepLinks.TryPublish` on launch
and on a new intent, which builds and shape-checks the route and publishes it to `IDeepLinkDispatcher`). The
filter claims only the deep-linkable path prefixes (`/conference/`, `/engage/`, `/happening-now`,
`/feedback/`, `/auth/oauth-complete`, `/auth/sign-in-link`), the same set the iOS `applinks` components
declare (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`), so any other page on the host stays in the
browser. The checked-in `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/AndroidManifest.xml` carries
nine `uses-permission` entries above the package-visibility `queries` block; activities and their intent
filters are attributes in code, which .NET for Android merges into the generated manifest at build time. The
SERVED fingerprint has landed as well: `AppAssociation:AndroidCertFingerprints` now carries the production
Play App Signing SHA-256 fingerprint (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json`, the single
value inside the `AppAssociation` section) in place of the former
`REPLACE_WITH_PLAY_APP_SIGNING_SHA256_FINGERPRINT` placeholder, and the helper copies that array verbatim into
the document's `sha256_cert_fingerprints`
(`Source/Presentation/MMCA.Common.API/Startup/Endpoints/AppAssociationEndpointExtensions.cs`), so the served
`assetlinks.json` names a real certificate. No other setting of that key exists in the ADC repo. MMCA.Store
adopts the app-link half of the decision (see the 2026-10-31 entry): its web head serves the association
documents through the same helper (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`) and its Android
head claims its own path prefixes
(`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/Platforms/Android/MainActivity.cs`). Store's Android app links do
not verify yet, as far as its repo shows: `AndroidCertFingerprints` falls back to an empty array (`Program.cs`)
and no Store configuration sets `AppAssociation:AndroidCertFingerprints` (the release script only instructs
adding it, `MMCA.Store/publish-android-release.ps1`), so the served `assetlinks.json` names no certificate.
For iOS the repo holds both halves: the `AppleAppId` fallback is the app's real id, team prefix included
(`Program.cs`), and the iOS head declares the associated-domains entitlement for the same host
(`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/Platforms/iOS/Entitlements.plist`). A signed device build also needs
the Associated Domains capability on the Apple app id and a matching provisioning profile, and neither that nor
a value supplied outside the repo is determinable from source. Revised 2026-09-07 (the
dispatcher rejects any route that is not app-relative, so the guard is shape-based and covers an
explicit intent that never passed an intent filter).
Revised 2026-09-11 (the ADC-side guard is corrected: no `DeepLinkRouteGuard` type exists, the Android head
calls the shared `DeepLinkDispatcher.IsAppRelativeRoute` directly; see Revision below). Revised 2026-09-25
(see Revision below). Revised 2026-10-01 (see Revision below). Revised 2026-10-06: the native completion now
round-trips a per-attempt `state` value that the shared completion page checks before exchanging the code, and
the Android App Links filter claims only the deep-linkable path prefixes; see Revision below. Revised
2026-10-07: the hostname trade-off no longer calls the `MainActivity` cutover comment a two-spot note, since
it now names the same three binary spots. Revised 2026-10-15: both platform link sets now also claim
`/engage/`, the self-service sponsor-visit and room check-in QR landing pages, so those printed codes open in
the app; see Revision below. Revised 2026-10-21: the hostname trade-off now names the architecture test that
keeps the three binary host spots in agreement and the gateway default-domain URLs also embedded in the MAUI
binary; see Revision below. Revised 2026-10-26 (see Revision below). Revised 2026-10-28 (see Revision below).
Revised 2026-10-31: the route a head builds from a link moved into the framework
(`PlatformDeepLinks.TryPublish`), and MMCA.Store adopts the decision; see Revision below. Revised 2026-12-04
(v1.332.0): the native exchange carries a proof key (RFC 7636, S256), and an exchange started without one
still redeems, so already-installed app builds keep working; see Revision below. Revised 2026-12-06: the
Status now records that MMCA.Store adopts the app-link half of the decision but serves no certificate
fingerprint or Apple team id yet, the client flow and scheme-hijack trade-off name the proof key, the
incoming-link bullet names the framework helper and the fragment, the link sets gain `/auth/sign-in-link`, and
the hostname trade-off counts eight embedded values now guarded by an architecture test; see Revision below.
Revised 2026-12-08 (see Revision below). Revised 2026-12-19: a native completion now requires an S256
`code_challenge` (in effect since v1.347.0), so a native build that starts the flow without one no longer
signs in; see Revision below. Revised 2026-12-24 (MMCA.Common v1.354.0): the native flow also carries a
second-factor code, typed on the shared completion page; see Revision (2026-12-24). Revised 2027-01-01:
MMCA.Store now names its real Apple app id and declares the iOS associated-domains entitlement, so only its
Android certificate fingerprint is missing from the repo, and the trade-off on early completion failures no
longer credits the broker with a timeout; see Revision (2027-01-01).

## Context
Three mobile flows all need a URL to leave the web world and land inside the MAUI app:

1. **Shared links and QR codes.** The share sheet and QR codes carry ordinary https web URLs. With
   Android App Links (`assetlinks.json`) and iOS Universal Links (`apple-app-site-association`),
   the OS opens those URLs in the installed app instead of the browser.
2. **Notification taps and app actions**, which are app-internal and covered by the
   `IDeepLinkDispatcher` boundary (ADR-042).
3. **External OAuth on a native head.** Google and GitHub reject OAuth inside embedded WebViews, so
   the MAUI head must run the provider flow in the system browser (`WebAuthenticator`) and needs
   the API to redirect its completion BACK to the app. Before this decision,
   `OAuthControllerBase.CompleteAsync` redirected only to the config-pinned `OAuth:UIBaseUrl`
   (`Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`), which a native app
   could not intercept.

The completion redirect design (ADR-036 lineage) has a hard security property worth preserving:
tokens never ride a redirect URL. `CompleteAsync` stashes the token pair server-side under a
single-use code and the UI exchanges it out-of-band via POST.

## Decision
- **Custom-scheme returnUrl allowlist in the framework.** `CompleteAsync` consults
  `OAuth:AllowedReturnUrlSchemes` (a config array, default empty). When the challenge's stashed
  `returnUrl` is an absolute URI whose scheme appears in the allowlist (for example
  `atldevcon://oauth-complete`), the completion redirect (and completion errors) target that URL
  instead of `OAuth:UIBaseUrl`, carrying the same single-use code plus the client's round-tripped
  `state` value when one was supplied (both targets get the same suffix:
  `Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`, the state read
  back from the challenge properties by `ReadChallengeState`, the helper).
  The allowlist check and the URL building live in
  `Source/Presentation/MMCA.Common.API/Authentication/OAuthReturnUrls.cs` (`GetAllowedMobileReturnUrl`, the allowlist read). The redirect echoes the
  client's `Uri.OriginalString` because URI normalization would append a trailing slash and native
  callback matching can be exact (`AppendQuery`, `OAuthReturnUrls.cs`, the echo).
  `http`/`https` schemes never match even if listed, so web
  destinations always flow through the pinned base URL and the allowlist cannot become an open
  redirect. An empty allowlist reproduces the previous behavior byte for byte.
- **A native completion requires a proof key.** When the completion targets an allow-listed custom
  scheme and the challenge carried no `code_challenge`, `CompleteAsync` mints no token pair and
  redirects to the native callback with `error=code_challenge_required`
  (`OAuthReturnUrls.ChallengeRefusal`, `OAuthReturnUrls.cs`, applied at
  `OAuthControllerBase.cs`). A web completion to `OAuth:UIBaseUrl` still works without one.
  A `code_challenge` that was sent but is malformed, or whose `code_challenge_method` is not `S256`
  (or is missing), is refused on native and web completions alike with `error=invalid_code_challenge`
  (`OAuthReturnUrls.cs`, the check at
  `Source/Presentation/MMCA.Common.API/Authentication/OAuthProofKey.cs`).
- **Client flow.** The MAUI head calls
  `WebAuthenticator` with
  `{gateway}/auth/oauth/{provider}?returnUrl={scheme}://oauth-complete&state=...&code_challenge=...&code_challenge_method=S256`
  and captures `code` (and the echoed `state`) from the custom-scheme callback. The broker creates
  a proof-key verifier
  (`Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs`, `CreateCodeVerifier`) and keeps it with the attempt through
  `OAuthFlowStateStore.BeginWithCodeVerifierAsync`, which returns the `state` value, so the completion can be
  bound to an attempt this device started (the `WebAuthenticator` call, the `code` read out of
  `result.Properties`, the returned `state`), then hands both to the shared `/auth/oauth-complete` page by
  navigating to it. That page owns the rest, exactly as it does on web heads: it reads the verifier kept for
  the returned `state` (`Source/Presentation/MMCA.Common.UI/Pages/Auth/OAuthComplete.razor.cs`), refuses the
  code when `OAuthFlowState.TryCompleteAsync(State)` finds no matching local attempt, and otherwise calls
  `IAuthUIService.ExchangeOAuthCodeAsync` with the code, the verifier and no second-factor code (the call is
  in `OAuthComplete.razor`), which returns `Result<AuthenticationResponse>` so the page branches on
  `result.IsSuccess` rather than on an exception. When the answer is `Authentication.TwoFactorRequired`, the
  same page asks for the code and exchanges again with it (`OAuthComplete.razor.cs`). The service's
  `ExchangeOAuthCodeAsync` (`Source/Presentation/MMCA.Common.UI/Services/Auth/AuthUIService.cs`) POSTs the
  existing anonymous `auth/oauth/exchange`, carrying the verifier as `CodeVerifier` and the typed code as
  `TwoFactorCode`, through the shared `AuthenticateAsync` helper, which stores the pair via
  `ITokenStorageService`, so the single-use-code contract lives in exactly one place. This rides behind the
  `IExternalAuthBroker` contract (ADR-042); the default broker is unavailable, which keeps the shared Login
  page on its anchor flow for web heads.
- **Association files are served by each app's UI.Web host**, not the gateway: the shared web URLs
  are UI-host URLs, and the gateway's `/.well-known` already forwards to Identity for JWKS.
  Explicit anonymous endpoints return `assetlinks.json` (with the PLAY APP SIGNING certificate
  fingerprint, not the local keystore's) and `apple-app-site-association` (team id + bundle id +
  the shared route paths). Platform side: `AutoVerify` intent filters on Android, the
  associated-domains entitlement on iOS, plus the `WebAuthenticatorCallbackActivity` /
  `CFBundleURLTypes` scheme registrations.
- **Incoming URIs reuse the ADR-042 dispatcher.** A head hands an app-link or callback URI to
  `PlatformDeepLinks.TryPublish`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Navigation/PlatformDeepLinks.cs`
  for an Android `Intent`, for an Apple `NSUrl`), which builds the route from the ENCODED
  path, query and fragment through `DeepLinkDispatcher.TryComposeRoute` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkDispatcher.cs`, applying `IsAppRelativeRoute` and `IsSafeOnceDecoded`) and publishes it to
  `IDeepLinkDispatcher` (`Publish`, guarded); because all heads share one
  Blazor route table, no mapping layer exists.

## Rationale
- Reusing the single-use-code exchange keeps the token-never-in-URL invariant identical across web
  and native; the only new surface is WHERE the code lands.
- A scheme allowlist in configuration keeps the framework generic (Store can register its own
  scheme) while defaulting closed.
- Serving association files from the UI host keeps them next to the URLs they describe and out of
  the gateway's routing table.

## Trade-offs
- The app-facing hostname is baked into store binaries (intent filters, entitlements). The apps
  currently ride the Azure Container Apps default domain, which changes if the environment is ever
  recreated and would force store resubmissions. Three places in the ADC repo put the host string
  inside the app binary: `PublicSite:BaseUrl` in the MAUI head's
  `appsettings.json` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/appsettings.json`, compiled in as an
  `EmbeddedResource` per `MMCA.ADC.UI.csproj`), a raw literal in the iOS associated-domains
  array (`Platforms/iOS/Entitlements.plist`), and the `PublicWebHost` compile-time constant that
  feeds the Android intent-filter attribute (`Platforms/Android/MainActivity.cs`). Only the first
  is read through configuration; the two native manifests take literals, because neither an
  entitlement nor an attribute argument can read config. Moving the UI host alone (for example to a
  custom domain) is therefore a three-spot edit plus a rebuild, not a setting change, and it also
needs the parity test below changed, since that test requires the gateway to share the UI host's
Container Apps environment domain (the comment at
  `MainActivity.cs` names the same three binary spots), plus the two verification commands in
  `MMCA.ADC/Docs/MobileReleaseRunbook.md`, which repeat the host but ship nothing.
  Recreating the environment touches more: the same embedded `appsettings.json` also carries the
  gateway's default-domain host in `Legal:TermsUrl`, `Legal:PrivacyUrl`,
  `Legal:DeleteAccountUrl`, `Api:ApiEndpoint` and `Mcp:ServerUrl`, so an
  environment recreation is an eight-value edit plus a rebuild. A custom domain for the UI host
  takes only the three UI-host spots off the default domain; the gateway host stays in the binary
  either way. The values inside the binary cannot drift apart silently (the two runbook commands are
  not checked by any test): in
  `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/MobileHostParityTests.cs`,
  `PublicSiteAndAppLinkHosts_AreIdentical_AndTheApiSharesTheirEnvironment` (reading
  `Api:ApiEndpoint` and `PublicSite:BaseUrl`) asserts that the `PublicWebHost` constant
  and the iOS `applinks` host equal the `PublicSite:BaseUrl` host, and that `Api:ApiEndpoint` sits
  in the same Container Apps environment, and
  `EveryAbsoluteUrlInTheEmbeddedSettings_NamesTheApiOrPublicSiteHost_OrAListedExternalHost` fails on any embedded http(s) URL whose host is neither of those two nor an
  `ExternalHosts` entry, so a cutover that misses a `Legal` or `Mcp` URL fails too. Both
  run in the architecture test tier that `MMCA.ADC.CI.slnf` builds. The same class also checks
  that the OAuth callback scheme agrees across the MAUI config, the Android callback activity, the
  iOS `Info.plist` and the Identity allowlist, and that the Android App Links prefixes
  equal the iOS `applinks` components.
- A custom-scheme URI's host and path are attacker-choosable on a device with a hostile app
  registered for the same scheme (scheme hijack). Accepted: the redirect carries only a two-minute
  single-use code (`OAuthControllerBase.cs`; five minutes for an account that still owes a second-factor
  code) plus the client's own `state` value, the exchange is
  one-shot, the completion page refuses a code that no attempt on this device started
  (`OAuthComplete.razor.cs`), and platform app-link verification does not exist for custom schemes
  anywhere. The main mitigation is the proof key: a native flow's token pair is stashed under a
  cache key bound to its S256 challenge (`OAuthControllerBase.cs`, the key built), so a captured code redeems nothing without the verifier the app kept. The proof key is
  mandatory for a native completion, so a native build that predates it is refused and
  has to be updated to sign in through a provider.
- Completion failures that occur before authentication properties exist cannot know the native
  callback and still land on the web login page, inside the system browser. The broker sets no timeout:
  the attempt stays open until it is cancelled (the user dismisses the browser, a newer attempt replaces
  it, or the platform's launch activity resumes with no callback), which `SignInAsync` in
  `MauiExternalAuthBroker.cs` turns into a failed result. The app's own login page (`Login.razor`) then
  shows its generic retry message and the user retries.

## Revision (2026-07-28)
Correction pass from an ADR audit. No decision or behavior changed; the Status section had the
Android leg backwards and the Decision section attributed the token exchange to the wrong component.

1. **The Android https App Links intent filter is present, not outstanding.** The Status section
   looked for it in `Platforms/Android/AndroidManifest.xml` and, not finding it there, called the
   leg unshipped. It is declared in code instead: an `[IntentFilter]` attribute on `MainActivity`
   with `AutoVerify = true`, `DataScheme = "https"`, and `DataHost` bound to the public web host
   constant (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs`, constant), and a verified link arrives through `OnCreate` / `OnNewIntent`, is reduced to
   path plus query, and is published to `IDeepLinkDispatcher` (inside `PublishDeepLink`; the shape check there
   arrived with the 2026-09-07 entry). The checked-in manifest carries more than package visibility as well:
   nine `uses-permission` entries sit above the `queries` block. (This entry counted seven permissions when it
   was written; the count is now nine, see the 2026-08-31 entry.)
2. **What is outstanding is the served fingerprint, not the platform registration.**
   `AppAssociation:AndroidCertFingerprints` still holds the literal
   `"REPLACE_WITH_PLAY_APP_SIGNING_SHA256_FINGERPRINT"`
   (the key now sits at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json`), and the mapper serializes that
   array straight into `sha256_cert_fingerprints`
   (`Source/Presentation/MMCA.Common.API/Startup/Endpoints/AppAssociationEndpointExtensions.cs`). No other
   setting of that key exists in the ADC repo; the only other mention is the rotation procedure in
   `MMCA.ADC/Docs/MobileReleaseRunbook.md`. Until the real Play App Signing fingerprint is supplied,
   the served document names a certificate no build carries and Android cannot auto-verify the
   filter that is already shipped. That item was closed hours later on the same day, so read it as
   the state at the time of writing; the 2026-08-01 entry below records the replacement.
3. **The completion page performs the exchange, not the broker.** The Decision's client-flow bullet
   read as if the MAUI broker POSTed the exchange and stored the tokens. The broker captures the
   code from the `WebAuthenticator` result
   (`Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs`) and then
   navigates to `/auth/oauth-complete?code=...`; `OAuthComplete.razor` calls
   `IAuthUIService.ExchangeOAuthCodeAsync`, declared at
   (`Source/Presentation/MMCA.Common.UI/Services/Auth/AuthUIService.cs`, the POST) and
   calls `ITokenStorageService.SetTokensAsync`. The net effect is what the ADR described; the
   division of labor is not, and it matters because the native path reuses the web completion page
   rather than duplicating it.
4. **Tense maintenance.** The Context statement about `CompleteAsync` redirecting only to `OAuth:UIBaseUrl` is
   now past tense, since the decision shipped: `BuildSuccessRedirectUrl` targets the allow-listed native URL
   whenever one is in play (`Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`, called
   from the success path).

## Revision (2026-08-01)
Status pass from an ADR audit. No decision and no behavior changed; the one item the previous revision left
open is closed.

1. **The served fingerprint is no longer a placeholder.**
   `AppAssociation:AndroidCertFingerprints` now holds the production Play App Signing SHA-256 fingerprint (in
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json`), set by MMCA.ADC commit `d5fd0e9` (PR #80,
   merged 2026-07-28), which landed after the previous revision was written on the same day. The mapper still
   serializes that array straight into `sha256_cert_fingerprints`
   (`Source/Presentation/MMCA.Common.API/Startup/Endpoints/AppAssociationEndpointExtensions.cs`), so the
   served `assetlinks.json` now names a real certificate and nothing in the ADC deep-link wave is outstanding.
   One companion document lags the code: the rotation procedure in `MMCA.ADC/Docs/MobileReleaseRunbook.md`
   still describes the checked-in value as a placeholder.
2. **`Program.cs` comment.** The same commit inserted a four-line comment above the `AndroidPackageName`
   assignment (explaining that the Release Android head overrides `ApplicationId`, so that is the package
   Digital Asset Links must name).

## Revision (2026-08-07)
Anchor and precision pass from an ADR audit. No decision and no behavior changed.

1. **Association block.** MMCA.ADC commit `886fa189` (PR #100, merged 2026-08-03, DataProtection plus client
   idempotency keys) inserted a line above the association block.
2. **The hostname trade-off names its three occurrences.** The bullet said every occurrence "stays
   parameterized", which reads as if the host were configurable everywhere. It is not: the string
   reaches the binary from three places and only one of them is read through configuration
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/appsettings.json`). The other two are compile-time
   literals the platforms require: `Platforms/iOS/Entitlements.plist` and the `PublicWebHost`
   constant at `Platforms/Android/MainActivity.cs`. All three ship inside the binary, so the
   resubmission cost the bullet warns about is unchanged; what changed is the description of the
   edit. The in-code comment at `MainActivity.cs` still calls the cutover a two-spot change,
   which is a documentation lag in MMCA.ADC, not a behavior difference. (This entry said "occurs
   three times in the ADC repo"; the repo has two further mentions in
   `MMCA.ADC/Docs/MobileReleaseRunbook.md`, see the 2026-08-31 entry.)

## Revision (2026-08-31)
Anchor and count pass from an ADR audit. No decision and no behavior changed.

1. **The ADC `Program.cs` association block moved again.** MMCA.ADC commit `6323a7b9` (PR #155)
   shifted it, and an ADR-043 block comment now sits above the four-line package-id comment from the
   2026-08-01 entry.
2. **The MMCA.Common exchange call returns a `Result`.** `IAuthUIService.ExchangeOAuthCodeAsync`
   returns `Result<AuthenticationResponse>`
   (`Source/Presentation/MMCA.Common.UI/Services/Auth/AuthUIService.cs`), so the shared
   completion page branches on `result.IsFailure`
   (`Source/Presentation/MMCA.Common.UI/Pages/Auth/OAuthComplete.razor`) instead of relying on
   the surrounding `try`/`catch` alone. Inside the service the POST to `auth/oauth/exchange` goes
   through the shared `AuthenticateAsync` helper (the helper itself), which is
   also where `ITokenStorageService.SetTokensAsync` is called. The division of labor the
   2026-07-28 entry corrected is unchanged: the page still owns the exchange, the broker still only
   hands over the code.
3. **The Android manifest carries nine permissions, not seven.** The 2026-07-28 count is stale:
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/AndroidManifest.xml` declares
   `ACCESS_NETWORK_STATE`, `INTERNET`, `POST_NOTIFICATIONS`, `VIBRATE`, `ACCESS_COARSE_LOCATION`,
   `ACCESS_FINE_LOCATION`, `USE_BIOMETRIC`, `RECORD_AUDIO`, and `CAMERA`, above the
   package-visibility `queries` block. The extra permissions belong to the ADR-042 and
   ADR-045 device-capability waves and touch nothing in this decision; only the count was wrong.
4. **The hostname trade-off separates binary occurrences from documentation.** The bullet said the
   host string occurs "in exactly three places in the ADC repo, and all three ship inside the app
   binary". Three places put it in the binary (`MMCA.ADC.UI/appsettings.json`, `Platforms/iOS/Entitlements.plist`, `Platforms/Android/MainActivity.cs`), which is the
   claim that carries the resubmission cost, but the repo holds two further mentions that ship
   nothing: the `curl` and Digital Asset Links verification commands in
   `MMCA.ADC/Docs/MobileReleaseRunbook.md`. A cutover has to touch those too, or the
   runbook verifies the old host.
5. **Remaining ADC notes.** The MAUI head's `appsettings.json` is compiled in as an `EmbeddedResource` at
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MMCA.ADC.UI.csproj` (the only `EmbeddedResource` in that file). The
   rotation procedure in `MMCA.ADC/Docs/MobileReleaseRunbook.md` still calls the checked-in fingerprint a
   placeholder, so that documentation lag from the 2026-08-01 entry is still open.

## Revision (2026-09-07)
The callback routing is unchanged. The boundary where a platform-supplied URI enters the app is now
validated (SEC-Common-88 / SEC-ADC-65).

`DeepLinkDispatcher.Publish`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkDispatcher.cs`)
accepts only a single-leading-slash app-relative path with no scheme, no backslash and no control
character, tested by `IsAppRelativeRoute`, which is public so a head that
wants the same check earlier can call it.

**Why the guard sits on shape rather than on the host.** An Android intent filter constrains what the
system will route to the activity from a browser, but an explicit intent naming the component
bypasses the filter entirely: any app on the device can start the activity with a URI of its
choosing. Host allow-listing at the filter is therefore not a control the app can rely on, and a
protocol-relative value such as `//attacker.example/p` is not caught by an origin check at all, since
the web view resolves it against the app origin's scheme. Checking the shape at the one point every
platform funnels through covers both. ADC's Android head publishes through that path from both
entry points (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs` on launch and on a new intent), and asks the shared rule itself before publishing, so a
hostile route is dropped silently rather than crossing a platform callback as an exception.

## Revision (2026-09-11)
Anchor and correction pass from an ADR audit. No decision and no behavior changed. One citation
pointed at a file that does not exist.

1. **There is no `DeepLinkRouteGuard` in ADC.** The 2026-09-07 entry credited the Android head with
   "its own route allow-list behind" the dispatcher, citing
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Services/DeepLinkRouteGuard.cs`. No such file exists;
   `MMCA.ADC.UI/Services/` holds `AppActionRouteMap.cs` and `AppActionsInitializer.cs` only, and
   neither guards an incoming URI. What actually guards the route is the shared shape rule, called
   directly: `PublishDeepLink` reduces the intent data to path plus query
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs`), calls
   `DeepLinkDispatcher.IsAppRelativeRoute(route)` and returns without publishing when it is false, and only then publishes. The in-code comment records why the head
   asks instead of letting `Publish` throw: this activity is exported and `MainLauncher`, so any app
   can reach it with an explicit `ACTION_VIEW` intent (the app's own widget uses that path), and a
   route arriving from a platform callback must be dropped silently. The framework rule is
   unchanged and still the single definition
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkDispatcher.cs`, enforced inside `Publish`). The correction is to the ADR's description of
   ADC, not to the decision: ADC has no second allow-list, it reuses the shared one.
2. The code references in this ADR were re-checked against the source.
3. **The ADC association block moved about ninety lines.** In
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, `GetSection("AppAssociation")` and `app.MapAppAssociationEndpoints(new AppAssociationOptions` sit under the
   ADR-043 block comment, and so do the four-line package-id comment from the 2026-08-01 entry,
   `AndroidPackageName`, `AndroidCertFingerprints`, and
   `AppleAppId` plus `AppleAppLinkComponents` (values as of this entry; see the
   2026-09-25 entry).
4. The served fingerprint is still a real Play App Signing fingerprint, not the former placeholder, and the
   Identity service's `OAuth` section has `"AllowedReturnUrlSchemes": [ "atldevcon" ]`.

## Revision (2026-09-25)
Anchor pass over the MMCA.ADC citations. No decision and no behavior changed.

1. **The ADC association block moved up six lines.** In
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, the ADR-043 block comment, `GetSection("AppAssociation")`, `app.MapAppAssociationEndpoints(new
   AppAssociationOptions`, the four-line package-id comment,
   `AndroidPackageName`, `AndroidCertFingerprints`, and `AppleAppId` plus
   `AppleAppLinkComponents` all moved.
2. **Both config sections moved.** The served fingerprint's `AppAssociation` section is at
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json`, with `AndroidCertFingerprints` and its single SHA-256 value. The Identity service's `OAuth` section is at
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json`, with
   `"AllowedReturnUrlSchemes": [ "atldevcon" ]`.
3. **The MAUI head's host string moved one line.** `PublicSite:BaseUrl` is at
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/appsettings.json`; its `EmbeddedResource` line is still
   `MMCA.ADC.UI.csproj`.
4. **The Android publish call sites.** `OnCreate` publishes at
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs` and `OnNewIntent`. The intent filter, `PublicWebHost`, `PublishDeepLink`, the
   route reduction, the shape check and the publish are unchanged, and the
   comment still calls the cutover a two-spot change.

## Revision (2026-10-01)
Anchor pass from an ADR audit. No decision and no rationale changed. The code references in this ADR were
re-checked against the source.

## Revision (2026-10-06)
Correction and anchor pass from an ADR audit. The decision is unchanged; two descriptions lagged the
code.

1. **The completion round-trips a per-attempt `state`.** The Decision said the native redirect
   carries "only the same single-use code". `BuildSuccessRedirectUrl` (now defined at
   `Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs` and called)
   appends the client's `state` to both the web and the native target. The MAUI broker
   starts that attempt through `OAuthFlowStateStore.BeginAsync`
   (`Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs`) and
   forwards the echoed value with the code, and the shared completion page refuses
   a code no local attempt matches (`Source/Presentation/MMCA.Common.UI/Pages/Auth/OAuthComplete.razor`).
   The client-flow bullet and the scheme-hijack trade-off now say so.
2. **The Android App Links filter is path-scoped.** `DataPathPrefixes` limits it to `/conference/`,
   `/happening-now`, `/feedback/` and `/auth/oauth-complete`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs`), the set the iOS
   `applinks` components declare, rather than claiming the whole host. The manifest's `queries` block also
   grew (an `IMAGE_CAPTURE` intent query).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The decision, the allowlist behavior, the two-minute
single-use code, the per-attempt `state` round trip and the path-scoped Android filter are unchanged; one ADC
comment the hostname trade-off described as stale has been corrected in the code.

1. **The `MainActivity` cutover comment names three binary spots.** The trade-off said the comment
   still described a cutover as touching two spots. It now reads "a custom-domain cutover touches
   these three binary spots ... plus the verification URLs in Docs/MobileReleaseRunbook.md"
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs`), matching the
   ADR's own count, so the trade-off no longer flags it as a documentation lag.
2. The code references in this ADR were re-checked against the source. `AppleAppLinkComponents` is still the
   same set as the Android `DataPathPrefixes`.

## Revision (2026-10-15)
The Engagement module's printed QR codes now open in the native app the way the Conference module's
codes do. Sponsor booth and room check-in codes encode `/engage/sponsors/{id}` and
`/engage/rooms/{id}` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/ConferenceRoutePaths.cs`),
a prefix neither link set claimed, so a camera scan opened the browser instead of the app.

1. **Android:** `DataPathPrefixes` now lists `/conference/`, `/engage/`, `/happening-now`,
   `/feedback/` and `/auth/oauth-complete`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs`).
2. **iOS:** `AppleAppLinkComponents` adds `/engage/*` in the same position
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`), so the served
   `apple-app-site-association` file and the Android filter still declare the same set.

Both platforms pick the change up only from a build that carries it (MAUI 1.9.8, build 98); iOS also
needs the host to serve the updated association file, which ships with the same web deploy. The
decision, the allowlist behavior and every other anchor are unchanged.

## Revision (2026-10-21)
Re-verified against current source. The decision, the allowlist behavior, the served real Play App
Signing fingerprint, the path-scoped link sets and the three binary host spots are unchanged; the hostname
trade-off gains two facts it omitted.

1. **The hostname trade-off names its enforcement and the gateway host.** An architecture test,
   `MobileHostParityTests`
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/MobileHostParityTests.cs`),
   asserts that `MainActivity.PublicWebHost` and the iOS `applinks` host equal the
   `PublicSite:BaseUrl` host and that `Api:ApiEndpoint` shares their Container Apps environment, so
   a cutover that misses one of those four spots fails the architecture test tier in
   `MMCA.ADC.CI.slnf`. The MAUI head's embedded `appsettings.json` also holds the gateway
   default-domain host in `Legal:TermsUrl`, `Legal:PrivacyUrl` and `Legal:DeleteAccountUrl`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/appsettings.json`) and
   `Api:ApiEndpoint`, which an environment recreation would change as well, making it a
   seven-value edit. The test reads only `Api:ApiEndpoint` and `PublicSite:BaseUrl`
   (`MobileHostParityTests.cs`), so a missed `Legal` URL is not caught.
2. The code references in this ADR were re-checked against the source. The served fingerprint is still a real
   one, not the placeholder, and the MAUI head's `EmbeddedResource` line is still the only one in its file.

## Revision (2026-10-26)
Re-verified against current source. The decision, the allowlist behavior, the path-scoped link sets
(the iOS `applinks` components still match the Android `DataPathPrefixes`), the three binary host
spots and the shape rule the Android head asks before publishing are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision, the allowlist behavior, the path-scoped link sets
(the iOS `applinks` components still match the Android `DataPathPrefixes`) and the served real Play App
Signing fingerprint are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-31)
The decision is unchanged. Two things moved.

1. **The route a head builds from a link is the framework's.** Each head used to turn the incoming
   link into a route by hand, and the two copies had diverged: MMCA.ADC decoded the path and dropped
   the fragment, MMCA.Store kept the encoded path, query and fragment (its guest-order and
   confirm-email tokens ride in the fragment). `PlatformDeepLinks.TryPublish`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Navigation/PlatformDeepLinks.cs`)
   now does it for both platforms: it takes the Android `Intent` (only `ACTION_VIEW`) or the Apple
   `NSUrl`, builds the route from the ENCODED path, query and fragment through
   `DeepLinkDispatcher.TryComposeRoute`, which applies `IsAppRelativeRoute`, and drops a route that
   fails the shape check instead of throwing out of the platform callback (SEC-Common-88,
   SEC-ADC-65). A head keeps only its callbacks (`OnCreate`, `OnNewIntent`, `OpenUrl`,
   `ContinueUserActivity`), each one line. The `PublishDeepLink` and route-reduction code named in the dated
   entries above no longer exists in MMCA.ADC.
2. **MMCA.Store adopts the decision.** Its App Links filter claims `/checkout/return`, `/orders/`,
   `/catalog/`, `/confirm-email` and `/reset-password` on its public web host, with a
   `casaboutique://app/...` custom scheme beside it, and its web head serves the association files
   through the same `MapAppAssociationEndpoints`. Its Stripe Checkout session returns to the
   `/checkout/return` page on that host, which the app claims (Store specification, section 3.5).

## Revision (2026-12-04)
MMCA.Common v1.332.0 (`MMCA.Common/CHANGELOG.md`). The completion code still never carries tokens;
the native flow now also binds the code to the app that started it, so a custom-scheme redirect another
app captured redeems nothing.

1. **The broker sends a challenge.** `MauiExternalAuthBroker` creates a verifier from 32 random bytes,
   base64url (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs`),
   keeps it with the attempt's `state` through `OAuthFlowStateStore.BeginWithCodeVerifierAsync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/OAuth/OAuthFlowStateStore.cs`, the attempt record) and adds `code_challenge` with `code_challenge_method=S256` to the
   challenge URL (`MauiExternalAuthBroker.cs`).
2. **The completion stashes the token pair under a key bound to the challenge**
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`; query keys).
3. **The exchange rule.** A flow whose challenge request carried a `code_challenge` redeems only with the
   matching `CodeVerifier`; a missing or wrong verifier is answered as an invalid code and leaves the code
   redeemable by its owner until it expires. A flow started without a challenge redeems with the code alone,
   and a verifier sent for it is refused the same way (`OAuthControllerBase.cs`). The exchange
   hashes a well-formed verifier (43 to 128 characters) into the cache key it looks
   up, so the two kinds of flow never meet. That is what keeps already-installed app builds,
   which start without a challenge, signing in: the web sign-in and an older native build redeem exactly as
   before.
4. **The completion page presents the verifier.** It reads the verifier kept for the returned `state`
   (`OAuthFlowStateStore.cs`) and passes it to `IAuthUIService.ExchangeOAuthCodeAsync`, whose new
   `string? codeVerifier` parameter (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/IAuthUIService.cs`)
   rides as `OAuthCodeExchangeRequest.CodeVerifier`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Requests/OAuthCodeExchangeRequest.cs`, sent at `.../Services/Auth/AuthUIService.cs`); a web flow passes `null`.

## Revision (2026-12-06)
Re-verified against current source. The decision, the allowlist behavior, the two-minute single-use
code, the per-attempt `state` round trip, the served real Play App Signing fingerprint and the
path-scoped link sets are unchanged. Four live descriptions lagged the code.

1. **MMCA.Store adopts the app-link half.** The Status still said Store did not adopt the wave,
   which contradicted the 2026-10-31 entry. Store's web head maps the association documents
   (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`) and its Android head claims its own
   prefixes (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/Platforms/Android/MainActivity.cs`). Its
   links do not verify on either platform as far as the repo shows: no Store setting supplies
   `AppAssociation:AndroidCertFingerprints`, so the fallback is an empty array (`Program.cs`),
   and the `AppleAppId` fallback is still a `TODO-apple-team-id` literal (`Program.cs`). The
   Status now says so.
2. **The client flow and the scheme-hijack trade-off name the proof key.** The Decision's URL shape
   omitted `code_challenge`, and the broker no longer calls `BeginAsync`: it creates a verifier
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs`)
   and starts the attempt with `BeginWithCodeVerifierAsync`, adding the S256 challenge. The trade-off now names the challenge-bound cache key
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`) as the main mitigation.
3. **Incoming links go through the framework helper and keep the fragment.** The Decision said a URI
   is reduced to path and query; `PlatformDeepLinks.TryPublish`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Navigation/PlatformDeepLinks.cs`) composes the route from the encoded path, query and fragment through
   `DeepLinkDispatcher.TryComposeRoute`. ADC's `MainActivity` calls it; it no longer reduces, shape-checks or publishes the route itself.
4. **Both link sets claim `/auth/sign-in-link`.** The Android `DataPathPrefixes` lists six prefixes
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs`) and the iOS
   `AppleAppLinkComponents` six entries (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`).
5. **The hostname trade-off is an eight-value edit and the binary values are guarded.** The MAUI head's embedded
   `appsettings.json` also carries the gateway host in `Mcp:ServerUrl`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/appsettings.json`). The trade-off said a missed `Legal`
   URL still passes the parity test; it no longer does:
   `EveryAbsoluteUrlInTheEmbeddedSettings_NamesTheApiOrPublicSiteHost_OrAListedExternalHost`
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/MobileHostParityTests.cs`)
   fails on any embedded URL on another host. The runbook's two verification commands stay
   unchecked, and because the parity test requires the gateway and the UI host to share one
   Container Apps environment domain, a custom domain for the UI host alone also needs
   that test changed.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision, the client flow, the proof key, the completion
page's refusal of a code no local attempt started and the scheme-hijack trade-off are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-19)
Re-verified against current source. The allowlist behavior, the client flow, the two-minute
single-use code and both link sets are unchanged. The proof key became mandatory for native
completions in MMCA.Common v1.343.0 (in effect since v1.347.0), which the live text did not say.

1. **A native completion without an S256 `code_challenge` is refused.**
   `OAuthReturnUrls.ChallengeRefusal`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/OAuthReturnUrls.cs`, the
   error code) answers `code_challenge_required` for an allow-listed custom-scheme
   completion whose challenge carried none, and `CompleteAsync` redirects with it before
   `ExternalLoginAsync` runs or a token pair is minted
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`; `MMCA.Common/UPGRADING.md`, "Native OAuth completions require PKCE"). This supersedes item 3 of the 2026-12-04 entry for native builds:
   one that starts without a challenge no longer signs in. The web sign-in, which sends no
   challenge, still redeems with the code alone, and `MauiExternalAuthBroker` already sends one
   (`MauiExternalAuthBroker.cs`). A challenge that was sent but is not a well-formed S256 one is
   refused separately, on native and web completions, with `invalid_code_challenge`
   (`OAuthReturnUrls.cs`; `OAuthControllerBase.cs`). The Decision
   now states both refusals, and the scheme-hijack trade-off the native requirement.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)
MMCA.Common v1.354.0. The callback, the allowlist, the `state` value and the proof key are unchanged.

1. **A second factor works on a native head.** An account with an enrolled second factor gets the ordinary
   callback with a single-use code. The shared page asks for the authenticator or recovery code and sends it with
   the same exchange code and verifier. The typed code travels in the body only, never in the callback address.
   The wait lasts 5 minutes and ends at the fifth wrong code
   (`Source/Presentation/MMCA.Common.API/Authentication/WaitingExternalSignIns.cs`);
   [ADR-036](036-external-oauth-login.md) owns that design.
2. **Anchors.** The page's logic moved from `OAuthComplete.razor` to `OAuthComplete.razor.cs`, except the exchange
   call, and the proof key from `OAuthControllerBase` to `OAuthProofKey`.

## Revision (2027-01-01)
Re-verified against current source. The decision, the allowlist behavior, the client flow, the proof key and
ADC's link sets are unchanged. Two live descriptions lagged the code.

1. **MMCA.Store supplies the iOS half of its app links.** The Status said the `AppleAppId` fallback was a
   placeholder. It is now the app's real id
   (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`), and the iOS head declares the
   associated-domains entitlement
   (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/Platforms/iOS/Entitlements.plist`, wired by
   `CodesignEntitlements` in `MMCA.Store.UI.csproj`) for the host the Android `PublicWebHost` constant names.
   This supersedes the Apple half of item 1 of the 2026-12-06 entry. The Android half stands:
   `AndroidCertFingerprints` still falls back to an empty array.
   `MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/AppLinks/AppAssociationTests.cs` pins both served documents.
   Whether iOS verifies the links on a device is not determinable from source.
2. **The broker has no timeout.** The last trade-off said the broker times out when a completion never reaches
   the native callback. `MauiExternalAuthBroker.SignInAsync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs`) passes
   `WebAuthenticator` only the caller's cancellation token, and `SignInWithBrokerAsync` in
   `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/Login.razor` supplies none, so that attempt ends
   when it is cancelled. The trade-off now says so.
