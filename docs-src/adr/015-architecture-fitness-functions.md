# ADR-015: Architecture Invariants Enforced as Fitness Functions

## Status
Accepted. Revised 2026-08-18 (two new rule families, namespace dependency cycles and trailing
`CancellationToken` declarations, plus a **third enforcement layer**: a compile-time public-API surface gate
with committed baselines. The "in two layers" framing in the Decision below is superseded; see the Revision
(2026-08-18) at the end). Revised again the same day for the Section B wave: two further rule families join
the library, a `.proto` wire-contract gate and an idempotency-intent gate, and the counts move to **104 test
methods across 36 bases**, superseding the 102/34 figure the first revision recorded. See the second section,
Revision (2026-08-18): Section B rule families. Revised 2026-08-18 against the released framework v1.154.0:
MMCA.Common's own build then executed **99** of the 104 methods and the public-API baselines then held **5,150
declarations**. Revised 2026-08-23: the method and base counts moved again and are no longer restated in this
record's live text, since `MMCA.Common/FACTS.md` owns them and is drift-gated in CI; the Decision's
`--minimum-expected-tests` figure is corrected to the floor CI actually applies. See Revision (2026-08-23) at
the end. Revised 2026-09-01: the public-API gate's file, declaration and coverage figures are corrected in
place (sixteen baseline pairs, one per published package except `MMCA.Common.UI.Maui`, with the package count
left to `MMCA.Common/FACTS.md`). See Revision (2026-09-01) at the end. Revised 2026-09-03: the one accepted
namespace cycle changed shape (its middle node is `Messaging`, not the dissolved `Settings` folder), the
shared rule library and MMCA.Common's own subclasses moved into feature folders, and the unshipped-baseline
declaration figure is re-counted. See Revision (2026-09-03) at the end. Revised 2026-09-09:
[ADR-115](115-strongly-typed-identifiers-opt-in.md) adds a rule family
(`StronglyTypedIdsAreReadonlyRecordStructs`, exposed as `StronglyTypedIdTestsBase`, subclassed by MMCA.Common,
MMCA.ADC and MMCA.Store but not MMCA.Helpdesk, and vacuously satisfied where it runs). Revised 2026-09-11: the
method, base and executed counts that entry restated are removed from this record's live text, because
[FACTS.md](https://github.com/ivanball/MMCA.Common/blob/main/FACTS.md) owns them (`FACTS.md`), is generated
from source by `FactsGenerator` and is drift-gated in CI, so a figure transcribed here goes stale between
audits while the generated one cannot. What this record states instead is the structure the figures describe:
one shared rule library of abstract `*TestsBase` classes, subclassed per repo. See Revision (2026-09-11) at
the end. Revised 2026-09-19: the public API gate covers two more projects than this record said, so the
baseline file count, the header-only list and the unshipped declaration figure are corrected in the live text
(eighteen baseline pairs then, twenty-one by 2026-10-01, still one per published package except
`MMCA.Common.UI.Maui`). See Revision (2026-09-19) at the end. Revised 2026-10-01 (RS0026 / RS0027 move from
off to error, with each already-shipped overload pair suppressed at its own declaration; see Revision below).
Revised 2026-10-06: the ADR-115 rule runs in three of the four repos rather than every repo, the idempotency
gate is exercised by MMCA.Common's own controllers, and the baseline and proto fixture figures are re-counted.
See Revision (2026-10-06) at the end. Revised 2026-10-07: MMCA.Common runs a second architecture map,
`FrameworkModuleArchitectureMap`, over its own aggregates, and the shipped baselines are re-counted against
v1.233.0. Revised 2026-10-21: two rule families joined the library since v1.233.0 (Liskov substitutability,
`SubstitutabilityTestsBase`, and a two-way `PRIVACY.md` inventory gate, `PiiInventoryTestsBase`) and
`PiiConventionTestsBase` gained the reverse erasure checks; the shipped public API baselines are re-counted
against v1.250.0 (8,434 declarations, every unshipped file header-only). Revised 2026-10-24: the cloud vendor
boundary joins the gates as a build target plus an architecture rule pair
([ADR-134](134-cloud-neutral-core-vendor-adapters.md)). See Revision (2026-10-24) at the end. Revised
2026-10-25: the type-level cloud vendor rule's Azure and AWS roots lost the trailing dot that let it pass
vacuously, and both vendor lists now cover Google. See Revision (2026-10-25) at the end. Revised 2026-10-26:
the Decision now names the language-model isolation pair (`EnforceAiLayerBoundary` plus
`AiDependencyIsolationTestsBase`, subclassed in all four repos) as an enforced invariant, the public API gate
covers 25 projects with 8,561 shipped declarations, the unshipped files hold 64 new declarations and 9
removals because no promotion has run at the v1.257.0 to v1.261.0 tags, and the cloud vendor target's match
list is refreshed. See Revision (2026-10-26) at the end. Revised 2026-10-28: the release roll-over ran at
v1.264.0, so every unshipped file is header-only again and the 25 shipped baselines hold 8,662 declarations
(the `MMCA.Common.Gcp` surface now shipped). See Revision (2026-10-28) at the end. Revised 2026-11-23: the
whole-solution test floor is per framework (`--minimum-expected-tests 11250` on each of the `net10.0` and
`net11.0` legs, replacing the single 2000 floor), the public API gate covers 29 projects with 11,665 shipped
declarations, the cloud vendor build target names `MMCA.Common.Azure.Startup` as a fifth adapter, and the
build layer's further per-package boundary targets are recorded. Amended 2026-11-24 (MMCA.Common 1.318.0): the
runtime layer no longer runs on NetArchTest. The `MMCA.Common.Testing.Architecture` package carries its own
rule engine over `System.Reflection.Metadata` (entry point `ArchitectureTypes`, result
`ArchitectureRuleResult`) with the same verdicts, and the IL-reading rules read method bodies through the same
engine instead of Mono.Cecil. "Via NetArchTest" in the Decision and "the NetArchTest suite" in the Rationale
are superseded. See Amendment (2026-11-24) at the end. Revised 2026-12-05 (MMCA.Common v1.335.0): four shipped
bases tighten (the domain-event-handler save walk enters framework helpers, raw-queryable exemptions are
repo-relative paths, the error catalog reads module API and Infrastructure assemblies, the cryptography rule
scans module layers and fails a stale entry), and the hub exemption names the full type. See Revision
(2026-12-05) at the end. Revised 2026-12-06: the Decision names four enforcement layers in place (the
framework build guard, the consumer build guard in `MMCA.Common.Shared.targets`, the runtime suite on the
package's own `ArchitectureTypes` engine, and the public API gate) instead of "two layers" plus addenda; the
ADR-115 rule and `SubstitutabilityTestsBase` run in all four repos, Helpdesk included, superseding "not
MMCA.Helpdesk" (2026-09-09) and "three of the four repos" (2026-10-06); `WebAssetsRestoreTestsBase` joins the
library and the error catalog treats a `RequireUserId` code as shared (v1.336.0). See Revision (2026-12-06) at
the end. Amended 2026-12-07 (MMCA.Common 1.339.0): the gRPC contract gate checks for breaking changes against
the PUBLISHED contract (the `.proto` files at the merge base, read through git) as well as the frozen
snapshot, with deliberate removals named in `AcceptedBreakingChanges`, and a new `ServiceCallCycleTestsBase`
fails on a cycle in the synchronous service call graph unless it is allowed with a reason. See Amendment
(2026-12-07, MMCA.Common 1.339.0) at the end. Revised 2026-12-08: `build-and-test` is one of twelve required
merge gates on MMCA.Common `main`, not eight as the 2026-08-18 entry counts. See Revision (2026-12-08) at the
end. Revised 2026-12-18: `build-and-test` is one of thirteen required merge gates, `coverage-risk`
([ADR-147](147-test-gaps-risk-ratchets-and-traceability.md)) being the thirteenth; four shipped additions to
the rule library are recorded (source-file length, entity read scope, request authorization and reserved
log-template names), and the shipped public API baselines are re-counted at v1.346.0. See Revision
(2026-12-18) at the end. Revised 2026-12-24 (MMCA.Common v1.353.0): a declared scope provider must also be
registered, and two opt-in bases cover hand-written loads of scoped entities and a complete architecture map;
see Revision (2026-12-24). The Rationale and Related name the MassTransit ban of ADR-118 instead of the
retired v8 pin. Revised 2026-12-26 (MMCA.Common v1.359.0): a project that switches the layer guard off must be listed
with a reason; see Revision (2026-12-26). Revised 2026-12-28 (MMCA.Common v1.359.0): two bases compare host settings
with each other and with the migrations; see Revision (2026-12-28). Revised 2027-01-01: the Context names the
MassTransit ban instead of the retired v8 pin, the Trade-offs say which shared rules run code, what
the gRPC and HTTP resilience gates check and where Common-only checks live, and the map completeness base
and the idempotency gate are recorded with their current reach.

## Context
The codebase rests on invariants that are easy to state and easy to erode by accident: clean-
architecture layer flow (Domain depends on nothing above it), module isolation (no module reaches into
another's internals), transport staying at the edge (no MassTransit / gRPC / Protobuf in Domain /
Application / Shared, ADR-006/007/008), every integration event declaring a `SchemaVersion`
(ADR-010), every outbound client wiring resilience (ADR-009), and the MassTransit ban
([ADR-118](118-message-transport-library-policy.md)).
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
   (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets`), the
   core transport guard, the language-model guard, the cloud vendor guard
   and seven per-package guards.
2. **Consumer compile-time guard.** `MMCA.Common.Shared.targets`, shipped in the Shared package's
   `buildTransitive/`, applies the layer rules to every `{App}.{Module}.{Layer}` consumer project
   through its `MmcaEnforceConsumerLayerBoundaries` target
   (`MMCA.Common/Source/Build/MMCA.Common.Shared.targets`; `MMCA.Common/AGENTS.md`).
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
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/ArchitectureTypes.cs`), over the
   compiled assemblies (see the Amendment (2026-11-24) at the end).
4. **Public API surface gate.** Every packable `Source/` project except `MMCA.Common.UI.Maui` runs
   `Microsoft.CodeAnalysis.PublicApiAnalyzers` against committed `PublicAPI.Shipped.txt` /
   `PublicAPI.Unshipped.txt` baselines, so widening or breaking a package's public surface fails the
   build until the baseline diff is committed (`MMCA.Common/Directory.Build.props`; see the
   Revision (2026-08-18) at the end).

The language-model boundary is held by one pair across the build and runtime layers. The
`EnforceAiLayerBoundary` target (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets`) fails the build when `MMCA.Common.AI` or an `MMCA.Common.AI.*` adapter references
Domain, Application, Infrastructure, API, Grpc or UI. `AiDependencyIsolationTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/AiDependencyIsolationTestsBase.cs`)
holds the other direction with two facts: language-model SDKs stay at the model boundary and
the governed package stays behind Infrastructure. All four repos subclass it:
MMCA.Common (`Tests/Architecture/MMCA.Common.Architecture.Tests/Layering/AiDependencyIsolationTests.cs`),
MMCA.ADC (`Tests/Architecture/MMCA.ADC.Architecture.Tests/Layering/AiDependencyIsolationTests.cs`),
MMCA.Store (`Tests/Architecture/MMCA.Store.Architecture.Tests/Layering/AiDependencyIsolationTests.cs`)
and MMCA.Helpdesk (`Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`). The
boundary itself is recorded in [ADR-120](120-governed-chat-client-boundary.md).

These tests run inside the normal `dotnet test` / CI tier, so a violated invariant fails CI like any
other test (the whole-solution run that carries them runs once per target framework, the
`build-and-test-tfm` matrix over `net10.0` and `net11.0` (`.github/workflows/ci.yml`, matrix), and
each leg is additionally floored at `--minimum-expected-tests 11250`, so a discovery or filter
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
- Almost all rules in the shared library assert **structure / registration**, not runtime behavior. The
  exceptions include `PiiConventionTestsBase`, which runs `Anonymize()` on a sample of each
  anonymizable entity and compares the property values before and after, and `DesignTimeFactoryHostSettingsTestsBase`, which runs
  each design-time factory and reads the model it builds. The ADR-009 gates are separate tests in
  MMCA.Common. For the gRPC client path, `ResilienceHandlerTests` in `MMCA.Common.Grpc.Tests` asserts the
  configured timeout, retry and breaker values and which failures the retry and the breaker act on. For the
  service-defaults HTTP pipeline, `ServiceDefaultsRetryTests` in `MMCA.Common.Aspire.Tests` runs the retry
  predicate. Whether the configured values are the right ones stays a review concern.
- Some rules are necessarily reflection / convention based (naming, namespace shape) and can be
  brittle; keeping them in the shared library means a fix propagates everywhere in one change.
- A consumer must implement `IArchitectureMap` and subclass the bases to get the gating (opt-in wiring),
  even though the framework ships the rules. Common-only checks that cannot generalize are direct
  tests in `MMCA.Common.Architecture.Tests`, for example `FrameworkSanityTests`, `PasskeysIsolationTests`
  and `FrameworkMeterExportTests`.

## Revision (2026-08-18)
Two new rule families joined the shared library, and a **third enforcement layer** joined the two the
Decision above describes. The counts in `MMCA.Common/FACTS.md` move with them: **102 test methods
across 34 abstract `*TestsBase` classes**, of which MMCA.Common's own build executes **87**
(`FACTS.md`). Those are method counts derived lexically by `FactsGenerator`
(`MMCA.Common/build/facts/FactsGenerator.cs`), so a `[Theory]` counts once
regardless of how many data rows it runs: they are not test-case counts.

**Both new families are required merge gates, not advisory.** They live in
`Tests/Architecture/MMCA.Common.Architecture.Tests`, which is inside `MMCA.Common.slnx` and
therefore runs in the `build-and-test` job (`.github/workflows/ci.yml`, whole-solution test step), and the public API gate fails that same job's build step (`ci.yml`);
`build-and-test` is one of the eight required
gates on `main` (`CONTRIBUTING.md`). One caveat: a docs-only PR skips restore, build and test by
path filter (`ci.yml`) while still reporting green, so none of this fires on a
documentation change.

### `ArchitectureRules.Cycles`: namespace dependency cycles
`NamespacesHaveNoDependencyCycles(map, allowedCycleNamespaces)`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Layering/ArchitectureRules.Cycles.cs`)
builds a namespace graph for **every** layer in the map (so all seven for MMCA.Common) and
reports each strongly connected component in it. Nodes are the layer's root namespace plus one segment
beneath it and edges never cross assemblies. Components are found by mutual
reachability over a boolean transitive closure rather than by Tarjan or Kosaraju, with
a breadth-first search picking the shortest path to display. Edges are the type **signature
surface**: base types, implemented interfaces, field and property types, method return and parameter
types (declared members, public and non-public), and attribute types, with generic arguments and
array/by-ref/pointer element types recursively expanded. Types outside the layer's root namespace are ignored.

The exemption hook is checked against the **whole strongly connected component, not a single namespace
and not merely the displayed path**: `component.TrueForAll(allowed.Contains)` so an allowance can never hide a new cycle that merely touches an accepted namespace, and a
fourth namespace joining an accepted tangle still fails. Consumers subclass `NamespaceCycleTestsBase`
(`Bases/Layering/NamespaceCycleTestsBase.cs`, test) and override `AllowedCycleNamespaces`. Note that
the XML doc on both the rule and the base (`NamespaceCycleTestsBase.cs`) describes the
check in terms of the cycle's *path*; the code is the stricter whole-component test above, and the code
is what runs.

MMCA.Common has exactly one accepted tangle, inside `MMCA.Common.Infrastructure`:
`root -> Messaging -> Persistence -> root`
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Layering/NamespaceCycleTests.cs`),
and the subclass justifies it **per edge** rather than as a blanket allowance: the
composition root binds the buses and their settings, the buses **are** the outbox transport
(`InProcessEventBus` and `BrokerEventBus` enqueue `OutboxMessage` rows and wake the `OutboxProcessor`
through `IOutboxSignal`, so splitting the two would put half of one delivery guarantee on each side of
a package boundary), and the `EntityTypeConfiguration*` shims carry the `[UseDataSource]` /
`[UseDatabase]` marker attributes that live in the root namespace precisely because consumers annotate
their own configurations with them. All three namespaces ship in one assembly and one package, so none
is independently extractable and the tangle costs nothing the layer rules were protecting. The middle
node changed with the 2026-09 feature-by-folder reorganization and the subclass records the change
itself: the `Settings` folder dissolved into the features it configured, and the tenancy
validator that carried the old `Settings -> Persistence` edge now lives in `Persistence/Tenancy`.

**The rule is a signature-level statement and says so.** The testing package carries no IL or Roslyn
dependency, so this is pure reflection: a reference that exists only inside a method body (a local, a
constructor call, a static call) is invisible to it, and compiler-generated closure and iterator types
are skipped deliberately so the result stays signature-level rather than half-body. A clean
report therefore means no structural cycle, never zero coupling. That is the same honest limitation
the Trade-offs above already record for the reflection-based rules, stated at the rule this time.

### `ArchitectureRules.CancellationTokens`: trailing cancellation tokens
`AsyncMethodsDeclareTrailingCancellationToken(map, exemptMethods)`
(`.../Rules/Cqrs/ArchitectureRules.CancellationTokens.cs`) requires every method returning `Task`,
`Task<T>`, `ValueTask` or `ValueTask<T>`, **declared** (not inherited) as a public member of a
publicly-visible type in an `Application` or `Infrastructure` assembly, to take a `CancellationToken`
as its last parameter named exactly `cancellationToken` (layer scope, awaitable
check, trailing check, with distinct diagnostics for a misnamed versus a
mispositioned parameter). Members are bound `Public | Instance | Static | DeclaredOnly`, so public **static** methods are in scope and inherited members are not. A method with no
parameters is not excused: the token would simply be its only parameter.

The stated reason is mechanical pass-through rather than tidiness: a uniform trailing position and
name is what lets the ADR-014 decorator pipeline, the ADR-055 repositories and the generated clients
forward a linked token without special-casing each call, and an async method that cannot be cancelled
leaves work running against the database after its caller is gone, which is exactly what the
new Timeout decorator's budget and a stopping host both produce.

Exemptions come in two kinds. **Automatic** ones cover signatures the repository does not own: `Dispose` /
`DisposeAsync`, compiler-generated and special-name members (property accessors, operators, event accessors),
members of delegate types, an override of a base method declared outside the map's assemblies, and an implicit
implementation of an interface method declared outside them (`IHostedService.StartAsync`, `IHealthCheck`,
framework middleware). **Declared** ones go through
`CancellationTokenConventionTestsBase.CancellationTokenExemptMethods` in `"TypeName.MethodName"` form, which
the rule documents as being for cases where adding the parameter would break a shipped public API, with the
reason recorded beside the entry (and the base's own wording at
`Bases/Cqrs/CancellationTokenConventionTestsBase.cs`).

The suite found exactly two real violations, both on `NotificationHub`, and the base exempts them
itself: its `FrameworkExemptMethods` (`Bases/Cqrs/CancellationTokenConventionTestsBase.cs`) is
merged with each subclass's `CancellationTokenExemptMethods`, so every consumer
inherits both entries. They are the interesting case because the
exemption is not a waiver. A SignalR hub method signature **is** the client-visible RPC contract, bound
by name and argument list by the dispatcher, and every shipped consumer's client already invokes
`JoinChannelAsync` / `LeaveChannelAsync` (the two exemption entries) with one argument, so
adding a parameter would break the wire contract. The work was made cancellable anyway: both methods pass `Context.ConnectionAborted` straight
into their group calls, so the token is there, just not through a parameter reflection can see. The
exemption records a genuine blind spot in the rule rather than an accepted defect.

### A third enforcement layer: the public API surface gate
This is the structural change to the Decision above, which framed enforcement as two layers (an MSBuild
project-reference guard and a NetArchTest suite). The gate is neither: it is a **compile-time analyzer
with a committed baseline**, `Microsoft.CodeAnalysis.PublicApiAnalyzers` 5.6.0
(`MMCA.Common/Directory.Packages.props`), applied to every `Source` project through one
`Directory.Build.props` ItemGroup rather than per csproj, with `PublicAPI.Shipped.txt` and
`PublicAPI.Unshipped.txt` added as `AdditionalFiles`. Eighteen projects carry the pair, one
for every published package except the single exclusion below.
**`MMCA.Common.UI.Maui` is deliberately excluded** and the condition says why: it lives
outside `MMCA.Common.slnx` and builds only on the windows `build-maui` job across four MAUI TFMs
(ADR-042), "so its baseline could neither be bootstrapped nor kept honest from the normal build".

The gate is exactly two rules: **RS0016** fails the build on a public member absent from
`PublicAPI.Shipped.txt` and **RS0017** on a declared member that disappeared
(`Directory.Build.props`, intent stated and `.editorconfig`). Neither is
explicitly set to `error`: both are left at the repository's global analyzer-error default
(`dotnet_analyzer_diagnostic.severity = error`, `.editorconfig`, plus `TreatWarningsAsErrors`, `Directory.Build.props`), so they are errors by inheritance rather than by their own entry.
Widening or breaking a package's shipped surface therefore becomes a reviewable diff in a text file
instead of something a consumer discovers after the release.

The shipped baselines hold **5,034 declarations** across the eighteen files (5,052 non-empty lines, each
file opening with a `#nullable enable` header; four of them, `MMCA.Common.AI`, `MMCA.Common.Gateway`,
`MMCA.Common.Testing.Aspire` and the `MMCA.Common` metapackage, hold the header alone). The
`PublicAPI.Unshipped.txt` files are no longer header-only
stubs: seventeen of the eighteen now carry **2,710 declarations** of surface added since their shipped
baseline was last written (2,728 non-empty lines), the one exception being the `MMCA.Common`
metapackage. **What is baselined is the surface as of this branch**, which is whichever release
`MMCA.Common/FACTS.md` currently names (v1.154.0 when this revision was first written; the figures
above were re-counted on 2026-09-19), so they cover the Section A additions this
revision described plus every wave that followed, not a frozen picture of one release. The
start version is no longer uncited: the gate shipped in v1.153.0, whose changelog entry names
`Microsoft.CodeAnalysis.PublicApiAnalyzers` on every in-slnx Source project with committed baselines as
one of three new build gates (`MMCA.Common/CHANGELOG.md`, the analyzer named, under the v1.153.0 heading). The discipline therefore begins with
v1.153.0 rather than applying retroactively.

Three rules from the same analyzer are off, each with the reason recorded rather than silently
suppressed (`.editorconfig`): **RS0026 / RS0027** (no multiple public overloads with optional
parameters) because the surface being baselined already ships those pairs, mostly the repository read
and query methods, so obeying the rule now would mean a breaking signature change on every consumer
("off rather than silently baselined as a lie"); and **RS0041** (no oblivious reference types in public
members) because every hit is inside Razor generated code that is not nullable-annotated and is not
ours to annotate. RS0041 additionally sits in the global `NoWarn` (`Directory.Build.props`), and
the duplication is load-bearing rather than sloppy: a `dotnet_diagnostic` severity does not reach
generated code, so the `.editorconfig` entry alone would not suppress it. RS0051-RS0056, the
internal-API analog over `InternalAPI.Shipped.txt`, are off too (`.editorconfig`): only the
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
  `ValueTask<T>` qualify (`ArchitectureRules.CancellationTokens.cs`), so an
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

**The counts in the preceding revision are superseded.** `MMCA.Common/FACTS.md` read, on the date of
this entry, 104 test methods across 36 abstract `*TestsBase` classes, of which MMCA.Common's own build
executed 99 (`FACTS.md`), where the entry above recorded 102 across 34 with 87 executed (both are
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
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.Protos.cs`)
parses a
repository's `.proto` files and compares them against a frozen list. What is pinned is exactly the
wire: the `package`; every service rpc with its name, request and response types and **both** streaming
flags; every message field with its name, declared type, label and **number**; every enum value with its number; and nested types under their qualified
name. A `oneof` is transparent, its members pinned as ordinary fields.

What is **deliberately not pinned** is `syntax`, `import` and every `option`, `csharp_namespace`
included. The line is drawn at "would a deployed peer notice": a reordered import or a
changed file-level option produces the same bytes on the wire, and pinning them would turn a formatting
change into a red build. Consumers subclass `ProtoContractTestsBase`
(`.../Bases/Contracts/ProtoContractTestsBase.cs`), supplying `SolutionFileName`, `ProtoFiles` and
`FrozenProtoContracts`, with one `[Fact]` as the whole body.

**MMCA.Common ships no `.proto` of its own and does not subclass the base.** The only proto files in
the repository are a matched fixture pair,
`Tests/Architecture/MMCA.Common.Architecture.Tests/TestData/fitness-catalog.proto` and its deliberately
drifted twin, driven through the rule by five `[Fact]`s in `ProtoContractFitnessTests`
(`.../Contracts/ProtoContractFitnessTests.cs`, the fixture pair, the cases). A clean fixture proves the
parser accepts a real contract and a drifted one proves the rule actually fails, a missing path fails
loudly rather than pinning an empty contract, and one case asserts the unpinned `syntax`,
`import` and `option` lines really are ignored, which is the only way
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
v1.160.0, `FACTS.md`) it reads **110 test methods across 38 abstract `*TestsBase` classes**
(`FACTS.md`), of which MMCA.Common's own build executes **129** (`FACTS.md`), where the first
revision recorded 102 across 34 with 87 executed and the Section B entry recorded 104 across 36 with 99
executed. Read `FACTS.md`, not this paragraph, for the current values.

**The "N of M executed" framing in the Section B cost list no longer parses, and that is the honest
correction, not a rounding.** The executed figure now exceeds the shipped method count because it
counts the methods of the bases MMCA.Common subclasses **plus** its Common-only direct tests
(`FrameworkSanityTests`, `SpecificationFitnessTests`), which `FACTS.md` says in its own parenthetical.
So "the framework executes 99 of 104" cannot be restated as "129 of 110": the two numbers are no longer
a subset and its container. The gap that bullet was pointing at, consumer-facing families whose subject
lives in another repository, is unchanged and still real (the proto rule runs against fixtures, the
idempotency rule needs a consumer's controllers); it simply cannot be measured by subtracting one
`FACTS.md` line from the other any more.

**The Decision's test-count floor was wrong and is corrected in place.** The architecture tests have no
floor of their own: they run inside the whole-solution step of `build-and-test`, which is floored at
`--minimum-expected-tests 2000` against a suite of roughly 2,254 (`.github/workflows/ci.yml`; the floor value is live, while the suite size is the step comment's own estimate and is not
verifiable from a static read).
The value 1 belongs to a different job entirely, the `ui-e2e` matrix, which runs the out-of-slnx
`MMCA.Common.UI.E2E.Tests` project by path (`ci.yml`). The correction makes the guard weaker than
the Decision claimed in one specific way worth naming: a floor of 2,000 over a 2,254-test suite would
not notice the architecture suite disappearing on its own, only a collapse of the whole run. A
per-project floor is only available to a job that runs one project by path, which is what the `ui-e2e`
job does and the solution-wide run cannot.

The code references in this ADR were re-checked against the source.

## Revision (2026-09-01): the public API gate's real coverage, and re-anchored citations
No rule family joined or left the library in this entry and no decision changed. It corrects the public-API
figures the first 2026-08-18 revision recorded, which had gone stale as the framework grew.

**The gate is wider than this record said, and the coverage ratio is retired rather than updated.**
Sixteen `Source` projects carry the `PublicAPI.Shipped.txt` / `PublicAPI.Unshipped.txt` pair, one for
every published package except `MMCA.Common.UI.Maui`, where the first revision counted fourteen
projects and described the gate as covering "14 of the 15 packages". The package count is no longer
restated in this record at all: `MMCA.Common/FACTS.md` owns the package list and is generated and
drift-gated in CI, and a transcribed "N of M" here is precisely the figure that went stale. What this
record states instead is the shape of the coverage, which the MSBuild condition itself guarantees:
every `Source` project except the one the condition names by hand
(`MMCA.Common/Directory.Build.props`).

**The declaration figures were re-counted and the unshipped files are no longer empty.** The shipped
baselines hold 5,034 declarations across 5,050 non-empty lines, where the first revision recorded 5,150
across 5,164 for fourteen files, and the `PublicAPI.Unshipped.txt` files, described in that revision as
holding the `#nullable enable` header and nothing else, now carry 1,457 declarations between fourteen
of the sixteen. That is the gate working, not a backlog: surface added since a baseline was last
written has to be declared somewhere for the build to stay green, and the unshipped file is where it
lands. Both figures are a reading of one branch on one date and will move with the next wave, which is
why the sentence around them points at `FACTS.md` for the release they describe.

The code references in this ADR were re-checked against the source.

## Revision (2026-09-03): the accepted cycle's middle node, the feature-folder move, re-anchored citations
No rule family joined or left the library in this entry and no decision changed. One accepted allowance
changed shape, and the files that hold the rules and the tests moved.

**The one accepted namespace cycle now runs through `Messaging`, not `Settings`.** The tangle inside
`MMCA.Common.Infrastructure` is `root -> Messaging -> Persistence -> root`
(`.../Layering/NamespaceCycleTests.cs`), and the middle edge's justification changed with it: the
buses **are** the outbox transport (`InProcessEventBus` and `BrokerEventBus` enqueue `OutboxMessage`
rows and wake the `OutboxProcessor` through `IOutboxSignal`), where the old `Settings -> Persistence`
edge rested on `TenancySettingsValidator` taking an optional `IDataSourceResolver`. The `Settings`
folder dissolved into the features it configured and the tenancy validator now lives in
`Persistence/Tenancy`, which the subclass records in its own XML doc. The shape of the
allowance is unchanged: still exactly one accepted component, still checked against the whole strongly
connected component rather than a path, so a fourth namespace joining it still fails. The Section A
passage is rewritten in place rather than kept dated, because it describes a live allowance rather than
a reading taken on a date.

**The rules and the tests moved into feature folders, and no rule body moved with them.** The shared library
now groups its rules and bases by concern: `Rules/Layering/ArchitectureRules.Cycles.cs`,
`Rules/Cqrs/ArchitectureRules.CancellationTokens.cs`, `Rules/Contracts/ArchitectureRules.Protos.cs`,
`Bases/Layering/NamespaceCycleTestsBase.cs`, `Bases/Cqrs/CancellationTokenConventionTestsBase.cs` and
`Bases/Contracts/ProtoContractTestsBase.cs`. MMCA.Common's own subclasses follow the same split
(`Layering/NamespaceCycleTests.cs`, `Cqrs/CancellationTokenConventionTests.cs`,
`Contracts/ProtoContractFitnessTests.cs`, with `FrameworkSanityTests` under `Governance/` and
`SpecificationFitnessTests` under `Domain/`). Only the directory segment of each citation changed.

**The unshipped declaration figure was re-counted; the shipped one had not moved.** The
`PublicAPI.Unshipped.txt` files hold **1,486 declarations** across 1,502 non-empty lines, where the
2026-09-01 entry read 1,457, and still exactly fourteen of the sixteen carry content (the two
header-only exceptions are still `MMCA.Common.UI.Web` and the `MMCA.Common` metapackage). The shipped
baselines are unchanged at 5,034 across 5,050 non-empty lines. That the unshipped side grows between
audits while the shipped side holds is the gate behaving as designed: surface added since a baseline
was last written lands in the unshipped file and stays there until a release rolls it over.

The two exempted hub methods are entered as `JoinChannelAsync` and `LeaveChannelAsync`, which is the form the
rule matches, so the Section A passage uses those names rather than the shorter ones the surrounding XML doc
prose uses.

The code references in this ADR were re-checked against the source.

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
why the executed figure is not a subset of the shipped method count (`FACTS.md`). The
ADR-115 rule family the 2026-09-09 entry added is unchanged and still vacuously satisfied everywhere.
The dated figures inside the earlier revisions stay as they are, under the convention this record has
used since 2026-09-01.

The code references in this ADR were re-checked against the source.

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
[FACTS.md](https://github.com/ivanball/MMCA.Common/blob/main/FACTS.md) (`FACTS.md`) rather than being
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
baseline figures moved with the v1.216.0 release (`MMCA.Common/FACTS.md`), and the citations that
drifted are listed here rather than rewritten inside the earlier entries.

**RS0026 and RS0027 are now errors, not off.** The first 2026-08-18 entry records them as turned off
because the already-shipped overload pairs could not change ("off rather than silently baselined as a
lie"). The reasoning about the shipped pairs still holds, but the mechanism changed: both rules are set
to `error` (`MMCA.Common/.editorconfig`, rationale, intent restated), so a NEW public overload pair with optional parameters fails the build, and each of the
19 shipped members that form those pairs carries a targeted `[SuppressMessage]` with its justification on the
member itself (19 occurrences across 10 `Source` files). The exception is now visible at each
declaration instead of being a repository-wide off switch. RS0041 is the only rule from that block
still off (`.editorconfig`, plus the global `NoWarn` at `Directory.Build.props`), and
RS0051-RS0056 stay off at `.editorconfig`. The "three rules from the same analyzer are off"
sentence in the first 2026-08-18 entry is therefore superseded: one of the three is off today.

**The pair count is twenty-one, and the release rolled every unshipped declaration across.**
`PublicAPI.Shipped.txt` / `PublicAPI.Unshipped.txt` pairs now exist in 21 `Source` projects, the three
new ones being `MMCA.Common.AI.Anthropic`, `MMCA.Common.AI.OpenAI` and `MMCA.Common.AI.Testing`; the
exclusion rule is unchanged (`Directory.Build.props`), so the gate still covers every published
package except `MMCA.Common.UI.Maui`, with the package count left to `FACTS.md`. The shipped
baselines hold **7,881 declarations** across 7,902 non-empty lines, and only the `MMCA.Common`
metapackage's shipped file is header-only (`MMCA.Common.AI`, `MMCA.Common.Gateway` and
`MMCA.Common.Testing.Aspire` now carry content). All 21 `PublicAPI.Unshipped.txt` files hold the
`#nullable enable` header and nothing else. This is the roll-over the 2026-09-03 and 2026-09-19 entries
described, and it supersedes the 5,034 shipped / 2,710 unshipped figures and the eighteen-pair count in
the first 2026-08-18 entry.

**The hub exemptions are keyed by C# name; the wire names are shorter.** The exemption entries are
`NotificationHub.JoinChannelAsync` and `NotificationHub.LeaveChannelAsync`
(`Bases/Cqrs/CancellationTokenConventionTestsBase.cs`), which is the form the rule matches. The names a
client invokes are `JoinChannel` and `LeaveChannel`, set through `[HubMethodName]`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`) and used by the framework's own client
(`Source/Presentation/MMCA.Common.UI/Services/Notifications/NotificationHubService.cs`), which is
what the subclass's XML doc says (`.../Cqrs/CancellationTokenConventionTests.cs`).

**The proto fixtures are three, driven by six cases.** A third fixture,
`TestData/fitness-catalog-commented.proto`, joins the matched pair, and a sixth `[Fact]`,
`BuildProtoContract_SurvivesBlockCommentsInEveryPosition`, drives it
(`.../Contracts/ProtoContractFitnessTests.cs`).

The code references in this ADR were re-checked against the source. The docs-only guards on restore, build and
test in `.github/workflows/ci.yml` deliberately leave the FACTS gate just above them unguarded.

## Revision (2026-10-06): the ADR-115 rule's reach, Common's own idempotency gate, re-counted baselines
No rule family joined or left the library in this entry and no decision changed. It corrects four statements,
leaving the earlier entries as written.

- **The ADR-115 rule does not run in every repo.** `StronglyTypedIdTestsBase` is subclassed in
  MMCA.Common (`Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/StronglyTypedIdConventionTests.cs`),
  MMCA.ADC and MMCA.Store (`Tests/Architecture/*/Domain/StronglyTypedIdTests.cs`), and MMCA.Helpdesk
  has no subclass, so the Status clause now says three of the four. Where it runs it still passes
  vacuously (`StronglyTypedIdConventionTests.cs`).
- **The idempotency rule is not consumer-only.** MMCA.Common subclasses the base over its own map
  (`Tests/Architecture/MMCA.Common.Architecture.Tests/Cqrs/IdempotencyConventionTests.cs`) and
  ships concrete controllers with real POST actions, for example
  `Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationsController.cs`
  (`[HttpPost]` plus `[Idempotent]`). The Section B cost bullet and the 2026-08-23 parenthetical that
  say the rule "needs a consumer's controllers" are superseded: of the two Section B families, only the
  proto rule is exercised against fixtures alone in Common's own build.
- **The baselines were re-counted against v1.232.0 (`MMCA.Common/FACTS.md`).** The 21
  `PublicAPI.Shipped.txt` files hold **8,254 declarations** across 8,275 non-empty lines (the
  2026-10-01 entry read 7,881 across 7,902); only the `MMCA.Common` metapackage's shipped file is
  header-only; all 21 `PublicAPI.Unshipped.txt` files still hold the header alone. The first 2026-08-18
  entry's baseline passage (eighteen pairs, 5,034 shipped, 2,710 unshipped, "the surface as of this
  branch") and its "three rules ... are off" paragraph are dated readings, superseded by the 2026-10-01
  entry and this one, even though their wording reads as current.
- **The proto fixtures are four, driven by seven `[Fact]`s.** `TestData/fitness-shapes.proto` joins
  the other three and is driven by `Parser_PinsMembersBehindAnRpcBodyAndInsideOneLineBodies`
  (`.../Contracts/ProtoContractFitnessTests.cs`); the other six cases sit in the same file, with the class and the pinned and drifted fixtures.
- The code references in this ADR were re-checked against the source. `NotificationHub.cs` passes
  `Context.ConnectionAborted`, and the client uses its own constants (`NotificationHubService.cs`).

## Revision (2026-10-07): Common's second architecture map, re-counted baselines, moved anchors
Re-verified against current source. No rule family joined or left the library and no decision changed: the two
enforcement layers plus the public API gate, the `--minimum-expected-tests 2000` floor and the RS rule
severities are as the earlier entries describe. One structural statement in the Decision was incomplete, and
the baselines moved with the v1.233.0 release (`MMCA.Common/FACTS.md`).

1. **MMCA.Common supplies two architecture maps, not one.** Besides `CommonArchitectureMap`
   (`Tests/Architecture/MMCA.Common.Architecture.Tests/CommonArchitectureMap.cs`), it ships
   `FrameworkModuleArchitectureMap`
   (`Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/EntityModel/FrameworkModuleArchitectureMap.cs`),
   which registers the framework's Shared, Domain and Application assemblies as one module named
   `Framework` and keeps Infrastructure a framework layer. Its purpose, per
   its XML doc, is that the module-scoped DDD rules (sealed entities, no public setters, no
   public aggregate constructors, immutable DTOs, commands, queries and domain events) are vacuous
   under `CommonArchitectureMap`, where the same assemblies are framework layers, and actually run
   over the aggregates the framework ships under this map. `ImmutabilityTests`
   (`.../Domain/EntityModel/ImmutabilityTests.cs`) and `EntityConventionTests`
   (`.../Domain/EntityModel/EntityConventionTests.cs`) subclass their bases over it. The Decision's
   "single `IArchitectureMap` implementation" is corrected in place to a primary map per repo plus this
   second one in MMCA.Common.
2. **The shipped baselines hold 8,260 declarations across 8,281 non-empty lines** in the 21
   `PublicAPI.Shipped.txt` files, each carrying exactly one `#nullable enable` header (the 2026-10-06
   entry read 8,254 across 8,275 against v1.232.0). The 21-pair count stands, the `MMCA.Common`
   metapackage's shipped file (`Source/MMCA.Common/PublicAPI.Shipped.txt`) is still the only
   header-only shipped file, and all 21 `PublicAPI.Unshipped.txt` files still hold the header alone.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21): re-counted baselines, moved anchors
Re-verified against current source. No decision changed: the two enforcement layers plus the public API gate,
the `MMCA.Common.UI.Maui` exclusion, the `--minimum-expected-tests 2000` floor (`.github/workflows/ci.yml`,
still as the Decision cites it) and the RS rule severities are as the earlier entries describe. Two rule
families joined the shared library after v1.233.0 and one existing base gained rules (the method and base
counts are `MMCA.Common/FACTS.md`), and the baselines moved with the v1.250.0 release
(`MMCA.Common/FACTS.md`).

1. **The rule library grew by two bases and five rules.** All paths below sit under
   `Source/Hosting/MMCA.Common.Testing.Architecture/`.
   - **Liskov substitutability.** `SubstitutabilityTestsBase` (`Bases/Governance/SubstitutabilityTestsBase.cs`)
     runs `SubstitutableMembersDoNotRefuseTheContract`
     (`Rules/Governance/ArchitectureRules.Substitutability.cs`): no override of a base virtual or
     abstract member, and no interface member implementation, throws `NotSupportedException` or
     `NotImplementedException`, read from IL; a reviewed refusal is listed in `ExcludedMembers`
     (`SubstitutabilityTestsBase.cs`). MMCA.Common
     (`Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Substitutability/CommonSubstitutabilityTests.cs`),
     MMCA.ADC and MMCA.Store subclass it.
   - **Personal-data inventory.** `PiiInventoryTestsBase` (`Bases/Privacy/PiiInventoryTestsBase.cs`)
     holds the `[Pii]` markers and the `PRIVACY.md` inventory table to the same set in both directions:
     `PiiMembersHaveInventoryRows` (`Rules/Governance/ArchitectureRules.PiiInventory.cs`) and
     `PiiInventoryRowsMapToPiiMembers`. MMCA.ADC and MMCA.Store subclass it; MMCA.Common
     exercises it through a fixture subclass
     (`Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Privacy/PiiInventoryTestsBaseTests.cs`).
   - **Reverse erasure checks.** The existing `PiiConventionTestsBase`
     (`Bases/Governance/PiiConventionTestsBase.cs`) now also runs
     `AnonymizableEntitiesAreCoveredBySamples` (`Rules/Governance/ArchitectureRules.Anonymization.cs`)
     and `PropertiesOverwrittenByAnonymizeCarryPii` over its `AnonymizableSamples`
     (`PiiConventionTestsBase.cs`), so whatever `Anonymize()` overwrites must carry `[Pii]`.
2. **The shipped baselines hold 8,434 declarations across 8,455 non-empty lines** in the 21
   `PublicAPI.Shipped.txt` files, each carrying exactly one `#nullable enable` header (four of them,
   `MMCA.Common.Application`, `MMCA.Common.Infrastructure`, `MMCA.Common.Testing.Architecture` and
   `MMCA.Common.API`, open with a UTF-8 byte-order mark before it). The 2026-10-07 entry read 8,260
   across 8,281 against v1.233.0. The 21-pair count stands, the `MMCA.Common` metapackage's shipped
   file (`Source/MMCA.Common/PublicAPI.Shipped.txt`) is still the only header-only shipped file, and
   all 21 `PublicAPI.Unshipped.txt` files still hold the header alone, so no unshipped declarations
   exist today.
3. The code references in this ADR were re-checked against the source. `NotificationHub.cs` passes
   `Context.ConnectionAborted`, to the channel authorizer too.

## Revision (2026-10-24): the cloud vendor boundary gate pair
[ADR-134](134-cloud-neutral-core-vendor-adapters.md) makes the core packages cloud-neutral, and that
boundary is enforced the way the layer boundaries are: once at build time and once in the shared
architecture rule library. No existing rule family changed.

1. **Build layer.** The `EnforceCloudVendorBoundary` target
   (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets`) matches on the package id of
   every `PackageReference` a core project carries: an `Azure.*`, `Microsoft.Azure.*` or `AWSSDK.*`
   prefix, a `MassTransit.Azure*` or `MassTransit.AmazonSQS` transport, or an adapter package, and fails the build with one error for a vendor reference and one for an adapter
   reference.
2. **Architecture layer.** `CloudVendorIsolationTestsBase`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/CloudVendorIsolationTestsBase.cs`)
   adds two facts, `CloudNeutralAssemblies_ShouldNotName_ACloudVendorType` and
   `CloudNeutralAssemblies_ShouldNotReference_ACloudVendorAssembly`, backed by the rules
   `ArchitectureRules.CloudNeutralAssembliesNameNoVendorType` and
   `CloudNeutralAssembliesReferenceNoVendorAssembly` (`MMCA.Common/CHANGELOG.md`). Its exemption
   hook is empty by default (`CloudVendorIsolationTestsBase.cs`).
3. **Two exemptions, both database engines.** `Microsoft.EntityFrameworkCore.Cosmos` in
   MMCA.Common.Infrastructure and `Aspire.Hosting.Azure.CosmosDB` in MMCA.Common.Aspire.Hosting are the
   only exempt references (`MMCA.Common.LayerEnforcement.targets`, rationale);
   the `Microsoft.Azure.Cosmos` namespace the first brings in is allowed in Infrastructure alone.

## Revision (2026-10-25): the type-level vendor rule matches again
Fixed in v1.257.0: `ArchitectureRules.CloudVendorDependencies`, the namespace roots behind
`CloudNeutralAssembliesNameNoVendorType`, listed `Azure.`, `Microsoft.Azure.` and `Amazon.` with a
trailing dot that NetArchTest's namespace-segment matching never matches, so the type rule recorded in
the 2026-10-24 revision passed vacuously for every Azure and AWS type while the assembly rule and the
build target still held (`MMCA.Common/CHANGELOG.md`). The roots are dot-free now
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Layering/ArchitectureRules.CloudVendors.cs`, entries, the reason in the comment), Google is covered on both lists (`Google`, `FirebaseAdmin`, `Grpc.Auth` and `MMCA.Common.Gcp`; the assembly prefixes, which keep their dots because they are plain string prefixes), and a
`CloudVendorRulesTests` fact in each cloud adapter test project (Azure, Aws, Gcp) pins the type rule
(`MMCA.Common/Tests/Hosting/MMCA.Common.Azure.Tests/CloudVendorRulesTests.cs`, `MMCA.Common/Tests/Hosting/MMCA.Common.Aws.Tests/CloudVendorRulesTests.cs`, `MMCA.Common/Tests/Hosting/MMCA.Common.Gcp.Tests/CloudVendorRulesTests.cs`); the Azure and AWS facts
fail with the old entries (`MMCA.Common/CHANGELOG.md`).

## Revision (2026-10-26): the AI isolation pair in the Decision, re-counted baselines, moved anchors
Re-verified against current source. The enforcement layers, the `MMCA.Common.UI.Maui` exclusion, the
`--minimum-expected-tests 2000` floor (`.github/workflows/ci.yml`, as the Decision cites it), the RS rule
severities and both cloud vendor rules are as the earlier entries describe. One enforced invariant was missing
from the Decision, the baselines are re-counted at v1.261.0 (`MMCA.Common/FACTS.md`) and show that the release
roll-over has not run since v1.257.0, and the cloud vendor target matches more than the 2026-10-24 entry
lists.

1. **The Decision now names the language-model isolation pair.** `EnforceAiLayerBoundary`
   (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets`) and
   `AiDependencyIsolationTestsBase` (`Bases/Layering/AiDependencyIsolationTestsBase.cs`) hold the AI packages' boundary in both directions, the same
   build-plus-architecture shape as the layer and cloud vendor gates; the passage is added to the
   Decision in place and the boundary's own record is [ADR-120](120-governed-chat-client-boundary.md).
   All four repos subclass the base: MMCA.Common, MMCA.ADC
   (`Tests/Architecture/MMCA.ADC.Architecture.Tests/Layering/AiDependencyIsolationTests.cs`),
   MMCA.Store (`Tests/Architecture/MMCA.Store.Architecture.Tests/Layering/AiDependencyIsolationTests.cs`)
   and MMCA.Helpdesk (`Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`).
   The second fact had the same defect the 2026-10-25 entry records for the vendor type rule: it
   matched the dotted entry `MMCA.Common.AI.`, which NetArchTest's segment matching never matches, so
   it passed vacuously in every one of those subclasses until v1.261.0 switched it to the undotted
   namespace `MMCA.Common.AI` (`MMCA.Common/CHANGELOG.md`).
2. **The public API gate covers 25 projects.** `PublicAPI.Shipped.txt` / `PublicAPI.Unshipped.txt`
   pairs now exist in 25 `Source` projects, the four additions since the 2026-10-01 count being
   `MMCA.Common.Azure`, `MMCA.Common.Aws`, `MMCA.Common.Gcp` and `MMCA.Common.Testing.Azure`. The
   exclusion is unchanged (`MMCA.Common/Directory.Build.props`), so the gate still covers every
   published package except `MMCA.Common.UI.Maui`, with the package count left to `FACTS.md`.
3. **The shipped baselines hold 8,561 declarations across 8,586 non-empty lines** in the 25
   `PublicAPI.Shipped.txt` files, each carrying exactly one `#nullable enable` header (the 2026-10-21
   entry read 8,434 across 8,455 in 21 files). Two shipped files are header-only: the `MMCA.Common`
   metapackage's (`Source/MMCA.Common/PublicAPI.Shipped.txt`), which has no surface, and
   `Source/Hosting/MMCA.Common.Gcp/PublicAPI.Shipped.txt`, which does: `MMCA.Common.Gcp` shipped in
   v1.257.0 (`MMCA.Common/CHANGELOG.md`) but its surface was never promoted, so it all still sits
   in the unshipped file (item 4).
4. **The unshipped files are no longer all header-only, because the release roll-over has not run
   since v1.257.0.** `MMCA.Common/AGENTS.md` has `build/publicapi/Promote-PublicApi.ps1` move every
   unshipped file into its shipped file in the last commit before each tag, yet the v1.257.0 additions
   (`AddNpgsqlDataSourceConfigurator`, `NativePushPayloads`, the `PostgreSql` provider; `MMCA.Common/CHANGELOG.md`) are still unshipped at
   `Source/Core/MMCA.Common.Infrastructure/PublicAPI.Unshipped.txt`, and only `FACTS.md` changed
   after the v1.261.0 tag. Six of the 25 `PublicAPI.Unshipped.txt` files carry 73 entries: 64 new
   declarations and 9 `*REMOVED*` markers. By file: `MMCA.Common.Gcp` 37 new,
   `MMCA.Common.Infrastructure` 8 new and 5 removals (`ImageSharpImageProcessor`),
   `MMCA.Common.Aws` 12 new, `MMCA.Common.Aspire` 5 new, `MMCA.Common.Testing.Architecture` 2 new and
   2 removals (`Source/Hosting/MMCA.Common.Testing.Architecture/PublicAPI.Unshipped.txt`), and
   `MMCA.Common.Application` 2 removals and nothing new
   (`Source/Core/MMCA.Common.Application/PublicAPI.Unshipped.txt`, `IImageProcessor`). The
   2026-10-21 statement that no unshipped declarations exist is a dated reading.
5. **The cloud vendor target matches more than the 2026-10-24 entry lists.** Besides the `Azure.*`,
   `Microsoft.Azure.*` and `AWSSDK.*` prefixes and the two MassTransit transports, `EnforceCloudVendorBoundary`
   (`MMCA.Common.LayerEnforcement.targets`) fails on a `Google.*` prefix, a `FirebaseAdmin` prefix,
   the exact id `Grpc.Auth`, an `.azure.` segment anywhere in the id and an `.azure` suffix
   and its adapter list names `MMCA.Common.Azure`, `MMCA.Common.Aws`, `MMCA.Common.Gcp` and
   `MMCA.Common.Testing.Azure`. A fourth `CloudVendorRulesTests` pin sits in the
   `MMCA.Common.Testing.Azure.Tests` project
   (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Azure.Tests/CloudVendorRulesTests.cs`), added in v1.258.0
   (`MMCA.Common/CHANGELOG.md`).
6. The code references in this ADR were re-checked against the source. The `ui-e2e` run uses
   `--minimum-expected-tests 1`. In `MMCA.Common/.editorconfig`, RS0026 / RS0027 are both set to `error`,
   RS0041 and RS0051-RS0056 are `none`, and the global `severity = error` still applies. The
   `CloudNeutralAssembliesNameNoVendorType` / `CloudNeutralAssembliesReferenceNoVendorAssembly` rule names are
   recorded in `CHANGELOG.md` under [1.255.0] and the dot-free type-rule fix under [1.257.0]. The
   `AllowedVendorPrefixes` hook of `CloudVendorIsolationTestsBase` is empty by default.

## Revision (2026-10-28): the roll-over ran, re-counted baselines, moved anchors
Re-verified against current source at v1.265.1 (`MMCA.Common/FACTS.md`) plus the two docs commits after the
tag (`28fad5b2`, #629), which is where the `AGENTS.md` reference below is read. The enforcement layers, the 25
baseline pairs, the `MMCA.Common.UI.Maui` exclusion and the `--minimum-expected-tests 2000` floor
(`.github/workflows/ci.yml`) are as the 2026-10-26 entry describes. What moved is the public API baseline
content (the release roll-over the 2026-10-26 entry found missing has since run, so its items 3 and 4 are
dated readings).

1. **Every unshipped file is header-only again.** The roll-over that `MMCA.Common/AGENTS.md`
   prescribes (`build/publicapi/Promote-PublicApi.ps1` in the last commit before each tag) ran in the
   `release: v1.264.0` commit (#620; `MMCA.Common/CHANGELOG.md`). All 25
   `PublicAPI.Unshipped.txt` files now hold only the `#nullable enable` header, with no new
   declarations and no `*REMOVED*` markers, so the item 4 citations of the 2026-10-26 entry
   (`MMCA.Common.Infrastructure` and `MMCA.Common.Testing.Architecture`, `MMCA.Common.Application`) no longer point at content. The two releases since then stay
   that way by a different route: the `v1.265.0` (#625) and `v1.265.1` (#627) squash commits each
   add their one new declaration straight to a `PublicAPI.Shipped.txt` (`MMCA.Common.UI` and
   `MMCA.Common.Testing.E2E`), with no unshipped stage in between.
2. **The shipped baselines hold 8,662 declarations across 8,687 non-empty lines** in the 25
   `PublicAPI.Shipped.txt` files, each carrying exactly one `#nullable enable` header (the 2026-10-26
   entry read 8,561 across 8,586). `MMCA.Common.Gcp` now ships its surface
   (`Source/Hosting/MMCA.Common.Gcp/PublicAPI.Shipped.txt`, 37 declarations after the header), so the
   one header-only shipped file left is the `MMCA.Common` metapackage's
   (`Source/MMCA.Common/PublicAPI.Shipped.txt`), which has no surface.
3. The code references in this ADR were re-checked against the source. The Status block's 2026-09-19 sentence
   said "twenty-one today"; it now reads "twenty-one by 2026-10-01", the audit that sentence was written in
   and the first entry that counts 21, and the current pair count is the 25 in the 2026-10-26 entry.

## Revision (2026-11-23): per-framework test floor, 29 baseline pairs, the fifth cloud adapter
Re-verified against current source at v1.315.0 (`MMCA.Common/FACTS.md`). The two enforcement layers plus the
public API gate, the `MMCA.Common.UI.Maui` exclusion, the RS rule severities, both cloud vendor rules and
their two Cosmos exemptions, and the language-model isolation pair are as the earlier entries describe. What
moved is the CI test floor, the baseline pair count and content, and the cloud adapter list; the build layer
also holds more boundaries than this record named.

1. **The whole-solution test floor is per framework.** `build-and-test-tfm`
   (`MMCA.Common/.github/workflows/ci.yml`) is a matrix over `tfm: [net10.0, net11.0]`, and each leg runs
   `MMCA.Common.slnx` with `--framework` and `--minimum-expected-tests 11250` (rationale in the comment). The
   single `--minimum-expected-tests 2000` floor that the Decision and several earlier entries cite is a dated
   reading; the Decision is corrected in place. The legs, plus `build-and-test-checks` (which carries the
   FACTS gate), are aggregated by the required `build-and-test` job, and a docs-only PR still skips the heavy
   steps through the `changes` job. The architecture test project still runs there (`MMCA.Common.slnx`).
   `release.yml` keeps one combined two-framework run floored at 22500
   (`MMCA.Common/.github/workflows/release.yml`).
2. **The public API gate covers 29 projects.** `PublicAPI.Shipped.txt` / `PublicAPI.Unshipped.txt`
   pairs exist in 29 `Source` projects, the four additions since the 2026-10-26 count being
   `MMCA.Common.Passkeys`, `MMCA.Common.Azure.Startup`, `MMCA.Common.ServiceHost` and
   `MMCA.Common.Mcp`. The exclusion is unchanged (`MMCA.Common/Directory.Build.props`), so the gate
   still covers every published package except `MMCA.Common.UI.Maui`; the package count is
   `MMCA.Common/FACTS.md`.
3. **The shipped baselines hold 11,665 declarations across 11,694 non-empty lines** in the 29
   `PublicAPI.Shipped.txt` files, each carrying one `#nullable enable` header, with no `*REMOVED*`
   markers (the 2026-10-28 entry read 8,662 across 8,687 in 25 files). The `MMCA.Common` metapackage's
   file (`Source/MMCA.Common/PublicAPI.Shipped.txt`) is still the only header-only shipped file, and
   all 29 `PublicAPI.Unshipped.txt` files are header-only.
4. **The cloud vendor build target has a fifth adapter.** `MMCA.Common.Azure.Startup` joins
   `MMCA.Common.Azure`, `MMCA.Common.Aws`, `MMCA.Common.Gcp` and `MMCA.Common.Testing.Azure` both in the
   `_MmcaIsCloudAdapter` property that exempts an adapter from the target
   (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets`) and in the forbidden adapter
   `ProjectReference` list a core project may not carry. The four-adapter list in the
   2026-10-26 entry is a dated reading for the target. The runtime rule's lists still name four
   adapters (namespace roots at
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Layering/ArchitectureRules.CloudVendors.cs`, assembly prefixes) and catch `MMCA.Common.Azure.Startup` only through the
   `MMCA.Common.Azure` entry.
5. **The build layer holds more boundaries than the three this record names.** Besides the layer
   guards (`MMCA.Common.LayerEnforcement.targets`), `EnforceAiLayerBoundary` and `EnforceCloudVendorBoundary`, the same file carries
   `EnforcePasskeysBoundary`, `EnforceUILayerBoundary`, `EnforceUIMauiLayerBoundary`, `EnforceUIWebLayerBoundary`, `EnforceTestingAspireLayerBoundary`,
   `EnforceServiceHostLayerBoundary` and `EnforceAzureStartupBoundary`, all of the
   same shape: a pre-build reference check that fails the build. A consumer-facing counterpart,
   `MMCA.Common/Source/Build/MMCA.Common.Shared.targets`, ships in the `MMCA.Common.Shared` package under
   `buildTransitive/`, so NuGet imports it into every consuming project. Its
   `MmcaEnforceConsumerLayerBoundaries` target fires only under the condition: a
   project not named `MMCA.Common*` whose name ends in `.Shared`, `.Domain`, `.Application`,
   `.Infrastructure`, `.API` or `.UI`, unless it opts out with
   `MmcaLayerEnforcement=false`. Hosts, `.Contracts`, tests and migrations are not
   judged. It is the reference-level mirror of the runtime purity, transport and module
   rules.
6. The code references in this ADR were re-checked against the source. The live method, base and executed
   counts are in `MMCA.Common/FACTS.md`. The `NoWarn` line in `MMCA.Common/Directory.Build.props` is now
   `S8970;RS0041;S3881`. In `MMCA.Common/.editorconfig`, RS0016 / RS0017 inherit the global `severity =
   error`, RS0026 / RS0027 are `error`, and RS0041 and RS0051-RS0056 are `none`.
   `ArchitectureRules.CloudVendors.cs` carries the `Azure`, `Microsoft.Azure`, `Amazon`, `Google`,
   `FirebaseAdmin`, `Grpc.Auth` and `MMCA.Common.Gcp` roots and the dotted assembly prefixes.

## Amendment (2026-11-24): the package's own rule engine
**Decision.** The runtime layer keeps its rules, bases, maps and verdicts, and changes its engine.
`MMCA.Common.Testing.Architecture` no longer depends on NetArchTest.eNhancedEdition or Mono.Cecil; its
only package references are AwesomeAssertions and the xUnit extensibility core
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/MMCA.Common.Testing.Architecture.csproj`).

- **Dependency rules** run on `ArchitectureTypes`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/ArchitectureTypes.cs`), which reads
  each assembly from its file through `System.Reflection.Metadata` without loading it (`InAssembly`). It keeps the fluent shape the rules were written in (`That`, `HaveName`,
  `HaveNameEndingWith`, `HaveAttribute`, `DoNotHaveDependencyOnAny`, `Should` / `ShouldNot` with
  `HaveDependencyOnAny` / `HaveDependencyOnAll`, `GetTypeNames`), and a condition returns an
  `ArchitectureRuleResult` directly (`ArchitectureTypes.cs`; `ArchitectureRuleResult.cs`), whose `FailingTypeNames` spell nested types `Outer+Inner`.
  `ArchitectureAssert.NoViolations(ArchitectureRuleResult, string)` reports it (`ArchitectureAssert.cs`).
- **Dependency names match whole dot-separated segments**, as before: `Azure` covers every namespace
  under it, `MMCA.Common.AI` does not match `MMCA.Common.API`, and an entry ending in a dot matches
  nothing (`ArchitectureTypes.cs`). What counts as a dependency is stated in the engine itself:
  base type, interfaces, attributes, generic constraints, member signatures, locals, and every type a
  method body names, lambda, local-function and async or iterator bodies included.
- **The IL-reading rules** (the clock-read, hard-delete, cascade soft-delete, domain-throw,
  substitutability, error-catalog, read-handler repository and domain-event-handler save rules) read method bodies through the same metadata layer
  (`Metadata/MetadataModule.cs`, `Metadata/IlReader.cs`) instead of Mono.Cecil; the call-graph
  walk runs over `CallGraphIndex` built from those modules (`CallGraphIndex.cs`).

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

MMCA.Common v1.335.0 changes what five shipped bases accept (`MMCA.Common/CHANGELOG.md`, the
consumer fixes in `MMCA.Common/UPGRADING.md` under 1.335.0):

- **The domain-event-handler save walk enters the framework.** `DomainEventHandlerSaveTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/DomainEventHandlerSaveTestsBase.cs`) unions a fixed `FrameworkWalkExclusions` list,
  the two `IEventBus` implementations and `ProcessDomainEventHandlerBase`, with the repo's own `AllowedSavingTypes`, which is empty by default. Every other framework type is walked, so a handler that saves through the internal-command
  scheduler, the audit-trail writer or the inbox store is reported, and a consumer never restates a
  `MMCA.Common` entry.
- **Raw-queryable exemptions are repo-relative paths.** `RawQueryableConventionTestsBase.AllowedFiles`
  entries are paths from `RepoRoot` with forward slashes, so an entry exempts exactly one file
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/RawQueryableConventionTestsBase.cs`); `RepoRoot` is virtual and defaults to the
  directory holding `{RepoToken}.slnx`. An entry that names no scanned file, or a file with
  no raw-queryable use left, fails as stale.
- **The error catalog reads every module layer except UI.** `ErrorCatalogTestsBase` reads codes from
  each module's Domain, Application, Shared, API and Infrastructure assemblies
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/ErrorCatalogTestsBase.cs`), because a controller, an MCP reader or an adapter
  hands its code to a client exactly as a handler does.
- **The cryptography rule scans module layers and fails stale entries.** `CryptographyUsageTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Security/CryptographyUsageTestsBase.cs`) scans only module layers when the map declares
  modules, so a consumer lists its own key-holding types and never the framework's, and an entry that
  names no scanned type fails. The restricted set adds HKDF, KMAC (including the XOF
  variants) and the post-quantum `MLKem`, `MLDsa`, `SlhDsa` and `CompositeMLDsa` families with their
  Cng and OpenSsl variants
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Cryptography.cs`).
  ADC, Store and Helpdesk subclass it
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/Cryptography/CryptographyUsageTests.cs`,
  `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Security/CryptographyUsageTests.cs`,
  `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Security/CryptographyUsageTests.cs`).
- **The hub exemption names the full type.** `CancellationTokenConventionTestsBase.FrameworkExemptMethods`
  lists `MMCA.Common.Infrastructure.Notifications.NotificationHub.JoinChannelAsync` and
  `.LeaveChannelAsync` (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/CancellationTokenConventionTestsBase.cs`), so a consumer type
  that happens to be called `NotificationHub` is checked like any other. The `"TypeName.MethodName"`
  wording in the 2026-08-18 and 2026-10-01 entries describes the consumer-supplied list, which keeps
  that form.

## Revision (2026-12-06): four layers in the Decision, Helpdesk's two subclasses, moved anchors

Re-verified against current source. Since the 2026-12-05 entry the rule library gained one base and one rule,
and the error-catalog rule's verdict changed (both v1.336.0, item 6); v1.338.0 changed only doc comments in
the architecture bases. The rest of what moved is the Decision's framing and two adoption statements.

1. **The Decision names four layers in place.** It used to say "two layers" with a parenthetical
   pointing at a third. It now lists the framework build guard
   (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets`, fourteen targets, the core
   transport guard `EnforceCoreTransportBoundary` among them; it was added after the file the 2026-11-23
   enumeration was anchored against, by the native broker transport change of the same day, which is also what
   moved the later targets), the consumer build guard (`MMCA.Common/Source/Build/MMCA.Common.Shared.targets`;
   `MMCA.Common/AGENTS.md`), the runtime suite, and the public API gate (`MMCA.Common/Directory.Build.props`).
   The Rationale's "Two layers, two speeds" bullet is rewritten to match.
2. **The runtime engine is named in the live text.** The Decision and Rationale now say
   `ArchitectureTypes` (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/ArchitectureTypes.cs`)
   instead of NetArchTest, carrying the Amendment (2026-11-24) into the body; the package references
   only AwesomeAssertions and the xUnit extensibility core (`MMCA.Common.Testing.Architecture.csproj`),
   and no MMCA.Common project, props or targets file references NetArchTest or Mono.Cecil.
3. **The ADR-115 rule runs in all four repos.** MMCA.Helpdesk subclasses `StronglyTypedIdTestsBase`
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`), so
   the Status sentences of 2026-09-09 and 2026-10-06 ("not MMCA.Helpdesk", "three of the four repos")
   no longer describe the code.
4. **`SubstitutabilityTestsBase` has a fourth subclass.** MMCA.Helpdesk subclasses it
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Governance/SubstitutabilityTests.cs`),
   in addition to the MMCA.Common, MMCA.ADC and MMCA.Store subclasses the 2026-10-21 entry lists.
5. **Five bases, not four.** The 2026-12-05 entry changes five shipped bases: the four the
   `[1.335.0]` Breaking (Testing.Architecture) bullet lists (`MMCA.Common/CHANGELOG.md`) plus
   `CancellationTokenConventionTestsBase`, whose `FrameworkExemptMethods`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/CancellationTokenConventionTestsBase.cs`)
   lists `MMCA.Common.Infrastructure.Notifications.NotificationHub.JoinChannelAsync` and
   `.LeaveChannelAsync`, merged with the consumer list. The Status
   sentence's "four shipped bases ... and the hub exemption" counts the same five changes.
6. **v1.336.0 adds a deployment gate and narrows the error catalog's uniqueness check**
   (`MMCA.Common/CHANGELOG.md`). `WebAssetsRestoreTestsBase`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/Deployment/WebAssetsRestoreTestsBase.cs`, fact) runs `ArchitectureRules.LockedBlazorProjectsStateWebAssets`
   (`Rules/Governance/Deployment/ArchitectureRules.WebAssetsRestore.cs`): a Web or
   BlazorWebAssembly project with `.razor` files and a committed `packages.lock.json` must state
   `<RequiresAspNetWebAssets>true</RequiresAspNetWebAssets>`, so a Docker `--locked-mode` restore
   does not fail with NU1004. The error catalog scan reads the code passed to
   `ICurrentUserService.RequireUserId` and treats it as shared by design, so a module's caller refusal
   counts without failing uniqueness (`Rules/Contracts/ArchitectureRules.ErrorCatalog.cs`).
7. The code references in this ADR were re-checked against the source.

## Amendment (2026-12-07, MMCA.Common 1.339.0): gRPC contract evolution and service call cycles
The Revision (2026-08-18): Section B gate compares the live `.proto` files against
`FrozenProtoContracts`, a snapshot the same change regenerates when it edits a contract. On its own
that snapshot cannot tell an addition from a removal: a removed rpc and its regenerated snapshot line
leave the gate green, and only review notices which lines went. Two changes close that, both in
`MMCA.Common.Testing.Architecture`.

1. **Breaking changes are checked against the published contract.** `ProtoContractTestsBase` keeps
   the snapshot fact and the every-proto-is-listed fact, and gains
   `ProtoContracts_ShouldNotBreak_ThePublishedContract`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/ProtoContractTestsBase.cs`).
   It reads the listed `.proto` files through git at the merge base of `HEAD` and the branch the change
   merges into (`ArchitectureRules.BuildPublishedProtoContract`, `.../Rules/Contracts/ArchitectureRules.PublishedProtos.cs`): `origin/<GITHUB_BASE_REF>` in a
   pull-request job, the overridable `PublishedContractRef` (default `origin/main`) elsewhere, and
   `MMCA_PUBLISHED_CONTRACT_REF` over both (`ResolvePublishedContractRef`). Every published
   rpc, field or enum value line that is no longer present fails: a removal, and also a renumber,
   retype or rename, because the published line no longer matches (`FindBreakingProtoChanges`). Additions pass, since a peer built against the published generation never sees them.
   A deliberate removal is named in `AcceptedBreakingChanges` with a written reason
   (`ProtoContractTestsBase.cs`), and a blank reason is itself a violation
   (`ArchitectureRules.PublishedProtos.cs`). The published side cannot be regenerated by the
   change that breaks it, so a removal reaches review as a named entry, not as a missing snapshot line.
   A pull-request job that cannot read the base fails closed, so its checkout needs `fetch-depth: 0`
   (`ProtoContractTestsBase.cs`); outside a pull request the fact skips and names why. This supersedes the Section B statement that the base is "one `[Fact]` as the whole
   body": the base now runs three facts.
2. **A synchronous call cycle between services fails the build.** `ServiceCallCycleTestsBase`
   (`.../Bases/Contracts/ServiceCallCycleTestsBase.cs`) builds the service call graph from source,
   an edge from a service to the owner of every typed gRPC client its host registers: a registration
   is an `Add...Client` method in a `*.Contracts` project that calls `AddTypedGrpcClient`, and a call
   is any `.Add...Client(` invocation in the host project (`ArchitectureRules.BuildServiceCallGraph`, `.../Rules/Contracts/ArchitectureRules.ServiceCalls.cs`). A cycle fails unless
   `AllowedCycles` lists it in canonical form with a reason (`ServiceCallCycleTestsBase.cs`);
   an allowed cycle that no longer exists fails too, so the list only shrinks
   (`ArchitectureRules.ServiceCalls.cs`). A cycle makes the services fail together (a slow
   peer stalls its own callers) and rules out a reciprocal startup wait, which is the coupling
   [ADR-007](007-grpc-extraction.md) and [ADR-008](008-service-extraction-topology.md) extraction is
   meant to remove. The graph rests on the `Add...Client` naming convention, so a typed client
   registered under another name is invisible to it, and a second fact fails when a named host or
   contracts directory is missing (`ServiceCallCycleTestsBase.cs`).

MMCA.Common still ships no `.proto` and hosts no services, so it subclasses neither base; both are
driven by self-tests over temporary repositories
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Contracts/Grpc/PublishedProtoContractTests.cs`, `.../Contracts/Grpc/ServiceCallCycleTests.cs`). Consumers adopt them on the version bump. Recorded
in `MMCA.Common/CHANGELOG.md` and `MMCA.Common/UPGRADING.md` under 1.339.0 (Breaking:
Testing.Architecture).

**What this costs.** The published check reads git history, so a test run that is not a full clone
proves nothing in a pull request (it fails closed there) and skips elsewhere. `AcceptedBreakingChanges`
is a second baseline beside the snapshot, kept after the removal ships as the record of the decision.
The call graph sees registrations, not calls on a request path, so a client registered but never
called still counts as an edge.

## Revision (2026-12-08): the required-gate count, one moved anchor

Re-verified against current source. The four enforcement layers, the rule library and the consumer adoption
the Decision describes are unchanged. One count stated in an earlier dated section no longer holds.

1. **`build-and-test` is one of twelve required gates, not eight.** The Revision (2026-08-18) entry
   counts "the eight required gates on `main`". `MMCA.Common/CONTRIBUTING.md` now reads "The
   twelve required merge gates are:" and still lists `build-and-test` first. The suite
   runs in the `build-and-test-tfm` matrix legs (`MMCA.Common/.github/workflows/ci.yml`), which the required `build-and-test` context aggregates (`ci.yml`), so the
   suite still sits behind a required gate, one step removed. That job placement was already
   corrected by Revision (2026-11-23); this entry supersedes the count. The dated entry stays as
   recorded.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18): four rule-library additions, thirteen required gates, re-counted baselines

Re-verified against current source. The four enforcement layers the Decision describes are unchanged.
The rule library gained three test bases, and one rule that an existing base runs, since v1.339.0. The
required-gate count moved again, and the shipped public API baselines grew.

1. **Four additions to the rule library (v1.340.0 to v1.345.0).** Paths are relative to
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/`.
   - **Source-file length** (v1.340.0). `SourceFileLengthTestsBase`
     (`Bases/Governance/Layout/SourceFileLengthTestsBase.cs`) fails on a hand-written `.cs` file
     under `Source/` longer than `MaxLines`, 400 by default, through
     `ArchitectureRules.SourceFilesStayShort`
     (`Rules/Governance/Layout/ArchitectureRules.SourceFileLength.cs`). A repo may list its existing
     offenders in a baseline file (`BaselinePath`) that only shrinks. All four repos subclass it:
     MMCA.Common, MMCA.ADC and MMCA.Store with a baseline, MMCA.Helpdesk with none.
   - **Entity read scope** (v1.342.0). `EntityReadScopeDeclarationTestsBase`
     (`Bases/Api/EntityReadScopeDeclarationTestsBase.cs`) fails on a concrete controller built on
     `EntityControllerBase` that never says who may read its rows. A controller declares it by
     overriding a read-scope hook, by `[PublicCachedReads]`, by a reviewed entry or, since v1.343.0, by
     an `IEntityScopeProvider` for its entity. A stale reviewed entry fails,
     and so does a scan below the repo's floor. MMCA.ADC, MMCA.Store and MMCA.Helpdesk
     subclass it; MMCA.Common covers the base with fixture self-tests only
     (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Api/EntityReadScopeDeclarationTestsBaseTests.cs`).
   - **Request authorization** (v1.343.0). `RequestAuthorizationDeclarationTestsBase`
     (`Bases/Security/RequestAuthorizationDeclarationTestsBase.cs`) fails on a concrete command or
     query that neither implements `IRequiresPermission` nor carries
     `[AuthorizationNotRequired("reason")]`, or that declares both, with the same stale-entry
     and floor facts. The authorization decorators deny only requests with the
     permission marker, so a request with no declaration runs for any caller a gRPC service, an event
     handler or an internal command admits. All four repos subclass it.
   - **Reserved log-template names** (v1.345.0).
     `ArchitectureRules.LogTemplatesAvoidReservedPropertyNames`
     (`Rules/Observability/ArchitectureRules.LogTemplates.cs`) fails on a `[LoggerMessage]` template
     that uses `{EventId}`, which the logger's own `EventId` overwrites. It runs as a fact of
     `NamingConventionTestsBase` (`Bases/Governance/NamingConventionTestsBase.cs`), so MMCA.ADC,
     MMCA.Store and MMCA.Helpdesk inherit it through their existing subclasses. MMCA.Common does not
     subclass that base and calls the rule directly
     (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Telemetry/LogTemplateReservedNameTests.cs`).
2. **`build-and-test` is one of thirteen required gates, not twelve.** `MMCA.Common/CONTRIBUTING.md`
   reads "The thirteen required merge gates are:" and still lists `build-and-test` first. The
   added gate is `coverage-risk` (`CONTRIBUTING.md`, job at
   `MMCA.Common/.github/workflows/ci.yml`), recorded in
   [ADR-147](147-test-gaps-risk-ratchets-and-traceability.md). This supersedes the count in the
   Revision (2026-12-08), which stays as recorded.
3. **The public API baselines hold 12,332 shipped declarations at v1.346.0**, still across 29 projects
   and with every unshipped file header-only. This supersedes the 11,665 figure of the Revision
   (2026-11-23).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24): registered scope providers, two opt-in bases

The four enforcement layers are unchanged. Two holes in the rule library are closed: a rule could trust code
that was not in force, and a rule could miss code without saying so. Paths are relative to
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/`.

1. **A declared scope provider must be registered.** `EntityReadScopeDeclarationTestsBase` accepts an
   `IEntityScopeProvider` as a controller's read-scope declaration, but a provider that is not registered
   scopes nothing. The new fact `DeclaredScopeProviders_AreRegistered`
   (`Bases/Api/EntityReadScopeDeclarationTestsBase.cs`) compares the declared providers with
   `RegisteredServiceTypes`. The property is empty by default, so a repo that declares a provider fails
   until it returns the service types its modules really register. MMCA.Store does
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Api/EntityReadScopeDeclarationTests.cs`);
   MMCA.ADC and MMCA.Helpdesk declare no provider and change nothing.
2. **Hand-written loads of a scoped entity** (opt-in). `ScopedEntityLoadTestsBase`
   (`Bases/Security/ScopedEntityLoadTestsBase.cs`) fails on a type that reads or bulk-changes an entity
   with a scope provider and never goes through `EntityScope`, unless the load is listed in
   `ReviewedUnscopedLoads` with a reason. A stale or unexplained entry fails, and so does a scan
   that finds fewer scoped entities than the repo's floor. It judges the type, not each load, and does
   not see a load made through `IEntityQueryService`. MMCA.Store subclasses it
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Security/ScopedEntityLoadTests.cs`).
3. **A complete architecture map** (opt-in). The map is written by hand and most rules read only the
   assemblies it names. `ArchitectureMapCompletenessTestsBase`
   (`Bases/Layering/ArchitectureMapCompletenessTestsBase.cs`) compares it with the module projects on disk
   and fails on one that is missing, unless `ReviewedUnmappedProjects` lists it. MMCA.ADC and
   MMCA.Store subclass it, with no project listed.

A consumer that writes its own handlers over scoped entities adopts the second base, and one with module
projects adopts the third. MMCA.Common covers both with self-tests only.

## Revision (2026-12-26): switching the layer guard off is reviewed too
The consumer layer guard (`MMCA0001`, `MMCA0002`) could be switched off by a line in a project file and
nothing else had to change. For most violations the runtime rules still caught the result. One case passed
everything: a Domain project that references Entity Framework Core and does not use it yet, because its
compiled assembly names no such reference. A setting in `Directory.Build.props` also switched the guard off
for the whole repository.

`CrossModuleReferenceTestsBase` has a second fact, `LayerEnforcementOptOuts_ShouldMatch_TheAllowlist`
(rule `ArchitectureRules.LayerEnforcementOptOutsMatchAllowlist`). Every project that sets
`MmcaLayerEnforcement` to anything but `true` must be listed with a reason in `AllowedLayerEnforcementOptOuts`,
which is empty by default. An unlisted opt-out, an entry without a reason and an entry that is no longer needed
fail; so does any opt-out in a shared `.props` or `.targets` file. The fact sits on an existing base so that
every app with that base gets it on upgrade. It cannot see a value passed on the command line or set as an
environment variable. The two error texts name the fix and the list, not the switch. Released in
MMCA.Common v1.359.0.

## Revision (2026-12-28)
MMCA.Common v1.359.0 adds two opt-in bases for settings that have to agree and that nothing compared until a host was
running (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/HostSettings/`).

1. **`DesignTimeFactoryHostSettingsTestsBase`** loads the design-time factory of each migrations project and checks that
   it maps the framework tables its host uses, for the host's base settings and for those of every environment. It
   compares the audit trail and the scheduler unless `Flags` says otherwise. The test project needs a
   reference to each migrations project with `ReferenceOutputAssembly="false"`, so that what it reads is never stale. The
   assemblies it loads count as measured code, so a repository with a coverage floor leaves them out of the figure.
2. **`BrowserHostTenantSettingsTestsBase`** compares the website's `BrowserHostTenants:Hosts` with the tenants of the API.

## Revision (2027-01-01)
Re-verified against current source. The four enforcement layers are unchanged. Three statements in the live text
are corrected in place, and two dated entries are brought up to date here.

1. **The Context names the MassTransit ban.** There is no v8 pin to enforce: `DependencyVersionTestsBase`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/DependencyVersionTestsBase.cs`)
   fails on any `MassTransit*` `PackageVersion` entry in `Directory.Packages.props`
   ([ADR-118](118-message-transport-library-policy.md)).
2. **The resilience tests check values and behavior, not only wiring.** `ResilienceHandlerTests`
   (`MMCA.Common/Tests/Presentation/MMCA.Common.Grpc.Tests/ResilienceHandlerTests.cs`) asserts the timeout,
   retry and breaker values that `AddTypedGrpcClient` configures, pins the values themselves, and runs the
   retry and breaker predicates. It covers the gRPC client path. The service-defaults HTTP pipeline has its
   own gate, `ServiceDefaultsRetryTests`
   (`MMCA.Common/Tests/Hosting/MMCA.Common.Aspire.Tests/Resilience/ServiceDefaultsRetryTests.cs`), which runs
   its retry predicate ([ADR-009](009-resilience-and-recovery-objectives.md)). The Trade-offs also name the
   shared rules that do run code.
3. **`FrameworkSanityTests` is not the only home of Common-only checks.** It holds three layer-placement facts.
   `Passkeys/PasskeysIsolationTests.cs` and `Governance/Telemetry/FrameworkMeterExportTests.cs` sit beside it in
   `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/`.
4. **Three apps subclass `ArchitectureMapCompletenessTestsBase`.** MMCA.Helpdesk adopted it on 2026-12-28, with
   no project listed, in place of its own standalone test
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Layering/ArchitectureMapCompletenessTests.cs`).
   This supersedes the list of adopters in item 3 of the Revision (2026-12-24), which names MMCA.ADC and
   MMCA.Store.
5. **The idempotency gate covers conditional PUT as well as POST.** Since v1.357.0
   `IdempotencyConventionTestsBase` has a second fact,
   `ConditionalPutActions_ShouldDeclare_IdempotencyIntent`: a PUT action with `[SupportsIfMatch]`, on itself or
   on its controller, declares `[Idempotent]` or `[NonIdempotent(justification)]`. The reason is in the
   Revision (2026-12-26) of [ADR-017](017-request-idempotency.md). This supersedes the "POST only" scope in the
   Revision (2026-08-18): Section B rule families.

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
