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

## Context
Three test tiers in this workspace are decided in writing and one is not. ADR-015 gates **structure**
with NetArchTest. ADR-058 ships the **runtime conformance** suites as abstract bases in
`MMCA.Common.Testing` and scopes itself explicitly to contracts that only a booted host can prove
(`058-runtime-conformance-suites-as-a-package.md:20-29,36-39`). ADR-063 and ADR-092 ship the **browser**
tier as Playwright contracts and deploy gates (WCAG 2.1 AA scans, Core Web Vitals budgets). Between a
plain unit test over a handler and a Playwright run against a live stack sits the **component** tier:
render one Blazor page or component in process, drive it, assert on its markup. That tier exists in
all four code repos with a Blazor UI and was recorded nowhere. ADR-101 names the `Testing.*` packages only
to keep them out of the metapackage (`101-common-metapackage.md:69-73`), which decides their packaging
and nothing about the tier itself.

A component test is cheap to write and expensive to set up, and the expensive part is not per test.
It is a fixed set of choices that is the same answer in every repo: which bUnit line, which component
vendor's services, whether JSInterop is strict or loose, how a principal reaches both
`<AuthorizeView>` and a page that injects `AuthenticationStateProvider` directly, how
`IStringLocalizer<T>` resolves for ADR-027 markup, and when the renderer info is set. Getting one of
them wrong does not fail as a setup error: it fails as what looks like a bug in the page under test.
An unresolvable `IToastService`, a viewport that no browser answers so the card/grid choice comes down
to timing, or a test double silently replaced by the framework default because its registration ran
after the bUnit provider was frozen.

## Decision
Ship the component-test tier as a package. `MMCA.Common.Testing.UI`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/MMCA.Common.Testing.UI.csproj:3`) is one of the
`MMCA.Common.*` packages released in lockstep (`MMCA.Common/FACTS.md:20-21,51`), and its `BunitComponentTestBase`
fixes every choice above once, in one file.

- **bUnit v2, with the version-specific symbols isolated to this base.** The base derives from bUnit
  v2's `BunitContext`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs:40`),
  and its remarks state why: v2 is the line compatible with xUnit v3 and Microsoft Testing Platform,
  and derived test classes call `RenderUnderTest` / `RenderAs` and never touch the version-specific
  symbols, so a move off that line changes this file and no other
  (`BunitComponentTestBase.cs:32-37`). The line is pinned at `bunit` 2.15.2 in each repo's central
  package file (`MMCA.Common/Directory.Packages.props:348-349`,
  `MMCA.ADC/Directory.Packages.props:77`, `MMCA.Store/Directory.Packages.props:77`,
  `MMCA.Helpdesk/Directory.Packages.props:29`), and the
  package carries a direct `AngleSharp` reference that holds it at the central version, because the
  test helpers use AngleSharp DOM types (`MMCA.Common.Testing.UI.csproj:15-17`,
  `MMCA.Common/Directory.Packages.props:350-357`).
- **MudBlazor services plus the ADR-067 facades, registered once.** The constructor calls
  `Services.AddMudServices()` (`BunitComponentTestBase.cs:49`) and then
  `Services.AddCommonUiFacades()` (`:56`), which is the same call the production shell makes from
  `AddUIShared` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs:204`). That
  call registers `IToastService` -> `MudToastService`, `IAppDialogService` -> `MudAppDialogService`
  and `IPendingToastService` -> `PendingToastService` (the toast that survives a `forceLoad`
  navigation) with `TryAdd` (`DependencyInjection.cs:285-287`), so a component test resolves the vendor-neutral
  facades and exercises the real Mud-backed toast and dialog path. The pending-toast facade is not
  Mud-backed: it wraps `sessionStorage` through `IJSRuntime`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/PendingToastService.cs:7-13`), so under
  loose JSInterop its storage calls only return defaults. A test that wants a recording double registers
  one afterwards (last registration wins, `BunitComponentTestBase.cs:51-55`).
- **Loose JSInterop.** `JSInterop.Mode = JSRuntimeMode.Loose` (`:58`) so MudBlazor components that
  probe JS during render return default values instead of throwing (`:20-21`).
- **A mutable `AuthenticationStateProvider` that serves both consumption paths.** One
  `MutableAuthenticationStateProvider` instance is held by the base (`:45`), registered as the
  `AuthenticationStateProvider` singleton (`:66`), and implemented over a settable principal that
  notifies listeners (`:200-212`). `RenderAs` sets the principal and also adds the cascading
  `AuthenticationState`, so `<AuthorizeView>` and a directly injecting page agree (`:167-179`);
  `SetUser` changes it mid-test without a new render root (`:159`); the default is anonymous
  (`:43`, `:161-165`). Authorization is the real service: after `AddAuthorizationCore` (`:59`) the
  base registers `DefaultAuthorizationService` explicitly, because bUnit pre-registers a placeholder
  that throws and `AddAuthorizationCore` only TryAdds (`:61-65`). It evaluates what a view builds (its
  `Roles` and the default deny-anonymous policy), so a component test can assert a role denial
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Infrastructure/BunitComponentTestBaseAuthorizationTests.cs:16`).
  Principals come from
  the shipped `TestPrincipal` factory, which writes the user id under both `sub` and
  `ClaimTypes.NameIdentifier` because a real principal reaches a page under either name
  (`Infrastructure/TestPrincipal.cs:7,22-32`), plus an `InRole(role, userId)` shorthand for a
  single-role principal. The framework declares no role vocabulary of its own, so a test names the
  role its app uses (`TestPrincipal.cs:41`).
- **Open-generic `IStringLocalizer` for ADR-027 markup.** `Services.AddLogging()` and
  `Services.AddLocalization()` (`BunitComponentTestBase.cs:71-72`) let every component test render
  localized markup against the neutral resources in the component's own assembly with no per-test
  setup (`:68-70`). The base also registers `TimeProvider.System` with `TryAdd`, so a test that drives
  time registers its own clock (`:74-78`), and registers the `ViewerTimeZone` service the
  notification and session pages format instants with, also with `TryAdd`; under loose JSInterop its
  browser read returns null, so those pages render in UTC unless a test sets up the `getTimeZone`
  call itself (`:80-83`).
- **The ADR-042 capability defaults and the public link builder, as every head has them.** The
  constructor ends with `Services.AddDeviceCapabilityDefaults()` and a TryAdd of the browser-origin
  `IPublicLinkBuilder` (`NavigationPublicLinkBuilder`), the two registrations `AddUIShared` makes on
  every head, so a component that injects a capability contract or shares a link resolves the same
  defaults production starts from, and a test that wants another implementation registers it
  afterwards (`BunitComponentTestBase.cs:85-92`).
- **`SetRendererInfo` behind one helper, because its call ordering is load-bearing.**
  `ConfigureDataGridListPageHost` (`:122-140`) registers the list-page state services (`:127-128`),
  by default substitutes MudBlazor's `IBrowserViewportService` with a desktop double that answers
  every `fireImmediately` subscription with a 1280 x 800 `Lg` breakpoint, so `IsMobile` stays
  deterministically false and `IsLayoutKnown` turns true, since a page that never hears from the
  viewport renders neither layout (`:106-112`, `:130-133`, `:146-156`; `stubViewport: false` keeps
  the real service, `:125`; which is why `Moq` is a package dependency rather than a
  hand-written stub, `MMCA.Common.Testing.UI.csproj:19-23`), adds bUnit's persistent component state
  for the prerender boundary (`:136`), and calls `SetRendererInfo` **last** (`:139`). The rule is
  written where the helper is: `SetRendererInfo` builds and freezes the bUnit service provider, so any
  registration made after it is silently ignored and the page resolves the framework default instead
  of the test's double (`:100-103`). Fifty-four test files across MMCA.Common, MMCA.ADC and MMCA.Store
  call the helper today (twelve in MMCA.Common, thirty-two in MMCA.ADC, ten in MMCA.Store, none in
  MMCA.Helpdesk), and the package's own `DataGridListPageTestsBase` calls it on its first render
  (`Pages/DataGridListPageTestsBase.cs:143`).
- **The rest of the harness ships with it.** `RenderMudProviders` renders the popover, dialog and
  snackbar providers into the test's render root and returns handles (`:181-192`, `:194-198`);
  `BunitInteractionExtensions` expresses clicks and text reads over accessible text rather than CSS
  paths (`Infrastructure/BunitInteractionExtensions.cs:12-34`); `MarkupSnapshot` is a dependency-free
  golden-markup comparison that normalizes MudBlazor's per-render GUIDs
  (`Infrastructure/MarkupSnapshot.cs:22`); `FieldErrorAccessibilityExtensions` asserts that a field's
  validation error reaches assistive technology (an alert role, `aria-invalid`, and a description
  reference; `Infrastructure/FieldErrorAccessibilityExtensions.cs:7-12`); and the HTTP-facing doubles
  cover the UI service layer
  (`Infrastructure/UiHttpServiceHarness.cs:12`, `Infrastructure/CapturingHttpMessageHandler.cs:20`,
  `Infrastructure/StubTokenStorageService.cs:13`, `Infrastructure/HttpTestDoubles.cs:11`,
  `Infrastructure/ErrorSummaryExtensions.cs:10`). The package also ships six shared page-test bases
  over the base class (`Pages/ConfirmEmailPageTestsBase.cs:26`, `Pages/RoleAdminEditPageTestsBase.cs:22`,
  `Pages/RoleAdminListPageTestsBase.cs:21`, `Pages/DataGridListPageTestsBase.cs:28`,
  `Pages/DetailPageLoadStateTestsBase.cs:27`, `Pages/SignInLinkPageTestsBase.cs:29`), and for them it carries `AwesomeAssertions` and
  `xunit.v3.extensibility.core` into every consuming test project (`MMCA.Common.Testing.UI.csproj:24-27`).
  It also ships three fitness bases that are not component tests: the route-contract drift and
  menu-to-page guard bases (`Navigation/NavigationContractTestsBase.cs:36`,
  `Navigation/NavItemGuardContractTestsBase.cs:46`) and a MudBlazor palette-variable guard
  (`Theming/MudPaletteVariableTestsBase.cs:33`). The package description advertises the two
  navigation bases and does not name the palette guard (`MMCA.Common.Testing.UI.csproj:4`).
- **Adoption is a thin repo-local subclass, or the shipped base directly.** Nine consumer test
  projects take the package reference. Seven are component-test projects: ADC Conference, Identity
  and Engagement
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/MMCA.ADC.Conference.UI.Tests.csproj:12`,
  `.../Identity/MMCA.ADC.Identity.UI.Tests/MMCA.ADC.Identity.UI.Tests.csproj:12`,
  `.../Engagement/MMCA.ADC.Engagement.UI.Tests/MMCA.ADC.Engagement.UI.Tests.csproj:12`), Store
  Catalog, Sales and Identity
  (`MMCA.Store/Tests/Modules/Catalog/MMCA.Store.Catalog.UI.Tests/MMCA.Store.Catalog.UI.Tests.csproj:12`,
  `.../Sales/MMCA.Store.Sales.UI.Tests/MMCA.Store.Sales.UI.Tests.csproj:12`,
  `.../Identity/MMCA.Store.Identity.UI.Tests/MMCA.Store.Identity.UI.Tests.csproj:12`), and the
  MMCA.Helpdesk UI host's tests
  (`MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/MMCA.Helpdesk.UI.Web.Tests.csproj:13`).
  The other two are the ADC and Store architecture test projects, which subclass the navigation and
  palette fitness bases
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/MMCA.ADC.Architecture.Tests.csproj:63`,
  `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/MMCA.Store.Architecture.Tests.csproj:50`).
  MMCA.Common's own UI tests take it by project reference
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/MMCA.Common.UI.Tests.csproj:23`). Each repo's
  subclass carries only what its head owns and nothing shared: Store Catalog's is empty, because the
  base registers the capability defaults and the link builder its pages need
  (`MMCA.Store/Tests/Modules/Catalog/MMCA.Store.Catalog.UI.Tests/BunitTestBase.cs:10-14`), ADC
  Conference's adds inert configuration and the services its pages inject (session schedule, HTTP
  client settings, an inert session-asset service, an inert event lookup), plus a
  `TimeProvider.System` registration (`:48`) that repeats the base's own TryAdd default. Those
  registrations live in one internal static `AddConferencePageDefaults(IServiceCollection)` that the
  constructor calls, so a test class that derives a shared framework page base instead calls the
  same method
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/BunitTestBase.cs:24,32-71`), ADC
  Identity's adds what the profile's two shared account buttons need (a faked HTTP client factory and
  token storage, `IAccountUIService` and `SignOutNavigator`,
  `MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.UI.Tests/BunitTestBase.cs:18-29`), and
  MMCA.Common's adds the layout-chrome services only its own tests render (`ThemeService`,
  `ICultureApplier`), a preference reader for a user who stored none with a TryAdd of
  `PostSignInNavigator`, the not-found page's always-false `IForbiddenReExecutionDetector` and a TryAdd
  of `SignOutNavigator`, which the layout chrome and the gates sign out through, and its static
  constructor raises bUnit's static `DefaultWaitTimeout` from 1 s to 5 s, so a test that holds a
  JSInterop call open does not lose it to the bound on a loaded machine
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/BunitTestBase.cs:20-55`). ADC Engagement and
  MMCA.Helpdesk have no subclass: their test classes derive from `BunitComponentTestBase` directly
  (`MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Pages/SessionLive/SessionLiveQuestionPanelTests.cs:22`,
  `MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/Pages/TicketsPageTests.cs:28`).

Every consumer project sits in a gating CI set, so the tier runs on every pull request rather than
on a schedule: ADC's and Store's six UI test projects and two architecture projects through their CI
subsets (`MMCA.ADC/MMCA.ADC.CI.slnf:46,53,59,62`, `MMCA.Store/MMCA.Store.CI.slnf:40,46,52,53`), and
MMCA.Helpdesk's, whose Blazor UI host runs on MudBlazor and `MMCA.Common.UI`
(`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/MMCA.Helpdesk.UI.Web.csproj:1,3,11`), through
the full solution its required build-and-test job runs (`MMCA.Helpdesk/MMCA.Helpdesk.slnx:32`,
`MMCA.Helpdesk/.github/workflows/ci.yml:166`). The tier is adopted in all four repos with a Blazor UI.

## Rationale
- **The setup is what a component test gets wrong, so the setup is what the framework should own.**
  Every item in the Decision is a choice with one correct answer per repo and a failure mode that
  reads as a defect in the page under test. Shipping them as a base class turns "remember every
  setup rule" into "inherit the base", the same invariant-over-discipline posture ADR-015 takes for
  structure and ADR-058 takes for runtime contracts.
- **One freeze rule, one call site.** The `SetRendererInfo` ordering constraint cannot be enforced by
  the compiler, so the next best thing is to have exactly one place that gets it right and a helper
  name that says when to call it (`BunitComponentTestBase.cs:95-121`).
- **The version boundary is a single file.** Isolating `BunitContext` and `Render<T>` behind
  `RenderUnderTest` / `RenderAs` means a bUnit line change is a framework edit, not a sweep across
  every UI test class in four repos (`:32-37`).
- **Test-time and run-time resolve the same facades.** Because the base calls the production
  `AddCommonUiFacades` rather than registering its own doubles (`:56`,
  `MMCA.Common.UI/DependencyInjection.cs:204,285-287`), a component test asserts against the real
  toast and dialog implementations ADR-067 put behind those interfaces, and a test that wants to
  assert on a toast opts into a double explicitly.
- **A package matches how every other shipped test tier is delivered.** Runtime conformance
  (ADR-058), accessibility (ADR-063) and web vitals (ADR-092) all ship as consumable contracts rather
  than as copied snippets, and a package inherits the lockstep release policy (ADR-016) so the tier
  moves with the framework it tests (`FACTS.md:16-18`).

## Trade-offs
- **Loose JSInterop proves nothing about JS.** A component test can render a component that calls a
  JS module which does not exist, because the loose mode answers with defaults
  (`BunitComponentTestBase.cs:58`). Only the browser tier (ADR-063, ADR-092) catches that.
- **Authorization in this tier answers on what the view declares, not on the permission registry.**
  The real `DefaultAuthorizationService` evaluates a view's `Roles` and the default deny-anonymous
  policy (`:61-65`), so a component test can assert a role denial, but a render never runs the
  application's permission checks; permission behavior belongs to the handler and API tiers.
- **The frozen-provider rule is a convention, not a compiler error.** Nothing fails a test that
  registers a service after `SetRendererInfo`; the symptom is the framework default resolving quietly
  in place of the double (`:100-103`), which is exactly the failure the helper exists to prevent and
  cannot prevent for a test that bypasses it.
- **Nothing enforces adoption.** No fitness rule requires a UI test project to subclass the shared
  base, so a new project can still re-derive the block; the only inventory is a search.
- **The base pulls MudBlazor and Moq into every consuming test project**
  (`MMCA.Common.Testing.UI.csproj:18,23`), so a repo that wanted a different mocking library in its UI
  tests still takes Moq transitively, and a non-MudBlazor UI could not use this base at all.
- **The bUnit version is pinned per repo, not by the package.** The package references `bunit` without
  a version (`MMCA.Common.Testing.UI.csproj:15`), and every consuming component-test project references
  `bunit` directly as well
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/MMCA.ADC.Conference.UI.Tests.csproj:10`),
  so each repo's central package file names the number
  (`MMCA.Common/Directory.Packages.props:349`, `MMCA.ADC/Directory.Packages.props:77`,
  `MMCA.Store/Directory.Packages.props:77`, `MMCA.Helpdesk/Directory.Packages.props:29`; MMCA.Helpdesk's
  file also names `MMCA.Common.Testing.UI` at `:97`, which its UI test project references), so four
  files have to agree. The `AngleSharp` pin does not spread that way: it is named once, in
  `MMCA.Common/Directory.Packages.props:358`, and reaches consumers transitively through the
  package's own direct reference (`MMCA.Common.Testing.UI.csproj:17`); MMCA.Common's own UI tests
  take a direct reference as well
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/MMCA.Common.UI.Tests.csproj:14`). It is a
  compatibility hold rather than a security pin: `bunit` 2.15.2 already floors `AngleSharp` at
  1.10.1, above the advisory fix, and the central version is 1.11.3, which the lock file requests
  and resolves (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/packages.lock.json:5-10,17-29`).
  It is still constrained by the `bunit` number: an `AngleSharp` that adds an interface member an
  older `bunit` build does not implement fails every `Find` with a `TypeLoadException`, which is why
  the central file's comment ties the two together and asks that the current `bunit` be confirmed
  to load against a new version before it is raised (`MMCA.Common/Directory.Packages.props:350-357`).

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
**The decision and the mechanism are unchanged.** One trade-off's premise was wrong. "The bUnit
version is pinned per repo" said the `AngleSharp` advisory pin has to be repeated across the three
central package files the way the `bunit` version is. It does not. `bunit` is named in all three
(`MMCA.Common/Directory.Packages.props:206`, `MMCA.ADC/Directory.Packages.props:31`,
`MMCA.Store/Directory.Packages.props:51`) because every consuming UI test project takes a direct
`bunit` reference of its own
(`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/MMCA.ADC.Conference.UI.Tests.csproj:10`).
`AngleSharp` is named only in MMCA.Common (`MMCA.Common/Directory.Packages.props:210`), where it
versions the package's own direct reference (`MMCA.Common.Testing.UI.csproj:15`); no consumer repo
pins it in a central package file or a project file, so consumers inherit the patched version with
the package. The trade-off now says so. Citation anchors elsewhere in the record were refreshed at
the same time with no change of substance.

## Revision (2026-09-19)
**The decision and the mechanism are unchanged.** Four facts had drifted since the record was
written. The `bunit` line is now pinned at 2.11.3, not 2.9.0, and all three central package files
still agree on that number (`MMCA.Common/Directory.Packages.props:233`,
`MMCA.ADC/Directory.Packages.props:31`, `MMCA.Store/Directory.Packages.props:55`). `TestPrincipal`
no longer carries an ADC-specific `Organizer` shorthand: it exposes a generic
`InRole(string role, string userId = "1")` whose remarks state that the framework declares no role
vocabulary, so a test names the role its own app uses
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/TestPrincipal.cs:34-42`).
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
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs:56-62`).
A shipped test pins it: a principal outside an `<AuthorizeView>`'s role is denied
(`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Infrastructure/BunitComponentTestBaseAuthorizationTests.cs:16`).
The Decision bullet and the authorization trade-off now say so: a component test can assert a role
denial, and only the application's permission checks stay with the handler and API tiers.

Four facts were also corrected. The base registers `TimeProvider.System` with `TryAdd`
(`BunitComponentTestBase.cs:71-75`). `ConfigureDataGridListPageHost` has twenty-five calling test files,
not twenty-two (two in MMCA.Common, fifteen in MMCA.ADC, eight in MMCA.Store). ADC Engagement has no
repo-local subclass; its test classes derive from the shipped base directly
(`MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Pages/SessionLive/SessionLiveQuestionPanelTests.cs:20`).
MMCA.Helpdesk does have a Blazor UI host
(`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/MMCA.Helpdesk.UI.Web.csproj:1,3,11`) with no
component tests, so the tier is in three of the four repos with a Blazor UI, not in every one. Two
omissions are recorded here rather than added to the inventory: the package also ships shared
page-test bases under `Pages/` (`ConfirmEmailPageTestsBase`, `RoleAdminEditPageTestsBase`,
`RoleAdminListPageTestsBase`), and for them it carries `AwesomeAssertions` and `xunit.v3.extensibility.core`
into every consuming test project alongside MudBlazor and Moq (`MMCA.Common.Testing.UI.csproj:22-25`). Citation anchors in the current-state sections were
refreshed (`BunitComponentTestBase.cs`, `DependencyInjection.cs:121,181-184`, the three central
package files, `FACTS.md:42`, `MMCA.ADC.CI.slnf:43,50,56`, the ADC Conference subclass at
`BunitTestBase.cs:25-61`, ADR-058).

## Revision (2026-10-06)
**The decision and the mechanism are unchanged.** Three facts were corrected.
- `ConfigureDataGridListPageHost` has thirty-two calling test files, not twenty-five (three in
  MMCA.Common, nineteen in MMCA.ADC, ten in MMCA.Store).
- The base also registers `ViewerTimeZone` with `TryAdd`; under loose JSInterop its browser read
  returns null, so pages that format instants with it render in UTC unless a test sets up
  `getTimeZone`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs:78-81`).
- The ADC Conference subclass also registers an inert `IEventLookupService`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/BunitTestBase.cs:67`), so its
  inventory now lists it. The facts recorded in the 2026-10-01 revision now sit at
  `BunitComponentTestBase.cs:57-63` (authorization) and `:72-76` (`TimeProvider`).

Citation anchors in the current-state sections were re-verified against current source and refreshed
(`BunitComponentTestBase.cs`, `MMCA.Common.Testing.UI.csproj`, `DependencyInjection.cs:159,227-230`,
`MMCA.Common/Directory.Packages.props:234-235,240`, `MMCA.Common.UI.Tests.csproj:27`, the ADC
Conference subclass at `BunitTestBase.cs:24-68`).

## Revision (2026-10-07)
**The decision and the mechanism are unchanged.** Re-verified against current source: `bunit` is
still pinned at 2.11.3 in all three central package files, and the `AngleSharp` pin is still named
only in MMCA.Common's. Only the MMCA.Store anchor for the `bunit` pin moved.
1. Anchors re-verified against current source: `MMCA.Store/Directory.Packages.props:54` (was `:58`,
   in the Decision bullet and the per-repo pin trade-off), `MMCA.Common/Directory.Packages.props:234-235,240`
   and `MMCA.ADC/Directory.Packages.props:32` (unchanged).

## Revision (2026-10-21)
**The decision and the mechanism are unchanged.** Re-verified against current source: the `AngleSharp`
pin is still named only in MMCA.Common's central package file (no ADC or Store props or project file
names it), and six of the seven `Infrastructure/*.cs` helper-inventory anchors are exact (only
`MarkupSnapshot.cs` moved). The `bunit` number, the pin's file count, the helper's call-site count and
two inventories moved.
1. `bunit` is pinned at 2.12.5, not 2.11.3, and the files still agree
   (`MMCA.Common/Directory.Packages.props:242`, `MMCA.ADC/Directory.Packages.props:32`,
   `MMCA.Store/Directory.Packages.props:54`).
2. A fourth central package file names it: `MMCA.Helpdesk/Directory.Packages.props:32` pins `bunit`
   2.12.5 and `:94` pins `MMCA.Common.Testing.UI`, although no Helpdesk project references either
   package. The per-repo pin trade-off now says four files have to agree, not three.
3. `ConfigureDataGridListPageHost` has thirty-eight calling test files, not thirty-two (five in
   MMCA.Common, twenty-three in MMCA.ADC, ten in MMCA.Store). One further ADC file names the helper
   only in a comment and is not counted.
4. `AddCommonUiFacades` registers a third facade, `IPendingToastService` -> `PendingToastService`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs:242`), which the Decision
   bullet now lists. It is not Mud-backed (it wraps `sessionStorage` through `IJSRuntime`,
   `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/PendingToastService.cs:7-13`), so the
   real-path claim is scoped to the toast and dialog pair.
5. The viewport substitution is a default, not unconditional: `ConfigureDataGridListPageHost` takes
   `stubViewport` (default true), and `false` keeps MudBlazor's real service
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs:114,119-122`).
6. The package also ships `FieldErrorAccessibilityExtensions`, which asserts that a field's validation
   error is exposed to assistive technology
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/FieldErrorAccessibilityExtensions.cs:12`);
   the helper inventory now lists it. The inventory also now lists the three shared page-test bases
   under `Pages/` and the `AwesomeAssertions` / `xunit.v3.extensibility.core` references they bring
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/MMCA.Common.Testing.UI.csproj:24-27`), which
   the 2026-10-01 revision recorded outside it.
7. Anchors re-verified against current source: `MMCA.Common/Directory.Packages.props:241-242,247`
   (were `:234-235,240`), `DependencyInjection.cs:167` (was `:159`), `DependencyInjection.cs:238-242`
   (was `:227-230`), `Infrastructure/MarkupSnapshot.cs:22` (was `:21`),
   `MMCA.Store/Directory.Packages.props:54` and `MMCA.ADC/Directory.Packages.props:32` (unchanged).

## Revision (2026-10-26)
**The decision and the mechanism are unchanged.** Re-verified against current source: the `AngleSharp`
pin is still named only in MMCA.Common's central package file (no ADC or Store props, project or
targets file names it) and still reaches consumers through the package's direct reference
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/MMCA.Common.Testing.UI.csproj:15-17`); no Helpdesk
project references `bunit` or the package; the "fifteen hand-rolled copies" remark still stands
(`BunitComponentTestBase.cs:92-93`). The `bunit` number, the `AngleSharp` number and the helper's
call-site count moved.
1. `bunit` is pinned at 2.13.3, not 2.12.5, and all four central package files agree
   (`MMCA.Common/Directory.Packages.props:298`, `MMCA.ADC/Directory.Packages.props:32`,
   `MMCA.Store/Directory.Packages.props:59`, `MMCA.Helpdesk/Directory.Packages.props:32`).
2. `ConfigureDataGridListPageHost` has thirty-nine calling test files, not thirty-eight (five in
   MMCA.Common, twenty-four in MMCA.ADC, ten in MMCA.Store, none in MMCA.Helpdesk). One ADC file
   calls it twice, and one further ADC file names the helper only in a comment and is not counted.
3. `AngleSharp` is pinned at 1.8.6 (`MMCA.Common/Directory.Packages.props:306`), the floor `bunit`
   2.13.3 declares (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/packages.lock.json:17-23`).
   The pin is coupled to `bunit`, not only to the advisory: 1.8.6 under `bunit` 2.12.5 throws a
   `TypeLoadException` in every `Find`, so the two move together
   (`MMCA.Common/Directory.Packages.props:303-305`). The per-repo pin trade-off now says so.
4. Anchors re-verified against current source: `MMCA.Common/Directory.Packages.props:297-298,306`
   (were `:241-242,247`), `MMCA.Store/Directory.Packages.props:59` (was `:54`), `MMCA.Common/FACTS.md:19-20,46`
   (was `:19,42`), `058-runtime-conformance-suites-as-a-package.md:14-22,30-32` (was `:12-16,24-27`),
   `101-common-metapackage.md:58-61` (was `:55`), `MMCA.ADC/Directory.Packages.props:32` and
   `MMCA.Helpdesk/Directory.Packages.props:32,94` (unchanged).

## Revision (2026-11-23)
**The decision and the mechanism are unchanged.** Re-verified against current source: the base's
constructor, authorization wiring, freeze rule and helper body behave as recorded; the `AngleSharp`
pin is still named only in MMCA.Common's central package file; no Helpdesk project references
`bunit` or the package; all six consumer UI test projects still sit in the gating CI subsets. The
`bunit` and `AngleSharp` numbers, the helper's call-site count, two subclass descriptions and the
page-test base inventory moved, and one recorded remark is gone from source.
1. `bunit` is pinned at 2.15.2, not 2.13.3, and all four central package files agree
   (`MMCA.Common/Directory.Packages.props:375`, `MMCA.ADC/Directory.Packages.props:79`,
   `MMCA.Store/Directory.Packages.props:79`, `MMCA.Helpdesk/Directory.Packages.props:29`).
2. `AngleSharp` is pinned at 1.10.5 (`MMCA.Common/Directory.Packages.props:383`), which is now above
   the 1.10.1 floor `bunit` 2.15.2 declares, not equal to it
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/packages.lock.json:5-10,23`). The per-repo pin
   trade-off now says the pin is constrained by `bunit` rather than equal to its floor.
3. `ConfigureDataGridListPageHost` has forty-six calling test files, not thirty-nine (eight in
   MMCA.Common, twenty-eight in MMCA.ADC, ten in MMCA.Store, none in MMCA.Helpdesk). One ADC file
   calls it twice
   (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Questions/QuestionListTests.cs`),
   and the package's own `DataGridListPageTestsBase` calls it on first render
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Pages/DataGridListPageTestsBase.cs:143`).
4. The "fifteen hand-rolled copies" remark that the 2026-10-26 revision recorded no longer exists in
   `BunitComponentTestBase.cs`; the Decision bullet no longer cites it.
5. The package ships six page-test bases, not three: `DataGridListPageTestsBase<TPage, TDto>`
   (`Pages/DataGridListPageTestsBase.cs:28`), `DetailPageLoadStateTestsBase<TPage, TId, TDto>`
   (`Pages/DetailPageLoadStateTestsBase.cs:27`) and `SignInLinkPageTestsBase`
   (`Pages/SignInLinkPageTestsBase.cs:29`) join the three already listed.
6. Store Catalog's subclass is no longer empty: it registers the device-capability defaults and the
   browser-origin `IPublicLinkBuilder`
   (`MMCA.Store/Tests/Modules/Catalog/MMCA.Store.Catalog.UI.Tests/BunitTestBase.cs:21-22`).
7. ADC Conference's registrations moved into an internal static `AddConferencePageDefaults` that the
   constructor calls and that a test class deriving a framework page base calls itself
   (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/BunitTestBase.cs:26,34-78`); the
   inventory is unchanged and its `TimeProvider.System` registration is at `:55`.
8. Anchors re-verified against current source:
   `MMCA.Common/Directory.Packages.props:374-375,376-382,383` (were `:297-298,303-305,306`),
   `MMCA.ADC/Directory.Packages.props:79` (was `:32`), `MMCA.Store/Directory.Packages.props:79` (was
   `:59`), `MMCA.Helpdesk/Directory.Packages.props:29,96` (were `:32,94`),
   `BunitComponentTestBase.cs:89-92,110-128,113,115-116,118-121,124,127,131,133-137,139-151,153-164,166-170,172-184`
   (the freeze rule ends one line sooner, the `MudProviderHandles` range now starts at its doc summary
   `:166` and ends at `:170` (was `:168-171`), and every other range sits one line earlier than
   recorded), `DependencyInjection.cs:185,276-280` (were `:167,238-242`),
   `Infrastructure/HttpTestDoubles.cs:11` (was `:12`), `MMCA.Common.UI.Tests.csproj:23` (was `:27`),
   `MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/BunitTestBase.cs:25-46` (was `:25-42`),
   `SessionLiveQuestionPanelTests.cs:22` (was `:20`), `MMCA.ADC/MMCA.ADC.CI.slnf:46,53,59` (were
   `:43,50,56`), `MMCA.Common/FACTS.md:16-18,20-21,51` (were `:15-17,19-20,46`),
   `058-runtime-conformance-suites-as-a-package.md:16-25,32-35` (was `:14-22,30-32`),
   `101-common-metapackage.md:63-66` (was `:58-61`), and `MMCA.Store/MMCA.Store.CI.slnf:40,46,52`
   (unchanged).

## Revision (2026-12-06)
**The decision is unchanged; its reach and part of the mechanism moved.** Re-verified against current
source: `bunit` is still pinned at 2.15.2 in all four central package files; the base's constructor,
authorization wiring, freeze rule and helper body behave as recorded; the six `Pages/` bases are
exact; the `AngleSharp` pin is still named only in MMCA.Common's central package file. The tier now
gates in all four repos, the base took over two registrations from the subclasses, and several
counts and inventories moved.
1. MMCA.Helpdesk has a UI test project. `MMCA.Helpdesk.UI.Web.Tests` references `bunit` and the
   package (`MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/MMCA.Helpdesk.UI.Web.Tests.csproj:10,13`),
   derives the shipped base directly (`.../Pages/TicketsPageTests.cs:27`), and runs in the required
   build-and-test job through the full solution (`MMCA.Helpdesk/MMCA.Helpdesk.slnx:32`,
   `MMCA.Helpdesk/.github/workflows/ci.yml:166`). The Context, the adoption paragraph and the version
   boundary rationale now say four repos, not three, and the per-repo pin trade-off (which already
   said four files have to agree) no longer says that no Helpdesk project references `bunit` or the
   package: its UI test project references both.
2. The base registers the ADR-042 device-capability defaults and the browser-origin
   `IPublicLinkBuilder` itself
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs:85-92`),
   so no subclass adds them: Store Catalog's subclass is empty again
   (`MMCA.Store/Tests/Modules/Catalog/MMCA.Store.Catalog.UI.Tests/BunitTestBase.cs:14`), ADC
   Conference's says the two come from the base
   (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/BunitTestBase.cs:36-38`), and
   MMCA.Common's registers neither. A new Decision bullet records the registration, the ADR-042
   entry under Related now names the base, and the Rationale no longer counts the setup rules as
   six.
3. MMCA.Common's subclass also TryAdds `SignOutNavigator`
   (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/BunitTestBase.cs:39`); its inventory now
   lists it.
4. The viewport double is no longer inert: it answers every `fireImmediately` subscription with a
   1280 x 800 `Lg` breakpoint, so `IsMobile` stays false and `IsLayoutKnown` turns true
   (`BunitComponentTestBase.cs:106-112,146-156`).
5. `AngleSharp` is held at 1.11.0, not 1.10.5 (`MMCA.Common/Directory.Packages.props:338`), and the
   lock file requests and resolves 1.11.0 against `bunit` 2.15.2's 1.10.1 floor
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/packages.lock.json:5-10,23`). The central
   comment was rewritten and is current (`MMCA.Common/Directory.Packages.props:330-337`): it calls
   the version a compatibility hold rather than a security pin and gives the direct reference's
   reason as the test helpers' use of AngleSharp DOM types. The Decision bullet and the trade-off
   now say so, and the trade-off's "comment has not kept up" sentence is gone. MMCA.Common's UI tests
   also take a direct reference (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/MMCA.Common.UI.Tests.csproj:14`).
6. Nine consumer test projects take the package reference, not six: the six ADC and Store UI test
   projects, MMCA.Helpdesk's, and the ADC and Store architecture test projects
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/MMCA.ADC.Architecture.Tests.csproj:63`,
   `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/MMCA.Store.Architecture.Tests.csproj:50`),
   which subclass the package's navigation and palette fitness bases
   (`Navigation/NavigationContractTestsBase.cs:36`, `Navigation/NavItemGuardContractTestsBase.cs:46`,
   `Theming/MudPaletteVariableTestsBase.cs:33`). The harness inventory now lists those three bases;
   the package description names only the two navigation bases
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/MMCA.Common.Testing.UI.csproj:4`).
7. `ConfigureDataGridListPageHost` has fifty-one calling test files, not forty-six (twelve in
   MMCA.Common, twenty-nine in MMCA.ADC, ten in MMCA.Store, none in MMCA.Helpdesk). Two ADC files
   call it twice (`QuestionListTests.cs` and `PublicSessionListMyScheduleTests.cs`); files that name
   the helper only in a comment are not counted.
8. Anchors re-verified against current source: `MMCA.Common/Directory.Packages.props:328-329,330-337,338`
   (were `:374-375,376-382,383`), `MMCA.ADC/Directory.Packages.props:77` (was `:79`),
   `MMCA.Store/Directory.Packages.props:77` (was `:79`), `MMCA.Helpdesk/Directory.Packages.props:29,95`
   (were `:29,96`), `BunitComponentTestBase.cs:20-21,32-37,40,43,45,49,51-55,56,58,59,61-65,66,68-70,71-72,74-78,80-83,95-121,100-103,122-140,125,127-128,130-133,136,139,159,161-165,167-179,181-192,194-198,200-212`
   (were `:18-19,30-35,38,41,43,47,49-53,54,56,57,59-63,64,66-68,69-70,72-76,78-81,84-103,89-93,110-128,113,115-116,118-121,124,127,131,133-137,139-151,153-164,166-170,172-184`),
   `DependencyInjection.cs:194,295-299` (were `:185,276-280`),
   `MMCA.ADC.Engagement.UI.Tests.csproj:12` (was `:11`), the ADC Conference subclass at
   `BunitTestBase.cs:24,32-71` and `:48` (were `:26,34-78` and `:55`), MMCA.Common's subclass at
   `BunitTestBase.cs:18-45` (was `:25-46`), `MMCA.ADC/MMCA.ADC.CI.slnf:46,53,59,62` and
   `MMCA.Store/MMCA.Store.CI.slnf:40,46,52,53` (the architecture projects added),
   `058-runtime-conformance-suites-as-a-package.md:19-27,35-37` (was `:16-25,32-35`),
   `101-common-metapackage.md:68-71` (was `:63-66`), `Pages/DataGridListPageTestsBase.cs:143`,
   `MMCA.Common.UI.Tests.csproj:23` and
   `MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/MMCA.Helpdesk.UI.Web.csproj:1,3,11`
   (unchanged).

## Revision (2026-12-08)
**The decision and the mechanism are unchanged.** Re-verified against current source: `bunit` is
still pinned at 2.15.2 in all four central package files (`MMCA.Common/Directory.Packages.props:331`,
`MMCA.ADC/Directory.Packages.props:77`,
`MMCA.Store/Directory.Packages.props:77`, `MMCA.Helpdesk/Directory.Packages.props:29`, and
MMCA.Helpdesk's file still names `MMCA.Common.Testing.UI` at `:95`); `AddCommonUiFacades` still
registers the three facades with `TryAdd`; the `AngleSharp` central comment's content is unchanged
(a compatibility hold, the 1.10.1 floor, the 1.8.6 / 2.12.5 `TypeLoadException` history and the
"confirm the current bUnit still loads" rule); `AngleSharp` is still named only in MMCA.Common's
central package file. The `AngleSharp` number and several anchors moved.
1. `AngleSharp` is held at 1.11.1, not 1.11.0 (`MMCA.Common/Directory.Packages.props:340`), and the
   lock file requests and resolves 1.11.1 for both target frameworks against `bunit` 2.15.2's 1.10.1
   floor (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/packages.lock.json:5-10,23,268-272,286`).
   The per-repo pin trade-off now says 1.11.1.
2. Anchors re-verified against current source: `MMCA.Common/Directory.Packages.props:330-331`
   (were `:328-329`) and `:331` (was `:329`), `MMCA.Common/Directory.Packages.props:332-339` (was `:330-337`),
   `MMCA.Common/Directory.Packages.props:340` (was `:338`), `DependencyInjection.cs:205` (was `:194`),
   `DependencyInjection.cs:308-310` (was `:295-299`, which now falls inside the method's XML doc
   comment), `BunitComponentTestBase.cs:49,56,85-92`,
   `MMCA.Common.Testing.UI/packages.lock.json:5-10,17-29`, `MMCA.ADC/Directory.Packages.props:77`,
   `MMCA.Store/Directory.Packages.props:77` and `MMCA.Helpdesk/Directory.Packages.props:29,95`
   (unchanged).

## Revision (2026-12-18)
**The decision and the mechanism are unchanged.** Re-verified against current source: `bunit` is
still pinned at 2.15.2 in all four central package files, `AngleSharp` is still held at 1.11.1 and
named only in MMCA.Common's central package file, and the base's constructor, freeze rule and helper
body behave as recorded. The helper's call-site count, one subclass inventory, the scope of one
trade-off sentence and several anchors moved.
1. `ConfigureDataGridListPageHost` has fifty-four calling test files, not fifty-one (twelve in
   MMCA.Common, thirty-two in MMCA.ADC, ten in MMCA.Store, none in MMCA.Helpdesk). Three ADC files
   call it more than once: `PublicSessionListMyScheduleTests.cs` three times, `QuestionListTests.cs`
   and `AttendeeSearchPanelRoleTests.cs` twice each. Files that name the helper only in a comment are
   not counted.
2. MMCA.Common's subclass has a static constructor that sets `BunitContext.DefaultWaitTimeout` to 5 s,
   from bUnit's 1 s default
   (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/BunitTestBase.cs:19-24`); its inventory now
   lists it. The shipped base does not set it, so consumer repos keep bUnit's default.
3. The per-repo pin trade-off said every consuming test project references `bunit` directly. Only the
   seven component-test projects do: the ADC and Store architecture test projects reference
   `MMCA.Common.Testing.UI` without it
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/MMCA.ADC.Architecture.Tests.csproj:63`,
   `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/MMCA.Store.Architecture.Tests.csproj:50`).
   Four central package files still have to agree.
4. Anchors re-verified against current source: `MMCA.Common/Directory.Packages.props:336-337,338-345,346`
   (were `:330-331,332-339,340`), MMCA.Common's subclass at `BunitTestBase.cs:19-53` (was `:18-45`),
   `MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/Pages/TicketsPageTests.cs:28` (was `:27`),
   `058-runtime-conformance-suites-as-a-package.md:20-29,36-39` (was `:19-27,35-37`),
   `101-common-metapackage.md:69-73` (was `:68-71`), and `MMCA.ADC/Directory.Packages.props:77`,
   `MMCA.Store/Directory.Packages.props:77` and `MMCA.Helpdesk/Directory.Packages.props:29,95`
   (unchanged).

## Revision (2026-12-24)
The decision and the shared base are unchanged. Two subclasses and one pin moved.
1. **Shared account buttons bring their services with them.** The framework now ships
   `DownloadMyDataButton` and `DeleteMyAccountButton` ([ADR-076](076-data-subject-export.md)) and tests
   them itself
   (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Components/Account/DeleteMyAccountButtonTests.cs`,
   `DownloadMyDataButtonTests.cs`). An app test that renders a page holding one gets the real button, so
   the test registers what `AddUIShared` would: ADC Identity does it once in its subclass
   (`MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.UI.Tests/BunitTestBase.cs:18-29`), over a faked
   HTTP client. Store does it in the one test class that needs it
   (`MMCA.Store/Tests/Modules/Identity/MMCA.Store.Identity.UI.Tests/Pages/Users/Profile/YourDataCardTests.cs`).
2. MMCA.Common's subclass also registers a preference reader and `PostSignInNavigator`, because every
   sign-in page now leaves through that navigator (`BunitTestBase.cs:42-45`).
3. `AngleSharp` is held at 1.11.3 (`MMCA.Common/Directory.Packages.props:358`); `bunit` stays at 2.15.2.
