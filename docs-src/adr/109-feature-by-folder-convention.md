# ADR-109: Feature-by-Folder Layout as an Enforced Convention

## Status
Accepted (2026-09-03; folder inventory and IDE0130 exception list refreshed 2026-09-19). Revised 2026-10-01: citations re-anchored. Revised 2026-10-06: module-name consumers moved to the per-engine data-source engines, PostgreSQL added. Revised 2026-10-07: Decision 8 narrowed to the sub-folder names that actually shift the derived module, the stale exemption-prose trade-off dropped, anchors refreshed after the v1.233.0 release. Revised 2026-10-21: Decision 1 now lists the
`Exports` folder that ADC Conference's Application and Shared carry without a Domain twin, anchors
refreshed after the v1.250.0 release. Revised 2026-10-26: Decision 7 and the trade-offs now count
four MMCA.Common IDE0130 exceptions (six workspace-wide) after the Aspire extension-folder
exceptions were removed, anchors refreshed after the v1.261.0 release. Revised 2026-10-28:
Decision 2 now names the module-wide `wwwroot/`, `Authorization/` and `Resources/` folders beside
the UI and API technical roots, anchors refreshed after the v1.265.1 release. Revised 2026-11-23:
Decision 7 and the trade-offs now place the MAUI `Platforms/` IDE0130 exception in the shared
analyzer baseline of all four repos (five exclusions, not six), Decisions 1 and 2 add the Conference
`Shared/Caching/` and `API/Mcp/` folders and the second `API/Authorization/` file, anchors refreshed
after the v1.315.0 release. Revised 2026-12-06: code references re-checked after the MMCA.Common
scorecard changed. Revised 2026-12-08: Decision 5 now counts a partial
`Type.Part.cs` with the `Type.cs` beside it, walks `Resources/` and skips `Platforms/` only beneath a
MAUI head, Decision 1 adds the Conference `Application/Participants/` folder, and anchors were
refreshed after the v1.340.0 release moved the folder-width rule and base under `Layout/`. Revised 2026-12-18:
Decision 11 and the trade-offs now record the 400-line source-file length cap and its shrink-only
baseline as a sibling of the folder-width rule, anchors refreshed after the v1.346.0 release.
Revised 2027-01-01: Decision 2 adds the Conference `API/Caching/` folder and the
`PublicReadSpecifications` class in `API/Authorization/`, says that the Conference
`UI/Components/` root is flat, and names `Pages/Public/` and
`Persistence/EntityConfiguration/` as places where the aggregate folders sit.

## Context
The rubric's section 5 asks that "code is organized by feature/capability, so a change touches one
cohesive slice", with features "grouped by use case ..., not by horizontal technical folders"
(`Website/docs-src/governance/ArchitectureEvaluationCriteria.md`). ADR-015
already gates the *contents* of a slice: `SliceCohesionTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/SliceCohesionTestsBase.cs`)
fails a build when a handler is stranded from its command or query contract.

Nothing gated the *shape of the tree* until 2026-09-02, when a folder-width fitness function and a
repo-wide reorganization shipped together (`MMCA.Common/CHANGELOG.md`). That
reorganization, and a second pass the next day, were both marked **Breaking**, because in
this workspace namespaces follow folders: moving a file renames a namespace, and a namespace is
public API on a package family released in lockstep (ADR-016). Two consecutive MMCA.Common
releases (v1.183.0 and v1.184.0) were therefore layout releases, and they are what forced
`UPGRADING.md` into existence (`MMCA.Common/CHANGELOG.md`).

The convention itself is written down only in the workspace `CLAUDE.md` and in the rubric text
above. The bill it produces (public namespace renames, a scripted consumer sweep, an UPGRADING
protocol, and doc citations that rot underneath it) is recorded nowhere as a decision. This record
states it.

## Decision
**Folder structure is a governed architectural property, not a matter of taste: an aggregate or
feature names a folder, a folder holds at most twelve direct code files, a source file holds at most
400 lines, namespaces follow folders, and a layout change ships as a breaking release with a
migration map.**

1. **The aggregate names the first folder level in Domain, Application and Shared.** MMCA.ADC's
   Conference module carries `Activities`, `Categories`, `Events`, `Partners`, `Questions`,
   `SessionAssets`, `Sessions`, `Speakers` and `Sponsors` directly under
   `Source/Modules/Conference/MMCA.ADC.Conference.Domain/`, and all nine names recur under
   `.Application/` and `.Shared/`. The match is not exact in the other direction: `.Application/`
   also carries `Common`, `Exports`, `Participants` and `Users`, and `.Shared/` also carries `Authorization`,
   `Caching`, `Exports` and `Rooms`, none of which has a Domain folder, so the rule is that an aggregate names a folder in every layer that
   has code for it, not that the three layers hold identical folder sets. MMCA.Helpdesk's
   single-module seed shows the minimal case: one
   `Tickets` folder under `Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/`, `.Application/`
   and `.Shared/`.

2. **In UI, API and Infrastructure the first level is a technical root and the aggregate sits
   beneath it.** The roots in use are `Pages/`, `Services/` and `Components/`
   (`MMCA.ADC.Conference.UI/`), `Controllers/` (`MMCA.ADC.Conference.API/`) and `Persistence/`
   (`MMCA.ADC.Conference.Infrastructure/`). The aggregate folders sit directly under `Pages/`,
   `Services/` and `Controllers/`, and under `EntityConfiguration/` inside `Persistence/`:
   `UI/Pages/Speakers`, `UI/Services/Speakers`, `API/Controllers/Speakers`,
   `Infrastructure/Persistence/EntityConfiguration/Speakers`. The public pages repeat five of the
   aggregate folders one level deeper, under `UI/Pages/Public/`: `Activities`, `Events`, `Sessions`,
   `Speakers` and `Sponsors`. Conference's `Components/` is flat: it
   holds one component, `AddToCalendarButton`, and no aggregate folder. The UI and API first levels also carry
   module-wide technical folders that hold no aggregate: `UI/wwwroot/`, `API/Authorization/` (the
   static helper classes `CurrentUserServiceExtensions` and `PublicReadScope`, and
   `PublicReadSpecifications`, which builds the public session and speaker specifications for the
   REST controllers and the MCP tools alike), `API/Caching/` (`SessionAssetsOutputCachePolicy`, which
   keeps a caller whose token carries a speaker id out of the cached session-materials list), `API/Mcp/` (the
   module's MCP tools, reader and results) and `API/Resources/` (the module's error resources). Infrastructure is a documented partial
   exception: beside `Persistence/`, its first level also carries aggregate names for external
   adapters, `Events/Sessionize/` and `Sessions/Scoring/`. MMCA.ADC's own `CLAUDE.md` states that
   shape as the rule for the repo, "external adapters sitting under their aggregate"
   (`MMCA.ADC/AGENTS.md`, which `MMCA.ADC/CLAUDE.md` imports).

3. **The aggregate carries the same plural name in every project of the module.** `Speakers` appears
   in the Conference module's Domain, Application, Shared, `UI/Pages`, `UI/Services`,
   `API/Controllers` and `Infrastructure/Persistence/EntityConfiguration` trees, so a reader who
   knows the aggregate knows the path in every layer.

4. **No folder holds more than twelve direct code files.** `FolderWidthTestsBase.MaxDirectFiles`
   defaults to 12
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/Layout/FolderWidthTestsBase.cs`, test method) and the rule body is
   `ArchitectureRules.FoldersStayNarrow(repoRoot, maxDirectFiles, exemptFolderSuffixes)`
   (`Rules/Governance/Layout/ArchitectureRules.FolderWidth.cs`), whose failure message tells the
   author to "split it by feature or aggregate". It walks the filesystem rather than IL,
   "because the defect is a layout one", over both the `Source/` and `Tests/` trees.

5. **The counting rules are part of the decision.** Only files directly in a folder count. A `.razor` component counts once and its co-located `X.razor.cs` counts with it; likewise a partial `Type.Part.cs` counts with the
   `Type.cs` beside it, so splitting a long type into partial files never widens its folder; a `.resx` never counts, since only `.razor` and `.cs` files are
   code units; generated files (`*.g.cs`, `*.generated.cs`, `*.Designer.cs`) never
   count. Whole trees whose shape nobody chose are skipped by path segment:
   `bin`, `obj`, `Migrations`, `node_modules`, `wwwroot` and `.git`. A `Platforms` tree
   is skipped only directly beneath a project folder whose `.csproj` sets `<UseMaui>true</UseMaui>`; anywhere else it is walked, and so is a `Resources` folder, whose `.resx` files never
   count while the hand-written code beside them does.

6. **All four repos run the gate, and every exemption is code.** `FolderWidthTests` subclasses the
   base in MMCA.Common
   (`Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Layout/FolderWidthTests.cs`),
   MMCA.ADC (`Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/Layout/FolderWidthTests.cs`),
   MMCA.Store
   (`Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/Layout/FolderWidthTests.cs`) and
   MMCA.Helpdesk (`Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Layout/FolderWidthTests.cs`), each
   supplying only its `RepoRoot`. Only MMCA.Common overrides `ExemptFolderSuffixes`, with three
   one-concept folders: `MMCA.Common.Application/UseCases/Decorators`, its test twin, and
   `MMCA.Common.Domain/Interfaces` (`FolderWidthTests.cs`). ADC, Store and Helpdesk run
   against the empty default (`FolderWidthTestsBase.cs`). The base is public API and is baselined
   under the ADR-015 gate (`Testing.Architecture/PublicAPI.Shipped.txt`).

7. **Namespaces follow folders, so a folder move is a compile error until every namespace moves with
   it.** The shared analyzer baseline sets `dotnet_style_namespace_match_folder = true:warning`
   (`MMCA.Common/.editorconfig`) and `TreatWarningsAsErrors` is on repo-wide
   (`MMCA.Common/Directory.Build.props`), so IDE0130 fails the build. The exceptions are named per
   path: four in MMCA.Common below its `REPO-SPECIFIC DELTAS` marker (`.editorconfig`, with
   the reasons), three of them the flat public surfaces consumers subclass
   (`Testing.Architecture/Bases/`, `Testing.Architecture/Rules/`, `Testing.UI/Infrastructure/`), and the fourth a test fake that carries a
   consumer-shaped namespace because the convention under test keys on namespace shape
   (`Tests/Presentation/MMCA.Common.API.Tests/Fakes/`), plus one in the shared
   baseline above the marker for the MAUI head's per-TFM `Platforms/` bootstrap files
   (`[Source/Hosts/UI/*/Platforms/**.cs]`, `.editorconfig`, byte-identical in MMCA.Common, MMCA.ADC, MMCA.Store and MMCA.Helpdesk). ADC, Store and Helpdesk carry no repo-specific IDE0130
   delta.

8. **A folder inside a module project is never named `Domain`, `Application`, `Infrastructure`,
   `API` or `UI`.** `ModuleNameConventions.GetModuleName` derives the owning module from the
   namespace, taking the segment before the first layer segment
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Conventions/ModuleNameConventions.cs`):
   `Domain` matches at any index from 1 up; for the other four the first of them found
   counts only when it sits at index 3 or later, and otherwise the result is null. A `Domain` sub-folder therefore shifts the derived module in any project
   other than Domain, because `Domain` wins wherever it appears. The other four take the
   first match, so under a project whose own layer segment already sits at index 3 (for example
   `MMCA.ADC.Conference.Application`) they still yield `Conference`, and they shift the module only
   in a project whose layer is not in that list, such as Shared. That name is load-bearing: it is the SQL Server schema
   (`Infrastructure/Persistence/DataSources/Engines/SQLServerDataSourceEngine.cs`), the
   PostgreSQL schema (`PostgreSQLDataSourceEngine.cs`), the Cosmos container
   (`CosmosDataSourceEngine.cs`), each engine reached from
   `Infrastructure/Persistence/Configuration/EntityTypeConfiguration/EntityTypeConfiguration.cs`,
   the logical data-source name for unit-of-work routing
   (`Infrastructure/Persistence/DataSources/EntityDataSourceRegistry.cs`), all four through the
   internal `Infrastructure/Persistence/NamespaceConventions.cs` wrapper, and the module tag on
   every CQRS log line (`Application/UseCases/Decorators/LoggingCommandDecorator.cs`, `LoggingQueryDecorator.cs`). The derivation is locked by
   `Tests/Core/MMCA.Common.Shared.Tests/Conventions/ModuleNameConventionsTests.cs`. This half of the
   convention is enforced by review only: no fitness rule checks folder names.

9. **The move is scripted, not hand-edited.** `Tools/Scripts/move-namespace.ps1` rewrites namespaces
   and usings repo-wide and across the consumers, and `Tools/Scripts/auto-add-usings.py` plus
   `Tools/Scripts/fix-build-usings.py` settle the usings the compiler then reports. The framework's
   own changelog names the script as the consumer sweep (`MMCA.Common/CHANGELOG.md`).

10. **A layout change ships as a breaking minor release with an old-to-new map.** v1.183.0 dissolved
    `MMCA.Common.Infrastructure.Services` and `.Settings` into the features they implement and split
    the UI capability, service and component grab-bags (`CHANGELOG.md`), and added the
    folder-width rule. v1.184.0 split the eight remaining flat public namespaces and added `UPGRADING.md`. There is no dual-namespace grace
    release and no `[Obsolete]` shim, because C# cannot forward a type across namespaces inside one
    assembly (`MMCA.Common/UPGRADING.md`); the first-party consumers are swept in the same
    release (`UPGRADING.md`).

11. **No hand-written source file holds more than 400 lines, and the list of exceptions only
    shrinks.** The folder cap bounds how many files sit together; this sibling rule bounds how long
    each one is. `SourceFileLengthTestsBase.MaxLines` defaults to 400
    (`Bases/Governance/Layout/SourceFileLengthTestsBase.cs`, test method) and the rule
    body is `ArchitectureRules.SourceFilesStayShort(repoRoot, maxLines, baseline)`
    (`Rules/Governance/Layout/ArchitectureRules.SourceFileLength.cs`), which counts every line of
    the file and tells the author to split a long type into `Type.Concern.cs` partials or
    collaborators. Those partials count as one unit with their `Type.cs` under Decision 5,
    so splitting that way does not widen the folder.
    - **Scope.** Every `.cs` file under `Source/`, except the skipped path segments
      and generated-file suffixes of Decision 5. `Tests/` is not capped, because "a long test
      class is many independent facts", and a MAUI `Platforms` tree gets no skip here.
    - **Baseline.** A repo lists its existing offenders in a text file, one
      `<lines> <repo-relative path>` entry per line, named by `BaselinePath`, which
      defaults to null, meaning no exceptions (`SourceFileLengthTestsBase.cs`). The test fails on
      an over-cap file with no entry, on a listed file that grows past its recorded length
      (`ArchitectureRules.SourceFileLength.cs`), and on an entry whose file is gone or back
      within the cap.
    - **Adoption.** All four repos subclass the base: MMCA.Common
      (`Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Layout/SourceFileLengthTests.cs`),
      MMCA.ADC
      (`Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/Layout/SourceFileLengthTests.cs`)
      and MMCA.Store
      (`Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/Layout/SourceFileLengthTests.cs`)
      each with a `source-file-length-baseline.txt` beside the class, and MMCA.Helpdesk
      (`Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Layout/SourceFileLengthTests.cs`) with
      none, so there any file over the cap fails. No repo overrides `MaxLines`.

## Rationale
- **A wide folder has stopped naming a feature.** The rule's own statement of intent is that a
  folder "that accumulates dozens of direct code files has stopped naming a feature and started
  naming a technical bucket, which is exactly the horizontal layout vertical slicing exists to
  avoid" (`ArchitectureRules.FolderWidth.cs`). A count is a cheap proxy that a reviewer will not
  forget to apply.
- **Filesystem checks are cheap and exact.** The rule reads directories instead of reflecting over
  assemblies, so it costs nothing at test time and reports a repo-relative path an author
  can act on.
- **Written once, inherited four times.** The base plus per-repo subclass shape is the ADR-015
  pattern, so the cap, the counting rules and the skip list move for every repo in one framework
  release.
- **Namespace-follows-folder is what makes layout enforceable at all.** Without IDE0130 at warning
  under `TreatWarningsAsErrors`, "the folder names the feature" would be a review convention that
  decays silently. With it, the compiler holds the tree and the namespace in agreement.
- **Exemptions belong in code.** A deliberately flat folder is listed as a string in the repo's own
  subclass with a documented reason (`FolderWidthTests.cs`), so the exception is reviewable in
  a diff rather than being an unwritten habit.

## Trade-offs
- **Layout changes are public API breaks on a lockstep package family.** Because the namespace is
  the folder, a reorganization is a breaking release for every consumer (ADR-016), with no
  deprecation window: the old namespaces stop existing in the release that introduces the new ones
  (`UPGRADING.md`). Two consecutive framework releases, v1.183.0 and v1.184.0, were exactly
  that.
- **Documentation citations rot underneath the moves, and they did.** The 2026-09-03 ADR audit
  classified 56 of its 84 needs-edit records as citation-only drift, almost all of it a folder segment
  the v1.183.0 to v1.185.0 moves introduced (`Rules/`, `Bases/Governance/`, `Messaging/`, `Auth/`,
  `Services/Api/`, `Startup/Pipeline/`) that the cited path no longer carried. The MMCA.Common
  scorecard's section 5 row was one of those and was repaired: it cites the post-move
  `Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Cqrs/ArchitectureRules.Slices.cs`
  (`governance/common-ArchitectureScorecard.md`). The same row shows the rot recurring: its
  `Governance/FolderWidthTests.cs` citation went stale again when v1.340.0 moved the file under
  `Governance/Layout/`. Every one of those is a path-only break with
  the behavior unchanged, which is precisely what makes it easy to miss, and repairing them is a
  pass of its own, separate from the move that caused them.
- **The gate counts; it does not read names.** Nothing verifies that a folder is named after an
  aggregate, that the plural name matches across projects, or that no sub-folder is called `Domain`.
  A repo can satisfy the twelve-file cap with twelve technical buckets, and Decision point 8 is
  carried by review.
- **The cap is a round number and the exemption match is loose.** Twelve is a `virtual` default with
  no derivation (`FolderWidthTestsBase.cs`), and an exemption matches by
  `relativeFolder.EndsWith(suffix)` (`ArchitectureRules.FolderWidth.cs`), so a short suffix
  can exempt more folders than its author intended. The 400-line cap is also a `virtual` default
  (`SourceFileLengthTestsBase.cs`), but its number has a recorded origin: it extends the
  `*.razor.cs` code-behind cap to every source file (`ArchitectureRules.SourceFileLength.cs`),
  and that cap was set above every conforming page and below the known oversized dashboards
  (`Bases/Ui/UIArchitectureConventionTestsBase.cs`).
- **The length baseline is held partly by review.** The test compares each file with the number
  written in the baseline, so it cannot see an edit that adds an entry or raises a number. "Never add
  an entry or raise a number" is an instruction in the baseline file's header
  (`Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Layout/source-file-length-baseline.txt`),
  and a listed file that shrinks but stays over the cap may grow back to its recorded length.
- **The skip list hides real trees.** `wwwroot` is skipped outright by segment
  (`ArchitectureRules.FolderWidth.cs`), so an asset folder can grow without bound even when
  its shape is authored rather than generated.
- **Namespace-follows-folder is not universal.** Five documented IDE0130 exclusions (the four
  MMCA.Common-specific ones at `MMCA.Common/.editorconfig`, plus the MAUI `Platforms/`
  rule of the shared baseline every repo carries) mean that in those trees a folder
  move renames nothing, so the property a reader relies on holds almost everywhere rather than
  everywhere.

## Revision (2026-10-01)
No decision or rationale changed. MMCA.ADC's rule text now lives in `MMCA.ADC/AGENTS.md`. The folder-width
public API entries have been promoted to `Testing.Architecture/PublicAPI.Shipped.txt`. The Context sentence
about "the last three releases" was a point-in-time statement and now names the two consecutive layout
releases, v1.183.0 and v1.184.0.

## Revision (2026-10-06)
- Decision 8: the module name now reaches the database through the per-engine data-source engines
  (`SQLServerDataSourceEngine.cs`, `PostgreSQLDataSourceEngine.cs`, `CosmosDataSourceEngine.cs`, dispatched from `EntityTypeConfiguration.cs`), so the
  PostgreSQL schema is a fourth consumer of the `NamespaceConventions.cs` wrapper. Behavior is
  unchanged.
- Trade-offs: dropped the clause saying the scorecard section 5 row does not mention the
  folder-width gate; that row now cites `FolderWidthTests.cs` and `MMCA.Common.slnx`
  (`common-ArchitectureScorecard.md`).
- The `FolderWidthTestsBase` baseline is six entries in `PublicAPI.Shipped.txt`.
- Anchors re-verified against current source (MMCA.Common v1.232.0).

## Revision (2026-10-07)
Re-verified against current source. The twelve-file cap, the counting rules, the three Common exemptions, the
six Common IDE0130 exceptions and the scripted move are unchanged; one Decision sentence overstated the code
and one trade-off no longer held.
1. Decision 8: narrowed "a sub-folder carrying one of those names shifts the derived module". A
   `Domain` sub-folder shifts it in any non-Domain project because `Domain` wins
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Conventions/ModuleNameConventions.cs`); the
   other four take the first match, so they shift it only in a project whose layer is not
   in `NonDomainLayerSegments`, such as Shared.
2. Trade-offs: dropped the bullet saying the MMCA.Common `FolderWidthTests` class summary describes
   the pre-v1.184.0 exemption set. The summary names exactly the three live exemptions
   (`Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/FolderWidthTests.cs`),
   matching the list.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The twelve-file cap, the counting rules, the three Common exemptions, the
six Common IDE0130 exceptions, the Store IDE0130 exception and the scripted move are unchanged; one Decision
folder inventory was incomplete.
1. Decision 1: ADC Conference's `.Application/` and `.Shared/` both carry an `Exports` folder with
   no Domain twin (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Exports/`,
   `MMCA.ADC.Conference.Shared/Exports/`), so it joins the list of layer-only folders beside
   `Common`, `Users`, `Authorization` and `Rooms`. The nine Domain aggregate folders still recur in
   both layers, and the rule (an aggregate names a folder in every layer that has code for it) holds.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The twelve-file cap, the counting rules, the three Common exemptions, the
ADC and Store IDE0130 exceptions and the scripted move are unchanged; the MMCA.Common IDE0130 exception list
shrank.
1. Decision 7: MMCA.Common now carries four IDE0130 exceptions, not six. The two Aspire extension
   folder exceptions are gone; the remaining four are `Testing.Architecture/Bases/`
   (`MMCA.Common/.editorconfig`), `Testing.Architecture/Rules/`,
   `Testing.UI/Infrastructure/` and `Tests/Presentation/MMCA.Common.API.Tests/Fakes/`, with their reasons, so the test fake is now the fourth exception.
2. Trade-offs: the documented IDE0130 exclusions number six, not eight: four in Common
   (`MMCA.Common/.editorconfig`) plus one each in ADC (`MMCA.ADC/.editorconfig`)
   and Store (`MMCA.Store/.editorconfig`), both of which hold.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The twelve-file cap, the counting rules, the three Common exemptions, the
IDE0130 exceptions and the scripted move are unchanged; one Decision folder inventory was incomplete.
1. Decision 2: the UI and API first levels also carry module-wide technical folders with no
   aggregate beneath them, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/wwwroot/`,
   `MMCA.ADC.Conference.API/Authorization/` (one extension file) and
   `MMCA.ADC.Conference.API/Resources/` (the module's error resources). Infrastructure's first
   level is exactly `Events/`, `Persistence/` and `Sessions/`, and the rule holds.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The twelve-file cap, the counting rules, the three Common exemptions, the
four Common-specific IDE0130 exceptions, the module-name derivation and the scripted move are unchanged; the
IDE0130 count misattributed the MAUI exception and two Decision folder inventories were incomplete.
1. Decision 7 and the trade-offs: the MAUI `Platforms/` IDE0130 exception
   (`[Source/Hosts/UI/*/Platforms/**.cs]`) is not an ADC and Store delta. It sits in the shared
   analyzer baseline above the `REPO-SPECIFIC DELTAS` marker, at `.editorconfig` with the
   marker, identically in MMCA.Common, MMCA.ADC, MMCA.Store and MMCA.Helpdesk, and ADC
   and Store carry no repo-specific IDE0130 delta. The documented exclusions therefore number five
   (four Common-specific plus one shared), not six.
2. Decision 1: ADC Conference's `.Shared/` also carries a `Caching/` folder with no Domain twin
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Caching/ConferenceCacheTags.cs`),
   so it joins `Authorization`, `Exports` and `Rooms` in the layer-only list. The nine Domain
   aggregate folders still recur in both layers, and the rule holds.
3. Decision 2: the API first level is `Authorization/`, `Controllers/`, `Mcp/` and `Resources/`.
   `MMCA.ADC.Conference.API/Mcp/` (`ConferenceMcpReader.cs`, `ConferenceMcpResults.cs`,
   `ConferenceMcpTools.cs`) was unlisted, and `API/Authorization/` now holds two static classes,
   `CurrentUserServiceExtensions` (`CurrentUserServiceExtensions.cs`) and `PublicReadScope`
   (`PublicReadScope.cs`), not one extension file. UI and Infrastructure first levels hold.
4. The code references in this ADR were re-checked against the source. The `FolderWidthTestsBase` baseline is
   still six entries.

## Revision (2026-12-06)
Re-verified against current source. No decision, rationale or trade-off changed.
1. The MMCA.Common scorecard's section 5 (Vertical Slice Architecture) row, in
   `governance/common-ArchitectureScorecard.md`, still cites the post-move
   `Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Cqrs/ArchitectureRules.Slices.cs` and
   `FolderWidthTests.cs`.

## Revision (2026-12-08)
Re-verified against current source. The twelve-file cap, the razor, resx and generated-file counting
rules, the three Common exemptions, the five IDE0130 exclusions, the module-name derivation and the
scripted move are unchanged; the counting and skip rules gained and lost cases, one Decision folder
inventory was incomplete, and v1.340.0 moved the folder-width rule and base under `Layout/` (the four
repos' test subclasses followed).
1. Decision 5: a partial `Type.Part.cs` now counts with the `Type.cs` beside it, so splitting a long
   type into partial files never widens its folder
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/Layout/ArchitectureRules.FolderWidth.cs`, stated; `MMCA.Common/CHANGELOG.md`, the v1.340.0 entry).
2. Decision 5 and the trade-offs: the segment skip list is `bin`, `obj`, `Migrations`,
   `node_modules`, `wwwroot` and `.git` (`ArchitectureRules.FolderWidth.cs`). `Platforms` is
   skipped only directly beneath a project whose `.csproj` sets `<UseMaui>true</UseMaui>`, and `Resources` is walked, so the trade-off bullet now names only
   `wwwroot`.
3. Decision 1: ADC Conference's `.Application/` also carries `Participants/` with no Domain or
   Shared twin (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Participants/`),
   so the Application layer-only list is `Common`, `Exports`, `Participants` and `Users`. The nine
   Domain aggregate folders and the Shared extras hold.
4. Decision 8: the non-Domain wording now matches the code, which takes the first of `Application`,
   `Infrastructure`, `API` or `UI` at any index and returns null when it sits below index 3
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Conventions/ModuleNameConventions.cs`); it does
   not search on for a later match. The outcome for `MMCA.{App}.{Module}.{Layer}` namespaces is
   unchanged.
5. Trade-offs: in the MMCA.Common scorecard's section 5 row, the `FolderWidthTests.cs` citation still names
   the pre-v1.340.0 `Governance/` path (`governance/common-ArchitectureScorecard.md`).
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The folder inventories, the twelve-file cap and its counting rules, the
three Common exemptions, the five IDE0130 exclusions, the module-name derivation and the scripted move are
unchanged; the Decision gained the source-file length cap.
1. Decision 11 (new) and the Decision summary: a hand-written `.cs` file under `Source/` holds at
   most 400 lines
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/Layout/SourceFileLengthTestsBase.cs`, rule at `Rules/Governance/Layout/ArchitectureRules.SourceFileLength.cs`), shipped in v1.340.0
   (`MMCA.Common/CHANGELOG.md`). Files already over the cap sit in a per-repo
   `source-file-length-baseline.txt`: 47 entries in MMCA.Common, 14 in MMCA.ADC and 7 in MMCA.Store
   at this date, and no baseline in MMCA.Helpdesk.
2. Trade-offs: unlike the twelve-file default, the 400-line one has a recorded origin, the
   `*.razor.cs` code-behind cap (`ArchitectureRules.SourceFileLength.cs`, `Bases/Ui/UIArchitectureConventionTestsBase.cs`), and adding or raising a baseline entry is
   caught by review, not by the test.
3. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The rules, the caps, the enforcement and the Domain, Application and
Shared folder inventories are unchanged; the Decision 2 folder inventory was incomplete and was
imprecise about where the aggregates sit under three roots.
1. Decision 2: the API first level is `Authorization/`, `Caching/`, `Controllers/`, `Mcp/` and
   `Resources/`. `Caching/` was unlisted; it holds `SessionAssetsOutputCachePolicy`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Caching/SessionAssetsOutputCachePolicy.cs`).
2. Decision 2: `API/Authorization/` also holds `PublicReadSpecifications`
   (`MMCA.ADC.Conference.API/Authorization/PublicReadSpecifications.cs`), a sealed class with injected
   query handlers, beside the two static classes.
3. Decision 2: the Conference `UI/Components/` root has no aggregate folder
   (`MMCA.ADC.Conference.UI/Components/AddToCalendarButton.razor`), and the Infrastructure aggregates
   sit under `Persistence/EntityConfiguration/`, not directly under `Persistence/`.
4. Decision 2: the public pages repeat five aggregate folders under `Pages/Public/`, for example
   `MMCA.ADC.Conference.UI/Pages/Public/Speakers/PublicSpeakerList.razor`.

## Related
[ADR-015](015-architecture-fitness-functions.md) (the fitness-function tier this rule joins, and the
public-API baseline that records `FolderWidthTestsBase`),
[ADR-016](016-lockstep-versioning-masstransit-pin.md) (lockstep versioning: a layout change lands in
every package at one version and every consumer bumps in one pass),
[ADR-059](059-module-contract-and-composition.md) (the module contract whose project-per-layer shape
is the level above "feature by folder"),
[ADR-106](106-extension-members-as-public-di-surface.md) (the other convention whose cost is paid in
the public API surface of a lockstep-released package family),
[ADR-053](053-dual-registry-package-publishing.md) (the dual-registry publish that carries a renamed
namespace to consumers outside this workspace).
