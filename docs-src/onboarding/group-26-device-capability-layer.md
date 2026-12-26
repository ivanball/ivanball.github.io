# 26. Device Capability Abstraction Layer (Native Contracts, MAUI, Browser & Fallback Adapters)

**What this chapter covers.** One Blazor component library in `MMCA.Common.UI` renders on three very
different heads: Blazor Server (server-side prerender plus interactive Server circuits), Blazor
WebAssembly (the whole component tree running inside the browser), and MAUI Blazor Hybrid (the same
components inside a native shell on Android, iOS, Windows and macOS). Those heads have wildly different
access to the device. A phone can vibrate, scan a fingerprint, read a QR code with the camera, drop a
local notification and open the system share sheet; a page while it is prerendered on the server can do
none of that; a page live in a browser (WebAssembly or an interactive Server circuit) can do some of it
through web APIs. This group is how one component library talks to all of that hardware without ever
naming a platform type. It is a set of small, single-capability interface **contracts** (biometrics,
geolocation, geocoding and map navigation, speech, push registration, media pick, barcode scanning,
clipboard, screenshot, haptics, share, external links, external OAuth, passkeys, device preferences,
local cache, sensitive file hand-off, local notifications, connectivity, battery, accessibility
announcements, app lifecycle, deep links) plus three families of **adapters** that implement each
contract per host: MAUI-native, browser-JS-interop, and inert fallback. The head chooses which family it
resolves at DI composition time. This is the `[Rubric §18, UI Architecture]` and `[Rubric §22,
Responsive/Cross-Browser]` story in miniature, and the design is
[ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)
(`Website/docs-src/adr/042-device-capability-abstraction.md`).

**The contract-per-capability shape.** Every capability is its own narrow interface under the
`MMCA.Common.UI.Services.Capabilities` namespace, one sub-namespace per area (`Auth`, `Geo`, `Interop`,
`DeviceStorage`, `Notifications` and so on). The contracts are deliberately tiny and transport-agnostic:
they speak in booleans, strings, plain .NET types and framework-owned types, never in a MAUI or a JS
interop type. [IBiometricAuthenticator](#ibiometricauthenticator)
(`MMCA.Common.UI/Services/Capabilities/Auth/IBiometricAuthenticator.cs`) is the clearest example of the
house rule. Availability and outcome are both plain `Task<bool>`, and every failure mode (cancellation,
lockout, error) collapses to `false`, documented right on the member, so a caller never learns of a weaker
path to take: the framework's `BiometricGate` stays locked and offers a retry or a sign-out. Where a capability must return structured data it
does so through a framework-owned type rather than a platform one: [GeoPoint](#geopoint)
(`MMCA.Common.UI/Services/Capabilities/Geo/GeoPoint.cs`) is a `sealed record` latitude/longitude pair
that even carries its own haversine `DistanceKmTo` helper (over an `EarthRadiusKm` of 6371.0) so shared
components never touch a platform location type. [PickedMedia](#pickedmedia)
(`MMCA.Common.UI/Services/Capabilities/Media/IMediaPickerService.cs`, deliberately a class rather than a
record because a record's generic `IEquatable<T>` is a generic WinRT interface that trips CsWinRT AOT
generation (CsWinRT1030) on the windows TFM), [PushDeviceToken](#pushdevicetoken)
(`MMCA.Common.UI/Services/Capabilities/Notifications/IPushDeviceTokenProvider.cs`), and
[LocalNotificationRequest](#localnotificationrequest)
(`MMCA.Common.UI/Services/Capabilities/Notifications/LocalNotificationRequest.cs`) play the same role
for their capabilities. Keeping the contracts in the shared UI layer and the platform types out of them
is the `[Rubric §1, SOLID]` dependency-inversion move that makes the whole layer swappable per host.

**Composition: safe defaults first, head overrides last.** The wiring is a two-phase, last-wins
registration and it is the load-bearing mechanism of the group. `AddUIShared` (in the wider UI group)
calls `AddDeviceCapabilityDefaults` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`),
which `TryAdd`-registers a neutral implementation for **every** contract, so any shared component can
resolve any capability on any head and get a safe default (inert for everything that needs hardware)
rather than a missing-service exception. That method is public for a second reason spelled out on it: a
consumer's bUnit test base registers the same set the production host gets instead of mirroring the list
by hand, because a hand-mirrored list goes stale the moment a new contract ships and the component test
fails with a DI resolution error rather than a useful one (`[Rubric §14, Testability]`). A head then
calls its own registration **after** `AddUIShared` with plain `Add` calls, and because the last
single-service registration wins, those override the defaults, a rule both DI classes document
(`MMCA.Common.UI.Maui/DependencyInjection.cs`). The order is the documented convention rather than a
hard need: a plain `Add` that ran first would win too, because the `TryAdd` would then
skip. Browser heads call `AddBrowserDeviceCapabilities`;
native heads call `AddMauiDeviceCapabilities`, which ships in the separate MAUI-TFM package
`MMCA.Common.UI.Maui`, the one package built outside `MMCA.Common.slnx`
([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). Both DI classes
use the C# `extension(IServiceCollection)` member idiom this codebase favors for registration (see the
[primer](00-primer.md#c-extensiont-types-read-this-once)). The lifetime choices are deliberate and
commented in place: the browser services are `Scoped`, so each Blazor circuit gets its own set, most of
it over one shared JS module import, while the MAUI services are `Singleton` because a native head is
single-user and its stateful services (connectivity, battery) wrap app-global platform events. Two
entries in the MAUI bundle stay scoped: the external-auth broker and the shared JS module, both covered
below.

**Three adapter families.** Each contract has up to three implementations. The **fallback** family sits
beside each contract in its capability namespace and is the Null Object pattern applied wholesale
(`[Rubric §2, Design Patterns]`): [NullBiometricAuthenticator](#nullbiometricauthenticator)
(`MMCA.Common.UI/Services/Capabilities/Auth/NullBiometricAuthenticator.cs`) simply returns `false` from
both members, [NullShareService](#nullshareservice), [NullClipboardService](#nullclipboardservice) and
their siblings do nothing, and
[AlwaysOnlineConnectivityStatusService](#alwaysonlineconnectivitystatusservice) reports permanent
connectivity through an event whose add/remove accessors are deliberately empty because it is never
raised (`MMCA.Common.UI/Services/Capabilities/DeviceStatus/AlwaysOnlineConnectivityStatusService.cs`),
the answer for a head that registers no connectivity source. The Blazor Server and WebAssembly heads
replace it with [BrowserConnectivityStatusService](#browserconnectivitystatusservice), which watches
`navigator.onLine`. The fallbacks are what make it safe for a shared component to call a capability
unconditionally: the null implementation answers "not available here" honestly and the component hides
the corresponding affordance or takes its fallback (the share button copies the link instead). The **MAUI** family lives under `MMCA.Common.UI.Maui.Capabilities` and
wraps the real platform APIs: [MauiExternalLinkService](#mauiexternallinkservice)
(`MMCA.Common.UI.Maui/Capabilities/Interop/MauiExternalLinkService.cs`) opens `http` and `https` in the
system browser and hands the other allowed schemes to the OS launcher, so contact links work inside the
WebView, but first refuses any URI outside the [ExternalLinkScheme](#externallinkscheme) allow-list
(`MMCA.Common.UI/Services/Capabilities/Interop/ExternalLinkScheme.cs`): `http`, `https`, `mailto`,
`tel`, `sms` and `otpauth`, so a data-sourced `intent:`, `file:` or third-party app scheme is never
handed to the OS. The same internal class's `IsSafeHref` decides whether a value may be rendered as an
anchor at all: a relative reference passes, and a scheme that does not parse is refused, so whitespace
or control characters inside a scheme cannot smuggle one past the check (`[Rubric §26, Front-End
Security]`). Its siblings drive MAUI Essentials, the MAUI Community Toolkit, Plugin.LocalNotification
and ZXing.Net.MAUI, or the platform API directly where MAUI has no wrapper (biometrics). Where an
adapter has real decisions to make, they sit apart from the platform calls:
[MauiGeolocationService](#mauigeolocationservice) hands each read to [LocationReader](#locationreader),
which decides when to ask for the permission and which read fits the grant, over
[ILocationPlatform](#ilocationplatform), so that logic is unit-tested without a device, a user who
granted only Android's approximate location is not asked again for the precise one, and a user who
refused is not asked again while the app runs. Assistive technology
is the tidiest illustration of all three families at once:
[IAccessibilityAnnouncer](#iaccessibilityannouncer)
(`MMCA.Common.UI/Services/Capabilities/Accessibility/IAccessibilityAnnouncer.cs`) is a one-method
contract for speaking events a sighted user perceives visually, a live poll opening or the unread badge
incrementing; [BrowserAccessibilityAnnouncer](#browseraccessibilityannouncer) writes into a visually
hidden `aria-live="polite"` region created on first use by the shared JS module
(`MMCA.Common.UI/Services/Capabilities/Accessibility/BrowserAccessibilityAnnouncer.cs`),
[MauiAccessibilityAnnouncer](#mauiaccessibilityannouncer) forwards to `SemanticScreenReader.Default` and
drops the announcement on any platform fault other than a cancellation (no screen-reader integration,
for one), rather than fail the caller over an assistive extra
(`MMCA.Common.UI.Maui/Capabilities/Accessibility/MauiAccessibilityAnnouncer.cs`), and
[NullAccessibilityAnnouncer](#nullaccessibilityannouncer) is the silent default
(`MMCA.Common.UI/Services/Capabilities/Accessibility/NullAccessibilityAnnouncer.cs`). One call site,
right behavior on all three heads, which is `[Rubric §21, Accessibility]` bought at the composition
layer instead of page by page.

**The browser family and its prerender-safe contract.** The **browser** family also sits beside each
contract in its capability namespace and reaches the device through JavaScript interop, but most of it
never calls `IJSRuntime` directly. Except for passkeys and the sensitive-file saver, which own separate
modules, every script-backed browser service depends on [CapabilitiesJsModule](#capabilitiesjsmodule)
(`MMCA.Common.UI/Services/Capabilities/CapabilitiesJsModule.cs`), a lazy accessor built over
[LazyJsModule](group-15-common-ui-framework.md#lazyjsmodule) for the single
`./_content/MMCA.Common.UI/capabilities-interop.js` module registered once per circuit. Its
`InvokeOrDefaultAsync<T>` is the degradation contract that makes browser capabilities usable during
server-side prerender: it wraps the import-and-invoke in a `try` filtered on the shared
`JsInteropFailure.IsUnavailable` set (an un-hydrated prerender, a torn-down circuit, a throwing browser
API, the host's JS interop timeout) and returns `default`, while a cancellation of the caller's own
token still propagates; disposal delegates to the same lazy module. So
[BrowserShareService](#browsershareservice)
(`MMCA.Common.UI/Services/Capabilities/Interop/BrowserShareService.cs`) invoking `shareLink` against
`navigator.share` reads the nullable result as `shared == true` and degrades to "did not share" during
prerender instead of throwing, exactly as the null implementation would; file sharing has no browser
primitive at all, so it answers `false` outright. Plain-text sharing (the in-app diagnostics log, for
instance) is a default interface member on [IShareService](#ishareservice) that answers `false` so the
caller falls back to the clipboard (`MMCA.Common.UI/Services/Capabilities/Interop/IShareService.cs`);
only [MauiShareService](#mauishareservice) overrides it with the native share sheet
(`MMCA.Common.UI.Maui/Capabilities/Interop/MauiShareService.cs`). Not every browser adapter needs the
module: [BrowserMapNavigationService](#browsermapnavigationservice)
(`MMCA.Common.UI/Services/Capabilities/Geo/BrowserMapNavigationService.cs`) composes over the host's
[IExternalLinkService](#iexternallinkservice) instead, because the web has no native maps app, so it
opens a Google Maps search URL in a new tab, registered `Scoped` with its browser siblings. That URL
comes from [MapLaunchUris](#maplaunchuris)
(`MMCA.Common.UI/Services/Capabilities/Geo/MapLaunchUris.cs`), an internal class both heads share so the
per-platform URI shapes are unit-tested in one place. [IMapNavigationService](#imapnavigationservice)'s
`OpenAddressAsync` takes an optional place label beside the address
(`MMCA.Common.UI/Services/Capabilities/Geo/IMapNavigationService.cs`): it becomes the pin name in an
Android `geo:` query and in Apple Maps, is searched together with the address on the web because the
Maps URLs API has no label parameter, and is not applied to the Windows `bingmaps:` address search; a
blank label, or one the address already contains, is ignored.
[MauiMapNavigationService](#mauimapnavigationservice) picks the shape by `OperatingSystem` and reports
`false` on any launcher failure so the caller can fall back
(`MMCA.Common.UI.Maui/Capabilities/Geo/MauiMapNavigationService.cs`). The module is not browser-only
either: a MAUI head registers the same scoped `CapabilitiesJsModule` through
[MauiCapabilitiesJsModuleRegistration](#mauicapabilitiesjsmoduleregistration)
(`MMCA.Common.UI.Maui/Capabilities/Interop/MauiCapabilitiesJsModuleRegistration.cs`), called at the end
of `AddMauiDeviceCapabilities` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), because the sign-in-link,
confirm-email and reset-password pages read their credential out of the URL fragment through it and
resolve it optionally, so a head without it silently reads a null fragment: the sign-in-link page reports the
link as incomplete, the confirm-email page falls back to its manual-entry form, and the reset-password page leaves its address and token fields empty; `BlazorWebView` serves the RCL assets under `_content/` like a browser host, so the module
works unchanged. It is an internal `TryAddScoped`, kept free of MAUI APIs so the framework's plain
`net10.0`/`net11.0` test project can compile it as linked source. That is the `[Rubric §22,
Responsive/Cross-Browser]` and `[Rubric §23, Front-End Performance]` discipline which lets the same
component prerender on the server and hydrate in the browser with no capability check at every call
site.

**Passkeys: a browser-only capability with its own module.** WebAuthn sign-in
([ADR-139](https://ivanball.github.io/docs/adr/139-passkeys-webauthn-opt-in-sign-in.html),
`Website/docs-src/adr/139-passkeys-webauthn-opt-in-sign-in.md`) is the one capability that only the
browser heads back. [IPasskeyCapability](#ipasskeycapability)
(`MMCA.Common.UI/Services/Capabilities/Auth/IPasskeyCapability.cs`) runs the browser half of a ceremony:
an `IsAvailable` flag, `CreateAsync` and `GetAsync` for `navigator.credentials.create` and `.get`, and
three members for autofill (conditional mediation), `IsAutofillAvailableAsync`, `StartAutofillAsync` and
`CancelAutofillAsync`. Options and credentials cross as `JsonElement` in the WebAuthn `*JSON` shapes,
exactly what the API's passkey endpoints take and return, so nothing in between has to understand them,
and the autofill probe is asked before any options are requested for autofill, so opening the sign-in page
in a browser without autofill makes the server store no challenge (a click on the passkey button still
requests one). [BrowserPasskeyCapability](#browserpasskeycapability)
(`MMCA.Common.UI/Services/Capabilities/Auth/BrowserPasskeyCapability.cs`) does not use the shared
capabilities module: it owns a [LazyJsModule](group-15-common-ui-framework.md#lazyjsmodule) over
`./_content/MMCA.Common.UI/passkeys.js`. It reports `IsAvailable` as always true on a browser head and
leaves the per-browser WebAuthn check to the module at ceremony time. Each ceremony runs under its own
five-minute `CeremonyTimeout`, linked to the caller's token, because the prompt waits on a person
finding a security key. Every interop call is guarded by the shared `JsInteropFailure.IsUnavailable`
filter, which matches `InvalidOperationException` (prerender), `JSDisconnectedException`, `JSException`
and `OperationCanceledException` (so also the `TaskCanceledException` of an outlived timeout)
(`MMCA.Common.UI/Common/JsInteropFailure.cs`): the autofill probe and start answer `false`, and a
ceremony degrades to a `null` credential, with an extra condition on the ceremony filter that lets the
caller's own cancellation propagate. Autofill needs a callback from JS into .NET:
[AutofillCallback](#autofillcallback), an internal nested class whose `[JSInvokable]`
`OnAutofillCredential` hands the picked assertion to the caller's delegate, wrapped in a
`DotNetObjectReference` that is replaced on every `StartAutofillAsync` and released on dispose;
`CancelAutofillAsync` is a no-op when the module was never imported. Holding that callback is why the
registration is `Scoped`, one per circuit
(`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). Every other head, MAUI included, keeps
the `TryAdd` default [UnavailablePasskeyCapability](#unavailablepasskeycapability), which reports
unavailable and answers `null` or `false` from every ceremony and autofill call
(`MMCA.Common.UI/Services/Capabilities/Auth/UnavailablePasskeyCapability.cs`), so the shared
[Login](group-15-common-ui-framework.md#login) page and
[PasskeysPanel](group-15-common-ui-framework.md#passkeyspanel) hide the passkey sign-in button and the
add-passkey action there, while the panel still lists, renames and deletes existing passkeys
(`MMCA.Common.UI/Pages/Auth/Login.razor.cs`, `MMCA.Common.UI/Components/Auth/PasskeysPanel.razor`). On a
browser head the Login page also needs the host's `SignIn:OfferPasskeys` opt-in before it offers a
passkey. `[Rubric §11, Security]` and `[Rubric §26, Front-End Security]`.

**Camera scanning, the opt-in capability.** Barcode and QR scanning is a capability that even a native
head does not get from the bundle (the push token provider below is the other one with a native
implementation), and it shows the composition rule taken one step further.
[IBarcodeScannerService](#ibarcodescannerservice)
(`MMCA.Common.UI/Services/Capabilities/Media/IBarcodeScannerService.cs`) is an `IsSupported` flag, an
`EnsureCameraAccessAsync` that requests the camera permission and answers `false` when it is denied so
the caller can explain why scanning did not start, a `ScanAsync` that returns the first decoded payload
or `null`, and a `ScanContinuouslyAsync` session for scanning code after code. A denied permission, a
cancelled scan, an unsupported head, and a cancelled token all collapse to the same `null` (or, for a
session, to a session that simply ends); the one exception that escapes is the caller's own, thrown from
its `onScanned` callback and handed back after the camera surface closes, because swallowing it would
hide the caller's bug; and the contract states outright that the scanned payload is untrusted input to
validate before acting on it (`[Rubric §26, Front-End Security]`). The session member exists for a
check-in desk: each payload goes to the callback, which returns outcome text to show the operator (for
example "Checked in"), and the next scan waits for it. It is a default interface member that loops
`ScanAsync` until a `null`, so an implementation with no continuous surface needs no change; it has
nowhere to show the outcome text, and it treats an `OperationCanceledException` after cancellation as
the session ending rather than a fault. Both the default and the MAUI session skip repeats through
[RepeatScanFilter](#repeatscanfilter)
(`MMCA.Common.UI/Services/Capabilities/Media/RepeatScanFilter.cs`), an internal class over an injected
`TimeProvider`: a camera decodes the code in its frame again and again, and without the filter a
check-in loop would submit the same code about once a second while the operator holds it up. It
remembers only the latest payload, compares ordinally, and restarts the window on every sighting, so a
code held in view is handled once and again only after it has been out of view for the five-second
`RepeatWindow`, fixed in code because it is a property of handheld scanning rather than of an app.
Browsers have no shared camera-scanning primitive, so web heads keep
[NullBarcodeScannerService](#nullbarcodescannerservice)
(`MMCA.Common.UI/Services/Capabilities/Media/NullBarcodeScannerService.cs`) and hide the button. On MAUI
the override is opt-in through `UseCommonBarcodeScanner` rather than folded into the bundle, because a
head that never scans should ship neither the ZXing camera handler nor a camera permission declaration
(`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`). ADC's MAUI head opts in; Store's does not.
[MauiBarcodeScannerService](#mauibarcodescannerservice)
(`MMCA.Common.UI.Maui/Capabilities/Media/MauiBarcodeScannerService.cs`) reports support on Android and
iOS only, requests the camera permission on the main thread before any page opens, because a camera view
opened without it stays black, so a denial or an undeclared permission reads as `null` with no page
shown, then pushes [BarcodeScanPage](#barcodescanpage) modally over the current window page and pops it
once, in a `finally`. Its continuous session keeps one modal page open for the whole session rather than
one per code: on a decode the camera pauses, the callback runs on the main thread with a token that is
also cancelled when the operator ends the session, the text it returns replaces the previous outcome
over the camera view, and detection resumes after a 1.5-second `OutcomeDwell`, which a repeat waits out
too. A callback exception is captured and rethrown with its original stack only after the page is
popped, while a denied camera or a missing window ends the session quietly. The page itself is built in
code rather than XAML so the package ships no compiled resource dictionary, and it is `partial` only
because CsWinRT1028 requires it on the windows TFM
(`MMCA.Common.UI.Maui/Capabilities/Media/BarcodeScanPage.cs`). It restricts decoding to two-dimensional
formats to cut false positives on a shaky handheld frame and detects only while the service waits on
`NextDecodeAsync`: an interlocked flag lets exactly one frame through per wait and the camera pauses on
the hit. The outcome line sits over the bottom of the camera view and is announced to a screen reader,
and `Cancel` ends the session exactly once from any exit path (cancel button, a consumed back gesture so
the service keeps the single pop, disappearance, the caller's token). The subtlest detail is
localization: the two page strings are passed as `Func<string>` delegates and invoked once per scan page
(so once for a whole continuous session), because `UseCommonBarcodeScanner` runs while the app is being built, which is before
[MauiCultureInitializer](#mauicultureinitializer) restores the user's persisted language, so resolving
the text in that call would pin the modal to the device language forever (the registration takes only
the delegate form; there is no overload for fixed text). That is `[Rubric §27, i18n]` showing up
inside a device capability.

**Deep links: one funnel from native navigation into Blazor routing.** The most involved runtime flow in
this group is the deep-link path
([ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html),
`Website/docs-src/adr/043-mobile-deep-links-and-native-oauth-callback.md`).
[IDeepLinkDispatcher](#ideeplinkdispatcher)
(`MMCA.Common.UI/Services/Capabilities/Navigation/IDeepLinkDispatcher.cs`) is the single boundary
between native navigation sources (notification taps, home-screen app actions, app links, QR scans) and
the Blazor router. Native code calls `Publish(route)` with an app-relative route; the shared
`DeepLinkListener` component (in the UI-components group) either receives it live via the
`RouteRequested` event or drains it from a buffer after first render. The default
[DeepLinkDispatcher](#deeplinkdispatcher)
(`MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkDispatcher.cs`) is registered as a singleton
(`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`) because native callers publish into it
from outside any scope, and it does three jobs. First it validates the shape of the route: `Publish`
throws unless `IsAppRelativeRoute` passes, meaning exactly one leading slash followed by a non-slash
character, no backslash, no control character, and no scheme. That check is a security boundary, not
tidiness: an exported Android activity is reachable by an *explicit* intent from any app on the device,
and an explicit intent is not reliably held to the manifest filter's scheme and host constraints, so a
hostile caller could hand over a path like `//attacker.example/p` that resolves protocol-relative against the WebView
base and leaves the app origin entirely (SEC-Common-88 / SEC-ADC-65, `[Rubric §26, Front-End
Security]`). The check is deliberately on the shape and never on the originating host, because a
home-screen widget's host is a placeholder by design. A native head that receives a whole link hands it
to `PlatformDeepLinks.TryPublish` (`MMCA.Common.UI.Maui/Capabilities/Navigation/PlatformDeepLinks.cs`),
which calls `TryComposeRoute` before it publishes. That method builds the route from the link's
still-encoded path, query and fragment, drops scheme and host, and also checks the path once
percent-decoded (no control character, backslash, protocol-relative opening or `..` segment), because
the router decodes before matching; answering `false` lets the platform callback drop a hostile link
silently rather than throw. Second it delivers each route once, to one listener: a route goes only to
the most recently attached listener, because a plain multicast event would fan one QR scan out to every
`DeepLinkListener` in the task and turn one scan into two posts, and the same route published again
within a two-second `DuplicateWindow`, measured on an injectable `TimeProvider`, is dropped as the same
delivery seen twice. Third it solves the cold-start race: `Publish` makes the duplicate check, picks the
listener and writes the single-entry, last-write-wins buffer inside one `Lock`, because doing them as
separate steps would allow an interleaving that drops the route entirely on a warm-boot deep link, where
the native callback thread and the first render are genuinely concurrent; the listener drains it via
`TryConsumePending` under the same lock once it renders, and the chosen handler is invoked outside the
lock so a listener that navigates on the callback never runs under it. The event payload is
[DeepLinkRouteEventArgs](#deeplinkrouteeventargs), a one-property `EventArgs` carrying the app-relative
route (`MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkRouteEventArgs.cs`). One delivery case
the router cannot see on its own: a deep link that lands on the page already showing with only a new
fragment is an anchor jump to the MAUI WebView, which raises no `LocationChanged` for it, so a link page
that reads its emailed credential from the fragment would never notice a second link opened while it is
open (`MMCA.Common.UI/Services/Capabilities/Navigation/SameRouteDeepLinkNotifier.cs`).
[SameRouteDeepLinkNotifier](#sameroutedeeplinknotifier) closes that gap: its static
`IsFragmentOnlyChange` compares scheme, host, port, path and query case-insensitively and requires a
different fragment, and `Notify`, which `DeepLinkListener` calls after such a navigation, raises
`SameRouteNavigated` with the same `LocationChangedEventArgs` a location change would carry. It is
`TryAddScoped`, one per circuit or WebView like the pages that subscribe, and because a head whose
navigation does raise the location change sees both signals, a subscriber must be idempotent for one
link. The link pages subscribe through [LinkLocationSubscription](#linklocationsubscription)
(`MMCA.Common.UI/Services/Capabilities/Navigation/LinkLocationSubscription.cs`), an internal
`IDisposable` that attaches one handler to both `NavigationManager.LocationChanged` and the notifier,
resolving the notifier with `GetService` so a host without the capability registrations still works, and
detaches from both exactly once on dispose. On MAUI the bridge is wired by
[DeviceCapabilitiesInitializer](#devicecapabilitiesinitializer)
(`MMCA.Common.UI.Maui/DeviceCapabilitiesInitializer.cs`), an `IMauiInitializeService` that hooks
`LocalNotificationCenter.Current.NotificationActionTapped` and, skipping dismissals, hands the tapped
notification's `ReturningData` route to [NotificationTapRoute](#notificationtaproute).
`NotificationTapRoute` (`MMCA.Common.UI.Maui/Capabilities/Notifications/NotificationTapRoute.cs`) is an
internal class that applies the same `TryComposeRoute` rule a received link goes through, and it
checks the route twice. Its `TryPublish` publishes a safe route and drops one that is not, logging only
the route's length, instead of throwing out of the plugin's tap callback, where an escape would reach
the process-wide unhandled-error handler. Its `EnsureSchedulable` runs at the other end of the loop:
[MauiLocalNotificationService](#mauilocalnotificationservice) calls it before scheduling, so a caller
bug fails where it was written rather than when the user taps
(`MMCA.Common.UI.Maui/Capabilities/Notifications/MauiLocalNotificationService.cs`), then copies the
[LocalNotificationRequest](#localnotificationrequest)'s `DeepLinkRoute` into the platform request's
`ReturningData`. All of that wiring is installed by `UseMauiDeviceCapabilities` on the `MauiAppBuilder`
(`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`), which also calls `UseLocalNotification()` and
registers the native capability bundle.

**Culture is applied through the same last-wins rule.** Switching language is host-specific too, so it
hides behind [ICultureApplier](group-15-common-ui-framework.md#icultureapplier): `AddUIShared` `TryAdd`s
the web default that force-loads the server `/culture/set` endpoint, and `UseMauiCulture()` (which
`UseMauiDeviceCapabilities` calls, `MMCA.Common.UI.Maui/HostingDependencyInjection.cs`) replaces it with
[MauiCultureApplier](#mauicultureapplier) plus the [MauiCultureInitializer](#mauicultureinitializer)
startup restore, because a hybrid head has no ASP.NET pipeline and would resolve that URL through the
Blazor router, matching no page and rendering not-found
(`MMCA.Common.UI.Maui/Globalization/MauiCultureApplier.cs`). The applier honors only the allowlisted
cultures and persists and activates the culture through [MauiCultureStore](#mauiculturestore) before it
force-loads the WebView, an order the comment calls load-bearing; a culture off the allowlist changes and
saves nothing, but the force-load to the return path still runs, because the caller leaves the whole
navigation to the applier; the store resolves the startup culture
in the same precedence order the web heads get from request localization, the stored explicit choice,
then the device locale matched by language, then the framework default
(`MMCA.Common.UI.Maui/Globalization/MauiCultureStore.cs`), and the initializer applies it inside
`MauiAppBuilder.Build()`, before any window exists, so the first render is already in the right language
(`MMCA.Common.UI.Maui/Globalization/MauiCultureInitializer.cs`). That is
[ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) and `[Rubric §27, i18n]`
meeting this group's composition rule.

**The Day/Dark mode reaches the native chrome before the WebView paints.** The theme preference
([ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)) lives in the WebView's
storage, which nothing native can read until Blazor has started, so without a native copy a cold dark
launch draws the page behind the WebView light first (`MMCA.Common.UI.Maui/Theme/MauiThemeStore.cs`).
[MauiThemeStore](#mauithemestore) is that copy: an internal static class over `Preferences.Default`
under the `mmca.theme` key, read synchronously for the same reason [MauiCultureStore](#mauiculturestore)
is. `Save` writes `"dark"` or `"light"`, `ReadStoredIsDarkMode` maps them back and answers `null` for a
first launch or an unrecognized value, and `ApplyStoredTheme` sets `Application.UserAppTheme` only when
a mode is stored, an application exists, and the theme actually differs, so a first launch keeps
following the OS exactly as the web preference does. Four uses close the loop. The `NativeThemeSync`
layout component, which a hybrid head renders through an `IUIModule`'s `LayoutComponentTypes`, mirrors
every resolved or toggled mode into the store and onto `UserAppTheme`
(`MMCA.Common.UI.Maui/Components/NativeThemeSync.razor`); [MainPageBase](#mainpagebase) applies the
stored mode from its constructor, on the startup path ahead of the first WebView frame
(`MMCA.Common.UI.Maui/MainPageBase.cs`), and hands it to the page as a user-agent token (described with
the shell pieces below); and [MauiInitialThemeModeSource](#mauiinitialthememodesource)
(`MMCA.Common.UI.Maui/Theme/MauiInitialThemeModeSource.cs`) implements
[IInitialThemeModeSource](group-15-common-ui-framework.md#iinitialthememodesource) by reading the store
on every access rather than caching it, so `MmcaThemeProviders` renders its first frame in the stored
mode instead of light-then-dark and a value saved later in the session is never stale. The source is
registered as a singleton in the native bundle (`MMCA.Common.UI.Maui/DependencyInjection.cs`), so the
shared theme components ask one injected question and only the hybrid head answers it from native
storage, the `[Rubric §18, UI Architecture]` move this whole group is built on.

**Wired-but-inert capabilities.** A recurring theme in this layer is capabilities that are fully
registered but do nothing until the head supplies the credentials or configuration their real backing
needs. Native push ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html),
`Website/docs-src/adr/044-native-push-delivery.md`) registers a real
[IPushRegistrationService](#ipushregistrationservice)
(`MMCA.Common.UI/Services/Capabilities/Notifications/IPushRegistrationService.cs`) on MAUI heads
(`MMCA.Common.UI.Maui/DependencyInjection.cs`), and
[MauiPushRegistrationService](#mauipushregistrationservice) does the real orchestration, minting a
stable installation id into device preferences and `PUT`ting the installation to the API's
`Notifications/Devices` endpoint over the authenticated client
(`MMCA.Common.UI.Maui/Capabilities/Notifications/MauiPushRegistrationService.cs`). Registration is
serialized end to end behind a `SemaphoreSlim`, because a token callback on a Firebase thread and the
login pass on the renderer could otherwise both mint an id and leave two server rows for one device; the
interactive permission prompt runs before the lock, so a user still reading the dialog never holds it. A
`409` answer (the id already belongs to another device, say from a restored backup) replaces the id and
retries the `PUT` once. Sign-out's `UnregisterAsync` takes the same lock, so a registration still in
flight cannot `PUT` after the `DELETE` and leave a live row bound to the signed-out user, but it waits
at most the five-second `UnregisterLockWait` and then sends the `DELETE` anyway, so a stuck platform
call never blocks sign-out. A `DELETE` the server refuses does not stop sign-out either; it is logged as
a warning with its status code. What keeps the pipeline inert is the token end: the
[IPushDeviceTokenProvider](#ipushdevicetokenprovider) default is
[NullPushDeviceTokenProvider](#nullpushdevicetokenprovider), which always yields `null`
(`MMCA.Common.UI/Services/Capabilities/Notifications/NullPushDeviceTokenProvider.cs`), so a head that
does not opt in stays registered-but-tokenless
(`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). The credentialed providers do exist in
the MAUI package behind TFM guards, `FcmPushDeviceTokenProvider` on Android and
`ApnsPushDeviceTokenProvider` on iOS/MacCatalyst, registered by `AddMauiPushDeviceTokenProvider`
(`MMCA.Common.UI.Maui/Capabilities/Notifications/FcmPushDeviceTokenProvider.cs`,
`MMCA.Common.UI.Maui/Capabilities/Notifications/ApnsPushDeviceTokenProvider.cs`), but both are
configuration-gated (`Push:Fcm` credentials, `Push:Apns:Enabled`), so a head with no push configuration
stays inert even after calling it. ADC's MAUI head calls it with FCM credentials set and APNs off;
Store's does not call it. The [IExternalAuthBroker](#iexternalauthbroker)
(`MMCA.Common.UI/Services/Capabilities/Auth/IExternalAuthBroker.cs`) defaults to
[UnavailableExternalAuthBroker](#unavailableexternalauthbroker) so web heads keep the
login page's web redirect (each button stores an OAuth state on click, then redirects); its `SignInAsync` answers `ExternalSignInResult.Failed()`
(`MMCA.Common.UI/Services/Capabilities/Auth/UnavailableExternalAuthBroker.cs`). The broker returns
[ExternalSignInResult](#externalsigninresult) rather than a bare `bool`, and never throws for a failed
or dismissed flow: a sealed class with a private constructor, a shared `Success` instance and a
`Failed(errorCode)` factory, which carries the server's refusal code (for example
`Auth.ExternalEmailNotVerified`) so the Login page shows the same mapped refusal the web flow shows
instead of a generic "try again" for a sign-in that can never succeed
(`MMCA.Common.UI/Services/Capabilities/Auth/ExternalSignInResult.cs`). On MAUI the server error in the
callback goes into that factory when it has the shape of an error code (up to 80 ASCII letters, digits,
dots, underscores or hyphens; anything else is dropped, because another app can send a custom-scheme
callback), and a received code ends in `Success`
(`MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs`).
[MauiExternalAuthBroker](#mauiexternalauthbroker) reports `IsAvailable == false` until the head
configures `OAuth:MobileRedirectScheme`, as ADC's head does and Store's does not. It is `Scoped`, unlike
the singletons around it, because it navigates through the circuit's `NavigationManager` after the
system-browser round trip. Media picking is the same shape read the other way:
[IMediaPickerService](#imediapickerservice) exposes `IsSupported`
(`MMCA.Common.UI/Services/Capabilities/Media/IMediaPickerService.cs`) so web heads render a plain
`InputFile` instead, "the affordance switch, not a degraded path"
([ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html)). Biometrics
are the same shape resolved: web heads keep [NullBiometricAuthenticator](#nullbiometricauthenticator),
which reports unavailable so the app-lock toggle stays hidden
(`MMCA.Common.UI/Services/Capabilities/Auth/NullBiometricAuthenticator.cs`), while native heads register
[MauiBiometricAuthenticator](#mauibiometricauthenticator) and the feature stays behind the opt-in
[DevicePreferenceKeys](#devicepreferencekeys) `AppLockEnabled` preference
(`MMCA.Common.UI/Services/Capabilities/DeviceStorage/DevicePreferenceKeys.cs`). This "contract present,
behavior inert" pattern is what lets shared components be written against the full capability surface on
every head: a null default is a truthful "not available", on which the caller hides its affordance or
takes its fallback (copy-link when nothing can share), rather than a stub that lies.

**App lifecycle: the contract that re-arms the app lock.**
[IAppLifecycleNotifier](#iapplifecyclenotifier)
(`MMCA.Common.UI/Services/Capabilities/DeviceStatus/IAppLifecycleNotifier.cs`) reports the app leaving
the foreground and coming back: one `Resumed` event and the two signals a native host calls,
`NotifyEnteredBackground` and `NotifyResumed`. It exists because a hybrid head keeps its Blazor render
tree alive across a background/foreground cycle, so a gate that engages only at first render stays open
for whoever picks the device up next; web heads never raise these events, which is the correct answer
there because there is no app lock on the web. The default [AppLifecycleNotifier](#applifecyclenotifier)
(`MMCA.Common.UI/Services/Capabilities/DeviceStatus/AppLifecycleNotifier.cs`) is TryAdd-registered as a
singleton for the same reason the deep-link dispatcher is, the native callbacks run outside any scope
(`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). It timestamps the background entry
under a `Lock` against an injectable `TimeProvider` that defaults to the system clock, so the interval
is testable rather than wall-clock bound, then raises `Resumed` with the elapsed time, falling back to
`TimeSpan.Zero` for a resume with no matching pause and clamping a negative interval to zero. The
payload [AppResumedEventArgs](#appresumedeventargs)
(`MMCA.Common.UI/Services/Capabilities/DeviceStatus/AppResumedEventArgs.cs`) is one property,
`BackgroundDuration`. The native end is [WindowLifecycleExtensions](#windowlifecycleextensions)
(`MMCA.Common.UI.Maui/WindowLifecycleExtensions.cs`), an `extension(Window)` member whose
`AttachMmcaAppLifecycle` forwards the MAUI window's `Stopped` and `Resumed` events into the notifier; it
resolves the notifier with `GetService` and skips that forwarding when a head registered none, so
calling it is safe on any host, and the doc comment carries the one-call recipe for a head's
`App.CreateWindow` override. The same call keeps the window out of the OS app-switcher snapshot while
app lock is enabled, through [AppSnapshotProtection](#appsnapshotprotection)
(`MMCA.Common.UI.Maui/Capabilities/Auth/AppSnapshotProtection.cs`) wired to the window's `Activated` and
`Deactivated` events. On Android that marks the activity window secure (FLAG_SECURE: blank recents
thumbnail, no screenshots or screen recording of the app); on iOS and Mac Catalyst it covers the window
with an opaque view when it resigns active and lifts it when it becomes active again; Windows has no
switcher snapshot to protect, and with app lock off nothing changes. The enabled flag is read once from
the `AppLockEnabled` preference at attach, never throwing, and then kept current by
[MauiDevicePreferences](#mauidevicepreferences) on every write or removal of that key, so turning app
lock on takes effect before the next trip to the background
(`MMCA.Common.UI.Maui/Capabilities/DeviceStorage/MauiDevicePreferences.cs`). The consumer that closes
the loop is the shared [BiometricGate](group-15-common-ui-framework.md#biometricgate) component, which
subscribes after its first render and unsubscribes on dispose
(`MMCA.Common.UI/Components/Capabilities/BiometricGate.razor.cs`) and re-locks only when the app was
away for at least its `ReLockAfter` threshold, 30 seconds by default, app lock is on and the device
holds a stored session (or the stored session cannot be read, which locks). That threshold is
why the event carries a duration at all: a lock that fired on
every task-switch flicker would train users to defeat it. `[Rubric §26, Front-End Security]` and
`[Rubric §11, Security]`.

**Device preferences and the per-head lifetime split.** [IDevicePreferences](#idevicepreferences)
(`MMCA.Common.UI/Services/Capabilities/DeviceStorage/IDevicePreferences.cs`) stores per-device settings
(reminder lead time, haptics toggle, app-lock) that describe *this device* and never roam to the server,
which is why it is distinct from the server-side per-user preferences. It is three members, a `GetAsync`
that answers a caller-supplied fallback when the value is absent or unreadable, a best-effort
`SetAsync`, and `RemoveAsync`, over a fixed set of supported value types. The three implementations show
the lifetime story clearly: [MauiDevicePreferences](#mauidevicepreferences) persists JSON-encoded values
to native `Preferences.Default` under an `mmca.devicePrefs.` prefix
(`MMCA.Common.UI.Maui/Capabilities/DeviceStorage/MauiDevicePreferences.cs`),
[BrowserDevicePreferences](#browserdevicepreferences) persists the same shape to `localStorage` through
the shared JS module (`MMCA.Common.UI/Services/Capabilities/DeviceStorage/BrowserDevicePreferences.cs`),
and [InMemoryDevicePreferences](#inmemorydevicepreferences) is registered `Scoped` as the default, so a
head that registers neither of the other two holds per-scope state, never shared between users, in a
`ConcurrentDictionary` that does not survive a restart
(`MMCA.Common.UI/Services/Capabilities/DeviceStorage/InMemoryDevicePreferences.cs`). Never storing
secrets here is a documented rule, tokens belong in platform secure storage, which ties this into
`[Rubric §26, Front-End Security]` and `[Rubric §11, Security]`.

**The offline cache and why sign-out has to wipe it.** [ILocalCacheStore](#ilocalcachestore)
(`MMCA.Common.UI/Services/Capabilities/DeviceStorage/ILocalCacheStore.cs`) is the second storage
contract, a small JSON document cache meant for last-known-good UI state for offline rendering (an
offline schedule snapshot, for instance) rather than tokens or a general query cache; the offline write
queue and the pending OAuth attempts of `OAuthFlowStateStore` are kept in it too. It is four members plus an
`IsAvailable` flag: `SetAsync`, `GetAsync`, `RemoveAsync` and `ClearAsync`. `ClearAsync` carries the
security rule and is what
[LocalCacheIdentityTransitionParticipant](group-15-common-ui-framework.md#localcacheidentitytransitionparticipant)
calls on every sign-in, sign-out and server-ended session: snapshots survive process restarts (the
browser store keeps them in plaintext `localStorage`), and their keys identify a *surface* rather than a
user unless a page adds a user scope, so leaving them in place hands the next account on the device the previous account's rows the
first time the network is unavailable; it has no default body on purpose, because a store that forgot it
would fail open and keep the previous account's snapshots (`[Rubric §26, Front-End Security]`). All
three adapters are here. [NullLocalCacheStore](#nulllocalcachestore) is the TryAdd default, unavailable
with reads returning `default`
(`MMCA.Common.UI/Services/Capabilities/DeviceStorage/NullLocalCacheStore.cs`). Every browser head,
Blazor Server included, and every MAUI head replaces it.
[BrowserLocalCacheStore](#browserlocalcachestore) puts the documents in `localStorage` under an
`mmca.localCache.` prefix through the shared JS module
(`MMCA.Common.UI/Services/Capabilities/DeviceStorage/BrowserLocalCacheStore.cs`) and clears by prefix
rather than wiping the origin's storage, registered `Scoped`.
[MauiLocalCacheStore](#mauilocalcachestore)
(`MMCA.Common.UI.Maui/Capabilities/DeviceStorage/MauiLocalCacheStore.cs`) writes one encrypted JSON
document per key into an `mmca-cache` folder. Each document is sealed with AES-256-GCM under a random
key kept outside the folder, with the file name as associated data so a document cannot be read back
under another key's name, and when no key can be kept nothing is written, so the cache never falls back
to plaintext. Keys map to file names one to one: everything outside lowercase ASCII letters, digits, `-`
and `.` is escaped (`_` and uppercase included), so two keys never share a file, even on a
case-insensitive file system. IO stays best-effort: a write goes to a sibling temp file renamed over the
document, so a process kill leaves the previous document rather than a torn one (which matters because
the offline write queue keeps every pending write in one document), and a missing, unreadable or
unopenable document reads as `default`, the unopenable one also deleted. Plaintext documents an earlier
version left are moved, not dropped: before the first read or write of a process each one is sealed into
the current location, and its plaintext goes only once the sealed copy is in place (a file that is not
JSON is deleted). `ClearAsync` deletes the key first, then the folder and the earlier folder, so nothing
written before sign-out can be opened again. The key sits behind
[ILocalCacheKeyStore](#ilocalcachekeystore)
(`MMCA.Common.UI.Maui/Capabilities/DeviceStorage/ILocalCacheKeyStore.cs`), an internal read/write/delete
contract that uses no MAUI API, so the test project compiles it as source with the store. In the app it
is [MauiLocalCacheKeyStore](#mauilocalcachekeystore)
(`MMCA.Common.UI.Maui/Capabilities/DeviceStorage/MauiLocalCacheKeyStore.cs`) over `SecureStorage` under
`mmca_local_cache_key`, every call guarded the way [MauiSecureTokenStore](#mauisecuretokenstore) guards
the tokens, so an OS-invalidated key reads as no key and the store starts over with a new key and an
empty cache. [LocalCacheLocation](#localcachelocation)
(`MMCA.Common.UI.Maui/Capabilities/DeviceStorage/LocalCacheLocation.cs`) picks a folder kept out of
device backups where the platform offers one: Android's no-backup files folder; on iOS and Mac Catalyst
a parent folder marked excluded from backup (the parent, because sign-out deletes the cache folder
itself and a recreated folder would lose the mark). Windows keeps the plain app data folder. It also
names the `LegacyDirectory` earlier versions used. The native bundle composes the three into one
singleton registration (`MMCA.Common.UI.Maui/DependencyInjection.cs`).

**Sensitive files: hand-off without a download, and a staging folder that never outlives the account.**
[ISensitiveFileSaver](#isensitivefilesaver)
(`MMCA.Common.UI/Services/Capabilities/Files/ISensitiveFileSaver.cs`) hands the user a file the caller
already holds in memory, the personal-data export being the motivating case, in whatever way the current
head can receive one. An endpoint that needs the caller's bearer cannot be a plain download link, so the
caller fetches the bytes through its authenticated client first.
[BrowserSensitiveFileSaver](#browsersensitivefilesaver)
(`MMCA.Common.UI/Services/Capabilities/Files/BrowserSensitiveFileSaver.cs`) saves them as a temporary
object URL through its own `file-download.js` module, registered `Scoped` with the browser siblings
(`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`), and the `TryAdd` default
[NullSensitiveFileSaver](#nullsensitivefilesaver) presents nothing
(`MMCA.Common.UI/Services/Capabilities/Files/NullSensitiveFileSaver.cs`). A native head cannot download
through the WebView, so [MauiSensitiveFileSaver](#mauisensitivefilesaver)
(`MMCA.Common.UI.Maui/Capabilities/Files/MauiSensitiveFileSaver.cs`) stages the file and hands it to the
native share sheet, which is where "save to Files" lives on both phone platforms. A calendar file is the
one exception to the share sheet: the calendar apps register only VIEW for `text/calendar`, so the share
sheet never offers them, and the saver first tries [IStagedFileViewer](#istagedfileviewer)
(`MMCA.Common.UI.Maui/Capabilities/Files/IStagedFileViewer.cs`), whose one `TryViewAsync` answers
`false` rather than throw when the platform reports it cannot open the file, so the caller falls back to
sharing. On Android, MAUI's launcher starts the system chooser and answers `true` even when no calendar app
is installed, so that case never reaches the share sheet.
It matches on the media type alone, ignoring a `charset` parameter, and the viewer is an optional
constructor argument, so without one every file is shared. [MauiStagedFileViewer](#mauistagedfileviewer)
(`MMCA.Common.UI.Maui/Capabilities/Files/MauiStagedFileViewer.cs`) opens the file with an
`OpenFileRequest` through `Launcher` on Android and answers `false` on every other platform and on any
launcher failure except a cancellation. The staging location is
[SensitiveFileStagingFolder](#sensitivefilestagingfolder)
(`MMCA.Common.UI.Maui/Capabilities/Files/SensitiveFileStagingFolder.cs`), a dedicated sub-folder of the
platform temp directory named by the head itself: `UseMauiDeviceCapabilities` and
`AddMauiDeviceCapabilities` both take the folder name as a required argument, so no head is left on the
browser-only default, and the constructor rejects anything that is not a single bare folder name, so the
purge can never be pointed outside the temp directory
(`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`, `MMCA.Common.UI.Maui/DependencyInjection.cs`).
Because the folder is dedicated it can be emptied wholesale: `StageAsync` deletes every file in it
before writing the new one under a [SafeFileName](#safefilename)-reduced name, and
`PurgeInBackgroundAsync` deletes the whole folder off the caller's thread, best effort, leaving a locked
folder for the next stage's own purge. Stages and purges run one at a time in the order they were asked
for, so a purge never deletes a file staged after it. A staged copy is
deliberately never deleted right after the share, because Android's share request returns as soon as the
intent launches and a delete then would race the receiving app reading the file. Two hooks run the purge:
[SensitiveFileStagingPurgeInitializer](#sensitivefilestagingpurgeinitializer), an
`IMauiInitializeService` that purges at app start
(`MMCA.Common.UI.Maui/SensitiveFileStagingPurgeInitializer.cs`), and
[SensitiveFileStagingTransitionParticipant](#sensitivefilestagingtransitionparticipant)
(`MMCA.Common.UI.Maui/Capabilities/Files/SensitiveFileStagingTransitionParticipant.cs`), an
[IIdentityTransitionParticipant](group-15-common-ui-framework.md#iidentitytransitionparticipant) that
purges on every sign-in, sign-out and server-ended session, because the app-start purge alone would
leave a previous account's export in place for as long as the process stays alive, the normal case on a
phone. The native bundle registers the folder, viewer, saver and initializer as singletons and adds the
participant with `TryAddEnumerable`. `[Rubric §26, Front-End Security]` and `[Rubric §11, Security]`.

**The native shell pieces that ship beside the contracts.** Several members of this group are not
capability contracts at all but the MAUI-side plumbing that ships with them. The token pipeline is split
in two on purpose: [MauiSecureTokenStore](#mauisecuretokenstore)
(`MMCA.Common.UI.Maui/Services/MauiSecureTokenStore.cs`) is the raw
[ISecureTokenStore](group-15-common-ui-framework.md#isecuretokenstore), holding both tokens in
`SecureStorage` (Android Keystore, iOS Keychain, Windows DPAPI) with every call guarded so an
OS-invalidated keystore entry degrades to one clean re-login rather than an unhandled throw that would
brick the app on launch; it writes the refresh token first and, when either write fails, drops both
entries and rethrows, so storage is never a mismatched pair. The managed half above it is not MAUI code:
the shared
[SecureStoreTokenStorageService](group-15-common-ui-framework.md#securestoretokenstorageservice) in
`MMCA.Common.UI` is the [ITokenStorageService](group-15-common-ui-framework.md#itokenstorageservice)
that adds the expiry check, the single-flight refresh and the end-of-session clear. Both halves are
registered `Scoped` together by `AddCommonMauiTokenStorage()`
(`MMCA.Common.UI.Maui/DependencyInjection.cs`); the split is what keeps the graph acyclic, since storage
depends on the refresher and the refresher depends on the raw store rather than back on storage, and the
`Scoped` lifetime matches the browser siblings so component code depends on one lifetime everywhere.
[MauiDeviceMetadataReporter](#mauidevicemetadatareporter)
(`MMCA.Common.UI.Maui/Services/MauiDeviceMetadataReporter.cs`) is the native
[IDeviceMetadataReporter](group-15-common-ui-framework.md#idevicemetadatareporter): it reads the
device's name, model, manufacturer, platform, idiom and physical-or-virtual type from `DeviceInfo`, adds
a per-install id, and `PUT`s that to `auth/sessions/current/device` over the authenticated `APIClient`,
whose bearer names the session the server records it on. The id is a random GUID minted on first use and
kept under its own `mmca.device.installationId` key in [IDevicePreferences](#idevicepreferences),
because iOS exposes no stable device identifier, and it is deliberately not the push installation id,
which the push service replaces on a collision. The report never throws: a rejected status or an
exception is logged and answers `false`, so the refresh backfill retries and the session keeps its
user-agent description. Web heads keep the `TryAdd` default
[NullDeviceMetadataReporter](group-15-common-ui-framework.md#nulldevicemetadatareporter), since their
sessions are described from the user agent
(`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); the MAUI bundle registers the reporter
as a singleton because the once-per-process backfill is tracked per reporter instance, and it is sent
after each sign-in and, until one report succeeds, after a token refresh.
[MauiAppUserAgentHandler](#mauiappuseragenthandler)
(`MMCA.Common.UI.Maui/Services/MauiAppUserAgentHandler.cs`) is the native head's identity on the wire:
an internal `DelegatingHandler` that replaces, rather than appends to, the platform's default
`User-Agent` on every `APIClient` request with one built once per process by
[AppUserAgent](group-15-common-ui-framework.md#appuseragent) from `AppInfo` and `DeviceInfo`, so the
refresh session the server records at login, register and refresh names the app and the signed-in
devices list reads "{App} app on {Platform}" rather than "Unrecognized device"; a Blazor Server head
forwards the visitor's own header through
[BrowserOriginHandler](group-15-common-ui-framework.md#browseroriginhandler) instead, and a WebAssembly
client's calls leave the browser with its own header.
`AddCommonMauiAppUserAgent()` registers it transient and appends it to the `APIClient` that
`AddUIShared` already registered, so it is called after `AddUIShared`. [MainPageBase](#mainpagebase)
(`MMCA.Common.UI.Maui/MainPageBase.cs`) is the `ContentPage` base a hybrid head's XAML points at: its
constructor applies the stored Day/Dark mode described above, it consumes Android's back button or
gesture (iOS has none), captures the renderer-scoped `IJSRuntime` out of the `BlazorWebView` through a
`TaskCompletionSource`, and forwards the press to
[MauiBackNavigationBridge](group-15-common-ui-framework.md#mauibacknavigationbridge), quitting the app
only when the WebView history is at its root, when the dispatch or the runtime capture fails, or when
the interop throws. On Android it also hands the page native measurements before the first load, hooked
from `OnHandlerChanging`, the last moment before the web view initializes: `MmcaStatusBar/<css px>` and
`MmcaNavigationBar/<css px>` tokens appended to the web view's user agent, because the Android web view
reports `env(safe-area-inset-top)` as 0 on a cold launch and an edge-to-edge app bar would draw under
the status bar; `theme-prepaint.js` in `MMCA.Common.UI` turns each token into a CSS fallback variable
the head's bar spacers can read. The same hook turns on pinch-zoom (WCAG 1.4.4) through the web view's
built-in zoom controls with their on-screen buttons hidden. The same user-agent route carries an
`MmcaTheme/dark|light` token from [MauiThemeStore](#mauithemestore) on Android and, through WKWebView's
application name, on iOS and Mac Catalyst, so a relaunch right after a theme switch paints the mode
saved natively rather than the one the WebView last flushed to its own storage. Two virtuals,
`UseDarkStatusBarIcons` and `UseDarkNavigationBarIcons` (both null by default, so the bar keeps the
platform theme), let a head pick dark or light Android system bar icons. They are applied through the
window's insets controller when the handler attaches and again on every app theme change, immediately
and once more on the next frame, because the platform re-applies its own bar appearance after a theme
change; a protected `OnSystemBarsResync` hook runs first on each pass so a head can restore what it set
at startup (for example by re-running `EdgeToEdge.Enable`) before the icon overrides land.
[MauiPublicLinkBuilder](#mauipubliclinkbuilder)
(`MMCA.Common.UI.Maui/Services/MauiPublicLinkBuilder.cs`) overrides the
[IPublicLinkBuilder](group-15-common-ui-framework.md#ipubliclinkbuilder) so share, copy-link and QR
affordances emit the public web URL pinned in `PublicSite:BaseUrl` rather than the WebView's internal
origin, and it throws at construction when that key is missing. Finally
[MauiErrorHandlingInitializer](#mauierrorhandlinginitializer)
(`MMCA.Common.UI.Maui/MauiErrorHandlingInitializer.cs`), installed by `UseMmcaMauiErrorHandling`
(`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`), hooks the two process-wide last-chance handlers
(`AppDomain.UnhandledException` and `TaskScheduler.UnobservedTaskException`) behind a static guard so a
head that calls the extension twice does not report every crash twice. These are the `[Rubric §11,
Security]`, `[Rubric §25, Navigation & IA]` and `[Rubric §13, Observability & Operability]` concerns
that would otherwise be hand-written in every native head.

**Where this group sits.** The capability contracts are consumed by the shared Blazor components and
pages (the UI-components group), by the connectivity, battery and accessibility surfaces, and by the
deep-link and notification paths. Nothing here references EF Core or a message broker, and only three
types call the API: the push registration service and the device metadata reporter call their endpoints
over the authenticated client, and the external-auth broker opens the API's OAuth endpoint in the system
browser. The rest is presentation-edge adaptation, sitting alongside the rest of `MMCA.Common.UI` at the
top of the dependency flow. Read it as the codebase's answer to a specific hard problem, how to write
device-aware UI once and run it on a server, in a browser, and on a phone, with the platform differences
pushed entirely into injected adapters and the shared components none the wiser. The governing decisions
are [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) (the
abstraction itself, the separate MAUI-TFM package, and the opt-in camera scanner),
[ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)
(deep links and the native OAuth callback),
[ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html) (native push delivery),
[ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html) (managed file
storage and avatars, the backing for the media-picker capability), and
[ADR-139](https://ivanball.github.io/docs/adr/139-passkeys-webauthn-opt-in-sign-in.html) (passkeys, the
browser-only WebAuthn capability).

### ILocalCacheKeyStore

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.DeviceStorage` · `MMCA.Common.UI.Maui/Capabilities/DeviceStorage/ILocalCacheKeyStore.cs` · Level 0 · interface (internal)

- **What it is**: the internal three-member contract for where [MauiLocalCacheStore](#mauilocalcachestore) keeps the key it encrypts its documents with, outside the cache folder.
- **Depends on**: nothing first-party; BCL `Task` and `byte[]` only.
- **Concept introduced**: **key custody kept apart from the ciphertext.** Encrypting a file buys nothing if the key sits next to it: a copy of the app folder or a device backup would carry both halves. This interface names the one place the key lives, and the MAUI registration backs it with the platform secure storage, so the key never touches the cache folder or a backup of it.
  - `[Rubric §26, Front-End Security]` §26 assesses what the client persists and how it is protected. The contract is what lets the offline cache be encrypted at rest without the store ever writing its own key to disk.
  - `[Rubric §14, Testability]` §14 assesses whether behavior can be exercised without the real platform. The interface uses no MAUI API, so the test project compiles it as source alongside the store and supplies its own key store.
- **Walkthrough**
  - `ReadAsync()`: the stored key, or `null` when none is stored or the stored one is unreadable. Absent and unreadable collapse to one answer on purpose: either way the store has to start over with a new key.
  - `WriteAsync(byte[] key)`: stores the key, replacing any previous one, and returns `false` when the platform refused it.
  - `DeleteAsync()`: best effort; the doc comment reasons that a key that cannot be deleted is already unreadable.
- **Why it's built this way**: `null` and `false` instead of exceptions turn every platform failure into two answers the store can act on (create a new key, or skip the write), which keeps the cache best effort end to end. The type is `internal`, so no head can swap the key custody; the one implementation is [MauiLocalCacheKeyStore](#mauilocalcachekeystore).
- **Where it's used**: implemented by [MauiLocalCacheKeyStore](#mauilocalcachekeystore) and consumed only by [MauiLocalCacheStore](#mauilocalcachestore): taken by its constructor, read and, when needed, written in `LoadKeyAsync`, and deleted first in `ClearAsync`. The store's two test classes, `MauiLocalCacheStoreTests` and `MauiLocalCacheStoreEncryptionTests`, reference it (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/DeviceStorage/`).

### MauiErrorHandlingInitializer

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui` · `MMCA.Common.UI.Maui/MauiErrorHandlingInitializer.cs` · Level 0 · class (sealed partial)

- **What it is**: the startup hook that installs the two process-wide last-chance exception handlers for a MAUI head, `AppDomain.UnhandledException` and `TaskScheduler.UnobservedTaskException`, and reports whatever they catch to the app's logger plus an optional crash-reporter callback. A head never constructs it directly: [HostingDependencyInjection](#hostingdependencyinjection)'s `UseMmcaMauiErrorHandling(...)` builds and registers it.
- **Depends on**: no first-party types. Externals: `IMauiInitializeService` (MAUI hosting) as the contract it implements, `Microsoft.Extensions.Logging` for `ILoggerFactory` / `ILogger` and the `[LoggerMessage]` source generator, and the BCL `System.Threading.Lock` type plus `AppDomain` and `TaskScheduler`.
- **Concept introduced**: **the last-chance handler, and why it is an initializer rather than a builder call.** Two managed failure modes escape every `try` a component can write: an exception thrown on a thread nobody is awaiting (which reaches `AppDomain.UnhandledException` immediately before the process dies) and a faulted `Task` nobody observed (which the finalizer thread reports through `TaskScheduler.UnobservedTaskException` after a collection, and which does not end the process). Hooking them needs an `ILogger`, and the container that can supply one only exists once the MAUI app has been built, so the work cannot happen in the builder extension itself. `IMauiInitializeService.Initialize` is the first point where the app and its service provider are both available, which is the same reason [DeviceCapabilitiesInitializer](#devicecapabilitiesinitializer) lives at this layer.
  - `[Rubric §13, Observability & Operability]` §13 assesses whether failures become visible signals instead of silence. This turns two categories of otherwise-invisible failure into a `Critical` log entry under a dedicated category, `MMCA.Common.UI.Maui.UnhandledException`, and gives an app one hook to forward the same event to a real crash reporter.
  - `[Rubric §29, Resilience & Business Continuity]` §29 assesses graceful behavior at the edges. The unobserved-task path also calls `SetObserved()`. The source comment gives the reason as keeping a faulted fire-and-forget task from killing the process at the next collection, but on .NET 10 and 11 such a task never ends the process, observed or not, so the call is harmless and what the handler really adds is the report.
  - `[Rubric §33, Developer Experience]` §33 assesses the ceremony a developer pays for a working host. One registration in `MauiProgram` covers the whole process, and no component has to remember anything.
- **Walkthrough**: two public constants name the source tags handed to the callback, `AppDomainSource` = `"AppDomain"` and `TaskSchedulerSource` = `"TaskScheduler"`, so a crash reporter can branch on which path fired without string-matching a message. The logger category is a private constant. The once-guard is deliberately **static**: `HookSync` (a `Lock`) and the `_hooked` flag, because the events themselves are process-wide statics and a head that called the builder extension twice would otherwise report every crash twice. Instance state is only the optional callback `_onUnhandled` and the resolved `_logger`. The constructor takes the callback and nothing else. `Initialize(IServiceProvider)` null-guards its argument, resolves the logger with `GetService<ILoggerFactory>()?.CreateLogger(...)` rather than `GetRequiredService` so a head that configured no logging still gets the handlers and the callback (it just has nowhere to write), then calls `HookOnce(this)`. `HookOnce` takes the lock, returns immediately if already hooked, otherwise sets the flag and subscribes both handlers; the write lives in a static method precisely because the state it writes is static (S2696), and the first initializer instance to run owns the handlers for the life of the process. `OnAppDomainUnhandledException` reads `e.ExceptionObject`, which is typed as `object` because the runtime can surface a throw that is not a CLR exception at all, and substitutes a stand-in `InvalidOperationException` so the report shape stays uniform for every callback consumer. `OnUnobservedTaskException` calls `e.SetObserved()` **first**, ahead of anything that can throw, then reports `e.Exception` or a stand-in. Both handler bodies wrap everything in a catch-all with CA1031 suppressed and the reason inline: on the last-chance path there is no outer handler left to tell, and the logger may be the very thing that just failed. `Report` logs when a logger exists and then invokes the callback, and the log itself is a source-generated `[LoggerMessage]` method at `LogLevel.Critical` whose one placeholder is the source tag.
- **Why it's built this way**: the ordering rules that govern the rest of this group do not apply to this one call, and the XML doc on `UseMmcaMauiErrorHandling` says so: because the handlers are installed when the app is *built*, a logging provider registered after the call is still picked up (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`). The swallow-everything handler bodies are a deliberate trade: a crash reporter that throws on the last-chance path replaces one crash with a worse one. The static once-guard is the only correct shape given that the underlying events are process-wide.
- **Where it's used**: registered as an `IMauiInitializeService` singleton **instance** (not a type registration, because the callback has to be captured) by `UseMmcaMauiErrorHandling(...)` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`). Both MAUI heads call it with no callback: ADC at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs` and Store at `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiProgram.cs`, each with an inline comment restating that the order of the call does not matter.
- **Caveats / not-in-source**: this catches managed exceptions only. Anything that never becomes a CLR exception (a native crash such as SIGSEGV, an Objective-C `NSException` on iOS, an Android ANR, a stack overflow, or a fail-fast) tears the process down below the runtime and no managed handler runs, so a head needing full crash coverage still pairs this with a platform crash reporter (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`). Neither head supplies an `onUnhandled` callback, so the logger is the only place their reports go, and the only logger provider either head registers is the in-memory one from `AddInAppDiagnostics`: the `AppDomain` report of a process-ending exception is lost with the process. No test in MMCA.Common references this type.

### MauiLocalCacheKeyStore

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.DeviceStorage` · `MMCA.Common.UI.Maui/Capabilities/DeviceStorage/MauiLocalCacheKeyStore.cs` · Level 1 · class (internal sealed)

- **What it is**: the MAUI [ILocalCacheKeyStore](#ilocalcachekeystore), keeping the offline cache's document key Base64-encoded under one `SecureStorage` entry (Android Keystore, iOS Keychain, Windows DPAPI).
- **Depends on**: [ILocalCacheKeyStore](#ilocalcachekeystore); MAUI Essentials `SecureStorage.Default`; BCL `Convert` for Base64.
- **Concept**: the guarded secure-storage pattern [MauiSecureTokenStore](#mauisecuretokenstore) applies to the auth tokens, reused for one key. The OS invalidates secure entries on its own schedule and the raw API then throws a platform exception, so every call is guarded and an unreadable key reads as no key; the store then starts over with a new key and an empty cache.
  - `[Rubric §29, Resilience & Business Continuity]` §29 assesses graceful behavior when a dependency fails. An OS-invalidated keystore entry costs the user the cached documents (queued offline writes included), not a crash on launch.
- **Walkthrough**
  - `StorageKey = "mmca_local_cache_key"`: the single secure-storage entry name.
  - `ReadAsync()`: reads the entry and Base64-decodes it, returning `null` for a missing or empty value. Any exception removes the entry and returns `null`; the catch-all carries a CA1031 suppression with the reason inline, that the platform exception type differs per OS and none of them are recoverable here.
  - `WriteAsync(byte[] key)`: null-guards the key, stores the Base64 string and returns `true`; any exception removes the entry and returns `false`, which the caller treats as "do not cache".
  - `DeleteAsync()` calls the private `Remove()`, itself wrapped in a catch-all, because an entry that can be neither read nor deleted is overwritten by the next write.
- **Why it's built this way**: removing the entry after a failed read or write means the next write starts from a clean slot instead of hitting the same broken entry every launch. Base64 is there because the `SecureStorage` calls take and return strings.
- **Where it's used**: constructed directly, not resolved, inside the `ILocalCacheStore` factory in [DependencyInjection](#dependencyinjection)'s `AddMauiDeviceCapabilities` (`MMCA.Common.UI.Maui/DependencyInjection.cs`). It has no other consumer.
- **Caveats / not-in-source**: no test references this class; the store's tests exercise the [ILocalCacheKeyStore](#ilocalcachekeystore) contract instead, so the `SecureStorage` behavior itself is untested here.

### MauiLocalCacheStore

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.DeviceStorage` · `MMCA.Common.UI.Maui/Capabilities/DeviceStorage/MauiLocalCacheStore.cs` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [ILocalCacheStore](#ilocalcachestore): one JSON document per key in a dedicated folder, each sealed with AES-256-GCM under a random key held in platform secure storage, with all IO best effort so a failed write or an unreadable file reads as `default`.
- **Depends on**: [ILocalCacheStore](#ilocalcachestore) and [ILocalCacheKeyStore](#ilocalcachekeystore); BCL `System.IO`, `System.Security.Cryptography` (`AesGcm`, `RandomNumberGenerator`) and `System.Text.Json`, plus `Microsoft.Extensions.Logging`. It uses no MAUI API, so the test project compiles the file as source; the platform folder choice lives in [LocalCacheLocation](#localcachelocation).
- **Concept introduced**: **on-device state that outlives the network, encrypted at rest.** Unlike [IDevicePreferences](#idevicepreferences), which holds settings the user chose, this holds server data the app may need to redraw without a network, and the offline write queue keeps every pending write in ONE document here. Three mechanisms carry it. Authenticated encryption binds each document to its file name as associated data, so a document cannot be read back under another key's name. A write goes to a sibling temp file that replaces the document in one rename, so a process kill or a cancelled token leaves the previous document intact instead of a torn queue. And plaintext documents from earlier versions are sealed and moved, not dropped, because they include the user's pending work.
  - `[Rubric §29, Resilience & Business Continuity]` §29 assesses degradation under dependency failure. Paired with [IConnectivityStatusService](#iconnectivitystatusservice), the cache lets shared components render a snapshot when the API is unreachable, and the atomic rename keeps queued writes from being lost to a mid-write kill.
  - `[Rubric §26, Front-End Security]` §26 assesses what the client persists and how it is protected. Cached server data and queued writes are unreadable without the secure-storage key, and when no key can be kept nothing is written: the cache never falls back to plaintext.
  - `[Rubric §30, Compliance/Privacy]` §30 assesses whether personal data is removed when it should be. `ClearAsync` deletes the folder, the folder earlier versions used, and the key, so nothing cached before it can be opened again. [LocalCacheIdentityTransitionParticipant](group-15-common-ui-framework.md#localcacheidentitytransitionparticipant) calls it on every identity transition: a sign-in, a sign-out and a session ended on the server.
- **Walkthrough**
  - Constants: the public `FolderName = "mmca-cache"`, the `.json` and `.tmp` extensions, and the sealed layout `[format][nonce][tag][ciphertext]`: a one-byte `FormatVersion = 1`, a 32-byte key, a 12-byte nonce and a 16-byte tag, so a 29-byte header. The format byte is never the first byte of a JSON text, so an earlier plaintext document never passes for a sealed one.
  - Fields: the folder, the optional legacy folder, the key store, an optional logger, a `Lock`, and `_keyLoad`, the one key load every caller shares, reset by `ClearAsync` and retried after a load that could not keep a key.
  - The `internal` constructor guards the folder and key store and drops the legacy folder when it is blank or the same folder as the target (comparing full paths in `IsSameFolder`).
  - `IsAvailable`: `true`.
  - `SetAsync<T>(string key, T value, CancellationToken = default)`: guards the key, awaits the document key and returns without writing when none could be kept, otherwise serializes to UTF-8 and hands off to `WriteSealedAsync`. A caller cancellation propagates and the previous document stays.
  - `GetAsync<T>(string key, CancellationToken = default)`: returns `default` without a key or without a file; otherwise reads the bytes, opens them, and deletes a document that will not open (a torn file or one sealed under another key) before deserializing. `IOException`, `UnauthorizedAccessException` and `JsonException` collapse to `default`.
  - `RemoveAsync(string key, CancellationToken = default)`: deletes the key's file quietly.
  - `ClearAsync(CancellationToken = default)`: deletes the key first, so a load racing it finds no key and starts over with a new one, then the folder and the legacy folder, then resets `_keyLoad` under the lock.
  - `ToFileName(string key)`: a one-to-one mapping. Lowercase ASCII letters, digits, `-` and `.` stay; every other character, `_` and uppercase included, becomes `_` plus two lowercase hex digits per UTF-8 byte (`IsKeptAsIs`). Escaping `_` makes it reversible, and escaping uppercase stops a case-insensitive file system from merging two keys.
  - `Seal` fills a random nonce and encrypts with `AesGcm`, passing the UTF-8 file name as associated data. `Open` rejects anything shorter than the header or with the wrong format byte and maps a `CryptographicException` (wrong key, altered bytes, another file name) to `null`.
  - `WriteSealedAsync`: seals, writes `<file>.<guid>.tmp`, then `File.Move(tempPath, path, overwrite: true)`; an IO failure returns `false` and keeps the previous document, and the `finally` always deletes the temp file.
  - `GetKeyAsync`: under `_keySync` it reuses the shared load unless that faulted or was cancelled, awaits it through `WaitAsync` with the caller's token, and clears it when it returned `null` so the next call tries again.
  - `LoadKeyAsync`: anything other than a stored 32-byte key is replaced by a fresh random one, and a refused write returns `null`, leaving plaintext documents where they are. A newly created key means any sealed document already in the folder was sealed under a key the OS dropped, so those are deleted BEFORE anything is sealed under the new key (`DeleteSealedDocuments`). It then moves plaintext documents from the legacy folder (removing that folder once empty) and from the store's own folder, and logs once how many non-JSON files it deleted, through a `LoggerMessage.Define` warning.
  - `MovePlaintextDocumentsAsync`: deletes temp files a killed write left, keeps sealed documents in the store's folder but deletes sealed ones found elsewhere, deletes and counts plaintext that is not JSON (parsed BOM-tolerant by `ReadPlaintextJson`), and seals the rest. From another folder the plaintext file goes only after its sealed copy is in place; in the same folder the rename replaces it.
- **Why it's built this way**: the folder now holds the user's pending writes, not only a redraw snapshot, so it is encrypted at rest under a key the OS keystore guards, yet it stays best effort: no key, a torn file, a wrong key and a refused write all read as `default` or a skipped write, degrading to a live fetch rather than an error. File-per-key JSON keeps the store free of an embedded database to ship or migrate. The one-to-one file name mapping matches the browser store, which keeps keys verbatim, so two distinct keys never share a file. [ADR-144](https://ivanball.github.io/docs/adr/144-offline-writes-and-delta-reads.html) (offline writes and delta reads) and [ADR-136](https://ivanball.github.io/docs/adr/136-installable-web-app-service-worker.html) (installable web app) both reference this store.
- **Where it's used**: registered as the `ILocalCacheStore` singleton through a factory in `AddMauiDeviceCapabilities` that passes the folder from [LocalCacheLocation](#localcachelocation), a new [MauiLocalCacheKeyStore](#mauilocalcachekeystore), the legacy folder and an optional `ILogger<MauiLocalCacheStore>` (`MMCA.Common.UI.Maui/DependencyInjection.cs`). Siblings are [BrowserLocalCacheStore](#browserlocalcachestore) and the permanently unavailable [NullLocalCacheStore](#nulllocalcachestore) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). Covered by `MauiLocalCacheStoreTests` and `MauiLocalCacheStoreEncryptionTests` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/DeviceStorage/`).
- **Caveats / not-in-source**: a caller's token stops only that caller's wait, not the shared key load, and the plaintext move writes with `CancellationToken.None`, so the first read or write of a process can take as long as the move does. Not determinable from source: how large an earlier plaintext cache gets in practice, and so how long that first call takes.

### LocalCacheLocation

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.DeviceStorage` · `MMCA.Common.UI.Maui/Capabilities/DeviceStorage/LocalCacheLocation.cs` · Level 2 · class (internal static)

- **What it is**: resolves where [MauiLocalCacheStore](#mauilocalcachestore) keeps its documents, a folder the platform leaves out of device backups (except on Windows, which keeps the plain app data folder), and names the folder earlier versions kept plaintext documents in.
- **Depends on**: [MauiLocalCacheStore](#mauilocalcachestore) for `FolderName`; MAUI `FileSystem.AppDataDirectory`; Android `Application.Context.NoBackupFilesDir`; Apple `Foundation.NSUrl` and `NSNumber`.
- **Concept**: per-platform backup exclusion behind one compile-time switch. Android uses the app's no-backup files folder, which Auto Backup never copies; iOS and Mac Catalyst mark a parent folder excluded from iCloud and computer backups (the parent, because sign-out deletes the cache folder itself and a recreated folder would lose the mark); Windows keeps the app data folder.
  - `[Rubric §30, Compliance/Privacy]` §30 assesses where personal data is allowed to travel. On Android, iOS and Mac Catalyst, keeping the cache out of device backups keeps cached server data and queued writes on the device that produced them.
- **Walkthrough**
  - `LegacyDirectory`: `mmca-cache` under `FileSystem.AppDataDirectory`, the earlier plaintext location.
  - `Resolve()`: `mmca-cache` under the platform's no-backup root.
  - Android: `NoBackupFilesDir?.AbsolutePath`, falling back to the app data folder when it is null.
  - iOS and Mac Catalyst: an `mmca-no-backup` folder under app data, created and marked with `NSUrl.IsExcludedFromBackupKey`. `IOException` and `UnauthorizedAccessException` are swallowed as best effort, because the documents are sealed under a key that is not backed up either.
  - Every other target: the app data folder itself.
- **Why it's built this way**: keeping the platform calls here leaves [MauiLocalCacheStore](#mauilocalcachestore) free of MAUI API so its tests compile it as source. On the fallback target `Resolve()` and `LegacyDirectory` are the same folder, which the store's constructor recognizes and treats as no legacy folder, so the plaintext move runs in place.
- **Where it's used**: only the `ILocalCacheStore` factory in [DependencyInjection](#dependencyinjection)'s `AddMauiDeviceCapabilities` (`MMCA.Common.UI.Maui/DependencyInjection.cs`).
- **Caveats / not-in-source**: the result of `SetResource` and its error are discarded, so an iOS folder the OS refused to mark is not reported. Not determinable from source: whether a given iOS version honors the mark for every backup path.

### MainPageBase

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui` · `MMCA.Common.UI.Maui/MainPageBase.cs` · Level 2 · class (abstract)

- **What it is**: the base `ContentPage` for a MAUI Blazor Hybrid head whose XAML hosts a single `BlazorWebView`. It intercepts the platform back button (Android's back button or gesture; iOS has none) and forwards it into the WebView's own history stack, quitting the app when the WebView has nowhere left to go or cannot be asked.
- **Depends on**: first-party, [MauiBackNavigationBridge](group-15-common-ui-framework.md#mauibacknavigationbridge) and its [BackNavigationResult](group-15-common-ui-framework.md#backnavigationresult) return type, imported from `MMCA.Common.UI.Services.Navigation`, and [MauiThemeStore](#mauithemestore) from `MMCA.Common.UI.Maui.Theme`. Externals: `ContentPage`, `MainThread` and `Application.Current` (MAUI), `Microsoft.AspNetCore.Components.WebView.Maui.BlazorWebView`, and `Microsoft.JSInterop.IJSRuntime`.
- **Concept introduced**: **a native gesture routed into web history.** A hybrid head has two navigation stacks that know nothing about each other: the native page stack and the WebView's `history`. A hybrid head shows its whole Blazor UI in one native page, so a back press on it that nothing in the web view takes leaves the app. MAUI's own Android `BlazorWebView` handler registers a back callback, but it steps the web view back only while that view has window focus and reports history. This type does not rely on it: it turns the gesture that reaches the page into a question asked of the web stack first, and treats "exit the app" as the answer of last resort.
  - `[Rubric §25, Navigation & IA]` §25 assesses whether navigation intent is modeled coherently across every entry point. Funnelling the hardware gesture through the same history the Blazor router drives keeps one navigation model instead of two competing ones.
  - `[Rubric §18, UI Architecture]` §18 assesses how much host-specific plumbing leaks into app code. Because the base owns the whole interception, a head adopts it in two edits: point the XAML root element at this type, and override `HostWebView` to return the `x:Name`d control.
  - `[Rubric §29, Resilience & Business Continuity]` §29 assesses graceful behavior at edge states. Every failure path here (WebView not hydrated, dispatch refused, interop threw) ends in a clean quit rather than a swallowed gesture or an unhandled exception.
- **Walkthrough**: the protected constructor calls `MauiThemeStore.ApplyStoredTheme()` first (`MauiThemeStore` is [MauiThemeStore](#mauithemestore)), so the page behind the `BlazorWebView` starts in the persisted Day/Dark mode ([ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)) instead of flashing the OS theme until Blazor's first render; `NativeThemeSync` keeps it in sync afterwards. `HostWebView` is an abstract protected property: the XAML-generated `x:Name` field is private to the derived partial class, so the base can only reach the control through an override. `OnBackButtonPressed()` starts `HandleBackAsync()` without awaiting it and returns `true`, which consumes the gesture immediately and lets the decision complete asynchronously. `HandleBackAsync()` then bridges a synchronous API to async work: `BlazorWebView` only exposes the `Action<IServiceProvider>` dispatch overload, so the method creates a `TaskCompletionSource<IJSRuntime?>`, calls `HostWebView.TryDispatchAsync(...)` with the tiny `CaptureJsRuntime` callback that resolves the renderer-scoped `IJSRuntime` into that source, and awaits the task outside the dispatch context. Two guards quit early: dispatch refused and a null `IJSRuntime`. Otherwise it delegates to `MauiBackNavigationBridge.HandleBackPressedAsync(jsRuntime)` and quits only when the returned result reports `AtRoot`. Quitting is a two-hop helper: `QuitApp()` marshals back with `MainThread.BeginInvokeOnMainThread` and `QuitOnMainThread()` calls `Application.Current?.Quit()`. A deliberate catch-all wraps the whole body with CA1031 suppressed and the reason inline, that the interop failure modes differ per platform and none of them are recoverable here, degrading to a clean exit. `UseDarkStatusBarIcons` is a virtual `bool?` defaulting to `null`: `true` asks for dark Android status bar icons over a light app bar, `false` for light icons over a dark one, and `null` leaves the platform theme in charge; other platforms ignore it. `UseDarkNavigationBarIcons` is its sibling for the Android navigation bar, also a virtual `bool?` defaulting to `null` and applied together with the status bar answer, at attach and on every app theme change. The rest of the native plumbing is platform-conditional.
  Under `#if ANDROID`, `OnSystemBarsResync(Activity, AppTheme)` is a protected virtual hook that does nothing by default: it runs before the bar icon appearance is applied, because the platform re-applies its theme's own bar appearance (the navigation-bar scrim among it) after a theme change, so a head overrides it to restore what it set at startup, for example by calling `EdgeToEdge.Enable` again with its own `SystemBarStyle`. `OnHandlerChanged` re-syncs the bars once the page's handler, and with it the activity window, exists, and subscribes once (guarded by `_statusBarAppearanceHooked`) to `Application.RequestedThemeChanged` so every Day/Dark toggle re-syncs them on the main thread. `ResyncSystemBars` applies the appearance immediately and posts a second pass to the decor view for the next frame, after the platform has re-applied its theme's bar appearance. `ApplySystemBarAppearance` does nothing when there is no current activity or decor view; otherwise it calls the hook first with `Application.Current?.RequestedTheme` (falling back to `AppTheme.Unspecified`), since an override that re-runs `EdgeToEdge.Enable` resets the icon appearance, and then, through `WindowCompat.GetInsetsController`, sets `AppearanceLightStatusBars` and `AppearanceLightNavigationBars` from the two overrides, leaving a bar whose override answers `null` as the platform set it. `OnHandlerChanging` runs before the native web view exists, which is the first moment `HostWebView` exists and the last before the web view initializes, and subscribes once (guarded by `_statusBarHookAttached`) to `BlazorWebViewInitialized`. That handler first turns on pinch-zoom for WCAG 1.4.4: the page's viewport meta allows zoom, but the Android web view zooms only when its settings support it, so it enables zoom support and the built-in zoom controls while hiding their on-screen buttons. It then concatenates three user agent tokens and appends them when any is non-empty: `MmcaStatusBar/<css px>` and `MmcaNavigationBar/<css px>`, each produced by `SystemBarToken`, which reads the named platform dimension, converts it to CSS pixels using the display density, and yields an empty string when the dimension id or a positive height is missing, plus the theme token below. The reason: an edge-to-edge head pads `index.html` with `env(safe-area-inset-top)`, which the Android web view reports as 0 on a cold launch, so the app bar drew under the status bar; `theme-prepaint.js` (MMCA.Common.UI) turns the tokens into `--mmca-status-bar-fallback` and `--mmca-navigation-bar-fallback`, and the `.status-bar-safe-area` rule in the shared `app.css` sizes the head's spacer with `max(env(safe-area-inset-top, 0px), var(--mmca-status-bar-fallback, 0px))`; the navigation bar height is resolved by the system for the active mode, three-button or gesture.
  Under `#if IOS || MACCATALYST`, `OnHandlerChanging` instead subscribes once (guarded by `_themeHookAttached`) to `BlazorWebViewInitializing`, because WKWebView fixes its user agent when it is created. The handler appends the theme token to the configuration's `ApplicationNameForUserAgent`, the documented way to extend WKWebView's default user agent. On Android, iOS and Mac Catalyst `ThemeToken()` maps `MauiThemeStore.ReadStoredIsDarkMode()` to ` MmcaTheme/dark`, ` MmcaTheme/light`, or an empty string on a first launch. The natively saved value wins over the WebView's own storage, which flushes lazily, so after a quick kill `theme-prepaint.js` paints the relaunch's first frame from the mode saved last.
- **Why it's built this way**: the bridge itself lives in `MMCA.Common.UI` so the JS interop module ships with the shared UI package, and this page is the thin native adapter over it. The bridge reports `Handled` / `AtRoot` rather than navigating on its own, precisely so the native side decides what "no history left" means. Owning no XAML of its own keeps the base adoptable by any head regardless of what that head's page declares: the class doc spells out the two-edit adoption, an `xmlns:maui` root element swap plus the `HostWebView` override. This is the same host-adapter shape as the rest of the group ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)), applied to a navigation gesture rather than a device API.
- **Where it's used**: both MAUI heads derive from it. ADC names the base in its XAML root element and in code-behind (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MainPage.xaml.cs`), answers `UseDarkStatusBarIcons => false` because the strip under the status bar is the dark app bar colour in both themes, and overrides `OnSystemBarsResync` to re-run `EdgeToEdge.Enable` with a navigation-bar style that follows the app theme rather than the system one. Store's code-behind declares no base at all because the XAML root element supplies it, leaving the `HostWebView` override plus `UseDarkStatusBarIcons => StatusBarIcons.UseDarkIcons`: dark icons over its petal pink app bar, except while the cart drawer is open in Dark mode (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MainPage.xaml.cs`). Neither head overrides `UseDarkNavigationBarIcons`. The bar icon rules, the navigation bar token and the theme token are pinned by `StatusBarIconAppearanceTests`, `NavigationBarFallbackTests` and `NativeThemePrepaintTests` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Layout/`), which read `MainPageBase.cs` as embedded text because no test project targets a MAUI TFM. No test pins the `MmcaStatusBar` token.
- **Caveats / not-in-source**: whether a given gesture reaches `OnBackButtonPressed` at all is platform behavior, not visible here (the class doc names Android's back button or gesture and says iOS has none). The history check itself is `tryGoBack()` in `MMCA.Common.UI/wwwroot/nav-interop.js`: it reports the root at once when the history holds a single entry, otherwise it calls `history.back()` and reports the root when no `popstate` arrives within 400 ms, because `history.length` counts forward entries too.

### MauiDevicePreferences

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.DeviceStorage` · `MMCA.Common.UI.Maui/Capabilities/DeviceStorage/MauiDevicePreferences.cs` · Level 2 · class (sealed)

- **What it is**: the MAUI adapter for [IDevicePreferences](#idevicepreferences), a typed key/value store for per-device settings backed by `Preferences.Default`. It also keeps app-switcher snapshot protection in step with the app-lock setting.
- **Depends on**: [IDevicePreferences](#idevicepreferences), [DevicePreferenceKeys](#devicepreferencekeys) and [AppSnapshotProtection](#appsnapshotprotection); MAUI Essentials `Preferences`; BCL `System.Text.Json`.
- **Concept introduced**: device-scoped client state under string keys. The framework's one shared key, the app-lock setting, is named in [DevicePreferenceKeys](#devicepreferencekeys); every other key belongs to the consumer that writes it.
  - `[Rubric §19, State Management]` §19 assesses whether each piece of state has a clear owner and lifetime. These values describe *this device* (app lock enabled, session reminders on) and deliberately never roam with the account, which is why they live here rather than in a server-side profile.
  - `[Rubric §26, Front-End Security]` §26 assesses what the client persists. The XML doc is explicit that secrets never belong here: those go to `SecureStorage`. The app-lock key additionally drives snapshot protection, so the app-switcher preview is hidden from the moment app lock is turned on.
- **Walkthrough**
  - `KeyPrefix = "mmca.devicePrefs."`: every key is namespaced under one prefix, mirroring the browser adapter so key/value semantics hold on every head.
  - `GetAsync<T>(string key, T fallback, CancellationToken = default)`: guards the key with `ArgumentException.ThrowIfNullOrWhiteSpace`, reads the prefixed raw string and returns `fallback` when absent, then JSON-deserializes, returning `fallback` on a null result or on `JsonException`.
  - `SetAsync<T>(string key, T value, CancellationToken = default)`: guards the key, writes `JsonSerializer.Serialize(value)` under the prefixed key, and when the key is `DevicePreferenceKeys.AppLockEnabled` calls `AppSnapshotProtection.SetEnabled(value is true)`, so snapshot protection follows app lock from this write on rather than from the next launch.
  - `RemoveAsync(string key, CancellationToken = default)`: guards the key and removes the prefixed entry; removing the app-lock key turns snapshot protection off.
- **Why it's built this way**: JSON-encoding every value under one prefix gives the same typed store across MAUI and browser heads with no per-type platform code, and a bad key is caught immediately while a corrupt value degrades to the caller's `fallback` rather than throwing into a render path. Hooking the app-lock key at the store means every screen that toggles app lock updates snapshot protection without knowing it exists.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`); siblings are [BrowserDevicePreferences](#browserdevicepreferences) and the volatile `TryAdd` default [InMemoryDevicePreferences](#inmemorydevicepreferences), which is registered *scoped* rather than singleton so one scope's preferences never leak across users (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). Consumers include the shared `AppLockSettingCard` and [BiometricGate](group-15-common-ui-framework.md#biometricgate) for the app-lock setting, [AppSnapshotProtection](#appsnapshotprotection), ADC's [SessionReminderCoordinator](group-22-engagement-module.md#sessionremindercoordinator), and Store's `GuestCartStore`.

### SensitiveFileStagingPurgeInitializer

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui` · `MMCA.Common.UI.Maui/SensitiveFileStagingPurgeInitializer.cs` · Level 2 · class (sealed)

- **What it is**: a MAUI startup hook that empties the head's sensitive-file staging folder when the app is built, so a file a previous session staged for the share sheet (the personal-data export) does not outlive that session when no later export purged it.
- **Depends on**: first-party, [SensitiveFileStagingFolder](#sensitivefilestagingfolder) from `MMCA.Common.UI.Maui.Capabilities.Files`. Externals: `IMauiInitializeService` (MAUI hosting) as the contract it implements.
- **Concept introduced**: **purge at app start as the second half of a stage-then-share hand-off.** The staging folder is emptied before each write, but a staged file is never deleted after the share, because Android's share request returns when the intent launches and a delete then would race the receiving app reading the file (`MMCA.Common.UI.Maui/Capabilities/Files/SensitiveFileStagingFolder.cs`). An export that is never followed by another one would therefore stay on disk. [SensitiveFileStagingTransitionParticipant](#sensitivefilestagingtransitionparticipant) purges it when the signed-in account changes, and this initializer purges the whole folder on the next launch. It uses the same `IMauiInitializeService` startup point as [DeviceCapabilitiesInitializer](#devicecapabilitiesinitializer) and [MauiErrorHandlingInitializer](#mauierrorhandlinginitializer).
  - `[Rubric §30, Compliance/Privacy]` §30 assesses whether personal data is kept only as long as it is needed. A personal-data export copied to a temp folder for the share sheet is bounded to one app session instead of lingering until the OS clears its temp directory.
- **Walkthrough**: the class is `sealed` and has no state of its own. `Initialize(IServiceProvider services)` null-guards its argument, then resolves [SensitiveFileStagingFolder](#sensitivefilestagingfolder) with `GetService` and calls `PurgeInBackgroundAsync()` on it only when one is registered. The returned task is discarded: app start does not wait for the delete, and a file staged meanwhile waits for it. The purge deletes the folder recursively on the thread pool and swallows `DirectoryNotFoundException` (nothing was staged), `IOException` (a file still in use) and `UnauthorizedAccessException`, leaving the folder for the next stage's own purge (`MMCA.Common.UI.Maui/Capabilities/Files/SensitiveFileStagingFolder.cs`).
- **Why it's built this way**: the class doc calls the purge best effort, like the purge itself: a failed startup purge is not an error worth stopping the app for, because every later `StageAsync` empties the folder again before it writes. Resolving the folder with `GetService` keeps the hook a no-op on a container that registered no folder.
- **Where it's used**: registered as an `IMauiInitializeService` singleton by [DependencyInjection](#dependencyinjection)'s `AddMauiDeviceCapabilities(string sensitiveFileStagingFolderName)`, right after the folder, the [IStagedFileViewer](#istagedfileviewer) and the `ISensitiveFileSaver` it backs (`MMCA.Common.UI.Maui/DependencyInjection.cs`), and so reached through [HostingDependencyInjection](#hostingdependencyinjection)'s `UseMauiDeviceCapabilities(...)` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`).
- **Caveats / not-in-source**: both MAUI heads register it through `UseMauiDeviceCapabilities` with their own folder name, ADC `"mmca-exports"` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`) and Store `"mmca-store-exports"` (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiProgram.cs`). No test in MMCA.Common exercises this type directly.

### WindowLifecycleExtensions

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui` · `MMCA.Common.UI.Maui/WindowLifecycleExtensions.cs` · Level 2 · class (static)

- **What it is**: a one-method extension over MAUI's `Window` that forwards the window's `Stopped` and `Resumed` events to the app's [IAppLifecycleNotifier](#iapplifecyclenotifier), which is what lets the shared app-lock overlay re-arm, and keeps the window out of the app-switcher snapshot while app lock is enabled (Android `FLAG_SECURE`; an opaque cover on iOS and Mac Catalyst between resign-active and become-active).
- **Depends on**: [IAppLifecycleNotifier](#iapplifecyclenotifier), [IDevicePreferences](#idevicepreferences) and [AppSnapshotProtection](#appsnapshotprotection), the first two resolved from the supplied service provider. Externals: MAUI `Window` as the extended type, and `IServiceProvider.GetService<T>()`.
- **Concept introduced**: an extension member over a MAUI platform type rather than over `IServiceCollection`. Everywhere else in this group `extension(...)` blocks target `IServiceCollection` or `MauiAppBuilder` (see [DependencyInjection](#dependencyinjection), [HostingDependencyInjection](#hostingdependencyinjection)); here the same C# extension-member syntax targets `Window` itself, because window lifecycle events are only reachable once a `Window` instance exists, which is later than either service registration point. The class doc states why it matters for security: a hybrid head keeps its Blazor render tree alive across a background/foreground cycle, so a gate that engages only at first render never engages again.
  - `[Rubric §1, SOLID]` assesses dependency inversion. The window depends on the resolved `IAppLifecycleNotifier` abstraction, never on a concrete notifier, so a head can supply any implementation or none.
  - `[Rubric §33, Developer Experience & Inner Loop]` assesses ceremony a developer pays for correct adoption. Four event subscriptions collapse into `window.AttachMmcaAppLifecycle(services)`, so a head cannot forward one lifecycle event and forget another.
  - `[Rubric §26, Front-End Security]` §26 assesses what the client exposes outside the app. With app lock on, the app switcher on Android, iOS and Mac Catalyst shows no live screen content, and the lock re-arms on resume rather than only at cold start.
- **Walkthrough**: `AttachMmcaAppLifecycle(IServiceProvider services)` null-guards both the extended `window` and `services`. It then wires snapshot protection: when [IDevicePreferences](#idevicepreferences) resolves it starts `AppSnapshotProtection.InitializeAsync(preferences)` without awaiting it, and it subscribes `window.Activated` and `window.Deactivated` to `AppSnapshotProtection.OnActivated` and `OnDeactivated`. Next it resolves `IAppLifecycleNotifier` with `GetService` rather than `GetRequiredService` and returns the window when none is registered, so such a host gets only the snapshot protection. When a notifier is present it subscribes `window.Stopped` to `notifier.NotifyEnteredBackground()` and `window.Resumed` to `notifier.NotifyResumed()`, then returns the same window for chaining.
- **Why it's built this way**: using `GetService` instead of `GetRequiredService` keeps the extension safe to call unconditionally from every head's window-creation path, whether or not that head registered preferences or a notifier; the alternative would force every head to guard the call itself. The class doc gives the one call site a head needs, an `App.CreateWindow` override.
- **Where it's used**: both MAUI heads call it from `App.CreateWindow`: ADC (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/App.xaml.cs`) and Store (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/App.xaml.cs`).
- **ADRs**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) (device capability abstraction) governs the layer this class ships in, and [ADR-106](https://ivanball.github.io/docs/adr/106-extension-members-as-public-di-surface.html) (extension members as the public DI surface) mentions it.
- **Caveats / not-in-source**: `InitializeAsync` is not awaited. With [MauiDevicePreferences](#mauidevicepreferences) that costs nothing, because its `GetAsync` returns an already completed task and the stored value is recorded before `AttachMmcaAppLifecycle` continues; a head that registers a truly asynchronous store could see its first activation run before the value is read. No test in MMCA.Common covers this extension.

### DeviceCapabilitiesInitializer

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui` · `MMCA.Common.UI.Maui/DeviceCapabilitiesInitializer.cs` · Level 5 · class (sealed)

- **What it is**: a MAUI startup hook that bridges local-notification taps into Blazor routing. It implements `IMauiInitializeService`, so its `Initialize` runs while the MAUI app is being built, and it forwards the route carried by a tapped reminder to the shared [IDeepLinkDispatcher](#ideeplinkdispatcher), dropping and logging a route that is not safe to publish.
- **Depends on**: first-party, [IDeepLinkDispatcher](#ideeplinkdispatcher) from `MMCA.Common.UI.Services.Capabilities.Navigation` and [NotificationTapRoute](#notificationtaproute) from `MMCA.Common.UI.Maui.Capabilities.Notifications`. Externals: `IMauiInitializeService` (MAUI hosting), `Plugin.LocalNotification` with its `NotificationActionEventArgs`, and `Microsoft.Extensions.Logging` with its `NullLogger`.
- **Concept introduced**: **cold-start deep-link buffering.** This type is one native publisher into the deep-link funnel (ADC's home-screen quick actions publish into the same dispatcher); the receiver end is the shared `DeepLinkListener` component rendered in the layout. A tap that arrives while the app is running travels live through [IDeepLinkDispatcher](#ideeplinkdispatcher); a tap that cold-starts the process arrives before the Blazor router exists, so the dispatcher buffers the pending route until first render and the listener drains it.
  - `[Rubric §25, Navigation & IA]` §25 assesses how navigation intent flows through the app. Routing every native entry point through one dispatcher keeps the Blazor router the single source of truth for where the user lands.
  - `[Rubric §29, Resilience & Business Continuity]` §29 assesses graceful handling of edge states. The cold-start buffer is what stops a tap that launched the process from being lost before there is anything to navigate, and a bad route is dropped rather than thrown out of the plugin's tap callback.
- **Walkthrough**: the class is `sealed`. `Initialize(IServiceProvider services)` null-guards its argument, then resolves [IDeepLinkDispatcher](#ideeplinkdispatcher) with `GetService` rather than `GetRequiredService` and returns early when none is registered, so a head without the dispatcher gets a no-op instead of a startup crash. It resolves a logger the same way, falling back to `NullLogger.Instance` when no `ILoggerFactory` is registered, and subscribes to `LocalNotificationCenter.Current.NotificationActionTapped` with a lambda closing over the dispatcher and logger. The static handler `OnNotificationTapped` ignores dismissals and hands `args.Request?.ReturningData` to `NotificationTapRoute.TryPublish`, which returns without publishing for a blank route, logs and drops a route that fails its publishability check, and otherwise publishes it (`MMCA.Common.UI.Maui/Capabilities/Notifications/NotificationTapRoute.cs`).
- **Why it's built this way**: notification metadata is not routing. Translating the plugin's tap event into this codebase's own [IDeepLinkDispatcher](#ideeplinkdispatcher) vocabulary here means the shared listener component never references `Plugin.LocalNotification`, so the same component works on hosts that have no notification plugin at all ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). Wiring it as an `IMauiInitializeService` establishes the subscription exactly once, at app build time, before any UI renders. The defensive early return is what makes the hook safe to register unconditionally, which is why [HostingDependencyInjection](#hostingdependencyinjection) can add it with no condition. Validating in [NotificationTapRoute](#notificationtaproute) rather than here keeps the check next to the schedule-time guard that rejects the same bad routes when a reminder is created (`NotificationTapRoute.EnsureSchedulable`); the drop log records the route length, never the route.
- **Where it's used**: registered by [HostingDependencyInjection](#hostingdependencyinjection) as an `IMauiInitializeService` singleton inside `UseMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`); the routes it publishes are consumed through [IDeepLinkDispatcher](#ideeplinkdispatcher) (implemented by [DeepLinkDispatcher](#deeplinkdispatcher)) by the shared `DeepLinkListener` component that each head's MAUI-only UI module lists among its layout components (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/DeviceUIModule.cs`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiUIModule.cs`).
- **Caveats / not-in-source**: the route contract is entirely `ReturningData` on the scheduled notification, so a reminder scheduled without a route produces no navigation. [MauiLocalNotificationService](#mauilocalnotificationservice) fills that field from the request's `DeepLinkRoute`, after `NotificationTapRoute.EnsureSchedulable` has rejected a route that could never be published. `NotificationTapRouteTests` covers the route checks; the plugin subscription here has no test.

### DependencyInjection

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui` · `MMCA.Common.UI.Maui/DependencyInjection.cs` · Level 6 · class (static)

- **What it is**: the service-level registration surface for the MAUI native device-capability layer ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). It binds the capability contracts the framework backs natively to their MAUI implementations (`AddMauiDeviceCapabilities()`; barcode scanning is the exception, opt-in through [HostingDependencyInjection](#hostingdependencyinjection)), and adds four deliberately separate opt-ins: the secure-enclave token pipeline (`AddCommonMauiTokenStorage()`), the platform push-token provider (`AddMauiPushDeviceTokenProvider()`), the public-URL link builder (`AddCommonMauiPublicLinkBuilder()`), and an app `User-Agent` for the shared `"APIClient"` (`AddCommonMauiAppUserAgent()`).
- **Depends on**: first-party, the capability contract set in the `MMCA.Common.UI.Services.Capabilities.*` namespaces with their `Maui*` bodies in `MMCA.Common.UI.Maui.Capabilities.*`, plus `MMCA.Common.UI.Maui.Services`, `MMCA.Common.UI.Maui.Theme`, `MMCA.Common.UI.Services.Navigation`, `MMCA.Common.UI.Services.Auth.Devices`, `MMCA.Common.UI.Services.Auth.Tokens`, `MMCA.Common.UI.Services.Auth.Transitions` (for [IIdentityTransitionParticipant](group-15-common-ui-framework.md#iidentitytransitionparticipant)) and `MMCA.Common.UI.Theme`, which carry [IPublicLinkBuilder](group-15-common-ui-framework.md#ipubliclinkbuilder), [IDeviceMetadataReporter](group-15-common-ui-framework.md#idevicemetadatareporter), [ISecureTokenStore](group-15-common-ui-framework.md#isecuretokenstore), [ITokenStorageService](group-15-common-ui-framework.md#itokenstorageservice), [SecureStoreTokenStorageService](group-15-common-ui-framework.md#securestoretokenstorageservice) and the theme-mode source. Externals: `IServiceCollection` as the extended type, `Microsoft.Extensions.DependencyInjection.Extensions` for `TryAddEnumerable`, and `Microsoft.Extensions.Logging` for the `ILogger<MauiLocalCacheStore>` the cache factory resolves.
- **Concept introduced**: **`extension(IServiceCollection)` registration blocks, and lifetime choice as documented intent.** The class is `static` and every member lives inside an `extension(IServiceCollection services)` block, the C# extension-member syntax this codebase uses for almost all DI registration (see the [primer](00-primer.md#2-architectural-styles-this-codebase-commits-to)); the methods appear as instance methods on `IServiceCollection` at the call site. Apart from the transient `User-Agent` handler, two lifetimes appear here and the code explains both: **singleton** for the capability services, because a MAUI head is single-user and the stateful ones (connectivity, battery) wrap app-global platform events, and **scoped** for [IExternalAuthBroker](#iexternalauthbroker), which navigates through the circuit's `NavigationManager` after a system-browser round trip, and for the token pipeline so component code sees one lifetime across every head.
  - `[Rubric §1, SOLID]` §1 assesses dependency inversion in practice. Every consumer depends on a capability interface and never on a MAUI type, which is what makes the browser and fallback adapters in this group drop-in substitutes.
  - `[Rubric §33, Developer Experience]` §33 assesses the ceremony a developer pays for a working host. A single extension method carries the whole default native binding set, so a head's `MauiProgram` stays short and no capability in that set can be silently forgotten.
  - `[Rubric §11, Security]` §11 assesses how credentials are stored and handled. The token half puts both tokens in the platform secure storage and guards every read and write, so an OS-invalidated keystore entry degrades to one clean re-login rather than an unhandled throw on launch.
- **Walkthrough**: `AddMauiDeviceCapabilities(string sensitiveFileStagingFolderName)` takes the head's own temp sub-folder name for sensitive files handed to the share sheet; it is required, so no head is left on the browser-only default. It first registers the sensitive file hand-off, whose staged files are emptied before each write and purged at app start and on every identity transition, so the next account on the device never finds them: a [SensitiveFileStagingFolder](#sensitivefilestagingfolder) singleton built from that name (validated at composition rather than on the first export), [MauiStagedFileViewer](#mauistagedfileviewer) as [IStagedFileViewer](#istagedfileviewer), [MauiSensitiveFileSaver](#mauisensitivefilesaver) as [ISensitiveFileSaver](#isensitivefilesaver), [SensitiveFileStagingPurgeInitializer](#sensitivefilestagingpurgeinitializer) as an `IMauiInitializeService`, and [SensitiveFileStagingTransitionParticipant](#sensitivefilestagingtransitionparticipant) added with `TryAddEnumerable` as a singleton [IIdentityTransitionParticipant](group-15-common-ui-framework.md#iidentitytransitionparticipant), so it joins any other participants without duplicating itself. It then registers seventeen capability contracts as singletons in one block: connectivity, battery, share, clipboard, haptics, map navigation, geolocation, geocoding, external links, text-to-speech, accessibility announcer, local notifications, screenshot, device preferences, local cache, biometrics, and speech-to-text. The local cache is the one entry built by a factory rather than mapped by type, because [MauiLocalCacheStore](#mauilocalcachestore)'s constructor is `internal` and takes its folder, key store and legacy folder: the factory passes [LocalCacheLocation](#localcachelocation)'s `Resolve()` and `LegacyDirectory`, a new [MauiLocalCacheKeyStore](#mauilocalcachekeystore), and an optional `ILogger<MauiLocalCacheStore>`, under a comment that the documents are encrypted at rest under a SecureStorage-held key in a folder kept out of device backups (except on Windows), that sign-out deletes both the documents and the key, and that plaintext documents an earlier version left are moved in, never dropped. The same block then registers [MauiInitialThemeModeSource](#mauiinitialthememodesource) as `IInitialThemeModeSource`, so the theme provider paints its first frame in the stored Day/Dark mode rather than light-then-dark ([ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)). Four further registrations carry conditions or contracts and are commented for it. [IPushRegistrationService](#ipushregistrationservice) is bound to [MauiPushRegistrationService](#mauipushregistrationservice) but yields nothing until the app registers a credentialed [IPushDeviceTokenProvider](#ipushdevicetokenprovider), so it is wired-but-inert out of the box ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)). [IDeviceMetadataReporter](group-15-common-ui-framework.md#idevicemetadatareporter) is bound to [MauiDeviceMetadataReporter](#mauidevicemetadatareporter), which sends `DeviceInfo` plus a per-install id after each sign-in ([AuthUIService](group-15-common-ui-framework.md#authuiservice)) and, until one report succeeds, after a token refresh ([SecureStoreTokenStorageService](group-15-common-ui-framework.md#securestoretokenstorageservice)), so the signed-in devices list names this device; it is a singleton by contract, because the once-per-process backfill is tracked per reporter instance. [IMediaPickerService](#imediapickerservice) is bound to [MauiMediaPickerService](#mauimediapickerservice), whose capture path prompts for the camera permission the head must declare, Android `CAMERA` plus the iOS usage strings ([ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html)). [IExternalAuthBroker](#iexternalauthbroker) is `AddScoped` to [MauiExternalAuthBroker](#mauiexternalauthbroker) and stays inert (`IsAvailable == false`) until the head configures `OAuth:MobileRedirectScheme` and registers the platform callback. Last, it calls `AddMauiCapabilitiesJsModule()` ([MauiCapabilitiesJsModuleRegistration](#mauicapabilitiesjsmoduleregistration)) to register the capabilities JS module the credential-link pages (sign-in link, confirm email, reset password) read the URL fragment through; without it they resolve `null` and report the link as incomplete on every MAUI head. The method returns `services` for chaining.
  `AddCommonMauiTokenStorage()` registers the pipeline in two scoped halves: [MauiSecureTokenStore](#mauisecuretokenstore) as `ISecureTokenStore` and [SecureStoreTokenStorageService](group-15-common-ui-framework.md#securestoretokenstorageservice) as `ITokenStorageService` on top of it, the latter checking expiry and refreshing proactively instead of handing callers a stale bearer. Both halves are required, and the split is what keeps the graph acyclic: storage depends on the refresher, and the refresher depends on the raw store rather than back on storage.
  `AddMauiPushDeviceTokenProvider()` is the one compile-time-conditional member: under `#if ANDROID` it registers `FcmPushDeviceTokenProvider`, under `IOS || MACCATALYST` it registers `ApnsPushDeviceTokenProvider`, and the windows TFM registers nothing at all so the pipeline stays inert there. Both providers are additionally configuration-gated on `Push:Fcm` credentials and `Push:Apns:Enabled`.
  `AddCommonMauiPublicLinkBuilder()` binds [MauiPublicLinkBuilder](#mauipubliclinkbuilder) as the scoped `IPublicLinkBuilder`, so share, copy-link and QR affordances emit the public web URL from `PublicSite:BaseUrl` instead of the WebView's internal origin.
  `AddCommonMauiAppUserAgent()` makes the head identify itself on every `"APIClient"` call: it registers [MauiAppUserAgentHandler](#mauiappuseragenthandler) as transient and appends it to that named client's pipeline. The request then carries the app's `User-Agent` (app name and version from `AppInfo`, platform and OS version from `DeviceInfo`, with the `MmcaApp` marker), the server records it on the refresh session at login, register and refresh, and the signed-in devices list reads "{App} app on {Platform}" instead of "Unrecognized device". Its doc asks for it after `AddUIShared`, which configures the `"APIClient"`; this only adds a handler, and handlers on a named client accumulate, so Store's comment notes that the order does not matter.
- **Why it's built this way**: the class doc is explicit that these are plain `Add` calls (not `TryAdd`) to be made **after** `AddUIShared`, so the native bodies override the shared fallback defaults under last-registration-wins. (A `TryAdd` that runs later skips a contract that is already registered, so against those defaults a plain `Add` wins in either order.) That is the whole selection mechanism of [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html): the shared package always `TryAdd`-registers an inert default so the DI graph resolves on every host, and a native head overrides the entries it can do better. Splitting token storage, push tokens, the link builder and app user agent into their own methods preserves that same override control per concern for a head that wants its own implementation. Token storage is scoped rather than singleton purely to match its browser siblings, `AddCommonServerTokenStorage()` in MMCA.Common.UI.Web and the WASM [WasmTokenStorageService](group-15-common-ui-framework.md#wasmtokenstorageservice), so component code depends on one lifetime everywhere.
- **Where it's used**: `AddMauiDeviceCapabilities()` is called by [HostingDependencyInjection](#hostingdependencyinjection)'s `UseMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`), the builder-level entry point the class doc steers heads toward. The four opt-ins are called directly by each head: ADC calls all four (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`), and Store calls every one except the push-token provider (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiProgram.cs`).
- **Caveats / not-in-source**: "wired but inert" is a real runtime state for push registration, media capture, external auth, and the push-token providers. Registration does not imply the capability works without the extra host configuration each comment names. The platform wiring the push providers depend on stays app-side: the Android `POST_NOTIFICATIONS` declaration and credentials, and on iOS the `aps-environment` entitlement plus the two AppDelegate callbacks that publish into `ApnsTokenBridge`. Not determinable from source in this unit: the bodies of the individual `Maui*Service` implementations, which the other units of this group cover.

### HostingDependencyInjection

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui` · `MMCA.Common.UI.Maui/HostingDependencyInjection.cs` · Level 6 · class (static)

- **What it is**: the `MauiAppBuilder`-level entry point for the device-capability layer ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)), the hybrid culture wiring ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)), and the process-wide unhandled-exception hook. Four builder extensions: `UseMauiDeviceCapabilities()` composes the service registrations plus the platform hooks that need the builder itself, `UseMmcaMauiErrorHandling(...)` installs the last-chance handlers, `UseCommonBarcodeScanner(...)` is the opt-in camera-scanning add-on, and `UseMauiCulture()` is the separately callable culture half.
- **Depends on**: first-party, [DependencyInjection](#dependencyinjection)'s `AddMauiDeviceCapabilities(...)`, [DeviceCapabilitiesInitializer](#devicecapabilitiesinitializer), [MauiErrorHandlingInitializer](#mauierrorhandlinginitializer), [MauiBarcodeScannerService](#mauibarcodescannerservice) behind [IBarcodeScannerService](#ibarcodescannerservice), and the globalization pair [MauiCultureApplier](#mauicultureapplier) / [MauiCultureInitializer](#mauicultureinitializer) behind [ICultureApplier](group-15-common-ui-framework.md#icultureapplier). Externals: `MauiAppBuilder` as the extended type, `Plugin.LocalNotification`'s `UseLocalNotification()`, and `ZXing.Net.Maui.Controls`' `UseBarcodeReader()`.
- **Concept introduced**: **builder-level versus service-level composition.** This is the layered pairing that runs through MAUI hosting: [DependencyInjection](#dependencyinjection) registers services on `IServiceCollection`, while this class operates on `MauiAppBuilder` because some steps (the Plugin.LocalNotification lifecycle wiring and the ZXing handler registration) need more than a service collection. It uses the same `extension(MauiAppBuilder builder)` block syntax. The second concept, visible in `UseCommonBarcodeScanner`, is **lazy text resolution**: everything in this class runs while the app is being built, which is *before* [MauiCultureInitializer](#mauicultureinitializer) restores the user's persisted language, so any string captured eagerly here would be pinned to the startup device language for the life of the process. Taking `Func<string>` delegates instead, invoked when each scan page is built, is what makes the modal follow the in-app language switch.
  - `[Rubric §33, Developer Experience]` §33 assesses how hard the framework is to adopt correctly and the ceremony a developer pays for a working host. Folding four easy-to-forget steps into one fluent call removes most of the ways a head can be left half-configured. One
  builder extension plus a small set of documented obligations is that ceremony, and the obligations the wrapper cannot absorb are spelled out in XML docs instead of failing silently.
  - `[Rubric §27, i18n]` §27 assesses whether localization reaches every surface. The `Func<string>` parameters exist precisely so the scan page follows the in-app language switch rather than the startup device language, and the culture fold-in guarantees a hybrid head has a working applier at all.
  - `[Rubric §13, Observability & Operability]` §13 assesses whether failures become visible. `UseMmcaMauiErrorHandling` is the one line that makes a background-thread throw land in the app's logger at `Critical` under a dedicated category instead of vanishing.
- **Walkthrough**: `UseMauiDeviceCapabilities(string sensitiveFileStagingFolderName)` takes the head's temp sub-folder name for sensitive files handed to the share sheet and does four things in order: `builder.UseLocalNotification()` initializes the notification plugin; `builder.Services.AddMauiDeviceCapabilities(sensitiveFileStagingFolderName)` binds every native capability plus the sensitive file hand-off and its app-start purge ([SensitiveFileStagingPurgeInitializer](#sensitivefilestagingpurgeinitializer)); `AddSingleton<IMauiInitializeService, DeviceCapabilitiesInitializer>()` registers the notification-tap deep-link bridge; and `builder.UseMauiCulture()` folds in the hybrid culture wiring. It returns `builder` for chaining.
  `UseMmcaMauiErrorHandling(Action<Exception, string>? onUnhandled = null)` is a single registration: an `IMauiInitializeService` singleton built from a **constructed instance** of [MauiErrorHandlingInitializer](#mauierrorhandlinginitializer), because the optional crash-reporter callback has to be captured. Its doc carries the operational contract: call it once, a second call is ignored rather than doubling every report, and ordering does not matter because the handlers are installed when the app is built.
  `UseCommonBarcodeScanner(Func<string> cancelText, Func<string> cameraDescription)` null-guards both delegates, calls `builder.UseBarcodeReader()` to register the ZXing.Net.MAUI handlers, and registers [IBarcodeScannerService](#ibarcodescannerservice) as a singleton built from a factory that hands both delegates to [MauiBarcodeScannerService](#mauibarcodescannerservice), which invokes them each time it builds a scan page: once per single scan and once per continuous session.
  `UseMauiCulture()` does two things: `AddScoped<ICultureApplier, MauiCultureApplier>()` replaces the web applier that round-trips a server `/culture/set` endpoint no hybrid head hosts, and `AddSingleton<IMauiInitializeService, MauiCultureInitializer>()` restores the persisted culture at startup. Calling it twice is harmless.
- **Why it's built this way**: the class doc states an ordering rule, call this **after** `AddUIShared` in `MauiProgram.CreateMauiApp`, because [DependencyInjection](#dependencyinjection) uses plain `Add` to override the shared TryAdd defaults (see there for why the reverse order also resolves the native service). The culture fold-in is explained in an inline comment as a deliberate cross-ADR decision: culture belongs to ADR-027 rather than ADR-042, but a hybrid head that skips it ends up with a culture switcher that navigates to a server endpoint it does not host and renders the not-found page, so wiring it here means no head can be left half-configured, while `UseMauiCulture()` stays public for a head that composes by hand. Barcode scanning is deliberately **not** folded in: a head that never scans should ship neither the camera handler nor a camera permission declaration, and the head still declares the platform permission itself, Android `CAMERA` and iOS `NSCameraUsageDescription`. One step the wrapper cannot take at all is the MauiCommunityToolkit registration: speech-to-text ([MauiSpeechToTextService](#mauispeechtotextservice)) depends on it, and the toolkit's MCT001 analyzer requires `.UseMauiCommunityToolkit()` to appear in the app's own `UseMauiApp<T>()` chain, so the doc states the requirement rather than hiding it.
- **Where it's used**: called per MAUI head in `MauiProgram.CreateMauiApp`. ADC calls `UseMauiDeviceCapabilities("mmca-exports")` after `AddUIShared` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`), `UseMmcaMauiErrorHandling()` with no callback, and the barcode scanner with resource lookups, placed after the UI module that owns the check-in surface by convention only, since that module registers no scanner of its own. Store calls `UseMauiDeviceCapabilities("mmca-store-exports")` (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiProgram.cs`) and `UseMmcaMauiErrorHandling()` but registers no scanner. Both heads chain `.UseMauiCommunityToolkit()` themselves.
- **Caveats / not-in-source**: the head keeps obligations this wrapper cannot fulfill: chaining `.UseMauiCommunityToolkit()`, declaring the camera permission when it scans, and supplying the per-capability configuration each inert service needs (push credentials, `OAuth:MobileRedirectScheme`). The error handler covers managed exceptions only; a native crash, a stack overflow or a fail-fast tears the process down below the runtime and no handler here runs. The scan page itself is covered with [MauiBarcodeScannerService](#mauibarcodescannerservice) elsewhere in this group.

### IStagedFileViewer
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Files` · `MMCA.Common.UI.Maui/Capabilities/Files/IStagedFileViewer.cs` · Level 0 · interface

- **What it is**: a one-method contract in the MAUI package that opens an already staged file in an app that handles its content type (an Android VIEW hand-off). It is how a calendar file reaches the calendar apps.
- **Depends on**: BCL only (`Task<bool>`, `CancellationToken`). The doc names [`MauiSensitiveFileSaver`](#mauisensitivefilesaver) as its caller.
- **Concept introduced, VIEW versus SEND.** An Android app declares which intent actions it answers for a content type. The share sheet sends a SEND intent, and the calendar apps register only VIEW for `text/calendar`, so a calendar file handed to the share sheet never offers them. Opening the file for viewing is therefore a second hand-off path, tried first for a calendar file, with the share sheet as the fallback when it answers `false`. Unlike the per-capability contracts in `MMCA.Common.UI` (taught at [`IAccessibilityAnnouncer`](#iaccessibilityannouncer)), this one lives in the MAUI package and is a collaborator of the MAUI saver, not something a shared component calls, so it has no browser or Null sibling.
  - `[Rubric §29, Resilience & Business Continuity]` assesses whether a failing dependency degrades to a working alternative. The contract answers `false` when the platform cannot open the file and never throws for a platform failure, which is exactly the signal the saver needs to fall back to the share sheet.
  - `[Rubric §14, Testability]` assesses whether behavior can be exercised without its real dependencies. Because the hand-off is an interface, `MauiSensitiveFileSaverTests` mocks it to drive the calendar path and its fallback with no Android launcher (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Files/MauiSensitiveFileSaverTests.cs`).
- **Walkthrough**: one member. `TryViewAsync(string title, string filePath, string contentType, CancellationToken cancellationToken = default)`: `title` is the app chooser's title, `filePath` the staged file and `contentType` its MIME type. It returns `true` when an app was asked to open the file and `false` when the platform cannot, so the caller shares it instead.
- **Why it's built this way**: keeping the platform launcher call behind its own contract leaves [`MauiSensitiveFileSaver`](#mauisensitivefilesaver) a pure composition (stage, try to view, else share) whose fallback is a single short-circuit condition. [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) for the layer.
- **Where it's used**: implemented by [`MauiStagedFileViewer`](#mauistagedfileviewer), registered as a singleton by `AddMauiDeviceCapabilities(string)` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), and consumed by [`MauiSensitiveFileSaver`](#mauisensitivefilesaver) as an optional constructor dependency.

### LocationGrant
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Geo` · `MMCA.Common.UI.Maui/Capabilities/Geo/ILocationPlatform.cs` · Level 0 · enum (internal)

- **What it is**: the three answers to "what does the user let this app know about the device's position": `None`, `Approximate` and `Full`.
- **Depends on**: nothing first-party.
- **Concept introduced, a partial grant is an answer, not a refusal.** Android 12 and later let the user pick "Approximate" in the location prompt, which grants coarse location and denies fine. A yes/no permission model would read that as a denial. A third value lets [`LocationReader`](#locationreader) serve the user with an approximate position and never ask again for a precise one.
  - `[Rubric §30, Compliance/Privacy]` assesses whether the app takes no more personal data than the user agreed to give. An approximate grant is honored as the final answer.
- **Walkthrough**: `None = 0` (never asked, or refused), `Approximate = 1` (a partial grant) and `Full = 2` (precise). The default value is the safe one.
- **Why it's built this way**: the enum replaces MAUI's `PermissionStatus` at the boundary of [`ILocationPlatform`](#ilocationplatform), so the reader that decides on it needs no MAUI API.
- **Where it's used**: returned by [`ILocationPlatform`](#ilocationplatform)'s `CheckGrantAsync` and `RequestGrantAsync`, produced by [`MauiLocationPlatform`](#mauilocationplatform)'s `ToGrant`, and read by [`LocationReader`](#locationreader).

### LocationFix
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Geo` · `MMCA.Common.UI.Maui/Capabilities/Geo/ILocationPlatform.cs` · Level 1 · record (internal sealed)

- **What it is**: a position together with the moment the device measured it: `LocationFix(GeoPoint Point, DateTimeOffset Timestamp)`.
- **Depends on**: [`GeoPoint`](#geopoint); BCL `DateTimeOffset`.
- **Concept**: the public contract returns a bare [`GeoPoint`](#geopoint), because a caller only needs the coordinates. The reader also needs the age of a cached position, so the timestamp travels in this internal type and stops there.
- **Walkthrough**: two positional members, `Point` and `Timestamp`. No behavior.
- **Where it's used**: returned by the four read methods of [`ILocationPlatform`](#ilocationplatform), built by [`MauiLocationPlatform`](#mauilocationplatform)'s `ToFix` overloads, and checked for freshness by [`LocationReader`](#locationreader), which hands on only the `Point`.

### SensitiveFileStagingFolder

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Files` · `MMCA.Common.UI.Maui/Capabilities/Files/SensitiveFileStagingFolder.cs` · Level 1 · class (sealed)

- **What it is**: the dedicated temp sub-folder a MAUI head stages sensitive files in (the personal-data export) before handing them to the share sheet. The folder name is the head's own, supplied to `UseMauiDeviceCapabilities`, so a head that already staged files under a given name keeps purging them.
- **Depends on**: [SafeFileName](#safefilename) (`MMCA.Common.UI.Services.Capabilities.Files`); BCL `System.IO` (`Path`, `Directory`, `File`), `System.Threading.Lock`, `Task` and `TaskCompletionSource`.
- **Concept introduced**: a folder that exists only to be emptied. Because nothing else lives in it, it can be cleared wholesale: of every file before each write, and entirely at app start and on every identity transition, so an export never followed by another one outlives neither the app session nor the signed-in account. The class doc also records why a staged file is never deleted right after the share: Android's share request returns when the intent launches, so a delete then would race the receiving app reading the file.
  - `[Rubric §30, Compliance/Privacy]`: a personal-data export is the most sensitive file the app hands out, and purging before each write, at app start and on every identity transition bounds how long a copy stays on the device.
  - `[Rubric §26, Front-End Security]`: both the folder name and every staged file name pass through `SafeFileName.Reduce`, whose purpose is that a supplied name cannot steer a write out of the folder it is meant for (`MMCA.Common.UI/Services/Capabilities/Files/SafeFileName.cs`).
- **Walkthrough**
  - `SensitiveFileStagingFolder(string folderName)`: guards with `ArgumentException.ThrowIfNullOrWhiteSpace`, then throws `ArgumentException` for any value `SafeFileName.Reduce` would change, so the name must be a single folder name, never a path. It sets `FolderName` and `FolderPath = Path.Combine(Path.GetTempPath(), folderName)`.
  - `FolderName` and `FolderPath`: get-only.
  - `DeleteFolder`: an `internal` `init` delegate that defaults to `Directory.Delete(path, recursive: true)`. Tests replace it to hold the delete open or make it fail.
  - `StageAsync(string fileName, byte[] content, CancellationToken = default)`: null-guards `content`, reduces `fileName` and throws `ArgumentException` when nothing usable is left, then waits its turn, creates the folder, deletes every file already in it, writes the bytes with `File.WriteAllBytesAsync`, and returns the full path.
  - `PurgeInBackgroundAsync()`: waits its turn, then runs the delete on the thread pool with `Task.Run`, so the caller keeps its own thread. The returned task completes when the delete ended. It swallows `DirectoryNotFoundException` (nothing was staged), `IOException` and `UnauthorizedAccessException`, because a purge that fails leaves the folder for the next stage's own purge.
  - `Purge()`: the same purge for a caller that has to wait for the delete on its own thread. No production code calls it; the tests do.
  - `InOrderAsync(Func<Task> step, CancellationToken)` (private): the queue behind both. Under a `Lock` each step takes the current `_lastStep` task as the one to wait for and publishes a new one that ends after itself, so steps run one at a time in the order they were asked for, whatever became of the earlier ones. The token ends one caller's wait; the steps after it still wait for those before it.
- **Why it's built this way**: validating the name in the constructor makes a bad name fail at composition rather than on the first export, which is why `AddMauiDeviceCapabilities` constructs the instance eagerly (`MMCA.Common.UI.Maui/DependencyInjection.cs`). Purging by folder rather than by tracked file is also what lets a head clear files a previous app version staged under the same name (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`). The purge leaves the caller's thread because on sign-in and sign-out that is the UI thread, and the ordering makes that safe: a slow delete cannot remove a file staged after it, which belongs to whoever is signed in by then.
- **Where it's used**: registered as a singleton instance by `AddMauiDeviceCapabilities(string sensitiveFileStagingFolderName)` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), reached from `UseMauiDeviceCapabilities(string)` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`). Consumed by [MauiSensitiveFileSaver](#mauisensitivefilesaver) for `StageAsync`, by [SensitiveFileStagingPurgeInitializer](#sensitivefilestagingpurgeinitializer), which calls `PurgeInBackgroundAsync()` when the app is built (`MMCA.Common.UI.Maui/SensitiveFileStagingPurgeInitializer.cs`), and by [SensitiveFileStagingTransitionParticipant](#sensitivefilestagingtransitionparticipant), which calls it on an identity transition (`MMCA.Common.UI.Maui/Capabilities/Files/SensitiveFileStagingTransitionParticipant.cs`). Covered by `MauiSensitiveFileSaverTests` and, for a delete that is slow or refused, `SensitiveFileStagingPurgeTests` (both in `MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Files/`).
- **Caveats / not-in-source**: both MAUI heads construct this type, by calling `UseMauiDeviceCapabilities(string)` with their own folder names: `"mmca-exports"` in ADC (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`) and `"mmca-store-exports"` in Store (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiProgram.cs`).

### MauiStagedFileViewer
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Files` · `MMCA.Common.UI.Maui/Capabilities/Files/MauiStagedFileViewer.cs` · Level 1 · class (sealed)

- **What it is**: the MAUI implementation of [`IStagedFileViewer`](#istagedfileviewer). On Android it opens the staged file with a VIEW intent through `Launcher.OpenAsync(OpenFileRequest)`, where the calendar apps are registered for `text/calendar`; every other platform answers `false`, so it keeps the share sheet.
- **Depends on**: [`IStagedFileViewer`](#istagedfileviewer); MAUI Essentials `Launcher`, `OpenFileRequest`, `ReadOnlyFile`, `DeviceInfo` and `DevicePlatform`.
- **Concept**: a platform-gated, best-effort adapter with the same filtered catch as [`MauiMediaPickerService`](#mauimediapickerservice): argument and caller errors still throw, platform failures become a negative answer.
  - `[Rubric §29, Resilience & Business Continuity]`: a launcher call that throws answers `false`, and the saver then shares the file instead. A device with no app for the file is not such a failure: MAUI's Android launcher starts the system chooser and returns `true` without checking that any app can open the file, so the share sheet is not reached in that case.
- **Walkthrough**: one member. `TryViewAsync(string title, string filePath, string contentType, CancellationToken cancellationToken = default)` guards `filePath` with `ArgumentException.ThrowIfNullOrWhiteSpace` and the token with `ThrowIfCancellationRequested`. Off Android it returns `false` at once. On Android it awaits `Launcher.Default.OpenAsync(new OpenFileRequest(title, new ReadOnlyFile(filePath, contentType)))` and returns that `bool`. The catch filter `ex is not OperationCanceledException` lets the caller's cancellation propagate and turns every other exception into `false`.
- **Why it's built this way**: Android is the platform the source names as the one where the calendar apps answer VIEW for `text/calendar` and the share sheet never offers them (`IStagedFileViewer.cs`), so the other platforms opt out and keep the existing share path. The await uses `ConfigureAwait(false)` by choice: [ADR-049](https://ivanball.github.io/docs/adr/049-library-configureawait-policy.html) leaves the rule unenforced in the UI packages; [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) for the layer.
- **Where it's used**: registered as the singleton `IStagedFileViewer` by `AddMauiDeviceCapabilities(string)` (`MMCA.Common.UI.Maui/DependencyInjection.cs`) and resolved into [`MauiSensitiveFileSaver`](#mauisensitivefilesaver), which calls it only for a calendar file.
- **Caveats / not-in-source**: no test exercises this class directly (the saver tests mock the interface, `MauiSensitiveFileSaverTests.cs`), so which Android apps resolve the VIEW intent on a given device is not determinable from source.

### MauiMapNavigationService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Geo` · `MMCA.Common.UI.Maui/Capabilities/Geo/MauiMapNavigationService.cs` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [IMapNavigationService](#imapnavigationservice), launching the platform maps app for a street address through `Launcher` URIs, labeled where the platform supports it.
- **Depends on**: [IMapNavigationService](#imapnavigationservice); [MapLaunchUris](#maplaunchuris) (the internal per-platform URI builder in MMCA.Common.UI); MAUI Essentials `Launcher`; BCL `Uri` and `OperatingSystem`.
- **Concept introduced**: address-only navigation. The capability takes a postal address, not coordinates, because the domain model carries no geo-coordinates and the OS maps app resolves an address itself.
  - `[Rubric §18, UI Architecture]` and `[Rubric §30, Compliance/Privacy]`: handing the address to the OS means this capability requests no location permission and never sees where the user is, which is the cheapest possible privacy posture for a "get directions" button.
- **Walkthrough**
  - `OpenAddressAsync(string address, string? label, CancellationToken = default)`: guards the address, builds the platform URI from the address and label, and returns the result of `Launcher.Default.TryOpenAsync(uri)`, or `false` on any exception other than `OperationCanceledException`, so the caller can fall back.
  - `BuildPlatformUri(string address, string? label)`: delegates to [MapLaunchUris](#maplaunchuris): `ForAndroid` on Android, `ForApple` on iOS and Mac Catalyst, and `ForWindows` everywhere else. The builder escapes the address and applies the label where the target supports one: a `geo:0,0?q=address (label)` intent on Android (`MMCA.Common.UI/Services/Capabilities/Geo/MapLaunchUris.cs`), an Apple Maps URL with the address in `address` and the label in `q`, and a label-free `bingmaps:?q=` URI on Windows, whose address search takes no label. A blank label, or one the address already contains, is left out. The SonarAnalyzer `S1075` suppression around the hard-coded URI constants lives in the builder.
- **Why it's built this way**: routing through the OS launcher instead of an in-app map control needs no location permission, no map SDK and no geocoding round-trip. Hard-coding the scheme per platform is correct here because these are OS contracts; keeping the shapes in the shared `MapLaunchUris` lets the browser service and the MAUI head use one unit-tested builder (`MapLaunchUrisTests`). The class doc notes Android hosts must declare a `geo` intent in the manifest `<queries>` block for the launcher to resolve it.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`); siblings are [BrowserMapNavigationService](#browsermapnavigationservice) and [NullMapNavigationService](#nullmapnavigationservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). Consumed by ADC's [PublicEventDetail](group-21-conference-ui.md#publiceventdetail) and [PublicActivityList](group-21-conference-ui.md#publicactivitylist) pages for their directions action.

### ILocationPlatform
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Geo` · `MMCA.Common.UI.Maui/Capabilities/Geo/ILocationPlatform.cs` · Level 2 · interface (internal)

- **What it is**: the platform calls [`LocationReader`](#locationreader) chooses between: two about the permission and four that read a position.
- **Depends on**: [`LocationGrant`](#locationgrant) and [`LocationFix`](#locationfix), declared in the same file; BCL `Task` and `CancellationToken`.
- **Concept introduced, a decision separated from the platform calls it decides between.** The hard part of a location read is choosing which call to make and when to ask the user, and none of that needs a device. Putting the calls behind this interface leaves the choice in a class that a plain test project can run.
  - `[Rubric §14, Testability]` assesses whether behavior can be exercised without its real dependencies. The file uses no MAUI API, so `MMCA.Common.UI.Tests` compiles it as linked source and supplies a fake platform.
- **Walkthrough**
  - `CheckGrantAsync()`: reads the current grant without asking the user anything.
  - `RequestGrantAsync()`: asks the user and returns the resulting grant.
  - `GetLastKnownAsync()` and `GetCurrentAsync(CancellationToken)`: the reads through the platform library. Per the type's comments, the library requests the full permission itself first, so with less than `LocationGrant.Full` it shows the system prompt again on the main thread and throws off it.
  - `GetLastKnownApproximateAsync()` and `GetCurrentApproximateAsync(CancellationToken)`: the same two reads under an approximate grant, never asking the user anything.
- **Why it's built this way**: the approximate pair exists because the library reads cannot serve an approximate grant without asking for more. Making it a separate pair of methods puts that rule in the contract, where the reader has to choose.
- **Where it's used**: implemented by [`MauiLocationPlatform`](#mauilocationplatform) and, in tests, by `FakeLocationPlatform` inside `LocationReaderTests` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Geo/LocationReaderTests.cs`); consumed only by [`LocationReader`](#locationreader).

### MauiSensitiveFileSaver
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Files` · `MMCA.Common.UI.Maui/Capabilities/Files/MauiSensitiveFileSaver.cs` · Level 2 · class (sealed)

- **What it is**: the MAUI adapter for [`ISensitiveFileSaver`](#isensitivefilesaver). A native head cannot download through the WebView, so the file is staged in the head's [`SensitiveFileStagingFolder`](#sensitivefilestagingfolder) and handed to the share sheet, which is where "save to Files" lives on both platforms. A calendar file (`text/calendar`) is first opened for viewing through the [`IStagedFileViewer`](#istagedfileviewer), because the calendar apps register only VIEW for it and so are never offered by the share sheet; the share sheet stays the fallback.
- **Depends on**: [`ISensitiveFileSaver`](#isensitivefilesaver) (`MMCA.Common.UI.Services.Capabilities.Files`), [`IShareService`](#ishareservice), [`SensitiveFileStagingFolder`](#sensitivefilestagingfolder) and the optional [`IStagedFileViewer`](#istagedfileviewer), all injected through the constructor.
- **Concept**: a composition of existing capabilities rather than a new platform call. On browser heads the contract saves through a temporary object URL and its default presents nothing (`MMCA.Common.UI/Services/Capabilities/Files/ISensitiveFileSaver.cs`); on a native head the "download" becomes stage-then-view-or-share.
  - `[Rubric §18, UI Architecture]`: a component asks one contract to hand the user a file; whether that is a browser save, a calendar app or a share sheet is decided by which adapter the head registered and by the file's content type.
  - `[Rubric §30, Compliance/Privacy]`: the staged copy lives only in the dedicated folder, which is emptied before each write; the calendar path opens that same staged copy, so it adds no second location.
  - `[Rubric §14, Testability]` assesses whether behavior can be exercised without its real dependencies. The viewer is an interface defaulted to `null`, so `MauiSensitiveFileSaverTests` drives the calendar path, its fallback and the non-calendar path with a mocked viewer and no Android launcher.
- **Walkthrough**
  - `CalendarContentType = "text/calendar"`.
  - The constructor `MauiSensitiveFileSaver(IShareService share, SensitiveFileStagingFolder stagingFolder, IStagedFileViewer? viewer = null)` stores all three; without a viewer every file is shared.
  - `SaveAsync(string fileName, string contentType, byte[] content, string shareTitle, CancellationToken = default)` awaits `_stagingFolder.StageAsync(fileName, content, cancellationToken)` for the file path. When a viewer is present, the content type is a calendar, and `_viewer.TryViewAsync(shareTitle, filePath, contentType, cancellationToken)` answers `true`, it returns `true`; the `&&` chain means the viewer is never asked about any other content type. Otherwise it returns the `bool` from `_share.ShareFileAsync(shareTitle, filePath, contentType, cancellationToken)`. There is no try/catch: per the contract, a failed staging write throws and `false` means no share surface accepted the file (`ISensitiveFileSaver.cs`), the viewer never throws for a platform failure (`IStagedFileViewer.cs`), and [`MauiShareService`](#mauishareservice) already reports any non-cancellation share failure as `false`.
  - `IsCalendar(string contentType)`: compares only the media type, the part before any `;` parameter, trimmed, against `CalendarContentType` with `OrdinalIgnoreCase`, because a `; charset=utf-8` parameter does not change what the file is.
- **Why it's built this way**: reusing [`IShareService`](#ishareservice) keeps the share-sheet platform code in one adapter, and [`IStagedFileViewer`](#istagedfileviewer) keeps the VIEW hand-off in another, so this class only decides the order. The staged file is deliberately not deleted after the hand-off, because Android's share request returns when the intent launches and a delete then would race the receiving app reading the file (`ISensitiveFileSaver.cs`); cleanup is left to the folder's purge-before-write, the app-start [`SensitiveFileStagingPurgeInitializer`](#sensitivefilestagingpurgeinitializer) and the per-transition [`SensitiveFileStagingTransitionParticipant`](#sensitivefilestagingtransitionparticipant).
- **Where it's used**: registered as a singleton `ISensitiveFileSaver` by `AddMauiDeviceCapabilities(string)` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), next to its staging folder, the [`MauiStagedFileViewer`](#mauistagedfileviewer), the purge initializer and the transition participant; siblings are the scoped [`BrowserSensitiveFileSaver`](#browsersensitivefilesaver) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`) and the TryAdd default [`NullSensitiveFileSaver`](#nullsensitivefilesaver). Callers go through the contract: the framework's [`ApiFileDownloadButton`](group-15-common-ui-framework.md#apifiledownloadbutton) (`MMCA.Common.UI/Components/Forms/ApiFileDownloadButton.razor.cs`) is the one component that calls it. ADC's `AddToCalendarButton` renders that button with `ContentType="text/calendar"` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Components/AddToCalendarButton.razor`), its `InsightReportSection` renders it for the ticket report export, and the framework's [`DownloadMyDataButton`](group-15-common-ui-framework.md#downloadmydatabutton) renders it for the personal-data export; ADC's [`LegalAndDataCard`](group-24-identity-module.md#legalanddatacard) and Store's `YourDataCard` place that second button on the profile page. Both MAUI heads reach this adapter through `UseMauiDeviceCapabilities(string)`. Covered by `MauiSensitiveFileSaverTests` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Files/MauiSensitiveFileSaverTests.cs`).

### SensitiveFileStagingTransitionParticipant
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Files` · `MMCA.Common.UI.Maui/Capabilities/Files/SensitiveFileStagingTransitionParticipant.cs` · Level 2 · class (sealed)

- **What it is**: an identity-transition participant that empties the head's [`SensitiveFileStagingFolder`](#sensitivefilestagingfolder) on every identity transition (sign-in, sign-out, a session ended on the server), so a file the previous account staged for the share sheet (the personal-data export, a calendar file, a report) is gone before whoever signs in next on this device.
- **Depends on**: [`SensitiveFileStagingFolder`](#sensitivefilestagingfolder) (primary constructor), [`IIdentityTransitionParticipant`](group-15-common-ui-framework.md#iidentitytransitionparticipant) and [`IdentityTransition`](group-15-common-ui-framework.md#identitytransition) from `MMCA.Common.UI.Services.Auth.Transitions`; BCL `Task`.
- **Concept**: the identity-transition participant is taught at [`IIdentityTransitionParticipant`](group-15-common-ui-framework.md#iidentitytransitionparticipant); this is the capability layer plugging into that fan-out, so the auth layer never learns that a file folder exists. Its sibling [`LocalCacheIdentityTransitionParticipant`](group-15-common-ui-framework.md#localcacheidentitytransitionparticipant) does the same for the local cache.
  - `[Rubric §30, Compliance/Privacy]` assesses whether personal data is retained no longer, and shown to no one wider, than it must be. The app-start purge alone would leave a staged file in place for as long as the process stays alive, the normal case on a phone; this participant bounds a staged copy by the signed-in account as well as by the process.
  - `[Rubric §1, SOLID]` assesses open/closed extension among others. The transition behavior grows by registering one more participant, with no edit to the auth state provider that runs them.
- **Walkthrough**: one member. `OnIdentityTransitionAsync(IdentityTransition transition, CancellationToken cancellationToken)` ignores both arguments and returns the task of `stagingFolder.PurgeInBackgroundAsync()`. Every transition kind gets the same purge. It is best effort, like the purge itself, and safe from any thread: the delete runs on the thread pool rather than on the caller's thread, and [`SensitiveFileStagingFolder`](#sensitivefilestagingfolder) swallows the not-found, I/O and access failures.
- **Why it's built this way**: tying the purge to identity rather than to the share keeps the "never delete right after the share" rule intact (the receiving app may still be reading the file, `ISensitiveFileSaver.cs`) while still clearing the folder before the next account can see it. The registration uses `TryAddEnumerable`, so a repeated `AddMauiDeviceCapabilities` call does not add a second purge (`MMCA.Common.UI.Maui/DependencyInjection.cs`). A failing purge cannot break sign-in: [`IdentityTransitionRunner`](group-15-common-ui-framework.md#identitytransitionrunner) catches and logs each participant's exception so one participant does not stop the others (`MMCA.Common.UI/Services/Auth/Transitions/IdentityTransitionRunner.cs`). A slow delete cannot hold the transition past the runner's bound for each participant, because the purge gives the caller its thread back. The delete itself is not cancelled then: it runs on, and a file staged in the meantime waits for it.
- **Where it's used**: registered as an `IIdentityTransitionParticipant` singleton by `AddMauiDeviceCapabilities(string)` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), referenced from the folder's own doc (`MMCA.Common.UI.Maui/Capabilities/Files/SensitiveFileStagingFolder.cs`). The participants are injected into [`JwtAuthenticationStateProvider`](group-15-common-ui-framework.md#jwtauthenticationstateprovider) (`MMCA.Common.UI/Services/Auth/JwtAuthenticationStateProvider.cs`) and run by [`IdentityTransitionRunner`](group-15-common-ui-framework.md#identitytransitionrunner). Covered by `MauiSensitiveFileSaverTests` and by `SensitiveFileStagingPurgeTests`, which holds the delete open to pin that the caller gets its thread back, that the runner's bound holds, that a file staged during the delete is kept, and that a refused delete does not fail the transition (both in `MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Files/`).

### MauiGeocodingService
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Geo` · `MMCA.Common.UI.Maui/Capabilities/Geo/MauiGeocodingService.cs` · Level 2 · class (sealed)

- **What it is**: the MAUI adapter for [`IGeocodingService`](#igeocodingservice): it turns a street address into a [`GeoPoint`](#geopoint) using `Geocoding.Default`, and returns `null` whenever that cannot be done.
- **Depends on**: [`IGeocodingService`](#igeocodingservice) and [`GeoPoint`](#geopoint); MAUI Essentials `Geocoding`; BCL `FirstOrDefault`.
- **Concept**: no new contract idea here; this is the native half of the best-effort shape taught at [`IGeocodingService`](#igeocodingservice). What is worth reading closely is the *shape of the catch block*, because the same shape recurs across the native adapters of this group (map navigation, clipboard, share, and the [`LocationReader`](#locationreader) behind geolocation): one filtered catch, `catch (Exception ex) when (ex is not OperationCanceledException)`, translates any platform failure into the contract's neutral value, and only cancellation propagates.
  - `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation. A geocoder that is offline, unsupported, or failing in any other platform-specific way produces "no proximity hint", never a failed render.
  - `[Rubric §15, Best Practices & Code Quality]` assesses idiomatic error handling. The filter is broad on purpose rather than a list of known types: the source comment notes that Android may surface a geocoder network failure as `Java.IO.IOException`, outside the `System.IO` family, so a filter naming `System.IO.IOException` would miss it. Excluding `OperationCanceledException` keeps a cancellation from being reported as "no match".
- **Walkthrough**
  - `sealed class MauiGeocodingService : IGeocodingService`.
  - `IsSupported`: a constant `true`. Note the contrast with the geolocation sibling: geocoding needs no permission at all, because it is a network lookup rather than a device-location read.
  - `GeocodeAsync(string address, CancellationToken = default)`: guards the address with `ArgumentException.ThrowIfNullOrWhiteSpace`, so a caller bug is still an exception; calls `Geocoding.Default.GetLocationsAsync(address)`, takes the first result, and projects its `Latitude`/`Longitude` into a [`GeoPoint`](#geopoint), or `null` when there is no match.
  - One filtered catch translates platform failure into the contract's `null`; its comment names unsupported, offline, or any other platform failure as the cases where the proximity hint is simply omitted.
  - The `cancellationToken` parameter is accepted but not forwarded: `Geocoding.Default.GetLocationsAsync` takes no token.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). The domain model stores addresses and no coordinates, so geocoding exists purely to compute a presentation-time proximity hint; making every failure mode collapse to `null` keeps that hint strictly optional and keeps the adapter free of any policy decision.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), overriding the [`NullGeocodingService`](#nullgeocodingservice) default (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). There is no browser implementation, so web heads keep the null default. ADC's [`PublicEventDetail`](group-21-conference-ui.md#publiceventdetail) geocodes the venue address with it for the distance hint.
- **Caveats / not-in-source**: which geocoding backend `Geocoding.Default` resolves to (and therefore whether a lookup is billed or rate-limited) is a platform detail, not visible here.

### LocationReader
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Geo` · `MMCA.Common.UI.Maui/Capabilities/Geo/LocationReader.cs` · Level 3 · class (internal sealed)

- **What it is**: the decisions behind [`MauiGeolocationService`](#mauigeolocationservice): when to ask for the permission, which platform read serves the grant, and that every failure answers `null`.
- **Depends on**: [`ILocationPlatform`](#ilocationplatform) (primary constructor), [`LocationGrant`](#locationgrant), [`LocationFix`](#locationfix) and [`GeoPoint`](#geopoint).
- **Concept introduced, the two-tier freshness read under a grant-aware flow.** Three rules carry this class.
  - *Freshness tiering.* A last-known position is used when it is at most five minutes old; only without one does the reader ask for a current position.
  - *An approximate grant is final.* The reader asks only when the grant is `None`. With `Approximate` it uses the approximate pair of reads, because the full-grant reads would prompt the user to upgrade to precise.
  - *A refusal is asked for once.* After the user refuses, the reader does not ask again while the app runs. It still checks the current grant on every read, so a permission given later in the device settings counts.
  - `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation. An unsupported device, location services switched off, a refusal or any other platform failure all end in the same neutral `null`.
  - `[Rubric §14, Testability]` assesses whether behavior can be exercised without its real dependencies. Every branch runs against a fake platform with no device.
- **Walkthrough**
  - `LastKnownFreshness`: a `static readonly TimeSpan` of five minutes.
  - `_wasRefused`: a `bool` field, set from the answer to the permission request: `true` when that answer is `None`.
  - `ReadAsync(CancellationToken)`, in order: check the grant; request it when it is `None` and `_wasRefused` is `false`; return `null` when it is still `None`; read the last-known position through the pair that matches the grant and return its `Point` when fresh; otherwise read the current position through the same pair and return its `Point`, or `null`. The caller's token goes only to the current read.
  - The one catch, `catch (Exception ex) when (ex is not OperationCanceledException)`, returns `null`. An `OperationCanceledException` from the platform propagates.
  - `IsFresh(LocationFix fix)`: `fix.Timestamp >= DateTimeOffset.UtcNow - LastKnownFreshness`.
- **Why it's built this way**: the class uses no MAUI API, so the test project compiles it as source, like [`MauiLocalCacheStore`](#mauilocalcachestore). The adapter on one side and the platform calls on the other stay too thin to hold a decision.
- **Where it's used**: constructed by [`MauiGeolocationService`](#mauigeolocationservice), its only production caller. `LocationReaderTests` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Geo/LocationReaderTests.cs`) pins that an approximate grant yields a position with no further prompt, on or off the main thread; that a first visit prompts exactly once; that a refusal reads nothing; that later reads after a refusal do not ask again, while a grant given in the device settings is used; that location services being off gives `null`; and that a cancellation propagates.
- **Caveats / not-in-source**: the refusal is remembered in memory only, on the one reader the singleton [`MauiGeolocationService`](#mauigeolocationservice) holds. After an app restart the first read without a grant calls `RequestGrantAsync` again, and whether the user then sees a prompt is decided by the operating system, not by this code.

### MauiLocationPlatform
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Geo` · `MMCA.Common.UI.Maui/Capabilities/Geo/MauiLocationPlatform.cs` · Level 3 · class (internal sealed)

- **What it is**: the MAUI implementation of [`ILocationPlatform`](#ilocationplatform), over `Permissions` and `Geolocation.Default`, and over the Android-only `AndroidApproximateLocation` for Android's approximate grant.
- **Depends on**: [`ILocationPlatform`](#ilocationplatform), [`LocationGrant`](#locationgrant), [`LocationFix`](#locationfix) and [`GeoPoint`](#geopoint); `AndroidApproximateLocation` (`MMCA.Common.UI.Maui/Capabilities/Geo/AndroidApproximateLocation.cs`, compiled on Android only); MAUI Essentials `Permissions`, `Geolocation`, `GeolocationRequest`, `Location` and `MainThread`.
- **Concept introduced, honoring Android's approximate grant.** Two behaviors of the MAUI library stand in the way, and this class handles both.
  - *The status check hides the grant.* Per the class comments, `Permissions.LocationWhenInUse` lists coarse and fine as required, so its check reports an approximate-only grant as `Denied`. On Android the class then probes coarse alone through the private `CoarseLocationOnly` permission and, when that is granted, treats the status as `Restricted`, which maps to `LocationGrant.Approximate`.
  - *The library reads ask for more.* Each `Geolocation.Default` read first requests coarse and fine, so an approximate user would be asked again. `AndroidApproximateLocation` reads the system `LocationManager` instead and requests no permission; Android coarsens the positions itself.
  - `[Rubric §26, Front-End Security]` assesses handling of permission-gated capabilities. The request is for location while in use only, and an approximate choice is never followed by a request for a precise one.
  - `[Rubric §12, Performance & Scalability]` assesses resource cost. A current read is limited to ten seconds at medium accuracy (the approximate read shares the time limit), so it is never an open-ended GPS acquisition.
- **Walkthrough**
  - `CurrentFixTimeout`: a `static readonly TimeSpan` of ten seconds.
  - `CheckGrantAsync()`: checks `LocationWhenInUse`, applies the Android coarse probe, and maps the status with `ToGrant`.
  - `RequestGrantAsync()`: raises the request through `MainThread.InvokeOnMainThreadAsync` with a `static` lambda and maps the result. Per its comment, MAUI answers `Restricted` when the user granted one of the two Android permissions.
  - `GetLastKnownAsync()` and `GetCurrentAsync(...)`: `GetLastKnownLocationAsync`, and `GetLocationAsync` with a `GeolocationRequest(GeolocationAccuracy.Medium, CurrentFixTimeout)` and the caller's token.
  - `GetLastKnownApproximateAsync()` and `GetCurrentApproximateAsync(...)`: on Android they call `AndroidApproximateLocation`; elsewhere they are the two library reads, because the approximate-or-precise choice is Android's.
  - `ToGrant`: `Granted` is `Full`, `Restricted` is `Approximate`, every other status is `None`. The `ToFix` overloads convert a MAUI location and, on Android, a native one, keeping the measurement time.
  - `AndroidApproximateLocation.GetLastKnown()` returns the newest last-known position any enabled provider holds. Its `GetCurrentAsync(...)` asks every enabled provider among `fused`, `network` and `gps` at once, returns the first position, and cancels the rest. A provider that refuses a coarse-only app is skipped. It answers `null` on timeout and on cancellation.
- **Why it's built this way**: every `#if ANDROID` of the location read sits here and in the Android-only helper, so [`LocationReader`](#locationreader) stays platform-free and testable. [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) for the layer.
- **Where it's used**: constructed by [`MauiGeolocationService`](#mauigeolocationservice) and nowhere else.
- **Caveats / not-in-source**: no test exercises this class or `AndroidApproximateLocation`, because both need the platform; `LocationReaderTests` covers the decisions above them. On Android a cancelled approximate read answers `null` rather than throwing, and the source comment says the platform library's read does the same.

### MauiGeolocationService
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Geo` · `MMCA.Common.UI.Maui/Capabilities/Geo/MauiGeolocationService.cs` · Level 4 · class (sealed)

- **What it is**: the MAUI adapter for [`IGeolocationService`](#igeolocationservice): a soft, one-shot device-position read that yields `null` on any refusal or failure. It is a thin shell: the decisions live in [`LocationReader`](#locationreader) and the platform calls in [`MauiLocationPlatform`](#mauilocationplatform).
- **Depends on**: [`IGeolocationService`](#igeolocationservice), [`GeoPoint`](#geopoint), [`LocationReader`](#locationreader) and [`MauiLocationPlatform`](#mauilocationplatform).
- **Concept**: a public adapter over two internal collaborators. The contract's promise, that location never blocks a feature, is kept in the reader; this type only gives the container something to register.
  - `[Rubric §1, SOLID]` assesses single responsibility among others. Contract, decision and platform call each have their own type, so a change to the Android grant handling touches neither the contract nor the freshness policy.
- **Walkthrough**
  - `_reader`: a `LocationReader` built over a new `MauiLocationPlatform` in the field initializer, not resolved from the container.
  - `IsSupported`: a constant `true`.
  - `GetCurrentOrLastKnownAsync(CancellationToken = default)`: returns `_reader.ReadAsync(cancellationToken)`.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). The collaborators are `internal` and nothing else needs them, so constructing them here keeps them out of the service collection and leaves the public type with a parameterless constructor. The singleton registration also gives the app one [`LocationReader`](#locationreader), which is what makes its memory of a refusal last as long as the app runs.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities(string)` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), overriding the [`NullGeolocationService`](#nullgeolocationservice) default (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). There is no browser implementation, so web heads keep the null default. ADC's [`PublicEventDetail`](group-21-conference-ui.md#publiceventdetail) reads it, together with [`IGeocodingService`](#igeocodingservice), for the distance-to-venue hint.
- **Caveats / not-in-source**: the Android location permissions are declared by the head, not here. ADC's manifest declares coarse and fine together, and its comment explains that MAUI's `LocationWhenInUse` throws when fine is missing (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/AndroidManifest.xml`).

### IAccessibilityAnnouncer
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Accessibility` · `MMCA.Common.UI/Services/Capabilities/Accessibility/IAccessibilityAnnouncer.cs` · Level 0 · interface

- **What it is**: a one-method contract that pushes a spoken announcement to the platform screen
  reader for events a sighted user perceives only visually (a live poll opening, a cart quantity
  changing).
- **Depends on**: BCL only (`System.Threading.Tasks.Task`, `System.Threading.CancellationToken`).
- **Concept introduced, the per-capability contract with per-host adapters.** This whole group is a
  family of narrow interfaces in `MMCA.Common.UI`, each wrapping one device capability so shared Blazor
  components can call it uniformly while three implementations (MAUI-native, browser-JS-interop, and an
  inert fallback) are chosen per host at DI composition time ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). `[Rubric §1, SOLID]`
  (interface segregation and dependency inversion: components depend on the tiny abstraction, never a
  platform SDK) and `[Rubric §2, Design Patterns]` (this is the Strategy/adapter plus Null-Object
  pairing repeated across the group). `[Rubric §21, Accessibility]` assesses whether non-visual users
  get equivalent information; this contract routes to MAUI `SemanticScreenReader` on native and an
  `aria-live` region in browsers, and is a deliberate silent no-op
  when no assistive technology is active.
- **Walkthrough**: `AnnounceAsync(string message, CancellationToken = default)`: announces politely, that is, without interrupting speech already in
  progress.
- **Why it's built this way**: a spoken-announcement need has no cross-platform BCL surface, so the
  capability is inverted behind an interface and satisfied by whichever adapter the host registers; the
  fallback keeps call sites unconditional (they never branch on "is a screen reader present").
- **Where it's used**: the framework default is the inert
  [`NullAccessibilityAnnouncer`](#nullaccessibilityannouncer), TryAdd-registered as a singleton in
  `AddDeviceCapabilityDefaults`; web heads override it with
  [`BrowserAccessibilityAnnouncer`](#browseraccessibilityannouncer) in `AddBrowserDeviceCapabilities`
  (both in `MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`), and
  the native [`MauiAccessibilityAnnouncer`](#mauiaccessibilityannouncer) ships in the
  `MMCA.Common.UI.Maui` package. ADC's
  [`LiveEventListener`](group-22-engagement-module.md#liveeventlistener) announces a poll opening
  through it, and Store's `CartDrawer` announces a changed quantity and an item put back into the bag with Undo.

### BarcodeScanPage

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Media` · `MMCA.Common.UI.Maui/Capabilities/Media/BarcodeScanPage.cs` · Level 0 · class (internal sealed partial)

- **What it is**: the modal scan surface behind [MauiBarcodeScannerService](#mauibarcodescannerservice): a full-bleed ZXing camera reader with a cancel button underneath and, for a continuous session, an outcome line over the bottom of the camera view. It is built in C# rather than XAML so the package ships no compiled resource dictionary and the page stays an implementation detail of the service.
- **Depends on**: no first-party types (it is `internal`, and only its owning service constructs it). Externals: `ZXing.Net.Maui` / `ZXing.Net.Maui.Controls` for `CameraBarcodeReaderView`, `BarcodeReaderOptions` and `BarcodeDetectionEventArgs`, MAUI's `ContentPage`, `Grid`, `Label`, `Button`, `SemanticProperties` and `SemanticScreenReader`, and BCL `TaskCompletionSource<T>`, `Volatile` and `Interlocked`.
- **Concept introduced**: *a session completion source separate from a per-wait decode source*. The page owns two kinds of completion. `_ended` is the session: it completes once, on whichever exit path comes first (the cancel button, the platform back gesture, the page disappearing, the caller's token, or the service closing it), and every one of those routes through `Cancel()`, whose `TrySetResult` makes the first exit win and the rest no-ops. `_decode` is one wait: each `NextDecodeAsync` call replaces it and turns detection on, and the first decoded frame resolves it and pauses the camera, so each wait yields exactly one payload however many frames the camera decodes in the meantime. A single-scan caller asks for one decode; a continuous session asks again and again on the same page.
  - `[Rubric §2, Design Patterns]` §2 assesses whether recognized patterns are applied deliberately rather than improvised. This is a promise/completion-source adapter over an event-driven control, the same mechanism [MauiSpeechToTextService](#mauispeechtotextservice) uses for the recognizer, applied here to a whole navigation surface, with an `Interlocked.Exchange` gate as the one-frame-per-wait latch.
  - `[Rubric §21, Accessibility]` §21 assesses whether every interactive surface is reachable and describable without sight. The reader and the cancel button get an explicit `SemanticProperties.SetDescription`, the page `Title` is the same camera description, and an outcome shown over the camera is both described and announced through `SemanticScreenReader.Default.Announce`, so a screen-reader user hears "Checked in" as a sighted operator sees it.
  - `[Rubric §25, Navigation & IA]` §25 assesses whether navigation state stays coherent. `OnBackButtonPressed` deliberately consumes the gesture instead of letting the platform pop, because the service owns the single `PopModalAsync` and a double pop would remove whatever page came next.
- **Walkthrough**
  - `_ended`: the session's `TaskCompletionSource<string?>`, constructed with `TaskCreationOptions.RunContinuationsAsynchronously`, so a continuation never runs inline on the thread that ends the session.
  - `_reader`, `_outcome`, `_onEnded`: the `CameraBarcodeReaderView`, the outcome `Label`, and the optional callback run once when the session ends.
  - `_decode` / `_wantDecode`: the current wait's completion source and a 0/1 flag that is 1 while a decode is wanted. The camera raises `BarcodesDetected` off the main thread frame after frame, so the exchange on this flag lets exactly one frame through per wait.
  - The constructor `BarcodeScanPage(string cancelText, string cameraDescription, Action? onEnded = null)` stores `onEnded` and builds the reader with `Formats = BarcodeFormats.TwoDimensional`, `AutoRotate = true`, `Multiple = false` and `IsDetecting = false`: detection stays off until the first `NextDecodeAsync`. Two-dimensional only is a deliberate accuracy choice: the affordance is a QR/DataMatrix scan, and admitting the 1D formats multiplies false positives on a shaky handheld frame. It subscribes `OnBarcodesDetected`, sets the reader's semantic description, and builds the hidden outcome `Label` (white 20-point text, 16x12 padding, on a 75% black background, bottom-aligned) placed over the bottom of the camera view where the operator's eyes already are. The cancel `Button` gets a 16-unit margin and its own semantic description. A `Grid` with a `GridLength.Star` row and a `GridLength.Auto` row holds the reader and the outcome line in the first row and the button in the second. `Title` and `Content` are assigned last.
  - `Ended` and `HasEnded`: the session task and whether it has completed.
  - `NextDecodeAsync()`: returns `null` at once when the session has ended; otherwise creates a fresh `_decode` source, sets `_wantDecode` to 1 with `Volatile.Write`, turns detection on, and returns `WaitForDecodeOrEndAsync` over the new task. It is called on the main thread, one wait at a time.
  - `ShowOutcome(string?)`: normalizes blank text to `null`, sets the label's text, visibility and semantic description, and announces non-null text to the screen reader. Passing `null` hides the line.
  - `Cancel()`: returns early unless `_ended.TrySetResult(null)` succeeds, so only the first call ends the session; that call stops detection and invokes `_onEnded`.
  - `OnBackButtonPressed()`: cancels and returns `true` to consume the gesture.
  - `OnDisappearing()`: cancels, then calls `base.OnDisappearing()`. This is the backstop that guarantees the camera is released even if the page leaves the stack by a route the class did not anticipate.
  - `WaitForDecodeOrEndAsync(...)`: `Task.WhenAny` over the decode and the session, yielding the payload only when the decode won and the session has not ended, otherwise `null`; `ConfigureAwait(true)` because the service reads the result on the main thread it awaits from.
  - `OnCancelClicked(...)`: forwards to `Cancel()`.
  - `OnBarcodesDetected(...)`: takes the first result with a non-blank `Value` and returns unless there is one and `Interlocked.Exchange(ref _wantDecode, 0)` finds a decode wanted. It then pauses the camera before resolving `_decode`, because continued detection would keep raising the event while the caller handles the payload or while a single-scan modal animates away.
  - `StopDetecting()`: clears `_wantDecode`, unsubscribes the handler and sets `IsDetecting = false`.
- **Why it's built this way**: `partial` is not stylistic here. It is required by CsWinRT1028 on the windows TFM because a `ContentPage` crosses the WinRT ABI, and the redundancy-style rules that object to it on the other TFMs are silenced project-wide in the csproj. Splitting the session from the per-wait decode is what lets one modal page serve a whole check-in line: the camera pauses on each hit, the outcome stays visible, and the next wait reopens detection on the same page instead of pushing a new one. Keeping the type `internal` means the scan surface is never part of the package's public contract: heads consume the capability through [IBarcodeScannerService](#ibarcodescannerservice) and can never take a dependency on the page's layout.
- **Where it's used**: constructed exclusively by [MauiBarcodeScannerService](#mauibarcodescannerservice) on the main thread, pushed modally and popped by the same service, once per single scan and once per continuous session, where the service passes its linked token source's `Cancel` as `onEnded`.

### MauiThemeStore

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Theme` · `MMCA.Common.UI.Maui/Theme/MauiThemeStore.cs` · Level 0 · class (internal static)

- **What it is**: the device-preference mirror of the user's Day/Dark choice for a MAUI head. It saves the resolved mode, reads it back synchronously, and applies it to the native `Application.UserAppTheme` ([ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)). The writer is the package's `NativeThemeSync` component (`MMCA.Common.UI.Maui/Components/NativeThemeSync.razor`), which saves the mode each time `ThemeService` resolves or changes it.
- **Depends on**: externals only, MAUI `Preferences.Default`, `Application.Current`, `AppTheme`. It reads `Preferences` directly and takes no injected service, so it is callable from a static context such as a page constructor.
- **Concept introduced**: *a synchronous cold-launch read for a theme that is otherwise decided asynchronously*. The web preference resolves after Blazor's first render, which would flash the OS theme behind the `BlazorWebView`. A tiny static store over `Preferences` can be read in a page constructor, so the native theme is correct before the first frame.
  - `[Rubric §18, UI Architecture]` §18 assesses whether host-specific plumbing is kept thin and in one place. The store is the only code that knows the preference key and its two string values (`PreferenceKey` `"mmca.theme"`, `"dark"`, `"light"`).
- **Walkthrough**
  - `Save(bool isDarkMode)`: writes `"dark"` or `"light"` under the key.
  - `ReadStoredIsDarkMode()`: returns `true`, `false`, or `null` for "nothing stored yet or an unrecognized value".
  - `ApplyStoredTheme()`: maps the stored value to `AppTheme.Dark`, `Light` or `Unspecified`, and returns without touching anything when there is no application, no stored mode, or the theme is already that value; otherwise it assigns `UserAppTheme`.
- **Why it's built this way**: first launch (nothing stored) keeps following the OS, exactly as the web preference does. The key's doc warns that renaming it silently drops every installed app back to the OS theme on its next cold launch, so treat it as a persisted contract. `Save` has no guard of its own: an exception from `Preferences` would reach `NativeThemeSync`.
- **Where it's used**: written by `NativeThemeSync`; read by [MauiInitialThemeModeSource](#mauiinitialthememodesource); and used twice by [MainPageBase](#mainpagebase) (`MMCA.Common.UI.Maui/MainPageBase.cs`). Its constructor calls `ApplyStoredTheme()`, and on Android, iOS and Mac Catalyst its `ThemeToken()` hands the stored mode to the page as a `MmcaTheme/dark|light` user agent token, which `theme-prepaint.js` paints the first frame from.

### NullAccessibilityAnnouncer
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Accessibility` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Accessibility/NullAccessibilityAnnouncer.cs` · Level 1 · class (sealed)

- **What it is**: the default [`IAccessibilityAnnouncer`](#iaccessibilityannouncer): screen-reader announcements are accepted and dropped.
- **Depends on**: [`IAccessibilityAnnouncer`](#iaccessibilityannouncer); BCL `Task`.
- **Concept**: the same neutral-default shape taught under [`AlwaysOnlineConnectivityStatusService`](#alwaysonlineconnectivitystatusservice), in its smallest possible form. Note there is no `IsSupported` probe on this contract, so a component cannot branch on availability and does not need to: announcing is fire-and-forget by design.
  - `[Rubric §21, Accessibility]` assesses whether non-visual users receive the information sighted users get. This default is the *absence* of that channel, which is why both real heads implement it: [`BrowserAccessibilityAnnouncer`](#browseraccessibilityannouncer) writes into an `aria-live` region and [`MauiAccessibilityAnnouncer`](#mauiaccessibilityannouncer) pushes to the OS screen reader. A head that keeps this default silently loses live-region announcements.
- **Walkthrough**: one member. `AnnounceAsync(string message, CancellationToken)` ignores both arguments and returns `Task.CompletedTask`.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Call sites stay unconditional: a component announces a change without first checking whether an assistive channel exists, and the container decides whether that announcement goes anywhere.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()`; overridden on web heads by `AddBrowserDeviceCapabilities()` (both in `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`) and on native heads by `AddMauiDeviceCapabilities()` (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`), so only a head that calls neither override keeps it. The shared bUnit base registers it for component tests through `AddDeviceCapabilityDefaults()`. Asserted non-throwing in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup).

### MauiInitialThemeModeSource

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Theme` · `MMCA.Common.UI.Maui/Theme/MauiInitialThemeModeSource.cs` · Level 1 · class (internal sealed)

- **What it is**: the MAUI implementation of [`IInitialThemeModeSource`](group-15-common-ui-framework.md#iinitialthememodesource) (`MMCA.Common.UI/Theme/IInitialThemeModeSource.cs`). Its one property, `IsDarkMode`, returns whatever [MauiThemeStore](#mauithemestore) has stored, as `bool?`.
- **Depends on**: [MauiThemeStore](#mauithemestore) and the shared `IInitialThemeModeSource` contract.
- **Concept introduced**: *a synchronous seed for the first paint*. Reading the stored preference through the store lets the theme provider choose Day or Dark for its first frame rather than painting light then switching to dark ([ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)). `null` means no stored choice, which leaves the decision to the JS path after the first render: the WebView's stored value, then the OS preference. A known value is authoritative at startup: [`ThemeService`](group-15-common-ui-framework.md#themeservice) adopts it and rewrites the WebView's own stored value from it, so a stale WebView value cannot win.
- **Walkthrough**: a one-line expression-bodied property over `MauiThemeStore.ReadStoredIsDarkMode()`. It reads the store on every access rather than caching, so a value saved later in the session is never stale.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`). Two consumers in `MMCA.Common.UI/Theme/` take it optionally, because web heads register none: `MmcaThemeProviders` reads it in `OnInitialized`, before the first render, and `ThemeService` seeds its `IsDarkMode` from it in the constructor, so the theme toggle starts in the mode the page is painted in.

### MauiSpeechToTextService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Media` · `MMCA.Common.UI.Maui/Capabilities/Media/MauiSpeechToTextService.cs` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [ISpeechToTextService](#ispeechtotextservice) ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)), driving CommunityToolkit.Maui's `SpeechToText` recognizer and owning the microphone permission flow.
- **Depends on**: [ISpeechToTextService](#ispeechtotextservice); `CommunityToolkit.Maui.Media.SpeechToText`; BCL `CultureInfo`, `IProgress<string>` and `TaskCompletionSource<T>`.
- **Concept introduced**: *bridging an event-driven recognizer to a single awaitable call*. The toolkit exposes start/stop plus "result updated" and "result completed" events; the contract wants one `ListenAsync` that returns the final text. A `TaskCompletionSource<string?>` resolved from the completion handler is the idiomatic adapter, the same shape [BarcodeScanPage](#barcodescanpage) uses for its exit paths.
  - `[Rubric §21, Accessibility]` and `[Rubric §24, Forms/Validation/UX Safety]`: dictation is an input affordance, so a permission denial or a recognizer failure must never wedge a form. Every negative outcome returns `null` and the affordance simply does nothing.
- **Walkthrough**
  - `IsSupported`: `true`.
  - `ListenAsync(CultureInfo culture, IProgress<string>? partialResults, CancellationToken = default)`: null-guards `culture`; requests recognition permissions and returns `null` when denied; creates the completion source with `RunContinuationsAsynchronously`; declares `OnUpdated` to forward interim text to `partialResults` and `OnCompleted` to resolve the final `Text` when the recognition result is successful and `null` otherwise; subscribes both; builds `SpeechToTextOptions` carrying the culture and `ShouldReportPartialResults` set only when a progress sink was supplied; starts listening through `MainThread.InvokeOnMainThreadAsync`; registers the caller's cancellation to resolve `null`; and awaits the completion. The `finally` unsubscribes both handlers and calls `StopListenAsync(CancellationToken.None)`, again marshalled to the main thread. `OperationCanceledException` returns `null`, and so does every other exception, via the filter `ex is not OperationCanceledException`.
- **Why it's built this way**: the platform recognizer must be created and driven from the main thread (Android's `SpeechRecognizer` refuses any other), and the permission await above it resumes on the thread pool, hence the main-thread hops around start and stop. The catch is deliberately broad: the contract promises `null`, and a throw would surface as an unhandled error in the dictating form. The guaranteed unsubscribe-and-stop in `finally` is what prevents a leaked recognizer session across dictations, and stopping with `CancellationToken.None` means a cancelled listen still shuts the microphone down rather than abandoning it. Reporting partial results only when the caller passed an `IProgress<string>` avoids paying for interim recognition events nobody consumes.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`); the fallback is [NullSpeechToTextService](#nullspeechtotextservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). The one caller is ADC's [`SessionLiveQuestionPanel`](group-23-engagement-live-layer.md#sessionlivequestionpanel), whose microphone button renders only when `IsSupported` is true and appends the recognized text to the question box.
- **Caveats / not-in-source**: heads must chain `.UseMauiCommunityToolkit()` onto their own `UseMauiApp<T>()` call for this adapter to work; the toolkit's MCT001 analyzer requires that call to appear in the app's own builder chain, so `UseMauiDeviceCapabilities()` cannot make it on the head's behalf (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`).

### MauiTextToSpeechService
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Media` · `MMCA.Common.UI.Maui/Capabilities/Media/MauiTextToSpeechService.cs` · Level 1 · class (sealed partial, `IDisposable`)

- **What it is**: the MAUI adapter for [`ITextToSpeechService`](#itexttospeechservice), speaking text over `TextToSpeech.Default` with locale matching and a cancellable in-flight utterance.
- **Depends on**: [`ITextToSpeechService`](#itexttospeechservice); MAUI Essentials `TextToSpeech`, `SpeechOptions`, `Locale`; BCL `Lock`, `CancellationTokenSource`, `CultureInfo`.
- **Concept**: single-utterance serialization plus best-effort locale selection. `[Rubric §21, Accessibility]` assesses assistive affordances; read-aloud is one, and it is offered as a first-class capability rather than a platform afterthought. `[Rubric §27, i18n]` assesses culture-awareness; the adapter looks for a voice whose language code equals the current UI culture's two-letter code and otherwise speaks with the platform default voice, so a device without an `es` voice still speaks rather than throwing. The match works on Android, where MAUI reports a bare language code. On iOS, Mac Catalyst and Windows MAUI reports the voice's full tag (for example `en-US`), so the two-letter comparison does not match there and the platform default voice speaks.
- **Walkthrough**
  - `_gate` (a `Lock`) and `_activeUtterance` (a nullable `CancellationTokenSource`) track the one in-flight utterance.
  - `IsSupported`: a constant `true`.
  - `SpeakAsync(string text, CancellationToken = default)`: guards `text` with `ArgumentException.ThrowIfNullOrWhiteSpace`, calls `StopAsync` first so a new utterance preempts the previous one, links a fresh CTS to the caller's token and stores it under the lock, then speaks with `SpeechOptions` whose `Locale` comes from `MatchLocaleAsync(CultureInfo.CurrentUICulture)`. `OperationCanceledException` is expected and swallowed, and so is every other exception (`catch (Exception ex) when (ex is not OperationCanceledException)`): a missing speech engine, an unsupported platform or any synthesizer failure ends the utterance silently rather than faulting the caller's button. The `finally` clears `_activeUtterance` only if it is still this utterance, then disposes the CTS.
  - `StopAsync()`: reads the active CTS under the lock, returns if there is none, else `CancelAsync`, swallowing `ObjectDisposedException` for the case where the utterance completed concurrently.
  - `Dispose()`: disposes and clears any active CTS under the lock.
  - `MatchLocaleAsync(CultureInfo culture)`: fetches the installed locales and returns the first whose `Language` matches the culture's two-letter ISO code, or `null` (meaning "platform default voice") on no match or on any non-cancellation failure to list voices.
- **Why it's built this way**: MAUI exposes no stop API, so `StopAsync` cancels the in-flight utterance's token instead. The `Lock`-guarded single-utterance state keeps overlapping `SpeakAsync` calls from talking over each other, and returning `null` from locale matching lets the platform choose a voice rather than failing the whole call. Reading aloud is a convenience, so both catch filters exclude only `OperationCanceledException` and absorb everything else. The class summary also notes that calls are expected from the renderer dispatcher: two off-dispatcher callers racing a live utterance can orphan a token source. The per-head selection itself is [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html).
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), overriding the [`NullTextToSpeechService`](#nulltexttospeechservice) default that the shared [`DependencyInjection`](#dependencyinjection) `TryAdd`s (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). The one caller is the read-aloud button on ADC's [`PublicSessionDetail`](group-21-conference-ui.md#publicsessiondetail) page (Conference module UI), which speaks the session description.

### BrowserAccessibilityAnnouncer
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Accessibility` · `MMCA.Common.UI/Services/Capabilities/Accessibility/BrowserAccessibilityAnnouncer.cs` · Level 2 · class (sealed)

- **What it is**: the web adapter for [`IAccessibilityAnnouncer`](#iaccessibilityannouncer). Where the native head calls the OS screen-reader API directly, the browser has no such API, so this writes the message into a visually hidden `aria-live="polite"` region that every screen reader already monitors.
- **Depends on**: [`IAccessibilityAnnouncer`](#iaccessibilityannouncer) and [`CapabilitiesJsModule`](#capabilitiesjsmodule) (constructor-injected); the `announce` export of `capabilities-interop.js` (`MMCA.Common.UI/wwwroot/capabilities-interop.js`).
- **Concept introduced**: the **live region** as the web's equivalent of a screen-reader announce call. The JS side (`MMCA.Common.UI/wwwroot/capabilities-interop.js`) creates one `div` on first use (and again if it has left the document) with `aria-live="polite"` and `role="status"`, styled inline (absolute, 1px, `clip-path: inset(50%)`) so it is invisible but not hidden from assistive tech, and appended to `document.body`. `announce` clears the region's text before setting it after a 50 ms timeout so that repeating the same message is re-announced rather than ignored as an unchanged node. `[Rubric §21, Accessibility]` assesses whether non-visual users receive information a sighted user gets from a purely visual change; this is the web head's channel for announcements made from code. Components that render their own message mark it as a live region instead, for example `OfflineBanner` with `role="status"`. `[Rubric §18, UI Architecture]` applies because the live region is created by the capability layer rather than by each page's markup, so a component that calls it needs no live-region markup of its own.
- **Walkthrough**: the constructor captures the shared module into `_module`. `AnnounceAsync(string message, CancellationToken = default)` is one awaited `InvokeOrDefaultAsync<bool?>("announce", [message], cancellationToken)` whose result is discarded: the contract returns `Task`, and there is no useful caller response to "the announcement did not land".
- **Why it's built this way**: routing through [`CapabilitiesJsModule`](#capabilitiesjsmodule) means an announcement fired during prerender (before any DOM exists) is a silent no-op instead of an exception, and so is one that reaches a torn-down circuit. Only a cancellation of the caller's own token propagates. Creating the region lazily in JS means the feature needs no markup or stylesheet from the host.
- **Where it's used**: registered scoped as `IAccessibilityAnnouncer` by `AddBrowserDeviceCapabilities()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); siblings are [`MauiAccessibilityAnnouncer`](#mauiaccessibilityannouncer) and [`NullAccessibilityAnnouncer`](#nullaccessibilityannouncer). The callers are listed under [`IAccessibilityAnnouncer`](#iaccessibilityannouncer).

### MauiBarcodeScannerService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Media` · `MMCA.Common.UI.Maui/Capabilities/Media/MauiBarcodeScannerService.cs` · Level 2 · class (sealed)

- **What it is**: the MAUI camera scanner for [IBarcodeScannerService](#ibarcodescannerservice), built on ZXing.Net.MAUI ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). It pushes [BarcodeScanPage](#barcodescanpage) modally over the current window page, resolves on the first decoded payload (or, for a continuous session, keeps the page open until the session ends), and pops the page again on every exit path.
- **Depends on**: [IBarcodeScannerService](#ibarcodescannerservice) (the contract), [BarcodeScanPage](#barcodescanpage) (the surface it drives) and [RepeatScanFilter](#repeatscanfilter) (drops a code still held in view during a continuous session). Externals: MAUI `Application`, `Page`, `MainThread`, `DeviceInfo` and `DevicePlatform`; MAUI Essentials `Permissions.Camera` and `PermissionStatus`; ZXing.Net.MAUI transitively through the page; BCL `Func<string>`, `CancellationToken.Register`, `CancellationTokenSource.CreateLinkedTokenSource`, `TimeProvider` and `ExceptionDispatchInfo`.
- **Concept introduced**: *lazily resolved localized text in a singleton*. `UseCommonBarcodeScanner` takes the two texts while the app is being built, which is **before** `MauiCultureInitializer` restores the user's persisted language ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)). Capturing the cancel label and camera description as strings at that moment would pin them to the device language for the life of the process, and no later in-app language switch would ever reach them. The class therefore takes `Func<string>` delegates only, and defers the resource lookup to the moment each scan page is built. This is a general trap worth internalizing: anything captured during host construction predates culture restoration.
  - `[Rubric §27, i18n]` §27 assesses whether the app follows the user's language everywhere, not just on pages rendered after a switch. There is no string-valued constructor to get this wrong with: the only way to build the service is to hand it the resource lookups themselves, which the XML doc spells out with a `() => Localizer["Cancel"]` example.
  - `[Rubric §11, Security]` and `[Rubric §30, Compliance/Privacy]` both bear on the camera permission. The head declares the permission (Android `CAMERA`, iOS `NSCameraUsageDescription`) and the service requests it **before** the page opens, because the camera view of a page opened without it stays black. A user who denies it, or a head that never declared it, therefore gets `null` with no page shown, never an exception. The request is also exposed on its own as `EnsureCameraAccessAsync`, so a caller can ask up front and show its own message on a denial: ADC's check-in scan page does exactly that before opening a continuous session (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/CheckIns/CheckInScan.razor.cs`).
  - `[Rubric §32, Dependency & Supply-Chain]` §32 assesses whether dependencies are carried only where needed. This service is registered by `UseCommonBarcodeScanner()` alone and is deliberately not folded into `UseMauiDeviceCapabilities()`, so a head that never scans neither registers the ZXing camera handler nor has to declare the camera permission for it (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`).
  - `[Rubric §21, Accessibility]` §21 assesses whether outcomes reach every user. In a continuous session the text the caller returns for each code is shown over the camera view and announced to a screen reader, and it stays until the next new code is decoded, so the operator actually sees (or hears) "Checked in" before the camera looks again.
- **Walkthrough**
  - `_cancelText` / `_cameraDescription`: the two deferred text resolvers.
  - The single constructor `MauiBarcodeScannerService(Func<string>, Func<string>)` null-guards both delegates and stores them.
  - `IsSupported`: `DeviceInfo.Current.Platform` equal to `DevicePlatform.Android` or `DevicePlatform.iOS`. Mac Catalyst and Windows have cameras, but the ZXing camera view is not a supported surface on those targets. In ADC, the one head that uses this, the check-in page there offers its manual name and email search instead.
  - `EnsureCameraAccessAsync(CancellationToken = default)`: returns `false` when unsupported or already cancelled, otherwise runs `RequestCameraAsync` on the main thread. A catch-all with a CA1031 suppression turns any throw into `false`, the justification being that a head that never declared the permission throws here and that must read as "no camera access".
  - `ScanAsync(CancellationToken = default)`: returns `null` unless `EnsureCameraAccessAsync` granted access, otherwise marshals to the main thread and invokes both delegates *there*, once per scan. The scan sits under its own `catch`-all with an explicit CA1031 suppression whose justification is that scanning is best-effort: a missing window, a denied camera and a handler-less platform must all read as "no scan".
  - `ScanContinuouslyAsync(Func<string, CancellationToken, Task<string?>> onScanned, CancellationToken = default)`: null-guards `onScanned`, returns quietly unless camera access is granted, then runs `RunSessionOnMainThreadAsync` on the main thread with both delegates invoked there. A CA1031 catch-all makes a missing window, a denied camera or a handler-less platform read as "the session ended". A callback exception is not swallowed: the session returns it as an `ExceptionDispatchInfo` and it is rethrown with its original stack only after the page is popped.
  - `OutcomeDwell`: `TimeSpan.FromMilliseconds(1500)`, how long a continuous session holds detection after a decode so the outcome is read before the camera looks again. It is a fixed value rather than an option, like [RepeatScanFilter](#repeatscanfilter)'s `RepeatWindow` (5 seconds, `MMCA.Common.UI/Services/Capabilities/Media/RepeatScanFilter.cs`), because it is a property of handheld scanning rather than of an app.
  - `RequestCameraAsync()`: checks `Permissions.Camera` and prompts only when the status is not already `Granted`, returning whether it ends up granted. Both awaits use `ConfigureAwait(true)` because the platform prompt must be raised from the main thread.
  - `ScanOnMainThreadAsync(...)`: resolves the host page and returns `null` if there is none, constructs the page, pushes it modally, registers the caller's cancellation token against `scanPage.Cancel`, awaits one `NextDecodeAsync`, and in a `finally` ends the page's session and pops the modal so the page leaves the stack on every path. The awaited calls use `ConfigureAwait(true)` on purpose: modal navigation and the camera view are main-thread bound and this method is already on that thread.
  - `RunSessionOnMainThreadAsync(...)`: resolves the host page or returns, creates a token source linked to the caller's token and passes its `Cancel` to the page as `onEnded`, so a lookup still in flight when the operator taps Cancel is told to stop. It pushes the page, registers the caller's token against `scanPage.Cancel`, and loops on `NextDecodeAsync` with a `RepeatScanFilter` over `TimeProvider.System`: a new payload goes to `HandleDecodeAsync`, and a captured callback failure ends the loop and is returned. After every decode, repeat or not, it waits `OutcomeDwell` or the session's end, whichever comes first, so a code held in view is not decoded at the camera's frame rate. The `finally` ends the session before the token source is disposed and makes the single pop.
  - `HandleDecodeAsync(...)`: clears the previous outcome first, awaits `onScanned(payload, sessionToken)`, treats an `OperationCanceledException` raised after the session token was cancelled as "nothing left to show", captures any other exception under a CA1031 suppression, and shows the returned text only while the session is still open.
  - `CurrentPage`: reads `Application.Current?.Windows` and returns `windows[0].Page` when the collection is non-empty. `Application.MainPage` is obsolete on the .NET 10 MAUI train, so the window's `Page` is the supported way to reach the active navigation stack.
- **Why it's built this way**: the single `PopModalAsync` living in each main-thread method's `finally`, paired with the page consuming the hardware back gesture, means exactly one pop happens per scan or per session no matter how it ended. Running a continuous session on one modal page, rather than calling `ScanAsync` in a loop, is what keeps the outcome on screen: a loop pushing a fresh page per code would reopen the camera the moment the outcome rendered, so the operator would never see it. Returning the callback's exception instead of throwing it inside the session lets the page close before the caller sees the failure.
- **Where it's used**: registered as a singleton `IBarcodeScannerService` by `UseCommonBarcodeScanner(Func<string>, Func<string>)`, through a factory that closes over the two delegates (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`). A head calls it after `AddUIShared`, so that plain `AddSingleton` is the last registration and wins over the `TryAddSingleton` default of [NullBarcodeScannerService](#nullbarcodescannerservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). ADC's MAUI head calls it with resource-lookup delegates for badge check-in QR scanning (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`), and ADC's check-in page drives it through `ScanContinuouslyAsync` (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/CheckIns/CheckInScan.razor.cs`).

### MauiMediaPickerService
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Media` · `MMCA.Common.UI.Maui/Capabilities/Media/MauiMediaPickerService.cs` · Level 2 · class (sealed)

- **What it is**: the MAUI adapter for [`IMediaPickerService`](#imediapickerservice): it opens the platform photo library or camera for avatar upload and returns the photo as a [`PickedMedia`](#pickedmedia), or `null`. A capture is downscaled and recompressed by the platform on the device; on Android a picked photo is read as its original bytes and re-encoded only when it is over the 2 MB avatar cap or carries an EXIF rotation, while the other platforms apply the platform resize to a pick as well.
- **Depends on**: [`IMediaPickerService`](#imediapickerservice) and [`PickedMedia`](#pickedmedia); MAUI Essentials `MediaPicker`, `MediaPickerOptions`, `DeviceInfo`, `FileResult`; on the Android TFM only, `Android.Media.ExifInterface` and `Android.Graphics` (`BitmapFactory`, `Matrix`, `Bitmap`).
- **Concept introduced, stream-ownership-safe cancellation.** The single most instructive detail in this class is *where* the cancellation check sits, and a comment above the check explains it. The token is checked **after** the file is picked but **before** the stream is opened. If it were checked after `OpenReadAsync`, throwing would leak the file handle, because at that instant nothing downstream owns anything disposable yet: the [`PickedMedia`](#pickedmedia) that takes ownership of the stream has not been constructed. A cancellation that lands *during* `OpenReadAsync` therefore just returns the picked media, which the caller disposes as usual. This is a good model for placing a cancellation check in any acquire-then-wrap sequence. The Android pick path keeps the same order (check, before `OpenReadAsync`) and copies the platform stream under `await using`, so the platform handle is released on every path, cancellation during the copy included.
  - `[Rubric §12, Performance & Scalability]` assesses resource handling. The ownership boundary here is explicit: either no stream is opened, or a `PickedMedia` exists to dispose it. On the Android path the original buffer is disposed when a re-encoded copy replaces it.
  - `[Rubric §15, Best Practices & Code Quality]` assesses disciplined suppressions. The one `#pragma warning disable` block is narrowly scoped and carries an inline justification: `CS0618` because `PickPhotoAsync` is obsolete only in favor of a multi-select API and an avatar is exactly one photo. The best-effort catches need no suppression at all, because they are exception filters rather than bare catches.
  - `[Rubric §30, Compliance/Privacy]` assesses whether personal data leaves the device only when it must. The upload options drop the photo's metadata, which also keeps the capture's location off the upload. The Android re-encode also writes a JPEG with no metadata; a picked original under the cap with no rotation is uploaded as picked.
  - `[Rubric §29, Resilience & Business Continuity]` assesses whether a failure surfaces as a clear refusal rather than silently bad data. The class doc records why the Android pick skips the platform resize: re-encoding every pick turns a truncated file into a valid half-black JPEG that the server then saves, whereas the original bytes are refused as undecodable. A photo that does not decode on the device is likewise handed over unchanged so the caller's size check or the server's decode refuses it with a message.
- **Walkthrough**
  - `MaxPhotoDimension = 1024` and `PhotoQuality = 85`: the resize bound and compression quality, because a full-size camera capture is several megabytes and an avatar upload is capped well below that.
  - `DownscaleAboveBytes = 2 * 1024 * 1024` (Android only): the avatar upload cap the consumers enforce (ADR-045, 2 MB); a picked original at or under it with no EXIF rotation is uploaded as picked.
  - `IsSupported`: a runtime check, `MediaPicker.Default.IsCaptureSupported || DeviceInfo.Current.Platform != DevicePlatform.WinUI`. In words: any non-WinUI platform is supported, and WinUI is supported only if the platform reports camera capture.
  - `PickPhotoAsync(CancellationToken = default)`: on Android it calls `PickOriginalAsync` with `MediaPicker.Default.PickPhotoAsync()` and no options; elsewhere it delegates to the shared core with `MediaPicker.Default.PickPhotoAsync(UploadOptions())`.
  - `CapturePhotoAsync(CancellationToken = default)`: runs the shared core on every platform with a picking function that probes `MediaPicker.Default.IsCaptureSupported` inside the guarded pick, calls `CapturePhotoAsync(UploadOptions())` when it holds, and yields a null `FileResult` on a device with no camera. The probe sits inside the guard so a platform fault while resolving the camera intent also becomes `null` rather than a throw.
  - `UploadOptions()`: the platform resize used by every capture and by a pick off Android, a fresh `MediaPickerOptions` with `MaximumWidth` and `MaximumHeight` at `MaxPhotoDimension`, `CompressionQuality` at `PhotoQuality`, `RotateImage = true` and `PreserveMetaData = false`. Rotation is applied to the pixels because the metadata that records the orientation is dropped. The platform returns the original file when it cannot process one, so a caller with a size limit still has to check it.
  - `PickCoreAsync(Func<Task<FileResult?>> pick, CancellationToken)`: the shared body. It invokes the supplied picker, returns `null` when the user cancelled the sheet, performs the ownership-safe cancellation check, opens the stream, and wraps it in a [`PickedMedia`](#pickedmedia) with the file name and a content type defaulted to `application/octet-stream` when the platform reports none. A single catch with the filter `ex is not OperationCanceledException`: the caller's own cancellation still propagates, and a denied permission, an unresolvable camera or any other platform failure becomes `null`.
  - `PickOriginalAsync(Func<Task<FileResult?>> pick, CancellationToken)` (Android only): picks with no platform processing, returns `null` on a cancelled sheet, checks the token, and copies the original into a `MemoryStream`. It reads the EXIF rotation; at or under `DownscaleAboveBytes` with no rotation it rewinds and returns the original with its own name and content type. Otherwise it calls `Downscale`; a `null` result (the bytes do not decode here) returns the original as well, and a successful one disposes the original and returns the JPEG named with a `.jpg` extension and content type `image/jpeg`. The same filtered catch turns any platform failure into `null`.
  - `ExifRotationDegrees(byte[])` (Android only): maps EXIF orientation 3, 6 and 8 to 180, 90 and 270 degrees and everything else to 0; the mirrored orientations are left as shot. A `Java.IO.IOException` reading the tags is 0.
  - `Downscale(byte[], int rotation)` (Android only): decodes the bounds alone and returns `null` when they are empty; doubles a power-of-two sample size while the longer edge at the next size stays at or above `MaxPhotoDimension`; decodes at that sample size, returning `null` on failure; scales the longer edge down to `MaxPhotoDimension` (never up, `Math.Min(1f, ...)`) and applies the rotation through one `Matrix`; then compresses a JPEG at `PhotoQuality`, disposing the buffer and returning `null` if compression fails, and returns the rewound stream.
- **Why it's built this way**: [ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html) for avatars and managed file storage, [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) for the layer, [ADR-049](https://ivanball.github.io/docs/adr/049-library-configureawait-policy.html) for the `ConfigureAwait(false)` on every await. Web heads do not need a native picker at all (they keep a browser file input), so the entire native flow, including its permission prompts, lives here behind the capability contract and never reaches the shared component. The Android pick re-encodes only when it must, so an intact photo under the cap reaches the server byte for byte and a corrupt one is refused there instead of being silently repaired into a broken image.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), overriding [`NullMediaPickerService`](#nullmediapickerservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). ADC's [`Profile`](group-24-identity-module.md#profile) page picks or captures an avatar through it, and Store's `ProductDetail` page captures a product photo; both show the control only when `IsSupported` is true. The registration comment records the prerequisite outside this package: the head must declare the camera permission itself, Android `CAMERA` plus the iOS usage strings.
- **Caveats / not-in-source**: `MediaPicker` owns the platform permission prompts, so no permission code appears in this class; a denied permission is one of the failures the filtered catch turns into `null`. Whether the platform actually honors the resize options on a given device is platform behavior: the class only states that the original file comes back when it cannot. The Android-only members compile only under `#if ANDROID`, and no test in MMCA.Common references this class (the MAUI package has no test project), so their on-device behavior is not determinable from source.

### IBiometricAuthenticator
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common.UI/Services/Capabilities/Auth/IBiometricAuthenticator.cs` · Level 0 · interface

- **What it is**: prompts for platform biometric or device-credential authentication (fingerprint,
  Face ID, a device passcode) to gate stored-token auto-login behind an opt-in app lock. The doc comment
  also names Windows Hello, but the MAUI adapter reports unavailable on Windows.
- **Depends on**: BCL only.
- **Concept introduced, fail-closed boolean auth gating.** `[Rubric §11, Security]` and
  `[Rubric §26, Front-End Security]` assess whether client-side auth degrades safely. The contract is deliberately
  all-booleans: availability and outcome are both `bool` so that on
  *any* failure the caller can only refuse, never take a weaker path: after a failed prompt
  `BiometricGate` stays locked and offers a retry or a sign-out to the login page. The
  app-lock gated by this service is toggled through
  [`DevicePreferenceKeys.AppLockEnabled`](#devicepreferencekeys) ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Walkthrough**
  - `IsAvailableAsync(CancellationToken = default)`: whether a
    biometric or device-credential prompt can be presented right now.
  - `AuthenticateAsync(string reason, CancellationToken = default)`:
    shows the platform prompt with a localized `reason`; returns
    `true` only on positive verification, and cancellation, lockout, and errors all collapse to `false`.
- **Why it's built this way**: folding cancellation, lockout, and error into a single `false` keeps the
  call site's decision binary (verified or not) and forbids a partial-success path; the localized
  `reason` is required because the platform surfaces it in the system prompt.
- **Where it's used**: implemented by [`MauiBiometricAuthenticator`](#mauibiometricauthenticator) and
  the inert [`NullBiometricAuthenticator`](#nullbiometricauthenticator), the TryAdd default
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); consumed by
  [`BiometricGate`](group-15-common-ui-framework.md#biometricgate), the overlay that prompts at app
  start and after a long enough absence, and by `AppLockSettingCard`, which offers the switch only when
  a prompt is available and verifies the user before turning the lock on. Faked in
  `BiometricGateTests` by
  [`FakeBiometricAuthenticator`](group-29-testing-infrastructure.md#per-project-test-rollup).
- **Caveats / not-in-source**: this contract only decides "is the user present". The stored tokens are
  behind [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice), which
  `BiometricGate` asks for a stored refresh token before it locks anything.

### AutofillCallback
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common.UI/Services/Capabilities/Auth/BrowserPasskeyCapability.cs` · Level 0 · class (internal sealed, nested)

- **What it is**: the .NET object that `passkeys.js` calls back into when the user picks a passkey from
  the browser's autofill suggestions. It is nested inside
  [`BrowserPasskeyCapability`](#browserpasskeycapability) and is not public.
- **Depends on**: BCL `Func<JsonElement, Task>` and `System.Text.Json.JsonElement`; the Blazor
  `[JSInvokable]` attribute.
- **Concept**: a JS-to-.NET callback target. Most browser adapters in this group call JS and await
  an answer; autofill inverts the direction, because the browser answers *later*, whenever the user
  picks a suggestion ([`BrowserConnectivityStatusService`](#browserconnectivitystatusservice) is the
  other adapter the browser calls back). The capability wraps the caller's delegate in this object and hands a
  `DotNetObjectReference` to JS; JS invokes it by method name
  (`MMCA.Common.UI/wwwroot/passkeys.js`). `[Rubric §18, UI Architecture]` assesses how UI code
  crosses the JS interop boundary; this keeps the interop-visible surface to one method on an
  internal type rather than exposing a component.
- **Walkthrough**: primary constructor capturing `onCredential`.
  `OnAutofillCredential(JsonElement credential)`, marked
  `[JSInvokable]`, forwards the assertion (the `AuthenticationResponseJSON` shape) to the delegate and returns its task.
- **Why it's built this way**: the reference is owned by the capability, which disposes the previous one
  before creating a new one and disposes it again in
  `DisposeAsync`, so a restarted autofill never leaks a .NET object that the
  JS runtime still tracks.
- **Where it's used**: created only by `BrowserPasskeyCapability.StartAutofillAsync`; no usage outside the defining file.

### ExternalSignInResult
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common.UI/Services/Capabilities/Auth/ExternalSignInResult.cs` · Level 0 · class (sealed)

- **What it is**: how a brokered external sign-in ended: whether it was handed off to the completion
  page (which still redeems the code and stores the tokens) and, when the server refused the sign-in, the server's error code (for example
  `Auth.ExternalEmailNotVerified`), so the Login page can show the same mapped refusal the web flow
  shows instead of a generic "try again".
- **Depends on**: BCL only.
- **Concept**: a small closed result type with a private constructor and two named ways in. It is not
  the framework `Result<T>` (taught in the primer): this lives in `MMCA.Common.UI`, carries no error
  list, and models one outcome a UI decision needs. `[Rubric §11, Security]` assesses authentication
  design; separating "the server refused you, here is why" from "dismissed or cancelled" keeps a
  sign-in that can never succeed from looking retryable.
- **Walkthrough**
  - Private constructor `(bool succeeded, string? errorCode)`.
  - `Success`: a static shared instance, the result of a sign-in that
    handed off to the completion page, with `ErrorCode` null.
  - `Succeeded` and `ErrorCode`: the error
    code is null on success and on any failure without one (dismissed, cancelled, unsupported, an
    unreadable callback).
  - `Failed(string? errorCode = null)`: the failed result, with or without
    a server code.
- **Why it's built this way**: a bare `bool` could not carry the server's reason, and the private
  constructor means a result is always one of the two shapes, never `Succeeded = true` with an error
  code.
- **Where it's used**: returned by [`IExternalAuthBroker.SignInAsync`](#iexternalauthbroker)
  (`MMCA.Common.UI/Services/Capabilities/Auth/IExternalAuthBroker.cs`).
  [`MauiExternalAuthBroker`](#mauiexternalauthbroker) returns `Failed()` on each local exit, `Failed(serverError)`
  when the callback carries a server error, and `Success` when a code was received
  (`MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs`);
  [`UnavailableExternalAuthBroker`](#unavailableexternalauthbroker) always returns `Failed()`. The Login
  page maps `ErrorCode` to a message and falls back to the generic failure text
  (`SignInWithBrokerAsync` in `MMCA.Common.UI/Pages/Auth/Login.razor`); covered by `LoginBrokerRefusalTests`
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Pages/Auth/Broker/LoginBrokerRefusalTests.cs`).

### IPasskeyCapability
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common.UI/Services/Capabilities/Auth/IPasskeyCapability.cs` · Level 0 · interface

- **What it is**: the head's WebAuthn capability: it runs the browser half of a passkey ceremony. Browser heads register
  [`BrowserPasskeyCapability`](#browserpasskeycapability); every other head keeps
  [`UnavailablePasskeyCapability`](#unavailablepasskeycapability), so a MAUI head hides the passkey
  sign-in button and the add-passkey action instead of offering a ceremony it cannot run.
- **Depends on**: BCL `System.Text.Json.JsonElement`, `Task`, `CancellationToken`.
- **Concept**: opaque JSON across the capability boundary. Options and credentials cross as
  `JsonElement` in the WebAuthn `*JSON` shapes (binary members base64url-encoded), exactly what the
  API's passkey endpoints take and return, so nothing between the endpoint and the browser has to
  understand them. It follows the same per-host contract shape taught at
  [`IAccessibilityAnnouncer`](#iaccessibilityannouncer) ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)), with an `IsAvailable` probe like
  [`IExternalAuthBroker`](#iexternalauthbroker). `[Rubric §11, Security]` assesses authentication design;
  the client never inspects or builds a credential, so the server stays the only party that verifies
  one ([ADR-139](https://ivanball.github.io/docs/adr/139-passkeys-webauthn-opt-in-sign-in.html)).
- **Walkthrough**
  - `IsAvailable`: whether this head can run a ceremony at all.
  - `CreateAsync(JsonElement options, CancellationToken = default)`:
    `navigator.credentials.create` for options from `auth/passkeys/register/options`; null when the
    user cancelled or the browser cannot.
  - `GetAsync(JsonElement options, CancellationToken = default)`:
    `navigator.credentials.get` with the browser's own prompt, for options from
    `auth/passkeys/signin/options`; null on cancel or no support.
  - `IsAutofillAvailableAsync(CancellationToken = default)`: whether the
    browser supports conditional mediation. It is asked BEFORE any sign-in options are requested for
    autofill, so a browser without it stores no server challenge.
  - `StartAutofillAsync(JsonElement options, Func<JsonElement, Task> onCredential, CancellationToken = default)`: starts autofill; the browser offers passkeys in the email field's
    suggestions and `onCredential` runs if one is picked. Returns true only when it started.
  - `CancelAutofillAsync()`: stops a pending autofill so a modal request can
    run.
- **Why it's built this way**: [ADR-139](https://ivanball.github.io/docs/adr/139-passkeys-webauthn-opt-in-sign-in.html) makes passkeys opt-in, and
  [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) selects the capability per head. Every member answers null or false
  rather than throwing on cancel or no support, so a component treats "no credential" as one case.
- **Where it's used**: TryAdd default [`UnavailablePasskeyCapability`](#unavailablepasskeycapability)
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`), overridden on browser heads
  by `AddBrowserDeviceCapabilities()` in the same file. The Login page offers passkeys only when
  `SignIn:OfferPasskeys` is on, the resolved capability reports `IsAvailable` and an
  [`IPasskeyUIService`](group-15-common-ui-framework.md#ipasskeyuiservice) is registered
  (`OffersPasskeys` in `MMCA.Common.UI/Pages/Auth/Login.razor.cs`).
  Injected by `PasskeySignInButton` (`MMCA.Common.UI/Components/Auth/PasskeySignInButton.razor.cs`) and
  `PasskeysPanel` (`MMCA.Common.UI/Components/Auth/PasskeysPanel.razor.cs`).

### BrowserPasskeyCapability
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common.UI/Services/Capabilities/Auth/BrowserPasskeyCapability.cs` · Level 1 · class (sealed)

- **What it is**: the browser adapter for [`IPasskeyCapability`](#ipasskeycapability): it runs the
  WebAuthn ceremony through `navigator.credentials` via the RCL's `passkeys.js` module.
- **Depends on**: [`IPasskeyCapability`](#ipasskeycapability), the nested
  [`AutofillCallback`](#autofillcallback), [`LazyJsModule`](group-15-common-ui-framework.md#lazyjsmodule),
  the internal [`JsInteropFailure`](group-15-common-ui-framework.md#jsinteropfailure) classifier,
  and Blazor's `IJSRuntime` and `DotNetObjectReference`; implements `IAsyncDisposable`.
- **Concept**: a ceremony that waits on a person. The browser prompt can sit for minutes while the user
  finds a security key or reads a phone, so the call carries its own limit, `CeremonyTimeout` of 5
  minutes, instead of the circuit's default interop timeout.
  Every interop failure (prerender, a torn-down circuit, a browser that throws, a timeout) folds into
  the same null or false answer a cancelled prompt gives.
  `[Rubric §18, UI Architecture]` assesses JS interop discipline; the module is imported lazily and once.
- **Walkthrough**
  - `ModulePath` is `./_content/MMCA.Common.UI/passkeys.js`; the
    constructor wraps it in a `LazyJsModule` over the host's `IJSRuntime`.
  - `IsAvailable => true`: always true on a browser head; whether
    this browser supports WebAuthn is checked by the module at ceremony time, which then answers null.
  - `CreateAsync` / `GetAsync` both go through
    `InvokeCeremonyAsync`, which links the caller's token to a
    `CancelAfter(CeremonyTimeout)` source and returns null on an interop failure unless the CALLER
    cancelled, in which case the cancellation propagates.
  - `IsAutofillAvailableAsync` invokes `isAutofillAvailable`,
    false on failure.
  - `StartAutofillAsync` disposes any previous callback, creates a
    `DotNetObjectReference<AutofillCallback>` and passes it with the options to `startAutofill`.
  - `CancelAutofillAsync` is a no-op until the module was
    imported, then calls `cancelAutofill` and swallows interop failures.
  - `DisposeAsync` disposes the callback and the module.
  - Every catch filter calls the shared
    `JsInteropFailure.IsUnavailable` (`MMCA.Common.UI/Common/JsInteropFailure.cs`), the shared
    definition of an interop failure (some framework types, such as `AppLockInertBackground`,
    still list their own catch clauses):
    `InvalidOperationException`, `JSDisconnectedException`, `JSException` or
    `OperationCanceledException` (which covers the `TaskCanceledException` of an interop timeout).
  - The JS exports it calls are `create`, `get`, `isAutofillAvailable`, `startAutofill` and
    `cancelAutofill` (`MMCA.Common.UI/wwwroot/passkeys.js`).
- **Why it's built this way**: [ADR-139](https://ivanball.github.io/docs/adr/139-passkeys-webauthn-opt-in-sign-in.html) passkey sign-in on browser heads,
  selected per head under [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Collapsing failures to null keeps callers
  from branching on interop exception types.
- **Where it's used**: registered scoped as `IPasskeyCapability` by `AddBrowserDeviceCapabilities()`
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). `BrowserPasskeyCapabilityTests`
  covers `IsAutofillAvailableAsync` only: the module's answer, and `false` when the browser throws
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Auth/BrowserPasskeyCapabilityTests.cs`).

### IExternalAuthBroker
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common.UI/Services/Capabilities/Auth/IExternalAuthBroker.cs` · Level 1 · interface

- **What it is**: runs an external sign-in (Apple, Google, GitHub or a configured OIDC provider) through the platform's system-browser
  authenticator instead of a web redirect, because the identity providers reject embedded WebViews.
- **Depends on**: [`ExternalSignInResult`](#externalsigninresult); otherwise BCL only.
- **Concept, native OAuth callback capture.** `[Rubric §11, Security]` and
  `[Rubric §26, Front-End Security]`. The default broker is unavailable, which keeps web heads on the full-page redirect
  flow; the MAUI implementation drives `WebAuthenticator` against the API's OAuth endpoints and
  hands the single-use completion code to the shared `/auth/oauth-complete` page, which owns the code
  exchange and the token storage. This is the client half of the native
  deep-link OAuth callback design ([ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)), where the server redirects a single-use completion code
  to an allow-listed custom scheme so `WebAuthenticator` can capture it (the redirect never carries tokens).
- **Walkthrough**
  - `IsAvailable`: whether a native brokered sign-in exists on this host
    (false on web heads).
  - `SignInAsync(string provider, CancellationToken = default)`: starts
    the brokered flow for a provider (its `auth/oauth/{provider}` segment, for example `google` or
    `github`): system-browser challenge and callback
    capture, then the hand-off of the single-use code to the completion page. It returns an
    [`ExternalSignInResult`](#externalsigninresult): whether the code was handed off and, when the
    server refused the sign-in, its error code. It never throws for a failed or dismissed flow: every
    such outcome is a failed result. The MAUI broker does the hand-off
    as a navigation to `/auth/oauth-complete?code=...`, with the `state` value when the callback returned one
    (`MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs`).
- **Why it's built this way**: an unavailable default means a component can ask `IsAvailable` and
  take the web redirect flow when it is false, so one login page serves
  every head ([ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)). Leaving the exchange and token storage to the shared completion page
  means native and web sign-ins finish through one code path. Returning the server's error code lets
  the native path show the same refusal text as the web flow, while a dismissal keeps the generic
  retry message (`MMCA.Common.UI/Pages/Auth/Login.razor`).
- **Where it's used**: implemented by [`MauiExternalAuthBroker`](#mauiexternalauthbroker) (native, `MMCA.Common.UI.Maui/DependencyInjection.cs`) and the fallback
  [`UnavailableExternalAuthBroker`](#unavailableexternalauthbroker), which is the TryAdd default
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); consumed by the login page's
  external-provider buttons (`MMCA.Common.UI/Pages/Auth/Login.razor`).

### NullBiometricAuthenticator
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Auth/NullBiometricAuthenticator.cs` · Level 1 · class (sealed)

- **What it is**: the default [`IBiometricAuthenticator`](#ibiometricauthenticator): biometrics unavailable, so the app-lock settings card shows a "not available" text instead of its switch.
- **Depends on**: [`IBiometricAuthenticator`](#ibiometricauthenticator); BCL `Task`.
- **Concept**: *fail closed*. Most defaults in this unit degrade toward "nothing happens", which is safe because nothing was being protected. This one degrades toward "authentication did not succeed", which is the only safe direction for a security gate: `AuthenticateAsync` returns `false`, never `true`, so a caller that skips the availability probe and treats the result as a grant still cannot unlock anything.
  - `[Rubric §11, Security]` assesses whether security decisions default to denial. Both members return `false`, so an absent capability can never be mistaken for a passed check.
  - `[Rubric §1, SOLID]` assesses substitutability. The distinction matters here: a Null Object must preserve the *semantics* of the contract, and for an authenticator that means denial, not a convenient success.
- **Walkthrough**
  - `IsAvailableAsync(CancellationToken)`: `Task.FromResult(false)`; `AppLockSettingCard` then offers no switch.
  - `AuthenticateAsync(string reason, CancellationToken)`: `Task.FromResult(false)`, ignoring the reason string that a real prompt would display.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). App lock is a native-only affordance, and web heads already sit behind the normal auth pipeline, so the framework does not simulate a biometric prompt in a browser.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); [`MauiBiometricAuthenticator`](#mauibiometricauthenticator) is the only override (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`). Both members are asserted false in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup).

### UnavailablePasskeyCapability
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common.UI/Services/Capabilities/Auth/UnavailablePasskeyCapability.cs` · Level 1 · class (sealed)

- **What it is**: the default [`IPasskeyCapability`](#ipasskeycapability): no WebAuthn on this head. Every
  non-browser head keeps it (the MAUI head included, which has no native passkey implementation), so the
  shared sign-in page hides its passkey button there, and the passkeys panel shows a notice in place of
  its add-passkey action while still listing, renaming and deleting passkeys.
- **Depends on**: implements [`IPasskeyCapability`](#ipasskeycapability); BCL `Task` and `JsonElement`.
- **Concept**: the same Null Object default as
  [`UnavailableExternalAuthBroker`](#unavailableexternalauthbroker), named the same way; both contracts
  probe `IsAvailable`. `[Rubric §11, Security]` assesses whether an absent capability fails
  closed: every ceremony answers "no credential", never a fabricated one.
- **Walkthrough**: `IsAvailable => false`; `CreateAsync` and
  `GetAsync` return a completed null;
  `IsAutofillAvailableAsync` and `StartAutofillAsync` return false; `CancelAutofillAsync` returns `Task.CompletedTask`.
- **Why it's built this way**: [ADR-139](https://ivanball.github.io/docs/adr/139-passkeys-webauthn-opt-in-sign-in.html). Passkeys are opt-in and browser-only, so
  the zero-configuration answer is "not on this head", and a browser head gains them through
  `AddBrowserDeviceCapabilities()`.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()`
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); replaced on browser heads by
  [`BrowserPasskeyCapability`](#browserpasskeycapability). With this default resolved,
  the Login page does not offer passkeys (`MMCA.Common.UI/Pages/Auth/Login.razor.cs`). It is
  the non-WebAuthn head in `PasskeysPanelTests`, `LoginPasskeyTests` and the ADC `ProfilePasskeysTests`.

### UnavailableExternalAuthBroker

> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Auth` · `MMCA.Common.UI/Services/Capabilities/Auth/UnavailableExternalAuthBroker.cs` · Level 2 · class (sealed)

- **What it is** - the default [`IExternalAuthBroker`](#iexternalauthbroker): there is no native sign-in broker on this head. It reports itself unavailable and refuses to run a brokered flow, which keeps the shared Login page on its ordinary full-page OAuth redirect.
- **Depends on** - implements [`IExternalAuthBroker`](#iexternalauthbroker); returns [`ExternalSignInResult`](#externalsigninresult); BCL `Task` otherwise. No `NavigationManager`, no configuration, no HTTP, no state.
- **Concept introduced - the fallback that is the *correct* behavior, not a degraded one.** The other defaults in this unit stand in for a capability that simply is not there (no geocoder, no camera). This one is different, and the class doc is explicit about it: for a web head, "no native broker" is not a shortfall, it is the right answer, because the browser already has a perfectly good OAuth flow, the redirect. Identity providers reject embedded WebViews, which is the whole reason a *native* broker exists at all (`MMCA.Common.UI/Services/Capabilities/Auth/IExternalAuthBroker.cs`); a browser has no WebView problem to solve. So `IsAvailable == false` here means "use the flow you already have," and the login page's provider buttons take the redirect path.
  - Note the naming signal too. It is `Unavailable...`, not `Null...`, matching this contract's `IsAvailable` probe rather than the `IsSupported` probe most of the other probed contracts use; [`UnavailablePasskeyCapability`](#unavailablepasskeycapability) is named the same way. The prefix is not a strict rule: [`NullLocalCacheStore`](#nulllocalcachestore) and [`NullBiometricAuthenticator`](#nullbiometricauthenticator) also answer an availability probe and keep `Null...`.
  - `[Rubric §11, Security]` §11 assesses authentication design. Making the *absence* of native brokering the default means no build accidentally routes an OAuth flow through an unconfigured broker; a head opts in to brokering by registering a real one, and the MAUI broker itself stays unavailable until the head configures `OAuth:MobileRedirectScheme`.
  - `[Rubric §26, Front-End Security]` §26 assesses browser-side security posture. The default keeps every web head on the provider-sanctioned redirect flow rather than any in-app substitute.
  - `[Rubric §2, Design Patterns]` §2 assesses pattern fit; structurally this is the same Null Object shape taught at [`NullGeocodingService`](#nullgeocodingservice), here applied to a two-member contract.
- **Walkthrough** - `sealed class` implementing the interface. `IsAvailable => false` is the probe the login page reads to decide whether a provider button runs the broker or the redirect. `SignInAsync(string provider, CancellationToken cancellationToken = default)` ignores both arguments and returns `Task.FromResult(ExternalSignInResult.Failed())`, an already-completed task, so a caller that skips the probe and calls anyway gets a clean "not authenticated" answer with no server error code instead of an exception.
- **Why it's built this way** - [ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html) (mobile deep links and native OAuth callback) governs the native path, and [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) governs the per-head selection. One Login page has to serve three heads; giving it a resolved broker with an availability probe means it never needs to know which head it is on, and this default makes the web behavior the zero-configuration one.
- **Where it's used** - `TryAdd`-registered as a singleton by `AddDeviceCapabilityDefaults` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`), and resolved by the shared Login page, which injects the broker (`MMCA.Common.UI/Pages/Auth/Login.razor`). For Apple, Google and GitHub the page renders either a button that calls `SignInWithBrokerAsync` or one that calls `SignInWithRedirectAsync`, on `ExternalAuthBroker.IsAvailable`; a configured OIDC provider's button makes the same choice in `SignInWithOidcAsync` (`MMCA.Common.UI/Pages/Auth/Login.razor.cs`). `SignInWithBrokerAsync` is the one place that calls `SignInAsync(provider)`. With this default resolved, every provider button takes the redirect path: the click stores a per-attempt OAuth state and then does a full-page navigation to the API's challenge endpoint. The MAUI head overrides it with [`MauiExternalAuthBroker`](#mauiexternalauthbroker), registered `AddScoped` (`MMCA.Common.UI.Maui/DependencyInjection.cs`); the WebAssembly and Blazor Server heads keep this default, since `AddBrowserDeviceCapabilities` contains no broker override. `CapabilityFallbackTests` covers this default directly (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/CapabilityFallbackTests.cs`), and the login broker-refusal tests substitute a mocked `IExternalAuthBroker` instead (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Pages/Auth/Broker/LoginBrokerRefusalTests.cs`).

### AppResumedEventArgs
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStatus/AppResumedEventArgs.cs` · Level 0 · class (sealed)

- **What it is**: the event args for [`IAppLifecycleNotifier`](#iapplifecyclenotifier)'s `Resumed` event,
  carrying how long the app was in the background before it came back to the foreground.
- **Depends on**: BCL only (`System.EventArgs`, `System.TimeSpan`).
- **Concept, a primary-constructor event-args type.** The whole class is a primary constructor and one
  readonly property; there is no logic here, only a data carrier for the resume signal.
- **Walkthrough**
  - `BackgroundDuration`: set once from the constructor argument and never
    mutated. It is `TimeSpan.Zero` when the resume had no recorded background entry.
- **Why it's built this way**: a primary constructor keeps a pure data-carrier args type to a single
  line, matching the shape .NET event args normally take.
- **Where it's used**: raised by [`AppLifecycleNotifier`](#applifecyclenotifier)`.NotifyResumed()`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStatus/AppLifecycleNotifier.cs`);
  read by [`BiometricGate`](group-15-common-ui-framework.md#biometricgate), whose `OnResumed` handler re-locks the app when the background gap meets or
  exceeds its re-lock threshold (`ReLockAfter`, 30 seconds by default)
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Capabilities/BiometricGate.razor.cs`).

### IBatteryStatusService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common.UI/Services/Capabilities/DeviceStatus/IBatteryStatusService.cs` · Level 0 · interface

- **What it is**: exposes the platform energy-saver state (plus a change event) so live features can
  throttle themselves on a draining battery.
- **Depends on**: BCL only (`System.EventHandler`).
- **Concept, the property plus change-event capability shape.** This is one of the group's two
  read-a-state, react-to-changes contracts (the other is [`IConnectivityStatusService`](#iconnectivitystatusservice)):
  a bool property plus an `EventHandler` that fires after it changes, with handlers re-reading the
  property. `[Rubric §12, Performance & Scalability]` and `[Rubric §23, Front-End Performance]` assess
  whether the client adapts work to device constraints; here a component can skip a SignalR channel
  auto-join when the OS reports low-power mode. The null fallback, which web heads keep,
  always reports `false` and never raises the event, so a non-native head
  simply behaves as "never energy-saving".
- **Walkthrough**
  - `EnergySaverChanged`: raised after `IsEnergySaverOn` changes;
    handlers read the new value from the property rather than from event args.
  - `IsEnergySaverOn`: whether OS energy saver or low-power mode is
    active right now.
- **Why it's built this way**: the property-plus-event shape lets a component both read the current
  state on render and subscribe for later transitions without polling; the always-false fallback keeps
  the throttling logic branch-free on non-native heads.
- **Where it's used**: implemented by [`MauiBatteryStatusService`](#mauibatterystatusservice) and the
  fallback [`NullBatteryStatusService`](#nullbatterystatusservice), which is the TryAdd default
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); consumed by ADC's
  [`LiveEventListener`](group-22-engagement-module.md#liveeventlistener), which skips the live-channel
  auto-join while energy saver is on and shows a toast with a "join anyway" action instead. It reads the
  property at join time; no component subscribes to `EnergySaverChanged`.

### IConnectivityStatusService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common.UI/Services/Capabilities/DeviceStatus/IConnectivityStatusService.cs` · Level 0 · interface

- **What it is**: reports whether the device currently has network access (with a change event and an
  explicit initialize step), so shared components can show an offline banner and skip doomed API calls.
- **Depends on**: BCL only (`System.EventHandler`, `System.Threading.Tasks.ValueTask`).
- **Concept, offline-awareness at the UI edge.** `[Rubric §29, Resilience & Business Continuity]`
  assesses graceful degradation; this contract lets the UI stay usable offline rather than hang on dead
  requests. There are three host behaviors: MAUI
  wraps `Connectivity.Current`, the browser heads (Blazor Server and WebAssembly, through
  `AddBrowserDeviceCapabilities`) watch `navigator.onLine`, and a head that registers neither keeps
  the always-online default. It
  extends the property-plus-event shape of [`IBatteryStatusService`](#ibatterystatusservice) with an
  `InitializeAsync` because the browser adapter needs explicit JS listener setup.
- **Walkthrough**
  - `ConnectivityChanged`: raised after `IsOnline` changes; handlers
    read the new value from the property.
  - `IsOnline`: defaults to `true` until known, so the UI starts optimistic rather than flashing an offline
    banner on first render.
  - `InitializeAsync(CancellationToken = default)`: starts change
    monitoring where that needs explicit setup (browser JS listeners); called from `OnAfterRenderAsync`.
    It is a no-op where no setup is needed, and safe to call repeatedly on every implementation.
- **Why it's built this way**: `ValueTask InitializeAsync` keeps the always-ready implementations
  allocation-free while giving the browser adapter a place to attach listeners after the first render
  (JS interop is unavailable during prerender).
- **Where it's used**: implemented by [`MauiConnectivityStatusService`](#mauiconnectivitystatusservice),
  [`BrowserConnectivityStatusService`](#browserconnectivitystatusservice) (the scoped browser override, `MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`), and the framework default
  [`AlwaysOnlineConnectivityStatusService`](#alwaysonlineconnectivitystatusservice)
  (same file). Consumed in `MMCA.Common.UI` by `OfflineBanner`, `OfflineWriteNotifier`,
  `OfflineFirstPageSnapshot` and
  [`OfflineWriteQueue`](group-15-common-ui-framework.md#offlinewritequeue), and in ADC by the public
  session schedule and session bookmark services. Faked in `OfflineBannerTests` by
  [`FakeConnectivityService`](group-29-testing-infrastructure.md#per-project-test-rollup).

### IHapticFeedbackService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common.UI/Services/Capabilities/DeviceStatus/IHapticFeedbackService.cs` · Level 0 · interface

- **What it is**: fires tactile feedback on interactions (bookmark toggles, poll votes). Native-only:
  the web fallback is a hidden no-op.
- **Depends on**: BCL only (`System.TimeSpan`).
- **Concept, decoration-not-behavior capability.** `[Rubric §18, UI Architecture]`. The methods are
  fire-and-forget `void` (not `Task`) and failures are swallowed because "haptics are decoration, never
  behavior", so a missing or throwing vibrator can never affect what
  the app does. `IsSupported` is `false` on the web fallback.
- **Walkthrough**
  - `IsSupported`: whether the platform can produce haptics.
  - `Click()`: short feedback for taps and toggles.
  - `LongPress()`: stronger feedback for long-press interactions.
  - `Vibrate(TimeSpan duration)`: raw vibration for attention-level
    cues (for example a notification arriving while the app is foregrounded).
- **Why it's built this way**: synchronous `void` matches the fire-and-forget nature of a UI micro-cue
  (no caller waits on a buzz), and the swallow-failures rule keeps a decorative effect out of the
  correctness path.
- **Where it's used**: implemented by [`MauiHapticFeedbackService`](#mauihapticfeedbackservice) and the
  no-op [`NullHapticFeedbackService`](#nullhapticfeedbackservice), the TryAdd default
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). ADC calls `Click()` on
  bookmark toggles and poll votes; Store calls it from its catalog and order pages. Neither app calls
  `LongPress()` or `Vibrate()`.

### AlwaysOnlineConnectivityStatusService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStatus/AlwaysOnlineConnectivityStatusService.cs` · Level 1 · class (sealed)

- **What it is**: the default [`IConnectivityStatusService`](#iconnectivitystatusservice) for any head with no better answer: it reports the device permanently online and never raises a change event. Only a head that registers no connectivity source keeps it: the Blazor Server, WebAssembly and MAUI heads all override it.
- **Depends on**: [`IConnectivityStatusService`](#iconnectivitystatusservice) only. Externals: BCL `EventHandler` and `ValueTask`.
- **Concept introduced, the neutral capability default.** Every capability contract has a fallback like this one, so the shared shape is worth teaching once. Every device capability in this group is a narrow interface that shared Blazor components inject directly, and a component cannot ask "am I on MAUI or in a browser" without becoming host-aware. So the framework guarantees that *every* contract always resolves: `AddDeviceCapabilityDefaults()` `TryAdd`-registers one of these fallbacks for each interface (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`), and a head that can do better calls a plain `Add` afterwards, so last-registration-wins swaps in the real implementation with no component change. Note the vocabulary distinction this class draws: most siblings are Null Objects (they report the capability absent), but this one is a *neutral* default that assumes the working state, which is why it is named `AlwaysOnline...` rather than `Null...`.
  - Also worth reading closely: the `ConnectivityChanged` event is declared with explicit empty `add`/`remove` accessors rather than as a field-like event. Subscribing therefore compiles and costs nothing, but the instance never stores a delegate, so this process-lifetime singleton can never root a subscriber component. A field-like event would have kept every disposed component alive until it unsubscribed.
  - `[Rubric §2, Design Patterns]` assesses whether classic patterns are used where they earn their keep. Null Object plus Adapter is the pairing that runs through this whole capability family: one inert default, one platform adapter per head.
  - `[Rubric §1, SOLID]` assesses SOLID adherence. Liskov substitutability is the entire mechanism here, since a component holds only the interface and cannot tell which implementation it received.
  - `[Rubric §22, Responsive / Cross-Browser]` assesses graceful behavior across heads and browsers. One shared component tree runs unchanged on Blazor Server, WebAssembly and MAUI precisely because the container, not the component, answers the "what can this device do" question.
- **Walkthrough**
  - `ConnectivityChanged`: accessor-only event, both bodies documented no-ops ("Never raised: connectivity is constant on this host").
  - `IsOnline`: a constant `true`.
  - `InitializeAsync(CancellationToken)`: returns `ValueTask.CompletedTask`. The contract asks callers to invoke this from `OnAfterRenderAsync` and promises it is a safe repeat call on every implementation (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStatus/IConnectivityStatusService.cs`); here there is nothing to start.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). A head with no connectivity source cannot know that the device went offline. Reporting offline would show the banner permanently and stop the offline-aware services from sending, so a constant `true` is the safe answer: calls are attempted and fail on their own terms.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()`; overridden by [`BrowserConnectivityStatusService`](#browserconnectivitystatusservice) in `AddBrowserDeviceCapabilities()`, which the Blazor Server hosts get from `AddMmcaBlazorWebHost` (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`) or call directly, and by [`MauiConnectivityStatusService`](#mauiconnectivitystatusservice) on native heads (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`). The visible consumer is the shared `OfflineBanner` component, which renders nothing while `IsOnline` is true (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Capabilities/OfflineBanner.razor`). The shared bUnit harness calls `AddDeviceCapabilityDefaults()`, so component tests get a deterministic online state instead of each repo's test base mirroring the list by hand (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs`); MMCA.Common's bUnit base and ADC's Conference bUnit base both inherit it from that harness (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/BunitTestBase.cs`, `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/BunitTestBase.cs`), and [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) asserts `IsOnline` stays true across `InitializeAsync` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/CapabilityFallbackTests.cs`).

### IAppLifecycleNotifier
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStatus/IAppLifecycleNotifier.cs` · Level 1 · interface

- **What it is**: the contract the native host calls to record when the app leaves and returns to the
  foreground, and the event shared components subscribe to for the return.
- **Depends on**: [`AppResumedEventArgs`](#appresumedeventargs); BCL
  `EventHandler<T>`.
- **Concept, a two-call background/foreground protocol.** Unlike the property-plus-event contracts
  elsewhere in this group ([`IBatteryStatusService`](#ibatterystatusservice),
  [`IConnectivityStatusService`](#iconnectivitystatusservice)), this contract has no state to read: it is
  purely a pair of notification methods plus the event the second one raises. The host owns calling both
  methods; nothing in the interface can be polled.
- **Walkthrough**
  - `Resumed`: raised when the app returns to the foreground, carrying an
    [`AppResumedEventArgs`](#appresumedeventargs).
  - `NotifyEnteredBackground()`: called by the native host when the app
    leaves the foreground; records the timestamp.
  - `NotifyResumed()`: called by the native host on return to the
    foreground; computes the elapsed background time and raises `Resumed`.
- **Why it's built this way**: splitting "entered background" and "resumed" into two host-driven calls
  (rather than a single toggle) lets the implementation compute an accurate elapsed duration instead of
  the host having to track and pass a timestamp itself.
- **Where it's used**: implemented by [`AppLifecycleNotifier`](#applifecyclenotifier), registered as a
  singleton in `AddDeviceCapabilityDefaults()`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); driven
  by [`WindowLifecycleExtensions`](#windowlifecycleextensions), whose `AttachMmcaAppLifecycle` wires
  the MAUI `Window.Stopped` and `Window.Resumed` events to `NotifyEnteredBackground()` and
  `NotifyResumed()`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/WindowLifecycleExtensions.cs`). The ADC and Store
  MAUI heads both call it from `CreateWindow` in `App.xaml.cs` (for example
  `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/App.xaml.cs`); web heads never signal the notifier. Consumed by
  [`BiometricGate`](group-15-common-ui-framework.md#biometricgate) to re-lock after a long enough
  absence, and by Store's `OrphanOrderRecovery` banner to check again for an unfinished checkout.
- **ADRs**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html).

### NullBatteryStatusService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStatus/NullBatteryStatusService.cs` · Level 1 · class (sealed)

- **What it is**: the default [`IBatteryStatusService`](#ibatterystatusservice): energy saver is never reported active.
- **Depends on**: [`IBatteryStatusService`](#ibatterystatusservice); BCL `EventHandler`.
- **Concept**: the property-plus-change-event capability shape, reduced to its inert form. It uses the same accessor-only event trick introduced under [`AlwaysOnlineConnectivityStatusService`](#alwaysonlineconnectivitystatusservice): subscription compiles, no delegate is retained, nothing is ever raised, and therefore this singleton cannot leak subscribers.
  - `[Rubric §12, Performance & Scalability]` assesses whether work adapts to constraints. Answering `false` means "do not throttle", which is the right default on a desktop browser or a server-rendered circuit where there is no battery to conserve.
- **Walkthrough**
  - `EnergySaverChanged`: explicit empty `add`/`remove`, documented as never raised because there is no battery state on this host.
  - `IsEnergySaverOn`: constant `false`.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). A live feature asks this before it auto-joins a real-time channel; on a host with no power constraint the honest answer is "not conserving", so the feature runs at full fidelity.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); [`MauiBatteryStatusService`](#mauibatterystatusservice) is the native override (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`), and `AddBrowserDeviceCapabilities()` registers no battery implementation, so web heads keep this default. [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) asserts `IsEnergySaverOn` is false.

### NullHapticFeedbackService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStatus/NullHapticFeedbackService.cs` · Level 1 · class (sealed)

- **What it is**: the default [`IHapticFeedbackService`](#ihapticfeedbackservice): no haptics hardware, so every call is a no-op.
- **Depends on**: [`IHapticFeedbackService`](#ihapticfeedbackservice); BCL `TimeSpan`.
- **Concept**: a *synchronous* capability contract. Its methods return `void`, not `Task`, because a haptic tick is a fire-and-forget hardware pulse that no caller ever waits on. That shape lets a component call `Click()` inline in an event handler without an `await`, and this default makes doing so free everywhere.
  - `[Rubric §18, UI Architecture]` assesses separation of presentation concerns. Feedback intent ("this was a click", "this was a long press") lives in the component; how, or whether, the device expresses it lives behind the interface.
- **Walkthrough**
  - `IsSupported`: constant `false`, so a caller can skip the feedback; Store's pages check it before calling `Click()`, while ADC's call it unconditionally.
  - `Click()`, `LongPress()` and `Vibrate(TimeSpan duration)`: three empty bodies, each carrying the explanatory comment "No haptics on this host" so the emptiness reads as deliberate rather than unfinished.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Haptics are pure enhancement, never the carrier of information, so silently doing nothing is a complete implementation of the contract on a host without a vibrator.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); [`MauiHapticFeedbackService`](#mauihapticfeedbackservice) is the native override (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`) and `AddBrowserDeviceCapabilities()` registers no haptics implementation, so web heads keep this. ADC's Engagement UI tests register it explicitly for the live pages (for example `MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Pages/LiveChannelJoinTests.cs`), and [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) asserts that it reports unsupported and that all three calls do not throw.

### AppLifecycleNotifier
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStatus/AppLifecycleNotifier.cs` · Level 2 · class (sealed)

- **What it is**: the sole implementation of [`IAppLifecycleNotifier`](#iapplifecyclenotifier). It
  tracks the timestamp an app entered the background and computes the elapsed away-time when it resumes,
  raising `Resumed` with that duration.
- **Depends on**: [`IAppLifecycleNotifier`](#iapplifecyclenotifier), [`AppResumedEventArgs`](#appresumedeventargs);
  `System.TimeProvider` (optional constructor parameter, defaults to `TimeProvider.System`) and
  `System.Threading.Lock`.
- **Concept, `TimeProvider` for testable elapsed-time math.** The constructor accepts an optional
  `TimeProvider` instead of calling `DateTimeOffset.UtcNow` directly, so
  tests can inject a fake clock and assert an exact `BackgroundDuration` without a real sleep. A
  `Lock` guards the single mutable field, `_backgroundedAt`, because the
  host can call `NotifyEnteredBackground()`/`NotifyResumed()` from platform lifecycle callbacks that are
  not guaranteed to run on one thread.
- **Walkthrough**
  - `NotifyEnteredBackground()`: stamps `_backgroundedAt` with
    `_timeProvider.GetUtcNow()` under the lock.
  - `NotifyResumed()`: computes `away` as now minus `_backgroundedAt`
    if a value was recorded, else `TimeSpan.Zero`; clears `_backgroundedAt` back to `null`; then raises `Resumed` outside the lock with a duration clamped to never go negative.
- **Why it's built this way**: computing the elapsed time inside `NotifyResumed()` (rather than making
  the host pass a duration) keeps the host's job to two parameterless calls; clamping a negative `away`
  to zero guards against a wall clock that moved backwards while the app was away.
- **Where it's used**: registered as the [`IAppLifecycleNotifier`](#iapplifecyclenotifier) singleton in
  `AddDeviceCapabilityDefaults()`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`);
  exercised with a fake `TimeProvider` in
  [`BiometricGateTests`](group-29-testing-infrastructure.md#per-project-test-rollup)
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Components/Capabilities/BiometricGateTests.cs`).

### BrowserConnectivityStatusService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStatus` · `MMCA.Common.UI/Services/Capabilities/DeviceStatus/BrowserConnectivityStatusService.cs` · Level 2 · class (sealed, `IAsyncDisposable`)

- **What it is**: the web adapter for [`IConnectivityStatusService`](#iconnectivitystatusservice), reporting `navigator.onLine` and raising the contract's change event from the window `online`/`offline` listeners. It is more involved than most browser adapters in this group because the browser pushes events back into .NET rather than being polled.
- **Depends on**: [`IConnectivityStatusService`](#iconnectivitystatusservice), [`CapabilitiesJsModule`](#capabilitiesjsmodule), and `DotNetObjectReference<T>` plus `[JSInvokable]` (`Microsoft.JSInterop`); the `watchOnline`/`unwatchOnline` exports (`MMCA.Common.UI/wwwroot/capabilities-interop.js`).
- **Concept introduced, JS-to-.NET callbacks and their lifetime**. Most browser adapters in this group call one way, from .NET into the browser ([`BrowserPasskeyCapability`](#browserpasskeycapability)'s autofill is the other exception). Here the browser must notify .NET when the network state flips, which means handing JS a `DotNetObjectReference` wrapping this instance, exposing a `[JSInvokable]` method for it to call, and disposing that reference when the scope ends or it leaks the object for the life of the circuit. It also introduces the group's **deferred initialization** shape: the adapter cannot subscribe during prerender, so it starts optimistic and subscribes later. `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation under a partial outage; the offline banner and request-skipping guards read from here. `[Rubric §19, State Management]` assesses ownership of client state; `IsOnline` has a private setter and one mutation path, `UpdateStatus`, and the interface exposes no way to set it, so a consumer holding the contract cannot desynchronize it.
- **Walkthrough**
  - Fields: the shared module, a nullable `_selfReference` (the `DotNetObjectReference` handed to JS), and a `_watching` flag.
  - `ConnectivityChanged` and `IsOnline { get; private set; } = true`: the contract members. The `true` initializer is the deliberate optimistic default the class doc calls out: before `InitializeAsync` runs there is no way to ask the browser, and assuming offline would flash a false banner on every first render.
  - `InitializeAsync(CancellationToken = default)`: returns immediately when already `_watching`, lazily creates `_selfReference` with `??=`, and invokes `watchOnline` passing that reference. The return value is the tri-state: `null` means JS was unavailable (prerender), so the method returns **without** setting `_watching`, leaving the subscription to be retried on a later call. Otherwise it latches `_watching = true` and applies the reported state.
  - `OnBrowserConnectivityChanged(bool isOnline)`: the `[JSInvokable]` callback target, documented as not for app code. On the JS side both the `online` and `offline` window listeners call the same `notify` closure, which reads `navigator.onLine` fresh and swallows a rejected invoke when the component is gone (`MMCA.Common.UI/wwwroot/capabilities-interop.js`).
  - `DisposeAsync()`: calls `unwatchOnline` only when it actually subscribed, with `CancellationToken.None` (teardown must not be cancelled), then disposes and nulls `_selfReference`.
  - `UpdateStatus(bool isOnline)`: the single mutation path. It returns early when the value is unchanged, so the event fires only on a real transition, then sets `IsOnline` and raises `ConnectivityChanged`.
- **Why it's built this way**: the class doc instructs callers to invoke `InitializeAsync` from `OnAfterRenderAsync`, which is the first lifecycle point where JS is guaranteed available; the `null`-means-retry path is what makes a call from a too-early lifecycle method harmless rather than permanently broken. `watchOnline` itself calls `unwatchOnline` first (`MMCA.Common.UI/wwwroot/capabilities-interop.js`), so a double subscribe cannot stack listeners. The change-only event contract keeps the offline banner from re-rendering on every duplicate browser event.
- **Where it's used**: registered scoped as `IConnectivityStatusService` by `AddBrowserDeviceCapabilities()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); both the Blazor Server and the WebAssembly heads call that. Siblings are [`MauiConnectivityStatusService`](#mauiconnectivitystatusservice) and the default [`AlwaysOnlineConnectivityStatusService`](#alwaysonlineconnectivitystatusservice). Covered by `BrowserConnectivityStatusServiceTests` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/DeviceStatus/BrowserConnectivityStatusServiceTests.cs`).
- **Caveats / not-in-source**: `navigator.onLine` reports link-layer connectivity, not gateway reachability, so a captive-portal network reads as online here. Note also that the JS `catch` arm returns `true` (`MMCA.Common.UI/wwwroot/capabilities-interop.js`), so a browser that refuses `addEventListener` still latches `_watching` and reports online without ever pushing a change.

### DevicePreferenceKeys
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStorage` · `MMCA.Common.UI/Services/Capabilities/DeviceStorage/DevicePreferenceKeys.cs` · Level 0 · class (static)

- **What it is**: a static constants holder for the string keys used with
  [`IDevicePreferences`](#idevicepreferences), so the framework's device-settings surfaces and the
  gates that read them agree on one spelling.
- **Depends on**: nothing first-party at the type level; the doc comment names
  [`IDevicePreferences`](#idevicepreferences) as the store these keys are used against.
- **Concept introduced, per-device (non-roaming) preference keys.** `[Rubric §19, State Management]`
  assesses whether client state has a clear owner and scope; these keys are explicitly *device* state
  (they "describe THIS device and never roam"), distinct from the
  server-side per-user preferences that follow a signed-in account across devices. Centralizing the key
  strings is the small `[Rubric §15, Best Practices & Code Quality]` discipline that keeps a writer and a reader from
  drifting apart on a literal.
- **Walkthrough**: one member: `AppLockEnabled = "applock.enabled"`, whether the biometric app-lock guards stored-token auto-login. The
  doc comment ties it to the biometric app-lock feature ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
  Keys that belong to one feature stay with that feature: ADC's reminder keys, for example, are constants on
  [`SessionReminderCoordinator`](group-22-engagement-module.md#sessionremindercoordinator).
- **Why it's built this way**: a `public const string` is compile-time inlined and usable in
  attribute and switch positions; a single owner for the key means the gate that reads it
  ([`BiometricGate`](group-15-common-ui-framework.md#biometricgate)) and the settings card that writes it
  (`AppLockSettingCard`) cannot disagree.
- **Where it's used**: read by [`BiometricGate`](group-15-common-ui-framework.md#biometricgate) and by the MAUI
  package's [`AppSnapshotProtection`](#appsnapshotprotection), read and written by the shared
  `AppLockSettingCard` component, which the `DeviceSettings` pages of the ADC and Store MAUI heads
  render, and compared in [`MauiDevicePreferences`](#mauidevicepreferences), which switches snapshot
  protection as soon as the value under this key changes.

### IDevicePreferences
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStorage` · `MMCA.Common.UI/Services/Capabilities/DeviceStorage/IDevicePreferences.cs` · Level 0 · interface

- **What it is**: a small typed key/value store for per-device settings (the doc comment names reminder
  lead time, a haptics toggle and app-lock), distinct from the server-side per-user preferences that
  roam with an account.
- **Depends on**: BCL only. The one framework-owned key is in
  [`DevicePreferenceKeys`](#devicepreferencekeys); features define their own keys.
- **Concept introduced, device-scoped client state.** `[Rubric §19, State Management]` assesses whether
  state has a clear owner and lifetime. Device preferences "describe THIS device and never roam", the counterpart to the server-side
  [`IUserPreferenceWriter`](group-15-common-ui-framework.md#iuserpreferencewriter) (culture, theme). The
  doc comment sets two hard rules: never store secrets here, tokens belong in platform secure storage, and the supported value types are exactly `string`, `bool`, `int`,
  `long`, `double`, `DateTimeOffset`.
  `[Rubric §26, Front-End Security]`: the secrets prohibition keeps sensitive material off unencrypted
  preference storage.
- **Walkthrough**: the contract is three methods and no properties.
  - `GetAsync<T>(string key, T fallback, CancellationToken = default)`:
    reads a value, returning `fallback` when absent or unreadable.
  - `SetAsync<T>(string key, T value, CancellationToken = default)`:
    best-effort write, storage failures are swallowed.
  - `RemoveAsync(string key, CancellationToken = default)`: removes a
    value; unknown keys are ignored.
- **Why it's built this way**: the fallback-taking read and the best-effort write keep a missing or
  corrupt preference from reaching the caller as an error. A blank key is a caller bug and throws in
  all three implementations. The contract carries no persistence flag, so a caller cannot ask whether
  values survive a restart; that depends on which implementation the head registered (the in-memory
  default does not persist).
- **Where it's used**: implemented by [`MauiDevicePreferences`](#mauidevicepreferences),
  [`BrowserDevicePreferences`](#browserdevicepreferences), and the
  [`InMemoryDevicePreferences`](#inmemorydevicepreferences) fallback. This is the one capability
  contract whose default is registered `TryAddScoped` rather than `TryAddSingleton`
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`), because the in-memory fallback, on
  a Blazor Server head that registers nothing else, must hold per-circuit (per-user) state and never cross-user state. Consumers are the
  app-lock gate and its settings card, the MAUI package's
  [`AppSnapshotProtection`](#appsnapshotprotection),
  [`MauiPushRegistrationService`](#mauipushregistrationservice) and
  [`MauiDeviceMetadataReporter`](#mauidevicemetadatareporter), ADC's
  [`SessionReminderCoordinator`](group-22-engagement-module.md#sessionremindercoordinator), and
  Store's `GuestCartStore`, `GuestOrderTokenStore` and `SecureGuestOrderTokenStore` (the phone app's
  store, which reads the preferences only to move an old token into secure storage). Component tests fake it with
  [`FakeDevicePreferences`](group-29-testing-infrastructure.md#per-project-test-rollup).
- **Caveats / not-in-source**: the supported-type list is documentation only; no implementation
  enforces it, and `SessionReminderCoordinator` stores an array of session ids, which the
  JSON-encoding stores handle. The swallowed-failure rule is the contract's:
  [`MauiDevicePreferences`](#mauidevicepreferences) has no catch around the platform store, so a
  platform exception on a write would reach the caller there.

### ILocalCacheStore
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStorage` · `MMCA.Common.UI/Services/Capabilities/DeviceStorage/ILocalCacheStore.cs` · Level 0 · interface

- **What it is**: a small on-device JSON document cache for state that must outlive a page load, such as
  an offline schedule snapshot; explicitly not a query cache and not for secrets.
- **Depends on**: BCL only (generic serialization happens in the implementations).
- **Concept, last-known-good UI state for offline rendering.** `[Rubric §29, Resilience & Business
  Continuity]` and `[Rubric §19, State Management]`. MAUI persists to encrypted files in a folder kept
  out of device backups (on Windows, the app data folder), the browser heads (Blazor Server and
  WebAssembly) to `localStorage`, and the default [`NullLocalCacheStore`](#nulllocalcachestore) is
  unavailable. The doc comment draws the boundary sharply: this is last-known-good UI state for
  offline rendering, not a general query cache and not a secret store.
- **Walkthrough**
  - `IsAvailable`: whether cached values survive restarts on this host.
  - `SetAsync<T>(string key, T value, CancellationToken = default)`:
    serializes and stores a JSON-serializable document, best-effort.
  - `GetAsync<T>(string key, CancellationToken = default)`: reads and
    deserializes, or returns `default`.
  - `RemoveAsync(string key, CancellationToken = default)`: removes an entry;
    unknown keys are ignored.
  - `ClearAsync(CancellationToken = default)`: removes every entry the store
    holds. The doc comment marks it SECURITY because this is what sign-out calls: snapshots survive process restarts (the browser store keeps them in
    plaintext `localStorage`) and their keys identify a surface rather than a user, so leaving them in place
    hands the next account on the device the previous account's rows the first time the
    network is unavailable. The caller is
    [`LocalCacheIdentityTransitionParticipant`](group-15-common-ui-framework.md#localcacheidentitytransitionparticipant), which runs on
    every identity transition: sign-in, sign-out, and a session ended on the server.
- **Why it's built this way**: a generic serialize/deserialize contract keeps callers from touching
  platform storage APIs, and `IsAvailable` lets a component skip offline-snapshot writes entirely on a
  head where nothing would be kept. `ClearAsync` has no default body on purpose: every implementation
  must write one, because a store that forgot it would fail open and keep the previous account's
  snapshots.
- **Where it's used**: implemented by [`MauiLocalCacheStore`](#mauilocalcachestore),
  [`BrowserLocalCacheStore`](#browserlocalcachestore), and the unavailable
  [`NullLocalCacheStore`](#nulllocalcachestore) default. Three framework types build on it:
  [`OfflineFirstPageSnapshot<TItem>`](group-15-common-ui-framework.md#offlinefirstpagesnapshottitem) (used by ADC's
  [`PublicSessionScheduleService`](group-21-conference-ui.md#publicsessionscheduleservice)),
  [`OfflineWriteQueue`](group-15-common-ui-framework.md#offlinewritequeue), which keeps the user's pending
  writes here, and [`OAuthFlowStateStore`](group-15-common-ui-framework.md#oauthflowstatestore), which refuses
  every OAuth completion on a host where `IsAvailable` is false.

### ISensitiveFileSaver
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Files` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Files/ISensitiveFileSaver.cs` · Level 0 · interface

- **What it is**: the capability contract for handing the user a sensitive file the caller already holds in memory, such as the personal-data export, in whatever way the current head can receive one.
- **Depends on**: BCL only. The contract names [`SafeFileName`](#safefilename) as the rule its `fileName` goes through.
- **Concept introduced, one hand-off contract with three head-specific meanings.** The doc comment spells out each head. A browser head saves through `file-download.js` as a temporary object URL, and the reason this is a capability at all is stated there: an endpoint that needs the caller's bearer token cannot be a plain download link, so the caller fetches the bytes through its authenticated client and passes them in. A MAUI head cannot download through the WebView, so it stages the file in the head's own temp folder and opens the share sheet (a calendar file is first offered to a viewer app, see [`MauiSensitiveFileSaver`](#mauisensitivefilesaver)), purging that folder before each write, at app start and on every identity transition, and never deleting the staged copy after the share because Android's share request returns when the intent launches. The default presents nothing.
  - `[Rubric §30, Compliance/Privacy/Data Governance]` assesses how personal data is handled at rest and in transit. The contract exists for the data-subject export, and it keeps that payload out of a plain link and, on native heads, confined to one purged folder.
  - `[Rubric §26, Front-End Security]` assesses client-side handling of credentials. Fetching through the authenticated client and handing over bytes keeps the bearer token out of any URL.
- **Walkthrough**
  - `SaveAsync(string fileName, string contentType, byte[] content, string shareTitle, CancellationToken = default)`: `fileName` is reduced with `SafeFileName.Reduce`, and a value with nothing usable left throws `ArgumentException`, so a caller holding a server-suggested name reduces it first and supplies its own fallback. `contentType` is what the native share sheet uses to pick target apps; `shareTitle` is shown on the native share sheet and unused by browser heads.
  - Return value: `true` when a save or share surface was presented, `false` when none was (no share sheet accepted the file, the browser circuit is gone, or the head offers no way to save), so the caller can tell the user; a failed staging write or a failed browser save throws.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). The `bool` separates "this head has nothing to present" (an expected capability gap the UI reports) from a genuine failure (an exception), the same split the rest of this family draws.
- **Where it's used**: defaulted to [`NullSensitiveFileSaver`](#nullsensitivefilesaver) by `TryAddSingleton` in `AddDeviceCapabilityDefaults()`, overridden by [`BrowserSensitiveFileSaver`](#browsersensitivefilesaver) in `AddBrowserDeviceCapabilities()` (both in `MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`) and by [`MauiSensitiveFileSaver`](#mauisensitivefilesaver) on native heads. There `UseMauiDeviceCapabilities(string sensitiveFileStagingFolderName)` calls `AddMauiDeviceCapabilities`, which registers the saver, its staging folder, and the purges at app start and on identity transitions (`MMCA.Common.UI.Maui/DependencyInjection.cs`). The framework caller is [`ApiFileDownloadButton`](group-15-common-ui-framework.md#apifiledownloadbutton), which hands it the fetched bytes on a native head, or in a browser when `RequiresAuthentication` is set. [`DownloadMyDataButton`](group-15-common-ui-framework.md#downloadmydatabutton) wraps that button for the personal-data export.
- **Caveats / not-in-source**: a plain browser download (no `RequiresAuthentication`) stays a link to the endpoint and never reaches the saver. The payload is not always personal data: ADC's `AddToCalendarButton` sends calendar files through the same path on native heads.

### SafeFileName
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Files` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Files/SafeFileName.cs` · Level 0 · class (static)

- **What it is**: a one-method helper that reduces a caller- or server-supplied name to a bare file name before anything is written under it, so the value cannot steer a write out of the folder it is meant for.
- **Depends on**: BCL `Path.GetFileName` and `StringComparison.Ordinal`.
- **Concept introduced, a file name is untrusted input.** The remarks give the mechanism: `Path.Combine` discards the root outright when its second argument is rooted, and `..` segments walk out of it, so a name built from entity data or taken from a response header would otherwise decide where a staging delete and write land on a native head's filesystem. `Path.GetFileName` strips separators and directory segments; the two relative-directory names it leaves intact are rejected explicitly.
  - `[Rubric §11, Security]` assesses input validation at trust boundaries. This is path-traversal defense applied at the point a name turns into a path, rather than trusted because it came from the framework's own server.
- **Walkthrough**: `Reduce(string? fileName)` trims and takes `Path.GetFileName`, then returns `null` when the result is empty, `.` or `..` (ordinal comparison), else the bare name. A value that ends in a separator reduces to empty and so also yields `null`.
- **Why it's built this way**: returning `null` instead of throwing lets each caller pick its own policy. [`BrowserSensitiveFileSaver`](#browsersensitivefilesaver) and [`NullSensitiveFileSaver`](#nullsensitivefilesaver) throw `ArgumentException`. [`ApiFileDownloadButton`](group-15-common-ui-framework.md#apifiledownloadbutton) reduces its `FileName` before the fetch and warns instead of downloading when nothing usable is left; with `UseServerFileName` it also reduces the name the response suggests and keeps its own name when that yields `null`. [`SensitiveFileStagingFolder`](#sensitivefilestagingfolder) requires its folder name to come back unchanged, and reduces each file name before it writes.
- **Where it's used**: the callers above; pinned by [`SafeFileNameTests`](group-29-testing-infrastructure.md#per-project-test-rollup).

### InMemoryDevicePreferences
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStorage` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStorage/InMemoryDevicePreferences.cs` · Level 1 · class (sealed)

- **What it is**: the default [`IDevicePreferences`](#idevicepreferences), a working key/value store that keeps its values in a dictionary and loses them when the scope ends, so values do not survive a restart.
- **Depends on**: [`IDevicePreferences`](#idevicepreferences). Externals: BCL `ConcurrentDictionary<TKey, TValue>`, `StringComparer.Ordinal`, `ArgumentException.ThrowIfNullOrWhiteSpace`.
- **Concept introduced, the fallback that carries state, and the one scoped default.** The inert defaults are stateless and registered as singletons. Two other defaults hold state, [`DeepLinkDispatcher`](#deeplinkdispatcher) and [`AppLifecycleNotifier`](#applifecyclenotifier), and are singletons on purpose, because native code signals them from outside any scope. This one holds a user's values in a dictionary, and that decides its lifetime: `AddDeviceCapabilityDefaults()` registers it with `TryAddScoped`, with the reason spelled out at the call site, so on a Blazor Server head that registers nothing else the fallback holds per-circuit (per-user) state and never cross-user state (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). A singleton here would be a real defect: one user's reminder lead time would become everyone's. The second idea worth taking away is the difference between a *capability* failure and a *programming* error. This family never throws when the device cannot do something, but a blank preference key is a caller bug, so all three methods guard it with `ArgumentException.ThrowIfNullOrWhiteSpace` and do throw.
  - `[Rubric §19, State Management]` assesses where client state lives and how long it survives. This class states its volatility in its doc comment but exposes no flag for it: the contract has no persistence property, so a feature cannot ask at runtime whether a setting will survive a restart.
  - `[Rubric §11, Security]` assesses handling of sensitive data. Scoping to the circuit is the isolation boundary, and the contract reinforces the rule that secrets never belong here: tokens go to platform secure storage.
  - `[Rubric §14, Testability]` assesses how easily behavior can be exercised without infrastructure. Because it is a real, dependency-free implementation rather than a no-op, downstream tests use it directly as a preferences double.
- **Walkthrough**
  - `_values`: a `ConcurrentDictionary<string, object?>` built with `StringComparer.Ordinal`. Ordinal comparison means preference keys are exact byte-for-byte matches, never culture-folded.
  - `GetAsync<T>(string key, T fallback, CancellationToken)`: guards the key, then returns the stored value only when the entry exists *and* the boxed value pattern-matches `T` (`stored is T typed`); anything else yields `fallback`. That type test is what implements the contract's "returns fallback when absent or unreadable" rule.
  - `SetAsync<T>(string key, T value, CancellationToken)`: guards the key, assigns through the indexer (an upsert), and returns `Task.CompletedTask`.
  - `RemoveAsync(string key, CancellationToken)`: guards the key and calls `TryRemove` with a discard, so an unknown key is silently ignored as the contract requires.
  - Every method is synchronous under an async signature: the interface is `Task`-shaped because the persistent implementations do real I/O, and this one satisfies it with already-completed tasks rather than an offloaded call.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Device preferences describe *this device* and deliberately never roam, which is why they are separate from the server-side per-user preferences. A head that registers neither the browser nor the MAUI set has no known per-device store, so the truthful default is a volatile one that still honors the whole contract.
- **Where it's used**: `TryAddScoped` in `AddDeviceCapabilityDefaults()`; overridden by [`BrowserDevicePreferences`](#browserdevicepreferences) (`localStorage`) in `AddBrowserDeviceCapabilities()` and by [`MauiDevicePreferences`](#mauidevicepreferences) on native heads. Blazor Server hosts built on [`BlazorWebHostExtensions`](group-15-common-ui-framework.md#blazorwebhostextensions) get the browser override too, so in the shipped apps this class works mainly as a test double: ADC's Engagement UI tests give it to [`SessionReminderCoordinator`](group-22-engagement-module.md#sessionremindercoordinator), directly and inside the [`SessionBookmarkUIService`](group-22-engagement-module.md#sessionbookmarkuiservice) tests, Store's Sales UI tests back the guest cart and guest order stores with it, and Common's [`MauiPushRegistrationServiceTests`](group-29-testing-infrastructure.md#per-project-test-rollup) uses it the same way. [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) covers the fallback, set and remove round trip.
- **Caveats / not-in-source**: values are stored boxed as `object?`, so a `GetAsync<int>` against a key written as `string` returns the fallback rather than reporting a type mismatch. The interface enumerates the supported value types; nothing in this class enforces that list.

### NullLocalCacheStore
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStorage` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DeviceStorage/NullLocalCacheStore.cs` · Level 1 · class (sealed)

- **What it is**: the default [`ILocalCacheStore`](#ilocalcachestore): nothing is cached and reads return `default`.
- **Depends on**: [`ILocalCacheStore`](#ilocalcachestore); BCL `Task`.
- **Concept**: the *write-succeeds, read-misses* fallback. `SetAsync` completes normally while `GetAsync` still answers `null`, which is deliberately not a contradiction: a cache write is advisory, and every caller must already handle a miss because a real cache can evict at any moment. Treating a completed write as a promise of a later hit would be a bug against any cache implementation, not just this one.
  - `[Rubric §29, Resilience & Business Continuity]` assesses degradation when a dependency is absent. Offline-first features stay compilable and runnable on a host with no local storage; they just never serve a cached document.
  - `[Rubric §12, Performance & Scalability]` assesses avoidable work. `IsAvailable` lets a feature skip building and serializing a cache payload it knows will be discarded.
- **Walkthrough**
  - `IsAvailable`: constant `false`.
  - `SetAsync<T>(string key, T value, CancellationToken)`: returns `Task.CompletedTask`, discarding the value.
  - `GetAsync<T>(string key, CancellationToken)`: returns `Task.FromResult<T?>(default)`, so reference types read back as `null` and value types as zero.
  - `RemoveAsync(string key, CancellationToken)`: `Task.CompletedTask`.
  - `ClearAsync(CancellationToken)`: `Task.CompletedTask`. The interface gives this member no default body, so even the empty store has to write one.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Local caching is a per-head capability (browser `localStorage`, encrypted files on native heads), and a head that registers neither set has no store the framework can name, so the default is the empty cache.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()`; overridden by [`BrowserLocalCacheStore`](#browserlocalcachestore) and [`MauiLocalCacheStore`](#mauilocalcachestore). [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) writes then reads back `null` to pin the behavior.

### BrowserSensitiveFileSaver
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Files` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Files/BrowserSensitiveFileSaver.cs` · Level 1 · class (sealed)

- **What it is**: the browser [`ISensitiveFileSaver`](#isensitivefilesaver): it hands the bytes to MMCA.Common.UI's `file-download.js` as a stream, which saves them through a temporary object URL under the given name; nothing is staged on a server or device filesystem.
- **Depends on**: [`ISensitiveFileSaver`](#isensitivefilesaver), [`SafeFileName`](#safefilename). Externals: `Microsoft.JSInterop` (`IJSRuntime`, `IJSObjectReference`, `DotNetStreamReference`, `JSDisconnectedException`) and the `saveFile` export (`MMCA.Common/Source/Presentation/MMCA.Common.UI/wwwroot/file-download.js`), which wraps the bytes in a `Blob` object URL, clicks a temporary anchor, and revokes the URL on the next tick.
- **Concept**: the per-head hand-off [`ISensitiveFileSaver`](#isensitivefilesaver) introduces, in its browser form.
- **Walkthrough**
  - `SaveFileModulePath = "./_content/MMCA.Common.UI/file-download.js"`; the constructor takes the circuit's or WebAssembly app's `IJSRuntime`.
  - `SaveAsync(...)`: null-guards `content`, reduces the name through `SafeFileName.Reduce` and throws `ArgumentException` when nothing usable is left, wraps the bytes in a `DotNetStreamReference` over a `MemoryStream` that the reference owns and disposes, imports the module and disposes the module reference when done, invokes `saveFile(safeName, contentType, stream)` and returns `true`. `shareTitle` is not used.
  - `JSDisconnectedException` maps to `false`: with the circuit gone there is no browser left to save into, so nothing was presented.
- **Why it's built this way**: streaming the bytes rather than passing a URL keeps an authenticated download off a plain link, and mapping only the disconnect to `false` keeps a genuine JS failure visible as an exception, as the contract requires.
- **Where it's used**: registered scoped as `ISensitiveFileSaver` by `AddBrowserDeviceCapabilities()`; covered by [`BrowserSensitiveFileSaverTests`](group-29-testing-infrastructure.md#per-project-test-rollup). Native sibling: [`MauiSensitiveFileSaver`](#mauisensitivefilesaver).

### NullSensitiveFileSaver
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Files` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Files/NullSensitiveFileSaver.cs` · Level 1 · class (sealed)

- **What it is**: the default [`ISensitiveFileSaver`](#isensitivefilesaver): no way to save, so every call reports `false` and writes nothing, while still applying the contract's file-name check; browser and MAUI heads override it.
- **Depends on**: [`ISensitiveFileSaver`](#isensitivefilesaver), [`SafeFileName`](#safefilename); BCL `Task`, `ArgumentNullException`, `ArgumentException`.
- **Concept**: the report-don't-throw default introduced by [`NullLocalCacheStore`](#nulllocalcachestore); here the `false` is the contract's "no save surface was presented" answer, which lets the caller tell the user. The line it draws is the capability-versus-programming-error split: a missing save surface is reported, but a caller bug (null content, a name with nothing usable left) throws here exactly as it does on the browser and MAUI heads.
- **Walkthrough**: `SaveAsync(...)` null-guards `content`, reduces `fileName` through `SafeFileName.Reduce` and throws `ArgumentException` when nothing usable is left, discarding the reduced name, then returns `Task.FromResult(false)`. `contentType` and `shareTitle` are not used.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). A head with no save or share primitive still resolves the contract, so shared components compile and run on every head; applying the same name check keeps a caller bug from hiding behind a plain "nothing presented" on a head or test that runs on the default.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()`; [`BrowserSensitiveFileSaverTests`](group-29-testing-infrastructure.md#per-project-test-rollup) pins the `false` result, the throw for `""`, `..` and `exports/`, and the default-then-browser-override registration.

### BrowserDevicePreferences
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStorage` · `MMCA.Common.UI/Services/Capabilities/DeviceStorage/BrowserDevicePreferences.cs` · Level 2 · class (sealed)

- **What it is**: the web adapter for [`IDevicePreferences`](#idevicepreferences), a typed key/value store for per-device settings backed by `localStorage` with JSON-encoded values under the `mmca.devicePrefs.` prefix.
- **Depends on**: [`IDevicePreferences`](#idevicepreferences) and [`CapabilitiesJsModule`](#capabilitiesjsmodule); BCL `System.Text.Json`; the `storageGet`/`storageSet`/`storageRemove` exports (`MMCA.Common.UI/wwwroot/capabilities-interop.js`).
- **Concept introduced, cross-head storage parity by convention.** This adapter and [`MauiDevicePreferences`](#mauidevicepreferences) independently agree on the same key prefix and the same encoding (one JSON document per value), so a setting written by a component behaves identically on either head with no per-type platform code. `[Rubric §19, State Management]` assesses whether state has a clear owner and lifetime; these values describe one device or browser profile and never roam to the server. `[Rubric §26, Front-End Security]` applies by exclusion: `localStorage` is readable by any script on the origin, which is why tokens live in [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice) instead.
- **Walkthrough**
  - `KeyPrefix = "mmca.devicePrefs."` and the injected module.
  - Values persist across sessions on the same browser profile; the class exposes no flag saying so, since the contract has none.
  - `GetAsync<T>(string key, T fallback, CancellationToken = default)`: guards the key, reads the prefixed raw string, returns `fallback` when it is `null` (which covers both "absent" and "JS unavailable"), then `JsonSerializer.Deserialize<T>` inside a `try`, returning `fallback` on a null result or a `JsonException`.
  - `SetAsync<T>(string key, T value, CancellationToken = default)`: guards the key, serializes to JSON, and invokes `storageSet` with the prefixed key; the `bool?` result is discarded.
  - `RemoveAsync(string key, CancellationToken = default)`: guards and invokes `storageRemove`.
- **Why it's built this way**: an empty key is a programming error, not an environment condition, so `ArgumentException.ThrowIfNullOrWhiteSpace(key)` does throw; a cancellation of the caller's own token propagates as well. Everything environmental (Safari Private Browsing, an iframe with storage disabled, a prerender pass, a corrupt value) degrades to the caller's `fallback`, so a read does not break a render path. Discarding the write result is consistent: there is no useful UI response to "the browser refused to persist your preference".
- **Where it's used**: registered scoped as `IDevicePreferences` by `AddBrowserDeviceCapabilities()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`), which both the Blazor Server and the WebAssembly hosts call; siblings are [`MauiDevicePreferences`](#mauidevicepreferences) and the in-memory default [`InMemoryDevicePreferences`](#inmemorydevicepreferences). The app-lock key comes from [`DevicePreferenceKeys`](#devicepreferencekeys), the others from the features that use the store.

### BrowserLocalCacheStore
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.DeviceStorage` · `MMCA.Common.UI/Services/Capabilities/DeviceStorage/BrowserLocalCacheStore.cs` · Level 2 · class (sealed)

- **What it is**: the web adapter for [`ILocalCacheStore`](#ilocalcachestore), holding JSON documents in `localStorage` under the `mmca.localCache.` prefix, so a page can still render its last-known-good rows when the device is offline.
- **Depends on**: [`ILocalCacheStore`](#ilocalcachestore) and [`CapabilitiesJsModule`](#capabilitiesjsmodule); BCL `System.Text.Json`; the three `storage*` exports [`BrowserDevicePreferences`](#browserdevicepreferences) uses, plus `storageClearPrefix`.
- **Concept introduced**: nothing new mechanically (it is the storage shape [`BrowserDevicePreferences`](#browserdevicepreferences) introduces), but the **separation of the two stores under different prefixes** is the point: preferences describe the device and stay across accounts, while everything under the cache prefix is wiped as one group on an identity transition. The class doc records the practical ceiling: browsers cap `localStorage` around 5 MB, so callers keep documents lean. `[Rubric §29, Resilience & Business Continuity]` assesses whether the client degrades usefully when a dependency is down; this store is what an offline view renders from. A live list fetch never reads it: [`OfflineFirstPageSnapshot<TItem>`](group-15-common-ui-framework.md#offlinefirstpagesnapshottitem) consults the snapshot only for page 1 while the device reports itself offline.
- **Walkthrough**
  - `KeyPrefix = "mmca.localCache."`; `IsAvailable => true`, since a browser head always has `localStorage` to attempt (a refusal degrades per call rather than being predicted here).
  - `SetAsync<T>(...)`: guards the key, `JsonSerializer.Serialize`, invokes `storageSet`, discards the result. A failed write is silent here, so a caller that depends on it has to read the value back ([`OAuthFlowStateStore`](group-15-common-ui-framework.md#oauthflowstatestore) raises an error when the store did not keep its attempt).
  - `GetAsync<T>(...)`: guards the key, reads the raw string, returns `default` when it is `null`, and deserializes inside a `try` that maps `JsonException` to `default`. The `JsonException` arm is what makes a schema change survivable: a document written by an older version of the app that no longer deserializes is treated as a cache miss, not an error.
  - `RemoveAsync(...)`: guards and invokes `storageRemove`.
  - `ClearAsync(CancellationToken = default)`: invokes `storageClearPrefix` with `KeyPrefix`, removing every `mmca.localCache.*` entry in one call rather than the caller tracking and removing keys one at a time.
- **Why it's built this way**: `default` on every failure means a cache miss and a corrupt entry are the same event to the caller. Storing pre-serialized strings from C# (the JS helpers deliberately treat values as opaque raw strings, `MMCA.Common.UI/wwwroot/capabilities-interop.js`) keeps all typing on the .NET side, so the same `T` round-trips identically on every head. `ClearAsync` is the store's half of identity-transition cleanup: a prefix-scoped wipe leaves `mmca.devicePrefs.*` untouched so device preferences survive across accounts on a shared device while cached snapshots do not.
- **Where it's used**: registered scoped as `ILocalCacheStore` by `AddBrowserDeviceCapabilities()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); siblings are [`MauiLocalCacheStore`](#mauilocalcachestore) (file-per-key on disk) and the unavailable [`NullLocalCacheStore`](#nulllocalcachestore).
- **Caveats / not-in-source**: nothing here evicts or expires entries (the offline write queue and the OAuth attempts expire their own), values are plaintext, and `IsAvailable` is a constant rather than a probe, so a quota-exhausted profile still reports available and simply fails each write.

### GeoPoint
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common.UI/Services/Capabilities/Geo/GeoPoint.cs` · Level 0 · record (sealed)

- **What it is**: a transport-agnostic latitude/longitude pair returned by
  [`IGeolocationService`](#igeolocationservice) and [`IGeocodingService`](#igeocodingservice), with a
  helper to measure great-circle distance to another point.
- **Depends on**: BCL only (`System.Math`, `System.ArgumentNullException`).
- **Concept introduced, a platform-free geo primitive.** `[Rubric §18, UI Architecture]` assesses
  whether shared UI code stays decoupled from platform types; `GeoPoint` exists so shared components
  "never touch platform location types": the MAUI `Location` result is mapped into this record at the
  adapter boundary (no browser adapter produces one). Being a `record` gives it value equality
  and immutability for free (the Value Object idea, see
  [primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to)), though it lives in the UI
  layer rather than the domain.
- **Walkthrough**
  - Positional parameters `Latitude`/`Longitude` in decimal degrees.
  - `EarthRadiusKm = 6371.0`: the mean Earth radius constant the distance formula
    uses.
  - `DistanceKmTo(GeoPoint other)`: null-guards `other` with
    `ArgumentNullException.ThrowIfNull`, then computes the haversine great-circle
    distance in kilometers. The doc comment scopes it honestly: good enough for
    "how far is the venue" hints, not for navigation.
  - `ToRadians(double degrees)`: a private static degree-to-radian conversion, an
    expression-bodied member.
- **Why it's built this way**: keeping the math on the value type (rather than in a service) means any
  caller holding two points can compute a distance without a service dependency; the sealed record
  keeps it cheap and comparable.
- **Where it's used**: produced by [`MauiGeolocationService`](#mauigeolocationservice) and
  [`MauiGeocodingService`](#mauigeocodingservice); the null defaults of both contracts return `null`
  instead. ADC's [`PublicEventDetail`](group-21-conference-ui.md#publiceventdetail) is the one consumer: it measures from
  the device to the geocoded venue address and shows the result in miles. The distance math is pinned by
  `GeoPoint_ComputesGreatCircleDistance` in
  [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup).

### IMapNavigationService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common.UI/Services/Capabilities/Geo/IMapNavigationService.cs` · Level 0 · interface

- **What it is**: opens the platform maps experience for a street address (native maps app on MAUI, a
  maps website in a new tab in browsers).
- **Depends on**: BCL only.
- **Concept, address-only navigation.** `[Rubric §18, UI Architecture]`. Deliberately address-based, not
  coordinate-based, because the domain model carries no geo-coordinates.
  That keeps the capability aligned with what the data actually holds.
- **Walkthrough**: `OpenAddressAsync(string address, string? label, CancellationToken = default)`: opens maps pointed at `address` and returns whether a maps UI was
  opened. The contract spells out what `label` means per platform:
  the pin name on Android and Apple Maps, searched together with the address on the web, and not
  applied by the Windows address search. A blank label, or one the address already contains, is
  ignored. The per-platform URI shapes that honor this live once in [`MapLaunchUris`](#maplaunchuris).
- **Why it's built this way**: returning a `bool` lets a "Directions" action tell the user when no maps
  UI opened; taking a string address (not a [`GeoPoint`](#geopoint)) matches the
  address-shaped domain data and avoids a geocoding round-trip.
- **Where it's used**: implemented by [`MauiMapNavigationService`](#mauimapnavigationservice),
  [`BrowserMapNavigationService`](#browsermapnavigationservice), and the default
  [`NullMapNavigationService`](#nullmapnavigationservice). Two ADC public pages call it with
  the venue address and a place label, and show a "directions failed" toast when it returns `false`:
  [`PublicEventDetail`](group-21-conference-ui.md#publiceventdetail) passes the event name, and
  [`PublicActivityList`](group-21-conference-ui.md#publicactivitylist) passes the venue name, falling back to the
  activity name.

### MapLaunchUris
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common.UI/Services/Capabilities/Geo/MapLaunchUris.cs` · Level 0 · class (internal static)

- **What it is**: the one place that builds the maps URI each head opens for
  [`IMapNavigationService`](#imapnavigationservice)`.OpenAddressAsync`, with the place label applied
  where the target supports one. Both the browser adapter and the MAUI head
  call it, so the per-platform URI shapes are unit-tested in one place.
- **Depends on**: BCL only (`Uri`, `Uri.EscapeDataString`, `string.Contains` with
  `StringComparison.OrdinalIgnoreCase`).
- **Concept, one pure builder behind several adapters.** The adapters around it
  ([`BrowserMapNavigationService`](#browsermapnavigationservice),
  [`MauiMapNavigationService`](#mauimapnavigationservice)) do platform work that is hard to unit-test
  (a JS window open, a MAUI `Launcher` call). Pulling the URI construction out into static pure
  functions leaves those adapters as thin dispatchers and puts the logic that can actually be wrong
  (escaping, label placement, the redundant-label rule) where a plain unit test reaches it. The class
  is `internal`; `MMCA.Common.UI.Maui` and `MMCA.Common.UI.Tests` see it through
  `InternalsVisibleTo` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/MMCA.Common.UI.csproj`).
  `[Rubric §18, UI Architecture]` assesses whether shared UI logic is factored away from host
  specifics; here every head's maps handoff is derived from one tested source rather than re-built
  per head. `[Rubric §22, Responsive/Cross-Browser]` assesses consistent behavior across device
  classes; the same address and label produce the right shape for the web, Android, Apple platforms
  and Windows.
- **Walkthrough**
  - Constants: the Google Maps search prefix, `https://maps.apple.com/`,
    the Android `geo:0,0?q=` intent prefix and the Windows `bingmaps:?q=` prefix, inside a scoped
    `#pragma warning disable S1075`. The remarks state why: these URIs ARE the vendor
    integration points, not environment-dependent paths.
  - `ForBrowser(address, label)`: the Maps URLs API has no label parameter, so a useful
    label is searched together with the address as `"label, address"`, which names the place on the
    result card; without one the query is the address alone. The whole query is escaped.
  - `ForAndroid(address, label)`: `geo:0,0?q=` plus the escaped `"address (label)"`, the
    form the platform maps app shows as the pin name.
  - `ForApple(address, label)`: with a useful label, `?address=` carries the address and
    `&q=` the label, which Apple Maps uses as the pin label when the location is given explicitly;
    without one the address is the `?q=` query. Used for iOS and Mac Catalyst.
  - `ForWindows(address)`: `bingmaps:?q=` plus the escaped address only. It takes no label,
    because a titled Bing pin needs coordinates the address-only contract does not carry.
  - `UsefulLabel(address, label)`: trims the label and returns `null` when it is blank or
    the address already contains it, case-insensitively, so a label is never repeated in the
    query.
- **Why it's built this way**: label support differs by vendor, and the contract on
  [`IMapNavigationService`](#imapnavigationservice) promises a specific per-platform outcome; one
  builder keeps that promise in one file instead of in each head
  ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: `ForBrowser` by [`BrowserMapNavigationService`](#browsermapnavigationservice); `ForAndroid`,
  `ForApple` and `ForWindows` by [`MauiMapNavigationService`](#mauimapnavigationservice), which picks
  one by `OperatingSystem` check and treats every non-Android, non-Apple platform as Windows.
  Pinned by [`MapLaunchUrisTests`](group-29-testing-infrastructure.md#per-project-test-rollup), including the null, blank, whitespace and
  already-contained label cases and the trim-and-escape case.

### IGeocodingService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common.UI/Services/Capabilities/Geo/IGeocodingService.cs` · Level 1 · interface

- **What it is**: resolves a street address to coordinates for proximity hints such as "~3 km from the venue". It is the address-to-coordinate half of the location story; [IGeolocationService](#igeolocationservice) is the device-position half.
- **Depends on**: [GeoPoint](#geopoint), its return shape; `System.Threading.CancellationToken` otherwise.
- **Concept introduced**: the **best-effort-by-contract** capability. Unsupported hosts and failed lookups both return `null` and callers simply omit the hint, so a location feature never becomes a hard dependency on a platform geocoder. The doc comment also records a real domain fact: the model deliberately carries addresses only and no coordinates, so this service is the only source of venue coordinates.
  - `[Rubric §29, Resilience & Business Continuity]` §29 assesses graceful degradation. The null-on-failure, hint-is-optional contract means a geocoder outage degrades to "no proximity hint", never to a broken page.
- **Walkthrough**: two members.
  - `IsSupported`: whether the platform can geocode at all; the null default, which web heads keep, reports `false`.
  - `GeocodeAsync(string, CancellationToken)`: returns the first coordinate match for the address, or `null`.
- **Why it's built this way**: geocoding is a native and optional concern, so it hides behind a platform-free interface with a null default and a native override selected per host ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: registered with the [NullGeocodingService](#nullgeocodingservice) default, overridden on native heads by [MauiGeocodingService](#mauigeocodingservice). There is no browser implementation. The consumer is ADC's [`PublicEventDetail`](group-21-conference-ui.md#publiceventdetail), which geocodes the venue address for its distance hint.

### IGeolocationService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common.UI/Services/Capabilities/Geo/IGeolocationService.cs` · Level 1 · interface

- **What it is**: a soft, one-shot device location read for the same proximity hints, the device-position sibling of [IGeocodingService](#igeocodingservice).
- **Depends on**: [GeoPoint](#geopoint), its return shape; `System.Threading.CancellationToken`.
- **Concept introduced**: nothing new, it applies the same best-effort contract. Its distinct behavioral note is the **at-most-once permission prompt** the contract states: it returns the last-known position when that is fresh enough, otherwise a single current-position read, triggering the platform permission prompt at most once and returning `null` on denial, timeout, or any platform failure.
  - `[Rubric §26, Front-End Security]` §26 assesses handling of sensitive capabilities. Location is permission-gated and never blocks a feature, so the app cannot hard-depend on a sensitive grant. In the MAUI implementation a read asks for the permission at most once, only when no grant is held, and not again after a refusal while the app runs ([LocationReader](#locationreader)).
- **Walkthrough**: two members.
  - `IsSupported`: whether the platform can provide a location at all; the null default, which web heads keep, reports `false`.
  - `GetCurrentOrLastKnownAsync(CancellationToken)`: the fresh-last-known-or-single-read behavior described above.
- **Why it's built this way**: same per-host swappable design as its geocoding sibling, a platform-free contract with an inert default ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: registered with the [NullGeolocationService](#nullgeolocationservice) default, overridden by [MauiGeolocationService](#mauigeolocationservice), which treats a last-known position up to five minutes old as fresh. ADC's [`PublicEventDetail`](group-21-conference-ui.md#publiceventdetail) consumes it together with geocoding; the distance math lives on [GeoPoint](#geopoint).

### BrowserMapNavigationService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common.UI/Services/Capabilities/Geo/BrowserMapNavigationService.cs` · Level 1 · class (sealed)

- **What it is**: the web adapter for [`IMapNavigationService`](#imapnavigationservice). There is no maps app to launch in a browser, so it takes a Google Maps search URL for the address (with the label searched alongside it, since the web endpoint has no label parameter) and hands it to [`IExternalLinkService`](#iexternallinkservice) to open in a new tab.
- **Depends on**: [`IMapNavigationService`](#imapnavigationservice) (the contract it implements), [`IExternalLinkService`](#iexternallinkservice) (constructor-injected) and [`MapLaunchUris`](#maplaunchuris) (the URL builder). Unlike the other browser adapters it touches no JavaScript itself, neither through [`CapabilitiesJsModule`](#capabilitiesjsmodule) nor through a module of its own: it composes over a sibling capability.
- **Concept introduced, capability composition.** Most adapters in this group sit directly on one platform API; this one is built entirely out of another capability, which is why it lands at Level 1 while the siblings built on [`CapabilitiesJsModule`](#capabilitiesjsmodule) sit at Level 2. The payoff is that the "open something outside the app" policy (a new tab on the web, the system browser on native) is decided once in [`IExternalLinkService`](#iexternallinkservice) and every consumer inherits it. `[Rubric §2, Design Patterns]` assesses whether patterns are applied with intent rather than by habit; adapter-over-adapter here avoids a second copy of the window-open rules. `[Rubric §22, Responsive/Cross-Browser]` assesses whether the app spans device classes gracefully; the same `OpenAddressAsync` call site produces a native maps intent on a phone and a maps tab in a desktop browser.
- **Walkthrough**
  - The constructor is an expression body capturing the injected [`IExternalLinkService`](#iexternallinkservice) into `_externalLinkService`.
  - `OpenAddressAsync(string address, string? label, CancellationToken = default)`: guards with `ArgumentException.ThrowIfNullOrWhiteSpace(address)`, then returns the `Task<bool>` from `_externalLinkService.OpenAsync(MapLaunchUris.ForBrowser(address, label), cancellationToken)` directly, without `async`/`await`, so the caller sees whatever the link opener reported. The method is not `async`, so the guard throws synchronously rather than faulting a returned task. The URL itself (the escaped `"label, address"` search, or the address alone when the label is blank or already part of the address) comes from [`MapLaunchUris`](#maplaunchuris)`.ForBrowser`.
- **Why it's built this way**: the web has no address-to-map handoff of its own, so a search URL is the honest equivalent; escaping the query is what keeps a street name containing `&` or `#` from truncating it, and searching the label with the address is the closest the label-less Maps URLs API gets to naming the place. Building the URL in [`MapLaunchUris`](#maplaunchuris) keeps it unit-tested beside the native shapes, and delegating the open (rather than calling `window.open` directly) keeps the scheme allow-list and the `noopener,noreferrer` hardening in one place ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: registered scoped as `IMapNavigationService` by `AddBrowserDeviceCapabilities()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); its siblings are [`MauiMapNavigationService`](#mauimapnavigationservice) and [`NullMapNavigationService`](#nullmapnavigationservice). On web heads it serves ADC's public event detail and activity list "Directions" actions (see [`IMapNavigationService`](#imapnavigationservice)). Covered by [`BrowserMapNavigationServiceTests`](group-29-testing-infrastructure.md#per-project-test-rollup).
- **Caveats / not-in-source**: the returned `bool` is only as precise as the opener beneath it. [`BrowserExternalLinkService`](#browserexternallinkservice) yields `false` when JS interop is unavailable (prerender, a torn-down circuit). But the JS `openExternal` returns `true` unless `window.open` threw (`MMCA.Common.UI/wwwroot/capabilities-interop.js`): with `noopener` the spec makes `window.open` return `null` even on success, so a popup blocked by the browser still reports `true`. ADC's callers do branch on the `bool` (a "directions failed" toast on `false`), so on the web that toast appears only when interop is unavailable or `window.open` throws, never for a silently blocked popup.

### NullMapNavigationService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Geo/NullMapNavigationService.cs` · Level 1 · class (sealed)

- **What it is**: the default [`IMapNavigationService`](#imapnavigationservice): no maps integration, so opening an address reports failure.
- **Depends on**: [`IMapNavigationService`](#imapnavigationservice); BCL `Task`.
- **Concept**: an outcome-returning fallback in the same shape as [`NullClipboardService`](#nullclipboardservice), with no `IsSupported` probe. A component therefore cannot hide its "Directions" button up front; it learns from the `false` answer, and ADC's pages show a warning toast then.
- **Walkthrough**: one member. `OpenAddressAsync(string address, string? label, CancellationToken)` returns `Task.FromResult(false)`, ignoring both the address and the optional pin label.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Launching a map is a platform handoff (a native maps app, or a maps URL in a new tab), and a head that has neither should not fabricate one.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); overridden by [`BrowserMapNavigationService`](#browsermapnavigationservice) and [`MauiMapNavigationService`](#mauimapnavigationservice). Covered in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup).

### NullGeocodingService

> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common.UI/Services/Capabilities/Geo/NullGeocodingService.cs` · Level 2 · class (sealed)

- **What it is** - the inert default for [`IGeocodingService`](#igeocodingservice): a geocoder that geocodes nothing. It reports itself unsupported and hands back `null` for every address, which is exactly the "no coordinate hint available" state the contract is designed around.
- **Depends on** - implements [`IGeocodingService`](#igeocodingservice); returns [`GeoPoint`](#geopoint)`?`. No other first-party or external dependency beyond `System.Threading.Tasks` (`Task.FromResult`).
- **Concept introduced - the null-object capability fallback.** Most defaults in this group have this shape, so it is worth teaching once here. Every device capability in this group is an interface (geocoding, geolocation, notifications, media picking, push, and so on), and shared Blazor components resolve those interfaces directly by injection. No browser geocoder is wired, so *something* must be in the container or resolution throws. The framework registers a default for every contract, here a Null Object: a real, substitutable instance whose methods do nothing observable, rather than a `null` reference the caller has to check for. The two moving parts are the `IsSupported` flag (a component reads it and hides the affordance) and the operation itself (a component that ignores `IsSupported` and calls anyway still gets a safe answer, never an exception). `AddDeviceCapabilityDefaults` `TryAdd`-registers this class as a singleton, and a native head later overrides it with a plain `Add`, so last-registration-wins swaps the real implementation in without the shared component knowing (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). Some siblings, such as [`NullShareService`](#nullshareservice) and [`NullMapNavigationService`](#nullmapnavigationservice), have no `IsSupported` flag and answer `false` from the operation instead.
  - `[Rubric §2, Design Patterns]` assesses whether classic patterns are applied where they earn their keep; this is a textbook Null Object, a do-nothing implementation that removes null-checks and host-detection branches from every caller.
  - `[Rubric §1, SOLID]` assesses SOLID adherence; the substitutability here is Liskov and Dependency Inversion in practice, components depend on the abstraction and any implementation (null or native) satisfies it interchangeably.
  - `[Rubric §22, Responsive/Cross-Browser]` assesses graceful behavior across heads and browsers; the null default is what lets one shared component tree run unchanged on web, where the framework wires no geocoder.
- **Walkthrough** - `sealed class` implementing the interface. `IsSupported => false` tells callers to omit the proximity hint entirely. `GeocodeAsync` ignores its `address` and `cancellationToken` arguments and returns `Task.FromResult<GeoPoint?>(null)`, an already-completed task, so there is no async state machine and no thread hop.
- **Why it's built this way** - [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) (device capability abstraction). The domain model deliberately carries addresses and no coordinates, so geocoding is a pure presentation-time convenience and the interface's doc comment calls this contract "the only place they ever exist". Making the unsupported case a first-class `null` (rather than an exception or a feature flag the caller must invent) keeps proximity hints optional everywhere.
- **Where it's used** - registered by `AddDeviceCapabilityDefaults` and resolved by ADC's [`PublicEventDetail`](group-21-conference-ui.md#publiceventdetail), which injects both location contracts and bails out of the hint when either reports unsupported. The MAUI head replaces it with [`MauiGeocodingService`](#mauigeocodingservice) (`MMCA.Common.UI.Maui/DependencyInjection.cs`); there is no browser override, so web and Server heads keep this null default. Covered in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup).

### NullGeolocationService

> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Geo` · `MMCA.Common.UI/Services/Capabilities/Geo/NullGeolocationService.cs` · Level 2 · class (sealed)

- **What it is** - the inert default for [`IGeolocationService`](#igeolocationservice): no location source. It reports unsupported and returns `null` for the current position, so a caller simply omits any proximity hint.
- **Depends on** - implements [`IGeolocationService`](#igeolocationservice); returns [`GeoPoint`](#geopoint)`?`. Same null-object shape as [`NullGeocodingService`](#nullgeocodingservice); see there for the pattern.
- **Concept introduced** - none new. This is the sibling of [`NullGeocodingService`](#nullgeocodingservice) for the "where is *this device*" half of the location story (geocoding turns an address into a point, geolocation reads the device's own point). The same `[Rubric §1, SOLID]`, `[Rubric §2, Design Patterns]`, and `[Rubric §22, Responsive/Cross-Browser]` notes apply.
- **Walkthrough** - `sealed class`. `IsSupported => false`. `GetCurrentOrLastKnownAsync` returns `Task.FromResult<GeoPoint?>(null)`; because it never touches the platform it also never fires the OS permission prompt the real contract warns about, which is the desired behavior on a head that could not honor a grant anyway.
- **Why it's built this way** - [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Location is soft and best-effort by contract: permission denial, timeout, or any platform failure already yields `null`, so a head with no location provider is just the permanent version of that same "no fix" outcome, and no caller needs a second code path for it.
- **Where it's used** - registered by `AddDeviceCapabilityDefaults`; consumed alongside the geocoder by ADC's [`PublicEventDetail`](group-21-conference-ui.md#publiceventdetail). The MAUI head overrides it with [`MauiGeolocationService`](#mauigeolocationservice) (`MMCA.Common.UI.Maui/DependencyInjection.cs`); web and Server heads keep this default, since `AddBrowserDeviceCapabilities` registers no geolocation implementation (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). Covered in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup).

### ExternalLinkScheme
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common.UI/Services/Capabilities/Interop/ExternalLinkScheme.cs` · Level 0 · class (internal, static)

- **What it is**: the scheme allow-list for external links: `http`, `https`, `mailto`, `tel`, `sms` and `otpauth` (the two-factor "open in authenticator app" link). Anything else, such as `javascript:`, `data:`, `file:`, `intent:` or a third-party app scheme taken from stored data, is neither rendered as a link nor handed to the OS.
- **Depends on**: BCL only (`System.Uri`, `HashSet<string>`, `StringComparer.OrdinalIgnoreCase`). It is `internal`, reached from the MAUI package through `InternalsVisibleTo` (`MMCA.Common.UI/MMCA.Common.UI.csproj`).
- **Concept introduced, an allow-list in front of outbound links.** A link target that comes from stored data (a speaker's website, an imported URL) is untrusted input. Deny-listing `javascript:` is not enough, because the dangerous set is open-ended (app schemes, `intent:` on Android, `file:`), so the class names the six schemes that may leave the app and refuses everything else. It answers two different questions with two methods: "may this URI be launched" and "may this string be rendered as an anchor".
  - `[Rubric §26, Front-End Security]` assesses whether the client refuses to turn untrusted data into executable or privileged actions. Here one allow-list guards both the rendered `href` (script-scheme XSS) and the programmatic open (a stored `intent:` or app scheme that would otherwise reach the OS or `window.open`).
  - `[Rubric §25, Navigation & IA]` assesses whether navigation stays coherent across surfaces. A refused target still renders its content as plain text rather than disappearing, so the page reads the same on every head.
- **Walkthrough**
  - `AllowedSchemes`: a `HashSet<string>` built with the C# collection-expression `with(StringComparer.OrdinalIgnoreCase)` argument, so the match ignores case (`Uri` also reports its scheme in lowercase); the first three entries reuse the BCL `Uri.UriScheme*` constants.
  - `IsAllowed(Uri uri)`: `true` only when the URI is absolute and its scheme is in the set. A relative `Uri` is never allowed to launch.
  - `IsSafeHref(string? href)`: the rendering check. A null or empty value is safe. Otherwise it decides whether the string carries a scheme at all: a colon that appears before the first `/`, `?` or `#` (or with no such delimiter) means a scheme is present. No scheme means a relative reference (`/privacy`, `#section:2`, `/search?q=a:b`) and is safe; a scheme must parse as an absolute URI and pass `IsAllowed`. Because a scheme that does not parse is refused, whitespace or control characters inside a scheme (which browsers strip, so `java\tscript:` would otherwise execute) cannot smuggle one past the check.
- **Why it's built this way**: links routed through the framework pass three choke points, the `ExternalLink` component, [`BrowserExternalLinkService`](#browserexternallinkservice) and [`MauiExternalLinkService`](#mauiexternallinkservice) ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)), so those are where the allow-list sits. Keeping the list in one internal class means the rendered anchor and the programmatic open cannot disagree about which schemes are safe.
- **Where it's used**: the shared `ExternalLink` component renders its anchor (a `MudLink`, or a `MudButton` when `Variant` is set) only when `ExternalLinkScheme.IsSafeHref(Href)` holds and falls back to a plain `<span>` otherwise (`MMCA.Common.UI/Components/Capabilities/ExternalLink.razor`). [`BrowserExternalLinkService`](#browserexternallinkservice) and [`MauiExternalLinkService`](#mauiexternallinkservice) both return `false` without opening anything when `IsAllowed` fails. [`ExternalLinkSchemeTests`](group-29-testing-infrastructure.md#per-project-test-rollup) covers the allowed set, refused schemes (`javascript:`, `data:`, `file:`, `intent:`, `vbscript:`, an app scheme), obfuscated schemes with a leading space, a tab or a newline, and relative references.
- **Caveats / not-in-source**: the guard covers only links that go through the component or the service. A raw `MudLink` or anchor bound to stored data is not checked.

### IClipboardService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common.UI/Services/Capabilities/Interop/IClipboardService.cs` · Level 0 · interface

- **What it is**: writes text to the system clipboard, returning success so a caller can confirm with
  a snackbar.
- **Depends on**: BCL only.
- **Concept, best-effort capability with a success return.** `[Rubric §18, UI Architecture]`. A single
  method wraps MAUI `Clipboard.Default` and browser `navigator.clipboard`;
  returning `bool` (rather than `void`) lets the UI acknowledge only when the write actually landed,
  which matters because browser clipboard writes can be denied by permission.
- **Walkthrough**: `SetTextAsync(string text, CancellationToken = default)`:
  copies `text`, returns whether the write succeeded.
- **Why it's built this way**: the boolean result is the fallback signal for [`IShareService`](#ishareservice)
  callers: when a native share sheet is unavailable, they copy the link instead and confirm from this
  return.
- **Where it's used**: implemented by [`MauiClipboardService`](#mauiclipboardservice),
  [`BrowserClipboardService`](#browserclipboardservice) (registered per scope in
  `AddBrowserDeviceCapabilities`), and the default [`NullClipboardService`](#nullclipboardservice)
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). It is the copy-link fallback of
  [`IShareService`](#ishareservice) in the shared `SharePageButton`, and it has direct callers too:
  `InAppDiagnosticsLog`, [`RecoveryCodesPanel`](group-15-common-ui-framework.md#recoverycodespanel), and
  ADC's [`PublicEventDetail`](group-21-conference-ui.md#publiceventdetail) (Wi-Fi details) and
  [`PublicAiAssistant`](group-21-conference-ui.md#publicaiassistant) (server URL).

### IExternalLinkService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common.UI/Services/Capabilities/Interop/IExternalLinkService.cs` · Level 0 · interface

- **What it is**: opens URLs outside the current UI surface (a new browser tab, or the system browser
  from inside a BlazorWebView).
- **Depends on**: BCL only (`System.Uri`).
- **Concept, one way out of the WebView.** `[Rubric §18, UI Architecture]` and `[Rubric §25,
  Navigation & IA]`. Inside a BlazorWebView an external link belongs in the system browser, so shared components
  route external links through this service (via the `ExternalLink` component, which also prevents the
  anchor's own opening, so one tap opens the page once) rather than raw
  anchor targets. The `InterceptsLinks` flag lets the component pick the
  cheapest correct rendering per host.
- **Walkthrough**
  - `InterceptsLinks`: whether links must be intercepted and opened via
    `OpenAsync` (`true` in native WebView hosts); when `false`, components may render a plain anchor with
    `target="_blank"`.
  - `OpenAsync(Uri uri, CancellationToken = default)`: opens the URI in
    the system browser or a new tab, best-effort, and returns
    `Task<bool>`: `true` when the platform reported the URL was opened, `false` when nothing was
    opened (no handler, JS interop unavailable, or a host that does not open links). The browser and
    MAUI implementations also return `false` for a URI that [`ExternalLinkScheme`](#externallinkscheme)
    refuses. [`BrowserMapNavigationService`](#browsermapnavigationservice)
    passes the result straight through as its own outcome, while the
    `ExternalLink` component awaits it and ignores the value
    (`MMCA.Common.UI/Components/Capabilities/ExternalLink.razor`).
- **Why it's built this way**: exposing `InterceptsLinks` means the browser head keeps native anchor
  semantics (middle-click, open-in-new-tab) while only WebView heads pay the interop cost ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: implemented by [`MauiExternalLinkService`](#mauiexternallinkservice),
  [`BrowserExternalLinkService`](#browserexternallinkservice), and the default
  [`NullExternalLinkService`](#nullexternallinkservice). The `ExternalLink` component consumes it (its
  fake counterpart [`FakeExternalLinkService`](group-29-testing-infrastructure.md#per-project-test-rollup)
  backs the component tests), and [`BrowserMapNavigationService`](#browsermapnavigationservice) composes
  over it. Two callers read only `InterceptsLinks`, as a "native head" test:
  [`ApiFileDownloadButton`](group-15-common-ui-framework.md#apifiledownloadbutton), and ADC's
  [`UserDetail`](group-24-identity-module.md#userdetail), which offers "view as" only in a web host.

### IScreenshotService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common.UI/Services/Capabilities/Interop/IScreenshotService.cs` · Level 0 · interface

- **What it is**: captures the current app screen to a temporary image file, for pairing with a share
  action ("share my schedule as image").
- **Depends on**: BCL only; pairs with [`IShareService.ShareFileAsync`](#ishareservice), which the doc
  comment names directly.
- **Concept, permissionless temp-file capture.** `[Rubric §26, Front-End Security]` and `[Rubric §30,
  Compliance/Privacy/Data Governance]`. Captured files land in the platform cache directory, never the
  photo library, so no storage permissions are needed, a deliberate
  minimization that avoids prompting for (and holding) a broad permission for a one-off share.
- **Walkthrough**
  - `IsSupported`: whether screen capture is available (web and null
    fallbacks report `false`).
  - `CaptureToFileAsync(CancellationToken = default)`: captures the screen
    to a temp PNG and returns its path, or `null` on failure.
- **Why it's built this way**: writing to the cache directory (not the gallery) keeps the feature
  permission-free; a nullable path gives the share flow one value to test when capture is
  unsupported or fails.
- **Where it's used**: implemented by [`MauiScreenshotService`](#mauiscreenshotservice) and the
  unsupported [`NullScreenshotService`](#nullscreenshotservice), the TryAdd default. The consumer is
  ADC's [`PublicSessionListFilterBar`](group-21-conference-ui.md#publicsessionlistfilterbar): it shows
  its share-schedule button only when `IsSupported` is true, hands the path to
  [`IShareService.ShareFileAsync`](#ishareservice), and shows a warning toast when either step fails.

### IShareService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common.UI/Services/Capabilities/Interop/IShareService.cs` · Level 0 · interface

- **What it is**: opens the platform share affordance (a native share sheet on MAUI, `navigator.share` in browsers) for a link, a local file, or plain text.
- **Depends on**: nothing first-party in its signature; `System.Uri` and `System.Threading.CancellationToken` from the BCL. Its documented fallback partner is [IClipboardService](#iclipboardservice).
- **Concept introduced**: **share with a copy-link fallback**. All three methods return `bool` rather than `void`, and the contract says the boolean means "was a share UI presented". That is what makes a Share button safe to render everywhere: when a link share answers `false`, the caller copies the link through [IClipboardService](#iclipboardservice) and confirms with a toast instead. "Presented" is meant literally: a sheet the user opened and then dismissed still counts as `true` on every head, so a cancel does not trigger an unwanted copy-link right after it. It is also what makes the `bool` return on the clipboard contract useful, the two capabilities are designed as a pair.
  - `[Rubric §18, UI Architecture]` §18 assesses whether the shared component tree stays host-agnostic. One `IShareService` call site produces a native sheet, a browser share dialog, or a clipboard copy, with no host branching in markup.
  - `[Rubric §22, Responsive / Cross-Browser]` §22 assesses graceful behavior across the host matrix. `navigator.share` is absent in some browsers (desktop Firefox) and in insecure contexts, and the boolean return turns that absence into a designed path rather than a caught exception.
- **Walkthrough**: three members.
  - `ShareLinkAsync(string title, Uri uri, CancellationToken = default)`: shares a link with an accompanying title; returns whether a share UI was presented, with a dismissed sheet counting as presented. On the web the `shareLink` export honors this by returning `true` for an `AbortError` (the user closed the sheet) and `false` for `NotAllowedError` or any other failure, where nothing was shown (`MMCA.Common.UI/wwwroot/capabilities-interop.js`).
  - `ShareFileAsync(string title, string filePath, string contentType, CancellationToken = default)`: shares a local file (a screenshot, for example); browser implementations report `false` because they have no local file access.
  - `ShareTextAsync(string title, string text, CancellationToken = default)`: shares plain text, such as the in-app diagnostics log. It is a default interface member that returns `Task.FromResult(false)`, so an implementation that does not override it reports "unavailable" and the caller falls back to [IClipboardService](#iclipboardservice). Only [MauiShareService](#mauishareservice) overrides it, opening the native share sheet; the shared `InAppDiagnosticsLog` component tries it first and copies the log when it returns `false` (`MMCA.Common.UI/Components/Diagnostics/InAppDiagnosticsLog.razor`).
- **Why it's built this way**: sharing is the capability with the widest spread between heads (full sheet, partial web support, none at all), so the contract encodes the failure as a return value instead of an exception and lets one shared component degrade deterministically ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: registered with the [NullShareService](#nullshareservice) default in `AddDeviceCapabilityDefaults`, overridden by [BrowserShareService](#browsershareservice) on web heads (both in `MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`) and by [MauiShareService](#mauishareservice) on native ones. `ShareLinkAsync` is called by the shared `SharePageButton`, which ADC's public event, session and speaker pages and Store's product page render. `ShareFileAsync` is called by [MauiSensitiveFileSaver](#mauisensitivefilesaver) and, with [IScreenshotService](#iscreenshotservice) output, by ADC's [PublicSessionListFilterBar](group-21-conference-ui.md#publicsessionlistfilterbar).

### NullClipboardService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Interop/NullClipboardService.cs` · Level 1 · class (sealed)

- **What it is**: the default [`IClipboardService`](#iclipboardservice): the clipboard is unavailable, and the call reports failure rather than pretending success.
- **Depends on**: [`IClipboardService`](#iclipboardservice); BCL `Task`.
- **Concept**: the boolean *outcome* return, as opposed to the boolean `IsSupported` *probe* that contracts such as [`IScreenshotService`](#iscreenshotservice) carry. This contract has no probe: a copy either worked or it did not, and the caller reacts to the answer it gets. Returning `false` is what lets a component show a "copy failed" toast instead of a misleading "copied" one.
  - `[Rubric §24, Forms / Validation / UX Safety]` assesses whether the UI tells the truth about what happened. Reporting the failure keeps the user informed rather than silently discarding their action.
- **Walkthrough**: one member. `SetTextAsync(string text, CancellationToken)` returns `Task.FromResult(false)`.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Clipboard write is permission-gated and can fail on real hosts too (a non-secure browser context, for example), so the contract already has a failure path and the null default simply takes it always.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()`; overridden by [`BrowserClipboardService`](#browserclipboardservice) and [`MauiClipboardService`](#mauiclipboardservice). Covered in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup).

### NullExternalLinkService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Interop/NullExternalLinkService.cs` · Level 1 · class (sealed)

- **What it is**: the default [`IExternalLinkService`](#iexternallinkservice): no link interception, so components render plain anchors with `target="_blank"`, which the class summary notes is the correct behavior on web heads even without JavaScript.
- **Depends on**: [`IExternalLinkService`](#iexternallinkservice); BCL `Uri` and `Task`.
- **Concept introduced, the flag that is a routing switch rather than a capability probe.** `InterceptsLinks` does not mean "I can open links"; it means "route clicks through me instead of letting the browser handle them". The shared `ExternalLink` component reads it and builds an `EventCallback` only when it is true, otherwise leaving the click handler as `default` so the plain anchor (a `MudLink`, or a `MudButton` when the caller sets `Variant`) with `target="_blank"` and `rel="noopener noreferrer"` handles the navigation natively (`MMCA.Common.UI/Components/Capabilities/ExternalLink.razor`). When the flag is true the component also wraps the anchor in a `span` that prevents the click's default action, because the web view of a phone can open a `target="_blank"` anchor itself and one tap would open the page twice. With this default in place, `OpenAsync` is therefore never called from the component, which is why its inert body is harmless.
  - `[Rubric §25, Navigation & IA]` assesses whether navigation stays coherent across surfaces. This flag exists because a link opened from inside a native WebView should go to the system browser, after the scheme check, so the native head must intercept while the web head must not.
  - `[Rubric §26, Front-End Security]` assesses outbound-link hygiene. The `rel="noopener noreferrer"` that protects the opener lives in the component, not here, and it is exactly the path this default leaves in charge.
- **Walkthrough**
  - `InterceptsLinks`: constant `false`, the "let the anchor do its job" answer.
  - `OpenAsync(Uri uri, CancellationToken)`: returns `Task.FromResult(false)`, dropping the URI and reporting truthfully that nothing was opened. Reached only if a caller ignores `InterceptsLinks` and calls it anyway, and a caller that forwards the result (as [`BrowserMapNavigationService`](#browsermapnavigationservice) does) then sees a failure rather than a false success.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). The framework's rule is that shared components route external links through one component, so the native hand-off is solved once; on hosts that need no hand-off the cheapest correct behavior is the browser's own.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()`; overridden by [`BrowserExternalLinkService`](#browserexternallinkservice), which keeps `InterceptsLinks` false, and by [`MauiExternalLinkService`](#mauiexternallinkservice), the implementation that sets it to true. [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) asserts the flag is false and `OpenAsync` does not throw.

### NullScreenshotService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Interop/NullScreenshotService.cs` · Level 1 · class (sealed)

- **What it is**: the default [`IScreenshotService`](#iscreenshotservice): screen capture unavailable.
- **Depends on**: [`IScreenshotService`](#iscreenshotservice); BCL `Task`.
- **Concept**: probe-plus-nullable-result, the same pairing as [`NullBarcodeScannerService`](#nullbarcodescannerservice): `IsSupported` steers the UI and the operation still answers safely for a caller that ignores it. The returned `string?` is a file path, so `null` means "no file was written" and there is nothing for the caller to clean up.
- **Walkthrough**
  - `IsSupported`: constant `false`.
  - `CaptureToFileAsync(CancellationToken)`: returns `Task.FromResult<string?>(null)`.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Capturing the screen is a native-only operation with privacy weight, and there is no browser equivalent the framework wires, so this default is what every web head runs.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()`; [`MauiScreenshotService`](#mauiscreenshotservice) is the only override. Covered in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup).

### NullShareService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Interop/NullShareService.cs` · Level 1 · class (sealed)

- **What it is**: the default [`IShareService`](#ishareservice): the platform share sheet is unavailable, and the summary names the intended consequence, callers fall back to copy-link.
- **Depends on**: [`IShareService`](#ishareservice); BCL `Uri` and `Task`.
- **Concept**: a fallback whose `false` return is a *hand-off signal* between two capabilities. A share button that gets `false` from `ShareLinkAsync` is expected to copy the URL through [`IClipboardService`](#iclipboardservice) instead, so the two contracts compose into one user-visible affordance that behaves sensibly wherever it lands, including on a host where both are null (there the copy also reports failure and the UI says so).
  - `[Rubric §18, UI Architecture]` assesses how presentation decisions are layered. The share-or-copy choice lives in the component, driven by a returned outcome rather than by host detection.
- **Walkthrough**
  - `ShareLinkAsync(string title, Uri uri, CancellationToken)`: `Task.FromResult(false)`.
  - `ShareFileAsync(string title, string filePath, string contentType, CancellationToken)`: `Task.FromResult(false)`. Note it takes a path plus a MIME type rather than a stream, so the null implementation owns no resource and has nothing to dispose.
  - `ShareTextAsync` is not overridden: the interface's default body already answers `false`.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). `navigator.share` is not universally available even in browsers, so the contract already had to model "sharing did not happen" as an ordinary outcome; the null default is that outcome, always.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()`; overridden by [`BrowserShareService`](#browsershareservice) and [`MauiShareService`](#mauishareservice). Both declared members are asserted false in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup).

### BrowserClipboardService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common.UI/Services/Capabilities/Interop/BrowserClipboardService.cs` · Level 2 · class (sealed)

- **What it is**: the web adapter for [`IClipboardService`](#iclipboardservice), writing text to the system clipboard through `navigator.clipboard.writeText`.
- **Depends on**: [`IClipboardService`](#iclipboardservice) and [`CapabilitiesJsModule`](#capabilitiesjsmodule); the `copyText` export (`MMCA.Common.UI/wwwroot/capabilities-interop.js`).
- **Concept introduced**: the group's **tri-state to bool collapse**, worth stating once because several adapters repeat it. [`CapabilitiesJsModule`](#capabilitiesjsmodule) returns `bool?`: `true` (the browser did it), `false` (the browser refused), or `null` (interop was unavailable or the call failed). The adapters whose contract returns `bool` collapse the last two to `false` (`== true` here and in [`BrowserShareService`](#browsershareservice), `?? false` in [`BrowserExternalLinkService`](#browserexternallinkservice)), so "not attempted" and "attempted and failed" both answer `false` to "did the copy land". `[Rubric §24, Forms, Validation & UX Safety]` assesses whether the UI can tell the user the truth about what happened; the boolean is what lets a caller show a "copied" snackbar only on a real success.
- **Walkthrough**: the constructor captures the module. `SetTextAsync(string text, CancellationToken = default)` invokes `copyText` with the text and returns `copied == true`. On the JS side, `copyText` returns `false` up front when `navigator.clipboard` is absent (an insecure context or an older browser) and catches a rejected `writeText` (a denied permission) to `false`.
- **Why it's built this way**: the Clipboard API is permission-gated and unavailable over plain HTTP, so a `bool` return rather than a throw lets the caller say so: `SharePageButton` shows a warning toast when neither sharing nor copying worked.
- **Where it's used**: registered scoped as `IClipboardService` by `AddBrowserDeviceCapabilities()`; siblings are [`MauiClipboardService`](#mauiclipboardservice) and [`NullClipboardService`](#nullclipboardservice). It is the copy-link fallback for [`IShareService`](#ishareservice) in `SharePageButton`, paired there with [`IPublicLinkBuilder`](group-15-common-ui-framework.md#ipubliclinkbuilder) to produce the URL.

### BrowserExternalLinkService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common.UI/Services/Capabilities/Interop/BrowserExternalLinkService.cs` · Level 2 · class (sealed)

- **What it is**: the web adapter for [`IExternalLinkService`](#iexternallinkservice). On the web an anchor already works, so it reports `InterceptsLinks => false` and only handles **programmatic** opens (the maps fallback) through `window.open`, after refusing any URI outside the external-link scheme allow-list.
- **Depends on**: [`IExternalLinkService`](#iexternallinkservice) and [`CapabilitiesJsModule`](#capabilitiesjsmodule); [`ExternalLinkScheme`](#externallinkscheme) for the allow-list check; the `openExternal` export (`MMCA.Common.UI/wwwroot/capabilities-interop.js`); BCL `Uri`.
- **Concept introduced**: the `InterceptsLinks` **capability flag**, the group's answer to "should the component render a plain anchor or route through the service". A native head inside a `BlazorWebView` intercepts, so its scheme check runs before anything reaches the OS and the page opens in the system browser; a browser head must not, because intercepting would replace working native anchor behavior (middle-click, open-in-new-tab, the browser's own popup policy) with a worse imitation. `[Rubric §25, Navigation & IA]` assesses whether navigation is coherent and predictable across the app; one flag lets a single shared link component be correct on both heads. `[Rubric §26, Front-End Security]` applies on both sides: the C# side refuses a URI that is not on the allow-list (for example `javascript:` or `data:`) before it reaches the script, matching the MAUI sibling, and on the JS side `window.open(url, '_blank', 'noopener,noreferrer')` prevents the opened page from reaching back through `window.opener` and strips the referrer.
- **Walkthrough**: the constructor captures the module. `InterceptsLinks => false`. `OpenAsync(Uri uri, CancellationToken = default)` null-guards `uri`, returns `false` without any interop call when `ExternalLinkScheme.IsAllowed(uri)` is false (`IsAllowed` requires an absolute URI whose scheme is on the allow-list), invokes `openExternal` with `uri.ToString()` through `InvokeOrDefaultAsync<bool?>`, and returns `opened ?? false`: the JS boolean when the call ran, `false` when interop was unavailable (prerender, a torn-down circuit) and nothing was opened.
- **Why it's built this way**: leaving anchors alone on the web is the cheaper and more correct default; the programmatic path exists only for callers like [`BrowserMapNavigationService`](#browsermapnavigationservice) that have no anchor to click.
- **Where it's used**: registered scoped as `IExternalLinkService` by `AddBrowserDeviceCapabilities()`; siblings are [`MauiExternalLinkService`](#mauiexternallinkservice) and [`NullExternalLinkService`](#nullexternallinkservice). The shared `ExternalLink` component reads its flag, and [`BrowserMapNavigationService`](#browsermapnavigationservice) opens through it. [`BrowserExternalLinkServiceTests`](group-29-testing-infrastructure.md#per-project-test-rollup) covers the pass-through of the script's verdict, the unavailable-interop case, and a target off the allow-list (`javascript:`, `data:`, `file:`, an app scheme, a relative path), which returns `false` without importing the script.
- **Caveats / not-in-source**: `true` means only that `window.open` did not throw. The JS reports `true` unless it catches a throw, and its comment states why it cannot do better: with the `noopener` feature the HTML spec makes `window.open` return `null` even when the tab opened, so a blocked popup cannot be told apart from an opened one. A popup silently blocked by the browser is therefore still reported as opened. A `false` return is ambiguous in the other direction: it covers a disallowed scheme, unavailable interop, and a throw inside `window.open`, and the caller cannot tell which.

### BrowserShareService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Interop` · `MMCA.Common.UI/Services/Capabilities/Interop/BrowserShareService.cs` · Level 2 · class (sealed)

- **What it is**: the web adapter for [`IShareService`](#ishareservice), opening the browser's native share sheet through the Web Share API for links, and declining file sharing outright.
- **Depends on**: [`IShareService`](#ishareservice) and [`CapabilitiesJsModule`](#capabilitiesjsmodule); the `shareLink` export (`MMCA.Common.UI/wwwroot/capabilities-interop.js`); BCL `Uri`.
- **Concept introduced, partial capability implementation**, the third posture in this group alongside "real" and "inert". Web Share exists but covers only part of the contract, so link sharing is genuinely implemented, file sharing returns a hard `false`, and text sharing keeps the interface's default `false`, rather than pretending. That honest `false` is what lets a Share button on desktop Firefox fall back to copy-link instead of appearing to work and doing nothing. `[Rubric §22, Responsive/Cross-Browser]` assesses behavior across browsers that do not agree on a feature; the class doc names the exact gaps (desktop Firefox, insecure contexts). `[Rubric §18, UI Architecture]` applies because the boolean return is the contract that makes a fallback affordance possible at all.
- **Walkthrough**
  - The constructor captures the module.
  - `ShareLinkAsync(string title, Uri uri, CancellationToken = default)`: null-guards `uri`, invokes `shareLink` with the title and the URI string, and returns `shared == true`. On the JS side, `shareLink` returns `false` when `navigator.share` is absent, `true` when the share completes, and `true` for an `AbortError`: the sheet was shown and the user closed it, which counts as presented. `NotAllowedError` and any other failure presented nothing and return `false`.
  - `ShareFileAsync(string title, string filePath, string contentType, CancellationToken = default)`: `Task.FromResult(false)`, unconditionally. A browser has no local file path to share.
  - `ShareTextAsync` is not overridden, so it answers the interface's default `false` and `InAppDiagnosticsLog` copies the log instead.
- **Why it's built this way**: reporting a dismissed sheet as `true` follows the contract, which asks whether a share UI was presented, not whether the link was sent. It matches the MAUI head and keeps a cancel from triggering the copy-link fallback. Returning a constant `false` for files, rather than throwing `NotSupportedException`, keeps the contract uniform so callers branch on a value instead of catching.
- **Where it's used**: registered scoped as `IShareService` by `AddBrowserDeviceCapabilities()`; siblings are [`MauiShareService`](#mauishareservice) and [`NullShareService`](#nullshareservice), with [`IClipboardService`](#iclipboardservice) as the fallback path and [`IPublicLinkBuilder`](group-15-common-ui-framework.md#ipubliclinkbuilder) supplying the URL.

### ISpeechToTextService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common.UI/Services/Capabilities/Media/ISpeechToTextService.cs` · Level 0 · interface

- **What it is**: the capability contract for dictating speech into a text field through the platform recognizer. Its doc comment names feedback forms and live Q&A questions as the targets. Like every contract in this group it is a tiny, platform-free interface that the shared component tree depends on instead of naming a MAUI or browser recognizer type.
- **Depends on**: nothing first-party. It speaks in `System.Globalization.CultureInfo`, `System.IProgress<string>`, `System.Threading.CancellationToken`, and `Task<string?>` only, so `MMCA.Common.UI` carries no dependency on any platform recognizer.
- **Concept introduced**: the contract-per-capability shape and the two-phase last-wins registration are established by this chapter's overview; this type reuses them for speech input. The house rule worth naming here is the **`IsSupported` gate as an affordance switch, not a degraded path**: web and null fallbacks report `IsSupported` `false` and components hide the microphone button entirely rather than offering one that silently fails.
  - `[Rubric §22, Responsive / Cross-Browser]` §22 assesses whether the app adapts across the device and host matrix. Speech input is native-only here, and the interface makes that variance a single injected boolean instead of a compile-time switch in component markup.
  - `[Rubric §21, Accessibility]` §21 assesses inclusive input and output paths. Dictation is an accessibility affordance for text entry, offered where the platform supports it and cleanly hidden where it does not.
- **Walkthrough**: two members.
  - `IsSupported`: whether speech recognition is available on this platform.
  - `ListenAsync(CultureInfo, IProgress<string>?, CancellationToken)`: listens until the recognizer finalizes or the token cancels, streaming partial hypotheses through the `partialResults` progress sink, and returns the final transcript, or `null` on permission denial, cancellation, or recognizer failure. The null-on-failure contract is the never-throw discipline the whole layer follows: a caller can only fall back to typing, never to a broken path.
- **Why it's built this way**: keeping recognition behind an interface that names no platform type lets the MAUI head supply a real recognizer while browser and null heads register an inert one, all selected at DI composition time ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html), `Website/docs-src/adr/042-device-capability-abstraction.md`).
- **Where it's used**: registered as a singleton with the [NullSpeechToTextService](#nullspeechtotextservice) default in `AddDeviceCapabilityDefaults` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); the native override is [MauiSpeechToTextService](#mauispeechtotextservice) in the `MMCA.Common.UI.Maui` package. The one consumer is ADC's [SessionLiveQuestionPanel](group-23-engagement-live-layer.md#sessionlivequestionpanel): it renders the microphone only when `IsSupported` is true, calls `ListenAsync` with the current UI culture and no partial-results sink, and appends the transcript to the question box. No feedback form uses the contract.

### ITextToSpeechService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common.UI/Services/Capabilities/Media/ITextToSpeechService.cs` · Level 0 · interface

- **What it is**: the output counterpart to [ISpeechToTextService](#ispeechtotextservice), reading text aloud through the platform speech synthesizer and matching the active UI culture's voice when one is installed.
- **Depends on**: nothing first-party; `System.Threading.CancellationToken` and `Task` only.
- **Concept introduced**: nothing new. It applies the same `IsSupported` affordance switch as its dictation sibling, and a synthesizer failure ends silently in the MAUI adapter (blank text is the exception: it throws `ArgumentException`): web and null fallbacks report `IsSupported` `false` and components hide the affordance.
  - `[Rubric §21, Accessibility]` §21 assesses inclusive output. Read-aloud is an accessibility affordance offered wherever the platform can synthesize speech.
  - `[Rubric §27, i18n]` §27 assesses localization depth. The contract documents culture-matched voice selection with an explicit fall back to the default voice when no voice matches the current culture.
- **Walkthrough**: three members.
  - `IsSupported`: whether synthesis is available.
  - `SpeakAsync(string, CancellationToken)`: speaks the text and completes when playback ends; cancel the token or call `StopAsync` to interrupt.
  - `StopAsync()`: stops any in-progress speech.
- **Why it's built this way**: same rationale as the dictation contract, one narrow capability behind a platform-free interface, real on MAUI and inert elsewhere ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: registered with the [NullTextToSpeechService](#nulltexttospeechservice) default (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); [MauiTextToSpeechService](#mauitexttospeechservice) overrides it on native heads. The one consumer is ADC's [PublicSessionDetail](group-21-conference-ui.md#publicsessiondetail), whose listen button reads the session description aloud and, pressed again, calls `StopAsync`.

### PickedMedia
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common.UI/Services/Capabilities/Media/IMediaPickerService.cs` · Level 0 · class

- **What it is**: the framework-owned result of a photo pick or capture: a stream plus its file name and MIME type, returned by [IMediaPickerService](#imediapickerservice).
- **Depends on**: nothing first-party; `System.IO.Stream` and `System.IDisposable`.
- **Concept introduced**: this payload is deliberately a **class, not a record**, and the doc comment gives a concrete AOT constraint as the reason. A record's compiler-generated `IEquatable<T>` is a generic WinRT interface, which trips CsWinRT AOT generation (CsWinRT1030) on the windows TFM of `UI.Maui`. That project also sets `AllowUnsafeBlocks` on the same TFM, so CsWinRT may emit the marshaling code `Task<PickedMedia>` needs (`MMCA.Common.UI.Maui/MMCA.Common.UI.Maui.csproj`). So where [GeoPoint](#geopoint), [LocalNotificationRequest](#localnotificationrequest) and [PushDeviceToken](#pushdevicetoken) are records, this one is a `sealed class` with get-only properties.
  - `[Rubric §15, Best Practices & Code Quality]` §15 assesses idiomatic, toolchain-aware code. The deviation from the record convention is documented in place with the exact diagnostic id, so the next reader does not "fix" it back into a record without knowing why it is a class.
  - `[Rubric §12, Performance & Scalability]` §12 assesses resource handling. The type owns a `Stream` and implements `IDisposable`, so callers dispose after upload rather than holding image bytes open.
- **Walkthrough**: a primary-constructor `sealed class` implementing `IDisposable`.
  - `Content`: the photo bytes, positioned at the start.
  - `FileName` and `ContentType`: the original or generated file name and the MIME type. [MauiMediaPickerService](#mauimediapickerservice) passes the type the platform reported, `application/octet-stream` when it reported none, and `image/jpeg` when its Android pick re-encoded the photo.
  - `Dispose()`: disposes the underlying stream.
- **Why it's built this way**: keeping the picked-photo shape as a framework type (rather than a MAUI `FileResult`) lets shared page code consume it without naming a platform type, while the class-over-record choice keeps a generic WinRT interface off the type on the windows target ([ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html) for media picking, [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) for the layer).
- **Where it's used**: the return type of `IMediaPickerService.PickPhotoAsync` / `CapturePhotoAsync`, produced on native heads by [MauiMediaPickerService](#mauimediapickerservice). ADC's [Profile](group-24-identity-module.md#profile) page (avatar) and Store's product detail page (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/Pages/Products/ProductDetail.Images.razor.cs`, product photo) hold it in a `using`, so the stream is disposed after the upload.

### RepeatScanFilter
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common.UI/Services/Capabilities/Media/RepeatScanFilter.cs` · Level 0 · class (internal sealed)

- **What it is**: the small stateful guard a continuous scan session asks "is this decode the code I just handled, still in view?" A camera decodes the code in its frame again and again; without this filter the ADC check-in loop submitted the same code about once a second while the operator held it up.
- **Depends on**: BCL `System.TimeProvider` only, taken as a primary-constructor parameter; [`IBarcodeScannerService`](#ibarcodescannerservice) appears only in its doc comment.
- **Concept introduced, a sliding repeat window over the last payload only.** The filter remembers exactly one payload and the timestamp of its last sighting, and every sighting of that payload restarts the window. So a code held in view is handled once and handled again only after it has been out of view for `RepeatWindow`, not merely `RepeatWindow` after its first sighting. A different code is never a repeat and replaces the remembered one (so the first code, shown again after it, is handled again even inside the window), so the filter never grows and two attendees scanned back to back are both checked in.
  - `[Rubric §29, Resilience & Business Continuity]` assesses whether the system behaves predictably under real-world input. A camera's frame-rate decode stream is noisy input by nature; collapsing it to one submission per presented code keeps a scan loop from hammering the check-in command with duplicates.
  - `[Rubric §15, Best Practices & Code Quality]` assesses idiomatic, testable code. The clock is an injected `TimeProvider` (`TimeProvider.System` outside tests), and elapsed time is measured with `GetTimestamp` / `GetElapsedTime` rather than wall-clock `DateTime`, so the window is immune to clock changes and the tests drive it with a `FakeTimeProvider` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Media/RepeatScanFilterTests.cs`).
- **Walkthrough**
  - `RepeatWindow`: `internal static readonly TimeSpan` of 5 seconds. The comment explains the size: long enough to outlast an operator lowering a badge after the outcome shows (about a second plus the outcome dwell), short enough that a deliberate second scan of the same code goes through. It is a constant rather than an option because "it is a property of handheld scanning, not of an app".
  - `IsRepeat(string payload)`: reads the current timestamp, reports a repeat only when a payload was remembered, the new one is equal under `StringComparison.Ordinal`, and less than `RepeatWindow` has elapsed since its last sighting. It then records the payload and timestamp unconditionally, which is what makes the window slide. `true` means skip, `false` means handle. The ordinal comparison makes codes that differ only in case different codes, pinned by `RepeatScanFilterTests.CodesDifferingOnlyInCase_AreDifferentCodes`.
- **Why it's built this way**: the dedupe lives in one internal type so both continuous-scan paths share it: the default interface method on [`IBarcodeScannerService`](#ibarcodescannerservice) and the MAUI session in [`MauiBarcodeScannerService`](#mauibarcodescannerservice). It is `internal` and reaches the MAUI package through `InternalsVisibleTo` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/MMCA.Common.UI.csproj`), so it adds nothing to the public API. It holds plain fields and no lock: each session creates its own instance and calls it from one loop. The layer's governing decision is [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html).
- **Where it's used**: constructed once per session by the `ScanContinuouslyAsync` default (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Media/IBarcodeScannerService.cs`) and by the MAUI session loop (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Media/MauiBarcodeScannerService.cs`), whose `OutcomeDwell` comment cites `RepeatWindow` as the same kind of constant. Both consult it on every decode. Covered by `RepeatScanFilterTests` (six cases including a code held in view staying a repeat past the window from its first sighting).

### SameRouteDeepLinkNotifier
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Navigation` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Navigation/SameRouteDeepLinkNotifier.cs` · Level 0 · class (sealed)

- **What it is**: the signal that tells the page already on screen that a deep link landed on it with only a new fragment (U-48). On the MAUI WebView a fragment-only navigation is an anchor jump, and blazor.webview.js raises no `NavigationManager.LocationChanged` for it, so a page that reads its emailed link from the fragment would never see a second link opened while it is showing.
- **Depends on**: nothing first-party. ASP.NET Core Components' `LocationChangedEventArgs` (its event payload) and the BCL `Uri.Compare` with `UriComponents`.
- **Concept introduced, a substitute location-change signal for a navigation the host does not report.** The deep-link funnel ([`DeepLinkDispatcher`](#deeplinkdispatcher) into the `DeepLinkListener` component) already navigates correctly; what goes missing is the page's *notification* that it navigated. Rather than special-casing each page, the notifier raises an event with the same `LocationChangedEventArgs` shape a real location change carries, built from the absolute target with `isNavigationIntercepted: false`, so a subscriber can run it through the handler it already has for `LocationChanged`. The cost is stated in the remarks: a head whose navigation does raise the location change (Server, WebAssembly, a test renderer) sees both events for one link, so a subscriber must be idempotent for one link. The auth pages are, in two ways: confirm-email and reset-password take the fragment, so the second event finds nothing to read, while the sign-in link page reads the link from the event itself, offers the same link again unchanged, and ignores a token it already posted.
  - `[Rubric §25, Navigation & IA]` assesses whether deep-linkable navigation behaves the same everywhere. This type closes a case where the same link would behave differently by host: a second sign-in, confirm-email or reset link opened while that page is showing reaches the page on a native head as it does on the web.
  - `[Rubric §19, State Management]` assesses where transient state lives and how long it lives. The notifier holds no state beyond its subscriber list and is registered scoped, "one per circuit or WebView, like the pages that subscribe", so a page in one circuit never receives another circuit's link.
  - `[Rubric §14, Testability]` assesses whether logic can be checked without a host. The "is this fragment-only?" decision is a pure static predicate, tested directly over URI pairs (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/SameRouteDeepLinkNotifierTests.cs`).
- **Walkthrough**
  - `SameRouteNavigated`: an `EventHandler<LocationChangedEventArgs>?` raised after a deep link navigated to the page already showing with only a new fragment, carrying the absolute target location.
  - `IsFragmentOnlyChange(Uri current, Uri target)`: throws `ArgumentNullException` for either argument null, then compares the two URIs over `SchemeAndServer | Path | Query` with `UriFormat.UriEscaped` and `StringComparison.OrdinalIgnoreCase` and requires the fragments to differ under `StringComparison.Ordinal`. Same document plus a different fragment is the only `true`; re-opening the identical link is `false`, so it does not raise the event.
  - `Notify(string absoluteLocation)`: rejects a null or whitespace location with `ArgumentException.ThrowIfNullOrWhiteSpace` and raises the event with a new `LocationChangedEventArgs`. With no subscriber it is a no-op (`?.Invoke`).
- **Why it's built this way**: the funnel already owns "a deep link arrived", so the listener is the one place that knows a fragment-only navigation happened; it decides with the static predicate and publishes, and the pages subscribe through [`LinkLocationSubscription`](#linklocationsubscription) without knowing which head they run on. Reusing `LocationChangedEventArgs` keeps the pages on a single handler. The listener resolves the notifier with `GetService` rather than injecting it, so "a host or test without the capabilities registration still renders" (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Capabilities/DeepLinkListener.razor`). The layer's governing decision is [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html).
- **Where it's used**: registered with `TryAddScoped` in `AddDeviceCapabilityDefaults` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); raised by the `DeepLinkListener` component's `NavigateAndNotify`, which navigates first and then notifies only when `IsFragmentOnlyChange` holds; subscribed to through [`LinkLocationSubscription`](#linklocationsubscription) by the sign-in link, confirm-email and reset-password pages. Covered by `SameRouteDeepLinkNotifierTests` (the predicate cases, null rejection, the event carrying the location, no subscriber, a blank location rejected) and `DeepLinkListenerSameRouteTests` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Components/Capabilities/DeepLinkListenerSameRouteTests.cs`: a live and a cold-start fragment-only link raise it, another path and the same link again do not, and an unregistered notifier still navigates).

### IBarcodeScannerService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common.UI/Services/Capabilities/Media/IBarcodeScannerService.cs` · Level 1 · interface

- **What it is**: opens the device camera to scan a QR code or barcode. `ScanAsync` hands back the first decoded payload, or `null` when the scan did not produce one; `ScanContinuouslyAsync` runs a session that hands each new code to a caller callback until the user or the token ends it.
- **Depends on**: [`RepeatScanFilter`](#repeatscanfilter), used by the continuous-scan default method; otherwise BCL only (`Task`, `CancellationToken`, `Func<string, CancellationToken, Task<string?>>`, `TimeProvider`).
- **Concept introduced, the affordance switch (as opposed to a degraded path).** Ten contracts in this
  group have a web story, so `AddBrowserDeviceCapabilities` registers a browser adapter for each.
  Camera scanning has none: there is no browser primitive the framework wraps, so web heads keep the
  inert default and the UI *hides the scan affordance entirely* rather than offering a control that
  cannot work. The doc comment names this distinction explicitly, "the affordance switch, not a degraded
  path", and `IsSupported` is the switch components read.
  - `[Rubric §18, UI Architecture]` assesses whether shared components can serve several hosts without
    branching on host type; a capability boolean plus a hidden affordance is that branch expressed as
    data instead of `#if` or host sniffing.
  - `[Rubric §26, Front-End Security]` assesses how untrusted client-side input is handled. The contract
    states the rule in its own doc comment: "the scanned payload is untrusted input: validate it before
    acting on it". A camera can decode any code that is pointed at it,
    so the decoded string is attacker-supplied by construction.
  - `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation. The implementations
    "never throw": a denied camera permission, a cancelled scan, an unsupported head, and a cancelled
    token all collapse to one `null` from the scan, or, for a continuous session, to a session that
    simply ends. The one stated exception is an exception thrown by the
    caller's own `onScanned` callback, which the session hands back after closing the camera surface:
    "it is the caller's failure, not the scanner's, and swallowing it would hide the bug". The permission is requested before any camera surface opens, and that request is its own member returning a plain `bool`, so a
    caller that needs to explain *why* scanning did not start asks first instead of trying to read a
    reason out of the scan's `null`.
- **Walkthrough**
  - `IsSupported`: whether camera scanning is available on this head.
    False on web heads and on any native head that did not opt in (see below). The MAUI adapter answers true on
    Android and iOS only, so an opted-in Mac Catalyst or Windows head still reports false.
  - `EnsureCameraAccessAsync(CancellationToken = default)`: requests the
    camera permission, prompting if the user has not decided yet, and returns `false` when denied or
    unavailable, "so the caller can explain why scanning did not start, which a `null` from `ScanAsync`
    cannot". It is still a never-throw member: the answer is a
    boolean, not an exception.
  - `ScanAsync(CancellationToken = default)`: opens the camera scanner
    and returns the first decoded payload, or `null` when cancelled, denied, or unavailable. One call, one payload: the modal "scan one thing" operation.
  - `ScanContinuouslyAsync(Func<string, CancellationToken, Task<string?>> onScanned, CancellationToken = default)`: scans code after code, handing each payload to `onScanned` and
    awaiting it before the next scan; a payload equal to the one just handed over, seen again within a
    few seconds, is not handed over again, so a code held in view is submitted once. The callback returns the outcome text to show the operator over
    the camera surface (for example "Checked in") or `null` for nothing. It is a **default interface method**: the body loops `ScanAsync`
    until it returns `null`, skips repeats through a [`RepeatScanFilter`](#repeatscanfilter) over
    `TimeProvider.System`, and awaits `onScanned` for each new payload.
    So an implementation without a continuous surface (the null default included) needs no change, but
    it also has nowhere to show the outcome text, so a caller that needs the outcome seen keeps rendering
    it itself. The default deliberately omits `ConfigureAwait(false)`
    so `onScanned` runs on the caller's context, where a Blazor component can update its state. An exception from `onScanned` ends the session and is
    rethrown, except an `OperationCanceledException` once the token is cancelled, which is swallowed as
    the session ending. A `null` callback throws
    `ArgumentNullException`.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) puts every device capability behind an interface, and
  [ADR-071](https://ivanball.github.io/docs/adr/071-barcode-scanning-and-qr-display.html) covers scanning and QR display. The registration for this one is doubly conservative. The framework default is the inert
  [`NullBarcodeScannerService`](#nullbarcodescannerservice), registered with `TryAddSingleton`
  (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`), and the comment above it records
  that even a MAUI head keeps that default "until it asks for the camera". The native adapter arrives only
  through the opt-in `UseCommonBarcodeScanner(...)` builder extension
  (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`), which registers the ZXing.Net.MAUI
  handlers with `UseBarcodeReader()` and overrides the registration with a factory that builds
  [`MauiBarcodeScannerService`](#mauibarcodescannerservice). It is deliberately *not* folded into
  `UseMauiDeviceCapabilities` so that "a head that never scans should ship neither the camera handler nor
  a camera permission declaration". The opt-in takes the scan page's cancel
  and camera-description text as two `Func<string>` delegates, invoked when the scan page is built (once per scan,
  or once for a whole continuous session) so the modal follows the user's in-app language choice rather than the device language that was
  active at startup. The head still declares
  the platform permission itself (Android CAMERA, iOS NSCameraUsageDescription) and must call the opt-in
  after `AddUIShared` so the plain Add beats the TryAdd default. The continuous-scan member is a default
  method rather than an abstract one so "an implementation without a continuous surface needs no
  change", while the MAUI adapter overrides it to keep one camera page open for the whole session and
  show the outcome text there (`MMCA.Common.UI.Maui/Capabilities/Media/MauiBarcodeScannerService.cs`).
- **Where it's used**: implemented by [`MauiBarcodeScannerService`](#mauibarcodescannerservice) (which
  drives [`BarcodeScanPage`](#barcodescanpage) and overrides `ScanContinuouslyAsync`) and the inert
  [`NullBarcodeScannerService`](#nullbarcodescannerservice); consumed by ADC's QR check-in scan page
  ([`CheckInScan`](group-22-engagement-module.md#checkinscan)), which reads `IsSupported` to show the
  camera affordance (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/CheckIns/CheckInScan.razor.cs`),
  calls `EnsureCameraAccessAsync` before starting a session, and then runs
  one `ScanContinuouslyAsync` session with its own callback. The default
  method is pinned by `ContinuousScanDefaultTests`
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Media/ContinuousScanDefaultTests.cs`:
  loop until `null`, a repeat handed over once, a callback exception reaching the caller, cancellation
  during the callback ending quietly, and a `null` callback throwing).

### IMediaPickerService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common.UI/Services/Capabilities/Media/IMediaPickerService.cs` · Level 1 · interface

- **What it is**: picks or captures a photo on native heads, returning [PickedMedia](#pickedmedia) or `null`. Implementations own the photo-library and camera permission flow and answer a denial or a platform failure with `null`. The MAUI adapter still lets the caller's own cancellation propagate as an `OperationCanceledException`.
- **Depends on**: [PickedMedia](#pickedmedia), its result type; `System.Threading.CancellationToken`.
- **Concept introduced**: the clearest statement of the layer's **affordance switch, not degraded path** idea. Web heads keep the null default and render a plain `InputFile` instead, and the doc comment names this "the affordance switch, not a degraded path": the browser does not attempt a broken native picker, it presents a different control that works.
  - `[Rubric §18, UI Architecture]` §18 assesses host-agnostic componentization. A page branches on `IsSupported` between the native picker and a file input, keeping one component tree across heads.
- **Walkthrough**: three members.
  - `IsSupported`: whether native photo picking is available on this head.
  - `PickPhotoAsync(CancellationToken)`: opens the photo picker; returns `null` when cancelled or unavailable.
  - `CapturePhotoAsync(CancellationToken)`: opens the camera; returns `null` when cancelled, denied, or unavailable.
- **Why it's built this way**: media picking is native-only, so it hides behind a platform-free contract with an inert default and a MAUI override ([ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html) for media picking, [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) for the layer).
- **Where it's used**: registered with the [NullMediaPickerService](#nullmediapickerservice) default (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`), overridden by [MauiMediaPickerService](#mauimediapickerservice); consumed by ADC's [Profile](group-24-identity-module.md#profile) page (pick and capture an avatar) and by Store's product detail page (capture a product photo). Both dispose the returned [PickedMedia](#pickedmedia) after the upload.

### LinkLocationSubscription
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Navigation` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Navigation/LinkLocationSubscription.cs` · Level 1 · class (internal sealed)

- **What it is**: the one-line way a link page (sign-in link, email confirmation, password reset) subscribes to every navigation that can bring it a new link while it is showing: the `NavigationManager`'s location changes and, on a native head, the same-route deep links the MAUI WebView raises no location change for. Disposing it unsubscribes from both.
- **Depends on**: [`SameRouteDeepLinkNotifier`](#sameroutedeeplinknotifier), resolved optionally; ASP.NET Core Components' `NavigationManager` and `LocationChangedEventArgs`; `Microsoft.Extensions.DependencyInjection`'s `GetService` over an `IServiceProvider`; BCL `IDisposable`.
- **Concept introduced**: nothing new beyond its notifier; it packages the two-source subscription so the three pages cannot subscribe to one source and forget the other, or unsubscribe from only one. Worth noting is the C# 14 null-conditional assignment on an event: `_sameRoute?.SameRouteNavigated += handler` subscribes only when a notifier was resolved, and the matching `-=` in `Dispose` does the same, so a host without the capabilities registrations still gets the plain location-change subscription with no null branch.
  - `[Rubric §15, Best Practices & Code Quality]` assesses whether resources are released deterministically and safely. Event subscriptions from a page onto a longer-lived service are the classic Blazor leak; this type pairs every `+=` with a `-=` in one `Dispose`, and a `_disposed` flag makes a second `Dispose` a no-op.
  - `[Rubric §25, Navigation & IA]` assesses consistent navigation behavior across hosts. With both sources wired into one handler, a page reacts to a newly opened link the same way whether the host reported a location change, a same-route deep link, or (on Server or WebAssembly) both, which the notifier's idempotence rule covers (see [`SameRouteDeepLinkNotifier`](#sameroutedeeplinknotifier)).
- **Walkthrough**
  - Fields: the page's `NavigationManager`, the optional notifier, the handler, and the `_disposed` flag.
  - Constructor `LinkLocationSubscription(NavigationManager, IServiceProvider, EventHandler<LocationChangedEventArgs>)`: stores the navigation manager and handler, resolves the notifier with `GetService` so it may be absent, "a host without the capabilities registrations has none", then subscribes the handler to `LocationChanged` and, when present, to `SameRouteNavigated`.
  - `Dispose()`: returns when already disposed, otherwise sets the flag and removes the handler from both sources.
- **Why it's built this way**: the notifier event exists only because the MAUI WebView swallows fragment-only navigations, so the pages must listen to two sources, and three pages doing that by hand is three chances to leak or miss one. It is `internal` because only `MMCA.Common.UI`'s own auth pages use it, so it adds nothing to the public API, and it takes the page's `IServiceProvider` rather than an injected notifier so the pages render on a host or test that never called the capabilities registration. The layer's governing decision is [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html).
- **Where it's used**: created in `OnInitialized` by the sign-in link page (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/SignInLinks/SignInLink.razor.cs`), the confirm-email page (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/ConfirmEmail.razor.cs`) and the reset-password page (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/ResetPassword.razor.cs`), each passing its own `OnLocationChanged` handler and disposing the subscription with the page. Those pages subscribe because a new link opened while they show changes only the fragment or query, so the page is not rebuilt and its first-render read never runs again. `SignInLinkPageTests` drives a second link carried only by the notifier through the page (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Pages/Auth/SignInLinks/SignInLinkPageTests.cs`).

### NullSpeechToTextService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Media/NullSpeechToTextService.cs` · Level 1 · class (sealed)

- **What it is**: the default [`ISpeechToTextService`](#ispeechtotextservice): no recognizer, so components hide the microphone.
- **Depends on**: [`ISpeechToTextService`](#ispeechtotextservice); externals `System.Globalization.CultureInfo` and BCL `IProgress<T>`.
- **Concept**: the fallback for a *streaming* contract. `ListenAsync` takes an `IProgress<string>?` for interim transcripts alongside the final text it returns. The null implementation simply never invokes the progress reporter and returns `null`, so a caller bound to partial results receives nothing at all rather than an empty-string flicker, and the final `null` reads as "nothing was recognized".
  - `[Rubric §21, Accessibility]` assesses alternative input paths. Voice entry is an accessibility affordance, and this default is where it is absent, which is why `IsSupported` exists to hide the microphone rather than leaving a dead button on the form.
- **Walkthrough**
  - `IsSupported`: constant `false`.
  - `ListenAsync(CultureInfo culture, IProgress<string>? partialResults, CancellationToken)`: returns `Task.FromResult<string?>(null)`, ignoring the requested recognition culture and never calling back into `partialResults`.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Speech recognition is a platform service with a microphone permission attached, so an unavailable recognizer must be an ordinary, prompt-free `null` rather than an exception a form has to handle.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); [`MauiSpeechToTextService`](#mauispeechtotextservice) is the native override (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`). ADC bUnit tests of the live session page register it explicitly so the page renders without a recognizer (for example `MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Pages/LiveChannelJoinTests.cs`), and [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) pins the `null` result.

### NullTextToSpeechService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Media/NullTextToSpeechService.cs` · Level 1 · class (sealed)

- **What it is**: the default [`ITextToSpeechService`](#itexttospeechservice): no synthesizer, so components hide the affordance.
- **Depends on**: [`ITextToSpeechService`](#itexttospeechservice); BCL `Task`.
- **Concept**: the read-aloud counterpart to [`NullSpeechToTextService`](#nullspeechtotextservice), and the one place in this unit where a *stop* operation has to stay safe. `StopAsync` completes normally even though nothing was ever speaking, so a caller can stop without knowing whether playback ever started. ADC's session page calls it from the listen button only; when the page is left, cancelling the token passed to `SpeakAsync` ends the read-aloud.
  - `[Rubric §21, Accessibility]` assesses alternative output paths. Read-aloud is distinct from the screen-reader channel behind [`IAccessibilityAnnouncer`](#iaccessibilityannouncer): this one is user-invoked content playback, and it is simply absent on hosts that keep this default.
- **Walkthrough**
  - `IsSupported`: constant `false`.
  - `SpeakAsync(string text, CancellationToken)`: `Task.CompletedTask`, discarding the text.
  - `StopAsync()`: `Task.CompletedTask`. It takes no cancellation token, matching the contract: stopping is itself the cancellation.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). Synthesis is a platform service with no framework-wired browser equivalent, and the affordance is an enhancement, so the inert default costs the feature nothing but the button.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); [`MauiTextToSpeechService`](#mauitexttospeechservice) is the native override (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`). [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) asserts `IsSupported` is false and that both calls are non-throwing.

### DeepLinkRouteEventArgs
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Navigation` · `MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkRouteEventArgs.cs` · Level 1 · class

- **What it is**: the event payload carrying an app-relative route requested by a native navigation source (a notification tap, a home-screen action, an app link, a QR scan). It is the argument type of the [IDeepLinkDispatcher](#ideeplinkdispatcher) `RouteRequested` event.
- **Depends on**: `System.EventArgs`, which it derives from; nothing first-party.
- **Concept introduced**: the classic .NET **`EventArgs`-derived payload** for a typed event. It is immutable by construction: a constructor sets the single `Route` property, which is get-only.
  - `[Rubric §25, Navigation & IA]` §25 assesses coherent navigation. This type is the boundary object between native entry points and Blazor routing, carrying exactly one thing (an app-relative route) so every native source funnels through the same shape.
- **Walkthrough**: a `sealed class : EventArgs`.
  - Constructor `DeepLinkRouteEventArgs(string route)`: assigns the route.
  - `Route`: the app-relative route to navigate to (for example `/happening-now`).
- **Why it's built this way**: a small dedicated `EventArgs` type keeps the dispatcher's event strongly typed and lets the listener component read the route without casting, part of the single-funnel deep-link design ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: declared as the payload of `IDeepLinkDispatcher.RouteRequested` (`MMCA.Common.UI/Services/Capabilities/Navigation/IDeepLinkDispatcher.cs`), constructed inside [DeepLinkDispatcher](#deeplinkdispatcher)`.Publish` (`MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkDispatcher.cs`), and read by the `DeepLinkListener` component's handler (`MMCA.Common.UI/Components/Capabilities/DeepLinkListener.razor`).

### NullBarcodeScannerService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Media/NullBarcodeScannerService.cs` · Level 2 · class (sealed)

- **What it is**: the no-op camera scanner for [`IBarcodeScannerService`](#ibarcodescannerservice). Browsers have no shared camera-scanning primitive the framework can rely on, so web heads keep this default and simply hide the scan button, and the native override ships in `MMCA.Common.UI.Maui` as an opt-in.
- **Depends on**: [`IBarcodeScannerService`](#ibarcodescannerservice); BCL `Task`.
- **Concept introduced, the default that survives even on the capable host.** Most fallbacks in this unit are replaced automatically on the head that can do the job. This one is not: `UseMauiDeviceCapabilities` deliberately leaves it alone (no `IBarcodeScannerService` registration appears in `MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`), and a MAUI head keeps this null scanner until it separately calls `UseCommonBarcodeScanner` (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/HostingDependencyInjection.cs`), because pulling in the camera adapter also means shipping a camera permission declaration. "Unsupported" here therefore encodes two different situations behind one flag: the platform cannot scan, or the app chose not to.
  - `[Rubric §22, Responsive / Cross-Browser]` assesses graceful degradation across heads. The `IsSupported` flag is what lets one shared page render a scan button on a phone and omit it in a browser without host detection.
  - `[Rubric §11, Security]` assesses least-privilege posture. Keeping the camera adapter opt-in means the scanner never makes an app that does not scan request the camera. An app that never scans can still need that permission for photo capture through [`IMediaPickerService`](#imediapickerservice): Store's MAUI head declares it and never calls `UseCommonBarcodeScanner`.
- **Walkthrough**
  - `IsSupported`: constant `false`; components hide the affordance.
  - `EnsureCameraAccessAsync(CancellationToken)`: returns `Task.FromResult(false)` without prompting, so a caller that asks for access before scanning gets the same "no camera" answer as one that checked `IsSupported`.
  - `ScanAsync(CancellationToken)`: returns `Task.FromResult<string?>(null)`, ignoring the token. That is deliberate and pinned by a test: even a pre-cancelled token must come back as a plain `null` rather than an `OperationCanceledException`, because the contract is that the scan affordance is simply absent, not that a scan was interrupted.
  - `ScanContinuouslyAsync` is not declared here. The class inherits the interface's default method, whose first `ScanAsync` returns `null`, so the session ends at once and the callback never runs.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). A cancelled-token exception would force every caller into a `try`/`catch` for a case that is not an error, so the null result carries both "no camera" and "no scan happened" uniformly.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`), under its own explanatory comment; the opt-in native override is [`MauiBarcodeScannerService`](#mauibarcodescannerservice). Covered in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup), which pins the three members it declares: `IsSupported` false, `EnsureCameraAccessAsync` false, and `ScanAsync` null even on a cancelled token.

### NullMediaPickerService

> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Media` · `MMCA.Common.UI/Services/Capabilities/Media/NullMediaPickerService.cs` · Level 2 · class (sealed)

- **What it is** - the no-op default for [`IMediaPickerService`](#imediapickerservice) (avatar photo pick and capture). It reports the native picker unavailable and returns `null` from both operations, which for web heads means "render a plain `InputFile` instead," not a degraded experience.
- **Depends on** - implements [`IMediaPickerService`](#imediapickerservice); returns [`PickedMedia`](#pickedmedia)`?`. Same null-object shape as the siblings above.
- **Concept introduced - the affordance switch, not a degraded path.** Unlike geocoding, which simply vanishes when unsupported, media picking has a full web alternative: the browser's own file input. So `IsSupported == false` here does not mean "you cannot upload a photo," it means "do not draw the *native* picker button; draw the standard file input instead." The contract itself says so in as many words (`MMCA.Common.UI/Services/Capabilities/Media/IMediaPickerService.cs`), and the null default's only job is to signal that switch. Same [Rubric §2, Design Patterns] and [Rubric §1, SOLID] framing as [`NullGeocodingService`](#nullgeocodingservice); additionally [Rubric §18, UI Architecture], which assesses how cleanly presentation concerns are separated, is visible here because the choice between native picker and file input is driven by a resolved capability rather than by host-detection code inside the component.
- **Walkthrough** - `sealed class`. `IsSupported => false`. `PickPhotoAsync` and `CapturePhotoAsync` both return `Task.FromResult<PickedMedia?>(null)`. Returning `null` rather than an empty [`PickedMedia`](#pickedmedia) matters for ownership: [`PickedMedia`](#pickedmedia) is `IDisposable` and owns a `Stream` the caller must dispose after upload (`MMCA.Common.UI/Services/Capabilities/Media/IMediaPickerService.cs`), so a fallback that handed back an instance would be handing back a disposal obligation for nothing.
- **Why it's built this way** - [ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html) (managed file storage and avatars), cited directly in the class summary. Web avatar upload rides on the browser file input, so the native picker abstraction exists only to give MAUI heads a camera and photo-library flow; making the default inert keeps the shared avatar surface host-agnostic.
- **Where it's used** - registered by `AddDeviceCapabilityDefaults` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); overridden by [`MauiMediaPickerService`](#mauimediapickerservice) on native heads (`MMCA.Common.UI.Maui/DependencyInjection.cs`). ADC's profile page is the worked consumer: it injects the contract (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/Pages/Users/Profile/Profile.razor.cs`), routes its pick and capture actions through it, and gates the native buttons on `MediaPicker.IsSupported`, falling through to the shared [`FilePickerButton`](group-15-common-ui-framework.md#filepickerbutton) (which wraps an `InputFile`) when the default is resolved (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/Pages/Users/Profile/Profile.razor`). Store's product detail page reads the same flag to show its "Take photo" action. Web and Server heads keep this default.

### IDeepLinkDispatcher
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Navigation` · `MMCA.Common.UI/Services/Capabilities/Navigation/IDeepLinkDispatcher.cs` · Level 2 · interface

- **What it is**: the single funnel between native navigation sources (notification taps, home-screen app actions, app links, QR scans) and Blazor routing. Native code publishes an app-relative route; the shared `DeepLinkListener` component either receives it live or drains it from a pending buffer after a cold start.
- **Depends on**: [DeepLinkRouteEventArgs](#deeplinkrouteeventargs), the event payload; `System.EventHandler<T>` otherwise.
- **Concept introduced**: the **live-event-or-buffered-cold-start** handoff, the interesting mechanic of the deep-link design. When a listener is attached the route is raised live through `RouteRequested`; when the app was cold-started by the tap and no listener exists yet, the route is buffered last-write-wins with capacity one for `TryConsumePending` to drain after first render. One interface covers both the warm and the cold navigation case.
  - `[Rubric §25, Navigation & IA]` §25 assesses coherent, deep-linkable navigation. Every native entry point converges on this one contract, so routing behaves identically whether the app was already open or was launched by the link.
  - `[Rubric §19, State Management]` §19 assesses where transient state lives. The pending route is a single-slot buffer owned by the dispatcher, a deliberately tiny piece of cross-render state rather than app-wide state.
- **Walkthrough**: three members.
  - `RouteRequested`: raised when a route is requested while a listener is attached; the contract documents that it runs on the publisher's thread, which is why the listener marshals onto the renderer.
  - `Publish(string)`: publishes a route request; with no listener attached the route is buffered, last-write-wins, capacity one.
  - `TryConsumePending(out string?)`: atomically takes the buffered pending route, if any.
- **Why it's built this way**: cold-start taps arrive before Blazor has rendered a listener, so a buffer is required to avoid dropping the launch route, and a single funnel keeps every native source consistent ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: implemented by [DeepLinkDispatcher](#deeplinkdispatcher) and consumed by the `DeepLinkListener` component, which subscribes and drains the buffer on first render (`MMCA.Common.UI/Components/Capabilities/DeepLinkListener.razor`) and unsubscribes on dispose. Native publishers resolve it from the MAUI root service provider: the notification-tap bridge (`MMCA.Common.UI.Maui/DeviceCapabilitiesInitializer.cs`), `PlatformDeepLinks` for app links (`MMCA.Common.UI.Maui/Capabilities/Navigation/PlatformDeepLinks.cs`), and ADC's home-screen action handler (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`). [LocalNotificationRequest](#localnotificationrequest)`.DeepLinkRoute` is the route a notification tap publishes.

### DeepLinkDispatcher
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Navigation` · `MMCA.Common.UI/Services/Capabilities/Navigation/DeepLinkDispatcher.cs` · Level 3 · class

- **What it is**: the default [IDeepLinkDispatcher](#ideeplinkdispatcher). It hands a route to exactly one listener, the most recently attached one still subscribed, or, with none attached, buffers the most recent route (capacity one) so a cold-start tap survives until the Blazor router renders. It also drops a repeat of the same route inside a two-second `DuplicateWindow`, and `Publish` rejects any route that is not app-relative before it does any of that. A static `TryComposeRoute` lets a platform head build that route from a link's encoded parts and drop a hostile one without throwing. Registered as a singleton so native callers can resolve it from the MAUI root provider.
- **Depends on**: [IDeepLinkDispatcher](#ideeplinkdispatcher), the contract it implements, and [DeepLinkRouteEventArgs](#deeplinkrouteeventargs), what it raises; the BCL `System.Threading.Lock` type for its gate and `TimeProvider` for the duplicate window.
- **Concept introduced**: **choosing the listener inside the lock**, and with it the modern `System.Threading.Lock` and an event with explicit accessors. The obvious implementation snapshots `RouteRequested` into a local, then takes a lock only to write the buffer. The source rejects that explicitly, and the comment records the interleaving it loses: `Publish` sees no listener, the listener then subscribes, the listener drains an empty buffer, and only afterwards does `Publish` write into a buffer nobody will read again, so the route is dropped. That race is real on a native head, where the callback thread and the first render are genuinely concurrent (the warm-boot deep link). Doing the duplicate check, the raise-or-buffer decision and the buffer write as one step under the same gate leaves only two orders: either the subscription was visible and the event fires, or it was not and the buffer write completes before the lock releases, so the listener's `TryConsumePending`, which must take the same lock, finds the route. The invoke itself still happens outside the lock because a listener that navigates on that callback must not run under it. The event is not a plain multicast delegate: its `add` and `remove` accessors keep an ordered `_listeners` list under the same gate, so `Publish` can invoke only the newest entry. The type summary records why: a multicast event fanned one QR scan out to every `DeepLinkListener` in the task (a recreated activity, or a Custom Tab returning into the app, leaves a second WebView), so one scan became two sponsor-visit posts and the second answered "already visited" on a first visit (A-27).
  - `[Rubric §19, State Management]` §19 assesses safe transient state. The single-slot `_pendingRoute` is read and cleared atomically in `TryConsumePending`, so a buffered route is handed out at most once (a newer route published before the drain replaces it); `_lastRoute` and `_lastRouteAt` are written under the same gate, so a launch intent republished on activity recreation within `DuplicateWindow` is dropped rather than navigated twice.
  - `[Rubric §12, Performance & Scalability]` §12 assesses lock discipline. The critical section is a clock read, a few field reads and assignments, and a list index; the listener invocation, which can trigger navigation and a render, is deliberately outside it.
  - `[Rubric §15, Best Practices & Code Quality]` §15 assesses whether non-obvious code explains itself. The ten-line comment above the lock states the exact dropped-route interleaving, and the type summary names the A-27 double-delivery incident behind the one-listener and one-delivery rules, which is the kind of reasoning that is otherwise lost the first time someone "simplifies" the method.
  - `[Rubric §11, Security]` §11 assesses input validation at a trust boundary. `IsAppRelativeRoute` is the SEC-Common-88 / SEC-ADC-65 fix: an exported Android activity is reachable by an explicit intent from any app on the device, which is not reliably held to the manifest filter's scheme and host constraints, so a hostile caller could hand `Publish` a route like `//attacker.example/p` that resolves protocol-relative against the WebView base and leaves the app origin. The check is on the route's shape only (a single leading slash, no backslash, no control character, no scheme), never on the originating host, because a legitimate deep link (a home-screen widget) may have a placeholder host. A shape violation makes `Publish` throw `ArgumentException` instead of forwarding the route to navigation. `TryComposeRoute` adds a second check on the path once percent-decoded (`IsSafeOnceDecoded`), because the router decodes before it matches: an encoded control character (`%00` raised the unhandled-error bar on MAUI and left every later deep link dead), an encoded backslash, an encoded slash that makes the path protocol-relative (`/%2F...`) or a `..` segment is dropped, while the route that is published stays encoded.
- **Walkthrough**: the duplicate window and fields, the two constructors, the event, static validation helpers, then two instance methods.
  - `DuplicateWindow`: `internal static readonly`, two seconds; short enough that a deliberate rescan of the same code still navigates, long enough to cover an activity recreation.
  - `_timeProvider`, `_gate` (a `Lock` instance, the typed C# 13 lock rather than locking on a plain `object`), `_listeners` (the ordered subscription list), `_pendingRoute` (the single-slot buffer), and `_lastRoute` / `_lastRouteAt` (the last published route and when, starting at `DateTimeOffset.MinValue`).
  - Constructors: the parameterless one chains to `TimeProvider.System`; the other takes a `TimeProvider` and throws `ArgumentNullException` on null. The registration is by implementation type, so the container must pick a constructor whether or not the host registers a `TimeProvider`, which `DeepLinkDispatcherTests.Registration_ResolvesWithOrWithoutARegisteredClock` pins (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/DeepLinkDispatcherTests.cs`).
  - `RouteRequested` event: `add` ignores null, then under the gate removes and re-appends the handler so a re-subscribing listener moves to the end; `remove` ignores null and removes it under the gate.
  - `IsAppRelativeRoute([NotNullWhen(true)] string?)`: `false` for null or whitespace; `false` for any backslash or control character; `false` when `StartsWithScheme` matches; otherwise `true` only when the route starts with exactly one `/` followed by a non-slash character. The `[NotNullWhen(true)]` annotation tells the compiler's flow analysis that a `true` result proves the route non-null, so a caller can guard with this check and pass the value straight to `Publish` with no separate null test.
  - `TryComposeRoute(string?, string?, string?, [NotNullWhen(true)] out string?)`: the head-facing entry point. It joins the encoded path, `?` plus the encoded query when present, and `#` plus the encoded fragment when present, dropping the link's scheme and host, so the path is the route. It answers the route only when the path is non-null, the joined value passes `IsAppRelativeRoute`, and the path passes `IsSafeOnceDecoded`. The parts stay encoded so a `%3F` or `%23` in the path cannot turn into a query or a fragment, and the fragment is kept because a guest-order or confirm-email token rides in it.
  - `IsSafeOnceDecoded(string)` (private): `Uri.UnescapeDataString` the path, then reject a backslash or control character, a `//` opening and any `..` segment.
  - `StartsWithScheme(string)`: a private RFC 3986 scheme check, `ALPHA *( ALPHA / DIGIT / "+" / "-" / "." ) ":"`, used only by `IsAppRelativeRoute`.
  - `Publish(string)`: validates non-null/whitespace with `ArgumentException.ThrowIfNullOrWhiteSpace`, then throws `ArgumentException` when `IsAppRelativeRoute` rejects the route. Inside `lock (_gate)` it reads the clock and returns silently when the route ordinally equals `_lastRoute` and less than `DuplicateWindow` has elapsed, otherwise records the route and time; with no listener it stores the route and returns while still holding the gate, and otherwise takes the newest listener, `_listeners[^1]`. It invokes that one listener outside the lock with a new [DeepLinkRouteEventArgs](#deeplinkrouteeventargs). A buffered route also counts as the last route, so a repeat inside the window is dropped rather than overwriting the buffer.
  - `TryConsumePending(out string?)`: takes and clears the pending route under the lock and returns whether one was present.
- **Why it's built this way**: native taps can arrive on any thread and either before or after the listener attaches, so the dispatcher must be both thread-safe and cold-start-safe. A singleton with a locked single-slot buffer is the minimal design that satisfies both ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). One route is one navigation: delivering to the newest listener only and suppressing a same-route repeat inside the window keep a recreated activity or a second WebView from turning one scan into two side effects (A-27). The route-shape check sits in `Publish` rather than at each platform head because that is the one boundary every untrusted platform callback crosses (SEC-Common-88 / SEC-ADC-65); `TryComposeRoute` asks the same question up front so a native callback can drop a hostile link silently instead of throwing.
- **Where it's used**: registered as the singleton [IDeepLinkDispatcher](#ideeplinkdispatcher) in `AddDeviceCapabilityDefaults` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); published into by the MAUI notification-tap bridge (`MMCA.Common.UI.Maui/DeviceCapabilitiesInitializer.cs`, through [NotificationTapRoute](#notificationtaproute), which applies `TryComposeRoute` first and logs a dropped route), by ADC's home-screen action handler (`HandleAppAction` in `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`), and by `PlatformDeepLinks` in UI.Maui, which calls `TryComposeRoute` on an Android intent's or an iOS `NSUrlComponents`' encoded parts and publishes only on success (`MMCA.Common.UI.Maui/Capabilities/Navigation/PlatformDeepLinks.cs`); the ADC and Store Android and iOS heads hand their links to `PlatformDeepLinks` (for ADC, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs`; on iOS the scene delegate, for a cold launch and a running app, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/iOS/SceneDelegate.cs`); consumed by the `DeepLinkListener` component; exercised by `DeepLinkDispatcherTests` (most of its duplicate-window cases run on a `FakeTimeProvider`), `DeepLinkRouteShapeTests`, `DeepLinkDecodedPathTests`, and `DeepLinkListenerTests` (see the [test rollup](group-29-testing-infrastructure.md#per-project-test-rollup)).

### LocalNotificationRequest
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Notifications` · `MMCA.Common.UI/Services/Capabilities/Notifications/LocalNotificationRequest.cs` · Level 0 · record

- **What it is**: the framework-owned value type describing one scheduled local (on-device) notification, the payload passed to [ILocalNotificationService](#ilocalnotificationservice). It plays the same role for notifications that [GeoPoint](#geopoint), [PickedMedia](#pickedmedia), and [PushDeviceToken](#pushdevicetoken) play for their capabilities: it keeps a platform type out of the shared contract.
- **Depends on**: nothing first-party; positional parameters of `int`, `string`, and `System.DateTimeOffset` only.
- **Concept introduced**: the **stable-id-as-idempotency-key** convention for on-device scheduling. The `Id` must be stable per logical subject (a hash of a session id, for example) so that rescheduling replaces rather than duplicates the pending entry. It is the local, offline analogue of the server-side idempotency key.
  - `[Rubric §9, API & Contract Design]` §9 assesses well-shaped contracts. This is a small, documented `sealed record` whose XML comments pin the meaning of every field: id stability, past-dated delivery being ignored, the optional deep-link route.
- **Walkthrough**: a single positional `sealed record` with five members.
  - `Id` (documented): the stable platform notification id; scheduling the same id replaces the pending entry.
  - `Title` / `Body` (documented): already localized by the caller, the record does no i18n itself.
  - `DeliverAt` (documented): absolute delivery time; requests in the past are ignored.
  - `DeepLinkRoute` (documented): an optional app-relative route (for example `/conference/sessions/42`) published to [IDeepLinkDispatcher](#ideeplinkdispatcher) when the user taps the notification, which is how a reminder wires back into Blazor routing. The native head refuses a route that is not app-relative when the notification is scheduled.
- **Why it's built this way**: a `record` gives value equality and immutability for free, and keeping it in the shared UI layer means the notification-scheduling contract never references a platform notification builder ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: the parameter of `ILocalNotificationService.ScheduleAsync` (`MMCA.Common.UI/Services/Capabilities/Notifications/ILocalNotificationService.cs`); [MauiLocalNotificationService](#mauilocalnotificationservice) translates it into a native scheduled notification.
- **Caveats / not-in-source**: the record validates nothing itself; both documented rules live in the platform implementation (`MMCA.Common.UI.Maui/Capabilities/Notifications/MauiLocalNotificationService.cs`). On MAUI, `ScheduleAsync` first throws `ArgumentException` for a `DeepLinkRoute` that is set but not safe to publish ([NotificationTapRoute](#notificationtaproute)`.EnsureSchedulable`), then returns early for any `DeliverAt` at or before now.

### PushDeviceToken
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Notifications` · `MMCA.Common.UI/Services/Capabilities/Notifications/IPushDeviceTokenProvider.cs` · Level 0 · record

- **What it is**: a platform push handle, the wire platform value plus the device token, returned by [IPushDeviceTokenProvider](#ipushdevicetokenprovider). It is the framework-owned value type that keeps FCM and APNs specifics out of the shared registration pipeline.
- **Depends on**: nothing first-party; two `string` positional parameters.
- **Concept introduced**: nothing new structurally, it is one more shared-UI value record like [GeoPoint](#geopoint) and [LocalNotificationRequest](#localnotificationrequest). What is worth noting is the deliberately narrow wire vocabulary: `Platform` is documented as one of `fcmv1` or `apns`, so the whole push path speaks two stable string values rather than a platform enum that would have to be versioned across the wire.
  - `[Rubric §9, API & Contract Design]` §9 assesses contract clarity. The record pins the two-field push handle shape and documents the exact meaning of each field.
- **Walkthrough**: a two-field `sealed record`.
  - `Platform` (documented): the wire platform value, `fcmv1` or `apns`.
  - `Token` (documented): the FCM registration token or the APNs device token.
- **Why it's built this way**: modeling the handle as a shared record means the shared contracts and [MauiPushRegistrationService](#mauipushregistrationservice) never reference a Firebase or APNs type; the providers that mint the handle ship in `MMCA.Common.UI.Maui` behind an opt-in call, and the credentials stay with the app ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)).
- **Where it's used**: the return type of `IPushDeviceTokenProvider.GetTokenAsync`; [MauiPushRegistrationService](#mauipushregistrationservice) forwards it to the backend.

### IPushRegistrationService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Notifications` · `MMCA.Common.UI/Services/Capabilities/Notifications/IPushRegistrationService.cs` · Level 0 · interface

- **What it is**: client-side orchestration of native push device registration: obtains the platform
  token from [`IPushDeviceTokenProvider`](#ipushdevicetokenprovider) and syncs it to the server's
  Devices endpoint.
- **Depends on**: [`IPushDeviceTokenProvider`](#ipushdevicetokenprovider) (named by the doc comment as
  the token source the implementations wrap).
- **Concept, native push registration lifecycle.** `[Rubric §6, CQRS & Event-Driven]` (the push channel
  is a delivery leg for notifications) and `[Rubric §18, UI Architecture]`. This is the client leg of
  native push delivery ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)): the doc comment asks hosts to call `RegisterAsync` after sign-in and on resume, and
  `UnregisterAsync` *before* sign-out clears the tokens, because the delete call is authenticated. The shared
  callers register at app start and on each authenticated auth-state change; nothing in source calls it on resume. The default implementation is a no-op on web heads.
- **Walkthrough**
  - `IsSupported`: whether this head can register for native push at
    all (native heads only).
  - `RegisterAsync(CancellationToken = default)`: registers or
    refreshes this device's installation; best-effort and safe to call repeatedly; returns `false` when
    no platform token is available (unsupported head, missing credentials, a platform timeout) or the
    sync failed. The doc comment also lists a denied permission, but neither shipped token provider
    treats a denial as a missing token.
  - `UnregisterAsync(CancellationToken = default)`: removes the
    installation, best-effort, called while still authenticated.
- **Why it's built this way**: ordering `UnregisterAsync` before token clearing is load-bearing: the
  server delete call is authenticated, so it must run while the credentials still exist; the
  idempotent, safe-to-repeat `RegisterAsync` tolerates a call on every auth-state change and on every FCM token
  rotation ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)).
- **Where it's used**: implemented by [`MauiPushRegistrationService`](#mauipushregistrationservice)
  (over [`IPushDeviceTokenProvider`](#ipushdevicetokenprovider)) and the no-op
  [`NullPushRegistrationService`](#nullpushregistrationservice). Both this contract and its token
  provider default to inert (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`), and
  the comment above them records the split: `MMCA.Common.UI.Maui` overrides the registration service
  while the app overrides the token provider once real FCM/APNs credentials exist, so until then even
  native heads stay registered-but-tokenless. `RegisterAsync` is called by the invisible
  `PushRegistrationListener` component (`MMCA.Common.UI/Components/Capabilities/PushRegistrationListener.razor`),
  which a head opts into through its layout components (ADC's MAUI head does, Store's does not), and by
  `MauiFirebaseMessagingService` when FCM rotates the token. `UnregisterAsync` is called by
  [`AuthUIService`](group-15-common-ui-framework.md#authuiservice) on logout and on revoke-all-sessions, and by
  [`DeleteMyAccountButton`](group-15-common-ui-framework.md#deletemyaccountbutton) before it deletes the account
  (it registers again only when the deletion is known to have failed, not when the outcome is unknown) ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)).

### AppSnapshotProtection

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Auth` · `MMCA.Common.UI.Maui/Capabilities/Auth/AppSnapshotProtection.cs` · Level 1 · class (internal, static)

- **What it is**: the MAUI head's app-switcher snapshot guard. While app lock is enabled (the `AppLockEnabled` key on [DevicePreferenceKeys](#devicepreferencekeys)), Android marks the activity window secure (`FLAG_SECURE`: a blank recents thumbnail and no screenshots or screen recording of the app), iOS and Mac Catalyst cover the window with an opaque view when it resigns active and remove it when it becomes active again, and Windows does nothing because it has no switcher snapshot to protect. With app lock off nothing is changed.
- **Depends on**: [IDevicePreferences](#idevicepreferences) and [DevicePreferenceKeys](#devicepreferencekeys) for the stored opt-in; MAUI `Window`, `MainThread` and `Platform.CurrentActivity`; per-platform SDKs behind compilation symbols (Android `Activity` and `WindowManagerFlags.Secure`; UIKit `UIWindow`, `UIView` and `UIColor`).
- **Concept introduced**: *the app lock reaches the OS snapshot*. The app-lock overlay ([BiometricGate](group-15-common-ui-framework.md#biometricgate), over [MauiBiometricAuthenticator](#mauibiometricauthenticator)) protects the live session, but the OS pictures the last screen when the app leaves the foreground and shows that picture in the app switcher without asking the app. This class closes that channel for the users who opted into a lock, with one process-wide flag and two window lifecycle hooks, partitioned by `#if` the same way the authenticator is.
  - `[Rubric §11, Security]` and `[Rubric §26, Front-End Security]` assess whether sensitive client-side content leaks through channels outside the app's own UI. The switcher snapshot is such a channel, and the guard follows the user's own app lock opt-in rather than a build-time switch.
- **Walkthrough**
  - State: a `volatile bool _enabled` behind the read-only `IsEnabled`, the value as last read or written. On iOS and Mac Catalyst a `CoverTag` constant identifies the cover view among the window's subviews.
  - `InitializeAsync(IDevicePreferences)`: reads `AppLockEnabled` once with a `false` default and passes it to `SetEnabled`. Any exception is swallowed and the state left as it was, the same reading the biometric gate applies: an unreadable preference means nothing says app lock is on.
  - `SetEnabled(bool)`: stores the flag and, on Android only, re-applies the secure flag to the current activity on the main thread.
  - Android `OnActivated` and `OnDeactivated`: both re-apply the flag to the window's activity, falling back to `Platform.CurrentActivity`. `ApplySecureFlag` adds `WindowManagerFlags.Secure` when enabled and clears it otherwise, so turning the lock off also lifts the screenshot restriction.
  - iOS and Mac Catalyst: `OnActivated` removes the cover. `OnDeactivated` returns early when the lock is off or the platform view is not a `UIWindow`, removes any stale cover, then adds a full-bounds, opaque `UIView` tagged `CoverTag`, painted `SystemBackground` and auto-resizing with the window. `RemoveCover` loops on `ViewWithTag` so every cover is detached and disposed.
  - Every other head, Windows included: both hooks only null-guard the window.
- **Why it's built this way**: the OS takes its snapshot right after the window resigns active, so the cover and the flag must already hold at `Deactivated`. Re-applying the Android flag on both transitions and on every preference write keeps the window in step with the stored setting without a restart. Keeping the state in one static class lets the preference store and the window hookup share a single value without either depending on the other.
- **Where it's used**: `AttachMmcaAppLifecycle` on [WindowLifecycleExtensions](#windowlifecycleextensions) starts `InitializeAsync` without awaiting it when an [IDevicePreferences](#idevicepreferences) is registered, then wires `Window.Activated` and `Window.Deactivated` to the two hooks (`MMCA.Common.UI.Maui/WindowLifecycleExtensions.cs`). [MauiDevicePreferences](#mauidevicepreferences) calls `SetEnabled` whenever the `AppLockEnabled` key is written (`MMCA.Common.UI.Maui/Capabilities/DeviceStorage/MauiDevicePreferences.cs`) or removed, so turning app lock on takes effect before the next trip to the background.
- **Caveats / not-in-source**: the class is `internal`, so a head reaches it only through `AttachMmcaAppLifecycle` and the preference store, never directly. How each OS version times its snapshot, and which capture paths honor `FLAG_SECURE`, are platform behavior and not determinable from source.

### ILocalNotificationService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Notifications` · `MMCA.Common.UI/Services/Capabilities/Notifications/ILocalNotificationService.cs` · Level 1 · interface

- **What it is**: schedules on-device notifications (session reminders) with no backend involvement. It consumes [LocalNotificationRequest](#localnotificationrequest) and is a native-only capability.
- **Depends on**: [LocalNotificationRequest](#localnotificationrequest), its schedule payload; `System.Threading.CancellationToken` and `IReadOnlyCollection<int>` otherwise.
- **Concept introduced**: the **own-the-permission-flow, never-throw-on-denial** discipline, made explicit here. Implementations own the platform permission flow (Android 13+ `POST_NOTIFICATIONS`, iOS notification authorization) and never throw on denial: scheduling simply becomes a no-op until permission is granted. This is distinct from the pure `IsSupported` gate, because a supported platform can still be un-permissioned, and the contract makes that state safe.
  - `[Rubric §26, Front-End Security]` §26 assesses permission-gated features. Notification permission is requested explicitly and its absence degrades to a silent no-op.
  - `[Rubric §24, Forms / Validation / UX Safety]` §24 assesses safe state transitions. Rescheduling by stable id (replace, not duplicate) prevents notification spam from repeated schedules.
- **Walkthrough**: five members.
  - `IsSupported`: whether this platform can schedule local notifications.
  - `RequestPermissionAsync(CancellationToken)`: ensures permission, prompting if the platform requires consent and it is undecided, and returns whether notifications are currently permitted.
  - `ScheduleAsync(LocalNotificationRequest, CancellationToken)`: schedules, or replaces by id, a pending notification; a no-op without permission. The MAUI implementation also throws `ArgumentException` when the request carries a deep-link route that is not safe to publish, so a caller bug surfaces at scheduling time.
  - `CancelAsync(IReadOnlyCollection<int>, CancellationToken)`: cancels pending notifications by id; unknown ids are ignored.
  - `CancelAllAsync(CancellationToken)`: cancels every pending notification scheduled by this app.
- **Why it's built this way**: on-device reminders need no server, so they are a pure native capability behind a platform-free interface with an inert default for web and server heads ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: registered with the [NullLocalNotificationService](#nulllocalnotificationservice) default (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); [MauiLocalNotificationService](#mauilocalnotificationservice) implements real scheduling. The route from a tapped notification flows into [IDeepLinkDispatcher](#ideeplinkdispatcher) via the request's `DeepLinkRoute`, published by the package bootstrap (`MMCA.Common.UI.Maui/DeviceCapabilitiesInitializer.cs`) rather than by the service itself. Consumers are ADC's [SessionReminderCoordinator](group-22-engagement-module.md#sessionremindercoordinator), which schedules the session reminders, and `FcmPushDeviceTokenProvider`, which calls `RequestPermissionAsync` for the Android notification permission.

### IPushDeviceTokenProvider
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Notifications` · `MMCA.Common.UI/Services/Capabilities/Notifications/IPushDeviceTokenProvider.cs` · Level 1 · interface

- **What it is**: supplies the platform push handle for this device, returning [PushDeviceToken](#pushdevicetoken) or `null`. Apps plug in their credentialed implementation: a Firebase messaging token on Android, an APNs device token on iOS. Implementations never throw.
- **Depends on**: [PushDeviceToken](#pushdevicetoken), its return shape; `System.Threading.CancellationToken`.
- **Concept introduced**: the **inert-until-credentialed** default, plus an **interactive/non-interactive split**. The out-of-box default returns `null`, which keeps the whole registration pipeline inert until real push credentials exist. Even a native MAUI head stays registered-but-tokenless until the app supplies a credentialed provider, which is stated again at the registration site (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`), so no half-wired push path ships by accident. The contract also separates the step that may show a system dialog from the step that must finish promptly, so the registration lock never waits on a person: the registration service calls the permission request outside its lock with no time bound, and the token read inside it, which implementations bound with their own timeout.
  - `[Rubric §26, Front-End Security]` §26 assesses credential handling. Push credentials are an app-owned edge concern; the framework contract carries no keys and stays inert without them.
- **Walkthrough**: two members.
  - `RequestPermissionAsync(CancellationToken)`: asks the platform for notification permission when the provider is enabled and needs it. It is interactive (it may show a system dialog), so it is deliberately not time-bounded; a denial does not block registration, and it never throws.
  - `GetTokenAsync(CancellationToken)`: the current platform token, or `null` when unavailable. It is non-interactive and bounded: an implementation that waits on the platform gives up after its own timeout.
- **Why it's built this way**: separating the token provider (app-owned, credentialed) from the registration service (framework-owned) means the framework ships a complete push pipeline that stays dormant until an app drops in real FCM or APNs credentials ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)). Splitting permission from token keeps a user still reading the permission dialog from holding the registration lock that sign-out also takes (`MMCA.Common.UI.Maui/Capabilities/Notifications/MauiPushRegistrationService.cs`): [MauiPushRegistrationService](#mauipushregistrationservice) awaits `RequestPermissionAsync` before it enters the lock and calls `GetTokenAsync` inside it. The shipped providers bound that inner wait at 10 seconds each (`MMCA.Common.UI.Maui/Capabilities/Notifications/FcmPushDeviceTokenProvider.cs`, `MMCA.Common.UI.Maui/Capabilities/Notifications/ApnsPushDeviceTokenProvider.cs`).
- **Where it's used**: registered with the [NullPushDeviceTokenProvider](#nullpushdevicetokenprovider) default (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); the `MMCA.Common.UI.Maui` package ships FCM and APNs providers an app can opt into through `AddMauiPushDeviceTokenProvider()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), and [IPushRegistrationService](#ipushregistrationservice) forwards the token to the backend.

### MauiAccessibilityAnnouncer

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Accessibility` · `MMCA.Common.UI.Maui/Capabilities/Accessibility/MauiAccessibilityAnnouncer.cs` · Level 1 · class (sealed)

- **What it is**: the MAUI-native adapter for [IAccessibilityAnnouncer](#iaccessibilityannouncer), pushing a spoken announcement to the platform screen reader (TalkBack, VoiceOver, Narrator) through `SemanticScreenReader.Default`.
- **Depends on**: [IAccessibilityAnnouncer](#iaccessibilityannouncer) (the contract it implements); MAUI Essentials `SemanticScreenReader`; BCL `Task`, `Exception` and `OperationCanceledException`.
- **Concept introduced**: this is the simplest of the MAUI adapters, so the shared shape is worth stating here. Each adapter implements one narrow capability interface (defined under `MMCA.Common.UI.Services.Capabilities`, so shared components can depend on it from any head), wraps the platform API behind it, and is selected at DI composition time for the native head only. The adapter never asks whether it runs on a web or a native head: the container already answered that question.
  - `[Rubric §21, Accessibility]` §21 assesses whether non-visual users receive the same information sighted users get. This adapter routes announcements through the OS assistive layer rather than a visual-only toast, and is a deliberate silent no-op when no screen-reader integration exists.
  - `[Rubric §2, Design Patterns]` §2 assesses deliberate pattern use. Adapter plus Null Object is the pairing repeated across this entire capability family: a real platform adapter on the native head, and an inert or neutral default on any head that registers no adapter of its own (browser heads override ten of the contracts).
- **Walkthrough**: one member. `AnnounceAsync(string message, CancellationToken cancellationToken = default)` calls the synchronous `SemanticScreenReader.Default.Announce(message)`, catches every exception except `OperationCanceledException` (`catch (Exception ex) when (ex is not OperationCanceledException)`) and drops the announcement, whether the platform has no screen-reader integration or hit any other platform fault, and returns `Task.CompletedTask`. The platform API is fire-and-forget and synchronous, so the async signature is satisfied with an already-completed task rather than an offloaded call.
- **Why it's built this way**: an announcement is an assistive extra, so the adapter drops it rather than fail the caller over it. Swallowing every platform fault keeps call sites unconditional, so no component ever has to ask whether a screen reader is present before describing a change; only cancellation is left to propagate. Returning a completed task avoids a needless thread hop for what is a synchronous OS call.
- **Where it's used**: registered as a singleton `IAccessibilityAnnouncer` by `AddMauiDeviceCapabilities` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), which the head reaches through `UseMauiDeviceCapabilities` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`). Its siblings on the other heads are [BrowserAccessibilityAnnouncer](#browseraccessibilityannouncer) and the TryAdd default [NullAccessibilityAnnouncer](#nullaccessibilityannouncer) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); consumers are ADC's [LiveEventListener](group-22-engagement-module.md#liveeventlistener) (a poll opened) and Store's cart drawer (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Components/ShoppingCarts/CartDrawer.razor.cs`, an item added or a quantity changed).

### MauiBatteryStatusService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.DeviceStatus` · `MMCA.Common.UI.Maui/Capabilities/DeviceStatus/MauiBatteryStatusService.cs` · Level 1 · class (sealed partial, `IDisposable`)

- **What it is**: the MAUI adapter for [IBatteryStatusService](#ibatterystatusservice), reporting the OS energy-saver state and re-raising the platform's change event over `Battery.Default`.
- **Depends on**: [IBatteryStatusService](#ibatterystatusservice); MAUI Essentials `Battery`, `EnergySaverStatus` and `EnergySaverStatusChangedEventArgs`; BCL `IDisposable` and `EventHandler`.
- **Concept introduced**: the property-plus-change-event capability shape meets a subscription-lifetime concern. This is a singleton that hooks a *static* platform event in its constructor, so it must unhook in `Dispose` or it pins itself for the life of the process.
  - `[Rubric §12, Performance & Scalability]` and `[Rubric §23, Front-End Performance]` both assess whether the client adapts its workload to device constraints. Exposing the energy-saver flag lets a live feature decline to auto-join a real-time channel when the OS says the device is conserving power.
- **Walkthrough**
  - The constructor subscribes `OnEnergySaverStatusChanged` to `Battery.Default.EnergySaverStatusChanged`, so the instance observes transitions for its whole lifetime.
  - `EnergySaverChanged`: the contract's argument-free event, re-raised from the platform handler.
  - `IsEnergySaverOn`: reads `Battery.Default.EnergySaverStatus == EnergySaverStatus.On` on every access, so callers read the live value instead of trusting stale event args.
  - `Dispose()`: unsubscribes from the platform event.
  - `OnEnergySaverStatusChanged(...)`: forwards the platform notification as `EnergySaverChanged` with `EventArgs.Empty`.
- **Why it's built this way**: subscribe-in-constructor and unsubscribe-in-`Dispose` is the correct lifetime for a DI singleton holding a handler on a process-lifetime static. Re-reading the property rather than caching the args keeps one source of truth for the current state, which matters because a subscriber may handle the event after another transition has already occurred.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities` (`MMCA.Common.UI.Maui/DependencyInjection.cs`); its fallback sibling is [NullBatteryStatusService](#nullbatterystatusservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). The one consumer is ADC's [LiveEventListener](group-22-engagement-module.md#liveeventlistener): with the energy saver on it skips the live-channel auto-join and offers a "join anyway" toast action. It reads the property only; nothing in source subscribes to `EnergySaverChanged`.

### MauiBiometricAuthenticator

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Auth` · `MMCA.Common.UI.Maui/Capabilities/Auth/MauiBiometricAuthenticator.cs` · Level 1 · class (sealed)

- **What it is**: the platform-direct adapter for [IBiometricAuthenticator](#ibiometricauthenticator) ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)), driving the AndroidX `BiometricPrompt` on Android (a STRONG-class biometric or the device credential), `LAContext` on iOS and Mac Catalyst, and reporting unavailable on Windows.
- **Depends on**: [IBiometricAuthenticator](#ibiometricauthenticator); per-platform SDKs behind compilation symbols (AndroidX `BiometricManager`, `BiometricPrompt` and `FragmentActivity`; `LocalAuthentication.LAContext`); BCL `TaskCompletionSource<T>` and MAUI `MainThread`.
- **Concept introduced**: *fail-closed boolean auth gating implemented with `#if` partitioning*. Unlike most adapters here, this class is not one implementation over a cross-platform Essentials API: the whole body is split three ways so each head compiles only its own SDK. The contract stays two methods regardless.
  - `[Rubric §11, Security]` and `[Rubric §26, Front-End Security]` assess whether client-side auth degrades safely. Every negative outcome (cancel, lockout, error, a platform exception, an unsupported head) collapses to `false`, so callers fall back to credential login and never to a weaker path.
  - `[Rubric §22, Responsive/Cross-Browser]` in its device-platform sense: the compile-time partition is what keeps a Windows build from referencing AndroidX types at all.
- **Walkthrough**
  - Android: `StrongBiometric` is the `BiometricStrong` (Class 3) authenticator and `StrongBiometricOrDeviceCredential` adds `DeviceCredential` to it. `AllowedAuthenticators` returns the combination everywhere except Android 9 and 10 (API 28 and 29), which cannot combine the strong class with the device credential in one prompt and so get the strong class alone. A Class 2 sensor (most camera face unlock) never unlocks, while a device PIN or pattern satisfies the prompt on the other versions. `IsAvailableAsync` maps `BiometricManager.CanAuthenticate` against those authenticators to `BiometricSuccess`, and fails closed: any exception other than `OperationCanceledException` reads as unavailable, so the caller keeps credential login. `AuthenticateAsync` requires the current activity to be a `FragmentActivity` and returns `false` otherwise, builds a `TaskCompletionSource<bool>` with `RunContinuationsAsynchronously`, and awaits the private `ShowPromptAsync` inside a `try` whose `catch (Exception ex) when (ex is not OperationCanceledException)` returns `false`, so a prompt that could not be shown is a declined unlock rather than an unhandled error on the lock screen. Cancellation is then registered to resolve `false` before awaiting the completion. `ShowPromptAsync` runs on the main thread: it resolves the main executor, resolving `false` if it is null, then builds a `BiometricPrompt` titled with `reason` and restricted to the same authenticators. When only the strong class is allowed, the builder gets the platform "Cancel" string as its negative button, because without the device credential the prompt needs its own way out (the builder throws otherwise) and dismissing it is a declined unlock; the prompt is then shown. The nested `AuthenticationCallback` sets `true` on success and `false` on error, and deliberately does **not** complete on `OnAuthenticationFailed`, because a single bad attempt leaves the prompt up.
  - iOS and Mac Catalyst: both methods create a `using` `LAContext` and work against `LAPolicy.DeviceOwnerAuthentication` (Face ID or Touch ID with passcode fallback). `IsAvailableAsync` returns `CanEvaluatePolicy`; `AuthenticateAsync` re-checks it, returns `false` when it fails, and otherwise returns the `success` half of the policy evaluation tuple. Both bodies sit in a `try` whose `catch (Exception ex) when (ex is not OperationCanceledException)` returns `false`, so any platform fault reads as unavailable or as a declined unlock.
  - Every other head, Windows included: both methods return `Task.FromResult(false)`, because the unpackaged WinUI head cannot present `UserConsentVerifier`.
- **Why it's built this way**: folding every non-success into `false`, platform exceptions included, forbids a partial-success path at the call site and means the adapter answers rather than throws. Accepting only the Class 3 biometric class keeps a weaker Class 2 sensor from opening the app lock, and allowing the device credential beside it means a user with no strong biometric enrolled can still pass the lock instead of being locked out of the feature (except on Android 9 and 10, where the platform cannot offer both in one prompt). Not completing on a single failed attempt matches the platform prompt's own retry loop, which stays on screen until the user succeeds, cancels, or is locked out.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities` (`MMCA.Common.UI.Maui/DependencyInjection.cs`); the inert fallback is [NullBiometricAuthenticator](#nullbiometricauthenticator) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). Consumed by the app-lock overlay [BiometricGate](group-15-common-ui-framework.md#biometricgate) and by `AppLockSettingCard`, the opt-in switch, which requires a successful prompt before it turns the lock on. The opt-in is persisted under a key from [DevicePreferenceKeys](#devicepreferencekeys); the same opt-in drives [AppSnapshotProtection](#appsnapshotprotection).
- **Caveats / not-in-source**: the class ignores the caller's cancellation token on iOS and Mac Catalyst, so a cancelled call there still waits for the system prompt. The lock decision and the stored-token check live in `BiometricGate`, and the token storage in the shared UI token services. This class only answers "is the enrolled device owner present right now".

### MauiConnectivityStatusService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.DeviceStatus` · `MMCA.Common.UI.Maui/Capabilities/DeviceStatus/MauiConnectivityStatusService.cs` · Level 1 · class (sealed partial, `IDisposable`)

- **What it is**: the MAUI adapter for [IConnectivityStatusService](#iconnectivitystatusservice), reporting network access and re-raising the change event over `Connectivity.Current`.
- **Depends on**: [IConnectivityStatusService](#iconnectivitystatusservice); MAUI Essentials `Connectivity`, `NetworkAccess` and `ConnectivityChangedEventArgs`; BCL `IDisposable` and `ValueTask`.
- **Concept introduced**: offline-awareness at the UI edge, with the same singleton subscription lifetime [MauiBatteryStatusService](#mauibatterystatusservice) established.
  - `[Rubric §29, Resilience & Business Continuity]` §29 assesses graceful degradation when a dependency is unreachable. The offline banner, the offline snapshot reads and the offline write queue all read this one flag, so they agree on what "offline" means.
- **Walkthrough**
  - The constructor subscribes `OnPlatformConnectivityChanged` to `Connectivity.Current.ConnectivityChanged`.
  - `ConnectivityChanged`: the contract event.
  - `IsOnline`: `Connectivity.Current.NetworkAccess == NetworkAccess.Internet`. This is the load-bearing detail: captive-portal ("constrained") access counts as offline, because the API gateway is unreachable there, which is exactly what the offline banner should say.
  - `InitializeAsync(CancellationToken = default)`: returns `ValueTask.CompletedTask`. The native adapter subscribes in its constructor and needs no post-render listener setup, unlike the browser adapter that the contract's initialize method exists for.
  - `Dispose()`: unsubscribes. `OnPlatformConnectivityChanged` forwards the event.
- **Why it's built this way**: mapping only full `Internet` access to online (rather than "some network exists") makes the banner honest about gateway reachability. The no-op `InitializeAsync` keeps the always-ready native adapter allocation-free while still satisfying a contract shaped by the browser's needs.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities` (`MMCA.Common.UI.Maui/DependencyInjection.cs`); siblings are [BrowserConnectivityStatusService](#browserconnectivitystatusservice) and the shared default [AlwaysOnlineConnectivityStatusService](#alwaysonlineconnectivitystatusservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). Consumed in the shared UI by `OfflineBanner`, `OfflineWriteNotifier`, `OfflineFirstPageSnapshot` and [OfflineWriteQueue](group-15-common-ui-framework.md#offlinewritequeue), and in ADC by [PublicSessionScheduleService](group-21-conference-ui.md#publicsessionscheduleservice) and [SessionBookmarkUIService](group-22-engagement-module.md#sessionbookmarkuiservice).

### MauiHapticFeedbackService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.DeviceStatus` · `MMCA.Common.UI.Maui/Capabilities/DeviceStatus/MauiHapticFeedbackService.cs` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [IHapticFeedbackService](#ihapticfeedbackservice), firing tactile feedback over `HapticFeedback.Default` and `Vibration.Default`.
- **Depends on**: [IHapticFeedbackService](#ihapticfeedbackservice); MAUI Essentials `HapticFeedback`, `HapticFeedbackType` and `Vibration`; BCL `TimeSpan`, `OperatingSystem` and `OperationCanceledException`.
- **Concept introduced**: *decoration, not behavior*. The methods are synchronous and `void`: nobody awaits a buzz, and nothing downstream depends on whether it happened.
  - `[Rubric §18, UI Architecture]` §18 assesses whether presentation concerns stay off the correctness path. Every failure here is swallowed precisely so that a missing motor, a blocked permission or any other platform fault can never change what the app does.
- **Walkthrough**
  - `IsSupported`: `!OperatingSystem.IsWindows()`, since Windows has no haptics.
  - `Click()` and `LongPress()`: route to the private `Perform` with the matching `HapticFeedbackType`.
  - `Vibrate(TimeSpan duration)`: calls `Vibration.Default.Vibrate(duration)` and swallows every exception except `OperationCanceledException` (`catch (Exception ex) when (ex is not OperationCanceledException)`): no vibration motor, the Android `VIBRATE` permission missing from the host manifest, or any other platform fault.
  - `Perform(HapticFeedbackType type)`: calls `HapticFeedback.Default.Perform(type)` behind the same filtered catch.
- **Why it's built this way**: synchronous `void` methods match the fire-and-forget nature of a UI micro-cue, and one filtered catch-all (rather than a list of known exception types) means a head that forgot a manifest entry, or a platform that faults in a way nobody enumerated, gets a silently plainer experience rather than an exception on a button click, as the class summary promises.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities` (`MMCA.Common.UI.Maui/DependencyInjection.cs`); the no-op fallback is [NullHapticFeedbackService](#nullhapticfeedbackservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). Consumed by ADC's bookmark buttons and poll votes ([SessionBookmarkButton](group-21-conference-ui.md#sessionbookmarkbutton), [PublicSessionListView](group-21-conference-ui.md#publicsessionlistview), [HappeningNow](group-23-engagement-live-layer.md#happeningnow), [SessionLivePollPanel](group-23-engagement-live-layer.md#sessionlivepollpanel)) and by Store's catalog and order pages. All of them call `Click()`; no app calls `LongPress()` or `Vibrate(...)`.

### NullPushRegistrationService
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Notifications` · `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Notifications/NullPushRegistrationService.cs` · Level 1 · class (sealed)

- **What it is**: the no-op push registration for [`IPushRegistrationService`](#ipushregistrationservice). Its summary explains why that is sufficient rather than a gap: web heads receive real-time notifications over the SignalR hub while the page is open and have no OS-level installation to manage.
- **Depends on**: [`IPushRegistrationService`](#ipushregistrationservice); BCL `Task`.
- **Concept**: the *two-half* capability. Native push needs both a registration service and a token provider, and the framework defaults both to inert but replaces them at different times: `MMCA.Common.UI.Maui` overrides this registration service while the token provider stays [`NullPushDeviceTokenProvider`](#nullpushdevicetokenprovider) until the app opts in with real FCM or APNs credentials through a separate call (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`), so even a native head is registered-but-tokenless out of the box (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). Reading those two defaults together is what makes the push pipeline's staged activation legible.
  - `[Rubric §22, Responsive / Cross-Browser]` assesses per-head behavior. Web heads are not degraded here, they use a different delivery channel entirely (the SignalR hub), so `IsSupported` false means "no OS registration to do", not "no notifications".
- **Walkthrough**
  - `IsSupported`: constant `false`; `PushRegistrationListener` checks it and neither subscribes nor registers.
  - `RegisterAsync(CancellationToken)`: `Task.FromResult(false)`, reporting that no registration was established.
  - `UnregisterAsync(CancellationToken)`: `Task.CompletedTask`. Unregistering something that was never registered is a success, not a failure, which is why the two members differ in return shape.
- **Why it's built this way**: [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html), cited in the class summary. Native push delivery is an additional channel layered on the existing hub, so the absence of a device registration must never be treated as the absence of notifications.
- **Where it's used**: `TryAddSingleton` in `AddDeviceCapabilityDefaults()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`), directly beside its token-provider counterpart; [`MauiPushRegistrationService`](#mauipushregistrationservice) is the native override.
- **Tests**: `NullPushRegistrationService_IsUnsupportedAndNeverRegisters` in [`CapabilityFallbackTests`](group-29-testing-infrastructure.md#per-project-test-rollup) pins `IsSupported` false, `RegisterAsync` false, and a non-throwing `UnregisterAsync`.

### NullLocalNotificationService

> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Notifications` · `MMCA.Common.UI/Services/Capabilities/Notifications/NullLocalNotificationService.cs` · Level 2 · class (sealed)

- **What it is** - the inert default for [`ILocalNotificationService`](#ilocalnotificationservice): on-device notification scheduling is unavailable. It denies permission and swallows every schedule and cancel call. The contract expects callers to read `IsSupported` and hide the related settings UI.
- **Depends on** - implements [`ILocalNotificationService`](#ilocalnotificationservice); accepts [`LocalNotificationRequest`](#localnotificationrequest) and `IReadOnlyCollection<int>` ids. Null-object shape shared with the geo siblings above.
- **Concept introduced** - none new, but note the two-signal contract this default has to satisfy cleanly. Scheduling notifications is native-only (there is no browser equivalent the framework wires), so the default has to make both the *capability probe* and the *actions* safe: `IsSupported == false` steers the UI, and the action methods are no-ops so a caller that skips the probe still cannot crash. Same [Rubric §2, Design Patterns] and [Rubric §22, Responsive / Cross-Browser] framing as [`NullGeocodingService`](#nullgeocodingservice).
- **Walkthrough** - `sealed class`. `IsSupported => false`. `RequestPermissionAsync` returns `Task.FromResult(false)`, reporting permission as not granted so a caller never proceeds to schedule. `ScheduleAsync`, `CancelAsync`, and `CancelAllAsync` each return `Task.CompletedTask`, doing nothing with their arguments; `CancelAsync` in particular is already contractually allowed to ignore unknown ids so ignoring all of them is a consistent extreme of the same rule.
- **Why it's built this way** - [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html). The real contract already specifies that scheduling without permission is a no-op and that implementations never throw on denial (`MMCA.Common.UI/Services/Capabilities/Notifications/ILocalNotificationService.cs`), so the null default is that rule taken to its limit: permission is never granted, therefore nothing is ever scheduled. Reminder features degrade to nothing on web: a caller that checks `IsSupported` stops early, and one that skips the check reaches a no-op.
- **Where it's used** - registered by `AddDeviceCapabilityDefaults` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); overridden by [`MauiLocalNotificationService`](#mauilocalnotificationservice) on native heads (`MMCA.Common.UI.Maui/DependencyInjection.cs`). ADC's [`SessionReminderCoordinator`](group-22-engagement-module.md#sessionremindercoordinator) is the shaped consumer: it takes the contract by constructor injection and returns early from every entry point that would schedule or cancel (a bookmark change, a resync, a settings change, an identity transition) when the capability reports unsupported (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Services/HappeningNow/SessionReminderCoordinator.cs`). Web and Server heads keep this default.

### NullPushDeviceTokenProvider

> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities.Notifications` · `MMCA.Common.UI/Services/Capabilities/Notifications/NullPushDeviceTokenProvider.cs` · Level 2 · class (sealed)

- **What it is** - a push token provider that never produces a token: [`IPushDeviceTokenProvider`](#ipushdevicetokenprovider) implemented to always return `null`. It is the default *everywhere*, native heads included, until a head opts in to a credentialed provider.
- **Depends on** - implements [`IPushDeviceTokenProvider`](#ipushdevicetokenprovider); returns [`PushDeviceToken`](#pushdevicetoken)`?`. Null-object shape shared with the siblings above, but note the different default reach (see below).
- **Concept introduced - inert-but-wired, distinct from unsupported.** The earlier nulls in this unit mean "this head cannot do X." This one is subtler: it stays the resolved default even on a native head that *can* receive push, because push also needs external credentials (an FCM key, an APNs entitlement) that a plain build does not carry. Returning `null` leaves the entire registration pipeline present and correctly ordered but dormant, which the class doc calls out as "exactly the state a build without push credentials should be in". Note there is no `IsSupported` probe on this contract at all (`MMCA.Common.UI/Services/Capabilities/Notifications/IPushDeviceTokenProvider.cs`): token presence *is* the signal, and the consuming registration service treats a `null` token as "nothing to register" rather than as a failure. Same [Rubric §2, Design Patterns] framing as [`NullGeocodingService`](#nullgeocodingservice).
  - [Rubric §32, Dependency & Supply-Chain] §32 assesses how external dependencies enter a build. Keeping the token source behind a swappable contract keeps the Firebase SDK out of `MMCA.Common.UI`: it is a package reference of `MMCA.Common.UI.Maui`, on the Android TFM only, so every Android head that uses that package carries it. The provider registration and the credentials are the per-head opt-in.
  - [Rubric §29, Resilience & Business Continuity] §29 assesses graceful behavior at edge states. A tokenless build is a first-class, non-throwing state here, not an error path.
- **Walkthrough** - `sealed class`. Two members, one per contract method. `RequestPermissionAsync` returns `Task.CompletedTask`: with no provider there is no permission to ask for, so no dialog ever appears. `GetTokenAsync` returns `Task.FromResult<PushDeviceToken?>(null)`. There is deliberately no `IsSupported` member, because the contract declares none.
- **Why it's built this way** - [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html) (native push delivery), cited in the class summary. The registration path is split into two independently overridable pieces on purpose: `MMCA.Common.UI.Maui` overrides the *registration service* as part of its standard capability block, while the *token provider* is a separate opt-in, so a MAUI head that never calls the opt-in stays registered-but-tokenless. The comment on the shared registration states that pairing directly.
- **Where it's used** - `TryAdd`-registered as a singleton by `AddDeviceCapabilityDefaults` alongside [`NullPushRegistrationService`](#nullpushregistrationservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). It is consumed by [`MauiPushRegistrationService`](#mauipushregistrationservice) (`MMCA.Common.UI.Maui/Capabilities/Notifications/MauiPushRegistrationService.cs`), which calls `RequestPermissionAsync` before taking its registration lock, then asks for a token first and returns `false` without any HTTP call when it gets `null`. A native head displaces this default by calling `AddMauiPushDeviceTokenProvider()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), which registers `FcmPushDeviceTokenProvider` on the Android TFM and `ApnsPushDeviceTokenProvider` on iOS/MacCatalyst and registers nothing on the windows TFM, leaving this default in place there. ADC's MAUI head makes that call (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`); Store's does not, so Store keeps this default on every TFM.
- **Caveats / not-in-source** - opting in is not the same as activating. Both credentialed providers are configuration-gated (`Push:Fcm` credentials, `Push:Apns:Enabled`) and depend on app-side platform wiring the framework cannot supply, so a head that calls `AddMauiPushDeviceTokenProvider()` without that configuration behaves the same as this null default (`MMCA.Common.UI.Maui/DependencyInjection.cs`). Whether any given build actually carries those credentials is deployment configuration and is not determinable from source.

### MauiExternalAuthBroker
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Auth` · `MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs` · Level 3 · class (sealed, partial)

- **What it is**: the MAUI adapter for [`IExternalAuthBroker`](#iexternalauthbroker) ([ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)), running an external OAuth sign-in through the platform `WebAuthenticator` in the system browser, binding each attempt to a proof-key (PKCE, S256) verifier kept on the device, and handing the captured completion code, plus a round-tripped anti-CSRF state value, to the shared `/auth/oauth-complete` page. It reports the outcome as an [`ExternalSignInResult`](#externalsigninresult) and logs each attempt's start and exit with the elapsed time.
- **Depends on**: [`IExternalAuthBroker`](#iexternalauthbroker); [`ExternalSignInResult`](#externalsigninresult); `NavigationManager`, `IOptions<T>` over [`ApiSettings`](group-15-common-ui-framework.md#apisettings), [`OAuthFlowStateStore`](group-15-common-ui-framework.md#oauthflowstatestore), `IConfiguration`, and `ILogger<T>`; MAUI Essentials `WebAuthenticator`; BCL `RandomNumberGenerator`, `SHA256`, `Base64Url` and `Encoding` for the proof key. It is the only capability contract `AddMauiDeviceCapabilities` registers scoped rather than singleton, because it navigates through the scoped `NavigationManager` (see below).
- **Concept**: native OAuth callback capture, introduced at [`IExternalAuthBroker`](#iexternalauthbroker). `[Rubric §11, Security]` assesses how credentials and identity flows are handled: identity providers reject embedded WebViews, so the flow runs in the system browser and only a single-use code (never a token) returns over the app's custom scheme; a per-attempt state value from `OAuthFlowStateStore` is round-tripped through the authorize URL and back so the completion page can reject a code that was not started on this device. Because another app can register the same custom scheme and receive the completion redirect, code included, each attempt also sends only the S256 challenge of a verifier that stays on the device, so the server redeems the code only for the holder of that verifier. The diagnostic logging follows the same rule: its lines carry fixed exit names and a shape-checked server error code only, never the callback's code, state, or exception text. `[Rubric §26, Front-End Security]` assesses the browser-side half of the same concern: the shared completion page owns the code-to-token exchange and token storage, so the sensitive step exists in exactly one place across all heads ([ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)).
- **Walkthrough**
  - Five readonly fields: the `NavigationManager`, the `IOptions<ApiSettings>`, the `OAuthFlowStateStore`, the `ILogger<MauiExternalAuthBroker>`, and the nullable callback scheme.
  - The constructor null-guards `configuration`, stores the other four dependencies, and reads the callback scheme from `configuration["OAuth:MobileRedirectScheme"]`.
  - `IsAvailable`: true only when the callback scheme is a non-blank string, so an unconfigured head keeps the web redirect flow.
  - `SignInAsync(string provider, CancellationToken = default)` returning `Task<ExternalSignInResult>`: guards `provider`; takes a `Stopwatch` timestamp and logs the start; exits `NoCallbackScheme` when unavailable or `NoApiEndpoint` when the configured API endpoint is missing, both with `ExternalSignInResult.Failed()`; builds `{scheme}://oauth-complete` as the callback. Everything after that runs inside the `try`: it creates a fresh code verifier, starts a flow via `_flowState.BeginWithCodeVerifierAsync`, which keeps the verifier with the flow state on this device (`MMCA.Common.UI/Services/Auth/OAuth/OAuthFlowStateStore.cs`), appends the returned state as `&state=...` only when non-empty, appends `&code_challenge=...&code_challenge_method=S256`, and builds `{apiBase}/auth/oauth/{provider}?returnUrl=...{stateQuery}{challengeQuery}` as the authorize URL, URL-escaping the provider and the return URL; it then calls `WebAuthenticator.Default.AuthenticateAsync` with those two URLs and the caller's token and hands the result to `CompleteSignIn`. A `TaskCanceledException` exits `CancelledByCaller` when the caller's token was cancelled and `CancelledWithoutCallback` otherwise (the user dismissed the browser, a newer attempt replaced this one, or the launch activity resumed with no callback); `FeatureNotSupportedException` exits `NotSupported`. Any other exception that is not an `OperationCanceledException` (a flow-state store failure, a redirect the platform could not complete) is a failed sign-in rather than a fault: it exits under the exception's type name with `ExternalSignInResult.Failed()`, because the only caller is the Login click handler, which shows the generic retry message and has no catch of its own.
  - `CompleteSignIn`: exits `CallbackWithoutResult` when the result carries no properties; when no non-blank `code` comes back, exits `ServerError:{code}` with `ExternalSignInResult.Failed(serverError)` if the callback carried a recognized server error, else `CallbackWithoutCode`; otherwise reads back the `state` property, reappends it as `&state=...` to the completion URL when non-empty, navigates to `/auth/oauth-complete?code=...`, and exits `CodeReceived` with `ExternalSignInResult.Success`.
  - `ServerErrorCode`: returns the callback's `error` property only when it is 1 to 80 characters of ASCII letters, digits, `.`, `_`, or `-`, else `null`, because a custom-scheme callback can be sent by another app.
  - `CreateCodeVerifier`: a fresh RFC 7636 verifier, 32 bytes from `RandomNumberGenerator` encoded as base64url without padding (43 characters). `CreateCodeChallenge`: the base64url SHA-256 of the verifier's ASCII bytes, without padding.
  - `Exit` computes the elapsed milliseconds, logs them with the provider and exit name, and returns the result unchanged. The catch-all exit passes only the exception's type name, because its message can quote the callback URI, code included. Both log lines are source-generated `[LoggerMessage]` methods at `Information` level.
- **Why it's built this way**: an unavailable default when the scheme is unset lets a single login page attempt native brokering and cleanly fall back to the web redirect flow. Delegating the exchange to the existing `/auth/oauth-complete` page means the single-use-code contract, token storage, and auth-state refresh live in one place for every head. The state round-trip through `OAuthFlowStateStore` exists because a deep link carrying someone else's authorization code would otherwise sign the app in as them; starting a flow on this device and requiring its value to come back closes that gap ([ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)). The proof key closes a second gap: another app can register the same custom scheme and receive the completion redirect, code included, so the verifier stays on this device, only its S256 challenge goes out, and the server redeems the code only for the holder of the verifier. The per-exit logging exists because the login page shows the same message for every failed attempt, so the named exit and the elapsed time are what separate one cause from another, for example a browser sheet the user closed from one that never appeared.
- **Where it's used**: registered **scoped**, not singleton, by `AddMauiDeviceCapabilities` (`MMCA.Common.UI.Maui/DependencyInjection.cs`) because it navigates through the circuit's `NavigationManager` after the system-browser round trip. The default it overrides is the singleton [`UnavailableExternalAuthBroker`](#unavailableexternalauthbroker) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). Consumed by the login page's external-provider buttons, which map a returned server error code to words and never show it raw.
- **Caveats / not-in-source**: the code-to-token exchange, token storage, and auth-state refresh are not in this class; they live in the shared `/auth/oauth-complete` page it navigates to, which is also where the returned `state` is validated against the value `OAuthFlowStateStore` recorded and where the stored code verifier is presented at the exchange. The server-side check of the challenge against that verifier is not in this class either. The class doc also records two out-of-code prerequisites: a server-side allow-list entry (`OAuth:AllowedReturnUrlSchemes`) and the platform callback registrations.

### CapabilitiesJsModule
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities` · `MMCA.Common.UI/Services/Capabilities/CapabilitiesJsModule.cs` · Level 1 · class (sealed, `IAsyncDisposable`)

- **What it is**: the shared, lazily-imported accessor for `capabilities-interop.js`. Seven browser capability adapters go through it, so one Blazor scope (a Server circuit or a WASM app) imports that module once no matter how many of them the page touches. The other browser adapters do not: [`BrowserSensitiveFileSaver`](#browsersensitivefilesaver) and [`BrowserPasskeyCapability`](#browserpasskeycapability) load their own modules (`file-download.js` and `passkeys.js`), and [`BrowserMapNavigationService`](#browsermapnavigationservice) opens its link through [`IExternalLinkService`](#iexternallinkservice).
- **Depends on**: `IJSRuntime` (`Microsoft.JSInterop`); [`JsInteropFailure`](group-15-common-ui-framework.md#jsinteropfailure), the shared predicate that names the JS-unavailable exception family (`MMCA.Common.UI.Common`); [`LazyJsModule`](group-15-common-ui-framework.md#lazyjsmodule), the framework's import-once helper it wraps; BCL `ValueTask`. Its consumers are the seven adapters and three pages listed under **Where it's used**.
- **Concept introduced**: this is the type that makes most of the browser leg of the capability layer prerender-safe, and it teaches two ideas at once.
  - **Prerender-safe JS interop**. A Blazor component's first render can happen on the server with no browser attached (SSR prerender), a Server circuit can be torn down mid-call, and an interop call can exceed the host's JS interop timeout. Calling into JS in any of those states throws. Rather than making every adapter (and every component) test for it, this class catches the whole JS-unavailable family through one exception filter and returns `default`, so a capability call during prerender is simply a no-op that yields `null` or `false`. The family is defined once, in [`JsInteropFailure`](group-15-common-ui-framework.md#jsinteropfailure)`.IsUnavailable`: `InvalidOperationException`, `JSDisconnectedException`, `JSException`, or `OperationCanceledException` (which covers the timeout's `TaskCanceledException`) (`MMCA.Common.UI/Common/JsInteropFailure.cs`). The filter adds one more condition, `!cancellationToken.IsCancellationRequested`, so a cancellation the caller asked for still propagates instead of being mistaken for an unavailable browser.
  - **Import once per scope**. The first import of an ES module is a fetch plus an evaluation, and every later one is still an interop round trip that hands back another module reference to dispose; repeating it per capability call would be wasteful. [`LazyJsModule`](group-15-common-ui-framework.md#lazyjsmodule) caches the imported `IJSObjectReference` and lets concurrent first callers share one import, and registering this class **scoped** (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`) makes that cache per-circuit.

  `[Rubric §23, Front-End Performance]` assesses whether the client avoids redundant work on the critical path; one shared module import instead of one per capability is exactly that. `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation; a disconnected circuit degrades a capability call to a silent `default` rather than an unhandled exception in a render path. `[Rubric §12, Performance & Scalability]` applies because the seven adapters share one try/catch instead of each carrying a copy.
- **Walkthrough**
  - `ModulePath`: `./_content/MMCA.Common.UI/capabilities-interop.js`, the static-web-asset path the RCL publishes.
  - The constructor builds the inner [`LazyJsModule`](group-15-common-ui-framework.md#lazyjsmodule) over the host's `IJSRuntime`; nothing is imported yet.
  - `InvokeOrDefaultAsync<T>(string identifier, object?[] args, CancellationToken)`: the single entry point. Inside one `try` it awaits `GetOrImportAsync(cancellationToken)` (where the import happens on first use) and then `module.InvokeAsync<T>(identifier, cancellationToken, args)`. A single catch arm, `catch (Exception exception) when (JsInteropFailure.IsUnavailable(exception) && !cancellationToken.IsCancellationRequested)`, returns `default`; its comment lists the cases as prerender, a torn-down circuit, a throwing browser API, or the host's JS interop timeout. Anything outside that family, and the caller's own cancellation, propagates, which `CapabilitiesJsModuleTests` pins with `InvokeOrDefaultAsync_WhenInteropIsUnavailable_ReturnsDefault`, `InvokeOrDefaultAsync_WhenTheCallerCancels_Propagates` and `InvokeOrDefaultAsync_AnUnrelatedFailure_Propagates` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/CapabilitiesJsModuleTests.cs`).
  - `DisposeAsync()` forwards to the inner module's disposal, releasing the `IJSObjectReference` when the scope ends.
- **Why it's built this way**: the nullable-returning signature is the load-bearing choice. Because every export is invoked as `InvokeOrDefaultAsync<bool?>` or `<string?>`, an adapter that asks for a `bool?` can distinguish "JS said no" (`false`) from "JS gave no answer" (`null`: interop unavailable, or the call threw), which is how [`BrowserConnectivityStatusService`](#browserconnectivitystatusservice) knows to retry its subscription after hydration. The class doc records that this mirrors [`MauiBackNavigationBridge`](group-15-common-ui-framework.md#mauibacknavigationbridge)'s degradation contract and that a cancellation of the caller's own token propagates. The two are close rather than identical: the bridge catches three exception types and not `OperationCanceledException` ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). Delegating the exception list to [`JsInteropFailure`](group-15-common-ui-framework.md#jsinteropfailure) keeps the best-effort set in one place rather than re-spelled as catch arms here.
- **Where it's used**: registered scoped by `AddBrowserDeviceCapabilities()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`) and injected into [`BrowserShareService`](#browsershareservice), [`BrowserClipboardService`](#browserclipboardservice), [`BrowserExternalLinkService`](#browserexternallinkservice), [`BrowserAccessibilityAnnouncer`](#browseraccessibilityannouncer), [`BrowserConnectivityStatusService`](#browserconnectivitystatusservice), [`BrowserDevicePreferences`](#browserdevicepreferences), and [`BrowserLocalCacheStore`](#browserlocalcachestore). Three credential-link pages, [`SignInLink`](group-15-common-ui-framework.md#signinlink), [`ConfirmEmail`](group-15-common-ui-framework.md#confirmemail) and [`ResetPassword`](group-15-common-ui-framework.md#resetpassword), resolve it optionally to read the URL fragment through `locationHashTake`; on a MAUI head [`MauiCapabilitiesJsModuleRegistration`](#mauicapabilitiesjsmoduleregistration) registers it for them.
- **Caveats / not-in-source**: it swallows the JS failure without logging (it takes no `ILogger`), so a genuinely broken export is indistinguishable at runtime from an unsupported browser API.

### MauiCultureStore
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Globalization` · `MMCA.Common.UI.Maui/Globalization/MauiCultureStore.cs` · Level 1 · class (internal static)

- **What it is**: the one place a MAUI Blazor Hybrid head stores, resolves, and activates the UI culture ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)). It is three static methods over `Preferences.Default` and the `CultureInfo` thread defaults, shared by [`MauiCultureApplier`](#mauicultureapplier) (the user switching language) and [`MauiCultureInitializer`](#mauicultureinitializer) (the startup restore).
- **Depends on**: [`SupportedCultures`](group-12-api-hosting-mapping.md#supportedcultures) (`MMCA.Common.Shared.Globalization`); MAUI Essentials `Preferences.Default`; BCL `System.Globalization.CultureInfo`.
- **Concept introduced, culture as process state instead of request state**, and the `AsyncLocal` trap that comes with it. On a server-rendered web head the culture is per request: a cookie is written, `CookieRequestCultureProvider` reads it, and ASP.NET sets the culture inside that request's own execution context. A hybrid head has no request pipeline at all, so there is exactly one process and one ambient culture. The type doc also records why this class bypasses [`IDevicePreferences`](#idevicepreferences) even though the same package ships an implementation of it: `IDevicePreferences` is async-only and the startup restore runs from the synchronous `IMauiInitializeService.Initialize` hook, so routing one side through the async store would give a single value two storage paths. `[Rubric §27, i18n]` assesses whether the app can genuinely operate in more than one language, including persistence of the user's choice; this is where the hybrid head's choice survives a restart. `[Rubric §19, State Management]` assesses whether state has one owner and one lifetime; the whole point of this class is that the culture has exactly one.
- **Walkthrough**
  - `PreferenceKey = "mmca.culture"`: deliberately outside the `mmca.devicePrefs.` prefix that [`MauiDevicePreferences`](#mauidevicepreferences) uses, because this value never goes through that store. The doc warns that changing the key silently resets every installed app to the device locale.
  - `Save(string culture)`: a one-line `Preferences.Default.Set`. Its doc calls it best-effort, but neither it nor its caller catches anything, so a platform fault would propagate.
  - `Resolve()`: reproduces the web heads' precedence order without a request. It reads the stored value, returns it when `SupportedCultures.IsSupported(stored)` (the cookie's analogue), and otherwise falls back to `SupportedCultures.ResolveClosest(CultureInfo.CurrentUICulture.Name)`, which is the `Accept-Language` analogue: an `es-MX` device lands on `es`. A non-matching device locale falls through to the framework default inside `ResolveClosest`.
  - `ApplyToProcess(string culture)`: constructs the `CultureInfo` and assigns **only** `CultureInfo.DefaultThreadCurrentCulture` and `DefaultThreadCurrentUICulture`.
- **Why it's built this way**: the `ApplyToProcess` doc carries the single most load-bearing explanation in this group. Assigning `CultureInfo.CurrentCulture`/`CurrentUICulture` writes to an `AsyncLocal`, so the value flows with the `ExecutionContext` and is restored every time that context is re-entered, outranking the thread defaults. The startup restore runs before any window exists, so the context it would write to is the ancestor of every later dispatch including the Blazor renderer's; a later switch could then set the defaults to `es` and still re-render forever in the launch language. Setting only the thread defaults means no thread ever materializes a culture of its own, so one switch takes effect everywhere at once. A web head never meets this because request localization sets the culture inside each request's own context.
- **Where it's used**: called by [`MauiCultureApplier`](#mauicultureapplier) (`Save` then `ApplyToProcess`) and by [`MauiCultureInitializer`](#mauicultureinitializer) (`ApplyToProcess(Resolve())`). It is `internal`, so nothing outside the `MMCA.Common.UI.Maui` package can reach it.

### MauiClipboardService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Interop` · `MMCA.Common.UI.Maui/Capabilities/Interop/MauiClipboardService.cs` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [IClipboardService](#iclipboardservice), writing text to the system clipboard over `Clipboard.Default`.
- **Depends on**: [IClipboardService](#iclipboardservice); MAUI Essentials `Clipboard`; BCL `OperationCanceledException` (the one exception type it lets through).
- **Concept introduced**: best-effort capability with a *reported* outcome. Several adapters in this family swallow failure silently; this one converts it into a `bool` instead.
  - `[Rubric §18, UI Architecture]` §18 assesses whether the presentation layer gives components what they need to render honestly. The `bool` result is what lets a caller show a "copied" confirmation only when the write actually landed, rather than lying on a head with no clipboard.
- **Walkthrough**: one member. `SetTextAsync(string text, CancellationToken cancellationToken = default)` awaits `Clipboard.Default.SetTextAsync(text)` and returns `true`. Any exception except `OperationCanceledException` returns `false` through the filter `catch (Exception ex) when (ex is not OperationCanceledException)`; the comment there names an unsupported feature, clipboard contention, and a background restriction as the cases that all mean "the write failed". Cancellation still propagates, and the `cancellationToken` is not forwarded because `Clipboard.Default.SetTextAsync` takes no token.
- **Why it's built this way**: the contract reports a failed write as `false`, so a caller that falls back to copying after [IShareService](#ishareservice) reports `false` can tell the user whether the copy worked.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), next to [BrowserClipboardService](#browserclipboardservice) and the TryAdd default [NullClipboardService](#nullclipboardservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`) on the other heads. Consumed by the shared `SharePageButton` and `InAppDiagnosticsLog` components when sharing reports `false`, by the copy button of `InAppDiagnosticsLog`, by [RecoveryCodesPanel](group-15-common-ui-framework.md#recoverycodespanel), and by two ADC pages, [PublicAiAssistant](group-21-conference-ui.md#publicaiassistant) (the server URL) and [PublicEventDetail](group-21-conference-ui.md#publiceventdetail) (the Wi-Fi details).

### MauiExternalLinkService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Interop` · `MMCA.Common.UI.Maui/Capabilities/Interop/MauiExternalLinkService.cs` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [IExternalLinkService](#iexternallinkservice), opening external URLs in the system browser or the OS handler, and refusing any URI whose scheme is not on the external-link allow-list.
- **Depends on**: [IExternalLinkService](#iexternallinkservice); [ExternalLinkScheme](#externallinkscheme) (the internal allow-list in MMCA.Common.UI); MAUI Essentials `Browser`, `BrowserLaunchMode` and `Launcher`; BCL `Uri`.
- **Concept introduced**: interception in front of the OS. A hybrid head renders web markup inside a native shell, and the phone's web view opens a `target="_blank"` anchor by itself. This service takes the click over, so its scheme check runs before anything reaches the OS: shared components emit one markup shape and the host decides whether to intercept. The `ExternalLink` component prevents the click's default action on such a host, because otherwise one tap would open the page twice.
  - `[Rubric §25, Navigation & IA]` §25 assesses whether the user always ends up somewhere coherent. One tap opens the page once, in the system browser.
  - `[Rubric §18, UI Architecture]` the branch lives once, in the adapter, not in every component that renders a link.
- **Walkthrough**
  - `InterceptsLinks`: `true`, telling shared components to route through `OpenAsync` rather than render a raw anchor.
  - `Task<bool> OpenAsync(Uri uri, CancellationToken = default)`: null-guards `uri`; returns `false` without touching the OS when `ExternalLinkScheme.IsAllowed(uri)` rejects it, the allow-list being absolute URIs with `http`, `https`, `mailto`, `tel`, `sms` or `otpauth` (`MMCA.Common.UI/Services/Capabilities/Interop/ExternalLinkScheme.cs`); for `http` and `https` (compared with `Uri.UriSchemeHttp`/`Https` under `OrdinalIgnoreCase`) it uses `Browser.Default.OpenAsync(uri, BrowserLaunchMode.SystemPreferred)` and returns `true`; the other allowed schemes (`mailto:`, `tel:`, `sms:`, `otpauth:`) go to `Launcher.Default.TryOpenAsync`, whose own `bool` is returned as the result, because `Browser.Default` only accepts http(s). Any exception other than `OperationCanceledException` is caught and reported as `false`: the link is a convenience, not a workflow. The `bool` honours the contract's "the platform reported the URL was opened" meaning (`MMCA.Common.UI/Services/Capabilities/Interop/IExternalLinkService.cs`), so a caller can tell a refused or unhandled scheme from a successful launch.
- **Why it's built this way**: splitting web schemes (system browser) from contact schemes (OS launcher) is what makes `mailto:` and `tel:` links work from inside the WebView, because `Browser.Default` accepts only http(s). The allow-list check runs first so a data-sourced `intent:`, `file:` or third-party app scheme is refused rather than launched, and the exception filter lets cancellation still propagate while any platform failure becomes the contract's `false`.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`); siblings are [BrowserExternalLinkService](#browserexternallinkservice) and the TryAdd default [NullExternalLinkService](#nullexternallinkservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). Consumed by the shared `ExternalLink` component (`MMCA.Common.UI/Components/Capabilities/ExternalLink.razor`). Two callers read only `InterceptsLinks`, to detect a WebView head: [ApiFileDownloadButton](group-15-common-ui-framework.md#apifiledownloadbutton) and ADC's `UserDetail` page.

### MauiScreenshotService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Interop` · `MMCA.Common.UI.Maui/Capabilities/Interop/MauiScreenshotService.cs` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [IScreenshotService](#iscreenshotservice), capturing the current screen to a temporary PNG through `Screenshot.Default`.
- **Depends on**: [IScreenshotService](#iscreenshotservice); MAUI Essentials `Screenshot`, `ScreenshotFormat` and `FileSystem`; BCL `System.IO` and `Guid`.
- **Concept introduced**: *permissionless temp-file capture*. Where the file lands is the whole design.
  - `[Rubric §30, Compliance/Privacy]` and `[Rubric §26, Front-End Security]`: captures go to the platform cache directory and never the photo library, so no storage permission is prompted or held, and the OS is free to reclaim the files when it needs space.
- **Walkthrough**
  - `IsSupported`: `Screenshot.Default.IsCaptureSupported`.
  - `CaptureToFileAsync(CancellationToken = default)`: re-checks capture support and returns `null` early when it is unavailable; otherwise captures, builds a path of `mmca-screenshot-{guid:N}.png` under `FileSystem.CacheDirectory`, opens the capture as a PNG stream and copies it to a created file through nested `await using` blocks that dispose both streams deterministically, and returns the path. Any exception other than `OperationCanceledException` returns `null` (`catch (Exception ex) when (ex is not OperationCanceledException)`), covering an unsupported capture, an IO or access fault on the cache file, or any other platform error; cancellation still propagates.
- **Why it's built this way**: writing to the cache directory keeps the feature permission-free, and the nullable path return lets the share flow abort quietly when capture is unsupported or the write fails, rather than forcing every caller into a try/catch.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`); the unsupported fallback is [NullScreenshotService](#nullscreenshotservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). Its caller is ADC's [PublicSessionListFilterBar](group-21-conference-ui.md#publicsessionlistfilterbar), which hands the path straight to [IShareService](#ishareservice)'s `ShareFileAsync` as `image/png`.

### MauiShareService

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Interop` · `MMCA.Common.UI.Maui/Capabilities/Interop/MauiShareService.cs` · Level 1 · class (sealed)

- **What it is**: the MAUI adapter for [IShareService](#ishareservice), opening the native share sheet for a link, a local file or plain text over `Share.Default`.
- **Depends on**: [IShareService](#ishareservice); MAUI Essentials `Share`, `ShareTextRequest`, `ShareFileRequest` and `ShareFile`; BCL `Uri` and `OperationCanceledException`.
- **Concept introduced**: share with a copy-link fallback. The interface was shaped around the fact that not every head has a share sheet, so every method answers `bool` rather than `void`. `ShareTextAsync` is a default interface method that reports `false` (`MMCA.Common.UI/Services/Capabilities/Interop/IShareService.cs`), so only a head that overrides it, as this adapter does, presents a share UI for text.
  - `[Rubric §18, UI Architecture]`: those boolean returns are exactly what make an [IClipboardService](#iclipboardservice) copy-link a viable second choice, keeping a Share button useful on every head.
- **Walkthrough**
  - `ShareLinkAsync(string title, Uri uri, CancellationToken = default)`: null-guards `uri`, requests a `ShareTextRequest` carrying `Title` and the URI string, and returns `true`, or `false` on any exception except `OperationCanceledException`, so any platform failure, not only an unsupported feature, tells the caller to fall back to copy-link.
  - `ShareFileAsync(string title, string filePath, string contentType, CancellationToken = default)`: guards `filePath` with `ArgumentException.ThrowIfNullOrWhiteSpace`, requests a `ShareFileRequest` wrapping `new ShareFile(filePath, contentType)`, and returns `true`, or `false` under the same `when (ex is not OperationCanceledException)` filter, so an unsupported feature, an unreadable file or any other platform failure reports `false` rather than throwing.
  - `ShareTextAsync(string title, string text, CancellationToken = default)`: null-guards `text`, requests a `ShareTextRequest` carrying `Title` and `Text`, and returns `true`, or `false` under the same filter so the caller falls back to the clipboard. The comment records why this is text rather than a file: the diagnostics log is never written to disk to be shared.
- **Why it's built this way**: presenting the OS share sheet reuses the platform's own target picker, so the app never has to enumerate or authenticate against individual destinations. Reporting failure as `false` lets the calling component degrade to copy-link instead of showing an error.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`); siblings are [BrowserShareService](#browsershareservice) and [NullShareService](#nullshareservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). `ShareLinkAsync` is called by the shared `SharePageButton` (`MMCA.Common.UI/Components/Sharing/SharePageButton.razor`), and `ShareTextAsync` by the in-app diagnostics log component (`MMCA.Common.UI/Components/Diagnostics/InAppDiagnosticsLog.razor`); both fall back to [IClipboardService](#iclipboardservice) on `false`. `ShareFileAsync` is called by [MauiSensitiveFileSaver](#mauisensitivefilesaver) and by ADC's [PublicSessionListFilterBar](group-21-conference-ui.md#publicsessionlistfilterbar), which shares an [IScreenshotService](#iscreenshotservice) capture and shows a warning toast on failure.

### MauiPublicLinkBuilder
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Services` · `MMCA.Common.UI.Maui/Services/MauiPublicLinkBuilder.cs` · Level 1 · class (sealed)

- **What it is**: the native-head implementation of [`IPublicLinkBuilder`](group-15-common-ui-framework.md#ipubliclinkbuilder). It turns a relative path into an absolute URL rooted at the public web app, so a link the user shares or copies from the device points at the public site rather than the WebView's internal origin.
- **Depends on**: [`IPublicLinkBuilder`](group-15-common-ui-framework.md#ipubliclinkbuilder) (`MMCA.Common.UI.Services.Navigation`); `Microsoft.Extensions.Configuration.IConfiguration`; BCL `Uri`.
- **Concept introduced, per-head override of a shared UI service.** On a browser head the default [`NavigationPublicLinkBuilder`](group-15-common-ui-framework.md#navigationpubliclinkbuilder) can resolve against the current origin, because that origin IS the public site. A MAUI `BlazorWebView` reports an internal shell address that is meaningless once pasted into a message, so this head substitutes a base URL pinned in the head's embedded `appsettings` under `PublicSite:BaseUrl`. The override is a plain `Add`, and the registration doc asks for the call after `AddUIShared` and after any module registration that supplies a builder of its own, because the last registration wins. `[Rubric §25, Navigation & IA]` assesses whether links resolve to real destinations regardless of where they were produced; that is exactly what this builder guarantees. `[Rubric §26, Front-End Security]` applies because the shared URL is bound to one configured host instead of whatever origin the WebView happens to report.
- **Walkthrough**
  - `BaseUrlConfigKey = "PublicSite:BaseUrl"`: a `public const` naming the configuration key.
  - The constructor: null-guards the configuration, reads the key, and **throws `InvalidOperationException` when it is missing or blank**, a fail-fast that stops a misconfigured build from silently emitting broken share links. Otherwise it parses the value as an absolute `Uri` into the readonly `_baseUrl` field.
  - `BuildAbsolute(string relativePath)`: guards with `ArgumentException.ThrowIfNullOrWhiteSpace(relativePath)`, then combines the path onto the base via the `Uri(baseUri, relative)` constructor.
- **Why it's built this way**: `UriKind.Absolute` at construction plus the blank check means a missing, blank or non-absolute `PublicSite:BaseUrl` throws when the builder is first resolved in a scope, rather than producing a plausible but wrong link on every share. It is not a startup check: a scoped service is constructed on demand. The class doc notes the value is pinned by the same mechanism as the head's gateway endpoint, so one embedded configuration file defines both where the app talks and what it links to.
- **Where it's used**: registered scoped as `IPublicLinkBuilder` by `AddCommonMauiPublicLinkBuilder()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), which replaces the `TryAddScoped` default [`NavigationPublicLinkBuilder`](group-15-common-ui-framework.md#navigationpubliclinkbuilder) installed by `AddUIShared` (`MMCA.Common.UI/DependencyInjection.cs`). Consumed by the shared `SharePageButton` and `QrCodeButton` components, ADC's [`SpeakerQr`](group-21-conference-ui.md#speakerqr) page and Store's `PublicSiteCheckoutReturnLinks`.

### MauiSecureTokenStore
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Services` · `MMCA.Common.UI.Maui/Services/MauiSecureTokenStore.cs` · Level 1 · class (sealed)

- **What it is**: the raw half of the MAUI token pipeline, an [`ISecureTokenStore`](group-15-common-ui-framework.md#isecuretokenstore) that keeps the access and refresh tokens in MAUI `SecureStorage` (Android Keystore, iOS Keychain, Windows DPAPI) with every call guarded, so an OS-invalidated entry costs a new sign-in rather than a crash on launch. It has no freshness semantics: it reads back exactly what was written.
- **Depends on**: [`ISecureTokenStore`](group-15-common-ui-framework.md#isecuretokenstore) (`MMCA.Common.UI.Services.Auth`); MAUI Essentials `SecureStorage.Default`; BCL `Task`. It depends on nothing else, which is the point of the split described below.
- **Concept introduced, fail-to-signed-out**, the recovery posture for platform secure storage. Keystore and Keychain entries are invalidated by the OS on its own schedule: an Android backup restored onto a new device, a security patch that rotates the master key, a biometric enrolment change. The raw APIs then throw a platform-specific exception rather than returning nothing, and an unhandled throw in a token read happens on launch, which bricks the app until it is reinstalled. The class therefore turns every failure into the one state that is always recoverable by the user: signed out. The second idea here is the **acyclic split** the interface exists for: [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice) depends on [`ITokenRefresher`](group-15-common-ui-framework.md#itokenrefresher), which depends on this raw store, so the graph runs storage to refresher to raw store with no loop and no runtime re-entrancy (`MMCA.Common.UI/Services/Auth/Tokens/ISecureTokenStore.cs`). `[Rubric §11, Security]` assesses whether credentials are protected at rest with platform-appropriate mechanisms; using the enclave-backed store rather than plain preferences is that. `[Rubric §26, Front-End Security]` assesses client-side credential handling specifically; the invariant that a failed write leaves **no** tokens (never a stale pair) is the security-relevant half. `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation; one clean re-login is the designed worst case.
- **Walkthrough**
  - `AccessTokenKey` / `RefreshTokenKey`: the two `auth_*` entry names.
  - `GetAccessTokenAsync()` / `GetRefreshTokenAsync()`: thin forwards to the private `GetAsync`.
  - `SetTokensAsync(string accessToken, string refreshToken)`: writes the **refresh** token first, then the access token, with both writes inside one `try`. Any failure drops both entries via `TryRemove` and rethrows. The inline comment records the bug this shape fixes: a failing refresh write used to escape before the guard was entered, leaving the OLD pair in place, so the app held a stale access token it believed was current until a manual sign-out.
  - `ClearTokensAsync()`: two `TryRemove` calls and a completed task, never throwing. The comment states the reasoning plainly: an entry that cannot be deleted is one the OS already invalidated, which is the outcome the caller asked for.
  - `GetAsync(string key)`: returns `SecureStorage.Default.GetAsync(key)`, and on any exception removes the entry and returns `null`, so the next write starts from a clean key. The catch is a bare `catch` under a scoped `#pragma warning disable CA1031` because the thrown type differs per OS and none of them are recoverable here. The comment also records that this store takes no `ILogger` (it is constructed with no dependencies), so the swallow is documented in code rather than reported.
  - `SetAsync(string key, string value)`: writes, and on failure removes the key and retries the write **once**. A second failure propagates, because a caller must never believe a token was persisted when it was not.
  - `TryRemove(string key)`: best-effort delete; a delete that itself throws is already the goal, and the next `SetAsync` overwrites the entry anyway.
- **Why it's built this way**: the asymmetry between reads and writes is the design. A failed read is survivable by returning `null` (which [`ISecureTokenStore`](group-15-common-ui-framework.md#isecuretokenstore) already documents as "no token stored", `MMCA.Common.UI/Services/Auth/Tokens/ISecureTokenStore.cs`), so it is swallowed. A failed write is not survivable silently, so it propagates, but only after storage has been forced into the clean signed-out state. Remove-then-retry on write is the concrete remedy for the common cause: an entry whose encryption key the OS rotated cannot be overwritten in place but can be recreated.
- **Where it's used**: registered scoped as `ISecureTokenStore` by `AddCommonMauiTokenStorage()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), alongside the layer above it, [`SecureStoreTokenStorageService`](group-15-common-ui-framework.md#securestoretokenstorageservice), registered as the scoped `ITokenStorageService`. The browser hosts have no equivalent: they hold the access token in memory and keep the refresh token in an HttpOnly cookie, so they implement no raw store at all (`MMCA.Common.UI/Services/Auth/Tokens/ISecureTokenStore.cs`).

### MauiAppUserAgentHandler
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Services` · `MMCA.Common.UI.Maui/Services/MauiAppUserAgentHandler.cs` · Level 1 · class (internal sealed partial)

- **What it is**: a `DelegatingHandler` that stamps the native app's `User-Agent` (for example `AtlDevCon/1.9.2 (Android 15; MmcaApp)`) on every `"APIClient"` request of a head that calls `AddCommonMauiAppUserAgent()`. The server records that header on the refresh session at login, register and refresh, so the signed-in devices list reads "{App} app on {Platform}" instead of "Unrecognized device". Without it a MAUI request carries at most the platform handler's own default, which does not name the app; a WebAssembly head sends the browser's own, and a Blazor Server head forwards the visitor's through [`BrowserOriginHandler`](group-15-common-ui-framework.md#browseroriginhandler).
- **Depends on**: `DelegatingHandler` (BCL), [`AppUserAgent`](group-15-common-ui-framework.md#appuseragent)`.Build` from `MMCA.Common.UI.Services.Auth.Devices`, and MAUI `AppInfo` and `DeviceInfo`.
- **Walkthrough**
  - `UserAgent`: a `static readonly Lazy<string>` built once per process from `AppInfo.Name`, `AppInfo.VersionString`, `DeviceInfo.Platform.ToString()` and `DeviceInfo.VersionString`. None can change while the app runs, and `AppUserAgent.Build` already sanitizes them into a legal header value.
  - `SendAsync(...)`: null-checks the request, calls `request.Headers.UserAgent.Clear()`, then `TryAddWithoutValidation("User-Agent", UserAgent.Value)`, then forwards to `base.SendAsync`. It replaces rather than appends, because the platform handler's own default (`Dalvik/...`, `CFNetwork/...`) would otherwise sit beside it and the server stores the header as one string.
- **Where it's used**: `AddCommonMauiAppUserAgent()` registers it transient and appends it to the `"APIClient"` pipeline with `AddHttpMessageHandler` (`MMCA.Common.UI.Maui/DependencyInjection.cs`). Its doc asks for the call after `AddUIShared`, which registers the `"APIClient"` itself. The ADC and Store MAUI heads both call it.
- **Caveats / not-in-source**: the class is `internal`, so consumers reach it only through the registration extension.

### MauiDeviceMetadataReporter
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Services` · `MMCA.Common.UI.Maui/Services/MauiDeviceMetadataReporter.cs` · Level 1 · class (internal sealed partial, primary constructor)

- **What it is**: the native [`IDeviceMetadataReporter`](group-15-common-ui-framework.md#idevicemetadatareporter). It reads the device from MAUI `DeviceInfo` (name, model, manufacturer, platform, idiom as the form factor, physical or virtual) plus a per-install id, and `PUT`s that description to `auth/sessions/current/device` over the authenticated `"APIClient"`, whose bearer token names the refresh session the server records it on. The result is a signed-in devices list that names the phone itself, a level of detail the user-agent header from [`MauiAppUserAgentHandler`](#mauiappuseragenthandler) cannot carry.
- **Depends on**: [`IDeviceMetadataReporter`](group-15-common-ui-framework.md#idevicemetadatareporter) (`MMCA.Common.UI.Services.Auth.Devices`), [`DeviceMetadata`](group-08-auth.md#devicemetadata) (`MMCA.Common.Shared.Auth`), [`IDevicePreferences`](#idevicepreferences) for the install id, `IHttpClientFactory` and `ILogger<MauiDeviceMetadataReporter>`, all three taken by the primary constructor; MAUI Essentials `DeviceInfo`; `System.Net.Http.Json` and source-generated `[LoggerMessage]` partials.
- **Concept introduced, a per-install id that is not a hardware id.** iOS exposes no stable device identifier, so the reporter mints a random `Guid` on first use and keeps it in device preferences under its own key, `mmca.device.installationId`. A GUID per install is enough to tell two phones of the same model apart. It is deliberately not the push installation id kept by [`MauiPushRegistrationService`](#mauipushregistrationservice), because the push service replaces that id when the server reports a collision, and a device description must not change identity under it.
  - `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation. `ReportAsync` never throws: a non-success status and any exception both log and answer `false`, the session keeps its user-agent description, and the `false` is what lets the refresh backfill try again. The catch-all sits under a scoped `#pragma warning disable CA1031` with the reason inline: the report is best-effort.
  - `[Rubric §13, Observability & Operability]` assesses diagnosable failure paths. Both failures log at Warning through source-generated `[LoggerMessage]` methods, and the rejection carries the HTTP status code.
- **Walkthrough**
  - `InstallationIdKey`: the private preference key, `mmca.device.installationId`.
  - `ReportAsync(CancellationToken = default)`: builds a [`DeviceMetadata`](group-08-auth.md#devicemetadata) from the install id and six `DeviceInfo.Current` values (`Name`, `Model`, `Manufacturer`, and `Platform`, `Idiom`, `DeviceType` as strings); creates the named `"APIClient"` and `PutAsJsonAsync`s the record to the relative `auth/sessions/current/device` URI. A non-success status logs `LogReportRejected` and returns `false`; the inline comment names the expected 404 cases, a token minted before the session id (`sid`) claim shipped or a session that just ended, both fixed by the next refresh. Success returns `true`.
  - `GetOrCreateInstallationIdAsync(CancellationToken)` (private): returns the stored id when non-blank, otherwise creates `Guid.NewGuid().ToString("N")`, persists it through [`IDevicePreferences`](#idevicepreferences) and returns it.
  - Two `[LoggerMessage]` partials at Warning: report rejected with a status code and report failed.
- **Why it's built this way**: a browser session is described well enough by its user agent, so the web heads keep the inert [`NullDeviceMetadataReporter`](group-15-common-ui-framework.md#nulldevicemetadatareporter) registered by `AddDeviceCapabilityDefaults()` (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); only the native head has richer facts to send. Sending them over the session's own bearer token means the server needs no device id in the URL: the token already names the session. The per-head override follows the same last-registration-wins rule as every other capability ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).
- **Where it's used**: registered singleton as `IDeviceMetadataReporter` by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`); the comment above it records the two triggers and why the lifetime is singleton: the once-per-process backfill is tracked per reporter instance. The triggers are the sign-in path, [`AuthUIService`](group-15-common-ui-framework.md#authuiservice) through [`DeviceMetadataReporting`](group-15-common-ui-framework.md#devicemetadatareporting)`.ReportAsync`, and the token refresh, [`SecureStoreTokenStorageService`](group-15-common-ui-framework.md#securestoretokenstorageservice) through `DeviceMetadataReporting.ReportOncePerProcessAsync` until one report succeeds. Both waits are capped at three seconds.
- **Caveats / not-in-source**: the server handler for `auth/sessions/current/device` and the columns it writes are not in this class; the endpoint is on [`AuthControllerBase`](group-12-api-hosting-mapping.md#authcontrollerbase), and the record it receives is [`DeviceMetadata`](group-08-auth.md#devicemetadata). The class is `internal`, so a consumer reaches it only through the registration extension.

### MauiCapabilitiesJsModuleRegistration

> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Interop` · `MMCA.Common.UI.Maui/Capabilities/Interop/MauiCapabilitiesJsModuleRegistration.cs` · Level 2 · class (internal static)

- **What it is**: a one-method registration helper that adds the shared [CapabilitiesJsModule](#capabilitiesjsmodule) to a MAUI Blazor Hybrid head's container.
- **Depends on**: [CapabilitiesJsModule](#capabilitiesjsmodule) (`MMCA.Common.UI.Services.Capabilities`); `Microsoft.Extensions.DependencyInjection.Extensions` for `TryAddScoped`.
- **Concept introduced**: an optional dependency that fails silently is a registration bug, not a runtime one. The sign-in-link, confirm-email and reset-password pages read their credential out of the URL fragment through the module's `locationHashTake`, and resolve the module optionally, so a head that does not register it reads a null fragment: the sign-in-link page shows "This link is incomplete.", the confirm-email page falls back to its manual-entry form, and the reset-password page leaves its address and token fields empty. Because `BlazorWebView` serves the RCL static assets under `_content/` exactly like a browser host, the same JS module works unchanged inside the hybrid head.
  - `[Rubric §18, UI Architecture]`: the credential-link pages stay head-agnostic; the head-specific part is only which registration call puts the module in the container.
- **Walkthrough**: one member. `AddMauiCapabilitiesJsModule(this IServiceCollection services)` calls `services.TryAddScoped<CapabilitiesJsModule>()` and returns the same collection for chaining.
- **Why it's built this way**: `TryAdd` keeps one registration when a hybrid head has already called `AddBrowserDeviceCapabilities`. The guard works in that order only, because `AddBrowserDeviceCapabilities` itself uses a plain `AddScoped`. The class is kept free of MAUI APIs so the framework's net10.0/net11.0 test project can compile it as linked source, which is also why the `Microsoft.Extensions.DependencyInjection` using is conditional on a non-MAUI TFM.
- **Where it's used**: called at the end of `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), whose comment names the credential-link pages that need it. Covered by `MauiCapabilitiesJsModuleRegistrationTests` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Interop/MauiCapabilitiesJsModuleRegistrationTests.cs`).

### MauiCultureApplier
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Globalization` · `MMCA.Common.UI.Maui/Globalization/MauiCultureApplier.cs` · Level 2 · class (sealed)

- **What it is**: the hybrid-head implementation of [`ICultureApplier`](group-15-common-ui-framework.md#icultureapplier) ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)). When the user picks a language, it persists and activates the choice in process and force-reloads the `BlazorWebView` so every component re-renders under the new culture.
- **Depends on**: [`ICultureApplier`](group-15-common-ui-framework.md#icultureapplier) (the contract), [`MauiCultureStore`](#mauiculturestore) (persistence plus activation), [`SupportedCultures`](group-12-api-hosting-mapping.md#supportedcultures) (the allowlist), and `NavigationManager` (primary-constructor parameter).
- **Concept introduced, force-load as a re-render mechanism.** The class doc explains the reasoning: resource strings are resolved from `CultureInfo.CurrentUICulture` at render time, and Blazor exposes no API to re-render an entire component tree in place, so a full reload is the only way to make the switch visible everywhere at once. Inside a `BlazorWebView` this is cheap in a way it is not on the web: the force-load re-boots the Blazor app inside the WebView while the .NET process (and therefore the culture just set) stays alive. It also introduces the **head-specific replacement of a shared default**: the web default [`EndpointCultureApplier`](group-15-common-ui-framework.md#endpointcultureapplier) navigates to the server `/culture/set` endpoint, which on a hybrid head is resolved by the Blazor `Router`, matches no page, and renders the not-found page. `[Rubric §27, i18n]` assesses whether language is a first-class, switchable concern; this is the switch. `[Rubric §18, UI Architecture]` applies because one language-switcher component works on every head purely by resolving a different `ICultureApplier`.
- **Walkthrough**: `ApplyAsync(string culture, string returnPath, CancellationToken = default)` guards the culture string, then calls `MauiCultureStore.Save(culture)` and `MauiCultureStore.ApplyToProcess(culture)` only when `SupportedCultures.IsSupported(culture)` holds. The comment records that the pseudo locale is unreachable here: the switcher only offers it when `IHostEnvironment` reports Development, and a MAUI head registers no such service. Whether or not it switched, it resolves the target as `returnPath` or `/` when blank, calls `navigation.NavigateTo(target, forceLoad: true)`, and returns `Task.CompletedTask`. An unsupported culture therefore changes and saves nothing but still lands on the return path, as the web endpoint does.
- **Why it's built this way**: the ordering comment is the load-bearing part: persist and activate BEFORE the reload, so the new culture is already the process default when the tree re-renders. Doing it the other way would reload under the old culture. The comment also points at [`MauiCultureStore`](#mauiculturestore)'s `ApplyToProcess` remarks for why assigning `CurrentUICulture` here would pin the app to its startup language for the rest of the session. The navigation is unconditional because every caller, the login page included, leaves the whole navigation to the applier: skipping it for an unsupported stored language would strand a signed-in user on the login page.
- **Where it's used**: registered scoped as `ICultureApplier` by `UseMauiCulture()` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`), which is itself already called by `UseMauiDeviceCapabilities()` (folded in deliberately so no head can be left half-configured); its doc asks for the call after `AddUIShared`, so the plain `Add` is the last registration. Consumed by the shared `CultureSwitcher` component and by [`PostSignInNavigator`](group-15-common-ui-framework.md#postsigninnavigator). `MauiCultureApplierTests` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Culture/MauiCultureApplierTests.cs`) compiles this file as a linked source over a fake culture store, and pins the order (saved, active, then the page is left), the landing for an unsupported culture, and a sign-in with an unsupported stored language.

### MauiCultureInitializer
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Globalization` · `MMCA.Common.UI.Maui/Globalization/MauiCultureInitializer.cs` · Level 2 · class (sealed)

- **What it is**: the startup half of hybrid-head localization ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)): an `IMauiInitializeService` that restores the persisted culture while the app is being built, before any window or page exists.
- **Depends on**: [`MauiCultureStore`](#mauiculturestore) (`Resolve` plus `ApplyToProcess`) and the MAUI `IMauiInitializeService` hook.
- **Concept introduced**: the **pre-window initialization hook**. `IMauiInitializeService.Initialize` runs inside `MauiAppBuilder.Build()`, before any window or page exists, and the class doc names the two consequences that make it the right place: the very first Blazor render already happens under the correct culture (no flash of the wrong language), and the user does not have to re-pick their language on every launch. It is the hybrid counterpart to the WASM head's [`MmcaCultureBootstrap`](group-15-common-ui-framework.md#mmcaculturebootstrap). `[Rubric §27, i18n]` assesses end-to-end language support including startup; without this, a hybrid head has no culture state of its own and always starts at the device locale, which is why persisting the choice in [`MauiCultureApplier`](#mauicultureapplier) alone is not enough.
- **Walkthrough**: one member. `Initialize(IServiceProvider services)` is an expression body calling `MauiCultureStore.ApplyToProcess(MauiCultureStore.Resolve())`. The `services` parameter is unused, and the remarks say why: the culture lives in device preferences and process state, both reachable without DI, so the parameter belongs to the interface rather than to this restore.
- **Why it's built this way**: `Initialize` is synchronous, and that is what makes [`MauiCultureStore`](#mauiculturestore) read `Preferences.Default` directly rather than through the async [`IDevicePreferences`](#idevicepreferences) contract. The pre-window timing is what gets the first render right. The same timing is why a registration made during app construction must take its localized strings as delegates rather than as resolved text: [`MauiBarcodeScannerService`](#mauibarcodescannerservice)'s doc records the identical hazard (`MMCA.Common.UI.Maui/Capabilities/Media/MauiBarcodeScannerService.cs`).
- **Where it's used**: registered as a singleton `IMauiInitializeService` by `UseMauiCulture()` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`), alongside [`MauiCultureApplier`](#mauicultureapplier). MAUI invokes it during `MauiAppBuilder.Build()`; nothing in app code calls it directly.

### DependencyInjection
> MMCA.Common.UI · `MMCA.Common.UI.Services.Capabilities` · `MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs` · Level 4 · class (static, `extension(IServiceCollection)` block)

- **What it is**: the composition root for this entire group. One static class holding two registration helpers: `AddDeviceCapabilityDefaults()` fills the container with a safe default for every capability contract, and `AddBrowserDeviceCapabilities()` overrides the subset a browser can really do.
- **Depends on**: every capability contract `MMCA.Common.UI` ships (the three contracts the MAUI package keeps for itself are not among them), imported through the per-concern capability namespaces (`Accessibility`, `Auth`, `DeviceStatus`, `DeviceStorage`, `Files`, `Geo`, `Interop`, `Media`, `Navigation`, `Notifications`), plus `MMCA.Common.UI.Services.Auth.Devices` for the device-metadata reporter pair; `Microsoft.Extensions.DependencyInjection` and its `Extensions` namespace for the `TryAdd*` helpers.
- **Concept introduced**: **two-phase, last-registration-wins capability selection**. This is the mechanism every other section in this chapter refers back to, so read the two phases as one story. Phase one: `AddUIShared` calls `AddDeviceCapabilityDefaults()`, which `TryAdd`-registers a null or neutral implementation for every contract. `TryAdd` is what makes this idempotent: a host that calls `AddUIShared` twice does not double-register, and an app that pre-registered its own implementation before `AddUIShared` keeps it. Phase two: the head calls its own override helper after `AddUIShared`, using a plain `Add` rather than `TryAdd`, and because .NET DI resolves the last registration for a single-service request, the real implementation wins. Browser overrides live in this same file; native overrides ship separately in the `MMCA.Common.UI.Maui` package as `AddMauiDeviceCapabilities`, which is what keeps `MMCA.Common.UI` free of any MAUI reference.
  - `[Rubric §1, SOLID]` §1 assesses SOLID adherence. Open/Closed shows up concretely: adding a fourth head means adding a new `AddXDeviceCapabilities()` helper, not editing shared components or this defaults table.
  - `[Rubric §2, Design Patterns]` §2 assesses whether classic patterns earn their keep. This is Strategy selected by the container, with Null Object as the default strategy (see [NullGeocodingService](#nullgeocodingservice) for the null-object shape taught in full).
  - `[Rubric §22, Responsive / Cross-Browser]` §22 assesses graceful behavior across heads. The point of the defaults table is that no shared component can ever fail to resolve a capability, whichever head it renders in, including during prerender before JS exists.
  - `[Rubric §14, Testability]` §14 assesses how easily the production wiring can be reproduced in a test. `AddDeviceCapabilityDefaults()` is public precisely so a consumer's bUnit base can register the same set the host gets, instead of hand-mirroring a list that rots the moment a new contract ships here.
  - `[Rubric §33, Developer Experience]` §33 assesses how obvious the right thing is to do. The ordering rule (overrides after `AddUIShared`) is stated in the class XML doc rather than left to be discovered, and each non-obvious lifetime choice carries an inline comment at its registration.
- **Walkthrough**
  - `public static class DependencyInjection` with a single `extension(IServiceCollection services)` block, the C# extension-member syntax this workspace uses for almost all DI registration.
  - `AddDeviceCapabilityDefaults()` is public, and the XML doc says why: consumer bUnit test bases call it directly. The shared framework base `BunitComponentTestBase` in `MMCA.Common.Testing.UI` does so (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs`), and ADC's component tests inherit it, either through a module base (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/BunitTestBase.cs`) or directly (`MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Components/ComponentsSnapshotTests.cs`). Production hosts still get it through `AddUIShared`. The body is grouped by lifetime and rationale:
    - Stateless no-op singletons, sixteen `TryAddSingleton` calls, covering connectivity, share, clipboard, haptics, map navigation, geolocation, geocoding, external links, text-to-speech, accessibility announcements, local notifications, screenshots, battery, biometrics, speech-to-text, and the external auth broker. The local cache store is one more, registered just after the passkey default.
    - Passkeys (ADR-139): [IPasskeyCapability](#ipasskeycapability) defaults to [UnavailablePasskeyCapability](#unavailablepasskeycapability), and the comment says what that buys: unless a browser head overrides it, a MAUI head (no native passkey support yet) hides the passkey button and the add-passkey action.
    - Push (ADR-044): [IPushRegistrationService](#ipushregistrationservice) and [IPushDeviceTokenProvider](#ipushdevicetokenprovider) both default to inert, with the comment recording the deliberate split, UI.Maui overrides the registration service by itself, while the token provider is a separate call the app makes (`AddMauiPushDeviceTokenProvider`, also in UI.Maui), inert until real FCM or APNs credentials are configured.
    - Device metadata: [`IDeviceMetadataReporter`](group-15-common-ui-framework.md#idevicemetadatareporter) defaults to [`NullDeviceMetadataReporter`](group-15-common-ui-framework.md#nulldevicemetadatareporter), because web sessions are described from the user agent; UI.Maui overrides it with [MauiDeviceMetadataReporter](#mauidevicemetadatareporter).
    - Media picking (ADR-045): [IMediaPickerService](#imediapickerservice) defaults to null because web heads render `InputFile` instead.
    - Barcode scanning: [IBarcodeScannerService](#ibarcodescannerservice) defaults to null because there is no browser primitive, and the native override is opt-in (`UseCommonBarcodeScanner` in UI.Maui), so even a MAUI head keeps the default until it asks for the camera.
    - Sensitive file hand-off (the personal-data export): [ISensitiveFileSaver](#isensitivefilesaver) defaults to [NullSensitiveFileSaver](#nullsensitivefilesaver), which presents nothing; the comment records that browser heads save through `file-download.js` while MAUI heads stage the file in their own purged folder and share it.
    - `IDevicePreferences` is the first of two `TryAddScoped` registrations, and the comment says why: on Blazor Server the in-memory fallback must hold per-circuit (per-user) state, never cross-user state.
    - [IDeepLinkDispatcher](#ideeplinkdispatcher) is a singleton by contract because native code publishes into it from outside any scope; web heads have no native publishers, so the shared buffer is simply inert there.
    - [SameRouteDeepLinkNotifier](#sameroutedeeplinknotifier) is the second `TryAddScoped`, registered as a concrete type with no interface; the comment scopes it per circuit or WebView as the open page's signal for a fragment-only deep link.
    - [IAppLifecycleNotifier](#iapplifecyclenotifier) is registered singleton for the same reason as the deep-link dispatcher, stated by a comment reusing its rationale: the native window's background/foreground callbacks run outside any scope, and the app-lock overlay listens for them so it can re-arm.
  - `AddBrowserDeviceCapabilities()` is what a Blazor Server or WebAssembly host calls after `AddUIShared`. It registers [CapabilitiesJsModule](#capabilitiesjsmodule) scoped first so the seven adapters built on it share one JS module import per scope or circuit, then overrides nine contracts with `AddScoped`: share, clipboard, external links, accessibility announcer, connectivity, device preferences, local cache store, map navigation, and the sensitive file saver ([BrowserSensitiveFileSaver](#browsersensitivefilesaver)). A tenth, [IPasskeyCapability](#ipasskeycapability) to [BrowserPasskeyCapability](#browserpasskeycapability), is scoped because it holds the circuit's WebAuthn autofill callback. Everything else keeps its null default, which is why web heads have no geolocation, geocoding, speech, media picker, device-metadata report, or local notifications.
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) is cited on the class itself, with [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html) and [ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html) cited inline for the push and media groups, and ADR-139 for passkeys. The `TryAdd`-then-`Add` ordering is what lets one shared component tree run on three heads with no component detecting its host to pick a capability, and the scoped-versus-singleton split is driven by one question asked per contract: does this hold per-user state on a Blazor Server circuit?
- **Where it's used**: called by `AddUIShared`. The public browser helper is called on the Blazor Server side by the shared web-host composition in `MMCA.Common.UI.Web`, right after `AddUIShared` (`MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`), and directly by three `Program.cs` files: the ADC and Store WebAssembly clients (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/Program.cs`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web.Client/Program.cs`) and the Helpdesk web host (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs`).
- **Caveats / not-in-source**: the MAUI-side helper (`AddMauiDeviceCapabilities`) is not in this file; it ships in the `MMCA.Common.UI.Maui` package, which is deliberately outside `MMCA.Common.slnx` and built by dedicated windows jobs ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).

### MauiPushRegistrationService
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Notifications` · `MMCA.Common.UI.Maui/Capabilities/Notifications/MauiPushRegistrationService.cs` · Level 2 · class (sealed partial, primary constructor, `IDisposable`)

- **What it is**: the MAUI implementation of [`IPushRegistrationService`](#ipushregistrationservice) ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)): it orchestrates registering *this device* with the server by asking the registered token provider for a platform push token, minting and remembering a stable installation id, and syncing that pair to the API's `Notifications/Devices` endpoints. Registration and unregistration are serialized behind one one-slot `SemaphoreSlim`, which is why the class also implements `IDisposable`.
- **Depends on**: [`IPushDeviceTokenProvider`](#ipushdevicetokenprovider) (the permission prompt and token source, which the app opts in to), `IHttpClientFactory`, [`IDevicePreferences`](#idevicepreferences) (durable storage for the installation id), and `ILogger<MauiPushRegistrationService>`, all four taken by the primary constructor; plus [`PushDeviceToken`](#pushdevicetoken), `System.Net.Http.Json`, `System.Threading.SemaphoreSlim`, and source-generated `[LoggerMessage]` partials.
- **Concept introduced, the orchestrator adapter.** Most native adapters in this chapter wrap one platform static. This one wraps none: it is a *composition* of three injected services plus an HTTP call, and it is the type that makes the two-part push design from [`IPushDeviceTokenProvider`](#ipushdevicetokenprovider) concrete. The framework ships the whole registration pipeline (this class), the app registers a credentialed token source, and until it does, `GetTokenAsync` returns `null` and `RegisterCoreAsync` exits at its first check. "Wired but inert" is not a special mode, it is just this early return.
  - The second idea here is the **client-generated installation id**. The device, not the server, mints a `Guid` (in `CreateInstallationIdAsync`) and persists it in device preferences under a fixed key, so one physical install keeps one server-side device row across token rotations and re-registrations. Using `PUT` rather than `POST` against `Notifications/Devices` (`PutInstallationAsync`) is what makes re-registration idempotent. If the server answers `409 Conflict` (it already holds that id for another user's device, which a restored backup or a copied preference store can cause), `RegisterCoreAsync` mints a fresh id, persists it first so later passes and the logout delete use it, and retries the `PUT` once.
  - The third idea is **serializing the whole registration, not just the id creation, and putting the delete behind the same lock**. Two registration passes can genuinely overlap: `OnNewToken` fires one on a Firebase thread while the login pass runs one from the renderer, and with an empty preference store (an iOS reinstall keeps the Keychain session but not the preferences) both would mint an installation id and `PUT` it, leaving two server rows for one device. The remark also records why a lock around id creation alone is not enough: both passes would still `PUT`, one with a stale id. So `RegisterAsync` holds `_registration` across the entire `RegisterCoreAsync` call and releases it in a `finally`. The interactive permission prompt (`tokenProvider.RequestPermissionAsync`) deliberately runs *before* the lock and has no time bound, so a user still reading the dialog never holds up a sign-out; everything inside the lock is non-interactive and bounded, because the token providers time out their platform wait.
  - The fourth idea is a **bounded wait on the delete side**. `UnregisterAsync` takes the same lock, and its remark gives the sign-out race it closes: a registration still in flight (a Firebase `OnNewToken` pass) could otherwise `PUT` after the `DELETE` and leave a live device row bound to the signed-out user, and waiting for it also means the delete names the id that registration settled on, including one it minted after a 409. The wait is capped by `UnregisterLockWait`, an internal `init` property defaulting to 5 seconds and kept well under the 10 s sign-out step budget so the `DELETE` itself still fits. On timeout the `DELETE` still goes out for the stored installation id, without the lock: the remark weighs deleting a row a stuck pass may still touch as the lesser risk than leaving it bound to the signed-out user.
  - `[Rubric §29, Resilience & Business Continuity]` assesses degradation: registration is explicitly a best-effort side channel that never throws. Both public methods funnel every exception into a warning log and a `false` or void return, so a failed registration can never break a login, a sign-out or a page render, and a registration stuck on the platform delays sign-out by at most `UnregisterLockWait`. Because each semaphore wait sits inside its method's outer `try`, a cancelled wait is caught the same way.
  - `[Rubric §13, Observability & Operability]` assesses diagnostics quality. The four failure paths and the lock-timeout path log through source-generated `[LoggerMessage]` methods at Warning; a rejected registration logs the actual HTTP status code, taken from the final attempt after any conflict retry, a rejected `DELETE` logs its status code too, and a timed-out unregistration lock logs the seconds it waited, which is the difference between a debuggable failure and a silent one.
  - `[Rubric §11, Security]` assesses credential handling. The class holds no push credentials at all: it receives an already-minted platform token and sends it over the authenticated `"APIClient"` HTTP client.
- **Walkthrough**
  - The primary constructor takes the four dependencies; `InstallationIdKey` is the fixed preference key `mmca.push.installationId`; `_registration` is a `SemaphoreSlim(1, 1)`; `UnregisterLockWait` is an internal `TimeSpan` with `init`, defaulting to `TimeSpan.FromSeconds(5)`.
  - `IsSupported`: a constant `true`.
  - `RegisterAsync(CancellationToken = default)`: awaits `tokenProvider.RequestPermissionAsync` outside the lock, then `_registration.WaitAsync`, runs `RegisterCoreAsync` and releases the semaphore in a `finally`; any exception is logged and turned into `false`.
  - `Dispose()`: disposes the semaphore.
  - `RegisterCoreAsync(CancellationToken)` (private): gets the token and returns `false` if there is none; resolves or creates the installation id; creates the named `"APIClient"` in a `using`; calls `PutInstallationAsync`; on `HttpStatusCode.Conflict` creates a fresh installation id and `PUT`s again once; logs and returns `false` when the final status is outside 200-299, otherwise `true`.
  - `PutInstallationAsync(HttpClient, string, PushDeviceToken, CancellationToken)` (private static): `PUT`s an anonymous body of installation id, `Platform`, and `PushChannel` to the relative `Notifications/Devices` URI, disposes the response, and returns only its `HttpStatusCode`.
  - `UnregisterAsync(CancellationToken = default)`: awaits `_registration.WaitAsync(UnregisterLockWait, cancellationToken)`; when that returns `false` it logs the timeout and carries on without the lock; runs `UnregisterCoreAsync` and, in the `finally`, releases the semaphore only if it acquired it; any exception is logged as an unregistration failure.
  - `UnregisterCoreAsync(CancellationToken)` (private): reads the stored installation id and returns early when there is none; otherwise `DELETE`s `Notifications/Devices/{id}` with the id URL-escaped over the `"APIClient"`. A status outside 2xx is logged as a warning and otherwise ignored, so sign-out goes on; per the test's comment that log is the only trace that the server still holds a live device row for the signed-out user. It does not clear the stored id, so a later re-register reuses the same installation.
  - `GetOrCreateInstallationIdAsync(CancellationToken)` (private): returns the stored id when non-blank, else delegates to `CreateInstallationIdAsync`.
  - `CreateInstallationIdAsync(CancellationToken)` (private): generates `Guid.NewGuid().ToString("N")`, persists it through [`IDevicePreferences`](#idevicepreferences), and returns it. Both id methods are reached only from `RegisterCoreAsync`, so they always run under the semaphore.
  - Five `[LoggerMessage]` partial declarations at Warning level: registration rejected with a status code, registration failed, unregistration lock timed out after a number of seconds, unregistration rejected with a status code, unregistration failed.
  - Tests: `MauiPushRegistrationServiceTests` compiles this file as a linked source (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/MMCA.Common.UI.Tests.csproj`) and pins the conflict retry, the single-retry cap, keeping the id on a non-conflict rejection, `UnregisterAsync_WaitsForARegistrationInFlight_SoTheDeleteComesLast`, `UnregisterAsync_WhileThePermissionPromptIsOpen_DeletesWithoutWaiting`, `UnregisterAsync_WhenARegistrationHoldsTheLockPastTheBound_StillDeletesTheStoredId`, `RegisterAsync_RequestsPermissionBeforeFetchingTheToken`, `UnregisterAsync_WhenTheServerRefusesTheDelete_LogsOneWarningWithTheStatus`, and `UnregisterAsync_WhenTheRowIsGone_LogsNoWarning` (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Notifications/MauiPushRegistrationServiceTests.cs`).
- **Why it's built this way**: [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html). Splitting "how do I get a token" (app-owned, credentialed) from "how do I tell the server about it" (framework-owned, this class) is what lets the framework ship a complete, tested push path that carries no vendor keys, and the registration comment in the composition root records the same split (`MMCA.Common.UI.Maui/DependencyInjection.cs`).
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), overriding [`NullPushRegistrationService`](#nullpushregistrationservice) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). The token provider it calls stays [`NullPushDeviceTokenProvider`](#nullpushdevicetokenprovider) (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`) unless the app registers a credentialed one, for which UI.Maui ships the opt-in `AddMauiPushDeviceTokenProvider()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`): FCM on Android, APNs on iOS and MacCatalyst, each configuration-gated so a head with no push configuration stays inert even after calling it. `RegisterAsync` is called by the shared `PushRegistrationListener` component and by `MauiFirebaseMessagingService` on a token rotation; `UnregisterAsync` is called by [`AuthUIService`](group-15-common-ui-framework.md#authuiservice) at sign-out. [`DeleteMyAccountButton`](group-15-common-ui-framework.md#deletemyaccountbutton) calls both.
- **Caveats / not-in-source**: the server side of `Notifications/Devices` (the `PUT` and `DELETE` actions) is not in this class or this chapter; it is [`DevicesController`](group-10-notifications.md#devicescontroller) in `MMCA.Common.API`, over an `IPushDeviceRegistrar`. The `"APIClient"` named client's base address and auth handler are configured by `AddUIShared`, not here.

### NotificationTapRoute
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Notifications` · `MMCA.Common.UI.Maui/Capabilities/Notifications/NotificationTapRoute.cs` · Level 4 · class (internal static partial)

- **What it is**: the shape rule for the route a local notification carries to its tap ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html), [ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)). The route is checked twice: when the notification is scheduled (`EnsureSchedulable`), so a caller bug fails where it was written, and when the tap arrives (`TryPublish`), so a route that is not safe to publish is dropped instead of thrown out of the platform's tap callback.
- **Depends on**: [`DeepLinkDispatcher`](#deeplinkdispatcher)`.TryComposeRoute`, the rule it applies; [`IDeepLinkDispatcher`](#ideeplinkdispatcher), which it publishes into; `Microsoft.Extensions.Logging.ILogger` and a source-generated `[LoggerMessage]` partial. It uses no MAUI API, which is why the test project compiles it as a linked source file (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/MMCA.Common.UI.Tests.csproj`).
- **Concept introduced, one rule checked at both ends of a round trip.** A local notification stores its route in the platform's `ReturningData` and hands it back on tap, so the route leaves the app and comes back through a platform callback. The class applies the same predicate on the way out and on the way back, but with opposite failure modes. On the way out the caller is app code that can be fixed, so a bad route throws `ArgumentException` at scheduling time. On the way back the caller is the platform's tap callback, where an escaping exception reaches the process-wide unhandled-error handler, so a bad route is logged and dropped and the method returns `false`. The predicate is a shared one: both checks are `DeepLinkDispatcher.TryComposeRoute`, the rule `PlatformDeepLinks` applies to app links: an app-relative path whose percent-decoded path is also safe for the router.
  - `[Rubric §11, Security]` assesses input validation at a trust boundary. The tapped route is data handed back by the platform, and it is validated with the same shape and decoded-path rule as an app link before it can reach navigation.
  - `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation. `TryPublish` never throws for a bad route: a malformed tap costs one navigation, not the process-wide unhandled-error path.
  - `[Rubric §13, Observability & Operability]` assesses diagnosable failure paths. A dropped route logs one Warning carrying only the route's length, so the drop is visible without writing the route itself, query and fragment included, to the log.
- **Walkthrough**
  - `EnsureSchedulable(string? route)`: a no-op for a `null` or empty route; otherwise throws `ArgumentException` (parameter name `route`, message "must be an app-relative path beginning with a single '/', with no scheme, backslash or control character") when `IsPublishable` rejects it. It tests `string.IsNullOrEmpty`, so a whitespace-only route counts as present and is refused.
  - `TryPublish(IDeepLinkDispatcher dispatcher, string? route, ILogger logger)`: null-guards the dispatcher and the logger; returns `false` without logging for a `null` or whitespace route, the ordinary tap on a notification that carries none; logs `LogDroppedRoute` with `route.Length` and returns `false` when `IsPublishable` rejects it; otherwise calls `dispatcher.Publish(route)` and returns `true`.
  - `IsPublishable(string route)` (private): splits at the first `#` into the part before it and the fragment, splits that part at the first `?` into path and query, keeping every part still encoded, and returns `DeepLinkDispatcher.TryComposeRoute(path, query, fragment, out _)`. Splitting rather than passing the whole string as the path is what lets `TryComposeRoute` apply its decoded-path check to the path alone.
  - `LogDroppedRoute(ILogger, int routeLength)`: Warning, "Dropped a notification tap whose route ({RouteLength} characters) is not an app-relative route".
- **Why it's built this way**: [`DeepLinkDispatcher`](#deeplinkdispatcher)`.Publish` throws `ArgumentException` for a route that is not app-relative, so publishing a stored route straight from the tap callback would turn a bad route into an unhandled exception on the platform's thread. Asking `TryComposeRoute` first, as `PlatformDeepLinks` does for app links (see [`DeepLinkDispatcher`](#deeplinkdispatcher)), keeps one rule for both sources. Repeating the check at scheduling time moves the failure to the line that built the bad route, which [`MauiLocalNotificationService`](#mauilocalnotificationservice) documents on `ScheduleAsync` (`MMCA.Common.UI.Maui/Capabilities/Notifications/MauiLocalNotificationService.cs`).
- **Where it's used**: `MauiLocalNotificationService.ScheduleAsync` calls `EnsureSchedulable` on the request's `DeepLinkRoute` (`MMCA.Common.UI.Maui/Capabilities/Notifications/MauiLocalNotificationService.cs`). `DeviceCapabilitiesInitializer` subscribes to `LocalNotificationCenter.Current.NotificationActionTapped` (`MMCA.Common.UI.Maui/DeviceCapabilitiesInitializer.cs`), ignores a dismissal, and passes the tapped request's `ReturningData` to `TryPublish`. `NotificationTapRouteTests` pins publishing an app-relative route, dropping and logging an unsafe one without throwing, ignoring a tap with no route, and both schedule-time outcomes (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Capabilities/Notifications/NotificationTapRouteTests.cs`).
- **Caveats / not-in-source**: the class is `internal`, so in the package it is reached only through those two callers. No ADR names it; the ADRs above are the ones its class doc cites.

### MauiLocalNotificationService
> MMCA.Common.UI.Maui · `MMCA.Common.UI.Maui.Capabilities.Notifications` · `MMCA.Common.UI.Maui/Capabilities/Notifications/MauiLocalNotificationService.cs` · Level 5 · class (sealed)

- **What it is**: the MAUI adapter for [`ILocalNotificationService`](#ilocalnotificationservice): it schedules, replaces, and cancels on-device reminders through the `Plugin.LocalNotification` package, with no backend involvement.
- **Depends on**: [`ILocalNotificationService`](#ilocalnotificationservice) and [`LocalNotificationRequest`](#localnotificationrequest); [`NotificationTapRoute`](#notificationtaproute) for the schedule-time route check; the `Plugin.LocalNotification` NuGet package (`LocalNotificationCenter`, `NotificationRequest`, `NotificationRequestSchedule`, `AndroidScheduleOptions`).
- **Concept introduced, translation from a framework request record to a platform request object.** Many adapters in this chapter forward a primitive and translate a result. This one translates a *whole payload* in the other direction, which is exactly why [`LocalNotificationRequest`](#localnotificationrequest) exists as a framework record: shared feature code never touches `NotificationRequest`. Two mapping decisions are worth knowing.
  - The framework `Id` becomes the platform `NotificationId` verbatim, which is what makes the contract's "scheduling the same id replaces the pending entry" rule work: replacement is the platform's own id semantics, not extra bookkeeping here.
  - The optional `DeepLinkRoute` is carried in the platform's `ReturningData` field, defaulted to an empty string when absent. That is the payload the tap handler later reads. Crucially, this class does not route the tap: the class doc records that taps are routed to [`IDeepLinkDispatcher`](#ideeplinkdispatcher) by the package bootstrap, not here, and that bootstrap goes through [`NotificationTapRoute`](#notificationtaproute)`.TryPublish` (`MMCA.Common.UI.Maui/DeviceCapabilitiesInitializer.cs`). What this class does own is the other half of that rule: `ScheduleAsync` refuses a route that could never be published, documented as an `ArgumentException` so a caller bug fails when the reminder is scheduled rather than when the attendee taps it.
  - `[Rubric §26, Front-End Security]` assesses permission-gated features. Permission maps to Android 13+ `POST_NOTIFICATIONS` and iOS notification authorization, and the adapter checks before it asks.
  - `[Rubric §17, DevOps]` and `[Rubric §32, Dependency & Supply-Chain]` are both lightly relevant through one line of the class doc: scheduling uses inexact platform alarms deliberately, avoiding `SCHEDULE_EXACT_ALARM` because of Play policy. That is a store-compliance constraint expressed in code, carried by a third-party package the framework pins. The cost of inexact alarms is lateness under Doze, and the plugin drops any alarm more than `AllowedDelay` past `NotifyTime` (default 1 minute), so the adapter widens that window to a 15-minute cap through a private `static readonly` `LateDeliveryWindow` field: a late reminder is still useful, one past the window is stale, and the service does not know the caller's lead time.
- **Walkthrough**
  - `IsSupported`: a constant `true`.
  - `RequestPermissionAsync(CancellationToken = default)`: returns `true` immediately if `AreNotificationsEnabled()` already reports enabled, otherwise calls `RequestNotificationPermission()`. An `InvalidOperationException` is caught and reported as not permitted.
  - `ScheduleAsync(LocalNotificationRequest request, CancellationToken = default)`: null-guards the request; runs [`NotificationTapRoute`](#notificationtaproute)`.EnsureSchedulable(request.DeepLinkRoute)`, which throws `ArgumentException` for a route that is set but not app-relative; **silently returns for a delivery time at or before now**, which is where the contract's "requests in the past are ignored" rule is actually enforced; builds the platform `NotificationRequest` from the four mapped fields plus a `NotificationRequestSchedule` carrying `NotifyTime` and an Android `AllowedDelay` of `LateDeliveryWindow`; then calls `Show` inside a try that swallows `InvalidOperationException`, whose comment names the case as permission revoked mid-session, leaving the reminder a no-op. The route check runs before the past-time check, so a bad route throws even for a request that would have been ignored.
  - `CancelAsync(IReadOnlyCollection<int> ids, CancellationToken = default)`: null-guards, skips the platform call entirely for an empty collection, and otherwise spreads the ids into the platform `Cancel` with a collection expression. The work is synchronous behind an async signature, so it returns `Task.CompletedTask`.
  - `CancelAllAsync(CancellationToken = default)`: `CancelAll()` then `Task.CompletedTask`.
  - None of the four methods uses its `CancellationToken`.
  - Tests: `MauiLocalNotificationServiceLateDeliveryTests` reads this file as an embedded resource to pin the Android late-delivery window (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/MMCA.Common.UI.Tests.csproj`).
- **Why it's built this way**: [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) for the per-head selection. On-device reminders need no server round trip, so the entire capability is native-only and web heads keep [`NullLocalNotificationService`](#nulllocalnotificationservice); routing the tap through the shared dispatcher rather than through this class keeps navigation in one place regardless of which native source produced the tap.
- **Where it's used**: registered as a singleton by `AddMauiDeviceCapabilities()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), overriding the null default (`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). The preferred host entry point is `builder.UseMauiDeviceCapabilities(...)` on [`HostingDependencyInjection`](#hostingdependencyinjection), which additionally wires the `Plugin.LocalNotification` lifecycle hooks this adapter relies on (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`).


---
[⬅ ADC Application Host, UI Shell & Cross-Module Composition](group-25-adc-host-composition.md)  •  [Index](00-index.md)  •  [Common AI Integration ➡](group-27-common-ai-integration.md)
