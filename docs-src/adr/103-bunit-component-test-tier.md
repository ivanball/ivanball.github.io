# ADR-103: bUnit Component-Test Tier as a Shipped Package

## Status
Accepted (2026-08-31). Revised 2026-09-03: one trade-off overstated how far the `AngleSharp` advisory
pin travels. See Revision (2026-09-03) at the end. Revised 2026-09-19: four drifted facts refreshed
(the `bunit` pin, the `TestPrincipal` role shorthand, the helper's call-site count, and the lockstep
package count). See Revision (2026-09-19) at the end. Revised 2026-10-01 (the base now registers the
real authorization service, so a component test can assert a role denial; see Revision below).
Revised 2026-10-06: the helper's call-site count refreshed and two omitted registrations recorded (the
base's `ViewerTimeZone` default and the ADC Conference subclass's inert event lookup). See Revision
(2026-10-06) at the end. Revised 2026-10-07: anchors refreshed after the v1.233.0 release. See Revision
(2026-10-07) at the end. Revised 2026-10-21: the `bunit` pin moved to 2.12.5 and a fourth central
package file (MMCA.Helpdesk's) names it, the helper's call-site count refreshed, and the third facade
registration (`IPendingToastService`) and the `FieldErrorAccessibilityExtensions` helper recorded.
See Revision (2026-10-21) at the end. Revised 2026-10-26: the `bunit` pin moved to 2.13.3 in all
four central package files, the helper's call-site count refreshed, and anchors refreshed. See
Revision (2026-10-26) at the end. Revised 2026-11-23: the `bunit` pin moved to 2.15.2 and the
`AngleSharp` pin to 1.10.5 (now above the floor `bunit` declares), the helper's call-site count
refreshed, the six shipped page-test bases and the changed Store Catalog and ADC Conference
subclasses recorded, the "fifteen hand-rolled copies" remark dropped because source no longer
carries it, and anchors refreshed. See Revision (2026-11-23) at the end. Revised 2026-12-06: the
tier now gates pull requests in all four repos (MMCA.Helpdesk gained a UI test project), the base
itself registers the device-capability defaults and the public link builder the consumer subclasses
used to add, the viewport double answers with a desktop breakpoint, the `AngleSharp` hold moved to
1.11.0 and is recorded as a compatibility hold, the consumer and call-site counts and the navigation
and palette fitness bases are recorded, and anchors are refreshed. See Revision (2026-12-06) at the
end. Revised 2026-12-08: the `AngleSharp` hold moved to 1.11.1, and anchors refreshed after
the v1.341.0 release. See Revision (2026-12-08) at the end. Revised 2026-12-18: the helper's call-site
count refreshed, MMCA.Common's raised bUnit wait timeout recorded, the direct `bunit` reference scoped
to the component-test projects, and anchors refreshed. See Revision (2026-12-18) at the end.
Revised 2026-12-24 (MMCA.Common v1.353.0): the ADC Identity and MMCA.Common subclasses are recorded
with what they register now, and the `AngleSharp` hold is 1.11.3; see Revision (2026-12-24).
Revised 2026-12-28 (MMCA.Common v1.359.0): the detail-page suite waits for the late answer it used to look for once;
see Revision (2026-12-28).
Revised 2027-01-01: the shared base renders as an interactive server page unless a
test says otherwise, a service registered after the provider is built is recorded as throwing rather
than being ignored, direct `Render<T>` and `SetRendererInfo` calls in test classes are recorded, the
`AngleSharp` pin is now a security pin as well as a compatibility hold, and the consumer inventory
gains Store's Services tests and the phone-viewport helper in Store's three subclasses.
See Revision (2027-01-01).

## Context
Three test tiers in this workspace are decided in writing and one is not. ADR-015 gates **structure**
with NetArchTest. ADR-058 ships the **runtime conformance** suites as abstract bases in
`MMCA.Common.Testing` and scopes itself explicitly to contracts that only a booted host can prove
(`058-runtime-conformance-suites-as-a-package.md`). ADR-063 and ADR-092 ship the **browser**
tier as Playwright contracts and deploy gates (WCAG 2.1 AA scans, Core Web Vitals budgets). Between a
plain unit test over a handler and a Playwright run against a live stack sits the **component** tier:
render one Blazor page or component in process, drive it, assert on its markup. That tier exists in
all four code repos with a Blazor UI and was recorded nowhere. ADR-101 names the `Testing.*` packages only
to keep them out of the metapackage (`101-common-metapackage.md`), which decides their packaging
and nothing about the tier itself.

A component test is cheap to write and expensive to set up, and the expensive part is not per test.
It is a fixed set of choices that is the same answer in every repo: which bUnit line, which component
vendor's services, whether JSInterop is strict or loose, how a principal reaches both
`<AuthorizeView>` and a page that injects `AuthenticationStateProvider` directly, how
`IStringLocalizer<T>` resolves for ADR-027 markup, and when the renderer info is set. Getting one of
them wrong usually does not read as a setup error: it reads as a bug in the page under test. (The
exception is a service added after the renderer info is set, which bUnit rejects with a message that
names the cause.) Examples are an unresolvable `IToastService`, a viewport that no browser
answers so the card/grid choice comes down to timing, or a test double that never takes effect because
it was added with `TryAdd` over a default that was already registered.

## Decision
Ship the component-test tier as a package. `MMCA.Common.Testing.UI`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/MMCA.Common.Testing.UI.csproj`) is one of the
`MMCA.Common.*` packages released in lockstep (`MMCA.Common/FACTS.md`), and its `BunitComponentTestBase`
fixes every choice above once, in one file.

- **bUnit v2, with the context class named in this base.** The base derives from bUnit
  v2's `BunitContext`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs`),
  because v2 is the line compatible with xUnit v3 and Microsoft Testing Platform. The context class
  is named there, and `RenderUnderTest` / `RenderAs` are the render entry points it offers derived
  test classes. They are not the only ones in use: some test classes in all four repos call bUnit's
  `Render<T>` directly
  (`MMCA.Store/Tests/Modules/Catalog/MMCA.Store.Catalog.UI.Tests/Pages/Reviews/ReviewEditorTests.cs`).
  Other bUnit types are named outside the base too. In the package, `MudPaletteVariableTestsBase`
  creates its own `BunitContext` and `SignInLinkPageTestsBase` reads `BunitNavigationManager`; in the
  test projects, some classes use `BunitNavigationManager` or bUnit's persistent component state
  (`MMCA.Store/Tests/Modules/Catalog/MMCA.Store.Catalog.UI.Tests/Pages/Catalog/CatalogBrowseTests.cs`).
  A move off the line changes this file and can change any of those. Each repo pins the
  same `bunit` version in its central package file (`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`, `MMCA.Helpdesk/Directory.Packages.props`), and the
  package carries a direct `AngleSharp` reference that holds it at the central version, because the
  test helpers use AngleSharp DOM types (`MMCA.Common.Testing.UI.csproj`, `MMCA.Common/Directory.Packages.props`).
- **MudBlazor services plus the ADR-067 facades, registered once.** The constructor calls
  `Services.AddMudServices()` (`BunitComponentTestBase.cs`) and then
  `Services.AddCommonUiFacades()`, which is the same call the production shell makes from
  `AddUIShared` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`). That
  call registers `IToastService` -> `MudToastService`, `IAppDialogService` -> `MudAppDialogService`
  and `IPendingToastService` -> `PendingToastService` (the toast that survives a `forceLoad`
  navigation) with `TryAdd` (`DependencyInjection.cs`), so a component test resolves the vendor-neutral
  facades and exercises the real Mud-backed toast and dialog path. The pending-toast facade is not
  Mud-backed: it wraps `sessionStorage` through `IJSRuntime`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/PendingToastService.cs`), so under
  loose JSInterop its storage calls only return defaults. A test that wants a recording double registers
  one afterwards (last registration wins, `BunitComponentTestBase.cs`).
- **Loose JSInterop.** `JSInterop.Mode = JSRuntimeMode.Loose` so MudBlazor components that
  probe JS during render return default values instead of throwing.
- **A mutable `AuthenticationStateProvider` that serves both consumption paths.** One
  `MutableAuthenticationStateProvider` instance is held by the base, registered as the
  `AuthenticationStateProvider` singleton, and implemented over a settable principal that
  notifies listeners. `RenderAs` sets the principal and also adds the cascading
  `AuthenticationState`, so `<AuthorizeView>` and a directly injecting page agree;
  `SetUser` changes it mid-test without a new render root; the default is anonymous. Authorization is the real service: after `AddAuthorizationCore` the
  base registers `DefaultAuthorizationService` explicitly, because bUnit pre-registers a placeholder
  that throws and `AddAuthorizationCore` only TryAdds. It evaluates what a view builds (its
  `Roles` and the default deny-anonymous policy), so a component test can assert a role denial
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Infrastructure/BunitComponentTestBaseAuthorizationTests.cs`).
  Principals come from
  the shipped `TestPrincipal` factory, which writes the user id under both `sub` and
  `ClaimTypes.NameIdentifier` because a real principal reaches a page under either name
  (`Infrastructure/TestPrincipal.cs`), plus an `InRole(role, userId)` shorthand for a
  single-role principal. The framework declares no role vocabulary of its own, so a test names the
  role its app uses (`TestPrincipal.cs`).
- **Open-generic `IStringLocalizer` for ADR-027 markup.** `Services.AddLogging()` and
  `Services.AddLocalization()` (`BunitComponentTestBase.cs`) let every component test render
  localized markup against the neutral resources in the component's own assembly with no per-test
  setup. The base also registers `TimeProvider.System` with `TryAdd`, so a test that drives
  time registers its own clock, and registers the `ViewerTimeZone` service the
  notification and session pages format instants with, also with `TryAdd`; under loose JSInterop its
  browser read returns null, so those pages render in UTC unless a test sets up the `getTimeZone`
  call itself.
- **The ADR-042 capability defaults and the public link builder, as every head has them.** The
  constructor ends with `Services.AddDeviceCapabilityDefaults()` and a TryAdd of the browser-origin
  `IPublicLinkBuilder` (`NavigationPublicLinkBuilder`), the two registrations `AddUIShared` makes on
  every head, so a component that injects a capability contract or shares a link resolves the same
  defaults production starts from, and a test that wants another implementation registers it
  afterwards (`BunitComponentTestBase.cs`).
- **`SetRendererInfo` has a default and a list-page helper, because its call ordering is load-bearing.**
  `RenderAs`, and `RenderUnderTest` through it, reports an interactive `Server` renderer when the
  test has set none, so a page renders as the one a user acts on. A test that wants the pre-rendered
  page or another renderer calls `SetRendererInfo` itself; the base hides bUnit's method with its own
  only to record that the call was made. A direct `Render<T>` call does not get the default
  (`BunitComponentTestBase.cs`).
  `ConfigureDataGridListPageHost` registers the list-page state services,
  by default substitutes MudBlazor's `IBrowserViewportService` with a desktop double that answers
  every `fireImmediately` subscription with a 1280 x 800 `Lg` breakpoint, so `IsMobile` stays
  deterministically false and `IsLayoutKnown` turns true, since a page that never hears from the
  viewport renders neither layout (`stubViewport: false` keeps
  the real service; which is why `Moq` is a package dependency rather than a
  hand-written stub, `MMCA.Common.Testing.UI.csproj`), adds bUnit's persistent component state
  for the prerender boundary, and calls `SetRendererInfo` **last**. The reason is
  that `SetRendererInfo` builds and freezes the bUnit service provider: bUnit throws on any service
  added after it, and a `TryAdd` of a type that is already registered does nothing. Test classes in
  MMCA.Common, MMCA.ADC and MMCA.Store call the helper, none in MMCA.Helpdesk does, and the
  package's own `DataGridListPageTestsBase` calls it on its first render
  (`Pages/DataGridListPageTestsBase.cs`).
- **The rest of the harness ships with it.** `RenderMudProviders` renders the popover, dialog and
  snackbar providers into the test's render root and returns handles;
  `BunitInteractionExtensions` expresses clicks and text reads over accessible text rather than CSS
  paths (`Infrastructure/BunitInteractionExtensions.cs`); `MarkupSnapshot` is a dependency-free
  golden-markup comparison that normalizes MudBlazor's per-render GUIDs
  (`Infrastructure/MarkupSnapshot.cs`); `FieldErrorAccessibilityExtensions` asserts that a field's
  validation error reaches assistive technology (an alert role, `aria-invalid`, and a description
  reference; `Infrastructure/FieldErrorAccessibilityExtensions.cs`); and the HTTP-facing doubles
  cover the UI service layer
  (`Infrastructure/UiHttpServiceHarness.cs`, `Infrastructure/CapturingHttpMessageHandler.cs`, `Infrastructure/StubTokenStorageService.cs`, `Infrastructure/HttpTestDoubles.cs`, `Infrastructure/ErrorSummaryExtensions.cs`). The package also ships six shared page-test bases
  over the base class (`Pages/ConfirmEmailPageTestsBase.cs`, `Pages/RoleAdminEditPageTestsBase.cs`, `Pages/RoleAdminListPageTestsBase.cs`, `Pages/DataGridListPageTestsBase.cs`, `Pages/DetailPageLoadStateTestsBase.cs`, `Pages/SignInLinkPageTestsBase.cs`), and for them it carries `AwesomeAssertions` and
  `xunit.v3.extensibility.core` into every consuming test project (`MMCA.Common.Testing.UI.csproj`).
  It also ships three fitness bases that are not component tests: the route-contract drift and
  menu-to-page guard bases (`Navigation/NavigationContractTestsBase.cs`, `Navigation/NavItemGuardContractTestsBase.cs`) and a MudBlazor palette-variable guard
  (`Theming/MudPaletteVariableTestsBase.cs`). The package description advertises the two
  navigation bases and does not name the palette guard (`MMCA.Common.Testing.UI.csproj`).
- **Adoption is a thin repo-local subclass, or the shipped base directly.** Ten consumer test
  projects take the package reference. Seven are component-test projects: ADC Conference, Identity
  and Engagement
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/MMCA.ADC.Conference.UI.Tests.csproj`, `.../Identity/MMCA.ADC.Identity.UI.Tests/MMCA.ADC.Identity.UI.Tests.csproj`, `.../Engagement/MMCA.ADC.Engagement.UI.Tests/MMCA.ADC.Engagement.UI.Tests.csproj`), Store
  Catalog, Sales and Identity
  (`MMCA.Store/Tests/Modules/Catalog/MMCA.Store.Catalog.UI.Tests/MMCA.Store.Catalog.UI.Tests.csproj`, `.../Sales/MMCA.Store.Sales.UI.Tests/MMCA.Store.Sales.UI.Tests.csproj`, `.../Identity/MMCA.Store.Identity.UI.Tests/MMCA.Store.Identity.UI.Tests.csproj`), and the
  MMCA.Helpdesk UI host's tests
  (`MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/MMCA.Helpdesk.UI.Web.Tests.csproj`).
  Two are the ADC and Store architecture test projects, which subclass the navigation and
  palette fitness bases
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/MMCA.ADC.Architecture.Tests.csproj`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/MMCA.Store.Architecture.Tests.csproj`);
  Store's also renders the product and order pages to check that every audited field has a label
  (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Ui/Auditing/AuditHistoryLabelTests.cs`).
  The tenth is Store's Services tests, which render the real catalog page to compare its requests with
  the ones the output-cache warm-up makes
  (`MMCA.Store/Tests/Services/MMCA.Store.Services.Tests/Warmup/SelfHttpOutputCacheWarmupTaskTests.cs`).
  MMCA.Common's own UI tests take it by project reference
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/MMCA.Common.UI.Tests.csproj`). Each
  subclass adds what its own tests need on top of the base. Store's three each carry the same
  `ConfigurePhoneListPageHost(route)`, which answers the viewport as a 390 x 844 `Xs` phone, lets the
  test decide when the read of the saved list state answers, and ends in
  `ConfigureDataGridListPageHost(stubViewport: false)`. Catalog's and Identity's register nothing else
  (`MMCA.Store/Tests/Modules/Catalog/MMCA.Store.Catalog.UI.Tests/BunitTestBase.cs`,
  `MMCA.Store/Tests/Modules/Identity/MMCA.Store.Identity.UI.Tests/BunitTestBase.cs`), and Sales' also
  TryAdds the web head's `ICheckoutReturnLinks`
  (`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.UI.Tests/BunitTestBase.cs`). ADC
  Conference's adds inert configuration and the services its pages inject (session schedule, HTTP
  client settings, an inert session-asset service, an inert event lookup), plus a
  `TimeProvider.System` registration that repeats the base's own TryAdd default. Those
  registrations live in one internal static `AddConferencePageDefaults(IServiceCollection)` that the
  constructor calls, so a test class that derives a shared framework page base instead calls the
  same method
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/BunitTestBase.cs`), ADC
  Identity's adds what the profile's two shared account buttons need (a faked HTTP client factory and
  token storage, `IAccountUIService` and `SignOutNavigator`, `MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.UI.Tests/BunitTestBase.cs`), and
  MMCA.Common's adds the layout-chrome services only its own tests render (`ThemeService`,
  `ICultureApplier`), a preference reader for a user who stored none with a TryAdd of
  `PostSignInNavigator`, the not-found page's always-false `IForbiddenReExecutionDetector` and a TryAdd
  of `SignOutNavigator`, which the layout chrome and the gates sign out through, and its static
  constructor raises bUnit's static `DefaultWaitTimeout` from 1 s to 5 s, so a test that holds a
  JSInterop call open does not lose it to the bound on a loaded machine
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/BunitTestBase.cs`). ADC Engagement and
  MMCA.Helpdesk have no subclass: their test classes derive from `BunitComponentTestBase` directly
  (`MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Pages/SessionLive/SessionLiveQuestionPanelTests.cs`, `MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/Pages/TicketPages/TicketsPageTests.cs`).

Every consumer project sits in a gating CI set, so the tier runs on every pull request rather than
on a schedule: ADC's and Store's six UI test projects, their two architecture projects and Store's
Services tests through their CI subsets (`MMCA.ADC/MMCA.ADC.CI.slnf`, `MMCA.Store/MMCA.Store.CI.slnf`), and
MMCA.Helpdesk's, whose Blazor UI host runs on MudBlazor and `MMCA.Common.UI`
(`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/MMCA.Helpdesk.UI.Web.csproj`), through
the full solution its required build-and-test job runs (`MMCA.Helpdesk/MMCA.Helpdesk.slnx`, `MMCA.Helpdesk/.github/workflows/ci.yml`). The tier is adopted in all four repos with a Blazor UI.

## Rationale
- **The setup is what a component test gets wrong, so the setup is what the framework should own.**
  The setup items in the Decision are choices with one correct answer per repo, and most of them fail
  in a way that reads as a defect in the page under test. Shipping them as a base
  class turns "remember every setup rule" into "inherit the base", the same invariant-over-discipline posture ADR-015 takes for
  structure and ADR-058 takes for runtime contracts.
- **The freeze rule is handled where it can be.** The compiler cannot enforce the `SetRendererInfo`
  ordering, so the base makes the call itself: `RenderAs` at render time, after the constructors have
  registered their services, and `ConfigureDataGridListPageHost` as its last step
  (`BunitComponentTestBase.cs`). A test that calls `SetRendererInfo` itself keeps the order itself.
- **The version boundary is mostly a single file.** Naming `BunitContext` in the base and rendering
  through `RenderUnderTest` / `RenderAs` keeps most of a bUnit line change a framework edit. The
  classes that use bUnit types or `Render<T>` directly, two of the package's own bases among them,
  could change with it.
- **Test-time and run-time resolve the same facades.** Because the base calls the production
  `AddCommonUiFacades` rather than registering its own doubles (`MMCA.Common.UI/DependencyInjection.cs`), a component test asserts against the real
  toast and dialog implementations ADR-067 put behind those interfaces, and a test that wants to
  assert on a toast opts into a double explicitly.
- **A package matches how every other shipped test tier is delivered.** Runtime conformance
  (ADR-058), accessibility (ADR-063) and web vitals (ADR-092) all ship as consumable contracts rather
  than as copied snippets, and a package inherits the lockstep release policy (ADR-016) so the tier
  moves with the framework it tests (`FACTS.md`).

## Trade-offs
- **Loose JSInterop proves nothing about JS.** A component test can render a component that calls a
  JS module which does not exist, because the loose mode answers with defaults
  (`BunitComponentTestBase.cs`). Only the browser tier (ADR-063, ADR-092) catches that.
- **Authorization in this tier answers on what the view declares, not on the permission registry.**
  The real `DefaultAuthorizationService` evaluates a view's `Roles` and the default deny-anonymous
  policy, so a component test can assert a role denial, but a render never runs the
  application's permission checks; permission behavior belongs to the handler and API tiers.
- **The frozen-provider rule fails at run time, not at compile time.** bUnit throws when a test adds a
  service after `SetRendererInfo`, and its message says to register services first. The quiet case is
  a `TryAdd` of a type the base already registered: it does nothing, before or after the freeze, and
  the default answers in place of the double. Many test classes call `SetRendererInfo` directly, so
  the order is theirs to keep.
- **Nothing enforces adoption.** No fitness rule requires a UI test project to subclass the shared
  base, so a new project can still re-derive the block; the only inventory is a search.
- **The base pulls MudBlazor and Moq into every consuming test project**
  (`MMCA.Common.Testing.UI.csproj`), so a repo that wanted a different mocking library in its UI
  tests still takes Moq transitively, and a non-MudBlazor UI could not use this base at all.
- **The bUnit version is pinned per repo, not by the package.** The package references `bunit` without
  a version (`MMCA.Common.Testing.UI.csproj`), and every consuming component-test project, and
  Store's Services tests, references `bunit` directly as well
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/MMCA.ADC.Conference.UI.Tests.csproj`),
  so each repo's central package file names the number
  (`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`, `MMCA.Helpdesk/Directory.Packages.props`; MMCA.Helpdesk's
  file also names `MMCA.Common.Testing.UI`, which its UI test project references), so four
  files have to agree. The `AngleSharp` pin does not spread that way: it is named once, in
  `MMCA.Common/Directory.Packages.props`, and reaches consumers transitively through the
  package's own direct reference (`MMCA.Common.Testing.UI.csproj`); MMCA.Common's own UI tests
  take a direct reference as well
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/MMCA.Common.UI.Tests.csproj`). It is both
  a security pin and a compatibility hold. As of 2027-01-01 `bunit` 2.16.3 floors `AngleSharp` at
  1.11.3, one patch below the fix for advisory GHSA-582g-5fmf-jrqw, and the central version is that
  fix, 1.11.4, which the lock file requests and resolves
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/packages.lock.json`). Only the AngleSharp
  repository lists the advisory, so the NuGet audit would not fail if the pin were dropped.
  It is also constrained by the `bunit` number: an `AngleSharp` that adds an interface member an
  older `bunit` build does not implement fails every `Find` with a `TypeLoadException`, which is why
  the central file's comment ties the two together and asks that the current `bunit` be confirmed
  to load against a new version before it is raised (`MMCA.Common/Directory.Packages.props`).

## Related
[ADR-058](058-runtime-conformance-suites-as-a-package.md) (the runtime conformance tier this sits
below: same delivery shape, different question, and its bases need a booted host where these need
only a renderer), [ADR-063](063-accessibility-conformance-gate.md) and
[ADR-092](092-web-vitals-budget-gate.md) (the browser tier above, which owns everything loose
JSInterop and a stubbed viewport cannot see), [ADR-067](067-ui-module-shell-composition.md) (the shell
and the `IToastService` / `IAppDialogService` facades this base registers through the production
`AddCommonUiFacades` call), [ADR-027](027-multi-locale-i18n.md) (the localized markup the open-generic
`IStringLocalizer` registration lets a component test render),
[ADR-042](042-device-capability-abstraction.md) (the capability defaults the base registers as
`AddUIShared` does on every head), [ADR-101](101-common-metapackage.md) (why this package stays outside the `MMCA.Common`
metapackage), [ADR-015](015-architecture-fitness-functions.md) (the structural tier below) and
[ADR-016](016-lockstep-versioning-masstransit-pin.md) (the lockstep release the package rides).

## Revision (2026-09-03)
**The decision and the mechanism are unchanged.** One trade-off's premise was wrong. "The bUnit version is
pinned per repo" said the `AngleSharp` advisory pin has to be repeated across the three central package files
the way the `bunit` version is. It does not. `bunit` is named in all three
(`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`,
`MMCA.Store/Directory.Packages.props`) because every consuming UI test project takes a direct `bunit`
reference of its own
(`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/MMCA.ADC.Conference.UI.Tests.csproj`).
`AngleSharp` is named only in MMCA.Common (`MMCA.Common/Directory.Packages.props`), where it versions the
package's own direct reference (`MMCA.Common.Testing.UI.csproj`); no consumer repo pins it in a central
package file or a project file, so consumers inherit the patched version with the package. The trade-off now
says so.

## Revision (2026-09-19)
**The decision and the mechanism are unchanged.** Four facts had drifted since the record was
written. The `bunit` line is now pinned at 2.11.3, not 2.9.0, and all three central package files
still agree on that number (`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`). `TestPrincipal`
no longer carries an ADC-specific `Organizer` shorthand: it exposes a generic
`InRole(string role, string userId = "1")` whose remarks state that the framework declares no role
vocabulary, so a test names the role its own app uses
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/TestPrincipal.cs`).
`ConfigureDataGridListPageHost` now has twenty-two calling test files, not nineteen (two in
MMCA.Common, twelve in MMCA.ADC, eight in MMCA.Store). The lockstep package count is no longer
restated here at all, because `MMCA.Common/FACTS.md` owns it and the number moves with every new
package. The `AngleSharp` claim from the 2026-09-03 revision was re-checked and still holds: the pin
is named only in MMCA.Common's central package file and in no consumer repo's.

## Revision (2026-10-01)
**The authorization mechanism changed; the rest of the decision is unchanged.** The base no longer
registers a permissive `IsAuthenticatedAuthorizationService`. After `AddAuthorizationCore` it registers
the real `DefaultAuthorizationService`, because bUnit pre-registers a throwing placeholder and
`AddAuthorizationCore` only TryAdds; the real service evaluates a view's `Roles` and the default
deny-anonymous policy, where a permissive double authorized every authenticated principal
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs`).
A shipped test pins it: a principal outside an `<AuthorizeView>`'s role is denied
(`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Infrastructure/BunitComponentTestBaseAuthorizationTests.cs`).
The Decision bullet and the authorization trade-off now say so: a component test can assert a role
denial, and only the application's permission checks stay with the handler and API tiers.

Four facts were also corrected. The base registers `TimeProvider.System` with `TryAdd`
(`BunitComponentTestBase.cs`). `ConfigureDataGridListPageHost` has twenty-five calling test files, not
twenty-two (two in MMCA.Common, fifteen in MMCA.ADC, eight in MMCA.Store). ADC Engagement has no repo-local
subclass; its test classes derive from the shipped base directly
(`MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Pages/SessionLive/SessionLiveQuestionPanelTests.cs`).
MMCA.Helpdesk does have a Blazor UI host
(`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/MMCA.Helpdesk.UI.Web.csproj`) with no component tests, so
the tier is in three of the four repos with a Blazor UI, not in every one. Two omissions are recorded here
rather than added to the inventory: the package also ships shared page-test bases under `Pages/`
(`ConfirmEmailPageTestsBase`, `RoleAdminEditPageTestsBase`, `RoleAdminListPageTestsBase`), and for them it
carries `AwesomeAssertions` and `xunit.v3.extensibility.core` into every consuming test project alongside
MudBlazor and Moq (`MMCA.Common.Testing.UI.csproj`).

## Revision (2026-10-06)
**The decision and the mechanism are unchanged.** Three facts were corrected.
- `ConfigureDataGridListPageHost` has thirty-two calling test files, not twenty-five (three in
  MMCA.Common, nineteen in MMCA.ADC, ten in MMCA.Store).
- The base also registers `ViewerTimeZone` with `TryAdd`; under loose JSInterop its browser read
  returns null, so pages that format instants with it render in UTC unless a test sets up
  `getTimeZone`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs`).
- The ADC Conference subclass also registers an inert `IEventLookupService`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/BunitTestBase.cs`), so its inventory now
  lists it.

The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
**The decision and the mechanism are unchanged.** Re-verified against current source: `bunit` is still pinned
at 2.11.3 in all three central package files, and the `AngleSharp` pin is still named only in MMCA.Common's.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
**The decision and the mechanism are unchanged.** Re-verified against current source: the `AngleSharp` pin is
still named only in MMCA.Common's central package file (no ADC or Store props or project file names it). The
`bunit` number, the pin's file count, the helper's call-site count and two inventories moved.
1. `bunit` is pinned at 2.12.5, not 2.11.3, and the files still agree
   (`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`).
2. A fourth central package file names it: `MMCA.Helpdesk/Directory.Packages.props` pins `bunit`
   2.12.5 and pins `MMCA.Common.Testing.UI`, although no Helpdesk project references either
   package. The per-repo pin trade-off now says four files have to agree, not three.
3. `ConfigureDataGridListPageHost` has thirty-eight calling test files, not thirty-two (five in
   MMCA.Common, twenty-three in MMCA.ADC, ten in MMCA.Store). One further ADC file names the helper
   only in a comment and is not counted.
4. `AddCommonUiFacades` registers a third facade, `IPendingToastService` -> `PendingToastService`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`), which the Decision
   bullet now lists. It is not Mud-backed (it wraps `sessionStorage` through `IJSRuntime`, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/PendingToastService.cs`), so the
   real-path claim is scoped to the toast and dialog pair.
5. The viewport substitution is a default, not unconditional: `ConfigureDataGridListPageHost` takes
   `stubViewport` (default true), and `false` keeps MudBlazor's real service
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs`).
6. The package also ships `FieldErrorAccessibilityExtensions`, which asserts that a field's validation
   error is exposed to assistive technology
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/FieldErrorAccessibilityExtensions.cs`);
   the helper inventory now lists it. The inventory also now lists the three shared page-test bases
   under `Pages/` and the `AwesomeAssertions` / `xunit.v3.extensibility.core` references they bring
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/MMCA.Common.Testing.UI.csproj`), which
   the 2026-10-01 revision recorded outside it.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
**The decision and the mechanism are unchanged.** Re-verified against current source: the `AngleSharp`
pin is still named only in MMCA.Common's central package file (no ADC or Store props, project or
targets file names it) and still reaches consumers through the package's direct reference
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/MMCA.Common.Testing.UI.csproj`); no Helpdesk
project references `bunit` or the package; the "fifteen hand-rolled copies" remark still stands
(`BunitComponentTestBase.cs`). The `bunit` number, the `AngleSharp` number and the helper's
call-site count moved.
1. `bunit` is pinned at 2.13.3, not 2.12.5, and all four central package files agree
   (`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`, `MMCA.Helpdesk/Directory.Packages.props`).
2. `ConfigureDataGridListPageHost` has thirty-nine calling test files, not thirty-eight (five in
   MMCA.Common, twenty-four in MMCA.ADC, ten in MMCA.Store, none in MMCA.Helpdesk). One ADC file
   calls it twice, and one further ADC file names the helper only in a comment and is not counted.
3. `AngleSharp` is pinned at 1.8.6 (`MMCA.Common/Directory.Packages.props`), the floor `bunit`
   2.13.3 declares (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/packages.lock.json`).
   The pin is coupled to `bunit`, not only to the advisory: 1.8.6 under `bunit` 2.12.5 throws a
   `TypeLoadException` in every `Find`, so the two move together
   (`MMCA.Common/Directory.Packages.props`). The per-repo pin trade-off now says so.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
**The decision and the mechanism are unchanged.** Re-verified against current source: the base's
constructor, authorization wiring, freeze rule and helper body behave as recorded; the `AngleSharp`
pin is still named only in MMCA.Common's central package file; no Helpdesk project references
`bunit` or the package; all six consumer UI test projects still sit in the gating CI subsets. The
`bunit` and `AngleSharp` numbers, the helper's call-site count, two subclass descriptions and the
page-test base inventory moved, and one recorded remark is gone from source.
1. `bunit` is pinned at 2.15.2, not 2.13.3, and all four central package files agree
   (`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`, `MMCA.Helpdesk/Directory.Packages.props`).
2. `AngleSharp` is pinned at 1.10.5 (`MMCA.Common/Directory.Packages.props`), which is now above
   the 1.10.1 floor `bunit` 2.15.2 declares, not equal to it
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/packages.lock.json`). The per-repo pin
   trade-off now says the pin is constrained by `bunit` rather than equal to its floor.
3. `ConfigureDataGridListPageHost` has forty-six calling test files, not thirty-nine (eight in
   MMCA.Common, twenty-eight in MMCA.ADC, ten in MMCA.Store, none in MMCA.Helpdesk). One ADC file
   calls it twice
   (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Questions/QuestionListTests.cs`),
   and the package's own `DataGridListPageTestsBase` calls it on first render
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Pages/DataGridListPageTestsBase.cs`).
4. The "fifteen hand-rolled copies" remark that the 2026-10-26 revision recorded no longer exists in
   `BunitComponentTestBase.cs`; the Decision bullet no longer cites it.
5. The package ships six page-test bases, not three: `DataGridListPageTestsBase<TPage, TDto>`
   (`Pages/DataGridListPageTestsBase.cs`), `DetailPageLoadStateTestsBase<TPage, TId, TDto>`
   (`Pages/DetailPageLoadStateTestsBase.cs`) and `SignInLinkPageTestsBase`
   (`Pages/SignInLinkPageTestsBase.cs`) join the three already listed.
6. Store Catalog's subclass is no longer empty: it registers the device-capability defaults and the
   browser-origin `IPublicLinkBuilder`
   (`MMCA.Store/Tests/Modules/Catalog/MMCA.Store.Catalog.UI.Tests/BunitTestBase.cs`).
7. ADC Conference's registrations moved into an internal static `AddConferencePageDefaults` that the
   constructor calls and that a test class deriving a framework page base calls itself
   (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/BunitTestBase.cs`); the
   inventory is unchanged.
8. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
**The decision is unchanged; its reach and part of the mechanism moved.** Re-verified against current
source: `bunit` is still pinned at 2.15.2 in all four central package files; the base's constructor,
authorization wiring, freeze rule and helper body behave as recorded; the six `Pages/` bases are
exact; the `AngleSharp` pin is still named only in MMCA.Common's central package file. The tier now
gates in all four repos, the base took over two registrations from the subclasses, and several
counts and inventories moved.
1. MMCA.Helpdesk has a UI test project. `MMCA.Helpdesk.UI.Web.Tests` references `bunit` and the
   package (`MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/MMCA.Helpdesk.UI.Web.Tests.csproj`),
   derives the shipped base directly (`.../Pages/TicketPages/TicketsPageTests.cs`), and runs in the required
   build-and-test job through the full solution (`MMCA.Helpdesk/MMCA.Helpdesk.slnx`, `MMCA.Helpdesk/.github/workflows/ci.yml`). The Context, the adoption paragraph and the version
   boundary rationale now say four repos, not three, and the per-repo pin trade-off (which already
   said four files have to agree) no longer says that no Helpdesk project references `bunit` or the
   package: its UI test project references both.
2. The base registers the ADR-042 device-capability defaults and the browser-origin
   `IPublicLinkBuilder` itself
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs`),
   so no subclass adds them: Store Catalog's subclass is empty again
   (`MMCA.Store/Tests/Modules/Catalog/MMCA.Store.Catalog.UI.Tests/BunitTestBase.cs`), ADC
   Conference's says the two come from the base
   (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/BunitTestBase.cs`), and
   MMCA.Common's registers neither. A new Decision bullet records the registration, the ADR-042
   entry under Related now names the base, and the Rationale no longer counts the setup rules as
   six.
3. MMCA.Common's subclass also TryAdds `SignOutNavigator`
   (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/BunitTestBase.cs`); its inventory now
   lists it.
4. The viewport double is no longer inert: it answers every `fireImmediately` subscription with a
   1280 x 800 `Lg` breakpoint, so `IsMobile` stays false and `IsLayoutKnown` turns true
   (`BunitComponentTestBase.cs`).
5. `AngleSharp` is held at 1.11.0, not 1.10.5 (`MMCA.Common/Directory.Packages.props`), and the
   lock file requests and resolves 1.11.0 against `bunit` 2.15.2's 1.10.1 floor
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/packages.lock.json`). The central
   comment was rewritten and is current (`MMCA.Common/Directory.Packages.props`): it calls
   the version a compatibility hold rather than a security pin and gives the direct reference's
   reason as the test helpers' use of AngleSharp DOM types. The Decision bullet and the trade-off
   now say so, and the trade-off's "comment has not kept up" sentence is gone. MMCA.Common's UI tests
   also take a direct reference (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/MMCA.Common.UI.Tests.csproj`).
6. Nine consumer test projects take the package reference, not six: the six ADC and Store UI test
   projects, MMCA.Helpdesk's, and the ADC and Store architecture test projects
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/MMCA.ADC.Architecture.Tests.csproj`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/MMCA.Store.Architecture.Tests.csproj`),
   which subclass the package's navigation and palette fitness bases
   (`Navigation/NavigationContractTestsBase.cs`, `Navigation/NavItemGuardContractTestsBase.cs`, `Theming/MudPaletteVariableTestsBase.cs`). The harness inventory now lists those three bases;
   the package description names only the two navigation bases
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/MMCA.Common.Testing.UI.csproj`).
7. `ConfigureDataGridListPageHost` has fifty-one calling test files, not forty-six (twelve in
   MMCA.Common, twenty-nine in MMCA.ADC, ten in MMCA.Store, none in MMCA.Helpdesk). Two ADC files
   call it twice (`QuestionListTests.cs` and `PublicSessionListMyScheduleTests.cs`); files that name
   the helper only in a comment are not counted.
8. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
**The decision and the mechanism are unchanged.** Re-verified against current source: `bunit` is still pinned
at 2.15.2 in all four central package files (`MMCA.Common/Directory.Packages.props`,
`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`,
`MMCA.Helpdesk/Directory.Packages.props`, and MMCA.Helpdesk's file still names `MMCA.Common.Testing.UI`);
`AddCommonUiFacades` still registers the three facades with `TryAdd`; the `AngleSharp` central comment's
content is unchanged (a compatibility hold, the 1.10.1 floor, the 1.8.6 / 2.12.5 `TypeLoadException` history
and the "confirm the current bUnit still loads" rule); `AngleSharp` is still named only in MMCA.Common's
central package file. The `AngleSharp` number moved.
1. `AngleSharp` is held at 1.11.1, not 1.11.0 (`MMCA.Common/Directory.Packages.props`), and the
   lock file requests and resolves 1.11.1 for both target frameworks against `bunit` 2.15.2's 1.10.1
   floor (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/packages.lock.json`).
   The per-repo pin trade-off now says 1.11.1.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
**The decision and the mechanism are unchanged.** Re-verified against current source: `bunit` is still pinned
at 2.15.2 in all four central package files, `AngleSharp` is still held at 1.11.1 and named only in
MMCA.Common's central package file, and the base's constructor, freeze rule and helper body behave as
recorded. The helper's call-site count, one subclass inventory, and the scope of one trade-off sentence moved.
1. `ConfigureDataGridListPageHost` has fifty-four calling test files, not fifty-one (twelve in
   MMCA.Common, thirty-two in MMCA.ADC, ten in MMCA.Store, none in MMCA.Helpdesk). Three ADC files
   call it more than once: `PublicSessionListMyScheduleTests.cs` three times, `QuestionListTests.cs`
   and `AttendeeSearchPanelRoleTests.cs` twice each. Files that name the helper only in a comment are
   not counted.
2. MMCA.Common's subclass has a static constructor that sets `BunitContext.DefaultWaitTimeout` to 5 s,
   from bUnit's 1 s default
   (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/BunitTestBase.cs`); its inventory now
   lists it. The shipped base does not set it, so consumer repos keep bUnit's default.
3. The per-repo pin trade-off said every consuming test project references `bunit` directly. Only the
   seven component-test projects do: the ADC and Store architecture test projects reference
   `MMCA.Common.Testing.UI` without it
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/MMCA.ADC.Architecture.Tests.csproj`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/MMCA.Store.Architecture.Tests.csproj`).
   Four central package files still have to agree.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)
The decision and the shared base are unchanged. Two subclasses and one pin moved.
1. **Shared account buttons bring their services with them.** The framework now ships
   `DownloadMyDataButton` and `DeleteMyAccountButton` ([ADR-076](076-data-subject-export.md)) and tests
   them itself
   (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Components/Account/DeleteMyAccountButtonTests.cs`,
   `DownloadMyDataButtonTests.cs`). An app test that renders a page holding one gets the real button, so
   the test registers what `AddUIShared` would: ADC Identity does it once in its subclass
   (`MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.UI.Tests/BunitTestBase.cs`), over a faked
   HTTP client. Store does it in the one test class that needs it
   (`MMCA.Store/Tests/Modules/Identity/MMCA.Store.Identity.UI.Tests/Pages/Users/Profile/YourDataCardTests.cs`).
2. MMCA.Common's subclass also registers a preference reader and `PostSignInNavigator`, because every
   sign-in page now leaves through that navigator (`BunitTestBase.cs`).
3. `AngleSharp` is held at 1.11.3 (`MMCA.Common/Directory.Packages.props`); `bunit` stays at 2.15.2.

## Revision (2026-12-28)
MMCA.Common v1.359.0. `DetailPageLoadStateTestsBase` releases the answer of a record the page has already left and then
watches the page for at least 200 milliseconds and 12 looks (`WatchForAsync`,
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Pages/DetailPageLoadStateTestsBase.cs`). A single look came too early,
so a page that did show the late answer could pass. Nothing changes for a subclass, but a page that starts to fail has
the fault.

## Revision (2027-01-01)
Re-verified against current source. The package and its role as the shared base are unchanged. The
base sets a renderer default, the `AngleSharp` pin has a second reason, the consumer inventory grew,
and three statements about the base claimed more than the code does.
1. **Interactive by default.** `RenderAs` reports an interactive `Server` renderer when the test has
   not called `SetRendererInfo`, and the base's own `SetRendererInfo` records that call
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs`).
   The Decision and the Rationale no longer describe the list-page helper as the only call site.
2. **A late registration throws.** The pinned `bunit` checks every `Add` on its service collection and
   throws once the provider is built, so the mistake is loud. This ADR said the registration was
   ignored. Only a `TryAdd` of a type that is already registered is quiet.
3. **Direct calls exist.** As of this date 65 test files call `ConfigureDataGridListPageHost` (15 in
   MMCA.Common, 35 in MMCA.ADC, 15 in MMCA.Store, three of those being its `BunitTestBase.cs` files)
   and 88 call `SetRendererInfo` themselves (22, 34 and 19, plus 13 in MMCA.Helpdesk). Test classes in
   all four repos also call `Render<T>` directly, and `MudPaletteVariableTestsBase`,
   `SignInLinkPageTestsBase` and some test classes name bUnit types themselves, so a bUnit line change
   would not stay in one file.
   The Decision no longer carries the helper's count.
4. **Pins.** `bunit` is 2.16.3 in all four central package files and `AngleSharp` is 1.11.4
   (`MMCA.Common/Directory.Packages.props`). The `AngleSharp` pin is a security pin again, because
   `bunit` floors it one patch below the advisory fix.
5. **Ten consumer projects.** `MMCA.Store.Services.Tests` takes `bunit` and the package
   (`MMCA.Store/Tests/Services/MMCA.Store.Services.Tests/MMCA.Store.Services.Tests.csproj`) and runs
   in Store's CI subset. Store's architecture project holds a component test besides its fitness
   subclasses (`AuditHistoryLabelTests`), with `bunit` arriving through the package.
6. **Store's subclasses.** Catalog's, Identity's and Sales' `BunitTestBase.cs` each carry a copy of
   `ConfigurePhoneListPageHost`, and Sales' also registers `ICheckoutReturnLinks`. Catalog's was
   recorded as empty.
