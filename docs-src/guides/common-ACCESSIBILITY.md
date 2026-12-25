# Accessibility (rubric §21)

_As of: 2026-12-24 (framework v1.354.0)._

The shared `MMCA.Common.UI` surface targets **WCAG 2.1 AA**. Accessibility is enforced two ways: an
automated axe-core gate in CI (the bulk of coverage) and a documented manual screen-reader pass (this
file) for the things automation cannot judge (meaningful focus order, sensible reading order, announcement
quality). It complements [ADR-022](../adr/022-browser-session-cookie-auth.md) (auth UX) and
[ADR-028](../adr/028-dark-theme-mode.md) (theme).

## Automated coverage (axe-core, WCAG 2.1 AA)

The `ui-e2e` CI job runs Playwright + axe-core against the backend-less gallery on a
`[chromium, firefox, webkit]` matrix with `fail-fast: false`; **all three engines are required merge
gates** (`.github/workflows/ci.yml`, `ui-e2e` job; a documentation-only pull request skips the scan). The rule set is
`AxeOptions.Wcag21Aa` (`MMCA.Common.Testing.E2E`): the WCAG 2.0 and 2.1 level A and AA tags, without axe's
best-practice rules. Scanned states:

| Page / state | Test | Notes |
|--------------|------|-------|
| Login, plus its two-factor enabled and two-factor required messages | `AxeSweepE2ETests.Page_HasNoWcag21AaViolations` | real `MMCA.Common.UI` Login page |
| Login second factor: code step, wrong code, resend prompt for an unconfirmed address and its sent status | `LoginSecondFactorE2ETests` | states reached by clicks |
| Register form | `AxeSweepE2ETests.Page_HasNoWcag21AaViolations` | real Register page (EditForm + per-field validation) |
| Register, "check your email" state | `RegisterPendingE2ETests` | shown when the registration waits for a confirmed address |
| Components showcase: header, notification bell, empty state, **loading state**, **error state**, failed detail load, infinite-scroll card list, list page shell, touch target sample | `AxeSweepE2ETests.Page_HasNoWcag21AaViolations` | broadened 2026-06-29 to include the loading (named progressbar) and error (alert) primitive states |
| **Dark mode**: Login + Components showcase re-scanned with the dark palette active | `DarkModeE2ETests` | gated 2026-07-11 after the dark-palette tuning (dark `PrimaryContrastText`/`ErrorContrastText`); dark mode is seeded via the `mmca_theme` cookie |
| Forgot password (form and post-submit confirmation state), Reset password | `AxeSweepE2ETests` (both forms), `ForgotPasswordPageE2ETests` (confirmation state) | real auth pages, no backend |
| Two-factor account page (`/profile/two-factor`): off, required, on, on with the sign-in-again banner, load failed | `AxeSweepE2ETests.SignedInPage_HasNoWcag21AaViolations` | states the gallery opens by URL |
| Two-factor account page: set up, wrong code (enrolling and on the status page), recovery codes, the turn-off dialog | `TwoFactorPageE2ETests` | states reached by clicks |
| Signed-in devices and sign-in history (`/profile/sessions`) | `SessionsPageE2ETests.Sessions_Renders_AndHasNoWcag21AaViolations` | canned data: one current device, one other, and the history table |
| Notification history, inbox (plain, and opened at a known and an unknown notification), compose | `NotificationPagesE2ETests` | rendered against the gallery's stubbed notification extension points |
| Role administration list and editor (`/admin/roles`, `/admin/roles/{role}`) | `RoleAdminPagesE2ETests` | holds the per-row edit link and save button to WCAG 2.5.3 Label in Name |
| Virtualized grid page (`/grid`) | `GridPageE2ETests.GridPage_HasNoWcag21AaViolations` | virtualized markup scanned like every other gallery page |
| Shell pages: home (`/`), `/not-found`, `/forbidden` | `ShellPagesE2ETests.ShellPage_HasNoWcag21AaViolations` | the pages a visitor most often lands on out of context |
| Phone viewport with the mobile menu open | `MobileNavKeyboardE2ETests.PhoneViewport_WithTheMenuOpen_HasNoWcag21AaViolations` | the one scan of the open hamburger menu (the other scans run at 1280px) |

Keyboard operability is gated in the same job by `KeyboardOperabilityE2ETests`, the gallery subclass of
the shipped `KeyboardOperabilityTestsBase` (`MMCA.Common.Testing.E2E`, WCAG 2.1.1, 2.1.2, 2.4.1, 2.4.3 and
2.4.7): the first Tab stop is a skip link that moves focus into the main landmark, a dialog traps Tab and
Shift+Tab, Escape closes it and returns focus to its opener, and the leading Tab stops show a visible
focus indicator. The gallery runs it on `/components` and `/login`; consumers subclass the same base against
their own pages.
`DeleteConfirmationKeyboardE2ETests` (initial focus on Cancel, Escape closes without deleting, and the same
for the unsaved-changes prompt),
`ButtonFocusIndicatorE2ETests` and `LinkFocusIndicatorE2ETests` (in-content MudButton and underlined
MudLink focus rings), `ControlFocusRingE2ETests` (checkbox, switch, radio, list item and menu item: a ring of
at least 2px at 3:1 in both themes, and none on a mouse click), `CultureSwitcherKeyboardE2ETests` (the language
menu opens with Enter, closes with Escape and returns focus) and `MobileNavKeyboardE2ETests` (the hamburger
menu's keyboard contract) cover the specific regressions they are named for.

Component render is additionally regression-gated in the unit tier by **bUnit render-snapshot tests**
(`PrimitivesSnapshotTests`, rubric §28) for `EmptyState`, `PageHeader`, `PageErrorState` and
`PageLoadingState`, so an unintended markup change to one of them fails the build even without a browser. The
same tier computes palette contrast (`PrimaryFillContrastTests`, `AlertTextContrastTests`,
`LinkContrastTests`). `MMCA.Common.Testing.UI` ships `ShouldExposeFieldErrorAccessibly`, a bUnit assertion
consumers use to check that a field's error is announced, marked with `aria-invalid` and referenced by
`aria-describedby`.

### Defect found and fixed by broadening coverage (2026-06-29)

Adding the loading state to the axe scan surfaced a real WCAG 4.1.2 defect in `PageLoadingState`: it wrapped
the spinner in a bare `<div aria-label="...">` (a prohibited ARIA attribute on a non-role element) around an
**anonymous** `progressbar`. Fixed: the wrapper is `role="status" aria-live="polite" aria-busy="true"` (a
valid live region) and the spinner carries the accessible name (`aria-label`), so the progressbar is
announced.

## Manual screen-reader pass

Automation cannot judge reading order, whether a focus order is meaningful, or announcement quality, so the
shared surface is walked manually. Re-run the checklist on any change to `MainLayout`, the auth pages, or a
shared primitive. No CI check enforces the re-run: the last recorded pass is the 2026-06-29 one below, and these
surfaces have changed since.

| Check | Surface | Result (2026-06-29) |
|-------|---------|---------------------|
| Skip-to-content link is first in tab order and moves focus into the main landmark (`#main-content`) | `MainLayout` | PASS (`MainLayout.razor` skip-nav + `role="main"`; also automated, above) |
| Landmarks present and unique (sidebar complementary / navigation / main, plus contentinfo when a footer is configured) | `MainLayout` | PASS |
| Every interactive control is keyboard-operable and visibly focused | Login / Register / Components | PASS |
| Form fields have programmatic labels; validation errors are tied to the field and announced | Login / Register | PASS (`EditForm` + `MudTextField For=`, rubric §24) |
| Icon-only buttons have accessible names (theme toggle, culture switcher, notification bell, delete) | `MainLayout` chrome / Components | PASS (localized `aria-label`s; the culture switcher carries its name as text inside the button) |
| Status/progress is announced (loading spinner, snackbars) | Components | PASS after the `PageLoadingState` fix above |
| Color is not the only information channel; AA contrast in **light** mode | all | PASS (contrast is axe-gated; the color check is manual) |

## Known limitations (tracked)

- ~~**Dark-mode contrast (§20, not §21).**~~ **RESOLVED (2026-07-11).** The two dark-palette WCAG AA
  contrast failures the prototype scan flagged (filled-primary button label ~2.65:1 on `#42A5F5`;
  filled error-alert message text ~3.5:1 on `#EF5350`) are fixed by the Material dark-theme treatment:
  `PaletteDark.PrimaryContrastText`/`ErrorContrastText` are dark (`rgba(0,0,0,0.87)`, `Theme/MMCATheme.cs`),
  matching the other dark-mode accents. The label reads ~6.9:1 on the primary `#42A5F5` and ~7.9:1 on the
  dark-mode error color `#FF8A80` (`Theme/BrandColors.cs`). The dark-mode axe scan is part of the
  blocking gate (`DarkModeE2ETests`, table above), but it covers Login and the Components showcase only.
- **Shared pages without an axe scan.** Confirm email (`/confirm-email`), sign-in link (`/auth/sign-in-link`)
  and OAuth completion (`/auth/oauth-complete`), the web head's error page (`/Error`), and the routeless administration components for users,
  feature flags, machine clients and the support access log. A consumer that hosts them scans them in its own
  suite.
- **Per-component-state breadth.** The axe gate covers the gallery's representative states; deep
  consumer-specific states are scored in the consumer apps (ADC/Store).
- **No automated reading-order or announcement-quality assertion.** Focus trap, focus return, skip link
  and focus visibility are automated (`KeyboardOperabilityTestsBase`, above); reading order and the
  quality of what a screen reader announces stay with the manual pass.
