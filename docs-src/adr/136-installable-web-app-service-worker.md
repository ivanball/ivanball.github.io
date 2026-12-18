# ADR-136: Installable Web App Through a Framework Service Worker That Never Caches a Page

## Status
Accepted (2026-10-27). Revised 2026-10-28: the session-cookie and CSP constraints are scoped to
ADC and Store (Helpdesk renders `InteractiveServer` with no session cookie and no CSP), navigations
are stated to pass through the worker with their cookie, the cache gate is described as the text
check it is, and the lock-file growth is measured. Revised 2026-11-23: ADC and Store adopt the
worker, the cookie token storage and the CSP through the shared `AddMmcaBlazorWebHost` /
`UseMmcaBlazorWebPipeline` rather than their own `Program.cs` lines, and the rate-limiter paragraph
is re-justified (a file extension exempts nothing; `/service-worker.js` is counted like a page route).
Revised 2026-12-06: Helpdesk is no longer described as CSP-free or limiter-free (it enforces the
framework's static CSP, which forbids inline script in every environment, and runs the UI limiter),
so the no-inline-script constraint and the limiter reasoning cover all three hosts; anchors
refreshed. Revised 2026-12-18: the rejected native Windows head names its target without a .NET
version (the ADC and Store heads follow `MmcaNet`), and the shared-pipeline and Helpdesk anchors are
refreshed.

## Context
The Blazor Web hosts (ADC, Store and Helpdesk) can be added to a phone home screen or installed as a
desktop app only if they ship a web app manifest and, for an offline page, a service worker. A
native Windows head was weighed first and rejected (see Alternatives); the cheaper route to "an app
on the desktop" is the web app every consumer already runs.

Three properties of the hosts constrain how a service worker may behave:

- **Server-rendered pages carry the signed-in user's data.** Every host prerenders its first page
  load on the server. ADC and Store render with `InteractiveAuto` outside their E2E runs
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Components/App.razor:81`,
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Components/App.razor:56`, both through
  `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/E2eRenderMode.cs:46`) and prerender
  under the HttpOnly session cookie ([ADR-022](022-browser-session-cookie-auth.md);
  `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:27`), registered with
  the cookie-backed token storage by the shared `AddMmcaBlazorWebHost`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:123-124`,
  `BlazorWebHostExtensions.cs:134`) that both hosts call (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:27`,
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:30`). Helpdesk renders
  `InteractiveServer` (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Components/App.razor:41-42`)
  and registers no session cookie, but a generated app that adds sign-in inherits the same risk. A
  worker that cached navigations would hand one user's prerendered page to whoever opens the app
  next on that device, and would keep showing a signed-out user their old pages.
- **The CSP forbids inline script on every host outside Development (Helpdesk in every
  environment).** On ADC and Store, `BlazorCspPolicyProvider`
  emits `default-src 'self'` and `script-src 'self' 'wasm-unsafe-eval'`, adding `'unsafe-inline'` in
  Development only (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Security/BlazorCspPolicyProvider.cs:101-102`),
  and both hosts register it through `AddMmcaBlazorWebHost` (`BlazorWebHostExtensions.cs:159`).
  Helpdesk registers the security headers itself
  (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs:36`, `Program.cs:104`) and so
  enforces the framework's static default policy, which carries the same `default-src 'self'` and
  `script-src 'self' 'wasm-unsafe-eval'` with no `'unsafe-inline'` in `script-src` in any environment
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs:67-72`); its
  `appsettings.json` sets no `SecurityHeaders` section. A
  same-origin manifest falls under `default-src 'self'` and a same-origin worker under
  `script-src 'self'`, but the registration call cannot be an inline `<script>`.
- **A worker's scope is capped at its script's folder.** A script shipped as a Razor class library
  static asset is served from `/_content/<package>/`, which could control only that folder, not the
  site.

The host's Home page Web Vitals budgets are deploy-gating, so registration must not compete with
first paint.

## Decision
MMCA.Common.UI.Web ships the mechanism; each host supplies its own identity.

1. **`app.MapCommonServiceWorker()`** maps `GET /service-worker.js` at the site root, anonymous,
   excluded from the OpenAPI description and served with `Cache-Control: no-cache`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Pwa/ServiceWorkerEndpointExtensions.cs:60-70`).
   The script is an embedded resource, and the endpoint writes the package's informational version
   into it, so every framework release is a byte change the browser installs on its next update
   check. The shared `UseMmcaBlazorWebPipeline` maps it right after `MapStaticAssets()`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:230-231`),
   so ADC and Store get the endpoint from that one pipeline call; Helpdesk, which does not use the
   shared pipeline, maps it itself after its own `MapStaticAssets()`
   (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs:122`, `Program.cs:126`).
2. **The worker handles GET navigations only** and never caches a page or response other than the
   precached offline page (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Pwa/service-worker.js:40`,
   `service-worker.js:16-17`). Each navigation goes to the network, with navigation preload enabled
   so routing it through the worker adds no latency (`service-worker.js:30`). When the network
   fails, the worker answers with the offline page it precached at install,
   `/_content/MMCA.Common.UI.Web/offline.html` (`service-worker.js:12`), a self-contained page with
   no script. API calls, Blazor circuit negotiation, `/hubs` and `_framework` files reach the
   worker's fetch handler but are not handled: it returns without responding, so the browser
   fetches them as usual (`service-worker.js:38-42`). A navigation request is handled, cookie
   included, and is answered from the preload or forwarded by `fetch(request)`
   (`service-worker.js:46-47`); the worker script cannot read the HttpOnly cookie. Activation
   deletes every earlier version's offline cache (`service-worker.js:24-26`).
3. **`_content/MMCA.Common.UI.Web/pwa-register.js`** registers the worker with scope `/` after the
   page `load` event, in a secure context only
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/wwwroot/pwa-register.js:5`). It is a file,
   not inline script, because of the CSP.
4. **Kill switch.** `Pwa:ServiceWorker:Enabled=false` (`ServiceWorkerEndpointExtensions.cs:24`)
   serves a retired worker with no fetch handler that deletes the offline cache. Because the script
   is never cached, every installed client takes it on its next navigation, so a bad worker is
   retired by configuration rather than by a release.
5. **The host owns the identity**: `wwwroot/manifest.webmanifest` (name, short name, colours,
   `display: standalone`, 192, 512 and maskable 512 icons), an Apple touch icon, the `theme-color`
   meta, the manifest link, and the register script tag in `App.razor`. ADC uses its phone app's teal
   `#0D7377` and icon; Store uses a C.A.S.A monogram on its petal app-bar pink `#FCA9B1`; Helpdesk,
   as the template source, ships a placeholder icon and names itself only by its source name, so a
   generated app is renamed with it.

No CSP change and no rate-limiter change is made. The CSP already allows a same-origin manifest
and worker: neither the Blazor policy nor Helpdesk's static default declares `child-src`,
`worker-src` or `manifest-src`, so the manifest falls back to `default-src 'self'` and the worker
to `script-src 'self' 'wasm-unsafe-eval'` (`BlazorCspPolicyProvider.cs:101-110`,
`SecurityHeaders.cs:67-69`). The UI limiter runs on every host (ADC and Store through
`BlazorWebHostExtensions.cs:202`, Helpdesk through its own `AddUiRateLimiting` and
`UseUiRateLimiting`, `MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs:35`,
`Program.cs:107`). It exempts a request from both limiters by path prefix (`/health`, `/alive`,
`/_framework`, `/_content`, `/hubs`, plus the proxied `{SameOriginApiProxy:PathPrefix}/hubs`) or
because its endpoint is a real static asset; a file extension alone exempts nothing
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs:58`,
`UiRateLimitingExtensions.cs:80-82`, `UiRateLimitingExtensions.cs:104-105`,
`UiRateLimitingExtensions.cs:129-132`). Separately, a request with no resolvable client IP gets no
per-IP limiter (`UiRateLimitingExtensions.cs:136-141`) and `/_blazor` is kept out of the
concurrency ceiling (`UiRateLimitingExtensions.cs:177`). So `pwa-register.js` and `offline.html`
are exempt under `/_content`, and the manifest and icons are exempt as `MapStaticAssets` endpoints.
`/service-worker.js` is a route endpoint with no static-asset metadata, so it counts against both
the per-IP window and the concurrency ceiling like any page route (`UiRateLimitingExtensions.cs:146-154`,
`UiRateLimitingExtensions.cs:177-184`): one counted request per browser update check.

**Gates.** `ServiceWorkerEndpointTests` (MMCA.Common.UI.Web.Tests) pins the content type, the
no-cache header, the version stamp, the retired worker and the anonymous endpoint metadata, and pins
on the script text that the worker handles GET navigations only and contains no `cache.put(` or
`cache.addAll(` call
(`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Web.Tests/Pwa/ServiceWorkerEndpointTests.cs:45`,
`ServiceWorkerEndpointTests.cs:50-51`).
That text check is narrower than the never-cache rule: a cache write of another shape (for example
`cache.add(` of a navigation) passes it, so review of `service-worker.js` holds the rest. The
Gallery host maps the worker and loads the register script, so the whole UI E2E suite
(chromium, firefox, webkit) runs with it installed; `ServiceWorkerE2ETests` asserts registration at
the site root on every engine and the offline page on Chromium.

## Rationale
Caching nothing but the offline page is the only policy that is safe without per-page reasoning:
whether a page carries user data depends on the page and the user's state, and getting that wrong
leaks data across sign-ins on a shared device. Installability and a branded offline page are the
whole user-visible value of this wave, and both need only a precached static page.

Putting the worker in the framework keeps the one dangerous rule (never cache a navigation) in one
reviewed place for every host, where a per-app copy would drift. Serving it from an endpoint rather
than as a static file solves the scope cap and the update problem together. The kill switch exists
because a service worker is the one deployed artifact that outlives a rollback on the visitor's
device.

## Trade-offs
- **No offline content.** An installed app shows the offline page for every navigation while
  offline, including pages the visitor just saw. ADC's phone app already caches locally
  (`MauiLocalCacheStore`) for the conference floor.
- **One extra request per update check**, and every GET navigation passes through the worker
  (mitigated by navigation preload).
- **The offline page is English-only** and generic: it cannot load the app's localized resources
  while offline.
- **iOS keeps a home-screen web app's storage separate from Safari**, so a visitor signs in once
  more after adding it to the home screen.
- **The Gallery references MMCA.Common.UI.Web**
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Gallery/MMCA.Common.UI.Gallery.csproj:19`), which
  grows the Gallery and E2E lock files (in the v1.264.0 release commit, which also carried dependency
  bumps, from 194 to 1170 and from 882 to 2063 lines) and adds build time to the `ui-e2e` jobs.

## Alternatives rejected
- **A native Windows desktop head (MAUI WinUI), weighed 2026-10-26.** The MAUI head already compiles
  for `windows10.0.19041.0` on a Windows build machine, but shipping it means MSIX packaging and
  signing, a WNS push provider, Windows Hello and a Windows OAuth flow for one consumer, all to
  duplicate the web UI. Revisit if a consumer needs offline-first data or OS integration a
  browser cannot provide.
- **Caching static assets or pages in the worker (cache-first or stale-while-revalidate), weighed
  2026-10-26.** The framework's fingerprinted static assets are already immutable in the HTTP cache,
  so a worker cache adds a second source of truth for no speed gain, and caching navigations leaks
  prerendered user data. Revisit only with a design that keys cached pages on the signed-out state
  and purges on sign-in and sign-out.
- **A static `service-worker.js` in each host's `wwwroot`.** It would put the never-cache rule in
  three copies and need a manual version bump to update installed clients.
- **A generated manifest endpoint bound from configuration.** The manifest is about twenty lines of
  app identity that changes almost never; a static file per host is simpler than an options class,
  a validator and an endpoint.
- **Web push for installed apps.** Out of scope for this wave: it needs VAPID keys and a new sender
  beside ADR-044's native push.

## Consequences
- A host on the shared `UseMmcaBlazorWebPipeline` (ADC, Store) gets the worker endpoint with no
  `Program.cs` line; a host outside it (Helpdesk) adds one `app.MapCommonServiceWorker()` line.
  Every host adds two `App.razor` link tags plus the theme colour, one script tag
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Components/App.razor:38-40`, `App.razor:63`), a
  manifest and four icons; MMCA.Common 1.264.0 ships the framework half.
- Changing the worker means editing `Pwa/service-worker.js` and keeping
  `ServiceWorkerEndpointTests`' script assertions true; any change that caches a response must
  revise this ADR first.
- To retire the worker in an emergency, set `Pwa:ServiceWorker:Enabled=false` on the UI host and
  restart it; installed clients pick up the retired worker on their next navigation.

## Revision (2026-10-28)
Re-verified against current source. The mechanism is unchanged: the endpoint, the worker, the
register script, the kill switch and the host-owned identity read as written. What moved is the
scope of two Context constraints, two loose statements, and one measured trade-off.

1. **Session cookie and render mode are ADC and Store properties.** ADC and Store render
   `InteractiveAuto` outside their E2E runs (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Components/App.razor:80`,
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Components/App.razor:49`) and register the cookie
   token storage (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:157`,
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:149`). Helpdesk renders
   `InteractiveServer` (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Components/App.razor:27`,
   `MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs:85`) and registers no session
   cookie. All three still prerender, so the never-cache rule applies to every host.
2. **The CSP constraint is an ADC and Store property.** Both register `AddCommonBlazorCsp()`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:201`,
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:192`); Helpdesk registers no CSP. The
   policy text itself is unchanged
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Security/BlazorCspPolicyProvider.cs:103`).
3. **Navigations pass through the worker with their cookie.** Only non-navigation requests skip it
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Pwa/service-worker.js:39`); a GET
   navigation is answered from the preload or forwarded by `fetch(request)` (`service-worker.js:46`).
   Decision item 2 no longer lists cookies among what never passes through.
4. **The cache gate is a text check.** `ServiceWorkerEndpointTests` asserts the script contains no
   `cache.put(` and no `cache.addAll(`
   (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Web.Tests/Pwa/ServiceWorkerEndpointTests.cs:46-47`),
   which is narrower than "never puts a response in a cache"; the Gates paragraph now says so.
5. **Lock-file growth measured.** Across the v1.264.0 release commit the Gallery lock file went from
   194 to 1170 lines and the E2E lock file from 882 to 2063 lines; that commit also bundled
   dependency bumps, so not all of it comes from the
   `MMCA.Common/Tests/Presentation/MMCA.Common.UI.Gallery/MMCA.Common.UI.Gallery.csproj:16`
   reference. The Trade-offs bullet replaces "roughly doubles" with the measured figures.
6. Anchors re-verified against current source: `DependencyInjection.cs:26` -> `:27` (the HttpOnly
   session cookie remark); `service-worker.js:39`, `:30`, `:11`, `:24` and
   `BlazorCspPolicyProvider.cs:103` unchanged.

## Revision (2026-11-23)
Re-verified against current source. The mechanism is unchanged: the endpoint, the worker (GET
navigations only, only the offline page cached), the register script, the kill switch and the
host-owned identity read as written, and the Helpdesk scoping (no session cookie, no CSP) still
holds. What moved is how ADC and Store adopt it, and the reason the rate limiter needs no change.

1. **ADC and Store adopt through the shared Blazor Web host.** Neither `Program.cs` registers the
   cookie token storage, the CSP or the worker any more. Both call `AddMmcaBlazorWebHost`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:26`,
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:30`), which registers
   `AddCommonServerTokenStorage` and `AddCommonBlazorCsp`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:134`,
   `BlazorWebHostExtensions.cs:157`), and `UseMmcaBlazorWebPipeline`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:128`, `Program.cs:130`;
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:92`), which maps
   `MapCommonServiceWorker` after `UseAuthenticatedNoStore` and `MapStaticAssets()`
   (`BlazorWebHostExtensions.cs:203`, `BlazorWebHostExtensions.cs:212-213`). Helpdesk still maps
   the worker itself (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs:77`). Context,
   Decision item 1 and the first Consequences bullet now say so.
2. **The rate-limiter reason is corrected.** The UI limiter does not exempt a path for its file
   extension; it exempts by prefix (including the proxied hub prefix) or by static-asset endpoint
   metadata (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs:80`,
   `UiRateLimitingExtensions.cs:90-92`, `UiRateLimitingExtensions.cs:102-104`,
   `UiRateLimitingExtensions.cs:126-127`). The register script
   and offline page fall under `/_content`, the manifest and icons are static assets, and
   `/service-worker.js` (a `MapGet` route) is counted against the per-IP window and the concurrency
   ceiling (`UiRateLimitingExtensions.cs:151`, `UiRateLimitingExtensions.cs:198`). No limiter change
   is made: the worker script costs one request per browser update check. Helpdesk wires no UI
   limiter.
3. **The CSP fallback is stated per directive.** The policy declares no `child-src`, `worker-src`
   or `manifest-src`, so the manifest falls back to `default-src 'self'` and the worker to
   `script-src 'self' 'wasm-unsafe-eval'`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Security/BlazorCspPolicyProvider.cs:101-110`).
   Same-origin is allowed either way, so no CSP change is made; Context and the Decision paragraph
   now name the governing directive.
4. Anchors re-verified against current source: `App.razor:80` -> `:81` (ADC) and `App.razor:49` ->
   `:56` (Store), both resolving to `InteractiveAuto` via `E2eRenderMode.cs:46`; Helpdesk
   `App.razor:27` -> `:40`; `ServiceWorkerEndpointExtensions.cs:58` -> `:60-70` (`EnabledKey` at
   `:24` unchanged); `service-worker.js:39` -> `:40`, `:11` -> `:12`, `:16` -> `:16-17`, `:37-41`
   -> `:38-42`, `:46` -> `:46-47`, `:24` -> `:24-26` (`:30` unchanged);
   `BlazorCspPolicyProvider.cs:103` -> `:101-102`; `ServiceWorkerEndpointTests.cs:45-47` -> `:45`
   and `:50-51`. The dated anchors inside the 2026-10-28 revision stay as written.

## Revision (2026-12-06)
Re-verified against current source. The mechanism is unchanged: the endpoint, the worker (GET
navigations only, only the offline page cached), the register script, the kill switch, the
host-owned identity and the shared-pipeline adoption on ADC and Store read as written. What moved is
the Helpdesk scoping of the CSP and rate-limiter statements, which no longer holds, plus anchors.

1. **Helpdesk enforces a CSP that forbids inline script.** It calls `AddCommonSecurityHeaders` and
   `UseCommonSecurityHeaders` itself
   (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs:35`, `Program.cs:84`), so the
   framework's static default policy applies: `default-src 'self'` and
   `script-src 'self' 'wasm-unsafe-eval'` with no `'unsafe-inline'` in `script-src`, enforced by default
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs:67-72`), and its
   `appsettings.json` overrides none of it. Unlike the Blazor policy on ADC and Store, it does not
   relax in Development. The second Context bullet now scopes the no-inline-script constraint to
   every host, and the Decision paragraph names both policies as allowing the same-origin manifest
   and worker. The 2026-10-28 and 2026-11-23 statements that Helpdesk registers no CSP stay as
   written.
2. **Helpdesk runs the UI limiter.** It registers `AddUiRateLimiting` and calls
   `app.UseUiRateLimiting()` (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs:34`,
   `Program.cs:87`), so `/service-worker.js` counts against its per-IP window and concurrency
   ceiling exactly as on ADC and Store. The Decision paragraph drops "Helpdesk wires no UI limiter".
3. Anchors re-verified against current source: ADC `Program.cs:26` -> `:27` (`AddMmcaBlazorWebHost`)
   and `:128`, `:130` -> `:120`, `:122` (`UseMmcaBlazorWebPipeline`); Store `Program.cs:30`
   unchanged and `:92` -> `:86`; `BlazorWebHostExtensions.cs:212-213` -> `:215-216`
   (`MapStaticAssets`, `MapCommonServiceWorker`), `:203` -> `:202` (`UseAuthenticatedNoStore`),
   `:157` -> `:156` (`AddCommonBlazorCsp`), `:123-124`, `:134` and `:187` unchanged; Helpdesk
   `Program.cs:77` -> `:106` (after `MapStaticAssets` at `:102`) and Helpdesk `App.razor:40` ->
   `:41-42`; `UiRateLimitingExtensions.cs:80` -> `:58` (prefix list), `:90-92` -> `:80-82` (`IsExempt`),
   `:102-104` -> `:104-105` (static-asset check), `:126-127` -> `:129-132`, `:156-161` ->
   `:136-141`, `:151` -> `:146-154`, `:198` -> `:177-184`; `MMCA.Common.UI.Gallery.csproj:16` ->
   `:19`. `E2eRenderMode.cs:46`, `DependencyInjection.cs:27`, `BlazorCspPolicyProvider.cs:101-110`,
   `ServiceWorkerEndpointExtensions.cs:24` and `:60-70`, `service-worker.js:12`, `:16-17`,
   `:24-26`, `:30`, `:38-42`, `:46-47`, `pwa-register.js:5`, `ServiceWorkerEndpointTests.cs:45` and
   `:50-51`, and ADC `App.razor:38-40`, `:63`, `:81` and Store `App.razor:56` unchanged. The dated
   anchors inside the earlier revisions stay as written.

## Revision (2026-12-18)
Re-verified against current source. The mechanism is unchanged: the endpoint, the worker (GET
navigations only, only the offline page cached), the register script, the kill switch, the
host-owned identity, the CSP and rate-limiter reasoning and the shared-pipeline adoption on ADC and
Store read as written. What moved is one framework version in a rejected alternative, plus anchors.

1. **The native Windows head is not tied to `net10.0`.** The MAUI heads declare
   `$(MmcaNet)-windows10.0.19041.0`, added only on a Windows build machine
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MMCA.ADC.UI.csproj:9`,
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MMCA.Store.UI.csproj:9`), and `MmcaNet` defaults to
   `net11.0` in ADC (`MMCA.ADC/Directory.Build.props:17`) and `net10.0` in Store
   (`MMCA.Store/Directory.Build.props:14`). The first Alternatives bullet now names the Windows
   target without a .NET version; the reasons for rejecting it are unaffected.
2. Anchors re-verified against current source: `BlazorWebHostExtensions.cs:156` -> `:159`
   (`AddCommonBlazorCsp`), `:187` -> `:202` (`UseUiRateLimiting`) and `:215-216` -> `:230-231`
   (`MapStaticAssets`, `MapCommonServiceWorker`), with `:123-124` and `:134` unchanged; Helpdesk
   `Program.cs:34` -> `:35` (`AddUiRateLimiting`), `:35` -> `:36` (`AddCommonSecurityHeaders`),
   `:84` -> `:104` (`UseCommonSecurityHeaders`), `:87` -> `:107` (`UseUiRateLimiting`), `:102` ->
   `:122` (`MapStaticAssets`) and `:106` -> `:126` (`MapCommonServiceWorker`). The dated anchors
   inside the earlier revisions stay as written.
