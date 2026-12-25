# ADR-015: Architecture Invariants Enforced as Fitness Functions

## Status
Accepted. Revised 2026-08-18 (two new rule families, namespace dependency cycles and trailing
`CancellationToken` declarations, plus a **third enforcement layer**: a compile-time public-API surface
gate with committed baselines. The "in two layers" framing in the Decision below is superseded; see the
Revision (2026-08-18) at the end). Revised again the same day for the Section B wave: two further rule
families join the library, a `.proto` wire-contract gate and an idempotency-intent gate, and the counts
move to **104 test methods across 36 bases**, superseding the 102/34 figure the first revision
recorded. See the second section, Revision (2026-08-18): Section B rule families. Revised 2026-08-18
against the released framework v1.154.0: MMCA.Common's own build then executed **99** of the 104 methods
and the public-API baselines then held **5,150 declarations**. Revised 2026-08-23: the method and base
counts moved again and are no longer restated in this record's live text, since `MMCA.Common/FACTS.md`
owns them (`:51`, `:54`) and is drift-gated in CI; the Decision's `--minimum-expected-tests` figure is
corrected to the floor CI actually applies. See Revision (2026-08-23) at the end. Revised 2026-09-01:
the public-API gate's file, declaration and coverage figures are corrected in place (sixteen baseline
pairs, one per published package except `MMCA.Common.UI.Maui`, with the package count left to
`MMCA.Common/FACTS.md`), and three citations are re-anchored. See Revision (2026-09-01) at the end.
Revised 2026-09-03: the one accepted namespace cycle changed shape (its middle node is `Messaging`, not
the dissolved `Settings` folder), the shared rule library and MMCA.Common's own subclasses moved into
feature folders, and the unshipped-baseline declaration figure is re-counted. See
Revision (2026-09-03) at the end.
Revised 2026-09-09: [ADR-115](115-strongly-typed-identifiers-opt-in.md) adds a rule family
(`StronglyTypedIdsAreReadonlyRecordStructs`, exposed as `StronglyTypedIdTestsBase`, subclassed by
MMCA.Common, MMCA.ADC and MMCA.Store but not MMCA.Helpdesk, and vacuously satisfied where it runs).
Revised 2026-09-11: the method, base and executed counts that entry
restated are removed from this record's live text, because
[FACTS.md](https://github.com/ivanball/MMCA.Common/blob/main/FACTS.md) owns them (`FACTS.md:51`,
`:54`), is generated from source by `FactsGenerator` and is drift-gated in CI, so a figure transcribed
here goes stale between audits while the generated one cannot. What this record states instead is the
structure the figures describe: one shared rule library of abstract `*TestsBase` classes, subclassed
per repo. Six citations that moved are re-anchored. See Revision (2026-09-11) at the end.
Revised 2026-09-19: the public API gate covers two more projects than this record said, so the baseline
file count, the header-only list and the unshipped declaration figure are corrected in the live text
(eighteen baseline pairs then, twenty-one by 2026-10-01, still one per published package except
`MMCA.Common.UI.Maui`). See Revision (2026-09-19) at the end.
Revised 2026-10-01 (RS0026 / RS0027 move from off to error, with each already-shipped overload pair
suppressed at its own declaration; see Revision below).
Revised 2026-10-06: the ADR-115 rule runs in three of the four repos rather than every repo, the
idempotency gate is exercised by MMCA.Common's own controllers, and the baseline and proto fixture
figures are re-counted. See Revision (2026-10-06) at the end.
Revised 2026-10-07: MMCA.Common runs a second architecture map, `FrameworkModuleArchitectureMap`, over
its own aggregates, the shipped baselines are re-counted against v1.233.0, and the anchors that moved
are refreshed.
Revised 2026-10-21: two rule families joined the library since v1.233.0 (Liskov substitutability,
`SubstitutabilityTestsBase`, and a two-way `PRIVACY.md` inventory gate, `PiiInventoryTestsBase`) and
`PiiConventionTestsBase` gained the reverse erasure checks; the shipped public API baselines are
re-counted against v1.250.0 (8,434 declarations, every unshipped file header-only) and anchors
refreshed after v1.250.0, the counts `FACTS.md` owns now sitting at `:81` / `:84`.
Revised 2026-10-24: the cloud vendor boundary joins the gates as a build target plus an architecture rule pair ([ADR-134](134-cloud-neutral-core-vendor-adapters.md)). See Revision (2026-10-24) at the end.
Revised 2026-10-25: the type-level cloud vendor rule's Azure and AWS roots lost the trailing dot that let it pass vacuously, and both vendor lists now cover Google. See Revision (2026-10-25) at the end.
Revised 2026-10-26: the Decision now names the language-model isolation pair (`EnforceAiLayerBoundary`
plus `AiDependencyIsolationTestsBase`, subclassed in all four repos) as an enforced invariant, the
public API gate covers 25 projects with 8,561 shipped declarations, the unshipped files hold 64 new
declarations and 9 removals because no promotion has run at the v1.257.0 to v1.261.0 tags, and the
cloud vendor target's match list and anchors are refreshed. See Revision (2026-10-26) at the end.
Revised 2026-10-28: the release roll-over ran at v1.264.0, so every unshipped file is header-only
again and the 25 shipped baselines hold 8,662 declarations (the `MMCA.Common.Gcp` surface now
shipped); the `ui-e2e`, `CHANGELOG.md` and `AGENTS.md` anchors are refreshed. See Revision (2026-10-28) at the end.
Revised 2026-11-23: the whole-solution test floor is per framework (`--minimum-expected-tests 11250`
on each of the `net10.0` and `net11.0` legs, replacing the single 2000 floor), the public API gate
covers 29 projects with 11,665 shipped declarations, the cloud vendor build target names
`MMCA.Common.Azure.Startup` as a fifth adapter, and the build layer's further per-package boundary
targets are recorded.
Amended 2026-11-24 (MMCA.Common 1.318.0): the runtime layer no longer runs on NetArchTest. The
`MMCA.Common.Testing.Architecture` package carries its own rule engine over
`System.Reflection.Metadata` (entry point `ArchitectureTypes`, result `ArchitectureRuleResult`) with
the same verdicts, and the IL-reading rules read method bodies through the same engine instead of
Mono.Cecil. "Via NetArchTest" in the Decision and "the NetArchTest suite" in the Rationale are
superseded. See Amendment (2026-11-24) at the end.
Revised 2026-12-05 (MMCA.Common v1.335.0): four shipped bases tighten (the domain-event-handler save
walk enters framework helpers, raw-queryable exemptions are repo-relative paths, the error catalog
reads module API and Infrastructure assemblies, the cryptography rule scans module layers and fails a
stale entry), and the hub exemption names the full type. See Revision (2026-12-05) at the end.
Revised 2026-12-06: the Decision names four enforcement layers in place (the framework build guard,
the consumer build guard in `MMCA.Common.Shared.targets`, the runtime suite on the package's own
`ArchitectureTypes` engine, and the public API gate) instead of "two layers" plus addenda; the
ADR-115 rule and `SubstitutabilityTestsBase` run in all four repos, Helpdesk included, superseding
"not MMCA.Helpdesk" (2026-09-09) and "three of the four repos" (2026-10-06); `WebAssetsRestoreTestsBase`
joins the library and the error catalog treats a `RequireUserId` code as shared (v1.336.0); anchors
are refreshed after v1.338.0. See Revision (2026-12-06) at the end.
Amended 2026-12-07 (MMCA.Common 1.339.0): the gRPC contract gate checks for breaking changes against
the PUBLISHED contract (the `.proto` files at the merge base, read through git) as well as the frozen
snapshot, with deliberate removals named in `AcceptedBreakingChanges`, and a new
`ServiceCallCycleTestsBase` fails on a cycle in the synchronous service call graph unless it is
allowed with a reason. See Amendment (2026-12-07, MMCA.Common 1.339.0) at the end.
Revised 2026-12-08: `build-and-test` is one of twelve required merge gates on MMCA.Common `main`, not
eight as the 2026-08-18 entry counts; the consumer build guard anchor is refreshed. See Revision
(2026-12-08) at the end.
Revised 2026-12-18: `build-and-test` is one of thirteen required merge gates, `coverage-risk`
([ADR-147](147-test-gaps-risk-ratchets-and-traceability.md)) being the thirteenth; four shipped
additions to the rule library are recorded (source-file length, entity read scope, request
authorization and reserved log-template names), and the shipped public API baselines are re-counted
at v1.346.0. See Revision (2026-12-18) at the end.
Revised 2026-12-24 (MMCA.Common v1.353.0): a declared scope provider must also be registered, and two opt-in
bases cover hand-written loads of scoped entities and a complete architecture map; see Revision (2026-12-24). The Rationale and Related name the MassTransit ban of ADR-118 instead of the retired v8 pin.

## Context
The codebase rests on invariants that are easy to state and easy to erode by accident: clean-
architecture layer flow (Domain depends on nothing above it), module isolation (no module reaches into
another's internals), transport staying at the edge (no MassTransit / gRPC / Protobuf in Domain /
Application / Shared, ADR-006/007/008), every integration event declaring a `SchemaVersion`
(ADR-010), every outbound client wiring resilience (ADR-009), and the MassTransit-v8 pin (ADR-016).
"Remember the rule" does not survive a growing change history. Several existing ADRs already rely on
"a fitness function enforces this" without an ADR that establishes the approach itself.

## Decision
Enforce architectural invariants as **automated checks that gate the build**, in four layers: a
compile-time guard over the framework's own projects, the same layer rules shipped to consumer
projects, runtime fitness functions, and a compile-time public API surface gate.

1. **Compile-time guard.** `MMCA.Common.LayerEnforcement.targets` (imported for every `Source/` project)
   inspects `ProjectReference`s in a pre-build step and **fails the build** before tests run if a layer
   references a forbidden upstream layer. This catches the most common mistake (a bad project reference)
   with the fastest possible feedback. The file holds fourteen targets: the four layer guards
   (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets:20`, `:38`, `:53`, `:67`), the
   core transport guard (`:83`), the language-model guard (`:108`), the cloud vendor guard (`:155`)
   and seven per-package guards (`:191` to `:327`).
2. **Consumer compile-time guard.** `MMCA.Common.Shared.targets`, shipped in the Shared package's
   `buildTransitive/`, applies the layer rules to every `{App}.{Module}.{Layer}` consumer project
   through its `MmcaEnforceConsumerLayerBoundaries` target
   (`MMCA.Common/Source/Build/MMCA.Common.Shared.targets:67`; `MMCA.Common/AGENTS.md:92`).
3. **Runtime fitness functions.** A shared `MMCA.Common.Testing.Architecture` package
   holds the rule bodies once: an `ArchitectureRules.*` library (layers, modules, transport, events,
   entities, handlers, naming, controllers, immutability, governance, purity, specifications, slices,
   and localization in two rules: resx translation-coverage and no-hardcoded-UI-literal text, among
   others) plus
   abstract `*TestsBase` classes parameterized by an `IArchitectureMap`. Each repo
   (Common / Store / ADC / Helpdesk) supplies a primary `IArchitectureMap` implementation
   (`CommonArchitectureMap`, `StoreArchitectureMap`, `AdcArchitectureMap`, `HelpdeskArchitectureMap`)
   declaring its layer and module assemblies, then inherits the test bases. MMCA.Common adds a second
   map, `FrameworkModuleArchitectureMap`, that registers its own Shared, Domain and Application
   assemblies as one module named `Framework` so the module-scoped DDD rules run over the aggregates
   the framework ships (see the Revision (2026-10-07) at the end). The same rules run identically
   everywhere on the package's own metadata engine, `ArchitectureTypes`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/ArchitectureTypes.cs:37`), over the
   compiled assemblies (see the Amendment (2026-11-24) at the end).
4. **Public API surface gate.** Every packable `Source/` project except `MMCA.Common.UI.Maui` runs
   `Microsoft.CodeAnalysis.PublicApiAnalyzers` against committed `PublicAPI.Shipped.txt` /
   `PublicAPI.Unshipped.txt` baselines, so widening or breaking a package's public surface fails the
   build until the baseline diff is committed (`MMCA.Common/Directory.Build.props:124-140`; see the
   Revision (2026-08-18) at the end).

The language-model boundary is held by one pair across the build and runtime layers. The
`EnforceAiLayerBoundary` target (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets:108`,
condition at `:110`) fails the build when `MMCA.Common.AI` or an `MMCA.Common.AI.*` adapter references
Domain, Application, Infrastructure, API, Grpc or UI (`:112-118`, error at `:120-121`). `AiDependencyIsolationTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/AiDependencyIsolationTestsBase.cs:19`)
holds the other direction with two facts: language-model SDKs stay at the model boundary (`:23`) and
the governed package stays behind Infrastructure (`:27`). All four repos subclass it:
MMCA.Common (`Tests/Architecture/MMCA.Common.Architecture.Tests/Layering/AiDependencyIsolationTests.cs:14`),
MMCA.ADC (`Tests/Architecture/MMCA.ADC.Architecture.Tests/Layering/AiDependencyIsolationTests.cs:14`),
MMCA.Store (`Tests/Architecture/MMCA.Store.Architecture.Tests/Layering/AiDependencyIsolationTests.cs:15`)
and MMCA.Helpdesk (`Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:251`). The
boundary itself is recorded in [ADR-120](120-governed-chat-client-boundary.md).

These tests run inside the normal `dotnet test` / CI tier, so a violated invariant fails CI like any
other test (the whole-solution run that carries them runs once per target framework, the
`build-and-test-tfm` matrix over `net10.0` and `net11.0` (`.github/workflows/ci.yml:104`, matrix at `:114`), and
each leg is additionally floored at `--minimum-expected-tests 11250` (`:193`), so a discovery or filter
regression that silently drops the suite fails the leg instead of passing green on a handful of
tests). Centralizing the rules in a package, rather than copying them per repo, means a new
invariant is written once and inherited by every consumer.

## Rationale
- **Invariant over discipline.** Turning "do not do X" into a red build is the only enforcement that
  scales. It is the same lever used by the layer rules, the resilience gate (ADR-009), the
  event-version gate (ADR-010), and the MassTransit ban ([ADR-118](118-message-transport-library-policy.md)).
- **Write once, run everywhere.** The `IArchitectureMap` extension point keeps the four repos' rules in lockstep
  with zero duplication; a rule change lands for all consumers at once.
- **Layers at different speeds.** The MSBuild guards fail at compile time on the common case, in the
  framework and in every consumer; the runtime suite on `ArchitectureTypes` catches the subtler
  assembly-level violations a project-reference check cannot see; the public API gate turns a surface
  change into a reviewable baseline diff at compile time.

## Trade-offs
- The tests assert **structure / registration**, not runtime behavior. ADR-009's test proves a client
  *wires* resilience, not that its policy values are correct; parameter tuning stays a review concern.
- Some rules are necessarily reflection / convention based (naming, namespace shape) and can be
  brittle; keeping them in the shared library means a fix propagates everywhere in one change.
- A consumer must implement `IArchitectureMap` and subclass the bases to get the gating (opt-in wiring),
  even though the framework ships the rules. Common-only checks that cannot generalize live in
  `FrameworkSanityTests`.

## Revision (2026-08-18)
Two new rule families joined the shared library, and a **third enforcement layer** joined the two the
Decision above describes. The counts in `MMCA.Common/FACTS.md` move with them: **102 test methods
across 34 abstract `*TestsBase` classes**, of which MMCA.Common's own build executes **87**
(`FACTS.md:44-48`). Those are method counts derived lexically by `FactsGenerator`
(`MMCA.Common/build/facts/FactsGenerator.cs:138-151`, `:155-170`, `:178`), so a `[Theory]` counts once
regardless of how many data rows it runs: they are not test-case counts.

**Both new families are required merge gates, not advisory.** They live in
`Tests/Architecture/MMCA.Common.Architecture.Tests`, which is inside `MMCA.Common.slnx` (`:56`) and
therefore runs in the `build-and-test` job (`.github/workflows/ci.yml:87`, whole-solution test step at
`:175-183`), and the public API gate fails that same job's build step (`ci.yml:131-133`);
`build-and-test` is one of the eight required
gates on `main` (`CONTRIBUTING.md:60-61`). One caveat: a docs-only PR skips restore, build and test by
path filter (`ci.yml:121,132,175`) while still reporting green, so none of this fires on a
documentation change.

### `ArchitectureRules.Cycles`: namespace dependency cycles
`NamespacesHaveNoDependencyCycles(map, allowedCycleNamespaces)`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Layering/ArchitectureRules.Cycles.cs:45-47`)
builds a namespace graph for **every** layer in the map (`:54`, so all seven for MMCA.Common) and
reports each strongly connected component in it. Nodes are the layer's root namespace plus one segment
beneath it (`:137`) and edges never cross assemblies (`:104`). Components are found by mutual
reachability over a boolean transitive closure rather than by Tarjan or Kosaraju (`:292`, `:310`), with
a breadth-first search picking the shortest path to display (`:330`). Edges are the type **signature
surface**: base types, implemented interfaces, field and property types, method return and parameter
types (declared members, public and non-public), and attribute types, with generic arguments and
array/by-ref/pointer element types recursively expanded (`:25-27`, implemented at `:174-212`). Types
outside the layer's root namespace are ignored.

The exemption hook is checked against the **whole strongly connected component, not a single namespace
and not merely the displayed path**: `component.TrueForAll(allowed.Contains)` (`:61`, rationale at
`:58-60`), so an allowance can never hide a new cycle that merely touches an accepted namespace, and a
fourth namespace joining an accepted tangle still fails. Consumers subclass `NamespaceCycleTestsBase`
(`Bases/Layering/NamespaceCycleTestsBase.cs:15`, test at `:29`) and override `AllowedCycleNamespaces`. Note that
the XML doc on both the rule (`:41-43`) and the base (`NamespaceCycleTestsBase.cs:22-23`) describes the
check in terms of the cycle's *path*; the code is the stricter whole-component test above, and the code
is what runs.

MMCA.Common has exactly one accepted tangle, inside `MMCA.Common.Infrastructure`:
`root -> Messaging -> Persistence -> root`
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Layering/NamespaceCycleTests.cs:42-47`),
and the subclass justifies it **per edge** rather than as a blanket allowance (`:13-41`): the
composition root binds the buses and their settings, the buses **are** the outbox transport
(`InProcessEventBus` and `BrokerEventBus` enqueue `OutboxMessage` rows and wake the `OutboxProcessor`
through `IOutboxSignal`, so splitting the two would put half of one delivery guarantee on each side of
a package boundary), and the `EntityTypeConfiguration*` shims carry the `[UseDataSource]` /
`[UseDatabase]` marker attributes that live in the root namespace precisely because consumers annotate
their own configurations with them. All three namespaces ship in one assembly and one package, so none
is independently extractable and the tangle costs nothing the layer rules were protecting. The middle
node changed with the 2026-09 feature-by-folder reorganization and the subclass records the change
itself (`:38-40`): the `Settings` folder dissolved into the features it configured, and the tenancy
validator that carried the old `Settings -> Persistence` edge now lives in `Persistence/Tenancy`.

**The rule is a signature-level statement and says so.** The testing package carries no IL or Roslyn
dependency, so this is pure reflection: a reference that exists only inside a method body (a local, a
constructor call, a static call) is invisible to it, and compiler-generated closure and iterator types
are skipped deliberately so the result stays signature-level rather than half-body (`:30-36`). A clean
report therefore means no structural cycle, never zero coupling. That is the same honest limitation
the Trade-offs above already record for the reflection-based rules, stated at the rule this time.

### `ArchitectureRules.CancellationTokens`: trailing cancellation tokens
`AsyncMethodsDeclareTrailingCancellationToken(map, exemptMethods)`
(`.../Rules/Cqrs/ArchitectureRules.CancellationTokens.cs:35-37`) requires every method returning `Task`,
`Task<T>`, `ValueTask` or `ValueTask<T>`, **declared** (not inherited) as a public member of a
publicly-visible type in an `Application` or `Infrastructure` assembly, to take a `CancellationToken`
as its last parameter named exactly `cancellationToken` (`:15-18`, layer scope at `:45-47`, awaitable
check at `:105-112`, trailing check at `:120-122`, with distinct diagnostics for a misnamed versus a
mispositioned parameter at `:129-131`). Members are bound `Public | Instance | Static | DeclaredOnly`
(`:73-74`), so public **static** methods are in scope and inherited members are not. A method with no
parameters is not excused: the token would simply be its only parameter (`:17-18`).

The stated reason is mechanical pass-through rather than tidiness: a uniform trailing position and
name is what lets the ADR-014 decorator pipeline, the ADR-055 repositories and the generated clients
forward a linked token without special-casing each call, and an async method that cannot be cancelled
leaves work running against the database after its caller is gone (`:9-13`), which is exactly what the
new Timeout decorator's budget and a stopping host both produce.

Exemptions come in two kinds. **Automatic** ones cover signatures the repository does not own
(`:20-27`, implemented at `:95`, `:99-102`, `:148-149`): `Dispose` / `DisposeAsync`,
compiler-generated and special-name members (property accessors, operators, event accessors), members
of delegate types, an override of a base method declared outside the map's assemblies, and an implicit
implementation of an interface method declared outside them (`IHostedService.StartAsync`,
`IHealthCheck`, framework middleware). **Declared** ones go through
`CancellationTokenConventionTestsBase.CancellationTokenExemptMethods` in `"TypeName.MethodName"` form,
which the rule documents as being for cases where adding the parameter would break a shipped public
API, with the reason recorded beside the entry (`:30-34`, and the base's own wording at
`Bases/Cqrs/CancellationTokenConventionTestsBase.cs:21-26`).

The suite found exactly two real violations, both on `NotificationHub`, and the base exempts them
itself: its `FrameworkExemptMethods` (`Bases/Cqrs/CancellationTokenConventionTestsBase.cs:31-35`) is
merged with each subclass's `CancellationTokenExemptMethods` (`:46`, `:50`), so every consumer
inherits both entries. They are the interesting case because the
exemption is not a waiver. A SignalR hub method signature **is** the client-visible RPC contract, bound
by name and argument list by the dispatcher, and every shipped consumer's client already invokes
`JoinChannelAsync` / `LeaveChannelAsync` (the two exemption entries, `:33-34`) with one argument, so
adding a parameter would break the wire contract (`:24`). The work was made cancellable anyway: both methods pass `Context.ConnectionAborted` straight
into their group calls, so the token is there, just not through a parameter reflection can see. The
exemption records a genuine blind spot in the rule rather than an accepted defect.

### A third enforcement layer: the public API surface gate
This is the structural change to the Decision above, which framed enforcement as two layers (an MSBuild
project-reference guard and a NetArchTest suite). The gate is neither: it is a **compile-time analyzer
with a committed baseline**, `Microsoft.CodeAnalysis.PublicApiAnalyzers` 5.6.0
(`MMCA.Common/Directory.Packages.props:226`), applied to every `Source` project through one
`Directory.Build.props` ItemGroup rather than per csproj (`:86-93`), with `PublicAPI.Shipped.txt` and
`PublicAPI.Unshipped.txt` added as `AdditionalFiles` (`:91-92`). Eighteen projects carry the pair, one
for every published package except the single exclusion below.
**`MMCA.Common.UI.Maui` is deliberately excluded** and the condition says why (`:82-84`): it lives
outside `MMCA.Common.slnx` and builds only on the windows `build-maui` job across four MAUI TFMs
(ADR-042), "so its baseline could neither be bootstrapped nor kept honest from the normal build".

The gate is exactly two rules: **RS0016** fails the build on a public member absent from
`PublicAPI.Shipped.txt` and **RS0017** on a declared member that disappeared
(`Directory.Build.props:77-80`, intent stated at `:26` and `.editorconfig:888-890`). Neither is
explicitly set to `error`: both are left at the repository's global analyzer-error default
(`dotnet_analyzer_diagnostic.severity = error`, `.editorconfig:312`, plus `TreatWarningsAsErrors`,
`Directory.Build.props:7`), so they are errors by inheritance rather than by their own entry.
Widening or breaking a package's shipped surface therefore becomes a reviewable diff in a text file
instead of something a consumer discovers after the release.

The shipped baselines hold **5,034 declarations** across the eighteen files (5,052 non-empty lines, each
file opening with a `#nullable enable` header; four of them, `MMCA.Common.AI`, `MMCA.Common.Gateway`,
`MMCA.Common.Testing.Aspire` and the `MMCA.Common` metapackage, hold the header alone). The
`PublicAPI.Unshipped.txt` files are no longer header-only
stubs: seventeen of the eighteen now carry **2,710 declarations** of surface added since their shipped
baseline was last written (2,728 non-empty lines), the one exception being the `MMCA.Common`
metapackage. **What is baselined is the surface as of this branch**, which is whichever release
`MMCA.Common/FACTS.md:14` currently names (v1.154.0 when this revision was first written; the figures
above were re-counted on 2026-09-19), so they cover the Section A additions this
revision described plus every wave that followed, not a frozen picture of one release. The
start version is no longer uncited: the gate shipped in v1.153.0, whose changelog entry names
`Microsoft.CodeAnalysis.PublicApiAnalyzers` on every in-slnx Source project with committed baselines as
one of three new build gates (`MMCA.Common/CHANGELOG.md:2004-2010`, the analyzer named on `:2008`,
under the v1.153.0 heading at `:1949`). The discipline therefore begins with
v1.153.0 rather than applying retroactively.

Three rules from the same analyzer are off, each with the reason recorded rather than silently
suppressed (`.editorconfig:893-902`): **RS0026 / RS0027** (no multiple public overloads with optional
parameters) because the surface being baselined already ships those pairs, mostly the repository read
and query methods, so obeying the rule now would mean a breaking signature change on every consumer
("off rather than silently baselined as a lie"); and **RS0041** (no oblivious reference types in public
members) because every hit is inside Razor generated code that is not nullable-annotated and is not
ours to annotate. RS0041 additionally sits in the global `NoWarn` (`Directory.Build.props:22-27`), and
the duplication is load-bearing rather than sloppy: a `dotnet_diagnostic` severity does not reach
generated code, so the `.editorconfig` entry alone would not suppress it. RS0051-RS0056, the
internal-API analog over `InternalAPI.Shipped.txt`, are off too (`.editorconfig:903-910`): only the
public, packaged surface is under contract.

**This formalizes what the `consumer-source-build` canary only sampled.** That CI job builds
MMCA.Helpdesk against the PR's framework source, so it catches a breaking public-API change only where
Helpdesk happens to use the member; the baselines catch it at the declaration, for the whole surface,
in the repository that owns it.

### What this revision costs
- **The Decision's "two layers" framing is now wrong as written**, and the three layers fail at three
  different moments with three different diagnostics: a `ProjectReference` violation at pre-build, a
  public-surface change at compile, a structural rule at test time.
- **A baseline is a file that must be maintained, and its failure mode is friction.** Every deliberate
  public API addition now needs a `PublicAPI.Unshipped.txt` edit in the same PR, and an author who does
  not know the gate exists meets it as an `error` on a build that was previously green.
- **Both new rules ship with a live exemption**, so neither is a clean sweep: one accepted namespace
  cycle and two exempted hub methods. Recorded that way on purpose, since a rule with no exemption hook
  either gets deleted or gets satisfied by a worse design.
- **The cycle rule cannot see method bodies and the token rule cannot see `Context.ConnectionAborted`.**
  Both are structural checks over signatures, which is the same limitation the Trade-offs above already
  accept for this whole suite, now with two more instances of it.
- **The token rule's return-type test is a closed list.** Only `Task`, `Task<T>`, `ValueTask` and
  `ValueTask<T>` qualify (`ArchitectureRules.CancellationTokens.cs:105-112`), so an
  `IAsyncEnumerable<T>` method or any custom awaitable is silently out of scope despite being exactly
  the kind of long-running work a token exists for.
- **The public API gate covers every published package except one, and only in MMCA.Common.** The
  package list and count live in `MMCA.Common/FACTS.md` and are deliberately not restated here.
  `MMCA.Common.UI.Maui`
  is excluded for build-topology reasons even though it has its own required windows build gate, so
  "every shipped package's surface is gated" would be an overstatement. ADC, Store and Helpdesk publish
  nothing and get no baselines, which leaves the three enforcement layers unevenly distributed across
  the four repos.

## Revision (2026-08-18): Section B rule families
A second entry on the same date, kept separate rather than folded into the one above because it lands
with a different wave and changes a number that revision states. Two rule families join the shared
library, and both are **consumer-facing**: the framework ships the rule and exercises it, but the thing
being pinned lives in a consumer repository.

**The counts in the preceding revision are superseded.** `MMCA.Common/FACTS.md:44` read, on the date of
this entry, 104 test methods across 36 abstract `*TestsBase` classes, of which MMCA.Common's own build
executed 99 (`FACTS.md:47`), where the entry above recorded 102 across 34 with 87 executed (both are
themselves superseded: see Revision (2026-08-23)). Those figures were
correct when written and are left in place, consistent with how this library treats a superseded count.
Cite `FACTS.md` rather than either number: it is generated by `FactsGenerator` and gated against drift
in CI, so it cannot quietly disagree with the code the way a transcribed figure can.

### `ArchitectureRules.Protos`: the gRPC wire contract gets the freeze integration events already had
[ADR-010](010-integration-event-schema-versioning.md) made every integration-event payload a versioned,
contract-tested shape. The other cross-service wire format, [ADR-007](007-grpc-extraction.md)'s
protobuf contracts, had nothing equivalent: renumbering a field or flipping a streaming flag is a
silent, binary-compatible-looking change that breaks every deployed peer, and only a code review stood
between it and a release.

`ArchitectureRules.Protos`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.Protos.cs:37`)
parses a
repository's `.proto` files and compares them against a frozen list. What is pinned is exactly the
wire: the `package`; every service rpc with its name, request and response types and **both** streaming
flags (`:198-208`, `:299-312`); every message field with its name, declared type, label and **number**
(`:219-227`); every enum value with its number (`:211-217`); and nested types under their qualified
name (`:234-241`). A `oneof` is transparent, its members pinned as ordinary fields (`:182-185`).

What is **deliberately not pinned** is `syntax`, `import` and every `option`, `csharp_namespace`
included (`:27-31`). The line is drawn at "would a deployed peer notice": a reordered import or a
changed file-level option produces the same bytes on the wire, and pinning them would turn a formatting
change into a red build. Consumers subclass `ProtoContractTestsBase`
(`.../Bases/Contracts/ProtoContractTestsBase.cs:19`), supplying `SolutionFileName`, `ProtoFiles` and
`FrozenProtoContracts`, with one `[Fact]` as the whole body (`:32-34`).

**MMCA.Common ships no `.proto` of its own and does not subclass the base.** The only proto files in
the repository are a matched fixture pair,
`Tests/Architecture/MMCA.Common.Architecture.Tests/TestData/fitness-catalog.proto` and its deliberately
drifted twin, driven through the rule by five `[Fact]`s in `ProtoContractFitnessTests`
(`.../Contracts/ProtoContractFitnessTests.cs:14`, the fixture pair at `:20-22`, the cases at `:44`, `:52`, `:66`,
`:76` and `:89`). A clean fixture proves the
parser accepts a real contract and a drifted one proves the rule actually fails, a missing path fails
loudly rather than pinning an empty contract (`:76-87`), and one case asserts the unpinned `syntax`,
`import` and `option` lines really are ignored (`:89-98`), which is the only way
a rule whose subject lives in another repository can be tested by the repository that owns it.

### The idempotency-intent gate
`IdempotencyConventionTestsBase` requires every `[HttpPost]` action to declare `[Idempotent]` or
`[NonIdempotent(justification)]`, inherit-aware, over concrete controllers. It is the same
invariant-over-discipline move this record has made for resilience, event versioning and concurrency,
applied to a decision that was previously expressed by an attribute's absence. The rule, its scope
limits (POST only, simple-name matching) and the auth controllers' declarations are recorded where they
belong, in [ADR-017](017-request-idempotency.md)'s Revision (2026-08-18).

### What this revision costs
- **A frozen list is another baseline to maintain.** `FrozenProtoContracts` is the same shape of
  obligation as `PublicAPI.Shipped.txt` above: a deliberate contract change means editing the list in
  the same PR, and an author who does not know the gate exists meets it as a failing test.
- **The unpinned options are not entirely harmless.** Changing `csharp_namespace` breaks the generated
  client code in every consumer even though the wire is untouched, and this gate passes it. The rule
  protects the protocol, not the compile, and that distinction is easy to misread as "protos are
  gated".
- **Both new families are consumer-facing, so Common's own green build proves less than usual.** The
  proto rule is exercised against fixtures rather than a real contract, and the idempotency rule needs
  a consumer's controllers to have anything to say. The count of methods the framework executes (99 of
  104) is the honest version of that gap.
- **Six rule families now carry an exemption, allowance or scope limit each.** Accepted cycles,
  exempted hub methods, unpinned proto options, POST-only intent: every family ships with a documented
  hole, which is what keeps them adoptable and also what makes "the suite is green" a weaker statement
  than it sounds.

## Revision (2026-08-23): superseded counts, a re-anchored citation, and the real test floor
No rule family joined or left the library in this entry. It corrects three things the two 2026-08-18
revisions above state, and it is kept as its own entry rather than edited into them because those
entries were correct when written.

**The counts are superseded a second time, and this record stops restating them.**
`MMCA.Common/FACTS.md` is generated by `FactsGenerator` and gated against drift in CI, so it is the
only place either figure can be read without a transcription risk. As of 2026-08-23 (framework
v1.160.0, `FACTS.md:4`, `:14`) it reads **110 test methods across 38 abstract `*TestsBase` classes**
(`FACTS.md:44`), of which MMCA.Common's own build executes **129** (`FACTS.md:47`), where the first
revision recorded 102 across 34 with 87 executed and the Section B entry recorded 104 across 36 with 99
executed. Read `FACTS.md`, not this paragraph, for the current values.

**The "N of M executed" framing in the Section B cost list no longer parses, and that is the honest
correction, not a rounding.** The executed figure now exceeds the shipped method count because it
counts the methods of the bases MMCA.Common subclasses **plus** its Common-only direct tests
(`FrameworkSanityTests`, `SpecificationFitnessTests`), which `FACTS.md:47` says in its own parenthetical.
So "the framework executes 99 of 104" cannot be restated as "129 of 110": the two numbers are no longer
a subset and its container. The gap that bullet was pointing at, consumer-facing families whose subject
lives in another repository, is unchanged and still real (the proto rule runs against fixtures, the
idempotency rule needs a consumer's controllers); it simply cannot be measured by subtracting one
`FACTS.md` line from the other any more.

**The Decision's test-count floor was wrong and is corrected in place.** The architecture tests have no
floor of their own: they run inside the whole-solution step of `build-and-test`, which is floored at
`--minimum-expected-tests 2000` against a suite of roughly 2,254 (`.github/workflows/ci.yml:175-183`;
the floor value is live at `:183`, while the suite size is the step comment's own estimate and is not
verifiable from a static read).
The value 1 belongs to a different job entirely, the `ui-e2e` matrix, which runs the out-of-slnx
`MMCA.Common.UI.E2E.Tests` project by path (`ci.yml:346`). The correction makes the guard weaker than
the Decision claimed in one specific way worth naming: a floor of 2,000 over a 2,254-test suite would
not notice the architecture suite disappearing on its own, only a collapse of the whole run. A
per-project floor is only available to a job that runs one project by path, which is what the `ui-e2e`
job does and the solution-wide run cannot.

**One citation was re-anchored, not rewritten.** The v1.153.0 changelog bullet naming
`Microsoft.CodeAnalysis.PublicApiAnalyzers` is verbatim unchanged but has moved to
`MMCA.Common/CHANGELOG.md:2004-2010` (its release heading at `:1949`) as newer releases were prepended
above it. Line-anchored citations into an append-at-top file are a known cost of citing this precisely;
the alternative, citing nothing, is worse. The anchors above are the current ones and are re-anchored
in place on each audit, since a pointer that has drifted is broken rather than merely superseded.

## Revision (2026-09-01): the public API gate's real coverage, and re-anchored citations
No rule family joined or left the library in this entry and no decision changed. It corrects the
public-API figures the first 2026-08-18 revision recorded, which had gone stale as the framework grew,
and it re-anchors three citations that moved.

**The gate is wider than this record said, and the coverage ratio is retired rather than updated.**
Sixteen `Source` projects carry the `PublicAPI.Shipped.txt` / `PublicAPI.Unshipped.txt` pair, one for
every published package except `MMCA.Common.UI.Maui`, where the first revision counted fourteen
projects and described the gate as covering "14 of the 15 packages". The package count is no longer
restated in this record at all: `MMCA.Common/FACTS.md` owns the package list and is generated and
drift-gated in CI, and a transcribed "N of M" here is precisely the figure that went stale. What this
record states instead is the shape of the coverage, which the MSBuild condition itself guarantees:
every `Source` project except the one the condition names by hand
(`MMCA.Common/Directory.Build.props:86`).

**The declaration figures were re-counted and the unshipped files are no longer empty.** The shipped
baselines hold 5,034 declarations across 5,050 non-empty lines, where the first revision recorded 5,150
across 5,164 for fourteen files, and the `PublicAPI.Unshipped.txt` files, described in that revision as
holding the `#nullable enable` header and nothing else, now carry 1,457 declarations between fourteen
of the sixteen. That is the gate working, not a backlog: surface added since a baseline was last
written has to be declared somewhere for the build to stay green, and the unshipped file is where it
lands. Both figures are a reading of one branch on one date and will move with the next wave, which is
why the sentence around them points at `FACTS.md:14` for the release they describe.

**Three citations were re-anchored, not rewritten.** The `Microsoft.CodeAnalysis.PublicApiAnalyzers`
`PackageVersion` moved to `MMCA.Common/Directory.Packages.props:199` (a `Meziantou.Analyzer` entry was
inserted above it in the Analyzers block, and it has since moved on to `:226`); the v1.153.0 changelog
bullet moved to
`MMCA.Common/CHANGELOG.md:2004-2010` under its heading at `:1949`, the append-at-top cost the
2026-08-23 entry above predicted; and the proto fixture pair's citation now names the test class and
its five cases (`ProtoContractFitnessTests.cs:14`, `:20-22`, `:44`, `:52`, `:66`, `:76`, `:89`) rather
than a line inside that file's XML doc comment. The two `FACTS.md` pointers in the Status block moved
from `:44` / `:47` to `:46` / `:49` as that generated file grew (they are `:48` / `:51` today); the dated readings inside the
revisions above keep their own anchors, since re-pointing a historical number at a line that now says
something else would be worse than leaving it dated.

## Revision (2026-09-03): the accepted cycle's middle node, the feature-folder move, re-anchored citations
No rule family joined or left the library in this entry and no decision changed. One accepted allowance
changed shape, the files that hold the rules and the tests moved, and the citations that moved with them
are re-anchored.

**The one accepted namespace cycle now runs through `Messaging`, not `Settings`.** The tangle inside
`MMCA.Common.Infrastructure` is `root -> Messaging -> Persistence -> root`
(`.../Layering/NamespaceCycleTests.cs:42-47`), and the middle edge's justification changed with it: the
buses **are** the outbox transport (`InProcessEventBus` and `BrokerEventBus` enqueue `OutboxMessage`
rows and wake the `OutboxProcessor` through `IOutboxSignal`), where the old `Settings -> Persistence`
edge rested on `TenancySettingsValidator` taking an optional `IDataSourceResolver`. The `Settings`
folder dissolved into the features it configured and the tenancy validator now lives in
`Persistence/Tenancy`, which the subclass records in its own XML doc (`:38-40`). The shape of the
allowance is unchanged: still exactly one accepted component, still checked against the whole strongly
connected component rather than a path, so a fourth namespace joining it still fails. The Section A
passage is rewritten in place rather than kept dated, because it describes a live allowance rather than
a reading taken on a date.

**The rules and the tests moved into feature folders, and no rule body moved with them.** The shared
library now groups its rules and bases by concern: `Rules/Layering/ArchitectureRules.Cycles.cs`,
`Rules/Cqrs/ArchitectureRules.CancellationTokens.cs`, `Rules/Contracts/ArchitectureRules.Protos.cs`,
`Bases/Layering/NamespaceCycleTestsBase.cs`, `Bases/Cqrs/CancellationTokenConventionTestsBase.cs` and
`Bases/Contracts/ProtoContractTestsBase.cs`. MMCA.Common's own subclasses follow the same split
(`Layering/NamespaceCycleTests.cs`, `Cqrs/CancellationTokenConventionTests.cs`,
`Contracts/ProtoContractFitnessTests.cs`, with `FrameworkSanityTests` under `Governance/` and
`SpecificationFitnessTests` under `Domain/`). Every line anchor inside those files still resolves, so
only the directory segment of each citation changed: this is a re-anchor, not a rewrite.

**The unshipped declaration figure was re-counted; the shipped one had not moved.** The
`PublicAPI.Unshipped.txt` files hold **1,486 declarations** across 1,502 non-empty lines, where the
2026-09-01 entry read 1,457, and still exactly fourteen of the sixteen carry content (the two
header-only exceptions are still `MMCA.Common.UI.Web` and the `MMCA.Common` metapackage). The shipped
baselines are unchanged at 5,034 across 5,050 non-empty lines. That the unshipped side grows between
audits while the shipped side holds is the gate behaving as designed: surface added since a baseline
was last written lands in the unshipped file and stays there until a release rolls it over.

**The other re-anchored citations.** The architecture test project's entry in `MMCA.Common.slnx` moved
from `:46` to `:52`, and is at `:56` today. The v1.153.0 changelog bullet moved a second time, to
`MMCA.Common/CHANGELOG.md:2004-2010` (the analyzer named on `:2008`) under its heading at `:1949`; that
is the append-at-top cost the 2026-08-23 entry predicted, now on its second occurrence, and it is
re-anchored in the two revision entries that cite it as well as in the live text. The three
`.editorconfig` blocks for the public API gate are `:888-890` (the intent), `:893-902` (the three rules
turned off with their reasons) and `:903-910` (RS0051-RS0056). The token rule's "a method with no
parameters is not excused" sentence spans `:17-18`, not `:18-19`. The declared-exemption doc is the
rule's `exemptMethods` `<param>` at `:30-34`, where `:44-48` had pointed into the method body. And the
two exempted hub methods are entered as `JoinChannelAsync` and `LeaveChannelAsync`, which is the form
the rule matches, so the Section A passage now uses those names rather than the shorter ones the
surrounding XML doc prose uses.

**One known-broken pointer is left broken on purpose.** The dated `FACTS.md` readings inside the
revisions above keep their original anchors under the convention the 2026-09-01 entry set, so
`FACTS.md:44` and `:47` as cited there no longer point at the lines those numbers were read from.
Re-pointing a historical reading at a line that now says something else would be worse than
leaving it dated, but a reader following one of those anchors should expect to land on unrelated text.
The live pointers in the Status block are re-anchored on each audit and read `FACTS.md:48` and `:51`
today (see Revision (2026-09-11)).

## Revision (2026-09-11): the restated counts come out, six citations move
No rule family joined or left the library in this entry and no decision changed. It removes the one
kind of number this record keeps failing to keep current and re-anchors the pointers that drifted since
2026-09-03.

**The 2026-09-09 entry restated three `FACTS.md` figures, and restating them was the mistake.** That
entry recorded the method, base and executed counts inline while `MMCA.Common/FACTS.md` was already the
generated, CI-gated owner of all three, and they went stale with the next release exactly as the
2026-08-23 entry warned. The Status block now carries a link to
[FACTS.md](https://github.com/ivanball/MMCA.Common/blob/main/FACTS.md) and the structural statement the
figures were standing in for: the shared library ships abstract `*TestsBase` classes, each repo
subclasses them, and MMCA.Common's own build additionally runs its Common-only direct tests, which is
why the executed figure is not a subset of the shipped method count (`FACTS.md:48`, `:51`). The
ADR-115 rule family the 2026-09-09 entry added is unchanged and still vacuously satisfied everywhere.
The dated figures inside the earlier revisions stay as they are, under the convention this record has
used since 2026-09-01.

**Six anchors moved and are re-anchored in place.** The whole-solution test step that carries the
architecture suite is `.github/workflows/ci.yml:175-183` (the `--minimum-expected-tests 2000` floor on
`:183`), where the Decision cited `:144` and the 2026-08-23 entry cited `:141-144`; the build step the
public API gate fails is `ci.yml:131-133`, where `:106-108` now falls inside the `setup-dotnet` cache
configuration; the docs-only path-filter conditions on restore, build and test are `ci.yml:121`, `:132`
and `:175`; the `ui-e2e` project-by-path run is `ci.yml:346`; the `PublicApiAnalyzers` `PackageVersion`
is `Directory.Packages.props:226`; the architecture test project's `MMCA.Common.slnx` entry is `:56`;
and the v1.153.0 changelog bullet is `CHANGELOG.md:2004-2010` (analyzer on `:2008`) under its heading at
`:1949`, its third move, which is the append-at-top cost the 2026-08-23 entry named and now measures
about 520 lines per audit cycle.

**One figure stays unverified rather than corrected.** The "roughly 2,254" suite size beside the 2,000
floor is the CI step's own comment, not something a static read can confirm, and it is left as the
estimate it always was. The floor itself is live.

## Revision (2026-09-19): the gate covers eighteen projects, and the unshipped side nearly doubled
No rule family joined or left the library in this entry and no decision changed. It corrects the
public-API gate's file and declaration figures, which had gone stale in the direction the gate's own
design predicts.

**The pair count is eighteen, not sixteen.** `PublicAPI.Shipped.txt` / `PublicAPI.Unshipped.txt` pairs
now exist under seventeen `Source/<tier>/<package>/` directories plus `Source/MMCA.Common/` for the
metapackage. That is still every project under `Source/` except `MMCA.Common.UI.Maui`, which the
`Directory.Build.props` ItemGroup condition continues to exclude by name for the reason quoted in the
live text, so the rule the record states did not change: the two additions are new packages picking up
the gate automatically, not a widening of its scope. The published-package total stays with
[FACTS.md](https://github.com/ivanball/MMCA.Common/blob/main/FACTS.md) (`FACTS.md:19`) rather than being
transcribed here.

**Four shipped baselines are header-only now, not two.** `MMCA.Common.AI` and
`MMCA.Common.Testing.Aspire` join `MMCA.Common.Gateway` and the `MMCA.Common` metapackage in holding
the `#nullable enable` header and nothing else. For the two new ones that is the expected state of a
package whose whole surface postdates the last baseline roll: everything they expose sits in their
unshipped file (104 and 94 declarations) waiting for a release to move it across.

**The unshipped side carries 2,710 declarations across seventeen of the eighteen files**, where the
2026-09-03 entry read 1,486 across fourteen of sixteen, and the shipped side is unchanged at 5,034
declarations (the non-empty line total moves from 5,050 to 5,052 only because two more header lines
exist). `MMCA.Common.UI.Web` is no longer an exception: its unshipped file holds eight declarations, so
the only header-only unshipped file left is the metapackage's. The pattern the 2026-09-03 entry
described is now visible at scale: the shipped figure holds flat between releases while the unshipped
figure absorbs every wave, which is what a baseline that rolls over at release time is supposed to look
like.

**No citation was re-anchored in this entry**, and the dated figures inside the earlier revisions stay
as they are, under the convention this record has used since 2026-09-01.

## Revision (2026-10-01): RS0026 / RS0027 become errors, the baselines roll over, citations move
No rule family joined or left the library in this entry. One public API gate setting changed, the
baseline figures moved with the v1.216.0 release (`MMCA.Common/FACTS.md:14`), and the citations that
drifted are listed here rather than rewritten inside the earlier entries.

**RS0026 and RS0027 are now errors, not off.** The first 2026-08-18 entry records them as turned off
because the already-shipped overload pairs could not change ("off rather than silently baselined as a
lie"). The reasoning about the shipped pairs still holds, but the mechanism changed: both rules are set
to `error` (`MMCA.Common/.editorconfig:899-900`, rationale at `:894-898`, intent restated at
`:888-891`), so a NEW public overload pair with optional parameters fails the build, and each of the
19 shipped members that form those pairs carries a targeted `[SuppressMessage]` with its justification on the
member itself (19 occurrences across 10 `Source` files). The exception is now visible at each
declaration instead of being a repository-wide off switch. RS0041 is the only rule from that block
still off (`.editorconfig:901-904`, plus the global `NoWarn` at `Directory.Build.props:22-27`), and
RS0051-RS0056 stay off at `.editorconfig:905-912`. The "three rules from the same analyzer are off"
sentence in the first 2026-08-18 entry is therefore superseded: one of the three is off today.

**The pair count is twenty-one, and the release rolled every unshipped declaration across.**
`PublicAPI.Shipped.txt` / `PublicAPI.Unshipped.txt` pairs now exist in 21 `Source` projects, the three
new ones being `MMCA.Common.AI.Anthropic`, `MMCA.Common.AI.OpenAI` and `MMCA.Common.AI.Testing`; the
exclusion rule is unchanged (`Directory.Build.props:86`), so the gate still covers every published
package except `MMCA.Common.UI.Maui`, with the package count left to `FACTS.md:19`. The shipped
baselines hold **7,881 declarations** across 7,902 non-empty lines, and only the `MMCA.Common`
metapackage's shipped file is header-only (`MMCA.Common.AI`, `MMCA.Common.Gateway` and
`MMCA.Common.Testing.Aspire` now carry content). All 21 `PublicAPI.Unshipped.txt` files hold the
`#nullable enable` header and nothing else. This is the roll-over the 2026-09-03 and 2026-09-19 entries
described, and it supersedes the 5,034 shipped / 2,710 unshipped figures and the eighteen-pair count in
the first 2026-08-18 entry.

**The hub exemptions are keyed by C# name; the wire names are shorter.** The exemption entries are
`NotificationHub.JoinChannelAsync` and `NotificationHub.LeaveChannelAsync`
(`Bases/Cqrs/CancellationTokenConventionTestsBase.cs:33-34`), which is the form the rule matches. The names a
client invokes are `JoinChannel` and `LeaveChannel`, set through `[HubMethodName]`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs:36`, `:39`,
`:118`, `:135`) and used by the framework's own client
(`Source/Presentation/MMCA.Common.UI/Services/Notifications/NotificationHubService.cs:37-38`), which is
what the subclass's XML doc says (`.../Cqrs/CancellationTokenConventionTests.cs:14-22`).

**The proto fixtures are three, driven by six cases.** A third fixture,
`TestData/fitness-catalog-commented.proto`, joins the matched pair, and a sixth `[Fact]`,
`BuildProtoContract_SurvivesBlockCommentsInEveryPosition`, drives it
(`.../Contracts/ProtoContractFitnessTests.cs:100-110`). The existing anchors (`:14`, `:20-22`, `:44`,
`:52`, `:66`, `:76-87`, `:89-98`) still resolve.

**Current anchors for citations that moved.** The whole-solution test step is
`.github/workflows/ci.yml:152-161` (the `--minimum-expected-tests 2000` floor on `:161`, the "~2,254"
comment on `:158`); the build step the public API gate fails is `ci.yml:134-136`; the docs-only guards
on restore, build and test are `ci.yml:124`, `:135` and `:153` (the FACTS gate just above them is
deliberately not guarded, `:119-121`); the `ui-e2e` project-by-path run is `ci.yml:324`. The
architecture test project's `MMCA.Common.slnx` entry is `:59`. The `PublicApiAnalyzers` 5.6.0
`PackageVersion` is `Directory.Packages.props:232`. The v1.153.0 changelog bullet is
`CHANGELOG.md:3033-3039` (analyzer on `:3037`) under its heading at `:2978`. In
`ArchitectureRules.Protos.cs` the entry point is `:38-41`, the not-pinned list `:28-31`, rpc rendering
`:199-209` with the streaming captures in the `RpcLine` regex (`:321-325`) and `StreamPrefix`
(`:247-248`), fields `:220-228`, enum values `:212-217`, the qualified nested name `:235-242` and the
transparent `oneof` `:183-185`. The live `FACTS.md` pointers in the Status block are `:51` (methods and
bases) and `:54` (executed); the Decision's floor citation is re-anchored in place. The dated figures
and anchors inside the earlier revisions stay as they are, under the convention this record has used
since 2026-09-01.

## Revision (2026-10-06): the ADR-115 rule's reach, Common's own idempotency gate, re-counted baselines
No rule family joined or left the library in this entry and no decision changed. It corrects four
statements and lists the anchors that moved, leaving the earlier entries as written.

- **The ADR-115 rule does not run in every repo.** `StronglyTypedIdTestsBase` is subclassed in
  MMCA.Common (`Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/StronglyTypedIdConventionTests.cs:12`),
  MMCA.ADC and MMCA.Store (`Tests/Architecture/*/Domain/StronglyTypedIdTests.cs`), and MMCA.Helpdesk
  has no subclass, so the Status clause now says three of the four. Where it runs it still passes
  vacuously (`StronglyTypedIdConventionTests.cs:7`).
- **The idempotency rule is not consumer-only.** MMCA.Common subclasses the base over its own map
  (`Tests/Architecture/MMCA.Common.Architecture.Tests/Cqrs/IdempotencyConventionTests.cs:10-12`) and
  ships concrete controllers with real POST actions, for example
  `Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationsController.cs:43-44`
  (`[HttpPost]` plus `[Idempotent]`). The Section B cost bullet and the 2026-08-23 parenthetical that
  say the rule "needs a consumer's controllers" are superseded: of the two Section B families, only the
  proto rule is exercised against fixtures alone in Common's own build.
- **The baselines were re-counted against v1.232.0 (`MMCA.Common/FACTS.md:14`).** The 21
  `PublicAPI.Shipped.txt` files hold **8,254 declarations** across 8,275 non-empty lines (the
  2026-10-01 entry read 7,881 across 7,902); only the `MMCA.Common` metapackage's shipped file is
  header-only; all 21 `PublicAPI.Unshipped.txt` files still hold the header alone. The first 2026-08-18
  entry's baseline passage (eighteen pairs, 5,034 shipped, 2,710 unshipped, "the surface as of this
  branch") and its "three rules ... are off" paragraph are dated readings, superseded by the 2026-10-01
  entry and this one, even though their wording reads as current.
- **The proto fixtures are four, driven by seven `[Fact]`s.** `TestData/fitness-shapes.proto` joins
  the other three and is driven by `Parser_PinsMembersBehindAnRpcBodyAndInsideOneLineBodies`
  (`.../Contracts/ProtoContractFitnessTests.cs:114-119`); the other six cases sit at `:44`, `:52`,
  `:66`, `:76`, `:89` and `:100`, with the class at `:14` and the pinned and drifted fixtures at `:20`
  and `:22`.
- **Anchors re-verified against current source.** `PublicApiAnalyzers` 5.6.0 `PackageVersion`:
  `Directory.Packages.props:228`. In `Directory.Build.props`: the gate comment `:80-83`, the Maui
  rationale `:85-87`, the ItemGroup `:89-96` (its exclusion condition on `:89`), the `AdditionalFiles`
  `:94-95`, the RS0041 rationale `:22-26` with the `NoWarn` line at `:30`, `TreatWarningsAsErrors` `:7`.
  The v1.153.0 changelog bullet: `CHANGELOG.md:3374-3380` (analyzer on `:3378`) under its heading at
  `:3319`. `[HubMethodName]` sits at `NotificationHub.cs:127` and `:144` (constants `:36`, `:39`;
  `Context.ConnectionAborted` passed at `:136` and `:150`); the client uses its own constants at
  `NotificationHubService.cs:45-46`. In `ArchitectureRules.Protos.cs`: entry point `:38-41`, not-pinned
  list `:28-31`, rpc rendering `:293-304`, `RpcLine` `:418-422`, `StreamPrefix` `:341-342`, field
  rendering `:314-322` (`FieldLine` `:424-428`), enum values `:306-312` (`EnumValueLine` `:430-434`),
  qualified name `:329-336`, transparent `oneof` `:271-273`. The `.editorconfig` anchors in the
  2026-10-01 entry, the `ci.yml:161` floor, and the Status block's `FACTS.md:51` / `:54` pointers still
  resolve.

## Revision (2026-10-07): Common's second architecture map, re-counted baselines, moved anchors
Re-verified against current source. No rule family joined or left the library and no decision changed:
the two enforcement layers plus the public API gate, the `--minimum-expected-tests 2000` floor and the
RS rule severities are as the earlier entries describe. One structural statement in the Decision was
incomplete, the baselines moved with the v1.233.0 release (`MMCA.Common/FACTS.md:14`), and several
anchors drifted, including some the 2026-10-06 entry said still resolve.

1. **MMCA.Common supplies two architecture maps, not one.** Besides `CommonArchitectureMap`
   (`Tests/Architecture/MMCA.Common.Architecture.Tests/CommonArchitectureMap.cs:15`), it ships
   `FrameworkModuleArchitectureMap`
   (`Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/EntityModel/FrameworkModuleArchitectureMap.cs:16`),
   which registers the framework's Shared, Domain and Application assemblies as one module named
   `Framework` (`:19`, `:25-27`) and keeps Infrastructure a framework layer (`:28`). Its purpose, per
   its XML doc (`:5-15`), is that the module-scoped DDD rules (sealed entities, no public setters, no
   public aggregate constructors, immutable DTOs, commands, queries and domain events) are vacuous
   under `CommonArchitectureMap`, where the same assemblies are framework layers, and actually run
   over the aggregates the framework ships under this map. `ImmutabilityTests`
   (`.../Domain/EntityModel/ImmutabilityTests.cs:11-13`) and `EntityConventionTests`
   (`.../Domain/EntityModel/EntityConventionTests.cs:12-14`) subclass their bases over it. The Decision's
   "single `IArchitectureMap` implementation" is corrected in place to a primary map per repo plus this
   second one in MMCA.Common.
2. **The shipped baselines hold 8,260 declarations across 8,281 non-empty lines** in the 21
   `PublicAPI.Shipped.txt` files, each carrying exactly one `#nullable enable` header (the 2026-10-06
   entry read 8,254 across 8,275 against v1.232.0). The 21-pair count stands, the `MMCA.Common`
   metapackage's shipped file (`Source/MMCA.Common/PublicAPI.Shipped.txt:1`) is still the only
   header-only shipped file, and all 21 `PublicAPI.Unshipped.txt` files still hold the header alone.
3. **Anchors re-verified against current source:** the whole-solution test step is
   `.github/workflows/ci.yml:154-163`, its docs-only guard `:155`, the "~2,254" comment `:160` and the
   `--minimum-expected-tests 2000` floor `:163` (the Decision's citation is re-anchored in place); the
   restore guard `:124`, the build step `:134-136` with its guard `:135`, and the unguarded FACTS gate
   `:118-121` still resolve. The `ui-e2e` run is now a direct
   `dotnet test --project Tests/Presentation/MMCA.Common.UI.E2E.Tests/...` with
   `--minimum-expected-tests 1` at `ci.yml:292` (step name `:287`). In `MMCA.Common/.editorconfig`:
   the PublicApiAnalyzers overrides header `:888-894`, the RS0026 / RS0027 rationale (19 shipped
   members) `:896-900` with both set to `error` at `:901-902`, RS0041 `none` at `:906` (its comment
   `:903-905`), and RS0051-RS0056 `none` at `:907-914`. The v1.153.0 changelog heading is
   `CHANGELOG.md:3344` and its "Three new build gates" bullet `:3399-3405` (PublicApiAnalyzers on
   `:3403`). The framework client's hub method constants are
   `Source/Presentation/MMCA.Common.UI/Services/Notifications/NotificationHubService.cs:49-50`;
   `[HubMethodName]` at `NotificationHub.cs:127` and `:144` and `Context.ConnectionAborted` at `:136`
   and `:150` still resolve. The Status block's `FACTS.md:51` / `:54` pointers still resolve.

## Revision (2026-10-21): re-counted baselines, moved anchors
Re-verified against current source. No decision changed: the two enforcement layers plus the public
API gate, the `MMCA.Common.UI.Maui` exclusion, the `--minimum-expected-tests 2000` floor
(`.github/workflows/ci.yml:163`, still as the Decision cites it) and the RS rule severities are as the
earlier entries describe. Two rule families joined the shared library after v1.233.0 and one existing
base gained rules (the method and base counts are `MMCA.Common/FACTS.md:81`), the baselines moved with
the v1.250.0 release (`MMCA.Common/FACTS.md:14`), and several anchors drifted, including some the
2026-10-07 entry said still resolve.

1. **The rule library grew by two bases and five rules.** All paths below sit under
   `Source/Hosting/MMCA.Common.Testing.Architecture/`.
   - **Liskov substitutability.** `SubstitutabilityTestsBase` (`Bases/Governance/SubstitutabilityTestsBase.cs:21`)
     runs `SubstitutableMembersDoNotRefuseTheContract`
     (`Rules/Governance/ArchitectureRules.Substitutability.cs:50`): no override of a base virtual or
     abstract member, and no interface member implementation, throws `NotSupportedException` or
     `NotImplementedException`, read from IL; a reviewed refusal is listed in `ExcludedMembers`
     (`SubstitutabilityTestsBase.cs:31`). MMCA.Common
     (`Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Substitutability/CommonSubstitutabilityTests.cs:10`),
     MMCA.ADC and MMCA.Store subclass it.
   - **Personal-data inventory.** `PiiInventoryTestsBase` (`Bases/Privacy/PiiInventoryTestsBase.cs:33`)
     holds the `[Pii]` markers and the `PRIVACY.md` inventory table to the same set in both directions:
     `PiiMembersHaveInventoryRows` (`Rules/Governance/ArchitectureRules.PiiInventory.cs:23`) and
     `PiiInventoryRowsMapToPiiMembers` (`:61`). MMCA.ADC and MMCA.Store subclass it; MMCA.Common
     exercises it through a fixture subclass
     (`Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Privacy/PiiInventoryTestsBaseTests.cs:14`).
   - **Reverse erasure checks.** The existing `PiiConventionTestsBase`
     (`Bases/Governance/PiiConventionTestsBase.cs:19`) now also runs
     `AnonymizableEntitiesAreCoveredBySamples` (`Rules/Governance/ArchitectureRules.Anonymization.cs:12`)
     and `PropertiesOverwrittenByAnonymizeCarryPii` (`:49`) over its `AnonymizableSamples`
     (`PiiConventionTestsBase.cs:31`, `:37-44`), so whatever `Anonymize()` overwrites must carry `[Pii]`.
2. **The shipped baselines hold 8,434 declarations across 8,455 non-empty lines** in the 21
   `PublicAPI.Shipped.txt` files, each carrying exactly one `#nullable enable` header (four of them,
   `MMCA.Common.Application`, `MMCA.Common.Infrastructure`, `MMCA.Common.Testing.Architecture` and
   `MMCA.Common.API`, open with a UTF-8 byte-order mark before it). The 2026-10-07 entry read 8,260
   across 8,281 against v1.233.0. The 21-pair count stands, the `MMCA.Common` metapackage's shipped
   file (`Source/MMCA.Common/PublicAPI.Shipped.txt:1`) is still the only header-only shipped file, and
   all 21 `PublicAPI.Unshipped.txt` files still hold the header alone, so no unshipped declarations
   exist today.
3. **Anchors re-verified against current source:** the live method and base counts are
   `MMCA.Common/FACTS.md:81` and the executed count `:84` (the re-run across Common, ADC and Store is
   stated at `:82-83`), where the Status block's earlier sentences cite `:51` / `:54`; read `FACTS.md`
   for the values. The `PublicApiAnalyzers` 5.6.0 `PackageVersion` is
   `MMCA.Common/Directory.Packages.props:235` (its comment ending on `:234`). In
   `MMCA.Common/Directory.Build.props`: the public API gate comment `:101-110` (RS0016 / RS0017 at
   `:103-104`, the Maui rationale `:107-109`), the ItemGroup condition with the
   `MMCA.Common.UI.Maui` exclusion `:111`, the `PackageReference` `:112`, the `AdditionalFiles`
   `:116-117`; the RS0041 rationale `:22-26`, the `NoWarn` line `:30` and `TreatWarningsAsErrors` `:7`
   still resolve. The v1.153.0 changelog heading is `MMCA.Common/CHANGELOG.md:3663` and its "Three new
   build gates" bullet `:3718-3724` (PublicApiAnalyzers on `:3722`). `[HubMethodName]` at
   `NotificationHub.cs:127` and `:144` still resolves, and `Context.ConnectionAborted` is passed at
   `:136` and `:153` (and to the channel authorizer at `:168`); the framework client's
   `JoinChannelMethodName` / `LeaveChannelMethodName` constants at
   `Source/Presentation/MMCA.Common.UI/Services/Notifications/NotificationHubService.cs:49-50` still
   resolve.

## Revision (2026-10-24): the cloud vendor boundary gate pair
[ADR-134](134-cloud-neutral-core-vendor-adapters.md) makes the core packages cloud-neutral, and that
boundary is enforced the way the layer boundaries are: once at build time and once in the shared
architecture rule library. No existing rule family changed.

1. **Build layer.** The `EnforceCloudVendorBoundary` target
   (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets:126`) matches on the package id of
   every `PackageReference` a core project carries: an `Azure.*`, `Microsoft.Azure.*` or `AWSSDK.*`
   prefix, a `MassTransit.Azure*` or `MassTransit.AmazonSQS` transport, or an adapter package
   (`:108-111`), and fails the build with one error for a vendor reference and one for an adapter
   reference (`:144`, `:146`).
2. **Architecture layer.** `CloudVendorIsolationTestsBase`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/CloudVendorIsolationTestsBase.cs:14`)
   adds two facts, `CloudNeutralAssemblies_ShouldNotName_ACloudVendorType` (`:27`) and
   `CloudNeutralAssemblies_ShouldNotReference_ACloudVendorAssembly` (`:31`), backed by the rules
   `ArchitectureRules.CloudNeutralAssembliesNameNoVendorType` and
   `CloudNeutralAssembliesReferenceNoVendorAssembly` (`MMCA.Common/CHANGELOG.md:15`). Its exemption
   hook is empty by default (`CloudVendorIsolationTestsBase.cs:21`).
3. **Two exemptions, both database engines.** `Microsoft.EntityFrameworkCore.Cosmos` in
   MMCA.Common.Infrastructure and `Aspire.Hosting.Azure.CosmosDB` in MMCA.Common.Aspire.Hosting are the
   only exempt references (`MMCA.Common.LayerEnforcement.targets:130-131`, rationale at `:115-120`);
   the `Microsoft.Azure.Cosmos` namespace the first brings in is allowed in Infrastructure alone
   (`:117-118`).

## Revision (2026-10-25): the type-level vendor rule matches again
Fixed in v1.257.0: `ArchitectureRules.CloudVendorDependencies`, the namespace roots behind
`CloudNeutralAssembliesNameNoVendorType`, listed `Azure.`, `Microsoft.Azure.` and `Amazon.` with a
trailing dot that NetArchTest's namespace-segment matching never matches, so the type rule recorded in
the 2026-10-24 revision passed vacuously for every Azure and AWS type while the assembly rule and the
build target still held (`MMCA.Common/CHANGELOG.md:32`). The roots are dot-free now
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Layering/ArchitectureRules.CloudVendors.cs:25`,
entries `:29-31`, the reason in the comment at `:27`), Google is covered on both lists (`Google`,
`FirebaseAdmin`, `Grpc.Auth` and `MMCA.Common.Gcp` at `:32-34` and `:39`; the assembly prefixes,
which keep their dots because they are plain string prefixes, at `:44-46`, `:53-55` and `:60`), and a
`CloudVendorRulesTests` fact in each cloud adapter test project (Azure, Aws, Gcp) pins the type rule
(`MMCA.Common/Tests/Hosting/MMCA.Common.Azure.Tests/CloudVendorRulesTests.cs:22`,
`MMCA.Common/Tests/Hosting/MMCA.Common.Aws.Tests/CloudVendorRulesTests.cs:21`,
`MMCA.Common/Tests/Hosting/MMCA.Common.Gcp.Tests/CloudVendorRulesTests.cs:28`); the Azure and AWS facts
fail with the old entries (`MMCA.Common/CHANGELOG.md:32`).

## Revision (2026-10-26): the AI isolation pair in the Decision, re-counted baselines, moved anchors
Re-verified against current source. The enforcement layers, the `MMCA.Common.UI.Maui` exclusion, the
`--minimum-expected-tests 2000` floor (`.github/workflows/ci.yml:163`, as the Decision cites it), the
RS rule severities and both cloud vendor rules are as the earlier entries describe. One enforced
invariant was missing from the Decision, the baselines are re-counted at v1.261.0
(`MMCA.Common/FACTS.md:14`) and show that the release roll-over has not run since v1.257.0, the cloud
vendor target matches more than the 2026-10-24 entry lists, and several anchors drifted.

1. **The Decision now names the language-model isolation pair.** `EnforceAiLayerBoundary`
   (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets:86`) and
   `AiDependencyIsolationTestsBase` (`Bases/Layering/AiDependencyIsolationTestsBase.cs:19`, facts at
   `:23` and `:27` (methods `:24`, `:28`)) hold the AI packages' boundary in both directions, the same
   build-plus-architecture shape as the layer and cloud vendor gates; the passage is added to the
   Decision in place and the boundary's own record is [ADR-120](120-governed-chat-client-boundary.md).
   All four repos subclass the base: MMCA.Common, MMCA.ADC
   (`Tests/Architecture/MMCA.ADC.Architecture.Tests/Layering/AiDependencyIsolationTests.cs:14`),
   MMCA.Store (`Tests/Architecture/MMCA.Store.Architecture.Tests/Layering/AiDependencyIsolationTests.cs:15`)
   and MMCA.Helpdesk (`Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:200`).
   The second fact had the same defect the 2026-10-25 entry records for the vendor type rule: it
   matched the dotted entry `MMCA.Common.AI.`, which NetArchTest's segment matching never matches, so
   it passed vacuously in every one of those subclasses until v1.261.0 switched it to the undotted
   namespace `MMCA.Common.AI` (`MMCA.Common/CHANGELOG.md:26`).
2. **The public API gate covers 25 projects.** `PublicAPI.Shipped.txt` / `PublicAPI.Unshipped.txt`
   pairs now exist in 25 `Source` projects, the four additions since the 2026-10-01 count being
   `MMCA.Common.Azure`, `MMCA.Common.Aws`, `MMCA.Common.Gcp` and `MMCA.Common.Testing.Azure`. The
   exclusion is unchanged (`MMCA.Common/Directory.Build.props:94`), so the gate still covers every
   published package except `MMCA.Common.UI.Maui`, with the package count left to `FACTS.md:19`.
3. **The shipped baselines hold 8,561 declarations across 8,586 non-empty lines** in the 25
   `PublicAPI.Shipped.txt` files, each carrying exactly one `#nullable enable` header (the 2026-10-21
   entry read 8,434 across 8,455 in 21 files). Two shipped files are header-only: the `MMCA.Common`
   metapackage's (`Source/MMCA.Common/PublicAPI.Shipped.txt:1`), which has no surface, and
   `Source/Hosting/MMCA.Common.Gcp/PublicAPI.Shipped.txt:1`, which does: `MMCA.Common.Gcp` shipped in
   v1.257.0 (`MMCA.Common/CHANGELOG.md:78`) but its surface was never promoted, so it all still sits
   in the unshipped file (item 4).
4. **The unshipped files are no longer all header-only, because the release roll-over has not run
   since v1.257.0.** `MMCA.Common/AGENTS.md:37` has `build/publicapi/Promote-PublicApi.ps1` move every
   unshipped file into its shipped file in the last commit before each tag, yet the v1.257.0 additions
   (`AddNpgsqlDataSourceConfigurator`, `NativePushPayloads`, the `PostgreSql` provider;
   `MMCA.Common/CHANGELOG.md:86-88`) are still unshipped at
   `Source/Core/MMCA.Common.Infrastructure/PublicAPI.Unshipped.txt:2-9`, and only `FACTS.md` changed
   after the v1.261.0 tag. Six of the 25 `PublicAPI.Unshipped.txt` files carry 73 entries: 64 new
   declarations and 9 `*REMOVED*` markers. By file: `MMCA.Common.Gcp` 37 new,
   `MMCA.Common.Infrastructure` 8 new and 5 removals (`:10-14`, `ImageSharpImageProcessor`),
   `MMCA.Common.Aws` 12 new, `MMCA.Common.Aspire` 5 new, `MMCA.Common.Testing.Architecture` 2 new and
   2 removals (`Source/Hosting/MMCA.Common.Testing.Architecture/PublicAPI.Unshipped.txt:2-3`), and
   `MMCA.Common.Application` 2 removals and nothing new
   (`Source/Core/MMCA.Common.Application/PublicAPI.Unshipped.txt:2-3`, `IImageProcessor`). The
   2026-10-21 statement that no unshipped declarations exist is a dated reading.
5. **The cloud vendor target matches more than the 2026-10-24 entry lists.** Besides the `Azure.*`,
   `Microsoft.Azure.*` and `AWSSDK.*` prefixes and the two MassTransit transports, `EnforceCloudVendorBoundary`
   (`MMCA.Common.LayerEnforcement.targets:130`) fails on a `Google.*` prefix, a `FirebaseAdmin` prefix,
   the exact id `Grpc.Auth`, an `.azure.` segment anywhere in the id and an `.azure` suffix
   (`:138-147`, the comment at `:109-115`), and its adapter list names `MMCA.Common.Azure`,
   `MMCA.Common.Aws`, `MMCA.Common.Gcp` and `MMCA.Common.Testing.Azure` (`:149`). A fourth
   `CloudVendorRulesTests` pin sits in the `MMCA.Common.Testing.Azure.Tests` project
   (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Azure.Tests/CloudVendorRulesTests.cs:21`), added
   in v1.258.0 (`MMCA.Common/CHANGELOG.md:67`).
6. **Anchors re-verified against current source:** the `ui-e2e` run with `--minimum-expected-tests 1`
   is `ci.yml:345` (step name `:340`). The live method and base counts are `MMCA.Common/FACTS.md:89-91`
   and the executed count `:92`, where the Status block's earlier sentences cite `:51` / `:54` and
   `:81` / `:84`; read `FACTS.md` for the values. The `PublicApiAnalyzers` 5.6.0 `PackageVersion` is
   `MMCA.Common/Directory.Packages.props:291` (its comment ending on `:290`). In
   `MMCA.Common/Directory.Build.props`: the public API gate comment `:84-93` (RS0016 / RS0017 at
   `:86-87`, the Maui rationale `:90-92`), the ItemGroup condition `:94`, the `PackageReference`
   `:95-98`, the `AdditionalFiles` `:99-100`; the RS0041 rationale `:22-26`, the `NoWarn` line `:30`
   and `TreatWarningsAsErrors` `:7` still resolve. In `MMCA.Common/.editorconfig`: the PublicApiAnalyzers
   overrides header `:881-886`, the RS0026 / RS0027 rationale `:888-892` with both set to `error` at
   `:893-894`, RS0041 `none` at `:898` (its comment `:895-897`), RS0051-RS0056 `none` at `:901-906`
   (comment `:899-900`), and the global `severity = error` at `:312` still resolves. The architecture
   test project's `MMCA.Common.slnx` entry is `:68`. The v1.153.0 changelog heading is
   `MMCA.Common/CHANGELOG.md:3878` and its "Three new build gates" bullet `:3933-3939`
   (PublicApiAnalyzers on `:3937`). In the cloud vendor target: the exemptions `:134-135`, their
   rationale `:117-124`, the `Microsoft.Azure.Cosmos` namespace allowance `:119-122`, and the two errors
   `:151` (vendor) and `:153` (adapter). The `CloudNeutralAssembliesNameNoVendorType` /
   `CloudNeutralAssembliesReferenceNoVendorAssembly` rule names are `CHANGELOG.md:119` (under
   [1.255.0] at `:111`) and the dot-free type-rule fix is `:94` (under [1.257.0] at `:69`).
   `CloudVendorIsolationTestsBase` is at `CloudVendorIsolationTestsBase.cs:15`, its two facts at `:27`
   and `:31` (methods `:28`, `:32`), and the `AllowedVendorPrefixes` hook, empty by default, at `:24`
   (summary `:20-23`). The Azure, Aws and Gcp `CloudVendorRulesTests` anchors (`:22`, `:21`, `:28`)
   still resolve.

## Revision (2026-10-28): the roll-over ran, re-counted baselines, moved anchors
Re-verified against current source at v1.265.1 (`MMCA.Common/FACTS.md:14`) plus the two docs
commits after the tag (`28fad5b2`, #629), which is where the `AGENTS.md` anchor below is read. The
enforcement layers, the 25 baseline pairs, the `MMCA.Common.UI.Maui` exclusion and the
`--minimum-expected-tests 2000` floor (`.github/workflows/ci.yml:163`) are as the 2026-10-26 entry
describes. What moved is the public API baseline content (the release roll-over the 2026-10-26 entry
found missing has since run, so its items 3 and 4 are dated readings) and the anchors listed in item 3.

1. **Every unshipped file is header-only again.** The roll-over that `MMCA.Common/AGENTS.md:36`
   prescribes (`build/publicapi/Promote-PublicApi.ps1` in the last commit before each tag) ran in the
   `release: v1.264.0` commit (#620; `MMCA.Common/CHANGELOG.md:19`). All 25
   `PublicAPI.Unshipped.txt` files now hold only the `#nullable enable` header, with no new
   declarations and no `*REMOVED*` markers, so the item 4 citations of the 2026-10-26 entry
   (`MMCA.Common.Infrastructure` `:2-9` and `:10-14`, `MMCA.Common.Testing.Architecture` `:2-3`,
   `MMCA.Common.Application` `:2-3`) no longer point at content. The two releases since then stay
   that way by a different route: the `v1.265.0` (#625) and `v1.265.1` (#627) squash commits each
   add their one new declaration straight to a `PublicAPI.Shipped.txt` (`MMCA.Common.UI` and
   `MMCA.Common.Testing.E2E`), with no unshipped stage in between.
2. **The shipped baselines hold 8,662 declarations across 8,687 non-empty lines** in the 25
   `PublicAPI.Shipped.txt` files, each carrying exactly one `#nullable enable` header (the 2026-10-26
   entry read 8,561 across 8,586). `MMCA.Common.Gcp` now ships its surface
   (`Source/Hosting/MMCA.Common.Gcp/PublicAPI.Shipped.txt`, 37 declarations after the header), so the
   one header-only shipped file left is the `MMCA.Common` metapackage's
   (`Source/MMCA.Common/PublicAPI.Shipped.txt:1`), which has no surface.
3. **Anchors re-verified against current source:** the `ui-e2e` run with `--minimum-expected-tests 1`
   is `ci.yml:377` (step name `:372`). Three `CHANGELOG.md` sections ([1.265.1] `:7`, [1.265.0]
   `:13`, [1.264.0] `:19`) now sit at the top, so every `MMCA.Common/CHANGELOG.md` anchor in the
   2026-10-26 entry reads 43 lines lower: `:26` is `:69`, `:67` is `:110`, `:78` is `:121`, `:86-88`
   is `:129-131`, `:94` is `:137` (under [1.257.0] at `:112`), `:119` is `:162` (under [1.255.0] at
   `:154`), and the v1.153.0 heading `:3878` is `:3921` with its "Three new build gates" bullet
   `:3976-3982`. The `Promote-PublicApi.ps1` sentence is `MMCA.Common/AGENTS.md:36` after #629
   (`:37` at the v1.264.0 through v1.265.1 tags). The Status block's 2026-09-19 sentence said
   "twenty-one today"; it now reads "twenty-one by 2026-10-01", the audit that sentence was written
   in and the first entry that counts 21, and the current pair count is the 25 in the 2026-10-26
   entry.

## Revision (2026-11-23): per-framework test floor, 29 baseline pairs, the fifth cloud adapter
Re-verified against current source at v1.315.0 (`MMCA.Common/FACTS.md:14`). The two enforcement
layers plus the public API gate, the `MMCA.Common.UI.Maui` exclusion, the RS rule severities, both
cloud vendor rules and their two Cosmos exemptions, and the language-model isolation pair are as the
earlier entries describe. What moved is the CI test floor, the baseline pair count and content, the
cloud adapter list, and most anchors; the build layer also holds more boundaries than this record named.

1. **The whole-solution test floor is per framework.** `build-and-test-tfm`
   (`MMCA.Common/.github/workflows/ci.yml:100`) is a matrix over `tfm: [net10.0, net11.0]` (`:110`),
   and each leg runs `MMCA.Common.slnx` with `--framework` and `--minimum-expected-tests 11250`
   (`:177`, rationale in the comment at `:171-175`). The single `--minimum-expected-tests 2000` floor that
   the Decision and several earlier entries cite is a dated reading, under anchors that moved with
   the file (`ci.yml:175-183` in the 2026-08-23 and 2026-09-11 entries, `:161` in the 2026-10-01
   entry, `:163` from the 2026-10-07 entry through the 2026-10-28 one); the Decision is corrected in
   place. The legs, plus `build-and-test-checks` (`:188`, which
   carries the FACTS gate at `:212`), are aggregated by the required `build-and-test` job (`:236`),
   and a docs-only PR still skips the heavy steps through the `changes` job (`:45`). The architecture
   test project still runs there: its `MMCA.Common.slnx` entry is `:79`. `release.yml` keeps one
   combined two-framework run floored at 22500 (`MMCA.Common/.github/workflows/release.yml:101`).
2. **The public API gate covers 29 projects.** `PublicAPI.Shipped.txt` / `PublicAPI.Unshipped.txt`
   pairs exist in 29 `Source` projects, the four additions since the 2026-10-26 count being
   `MMCA.Common.Passkeys`, `MMCA.Common.Azure.Startup`, `MMCA.Common.ServiceHost` and
   `MMCA.Common.Mcp`. The exclusion is unchanged (`MMCA.Common/Directory.Build.props:148`), so the gate
   still covers every published package except `MMCA.Common.UI.Maui`; the package count is
   `MMCA.Common/FACTS.md:20`.
3. **The shipped baselines hold 11,665 declarations across 11,694 non-empty lines** in the 29
   `PublicAPI.Shipped.txt` files, each carrying one `#nullable enable` header, with no `*REMOVED*`
   markers (the 2026-10-28 entry read 8,662 across 8,687 in 25 files). The `MMCA.Common` metapackage's
   file (`Source/MMCA.Common/PublicAPI.Shipped.txt:1`) is still the only header-only shipped file, and
   all 29 `PublicAPI.Unshipped.txt` files are header-only.
4. **The cloud vendor build target has a fifth adapter.** `MMCA.Common.Azure.Startup` joins
   `MMCA.Common.Azure`, `MMCA.Common.Aws`, `MMCA.Common.Gcp` and `MMCA.Common.Testing.Azure` both in the
   `_MmcaIsCloudAdapter` property that exempts an adapter from the target
   (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets:129`) and in the forbidden adapter
   `ProjectReference` list a core project may not carry (`:150`). The four-adapter list in the
   2026-10-26 entry is a dated reading for the target. The runtime rule's lists still name four
   adapters (namespace roots at
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Layering/ArchitectureRules.CloudVendors.cs:38-41`,
   assembly prefixes at `:59-62`) and catch `MMCA.Common.Azure.Startup` only through the
   `MMCA.Common.Azure` entry.
5. **The build layer holds more boundaries than the three this record names.** Besides the layer
   guards (`MMCA.Common.LayerEnforcement.targets:20`, `:38`, `:53`, `:67`), `EnforceAiLayerBoundary`
   (`:86`) and `EnforceCloudVendorBoundary` (`:131`), the same file carries
   `EnforcePasskeysBoundary` (`:167`), `EnforceUILayerBoundary` (`:185`), `EnforceUIMauiLayerBoundary`
   (`:203`), `EnforceUIWebLayerBoundary` (`:221`), `EnforceTestingAspireLayerBoundary` (`:248`),
   `EnforceServiceHostLayerBoundary` (`:279`) and `EnforceAzureStartupBoundary` (`:303`), all of the
   same shape: a pre-build reference check that fails the build. A consumer-facing counterpart,
   `MMCA.Common/Source/Build/MMCA.Common.Shared.targets`, ships in the `MMCA.Common.Shared` package under
   `buildTransitive/` (`:4-6`), so NuGet imports it into every consuming project. Its
   `MmcaEnforceConsumerLayerBoundaries` target (`:66`) fires only under the condition at `:68`: a
   project not named `MMCA.Common*` whose name ends in `.Shared`, `.Domain`, `.Application`,
   `.Infrastructure`, `.API` or `.UI` (`:46-55`), unless it opts out with
   `MmcaLayerEnforcement=false` (`:36`, `:43`). Hosts, `.Contracts`, tests and migrations are not
   judged (`:32-34`). It is the reference-level mirror of the runtime purity, transport and module
   rules (`:8-12`).
6. **Anchors re-verified against current source:** the `ui-e2e` run with `--minimum-expected-tests 1`
   is `ci.yml:489` (step name `:484`). The live method and base counts are `MMCA.Common/FACTS.md:98`
   and the executed count `:101`, where the Status block's earlier sentences and the revisions cite
   `:51` / `:54`, `:81` / `:84` and `:89-92`; read `FACTS.md` for the values. The `PublicApiAnalyzers`
   5.6.0 `PackageVersion` is `MMCA.Common/Directory.Packages.props:368` (its comment ending on
   `:367`). In `MMCA.Common/Directory.Build.props`: the public API gate comment `:138-147` (RS0016 /
   RS0017 at `:140-141`, the Maui rationale `:144-146`), the ItemGroup condition `:148`, the
   `PackageReference` `:149-152`, the `AdditionalFiles` `:153-154`, the RS0041 rationale `:34-38`, the
   `NoWarn` line `:46` (now `S8970;RS0041;S3881`) and `TreatWarningsAsErrors` `:19`. In
   `MMCA.Common/.editorconfig`: the global `severity = error` `:313`, the PublicApiAnalyzers overrides
   header `:837-842` (RS0016 / RS0017 inheriting at `:839-840`), RS0026 / RS0027 `error` at `:849-850`
   (rationale `:844-848`), RS0041 `none` at `:854` (comment `:851-853`) and RS0051-RS0056 `none` at
   `:857-862` (comment `:855-856`). In the cloud vendor target: the exemptions `:135-136`, their
   rationale `:118-125` with the `Microsoft.Azure.Cosmos` allowance `:120-123`, and the two errors
   `:152` (vendor) and `:154` (adapter). `CloudVendorIsolationTestsBase` is at
   `CloudVendorIsolationTestsBase.cs:16`, its two facts at `:28` and `:32` (methods `:29`, `:33`), and
   the `AllowedVendorPrefixes` hook at `:25` (summary `:21-24`); `AiDependencyIsolationTestsBase`
   `:19`, facts `:23` / `:27` still resolve. In `ArchitectureRules.CloudVendors.cs` the no-dot comment
   ends at `:29`, the `Azure`, `Microsoft.Azure` and `Amazon` roots are `:30-32`, `Google`,
   `FirebaseAdmin` and `Grpc.Auth` `:33-35`, `MMCA.Common.Gcp` `:40`, and the dotted assembly prefixes
   start at `:51`. `ArchitectureRules.Protos.cs` has its entry point at `:38` (the body's `:37` is now
   the closing `</remarks>`). In `MMCA.Common/CHANGELOG.md`: [1.265.1] `:944`, [1.265.0] `:950`,
   [1.264.0] `:956`, [1.257.0] `:1049` with the dot-free type-rule fix `:1074`, [1.255.0] `:1091` with
   the cloud vendor rule names `:1099`, and the v1.153.0 heading `:4858` with its "Three new build
   gates" bullet `:4913` (PublicApiAnalyzers on `:4917`). The `Promote-PublicApi.ps1` roll-over
   sentence is `MMCA.Common/AGENTS.md:39`.

## Amendment (2026-11-24): the package's own rule engine
**Decision.** The runtime layer keeps its rules, bases, maps and verdicts, and changes its engine.
`MMCA.Common.Testing.Architecture` no longer depends on NetArchTest.eNhancedEdition or Mono.Cecil; its
only package references are AwesomeAssertions and the xUnit extensibility core
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/MMCA.Common.Testing.Architecture.csproj:16-17`).

- **Dependency rules** run on `ArchitectureTypes`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/ArchitectureTypes.cs:37`), which reads
  each assembly from its file through `System.Reflection.Metadata` without loading it (`:12-13`,
  `InAssembly` at `:50`). It keeps the fluent shape the rules were written in (`That`, `HaveName`,
  `HaveNameEndingWith`, `HaveAttribute`, `DoNotHaveDependencyOnAny`, `Should` / `ShouldNot` with
  `HaveDependencyOnAny` / `HaveDependencyOnAll`, `GetTypeNames`), and a condition returns an
  `ArchitectureRuleResult` directly (`ArchitectureTypes.cs:162`, `:171`;
  `ArchitectureRuleResult.cs:4`), whose `FailingTypeNames` spell nested types `Outer+Inner`.
  `ArchitectureAssert.NoViolations(ArchitectureRuleResult, string)` reports it (`ArchitectureAssert.cs:11`).
- **Dependency names match whole dot-separated segments**, as before: `Azure` covers every namespace
  under it, `MMCA.Common.AI` does not match `MMCA.Common.API`, and an entry ending in a dot matches
  nothing (`ArchitectureTypes.cs:27-31`). What counts as a dependency is stated in the engine itself:
  base type, interfaces, attributes, generic constraints, member signatures, locals, and every type a
  method body names, lambda, local-function and async or iterator bodies included (`:31-34`).
- **The IL-reading rules** (the clock-read, hard-delete, cascade soft-delete, domain-throw,
  substitutability, error-catalog, read-handler repository and domain-event-handler save rules) read method bodies through the same metadata layer
  (`Metadata/MetadataModule.cs:25`, `Metadata/IlReader.cs:52`) instead of Mono.Cecil; the call-graph
  walk runs over `CallGraphIndex` built from those modules (`CallGraphIndex.cs:20`).

**Why.** One fewer third-party dependency on a package every consumer's architecture test project
references, with the verdicts unchanged (`MMCA.Common/CHANGELOG.md`, the 1.318.0 breaking entry). A
consumer that only subclasses the `*TestsBase` classes (ADC, Store, Helpdesk) deletes its
`global using NetArchTest.Rules;` and its NetArchTest reference and changes nothing else; one that wrote
its own NetArchTest rules either keeps its own NetArchTest reference or moves them to `ArchitectureTypes`
(`MMCA.Common/UPGRADING.md`).

**Superseded here:** "via NetArchTest over the compiled assemblies" in the Decision and "the NetArchTest
suite" in Rationale read as "the package's own metadata engine". The revisions above keep the
NetArchTest wording as recorded; the namespace-segment behavior the 2026-10-25 and 2026-10-26 entries
attribute to NetArchTest holds for the engine unchanged.

## Revision (2026-12-05): five bases tighten

MMCA.Common v1.335.0 changes what five shipped bases accept (`MMCA.Common/CHANGELOG.md:15`, the
consumer fixes in `MMCA.Common/UPGRADING.md` under 1.335.0):

- **The domain-event-handler save walk enters the framework.** `DomainEventHandlerSaveTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/DomainEventHandlerSaveTestsBase.cs:22`) unions a fixed `FrameworkWalkExclusions` list,
  the two `IEventBus` implementations and `ProcessDomainEventHandlerBase` (`:37-42`, reason at
  `:26-36`), with the repo's own `AllowedSavingTypes`, which is empty by default (`:51`, union at
  `:60-65`). Every other framework type is walked, so a handler that saves through the internal-command
  scheduler, the audit-trail writer or the inbox store is reported, and a consumer never restates a
  `MMCA.Common` entry.
- **Raw-queryable exemptions are repo-relative paths.** `RawQueryableConventionTestsBase.AllowedFiles`
  entries are paths from `RepoRoot` with forward slashes, so an entry exempts exactly one file
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/RawQueryableConventionTestsBase.cs:36-44`); `RepoRoot` is virtual and defaults to the
  directory holding `{RepoToken}.slnx` (`:46-50`). An entry that names no scanned file, or a file with
  no raw-queryable use left, fails as stale (`:109`).
- **The error catalog reads every module layer except UI.** `ErrorCatalogTestsBase` reads codes from
  each module's Domain, Application, Shared, API and Infrastructure assemblies
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/ErrorCatalogTestsBase.cs:9-17`), because a controller, an MCP reader or an adapter
  hands its code to a client exactly as a handler does.
- **The cryptography rule scans module layers and fails stale entries.** `CryptographyUsageTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Security/CryptographyUsageTestsBase.cs:22`) scans only module layers when the map declares
  modules, so a consumer lists its own key-holding types and never the framework's, and an entry that
  names no scanned type fails (`:9-19`). The restricted set adds HKDF, KMAC (including the XOF
  variants) and the post-quantum `MLKem`, `MLDsa`, `SlhDsa` and `CompositeMLDsa` families with their
  Cng and OpenSsl variants
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Cryptography.cs:51-66`).
  ADC, Store and Helpdesk subclass it
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/Cryptography/CryptographyUsageTests.cs`,
  `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Security/CryptographyUsageTests.cs`,
  `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Security/CryptographyUsageTests.cs`).
- **The hub exemption names the full type.** `CancellationTokenConventionTestsBase.FrameworkExemptMethods`
  lists `MMCA.Common.Infrastructure.Notifications.NotificationHub.JoinChannelAsync` and
  `.LeaveChannelAsync` (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/CancellationTokenConventionTestsBase.cs:35-39`), so a consumer type
  that happens to be called `NotificationHub` is checked like any other (`:30-33`). The `"TypeName.MethodName"`
  wording in the 2026-08-18 and 2026-10-01 entries describes the consumer-supplied list, which keeps
  that form (`:43-50`).

## Revision (2026-12-06): four layers in the Decision, Helpdesk's two subclasses, moved anchors

Re-verified against current source. Since the 2026-12-05 entry the rule library gained one base and
one rule, and the error-catalog rule's verdict changed (both v1.336.0, item 6); v1.338.0 changed
only doc comments in the architecture bases. The rest of what moved is the Decision's framing, two
adoption statements, and anchors shifted by the releases through v1.338.0.

1. **The Decision names four layers in place.** It used to say "two layers" with a parenthetical
   pointing at a third. It now lists the framework build guard
   (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets`, fourteen targets, the core
   transport guard `EnforceCoreTransportBoundary` at `:83` among them, error at `:96`; it was added
   after the file the 2026-11-23 enumeration was anchored against, by the native broker transport
   change of the same day, which is also what moved the later targets), the consumer build guard
   (`MMCA.Common/Source/Build/MMCA.Common.Shared.targets:67`; `MMCA.Common/AGENTS.md:91`), the runtime
   suite, and the public API gate (`MMCA.Common/Directory.Build.props:134`). The Rationale's "Two
   layers, two speeds" bullet is rewritten to match.
2. **The runtime engine is named in the live text.** The Decision and Rationale now say
   `ArchitectureTypes` (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/ArchitectureTypes.cs:37`)
   instead of NetArchTest, carrying the Amendment (2026-11-24) into the body; the package references
   only AwesomeAssertions and the xUnit extensibility core (`MMCA.Common.Testing.Architecture.csproj:16-17`),
   and no MMCA.Common project, props or targets file references NetArchTest or Mono.Cecil.
3. **The ADR-115 rule runs in all four repos.** MMCA.Helpdesk subclasses `StronglyTypedIdTestsBase`
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:248`), so
   the Status sentences of 2026-09-09 and 2026-10-06 ("not MMCA.Helpdesk", "three of the four repos")
   no longer describe the code.
4. **`SubstitutabilityTestsBase` has a fourth subclass.** MMCA.Helpdesk subclasses it
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Governance/SubstitutabilityTests.cs:11`),
   in addition to the MMCA.Common, MMCA.ADC and MMCA.Store subclasses the 2026-10-21 entry lists.
5. **Five bases, not four.** The 2026-12-05 entry changes five shipped bases: the four the
   `[1.335.0]` Breaking (Testing.Architecture) bullet lists (`MMCA.Common/CHANGELOG.md:71`) plus
   `CancellationTokenConventionTestsBase`, whose `FrameworkExemptMethods`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/CancellationTokenConventionTestsBase.cs:35-39`)
   lists `MMCA.Common.Infrastructure.Notifications.NotificationHub.JoinChannelAsync` and
   `.LeaveChannelAsync` (`:37-38`), merged with the consumer list (`:50`) at `:54`. The Status
   sentence's "four shipped bases ... and the hub exemption" counts the same five changes.
6. **v1.336.0 adds a deployment gate and narrows the error catalog's uniqueness check**
   (`MMCA.Common/CHANGELOG.md:54-55`). `WebAssetsRestoreTestsBase`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/Deployment/WebAssetsRestoreTestsBase.cs:12`,
   fact `:20`) runs `ArchitectureRules.LockedBlazorProjectsStateWebAssets`
   (`Rules/Governance/Deployment/ArchitectureRules.WebAssetsRestore.cs:30`): a Web or
   BlazorWebAssembly project with `.razor` files and a committed `packages.lock.json` must state
   `<RequiresAspNetWebAssets>true</RequiresAspNetWebAssets>`, so a Docker `--locked-mode` restore
   does not fail with NU1004. The error catalog scan reads the code passed to
   `ICurrentUserService.RequireUserId` and treats it as shared by design, so a module's caller refusal
   counts without failing uniqueness (`Rules/Contracts/ArchitectureRules.ErrorCatalog.cs:31`,
   `:86`, `:114`).
7. Anchors re-verified against current source: `EnforceAiLayerBoundary`
   `MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets:108` (was `:86`; condition `:110`,
   forbidden list `:112-118`, error `:120-121`), `EnforceCloudVendorBoundary` `:155` (was `:131`,
   errors `:176` and `:178`), the per-package targets `:191`, `:209`, `:227`, `:245`, `:272`,
   `:303`, `:327`; Helpdesk's `AiDependencyIsolationTests`
   `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:217` (was
   `:200`); the `build-and-test-tfm` job `MMCA.Common/.github/workflows/ci.yml:104` (was `:110`),
   matrix `:114`, per-leg floor `--minimum-expected-tests 11250` at `:193` (was `:177`); the public
   API gate in `MMCA.Common/Directory.Build.props` (comment `:124-133`, item group `:134`,
   `PackageReference` `:135-138`, `AdditionalFiles` `:139-140`, previously `:138-154`); the
   architecture counts in `MMCA.Common/FACTS.md:98` and `:101` (the Status pointers `:51` / `:54`
   now land elsewhere in that file); the `[1.335.0]` entry `MMCA.Common/CHANGELOG.md:63` (the
   2026-12-05 cite `:15` now falls inside `[1.338.0]`). Anchors inside earlier dated sections stay as
   recorded.

## Amendment (2026-12-07, MMCA.Common 1.339.0): gRPC contract evolution and service call cycles
The Revision (2026-08-18): Section B gate compares the live `.proto` files against
`FrozenProtoContracts`, a snapshot the same change regenerates when it edits a contract. On its own
that snapshot cannot tell an addition from a removal: a removed rpc and its regenerated snapshot line
leave the gate green, and only review notices which lines went. Two changes close that, both in
`MMCA.Common.Testing.Architecture`.

1. **Breaking changes are checked against the published contract.** `ProtoContractTestsBase` keeps
   the snapshot fact and the every-proto-is-listed fact, and gains
   `ProtoContracts_ShouldNotBreak_ThePublishedContract`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/ProtoContractTestsBase.cs:73-97`).
   It reads the listed `.proto` files through git at the merge base of `HEAD` and the branch the change
   merges into (`ArchitectureRules.BuildPublishedProtoContract`,
   `.../Rules/Contracts/ArchitectureRules.PublishedProtos.cs:107`): `origin/<GITHUB_BASE_REF>` in a
   pull-request job, the overridable `PublishedContractRef` (default `origin/main`) elsewhere, and
   `MMCA_PUBLISHED_CONTRACT_REF` over both (`ResolvePublishedContractRef`, `:82-94`). Every published
   rpc, field or enum value line that is no longer present fails: a removal, and also a renumber,
   retype or rename, because the published line no longer matches (`FindBreakingProtoChanges`,
   `:13-27`). Additions pass, since a peer built against the published generation never sees them.
   A deliberate removal is named in `AcceptedBreakingChanges` with a written reason
   (`ProtoContractTestsBase.cs:49-55`), and a blank reason is itself a violation
   (`ArchitectureRules.PublishedProtos.cs:52-73`). The published side cannot be regenerated by the
   change that breaks it, so a removal reaches review as a named entry, not as a missing snapshot line.
   A pull-request job that cannot read the base fails closed, so its checkout needs `fetch-depth: 0`
   (`ProtoContractTestsBase.cs:80-88`); outside a pull request the fact skips and names why
   (`:90-92`). This supersedes the Section B statement that the base is "one `[Fact]` as the whole
   body": the base now runs three facts.
2. **A synchronous call cycle between services fails the build.** `ServiceCallCycleTestsBase`
   (`.../Bases/Contracts/ServiceCallCycleTestsBase.cs:15`) builds the service call graph from source,
   an edge from a service to the owner of every typed gRPC client its host registers: a registration
   is an `Add...Client` method in a `*.Contracts` project that calls `AddTypedGrpcClient`, and a call
   is any `.Add...Client(` invocation in the host project (`ArchitectureRules.BuildServiceCallGraph`,
   `.../Rules/Contracts/ArchitectureRules.ServiceCalls.cs:20-26`). A cycle fails unless
   `AllowedCycles` lists it in canonical form with a reason (`ServiceCallCycleTestsBase.cs:26-31`);
   an allowed cycle that no longer exists fails too, so the list only shrinks
   (`ArchitectureRules.ServiceCalls.cs:103-132`). A cycle makes the services fail together (a slow
   peer stalls its own callers) and rules out a reciprocal startup wait, which is the coupling
   [ADR-007](007-grpc-extraction.md) and [ADR-008](008-service-extraction-topology.md) extraction is
   meant to remove. The graph rests on the `Add...Client` naming convention, so a typed client
   registered under another name is invisible to it, and a second fact fails when a named host or
   contracts directory is missing (`ServiceCallCycleTestsBase.cs:44-57`).

MMCA.Common still ships no `.proto` and hosts no services, so it subclasses neither base; both are
driven by self-tests over temporary repositories
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Contracts/Grpc/PublishedProtoContractTests.cs:11`,
`.../Contracts/Grpc/ServiceCallCycleTests.cs:11`). Consumers adopt them on the version bump. Recorded
in `MMCA.Common/CHANGELOG.md` and `MMCA.Common/UPGRADING.md` under 1.339.0 (Breaking:
Testing.Architecture).

**What this costs.** The published check reads git history, so a test run that is not a full clone
proves nothing in a pull request (it fails closed there) and skips elsewhere. `AcceptedBreakingChanges`
is a second baseline beside the snapshot, kept after the removal ships as the record of the decision.
The call graph sees registrations, not calls on a request path, so a client registered but never
called still counts as an edge.

## Revision (2026-12-08): the required-gate count, one moved anchor

Re-verified against current source. The four enforcement layers, the rule library and the consumer
adoption the Decision describes are unchanged. One count stated in an earlier dated section no
longer holds, and one anchor in the Decision moved.

1. **`build-and-test` is one of twelve required gates, not eight.** The Revision (2026-08-18) entry
   counts "the eight required gates on `main`". `MMCA.Common/CONTRIBUTING.md:60` now reads "The
   twelve required merge gates are:" and still lists `build-and-test` first (`:61`). The suite
   runs in the `build-and-test-tfm` matrix legs (`MMCA.Common/.github/workflows/ci.yml:104`,
   `:114`), which the required `build-and-test` context aggregates (`ci.yml:102-103`), so the
   suite still sits behind a required gate, one step removed. That job placement was already
   corrected by Revision (2026-11-23); this entry supersedes the count. The dated entry stays as
   recorded.
2. Anchors re-verified against current source: the consumer build guard's AGENTS.md paragraph
   `MMCA.Common/AGENTS.md:92` (was `:91`, now a blank line), updated in Decision item 2;
   `MmcaEnforceConsumerLayerBoundaries` still at
   `MMCA.Common/Source/Build/MMCA.Common.Shared.targets:67`. The `:91` cite inside the Revision
   (2026-12-06) entry stays as recorded.

## Revision (2026-12-18): four rule-library additions, thirteen required gates, re-counted baselines

Re-verified against current source. The four enforcement layers the Decision describes are unchanged.
The rule library gained three test bases, and one rule that an existing base runs, since v1.339.0. The
required-gate count moved again, and the shipped public API baselines grew.

1. **Four additions to the rule library (v1.340.0 to v1.345.0).** Paths are relative to
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/`.
   - **Source-file length** (v1.340.0). `SourceFileLengthTestsBase`
     (`Bases/Governance/Layout/SourceFileLengthTestsBase.cs:11`) fails on a hand-written `.cs` file
     under `Source/` longer than `MaxLines`, 400 by default (`:20`), through
     `ArchitectureRules.SourceFilesStayShort`
     (`Rules/Governance/Layout/ArchitectureRules.SourceFileLength.cs:34`). A repo may list its existing
     offenders in a baseline file (`BaselinePath`, `:26`) that only shrinks. All four repos subclass it:
     MMCA.Common, MMCA.ADC and MMCA.Store with a baseline, MMCA.Helpdesk with none.
   - **Entity read scope** (v1.342.0). `EntityReadScopeDeclarationTestsBase`
     (`Bases/Api/EntityReadScopeDeclarationTestsBase.cs:31`) fails on a concrete controller built on
     `EntityControllerBase` that never says who may read its rows (`:72`). A controller declares it by
     overriding a read-scope hook, by `[PublicCachedReads]`, by a reviewed entry or, since v1.343.0, by
     an `IEntityScopeProvider` for its entity (`:48`, `:126`). A stale reviewed entry fails (`:84`),
     and so does a scan below the repo's floor (`:98`). MMCA.ADC, MMCA.Store and MMCA.Helpdesk
     subclass it; MMCA.Common covers the base with fixture self-tests only
     (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Api/EntityReadScopeDeclarationTestsBaseTests.cs:130`).
   - **Request authorization** (v1.343.0). `RequestAuthorizationDeclarationTestsBase`
     (`Bases/Security/RequestAuthorizationDeclarationTestsBase.cs:24`) fails on a concrete command or
     query that neither implements `IRequiresPermission` nor carries
     `[AuthorizationNotRequired("reason")]`, or that declares both (`:51`), with the same stale-entry
     and floor facts (`:68`, `:82`). The authorization decorators deny only requests with the
     permission marker, so a request with no declaration runs for any caller a gRPC service, an event
     handler or an internal command admits. All four repos subclass it.
   - **Reserved log-template names** (v1.345.0).
     `ArchitectureRules.LogTemplatesAvoidReservedPropertyNames`
     (`Rules/Observability/ArchitectureRules.LogTemplates.cs:26`) fails on a `[LoggerMessage]` template
     that uses `{EventId}`, which the logger's own `EventId` overwrites. It runs as a fact of
     `NamingConventionTestsBase` (`Bases/Governance/NamingConventionTestsBase.cs:44`), so MMCA.ADC,
     MMCA.Store and MMCA.Helpdesk inherit it through their existing subclasses. MMCA.Common does not
     subclass that base and calls the rule directly
     (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Telemetry/LogTemplateReservedNameTests.cs:18`).
2. **`build-and-test` is one of thirteen required gates, not twelve.** `MMCA.Common/CONTRIBUTING.md:60`
   reads "The thirteen required merge gates are:" and still lists `build-and-test` first (`:61`). The
   added gate is `coverage-risk` (`CONTRIBUTING.md:72-74`, job at
   `MMCA.Common/.github/workflows/ci.yml:668`), recorded in
   [ADR-147](147-test-gaps-risk-ratchets-and-traceability.md). This supersedes the count in the
   Revision (2026-12-08), which stays as recorded.
3. **The public API baselines hold 12,332 shipped declarations at v1.346.0**, still across 29 projects
   and with every unshipped file header-only. This supersedes the 11,665 figure of the Revision
   (2026-11-23).
4. Anchors re-verified against current source: the architecture counts `MMCA.Common/FACTS.md:98` and
   `:101` (the `:51` / `:54` and `:81` / `:84` pointers in earlier Status sentences land elsewhere in
   that file); the `[1.336.0]` and `[1.335.0]` entries the Revision (2026-12-06) cites, now at
   `MMCA.Common/CHANGELOG.md:218` and `:240`. The anchors in the Decision still resolve. Anchors inside
   earlier dated sections stay as recorded.

## Revision (2026-12-24): registered scope providers, two opt-in bases

The four enforcement layers are unchanged. Two holes in the rule library are closed: a rule could trust code
that was not in force, and a rule could miss code without saying so. Paths are relative to
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/`.

1. **A declared scope provider must be registered.** `EntityReadScopeDeclarationTestsBase` accepts an
   `IEntityScopeProvider` as a controller's read-scope declaration, but a provider that is not registered
   scopes nothing. The new fact `DeclaredScopeProviders_AreRegistered`
   (`Bases/Api/EntityReadScopeDeclarationTestsBase.cs:133`) compares the declared providers with
   `RegisteredServiceTypes` (`:68`). The property is empty by default, so a repo that declares a provider fails
   until it returns the service types its modules really register. MMCA.Store does
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Api/EntityReadScopeDeclarationTests.cs:43-44`);
   MMCA.ADC and MMCA.Helpdesk declare no provider and change nothing.
2. **Hand-written loads of a scoped entity** (opt-in). `ScopedEntityLoadTestsBase`
   (`Bases/Security/ScopedEntityLoadTestsBase.cs:27`) fails on a type that reads or bulk-changes an entity
   with a scope provider and never goes through `EntityScope` (`:65`), unless the load is listed in
   `ReviewedUnscopedLoads` with a reason. A stale or unexplained entry fails (`:77`), and so does a scan
   that finds fewer scoped entities than the repo's floor (`:93`). It judges the type, not each load, and does
   not see a load made through `IEntityQueryService`. MMCA.Store subclasses it
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Security/ScopedEntityLoadTests.cs:7`).
3. **A complete architecture map** (opt-in). The map is written by hand and most rules read only the
   assemblies it names. `ArchitectureMapCompletenessTestsBase`
   (`Bases/Layering/ArchitectureMapCompletenessTestsBase.cs:9`) compares it with the module projects on disk
   and fails on one that is missing, unless `ReviewedUnmappedProjects` lists it (`:23`). MMCA.ADC and
   MMCA.Store subclass it, with no project listed.

A consumer that writes its own handlers over scoped entities adopts the second base, and one with module
projects adopts the third. MMCA.Common covers both with self-tests only.

## Related
ADR-009 (resilience gate), ADR-010 (event-version gate), [ADR-118](118-message-transport-library-policy.md) (the MassTransit ban gate), ADR-016 (the
lockstep release cadence the public API baseline is pinned to), ADR-006/007/008 (the transport and
module-isolation rules the suite enforces), ADR-053 (the dual-registry publishing this surface gate
protects: the packages whose consumers a breaking change reaches),
[ADR-014](014-cqrs-decorator-pipeline.md) and
[ADR-055](055-repository-and-specification-contract.md) (the decorator pipeline and repository contract
whose mechanical token pass-through the trailing-`CancellationToken` rule exists to keep possible),
ADR-058 (the runtime conformance suites, the behavioral counterpart this record deliberately scopes
itself against).
