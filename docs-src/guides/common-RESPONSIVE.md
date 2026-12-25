# Responsive Design & Cross-Browser Support (rubric §22)

_As of: 2026-12-24 (framework v1.354.0)._

This document is the **supported-device and browser matrix** for the shared `MMCA.Common.UI`
component library. It makes the responsive contract explicit (rubric section 22) so consumers know which
viewports, touch-target sizes, and browser engines the framework targets and gates.

## Breakpoints

The framework keeps C# viewport detection and CSS media queries aligned around two thresholds: the
MudBlazor `960px` grid-vs-card switch and the CSS `1024px` desktop floor. (One rule in `wwwroot/app.css` uses
`599.98px`: a snackbar spans the phone width below it.)

| Layer | Constant / query | Threshold | Purpose |
|-------|------------------|-----------|---------|
| C# (MudBlazor) | `BreakpointConstants.IsMobileBreakpoint` (`Source/Presentation/MMCA.Common.UI/Common/BreakpointConstants.cs:16`) | `Xs`/`Sm`, i.e. `< 960px` | Switches list pages between desktop data grids and mobile card layouts (`DataGridListPageBase` sets `IsMobile` from the viewport breakpoint; `ListPageShell` renders neither layout until the first measurement arrives) |
| CSS | `@media (max-width: 1023.98px)` (`wwwroot/app.css`) | `<= 1023.98px` | Mobile data-grid behaviors (column hiding, pager wrap, horizontal scroll), 48px touch targets, snackbar minimum width, and its position below the mobile header with a raised z-index |
| CSS | `@media (max-width: 1023.98px)` (`Layout/MainLayout.razor.css`) | `<= 1023.98px` | Hamburger navigation: the app bar is hidden (its actions move to the NavMenu top row) and content padding tightens |
| CSS | `@media (min-width: 1024px)` (`Layout/MainLayout.razor.css`, `Layout/NavMenu.razor.css`, `wwwroot/app.css`) | `>= 1024px` | Persistent sidebar (nav toggler and backdrop hidden), desktop auth-page top margin, desktop full-bleed margins |

> The C# `960px` mobile cutoff and the CSS `1023.98px` cutoff intentionally differ: `960px` is the
> MudBlazor grid-vs-card switch, while the `1023.98px` band carries the hamburger navigation and the
> broader "small-screen polish" rules (touch targets, pager wrap). The persistent sidebar starts at the
> `1024px` desktop floor.

## Supported devices

| Class | Reference width | Layout |
|-------|-----------------|--------|
| Phone | 360-599px | Card lists, hamburger navigation, stacked forms, 48px touch targets |
| Tablet | 600-959px | Card lists (still mobile per the 960px cutoff), hamburger navigation, small-screen polish |
| Small laptop / landscape tablet | 960-1023px | Data grids, hamburger navigation, small-screen polish (touch targets, pager wrap) |
| Laptop / desktop | 1024px and up | Data grids, persistent sidebar, multi-column detail layouts |
| Large desktop | 1920px and up | No dedicated breakpoint; detail cards stay capped by `--mmca-content-max-width` (700px) |

What the `ui-e2e` job checks at these widths, against the gallery:

- `PseudoLocalizationE2ETests`: the auth forms and the components showcase do not scroll sideways when every
  string is about 40% longer (desktop viewport).
- `SessionsPagePhoneWidthE2ETests`: the account tables wrap inside their card at 320px, in Spanish.
- `TwoFactorPageE2ETests`: the two-factor page does not scroll sideways at 390px.
- `PhoneMenuE2ETests`, `PhoneToastE2ETests` and `MobileTopRowE2ETests`: the hamburger menu, pinned messages and
  the top row stay reachable and do not overlap.
- `PagedListE2ETests`: widening from the phone cards back to the grid keeps the page and the page size.

## Touch targets

The touch-target standard is a **48px minimum hit area** (Material Design), which exceeds both WCAG 2.5.8
Target Size (Minimum, AA, 24px) and WCAG 2.5.5 Target Size (Enhanced, AAA, 44px). It applies to the controls
below, not to every control.

- The shared, opt-in `.mmca-touch-target` utility class (defined in `wwwroot/app.css`) guarantees a
  48px box on any control that adds it, at every width. No shared component adds it for you. Below 1024px the
  media query also enforces the 48px minimum on icon buttons inside `.cart-drawer`, `.mobile-list-card` content
  and the data-grid pager.
- The icon buttons in the mobile top row (culture, theme, bell) are the exception: `Layout/NavMenu.razor.css`
  sets them to 36px so they fit the 3.5rem header. That meets the 24px AA minimum, not the 44px AAA target.
- Enforced by `ComponentsPageE2ETests.ComponentsPage_TouchTarget_MeetsMinimumSizeOnMobileViewport`
  for the utility class only (a phone-viewport Playwright bounding-box assertion that the sample control is at
  least 44px each way).

## Grid density

`DataGridListPageBase<TDto>` exposes a `DenseGrid` property (default `false`) and a `ToggleDensity()` method. The
toggle is opt-in: a derived list page binds `Dense="@DenseGrid"` on its `MudDataGrid` (or on `ListPageShell`,
whose own `Dense` parameter defaults to `true`) and surfaces a control that calls `ToggleDensity()`. The chosen density
is persisted alongside paging/sort/filter state (URL query key `d`, in-memory state service, and
sessionStorage), so it survives navigation, refresh, and shareable links. Round-trip is covered by
`ListPageStateServiceTests` and `ListPageQueryStateServiceTests`.

## Browser matrix

The shared UI is tested against three Playwright engines in CI (`.github/workflows/ci.yml`,
`ui-e2e` job): real-browser axe scans (WCAG 2.1 AA), keyboard and layout checks, and render smoke against the
backend-less gallery host.

| Engine | Represents | CI status |
|--------|------------|-----------|
| Chromium | Chrome, Edge (Chromium) | **Required merge gate** |
| Firefox | Firefox | **Required merge gate** (promoted from advisory 2026-07-12) |
| WebKit | Safari | **Required merge gate** (promoted from advisory 2026-07-16) |

All three engines run on every pull request that changes more than documentation, and surface their results
independently (`fail-fast: false`); each was promoted to a blocking gate once observed reliably green
(Firefox on 2026-07-12, WebKit on 2026-07-16 after 11 consecutive green main runs).
The framework targets current evergreen versions of these browsers; no legacy/IE support.

MMCA.ADC and MMCA.Store run their own E2E suites on Chromium as a deploy gate for changes that can affect the UI, and on Firefox (Monday) and WebKit
(Thursday) from a weekly schedule. Their deploys check that the scheduled Firefox and WebKit runs are recent.
