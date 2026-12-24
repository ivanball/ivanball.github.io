# ADR-056: Blazor Render-Mode Strategy for the Web Heads

## Status
Accepted (2026-07-28). Revised 2026-08-14: re-anchored the host, base-class and AppHost citations to
their current lines; scoped the "only `@rendermode` attributes" enumeration to the repos this ADR
governs (the workspace now also holds `InteractiveServer`-only sample and workshop heads); corrected the
list-page inheritor count from sixteen to eighteen; and narrowed the Helpdesk `MudTable` claim to its
list page. Revised 2026-08-23: re-anchored the ADC `App.razor`, `ADCHome`, AppHost and ADR-051
citations to their current lines, and set the list-page inheritor count to nineteen (thirteen in ADC,
six in Store), eighteen of them routable. Revised 2026-09-03: re-anchored the host, WASM client,
AppHost, Helpdesk, gallery, cross-ADR and E2E citations to their current lines and folders (Engagement
`CheckIns`, Conference `Public/Sessions` and `Public/Speakers`, Sales `Orders` and `ShoppingCarts`); split
the prerender-skip guard into the three reasons its pages now state and listed the pages that were
missing from it; and quoted ADR-051's invariant verbatim. Revised 2026-09-19: recounted the list-page
inheritors from source and set the count to twenty (thirteen in ADC, seven in Store), nineteen of them
routable, matching the inventory ADR-094 records. Revised 2026-10-01: split the prerender-skip guard
into four stated reasons and re-anchored the citations. Revised 2026-10-06: corrected the rationale for
skipping the prerender fetch on detail pages, recorded the framework's `UserAdminList` as a further
inheritor of the list-page base, and re-anchored the citations to current source. Revised 2026-10-07:
anchors refreshed after the v1.233.0 release. Revised 2026-10-21: the sponsor-visit and room check-in
pages now post from `OnParametersSetAsync` behind a compound guard that posts once per new scan and skips a re-render of the id last posted, the
`E2E__ForceServer` injection and its environment-variable gate now live in the shared
`WithE2eForceServer` extension that both AppHosts call, and the citations were re-anchored to current
source. Revised 2026-10-26: recorded the third anti-double-fetch mechanism (ADC's public event,
session and speaker detail pages persist their prerendered DTO through `[PersistentState]`, so the
session and speaker pages no longer skip the prerender fetch), noted that those prerender fetches carry
no prerender timeout, and re-anchored the citations to current source. Revised 2026-10-28: anchors
refreshed against current source; no decision, count or adoption changed. Revised 2026-11-12: recorded
the composed `AddMmcaBlazorWebHost` / `UseMmcaBlazorWebPipeline` web-host calls (render-mode registration
stays per head), the framework-owned `E2eRenderMode` switch both heads now call, and the page bases'
`PageToken`; re-anchored the citations in the touched bullets. Revised 2026-11-23: the ADC, Store and
Helpdesk heads now render the shared `/Error` page as static SSR (render mode `null` for a request that
does not accept interactive routing; the gallery keeps its literal `InteractiveServer`), grid and Store
page persistence is held to a per-key and a page-wide JSON byte budget, Store hand-rolls the persist
pattern on three pages rather than one, the sponsor-visit and room check-in pages post only on the
attendee's tap (the room guard keys on the check-in code too), ADC bounds its prerender events lookup,
and Helpdesk resolves its mode through a property; citations re-anchored to current source. Revised
2026-12-06: anchors refreshed after the v1.337.0 release. Revised 2026-12-08: the server-side
registration now names the circuit-retention argument it passes, and the anchors were refreshed after
`DataGridListPageBase` was split into partial files. Revised 2026-12-18: the composed web-host call is
recorded as registering response compression, ADC's 5-second prerender bound is recorded as covering the
session list's speaker and room lookups but not the public session catalog's speaker lookup,
the list-page base's persisted snapshot and its 5000 ms fetch bound are recorded as unreached by the
static prerender, where no list page loads rows, the "nothing enforces the root render mode" trade-off is
narrowed to "no shared check", and citations were re-anchored to current source. Revised 2026-12-24
(MMCA.Common v1.353.0): recorded `EditableDetailPageBase`, which ADC's nine admin detail pages now derive from
and which reads on both passes, and that a list page's own `Dispose(bool)` runs when the renderer drops the
page; see Revision (2026-12-24).

## Context
Both web applications are Blazor Web Apps: a static server-rendered (SSR) prerender pass produces the
first HTML, then an interactive runtime takes over, either a Blazor Server SignalR circuit or a
WebAssembly runtime downloaded into the browser. Which of those runtimes takes over, and whether the
prerender pass happens at all, is a per-application choice with consequences that reach into
authentication, localization, theming, data fetching, and the test suite.

Four accepted ADRs already reason about that transition and each treats it as **given context** rather
than deciding it: ADR-022 solves `[Authorize]` on fresh GETs by reading an HttpOnly cookie "during SSR
prerender" (`022-browser-session-cookie-auth.md:42-43`); ADR-027 states that its hard part is flowing one
culture decision through "a Blazor `InteractiveAuto` app (SSR prerender -> InteractiveServer circuit ->
InteractiveWebAssembly client)" (`027-multi-locale-i18n.md:13-16`); ADR-028 repeats the same three-phase
premise for the theme and records that "there is no free no-flash for InteractiveAuto"
(`028-dark-theme-mode.md:21-23`, `028-dark-theme-mode.md:205`); ADR-051 builds the whole client token
lifecycle around three heads with three storage stories and ends with "the UI code above them never
branches on render mode" (`051-client-auth-token-lifecycle.md:54-63`,
`051-client-auth-token-lifecycle.md:76`). ADR-042 covers the MAUI head and never mentions render modes at
all. So four decisions depend on a render-mode policy that no ADR states, and the policy itself is only
discoverable by reading two `App.razor` files, two AppHosts, two CI workflows, and one framework base
class. This ADR states it.

## Decision
Run **one render mode for every interactively routed page**, chosen at the application root, default
`InteractiveAuto`, with prerendering left on and the resulting double fetch removed at the data-fetch
layer rather than by weakening the render mode. The one exception is the shared `/Error` page, which
opts out of interactive routing and renders as static SSR.

- **The mode is set once, at the root, on the shared router.** Each app's `App.razor` applies the same
  mode expression to `HeadOutlet` and to `Routes`
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Components/App.razor:53`, `App.razor:57`;
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Components/App.razor:34`, `App.razor:38`), and `Routes`
  is the single framework-owned router shared by both apps
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Routes.razor:10-56`). **No page or component in either app
  declares its own `@rendermode`**: across the repos this ADR governs (MMCA.ADC, MMCA.Store,
  MMCA.Helpdesk, plus the MMCA.Common gallery) the only `@rendermode` attributes are those four plus the
  two in each `InteractiveServer`-only host, and no `[RenderModeInteractive*]` attribute exists anywhere.
  The workspace also carries local sample solutions that are `InteractiveServer`-only heads of the same
  shape; they are outside this ADR's scope and are not counted here.
- **The shared `/Error` page is the one static page.** It declares `[ExcludeFromInteractiveRouting]`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Components/Pages/Error.razor:8`), and the ADC,
  Store and Helpdesk root mode expressions return `null` (static SSR) for a request that does not accept
  interactive routing, so the page renders statically instead of being handed to an interactive router
  that does not know it (`E2eRenderMode.cs:49-66`; Helpdesk's own expression does the same,
  `MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Components/App.razor:41-42`). The framework
  gallery is the exception: it applies the literal `InteractiveServer` with no `null` branch and does
  not add the `MMCA.Common.UI.Web` assembly, so it does not route `/Error` at all
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Gallery/Components/App.razor:21`, `App.razor:25`,
  `MMCA.Common/Tests/Presentation/MMCA.Common.UI.Gallery/GalleryHost.cs:180-182`).
- **`InteractiveAuto` is the default for both web heads.** ADC's `App.razor` resolves a `PageRenderMode`
  property and Store's an `AppRenderMode` property through the framework's
  `E2eRenderMode.Resolve(IConfiguration, HttpContext)`, passing the cascading `HttpContext`
  (`MMCA.ADC/.../App.razor:81`, `:85`; `MMCA.Store/.../App.razor:56`, `:60`;
  `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/E2eRenderMode.cs:60-66`). That overload
  returns `null` when the request does not accept interactive routing and otherwise the configuration
  overload, which returns `InteractiveAuto` unless an E2E flag is set (`E2eRenderMode.cs:35-47`). Both
  hosts register both runtimes on both sides of the pipeline: `AddInteractiveServerComponents` inside
  the composed `AddMmcaBlazorWebHost` call, passed the circuit retention that
  `BlazorCircuitLimitExtensions.RetentionFrom(configuration)` reads
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:91-92`),
  `AddInteractiveWebAssemblyComponents()` passed by each head through that call's `ConfigureRazorComponents`
  callback (`BlazorWebHostExtensions.cs:93`; `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:55`,
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:54`), and `AddInteractiveServerRenderMode()` +
  `AddInteractiveWebAssemblyRenderMode()` on each head's own `MapRazorComponents<App>()` chain
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:154-157`;
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:115-118`).
- **The shared web-host registrations and pipeline are one composed call; render-mode registration stays
  per head.** `MMCA.Common.UI.Web` carries
  `AddMmcaBlazorWebHost` and `UseMmcaBlazorWebPipeline`
  (`BlazorWebHostExtensions.cs:75`, `BlazorWebHostExtensions.cs:185`). The first owns the registration
  order, from the configuration-source callback and Serilog through the server-side interactive
  components, bounded circuits and the UI rate limiter, MudBlazor, the shared UI services, the
  trusted-caller header, session-cookie authentication, the same-origin proxy, the antiforgery cookie
  policy, response compression and the CSP ahead of the security headers
  (`BlazorWebHostExtensions.cs:82-160`); the second owns the pipeline order, from forwarded headers
  through the static-asset and service-worker endpoints, with response compression applied only outside
  Development (`BlazorWebHostExtensions.cs:189-231`, `:197-200`). Which render modes a
  head adds stays the head's own code or a head callback: the WebAssembly components arrive through
  `ConfigureRazorComponents`, WebAssembly debugging through `DevelopmentPipeline` (`BlazorWebHostExtensions.cs:204-207`;
  `MMCA.Store/.../Program.cs:88`; ADC passes it only on its `net10.0` line and none on `net11.0`,
  `MMCA.ADC/.../Program.cs:117-127`), and the head maps its own `MapRazorComponents<App>()` chain after
  the pipeline call, passing `GetMmcaRazorComponentAssemblies` as the additional assemblies
  (`BlazorWebHostExtensions.cs:179-180`, `BlazorWebHostExtensions.cs:243-261`). The type's summary
  records that split and that it keeps the package free of a WebAssembly server dependency
  (`BlazorWebHostExtensions.cs:32-39`). Both web heads adopt it (`MMCA.ADC/.../Program.cs:27`,
  `MMCA.Store/.../Program.cs:30`).
- **Prerendering stays enabled.** No host anywhere in the workspace passes `prerender: false` or
  constructs a render mode with prerendering disabled; every render mode in use is the stock static
  instance. Prerender is what ADR-022's SSR cookie scheme exists to serve, so it is kept and its cost is
  paid down elsewhere.
- **The shared list-page base carries a persist/restore path, which the static prerender does not reach.**
  `DataGridListPageBase<TDto>` injects `PersistentComponentState`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:30`), restores a
  per-page-type key `grid:{TypeFullName}` in `OnInitialized` (`DataGridListPageBase.cs:255-259`), and
  registers a persist callback that hands forward the rows of the last successful paged load, if any
  (`DataGridListPageBase.cs:268-281`). The callback persists only within the framework's prerender
  state budget (`TryPersistAsJsonWithinBudget`, default `PrerenderStateBudget.MaxJsonBytes` = 14 KB;
  `DataGridListPageBase.cs:276`,
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/PrerenderStateBudget.cs:30`, `:71-75`), plus a
  page-wide running total, `MaxTotalJsonBytes` = 16 KB, across every key persisted through that method
  into one `PersistentComponentState`, so a key under 14 KB is still skipped when it would push the page
  past 16 KB, for example a catalog page and a grid beside it (`PrerenderStateBudget.cs:45`, `:85-91`).
  Over either budget nothing is persisted and the first interactive load fetches
  (`DataGridListPageBase.cs:271-277`).
  When a snapshot exists, the first interactive `ServerData` call returns it and clears it instead of
  fetching (`DataGridListPageBase.PagedLoad.cs:142-159`). At prerender none exists: `MudDataGrid` fetches
  from `OnAfterRenderAsync`, which a static render never reaches (`DataGridListPageBase.cs:33-36`), and
  `ListPageShell` and the gated pages render no grid until the viewport has answered
  (`DataGridListPageBase.cs:75-84`,
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Lists/ListPageShell.razor:34-44`). Only a paged
  grid load records the rows the callback persists (`DataGridListPageBase.PagedLoad.cs:228`,
  `DataGridListPageBase.cs:274-277`), so the prerendered HTML carries the loading state, nothing is
  persisted, and the first interactive load makes the only row fetch. The persist-then-restore round trip
  is exercised by bUnit tests that call the loader directly
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Pages/Common/DataGridListPageBasePrerenderStateTests.cs:103-117`).
  The payload is a `PersistedGridState` record of items plus total
  (`DataGridListPageBase.cs:343`). **Twenty types
  inherit this base** (thirteen in ADC, seven in Store), nineteen of them routable list pages plus ADC's
  non-routable Engagement `AttendeeSearchPanel`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/CheckIns/AttendeeSearchPanel.razor.cs:18`),
  so the policy is written once and adopted by inheritance. The framework's own non-routable
  `UserAdminList<TUser>` inherits it too
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Administration/UserAdminList.razor:4`), and both
  apps' user list pages host that component
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/Pages/Users/UserList.razor:8`,
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.UI/Pages/Users/UserList/UserList.razor:12`), so
  the same policy reaches those two pages by composition. ADC's
  `PublicSpeakerList` renders no `ServerData` grid at all: it loads its cards through the base's
  `LoadMobileDataAsync`, and it skips that fetch during prerender explicitly, because the base's state
  write navigates, which throws there
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Speakers/PublicSpeakerList.razor.cs:167-172`,
  `PublicSpeakerList.razor.cs:182-193`).
- **The persist callback declares `InteractiveAuto` explicitly.** The base passes
  `RenderMode.InteractiveAuto` as the second argument to `RegisterOnPersisting`
  (`DataGridListPageBase.cs:281`) because a page that inherits its mode from
  `<Routes @rendermode="...">` declares none of its own, and the callback would otherwise fail render-mode
  inference during the static prerender pass; the reasoning is recorded inline
  (`DataGridListPageBase.cs:261-267`).
- **Prerender time bounds exist at two levels, and list pages reach only the lookup one.**
  The base's `CreateFetchCts` links to the request token and, when `RendererInfo.IsInteractive` is false,
  cancels after `PrerenderFetchTimeoutMs` (5000 ms) (`DataGridListPageBase.cs:125`,
  `DataGridListPageBase.Fetch.cs:238-249`). On timeout the load returns an empty grid
  (`DataGridListPageBase.PagedLoad.cs:233`, `DataGridListPageBase.Fetch.cs:149-163`). That bound is a
  safeguard no list page exercises today, because none loads rows during the static prerender (previous
  bullets). What list pages do run there is lookups: ADC applies a 5-second bound to the prerender events
  lookup of its event-filtered list pages and its public session catalog
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/PrerenderLookupBudget.cs:17`,
  `.../Pages/Common/EventFilteredListPageBase.cs:165`,
  `.../Pages/Public/Sessions/PublicSessionEventCatalog.cs:89`), and `SessionList` runs its speaker and
  room lookups under the same bound (`.../Pages/Sessions/SessionList.razor.cs:66-68`). The public session
  catalog's speaker lookup is deliberately outside it (`PublicSessionEventCatalog.cs:84-88`), and the
  detail-page prerender fetches below carry no prerender timeout.
- **The dashboards and several detail pages skip the prerender fetch entirely.** (The admin detail pages on
  `EditableDetailPageBase` do not: see the page-token bullet below.) A
  `RendererInfo.IsInteractive` check in `OnParametersSetAsync` / `OnInitializedAsync` (an early return,
  or in `SpeakerDashboard` a ternary that returns a completed task) appears across both apps, with four
  different stated reasons. Most of them avoid the doubled reads under `InteractiveAuto`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerDashboard.razor.cs:99`,
  `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLive.razor.cs:89`,
  `.../Pages/SessionLive/PresenterView.razor.cs:74`;
  `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/ShoppingCarts/ShoppingCartDetail.razor.cs:60`).
  ADC's public session and speaker detail pages split the difference: the prerender branch fetches only
  the primary DTO and persists it (see the `[PersistentState]` bullet below), while the expensive
  lookups stay interactive-only
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionDetail.razor.cs:107`,
  `.../Pages/Public/Speakers/PublicSpeakerDetail.razor.cs:85`).
  Store's `OrderDetail` states the second reason: no auth token can be read at prerender time, so every
  authenticated call would 401 (`.../Pages/Orders/OrderDetail.razor.cs:157-160`). The third is that a write or
  a hub join must not run on a pass the interactive instance repeats: ADC's sponsor-visit and room check-in
  pages arm their write from `OnParametersSetAsync` behind a compound guard that also skips the scan they
  last armed (the sponsor id; the room id together with the check-in code). A new scan only resets the
  page to its Confirm state with a fresh attempt key, nothing is posted until the attendee taps the
  button (`ConfirmAsync`), and a re-render of the same scan changes nothing
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/CheckIns/Sponsors/SponsorVisit.razor.cs:64-84`,
  `SponsorVisit.razor.cs:87`, `.../Pages/CheckIns/Rooms/RoomCheckIn.razor.cs:69-94`, `RoomCheckIn.razor.cs:97`),
  and `HappeningNow` gates its SignalR join on the same
  flag, in `OnAfterRenderAsync` rather than an initialization method
  (`.../Pages/HappeningNow/HappeningNow.razor.cs:129`, `:135`). The fourth is that an un-timed call to a cold or
  unreachable backend would block the prerender, and with it the page load and the post-login navigation:
  ADC's home page skips its event fetch and countdown timer at prerender for that reason
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Home/ADCHome.razor.cs:128-138`).
- **Three ADC public detail pages persist their prerendered DTO declaratively.** `PublicEventDetail`,
  `PublicSessionDetail` and `PublicSpeakerDetail` each carry a pair of .NET 10 `[PersistentState]`
  properties, the DTO plus the route id it was fetched for, which the interactive instance reads at most
  once and only for the same id
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Events/PublicEventDetail.razor.cs:88-93`,
  `.../Pages/Public/Sessions/PublicSessionDetail.razor.cs:73-78`,
  `.../Pages/Public/Speakers/PublicSpeakerDetail.razor.cs:62-67`). The session and speaker pages fill it
  from a dedicated prerender branch (`PublicSessionDetail.razor.cs:125-140`); the event page has no
  prerender branch, runs its full load on both passes, and writes the pair on every successful load so
  the interactive pass reuses the event instead of fetching it again (`PublicEventDetail.razor.cs:121-123`,
  `PublicEventDetail.razor.cs:140-141`). The session and speaker fetches pass the page's `PageToken`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CancellablePageBase.cs:27`,
  `PublicSessionDetail.razor.cs:129`, `PublicSpeakerDetail.razor.cs:107`); the event fetch passes the
  per-load token its `BeginLoad` call issues (`PublicEventDetail.razor.cs:111`, `:123`), which comes
  from a fresh `CancellationTokenSource` per load
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/LatestLoadGuard.cs:55-58`). None of the three
  applies a prerender timeout.
- **A page base's token ends with the page instance, render-mode handover included.**
  `CancellablePageBase` exposes `PageToken`, cancelled when the page is disposed, so a navigation away or
  an `InteractiveAuto` render-mode transition cancels the in-flight work instead of completing into a
  component that is gone (`CancellablePageBase.cs:21-27`, `CancellablePageBase.cs:41-55`). `DetailPageBase`
  and `CreatePageBase` derive from it (`DetailPageBase.cs:37`, `CreatePageBase.cs:21`); `CreatePageBase`
  passes it to its save (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs:85`),
  and the detail base states as a convention, which nothing enforces, that a derived page passes it to
  every awaited call outside its guarded load (`DetailPageBase.cs:17-22`). `EditableDetailPageBase`, the
  base for an admin page that edits one record inline, passes it to its own save, delete and re-read
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/EditableDetailPageBase.cs:200`, `:261`,
  `:303`) and starts its load from `OnParametersSetAsync` with no `IsInteractive` guard (`:132-142`), so the
  record is read on both passes. A `DataGridListPageBase` page derives from neither: the renderer calls only
  its `DisposeAsync`, which runs the page's `Dispose(bool)` override first
  (`DataGridListPageBase.Disposal.cs:6-15`).
  The page bases themselves are ADR-146 (`146-ui-page-bases-and-list-shell.md`).
- **Three Store pages outside the grid family repeat the list-page pattern by hand.** `CatalogBrowse`
  persists its prerendered products, categories and filter tuple and rehydrates them when the interactive
  pass starts on the same filter combination; `CatalogProductDetail` loads on both passes and persists a
  `ProductStateSnapshot` the interactive pass takes instead of fetching the product again
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/Pages/Catalog/CatalogProductDetail.razor.cs:102-114`,
  `CatalogProductDetail.razor.cs:183`); and `StoreHome` persists its home state the same way. All three
  use the single-argument `RegisterOnPersisting` overload
  (`.../Pages/Catalog/CatalogBrowse.razor.cs:146`, `CatalogProductDetail.razor.cs:73`,
  `.../Pages/Home/StoreHome.razor.cs:81`) rather than the explicit-render-mode form the base needs, and
  all three persist through the same `TryPersistAsJsonWithinBudget` budget
  (`.../Pages/Catalog/CatalogBrowse.PrerenderState.razor.cs:40`, `CatalogProductDetail.razor.cs:183`,
  `StoreHome.razor.cs:184`). They are copies of the policy, not instances of it.
- **Because any page may run in either runtime, both runtimes register the same services.** Each WASM
  client `Program.cs` mirrors its server host's registrations (MudBlazor, `AddUIShared`, browser device
  capabilities, the auth trio, the same conditional per-module UI registrations), which on the server
  side come from the composed call plus the head's own module registrations
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/Program.cs:32-62` against
  `BlazorWebHostExtensions.cs:98-109` and `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:79-95`;
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web.Client/Program.cs:32-62` against
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:57-75`), and each client bootstraps its thread
  culture from the same cookie before running so hydration does not disagree with the prerender
  (`MMCA.ADC/.../MMCA.ADC.UI.Web.Client/Program.cs:69`,
  `MMCA.Store/.../MMCA.Store.UI.Web.Client/Program.cs:69`, ADR-027).
- **A build-time layer rule is what keeps the shared UI package runnable in the browser.**
  `MMCA.Common.UI` may not reference Domain, Application, Infrastructure or API, and the enforcement
  target says so in its failure text: "UI depends only on Shared for Blazor WASM compatibility"
  (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets:208-221`). Server-only components are
  hoisted out into `MMCA.Common.UI.Web` for exactly that reason, for example the shared `/Error` page,
  whose `HttpContext` cascading parameter cannot exist in the WASM-safe package
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Components/Pages/Error.razor:19-20`, `Error.razor:58`).
- **`InteractiveServer` is pinned only under E2E configuration flags, never in production or local dev.**
  The switch is the framework's `E2eRenderMode`: `Resolve` returns `InteractiveWebAssembly` when
  `E2E:ForceWebAssembly` is true, otherwise `InteractiveServer` when `E2E:ForceServer` is true, otherwise
  `InteractiveAuto`, so WebAssembly wins when both are set and the switch is inert when neither is
  (`E2eRenderMode.cs:20`, `E2eRenderMode.cs:26`, `E2eRenderMode.cs:35-47`). Both web heads call it from
  `App.razor` (`MMCA.ADC/.../App.razor:81`, `MMCA.Store/.../App.razor:56`), so both honor both keys. Those
  config keys are injected only through the AppHosts, and only when the matching environment variable is
  present: the shared `WithE2eForceWebAssembly` forwards `E2E__ForceWebAssembly` only when
  `E2E_FORCE_WASM` is true, and `WithE2eForceServer` forwards `E2E__ForceServer` only when
  `E2E_FORCE_SERVER` is true and `E2E_FORCE_WASM` is not, so the AppHost applies the same precedence
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:514-521`, `Extensions.cs:490-499`).
  Both AppHosts call both extensions unconditionally
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:412`, `Program.cs:420`;
  `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:405`, `Program.cs:410`). In CI only
  `E2E_FORCE_SERVER` is exported (`MMCA.ADC/.github/workflows/e2e.yml:282`,
  `MMCA.Store/.github/workflows/e2e.yml:298`); ADC's workflow deliberately does **not** set
  `E2E_FORCE_WASM` and records why (`MMCA.ADC/.github/workflows/e2e.yml:267-274`). The
  `WithE2eForceServer` summary records the reason for the pin: under `InteractiveAuto` the post-login second
  page load switches to the background-downloaded WASM runtime, whose boot on a shared 2-core CI runner
  exceeds every suite wait (`Extensions.cs:476-480`).
- **Adoption is not uniform: two hosts are `InteractiveServer`-only.** MMCA.Helpdesk applies a
  `PageRenderMode` property to `HeadOutlet` and `Routes` that returns `InteractiveServer`, or `null`
  for a request that does not accept interactive routing, without calling `E2eRenderMode`
  (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Components/App.razor:25`, `App.razor:29`,
  `App.razor:41-42`), and registers only the server render mode
  (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs:32-33`, `Program.cs:134-135`). It has **no `.Client` project at
  all**, so `InteractiveAuto` is not available to it, and neither of its two ticket pages uses the shared
  list-page base: the list page renders a `MudTable` directly
  (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Components/Pages/Tickets.razor:52-92`) and the
  detail page is a plain MudBlazor form, so none of the persistence machinery above applies there. The framework's own component gallery is likewise
  `InteractiveServer`-only (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Gallery/Components/App.razor:21`,
  `App.razor:25`, `MMCA.Common/Tests/Presentation/MMCA.Common.UI.Gallery/GalleryHost.cs:69-70`, `GalleryHost.cs:180-181`). ADR-028
  already noted Helpdesk's status ("As an `InteractiveServer`-only host it has no WASM boundary",
  `028-dark-theme-mode.md:176`); this ADR makes it part of the record rather than an aside.

## Rationale
- **`InteractiveAuto` gets both halves without asking page authors to choose.** The first visit gets the
  Server circuit's immediate interactivity while the WASM bundle downloads in the background; return
  visits run client-side and stop consuming a server circuit. Because the mode is applied at the root
  router, no page has to opt in or know which runtime it is in, which is the same posture ADR-051 takes
  for tokens (`051-client-auth-token-lifecycle.md:76`).
- **Keeping prerender is not negotiable, so the double fetch had to be fixed instead.** Prerender is the
  entire reason ADR-022's SSR cookie scheme exists, and it is what makes public browse pages render
  without waiting on a runtime boot. Disabling it would have removed the duplicate fetch by removing the
  feature; persisting the prerender result keeps both.
- **Encoding the policy in a base class beats documenting it.** Twenty types get the
  persist/restore path, the explicit render-mode registration, the bounded fetch and the prerender loading
  state by inheriting one type, even though the static prerender gives the persisted rows and the fetch
  bound nothing to act on today; the alternative was the same 30 lines repeated per page, which is what
  the three hand-rolled Store pages show happening the moment a page falls outside the family.
- **Anti-double-fetch mechanisms, matched to page shapes.** A grid page loads no rows at prerender, so it
  shows its loading state and the interactive pass makes the only row read; the base's registered callback
  would carry rows only if a load ran there. Store's three hand-rolled pages do load at prerender and
  persist what they loaded. The dashboards and several detail pages skip and render their
  loading state, so the interactive pass makes the only read; for `OrderDetail` skipping is also forced,
  because no token can be read at prerender time. ADC's three public detail pages persist just their
  primary DTO through `[PersistentState]`, which needs no callback registration, so the prerender carries
  the record; on the session and speaker pages the expensive lookups stay interactive-only, while the
  event page runs its full load, distance lookup included, on both passes
  (`PublicEventDetail.razor.cs:96-105`, `:153`). Persisting where skipping would do would
  only inflate the HTML.
- **The E2E pin is a runner concession, not a product decision.** Pinning `InteractiveServer` is confined
  to a config flag that only the AppHost sets and only CI exports, so the production and local-dev path
  is unchanged by it, and the flag's justification lives with the AppHost extension that forwards it and
  the workflow that exports it (`Extensions.cs:476-480`, `MMCA.ADC/.github/workflows/e2e.yml:267-282`).
  Because the selector is one framework type, both web heads that call it resolve the flags with the
  same precedence (`E2eRenderMode.cs:9-13`); Helpdesk does not call it and resolves `InteractiveServer`
  (or static SSR for a page excluded from interactive routing) in its own `App.razor`
  (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Components/App.razor:41-42`).

## Trade-offs
- **Everything shared has to run in both runtimes.** The WASM-compatibility layer rule
  (`MMCA.Common.LayerEnforcement.targets:208-221`) forbids the shared UI package from touching Domain,
  Application, Infrastructure or API, so anything server-only needs a second package
  (`MMCA.Common.UI.Web`) and an explicit `AddAdditionalAssemblies` entry in every app host (the
  component gallery adds only `MMCA.Common.UI`, `MMCA.Common/Tests/Presentation/MMCA.Common.UI.Gallery/GalleryHost.cs:182`).
- **Service registration is duplicated per head and can drift.** The WASM client registers MudBlazor,
  `AddUIShared`, capability and per-module services in its own `Program.cs`, while the server host takes
  the shared ones from the composed call (`BlazorWebHostExtensions.cs:98-109`) and the per-module ones from
  its own `Program.cs`; nothing checks that the two lists agree, so a service added to one and not the
  other fails only in the runtime that missed it.
- **The double-fetch fix is opt-in per page, not a framework guarantee.** A page that loads its rows through
  a `MudDataGrid` fetches them only once interactive. Any page that fetches from an initialization or
  parameter method runs that fetch on both passes, the lookups of a `DataGridListPageBase` page included,
  unless it does one of three things: hand-roll the pattern (Store's `CatalogBrowse`, `CatalogProductDetail` and
  `StoreHome`), declare `[PersistentState]` (the three
  ADC public detail pages) or take the `RendererInfo.IsInteractive` guard. A new
  page that does none of the three silently fetches twice on every load. No test or analyzer flags that.
- **In practice only ADC's `PrerenderLookupBudget` lookups are time-bounded at prerender.** The base's
  `PrerenderFetchTimeoutMs` covers a paged load that no list page makes during the static prerender
  (`DataGridListPageBase.cs:33-36`, `DataGridListPageBase.Fetch.cs:243-246`). ADC's
  public session catalog starts its speaker lookup with `CancellationToken.None` and awaits it once the
  events have loaded (`PublicSessionEventCatalog.cs:88`, `:110`), so a slow speaker read can hold that
  list page's prerender. The detail
  pages that fetch during prerender pass either the page's `PageToken` (`CancellablePageBase.cs:27`,
  `PublicSessionDetail.razor.cs:129`, `PublicSpeakerDetail.razor.cs:107`) or, on the event page, a
  per-load token (`PublicEventDetail.razor.cs:111`), with no `CancelAfter` on either, so a cold or unreachable backend can hold
  their prerender, which is the hazard `ADCHome` skips its fetch to avoid.
- **Persisted prerender state inflates the HTML, up to a budget.** A page that persists what it loaded
  serializes it into the response so the interactive pass can reuse it, trading response size for one
  fewer API round-trip. The base's callback and Store's three pages do so only within the prerender state
  budget, both the 14 KB per key and the 16 KB page-wide total (`DataGridListPageBase.cs:276`,
  `PrerenderStateBudget.cs:30`, `:45`); over either, nothing is persisted and the interactive pass fetches
  again. Grid pages pay neither cost at prerender, since they have no rows to persist there; the price is
  that their prerendered HTML shows a loading state instead of rows (`DataGridListPageBase.cs:33-38`).
- **The deploy-gating E2E suite measures a mode production does not run.** Because CI pins
  `InteractiveServer`, the chromium e2e-gate never exercises the `InteractiveAuto` transition it was pinned
  away from, so a regression specific to the WASM handover cannot be caught by that gate. The Core Web
  Vitals numbers carry the same caveat in their own remarks: they "reflect Server-mode
  prerender-then-hydrate under runner contention, not production's InteractiveAuto on real hardware"
  (`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/WebVitalsTests.cs:18-21`). The pseudo-localization
  suite likewise had to route its activation through the culture cookie because the pinned circuit reads
  cookies but not the original query string
  (`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/PseudoLocalizationTests.cs:17-21`).
- **No shared check enforces the root render mode.** Store pins its own head: a test boots the real host
  and asserts that `/login` carries only the `auto` component marker when neither E2E flag is set
  (`MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/E2eRenderModeTests.cs:33-47`), and it runs in CI
  (`MMCA.Store/MMCA.Store.CI.slnf:55`). The framework tests only the `E2eRenderMode` switch itself
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Web.Tests/Hosting/E2eRenderModeTests.cs:28-35`). ADC has
  no equivalent of Store's test and the shared architecture tests have no such rule, so a new host picks
  whatever it picks; Helpdesk and the gallery already differ (deliberately), and another host could differ
  by accident.
- **A first-paint flash remains for anything restored after hydration.** ADR-028's theme read runs in
  `OnAfterRenderAsync` and deliberately not during prerender, so `InteractiveAuto` still permits a brief
  wrong-theme paint (`028-dark-theme-mode.md:50-55`, `028-dark-theme-mode.md:205`); the render-mode
  choice does not close that gap, it defines it.

## Revision (2026-10-01)
No decision or rationale changed. The prerender-skip guard bullet now lists four stated reasons rather
than three: `ADCHome` skips its prerender fetch because an un-timed call to a cold or unreachable backend
would block the prerender and the post-login navigation
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Home/ADCHome.razor.cs:132-137`), not to
avoid doubled reads, so it moved out of the doubled-reads list. The empty-grid-on-timeout citation now
points at the intent comment, the `onCancelled: EmptyGridData` argument and the cancellation catch
(`DataGridListPageBase.cs:80-83`, `DataGridListPageBase.cs:545`, `DataGridListPageBase.cs:659-668`). The
remaining citations were re-anchored to their current lines: both web hosts' `App.razor`, `Program.cs`
registration and mapping ranges and WASM client ranges, `Routes.razor`, `DataGridListPageBase`
(`CreateFetchCts`, `PersistedGridState`), the detail-page guards, `OrderDetail`, `HappeningNow`, the layer
enforcement target, `Error.razor`, both AppHosts, both `e2e.yml` workflows, and the Helpdesk `App.razor`,
`Program.cs` and `Tickets.razor`.

## Revision (2026-10-06)
- The Rationale's two-page-shapes bullet no longer says detail pages skip because they sit behind
  `[Authorize]` without a token: most skipping pages (several of them public) skip to avoid doubled
  reads, and only `OrderDetail` states the token reason (`OrderDetail.razor.cs:124-127`).
- The list-page bullet now records that the framework's own non-routable `UserAdminList<TUser>` also
  inherits `DataGridListPageBase` (`UserAdminList.razor:4`) and reaches both apps' user list pages by
  composition.
- The guard bullet now says `HappeningNow` gates its hub join in `OnAfterRenderAsync`
  (`HappeningNow.razor.cs:120`), and the trade-off on `AddAdditionalAssemblies` is scoped to the app
  hosts, since the gallery adds only `MMCA.Common.UI` (`GalleryHost.cs:131`).
- Anchors in the live sections were re-verified against current source and re-anchored (both `App.razor`
  files, host `Program.cs` ranges, `Routes.razor`, `DataGridListPageBase`, the detail-page guards,
  `ADCHome`, the WASM client culture calls, `Error.razor`, both AppHosts, the gallery `App.razor` and
  `WebVitalsTests.cs`). The 2026-10-01 entry's anchors stand as recorded on that date.

## Revision (2026-10-07)
Re-verified against current source. No decision, rationale, count or adoption changed; only anchors
moved.

1. Anchors re-verified against current source: the ADC host `MapRazorComponents<App>()` mapping with
   both render modes (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:327-329`), the ADC AppHost
   E2E flag block (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:403-430`), the Core Web Vitals
   caveat quote (`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/WebVitalsTests.cs:18-21`), and the
   cross-ADR quotes in ADR-022 (`022-browser-session-cookie-auth.md:23-24`), ADR-028
   (`028-dark-theme-mode.md:69`, `028-dark-theme-mode.md:84`) and ADR-051
   (`051-client-auth-token-lifecycle.md:22-31`, `051-client-auth-token-lifecycle.md:44`).

## Revision (2026-10-21)
Re-verified against current source. The render-mode decision, the persist/restore and bounded-prerender
behavior of the list-page base, the four stated guard reasons and the Helpdesk and gallery adoption are
unchanged; two descriptions of how the code does it moved.

1. The guard bullet: ADC's sponsor-visit and room check-in pages post from `OnParametersSetAsync`, not
   `OnInitializedAsync` (`OnInitialized` only builds breadcrumbs), and the guard is compound:
   `!RendererInfo.IsInteractive || SponsorId == _postedSponsorId` and
   `!RendererInfo.IsInteractive || RoomId == _postedRoomId`, so a re-render of the
   id last posted (the single `_postedSponsorId` / `_postedRoomId` field) posts nothing and each new
   scan posts once (`SponsorVisit.razor.cs:43`, `:58-62`, `:68`, `RoomCheckIn.razor.cs:40`, `:55-60`, `:66`).
2. The E2E bullet: the `E2E__ForceServer` injection and its `E2E_FORCE_SERVER` gate live in the shared
   `WithE2eForceServer` extension (`MMCA.Common.Aspire.Hosting/Extensions.cs:441-454`), which ADC calls
   with `unlessAlso: forceWasm` (`MMCA.ADC.AppHost/Program.cs:432`) and Store calls bare
   (`MMCA.Store.AppHost/Program.cs:430`); ADC still sets `E2E__ForceWebAssembly` itself
   (`MMCA.ADC.AppHost/Program.cs:420-424`).
3. Anchors re-verified against current source: `DataGridListPageBase` (`:32`, `:186-190`, `:199-209`,
   `:209`, `:192-198`, `:182-185`, `:663-678`, `:92-95`, `:96`, `:732`, `:854-868`, `:933-944`, `:1268`,
   and the trade-off's serialization at `:204`), the doubled-reads guards (`PublicSessionDetail.razor.cs:93-100`,
   `PublicSpeakerDetail.razor.cs:76`, `SpeakerDashboard.razor.cs:82`, `SessionLive.razor.cs:81`,
   `PresenterView.razor.cs:67`, `CatalogProductDetail.razor.cs:58`, `ShoppingCartDetail.razor.cs:64`),
   `OrderDetail.razor.cs:123-126`, the Helpdesk host (`Program.cs:15-16`, `Program.cs:80-81`), the gallery
   host (`GalleryHost.cs:53`, `GalleryHost.cs:134-135`, `GalleryHost.cs:136`), and the cross-ADR quotes in
   ADR-022 (`022-browser-session-cookie-auth.md:26-27`), ADR-028 (`028-dark-theme-mode.md:14-17`,
   `:41-47`, `:85`, `:105`) and ADR-051 (`051-client-auth-token-lifecycle.md:30-39`, `:52`).

## Revision (2026-10-26)
Re-verified against current source. The root render mode, the E2E pin, the list-page base's
persist/restore and bounded prerender fetch, the four stated guard reasons and the Helpdesk and gallery
adoption are unchanged; the detail-page side of the double-fetch fix moved.

1. The guard bullet: ADC's `PublicSessionDetail` and `PublicSpeakerDetail` no longer skip the prerender
   fetch. Their prerender branch fetches the primary DTO and persists it for the interactive instance
   (`PublicSessionDetail.razor.cs:107-110`, `:125-140`; `PublicSpeakerDetail.razor.cs:85-88`), so they
   left the doubled-reads skip list. `SpeakerDashboard` checks the flag in a ternary
   (`SpeakerDashboard.razor.cs:90`), not an early return.
2. A new Decision bullet records the third mechanism: `[PersistentState]` property pairs on
   `PublicEventDetail` (`PublicEventDetail.razor.cs:87-92`, written on every successful load at
   `:139-140`), `PublicSessionDetail` (`:73-78`) and `PublicSpeakerDetail` (`:62-67`). `CatalogBrowse`
   remains the only hand-rolled `RegisterOnPersisting` caller outside the base
   (`CatalogBrowse.razor.cs:101`). The Rationale's "two mechanisms" bullet and the opt-in trade-off now
   name all of them.
3. A new trade-off and a sentence in the bounded-fetch bullet: the `PrerenderFetchTimeoutMs` bound is
   list-page only. The session and speaker prerender fetches pass the page's lifetime token
   (`DetailPageBase.cs:38`, `PublicSessionDetail.razor.cs:129`, `PublicSpeakerDetail.razor.cs:107`) and
   the event page a per-load `BeginLoad` token (`PublicEventDetail.razor.cs:110`, `:122`;
   `LatestLoadGuard.cs:55-58`), none with a `CancelAfter`.
4. The ADR-027 quote now carries the arrows its source line uses, written as ASCII `->` in place of the
   source's Unicode arrow (`027-multi-locale-i18n.md:14`).
5. Anchors re-verified against current source: both host `Program.cs` registration and mapping chains
   (ADC `:77-79`, `:333-335`; Store `:83-85`, `:282-284`) and WASM-mirror ranges (ADC `:77-183`, Store
   `:83-172`), `DataGridListPageBase` (`:202-206`, `:215-225`, `:225`, `:208-214`, `:198-201`,
   `:686-702`, `:108-111`, `:112`, `:760`, `:899-913`, `:984-995`, `:1372`, and the serialization at
   `:220`), the guards (`SessionLive.razor.cs:81`, `PresenterView.razor.cs:67`,
   `CatalogProductDetail.razor.cs:57`, `ShoppingCartDetail.razor.cs:60`, `OrderDetail.razor.cs:119-122`,
   `ADCHome.razor.cs:145-150`, `SponsorVisit.razor.cs:61-68`, `RoomCheckIn.razor.cs:58-66`,
   `HappeningNow.razor.cs:132`), the layer target (`MMCA.Common.LayerEnforcement.targets:157-170`), the
   AppHosts (ADC `Program.cs:421-425`, `:433`; Store `Program.cs:432`; `Extensions.cs:442-455`), the
   workflows (ADC `e2e.yml:241`, `:226-233`), and the cross-ADR quotes in ADR-022
   (`022-browser-session-cookie-auth.md:28-29`), ADR-028 (`028-dark-theme-mode.md:104`, `:130`) and
   ADR-051 (`051-client-auth-token-lifecycle.md:34-43`, `:56`).

## Revision (2026-10-28)
Re-verified against current source. The root render mode, the E2E pin (ADC's `E2E:ForceWebAssembly`
still wins over `E2E:ForceServer`), the list-page base, the four stated guard reasons, the
`[PersistentState]` pages, `CatalogBrowse`'s hand-rolled single-argument `RegisterOnPersisting`, and
the Helpdesk and gallery `InteractiveServer`-only adoption are unchanged; only anchors moved.

1. Anchors re-verified against current source: both web hosts' `App.razor` (ADC `HeadOutlet` `:45`,
   `Routes` `:49`, `AppRenderMode` `:71-82`; Store `:23`, `:27`, `:46-49`), both host `Program.cs`
   registration and mapping chains (ADC `:78-80`, `:337-339`; Store `:84-86`, `:286-288`) and
   WASM-mirror server ranges (ADC `:78-184`, ending at `AddNotificationUI`; Store `:84-173`, ending at
   `AddIdentityUI`), the guards (`SpeakerDashboard.razor.cs:95`, `CatalogProductDetail.razor.cs:75`,
   `OrderDetail.razor.cs:129-132`, `HappeningNow.razor.cs:139`), `CatalogBrowse.razor.cs` (`:82-90`,
   `:99-125`, `:133-167`, `:169-181`, `RegisterOnPersisting` at `:135`), the Helpdesk host
   (`App.razor:23`, `:27`; `Program.cs:16-17`, `:84-85`), the gallery host (`GalleryHost.cs:53-54`,
   `:138-139`, `AddAdditionalAssemblies` at `:140`), and the cross-ADR quotes in ADR-022
   (`022-browser-session-cookie-auth.md:29-30`), ADR-028 (`028-dark-theme-mode.md:16-18`, `:43-48`,
   `:117`, `:143`) and ADR-051 (`051-client-auth-token-lifecycle.md:35-44`, `:57`).

## Revision (2026-11-23)
Re-verified against current source. The `InteractiveAuto` default, kept prerendering, the E2E pin and its
precedence, the list-page base's persist/restore and 5000 ms prerender bound, the four stated guard
reasons, the `[PersistentState]` pages and the Helpdesk and gallery `InteractiveServer`-only adoption are
unchanged; the static `/Error` exception, the persistence budget, the check-in pages' tap-to-post
write and the hand-rolled page count moved.

1. The Decision now scopes the single mode to interactively routed pages. The shared `/Error` page
   declares `[ExcludeFromInteractiveRouting]` (`MMCA.Common.UI.Web/Components/Pages/Error.razor:8`), and
   both web heads call `E2eRenderMode.Resolve(IConfiguration, HttpContext)`, which returns `null` (static
   SSR) when the request does not accept interactive routing (`E2eRenderMode.cs:60-66`; ADC
   `App.razor:81`, Store `App.razor:56`). ADC's property is named `PageRenderMode`. The framework
   gallery does not share the exception: it keeps the literal `InteractiveServer` and does not add the
   `MMCA.Common.UI.Web` assembly, so `/Error` is not routed there (`Gallery/Components/App.razor:21`,
   `:25`; `GalleryHost.cs:167-169`). The count of eight `@rendermode` attributes and the absence of any
   `[RenderModeInteractive*]` attribute are unchanged.
2. Helpdesk no longer pins a literal: its `PageRenderMode` returns `InteractiveServer` or `null` by the
   same interactive-routing test, without calling `E2eRenderMode` (`MMCA.Helpdesk.UI.Web/Components/App.razor:39-40`).
3. Grid persistence is budget-gated: the base persists through `TryPersistAsJsonWithinBudget` with the
   default `PrerenderStateBudget.MaxJsonBytes` of 14 KB per key and a page-wide running total of
   `MaxTotalJsonBytes` = 16 KB per `PersistentComponentState`, and persists nothing over either
   (`DataGridListPageBase.cs:247-252`, `PrerenderStateBudget.cs:30`, `:45`, `:71-75`, `:85-91`). The
   serialization trade-off now says so.
4. Store hand-rolls the persist pattern on three pages, not one: `CatalogBrowse.razor.cs:146`,
   `CatalogProductDetail.razor.cs:73` and `StoreHome.razor.cs:81`, all on the single-argument
   `RegisterOnPersisting` and all within the same budget. `CatalogProductDetail` left the doubled-reads
   skip list: it loads on both passes and takes the persisted snapshot (`CatalogProductDetail.razor.cs:102-114`).
5. The sponsor-visit and room check-in pages no longer post from `OnParametersSetAsync`: a new scan
   resets the page to its Confirm state with a fresh attempt key, and the write runs only when the
   attendee taps the button (`ConfirmAsync`; `SponsorVisit.razor.cs:67-82`, `:86`;
   `RoomCheckIn.razor.cs:75-92`, `:96`). The room guard keys on the room id and the check-in code
   (`RoomCheckIn.razor.cs:75-76`), so a rescan of the same room with a different code re-arms the Confirm
   state under a new key; the sponsor-visit guard stays id-only (`SponsorVisit.razor.cs:67`).
6. ADC also bounds its prerender events lookup with a 5-second `PrerenderLookupBudget`
   (`PrerenderLookupBudget.cs:17`, `EventFilteredListPageBase.cs:165`, `PublicSessionEventCatalog.cs:75`),
   so the bounded-fetch bullet and its trade-off no longer say the bound is list-page only.
7. The composed-call bullet names the UI rate limiter, the trusted-caller header and the antiforgery
   cookie policy in the registration order, and records that ADC passes `DevelopmentPipeline` only on its
   `net10.0` line (`MMCA.ADC.UI.Web/Program.cs:125-135`).
8. Anchors re-verified against current source: both `App.razor` files (ADC `:53`, `:57`, `:81`, `:85`;
   Store `:34`, `:38`, `:56`, `:60`), `Routes.razor:10-56`, `E2eRenderMode.cs` (`:9-13`, `:20`, `:26`,
   `:35-47`), `BlazorWebHostExtensions.cs` (`:32-39`, `:75`, `:82-158`, `:91-92`, `:93`, `:98-109`,
   `:175-176`, `:181`, `:185-213`, `:189-192`, `:225-243`), both host `Program.cs` files (ADC `:26`,
   `:54`, `:86-104`, `:162-165`; Store `:30`, `:54`, `:63-81`, `:94`, `:121-124`), `DataGridListPageBase.cs`
   (`:33`, `:109-112`, `:113`, `:227-230`, `:231-235`, `:237-243`, `:244-257`, `:257`, `:1023-1029`,
   `:1113`, `:1351-1358`, `:1427-1438`, `:1907`), the guards (`SpeakerDashboard.razor.cs:96`,
   `SessionLive.razor.cs:87`, `PresenterView.razor.cs:74`, `PublicSessionDetail.razor.cs:107`,
   `PublicSpeakerDetail.razor.cs:85`, `OrderDetail.razor.cs:157-160`, `HappeningNow.razor.cs:138`,
   `:144`, `ADCHome.razor.cs:146-151`), `PublicEventDetail.razor.cs` (`:88-93`, `:111`, `:121-123`,
   `:140-141`, `:153`), the WASM clients (ADC `:33-68`, `:86`; Store `:32-66`, `:78`), the layer target
   (`MMCA.Common.LayerEnforcement.targets:185-196`), `Error.razor` (`:19-20`, `:58`), `Extensions.cs`
   (`:476-480`, `:489-498`, `:513-520`), the AppHosts (ADC `Program.cs:406`, `:414`; Store
   `Program.cs:405`, `:410`), the workflows (ADC `e2e.yml:267-274`, `:282`; Store `e2e.yml:290`), the
   Helpdesk host (`Program.cs:17-18`, `:85-86`), the gallery host (`GalleryHost.cs:55-56`, `:167-169`),
   and the cross-ADR quotes in ADR-022 (`022-browser-session-cookie-auth.md:32-33`) and ADR-028
   (`028-dark-theme-mode.md:18-20`, `:46-49`, `:154`, `:178`).

## Revision (2026-12-06)
Re-verified against current source. The `InteractiveAuto` default, kept prerendering, the static
`/Error` exception, the E2E pin and its precedence, the list-page base's budgeted persist/restore and
5000 ms prerender bound, the four stated guard reasons, the `[PersistentState]` pages, the WASM client
mirroring and the Helpdesk and gallery `InteractiveServer`-only adoption are unchanged; only anchors
moved. The 2026-11-23 entry's anchors stand as recorded on that date.

1. Anchors re-verified against current source: the head `Program.cs` files (ADC `AddMmcaBlazorWebHost`
   `:27`, `ConfigureRazorComponents` `:55`, own registrations `:79-95`, the `#if NET11_0_OR_GREATER`
   pipeline block `:117-127`, `MapRazorComponents<App>()` chain `:154-157`; Store `:30`, `:54`, own
   registrations `:57-75`, `DevelopmentPipeline` `:88`, chain `:115-118`), the WASM clients (ADC and
   Store registrations `:32-62`, culture bootstrap `:69` in both), `DataGridListPageBase.cs` (`:33`,
   timeout comment `:124-127`, `PrerenderFetchTimeoutMs` `:128`, restore `:254-257` and `:258-262`,
   explicit-render-mode comment `:264-270`, `RegisterOnPersisting` `:271-284` with the budget guard
   `:274-280`, `TryPersistAsJsonWithinBudget` `:279` and `InteractiveAuto` `:284`, persisted-data reuse
   `:1158-1161`, `onCancelled: EmptyGridData` `:1246`, the cancellation catch `:1471-1484`,
   `CreateFetchCts` `:1560-1571`, `PersistedGridState` `:2067`), `AttendeeSearchPanel.razor.cs:18`,
   `PublicSessionEventCatalog.cs:82`, the guards (`SpeakerDashboard.razor.cs:100`,
   `SessionLive.razor.cs:89`, `HappeningNow.razor.cs:142`, `:148`, `ADCHome.razor.cs:147-152`,
   `SponsorVisit.razor.cs:64-84`, `:87`, `RoomCheckIn.razor.cs:69-94`, `:97`), the layer target
   (`MMCA.Common.LayerEnforcement.targets:208-221`), `Extensions.cs` (`:490-499`, `:514-521`), the ADC
   AppHost (`Program.cs:412`, `:420`), the Store workflow (`e2e.yml:298`), the Helpdesk host
   (`App.razor:25`, `:29`, `:41-42`; `Program.cs:31-32`, `:114-115`), the gallery host
   (`GalleryHost.cs:69-70`, `:180-182`), and the cross-ADR quotes in ADR-022
   (`022-browser-session-cookie-auth.md:35-36`), ADR-028 (`028-dark-theme-mode.md:19-21`, `:46-51`,
   `:160`, `:188`) and ADR-051 (`051-client-auth-token-lifecycle.md:48-56`, `:70`).

## Revision (2026-12-08)
Re-verified against current source. The `InteractiveAuto` default, kept prerendering, the static
`/Error` exception, the E2E pin and its precedence, the list-page base's budgeted persist/restore under
the same `grid:{TypeFullName}` key, its explicit `InteractiveAuto` persist callback and 5000 ms prerender
bound are unchanged; the server-side registration's description and the list-page base's anchors moved.
The 2026-12-06 entry's anchors stand as recorded on that date.

1. The registration bullet no longer writes the server call with empty parentheses: the composed call
   passes `AddInteractiveServerComponents` the circuit retention read by
   `BlazorCircuitLimitExtensions.RetentionFrom(configuration)` (`BlazorWebHostExtensions.cs:91-92`).
2. `DataGridListPageBase` is now a main file plus partials, so the persisted-data reuse, the empty-grid
   fallback, the cancellation catch and `CreateFetchCts` are cited in their partials
   (`DataGridListPageBase.PagedLoad.cs:142-159`, `DataGridListPageBase.PagedLoad.cs:233`,
   `DataGridListPageBase.Fetch.cs:149-163`, `DataGridListPageBase.Fetch.cs:238-249` with `CancelAfter`
   at `:245`).
3. Anchors re-verified against current source: `BlazorWebHostExtensions.cs` (pipeline order
   `:185-216`, from `UseCommonUiForwardedHeaders` through `MapStaticAssets` and
   `MapCommonServiceWorker`; `GetMmcaRazorComponentAssemblies` `:228-246`), `DataGridListPageBase.cs`
   (`PersistentComponentState` injection `:30`, timeout comment `:121-124`, `PrerenderFetchTimeoutMs`
   `:125`, restore comment `:251-254`, key and `TryTakeFromJson` `:255-259`, explicit-render-mode
   comment `:261-267`, `RegisterOnPersisting` `:268-281` with the budget guard `:271-277`,
   `TryPersistAsJsonWithinBudget` `:276` and `InteractiveAuto` `:281`, `PersistedGridState` `:343`,
   also in the serialization trade-off), and the ADR-022 quote (`022-browser-session-cookie-auth.md:38-39`).

## Revision (2026-12-18)
Re-verified against current source. The `InteractiveAuto` default, kept prerendering, the static
`/Error` exception, the E2E pin and its precedence, the code of the list-page base's budgeted
persist/restore and 5000 ms fetch bound, the inheritor counts and the Helpdesk and gallery
`InteractiveServer`-only adoption are unchanged; the composed call's contents, the reach of ADC's
prerender bound, what the list-page base does at prerender and the enforcement trade-off moved. The
2026-12-08 entry's anchors stand as recorded on that date.

1. The composed-call bullet names response compression: `AddMmcaBlazorWebHost` registers it between the
   antiforgery cookie policy and the CSP (`BlazorWebHostExtensions.cs:155-156`), and
   `UseMmcaBlazorWebPipeline` applies it only outside Development (`BlazorWebHostExtensions.cs:197-200`).
2. The bounded-fetch bullet and its trade-off: `SessionList` runs its speaker and room lookups through
   `PrerenderLookupBudget` as well (`SessionList.razor.cs:66-68`), while the public session catalog's
   speaker lookup is deliberately unbounded and is awaited once the events load
   (`PublicSessionEventCatalog.cs:84-88`, `:110`).
3. The list-page and bounded-fetch bullets, the Rationale and three trade-offs no longer say a list page
   fetches rows at prerender and hands them forward. The grid loads from `OnAfterRenderAsync`, which a
   static render never reaches (`DataGridListPageBase.cs:33-36`), so on every inheritor the persist callback
   has nothing to write and `PrerenderFetchTimeoutMs` has no fetch to bound. `PublicSpeakerList`, which has
   no `ServerData` grid, returns before its speaker fetch during prerender
   (`PublicSpeakerList.razor.cs:163-168`, `:178-189`).
4. The enforcement trade-off is narrowed from "nothing enforces the root render mode" to "no shared
   check": Store's `E2eRenderModeTests` asserts the `auto` marker on its booted host
   (`MMCA.Store.UI.Web.Tests/E2eRenderModeTests.cs:33-47`).
5. Anchors re-verified against current source: `BlazorWebHostExtensions.cs` (`:82-160`, `:179-180`,
   `:185`, `:189-231`, `:204-207`, `:243-261`), `PublicSessionEventCatalog.cs:89`,
   `ADCHome.razor.cs:128-138`, `HappeningNow.razor.cs` (`:129`, `:135`), the Helpdesk host
   (`Program.cs:32-33`, `:134-135`; `Tickets.razor:52-92`), and the cross-ADR quotes in ADR-022
   (`022-browser-session-cookie-auth.md:42-43`), ADR-028 (`028-dark-theme-mode.md:21-23`, `:48-53`,
   `:171`, `:199`) and ADR-051 (`051-client-auth-token-lifecycle.md:54-63`, `:76`).

## Revision (2026-12-24)
The render-mode decision is unchanged. Two page bases changed how a page ends or loads across the handover
from prerender to the interactive runtime.

1. **Admin detail pages share one script.** `EditableDetailPageBase<TRecord, TIdentifierType>`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/EditableDetailPageBase.cs:42`) loads the
   record by route id, opens the editor, saves, reads the saved record back and deletes. ADC's nine admin
   detail pages (activity, category, event, partner, question, room, session, speaker, sponsor) derive from
   it; no Store page does. A page supplies its fields, service, localizer and
   list route. Every call carries the page or load token, so a page dropped at the handover stops quietly.
   The base takes no `IsInteractive` guard, so each of these pages reads its record at prerender and again
   when interactive, as it did before. The statement that most detail pages skip the prerender fetch did
   not hold for them, and is corrected in place.
2. **A committed save is never reported as failed.** When the save succeeded but reading the record back
   failed, `CommittedWriteReload`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CommittedWriteReload.cs:16`) marks the page
   stale. The page leaves edit mode, says it saved, and reads the record again before the next edit, instead
   of posting an old row version. It moved from ADC into the framework.
3. **A list page's own cleanup runs.** `DataGridListPageBase` implements both disposal interfaces, and the
   renderer calls only `DisposeAsync`, which used to skip `Dispose(bool)`. It now calls it, once
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.Disposal.cs:6-15`). A
   list page that owns a disposable overrides `Dispose(bool)` and calls the base last, as ADC's
   `PublicSpeakerList` does
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Speakers/PublicSpeakerList.razor.cs:328-336`).

## Related
ADR-022 (reads the HttpOnly session cookie during the SSR prerender pass this decision keeps enabled),
ADR-027 (flows one culture through the SSR to Server to WASM sequence this decision establishes, and owns
the WASM-side culture bootstrap both clients run), ADR-028 (the theme faces the same three-phase agreement
problem and records the residual `InteractiveAuto` flash), ADR-051 (the client token lifecycle whose three
storage stories exist because of this split, and whose "the UI code above them never branches on render
mode" invariant this root-level choice makes possible), ADR-042 (the MAUI head, which hosts the same
components in a BlazorWebView and therefore sits outside the render-mode model entirely), ADR-146 (the
UI page bases, including the `CancellablePageBase` whose `PageToken` ends with the page instance).
