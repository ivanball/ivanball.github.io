# Architecture fitness functions: rules that fail the build, not a wiki page

> Series: MMCA.Common · Article #34 (deep-dive) · Pillar P4 · Group G25 · Rubric §3,§12,§34 ·
> Status: grounded in `MMCA.Common/AGENTS.md` (Architecture section),
> `MMCA.Common/FACTS.md` (package list and fitness counts),
> `Website/docs-src/adr/015-architecture-fitness-functions.md`,
> `Website/docs-src/adr/060-performance-regression-gate.md`,
> `Website/docs-src/adr/062-slo-alerting-as-code.md`,
> `Website/docs-src/adr/105-data-residency-build-gate.md`,
> `Website/docs-src/adr/109-feature-by-folder-convention.md`,
> `Website/docs-src/adr/125-parameterized-sql-only.md`,
> `Website/docs-src/adr/128-time-as-an-input.md`,
> `Website/docs-src/adr/132-build-strictness-analyzer-policy.md`,
> `Website/docs-src/adr/147-test-gaps-risk-ratchets-and-traceability.md`, and
> `Website/docs-src/onboarding/group-29-testing-infrastructure.md`. No em dashes.

**Subtitle:** The inward-dependency rule everyone agrees on is the one everyone eventually breaks. Here
is how MMCA.Common enforces it twice, defines the rules once, and makes them identical across four
codebases.

---

Open almost any Clean Architecture README and you will find a diagram with arrows pointing inward, and a
sentence that says the Domain layer must not depend on EF Core or ASP.NET. Everyone nods. Everyone
agrees. And then, eighteen months later, somebody adds a `[Table]` attribute to a domain entity because
it was convenient, the reviewer was busy, and nothing stopped them. The arrows in the diagram were
never connected to anything that runs.

That is the difference between a convention and a fitness function. A convention is a sentence in a doc.
A fitness function is a check that fails the build. MMCA.Common is built on the conviction that **if a
rule matters, it should be a check, not a comment**, and the layer-dependency rule is enforced not once
but twice, on purpose.

## Why a diagram is not enforcement

The inward-dependency rule is the load-bearing wall of Clean Architecture. The whole value proposition,
business logic that is independent of frameworks, UI, and data stores, collapses the moment Domain
starts referencing EF Core. And it is precisely the rule that erodes quietly, one convenient shortcut
at a time, because each individual violation looks harmless in the PR that introduces it.

Code review is the usual line of defense, and it is the wrong tool. Reviewers do not hold the full
dependency graph in their heads. They cannot see that a new `ProjectReference` three layers down now
lets Domain transitively reach a serialization library. They get tired, they trust the author, and new
contributors do not even know the rule exists. The rubric this framework is scored against
(`Website/docs-src/governance/ArchitectureEvaluationCriteria.md`, category 3 Clean Architecture and category 34 Architecture
Governance) makes the point bluntly: architecture rules that exist "only as prose nobody checks" are a
red flag. The fix is to make conformance executable.

## Enforced twice: compile-time and runtime

MMCA.Common enforces the dependency rules through two independent gates, and the redundancy is
deliberate (`MMCA.Common/AGENTS.md`, Architecture section).

**1. Compile-time, via MSBuild.** `Source/Build/MMCA.Common.LayerEnforcement.targets` is imported from
`Directory.Build.props` for every `MMCA.Common.*` project under `Source/`. It runs in a
`BeforeTargets="ResolveProjectReferences"` step, inspects the project's `ProjectReference` list, and
**fails the build** with a descriptive error if a layer references a forbidden upstream layer. This is
the fastest possible feedback: you cannot even compile a violation. The wall is checked before the code
exists.

**2. Runtime, via the framework's own rule engine.** `Tests/Architecture/MMCA.Common.Architecture.Tests`
(built on `MMCA.Common.Testing.Architecture`, whose `ArchitectureTypes` engine reads each compiled
assembly through `System.Reflection.Metadata` without loading it) asserts the same rules against the *compiled assembly dependencies*. This
catches what the project-reference check cannot: a forbidden type reach that arrives transitively
rather than through a direct `ProjectReference`. A dependency several packages deep can surface a type
that no `.csproj` names directly, so a project-reference scan never sees it, while an assembly-level
test that walks the compiled dependency graph does.

Why both? Because they fail at different times and catch different things. The MSBuild guard is
instant and stops the obvious direct violation before compilation. The runtime suite is
comprehensive and stops the subtle transitive one. The rubric explicitly rewards this: maturity level 4
means "enforced automatically," and two complementary gates are about as enforced as a rule gets. The
guidance in the contributor doc is correspondingly blunt: when you add a new layer rule, add it in
**both** places. A rule that consumer repos must obey goes into a third place as well:
`Source/Build/MMCA.Common.Shared.targets`, packed into the Shared package's `buildTransitive/`, applies
the layer rules at compile time to every `{App}.{Module}.{Layer}` consumer project, and never forbids
more than the runtime suite does.

One boundary is worth naming: both gates assert structure and registration, never what a booted host
actually does, so the conformance suites that prove the framework's runtime contracts against a host
that really started are a separate shipped tier, covered in Article 35.

## Beneath both gates: a build that does not compile a warning

The layer guard and the fitness suite answer structural questions. Underneath them sits a cheaper
layer that answers per-line ones on every compile, and it rests on the same conviction: a warning that
does not fail the build is a comment nobody has to act on (ADR-132).

**Warnings are errors.** Each repo's root `Directory.Build.props` sets `TreatWarningsAsErrors` and
`CodeAnalysisTreatWarningsAsErrors` (`MMCA.Common/Directory.Build.props:19`, `:25`), pins `AnalysisLevel`
to `latest` with `AnalysisMode` `All` (`:23-24`), and turns on `EnforceCodeStyleInBuild` (`:26`), so the
IDE-only style rules run in the command-line build too. Five third-party analyzer packages, Meziantou,
Microsoft.VisualStudio.Threading, Roslynator, SonarAnalyzer and StyleCop, ride into every project except
a Docker Compose `.dcproj` (`:153-170`), with their versions pinned through Central Package Management
(`MMCA.Common/Directory.Packages.props:325`, `:331-334`). The shared `.editorconfig` then sets
`dotnet_analyzer_diagnostic.severity = error` (`MMCA.Common/.editorconfig:314`): every diagnostic
starts as an error, and a rule that does not apply here is turned off by name with its reason beside
it, so the exception list is something a reviewer can read rather than something implied by silence.

**One baseline, shared above a marker.** Everything above the `# REPO-SPECIFIC DELTAS` line
(`MMCA.Common/.editorconfig:798`, the same line in all four repos) is meant to be identical across
MMCA.Common, MMCA.Store, MMCA.ADC and MMCA.Helpdesk, as the file's own header says (`:5-8`); per-repo
overrides go below it. Code that moves from a consumer into the framework meets the same rules on
arrival, and a workspace script compares the four shared slices so a drifted line is an exit code
rather than something a reader has to spot in an 800-line file. An edit above the marker is therefore
a four-repo change.

**An empty run is a failure.** A green test step proves only that the tests which ran passed, and a
broken filter or a discovery failure can turn a suite into zero tests and still report success. So the
solution-wide unit runs carry `--minimum-expected-tests`: 11250 per framework leg in MMCA.Common
(`MMCA.Common/.github/workflows/ci.yml:193`), set about 10 percent under one framework's measured suite
(`:178`), 6800 in MMCA.ADC (`MMCA.ADC/.github/workflows/deploy.yml:507`) and 3800 in MMCA.Store
(`MMCA.Store/.github/workflows/deploy.yml:429`). That is the same vacuity guard the form-count floor
below applies to a single gate, applied to the whole run. The line-coverage floor that sits beside it
belongs to the test pyramid and is covered in Article 35
(`Website/docs-src/articles/test-pyramid.md`).

The honest cost is suppression pressure: at error severity, suppressing a rule is the fastest way to
green, and in a diff it looks exactly like a deliberate relaxation. Nothing in this layer stops that;
review of `.editorconfig` and `NoWarn` changes does.

## Defined once, identical everywhere

Here is the part that makes the fitness functions scale across more than one repo without rotting into
three slightly-different copies.

The rule *bodies* do not live in the test project. They live once, in a shipped NuGet package:
`MMCA.Common.Testing.Architecture` (package 25 of the thirty the framework publishes, with
`FACTS.md` the canonical count). That
package defines:

- `ArchitectureRules`, the reusable rule library that expresses the actual assertions.
- A set of 87 abstract `*TestsBase` classes holding 218 test methods (for example
  `LayerDependencyTestsBase`, `DomainPurityTestsBase`, `MicroserviceExtractionTestsBase`,
  `PiiConventionTestsBase`, `FolderWidthTestsBase`, `DataResidencyTestsBase`,
  `RawSqlConventionTestsBase`, `ClockReadTestsBase`).
- One extension point, `IArchitectureMap`, that most base classes are parameterized by, with a shipped
  `ArchitectureMapBase` that implements it so a per-repo map is a flat declaration of assemblies. The
  bases whose rule reads files rather than assemblies take only what that rule reads instead:
  `FolderWidthTestsBase` a repo root, `ProtoContractTestsBase` a solution file and a list of `.proto`
  paths.

Each repo supplies **one** primary map implementation that declares its own layer and module
assemblies, and its arch-test classes shrink to thin sealed subclasses (three to ten lines) that
inherit the real `[Fact]`s. MMCA.Common adds a second, `FrameworkModuleArchitectureMap`, for one
reason: its primary map declares its own Shared, Domain and Application assemblies as framework layers,
where the module-scoped DDD rules (sealed entities, no public setters, immutable DTOs and events) would
match nothing, so the second map registers them as one module and `ImmutabilityTests` and
`EntityConventionTests` run those rules over the aggregates the framework actually ships.

```csharp
// In MMCA.Common: one anchor type per package, then the test class is a 3-line subclass.
internal sealed class CommonArchitectureMap : ArchitectureMapBase { /* layer + module assemblies */ }

public sealed class LayerDependencyTests : LayerDependencyTestsBase
{
    protected override IArchitectureMap Map { get; } = new CommonArchitectureMap();
    // The [Fact]s live in the base. This subclass just supplies the map.
}
```

MMCA.Store and MMCA.ADC consume the same package, MMCA.Helpdesk builds the same project from
Common's source by default (its committed `local.props` swaps the package for a project reference),
and each supplies its own map
(`StoreArchitectureMap`, `AdcArchitectureMap`, `HelpdeskArchitectureMap`), so the reference app is held
to the framework's own layering, module-isolation and transport-at-edges rules rather than exempted
from them. The consequence is that **the same compiled rule runs identically across all four
codebases.** "Domain must not depend on Application" is one rule body, not four drifting copies. When
the rule improves, every consumer inherits the improvement on the next package bump (MMCA.Helpdesk, in
its default source mode, on its next build). One shared package
also means no per-repo `ArchitectureTestHelper` duplication, and so none of the drift that four copies
of a rule invite: exactly the kind of drift fitness functions are
supposed to prevent. It is also a maintainability win
in its own right (rubric category 34, which absorbs the former maintainability criteria): one rule
evolves, all consumers inherit the fix.

A small honest detail: a few checks genuinely do not generalize, so they stay local. The
`IMessageBus`, `IJwksProvider` and `ILiveChannelPublisher` placement checks live in
`FrameworkSanityTests` in the Common repo only, because they are about Common's own internal structure.
A supply-chain rule, by contrast, travels: `DependencyVersionTests` parses `Directory.Packages.props`
through the shipped `DependencyVersionTestsBase` and fails the build on any `MassTransit*` package
version (the outright ban of ADR-118, since the broker transports are framework code), and all four
repos subclass it.

## The rules that matter most

Three example rule families show what fitness functions actually assert.

**`LayerDependencyTests`.** The inward-dependency rule: API reaches down to Infrastructure,
Infrastructure to Application, Application to Domain, Domain to Shared, and never the other way. (UI is
the deliberate exception, barred from Domain, Application and Infrastructure, so the test encodes that
too. The same three bars apply to the optional Grpc transport layer, and a map that declares no Grpc
assembly satisfies them vacuously.)

**`DomainPurityTests`.** Domain must be framework-pure, and the rule names the ban explicitly rather
than gesturing at it: a ten-entry assembly-dependency list covering `Microsoft.AspNetCore`,
`Microsoft.EntityFrameworkCore`, `Serilog`, `AutoMapper`, `Newtonsoft.Json`, `FluentValidation`,
`Scrutor`, `MudBlazor`, `Polly` and `StackExchange.Redis`, which each repo can extend with its
own bans through an override, a payment SDK or a broker client being the example the rule itself names. Sibling facts hold Shared to the same list and keep Application off EF
Core and ASP.NET Core. That is what lets the scorecard record this framework's domain as verified
framework-free, which is the kind of claim a fitness function lets you make with confidence instead of
hope.

**`MicroserviceExtractionTests`.** This one guards the framework's central thesis, that a module can be
lifted out of the monolith into its own service without rewriting application code. The invariant is
that application and domain code talk to abstractions while transport choices live at the edges. So the
rule asserts that **Application, Domain, and Shared must never reference a broker client or the gRPC
runtime directly**: MassTransit (banned outright), `RabbitMQ.Client`, `Azure.Messaging.ServiceBus`,
Amazon SQS and SNS, `Grpc` and `Google.Protobuf`. They depend on `IEventBus` and the module's own
interfaces, and the transports live at the edges, in Infrastructure and the vendor adapters. If a
transport library ever leaks upward, the build fails. The reliability boundary and the extraction boundary are
protected by the same mechanism.

This is also where the doubled enforcement lifts category 3 and category 34 into the top maturity band
(Maturity 4) in the scorecard (Implementation 9 and 8, respectively): the rules that protect the
architecture are the ones that fail the build, not the ones written in a doc.

### Two gates on what a method body may call

The same shape reaches inside method bodies, where an assembly reference says nothing. Two bases hold
rules a reviewer is asked to remember on every PR and reliably forgets on one.

**`RawSqlConventionTestsBase` (ADR-125).** Module code reaches SQL only through the parameterizing
APIs. The inherited fact, `ModuleCode_UsesParameterizedSqlOnly`, scans the `.cs` files of every mapped
module and fails on a call to `FromSqlRaw`, `SqlQueryRaw`, `ExecuteSqlRaw` or `ExecuteSqlRawAsync`, the
four EF members that take a plain string, so a value concatenated into the statement compiles and runs
instead of becoming a command parameter. The interpolated siblings and the framework's
`IRawSqlQueryExecutor` stay allowed. The scan is textual and says so: whole-line comments are skipped,
a match inside a string literal is a rare false positive, and an `AllowedFiles` list is the adoption
ratchet. It also fails closed, because a scan that finds no module directories to read is a failure
rather than a pass. MMCA.Store's subclass supplies its map and an empty allowlist.

**`ClockReadTestsBase` (ADR-128).** Domain and Application code takes time as an input and never reads
the ambient clock. The rule reads IL through the package's own metadata reader, not source, and fails on any call to
`DateTime.UtcNow`, `DateTime.Now`, `DateTime.Today`, `DateTimeOffset.UtcNow` or `DateTimeOffset.Now` in
the map's Domain and Application assemblies, lambdas and async state machines included. A business rule
that reads the clock itself cannot be driven by a test, so every expiry and cutoff it guards is either
untested or tested by sleeping. The framework's `BaseDomainEvent` occurrence stamp is the one built-in
exemption, and `AllowedClockReaders` takes any further entry as a reviewed type or member. MMCA.ADC's
subclass supplies its map and nothing else: no exemptions.

### Three gates on whether a test exists at all

A coverage percentage says how much code ran under test. It does not say whether the use case added
this sprint has a test of its own, and that is the gap ADR-147 closes with three more bases in the same
package, each asking the question by name.

**`HandlerTestCoverageTestsBase`.** Every command and query handler in the map's per-module Application
assemblies must be named, as a whole word, in at least one test source file under `TestsRoots` (default
`Tests`), so a new use case cannot ship without a test that at least constructs its handler. It reads
source text rather than test assemblies, which keeps it fast and is also its stated limit: a name match
proves a test mentions the handler, and the coverage ratchet catches what a name match cannot.
`AllowedUntestedHandlers` freezes what genuinely needs no test, and an entry that names no handler fails
as stale, so the list can only shrink.

**`PageE2ECoverageTestsBase`.** Every `@page` route under `SourceRoot` must be reached by at least one
string literal in the end-to-end sources (`Tests/E2E` by default), with a `{param}` segment matching any
concrete segment or interpolation hole. `AllowedUntestedRoutes` holds the routes a browser run genuinely
cannot reach, a device-only page or one behind an external provider's challenge, and
`AllowList_HasNoStaleEntries` fails an entry that names no page any more or a page a test now reaches.

**`ManualCaseTraitTestsBase`.** A test that verifies a manual test case says so with
`[Trait("Case", "<id>")]`, and the rule holds every such link to a case that exists as a `### <id>`
heading in the repo's manual suite (`Docs/ManualTestSuite` by default). A missing suite folder fails,
because there is nothing to resolve the links against, and `MinimumLinkedCases` floors the number of
distinct linked cases so links cannot be deleted silently.

All three carry the vacuity floor this article keeps returning to: `MinimumHandlers` and
`MinimumRoutes` make a map or source root that finds nothing a failure rather than a pass. And because
the manual suite is an input to a test, both deployed apps' change filters classify
`Docs/ManualTestSuite/*.md` as code, so a pull request that edits only a case heading still runs the
gate.

### A convention becomes a test: twelve files per folder

The clearest case for turning a convention into an executable rule is the one that reads least like
architecture: how wide a folder is allowed to get. The layout rule is module by project, feature by
folder, use case by leaf, and its failure mode is gradual. A folder named for an aggregate collects one
more file per sprint, nobody objects to any single one of them, and eighteen months later it is a
technical bucket wearing a feature's name. `FolderWidthTestsBase` makes that drift a red build:
`MaxDirectFiles` defaults to 12, and the one inherited `[Fact]`, `Folders_stay_narrow`, walks the
repo's `Source/` and `Tests/` trees through `ArchitectureRules.FoldersStayNarrow` (ADR-109). A subclass
supplies a repo root and nothing else.

```csharp
// MMCA.Helpdesk: the entire subclass. The [Fact] and every counting rule live in the base.
public sealed class FolderWidthTests : FolderWidthTestsBase
{
    protected override string RepoRoot { get; } = ArchitectureMapBase.FindRepoRoot("MMCA.Helpdesk.slnx");
}
```

The counting rules are the decision, not an implementation detail, and they are what keeps the gate
credible. A `.razor` component and its co-located code-behind count as one unit, so a component folder
is measured in components rather than in files; a `.resx` does not count at all; generated files never
count; and whole trees whose shape nobody chose are skipped outright by path segment (`bin`, `obj`,
`Migrations`, `node_modules`, `wwwroot` and `.git`), plus a `Platforms` tree directly beneath a MAUI
head. A `Resources` folder is walked like any other: its `.resx` files never count, and the
hand-written code beside them does. Without those exclusions an EF
`Migrations/` folder would go red every month for a reason no author controls, and a rule that fires on
something nobody chose is a rule teams learn to suppress.

All four repos subclass it, and every exemption is code rather than a note in a doc: only MMCA.Common
overrides `ExemptFolderSuffixes`, which means each allowed wide folder is a line in a diff somebody
approved. One naming rule travels with the width rule: a folder inside a module project is never called
`Domain`, `Application`, `Infrastructure`, `API` or `UI`, because `ModuleNameConventions.GetModuleName`
derives the owning module from the namespace by taking the segment before the first layer segment, and
that derived name is load-bearing (it is the SQL Server schema). A sub-folder borrowing a layer name
would silently re-home a module, which is exactly the class of mistake a convention in prose cannot
catch.

### The gate that reads a privacy policy

The same technique reaches a claim that is not about code at all. Each deployed app publishes a privacy
policy telling a user which region their personal data is stored in. That sentence is typed once, by a
human, while the region it describes lives in infrastructure code that moves for reasons having nothing
to do with the policy. When the two diverge nothing breaks: no test goes red, no alert fires, and the
app keeps serving traffic while a public commitment about a named jurisdiction is false (ADR-105).

`DataResidencyTestsBase` turns that into a build failure. The subclass supplies its map and implements
exactly one method, `ExtractDeployedRegion`, which parses the region out of its own repo's
infrastructure source of truth. The inherited `[Fact]`,
`PrivacyPolicy_DataStorageRegion_MatchesDeployedRegion`, reads `PRIVACY.md` and asserts it states that
region, comparing whitespace-insensitively and case-insensitively so a policy's "West US 2" matches a
workflow's `westus2`. A `ForbiddenResidencyClaims` list blocks the other direction: a stale region, or
one copied from a sibling repo's policy, cannot quietly return.

The two deployed apps parse different files, which is the whole reason only the assertion lives in the
base. MMCA.ADC reads the SQL region default out of its deploy workflow, because its subscription forces
the SQL server into a different region from its Container Apps, and it still blocks by name the stale
"central United States" claim its policy once carried. MMCA.Store reads the single-region sentence in
its disaster-recovery runbook and forbids ADC's two regions from being copied across. A compliance
statement is usually the last thing anybody thinks of as testable, and it is one a build can check
outright. When the check runs matters as much as what it asserts: both deployed apps run their
`CI.slnf` tests only on a code diff and treat ordinary Markdown as docs-only, but both classify the
Markdown a test reads as code. A pull request that edits only `PRIVACY.md` (or, in MMCA.Store, only the
disaster-recovery runbook, its other input) therefore runs this test like any other change.

## Freezing the wire: the contract no single repo's build can see

A `.proto` file is not source in the ordinary sense. It is a published contract, and what makes it
dangerous is that breaking it looks exactly like editing a local file. Renumber a field, retype one,
rename an rpc, flip a streaming flag: your repo compiles, your tests pass, and every deployed peer built
against the previous generation is now wrong. Nothing in a single repository's build notices, because
everything the change breaks lives in another process.

The framework freezes both halves of that surface. `IntegrationEventContractTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/IntegrationEventContractTestsBase.cs:18`)
pins every integration-event payload against a committed contract. `ProtoContractTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/ProtoContractTestsBase.cs:27`) does
the same for the synchronous half, the gRPC protos, so a renumbered field, a retyped one, a renamed rpc
or a flipped streaming flag fails a build instead of reaching a release on code review alone. Both ship
in the `MMCA.Common.Testing.Architecture` package (ADR-015).

The subclass is three declarations: the solution file that marks the repo root (`:30`), the `.proto`
files to pin as repo-root-relative paths (`:36`), and the committed snapshot itself (`:41`). It inherits
three `[Fact]`s. The first, `ProtoContracts_ShouldMatch_TheFrozenSnapshot` (`:57-59`), runs the rule
body, `ArchitectureRules.ProtoContractsMatchFrozenList`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.Protos.cs:38`), which
resolves the repo root (`:46`), re-reads the real files from the working tree and hands them to
`AssertProtoContract` (`:117`). That rebuilds the contract and diffs it against the frozen list **in both
directions**: a line present in the protos but not frozen, and a line frozen but no longer present, are
each a violation with its own prefix (`:126-129`). That is the same both-directions discipline the
navigation-doc gate uses below, aimed at a wire format instead of a table. The second,
`ProtoFiles_ShouldList_EveryContractsProto` (`ProtoContractTestsBase.cs:65-67`), fails when a
`*.Contracts` project compiles a `.proto` the list omits, so a new contract file cannot escape the
snapshot. The third exists because a snapshot regenerated in the same commit as the change cannot tell
an addition from a removal (`:16-18`): `ProtoContracts_ShouldNotBreak_ThePublishedContract` (`:73-97`)
reads the published contract from git, `origin/<base>` in a pull-request job and `PublishedContractRef`
(default `origin/main`, `:47`) elsewhere, and fails on any removed, renumbered, retyped or renamed rpc,
field or enum value. In a pull-request job an unreadable base fails closed; elsewhere the fact skips and
names the reason (`:20-25`).

What gets pinned is exactly what a peer can observe: the `package`, every rpc with its name, request and
response types and **both** streaming flags (`ArchitectureRules.Protos.cs:351-362`), every message field
with its name, declared type, label and **number** (`:372-380`), and every enum value with its number
(`:364-370`). Nested messages and enums are qualified under their parent, while a `oneof` contributes no
name segment because on the wire it does not (`:329-331`). Deliberately not pinned: `syntax`, `import` and every `option`,
`csharp_namespace` included (`:28-31`). The line is drawn at "would a deployed peer notice." Pin the
file-level options and a reordered import turns into a red build, which is the fastest way to teach a
team to regenerate the snapshot without reading it.

Adoption is the shape this tier always uses. MMCA.ADC's subclass pins the eleven protos its four
`*.Contracts` projects compile, against 144 frozen lines
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Contracts/ProtoContractTests.cs:9-22`, list at `:24-170`);
MMCA.Store's pins four
(`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Contracts/ProtoContractTests.cs:13-19`). MMCA.Common
ships no `.proto` of its own, because it supplies the gRPC plumbing and not the contracts, so it
deliberately does not subclass. It drives the rule through a matched fixture pair instead, a clean proto
and a deliberately drifted twin, which is the only way a repo can test a rule whose subject lives
somewhere else: the clean file proves the parser accepts a real contract, and the drifted one proves the
rule actually fails, reporting both sides of a renumbered field
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Contracts/ProtoContractFitnessTests.cs:53-65`) and
naming a missing file explicitly rather than silently pinning an empty contract (`:77-88`).

Two honest costs. The frozen list is another committed baseline, the same obligation as the performance
baseline further down: an intended contract change means regenerating the snapshot by printing
`ArchitectureRules.BuildProtoContract(...)` for the same files, coordinating the peer rollout, and
committing the new list in that same change, never editing one line to turn a red test green. MMCA.Store's
file says precisely that in a comment above its list
(`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Contracts/ProtoContractTests.cs:21-24`). A
deliberate removal, renumbering or retyping also needs an `AcceptedBreakingChanges` entry naming the
published line with its written reason, and the entry stays after the removal ships as the record of
the decision
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/ProtoContractTestsBase.cs:49-55`). And the
unpinned options are not entirely harmless: changing `csharp_namespace` breaks the generated client code
in every consumer while the wire stays byte-identical, and this gate passes it. The rule protects the
protocol, not the compile, and that distinction is easy to misread as "protos are gated."

## The other kind of fitness test: documentation as a contract

Everything above tests code against code. There is a second family that tests **documentation against
code**, and it is the one that stops a doc from rotting the moment someone ships a feature.

`NavigationFlow.md` is not a wiki page. It is an embedded resource, and a test diffs its routes table
against every routable page discovered by reflection, in both directions:

```csharp
undocumented.Should().BeEmpty(
    because: "every routable page in MMCA.Common.UI must appear in NavigationFlow.md's routes table; add the new route (with its auth posture) in the same change (rubric §25)");
phantom.Should().BeEmpty(
    because: "NavigationFlow.md promises routes that no longer exist; remove or re-route the stale rows in the same change (rubric §25)");
```

Both directions matter, and the second is the one teams forget. A doc that is missing your new page is
merely incomplete. A doc that still promises three pages you deleted is actively lying, and it is the
kind of lie nobody notices until someone plans work against it. Making `phantom` a build failure means
the stale row cannot survive the change that made it stale.

The test goes one step further and asserts the documented **auth posture** matches the `[Authorize]`
reality on each page. That turns the navigation doc into a security-relevant artifact: if you drop an
`[Authorize]` attribute and the table still says the route is protected, the build fails rather than
the doc quietly becoming wrong about who can reach it.

`FormsConventionTestsBase` applies the same idea to UX guarantees rather than prose. It asserts every
admin create form keeps its `UnsavedChangesGuard` bound through a live `IsDirtyAccessor`, plus dirty
tracking and a validated `MudForm`, so the "you have unsaved changes" protection cannot silently
regress on one screen out of forty. It also asserts a **minimum discovered form count**, which is the
detail that makes it real: without that floor, a refactor that stopped the reflection from finding any
forms would leave the test passing vacuously over an empty set, which is the classic way a convention
gate dies without anyone noticing.

That vacuity guard is the transferable lesson here. A rule that silently matches nothing is worse than
no rule, because it reports success. Any reflection-driven gate you write needs an assertion that it
actually found the things it claims to be checking.

## The same family, aimed at operations: every alert needs a runbook

The newest member of that family points the idea at your on-call rotation. An alert with no triage
steps is a page with no next step, and a runbook section for an alert that no longer exists is worse
than useless: it is stale guidance somebody follows at 3am. Both directions rot quietly, because
nothing compares the two files. `ObservabilityConventionTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/ObservabilityConventionTestsBase.cs:30`)
ships in the same `MMCA.Common.Testing.Architecture` package and turns the pairing into a build
failure (ADR-062).

It fails in four distinct ways. An SLO alert declared in the consumer's Bicep template with no `###`
section in `infra/OPERATIONS.md` whose heading names it as a whole `-alert-<key>` token is a
violation, and so is a heading that does name the key but not the alert's current severity as
`(sev N)` (`:91-117`), which means re-tiering an alert without moving its triage steps is a red build
rather than a surprise at 3am. The match is whole-token, an optional `-v<N>` version suffix aside, so
the section for `server-response-time-p99` cannot answer for `server-response-time` (`:168-178`). In
the other direction, an orphan runbook section whose alert the template no longer provisions is a
violation too (`:119-131`). Discovering fewer than `MinimumAlertSpecs` specs, default 3 (`:39`), is
itself a failure (`:81-89`). And the template must declare an Azure Monitor workbook or a portal
dashboard, so the signals the alerts fire on have somewhere an operator can look at them (`:67-79`):
`RequireWorkbook` is on by default (`:60`), and a subclass overrides it to `false` only for a
deployment that deliberately has no operator-facing view, saying why in the override (`:53-59`).

That floor rule is the same fail-closed property the forms floor and the cost gate below both rely
on, and it earns its keep here more than anywhere: discovery parses the template between two literal
anchors, `var sloAlertSpecs` and `resource sloAlerts` (`:137-138`), and a rename would otherwise leave
a gate that pairs zero alerts against zero runbook sections and reports success. A key count that
disagrees with the severity count fails for the same reason (`:145`).

Adoption is the shape the rest of this tier already uses. MMCA.ADC and MMCA.Store each embed their
real `infra/main.bicep` and `infra/OPERATIONS.md` as manifest resources
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/MMCA.ADC.Architecture.Tests.csproj:25-30`)
and declare a subclass whose only body is a raised floor matching the specs that repo provisions:
MMCA.Store's `protected override int MinimumAlertSpecs => 5;`
(`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/ObservabilityConventionTests.cs:13`),
and MMCA.ADC's `=> 6`, the five request and resilience SLOs plus the AI scoring token ceiling
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/ObservabilityConventionTests.cs:14`).
Leaving the shipped default of 3 in place would let the gate pass on three discovered specs if the
parse anchors ever drifted, which is the vacuity trap one level up. The
base reads those resources from `ResourceAssembly`, which defaults to the *derived* type's assembly
(`:51`), because resolving against its own would look for the consumer's template inside the
framework package and always throw. MMCA.Common, which deploys nothing, runs the base against its
framework deployment sample through `SampleDeploymentObservabilityTests`, with a floor of 6, one per
alert the sample provisions
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/SampleDeploymentObservabilityTests.cs:44`), and
`RequireWorkbook` stated as true explicitly, because the sample is the deployment consumers copy. The
two consumers inherit the default, so the workbook fact runs for both. MMCA.Helpdesk declares no subclass at all: an
inapplicable gate rather than an unadopted one. The honest limits are two. This is a text gate over
infrastructure-as-code: it proves the two files agree, not that the deployment ran or that the query
behind an alert measures what it claims. And it pairs only the SLO alerts declared between the parse
anchors. MMCA.ADC declares eighteen further operational alerts and MMCA.Store fourteen (dead-lettered
outbox messages, a failed revision activation, the gateway availability probe among them) outside that
loop, and the gate neither requires nor forbids a runbook section for any of those thirty-two; each
has written triage today, kept by review rather than by the build (ADR-062). Nine of the thirty-two,
three on ADC and six on Store, are security-signal rules that provision only when a repository variable
switches them on (the template default is off). The alerting mechanism itself sits with the
telemetry it watches, in Article 48.

## The third kind: a fitness function for cost

Structural rules assert shape. Documentation rules assert honesty. There is a third thing worth failing
a build over, and it is the one most teams leave to a dashboard: cost. MMCA.Common has a BenchmarkDotNet
harness for its database-free hot paths, and a harness a maintainer runs by hand proves nothing about
the pull request in front of them, so the harness got a gate (ADR-060).

The mechanics are ordinary. A dedicated CI job, `Performance gate (BenchmarkDotNet Short + baseline
verify)`, runs the suite with `--filter "*" --job Short --exporters json` (the filter because
BenchmarkDotNet otherwise prompts for a selection and would hang the runner), then runs a small
dependency-free checker, `build/perfgate`, over the exported JSON artifacts. It compares them against a
**committed** baseline file, `Tests/Performance/perf-baseline.json`, not against a stored previous run.
Moving a number on purpose therefore means editing the baseline in the same PR as the change that moves
it. That choice is the reviewable one: the number lives in the diff, so deliberately paying more is a line
somebody sees and questions in the same PR as the code that spends it. A gate comparing against the
previous run would ratchet silently, every PR only slightly worse than the last, and the sum invisible.

The interesting decision is what gets an absolute number and what does not.

**Allocations are gated absolutely.** Eight per-benchmark ceilings, in managed bytes per operation,
compared strictly: measured above the ceiling is a violation. The suite runs ten benchmarks, and the
checker reads only the ones the baseline names, so the two JWT freshness benchmarks run without a
ceiling.
Bytes per operation do not depend on how busy the runner is, which is exactly why an absolute number is
legitimate there. The committed values carry roughly 25% headroom over the measurement, so the gate is a
ratchet with slack rather than a tripwire.

**Latency is gated only as a ratio between two benchmarks, never as an absolute time.** This is the part
worth stealing. CI runs on shared hosted runners where wall-clock timings move run to run by more than
most regressions worth catching, so an absolute threshold is either tight enough to go red on a noisy
neighbour or loose enough never to fire at all. A ratio rule instead names a slow benchmark, a fast
benchmark, and a floor; the checker divides their means from the same run and fails when the quotient
drops below the floor. Both benchmarks ran in the same process, on the same machine, under the same
noise, so whatever slows one slows the other and the machine cancels out of the quotient. One floor is
committed today: the specification's cached compiled delegate must stay at least 1000x faster than the
recompile-every-call anti-pattern, against a measured value of roughly 120,000x. Delete the cache and
the ratio collapses toward 1, where no amount of runner noise can hide it. The gate asks "does the cache
still exist," which survives a noisy measurement, instead of "is the cache exactly this fast," which
does not.

The third property connects straight back to the minimum-form-count floor above: **the gate is
fail-closed against vacuity.** A rule naming a benchmark that is absent from the results is a violation,
and the failure message says so in those words, that the gate would be vacuous. An empty results
directory is a failure rather than an empty pass. A benchmark that reports no allocation data fails with
an instruction to keep `[MemoryDiagnoser]` on the suite. Without those three checks a renamed method or
a filter that selected nothing would leave a gate that passes while measuring nothing, which is worse
than no gate because it reads as evidence.

One scope note, because overclaiming here would be precisely the sin this article is about: **this gate
is MMCA.Common only.** The harness, the baseline, and the checker exist in that repo and nowhere else.
The deployed apps' performance artifact is a different instrument entirely: MMCA.ADC's `Load Test
(k6)` workflow runs against deployed read endpoints on demand and on a monthly schedule, never on a
pull request. Consumers inherit the framework's bounded hot paths through the released
packages; they do not inherit the gate.

## Trade-offs, honestly

Fitness functions are not free, and the scorecard does not pretend otherwise.

- **They only cover what you write a rule for.** Read the scorecard category by category and the
  pattern is hard to miss: a category sits in the top maturity band when a fitness function stands
  behind it, and stays capped when the design is right but enforcement was left to review. DDD
  invariants and slice cohesion are the worked example of both halves. Each was review-only, and each
  moved up only once a rule existed: an `AggregateConventionTests` gate pinning `Create` to
  `Result<T>`, and a `SliceCohesionTestsBase` that fails the build when a handler or validator is
  stranded from its same-assembly command contract. A fitness-function culture creates a blind spot:
  the dimensions you have not yet written a rule for feel safe because the build is green, when they
  are merely unchecked.
- **Assembly-level tests have edges.** A rule only inspects the assemblies and types you point it at, so
  a forbidden reach outside that scope can slip through unnoticed. The tool sees what you aim it at;
  coverage is a design decision, not automatic.
- **A cost gate is only as sharp as its measurement.** The performance job runs the Short configuration
  (three warmup plus three iterations) to fit a 15-minute budget, which is plenty for a 1000x ratio floor
  and for counting bytes and useless for spotting a five-percent slowdown. Add roughly 25% headroom in
  the ceilings, exactly one ratio floor across the ten benchmarks and two benchmarks with no ceiling at
all, and the honest claim is that it
  catches collapses and new allocations, not creep. Nothing but review stops someone raising a ceiling to
  turn a red gate green.
- **Prose masquerading as enforcement is the real trap.** A version pin held only by a comment is
  exactly what a blanket dependency update walks straight through. The `DependencyVersionTests` gate
  described above turns the MassTransit ban into a build failure on any `MassTransit*` package version,
  and that gate, not a comment, is what keeps the "blanket update reintroduces known-bad dependency"
  red flag from recurring. A fitness-function culture must be ruthless that a comment describing a
  check is not a check.
- **Two gates mean two places to update, and sometimes three.** Add a layer rule and you maintain both
  the MSBuild target and the runtime rule suite, and a rule consumers must obey also goes into the
  consumer-facing `MMCA.Common.Shared.targets`. That is the cost of catching both direct and transitive
  violations in every repo, and the contributor doc names each place so nobody forgets one.

None of these argue against fitness functions. They argue for treating "is this rule actually enforced,
or do I just believe it is" as a question you keep asking.

## Apply this even without MMCA

The pattern ports to any stack and most of it is one afternoon of work:

1. **Pick the one rule you would be most upset to see violated silently.** For most teams that is the
   inward-dependency rule. Write a test that fails when it breaks (NetArchTest or ArchUnitNET in .NET,
   ArchUnit in the JVM world, dependency-cruiser or eslint boundaries in JS).
2. **Add a second, cheaper gate where you can.** A project-reference or import-lint check at build time
   gives instant feedback before the slower assembly-level test runs.
3. **Define the rule body once and parameterize the inputs.** If you have more than one service or repo,
   ship the rules as a shared library with a per-repo map so they cannot drift.
4. **Audit your comments for fake enforcement.** Every "this must always be X" comment is a candidate to
   become a test. If it cannot become a test, at least stop pretending the comment enforces anything.

The rule of thumb is the whole article in one line: **a design rule that is not a check is a hope, and
hope is not an architecture.** If a rule matters, make it fail the build.

---

**What we covered:** why a diagram is not enforcement, how MMCA.Common guards the inward-dependency rule
twice (compile-time MSBuild plus runtime metadata rules), the warnings-as-errors analyzer baseline and CI
test-count floors beneath both, how the rule bodies live once in
`MMCA.Common.Testing.Architecture` and run identically across four repos via `IArchitectureMap`, the
three rule families that matter most (`LayerDependencyTests`, `DomainPurityTests`,
`MicroserviceExtractionTests`), two gates on what a method body may call (raw-string SQL and the
ambient clock), three gates that fail when a handler, a page or a manual case has no test linked to
it, how a folder-width rule turns a layout convention into a build failure
and a residency gate turns a published privacy claim into one, how a committed `.proto` snapshot
freezes the gRPC wire contract in both
directions, how the same package pairs every provisioned SLO alert to a
severity-correct runbook section, how the same idea extends to cost through a committed benchmark baseline
that gates allocations absolutely and latency only as a ratio, and the honest limit that you only
enforce what you write a rule for.

**Next in the series:** the test pyramid behind these fitness functions, more than 15,000 fast tests per framework leg with
no Docker and no database.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the Architecture section
of the contributor guide, or add one NetArchTest rule to your own codebase this week and watch it catch
something.*
- ⭐ Repo: `https://github.com/ivanball/MMCA.Common`
- 📄 The fitness counts (`FACTS.md`) and the Architecture section (`AGENTS.md`) are in the
  repo.

*Tags: Software Architecture, .NET, C Sharp, Testing, Clean Architecture*

*Notes: 2026-12-11 pass against MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:14`), run wf_8bed0277-173; every
anchor in this entry was re-read at the line given and supersedes the older entries below wherever they disagree.
Counts: 218 test methods across 87 abstract `*TestsBase` classes (`FACTS.md:98`), Common's own build executes 1020
(`:101`); `MMCA.Common.Testing.Architecture` still package 25 (`:47`) of 30 (`:20`). CPM analyzer pins:
`MMCA.Common/Directory.Packages.props:325` (Meziantou) and `:331-334` (Threading, Roslynator, Sonar, StyleCop).
Test floors: Common 11250 per leg at `MMCA.Common/.github/workflows/ci.yml:193`, the comment at `:178` saying
"about 10 percent under one framework's measured suite (12579 on net10.0 locally, 2026-11-22)";
`MMCA.Common/AGENTS.md:28` still says "about 5 percent", and the body follows the workflow comment. ADC 6800
(`MMCA.ADC/.github/workflows/deploy.yml:507`, net10 leg `:690`), Store 3800 (`MMCA.Store/.github/workflows/deploy.yml:429`).
Third gate: `MMCA.Common/AGENTS.md:88` ("Two enforcement gates for this repo; add new rules in BOTH") and `:92`
(the consumer-facing `Source/Build/MMCA.Common.Shared.targets`, "never forbids more than the runtime suite does"),
packed to `buildTransitive/` at `Source/Core/MMCA.Common.Shared/MMCA.Common.Shared.csproj:14`. DependencyVersionTests
is subclassed in all four repos: `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Layering/DependencyVersionTests.cs:10`,
`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Layering/DependencyVersionTests.cs:10`,
`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Governance/DependencyVersionTests.cs:9`,
`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/DependencyVersionTests.cs:10`; the body
moves it out of the "stays local" paragraph. Wire freeze: `Bases/Contracts/ProtoContractTestsBase.cs:27`,
`SolutionFileName` `:30`, `ProtoFiles` `:36`, `FrozenProtoContracts` `:41`, `PublishedContractRef` `:47`,
`AcceptedBreakingChanges` `:49-55`, facts `ProtoContracts_ShouldMatch_TheFrozenSnapshot` `:57-59`,
`ProtoFiles_ShouldList_EveryContractsProto` `:65-67`, `ProtoContracts_ShouldNotBreak_ThePublishedContract`
`:73-97`, summary (snapshot cannot tell an addition from a removal) `:16-18`, fail-closed remark `:20-25`, "does
NOT subclass" `:10-12`. `Rules/Contracts/ArchitectureRules.Protos.cs`: `ProtoContractsMatchFrozenList` `:38`, repo
root `:46`, `AssertProtoContract` `:117`, two-direction diff `:126-129`, rpc `:351-362`, enum `:364-370`, field
`:372-380`, transparent `oneof` `:329-331`, unpinned set `:28-31`. ADC: eleven protos (`ProtoFiles` `:9-22`,
entries `:11-21`, four Contracts projects), `FrozenProtoContracts` `:24-170` with 144 lines. Common fixtures:
renumbered field `ProtoContractFitnessTests.cs:53-65`, missing file `:77-88`. Alerts: Common sample
`MinimumAlertSpecs => 6` (`SampleDeploymentObservabilityTests.cs:44`, the six alerts named `:42-43`),
`RequireWorkbook` `:48`; ungated alerts thirty-two, ADC eighteen and Store fourteen, nine gated (three ADC, six
Store) per ADR-062 Revision 2026-12-05 (`Website/docs-src/adr/062-slo-alerting-as-code.md:88`) and the coverage
boundary (`:310-314`); the 18/14 split is the ADR's, while the gated counts were re-counted as `if
(enableSecuritySignalAlerts)` occurrences (Store 6, ADC 3) with the parameter defaulting to false
(`MMCA.Store/infra/main.bicep:50`, `MMCA.ADC/infra/main.bicep:178`). Cost gate: ten `[Benchmark]` methods in
`Tests/Performance/MMCA.Common.Benchmarks/`, the two without a ceiling being `JwtTokenInfoBenchmarks.IsFresh_HandlerPerCall`
(`:34`) and `IsFresh_ExpClaimOnly` (`:42`); `perf-baseline.json` still holds eight ceilings (`:3-12`), one ratio floor
(`:13-19`) and the ~120,000x note (`:2`); perfgate iterates only the baseline-named benchmarks
(`build/perfgate/Program.cs:55-69`). Folder width: the file moved to
`Bases/Governance/Layout/FolderWidthTestsBase.cs` (class `:14`, summary `:8-13`, `MaxDirectFiles` 12 `:23`,
`ExemptFolderSuffixes` `:29`, `Folders_stay_narrow` `:31-33`); the skip set `bin`, `obj`, `Migrations`,
`node_modules`, `wwwroot`, `.git` is `Rules/Governance/Layout/ArchitectureRules.FolderWidth.cs:87`, the MAUI-head
`Platforms` rule `:90-97`, and the `Resources`-is-walked remark `:28`. Not re-opened this pass: the three named
examples of ungated alerts, and the series line's "more than 13,000 fast tests per framework leg" (Article 35's
CI-run figure; the only in-source measurement is 12579 on net10.0 locally, `ci.yml:178`), which needs a fresh CI
run count. 2026-11-25 pass, re-verified 2026-11-25 against MMCA.Common v1.319.0 (`MMCA.Common/FACTS.md:14`).
Every claim changed in this pass was re-read at the anchor given. Counts: `MMCA.Common.Testing.Architecture` is
package 25 (`FACTS.md:47`) of 30 published (`:20`; the metapackage is the thirtieth, `:52`); 186 test methods across
74 abstract `*TestsBase` classes (`:98`), of which Common's own build executes 767 (`:101`). Analyzer layer:
`TreatWarningsAsErrors` `MMCA.Common/Directory.Build.props:19`, `AnalysisLevel` / `AnalysisMode` `:23-24`,
`CodeAnalysisTreatWarningsAsErrors` `:25`, `EnforceCodeStyleInBuild` `:26`; the five analyzers sit in the
`.dcproj`-excluded `ItemGroup` opened at `:153` (references `:154`, `:158`, `:162`, `:166`, `:170`), distinct from
the Source-only `PublicApiAnalyzers` group at `:134-135`; CPM pins `MMCA.Common/Directory.Packages.props:317`
(Meziantou) and `:323-326` (Threading, Roslynator, Sonar, StyleCop); `dotnet_analyzer_diagnostic.severity = error`
at `.editorconfig:314` and `# REPO-SPECIFIC DELTAS` at `:798`, both re-read at the same lines in MMCA.Common,
MMCA.ADC, MMCA.Store and MMCA.Helpdesk; header `:5`. Test floors: Common `--minimum-expected-tests 11250` per
framework leg (`MMCA.Common/.github/workflows/ci.yml:185`), "about 5 percent under the measured per-framework
total" and the 22500 `release.yml` floor per `MMCA.Common/AGENTS.md:28`; the executed figure 9,122 is dropped
from the body because it cannot sit under an 11250 per-leg floor and no current CI run was read; ADC 5000
(`MMCA.ADC/.github/workflows/deploy.yml:448`, net10 leg `:611`), Store 2650 (`MMCA.Store/.github/workflows/deploy.yml:375`).
Grpc bars: `Grpc_ShouldNotDependOn_Domain` / `_Application` / `_Infrastructure` are in the shared
`Bases/Layering/LayerDependencyTestsBase.cs:98-106` (vacuous without a Grpc assembly, comment `:98`), so every
consumer runs them; `FrameworkSanityTests` (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/FrameworkSanityTests.cs:13`)
holds only the `IMessageBus`, `IJwksProvider` and `ILiveChannelPublisher` placement facts (`:19-32`, summary
`:7-12`). `DependencyVersionTests` (`Governance/DependencyVersionTests.cs:11`) is the MassTransit ban of ADR-118
driven by `DependencyVersionTestsBase` (`Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/DependencyVersionTestsBase.cs:10`;
summary `:5-9`, the `MassTransit` prefix rule `:22`); no subclass of the base exists under MMCA.ADC, MMCA.Store or
MMCA.Helpdesk `Tests/` (Grep this pass); the ban is restated at `MMCA.Common/AGENTS.md` Gotchas. The v8 pin and its
major-version gate are gone (removed with MassTransit in v1.316.0, per the run's anchor facts), so the trade-offs
bullet now names the ban and no longer makes a scorecard-wording claim. `MicroserviceExtractionTests`:
`Rules/Layering/ArchitectureRules.Transport.cs:14-23` lists MassTransit, RabbitMQ.Client,
Azure.Messaging.ServiceBus, Amazon.SQS, Amazon.SimpleNotificationService, Grpc and Google.Protobuf; the core layers
depend on `IEventBus` (`:39`, and `MMCA.Common/AGENTS.md` SaveChanges flow: `IMessageBus` is the transport the
processor drains, not an application API). Residency gap closed: ADC's changes filter classifies `PRIVACY.md`,
`infra/OPERATIONS.md` and `Docs/ManualTestSuite/*.md` as code (`MMCA.ADC/.github/workflows/deploy.yml:206-210`),
Store adds `infra/DISASTER-RECOVERY.md` (`MMCA.Store/.github/workflows/deploy.yml:206-211`). ADC protos: ten
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Contracts/ProtoContractTests.cs:9-21`, entries `:11-20`,
still four Contracts projects), `FrozenProtoContracts` `:23` with 128 lines `:25-152`, closing `:153`. Ungated
alerts: twenty-five, ADC fifteen and Store ten, all with triage, three Store security-signal rules behind
`enableSecuritySignalAlerts` (default false) set from the `ENABLE_SECURITY_SIGNAL_ALERTS` repository variable
(`Website/docs-src/adr/062-slo-alerting-as-code.md:741-750`). ADR-147 section (added this pass):
`Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/TestGaps/HandlerTestCoverageTestsBase.cs:16`
(summary `:4-13`, `Map` `:18`, `RepoRoot` `:21`, `TestsRoots` `["Tests"]` `:24`, `AllowedUntestedHandlers` `:27`,
`MinimumHandlers` 1 `:33`, facts `:36-37`, `:40-41`); `PageE2ECoverageTestsBase.cs:16` (summary `:4-13`,
`SourceRoot` `:22`, `E2ESourceRoots` `["Tests/E2E"]` `:25`, `AllowedUntestedRoutes` `:28`, `MinimumRoutes` 1 `:31`,
facts `:34-35`, `:38-39`, `:42-43`); `ManualCaseTraitTestsBase.cs:14` (summary `:4-11`, `TestsRoot` `:20`,
`SuiteFolder` `Docs/ManualTestSuite` `:23`, `MinimumLinkedCases` 1 `:26`, facts `:29-30`, `:33-34`); ADR file
`Website/docs-src/adr/147-test-gaps-risk-ratchets-and-traceability.md` (header added). Cost gate anchors moved:
`performance-smoke` `ci.yml:514`, name `:515`, `timeout-minutes: 15` `:518`, the BenchmarkDotNet run `:550`,
`build/perfgate` `:559`. Flag (2026-11-25): which consumers subclass the three ADR-147 bases was not read this
pass, so the body claims no adopter. Flag (2026-11-25): the three named examples of ungated alerts (dead-lettered
outbox messages, a failed revision activation, the gateway availability probe) were not re-opened in the bicep
templates this pass. The series line reads "more than 15,000 fast tests per framework leg" to match Article 35's title (test-pyramid.md:1), whose count comes from CI run 48659996745 (15,444 net11.0 and 15,441 net10.0, read from the run log 2026-12-11 by the main session). Anchors not
named in this entry are as of the 2026-10-22 pass that follows and are superseded wherever this entry moves one
(that pass's Grpc-in-FrameworkSanityTests, MassTransit-v8 pin, residency-gap, eight-proto, nineteen-alert and
perf-gate line readings no longer hold).
2026-10-22 pass against MMCA.Common v1.250.0 (re-verified 2026-10-22). Every anchor below was re-opened
this pass and is given at the line it holds today; the 2026-10-08 (v1.233.0) and 2026-10-02 (v1.221.0) passes are
superseded wherever an anchor moved. Counts come from the CI-gated `MMCA.Common/FACTS.md` ("As of: 2026-10-21
(framework v1.250.0)" at `:4`, "Current: v1.250.0" at `:14`): 159 test methods across 63 abstract `*TestsBase`
classes (`:81`), of which MMCA.Common's own build executes 458 (`:84`), and `MMCA.Common.Testing.Architecture` is
package 18 of the 22 published (`FACTS.md:19` for the count, `:39` for its position in the numbered list). FACTS
still names the consuming repos as "Common, ADC, Store" (`:83`), while the four-codebase reading rests on the
Helpdesk map below. Scorecard row 14 Testability & Test Strategy
(`Website/docs-src/governance/common-ArchitectureScorecard.md:78`) restates "157 methods across 63 abstract
bases", which disagrees with FACTS (159/63); the article follows FACTS and states no executed count. The same row
still carries the superseded pyramid figure, "~2,254 [Fact]/[Theory]" (`:78`), as does the comment at
`MMCA.Common/.github/workflows/ci.yml:160`; the body and the "Next in the series" line follow Article 35's measured count instead (8,386 tests executed, 0 skipped, by the `build-and-test` job of CI run 39625216950, 2026-10-21, the v1.250.0 release PR, against `--minimum-expected-tests 2000` at `ci.yml:163`), as "a suite that executes 8,386 tests in CI" and "more than 8,000 fast tests" (2026-10-22 catch-up
run). 2026-10-22 changes. (a) Fitness counts move from 153/61 to 159/63 (FACTS `:81`). (b) The analyzer CPM pins
move to `MMCA.Common/Directory.Packages.props:233` (Meziantou) and `:239-242` (Threading, Roslynator, Sonar,
StyleCop). (c) ADC proto adoption: eight protos (`user_notification_export.proto` added), `ProtoFiles` at
`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Contracts/ProtoContractTests.cs:9-19` (entries `:11-18`),
`FrozenProtoContracts` at `:21` with its list at `:22-122` holding 99 entries (`:23-121`), still with no comment
above it (`:19-21` read). (d) Alert gate: `RequireWorkbook` defaults to true
(`Bases/Governance/ObservabilityConventionTestsBase.cs:60`, doc `:53-59`), so the body reads four facts rather than
three plus an opt-in fourth, matching ADR-062 Revision 2026-10-19 (`062-slo-alerting-as-code.md:513`, default-true
item `:532-536`) and Revision 2026-10-21 (`:541`, the workbook fact running for both consumers at `:556`); the
whole-token heading predicate `HeadingNamesAlert` (`:168-178`) joins the body in place of a plain infix match.
(e) Consumer floors: MMCA.ADC 6
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/ObservabilityConventionTests.cs:14`, reason
`:9-13`), MMCA.Store 5
(`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/ObservabilityConventionTests.cs:13`, reason
`:9-12`), matching ADR-062 ("six paired alerts on ADC and five on Store", `:341-342`). (f) Ungated alerts: sixteen,
nine on ADC and seven on Store, all with written triage (`062-slo-alerting-as-code.md:294`, `:341-342`, Revision
2026-10-19 item 2 at `:524-526`); the named examples sit at `:294-297` and in the trade-off at `:384-387`.
(g) The `LayerDependencyTests` parenthesis is narrowed: the base encodes only the UI bars
(`Bases/Layering/LayerDependencyTestsBase.cs:90-96`), and the Grpc no-Domain, no-Application, no-Infrastructure
bars are Common-only (`FrameworkSanityTests.cs:22-34`). (h) Common's sample is no longer called the only
`RequireWorkbook` opt-in; it states true explicitly (`SampleDeploymentObservabilityTests.cs:24`, reason `:22-23`).
Analyzer layer (section added 2026-10-08), grounded in ADR-132
(`Website/docs-src/adr/132-build-strictness-analyzer-policy.md`, Accepted 2026-10-07 at `:4`, Decision `:28-113`,
decision 5 and the compare script at `:68-78`, suppression-pressure trade-off `:135-136`) and re-read in source:
`TreatWarningsAsErrors` (`MMCA.Common/Directory.Build.props:7`), `AnalysisLevel` / `AnalysisMode` (`:11-12`),
`CodeAnalysisTreatWarningsAsErrors` (`:13`), `EnforceCodeStyleInBuild` (`:14`), the five analyzer
`PackageReference`s under the `.dcproj` exclusion (`:130`, references at `:131`, `:135`, `:139`, `:143`, `:147`,
group closes `:151`), `dotnet_analyzer_diagnostic.severity = error` (`MMCA.Common/.editorconfig:312`, same line in
ADC, Store and Helpdesk), the baseline contract header (`:5-8`) and the `# REPO-SPECIFIC DELTAS` marker (`:821` in
all four); `TreatWarningsAsErrors` / `CodeAnalysisTreatWarningsAsErrors` also at `MMCA.ADC/Directory.Build.props:10`,
`:13`, `MMCA.Store/Directory.Build.props:10`, `:13`, `MMCA.Helpdesk/Directory.Build.props:13`, `:16`. Floors:
`--minimum-expected-tests 2000` (`MMCA.Common/.github/workflows/ci.yml:163`; the stale "~2,254" comment at `:160`), ADC
5000 (`MMCA.ADC/.github/workflows/deploy.yml:366`), Store 2650 (`MMCA.Store/.github/workflows/deploy.yml:338`). The
coverage floor is left to Article 35 (`test-pyramid.md:310`, the "Runner and gate" section). Maps: MMCA.Common
ships `CommonArchitectureMap`
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/CommonArchitectureMap.cs:15`) plus
`FrameworkModuleArchitectureMap` (`Domain/EntityModel/FrameworkModuleArchitectureMap.cs:16`, purpose in its XML
doc `:5-15`), used by `Domain/EntityModel/ImmutabilityTests.cs:13` and `EntityConventionTests.cs:14`; ADR-015
Revision 2026-10-07 records the second map (`015-architecture-fitness-functions.md:657`). Helpdesk's consumption:
its committed `local.props` sets `UseLocalMMCA=true` (`MMCA.Helpdesk/local.props:6`) and its AGENTS.md states
local-source mode is the default (`MMCA.Helpdesk/AGENTS.md:33`). Residency gap: ADC classifies `*.md` as docs-only
(`MMCA.ADC/.github/workflows/deploy.yml:138`) and gates its unit and architecture test step on a code diff (step
`:350`, condition `:351`), per ADR-105's trade-off (`105-data-residency-build-gate.md:173-178`) and Revision
2026-10-06 (`:205`, trade-off bullet `:210`); Store's equivalents are cited from the ADR, not re-opened. Wire
freeze: `IntegrationEventContractTestsBase.cs:18`; `ProtoContractTestsBase.cs:19`, `SolutionFileName` `:22`,
`ProtoFiles` `:25`, `FrozenProtoContracts` `:30`, the fact `:32-34`; `Rules/Contracts/ArchitectureRules.Protos.cs`
method `:38`, repo root `:46`, two-direction diff `:68-71`, rpc rendering `:293-304` (streaming prefixes
`:301-302`), enum `:306-312`, field `:314-322`, transparent `oneof` `:271-273`, unpinned set `:28-31`, the
statement-based parser recorded in ADR-015 Revision 2026-10-06 (`:615`, Protos anchors at `:650`). The fixture
pair: `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Contracts/ProtoContractFitnessTests.cs:14`,
renumbered field `:52-64`, missing file `:76-87`. The regenerate comment is MMCA.Store's only
(`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Contracts/ProtoContractTests.cs:21-24`, its four protos
at `:13-19`). Alert runbooks: `Bases/Governance/ObservabilityConventionTestsBase.cs` declares the base at `:30`,
the `-alert-` infix at `:32`, `MinimumAlertSpecs` 3 at `:39`, `ResourceAssembly` at `:51`, `RequireWorkbook` at
`:60`, `MonitoringWorkbookOrDashboard_IsProvisioned_WhenRequired` (`:67-79`),
`SloAlertSpecs_AreDiscovered_GateIsNotVacuous` (`:81-89`),
`EveryProvisionedSloAlert_HasASeverityCorrectRunbookSection` (`:91-117`),
`EveryRunbookAlertSection_MapsToAProvisionedAlert` (`:119-131`), the parse anchors (`:137-138`), the
key-versus-severity count (`:145`) and `HeadingNamesAlert` (`:168-178`). The embedded pair at
`MMCA.ADC.Architecture.Tests.csproj:17-22` holds; Common's `SampleDeploymentObservabilityTests`
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/SampleDeploymentObservabilityTests.cs:12`,
floor 4 at `:20`, `RequireWorkbook` at `:24`; ADR-062 `:285-289`); Helpdesk has no observability subclass
(directory listing below). The text-gate limit is ADR-062's trade-off at `:373-374`, the floor bullet at
`:365-366`. Scorecard indices: evidence as of 2026-10-22 at v1.250.0 (`:5`), Maturity 97.3% (319/328) at `:9`
and Implementation 85.4% (700/820) at `:10`; row N sits at line 64+N, so §3 Clean Architecture is `:67` (Maturity 4
/ Implementation 9, "domain verified framework-free"), §4 Domain-Driven Design `:68` (the `AggregateConventionTests`
gate pinning `Create` to `Result<T>`), §5 Vertical Slice Architecture `:69` (slice cohesion "machine-enforced" by
`SliceCohesionTestsBase`), §25 Navigation & Information Architecture `:89`, §26 Front-End Security `:90`, §32
Dependency & Supply-Chain `:96` (the MassTransit-v8 pin as a build gate "so the 'blanket update reintroduces
known-bad dependency' red flag cannot recur") and §34 Architecture Governance & Docs `:98` (Maturity 4 /
Implementation 8). The maintainability reference is §34: rubric v2 §16 is AI-Native Application Architecture
(`Website/docs-src/governance/ArchitectureEvaluationCriteria.md:469`, scorecard `:80`), and the former
Maintainability & Evolvability criteria live in §32, §33 and §34 (`:19`, §34 heading at `:890`, its "absorbs the
former §16" intent at `:892`). The two-gate grounding is `MMCA.Common/AGENTS.md` (`MMCA.Common/CLAUDE.md:3` is an
`@AGENTS.md` import stub): the `## Architecture` heading at `:65` and "Two enforcement gates; add new rules in BOTH"
with the MSBuild target and the NetArchTest tier at `:69-71`. "Most" bases take `IArchitectureMap`:
`FolderWidthTestsBase` takes an abstract `RepoRoot` (`Bases/Governance/FolderWidthTestsBase.cs:20`) and
`ProtoContractTestsBase` a `SolutionFileName` and `ProtoFiles` (`Bases/Contracts/ProtoContractTestsBase.cs:22`,
`:25`). Method-body gates (subsection added 2026-10-08). ADR-125 (`Website/docs-src/adr/125-parameterized-sql-only.md`,
Accepted 2026-09-19 at `:4`, the "ban is a test" decision bullet at `:67`): `RawSqlConventionTestsBase` is declared
at `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/RawSqlConventionTestsBase.cs:31` with the
abstract `Map` (`:33`), `AllowedFiles` empty by default as the adoption ratchet (`:39`), the textual-scan limits
including the string-literal false positive (`:21-28`), the inherited `[Fact] ModuleCode_UsesParameterizedSqlOnly`
(`:65-66`) failing when no source directory is found (`:70-72`), whole-line `//` comments skipped (`:105`), and the
four banned members matched by `RawSqlAccessRegex` (`:115-116`); the interpolated siblings and
`IRawSqlQueryExecutor` staying allowed is the base's own summary (`:5-10`). MMCA.Store's subclass is
`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/RawSqlConventionTests.cs:12`, map at `:15`, empty
`AllowedFiles` at `:18`; ADC (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/RawSqlConventionTests.cs:14`)
and Helpdesk (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:191`) subclass
it too. ADR-128 (`Website/docs-src/adr/128-time-as-an-input.md`, Accepted 2026-10-01 at `:4`, "an IL-scanning
fitness test" at `:30`): `ClockReadTestsBase` is declared at
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/ClockReadTestsBase.cs:15` with the abstract
`Map` (`:17`), `AllowedClockReaders` empty by default (`:24`, entries are type names, namespace prefixes or single
members, `:19-23`) and the single `[Fact] DomainAndApplication_ShouldNotReadTheAmbientClock` (`:26-28`) calling
`ArchitectureRules.DomainAndApplicationDoNotReadTheClock` (`Rules/Domain/ArchitectureRules.ClockReads.cs:59`), whose
five banned getters are at `:20-27`, whose Mono.Cecil IL scan covering lambdas and async state machines is the
remark at `:40-45`, whose built-in `BaseDomainEvent` exemption is at `:14`, and which reads only the map's Domain
and Application assemblies (`:68-69`). MMCA.ADC's subclass is
`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Domain/ClockReadTests.cs:8`, supplying
`AdcArchitectureMap` (`:10`) and no allowlist; MMCA.Store's
(`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Domain/ClockReadTests.cs:9`, allowlist at `:18`)
carries one reviewed exemption per ADR-128 and is not described in the body. The four-codebase reading: MMCA.Helpdesk
supplies `HelpdeskArchitectureMap : ArchitectureMapBase`
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/HelpdeskArchitectureMap.cs:8`), alongside
`ArchitectureTests`, `FolderWidthTests`, `ContractImplementationTests`, `ServiceContractPurityTests`,
`DecoratorPipelineOrderTests`, `MiddlewarePipelineOrderTests`, `AnonymousEndpointTests`,
`DeleteBehaviorConventionTests` and `TicketsExportScopeTests` in that same folder (directory listing read this
pass). The `DomainPurityTests` ten-entry ban list (`Rules/Layering/ArchitectureRules.Purity.cs:9-21`), the
`MicroserviceExtractionTests` MassTransit rule (`Rules/Layering/ArchitectureRules.Transport.cs:13`; the base also
bans Grpc and Protobuf, `:33`, which the body understates rather than contradicts), `FrameworkSanityTests`
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/FrameworkSanityTests.cs:13`, Grpc bars
`:22-34`), `DependencyVersionTests` (`Governance/DependencyVersionTests.cs:9`), the LayerEnforcement import
(`MMCA.Common/Directory.Build.props:166`) and NetArchTest.eNhancedEdition (`MMCA.Common.Architecture.Tests.csproj:58`)
were re-read at those anchors. Folder width: `FolderWidthTestsBase.cs:14` declares the base, `RepoRoot` abstract
(`:20`), `MaxDirectFiles` 12 (`:23`), `ExemptFolderSuffixes` empty (`:29`), delegating to
`ArchitectureRules.FoldersStayNarrow` (`:33`); ADR-109 decision 6 records all four subclasses and the Common-only
`ExemptFolderSuffixes` override (109:80-88) and the schema point (109:115);
`MMCA.Common/Source/Core/MMCA.Common.Shared/Conventions/ModuleNameConventions.cs:38-51` derives the module name.
Data residency: `Bases/Governance/DataResidencyTestsBase.cs:14` with `Map` (`:16`), `ForbiddenResidencyClaims`
(`:24`), the inherited `[Fact]` (`:26`) resolving the repo root (`:29`), reading `PRIVACY.md` (`:35`), asserting the
region (`:37-38`) and rejecting each forbidden claim (`:40-43`), the abstract `ExtractDeployedRegion` (`:87`) and
`Normalize` (`:93`); the consumer parsing (ADC `deploy.yml` and "central United States", Store
`infra/DISASTER-RECOVERY.md` and the two ADC regions) rests on the 2026-10-08 audit and was not re-opened; ADR-105
scope at 105:7-8. Cost gate: `performance-smoke` (`MMCA.Common/.github/workflows/ci.yml:310`) named `Performance
gate (BenchmarkDotNet Short + baseline verify)` (`:311`), `timeout-minutes: 15` (`:314`), the Short-job rationale
comment (`:341`), the `--filter "*" --job Short` run (`:343`) and the `build/perfgate` step (`:352`).
`MMCA.Common/build/perfgate/Program.cs`: empty results directory (`:29-33`), missing allocation benchmark
(`:59-62`), no allocation data (`:63-66`), strict ceiling compare (`:67-70`), missing ratio side (`:82-86`), ratio
`mean(slow)/mean(fast)` and floor check (`:88-91`). `Tests/Performance/perf-baseline.json`: header comment (`:2`),
`allocationCeilingsBytes` (`:3-12`), the single `IsSatisfiedBy_RecompileEachCall` over `IsSatisfiedBy_CachedCompile`
floor at `minRatio` 1000 (`:13-19`). The five-percent characterization is ADR-060's "The Short job cannot see small
latency regressions" (`Website/docs-src/adr/060-performance-regression-gate.md:171`). `Load Test (k6)`
(`MMCA.ADC/.github/workflows/load-test.yml:1`) on `workflow_dispatch` (`:14`) plus `cron: "0 6 1 * *"` (`:23`). The
trade-offs bullet on prose masquerading as enforcement rests on scorecard §32 (`common-ArchitectureScorecard.md:96`).
The Article 35 pointer rests on ADR-015's "structure / registration" boundary
(`Website/docs-src/adr/015-architecture-fitness-functions.md:98`; Revision (2026-08-18) headings at `:106` and
`:283`) and on ADR-058 shipping the booted-host conformance bases in `MMCA.Common.Testing`
(`Website/docs-src/adr/058-runtime-conformance-suites-as-a-package.md:29`). The NavigationFlow `because:` strings
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Ui/NavigationContractTests.cs:40`, `:42`, the
auth-posture fact at `:45` and its assertion at `:78`) and `FormsConventionTestsBase`
(`Bases/Ui/FormsConventionTestsBase.cs:27`, required markers `UnsavedChangesGuard`, `IsDirtyAccessor` and
`<MudForm` at `:65-68`, floor `MinimumCreateForms` at `:53`, floor assertion `:235-236`) were re-read this pass; the
prior Forms anchors (`:38`, `:50-51`, `:66-67`) did not point at those members. The header's Group G25 Testing &
Quality Infrastructure has the chapter file `group-28-testing-infrastructure.md`
(`Website/docs-src/onboarding/00-group-taxonomy.md:83`, the G28 row at `:82`). `MiniProfiler.Shared` is the direct
`<PackageReference>` at `Source/Core/MMCA.Common.Application/MMCA.Common.Application.csproj:23`, with
`MiniProfiler.AspNetCore.Mvc` named only in the comments at `:14` and `:19`. Earlier coverage additions retained:
the documentation-as-contract section (2026-07-27), the cost gate (2026-07-28, ADR-060), the alert-runbook section
(2026-08-01, ADR-062), the wire-freeze section (2026-08-20, ADR-015 Revision), the folder-width and residency
subsections (2026-09-19, ADR-109 and ADR-105), the analyzer layer and method-body gates (2026-10-08, ADR-132,
ADR-125 and ADR-128).*

- Full series index: https://ivanball.github.io/writing.html
