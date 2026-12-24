# ADR-043: Mobile Deep Links, App Association, and the Native OAuth Callback

## Status
Accepted (2026-07-15). Revised 2026-07-28 (the Android https App Links leg is recorded as shipped,
the outstanding Android item is restated as the served certificate fingerprint, and the client-flow
attribution is corrected; see Revision below). Revised 2026-08-01 (the served Android fingerprint is
no longer a placeholder, which closes the last outstanding ADC item, and one `Program.cs` anchor is
corrected). Revised 2026-08-07 (the two `Program.cs` anchors moved one line again, and the
hostname trade-off now names its three occurrences instead of calling them parameterized). Revised
2026-08-31 (anchors re-pinned across MMCA.Common and MMCA.ADC, the Android manifest permission count
is corrected from seven to nine, the hostname trade-off separates binary occurrences from runbook
mentions, and the shared exchange call now returns a `Result`; see Revision below). The
framework leg is fully implemented in MMCA.Common:
the OAuth custom-scheme returnUrl allowlist in `CompleteAsync`, the app-association endpoint helper
`MapAppAssociationEndpoints`
(`Source/Presentation/MMCA.Common.API/Startup/Endpoints/AppAssociationEndpointExtensions.cs:35`, with
`AppAssociationOptions` alongside), and the MAUI `MauiExternalAuthBroker`
(`Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs:31`). The ADC
consumer's deep-link wave has shipped: `MMCA.ADC.UI.Web` serves the two well-known association
documents through the shared helper
(`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:136`), the Identity service allow-lists the
`atldevcon` scheme (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json:86-88`, the
entry at `:87`), and
the native heads register the callback: iOS carries both the custom-scheme URL type
(`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/iOS/Info.plist:16`) and the associated-domains
entitlement (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/iOS/Entitlements.plist:11`), while
Android registers the custom-scheme `WebAuthenticatorCallbackActivity`
(`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/WebAuthenticatorCallbackActivity.cs:14`).
Android's `AutoVerify` https App Links intent filter is in place too, declared as a C# attribute on
`MainActivity` rather than in XML
(`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs:30-36`, with the public web
host constant at `:45`, and the verified link handed to the framework's `PlatformDeepLinks.TryPublish`
at `:71` on launch and `:93` on a new intent, which builds and shape-checks the route and publishes it
to `IDeepLinkDispatcher`). The filter claims only the deep-linkable path prefixes (`/conference/`,
`/engage/`, `/happening-now`, `/feedback/`, `/auth/oauth-complete`, `/auth/sign-in-link`, at `:35`),
the same set the iOS `applinks` components declare (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:145`),
so any other page on the host stays in the browser. The checked-in
`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/AndroidManifest.xml` carries nine
`uses-permission` entries (`:6-28`) above the package-visibility `queries` block (`:31-50`);
activities and their intent filters are attributes in code, which .NET for Android merges into the
generated manifest at build time. The SERVED fingerprint has landed as well:
`AppAssociation:AndroidCertFingerprints` now carries the production Play App Signing SHA-256
fingerprint (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json:109-111`, the single value at
`:110`, inside the `AppAssociation` section at `:107-113`) in place of the former
`REPLACE_WITH_PLAY_APP_SIGNING_SHA256_FINGERPRINT` placeholder, and the helper copies that array
verbatim into the document's `sha256_cert_fingerprints`
(`Source/Presentation/MMCA.Common.API/Startup/Endpoints/AppAssociationEndpointExtensions.cs:63`), so the
served `assetlinks.json` names a real certificate. No other setting of that key exists in the ADC
repo. MMCA.Store adopts the app-link half of the decision (see the 2026-10-31 entry): its web head
serves the association documents through the same helper
(`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:102`) and its Android head claims its own
path prefixes
(`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/Platforms/Android/MainActivity.cs:38`). Store's app links
do not verify yet, as far as its repo shows: `AndroidCertFingerprints` falls back to an empty array
(`Program.cs:105`) and no Store configuration sets `AppAssociation:AndroidCertFingerprints` (the
release script only instructs adding it, `MMCA.Store/publish-android-release.ps1:28`), so the served
`assetlinks.json` names no certificate, and the `AppleAppId` fallback is still a `TODO-apple-team-id`
literal (`Program.cs:106`). A value supplied outside the repo is not determinable from source.
Revised 2026-09-07 (the dispatcher rejects any route that is not app-relative, so the guard is
shape-based and covers an explicit intent that never passed an intent filter). Revised 2026-09-11
(anchors re-pinned across MMCA.Common and MMCA.ADC after `Program.cs` and `AuthUIService.cs` grew,
and the ADC-side guard is corrected: no `DeepLinkRouteGuard` type exists, the Android head calls the
shared `DeepLinkDispatcher.IsAppRelativeRoute` directly; see Revision below). Revised 2026-09-25
(MMCA.ADC anchors re-pinned: the `Program.cs` association block, both `appsettings.json` config
sections, the MAUI head's `PublicSite:BaseUrl` line and the two `MainActivity` publish call sites
moved; see Revision below). Revised 2026-10-01 (MMCA.Common anchors re-pinned; see Revision below).
Revised 2026-10-06: the native completion now round-trips a per-attempt `state` value that the shared
completion page checks before exchanging the code, and the Android App Links filter claims only the
deep-linkable path prefixes; see Revision below. Revised 2026-10-07: anchors refreshed after the v1.233.0
release, and the hostname trade-off no longer calls the `MainActivity` cutover comment a two-spot
note, since it now names the same three binary spots.
Revised 2026-10-15: both platform link sets now also claim `/engage/`, the self-service sponsor-visit
and room check-in QR landing pages, so those printed codes open in the app; see Revision below.
Revised 2026-10-21: the hostname trade-off now names the architecture test that keeps the three
binary host spots in agreement and the gateway default-domain URLs also embedded in the MAUI
binary, and two MMCA.ADC anchors are refreshed; see Revision below.
Revised 2026-10-26: anchors refreshed after the `Program.cs` association block, `MainActivity`'s
`PublishDeepLink` and the shared `DeepLinkDispatcher` grew; see Revision below.
Revised 2026-10-28: anchors refreshed after the `Program.cs` association block moved down one line;
see Revision below.
Revised 2026-10-31: the route a head builds from a link moved into the framework
(`PlatformDeepLinks.TryPublish`), and MMCA.Store adopts the decision; see Revision below.
Revised 2026-12-04 (v1.332.0): the native exchange carries a proof key (RFC 7636, S256), and an exchange
started without one still redeems, so already-installed app builds keep working; see Revision below.
Revised 2026-12-06: the Status now records that MMCA.Store adopts the app-link half of the decision
but serves no certificate fingerprint or Apple team id yet, the client flow and scheme-hijack trade-off name the proof key, the incoming-link bullet names the
framework helper and the fragment, the link sets gain `/auth/sign-in-link`, and the hostname
trade-off counts eight embedded values now guarded by an architecture test; see Revision below.
Revised 2026-12-08: anchors refreshed after `OAuthComplete.razor` grew and later releases pushed the
v1.332.0 `CHANGELOG.md` entry down; see Revision below.
Revised 2026-12-19: a native completion now requires an S256 `code_challenge` (in effect since v1.347.0), so a native
build that starts the flow without one no longer signs in, and the `OAuthReturnUrls.cs` anchors are
refreshed; see Revision below.
Revised 2026-12-24 (MMCA.Common v1.354.0): the native flow also carries a second-factor code, typed on the shared
completion page; see Revision (2026-12-24).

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
  `Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs:293-299`, the state read
  back from the challenge properties by `ReadChallengeState` at `:213`, the helper at `:283-284`).
  The allowlist check and the URL building live in
  `Source/Presentation/MMCA.Common.API/Authentication/OAuthReturnUrls.cs` (`GetAllowedMobileReturnUrl`
  at `:100`, the allowlist read at `:112`). The redirect echoes the
  client's `Uri.OriginalString` because URI normalization would append a trailing slash and native
  callback matching can be exact (`AppendQuery`, `OAuthReturnUrls.cs:120`, the echo at `:126`).
  `http`/`https` schemes never match even if listed (`:103-104`), so web
  destinations always flow through the pinned base URL and the allowlist cannot become an open
  redirect. An empty allowlist reproduces the previous behavior byte for byte.
- **A native completion requires a proof key.** When the completion targets an allow-listed custom
  scheme and the challenge carried no `code_challenge`, `CompleteAsync` mints no token pair and
  redirects to the native callback with `error=code_challenge_required`
  (`OAuthReturnUrls.ChallengeRefusal`, `OAuthReturnUrls.cs:42-50`, applied at
  `OAuthControllerBase.cs:217-221`). A web completion to `OAuth:UIBaseUrl` still works without one.
  A `code_challenge` that was sent but is malformed, or whose `code_challenge_method` is not `S256`
  (or is missing), is refused on native and web completions alike with `error=invalid_code_challenge`
  (`OAuthReturnUrls.cs:44-47`, the check at
  `Source/Presentation/MMCA.Common.API/Authentication/OAuthProofKey.cs:53-62`).
- **Client flow.** The MAUI head calls
  `WebAuthenticator` with
  `{gateway}/auth/oauth/{provider}?returnUrl={scheme}://oauth-complete&state=...&code_challenge=...&code_challenge_method=S256`
  and captures `code` (and the echoed `state`) from the custom-scheme callback. The broker creates
  a proof-key verifier
  (`Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs:90`,
  `CreateCodeVerifier` at `:173`) and keeps it with the attempt through
  `OAuthFlowStateStore.BeginWithCodeVerifierAsync` (`:91`), which returns the `state` value
  (appended at `:92-94`, the S256 challenge at `:95`), so the completion can be bound to an attempt
  this device started (the `WebAuthenticator` call at `:99-105`, the `code` read out of
  `result.Properties` at `:139`, the returned `state` at `:145`), then
  hands both to the shared `/auth/oauth-complete` page by navigating to it (`:152-153`). That page
  owns the rest, exactly as it does on web heads: it reads the verifier kept for the returned
  `state` (`Source/Presentation/MMCA.Common.UI/Pages/Auth/OAuthComplete.razor.cs:92`), refuses the code
  when `OAuthFlowState.TryCompleteAsync(State)` finds no matching local attempt (`:94`), and
  otherwise calls `IAuthUIService.ExchangeOAuthCodeAsync` with the code, the verifier and no second-factor code
  (`:102`, the call at `OAuthComplete.razor:107`), which returns
  `Result<AuthenticationResponse>` so the page branches on `result.IsSuccess` (`:108`) rather than on
  an exception. When the answer is `Authentication.TwoFactorRequired`, the same page asks for the code and
  exchanges again with it (`OAuthComplete.razor.cs:106-130`, `:137-157`). The service's `ExchangeOAuthCodeAsync`
  (`Source/Presentation/MMCA.Common.UI/Services/Auth/AuthUIService.cs:86`) POSTs the existing
  anonymous `auth/oauth/exchange`, carrying the verifier as `CodeVerifier` and the typed code as `TwoFactorCode`, through the shared
  `AuthenticateAsync` helper (`:94`, the helper itself at `:438`), which stores the pair via
  `ITokenStorageService` (`:475`), so the
  single-use-code contract lives in exactly one place. This rides behind the `IExternalAuthBroker`
  contract
  (ADR-042); the default broker is unavailable, which keeps the shared Login page on its anchor
  flow for web heads.
- **Association files are served by each app's UI.Web host**, not the gateway: the shared web URLs
  are UI-host URLs, and the gateway's `/.well-known` already forwards to Identity for JWKS.
  Explicit anonymous endpoints return `assetlinks.json` (with the PLAY APP SIGNING certificate
  fingerprint, not the local keystore's) and `apple-app-site-association` (team id + bundle id +
  the shared route paths). Platform side: `AutoVerify` intent filters on Android, the
  associated-domains entitlement on iOS, plus the `WebAuthenticatorCallbackActivity` /
  `CFBundleURLTypes` scheme registrations.
- **Incoming URIs reuse the ADR-042 dispatcher.** A head hands an app-link or callback URI to
  `PlatformDeepLinks.TryPublish`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Navigation/PlatformDeepLinks.cs:30`
  for an Android `Intent`, `:52` for an Apple `NSUrl`), which builds the route from the ENCODED
  path, query and fragment through `DeepLinkDispatcher.TryComposeRoute` (`:37`, `:60`;
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkDispatcher.cs:161`,
  applying `IsAppRelativeRoute` and `IsSafeOnceDecoded` at `:171`) and publishes it to
  `IDeepLinkDispatcher` (`Publish` at `:228`, guarded at `:232`); because all heads share one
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
  `appsettings.json` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/appsettings.json:43`, compiled in as an
  `EmbeddedResource` per `MMCA.ADC.UI.csproj:190`), a raw literal in the iOS associated-domains
  array (`Platforms/iOS/Entitlements.plist:11`), and the `PublicWebHost` compile-time constant that
  feeds the Android intent-filter attribute (`Platforms/Android/MainActivity.cs:45`). Only the first
  is read through configuration; the two native manifests take literals, because neither an
  entitlement nor an attribute argument can read config. Moving the UI host alone (for example to a
  custom domain) is therefore a three-spot edit plus a rebuild, not a setting change, and it also
needs the parity test below changed, since that test requires the gateway to share the UI host's
Container Apps environment domain (the comment at
  `MainActivity.cs:42-44` names the same three binary spots), plus the two verification commands in
  `MMCA.ADC/Docs/MobileReleaseRunbook.md:48` and `:52`, which repeat the host but ship nothing.
  Recreating the environment touches more: the same embedded `appsettings.json` also carries the
  gateway's default-domain host in `Legal:TermsUrl` (`:30`), `Legal:PrivacyUrl` (`:31`),
  `Legal:DeleteAccountUrl` (`:33`), `Api:ApiEndpoint` (`:36`) and `Mcp:ServerUrl` (`:40`), so an
  environment recreation is an eight-value edit plus a rebuild. A custom domain for the UI host
  takes only the three UI-host spots off the default domain; the gateway host stays in the binary
  either way. The values inside the binary cannot drift apart silently (the two runbook commands are
  not checked by any test): in
  `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/MobileHostParityTests.cs`,
  `PublicSiteAndAppLinkHosts_AreIdentical_AndTheApiSharesTheirEnvironment` (`:25-26`, reading
  `Api:ApiEndpoint` and `PublicSite:BaseUrl` at `:34-35`) asserts that the `PublicWebHost` constant
  and the iOS `applinks` host equal the `PublicSite:BaseUrl` host, and that `Api:ApiEndpoint` sits
  in the same Container Apps environment (`:46-50`), and
  `EveryAbsoluteUrlInTheEmbeddedSettings_NamesTheApiOrPublicSiteHost_OrAListedExternalHost`
  (`:142-158`) fails on any embedded http(s) URL whose host is neither of those two nor an
  `ExternalHosts` entry (`:78`), so a cutover that misses a `Legal` or `Mcp` URL fails too. Both
  run in the architecture test tier that `MMCA.ADC.CI.slnf:62` builds. The same class also checks
  that the OAuth callback scheme agrees across the MAUI config, the Android callback activity, the
  iOS `Info.plist` and the Identity allowlist (`:85-109`), and that the Android App Links prefixes
  equal the iOS `applinks` components (`:116-134`).
- A custom-scheme URI's host and path are attacker-choosable on a device with a hostile app
  registered for the same scheme (scheme hijack). Accepted: the redirect carries only a two-minute
  single-use code (`OAuthControllerBase.cs:84`; five minutes for an account that still owes a second-factor
  code) plus the client's own `state` value, the exchange is
  one-shot, the completion page refuses a code that no attempt on this device started
  (`OAuthComplete.razor.cs:94`), and platform app-link verification does not exist for custom schemes
  anywhere. The main mitigation is the proof key: a native flow's token pair is stashed under a
  cache key bound to its S256 challenge (`OAuthControllerBase.cs:251-263`, the key built at
  `:409-412`), so a captured code redeems nothing without the verifier the app kept. The proof key is
  mandatory for a native completion (`:217-221`), so a native build that predates it is refused and
  has to be updated to sign in through a provider.
- Completion failures that occur before authentication properties exist cannot know the native
  callback and still land on the web login page; the broker times out and the user retries.

## Revision (2026-07-28)
Correction pass from an ADR audit. No decision or behavior changed; the Status section had the
Android leg backwards and the Decision section attributed the token exchange to the wrong component.

1. **The Android https App Links intent filter is present, not outstanding.** The Status section
   looked for it in `Platforms/Android/AndroidManifest.xml` and, not finding it there, called the
   leg unshipped. It is declared in code instead: an `[IntentFilter]` attribute on `MainActivity`
   with `AutoVerify = true`, `DataScheme = "https"`, and `DataHost` bound to the public web host
   constant (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs:26-31`,
   constant at `:39`), and a verified link arrives through `OnCreate` / `OnNewIntent`, is reduced to
   path plus query, and is published to `IDeepLinkDispatcher` (`:78` and `:97`, inside
   `PublishDeepLink` at `:65-98`; the shape check between them arrived with the 2026-09-07 entry).
   The checked-in manifest
   carries more than package visibility as well: nine `uses-permission` entries (`:4-26`) sit above
   the `queries` block (`:29-42`). (This entry counted seven permissions when it was written; the
   count is now nine, see the 2026-08-31 entry.)
2. **What is outstanding is the served fingerprint, not the platform registration.**
   `AppAssociation:AndroidCertFingerprints` still holds the literal
   `"REPLACE_WITH_PLAY_APP_SIGNING_SHA256_FINGERPRINT"`
   (the key now sits at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json:64`), and the mapper serializes that
   array straight into `sha256_cert_fingerprints`
   (`Source/Presentation/MMCA.Common.API/Startup/Endpoints/AppAssociationEndpointExtensions.cs:63`). No other
   setting of that key exists in the ADC repo; the only other mention is the rotation procedure in
   `MMCA.ADC/Docs/MobileReleaseRunbook.md`. Until the real Play App Signing fingerprint is supplied,
   the served document names a certificate no build carries and Android cannot auto-verify the
   filter that is already shipped. That item was closed hours later on the same day, so read it as
   the state at the time of writing; the 2026-08-01 entry below records the replacement.
3. **The completion page performs the exchange, not the broker.** The Decision's client-flow bullet
   read as if the MAUI broker POSTed the exchange and stored the tokens. The broker captures the
   code from the `WebAuthenticator` result
   (`Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs:84`) and then
   navigates to `/auth/oauth-complete?code=...` (`:97-98`); `OAuthComplete.razor:84` calls
   `IAuthUIService.ExchangeOAuthCodeAsync`, declared at
   (`Source/Presentation/MMCA.Common.UI/Services/Auth/AuthUIService.cs:76`, the POST at `:84`) and
   calls `ITokenStorageService.SetTokensAsync` (`:300`). The net effect is what the ADR described; the
   division of labor is not, and it matters because the native path reuses the web completion page
   rather than duplicating it.
4. **Anchor and tense maintenance.** `MapAppAssociationEndpoints` is called at
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:178` (the previously cited `:162` pointed at
   the `AndroidCertFingerprints` line inside the options initializer, which now sits at `:185`; see
   the 2026-08-01, 2026-08-07, and 2026-08-31 entries). The Context statement about
   `CompleteAsync` redirecting only to `OAuth:UIBaseUrl` is now past tense, since the decision
   shipped: `BuildSuccessRedirectUrl` targets the allow-listed native URL whenever one is in play
   (`Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs:154`, called from
   the success path at `:145`).

## Revision (2026-08-01)
Status pass from an ADR audit. No decision and no behavior changed; the one item the previous
revision left open is closed, and the anchor that revision itself introduced had already moved.

1. **The served fingerprint is no longer a placeholder.**
   `AppAssociation:AndroidCertFingerprints` now holds the production Play App Signing SHA-256
   fingerprint (now `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json:64-66`), set by MMCA.ADC
   commit `d5fd0e9` (PR #80, merged 2026-07-28), which landed after the previous revision was
   written on the same day. The mapper still serializes that array straight into
   `sha256_cert_fingerprints`
   (`Source/Presentation/MMCA.Common.API/Startup/Endpoints/AppAssociationEndpointExtensions.cs:63`), so the
   served `assetlinks.json` now names a real certificate and nothing in the ADC deep-link wave is
   outstanding. One companion document lags the code: the rotation procedure in
   `MMCA.ADC/Docs/MobileReleaseRunbook.md:32` still describes the checked-in value as a placeholder.
2. **`Program.cs` anchor correction.** The same commit inserted a four-line comment above the
   `AndroidPackageName` assignment (explaining that the Release Android head overrides
   `ApplicationId`, so that is the package Digital Asset Links must name), which pushed the options
   initializer down. `AndroidCertFingerprints` is at
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:185`, not `:162`, and the
   `MapAppAssociationEndpoints` call site is at `:178`. (Both anchors sat at `:167` and `:160` when
   this entry was written; later commits shifted them twice, see the 2026-08-07 and 2026-08-31
   entries.)

## Revision (2026-08-07)
Anchor and precision pass from an ADR audit. No decision and no behavior changed.

1. **The two `Program.cs` anchors moved one line.** MMCA.ADC commit `886fa189` (PR #100, merged
   2026-08-03, DataProtection plus client idempotency keys) inserted a line above the association
   block. `app.MapAppAssociationEndpoints(new AppAssociationOptions` moved to
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:169` (`:168` being the preceding
   `GetSection("AppAssociation")` line), with `AndroidCertFingerprints` at `:176`,
   `AndroidPackageName` at `:175` and the four-line comment from the 2026-08-01 entry at `:171-174`.
   Every citation of those two anchors is updated above, the ones inside the earlier revisions
   included. (Those are the values as of this entry; a further commit shifted the block again, see
   the 2026-08-31 entry.)
2. **The hostname trade-off names its three occurrences.** The bullet said every occurrence "stays
   parameterized", which reads as if the host were configurable everywhere. It is not: the string
   reaches the binary from three places and only one of them is read through configuration
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/appsettings.json:23`). The other two are compile-time
   literals the platforms require: `Platforms/iOS/Entitlements.plist:11` and the `PublicWebHost`
   constant at `Platforms/Android/MainActivity.cs:39`. All three ship inside the binary, so the
   resubmission cost the bullet warns about is unchanged; what changed is the description of the
   edit. The in-code comment at `MainActivity.cs:37-38` still calls the cutover a two-spot change,
   which is a documentation lag in MMCA.ADC, not a behavior difference. (This entry said "occurs
   three times in the ADC repo"; the repo has two further mentions in
   `MMCA.ADC/Docs/MobileReleaseRunbook.md`, see the 2026-08-31 entry.)

## Revision (2026-08-31)
Anchor and count pass from an ADR audit. No decision and no behavior changed.

1. **The ADC `Program.cs` association block moved again.** MMCA.ADC commit `6323a7b9` (PR #155)
   shifted it nine lines: `app.MapAppAssociationEndpoints(new AppAssociationOptions` is at
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:181`, the preceding
   `GetSection("AppAssociation")` line at `:180`, `AndroidPackageName` at `:187`,
   `AndroidCertFingerprints` at `:188`, and the Apple `applinks` components at `:190`; the four-line
   package-id comment from the 2026-08-01 entry is at `:183-186`, above which `:174-179` is now an
   ADR-043 block comment. Every citation of those anchors is updated above.
2. **The MMCA.Common exchange call returns a `Result`.** `IAuthUIService.ExchangeOAuthCodeAsync`
   returns `Result<AuthenticationResponse>`
   (`Source/Presentation/MMCA.Common.UI/Services/Auth/AuthUIService.cs:76`), so the shared
   completion page branches on `result.IsFailure`
   (`Source/Presentation/MMCA.Common.UI/Pages/Auth/OAuthComplete.razor:84-85`) instead of relying on
   the surrounding `try`/`catch` alone. Inside the service the POST to `auth/oauth/exchange` goes
   through the shared `AuthenticateAsync` helper (`:84`, the helper itself at `:272`), which is
   also where `ITokenStorageService.SetTokensAsync` is called (`:300`). The division of labor the
   2026-07-28 entry corrected is unchanged: the page still owns the exchange, the broker still only
   hands over the code.
3. **The Android manifest carries nine permissions, not seven.** The 2026-07-28 count is stale:
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/AndroidManifest.xml:4-26` declares
   `ACCESS_NETWORK_STATE`, `INTERNET`, `POST_NOTIFICATIONS`, `VIBRATE`, `ACCESS_COARSE_LOCATION`,
   `ACCESS_FINE_LOCATION`, `USE_BIOMETRIC`, `RECORD_AUDIO`, and `CAMERA`, above the
   package-visibility `queries` block at `:29-42`. The extra permissions belong to the ADR-042 and
   ADR-045 device-capability waves and touch nothing in this decision; only the count was wrong.
4. **The hostname trade-off separates binary occurrences from documentation.** The bullet said the
   host string occurs "in exactly three places in the ADC repo, and all three ship inside the app
   binary". Three places put it in the binary (`MMCA.ADC.UI/appsettings.json:23`,
   `Platforms/iOS/Entitlements.plist:11`, `Platforms/Android/MainActivity.cs:39`), which is the
   claim that carries the resubmission cost, but the repo holds two further mentions that ship
   nothing: the `curl` and Digital Asset Links verification commands in
   `MMCA.ADC/Docs/MobileReleaseRunbook.md:48` and `:52`. A cutover has to touch those too, or the
   runbook verifies the old host.
5. **Remaining ADC anchor drift.** The MAUI head's `appsettings.json` is compiled in as an
   `EmbeddedResource` at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MMCA.ADC.UI.csproj:130` (the only
   `EmbeddedResource` in that file), the Identity service's OAuth allowlist section is at
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json:83-85` with the `atldevcon`
   entry at `:84`, the served fingerprint key is at
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json:64-66`, the Android intent filter is
   at `Platforms/Android/MainActivity.cs:26-31` with `PublishDeepLink` at `:65-98`, and
   `BuildSuccessRedirectUrl` is defined at
   `Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs:154` and called at
   `:145`. The rotation procedure in `MMCA.ADC/Docs/MobileReleaseRunbook.md:32` still calls the
   checked-in fingerprint a placeholder, so that documentation lag from the 2026-08-01 entry is
   still open.

## Revision (2026-09-07)
The callback routing is unchanged. The boundary where a platform-supplied URI enters the app is now
validated (SEC-Common-88 / SEC-ADC-65).

`DeepLinkDispatcher.Publish`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkDispatcher.cs:100`)
accepts only a single-leading-slash app-relative path with no scheme, no backslash and no control
character, tested by `IsAppRelativeRoute` (`:45`, applied at `:104`), which is public so a head that
wants the same check earlier can call it.

**Why the guard sits on shape rather than on the host.** An Android intent filter constrains what the
system will route to the activity from a browser, but an explicit intent naming the component
bypasses the filter entirely: any app on the device can start the activity with a URI of its
choosing. Host allow-listing at the filter is therefore not a control the app can rely on, and a
protocol-relative value such as `//attacker.example/p` is not caught by an origin check at all, since
the web view resolves it against the app origin's scheme. Checking the shape at the one point every
platform funnels through covers both. ADC's Android head publishes through that path from both
entry points (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs:45` on launch
and `:62` on a new intent), and asks the shared rule itself before publishing (`:92`), so a
hostile route is dropped silently rather than crossing a platform callback as an exception.

## Revision (2026-09-11)
Anchor and correction pass from an ADR audit. No decision and no behavior changed. One citation
pointed at a file that does not exist.

1. **There is no `DeepLinkRouteGuard` in ADC.** The 2026-09-07 entry credited the Android head with
   "its own route allow-list behind" the dispatcher, citing
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Services/DeepLinkRouteGuard.cs:34`. No such file exists;
   `MMCA.ADC.UI/Services/` holds `AppActionRouteMap.cs` and `AppActionsInitializer.cs` only, and
   neither guards an incoming URI. What actually guards the route is the shared shape rule, called
   directly: `PublishDeepLink` reduces the intent data to path plus query
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs:78`), calls
   `DeepLinkDispatcher.IsAppRelativeRoute(route)` and returns without publishing when it is false
   (`:92-95`), and only then publishes (`:97`). The in-code comment at `:80-91` records why the head
   asks instead of letting `Publish` throw: this activity is exported and `MainLauncher`, so any app
   can reach it with an explicit `ACTION_VIEW` intent (the app's own widget uses that path), and a
   route arriving from a platform callback must be dropped silently. The framework rule is
   unchanged and still the single definition
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkDispatcher.cs:45`,
   enforced inside `Publish` at `:100` and `:104`). The correction is to the ADR's description of
   ADC, not to the decision: ADC has no second allow-list, it reuses the shared one.
2. **MMCA.Common anchors moved.** `ExchangeOAuthCodeAsync` is declared at
   `Source/Presentation/MMCA.Common.UI/Services/Auth/AuthUIService.cs:76`, its POST to
   `auth/oauth/exchange` is at `:84`, the private `AuthenticateAsync` helper at `:272` and
   `ITokenStorageService.SetTokensAsync` at `:300`. The completion page calls the service at
   `Source/Presentation/MMCA.Common.UI/Pages/Auth/OAuthComplete.razor:84` and branches at `:85`. In
   the MAUI broker the `WebAuthenticator` call is at
   `Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs:75-81`, the
   `code` is read from `result.Properties` at `:84`, the navigation to `/auth/oauth-complete` at
   `:97-98`, and the class declaration at `:20`. `BuildSuccessRedirectUrl` is defined at
   `Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs:154` and called at
   `:145`. Every citation of these is updated above, the ones inside the earlier revisions included.
3. **The ADC association block moved about ninety lines.** In
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, `GetSection("AppAssociation")` is at
   `:272` and `app.MapAppAssociationEndpoints(new AppAssociationOptions` at `:273`, under the
   ADR-043 block comment at `:266-271`; the four-line package-id comment from the 2026-08-01 entry
   is at `:275-278`, `AndroidPackageName` at `:279`, `AndroidCertFingerprints` at `:280`, and
   `AppleAppId` plus `AppleAppLinkComponents` at `:281-282` (values as of this entry; see the
   2026-09-25 entry).
4. **Two ADC config anchors moved** (values as of this entry; see the 2026-09-25 entry). The served fingerprint sits in the `AppAssociation` section at
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json:50-56`, with
   `AndroidCertFingerprints` at `:52-54` and its single SHA-256 value at `:53`; it is still a real
   Play App Signing fingerprint, not the former placeholder. The Identity service's `OAuth` section
   is at `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json:79-81`, with
   `"AllowedReturnUrlSchemes": [ "atldevcon" ]` at `:80`.

## Revision (2026-09-25)
Anchor pass over the MMCA.ADC citations. No decision and no behavior changed.

1. **The ADC association block moved up six lines.** In
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, the ADR-043 block comment is at
   `:260-265`, `GetSection("AppAssociation")` at `:266`, `app.MapAppAssociationEndpoints(new
   AppAssociationOptions` at `:267`, the four-line package-id comment at `:269-272`,
   `AndroidPackageName` at `:273`, `AndroidCertFingerprints` at `:274`, and `AppleAppId` plus
   `AppleAppLinkComponents` at `:275-276`.
2. **Both config sections moved.** The served fingerprint's `AppAssociation` section is at
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json:62-68`, with `AndroidCertFingerprints`
   at `:64-66` and its single SHA-256 value at `:65`. The Identity service's `OAuth` section is at
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json:83-85`, with
   `"AllowedReturnUrlSchemes": [ "atldevcon" ]` at `:84`.
3. **The MAUI head's host string moved one line.** `PublicSite:BaseUrl` is at
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/appsettings.json:23`; its `EmbeddedResource` line is still
   `MMCA.ADC.UI.csproj:130`.
4. **The Android publish call sites.** `OnCreate` publishes at
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs:45` and `OnNewIntent` at
   `:62`. The intent filter (`:26-31`), `PublicWebHost` (`:39`), `PublishDeepLink` (`:65-98`), the
   route reduction (`:78`), the shape check (`:92-95`) and the publish (`:97`) are unchanged, and the
   comment at `:37-38` still calls the cutover a two-spot change.

Every current-state citation of these anchors is updated above; the dated "moved" entries keep the
values they recorded.

## Revision (2026-10-01)
Anchor pass from an ADR audit. No decision and no rationale changed. In the Decision's client-flow
bullet the completion page now calls the service at
`Source/Presentation/MMCA.Common.UI/Pages/Auth/OAuthComplete.razor:86` and branches on
`result.IsFailure` at `:87`, and in
`Source/Presentation/MMCA.Common.UI/Services/Auth/AuthUIService.cs` the private
`AuthenticateAsync` helper is declared at `:266` with the `ITokenStorageService.SetTokensAsync` call
at `:294`. In the hostname trade-off the MAUI head's `EmbeddedResource` line is
`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MMCA.ADC.UI.csproj:134`. The shared shape rule cited only by
the earlier revisions has moved too: `DeepLinkDispatcher.IsAppRelativeRoute` is at
`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkDispatcher.cs:49`,
`Publish` at `:104`, and the guard applied inside it at `:108`.

## Revision (2026-10-06)
Correction and anchor pass from an ADR audit. The decision is unchanged; two descriptions lagged the
code.

1. **The completion round-trips a per-attempt `state`.** The Decision said the native redirect
   carries "only the same single-use code". `BuildSuccessRedirectUrl` (now defined at
   `Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs:163` and called at `:154`)
   appends the client's `state` to both the web and the native target (`:170-176`). The MAUI broker
   starts that attempt through `OAuthFlowStateStore.BeginAsync`
   (`Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs:66`) and
   forwards the echoed value with the code (`:90`, `:94-98`), and the shared completion page refuses
   a code no local attempt matches (`Source/Presentation/MMCA.Common.UI/Pages/Auth/OAuthComplete.razor:75`).
   The client-flow bullet and the scheme-hijack trade-off now say so.
2. **The Android App Links filter is path-scoped.** `DataPathPrefixes` limits it to `/conference/`,
   `/happening-now`, `/feedback/` and `/auth/oauth-complete`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs:34`), the set the iOS
   `applinks` components declare, rather than claiming the whole host. The manifest's `queries` block
   also grew to `:29-48` (an `IMAGE_CAPTURE` intent query at `:45-47`).
3. **Anchors re-verified against current source.** In ADC: the `Program.cs` association block
   (comment `:286-291`, `GetSection` `:292`, `MapAppAssociationEndpoints` `:293`, package-id comment
   `:295-298`, `AndroidPackageName` `:299`, `AndroidCertFingerprints` `:300`, `AppleAppId` `:301`,
   `AppleAppLinkComponents` `:302`), both `appsettings.json` sections, `PublicSite:BaseUrl`
   (`MMCA.ADC.UI/appsettings.json:33`) and every `MainActivity` anchor (`PublicWebHost` `:43`,
   `OnCreate` publish `:49`, `OnNewIntent` publish `:66`, `PublishDeepLink` `:69-102`, the two-spot
   comment `:41-42`); in Common, `AuthUIService`'s helper (`:275`) and `SetTokensAsync` (`:303`).
   Every live citation above is updated; the dated entries keep the values they recorded.

## Revision (2026-10-07)
Re-verified against current source. The decision, the allowlist behavior, the two-minute
single-use code, the per-attempt `state` round trip and the path-scoped Android filter are
unchanged; MMCA.Common and MMCA.ADC anchors moved, and one ADC comment the hostname trade-off
described as stale has been corrected in the code.

1. **The `MainActivity` cutover comment names three binary spots.** The trade-off said the comment
   still described a cutover as touching two spots. It now reads "a custom-domain cutover touches
   these three binary spots ... plus the verification URLs in Docs/MobileReleaseRunbook.md"
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs:41-43`), matching the
   ADR's own count, so the trade-off no longer flags it as a documentation lag.
2. **Anchors re-verified against current source:** in Common,
   `Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`:
   `OAuthExchangeCodeLifetime` (two minutes) `:75`, `ReadChallengeState` call `:163` and helper
   `:199-200`, `BuildSuccessRedirectUrl` defined `:202` and called `:193`, the shared `stateSuffix`
   and both targets `:209-215`, the http/https rejection `:375-376`, `AppendQuery`'s
   `OriginalString` echo `:388-394`, and `clientState` stashed by `ChallengeProvider` at `:409`;
   `Source/Presentation/MMCA.Common.UI/Services/Auth/AuthUIService.cs`: `ExchangeOAuthCodeAsync`
   `:76`, its POST `:84`, the `AuthenticateAsync` helper `:294`, `SetTokensAsync` `:322`. In ADC,
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`: ADR-043 block comment `:289-294`,
   `GetSection("AppAssociation")` `:295`, `MapAppAssociationEndpoints` `:296`, package-id comment
   `:298-301`, `AndroidPackageName` `:302`, `AndroidCertFingerprints` `:303`, `AppleAppId` `:304`,
   `AppleAppLinkComponents` `:305` (still the same set as the Android `DataPathPrefixes`);
   `Platforms/Android/MainActivity.cs`: intent filter `:29-35` with `DataPathPrefixes` `:34` and
   `AutoVerify` `:35`, `PublicWebHost` `:44`, `OnCreate` publish `:50`, `OnNewIntent` publish `:67`,
   `PublishDeepLink` `:70-103`, route reduction `:83`, shape check `:97-100`, publish `:102`. Every
   live citation above is updated; the dated entries keep the values they recorded.

## Revision (2026-10-15)
The Engagement module's printed QR codes now open in the native app the way the Conference module's
codes do. Sponsor booth and room check-in codes encode `/engage/sponsors/{id}` and
`/engage/rooms/{id}` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/ConferenceRoutePaths.cs:64-65`),
a prefix neither link set claimed, so a camera scan opened the browser instead of the app.

1. **Android:** `DataPathPrefixes` now lists `/conference/`, `/engage/`, `/happening-now`,
   `/feedback/` and `/auth/oauth-complete`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs:34`).
2. **iOS:** `AppleAppLinkComponents` adds `/engage/*` in the same position
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:305`), so the served
   `apple-app-site-association` file and the Android filter still declare the same set.

Both platforms pick the change up only from a build that carries it (MAUI 1.9.8, build 98); iOS also
needs the host to serve the updated association file, which ships with the same web deploy. The
decision, the allowlist behavior and every other anchor are unchanged.

## Revision (2026-10-21)
Re-verified against current source. The decision, the allowlist behavior, the served real Play App
Signing fingerprint, the path-scoped link sets and the three binary host spots are unchanged; the
hostname trade-off gains two facts it omitted, and two MMCA.ADC anchors moved.

1. **The hostname trade-off names its enforcement and the gateway host.** An architecture test,
   `MobileHostParityTests`
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/MobileHostParityTests.cs:25`),
   asserts that `MainActivity.PublicWebHost` and the iOS `applinks` host equal the
   `PublicSite:BaseUrl` host and that `Api:ApiEndpoint` shares their Container Apps environment, so
   a cutover that misses one of those four spots fails the architecture test tier in
   `MMCA.ADC.CI.slnf:59`. The MAUI head's embedded `appsettings.json` also holds the gateway
   default-domain host in `Legal:TermsUrl`, `Legal:PrivacyUrl` and `Legal:DeleteAccountUrl`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/appsettings.json:24`, `:25` and `:27`) and
   `Api:ApiEndpoint` (`:30`), which an environment recreation would change as well, making it a
   seven-value edit. The test reads only `Api:ApiEndpoint` and `PublicSite:BaseUrl`
   (`MobileHostParityTests.cs:33-34`), so a missed `Legal` URL is not caught.
2. **Anchors re-verified against current source:** the served fingerprint's `AppAssociation`
   section is at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json:90-96`, with
   `AndroidCertFingerprints` at `:92-94` and its single SHA-256 value at `:93` (still a real
   fingerprint, not the placeholder); the MAUI head's `EmbeddedResource` line is
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MMCA.ADC.UI.csproj:139` (still the only one in the file);
   `PublicSite:BaseUrl` is still `MMCA.ADC.UI/appsettings.json:33` and the `MainActivity` cutover
   comment still `:41-43` with `PublicWebHost` at `:44`. Every live citation above is updated; the
   dated entries keep the values they recorded.

## Revision (2026-10-26)
Re-verified against current source. The decision, the allowlist behavior, the path-scoped link sets
(the iOS `applinks` components still match the Android `DataPathPrefixes`), the three binary host
spots and the shape rule the Android head asks before publishing are unchanged; MMCA.ADC and
MMCA.Common anchors moved.

1. **Anchors re-verified against current source:** in ADC,
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`: ADR-043 block comment `:295-300`,
   `GetSection("AppAssociation")` `:301`, `MapAppAssociationEndpoints` `:302`, package-id comment
   `:304-307`, `AndroidPackageName` `:308`, `AndroidCertFingerprints` `:309`, `AppleAppId` `:310`,
   `AppleAppLinkComponents` `:311` (`/conference/*`, `/engage/*`, `/happening-now`, `/feedback/*`,
   `/auth/oauth-complete*`); `Platforms/Android/MainActivity.cs`: intent filter `:29-35` with
   `DataPathPrefixes` `:34` and `AutoVerify` `:35`, cutover comment `:41-43`, `PublicWebHost` `:44`,
   `OnCreate` publish `:56`, `OnNewIntent` publish `:78`, `PublishDeepLink` `:81-114`, route
   reduction `:94`, shape check `:108-111`, publish `:113`. In Common,
   `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkDispatcher.cs`:
   class `:22`, `IsAppRelativeRoute` `:113`, `Publish` `:168` with the guard inside it at `:172`.
   Every live citation above is updated; the dated entries keep the values they recorded.

## Revision (2026-10-28)
Re-verified against current source. The decision, the allowlist behavior, the path-scoped link sets
(the iOS `applinks` components still match the Android `DataPathPrefixes`), the served real Play App
Signing fingerprint and every `MainActivity` and `appsettings.json` anchor are unchanged; only the
MMCA.ADC `Program.cs` association block moved, down one line.

1. **Anchors re-verified against current source:** in ADC,
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`: ADR-043 block comment `:296-301`,
   `GetSection("AppAssociation")` `:302`, `MapAppAssociationEndpoints` `:303`, package-id comment
   `:305-308`, `AndroidPackageName` `:309`, `AndroidCertFingerprints` `:310`, `AppleAppId` `:311`,
   `AppleAppLinkComponents` `:312` (`/conference/*`, `/engage/*`, `/happening-now`, `/feedback/*`,
   `/auth/oauth-complete*`). Still current: `Platforms/Android/MainActivity.cs` `DataPathPrefixes`
   `:34`, `PublicWebHost` `:44`, route reduction `:94`, shape check `:108`, publish `:113`;
   `MMCA.ADC.UI.Web/appsettings.json` `AppAssociation` `:90` with `AndroidCertFingerprints` `:92-94`;
   `MMCA.ADC.Identity.Service/appsettings.json` `OAuth` `:89-91` with the `atldevcon` entry at `:90`.
   Every live citation above is updated; the dated entries keep the values they recorded.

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
   `ContinueUserActivity`), each one line. The `PublishDeepLink` and route-reduction anchors in the
   dated entries above no longer exist in MMCA.ADC; those entries keep the values they recorded.
2. **MMCA.Store adopts the decision.** Its App Links filter claims `/checkout/return`, `/orders/`,
   `/catalog/`, `/confirm-email` and `/reset-password` on its public web host, with a
   `casaboutique://app/...` custom scheme beside it, and its web head serves the association files
   through the same `MapAppAssociationEndpoints`. Its Stripe Checkout session returns to the
   `/checkout/return` page on that host, which the app claims (Store specification, section 3.5).

## Revision (2026-12-04)
MMCA.Common v1.332.0 (`MMCA.Common/CHANGELOG.md:19`, `:27`). The completion code still never carries tokens;
the native flow now also binds the code to the app that started it, so a custom-scheme redirect another
app captured redeems nothing.

1. **The broker sends a challenge.** `MauiExternalAuthBroker` creates a verifier from 32 random bytes,
   base64url (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs:173`),
   keeps it with the attempt's `state` through `OAuthFlowStateStore.BeginWithCodeVerifierAsync`
   (`:90-91`; `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/OAuth/OAuthFlowStateStore.cs:70`,
   the attempt record at `:172`) and adds `code_challenge` with `code_challenge_method=S256` to the
   challenge URL (`MauiExternalAuthBroker.cs:95`).
2. **The completion stashes the token pair under a key bound to the challenge**
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs:258-262`; query keys
   at `:79-80`).
3. **The exchange rule.** A flow whose challenge request carried a `code_challenge` redeems only with the
   matching `CodeVerifier`; a missing or wrong verifier is answered as an invalid code and leaves the code
   redeemable by its owner until it expires. A flow started without a challenge redeems with the code alone,
   and a verifier sent for it is refused the same way (`OAuthControllerBase.cs:299-303`). The exchange
   hashes a well-formed verifier (43 to 128 characters, `:93-94`, `:389-390`) into the cache key it looks
   up (`:328-338`), so the two kinds of flow never meet. That is what keeps already-installed app builds,
   which start without a challenge, signing in: the web sign-in and an older native build redeem exactly as
   before.
4. **The completion page presents the verifier.** It reads the verifier kept for the returned `state`
   (`OAuthFlowStateStore.cs:83-91`) and passes it to `IAuthUIService.ExchangeOAuthCodeAsync`, whose new
   `string? codeVerifier` parameter (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/IAuthUIService.cs:32`)
   rides as `OAuthCodeExchangeRequest.CodeVerifier`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Requests/OAuthCodeExchangeRequest.cs:19`,
   sent at `.../Services/Auth/AuthUIService.cs:102`); a web flow passes `null`.

## Revision (2026-12-06)
Re-verified against current source. The decision, the allowlist behavior, the two-minute single-use
code, the per-attempt `state` round trip, the served real Play App Signing fingerprint and the
path-scoped link sets are unchanged. Four live descriptions lagged the code, and MMCA.Common and
MMCA.ADC anchors moved after the v1.332.0 to v1.338.0 releases.

1. **MMCA.Store adopts the app-link half.** The Status still said Store did not adopt the wave,
   which contradicted the 2026-10-31 entry. Store's web head maps the association documents
   (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:102`) and its Android head claims its own
   prefixes (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/Platforms/Android/MainActivity.cs:38`). Its
   links do not verify on either platform as far as the repo shows: no Store setting supplies
   `AppAssociation:AndroidCertFingerprints`, so the fallback is an empty array (`Program.cs:105`),
   and the `AppleAppId` fallback is still a `TODO-apple-team-id` literal (`Program.cs:106`). The
   Status now says so.
2. **The client flow and the scheme-hijack trade-off name the proof key.** The Decision's URL shape
   omitted `code_challenge`, and the broker no longer calls `BeginAsync`: it creates a verifier
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs:90`)
   and starts the attempt with `BeginWithCodeVerifierAsync` (`:91`), adding the S256 challenge at
   `:95`. The trade-off now names the challenge-bound cache key
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs:258-262`,
   `:380-383`) as the main mitigation.
3. **Incoming links go through the framework helper and keep the fragment.** The Decision said a URI
   is reduced to path and query; `PlatformDeepLinks.TryPublish`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Navigation/PlatformDeepLinks.cs:30`,
   `:52`) composes the route from the encoded path, query and fragment through
   `DeepLinkDispatcher.TryComposeRoute` (`:37`, `:60`). ADC's `MainActivity` calls it at `:71` and
   `:93`; it no longer reduces, shape-checks or publishes the route itself.
4. **Both link sets claim `/auth/sign-in-link`.** The Android `DataPathPrefixes` lists six prefixes
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs:35`) and the iOS
   `AppleAppLinkComponents` six entries (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:145`).
5. **The hostname trade-off is an eight-value edit and the binary values are guarded.** The MAUI head's embedded
   `appsettings.json` also carries the gateway host in `Mcp:ServerUrl`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/appsettings.json:40`). The trade-off said a missed `Legal`
   URL still passes the parity test; it no longer does:
   `EveryAbsoluteUrlInTheEmbeddedSettings_NamesTheApiOrPublicSiteHost_OrAListedExternalHost`
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/MobileHostParityTests.cs:142-158`)
   fails on any embedded URL on another host. The runbook's two verification commands stay
   unchecked, and because the parity test requires the gateway and the UI host to share one
   Container Apps environment domain (`:48-50`), a custom domain for the UI host alone also needs
   that test changed.
6. **Anchors re-verified against current source:** in Common,
   `Source/Presentation/MMCA.Common.API/Authentication/OAuthReturnUrls.cs` (the logic that used to sit
   in the controller): `GetAllowedMobileReturnUrl` `:68`, the http/https rejection `:71-72`, the
   allowlist read `:80`, `AppendQuery` `:88` with the `OriginalString` echo `:94`;
   `OAuthControllerBase.cs`: `OAuthExchangeCodeLifetime` `:104`, `ReadChallengeState` call `:224` and
   helper `:270-271`, `BuildSuccessRedirectUrl` called `:264` and defined `:273`, `stateSuffix` and
   both targets `:280-286`, `clientState` stashed by `ChallengeProvider` (`:469`) at `:481`;
   `MauiExternalAuthBroker.cs`: class `:31`, `AuthenticateAsync` `:99-105`, `code` `:139`, `state`
   `:145`, navigation `:152-153`, `CreateCodeVerifier` `:173`; `OAuthComplete.razor`:
   `FindCodeVerifierAsync` `:77`, `TryCompleteAsync` `:79`, `ExchangeOAuthCodeAsync` `:90`,
   `IsFailure` `:91`; `AuthUIService.cs`: `ExchangeOAuthCodeAsync` `:86`, its POST `:94`, the
   `AuthenticateAsync` helper `:438`, `SetTokensAsync` `:475`; `IAuthUIService.cs` signature `:36`;
   `DeepLinkDispatcher.cs`: `IsAppRelativeRoute` `:113`, `TryComposeRoute` `:161`, `Publish` `:228`
   with its guard `:232`; the v1.332.0 entry in `MMCA.Common/CHANGELOG.md` at `:120` (proof key at
   `:138`, the breaking parameter at `:130`). In ADC, `MMCA.ADC.UI.Web/Program.cs`: ADR-043 comment
   `:129`, `GetSection("AppAssociation")` `:135`, `MapAppAssociationEndpoints` `:136`,
   `AndroidPackageName` `:142`, `AndroidCertFingerprints` `:143`, `AppleAppId` `:144`,
   `AppleAppLinkComponents` `:145`; `MMCA.ADC.UI.Web/appsettings.json` `AppAssociation` `:107-113`
   with `AndroidCertFingerprints` `:109-111` and its value `:110`; Identity `appsettings.json` `OAuth`
   `:86-88` with `atldevcon` `:87`; `MainActivity.cs` intent filter `:30-36`, cutover comment
   `:42-44`, `PublicWebHost` `:45`; `AndroidManifest.xml` permissions `:6-28`, `queries` `:31-50`;
   MAUI `appsettings.json` `Legal:TermsUrl` `:30`, `PrivacyUrl` `:31`, `DeleteAccountUrl` `:33`,
   `Api:ApiEndpoint` `:36`, `PublicSite:BaseUrl` `:43`; `MMCA.ADC.UI.csproj` `EmbeddedResource`
   `:190`; `MobileHostParityTests.cs` fact `:25`, asserts `:46-50`, reads `:34-35`;
   `MMCA.ADC.CI.slnf:62`. Every live citation above is updated; the dated entries keep the values
   they recorded.

## Revision (2026-12-08)
Re-verified against current source. The decision, the client flow, the proof key, the completion
page's refusal of a code no local attempt started and the scheme-hijack trade-off are unchanged. Only
anchors moved: `OAuthComplete.razor` grew above its completion logic, and the releases after
v1.332.0 pushed that entry down in `MMCA.Common/CHANGELOG.md`.

1. **Anchors re-verified against current source:** in Common,
   `Source/Presentation/MMCA.Common.UI/Pages/Auth/OAuthComplete.razor`: `FindCodeVerifierAsync`
   `:91`, `TryCompleteAsync(State)` `:93` (the refusal branch `:93-100`), `ExchangeOAuthCodeAsync(Code,
   codeVerifier)` `:104`, `result.IsFailure` `:105`; the v1.332.0 entry in `MMCA.Common/CHANGELOG.md`
   at `:189` (the breaking `codeVerifier` parameter at `:199`, the proof key at `:207`). The live
   client-flow bullet and the scheme-hijack trade-off now cite these; the dated entries keep the
   values they recorded.

## Revision (2026-12-19)
Re-verified against current source. The allowlist behavior, the client flow, the two-minute
single-use code and both link sets are unchanged. The proof key became mandatory for native
completions in MMCA.Common v1.343.0 (in effect since v1.347.0), which the live text did not say, and the `OAuthReturnUrls.cs`
anchors moved.

1. **A native completion without an S256 `code_challenge` is refused.**
   `OAuthReturnUrls.ChallengeRefusal`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/OAuthReturnUrls.cs:42-50`, the
   error code at `:24`) answers `code_challenge_required` for an allow-listed custom-scheme
   completion whose challenge carried none, and `CompleteAsync` redirects with it before
   `ExternalLoginAsync` runs or a token pair is minted
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs:229-233`;
   `MMCA.Common/UPGRADING.md`, "Native OAuth completions require PKCE"). This supersedes item 3 of the 2026-12-04 entry for native builds:
   one that starts without a challenge no longer signs in. The web sign-in, which sends no
   challenge, still redeems with the code alone, and `MauiExternalAuthBroker` already sends one
   (`MauiExternalAuthBroker.cs:95`). A challenge that was sent but is not a well-formed S256 one is
   refused separately, on native and web completions, with `invalid_code_challenge`
   (`OAuthReturnUrls.cs:44-47`; `OAuthControllerBase.cs:83`, `:504-513`). The Decision
   now states both refusals, and the scheme-hijack trade-off the native requirement.
2. **Anchors re-verified against current source:** `OAuthReturnUrls.cs`:
   `GetAllowedMobileReturnUrl` `:100`, the http/https rejection `:103-104`, the allowlist read
   `:112`, `AppendQuery` `:120` with the `OriginalString` echo `:126`; `OAuthControllerBase.cs`:
   the `ReadChallengeState` call `:225`. Every live citation above is updated; the dated entries keep
   the values they recorded.

## Revision (2026-12-24)
MMCA.Common v1.354.0. The callback, the allowlist, the `state` value and the proof key are unchanged.

1. **A second factor works on a native head.** An account with an enrolled second factor gets the ordinary
   callback with a single-use code. The shared page asks for the authenticator or recovery code and sends it with
   the same exchange code and verifier. The typed code travels in the body only, never in the callback address.
   The wait lasts 5 minutes and ends at the fifth wrong code
   (`Source/Presentation/MMCA.Common.API/Authentication/WaitingExternalSignIns.cs:32`, `:38`);
   [ADR-036](036-external-oauth-login.md) owns that design.
2. **Anchors.** The page's logic moved from `OAuthComplete.razor` to `OAuthComplete.razor.cs`, except the exchange
   call, and the proof key from `OAuthControllerBase` to `OAuthProofKey`.
