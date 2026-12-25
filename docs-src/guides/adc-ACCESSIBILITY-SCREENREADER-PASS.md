# Manual Screen-Reader Pass: Runbook (§21 Accessibility)

_As of: 2026-12-24._

The automated layer (axe-core WCAG 2.1 AA scans in
`Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/AccessibilityTests.cs`, plus the shared `UserLoginTestsBase`,
`UserRegistrationTestsBase`, `ProfileManagementTestsBase` and `PasswordResetTestsBase` in `MMCA.Common.Testing.E2E`) catches
programmatic violations: missing labels, contrast, ARIA misuse, landmark gaps. Keyboard operability is
automated in one class only (`LiveModerationKeyboardTests` on the shared `KeyboardOperabilityTestsBase`): the
skip link and focus indicators on the session Live page and the public session list, and the focus trap of the
poll-delete dialog.
It cannot judge whether the experience is actually usable with a screen reader: focus order, meaningful
announcements, live-region updates, and keyboard operability across the app. This runbook is the manual complement the rubric (§21) calls for. Record a dated
pass in the results table below; that record is the evidence the scorecard reads.

> Scope note: this is a manual, periodic pass (run it before a release and when a flow changes), not a CI
> gate. The CI a11y gate is the axe suite inside the chromium E2E run of the `e2e-gate` job in `deploy.yml`
> (TD-06/TD-07, resolved in `adc-RemediationBacklog.md`), which runs on a push to `main` that changes the
> UI and blocks the deploy, not on PRs; the scheduled firefox (Monday) and webkit (Thursday) legs of `e2e.yml` are advisory per run, but their recency gates the deploy (the
> `cross-browser-freshness` step). The
> manual pass itself is the open accessibility item (#21) in that backlog. The two are complementary:
> automation catches regressions cheaply, the manual pass catches what automation cannot.

## Tools

| OS | Screen reader | Browser | Start / stop |
|----|---------------|---------|--------------|
| Windows | **NVDA** (free, nvaccess.org) | Chrome or Edge | `Ctrl`+`Alt`+`N` to start, `Insert`+`Q` to quit |
| macOS | **VoiceOver** (built in) | Safari | `Cmd`+`F5` to toggle |

Run against the app started via Aspire (`dotnet run --project Source/Hosting/MMCA.ADC.AppHost`), reaching
the Web UI at `https://localhost:6002`. Test with the **keyboard only** (no mouse) for the whole pass.

## What to verify on every flow

1. **Landmarks and headings.** The SR's landmark/heading list (NVDA `Insert`+`F7`) exposes a logical
   `banner` / `navigation` / `main` structure and a sensible `h1...hN` outline (one `h1` per page).
2. **Skip link.** The first `Tab` reaches a working "skip to main content" link (`MainLayout.razor` in
   `MMCA.Common.UI`).
3. **Focus order.** `Tab` / `Shift`+`Tab` move in reading order; focus is always visible; menus
   and the data grid never trap focus, while an open dialog keeps `Tab` inside until it closes.
4. **Accessible names.** Every control announces a meaningful name plus role (icon-only buttons announce
   their `aria-label`, not "button"; links announce their destination, not "link"). Known accepted
   exception: the MudDataGrid pager's rows-per-page combobox has no accessible name (upstream MudBlazor
   limitation, accepted in the automated scans via `Wcag21AaExceptMudPagerCombobox`); note it, do not fail
   the flow on it.
5. **State changes announced.** Loading spinners, snackbars, validation errors, and the theme/culture
   switch are announced via a live region (`role="alert"` / `aria-live`), not silently visual-only.
6. **Forms.** Each field's label, required state, and (on submit) its error are announced, and focus moves
   to the first error; the per-form error summary is reachable.
7. **Data grid.** Rows/columns are navigable and announce header context; sort/filter/page controls have
   names and announce the result count.
8. **Dialogs.** Opening a confirm/delete dialog moves focus into it, traps focus within it while open, and
   returns focus to the trigger on close.

## Flows to cover (mirror the automated AccessibilityTests plus the role journeys)

| # | Flow | Key checks beyond axe |
|---|------|-----------------------|
| 1 | **Login** (`/login`) | Field labels and error announced; submit state announced; "Forgot your password?" and "Email me a sign-in link" are reachable, and the link-sent notice is announced (`role="status"`) |
| 2 | **Register** (`/register`) | Same; password-rule helper text announced |
| 3 | **Profile** (`/profile`) | Change-password per-field errors plus summary announced; profile photo buttons have names and the photo has alt text; delete-account confirm dialog focus trap |
| 4 | **Theme + culture switch** | Toggling dark mode / `es` announces the change and does not lose focus |
| 5 | **Anonymous browse** (`/conference/events`, `/conference/sessions`, `/conference/speakers`; a reader without a privileged read role (organizer or content editor) who opens `/conference/events` is redirected to the current or next event's detail page, so check that the redirect moves focus sensibly) | Session grid navigation and speaker card links announce their target; the room filter is named (it shows when the event has rooms; a signed-in reader also gets the "Schedule filter", and an organizer or content editor with more than one event the event filter); speaker social links announce the person and the site |
| 6 | **Attendee**, bookmark a session | In the list the star button is named "Add to schedule" or "Remove from schedule" and on the session page "Add to Schedule" or "Remove from Schedule", so the name carries the state; the confirming snackbar is announced |
| 7 | **Speaker dashboard** (`/speaker/dashboard`), "My Sessions" | Empty/loaded state announced; each session's "Show feedback for ..." button announces expanded or collapsed; the bookmark count is announced; the profile edit form triggers the unsaved-changes prompt |
| 8 | **Organizer admin**, create/edit an event | Required-field errors, "Unsaved changes" prompt announced |
| 9 | **Password reset and sign-in link** (`/forgot-password`, `/reset-password`, `/auth/sign-in-link`) | Field labels and errors announced; the sign-in-link page states the account before "Continue" is activated, and a refused link is announced |
| 10 | **Attendee, live event** (`/happening-now`, `/conference/sessions/{id}/live`) | Poll results re-announce as votes land (`role="status"`) and each share bar names its option; the "Ask a question" field and Submit question are named; the upvote button is named "Toggle upvote" and does not say whether the vote is on, so judge whether the count beside it is enough |
| 11 | **Attendee, badge, points and feedback** (`/my-badge`, `/points`, `/feedback/session/{id}`, `/feedback/event/{id}`) | The badge code has alt text; "Reissue badge" is replaced in place by a warning with "Reissue" and "Cancel", so check that the warning is announced and focus is not lost; the points and leaderboard tables announce their captions; required feedback questions announce their errors, and leaving with unsent answers prompts "Unsaved feedback" |
| 12 | **Organizer, check-in and live moderation** (`/check-in`, the Moderation panel on `/conference/sessions/{id}/live`) | The session / event choice is named; each check-in outcome is announced (`role="status"`); the attendee search works without a camera and each button names its attendee; the poll delete button names its poll |
| 13 | **Organizer, tickets, users and roles** (`/organizer/tickets`, `/users`, `/roles`) | The roster status messages are announced; the "Send invites?" confirm dialog traps focus; the roster funnel table announces its caption; the role editor's permission checkboxes announce name and state |

## Results log

Record one row per pass. A flow with any unresolved blocker is a FAIL (open a backlog item for it).

| Date | Reviewer | SR / browser | Flows passed | Issues found (-> backlog item) |
|------|----------|--------------|--------------|--------------------------------|
| _yyyy-mm-dd_ | | NVDA / Chrome | | |

## After a pass

- File any defect as a remediation item; cross-link it from the §21 row's evidence.
- Update the dated row above so the scorecard can cite a real, current manual pass (this is what lifts the
  "no manual screen-reader pass is evidenced" §21 deduction).
