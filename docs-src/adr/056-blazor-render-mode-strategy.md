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
page; see Revision (2026-12-24). Revised 2027-01-01: recorded the framework's `PrerenderReadBudget`, the 5-second limit on a page read during the server
prerender, which replaces ADC's `PrerenderLookupBudget` and which Store's three catalog pages also use; set the
list-page inheritor count to twenty-one (Store's `OrdersToPack` joins); and named the gallery page that declares
its own render mode; see Revision (2027-01-01).

## Context
Both web applications are Blazor Web Apps: a static server-rendered (SSR) prerender pass produces the
first HTML, then an interactive runtime takes over, either a Blazor Server SignalR circuit or a
WebAssembly runtime downloaded into the browser. Which of those runtimes takes over, and whether the
prerender pass happens at all, is a per-application choice with consequences that reach into
authentication, localization, theming, data fetching, and the test suite.

Four accepted ADRs already reason about that transition and each treats it as **given context** rather
than deciding it: ADR-022 solves `[Authorize]` on fresh GETs by reading an HttpOnly cookie "during SSR
prerender" (`022-browser-session-cookie-auth.md`); ADR-027 states that its hard part is flowing one
culture decision through "a Blazor `InteractiveAuto` app (SSR prerender -> InteractiveServer circuit ->
InteractiveWebAssembly client)" (`027-multi-locale-i18n.md`); ADR-028 repeats the same three-phase
premise for the theme and records that "there is no free no-flash for InteractiveAuto"
(`028-dark-theme-mode.md`); ADR-051 builds the whole client token
lifecycle around three heads with three storage stories and ends with "the UI code above them never
branches on render mode" (`051-client-auth-token-lifecycle.md`). ADR-042 covers the MAUI head and never mentions render modes at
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
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Components/App.razor`, `App.razor`; `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Components/App.razor`), and `Routes`
  is the single framework-owned router shared by both apps
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Routes.razor`). **No page or component in either app
  declares its own `@rendermode`**: across the repos this ADR governs (MMCA.ADC, MMCA.Store,
  MMCA.Helpdesk, plus the MMCA.Common gallery) the only `@rendermode` attributes are those four, the
  two in each `InteractiveServer`-only host's `App.razor`, and one on a gallery test page, which declares the
  same `InteractiveServer` its host already applies
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Gallery/Pages/LayersGallery.razor`). No `[RenderModeInteractive*]` attribute exists anywhere.
  The workspace also carries local sample solutions that are `InteractiveServer`-only heads of the same
  shape; they are outside this ADR's scope and are not counted here.
- **The shared `/Error` page is the one static page.** It declares `[ExcludeFromInteractiveRouting]`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Components/Pages/Error.razor`), and the ADC,
  Store and Helpdesk root mode expressions return `null` (static SSR) for a request that does not accept
  interactive routing, so the page renders statically instead of being handed to an interactive router
  that does not know it (`E2eRenderMode.cs`; Helpdesk's own expression does the same, `MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Components/App.razor`). The framework
  gallery is the exception: it applies the literal `InteractiveServer` with no `null` branch and does
  not add the `MMCA.Common.UI.Web` assembly, so it does not route `/Error` at all
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Gallery/Components/App.razor`, `App.razor`, `MMCA.Common/Tests/Presentation/MMCA.Common.UI.Gallery/GalleryHost.cs`).
- **`InteractiveAuto` is the default for both web heads.** ADC's `App.razor` resolves a `PageRenderMode`
  property and Store's an `AppRenderMode` property through the framework's
  `E2eRenderMode.Resolve(IConfiguration, HttpContext)`, passing the cascading `HttpContext`
  (`MMCA.ADC/.../App.razor`; `MMCA.Store/.../App.razor`; `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/E2eRenderMode.cs`). That overload
  returns `null` when the request does not accept interactive routing and otherwise the configuration
  overload, which returns `InteractiveAuto` unless an E2E flag is set (`E2eRenderMode.cs`). Both
  hosts register both runtimes on both sides of the pipeline: `AddInteractiveServerComponents` inside
  the composed `AddMmcaBlazorWebHost` call, passed the circuit retention that
  `BlazorCircuitLimitExtensions.RetentionFrom(configuration)` reads
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`),
  `AddInteractiveWebAssemblyComponents()` passed by each head through that call's `ConfigureRazorComponents`
  callback (`BlazorWebHostExtensions.cs`; `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`), and `AddInteractiveServerRenderMode()` +
  `AddInteractiveWebAssemblyRenderMode()` on each head's own `MapRazorComponents<App>()` chain
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`; `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`).
- **The shared web-host registrations and pipeline are one composed call; render-mode registration stays
  per head.** `MMCA.Common.UI.Web` carries
  `AddMmcaBlazorWebHost` and `UseMmcaBlazorWebPipeline`
  (`BlazorWebHostExtensions.cs`). The first owns the registration
  order, from the configuration-source callback and Serilog through the server-side interactive
  components, bounded circuits and the UI rate limiter, MudBlazor, the shared UI services, the
  trusted-caller header, session-cookie authentication, the same-origin proxy, the antiforgery cookie
  policy, response compression and the CSP ahead of the security headers
  (`BlazorWebHostExtensions.cs`); the second owns the pipeline order, from forwarded headers
  through the static-asset and service-worker endpoints, with response compression applied only outside
  Development (`BlazorWebHostExtensions.cs`). Which render modes a
  head adds stays the head's own code or a head callback: the WebAssembly components arrive through
  `ConfigureRazorComponents`, WebAssembly debugging through `DevelopmentPipeline` (`BlazorWebHostExtensions.cs`; `MMCA.Store/.../Program.cs`; ADC passes it only on its `net10.0` line and none on `net11.0`, `MMCA.ADC/.../Program.cs`), and the head maps its own `MapRazorComponents<App>()` chain after
  the pipeline call, passing `GetMmcaRazorComponentAssemblies` as the additional assemblies
  (`BlazorWebHostExtensions.cs`). The type's summary
  records that split and that it keeps the package free of a WebAssembly server dependency
  (`BlazorWebHostExtensions.cs`). Both web heads adopt it (`MMCA.ADC/.../Program.cs`, `MMCA.Store/.../Program.cs`).
- **Prerendering stays enabled.** No host anywhere in the workspace passes `prerender: false` or
  constructs a render mode with prerendering disabled; every render mode in use is the stock static
  instance. Prerender is what ADR-022's SSR cookie scheme exists to serve, so it is kept and its cost is
  paid down elsewhere.
- **The shared list-page base carries a persist/restore path, which the static prerender does not reach.**
  `DataGridListPageBase<TDto>` injects `PersistentComponentState`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs`), restores a
  per-page-type key `grid:{TypeFullName}` in `OnInitialized` (`DataGridListPageBase.cs`), and
  registers a persist callback that hands forward the rows of the last successful paged load, if any
  (`DataGridListPageBase.cs`). The callback persists only within the framework's prerender
  state budget (`TryPersistAsJsonWithinBudget`, default `PrerenderStateBudget.MaxJsonBytes` = 14 KB; `DataGridListPageBase.cs`, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/PrerenderStateBudget.cs`), plus a
  page-wide running total, `MaxTotalJsonBytes` = 16 KB, across every key persisted through that method
  into one `PersistentComponentState`, so a key under 14 KB is still skipped when it would push the page
  past 16 KB, for example a catalog page and a grid beside it (`PrerenderStateBudget.cs`).
  Over either budget nothing is persisted and the first interactive load fetches
  (`DataGridListPageBase.cs`).
  When a snapshot exists, the first interactive `ServerData` call returns it and clears it instead of
  fetching (`DataGridListPageBase.PagedLoad.cs`). At prerender none exists: `MudDataGrid` fetches
  from `OnAfterRenderAsync`, which a static render never reaches (`DataGridListPageBase.cs`), and
  `ListPageShell` and the gated pages render no grid until the viewport has answered
  (`DataGridListPageBase.cs`, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Lists/ListPageShell.razor`). Only a paged
  grid load records the rows the callback persists (`DataGridListPageBase.PagedLoad.cs`, `DataGridListPageBase.cs`), so the prerendered HTML carries the loading state, nothing is
  persisted, and the first interactive load makes the only row fetch. The persist-then-restore round trip
  is exercised by bUnit tests that call the loader directly
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Pages/Common/Prerender/DataGridListPageBasePrerenderStateTests.cs`).
  The payload is a `PersistedGridState` record of items plus total
  (`DataGridListPageBase.cs`). As of 2027-01-01, **twenty-one
  concrete types inherit this base**, directly or through ADC's abstract `EventFilteredListPageBase` (thirteen in ADC, eight in Store), twenty of them routable list pages plus ADC's
  non-routable Engagement `AttendeeSearchPanel`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/CheckIns/AttendeeSearchPanel.razor.cs`),
  so the policy is written once and adopted by inheritance. The framework's own non-routable
  `UserAdminList<TUser>` inherits it too
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Administration/UserAdminList.razor`), and both
  apps' user list pages host that component
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/Pages/Users/UserList.razor`, `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.UI/Pages/Users/UserList/UserList.razor`), so
  the same policy reaches those two pages by composition. ADC's
  `PublicSpeakerList` renders no `ServerData` grid at all: it loads its cards through the base's
  `LoadMobileDataAsync`, and it skips that fetch during prerender explicitly, because the base's state
  write navigates, which throws there
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Speakers/PublicSpeakerList.razor.cs`, `PublicSpeakerList.razor.cs`).
- **The persist callback declares `InteractiveAuto` explicitly.** The base passes
  `RenderMode.InteractiveAuto` as the second argument to `RegisterOnPersisting`
  (`DataGridListPageBase.cs`) because a page that inherits its mode from
  `<Routes @rendermode="...">` declares none of its own, and the callback would otherwise fail render-mode
  inference during the static prerender pass; the reasoning is recorded inline
  (`DataGridListPageBase.cs`).
- **A page read during the server prerender has a time limit where the page opts in.** The framework's
  `PrerenderReadBudget`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/PrerenderReadBudget.cs`) is that limit.
  `RunAsync` runs one read and, when the caller passes `bounded` (`!RendererInfo.IsInteractive`), stops
  waiting after `Budget` (5 seconds) and returns a timeout failure instead of holding the response. A
  read the interactive render makes has no such limit; whether it reads again depends on the page, and
  Store's three pages do so only when the prerender persisted nothing they can take. Without the limit,
  the prerender waits for the API
  client's own timeout and the shared read retry, so an unreachable API can hold a first visit for a
  minute or more. Three kinds of page use it:
  - **ADC list pages, for their lookups:** the events lookup of every page on `EventFilteredListPageBase`
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/EventFilteredListPageBase.cs`), the events read of the public session catalog
    (`.../Pages/Public/Sessions/PublicSessionEventCatalog.cs`), and the speaker and room lookups of
    `SessionList` (`.../Pages/Sessions/SessionList.razor.cs`). The public session catalog's speaker lookup
    is deliberately outside it (`PublicSessionEventCatalog.cs`).
  - **ADC's speaker QR page, for the name beside the code:** the account name stands in when the read
    times out (`.../Pages/Speakers/SpeakerQr.razor.cs`).
  - **Store's shop pages, for their content:** `CatalogBrowse` (categories, products and best sellers),
    `CatalogProductDetail` (the product) and `StoreHome` (categories, the sale check and best sellers)
    (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/Pages/Catalog/CatalogBrowse.Prerender.razor.cs`, `CatalogBrowse.Filters.razor.cs`, `CatalogProductDetail.razor.cs`, `.../Pages/Home/StoreHome.razor.cs`).
    When the product list or the product times out, the page keeps its loading state rather than
    claiming there is nothing to show. A category lookup that times out on `CatalogBrowse` does the same,
    and the product read is then skipped and left to the interactive pass
    (`CatalogBrowse.razor.cs`, `OnParametersSetAsync`). `StoreHome` leaves out the part that timed out and persists its
    state only when every read succeeded, so the interactive pass loads it again.

  The list-page base has a separate bound of its own: `CreateFetchCts` links to the request token and, when
  `RendererInfo.IsInteractive` is false, cancels after `PrerenderFetchTimeoutMs` (5000 ms) (`DataGridListPageBase.cs`, `DataGridListPageBase.Fetch.cs`). On timeout the load returns an empty grid
  (`DataGridListPageBase.PagedLoad.cs`, `DataGridListPageBase.Fetch.cs`). That bound is a
  safeguard no list page exercises today, because none loads rows during the static prerender (previous
  bullets). A page that reads at prerender and uses neither bound has no prerender time limit. Among the
  detail pages those are ADC's three public ones and the admin pages on `EditableDetailPageBase`, both
  described below, and six admin pages that derive from `DetailPageBase` directly and load from
  `OnParametersSetAsync` with no `IsInteractive` guard: Store's `CategoryDetail`, `ProductDetail`,
  `CustomerDetail`, `UserDetail` and `InventoryItemDetail`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/Pages/Categories/CategoryDetail.razor.cs`, `.../Pages/Products/ProductDetail.razor.cs`, `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.UI/Pages/Customers/CustomerDetail.razor.cs`, `.../Pages/Users/UserDetail/UserDetail.razor.cs`, `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Inventory/InventoryItemDetail.razor.cs`)
  and ADC's `UserDetail`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/Pages/Users/UserDetail/UserDetail.razor.cs`).
- **The dashboards and several detail pages skip the prerender fetch entirely.** (The admin detail pages on
  `EditableDetailPageBase` do not, see the page-token bullet below, and neither do the six named above.) A
  `RendererInfo.IsInteractive` check in `OnParametersSetAsync` / `OnInitializedAsync` (an early return,
  or in `SpeakerDashboard` a ternary that returns a completed task) appears across both apps, with four
  different stated reasons. Most of them avoid the doubled reads under `InteractiveAuto`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerDashboard.razor.cs`, `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLive.razor.cs`, `.../Pages/SessionLive/PresenterView.razor.cs`; `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/ShoppingCarts/ShoppingCartDetail.razor.cs`).
  ADC's public session and speaker detail pages split the difference: the prerender branch fetches only
  the primary DTO and persists it (see the `[PersistentState]` bullet below), while the expensive
  lookups stay interactive-only
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionDetail.razor.cs`, `.../Pages/Public/Speakers/PublicSpeakerDetail.razor.cs`).
  Store's `OrderDetail` states the second reason: no auth token can be read at prerender time, so every
  authenticated call would 401 (`.../Pages/Orders/OrderDetail.razor.cs`). The third is that a write or
  a hub join must not run on a pass the interactive instance repeats: ADC's sponsor-visit and room check-in
  pages arm their write from `OnParametersSetAsync` behind a compound guard that also skips the scan they
  last armed (the sponsor id; the room id together with the check-in code). A new scan only resets the
  page to its Confirm state with a fresh attempt key, nothing is posted until the attendee taps the
  button (`ConfirmAsync`), and a re-render of the same scan changes nothing
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/CheckIns/Sponsors/SponsorVisit.razor.cs`, `SponsorVisit.razor.cs`, `.../Pages/CheckIns/Rooms/RoomCheckIn.razor.cs`, `RoomCheckIn.razor.cs`),
  and `HappeningNow` gates its SignalR join on the same
  flag, in `OnAfterRenderAsync` rather than an initialization method
  (`.../Pages/HappeningNow/HappeningNow.razor.cs`). The fourth is that an un-timed call to a cold or
  unreachable backend would block the prerender, and with it the page load and the post-login navigation:
  ADC's home page skips its event fetch and countdown timer at prerender for that reason
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Home/ADCHome.razor.cs`).
- **Three ADC public detail pages persist their prerendered DTO declaratively.** `PublicEventDetail`,
  `PublicSessionDetail` and `PublicSpeakerDetail` each carry a pair of .NET 10 `[PersistentState]`
  properties, the DTO plus the route id it was fetched for, which the interactive instance reads at most
  once and only for the same id
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Events/PublicEventDetail.razor.cs`, `.../Pages/Public/Sessions/PublicSessionDetail.razor.cs`, `.../Pages/Public/Speakers/PublicSpeakerDetail.razor.cs`). The session and speaker pages fill it
  from a dedicated prerender branch (`PublicSessionDetail.razor.cs`); the event page has no
  prerender branch, runs its full load on both passes, and writes the pair on every successful load so
  the interactive pass reuses the event instead of fetching it again (`PublicEventDetail.razor.cs`). The session and speaker fetches pass the page's `PageToken`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CancellablePageBase.cs`, `PublicSessionDetail.razor.cs`, `PublicSpeakerDetail.razor.cs`); the event fetch passes the
  per-load token its `BeginLoad` call issues (`PublicEventDetail.razor.cs`), which comes
  from a fresh `CancellationTokenSource` per load
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/LatestLoadGuard.cs`). None of the three
  applies a prerender timeout.
- **A page base's token ends with the page instance, render-mode handover included.**
  `CancellablePageBase` exposes `PageToken`, cancelled when the page is disposed, so a navigation away or
  an `InteractiveAuto` render-mode transition cancels the in-flight work instead of completing into a
  component that is gone (`CancellablePageBase.cs`). `DetailPageBase`
  and `CreatePageBase` derive from it (`DetailPageBase.cs`, `CreatePageBase.cs`); `CreatePageBase`
  passes it to its save (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs`),
  and the detail base states as a convention, which nothing enforces, that a derived page passes it to
  every awaited call outside its guarded load (`DetailPageBase.cs`). `EditableDetailPageBase`, the
  base for an admin page that edits one record inline, passes it to its own save, delete and re-read
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/EditableDetailPageBase.cs`) and starts its load from `OnParametersSetAsync` with no `IsInteractive` guard, so the
  record is read on both passes. A `DataGridListPageBase` page derives from neither: the renderer calls only
  its `DisposeAsync`, which runs the page's `Dispose(bool)` override first
  (`DataGridListPageBase.Disposal.cs`).
  The page bases themselves are ADR-146 (`146-ui-page-bases-and-list-shell.md`).
- **Three Store pages outside the grid family repeat the list-page pattern by hand.** `CatalogBrowse`
  persists its prerendered products, categories and filter tuple and rehydrates them when the interactive
  pass starts on the same filter combination; `CatalogProductDetail` loads on both passes and persists a
  `ProductStateSnapshot` the interactive pass takes instead of fetching the product again
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/Pages/Catalog/CatalogProductDetail.razor.cs`, `CatalogProductDetail.razor.cs`); and `StoreHome` persists its home state the same way. All three
  use the single-argument `RegisterOnPersisting` overload
  (`.../Pages/Catalog/CatalogBrowse.razor.cs`, `CatalogProductDetail.razor.cs`, `.../Pages/Home/StoreHome.razor.cs`) rather than the explicit-render-mode form the base needs, and
  all three persist through the same `TryPersistAsJsonWithinBudget` budget
  (`.../Pages/Catalog/CatalogBrowse.PrerenderState.razor.cs`, `CatalogProductDetail.razor.cs`, `StoreHome.razor.cs`). They are copies of the policy, not instances of it.
- **Because any page may run in either runtime, both runtimes register the same services.** Each WASM
  client `Program.cs` mirrors its server host's registrations (MudBlazor, `AddUIShared`, browser device
  capabilities, the auth trio, the same conditional per-module UI registrations), which on the server
  side come from the composed call plus the head's own module registrations
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/Program.cs` against
  `BlazorWebHostExtensions.cs` and `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`; `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web.Client/Program.cs` against
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`), and each client bootstraps its thread
  culture from the same cookie before running so hydration does not disagree with the prerender
  (`MMCA.ADC/.../MMCA.ADC.UI.Web.Client/Program.cs`, `MMCA.Store/.../MMCA.Store.UI.Web.Client/Program.cs`, ADR-027).
- **A build-time layer rule is what keeps the shared UI package runnable in the browser.**
  `MMCA.Common.UI` may not reference Domain, Application, Infrastructure or API, and the enforcement
  target says so in its failure text: "UI depends only on Shared for Blazor WASM compatibility"
  (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets`). Server-only components are
  hoisted out into `MMCA.Common.UI.Web` for exactly that reason, for example the shared `/Error` page,
  whose `HttpContext` cascading parameter cannot exist in the WASM-safe package
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Components/Pages/Error.razor`, `Error.razor`).
- **`InteractiveServer` is pinned only under E2E configuration flags, never in production or local dev.**
  The switch is the framework's `E2eRenderMode`: `Resolve` returns `InteractiveWebAssembly` when
  `E2E:ForceWebAssembly` is true, otherwise `InteractiveServer` when `E2E:ForceServer` is true, otherwise
  `InteractiveAuto`, so WebAssembly wins when both are set and the switch is inert when neither is
  (`E2eRenderMode.cs`). Both web heads call it from
  `App.razor` (`MMCA.ADC/.../App.razor`, `MMCA.Store/.../App.razor`), so both honor both keys. Those
  config keys are injected only through the AppHosts, and only when the matching environment variable is
  present: the shared `WithE2eForceWebAssembly` forwards `E2E__ForceWebAssembly` only when
  `E2E_FORCE_WASM` is true, and `WithE2eForceServer` forwards `E2E__ForceServer` only when
  `E2E_FORCE_SERVER` is true and `E2E_FORCE_WASM` is not, so the AppHost applies the same precedence
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs`, `Extensions.cs`).
  Both AppHosts call both extensions unconditionally
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, `Program.cs`; `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`). In CI only
  `E2E_FORCE_SERVER` is exported (`MMCA.ADC/.github/workflows/e2e.yml`, `MMCA.Store/.github/workflows/e2e.yml`); ADC's workflow deliberately does **not** set
  `E2E_FORCE_WASM` and records why (`MMCA.ADC/.github/workflows/e2e.yml`). The
  `WithE2eForceServer` summary records the reason for the pin: under `InteractiveAuto` the post-login second
  page load switches to the background-downloaded WASM runtime, whose boot on a shared 2-core CI runner
  exceeds every suite wait (`Extensions.cs`).
- **Adoption is not uniform: two hosts are `InteractiveServer`-only.** MMCA.Helpdesk applies a
  `PageRenderMode` property to `HeadOutlet` and `Routes` that returns `InteractiveServer`, or `null`
  for a request that does not accept interactive routing, without calling `E2eRenderMode`
  (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Components/App.razor`, `App.razor`), and registers only the server render mode
  (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs`, `Program.cs`). It has **no `.Client` project at
  all**, so `InteractiveAuto` is not available to it, and neither of its two ticket pages uses the shared
  list-page base: the list page renders a `MudTable` directly
  (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Components/Pages/TicketPages/Tickets.razor`) and the
  detail page is a plain MudBlazor form, so none of the persistence machinery above applies there. The framework's own component gallery is likewise
  `InteractiveServer`-only (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Gallery/Components/App.razor`, `App.razor`, `MMCA.Common/Tests/Presentation/MMCA.Common.UI.Gallery/GalleryHost.cs`, `GalleryHost.cs`). ADR-028
  already noted Helpdesk's status ("As an `InteractiveServer`-only host it has no WASM boundary", `028-dark-theme-mode.md`); this ADR makes it part of the record rather than an aside.

## Rationale
- **`InteractiveAuto` gets both halves without asking page authors to choose.** The first visit gets the
  Server circuit's immediate interactivity while the WASM bundle downloads in the background; return
  visits run client-side and stop consuming a server circuit. Because the mode is applied at the root
  router, no page has to opt in or know which runtime it is in, which is the same posture ADR-051 takes
  for tokens (`051-client-auth-token-lifecycle.md`).
- **Keeping prerender is not negotiable, so the double fetch had to be fixed instead.** Prerender is the
  entire reason ADR-022's SSR cookie scheme exists, and it is what makes public browse pages render
  without waiting on a runtime boot. Disabling it would have removed the duplicate fetch by removing the
  feature; persisting the prerender result keeps both.
- **Encoding the policy in a base class beats documenting it.** Every inheriting page gets the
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
  (`PublicEventDetail.razor.cs`). Persisting where skipping would do would
  only inflate the HTML.
- **The E2E pin is a runner concession, not a product decision.** Pinning `InteractiveServer` is confined
  to a config flag that only the AppHost sets and only CI exports, so the production and local-dev path
  is unchanged by it, and the flag's justification lives with the AppHost extension that forwards it and
  the workflow that exports it (`Extensions.cs`, `MMCA.ADC/.github/workflows/e2e.yml`).
  Because the selector is one framework type, both web heads that call it resolve the flags with the
  same precedence (`E2eRenderMode.cs`); Helpdesk does not call it and resolves `InteractiveServer`
  (or static SSR for a page excluded from interactive routing) in its own `App.razor`
  (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Components/App.razor`).

## Trade-offs
- **Everything shared has to run in both runtimes.** The WASM-compatibility layer rule
  (`MMCA.Common.LayerEnforcement.targets`) forbids the shared UI package from touching Domain,
  Application, Infrastructure or API, so anything server-only needs a second package
  (`MMCA.Common.UI.Web`) and an explicit `AddAdditionalAssemblies` entry in every app host (the
  component gallery adds only `MMCA.Common.UI`, `MMCA.Common/Tests/Presentation/MMCA.Common.UI.Gallery/GalleryHost.cs`).
- **Service registration is duplicated per head and can drift.** The WASM client registers MudBlazor,
  `AddUIShared`, capability and per-module services in its own `Program.cs`, while the server host takes
  the shared ones from the composed call (`BlazorWebHostExtensions.cs`) and the per-module ones from
  its own `Program.cs`; nothing checks that the two lists agree, so a service added to one and not the
  other fails only in the runtime that missed it.
- **The double-fetch fix is opt-in per page, not a framework guarantee.** A page that loads its rows through
  a `MudDataGrid` fetches them only once interactive. Any page that fetches from an initialization or
  parameter method runs that fetch on both passes, the lookups of a `DataGridListPageBase` page included,
  unless it does one of three things: hand-roll the pattern (Store's `CatalogBrowse`, `CatalogProductDetail` and
  `StoreHome`), declare `[PersistentState]` (the three
  ADC public detail pages) or take the `RendererInfo.IsInteractive` guard. A new
  page that does none of the three silently fetches twice on every load. No test or analyzer flags that.
- **The prerender time limit is opt-in per read.** Only a read wrapped in `PrerenderReadBudget.RunAsync`
  is bounded in practice, and no test or analyzer flags one that is not. The base's
  `PrerenderFetchTimeoutMs` covers a paged load that no list page makes during the static prerender
  (`DataGridListPageBase.cs`, `DataGridListPageBase.Fetch.cs`). ADC's
  public session catalog starts its speaker lookup with `CancellationToken.None` and awaits it once the
  events have loaded (`PublicSessionEventCatalog.cs`), so a slow speaker read can hold that
  list page's prerender. ADC's public detail pages pass their prerender fetch either the page's `PageToken` (`CancellablePageBase.cs`, `PublicSessionDetail.razor.cs`, `PublicSpeakerDetail.razor.cs`) or, on the event page, a
  per-load token (`PublicEventDetail.razor.cs`), and the `EditableDetailPageBase` admin pages are unbounded
  too, as are Store's five admin detail pages and ADC's `UserDetail` on `DetailPageBase`, so a cold or unreachable backend can hold their prerender, which is the hazard `ADCHome` skips its
  fetch to avoid.
- **A prerender that times out gives up its content.** When the limit runs out, the first HTML carries a
  loading state or a missing section instead of the data, and the interactive pass pays for a second read.
  That is the price of answering a first visit in seconds while the API is down.
- **Persisted prerender state inflates the HTML, up to a budget.** A page that persists what it loaded
  serializes it into the response so the interactive pass can reuse it, trading response size for one
  fewer API round-trip. The base's callback and Store's three pages do so only within the prerender state
  budget, both the 14 KB per key and the 16 KB page-wide total (`DataGridListPageBase.cs`, `PrerenderStateBudget.cs`); over either, nothing is persisted and the interactive pass fetches
  again. Grid pages pay neither cost at prerender, since they have no rows to persist there; the price is
  that their prerendered HTML shows a loading state instead of rows (`DataGridListPageBase.cs`).
- **The deploy-gating E2E suite measures a mode production does not run.** Because CI pins
  `InteractiveServer`, the chromium e2e-gate never exercises the `InteractiveAuto` transition it was pinned
  away from, so a regression specific to the WASM handover cannot be caught by that gate. The Core Web
  Vitals numbers carry the same caveat in their own remarks: they "reflect Server-mode
  prerender-then-hydrate under runner contention, not production's InteractiveAuto on real hardware"
  (`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/WebVitalsTests.cs`). The pseudo-localization
  suite likewise had to route its activation through the culture cookie because the pinned circuit reads
  cookies but not the original query string
  (`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/PseudoLocalizationTests.cs`).
- **No shared check enforces the root render mode.** Store pins its own head: a test boots the real host
  and asserts that `/login` carries only the `auto` component marker when neither E2E flag is set
  (`MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/E2eRenderModeTests.cs`), and it runs in CI
  (`MMCA.Store/MMCA.Store.CI.slnf`). The framework tests only the `E2eRenderMode` switch itself
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Web.Tests/Hosting/E2eRenderModeTests.cs`). ADC has
  no equivalent of Store's test and the shared architecture tests have no such rule, so a new host picks
  whatever it picks; Helpdesk and the gallery already differ (deliberately), and another host could differ
  by accident.
- **A first-paint flash remains for anything restored after hydration.** ADR-028's theme read runs in
  `OnAfterRenderAsync` and deliberately not during prerender, so `InteractiveAuto` still permits a brief
  wrong-theme paint (`028-dark-theme-mode.md`); the render-mode
  choice does not close that gap, it defines it.

## Revision (2026-10-01)
No decision or rationale changed. The prerender-skip guard bullet now lists four stated reasons rather than
three: `ADCHome` skips its prerender fetch because an un-timed call to a cold or unreachable backend would
block the prerender and the post-login navigation
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Home/ADCHome.razor.cs`), not to avoid
doubled reads, so it moved out of the doubled-reads list.

## Revision (2026-10-06)
- The Rationale's two-page-shapes bullet no longer says detail pages skip because they sit behind
  `[Authorize]` without a token: most skipping pages (several of them public) skip to avoid doubled
  reads, and only `OrderDetail` states the token reason (`OrderDetail.razor.cs`).
- The list-page bullet now records that the framework's own non-routable `UserAdminList<TUser>` also
  inherits `DataGridListPageBase` (`UserAdminList.razor`) and reaches both apps' user list pages by
  composition.
- The guard bullet now says `HappeningNow` gates its hub join in `OnAfterRenderAsync`
  (`HappeningNow.razor.cs`), and the trade-off on `AddAdditionalAssemblies` is scoped to the app
  hosts, since the gallery adds only `MMCA.Common.UI` (`GalleryHost.cs`).
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. No decision, rationale, count or adoption changed.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The render-mode decision, the persist/restore and bounded-prerender
behavior of the list-page base, the four stated guard reasons and the Helpdesk and gallery adoption are
unchanged; two descriptions of how the code does it moved.

1. The guard bullet: ADC's sponsor-visit and room check-in pages post from `OnParametersSetAsync`, not
   `OnInitializedAsync` (`OnInitialized` only builds breadcrumbs), and the guard is compound:
   `!RendererInfo.IsInteractive || SponsorId == _postedSponsorId` and
   `!RendererInfo.IsInteractive || RoomId == _postedRoomId`, so a re-render of the
   id last posted (the single `_postedSponsorId` / `_postedRoomId` field) posts nothing and each new
   scan posts once (`SponsorVisit.razor.cs`, `RoomCheckIn.razor.cs`).
2. The E2E bullet: the `E2E__ForceServer` injection and its `E2E_FORCE_SERVER` gate live in the shared
   `WithE2eForceServer` extension (`MMCA.Common.Aspire.Hosting/Extensions.cs`), which ADC calls
   with `unlessAlso: forceWasm` (`MMCA.ADC.AppHost/Program.cs`) and Store calls bare
   (`MMCA.Store.AppHost/Program.cs`); ADC still sets `E2E__ForceWebAssembly` itself
   (`MMCA.ADC.AppHost/Program.cs`).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The root render mode, the E2E pin, the list-page base's
persist/restore and bounded prerender fetch, the four stated guard reasons and the Helpdesk and gallery
adoption are unchanged; the detail-page side of the double-fetch fix moved.

1. The guard bullet: ADC's `PublicSessionDetail` and `PublicSpeakerDetail` no longer skip the prerender
   fetch. Their prerender branch fetches the primary DTO and persists it for the interactive instance
   (`PublicSessionDetail.razor.cs`; `PublicSpeakerDetail.razor.cs`), so they
   left the doubled-reads skip list. `SpeakerDashboard` checks the flag in a ternary
   (`SpeakerDashboard.razor.cs`), not an early return.
2. A new Decision bullet records the third mechanism: `[PersistentState]` property pairs on
   `PublicEventDetail` (`PublicEventDetail.razor.cs`, written on every successful load), `PublicSessionDetail` and `PublicSpeakerDetail`. `CatalogBrowse`
   remains the only hand-rolled `RegisterOnPersisting` caller outside the base
   (`CatalogBrowse.razor.cs`). The Rationale's "two mechanisms" bullet and the opt-in trade-off now
   name all of them.
3. A new trade-off and a sentence in the bounded-fetch bullet: the `PrerenderFetchTimeoutMs` bound is
   list-page only. The session and speaker prerender fetches pass the page's lifetime token
   (`DetailPageBase.cs`, `PublicSessionDetail.razor.cs`, `PublicSpeakerDetail.razor.cs`) and
   the event page a per-load `BeginLoad` token (`PublicEventDetail.razor.cs`; `LatestLoadGuard.cs`), none with a `CancelAfter`.
4. The ADR-027 quote now carries the arrows its source line uses, written as ASCII `->` in place of the
   source's Unicode arrow (`027-multi-locale-i18n.md`).
5. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The root render mode, the E2E pin (ADC's `E2E:ForceWebAssembly` still wins
over `E2E:ForceServer`), the list-page base, the four stated guard reasons, the `[PersistentState]` pages,
`CatalogBrowse`'s hand-rolled single-argument `RegisterOnPersisting`, and the Helpdesk and gallery
`InteractiveServer`-only adoption are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The `InteractiveAuto` default, kept prerendering, the E2E pin and its
precedence, the list-page base's persist/restore and 5000 ms prerender bound, the four stated guard
reasons, the `[PersistentState]` pages and the Helpdesk and gallery `InteractiveServer`-only adoption are
unchanged; the static `/Error` exception, the persistence budget, the check-in pages' tap-to-post
write and the hand-rolled page count moved.

1. The Decision now scopes the single mode to interactively routed pages. The shared `/Error` page
   declares `[ExcludeFromInteractiveRouting]` (`MMCA.Common.UI.Web/Components/Pages/Error.razor`), and
   both web heads call `E2eRenderMode.Resolve(IConfiguration, HttpContext)`, which returns `null` (static
   SSR) when the request does not accept interactive routing (`E2eRenderMode.cs`; ADC
   `App.razor`, Store `App.razor`). ADC's property is named `PageRenderMode`. The framework
   gallery does not share the exception: it keeps the literal `InteractiveServer` and does not add the
   `MMCA.Common.UI.Web` assembly, so `/Error` is not routed there (`Gallery/Components/App.razor`; `GalleryHost.cs`). The count of eight `@rendermode` attributes and the absence of any
   `[RenderModeInteractive*]` attribute are unchanged.
2. Helpdesk no longer pins a literal: its `PageRenderMode` returns `InteractiveServer` or `null` by the
   same interactive-routing test, without calling `E2eRenderMode` (`MMCA.Helpdesk.UI.Web/Components/App.razor`).
3. Grid persistence is budget-gated: the base persists through `TryPersistAsJsonWithinBudget` with the
   default `PrerenderStateBudget.MaxJsonBytes` of 14 KB per key and a page-wide running total of
   `MaxTotalJsonBytes` = 16 KB per `PersistentComponentState`, and persists nothing over either
   (`DataGridListPageBase.cs`, `PrerenderStateBudget.cs`). The
   serialization trade-off now says so.
4. Store hand-rolls the persist pattern on three pages, not one: `CatalogBrowse.razor.cs`,
   `CatalogProductDetail.razor.cs` and `StoreHome.razor.cs`, all on the single-argument
   `RegisterOnPersisting` and all within the same budget. `CatalogProductDetail` left the doubled-reads
   skip list: it loads on both passes and takes the persisted snapshot (`CatalogProductDetail.razor.cs`).
5. The sponsor-visit and room check-in pages no longer post from `OnParametersSetAsync`: a new scan
   resets the page to its Confirm state with a fresh attempt key, and the write runs only when the
   attendee taps the button (`ConfirmAsync`; `SponsorVisit.razor.cs`; `RoomCheckIn.razor.cs`). The room guard keys on the room id and the check-in code
   (`RoomCheckIn.razor.cs`), so a rescan of the same room with a different code re-arms the Confirm
   state under a new key; the sponsor-visit guard stays id-only (`SponsorVisit.razor.cs`).
6. ADC also bounds its prerender events lookup with a 5-second `PrerenderLookupBudget`
   (`PrerenderLookupBudget.cs`, `EventFilteredListPageBase.cs`, `PublicSessionEventCatalog.cs`),
   so the bounded-fetch bullet and its trade-off no longer say the bound is list-page only.
7. The composed-call bullet names the UI rate limiter, the trusted-caller header and the antiforgery
   cookie policy in the registration order, and records that ADC passes `DevelopmentPipeline` only on its
   `net10.0` line (`MMCA.ADC.UI.Web/Program.cs`).
8. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The `InteractiveAuto` default, kept prerendering, the static `/Error`
exception, the E2E pin and its precedence, the list-page base's budgeted persist/restore and 5000 ms prerender
bound, the four stated guard reasons, the `[PersistentState]` pages, the WASM client mirroring and the
Helpdesk and gallery `InteractiveServer`-only adoption are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The `InteractiveAuto` default, kept prerendering, the static `/Error`
exception, the E2E pin and its precedence, the list-page base's budgeted persist/restore under the same
`grid:{TypeFullName}` key, its explicit `InteractiveAuto` persist callback and 5000 ms prerender bound are
unchanged; the server-side registration's description moved.

1. The registration bullet no longer writes the server call with empty parentheses: the composed call
   passes `AddInteractiveServerComponents` the circuit retention read by
   `BlazorCircuitLimitExtensions.RetentionFrom(configuration)` (`BlazorWebHostExtensions.cs`).
2. `DataGridListPageBase` is now a main file plus partials, so the persisted-data reuse, the empty-grid
   fallback, the cancellation catch and `CreateFetchCts` are cited in their partials
   (`DataGridListPageBase.PagedLoad.cs`, `DataGridListPageBase.Fetch.cs`, `DataGridListPageBase.Fetch.cs` with `CancelAfter`).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The `InteractiveAuto` default, kept prerendering, the static `/Error`
exception, the E2E pin and its precedence, the code of the list-page base's budgeted persist/restore and 5000
ms fetch bound, the inheritor counts and the Helpdesk and gallery `InteractiveServer`-only adoption are
unchanged; the composed call's contents, the reach of ADC's prerender bound, what the list-page base does at
prerender and the enforcement trade-off moved.

1. The composed-call bullet names response compression: `AddMmcaBlazorWebHost` registers it between the
   antiforgery cookie policy and the CSP (`BlazorWebHostExtensions.cs`), and
   `UseMmcaBlazorWebPipeline` applies it only outside Development (`BlazorWebHostExtensions.cs`).
2. The bounded-fetch bullet and its trade-off: `SessionList` runs its speaker and room lookups through
   `PrerenderLookupBudget` as well (`SessionList.razor.cs`), while the public session catalog's
   speaker lookup is deliberately unbounded and is awaited once the events load
   (`PublicSessionEventCatalog.cs`).
3. The list-page and bounded-fetch bullets, the Rationale and three trade-offs no longer say a list page
   fetches rows at prerender and hands them forward. The grid loads from `OnAfterRenderAsync`, which a
   static render never reaches (`DataGridListPageBase.cs`), so on every inheritor the persist callback
   has nothing to write and `PrerenderFetchTimeoutMs` has no fetch to bound. `PublicSpeakerList`, which has
   no `ServerData` grid, returns before its speaker fetch during prerender
   (`PublicSpeakerList.razor.cs`).
4. The enforcement trade-off is narrowed from "nothing enforces the root render mode" to "no shared
   check": Store's `E2eRenderModeTests` asserts the `auto` marker on its booted host
   (`MMCA.Store.UI.Web.Tests/E2eRenderModeTests.cs`).
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)
The render-mode decision is unchanged. Two page bases changed how a page ends or loads across the handover
from prerender to the interactive runtime.

1. **Admin detail pages share one script.** `EditableDetailPageBase<TRecord, TIdentifierType>`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/EditableDetailPageBase.cs`) loads the
   record by route id, opens the editor, saves, reads the saved record back and deletes. ADC's nine admin
   detail pages (activity, category, event, partner, question, room, session, speaker, sponsor) derive from
   it; no Store page does. A page supplies its fields, service, localizer and
   list route. Every call carries the page or load token, so a page dropped at the handover stops quietly.
   The base takes no `IsInteractive` guard, so each of these pages reads its record at prerender and again
   when interactive, as it did before. The statement that most detail pages skip the prerender fetch did
   not hold for them, and is corrected in place.
2. **A committed save is never reported as failed.** When the save succeeded but reading the record back
   failed, `CommittedWriteReload`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CommittedWriteReload.cs`) marks the page
   stale. The page leaves edit mode, says it saved, and reads the record again before the next edit, instead
   of posting an old row version. It moved from ADC into the framework.
3. **A list page's own cleanup runs.** `DataGridListPageBase` implements both disposal interfaces, and the
   renderer calls only `DisposeAsync`, which used to skip `Dispose(bool)`. It now calls it, once
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.Disposal.cs`). A
   list page that owns a disposable overrides `Dispose(bool)` and calls the base last, as ADC's
   `PublicSpeakerList` does
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Speakers/PublicSpeakerList.razor.cs`).

## Revision (2027-01-01)
Re-verified against current source. The `InteractiveAuto` default, kept prerendering, the static `/Error`
exception, the E2E pin and its precedence, the list-page base's persist/restore and the
`[PersistentState]` pages are unchanged; the prerender time limit, the inheritor count and the list of
`@rendermode` attributes moved.

1. **The prerender time limit is a framework type.** `PrerenderReadBudget`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/PrerenderReadBudget.cs`) limits a page
   read to 5 seconds while the server prerenders, and a read the interactive render makes has no
   such limit. It replaces ADC's own `PrerenderLookupBudget`, which no longer exists. ADC uses it for the
   lookups of its event-filtered list pages, for the events read of its public session catalog (not its
   speaker lookup) and for the name on `SpeakerQr`; Store uses it on `CatalogBrowse`,
   `CatalogProductDetail` and `StoreHome`, which read again when interactive only if the prerender
   persisted nothing they can take. The statements that only ADC lookups are bounded and that no
   detail-page fetch is bounded are corrected in place: the detail pages that read at prerender with no
   limit are ADC's three public ones, those on `EditableDetailPageBase`, Store's five admin detail pages
   on `DetailPageBase` and ADC's `UserDetail`. A new trade-off records what a timed-out prerender costs.
2. **Twenty-one concrete types inherit `DataGridListPageBase`.** Store's packing list, `OrdersToPack`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Packing/OrdersToPack.razor.cs`), is the
   eighth in Store and the twentieth routable one. The Rationale no longer repeats the count.
3. **One gallery page declares its own render mode.** `LayersGallery`
   (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Gallery/Pages/LayersGallery.razor`) carries
   `@rendermode InteractiveServer`, the mode its host already applies. No page in ADC, Store or Helpdesk
   declares one.
4. The persist/restore tests are cited at their current folder, `Pages/Common/Prerender/`
   (`DataGridListPageBasePrerenderStateTests.cs`).

## Related
ADR-022 (reads the HttpOnly session cookie during the SSR prerender pass this decision keeps enabled),
ADR-027 (flows one culture through the SSR to Server to WASM sequence this decision establishes, and owns
the WASM-side culture bootstrap both clients run), ADR-028 (the theme faces the same three-phase agreement
problem and records the residual `InteractiveAuto` flash), ADR-051 (the client token lifecycle whose three
storage stories exist because of this split, and whose "the UI code above them never branches on render
mode" invariant this root-level choice makes possible), ADR-042 (the MAUI head, which hosts the same
components in a BlazorWebView and therefore sits outside the render-mode model entirely), ADR-146 (the
UI page bases, including the `CancellablePageBase` whose `PageToken` ends with the page instance).
