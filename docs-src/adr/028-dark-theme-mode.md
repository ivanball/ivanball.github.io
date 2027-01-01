# ADR-028: Day/Dark Theme Mode

## Status
Accepted (2026-06-27; revised 2026-07-15; revised 2026-08-31; revised 2026-10-01).
Revised 2026-10-06: the first-paint flash is scoped to web heads and the MAUI first-frame mode source is recorded.
Revised 2026-10-19: the MAUI host pre-paint script ships from MMCA.Common.UI (`theme-prepaint.js`, v1.246.0) and both MAUI heads load it.
Revised 2026-10-21: the Android status-bar fallback is recorded as part of the shared `theme-prepaint.js` (Store's host page has no inline script), the per-consumer `MauiHostShellTests` theme host-page fitness tests are credited at their actual scope (only Store's checks the pre-paint script), and the `BrandColorTokenTests` coverage claim is stated as what it checks.
Revised 2026-10-26: startup initialization is recorded as `InitializeAtStartupAsync` behind a best-effort interop guard, with a known MAUI native value authoritative over the WebView cookie for the Blazor startup mode (not the host pre-paint), and the dark palette background check is credited as a literal rather than a `BrandColors` pin.
Revised 2026-10-28: the opt-in `ColorModeStamp` document attribute (`Layout:StampColorModeOnDocument`) is recorded as a post-render step of the theme lifecycle, and the `MmcaThemeProviders` startup and interactivity-marker anchors are refreshed.
Revised 2026-10-31: all three Store heads, the MAUI head included, opt in to `Layout:StampColorModeOnDocument`, the MAUI head's `store.css` link is recorded beside the pre-paint route, and the Store and `theme.js` anchors are refreshed.
Revised 2026-11-23: the MAUI host pre-paint now takes the native `MmcaTheme` user-agent token first on a session's first page (Android, iOS, MacCatalyst) and reads localStorage before the cookie, can stamp `data-mmca-color-mode` before first paint (Store's MAUI head opts in), and also sets the navigation-bar fallback; ADC's `MauiHostShellTests` now requires the pre-paint script and ADC's host `app.css` fallback is gone, the Store WASM client's opt-in arrives through `/client-config`, `ColorModeStamp` catches its failures inline, and anchors are refreshed.
Revised 2026-12-06: both best-effort theme interop guards now swallow `OperationCanceledException` through the shared `JsInteropFailure.IsUnavailable`, so an interop timeout no longer escapes the startup lifecycle, and anchors are refreshed.
Revised 2026-12-08: anchors refreshed after `MainPageBase.cs`, Common's `app.css` pre-paint block and the MAUI `DependencyInjection.cs` registration moved.
Revised 2026-12-18: the Decision 5 login reconciliation is narrowed to sign-ins finished on the Login page (password, second factor or passkey), with external OAuth and emailed-link sign-in recorded as a current limitation, the OS-scheme default is tied to an empty cookie/localStorage rather than the profile, a failed theme write at sign-in is recorded as not best-effort, and the `theme.js` color-mode anchors are refreshed.
Revised 2026-12-22 (MMCA.Common v1.350.0): every completed sign-in applies the stored theme, and applying it is best effort; see Revision (2026-12-22).
Revised 2027-01-01: localStorage is recorded as read before the cookie on every head, the native MAUI write path (`NativeThemeSync`) and the small-screen `NavMenu` toggle are described, Helpdesk is recorded as browser-only with no profile copy, and the cross-device claim covers every completed sign-in.

## Context
`MMCATheme` (`MMCA.Common.UI/Theme/MMCATheme.cs`) has always defined a complete, brand-tuned `PaletteDark`
alongside `PaletteLight`, but `MudThemeProvider` was hard-wired to light: no `@ref`, no `IsDarkMode`
binding, no toggle, no persistence. Dark mode was designed and then never connected. This ADR connects it.

The mechanics are the same ones ADR-027 solves for locale: a Blazor `InteractiveAuto` app must agree on the
theme across SSR prerender, the InteractiveServer circuit, and the InteractiveWebAssembly client to avoid a
flash of the wrong theme (FOUC) on load. So the theme toggle reuses the i18n persistence machinery (cookie +
profile) and adds a localStorage copy of its own (Decision 2); the matching no-flash SSR bootstrap is the
intended end state but is not yet wired for theme on web heads (see Decision 3).

## Decision

1. **Bind the existing theme.** The shared `MainLayout` renders a single `<MmcaThemeProviders />`
   component (`MMCA.Common.UI/Layout/MainLayout.razor`), which owns the four Mud providers plus the
   Day/Dark lifecycle in one place. Inside that component `MudThemeProvider` is bound with
   `Theme="@Theme"` and `@bind-IsDarkMode`
   (`MMCA.Common.UI/Theme/MmcaThemeProviders.razor`), a two-way binding to that component's own
   `_isDarkMode` field (`MmcaThemeProviders.razor`); no `@ref` is used. `Theme` is a `MudTheme`
   parameter whose default is the already-complete `MMCATheme.Instance`
   (`MmcaThemeProviders.razor`), so a consuming app that needs its own brand passes a derived
   `MudTheme` instead of duplicating the provider block. The layout no longer holds the provider
   markup or the `_isDarkMode` field itself. No new palette work.

2. **A `ThemeService` (`MMCA.Common.UI`) owns the preference**, registered in `AddUIShared`. It holds the
   current mode, reads/writes a **non-HttpOnly cookie + localStorage**, and raises a change event that
   `MmcaThemeProviders` (`MmcaThemeProviders.razor`) and every `ThemeToggle` (`ThemeToggle.razor`)
   subscribe to, so the shared providers component and the toggles stay in sync; the layout
   itself subscribes to nothing. On MAUI heads `NativeThemeSync` subscribes too (Decision 3), and so
   does Store's `CartDrawerStatusBar`
   (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/Components/CartDrawerStatusBar.razor`). `set()` in
   `theme.js` writes both stores; `get()` reads localStorage first and the cookie only as the
   fallback, because an Android WebView flushes its cookie store lazily. First-visit default is
   the OS `prefers-color-scheme`, read
   via a small JS interop call (`theme.js` `systemPrefersDark()` ->
   `window.matchMedia('(prefers-color-scheme: dark)')`), used only when no cookie/localStorage
   value exists (`ThemeService.cs`); the profile is not consulted at that point.

3. **Theme is restored after first render (from the cookie/localStorage, or on MAUI from a known
   native value): the no-flash SSR bootstrap is outstanding.** `MmcaThemeProviders.OnAfterRenderAsync(firstRender)` calls
   `ThemeService.InitializeAtStartupAsync` (`MmcaThemeProviders.razor`), which on a web head (no
   native value) runs `ThemeService.InitializeAsync` to read the persisted value via JS interop
   (`ThemeService.cs`); it deliberately does **not** run during SSR prerender, so the bound
   `IsDarkMode` is corrected just after hydration. The call is wrapped in `ThemeInterop.TryAsync`
   (`ThemeInterop.cs`), whose filter defers to the shared
   `JsInteropFailure.IsUnavailable` (`MMCA.Common.UI/Common/JsInteropFailure.cs`): it swallows
   `InvalidOperationException`, `JSDisconnectedException`, `JSException` and
   `OperationCanceledException`, the last covering the `TaskCanceledException` an interop call throws
   when it outlives the JS interop timeout. A failure of any of those four types keeps the initial
   mode rather than killing the circuit; any other exception type escapes `OnAfterRenderAsync`. The
   cookie persistence of ADR-027 is reused, with two differences: localStorage outranks the cookie on
   every head (Decision 2), and no server-side code reads the theme cookie (on MAUI a known native value
   outranks both at startup, below). The *server-side* prerender read that makes locale flash-free (a `data-theme`
   attribute / inline `<head>` script emitted from the cookie before Blazor hydrates) is **not yet wired for
   theme**. On web heads a brief wrong-theme flash on first paint is therefore currently possible;
   emitting the theme server-side at prerender to close it is tracked as follow-up. MAUI heads do not
   wait for JS: `MMCA.Common.UI.Maui` registers `IInitialThemeModeSource` as
   `MauiInitialThemeModeSource` (`MMCA.Common.UI.Maui/DependencyInjection.cs`), and
   `MmcaThemeProviders.OnInitialized` seeds `_isDarkMode` from it before subscribing
   (`MmcaThemeProviders.razor`), so the first frame paints in the stored mode. `ThemeService` seeds its
   own `IsDarkMode` from the same source, so the toggle's icon and label start in that mode too. The
   native value is written by `NativeThemeSync`
   (`MMCA.Common.UI.Maui/Components/NativeThemeSync.razor`), a component that renders nothing and that
   both MAUI heads list in `LayoutComponentTypes`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/DeviceUIModule.cs`,
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiUIModule.cs`): on every resolved or toggled mode it
   saves the value to device preferences through `MauiThemeStore`
   (`MMCA.Common.UI.Maui/Theme/MauiThemeStore.cs`), which `MauiInitialThemeModeSource` reads, and sets
   `Application.UserAppTheme`, so the native page background follows the toggle. The `MainPageBase`
   constructor applies the stored value through `MauiThemeStore.ApplyStoredTheme` on the next cold
   launch, before the WebView paints. A known native
   value is authoritative at startup: `InitializeAtStartupAsync` (`ThemeService.cs`) routes it
   to `InitializeFromNativeAsync`, which adopts it without a JS read (`ThemeService.cs`) and
   then reseeds the WebView cookie/localStorage with it (`ThemeService.cs`), so on MAUI a known
   native value, not the cookie, decides the Blazor startup mode. When the source returns no value
   (null means unknown, `MmcaThemeProviders.razor`) MAUI takes the same cookie/JS path as a web
   head (`ThemeService.cs`). Web heads register no source and keep the post-render JS path.
   Before Blazor renders at all, the host page itself is seeded by a framework-shipped pre-paint
   script: `MMCA.Common.UI/wwwroot/theme-prepaint.js`, a classic synchronous script whose theme
   block (`theme-prepaint.js`) stamps `<html data-mmca-theme="dark|light">`. It takes
   the native `MmcaTheme/<dark|light>` user-agent token first, but only on the first page
   of a WebView session, marked through `sessionStorage`; then localStorage, then the `mmca_theme` cookie, then the OS scheme. The token is
   built by `MainPageBase.ThemeToken` (`MMCA.Common.UI.Maui/MainPageBase.cs`) and appended
   on Android and on iOS and MacCatalyst, and only when a native
   value is stored, so
   on those platforms a cold launch's host surface follows the native store even when the WebView's
   lazily flushed storage disagrees; elsewhere, and on a later reload in the same session, it
   follows localStorage, then the cookie. The matching rules in
   Common's `app.css` (`MMCA.Common.UI/wwwroot/app.css`) paint the host surface in that mode
   until `MmcaThemeProviders` marks the page interactive (`data-mmca-interactive`, `MmcaThemeProviders.razor`); every selector requires `data-mmca-theme`, so web heads, which
   do not load the script, are untouched. Both MAUI heads load it as the first script in `<head>`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/wwwroot/index.html`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/wwwroot/index.html`), and neither head carries an
   inline script. The same file also carries a second, non-theme block (`theme-prepaint.js`):
   the system-bar fallbacks that turn the `MmcaStatusBar/<px>` user-agent token into
   `--mmca-status-bar-fallback` and the `MmcaNavigationBar/<px>` token into
   `--mmca-navigation-bar-fallback`, both appended on Android
   (`MainPageBase.cs`). Each head carries a repo-local fitness
   test, `MauiHostShellTests.HostPage_DoesNotPaintALightBackgroundBeforeTheThemeApplies`, that fails
   when the host page would paint the default light surface before the theme applies. Store's
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Ui/MauiHostShellTests.cs`)
   accepts any one of three routes: a transparent `html`/`body`, a
   `prefers-color-scheme: dark` aware one that also paints a page background, or the
   pre-paint seed, which holds when the script runs ahead of every stylesheet, Common's `app.css` is
   linked, and no host-local `html`/`body` rule paints a background outside a `data-mmca-theme`
   selector. Store's host `app.css` has
   no `html`/`body` rule, so the seed is the route in use there. The MAUI head also links Store's
   `store.css` after `app.css` (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/wwwroot/index.html`),
   whose `body` rule paints `var(--casa-page)`
   (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/wwwroot/store.css`); Common's
   `html[data-mmca-theme=...] body` selectors (`MMCA.Common.UI/wwwroot/app.css`)
   are more specific than that bare `body` selector, so the pre-paint seed still wins. The test reads
   only the inline styles and the head's own `app.css` (`MauiHostShellTests.cs`), so it
   does not see `store.css`. ADC's
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/MauiHostShellTests.cs`)
   requires the pre-paint route itself: `theme-prepaint.js` loaded as a classic script in
   `<head>` ahead of the first stylesheet, and Common's `app.css` linked; it then checks only inline `<style>` blocks for a light `html`/`body` background. Because the script-tag assertion is unconditional, removing `theme-prepaint.js` from
   ADC's `index.html` fails the test. The head's own linked stylesheets
   (`_content/MMCA.ADC.Conference.UI/adc-ui.css` and `MMCA.ADC.UI.styles.css`, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/wwwroot/index.html`) are not read by the test. After marking
   the page interactive, `OnAfterRenderAsync` also calls the opt-in `ColorModeStamp.ApplyAsync`
   (`MmcaThemeProviders.razor`, and again after every theme change, inside
   `RerenderSafeAsync`): with `Layout:StampColorModeOnDocument` set (a `bool` that
   defaults to false, `LayoutSettings.cs`) it stamps
   `<html data-mmca-color-mode="light|dark">` for an app's own stylesheet (`ColorModeStamp.cs`, opt-in check), best-effort: it catches inline rather than through `ThemeInterop.TryAsync`
   (`ColorModeStamp.cs`), with the same `JsInteropFailure.IsUnavailable` filter, so the
   same four failure types, interop timeouts included, are swallowed. It is deliberately a
   separate attribute (`theme.js`) from the pre-paint `data-mmca-theme` (stamped at
   `theme-prepaint.js`) and runs only after an interactive render, so it does not close the
   web-head first-paint flash. A MAUI head can stamp it before the first paint as well: when the
   script tag carries `data-stamp-color-mode` (`theme-prepaint.js`), the pre-paint also
   stamps `data-mmca-color-mode` with the same mode (documented at `LayoutSettings.cs`).
   All three Store heads opt in. The server web head sets it in its `Layout` section
   (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/appsettings.json`), and the WASM
   client, which carries no `Layout` section of its own
   (`MMCA.Store.UI.Web.Client/wwwroot/appsettings.json`), receives it through `/client-config`,
   which forwards `LayoutSettings` (`MMCA.Common.UI.Web/ClientConfig/ClientConfigUiSections.cs`; `MMCA.Store.UI.Web/appsettings.json`). The MAUI head sets it too
   (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/appsettings.json`) and loads the pre-paint script
   with `data-stamp-color-mode` (`MMCA.Store.UI/wwwroot/index.html`). `store.css`, which the MAUI
   head links too (`MMCA.Store.UI/wwwroot/index.html`), keys its dark roles on the attribute
   (`MMCA.Store.UI.Web/wwwroot/store.css`), so on the Store web heads those roles share the
   post-interactive timing, while on the Store MAUI head they apply in the first frame. Store's
   `MauiHostShellTests.HostPage_PrepaintScriptOptsIntoTheColorModeStamp` (`MauiHostShellTests.cs`)
   pins that opt-in. ADC and Helpdesk do not opt in.

4. **The toggle ships in the shared `MainLayout`**, next to the i18n culture switcher, in the app-bar
   `appbar-icon-actions` slot (`MMCA.Common.UI/Layout/MainLayout.razor`). Below 1024px the app bar is
   hidden and the shared `NavMenu` shows a second `CultureSwitcher` and `ThemeToggle` pair in its
   `toprow-actions` row (`MMCA.Common.UI/Layout/NavMenu.razor`), which is hidden from 1024px up. Every
   consumer that uses the shared layout therefore gets both controls at every width without per-host
   wiring.

5. **The choice is persisted to the Identity profile (`User.PreferredTheme`)**, in the *same* migration and
   with the *same* login-reconciliation rule as `User.PreferredCulture` (ADR-027): DB is the cross-device
   source of truth, and the browser's localStorage and cookie pair is the runtime channel (on MAUI a
   known native value reseeds it when Blazor initializes, Decision 3); every completed sign-in
   (password, passkey, external provider or emailed link) writes the profile's theme to that pair
   through `PostSignInNavigator`
   (`MMCA.Common.UI/Pages/Auth/Completion/PostSignInNavigator.cs`, ADR-027), an authenticated toggle
   writes both the pair and the profile, anonymous users get cookie/localStorage only. ADC and Store
   store the preference this way; Helpdesk does not (Decision 6). Applying it is best effort: a profile read
   that fails counts as no preference, and a theme the browser cannot store is skipped, so neither holds
   back or misreports a sign-in that already succeeded.

6. **Helpdesk is brought into line.** Its host's custom `MainLayout` used a bare `<MudThemeProvider />`
   (not even `MMCATheme`); it now renders the framework's `<MmcaThemeProviders />`
   (`MMCA.Helpdesk.UI.Web/Components/Layout/MainLayout.razor`) plus `<CultureSwitcher />` and
   `<ThemeToggle />` in its own `MudAppBar` (`MainLayout.razor`), so the theme, the bound
   `IsDarkMode` and the whole lifecycle come from the shared component rather than being restated in
   the host. As an `InteractiveServer`-only host it has no WASM boundary, and it restores the theme
   through the same `theme.js` read as the other web heads. Its preference is browser-only: its API has
   no `auth/preferences` endpoint, so `AddSignIn`
   (`MMCA.Helpdesk.UI.Web/Hosting/SignInHosting.cs`) removes `IUserPreferenceWriter` and registers
   `BrowserOnlyPreferenceReader`, which returns no stored preference. A toggle there writes nothing to
   a profile, and a sign-in leaves the theme as it is.

## Rationale
- **Reusing the i18n cookie/profile machinery** means both user preferences share a browser cookie and a
  profile column with one sign-in reconciliation rule. Only the browser side differs: theme also keeps a
  localStorage copy that is read first, and its cookie has no server-side reader. Theme and locale are the same shape of problem, so the no-flash SSR
  bootstrap built for locale is the template theme will follow when it is wired.
- **The palette already existed**, so the cost is wiring + persistence, not design. `BrandColorTokenTests`
  guards the C# to CSS sync of the five `Primary*`/`Secondary*` brand tokens
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Theme/BrandColorTokenTests.cs`), fails on
  a raw `Primary*`/`Secondary*` hex in any MMCA.Common.UI stylesheet outside an `app.css` token
  definition, and pins the theme palettes to `BrandColors` on the C# side: the light
  primary and the secondary family, including `PaletteDark.Secondary`, and the dark
  palette's primary. The dark palette's background is asserted against the literal
  `#1A2027`, not against `BrandColors.DarkBackground`. The surface colors are restated by hand in
  three places no test compares to `BrandColors.LightBackground`/`DarkBackground` (`BrandColors.cs`): the pre-paint tokens `--mmca-prepaint-background-light/dark`
  (`MMCA.Common.UI/wwwroot/app.css`, whose comment says they mirror the values a
  head's `MainPage.xaml` uses natively) and the native page background of each MAUI head
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MainPage.xaml`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MainPage.xaml`, both
  `AppThemeBinding Light=#FAFBFC, Dark=#1A2027`), so those copies can drift unnoticed.
- **Defaulting to the OS preference** respects the user's system setting on first visit while letting an
  explicit choice win on that device. In ADC and Store a choice made while signed in also follows the
  user to another device when they complete a sign-in there, by any method (Decision 5).

## Trade-offs
- **The same FOUC hazard as locale is not yet closed for theme on web heads.** The SSR
  `data-theme`/inline-script read is unimplemented (Decision 3), so the first paint can briefly flash the
  wrong theme before the post-render JS interop corrects it; there is no free no-flash for InteractiveAuto.
  MAUI heads avoid it through `IInitialThemeModeSource` (Decision 3).
- **Helpdesk's custom layout** is still wired separately because it does not inherit Common's
  `MainLayout`, but the obligation is now two component tags (`<MmcaThemeProviders />` plus
  `<ThemeToggle />`) rather than a provider block and its lifecycle: the layout's own comment
  (`MMCA.Helpdesk.UI.Web/Components/Layout/MainLayout.razor`) records that the four Mud providers
  and the Day/Dark lifecycle belong to `MmcaThemeProviders` and that the layout carries only Helpdesk
  chrome. Future hosts that fork the layout inherit that same two-tag obligation.
- **Per-user persistence adds a column** to the Identity `User` (folded into the ADR-027 migration, so no
  extra migration), and a `GET`/`PUT` `auth/preferences` endpoint pair
  (`MMCA.Common.API/Controllers/UserAccountAuthControllerBase.cs`) that sign-in reads and the toggle
  writes to. No profile page carries a theme control.

## Revision (2026-10-01)
No decision or rationale changed. The code references in this ADR were re-checked against the source.
Helpdesk's `MainLayout` gained a skip-nav link and app-bar accessibility comments.

## Revision (2026-10-06)
- Decision 3 and Trade-offs scope the first-paint wrong-theme flash to web heads and record the MAUI
  path: `IInitialThemeModeSource` registered by `MMCA.Common.UI.Maui/DependencyInjection.cs` and read
  in `MmcaThemeProviders.razor`, plus Store's MAUI host pre-paint script
  (`MMCA.Store.UI/wwwroot/index.html`).
- Related no longer credits ADR-015 with a theme host-wiring assertion: no fitness test asserts theme
  wiring today.
- Two non-ASCII arrows in Decision 2 and Rationale replaced with plain text.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-19)
- Decision 3 now describes the MAUI host pre-paint as framework machinery. Store's host-local inline
  theme script and its `app.css` rules moved into MMCA.Common.UI v1.246.0 as `theme-prepaint.js` plus
  the `data-mmca-theme` rules in the shared `app.css`, and ADC's MAUI head, which had no
  pre-paint seed, adopts the same script (`MMCA.ADC.UI/wwwroot/index.html`), so a dark-mode cold
  launch no longer flashes white on either head. Store keeps only its status-bar fallback inline.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The binding, the `ThemeService` preference model, the MAUI
first-frame source and the web-head flash scope are unchanged; what moved is the Store host page,
which no longer carries any inline script, and the fitness-test coverage of the theme host wiring.
1. Decision 3: Store's Android status-bar fallback is no longer an inline script in its host page;
   it ships in Common's `theme-prepaint.js` beside the theme block, and Store's `index.html`
   loads only external scripts. The 2026-10-19 note that Store keeps its
   status-bar fallback inline no longer holds.
2. Decision 3 and Related: each consumer guards its theme host page with a repo-local
   `MauiHostShellTests` fitness test, superseding the 2026-10-06 statement that no fitness test
   asserts theme wiring. Only Store's (`MMCA.Store.Architecture.Tests/Ui/MauiHostShellTests.cs`)
   recognizes the pre-paint script, as one of three accepted routes; ADC's
   (`MMCA.ADC.Architecture.Tests/Ui/MauiHostShellTests.cs`) passes on its host `app.css`
   `prefers-color-scheme` fallback (`MMCA.ADC.UI/wwwroot/app.css`) and does not check the
   script. The shared `MMCA.Common.Testing.Architecture` package still has no theme base.
3. Rationale: `BrandColorTokenTests` is now described at its actual scope: the five
   `Primary*`/`Secondary*` C# to CSS tokens (`BrandColorTokenTests.cs`), the raw brand-hex
   scan over the MMCA.Common.UI stylesheets, and the C#-side palette checks. The surface colors restated by hand in the pre-paint tokens (`app.css`) and
   in ADC's host `app.css` are not compared to `BrandColors.cs` by
   any test.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The binding, the web-head flash scope and the MAUI host
pre-paint script are unchanged; what the ADR had not recorded is the startup initialization path,
which routes through a native-aware entry point and a best-effort guard, and on MAUI lets a known
native value take precedence over the cookie in the `ThemeService` preference model.
1. Decision 3: `OnAfterRenderAsync(firstRender)` calls `ThemeService.InitializeAtStartupAsync`
   (`MmcaThemeProviders.razor`), not `InitializeAsync` directly. With no native value (every web
   head) it runs `InitializeAsync` (`ThemeService.cs`), so the web-head JS read is unchanged.
2. Decision 3 and Decision 5: when an `IInitialThemeModeSource` returns a value (MAUI),
   `InitializeFromNativeAsync` adopts it without a JS read and reseeds the WebView cookie/localStorage
   with it (`ThemeService.cs`), so a known native value, not the cookie, decides the Blazor
   startup mode on MAUI. A null native value (unknown, `MmcaThemeProviders.razor`) falls back
   to the cookie/JS path, and the host pre-paint (`theme-prepaint.js`) still reads only the
   cookie, localStorage and OS scheme. Decision 3's heading and its ADR-027 reuse sentence are
   qualified to match.
3. Decision 3: the startup call is wrapped in `ThemeInterop.TryAsync`, which swallows `JSException`,
   `JSDisconnectedException` and `InvalidOperationException` (`ThemeInterop.cs`), so a failure of
   those types keeps the initial mode; any other exception type (an interop timeout's
   `TaskCanceledException`) is not caught.
4. Rationale: `BrandColorTokenTests` pins the dark palette's primary to `BrandColors.PrimaryLight`
   (`BrandColorTokenTests.cs`) but its background to the literal `#1A2027`, not to
   `BrandColors.DarkBackground`; the earlier wording credited both to `BrandColors`.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The binding, the startup initialization path, the best-effort
interop guard, the web-head flash scope and the MAUI pre-paint are unchanged; what the ADR had not
recorded is one opt-in post-render step of the `MmcaThemeProviders` lifecycle.
1. Decision 3: after `MarkInteractiveAsync`, `OnAfterRenderAsync` calls `ColorModeStamp.ApplyAsync`
   (`MmcaThemeProviders.razor`), and `RerenderSafeAsync` calls it again after every theme change. It does nothing unless the render is interactive and
   `LayoutSettings.StampColorModeOnDocument` is true (`ColorModeStamp.cs`; default false, `LayoutSettings.cs`); when it is, it stamps `<html data-mmca-color-mode="light|dark">` through
   `ThemeInterop.TryAsync` (`ColorModeStamp.cs`). The attribute is deliberately distinct
   (`theme.js`) from the pre-paint `data-mmca-theme` (`theme-prepaint.js`), and
   because it runs only after an interactive render it does not close the web-head first-paint
   flash. Both Store web heads opt in (`MMCA.Store.UI.Web/appsettings.json`, `MMCA.Store.UI.Web.Client/wwwroot/appsettings.json`) and key their dark roles on it
   (`store.css`), so those roles share that timing; ADC and Helpdesk do not opt in.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-31)
Re-verified against current source. The `ColorModeStamp` step, its opt-in default and the MAUI
pre-paint route are unchanged; what moved is which Store heads opt in and what the MAUI host page
links.
1. Decision 3: all three Store heads opt in, not only the two web heads: the MAUI head sets
   `StampColorModeOnDocument` too (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/appsettings.json`)
   and links `store.css` (`MMCA.Store.UI/wwwroot/index.html`), so its dark roles follow the
   attribute as the web heads' do. The 2026-10-28 statement that both Store web heads opt in no
   longer describes the full set.
2. Decision 3: the MAUI head's `store.css` carries a `body` background rule (`store.css`),
   which Common's more specific `html[data-mmca-theme=...] body` selectors (`app.css`) outrank, so the pre-paint seed is still the route in use; Store's
   `MauiHostShellTests` reads only the host `app.css` and inline styles.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The binding, the `ThemeService` preference model, the startup
initialization path, the web-head flash scope and the `ColorModeStamp` opt-in default are
unchanged; what moved is the MAUI host pre-paint script, the ADC host-page fitness test and the
Store opt-in mechanics.
1. Decision 3: `theme-prepaint.js` no longer reads only WebView storage. Its theme block
   (`theme-prepaint.js`) takes the native `MmcaTheme/<dark|light>` user-agent token first on the first page of a WebView session (`sessionStorage`), then
   localStorage, then the cookie, then the OS scheme, and stamps
   `data-mmca-theme`. `MainPageBase` appends the token on Android, iOS and MacCatalyst
   (`MMCA.Common.UI.Maui/MainPageBase.cs`). The statement that the
   host pre-paint reads no native value, and the cookie-before-localStorage order, no longer hold.
2. Decision 3: a `data-stamp-color-mode` attribute on the script tag (`theme-prepaint.js`) makes the pre-paint also stamp `data-mmca-color-mode` (`LayoutSettings.cs`). Store's MAUI head sets it (`MMCA.Store.UI/wwwroot/index.html`),
   so `store.css`'s dark roles apply there in the first frame, and Store pins it with
   `HostPage_PrepaintScriptOptsIntoTheColorModeStamp` (`MauiHostShellTests.cs`). The
   post-interactive timing still holds on the web heads.
3. Decision 3: the non-theme block (`theme-prepaint.js`) also sets
   `--mmca-navigation-bar-fallback` from `MmcaNavigationBar/<px>` (`MainPageBase.cs`).
4. Decision 3, Rationale and Related: ADC's `MauiHostShellTests` now requires
   `theme-prepaint.js` as a classic script in `<head>` ahead of the first stylesheet and
   Common's `app.css` linked, then checks only inline styles; ADC's host
   `wwwroot` no longer carries an `app.css`, so its `prefers-color-scheme` fallback and its
   `#FAFBFC`/`#1A2027` copies are gone. Both consumer tests now recognize the pre-paint script; the
   2026-10-21 Status sentence that only Store's does, and the Rationale's two hand-restated places
   (now three: `app.css` and each MAUI head's `MainPage.xaml`, which the earlier count
   left out), are superseded.
5. Decision 3: the Store WASM client's `wwwroot/appsettings.json` has no `Layout` section; it still opts in, through `/client-config` forwarding of `LayoutSettings`
   (`MMCA.Common.UI.Web/ClientConfig/ClientConfigUiSections.cs`), from the server head's
   setting (`MMCA.Store.UI.Web/appsettings.json`).
6. Decision 3: `ColorModeStamp` does not call `ThemeInterop.TryAsync`; it catches `JSException`,
   `JSDisconnectedException` and `InvalidOperationException` inline (`ColorModeStamp.cs`).
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The binding, the `ThemeService` preference model, the startup
initialization path, the MAUI first-frame source, the host pre-paint, the web-head flash scope and the
`ColorModeStamp` opt-in are unchanged; what moved is the set of failures the best-effort interop guards
swallow.
1. Decision 3: `ThemeInterop.TryAsync` (`ThemeInterop.cs`) and the inline catch in
   `ColorModeStamp.ApplyAsync` (`ColorModeStamp.cs`) both filter on the shared
   `JsInteropFailure.IsUnavailable` (`MMCA.Common.UI/Common/JsInteropFailure.cs`), which
   adds `OperationCanceledException` to `InvalidOperationException`, `JSDisconnectedException` and
   `JSException`. An interop call timeout's `TaskCanceledException` is therefore swallowed and no
   longer escapes `OnAfterRenderAsync`. The three-type statements in the 2026-10-26 (item 3) and
   2026-11-23 (item 6) revisions are superseded.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The binding, the `ThemeService` preference model, the startup
initialization path, the MAUI first-frame source, the host pre-paint order, the web-head flash scope and the
`ColorModeStamp` opt-in are unchanged.
1. The code references in this ADR were re-checked against the source. In `MainPageBase.cs`, the theme token from its
   builder `ThemeToken` (empty when no native value is stored) is appended on Android inside
   `OnHostWebViewInitialized` (the three tokens concatenated and added to the user agent) and on iOS and
   MacCatalyst in `OnHostWebViewInitializing`, with the status-bar and navigation-bar tokens. Store
   `store.css` and Store MAUI `index.html` are unchanged.

## Revision (2026-12-18)
Re-verified against current source. The binding, the `ThemeService` preference model, the startup
initialization path, the MAUI first-frame source, the host pre-paint, the web-head flash scope and the
`ColorModeStamp` opt-in are unchanged; what moved is the stated reach of the login reconciliation.
1. Decision 5: the cookie is set from the profile only by a sign-in finished on the Login page,
   not by every login. `Login.razor` is the only place that injects `IUserPreferenceReader`; the
   password and second-factor path (`Login.razor`) and the passkey path
   (`Login.razor.cs`) both reach it through `ApplyStoredPreferencesAndNavigateAsync`
   (`Login.razor`). External OAuth completion (`OAuthComplete.razor`) and sign-in-link
   redemption (`SignInLinks/SignInLink.razor.cs`) navigate away without reading the profile,
   which Decision 5 now records as a current limitation.
2. Decision 2 and Rationale: with no known native value, an empty cookie/localStorage means the OS scheme
   (`ThemeService.cs`), whatever the profile holds, so the "no cookie/profile value" wording is
   corrected and the cross-device claim is scoped to a Login-page sign-in.
3. Decision 5: best-effort covers only the profile read
   (`Services/Preferences/ApiUserPreferenceReader.cs`). A failed `SetDarkModeAsync`
   (`ThemeService.cs`) reaches the password path's catch (`Login.razor`), which shows
   the generic login error.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-22)
MMCA.Common v1.350.0 removes both gaps Decision 5 recorded: external and emailed-link sign-ins now
apply the stored theme, and a theme write that fails no longer shows the generic login error to a user
who is signed in. All sign-in pages leave through `PostSignInNavigator` (ADR-027).

## Revision (2027-01-01)
Re-verified against current source. The binding, the startup initialization path, the host pre-paint, the
web-head flash scope, the `ColorModeStamp` opt-in and the sign-in reconciliation in ADC and Store are
unchanged; what moved is how the ADR states the storage order, the MAUI native write path, the toggle
placement and the reach of the profile copy.
1. Decisions 2, 3, 5 and Related: `get()` in `MMCA.Common.UI/wwwroot/theme.js` returns a valid
   localStorage value first and reads the cookie only as the fallback, on web and MAUI heads alike, while
   `set()` writes both. No server-side code reads the cookie, so the ADR no longer calls it the single
   source of truth for theme. Context and Rationale limit what theme shares with locale to the cookie and
   the profile: the culture module (`MMCA.Common.UI/wwwroot/culture.js`) keeps no localStorage copy.
2. Decisions 2 and 3: `NativeThemeSync` (`MMCA.Common.UI.Maui/Components/NativeThemeSync.razor`) is
   recorded as the `ThemeService.OnChange` subscriber that saves the native value and sets
   `Application.UserAppTheme`; Store's `CartDrawerStatusBar` also subscribes, and `ThemeService` seeds
   its own `IsDarkMode` from `IInitialThemeModeSource`.
3. Decision 4: below 1024px the app bar is hidden, and the toggle shown is the one in the shared
   `NavMenu` (`MMCA.Common.UI/Layout/NavMenu.razor`).
4. Decisions 5 and 6: Helpdesk keeps the theme in the browser only
   (`MMCA.Helpdesk.UI.Web/Hosting/SignInHosting.cs`, `BrowserOnlyPreferenceReader.cs`); the profile copy
   exists in ADC and Store.
5. Rationale: a choice made while signed in follows the user through any completed sign-in, not only one
   on the Login page.
6. Trade-offs: the surface the profile column adds is the `auth/preferences` endpoint pair
   (`UserAccountAuthControllerBase`), not a control on a profile page.

## Related
[ADR-027](027-multi-locale-i18n.md) (shares the cookie and profile persistence and the `User` preference
migration, and is the model for the theme no-flash SSR bootstrap that is not yet wired),
[ADR-022](022-browser-session-cookie-auth.md) (the SSR cookie-read pattern),
[ADR-015](015-architecture-fitness-functions.md) (the fitness-function framework; the shared
`MMCA.Common.Testing.Architecture` package carries no theme base, and the theme host-page assertion
lives in each consumer's own `MauiHostShellTests`, both of which recognize the pre-paint script, see
Decision 3).
