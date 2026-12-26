# 25. ADC Application Host, UI Shell & Cross-Module Composition

**What this chapter covers.** Every ADC module described so far (Conference, Engagement, Identity,
Notification) is *consumed* somewhere. This chapter is that somewhere: the **client tier** of ADC,
the code that turns the per-module Razor Class Libraries (`MMCA.ADC.{Module}.UI` for Conference,
Engagement and Identity) and the framework UI packages
([`MMCA.Common.UI`](group-15-common-ui-framework.md), which also carries the Notification UI, and its
MAUI companion) into running applications, and composes every conference module into one shell. Two
application shapes are built from the same component set: a **Blazor Web** app (Server prerender plus a
WebAssembly client) and a **.NET MAUI Blazor Hybrid** native app for Android, iOS, macOS (Catalyst),
and Windows. The types this group owns are deliberately thin: the MAUI-only services
([`AppActionRouteMap`](#appactionroutemap), [`AppActionsInitializer`](#appactionsinitializer) and
[`AppActionTitleRefresher`](#appactiontitlerefresher)), the MAUI-head composition and native entry
surfaces ([`DeviceUIModule`](#deviceuimodule),
[`WebAuthenticatorCallbackActivity`](#webauthenticatorcallbackactivity), and
[`NowNextWidgetProvider`](#nownextwidgetprovider) with its
[`NowNextWidgetContent`](#nownextwidgetcontent) and [`NowNextWidgetSession`](#nownextwidgetsession)
records), and the MAUI
bootstrap chain ([`MauiProgram`](#mauiprogram), the cross-platform [`App`](#app),
[`MainPage`](#mainpage), and the per-OS entry points [`MainActivity`](#mainactivity),
[`MainApplication`](#mainapplication), [`AppDelegate`](#appdelegate) with its iOS window-scene
partner [`SceneDelegate`](#scenedelegate), the iOS [`Program`](#program), and the WinUI
[`App`](#app-1)). The heavy lifting lives below them in the
modules, in [`MMCA.Common.UI`](group-15-common-ui-framework.md), and in the
[device-capability layer](group-26-device-capability-layer.md); this chapter is about **wiring and
hosting**, the half of "UI architecture" the modules cannot do for themselves. File paths in this
chapter are given as the unit table gives them, relative to `MMCA.ADC/Source/Hosts/UI/`.

**Three hosts, one shared component set.** The central idea, taught in
[primer §2, "Write-once UI, render everywhere"](00-primer.md#2-architectural-styles-this-codebase-commits-to),
is that a page is authored **once** as a Razor component in a module's UI library and then rendered
by every host without per-platform reimplementation. There are three host projects under
`MMCA.ADC/Source/Hosts/UI/`: `MMCA.ADC.UI.Web` (the Blazor **Server** host, SSR prerender plus the
interactive Server circuit), `MMCA.ADC.UI.Web.Client` (the Blazor **WebAssembly** client, compiled
to run in the browser), and `MMCA.ADC.UI` (the **.NET MAUI** host, which packages the same
components into a native app and renders them in a `BlazorWebView`). Read the three composition
roots side by side (`MMCA.ADC.UI.Web/Program.cs`, `MMCA.ADC.UI.Web.Client/Program.cs`,
`MMCA.ADC.UI/MauiProgram.cs`) and the family resemblance is obvious: the same MudBlazor
registration, the same `AddUIShared(...)`, the same four conditional module registrations, then a
short tail of host-specific adapters. On the Server head the first two run inside the framework's
composed `AddMmcaBlazorWebHost` call
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`): the
registration and pipeline order every Blazor web head shares lives in that framework package, and
the head's `Program.cs` keeps only what ADC decides. `[Rubric §18, UI Architecture]` assesses
cohesive, composable components and a clean host/shell split; `[Rubric §22, Responsive &
Cross-Browser/Device]` assesses that one UI renders correctly across browsers and devices. Both are
embodied by this single-component-set, multi-host design: adding a platform is "add a host that
references the shared libraries", not "fork the UI". The MAUI head makes the point literally in
XAML: its `BlazorWebView` mounts the shared `MMCA.Common.UI` `Routes` component at `#app`
(`MMCA.ADC.UI/MainPage.xaml`), the same router the browser heads run.

**The shared-vs-host boundary: interfaces in Common, implementations per host.** The reason one
component can run in three places is that everything platform-specific hides behind interfaces
declared in [`MMCA.Common.UI`](group-15-common-ui-framework.md). A component never asks "am I on
MAUI?"; it asks an injected abstraction, and each host supplies the adapter. `[Rubric §1, SOLID]`
(Dependency Inversion) and `[Rubric §3, Clean Architecture]` are visible right here: the shared
library defines the contracts, the host supplies the adapters, and the framework depends on nothing
host-specific. **Home-page content**:
[`IHomePageContent`](group-15-common-ui-framework.md#ihomepagecontent) lets the shared `/` route
render an app-specific landing page, and all three heads register the same
[`ADCHomePageContent`](group-21-conference-ui.md#adchomepagecontent) from Conference's UI library
(web `MMCA.ADC.UI.Web/Program.cs` and `MMCA.ADC.UI.Web.Client/Program.cs`, MAUI
`MMCA.ADC.UI/MauiProgram.cs`). **Token storage**:
[`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice) abstracts where JWTs
live, and each head picks its implementation in one line: `AddCommonMauiTokenStorage()` on MAUI
(`MMCA.ADC.UI/MauiProgram.cs`, backed by the framework's
[`SecureStoreTokenStorageService`](group-15-common-ui-framework.md#securestoretokenstorageservice)
over the [`MauiSecureTokenStore`](group-26-device-capability-layer.md#mauisecuretokenstore) adapter, `MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`),
`AddCommonServerTokenStorage()` on the Server head (inside the composed call, `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`, backed by
[`ServerTokenStorageService`](group-15-common-ui-framework.md#servertokenstorageservice)), and an
explicit [`WasmTokenStorageService`](group-15-common-ui-framework.md#wasmtokenstorageservice)
registration in the browser client (`MMCA.ADC.UI.Web.Client/Program.cs`). The refresher behind
[`ITokenRefresher`](group-15-common-ui-framework.md#itokenrefresher) splits the same way: the
WebAssembly client uses
[`SameOriginProxyTokenRefresher`](group-15-common-ui-framework.md#sameoriginproxytokenrefresher)
(`MMCA.ADC.UI.Web.Client/Program.cs`), the Server head registers the same type but its same-origin
proxy then replaces it with
[`HandoffTokenRefresher`](group-15-common-ui-framework.md#handofftokenrefresher), so page script
only ever carries the token as ciphertext
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyServiceExtensions.cs`),
while MAUI, which has no
same-origin proxy to lean on, uses
[`DirectApiTokenRefresher`](group-15-common-ui-framework.md#directapitokenrefresher)
(`MMCA.ADC.UI/MauiProgram.cs`). OAuth button availability
([`IOAuthUISettings`](group-15-common-ui-framework.md#ioauthuisettings)) needs no head code at all:
`AddUIShared` itself `TryAdd`s
[`ConfigurationOAuthUISettings`](group-15-common-ui-framework.md#configurationoauthuisettings) over
the head's configuration
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`), as the comments on
both the MAUI and the Server head record (`MMCA.ADC.UI/MauiProgram.cs`, `MMCA.ADC.UI.Web/Program.cs`). The device-capability layer
([`IDeepLinkDispatcher`](group-26-device-capability-layer.md#ideeplinkdispatcher) and its siblings,
`AddBrowserDeviceCapabilities()` on the web heads versus `UseMauiDeviceCapabilities()` on MAUI) works
the same way and is described in [Group 15](group-15-common-ui-framework.md) and the
[Group 26 device-capability layer](group-26-device-capability-layer.md).

**Registration order is load-bearing.** A detail worth internalizing before reading any host's
composition root: `AddUIShared` installs its defaults with `TryAdd`, so an override must be
registered either *before* it (to pre-empt the `TryAdd`) or *after* it (so "last registration
wins"). [`MauiProgram`](#mauiprogram) states the whole contract once, as a numbered comment block
above the registration sequence, so the per-call comments can stay short. Clause one: everything that
overrides a shared null/neutral default goes **after** `AddUIShared`. That covers
`UseMauiDeviceCapabilities(...)`, the push token provider `AddMauiPushDeviceTokenProvider()`
([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)), and
`UseCommonBarcodeScanner(...)` for badge-check-in QR scanning. `AddCommonMauiAppUserAgent()` follows
`AddUIShared` for a related reason: it appends a handler to the `APIClient` that `AddUIShared`
registers, so every call through that client carries an app User-Agent and the signed-in devices list can name the
device. The web heads obey the same rule with `AddBrowserDeviceCapabilities()`
(`MMCA.ADC.UI.Web.Client/Program.cs`, and inside the Server head's composed call).
Clause two: a module that registers its own default with a plain `Add` must be beaten the same way,
which is why `AddCommonMauiPublicLinkBuilder()` (the framework's MAUI
[`IPublicLinkBuilder`](group-15-common-ui-framework.md#ipubliclinkbuilder), so a copied link points
at the public web site rather than at the WebView origin) stays after every module registration. No
module registers a builder of its own, so the default it beats is the `TryAdd` inside
`AddUIShared`. The opposite direction, registering *before* a `TryAdd` so it becomes a
no-op, is how the Blazor host's composed call wires its dynamic Content-Security-Policy provider:
`AddCommonBlazorCsp()`, backed by
[`BlazorCspPolicyProvider`](group-15-common-ui-framework.md#blazorcsppolicyprovider), is registered
*before* `AddCommonSecurityHeaders(...)`, whose static default is a `TryAdd`, feeding the framework's
[`SecurityHeadersMiddleware`](group-16-aspire-orchestration.md#securityheadersmiddleware) over the
[`ICspPolicyProvider`](group-16-aspire-orchestration.md#icsppolicyprovider) boundary. Two calls
in the `MauiProgram` sequence are ordering-insensitive, and their comments say so.
`UseMmcaMauiErrorHandling()` installs last-chance `AppDomain.UnhandledException` and
`TaskScheduler.UnobservedTaskException` handlers at build time so an uncaught managed exception is
logged (one that reaches the first handler still ends the app), and `AddInAppDiagnostics()`
adds an in-memory logger provider holding the last 500 Information-or-above entries. The head's own code
registers no other logging provider, so this is the log an attendee can copy or share from Device
settings, store builds included, with nothing written to disk or sent unless the user shares it. Together they are a small
but real `[Rubric §13, Observability & Operability]` contribution on a platform with no server-side
log sink.

**Which modules are in the build is configuration, not code.** All three heads gate the four conference module UIs
behind
[`UIModuleConfiguration`](group-15-common-ui-framework.md#uimoduleconfiguration)`.IsModuleEnabled`
(`MMCA.ADC.UI/MauiProgram.cs`, `MMCA.ADC.UI.Web/Program.cs`, `MMCA.ADC.UI.Web.Client/Program.cs`),
reading the `Modules` section (all four are enabled in the MAUI head's embedded settings,
`MMCA.ADC.UI/appsettings.json`, and in `MMCA.ADC.UI.Web/appsettings.json`; a module with no entry is
off). The WebAssembly client receives the Server head's flags through `/client-config`, so both halves
of the web head register the same modules. A head can therefore leave a module out without a code
change, at the cost of the few pages that inject another module's service: the organizer speaker
detail page needs Identity's user list service, and the MAUI Device settings page needs Engagement's
`SessionReminderCoordinator`. That is the client-side
mirror of the server-side module system in [Group 14](group-14-module-system-composition.md): each
enabled module contributes its [`IUIModule`](group-15-common-ui-framework.md#iuimodule) descriptor,
and the shell composes nav items, routable assemblies, and layout components from whatever is
registered. On the web host the composition is explicit at the end of `Program.cs`: the framework's
`GetMmcaRazorComponentAssemblies` concatenates `MMCA.Common.UI`, `MMCA.Common.UI.Web` (the shared
SSR error page) and the WASM client assembly with every registered `IUIModule`'s `Assembly`,
deduplicated with the first occurrence kept
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`),
and the head hands that list to `MapRazorComponents<App>().AddAdditionalAssemblies(...)`
(`MMCA.ADC.UI.Web/Program.cs`). This is the group's cleanest
`[Rubric §15, Best Practices & Code Quality]` and `[Rubric §25, Navigation, Routing & IA]` moment: routes and
navigation are *discovered* from the enabled module set rather than maintained in a central list.

**The landing page has no host code.** The conference landing page is **not** owned by this group,
and neither is the adapter that points the shared `/` route at it: `ADCHome` and
[`ADCHomePageContent`](group-21-conference-ui.md#adchomepagecontent) both live once in Conference's
UI library and are documented in [Group 21](group-21-conference-ui.md#adchome). One adapter beside
the page serves every head
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Home/ADCHomePageContent.cs`), and a
keynote portrait, when one is set, is served once as a static web asset of that library (`ADCHomeContent.Keynote`
is null and the library holds no portrait file, so the keynote section reads "To be announced").
The adapter names the component and returns the page title, "Atlanta
Cloud + AI Conference", with an explicit `// i18n: allow` comment that marks the brand name as a
deliberate localization exemption
([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)). What is left in the
hosts is one identical `AddSingleton<IHomePageContent, ADCHomePageContent>()` line per head, which is
a good measure of how far the write-once story actually goes.

**The MAUI bootstrap chain
([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)).** Every
platform entry point boots the app through [`MauiProgram`](#mauiprogram)`.CreateMauiApp()`:
[`MainApplication`](#mainapplication) on Android
(`MMCA.ADC.UI/Platforms/Android/MainApplication.cs`), [`AppDelegate`](#appdelegate) plus the iOS
[`Program`](#program) on iOS (`MMCA.ADC.UI/Platforms/iOS/AppDelegate.cs`,
`MMCA.ADC.UI/Platforms/iOS/Program.cs`), a parallel same-named pair on Mac Catalyst
(`MMCA.ADC.UI/Platforms/MacCatalyst/AppDelegate.cs`), and the WinUI [`App`](#app-1) on Windows
(`MMCA.ADC.UI/Platforms/Windows/App.xaml.cs`), while [`MainActivity`](#mainactivity) is the
Android launcher activity (`MMCA.ADC.UI/Platforms/Android/MainActivity.cs`). `CreateMauiApp`
(`MMCA.ADC.UI/MauiProgram.cs`) builds the entire DI and configuration graph. It first composes
the MAUI builder chain itself, registering the app type, the CommunityToolkit required by the
ADR-042 speech-to-text capability, the OpenSans font, and the `OnAppAction` handler. Because MAUI
does not auto-load `appsettings.json` from disk, it next
reads the file from an **embedded resource** and layers it into the builder's configuration.
Then come the BlazorWebView and MudBlazor services, the shared UI, the audit-history client, the
native capabilities, the home content, the module UIs, the MAUI choices of token storage and
refresher, and the same `JwtAuthenticationStateProvider` the web heads register. The native-capabilities call
also names the folder where a personal-data export is staged for the share sheet: the framework
empties it before each write and purges it at app start and on every sign-in, sign-out and server-ended
session, and the head keeps the folder name earlier
versions used so their leftovers are purged too. The head also registers
its own two composition pieces: [`DeviceUIModule`](#deviceuimodule) as an
[`IUIModule`](group-15-common-ui-framework.md#iuimodule) contributing the Device settings
[`NavItem`](group-15-common-ui-framework.md#navitem) plus five layout components (the shared
`DeepLinkListener`, `BiometricGate`, `PushRegistrationListener` and `NativeThemeSync`, and the
head's own [`AppActionTitleRefresher`](#appactiontitlerefresher))
(`MMCA.ADC.UI/DeviceUIModule.cs`), and
[`AppActionsInitializer`](#appactionsinitializer) as an `IMauiInitializeService` that sets localized
home-screen quick actions while the app is built. The cross-platform [`App`](#app)
(`MMCA.ADC.UI/App.xaml.cs`) creates the single window hosting [`MainPage`](#mainpage), titled
"AtlDevCon" for the Windows title bar and the Mac Catalyst window chrome, the same name the csproj
gives the installed app (pinned by
`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/MauiHostShellTests.cs`), and,
before returning it, attaches that window to the framework's shared
app-lifecycle notifier. That forwarding is what lets the app-lock overlay
re-arm: a hybrid head keeps its Blazor render tree alive across a background and foreground cycle,
so without it the biometric gate engages once at first render and never again, and anyone handed the
unlocked device reopens straight into the signed-in session. The service
lookup is written defensively, the handler's `MauiContext` first and `IPlatformApplication.Current`
as the fallback, so a window created before the app handler exists cannot take the whole head down
over a lock that would simply stay armed. And
`MainPage` (`MMCA.ADC.UI/MainPage.xaml.cs`) stays small: `InitializeComponent()` and a
`HostWebView` override returning the XAML-declared `BlazorWebView`, plus two overrides of framework
system-bar hooks. `UseDarkStatusBarIcons` answers `false`, so the status-bar icons stay light in both
themes over the dark app-bar strip, and on Android `OnSystemBarsResync` re-runs
`MainActivity`'s edge-to-edge setup when the page attaches and after each app theme change, with a
transparent status bar and a
navigation-bar scrim chosen from the app theme rather than the system one, because the platform
re-applies its own bar appearance after a toggle and would otherwise leave the scrim in the previous
mode. Everything about the platform back button lives in the
framework base [`MainPageBase`](group-26-device-capability-layer.md#mainpagebase)
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/MainPageBase.cs`), which consumes the
press, forwards it to the WebView's own history through
[`MauiBackNavigationBridge`](group-15-common-ui-framework.md#mauibacknavigationbridge),
and quits when the WebView reports it is at the root, or when the WebView cannot answer at all (it is
not hydrated yet, or the interop call fails). `[Rubric §25, Navigation, Routing & IA]` shows up in
that bridge: native
back must map onto in-app navigation, not OS app-switching, or the native experience feels broken.
`MainActivity`'s `ConfigurationChanges` attribute is the other native
subtlety: it stops Android from destroying the activity (and with it the Blazor render tree and all
component state) on rotation or a dark-mode toggle. Its `OnCreate` also turns on edge-to-edge
drawing on every Android version, not only on API 35 and later where the system enforces it, with
a transparent status bar, light status-bar icons and the platform's default navigation-bar scrim, and
does so after `base.OnCreate` because MAUI swaps the splash theme for the main theme inside that call.

**Native entry surfaces all funnel into one dispatcher
([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) /
[ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)).**
Several MAUI-head types exist for one purpose: to bring the platform's native entry points back into
the same in-app navigation the WebView already runs. [`MainActivity`](#mainactivity) declares an
`IntentFilter` for verified Android **App Links** (https URLs on the pinned public web host) that
claims only the deep-linkable path prefixes, the same set the iOS
applinks declare, so any other page on the host (such as `/login`) stays in the browser, plus a second
filter for the Essentials app-action intent. Both `OnCreate` and `OnNewIntent` hand the intent to the
framework's `PlatformDeepLinks.TryPublish`, which ignores anything but an
`ACTION_VIEW` intent, drops the scheme and host, composes the encoded path, query and fragment into
a route through `DeepLinkDispatcher.TryComposeRoute`, and publishes it to
[`IDeepLinkDispatcher`](group-26-device-capability-layer.md#ideeplinkdispatcher)
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Navigation/PlatformDeepLinks.cs`).
A route that is not app-relative is dropped silently rather than thrown out of the platform callback:
the activity is exported and `MainLauncher`, so any app on the device
can hand it an explicit `ACTION_VIEW` intent that bypasses the manifest filters' scheme and host,
and the route *shape* check (in
[`DeepLinkDispatcher`](group-26-device-capability-layer.md#deeplinkdispatcher)) is what keeps such a
link inside the app origin. Dropping the host is also what lets the
app's own widget tap through on a placeholder host. Two
lifecycle details keep a link from replaying or going stale: `OnCreate` publishes only on a fresh
launch, because a restore after process death carries the original, already-delivered launch intent,
and `OnNewIntent` replaces `Activity.Intent` with the link being handled
so a later recreation reads that one. Its `OnResume` and `OnNewIntent`
overrides also forward to `EssentialsPlatform` so a shortcut tap actually raises
`OnAppAction`. On iOS the same two jobs live on
[`SceneDelegate`](#scenedelegate), not on the app delegate: the head runs the UIKit scene life
cycle, which apps built against the iOS 27 SDK must adopt, and under it UIKit stops calling the app
delegate's `continueUserActivity` and `performActionForShortcutItem` hooks
(`MMCA.ADC.UI/Platforms/iOS/SceneDelegate.cs`). The `Info.plist` scene manifest names the class
for the default scene configuration (`MMCA.ADC.UI/Platforms/iOS/Info.plist`). A running app
receives a Universal Link in `ContinueUserActivity`, which hands a browsing-web activity's
`WebPageUrl` to the iOS overload of the same helper and falls through to the base handler when it
declines, so a crafted link cannot throw out of a UIKit callback; a cold launch delivers the link in
the connection options of
`WillConnect`, which publishes the first browsing-web activity that succeeds and forwards a launch
shortcut item to Essentials; and `PerformAction` forwards a running
app's shortcut tap to Essentials with the completion handler attached.
What stays on [`AppDelegate`](#appdelegate) is application-level: the `CreateMauiApp` override
and the two fixed UIKit selectors that publish the
APNs device token (or a null on failure) into the framework's `ApnsTokenBridge`
([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)). On Android the
custom-scheme OAuth completion redirect (`atldevcon://`) lands on
[`WebAuthenticatorCallbackActivity`](#webauthenticatorcallbackactivity)
(`MMCA.ADC.UI/Platforms/Android/WebAuthenticatorCallbackActivity.cs`) so MAUI's
`WebAuthenticator` can resume the pending social-login flow; iOS declares the same scheme in its
`Info.plist`. Home-screen quick actions are split
across three types on purpose:
[`AppActionsInitializer`](#appactionsinitializer) owns the platform half (checking
`AppActions.Current.IsSupported`, resolving the localizer, and setting the actions
fire-and-forget so startup can never block on them; its shared `SetActionsAsync` builds the three
localized actions and swallows a launcher's runtime `FeatureNotSupportedException`), while
[`AppActionTitleRefresher`](#appactiontitlerefresher) is a render-nothing component that calls the
same `SetActionsAsync` again on every WebView boot, because an in-app language switch reloads only the
WebView and the launcher shortcuts would otherwise keep the old language until the next cold start, and
[`AppActionRouteMap`](#appactionroutemap) owns the pure id-to-route mapping and references no
`Microsoft.Maui.*` API at all.
`MauiProgram.HandleAppAction` calls `AppActionRouteMap.RouteFor(action.Id)` and publishes the result
into the same dispatcher. The Android home-screen
[`NowNextWidgetProvider`](#nownextwidgetprovider) is a self-contained, best-effort surface
(`MMCA.ADC.UI/Platforms/Android/NowNextWidgetProvider.cs`). On each
update it fetches the anonymous `Events/now-next` snapshot and passes the status and body to
[`NowNextWidgetContent`](#nownextwidgetcontent)`.Decide`, a platform-free type that answers what to
show (`MMCA.ADC.UI/Services/NowNextWidgetContent.cs`). A readable snapshot is rendered as one "Now" and
one "Next" line. A 404 means no event is published, so the widget shows its own name and "nothing
scheduled" instead of the last event. Any other answer leaves the last rendered content in place, and
so does an exception, because the provider never throws. The content record and its
[`NowNextWidgetSession`](#nownextwidgetsession) rows are a local mirror of a subset of the `NowNextDTO`
wire shape, so the widget code uses no `Conference.Shared` type. A tap goes back through
`MainActivity`'s deep-link path. Together with the widget's own 8-second HTTP timeout this
is a compact `[Rubric §29, Resilience]` statement about an optional
surface. The web side of the link association is served by the Blazor host, which maps the App Links
and Universal Links association documents, with the app identifiers and certificate fingerprints read
from configuration and the iOS path list declared in code
(`MMCA.ADC.UI.Web/Program.cs`), and those applinks components mirror the same Blazor routes
the app uses: identical URLs on web and device, no route translation table.
`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/MobileHostParityTests.cs` pins the couplings
no compiler sees: one public host, one OAuth scheme, and the same link paths on Android and iOS.

**Testability of a head that has no test project.** No MAUI target framework in this workspace has a
test project, so the ordering contract inside `MauiProgram` is pinned from outside: the
architecture test `MauiHostShellTests` reads the file as text and asserts both clauses, the
four calls that must follow `AddUIShared` and the public link builder after every `Add*UI` module call
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/MauiHostShellTests.cs`). The rule
that goes with it: anything expressible without a MAUI type belongs *outside* the MAUI-targeted
file. [`AppActionRouteMap`](#appactionroutemap) is the first worked example. It is deliberately
MAUI-free, which lets it compile under a plain .NET target, and it is
linked into `MMCA.ADC.Engagement.UI.Tests` as a `<Compile Include>` item and asserted directly
(`MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Services/AppActionRouteMapTests.cs`).
Its route constants come from the modules' own published path constants
([`EngagementRoutePaths`](group-22-engagement-module.md#engagementroutepaths) and
[`NotificationRoutePaths`](group-15-common-ui-framework.md#notificationroutepaths)), with one literal
for the "my schedule" case because it is the session
list route carrying a `mine=true` filter rather than a route of its own.
[`NowNextWidgetContent`](#nownextwidgetcontent) is the second: what one answer of `Events/now-next`
means for the widget needs no Android API, so the file is linked into the same project and its outcomes
(not-found shows nothing scheduled, a snapshot is shown with or without sessions, any other answer
keeps the content) are asserted there
(`MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Services/NowNextWidgetContentTests.cs`).
The DEBUG build's certificate rule needs no such link: it is a framework type,
[`DevelopmentCertificatePolicy`](group-15-common-ui-framework.md#developmentcertificatepolicy) in
`MMCA.Common.UI`, and that package's own test project covers it. `[Rubric §14, Testability]` is exactly
this: pushing the decidable
logic out of an untestable host so it can be asserted where a test runner exists.

**Host security: platform-appropriate token handling.** The token-storage choices are a compact
study in secret handling matched to the threat model. On the browser heads neither token is readable by
JavaScript: both stay in HttpOnly cookies on the UI host's origin, page code gets only an unsigned copy
of the claims (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieEndpoints.cs`),
and the WebAssembly client's API calls go through the host's same-origin proxy. The Server head's
composed host additionally runs a cookie-backed SSR authentication scheme,
[`SessionCookieAuthenticationHandler`](group-08-auth.md#sessioncookieauthenticationhandler), plus an
SSR cookie-refresh step ahead of authentication, so `[Authorize]` component routes survive F5
and open-in-new-tab
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`). On MAUI the
.NET code runs natively, outside the WebView's script context, and the framework's
[`MauiSecureTokenStore`](group-26-device-capability-layer.md#mauisecuretokenstore) stores both
tokens in OS SecureStorage
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Services/MauiSecureTokenStore.cs`), which each
platform protects at rest with its own facility (Android Keystore, iOS Keychain, Windows
DPAPI). `[Rubric §11, Security]` (at-rest secret handling) and `[Rubric §26, Front-End Security]` (no
token reachable from page JS) are both directly embodied; the options that were weighed are in
`MMCA.ADC/TokenStorageDesignNote.md`. One deliberate development-only relaxation lives in
`MauiProgram`: a `#if DEBUG` block gives the `APIClient` the primary handler that the framework's
[`DevelopmentCertificatePolicy`](group-15-common-ui-framework.md#developmentcertificatepolicy)
creates, so a Debug build on the LAN or the emulator can reach a gateway on the
ASP.NET dev cert. The handler is the managed `SocketsHttpHandler`, because, per
the policy's doc comment, Android's native TLS layer refuses the dev certificate before a .NET callback runs. The relaxation is narrow even
inside DEBUG: a certificate that validates is always
accepted, and a failing one only when the host is a development address (`localhost`, loopback, the
RFC 1918 private IPv4 ranges including the emulator's 10.0.2.2, IPv4 link-local, or IPv6 link-local
and unique-local), while a host *name* other than `localhost` never qualifies, so DNS cannot steer a
public name onto the relaxed rule and every public host, the production gateway the embedded
settings name included, keeps full TLS validation
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Connectivity/DevelopmentCertificatePolicy.cs`).
The comment in `MauiProgram`
records that this second `AddHttpClient("APIClient")` call only appends a primary-handler factory, so
the shared 90-second request budget registered by `AddUIShared` survives the override.

**Hardening the UI's own front door
([ADR-088](https://ivanball.github.io/docs/adr/088-gateway-edge-responsibilities.html)).** The
Blazor host is a *separate* externally reachable origin from the YARP Gateway, with its own
Container Apps FQDN, so the Gateway's edge rate limiter never sees a single request to the page a
browser actually loads
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingSettings.cs`).
Two ceilings close that gap. Neither is owned by this group: both ship in the framework's
`MMCA.Common.UI.Web` package as a UI-host kit distinct from the Gateway's `AddGatewayRateLimiting` in
`MMCA.Common.Aspire`, because that limiter is written for a reverse-proxy gateway and a Blazor host is not a reverse proxy
(`UiRateLimitingSettings.cs`), and they are documented with the rest of the framework UI in
[Group 15](group-15-common-ui-framework.md). What this host owns is the numbers; the framework's composed host does the wiring. The
first ceiling is an edge rate limiter:
[`UiRateLimitingExtensions`](group-15-common-ui-framework.md#uiratelimitingextensions) chains a
per-client-IP fixed window with a replica-wide concurrency ceiling so a request must satisfy both, and
rejects with `429` without queuing (a refused top-level browser navigation to an external sign-in
route is redirected to the login page instead)
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`).
The framework defaults in
[`UiRateLimitingSettings`](group-15-common-ui-framework.md#uiratelimitingsettings) are 300 requests
per IP per 60-second window and 200 in flight per replica, and the type's own remarks tell a host
whose audience sits behind one address to raise the permit limit. ADC
does exactly that: 1200 requests per IP per 60-second window, four times the storefront's figure,
because on conference day the whole venue sits behind one NAT and presents to the limiter as a
*single* client IP, while the in-flight ceiling stays at 200
(`MMCA.ADC.UI.Web/appsettings.json`). A deployment with `conferenceMode` on raises the per-IP limit
further, to 12000, through an environment variable (`MMCA.ADC/infra/main.bicep`). Both counts are per process, so the effective allowance
is multiplied by the replica count, the same deliberate trade the Gateway kit documents: an edge
limiter answers on every request and a shared counter would put a network round trip in front of the
whole site. The section is bound, data-annotation validated, and
validated on start. The exemptions are the interesting part:
the liveness and readiness probes, `/_framework`, `/_content`, and `/hubs` (plus the proxied hub
prefix) take the no-limiter partition, and so does any request whose matched endpoint is a real asset
from `MapStaticAssets`, so the static assets a single page load pulls never throttle
the first attendee. A file extension alone exempts nothing. `/_blazor` is deliberately left unexempt
from the per-IP window because the
negotiate endpoint is exactly what opens a circuit; it is kept out of the concurrency ceiling only,
because the same prefix carries the circuit WebSocket, whose permit would otherwise be held for the
whole circuit lifetime. An unresolvable client IP
fails open rather than collapsing every unattributable request into one shared bucket.
The host does not register the limiter itself: the composed
`AddMmcaBlazorWebHost` call does
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`), and the
composed pipeline (`UseMmcaBlazorWebPipeline`, called from `MMCA.ADC.UI.Web/Program.cs`) places the
middleware after the forwarded headers, so the partition key is the
caller's address and not the ingress's, and before anything that renders a page or opens a circuit.

**Bounding circuits, not just arrival rate.** The second ceiling bounds resident *state*. Because
the app renders Interactive Auto, a page load in a browser that does not hold the WebAssembly bundle yet
opens a Blazor Server circuit, and a circuit
stays resident for as long as the connection lives, so a caller who opens circuits slowly enough to
stay inside the rate window still accumulates them; `CircuitOptions` cannot express the limit,
because its `DisconnectedCircuit*` settings bound only circuits that have already dropped their
connection
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitSettings.cs`).
The framework's [`BoundedCircuitHandler`](group-15-common-ui-framework.md#boundedcircuithandler) is
therefore a `CircuitHandler` that counts opens and closes and refuses anything past
[`BlazorCircuitLimitSettings`](group-15-common-ui-framework.md#blazorcircuitlimitsettings)`.MaxActiveCircuits`,
200 per replica by default, derived from the 0.25 vCPU / 0.5 GiB container a Blazor UI host typically
runs in and explicitly an abuse ceiling rather than a capacity plan
(`BlazorCircuitLimitSettings.cs`). ADC keeps the 200 and its configuration records why that is
generous: the busiest measured conference day peaked near 67 concurrent users
(`MMCA.ADC.UI.Web/appsettings.json`). The handler increments first and rolls back on refusal,
so two simultaneous opens cannot both observe the last free slot, and it returns a faulted task
because `OnCircuitOpenedAsync` has no "refuse" return value: one of the few places where the
[Result pattern](00-primer.md#2-architectural-styles-this-codebase-commits-to) gives way to an
exception, because the contract being implemented belongs to ASP.NET Core
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/BoundedCircuitHandler.cs`). The
framework closes a refused circuit too, so the handler keeps the set of circuits it admitted and only
those release a permit, with a floor at zero as the last line of defence. The refusal is logged
through a source-generated `LoggerMessage`.
[`BlazorCircuitLimitExtensions`](group-15-common-ui-framework.md#blazorcircuitlimitextensions) wires
both halves from that one configuration section, deliberately as two calls because they attach to
different builders: `RetentionFrom(...)` supplies the `CircuitOptions` callback for
`AddInteractiveServerComponents`, while `AddBoundedBlazorCircuits()` registers the handler as a
**singleton**, since circuit handlers resolve from each circuit's own scope and a scoped registration
would count to one and cap nothing
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitExtensions.cs`, wired
by the composed host). The retention numbers are where this host departs
from the framework defaults: 25 retained disconnected circuits (the framework kit's own default,
against ASP.NET Core's 100), but a retention period of 180 seconds instead of the kit's 60, because
the kit's remarks name a conference venue's flaky shared network as exactly the case that raises it
back towards ASP.NET Core's three minutes (`BlazorCircuitLimitSettings.cs`,
`MMCA.ADC.UI.Web/appsettings.json`). Unlike the MAUI head, this host *does* have a test
project, and both ceilings are asserted there against the real composition root: their registration
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/UiHostHardeningTests.cs`), the tightened
circuit limits the host binds
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/BoundedCircuitHandlerTests.cs`), and the edge
limiter's shedding of a burst past the window, its pass-through of the exempt liveness probe, and the
conference-day window it carries
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/UiRateLimitingTests.cs`).
`[Rubric §11, Security]` and `[Rubric §29, Resilience]` both read on this pair: the availability of
the one origin a user actually types is a security property, and shedding load is how a 0.25 vCPU
container survives a flood instead of OOM-restarting under it.

**Localization and theming of the shell
([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) /
[ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)).** All three heads share one
localization stance and each implements its own half of it. The Blazor Server host's composed
pipeline sets the request culture (from a `culture` query value when the URL carries one, else the
culture cookie, else the browser's `Accept-Language`) *before* SSR prerender and maps a culture-switch endpoint
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`);
the WASM client resolves the browser thread culture from the same cookie and then the browser's
preferred languages (it does not read the query value), through
[`MmcaCultureBootstrap`](group-15-common-ui-framework.md#mmcaculturebootstrap) before the app runs,
so a URL without that value has no locale flash or prerender/hydration mismatch
(`MMCA.ADC.UI.Web.Client/Program.cs`). On MAUI the same convention flows into composition:
[`DeviceUIModule`](#deviceuimodule) declares its nav item with a resource **key** and a
`TitleResource` type rather than a literal (`MMCA.ADC.UI/DeviceUIModule.cs`),
[`AppActionsInitializer`](#appactionsinitializer) resolves quick-action titles through an
`IStringLocalizer` before handing them to the OS
(`MMCA.ADC.UI/Services/AppActionsInitializer.cs`), and
[`AppActionTitleRefresher`](#appactiontitlerefresher) sets them again under the newly applied
culture after an in-app language switch reloads the WebView
(`MMCA.ADC.UI/Services/AppActionTitleRefresher.cs`). The two strings handed to a
registration made *before* `Build()` (so before any service provider or `IStringLocalizer` exists
to inject) are read by `MauiProgram` straight from a `ResourceManager` over the co-located
`MauiProgram.resx` pair, falling back to a default if a resource is ever dropped. The barcode-scanner
registration takes them as
deferred delegates, so they resolve once per scan under the persisted in-app culture rather than the
device locale at process start. `[Rubric §27, Internationalization & Localization]`
assesses externalized strings and culture-aware formatting; the rule this codebase follows is
"localize the chrome, exempt the branded and editorial data on purpose, and mark the exemption in
source", which is exactly what the shared `ADCHomePageContent` adapter does with the conference brand
name. Theming crosses the same boundary on MAUI: `DeviceUIModule`'s layout list includes the shared
`NativeThemeSync` component so MAUI's own `AppTheme` follows the in-app Blazor theme preference
instead of tracking the OS independently. That component is also the
only place the theme is saved natively: [`App`](#app) deliberately keeps no mirror of its own, because
`NativeThemeSync` saves the choice to device preferences on every change and
[`MainPageBase`](group-26-device-capability-layer.md#mainpagebase) applies it before the page's
first frame, whereas a mirror written only on sleep goes stale after a quick kill and would relaunch
into the previous theme (`MMCA.ADC.UI/App.xaml.cs`). `MainPage.xaml` pins the
pre-paint native page background to the theme's light and dark `Background` colors with an `AppThemeBinding` so
nothing flashes white before the WebView renders (`MMCA.ADC.UI/MainPage.xaml`).

**How it all fits at runtime.** A request to the Blazor Web host passes forwarded headers, the
shared security-header middleware, response compression (outside Development) and this origin's own
edge limiter
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`),
then renders the shared layout from
[`MMCA.Common.UI`](group-15-common-ui-framework.md); the navbar is composed from each enabled
module's `IUIModule` descriptor, and `/` renders the Conference landing page through
[`ADCHomePageContent`](group-21-conference-ui.md#adchomepagecontent). After prerender, the interactive Server circuit or the
downloaded WASM runtime takes over; auth state flows through
[`JwtAuthenticationStateProvider`](group-15-common-ui-framework.md#jwtauthenticationstateprovider)
reading whichever [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice) the
host registered, and the WASM client discovers its API endpoint at startup from the Server host's
`/client-config` endpoint instead of having it baked into the static bundle (mapped by the composed
pipeline, with ADC's own extras added in `MMCA.ADC.UI.Web/Program.cs`), with exactly one
retry on a cold start and a loud failure after that through the framework's
[`MmcaClientConfigBootstrap`](group-15-common-ui-framework.md#mmcaclientconfigbootstrap),
and a discarded
[`TokenHydrationWarmup`](group-15-common-ui-framework.md#tokenhydrationwarmup) warm-up overlapping
first render (`MMCA.ADC.UI.Web.Client/Program.cs`). On MAUI the same component tree runs inside a
`BlazorWebView` with SecureStorage-backed tokens and the framework back-button bridge, and App Links,
Universal Links, quick actions and the home-screen widget's tap are all
funneled into one deep-link dispatcher. In every case the application talks to the backend **only
through the YARP Gateway**: the same boundary that makes the modules independently extractable
([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html) gRPC extraction,
[ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)
service-extraction topology) also makes the UI host-agnostic. Each head names one API origin
(`Api:ApiEndpoint`: the service-discovery name `http://gateway` on the Server head, the production
gateway in the MAUI head's embedded `MMCA.ADC.UI/appsettings.json`), the WebAssembly client's data
calls reach it through the UI host's same-origin proxy, and
the Gateway routes to whichever service owns the endpoint. That is the unifying theme of this
chapter: **thin hosts over shared components, talking to one gateway, with every platform difference
pushed behind a Common interface.**

### AppActionRouteMap

> MMCA.ADC.UI · `MMCA.ADC.UI.Services` · `MMCA.ADC.UI/Services/AppActionRouteMap.cs` · Level 1 · class (internal, static)

- **What it is**: the pure lookup from a home-screen quick-action id (the long-press app-icon shortcuts, [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)) to the app-relative route that activation should navigate to. It holds the three action-id constants, one literal route, and a single `RouteFor` switch.
- **Depends on**: [EngagementRoutePaths](group-22-engagement-module.md#engagementroutepaths) and [NotificationRoutePaths](group-15-common-ui-framework.md#notificationroutepaths) for the route constants. Nothing else: no BCL beyond `string`, and pointedly no `Microsoft.Maui.*` type at all.
- **Concept introduced, extracting the testable core out of a platform-bound file.** The MAUI head multi-targets the platform TFMs and has no test project in this workspace (`MMCA.Common`'s own `UI.Maui` package sets the same precedent). Rather than leave the id-to-route decision untested inside a MAUI-only class, the decision is isolated into a type that references **no** MAUI API, so it compiles under a plain (non-MAUI) target and can be pulled into an existing test project as a linked compile item. That is exactly what happens: `MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/MMCA.ADC.Engagement.UI.Tests.csproj` declares a `<Compile Include>` item linking `AppActionRouteMap.cs`, and `MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Services/AppActionRouteMapTests.cs` asserts every branch including the unknown-id and blank-id cases. [Rubric §14, Testability] assesses whether logic is reachable by a test without its hosting infrastructure: here the platform TFM has no test runner, so the decision sits where one exists. [Rubric §1, SOLID] applies through the single responsibility, mapping and nothing else. [Rubric §25, Navigation & IA] applies because these three ids are OS-level jump points into deep in-app routes.
- **Walkthrough**
  - The three id constants are `HappeningNowActionId` (`happening_now`), `MyScheduleActionId` (`my_schedule`), and `NotificationsActionId` (`notifications`), the ids the platform reports back on activation.
  - `MyScheduleRoute` is `"/conference/sessions?mine=true"`, a literal rather than a `ConferenceRoutePaths` constant. The doc comment explains why: it is the session-list route carrying a filter, not a route of its own.
  - `RouteFor(string? actionId)` returns `null` for a null, empty, or whitespace id, then switches to [EngagementRoutePaths](group-22-engagement-module.md#engagementroutepaths)`.HappeningNow` (which resolves to `/happening-now`, `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/EngagementRoutePaths.cs`), `MyScheduleRoute`, or [NotificationRoutePaths](group-15-common-ui-framework.md#notificationroutepaths)`.NotificationInbox` (`/notifications/inbox`, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/NotificationRoutePaths.cs`), with `_ => null` for anything unrecognized. The parameter is nullable and whitespace-tolerant on purpose: the value crosses a platform boundary, so it is never assumed to be well formed.
- **Why it's built this way**: the class summary states the contract for future edits directly: keep every MAUI dependency (`AppActions.Current`, the localized titles, the dispatcher lookup) on the caller side in [AppActionsInitializer](#appactionsinitializer) and [MauiProgram](#mauiprogram) so this file stays linkable. It also explains why those two callers are named in prose instead of by `cref`: this file also compiles inside the test project, where the MAUI-bound types are absent and a `cref` would not resolve.
- **Where it's used**: called by `MauiProgram.HandleAppAction` on activation (`MMCA.ADC.UI/MauiProgram.cs`), and its id constants are re-exported by [AppActionsInitializer](#appactionsinitializer) (`MMCA.ADC.UI/Services/AppActionsInitializer.cs`) so the registration side and the activation side use the same ids.

### AppActionsInitializer

> MMCA.ADC.UI · `MMCA.ADC.UI.Services` · `MMCA.ADC.UI/Services/AppActionsInitializer.cs` · Level 2 · class (sealed)

- **What it is**: a MAUI startup service that publishes the three home-screen quick actions once the app is built, with titles resolved from the co-located resx pair. It is the *registration* half of the quick-action feature; the *activation* half lives in [MauiProgram](#mauiprogram), and the id-to-route decision both halves depend on lives in [AppActionRouteMap](#appactionroutemap). Its `SetActionsAsync` is also the method [AppActionTitleRefresher](#appactiontitlerefresher) calls again on every WebView boot.
- **Depends on**: `IMauiInitializeService` (the MAUI hosting contract it implements), `IStringLocalizer<AppActionsInitializer>`, MAUI Essentials' `AppActions`/`AppAction`/`FeatureNotSupportedException`, and [AppActionRouteMap](#appactionroutemap) for the ids. The class summary also names [IDeepLinkDispatcher](group-26-device-capability-layer.md#ideeplinkdispatcher), where the activation side publishes; this class never calls it.
- **Concept introduced, native quick actions as a navigation entry point.** [Rubric §25, Navigation & IA] assesses whether an app exposes coherent first-class entry points: the three shortcuts are OS-level jump points into deep routes, reachable without opening the app first. [Rubric §27, i18n] applies because the shortcut labels are resolved from `MMCA.ADC.UI/Services/AppActionsInitializer.resx` (and its `.es.resx` sibling) through the localizer passed to `SetActionsAsync`, so they read in the culture current at the call rather than shipping as English literals; the method's summary records that the [AppActionTitleRefresher](#appactiontitlerefresher) re-call is how the titles follow an in-app language switch. [Rubric §29, Resilience & Business Continuity] is touched lightly: every failure mode here degrades to "no shortcuts appear" rather than to a broken launch.
- **Walkthrough**
  - The three `internal const` ids are aliases of the [AppActionRouteMap](#appactionroutemap) constants, not independent literals, so registration and routing share one definition.
  - `Initialize(IServiceProvider services)`: null-guards the provider, returns immediately when `AppActions.Current.IsSupported` is false, resolves the localizer, then starts `SetActionsAsync` **fire-and-forget** with a discard so a slow or failing shortcut registration can never block or fail app startup. The inline comment states that intent.
  - `SetActionsAsync(IStringLocalizer<AppActionsInitializer>)` is `internal static`, so a component in the same assembly can call it without resolving the initializer. It builds the three `AppAction`s with localized titles and the `appicon` icon, awaits `AppActions.Current.SetAsync`, and catches `FeatureNotSupportedException` because some launchers report support and then reject the call at runtime, in which case the shortcuts simply do not appear.
- **Why it's built this way**: registration and activation are deliberately split. This initializer sets the shortcuts and their titles; [MauiProgram](#mauiprogram) wires `ConfigureEssentials(essentials => essentials.OnAppAction(HandleAppAction))` (`MMCA.ADC.UI/MauiProgram.cs`) to the activation path. Both ends use the same ids; the activation end resolves the route and publishes it into the [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) deep-link dispatcher, which buffers a cold-start activation until the shared `DeepLinkListener` renders (class summary). The class summary also records why the mapping lives elsewhere: this class keeps only the parts that genuinely need the platform. Because `Initialize` runs once per process, the titles it sets are fixed until something sets them again; the summary names [AppActionTitleRefresher](#appactiontitlerefresher) as that second caller.
- **Where it's used**: registered as a singleton `IMauiInitializeService` in [MauiProgram](#mauiprogram) (`MMCA.ADC.UI/MauiProgram.cs`), which is what makes MAUI run `Initialize` during `Build()`; `SetActionsAsync` is called again by [AppActionTitleRefresher](#appactiontitlerefresher) (`MMCA.ADC.UI/Services/AppActionTitleRefresher.cs`).
- **Caveats / not-in-source**: whether a given launcher actually surfaces the shortcuts is runtime platform behavior, not determinable from source; the code only handles the explicit rejection case.

### AppActionTitleRefresher

> MMCA.ADC.UI · `MMCA.ADC.UI.Services` · `MMCA.ADC.UI/Services/AppActionTitleRefresher.cs` · Level 3 · class (sealed)

- **What it is**: a Blazor component that renders nothing and, on its first render, sets the home-screen quick actions again on every WebView boot, so their titles follow an in-app language switch. It is the second caller of [AppActionsInitializer](#appactionsinitializer)'s `SetActionsAsync`.
- **Depends on**: `ComponentBase` (`Microsoft.AspNetCore.Components`), an injected `IStringLocalizer<AppActionsInitializer>`, MAUI Essentials' `AppActions.Current.IsSupported`, and [AppActionsInitializer](#appactionsinitializer)`.SetActionsAsync`. It reaches the layout through [DeviceUIModule](#deviceuimodule) (class remarks).
- **Concept introduced, a headless layout component as a per-boot hook.** The quick-action titles are set from native code once per process, but a language switch in this app reloads only the WebView, not the process. The class summary spells out the consequence it fixes: without a second call the launcher shortcuts keep the old language until the next cold start. A component in the layout renders on every WebView boot, under whatever culture that boot applied (a page that swaps the layout, as Engagement's presenter view does, creates it again and only repeats the call), so the fix is a component with no markup rather than a native lifecycle hook. [Rubric §27, i18n] assesses whether every user-visible string follows the selected culture, including strings rendered outside the page; this type extends that to OS-owned launcher labels. [Rubric §18, UI Architecture] applies through the extension point it uses: the device module contributes it to the shared layout as a type, so no shared layout file names an ADC-only component.
- **Walkthrough**
  - `Localizer` is an `[Inject]` property of the same `IStringLocalizer<AppActionsInitializer>` the initializer resolves, so both callers read the same `AppActionsInitializer.resx` pair.
  - `OnAfterRenderAsync(bool firstRender)` returns `Task.CompletedTask` unless this is the first render and `AppActions.Current.IsSupported` is true; the inline comment states why one call per boot suffices: the culture cannot change without another reload. Otherwise it returns `AppActionsInitializer.SetActionsAsync(Localizer)`, so the platform-rejection handling (`MMCA.ADC.UI/Services/AppActionsInitializer.cs`) is shared rather than duplicated.
- **Why it's built this way**: running the refresh in `OnAfterRenderAsync` rather than in a native startup callback ties it to the WebView's lifetime, which is the lifetime a language switch resets. The comment beside its registration (`MMCA.ADC.UI/DeviceUIModule.cs`) records the same reason. Reusing `SetActionsAsync` keeps the ids, icon and titles defined once, consistent with [AppActionRouteMap](#appactionroutemap) being the single source of the ids.
- **Where it's used**: listed last in [DeviceUIModule](#deviceuimodule)'s `LayoutComponentTypes`, beside `DeepLinkListener`, `BiometricGate`, `PushRegistrationListener` and `NativeThemeSync`; it is named in [AppActionsInitializer](#appactionsinitializer)'s class summary (`MMCA.ADC.UI/Services/AppActionsInitializer.cs`) and the `cref` in its `SetActionsAsync` summary.
- **Caveats / not-in-source**: the reload itself is the framework's [MauiCultureApplier](group-26-device-capability-layer.md#mauicultureapplier) (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Globalization/MauiCultureApplier.cs`): it saves a supported culture and sets it as the process default, then force-loads the return path in every case, which boots the Blazor app again inside the WebView while the .NET process stays alive. Whether a launcher repaints an already-pinned shortcut title after `SetAsync` is platform behavior, not determinable from source.

### NowNextWidgetSession

> MMCA.ADC.UI · `MMCA.ADC.UI.Services` · `MMCA.ADC.UI/Services/NowNextWidgetContent.cs` · Level 0 · record (internal, sealed)

- **What it is**: one session line of the Android home-screen widget: `Title`, an optional `RoomName`, and `StartsAtLocal`, the start on the event's wall clock. It is declared in the same file as [NowNextWidgetContent](#nownextwidgetcontent), below it.
- **Depends on**: only the BCL (`string`, `DateTime`). No first-party types.
- **Concept introduced, the local mirror of a server DTO.** The widget uses no type from `MMCA.ADC.Conference.Shared`, although the MAUI head already gets that assembly through the UI projects it references; it declares its own record whose property names match the JSON the server sends. `System.Text.Json` fills it by name from the `Events/now-next` response, whose rows are [NowNextSessionDTO](group-17-conference-domain.md#nownextsessiondto) (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/NowNextDTO.cs`). The DTO also carries the session id, the end time and the UTC instants, which the mirror leaves out. [Rubric §7, Microservices Readiness] assesses how loosely a client is tied to a service's assemblies: here the only coupling is the property names, which is also the price, because no compiler checks them.
- **Walkthrough**: a positional record with no members of its own. `NowNextWidgetProvider.FormatRow` reads all three: it formats `StartsAtLocal` as `HH:mm` under `CultureInfo.InvariantCulture`, appends the room in parentheses when it is not blank, and adds a `+N` suffix when the list holds more than one session.
- **Why it's built this way**: the record sits in a file with no Android or MAUI API, so it compiles into a plain test project together with the content type that holds it.
- **Where it's used**: the `Now` and `Next` lists of [NowNextWidgetContent](#nownextwidgetcontent), rendered by [NowNextWidgetProvider](#nownextwidgetprovider), and asserted by `NowNextWidgetContentTests`.

### NowNextWidgetContent

> MMCA.ADC.UI · `MMCA.ADC.UI.Services` · `MMCA.ADC.UI/Services/NowNextWidgetContent.cs` · Level 1 · record (internal, sealed)

- **What it is**: what the Android Now/Next widget shows for one answer of `GET Events/now-next`: a nullable `EventName` and two lists of [NowNextWidgetSession](#nownextwidgetsession), `Now` and `Next`. Its static `Decide` method turns an HTTP status and body into that content, or into `null`, which means "keep what the widget shows already".
- **Depends on**: [NowNextWidgetSession](#nownextwidgetsession); BCL `HttpStatusCode`, `System.Text.Json`, `IReadOnlyList<T>`.
- **Concept reinforced, extracting the testable core.** This is the same move as [AppActionRouteMap](#appactionroutemap): the MAUI head has no test project, so the decision lives in a file free of Android and MAUI APIs, and `MMCA.ADC.Engagement.UI.Tests` compiles it as a linked item. [Rubric §14, Testability] applies because the provider keeps only the fetch, the localized texts and the `RemoteViews`, the parts that need a device. [Rubric §29, Resilience & Business Continuity] applies because the type states exactly which answers may replace the last good card.
- **Walkthrough**: `Decide(HttpStatusCode? statusCode, string? body)` has three outcomes.
  - **404**: a content with no event name and two empty lists. Not-found means that no event is published, so the last event must leave the widget. The endpoint's handler returns that failure when it finds no published event (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/NowNext/GetNowNextHandler.cs`).
  - **Nothing readable**: `null` for a missing status, any other status outside 200 to 299, a blank body, or a body that fails to parse (the `JsonException` is caught). Such an answer says nothing about the schedule.
  - **A snapshot**: the body deserialized with `JsonSerializerOptions.Web`, whose camelCase, case-insensitive binding matches the PascalCase members. Properties the record does not declare are ignored.
- **Why it's built this way**: "the server says there is nothing" and "the server did not say" need different cards, and that difference is easy to lose inside a widget callback that swallows every exception. As a pure function of status and body, it is stated once and tested without Android.
- **Where it's used**: `NowNextWidgetProvider.FetchSnapshotAsync` calls `Decide`, and `BuildViews` renders the result. `MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Services/NowNextWidgetContentTests.cs` asserts the not-found case, a snapshot with and without sessions, and the answers that keep the content (no answer, 500, 503, 429, an empty body, an HTML page).
- **Caveats / not-in-source**: the record mirrors only part of [NowNextDTO](group-17-conference-domain.md#nownextdto), which also carries `EventId` and `IsLive`. The binding is by property name, so a server-side rename of `EventName`, `Now` or `Next` would still compile and the member would arrive as `null`. A null `EventName` shows the widget's own name. A null list makes `BuildViews` throw, and the provider's catch then keeps the previous card. The provider never passes a `null` status: an offline or timed-out request throws before `Decide` is reached, with the same visible result. The [NowNextSnapshot](group-22-engagement-module.md#nownextsnapshot) of the Engagement module is a separate mirror of the same payload for the Happening Now page.

### MainPage

> MMCA.ADC.UI · `MMCA.ADC.UI` · `MMCA.ADC.UI/MainPage.xaml.cs` · Level 3 · class (partial)

- **What it is**: the single MAUI content page that hosts the `BlazorWebView` control declared in the paired XAML. It derives from the framework's [MainPageBase](group-26-device-capability-layer.md#mainpagebase), hands it the WebView instance to work with, and overrides two of the base's Android system-bar members for this head's always-dark app bar.
- **Depends on**: [MainPageBase](group-26-device-capability-layer.md#mainpagebase) from `MMCA.Common.UI.Maui` (base class), `Microsoft.AspNetCore.Components.WebView.Maui.BlazorWebView`, MAUI's `AppTheme`, and on Android the `AndroidX.Activity` edge-to-edge API (`ComponentActivity`, `SystemBarStyle`, `EdgeToEdge`).
- **Concept introduced, bridging a native gesture into Blazor navigation.** In a Blazor Hybrid host the OS back button is a native event, but the user's mental model of "back" is a route change inside the WebView. The platform back button (Android's button or gesture; iOS has none) is handled by [MainPageBase](group-26-device-capability-layer.md#mainpagebase), which forwards it to the WebView's internal history stack and exits the app when the WebView has nowhere left to go or cannot answer. [Rubric §25, Navigation & IA] assesses whether the app presents one coherent navigation model: a single back affordance drives in-app history instead of dumping the user out of the app. [Rubric §15, Best Practices & Code Quality] applies to the shape of this file: the back-navigation mechanism lives once in the shared framework package and every app head contributes only its WebView reference plus, here, the overrides that describe its own system-bar chrome. A second, smaller concept rides on the same base class: **theme-following native chrome**. A Day/Dark toggle inside the WebView changes the app theme, but the Android system bars are native and the platform re-applies its own theme's bar appearance after the toggle, so the head re-asserts its bar styling on every theme change through the base's hooks (see the walkthrough). [Rubric §20, Design System & Theming] is engaged by this: the native status and navigation bars stay consistent with the app's dark chrome in both themes ([ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)).
- **Walkthrough**
  - The constructor is an expression body calling `InitializeComponent()`. `HostWebView` is the one member the base requires an override for (it is `abstract` at `MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/MainPageBase.cs`), returning the `blazorWebView` field generated from the paired XAML.
  - `UseDarkStatusBarIcons` returns `false`, so the Android status bar draws light icons in Day and Dark alike. The base default is `null`, which leaves the bar as the platform theme sets it; the doc comment records why this head overrides it: the strip under the status bar is the dark app-bar colour in both themes, and without the override the platform switches to dark, near-invisible icons on a Day toggle. The base reads the value at attach and on every app theme change, and the other platforms ignore it. A sibling member, `UseDarkNavigationBarIcons`, stays at its `null` default here.
  - `OnSystemBarsResync` (inside `#if ANDROID`) overrides the base's empty Android hook, which the base runs before applying the bar icon appearance, at attach and on every theme change, each time at once and again on the next frame. The override returns early unless the activity is an AndroidX `ComponentActivity`, picks a navigation-bar `SystemBarStyle` that follows the **app** theme rather than the system one, and calls `EdgeToEdge.Enable` again with a transparent dark status-bar style and that navigation style, re-applying the edge-to-edge setup [MainActivity](#mainactivity) performs at startup (`MMCA.ADC.UI/Platforms/Android/MainActivity.cs`). The two scrim colours are AndroidX's own defaults, 90% white and 50% near-black, held as static fields. The doc comment records the reason: after a theme toggle the platform re-applies the theme's bar appearance and would leave the scrim in the previous mode.
- **Why it's built this way**: the back-button handling and the system-bar re-sync timing live in `MMCA.Common.UI.Maui`, so ADC's and Store's hybrid heads share one implementation; the head contributes only what is specific to it, its WebView reference and the colours of its own chrome, through overridable members. Store answers the icon question differently (its `MainPage` returns `StatusBarIcons.UseDarkIcons`, which follows the surface under the bar), which is why the choice is a per-head override rather than a framework constant.
- **Where it's used**: constructed by [App](#app) as the content of the single window (`MMCA.ADC.UI/App.xaml.cs`); it is the visual root on every platform head.
- **Caveats / not-in-source**: the `blazorWebView` field is generated from the paired `MainPage.xaml`, which also pins the native page background to the theme's light and dark surface colours and mounts the shared `Routes` component at `#app`; the back-navigation logic and the system-bar apply sequence live in [MainPageBase](group-26-device-capability-layer.md#mainpagebase) and are taught in [Group 26](group-26-device-capability-layer.md). The "Run 22 D13" tag in the doc comments refers to a test-run finding recorded outside this repository's source.

### App

> MMCA.ADC.UI · `MMCA.ADC.UI` · `MMCA.ADC.UI/App.xaml.cs` · Level 4 · class (partial)

- **What it is**: the cross-platform MAUI `Application` root. It creates the single window that hosts [MainPage](#mainpage), and therefore the Blazor WebView, titles it with the app's brand, and wires that window's background/foreground callbacks into the shared app-lock lifecycle. (The Windows head has its own separate `App` class deriving from `MauiWinUIApplication` at `MMCA.ADC.UI/Platforms/Windows/App.xaml.cs` and forwarding to `MauiProgram.CreateMauiApp()`; see the WinUI [App](#app-1).)
- **Depends on**: [MainPage](#mainpage); MAUI's `Application`, `Window`, `IActivationState`, and `Handler.MauiContext.Services`/`IPlatformApplication.Current.Services`, to reach the DI-registered [IAppLifecycleNotifier](group-26-device-capability-layer.md#iapplifecyclenotifier) behind the framework's `AttachMmcaAppLifecycle`.
- **Concept introduced, the MAUI application object.** One `App` per process owns the window graph. Here `CreateWindow` builds a single `Window` wrapping a fresh `MainPage`, titled with the `WindowTitle` constant, then arms the app-lock overlay on it. `WindowTitle` is `"AtlDevCon"`: the brand the Windows title bar and the Mac Catalyst window chrome show, and the same name the csproj's `ApplicationTitle` gives the installed app, which [MauiHostShellTests](group-29-testing-infrastructure.md#mauihostshelltests) pins together (`WindowTitle_IsTheApplicationTitle`, `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/MauiHostShellTests.cs`). Contrast this with the per-platform entry points ([AppDelegate](#appdelegate), [MainApplication](#mainapplication), [Program](#program)), which boot the framework and then defer to this shared class.
- **Walkthrough**: three members. The private `WindowTitle` constant is described above. The constructor is an expression body calling `InitializeComponent()` from the XAML-generated partial, and nothing else. The comment above it records why `App` does not mirror the Day/Dark theme: the framework's `NativeThemeSync` saves the choice natively on every change, and [MainPageBase](group-26-device-capability-layer.md#mainpagebase) applies it before the page's first frame and hands it to the WebView's pre-paint, whereas a mirror written only on sleep goes stale after a quick kill, so a relaunch right after a switch would paint the previous theme. `CreateWindow(IActivationState?)` is the window override: it creates the `Window`, then forwards the window's background/foreground callbacks to the shared `IAppLifecycleNotifier` via `window.AttachMmcaAppLifecycle(services)` (SEC-ADC-67), which is what lets the app-lock overlay re-arm. A hybrid head keeps its Blazor render tree alive across a background/foreground cycle, so without this the biometric gate engages once at first render and never again, letting anyone handed an unlocked device reopen it straight into the signed-in session. The same call also keeps the window out of the app-switcher snapshot while app lock is enabled, through [AppSnapshotProtection](group-26-device-capability-layer.md#appsnapshotprotection). `ReLockAfter` is left at the framework default of 30 seconds, short enough that a device handed over mid-conference re-prompts and long enough that a glance at a notification does not. The services lookup falls back from `Handler?.MauiContext?.Services` to `IPlatformApplication.Current?.Services` and is guarded with `if (services is not null)`, because a window created before the app handler exists must not take the whole head down over a lock that would simply stay armed. There are no lifecycle overrides and no DI registration here; that all lives in [MauiProgram](#mauiprogram).
- **Why it's built this way**: keeping `App` to a single-window factory concentrates composition in `MauiProgram`, navigation in `MainPage`, and theme persistence in the framework, so the application root stays trivial and platform-agnostic; the app-lock wiring is attached defensively here because `CreateWindow` is the one place that owns the window instance the lifecycle notifier needs to observe. Naming the window title once as a constant gives the text-reading fitness test a single literal to compare with the csproj.
- **Where it's used**: named as the app type in `builder.UseMauiApp<App>()` (`MMCA.ADC.UI/MauiProgram.cs`); the MAUI framework instantiates it after each platform head calls `CreateMauiApp()`.

### SceneDelegate

> MMCA.ADC.UI · `MMCA.ADC.UI` · `MMCA.ADC.UI/Platforms/iOS/SceneDelegate.cs` · Level 5 · class

- **What it is**: the iOS window-scene delegate. It owns the two scene-level hooks of the iOS head: Universal Links ([ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)), handed to the framework's `PlatformDeepLinks` helper, and home-screen quick actions ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)), forwarded to Essentials, each on both the cold-launch and the running-app path. The application-level APNs callbacks stay on [AppDelegate](#appdelegate) (class summary).
- **Depends on**: MAUI's `MauiUISceneDelegate`; the framework's static `PlatformDeepLinks` helper from `MMCA.Common.UI.Maui.Capabilities.Navigation` (defined at `MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Navigation/PlatformDeepLinks.cs`), which composes the route through [DeepLinkDispatcher](group-26-device-capability-layer.md#deeplinkdispatcher)`.TryComposeRoute` and publishes it through [IDeepLinkDispatcher](group-26-device-capability-layer.md#ideeplinkdispatcher); the `Microsoft.Maui.ApplicationModel.Platform` Essentials helper aliased as `EssentialsPlatform`; and `Foundation`/`UIKit`.
- **Concept introduced, the UIScene life cycle.** Per the comments in `SceneDelegate.cs` and `Info.plist`, apps built against the iOS 27 SDK must adopt the UIScene life cycle or they abort at launch on iOS 27. The `UIApplicationSceneManifest` in `MMCA.ADC.UI/Platforms/iOS/Info.plist` names this class as `UISceneDelegateClassName` for MAUI's default scene configuration and declares a single window (`UIApplicationSupportsMultipleScenes` false). Under that life cycle UIKit stops calling the app delegate's `application:continueUserActivity:` and `application:performActionForShortcutItem:`, and each event arrives by one of two routes: on a cold launch inside the `UISceneConnectionOptions` passed to `WillConnect`, and for a running app through a dedicated scene callback. The product concept matches [MainActivity](#mainactivity)'s App Links but the plumbing differs: iOS delivers the tapped web URL as an `NSUserActivity` of type `BrowsingWeb`. A second concept is **ask before you publish**: an exception escaping a UIKit callback terminates the app, so the delegate never calls the dispatcher's throwing `Publish` with a raw route. It hands the URL to `PlatformDeepLinks.TryPublish`, whose shape check (SEC-ADC-65) drops a crafted link instead of throwing. [Rubric §25, Navigation & IA] applies because deep links and shortcuts resolve to in-app routes on iOS exactly as on Android, through the same helper and dispatcher.
- **Walkthrough**
  - `WillConnect(UIScene, UISceneSession, UISceneConnectionOptions)` runs the base first, then walks `connectionOptions.UserActivities` and publishes the first `BrowsingWeb` activity whose `WebPageUrl` `PlatformDeepLinks.TryPublish` accepts, breaking out after it. If the connection options carry a `ShortcutItem` it forwards it to `EssentialsPlatform.PerformActionForShortcutItem` with a no-op completion handler, covering a cold launch from a quick action.
  - `ContinueUserActivity(UIScene, NSUserActivity)` is the running-app Universal Link path: it returns `true` only when the activity is `BrowsingWeb` **and** `TryPublish` succeeds; every other case, including a rejected route, defers to the base implementation.
  - `PerformAction(UIWindowScene, UIApplicationShortcutItem, Action<bool>)` is the running-app quick-action path: it forwards to `EssentialsPlatform.PerformActionForShortcutItem` and relays the result to UIKit's completion handler. Without the Essentials forwarding the app opens but `OnAppAction` never fires.
  - The iOS `TryPublish` overload (`PlatformDeepLinks.cs`) returns `false` for a null URL, splits the URL with `NSUrlComponents` and composes the route from its percent-encoded path, query and fragment through `DeepLinkDispatcher.TryComposeRoute`, which drops a route that is not app-relative, then resolves [IDeepLinkDispatcher](group-26-device-capability-layer.md#ideeplinkdispatcher) from `IPlatformApplication.Current.Services` and publishes, returning `false` when no dispatcher is registered.
  - The `[Register("SceneDelegate")]` attribute exposes the type to the Objective-C runtime under the name the Info.plist manifest uses.
- **Why it's built this way**: mirroring the Android deep-link path through one shared helper and dispatcher means the in-app navigation logic is written once in the shared `DeepLinkListener`, and turning a native link into a route is written once in `PlatformDeepLinks`, so the delegate only forwards its native event. The dispatcher enforces the route shape at `Publish` so no head can forget it, while the helper asks the same rule first so that enforcement never surfaces as a crash. Handling both the connection options and the running-app callbacks keeps cold-start and warm-start links and shortcuts behaviorally identical, the same guarantee [MainActivity](#mainactivity) gets from `OnCreate` plus `OnNewIntent`.
- **Where it's used**: instantiated by UIKit for the application scene named in `MMCA.ADC.UI/Platforms/iOS/Info.plist`; no C# code constructs it, and the only other code reference is the `cref` in the [AppDelegate](#appdelegate) class summary.
- **Caveats / not-in-source**: whether iOS actually routes a tapped URL to the app depends on the associated-domains entitlement and a live `apple-app-site-association` file on the public host, an operational fact outside this repo.

### MainActivity

> MMCA.ADC.UI · `MMCA.ADC.UI` · `MMCA.ADC.UI/Platforms/Android/MainActivity.cs` · Level 0 · class

- **What it is**: the Android launcher activity for the MAUI host. It does three jobs: declare which configuration changes it handles in-process (so Android does not restart the activity and tear down the Blazor WebView), receive verified https App Links ([ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)) and hand each link to the framework's `PlatformDeepLinks` helper, which publishes its route to the shared deep-link dispatcher, and forward the MAUI app-action intent to Essentials so quick-action taps actually raise `OnAppAction`.
- **Depends on**: the framework's static `PlatformDeepLinks` helper from `MMCA.Common.UI.Maui.Capabilities.Navigation` (defined at `MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Navigation/PlatformDeepLinks.cs`), which in turn uses [DeepLinkDispatcher](group-26-device-capability-layer.md#deeplinkdispatcher)`.TryComposeRoute` and publishes through [IDeepLinkDispatcher](group-26-device-capability-layer.md#ideeplinkdispatcher); MAUI's `MauiAppCompatActivity` and the `Microsoft.Maui.ApplicationModel.Platform` Essentials helper aliased as `EssentialsPlatform`; AndroidX's `EdgeToEdge` and `SystemBarStyle`; and the Android intent/activity SDK.
- **Concept introduced, `ConfigurationChanges` and WebView preservation.** By default Android destroys and recreates an activity on orientation, theme, or density changes; for a `BlazorWebView` that destruction tears down the hosted component tree and loses UI state. The `[Activity(... ConfigurationChanges = ScreenSize | Orientation | UiMode | ScreenLayout | SmallestScreenSize | Density)]` attribute tells Android the activity handles those events itself, so no recreation happens. The second concept is **verified App Links**: the first `[IntentFilter]` claims `https` URLs on `PublicWebHost` with `AutoVerify = true`, narrowed by `DataPathPrefixes` to `/conference/`, `/engage/`, `/happening-now`, `/feedback/`, `/auth/oauth-complete` and `/auth/sign-in-link` so only those routes open the app and any other page on the host (such as `/login`) stays in the browser (the same set iOS applinks declares, pinned by `MobileHostParityTests`). It only takes effect if a live `assetlinks.json` carrying the Play App Signing fingerprint is served from that host (class summary). The third is the **app-action intent filter** paired with the `OnResume`/`OnNewIntent` forwarding: without both, a launcher shortcut tap resolves to nothing. The fourth is **route shape validation before publish**, owned by the framework: this activity is exported, so any app on the device can reach it with an explicit intent that bypasses the manifest filters' scheme and host, and the route shape check is what keeps such a link inside the app origin. A route that is not app-relative (for example a protocol-relative path, which the WebView would resolve to an external site) is dropped silently instead of thrown out of a platform callback (SEC-Common-88, SEC-ADC-65). [Rubric §25, Navigation & IA] applies because deep links and shortcuts both land the user on the right in-app route; [Rubric §22, Responsive/Cross-Browser] applies because the config-change handling is what keeps the single WebView UI stable across rotations and theme switches.
- **Walkthrough**: `PublicWebHost` is a compile-time constant naming the production UI container-app host, and it must match `PublicSite:BaseUrl` in the embedded `appsettings.json` (`MMCA.ADC.UI/appsettings.json`) and the `applinks` entry in `Platforms/iOS/Entitlements.plist`, so a custom-domain cutover touches these three binary spots plus the verification URLs in `Docs/MobileReleaseRunbook.md` (comment). `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/MobileHostParityTests.cs` fails when the three hosts differ. `OnCreate` does two things after the base call. First it enables edge-to-edge drawing on every Android version with `AndroidX.Activity.EdgeToEdge.Enable(this, SystemBarStyle.Dark(Color.Transparent.ToArgb()))`: `MauiAppCompatActivity` already lays the window out behind the system bars and the page pads itself for them (the status-bar spacer in `index.html` plus the navigation-bar fallback [MainPageBase](group-26-device-capability-layer.md#mainpagebase) hands the page), but below API 35 the bars keep the theme's opaque `colorPrimaryDark` without this call, so it makes older devices draw the same chrome. The navigation bar takes the platform default scrim. It runs after `base.OnCreate` because MAUI swaps the splash theme for the main theme inside it and the decor view must not be created under the splash theme, and the `Dark` style keeps light status-bar icons because the spacer under them is the dark app-bar colour in both Day and Dark mode (comment). Second, it calls `PlatformDeepLinks.TryPublish(Intent)` only when `savedInstanceState is null`, covering a fresh cold start: a restore (recreation after process death, or after a configuration change this activity does not handle in-process) carries the original launch intent, which was already delivered, so republishing it would replay that link (A-27). `OnResume` calls `EssentialsPlatform.OnResume(this)` so Essentials can process a pending app-action intent on a cold-start shortcut launch. `OnNewIntent` first assigns `Intent = intent` so `Activity.Intent` stays in step with the link being handled and a later recreation reads this intent rather than the one that first launched the activity (the activity is `LaunchMode.SingleTop`), then forwards to `EssentialsPlatform.OnNewIntent(intent)` and hands the intent to `PlatformDeepLinks.TryPublish(intent)`, covering warm re-entry. The Android `TryPublish` overload (`PlatformDeepLinks.cs`) ignores anything that is not an `ActionView` intent carrying data, composes the route from the intent URI's **encoded** path, query and fragment through `DeepLinkDispatcher.TryComposeRoute`, which drops a route that is not app-relative, and only then publishes it: the private `Publish` resolves [IDeepLinkDispatcher](group-26-device-capability-layer.md#ideeplinkdispatcher) from `IPlatformApplication.Current.Services`, returns `false` when it is absent, and otherwise calls `Publish(route)`, which buffers one route across a cold start until the shared `DeepLinkListener` drains it. The activity ignores the returned `bool`. The scheme and host are dropped, which is why the widget's placeholder host still works.
- **Why it's built this way**: the config-changes list is not boilerplate; dropping any entry silently reintroduces an activity restart that only shows up on a physical device rotation or theme switch. Routing both intent callbacks through one helper keeps cold-start and warm-start deep links behaviorally identical, and gating the cold-start publish on `savedInstanceState` plus keeping `Intent` current in `OnNewIntent` together make each link deliver exactly once even across activity recreation. The Essentials forwarding is required plumbing rather than a choice. The framework, not this activity, owns turning a link into a route and the route-shape rule: `PlatformDeepLinks` is the one helper both this activity and the iOS [SceneDelegate](#scenedelegate) hand their links to, so every head reads a link the same way, while the platform callbacks themselves stay in the head.
- **Where it's used**: the Android launcher (`MainLauncher = true`); it is also the explicit target of the widget's tap `PendingIntent` in [NowNextWidgetProvider](#nownextwidgetprovider) (`MMCA.ADC.UI/Platforms/Android/NowNextWidgetProvider.cs`).
- **Caveats / not-in-source**: whether Android has actually verified the App Link association depends on the live `assetlinks.json` on the production host, which is an operational fact outside this repo (the class summary points at `Docs/MobileReleaseRunbook.md`).

### DeviceUIModule

> MMCA.ADC.UI · `MMCA.ADC.UI` · `MMCA.ADC.UI/DeviceUIModule.cs` · Level 8 · class (sealed)

- **What it is**: the MAUI-head-only UI module ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). It contributes the Device settings page (`MMCA.ADC.UI/Pages/DeviceSettings.razor`) plus its nav item, and it registers the layout components that turn native device events into in-app behavior. Web heads never register it, so none of its pages or components exist there.
- **Depends on**: [IUIModule](group-15-common-ui-framework.md#iuimodule) (implements) and [NavItem](group-15-common-ui-framework.md#navitem); the shared `DeepLinkListener`, `BiometricGate`, and `PushRegistrationListener` components from `MMCA.Common.UI.Components.Capabilities`, `NativeThemeSync` from `MMCA.Common.UI.Maui.Components`, and the head's own [AppActionTitleRefresher](#appactiontitlerefresher) from `MMCA.ADC.UI.Services`; `System.Reflection` and MudBlazor `Icons`.
- **Concept introduced, UI modules as a composition unit.** [IUIModule](group-15-common-ui-framework.md#iuimodule) lets each module contribute nav items, layout components, and its own assembly to the shared router. The shared router's `AppAssembly` is `MMCA.Common.UI`, so a module's `Assembly` has to reach `AdditionalAssemblies` before its `[Route]` pages resolve at all (class summary). `NavItems` exposes one Device settings entry whose title is a resource **key** (`"Nav.DeviceSettings"`) rather than display text, resolved at render time by the shared `NavMenu` against the co-located `DeviceUIModule.resx` pair via the `typeof(DeviceUIModule)` resource marker ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html), comment; the resx pair is `MMCA.ADC.UI/DeviceUIModule.resx` and `MMCA.ADC.UI/DeviceUIModule.es.resx`). [Rubric §18, UI Architecture] assesses how features compose into a shell: this is the extension point that lets a device-only capability slot into a shared Blazor UI without the web heads knowing it exists. [Rubric §27, i18n] is touched by deferring the nav title to a resource lookup instead of hardcoding English.
- **Walkthrough**: three get-only properties are the entire surface. `NavItems` holds the single nav entry pointing at `/settings/device` with the `AppSettingsAlt` icon. `LayoutComponentTypes` lists five components the shared layout renders once each, in order: `DeepLinkListener`, `BiometricGate`, `PushRegistrationListener`, `NativeThemeSync`, which per the adjacent comment drives MAUI's own `AppTheme` from the Blazor theme preference so the native chrome stops tracking the OS independently of the in-app toggle ([ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)), and [AppActionTitleRefresher](#appactiontitlerefresher), which re-sets the home-screen quick actions on every WebView boot so their titles follow an in-app language switch, a switch that reloads only the WebView. `Assembly` is an expression-bodied property returning this project's assembly. There is no constructor logic: the module is a declarative manifest.
- **Why it's built this way**: registering device concerns through the same [IUIModule](group-15-common-ui-framework.md#iuimodule) contract the business modules use keeps the MAUI head from special-casing composition. Hosting the quick-action title refresh as a layout component ties it to the WebView's own boot, which is what an in-app language switch triggers, rather than to process start.
- **Where it's used**: registered as a singleton `IUIModule` in [MauiProgram](#mauiprogram) (`MMCA.ADC.UI/MauiProgram.cs`); its layout components render inside the shared `MMCA.Common.UI` layout, and inside Engagement's `PresenterLayout`, which renders the same list.

### WebAuthenticatorCallbackActivity

> MMCA.ADC.UI · `MMCA.ADC.UI` · `MMCA.ADC.UI/Platforms/Android/WebAuthenticatorCallbackActivity.cs` · Level 0 · class

- **What it is**: the Android activity that catches the custom-scheme OAuth completion redirect and hands control back to MAUI's `WebAuthenticator`. After the Identity service's `CompleteAsync` finishes a social login it redirects the system browser to `atldevcon://oauth-complete?code=...`, Android routes that URI here, and the base class resumes the pending `AuthenticateAsync` with the captured parameters ([ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)).
- **Depends on**: `Microsoft.Maui.Authentication.WebAuthenticatorCallbackActivity` (base class) and the Android SDK activity/intent attributes. No first-party types.
- **Concept introduced, custom-scheme OAuth return on mobile.** Unlike the web heads, which get an ordinary HTTP redirect back to an origin the browser already trusts, a native app receives the OAuth result through a registered URI scheme. The `[IntentFilter]` declares the app as a handler for `ActionView` intents whose `DataScheme` is the `CallbackScheme` constant, with the `Default` and `Browsable` categories so a browser can launch it. `NoHistory = true` and `LaunchMode.SingleTop` keep the callback out of the back stack and reuse the existing task instead of stacking a second one. [Rubric §26, Front-End Security] assesses how client auth flows avoid token leakage: the scheme is an allowlisted return target and the class body holds nothing but a constant, so there is no place here for a code or token to be logged or mishandled. [Rubric §11, Security] applies to the same allowlist coupling on the server side.
- **Walkthrough**: the class is behavior-free by design: the whole contract lives in the attributes, and `CallbackScheme = "atldevcon"` must stay in lockstep with `OAuth:MobileRedirectScheme` in the embedded `appsettings.json` (`MMCA.ADC.UI/appsettings.json`, which is `"atldevcon"`) and with the Identity service's `OAuth:AllowedReturnUrlSchemes` allowlist (class summary). iOS declares the same scheme under `CFBundleURLSchemes` in its `Info.plist`, and `TheOAuthCallbackScheme_IsTheSameInAllFourPlaces` (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/MobileHostParityTests.cs`) compares all four.
- **Why it's built this way**: subclassing the MAUI base activity is the framework-sanctioned way to receive the redirect; all the app supplies is the scheme and the intent-filter metadata. Keeping the scheme constant next to the filter keeps the coupling (app attribute, iOS plist, app config, Identity allowlist) visible where Android reads it.
- **Where it's used**: invoked by the Android OS during the OAuth flow that the framework's [MauiExternalAuthBroker](group-26-device-capability-layer.md#mauiexternalauthbroker) starts through `WebAuthenticator`. The login page offers the providers named by the [IOAuthUISettings](group-15-common-ui-framework.md#ioauthuisettings) that `AddUIShared` registers in [MauiProgram](#mauiprogram) (a `ConfigurationOAuthUISettings` over the embedded configuration, `MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`); it is never called from managed code.

### NowNextWidgetProvider

> MMCA.ADC.UI · `MMCA.ADC.UI` · `MMCA.ADC.UI/Platforms/Android/NowNextWidgetProvider.cs` · Level 2 · class (sealed)

- **What it is**: the Android home-screen `AppWidgetProvider` (adc-specifications section 11.10, per the class summary) that renders a "Now / Next" card. On each update it fetches the anonymous, 60s-cached `GET Events/now-next` snapshot (the id-less form, where the server picks the live published event, else the next upcoming one, else the most recently ended one) and renders one "Now" and one "Next" line. With no published event it shows its own name and "nothing scheduled". It never throws: a failed fetch leaves the previous `RemoteViews` in place. The endpoint it calls is `[AllowAnonymous]` and output-cached under the `ConferenceCacheTags.NowNextPolicy` policy (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/EventsController.cs`, with the 60 second duration set in `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`).
- **Depends on**: [NowNextWidgetContent](#nownextwidgetcontent) and [NowNextWidgetSession](#nownextwidgetsession) (what to show), [MainActivity](#mainactivity) (the tap target), `IConfiguration` resolved from `IPlatformApplication.Current.Services`, `System.Net.Http.HttpClient`, and the Android widget SDK.
- **Concept introduced, best-effort background rendering under a platform time budget.** `OnUpdate` must return fast, so after null-guarding its three arguments it calls `GoAsync()` to keep the broadcast alive while the snapshot downloads, then starts `UpdateWidgetsAsync` without awaiting it; the comment records that the platform budget is roughly 10s, far above one cached GET. `UpdateWidgetsAsync` wraps the whole flow in a `try`/`catch` that swallows every exception, with the `CA1031` suppression justified inline (a widget update is best-effort and the last rendering stays), and always calls `pendingResult?.Finish()` in `finally`. [Rubric §29, Resilience & Business Continuity] assesses graceful degradation: a network failure or an unreadable answer degrades to the stale card rather than to a visible error. [Rubric §23, Front-End Performance] is engaged by leaning on the server's output cache and a short client timeout instead of any local polling loop: the widget metadata asks Android for an update every 30 minutes (`MMCA.ADC.UI/Platforms/Android/Resources/xml/nownext_widget_info.xml`).
- **Walkthrough**: `BuildViews` inflates the `nownext_widget` layout, sets the event-name text (the widget's own name when the content names no event), reads three localized strings from Android resources, and fills the Now/Next lines through `FormatRow`, showing the "nothing scheduled" string when `Now` is empty and an empty string when `Next` is empty. It then builds an **explicit** tap intent targeting [MainActivity](#mainactivity) with `ActionView` and the app-internal `https://app.internal/happening-now` URI; the comment above it records that only the URI *path* is consumed by the deep-link publisher, which makes the host part a placeholder rather than a real destination. The `PendingIntent` is created `UpdateCurrent | Immutable` and attached to the widget root. `FormatRow` does the invariant `HH:mm` formatting described under [NowNextWidgetSession](#nownextwidgetsession). `FetchSnapshotAsync` reads `Api:ApiEndpoint` from configuration (the gateway base URL in `MMCA.ADC.UI/appsettings.json`), returns `null` when it is missing, builds a short-lived `HttpClient` with an 8s timeout, GETs the relative `Events/now-next`, and hands the status code and body to [NowNextWidgetContent](#nownextwidgetcontent)`.Decide`. A `null` from either step means "keep the card", so `UpdateWidgetsAsync` returns without touching the views.
- **Why it's built this way**: a widget update runs from a broadcast, with no page of its own to report a failure on, so the inputs are null-guarded and every failure ends quietly to preserve the prior render. The one answer that does change the card without a snapshot is a 404, because it says something about the schedule: no event is published. That decision sits in [NowNextWidgetContent](#nownextwidgetcontent), outside the Android code, so a test can reach it. The `GoAsync`/`Finish` pairing is the Android-sanctioned way to do async work from a receiver without triggering an ANR.
- **Where it's used**: registered through `[BroadcastReceiver]`, `[IntentFilter]`, and `[MetaData]` and driven by the Android `AppWidgetManager`; its tap routes into [MainActivity](#mainactivity)'s deep-link path.
- **Caveats / not-in-source**: the widget layout and string ids (`Resource.Layout.nownext_widget`, `Resource.Id.*`, `Resource.String.*`) resolve against generated Android resources declared under `Platforms/Android/Resources`, not in this file. The comment asserts that [MainApplication](#mainapplication) has already initialized MAUI by the time a receiver runs in this process; the code still bails quietly if configuration turns out to be unresolvable.

### MauiProgram

> MMCA.ADC.UI · `MMCA.ADC.UI` · `MMCA.ADC.UI/MauiProgram.cs` · Level 11 · class (static)

- **What it is**: the composition root for the MAUI Blazor Hybrid app. `CreateMauiApp` builds the DI and configuration graph that runs Blazor components inside a native WebView on Android, iOS, macOS (Catalyst), and Windows: it loads embedded configuration, registers MudBlazor and the shared UI services, conditionally registers each module's UI, registers push and the camera barcode scanner, and wires the MAUI-specific auth and device-capability services.
- **Depends on**: the shared registrations `AddUIShared`, `AddAuditHistoryUI`, `UseMauiDeviceCapabilities`, `UseMmcaMauiErrorHandling`, `AddInAppDiagnostics`, `AddCommonMauiAppUserAgent`, `AddMauiPushDeviceTokenProvider`, `AddCommonMauiPublicLinkBuilder`, `AddCommonMauiTokenStorage`, and `UseCommonBarcodeScanner`; [UIModuleConfiguration](group-15-common-ui-framework.md#uimoduleconfiguration), [IOAuthUISettings](group-15-common-ui-framework.md#ioauthuisettings) with [ConfigurationOAuthUISettings](group-15-common-ui-framework.md#configurationoauthuisettings) (both registered inside `AddUIShared`), [IHomePageContent](group-15-common-ui-framework.md#ihomepagecontent) with [ADCHomePageContent](group-21-conference-ui.md#adchomepagecontent), [IUIModule](group-15-common-ui-framework.md#iuimodule) with [DeviceUIModule](#deviceuimodule), [AppActionsInitializer](#appactionsinitializer) and [AppActionRouteMap](#appactionroutemap), [DevelopmentCertificatePolicy](group-15-common-ui-framework.md#developmentcertificatepolicy) (Debug builds only), [MauiSecureTokenStore](group-26-device-capability-layer.md#mauisecuretokenstore) with [SecureStoreTokenStorageService](group-15-common-ui-framework.md#securestoretokenstorageservice), [ITokenRefresher](group-15-common-ui-framework.md#itokenrefresher) with [DirectApiTokenRefresher](group-15-common-ui-framework.md#directapitokenrefresher), [JwtAuthenticationStateProvider](group-15-common-ui-framework.md#jwtauthenticationstateprovider), [IPublicLinkBuilder](group-15-common-ui-framework.md#ipubliclinkbuilder), [IBarcodeScannerService](group-26-device-capability-layer.md#ibarcodescannerservice), [IDeepLinkDispatcher](group-26-device-capability-layer.md#ideeplinkdispatcher), and [App](#app); externals MudBlazor, CommunityToolkit.Maui, and `System.Resources.ResourceManager`; plus the `MMCA.Common.UI.Maui` package, the Conference, Engagement and Identity UI projects, and the Notification UI inside `MMCA.Common.UI`.
- **Concept introduced, registration-order-sensitive composition on top of `TryAdd` defaults.** The shared framework registers safe defaults with `TryAdd` and this host overrides them with a plain `Add`: a later plain `Add` wins, and a `TryAdd` no-ops once something is already present, so the container gives such an override the contract in either order. The host still fixes one order and states it once, as a two-clause **ordering contract** above the registration sequence, so the per-call comments below it can stay short. Clause 1: everything that *overrides* a shared default (`UseMauiDeviceCapabilities`, the push token providers, `UseCommonBarcodeScanner`) goes *after* `AddUIShared`, which `TryAdd`s a null or neutral implementation per capability contract. The comment's reason, that a plain `Add` only beats a default by being the last registration, is stricter than the container is: an `Add` that ran first would make the `TryAdd` skip. Clause 2: a module that registers its own default with a plain `Add` must be overridden by a later one, which is why `AddCommonMauiPublicLinkBuilder` stays after every module registration. That need is real, but no ADC UI module registers an `IPublicLinkBuilder`, so the clause is a precaution. The same comment block records how the contract is enforced: no MAUI TFM has a test project in this workspace, so [MauiHostShellTests](group-29-testing-infrastructure.md#mauihostshelltests) reads this file as text and pins both clauses, four calls after `AddUIShared` (`AddCommonMauiAppUserAgent`, `UseMauiDeviceCapabilities`, `AddMauiPushDeviceTokenProvider`, `UseCommonBarcodeScanner`) and the public link builder after every `Add*UI` module call (`MauiProgram_RegistersEachOverrideAfterAddUIShared_AndThePublicLinkBuilderAfterEveryModule`, `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/MauiHostShellTests.cs`). Anything expressible without a MAUI type belongs outside this file instead, with [AppActionRouteMap](#appactionroutemap) and [NowNextWidgetContent](#nownextwidgetcontent) named as the pattern, linked into the plain (non-MAUI) `MMCA.ADC.Engagement.UI.Tests` project and asserted there. [Rubric §18, UI Architecture] assesses how the UI host is composed: one shared component graph parameterized per platform head. [Rubric §22, Responsive/Cross-Browser] applies because the same Blazor code targets four platforms from this single builder. [Rubric §14, Testability] is served despite the missing MAUI test project, by the text-reading fitness test plus logic exported into MAUI-free types. [Rubric §11, Security] and [Rubric §17, DevOps] both bear on the `#if DEBUG` block below.
- **Walkthrough**
  - `StartupResources`: a static `ResourceManager` over `MMCA.ADC.UI.MauiProgram`, needed because some startup strings are handed to a registration made **before** `Build()`, where no service provider and therefore no `IStringLocalizer` exists yet to inject, unlike [AppActionsInitializer](#appactionsinitializer), which runs inside `Build()` and can resolve one (doc comment). The two strings are the scanner's cancel label and camera description. It is the same co-located resx convention every other localized string in this head uses (`MMCA.ADC.UI/MauiProgram.resx` and its `.es.resx` sibling), read through the resource manager instead of the localizer.
  - Builder chain: `UseMauiApp<App>()`, `UseMauiCommunityToolkit()` (required by the speech-to-text capability of [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html), and the toolkit analyzer insists the call sits in the app's own chain), a font registration, and `ConfigureEssentials(essentials => essentials.OnAppAction(HandleAppAction))` for home-screen quick actions, whose titles [AppActionsInitializer](#appactionsinitializer) sets while the app is built.
  - Configuration: MAUI does not auto-load config files, so the executing assembly's `MMCA.ADC.UI.appsettings.json` manifest resource stream is read and added through `AddJsonStream`, guarded by a null check on the stream.
  - Core UI services: `AddMauiBlazorWebView()` and `AddMudServices()`, then `AddUIShared(builder.Configuration)`, which also registers the OAuth button settings over this configuration, the `OAuth` section of the embedded appsettings (the framework's `TryAddSingleton<IOAuthUISettings>` of a `ConfigurationOAuthUISettings` in `MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`), so the head registers no OAuth settings of its own and the [ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html) broker routes the social logins through the system browser. After it come `AddCommonMauiAppUserAgent()` (see the next bullet), `AddAuditHistoryUI()` (the audit-history client that the organizer detail pages' history panels read through, [ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html)), and `UseMauiDeviceCapabilities("mmca-exports")`.
  - `AddCommonMauiAppUserAgent()` (defined at `MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`) makes the app identify itself on every `APIClient` call (`AtlDevCon/{version} ({platform} {os}; MmcaApp)`), so the refresh session records a User-Agent and the signed-in devices list reads "AtlDevCon app on Android" instead of "Unrecognized device". It appends a handler to the `APIClient` that `AddUIShared` registers, and the comment places it after that call; registrations on a named client accumulate, so the order decides only where the handler sits in the chain.
  - `UseMauiDeviceCapabilities("mmca-exports")` (defined at `MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/HostingDependencyInjection.cs`) registers the native capability overrides, which ordering-contract clause 1 places after `AddUIShared`, and also wires `Plugin.LocalNotification`, the notification-tap deep-link bridge, and the in-process culture switch (`UseMauiCulture`, [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)). Its argument names the temp folder where the sensitive-file saver stages the personal-data export for the share sheet: the framework empties that folder before each write and purges it at app start and on every sign-in, sign-out and server-ended session, and the head keeps the folder name earlier versions of this head staged in, so their leftovers are purged too.
  - `UseMmcaMauiErrorHandling()` installs last-chance handlers for `AppDomain.UnhandledException` and `TaskScheduler.UnobservedTaskException` so a managed exception nobody caught is logged instead of vanishing. An exception that reaches the first one still ends the process; an unobserved task exception does not, on .NET 10 and 11, with or without the handler. Its comment flags that, unlike its neighbours, this call is ordering-insensitive: the handlers are installed when the app is *built*, so a logging provider registered after this line is still picked up. [Rubric §13, Observability & Operability] is the category this call serves.
  - `AddInAppDiagnostics()` registers the in-app diagnostics log: an `ILoggerProvider` that keeps the last 500 Information-or-above entries in memory, so the app has a log the attendee can copy or share from Device settings. It is the only `ILoggerProvider` this file registers, in Debug and Release alike (the comment speaks of a Debug logger compiled out of store builds, but no build adds one), so the entry for a process-ending exception is lost with the process. Its comment records that nothing is written to disk or sent anywhere unless the user shares it, and that the call is ordering-insensitive like the line above, because the logger factory reads every registered provider when the app is built. This is the same §13 concern carried into release builds.
  - `AddMauiPushDeviceTokenProvider()` registers the credentialed push token providers ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)): the framework picks FCM on Android and APNs on iOS/MacCatalyst, and its plain `Add` beats the `TryAdd` null default. Windows registers nothing and keeps that default. The comment records that the registration is config-gated (with `Push:Fcm` blank and `Push:Apns:Enabled` false, both providers yield null and the pipeline stays inert) and that the platform wiring stays app-side: the `POST_NOTIFICATIONS` declaration in `AndroidManifest.xml` and the two iOS callbacks on [AppDelegate](#appdelegate) that publish into the framework `ApnsTokenBridge`.
  - `IHomePageContent` landing content, bound to [ADCHomePageContent](group-21-conference-ui.md#adchomepagecontent) from `MMCA.ADC.Conference.UI.Pages.Home`, then module registration: four `if` blocks gated on `UIModuleConfiguration.IsModuleEnabled(builder.Configuration, "...")` add the Identity, Conference, Engagement, and Notification UIs.
  - `AddCommonMauiPublicLinkBuilder()` overrides the browser-origin [IPublicLinkBuilder](group-15-common-ui-framework.md#ipubliclinkbuilder) default so shared and copied links carry the public web URL rather than the WebView's internal origin; the framework builder resolves against `PublicSite:BaseUrl` from the embedded appsettings, the same key that must match [MainActivity](#mainactivity)'s `PublicWebHost`. It stays *after* the module registrations by ordering-contract clause 2.
  - `UseCommonBarcodeScanner(...)` enables camera QR scanning for badge check-in, passing **deferred** `cancelText`/`cameraDescription` delegates that call `StartupText`. The comment separates the two reasons for its position: it calls sitting after `AddUIShared` a requirement, since that is the call which `TryAdd`s the null `IBarcodeScannerService` (a plain `Add` that ran first would win too, as above), and sitting below `AddEngagementUI` a convention, because Engagement owns the check-in surface but registers no scanner of its own. The same comment explains why the call stays opt-in: it brings in the ZXing handlers, so a head that never scans ships neither the handler nor the camera permission.
  - MAUI-only composition and services: the [DeviceUIModule](#deviceuimodule) singleton and the [AppActionsInitializer](#appactionsinitializer) `IMauiInitializeService`, then the auth stack of `AddCommonMauiTokenStorage()` (the framework helper at `MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs` that registers [MauiSecureTokenStore](group-26-device-capability-layer.md#mauisecuretokenstore) as the scoped raw `ISecureTokenStore` over the platform secure store and [SecureStoreTokenStorageService](group-15-common-ui-framework.md#securestoretokenstorageservice) as the scoped [ITokenStorageService](group-15-common-ui-framework.md#itokenstorageservice) above it, which checks expiry and refreshes proactively; the split keeps the graph acyclic because the refresher depends on the raw store rather than back on storage), [DirectApiTokenRefresher](group-15-common-ui-framework.md#directapitokenrefresher), [JwtAuthenticationStateProvider](group-15-common-ui-framework.md#jwtauthenticationstateprovider) and `AddAuthorizationCore()`.
  - The `#if DEBUG` block adds Blazor WebView developer tools, then gives the `APIClient` the primary handler that [DevelopmentCertificatePolicy](group-15-common-ui-framework.md#developmentcertificatepolicy)`.CreateHandler` builds (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Connectivity/DevelopmentCertificatePolicy.cs`). That framework rule accepts a certificate that validates, and a failing one only when the request goes to a development address: `localhost`, loopback, the RFC 1918 private IPv4 ranges (which include the Android emulator's host alias 10.0.2.2), IPv4 link-local, or IPv6 link-local and unique-local, never a host name other than `localhost`. So a Debug build can reach a Gateway on the ASP.NET dev cert over the LAN or from the emulator, while every public host, the production gateway the embedded settings name included, keeps full TLS validation. The handler is the managed `SocketsHttpHandler` because, per the policy's doc comment, Android's native TLS layer refuses the dev certificate before a .NET callback runs. The comment also records that this repeat `AddHttpClient("APIClient")` call only **appends** a primary-handler factory, so the client-configure delegates from `AddUIShared` still run and the 90 second `HttpClient.Timeout` they pin survives; a future edit that replaced rather than added would silently fall back to the BCL's uncoordinated 100 second default.
  - `StartupText(string resourceName, string fallback)` reads one string from `StartupResources` under `CultureInfo.CurrentUICulture`, falling back to the supplied literal if the resource is ever dropped from the resx (summary). The remarks record that the scanner registration takes deferred delegates, so each string is read once per scan, after [MauiCultureInitializer](group-26-device-capability-layer.md#mauicultureinitializer) has restored the persisted culture ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)): the scan page follows the in-app language choice, not the device locale at process start.
  - `HandleAppAction(AppAction action)` maps the action id to a route via [AppActionRouteMap](#appactionroutemap)`.RouteFor`, returns when the id is unknown, and otherwise publishes the route into [IDeepLinkDispatcher](group-26-device-capability-layer.md#ideeplinkdispatcher), which buffers it on cold start and dispatches it live otherwise.
- **Why it's built this way**: the embedded-resource config load is forced by MAUI's lack of on-disk config discovery. The stated ordering contract exists because `TryAdd`-versus-`Add` precedence is invisible at the call site and easy to break silently during a refactor, and with no MAUI test project the automated guard is a fitness test that reads this file as text. The deferred `StartupText` delegates exist because eager evaluation at registration time would freeze the scanner's chrome to whatever culture was current before the persisted language was restored. The certificate relaxation is fenced twice: `#if DEBUG` keeps it out of every Release build, and [DevelopmentCertificatePolicy](group-15-common-ui-framework.md#developmentcertificatepolicy) keeps even a Debug build validating every public host, with the rule in a framework type that `MMCA.Common.UI.Tests` asserts.
- **Where it's used**: called by every platform head: [MainApplication](#mainapplication) on Android (`MMCA.ADC.UI/Platforms/Android/MainApplication.cs`), [AppDelegate](#appdelegate) on iOS (`MMCA.ADC.UI/Platforms/iOS/AppDelegate.cs`), the MacCatalyst delegate (`MMCA.ADC.UI/Platforms/MacCatalyst/AppDelegate.cs`), and the WinUI `App` (`MMCA.ADC.UI/Platforms/Windows/App.xaml.cs`). It is the one place all UI DI is assembled for the mobile and desktop shells.
- **Caveats / not-in-source**: which modules are enabled and whether the push providers activate are decided by the embedded `MMCA.ADC.UI/appsettings.json`, not by this file. As committed, all four modules are enabled, `Push:Fcm` is filled in, and `Push:Apns:Enabled` is `false`.

### AppDelegate

> MMCA.ADC.UI · `MMCA.ADC.UI` · `MMCA.ADC.UI/Platforms/iOS/AppDelegate.cs` · Level 12 · class

- **What it is**: the iOS application delegate. It boots MAUI by returning [MauiProgram](#mauiprogram)'s app and carries the two application-level APNs registration callbacks ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)). Nothing else: the app runs the UIScene life cycle, so the scene-level hooks (Universal Links and home-screen quick actions) live on [SceneDelegate](#scenedelegate), because UIKit no longer calls the app delegate's `continueUserActivity` or `performActionForShortcutItem` once a scene manifest is present (class summary).
- **Depends on**: [MauiProgram](#mauiprogram), the framework's `ApnsTokenBridge` from `MMCA.Common.UI.Maui.Capabilities.Notifications`, MAUI's `MauiUIApplicationDelegate`, and `Foundation`/`UIKit`.
- **Concept introduced, the fixed-selector native callback.** `RegisteredForRemoteNotifications` and `FailedToRegisterForRemoteNotifications` are bound by the Objective-C registrar to *this instance* through their `[Export]` selectors, so they cannot be static and their signatures are dictated by UIKit, which is why the `CA1822` "make static" analyzer is suppressed around exactly those two members. A second concept is the **application-level versus scene-level split**: APNs registration belongs to the application, not to a window scene, so it stays here while every scene-delivered event goes to [SceneDelegate](#scenedelegate). [Rubric §3, Clean Architecture] applies to the push split: only these two platform hooks stay app-side, and everything downstream of them lives in the framework.
- **Walkthrough**: `CreateMauiApp` delegates to `MauiProgram.CreateMauiApp()`. The two APNs hooks publish into the framework's `ApnsTokenBridge`: success hands over the device token as a lowercase hex string via `Convert.ToHexStringLower`, failure publishes `null` so the framework's `ApnsPushDeviceTokenProvider`, which awaits that rendezvous for at most 10 seconds, stops waiting at once when there is no entitlement or no network. The `[Register("AppDelegate")]` attribute is what makes the type visible to the Objective-C runtime.
- **Why it's built this way**: the delegate publishes a token into a bridge and the framework owns everything after that, so the app-side surface is two one-line methods. Keeping the deep-link and quick-action hooks off this class is not a style choice: the scene manifest the iOS 27 SDK requires makes UIKit route those events to the scene delegate, so an app-delegate override would compile and never run.
- **Where it's used**: [Program](#program) passes this type to `UIApplication.Main` (`MMCA.ADC.UI/Platforms/iOS/Program.cs`). MacCatalyst compiles a separate same-named delegate under `MMCA.ADC.UI/Platforms/MacCatalyst/AppDelegate.cs` that forwards `CreateMauiApp` and still overrides the app-delegate `PerformActionForShortcutItem`, but declares no scene delegate and handles neither Universal Links nor APNs, so the APNs path taught here and the Universal Link path on [SceneDelegate](#scenedelegate) are iOS-only.

### MainApplication

> MMCA.ADC.UI · `MMCA.ADC.UI` · `MMCA.ADC.UI/Platforms/Android/MainApplication.cs` · Level 12 · class

- **What it is**: the Android `MauiApplication` subclass, the process-level Android application object that boots MAUI by returning [MauiProgram](#mauiprogram)'s app.
- **Depends on**: [MauiProgram](#mauiprogram); MAUI's `MauiApplication` and the Android runtime interop types `IntPtr` and `JniHandleOwnership`.
- **Concept introduced**: reuses the **per-platform bootstrapper** pattern (see [App](#app)), where each platform provides a thin entry that calls the shared `MauiProgram`. No new concept.
- **Walkthrough**: the `[Application]` attribute marks it as the Android application class. The `(IntPtr handle, JniHandleOwnership ownership)` constructor is the JNI-marshalling constructor the Android runtime requires and simply forwards to the base. `CreateMauiApp` delegates to `MauiProgram.CreateMauiApp()`.
- **Why it's built this way**: Android instantiates the application object before any activity, so this is the earliest point where MAUI can be created; keeping it a one-line delegate concentrates composition in [MauiProgram](#mauiprogram).
- **Where it's used**: the Android runtime instantiates it at process start; it constructs the DI graph that later callers resolve services from via `IPlatformApplication.Current`: [NowNextWidgetProvider](#nownextwidgetprovider) reads its configuration there, and [MainActivity](#mainactivity) reaches the deep-link dispatcher there through the framework's `PlatformDeepLinks`.

### Program

> MMCA.ADC.UI · `MMCA.ADC.UI` · `MMCA.ADC.UI/Platforms/iOS/Program.cs` · Level 13 · class (static)

- **What it is**: the iOS native entry point. `Main` launches the UIKit application with [AppDelegate](#appdelegate) as the delegate type.
- **Depends on**: [AppDelegate](#appdelegate); `UIKit.UIApplication`.
- **Concept introduced, the iOS managed `Main`.** Unlike Android, where the OS instantiates [MainApplication](#mainapplication), iOS starts from a classic `Main`. `UIApplication.Main(args, null, typeof(AppDelegate))` hands control to UIKit and names the delegate that will call `CreateMauiApp`. [Rubric §22, Responsive/Cross-Browser] applies loosely: one codebase, one launcher per platform.
- **Walkthrough**: a single static `Main(string[] args)` and no other members.
- **Why it's built this way**: the MAUI iOS template requires an explicit `Main` that names the `AppDelegate`; there is nothing app-specific to customize here.
- **Where it's used**: the iOS process entry point; it never runs on the other platform heads. The MacCatalyst head has its own parallel `Program`/`AppDelegate` pair under `MMCA.ADC.UI/Platforms/MacCatalyst/`.

### App
> MMCA.ADC.UI · `MMCA.ADC.UI.WinUI` · `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Windows/App.xaml.cs` · Level 12 · class (partial)

- **What it is**: the Windows (WinUI 3) entry point of the MAUI head, and a *different* type from the cross-platform [App](#app) taught earlier in this chapter. Same simple name, different namespace (`MMCA.ADC.UI.WinUI`), different base class, and it compiles only into the Windows target framework. Its whole job is to hand control to [MauiProgram](#mauiprogram).
- **Depends on**: [MauiProgram](#mauiprogram); MAUI's `MauiWinUIApplication` base class and the `MauiApp` it returns. Its XAML half lives beside it in `Platforms/Windows/App.xaml`, whose root element is a `maui:MauiWinUIApplication` with `x:Class="MMCA.ADC.UI.WinUI.App"` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/Windows/App.xaml`), which is what makes the C# half `partial` and supplies `InitializeComponent()`.
- **Concept introduced**: no new pattern. This is the fourth instance of the **per-platform bootstrapper** shape already seen in [MainApplication](#mainapplication) (Android) and the two [AppDelegate](#appdelegate) classes (iOS and Mac Catalyst): every platform head implements whatever its OS demands as an application object, then delegates to the one shared `CreateMauiApp()`. What is worth pausing on here is the **name collision**: `MMCA.ADC.UI.App` is the MAUI `Application` that owns the window graph, while `MMCA.ADC.UI.WinUI.App` is the *Windows App SDK* application object that hosts the MAUI runtime on Windows. Both exist in the same assembly on the Windows build, disambiguated only by namespace. The file carries no `using` directives at all: `MauiProgram` resolves because `MMCA.ADC.UI.WinUI` is nested inside `MMCA.ADC.UI` for name lookup, and the MAUI types resolve through the SDK's implicit global usings (`ImplicitUsings` is `enable` at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MMCA.ADC.UI.csproj`). [Rubric §22, Responsive/Cross-Browser] assesses whether one codebase genuinely serves every form factor rather than forking per device; this file is the Windows leg of that claim, with the shared Blazor UI reached through exactly the same builder every other head calls. [Rubric §33, Developer Experience] applies too: the Windows target exists only when the build machine runs Windows, so a macOS contributor builds the MAUI project without it (see the TFM condition below).
- **Walkthrough**: four pieces of authored code, in order.
  - `namespace MMCA.ADC.UI.WinUI;`, file-scoped and distinct from the shared `MMCA.ADC.UI` namespace so the two `App` types can coexist.
  - `public partial class App : MauiWinUIApplication`. `MauiWinUIApplication` is MAUI's Windows application base, resolved from the `Microsoft.Maui` namespace that the paired XAML imports as `xmlns:maui="using:Microsoft.Maui"` (`App.xaml`). It owns the Windows-side application lifecycle and calls back into the `CreateMauiApp()` override below when it needs the MAUI app instance; the internals of that base class live in the MAUI SDK, not in this repository.
  - The constructor `public App() => InitializeComponent();` is an expression body calling the XAML-generated initializer. Its doc comment names it precisely: "the first line of authored code executed, and as such is the logical equivalent of `main()` or `WinMain()`". The actual process `Main` is generated by the WinUI XAML build tooling, not written here.
  - `protected override MauiApp CreateMauiApp() => MauiProgram.CreateMauiApp();` is the single override and the only application-specific behavior in the file. It returns the fully composed `MauiApp` built at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`, which is where `UseMauiApp<App>()` (`MauiProgram.cs`) names the *cross-platform* [App](#app) as the MAUI application root. So the Windows `App` boots the MAUI runtime, and the MAUI runtime then instantiates the other `App`, which creates the window hosting [MainPage](#mainpage) and the Blazor WebView.
- **Why it's built this way**: the Windows head needs its own WinUI application object, as each other platform needs its own; keeping it to a constructor plus a one-line override means the Windows head adds zero divergent composition. Every service registration, configuration read, and module wiring stays in [MauiProgram](#mauiprogram), which is what keeps the [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) capability layer (native overrides on device, fallbacks elsewhere) a single composition point rather than four. The surrounding project settings make the Windows leg conditional: `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MMCA.ADC.UI.csproj` appends `$(MmcaNet)-windows10.0.19041.0` to `TargetFrameworks` only under `$([MSBuild]::IsOSPlatform('windows'))` (`net11.0-windows10.0.19041.0` on the default framework line, `net10.0-windows10.0.19041.0` with `-p:MmcaNet=net10.0`), so on any other OS this file is not compiled at all; it also sets `WindowsPackageType` to `None` (unpackaged) and pins the supported and minimum Windows platform to `10.0.17763.0`. The two side-car manifests complete the Windows identity: `Platforms/Windows/app.manifest` declares PerMonitorV2 DPI awareness and long-path awareness, and `Platforms/Windows/Package.appxmanifest` carries the still-templated packaged identity (`maui-package-name-placeholder`, publisher `CN=User Name`) with the `runFullTrust` restricted capability.
- **Where it's used**: never from managed application code. The WinUI runtime instantiates it as the process application object on the Windows head; it is the Windows counterpart of [MainApplication](#mainapplication) on Android and [AppDelegate](#appdelegate) on iOS. Nothing in the repository references `MMCA.ADC.UI.WinUI` outside three of the Windows platform files themselves (`App.xaml`, `App.xaml.cs` and `app.manifest`).
- **Caveats / not-in-source**: `InitializeComponent()` and the WinUI-generated `Main` are emitted by the XAML compiler from `App.xaml` at build time and are not present in the repository, so the exact startup sequence between process start and the `App` constructor is not determinable from source. The `Package.appxmanifest` values are template placeholders; because `WindowsPackageType` is `None` (`MMCA.ADC.UI.csproj`) that manifest is not the identity of the unpackaged build. The Windows head is not a shipping target: a comment in the same project file calls it "a development target that is not trimmed or published".


---
[⬅ ADC Identity Module (Users, Profiles, GDPR Export/Erasure)](group-24-identity-module.md)  •  [Index](00-index.md)  •  [Device Capability Abstraction Layer (Native Contracts, MAUI, Browser & Fallback Adapters) ➡](group-26-device-capability-layer.md)
