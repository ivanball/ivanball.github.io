# 26. Device Capability Abstraction Layer (Native Contracts, MAUI, Browser & Fallback Adapters)

**What this chapter covers.** One Blazor component library in `MMCA.Common.UI` renders on three very
different heads: Blazor Server (server-side prerender plus interactive Server circuits), Blazor
WebAssembly (the whole component tree running inside the browser), and MAUI Blazor Hybrid (the same
components inside a native shell on Android, iOS, Windows and macOS). Those heads have wildly
different access to the device. A phone can vibrate, scan a fingerprint, read a QR code with the
camera, drop a local notification and open the system share sheet; a server-rendered page can do none
of that; a browser page can do some of it through web APIs. This group is how one component library
talks to all of that hardware without ever naming a platform type. It is a set of small,
single-capability interface **contracts** (biometrics, geolocation and geocoding, speech, push
registration, media pick, barcode scanning, clipboard, screenshot, haptics, share, external links,
external OAuth, passkeys, local cache, local notifications, connectivity, battery, accessibility
announcements, app lifecycle, deep links) plus three families of **adapters** that implement each contract per host: MAUI-native,
browser-JS-interop, and inert fallback. The head chooses which family it resolves at DI composition
time. This is the `[Rubric §18, UI Architecture]` and `[Rubric §22, Responsive/Cross-Browser]` story
in miniature, and the design is
[ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)
(`Website/docs-src/adr/042-device-capability-abstraction.md`).

**The contract-per-capability shape.** Every capability is its own narrow interface in the
`MMCA.Common.UI.Services.Capabilities` namespace (form-factor detection, [IFormFactor](#iformfactor),
sits one level up in `MMCA.Common.UI.Services`). The contracts are deliberately tiny and
transport-agnostic: they speak in booleans, strings, and framework-owned types, never in a MAUI or a
JS type. [IBiometricAuthenticator](#ibiometricauthenticator)
(`MMCA.Common.UI/Services/Capabilities/Auth/IBiometricAuthenticator.cs:9`) is the clearest example of the
house rule. Availability and outcome are both plain `Task<bool>`
(`IBiometricAuthenticator.cs:12,19`), and every failure mode (cancellation, lockout, error) collapses
to `false`, documented right on the member (`IBiometricAuthenticator.cs:14-18`), so a caller can only
fall back to the normal credential login, never to a weaker path. Where a capability must return
structured data it does so through a framework-owned type rather than a platform one:
[GeoPoint](#geopoint) (`MMCA.Common.UI/Services/Capabilities/Geo/GeoPoint.cs:9`) is a `sealed record`
latitude/longitude pair that even carries its own haversine `DistanceKmTo` helper
(`GeoPoint.cs:17-29`, over an `EarthRadiusKm` of 6371.0 at `GeoPoint.cs:11`) so shared components
never touch a platform location type. [PickedMedia](#pickedmedia)
(`MMCA.Common.UI/Services/Capabilities/Media/IMediaPickerService.cs:29`, deliberately a class rather than a
record because a record's generic `IEquatable<T>` is a generic WinRT interface that trips CsWinRT AOT
generation (CsWinRT1030) on the windows TFM, `IMediaPickerService.cs:22-24`),
[PushDeviceToken](#pushdevicetoken)
(`MMCA.Common.UI/Services/Capabilities/Notifications/IPushDeviceTokenProvider.cs:19`), and
[LocalNotificationRequest](#localnotificationrequest)
(`MMCA.Common.UI/Services/Capabilities/Notifications/LocalNotificationRequest.cs:17`) play the same role for their
capabilities. Keeping the contracts in the shared UI layer and the platform types out of them is the
`[Rubric §1, SOLID]` dependency-inversion move that makes the whole layer swappable per host.

**Composition: safe defaults first, head overrides last.** The wiring is a two-phase, last-wins
registration and it is the load-bearing mechanism of the group. `AddUIShared` (in the wider UI group)
calls `AddDeviceCapabilityDefaults`
(`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:39`), which `TryAdd`-registers a
neutral implementation for **every** contract, so any shared component can resolve any capability on
any head and get a well-defined no-op rather than a missing-service exception
(`DependencyInjection.cs:41-97`). That method is public for a second reason spelled out on it: a
consumer's bUnit test base registers the same set the production host gets instead of mirroring the
list by hand, because a hand-mirrored list rots the moment a new contract ships and the component
test fails with a DI resolution error rather than a useful one (`DependencyInjection.cs:33-36`,
`[Rubric §14, Testability]`). A head then calls its own registration **after** `AddUIShared` with
plain `Add` calls, and because the last single-service registration wins, those override the
defaults, a rule spelled out on both DI classes (`DependencyInjection.cs:18-23`,
`MMCA.Common.UI.Maui/DependencyInjection.cs:30-35`). Browser heads call
`AddBrowserDeviceCapabilities` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:110`);
native heads call `AddMauiDeviceCapabilities` (`MMCA.Common.UI.Maui/DependencyInjection.cs:53`), which
ships in the separate MAUI-TFM package `MMCA.Common.UI.Maui`, the one package built outside
`MMCA.Common.slnx`
([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). Both DI
classes use the C# `extension(IServiceCollection)` member idiom this codebase favors for
registration (`DependencyInjection.cs:27`, `MMCA.Common.UI.Maui/DependencyInjection.cs:39`; see the
[primer](00-primer.md#c-extensiont-types-read-this-once)). The lifetime choices are deliberate and
commented in place: the browser services are `Scoped`, so each Blazor circuit gets its own set over
one shared JS module import (`DependencyInjection.cs:112-123`), while the MAUI services are `Singleton`
because a native head is single-user and its stateful services (connectivity, battery) wrap
app-global platform events (`MMCA.Common.UI.Maui/DependencyInjection.cs:62-80`).

**Three adapter families.** Each contract has up to three implementations, split across three
namespaces. The **fallback** family lives in `MMCA.Common.UI.Services.Capabilities.Fallbacks` and is
the Null Object pattern applied wholesale (`[Rubric §2, Design Patterns]`):
[NullBiometricAuthenticator](#nullbiometricauthenticator)
(`MMCA.Common.UI/Services/Capabilities/Auth/NullBiometricAuthenticator.cs:4`) simply returns
`false` from both members (`NullBiometricAuthenticator.cs:7-12`),
[NullShareService](#nullshareservice), [NullClipboardService](#nullclipboardservice) and their
siblings do nothing, and
[AlwaysOnlineConnectivityStatusService](#alwaysonlineconnectivitystatusservice) reports permanent
connectivity through an event whose add/remove accessors are deliberately empty because it is never
raised
(`MMCA.Common.UI/Services/Capabilities/DeviceStatus/AlwaysOnlineConnectivityStatusService.cs:10-27`),
which is the correct answer on Blazor Server, where a lost connection tears down the circuit itself
(`MMCA.Common.UI/Services/Capabilities/DeviceStatus/IConnectivityStatusService.cs:3-9`). These are what make it
safe for a shared component to call a capability unconditionally: the null implementation answers
"not available here" honestly and the component hides the corresponding affordance. The **MAUI**
family lives in `MMCA.Common.UI.Maui.Capabilities` and wraps the real platform APIs:
[MauiFormFactor](#mauiformfactor) (`MMCA.Common.UI.Maui/Capabilities/MauiFormFactor.cs:12`) reads
`DeviceInfo.Idiom` and `DeviceInfo.Platform` (`MauiFormFactor.cs:15,18`), and its siblings drive MAUI
Essentials, the MAUI Community Toolkit, Plugin.LocalNotification, and ZXing.Net.MAUI. Assistive
technology is the tidiest illustration of all three families at once:
[IAccessibilityAnnouncer](#iaccessibilityannouncer)
(`MMCA.Common.UI/Services/Capabilities/Accessibility/IAccessibilityAnnouncer.cs:9`) is a one-method contract for
speaking events a sighted user perceives visually, a live poll opening or the unread badge
incrementing (`IAccessibilityAnnouncer.cs:3-8`);
[BrowserAccessibilityAnnouncer](#browseraccessibilityannouncer) writes into a visually hidden
`aria-live="polite"` region created on first use by the shared JS module
(`MMCA.Common.UI/Services/Capabilities/Accessibility/BrowserAccessibilityAnnouncer.cs:4-6,16-19`),
[MauiAccessibilityAnnouncer](#mauiaccessibilityannouncer) forwards to `SemanticScreenReader.Default`
and swallows `FeatureNotSupportedException` where no screen-reader integration exists
(`MMCA.Common.UI.Maui/Capabilities/Accessibility/MauiAccessibilityAnnouncer.cs:16-21`), and
[NullAccessibilityAnnouncer](#nullaccessibilityannouncer) is the silent default
(`MMCA.Common.UI/Services/Capabilities/Accessibility/NullAccessibilityAnnouncer.cs:4,7`). One call site,
right behavior on all three heads, which is `[Rubric §21, Accessibility]` bought at the composition
layer instead of page by page.

**The browser family and its prerender-safe contract.** The **browser** family lives in
`MMCA.Common.UI.Services.Capabilities.Browser` and reaches the device through JavaScript interop, but
it never calls `IJSRuntime` directly. Every browser service depends on
[CapabilitiesJsModule](#capabilitiesjsmodule)
(`MMCA.Common.UI/Services/Capabilities/CapabilitiesJsModule.cs:12`), a lazy accessor built
over [LazyJsModule](group-15-common-ui-framework.md#lazyjsmodule) for the single
`./_content/MMCA.Common.UI/capabilities-interop.js` module (`CapabilitiesJsModule.cs:14,19`)
registered once per circuit (`DependencyInjection.cs:112-113`). Its `InvokeOrDefaultAsync<T>`
(`CapabilitiesJsModule.cs:26`) is the degradation contract that makes browser capabilities usable
during server-side prerender: it wraps the import-and-invoke in a `try` that swallows the entire
JS-unavailable exception family (`InvalidOperationException` for an un-hydrated prerender,
`JSDisconnectedException` for a torn-down circuit, and `JSException` for a throwing browser API) and
returns `default` (`CapabilitiesJsModule.cs:36-48`); disposal delegates to the same lazy module
(`CapabilitiesJsModule.cs:52`). So [BrowserShareService](#browsershareservice)
(`MMCA.Common.UI/Services/Capabilities/Interop/BrowserShareService.cs:8`) invoking `shareLink`
against `navigator.share` reads the nullable result as `shared == true`
(`BrowserShareService.cs:20-23`) and degrades to "did not share" during prerender instead of
throwing, exactly as the null implementation would; file sharing has no browser primitive at all, so
it answers `false` outright (`BrowserShareService.cs:27-28`). Plain-text sharing (the in-app
diagnostics log, for instance) is a default interface member on
[IShareService](#ishareservice) that answers `false` so the caller falls back to the clipboard
(`MMCA.Common.UI/Services/Capabilities/Interop/IShareService.cs:19-25`); only
[MauiShareService](#mauishareservice) overrides it with the native share sheet
(`MMCA.Common.UI.Maui/Capabilities/Interop/MauiShareService.cs:53`). Not every browser adapter needs the
module: [BrowserMapNavigationService](#browsermapnavigationservice)
(`MMCA.Common.UI/Services/Capabilities/Geo/BrowserMapNavigationService.cs:9`) composes over the
host's [IExternalLinkService](#iexternallinkservice) instead, because the web has no native maps
app, so it escapes the address onto the public Google Maps search URL and opens that in a new tab
(`BrowserMapNavigationService.cs:5-7,14,24-29`), registered `Scoped` with its browser siblings
(`DependencyInjection.cs:122`). The module is not browser-only either: a MAUI head registers the same
scoped `CapabilitiesJsModule` through
[MauiCapabilitiesJsModuleRegistration](#mauicapabilitiesjsmoduleregistration)
(`MMCA.Common.UI.Maui/Capabilities/Interop/MauiCapabilitiesJsModuleRegistration.cs:23,28-31`), called
at the end of `AddMauiDeviceCapabilities` (`MMCA.Common.UI.Maui/DependencyInjection.cs:106-109`),
because the sign-in-link, confirm-email and reset-password pages read their credential out of the URL
fragment through it and resolve it optionally, so a head without it silently read a null fragment and
reported every link as incomplete; `BlazorWebView` serves the RCL assets under `_content/` like a
browser host, so the module works unchanged
(`MauiCapabilitiesJsModuleRegistration.cs:11-17`). It is an internal `TryAddScoped`, kept free of
MAUI APIs so the framework's plain `net10.0`/`net11.0` test project can compile it as linked source
(`MauiCapabilitiesJsModuleRegistration.cs:1-5,18-21`). That is the
`[Rubric §22, Responsive/Cross-Browser]` and `[Rubric §23, Front-End Performance]` discipline which
lets the same component prerender on the server and hydrate in the browser with no capability check
at every call site.

**Passkeys: a browser-only capability with its own module.** WebAuthn sign-in
([ADR-139](https://ivanball.github.io/docs/adr/139-passkeys-webauthn-opt-in-sign-in.html),
`Website/docs-src/adr/139-passkeys-webauthn-opt-in-sign-in.md`) is the newest contract and the one
capability that only the browser heads back. [IPasskeyCapability](#ipasskeycapability)
(`MMCA.Common.UI/Services/Capabilities/Auth/IPasskeyCapability.cs:16`) runs the browser half of a
ceremony: an `IsAvailable` flag, `CreateAsync` and `GetAsync` for `navigator.credentials.create` and
`.get`, and three members for autofill (conditional mediation), `IsAutofillAvailableAsync`,
`StartAutofillAsync` and `CancelAutofillAsync` (`IPasskeyCapability.cs:19,25,31,40,50,54`). Options
and credentials cross as `JsonElement` in the WebAuthn `*JSON` shapes, exactly what the API's passkey
endpoints take and return, so nothing in between has to understand them
(`IPasskeyCapability.cs:11-15`), and the autofill probe is asked before any sign-in options are
requested, so a browser without autofill never makes the server store a challenge
(`IPasskeyCapability.cs:33-37`). [BrowserPasskeyCapability](#browserpasskeycapability)
(`MMCA.Common.UI/Services/Capabilities/Auth/BrowserPasskeyCapability.cs:14`) does not use the shared
capabilities module: it owns a [LazyJsModule](group-15-common-ui-framework.md#lazyjsmodule) over
`./_content/MMCA.Common.UI/passkeys.js` (`BrowserPasskeyCapability.cs:16,22,27`). It reports
`IsAvailable` as always true on a browser head and leaves the per-browser WebAuthn check to the
module at ceremony time (`BrowserPasskeyCapability.cs:29-34`). Each ceremony runs under its own
five-minute `CeremonyTimeout`, linked to the caller's token, because the prompt waits on a person
finding a security key (`BrowserPasskeyCapability.cs:18-20,104-107`). Every interop call is guarded by
the shared `JsInteropFailure.IsUnavailable` filter, which matches `InvalidOperationException`
(prerender), `JSDisconnectedException`, `JSException` and `OperationCanceledException` (so also the
`TaskCanceledException` of an outlived timeout) (`MMCA.Common.UI/Common/JsInteropFailure.cs:27-31`):
the autofill probe and start answer `false` (`BrowserPasskeyCapability.cs:52-56,71-74`), and a ceremony
degrades to a `null` credential, with an extra condition on the ceremony filter that lets the caller's
own cancellation propagate (`BrowserPasskeyCapability.cs:113-118`).
Autofill needs a callback from JS into .NET: [AutofillCallback](#autofillcallback), an internal
nested class whose `[JSInvokable]` `OnAutofillCredential` hands the picked assertion to the caller's
delegate (`BrowserPasskeyCapability.cs:121-130`), wrapped in a `DotNetObjectReference` that is
replaced on every `StartAutofillAsync` and released on dispose
(`BrowserPasskeyCapability.cs:23,64-65,97-102`); `CancelAutofillAsync` is a no-op when the module was
never imported (`BrowserPasskeyCapability.cs:78-83`). Holding that callback is why the registration
is `Scoped`, one per circuit (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:125-126`).
Every other head, MAUI included, keeps the `TryAdd` default
[UnavailablePasskeyCapability](#unavailablepasskeycapability)
(`DependencyInjection.cs:59-61`), which reports unavailable and answers `null` or `false` from every
member (`MMCA.Common.UI/Services/Capabilities/Auth/UnavailablePasskeyCapability.cs:10,13-31`), so the
shared [Login](group-15-common-ui-framework.md#login) page and
[PasskeysPanel](group-15-common-ui-framework.md#passkeyspanel) hide their passkey affordances there
(`UnavailablePasskeyCapability.cs:5-9`; `MMCA.Common.UI/Pages/Auth/Login.razor.cs:202`,
`MMCA.Common.UI/Components/Auth/PasskeysPanel.razor.cs:41`). `[Rubric §11, Security]` and
`[Rubric §26, Front-End Security]`.

**Form-factor detection across the trio.** [IFormFactor](#iformfactor)
(`MMCA.Common.UI/Services/IFormFactor.cs:7`) is the smallest capability, two strings describing the
device and the platform (`IFormFactor.cs:10,13`), and it is the one contract with three genuinely
different, hoisted implementations: [WebFormFactor](#webformfactor)
(`MMCA.Common.UI.Web/Services/WebFormFactor.cs:12`) reports `"Web"` for the server head
(`WebFormFactor.cs:15`), [WasmFormFactor](#wasmformfactor)
(`MMCA.Common.UI/Services/WasmFormFactor.cs:9`) reports `"WebAssembly"` for the browser runtime
(`WasmFormFactor.cs:12`), and [MauiFormFactor](#mauiformfactor) reports the real device idiom plus
platform and version (`MauiFormFactor.cs:15,18`). Each head registers its own, and
`AddMauiFormFactor` (`MMCA.Common.UI.Maui/DependencyInjection.cs:176-177`) is kept deliberately
separate from the capability bundle so a head that still registers its own implementation keeps
last-registration-wins control (`MMCA.Common.UI.Maui/DependencyInjection.cs:171-174`). The trio is
the concrete illustration of why this whole group exists: identical shared components read
`GetFormFactor()` and `GetPlatform()` and adapt, and the answer to "what am I running on" is
injected, not detected inline.

**Camera scanning, the opt-in capability.** Barcode and QR scanning is the one capability that even a
native head does not get by default, and it shows the composition rule taken one step further.
[IBarcodeScannerService](#ibarcodescannerservice)
(`MMCA.Common.UI/Services/Capabilities/Media/IBarcodeScannerService.cs:16`) is an `IsSupported`
flag, an `EnsureCameraAccessAsync` that requests the camera permission and answers `false` when it
is denied so the caller can explain why scanning did not start, a `ScanAsync` that returns the first
decoded payload or `null`, and a `ScanContinuouslyAsync` session for scanning code after code
(`IBarcodeScannerService.cs:19,21-26,28-32,57`). A denied permission, a cancelled scan, an
unsupported head, and a cancelled token all collapse to the same `null` (or, for a session, to a
session that simply ends); the one exception that escapes is the caller's own, thrown from its
`onScanned` callback and handed back after the camera surface closes, because swallowing it would
hide the caller's bug; and the contract states outright that the scanned payload is untrusted input
to validate before acting on it (`IBarcodeScannerService.cs:3-14`, `[Rubric §26, Front-End Security]`).
The session member exists for a check-in desk: each payload goes to the callback, which returns
outcome text to show the operator (for example "Checked in"), and the next scan waits for it
(`IBarcodeScannerService.cs:34-48`). It is a default interface member that loops `ScanAsync` until a
`null`, so an implementation with no continuous surface needs no change; it has nowhere to show the
outcome text, and it treats an `OperationCanceledException` after cancellation as the session ending
rather than a fault (`IBarcodeScannerService.cs:51-56,63-84`). Both the default and the MAUI session
skip repeats through [RepeatScanFilter](#repeatscanfilter)
(`MMCA.Common.UI/Services/Capabilities/Media/RepeatScanFilter.cs:12`), an internal class over an
injected `TimeProvider`: a camera decodes the code in its frame again and again, and without the
filter the check-in loop submitted the same code about once a second while the operator held it up
(`RepeatScanFilter.cs:3-9`). It remembers only the latest payload, compares ordinally, and restarts
the window on every sighting, so a code held in view is handled once and again only after it has
been out of view for the five-second `RepeatWindow`, a constant because it is a property of handheld
scanning rather than of an app (`RepeatScanFilter.cs:14-20,31-41`; used at
`IBarcodeScannerService.cs:64,75`). Browsers have no shared
camera-scanning primitive, so web heads keep [NullBarcodeScannerService](#nullbarcodescannerservice)
(`MMCA.Common.UI/Services/Capabilities/Media/NullBarcodeScannerService.cs:9`) and hide the button
(`NullBarcodeScannerService.cs:12`). On MAUI the override is opt-in through `UseCommonBarcodeScanner`
rather than folded into the bundle, because a head that never scans should ship neither the ZXing
camera handler nor a camera permission declaration
(`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:92-97,114-125`, and the default's own comment at
`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:77-80`).
[MauiBarcodeScannerService](#mauibarcodescannerservice)
(`MMCA.Common.UI.Maui/Capabilities/Media/MauiBarcodeScannerService.cs:26`) reports support on Android and
iOS only (`MauiBarcodeScannerService.cs:48-55`), requests the camera permission on the main thread
before any page opens, because a camera view opened without it stays black, so a denial or an
undeclared permission reads as `null` with no page shown
(`MauiBarcodeScannerService.cs:10-13,58-75,78-83,153-163`), then pushes
[BarcodeScanPage](#barcodescanpage) modally over the current window page and pops it once, in a
`finally` (`MauiBarcodeScannerService.cs:165-191,282-291`). Its continuous session keeps one modal page
open for the whole session rather than one per code: on a decode the camera pauses, the callback runs
on the main thread with a token that is also cancelled when the operator ends the session, the text it
returns replaces the previous outcome over the camera view, and detection resumes after a 1.5-second
`OutcomeDwell`, which a repeat waits out too (`MauiBarcodeScannerService.cs:102-116,151,198-242,249-280`).
A callback exception is captured and rethrown with its original stack only after the page is popped,
while a denied camera or a missing window ends the session quietly
(`MauiBarcodeScannerService.cs:123-142,267-272`). The page itself is built in code rather than XAML so
the package ships no compiled resource dictionary, and it is `partial` only because CsWinRT1028
requires it on the windows TFM (`MMCA.Common.UI.Maui/Capabilities/Media/BarcodeScanPage.cs:9-10,21-26`).
It restricts decoding to two-dimensional formats to cut false positives on a shaky handheld frame
(`BarcodeScanPage.cs:52-54`) and detects only while the service waits on `NextDecodeAsync`: an
interlocked flag lets exactly one frame through per wait and the camera pauses on the hit
(`BarcodeScanPage.cs:12-13,35-39,110-122,178-190`). The outcome line sits over the bottom of the camera
view and is announced to a screen reader (`BarcodeScanPage.cs:63-74,124-139`), and `Cancel` ends the
session exactly once from any exit path (cancel button, a consumed back gesture so the service keeps
the single pop, disappearance, the caller's token)
(`BarcodeScanPage.cs:15-18,141-167`). The subtlest detail is
localization: the two page strings are passed as `Func<string>` delegates and invoked once per scan,
because the singleton service is constructed while the app is being built, which is before
[MauiCultureInitializer](#mauicultureinitializer) restores the user's persisted language, so
resolving the text at construction would pin the modal to the device language forever
(`MauiBarcodeScannerService.cs:18-24,87-90`; the registration takes only the delegate form, so there
is no way to hand it fixed text, `MMCA.Common.UI.Maui/HostingDependencyInjection.cs:99-104,114-123`). That
is `[Rubric §27, i18n]` showing up inside a device capability.

**Deep links: one funnel from native navigation into Blazor routing.** The most involved runtime flow
in this group is the deep-link path
([ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html),
`Website/docs-src/adr/043-mobile-deep-links-and-native-oauth-callback.md`).
[IDeepLinkDispatcher](#ideeplinkdispatcher)
(`MMCA.Common.UI/Services/Capabilities/Navigation/IDeepLinkDispatcher.cs:10`) is the single boundary between
native navigation sources (notification taps, home-screen app actions, app links, QR scans) and the
Blazor router. Native code calls `Publish(route)` with an app-relative route
(`IDeepLinkDispatcher.cs:19`); the shared `DeepLinkListener` component (in the UI-components group)
either receives it live via the `RouteRequested` event (`IDeepLinkDispatcher.cs:13`) or drains it
from a buffer after first render (`IDeepLinkDispatcher.cs:22`). The default
[DeepLinkDispatcher](#deeplinkdispatcher)
(`MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkDispatcher.cs:22`) is registered as a singleton
(`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:91-93`) because native callers publish
into it from outside any scope, and it does three jobs. First it validates the shape of the route:
`Publish` throws unless `IsAppRelativeRoute` passes, meaning exactly one leading slash followed by a
non-slash character, no backslash, no control character, and no scheme
(`DeepLinkDispatcher.cs:113-136,228-237`). That check is a security boundary, not tidiness: an exported
Android activity is reachable by an *explicit* intent from any app on the device, and an explicit
intent bypasses the manifest filter's scheme and host constraints, so a hostile caller can hand over
a path like `//attacker.example/p` that resolves protocol-relative against the WebView base and
leaves the app origin entirely (`DeepLinkDispatcher.cs:97-105`, SEC-Common-88 / SEC-ADC-65,
`[Rubric §26, Front-End Security]`). The check is deliberately on the shape and never on the
originating host, because a home-screen widget's host is a placeholder by design
(`DeepLinkDispatcher.cs:106-111`). A native head that receives a whole link calls `TryComposeRoute`
instead, which builds the route from the link's still-encoded path, query and fragment, drops scheme
and host, and also checks the path once percent-decoded (no control character, backslash,
protocol-relative opening or `..` segment), because the router decodes before matching; answering
`false` lets the callback drop a hostile link silently rather than throw
(`DeepLinkDispatcher.cs:138-175,181-196`). Second it delivers each route once, to one listener: a
route goes only to the most recently attached listener, because a plain multicast event fanned one QR
scan out to every `DeepLinkListener` in the task and turned one scan into two posts, and the same
route published again within a two-second `DuplicateWindow`, measured on an injectable
`TimeProvider`, is dropped as the same delivery seen twice
(`DeepLinkDispatcher.cs:10-20,25-28,37-46,48-81,252-256,267`). Third it solves the cold-start race:
`Publish` makes the duplicate check, picks the listener and writes the single-entry, last-write-wins
buffer inside one `Lock`, because doing them as separate steps allowed an interleaving that dropped
the route entirely on a warm-boot deep link, where the native callback thread and the first render
are genuinely concurrent (`DeepLinkDispatcher.cs:31,239-268`); the listener drains it via
`TryConsumePending` under the same lock once it renders (`DeepLinkDispatcher.cs:275-284`), and the
chosen handler is invoked outside the lock so a listener that navigates on the callback never runs
under it (`DeepLinkDispatcher.cs:270-271`). The
event payload is [DeepLinkRouteEventArgs](#deeplinkrouteeventargs), a one-property `EventArgs`
carrying the app-relative route (`MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkRouteEventArgs.cs:4-10`).
On MAUI the bridge is wired by [DeviceCapabilitiesInitializer](#devicecapabilitiesinitializer)
(`MMCA.Common.UI.Maui/DeviceCapabilitiesInitializer.cs:14`), an `IMauiInitializeService` that hooks
`LocalNotificationCenter.Current.NotificationActionTapped`
(`DeviceCapabilitiesInitializer.cs:27`) and republishes the tapped notification's `ReturningData`
route into the dispatcher, skipping dismissals (`DeviceCapabilitiesInitializer.cs:30-42`). The other
end of that loop is [MauiLocalNotificationService](#mauilocalnotificationservice), which copies a
[LocalNotificationRequest](#localnotificationrequest)'s `DeepLinkRoute` into the platform request's
`ReturningData` when it schedules
(`MMCA.Common.UI.Maui/Capabilities/Notifications/MauiLocalNotificationService.cs:56`). All of that wiring is
installed by `UseMauiDeviceCapabilities` on the `MauiAppBuilder`
(`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:40`), which also calls `UseLocalNotification()`
and registers the native capability bundle (`HostingDependencyInjection.cs:42-44`).

**Culture is applied through the same last-wins boundary.** Switching language is host-specific too,
so it hides behind [ICultureApplier](group-15-common-ui-framework.md#icultureapplier): `AddUIShared`
`TryAdd`s the web default that force-loads the server `/culture/set` endpoint, and `UseMauiCulture()`
(folded into `UseMauiDeviceCapabilities` at `MMCA.Common.UI.Maui/HostingDependencyInjection.cs:51`,
defined at `HostingDependencyInjection.cs:138-143`) replaces it with
[MauiCultureApplier](#mauicultureapplier) plus the [MauiCultureInitializer](#mauicultureinitializer)
startup restore, because a hybrid head has no ASP.NET pipeline and would resolve that URL through the
Blazor router, matching no page and rendering not-found
(`MMCA.Common.UI.Maui/Globalization/MauiCultureApplier.cs:8-12`). The applier honors only the
allowlisted cultures (`MauiCultureApplier.cs:32-35`) and persists and activates the culture through
[MauiCultureStore](#mauiculturestore) before it force-loads the WebView, an order the comment calls
load-bearing (`MauiCultureApplier.cs:37-45`); the store resolves the startup culture in the same
precedence order the web heads get from request localization, the stored explicit choice, then the
device locale matched by language, then the framework default
(`MMCA.Common.UI.Maui/Globalization/MauiCultureStore.cs:31-44`), and the initializer applies it
inside `MauiAppBuilder.Build()`, before any window exists, so the first render is already in the
right language (`MMCA.Common.UI.Maui/Globalization/MauiCultureInitializer.cs:14,21-22`). That is
[ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) and `[Rubric §27, i18n]`
meeting this group's composition rule.

**The Day/Dark mode reaches the native chrome before the WebView paints.** The theme preference
([ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)) lives in the WebView's
storage, which nothing native can read until Blazor has started, so without a native copy a cold dark
launch draws the page behind the WebView light first
(`MMCA.Common.UI.Maui/Theme/MauiThemeStore.cs:3-13`). [MauiThemeStore](#mauithemestore)
(`MauiThemeStore.cs:15`) is that copy: an internal static class over `Preferences.Default` under the
`mmca.theme` key, read synchronously for the same reason [MauiCultureStore](#mauiculturestore) is
(`MauiThemeStore.cs:11-12,21`). `Save` writes `"dark"` or `"light"` (`MauiThemeStore.cs:23-28`),
`ReadStoredIsDarkMode` maps them back and answers `null` for a first launch or an unrecognized value
(`MauiThemeStore.cs:37-42`), and `ApplyStoredTheme` sets `Application.UserAppTheme` only when a mode
is stored, an application exists, and the theme actually differs, so a first launch keeps following
the OS exactly as the web preference does (`MauiThemeStore.cs:44-65`). Three callers close the loop.
The `NativeThemeSync` layout component, which a hybrid head renders through an `IUIModule`'s
`LayoutComponentTypes`, mirrors every resolved or toggled mode into the store and onto
`UserAppTheme` (`MMCA.Common.UI.Maui/Components/NativeThemeSync.razor:14-17,20,36-56`);
[MainPageBase](#mainpagebase) applies the stored mode from its constructor, on the startup path ahead
of the first WebView frame (`MMCA.Common.UI.Maui/MainPageBase.cs:23-28`); and
[MauiInitialThemeModeSource](#mauiinitialthememodesource)
(`MMCA.Common.UI.Maui/Theme/MauiInitialThemeModeSource.cs:12`) implements
[IInitialThemeModeSource](group-15-common-ui-framework.md#iinitialthememodesource) by reading the
store on every access rather than caching it, so `MmcaThemeProviders` renders its first frame in the
stored mode instead of light-then-dark and a value saved later in the session is never stale
(`MauiInitialThemeModeSource.cs:5-11,15`). The source is registered as a singleton in the native
bundle (`MMCA.Common.UI.Maui/DependencyInjection.cs:82-84`), so the shared theme components ask one
injected question and only the hybrid head answers it from native storage, the
`[Rubric §18, UI Architecture]` move this whole group is built on.

**Wired-but-inert capabilities.** A recurring, honest theme in this layer is capabilities that are
fully registered but deliberately do nothing yet, because their real backing requires credentials or
a later feature wave. Native push
([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html),
`Website/docs-src/adr/044-native-push-delivery.md`) registers a real
[IPushRegistrationService](#ipushregistrationservice)
(`MMCA.Common.UI/Services/Capabilities/Notifications/IPushRegistrationService.cs:10`) on MAUI heads
(`MMCA.Common.UI.Maui/DependencyInjection.cs:89`), and
[MauiPushRegistrationService](#mauipushregistrationservice) does the real orchestration, minting a
stable installation id into device preferences and `PUT`ting the installation to the API's
`Notifications/Devices` endpoint over the authenticated client
(`MMCA.Common.UI.Maui/Capabilities/Notifications/MauiPushRegistrationService.cs:24,73-75,101-104`).
Registration is serialized end to end behind a `SemaphoreSlim`, because a token callback on a
Firebase thread and the login pass on the renderer could otherwise both mint an id and leave two
server rows for one device (`MauiPushRegistrationService.cs:27,33-53`), and a `409` answer (the id
already belongs to another device, say from a restored backup) replaces the id and retries the `PUT`
once (`MauiPushRegistrationService.cs:78-85`). What keeps the pipeline
inert is the token end: the [IPushDeviceTokenProvider](#ipushdevicetokenprovider) default is
[NullPushDeviceTokenProvider](#nullpushdevicetokenprovider), which always yields `null`
(`MMCA.Common.UI/Services/Capabilities/Notifications/NullPushDeviceTokenProvider.cs:12-13`), so a head
that does not opt in stays registered-but-tokenless
(`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:64-68`). The credentialed providers do
exist in the MAUI package behind TFM guards, `FcmPushDeviceTokenProvider` on Android and
`ApnsPushDeviceTokenProvider` on iOS/MacCatalyst, registered by `AddMauiPushDeviceTokenProvider`
(`MMCA.Common.UI.Maui/DependencyInjection.cs:151-159`), but both are configuration-gated
(`Push:Fcm` credentials, `Push:Apns:Enabled`), so a head with no push configuration stays inert even
after calling it (`MMCA.Common.UI.Maui/Capabilities/Notifications/FcmPushDeviceTokenProvider.cs:14-16`,
`MMCA.Common.UI.Maui/Capabilities/Notifications/ApnsPushDeviceTokenProvider.cs:13-15`). The
[IExternalAuthBroker](#iexternalauthbroker)
(`MMCA.Common.UI/Services/Capabilities/Auth/IExternalAuthBroker.cs:10`) defaults to
[UnavailableExternalAuthBroker](#unavailableexternalauthbroker) so web heads keep their existing
anchor-href OAuth flow (`DependencyInjection.cs:57`); its `SignInAsync` answers
`ExternalSignInResult.Failed()`
(`MMCA.Common.UI/Services/Capabilities/Auth/UnavailableExternalAuthBroker.cs:13-14`). The broker
returns [ExternalSignInResult](#externalsigninresult) rather than a bare `bool`
(`IExternalAuthBroker.cs:21`): a sealed class with a private constructor, a shared `Success` instance
and a `Failed(errorCode)` factory, which carries the server's refusal code (for example
`Auth.ExternalEmailNotVerified`) so the Login page shows the same mapped refusal the web flow shows
instead of a generic "try again" for a sign-in that can never succeed
(`MMCA.Common.UI/Services/Capabilities/Auth/ExternalSignInResult.cs:3-9,11-15,18,27,32`). On MAUI the
callback's server error flows straight into that factory, and a received code ends in `Success`
(`MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs:127,139`).
[MauiExternalAuthBroker](#mauiexternalauthbroker) reports `IsAvailable == false` until the head
configures `OAuth:MobileRedirectScheme`
(`MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs:50,54`), which is also why it is the one
`Scoped` registration in the native bundle: it navigates through the circuit's `NavigationManager`
after the system-browser round trip (`MMCA.Common.UI.Maui/DependencyInjection.cs:101-104`). Media
picking is the same shape read the other way: [IMediaPickerService](#imediapickerservice) exposes
`IsSupported` (`MMCA.Common.UI/Services/Capabilities/Media/IMediaPickerService.cs:12`) so web heads render
a plain `InputFile` instead, "the affordance switch, not a degraded path"
(`IMediaPickerService.cs:6-7`,
[ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html)). Biometrics
are the same shape resolved: web heads keep [NullBiometricAuthenticator](#nullbiometricauthenticator),
which reports unavailable so the app-lock toggle stays hidden
(`MMCA.Common.UI/Services/Capabilities/Auth/NullBiometricAuthenticator.cs:3-4`), while native heads
register [MauiBiometricAuthenticator](#mauibiometricauthenticator)
(`MMCA.Common.UI.Maui/DependencyInjection.cs:79`) and the feature stays behind the opt-in
[DevicePreferenceKeys](#devicepreferencekeys) `AppLockEnabled` preference
(`MMCA.Common.UI/Services/Capabilities/DeviceStorage/DevicePreferenceKeys.cs:9-10`). This "contract present,
behavior inert" pattern is what lets shared components be written against the full capability surface
today while the platform work ships incrementally; each null default is a truthful
`IsAvailable == false` that hides its affordance rather than a stub that lies.

**App lifecycle: the contract that re-arms the app lock.**
[IAppLifecycleNotifier](#iapplifecyclenotifier)
(`MMCA.Common.UI/Services/Capabilities/DeviceStatus/IAppLifecycleNotifier.cs:13`) reports the app
leaving the foreground and coming back: one `Resumed` event and the two signals a native host calls,
`NotifyEnteredBackground` and `NotifyResumed` (`IAppLifecycleNotifier.cs:16,19,25`). It exists because
a hybrid head keeps its Blazor render tree alive across a background/foreground cycle, so a gate that
engages only at first render stays open for whoever picks the device up next; web heads never raise
these events, which is the correct answer there because there is no app lock on the web
(`IAppLifecycleNotifier.cs:6-11`). The default [AppLifecycleNotifier](#applifecyclenotifier)
(`MMCA.Common.UI/Services/Capabilities/DeviceStatus/AppLifecycleNotifier.cs:9`) is TryAdd-registered
as a singleton for the same reason the deep-link dispatcher is, the native callbacks run outside any
scope (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:95-97`). It timestamps the
background entry under a `Lock` against an injectable `TimeProvider` that defaults to the system
clock, so the interval is testable rather than wall-clock bound (`AppLifecycleNotifier.cs:9,11-12,20-26`),
then raises `Resumed` with the elapsed time, falling back to `TimeSpan.Zero` for a resume with no
matching pause and clamping a negative interval to zero (`AppLifecycleNotifier.cs:29-41`). The payload
[AppResumedEventArgs](#appresumedeventargs)
(`MMCA.Common.UI/Services/Capabilities/DeviceStatus/AppResumedEventArgs.cs:8`) is one property,
`BackgroundDuration` (`AppResumedEventArgs.cs:11`). The native end is
[WindowLifecycleExtensions](#windowlifecycleextensions)
(`MMCA.Common.UI.Maui/WindowLifecycleExtensions.cs:22`), an `extension(Window)` member whose
`AttachMmcaAppLifecycle` forwards the MAUI window's `Stopped` and `Resumed` events into the notifier
(`WindowLifecycleExtensions.cs:24,33,44-45`); it resolves the notifier with `GetService` and returns
the window untouched when a head registered none, so calling it is safe on any host
(`WindowLifecycleExtensions.cs:38-42`), and the doc comment carries the one-call recipe for a head's
`App.CreateWindow` override (`WindowLifecycleExtensions.cs:11-19`). The consumer that closes the loop
is the shared [BiometricGate](group-15-common-ui-framework.md#biometricgate) component, which
subscribes on initialize and unsubscribes on dispose
(`MMCA.Common.UI/Components/Capabilities/BiometricGate.razor:10`,
`MMCA.Common.UI/Components/Capabilities/BiometricGate.razor.cs:78,100,125`) and re-locks only when the
app was away longer than its `ReLockAfter` threshold, 30 seconds by default
(`BiometricGate.razor.cs:25,95-99`). That threshold is why the event carries a duration at all: a
lock that fired on every task-switch flicker would train users to defeat it. `[Rubric §26, Front-End
Security]` and `[Rubric §11, Security]`.

**Device preferences and the per-head lifetime split.** [IDevicePreferences](#idevicepreferences)
(`MMCA.Common.UI/Services/Capabilities/DeviceStorage/IDevicePreferences.cs:11`) stores per-device settings
(reminder lead time, haptics toggle, app-lock) that describe *this device* and never roam to the
server, which is why it is distinct from the server-side per-user preferences
(`IDevicePreferences.cs:4-9`). It exposes an `IsPersistent` flag (`IDevicePreferences.cs:18`) so a
head can hide device-settings UI where storage is ephemeral. The three implementations show the
lifetime story clearly: [MauiDevicePreferences](#mauidevicepreferences) persists JSON-encoded values
to native `Preferences.Default` under an `mmca.devicePrefs.` prefix
(`MMCA.Common.UI.Maui/Capabilities/DeviceStorage/MauiDevicePreferences.cs:14,24`),
[BrowserDevicePreferences](#browserdevicepreferences) persists the same shape to `localStorage`
through the shared JS module
(`MMCA.Common.UI/Services/Capabilities/DeviceStorage/BrowserDevicePreferences.cs:12,27-28`), and
[InMemoryDevicePreferences](#inmemorydevicepreferences) is registered `Scoped`
(`DependencyInjection.cs:87-89`) so the Blazor Server fallback holds per-circuit state in a
`ConcurrentDictionary` and reports `IsPersistent == false`
(`MMCA.Common.UI/Services/Capabilities/DeviceStorage/InMemoryDevicePreferences.cs:12,15`). Never storing
secrets here is a documented rule, tokens belong in platform secure storage
(`IDevicePreferences.cs:7`), which ties this into `[Rubric §26, Front-End Security]` and
`[Rubric §11, Security]`.

**The offline cache and why sign-out has to wipe it.** [ILocalCacheStore](#ilocalcachestore)
(`MMCA.Common.UI/Services/Capabilities/DeviceStorage/ILocalCacheStore.cs:9`) is the second storage
contract, a small JSON document cache holding last-known-good UI state for offline rendering
(an offline schedule snapshot, for instance) rather than secrets or query results
(`ILocalCacheStore.cs:3-8`). It is four members plus an `IsAvailable` flag: `SetAsync`, `GetAsync`,
`RemoveAsync` and `ClearAsync` (`ILocalCacheStore.cs:12,16,20,23,36`). `ClearAsync` carries the
security rule on its face and is what sign-out calls: snapshots are written in plaintext, survive
process restarts, and their keys identify a *surface* rather than a user, so leaving them in place
hands the next account on the device the previous account's rows the first time the network is
unavailable; it ships with a no-op default implementation so an existing custom store still compiles,
and every store that actually persists must override it
(`ILocalCacheStore.cs:25-36`, `[Rubric §26, Front-End Security]`). All three adapters are here.
[NullLocalCacheStore](#nulllocalcachestore) is the TryAdd default, unavailable with reads returning
`default` (`MMCA.Common.UI/Services/Capabilities/DeviceStorage/NullLocalCacheStore.cs:4,7,14-15`,
registered at `MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:62`), which is the right
answer on Blazor Server where SSR always has the live API. [BrowserLocalCacheStore](#browserlocalcachestore)
puts the documents in `localStorage` under an `mmca.localCache.` prefix through the shared JS module
(`MMCA.Common.UI/Services/Capabilities/DeviceStorage/BrowserLocalCacheStore.cs:10,12,29`) and clears
by prefix rather than wiping the origin's storage (`BrowserLocalCacheStore.cs:67-70`), registered
`Scoped` for browser heads (`DependencyInjection.cs:121`). [MauiLocalCacheStore](#mauilocalcachestore)
writes one JSON file per key into an `mmca-cache` folder under the app data directory, mapping keys
to file names through a conservative character filter because keys are code-controlled rather than
user input, and every IO path is best-effort: a failed write only means a colder next launch, and a
failed or corrupt read returns `default`
(`MMCA.Common.UI.Maui/Capabilities/DeviceStorage/MauiLocalCacheStore.cs:6-14,27-34,53-64`), registered
as a singleton in the native bundle (`MMCA.Common.UI.Maui/DependencyInjection.cs:78`).

**The native shell pieces that ship beside the contracts.** Several members of this group are not
capability contracts at all but the MAUI-side plumbing that ships with them. The token pipeline is
split in two on purpose: [MauiSecureTokenStore](#mauisecuretokenstore)
(`MMCA.Common.UI.Maui/Services/MauiSecureTokenStore.cs:22`) is the raw
[ISecureTokenStore](group-15-common-ui-framework.md#isecuretokenstore), holding both tokens in
`SecureStorage` (Android Keystore, iOS Keychain, Windows DPAPI) with every call guarded so an
OS-invalidated keystore entry degrades to one clean re-login rather than an unhandled throw that
would brick the app on launch (`MauiSecureTokenStore.cs:5-21`); it writes the refresh token first and
drops both entries on a partial failure so storage is never a mismatched pair
(`MauiSecureTokenStore.cs:34-53`). The managed half above it is no longer MAUI code: the shared
[SecureStoreTokenStorageService](group-15-common-ui-framework.md#securestoretokenstorageservice) in
`MMCA.Common.UI` is the
[ITokenStorageService](group-15-common-ui-framework.md#itokenstorageservice) that adds the expiry
check, the single-flight refresh and the end-of-session clear (`MauiSecureTokenStore.cs:16-20`).
Both halves are registered `Scoped` together by `AddCommonMauiTokenStorage()`
(`MMCA.Common.UI.Maui/DependencyInjection.cs:130-134`); the split is what keeps the graph acyclic,
since storage depends on the refresher and the refresher depends on the raw store rather than back on
storage, and the `Scoped` lifetime matches the browser siblings so component code depends on one
lifetime everywhere (`MMCA.Common.UI.Maui/DependencyInjection.cs:121-127`).
[MauiDeviceMetadataReporter](#mauidevicemetadatareporter)
(`MMCA.Common.UI.Maui/Services/MauiDeviceMetadataReporter.cs:22`) is the native
[IDeviceMetadataReporter](group-15-common-ui-framework.md#idevicemetadatareporter): it reads the
device's name, model, manufacturer, platform, idiom and physical-or-virtual type from `DeviceInfo`,
adds a per-install id, and `PUT`s that to `auth/sessions/current/device` over the authenticated
`APIClient`, whose bearer names the session the server records it on
(`MauiDeviceMetadataReporter.cs:8-12,30-47`). The id is a random GUID minted on first use and kept
under its own `mmca.device.installationId` key in [IDevicePreferences](#idevicepreferences), because
iOS exposes no stable device identifier, and it is deliberately not the push installation id, which
the push service replaces on a collision (`MauiDeviceMetadataReporter.cs:14-17,27,68-79`). The report
never throws: a rejected status or an exception is logged and answers `false`, so the refresh backfill
retries and the session keeps its user-agent description
(`MauiDeviceMetadataReporter.cs:17-18,49-65,81-85`). Web heads keep the `TryAdd` default
[NullDeviceMetadataReporter](group-15-common-ui-framework.md#nulldevicemetadatareporter), since their
sessions are described from the user agent
(`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:70-72`); the MAUI bundle registers the
reporter as a singleton because the once-per-process backfill is tracked per reporter instance, and it
is sent after each sign-in and, until one report succeeds, after a token refresh
(`MMCA.Common.UI.Maui/DependencyInjection.cs:91-95`). [MauiAppUserAgentHandler](#mauiappuseragenthandler)
(`MMCA.Common.UI.Maui/Services/MauiAppUserAgentHandler.cs:14`) is the native head's identity on the
wire: an internal `DelegatingHandler` that replaces, rather than appends to, the platform's default
`User-Agent` on every `APIClient` request with one built once per process by
[AppUserAgent](group-15-common-ui-framework.md#appuseragent) from `AppInfo` and `DeviceInfo`
(`MauiAppUserAgentHandler.cs:21-25,32-35`), so the refresh session the server records at login,
register and refresh names the app and the signed-in devices list reads "{App} app on {Platform}"
rather than "Unrecognized device"; the browser heads get the visitor's own header through
[BrowserOriginHandler](group-15-common-ui-framework.md#browseroriginhandler) instead
(`MauiAppUserAgentHandler.cs:5-12`). `AddCommonMauiAppUserAgent()` registers it transient and
appends it to the `APIClient` that `AddUIShared` already registered, so it is called after
`AddUIShared` (`MMCA.Common.UI.Maui/DependencyInjection.cs:187-197`). [MainPageBase](#mainpagebase)
(`MMCA.Common.UI.Maui/MainPageBase.cs:21`) is the `ContentPage` base a hybrid head's XAML points at:
its constructor applies the stored Day/Dark mode described above (`MainPageBase.cs:28`), it consumes
the platform back gesture (`MainPageBase.cs:216-221`), captures the renderer-scoped `IJSRuntime` out
of the `BlazorWebView` through a `TaskCompletionSource` (`MainPageBase.cs:223-224,236-240,248`), and
forwards the press to
[MauiBackNavigationBridge](group-15-common-ui-framework.md#mauibacknavigationbridge)
(`MainPageBase.cs:255`), quitting the app only when the WebView history is at its root, when the
dispatch or the runtime capture fails, or when the interop throws
(`MainPageBase.cs:232-268`). On Android it also hands the page native measurements before the first
load, hooked from `OnHandlerChanging`, the last moment before the web view initializes
(`MainPageBase.cs:100-115`): `MmcaStatusBar/<css px>` and `MmcaNavigationBar/<css px>` tokens appended
to the web view's user agent, because the Android web view reports `env(safe-area-inset-top)` as 0 on
a cold launch and an edge-to-edge app bar would draw under the status bar; `theme-prepaint.js` in
`MMCA.Common.UI` turns each token into a CSS fallback variable the head's spacer reads
(`MainPageBase.cs:117-162`). The same user-agent route carries an `MmcaTheme/dark|light` token from
[MauiThemeStore](#mauithemestore) on Android and, through WKWebView's application name, on iOS and
Mac Catalyst, so a relaunch right after a theme switch paints the mode saved natively rather than the
one the WebView last flushed to its own storage (`MainPageBase.cs:138-141,165-212`). A virtual
`UseDarkStatusBarIcons` (null by default) lets a head pick dark or light Android status bar icons,
applied through the window's insets controller when the handler attaches and again on every app theme
change (`MainPageBase.cs:37-46,52-98`).
[MauiPublicLinkBuilder](#mauipubliclinkbuilder)
(`MMCA.Common.UI.Maui/Services/MauiPublicLinkBuilder.cs:14`) overrides the
[IPublicLinkBuilder](group-15-common-ui-framework.md#ipubliclinkbuilder) so share, copy-link and QR
affordances emit the public web URL pinned in `PublicSite:BaseUrl` rather than the WebView's internal
origin, and it throws at construction when that key is missing
(`MauiPublicLinkBuilder.cs:17,28-32`). Finally [MauiErrorHandlingInitializer](#mauierrorhandlinginitializer)
(`MMCA.Common.UI.Maui/MauiErrorHandlingInitializer.cs:18`), installed by `UseMmcaMauiErrorHandling`
(`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:86-90`), hooks the two process-wide last-chance
handlers (`AppDomain.UnhandledException` and `TaskScheduler.UnobservedTaskException`) behind a static
guard so a head that calls the extension twice does not report every crash twice
(`MauiErrorHandlingInitializer.cs:6-8,28-31`). These are the `[Rubric §11, Security]`,
`[Rubric §25, Navigation & IA]` and `[Rubric §13, Observability & Operability]` concerns that would
otherwise be hand-written in every native head.

**Where this group sits.** The capability contracts are consumed by the shared Blazor components and
pages (the UI-components group), by the connectivity, battery and accessibility surfaces, and by the
deep-link and notification paths. Nothing here references EF Core, the API, or a message broker
directly, apart from the push registration service's authenticated call to the Devices endpoint and
the device metadata reporter's call to the current-session endpoint: it is presentation-edge
adaptation, sitting alongside the rest of `MMCA.Common.UI` at the top of the
dependency flow. Read it as the codebase's answer to a specific hard problem, how to write
device-aware UI once and run it on a server, in a browser, and on a phone, with the platform
differences pushed entirely into injected adapters and the shared components none the wiser. The
governing decisions are
[ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) (the
abstraction itself, the separate MAUI-TFM package, and the opt-in camera scanner),
[ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)
(deep links and the native OAuth callback),
[ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html) (native push delivery),
[ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html) (managed
file storage and avatars, the backing for the media-picker capability), and
[ADR-139](https://ivanball.github.io/docs/adr/139-passkeys-webauthn-opt-in-sign-in.html) (passkeys,
the browser-only WebAuthn capability).

### MauiErrorHandlingInitializer

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui` · `MMCA.Common.UI.Maui/MauiErrorHandlingInitializer.cs:18` · Level 0 · class (sealed partial)

- **What it is**: the startup hook that installs the two process-wide last-chance exception handlers for a MAUI head, `AppDomain.UnhandledException` and `TaskScheduler.UnobservedTaskException`, and reports whatever they catch to the app's logger plus an optional crash-reporter callback (`MMCA.Common.UI.Maui/MauiErrorHandlingInitializer.cs:5-10,18`). A head never constructs it directly: [HostingDependencyInjection](#hostingdependencyinjection)'s `UseMmcaMauiErrorHandling(...)` builds and registers it.
- **Depends on**: no first-party types. Externals: `IMauiInitializeService` (MAUI hosting) as the contract it implements (`MauiErrorHandlingInitializer.cs:18`), `Microsoft.Extensions.Logging` for `ILoggerFactory` / `ILogger` and the `[LoggerMessage]` source generator (`MauiErrorHandlingInitializer.cs:1,127-128`), and the BCL `System.Threading.Lock` type plus `AppDomain` and `TaskScheduler` (`MauiErrorHandlingInitializer.cs:30,70-71`).
- **Concept introduced**: **the last-chance handler, and why it is an initializer rather than a builder call.** Two managed failure modes escape every `try` a component can write: an exception thrown on a thread nobody is awaiting (which reaches `AppDomain.UnhandledException` immediately before the process dies) and a faulted `Task` nobody observed (which the finalizer thread re-raises through `TaskScheduler.UnobservedTaskException` at the next collection). Hooking them needs an `ILogger`, and the container that can supply one only exists once the MAUI app has been built, so the work cannot happen in the builder extension itself. `IMauiInitializeService.Initialize` is the first point where the app and its service provider are both available, which is the same reason [DeviceCapabilitiesInitializer](#devicecapabilitiesinitializer) lives at this layer (`MauiErrorHandlingInitializer.cs:11-16`).
  - `[Rubric §13, Observability & Operability]` §13 assesses whether failures become visible signals instead of silence. This turns two categories of otherwise-invisible crash into a `Critical` log entry under a dedicated category, `MMCA.Common.UI.Maui.UnhandledException` (`MauiErrorHandlingInitializer.cs:26,127`), and gives an app one hook to forward the same event to a real crash reporter.
  - `[Rubric §29, Resilience & Business Continuity]` §29 assesses graceful behavior at the edges. The unobserved-task path is not just reporting: calling `SetObserved()` is what keeps a faulted fire-and-forget task from escalating into a process kill at the next collection (`MauiErrorHandlingInitializer.cs:100-103`).
  - `[Rubric §29, Resilience, Reliability & Business Continuity]` §29 assesses whether infrastructure concerns are composed once instead of scattered. One registration in `MauiProgram` covers the whole process, and no component has to remember anything.
- **Walkthrough**: two public constants name the source tags handed to the callback, `AppDomainSource` = `"AppDomain"` and `TaskSchedulerSource` = `"TaskScheduler"` (`MauiErrorHandlingInitializer.cs:21,24`), so a crash reporter can branch on which path fired without string-matching a message. The logger category is a private constant (`MauiErrorHandlingInitializer.cs:26`). The once-guard is deliberately **static**: `HookSync` (a `Lock`) and the `_hooked` flag (`MauiErrorHandlingInitializer.cs:30-31`), because the events themselves are process-wide statics and a head that called the builder extension twice would otherwise report every crash twice (`MauiErrorHandlingInitializer.cs:28-29`). Instance state is only the optional callback `_onUnhandled` (`MauiErrorHandlingInitializer.cs:33`) and the resolved `_logger` (`MauiErrorHandlingInitializer.cs:35`). The constructor takes the callback and nothing else (`MauiErrorHandlingInitializer.cs:42-43`). `Initialize(IServiceProvider)` null-guards its argument, resolves the logger with `GetService<ILoggerFactory>()?.CreateLogger(...)` rather than `GetRequiredService` so a head that configured no logging still gets the handlers and the callback (it just has nowhere to write), then calls `HookOnce(this)` (`MauiErrorHandlingInitializer.cs:46-55`). `HookOnce` takes the lock, returns immediately if already hooked, otherwise sets the flag and subscribes both handlers; the write lives in a static method precisely because the state it writes is static (S2696), and the first initializer instance to run owns the handlers for the life of the process (`MauiErrorHandlingInitializer.cs:57-73`). `OnAppDomainUnhandledException` reads `e.ExceptionObject`, which is typed as `object` because the runtime can surface a throw that is not a CLR exception at all, and substitutes a stand-in `InvalidOperationException` so the report shape stays uniform for every callback consumer (`MauiErrorHandlingInitializer.cs:75-86`). `OnUnobservedTaskException` calls `e.SetObserved()` **first**, ahead of anything that can throw, then reports `e.Exception` or a stand-in (`MauiErrorHandlingInitializer.cs:96-107`). Both handler bodies wrap everything in a catch-all with CA1031 suppressed and the reason inline: on the last-chance path there is no outer handler left to tell, and the logger may be the very thing that just failed (`MauiErrorHandlingInitializer.cs:87-93,108-114`). `Report` logs when a logger exists and then invokes the callback (`MauiErrorHandlingInitializer.cs:117-125`), and the log itself is a source-generated `[LoggerMessage]` at `LogLevel.Critical` (`MauiErrorHandlingInitializer.cs:127-128`), so the hot-path allocation of a formatted message is avoided even here.
- **Why it's built this way**: the ordering rules that govern the rest of this group do not apply to this one call, and the XML doc on `UseMmcaMauiErrorHandling` says so: because the handlers are installed when the app is *built*, a logging provider registered after the call is still picked up (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:72-76`). The swallow-everything handler bodies are a deliberate trade: a crash reporter that throws on the last-chance path replaces one crash with a worse one (`MauiErrorHandlingInitializer.cs:87,108-114`). The static once-guard is the only correct shape given that the underlying events are process-wide.
- **Where it's used**: registered as an `IMauiInitializeService` singleton **instance** (not a type registration, because the callback has to be captured) by `UseMmcaMauiErrorHandling(...)` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:86-90`). Both MAUI heads call it with no callback: ADC at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs:119` and Store at `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiProgram.cs:74`, each with an inline comment restating that the call is ordering-insensitive (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs:114-118`).
- **Caveats / not-in-source**: this catches managed exceptions only. Anything that never becomes a CLR exception (a native crash such as SIGSEGV, an Objective-C `NSException` on iOS, an Android ANR, a stack overflow, or a fail-fast) tears the process down below the runtime and no managed handler runs, so a head needing full crash coverage still pairs this with a platform crash reporter (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:64-68`). Not determinable from source: whether any head actually supplies an `onUnhandled` callback in a shipped configuration; both call sites read as parameterless today.

### BarcodeScanPage

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Media` · `MMCA.Common.UI.Maui/Capabilities/Media/BarcodeScanPage.cs:26` · Level 0 · class (internal sealed partial)

- **What it is**: the modal scan surface behind [MauiBarcodeScannerService](#mauibarcodescannerservice): a full-bleed ZXing camera reader with a cancel button underneath and, for a continuous session, an outcome line over the bottom of the camera view. It is built in C# rather than XAML so the package ships no compiled resource dictionary and the page stays an implementation detail of the service (`MMCA.Common.UI.Maui/Capabilities/Media/BarcodeScanPage.cs:6-10`).
- **Depends on**: no first-party types (it is `internal`, and only its owning service constructs it). Externals: `ZXing.Net.Maui` / `ZXing.Net.Maui.Controls` for `CameraBarcodeReaderView`, `BarcodeReaderOptions` and `BarcodeDetectionEventArgs` (`BarcodeScanPage.cs:1-2`), MAUI's `ContentPage`, `Grid`, `Label`, `Button`, `SemanticProperties` and `SemanticScreenReader`, and BCL `TaskCompletionSource<T>`, `Volatile` and `Interlocked`.
- **Concept introduced**: *a session completion source separate from a per-wait decode source*. The page owns two kinds of completion. `_ended` is the session: it completes once, on whichever exit path comes first (the cancel button, the platform back gesture, the page disappearing, the caller's token, or the service closing it), and every one of those routes through `Cancel()`, whose `TrySetResult` makes the first exit win and the rest no-ops (`BarcodeScanPage.cs:16-18`, `:142-151`). `_decode` is one wait: each `NextDecodeAsync` call replaces it and turns detection on, and the first decoded frame resolves it and pauses the camera, so each wait yields exactly one payload however many frames the camera decodes in the meantime (`:12-13`, `:35-39`). A single-scan caller asks for one decode; a continuous session asks again and again on the same page.
  - `[Rubric §2, Design Patterns]` §2 assesses whether recognized patterns are applied deliberately rather than improvised. This is a promise/completion-source adapter over an event-driven control, the same mechanism [MauiSpeechToTextService](#mauispeechtotextservice) uses for the recognizer, applied here to a whole navigation surface, with an `Interlocked.Exchange` gate as the one-frame-per-wait latch (`BarcodeScanPage.cs:181`).
  - `[Rubric §21, Accessibility]` §21 assesses whether every interactive surface is reachable and describable without sight. The reader and the cancel button get an explicit `SemanticProperties.SetDescription` (`BarcodeScanPage.cs:61`, `:82`), the page `Title` is the same camera description (`:96`), and an outcome shown over the camera is both described and announced through `SemanticScreenReader.Default.Announce`, so a screen-reader user hears "Checked in" as a sighted operator sees it (`:134-137`).
  - `[Rubric §25, Navigation & IA]` §25 assesses whether navigation state stays coherent. `OnBackButtonPressed` deliberately consumes the gesture instead of letting the platform pop, because the service owns the single `PopModalAsync` and a double pop would remove whatever page came next (`BarcodeScanPage.cs:154-160`).
- **Walkthrough**
  - `_ended` (`BarcodeScanPage.cs:28-29`): the session's `TaskCompletionSource<string?>`, constructed with `TaskCreationOptions.RunContinuationsAsynchronously`, so a continuation never runs inline on the thread that ends the session.
  - `_reader`, `_outcome`, `_onEnded` (`BarcodeScanPage.cs:31-33`): the `CameraBarcodeReaderView`, the outcome `Label`, and the optional callback run once when the session ends.
  - `_decode` / `_wantDecode` (`BarcodeScanPage.cs:38-39`): the current wait's completion source and a 0/1 flag that is 1 while a decode is wanted. The camera raises `BarcodesDetected` off the main thread frame after frame, so the exchange on this flag lets exactly one frame through per wait (`:35-37`).
  - The constructor `BarcodeScanPage(string cancelText, string cameraDescription, Action? onEnded = null)` (`BarcodeScanPage.cs:45`) stores `onEnded` (`:47`) and builds the reader with `Formats = BarcodeFormats.TwoDimensional`, `AutoRotate = true`, `Multiple = false` and `IsDetecting = false` (`:48-59`): detection stays off until the first `NextDecodeAsync`. Two-dimensional only is a deliberate accuracy choice: the affordance is a QR/DataMatrix scan, and admitting the 1D formats multiplies false positives on a shaky handheld frame (`:52-53`). It subscribes `OnBarcodesDetected` (`:60`), sets the reader's semantic description (`:61`), and builds the hidden outcome `Label` (white 20-point text, 16x12 padding, on a 75% black background, bottom-aligned) placed over the bottom of the camera view where the operator's eyes already are (`:63-74`). The cancel `Button` gets a 16-unit margin and its own semantic description (`:76-82`). A `Grid` with a `GridLength.Star` row and a `GridLength.Auto` row holds the reader and the outcome line in the first row and the button in the second (`:84-94`). `Title` and `Content` are assigned last (`:96-97`).
  - `Ended` (`BarcodeScanPage.cs:101`) and `HasEnded` (`:104`): the session task and whether it has completed.
  - `NextDecodeAsync()` (`BarcodeScanPage.cs:110`): returns `null` at once when the session has ended (`:112-115`); otherwise creates a fresh `_decode` source, sets `_wantDecode` to 1 with `Volatile.Write`, turns detection on, and returns `WaitForDecodeOrEndAsync` over the new task (`:117-121`). It is called on the main thread, one wait at a time (`:107-108`).
  - `ShowOutcome(string?)` (`BarcodeScanPage.cs:129`): normalizes blank text to `null`, sets the label's text, visibility and semantic description, and announces non-null text to the screen reader (`:131-138`). Passing `null` hides the line.
  - `Cancel()` (`BarcodeScanPage.cs:142`): returns early unless `_ended.TrySetResult(null)` succeeds (`:144-147`), so only the first call ends the session; that call stops detection and invokes `_onEnded` (`:149-150`).
  - `OnBackButtonPressed()` (`BarcodeScanPage.cs:154`): cancels and returns `true` to consume the gesture (`:158-159`).
  - `OnDisappearing()` (`BarcodeScanPage.cs:163`): cancels, then calls `base.OnDisappearing()` (`:165-166`). This is the backstop that guarantees the camera is released even if the page leaves the stack by a route the class did not anticipate.
  - `WaitForDecodeOrEndAsync(...)` (`BarcodeScanPage.cs:169`): `Task.WhenAny` over the decode and the session, yielding the payload only when the decode won and the session has not ended, otherwise `null`; `ConfigureAwait(true)` because the service reads the result on the main thread it awaits from (`:171-173`).
  - `OnCancelClicked(...)` (`BarcodeScanPage.cs:176`): forwards to `Cancel()`.
  - `OnBarcodesDetected(...)` (`BarcodeScanPage.cs:178`): takes the first result with a non-blank `Value` (`:180`) and returns unless there is one and `Interlocked.Exchange(ref _wantDecode, 0)` finds a decode wanted (`:181-184`). It then pauses the camera before resolving `_decode` (`:188-189`), because continued detection would keep raising the event while the caller handles the payload or while a single-scan modal animates away (`:186-187`).
  - `StopDetecting()` (`BarcodeScanPage.cs:192`): clears `_wantDecode`, unsubscribes the handler and sets `IsDetecting = false` (`:194-196`).
- **Why it's built this way**: `partial` is not stylistic here. It is required by CsWinRT1028 on the windows TFM because a `ContentPage` crosses the WinRT ABI, and the redundancy-style rules that object to it on the other TFMs are silenced project-wide in the csproj (`BarcodeScanPage.cs:21-23`). Splitting the session from the per-wait decode is what lets one modal page serve a whole check-in line: the camera pauses on each hit, the outcome stays visible, and the next wait reopens detection on the same page instead of pushing a new one. Keeping the type `internal` means the scan surface is never part of the package's public contract: heads consume the capability through [IBarcodeScannerService](#ibarcodescannerservice) and can never take a dependency on the page's layout.
- **Where it's used**: constructed exclusively by [MauiBarcodeScannerService](#mauibarcodescannerservice) on the main thread, pushed modally and popped by the same service, once per single scan (`MMCA.Common.UI.Maui/Capabilities/Media/MauiBarcodeScannerService.cs:176-189`) and once per continuous session, where the service passes its linked token source's `Cancel` as `onEnded` (`MauiBarcodeScannerService.cs:212-213`, `:239-240`).

### IFormFactor
> MMCA.Common.UI · `MMCA.Common.UI.Services` · `MMCA.Common.UI/Services/IFormFactor.cs:7` · Level 0 · interface

- **What it is**: the two-method contract that tells shared UI code *which kind of host it is running
  in*, so a component can adapt without compiling against any host assembly
  (`IFormFactor.cs:3-6`).
- **Depends on**: nothing first-party, nothing external. Both members return `string`.
- **Concept introduced, host self-description as a resolved service.** Everything else in this group
  abstracts a *device capability* (can this head take a photo, speak, vibrate, geocode). `IFormFactor`
  abstracts something coarser and purely descriptive: the identity of the host itself. The
  distinction matters, because the two answer different questions. A capability contract answers "may
  I do X here?" and is the one you branch on for behavior; `IFormFactor` answers "where am I?" and is
  the one you use for display and diagnostics. The pattern is the same in both cases though, and it is
  the pattern this whole group is built on: the shared component library declares an interface, each
  head registers exactly one implementation at composition time, and no shared code ever tests
  `OperatingSystem.IsAndroid()` or reads a `#if` symbol.
  - `[Rubric §18, UI Architecture]` assesses how presentation concerns are separated across the
    component tree. Host detection is the classic place that leaks: a single `if (isMaui)` inside a
    shared component pins that component to the set of heads that existed when it was written. Pushing
    detection behind a resolved interface keeps the component tree host-agnostic and makes "add a
    fourth head" a composition-root change.
  - `[Rubric §1, SOLID]` assesses SOLID adherence. This is Dependency Inversion at its smallest: the
    shared library owns the abstraction, the host owns the implementation, and the dependency arrow
    points from host to library rather than the reverse.
  - `[Rubric §22, Responsive / Cross-Browser]` assesses graceful behavior across heads and browsers.
    One component tree that runs unchanged on Blazor Server, WebAssembly, and MAUI is exactly what
    this contract makes possible.
- **Walkthrough**
  - `GetFormFactor()` (`IFormFactor.cs:10`): returns the device form factor. The doc comment gives the
    expected vocabulary, "Web", "WebAssembly", "Phone" (`IFormFactor.cs:9`), and the three shipped
    implementations honor it (see below).
  - `GetPlatform()` (`IFormFactor.cs:13`): returns the platform/OS description
    (`IFormFactor.cs:12`).
  - Note what is deliberately absent: no `IsSupported` probe, no async, no `CancellationToken`. Both
    calls are cheap, synchronous, and always answerable, which is why this contract is shaped nothing
    like the capability contracts registered by [DependencyInjection](#dependencyinjection-1)'s default
    table.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)
  (device capability abstraction) is the governing decision for the whole group: per-capability
  interfaces in `MMCA.Common.UI`, per-head implementations selected at DI composition time. Keeping
  the interface in the shared UI package (rather than in each app) is what let the three
  implementations be hoisted out of the consumer apps: each one's XML doc records that it "carries no
  app-specific state" as the reason it moved (`MMCA.Common.UI/Services/WasmFormFactor.cs:5-6`,
  `MMCA.Common.UI.Web/Services/WebFormFactor.cs:7-8`,
  `MMCA.Common.UI.Maui/Capabilities/MauiFormFactor.cs:7-8`).
- **Where it's used**: implemented by [WasmFormFactor](#wasmformfactor) (WebAssembly),
  [WebFormFactor](#webformfactor) (Blazor Server), and [MauiFormFactor](#mauiformfactor) (native).
  Each head registers exactly one of them as a singleton in its composition root, and each registration
  helper's doc comment points at the other two so a host author cannot pick the wrong one
  (`MMCA.Common.UI/DependencyInjection.cs:309-314`, `MMCA.Common.UI.Web/DependencyInjection.cs:80-84`,
  `MMCA.Common.UI.Maui/DependencyInjection.cs:170-175`). The ADC WASM client calls
  `AddWasmFormFactor()` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/Program.cs:75`), the
  Blazor Server head gets `AddCommonWebFormFactor()` from `AddMmcaBlazorWebHost`
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:26`, which registers it at
  `MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:147`),
  and the MAUI head `AddMauiFormFactor()` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs:182`).
  Store wires the same three (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web.Client/Program.cs:67`,
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:30` through `AddMmcaBlazorWebHost`,
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiProgram.cs:134`).
- **Caveats / not-in-source**: no shipped `.razor` component injects `IFormFactor` today, and no
  first-party `.cs` file outside the three implementations, the three registration helpers, the six
  host composition roots and the two test classes references the interface at all. In the current code
  its value shows up only through the registrations and their tests
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/WasmFormFactorTests.cs:16`,
  `MMCA.Common/Tests/Presentation/MMCA.Common.UI.Web.Tests/Services/WebFormFactorTests.cs:20`), so
  treat it as an available extension point rather than a load-bearing one.

### MauiThemeStore

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Theme` · `MMCA.Common.UI.Maui/Theme/MauiThemeStore.cs:15` · Level 0 · class (internal static)

- **What it is**: the device-preference mirror of the user's Day/Dark choice for a MAUI head. It saves the resolved mode, reads it back synchronously, and applies it to the native `Application.UserAppTheme` ([ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)). The class doc names `NativeThemeSync` as the writer that mirrors every resolved or toggled value here (`MauiThemeStore.cs:9`).
- **Depends on**: externals only, MAUI `Preferences.Default`, `Application.Current`, `AppTheme` (`MauiThemeStore.cs:28,37,49`). It reads `Preferences` directly and takes no injected service, so it is callable from a static context such as a page constructor.
- **Concept introduced**: *a synchronous cold-launch read for a theme that is otherwise decided asynchronously*. The web preference resolves after Blazor's first render, which would flash the OS theme behind the `BlazorWebView`. A tiny static store over `Preferences` can be read in a page constructor, so the native theme is correct before the first frame.
  - `[Rubric §18, UI Architecture]` §18 assesses whether host-specific plumbing is kept thin and in one place. The store is the only code that knows the preference key and its two string values (`PreferenceKey` `"mmca.theme"`, `"dark"`, `"light"`, `MauiThemeStore.cs:21,23,24`).
- **Walkthrough**
  - `Save(bool isDarkMode)` (`MauiThemeStore.cs:28`): writes `"dark"` or `"light"` under the key.
  - `ReadStoredIsDarkMode()` (`MauiThemeStore.cs:37`): returns `true`, `false`, or `null` for "nothing stored yet or an unrecognized value" (`:37-42`).
  - `ApplyStoredTheme()` (`MauiThemeStore.cs:49`): maps the stored value to `AppTheme.Dark`, `Light` or `Unspecified`, and returns without touching anything when there is no application, no stored mode, or the theme is already that value (`:59-62`); otherwise it assigns `UserAppTheme` (`:64`).
- **Why it's built this way**: first launch (nothing stored) keeps following the OS, exactly as the web preference does (`MauiThemeStore.cs:45-48`). The key's doc warns that renaming it silently drops every installed app back to the OS theme on its next cold launch (`:18-20`), so treat it as a persisted contract. Save is best-effort, mirroring the rest of the layer.
- **Where it's used**: read by [MauiInitialThemeModeSource](#mauiinitialthememodesource) (`MMCA.Common.UI.Maui/Theme/MauiInitialThemeModeSource.cs:15`) and applied from the [MainPageBase](#mainpagebase) constructor (`MMCA.Common.UI.Maui/MainPageBase.cs:28`).

### MauiInitialThemeModeSource

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Theme` · `MMCA.Common.UI.Maui/Theme/MauiInitialThemeModeSource.cs:12` · Level 1 · class (internal sealed)

- **What it is**: the MAUI implementation of `IInitialThemeModeSource` (`MMCA.Common.UI/Theme/IInitialThemeModeSource.cs:16`). Its one property, `IsDarkMode`, returns whatever [MauiThemeStore](#mauithemestore) has stored, as `bool?` (`MauiInitialThemeModeSource.cs:15`).
- **Depends on**: [MauiThemeStore](#mauithemestore) and the shared `IInitialThemeModeSource` contract.
- **Concept introduced**: *a synchronous seed for the first paint*. Reading the stored preference through the store lets the theme provider choose Day or Dark for its first frame rather than painting light then switching to dark ([ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)). `null` means no stored choice, so the provider falls back to following the OS.
- **Walkthrough**: a one-line expression-bodied property over `MauiThemeStore.ReadStoredIsDarkMode()` (`MauiInitialThemeModeSource.cs:15`).
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:82-84`), with a comment that it exists so `MmcaThemeProviders` paints its first frame in the stored mode. Not determinable from source in this unit: the consumer's behavior beyond that comment.

### MauiSpeechToTextService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Media` · `MMCA.Common.UI.Maui/Capabilities/Media/MauiSpeechToTextService.cs:14` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [ISpeechToTextService](#ispeechtotextservice) ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) Wave 4), driving CommunityToolkit.Maui's `SpeechToText` recognizer and owning the microphone permission flow (`MMCA.Common.UI.Maui/Capabilities/Media/MauiSpeechToTextService.cs:7-13`).
- **Depends on**: [ISpeechToTextService](#ispeechtotextservice); `CommunityToolkit.Maui.Media.SpeechToText` (`MauiSpeechToTextService.cs:2`); BCL `CultureInfo`, `IProgress<string>` and `TaskCompletionSource<T>`.
- **Concept introduced**: *bridging an event-driven recognizer to a single awaitable call*. The toolkit exposes start/stop plus "result updated" and "result completed" events; the contract wants one `ListenAsync` that returns the final text. A `TaskCompletionSource<string?>` resolved from the completion handler is the idiomatic adapter, the same shape [BarcodeScanPage](#barcodescanpage) uses for its four exit paths.
  - `[Rubric §21, Accessibility]` and `[Rubric §24, Forms/Validation/UX Safety]`: dictation is an input affordance, so a permission denial or a recognizer failure must never wedge a form. Every negative outcome returns `null` and the affordance simply does nothing.
- **Walkthrough**
  - `IsSupported` (`MauiSpeechToTextService.cs:17`): `true`.
  - `ListenAsync(CultureInfo culture, IProgress<string>? partialResults, CancellationToken = default)` (`MauiSpeechToTextService.cs:20`): null-guards `culture` (`:25`); requests recognition permissions and returns `null` when denied (`:29-32`); creates the completion source with `RunContinuationsAsynchronously` (`:34`); declares `OnUpdated` to forward interim text to `partialResults` (`:36-37`) and `OnCompleted` to resolve the final `Text` when the recognition result is successful and `null` otherwise (`:39-40`); subscribes both (`:42-43`); builds `SpeechToTextOptions` carrying the culture and `ShouldReportPartialResults` set only when a progress sink was supplied (`:46-50`); starts listening through `MainThread.InvokeOnMainThreadAsync` (`:52-56`); registers the caller's cancellation to resolve `null` (`:58-59`); and awaits the completion (`:60`). The `finally` unsubscribes both handlers and calls `StopListenAsync(CancellationToken.None)`, again marshalled to the main thread (`:62-68`). `OperationCanceledException` returns `null` (`:70-73`), and so does every other exception, via the filter `ex is not OperationCanceledException` (`:74-79`).
- **Why it's built this way**: the platform recognizer must be created and driven from the main thread (Android's `SpeechRecognizer` refuses any other), and the permission await above it resumes on the thread pool, hence the main-thread hops around start and stop (`:52-54`). The catch is deliberately broad: the contract promises `null`, and a throw would surface as an unhandled error in the dictating form (`:76-77`). The guaranteed unsubscribe-and-stop in `finally` is what prevents a leaked recognizer session across dictations, and stopping with `CancellationToken.None` means a cancelled listen still shuts the microphone down rather than abandoning it. Reporting partial results only when the caller passed an `IProgress<string>` avoids paying for interim recognition events nobody consumes.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:80`); the fallback is [NullSpeechToTextService](#nullspeechtotextservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:56`). Consumed by dictation affordances on text inputs.
- **Caveats / not-in-source**: heads must chain `.UseMauiCommunityToolkit()` onto their own `UseMauiApp<T>()` call for this adapter to work; the toolkit's MCT001 analyzer requires that call to appear in the app's own builder chain, so `UseMauiDeviceCapabilities()` cannot make it on the head's behalf (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:24-27`).

### MauiTextToSpeechService
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Media` · `MMCA.Common.UI.Maui/Capabilities/Media/MauiTextToSpeechService.cs:14` · Level 1 · class (sealed partial, `IDisposable`)

- **What it is**: the MAUI adapter for [`ITextToSpeechService`](#itexttospeechservice), speaking text over `TextToSpeech.Default` with locale matching and a cancellable in-flight utterance.
- **Depends on**: [`ITextToSpeechService`](#itexttospeechservice); MAUI Essentials `TextToSpeech`, `SpeechOptions`, `Locale`; BCL `Lock`, `CancellationTokenSource`, `CultureInfo`.
- **Concept**: single-utterance serialization plus best-effort locale selection. `[Rubric §21, Accessibility]` assesses assistive affordances; read-aloud is one, and it is offered as a first-class capability rather than a platform afterthought. `[Rubric §27, i18n]` assesses culture-awareness; the adapter picks a voice for the current UI culture and falls back to the platform default, so a device without an `es` voice still speaks rather than throwing (`MMCA.Common.UI.Maui/Capabilities/Media/MauiTextToSpeechService.cs:7-9`).
- **Walkthrough**
  - `_gate` (`MauiTextToSpeechService.cs:16`, a `Lock`) and `_activeUtterance` (`MauiTextToSpeechService.cs:17`, a nullable `CancellationTokenSource`) track the one in-flight utterance.
  - `IsSupported` (`MauiTextToSpeechService.cs:20`): a constant `true`.
  - `SpeakAsync(string text, CancellationToken = default)` (`MauiTextToSpeechService.cs:23`): guards `text` with `ArgumentException.ThrowIfNullOrWhiteSpace` (`:23`), calls `StopAsync` first so a new utterance preempts the previous one (`:25`), links a fresh CTS to the caller's token and stores it under the lock (`:27-31`), then speaks with `SpeechOptions` whose `Locale` comes from `MatchLocaleAsync(CultureInfo.CurrentUICulture)` (`:35-39`). `OperationCanceledException` is expected and swallowed (`:41-44`); the `finally` clears `_activeUtterance` only if it is still this utterance, then disposes the CTS (`:45-56`).
  - `StopAsync()` (`MauiTextToSpeechService.cs:62`): reads the active CTS under the lock, returns if there is none (`:68-71`), else `CancelAsync`, swallowing `ObjectDisposedException` for the case where the utterance completed concurrently (`:77-80`).
  - `Dispose()` (`MauiTextToSpeechService.cs:86`): disposes and clears any active CTS under the lock.
  - `MatchLocaleAsync(CultureInfo culture)` (`MauiTextToSpeechService.cs:95`): fetches the installed locales and returns the first whose `Language` matches the culture's two-letter ISO code (`:97-99`), or `null` (meaning "platform default voice") on no match or on `FeatureNotSupportedException` (`:101-104`).
- **Why it's built this way**: MAUI exposes no stop API, so `StopAsync` cancels the in-flight utterance's token instead (`MauiTextToSpeechService.cs:10`). The `Lock`-guarded single-utterance state keeps overlapping `SpeakAsync` calls from talking over each other, and returning `null` from locale matching lets the platform choose a voice rather than failing the whole call. The per-head selection itself is [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html).
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:73`), overriding the [`NullTextToSpeechService`](#nulltexttospeechservice) default that the shared [`DependencyInjection`](#dependencyinjection) `TryAdd`s at `MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:50`. Consumed by read-aloud affordances in shared components.

### WasmFormFactor
> MMCA.Common.UI · `MMCA.Common.UI.Services` · `MMCA.Common.UI/Services/WasmFormFactor.cs:9` · Level 1 · class (sealed)

- **What it is**: the [IFormFactor](#iformfactor) implementation for the WebAssembly head. It
  reports the literal string `"WebAssembly"` and the browser-reported OS description.
- **Depends on**: implements [IFormFactor](#iformfactor); BCL `Environment.OSVersion` only. No JS
  interop, no MAUI Essentials, nothing that could fail during prerender.
- **Concept**: none new. This is the WASM member of the three-implementation family introduced by
  [IFormFactor](#iformfactor); its siblings are [WebFormFactor](#webformfactor) and
  [MauiFormFactor](#mauiformfactor), and the class doc names them explicitly
  (`WasmFormFactor.cs:6-7`). Worth noting the contrast with the null-object fallbacks elsewhere in this
  chapter (see [NullGeocodingService](#nullgeocodingservice)): there is no "null form factor",
  because unlike a capability there is no such thing as a host that does not know what it is, so
  every head must register a real implementation and none is registered by default.
- **Walkthrough**
  - `sealed class WasmFormFactor : IFormFactor` (`WasmFormFactor.cs:9`). Sealed and stateless: no
    fields, no constructor, so the singleton lifetime its registration uses costs nothing and is safe
    to share across every circuit and component in the browser runtime.
  - `GetFormFactor()` (`WasmFormFactor.cs:12`): a constant `"WebAssembly"`. The class doc explains why
    a constant is correct rather than a probe: this code only ever executes after the WASM runtime has
    loaded in the browser, so the answer cannot vary (`WasmFormFactor.cs:4-5`).
  - `GetPlatform()` (`WasmFormFactor.cs:15`): `Environment.OSVersion.ToString()`. Under WASM this is
    the browser-reported OS description, not the server's, which is precisely the difference from
    [WebFormFactor](#webformfactor): the identically-written line
    (`MMCA.Common.UI.Web/Services/WebFormFactor.cs:18`) returns the *server* OS because it runs on the
    server. Two implementations that differ only in where they execute is the cleanest possible
    illustration of why this contract is resolved rather than computed.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html).
  It lives in `MMCA.Common.UI` rather than in a WASM-specific package because it needs no
  WASM-specific reference: BCL only. That is what makes the registration helper
  `AddWasmFormFactor()` a plain singleton registration in the shared package
  (`MMCA.Common.UI/DependencyInjection.cs:315-316`), and the surrounding doc comment is where the
  three-way choice is documented for host authors (`MMCA.Common.UI/DependencyInjection.cs:309-314`).
- **Where it's used**: registered by `AddWasmFormFactor()`
  (`MMCA.Common.UI/DependencyInjection.cs:315`) from the `.Client` WASM host only
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/Program.cs:75`,
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web.Client/Program.cs:67`). Covered by
  `WasmFormFactorTests`, which asserts the singleton lifetime, that exactly one `IFormFactor`
  descriptor is present, and that the two strings come back as documented
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/WasmFormFactorTests.cs:16-28,31-37`).

### MauiBarcodeScannerService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Media` · `MMCA.Common.UI.Maui/Capabilities/Media/MauiBarcodeScannerService.cs:26` · Level 2 · class (sealed)

- **What it is**: the MAUI camera scanner for [IBarcodeScannerService](#ibarcodescannerservice), built on ZXing.Net.MAUI ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). It pushes [BarcodeScanPage](#barcodescanpage) modally over the current window page, resolves on the first decoded payload (or, for a continuous session, keeps the page open until the session ends), and pops the page again on every exit path (`MMCA.Common.UI.Maui/Capabilities/Media/MauiBarcodeScannerService.cs:6-13`).
- **Depends on**: [IBarcodeScannerService](#ibarcodescannerservice) (the contract), [BarcodeScanPage](#barcodescanpage) (the surface it drives) and [RepeatScanFilter](#repeatscanfilter) (drops a code still held in view during a continuous session). Externals: MAUI `Application`, `Page`, `MainThread`, `DeviceInfo` and `DevicePlatform`; MAUI Essentials `Permissions.Camera` and `PermissionStatus`; ZXing.Net.MAUI transitively through the page; BCL `Func<string>`, `CancellationToken.Register`, `CancellationTokenSource.CreateLinkedTokenSource`, `TimeProvider` and `ExceptionDispatchInfo` (`MauiBarcodeScannerService.cs:1`).
- **Concept introduced**: *lazily resolved localized text in a singleton*. The service is constructed while the app is being built, which is **before** `MauiCultureInitializer` restores the user's persisted language ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)). Capturing the cancel label and camera description as strings at that moment would pin them to the device language for the life of the process, and no later in-app language switch would ever reach them. The class therefore takes `Func<string>` delegates only, and defers the resource lookup to the moment each scan page is built (`MauiBarcodeScannerService.cs:18-24`, `:87-91`, `:131-133`). This is a general trap worth internalizing: anything captured during host construction predates culture restoration.
  - `[Rubric §27, i18n]` §27 assesses whether the app follows the user's language everywhere, not just on pages rendered after a switch. There is no string-valued constructor to get this wrong with: the only way to build the service is to hand it the resource lookups themselves, which the XML doc spells out with a `() => Localizer["Cancel"]` example (`MauiBarcodeScannerService.cs:31-37`).
  - `[Rubric §11, Security]` and `[Rubric §30, Compliance/Privacy]` both bear on the camera permission. The head declares the permission (Android `CAMERA`, iOS `NSCameraUsageDescription`) and the service requests it **before** the page opens, because the camera view of a page opened without it stays black. A user who denies it, or a head that never declared it, therefore gets `null` with no page shown, never an exception (`MauiBarcodeScannerService.cs:10-13`). The request is also exposed on its own as `EnsureCameraAccessAsync`, so a caller can ask up front and show its own message on a denial: ADC's check-in scan page does exactly that before opening a continuous session (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/CheckIns/CheckInScan.razor.cs:215`, `:221`).
  - `[Rubric §32, Dependency & Supply-Chain]` §32 assesses whether dependencies are carried only where needed. This service is registered by `UseCommonBarcodeScanner()` alone and is deliberately not folded into `UseMauiDeviceCapabilities()`, so a head that never scans ships neither the ZXing camera handler nor a camera permission declaration (`MauiBarcodeScannerService.cs:14-17`, `MMCA.Common.UI.Maui/HostingDependencyInjection.cs:95-97`).
  - `[Rubric §21, Accessibility]` §21 assesses whether outcomes reach every user. In a continuous session the text the caller returns for each code is shown over the camera view and announced to a screen reader, and it stays until the next new code is decoded, so the operator actually sees (or hears) "Checked in" before the camera looks again (`MauiBarcodeScannerService.cs:102-110`).
- **Walkthrough**
  - `_cancelText` / `_cameraDescription` (`MauiBarcodeScannerService.cs:28-29`): the two deferred text resolvers.
  - The single constructor `MauiBarcodeScannerService(Func<string>, Func<string>)` (`MauiBarcodeScannerService.cs:38`) null-guards both delegates and stores them (`:40-44`).
  - `IsSupported` (`MauiBarcodeScannerService.cs:53-55`): `DeviceInfo.Current.Platform` equal to `DevicePlatform.Android` or `DevicePlatform.iOS`. Mac Catalyst and Windows have cameras, but the scan affordance there is a desktop paste field in every head that uses this, and the ZXing camera view is not a supported surface on those targets (`:48-52`).
  - `EnsureCameraAccessAsync(CancellationToken = default)` (`MauiBarcodeScannerService.cs:58`): returns `false` when unsupported or already cancelled (`:60-63`), otherwise runs `RequestCameraAsync` on the main thread (`:67`). A catch-all with a CA1031 suppression turns any throw into `false`, the justification being that a head that never declared the permission throws here and that must read as "no camera access" (`:69-74`).
  - `ScanAsync(CancellationToken = default)` (`MauiBarcodeScannerService.cs:78`): returns `null` unless `EnsureCameraAccessAsync` granted access (`:80-83`), otherwise marshals to the main thread and invokes both delegates *there*, once per scan (`:87-91`). The scan sits under its own `catch`-all with an explicit CA1031 suppression whose justification is that scanning is best-effort: a missing window, a denied camera and a handler-less platform must all read as "no scan" (`:93-98`).
  - `ScanContinuouslyAsync(Func<string, CancellationToken, Task<string?>> onScanned, CancellationToken = default)` (`MauiBarcodeScannerService.cs:117`): null-guards `onScanned` (`:121`), returns quietly unless camera access is granted (`:123-126`), then runs `RunSessionOnMainThreadAsync` on the main thread with both delegates invoked there (`:128-133`). A CA1031 catch-all makes a missing window, a denied camera or a handler-less platform read as "the session ended" (`:135-140`). A callback exception is not swallowed: the session returns it as an `ExceptionDispatchInfo` and it is rethrown with its original stack only after the page is popped (`:142`, `:113-114`).
  - `OutcomeDwell` (`MauiBarcodeScannerService.cs:151`): `TimeSpan.FromMilliseconds(1500)`, how long a continuous session holds detection after a decode so the outcome is read before the camera looks again. It is a constant, like [RepeatScanFilter](#repeatscanfilter)'s `RepeatWindow` (5 seconds, `MMCA.Common.UI/Services/Capabilities/Media/RepeatScanFilter.cs:20`), because it is a property of handheld scanning rather than of an app (`:145-150`).
  - `RequestCameraAsync()` (`MauiBarcodeScannerService.cs:153`): checks `Permissions.Camera` and prompts only when the status is not already `Granted` (`:156-160`), returning whether it ends up granted (`:162`). Both awaits use `ConfigureAwait(true)` because the platform prompt must be raised from the main thread (`:155`).
  - `ScanOnMainThreadAsync(...)` (`MauiBarcodeScannerService.cs:165`): resolves the host page and returns `null` if there is none (`:170-174`), constructs the page (`:176`), pushes it modally (`:180`), registers the caller's cancellation token against `scanPage.Cancel` (`:183`), awaits one `NextDecodeAsync` (`:184`), and in a `finally` ends the page's session and pops the modal so the page leaves the stack on every path (`:186-190`). Every await here uses `ConfigureAwait(true)` on purpose: modal navigation and the camera view are main-thread bound and this method is already on that thread (`:178-179`).
  - `RunSessionOnMainThreadAsync(...)` (`MauiBarcodeScannerService.cs:198`): resolves the host page or returns (`:204-208`), creates a token source linked to the caller's token and passes its `Cancel` to the page as `onEnded`, so a lookup still in flight when the operator taps Cancel is told to stop (`:210-213`). It pushes the page (`:215`), registers the caller's token against `scanPage.Cancel` (`:218`), and loops on `NextDecodeAsync` with a `RepeatScanFilter` over `TimeProvider.System` (`:219-220`): a new payload goes to `HandleDecodeAsync`, and a captured callback failure ends the loop and is returned (`:222-226`). After every decode, repeat or not, it waits `OutcomeDwell` or the session's end, whichever comes first, so a code held in view is not decoded at the camera's frame rate (`:228-230`). The `finally` ends the session before the token source is disposed and makes the single pop (`:235-241`).
  - `HandleDecodeAsync(...)` (`MauiBarcodeScannerService.cs:249`): clears the previous outcome first (`:255`), awaits `onScanned(payload, sessionToken)` (`:260`), treats an `OperationCanceledException` raised after the session token was cancelled as "nothing left to show" (`:262-266`), captures any other exception under a CA1031 suppression (`:267-272`), and shows the returned text only while the session is still open (`:274-277`).
  - `CurrentPage` (`MauiBarcodeScannerService.cs:282`): reads `Application.Current?.Windows` and returns `windows[0].Page` when the collection is non-empty (`:288-289`). `Application.MainPage` is obsolete on the .NET 10 MAUI train, so the window's `Page` is the supported way to reach the active navigation stack (`:286-287`).
- **Why it's built this way**: the single `PopModalAsync` living in each main-thread method's `finally`, paired with the page consuming the hardware back gesture, means exactly one pop happens per scan or per session no matter how it ended. Running a continuous session on one modal page, rather than calling `ScanAsync` in a loop, is what keeps the outcome on screen: a loop pushing a fresh page per code would reopen the camera the moment the outcome rendered, so the operator would never see it (`MauiBarcodeScannerService.cs:104-108`). Returning the callback's exception instead of throwing it inside the session lets the page close before the caller sees the failure.
- **Where it's used**: registered as a singleton `IBarcodeScannerService` by `UseCommonBarcodeScanner(Func<string>, Func<string>)`, through a factory that closes over the two delegates (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:114-125`). That plain `AddSingleton` only beats the `TryAddSingleton` default of [NullBarcodeScannerService](#nullbarcodescannerservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:80`) because the head calls it after `AddUIShared` (`HostingDependencyInjection.cs:108-109`). ADC's MAUI head calls it with resource-lookup delegates for badge check-in QR scanning (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs:166-168`), and ADC's check-in page drives it through `ScanContinuouslyAsync` (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/CheckIns/CheckInScan.razor.cs:221`).

### MainPageBase

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui` · `MMCA.Common.UI.Maui/MainPageBase.cs:21` · Level 2 · class (abstract)

- **What it is**: the base `ContentPage` for a MAUI Blazor Hybrid head whose XAML hosts a single `BlazorWebView`. It intercepts the platform back gesture (Android hardware back, iOS swipe) and forwards it into the WebView's own history stack, quitting the app only when the WebView has nowhere left to go (`MMCA.Common.UI.Maui/MainPageBase.cs:8-12,21`).
- **Depends on**: first-party, [MauiBackNavigationBridge](group-15-common-ui-framework.md#mauibacknavigationbridge) and its [BackNavigationResult](group-15-common-ui-framework.md#backnavigationresult) return type, imported from `MMCA.Common.UI.Services.Navigation` (`MainPageBase.cs:4,255-256`). Externals: `ContentPage`, `MainThread` and `Application.Current` (MAUI), `Microsoft.AspNetCore.Components.WebView.Maui.BlazorWebView` (`MainPageBase.cs:1`), and `Microsoft.JSInterop.IJSRuntime` (`MainPageBase.cs:2`).
- **Concept introduced**: **a native gesture routed into web history.** A hybrid head has two navigation stacks that know nothing about each other: the native page stack and the WebView's `history`. Without this base, Android's back button pops the native stack, and since a hybrid head has exactly one page, the app exits no matter how deep the Blazor router has navigated. This type turns the native gesture into a question asked of the web stack first, and treats "exit the app" as the answer of last resort.
  - `[Rubric §25, Navigation & IA]` §25 assesses whether navigation intent is modeled coherently across every entry point. Funnelling the hardware gesture through the same history the Blazor router drives keeps one navigation model instead of two competing ones.
  - `[Rubric §18, UI Architecture]` §18 assesses how much host-specific plumbing leaks into app code. Because the base owns the whole interception, a head adopts it in two edits: point the XAML root element at this type, and override `HostWebView` to return the `x:Name`d control (`MainPageBase.cs:13-19`).
  - `[Rubric §29, Resilience & Business Continuity]` §29 assesses graceful behavior at edge states. Every failure path here (WebView not hydrated, dispatch refused, interop threw) ends in a clean quit rather than a swallowed gesture or an unhandled exception.
- **Walkthrough**: the protected constructor calls `MauiThemeStore.ApplyStoredTheme()` first (`MauiThemeStore` is [MauiThemeStore](#mauithemestore), `MainPageBase.cs:28`), so the page behind the `BlazorWebView` starts in the persisted Day/Dark mode ([ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)) instead of flashing the OS theme until Blazor's first render; `NativeThemeSync` keeps it in sync afterwards (`MainPageBase.cs:23-27`). `HostWebView` is an abstract protected property (`MainPageBase.cs:35`): the XAML-generated `x:Name` field is private to the derived partial class, so the base can only reach the control through an override (`MainPageBase.cs:30-34`). `OnBackButtonPressed()` starts `HandleBackAsync()` without awaiting it and returns `true`, which consumes the gesture immediately and moves the decision off the UI thread (`MainPageBase.cs:216-221`). `HandleBackAsync()` then bridges a synchronous API to async work: `BlazorWebView` only exposes the `Action<IServiceProvider>` dispatch overload, so the method creates a `TaskCompletionSource<IJSRuntime?>` (`MainPageBase.cs:239`), calls `HostWebView.TryDispatchAsync(...)` with the tiny `CaptureJsRuntime` callback that resolves the renderer-scoped `IJSRuntime` into that source (`MainPageBase.cs:223-224,240`), and awaits the task outside the dispatch context (`MainPageBase.cs:248`). Two guards quit early: dispatch refused (`MainPageBase.cs:242-246`) and a null `IJSRuntime` (`MainPageBase.cs:249-253`). Otherwise it delegates to `MauiBackNavigationBridge.HandleBackPressedAsync(jsRuntime)` and quits only when the returned result reports `AtRoot` (`MainPageBase.cs:255-259`). Quitting is a two-hop helper: `QuitApp()` marshals back with `MainThread.BeginInvokeOnMainThread` (`MainPageBase.cs:226-227`) and `QuitOnMainThread()` calls `Application.Current?.Quit()` (`MainPageBase.cs:229-230`). A deliberate catch-all wraps the whole body with CA1031 suppressed and the reason inline, that the interop failure modes differ per platform and none of them are recoverable here, degrading to a clean exit (`MainPageBase.cs:261-267`). `UseDarkStatusBarIcons` is a virtual `bool?` defaulting to `null` (`MainPageBase.cs:46`): `true` asks for dark Android status bar icons over a light app bar, `false` for light icons over a dark one, and `null` leaves the platform theme in charge; other platforms ignore it (`MainPageBase.cs:37-45`). The rest of the native plumbing is platform-conditional.
  Under `#if ANDROID` (`MainPageBase.cs:48-163`), `OnHandlerChanged` applies the icon appearance once the page's handler, and with it the activity window, exists, and subscribes once (guarded by `_statusBarAppearanceHooked`) to `Application.RequestedThemeChanged` so every Day/Dark toggle re-applies it on the main thread (`MainPageBase.cs:57-74`). `ApplyStatusBarIconAppearance` does nothing for a `null` answer or a missing window, and otherwise sets `AppearanceLightStatusBars` through `WindowCompat.GetInsetsController` (`MainPageBase.cs:81-98`). `OnHandlerChanging` runs before the native web view exists, which is the first moment `HostWebView` is usable and the last before the web view initializes, and subscribes once (guarded by `_statusBarHookAttached`) to `BlazorWebViewInitialized` (`MainPageBase.cs:100-115`). That handler concatenates three user agent tokens and appends them when any is non-empty (`MainPageBase.cs:129-146`): `MmcaStatusBar/<css px>` and `MmcaNavigationBar/<css px>`, each produced by `SystemBarToken`, which reads the named platform dimension, converts it to CSS pixels using the display density, and yields an empty string when the dimension id or a positive height is missing (`MainPageBase.cs:148-162`), plus the theme token below. The reason: an edge-to-edge head pads `index.html` with `env(safe-area-inset-top)`, which the Android web view reports as 0 on a cold launch, so the app bar drew under the status bar; `theme-prepaint.js` (MMCA.Common.UI) turns the tokens into `--mmca-status-bar-fallback` and `--mmca-navigation-bar-fallback`, and the head sizes its spacer with `max(env(safe-area-inset-top), var(--mmca-status-bar-fallback, 0px))`; the navigation bar height is resolved by the system for the active mode, three-button or gesture (`MainPageBase.cs:117-128`).
  Under `#if IOS || MACCATALYST` (`MainPageBase.cs:165-198`), `OnHandlerChanging` instead subscribes once (guarded by `_themeHookAttached`) to `BlazorWebViewInitializing`, because WKWebView fixes its user agent when it is created (`MainPageBase.cs:168-181`). The handler appends the theme token to the configuration's `ApplicationNameForUserAgent`, the documented way to extend WKWebView's default user agent (`MainPageBase.cs:184-196`). On all three native platforms `ThemeToken()` maps `MauiThemeStore.ReadStoredIsDarkMode()` to ` MmcaTheme/dark`, ` MmcaTheme/light`, or an empty string on a first launch (`MainPageBase.cs:200-213`). The natively saved value wins over the WebView's own storage, which flushes lazily, so after a quick kill `theme-prepaint.js` paints the relaunch's first frame from the mode saved last (`MainPageBase.cs:201-205`).
- **Why it's built this way**: the bridge itself lives in `MMCA.Common.UI` so the JS interop module ships with the shared UI package, and this page is the thin native adapter over it. The bridge reports `Handled` / `AtRoot` rather than navigating on its own, precisely so the native side decides what "no history left" means. Owning no XAML of its own keeps the base adoptable by any head regardless of what that head's page declares: the class doc spells out the two-edit adoption, an `xmlns:maui` root element swap plus the `HostWebView` override (`MainPageBase.cs:13-19`). This is the same host-adapter shape as the rest of the group ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)), applied to a navigation gesture rather than a device API.
- **Where it's used**: both MAUI heads derive from it. ADC names the base in code-behind (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MainPage.xaml.cs:12,17`), and Store's code-behind declares no base at all because the XAML root element supplies it, leaving the `HostWebView` override plus `UseDarkStatusBarIcons => true` for its light pink app bar (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MainPage.xaml.cs:7,17,24`). The status bar, navigation bar and theme token behavior is pinned by `StatusBarIconAppearanceTests`, `NavigationBarFallbackTests` and `NativeThemePrepaintTests` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Layout/`).
- **Caveats / not-in-source**: whether a given gesture reaches `OnBackButtonPressed` at all is platform behavior, not visible here (the class doc states Android hardware back and the iOS swipe, `MainPageBase.cs:10-12`). Not determinable from source in this unit: the JavaScript helper that actually inspects the history stack, which is a JS asset shipped with MMCA.Common.UI rather than C#.

### MauiMediaPickerService
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Media` · `MMCA.Common.UI.Maui/Capabilities/Media/MauiMediaPickerService.cs:12` · Level 2 · class (sealed)

- **What it is**: the MAUI adapter for [`IMediaPickerService`](#imediapickerservice): it opens the platform photo library or camera for avatar upload, has the platform downscale and recompress the photo on the device, and returns the result as a [`PickedMedia`](#pickedmedia), or `null` (`MauiMediaPickerService.cs:6-10`).
- **Depends on**: [`IMediaPickerService`](#imediapickerservice) and [`PickedMedia`](#pickedmedia); MAUI Essentials `MediaPicker`, `MediaPickerOptions`, `DeviceInfo`, `FileResult`.
- **Concept introduced, stream-ownership-safe cancellation.** The single most instructive detail in this class is *where* the cancellation check sits, and the code explains itself in a four-line comment (`MauiMediaPickerService.cs:63-66`; the check itself is `:67`). The token is checked **after** the file is picked but **before** the stream is opened. If it were checked after `OpenReadAsync`, throwing would leak the file handle, because at that instant nothing downstream owns anything disposable yet: the [`PickedMedia`](#pickedmedia) that takes ownership of the stream has not been constructed. A cancellation that lands *during* `OpenReadAsync` therefore just returns the picked media, which the caller disposes as usual. This is a good model for placing a cancellation check in any acquire-then-wrap sequence.
  - `[Rubric §12, Performance & Scalability]` assesses resource handling. The ownership boundary here is explicit: either no stream is opened, or a `PickedMedia` exists to dispose it.
  - `[Rubric §15, Best Practices & Code Quality]` assesses disciplined suppressions. The one `#pragma warning disable` block is narrowly scoped and carries an inline justification: `CS0618` because `PickPhotoAsync` is obsolete only in favor of a multi-select API and an avatar is exactly one photo (`:22-24`). The best-effort catch needs no suppression at all, because it is an exception filter rather than a bare catch (`:72`).
  - `[Rubric §30, Compliance/Privacy]` assesses whether personal data leaves the device only when it must. The upload options drop the photo's metadata, which also keeps the capture's location off the upload (`:38-43`, `:50`).
- **Walkthrough**
  - `MaxPhotoDimension = 1024` and `PhotoQuality = 85` (`MauiMediaPickerService.cs:14-15`): the resize bound and compression quality, because a full-size camera capture is several megabytes and an avatar upload is capped well below that (`:9-10`).
  - `IsSupported` (`MauiMediaPickerService.cs:18`): the one non-constant `IsSupported` among the native adapters in this unit, `MediaPicker.Default.IsCaptureSupported || DeviceInfo.Current.Platform != DevicePlatform.WinUI`. In words: any non-WinUI platform is supported, and WinUI is supported only if the platform reports camera capture.
  - `PickPhotoAsync(CancellationToken = default)` (`MauiMediaPickerService.cs:21`): delegates straight to the shared core with `MediaPicker.Default.PickPhotoAsync(UploadOptions())` as the picking function (`:23`).
  - `CapturePhotoAsync(CancellationToken = default)` (`MauiMediaPickerService.cs:31`): runs the same core with a picking function that probes `MediaPicker.Default.IsCaptureSupported` inside the guarded pick, calls `CapturePhotoAsync(UploadOptions())` when it holds, and yields a null `FileResult` on a device with no camera (`:32-36`). The probe sits inside the guard so a platform fault while resolving the camera intent also becomes `null` rather than a throw (`:27-30`).
  - `UploadOptions()` (`MauiMediaPickerService.cs:44`): a fresh `MediaPickerOptions` with `MaximumWidth` and `MaximumHeight` at `MaxPhotoDimension`, `CompressionQuality` at `PhotoQuality`, `RotateImage = true` and `PreserveMetaData = false` (`:44-51`). Rotation is applied to the pixels because the metadata that records the orientation is dropped. The platform returns the original file when it cannot process one, so a caller with a size limit still has to check it (`:38-43`).
  - `PickCoreAsync(Func<Task<FileResult?>> pick, CancellationToken)` (`MauiMediaPickerService.cs:53`): the shared body. It invokes the supplied picker (`:57`), returns `null` when the user cancelled the sheet (`:58-61`), performs the ownership-safe cancellation check (`:67`), opens the stream (`:69`), and wraps it in a [`PickedMedia`](#pickedmedia) with the file name and a content type defaulted to `application/octet-stream` when the platform reports none (`:70`).
  - A single catch with the filter `ex is not OperationCanceledException` (`:72`): the caller's own cancellation still propagates, and a denied permission, an unresolvable camera or any other platform failure becomes `null` (`:74-77`).
- **Why it's built this way**: [ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html) for avatars and managed file storage, [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) for the layer. Web heads do not need a native picker at all (they render an `InputFile`), so the entire native flow, including its permission prompts, lives here behind the capability contract and never reaches the shared component.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:99`), overriding [`NullMediaPickerService`](#nullmediapickerservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:75`). The registration comment records the out-of-code prerequisite: the head must declare the camera permission itself, Android `CAMERA` plus the iOS usage strings (`MMCA.Common.UI.Maui/DependencyInjection.cs:97-98`).
- **Caveats / not-in-source**: `MediaPicker` owns the platform permission prompts (`MauiMediaPickerService.cs:6-7`), so no permission code appears in this class; a denied permission is one of the failures the filtered catch turns into `null`. Whether the platform actually honors the resize options on a given device is platform behavior: the class only states that the original file comes back when it cannot (`MauiMediaPickerService.cs:40-43`).

### WindowLifecycleExtensions

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui` · `MMCA.Common.UI.Maui/WindowLifecycleExtensions.cs:22` · Level 2 · class (static)

- **What it is**: a one-method extension over MAUI's `Window` that wires the window's `Stopped` and `Resumed` events to the app's `IAppLifecycleNotifier`, so a head opts into background/foreground notification with a single call instead of subscribing both events itself (`WindowLifecycleExtensions.cs:24-49`).
- **Depends on**: `IAppLifecycleNotifier` (resolved from the supplied service provider, `WindowLifecycleExtensions.cs:41`). Externals: MAUI `Window` as the extended type, and `IServiceProvider`/`IServiceCollection`-style `GetService<T>()`.
- **Concept introduced**: an extension member over a MAUI platform type rather than over `IServiceCollection`. Everywhere else in this group `extension(...)` blocks target `IServiceCollection` or `MauiAppBuilder` (see [DependencyInjection](#dependencyinjection-1), [HostingDependencyInjection](#hostingdependencyinjection)); here the same C# preview syntax targets `Window` itself, because window lifecycle events are only reachable once a `Window` instance exists, which is later than either service registration point. The method is also a deliberate no-op when unwired: a host that registered no `IAppLifecycleNotifier` still gets a valid window back untouched (`WindowLifecycleExtensions.cs:41-45`).
  - `[Rubric §1, SOLID]` assesses dependency inversion. The window depends on the resolved `IAppLifecycleNotifier` abstraction, never on a concrete notifier, so a head can supply any implementation or none.
  - `[Rubric §15, Best Practices & Code Quality]` assesses ceremony a developer pays for correct adoption. Two event subscriptions collapse into `window.AttachMmcaAppLifecycle(services)`, so a head cannot forget to forward one of the two lifecycle events while wiring the other.
- **Walkthrough**: `AttachMmcaAppLifecycle(IServiceProvider services)` (`WindowLifecycleExtensions.cs:36`) null-guards both the extended `window` and `services` (`:38-39`), resolves `IAppLifecycleNotifier` with `GetService` rather than `GetRequiredService` (`:41`), and returns the window unchanged when none is registered (`:42-45`). When a notifier is present it subscribes `window.Stopped` to call `notifier.NotifyEnteredBackground()` and `window.Resumed` to call `notifier.NotifyResumed()` (`:47-48`), then returns the same window for chaining (`:50`).
- **Why it's built this way**: using `GetService` instead of `GetRequiredService` keeps the extension safe to call unconditionally from every head's window-creation path, whether or not that head cares about app-lifecycle notifications; the alternative would force every head to guard the call itself.
- **Where it's used**: not called from any first-party `.cs` file outside its own definition in this unit's source. Not determinable from source in this unit: whether ADC or Store invoke `AttachMmcaAppLifecycle` from their `Window`-creation path today.
- **ADRs**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) (device capability abstraction) governs the layer this class ships in.

### SensitiveFileStagingPurgeInitializer

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui` · `MMCA.Common.UI.Maui/SensitiveFileStagingPurgeInitializer.cs:11` · Level 2 · class (sealed)

- **What it is**: a MAUI startup hook that empties the head's sensitive-file staging folder when the app is built, so a file a previous session staged for the share sheet (the personal-data export) does not outlive that session when no later export purged it (`MMCA.Common.UI.Maui/SensitiveFileStagingPurgeInitializer.cs:5-11`).
- **Depends on**: first-party, [SensitiveFileStagingFolder](#sensitivefilestagingfolder) from `MMCA.Common.UI.Maui.Capabilities.Files` (`SensitiveFileStagingPurgeInitializer.cs:1,18`). Externals: `IMauiInitializeService` (MAUI hosting) as the contract it implements (`SensitiveFileStagingPurgeInitializer.cs:11`).
- **Concept introduced**: **purge at app start as the second half of a stage-then-share hand-off.** The staging folder is emptied before each write, but a staged file is never deleted after the share, because Android's share request returns when the intent launches and a delete then would race the receiving app reading the file (`MMCA.Common.UI.Maui/Capabilities/Files/SensitiveFileStagingFolder.cs:11-16`). An export that is never followed by another one would therefore stay on disk; this initializer closes that gap by purging the whole folder on the next launch. It uses the same `IMauiInitializeService` startup point as [DeviceCapabilitiesInitializer](#devicecapabilitiesinitializer) and [MauiErrorHandlingInitializer](#mauierrorhandlinginitializer).
  - `[Rubric §30, Compliance/Privacy]` §30 assesses whether personal data is kept only as long as it is needed. A personal-data export copied to a temp folder for the share sheet is bounded to one app session instead of lingering until the OS clears its temp directory.
- **Walkthrough**: the class is `sealed` and has no state of its own (`SensitiveFileStagingPurgeInitializer.cs:11`). `Initialize(IServiceProvider services)` null-guards its argument (`SensitiveFileStagingPurgeInitializer.cs:14-16`), then resolves [SensitiveFileStagingFolder](#sensitivefilestagingfolder) with `GetService` and calls `Purge()` on it only when one is registered (`SensitiveFileStagingPurgeInitializer.cs:18`). `Purge()` deletes the folder recursively and swallows `DirectoryNotFoundException` (nothing was staged), `IOException` (a file still in use) and `UnauthorizedAccessException`, leaving the folder for the next stage's own purge (`MMCA.Common.UI.Maui/Capabilities/Files/SensitiveFileStagingFolder.cs:71-93`).
- **Why it's built this way**: the class doc calls the purge best effort, like the purge itself (`SensitiveFileStagingPurgeInitializer.cs:8-9`): a failed startup purge is not an error worth stopping the app for, because every later `StageAsync` empties the folder again before it writes (`MMCA.Common.UI.Maui/Capabilities/Files/SensitiveFileStagingFolder.cs:60-64`). Resolving the folder with `GetService` keeps the hook a no-op on a container that registered no folder.
- **Where it's used**: registered as an `IMauiInitializeService` singleton by [DependencyInjection](#dependencyinjection)'s `AddMauiDeviceCapabilities(string sensitiveFileStagingFolderName)`, right after the folder and the `ISensitiveFileSaver` it backs (`MMCA.Common.UI.Maui/DependencyInjection.cs:58-60`), and so reached through [HostingDependencyInjection](#hostingdependencyinjection)'s `UseMauiDeviceCapabilities(...)` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:29-33,43`).
- **Caveats / not-in-source**: no first-party head registers it yet. Both MAUI heads pin `MMCA.Common.UI.Maui` 1.326.0 (`MMCA.ADC/Directory.Packages.props:198`, `MMCA.Store/Directory.Packages.props:53`) and still call the parameterless `UseMauiDeviceCapabilities()` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs:112`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiProgram.cs:76`), the shape before the staging folder parameter existed. No test in MMCA.Common exercises this type directly.

### DependencyInjection

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui` · `MMCA.Common.UI.Maui/DependencyInjection.cs:37` · Level 3 · class (static)

- **What it is**: the service-level registration surface for the MAUI native device-capability layer ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). It binds every capability contract the framework backs natively to its MAUI implementation (`AddMauiDeviceCapabilities()`), and adds five deliberately separate opt-ins: the secure-enclave token pipeline (`AddCommonMauiTokenStorage()`), the platform push-token provider (`AddMauiPushDeviceTokenProvider()`), the public-URL link builder (`AddCommonMauiPublicLinkBuilder()`), the native [IFormFactor](#iformfactor) (`AddMauiFormFactor()`), and an app `User-Agent` for the shared `"APIClient"` (`AddCommonMauiAppUserAgent()`).
- **Depends on**: first-party, the capability contract set in `MMCA.Common.UI.Services.Capabilities` with their `Maui*` bodies in `MMCA.Common.UI.Maui.Capabilities`, plus `MMCA.Common.UI.Maui.Services`, `MMCA.Common.UI.Services`, `MMCA.Common.UI.Services.Auth.Devices` and `MMCA.Common.UI.Services.Auth.Tokens` for [IFormFactor](#iformfactor), [IPublicLinkBuilder](group-15-common-ui-framework.md#ipubliclinkbuilder), [IDeviceMetadataReporter](group-15-common-ui-framework.md#idevicemetadatareporter), [ISecureTokenStore](group-15-common-ui-framework.md#isecuretokenstore), [ITokenStorageService](group-15-common-ui-framework.md#itokenstorageservice) and [SecureStoreTokenStorageService](group-15-common-ui-framework.md#securestoretokenstorageservice) (`MMCA.Common.UI.Maui/DependencyInjection.cs:1-26`). Externals: `IServiceCollection` as the extended type.
- **Concept introduced**: **`extension(IServiceCollection)` registration blocks, and lifetime choice as documented intent.** The class is `static` (`DependencyInjection.cs:37`) and every member lives inside an `extension(IServiceCollection services)` block (`DependencyInjection.cs:39`), the C# preview extension-member syntax this codebase uses for DI registration everywhere (see the [primer](00-primer.md#2-architectural-styles-this-codebase-commits-to)); the methods appear as instance methods on `IServiceCollection` at the call site. Two lifetimes appear here and the code explains both: **singleton** for the capability services, because a MAUI head is single-user and the stateful ones (connectivity, battery) wrap app-global platform events (`DependencyInjection.cs:62-63`), and **scoped** for [IExternalAuthBroker](#iexternalauthbroker), which navigates through the circuit's `NavigationManager` after a system-browser round trip (`DependencyInjection.cs:101-103`), and for the token pipeline so component code sees one lifetime across every head (`DependencyInjection.cs:125-127`).
  - `[Rubric §1, SOLID]` §1 assesses dependency inversion in practice. Every consumer depends on a capability interface and never on a MAUI type, which is what makes the browser and fallback adapters in this group drop-in substitutes.
  - `[Rubric §29, Resilience, Reliability & Business Continuity]` §29 assesses whether infrastructure concerns are composed in one place instead of scattered. A single extension method carries the entire native binding set, so a head's `MauiProgram` stays short and no capability can be silently forgotten.
  - `[Rubric §11, Security]` §11 assesses how credentials are stored and handled. The token half puts both tokens in the platform secure enclave and guards every read and write, so an OS-invalidated keystore entry degrades to one clean re-login rather than an unhandled throw on launch (`DependencyInjection.cs:114-117`).
- **Walkthrough**: `AddMauiDeviceCapabilities(string sensitiveFileStagingFolderName)` (`DependencyInjection.cs:53`) takes the head's own temp sub-folder name for sensitive files handed to the share sheet; it is required, so no head is left on the browser-only default (`DependencyInjection.cs:47-52`). It first registers the sensitive file hand-off: a `SensitiveFileStagingFolder` singleton built from that name (validated at composition rather than on the first export), `MauiSensitiveFileSaver` as `ISensitiveFileSaver`, and [SensitiveFileStagingPurgeInitializer](#sensitivefilestagingpurgeinitializer) as an `IMauiInitializeService` (`DependencyInjection.cs:55-60`). It then registers seventeen capability contracts as singletons in one block (`DependencyInjection.cs:64-80`): connectivity, battery, share, clipboard, haptics, map navigation, geolocation, geocoding, external links, text-to-speech, accessibility announcer, local notifications, screenshot, device preferences, local cache, biometrics, and speech-to-text. The same block then registers [MauiInitialThemeModeSource](#mauiinitialthememodesource) as `IInitialThemeModeSource`, so the theme provider paints its first frame in the stored Day/Dark mode rather than light-then-dark ([ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html), `DependencyInjection.cs:82-84`). Four further registrations carry conditions or contracts and are commented for it. [IPushRegistrationService](#ipushregistrationservice) is bound to [MauiPushRegistrationService](#mauipushregistrationservice) but yields nothing until the app registers a credentialed [IPushDeviceTokenProvider](#ipushdevicetokenprovider), so it is wired-but-inert out of the box ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html), `DependencyInjection.cs:86-89`). [IDeviceMetadataReporter](group-15-common-ui-framework.md#idevicemetadatareporter) is bound to [MauiDeviceMetadataReporter](#mauidevicemetadatareporter), which sends `DeviceInfo` plus a per-install id after each sign-in ([AuthUIService](group-15-common-ui-framework.md#authuiservice)) and, until one report succeeds, after a token refresh ([SecureStoreTokenStorageService](group-15-common-ui-framework.md#securestoretokenstorageservice)), so the signed-in devices list names this device; it is a singleton by contract, because the once-per-process backfill is tracked per reporter instance (`DependencyInjection.cs:91-95`). [IMediaPickerService](#imediapickerservice) is bound to [MauiMediaPickerService](#mauimediapickerservice), whose capture path prompts for the camera permission the head must declare, Android `CAMERA` plus the iOS usage strings ([ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html), `DependencyInjection.cs:97-99`). [IExternalAuthBroker](#iexternalauthbroker) is `AddScoped` to [MauiExternalAuthBroker](#mauiexternalauthbroker) and stays inert (`IsAvailable == false`) until the head configures `OAuth:MobileRedirectScheme` and registers the platform callback (`DependencyInjection.cs:101-104`). Last, it calls `AddMauiCapabilitiesJsModule()` ([MauiCapabilitiesJsModuleRegistration](#mauicapabilitiesjsmoduleregistration)) to register the capabilities JS module the credential-link pages (sign-in link, confirm email, reset password) read the URL fragment through; without it they resolve `null` and report the link as incomplete on every MAUI head (`DependencyInjection.cs:106-109`). The method returns `services` for chaining (`DependencyInjection.cs:110`).
  `AddCommonMauiTokenStorage()` registers the pipeline in two scoped halves: [MauiSecureTokenStore](#mauisecuretokenstore) as `ISecureTokenStore` and [SecureStoreTokenStorageService](group-15-common-ui-framework.md#securestoretokenstorageservice) as `ITokenStorageService` on top of it, the latter checking expiry and refreshing proactively instead of handing callers a stale bearer (`DependencyInjection.cs:130-134`). Both halves are required, and the split is what keeps the graph acyclic: storage depends on the refresher, and the refresher depends on the raw store rather than back on storage (`DependencyInjection.cs:121-122`).
  `AddMauiPushDeviceTokenProvider()` is the one compile-time-conditional member: under `#if ANDROID` it registers `FcmPushDeviceTokenProvider`, under `IOS || MACCATALYST` it registers `ApnsPushDeviceTokenProvider`, and the windows TFM registers nothing at all so the pipeline stays inert there (`DependencyInjection.cs:151-159`). Both providers are additionally configuration-gated on `Push:Fcm` credentials and `Push:Apns:Enabled` (`DependencyInjection.cs:143-145`).
  `AddCommonMauiPublicLinkBuilder()` binds [MauiPublicLinkBuilder](#mauipubliclinkbuilder) as the scoped `IPublicLinkBuilder`, so share, copy-link and QR affordances emit the public web URL from `PublicSite:BaseUrl` instead of the WebView's internal origin (`DependencyInjection.cs:161-168`). `AddMauiFormFactor()` binds [IFormFactor](#iformfactor) to [MauiFormFactor](#mauiformfactor) as a singleton, kept separate from `AddMauiDeviceCapabilities()` so heads that still register their own implementation keep last-registration-wins control (`DependencyInjection.cs:170-177`).
  `AddCommonMauiAppUserAgent()` makes the head identify itself on every `"APIClient"` call: it registers [MauiAppUserAgentHandler](#mauiappuseragenthandler) as transient and appends it to that named client's pipeline (`DependencyInjection.cs:194-195`). The request then carries the app's `User-Agent` (app name and version from `AppInfo`, platform and OS version from `DeviceInfo`, with the `MmcaApp` marker), the server records it on the refresh session at login, register and refresh, and the signed-in devices list reads "{App} app on {Platform}" instead of "Unrecognized device" (`DependencyInjection.cs:180-186`). It must run after `AddUIShared`, which registers the `"APIClient"` itself; this only adds a handler to that registration (`DependencyInjection.cs:188-189`).
- **Why it's built this way**: the class doc is explicit that these are plain `Add` calls (not `TryAdd`) and must run **after** `AddUIShared`, so the native bodies override the shared fallback defaults under last-registration-wins (`DependencyInjection.cs:33-35`). That is the whole selection mechanism of [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html): the shared package always `TryAdd`-registers an inert default so the DI graph resolves on every host, and a native head simply overwrites the entries it can do better. Splitting token storage, push tokens, the link builder, form factor and app user agent into their own methods preserves that same override control per concern for a head that wants its own implementation. Token storage is scoped rather than singleton purely to match its browser siblings, `AddCommonServerTokenStorage()` in MMCA.Common.UI.Web and the WASM [WasmTokenStorageService](group-15-common-ui-framework.md#wasmtokenstorageservice), so component code depends on one lifetime everywhere (`DependencyInjection.cs:125-127`).
- **Where it's used**: `AddMauiDeviceCapabilities()` is called by [HostingDependencyInjection](#hostingdependencyinjection)'s `UseMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:43`), the builder-level entry point the class doc steers heads toward (`DependencyInjection.cs:31-33`). The five opt-ins are called directly by each head: ADC calls all five (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs:104,135,156,176,182`), Store calls every opt-in except the push-token provider: the app user agent, the public link builder, token storage and form factor (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiProgram.cs:71,116,128,134`).
- **Caveats / not-in-source**: "wired but inert" is a real runtime state for push registration, media capture, external auth, and the push-token providers. Registration does not imply the capability works without the extra host configuration each comment names. The platform wiring the push providers depend on stays app-side: the Android `POST_NOTIFICATIONS` declaration and credentials, and on iOS the `aps-environment` entitlement plus the two AppDelegate callbacks that publish into `ApnsTokenBridge` (`DependencyInjection.cs:145-148`). Not determinable from source in this unit: the bodies of the individual `Maui*Service` implementations, which the other units of this group cover.

### DeviceCapabilitiesInitializer

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui` · `MMCA.Common.UI.Maui/DeviceCapabilitiesInitializer.cs:14` · Level 3 · class (sealed)

- **What it is**: a MAUI startup hook that bridges local-notification taps into Blazor routing. It implements `IMauiInitializeService`, so its `Initialize` runs while the MAUI app is being built, and it forwards the route carried by a tapped reminder to the shared [IDeepLinkDispatcher](#ideeplinkdispatcher) (`MMCA.Common.UI.Maui/DeviceCapabilitiesInitializer.cs:7-14`).
- **Depends on**: first-party, [IDeepLinkDispatcher](#ideeplinkdispatcher) from `MMCA.Common.UI.Services.Capabilities.Navigation` (`DeviceCapabilitiesInitializer.cs:1,21`). Externals: `IMauiInitializeService` (MAUI hosting), and `Plugin.LocalNotification` with its `NotificationActionEventArgs` (`DeviceCapabilitiesInitializer.cs:2-3`).
- **Concept introduced**: **cold-start deep-link buffering.** This type is the native publisher end of the deep-link funnel; the receiver end is the shared `DeepLinkListener` component rendered in the layout. A tap that arrives while the app is running travels live through [IDeepLinkDispatcher](#ideeplinkdispatcher); a tap that cold-starts the process arrives before the Blazor router exists, so the dispatcher buffers the pending route until first render and the listener drains it (`DeviceCapabilitiesInitializer.cs:8-12`).
  - `[Rubric §25, Navigation & IA]` §25 assesses how navigation intent flows through the app. Routing every native entry point through one dispatcher keeps the Blazor router the single source of truth for where the user lands.
  - `[Rubric §29, Resilience & Business Continuity]` §29 assesses graceful handling of edge states. The cold-start buffer is what stops a tap that launched the process from being lost before there is anything to navigate.
- **Walkthrough**: the class is `sealed` (`DeviceCapabilitiesInitializer.cs:14`). `Initialize(IServiceProvider services)` null-guards its argument (`DeviceCapabilitiesInitializer.cs:17-19`), then resolves [IDeepLinkDispatcher](#ideeplinkdispatcher) with `GetService` rather than `GetRequiredService` and returns early when none is registered (`DeviceCapabilitiesInitializer.cs:21-25`), so a head without the dispatcher gets a no-op instead of a startup crash. When one is present it subscribes to `LocalNotificationCenter.Current.NotificationActionTapped` with a lambda closing over the resolved dispatcher (`DeviceCapabilitiesInitializer.cs:27`). The static handler `OnNotificationTapped` (`DeviceCapabilitiesInitializer.cs:30`) ignores dismissals (`DeviceCapabilitiesInitializer.cs:32-35`), reads the app-relative route from `args.Request?.ReturningData` (`DeviceCapabilitiesInitializer.cs:37`), and publishes only when that route is non-blank (`DeviceCapabilitiesInitializer.cs:38-41`).
- **Why it's built this way**: notification metadata is not routing. Translating the plugin's tap event into this codebase's own [IDeepLinkDispatcher](#ideeplinkdispatcher) vocabulary here means the shared listener component never references `Plugin.LocalNotification`, so the same component works on hosts that have no notification plugin at all ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). Wiring it as an `IMauiInitializeService` establishes the subscription exactly once, at app build time, before any UI renders. The defensive early return is what makes the hook safe to register unconditionally, which is why [HostingDependencyInjection](#hostingdependencyinjection) can add it with no condition.
- **Where it's used**: registered by [HostingDependencyInjection](#hostingdependencyinjection) as an `IMauiInitializeService` singleton inside `UseMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:44`); the routes it publishes are consumed through [IDeepLinkDispatcher](#ideeplinkdispatcher) (implemented by [DeepLinkDispatcher](#deeplinkdispatcher)) by the shared `DeepLinkListener` component that ADC registers with its MAUI-only UI module (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs:170-172`).
- **Caveats / not-in-source**: the route contract is entirely `ReturningData` on the scheduled notification, so a reminder created without an app-relative route in that field produces no navigation. Not determinable from source in this unit: the `DeepLinkListener` component body and the scheduling code that populates `ReturningData`, both outside this unit.

### HostingDependencyInjection

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui` · `MMCA.Common.UI.Maui/HostingDependencyInjection.cs:15` · Level 4 · class (static)

- **What it is**: the `MauiAppBuilder`-level entry point for the device-capability layer ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)), the hybrid culture wiring ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)), and the process-wide unhandled-exception hook. Four builder extensions: `UseMauiDeviceCapabilities()` composes the service registrations plus the platform hooks that need the builder itself, `UseMmcaMauiErrorHandling(...)` installs the last-chance handlers, `UseCommonBarcodeScanner(...)` is the opt-in camera-scanning add-on, and `UseMauiCulture()` is the separately callable culture half (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:10-15`).
- **Depends on**: first-party, [DependencyInjection](#dependencyinjection)'s `AddMauiDeviceCapabilities(...)` (`HostingDependencyInjection.cs:43`), [DeviceCapabilitiesInitializer](#devicecapabilitiesinitializer) (`HostingDependencyInjection.cs:44`), [MauiErrorHandlingInitializer](#mauierrorhandlinginitializer) (`HostingDependencyInjection.cs:88`), [MauiBarcodeScannerService](#mauibarcodescannerservice) behind [IBarcodeScannerService](#ibarcodescannerservice) (`HostingDependencyInjection.cs:122-123`), and the globalization pair [MauiCultureApplier](#mauicultureapplier) / [MauiCultureInitializer](#mauicultureinitializer) behind [ICultureApplier](group-15-common-ui-framework.md#icultureapplier) (`HostingDependencyInjection.cs:2,140-141`). Externals: `MauiAppBuilder` as the extended type, `Plugin.LocalNotification`'s `UseLocalNotification()` (`HostingDependencyInjection.cs:5,42`), and `ZXing.Net.Maui.Controls`' `UseBarcodeReader()` (`HostingDependencyInjection.cs:6,121`).
- **Concept introduced**: **builder-level versus service-level composition.** This is the layered pairing that runs through MAUI hosting: [DependencyInjection](#dependencyinjection) registers services on `IServiceCollection`, while this class operates on `MauiAppBuilder` because some steps (the Plugin.LocalNotification lifecycle wiring, the ZXing handler registration, the `IMauiInitializeService` hooks) need more than a service collection. It uses the same `extension(MauiAppBuilder builder)` block syntax (`HostingDependencyInjection.cs:17`). The second concept, visible in `UseCommonBarcodeScanner`, is **lazy text resolution**: everything in this class runs while the app is being built, which is *before* [MauiCultureInitializer](#mauicultureinitializer) restores the user's persisted language, so any string captured eagerly here would be pinned to the startup device language for the life of the process. Taking `Func<string>` delegates instead, invoked once per scan when the page is built, is what makes the modal follow the in-app language switch (`HostingDependencyInjection.cs:99-104`).
  - `[Rubric §15, Best Practices & Code Quality]` §15 assesses how hard the framework is to adopt correctly. Folding four easy-to-forget steps into one fluent call removes most of the ways a head can be left half-configured.
  - `[Rubric §33, Developer Experience]` §33 assesses the ceremony a developer pays for a working host. One builder extension plus a small set of documented obligations is that ceremony, and the obligations the wrapper cannot absorb are spelled out in XML docs instead of failing silently.
  - `[Rubric §27, i18n]` §27 assesses whether localization reaches every surface. The `Func<string>` parameters exist precisely so the scan page follows the in-app language switch rather than the startup device language, and the culture fold-in guarantees a hybrid head has a working applier at all.
  - `[Rubric §13, Observability & Operability]` §13 assesses whether failures become visible. `UseMmcaMauiErrorHandling` is the one line that makes a background-thread throw land in the app's logger at `Critical` under a dedicated category instead of vanishing (`HostingDependencyInjection.cs:55-62`).
- **Walkthrough**: `UseMauiDeviceCapabilities(string sensitiveFileStagingFolderName)` (`HostingDependencyInjection.cs:40`) takes the head's temp sub-folder name for sensitive files handed to the share sheet (`HostingDependencyInjection.cs:35-39`) and does four things in order: `builder.UseLocalNotification()` initializes the notification plugin (`:42`); `builder.Services.AddMauiDeviceCapabilities(sensitiveFileStagingFolderName)` binds every native capability plus the sensitive file hand-off and its app-start purge ([SensitiveFileStagingPurgeInitializer](#sensitivefilestagingpurgeinitializer), `:29-33`, `:43`); `AddSingleton<IMauiInitializeService, DeviceCapabilitiesInitializer>()` registers the notification-tap deep-link bridge (`:44`); and `builder.UseMauiCulture()` folds in the hybrid culture wiring (`:51`). It returns `builder` for chaining (`:52`).
  `UseMmcaMauiErrorHandling(Action<Exception, string>? onUnhandled = null)` (`HostingDependencyInjection.cs:86-90`) is a single registration: an `IMauiInitializeService` singleton built from a **constructed instance** of [MauiErrorHandlingInitializer](#mauierrorhandlinginitializer), because the optional crash-reporter callback has to be captured (`:88`). Its doc carries the operational contract: call it once, a second call is ignored rather than doubling every report, and ordering does not matter because the handlers are installed when the app is built (`HostingDependencyInjection.cs:72-76`).
  `UseCommonBarcodeScanner(Func<string> cancelText, Func<string> cameraDescription)` (`HostingDependencyInjection.cs:114-125`) null-guards both delegates (`:118-119`), calls `builder.UseBarcodeReader()` to register the ZXing.Net.MAUI handlers (`:121`), and registers [IBarcodeScannerService](#ibarcodescannerservice) as a singleton built from a factory that hands both delegates to [MauiBarcodeScannerService](#mauibarcodescannerservice) (`:122-123`), which invokes them once per scan.
  `UseMauiCulture()` (`HostingDependencyInjection.cs:138-143`) does two things: `AddScoped<ICultureApplier, MauiCultureApplier>()` replaces the web applier that round-trips a server `/culture/set` endpoint no hybrid head hosts (`:140`), and `AddSingleton<IMauiInitializeService, MauiCultureInitializer>()` restores the persisted culture at startup (`:141`). Calling it twice is harmless (`:133`).
- **Why it's built this way**: the class doc pins the ordering constraint, call this **after** `AddUIShared` in `MauiProgram.CreateMauiApp` (`HostingDependencyInjection.cs:12-13`), because [DependencyInjection](#dependencyinjection) uses plain `Add` to override the shared TryAdd defaults. The culture fold-in is explained in an inline comment as a deliberate cross-ADR decision (`HostingDependencyInjection.cs:46-50`): culture belongs to ADR-027 rather than ADR-042, but a hybrid head that skips it ends up with a culture switcher that navigates to a server endpoint it does not host and renders the not-found page, so wiring it here means no head can be left half-configured, while `UseMauiCulture()` stays public for a head that composes by hand. Barcode scanning is deliberately **not** folded in (`HostingDependencyInjection.cs:95-97`): a head that never scans should ship neither the camera handler nor a camera permission declaration, and the head still declares the platform permission itself, Android `CAMERA` and iOS `NSCameraUsageDescription` (`HostingDependencyInjection.cs:107-108`). One step the wrapper cannot take at all is the MauiCommunityToolkit registration: speech-to-text ([MauiSpeechToTextService](#mauispeechtotextservice)) depends on it, and the toolkit's MCT001 analyzer requires `.UseMauiCommunityToolkit()` to appear in the app's own `UseMauiApp<T>()` chain, so the doc states the requirement rather than hiding it (`HostingDependencyInjection.cs:24-27`).
- **Where it's used**: called per MAUI head in `MauiProgram.CreateMauiApp`. ADC calls `UseMauiDeviceCapabilities()` right after `AddUIShared` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs:98,112`), `UseMmcaMauiErrorHandling()` with no callback (`:119`), and the barcode scanner with resource lookups, placed after the UI module that owns the check-in surface so the plain `Add` is the last registration to run (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs:166-168`). Store calls `UseMauiDeviceCapabilities()` (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiProgram.cs:76`) and `UseMmcaMauiErrorHandling()` (`:84`) but registers no scanner. Both heads chain `.UseMauiCommunityToolkit()` themselves (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs:57`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiProgram.cs:43`).
- **Caveats / not-in-source**: the head keeps obligations this wrapper cannot fulfill: chaining `.UseMauiCommunityToolkit()`, declaring the camera permission when it scans, and supplying the per-capability configuration each inert service needs (push credentials, `OAuth:MobileRedirectScheme`). The error handler covers managed exceptions only; a native crash, a stack overflow or a fail-fast tears the process down below the runtime and no handler here runs (`HostingDependencyInjection.cs:64-68`). Not determinable from source in this unit: the scan page ZXing builds at runtime, covered with [MauiBarcodeScannerService](#mauibarcodescannerservice) elsewhere in this group.

### IBiometricAuthenticator
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common.UI/Services/Capabilities/Auth/IBiometricAuthenticator.cs:9` · Level 0 · interface

- **What it is**: prompts for platform biometric or device-credential authentication (fingerprint,
  Face ID, Windows Hello) to gate stored-token auto-login behind an opt-in app lock.
- **Depends on**: BCL only.
- **Concept introduced, fail-closed boolean auth gating.** `[Rubric §11, Security]` and `[Rubric §26,
  Front-End Security]` assess whether client-side auth degrades safely. The contract is deliberately
  all-booleans (`IBiometricAuthenticator.cs:5-7`): availability and outcome are both `bool` so that on
  *any* failure the caller falls back to the normal credential login, never to a weaker path. The
  app-lock gated by this service is toggled through
  [`DevicePreferenceKeys.AppLockEnabled`](#devicepreferencekeys) ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) Wave 4).
- **Walkthrough**
  - `IsAvailableAsync(CancellationToken = default)` (`IBiometricAuthenticator.cs:12`): whether a
    biometric or device-credential prompt can be presented right now.
  - `AuthenticateAsync(string reason, CancellationToken = default)` (`IBiometricAuthenticator.cs:19`):
    shows the platform prompt with a localized `reason` (`IBiometricAuthenticator.cs:15`); returns
    `true` only on positive verification, and cancellation, lockout, and errors all collapse to `false`
    (`IBiometricAuthenticator.cs:16-17`).
- **Why it's built this way**: folding cancellation, lockout, and error into a single `false` keeps the
  call site's decision binary (verified or not) and forbids a partial-success path; the localized
  `reason` is required because the platform surfaces it in the system prompt.
- **Where it's used**: implemented by [`MauiBiometricAuthenticator`](#mauibiometricauthenticator) and
  the inert [`NullBiometricAuthenticator`](#nullbiometricauthenticator), the TryAdd default
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:55`); consumed by the auto-login
  app-lock gate, and faked in component tests by
  [`FakeBiometricAuthenticator`](group-29-testing-infrastructure.md#per-project-test-rollup).
- **Caveats / not-in-source**: the actual token store and auto-login flow live in the head apps and
  the Identity layer; this contract only decides "is the user present".

### IAccessibilityAnnouncer
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Accessibility` · `MMCA.Common.UI/Services/Capabilities/Accessibility/IAccessibilityAnnouncer.cs:9` · Level 0 · interface

- **What it is**: a one-method contract that pushes a spoken announcement to the platform screen
  reader for events a sighted user perceives only visually (a live poll opening, a question being
  answered, the unread badge incrementing).
- **Depends on**: BCL only (`System.Threading.Tasks.Task`, `System.Threading.CancellationToken`).
- **Concept introduced, the per-capability contract with per-host adapters.** This whole group is a
  family of narrow interfaces in `MMCA.Common.UI`, each wrapping one device capability so shared Blazor
  components can call it uniformly while three implementations (MAUI-native, browser-JS-interop, and an
  inert fallback) are chosen per host at DI composition time ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). `[Rubric §1, SOLID]`
  (interface segregation and dependency inversion: components depend on the tiny abstraction, never a
  platform SDK) and `[Rubric §2, Design Patterns]` (this is the Strategy/adapter plus Null-Object
  pairing repeated across the group). `[Rubric §21, Accessibility]` assesses whether non-visual users
  get equivalent information; this contract routes to MAUI `SemanticScreenReader` on native and an
  `aria-live` region in browsers (`IAccessibilityAnnouncer.cs:4-7`), and is a deliberate silent no-op
  when no assistive technology is active (`IAccessibilityAnnouncer.cs:7`).
- **Walkthrough**: `AnnounceAsync(string message, CancellationToken = default)`
  (`IAccessibilityAnnouncer.cs:12`): announces politely, that is, without interrupting speech already in
  progress (`IAccessibilityAnnouncer.cs:11`).
- **Why it's built this way**: a spoken-announcement need has no cross-platform BCL surface, so the
  capability is inverted behind an interface and satisfied by whichever adapter the host registers; the
  fallback keeps call sites unconditional (they never branch on "is a screen reader present").
- **Where it's used**: the framework default is the inert
  [`NullAccessibilityAnnouncer`](#nullaccessibilityannouncer), TryAdd-registered as a singleton in
  `AddDeviceCapabilityDefaults` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:51`); web
  heads override it with [`BrowserAccessibilityAnnouncer`](#browseraccessibilityannouncer) in
  `AddBrowserDeviceCapabilities` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:118`), and
  the native [`MauiAccessibilityAnnouncer`](#mauiaccessibilityannouncer) ships in the
  `MMCA.Common.UI.Maui` package. Called by live-update components in the head apps.

### AutofillCallback
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common.UI/Services/Capabilities/Auth/BrowserPasskeyCapability.cs:123` · Level 0 · class (internal sealed, nested)

- **What it is**: the .NET object that `passkeys.js` calls back into when the user picks a passkey from
  the browser's autofill suggestions (`BrowserPasskeyCapability.cs:121-122`). It is nested inside
  [`BrowserPasskeyCapability`](#browserpasskeycapability) and is not public.
- **Depends on**: BCL `Func<JsonElement, Task>` and `System.Text.Json.JsonElement`; the Blazor
  `[JSInvokable]` attribute.
- **Concept**: a JS-to-.NET callback target. Every other capability in this group calls JS and awaits
  an answer; autofill inverts the direction, because the browser answers *later*, whenever the user
  picks a suggestion. The capability wraps the caller's delegate in this object and hands a
  `DotNetObjectReference` to JS (`BrowserPasskeyCapability.cs:64-65`); JS invokes it by method name
  (`MMCA.Common.UI/wwwroot/passkeys.js:164`). `[Rubric §18, UI Architecture]` assesses how UI code
  crosses the JS interop boundary; this keeps the interop-visible surface to one internal method
  rather than exposing a component.
- **Walkthrough**: primary constructor capturing `onCredential` (`BrowserPasskeyCapability.cs:123`).
  `OnAutofillCredential(JsonElement credential)` (`BrowserPasskeyCapability.cs:128-129`), marked
  `[JSInvokable]`, forwards the assertion (the `AuthenticationResponseJSON` shape,
  `BrowserPasskeyCapability.cs:126`) to the delegate and returns its task.
- **Why it's built this way**: the reference is owned by the capability, which disposes the previous one
  before creating a new one (`BrowserPasskeyCapability.cs:64`) and disposes it again in
  `DisposeAsync` (`BrowserPasskeyCapability.cs:99`), so a restarted autofill never leaks a pinned
  .NET object.
- **Where it's used**: created only by `BrowserPasskeyCapability.StartAutofillAsync`
  (`BrowserPasskeyCapability.cs:65`); no usage outside the defining file.

### ExternalSignInResult
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common.UI/Services/Capabilities/Auth/ExternalSignInResult.cs:9` · Level 0 · class (sealed)

- **What it is**: how a brokered external sign-in ended: whether the user ended up authenticated and,
  when the server refused the sign-in, the server's error code (for example
  `Auth.ExternalEmailNotVerified`), so the Login page can show the same mapped refusal the web flow
  shows instead of a generic "try again" (`ExternalSignInResult.cs:3-8`).
- **Depends on**: BCL only.
- **Concept**: a small closed result type with a private constructor and two named ways in. It is not
  the framework `Result<T>` (taught in the primer): this lives in `MMCA.Common.UI`, carries no error
  list, and models one outcome a UI decision needs. `[Rubric §11, Security]` assesses authentication
  design; separating "the server refused you, here is why" from "dismissed or cancelled" keeps a
  sign-in that can never succeed from looking retryable.
- **Walkthrough**
  - Private constructor `(bool succeeded, string? errorCode)` (`ExternalSignInResult.cs:11-15`).
  - `Success` (`ExternalSignInResult.cs:18`): a static shared instance, the result of a sign-in that
    handed off to the completion page, with `ErrorCode` null.
  - `Succeeded` (`ExternalSignInResult.cs:21`) and `ErrorCode` (`ExternalSignInResult.cs:27`): the error
    code is null on success and on any failure without one (dismissed, cancelled, unsupported, an
    unreadable callback, `ExternalSignInResult.cs:23-26`).
  - `Failed(string? errorCode = null)` (`ExternalSignInResult.cs:32`): the failed result, with or without
    a server code.
- **Why it's built this way**: a bare `bool` could not carry the server's reason, and the private
  constructor means a result is always one of the two shapes, never `Succeeded = true` with an error
  code.
- **Where it's used**: returned by [`IExternalAuthBroker.SignInAsync`](#iexternalauthbroker)
  (`MMCA.Common.UI/Services/Capabilities/Auth/IExternalAuthBroker.cs:21`).
  [`MauiExternalAuthBroker`](#mauiexternalauthbroker) returns `Failed()` on each local exit, `Failed(serverError)`
  when the callback carries a server error, and `Success` when a code was received
  (`MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs:66,127,139`);
  [`UnavailableExternalAuthBroker`](#unavailableexternalauthbroker) always returns `Failed()`. The Login
  page maps `ErrorCode` to a message and falls back to the generic failure text
  (`MMCA.Common.UI/Pages/Auth/Login.razor:339-342`); covered by `LoginBrokerRefusalTests`
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Pages/Auth/Broker/LoginBrokerRefusalTests.cs`).

### IPasskeyCapability
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common.UI/Services/Capabilities/Auth/IPasskeyCapability.cs:16` · Level 0 · interface

- **What it is**: the head's WebAuthn capability: it runs the browser half of a passkey ceremony
  (`IPasskeyCapability.cs:5-10`). Browser heads register
  [`BrowserPasskeyCapability`](#browserpasskeycapability); every other head keeps
  [`UnavailablePasskeyCapability`](#unavailablepasskeycapability), so a MAUI head hides passkey
  affordances instead of offering a ceremony it cannot run.
- **Depends on**: BCL `System.Text.Json.JsonElement`, `Task`, `CancellationToken`.
- **Concept**: opaque JSON across the capability boundary. Options and credentials cross as
  `JsonElement` in the WebAuthn `*JSON` shapes (binary members base64url-encoded), exactly what the
  API's passkey endpoints take and return, so nothing between the endpoint and the browser has to
  understand them (`IPasskeyCapability.cs:11-15`). It follows the same per-host contract shape taught at
  [`IAccessibilityAnnouncer`](#iaccessibilityannouncer) ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)), with an `IsAvailable` probe like
  [`IExternalAuthBroker`](#iexternalauthbroker). `[Rubric §11, Security]` assesses authentication design;
  the client never inspects or builds a credential, so the server stays the only party that verifies
  one ([ADR-139](https://ivanball.github.io/docs/adr/139-passkeys-webauthn-opt-in-sign-in.html)).
- **Walkthrough**
  - `IsAvailable` (`IPasskeyCapability.cs:19`): whether this head can run a ceremony at all.
  - `CreateAsync(JsonElement options, CancellationToken = default)` (`IPasskeyCapability.cs:25`):
    `navigator.credentials.create` for options from `auth/passkeys/register/options`; null when the
    user cancelled or the browser cannot (`IPasskeyCapability.cs:21-24`).
  - `GetAsync(JsonElement options, CancellationToken = default)` (`IPasskeyCapability.cs:31`):
    `navigator.credentials.get` with the browser's own prompt, for options from
    `auth/passkeys/signin/options`; null on cancel or no support.
  - `IsAutofillAvailableAsync(CancellationToken = default)` (`IPasskeyCapability.cs:40`): whether the
    browser supports conditional mediation. It is asked BEFORE any sign-in options are requested for
    autofill, so a browser without it stores no server challenge (`IPasskeyCapability.cs:33-37`).
  - `StartAutofillAsync(JsonElement options, Func<JsonElement, Task> onCredential, CancellationToken = default)`
    (`IPasskeyCapability.cs:50`): starts autofill; the browser offers passkeys in the email field's
    suggestions and `onCredential` runs if one is picked. Returns true only when it started.
  - `CancelAutofillAsync()` (`IPasskeyCapability.cs:54`): stops a pending autofill so a modal request can
    run.
- **Why it's built this way**: [ADR-139](https://ivanball.github.io/docs/adr/139-passkeys-webauthn-opt-in-sign-in.html) makes passkeys opt-in, and
  [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) selects the capability per head. Every member answers null or false
  rather than throwing on cancel or no support, so a component treats "no credential" as one case.
- **Where it's used**: TryAdd default [`UnavailablePasskeyCapability`](#unavailablepasskeycapability)
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:61`), overridden on browser heads
  (`DependencyInjection.cs:126`). The Login page offers passkeys only when `SignIn:OfferPasskeys` is on
  and the resolved capability reports `IsAvailable` (`MMCA.Common.UI/Pages/Auth/Login.razor.cs:200-203`).
  Injected by `PasskeySignInButton` (`MMCA.Common.UI/Components/Auth/PasskeySignInButton.razor.cs:42`) and
  `PasskeysPanel` (`MMCA.Common.UI/Components/Auth/PasskeysPanel.razor.cs:41`).

### BrowserPasskeyCapability
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common.UI/Services/Capabilities/Auth/BrowserPasskeyCapability.cs:14` · Level 1 · class (sealed)

- **What it is**: the browser adapter for [`IPasskeyCapability`](#ipasskeycapability): it runs the
  WebAuthn ceremony through `navigator.credentials` via the RCL's `passkeys.js` module.
- **Depends on**: [`IPasskeyCapability`](#ipasskeycapability), the nested
  [`AutofillCallback`](#autofillcallback), `LazyJsModule`, the internal `JsInteropFailure` classifier,
  and Blazor's `IJSRuntime` and `DotNetObjectReference`; implements `IAsyncDisposable`.
- **Concept**: a ceremony that waits on a person. The browser prompt can sit for minutes while the user
  finds a security key or reads a phone, so the call carries its own limit, `CeremonyTimeout` of 5
  minutes (`BrowserPasskeyCapability.cs:18-20`), instead of the circuit's default interop timeout.
  Every interop failure (prerender, a torn-down circuit, a browser that throws, a timeout) folds into
  the same null or false answer a cancelled prompt gives (`BrowserPasskeyCapability.cs:113-118`).
  `[Rubric §18, UI Architecture]` assesses JS interop discipline; the module is imported lazily and once.
- **Walkthrough**
  - `ModulePath` is `./_content/MMCA.Common.UI/passkeys.js` (`BrowserPasskeyCapability.cs:16`); the
    constructor wraps it in a `LazyJsModule` over the host's `IJSRuntime` (`BrowserPasskeyCapability.cs:27`).
  - `IsAvailable => true` (`BrowserPasskeyCapability.cs:34`): always true on a browser head; whether
    this browser supports WebAuthn is checked by the module at ceremony time, which then answers null
    (`BrowserPasskeyCapability.cs:30-33`).
  - `CreateAsync` / `GetAsync` (`BrowserPasskeyCapability.cs:37-42`) both go through
    `InvokeCeremonyAsync` (`BrowserPasskeyCapability.cs:104-119`), which links the caller's token to a
    `CancelAfter(CeremonyTimeout)` source and returns null on an interop failure unless the CALLER
    cancelled, in which case the cancellation propagates (`BrowserPasskeyCapability.cs:113`).
  - `IsAutofillAvailableAsync` (`BrowserPasskeyCapability.cs:45-57`) invokes `isAutofillAvailable`,
    false on failure.
  - `StartAutofillAsync` (`BrowserPasskeyCapability.cs:60-75`) disposes any previous callback, creates a
    `DotNetObjectReference<AutofillCallback>` and passes it with the options to `startAutofill`.
  - `CancelAutofillAsync` (`BrowserPasskeyCapability.cs:78-94`) is a no-op until the module was
    imported, then calls `cancelAutofill` and swallows interop failures.
  - `DisposeAsync` (`BrowserPasskeyCapability.cs:97-102`) disposes the callback and the module.
  - Every catch filter (`BrowserPasskeyCapability.cs:52,71,90,113`) calls the shared
    `JsInteropFailure.IsUnavailable` (`MMCA.Common.UI/Common/JsInteropFailure.cs:27-31`), the one
    definition of an interop failure used by every best-effort interop call in the framework:
    `InvalidOperationException`, `JSDisconnectedException`, `JSException` or
    `OperationCanceledException` (which covers the `TaskCanceledException` of an interop timeout).
  - The JS exports it calls are `create`, `get`, `isAutofillAvailable`, `startAutofill` and
    `cancelAutofill` (`MMCA.Common.UI/wwwroot/passkeys.js:97,104,120,139,149`).
- **Why it's built this way**: [ADR-139](https://ivanball.github.io/docs/adr/139-passkeys-webauthn-opt-in-sign-in.html) passkey sign-in on browser heads,
  selected per head under [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Collapsing failures to null keeps callers
  from branching on interop exception types.
- **Where it's used**: registered scoped as `IPasskeyCapability` by `AddBrowserDeviceCapabilities()`
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:126`); covered by
  `BrowserPasskeyCapabilityTests`
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Auth/BrowserPasskeyCapabilityTests.cs`).

### IExternalAuthBroker
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common.UI/Services/Capabilities/Auth/IExternalAuthBroker.cs:10` · Level 1 · interface

- **What it is**: runs an external OAuth sign-in (Google/GitHub) through the platform's system-browser
  authenticator instead of a web redirect, because the identity providers reject embedded WebViews.
- **Depends on**: [`ExternalSignInResult`](#externalsigninresult); otherwise BCL only.
- **Concept, native OAuth callback capture.** `[Rubric §11, Security]` and `[Rubric §26, Front-End
  Security]`. The default broker is unavailable, which preserves the existing anchor-href redirect flow
  on web heads; the MAUI implementation drives `WebAuthenticator` against the API's OAuth endpoints and
  stores the resulting token pair (`IExternalAuthBroker.cs:4-8`). This is the client half of the native
  deep-link OAuth callback design ([ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)), where the server redirects a single-use completion code
  to an allow-listed custom scheme so `WebAuthenticator` can capture it (never tokens over the wire).
- **Walkthrough**
  - `IsAvailable` (`IExternalAuthBroker.cs:13`): whether a native brokered sign-in exists on this host
    (false on web heads).
  - `SignInAsync(string provider, CancellationToken = default)` (`IExternalAuthBroker.cs:21`): runs the
    full brokered flow for a provider (`google`, `github`): system-browser challenge, callback capture,
    code exchange, token storage. It returns an [`ExternalSignInResult`](#externalsigninresult): whether
    the user ended up authenticated and, when the server refused the sign-in, its error code
    (`IExternalAuthBroker.cs:15-20`).
- **Why it's built this way**: an unavailable default means a component can attempt native brokering
  and cleanly fall back to the web anchor flow when `IsAvailable` is false, so one login page serves
  every head ([ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)). Returning the server's error code lets the native path show the same
  refusal text as the web flow (`MMCA.Common.UI/Pages/Auth/Login.razor:335-342`).
- **Where it's used**: implemented by [`MauiExternalAuthBroker`](#mauiexternalauthbroker) (native,
  `MMCA.Common.UI.Maui/DependencyInjection.cs:104`) and the fallback
  [`UnavailableExternalAuthBroker`](#unavailableexternalauthbroker), which is the TryAdd default
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:57`); consumed by the login page's
  external-provider buttons (`MMCA.Common.UI/Pages/Auth/Login.razor:339`).

### NullBiometricAuthenticator
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Auth/NullBiometricAuthenticator.cs:4` · Level 1 · class (sealed)

- **What it is**: the default [`IBiometricAuthenticator`](#ibiometricauthenticator): biometrics unavailable, so hosts hide the app-lock toggle (`NullBiometricAuthenticator.cs:3`).
- **Depends on**: [`IBiometricAuthenticator`](#ibiometricauthenticator); BCL `Task`.
- **Concept**: *fail closed*. Most defaults in this unit degrade toward "nothing happens", which is safe because nothing was being protected. This one degrades toward "authentication did not succeed", which is the only safe direction for a security gate: `AuthenticateAsync` returns `false`, never `true`, so a caller that skips the availability probe and treats the result as a grant still cannot unlock anything.
  - `[Rubric §11, Security]` assesses whether security decisions default to denial. Both members return `false`, so an absent capability can never be mistaken for a passed check.
  - `[Rubric §1, SOLID]` assesses substitutability. The distinction matters here: a Null Object must preserve the *semantics* of the contract, and for an authenticator that means denial, not a convenient success.
- **Walkthrough**
  - `IsAvailableAsync(CancellationToken)` (`NullBiometricAuthenticator.cs:7-8`): `Task.FromResult(false)`; the UI hides the app-lock setting.
  - `AuthenticateAsync(string reason, CancellationToken)` (`NullBiometricAuthenticator.cs:11-12`): `Task.FromResult(false)`, ignoring the reason string that a real prompt would display.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). App lock is a native-only affordance, and web heads already sit behind the normal auth pipeline, so the framework does not simulate a biometric prompt in a browser.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`DependencyInjection.cs:55`); [`MauiBiometricAuthenticator`](#mauibiometricauthenticator) is the only override (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:79`). Both members are asserted false in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) (`CapabilityFallbackTests.cs:152-153`).

### NullAccessibilityAnnouncer
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Accessibility` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Accessibility/NullAccessibilityAnnouncer.cs:4` · Level 1 · class (sealed)

- **What it is**: the default [`IAccessibilityAnnouncer`](#iaccessibilityannouncer): screen-reader announcements are accepted and dropped (`NullAccessibilityAnnouncer.cs:3`).
- **Depends on**: [`IAccessibilityAnnouncer`](#iaccessibilityannouncer); BCL `Task`.
- **Concept**: the same neutral-default shape taught under [`AlwaysOnlineConnectivityStatusService`](#alwaysonlineconnectivitystatusservice), in its smallest possible form. Note there is no `IsSupported` probe on this contract, so a component cannot branch on availability and does not need to: announcing is fire-and-forget by design.
  - `[Rubric §21, Accessibility]` assesses whether non-visual users receive the information sighted users get. This default is the *absence* of that channel, which is why both real heads implement it: [`BrowserAccessibilityAnnouncer`](#browseraccessibilityannouncer) writes into an `aria-live` region and [`MauiAccessibilityAnnouncer`](#mauiaccessibilityannouncer) pushes to the OS screen reader. A head that keeps this default silently loses live-region announcements.
- **Walkthrough**: one member. `AnnounceAsync(string message, CancellationToken)` (`NullAccessibilityAnnouncer.cs:7`) ignores both arguments and returns `Task.CompletedTask`.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Call sites stay unconditional: a component announces a change without first checking whether an assistive channel exists, and the container decides whether that announcement goes anywhere.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`DependencyInjection.cs:51`); overridden on web heads (`DependencyInjection.cs:118`) and on native heads (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:74`), so in practice only a head that calls neither override keeps it. Asserted non-throwing in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) (`CapabilityFallbackTests.cs:164`).

### UnavailablePasskeyCapability
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common.UI/Services/Capabilities/Auth/UnavailablePasskeyCapability.cs:10` · Level 1 · class (sealed)

- **What it is**: the default [`IPasskeyCapability`](#ipasskeycapability): no WebAuthn on this head. Every
  non-browser head keeps it (the MAUI head included, which has no native passkey support yet), so the
  shared sign-in page and passkeys panel hide their passkey affordances there
  (`UnavailablePasskeyCapability.cs:5-9`).
- **Depends on**: implements [`IPasskeyCapability`](#ipasskeycapability); BCL `Task` and `JsonElement`.
- **Concept**: the same Null Object default as
  [`UnavailableExternalAuthBroker`](#unavailableexternalauthbroker), and named the same way because the
  contract probes `IsAvailable`. `[Rubric §11, Security]` assesses whether an absent capability fails
  closed: every ceremony answers "no credential", never a fabricated one.
- **Walkthrough**: `IsAvailable => false` (`UnavailablePasskeyCapability.cs:13`); `CreateAsync` and
  `GetAsync` return a completed null (`UnavailablePasskeyCapability.cs:16-21`);
  `IsAutofillAvailableAsync` and `StartAutofillAsync` return false
  (`UnavailablePasskeyCapability.cs:24-28`); `CancelAutofillAsync` returns `Task.CompletedTask`
  (`UnavailablePasskeyCapability.cs:31`).
- **Why it's built this way**: [ADR-139](https://ivanball.github.io/docs/adr/139-passkeys-webauthn-opt-in-sign-in.html). Passkeys are opt-in and browser-only today, so
  the zero-configuration answer is "not on this head", and a head gains passkeys by registering the
  browser adapter.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()`
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:59-61`); replaced on browser heads by
  [`BrowserPasskeyCapability`](#browserpasskeycapability) (`DependencyInjection.cs:126`). With it resolved,
  the Login page does not offer passkeys (`MMCA.Common.UI/Pages/Auth/Login.razor.cs:200-203`). Used as
  the head stand-in by `PasskeysPanelTests`, `LoginPasskeyTests` and the ADC `ProfilePasskeysTests`.

### BrowserAccessibilityAnnouncer
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Accessibility` · `MMCA.Common.UI/Services/Capabilities/Accessibility/BrowserAccessibilityAnnouncer.cs:8` · Level 2 · class (sealed)

- **What it is**: the web adapter for [`IAccessibilityAnnouncer`](#iaccessibilityannouncer). Where the native head calls the OS screen-reader API directly, the browser has no such API, so this writes the message into a visually hidden `aria-live="polite"` region that every screen reader already monitors.
- **Depends on**: [`IAccessibilityAnnouncer`](#iaccessibilityannouncer) and [`CapabilitiesJsModule`](#capabilitiesjsmodule) (constructor-injected, `MMCA.Common.UI/Services/Capabilities/Accessibility/BrowserAccessibilityAnnouncer.cs:10`, `:13`); the `announce` export of `capabilities-interop.js` (`MMCA.Common.UI/wwwroot/capabilities-interop.js:73`).
- **Concept introduced**: the **live region** as the web's equivalent of a screen-reader announce call. The JS side (`MMCA.Common.UI/wwwroot/capabilities-interop.js:52-71`) creates one `div` on first use with `aria-live="polite"` and `role="status"` (`:57-58`), styled inline (absolute, 1px, `clip-path: inset(50%)`, `:59-67`) so it is invisible but not hidden from assistive tech, and appended to `document.body` (`:68`). `announce` clears the region's text before setting it after a 50 ms timeout (`:77-80`) so that repeating the same message is re-announced rather than ignored as an unchanged node. `[Rubric §21, Accessibility]` assesses whether non-visual users receive information a sighted user gets from a purely visual change; this is the single mechanism the whole web head uses for that. `[Rubric §18, UI Architecture]` applies because the live region is created by the capability layer rather than by each page's markup, so no component has to remember to render one.
- **Walkthrough**: the constructor captures the shared module into `_module` (`MMCA.Common.UI/Services/Capabilities/Accessibility/BrowserAccessibilityAnnouncer.cs:10`, `:13`). `AnnounceAsync(string message, CancellationToken = default)` (`:16-19`) is one awaited `InvokeOrDefaultAsync<bool?>("announce", [message], cancellationToken)` whose result is discarded: the contract returns `Task`, and there is no useful caller response to "the announcement did not land".
- **Why it's built this way**: routing through [`CapabilitiesJsModule`](#capabilitiesjsmodule) means an announcement fired during prerender (before any DOM exists) is a silent no-op instead of an exception, which matters because announcements are typically triggered from lifecycle methods that also run server-side. Creating the region lazily in JS keeps the RCL free of any required markup or stylesheet (`MMCA.Common.UI/wwwroot/capabilities-interop.js:47-48`).
- **Where it's used**: registered scoped as `IAccessibilityAnnouncer` by `AddBrowserDeviceCapabilities()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:118`); siblings are [`MauiAccessibilityAnnouncer`](#mauiaccessibilityannouncer) and [`NullAccessibilityAnnouncer`](#nullaccessibilityannouncer). Consumed by components announcing live updates.

### UnavailableExternalAuthBroker

> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common.UI/Services/Capabilities/Auth/UnavailableExternalAuthBroker.cs:7` · Level 2 · class (sealed)

- **What it is** - the default [`IExternalAuthBroker`](#iexternalauthbroker): there is no native sign-in broker on this head. It reports itself unavailable and refuses to run a brokered flow, which keeps the shared Login page on its ordinary anchor-href OAuth redirect (`UnavailableExternalAuthBroker.cs:3-6`).
- **Depends on** - implements [`IExternalAuthBroker`](#iexternalauthbroker); returns [`ExternalSignInResult`](#externalsigninresult); BCL `Task` otherwise. No `NavigationManager`, no configuration, no HTTP, no state.
- **Concept introduced - the fallback that is the *correct* behavior, not a degraded one.** The other defaults in this unit stand in for a capability that simply is not there (no geocoder, no camera). This one is different, and the class doc is explicit about it (`UnavailableExternalAuthBroker.cs:4-5`): for a web head, "no native broker" is not a shortfall, it is the right answer, because the browser already has a perfectly good OAuth flow, the redirect. Identity providers reject embedded WebViews, which is the whole reason a *native* broker exists at all (`MMCA.Common.UI/Services/Capabilities/Auth/IExternalAuthBroker.cs:4-8`); a browser has no WebView problem to solve. So `IsAvailable == false` here means "use the flow you already have," and the login page's provider buttons take the anchor path unchanged.
  - Note the naming signal too. It is `Unavailable...`, not `Null...`, matching this contract's `IsAvailable` probe (`IExternalAuthBroker.cs:12-13`) rather than the `IsSupported` probe most other contracts use; [`UnavailablePasskeyCapability`](#unavailablepasskeycapability) follows the same convention for the same reason.
  - [Rubric §11 - Security] §11 assesses authentication design. Making the *absence* of native brokering the default means no build accidentally routes an OAuth flow through an unconfigured broker; a head opts in to brokering by registering a real one.
  - [Rubric §26 - Front-End Security] §26 assesses browser-side security posture. The default keeps every web head on the provider-sanctioned redirect flow rather than any in-app substitute.
  - [Rubric §2 - Design Patterns] §2 assesses pattern fit; structurally this is the same Null Object shape taught at [`NullGeocodingService`](#nullgeocodingservice), here applied to a two-member contract.
- **Walkthrough** - `sealed class` implementing the interface (`UnavailableExternalAuthBroker.cs:7`). `IsAvailable => false` (`UnavailableExternalAuthBroker.cs:10`) is the probe the login page reads to decide whether to draw a brokered button at all. `SignInAsync(string provider, CancellationToken cancellationToken = default)` (`UnavailableExternalAuthBroker.cs:13-14`) ignores both arguments and returns `Task.FromResult(ExternalSignInResult.Failed())`, an already-completed task, so a caller that skips the probe and calls anyway gets a clean "not authenticated" answer with no server error code instead of an exception (`MMCA.Common.UI/Services/Capabilities/Auth/IExternalAuthBroker.cs:15-21`).
- **Why it's built this way** - [ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html) (mobile deep links and native OAuth callback) governs the native path, and [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) governs the per-head selection. One Login page has to serve three heads; giving it a resolved broker with an availability probe means it never needs to know which head it is on, and this default makes the web behavior the zero-configuration one.
- **Where it's used** - `TryAdd`-registered as a singleton by `AddDeviceCapabilityDefaults` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:57`), and resolved by the shared Login page, which injects the broker (`MMCA.Common.UI/Pages/Auth/Login.razor:22`), gates each brokered provider button (Apple, Google, GitHub) on `ExternalAuthBroker.IsAvailable` (`Login.razor:194,216,238`), routes a provider click to the broker or the redirect on the same probe (`MMCA.Common.UI/Pages/Auth/Login.razor.cs:265`), and calls `SignInAsync(provider)` from `SignInWithBrokerAsync` (`Login.razor:331,339`). With this default resolved, the brokered buttons stay hidden and the anchor-href path is the only one rendered. The MAUI head overrides it with [`MauiExternalAuthBroker`](#mauiexternalauthbroker), registered `AddScoped` (`MMCA.Common.UI.Maui/DependencyInjection.cs:104`); web and Server heads keep this default, since `AddBrowserDeviceCapabilities` contains no broker override (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:110-129`). The framework's own bUnit base registers this exact pair by hand so shared-page tests exercise the production web default (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/BunitTestBase.cs:37`), and `CapabilityFallbackTests` covers it.

### AppResumedEventArgs
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStatus/AppResumedEventArgs.cs:8` · Level 0 · class (sealed)

- **What it is**: the event args for [`IAppLifecycleNotifier`](#iapplifecyclenotifier)'s `Resumed` event,
  carrying how long the app was in the background before it came back to the foreground
  (`AppResumedEventArgs.cs:8-12`).
- **Depends on**: BCL only (`System.EventArgs`, `System.TimeSpan`).
- **Concept, a primary-constructor event-args type.** The whole class is a primary constructor and one
  readonly property; there is no logic here, only a data carrier for the resume signal.
- **Walkthrough**
  - `BackgroundDuration` (`AppResumedEventArgs.cs:11`): set once from the constructor argument and never
    mutated.
- **Why it's built this way**: a primary constructor keeps a pure data-carrier args type to a single
  line, matching the shape .NET event args normally take.
- **Where it's used**: raised by [`AppLifecycleNotifier`](#applifecyclenotifier)`.NotifyResumed()`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStatus/AppLifecycleNotifier.cs:41`);
  read by `BiometricGate`'s `OnResumed` handler, which re-locks the app when the background gap meets or
  exceeds its re-lock threshold
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Capabilities/BiometricGate.razor.cs:125-131`).

### IBatteryStatusService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common.UI/Services/Capabilities/DeviceStatus/IBatteryStatusService.cs:8` · Level 0 · interface

- **What it is**: exposes the platform energy-saver state (plus a change event) so live features can
  throttle themselves on a draining battery.
- **Depends on**: BCL only (`System.EventHandler`).
- **Concept, the property plus change-event capability shape.** This is the first of several
  read-a-state, react-to-changes contracts (compare [`IConnectivityStatusService`](#iconnectivitystatusservice)):
  a bool property plus an `EventHandler` that fires after it changes, with handlers re-reading the
  property. `[Rubric §12, Performance & Scalability]` and `[Rubric §23, Front-End Performance]` assess
  whether the client adapts work to device constraints; here a component can drop a SignalR channel
  auto-join when the OS reports low-power mode (`IBatteryStatusService.cs:4-5`). Web and null fallbacks
  always report `false` and never raise the event (`IBatteryStatusService.cs:5-6`), so a non-native head
  simply behaves as "never energy-saving".
- **Walkthrough**
  - `EnergySaverChanged` (`IBatteryStatusService.cs:11`): raised after `IsEnergySaverOn` changes;
    handlers read the new value from the property rather than from event args
    (`IBatteryStatusService.cs:10`).
  - `IsEnergySaverOn` (`IBatteryStatusService.cs:14`): whether OS energy saver or low-power mode is
    active right now.
- **Why it's built this way**: the property-plus-event shape lets a component both read the current
  state on render and subscribe for later transitions without polling; the always-false fallback keeps
  the throttling logic branch-free on non-native heads.
- **Where it's used**: implemented by [`MauiBatteryStatusService`](#mauibatterystatusservice) and the
  fallback [`NullBatteryStatusService`](#nullbatterystatusservice), which is the TryAdd default
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:54`); consumed by live and real-time
  components deciding whether to auto-join channels.

### IConnectivityStatusService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common.UI/Services/Capabilities/DeviceStatus/IConnectivityStatusService.cs:10` · Level 0 · interface

- **What it is**: reports whether the device currently has network access (with a change event and an
  explicit initialize step), so shared components can show an offline banner and skip doomed API calls.
- **Depends on**: BCL only (`System.EventHandler`, `System.Threading.Tasks.ValueTask`).
- **Concept, offline-awareness at the UI edge.** `[Rubric §29, Resilience & Business Continuity]`
  assesses graceful degradation; this contract lets the UI stay usable offline rather than hang on dead
  requests. The doc comment records the three host behaviors (`IConnectivityStatusService.cs:4-8`): MAUI
  wraps `Connectivity.Current`, WebAssembly watches `navigator.onLine`, and Blazor Server is always
  online (a dead circuit takes the whole UI down and the reconnect overlay already covers it). It
  extends the property-plus-event shape of [`IBatteryStatusService`](#ibatterystatusservice) with an
  `InitializeAsync` because the browser adapter needs explicit JS listener setup.
- **Walkthrough**
  - `ConnectivityChanged` (`IConnectivityStatusService.cs:13`): raised after `IsOnline` changes; handlers
    read the new value from the property (`IConnectivityStatusService.cs:12`).
  - `IsOnline` (`IConnectivityStatusService.cs:16`): defaults to `true` until known
    (`IConnectivityStatusService.cs:15`), so the UI starts optimistic rather than flashing an offline
    banner on first render.
  - `InitializeAsync(CancellationToken = default)` (`IConnectivityStatusService.cs:22`): starts change
    monitoring where that needs explicit setup (browser JS listeners); called from `OnAfterRenderAsync`,
    a no-op and safe to call repeatedly on every implementation (`IConnectivityStatusService.cs:19-20`).
- **Why it's built this way**: `ValueTask InitializeAsync` keeps the always-ready implementations
  allocation-free while giving the browser adapter a place to attach listeners after the first render
  (JS interop is unavailable during prerender).
- **Where it's used**: implemented by [`MauiConnectivityStatusService`](#mauiconnectivitystatusservice),
  [`BrowserConnectivityStatusService`](#browserconnectivitystatusservice) (the scoped browser override,
  `MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:119`), and the framework default
  [`AlwaysOnlineConnectivityStatusService`](#alwaysonlineconnectivitystatusservice)
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:42`); consumed by the offline banner and
  request-skipping guards, and faked in component tests by
  [`FakeConnectivityService`](group-29-testing-infrastructure.md#per-project-test-rollup).

### IHapticFeedbackService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common.UI/Services/Capabilities/DeviceStatus/IHapticFeedbackService.cs:8` · Level 0 · interface

- **What it is**: fires tactile feedback on interactions (bookmark toggles, poll votes). Native-only:
  the web fallback is a hidden no-op.
- **Depends on**: BCL only (`System.TimeSpan`).
- **Concept, decoration-not-behavior capability.** `[Rubric §18, UI Architecture]`. The methods are
  fire-and-forget `void` (not `Task`) and failures are swallowed because "haptics are decoration, never
  behavior" (`IHapticFeedbackService.cs:6`), so a missing or throwing vibrator can never affect what
  the app does. `IsSupported` is `false` on the web fallback (`IHapticFeedbackService.cs:4-5`).
- **Walkthrough**
  - `IsSupported` (`IHapticFeedbackService.cs:11`): whether the platform can produce haptics.
  - `Click()` (`IHapticFeedbackService.cs:14`): short feedback for taps and toggles.
  - `LongPress()` (`IHapticFeedbackService.cs:17`): stronger feedback for long-press interactions.
  - `Vibrate(TimeSpan duration)` (`IHapticFeedbackService.cs:20`): raw vibration for attention-level
    cues (for example a notification arriving while the app is foregrounded).
- **Why it's built this way**: synchronous `void` matches the fire-and-forget nature of a UI micro-cue
  (no caller waits on a buzz), and the swallow-failures rule keeps a decorative effect out of the
  correctness path.
- **Where it's used**: implemented by [`MauiHapticFeedbackService`](#mauihapticfeedbackservice) and the
  no-op [`NullHapticFeedbackService`](#nullhapticfeedbackservice), the TryAdd default
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:45`); consumed by interactive
  components.

### AlwaysOnlineConnectivityStatusService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStatus/AlwaysOnlineConnectivityStatusService.cs:7` · Level 1 · class (sealed)

- **What it is**: the default [`IConnectivityStatusService`](#iconnectivitystatusservice) for any head with no better answer: it reports the device permanently online and never raises a change event. The class summary states the reasoning directly, that this is the *correct* behavior for Blazor Server, where a lost connection tears down the circuit itself (`AlwaysOnlineConnectivityStatusService.cs:3-6`).
- **Depends on**: [`IConnectivityStatusService`](#iconnectivitystatusservice) only. Externals: BCL `EventHandler` and `ValueTask`.
- **Concept introduced, the neutral capability default.** This is the first of the sixteen fallback implementations in this unit, so the shared shape is worth teaching once. Every device capability in this group is a narrow interface that shared Blazor components inject directly, and a component cannot ask "am I on MAUI or in a browser" without becoming host-aware. So the framework guarantees that *every* contract always resolves: `AddDeviceCapabilityDefaults()` `TryAdd`-registers one of these fallbacks for each interface (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:39`, block `:39-100`), and a head that can do better calls a plain `Add` afterwards, so last-registration-wins swaps in the real implementation with no component change (`DependencyInjection.cs:17-22`). Note the vocabulary distinction this class draws: most siblings are Null Objects (they report the capability absent), but this one is a *neutral* default that asserts a genuinely true value on its target host, which is why it is named `AlwaysOnline...` rather than `Null...`.
  - Also worth reading closely: the `ConnectivityChanged` event is declared with explicit empty `add`/`remove` accessors (`AlwaysOnlineConnectivityStatusService.cs:10-21`) rather than as a field-like event. Subscribing therefore compiles and costs nothing, but the instance never stores a delegate, so this process-lifetime singleton can never root a subscriber component. A field-like event would have kept every disposed component alive until it unsubscribed.
  - `[Rubric §2, Design Patterns]` assesses whether classic patterns are used where they earn their keep. Null Object plus Adapter is the pairing that runs through this whole capability family: one inert default, one platform adapter per head.
  - `[Rubric §1, SOLID]` assesses SOLID adherence. Liskov substitutability is the entire mechanism here, since a component holds only the interface and cannot tell which implementation it received.
  - `[Rubric §22, Responsive / Cross-Browser]` assesses graceful behavior across heads and browsers. One shared component tree runs unchanged on Blazor Server, WebAssembly and MAUI precisely because the container, not the component, answers the "what can this device do" question.
- **Walkthrough**
  - `ConnectivityChanged` (`AlwaysOnlineConnectivityStatusService.cs:10-21`): accessor-only event, both bodies documented no-ops ("Never raised: connectivity is constant on this host").
  - `IsOnline` (`AlwaysOnlineConnectivityStatusService.cs:24`): a constant `true`.
  - `InitializeAsync(CancellationToken)` (`AlwaysOnlineConnectivityStatusService.cs:27`): returns `ValueTask.CompletedTask`. The contract asks callers to invoke this from `OnAfterRenderAsync` and promises it is a safe repeat call on every implementation (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStatus/IConnectivityStatusService.cs:18-22`); here there is nothing to start.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). On Blazor Server the render tree lives on the server, so "the device went offline" is not a state the UI can render: the circuit drops and the framework reconnect overlay takes over. Reporting a fabricated offline state would double up on that overlay, so the honest answer for this host is a constant `true`.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`DependencyInjection.cs:42`); overridden by [`BrowserConnectivityStatusService`](#browserconnectivitystatusservice) in `AddBrowserDeviceCapabilities()` (`DependencyInjection.cs:119`) and by [`MauiConnectivityStatusService`](#mauiconnectivitystatusservice) on native heads (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:64`). The visible consumer is the shared `OfflineBanner` component, which renders nothing while `IsOnline` is true (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Capabilities/OfflineBanner.razor:12-17`, `:27-28`). MMCA.Common's bUnit base registers it explicitly so component tests get a deterministic online state (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/BunitTestBase.cs:38`), ADC's Conference bUnit base gets it through `AddDeviceCapabilityDefaults()` instead of a hand-mirrored list (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/BunitTestBase.cs:31`), and [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) asserts `IsOnline` stays true across `InitializeAsync` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/CapabilityFallbackTests.cs:69-77`).

### IAppLifecycleNotifier
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStatus/IAppLifecycleNotifier.cs:13` · Level 1 · interface

- **What it is**: the contract the native host calls to record when the app leaves and returns to the
  foreground, and the event shared components subscribe to for the return
  (`IAppLifecycleNotifier.cs:13-26`).
- **Depends on**: [`AppResumedEventArgs`](#appresumedeventargs) (`IAppLifecycleNotifier.cs:17`); BCL
  `EventHandler<T>`.
- **Concept, a two-call background/foreground protocol.** Unlike the property-plus-event contracts
  elsewhere in this group ([`IBatteryStatusService`](#ibatterystatusservice),
  [`IConnectivityStatusService`](#iconnectivitystatusservice)), this contract has no state to read: it is
  purely a pair of notification methods plus the event the second one raises. The host owns calling both
  methods; nothing in the interface can be polled.
- **Walkthrough**
  - `Resumed` (`IAppLifecycleNotifier.cs:16`): raised when the app returns to the foreground, carrying an
    [`AppResumedEventArgs`](#appresumedeventargs).
  - `NotifyEnteredBackground()` (`IAppLifecycleNotifier.cs:19`): called by the native host when the app
    leaves the foreground; records the timestamp.
  - `NotifyResumed()` (`IAppLifecycleNotifier.cs:25`): called by the native host on return to the
    foreground; computes the elapsed background time and raises `Resumed`.
- **Why it's built this way**: splitting "entered background" and "resumed" into two host-driven calls
  (rather than a single toggle) lets the implementation compute an accurate elapsed duration instead of
  the host having to track and pass a timestamp itself.
- **Where it's used**: implemented by [`AppLifecycleNotifier`](#applifecyclenotifier), registered as a
  singleton in `AddDeviceCapabilities()`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); driven
  by `WindowLifecycleExtensions`, which wires the MAUI `Window.Resumed`/`Deactivated` events to
  `NotifyResumed()`/`NotifyEnteredBackground()`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/WindowLifecycleExtensions.cs`), and set up from
  ADC's `App.xaml.cs` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/App.xaml.cs`); consumed by `BiometricGate`
  to re-lock after a long enough absence.
- **ADRs**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html).

### NullBatteryStatusService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStatus/NullBatteryStatusService.cs:4` · Level 1 · class (sealed)

- **What it is**: the default [`IBatteryStatusService`](#ibatterystatusservice): energy saver is never reported active (`NullBatteryStatusService.cs:3`).
- **Depends on**: [`IBatteryStatusService`](#ibatterystatusservice); BCL `EventHandler`.
- **Concept**: the property-plus-change-event capability shape, reduced to its inert form. It uses the same accessor-only event trick introduced under [`AlwaysOnlineConnectivityStatusService`](#alwaysonlineconnectivitystatusservice): subscription compiles, no delegate is retained, nothing is ever raised, and therefore this singleton cannot leak subscribers.
  - `[Rubric §12, Performance & Scalability]` assesses whether work adapts to constraints. Answering `false` means "do not throttle", which is the right default on a desktop browser or a server-rendered circuit where there is no battery to conserve.
- **Walkthrough**
  - `EnergySaverChanged` (`NullBatteryStatusService.cs:7-18`): explicit empty `add`/`remove`, documented as never raised because there is no battery state on this host.
  - `IsEnergySaverOn` (`NullBatteryStatusService.cs:21`): constant `false`.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). A live feature asks this before deciding to poll or auto-join a real-time channel; on a host with no power constraint the honest answer is "not conserving", so the feature runs at full fidelity.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`DependencyInjection.cs:54`); [`MauiBatteryStatusService`](#mauibatterystatusservice) is the native override (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:65`), and `AddBrowserDeviceCapabilities()` registers no battery implementation (`DependencyInjection.cs:110-129`), so web heads keep this default. Covered in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) (`CapabilityFallbackTests.cs:157`).

### NullHapticFeedbackService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStatus/NullHapticFeedbackService.cs:4` · Level 1 · class (sealed)

- **What it is**: the default [`IHapticFeedbackService`](#ihapticfeedbackservice): no haptics hardware, so every call is a no-op (`NullHapticFeedbackService.cs:3`).
- **Depends on**: [`IHapticFeedbackService`](#ihapticfeedbackservice); BCL `TimeSpan`.
- **Concept**: the one *synchronous* capability contract in this unit. Its members return `void`, not `Task`, because a haptic tick is a fire-and-forget hardware pulse that no caller ever waits on. That shape lets a component call `Click()` inline in an event handler without an `await`, and this default makes doing so free everywhere.
  - `[Rubric §18, UI Architecture]` assesses separation of presentation concerns. Feedback intent ("this was a click", "this was a long press") lives in the component; how, or whether, the device expresses it lives behind the interface.
- **Walkthrough**
  - `IsSupported` (`NullHapticFeedbackService.cs:7`): constant `false`, so a settings page can hide a haptics toggle.
  - `Click()` (`NullHapticFeedbackService.cs:10-13`), `LongPress()` (`:16-19`) and `Vibrate(TimeSpan duration)` (`:22-25`): three empty bodies, each carrying the explanatory comment "No haptics on this host" so the emptiness reads as deliberate rather than unfinished.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Haptics are pure enhancement, never the carrier of information, so silently doing nothing is a complete implementation of the contract on a host without a vibrator.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`DependencyInjection.cs:45`); [`MauiHapticFeedbackService`](#mauihapticfeedbackservice) is the native override (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:68`) and `AddBrowserDeviceCapabilities()` registers no haptics implementation (`DependencyInjection.cs:110-129`), so web heads keep this. ADC registers it explicitly in a bUnit test so the live-channel page renders without hardware (`MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Pages/LiveChannelJoinTests.cs:60-61`), and [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) asserts all three calls are silent and non-throwing (`CapabilityFallbackTests.cs:36-49`).

### AppLifecycleNotifier
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStatus/AppLifecycleNotifier.cs:9` · Level 2 · class (sealed)

- **What it is**: the sole implementation of [`IAppLifecycleNotifier`](#iapplifecyclenotifier). It
  tracks the timestamp an app entered the background and computes the elapsed away-time when it resumes,
  raising `Resumed` with that duration (`AppLifecycleNotifier.cs:9-43`).
- **Depends on**: [`IAppLifecycleNotifier`](#iapplifecyclenotifier), [`AppResumedEventArgs`](#appresumedeventargs);
  `System.Threading.TimeProvider` (optional constructor parameter, defaults to `TimeProvider.System`) and
  `System.Threading.Lock`.
- **Concept, `TimeProvider` for testable elapsed-time math.** The constructor accepts an optional
  `TimeProvider` (`AppLifecycleNotifier.cs:9`) instead of calling `DateTimeOffset.UtcNow` directly, so
  tests can inject a fake clock and assert an exact `BackgroundDuration` without a real sleep. A
  `Lock` (`AppLifecycleNotifier.cs:12`) guards the single mutable field, `_backgroundedAt`, because the
  host can call `NotifyEnteredBackground()`/`NotifyResumed()` from platform lifecycle callbacks that are
  not guaranteed to run on one thread.
- **Walkthrough**
  - `NotifyEnteredBackground()` (`AppLifecycleNotifier.cs:20-26`): stamps `_backgroundedAt` with
    `_timeProvider.GetUtcNow()` under the lock.
  - `NotifyResumed()` (`AppLifecycleNotifier.cs:29-42`): computes `away` as now minus `_backgroundedAt`
    if a value was recorded, else `TimeSpan.Zero` (`:35-37`); clears `_backgroundedAt` back to `null`
    (`:38`); then raises `Resumed` outside the lock with a duration clamped to never go negative
    (`:41`).
- **Why it's built this way**: computing the elapsed time inside `NotifyResumed()` (rather than making
  the host pass a duration) keeps the host's job to two parameterless calls; clamping a negative `away`
  to zero guards against a `TimeProvider` that is not monotonic.
- **Where it's used**: registered as the [`IAppLifecycleNotifier`](#iapplifecyclenotifier) singleton in
  `AddDeviceCapabilities()`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`);
  exercised with a fake `TimeProvider` in
  [`BiometricGateTests`](group-29-testing-infrastructure.md#per-project-test-rollup)
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Components/Capabilities/BiometricGateTests.cs`).

### BrowserConnectivityStatusService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common.UI/Services/Capabilities/DeviceStatus/BrowserConnectivityStatusService.cs:11` · Level 2 · class (sealed, `IAsyncDisposable`)

- **What it is**: the web adapter for [`IConnectivityStatusService`](#iconnectivitystatusservice), reporting `navigator.onLine` and raising the contract's change event from the window `online`/`offline` listeners. It is the most involved browser adapter in this group because the browser pushes events back into .NET rather than being polled.
- **Depends on**: [`IConnectivityStatusService`](#iconnectivitystatusservice), [`CapabilitiesJsModule`](#capabilitiesjsmodule) (`MMCA.Common.UI/Services/Capabilities/DeviceStatus/BrowserConnectivityStatusService.cs:13`, `:18`), and `DotNetObjectReference<T>` plus `[JSInvokable]` (`Microsoft.JSInterop`, `:1`); the `watchOnline`/`unwatchOnline` exports (`MMCA.Common.UI/wwwroot/capabilities-interop.js:92`, `:112`).
- **Concept introduced, JS-to-.NET callbacks and their lifetime**. Everything else in this group calls one way, from .NET into the browser. Here the browser must notify .NET when the network state flips, which means handing JS a `DotNetObjectReference` wrapping this instance, exposing a `[JSInvokable]` method for it to call, and disposing that reference when the scope ends or it leaks the object for the life of the circuit. It also introduces the group's **deferred initialization** shape: the adapter cannot subscribe during prerender, so it starts optimistic and subscribes later. `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation under a partial outage; the offline banner and request-skipping guards read from here. `[Rubric §19, State Management]` assesses ownership of client state; `IsOnline` has a private setter and one mutation path, so no consumer can desynchronize it.
- **Walkthrough**
  - Fields (`MMCA.Common.UI/Services/Capabilities/DeviceStatus/BrowserConnectivityStatusService.cs:13-15`): the shared module, a nullable `_selfReference` (the `DotNetObjectReference` handed to JS), and a `_watching` flag.
  - `ConnectivityChanged` (`:21`) and `IsOnline { get; private set; } = true` (`:24`): the contract members. The `true` initializer is the deliberate optimistic default the class doc calls out (`:7-9`): before `InitializeAsync` runs there is no way to ask the browser, and assuming offline would flash a false banner on every first render.
  - `InitializeAsync(CancellationToken = default)` (`:27-47`): returns immediately when already `_watching` (`:29-32`), lazily creates `_selfReference` with `??=` (`:34`), and invokes `watchOnline` passing that reference (`:35-37`). The return value is the tri-state: `null` means JS was unavailable (prerender), so the method returns **without** setting `_watching`, leaving the subscription to be retried on a later call (`:39-43`). Otherwise it latches `_watching = true` and applies the reported state (`:45-46`).
  - `OnBrowserConnectivityChanged(bool isOnline)` (`:50-51`): the `[JSInvokable]` callback target, documented as not for app code (`:49`). On the JS side both the `online` and `offline` window listeners call the same `notify` closure, which reads `navigator.onLine` fresh and swallows a rejected invoke when the component is gone (`MMCA.Common.UI/wwwroot/capabilities-interop.js:95-103`).
  - `DisposeAsync()` (`:54-63`): calls `unwatchOnline` only when it actually subscribed, with `CancellationToken.None` (teardown must not be cancelled, `:58`), then disposes and nulls `_selfReference` (`:61-62`).
  - `UpdateStatus(bool isOnline)` (`:65-74`): the single mutation path. It returns early when the value is unchanged (`:67-70`), so the event fires only on a real transition, then sets `IsOnline` and raises `ConnectivityChanged` (`:72-73`).
- **Why it's built this way**: the class doc instructs callers to invoke `InitializeAsync` from `OnAfterRenderAsync` (`MMCA.Common.UI/Services/Capabilities/DeviceStatus/BrowserConnectivityStatusService.cs:8-9`), which is the first lifecycle point where JS is guaranteed available; the `null`-means-retry path is what makes a call from a too-early lifecycle method harmless rather than permanently broken. `watchOnline` itself calls `unwatchOnline` first (`MMCA.Common.UI/wwwroot/capabilities-interop.js:93`), so a double subscribe cannot stack listeners. The change-only event contract keeps the offline banner from re-rendering on every duplicate browser event.
- **Where it's used**: registered scoped as `IConnectivityStatusService` by `AddBrowserDeviceCapabilities()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:119`); siblings are [`MauiConnectivityStatusService`](#mauiconnectivitystatusservice) and the Server default [`AlwaysOnlineConnectivityStatusService`](#alwaysonlineconnectivitystatusservice).
- **Caveats / not-in-source**: `navigator.onLine` reports link-layer connectivity, not gateway reachability, so a captive-portal network reads as online here. Note also that the JS `catch` arm returns `true` (`MMCA.Common.UI/wwwroot/capabilities-interop.js:105-109`), so a browser that refuses `addEventListener` still latches `_watching` and reports online without ever pushing a change.

### DevicePreferenceKeys
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStorage` · `MMCA.Common.UI/Services/Capabilities/DeviceStorage/DevicePreferenceKeys.cs:7` · Level 0 · class (static)

- **What it is**: a static constants holder for the string keys used with
  [`IDevicePreferences`](#idevicepreferences), so the framework's device-settings surfaces and the
  gates that read them agree on one spelling.
- **Depends on**: nothing first-party at the type level; the doc comment names
  [`IDevicePreferences`](#idevicepreferences) as the store these keys are used against
  (`DevicePreferenceKeys.cs:5`).
- **Concept introduced, per-device (non-roaming) preference keys.** `[Rubric §19, State Management]`
  assesses whether client state has a clear owner and scope; these keys are explicitly *device* state
  (they "describe THIS device and never roam", `DevicePreferenceKeys.cs:5`), distinct from the
  server-side per-user preferences that follow a signed-in account across devices. Centralizing the key
  strings is the small `[Rubric §15, Best Practices & Code Quality]` discipline that keeps a writer and a reader from
  drifting apart on a literal.
- **Walkthrough**: one member today: `AppLockEnabled = "applock.enabled"`
  (`DevicePreferenceKeys.cs:10`), whether the biometric app-lock guards stored-token auto-login. The
  doc comment ties it to the biometric app-lock feature ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) Wave 4, `DevicePreferenceKeys.cs:9`).
- **Why it's built this way**: a `public const string` is compile-time inlined and usable in
  attribute and switch positions; a single owner for the key means the gate that reads it
  ([`IBiometricAuthenticator`](#ibiometricauthenticator) consumers) and the settings UI that writes it
  cannot disagree.
- **Where it's used**: read and written through [`IDevicePreferences`](#idevicepreferences) by the
  app-lock gate and device-settings screens in the head apps ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).

### IDevicePreferences
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStorage` · `MMCA.Common.UI/Services/Capabilities/DeviceStorage/IDevicePreferences.cs:11` · Level 0 · interface

- **What it is**: a small typed key/value store for per-device settings (reminder lead time, haptics
  toggle, app-lock), distinct from the server-side per-user preferences that roam with an account.
- **Depends on**: BCL only; keys come from [`DevicePreferenceKeys`](#devicepreferencekeys).
- **Concept introduced, device-scoped client state.** `[Rubric §19, State Management]` assesses whether
  state has a clear owner and lifetime. Device preferences "describe THIS device and never roam"
  (`IDevicePreferences.cs:5-6`), the counterpart to the server-side
  [`IUserPreferenceWriter`](group-15-common-ui-framework.md#iuserpreferencewriter) (culture, theme). The
  doc comment sets two hard rules: never store secrets here, tokens belong in platform secure storage
  (`IDevicePreferences.cs:7`), and the supported value types are exactly `string`, `bool`, `int`,
  `long`, `double`, `DateTimeOffset` (`IDevicePreferences.cs:8-9`).
  `[Rubric §26, Front-End Security]`: the secrets prohibition keeps sensitive material off unencrypted
  preference storage.
- **Walkthrough**
  - `IsPersistent` (`IDevicePreferences.cs:18`): whether values survive an app restart; the
    in-memory default, [`InMemoryDevicePreferences`](#inmemorydevicepreferences), is not (`false`),
    and hosts hide device-settings UI when it is not persistent (`IDevicePreferences.cs:14-16`).
  - `GetAsync<T>(string key, T fallback, CancellationToken = default)` (`IDevicePreferences.cs:22`):
    reads a value, returning `fallback` when absent or unreadable (`IDevicePreferences.cs:20`).
  - `SetAsync<T>(string key, T value, CancellationToken = default)` (`IDevicePreferences.cs:26`):
    best-effort write, storage failures are swallowed (`IDevicePreferences.cs:24`).
  - `RemoveAsync(string key, CancellationToken = default)` (`IDevicePreferences.cs:29`): removes a
    value; unknown keys are ignored (`IDevicePreferences.cs:28`).
- **Why it's built this way**: the `IsPersistent` flag lets a host decide whether to even show
  device-settings UI (pointless when settings would evaporate on reload), and the swallow-on-failure
  writes keep a cosmetic preference from ever throwing into a render path.
- **Where it's used**: implemented by [`MauiDevicePreferences`](#mauidevicepreferences),
  [`BrowserDevicePreferences`](#browserdevicepreferences)
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:120`), and the
  [`InMemoryDevicePreferences`](#inmemorydevicepreferences) fallback. This is the one capability whose
  default is registered `TryAddScoped` rather than `TryAddSingleton`
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:89`), because the in-memory Blazor
  Server fallback must hold per-circuit (per-user) state and never cross-user state
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:87-88`). Read and written by
  device-settings screens and the app-lock gate, and faked in component tests by
  [`FakeDevicePreferences`](group-29-testing-infrastructure.md#per-project-test-rollup).

### ILocalCacheStore
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStorage` · `MMCA.Common.UI/Services/Capabilities/DeviceStorage/ILocalCacheStore.cs:9` · Level 0 · interface

- **What it is**: a small on-device JSON document cache for offline UI state (an offline schedule
  snapshot), explicitly not a query cache and not for secrets.
- **Depends on**: BCL only (generic serialization happens in the implementations).
- **Concept, last-known-good UI state for offline rendering.** `[Rubric §29, Resilience & Business
  Continuity]` and `[Rubric §19, State Management]`. MAUI persists to the app data directory,
  WebAssembly to `localStorage`, and the Blazor Server fallback is unavailable (SSR always has the live
  API) (`ILocalCacheStore.cs:4-6`). The doc comment draws the boundary sharply: this is
  last-known-good UI state for offline rendering, not a general query cache and not a secret store
  (`ILocalCacheStore.cs:6-7`).
- **Walkthrough**
  - `IsAvailable` (`ILocalCacheStore.cs:12`): whether cached values survive restarts on this host.
  - `SetAsync<T>(string key, T value, CancellationToken = default)` (`ILocalCacheStore.cs:16`):
    serializes and stores a JSON-serializable document, best-effort (`ILocalCacheStore.cs:14-15`).
  - `GetAsync<T>(string key, CancellationToken = default)` (`ILocalCacheStore.cs:20`): reads and
    deserializes, or returns `default` (`ILocalCacheStore.cs:18`).
  - `RemoveAsync(string key, CancellationToken = default)` (`ILocalCacheStore.cs:23`): removes an entry;
    unknown keys are ignored (`ILocalCacheStore.cs:22`).
  - `ClearAsync(CancellationToken = default)` (`ILocalCacheStore.cs:36`): removes every entry the store
    holds; defaults to `Task.CompletedTask` so an existing custom store still compiles, but the doc
    comment marks it SECURITY and requires any store that actually persists something to override it,
    because this is what sign-out calls (`ILocalCacheStore.cs:26-32`). Snapshots are plaintext and keyed
    by surface rather than by user, so leaving them in place on sign-out hands the next account on the
    device the previous account's rows the first time the network is unavailable.
- **Why it's built this way**: a generic serialize/deserialize contract keeps callers from touching
  platform storage APIs, and `IsAvailable` lets a component skip offline-snapshot writes entirely on the
  Server head where they would be pointless. `ClearAsync` ships as a default-interface no-op rather than a
  required override so it could be added without breaking a third-party `ILocalCacheStore` implementation.
- **Where it's used**: implemented by [`MauiLocalCacheStore`](#mauilocalcachestore),
  [`BrowserLocalCacheStore`](#browserlocalcachestore)
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:121`), and the unavailable
  [`NullLocalCacheStore`](#nulllocalcachestore) default
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:62`); consumed by offline-schedule
  components.

### InMemoryDevicePreferences
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStorage` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStorage/InMemoryDevicePreferences.cs:10` · Level 1 · class (sealed)

- **What it is**: the default [`IDevicePreferences`](#idevicepreferences), a working key/value store that keeps its values in a dictionary and loses them when the scope ends. It is honest about that through `IsPersistent`, which hosts consult to hide device-settings UI that would not survive a restart (`InMemoryDevicePreferences.cs:5-9`).
- **Depends on**: [`IDevicePreferences`](#idevicepreferences). Externals: BCL `ConcurrentDictionary<TKey, TValue>` (`InMemoryDevicePreferences.cs:1`), `StringComparer.Ordinal`, `ArgumentException.ThrowIfNullOrWhiteSpace`.
- **Concept introduced, the fallback that carries state, and the one scoped registration.** Every other default in this unit is stateless and registered as a singleton. This one holds a dictionary, and that single difference changes its lifetime: `AddDeviceCapabilityDefaults()` registers it with `TryAddScoped`, with the reason spelled out at the call site, so the Blazor Server fallback holds per-circuit (per-user) state and never cross-user state (`DependencyInjection.cs:87-89`). A singleton here would be a real defect: one user's reminder lead time or haptics toggle would become everyone's. The second idea worth taking away is the difference between a *capability* failure and a *programming* error. This family never throws when the device cannot do something, but a blank preference key is a caller bug, so all three methods guard it with `ArgumentException.ThrowIfNullOrWhiteSpace` and do throw (`InMemoryDevicePreferences.cs:20`, `:30`, `:39`).
  - `[Rubric §19, State Management]` assesses where client state lives and how long it survives. This class makes the volatility explicit through `IsPersistent` instead of pretending durability, so a feature can decide whether to offer a setting at all.
  - `[Rubric §11, Security]` assesses handling of sensitive data. Scoping to the circuit is the isolation boundary, and the contract reinforces the rule that secrets never belong here: tokens go to platform secure storage (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStorage/IDevicePreferences.cs:5-7`).
  - `[Rubric §14, Testability]` assesses how easily behavior can be exercised without infrastructure. Because it is a real, dependency-free implementation rather than a no-op, downstream tests use it directly as a preferences double.
- **Walkthrough**
  - `_values` (`InMemoryDevicePreferences.cs:12`): a `ConcurrentDictionary<string, object?>` built with `StringComparer.Ordinal`. Ordinal comparison means preference keys are exact byte-for-byte matches, never culture-folded.
  - `IsPersistent` (`InMemoryDevicePreferences.cs:15`): constant `false`.
  - `GetAsync<T>(string key, T fallback, CancellationToken)` (`InMemoryDevicePreferences.cs:18`): guards the key (`:20`), then returns the stored value only when the entry exists *and* the boxed value pattern-matches `T` (`stored is T typed`, `:22`); anything else yields `fallback` (`:22-24`). That type test is what implements the contract's "returns fallback when absent or unreadable" rule (`IDevicePreferences.cs:20`).
  - `SetAsync<T>(string key, T value, CancellationToken)` (`InMemoryDevicePreferences.cs:28`): guards the key, assigns through the indexer (an upsert), and returns `Task.CompletedTask` (`:30-33`).
  - `RemoveAsync(string key, CancellationToken)` (`InMemoryDevicePreferences.cs:37`): guards the key and calls `TryRemove` with a discard, so an unknown key is silently ignored as the contract requires (`:39-42`).
  - Every method is synchronous under an async signature: the interface is `Task`-shaped because the persistent implementations do real I/O, and this one satisfies it with already-completed tasks rather than an offloaded call.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Device preferences describe *this device* and deliberately never roam, which is why they are separate from the server-side per-user preferences (`IDevicePreferences.cs:4-6`). A Blazor Server circuit is not a device and has no durable per-device store, so the truthful default is a volatile one plus a flag that lets the UI adapt (`IDevicePreferences.cs:13-18`).
- **Where it's used**: `TryAddScoped` in `AddDeviceCapabilityDefaults()` (`DependencyInjection.cs:89`); overridden by [`BrowserDevicePreferences`](#browserdevicepreferences) (localStorage) in `AddBrowserDeviceCapabilities()` (`DependencyInjection.cs:120`) and by [`MauiDevicePreferences`](#mauidevicepreferences) on native heads (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:77`). ADC's Engagement UI tests instantiate it as the preferences double for [`SessionReminderCoordinator`](group-22-engagement-module.md#sessionremindercoordinator) and [`SessionBookmarkUIService`](group-22-engagement-module.md#sessionbookmarkuiservice) (`MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Services/HappeningNow/SessionReminderCoordinatorTests.cs:27`, `.../SessionBookmarkUIServiceTests.cs:128`), and [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) covers the round trip plus the not-persistent flag (`CapabilityFallbackTests.cs:95-108`).
- **Caveats / not-in-source**: values are stored boxed as `object?`, so a `GetAsync<int>` against a key written as `string` returns the fallback rather than reporting a type mismatch (`InMemoryDevicePreferences.cs:22`). The interface enumerates the supported value types (`IDevicePreferences.cs:8-9`); nothing in this class enforces that list.

### NullLocalCacheStore
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStorage` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStorage/NullLocalCacheStore.cs:4` · Level 1 · class (sealed)

- **What it is**: the default [`ILocalCacheStore`](#ilocalcachestore): nothing is cached and reads return `default` (`NullLocalCacheStore.cs:3`).
- **Depends on**: [`ILocalCacheStore`](#ilocalcachestore); BCL `Task`.
- **Concept**: the *write-succeeds, read-misses* fallback. `SetAsync` completes normally while `GetAsync` still answers `null`, which is deliberately not a contradiction: a cache write is advisory, and every caller must already handle a miss because a real cache can evict at any moment. Treating a completed write as a promise of a later hit would be a bug against any cache implementation, not just this one.
  - `[Rubric §29, Resilience & Business Continuity]` assesses degradation when a dependency is absent. Offline-first features stay compilable and runnable on a host with no local storage; they just never serve a cached document.
  - `[Rubric §12, Performance & Scalability]` assesses avoidable work. `IsAvailable` lets a feature skip building and serializing a cache payload it knows will be discarded.
- **Walkthrough**
  - `IsAvailable` (`NullLocalCacheStore.cs:7`): constant `false`.
  - `SetAsync<T>(string key, T value, CancellationToken)` (`NullLocalCacheStore.cs:10-11`): returns `Task.CompletedTask`, discarding the value.
  - `GetAsync<T>(string key, CancellationToken)` (`NullLocalCacheStore.cs:14-15`): returns `Task.FromResult<T?>(default)`, so reference types read back as `null` and value types as zero.
  - `RemoveAsync(string key, CancellationToken)` (`NullLocalCacheStore.cs:18`): `Task.CompletedTask`.
  - `ClearAsync(CancellationToken)` (`NullLocalCacheStore.cs:21-22`): `Task.CompletedTask`, an explicit override rather than relying on the interface's default no-op.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Offline caching is a per-head capability (browser `localStorage`, native file or preference storage), and a Blazor Server circuit has no client-side store it can reach without JavaScript, so the default is the empty cache.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`DependencyInjection.cs:62`); overridden by [`BrowserLocalCacheStore`](#browserlocalcachestore) (`DependencyInjection.cs:121`) and [`MauiLocalCacheStore`](#mauilocalcachestore) (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:78`). [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) writes then reads back `null` to pin the behavior (`CapabilityFallbackTests.cs:110-118`).

### BrowserDevicePreferences
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStorage` · `MMCA.Common.UI/Services/Capabilities/DeviceStorage/BrowserDevicePreferences.cs:10` · Level 2 · class (sealed)

- **What it is**: the web adapter for [`IDevicePreferences`](#idevicepreferences), a typed key/value store for per-device settings backed by `localStorage` with JSON-encoded values under the `mmca.devicePrefs.` prefix.
- **Depends on**: [`IDevicePreferences`](#idevicepreferences) and [`CapabilitiesJsModule`](#capabilitiesjsmodule) (`MMCA.Common.UI/Services/Capabilities/DeviceStorage/BrowserDevicePreferences.cs:14`, `:17`); BCL `System.Text.Json` (`:1`); the `storageGet`/`storageSet`/`storageRemove` exports (`MMCA.Common.UI/wwwroot/capabilities-interop.js:130`, `:138`, `:147`).
- **Concept introduced, cross-head storage parity by convention.** This adapter and [`MauiDevicePreferences`](#mauidevicepreferences) independently agree on the same key prefix and the same encoding (one JSON document per value), so a setting written by a component behaves identically on either head with no per-type platform code. `[Rubric §19, State Management]` assesses whether state has a clear owner and lifetime; these values describe one device or browser profile and never roam to the server. `[Rubric §26, Front-End Security]` applies by exclusion: `localStorage` is readable by any script on the origin, which is why tokens live in [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice) instead.
- **Walkthrough**
  - `KeyPrefix = "mmca.devicePrefs."` (`MMCA.Common.UI/Services/Capabilities/DeviceStorage/BrowserDevicePreferences.cs:12`) and the injected module (`:14`, `:17`).
  - `IsPersistent => true` (`:20`): values survive a session on the same browser profile.
  - `GetAsync<T>(string key, T fallback, CancellationToken = default)` (`:23-44`): guards the key (`:25`), reads the prefixed raw string (`:27-29`), returns `fallback` when it is `null` (which covers both "absent" and "JS unavailable", `:30-33`), then `JsonSerializer.Deserialize<T>` inside a `try`, returning `fallback` on a null result or a `JsonException` (`:35-43`).
  - `SetAsync<T>(string key, T value, CancellationToken = default)` (`:47-55`): guards the key (`:49`), serializes to JSON (`:51`), and invokes `storageSet` with the prefixed key (`:52-54`); the `bool?` result is discarded.
  - `RemoveAsync(string key, CancellationToken = default)` (`:58-65`): guards (`:60`) and invokes `storageRemove` (`:62-64`).
- **Why it's built this way**: `ArgumentException.ThrowIfNullOrWhiteSpace(key)` is the one place this class does throw, because an empty key is a programming error, not an environment condition. Everything environmental (Safari Private Browsing, an iframe with storage disabled, a corrupt value) degrades to the caller's `fallback`, so a preferences read can never break a render path (`:5-8`). Discarding the write result is consistent: there is no useful UI response to "the browser refused to persist your preference".
- **Where it's used**: registered scoped as `IDevicePreferences` by `AddBrowserDeviceCapabilities()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:120`); siblings are [`MauiDevicePreferences`](#mauidevicepreferences) and the in-memory Server default [`InMemoryDevicePreferences`](#inmemorydevicepreferences), which is `TryAddScoped` precisely so a Blazor Server circuit holds per-user rather than cross-user state (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:87-89`). Keys come from [`DevicePreferenceKeys`](#devicepreferencekeys).

### BrowserLocalCacheStore
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStorage` · `MMCA.Common.UI/Services/Capabilities/DeviceStorage/BrowserLocalCacheStore.cs:10` · Level 2 · class (sealed)

- **What it is**: the web adapter for [`ILocalCacheStore`](#ilocalcachestore), holding last-known-good JSON snapshots in `localStorage` under the `mmca.localCache.` prefix so a page can still render something when the API is unreachable.
- **Depends on**: [`ILocalCacheStore`](#ilocalcachestore) and [`CapabilitiesJsModule`](#capabilitiesjsmodule) (`MMCA.Common.UI/Services/Capabilities/DeviceStorage/BrowserLocalCacheStore.cs:14`, `:17`); BCL `System.Text.Json` (`:1`); the same three `storage*` exports [`BrowserDevicePreferences`](#browserdevicepreferences) uses.
- **Concept introduced**: nothing new mechanically (it is the storage shape [`BrowserDevicePreferences`](#browserdevicepreferences) introduces), but the **separation of the two stores under different prefixes** is the point: preferences are the user's settings and should never be evicted to make room for a stale snapshot, while cache entries are disposable. The class doc records the practical ceiling: browsers cap `localStorage` around 5 MB, so callers keep documents lean (`:7-8`). `[Rubric §29, Resilience & Business Continuity]` assesses whether the client degrades usefully when a dependency is down; this store is what an offline view renders from. `[Rubric §23, Front-End Performance]` applies because a warm snapshot removes a blocking fetch from first paint.
- **Walkthrough**
  - `KeyPrefix = "mmca.localCache."` (`MMCA.Common.UI/Services/Capabilities/DeviceStorage/BrowserLocalCacheStore.cs:12`); `IsAvailable => true` (`:20`), since a browser head always has `localStorage` to attempt (a refusal degrades per call rather than being predicted here).
  - `SetAsync<T>(...)` (`:23-31`): guards the key (`:25`), `JsonSerializer.Serialize` (`:27`), invokes `storageSet` (`:28-30`), discards the result. A failed write only means a colder next visit.
  - `GetAsync<T>(...)` (`:34-54`): guards the key (`:36`), reads the raw string (`:38-40`), returns `default` when it is `null` (`:41-44`), and deserializes inside a `try` that maps `JsonException` to `default` (`:46-53`). The `JsonException` arm is what makes a schema change survivable: a document written by an older version of the app that no longer deserializes is treated as a cache miss, not an error.
  - `RemoveAsync(...)` (`:57-64`): guards (`:59`) and invokes `storageRemove` (`:61-63`).
  - `ClearAsync(CancellationToken = default)` (`:66-69`): invokes `storageClearPrefix` with `KeyPrefix`, removing every `mmca.localCache.*` entry in one call rather than the caller tracking and removing keys one at a time.
- **Why it's built this way**: `default` on every failure means a cache miss and a corrupt entry are the same event to the caller: fetch live. Storing pre-serialized strings from C# (the JS helpers deliberately treat values as opaque raw strings, `MMCA.Common.UI/wwwroot/capabilities-interop.js:127-128`) keeps all typing on the .NET side, so the same `T` round-trips identically on every head. `ClearAsync` is the store's half of sign-out cleanup: a prefix-scoped wipe leaves `mmca.devicePrefs.*` untouched so device preferences survive across accounts on a shared device while cached snapshots do not.
- **Where it's used**: registered scoped as `ILocalCacheStore` by `AddBrowserDeviceCapabilities()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:121`); siblings are [`MauiLocalCacheStore`](#mauilocalcachestore) (file-per-key on disk) and the unavailable [`NullLocalCacheStore`](#nulllocalcachestore).
- **Caveats / not-in-source**: nothing here evicts or expires entries, and `IsAvailable` is a constant rather than a probe, so a quota-exhausted profile still reports available and simply fails each write.

### ISensitiveFileSaver
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Files` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Files/ISensitiveFileSaver.cs:20` · Level 0 · interface

- **What it is**: the capability contract for handing the user a sensitive file the caller already holds in memory, such as the personal-data export, in whatever way the current head can receive one (`ISensitiveFileSaver.cs:3-5`).
- **Depends on**: BCL only. The contract names [`SafeFileName`](#safefilename) as the rule its `fileName` goes through (`ISensitiveFileSaver.cs:26`).
- **Concept introduced, one hand-off contract with three head-specific meanings.** The doc comment spells out each head (`ISensitiveFileSaver.cs:6-18`). A browser head saves through `file-download.js` as a temporary object URL, and the reason this is a capability at all is stated there: an endpoint that needs the caller's bearer token cannot be a plain download link, so the caller fetches the bytes through its authenticated client and passes them in (`ISensitiveFileSaver.cs:7-10`). A MAUI head cannot download through the WebView, so it stages the file in the head's own temp folder and opens the share sheet, purging that folder before each write and at app start, and never deleting the staged copy after the share because Android's share request returns when the intent launches (`ISensitiveFileSaver.cs:11-16`). The default presents nothing (`ISensitiveFileSaver.cs:17`).
  - `[Rubric §30, Compliance/Privacy/Data Governance]` assesses how personal data is handled at rest and in transit. The contract exists for the data-subject export, and it keeps that payload out of a plain link and, on native heads, confined to one purged folder.
  - `[Rubric §26, Front-End Security]` assesses client-side handling of credentials. Fetching through the authenticated client and handing over bytes keeps the bearer token out of any URL.
- **Walkthrough**
  - `SaveAsync(string fileName, string contentType, byte[] content, string shareTitle, CancellationToken = default)` (`ISensitiveFileSaver.cs:41-46`): `fileName` is reduced with `SafeFileName.Reduce`, and a value with nothing usable left throws `ArgumentException`, so a caller holding a server-suggested name reduces it first and supplies its own fallback (`ISensitiveFileSaver.cs:25-28`, `:40`). `contentType` is what the native share sheet uses to pick target apps (`:30`); `shareTitle` is shown on the native share sheet and unused by browser heads (`:32`).
  - Return value: `true` when a save or share surface was presented, `false` when none was (no share sheet accepted the file, the browser circuit is gone, or the head offers no way to save), so the caller can tell the user; a failed staging write or a failed browser save throws (`ISensitiveFileSaver.cs:34-39`).
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). The `bool` separates "this head has nothing to present" (an expected capability gap the UI reports) from a genuine failure (an exception), the same split the rest of this family draws.
- **Where it's used**: defaulted to [`NullSensitiveFileSaver`](#nullsensitivefilesaver) by `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:85`), overridden by [`BrowserSensitiveFileSaver`](#browsersensitivefilesaver) in `AddBrowserDeviceCapabilities()` (`DependencyInjection.cs:123`) and by [`MauiSensitiveFileSaver`](#mauisensitivefilesaver) on native heads (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:59`), which `UseMauiDeviceCapabilities(string sensitiveFileStagingFolderName)` wires together with the app-start staging purge (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/HostingDependencyInjection.cs:30-32`, `:40`).
- **Caveats / not-in-source**: the MAUI hosting doc comment describes it as used by the personal-data download (`HostingDependencyInjection.cs:30-31`), but no component in the Common, ADC or Store source trees injects `ISensitiveFileSaver` at these commits; [`ApiFileDownloadButton`](group-15-common-ui-framework.md#apifiledownloadbutton) invokes `file-download.js`'s `saveFile` itself (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Forms/ApiFileDownloadButton.razor.cs:268`).

### SafeFileName
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Files` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Files/SafeFileName.cs:14` · Level 0 · class (static)

- **What it is**: a one-method helper that reduces a caller- or server-supplied name to a bare file name before anything is written under it, so the value cannot steer a write out of the folder it is meant for (`SafeFileName.cs:3-5`).
- **Depends on**: BCL `Path.GetFileName` and `StringComparison.Ordinal`.
- **Concept introduced, a file name is untrusted input.** The remarks give the mechanism: `Path.Combine` discards the root outright when its second argument is rooted, and `..` segments walk out of it, so a name built from entity data or taken from a response header would otherwise decide where a staging delete and write land on a native head's filesystem (`SafeFileName.cs:8-11`). `Path.GetFileName` strips separators and directory segments; the two relative-directory names it leaves intact are rejected explicitly (`SafeFileName.cs:11-12`).
  - `[Rubric §11, Security]` assesses input validation at trust boundaries. This is path-traversal defense applied at the point a name turns into a path, rather than trusted because it came from the framework's own server.
- **Walkthrough**: `Reduce(string? fileName)` (`SafeFileName.cs:23`) trims and takes `Path.GetFileName` (`:25`), then returns `null` when the result is empty, `.` or `..` (ordinal comparison), else the bare name (`:27-31`). A value that ends in a separator reduces to empty and so also yields `null` (`:17-19`).
- **Why it's built this way**: returning `null` instead of throwing lets each caller pick its own policy: [`BrowserSensitiveFileSaver`](#browsersensitivefilesaver) throws `ArgumentException` (`BrowserSensitiveFileSaver.cs:30-31`), [`ApiFileDownloadButton`](group-15-common-ui-framework.md#apifiledownloadbutton) reduces both its `FileName` and its `StagingFolderName` (`ApiFileDownloadButton.razor.cs:240`, `:242`), and [`SensitiveFileStagingFolder`](#sensitivefilestagingfolder) requires its folder name to come back unchanged (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Files/SensitiveFileStagingFolder.cs:30`) and reduces each file name (`SensitiveFileStagingFolder.cs:57`).
- **Where it's used**: the callers above; pinned by [`SafeFileNameTests`](group-29-testing-infrastructure.md#per-project-test-rollup) (`SafeFileNameTests.cs:17`, `:21`, `:31`).

### BrowserSensitiveFileSaver
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Files` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Files/BrowserSensitiveFileSaver.cs:10` · Level 1 · class (sealed)

- **What it is**: the browser [`ISensitiveFileSaver`](#isensitivefilesaver): it hands the bytes to MMCA.Common.UI's `file-download.js` as a stream, which saves them through a temporary object URL under the given name; nothing is staged on a server or device filesystem (`BrowserSensitiveFileSaver.cs:5-8`).
- **Depends on**: [`ISensitiveFileSaver`](#isensitivefilesaver), [`SafeFileName`](#safefilename). Externals: `Microsoft.JSInterop` (`IJSRuntime`, `IJSObjectReference`, `DotNetStreamReference`, `JSDisconnectedException`, `BrowserSensitiveFileSaver.cs:1`) and the `saveFile` export (`MMCA.Common/Source/Presentation/MMCA.Common.UI/wwwroot/file-download.js:6`), which wraps the bytes in a `Blob` object URL (`file-download.js:8`) and revokes it afterwards (`file-download.js:20`).
- **Concept**: the per-head hand-off [`ISensitiveFileSaver`](#isensitivefilesaver) introduces, in its browser form.
- **Walkthrough**
  - `SaveFileModulePath = "./_content/MMCA.Common.UI/file-download.js"` (`BrowserSensitiveFileSaver.cs:13`); the constructor takes the circuit's or WebAssembly app's `IJSRuntime` (`:19`).
  - `SaveAsync(...)` (`:22-54`): null-guards `content` (`:29`), reduces the name through `SafeFileName.Reduce` and throws `ArgumentException` when nothing usable is left (`:30-31`), wraps the bytes in a `DotNetStreamReference` over a `MemoryStream` that the reference owns and disposes (`:33-34`), imports the module and disposes the module reference when done (`:37-40`), invokes `saveFile(safeName, contentType, stream)` (`:42-44`) and returns `true` (`:47`). `shareTitle` is not used.
  - `JSDisconnectedException` maps to `false` (`:49-53`): with the circuit gone there is no browser left to save into, so nothing was presented (`:51`).
- **Why it's built this way**: streaming the bytes rather than passing a URL keeps an authenticated download off a plain link (`ISensitiveFileSaver.cs:8-10`), and mapping only the disconnect to `false` keeps a genuine JS failure visible as an exception, as the contract requires (`ISensitiveFileSaver.cs:38`).
- **Where it's used**: registered scoped as `ISensitiveFileSaver` by `AddBrowserDeviceCapabilities()` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:123`); covered by [`BrowserSensitiveFileSaverTests`](group-29-testing-infrastructure.md#per-project-test-rollup) (`BrowserSensitiveFileSaverTests.cs:23`, `:39`, `:55`, `:69`). Native sibling: [`MauiSensitiveFileSaver`](#mauisensitivefilesaver).

### NullSensitiveFileSaver
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Files` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Files/NullSensitiveFileSaver.cs:7` · Level 1 · class (sealed)

- **What it is**: the default [`ISensitiveFileSaver`](#isensitivefilesaver): no way to save, so every call reports `false` and writes nothing; browser and MAUI heads override it (`NullSensitiveFileSaver.cs:3-5`).
- **Depends on**: [`ISensitiveFileSaver`](#isensitivefilesaver); BCL `Task`.
- **Concept**: the report-don't-throw default introduced by [`NullLocalCacheStore`](#nulllocalcachestore); here the `false` is the contract's "no save surface was presented" answer, which lets the caller tell the user.
- **Walkthrough**: `SaveAsync(...)` (`NullSensitiveFileSaver.cs:10-16`) returns `Task.FromResult(false)` unconditionally.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). A head with no save or share primitive still resolves the contract, so shared components compile and run on every head.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:85`); [`BrowserSensitiveFileSaverTests`](group-29-testing-infrastructure.md#per-project-test-rollup) pins both the `false` result and the default-then-browser-override registration (`BrowserSensitiveFileSaverTests.cs:64`, `:69`).
- **Caveats / not-in-source**: unlike [`BrowserSensitiveFileSaver`](#browsersensitivefilesaver) and the MAUI staging path (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Files/SensitiveFileStagingFolder.cs:57-58`), it does not reduce or validate `fileName`, so a name with nothing usable left returns `false` here instead of throwing the `ArgumentException` the contract documents (`ISensitiveFileSaver.cs:40`).

### GeoPoint
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common.UI/Services/Capabilities/Geo/GeoPoint.cs:9` · Level 0 · record (sealed)

- **What it is**: a transport-agnostic latitude/longitude pair returned by
  [`IGeolocationService`](#igeolocationservice), with a helper to measure great-circle distance to
  another point.
- **Depends on**: BCL only (`System.Math`, `System.ArgumentNullException`).
- **Concept introduced, a platform-free geo primitive.** `[Rubric §18, UI Architecture]` assesses
  whether shared UI code stays decoupled from platform types; `GeoPoint` exists so shared components
  "never touch platform location types" (`GeoPoint.cs:5`): the MAUI `Location` or browser Geolocation
  result is mapped into this record at the adapter boundary. Being a `record` gives it value equality
  and immutability for free (the Value Object idea, see
  [primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to)), though it lives in the UI
  layer rather than the domain.
- **Walkthrough**
  - Positional parameters `Latitude`/`Longitude` in decimal degrees (`GeoPoint.cs:9`, documented at
    `GeoPoint.cs:7-8`).
  - `EarthRadiusKm = 6371.0` (`GeoPoint.cs:11`): the mean Earth radius constant the distance formula
    uses.
  - `DistanceKmTo(GeoPoint other)` (`GeoPoint.cs:17`): null-guards `other` with
    `ArgumentNullException.ThrowIfNull` (`GeoPoint.cs:19`), then computes the haversine great-circle
    distance in kilometers (`GeoPoint.cs:21-28`). The doc comment scopes it honestly: good enough for
    "how far is the venue" hints, not for navigation (`GeoPoint.cs:15`).
  - `ToRadians(double degrees)` (`GeoPoint.cs:31`): a private static degree-to-radian conversion, an
    expression-bodied member.
- **Why it's built this way**: keeping the math on the value type (rather than in a service) means any
  caller holding two points can compute a distance without a service dependency; the sealed record
  keeps it cheap and comparable.
- **Where it's used**: produced by [`IGeolocationService`](#igeolocationservice) implementations
  ([`MauiGeolocationService`](#mauigeolocationservice), [`NullGeolocationService`](#nullgeolocationservice))
  and consumed by proximity hints in the head apps.

### IMapNavigationService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common.UI/Services/Capabilities/Geo/IMapNavigationService.cs:8` · Level 0 · interface

- **What it is**: opens the platform maps experience for a street address (native maps app on MAUI, a
  maps website in a new tab in browsers).
- **Depends on**: BCL only.
- **Concept, address-only navigation.** `[Rubric §18, UI Architecture]`. Deliberately address-based, not
  coordinate-based, because the domain model carries no geo-coordinates (`IMapNavigationService.cs:4-6`).
  That keeps the capability aligned with what the data actually holds.
- **Walkthrough**: `OpenAddressAsync(string address, string? label, CancellationToken = default)`
  (`IMapNavigationService.cs:14`): opens maps pointed at `address`, labeled `label` where the platform
  supports it; returns whether a maps UI was opened (`IMapNavigationService.cs:11-12`).
- **Why it's built this way**: returning a `bool` lets a "Directions" affordance stay hidden or degrade
  when no maps UI opened; taking a string address (not a [`GeoPoint`](#geopoint)) matches the
  address-shaped domain data and avoids a geocoding round-trip.
- **Where it's used**: implemented by [`MauiMapNavigationService`](#mauimapnavigationservice),
  [`BrowserMapNavigationService`](#browsermapnavigationservice)
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:122`), and the default
  [`NullMapNavigationService`](#nullmapnavigationservice)
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:46`); consumed by venue and location
  components.

### IGeocodingService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common.UI/Services/Capabilities/Geo/IGeocodingService.cs:9` · Level 1 · interface

- **What it is**: resolves a street address to coordinates for proximity hints such as "~3 km from the venue" (`IGeocodingService.cs:3-8`). It is the address-to-coordinate half of the location story; [IGeolocationService](#igeolocationservice) is the device-position half.
- **Depends on**: [GeoPoint](#geopoint), its return shape; `System.Threading.CancellationToken` otherwise.
- **Concept introduced**: the **best-effort-by-contract** capability. Unsupported hosts and failed lookups both return `null` and callers simply omit the hint (`IGeocodingService.cs:5-7`), so a location feature never becomes a hard dependency on a platform geocoder. The doc comment also records a real domain fact: the model deliberately carries addresses only and no coordinates, so this service is the single place coordinates ever exist.
  - `[Rubric §29, Resilience & Business Continuity]` §29 assesses graceful degradation. The null-on-failure, hint-is-optional contract means a geocoder outage degrades to "no proximity hint", never to a broken page.
- **Walkthrough**: two members.
  - `IsSupported` (`IGeocodingService.cs:12`): whether the platform can geocode at all; web and null fallbacks report `false`.
  - `GeocodeAsync(string, CancellationToken)` (`IGeocodingService.cs:15`): returns the first coordinate match for the address, or `null`.
- **Why it's built this way**: geocoding is a native and optional concern, so it hides behind a platform-free interface with a null default and a native override selected per host ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: registered with the [NullGeocodingService](#nullgeocodingservice) default (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:48`), overridden on native heads by [MauiGeocodingService](#mauigeocodingservice); consumed by venue-proximity UI.

### IGeolocationService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common.UI/Services/Capabilities/Geo/IGeolocationService.cs:8` · Level 1 · interface

- **What it is**: a soft, one-shot device location read for the same proximity hints, the device-position sibling of [IGeocodingService](#igeocodingservice) (`IGeolocationService.cs:3-7`).
- **Depends on**: [GeoPoint](#geopoint), its return shape; `System.Threading.CancellationToken`.
- **Concept introduced**: nothing new, it applies the same best-effort contract. Its distinct behavioral note is the **at-most-once permission prompt**: it returns the last-known position when that is fresh enough, otherwise a single current-position read, triggering the platform permission prompt at most once and returning `null` on denial, timeout, or any platform failure (`IGeolocationService.cs:13-18`).
  - `[Rubric §26, Front-End Security]` §26 assesses handling of sensitive capabilities. Location is permission-gated, prompted at most once, and never blocks a feature, so the app can neither nag nor hard-depend on a sensitive grant.
- **Walkthrough**: two members.
  - `IsSupported` (`IGeolocationService.cs:11`): whether the platform can provide a location at all.
  - `GetCurrentOrLastKnownAsync(CancellationToken)` (`IGeolocationService.cs:18`): the fresh-last-known-or-single-read behavior described above.
- **Why it's built this way**: same per-host swappable design as its geocoding sibling, a platform-free contract with an inert default ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: registered with the [NullGeolocationService](#nullgeolocationservice) default (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:47`), overridden by [MauiGeolocationService](#mauigeolocationservice); consumed alongside geocoding for proximity hints, whose distance math lives on [GeoPoint](#geopoint).

### BrowserMapNavigationService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common.UI/Services/Capabilities/Geo/BrowserMapNavigationService.cs:9` · Level 1 · class (sealed)

- **What it is**: the web adapter for [`IMapNavigationService`](#imapnavigationservice). There is no maps app to launch in a browser, so it builds a Google Maps search URL for the address and hands it to [`IExternalLinkService`](#iexternallinkservice) to open in a new tab.
- **Depends on**: [`IMapNavigationService`](#imapnavigationservice) (the contract it implements, `MMCA.Common.UI/Services/Capabilities/Geo/BrowserMapNavigationService.cs:9`) and [`IExternalLinkService`](#iexternallinkservice) (constructor-injected, `:17`, `:20-21`); BCL `Uri` and `Uri.EscapeDataString`. Unlike every other browser adapter in this group it takes **no** [`CapabilitiesJsModule`](#capabilitiesjsmodule): it composes over a sibling capability instead of calling JS itself.
- **Concept introduced, capability composition.** Most adapters in this group sit directly on one platform API; this one is built entirely out of another capability, which is why it lands at Level 1 while its JS-backed siblings sit at Level 2. The payoff is that the "open something outside the app" policy (a new tab on the web, the system browser on native) is decided once in [`IExternalLinkService`](#iexternallinkservice) and every consumer inherits it. `[Rubric §2, Design Patterns]` assesses whether patterns are applied with intent rather than by habit; adapter-over-adapter here avoids a second copy of the window-open rules. `[Rubric §22, Responsive/Cross-Browser]` assesses whether the app spans device classes gracefully; the same `OpenAddressAsync` call site produces a native maps intent on a phone and a maps tab in a desktop browser.
- **Walkthrough**
  - `MapsSearchUrl` (`MMCA.Common.UI/Services/Capabilities/Geo/BrowserMapNavigationService.cs:14`): the constant `https://www.google.com/maps/search/?api=1&query=` prefix, wrapped in a scoped `#pragma warning disable S1075` (`:13`, `:15`) with a comment stating that the public Maps search endpoint IS the integration point on the web, so there is nothing environment-dependent to configure (`:11-12`).
  - The constructor (`:20-21`) is an expression body capturing the injected [`IExternalLinkService`](#iexternallinkservice) into `_externalLinkService` (`:17`).
  - `OpenAddressAsync(string address, string? label, CancellationToken = default)` (`:24`): guards with `ArgumentException.ThrowIfNullOrWhiteSpace(address)` (`:26`), appends `Uri.EscapeDataString(address)` to the constant to build the `Uri` (`:28`), and returns the `Task<bool>` from `_externalLinkService.OpenAsync(uri, cancellationToken)` directly (`:29`), without `async`/`await`, so the caller sees whatever the link opener reported. The method is not `async`, so the guard on `:26` throws synchronously rather than faulting a returned task. The `label` parameter is accepted for contract parity and is unused here.
- **Why it's built this way**: the web has no address-to-map handoff of its own, so a search URL is the honest equivalent; escaping the address is what keeps a street name containing `&` or `#` from truncating the query. Delegating the open (rather than calling `window.open` directly) keeps the `noopener,noreferrer` hardening in one place ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: registered scoped as `IMapNavigationService` by `AddBrowserDeviceCapabilities()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:122`); its siblings are [`MauiMapNavigationService`](#mauimapnavigationservice) and [`NullMapNavigationService`](#nullmapnavigationservice). Consumed by venue and location components.
- **Caveats / not-in-source**: the returned `bool` is only as precise as the opener beneath it. [`IExternalLinkService`](#iexternallinkservice)`.OpenAsync` returns `Task<bool>` (`MMCA.Common.UI/Services/Capabilities/Interop/IExternalLinkService.cs:23`), and [`BrowserExternalLinkService`](#browserexternallinkservice) yields `false` when JS interop is unavailable (prerender, a torn-down circuit) (`MMCA.Common.UI/Services/Capabilities/Interop/BrowserExternalLinkService.cs:23-27`). But the JS `openExternal` returns `true` unless `window.open` threw (`MMCA.Common.UI/wwwroot/capabilities-interop.js:37-46`): with `noopener` the spec makes `window.open` return `null` even on success, so a popup blocked by the browser still reports `true`. Not determinable from source: whether any consumer branches on that `bool` today.

### NullMapNavigationService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Geo/NullMapNavigationService.cs:4` · Level 1 · class (sealed)

- **What it is**: the default [`IMapNavigationService`](#imapnavigationservice): no maps integration, so opening an address reports failure (`NullMapNavigationService.cs:3`).
- **Depends on**: [`IMapNavigationService`](#imapnavigationservice); BCL `Task`.
- **Concept**: an outcome-returning fallback in the same shape as [`NullClipboardService`](#nullclipboardservice), with no `IsSupported` probe. A `false` answer is the component's cue to leave the address as plain text rather than a tappable "open in maps" affordance.
- **Walkthrough**: one member. `OpenAddressAsync(string address, string? label, CancellationToken)` (`NullMapNavigationService.cs:7-8`) returns `Task.FromResult(false)`, ignoring both the address and the optional pin label.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Launching a map is a platform handoff (a native maps app, or a maps URL in a new tab), and a head that has neither should not fabricate one.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:46`); overridden by [`BrowserMapNavigationService`](#browsermapnavigationservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:122`) and [`MauiMapNavigationService`](#mauimapnavigationservice) (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:69`). Covered in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) (`CapabilityFallbackTests.cs:151`).

### NullGeocodingService

> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common.UI/Services/Capabilities/Geo/NullGeocodingService.cs:4` · Level 2 · class (sealed)

- **What it is** - the inert default for [`IGeocodingService`](#igeocodingservice): a geocoder that geocodes nothing. It reports itself unsupported and hands back `null` for every address, which is exactly the "no coordinate hint available" state the contract is designed around (`NullGeocodingService.cs:3`).
- **Depends on** - implements [`IGeocodingService`](#igeocodingservice); returns [`GeoPoint`](#geopoint)`?`. No other first-party or external dependency beyond `System.Threading.Tasks` (`Task.FromResult`).
- **Concept introduced - the null-object capability fallback.** This is the first of five inert `Null...` defaults in this unit, so the shape is worth teaching once here. Every device capability in this group is an interface (geocoding, geolocation, notifications, media picking, push, and so on), and shared Blazor components resolve those interfaces directly by injection. But a plain web head has no native geocoder, and a prerendering circuit has no JavaScript yet, so *something* must be in the container or resolution throws. The framework fills the container with a Null Object implementation for every contract: a real, substitutable instance whose methods do nothing observable, rather than a `null` reference the caller has to check for. The two moving parts are the `IsSupported` flag (a component reads it and hides the affordance) and the operation itself (a component that ignores `IsSupported` and calls anyway still gets a safe answer, never an exception). `AddDeviceCapabilityDefaults` `TryAdd`-registers this class as a singleton (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:48`), and a native or richer head later overrides it with a plain `Add`, so last-registration-wins swaps the real implementation in without the shared component knowing (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:17-22`). Every other fallback in this chapter, including the stateless siblings such as [`NullShareService`](#nullshareservice), follows this same shape.
  - [Rubric §2 - Design Patterns] §2 assesses whether classic patterns are applied where they earn their keep; this is a textbook Null Object, a do-nothing implementation that removes null-checks and host-detection branches from every caller.
  - [Rubric §1 - SOLID] §1 assesses SOLID adherence; the substitutability here is Liskov and Dependency Inversion in practice, components depend on the abstraction and any implementation (null or native) satisfies it interchangeably.
  - [Rubric §22 - Responsive / Cross-Browser] §22 assesses graceful behavior across heads and browsers; the null default is what lets one shared component tree run unchanged on web, where geocoding does not exist.
- **Walkthrough** - `sealed class` implementing the interface (`NullGeocodingService.cs:4`). `IsSupported => false` (`NullGeocodingService.cs:7`) tells callers to omit the proximity hint entirely. `GeocodeAsync` (`NullGeocodingService.cs:10-11`) ignores its `address` and `cancellationToken` arguments and returns `Task.FromResult<GeoPoint?>(null)`, an already-completed task, so there is no async state machine and no thread hop.
- **Why it's built this way** - [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) (device capability abstraction). The domain model deliberately carries addresses and no coordinates, so geocoding is a pure presentation-time convenience and this contract is "the only place they ever exist" (`MMCA.Common.UI/Services/Capabilities/Geo/IGeocodingService.cs:3-8`). Making the unsupported case a first-class `null` (rather than an exception or a feature flag the caller must invent) keeps proximity hints optional everywhere.
- **Where it's used** - registered by `AddDeviceCapabilityDefaults` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:48`) and resolved by any component that shows a distance-from-venue hint, for example ADC's public event detail page, which injects both location contracts and bails out of the hint when either reports unsupported (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Events/PublicEventDetail.razor.cs:26-27,232`). The MAUI head replaces it with [`MauiGeocodingService`](#mauigeocodingservice) (`MMCA.Common.UI.Maui/DependencyInjection.cs:71`); there is no browser override, so web and Server heads keep this null default.

### NullGeolocationService

> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common.UI/Services/Capabilities/Geo/NullGeolocationService.cs:4` · Level 2 · class (sealed)

- **What it is** - the inert default for [`IGeolocationService`](#igeolocationservice): no location source. It reports unsupported and returns `null` for the current position, so a caller simply omits any proximity hint (`NullGeolocationService.cs:3`).
- **Depends on** - implements [`IGeolocationService`](#igeolocationservice); returns [`GeoPoint`](#geopoint)`?`. Same null-object shape as [`NullGeocodingService`](#nullgeocodingservice); see there for the pattern.
- **Concept introduced** - none new. This is the sibling of [`NullGeocodingService`](#nullgeocodingservice) for the "where is *this device*" half of the location story (geocoding turns an address into a point, geolocation reads the device's own point). The same [Rubric §1 - SOLID], [Rubric §2 - Design Patterns], and [Rubric §22 - Responsive / Cross-Browser] notes apply.
- **Walkthrough** - `sealed class` (`NullGeolocationService.cs:4`). `IsSupported => false` (`NullGeolocationService.cs:7`). `GetCurrentOrLastKnownAsync` returns `Task.FromResult<GeoPoint?>(null)` (`NullGeolocationService.cs:10-11`); because it never touches the platform it also never fires the OS permission prompt the real contract warns about (`MMCA.Common.UI/Services/Capabilities/Geo/IGeolocationService.cs:13-18`), which is the desired behavior on a head that could not honor a grant anyway.
- **Why it's built this way** - [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Location is soft and best-effort by contract: permission denial, timeout, or any platform failure already yields `null` (`MMCA.Common.UI/Services/Capabilities/Geo/IGeolocationService.cs:3-6,14-16`), so a head with no location provider is just the permanent version of that same "no fix" outcome, and no caller needs a second code path for it.
- **Where it's used** - registered by `AddDeviceCapabilityDefaults` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:47`); consumed alongside the geocoder by ADC's public event detail page (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Events/PublicEventDetail.razor.cs:26,232`). The MAUI head overrides it with [`MauiGeolocationService`](#mauigeolocationservice) (`MMCA.Common.UI.Maui/DependencyInjection.cs:70`); web and Server heads keep this default, since `AddBrowserDeviceCapabilities` registers no geolocation implementation (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:110-129`).

### IClipboardService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common.UI/Services/Capabilities/Interop/IClipboardService.cs:7` · Level 0 · interface

- **What it is**: writes text to the system clipboard, returning success so a caller can confirm with
  a snackbar.
- **Depends on**: BCL only.
- **Concept, best-effort capability with a success return.** `[Rubric §18, UI Architecture]`. A single
  method wraps MAUI `Clipboard.Default` and browser `navigator.clipboard` (`IClipboardService.cs:4-5`);
  returning `bool` (rather than `void`) lets the UI acknowledge only when the write actually landed,
  which matters because browser clipboard writes can be denied by permission.
- **Walkthrough**: `SetTextAsync(string text, CancellationToken = default)` (`IClipboardService.cs:10`):
  copies `text`, returns whether the write succeeded.
- **Why it's built this way**: the boolean result is the fallback signal for [`IShareService`](#ishareservice)
  callers: when a native share sheet is unavailable, they copy the link instead and confirm from this
  return.
- **Where it's used**: implemented by [`MauiClipboardService`](#mauiclipboardservice),
  [`BrowserClipboardService`](#browserclipboardservice) (registered per scope in
  `AddBrowserDeviceCapabilities`, `MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:116`), and
  the default [`NullClipboardService`](#nullclipboardservice)
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:44`); it is the copy-link fallback path
  of [`IShareService`](#ishareservice).

### IExternalLinkService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common.UI/Services/Capabilities/Interop/IExternalLinkService.cs:9` · Level 0 · interface

- **What it is**: opens URLs outside the current UI surface (a new browser tab, or the system browser
  from inside a BlazorWebView).
- **Depends on**: BCL only (`System.Uri`).
- **Concept, the WebView dead-link workaround.** `[Rubric §18, UI Architecture]` and `[Rubric §25,
  Navigation & IA]`. A raw `target="_blank"` silently dead-ends inside a WKWebView, so shared components
  must route external links through this service (via the `ExternalLink` component) rather than raw
  anchor targets (`IExternalLinkService.cs:4-7`). The `InterceptsLinks` flag lets the component pick the
  cheapest correct rendering per host.
- **Walkthrough**
  - `InterceptsLinks` (`IExternalLinkService.cs:16`): whether links must be intercepted and opened via
    `OpenAsync` (`true` in native WebView hosts); when `false`, components may render a plain anchor with
    `target="_blank"` (`IExternalLinkService.cs:12-14`).
  - `OpenAsync(Uri uri, CancellationToken = default)` (`IExternalLinkService.cs:23`): opens the URI in
    the system browser or a new tab, best-effort (`IExternalLinkService.cs:18`), and returns
    `Task<bool>`: `true` when the platform reported the URL was opened, `false` when nothing was
    opened (no handler, JS interop unavailable, or a host that does not open links)
    (`IExternalLinkService.cs:21-22`). [`BrowserMapNavigationService`](#browsermapnavigationservice)
    passes that result straight through as its own outcome
    (`MMCA.Common.UI/Services/Capabilities/Geo/BrowserMapNavigationService.cs:29`), while the
    `ExternalLink` component awaits it and ignores the value
    (`MMCA.Common.UI/Components/Capabilities/ExternalLink.razor:41`).
- **Why it's built this way**: exposing `InterceptsLinks` means the browser head keeps native anchor
  semantics (middle-click, open-in-new-tab) while only WebView heads pay the interop cost ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: implemented by [`MauiExternalLinkService`](#mauiexternallinkservice),
  [`BrowserExternalLinkService`](#browserexternallinkservice)
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:117`), and the default
  [`NullExternalLinkService`](#nullexternallinkservice)
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:49`); consumed by the `ExternalLink`
  component (its fake counterpart
  [`FakeExternalLinkService`](group-29-testing-infrastructure.md#per-project-test-rollup) backs the
  component tests) and composed over by [`BrowserMapNavigationService`](#browsermapnavigationservice).

### IScreenshotService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common.UI/Services/Capabilities/Interop/IScreenshotService.cs:8` · Level 0 · interface

- **What it is**: captures the current app screen to a temporary image file, for pairing with a share
  action ("share my schedule as image").
- **Depends on**: BCL only; pairs with [`IShareService.ShareFileAsync`](#ishareservice), which the doc
  comment names directly (`IScreenshotService.cs:5`).
- **Concept, permissionless temp-file capture.** `[Rubric §26, Front-End Security]` and `[Rubric §30,
  Compliance/Privacy/Data Governance]`. Captured files land in the platform cache directory, never the
  photo library, so no storage permissions are needed (`IScreenshotService.cs:5-6`), a deliberate
  minimization that avoids prompting for (and holding) a broad permission for a one-off share.
- **Walkthrough**
  - `IsSupported` (`IScreenshotService.cs:11`): whether screen capture is available (web and null
    fallbacks report `false`).
  - `CaptureToFileAsync(CancellationToken = default)` (`IScreenshotService.cs:14`): captures the screen
    to a temp PNG and returns its path, or `null` on failure.
- **Why it's built this way**: writing to the cache directory (not the gallery) keeps the feature
  permission-free; returning a nullable path lets the share flow abort quietly when capture is
  unsupported or fails.
- **Where it's used**: implemented by [`MauiScreenshotService`](#mauiscreenshotservice) and the
  unsupported [`NullScreenshotService`](#nullscreenshotservice), the TryAdd default
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:53`); its output is handed to
  [`IShareService.ShareFileAsync`](#ishareservice).

### IShareService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common.UI/Services/Capabilities/Interop/IShareService.cs:8` · Level 0 · interface

- **What it is**: opens the platform share affordance (a native share sheet on MAUI, `navigator.share` in browsers) for a link, a local file, or plain text (`IShareService.cs:3-7`, `:19-24`).
- **Depends on**: nothing first-party in its signature; `System.Uri` and `System.Threading.CancellationToken` from the BCL. Its documented fallback partner is [IClipboardService](#iclipboardservice).
- **Concept introduced**: **share with a copy-link fallback**. All three methods return `bool` rather than `void`, and the contract says the boolean means "was a share UI presented" (`IShareService.cs:10`, `:14-16`, `:20-21`). That is what makes a Share button safe to render everywhere: when the answer is `false` the caller copies the link through [IClipboardService](#iclipboardservice) and confirms with a toast instead. It is also what makes the `bool` return on the clipboard contract useful, the two capabilities are designed as a pair.
  - `[Rubric §18, UI Architecture]` §18 assesses whether the shared component tree stays host-agnostic. One `IShareService` call site produces a native sheet, a browser share dialog, or a clipboard copy, with no host branching in markup.
  - `[Rubric §22, Responsive / Cross-Browser]` §22 assesses graceful behavior across the host matrix. `navigator.share` is absent on most desktop browsers, and the boolean return turns that absence into a designed path rather than a caught exception.
- **Walkthrough**: three members.
  - `ShareLinkAsync(string title, Uri uri, CancellationToken = default)` (`IShareService.cs:11`): shares a link with an accompanying title; returns whether a share UI was presented.
  - `ShareFileAsync(string title, string filePath, string contentType, CancellationToken = default)` (`IShareService.cs:17`): shares a local file (a screenshot, for example); browser implementations report `false` because they have no local file access (`IShareService.cs:13-16`).
  - `ShareTextAsync(string title, string text, CancellationToken = default)` (`IShareService.cs:24-25`): shares plain text, such as the in-app diagnostics log. It is a default interface member that returns `Task.FromResult(false)`, so an implementation that does not override it reports "unavailable" and the caller falls back to [IClipboardService](#iclipboardservice) (`IShareService.cs:19-23`). Only [MauiShareService](#mauishareservice) overrides it, opening the native share sheet (`MMCA.Common.UI.Maui/Capabilities/Interop/MauiShareService.cs:53`); the shared `InAppDiagnosticsLog` component tries it first and copies the log when it returns `false` (`MMCA.Common.UI/Components/Diagnostics/InAppDiagnosticsLog.razor:113-119`).
- **Why it's built this way**: sharing is the capability with the widest spread between heads (full sheet, partial web support, none at all), so the contract encodes the failure as a return value instead of an exception and lets one shared component degrade deterministically ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: registered with the [NullShareService](#nullshareservice) default in `AddDeviceCapabilityDefaults` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:43`), overridden by [BrowserShareService](#browsershareservice) on web heads (`DependencyInjection.cs:115`) and by [MauiShareService](#mauishareservice) on native ones. It consumes [IScreenshotService](#iscreenshotservice) output for image sharing and pairs with [IClipboardService](#iclipboardservice) as its fallback.

### NullClipboardService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Interop/NullClipboardService.cs:4` · Level 1 · class (sealed)

- **What it is**: the default [`IClipboardService`](#iclipboardservice): the clipboard is unavailable, and the call reports failure rather than pretending success (`NullClipboardService.cs:3`).
- **Depends on**: [`IClipboardService`](#iclipboardservice); BCL `Task`.
- **Concept**: the boolean *outcome* return, as opposed to the boolean `IsSupported` *probe* used by most siblings. This contract has no probe: a copy either worked or it did not, and the caller reacts to the answer it gets. Returning `false` is what lets a component show "copy failed, select the text manually" instead of a misleading "copied" toast.
  - `[Rubric §24, Forms / Validation / UX Safety]` assesses whether the UI tells the truth about what happened. Reporting the failure keeps the user informed rather than silently discarding their action.
- **Walkthrough**: one member. `SetTextAsync(string text, CancellationToken)` (`NullClipboardService.cs:7-8`) returns `Task.FromResult(false)`.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Clipboard write is permission-gated and can fail on real hosts too (a non-secure browser context, for example), so the contract already has a failure path and the null default simply takes it always.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`DependencyInjection.cs:44`); overridden by [`BrowserClipboardService`](#browserclipboardservice) (`DependencyInjection.cs:116`) and [`MauiClipboardService`](#mauiclipboardservice) (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:67`). Covered in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) (`CapabilityFallbackTests.cs:32-34`).

### NullExternalLinkService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Interop/NullExternalLinkService.cs:7` · Level 1 · class (sealed)

- **What it is**: the default [`IExternalLinkService`](#iexternallinkservice): no link interception, so components render plain anchors with `target="_blank"`, which the class summary notes is the correct behavior on web heads even without JavaScript (`NullExternalLinkService.cs:3-6`).
- **Depends on**: [`IExternalLinkService`](#iexternallinkservice); BCL `Uri` and `Task`.
- **Concept introduced, the flag that is a routing switch rather than a capability probe.** `InterceptsLinks` does not mean "I can open links"; it means "route clicks through me instead of letting the browser handle them" (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Interop/IExternalLinkService.cs:11-16`). The shared `ExternalLink` component reads it and builds an `EventCallback` only when it is true, otherwise leaving the click handler as `default` so the plain `MudLink` with `target="_blank"` and `rel="noopener noreferrer"` handles the navigation natively (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Capabilities/ExternalLink.razor:11-16`, `:32-35`). With this default in place, `OpenAsync` is therefore never called from the component, which is why its inert body is harmless.
  - `[Rubric §25, Navigation & IA]` assesses whether navigation stays coherent across surfaces. This flag exists because `target="_blank"` silently dead-ends inside a WebView, so the native head must intercept while the web head must not (`IExternalLinkService.cs:3-8`).
  - `[Rubric §26, Front-End Security]` assesses outbound-link hygiene. The `rel="noopener noreferrer"` that protects the opener lives in the component, not here, and it is exactly the path this default leaves in charge (`ExternalLink.razor:15`).
- **Walkthrough**
  - `InterceptsLinks` (`NullExternalLinkService.cs:10`): constant `false`, the "let the anchor do its job" answer.
  - `OpenAsync(Uri uri, CancellationToken)` (`NullExternalLinkService.cs:13`): returns `Task.FromResult(false)`, dropping the URI and reporting truthfully that nothing was opened. Reached only if a caller ignores `InterceptsLinks` and calls it anyway, and a caller that forwards the result (such as [`BrowserMapNavigationService`](#browsermapnavigationservice), `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Geo/BrowserMapNavigationService.cs:29`) then sees a failure rather than a false success.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). The framework routes every external link through one component so the WebView problem is solved once; on hosts without that problem the cheapest correct behavior is the browser's own.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`DependencyInjection.cs:49`); overridden by [`BrowserExternalLinkService`](#browserexternallinkservice) (`DependencyInjection.cs:117`) and by [`MauiExternalLinkService`](#mauiexternallinkservice) (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:72`), which is the implementation that actually sets `InterceptsLinks` to true. [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) asserts the flag is false and `OpenAsync` does not throw (`CapabilityFallbackTests.cs:159`, `:162`).

### NullScreenshotService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Interop/NullScreenshotService.cs:4` · Level 1 · class (sealed)

- **What it is**: the default [`IScreenshotService`](#iscreenshotservice): screen capture unavailable (`NullScreenshotService.cs:3`).
- **Depends on**: [`IScreenshotService`](#iscreenshotservice); BCL `Task`.
- **Concept**: probe-plus-nullable-result, the same pairing as [`NullBarcodeScannerService`](#nullbarcodescannerservice): `IsSupported` steers the UI and the operation still answers safely for a caller that ignores it. The returned `string?` is a file path, so `null` means "no file was written" and there is nothing for the caller to clean up.
- **Walkthrough**
  - `IsSupported` (`NullScreenshotService.cs:7`): constant `false`.
  - `CaptureToFileAsync(CancellationToken)` (`NullScreenshotService.cs:10-11`): returns `Task.FromResult<string?>(null)`.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Capturing the screen is a native-only operation with privacy weight, and there is no browser equivalent the framework wires, so this default is what every web head runs.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`DependencyInjection.cs:53`); [`MauiScreenshotService`](#mauiscreenshotservice) is the only override (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:76`). Covered in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) (`CapabilityFallbackTests.cs:154`).

### NullShareService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Interop/NullShareService.cs:4` · Level 1 · class (sealed)

- **What it is**: the default [`IShareService`](#ishareservice): the platform share sheet is unavailable, and the summary names the intended consequence, callers fall back to copy-link (`NullShareService.cs:3`).
- **Depends on**: [`IShareService`](#ishareservice); BCL `Uri` and `Task`.
- **Concept**: a fallback whose `false` return is a *hand-off signal* between two capabilities. A share button that gets `false` from `ShareLinkAsync` is expected to copy the URL through [`IClipboardService`](#iclipboardservice) instead, so the two contracts compose into one user-visible affordance that behaves sensibly wherever it lands, including on a host where both are null (there the copy also reports failure and the UI says so).
  - `[Rubric §18, UI Architecture]` assesses how presentation decisions are layered. The share-or-copy choice lives in the component, driven by a returned outcome rather than by host detection.
- **Walkthrough**
  - `ShareLinkAsync(string title, Uri uri, CancellationToken)` (`NullShareService.cs:7-8`): `Task.FromResult(false)`.
  - `ShareFileAsync(string title, string filePath, string contentType, CancellationToken)` (`NullShareService.cs:11-12`): `Task.FromResult(false)`. Note it takes a path plus a MIME type rather than a stream, so the null implementation owns no resource and has nothing to dispose.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). `navigator.share` is not universally available even in browsers, so the contract already had to model "sharing did not happen" as an ordinary outcome; the null default is that outcome, always.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`DependencyInjection.cs:43`); overridden by [`BrowserShareService`](#browsershareservice) (`DependencyInjection.cs:115`) and [`MauiShareService`](#mauishareservice) (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:66`). Both members are asserted false in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) (`CapabilityFallbackTests.cs:20-27`).

### BrowserClipboardService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common.UI/Services/Capabilities/Interop/BrowserClipboardService.cs:4` · Level 2 · class (sealed)

- **What it is**: the web adapter for [`IClipboardService`](#iclipboardservice), writing text to the system clipboard through `navigator.clipboard.writeText`.
- **Depends on**: [`IClipboardService`](#iclipboardservice) and [`CapabilitiesJsModule`](#capabilitiesjsmodule) (`MMCA.Common.UI/Services/Capabilities/Interop/BrowserClipboardService.cs:6`, `:9`); the `copyText` export (`MMCA.Common.UI/wwwroot/capabilities-interop.js:25`).
- **Concept introduced**: the group's **tri-state to bool collapse**, worth stating once because several adapters repeat it. [`CapabilitiesJsModule`](#capabilitiesjsmodule) returns `bool?`: `true` (the browser did it), `false` (the browser refused), or `null` (JS never ran). Adapters whose contract returns `bool` collapse the last two with `== true`, so "not attempted" and "attempted and failed" are equally honest answers to "did the copy land". `[Rubric §18, UI Architecture]` assesses whether the UI can tell the user the truth about what happened; the boolean is what lets a caller show a "copied" snackbar only on a real success.
- **Walkthrough**: the constructor captures the module (`MMCA.Common.UI/Services/Capabilities/Interop/BrowserClipboardService.cs:9`). `SetTextAsync(string text, CancellationToken = default)` (`:12-18`) invokes `copyText` with the text (`:14-16`) and returns `copied == true` (`:17`). On the JS side, `copyText` returns `false` up front when `navigator.clipboard` is absent (an insecure context or an older browser) and catches a rejected `writeText` (a denied permission) to `false` (`MMCA.Common.UI/wwwroot/capabilities-interop.js:26-34`).
- **Why it's built this way**: the Clipboard API is permission-gated and unavailable over plain HTTP, so a `bool` return rather than a throw lets the copy-link affordance simply do nothing visible where it is unsupported.
- **Where it's used**: registered scoped as `IClipboardService` by `AddBrowserDeviceCapabilities()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:116`); siblings are [`MauiClipboardService`](#mauiclipboardservice) and [`NullClipboardService`](#nullclipboardservice). It is the copy-link fallback for [`IShareService`](#ishareservice) callers, usually paired with [`IPublicLinkBuilder`](group-15-common-ui-framework.md#ipubliclinkbuilder) to produce the URL.

### BrowserExternalLinkService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common.UI/Services/Capabilities/Interop/BrowserExternalLinkService.cs:8` · Level 2 · class (sealed)

- **What it is**: the web adapter for [`IExternalLinkService`](#iexternallinkservice). On the web an anchor already works, so it reports `InterceptsLinks => false` and only handles **programmatic** opens (the maps fallback) through `window.open`.
- **Depends on**: [`IExternalLinkService`](#iexternallinkservice) and [`CapabilitiesJsModule`](#capabilitiesjsmodule) (`MMCA.Common.UI/Services/Capabilities/Interop/BrowserExternalLinkService.cs:10`, `:13`); the `openExternal` export (`MMCA.Common.UI/wwwroot/capabilities-interop.js:40`); BCL `Uri`.
- **Concept introduced**: the `InterceptsLinks` **capability flag**, the group's answer to "should the component render a plain anchor or route through the service". A native head inside a `BlazorWebView` must intercept, because `target="_blank"` dead-ends there; a browser head must not, because intercepting would replace working native anchor behavior (middle-click, open-in-new-tab, the browser's own popup policy) with a worse imitation (`:3-6`). `[Rubric §25, Navigation & IA]` assesses whether navigation is coherent and predictable across the app; one flag lets a single shared link component be correct on both heads. `[Rubric §26, Front-End Security]` applies to the JS side: `window.open(url, '_blank', 'noopener,noreferrer')` (`MMCA.Common.UI/wwwroot/capabilities-interop.js:42`) prevents the opened page from reaching back through `window.opener` and strips the referrer.
- **Walkthrough**: the constructor captures the module (`MMCA.Common.UI/Services/Capabilities/Interop/BrowserExternalLinkService.cs:13`). `InterceptsLinks => false` (`:16`). `OpenAsync(Uri uri, CancellationToken = default)` (`:19-28`) null-guards `uri` (`:21`), invokes `openExternal` with `uri.ToString()` through `InvokeOrDefaultAsync<bool?>` (`:24-26`), and returns `opened ?? false` (`:27`): the JS boolean when the call ran, `false` when interop was unavailable (prerender, a torn-down circuit) and nothing was opened (`:23`).
- **Why it's built this way**: leaving anchors alone on the web is the cheaper and more correct default; the programmatic path exists only for callers like [`BrowserMapNavigationService`](#browsermapnavigationservice) that have no anchor to click.
- **Where it's used**: registered scoped as `IExternalLinkService` by `AddBrowserDeviceCapabilities()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:117`); siblings are [`MauiExternalLinkService`](#mauiexternallinkservice) and [`NullExternalLinkService`](#nullexternallinkservice). Consumed by the shared external-link component and by [`BrowserMapNavigationService`](#browsermapnavigationservice).
- **Caveats / not-in-source**: `true` means only that `window.open` did not throw. The JS reports `true` unless it catches a throw (`MMCA.Common.UI/wwwroot/capabilities-interop.js:41-46`), and its comment states why it cannot do better: with the `noopener` feature the HTML spec makes `window.open` return `null` even when the tab opened, so a blocked popup cannot be told apart from an opened one (`capabilities-interop.js:37-39`). A popup silently blocked by the browser is therefore still reported as opened.

### BrowserShareService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common.UI/Services/Capabilities/Interop/BrowserShareService.cs:8` · Level 2 · class (sealed)

- **What it is**: the web adapter for [`IShareService`](#ishareservice), opening the browser's native share sheet through the Web Share API for links, and declining file sharing outright.
- **Depends on**: [`IShareService`](#ishareservice) and [`CapabilitiesJsModule`](#capabilitiesjsmodule) (`MMCA.Common.UI/Services/Capabilities/Interop/BrowserShareService.cs:10`, `:13`); the `shareLink` export (`MMCA.Common.UI/wwwroot/capabilities-interop.js:12`); BCL `Uri`.
- **Concept introduced, partial capability implementation**, the third posture in this group alongside "real" and "inert". Web Share exists but covers only part of the contract, so one method is genuinely implemented and the other returns a hard `false` rather than pretending. That honest `false` is what lets a Share button on desktop Firefox fall back to copy-link instead of appearing to work and doing nothing. `[Rubric §22, Responsive/Cross-Browser]` assesses behavior across browsers that do not agree on a feature; the class doc names the exact gaps (desktop Firefox, insecure contexts, `:4-6`). `[Rubric §18, UI Architecture]` applies because the boolean return is the contract that makes a fallback affordance possible at all.
- **Walkthrough**
  - The constructor captures the module (`MMCA.Common.UI/Services/Capabilities/Interop/BrowserShareService.cs:13`).
  - `ShareLinkAsync(string title, Uri uri, CancellationToken = default)` (`:16-24`): null-guards `uri` (`:18`), invokes `shareLink` with the title and the URI string (`:20-22`), and returns `shared == true` (`:23`). On the JS side, `shareLink` returns `false` when `navigator.share` is absent and catches the dismissal and permission rejections (`AbortError`, `NotAllowedError`) to `false` (`MMCA.Common.UI/wwwroot/capabilities-interop.js:13-22`), so a user who closes the share sheet is reported as "not shared".
  - `ShareFileAsync(string title, string filePath, string contentType, CancellationToken = default)` (`:27-28`): `Task.FromResult(false)`, unconditionally. A browser has no local file path to share.
- **Why it's built this way**: collapsing "user dismissed" into `false` alongside "unsupported" is the same simplification the clipboard adapter makes, and it is right here because both outcomes mean the link was not shared. Returning a constant `false` for files, rather than throwing `NotSupportedException`, keeps the contract uniform so callers branch on a value instead of catching.
- **Where it's used**: registered scoped as `IShareService` by `AddBrowserDeviceCapabilities()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:115`); siblings are [`MauiShareService`](#mauishareservice) and [`NullShareService`](#nullshareservice), with [`IClipboardService`](#iclipboardservice) as the fallback path and [`IPublicLinkBuilder`](group-15-common-ui-framework.md#ipubliclinkbuilder) supplying the URL.

### ISpeechToTextService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common.UI/Services/Capabilities/Media/ISpeechToTextService.cs:10` · Level 0 · interface

- **What it is**: the capability contract for dictating speech into text fields (feedback forms, live Q&A questions) through the platform recognizer (`ISpeechToTextService.cs:5-9`). Like every contract in this group it is a tiny, platform-free interface that the shared component tree depends on instead of naming a MAUI or browser recognizer type.
- **Depends on**: nothing first-party. It speaks in `System.Globalization.CultureInfo`, `System.IProgress<string>`, `System.Threading.CancellationToken`, and `Task<string?>` only, so `MMCA.Common.UI` carries no dependency on any platform recognizer.
- **Concept introduced**: the contract-per-capability shape and the two-phase last-wins registration are established by this chapter's overview and by [IFormFactor](#iformfactor); this type reuses them for speech input. The house rule worth naming here is the **`IsSupported` gate as an affordance switch, not a degraded path**: web and null fallbacks report `IsSupported` `false` (`ISpeechToTextService.cs:7-8`) and shared components hide the microphone button entirely rather than offering one that silently fails.
  - `[Rubric §22, Responsive / Cross-Browser]` §22 assesses whether the app adapts across the device and host matrix. Speech input is native-only here, and the interface makes that variance a single injected boolean instead of a compile-time switch in component markup.
  - `[Rubric §21, Accessibility]` §21 assesses inclusive input and output paths. Dictation is an accessibility affordance for text entry, offered where the platform supports it and cleanly hidden where it does not.
- **Walkthrough**: two members.
  - `IsSupported` (`ISpeechToTextService.cs:13`): whether speech recognition is available on this platform.
  - `ListenAsync(CultureInfo, IProgress<string>?, CancellationToken)` (`ISpeechToTextService.cs:20-23`): listens until the recognizer finalizes or the token cancels, streaming partial hypotheses through the `partialResults` progress sink, and returns the final transcript, or `null` on permission denial, cancellation, or recognizer failure (`ISpeechToTextService.cs:16-19`). The null-on-failure contract is the never-throw discipline the whole layer follows: a caller can only fall back to typing, never to a broken path.
- **Why it's built this way**: keeping recognition behind an interface that names no platform type lets the MAUI head supply a real recognizer while browser and null heads register an inert one, all selected at DI composition time ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html), `Website/docs-src/adr/042-device-capability-abstraction.md`).
- **Where it's used**: registered as a singleton with the [NullSpeechToTextService](#nullspeechtotextservice) default in `AddDeviceCapabilityDefaults` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:56`); the native override is [MauiSpeechToTextService](#mauispeechtotextservice) in the `MMCA.Common.UI.Maui` package. Consumed by shared components that offer voice input on feedback and Q&A forms.

### ITextToSpeechService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common.UI/Services/Capabilities/Media/ITextToSpeechService.cs:9` · Level 0 · interface

- **What it is**: the output counterpart to [ISpeechToTextService](#ispeechtotextservice), reading text aloud (session descriptions, announcements) through the platform speech synthesizer and matching the active UI culture's voice when one is installed (`ITextToSpeechService.cs:3-8`).
- **Depends on**: nothing first-party; `System.Threading.CancellationToken` and `Task` only.
- **Concept introduced**: nothing new. It applies the same `IsSupported` affordance switch and never-throw contract as its dictation sibling: web and null fallbacks report `IsSupported` `false` and components hide the affordance (`ITextToSpeechService.cs:6-8`).
  - `[Rubric §21, Accessibility]` §21 assesses inclusive output. Read-aloud is an accessibility affordance offered wherever the platform can synthesize speech.
  - `[Rubric §27, i18n]` §27 assesses localization depth. The contract documents culture-matched voice selection with an explicit fall back to the default voice when no voice matches the current culture (`ITextToSpeechService.cs:14-18`).
- **Walkthrough**: three members.
  - `IsSupported` (`ITextToSpeechService.cs:12`): whether synthesis is available.
  - `SpeakAsync(string, CancellationToken)` (`ITextToSpeechService.cs:19`): speaks the text and completes when playback ends; cancel the token or call `StopAsync` to interrupt.
  - `StopAsync()` (`ITextToSpeechService.cs:22`): stops any in-progress speech.
- **Why it's built this way**: same rationale as the dictation contract, one narrow capability behind a platform-free interface, real on MAUI and inert elsewhere ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: registered with the [NullTextToSpeechService](#nulltexttospeechservice) default (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:50`); [MauiTextToSpeechService](#mauitexttospeechservice) overrides it on native heads. Consumed by components that read session and announcement text aloud.

### PickedMedia
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common.UI/Services/Capabilities/Media/IMediaPickerService.cs:29` · Level 0 · class

- **What it is**: the framework-owned result of a photo pick or capture: a stream plus its file name and MIME type, returned by [IMediaPickerService](#imediapickerservice) (`IMediaPickerService.cs:21-28`).
- **Depends on**: nothing first-party; `System.IO.Stream` and `System.IDisposable`.
- **Concept introduced**: this is the one capability payload in the layer that is deliberately a **class, not a record**, and the reason is a concrete AOT constraint worth knowing. A record's compiler-generated `IEquatable<T>` is a generic WinRT interface, which trips CsWinRT AOT generation (CsWinRT1030) on the windows TFM of `UI.Maui` (`IMediaPickerService.cs:22-25`). So where every other payload here is a `record`, this one is a `sealed class` with get-only properties.
  - `[Rubric §15, Best Practices & Code Quality]` §15 assesses idiomatic, toolchain-aware code. The deviation from the record convention is documented in place with the exact analyzer id, so the next reader does not "fix" it back into a record and break the MAUI windows build.
  - `[Rubric §12, Performance & Scalability]` §12 assesses resource handling. The type owns a `Stream` and implements `IDisposable`, so callers dispose after upload rather than holding image bytes open.
- **Walkthrough**: a primary-constructor `sealed class` implementing `IDisposable` (`IMediaPickerService.cs:29`).
  - `Content` (`:32`): the photo bytes, positioned at the start.
  - `FileName` (`:35`) and `ContentType` (`:38`): the original or generated file name and the platform-reported MIME type.
  - `Dispose()` (`:41`): disposes the underlying stream.
- **Why it's built this way**: keeping the picked-photo shape as a framework type (rather than a MAUI `FileResult`) lets a shared avatar-upload component consume it identically on every head, while the class-over-record choice keeps the native windows AOT build green ([ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html) for media picking, [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) for the layer).
- **Where it's used**: the return type of `IMediaPickerService.PickPhotoAsync` / `CapturePhotoAsync` (`MMCA.Common.UI/Services/Capabilities/Media/IMediaPickerService.cs:15`, `:18`), produced on native heads by [MauiMediaPickerService](#mauimediapickerservice); shared avatar-upload UI consumes the stream and disposes it.

### RepeatScanFilter
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common.UI/Services/Capabilities/Media/RepeatScanFilter.cs:12` · Level 0 · class (internal sealed)

- **What it is**: the small stateful guard a continuous scan session asks "is this decode the code I just handled, still in view?" A camera decodes the code in its frame again and again; without this filter the ADC check-in loop submitted the same code about once a second while the operator held it up (`RepeatScanFilter.cs:3-9`).
- **Depends on**: BCL `System.TimeProvider` only, taken as a primary-constructor parameter (`RepeatScanFilter.cs:11-12`); [`IBarcodeScannerService`](#ibarcodescannerservice) appears only in its doc comment.
- **Concept introduced, a sliding repeat window over the last payload only.** The filter remembers exactly one payload and the timestamp of its last sighting (`RepeatScanFilter.cs:22-23`), and every sighting of that payload restarts the window. So a code held in view is handled once and handled again only after it has been out of view for `RepeatWindow`, not merely `RepeatWindow` after its first sighting (`RepeatScanFilter.cs:7-9`). A different code is handled at once and replaces the remembered one, so the filter never grows and two attendees scanned back to back are both checked in.
  - `[Rubric §29, Resilience & Business Continuity]` assesses whether the system behaves predictably under real-world input. A camera's frame-rate decode stream is noisy input by nature; collapsing it to one submission per presented code keeps a scan loop from hammering the check-in command with duplicates.
  - `[Rubric §15, Best Practices & Code Quality]` assesses idiomatic, testable code. The clock is an injected `TimeProvider` (`TimeProvider.System` outside tests, `RepeatScanFilter.cs:11`), and elapsed time is measured with `GetTimestamp` / `GetElapsedTime` (`RepeatScanFilter.cs:33,36`) rather than wall-clock `DateTime`, so the window is immune to clock changes and the tests drive it with a `FakeTimeProvider` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Media/RepeatScanFilterTests.cs:14`).
- **Walkthrough**
  - `RepeatWindow` (`RepeatScanFilter.cs:20`): `internal static readonly TimeSpan` of 5 seconds. The comment explains the size: long enough to outlast an operator lowering a badge after the outcome shows (about a second plus the outcome dwell), short enough that a deliberate second scan of the same code goes through. It is a constant rather than an option because "it is a property of handheld scanning, not of an app" (`RepeatScanFilter.cs:14-19`).
  - `IsRepeat(string payload)` (`RepeatScanFilter.cs:31`): reads the current timestamp, reports a repeat only when a payload was remembered, the new one is equal under `StringComparison.Ordinal`, and less than `RepeatWindow` has elapsed since its last sighting (`RepeatScanFilter.cs:33-36`). It then records the payload and timestamp unconditionally (`RepeatScanFilter.cs:38-39`), which is what makes the window slide. `true` means skip, `false` means handle (`RepeatScanFilter.cs:30`). The ordinal comparison makes codes that differ only in case different codes, pinned by `CodesDifferingOnlyInCase_AreDifferentCodes` (`RepeatScanFilterTests.cs:72`).
- **Why it's built this way**: the dedupe lives in one internal type so both continuous-scan paths share it: the default interface method on [`IBarcodeScannerService`](#ibarcodescannerservice) and the MAUI session in [`MauiBarcodeScannerService`](#mauibarcodescannerservice). It is `internal` and reaches the MAUI package through `InternalsVisibleTo` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/MMCA.Common.UI.csproj:25`), so it adds nothing to the public API. It holds plain fields and no lock: each session creates its own instance and calls it from one loop. The layer's governing decision is [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html).
- **Where it's used**: constructed once per session by the `ScanContinuouslyAsync` default (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Media/IBarcodeScannerService.cs:64`, consulted at `:75`) and by the MAUI session loop (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Media/MauiBarcodeScannerService.cs:219`, consulted at `:222`), whose `OutcomeDwell` comment cites `RepeatWindow` as the same kind of constant (`MauiBarcodeScannerService.cs:145-151`). Covered by `RepeatScanFilterTests` (`RepeatScanFilterTests.cs:17-72`, six cases including a code held in view staying a repeat past the window from its first sighting at `:49`).

### IBarcodeScannerService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common.UI/Services/Capabilities/Media/IBarcodeScannerService.cs:16` · Level 1 · interface

- **What it is**: opens the device camera to scan a QR code or barcode. `ScanAsync` hands back the first decoded payload, or `null` when the scan did not produce one; `ScanContinuouslyAsync` runs a session that hands each new code to a caller callback until the user or the token ends it.
- **Depends on**: [`RepeatScanFilter`](#repeatscanfilter), used by the continuous-scan default method (`IBarcodeScannerService.cs:64`); otherwise BCL only (`Task`, `CancellationToken`, `Func<string, CancellationToken, Task<string?>>`, `TimeProvider`).
- **Concept introduced, the affordance switch (as opposed to a degraded path).** Most contracts in this
  group have a plausible web story, so their browser adapter does a lesser version of the same thing.
  Camera scanning has none: there is no browser primitive the framework wraps, so web heads keep the
  inert default and the UI *hides the scan affordance entirely* rather than offering a control that
  cannot work. The doc comment names this distinction explicitly, "the affordance switch, not a degraded
  path" (`IBarcodeScannerService.cs:11-13`), and `IsSupported` is the switch components read.
  - `[Rubric §18, UI Architecture]` assesses whether shared components can serve several hosts without
    branching on host type; a capability boolean plus a hidden affordance is that branch expressed as
    data instead of `#if` or host sniffing.
  - `[Rubric §26, Front-End Security]` assesses how untrusted client-side input is handled. The contract
    states the rule in the contract itself: "the scanned payload is untrusted input: validate it before
    acting on it" (`IBarcodeScannerService.cs:14`). A camera can decode any code that is pointed at it,
    so the decoded string is attacker-supplied by construction.
  - `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation. The implementations
    "never throw": a denied camera permission, a cancelled scan, an unsupported head, and a cancelled
    token all collapse to one `null` from the scan, or, for a continuous session, to a session that
    simply ends (`IBarcodeScannerService.cs:6-8`). The one stated exception is an exception thrown by the
    caller's own `onScanned` callback, which the session hands back after closing the camera surface:
    "it is the caller's failure, not the scanner's, and swallowing it would hide the bug"
    (`IBarcodeScannerService.cs:8-11`). The permission is requested before any camera surface opens
    (`IBarcodeScannerService.cs:4-5`), and that request is its own member returning a plain `bool`, so a
    caller that needs to explain *why* scanning did not start asks first instead of trying to read a
    reason out of the scan's `null`.
- **Walkthrough**
  - `IsSupported` (`IBarcodeScannerService.cs:19`): whether camera scanning is available on this head.
    False on web heads and on any native head that did not opt in (see below).
  - `EnsureCameraAccessAsync(CancellationToken = default)` (`IBarcodeScannerService.cs:26`): requests the
    camera permission, prompting if the user has not decided yet, and returns `false` when denied or
    unavailable, "so the caller can explain why scanning did not start, which a `null` from `ScanAsync`
    cannot" (`IBarcodeScannerService.cs:21-25`). It is still a never-throw member: the answer is a
    boolean, not an exception.
  - `ScanAsync(CancellationToken = default)` (`IBarcodeScannerService.cs:32`): opens the camera scanner
    and returns the first decoded payload, or `null` when cancelled, denied, or unavailable
    (`IBarcodeScannerService.cs:28-31`). One call, one payload: the modal "scan one thing" operation.
  - `ScanContinuouslyAsync(Func<string, CancellationToken, Task<string?>> onScanned, CancellationToken = default)`
    (`IBarcodeScannerService.cs:57-59`): scans code after code, handing each payload to `onScanned` and
    awaiting it before the next scan; a payload equal to the one just handed over, seen again within a
    few seconds, is not handed over again, so a code held in view is submitted once
    (`IBarcodeScannerService.cs:34-40`). The callback returns the outcome text to show the operator over
    the camera surface (for example "Checked in") or `null` for nothing
    (`IBarcodeScannerService.cs:41-45`). It is a **default interface method**: the body loops `ScanAsync`
    until it returns `null`, skips repeats through a [`RepeatScanFilter`](#repeatscanfilter) over
    `TimeProvider.System`, and awaits `onScanned` for each new payload (`IBarcodeScannerService.cs:61-79`).
    So an implementation without a continuous surface (the null default included) needs no change, but
    it also has nowhere to show the outcome text, so a caller that needs the outcome seen keeps rendering
    it itself (`IBarcodeScannerService.cs:51-56`). The default deliberately omits `ConfigureAwait(false)`
    so `onScanned` runs on the caller's context, where a Blazor component can update its state
    (`IBarcodeScannerService.cs:63`, `:44-45`). An exception from `onScanned` ends the session and is
    rethrown, except an `OperationCanceledException` once the token is cancelled, which is swallowed as
    the session ending (`IBarcodeScannerService.cs:46-48`, `:81-84`). A `null` callback throws
    `ArgumentNullException` (`IBarcodeScannerService.cs:61`).
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) puts every device capability behind an interface, and
  [ADR-071](https://ivanball.github.io/docs/adr/071-barcode-scanning-and-qr-display.html) covers scanning and QR display. The registration for this one is doubly conservative. The framework default is the inert
  [`NullBarcodeScannerService`](#nullbarcodescannerservice), registered with `TryAddSingleton`
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:80`), and the comment above it records
  that even a MAUI head keeps that default "until it asks for the camera"
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:77-79`). The native adapter arrives only
  through the opt-in `UseCommonBarcodeScanner(...)` builder extension
  (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:114-125`), which registers the ZXing.Net.MAUI
  handlers with `UseBarcodeReader()` and overrides the registration with a factory that builds
  [`MauiBarcodeScannerService`](#mauibarcodescannerservice)
  (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:121-123`). It is deliberately *not* folded into
  `UseMauiDeviceCapabilities` so that "a head that never scans should ship neither the camera handler nor
  a camera permission declaration" (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:96-97`), a
  privacy and store-review consideration as much as a size one. The opt-in takes the scan page's cancel
  and camera-description text as two `Func<string>` delegates
  (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:114-116`), invoked once per scan when the page is
  built so the modal follows the user's in-app language choice rather than the device language that was
  active at startup (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:99-104`). The head still declares
  the platform permission itself (Android CAMERA, iOS NSCameraUsageDescription) and must call the opt-in
  after `AddUIShared` so the plain Add beats the TryAdd default
  (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:107-109`). The continuous-scan member is a default
  method rather than an abstract one so "an implementation without a continuous surface needs no
  change" (`IBarcodeScannerService.cs:54-55`), while the MAUI adapter overrides it to keep one camera page open for the whole session and
  show the outcome text there (`IBarcodeScannerService.cs:54-56`;
  `MMCA.Common.UI.Maui/Capabilities/Media/MauiBarcodeScannerService.cs:117-143`).
- **Where it's used**: implemented by [`MauiBarcodeScannerService`](#mauibarcodescannerservice) (which
  drives [`BarcodeScanPage`](#barcodescanpage) and overrides `ScanContinuouslyAsync`) and the inert
  [`NullBarcodeScannerService`](#nullbarcodescannerservice); consumed by ADC's QR check-in scan page
  ([`CheckInScan`](group-22-engagement-module.md#checkinscan)), which reads `IsSupported` to show the
  camera affordance (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/CheckIns/CheckInScan.razor.cs:46`),
  calls `EnsureCameraAccessAsync` before starting a session (`CheckInScan.razor.cs:215`), and then runs
  one `ScanContinuouslyAsync` session with its own callback (`CheckInScan.razor.cs:221`). The default
  method is pinned by `ContinuousScanDefaultTests`
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Media/ContinuousScanDefaultTests.cs:17-78`:
  loop until `null`, a repeat handed over once, a callback exception reaching the caller, cancellation
  during the callback ending quietly, and a `null` callback throwing).

### IMediaPickerService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common.UI/Services/Capabilities/Media/IMediaPickerService.cs:9` · Level 1 · interface

- **What it is**: picks or captures a photo on native heads (avatar upload), returning [PickedMedia](#pickedmedia) or `null` (`IMediaPickerService.cs:3-8`). Implementations own the photo-library and camera permission flow and never throw.
- **Depends on**: [PickedMedia](#pickedmedia), its result type; `System.Threading.CancellationToken`.
- **Concept introduced**: the clearest statement of the layer's **affordance switch, not degraded path** idea. Web heads keep the null default and render a plain `InputFile` instead, and the doc comment names this "the affordance switch, not a degraded path" (`IMediaPickerService.cs:6-7`): the browser does not attempt a broken native picker, it presents a different control that works.
  - `[Rubric §18, UI Architecture]` §18 assesses host-agnostic componentization. A shared avatar component branches on `IsSupported` between the native picker and `InputFile`, keeping one component tree across heads.
- **Walkthrough**: three members.
  - `IsSupported` (`IMediaPickerService.cs:12`): whether native photo picking is available on this head.
  - `PickPhotoAsync(CancellationToken)` (`:15`): opens the photo picker; returns `null` when cancelled or unavailable.
  - `CapturePhotoAsync(CancellationToken)` (`:18`): opens the camera; returns `null` when cancelled, denied, or unavailable.
- **Why it's built this way**: media picking is native-only, so it hides behind a platform-free contract with an inert default and a MAUI override ([ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html) for media picking, [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) for the layer).
- **Where it's used**: registered with the [NullMediaPickerService](#nullmediapickerservice) default (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:75`), overridden by [MauiMediaPickerService](#mauimediapickerservice); consumed by the shared avatar-upload UI, which disposes the returned [PickedMedia](#pickedmedia) stream after upload.

### NullSpeechToTextService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Media/NullSpeechToTextService.cs:6` · Level 1 · class (sealed)

- **What it is**: the default [`ISpeechToTextService`](#ispeechtotextservice): no recognizer, so components hide the microphone (`NullSpeechToTextService.cs:5`).
- **Depends on**: [`ISpeechToTextService`](#ispeechtotextservice); externals `System.Globalization.CultureInfo` (`NullSpeechToTextService.cs:1`) and BCL `IProgress<T>`.
- **Concept**: the fallback for a *streaming* contract. `ListenAsync` takes an `IProgress<string>?` for interim transcripts alongside the final text it returns. The null implementation simply never invokes the progress reporter and returns `null`, so a caller bound to partial results receives nothing at all rather than an empty-string flicker, and the final `null` reads as "nothing was recognized".
  - `[Rubric §21, Accessibility]` assesses alternative input paths. Voice entry is an accessibility affordance, and this default is where it is absent, which is why `IsSupported` exists to hide the microphone rather than leaving a dead button on the form.
- **Walkthrough**
  - `IsSupported` (`NullSpeechToTextService.cs:9`): constant `false`.
  - `ListenAsync(CultureInfo culture, IProgress<string>? partialResults, CancellationToken)` (`NullSpeechToTextService.cs:12-16`): returns `Task.FromResult<string?>(null)`, ignoring the requested recognition culture and never calling back into `partialResults`.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Speech recognition is a platform service with a microphone permission attached, so an unavailable recognizer must be an ordinary, prompt-free `null` rather than an exception a form has to handle.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`DependencyInjection.cs:56`); [`MauiSpeechToTextService`](#mauispeechtotextservice) is the native override (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:80`). ADC registers it explicitly in a bUnit test so the live-channel page renders without a recognizer (`MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Pages/LiveChannelJoinTests.cs:62-63`), and [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) pins the `null` result (`CapabilityFallbackTests.cs:155-156`).

### NullTextToSpeechService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Media/NullTextToSpeechService.cs:4` · Level 1 · class (sealed)

- **What it is**: the default [`ITextToSpeechService`](#itexttospeechservice): no synthesizer, so components hide the affordance (`NullTextToSpeechService.cs:3`).
- **Depends on**: [`ITextToSpeechService`](#itexttospeechservice); BCL `Task`.
- **Concept**: the read-aloud counterpart to [`NullSpeechToTextService`](#nullspeechtotextservice), and the one place in this unit where a *stop* operation has to stay safe. `StopAsync` completes normally even though nothing was ever speaking, because the caller's teardown path (a component disposing while audio might be playing) must not need to know whether playback ever started.
  - `[Rubric §21, Accessibility]` assesses alternative output paths. Read-aloud is distinct from the screen-reader channel behind [`IAccessibilityAnnouncer`](#iaccessibilityannouncer): this one is user-invoked content playback, and it is simply absent on hosts that keep this default.
- **Walkthrough**
  - `IsSupported` (`NullTextToSpeechService.cs:7`): constant `false`.
  - `SpeakAsync(string text, CancellationToken)` (`NullTextToSpeechService.cs:10`): `Task.CompletedTask`, discarding the text.
  - `StopAsync()` (`NullTextToSpeechService.cs:13`): `Task.CompletedTask`. It takes no cancellation token, matching the contract: stopping is itself the cancellation.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Synthesis is a platform service with no framework-wired browser equivalent, and the affordance is an enhancement, so the inert default costs the feature nothing but the button.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`DependencyInjection.cs:50`); [`MauiTextToSpeechService`](#mauitexttospeechservice) is the native override (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:73`). [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) asserts `IsSupported` is false and that both calls are non-throwing (`CapabilityFallbackTests.cs:158`, `:153-154`).

### NullBarcodeScannerService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Media/NullBarcodeScannerService.cs:9` · Level 1 · class (sealed)

- **What it is**: the no-op camera scanner for [`IBarcodeScannerService`](#ibarcodescannerservice). Browsers have no shared camera-scanning primitive the framework can rely on, so web heads keep this default and simply hide the scan button, and the native override ships in `MMCA.Common.UI.Maui` as an opt-in (`NullBarcodeScannerService.cs:3-8`).
- **Depends on**: [`IBarcodeScannerService`](#ibarcodescannerservice); BCL `Task`.
- **Concept introduced, the default that survives even on the capable host.** Most fallbacks in this unit are replaced automatically on the head that can do the job. This one is not: `UseMauiDeviceCapabilities()` deliberately leaves it alone (no `IBarcodeScannerService` registration appears in `MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:53-111`), and a MAUI head keeps this null scanner until it separately calls `UseCommonBarcodeScanner()` (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/HostingDependencyInjection.cs:114-123`), because pulling in the camera adapter also means shipping a camera permission declaration (`HostingDependencyInjection.cs:96-97`). "Unsupported" here therefore encodes two different situations behind one flag: the platform cannot scan, or the app chose not to.
  - `[Rubric §22, Responsive / Cross-Browser]` assesses graceful degradation across heads. The `IsSupported` flag is what lets one shared page render a scan button on a phone and omit it in a browser without host detection.
  - `[Rubric §11, Security]` assesses least-privilege posture. Keeping the camera adapter opt-in means an app that never scans requests no camera permission at all.
- **Walkthrough**
  - `IsSupported` (`NullBarcodeScannerService.cs:12`): constant `false`; components hide the affordance.
  - `EnsureCameraAccessAsync(CancellationToken)` (`NullBarcodeScannerService.cs:15-16`): returns `Task.FromResult(false)` without prompting, so a caller that asks for access before scanning gets the same "no camera" answer as one that checked `IsSupported`.
  - `ScanAsync(CancellationToken)` (`NullBarcodeScannerService.cs:19-20`): returns `Task.FromResult<string?>(null)`, ignoring the token. That is deliberate and pinned by a test: even a pre-cancelled token must come back as a plain `null` rather than an `OperationCanceledException`, because the contract is that the scan affordance is simply absent, not that a scan was interrupted (`CapabilityFallbackTests.cs:140-145`).
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). A cancelled-token exception would force every caller into a `try`/`catch` for a case that is not an error, so the null result carries both "no camera" and "no scan happened" uniformly.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:80`), under its own explanatory comment (`DependencyInjection.cs:77-79`); the opt-in native override is [`MauiBarcodeScannerService`](#mauibarcodescannerservice). Covered in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup), which pins all three members: `IsSupported` false, `EnsureCameraAccessAsync` false, and `ScanAsync` null even on a cancelled token (`CapabilityFallbackTests.cs:131-146`).

### NullMediaPickerService

> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common.UI/Services/Capabilities/Media/NullMediaPickerService.cs:7` · Level 2 · class (sealed)

- **What it is** - the no-op default for [`IMediaPickerService`](#imediapickerservice) (avatar photo pick and capture). It reports the native picker unavailable and returns `null` from both operations, which for web heads means "render a plain `InputFile` instead," not a degraded experience (`NullMediaPickerService.cs:3-6`).
- **Depends on** - implements [`IMediaPickerService`](#imediapickerservice); returns [`PickedMedia`](#pickedmedia)`?`. Same null-object shape as the siblings above.
- **Concept introduced - the affordance switch, not a degraded path.** Unlike geocoding, which simply vanishes when unsupported, media picking has a full web alternative: the browser's own file input. So `IsSupported == false` here does not mean "you cannot upload a photo," it means "do not draw the *native* picker button; draw the standard file input instead." The contract itself says so in as many words (`MMCA.Common.UI/Services/Capabilities/Media/IMediaPickerService.cs:6-7`), and the null default's only job is to signal that switch. Same [Rubric §2 - Design Patterns] and [Rubric §1 - SOLID] framing as [`NullGeocodingService`](#nullgeocodingservice); additionally [Rubric §18 - UI Architecture], which assesses how cleanly presentation concerns are separated, is visible here because the choice between native picker and file input is driven by a resolved capability rather than by host-detection code inside the component.
- **Walkthrough** - `sealed class` (`NullMediaPickerService.cs:7`). `IsSupported => false` (`NullMediaPickerService.cs:10`). `PickPhotoAsync` (`NullMediaPickerService.cs:13-14`) and `CapturePhotoAsync` (`NullMediaPickerService.cs:17-18`) both return `Task.FromResult<PickedMedia?>(null)`. Returning `null` rather than an empty [`PickedMedia`](#pickedmedia) matters for ownership: [`PickedMedia`](#pickedmedia) is `IDisposable` and owns a `Stream` the caller must dispose after upload (`MMCA.Common.UI/Services/Capabilities/Media/IMediaPickerService.cs:21-22,29,41`), so a fallback that handed back an instance would be handing back a disposal obligation for nothing.
- **Why it's built this way** - [ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html) (managed file storage and avatars), cited directly in the class summary (`NullMediaPickerService.cs:4`). Web avatar upload rides on the browser file input, so the native picker abstraction exists only to give MAUI heads a camera and photo-library flow; making the default inert keeps the shared avatar surface host-agnostic.
- **Where it's used** - registered by `AddDeviceCapabilityDefaults` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:75`); overridden by [`MauiMediaPickerService`](#mauimediapickerservice) on native heads (`MMCA.Common.UI.Maui/DependencyInjection.cs:99`). ADC's profile page is the worked consumer: it injects the contract (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/Pages/Users/Profile/Profile.razor.cs:25`), routes its pick and capture actions through it (`Profile.razor.cs:109,111`), and gates the native buttons on `MediaPicker.IsSupported`, falling through to an `InputFile` element when the default is resolved (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/Pages/Users/Profile/Profile.razor:23,47,60`). Web and Server heads keep this default.

### LocalNotificationRequest
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Notifications` · `MMCA.Common.UI/Services/Capabilities/Notifications/LocalNotificationRequest.cs:17` · Level 0 · record

- **What it is**: the framework-owned value type describing one scheduled local (on-device) notification, the payload passed to [ILocalNotificationService](#ilocalnotificationservice) (`LocalNotificationRequest.cs:5-8`). It plays the same role for notifications that [GeoPoint](#geopoint), [PickedMedia](#pickedmedia), and [PushDeviceToken](#pushdevicetoken) play for their capabilities: it keeps a platform type out of the shared contract.
- **Depends on**: nothing first-party; positional parameters of `int`, `string`, and `System.DateTimeOffset` only.
- **Concept introduced**: the **stable-id-as-idempotency-key** convention for on-device scheduling. The `Id` must be stable per logical subject (a hash of a session id, for example) so that rescheduling replaces rather than duplicates the pending entry (`LocalNotificationRequest.cs:6-7`, `:7`). It is the local, offline analogue of the server-side idempotency key.
  - `[Rubric §9, API & Contract Design]` §9 assesses well-shaped contracts. This is a small, documented `sealed record` whose XML comments pin the meaning of every field: id stability, past-dated delivery being ignored, the optional deep-link route.
- **Walkthrough**: a single positional `sealed record` (`LocalNotificationRequest.cs:17-22`) with five members.
  - `Id` (`:16`, documented at `:7`): the stable platform notification id; scheduling the same id replaces the pending entry.
  - `Title` / `Body` (`:17-18`, documented at `:8-9`): already localized by the caller, the record does no i18n itself.
  - `DeliverAt` (`:19`, documented at `:10`): absolute delivery time; requests in the past are ignored.
  - `DeepLinkRoute` (`:20`, documented at `:11-14`): an optional app-relative route (for example `/conference/sessions/42`) published to [IDeepLinkDispatcher](#ideeplinkdispatcher) when the user taps the notification, which is how a reminder wires back into Blazor routing.
- **Why it's built this way**: a `record` gives value equality and immutability for free, and keeping it in the shared UI layer means the notification-scheduling contract never references a platform notification builder ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: the parameter of `ILocalNotificationService.ScheduleAsync` (`MMCA.Common.UI/Services/Capabilities/Notifications/ILocalNotificationService.cs:22`); [MauiLocalNotificationService](#mauilocalnotificationservice) translates it into a native scheduled notification.
- **Caveats / not-in-source**: the record documents that past-dated requests are ignored, but that enforcement lives in the platform implementation, not in this record. On MAUI it is an early return in `ScheduleAsync` for any `DeliverAt` at or before now (`MMCA.Common.UI.Maui/Capabilities/Notifications/MauiLocalNotificationService.cs:46-49`).

### PushDeviceToken
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Notifications` · `MMCA.Common.UI/Services/Capabilities/Notifications/IPushDeviceTokenProvider.cs:19` · Level 0 · record

- **What it is**: a platform push handle, the wire platform value plus the device token, returned by [IPushDeviceTokenProvider](#ipushdevicetokenprovider) (`IPushDeviceTokenProvider.cs:16-19`). It is the framework-owned value type that keeps FCM and APNs specifics out of the shared registration pipeline.
- **Depends on**: nothing first-party; two `string` positional parameters.
- **Concept introduced**: nothing new structurally, it is one more shared-UI value record like [GeoPoint](#geopoint) and [LocalNotificationRequest](#localnotificationrequest). What is worth noting is the deliberately narrow wire vocabulary: `Platform` is documented as one of `fcmv1` or `apns` (`IPushDeviceTokenProvider.cs:17`), so the whole push path speaks two stable string values rather than a platform enum that would have to be versioned across the wire.
  - `[Rubric §9, API & Contract Design]` §9 assesses contract clarity. The record pins the two-field push handle shape and documents the exact meaning of each field.
- **Walkthrough**: a two-field `sealed record` (`IPushDeviceTokenProvider.cs:19`).
  - `Platform` (documented at `:17`): the wire platform value, `fcmv1` or `apns`.
  - `Token` (documented at `:18`): the FCM registration token or the APNs device token.
- **Why it's built this way**: modeling the handle as a shared record means the registration pipeline ([IPushRegistrationService](#ipushregistrationservice) and the notification module) never references a Firebase or APNs type; the credentialed provider lives at the app edge ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)).
- **Where it's used**: the return type of `IPushDeviceTokenProvider.GetTokenAsync` (`MMCA.Common.UI/Services/Capabilities/Notifications/IPushDeviceTokenProvider.cs:13`); [MauiPushRegistrationService](#mauipushregistrationservice) forwards it to the backend.

### IPushRegistrationService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Notifications` · `MMCA.Common.UI/Services/Capabilities/Notifications/IPushRegistrationService.cs:10` · Level 0 · interface

- **What it is**: client-side orchestration of native push device registration: obtains the platform
  token from [`IPushDeviceTokenProvider`](#ipushdevicetokenprovider) and syncs it to the server's
  Devices endpoint.
- **Depends on**: [`IPushDeviceTokenProvider`](#ipushdevicetokenprovider) (named by the doc comment as
  the token source the implementations wrap, `IPushRegistrationService.cs:4-5`).
- **Concept, native push registration lifecycle.** `[Rubric §6, CQRS & Event-Driven]` (the push channel
  is a delivery leg for notifications) and `[Rubric §18, UI Architecture]`. This is the client leg of
  native push delivery ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)): hosts call `RegisterAsync` after sign-in and on resume, and
  `UnregisterAsync` *before* sign-out clears the tokens, because the delete call is authenticated
  (`IPushRegistrationService.cs:6-8`). The default implementation is a no-op on web heads
  (`IPushRegistrationService.cs:8`).
- **Walkthrough**
  - `IsSupported` (`IPushRegistrationService.cs:13`): whether this head can register for native push at
    all (native heads only).
  - `RegisterAsync(CancellationToken = default)` (`IPushRegistrationService.cs:20`): registers or
    refreshes this device's installation; best-effort and safe to call repeatedly; returns `false` when
    no platform token is available (unsupported head, missing credentials, permission denied) or the
    sync failed (`IPushRegistrationService.cs:16-18`).
  - `UnregisterAsync(CancellationToken = default)` (`IPushRegistrationService.cs:23`): removes the
    installation, best-effort, called while still authenticated (`IPushRegistrationService.cs:22`).
- **Why it's built this way**: ordering `UnregisterAsync` before token clearing is load-bearing: the
  server delete call is authenticated, so it must run while the credentials still exist; the
  idempotent, safe-to-repeat `RegisterAsync` tolerates the resume-driven re-calls ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)).
- **Where it's used**: implemented by [`MauiPushRegistrationService`](#mauipushregistrationservice)
  (over [`IPushDeviceTokenProvider`](#ipushdevicetokenprovider)) and the no-op
  [`NullPushRegistrationService`](#nullpushregistrationservice). Both this contract and its token
  provider default to inert (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:67-68`), and
  the comment above them records the split: `MMCA.Common.UI.Maui` overrides the registration service
  while the app overrides the token provider once real FCM/APNs credentials exist, so until then even
  native heads stay registered-but-tokenless
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:64-66`). Driven by the head apps'
  sign-in and sign-out lifecycle and syncing to the server's Devices endpoint ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)).

### ILocalNotificationService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Notifications` · `MMCA.Common.UI/Services/Capabilities/Notifications/ILocalNotificationService.cs:10` · Level 1 · interface

- **What it is**: schedules on-device notifications (session reminders) with no backend involvement (`ILocalNotificationService.cs:3-9`). It consumes [LocalNotificationRequest](#localnotificationrequest) and is a native-only capability.
- **Depends on**: [LocalNotificationRequest](#localnotificationrequest), its schedule payload; `System.Threading.CancellationToken` and `IReadOnlyCollection<int>` otherwise.
- **Concept introduced**: the **own-the-permission-flow, never-throw-on-denial** discipline, made explicit here. Implementations own the platform permission flow (Android 13+ `POST_NOTIFICATIONS`, iOS notification authorization) and never throw on denial: scheduling simply becomes a no-op until permission is granted (`ILocalNotificationService.cs:6-9`, `:21`). This is distinct from the pure `IsSupported` gate, because a supported platform can still be un-permissioned, and the contract makes that state safe.
  - `[Rubric §26, Front-End Security]` §26 assesses permission-gated features. Notification permission is requested explicitly and its absence degrades to a silent no-op.
  - `[Rubric §24, Forms / Validation / UX Safety]` §24 assesses safe state transitions. Rescheduling by stable id (replace, not duplicate) prevents notification spam from repeated schedules.
- **Walkthrough**: five members.
  - `IsSupported` (`ILocalNotificationService.cs:13`): whether this platform can schedule local notifications.
  - `RequestPermissionAsync(CancellationToken)` (`:19`): ensures permission, prompting if the platform requires consent and it is undecided, and returns whether notifications are currently permitted.
  - `ScheduleAsync(LocalNotificationRequest, CancellationToken)` (`:22`): schedules, or replaces by id, a pending notification; a no-op without permission.
  - `CancelAsync(IReadOnlyCollection<int>, CancellationToken)` (`:25`): cancels pending notifications by id; unknown ids are ignored.
  - `CancelAllAsync(CancellationToken)` (`:28`): cancels every pending notification scheduled by this app.
- **Why it's built this way**: on-device reminders need no server, so they are a pure native capability behind a platform-free interface with an inert default for web and server heads ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: registered with the [NullLocalNotificationService](#nulllocalnotificationservice) default (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:51`); [MauiLocalNotificationService](#mauilocalnotificationservice) implements real scheduling. The route from a tapped notification flows into [IDeepLinkDispatcher](#ideeplinkdispatcher) via the request's `DeepLinkRoute`, published by the package bootstrap rather than by the service itself (`MMCA.Common.UI.Maui/Capabilities/Notifications/MauiLocalNotificationService.cs:13`).

### IPushDeviceTokenProvider
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Notifications` · `MMCA.Common.UI/Services/Capabilities/Notifications/IPushDeviceTokenProvider.cs:10` · Level 1 · interface

- **What it is**: supplies the platform push handle for this device, returning [PushDeviceToken](#pushdevicetoken) or `null` (`IPushDeviceTokenProvider.cs:3-9`). Apps plug in their credentialed implementation: a Firebase messaging token on Android, an APNs device token on iOS.
- **Depends on**: [PushDeviceToken](#pushdevicetoken), its return shape; `System.Threading.CancellationToken`.
- **Concept introduced**: the **inert-until-credentialed** default. The out-of-box default returns `null`, which keeps the whole registration pipeline inert until real push credentials exist (`IPushDeviceTokenProvider.cs:6-9`). Even a native MAUI head stays registered-but-tokenless until the app supplies a credentialed provider, which is stated again at the registration site (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:64-66`), so no half-wired push path ships by accident.
  - `[Rubric §26, Front-End Security]` §26 assesses credential handling. Push credentials are an app-owned edge concern; the framework contract carries no keys and stays inert without them.
- **Walkthrough**: one member.
  - `GetTokenAsync(CancellationToken)` (`IPushDeviceTokenProvider.cs:13`): the current platform token, or `null` when unavailable. Implementations request notification permission as needed and never throw (`:7-8`).
- **Why it's built this way**: separating the token provider (app-owned, credentialed) from the registration service (framework-owned) means the framework ships a complete push pipeline that stays dormant until an app drops in real FCM or APNs credentials ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)).
- **Where it's used**: registered with the [NullPushDeviceTokenProvider](#nullpushdevicetokenprovider) default (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:68`); the `MMCA.Common.UI.Maui` package ships FCM and APNs providers an app can opt into, and [IPushRegistrationService](#ipushregistrationservice) forwards the token to the backend.

### MauiAccessibilityAnnouncer

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Accessibility` · `MMCA.Common.UI.Maui/Capabilities/Accessibility/MauiAccessibilityAnnouncer.cs:9` · Level 1 · class (sealed)

- **What it is**: the MAUI-native adapter for [IAccessibilityAnnouncer](#iaccessibilityannouncer), pushing a spoken announcement to the platform screen reader (TalkBack, VoiceOver, Narrator) through `SemanticScreenReader.Default` (`MMCA.Common.UI.Maui/Capabilities/Accessibility/MauiAccessibilityAnnouncer.cs:5-8`).
- **Depends on**: [IAccessibilityAnnouncer](#iaccessibilityannouncer) (the contract it implements); MAUI Essentials `SemanticScreenReader`; BCL `Task` and `FeatureNotSupportedException`.
- **Concept introduced**: this is the first of the fifteen MAUI adapters in this unit, so the shared shape is worth stating once. Each class implements exactly one narrow capability interface (defined in `MMCA.Common.UI.Services.Capabilities`, so shared components can depend on it from any head), wraps exactly one platform API, and is selected at DI composition time for the native head only. The adapter never branches on "which host am I": the container already answered that question.
  - `[Rubric §21, Accessibility]` §21 assesses whether non-visual users receive the same information sighted users get. This adapter routes announcements through the OS assistive layer rather than a visual-only toast, and is a deliberate silent no-op when no screen-reader integration exists.
  - `[Rubric §2, Design Patterns]` §2 assesses deliberate pattern use. Adapter plus Null Object is the pairing repeated across this entire capability family: a real platform adapter on the native head, an inert sibling everywhere else.
- **Walkthrough**: one member. `AnnounceAsync(string message, CancellationToken cancellationToken = default)` (`MauiAccessibilityAnnouncer.cs:12`) calls the synchronous `SemanticScreenReader.Default.Announce(message)` (`:16`), catches `FeatureNotSupportedException` and drops the announcement when the platform has no screen-reader integration (`:18-21`), and returns `Task.CompletedTask` (`:23`). The platform API is fire-and-forget and synchronous, so the async signature is satisfied with an already-completed task rather than an offloaded call.
- **Why it's built this way**: swallowing the not-supported exception keeps call sites unconditional, so no component ever has to ask whether a screen reader is present before describing a change. Returning a completed task avoids a needless thread hop for what is a synchronous OS call.
- **Where it's used**: registered as a singleton `IAccessibilityAnnouncer` by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:59`), which the head reaches through `UseMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:30-43`). Its siblings on the other heads are [BrowserAccessibilityAnnouncer](#browseraccessibilityannouncer) and the TryAdd default [NullAccessibilityAnnouncer](#nullaccessibilityannouncer) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:50`); consumers are live-update components announcing changes a sighted user perceives only visually.

### MauiBatteryStatusService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.DeviceStatus` · `MMCA.Common.UI.Maui/Capabilities/DeviceStatus/MauiBatteryStatusService.cs:9` · Level 1 · class (sealed partial, `IDisposable`)

- **What it is**: the MAUI adapter for [IBatteryStatusService](#ibatterystatusservice), reporting the OS energy-saver state and re-raising the platform's change event over `Battery.Default` (`MMCA.Common.UI.Maui/Capabilities/DeviceStatus/MauiBatteryStatusService.cs:5-7`).
- **Depends on**: [IBatteryStatusService](#ibatterystatusservice); MAUI Essentials `Battery`, `EnergySaverStatus` and `EnergySaverStatusChangedEventArgs`; BCL `IDisposable` and `EventHandler`.
- **Concept introduced**: the property-plus-change-event capability shape meets a subscription-lifetime concern. This is a singleton that hooks a *static* platform event in its constructor, so it must unhook in `Dispose` or it pins itself for the life of the process.
  - `[Rubric §12, Performance & Scalability]` and `[Rubric §23, Front-End Performance]` both assess whether the client adapts its workload to device constraints. Exposing the energy-saver flag lets live features throttle polling or decline to auto-join real-time channels when the OS says the device is conserving power.
- **Walkthrough**
  - The constructor (`MauiBatteryStatusService.cs:12-13`) subscribes `OnEnergySaverStatusChanged` to `Battery.Default.EnergySaverStatusChanged`, so the instance observes transitions for its whole lifetime.
  - `EnergySaverChanged` (`MauiBatteryStatusService.cs:16`): the contract's argument-free event, re-raised from the platform handler.
  - `IsEnergySaverOn` (`MauiBatteryStatusService.cs:19`): reads `Battery.Default.EnergySaverStatus == EnergySaverStatus.On` on every access, so subscribers re-read the live value instead of trusting stale event args.
  - `Dispose()` (`MauiBatteryStatusService.cs:22`): unsubscribes from the platform event.
  - `OnEnergySaverStatusChanged(...)` (`MauiBatteryStatusService.cs:24-25`): forwards the platform notification as `EnergySaverChanged` with `EventArgs.Empty`.
- **Why it's built this way**: subscribe-in-constructor and unsubscribe-in-`Dispose` is the correct lifetime for a DI singleton holding a handler on a process-lifetime static. Re-reading the property rather than caching the args keeps one source of truth for the current state, which matters because a subscriber may handle the event after another transition has already occurred.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:65`); its fallback sibling is [NullBatteryStatusService](#nullbatterystatusservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:54`). Consumed by live and real-time components deciding whether to auto-join channels.

### MauiBiometricAuthenticator

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Auth` · `MMCA.Common.UI.Maui/Capabilities/Auth/MauiBiometricAuthenticator.cs:13` · Level 1 · class (sealed)

- **What it is**: the platform-direct adapter for [IBiometricAuthenticator](#ibiometricauthenticator) ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) Wave 4), driving the AndroidX `BiometricPrompt` on Android, `LAContext` on iOS and Mac Catalyst, and reporting unavailable on Windows (`MMCA.Common.UI.Maui/Capabilities/Auth/MauiBiometricAuthenticator.cs:5-12`).
- **Depends on**: [IBiometricAuthenticator](#ibiometricauthenticator); per-platform SDKs behind compilation symbols (AndroidX `BiometricManager`, `BiometricPrompt` and `FragmentActivity`; `LocalAuthentication.LAContext`); BCL `TaskCompletionSource<T>` and MAUI `MainThread`.
- **Concept introduced**: *fail-closed boolean auth gating implemented with `#if` partitioning*. Unlike every other adapter here, this class is not one implementation over a cross-platform Essentials API: the body is split three ways so each head compiles only its own SDK. The contract stays two methods regardless.
  - `[Rubric §11, Security]` and `[Rubric §26, Front-End Security]` assess whether client-side auth degrades safely. Every negative outcome (cancel, lockout, error, an unsupported head) collapses to `false`, so callers fall back to credential login and never to a weaker path.
  - `[Rubric §22, Responsive/Cross-Browser]` in its device-platform sense: the compile-time partition is what keeps a Windows build from referencing AndroidX types at all.
- **Walkthrough**
  - Android (`MauiBiometricAuthenticator.cs:15-69`): `AllowedAuthenticators` combines `BiometricWeak | DeviceCredential` (`:16-18`), so a device PIN or pattern satisfies the prompt when no biometric is enrolled. `IsAvailableAsync` (`:21`) maps `BiometricManager.CanAuthenticate` against those authenticators to `BiometricSuccess` (`:23-25`). `AuthenticateAsync` (`:29`) requires the current activity to be a `FragmentActivity` and returns `false` otherwise (`:31-34`), builds a `TaskCompletionSource<bool>` with `RunContinuationsAsynchronously` (`:36`), and on the main thread (`:38`) resolves the main executor, resolving `false` if it is null (`:40-45`), then shows a `BiometricPrompt` titled with `reason` and restricted to the same authenticators (`:47-52`). Cancellation is registered to resolve `false` (`:55`) before awaiting the completion (`:56`). The nested `AuthenticationCallback` (`:59-69`) sets `true` on success (`:62-63`) and `false` on error (`:65-66`), and deliberately does **not** complete on `OnAuthenticationFailed`, because a single bad attempt leaves the prompt up (`:68`).
  - iOS and Mac Catalyst (`MauiBiometricAuthenticator.cs:70-92`): both methods create a `using` `LAContext` and work against `LAPolicy.DeviceOwnerAuthentication` (Face ID or Touch ID with passcode fallback). `IsAvailableAsync` returns `CanEvaluatePolicy` (`:74-76`); `AuthenticateAsync` re-checks it, returns `false` when it fails (`:83-86`), and otherwise returns the `success` half of the policy evaluation tuple (`:88-91`).
  - Every other head, Windows included (`MauiBiometricAuthenticator.cs:93-101`): both methods return `Task.FromResult(false)`, because the unpackaged WinUI head cannot present `UserConsentVerifier` (`:9-10`).
- **Why it's built this way**: folding every non-success into `false` forbids a partial-success path at the call site. Allowing device credentials alongside biometrics means a user with no enrolled biometric can still pass the app lock instead of being locked out of the feature. Not completing on a single failed attempt matches the platform prompt's own retry loop, which stays on screen until the user succeeds, cancels, or is locked out.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:79`); the inert fallback is [NullBiometricAuthenticator](#nullbiometricauthenticator) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:55`). Consumed by the stored-token auto-login app-lock gate, whose opt-in is persisted under a key from [DevicePreferenceKeys](#devicepreferencekeys).
- **Caveats / not-in-source**: the token store and the auto-login flow live in the head apps and the Identity layer. This class only answers "is the enrolled device owner present right now".

### MauiConnectivityStatusService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.DeviceStatus` · `MMCA.Common.UI.Maui/Capabilities/DeviceStatus/MauiConnectivityStatusService.cs:11` · Level 1 · class (sealed partial, `IDisposable`)

- **What it is**: the MAUI adapter for [IConnectivityStatusService](#iconnectivitystatusservice), reporting network access and re-raising the change event over `Connectivity.Current` (`MMCA.Common.UI.Maui/Capabilities/DeviceStatus/MauiConnectivityStatusService.cs:5-10`).
- **Depends on**: [IConnectivityStatusService](#iconnectivitystatusservice); MAUI Essentials `Connectivity`, `NetworkAccess` and `ConnectivityChangedEventArgs`; BCL `IDisposable` and `ValueTask`.
- **Concept introduced**: offline-awareness at the UI edge, with the same singleton subscription lifetime [MauiBatteryStatusService](#mauibatterystatusservice) established.
  - `[Rubric §29, Resilience & Business Continuity]` §29 assesses graceful degradation when a dependency is unreachable. The offline banner and the request-skipping guards both read from this one flag, so degradation is decided in one place rather than per call site.
- **Walkthrough**
  - The constructor (`MauiConnectivityStatusService.cs:14-15`) subscribes `OnPlatformConnectivityChanged` to `Connectivity.Current.ConnectivityChanged`.
  - `ConnectivityChanged` (`MauiConnectivityStatusService.cs:18`): the contract event.
  - `IsOnline` (`MauiConnectivityStatusService.cs:21`): `Connectivity.Current.NetworkAccess == NetworkAccess.Internet`. This is the load-bearing detail: captive-portal ("constrained") access counts as offline, because the API gateway is unreachable there, which is exactly what the offline banner should say (`:6-9`).
  - `InitializeAsync(CancellationToken = default)` (`MauiConnectivityStatusService.cs:24`): returns `ValueTask.CompletedTask`. The native adapter subscribes in its constructor and needs no post-render listener setup, unlike the browser adapter that the contract's initialize method exists for.
  - `Dispose()` (`MauiConnectivityStatusService.cs:27`): unsubscribes. `OnPlatformConnectivityChanged` (`:29-30`) forwards the event.
- **Why it's built this way**: mapping only full `Internet` access to online (rather than "some network exists") makes the banner honest about gateway reachability. The no-op `InitializeAsync` keeps the always-ready native adapter allocation-free while still satisfying a contract shaped by the browser's needs.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:64`); siblings are [BrowserConnectivityStatusService](#browserconnectivitystatusservice) and the shared default [AlwaysOnlineConnectivityStatusService](#alwaysonlineconnectivitystatusservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:42`). Consumed by the offline banner and request-skipping guards.

### MauiFormFactor

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities` · `MMCA.Common.UI.Maui/Capabilities/MauiFormFactor.cs:12` · Level 1 · class (sealed)

- **What it is**: the MAUI implementation of [IFormFactor](#iformfactor), reporting the actual device idiom and platform through `DeviceInfo` (`MMCA.Common.UI.Maui/Capabilities/MauiFormFactor.cs:5-11`).
- **Depends on**: [IFormFactor](#iformfactor), which lives in `MMCA.Common.UI.Services` rather than the `Capabilities` namespace (`MauiFormFactor.cs:1`); MAUI Essentials `DeviceInfo`.
- **Concept introduced**: nothing new. This implements the older [IFormFactor](#iformfactor) contract rather than a `Capabilities` interface, but it follows the same per-host adapter idea the rest of this unit uses.
  - `[Rubric §22, Responsive/Cross-Browser]` §22 assesses whether the UI adapts across device classes. This class supplies the native head's *real* idiom, where the [WebFormFactor](#webformfactor) and [WasmFormFactor](#wasmformfactor) siblings can only report a web-derived answer.
- **Walkthrough**: two members, both expression-bodied.
  - `GetFormFactor()` (`MauiFormFactor.cs:15`): `DeviceInfo.Idiom.ToString()`, which yields Phone, Tablet or Desktop.
  - `GetPlatform()` (`MauiFormFactor.cs:18`): `DeviceInfo.Platform.ToString() + " - " + DeviceInfo.VersionString`, for example Android, iOS, Windows or macOS with a version.
- **Why it's built this way**: the class was hoisted out of the app MAUI heads because it carries no app-specific state, so all native heads share one implementation instead of copy-pasting two one-line methods (`MauiFormFactor.cs:7-10`).
- **Where it's used**: registered as a singleton `IFormFactor` by `AddMauiFormFactor()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:161-162`), which is deliberately kept separate from `AddMauiDeviceCapabilities()` so heads that still register their own form factor keep last-registration-wins control (`MMCA.Common.UI.Maui/DependencyInjection.cs:155-160`). ADC's MAUI head calls it directly (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs:182`), and layout and responsive components consume it.

### MauiHapticFeedbackService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.DeviceStatus` · `MMCA.Common.UI.Maui/Capabilities/DeviceStatus/MauiHapticFeedbackService.cs:11` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [IHapticFeedbackService](#ihapticfeedbackservice), firing tactile feedback over `HapticFeedback.Default` and `Vibration.Default` (`MMCA.Common.UI.Maui/Capabilities/DeviceStatus/MauiHapticFeedbackService.cs:5-10`).
- **Depends on**: [IHapticFeedbackService](#ihapticfeedbackservice); MAUI Essentials `HapticFeedback`, `HapticFeedbackType`, `Vibration` and `PermissionException`; BCL `TimeSpan` and `OperatingSystem`.
- **Concept introduced**: *decoration, not behavior*. This is the one capability whose methods are synchronous and `void`: nobody awaits a buzz, and nothing downstream depends on whether it happened.
  - `[Rubric §18, UI Architecture]` §18 assesses whether presentation concerns stay off the correctness path. Every failure here is swallowed precisely so that a missing motor or a blocked permission can never change what the app does.
- **Walkthrough**
  - `IsSupported` (`MauiHapticFeedbackService.cs:14`): `!OperatingSystem.IsWindows()`, since Windows has no haptics.
  - `Click()` and `LongPress()` (`MauiHapticFeedbackService.cs:17`, `:20`): route to the private `Perform` with the matching `HapticFeedbackType`.
  - `Vibrate(TimeSpan duration)` (`MauiHapticFeedbackService.cs:23`): calls `Vibration.Default.Vibrate(duration)` (`:27`), catching `FeatureNotSupportedException` (no motor or no platform support, `:29-32`) and `PermissionException` (the Android `VIBRATE` permission missing from the host manifest, `:33-36`).
  - `Perform(HapticFeedbackType type)` (`MauiHapticFeedbackService.cs:39`): calls `HapticFeedback.Default.Perform(type)` (`:43`), catching the same two exception types (`:45-52`).
- **Why it's built this way**: synchronous `void` methods match the fire-and-forget nature of a UI micro-cue, and catching both the not-supported and the permission-missing cases means a head that forgot a manifest entry gets a silently plainer experience rather than an exception on a button click.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:68`); the no-op fallback is [NullHapticFeedbackService](#nullhapticfeedbackservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:45`). Consumed by interactive components such as bookmark toggles and poll votes.

### NullPushRegistrationService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Notifications` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Notifications/NullPushRegistrationService.cs:7` · Level 1 · class (sealed)

- **What it is**: the no-op push registration for [`IPushRegistrationService`](#ipushregistrationservice). Its summary explains why that is sufficient rather than a gap: web heads receive real-time notifications over the SignalR hub while the page is open and have no OS-level installation to manage (`NullPushRegistrationService.cs:3-6`).
- **Depends on**: [`IPushRegistrationService`](#ipushregistrationservice); BCL `Task`.
- **Concept**: the *two-half* capability. Native push needs both a registration service and a token provider, and the framework defaults both to inert but replaces them at different times: `MMCA.Common.UI.Maui` overrides this registration service (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:89`), while the token provider stays [`NullPushDeviceTokenProvider`](#nullpushdevicetokenprovider) until the app opts in with real FCM or APNs credentials through a separate call (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs:151-157`), so even a native head is registered-but-tokenless out of the box (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:64-68`). Reading those two defaults together is what makes the push pipeline's staged activation legible.
  - `[Rubric §22, Responsive / Cross-Browser]` assesses per-head behavior. Web heads are not degraded here, they use a different delivery channel entirely (the SignalR hub), so `IsSupported` false means "no OS registration to do", not "no notifications".
- **Walkthrough**
  - `IsSupported` (`NullPushRegistrationService.cs:10`): constant `false`; the notification-settings UI hides the native-push toggle.
  - `RegisterAsync(CancellationToken)` (`NullPushRegistrationService.cs:13`): `Task.FromResult(false)`, reporting that no registration was established.
  - `UnregisterAsync(CancellationToken)` (`NullPushRegistrationService.cs:16`): `Task.CompletedTask`. Unregistering something that was never registered is a success, not a failure, which is why the two members differ in return shape.
- **Why it's built this way**: [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html), cited in the class summary (`NullPushRegistrationService.cs:4`). Native push delivery is an additional channel layered on the existing hub, so the absence of a device registration must never be treated as the absence of notifications.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:67`), directly beside its token-provider counterpart (`:68`); [`MauiPushRegistrationService`](#mauipushregistrationservice) is the native override.
- **Caveats / not-in-source**: unlike its siblings this class has no case in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup); its behavior is covered only through the DI defaults and the native override's own tests.

### MauiExternalAuthBroker
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Auth` · `MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs:28` · Level 2 · class (sealed, partial)

- **What it is**: the MAUI adapter for [`IExternalAuthBroker`](#iexternalauthbroker) ([ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)), running an external OAuth sign-in through the platform `WebAuthenticator` in the system browser and handing the captured completion code, plus a round-tripped anti-CSRF state value, to the shared `/auth/oauth-complete` page. It reports the outcome as an [`ExternalSignInResult`](#externalsigninresult) and logs each attempt's start and exit with the elapsed time.
- **Depends on**: [`IExternalAuthBroker`](#iexternalauthbroker); [`ExternalSignInResult`](#externalsigninresult); `NavigationManager`, `IOptions<T>` over [`ApiSettings`](group-15-common-ui-framework.md#apisettings), `OAuthFlowStateStore`, `IConfiguration`, and `ILogger<T>`; MAUI Essentials `WebAuthenticator`. This is the only type in the unit that composes over app configuration and navigation rather than a single platform static, which is also why it is the only one registered scoped rather than singleton (see below).
- **Concept**: native OAuth callback capture, introduced at [`IExternalAuthBroker`](#iexternalauthbroker). `[Rubric §11, Security]` assesses how credentials and identity flows are handled: identity providers reject embedded WebViews, so the flow runs in the system browser and only a single-use code (never a token) returns over the app's custom scheme; a per-attempt state value from `OAuthFlowStateStore` is round-tripped through the authorize URL and back so the completion page can reject a code that was not started on this device (`MauiExternalAuthBroker.cs:77-79`). The diagnostic logging follows the same rule: its lines carry fixed exit names and a shape-checked server error code only, never the callback's code, state, or exception text (`MauiExternalAuthBroker.cs:164`). `[Rubric §26, Front-End Security]` assesses the browser-side half of the same concern: the shared completion page owns the code-to-token exchange and token storage, so the sensitive step exists in exactly one place across all heads ([ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)).
- **Walkthrough**
  - Five readonly fields (`MauiExternalAuthBroker.cs:30-34`): the `NavigationManager`, the `IOptions<ApiSettings>`, the `OAuthFlowStateStore`, the `ILogger<MauiExternalAuthBroker>`, and the nullable callback scheme.
  - The constructor (`MauiExternalAuthBroker.cs:37`) null-guards `configuration` (`:44`), stores the other four dependencies, and reads the callback scheme from `configuration["OAuth:MobileRedirectScheme"]` (`:50`).
  - `IsAvailable` (`MauiExternalAuthBroker.cs:54`): true only when the callback scheme is a non-blank string, so an unconfigured head keeps the web anchor flow.
  - `SignInAsync(string provider, CancellationToken = default)` returning `Task<ExternalSignInResult>` (`MauiExternalAuthBroker.cs:57`): guards `provider` (`:59`); takes a `Stopwatch` timestamp and logs the start (`:61-62`); exits `NoCallbackScheme` when unavailable (`:64-67`) or `NoApiEndpoint` when the configured API endpoint is missing (`:69-73`), both with `ExternalSignInResult.Failed()`; builds `{scheme}://oauth-complete` as the callback (`:75`), then starts a flow via `_flowState.BeginAsync` and appends its returned state as `&state=...` to the authorize URL only when non-empty (`:80-83`); builds `{apiBase}/auth/oauth/{provider}?returnUrl=...{stateQuery}` as the authorize URL, URL-escaping the provider and the return URL (`:84-85`); calls `WebAuthenticator.Default.AuthenticateAsync` with those two URLs and the caller's token and hands the result to `CompleteSignIn` (`:89-97`). A `TaskCanceledException` exits `CancelledByCaller` when the caller's token was cancelled and `CancelledWithoutCallback` otherwise (the user dismissed the browser, a newer attempt replaced this one, or the launch activity resumed with no callback) (`:99-106`); `FeatureNotSupportedException` exits `NotSupported` (`:107-110`). Any other exception passes through an exception filter that logs its type name as the exit and always declines, so the exception still propagates (`:111-114`).
  - `CompleteSignIn` (`MauiExternalAuthBroker.cs:117`): exits `CallbackWithoutResult` when the result carries no properties (`:119-122`); when no non-blank `code` comes back, exits `ServerError:{code}` with `ExternalSignInResult.Failed(serverError)` if the callback carried a recognized server error, else `CallbackWithoutCode` (`:124-128`); otherwise reads back the `state` property (`:130`), reappends it as `&state=...` to the completion URL when non-empty, navigates to `/auth/oauth-complete?code=...`, and exits `CodeReceived` with `ExternalSignInResult.Success` (`:134-139`).
  - `ServerErrorCode` (`MauiExternalAuthBroker.cs:150`): returns the callback's `error` property only when it is 1 to 80 characters of ASCII letters, digits, `.`, `_`, or `-` (`:151-155`), else `null`, because a custom-scheme callback can be sent by another app (`:142-149`).
  - `Exit` (`MauiExternalAuthBroker.cs:157`) computes the elapsed milliseconds, logs them with the provider and exit name, and returns the result unchanged; `LogUnexpectedExit` (`:165`) records only the exception's type name, because its message can quote the callback URI, code included (`:164`). Both log lines are source-generated `[LoggerMessage]` methods at `Information` level (`:171-175`).
- **Why it's built this way**: an unavailable default when the scheme is unset lets a single login page attempt native brokering and cleanly fall back to the web anchor flow. Delegating the exchange to the existing `/auth/oauth-complete` page means the single-use-code contract, token storage, and auth-state refresh live in one place for every head. The state round-trip through `OAuthFlowStateStore` exists because a deep link carrying someone else's authorization code would otherwise sign the app in as them; starting a flow on this device and requiring its value to come back closes that gap (`MauiExternalAuthBroker.cs:77-79`, [ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)). The per-exit logging exists because the login page shows the same message for every failed attempt, so the named exit and the elapsed time are what separate one cause from another, for example a browser sheet the user closed from one that never appeared (`MauiExternalAuthBroker.cs:101-103`).
- **Where it's used**: registered **scoped**, not singleton, by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:89`) because it navigates through the circuit's `NavigationManager` after the system-browser round trip (`MMCA.Common.UI.Maui/DependencyInjection.cs:86-88`). The default it overrides is the singleton [`UnavailableExternalAuthBroker`](#unavailableexternalauthbroker) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:56`). Consumed by the login page's external-provider buttons, which map a returned server error code to words and never show it raw (`MauiExternalAuthBroker.cs:142-149`).
- **Caveats / not-in-source**: the code-to-token exchange, token storage, and auth-state refresh are not in this class; they live in the shared `/auth/oauth-complete` page it navigates to, which is also where the returned `state` is validated against the value `OAuthFlowStateStore` recorded. The class doc also records two out-of-code prerequisites: a server-side allow-list entry (`OAuth:AllowedReturnUrlSchemes`) and the platform callback registrations.

### NullLocalNotificationService

> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Notifications` · `MMCA.Common.UI/Services/Capabilities/Notifications/NullLocalNotificationService.cs:4` · Level 2 · class (sealed)

- **What it is** - the inert default for [`ILocalNotificationService`](#ilocalnotificationservice): on-device notification scheduling is unavailable. It denies permission and swallows every schedule and cancel call, and hosts read `IsSupported` to hide reminder settings entirely (`NullLocalNotificationService.cs:3`).
- **Depends on** - implements [`ILocalNotificationService`](#ilocalnotificationservice); accepts [`LocalNotificationRequest`](#localnotificationrequest) and `IReadOnlyCollection<int>` ids. Null-object shape shared with the geo siblings above.
- **Concept introduced** - none new, but note the two-signal contract this default has to satisfy cleanly. Scheduling notifications is native-only (there is no browser equivalent the framework wires), so the default has to make both the *capability probe* and the *actions* safe: `IsSupported == false` steers the UI, and the action methods are no-ops so a caller that skips the probe still cannot crash. Same [Rubric §2 - Design Patterns] and [Rubric §22 - Responsive / Cross-Browser] framing as [`NullGeocodingService`](#nullgeocodingservice).
- **Walkthrough** - `sealed class` (`NullLocalNotificationService.cs:4`). `IsSupported => false` (`NullLocalNotificationService.cs:7`). `RequestPermissionAsync` returns `Task.FromResult(false)` (`NullLocalNotificationService.cs:10-11`), reporting permission as not granted so a caller never proceeds to schedule. `ScheduleAsync` (`NullLocalNotificationService.cs:14-15`), `CancelAsync` (`NullLocalNotificationService.cs:18-19`), and `CancelAllAsync` (`NullLocalNotificationService.cs:22`) each return `Task.CompletedTask`, doing nothing with their arguments; `CancelAsync` in particular is already contractually allowed to ignore unknown ids (`MMCA.Common.UI/Services/Capabilities/Notifications/ILocalNotificationService.cs:24-25`), so ignoring all of them is a consistent extreme of the same rule.
- **Why it's built this way** - [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). The real contract already specifies that scheduling without permission is a no-op and that implementations never throw on denial (`MMCA.Common.UI/Services/Capabilities/Notifications/ILocalNotificationService.cs:6-8,21`), so the null default is that rule taken to its limit: permission is never granted, therefore nothing is ever scheduled. Reminder features degrade to nothing on web without a single conditional in the feature code.
- **Where it's used** - registered by `AddDeviceCapabilityDefaults` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:51`); overridden by [`MauiLocalNotificationService`](#mauilocalnotificationservice) on native heads (`MMCA.Common.UI.Maui/DependencyInjection.cs:60`). ADC's `SessionReminderCoordinator` is the shaped consumer: it takes the contract by constructor injection, re-exposes `IsSupported` for the UI to bind against, and short-circuits its schedule and cancel entry points when the capability reports unsupported (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Services/HappeningNow/SessionReminderCoordinator.cs:31,57,77,112`). Web and Server heads keep this default.

### NullPushDeviceTokenProvider

> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Notifications` · `MMCA.Common.UI/Services/Capabilities/Notifications/NullPushDeviceTokenProvider.cs:9` · Level 2 · class (sealed)

- **What it is** - a push token provider that never produces a token: [`IPushDeviceTokenProvider`](#ipushdevicetokenprovider) implemented to always return `null`. It is the default *everywhere*, native heads included, until a head opts in to a credentialed provider (`NullPushDeviceTokenProvider.cs:3-8`).
- **Depends on** - implements [`IPushDeviceTokenProvider`](#ipushdevicetokenprovider); returns [`PushDeviceToken`](#pushdevicetoken)`?`. Null-object shape shared with the siblings above, but note the different default reach (see below).
- **Concept introduced - inert-but-wired, distinct from unsupported.** The earlier nulls in this unit mean "this head cannot do X." This one is subtler: it stays the resolved default even on a native head that *can* receive push, because push also needs external credentials (an FCM key, an APNs entitlement) that a plain build does not carry. Returning `null` leaves the entire registration pipeline present and correctly ordered but dormant, which the class doc calls out as "exactly the state a build without push credentials should be in" (`NullPushDeviceTokenProvider.cs:6-7`). Note there is no `IsSupported` probe on this contract at all (`MMCA.Common.UI/Services/Capabilities/Notifications/IPushDeviceTokenProvider.cs:10-14`): token presence *is* the signal, and the consuming registration service treats a `null` token as "nothing to register" rather than as a failure. Same [Rubric §2 - Design Patterns] framing as [`NullGeocodingService`](#nullgeocodingservice).
  - [Rubric §32 - Dependency & Supply-Chain] §32 assesses how external dependencies enter a build. Keeping the token source behind a swappable contract means push credentials and their SDKs are a per-head opt-in rather than something every consumer of the UI package inherits.
  - [Rubric §29 - Resilience & Business Continuity] §29 assesses graceful behavior at edge states. A tokenless build is a first-class, non-throwing state here, not an error path.
- **Walkthrough** - `sealed class` (`NullPushDeviceTokenProvider.cs:9`). A single method, `GetTokenAsync` (`NullPushDeviceTokenProvider.cs:12-13`), returns `Task.FromResult<PushDeviceToken?>(null)`. There is deliberately no `IsSupported` member, because the contract declares none.
- **Why it's built this way** - [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html) (native push delivery), cited in the class summary (`NullPushDeviceTokenProvider.cs:4`). The registration path is split into two independently overridable pieces on purpose: `MMCA.Common.UI.Maui` overrides the *registration service* as part of its standard capability block, while the *token provider* is a separate opt-in, so a MAUI head that never calls the opt-in stays registered-but-tokenless. The shared registration comment states that pairing directly (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:63-67`).
- **Where it's used** - `TryAdd`-registered as a singleton by `AddDeviceCapabilityDefaults` alongside [`NullPushRegistrationService`](#nullpushregistrationservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:66-67`). It is consumed by [`MauiPushRegistrationService`](#mauipushregistrationservice), which asks for a token first and returns `false` without any HTTP call when it gets `null` (`MMCA.Common.UI.Maui/Capabilities/Notifications/MauiPushRegistrationService.cs:19,34-38`). A native head displaces this default by calling `AddMauiPushDeviceTokenProvider()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:136-144`), which registers `FcmPushDeviceTokenProvider` on the Android TFM (`:105`) and `ApnsPushDeviceTokenProvider` on iOS/MacCatalyst (`:107`) and registers nothing on the windows TFM, leaving this default in place there (`MMCA.Common.UI.Maui/DependencyInjection.cs:122-125`). ADC's MAUI head makes that call (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs:135`); Store's does not, so Store keeps this default on every TFM.
- **Caveats / not-in-source** - opting in is not the same as activating. Both credentialed providers are configuration-gated (`Push:Fcm` credentials, `Push:Apns:Enabled`) and depend on app-side platform wiring the framework cannot supply, so a head that calls `AddMauiPushDeviceTokenProvider()` without that configuration behaves the same as this null default (`MMCA.Common.UI.Maui/DependencyInjection.cs:128-133`). Whether any given build actually carries those credentials is deployment configuration and is not determinable from source.

### MauiCultureStore
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Globalization` · `MMCA.Common.UI.Maui/Globalization/MauiCultureStore.cs:19` · Level 1 · class (internal static)

- **What it is**: the one place a MAUI Blazor Hybrid head stores, resolves, and activates the UI culture ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)). It is three static methods over `Preferences.Default` and the `CultureInfo` thread defaults, shared by [`MauiCultureApplier`](#mauicultureapplier) (the user switching language) and [`MauiCultureInitializer`](#mauicultureinitializer) (the startup restore).
- **Depends on**: [`SupportedCultures`](group-12-api-hosting-mapping.md#supportedcultures) (`MMCA.Common.Shared.Globalization`, `MMCA.Common.UI.Maui/Globalization/MauiCultureStore.cs:2`); MAUI Essentials `Preferences.Default`; BCL `System.Globalization.CultureInfo` (`:1`).
- **Concept introduced, culture as process state instead of request state**, and the `AsyncLocal` trap that comes with it. On a web head the culture is per request: a cookie is written, `CookieRequestCultureProvider` reads it, and ASP.NET sets the culture inside that request's own execution context. A hybrid head has no request pipeline at all, so there is exactly one process and one ambient culture (`:6-11`). The type doc also records why this class bypasses [`IDevicePreferences`](#idevicepreferences) even though that contract exists in the same package (`:12-17`): `IDevicePreferences` is async-only and the startup restore runs from the synchronous `IMauiInitializeService.Initialize` hook, so routing one side through the async store would give a single value two storage paths. `[Rubric §27, i18n]` assesses whether the app can genuinely operate in more than one language, including persistence of the user's choice; this is where the hybrid head's choice survives a restart. `[Rubric §19, State Management]` assesses whether state has one owner and one lifetime; the whole point of this class is that the culture has exactly one.
- **Walkthrough**
  - `PreferenceKey = "mmca.culture"` (`MMCA.Common.UI.Maui/Globalization/MauiCultureStore.cs:25`): deliberately outside the `mmca.devicePrefs.` prefix that [`MauiDevicePreferences`](#mauidevicepreferences) uses, because this value never goes through that store. The doc warns that changing the key silently resets every installed app to the device locale (`:21-24`).
  - `Save(string culture)` (`:29`): a one-line `Preferences.Default.Set`, best-effort like the rest of the layer.
  - `Resolve()` (`:37-44`): reproduces the web heads' precedence order without a request. It reads the stored value (`:39`), returns it when `SupportedCultures.IsSupported(stored)` (the cookie's analogue, `:41-42`), and otherwise falls back to `SupportedCultures.ResolveClosest(CultureInfo.CurrentUICulture.Name)`, which is the `Accept-Language` analogue: an `es-MX` device lands on `es` (`:43`). A non-matching device locale falls through to the framework default inside `ResolveClosest`.
  - `ApplyToProcess(string culture)` (`:68-74`): constructs the `CultureInfo` (`:70`) and assigns **only** `CultureInfo.DefaultThreadCurrentCulture` and `DefaultThreadCurrentUICulture` (`:72-73`).
- **Why it's built this way**: the `ApplyToProcess` doc (`:46-66`) carries the single most load-bearing explanation in this group. Assigning `CultureInfo.CurrentCulture`/`CurrentUICulture` writes to an `AsyncLocal`, so the value flows with the `ExecutionContext` and is restored every time that context is re-entered, outranking the thread defaults. The startup restore runs before any window exists, so the context it would write to is the ancestor of every later dispatch including the Blazor renderer's; a later switch could then set the defaults to `es` and still re-render forever in the launch language. Setting only the thread defaults means no thread ever materializes a culture of its own, so one switch takes effect everywhere at once. A web head never meets this because request localization sets the culture inside each request's own context.
- **Where it's used**: called by [`MauiCultureApplier`](#mauicultureapplier) (`Save` then `ApplyToProcess`) and by [`MauiCultureInitializer`](#mauicultureinitializer) (`ApplyToProcess(Resolve())`). It is `internal` (`:19`), so nothing outside the `MMCA.Common.UI.Maui` package can reach it.

### MauiClipboardService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Interop` · `MMCA.Common.UI.Maui/Capabilities/Interop/MauiClipboardService.cs:6` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [IClipboardService](#iclipboardservice), writing text to the system clipboard over `Clipboard.Default` (`MMCA.Common.UI.Maui/Capabilities/Interop/MauiClipboardService.cs:5`).
- **Depends on**: [IClipboardService](#iclipboardservice); MAUI Essentials `Clipboard`; BCL `FeatureNotSupportedException`.
- **Concept introduced**: best-effort capability with a *reported* outcome. Several adapters in this family swallow failure silently; this one converts it into a `bool` instead.
  - `[Rubric §18, UI Architecture]` §18 assesses whether the presentation layer gives components what they need to render honestly. The `bool` result is what lets a caller show a "copied" confirmation only when the write actually landed, rather than lying on a head with no clipboard.
- **Walkthrough**: one member. `SetTextAsync(string text, CancellationToken cancellationToken = default)` (`MauiClipboardService.cs:9`) awaits `Clipboard.Default.SetTextAsync(text)` and returns `true` (`:13-14`), or returns `false` on `FeatureNotSupportedException` (`:16-19`).
- **Why it's built this way**: reporting success rather than returning `void` makes this adapter the copy-link fallback signal for [IShareService](#ishareservice) callers on heads where a native share sheet is unavailable.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:67`), next to [BrowserClipboardService](#browserclipboardservice) and the TryAdd default [NullClipboardService](#nullclipboardservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:44`) on the other heads. Consumed by the copy-link fallback path of [IShareService](#ishareservice).

### MauiDevicePreferences

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.DeviceStorage` · `MMCA.Common.UI.Maui/Capabilities/DeviceStorage/MauiDevicePreferences.cs:12` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [IDevicePreferences](#idevicepreferences), a typed key/value store for per-device settings backed by `Preferences.Default` (`MMCA.Common.UI.Maui/Capabilities/DeviceStorage/MauiDevicePreferences.cs:6-11`).
- **Depends on**: [IDevicePreferences](#idevicepreferences); MAUI Essentials `Preferences`; BCL `System.Text.Json`.
- **Concept introduced**: device-scoped client state, with keys drawn from [DevicePreferenceKeys](#devicepreferencekeys) so the same setting resolves identically on every head.
  - `[Rubric §19, State Management]` §19 assesses whether each piece of state has a clear owner and lifetime. These values describe *this device* (haptics on, app lock enabled) and deliberately never roam with the account, which is why they live here rather than in a server-side profile.
  - `[Rubric §26, Front-End Security]` §26 assesses what the client persists. The XML doc is explicit that secrets never belong here: those go to `SecureStorage` (`MauiDevicePreferences.cs:9-10`).
- **Walkthrough**
  - `KeyPrefix = "mmca.devicePrefs."` (`MauiDevicePreferences.cs:14`): every key is namespaced under one prefix, mirroring the browser adapter so key/value semantics hold on every head.
  - `IsPersistent` (`MauiDevicePreferences.cs:17`): `true`, because these values survive an app restart.
  - `GetAsync<T>(string key, T fallback, CancellationToken = default)` (`MauiDevicePreferences.cs:20`): guards the key with `ArgumentException.ThrowIfNullOrWhiteSpace` (`:22`), reads the prefixed raw string and returns `fallback` when absent (`:24-28`), then JSON-deserializes, returning `fallback` on a null result (`:33`) or on `JsonException` (`:35-38`).
  - `SetAsync<T>(string key, T value, CancellationToken = default)` (`MauiDevicePreferences.cs:42`): guards the key, then writes `JsonSerializer.Serialize(value)` under the prefixed key (`:46`).
  - `RemoveAsync(string key, CancellationToken = default)` (`MauiDevicePreferences.cs:51`): guards the key and removes the prefixed entry (`:55`).
- **Why it's built this way**: JSON-encoding every value under one prefix gives the same typed store across MAUI and browser heads with no per-type platform code, and a bad key is caught immediately while a corrupt value degrades to the caller's `fallback` rather than throwing into a render path.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:77`); siblings are [BrowserDevicePreferences](#browserdevicepreferences) and the volatile Blazor Server default [InMemoryDevicePreferences](#inmemorydevicepreferences), which is the one capability default registered *scoped* rather than singleton so a circuit's preferences never leak across users (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:87-89`). Read and written by device-settings screens and the app-lock gate.

### MauiExternalLinkService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Interop` · `MMCA.Common.UI.Maui/Capabilities/Interop/MauiExternalLinkService.cs:10` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [IExternalLinkService](#iexternallinkservice), opening external URLs in the system browser or the OS handler, because `target="_blank"` dead-ends inside a BlazorWebView (`MMCA.Common.UI.Maui/Capabilities/Interop/MauiExternalLinkService.cs:5-9`).
- **Depends on**: [IExternalLinkService](#iexternallinkservice); MAUI Essentials `Browser`, `BrowserLaunchMode` and `Launcher`; BCL `Uri` and `FeatureNotSupportedException`.
- **Concept introduced**: the WebView dead-link workaround. A hybrid head renders web markup inside a native shell that has no notion of a second browser tab, so an anchor that would open a new tab on the web simply does nothing. The capability lets shared components emit one markup shape and have the host decide whether to intercept.
  - `[Rubric §25, Navigation & IA]` §25 assesses whether the user always ends up somewhere coherent. Without interception, an external link inside the WebView is a dead click; with it, the link leaves the app the way the platform expects.
  - `[Rubric §18, UI Architecture]` the branch lives once, in the adapter, not in every component that renders a link.
- **Walkthrough**
  - `InterceptsLinks` (`MauiExternalLinkService.cs:13`): `true`, telling shared components to route through `OpenAsync` rather than render a raw anchor.
  - `Task<bool> OpenAsync(Uri uri, CancellationToken = default)` (`MauiExternalLinkService.cs:16`): null-guards `uri` (`:18`); for `http` and `https` (compared with `Uri.UriSchemeHttp`/`Https` under `OrdinalIgnoreCase`) it uses `Browser.Default.OpenAsync(uri, BrowserLaunchMode.SystemPreferred)` and returns `true` (`:22-27`); everything else (`mailto:`, `tel:`, `sms:`) goes to `Launcher.Default.TryOpenAsync`, whose own `bool` is returned as the result (`:31`), because `Browser.Default` only accepts http(s) (`:29-30`). `FeatureNotSupportedException` is swallowed and reported as `false`: the link is a convenience, not a workflow (`:33-37`). The `bool` honours the contract's "the platform reported the URL was opened" meaning (`MMCA.Common.UI/Services/Capabilities/Interop/IExternalLinkService.cs:21-23`), so a caller can tell an unhandled scheme from a successful launch.
- **Why it's built this way**: splitting web schemes (system browser) from contact schemes (OS launcher) is what makes `mailto:` and `tel:` links work from inside the WebView, where a plain anchor would silently do nothing and the browser API would reject the scheme outright.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:72`); siblings are [BrowserExternalLinkService](#browserexternallinkservice) and the TryAdd default [NullExternalLinkService](#nullexternallinkservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:49`). Consumed by the shared external-link component.

### MauiLocalCacheStore

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.DeviceStorage` · `MMCA.Common.UI.Maui/Capabilities/DeviceStorage/MauiLocalCacheStore.cs:11` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [ILocalCacheStore](#ilocalcachestore), storing JSON documents as files in an `mmca-cache` folder under the app data directory (`MMCA.Common.UI.Maui/Capabilities/DeviceStorage/MauiLocalCacheStore.cs:6-10`).
- **Depends on**: [ILocalCacheStore](#ilocalcachestore); BCL `System.IO` (`File`, `Path`, `Directory`), MAUI `FileSystem`, and `System.Text.Json`.
- **Concept introduced**: last-known-good UI state for offline rendering. Unlike [IDevicePreferences](#idevicepreferences), which holds settings the user chose, this holds server data the app may need to redraw without a network.
  - `[Rubric §29, Resilience & Business Continuity]` §29 assesses degradation under dependency failure. Paired with [IConnectivityStatusService](#iconnectivitystatusservice), the on-device cache lets shared components render a snapshot when the API is unreachable instead of an empty screen.
- **Walkthrough**
  - `IsAvailable` (`MauiLocalCacheStore.cs:14`): `true`, because a native head always has a writable data directory.
  - `SetAsync<T>(string key, T value, CancellationToken = default)` (`MauiLocalCacheStore.cs:17`): guards the key (`:19`), resolves the path creating the directory (`:23`), serializes (`:24`), and `File.WriteAllTextAsync`s (`:25`), catching `IOException` and `UnauthorizedAccessException` because a failed write only means a colder next launch (`:27-34`).
  - `GetAsync<T>(string key, CancellationToken = default)` (`MauiLocalCacheStore.cs:38`): guards the key (`:40`), returns `default` when the file does not exist (`:45-48`), otherwise reads and deserializes (`:50-51`), collapsing `IOException`, `UnauthorizedAccessException` and `JsonException` to `default` (`:53-64`).
  - `RemoveAsync(string key, CancellationToken = default)` (`MauiLocalCacheStore.cs:68`): deletes the file (`:74`), swallowing the same IO failures (`:76-83`), and returns a completed task (`:85`).
  - `ClearAsync(CancellationToken = default)` (`MauiLocalCacheStore.cs:89`): deletes the whole `mmca-cache` directory recursively when it exists (`:93-97`), swallowing the same `IOException`/`UnauthorizedAccessException` pair as the other members (`:99-106`), and returns a completed task (`:108`).
  - `GetPath(string key, bool ensureDirectory)` (`MauiLocalCacheStore.cs:111`): builds `mmca-cache` under `FileSystem.AppDataDirectory` (`:113`), optionally creates it (`:114-117`), and maps the key to a file name through a conservative character filter that keeps ASCII letters, digits, `-` and `.` and replaces everything else with `_`, then appends `.json` (`:119-120`). The class doc notes keys are code-controlled, not user input (`:8-9`).
- **Why it's built this way**: file-per-key JSON keeps the store dependency-free (no embedded database to ship or migrate), and best-effort IO with `default` returns means a cache miss or a corrupt file degrades to a live fetch rather than surfacing an error to the user; `ClearAsync` reuses the same best-effort disposition so a full-cache wipe cannot itself throw.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:78`); siblings are [BrowserLocalCacheStore](#browserlocalcachestore) and the permanently unavailable [NullLocalCacheStore](#nulllocalcachestore) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:62`). Consumed by offline-capable list and schedule components.
- **Caveats / not-in-source**: the filter maps distinct keys onto the same file name when they differ only in filtered characters. Nothing in this class detects that collision; the doc comment's "keys are code-controlled" is the mitigation.

### MauiMapNavigationService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Geo` · `MMCA.Common.UI.Maui/Capabilities/Geo/MauiMapNavigationService.cs:11` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [IMapNavigationService](#imapnavigationservice), launching the platform maps app for a street address through `Launcher` URIs (`MMCA.Common.UI.Maui/Capabilities/Geo/MauiMapNavigationService.cs:5-10`).
- **Depends on**: [IMapNavigationService](#imapnavigationservice); MAUI Essentials `Launcher`; BCL `Uri` and `OperatingSystem`.
- **Concept introduced**: address-only navigation. The capability takes a postal address, not coordinates, because the domain model carries no geo-coordinates and the OS maps app can geocode far better than the app could.
  - `[Rubric §18, UI Architecture]` and `[Rubric §30, Compliance/Privacy]`: handing the address to the OS means the app never requests a location permission and never sees where the user is, which is the cheapest possible privacy posture for a "get directions" button.
- **Walkthrough**
  - `OpenAddressAsync(string address, string? label, CancellationToken = default)` (`MauiMapNavigationService.cs:14`): guards the address (`:16`), URL-escapes it with `Uri.EscapeDataString` (`:18`), builds the platform URI (`:19`), and returns the result of `Launcher.Default.TryOpenAsync(uri)` (`:23`), or `false` on `FeatureNotSupportedException` (`:25-28`). The `label` parameter is accepted by the contract but unused by this adapter.
  - `BuildPlatformUri(string escapedQuery)` (`MauiMapNavigationService.cs:31`): `geo:0,0?q=...` on Android (`:36-39`), `https://maps.apple.com/?q=...` on iOS and Mac Catalyst (`:41-44`), and `bingmaps:?q=...` everywhere else (`:46`). The method brackets its body with a SonarAnalyzer `S1075` suppression (`:35`, `:47`) whose comment records the reasoning: these launcher URIs *are* the per-platform maps integration point, fixed by the OS rather than environment-dependent, which is what S1075 actually targets (`:33-34`).
- **Why it's built this way**: routing through the OS launcher instead of an in-app map control needs no location permission, no map SDK and no geocoding round-trip. Hard-coding the scheme per platform is correct here because these are OS contracts, and the class doc notes Android hosts must declare a `geo` intent in the manifest `<queries>` block for the launcher to resolve it (`MauiMapNavigationService.cs:9`).
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:69`); siblings are [BrowserMapNavigationService](#browsermapnavigationservice) and [NullMapNavigationService](#nullmapnavigationservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:46`). Consumed by venue and location components.

### MauiScreenshotService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Interop` · `MMCA.Common.UI.Maui/Capabilities/Interop/MauiScreenshotService.cs:10` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [IScreenshotService](#iscreenshotservice), capturing the current screen to a temporary PNG through `Screenshot.Default` (`MMCA.Common.UI.Maui/Capabilities/Interop/MauiScreenshotService.cs:5-9`).
- **Depends on**: [IScreenshotService](#iscreenshotservice); MAUI Essentials `Screenshot`, `ScreenshotFormat` and `FileSystem`; BCL `System.IO` and `Guid`.
- **Concept introduced**: *permissionless temp-file capture*. Where the file lands is the whole design.
  - `[Rubric §30, Compliance/Privacy]` and `[Rubric §26, Front-End Security]`: captures go to the platform cache directory and never the photo library, so no storage permission is prompted or held, and the OS is free to reclaim the files when it needs space.
- **Walkthrough**
  - `IsSupported` (`MauiScreenshotService.cs:13`): `Screenshot.Default.IsCaptureSupported`.
  - `CaptureToFileAsync(CancellationToken = default)` (`MauiScreenshotService.cs:16`): re-checks capture support and returns `null` early when it is unavailable (`:18-21`); otherwise captures (`:25`), builds a path of `mmca-screenshot-{guid:N}.png` under `FileSystem.CacheDirectory` (`:26`), opens the capture as a PNG stream and copies it to a created file through nested `await using` blocks that dispose both streams deterministically (`:28-36`), and returns the path (`:38`). Any exception other than `OperationCanceledException` returns `null` (`catch (Exception ex) when (ex is not OperationCanceledException)`, `:40-45`), covering an unsupported capture, an IO or access fault on the cache file, or any other platform error; cancellation still propagates.
- **Why it's built this way**: writing to the cache directory keeps the feature permission-free, and the nullable path return lets the share flow abort quietly when capture is unsupported or the write fails, rather than forcing every caller into a try/catch.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:76`); the unsupported fallback is [NullScreenshotService](#nullscreenshotservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:53`). Its output path is handed straight to [IShareService](#ishareservice) for image sharing.

### MauiShareService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Interop` · `MMCA.Common.UI.Maui/Capabilities/Interop/MauiShareService.cs:6` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [IShareService](#ishareservice), opening the native share sheet for a link, a local file or plain text over `Share.Default` (`MMCA.Common.UI.Maui/Capabilities/Interop/MauiShareService.cs:5`).
- **Depends on**: [IShareService](#ishareservice); MAUI Essentials `Share`, `ShareTextRequest`, `ShareFileRequest` and `ShareFile`; BCL `Uri` and `OperationCanceledException`.
- **Concept introduced**: share with a copy-link fallback. The interface was shaped around the fact that not every head has a share sheet, so every method answers `bool` rather than `void`. `ShareTextAsync` is a default interface method that reports `false` (`MMCA.Common.UI/Services/Capabilities/Interop/IShareService.cs:24-25`), so only a head that overrides it, as this adapter does, presents a share UI for text.
  - `[Rubric §18, UI Architecture]`: those boolean returns are exactly what make an [IClipboardService](#iclipboardservice) copy-link a viable second choice, keeping a Share button useful on every head.
- **Walkthrough**
  - `ShareLinkAsync(string title, Uri uri, CancellationToken = default)` (`MauiShareService.cs:9`): null-guards `uri` (`:11`), requests a `ShareTextRequest` carrying `Title` and the URI string (`:15-19`), and returns `true` (`:20`), or `false` on any exception except `OperationCanceledException` (`:22-27`), so any platform failure, not only an unsupported feature, tells the caller to fall back to copy-link.
  - `ShareFileAsync(string title, string filePath, string contentType, CancellationToken = default)` (`MauiShareService.cs:31`): guards `filePath` with `ArgumentException.ThrowIfNullOrWhiteSpace` (`:33`), requests a `ShareFileRequest` wrapping `new ShareFile(filePath, contentType)` (`:37-41`), and returns `true` (`:42`), or `false` under the same `when (ex is not OperationCanceledException)` filter (`:44-49`), so an unsupported feature, an unreadable file or any other platform failure reports `false` rather than throwing.
  - `ShareTextAsync(string title, string text, CancellationToken = default)` (`MauiShareService.cs:53`): null-guards `text` (`:55`), requests a `ShareTextRequest` carrying `Title` and `Text` (`:60-64`), and returns `true` (`:65`), or `false` under the same filter (`:67-72`) so the caller falls back to the clipboard. The comment at `:59` records why this is text rather than a file: the diagnostics log is never written to disk to be shared.
- **Why it's built this way**: presenting the OS share sheet reuses the platform's own target picker, so the app never has to enumerate or authenticate against individual destinations. Reporting failure as `false` lets the calling component degrade to copy-link instead of showing an error.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:66`); siblings are [BrowserShareService](#browsershareservice) and [NullShareService](#nullshareservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:43`). Consumes [IScreenshotService](#iscreenshotservice) output for image sharing and falls back to [IClipboardService](#iclipboardservice). `ShareTextAsync` is called by the in-app diagnostics log component (`MMCA.Common.UI/Components/Diagnostics/InAppDiagnosticsLog.razor:113`).

### SensitiveFileStagingFolder

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Files` · `MMCA.Common.UI.Maui/Capabilities/Files/SensitiveFileStagingFolder.cs:19` · Level 1 · class (sealed)

- **What it is**: the dedicated temp sub-folder a MAUI head stages sensitive files in (the personal-data export) before handing them to the share sheet (`MMCA.Common.UI.Maui/Capabilities/Files/SensitiveFileStagingFolder.cs:5-9`). The folder name is the head's own, supplied to `UseMauiDeviceCapabilities`, so a head that already staged files under a given name keeps purging them (`:7-9`).
- **Depends on**: [SafeFileName](#safefilename) (`MMCA.Common.UI.Services.Capabilities.Files`, `:1`); BCL `System.IO` (`Path`, `Directory`, `File`).
- **Concept introduced**: a folder that exists only to be emptied. Because nothing else lives in it, it can be cleared wholesale: of every file before each write, and entirely at app start, so an export never followed by another one does not outlive the app session (`:10-14`). The class doc also records why a staged file is never deleted right after the share: Android's share request returns when the intent launches, so a delete then would race the receiving app reading the file (`:14-16`).
  - `[Rubric §30, Compliance/Privacy]`: a personal-data export is the most sensitive file the app hands out, and the purge-before-write plus purge-at-start pair bounds how long a copy stays on the device.
  - `[Rubric §26, Front-End Security]`: both the folder name and every staged file name pass through `SafeFileName.Reduce`, whose purpose is that a supplied name cannot steer a write out of the folder it is meant for (`MMCA.Common.UI/Services/Capabilities/Files/SafeFileName.cs:4-5`).
- **Walkthrough**
  - `SensitiveFileStagingFolder(string folderName)` (`SensitiveFileStagingFolder.cs:27`): guards with `ArgumentException.ThrowIfNullOrWhiteSpace` (`:29`), then throws `ArgumentException` for any value `SafeFileName.Reduce` would change, so the name must be a single folder name, never a path (`:30-33`, doc `:22-25`). It sets `FolderName` and `FolderPath = Path.Combine(Path.GetTempPath(), folderName)` (`:35-36`).
  - `FolderName` (`:40`) and `FolderPath` (`:43`): get-only.
  - `StageAsync(string fileName, byte[] content, CancellationToken = default)` (`:54`): null-guards `content` (`:56`), reduces `fileName` and throws `ArgumentException` when nothing usable is left (`:57-58`), creates the folder (`:60`), deletes every file already in it (`:61-64`), writes the bytes with `File.WriteAllBytesAsync` (`:66-67`), and returns the full path (`:68`).
  - `Purge()` (`:75`): `Directory.Delete(FolderPath, recursive: true)` (`:79`), swallowing `DirectoryNotFoundException` (nothing was staged), `IOException` and `UnauthorizedAccessException` (`:81-92`), because a purge that fails leaves the folder for the next stage's own purge (`:72-73`).
- **Why it's built this way**: validating the name in the constructor makes a bad name fail at composition rather than on the first export, which is why `AddMauiDeviceCapabilities` constructs the instance eagerly (`MMCA.Common.UI.Maui/DependencyInjection.cs:55-58`). Purging by folder rather than by tracked file is also what lets a head clear files a previous app version staged under the same name (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:36-38`).
- **Where it's used**: registered as a singleton instance by `AddMauiDeviceCapabilities(string sensitiveFileStagingFolderName)` (`MMCA.Common.UI.Maui/DependencyInjection.cs:53`, `:58`), reached from `UseMauiDeviceCapabilities(string)` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:40`, `:43`). Consumed by [MauiSensitiveFileSaver](#mauisensitivefilesaver) for `StageAsync` and by [SensitiveFileStagingPurgeInitializer](#sensitivefilestagingpurgeinitializer), which calls `Purge()` when the app is built (`MMCA.Common.UI.Maui/SensitiveFileStagingPurgeInitializer.cs:18`). Covered by `MauiSensitiveFileSaverTests` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Files/MauiSensitiveFileSaverTests.cs:20`).
- **Caveats / not-in-source**: the ADC and Store heads at the pinned commits call the parameterless `UseMauiDeviceCapabilities()` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs:112`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiProgram.cs:76`), and ADC pins `MMCA.Common.UI.Maui` at 1.326.0 (`MMCA.ADC/Directory.Packages.props:198`), so neither head constructs this type.

### MauiCapabilitiesJsModuleRegistration

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Interop` · `MMCA.Common.UI.Maui/Capabilities/Interop/MauiCapabilitiesJsModuleRegistration.cs:23` · Level 2 · class (internal static)

- **What it is**: a one-method registration helper that adds the shared [CapabilitiesJsModule](#capabilitiesjsmodule) to a MAUI Blazor Hybrid head's container (`MMCA.Common.UI.Maui/Capabilities/Interop/MauiCapabilitiesJsModuleRegistration.cs:11-22`).
- **Depends on**: [CapabilitiesJsModule](#capabilitiesjsmodule) (`MMCA.Common.UI.Services.Capabilities`, `:7`); `Microsoft.Extensions.DependencyInjection.Extensions` for `TryAddScoped` (`:6`).
- **Concept introduced**: an optional dependency that fails silently is a registration bug, not a runtime one. The sign-in-link, confirm-email and reset-password pages read their credential out of the URL fragment through the module's `locationHashTake`, and resolve the module optionally, so a head that never registered it read a null fragment and showed "This link is incomplete." (`:12-15`). Because `BlazorWebView` serves the RCL static assets under `_content/` exactly like a browser host, the same JS module works unchanged inside the hybrid head (`:15-17`).
  - `[Rubric §18, UI Architecture]`: the credential-link pages stay head-agnostic; the head-specific part is only which registration call puts the module in the container.
- **Walkthrough**: one member. `AddMauiCapabilitiesJsModule(this IServiceCollection services)` (`MauiCapabilitiesJsModuleRegistration.cs:28`) calls `services.TryAddScoped<CapabilitiesJsModule>()` (`:30`) and returns the same collection for chaining (`:31`).
- **Why it's built this way**: `TryAdd` keeps exactly one registration when a hybrid head also calls `AddBrowserDeviceCapabilities` (`:20`). The class is kept free of MAUI APIs so the framework's net10.0/net11.0 test project can compile it as linked source (`:19`), which is also why the `Microsoft.Extensions.DependencyInjection` using is conditional on a non-MAUI TFM (`:1-5`).
- **Where it's used**: called at the end of `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:109`), whose comment names the credential-link pages that need it (`:106-108`). Covered by `MauiCapabilitiesJsModuleRegistrationTests` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Interop/MauiCapabilitiesJsModuleRegistrationTests.cs`).

### MauiCultureApplier
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Globalization` · `MMCA.Common.UI.Maui/Globalization/MauiCultureApplier.cs:22` · Level 2 · class (sealed)

- **What it is**: the hybrid-head implementation of [`ICultureApplier`](group-15-common-ui-framework.md#icultureapplier) ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)). When the user picks a language, it persists and activates the choice in process and force-reloads the `BlazorWebView` so every component re-renders under the new culture.
- **Depends on**: [`ICultureApplier`](group-15-common-ui-framework.md#icultureapplier) (the contract, `MMCA.Common.UI.Maui/Globalization/MauiCultureApplier.cs:3`, `:22`), [`MauiCultureStore`](#mauiculturestore) (persistence plus activation, `:41-42`), [`SupportedCultures`](group-12-api-hosting-mapping.md#supportedcultures) (the allowlist, `:2`, `:32`), and `NavigationManager` (primary-constructor parameter, `:1`, `:22`).
- **Concept introduced, force-load as a re-render mechanism.** The class doc (`:13-19`) explains the reasoning: resource strings are resolved from `CultureInfo.CurrentUICulture` at render time, and Blazor exposes no API to re-render an entire component tree in place, so a full reload is the only way to make the switch visible everywhere at once. Inside a `BlazorWebView` this is cheap in a way it is not on the web: the force-load re-boots the Blazor app inside the WebView while the .NET process (and therefore the culture just set) stays alive. It also introduces the **head-specific replacement of a shared default**: the web default [`EndpointCultureApplier`](group-15-common-ui-framework.md#endpointcultureapplier) navigates to the server `/culture/set` endpoint, which on a hybrid head is resolved by the Blazor `Router`, matches no page, and renders the not-found page (`:8-12`). `[Rubric §27, i18n]` assesses whether language is a first-class, switchable concern; this is the switch. `[Rubric §18, UI Architecture]` applies because one language-switcher component works on every head purely by resolving a different `ICultureApplier`.
- **Walkthrough**: `ApplyAsync(string culture, string returnPath, CancellationToken = default)` (`MMCA.Common.UI.Maui/Globalization/MauiCultureApplier.cs:25-48`) guards the culture string (`:27`), then checks `SupportedCultures.IsSupported(culture)` and returns a completed task unchanged when it fails (`:32-35`), which is exact parity with the web endpoint's allowlist behavior. The comment at `:29-31` records that the pseudo locale is unreachable here: the switcher only offers it when `IHostEnvironment` reports Development, and a MAUI head registers no such service. It then calls `MauiCultureStore.Save(culture)` and `MauiCultureStore.ApplyToProcess(culture)` (`:41-42`), resolves the target as `returnPath` or `/` when blank (`:44`), calls `navigation.NavigateTo(target, forceLoad: true)` (`:45`), and returns `Task.CompletedTask` (`:47`).
- **Why it's built this way**: the ordering comment (`:37-40`) is the load-bearing part: persist and activate BEFORE the reload, so the new culture is already the process default when the tree re-renders. Doing it the other way would reload under the old culture. The comment also points at [`MauiCultureStore`](#mauiculturestore)'s `ApplyToProcess` remarks for why assigning `CurrentUICulture` here would pin the app to its startup language for the rest of the session.
- **Where it's used**: registered scoped as `ICultureApplier` by `UseMauiCulture()` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:140`), which is itself already called by `UseMauiDeviceCapabilities()` (`:51`, folded in deliberately so no head can be left half-configured, `:46-50`) and must run after `AddUIShared` so the plain `Add` overrides that `TryAdd` default (`:134-135`). Consumed by the shared language-switcher UI.

### MauiCultureInitializer
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Globalization` · `MMCA.Common.UI.Maui/Globalization/MauiCultureInitializer.cs:14` · Level 2 · class (sealed)

- **What it is**: the startup half of hybrid-head localization ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)): an `IMauiInitializeService` that restores the persisted culture while the app is being built, before any window or page exists.
- **Depends on**: [`MauiCultureStore`](#mauiculturestore) (`Resolve` plus `ApplyToProcess`, `MMCA.Common.UI.Maui/Globalization/MauiCultureInitializer.cs:22`) and the MAUI `IMauiInitializeService` hook (`:14`).
- **Concept introduced**: the **pre-window initialization hook**. `IMauiInitializeService.Initialize` runs inside `MauiAppBuilder.Build()`, so it is the earliest point at which app code can set process state, and the class doc names the two consequences that make it the right place (`:5-8`): the very first Blazor render already happens under the correct culture (no flash of the wrong language), and the user does not have to re-pick their language on every launch. It is the hybrid counterpart to the WASM head's [`MmcaCultureBootstrap`](group-15-common-ui-framework.md#mmcaculturebootstrap). `[Rubric §27, i18n]` assesses end-to-end language support including startup; without this, a hybrid head has no culture state of its own and always starts at the device locale, which is why persisting the choice in [`MauiCultureApplier`](#mauicultureapplier) alone is not enough (`:9-12`).
- **Walkthrough**: one member. `Initialize(IServiceProvider services)` (`MMCA.Common.UI.Maui/Globalization/MauiCultureInitializer.cs:21-22`) is an expression body calling `MauiCultureStore.ApplyToProcess(MauiCultureStore.Resolve())`. The `services` parameter is unused, and the remarks say why (`:17-20`): the culture lives in device preferences and process state, both reachable without DI, so the parameter belongs to the interface rather than to this restore.
- **Why it's built this way**: running before the container is meaningfully usable is exactly what forces [`MauiCultureStore`](#mauiculturestore) to read `Preferences.Default` directly rather than through the async [`IDevicePreferences`](#idevicepreferences) contract; the two constraints (a synchronous hook and pre-window timing) are what shape the whole storage design. This same timing is why other singletons built during app construction must resolve their localized strings lazily rather than at construction: [`MauiBarcodeScannerService`](#mauibarcodescannerservice)'s doc records the identical hazard (`MMCA.Common.UI.Maui/Capabilities/Media/MauiBarcodeScannerService.cs:19-23`).
- **Where it's used**: registered as a singleton `IMauiInitializeService` by `UseMauiCulture()` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:141`), alongside [`MauiCultureApplier`](#mauicultureapplier) (`:140`). MAUI invokes it during `MauiAppBuilder.Build()`; nothing in app code calls it directly.

### MauiGeocodingService
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Geo` · `MMCA.Common.UI.Maui/Capabilities/Geo/MauiGeocodingService.cs:10` · Level 2 · class (sealed)

- **What it is**: the MAUI adapter for [`IGeocodingService`](#igeocodingservice): it turns a street address into a [`GeoPoint`](#geopoint) using `Geocoding.Default`, and returns `null` whenever that cannot be done.
- **Depends on**: [`IGeocodingService`](#igeocodingservice) and [`GeoPoint`](#geopoint); MAUI Essentials `Geocoding`; BCL `FirstOrDefault`.
- **Concept**: no new contract idea here; this is the native half of the best-effort shape taught at [`IGeocodingService`](#igeocodingservice). What is worth reading closely is the *shape of the catch blocks*, because it is the house pattern for every native adapter in this group: catch exactly the exceptions the platform is known to raise, translate them into the contract's neutral value, and let everything else propagate.
  - `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation. A geocoder that is offline, times out, or is absent from the device produces "no proximity hint", never a failed render.
  - `[Rubric §15, Best Practices & Code Quality]` assesses idiomatic error handling. A blanket `catch` is deliberately absent: the exception filter names `TimeoutException`, `InvalidOperationException`, and `IOException` explicitly (`MauiGeocodingService.cs:30`), so an unexpected exception type is still a bug that surfaces.
- **Walkthrough**
  - `sealed class MauiGeocodingService : IGeocodingService` (`MauiGeocodingService.cs:10`).
  - `IsSupported` (`MauiGeocodingService.cs:13`): a constant `true`. Note the contrast with the geolocation sibling: geocoding needs no permission at all, because it is a network lookup rather than a device-location read (`MauiGeocodingService.cs:6-7`).
  - `GeocodeAsync(string address, CancellationToken = default)` (`MauiGeocodingService.cs:16`): guards the address with `ArgumentException.ThrowIfNullOrWhiteSpace` (`:18`), so a caller bug is still an exception; calls `Geocoding.Default.GetLocationsAsync(address)` (`:22`), takes the first result (`:23`), and projects its `Latitude`/`Longitude` into a [`GeoPoint`](#geopoint), or `null` when there is no match (`:24`).
  - Two catch blocks translate platform failure into the contract's `null`: `FeatureNotSupportedException` for a device with no geocoder (`:26-29`), and the filtered catch above, whose comment names the case as a geocoder that is unavailable or offline (`:30-34`).
  - The `cancellationToken` parameter is accepted but not forwarded: `Geocoding.Default.GetLocationsAsync` takes no token.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). The domain model stores addresses and no coordinates, so geocoding exists purely to compute a presentation-time proximity hint; making every failure mode collapse to `null` keeps that hint strictly optional and keeps the adapter free of any policy decision.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:71`), overriding the [`NullGeocodingService`](#nullgeocodingservice) default (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:48`). There is no browser implementation, so web heads keep the null default.
- **Caveats / not-in-source**: which geocoding backend `Geocoding.Default` resolves to (and therefore whether a lookup is billed or rate-limited) is a platform detail, not visible here.

### MauiGeolocationService
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Geo` · `MMCA.Common.UI.Maui/Capabilities/Geo/MauiGeolocationService.cs:11` · Level 2 · class (sealed)

- **What it is**: the MAUI adapter for [`IGeolocationService`](#igeolocationservice): a soft, one-shot device-position read that prefers a fresh last-known fix, falls back to a timed current-position request, and yields `null` on any refusal or failure.
- **Depends on**: [`IGeolocationService`](#igeolocationservice) and [`GeoPoint`](#geopoint); MAUI Essentials `Geolocation`, `Permissions`, `MainThread`, `GeolocationRequest`, `Location`; on Android only, `Android.Manifest.Permission`.
- **Concept introduced, the two-tier freshness read and the partial-grant permission flow.** This is the most behaviorally interesting native adapter in the unit, and it carries three mechanics the others do not.
  - *Freshness tiering.* Asking the GPS for a current fix is slow and battery-expensive, so the adapter first takes the platform's last-known location and uses it only if it is younger than five minutes (`MauiGeolocationService.cs:13`, `:51-55`, `:76-77`). Only when there is no fresh cached fix does it pay for a real read, and even then it caps the wait at ten seconds at medium accuracy (`:14`, `:57`), which is the right tier for a "roughly 3 km from the venue" hint.
  - *Main-thread permission prompt, asked at most once per decided state.* A platform permission dialog must be raised on the UI thread, so the prompt is marshalled through `MainThread.InvokeOnMainThreadAsync` with a `static` lambda (`:38-39`). The adapter checks the current status first (`:24`) and only prompts when the status is neither `Granted` nor `Restricted` (`:36`), which is what keeps an already-decided permission from re-prompting on every read.
  - *Approximate-location handling, and why `Restricted` counts as a grant.* On Android 12+, "Approximate only" grants coarse location and denies fine, and MAUI's composite `LocationWhenInUse` check reports that combination as `Denied`. An Android-only block probes coarse alone through a `CoarseLocationOnly` permission subclass and, when that is granted, rewrites the status to `Restricted` (`:25-35`). Both the prompt guard (`:36`) and the give-up guard (`:46`) then accept `Granted` or `Restricted`, because Essentials' own `Geolocation` calls accept the same pair and rejecting `Restricted` would turn the deliberate coarse design into a silent no-hint for every approximate user (`:42-45`). This is also the one place in the group where `#if ANDROID` appears, and it appears *inside an adapter*: the platform conditional is confined to the head-specific package, so shared component code still sees only [`IGeolocationService`](#igeolocationservice).
  - `[Rubric §26, Front-End Security]` assesses handling of sensitive, permission-gated capabilities. Location is requested with the narrowest scope available (`Permissions.LocationWhenInUse`, `:24`), only when needed, and a denial simply returns `null` rather than blocking or retrying.
  - `[Rubric §12, Performance & Scalability]` assesses resource cost. The cached-fix-first path plus a bounded timeout means the common case costs nothing and the worst case is ten seconds, not an open-ended GPS acquisition.
  - `[Rubric §29, Resilience & Business Continuity]` assesses degradation. Three distinct platform failures (unsupported device, location services switched off at the OS level, permission exception) all funnel to the same neutral `null` (`:61-73`).
- **Walkthrough**
  - Two `static readonly TimeSpan` policy constants: `LastKnownFreshness` of five minutes (`MauiGeolocationService.cs:13`) and `CurrentFixTimeout` of ten seconds (`:14`). Naming them rather than inlining the literals is what turns the freshness policy into something a reader can find.
  - `IsSupported` (`MauiGeolocationService.cs:17`): a constant `true`.
  - `GetCurrentOrLastKnownAsync(CancellationToken = default)` (`MauiGeolocationService.cs:20`) in order: check `Permissions.CheckStatusAsync<Permissions.LocationWhenInUse>()` (`:24`); on Android, upgrade a coarse-only grant to `Restricted` (`:25-35`); prompt on the main thread when the status is neither `Granted` nor `Restricted` (`:36-40`); return `null` if it is still neither (`:46-49`); read the last-known location and return it as a [`GeoPoint`](#geopoint) when `IsFresh` (`:51-55`); otherwise issue a `GeolocationRequest(GeolocationAccuracy.Medium, CurrentFixTimeout)` and return that fix, or `null` (`:57-59`). This is the one adapter in the unit that forwards the caller's `cancellationToken` to the platform call (`:58`).
  - Three catch blocks: `FeatureNotSupportedException` (`:61-64`), `FeatureNotEnabledException` whose comment names location services switched off at the OS level (`:65-69`), and `PermissionException` (`:70-73`), each returning `null`.
  - `IsFresh(Location location)` (`MauiGeolocationService.cs:76-77`): `location.Timestamp >= DateTimeOffset.UtcNow - LastKnownFreshness`.
  - `CoarseLocationOnly` (`MauiGeolocationService.cs:85`, inside `#if ANDROID`): a private sealed `Permissions.BasePlatformPermission` subclass whose `RequiredPermissions` lists `AccessCoarseLocation` alone (`:87-88`). It exists purely as a status probe, because the built-in `LocationWhenInUse` lists both coarse and fine as required and therefore can never report `Granted` for an approximate-only grant (`:80-83`).
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). The contract promises that location never blocks a feature, so the adapter is written to fail toward `null` at every step; the freshness and timeout constants exist so a proximity hint can never become the slow part of a page; and the coarse probe exists so the platform's own partial-grant model does not silently degrade to no hint at all.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:70`), overriding the [`NullGeolocationService`](#nullgeolocationservice) default (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:47`). Web heads keep the null default.
- **Caveats / not-in-source**: the Android manifest entries that make `AccessCoarseLocation` and the fine-location permission requestable are declared by the head, not here.

### MauiSensitiveFileSaver
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Files` · `MMCA.Common.UI.Maui/Capabilities/Files/MauiSensitiveFileSaver.cs:12` · Level 2 · class (sealed)

- **What it is**: the MAUI adapter for [`ISensitiveFileSaver`](#isensitivefilesaver). A native head cannot download through the WebView, so the file is staged in the head's [`SensitiveFileStagingFolder`](#sensitivefilestagingfolder) and handed to the share sheet, which is where "save to Files" lives on both platforms (`MMCA.Common.UI.Maui/Capabilities/Files/MauiSensitiveFileSaver.cs:6-11`).
- **Depends on**: [`ISensitiveFileSaver`](#isensitivefilesaver) (`MMCA.Common.UI.Services.Capabilities.Files`, `:1`), [`IShareService`](#ishareservice) (`:2`, `:14`), and [`SensitiveFileStagingFolder`](#sensitivefilestagingfolder) (`:15`), both injected through the constructor (`:20-24`).
- **Concept**: a composition of two existing capabilities rather than a new platform call. On browser heads the contract saves through a temporary object URL and its default presents nothing (`MMCA.Common.UI/Services/Capabilities/Files/ISensitiveFileSaver.cs:7-17`); on a native head the "download" becomes stage-then-share.
  - `[Rubric §18, UI Architecture]`: a component asks one contract to hand the user a file; whether that is a browser save or a share sheet is decided by which adapter the head registered.
  - `[Rubric §30, Compliance/Privacy]`: the staged copy lives only in the dedicated folder, which is emptied before each write (`MauiSensitiveFileSaver.cs:8`).
- **Walkthrough**: one member. `SaveAsync(string fileName, string contentType, byte[] content, string shareTitle, CancellationToken = default)` (`MauiSensitiveFileSaver.cs:27-32`) awaits `_stagingFolder.StageAsync(fileName, content, cancellationToken)` for the file path (`:34`), then returns the `bool` from `_share.ShareFileAsync(shareTitle, filePath, contentType, cancellationToken)` (`:35`). There is no try/catch: per the contract, a failed staging write throws and `false` means no share surface accepted the file (`ISensitiveFileSaver.cs:34-38`), and [`MauiShareService`](#mauishareservice) already reports any non-cancellation share failure as `false`.
- **Why it's built this way**: reusing [`IShareService`](#ishareservice) keeps the share-sheet platform code in one adapter. The staged file is deliberately not deleted after the share, because Android's share request returns when the intent launches and a delete then would race the receiving app reading the file (`ISensitiveFileSaver.cs:13-16`); cleanup is left to the folder's purge-before-write and the app-start [`SensitiveFileStagingPurgeInitializer`](#sensitivefilestagingpurgeinitializer).
- **Where it's used**: registered as a singleton `ISensitiveFileSaver` by `AddMauiDeviceCapabilities(string)` (`MMCA.Common.UI.Maui/DependencyInjection.cs:59`), next to its staging folder (`:58`) and purge initializer (`:60`); siblings are the scoped [`BrowserSensitiveFileSaver`](#browsersensitivefilesaver) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:123`) and the TryAdd default [`NullSensitiveFileSaver`](#nullsensitivefilesaver) (`:85`). Covered by `MauiSensitiveFileSaverTests` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Files/MauiSensitiveFileSaverTests.cs:20`).
- **Caveats / not-in-source**: no caller of `ISensitiveFileSaver` exists in Common, ADC or Store source at the pinned commits, so the personal-data download consumer the registration doc names (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:30-31`) is not visible here.

### DeepLinkRouteEventArgs
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Navigation` · `MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkRouteEventArgs.cs:4` · Level 1 · class

- **What it is**: the event payload carrying an app-relative route requested by a native navigation source (a notification tap, a home-screen action, an app link, a QR scan) (`DeepLinkRouteEventArgs.cs:3`). It is the argument type of the [IDeepLinkDispatcher](#ideeplinkdispatcher) `RouteRequested` event.
- **Depends on**: `System.EventArgs`, which it derives from (`DeepLinkRouteEventArgs.cs:4`); nothing first-party.
- **Concept introduced**: the classic .NET **`EventArgs`-derived payload** for a typed event. It is immutable by construction: a constructor sets the single `Route` property, which is get-only (`DeepLinkRouteEventArgs.cs:7`, `:10`).
  - `[Rubric §25, Navigation & IA]` §25 assesses coherent navigation. This type is the boundary object between native entry points and Blazor routing, carrying exactly one thing (an app-relative route) so every native source funnels through the same shape.
- **Walkthrough**: a `sealed class : EventArgs` (`DeepLinkRouteEventArgs.cs:4`).
  - Constructor `DeepLinkRouteEventArgs(string route)` (`:7`): assigns the route.
  - `Route` (`:10`): the app-relative route to navigate to (for example `/happening-now`).
- **Why it's built this way**: a small dedicated `EventArgs` type keeps the dispatcher's event strongly typed and lets the listener component read the route without casting, part of the single-funnel deep-link design ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: declared as the payload of `IDeepLinkDispatcher.RouteRequested` (`MMCA.Common.UI/Services/Capabilities/Navigation/IDeepLinkDispatcher.cs:13`), constructed inside [DeepLinkDispatcher](#deeplinkdispatcher)`.Publish` (`MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkDispatcher.cs:137`), and read by the `DeepLinkListener` component's handler (`MMCA.Common.UI/Components/Capabilities/DeepLinkListener.razor:32-36`).

### CapabilitiesJsModule
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities` · `MMCA.Common.UI/Services/Capabilities/CapabilitiesJsModule.cs:12` · Level 1 · class (sealed, `IAsyncDisposable`)

- **What it is**: the shared, lazily-imported accessor for `capabilities-interop.js`. Every browser capability adapter in this group goes through it, so one Blazor scope (a Server circuit or a WASM app) performs exactly one ES-module import no matter how many capabilities the page touches.
- **Depends on**: `IJSRuntime` and the `JSDisconnectedException`/`JSException` pair (`Microsoft.JSInterop`, `MMCA.Common.UI/Services/Capabilities/CapabilitiesJsModule.cs:1`); [`LazyJsModule`](group-15-common-ui-framework.md#lazyjsmodule), the framework's import-once helper it wraps (`:16`, `:19`); BCL `ValueTask`. Its consumers are the seven JS-backed adapters below.
- **Concept introduced**: this is the type that makes the whole browser leg of the capability layer safe, and it teaches two ideas at once.
  - **Prerender-safe JS interop**. A Blazor component's first render can happen on the server with no browser attached (SSR prerender) and a Server circuit can be torn down mid-call. Calling into JS in either state throws. Rather than making every adapter (and every component) test for it, this class catches the whole JS-unavailable family and returns `default`, so a capability call during prerender is simply a no-op that yields `null` or `false`.
  - **Import once per scope**. An ES-module import is a network fetch plus an evaluation; doing it per capability call would be wasteful and would race. [`LazyJsModule`](group-15-common-ui-framework.md#lazyjsmodule) caches the imported `IJSObjectReference`, and registering this class **scoped** (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:113`) makes that cache per-circuit.

  `[Rubric §23, Front-End Performance]` assesses whether the client avoids redundant work on the critical path; one shared module import instead of eight is exactly that. `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation; a disconnected circuit degrades a capability call to a silent `default` rather than an unhandled exception in a render path. `[Rubric §12, Performance & Scalability]` applies because this is the single place the degradation policy is written, instead of eight copies of the same try/catch.
- **Walkthrough**
  - `ModulePath` (`MMCA.Common.UI/Services/Capabilities/CapabilitiesJsModule.cs:14`): `./_content/MMCA.Common.UI/capabilities-interop.js`, the static-web-asset path the RCL publishes.
  - The constructor (`:19`) builds the inner [`LazyJsModule`](group-15-common-ui-framework.md#lazyjsmodule) over the host's `IJSRuntime`; nothing is imported yet.
  - `InvokeOrDefaultAsync<T>(string identifier, object?[] args, CancellationToken)` (`:26-49`): the single entry point. It awaits `GetOrImportAsync(cancellationToken)` (`:33`, where the import happens on first use) and then `module.InvokeAsync<T>(identifier, cancellationToken, args)` (`:34`). Three catch arms return `default`: `InvalidOperationException` for interop not yet available (SSR prerender before hydration, `:36-40`), `JSDisconnectedException` for a torn-down circuit (`:41-44`), and `JSException` for a browser API that itself threw (`:45-48`).
  - `DisposeAsync()` (`:52`) forwards to the inner module's disposal, releasing the `IJSObjectReference` when the scope ends.
- **Why it's built this way**: the nullable-returning signature is the load-bearing choice. Because every export is invoked as `InvokeOrDefaultAsync<bool?>` or `<string?>`, adapters can distinguish "JS said no" (`false`) from "JS never ran" (`null`), which is how [`BrowserConnectivityStatusService`](#browserconnectivitystatusservice) knows to retry its subscription after hydration. The class doc records that this mirrors [`MauiBackNavigationBridge`](group-15-common-ui-framework.md#mauibacknavigationbridge)'s degradation contract (`:5-11`), so both interop boundaries behave identically ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: registered scoped by `AddBrowserDeviceCapabilities()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:113`) and injected into [`BrowserShareService`](#browsershareservice), [`BrowserClipboardService`](#browserclipboardservice), [`BrowserExternalLinkService`](#browserexternallinkservice), [`BrowserAccessibilityAnnouncer`](#browseraccessibilityannouncer), [`BrowserConnectivityStatusService`](#browserconnectivitystatusservice), [`BrowserDevicePreferences`](#browserdevicepreferences), and [`BrowserLocalCacheStore`](#browserlocalcachestore).
- **Caveats / not-in-source**: it swallows the JS failure without logging (it takes no `ILogger`), so a genuinely broken export is indistinguishable at runtime from an unsupported browser API.

### WebFormFactor

> MMCA.Common.UI.Web · `MMCA.Common.UI.Web.Services` · `MMCA.Common.UI.Web/Services/WebFormFactor.cs:12` · Level 1 · class (sealed)

- **What it is**: the Blazor Server implementation of [`IFormFactor`](#iformfactor), the two-method contract that lets shared UI ask which host it is running on. It reports the literal string `"Web"` because this code executes on the server, during SSR prerender and in interactive Server render mode (`WebFormFactor.cs:6-7`).
- **Depends on**: first-party, only the [`IFormFactor`](#iformfactor) contract it implements, imported from `MMCA.Common.UI.Services` (`WebFormFactor.cs:1,12`). Externals: `System.Environment` (BCL) for the OS description. The type holds no app-specific state, which is exactly why it was hoisted out of the individual Blazor Web hosts into the shared package (`WebFormFactor.cs:7-9`).
- **Concept introduced**: **host-selected capability implementation**, in its smallest possible form. One interface, and a different concrete class registered per host at DI composition time, is the mechanism the entire device-capability layer is built on; [`IFormFactor`](#iformfactor) shows it with a two-method contract and no platform API at all. The three bodies are this class for Blazor Server, [`WasmFormFactor`](#wasmformfactor) in MMCA.Common.UI for WebAssembly, and [`MauiFormFactor`](#mauiformfactor) in MMCA.Common.UI.Maui for the native head; the XML doc names all three so a reader lands on the family from any member (`WebFormFactor.cs:8-9`). Consuming components depend only on the interface, and the host composition root picks the body.
  - `[Rubric §18, UI Architecture]` §18 assesses how cleanly presentation concerns are layered and how portable components are across render hosts. A two-method contract with three swappable bodies keeps every consuming component host-agnostic.
  - `[Rubric §22, Responsive / Cross-Browser]` §22 assesses how the app adapts to device and environment. `GetFormFactor()` is the coarse signal a component branches on when server-rendered behavior must differ from WASM or native.
- **Walkthrough**: the class is `sealed` and stateless, with no fields and no constructor (`WebFormFactor.cs:12-19`). `GetFormFactor()` is an expression-bodied member returning the constant `"Web"` (`WebFormFactor.cs:15`); it is a constant rather than a probe because Blazor Server always executes this code server-side, so there is nothing to detect. `GetPlatform()` returns `Environment.OSVersion.ToString()` (`WebFormFactor.cs:18`), the server OS description. Both members carry `<inheritdoc/>` (`WebFormFactor.cs:14,17`), so the documented vocabulary for the return values lives once on the interface (`MMCA.Common.UI/Services/IFormFactor.cs:9,12`).
- **Why it's built this way**: prerender and interactive Server render both run on the server, so no reliable client-device signal exists at this layer; answering `"Web"` plus the server OS is the honest answer for this host rather than a guess about the browser. Keeping the type stateless and app-neutral is what allowed it to move up into `MMCA.Common.UI.Web` and be shared by every Blazor Web host ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: registered by the Blazor Server host through `AddCommonWebFormFactor()`, which binds [`IFormFactor`](#iformfactor) to this class as a singleton (`MMCA.Common.UI.Web/DependencyInjection.cs:85-86`); the same XML doc points the WASM client at `AddWasmFormFactor()` from MMCA.Common.UI instead (`MMCA.Common.UI.Web/DependencyInjection.cs:81-83`). Neither server head calls it directly: the shared `AddMmcaBlazorWebHost` composition (`MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:75`) calls it once (`MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:147`), and both heads invoke that composition at startup: ADC at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:26` and Store at `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:30`. Resolved by any shared component that injects [`IFormFactor`](#iformfactor) to branch on the current host.
- **Caveats / not-in-source**: `GetPlatform()` reports the *server* OS, not the browser or the client device, so it must not be read as a client fingerprint. Because the registration is a plain `AddSingleton`, a head that also called `AddWasmFormFactor()` in the same container would end up with two `IFormFactor` descriptors and last-registration-wins resolution; nothing in this type guards against that.

### MauiPublicLinkBuilder
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Services` · `MMCA.Common.UI.Maui/Services/MauiPublicLinkBuilder.cs:14` · Level 1 · class (sealed)

- **What it is**: the native-head implementation of [`IPublicLinkBuilder`](group-15-common-ui-framework.md#ipubliclinkbuilder). It turns a relative path into an absolute URL rooted at the public web app, so a link the user shares or copies from the device points at the public site rather than the WebView's internal origin.
- **Depends on**: [`IPublicLinkBuilder`](group-15-common-ui-framework.md#ipubliclinkbuilder) (`MMCA.Common.UI.Services`, `MMCA.Common.UI.Maui/Services/MauiPublicLinkBuilder.cs:2`, `:14`); `Microsoft.Extensions.Configuration.IConfiguration` (`:1`, `:24`); BCL `Uri`.
- **Concept introduced, per-head override of a shared UI service.** On a browser head the default [`NavigationPublicLinkBuilder`](group-15-common-ui-framework.md#navigationpubliclinkbuilder) can resolve against the current origin, because that origin IS the public site. A MAUI `BlazorWebView` reports an internal shell address that is meaningless once pasted into a message, so this head substitutes a base URL pinned in the head's embedded `appsettings` under `PublicSite:BaseUrl` (`:6-13`). The override works only because it is registered with a plain `Add` after `AddUIShared` and after any module registration that supplies a builder of its own, so last-registration-wins (`:9-12`, and the DI doc at `MMCA.Common.UI.Maui/DependencyInjection.cs:146-151`). `[Rubric §25, Navigation & IA]` assesses whether links resolve to real destinations regardless of where they were produced; that is exactly what this builder guarantees. `[Rubric §26, Front-End Security]` applies because the shared URL is bound to one configured host instead of whatever origin the WebView happens to report.
- **Walkthrough**
  - `BaseUrlConfigKey = "PublicSite:BaseUrl"` (`MMCA.Common.UI.Maui/Services/MauiPublicLinkBuilder.cs:17`): a `public const`, so a head can reference the same key when it validates its own configuration.
  - The constructor (`:24-33`): null-guards the configuration (`:26`), reads the key (`:28`), and **throws `InvalidOperationException` when it is missing or blank** (`:29-31`), a fail-fast that stops a misconfigured build from silently emitting broken share links. Otherwise it parses the value as an absolute `Uri` into the readonly `_baseUrl` field (`:19`, `:32`).
  - `BuildAbsolute(string relativePath)` (`:36-41`): guards with `ArgumentException.ThrowIfNullOrWhiteSpace(relativePath)` (`:38`), then combines the path onto the base via the `Uri(baseUri, relative)` constructor (`:40`).
- **Why it's built this way**: `UriKind.Absolute` at construction plus the blank check means a bad `PublicSite:BaseUrl` fails once, at container build, rather than producing a plausible but wrong link on every share. The class doc notes the value is pinned by the same mechanism as the head's gateway endpoint (`:8-10`), so one embedded configuration file defines both where the app talks and what it links to.
- **Where it's used**: registered scoped as `IPublicLinkBuilder` by `AddCommonMauiPublicLinkBuilder()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:152-153`), which replaces the `TryAddScoped` default [`NavigationPublicLinkBuilder`](group-15-common-ui-framework.md#navigationpubliclinkbuilder) installed by `AddUIShared` (`MMCA.Common.UI/DependencyInjection.cs:245`). Consumed by the share, copy-link and QR affordances that pair with [`IShareService`](#ishareservice) and [`IClipboardService`](#iclipboardservice).

### MauiSecureTokenStore
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Services` · `MMCA.Common.UI.Maui/Services/MauiSecureTokenStore.cs:22` · Level 1 · class (sealed)

- **What it is**: the raw half of the MAUI token pipeline, an [`ISecureTokenStore`](group-15-common-ui-framework.md#isecuretokenstore) that keeps the access and refresh tokens in MAUI `SecureStorage` (Android Keystore, iOS Keychain, Windows DPAPI) with every single call wrapped so an OS-invalidated entry can never crash the app. It has no freshness semantics: it reads back exactly what was written.
- **Depends on**: [`ISecureTokenStore`](group-15-common-ui-framework.md#isecuretokenstore) (`MMCA.Common.UI.Services.Auth`, `MMCA.Common.UI.Maui/Services/MauiSecureTokenStore.cs:1`, `:22`); MAUI Essentials `SecureStorage.Default`; BCL `Task`. It depends on nothing else, which is the point of the split described below.
- **Concept introduced, fail-to-signed-out**, the recovery posture for platform secure storage. Keystore and Keychain entries are invalidated by the OS on its own schedule: an Android backup restored onto a new device, a security patch that rotates the master key, a biometric enrolment change. The raw APIs then throw a platform-specific exception rather than returning nothing, and an unhandled throw in a token read happens on launch, which bricks the app until it is reinstalled (`:8-15`). The class therefore turns every failure into the one state that is always recoverable by the user: signed out. The second idea here is the **acyclic split** the interface exists for: [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice) depends on [`ITokenRefresher`](group-15-common-ui-framework.md#itokenrefresher), which depends on this raw store, so the graph runs storage to refresher to raw store with no loop and no runtime re-entrancy (`MMCA.Common.UI/Services/Auth/Tokens/ISecureTokenStore.cs:4-9`). `[Rubric §11, Security]` assesses whether credentials are protected at rest with platform-appropriate mechanisms; using the enclave-backed store rather than plain preferences is that. `[Rubric §26, Front-End Security]` assesses client-side credential handling specifically; the invariant that a failed write leaves **no** tokens (never a stale pair) is the security-relevant half. `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation; one clean re-login is the designed worst case.
- **Walkthrough**
  - `AccessTokenKey` / `RefreshTokenKey` (`MMCA.Common.UI.Maui/Services/MauiSecureTokenStore.cs:24-25`): the two `auth_*` entry names.
  - `GetAccessTokenAsync()` / `GetRefreshTokenAsync()` (`:28`, `:31`): thin forwards to the private `GetAsync`.
  - `SetTokensAsync(string accessToken, string refreshToken)` (`:34-53`): writes the **refresh** token first, then the access token, with both writes inside one `try` (`:40-44`). Any failure drops both entries via `TryRemove` and rethrows (`:46-52`). The inline comment (`:36-39`) records the bug this shape fixes: a failing refresh write used to escape before the guard was entered, leaving the OLD pair in place, so the app held a stale access token it believed was current until a manual sign-out.
  - `ClearTokensAsync()` (`:56-63`): two `TryRemove` calls and a completed task, never throwing. The comment states the reasoning plainly (`:58-59`): an entry that cannot be deleted is one the OS already invalidated, which is the outcome the caller asked for.
  - `GetAsync(string key)` (`:69-85`): returns `SecureStorage.Default.GetAsync(key)` (`:73`), and on any exception removes the entry and returns `null` (`:82-83`), so the next write starts from a clean key. The catch is a bare `catch` under a scoped `#pragma warning disable CA1031` (`:75`, `:77`) because the thrown type differs per OS and none of them are recoverable here. The comment also records that this store takes no `ILogger` (it is constructed with no dependencies), so the swallow is documented in code rather than reported (`:79-81`).
  - `SetAsync(string key, string value)` (`:91-104`): writes (`:95`), and on failure removes the key and retries the write **once** (`:101-102`). A second failure propagates, because a caller must never believe a token was persisted when it was not (`:88-89`).
  - `TryRemove(string key)` (`:107-120`): best-effort delete; a delete that itself throws is already the goal, and the next `SetAsync` overwrites the entry anyway (`:117-118`).
- **Why it's built this way**: the asymmetry between reads and writes is the design. A failed read is survivable by returning `null` (which [`ISecureTokenStore`](group-15-common-ui-framework.md#isecuretokenstore) already documents as "no token stored", `MMCA.Common.UI/Services/Auth/Tokens/ISecureTokenStore.cs:18-22`), so it is swallowed. A failed write is not survivable silently, so it propagates, but only after storage has been forced into the clean signed-out state. Remove-then-retry on write is the concrete remedy for the common cause: an entry whose encryption key the OS rotated cannot be overwritten in place but can be recreated.
- **Where it's used**: registered scoped as `ISecureTokenStore` by `AddCommonMauiTokenStorage()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:117`), alongside the layer above it, [`SecureStoreTokenStorageService`](group-15-common-ui-framework.md#securestoretokenstorageservice), registered as the scoped `ITokenStorageService` (`:118`). The browser hosts have no equivalent: they hold the access token in memory and keep the refresh token in an HttpOnly cookie, so they implement no raw store at all (`MMCA.Common.UI/Services/Auth/Tokens/ISecureTokenStore.cs:10-14`).

### MauiAppUserAgentHandler
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Services` · `MMCA.Common.UI.Maui/Services/MauiAppUserAgentHandler.cs:14` · Level 1 · class (internal sealed partial)

- **What it is**: a `DelegatingHandler` that stamps the native app's `User-Agent` (for example `AtlDevCon/1.9.2 (Android 15; MmcaApp)`) on every `"APIClient"` request (`MMCA.Common.UI.Maui/Services/MauiAppUserAgentHandler.cs:5-13`). The server records that header on the refresh session at login, register and refresh, so the signed-in devices list reads "{App} app on {Platform}" instead of "Unrecognized device". A MAUI head otherwise sends no header; browser heads get the visitor's own through `BrowserOriginHandler`.
- **Depends on**: `DelegatingHandler` (BCL), `AppUserAgent.Build` from `MMCA.Common.UI.Services.Auth.Devices` (`:1`, `:21`), and MAUI `AppInfo` and `DeviceInfo` (`:21-25`).
- **Walkthrough**
  - `UserAgent` (`:21`): a `static readonly Lazy<string>` built once per process from `AppInfo.Name`, `AppInfo.VersionString`, `DeviceInfo.Platform.ToString()` and `DeviceInfo.VersionString`. None can change while the app runs, and `AppUserAgent.Build` already sanitizes them into a legal header value (doc comment `:16-20`).
  - `SendAsync(...)` (`:28-38`): null-checks the request, calls `request.Headers.UserAgent.Clear()`, then `TryAddWithoutValidation("User-Agent", UserAgent.Value)`, then forwards to `base.SendAsync`. It replaces rather than appends, because the platform handler's own default (`Dalvik/...`, `CFNetwork/...`) would otherwise sit beside it and the server stores the header as one string.
- **Where it's used**: `AddCommonMauiAppUserAgent()` registers it transient and appends it to the `"APIClient"` pipeline with `AddHttpMessageHandler` (`MMCA.Common.UI.Maui/DependencyInjection.cs:177-182`). It must be called after `AddUIShared`, which registers the `"APIClient"` itself (`:160-163`).
- **Caveats / not-in-source**: the class is `internal`, so consumers reach it only through the registration extension.

### MauiDeviceMetadataReporter
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Services` · `MMCA.Common.UI.Maui/Services/MauiDeviceMetadataReporter.cs:22` · Level 1 · class (internal sealed partial, primary constructor)

- **What it is**: the native [`IDeviceMetadataReporter`](group-15-common-ui-framework.md#idevicemetadatareporter). It reads the device from MAUI `DeviceInfo` (name, model, manufacturer, platform, idiom as the form factor, physical or virtual) plus a per-install id, and `PUT`s that description to `auth/sessions/current/device` over the authenticated `"APIClient"`, whose bearer token names the refresh session the server records it on (`MMCA.Common.UI.Maui/Services/MauiDeviceMetadataReporter.cs:8-12`). The result is a signed-in devices list that names the phone itself, a level of detail the user-agent header from [`MauiAppUserAgentHandler`](#mauiappuseragenthandler) cannot carry.
- **Depends on**: [`IDeviceMetadataReporter`](group-15-common-ui-framework.md#idevicemetadatareporter) (`MMCA.Common.UI.Services.Auth.Devices`, `:3`, `:25`), [`DeviceMetadata`](group-08-auth.md#devicemetadata) (`MMCA.Common.Shared.Auth`, `:2`, `:34-41`), [`IDevicePreferences`](#idevicepreferences) (`:4`, `:24`) for the install id, `IHttpClientFactory` and `ILogger<MauiDeviceMetadataReporter>`, all three taken by the primary constructor (`:22-25`); MAUI Essentials `DeviceInfo`; `System.Net.Http.Json` and source-generated `[LoggerMessage]` partials.
- **Concept introduced, a per-install id that is not a hardware id.** iOS exposes no stable device identifier, so the reporter mints a random `Guid` on first use and keeps it in device preferences under its own key, `mmca.device.installationId` (`:27`, `:68-79`). A GUID per install is enough to tell two phones of the same model apart (`:14-15`). It is deliberately not the push installation id kept by [`MauiPushRegistrationService`](#mauipushregistrationservice), because the push service replaces that id when the server reports a collision (`:15-17`), and a device description must not change identity under it.
  - `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation. `ReportAsync` never throws: a non-success status and any exception both log and answer `false` (`:49-55`, `:59-66`), the session keeps its user-agent description, and the `false` is what lets the refresh backfill try again (`:17-18`). The catch-all sits under a scoped `#pragma warning disable CA1031` with the reason inline: the report is best-effort (`:59-61`).
  - `[Rubric §13, Observability & Operability]` assesses diagnosable failure paths. Both failures log at Warning through source-generated `[LoggerMessage]` methods, and the rejection carries the HTTP status code (`:81-85`).
- **Walkthrough**
  - `InstallationIdKey` (`:27`): the private preference key, `mmca.device.installationId`.
  - `ReportAsync(CancellationToken = default)` (`:30-66`): builds a [`DeviceMetadata`](group-08-auth.md#devicemetadata) from the install id and six `DeviceInfo.Current` values (`Name`, `Model`, `Manufacturer`, and `Platform`, `Idiom`, `DeviceType` as strings) (`:34-41`); creates the named `"APIClient"` (`:43`) and `PutAsJsonAsync`s the record to the relative `auth/sessions/current/device` URI (`:44-47`). A non-success status logs `LogReportRejected` and returns `false` (`:49-55`); the inline comment names the expected 404 cases, a token minted before the session id (`sid`) claim shipped or a session that just ended, both fixed by the next refresh (`:51-52`). Success returns `true` (`:57`).
  - `GetOrCreateInstallationIdAsync(CancellationToken)` (`:68-79`, private): returns the stored id when non-blank (`:70-74`), otherwise creates `Guid.NewGuid().ToString("N")`, persists it through [`IDevicePreferences`](#idevicepreferences) and returns it (`:76-78`).
  - Two `[LoggerMessage]` partials at Warning: report rejected with a status code (`:81-82`) and report failed (`:84-85`).
- **Why it's built this way**: a browser session is described well enough by its user agent, so the web heads keep the inert [`NullDeviceMetadataReporter`](group-15-common-ui-framework.md#nulldevicemetadatareporter) registered by `AddDeviceCapabilityDefaults()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:70-72`); only the native head has richer facts to send. Sending them over the session's own bearer token means the server needs no device id in the URL: the token already names the session. The per-head override follows the same last-registration-wins rule as every other capability ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: registered singleton as `IDeviceMetadataReporter` by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:80`); the comment above it (`:76-79`) records the two triggers and why the lifetime is singleton: the once-per-process backfill is tracked per reporter instance. The triggers are the sign-in path, `AuthUIService` through `DeviceMetadataReporting.ReportAsync` (`MMCA.Common.UI/Services/Auth/AuthUIService.cs:503`), and the token refresh, `SecureStoreTokenStorageService` through `DeviceMetadataReporting.ReportOncePerProcessAsync` until one report succeeds (`MMCA.Common.UI/Services/Auth/Tokens/SecureStoreTokenStorageService.cs:143`).
- **Caveats / not-in-source**: the server handler for `auth/sessions/current/device` and the columns it writes are not in this class; they belong to the auth sessions code ([Group 8](group-08-auth.md#devicemetadata)). The class is `internal`, so a consumer reaches it only through the registration extension.

### MauiLocalNotificationService
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Notifications` · `MMCA.Common.UI.Maui/Capabilities/Notifications/MauiLocalNotificationService.cs:15` · Level 2 · class (sealed)

- **What it is**: the MAUI adapter for [`ILocalNotificationService`](#ilocalnotificationservice): it schedules, replaces, and cancels on-device reminders through the `Plugin.LocalNotification` package, with no backend involvement.
- **Depends on**: [`ILocalNotificationService`](#ilocalnotificationservice) and [`LocalNotificationRequest`](#localnotificationrequest); the `Plugin.LocalNotification` NuGet package (`LocalNotificationCenter`, `NotificationRequest`, `NotificationRequestSchedule`, `AndroidScheduleOptions`, `MauiLocalNotificationService.cs:3-5`).
- **Concept introduced, translation from a framework request record to a platform request object.** Most adapters in this unit forward a primitive and translate a result. This one translates a *whole payload* in the other direction, which is exactly why [`LocalNotificationRequest`](#localnotificationrequest) exists as a framework record: shared feature code never touches `NotificationRequest`. Two mapping decisions are worth knowing.
  - The framework `Id` becomes the platform `NotificationId` verbatim (`MauiLocalNotificationService.cs:53`), which is what makes the contract's "scheduling the same id replaces the pending entry" rule work: replacement is the platform's own id semantics, not extra bookkeeping here.
  - The optional `DeepLinkRoute` is carried in the platform's `ReturningData` field, defaulted to an empty string when absent (`:56`). That is the payload the tap handler later reads. Crucially, this class does not route the tap: the class doc records that taps are routed to [`IDeepLinkDispatcher`](#ideeplinkdispatcher) by the package bootstrap, not here (`MauiLocalNotificationService.cs:12-13`).
  - `[Rubric §26, Front-End Security]` assesses permission-gated features. Permission maps to Android 13+ `POST_NOTIFICATIONS` and iOS notification authorization (`:10-11`), and the adapter checks before it asks.
  - `[Rubric §17, DevOps]` and `[Rubric §32, Dependency & Supply-Chain]` are both lightly relevant through one line of the class doc: scheduling uses inexact platform alarms deliberately, avoiding `SCHEDULE_EXACT_ALARM` because of Play policy (`:11-12`). That is a store-compliance constraint expressed in code, carried by a third-party package the framework pins. The cost of inexact alarms is lateness under Doze, and the plugin drops any alarm more than `AllowedDelay` past `NotifyTime` (default 1 minute), so the adapter widens that window to a 15-minute cap through a private `LateDeliveryWindow` constant (`:17-18`, `:66-69`): a late reminder is still useful, one past the window is stale, and the service does not know the caller's lead time.
- **Walkthrough**
  - `IsSupported` (`MauiLocalNotificationService.cs:21`): a constant `true`.
  - `RequestPermissionAsync(CancellationToken = default)` (`MauiLocalNotificationService.cs:24`): returns `true` immediately if `AreNotificationsEnabled()` already reports enabled (`:28-31`), otherwise calls `RequestNotificationPermission()` (`:33`). An `InvalidOperationException` is caught and reported as not permitted (`:35-38`).
  - `ScheduleAsync(LocalNotificationRequest request, CancellationToken = default)` (`MauiLocalNotificationService.cs:42`): null-guards the request (`:44`); **silently returns for a delivery time at or before now** (`:46-49`), which is where the contract's "requests in the past are ignored" rule is actually enforced; builds the platform `NotificationRequest` from the four mapped fields plus a `NotificationRequestSchedule` carrying `NotifyTime` and an Android `AllowedDelay` of 15 minutes (`:51-71`); then calls `Show` inside a try that swallows `InvalidOperationException`, whose comment names the case as permission revoked mid-session, leaving the reminder a no-op (`:73-80`).
  - `CancelAsync(IReadOnlyCollection<int> ids, CancellationToken = default)` (`MauiLocalNotificationService.cs:84`): null-guards (`:86`), skips the platform call entirely for an empty collection, and otherwise spreads the ids into the platform `Cancel` with a collection expression (`:88-91`). The work is synchronous behind an async signature, so it returns `Task.CompletedTask` (`:93`).
  - `CancelAllAsync(CancellationToken = default)` (`MauiLocalNotificationService.cs:97`): `CancelAll()` then `Task.CompletedTask` (`:99-100`).
  - None of the four methods forwards its `CancellationToken`; the underlying plugin calls take none.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) for the per-head selection. On-device reminders need no server round trip, so the entire capability is native-only and web heads keep [`NullLocalNotificationService`](#nulllocalnotificationservice); routing the tap through the shared dispatcher rather than through this class keeps navigation in one place regardless of which native source produced the tap.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:60`), overriding the null default (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:52`). The preferred host entry point is `builder.UseMauiDeviceCapabilities()` on [`HostingDependencyInjection`](#hostingdependencyinjection), which additionally wires the `Plugin.LocalNotification` lifecycle hooks this adapter relies on (`MMCA.Common.UI.Maui/DependencyInjection.cs:29-33`).

### MauiPushRegistrationService
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Notifications` · `MMCA.Common.UI.Maui/Capabilities/Notifications/MauiPushRegistrationService.cs:18` · Level 2 · class (sealed partial, primary constructor, `IDisposable`)

- **What it is**: the MAUI implementation of [`IPushRegistrationService`](#ipushregistrationservice) ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)): it orchestrates registering *this device* with the server by asking the app for a platform push token, minting and remembering a stable installation id, and syncing that pair to the API's `Notifications/Devices` endpoints. Registration is serialized behind a one-slot `SemaphoreSlim` (`MauiPushRegistrationService.cs:26`), which is why the class also implements `IDisposable` (`:20`, `:64`).
- **Depends on**: [`IPushDeviceTokenProvider`](#ipushdevicetokenprovider) (the app-supplied token source), `IHttpClientFactory`, [`IDevicePreferences`](#idevicepreferences) (durable storage for the installation id), and `ILogger<MauiPushRegistrationService>`, all four taken by the primary constructor (`MauiPushRegistrationService.cs:18-22`); plus [`PushDeviceToken`](#pushdevicetoken), `System.Net.Http.Json`, `System.Threading.SemaphoreSlim`, and source-generated `[LoggerMessage]` partials.
- **Concept introduced, the orchestrator adapter.** Every other native adapter in this unit wraps one platform static. This one wraps nothing: it is a *composition* of three injected services plus an HTTP call, and it is the type that makes the two-part push design from [`IPushDeviceTokenProvider`](#ipushdevicetokenprovider) concrete. The framework ships the whole registration pipeline (this class), the app ships the credentialed token source, and until it does, `GetTokenAsync` returns `null` and `RegisterCoreAsync` exits at its first check (`MauiPushRegistrationService.cs:67-71`). "Wired but inert" is not a special mode, it is just this early return.
  - The second idea here is the **client-generated installation id**. The device, not the server, mints a `Guid` (`:146`, in `CreateInstallationIdAsync` at `:144`) and persists it in device preferences under a fixed key (`:25`), so one physical install keeps one server-side device row across token rotations and re-registrations. Using `PUT` rather than `POST` against `Notifications/Devices` (`PutInstallationAsync`, `:96-107`) is what makes re-registration idempotent. If the server answers `409 Conflict` (it already holds that id for another user's device, which a restored backup or a copied preference store can cause), `RegisterCoreAsync` mints a fresh id, persists it first so later passes and the logout delete use it, and retries the `PUT` once (`:78-85`).
  - The third idea is **serializing the whole registration, not just the id creation**. Two registration passes can genuinely overlap: `OnNewToken` fires one on a Firebase thread while the login pass runs one from the renderer, and with an empty preference store (an iOS reinstall keeps the Keychain session but not the preferences) both would mint an installation id and `PUT` it, leaving two server rows for one device (`:33-39`). The remark also records why a lock around id creation alone is not enough: both passes would still `PUT`, one with a stale id. So `RegisterAsync` holds `_registration` across the entire `RegisterCoreAsync` call and releases it in a `finally` (`:44-52`).
  - `[Rubric §29, Resilience & Business Continuity]` assesses degradation: registration is explicitly a best-effort side channel that never throws (`:14-15`). Both public methods funnel every exception into a warning log and a `false` or void return (`:55-60`, `:126-130`), so a failed registration can never break a login or a page render. Because the semaphore wait sits inside the `try` (`:44`), a cancelled wait is caught the same way.
  - `[Rubric §13, Observability & Operability]` assesses diagnostics quality. All three failure paths log through source-generated `[LoggerMessage]` methods at Warning (`:151-158`), and a rejected registration logs the actual HTTP status code, taken from the final attempt after any conflict retry (`:89`), which is the difference between a debuggable failure and a silent one.
  - `[Rubric §11, Security]` assesses credential handling. The class holds no push credentials at all: it receives an already-minted platform token and posts it over the authenticated `"APIClient"` HTTP client (`:75`).
- **Walkthrough**
  - The primary constructor (`MauiPushRegistrationService.cs:18-22`) takes the four dependencies; `InstallationIdKey` is the fixed preference key `mmca.push.installationId` (`:25`); `_registration` is a `SemaphoreSlim(1, 1)` (`:27`).
  - `IsSupported` (`MauiPushRegistrationService.cs:29`): a constant `true`.
  - `RegisterAsync(CancellationToken = default)` (`MauiPushRegistrationService.cs:39`): awaits `_registration.WaitAsync` (`:44`), runs `RegisterCoreAsync` and releases the semaphore in a `finally` (`:45-52`); any exception is logged and turned into `false` (`:55-60`).
  - `Dispose()` (`MauiPushRegistrationService.cs:63`): disposes the semaphore.
  - `RegisterCoreAsync(CancellationToken)` (`MauiPushRegistrationService.cs:65`, private): gets the token and returns `false` if there is none (`:68-72`); resolves or creates the installation id (`:74`); creates the named `"APIClient"` in a `using` (`:75`); calls `PutInstallationAsync` (`:76`); on `HttpStatusCode.Conflict` creates a fresh installation id and `PUT`s again once (`:78-85`); logs and returns `false` when the final status is outside 200-299 (`:87-91`), otherwise `true` (`:93`).
  - `PutInstallationAsync(HttpClient, string, PushDeviceToken, CancellationToken)` (`MauiPushRegistrationService.cs:95`, private static): `PUT`s an anonymous body of installation id, `Platform`, and `PushChannel` to the relative `Notifications/Devices` URI (`:102-105`), disposes the response, and returns only its `HttpStatusCode` (`:106`).
  - `UnregisterAsync(CancellationToken = default)` (`MauiPushRegistrationService.cs:109`): reads the stored installation id and returns early when there is none (`:114-118`); otherwise `DELETE`s `Notifications/Devices/{id}` with the id URL-escaped (`:120-123`). It does not take the registration semaphore, and it deliberately does not clear the stored id, so a later re-register reuses the same installation.
  - `GetOrCreateInstallationIdAsync(CancellationToken)` (`MauiPushRegistrationService.cs:132`): returns the stored id when non-blank (`:135-139`), else delegates to `CreateInstallationIdAsync` (`:141`).
  - `CreateInstallationIdAsync(CancellationToken)` (`MauiPushRegistrationService.cs:143`, private): generates `Guid.NewGuid().ToString("N")`, persists it through [`IDevicePreferences`](#idevicepreferences), and returns it (`:146-148`). Both id methods are reached only from `RegisterCoreAsync`, so they always run under the semaphore.
  - Three `[LoggerMessage]` partial declarations at Warning level (`MauiPushRegistrationService.cs:150-157`): registration rejected with a status code, registration failed, unregistration failed.
- **Why it's built this way**: [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html). Splitting "how do I get a token" (app-owned, credentialed) from "how do I tell the server about it" (framework-owned, this class) is what lets the framework ship a complete, tested push path that carries no vendor keys, and the registration comment in the composition root says exactly that (`MMCA.Common.UI.Maui/DependencyInjection.cs:71-73`).
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:74`), overriding [`NullPushRegistrationService`](#nullpushregistrationservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:67`). The token provider it calls stays [`NullPushDeviceTokenProvider`](#nullpushdevicetokenprovider) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:68`) unless the app registers a credentialed one.
- **Caveats / not-in-source**: the server side of `Notifications/Devices` (the `PUT`/`DELETE` handlers and the device table) is not in this class or this chapter; it lives in the Notifications module. The `"APIClient"` named client's base address and auth handler are configured by the host, not here.

### IDeepLinkDispatcher
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Navigation` · `MMCA.Common.UI/Services/Capabilities/Navigation/IDeepLinkDispatcher.cs:10` · Level 2 · interface

- **What it is**: the single funnel between native navigation sources (notification taps, home-screen app actions, app links, QR scans) and Blazor routing (`IDeepLinkDispatcher.cs:3-9`). Native code publishes an app-relative route; the shared `DeepLinkListener` component either receives it live or drains it from a pending buffer after a cold start.
- **Depends on**: [DeepLinkRouteEventArgs](#deeplinkrouteeventargs), the event payload; `System.EventHandler<T>` otherwise.
- **Concept introduced**: the **live-event-or-buffered-cold-start** handoff, the interesting mechanic of the deep-link design. When a listener is attached the route is raised live through `RouteRequested`; when the app was cold-started by the tap and no listener exists yet, the route is buffered last-write-wins with capacity one for `TryConsumePending` to drain after first render (`IDeepLinkDispatcher.cs:5-9`, `:15-22`). One interface covers both the warm and the cold navigation case.
  - `[Rubric §25, Navigation & IA]` §25 assesses coherent, deep-linkable navigation. Every native entry point converges on this one contract, so routing behaves identically whether the app was already open or was launched by the link.
  - `[Rubric §19, State Management]` §19 assesses where transient state lives. The pending route is a single-slot buffer owned by the dispatcher, a deliberately tiny piece of cross-render state rather than app-wide state.
- **Walkthrough**: three members.
  - `RouteRequested` (`IDeepLinkDispatcher.cs:13`): raised when a route is requested while a listener is attached; the contract documents that it runs on the publisher's thread, which is why the listener marshals onto the renderer.
  - `Publish(string)` (`:19`): publishes a route request; with no listener attached the route is buffered, last-write-wins, capacity one.
  - `TryConsumePending(out string?)` (`:22`): atomically takes the buffered pending route, if any.
- **Why it's built this way**: cold-start taps arrive before Blazor has rendered a listener, so a buffer is required to avoid dropping the launch route, and a single funnel keeps every native source consistent ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: implemented by [DeepLinkDispatcher](#deeplinkdispatcher) and consumed by the `DeepLinkListener` component, which subscribes and drains the buffer on first render (`MMCA.Common.UI/Components/Capabilities/DeepLinkListener.razor:22-27`) and unsubscribes on dispose (`:30`). Native publishers resolve it from the MAUI root service provider (`MMCA.Common.UI.Maui/DeviceCapabilitiesInitializer.cs:21`, `:40`), and [LocalNotificationRequest](#localnotificationrequest)`.DeepLinkRoute` feeds routes into it on notification tap.

### DeepLinkDispatcher
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Navigation` · `MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkDispatcher.cs:22` · Level 3 · class

- **What it is**: the default [IDeepLinkDispatcher](#ideeplinkdispatcher). It hands a route to exactly one listener, the most recently attached one still subscribed, or, with none attached, buffers the most recent route (capacity one) so a cold-start tap survives until the Blazor router renders (`DeepLinkDispatcher.cs:250-271`). It also drops a repeat of the same route inside a two-second `DuplicateWindow` (`:28`, `:253-256`), and `Publish` rejects any route that is not app-relative before it does any of that (`:232-237`). A static `TryComposeRoute` lets a platform head build that route from a link's encoded parts and drop a hostile one without throwing (`:161-175`). Registered as a singleton so native callers can resolve it from the MAUI root provider.
- **Depends on**: [IDeepLinkDispatcher](#ideeplinkdispatcher), the contract it implements, and [DeepLinkRouteEventArgs](#deeplinkrouteeventargs), what it raises; the BCL `System.Threading.Lock` type for its gate and `TimeProvider` for the duplicate window (`:30`, `:45-46`).
- **Concept introduced**: **choosing the listener inside the lock**, and with it the modern `System.Threading.Lock` and an event with explicit accessors. The obvious implementation snapshots `RouteRequested` into a local, then takes a lock only to write the buffer. The source rejects that explicitly, and the comment records the interleaving it loses (`DeepLinkDispatcher.cs:239-248`): `Publish` sees no listener, the listener then subscribes, the listener drains an empty buffer, and only afterwards does `Publish` write into a buffer nobody will read again, so the route is dropped. That race is real on a native head, where the callback thread and the first render are genuinely concurrent (the warm-boot deep link). Doing the duplicate check, the raise-or-buffer decision and the buffer write as one step under the same gate leaves only two orders: either the subscription was visible and the event fires, or it was not and the buffer write completes before the lock releases, so the listener's `TryConsumePending`, which must take the same lock, finds the route. The invoke itself still happens outside the lock (`:271`) because a listener that navigates on that callback must not run under it. The event is not a plain multicast delegate: its `add` and `remove` accessors keep an ordered `_listeners` list under the same gate (`:53-81`), so `Publish` can invoke only the newest entry (`:267`). The type summary records why (`:10-20`): a multicast event fanned one QR scan out to every `DeepLinkListener` in the task (a recreated activity, or a Custom Tab returning into the app, leaves a second WebView), so one scan became two sponsor-visit posts and the second answered "already visited" on a first visit (A-27).
  - `[Rubric §19, State Management]` §19 assesses safe transient state. The single-slot `_pendingRoute` (`:33`) is read and cleared atomically in `TryConsumePending` (`:277-281`), so a buffered route is delivered exactly once; `_lastRoute` and `_lastRouteAt` (`:34-35`) are written under the same gate, so a launch intent republished on activity recreation within `DuplicateWindow` is dropped rather than navigated twice (`:253-259`).
  - `[Rubric §12, Performance & Scalability]` §12 assesses lock discipline. The critical section is a clock read, a few field reads and assignments, and a list index; the listener invocation, which can trigger navigation and a render, is deliberately outside it.
  - `[Rubric §15, Best Practices & Code Quality]` §15 assesses whether non-obvious code explains itself. The ten-line comment above the lock states the exact dropped-route interleaving, and the type summary names the A-27 double-delivery incident behind the one-listener and one-delivery rules, which is the kind of reasoning that is otherwise lost the first time someone "simplifies" the method.
  - `[Rubric §11, Security]` §11 assesses input validation at a trust boundary. `IsAppRelativeRoute` (`:113-136`) is the SEC-Common-88 / SEC-ADC-65 fix: an exported Android activity is reachable by an explicit intent from any app on the device, which bypasses the manifest filter's scheme and host constraints, so a hostile caller can hand `Publish` a route like `//attacker.example/p` that resolves protocol-relative against the WebView base and leaves the app origin. The check is on the route's shape only (a single leading slash, no backslash, no control character, no scheme), never on the originating host, because a legitimate deep link (a home-screen widget) may have a placeholder host. A shape violation makes `Publish` throw `ArgumentException` (`:232-237`) instead of forwarding the route to navigation. `TryComposeRoute` (`:161-175`) adds a second check on the path once percent-decoded (`IsSafeOnceDecoded`, `:181-196`), because the router decodes before it matches: an encoded control character (`%00` raised the unhandled-error bar on MAUI and left every later deep link dead), an encoded backslash, an encoded slash that makes the path protocol-relative (`/%2F...`) or a `..` segment is dropped, while the route that is published stays encoded (`:154-158`).
- **Walkthrough**: the duplicate window and fields, the two constructors, the event, static validation helpers, then two instance methods.
  - `DuplicateWindow` (`DeepLinkDispatcher.cs:28`): `internal static readonly`, two seconds; short enough that a deliberate rescan of the same code still navigates, long enough to cover an activity recreation (`:24-27`).
  - `_timeProvider` (`:30`), `_gate` (`:31`, a `Lock` instance, the typed C# 13 lock rather than locking on a plain `object`), `_listeners` (`:32`, the ordered subscription list), `_pendingRoute` (`:33`, the single-slot buffer), and `_lastRoute` / `_lastRouteAt` (`:34-35`, the last published route and when, starting at `DateTimeOffset.MinValue`).
  - Constructors (`:38-46`): the parameterless one chains to `TimeProvider.System` (`:38-41`); the other takes a `TimeProvider` and throws `ArgumentNullException` on null (`:45-46`). The registration is by implementation type, so the container must pick a constructor whether or not the host registers a `TimeProvider`, which `DeepLinkDispatcherTests.Registration_ResolvesWithOrWithoutARegisteredClock` pins (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/DeepLinkDispatcherTests.cs:252`).
  - `RouteRequested` event (`:53-81`): `add` ignores null, then under the gate removes and re-appends the handler so a re-subscribing listener moves to the end (`:55-67`); `remove` ignores null and removes it under the gate (`:69-80`).
  - `IsAppRelativeRoute([NotNullWhen(true)] string?)` (`:113-136`): `false` for null or whitespace (`:115-118`); `false` for any backslash or control character (`:123-126`); `false` when `StartsWithScheme` matches (`:128-131`); otherwise `true` only when the route starts with exactly one `/` followed by a non-slash character (`:135`). The `[NotNullWhen(true)]` annotation (`:113`) tells the compiler's flow analysis that a `true` result proves the route non-null, so a caller can guard with this check and pass the value straight to `Publish` with no separate null test (`:94-95`).
  - `TryComposeRoute(string?, string?, string?, [NotNullWhen(true)] out string?)` (`:161-175`): the head-facing entry point. It joins the encoded path, `?` plus the encoded query when present, and `#` plus the encoded fragment when present (`:167-169`), dropping the link's scheme and host, so the path is the route (`:138-141`). It answers the route only when the path is non-null, the joined value passes `IsAppRelativeRoute`, and the path passes `IsSafeOnceDecoded` (`:171-174`). The parts stay encoded so a `%3F` or `%23` in the path cannot turn into a query or a fragment, and the fragment is kept because a guest-order or confirm-email token rides in it (`:149-152`).
  - `IsSafeOnceDecoded(string)` (`:181-196`, private): `Uri.UnescapeDataString` the path (`:183`), then reject a backslash or control character (`:185-188`), a `//` opening (`:190-193`) and any `..` segment (`:195`).
  - `StartsWithScheme(string)` (`:198-220`): a private RFC 3986 scheme check, `ALPHA *( ALPHA / DIGIT / "+" / "-" / "." ) ":"`, used only by `IsAppRelativeRoute`.
  - `Publish(string)` (`:228-272`): validates non-null/whitespace with `ArgumentException.ThrowIfNullOrWhiteSpace` (`:230`), then throws `ArgumentException` when `IsAppRelativeRoute` rejects the route (`:232-237`). Inside `lock (_gate)` it reads the clock and returns silently when the route ordinally equals `_lastRoute` and less than `DuplicateWindow` has elapsed (`:252-256`), otherwise records the route and time (`:258-259`); with no listener it stores the route and returns while still holding the gate (`:261-265`), and otherwise takes the newest listener, `_listeners[^1]` (`:267`). It invokes that one listener outside the lock with a new [DeepLinkRouteEventArgs](#deeplinkrouteeventargs) (`:271`). A buffered route also counts as the last route, so a repeat inside the window is dropped rather than overwriting the buffer.
  - `TryConsumePending(out string?)` (`:275-284`): takes and clears the pending route under the lock (`:277-281`) and returns whether one was present (`:283`).
- **Why it's built this way**: native taps can arrive on any thread and either before or after the listener attaches, so the dispatcher must be both thread-safe and cold-start-safe. A singleton with a locked single-slot buffer is the minimal design that satisfies both ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). One route is one navigation: delivering to the newest listener only and suppressing a same-route repeat inside the window keep a recreated activity or a second WebView from turning one scan into two side effects (A-27). The route-shape check sits in `Publish` rather than at each platform head because that is the one boundary every untrusted platform callback crosses (SEC-Common-88 / SEC-ADC-65); `TryComposeRoute` asks the same question up front so a native callback can drop a hostile link silently instead of throwing (`:152`).
- **Where it's used**: registered as the singleton [IDeepLinkDispatcher](#ideeplinkdispatcher) in `AddDeviceCapabilityDefaults` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:93`); published into by the MAUI notification-tap bridge (`MMCA.Common.UI.Maui/DeviceCapabilitiesInitializer.cs:30-40`) and by `PlatformDeepLinks` in UI.Maui, which calls `TryComposeRoute` on an Android intent's or an iOS `NSUrlComponents`' encoded parts and publishes only on success (`MMCA.Common.UI.Maui/Capabilities/Navigation/PlatformDeepLinks.cs:37-38`, `:60-65`, `:69-77`); the ADC Android and iOS heads hand their links to it (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs:71`, `:79`; on iOS the scene delegate, for a cold launch and a running app, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/iOS/SceneDelegate.cs:37`, `:53`); consumed by the `DeepLinkListener` component; exercised by `DeepLinkDispatcherTests` (on a `FakeTimeProvider`, `DeepLinkDispatcherTests.cs:20`), `DeepLinkRouteShapeTests`, `DeepLinkDecodedPathTests`, and `DeepLinkListenerTests` (see [Group 27](group-29-testing-infrastructure.md#per-project-test-rollup)).

### DependencyInjection
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities` · `MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs:25` · Level 4 · class (static, `extension(IServiceCollection)` block)

- **What it is**: the composition root for this entire group. One static class holding two registration helpers: `AddDeviceCapabilityDefaults()` fills the container with a safe default for every capability contract, and `AddBrowserDeviceCapabilities()` overrides the subset a browser can really do (`DependencyInjection.cs:17-24`).
- **Depends on**: every contract in this chapter, imported through the per-concern capability namespaces (`Accessibility`, `Auth`, `DeviceStatus`, `DeviceStorage`, `Files`, `Geo`, `Interop`, `Media`, `Navigation`, `Notifications`, `DependencyInjection.cs:4-13`), plus `MMCA.Common.UI.Services.Auth.Devices` for the device-metadata reporter pair (`:3`); `Microsoft.Extensions.DependencyInjection` and its `Extensions` namespace for the `TryAdd*` helpers (`:1-2`).
- **Concept introduced**: **two-phase, last-registration-wins capability selection**. This is the mechanism every other section in this chapter refers back to, so read the two phases as one story. Phase one: `AddUIShared` calls `AddDeviceCapabilityDefaults()` (`MMCA.Common.UI/DependencyInjection.cs:266`), which `TryAdd`-registers a null or neutral implementation for every contract (`DependencyInjection.cs:42-97`). `TryAdd` is what makes this idempotent: a host that calls `AddUIShared` twice does not double-register, and an app that pre-registered its own implementation before `AddUIShared` keeps it (`DependencyInjection.cs:18-21`, `:30-31`). Phase two: the head calls its own override helper after `AddUIShared`, using a plain `Add` rather than `TryAdd`, and because .NET DI resolves the last registration for a single-service request, the real implementation wins (`DependencyInjection.cs:20-21`). Browser overrides live in this same file; native overrides ship separately in the `MMCA.Common.UI.Maui` package as `AddMauiDeviceCapabilities` (`DependencyInjection.cs:21-23`), which is what keeps `MMCA.Common.UI` free of any MAUI reference.
  - `[Rubric §1, SOLID]` §1 assesses SOLID adherence. Open/Closed shows up concretely: adding a fourth head means adding a new `AddXDeviceCapabilities()` helper, not editing shared components or this defaults table.
  - `[Rubric §2, Design Patterns]` §2 assesses whether classic patterns earn their keep. This is Strategy selected by the container, with Null Object as the default strategy (see [NullGeocodingService](#nullgeocodingservice) for the null-object shape taught in full).
  - `[Rubric §22, Responsive / Cross-Browser]` §22 assesses graceful behavior across heads. The point of the defaults table is that no shared component can ever fail to resolve a capability, whichever head it renders in, including during prerender before JS exists.
  - `[Rubric §14, Testability]` §14 assesses how easily the production wiring can be reproduced in a test. `AddDeviceCapabilityDefaults()` is public precisely so a consumer's bUnit base can register the same set the host gets, instead of hand-mirroring a list that rots the moment a new contract ships here (`DependencyInjection.cs:33-36`).
  - `[Rubric §33, Developer Experience]` §33 assesses how obvious the right thing is to do. The ordering rule (overrides after `AddUIShared`) is stated in the class XML doc rather than left to be discovered, and each non-obvious lifetime choice carries an inline comment at its registration.
- **Walkthrough**
  - `public static class DependencyInjection` (`DependencyInjection.cs:25`) with a single `extension(IServiceCollection services)` block (`:27`), the C# extension-member syntax this workspace uses for DI registration throughout.
  - `AddDeviceCapabilityDefaults()` (`DependencyInjection.cs:39`) is public, and the XML doc says why (`:33-36`): consumer bUnit test bases call it directly, which they do at `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/BunitTestBase.cs:41`, `MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.UI.Tests/BunitTestBase.cs:18`, and `MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Components/ComponentsSnapshotTests.cs:67`. Production hosts still get it through `AddUIShared`. The body is grouped by lifetime and rationale:
    - Stateless no-op singletons, sixteen `TryAddSingleton` calls (`DependencyInjection.cs:42-57`), covering connectivity, share, clipboard, haptics, map navigation, geolocation, geocoding, external links, text-to-speech, accessibility announcements, local notifications, screenshots, battery, biometrics, speech-to-text, and the external auth broker, followed by the local cache store (`:62`).
    - Passkeys (ADR-139): [IPasskeyCapability](#ipasskeycapability) defaults to [UnavailablePasskeyCapability](#unavailablepasskeycapability) (`:61`), and the comment says what that buys: unless a browser head overrides it, a MAUI head (no native passkey support yet) hides the passkey button and the add-passkey action (`:59-60`).
    - Push (ADR-044): [IPushRegistrationService](#ipushregistrationservice) and [IPushDeviceTokenProvider](#ipushdevicetokenprovider) both default to inert (`:67-68`), with the comment recording the deliberate split, UI.Maui overrides the registration service while the app overrides the token provider once real FCM or APNs credentials exist (`:64-66`).
    - Device metadata: [`IDeviceMetadataReporter`](group-15-common-ui-framework.md#idevicemetadatareporter) defaults to [`NullDeviceMetadataReporter`](group-15-common-ui-framework.md#nulldevicemetadatareporter) (`:72`), because web sessions are described from the user agent; UI.Maui overrides it with [MauiDeviceMetadataReporter](#mauidevicemetadatareporter) (`:70-71`).
    - Media picking (ADR-045): [IMediaPickerService](#imediapickerservice) defaults to null because web heads render `InputFile` instead (`:74-75`).
    - Barcode scanning: [IBarcodeScannerService](#ibarcodescannerservice) defaults to null because there is no browser primitive, and the native override is opt-in (`UseCommonBarcodeScanner` in UI.Maui), so even a MAUI head keeps the default until it asks for the camera (`:77-80`).
    - Sensitive file hand-off (the personal-data export): [ISensitiveFileSaver](#isensitivefilesaver) defaults to [NullSensitiveFileSaver](#nullsensitivefilesaver), which presents nothing (`:85`); the comment records that browser heads save through `file-download.js` while MAUI heads stage the file in their own purged folder and share it (`:82-84`).
    - `IDevicePreferences` is the one `TryAddScoped` (`:89`), and the comment says why: on Blazor Server the in-memory fallback must hold per-circuit (per-user) state, never cross-user state (`:87-88`).
    - [IDeepLinkDispatcher](#ideeplinkdispatcher) is a singleton by contract (`:93`) because native code publishes into it from outside any scope; web heads have no native publishers, so the shared buffer is simply inert there (`:91-92`).
    - [IAppLifecycleNotifier](#iapplifecyclenotifier) is registered singleton for the same reason (`:97`), stated by a comment reusing the deep-link dispatcher's rationale: the native window's background/foreground callbacks run outside any scope, and the app-lock overlay listens for them so it can re-arm (`:95-96`).
  - `AddBrowserDeviceCapabilities()` (`DependencyInjection.cs:110`) is what a Blazor Server or WebAssembly host calls after `AddUIShared`. It registers [CapabilitiesJsModule](#capabilitiesjsmodule) scoped first so all browser services share one JS module import per scope or circuit (`:112-113`), then overrides nine contracts with `AddScoped` (`:115-123`): share, clipboard, external links, accessibility announcer, connectivity, device preferences, local cache store, map navigation, and the sensitive file saver ([BrowserSensitiveFileSaver](#browsersensitivefilesaver)). A tenth, [IPasskeyCapability](#ipasskeycapability) to [BrowserPasskeyCapability](#browserpasskeycapability), is scoped because it holds the circuit's WebAuthn autofill callback (`:125-126`). Everything else keeps its null default, which is why web heads have no geolocation, geocoding, speech, media picker, device-metadata report, or local notifications.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) is cited on the class itself (`DependencyInjection.cs:18`), with [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html) and [ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html) cited inline for the push and media groups. The `TryAdd`-then-`Add` ordering is what lets one shared component tree run on three heads with zero host-detection code, and the scoped-versus-singleton split is driven by one question asked per contract: does this hold per-user state on a Blazor Server circuit?
- **Where it's used**: called by `AddUIShared` (`MMCA.Common.UI/DependencyInjection.cs:266`). The public browser helper is called on the Blazor Server side by the shared web-host composition in `MMCA.Common.UI.Web`, right after `AddUIShared` (`MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:107-109`), and directly by each WebAssembly client: ADC at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/Program.cs:39` and Store at `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web.Client/Program.cs:47`.
- **Caveats / not-in-source**: the MAUI-side helper (`AddMauiDeviceCapabilities`) is not in this file; it ships in the `MMCA.Common.UI.Maui` package, which is deliberately outside `MMCA.Common.slnx` and built by dedicated windows jobs ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).


---
[⬅ ADC Application Host, UI Shell & Cross-Module Composition](group-25-adc-host-composition.md)  •  [Index](00-index.md)  •  [Common AI Integration ➡](group-27-common-ai-integration.md)
