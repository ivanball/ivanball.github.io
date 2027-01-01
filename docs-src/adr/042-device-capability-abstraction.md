# ADR-042: Device Capability Abstraction (MAUI Blazor Hybrid)

## Status
Accepted (2026-07-10, amended 2026-07-17, 2026-07-23, 2026-08-14, 2026-08-29 and 2026-09-03). The
2026-08-29 amendment adds the `UseMmcaMauiErrorHandling` last-chance handlers and records the hybrid
head's missing ASP.NET Core pipeline as a known constraint. The 2026-09-03 amendment records the push
device-token provider as a second native override that sits outside `AddMauiDeviceCapabilities`.
Revised 2026-09-11: `IAppLifecycleNotifier` joins the shared contract set (24 contracts today), and it
is the fourth capability outside `AddMauiDeviceCapabilities`, fed from the native window through a
window-lifecycle extension.
Revised 2026-10-01: null fallbacks sit beside their contracts in concern sub-folders, not a
`Fallbacks/` folder.
Revised 2026-10-06: the concern sub-folder list gains `Navigation/` (nine, not eight), and the
lifecycle no-op is cited at the extension rather than the ADC call site.
Revised 2026-10-19: no decision changed. Revised 2026-11-23: the default set is 26 contracts
(`IPasskeyCapability` and `IDeviceMetadataReporter` join), the MAUI package overrides 21 and five stay outside
it, both UI packages build on net10.0 and net11.0 (ADR-141), and the MAUI release splits into a windows
`pack-maui` job and an ubuntu `publish-maui` push behind the `release` environment. Revised 2026-11-24: the
runtime architecture map no longer runs on NetArchTest (MMCA.Common 1.318.0,
[ADR-015](015-architecture-fitness-functions.md) Amendment (2026-11-24)); the layer-rule bullet is reworded in
place. Revised 2026-12-06: `ISensitiveFileSaver` joins the default set (27 contracts, 22 overridden by
`AddMauiDeviceCapabilities`, which now requires a staging folder name), and `AttachMmcaAppLifecycle` applies
app-switcher snapshot protection, so a head with no lifecycle notifier is no longer a no-op. Revised
2026-12-08: `AddMauiDeviceCapabilities` also registers the MAUI-only `IStagedFileViewer` (a further
non-capability service, outside the 27 contracts). Revised 2026-12-18: the package-reference bullet names
every MAUI package reference, not only two. Revised 2026-12-25 (MMCA.Common v1.356.0): `ExternalLink` opens a
page once on a phone and has a button form, and the bullet on it now states the allowed address schemes.
Revised 2027-01-01: the on-device diagnostics log (`AddInAppDiagnostics`) is recorded, and four statements
are corrected: the connectivity fallback, the registration `DeepLinkListener` needs, the native permission
flows and the sign-in fallback without a mobile redirect scheme.

## Context
The consumer apps ship the same Blazor component set through three heads: MAUI Blazor Hybrid
(Android/iOS/MacCatalyst/Windows), Blazor Server SSR, and WebAssembly. Native device capabilities
(share sheet, clipboard, haptics, geolocation, local notifications, connectivity, biometrics,
text-to-speech) only exist on the MAUI head, and some have partial browser equivalents
(`navigator.share`, `navigator.clipboard`, `navigator.onLine`, aria-live regions). Shared Razor
components cannot reference MAUI APIs: `MMCA.Common.UI` is a Razor class library (built for
net10.0 and net11.0, `MMCA.Common/Directory.Build.props`) that must stay WASM-compatible (its
layer rule allows Shared only), and any MAUI-typed code in it would break the web heads at compile time.

Two constraints shape the packaging. First, per-head service selection already has a working
precedent: `ITokenStorageService` resolves to a per-head implementation registered after
`AddUIShared` (`builder.Services.AddCommonMauiTokenStorage()`, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`). Second, MMCA.Common's CI and release
pipelines run on ubuntu-latest, which cannot build MAUI target frameworks at all, while the
framework's packages release in lockstep (ADR-016).

## Decision
Add a per-capability contract layer to `MMCA.Common.UI` and a dedicated package,
`MMCA.Common.UI.Maui`, carrying the native implementations.

- **One small interface per capability, no aggregate device service.** Contracts live in
  `Source/Presentation/MMCA.Common.UI/Services/Capabilities/` (18 at introduction:
  `IShareService`, `IClipboardService`, `IHapticFeedbackService`, `IMapNavigationService`,
  `IGeolocationService`, `IExternalLinkService`, `ITextToSpeechService`, `IAccessibilityAnnouncer`,
  `ILocalNotificationService`, `IScreenshotService`, `IDevicePreferences`, `IBatteryStatusService`,
  `IBiometricAuthenticator`, `ISpeechToTextService`, `IExternalAuthBroker`, `IDeepLinkDispatcher`,
  `IConnectivityStatusService`, `ILocalCacheStore`). Nine more have joined since, for 27 today, all
  TryAdd-registered by `AddDeviceCapabilityDefaults`
  (`Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`): the
  additions are `IGeocodingService` (Wave 3), `IMediaPickerService` (ADR-045), the push pair
  `IPushRegistrationService` and `IPushDeviceTokenProvider` (ADR-044), `IPasskeyCapability` for
  WebAuthn sign-in (ADR-139, `Capabilities/DependencyInjection.cs`), `IDeviceMetadataReporter`
  for per-session device metadata (`Capabilities/DependencyInjection.cs`; its contract is the one
  that lives outside `Services/Capabilities/`, at
  `Services/Auth/Devices/IDeviceMetadataReporter.cs`),
  `IBarcodeScannerService` for camera barcode/QR scanning (`Capabilities/DependencyInjection.cs`),
  `ISensitiveFileSaver` for handing a sensitive file such as the personal-data export to the user
  (`Capabilities/DependencyInjection.cs`, contract in `Services/Capabilities/Files/`; the browser
  heads override it with `BrowserSensitiveFileSaver`), and `IAppLifecycleNotifier` for the
  native window's background/foreground callbacks (`Capabilities/DependencyInjection.cs`).
  `AddMauiDeviceCapabilities(string sensitiveFileStagingFolderName)`
  (`Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`) natively overrides 22 of
  the 27 (the new one is `MauiSensitiveFileSaver`, beside the `SensitiveFileStagingFolder`
  singleton built from the required folder name, a `SensitiveFileStagingPurgeInitializer`
  and an `IIdentityTransitionParticipant` that purge the staged files at app
  start and on every identity transition; it also registers three further non-capability services: the
  MAUI-only `IStagedFileViewer` (contract at
  `Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Files/IStagedFileViewer.cs`, which
  `MauiSensitiveFileSaver` tries first for a calendar file before the share sheet), `IInitialThemeModeSource` and the capabilities JS module through
  `AddMauiCapabilitiesJsModule()`). Five stay
  outside it. `IPasskeyCapability` has no MAUI implementation: it keeps the unavailable default on a
  MAUI head, so the passkey affordances stay hidden there, and only `AddBrowserDeviceCapabilities`
  overrides it (`Capabilities/DependencyInjection.cs`). `IDeepLinkDispatcher` and
  `IAppLifecycleNotifier` need no override
  because the shared default IS the real implementation: the MAUI package feeds the notifier from the
  native window instead of replacing it, through `AttachMmcaAppLifecycle`
  (`Source/Presentation/MMCA.Common.UI.Maui/WindowLifecycleExtensions.cs`). That extension first
  applies app-switcher snapshot protection while app lock is enabled (`AppSnapshotProtection`, `WindowLifecycleExtensions.cs`), then forwards the window's `Stopped` and `Resumed` events; a head that registered no notifier returns early after the snapshot protection, so it is not a no-op. ADC calls it from `CreateWindow` at
  `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/App.xaml.cs` (inside `CreateWindow`, behind a
  null check on the service provider). The last two are deliberately opt-in per head:
  `IPushDeviceTokenProvider` comes from the platform-conditional `AddMauiPushDeviceTokenProvider`
  (`Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`, FCM on Android, APNs on
  iOS/MacCatalyst, nothing on windows, and both providers stay configuration-gated), while
  `AddMauiDeviceCapabilities` registers only the `IPushRegistrationService` half of the push pair; and `IBarcodeScannerService` ships behind the opt-in `UseCommonBarcodeScanner`
  (`Source/Presentation/MMCA.Common.UI.Maui/HostingDependencyInjection.cs`, called by ADC at
  `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`), so a head that never scans ships
  neither the ZXing handler nor a camera permission declaration. Each capability has an independent
  fallback story, and per-capability contracts let heads adopt incrementally.

- **Safe defaults for every contract, TryAdd-registered by `AddUIShared`.**
  `AddDeviceCapabilityDefaults` (`Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`)
  registers a null or neutral implementation per contract, kept beside its contract in the concern
  sub-folder (for example `Services/Capabilities/Interop/NullShareService.cs`), so shared components
  resolve every capability on every head with zero host changes. Three fallback flavors:
  browser-equivalent (JS interop), null-object exposing `IsSupported == false` (components hide the
  affordance), and constant stubs (`AlwaysOnlineConnectivityStatusService` reports online on a head that
  registers neither the browser nor the MAUI overrides). The Blazor Server web heads are not such a
  head: each one registers `AddBrowserDeviceCapabilities`, so it watches the browser's own online and
  offline state. ADC and Store get the call from `AddMmcaBlazorWebHost`
  (`Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`); Helpdesk makes it
  directly (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs`).

- **Heads override AFTER `AddUIShared` with plain Add registrations.** Last registration wins for
  single-service resolution, so `AddBrowserDeviceCapabilities()` (browser implementations over
  `wwwroot/capabilities-interop.js`, prerender-safe per the `MauiBackNavigationBridge` degradation
  contract) and `AddMauiDeviceCapabilities(folderName)` / `UseMauiDeviceCapabilities(folderName)`
  (the MAUI package; the staging folder name is required, `Source/Presentation/MMCA.Common.UI.Maui/HostingDependencyInjection.cs`, and ADC passes
  `"mmca-exports"` at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`) replace the
  defaults without touching them. `UseMauiDeviceCapabilities` also applies `UseMauiCulture`
  (`HostingDependencyInjection.cs`).

- **`MMCA.Common.UI.Maui` is the one MAUI-TFM package.** It multi-targets android, ios,
  maccatalyst and windows10.0.19041.0 once per .NET line, net10.0 and net11.0, for eight TFMs
  (`Source/Presentation/MMCA.Common.UI.Maui/MMCA.Common.UI.Maui.csproj`), references
  `MMCA.Common.UI` plus `Microsoft.Maui.Controls` (on the per-line `MmcaMauiVersion`, `Directory.Packages.props`; `PackageVersion`), `Plugin.LocalNotification`
  (one fixed pin serving both lines, `Directory.Packages.props`, pin comment),
  `Microsoft.AspNetCore.Components.WebView.Maui`, `CommunityToolkit.Maui` and
  `ZXing.Net.Maui.Controls` (`MMCA.Common.UI.Maui.csproj`), and on android only
  `Xamarin.AndroidX.Biometric` and `Xamarin.Firebase.Messaging`, and
  stays OUT of `MMCA.Common.slnx`, the same mechanism that keeps
  the UI gallery and E2E projects out of the ubuntu unit run. A dedicated windows job builds it
  (`ci.yml` `build-maui`, `.github/workflows/ci.yml`, a required gate per the comment) and another packs it with its own SBOM gate (`release.yml` `pack-maui`, `.github/workflows/release.yml`, SBOM gate, same tag); the ubuntu `publish-maui`
  job (`release.yml`) only attests and pushes, with no restore, build or test
  (`release.yml`, attestation step), after both pack jobs and behind the `release`
  environment approval (`release.yml`), so the lockstep release stays whole. The
  `github-release` job (`release.yml`) runs after both publish jobs and refuses to create the
  release without both CycloneDX SBOMs. Layer rule: UI + Shared only
  (`Source/Build/MMCA.Common.LayerEnforcement.targets`, `EnforceUIMauiLayerBoundary`); it is
  deliberately absent from the ubuntu runtime architecture map because its assemblies cannot load
  there, and the compile-time target is the enforcement.

- **Deep links funnel through one boundary.** Native navigation sources (notification taps, app
  actions, app links, QR scans) publish app-relative routes into the singleton
  `IDeepLinkDispatcher` (buffered, capacity one, for cold starts); the `DeepLinkListener`
  component drains the buffer after first render and navigates live requests. The shared layout
  (`Source/Presentation/MMCA.Common.UI/Layout/MainLayout.razor`) renders it only when a registered
  `IUIModule` lists it in `LayoutComponentTypes`. Both MAUI heads do
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/DeviceUIModule.cs`,
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiUIModule.cs`); on a head that does not, a published
  route is never navigated.
  The payoff of Blazor Hybrid: web URLs and app routes are identical, so no translation table
  exists anywhere.

- **A head installs the process-wide last-chance error handlers with one call** (2026-08-29).
  `UseMmcaMauiErrorHandling(onUnhandled?)`
  (`Source/Presentation/MMCA.Common.UI.Maui/HostingDependencyInjection.cs`) registers
  `MauiErrorHandlingInitializer` as an `IMauiInitializeService`, which hooks
  `AppDomain.UnhandledException` and `TaskScheduler.UnobservedTaskException` and reports what they
  catch to the app's `ILogger` plus the optional crash-reporter callback. It is an initializer rather
  than a builder-time hook for the same reason `DeviceCapabilitiesInitializer` is one: the handlers
  need a logger, and the container that supplies it only exists once the app is built. The logger is
  resolved with `GetService`, so a head that configured no logging still gets the handlers and the
  callback; the two events are process-wide statics behind a static once-guard, so a head that calls
  the extension twice still reports each crash once.

- **An app head can keep a diagnostics log on the device, and nothing sends it.**
  `AddInAppDiagnostics(configure?)`
  (`Source/Presentation/MMCA.Common.UI/Services/Diagnostics/DependencyInjection.cs`) is opt-in: without
  the call nothing is registered. It adds an `ILoggerProvider` (`InAppLoggerProvider`) that writes to
  `InAppLogBuffer`, an in-memory ring buffer of 500 entries at `Information` and above by default. An
  exception is kept as its type and message, without the stack trace. The buffer is empty after a
  restart unless the head sets `InAppDiagnosticsOptions.CrashFilePath`: then the last 20 `Critical`
  entries, the level the last-chance handlers above log at, are also kept in a small local file and
  read back at the next start. The `InAppDiagnosticsLog` component
  (`Source/Presentation/MMCA.Common.UI/Components/Diagnostics/InAppDiagnosticsLog.razor`) shows the
  entries and lets the user copy, share or clear them; clearing also deletes the crash file. The log
  leaves the device only when the user copies or shares it. Both MAUI heads, ADC and Store, register
  it in `MauiProgram.cs` with a crash file in the app's cache folder and show it on their
  `Pages/DeviceSettings.razor`; no web head registers it. How its options are set and validated
  belongs to [ADR-070](070-fail-fast-configuration-contract.md).

- **Shared components adapt, never branch on platform.** `ExternalLink` renders a real new-tab
  anchor on web heads and opens the system browser where
  `IExternalLinkService.InterceptsLinks` is true
  (`Source/Presentation/MMCA.Common.UI/Components/Capabilities/ExternalLink.razor`). On such a head it
  also prevents the click's default action, because the phone's web view opens a `target="_blank"`
  anchor too and one tap would open the page twice. `Variant` picks the form: null is a text link, a
  value gives the anchor the look of a `MudButton`, with `Color`, `Size` and `StartIcon`. A page's own
  attributes (`aria-label`, `data-testid`) land on the anchor, except `target` and `rel`, which the
  component sets itself. Only `http`, `https`, `mailto`, `tel`, `sms` and `otpauth` addresses, and
  relative ones, become an anchor (`ExternalLinkScheme.IsSafeHref`,
  `Source/Presentation/MMCA.Common.UI/Services/Capabilities/Interop/ExternalLinkScheme.cs`); any other
  scheme, such as a stored `javascript:` value, renders the content as plain text. Shared components use
  it instead of a raw `MudLink` or `MudButton` with `Target="_blank"`. `OfflineBanner` renders only when `IConnectivityStatusService` reports
  offline. Permission flows live INSIDE each MAUI implementation, and a refusal never throws: it
  degrades to an empty or negative result, except in the push token providers, which ignore it. The
  camera scanner and local notifications check the permission and request it when it is missing.
  Location does the same, but after one refusal it does not ask again while the app runs
  (`LocationReader`). Speech-to-text requests it directly, and `MauiMediaPickerService` leaves the
  prompts to the platform's `MediaPicker`. Of the push token providers, `FcmPushDeviceTokenProvider`
  asks through the local-notification service and `ApnsPushDeviceTokenProvider` asks iOS directly
  until it holds a token; a denial does not block push registration in either. None of them shows a
  rationale step of its own. Components never call the platform's permission API. The most they get is
  a yes or no: `IBarcodeScannerService.EnsureCameraAccessAsync` and
  `ILocalNotificationService.RequestPermissionAsync` return whether access was granted, so the caller
  can explain why nothing started.

## Rationale
- A god `IDeviceCapabilities` interface would force every head to implement everything and turn
  each new capability into a breaking change; per-capability contracts are open/closed and mock
  cleanly in bUnit.
- Null defaults inside `AddUIShared` mean a head that knows nothing about capabilities keeps
  working, which is exactly the inert-by-default posture of ADR-024's notification layer.
- Putting implementations in a framework package (not each app's MAUI head) gives the Store and
  ADC heads the same capabilities for one registration line, and keeps the ADR-015 discipline:
  reusable infrastructure belongs to Common.
- The windows-job packaging exception is the smallest change that preserves both truths: ubuntu CI
  stays fast and MAUI TFMs get built at all.

## Trade-offs
- A second build runner raises release surface: ubuntu and windows must both succeed for a whole
  release. Accepted; the `pack-maui` job carries the same tag and SBOM discipline, and
  `publish-maui` waits on the same `release` environment as the main push.
- The TryAdd-default plus later-plain-Add pattern relies on registration order (`AddUIShared`
  first). Documented on both extension methods; the order is already load-bearing in every host for
  other reasons.
- Null-object fallbacks can mask a missing registration (a MAUI head that forgets
  `UseMauiDeviceCapabilities(folderName)` silently loses haptics rather than failing fast). Accepted for
  decoration-grade capabilities; feature waves that depend on a capability assert `IsSupported` in
  their UI and surface the gap visibly.
- **The hybrid head has no ASP.NET Core request pipeline** (recorded explicitly 2026-08-29). Inside a
  `BlazorWebView` there is no Kestrel, no middleware and no mapped endpoints, so anything the web
  heads get from the server side is simply absent: a request to a server route is resolved by the
  Blazor `Router` instead, matches no `@page`, and renders the shell's NotFound page. The culture
  endpoint is the worked example (`/culture/set`, mapped by `MapCultureEndpoint()` on the web heads; `Source/Presentation/MMCA.Common.UI.Maui/Globalization/MauiCultureApplier.cs` and `MauiCultureStore.cs` document the consequence), which is why culture switching resolves through
  the per-head `ICultureApplier` rather than a redirect. The same constraint is why unhandled-exception
  reporting arrives as `UseMmcaMauiErrorHandling` above and not as middleware. Accepted, not a defect:
  the head's whole value is that it renders the same components with no web server, and adding a local
  pipeline for endpoint parity would reintroduce exactly the dependency it exists to avoid. The
  practical rule for adopters is that any capability a web head implements as an endpoint needs a
  per-head service contract here before a hybrid head can use it.
- Biometrics, speech-to-text, and the external-auth broker now ship native MAUI implementations,
  all three registered by `AddMauiDeviceCapabilities(folderName)`
  (`Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`, the broker as scoped). The residual
  trade-off is configuration, not code: `MauiExternalAuthBroker` registers unconditionally but reports
  `IsAvailable == false`
  (`Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs`) until the head
  supplies `OAuth:MobileRedirectScheme`, so a misconfigured head quietly falls back to the web redirect
  rather than failing fast: the same buttons on the login page call `SignInWithRedirectAsync`
  (`Source/Presentation/MMCA.Common.UI/Pages/Auth/Login.razor.cs`), which stores a per-attempt OAuth state and
  then leaves the page for the provider. When the device does not keep that state, the page shows an error
  and disables those buttons.

## Revision (2026-10-01)
No decision or rationale changed. The Decision bullet on safe defaults no longer points at a
`Fallbacks/` folder, which does not exist: each null fallback sits beside its contract in a concern
sub-folder of `Source/Presentation/MMCA.Common.UI/Services/Capabilities/` (Accessibility, Auth,
DeviceStatus, DeviceStorage, Geo, Interop, Media, Notifications), for example
`Source/Presentation/MMCA.Common.UI/Services/Capabilities/Interop/NullShareService.cs`.

## Revision (2026-10-06)
No decision or rationale changed.
- The 2026-10-01 list of concern sub-folders under
  `Source/Presentation/MMCA.Common.UI/Services/Capabilities/` missed one: there are nine, the ninth
  being `Navigation/`, which holds `IDeepLinkDispatcher.cs`, its shared default
  `DeepLinkDispatcher.cs` and `DeepLinkRouteEventArgs.cs`.
- The Decision bullet now cites the lifecycle no-op where it lives
  (`Source/Presentation/MMCA.Common.UI.Maui/WindowLifecycleExtensions.cs`) and the ADC call
  separately (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/App.xaml.cs`, inside `CreateWindow`).
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-19)
No decision or rationale changed. In `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`,
`UseCommonBarcodeScanner` and `AddCommonMauiTokenStorage` are still called after `AddUIShared`, so
last-registration-wins holds for both. The framework definition (`HostingDependencyInjection.cs`) is
unchanged.

## Revision (2026-11-23)
Re-verified against current source. The decision is unchanged: one contract per capability, safe
TryAdd defaults in `AddUIShared`, per-head plain-Add overrides, and one MAUI-TFM package built and
packed on windows. What moved is the size of the contract set, the framework lines both UI packages
build for, and the shape of the MAUI release jobs.
1. The default set is 26 contracts, not 24. Two were missing from this ADR: `IPasskeyCapability`
   (ADR-139, `Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`, contract at `Services/Capabilities/Auth/IPasskeyCapability.cs`) and `IDeviceMetadataReporter`
   (`Capabilities/DependencyInjection.cs`, contract at `Services/Auth/Devices/IDeviceMetadataReporter.cs`, the one contract outside `Services/Capabilities/`). Eight have joined since introduction, not six.
2. `AddMauiDeviceCapabilities` overrides 21 of the 26
   (`Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`); the new override is `MauiDeviceMetadataReporter`. Five defaults stay outside it,
   the fifth being `IPasskeyCapability`, which has no MAUI implementation and is overridden only by
   `AddBrowserDeviceCapabilities` (`Capabilities/DependencyInjection.cs`).
3. `MMCA.Common.UI` builds for net10.0 and net11.0 (`MMCA.Common/Directory.Build.props`, `build/Frameworks.props`; it is not in `MmcaSingleTargetProjects`),
   and `MMCA.Common.UI.Maui` builds each of its four platforms on both lines, eight TFMs
   (`Source/Presentation/MMCA.Common.UI.Maui/MMCA.Common.UI.Maui.csproj`), per ADR-141.
4. The two MAUI package pins differ in shape: `Microsoft.Maui.Controls` follows the per-line
   `MmcaMauiVersion` (`Directory.Packages.props`), while `Plugin.LocalNotification` is one
   fixed `14.1.2` pin for both lines (`Directory.Packages.props`). The pin comment still says the
   plugin's majors track MAUI majors and calls 14.x the net10 line (`Directory.Packages.props`),
   so the net11.0 line currently builds on that plugin line. The Decision bullet now states the pins
   as source has them.
5. The MAUI release is two jobs. `pack-maui` (`.github/workflows/release.yml`, windows-latest)
   packs the package and runs its SBOM gate (`release.yml`); `publish-maui`
   (`release.yml`, ubuntu-latest) only attests and pushes, with no restore, build or test
   (attestation step, `attestations: write`), needs both pack jobs and waits on the
   `release` environment. The Decision bullet and the first trade-off are reworded to match.
   `build-maui` (`.github/workflows/ci.yml`, windows-latest) remains the required CI gate.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision is unchanged: one contract per capability, safe
TryAdd defaults in `AddUIShared`, per-head plain-Add overrides, and one MAUI-TFM package built and
packed on windows. What moved is the size of the contract set, the signature of the MAUI
registration, the behavior of the window-lifecycle extension, and the plugin pin.
1. The default set is 27 contracts, not 26. `ISensitiveFileSaver` joins
   (`Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`, contract
   at `Services/Capabilities/Files/ISensitiveFileSaver.cs`), with a browser override
   (`BrowserSensitiveFileSaver`, `Capabilities/DependencyInjection.cs`). Nine have joined since
   introduction, not eight. `Files/` makes ten concern sub-folders under `Services/Capabilities/`
   (Accessibility, Auth, DeviceStatus, DeviceStorage, Files, Geo, Interop, Media, Navigation,
   Notifications); the 2026-10-06 count of nine stands as verified that day.
2. `AddMauiDeviceCapabilities` overrides 22 of the 27
   (`Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`); the new override is `MauiSensitiveFileSaver`.
   It now takes a required `string sensitiveFileStagingFolderName` and registers the
   staging folder, a purge initializer and an identity-transition participant. `UseMauiDeviceCapabilities(string)`
   (`Source/Presentation/MMCA.Common.UI.Maui/HostingDependencyInjection.cs`) passes the name
   through and also applies `UseMauiCulture`; ADC calls it with `"mmca-exports"`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`). The five defaults outside it are
   unchanged. The Decision bullets and the trade-offs now show the argument.
3. `AttachMmcaAppLifecycle` (`Source/Presentation/MMCA.Common.UI.Maui/WindowLifecycleExtensions.cs`)
   first applies app-switcher snapshot protection while app lock is enabled, and only
   then returns early when no `IAppLifecycleNotifier` is registered; `Stopped` and
   `Resumed` are forwarded. A head with no notifier therefore still gets the snapshot
   protection, so the Decision bullet no longer calls that path a no-op. The
   2026-10-06 section keeps its no-op wording as written that day.
4. `Plugin.LocalNotification` is still one fixed pin for both lines, now `14.2.0`
   (`MMCA.Common/Directory.Packages.props`), and its comment says the pin serves
   both the net10 and net11 MAUI lines, so the 2026-11-23 item 4 inference that net11 rides a
   net10-only plugin line no longer applies. `MmcaMauiVersion` is defined per line; `Microsoft.Maui.Controls` takes it.
5. The release also has a `github-release` job (`.github/workflows/release.yml`) that runs
   after both publish jobs and refuses to create the release without both CycloneDX SBOMs;
   the Decision bullet now mentions it.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision is unchanged: 27 default contracts, 22 overridden
by `AddMauiDeviceCapabilities`, five outside it, and one MAUI-TFM package built and packed on
windows. What changed is one omitted MAUI registration.
1. `AddMauiDeviceCapabilities` registers a further non-capability service, `IStagedFileViewer` ->
   `MauiStagedFileViewer` (`Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`).
   The interface is MAUI-only
   (`Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Files/IStagedFileViewer.cs`), not one
   of the 27 `MMCA.Common.UI` contracts, so the override count stands; `MauiSensitiveFileSaver`
   tries it first for a calendar file and falls back to the share sheet. The Decision bullet now
   names it beside `IInitialThemeModeSource` and the JS module.
2. `AddDeviceCapabilityDefaults` gains a `TryAddScoped<SameRouteDeepLinkNotifier>()`
   (`Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`), a
   concrete class rather than a contract, so the count of 27 holds.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision is unchanged: 27 default contracts, 22 overridden
by `AddMauiDeviceCapabilities`, five outside it, and one MAUI-TFM package built and packed on
windows. What changed is the completeness of the package-reference list.
1. The Decision bullet on `MMCA.Common.UI.Maui` named only `Microsoft.Maui.Controls` and
   `Plugin.LocalNotification` beside `MMCA.Common.UI`, which read as the full list. The project also
   references `Microsoft.AspNetCore.Components.WebView.Maui`
   (`Source/Presentation/MMCA.Common.UI.Maui/MMCA.Common.UI.Maui.csproj`),
   `CommunityToolkit.Maui` and `ZXing.Net.Maui.Controls`, and on the android target
   frameworks `Xamarin.AndroidX.Biometric` and `Xamarin.Firebase.Messaging`. The
   bullet now names them.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-25)
Re-verified against MMCA.Common v1.356.0. The decision and the contract counts are unchanged. What changed is
`ExternalLink` (`Source/Presentation/MMCA.Common.UI/Components/Capabilities/ExternalLink.razor`).
1. **One tap opens the page once.** The component opened the system browser and left the anchor's own opening
   alive, so Android opened the page twice. Where `InterceptsLinks` is true the anchor now sits in a wrapper
   that prevents the click's default action. The Decision bullet said that `target="_blank"` dead-ends inside a
   BlazorWebView; the phone's web view opens it, and the bullet now says so.
2. **It has a button form.** `Variant`, `Color`, `Size` and `StartIcon` give the anchor the look of a
   `MudButton`, and other attributes pass through to the anchor, where they used to throw.
3. **The scheme list is now stated here.** The rule itself is not new: `ExternalLinkScheme`
   (`Source/Presentation/MMCA.Common.UI/Services/Capabilities/Interop/ExternalLinkScheme.cs`) is checked before the
   component renders an anchor and again by `MauiExternalLinkService` and `BrowserExternalLinkService` before they
   open an address.
4. An Android head needs an `https` entry under `<queries>` in its manifest to open web links outside the app
   (`MMCA.Common/UPGRADING.md`). Both apps declare it
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/AndroidManifest.xml`,
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/Platforms/Android/AndroidManifest.xml`).

## Revision (2027-01-01)
Re-verified against current source. The decision is unchanged: one contract per capability, safe
TryAdd defaults in `AddUIShared`, per-head plain-Add overrides, and one MAUI-TFM package built and
packed on windows. What changed is one addition and four corrected statements.
1. **The on-device diagnostics log is recorded.** `AddInAppDiagnostics`
   (`Source/Presentation/MMCA.Common.UI/Services/Diagnostics/DependencyInjection.cs`) is an opt-in
   in-memory log with an optional crash file (`InAppDiagnosticsOptions.CrashFilePath`), and the log leaves
   the device only when the user copies or shares it. The ADC and Store MAUI heads register it. It is a
   logger, not a capability contract, so the contract counts stand.
2. **Blazor Server connectivity is not a constant.** `AlwaysOnlineConnectivityStatusService` is still the
   default, but every Blazor Server head registers `BrowserConnectivityStatusService` over it with
   `AddBrowserDeviceCapabilities`: ADC and Store through `AddMmcaBlazorWebHost`
   (`Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`), Helpdesk directly. The
   fallback bullet gave Blazor Server as its example.
3. **`DeepLinkListener` needs a registration.** The layout renders it only when an `IUIModule` lists it in
   `LayoutComponentTypes`. The deep-link bullet now says so and names the two heads that do.
4. **The permission flows differ per implementation.** The bullet gave every implementation a check and a
   rationale step. No implementation has a rationale step, and not every one checks first. The bullet
   also said that components never see permission state; two contracts return a yes or no to the
   caller, and the bullet now names them. It now covers the push token providers, where a denial does
   not block registration.
5. **The sign-in fallback is a redirect, not an anchor.** Without `OAuth:MobileRedirectScheme` the login
   page uses `SignInWithRedirectAsync`
   (`Source/Presentation/MMCA.Common.UI/Pages/Auth/Login.razor.cs`), and the trade-off now describes it.
