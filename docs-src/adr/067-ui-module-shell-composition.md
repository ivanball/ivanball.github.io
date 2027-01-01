# ADR-067: Shared Blazor Application Shell and IUIModule Composition

## Status
Accepted (2026-08-07). Revised 2026-08-29: records the component-vendor choice (MudBlazor) that the
Context already scoped to this ADR, and the `IToastService` / `IAppDialogService` facades that keep
the vendor out of call sites. Revised 2026-08-31: records that the two facade registrations live in
their own `AddCommonUiFacades()` call, shared by `AddUIShared` and the shipped bUnit base. Revised
2026-09-19: records the third `NavItem` visibility gate, `RequiredPermission`, which the nav menu
filters on alongside `RequiredRole` and `RequiredClaim`. Revised 2026-09-25 (re-anchored the two
Blazor Web hosts' `MapRazorComponents` citations, which have moved, and named the ADC-only
`.Distinct()` in the double-wiring trade-off). Revised 2026-10-01 (re-anchored moved citations and
recorded the `Layout:HideNotificationPagesWhenUnregistered` opt-in). Revised 2026-10-06: records the
fifth contract member, `ContentHeaderComponentTypes`, as a third component extension point, and the
shell pages the route list omitted. Revised 2026-10-07: records that the delete confirmation bypasses
`IAppDialogService` (the `DeleteConfirmation` component injects MudBlazor's `IDialogService`
directly), scopes the facades to toasts and confirmation, and re-anchors the ADC Web host's assembly
wiring. Revised 2026-10-21: records that `AddCommonUiFacades()` also registers
`IPendingToastService` and is called directly by the Helpdesk Web head, names permission gating in
the nav-trimming rationale, and refreshes anchors that moved. Revised 2026-10-26: anchors refreshed
after both Blazor Web hosts gained an anonymous `MapStaticAssets()` call ahead of their assembly
wiring, and after `ResultUiExtensions.NotifyOnFailure` moved. Revised 2026-10-27: records the
`PublicAppBarComponentTypes` member added in MMCA.Common v1.265.0, an app bar slot rendered for every
visitor while `AppBarComponentTypes` stay signed-in only, lists the two contract members the Decision
had not named (`FooterComponentTypes`, `NotFoundContentType`), and re-anchors the `IUIModule`,
`MainLayout` and `NavMenu` citations. Revised 2026-10-28: anchors refreshed after both Blazor Web
hosts gained a `MapCommonServiceWorker()` call ahead of their assembly wiring. Revised 2026-11-04: records the `NavGroups` contract member and `NavItem.Order`, which let a
module describe a nav group (icon, initially expanded, order) by key and order its items. Revised
2026-11-23: records the ninth contract member (`NavGroups`) in the member count, the framework's
`TwoFactorUIModule` adopter and its page gate, the shared `GetMmcaRazorComponentAssemblies` helper
that replaced the per-host assembly wiring, declared nav ordering in the Trade-offs, the Store MAUI
module's device settings page, and anchors that moved. Revised 2026-12-06: records that the delete
confirmation now goes through `IAppDialogService` (a third `ConfirmAsync` overload carries its test
id), that `AddUIModule` runs the framework's own assembly scan rather than Scrutor, the fifth ADC and
fourth Store MAUI layout components, and anchors that moved. Revised 2026-12-08: names the omitted
component contributions of ADC Identity and Engagement and the notification module, Store Catalog's
`NotFoundContentType`, words the inline-dialog example by its explicit `Visible` binding, and
refreshes anchors that moved. Revised 2026-12-18: names the page-permission policy scan as a third
framework reader of the registered modules' `Assembly` property, records that a page layout which
replaces `MainLayout` must render the modules' layout components itself, and refreshes anchors that
moved. Revised 2027-01-01: records that the Helpdesk Web head now calls
`AddUIShared` for sign-in and registers `NotificationUIModule` while still not composing its shell from
`IUIModule`, and that modules with extra services use `AddUIModule` too.

Amended 2026-11-17 (MMCA.Common v1.301.0): the notification-page gate is unconditional (a host that
registers no `NotificationUIModule` answers the notification routes with the not-found page, and the
`Layout:HideNotificationPagesWhenUnregistered` and `Layout:ClearToastsOnNavigation` flags are
removed), `IAppDialogService.ConfirmAsync` opens the Cancel-first `ConfirmationDialog` and gains a
`destructive` overload, and `MainLayout` wraps the page body in an `ErrorBoundary` recovered on
navigation. See the Revision (2026-11-17) at the end.

## Context
ADR-059 decided how a module plugs into the **server**: an `IModule` implementation is discovered by
reflection, registered in topological order, and a host composes an application out of those modules
without knowing any of them by name. The presentation layer needed the same property, and for a while
did not have it: every Blazor head owned its own `App`/`Routes`/layout/nav markup, so adding a module
meant editing the host (a new nav link, a new assembly in the router, a new drawer in the layout), and
two apps built on the same framework drifted apart in shell behavior even where they agreed.

The framework already ships the whole shell as a package (`MMCA.Common.UI`): the router, the main
layout, the nav menu, and the pages every app has anyway (sign in, register, home, 404, 403, plus the
notification surfaces). What was missing was a contract letting a module contribute **into** that
shell instead of a host wiring it in by hand.

This is a UI-layer concern that neither existing ADR covers. ADR-059 stops at the server-side module
contract; ADR-056 decides which render mode the web heads run in, not who supplies the components
being rendered.

## Decision
Ship the application shell in the framework package and let each module plug into it by implementing
`IUIModule`, resolved from DI as `IEnumerable<IUIModule>`.

- **The contract is nine members, seven of them defaulted.** `NavItems`, `NavGroups`, `Assembly`,
  `AppBarComponentTypes`, `PublicAppBarComponentTypes`, `LayoutComponentTypes`,
  `ContentHeaderComponentTypes`, `FooterComponentTypes` and `NotFoundContentType`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Interfaces/IUIModule.cs`);
  `NavGroups` and the five component lists default to `[]` and `NotFoundContentType` to `null`, so a
  module that only contributes pages and navigation is two properties.
  A `NavItem` is a record of title, href, icon and a required `TitleResource` that makes the title
  and group resource keys, followed by three optional visibility gates (`RequiredRole`,
  `RequiredClaim`, `RequiredPermission`), a `NavSection` and an optional collapsible `Group`
  (`MMCA.Common.UI/Common/NavItem.cs`, ADR-027). The resource type
  is positional rather than optional so a nav entry cannot be declared with a literal title.
  `RequiredPermission` is matched against the principal's permission claims
  (`AuthClaimTypes.Permission`, compared ordinally, `MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`),
  so an entry states the capability it needs rather than the role a given host grants it through.
- **The router discovers module pages at runtime from the registrations.** `Routes.razor` injects
  `IEnumerable<IUIModule>` (`MMCA.Common.UI/Routes.razor`) and hands
  `UIModules.Select(m => m.Assembly)` to the `Router`'s `AdditionalAssemblies`, with `AppAssembly`
  pinned to the shell's own assembly and `NotFoundPage` to the shipped 404 page. Nothing in
  the shell names a module.
- **The shell ships the routable pages every app needs.** Home `/` (`MMCA.Common.UI/Pages/Home.razor`),
  Login `/login` and Register `/register` (`Pages/Auth/Login.razor`, `Pages/Auth/Register.razor`),
  the OAuth return page `/auth/oauth-complete` (`Pages/Auth/OAuthComplete.razor`), the sign-in link
  page `/auth/sign-in-link` (`Pages/Auth/SignInLinks/SignInLink.razor`), `/not-found`
  (`Pages/NotFound.razor`), `/forbidden` (`Pages/Forbidden.razor`), the account-recovery and
  session pages `/confirm-email`, `/forgot-password`, `/reset-password` and `/profile/sessions`
  (`Pages/Auth/ConfirmEmail.razor`, `ForgotPassword.razor`, `ResetPassword.razor`, `Sessions.razor`), the two-factor account page `/profile/two-factor`
  (`Pages/Auth/TwoFactor/TwoFactorAccount.razor`), and the notification surfaces `/notifications`,
  `/notifications/inbox` (plus `/notifications/inbox/{Id:int}`), `/notifications/send`
  (`Pages/Notifications/NotificationList.razor`, `NotificationInbox.razor`, `NotificationSend.razor`).
  A host that registers no `NotificationUIModule` (it never called `AddNotificationUI()`) gets the
  not-found page on those routes instead, with no flag to set: the router asks
  `NotificationPageGate.Hides` and `TwoFactorPageGate.Hides` before `AuthorizeRouteView` runs
  (`MMCA.Common.UI/Routes.razor`), and the notification gate matches the three notification
  page types whenever no registered module is a `NotificationUIModule`
  (`MMCA.Common.UI/Notifications/NotificationPageGate.cs`). The two-factor gate
  does the same for its one page, `TwoFactorAccount`, whenever no registered module is a
  `TwoFactorUIModule` (a host that never called `AddTwoFactorUI()`, `MMCA.Common.UI/TwoFactor/TwoFactorPageGate.cs`). On a server render either answer
  carries a 404 status (`Routes.razor`).
- **Unauthenticated and unauthorized both resolve inside the shell.** `AuthorizeRouteView` sends an
  anonymous visitor through `RedirectToLogin` and an authenticated-but-unauthorized one to the
  dedicated `Forbidden` page rather than a bare alert (`Routes.razor`, `RedirectToLogin`, `Forbidden`).
- **The nav menu is assembled from the registrations, trimmed per user.** `NavMenu` injects the same
  enumeration (`MMCA.Common.UI/Layout/NavMenu.razor`), flattens every module's `NavItems`, drops
  items whose `RequiredRole`, `RequiredClaim` or `RequiredPermission` the current principal does not
  carry (the three filters compose, each skipped when its property is null, `MMCA.Common.UI/Layout/NavMenu.razor.cs`), and splits the remainder into the General, My
  Account and Administration sections.
- **Five component extension points render module-supplied types.** `MainLayout` reads the five
  component lists off the registrations (`MMCA.Common.UI/Layout/MainLayout.razor`) and renders
  them through `DynamicComponent`. The top app bar has two slots that differ only in who sees them:
  `PublicAppBarComponentTypes` render for every visitor, signed in or not, ahead of the culture and
  theme controls, and `AppBarComponentTypes` render inside `AuthorizeView` for a signed-in
  user only; the mobile quick-actions row repeats both in the same
  order and with the same gate (`NavMenu.razor`). Content headers render inside the
  main landmark directly above the page body (`MainLayout.razor`), footer components inside the
  page's one `contentinfo` footer, and layout components at the root of the layout, so a module can add a search box or an icon with a badge, a banner above the page, its
  own footer links, or a drawer without touching the layout. The not-found page renders the first
  registered `NotFoundContentType` in place of its default content
  (`MMCA.Common.UI/Pages/NotFound.razor`).
- **The layout contains a failing page and clears stale toasts.** `MainLayout` renders the page body
  inside an `ErrorBoundary` (`MMCA.Common.UI/Layout/MainLayout.razor`), so a page that throws
  while rendering shows a page-error state with a Retry button in its place instead of
  ending the whole circuit. The router keeps the layout instance across navigations, so the layout
  subscribes to `LocationChanged` and recovers the boundary on every navigation, giving the next page a fresh attempt. The layout also always renders
  `StaleToastSweeper`, which removes toasts left over from the page being left; no
  setting turns it on or off.
- **Registration is one call.** `AddUIModule<TModule>()` runs the framework's own assembly scan
  (`services.AddAssignableTypes(...)`, linked into MMCA.Common.UI from
  `MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`) for the module's entity
  services and then registers the descriptor as a singleton `IUIModule`
  (`MMCA.Common.UI/DependencyInjection.cs`). A module with extra services makes the same call and adds
  them after it (`AddSalesUI()` in
  `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/DependencyInjection.cs`, `AddConferenceUI()` in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`). The scan is
  optional: a module that registers its services explicitly can register the descriptor alone with
  `AddSingleton<IUIModule, TModule>()`, as `AddNotificationUI()`
  (`MMCA.Common.UI/Notifications/DependencyInjection.cs`) and `AddEngagementUI()`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/DependencyInjection.cs`) do. `AddTwoFactorUI()`
  registers its descriptor with `TryAddEnumerable(ServiceDescriptor.Singleton<IUIModule,
  TwoFactorUIModule>())`, so a host that calls it from two places registers the module once
  (`MMCA.Common.UI/TwoFactor/DependencyInjection.cs`).
- **MudBlazor is the single component vendor, and the framework's own contracts sit in front of it.**
  The shell, its pages and every module UI render MudBlazor components; nothing here mixes in a second
  component library. For toasts and yes/no confirmation a framework contract stands in front of the
  vendor (other vendor types, such as the `MudDataGrid<TDto>` a list page exposes through
  `DataGridListPageBase.GridRef`, are referenced directly:
  `MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs`): `IToastService` and `IAppDialogService`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Interfaces/IToastService.cs`,
  `IAppDialogService.cs`, namespace `MMCA.Common.UI.Common.Interfaces`). `IToastService` carries the
  five severities every component library exposes and is fire-and-forget by design (during SSR
  pre-render there is no toast host, so the call is a silent no-op); `IAppDialogService` is
  `ConfirmAsync` in three overloads, the second adding a `destructive` flag that draws the confirming
  button in the error color for a delete, a lock or a sign-out, the third also taking the confirming
  button's test id (`MMCA.Common.UI/Common/Interfaces/IAppDialogService.cs`).
  Dismissing the prompt counts as declining, so a caller only ever branches on `true`. Every overload
  ends in `ConfirmationDialog`: the four-argument one delegates to the destructive overload as the
  non-destructive case, and the other two open the dialog
  (`MMCA.Common.UI/Services/MudAppDialogService.cs`), which renders
  Cancel first and focused, so a stray Enter declines, and answers Escape and a backdrop dismissal as
  Cancel (`MMCA.Common.UI/Components/Forms/ConfirmationDialog.razor`).
  Both facades are registered by one extracted call, `AddCommonUiFacades()`, which
  TryAdd-registers `MudToastService` and `MudAppDialogService` over MudBlazor's `ISnackbar` and
  `IDialogService` (`MMCA.Common.UI/DependencyInjection.cs`, the two). The
  same call also TryAdd-registers `IPendingToastService`, a toast parked in `sessionStorage`
  that survives a `forceLoad` navigation; its implementation names no vendor type (it wraps
  `IJSRuntime`, `MMCA.Common.UI/Services/PendingToastService.cs`), and the layout's
  `PendingToastHost` (`MainLayout.razor`) shows it through `IToastService`
  (`MMCA.Common.UI/Components/Notifications/PendingToastHost.razor`). `AddUIShared` calls it
  (`DependencyInjection.cs`), the Helpdesk Web head calls it directly
  (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs`), and so does the shipped bUnit base
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs`),
  so a component test resolves the contracts without pulling in the rest of the shared-UI surface.
  The framework helpers that raise a toast take the toast facade
  (`MMCA.Common.UI/Common/ResultUiExtensions.cs`, `ListPageActions.DeleteWithConfirmationAsync` at `MMCA.Common.UI/Pages/Common/ListPageActions.cs`, its toast parameter).
  The delete confirmation goes through the facade too: `DeleteWithConfirmationAsync` asks its
  question through the `DeleteConfirmation` component it is handed (`ListPageActions.cs`),
  and that component injects `IAppDialogService`
  (`MMCA.Common.UI/Components/Forms/DeleteConfirmation.razor`) and calls the test-id overload,
  destructive and with its own `confirm-delete` test id, so a delete prompt and any
  other confirmation have one shape and one service
  (`MMCA.Common.UI/Common/Interfaces/IAppDialogService.cs`). Richer,
  entity-specific dialogs are inline, visibility-bound `MudDialog` components whose containing panel
  owns the open state, rather than either service: for example the panel binds `ShipOrderDialog`
  with `@bind-Visible`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Orders/OrderSummaryPanel.razor`)
  and the dialog forwards it to the `MudDialog`'s `Visible` / `VisibleChanged`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Orders/ShipOrderDialog.razor`).

- **Blazor Web heads feed the same enumeration to the endpoint side.** Both hosts pass
  `app.GetMmcaRazorComponentAssemblies(clientAssembly)` to `MapRazorComponents<App>()`'s
  `AddAdditionalAssemblies` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`; `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`). The framework helper
  concatenates MMCA.Common.UI, MMCA.Common.UI.Web and the head's client assembly with the assembly of
  every registered `IUIModule` and removes duplicates, first occurrence kept
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`, the module `.Concat`, `.Distinct()`), so the router's view and the endpoint's view of the routable assemblies
  come from one source.

Adoption today is every module UI in both apps plus the framework's own and its test host: ADC
Conference, Identity and Engagement
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/ConferenceUIModule.cs`, `Identity/MMCA.ADC.Identity.UI/IdentityUIModule.cs`, `Engagement/MMCA.ADC.Engagement.UI/EngagementUIModule.cs`), where Identity contributes the
`TermsAcceptanceGate` layout component and the `EmailConfirmationReminder` content header
(`IdentityUIModule.cs`) and Engagement the `LiveEventListener` layout component
(`EngagementUIModule.cs`); Store Catalog, Sales and Identity
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/CatalogUIModule.cs`, `Sales/MMCA.Store.Sales.UI/SalesUIModule.cs`, `Identity/MMCA.Store.Identity.UI/IdentityUIModule.cs`),
where the Catalog shop search and the Sales cart button are the public app bar components, because a
signed-out shopper searches and fills a browser cart too (`CatalogUIModule.cs`, `SalesUIModule.cs`),
and Sales also contributes its `CartDrawer` as a layout component (`SalesUIModule.cs`) and
`OrphanOrderRecovery` as a content header (`SalesUIModule.cs`), while Catalog contributes
`StoreFooterLinks` as footer content (`CatalogUIModule.cs`) and `StoreNotFound` as its
`NotFoundContentType`, the only adopter of that member (`CatalogUIModule.cs`);
the framework's own two modules, the notification module
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Notifications/NotificationUIModule.cs`), which
contributes the signed-in `NotificationBell` app bar component and the `NotificationListener`
layout component, and the
two-factor module, which contributes a My Account nav item and the `MultiFactorRequiredListener`
layout component (`MMCA.Common/Source/Presentation/MMCA.Common.UI/TwoFactor/TwoFactorUIModule.cs`) and which Store registers through `AddTwoFactorUI()` in all three of its heads
(`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`, `MMCA.Store.UI.Web.Client/Program.cs`, `MMCA.Store.UI/MauiProgram.cs`) while ADC does not; and
the backend-less component gallery, whose stub descriptor is the only reason its `/components` page is
routable (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Gallery/Stubs/GalleryUIModule.cs`, registered at
`GalleryHost.cs`; by default the gallery also registers `NotificationUIModule` and calls `AddTwoFactorUI()`,
each behind a configuration gate that defaults to true, `Gallery:NotificationUI` and `Gallery:TwoFactorUI`,
which the not-found routing
tests set to false to leave that module out). Two adopters are **host-only**: ADC's `DeviceUIModule` adds the
MAUI-only device settings page plus the `DeepLinkListener`, `BiometricGate`,
`PushRegistrationListener`, `NativeThemeSync` and `AppActionTitleRefresher` layout components
(`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/DeviceUIModule.cs`, registered at
`MauiProgram.cs`), and Store's `MauiUIModule` contributes a device settings nav item and page plus
the `DeepLinkListener`, `BiometricGate`, `NativeThemeSync` and `CartDrawerStatusBar` layout components
(`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiUIModule.cs`, registered
at `MauiProgram.cs`). MMCA.Helpdesk does **not** compose its shell this way: the seed's Blazor head
owns its own `Routes.razor`, whose `Router` names only the host's assembly, and its own `MainLayout`,
which reads no module registrations
(`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Components/Routes.razor`,
`Components/Layout/MainLayout.razor`). It does use the framework's registrations. `AddSignIn` calls
`AddUIShared` for the sign-in services (`Hosting/SignInHosting.cs`), and `AddNotificationUI()` registers
`NotificationUIModule` (`Program.cs`), but the layout places `NotificationListener` by hand and renders
neither the module's nav items nor its bell. `Program.cs` also calls `AddCommonUiFacades()` directly, so
the ticket pages have the facades whether or not sign-in is present.

## Rationale
- **One composition model across both tiers.** A module already declares its server-side surface
  through `IModule` (ADR-059); declaring its UI surface through `IUIModule` means "add a module" is
  one registration on each side, not a host edit per contribution point.
- **The shell is the reusable part.** Router, layout, nav, sign-in, 404 and 403 are the same in every
  app built on this framework; shipping them in the package is what makes a new head a configuration
  exercise rather than a copy of another app's `Components` folder.
- **Defaulted members keep the common case small.** Most modules contribute pages and nav only, so
  `NavGroups` and the five component lists default to empty and `NotFoundContentType` to null, rather
  than forcing every descriptor to spell out seven empty members.
- **The authentication gate belongs to the slot, not to each component.** A signed-in-only control
  (the notification bell) and an every-visitor control (a storefront's search box or cart) need
  different visibility, and a single gated slot left the second kind no place in the app bar. Two
  slots keep `AppBarComponentTypes` exactly as gated as before, so no existing contributor changes
  behavior, and a public component that should still look different per sign-in state decides that
  itself (`IUIModule.cs`).
- **Runtime discovery beats a compile-time list.** Because the router reads the registrations, the
  same shell serves a web head, a WASM client and a MAUI hybrid head with different module sets, and a
  head-specific module (device settings, native theme sync) is just another registration that other
  heads never make.
- **Nav trimming belongs in one place.** Role, claim and permission gating computed once in `NavMenu` gives every
  module the same behavior, instead of each module re-implementing `AuthorizeView` around its links.
- **Why MudBlazor.** It is MIT-licensed with no per-developer or per-deployment cost, which suits a
  framework meant to be adopted by a new app for the price of a package reference. It is Material
  Design aligned, so it agrees with the touch-target and breakpoint contract the responsive guide
  already states rather than fighting it. And its component set matches what these apps actually are:
  data-dense internal-tool surfaces built out of grids, dialogs, drawers and forms. The commercial
  suites (Telerik, Syncfusion) buy grid-export depth, a large widget catalog and a support contract,
  which earn their licence on export-heavy or reporting-heavy products; no app in this workspace is
  one, so that spend would buy capability nobody uses.
- **The facades narrow what a vendor change touches.** Call sites that raise a toast or confirm
  through `IToastService` / `IAppDialogService` change with the two implementations, not one by one,
  and a bUnit test answers an `IAppDialogService` confirmation with a stub instead of driving a
  rendered dialog. The delete confirmation is inside that boundary (`DeleteConfirmation.razor`), so a delete flow is answered through the same facade stub.

## Trade-offs
- **`Assembly` is required even when it adds no route.** A module must return an assembly whether or
  not that assembly carries a new page. The framework's own `NotificationUIModule` and
  `TwoFactorUIModule` return MMCA.Common.UI's assembly
  (`MMCA.Common.UI/Notifications/NotificationUIModule.cs`, `MMCA.Common.UI/TwoFactor/TwoFactorUIModule.cs`),
  which is already the router's `AppAssembly` (`Routes.razor`), so their entry in
  `AdditionalAssemblies` adds nothing.
- **The contract carries no route-uniqueness guarantee, and ordering is opt-in.** Nothing checks that
  two modules declare different `@page` routes. Nav ordering is declared through `NavGroup.Order` and
  `NavItem.Order` (`MMCA.Common.UI/Layout/NavMenu.razor.cs`, `MMCA.Common.UI/Common/NavGroup.cs`, `MMCA.Common.UI/Common/NavItem.cs`; ADC declares its groups at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/ConferenceUIModule.cs`), but both
  sorts are stable, so whatever a host leaves undeclared still renders in DI registration order.
- **Descriptors are singletons with eagerly built `NavItems`.** Every adopter initializes the list in
  a property initializer, so nav content cannot depend on scoped state; per-user variation is limited
  to the `RequiredRole` / `RequiredClaim` / `RequiredPermission` filtering the shell applies at
  render time.
- **Hiding a nav item is not authorization.** The trimming in `NavMenu` is presentation only; route
  protection still comes from `AuthorizeRouteView` and the pages' own attributes (`Routes.razor`).
- **The framework reads the registered modules' `Assembly` property in three places.** Two serve
  routing on a Blazor Web head: the router's `AdditionalAssemblies` (`Routes.razor`) and the endpoint's
  `AddAdditionalAssemblies` (fed by `GetMmcaRazorComponentAssemblies`, `MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`). The third serves authorization:
  `PagePermissionPolicyConfigurator` scans the module assemblies plus MMCA.Common.UI for
  `[HasPagePermission]` and registers one policy per declared permission (ADR-020, `MMCA.Common.UI/Authorization/PagePermissionPolicyConfigurator.cs`, registered at
  `MMCA.Common.UI/DependencyInjection.cs`). All three are separate consumers of the same
  `IUIModule` registrations. They live in the framework, so no host repeats the enumeration, but a
  change to how that property is consumed has three places to agree. The entity-service scan in
  `AddUIModule<TModule>()` is separate: it runs at registration time over `typeof(TModule).Assembly`,
  not over the property (`MMCA.Common.UI/DependencyInjection.cs`).
- **A page layout that replaces `MainLayout` must render the layout components itself.** Only
  `MainLayout` renders `LayoutComponentTypes` in the shell, so a page with its own `@layout` loses
  every module's listeners unless that layout repeats the loop. ADC's chrome-less `PresenterLayout`
  does (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Layouts/PresenterLayout.razor`); nothing in the framework checks it.
- **The reference seed does not demonstrate the pattern.** Helpdesk's hand-rolled shell means an
  adopter following it gets the framework's components but not this composition model.
- **One vendor is also one upstream ceiling, and the facades cover two surfaces only.** A MudBlazor
  limitation is the framework's limitation until upstream moves (ADR-063 records the accepted
  `MudTablePager` combobox exception to the WCAG 2.1 AA gate). Components still reference MudBlazor
  types directly, so `IToastService` / `IAppDialogService` shrink a vendor swap to a bounded project
  rather than making it a configuration change. `IPendingToastService` adds no third vendor surface:
  it renders through `IToastService`.

## Revision (2026-10-01)
No decision or rationale changed. Also recorded a previously omitted opt-in: with
`Layout:HideNotificationPagesWhenUnregistered` set and no `NotificationUIModule` registered, the router
answers the notification routes with the not-found page (`MMCA.Common.UI/Routes.razor`,
`MMCA.Common.UI/Notifications/NotificationPageGate.cs`).

## Revision (2026-10-06)
- `IUIModule` now has five members, three defaulted: `ContentHeaderComponentTypes`
  (`IUIModule.cs`) joins the contract, and `MainLayout` renders it as a third extension point inside
  the main landmark above the page body (`MainLayout.razor`). Decision and Rationale updated.
- The shipped route list was incomplete: added `/confirm-email`, `/forgot-password`,
  `/reset-password`, `/profile/sessions` and the second inbox route `/notifications/inbox/{Id:int}`.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The contract, the shell, the router and nav composition and the
vendor choice are unchanged; one statement about the facades was too broad, and the ADC Web host's
assembly wiring moved.

1. `ListPageActions.DeleteWithConfirmationAsync` takes only the toast facade
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/ListPageActions.cs`). It asks its
   question through the `DeleteConfirmation` component parameter (`ListPageActions.cs`), and
   that component injects MudBlazor's `IDialogService` directly
   (`MMCA.Common.UI/Components/Forms/DeleteConfirmation.razor`), so the delete confirmation
   does not go through `IAppDialogService`. The Decision no longer says the vendor dialog type appears
   in exactly one implementation, names the delete confirmation as the component-side exception, and
   scopes the facades to toasts and confirmation (`ListPageActions` takes `MudDataGrid<TDto>` directly, `ListPageActions.cs`; entity dialogs are inline `MudDialog` components). The Rationale's
   facade bullet is narrowed to match: a vendor change and a bUnit confirmation stub reach only the
   call sites that use the facades.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The contract, the shell, router and nav composition, the vendor choice and
the Helpdesk non-adoption are unchanged; the facade registration grew a third contract, and gained a third
caller.

1. `AddCommonUiFacades()` also TryAdd-registers `IPendingToastService` -> `PendingToastService`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`), a toast parked in
   `sessionStorage` that survives a `forceLoad` navigation and is shown by the layout's
   `PendingToastHost` (`MMCA.Common.UI/Layout/MainLayout.razor`) through `IToastService`
   (`MMCA.Common.UI/Components/Notifications/PendingToastHost.razor`). Its implementation wraps
   `IJSRuntime` and names no vendor type (`MMCA.Common.UI/Services/PendingToastService.cs`), so the
   Trade-offs statement that the facades cover two vendor surfaces stands, with a clarifying sentence.
2. The Helpdesk Web head calls `AddCommonUiFacades()` directly
   (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs`), the third caller beside `AddUIShared`
   and the bUnit base. The Decision now names it.
3. The Rationale's nav-trimming bullet now names permission gating alongside role and claim, matching
   the three filters the Decision already lists.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The contract, the shell, router and nav composition, the vendor choice,
the facades and the double-wiring trade-off (ADC de-duplicates, Store does not) are unchanged; both Blazor Web
hosts now map their static assets anonymously ahead of the assembly wiring.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-27)
Re-verified against MMCA.Common v1.265.0. The composition model, the router, the nav trimming, the
vendor choice and the facades are unchanged; the app bar gained a second contribution slot.

1. `IUIModule.PublicAppBarComponentTypes` (default empty, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Interfaces/IUIModule.cs`) renders for
   every visitor ahead of the culture and theme controls, in `MainLayout`'s app bar
   (`MMCA.Common.UI/Layout/MainLayout.razor`) and in `NavMenu`'s mobile quick-actions row
   (`NavMenu.razor`). `AppBarComponentTypes` keep their signed-in-only gate
   (`MainLayout.razor`, `NavMenu.razor`). The Decision and Rationale now describe both
   slots; MMCA.Store's `CatalogUIModule` (shop search) and `SalesUIModule` (cart button) are the
   first adopters (`CatalogUIModule.cs`, `SalesUIModule.cs`).
2. The Decision named five contract members, but `FooterComponentTypes` (`IUIModule.cs`) and
   `NotFoundContentType` were already part of it. The contract is now stated as eight
   members, six defaulted, and the extension-points bullet names the footer slot
   (`MainLayout.razor`) and the not-found content (`Pages/NotFound.razor`).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The contract, the shell, router and nav composition, the vendor choice,
the facades, the Helpdesk non-adoption and the double-wiring trade-off (ADC de-duplicates, Store does not) are
unchanged; both Blazor Web hosts now map `/service-worker.js` with `MapCommonServiceWorker()` ahead of the
assembly wiring (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`,
`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`).

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-04)
A module may describe nav groups by key through `IUIModule.NavGroups` (default empty): a
`NavGroup(Key, Icon, Expanded, Order)` sets the group's icon, whether it starts expanded, and its
position among the units of its section (each group, plus the section's ungrouped items as one unit
at order 0). A description applies to every module's items carrying that key, so a module can place
a group another module contributes (ADC places the framework's Notifications group last), and the
first registered description of a key wins, the same rule as `NotFoundContentType`. `NavItem.Order`
(init-only, outside the positional parameters so no constructor signature changed) orders an item
within its group or within the section's ungrouped items. Both sorts are stable, so an app that
declares neither renders exactly as before (`NavMenuOrderingTests` pins that default). The group
heading still resolves its key against the first registered item's `TitleResource`, so ordering the
items never changes which resource answers it. The nav logic moved to `NavMenu.razor.cs`.

Rejected: a group descriptor on `NavItem` itself, which every item of the group would repeat and two
items could contradict; and per-host configuration, because the group shape belongs to the modules,
which already own their items.

## Revision (2026-11-17)
Three shell behaviors changed in MMCA.Common v1.301.0 (MMCA.Common #758, the UI drift wave; plan in
the workspace `Docs/Planning/Drift/UiProjects-plan.md`). The contract, the router and nav
composition, the vendor choice and the Helpdesk non-adoption are unchanged.

1. **The notification-page gate is unconditional.** `Layout:HideNotificationPagesWhenUnregistered` is removed:
   a host that registers no `NotificationUIModule` answers `/notifications`, `/notifications/inbox` (with
   `/notifications/inbox/{Id:int}`) and `/notifications/send` with the not-found page
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Routes.razor`,
   `MMCA.Common.UI/Notifications/NotificationPageGate.cs`). The gate lives in the shell's router, so it covers
   every head that uses that router, a MAUI head included, and a host no longer has to remember a flag to stop
   serving pages whose services it never registered. `Layout:ClearToastsOnNavigation` is removed too:
   `MainLayout` always renders `StaleToastSweeper` (`MMCA.Common.UI/Layout/MainLayout.razor`). The Decision
   bullet that described the opt-in now states the rule; the Revision (2026-10-01) records the opt-in as it
   stood on that date.
2. **`IAppDialogService.ConfirmAsync` opens a Cancel-first dialog.** `ConfirmationDialog`
   (`MMCA.Common.UI/Components/Forms/ConfirmationDialog.razor`) replaces `DeleteConfirmationDialog`
   and is the one confirmation shape: Cancel is rendered first and takes initial focus, so a stray
   Enter declines, and Escape and a backdrop dismissal answer `false`. `MudAppDialogService` opens it from both overloads (`MMCA.Common.UI/Services/MudAppDialogService.cs`),
   and `DeleteConfirmation` opens it as a destructive prompt (`DeleteConfirmation.razor`).
   The new overload `ConfirmAsync(title, message, confirmText, cancelText, destructive)`
   (`MMCA.Common.UI/Common/Interfaces/IAppDialogService.cs`) draws the confirming button in the
   error color; the four-argument overload is the non-destructive case
   (`MudAppDialogService.cs`). `DeleteConfirmation` still injects MudBlazor's `IDialogService`
   directly (`DeleteConfirmation.razor`), so the component-side exception and its Rationale
   trade-off stand.
3. **The page body sits inside an `ErrorBoundary`.** A page that throws while rendering shows a
   page-error state with a Retry button instead of ending the circuit
   (`MMCA.Common.UI/Layout/MainLayout.razor`), and the layout recovers the boundary on every
   navigation, because the router keeps the same layout instance across pages.
   The Decision gains a bullet for it and for the always-on toast sweeper.

## Revision (2026-11-23)
Re-verified against current source. The composition model, the router, the nav trimming, the vendor choice,
the facades, the layout's error containment and the Helpdesk non-adoption are unchanged; the member count, the
adopter list, the endpoint wiring and two trade-offs had drifted.

1. **Nine contract members, seven defaulted.** The Decision still said eight and six after the
   2026-11-04 revision added `NavGroups` (default `[]`, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Interfaces/IUIModule.cs`). The Decision
   and the Rationale's defaulted-members bullet now count it.
2. **A second framework adopter and a second page gate.** `TwoFactorUIModule`
   (`MMCA.Common.UI/TwoFactor/TwoFactorUIModule.cs`) contributes a My Account nav item and
   the `MultiFactorRequiredListener` layout component; `AddTwoFactorUI()` registers it with
   `TryAddEnumerable`, so a repeated call registers it once
   (`MMCA.Common.UI/TwoFactor/DependencyInjection.cs`). Store registers it in its Web, WASM client
   and MAUI heads (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`, `MMCA.Store.UI.Web.Client/Program.cs`, `MMCA.Store.UI/MauiProgram.cs`); ADC does not. The
   router also asks `TwoFactorPageGate.Hides` (`MMCA.Common.UI/Routes.razor`), which answers the one
   page `TwoFactorAccount` (`/profile/two-factor`) with the not-found page when no
   `TwoFactorUIModule` is registered (`TwoFactor/TwoFactorPageGate.cs`). The route
   list also gains `/auth/sign-in-link` (`Pages/Auth/SignInLinks/SignInLink.razor`) and
   `/profile/two-factor` (`Pages/Auth/TwoFactor/TwoFactorAccount.razor`).
3. **The endpoint wiring is one framework helper.** Both Blazor Web hosts now pass
   `app.GetMmcaRazorComponentAssemblies(clientAssembly)` to `AddAdditionalAssemblies`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`), and the helper de-duplicates for
   both (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`, `.Distinct()`). The per-host divergence (ADC de-duplicates, Store does not) and the
   in-host repetition the double-wiring trade-off described are gone; the trade-off now states the
   remaining split between the router and the endpoint.
4. **Nav ordering is declarable.** The Trade-offs bullet still said top-level ordering was a function
   of registration order only. `NavGroup.Order` and `NavItem.Order` (`MMCA.Common.UI/Layout/NavMenu.razor.cs`, `MMCA.Common.UI/Common/NavGroup.cs`, `MMCA.Common.UI/Common/NavItem.cs`) order units and items, ADC declares its groups
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/ConferenceUIModule.cs`), and
   registration order is only the stable-sort default.
5. **Store's host-only module grew, and ADC's was under-described.** Store's `MauiUIModule` now
   contributes a device settings nav item and routable page plus the `DeepLinkListener`,
   `BiometricGate` and `NativeThemeSync` layout components
   (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiUIModule.cs`). ADC's
   `DeviceUIModule` did not change: the earlier revisions named only its deep-link listener, and the
   Decision now also lists the `BiometricGate`, `PushRegistrationListener` and `NativeThemeSync` layout
   components it already registered (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/DeviceUIModule.cs`). The
   Store change removed
   the `Assembly` trade-off's only example of a module with no route, so the trade-off now names the
   framework modules whose assembly is already the router's `AppAssembly`
   (`MMCA.Common.UI/Notifications/NotificationUIModule.cs`, `TwoFactor/TwoFactorUIModule.cs`, `Routes.razor`).
6. **The vendor-type example was wrong.** `ListPageActions` has no MudBlazor reference and takes no
   `MudDataGrid` (`MMCA.Common.UI/Pages/Common/ListPageActions.cs`). The direct vendor reference the Decision
   illustrates is `DataGridListPageBase.GridRef` (`MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs`).
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The composition model, the router and its page gates, the nav trimming and
ordering, the layout's error containment, the vendor choice and the Helpdesk non-adoption are unchanged; the
delete confirmation moved behind the dialog facade, the registration scan is no longer Scrutor, and both MAUI
host modules grew a layout component.

1. **The delete confirmation goes through `IAppDialogService`.** `DeleteConfirmation` injects the
   facade (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Forms/DeleteConfirmation.razor`)
   and calls a third `ConfirmAsync` overload, destructive and with its `confirm-delete` test id
   (`MMCA.Common.UI/Common/Interfaces/IAppDialogService.cs`). The four-argument
   overload delegates to the destructive one, and the other two open `ConfirmationDialog`
   (`MMCA.Common.UI/Services/MudAppDialogService.cs`). The Decision no
   longer names a component-side exception, and the Rationale's facade bullet now places the delete
   flow inside the boundary. The 2026-10-07 and 2026-11-17 revisions record the exception as it
   stood on those dates.
2. **The module scan is the framework's own.** `AddUIModule<TModule>()` calls
   `services.AddAssignableTypes(...)` (`MMCA.Common.UI/DependencyInjection.cs`), defined in
   `MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs` and linked into
   the project (`MMCA.Common.UI.csproj`); the Decision no longer calls it a Scrutor scan.
3. **The MAUI host modules grew.** ADC's `DeviceUIModule` also registers `AppActionTitleRefresher`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/DeviceUIModule.cs`), and Store's `MauiUIModule` also
   registers `CartDrawerStatusBar` (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiUIModule.cs`).
   The adopter list also names Store Sales' `CartDrawer` layout component (`SalesUIModule.cs`)
   and `OrphanOrderRecovery` content header (`SalesUIModule.cs`), and Store Catalog's
   `StoreFooterLinks` footer component (`CatalogUIModule.cs`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The contract, the router and its page gates, the nav trimming and
ordering, the layout's error containment, the vendor choice, the facades and their registration, and the
Helpdesk non-adoption are unchanged; the adopter list omitted several contributions, and one dialog example
named syntax the file does not use.

1. **The adopter list names every module's component contributions.** ADC Identity contributes the
   `TermsAcceptanceGate` layout component and the `EmailConfirmationReminder` content header
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/IdentityUIModule.cs`), ADC
   Engagement the `LiveEventListener` layout component
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/EngagementUIModule.cs`), and the
   framework's `NotificationUIModule` the `NotificationBell` app bar component and the
   `NotificationListener` layout component
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Notifications/NotificationUIModule.cs`).
   Store Catalog's `StoreNotFound` is the only `NotFoundContentType` adopter
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/CatalogUIModule.cs`).
2. **The inline-dialog example names both sides of the binding.** `ShipOrderDialog` is inline and
   visibility-bound
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Orders/ShipOrderDialog.razor`): the
   containing panel binds it with `@bind-Visible`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Orders/OrderSummaryPanel.razor`),
   and the dialog forwards that to the inner `MudDialog` explicitly through `Visible` and
   `VisibleChanged` (`ShipOrderDialog.razor`).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The contract, the shell, the router and nav composition, the vendor
choice, the facades and the Helpdesk non-adoption are unchanged; the assembly trade-off counted two readers of
the registered modules' `Assembly` property where there are three, and the cost of replacing `MainLayout` was
not recorded.

1. **The registered modules' `Assembly` property has a third reader.**
   `PagePermissionPolicyConfigurator` takes the `IUIModule` registrations and scans their assemblies,
   plus MMCA.Common.UI, for `[HasPagePermission]`, registering one authorization policy per declared
   permission
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Authorization/PagePermissionPolicyConfigurator.cs`, registered at `MMCA.Common.UI/DependencyInjection.cs`). The trade-off now names it beside
   the router and the endpoint helper; only the other two concern route discovery. It also sets the
   registration-time scan in `AddUIModule<TModule>()` apart, which reads `typeof(TModule).Assembly`
   rather than the property (`MMCA.Common.UI/DependencyInjection.cs`).
2. **Replacing the layout drops the module listeners.** The Trade-offs now state that a page layout
   used in place of `MainLayout` has to render `LayoutComponentTypes` itself, as ADC's
   `PresenterLayout` does
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Layouts/PresenterLayout.razor`).
3. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The contract, the shell, the router and its page gates, the nav
trimming and ordering, the vendor choice and the facades are unchanged; the description of the Helpdesk
Web head and the registration rule for modules with extra services had drifted.

1. **Helpdesk uses the framework's registrations, not its shell composition.** The Web head's `AddSignIn`
   calls `AddUIShared`
   (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Hosting/SignInHosting.cs`), which brings the
   `ApiSettings`-backed `APIClient` pipeline
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`), and `Program.cs` calls
   `AddNotificationUI()`, which registers `NotificationUIModule`. The head still owns
   `Components/Routes.razor` and `Components/Layout/MainLayout.razor`, neither of which reads the
   `IUIModule` registrations, so the trade-off that the seed does not demonstrate the pattern stands.
   `AddCommonUiFacades()` is called directly in addition to `AddUIShared`, not instead of it.
2. **Extra services do not decide the registration form.** Store Sales and Identity and ADC Conference
   and Identity call `AddUIModule<TModule>()` and add their own services after it
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/DependencyInjection.cs`,
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`). The direct
   `AddSingleton<IUIModule, TModule>()` form skips the entity-service scan; the notification module and
   ADC Engagement use it and register their services explicitly. The Decision now says so.

## Related
ADR-059 (the server-side `IModule` contract this mirrors in the presentation layer), ADR-056 (the
render-mode strategy for the web heads, which decides how these components render but not who supplies
them), ADR-027 (nav titles as resource keys via `TitleResource`), ADR-042 (the device-capability work
whose MAUI-only heads register host-only UI modules).
