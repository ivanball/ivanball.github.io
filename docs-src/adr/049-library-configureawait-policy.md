# ADR-049: Library-Scoped ConfigureAwait(false) Policy (CA2007)

## Status
Accepted (2026-07-20; measurements re-anchored 2026-08-07, 2026-08-14, 2026-08-18, 2026-08-23,
2026-08-31, 2026-09-01, 2026-09-03, 2026-09-11, 2026-09-19, 2026-10-01, 2026-10-06, 2026-10-07, 2026-10-21,
2026-10-26, 2026-10-28, 2026-11-23, 2026-12-06, 2026-12-08, 2026-12-18 and
2027-01-01).
Revised 2026-09-19: the framework site counts and the consumer-scale upper bound are re-measured, and
the occurrence-versus-line delta still turns on the same two ADC handler lines. The policy, the gate
and the exemption are unchanged.
Revised 2026-10-06: the UI exemption is restated as leaving the rule unenforced in mixed UI-package
code (those packages now call `ConfigureAwait(false)` 154 times), and the drift script is no longer
credited with guarding the repo-delta section.
Revised 2026-10-07: the consumer-scale figure is re-measured after ADC growth (ADC 1,544 occurrences,
2,359 combined) and the `.editorconfig` gate and exemption anchors are refreshed.
Revised 2026-10-21: the framework site counts (1,331, 163 exempt) and the consumer-scale upper bound
(2,211 combined) are re-measured, Store now carries one double-await line, and the "324 sites at
adoption" figure is restated as the calls the adoption commit added.
Revised 2026-10-26: the framework site counts (1,416, 163 exempt, 1,253 gated) and the
consumer-scale upper bound (2,256 combined) are re-measured, and the `Directory.Build.props`
`NoWarn`, `ServerTokenStorageService` and `SubmitQuestionHandler` anchors are refreshed.
Revised 2026-10-28: the framework site counts (1,417, 164 exempt, 1,253 gated) and the
consumer-scale upper bound (2,444 combined, after Store growth to 924) are re-measured.
Revised 2026-11-23: the framework site counts (1,935, 208 exempt, 1,727 gated) and the
consumer-scale upper bound (2,603 combined, Store 900, ADC 1,703) are re-measured, the double-await
set grows from three lines to six, and the `.editorconfig`, drift-script and `Directory.Build.props`
anchors are refreshed.
Revised 2026-12-06: the framework site counts (2,274, 229 exempt, 2,045 gated) and the
consumer-scale upper bound (2,421 combined, Store 862, ADC 1,559) are re-measured, and the
`.editorconfig`, `Directory.Build.props`, `ServerTokenStorageService` and double-await anchors are
refreshed.
Revised 2026-12-08: the framework site counts (2,284, 236 exempt, 2,048 gated) and the
consumer-scale upper bound (2,422 combined, ADC 1,560) are re-measured, and the calls are
re-measured to 2,047 gated and 234 exempt.
Revised 2026-12-18: the gate is described as requiring an explicit `ConfigureAwait` choice, which four
awaits in `MMCA.Common.Testing.UI` make with `ConfigureAwait(true)`, and the framework site counts
(2,313, 239 exempt, 2,074 gated) and the consumer-scale upper bound (2,437 combined, Store 871, ADC
1,566) are re-measured.
Revised 2027-01-01: the Rationale no longer says a MAUI head consumes the Infrastructure, Application
and API packages (only the gated `MMCA.Common.Shared` and `MMCA.Common.Domain` reach it), five awaits
instead of four use `ConfigureAwait(true)` in gated code, the drift script's "only before the marker"
limit is scoped to its `.editorconfig` check, and the framework site counts (2,446, 257 exempt, 2,189
gated) and the consumer-scale upper bound (2,480 combined, Store 983, ADC 1,497) are re-measured.

## Context
MMCA.Common ships as NuGet packages consumed by host applications, not as an application itself.
Library code that awaits without `ConfigureAwait(false)` captures the caller's `SynchronizationContext`
and resumes on it. In ASP.NET Core hosts there is no synchronization context, so the capture is a
no-op; that is why the workspace baseline disables the ConfigureAwait analyzers everywhere
(`CA2007`, `MA0004`, `RCS1090`, `VSTHRD111` in each repo's `.editorconfig`), and for the three
application repos (Store, ADC, Helpdesk) that remains the right call.

But the framework's packages do not get to choose their callers. `MMCA.Common.UI.Maui` (ADR-042)
runs inside MAUI, which HAS a UI synchronization context, and any future non-ASP.NET consumer
(WPF/WinForms tooling, a console host with a custom context) inherits the same exposure: a
context-capturing await inside the packages is the classic library deadlock and needless
context-hopping cost. Until now the framework relied on the ASP.NET-only assumption instead of the
standard .NET library guidance (libraries call `ConfigureAwait(false)`; applications do not need to).

## Decision
Packaged non-UI framework code awaits with an explicit `ConfigureAwait` call, `ConfigureAwait(false)`
by default; UI component packages and application code are not held to this.

- **The explicit call is enforced by a build gate; choosing `false` is a convention.** The
  MMCA.Common `.editorconfig` repo-delta section raises `CA2007` to `warning` for `[Source/**.cs]` (a
  build error under `TreatWarningsAsErrors`), scoped back to `none` for
  `[Source/Presentation/MMCA.Common.UI*/**.cs]`. CA2007 rejects an await that omits `ConfigureAwait`
  and accepts either argument, so a `ConfigureAwait(true)` is left to review (Trade-offs names the
  one gated file that uses it). Tests keep the baseline (xUnit has no synchronization context worth preserving,
  and test code is not shipped).
- **UI component packages are excluded deliberately.** The exemption glob covers the whole
  `MMCA.Common.UI*` family, which is three packaged projects, not two: `MMCA.Common.UI` (the Blazor
  component library), `MMCA.Common.UI.Web` (the Blazor Web host services) and `MMCA.Common.UI.Maui`
  (the MAUI capability adapters). Their component code must resume on the renderer/UI context, where
  `ConfigureAwait(false)` would be a bug, but the packages also hold code that does not (service
  plumbing, token storage, the server-side same-origin proxy in `MMCA.Common.UI.Web/SameOriginProxy/`)
  and calls `ConfigureAwait(false)` on purpose. The exemption is therefore a choice to leave the rule
  unenforced in mixed UI-package code and decide per call site, not a claim that the call is wrong
  everywhere in those packages.
- **The application repos keep the baseline.** Store, ADC and Helpdesk are ASP.NET Core hosts
  (plus Blazor/MAUI heads); `CA2007`/`MA0004` stay off in the shared analyzer baseline, per the
  same guidance that libraries and applications have opposite defaults.
- **One analyzer owns the rule.** `CA2007` is the enforced gate; the overlapping `MA0004`,
  `RCS1090` and `VSTHRD111` stay disabled so a violation reports once, not four times.

## Rationale
- **Correctness for any consumer that has a context.** When a caller on a UI context blocks on
  library code (a `.GetAwaiter().GetResult()` bridge), it deadlocks only when the library captured
  that context. `ConfigureAwait(false)` removes the failure mode at the source. The MAUI heads in
  Store and ADC have such a context today, but little gated code reaches them: they reference
  `MMCA.Common.UI`, `MMCA.Common.UI.Maui` and the module UI projects, which bring in only
  `MMCA.Common.Shared` and `MMCA.Common.Domain` from the gated packages, not Infrastructure,
  Application or API. For those other packages the rule protects consumers the framework does not
  choose, such as the desktop or console hosts the Context names.
- **Standard .NET library guidance, applied at the boundary where it holds.** The rule is scoped to
  exactly the code that ships in packages; it is not blanket-applied to the apps, where it would be
  360+ sites of pure noise (measured across Store/ADC before this decision, and the current scale is
  far past that: a raw `\bawait\b` scan of `*.cs` on 2027-01-01 counts 983 occurrences in
  `MMCA.Store/Source` and 1,497 in `MMCA.ADC/Source`, 2,480 combined, which is the upper bound on the
  CA2007 sites the rule would open there).
- **Mechanical, with the enforcement and the remediation at different levels.** The build gate is the
  enforced half: a new await in packaged non-UI code that omits `ConfigureAwait` fails the build, so
  catching the omission costs no review effort. An explicit `ConfigureAwait(true)` states a choice and
  passes, so whether a capture is warranted stays a review question. The remediation is a convention
  rather than an artifact: `dotnet format analyzers --diagnostics CA2007` fixes a batch in place, but
  no script, CI step or `CONTRIBUTING.md` entry invokes it, so it is guidance for whoever trips the
  gate and not automation the repo runs.

## Trade-offs
- **Visual noise in framework source.** Every await CA2007 covers in `Source/` (except UI packages)
  states its choice with an explicit `ConfigureAwait` call, and that call is `.ConfigureAwait(false)`
  everywhere but in the bUnit test base `DetailPageLoadStateTestsBase`, where every await uses
  `ConfigureAwait(true)`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Pages/DetailPageLoadStateTestsBase.cs`). The
  adoption commit added 324 `ConfigureAwait(false)` calls, bringing
  the gated total to 537; the 2027-01-01 snapshot has 2,189 gated occurrences, out of 2,446 across
  `Source/` once the 257 occurrences in the exempt UI packages are counted back in. Three of those
  occurrences are comments rather than calls, one gated and two exempt, so the call counts are 2,188
  gated and 255 exempt. The gate makes an explicit call uniform, so the noise is consistent rather
  than sporadic.
- **A per-repo delta in an otherwise shared analyzer baseline.** The workspace keeps one
  byte-identical `.editorconfig` baseline across the four repos; this policy lives in the marked
  repo-delta section of MMCA.Common's file (`MMCA.Common/.editorconfig`), so the divergence
  is documented. It is not mechanically guarded: in its `.editorconfig` check, the workspace drift
  script (`Tools/Scripts/compare-analyzer-config.ps1`) compares only the lines before the
  `# REPO-SPECIFIC DELTAS` marker, as a case-insensitive, order-insensitive line comparison rather
  than byte for byte. It therefore guards the shared baseline (including `CA2007` at `none`) and
  would not notice the gate or the exemption being changed or deleted. Its other checks cover other
  shared build files, not this policy.
- **UI exclusion relies on project naming.** The `MMCA.Common.UI*` path glob is what exempts the
  component packages; a renamed or relocated UI project would silently fall under the gate (the
  build would fail loudly on the first missing `ConfigureAwait`, so the failure is visible, just
  not self-explaining).

## Related
ADR-042 (the MAUI package whose synchronization context motivates the policy), ADR-027 (the same
"machine-boundary hygiene as a build gate" posture applied to culture-explicit formatting via
MA0076), ADR-015 (fitness-function philosophy: invariants enforced by the build, not by review).

## Revision (2026-08-07)
An audit against the code. The policy did not change; three statements about it did.

1. **The exemption covers three packages, not the two the Decision named.** The glob is
   `[Source/Presentation/MMCA.Common.UI*/**.cs]` with severity `none`
   (`MMCA.Common/.editorconfig`), sitting under the `[Source/**.cs]` gate, and
   `Source/Presentation/` holds three projects whose names start with `MMCA.Common.UI`:
   `MMCA.Common.UI` (`Source/Presentation/MMCA.Common.UI/MMCA.Common.UI.csproj`),
   `MMCA.Common.UI.Web` (`Source/Presentation/MMCA.Common.UI.Web/MMCA.Common.UI.Web.csproj`) and
   `MMCA.Common.UI.Maui` (`Source/Presentation/MMCA.Common.UI.Maui/MMCA.Common.UI.Maui.csproj`). All
   three are packaged (`MMCA.Common.UI.Web` declares `<PackageId>MMCA.Common.UI.Web</PackageId>` at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/MMCA.Common.UI.Web.csproj`), so naming only
   two of them left a reader concluding that `MMCA.Common.UI.Web` was gated when it is not. The
   exclusion is right on the merits (its services run on the Blazor circuit and the SSR prerender
   path, for example `ServerTokenStorageService` at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/ServerTokenStorageService.cs`),
   but it was undocumented. The Decision bullet now names the family and all three members.
2. **The site counts are re-measured and dated.** The "324 sites at adoption" figure is a
   2026-07-20 snapshot and stays as history. Measured on 2026-08-07, `MMCA.Common/Source/**/*.cs`
   holds 719 `ConfigureAwait(false)` occurrences across 147 files, of which 90 sit inside the exempt
   packages (`MMCA.Common.UI` 47, `MMCA.Common.UI.Maui` 41, `MMCA.Common.UI.Web` 2), leaving 629
   under the gate. The consumer-scale figure in the Rationale is likewise re-anchored: a raw `await`
   scan gives 593 occurrences in `MMCA.Store/Source/**/*.cs` (112 files) and 1,175 in
   `MMCA.ADC/Source/**/*.cs` (217 files). Raw `await` overcounts CA2007 sites (it catches
   `await using`, `await foreach` and awaits the analyzer would not flag), so those two numbers are
   an upper bound, which is the same direction the original "360+" phrasing pointed.
3. **"Mechanical and self-maintaining" conflated an enforced gate with an unenforced habit.** The
   gate is real and enforced: `warning` under `TreatWarningsAsErrors` (`true` at
   `MMCA.Common/Directory.Build.props`, with `CodeAnalysisTreatWarningsAsErrors` set there too and
   CA2007 absent from every `NoWarn` list) is a build error. The remediation command is not backed
   by any repo artifact: nothing in the repo invokes `dotnet format analyzers --diagnostics CA2007`,
   so the Rationale now presents it as guidance for a developer who trips the gate, not as tooling
   the build or CI runs.

## Revision (2026-08-14)
A re-measurement only. The policy, the gate and the exemption are unchanged; the counts the document
quotes were a week old and had moved by roughly 9%.

1. **Framework site counts, measured 2026-08-14.** `MMCA.Common/Source/**/*.cs` now holds 786
   `ConfigureAwait(false)` occurrences across 158 files, of which 93 sit inside the exempt UI
   packages (`MMCA.Common.UI` 49 across 15 files, `MMCA.Common.UI.Maui` 42 across 16 files,
   `MMCA.Common.UI.Web` 2 in 1 file), leaving 693 under the gate. The 2026-08-07 figures the previous
   revision recorded (719 / 147 files, 90 exempt, 629 gated) stay in that revision as the history of
   that measurement; the Trade-offs entry now carries today's numbers. "324 sites at adoption"
   remains the 2026-07-20 snapshot and is unchanged.
2. **Consumer-scale upper bound, measured 2026-08-14.** A raw `\bawait\b` scan gives 616 occurrences
   across 118 files in `MMCA.Store/Source/**/*.cs` and 1,380 across 259 files in
   `MMCA.ADC/Source/**/*.cs`, 1,996 combined, up from 593 / 1,175 on 2026-08-07 (ADC accounts for
   most of the growth, which is the conference feature work shipped that week). Raw `await` still
   overcounts CA2007 sites, so this is an upper bound and it points the same way the original "360+"
   phrasing did: only harder. The Rationale now names the pattern (`\bawait\b`) so the figure is
   reproducible rather than method-dependent.
3. **Everything else re-verified and unchanged.** The `[Source/**.cs]` gate at `warning`
   (`MMCA.Common/.editorconfig`) with the `[Source/Presentation/MMCA.Common.UI*/**.cs]`
   exemption at `none`, the three packaged `MMCA.Common.UI*` projects (including
   `<PackageId>MMCA.Common.UI.Web</PackageId>` at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/MMCA.Common.UI.Web.csproj` and `ServerTokenStorageService` at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/ServerTokenStorageService.cs`),
   `TreatWarningsAsErrors` (`MMCA.Common/Directory.Build.props`) with
   `CodeAnalysisTreatWarningsAsErrors` and CA2007 in no `NoWarn` list, and the absence of any
   repo artifact invoking `dotnet format analyzers --diagnostics CA2007` all still hold as written.

## Revision (2026-08-18)
A re-measurement only, in the same terms as the 2026-08-14 pass. The policy, the gate and the
exemption are unchanged; two of the three counted figures moved.

1. **Framework site counts, measured 2026-08-18.** `MMCA.Common/Source/**/*.cs` now holds 811
   `ConfigureAwait(false)` occurrences across 168 files, of which 93 sit inside the exempt UI
   packages (`MMCA.Common.UI` 49 across 15 files, `MMCA.Common.UI.Maui` 42 across 16 files,
   `MMCA.Common.UI.Web` 2 in 1 file), leaving 718 under the gate. The exempt split is unchanged from
   2026-08-14, so all 25 new occurrences (and all 10 new files) landed in gated code. The 2026-08-14
   figures (786 / 158 files, 93 exempt, 693 gated) and the 2026-08-07 figures (719 / 147 files,
   90 exempt, 629 gated) stay in their own revisions as the history of those measurements; the
   Trade-offs entry now carries today's numbers. "324 sites at adoption" remains the 2026-07-20
   snapshot and is unchanged.
2. **Consumer-scale upper bound, measured 2026-08-18.** A raw `\bawait\b` scan gives 616 occurrences
   across 118 files in `MMCA.Store/Source/**/*.cs` (identical to 2026-08-14: Store did not move) and
   1,386 across 261 files in `MMCA.ADC/Source/**/*.cs` (up from 1,380 across 259 files), 2,002
   combined. ADC again accounts for all of the growth. Raw `await` still overcounts CA2007 sites, so
   this stays an upper bound and it points the same way the original "360+" phrasing did.
3. **The gate, the exemption and the enforcement are re-verified as written.** The `[Source/**.cs]`
   gate at `warning` (`MMCA.Common/.editorconfig`), the
   `[Source/Presentation/MMCA.Common.UI*/**.cs]` exemption at `none`, the three packaged
   `MMCA.Common.UI*` projects, and `TreatWarningsAsErrors` (`MMCA.Common/Directory.Build.props`)
   with `CodeAnalysisTreatWarningsAsErrors`, all still hold. The statement that no repo
   artifact invokes `dotnet format analyzers --diagnostics CA2007` was not re-searched in this pass;
   it carries forward from the 2026-08-07 revision that established it.

## Revision (2026-08-23)
A re-measurement only, in the same terms as the 2026-08-18 pass. The policy, the gate and the
exemption are unchanged; both counted figures moved.

1. **Framework site counts, measured 2026-08-23.** `MMCA.Common/Source/**/*.cs` now holds 860
   `ConfigureAwait(false)` occurrences across 176 files, of which 93 sit inside the exempt UI
   packages (`MMCA.Common.UI` 49 across 15 files, `MMCA.Common.UI.Maui` 42 across 16 files,
   `MMCA.Common.UI.Web` 2 in 1 file), leaving 767 under the gate. The exempt split is unchanged from
   both 2026-08-14 and 2026-08-18, so all 49 new occurrences (and all 8 new files) landed in gated
   code, which is what a working gate looks like: every await added to packaged non-UI code in the
   last five days carries the call. The 2026-08-18 figures (811 / 168 files, 93 exempt, 718 gated),
   the 2026-08-14 figures (786 / 158 files, 93 exempt, 693 gated) and the 2026-08-07 figures
   (719 / 147 files, 90 exempt, 629 gated) stay in their own revisions as the history of those
   measurements; the Trade-offs entry now carries today's numbers. "324 sites at adoption" remains
   the 2026-07-20 snapshot and is unchanged.
2. **Consumer-scale upper bound, measured 2026-08-23.** A raw `\bawait\b` scan gives 617 occurrences
   across 119 files in `MMCA.Store/Source/**/*.cs` (up from 616 across 118 files: Store is
   effectively flat) and 1,462 across 272 files in `MMCA.ADC/Source/**/*.cs` (up from 1,386 across
   261 files), 2,079 combined. ADC again accounts for essentially all of the growth. Raw `await`
   still overcounts CA2007 sites, so this stays an upper bound and it points the same way the
   original "360+" phrasing did.
3. **The gate, the exemption and the enforcement are re-verified as written.** The `[Source/**.cs]`
   gate at `warning` (`MMCA.Common/.editorconfig`), the
   `[Source/Presentation/MMCA.Common.UI*/**.cs]` exemption at `none`, the three packaged
   `MMCA.Common.UI*` projects (including `<PackageId>MMCA.Common.UI.Web</PackageId>` at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/MMCA.Common.UI.Web.csproj` and `ServerTokenStorageService` at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/ServerTokenStorageService.cs`),
   and `TreatWarningsAsErrors` (`MMCA.Common/Directory.Build.props`) with
   `CodeAnalysisTreatWarningsAsErrors` and CA2007 in no `NoWarn` list, all still hold. The
   statement that no repo artifact invokes `dotnet format analyzers --diagnostics CA2007` was
   re-checked this pass against MMCA.Common's workflow files only (no match); the broader claim
   still rests on the 2026-08-07 revision that established it.

## Revision (2026-08-31)
A re-measurement. The policy, the gate and the exemption are unchanged. Every counted figure moved, and two of
the surrounding narratives did not survive the re-measurement.

1. **Framework site counts, measured 2026-08-31.** `MMCA.Common/Source/**/*.cs` now holds 1,012
   `ConfigureAwait(false)` occurrences across 197 files, of which 102 sit inside the exempt UI
   packages across 35 files (`MMCA.Common.UI` 49 across 15 files, `MMCA.Common.UI.Maui` 51 across
   19 files, `MMCA.Common.UI.Web` 2 in 1 file), leaving 910 under the gate across 162 files. **The
   exempt split is no longer unchanged.** It held flat at 93 through 2026-08-14, 2026-08-18 and
   2026-08-23, and the earlier revisions read that as evidence that every new await landed in gated
   code; `MMCA.Common.UI.Maui` has since grown from 42 across 16 files to 51 across 19, so the
   "all new occurrences landed in gated code" reading does not carry forward to this window. The
   gate claim it was standing in for is unaffected: the exempt projects are exempt by design, and
   growth there is Blazor/MAUI components resuming on the renderer context, exactly what the
   exclusion is for. The 2026-08-23 figures (860 / 176 files, 93 exempt, 767 gated), the 2026-08-18
   figures (811 / 168 files, 93 exempt, 718 gated), the 2026-08-14 figures (786 / 158 files,
   93 exempt, 693 gated) and the 2026-08-07 figures (719 / 147 files, 90 exempt, 629 gated) stay in
   their own revisions as the history of those measurements; the Trade-offs entry now carries today's
   numbers. "324 sites at adoption" remains the 2026-07-20 snapshot and is unchanged.
2. **Consumer-scale upper bound, measured 2026-08-31, and it fell.** A raw `\bawait\b` scan gives
   569 occurrences across 102 files in `MMCA.Store/Source/**/*.cs` (down from 617 across 119 files)
   and 1,291 across 246 files in `MMCA.ADC/Source/**/*.cs` (down from 1,462 across 272 files), 1,860
   combined, down from 2,079. Both consumers shrank in this window, which is the first time either
   has: the work that landed in it collapses duplicated code paths and moves module CRUD onto the
   framework's generic write-side handlers, so it deletes application code rather than adding it.
   **The "the scale has only grown" and "ADC accounts for essentially all of the growth" framings
   are retired.** The figure is a snapshot of how much noise the rule would open in the apps, not a
   trend line, and the Rationale now reads that way. Raw `await` still overcounts CA2007 sites (it
   catches `await using`, `await foreach` and awaits the analyzer would not flag), so this stays an
   upper bound, and at 1,860 it points the same way the original "360+" phrasing did.
3. **The `.editorconfig` rationale is stated in the file.** The gate header `[Source/**.cs]` in
   `MMCA.Common/.editorconfig` carries `dotnet_diagnostic.CA2007.severity = warning`, and the
   `[Source/Presentation/MMCA.Common.UI*/**.cs]` exemption header carries `dotnet_diagnostic.CA2007.severity =
   none`. A comment block now states the rationale (packaged libraries must not capture the caller's context,
   UI packages excluded, apps keep the baseline) in the file itself.
4. **Everything else re-verified as written.** CA2007 appears in exactly three places in
   `MMCA.Common/.editorconfig`: the shared-baseline `none`, the gate `warning`
   and the UI exemption `none`. No `Tests`-scoped override exists, so test code inherits
   the baseline `none`, as the Decision says. The other three repos keep the baseline untouched
   (`CA2007`, `MA0004`, `RCS1090`, `VSTHRD111`, all `none`
   in `MMCA.ADC/.editorconfig`, `MMCA.Store/.editorconfig` and `MMCA.Helpdesk/.editorconfig`
   alike), and the marked delta section that carries this policy names
   `Tools\Scripts\compare-analyzer-config.ps1` as its verifier at `MMCA.Common/.editorconfig`.
   The three packaged `MMCA.Common.UI*` projects still stand (including
   `<PackageId>MMCA.Common.UI.Web</PackageId>` at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/MMCA.Common.UI.Web.csproj` and `ServerTokenStorageService` at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/ServerTokenStorageService.cs`),
   as does the enforcement: `TreatWarningsAsErrors` at `MMCA.Common/Directory.Build.props`,
   `CodeAnalysisTreatWarningsAsErrors`, and CA2007 absent from all three `NoWarn` lists.
5. **The remediation command still has no repo artifact, now checked workspace-wide.** The
   2026-08-23 pass could only re-check MMCA.Common's workflow files and left the broader claim
   resting on 2026-08-07; this pass searched the whole workspace. Every `dotnet format analyzers`
   occurrence outside this ADR targets the using-ordering rules SA1210/SA1211 (for example
   `Website/docs-src/guides/common-GETTING-STARTED.md` and `MMCA.Helpdesk/build/templates/stage.ps1`); nothing anywhere invokes it with
   `--diagnostics CA2007`. The Rationale's framing of the command as guidance for whoever trips the
   gate, not automation the repo runs, is confirmed without a hedge.

## Revision (2026-09-01)
A re-measurement only, in the same terms as the 2026-08-31 pass. The policy, the gate and the exemption are
unchanged, and both counted figures moved by about one percent.

1. **Framework site counts, measured 2026-09-01.** `MMCA.Common/Source/**/*.cs` now holds 1,024
   `ConfigureAwait(false)` occurrences across 199 files, of which 102 sit inside the exempt UI
   packages across 35 files (`MMCA.Common.UI` 49 across 15 files, `MMCA.Common.UI.Maui` 51 across
   19 files, `MMCA.Common.UI.Web` 2 in 1 file), leaving 922 under the gate across 164 files. The
   exempt split is identical to 2026-08-31, so all 12 new occurrences and both new files landed in
   gated code. That is one observation over a one-day window, not the multi-day flat stretch the
   pre-2026-08-31 revisions over-read into a rule, and it is recorded as such. The 2026-08-31
   figures (1,012 / 197 files, 102 exempt, 910 gated), the 2026-08-23 figures (860 / 176 files,
   93 exempt, 767 gated), the 2026-08-18 figures (811 / 168 files, 93 exempt, 718 gated), the
   2026-08-14 figures (786 / 158 files, 93 exempt, 693 gated) and the 2026-08-07 figures
   (719 / 147 files, 90 exempt, 629 gated) stay in their own revisions as the history of those
   measurements; the Trade-offs entry now carries today's numbers. "324 sites at adoption" remains
   the 2026-07-20 snapshot and is unchanged.
2. **Consumer-scale upper bound, measured 2026-09-01.** A raw `\bawait\b` scan gives 570
   occurrences across 105 files in `MMCA.Store/Source/**/*.cs` (up from 569 across 102 files) and
   1,299 across 256 files in `MMCA.ADC/Source/**/*.cs` (up from 1,291 across 246 files), 1,869
   combined, up from 1,860. The one-window shrink recorded on 2026-08-31 did not continue, and both
   consumers are close to flat; consistent with that revision, the figure stays a snapshot of how
   much noise the rule would open in the apps rather than a trend line. One methodology note, in the
   spirit of the 2026-08-14 pass that named the pattern so the figure would be reproducible: these
   are occurrence counts, not counts of matching lines, and the two differ by exactly one, in ADC,
   where `SessionScoringProcessor` puts two awaits on a single line (`await using var claim = await
   ...` at
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Services/SessionScoringProcessor.cs`);
   a per-line scan reports 1,298 for ADC and 1,868 combined. Raw `await` still overcounts CA2007
   sites either way (it catches `await using`, `await foreach` and awaits the analyzer would not
   flag), so this remains an upper bound.
3. **The gate, the exemption and the enforcement are re-verified as written.** CA2007 appears in
   exactly three places in `MMCA.Common/.editorconfig`: the shared-baseline `none`, the
   `[Source/**.cs]` gate header with `dotnet_diagnostic.CA2007.severity = warning`, and the `[Source/Presentation/MMCA.Common.UI*/**.cs]` exemption header with
   `dotnet_diagnostic.CA2007.severity = none`. The rationale comment block and the delta marker naming `Tools\Scripts\compare-analyzer-config.ps1` are still there. No `Tests`-scoped override exists, so test code inherits the baseline `none`. The
   other three repos keep the baseline untouched (`CA2007`, `MA0004`, `RCS1090`, `VSTHRD111`, all `none` in `MMCA.ADC/.editorconfig`, `MMCA.Store/.editorconfig` and `MMCA.Helpdesk/.editorconfig` alike). The three packaged
   `MMCA.Common.UI*` projects still stand (including `<PackageId>MMCA.Common.UI.Web</PackageId>` at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/MMCA.Common.UI.Web.csproj` and `ServerTokenStorageService` at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/ServerTokenStorageService.cs`),
   as does the enforcement: `TreatWarningsAsErrors` at `MMCA.Common/Directory.Build.props`,
   `CodeAnalysisTreatWarningsAsErrors`, and CA2007 absent from all three `NoWarn` lists.
4. **The remediation command still has no repo artifact.** The workspace-wide search the 2026-08-31
   pass introduced was re-run: every `dotnet format analyzers` occurrence outside this ADR still
   targets the using-ordering rules SA1210/SA1211 (for example
   `Website/docs-src/guides/common-GETTING-STARTED.md` and `MMCA.Helpdesk/build/templates/stage.ps1`), and nothing invokes it with
   `--diagnostics CA2007`.

## Revision (2026-09-03)
A re-measurement, in the same terms as the 2026-09-01 pass. The policy, the gate and the exemption are
unchanged, and the counted figures moved by well under one percent.

1. **Framework site counts, measured 2026-09-03.** `MMCA.Common/Source/**/*.cs` now holds 1,030
   `ConfigureAwait(false)` occurrences across 200 files, of which 102 sit inside the exempt UI
   packages across 35 files (`MMCA.Common.UI` 49 across 15 files, `MMCA.Common.UI.Maui` 51 across
   19 files, `MMCA.Common.UI.Web` 2 in 1 file), leaving 928 under the gate across 165 files. The
   exempt split is identical to 2026-08-31 and 2026-09-01, so all 6 new occurrences and the single
   new file landed in gated code; as the previous pass recorded, that is one observation over a
   two-day window and not a rule. No line in `Source/` carries two `ConfigureAwait(false)` calls, so
   the occurrence count and the matching-line count are the same number here. The 2026-09-01 figures
   (1,024 / 199 files, 102 exempt, 922 gated), the 2026-08-31 figures (1,012 / 197 files,
   102 exempt, 910 gated), the 2026-08-23 figures (860 / 176 files, 93 exempt, 767 gated), the
   2026-08-18 figures (811 / 168 files, 93 exempt, 718 gated), the 2026-08-14 figures
   (786 / 158 files, 93 exempt, 693 gated) and the 2026-08-07 figures (719 / 147 files, 90 exempt,
   629 gated) stay in their own revisions as the history of those measurements; the Trade-offs entry
   now carries today's numbers. "324 sites at adoption" remains the 2026-07-20 snapshot and is
   unchanged.
2. **Consumer-scale upper bound, measured 2026-09-03.** A raw `\bawait\b` scan gives 570 occurrences
   across 105 files in `MMCA.Store/Source/**/*.cs` (identical to 2026-09-01: Store did not move) and
   1,298 across 255 files in `MMCA.ADC/Source/**/*.cs` (down from 1,299 across 256 files), 1,868
   combined. Consistent with 2026-08-31, the figure stays a snapshot of how much noise the rule would
   open in the apps rather than a trend line. The occurrence-versus-line note from 2026-09-01 still
   holds and still turns on one line: `SessionScoringProcessor` puts two awaits on a single line
   (`await using var claim = await ...`), so a per-line scan reports 1,297 for ADC and 1,867
   combined. That file moved with the folder reorganization and now sits at
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Sessions/Scoring/SessionScoringProcessor.cs`;
   the `.../Conference.Infrastructure/Services/SessionScoringProcessor.cs` path the 2026-09-01
   revision cites was correct at that date and is superseded by this one. Raw `await` still
   overcounts CA2007 sites (it catches `await using`, `await foreach` and awaits the analyzer would
   not flag), so this remains an upper bound.
3. **The gate, the exemption and the enforcement are re-verified as written.** CA2007 appears in
   exactly three places in `MMCA.Common/.editorconfig`: the shared-baseline `none`, the
   `[Source/**.cs]` gate header with `dotnet_diagnostic.CA2007.severity = warning`, and the `[Source/Presentation/MMCA.Common.UI*/**.cs]` exemption header with
   `dotnet_diagnostic.CA2007.severity = none`. The rationale comment block and the delta marker naming `Tools\Scripts\compare-analyzer-config.ps1` are still there. No `Tests`-scoped override exists, so test code inherits the baseline `none`. The
   other three repos keep the baseline untouched (`CA2007`, `MA0004`, `RCS1090`, `VSTHRD111`, all `none` in `MMCA.ADC/.editorconfig`, `MMCA.Store/.editorconfig` and `MMCA.Helpdesk/.editorconfig` alike). The three packaged
   `MMCA.Common.UI*` projects still stand (including `<PackageId>MMCA.Common.UI.Web</PackageId>` at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/MMCA.Common.UI.Web.csproj`), as does the
   enforcement: `TreatWarningsAsErrors` at `MMCA.Common/Directory.Build.props`,
   `CodeAnalysisTreatWarningsAsErrors`, and CA2007 absent from all three `NoWarn` lists.
4. The code references in this ADR were re-checked against the source.
5. **The remediation command still has no repo artifact.** The workspace-wide search was re-run:
   every `dotnet format analyzers` occurrence outside this ADR targets the using-ordering rules
   SA1210/SA1211 (for example `Website/docs-src/guides/common-GETTING-STARTED.md` and `MMCA.Helpdesk/build/templates/stage.ps1`), and nothing invokes it with
   `--diagnostics CA2007`.

## Revision (2026-09-11)
A re-measurement, in the same terms as the 2026-09-03 pass. The policy, the gate and the exemption are
unchanged, but every counted figure moved well past the sub-one-percent drift the last two passes recorded.

1. **Framework site counts, measured 2026-09-11.** `MMCA.Common/Source/**/*.cs` now holds 1,169
   `ConfigureAwait(false)` occurrences across 231 files, of which 110 sit inside the exempt UI
   packages across 37 files (`MMCA.Common.UI` 56 across 17 files, `MMCA.Common.UI.Maui` 52 across
   19 files, `MMCA.Common.UI.Web` 2 in 1 file), leaving 1,059 under the gate across 194 files. The
   exempt split, identical from 2026-08-31 through 2026-09-03, moved this time: `MMCA.Common.UI`
   gained 7 occurrences and 2 files and `MMCA.Common.UI.Maui` gained 1 occurrence, so growth is no
   longer confined to gated code. No line in `Source/` carries two `ConfigureAwait(false)` calls, so
   the occurrence count and the matching-line count are the same number here (1,169 both ways). The
   2026-09-03 figures (1,030 / 200 files, 102 exempt, 928 gated) and every earlier set stay in their
   own revisions as the history of those measurements; the Trade-offs entry now carries today's
   numbers. "324 sites at adoption" remains the 2026-07-20 snapshot and is unchanged.
2. **Consumer-scale upper bound, measured 2026-09-11.** A raw `\bawait\b` scan gives 781 occurrences
   across 144 files in `MMCA.Store/Source/**/*.cs` (up from 570 across 105 files) and 1,359 across
   264 files in `MMCA.ADC/Source/**/*.cs` (up from 1,298 across 255 files), 2,140 combined. The Store
   move is the largest this ADR has recorded. The gRPC service hosts under `MMCA.Store/Source/Services`
   (`MMCA.Store.Catalog.Service`, `MMCA.Store.Identity.Service`, `MMCA.Store.Sales.Service` and their
   `Contracts` projects) account for only 24 of those occurrences across 11 files, so the bulk of the
   growth sits in existing module code. Consistent with every pass since 2026-08-31, the figure stays
   a snapshot of how much noise the rule would open in the apps rather than a trend line. Raw `await`
   still overcounts CA2007 sites (it catches `await using`, `await foreach` and awaits the analyzer
   would not flag), so this remains an upper bound.
3. **The occurrence-versus-line delta now turns on two lines, and `SessionScoringProcessor` is gone.**
   The file cited by the 2026-09-01 and 2026-09-03 revisions
   (`.../Conference.Infrastructure/Sessions/Scoring/SessionScoringProcessor.cs`) no longer exists
   anywhere under `MMCA.ADC/Source`; the work moved into Application-layer handlers. The
   `await using var claim = await ...` pattern now sits on exactly two lines,
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs`
   and
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`,
   so a per-line scan reports 1,357 for ADC and 2,138 combined. `MMCA.Store/Source` carries no
   double-await line, so its 781 occurrences and 781 matching lines are the same number.
4. **The gate, the exemption and the enforcement are re-verified as written.** CA2007 appears in
   exactly three places in `MMCA.Common/.editorconfig`: the shared-baseline `none`, the
   `[Source/**.cs]` gate header with `dotnet_diagnostic.CA2007.severity = warning`, and the `[Source/Presentation/MMCA.Common.UI*/**.cs]` exemption header with
   `dotnet_diagnostic.CA2007.severity = none`. The rationale comment block and the delta marker naming `Tools\Scripts\compare-analyzer-config.ps1` are still there. No `Tests`-scoped override exists, so test code inherits the baseline `none`. The
   packaged `MMCA.Common.UI*` projects still stand (including the `<PackageId>MMCA.Common.UI.Web</PackageId>`
   at `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/MMCA.Common.UI.Web.csproj`), as does the
   enforcement: `TreatWarningsAsErrors` at `MMCA.Common/Directory.Build.props`,
   `CodeAnalysisTreatWarningsAsErrors`, and CA2007 absent from all three `NoWarn` lists.
5. **The remediation command still has no repo artifact.** A workspace-wide search finds `dotnet format
   analyzers ... --diagnostics CA2007` nowhere outside this ADR. Every other `dotnet format analyzers`
   occurrence targets the using-ordering rules SA1210/SA1211, and the two examples earlier revisions cite sit
   in `Website/docs-src/guides/common-GETTING-STARTED.md` and `MMCA.Helpdesk/build/templates/stage.ps1`.

## Revision (2026-09-19)
A re-measurement in the same terms as the 2026-09-11 pass, covering the two counted figures that
move (framework sites and the consumer-scale upper bound) and the occurrence-versus-line delta that
depends on them. The policy, the gate and the exemption are unchanged.

1. **Framework site counts, measured 2026-09-19.** `MMCA.Common/Source/**/*.cs` now holds 1,186
   `ConfigureAwait(false)` occurrences across 232 files, of which 110 sit inside the exempt UI
   packages across 37 files (`MMCA.Common.UI` 56 across 17 files, `MMCA.Common.UI.Maui` 52 across
   19 files, `MMCA.Common.UI.Web` 2 in 1 file), leaving 1,076 under the gate across 195 files. The
   exempt split is identical to the 2026-09-11 split, so all 17 new occurrences and the one new file
   are gated code and growth is back inside the gate. No line in `Source/` carries two
   `ConfigureAwait(false)` calls, so the occurrence count and the matching-line count are still the
   same number (1,186 both ways). The 2026-09-11 figures (1,169 / 231 files, 110 exempt, 1,059
   gated) and every earlier set stay in their own revisions as the history of those measurements;
   the Trade-offs entry now carries today's numbers. "324 sites at adoption" remains the 2026-07-20
   snapshot and is unchanged.
2. **Consumer-scale upper bound, measured 2026-09-19.** A raw `\bawait\b` scan gives 779 occurrences
   across 143 files in `MMCA.Store/Source/**/*.cs` (down from 781 across 144 files) and 1,453 across
   281 files in `MMCA.ADC/Source/**/*.cs` (up from 1,359 across 264 files), 2,232 combined. ADC
   carries all of the growth this pass; Store gave back two occurrences and one file after the large
   move the 2026-09-11 pass recorded. The scan is scoped to `*.cs`, as this figure has been since
   adoption: `.razor` files would add 9 occurrences across 2 files in Store and 27 across 10 files in
   ADC and are deliberately outside it. Raw `await` still overcounts CA2007 sites (it catches
   `await using`, `await foreach` and awaits the analyzer would not flag), so this remains an upper
   bound and a snapshot of how much noise the rule would open in the apps rather than a trend line.
3. **The occurrence-versus-line delta still turns on the same two lines.** The
   `await using var claim = await ...` pattern sits on exactly two lines under `MMCA.ADC/Source`,
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs`
   and
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`,
   both unmoved from the 2026-09-11 pass, so a per-line scan reports 1,451 for ADC and 2,230
   combined. `MMCA.Store/Source` carries no double-await line, so its 779 occurrences and 779
   matching lines are the same number.

## Revision (2026-10-01)
A count refresh only. No decision or rationale changed: the policy, the gate (`MMCA.Common/.editorconfig`) and
the UI exemption stand as written. The Rationale and Trade-offs figures are refreshed to the measurements
below; the earlier revisions keep theirs as history. Framework counts are taken at MMCA.Common `main`
`eeb87e6c`; Store counts at `origin/main` `53acbe40`.

1. **Framework site counts.** `MMCA.Common/Source/**/*.cs` holds 1,234 `ConfigureAwait(false)`
   occurrences across 242 files (1,234 matching lines, so no line carries two), of which 119 sit
   inside the exempt UI packages across 39 files (`MMCA.Common.UI` 63 across 19 files,
   `MMCA.Common.UI.Maui` 54 across 19 files, `MMCA.Common.UI.Web` 2 in 1 file), leaving 1,115 under
   the gate across 203 files. The exempt split moved (`MMCA.Common.UI` gained 7 occurrences and 2
   files, `MMCA.Common.UI.Maui` 2 occurrences), so growth is not confined to gated code this window.
2. **Consumer-scale upper bound.** A raw `\bawait\b` scan gives 793 occurrences across 152 files in
   `MMCA.Store/Source/**/*.cs` and 1,490 across 291 files in `MMCA.ADC/Source/**/*.cs`, 2,283
   combined. `.razor` files, still outside the scan, would add 9 occurrences across 2 files in Store
   and 23 across 9 files in ADC.
3. **The occurrence-versus-line delta still turns on two lines.** The `await using var claim = await ...`
   pattern sits in
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs`
   and
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`,
   so a per-line scan reports 1,488 for ADC and 2,281 combined. Store carries no double-await line (793 both
   ways).
4. **The remediation examples moved.** The two `dotnet format analyzers` examples that target
   SA1210/SA1211 now sit at `Website/docs-src/guides/common-GETTING-STARTED.md` and
   `MMCA.Helpdesk/build/templates/stage.ps1`, superseding the citations in
   the 2026-09-11 revision.

## Revision (2026-10-06)
A content correction plus a count refresh. The gate (`MMCA.Common/.editorconfig`) and the UI exemption are
unchanged; two statements about them were not accurate.

1. **The UI exemption is not "the call would be a bug" everywhere.** The exempt packages now hold 154
   `ConfigureAwait(false)` calls across 43 files: `MMCA.Common.UI` 76 across 20 files, `MMCA.Common.UI.Maui`
   54 across 19, `MMCA.Common.UI.Web` 24 across 4 (`SameOriginProxy/SameOriginApiProxyEndpoint.cs` 15,
   `SameOriginProxy/SameOriginProxyTransformer.cs` 5, `Services/ServerTokenStorageService.cs` 3,
   `SameOriginProxy/SessionHandoffEndpoints.cs` 1). Even `ServerTokenStorageService`, which earlier revisions
   cite as the exemplar of circuit-bound code (declared in
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/ServerTokenStorageService.cs`), calls it. The
   Decision now describes the exemption as leaving the rule unenforced in mixed UI-package code, and the
   2026-08-31 reading that exempt-package growth "is Blazor/MAUI components resuming on the renderer context"
   does not hold.
2. **The drift script does not guard this policy.** `Tools/Scripts/compare-analyzer-config.ps1`
   diffs only the lines before the `# REPO-SPECIFIC DELTAS` marker, so it guards the
   shared baseline, not the repo-delta section holding the gate. The Trade-offs entry now says so.
   The marker comment at `MMCA.Common/.editorconfig` describes the script accurately.
3. **Framework site counts.** `MMCA.Common/Source/**/*.cs` holds 1,302 `ConfigureAwait(false)`
   occurrences across 249 files (no line carries two), 154 of them exempt across 43 files, leaving
   1,148 under the gate across 206 files.
4. **Consumer-scale upper bound.** A raw `\bawait\b` scan of `*.cs` gives 815 occurrences across 154 files in
   `MMCA.Store/Source` and 1,540 across 301 files in `MMCA.ADC/Source`, 2,355 combined. The two `await using
   var claim = await ...` lines are still the only double-await lines,
   `ScoreEventSessionsInternalCommandHandler.cs` and `SubmitQuestionHandler.cs`, so a per-line scan reports
   1,538 for ADC and 2,353 combined; Store has none.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The policy, the gate and the UI exemption are unchanged, and the framework
site counts in the Trade-offs entry were not re-measured this pass. What moved is the consumer-scale figure,
which grew with new ADC code.

1. **The consumer-scale figure is re-measured.** ADC grew by four `await` lines since the 2026-10-06
   pass (1,538 matching lines then, 1,542 now, still across 301 files), so its occurrence count moves
   from 1,540 to 1,544. A per-file line count understates occurrences only where a line holds two
   tokens: `SubmitQuestionHandler.cs` reports 9 lines but holds 10 `await` tokens. Measured
   2026-10-07, a raw `\bawait\b` scan of
   `*.cs` gives 1,542 matching lines across 301 files in `MMCA.ADC/Source` and 815 across 154 files
   in `MMCA.Store/Source`. The only double-await lines are still the two
   `await using var claim = await distributedLock` lines,
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs`
   and
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`,
   so ADC holds 1,544 occurrences and the combined figure is 2,359 occurrences (2,357 matching
   lines). Store has no double-await line, so its 815 is the same both ways. The Rationale now
   carries the occurrence figures. Raw `await` still overcounts CA2007 sites, so this remains an
   upper bound.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The policy, the `[Source/**.cs]` gate and the
`[Source/Presentation/MMCA.Common.UI*/**.cs]` exemption are unchanged. What moved is both counted figures, the
double-await set and one reading of the adoption figure. Framework counts are taken at MMCA.Common `main`
`9ac4c41e`, Store at `main` `d375ab74`, ADC at `main` `96dffd7c`.

1. **Framework site counts.** `MMCA.Common/Source/**/*.cs` holds 1,331 `ConfigureAwait(false)`
   occurrences across 244 files (1,331 matching lines, so no line carries two), of which 163 sit
   inside the exempt UI packages across 43 files (`MMCA.Common.UI` 82 across 20 files,
   `MMCA.Common.UI.Maui` 57 across 19, `MMCA.Common.UI.Web` 24 across 4), leaving 1,168 under the
   gate across 201 files. The `MMCA.Common.UI.Web` per-file split is unchanged from 2026-10-06
   (`SameOriginApiProxyEndpoint.cs` 15, `SameOriginProxyTransformer.cs` 5,
   `ServerTokenStorageService.cs` 3, `SessionHandoffEndpoints.cs` 1). The file count fell while the
   occurrence count rose because some files lost every call when their awaits were removed. The
   Trade-offs entry now carries these figures.
2. **"324 sites at adoption" is the remediation delta, not a total.** The adoption commit
   (`7a197a38`, 2026-07-20) moved the `Source/` count from 298 to 622, all 324 added calls in gated
   code; the exempt packages held 85 both before and after, so the gated total at adoption was 537.
   The Trade-offs entry now says so.
3. **Consumer-scale upper bound.** A raw `\bawait\b` scan of `*.cs` gives 736 occurrences (735
   matching lines) across 141 files in `MMCA.Store/Source` and 1,475 occurrences (1,473 lines) across
   298 files in `MMCA.ADC/Source`, 2,211 occurrences (2,208 lines) combined. The Rationale now
   carries the occurrence figures. Raw `await` still overcounts CA2007 sites, so this remains an
   upper bound.
4. **Store now has a double-await line.** Three lines carry two `await` tokens:
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs`
   (`await using var registrationLock = await distributedLock`),
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs`
   and
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`.
   `SubmitQuestionHandler.cs` reports 10 matching lines and 11 `await` tokens.
5. **The repo-delta section extends past the CA2007 block.** The CA2007 part of the delta in
   `MMCA.Common/.editorconfig` comprises the marker, rationale comment block, gate and exemption; the section
   continues with the S8969/S8970 block.
6. **Re-verified against current source:** `MMCA.Common/Directory.Build.props` declares
   `TreatWarningsAsErrors` and `CodeAnalysisTreatWarningsAsErrors`, and none of its three `NoWarn` lists names
   CA2007; the shared baseline in `MMCA.Common/.editorconfig` sets `CA2007` to `none`;
   `ServerTokenStorageService`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/ServerTokenStorageService.cs`) holds three
   `ConfigureAwait(false)` calls. The SA1210/SA1211 remediation examples sit in
   `Website/docs-src/guides/common-GETTING-STARTED.md` and `MMCA.Helpdesk/build/templates/stage.ps1`; a
   per-repo search of MMCA.Common, MMCA.Store, MMCA.ADC, MMCA.Helpdesk and Website finds `--diagnostics
   CA2007` nowhere outside this ADR.

## Revision (2026-10-26)
Re-verified against current source. The policy, the `[Source/**.cs]` gate and the
`[Source/Presentation/MMCA.Common.UI*/**.cs]` exemption are unchanged. What moved is both counted figures.
Framework counts are taken at MMCA.Common `main` `4910c13c`; consumer counts at `origin/main`, ADC `be6114eb`
and Store `b1c51b43` (the local ADC and Store checkouts were one commit behind; Store's counts are identical
at both refs).

1. **Framework site counts.** `MMCA.Common/Source/**/*.cs` holds 1,416 `ConfigureAwait(false)`
   occurrences across 258 files (1,416 matching lines, so no line carries two), of which 163 sit
   inside the exempt UI packages across 43 files (`MMCA.Common.UI` 82 across 20 files,
   `MMCA.Common.UI.Maui` 57 across 19, `MMCA.Common.UI.Web` 24 across 4, per-file split unchanged:
   `SameOriginApiProxyEndpoint.cs` 15, `SameOriginProxyTransformer.cs` 5,
   `ServerTokenStorageService.cs` 3, `SessionHandoffEndpoints.cs` 1), leaving 1,253 under the gate
   across 215 files. The exempt split is identical to 2026-10-21, so the net growth of 85
   occurrences and 14 files is all in gated code (the diff from `9ac4c41e` adds or removes no
   `ConfigureAwait(false)` line inside the exempt packages). The Trade-offs entry now carries these figures.
2. **Consumer-scale upper bound.** A raw `\bawait\b` scan of `*.cs` gives 736 occurrences (735
   matching lines) across 141 files in `MMCA.Store/Source` and 1,520 occurrences (1,518 lines) across
   302 files in `MMCA.ADC/Source`, 2,256 occurrences (2,253 lines) combined. The Rationale now
   carries the occurrence figures. Raw `await` still overcounts CA2007 sites, so this remains an
   upper bound.
3. **The double-await set is unchanged.** The same three lines carry two `await` tokens:
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs`,
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs`
   and
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`.
   `SubmitQuestionHandler.cs` still reports 10 matching lines and 11 `await` tokens.
4. **Re-verified against current source:** none of the three `NoWarn` lists in
   `MMCA.Common/Directory.Build.props` names CA2007; `ServerTokenStorageService`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/ServerTokenStorageService.cs`) holds three
   `ConfigureAwait(false)` calls; the shared-baseline `CA2007` `none` in `MMCA.Common/.editorconfig` is
   unchanged, and `Tools/Scripts/compare-analyzer-config.ps1` still slices only the lines before the marker.

## Revision (2026-10-28)
Re-verified against current source. The policy, the `[Source/**.cs]` gate and the
`[Source/Presentation/MMCA.Common.UI*/**.cs]` exemption are unchanged, and so is the gated count.
What moved is the exempt count (one new call) and the Store side of the consumer-scale figure.
Framework counts are taken at MMCA.Common `main` `28fad5b2`; consumer counts at Store `58daf01c`
and ADC `d6345a6a` (each local checkout equals `origin/main`).

1. **Framework site counts.** `MMCA.Common/Source/**/*.cs` holds 1,417 `ConfigureAwait(false)`
   occurrences across 259 files (1,417 matching lines, so no line carries two), of which 164 sit
   inside the exempt UI packages across 44 files (`MMCA.Common.UI` 83 across 21 files,
   `MMCA.Common.UI.Maui` 57 across 19, `MMCA.Common.UI.Web` 24 across 4, per-file split unchanged:
   `SameOriginApiProxyEndpoint.cs` 15, `SameOriginProxyTransformer.cs` 5,
   `ServerTokenStorageService.cs` 3, `SessionHandoffEndpoints.cs` 1), leaving 1,253 under the gate
   across 215 files. The one new exempt call is in the new file
   `MMCA.Common/Source/Presentation/MMCA.Common.UI/Theme/ColorModeStamp.cs`. The Trade-offs
   entry now carries these figures.
2. **Consumer-scale upper bound.** A raw `\bawait\b` scan of `*.cs` gives 924 occurrences (923
   matching lines) across 172 files in `MMCA.Store/Source` and 1,520 occurrences (1,518 lines) across
   302 files in `MMCA.ADC/Source`, 2,444 occurrences (2,441 lines) combined. The ADC figures are
   unchanged since 2026-10-26; the growth is all in Store. The Rationale now carries the occurrence
   figures. Raw `await` still overcounts CA2007 sites, so this remains an upper bound.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The policy, the `[Source/**.cs]` gate and the
`[Source/Presentation/MMCA.Common.UI*/**.cs]` exemption are unchanged, with the same globs and severities.
What moved is both counted figures and the double-await set. Framework counts are taken at MMCA.Common `main`
`4816b36d`; consumer counts at Store `c0237af6` and ADC `f03013ed2`.

1. **Framework site counts.** `MMCA.Common/Source/**/*.cs` holds 1,935 `ConfigureAwait(false)`
   occurrences across 335 files (1,935 matching lines, so no line carries two), of which 208 sit
   inside the exempt UI packages across 50 files (`MMCA.Common.UI` 115 across 27 files,
   `MMCA.Common.UI.Maui` 63 across 19, `MMCA.Common.UI.Web` 30 across 4), leaving 1,727 under the
   gate across 285 files. The `MMCA.Common.UI.Web` per-file split moved:
   `SameOriginProxy/SameOriginApiProxyEndpoint.cs` 16, `SameOriginProxy/SameOriginProxyTransformer.cs` 9,
   `Services/ServerTokenStorageService.cs` 4, `SameOriginProxy/SessionHandoffEndpoints.cs` 1. The
   exempt call the 2026-10-28 revision placed at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI/Theme/ColorModeStamp.cs` is gone: that line is
   now a bare `await module.InvokeVoidAsync("stampColorMode", ...)` and the file holds no
   `ConfigureAwait` call, which is legal because the package is exempt. The Trade-offs entry now
   carries these figures.
2. **Consumer-scale upper bound.** A raw `\bawait\b` scan of `*.cs` gives 900 occurrences (897
   matching lines) across 170 files in `MMCA.Store/Source` (down from 924) and 1,703 occurrences
   (1,700 lines) across 346 files in `MMCA.ADC/Source`, 2,603 occurrences (2,597 lines) combined. The
   Rationale now carries the occurrence figures. Raw `await` still overcounts CA2007 sites, so this
   remains an upper bound.
3. **The double-await set grows from three lines to six.** Each of these lines carries two `await` tokens (no
   line carries three):
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs`,
   `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/Pages/Products/ProductDetail.Images.razor.cs`
   (new),
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs`,
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`
   (unchanged) and
   `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/Pages/Users/Profile/Profile.razor.cs` (new).
4. **The repo-delta section no longer continues with the S8969/S8970 block.** That block now sits in
   the shared baseline above the marker (`MMCA.Common/.editorconfig`). After the CA2007
   block the delta section continues with the IDE0130 overrides and the
   PublicApiAnalyzers RS block.
5. **The drift script's comparison is described precisely.** It compares the lines before the marker
   as a case-insensitive, order-insensitive line comparison with `Compare-Object`
   (`Tools/Scripts/compare-analyzer-config.ps1`), not byte for byte. The four baselines
   are identical in any case: the marker sits in all four `.editorconfig` files and the
   script reports no drift. It still does not guard the delta section. The Trade-offs entry now
   says so.
6. **Re-verified against current source:** the shared-baseline `CA2007` `none` stays in
   `MMCA.Common/.editorconfig`, with `MA0004`, `RCS1090` and `VSTHRD111`, all `none` and matched in
   `MMCA.Store/.editorconfig`, `MMCA.ADC/.editorconfig` and `MMCA.Helpdesk/.editorconfig`;
   `Tools/Scripts/compare-analyzer-config.ps1` slices only the lines before the marker; none of the four
   `NoWarn` elements in `MMCA.Common/Directory.Build.props` names CA2007; the `ServerTokenStorageService`
   declaration at `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/ServerTokenStorageService.cs`
   has four `ConfigureAwait(false)` calls (previously three). The SA1210/SA1211 remediation examples sit in
   `Website/docs-src/guides/common-GETTING-STARTED.md` (`SA1210 SA1211`) and
   `MMCA.Helpdesk/build/templates/stage.ps1` (naming `SA1210` only); a per-repo search of MMCA.Common,
   MMCA.Store, MMCA.ADC, MMCA.Helpdesk and Website finds `--diagnostics CA2007` nowhere outside this ADR.

## Revision (2026-12-06)
Re-verified against current source. The policy, the `[Source/**.cs]` gate and the
`[Source/Presentation/MMCA.Common.UI*/**.cs]` exemption are unchanged, with the same globs and severities.
What moved is both counted figures. Framework counts are taken with `git grep` over tracked files at
MMCA.Common `main` `5f7d506f`; consumer counts at Store `origin/main` `cd442ddd` and ADC `origin/main`
`aead349b5`.

1. **Framework site counts.** `MMCA.Common/Source/**/*.cs` holds 2,274 `ConfigureAwait(false)`
   occurrences across 374 files (2,274 matching lines, so no line carries two), of which 229 sit
   inside the exempt UI packages across 55 files (`MMCA.Common.UI` 116 across 29 files,
   `MMCA.Common.UI.Maui` 83 across 22, `MMCA.Common.UI.Web` 30 across 4), leaving 2,045 under the
   gate across 319 files. The `MMCA.Common.UI.Web` per-file split is unchanged:
   `SameOriginProxy/SameOriginApiProxyEndpoint.cs` 16, `SameOriginProxy/SameOriginProxyTransformer.cs` 9,
   `Services/ServerTokenStorageService.cs` 4, `SameOriginProxy/SessionHandoffEndpoints.cs` 1. The
   Trade-offs entry now carries these figures.
2. **Consumer-scale upper bound.** A raw `\bawait\b` scan of `*.cs` gives 862 occurrences (859
   matching lines) across 172 files in `MMCA.Store/Source` (down from 900) and 1,559 occurrences
   (1,556 lines) across 357 files in `MMCA.ADC/Source` (down from 1,703), 2,421 occurrences (2,415
   lines) combined. The Rationale now carries the occurrence figures. Raw `await` still overcounts
   CA2007 sites, so this remains an upper bound.
3. **Re-verified against current source:** the double-await set is still six lines, three in Store
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs`,
   `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/Pages/Products/ProductDetail.Images.razor.cs`) and
   three in ADC
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs`,
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`
   and `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/Pages/Users/Profile/Profile.razor.cs`). In the
   repo-delta section of `MMCA.Common/.editorconfig`, the S8969/S8970 block sits above the marker, and after
   the CA2007 block the delta section continues with the IDE0130 overrides and the PublicApiAnalyzers RS block
   (the end of the file). The shared-baseline `CA2007` `none`, `MA0004`, `RCS1090` and `VSTHRD111` are all
   `none` and matched in `MMCA.Store/.editorconfig`, `MMCA.ADC/.editorconfig` and
   `MMCA.Helpdesk/.editorconfig`. `Tools/Scripts/compare-analyzer-config.ps1` still slices only the lines
   before the marker, compared with `Compare-Object`. `TreatWarningsAsErrors` and
   `CodeAnalysisTreatWarningsAsErrors` in `MMCA.Common/Directory.Build.props` are unchanged; none of the four
   `NoWarn` elements names CA2007. The `ServerTokenStorageService` declaration at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/ServerTokenStorageService.cs` keeps its four
   `ConfigureAwait(false)` calls.

## Revision (2026-12-08)
Re-verified against current source. The policy, the `[Source/**.cs]` gate and the
`[Source/Presentation/MMCA.Common.UI*/**.cs]` exemption are unchanged, with the same globs and severities.
What moved is the framework site counts, the ADC side of the consumer-scale upper bound, and the per-side call
counts once the three comment lines are set aside (the same three comments as at the 2026-12-06 measurement,
one gated and two exempt). Framework counts are taken with `git grep` over tracked files at MMCA.Common
`origin/main` `b8fe87cf`; consumer counts at Store `origin/main` `fa11a5f1` and ADC `origin/main` `2d68cc032`.

1. **Framework site counts.** `MMCA.Common/Source/**/*.cs` holds 2,284 `ConfigureAwait(false)`
   occurrences across 384 files (2,284 matching lines, so no line carries two), of which 236 sit
   inside the exempt UI packages across 56 files (`MMCA.Common.UI` 116 across 29 files, unchanged;
   `MMCA.Common.UI.Maui` 90 across 23, previously 83 across 22; `MMCA.Common.UI.Web` 30 across 4,
   unchanged), leaving 2,048 under the gate across 328 files. The `MMCA.Common.UI.Maui` growth is in
   `Capabilities/Media/MauiMediaPickerService.cs` (7, previously 2),
   `Capabilities/Files/MauiSensitiveFileSaver.cs` (3, previously 2) and the new
   `Capabilities/Files/MauiStagedFileViewer.cs` (1). The `MMCA.Common.UI.Web` per-file split is
   unchanged (`SameOriginApiProxyEndpoint.cs` 16, `SameOriginProxyTransformer.cs` 9,
   `ServerTokenStorageService.cs` 4, `SessionHandoffEndpoints.cs` 1). The Trade-offs entry now
   carries these figures.
2. **Three occurrences are comments, one gated and two exempt.** The gated comment is
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/GracefulShutdownTestsBase.cs`; the
   exempt ones are
   `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Transitions/IdentityTransitionRunner.cs`
   and
   `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Media/IBarcodeScannerService.cs`.
   The call counts are therefore 2,047 gated and 234 exempt, and the Trade-offs entry now names the
   split.
3. **Consumer-scale upper bound.** A raw `\bawait\b` scan of `*.cs` gives 862 occurrences (859
   matching lines) across 172 files in `MMCA.Store/Source` (unchanged) and 1,560 occurrences (1,557
   lines) across 357 files in `MMCA.ADC/Source` (previously 1,559 and 1,556), 2,422 occurrences
   (2,416 lines) combined. The Rationale now carries the occurrence figures. Raw `await` still
   overcounts CA2007 sites, so this remains an upper bound.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The policy, the `[Source/**.cs]` gate and the
`[Source/Presentation/MMCA.Common.UI*/**.cs]` exemption are unchanged, with the same globs and severities.
What moved is the description of what the gate rejects and both counted figures. Framework counts are taken
with `git grep` over tracked files at MMCA.Common `origin/main` `e742c166`; consumer counts at Store
`origin/main` `fa278d644` and ADC `origin/main` `b47fd7e5d`.

1. **The gate requires an explicit choice, not `false`.** CA2007 reports an await with no
   `ConfigureAwait` call; an explicit `ConfigureAwait(true)` captures the context and passes. Four
   awaits in gated, packaged code do so, all in
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Pages/DetailPageLoadStateTestsBase.cs`. That package
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/MMCA.Common.Testing.UI.csproj`) sits under
   `Source/Hosting`, so the gate applies and the `MMCA.Common.UI*` exemption glob does not match it,
   and no CA2007 suppression exists outside `.editorconfig`. The Decision now separates the enforced
   half (an explicit call) from the convention (choosing `false`), the Rationale says that omitting
   `ConfigureAwait` is what fails the build, and the Trade-offs entry names the four exceptions.
2. **Framework site counts.** `MMCA.Common/Source/**/*.cs` holds 2,313 `ConfigureAwait(false)`
   occurrences across 387 files (2,313 matching lines, so no line carries two), of which 239 sit
   inside the exempt UI packages across 56 files (`MMCA.Common.UI` 116 across 29 files and
   `MMCA.Common.UI.Maui` 90 across 23, both unchanged; `MMCA.Common.UI.Web` 33 across 4, previously
   30), leaving 2,074 under the gate across 331 files. In the `MMCA.Common.UI.Web` per-file split,
   `ServerTokenStorageService.cs` holds 6 (previously 4) and `SessionHandoffEndpoints.cs` 2
   (previously 1); `SameOriginApiProxyEndpoint.cs` 16 and `SameOriginProxyTransformer.cs` 9 are
   unchanged. The same three comment lines are included, one gated and two exempt, so the call
   counts are 2,073 gated and 237 exempt. The Trade-offs entry now carries these figures.
3. **Consumer-scale upper bound.** A raw `\bawait\b` scan of `*.cs` gives 871 occurrences (868
   matching lines) across 174 files in `MMCA.Store/Source` (previously 862) and 1,566 occurrences
   (1,563 lines) across 360 files in `MMCA.ADC/Source` (previously 1,560), 2,437 occurrences (2,431
   lines) combined. The Rationale now carries the occurrence figures. Raw `await` still overcounts
   CA2007 sites, so this remains an upper bound.
4. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The policy, the `[Source/**.cs]` gate and the
`[Source/Presentation/MMCA.Common.UI*/**.cs]` exemption are unchanged, with the same globs and severities.
What moved is one Rationale argument, the `ConfigureAwait(true)` count, the description of the drift script
and both counted figures. Framework counts are taken with `git grep` over tracked files at MMCA.Common
`origin/main` `a871f226`; consumer counts at Store `origin/main` `f7ac5dd9f` and ADC `origin/main`
`f42200172`.

1. **The MAUI heads do not consume Infrastructure, Application or API.**
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MMCA.ADC.UI.csproj` and
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MMCA.Store.UI.csproj` reference `MMCA.Common.UI`,
   `MMCA.Common.UI.Maui` and the module UI projects; those and the module Shared projects add only
   `MMCA.Common.Shared` and `MMCA.Common.Domain` from the gated packages. `MMCA.Common.Shared` holds
   6 `ConfigureAwait(false)` calls (`Http/ProblemDetailsResultReader.cs` 3, and one each in
   `Abstractions/Result.cs`, `Concurrency/KeyedSemaphoreStripe.cs` and `Serialization/CsvReader.cs`)
   and `MMCA.Common.Domain` holds none. The Rationale now rests on any consumer that has a context,
   and says how little gated code the MAUI heads reach.
2. **Five gated awaits use `ConfigureAwait(true)`, previously four.** All are still in
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Pages/DetailPageLoadStateTestsBase.cs`; every
   other `ConfigureAwait(true)` in `Source/` is in the exempt `MMCA.Common.UI.Maui`. The Decision and
   the Trade-offs entry now name the file instead of a count.
3. **The drift script has more than one check.** `Tools/Scripts/compare-analyzer-config.ps1` stops at
   the `# REPO-SPECIFIC DELTAS` marker only in its `.editorconfig` check. It also compares the shared
   consumer block of `Directory.Build.props` in ADC and Store, and root files that must be identical.
   None of these covers the gate or the exemption. The Trade-offs entry now says so.
4. **Framework site counts.** `MMCA.Common/Source/**/*.cs` holds 2,446 `ConfigureAwait(false)`
   occurrences across 430 files (2,445 matching lines: one line in
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlReceiver.cs`
   carries two), of which 257 sit inside the exempt UI packages across 61 files (`MMCA.Common.UI` 121
   across 30 files, `MMCA.Common.UI.Maui` 100 across 25, `MMCA.Common.UI.Web` 36 across 6), leaving
   2,189 under the gate across 369 files. The `MMCA.Common.UI.Web` growth is in
   `ApiPassThrough/ApiPassThroughTransformer.cs` (2) and `ApiPassThrough/ApiPassThroughEndpoint.cs`
   (1); its other four files are unchanged. The same three comment lines are included, one gated and
   two exempt, so the call counts are 2,188 gated and 255 exempt. The Trade-offs entry now carries
   these figures.
5. **Consumer-scale upper bound.** A raw `\bawait\b` scan of `*.cs` gives 983 occurrences (980
   matching lines) across 213 files in `MMCA.Store/Source` (previously 871) and 1,497 occurrences
   (1,494 lines) across 359 files in `MMCA.ADC/Source` (previously 1,566), 2,480 occurrences (2,474
   lines) combined. The Rationale now carries the occurrence figures. Raw `await` still overcounts
   CA2007 sites, so this remains an upper bound.
