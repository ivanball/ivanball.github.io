# ADR-016: Lockstep Package Versioning

## Status
Accepted (2026-07-15). Amended (2026-07-28): the fitness function then gated two commercial-license
majors (MassTransit and SixLabors.ImageSharp; the ImageSharp gate was removed in v1.258.0), so the
decision is restated as the pattern rather than the single pin; the consumer framing is corrected (Store and ADC each declare a
`MassTransit.Azure.ServiceBus.Core` entry of their own for the Service Bus emulator test tier), as is
the claim that framework-to-app (`[C->A]`) changes are non-breaking. Amended (2026-08-01): Store now
has its own `.github/dependabot.yml` (added 2026-07-29) mirroring ADC's, so the trade-off that rested
on Store having no such file is restated, and the ADC `MassTransit.Azure.ServiceBus.Core` citation is
rebased onto its current lines. Amended (2026-08-14): every `Directory.Packages.props` citation is
rebased onto its current lines, and the versions are restated per repo (Common is on MassTransit
8.5.10 and was then on `SixLabors.ImageSharp` 3.1.12, removed in v1.258.0; Store and ADC still declare
`MassTransit.Azure.ServiceBus.Core` 8.5.5). Amended (2026-08-28): a **Transport exit options**
section records the three candidates for an eventual move off MassTransit v8 and the one place a
candidate would be tried. Nothing about the pin, the gate or the dependency set changes. See also
[ADR-101](101-common-metapackage.md) (2026-08-29, v1.170.0): the `MMCA.Common` metapackage releases at
the same version off the same tag like every other package, so it is one more entry a consumer sweeps
in the same pass, and pinning six dependencies at its own version is only safe because of the lockstep
rule decided here. Amended (2026-08-31): Store's and ADC's own `MassTransit.Azure.ServiceBus.Core`
entries are 8.5.10, the same patch as Common's three MassTransit entries, which supersedes the 8.5.5
figure in the 2026-08-14 entry and retires the note that the app-side entry trailed within v8; the
`Directory.Packages.props`, `DependencyInjection.cs` and `MessageBusSettings.cs` citations are
rebased onto their current lines. The pin, the gate and the dependency set are unchanged.
Amended (2026-09-01): the emulator proving ground named in **Transport exit options** is authoritative
and deploy-gating in both consumers (ADC on 2026-08-31 as TD-17, Store immediately after), so the
"advisory by design so it can never gate a deploy" clause is restated; its fixture now ships as
`ServiceBusEmulatorFixtureBase` in `MMCA.Common.Testing` (v1.178.0), which is why the tier's
MassTransit v8 constraint is enforced in framework code rather than in two copies. The
`using MassTransit` surface in **Transport exit options** is recounted from source and restated as
eight files across two packages (the six that reference MassTransit types, plus the two that lower
the emulator's entity-quota defaults), and the `MessageBusSettings.cs`, `IntegrationEventConsumer.cs`,
`UpcastingIntegrationEventConsumer.cs` and Service-Bus-side `DependencyInjection.cs` citations are
rebased onto their current lines. The pin, the gate and the dependency set are unchanged.
Amended (2026-09-19): the `using MassTransit` surface in **Transport exit options** is recounted from
source and restated as nine files across two packages, eight of them in `MMCA.Common.Infrastructure`
(the added file is `Messaging/Consumers/ConsumerOriginRestore.cs`, which takes the consume context's
`Headers`), which supersedes the eight-file figure in the 2026-09-01 entry; the split between
type-referencing and quota-lowering files is corrected, because the emulator pair references
`IServiceBusBusFactoryConfigurator` and `IBusControl` in addition to setting the statics, so every
file in the set references a MassTransit type. The pin, the gate and the dependency set are
unchanged, and the three candidates are unchanged.
Revised 2026-10-01: the current-state text and citations are refreshed against source, with the
shared MassTransit patch at 8.5.11 in all three repos; the pin, the gate and the dependency set are
unchanged.
Revised 2026-10-06: the ordered replacement list in **Transport exit options** is ceded to ADR-118,
which accepted Wolverine first and a raw-SDK adapter second and rejects a commercial v9, so the three
2026-08-28 candidates remain only as the record of the first sketch.
Revised 2026-10-07: the emulator proving ground is restated as a five-day recency gate (a red
nightly blocks a deploy only once the last run green on both broker jobs is stale), and the Store
props and both `cross-service-tests.yml` anchors are rebased.
Revised 2026-10-21: MMCA.Common #576 tightened the dependabot half of the ImageSharp pin from a
semver-major ignore to a `>= 3.2.0` version range (of the two gated packages, only MassTransit keeps
a semver-major ignore), and the record now discloses that source disagrees on whether ImageSharp
3.2.0+ already needs a commercial key (the new dependabot comment) or only v4 does (the fitness
function and the `Directory.Packages.props` comment); anchors are rebased. That ImageSharp pin,
its gate and its dependabot range were all removed in v1.258.0 (see the 2026-10-25 revision).
Revised 2026-10-25: SixLabors.ImageSharp has left the framework (replaced by SkiaSharp in v1.258.0,
and image processing itself left the framework in v1.259.0), so the ImageSharp gate, its package-id
list and its dependabot ignore are gone and MassTransit below major 9 is the only license-boundary
pin; the ceiling now reads all five MassTransit packages Common pins, on the shared 8.5.12 patch,
and the anchors are rebased.
Revised 2026-10-26: the transport surface in **Transport exit options** is recounted as fifteen
files across four packages and the trial point is restated as an `IBrokerTransport` registered
through `AddBrokerTransport` beside four broker transports, replacing the retired
`MessageBusProvider` switch; anchors are rebased after v1.261.0.
Revised 2026-10-28: Decision 3 now says `MassTransit*` is the only license-motivated dependabot
ignore among five semver-major ignores, and ADC's emulator-tier comment names 8.5.12 in agreement
with its entry; anchors refreshed after v1.265.1.
Revised 2026-11-23: Decision 3 now lists seven other semver-major dependabot ignores (`MessagePack`
is no longer ignored; Firebase.Messaging, EF Core, Data.Sqlite and Npgsql are), with `MassTransit*`
still the only license-motivated one; anchors refreshed after the consumers moved to 1.315.0.
Amended (2026-11-23): MassTransit leaves the workspace
([ADR-118](118-message-transport-library-policy.md), Amendment 2026-11-23), so the MassTransit pin, its
`MassTransit_MustNotExceed_MajorVersion8` gate and the **Transport exit options** section become
history: the gate is replaced by a ban on any `MassTransit*` reference, and the dependabot ignore for
`MassTransit*` goes with the last pin. The lockstep rule itself is unchanged, and the cutover ships as one
MMCA.Common release swept into every consumer under it.
Amended (2026-11-24): MinVer leaves the build (MMCA.Common 1.318.0). The lockstep version is still the
`vX.Y.Z` tag, now passed to the release build and pack explicitly, and every other build carries the
`0.0.0-dev` placeholder; the `Microsoft.OpenApi` semver-major dependabot ignore Decision 3 lists is gone
with the direct reference. See Amendment (2026-11-24) at the end.
Revised 2026-12-06: the live sections now record the MassTransit-v8 pin as ended (MassTransit left in
MMCA.Common 1.316.0; the transport-library decision is ADR-118's), the title drops the pin, Decision 1
no longer names MinVer, Decision 3 keeps the license-pin pattern with no live instance and a gate
that is now a prefix ban subclassed by all four repos, and **Transport exit options** is closed as
history.
Revised 2026-12-08: the freshness composite action pin is restated as v1.340.0 and the live anchors
are refreshed against MMCA.Common `main` at 1.341.0.
Revised 2026-12-18: the freshness composite action pin is restated as v1.343.0 and the live anchors
are refreshed against MMCA.Common `main` at 1.346.0.

## Context
MMCA.Common publishes its `MMCA.Common.*` NuGet package set (see `FACTS.md` for the authoritative
list and count) consumed by three downstream repos: the two
production apps (Store, ADC) and the reference seed Helpdesk (which defaults to local-source mode but
declares the same `MMCA.Common.*` package versions in its own `Directory.Packages.props`).
Two related governance questions had no recorded answer:

1. **How do the packages version and roll out?** Independent per-package versions invite a
   combinatorial compatibility matrix ("which `.Domain` works with which `.Infrastructure`?"), and a
   phased / opt-in rollout across consumers invites long-lived version skew between the apps and the
   framework.
2. **Can dependencies float?** A routine "update all NuGet packages" sweep repeatedly pulled
   `MassTransit` to v9, which requires a commercial license (`MT_LICENSE`) and crashes every
   broker-enabled service at startup. (MassTransit has since left the workspace, in MMCA.Common
   1.316.0; the question of a dependency crossing a license boundary remains.)

## Decision
1. **Version the whole `MMCA.Common.*` package set in lockstep.** All packages share one version, the single
   `vX.Y.Z` git tag, which `release.yml` passes to the release build and pack
   (`MMCA.Common/.github/workflows/release.yml:47`, `:125`, `:155`) while every other build carries the
   `0.0.0-dev` placeholder (`MMCA.Common/Directory.Build.props:90`); a release tags every package (see `FACTS.md` for the authoritative list and count)
   at the same version. SemVer and the
   breaking-change policy live in `common-VERSIONING.md` in `docs-src/guides/`.
2. **Sweep every consumer in one pass, with no phased rollout.** A framework change ships and all
   consumers bump every `MMCA.Common.*` entry in their `Directory.Packages.props` together.
   The two production apps (Store, ADC) now **commit NuGet lock files** (`RestorePackagesWithLockFile`,
   R7/TD-01), so each one's sweep is a version bump **plus a restore that regenerates its lock files**
   (the same `audit=all` / `--force-evaluate` mechanics Common already uses); Helpdesk, which defaults
   to local-source mode, keeps no lock files. What makes the one-pass sweep safe is not that
   framework-to-app (`[C->A]`) changes are non-breaking: breaking changes ship deliberately, as
   MINOR bumps, and the version number is therefore not a breakage signal on its own
   (`Website/docs-src/guides/common-VERSIONING.md:49-56`). It is safe because every first-party
   caller moves in the same change set, an API removal is proven against Helpdesk's source build
   first (`common-VERSIONING.md:73-74`), and there is no `[Obsolete]` grace period to keep in step
   (`common-VERSIONING.md:76-82`).
3. **Pin a commercial-license dependency below its paid major, enforced by a fitness function.**
   The pattern: a fitness test parses `Directory.Packages.props` and fails the build when a pinned
   package reaches the major where its licensing changes (ADR-015), and the same major is mirrored
   as a dependabot ignore so the bump is never even proposed. **No instance applies today.**
   MassTransit below major 9 was the last one (v9 demands `MT_LICENSE` at startup, so every
   broker-enabled host crashed without one), and it ended when MassTransit left the framework in
   MMCA.Common 1.316.0: the four broker transports are now framework code over the vendor SDKs
   (`MMCA.Common/CHANGELOG.md:756`, under the 1.316.0 heading at `:754`), and the transport-library
   decision is [ADR-118](118-message-transport-library-policy.md)'s (Amendment 2026-11-23, at
   `:503`). No `MassTransit*` `PackageVersion` remains in Common
   (`MMCA.Common/Directory.Packages.props:172-175`; the native Service Bus SDK is pinned at `:181`),
   and the `MassTransit*` dependabot ignore went with it (`MMCA.Common/CHANGELOG.md:790`).
   SixLabors.ImageSharp, the earlier second instance (gated below major 4), left in v1.258.0. The
   fitness function that remains is a ban, not a ceiling: `DependencyVersionTestsBase` holds one
   test, `MassTransit_MustNotBeReferenced`, which fails on any `PackageVersion` whose id starts with
   `MassTransit`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/DependencyVersionTestsBase.cs:10-19`,
   the test at `:13`, the call at `:14-18`, over `ArchitectureRules.NoPackageVersionWithPrefix`,
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Governance.cs:51-52`,
   `:61`); the ban is owned by ADR-118, not by this record. The pin-a-major helper this pattern used,
   `ArchitectureRules.PinnedPackageMajorBelow`, was removed in 1.328.0 once it had no use
   (`MMCA.Common/CHANGELOG.md:466`), so a new license-boundary pin would bring its own rule. None of
   the semver-major ignores under `ignore:` (`MMCA.Common/.github/dependabot.yml:58`) is
   license-motivated: `Microsoft.VisualStudio.Threading.Analyzers` (`:62`), `StackExchange.Redis`
   (`:65`), `Xamarin.Firebase.Messaging` (`:70`), `Microsoft.EntityFrameworkCore*` (`:81`),
   `Microsoft.Data.Sqlite` (`:83`) and `Npgsql*` (`:88`) hold back breaking, build-constrained, NU1608
   or NU1202 majors and have no fitness test; `Xamarin.AndroidX.Biometric` is held by a version
   range, not a semver-major ignore (`:72-73`).

   All four repos subclass the base, so each runs the ban against its own
   `Directory.Packages.props`
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/DependencyVersionTests.cs:10`,
   `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Layering/DependencyVersionTests.cs:10`,
   `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Layering/DependencyVersionTests.cs:10`,
   `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Governance/DependencyVersionTests.cs:9`).
   Store and ADC declare no MassTransit entry: their Service Bus emulator test tier pins
   `Testcontainers.ServiceBus` 4.17.0 and `Azure.Messaging.ServiceBus` 7.21.0 under a comment saying no
   MassTransit package is pinned anywhere (`MMCA.ADC/Directory.Packages.props:109-116`,
   `MMCA.Store/Directory.Packages.props:110-117`).

## Rationale
- **One version, one compatibility story.** Lockstep removes the N-package matrix: "everything on
  `vX.Y.Z`" is the only supported combination, which is the right trade for a small team.
- **No skew.** Sweeping all consumers at once keeps the framework and both apps converged rather than
  drifting across releases.
- **A license pin is a build gate, not a comment.** A blanket "update all packages" sweep does not
  read license terms. It once pulled MassTransit to v9 (while it was still a dependency), and because
  CI never starts a broker the build stayed green while every host was primed to crash at startup. What
  the pattern relies on is the pair: a dependabot ignore keeps the proposal from being raised, and a
  fitness function catches a hand edit that raises the package to the gated major anyway (which is
  exactly the invariant-over-discipline posture of ADR-015). No such pair is live today (Decision 3);
  a gate that reads majors only would also need more than this pair if a license line were ever drawn
  inside a major.

## Trade-offs
- A consumer cannot adopt a single package in isolation: it takes the whole set at the new version.
- Lockstep will bump a package whose code did not change (acceptable: the version means "compatible
  with this set," not "this package changed").
- A license pin forgoes the newer major until a licensing decision is made; lifting it is a
  deliberate, multi-step change, not a one-line version edit. MassTransit, the last pinned package,
  was resolved by leaving the library (ADR-118), not by a license.
- Store and ADC keep dependabot away from NuGet altogether: each carries a `dependabot.yml` scoped to
  the github-actions and docker ecosystems only (`MMCA.ADC/.github/dependabot.yml:7`, `:28`,
  `MMCA.Store/.github/dependabot.yml:15`, `:32`), whose own comment says NuGet is deliberately
  excluded because package versions are centrally pinned and `MMCA.Common.*` bumps happen only
  through this ADR's lockstep sweep (`MMCA.ADC/.github/dependabot.yml:1-4`,
  `MMCA.Store/.github/dependabot.yml:6-8`). Every other app-side package bump is therefore a hand
  edit, plus review.

## Transport exit options
This section is closed. It tracked the move off MassTransit v8, and the move is done: MMCA.Common 1.316.0 removed MassTransit and ships the
four broker transports as framework code over the vendor SDKs behind the unchanged `IMessageBus`
(`MMCA.Common/CHANGELOG.md:756`). [ADR-118](118-message-transport-library-policy.md) owns that
decision; its Amendment (2026-11-23) reverses its decision 4 and chooses the raw-SDK option over
Wolverine (`118-message-transport-library-policy.md:503`, `:506`). Of the three candidates first
sketched here on 2026-08-28 (the OpenTransit community fork, a commercial MassTransit v9 license,
and a direct `Azure.Messaging.ServiceBus` implementation), the third is the shape that shipped, for
every transport rather than Service Bus alone. The `using MassTransit` inventory this section once
kept describes code that no longer exists: MMCA.Common has no `using MassTransit` directive and no
`MassTransit*` package reference, `FaultIntegrationEventConsumer` is removed, and the RabbitMQ and
PostgreSQL transports now sit in their own folders
(`Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqBrokerTransport.cs`,
`Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`), beside the `MMCA.Common.Azure`
and `MMCA.Common.Aws` adapters (`Messaging/AzureServiceBusTransport.cs`,
`Messaging/AmazonSqsTransport.cs`). The earlier revisions below keep the inventory as recorded.

The registration path a candidate used is unchanged and is how any further transport ships: an
`IBrokerTransport` registered through `AddBrokerTransport`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:208`) before
`AddBrokerMessaging`, which `ResolveBrokerTransport` (`:233`) finds by its provider name after the
two built-in branches (`IsRabbitMq` at `:235`, `IsPostgreSql` at `:240`). When no transport by that
name is registered, registration throws (`:264-265`) with a remedy that names the adapter package and
its registration call for a known adapter name, and `AddBrokerTransport` otherwise (`:260-262`). The
`IBrokerTransport` contract itself changed in 1.316.0: `Configure(IBusRegistrationConfigurator,
BrokerTransportContext)` became `Register(IServiceCollection, BrokerTransportContext)` and
`MaxRedeliveryDelay` was added
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/IBrokerTransport.cs:36`,
`:53`; `MMCA.Common/CHANGELOG.md:756`).

The proving ground also remains: both consumers' nightlies run an Azure Service Bus emulator smoke
against their real integration-event contracts, and the tier is authoritative rather than advisory
(`MMCA.ADC/.github/workflows/cross-service-tests.yml:169`, the gating rationale from `:143`, and the
equivalent `servicebus-emulator-smoke` job in `MMCA.Store/.github/workflows/cross-service-tests.yml:168`,
rationale from `:148`; the deploy-side halves are recorded in ADR-066 and ADR-064). The deploy gate
is a recency gate, not a per-run one: `cross-service-freshness` requires the `cross-service` and
`servicebus-emulator-smoke` jobs to have both succeeded in one completed run of
`cross-service-tests.yml` (whatever triggered it, so a dispatched green run counts too) within
`window-days: '5'` (`MMCA.ADC/.github/workflows/deploy.yml:1391-1410`, window at `:1404`, jobs at
`:1406-1408`, `same-run` at `:1409`; `MMCA.Store/.github/workflows/deploy.yml:1158-1177`, window at
`:1171`, `same-run` at `:1176`), through the shared composite action pinned at v1.343.0
(`MMCA.ADC/.github/workflows/deploy.yml:1398`, `MMCA.Store/.github/workflows/deploy.yml:1165`).
The proof's age is floored to whole days and the gate fails only when that age exceeds the window
(`MMCA.Common/.github/actions/freshness-gate/action.yml:25-26`, `:158-164`), so a red nightly blocks
a deploy only once the last run green on both jobs is six or more whole days old.

## Alternatives rejected
- **Opt-in flags and compatibility shims for a framework change, with consumers upgraded per page or
  per PR.** Declined outright: no `virtual` opt-in properties, no parallel old and new code paths, no
  sequencing that leaves a consumer half upgraded. The rejection was made concrete against a proposed
  `UseQueryStringState` flag on `DataGridListPageBase`, which would have kept unconverted pages
  working until each was migrated; every consumer page in MMCA.ADC and MMCA.Store was updated in the
  same change instead. What removes the usual reason to phase a sweep is the `local.props`
  source-mapping path, which makes a lockstep cross-repo change practical without a NuGet publish
  round trip. A half-upgraded codebase is the cost this record is spending lockstep releases to
  avoid, so re-introducing one per feature would defeat the decision above.

## Revision (2026-10-01)
No decision, pin, gate or rationale changed: MassTransit stays below major 9 and ImageSharp below
major 4, and every repo still sits on one MassTransit patch. The current-state text is refreshed to
match source. The shared patch is now 8.5.11 in all three repos
(`MMCA.Common/Directory.Packages.props:128-130`, `MMCA.ADC/Directory.Packages.props:65`,
`MMCA.Store/Directory.Packages.props:93`), and Store's emulator-tier comment, which named 8.5.10, now names the pin
without a patch number (`MMCA.Store/Directory.Packages.props:89-90`). `MMCA.Common.Infrastructure` references all three
MassTransit packages, so `MassTransit.Azure.ServiceBus.Core` also flows transitively
(`MMCA.Common.Infrastructure.csproj:50-52`). The Store and ADC `dependabot.yml` files now also
manage the docker ecosystem, still excluding NuGet (`MMCA.ADC/.github/dependabot.yml:28`,
`MMCA.Store/.github/dependabot.yml:32`). The transport wiring lives in
`DependencyInjection.Messaging.cs`, and RabbitMQ second-level redelivery is opt-in behind
`EnableDelayedRedelivery` (default false), while Service Bus applies it unconditionally
(`DependencyInjection.Messaging.cs:246-251`, `:277`). The `Directory.Packages.props`,
`dependabot.yml`, `MMCA.Common.Infrastructure.csproj`, `BrokerMessageBus.cs`, consumer,
`MessageBusSettings.cs`, `cross-service-tests.yml` and `common-VERSIONING.md` citations are
rebased onto their current lines; the nine-file `using MassTransit` count is unchanged.

## Revision (2026-10-06)
- **Transport exit options** and **Related** now cede the ordered replacement list to
  [ADR-118](118-message-transport-library-policy.md) (Accepted 2026-09-11; decision 4 orders
  Wolverine first and a raw-SDK adapter second, decision 5 rejects a commercial v9), replacing the
  claim that the two lists are unreconciled and that neither was adopted. The three 2026-08-28
  candidates stay as the record of the first sketch. The pin, the gate and the dependency set are
  unchanged.
- The MassTransit type list for the transport-side files now also names `Fault<T>`
  (`FaultIntegrationEventConsumer.cs:27`) and the explicit `IEndpointRegistrationConfigurator`
  implementation (`IntegrationEventConsumerExtensions.cs:189`), which matter when sizing a
  hand-written adapter.
- Facts recorded in the 2026-10-01 revision now sit at: the three MassTransit entries
  `MMCA.Common/Directory.Packages.props:124-126`, the `MMCA.Common.Infrastructure.csproj` references
  at `:52-54`, and the redelivery posture in `DependencyInjection.Messaging.cs:252-257`, with the
  RabbitMQ `EnableDelayedRedelivery` gate at `:283`.
- Every live-section anchor (`Directory.Packages.props`, `MMCA.Common.Infrastructure.csproj`,
  `DependencyInjection.Messaging.cs`, `IntegrationEventConsumerExtensions.cs`,
  `ConsumerOriginRestore.cs`) was re-verified against current source and rebased where it had moved.

## Revision (2026-10-07)
Re-verified against current source. The pin, the gate and the dependency set are unchanged:
MassTransit stays below major 9, ImageSharp below major 4, and all three repos sit on MassTransit
8.5.11 (`MMCA.Common/Directory.Packages.props:124-126`, `MMCA.ADC/Directory.Packages.props:65`,
`MMCA.Store/Directory.Packages.props:89`). The gate itself did not change (`window-days: '5'` with
`required-jobs-mode: same-run` was already in place); what changed is this record's description
of it, plus anchors moved by the 2026-10-07 workflow pruning in MMCA.ADC #258 and MMCA.Store #197.

1. **Transport exit options** no longer says a transport regression blocks the next deploy. The
   `cross-service-freshness` step is a recency gate: it passes on the newest completed run of
   `cross-service-tests.yml` (any trigger, so a dispatched green run counts) in which
   `cross-service` and `servicebus-emulator-smoke` both succeeded within `window-days: '5'`
   (`MMCA.ADC/.github/workflows/deploy.yml:883-888`, `MMCA.Store/.github/workflows/deploy.yml:838-843`),
   with the age floored to whole days and compared as greater-than
   (`MMCA.Common/.github/actions/freshness-gate/action.yml:25-26`, `:143-145`), so a red nightly
   blocks a deploy only once that last proving run is six or more whole days old
   (`MMCA.ADC/.github/workflows/deploy.yml:867`, `MMCA.Store/.github/workflows/deploy.yml:824`).
2. Anchors rebased after MMCA.ADC #258 and MMCA.Store #197 (both "ci: prune unneeded workflow jobs
   and steps", 2026-10-07) shifted them: Store's emulator-tier comment block
   `MMCA.Store/Directory.Packages.props:84-87` (the patch-agnostic pin sentence at `:85-86`) and its
   entry at `:89`, previously `:88-90` and `:93`; the ADC `servicebus-emulator-smoke` job
   `MMCA.ADC/.github/workflows/cross-service-tests.yml:142` with its AUTHORITATIVE (TD-17) rationale
   at `:116-126`, previously `:159` and `:132-143`; the Store job
   `MMCA.Store/.github/workflows/cross-service-tests.yml:141` with its rationale at `:121-135`,
   previously `:160` and `:140-154`. The ADC comment and entry
   `MMCA.ADC/Directory.Packages.props:60-65` are unchanged. The earlier anchors were exact when the
   2026-10-01 and 2026-10-06 revisions recorded them.

## Revision (2026-10-21)
Re-verified against current source. The pin, the gate and the dependency set are unchanged:
MassTransit stays below major 9 and ImageSharp below major 4 in the fitness function, and all three
repos sit on MassTransit 8.5.11 (`MMCA.Common/Directory.Packages.props:124-126`,
`MMCA.ADC/Directory.Packages.props:65`, `MMCA.Store/Directory.Packages.props:92`). What moved is the
dependabot half of the ImageSharp pin: MMCA.Common #576 (2026-10-21) replaced its semver-major
ignore with a version range and rewrote its comment, so the record follows, plus anchors.

1. Decision 3 no longer says each gated package is mirrored as a dependabot major-update ignore,
   which was accurate until #576. Of the two gated packages only MassTransit still is
   (`update-types: ["version-update:semver-major"]`, `MMCA.Common/.github/dependabot.yml:59-60`);
   ImageSharp is now ignored by the version range `>= 3.2.0` (`:64-65`), which tightens the
   dependabot side from v3 to 3.1.x and is tighter than the major-4 gate.
2. Decision 3 now discloses that source is internally inconsistent about ImageSharp licensing:
   `MMCA.Common/.github/dependabot.yml:61-63` says 3.2.0+ already requires a commercial key at build
   time, while `DependencyVersionTestsBase.cs:43` and `:58-59`, `MMCA.Common/Directory.Packages.props:134-138`
   and `MMCA.Common/Directory.Build.props:35-36`, `:45` place the licensing line at v4, and the gate
   checks only major below 4 (`:55`). The HELD comment (`Directory.Packages.props:141-143`) treats
   the Split License as within the commercial-package exclusion. The record states these and does
   not adjudicate; which is right is an external licensing fact. Under the dependabot reading, a
   hand edit to 3.2.x passes the gate and is stopped by the build itself, not by the dependabot range,
   and **Rationale** now says the gate reads majors only.
3. Anchors re-verified against current source: `DependencyVersionTestsBase.cs` class at `:16-62`,
   the MassTransit package-id list at `:18-23` and the major ceiling at `:25-38` (previously
   `:17-60`, `:17-22`, `:24-37`); the three `MMCA.Common.Infrastructure.csproj` MassTransit
   references at `:55-57` (previously `:52-54`); Store's emulator-tier comment and entry at
   `MMCA.Store/Directory.Packages.props:87-92` with the patch-agnostic pin sentence at `:88-89`
   (previously `:84-89` and `:85-86`); the `cross-service-freshness` step at
   `MMCA.ADC/.github/workflows/deploy.yml:885-906` (window `:898`, `same-run` `:903`) and
   `MMCA.Store/.github/workflows/deploy.yml:827-848` (window `:840`, `same-run` `:845`), previously
   `:883-888` and `:838-843`. The freshness-gate floor and comparison
   (`MMCA.Common/.github/actions/freshness-gate/action.yml:25-26`, `:143-145`) are unchanged.

## Revision (2026-10-25, ImageSharp leaves the framework)
Re-verified against current source (MMCA.Common `main` at v1.260.0, MMCA.ADC and MMCA.Store `main`).
The MassTransit ceiling is unchanged: every MassTransit package Common pins stays below major 9, and
all three repos sit on MassTransit 8.5.12 (`MMCA.Common/Directory.Packages.props:125-127`, `:130`,
`:136`, `MMCA.ADC/Directory.Packages.props:73`, `MMCA.Store/Directory.Packages.props:97`). What moved
is the second instance of the pattern, which no longer exists.

1. **SixLabors.ImageSharp is gone from the framework.** v1.258.0 (MMCA.Common #603) moved image
   normalization from ImageSharp to SkiaSharp (MIT) and removed, with the package,
   `DependencyVersionTestsBase.ImageSharp_MustNotExceed_MajorVersion3`, `ImageSharpPackageIds` and
   the five ImageSharp `NuGetAuditSuppress` entries (`MMCA.Common/CHANGELOG.md:23`,
   `MMCA.Common/UPGRADING.md:67-68`). The dependabot ignore went with it: the only package-specific
   license ignore left is `MassTransit*` (`MMCA.Common/.github/dependabot.yml:57-60`), and
   `MMCA.Common/Directory.Build.props:33-36` now says no NuGet advisory is accepted. v1.259.0
   (MMCA.Common #608) then removed image processing from the framework altogether, SkiaSharp
   included, because its native libraries were copied into every project referencing
   `MMCA.Common.Infrastructure` and ran consumer CI runners out of disk (`MMCA.Common/CHANGELOG.md:17`).
2. Decision 3, **Rationale** and **Trade-offs** therefore name MassTransit as the only gated
   package. The general rule is unchanged: a license-boundary major is pinned with a fitness test
   plus a dependabot ignore. The licensing inconsistency the 2026-10-21 revision disclosed (whether
   ImageSharp 3.2.0+ or only v4 needed a key) is moot with the package gone, so Decision 3 no longer
   carries it.
3. The MassTransit gate itself widened in v1.258.0: `MassTransitPackageIds` now also lists
   `MassTransit.AmazonSQS` and `MassTransit.SqlTransport.PostgreSQL`, so it reads five ids
   (`DependencyVersionTestsBase.cs:18-25`; `MMCA.Common/CHANGELOG.md:33`). The base class now spans
   `:16-41`, the test `:27-40`, the ceiling `:34` (previously `:16-62`, `:18-23`, `:25-38`). Store
   and ADC still declare none of the other four ids, so **Context** now says four.
4. Context anchors rebased. `MMCA.Common.Infrastructure.csproj` references `MassTransit` and
   `MassTransit.RabbitMQ` at `:48-49` and `MassTransit.SqlTransport.PostgreSQL` at `:53` (previously
   three MassTransit references at `:55-57`); `MassTransit.Azure.ServiceBus.Core` now flows from
   `MMCA.Common.Azure.csproj:28` and `MMCA.Common.Testing.Azure.csproj:21`. The pin comment is at
   `MMCA.Common/Directory.Packages.props:119-124` (previously `:119-123`), its entries at `:125-127`
   (previously `:124-126`); the ADC emulator-tier comment and entry at
   `MMCA.ADC/Directory.Packages.props:68-73` (previously `:60-65`), Store's at
   `MMCA.Store/Directory.Packages.props:92-97` with the patch-agnostic sentence at `:93-94`
   (previously `:87-92` and `:88-89`).

## Revision (2026-10-26)
Re-verified against current source (MMCA.Common `main` at v1.261.0, MMCA.ADC and MMCA.Store `main`).
The pin, the gate and the dependency set are unchanged, and so are the three candidates and their
ordering under ADR-118. What moved is the shape of the transport layer this record inventories: the
broker transports now sit behind an `IBrokerTransport` extension point with Azure Service Bus and
Amazon SQS shipped as adapter packages, so **Transport exit options** is restated.

1. The `using MassTransit` surface is now fifteen files across four packages (eleven in
   `MMCA.Common.Infrastructure`, two in `MMCA.Common.Azure`, one in `MMCA.Common.Aws`, one in
   `MMCA.Common.Testing.Azure`), which supersedes the nine-file, two-package figure. The four added
   Infrastructure files are `Messaging/Transports/IBrokerTransport.cs:1`,
   `BrokerTransportPolicies.cs:1`, `RabbitMqBrokerTransport.cs:1` and `PostgreSqlBrokerTransport.cs:1`;
   `AzureServiceBusTransport.cs:1` and `AmazonSqsTransport.cs:6` are the adapters; the emulator pair
   moved to `MMCA.Common.Azure/Messaging/ServiceBusEmulatorSupport.cs:4` and
   `MMCA.Common.Testing.Azure/Fixtures/ServiceBusEmulatorFixtureBase.cs:5`. Application, Domain and
   Shared still reference no MassTransit type.
2. The trial point is no longer a new case in a `MessageBusProvider` switch inside
   `ConfigureBrokerTransport` (neither exists): it is an `IBrokerTransport` registered through
   `AddBrokerTransport` (`DependencyInjection.Messaging.cs:159`) and resolved by provider name in
   `ResolveBrokerTransport` (`:188`, built-in branches `:190` and `:195`, the throw at `:219-220`),
   with the built-in provider names as string constants in
   `Messaging/Transports/MessageBusProviders.cs` (`:16`, `:19`, `:27`) and each adapter carrying its
   own (`AzureServiceBusTransport.cs:19`). A
   candidate now ships beside four broker transports, not two.
3. Candidate 3's retry and redelivery description now points at the shared policy class
   (`BrokerTransportPolicies.cs:11-22`, `:65`, `:85`) and the per-transport switch
   (`RabbitMqBrokerTransport.cs:33` opt-in behind `EnableDelayedRedelivery`,
   `MessageBusSettings.cs:206`, default false; `AzureServiceBusTransport.cs:52` unconditional). The
   opt-in versus unconditional semantics are unchanged.
4. Anchors re-verified against current source: `Fault<T>` at `FaultIntegrationEventConsumer.cs:39`
   (previously `:27`); candidate 1's RabbitMQ and Service Bus wiring at
   `RabbitMqBrokerTransport.cs:24` and `AzureServiceBusTransport.cs:33` (previously
   `DependencyInjection.Messaging.cs:271`, `:302`); the ImageSharp removal in Decision 3 at
   `MMCA.Common/CHANGELOG.md:55` (previously `:23`, before the 1.261.0 entry landed on top); the
   `cross-service-freshness` step at `MMCA.ADC/.github/workflows/deploy.yml:886-907` (window `:899`,
   `same-run` `:904`) and `MMCA.Store/.github/workflows/deploy.yml:828-849` (window `:841`,
   `same-run` `:846`), previously `:885-906` and `:827-848`. Unchanged: `IntegrationEventConsumer.cs:42`,
   `UpcastingIntegrationEventConsumer.cs:36`, `IntegrationEventConsumerExtensions.cs:189`,
   `ConsumerOriginRestore.cs:35`, `BrokerMessageBus.cs:43`, `IMessageBus.cs:28`,
   `ServiceBusEmulatorSupport.cs:87`, `:115-117` and `ServiceBusEmulatorFixtureBase.cs:68`, `:74-76`.

## Revision (2026-10-28)
Re-verified against current source (MMCA.Common, MMCA.ADC and MMCA.Store `main`, consumers on
1.265.1). The pin, the gate and the dependency set are unchanged: the one gated test is
`MassTransit_MustNotExceed_MajorVersion8` over five package ids with an exclusive ceiling of 9
(`DependencyVersionTestsBase.cs:18-25`, `:27-40`, `:34`), and all three repos sit on MassTransit
8.5.12 (`MMCA.Common/Directory.Packages.props:125-127`, `:130`, `:136`,
`MMCA.ADC/Directory.Packages.props:73`, `MMCA.Store/Directory.Packages.props:97`). What moved is two
statements of fact in **Decision** and a set of anchors.

1. Decision 3 no longer says `MassTransit*` is the only package ignore under `ignore:`.
   `MMCA.Common/.github/dependabot.yml:56` lists five semver-major ignores: `MassTransit*` (`:59-60`),
   `Microsoft.VisualStudio.Threading.Analyzers` (`:64-65`), `Microsoft.OpenApi` (`:72-73`),
   `StackExchange.Redis` (`:76-77`) and `MessagePack` (`:78-79`). `MassTransit*` is the only
   license-motivated one and the only one paired with a fitness test, which is how the 2026-10-25
   revision already worded it; Decision 3 now uses that wording.
2. Decision 3 no longer says ADC's emulator-tier comment names 8.5.11 above an 8.5.12 entry. The
   comment now reads "matches MMCA.Common's lockstep MassTransit 8.5.12 pin"
   (`MMCA.ADC/Directory.Packages.props:69`) above the 8.5.12 entry (`:73`), so the two agree. It
   still carries a patch number, unlike Store's (`MMCA.Store/Directory.Packages.props:93-94`), and
   the gate still reads only Common's props, so alignment remains a convention.
3. Anchors re-verified against current source: the `MMCA.Common.Infrastructure.csproj` references
   `MassTransit` and `MassTransit.RabbitMQ` at `:52-53` and `MassTransit.SqlTransport.PostgreSQL` at
   `:57` (previously `:48-49` and `:53`); the ImageSharp removal at `MMCA.Common/CHANGELOG.md:98`,
   under the 1.258.0 heading at `:94` (previously `:55`). Unchanged: `MMCA.Common.Azure.csproj:28`,
   `MMCA.Common.Testing.Azure.csproj:21`, `MMCA.Common/Directory.Packages.props:119-124`,
   `MMCA.ADC/Directory.Packages.props:68-73`, `:128-129`, `MMCA.Store/Directory.Packages.props:17-18`,
   `:92-97`, `DependencyVersionTests.cs:9` and `ArchitectureRules.Governance.cs:42-45`. The
   CHANGELOG and UPGRADING anchors inside the 2026-10-25 and 2026-10-26 revisions are left as
   recorded.

## Revision (2026-11-23)
Re-verified against current source (MMCA.Common `main`, MMCA.ADC and MMCA.Store `main`, consumers on
1.315.0). The pin, the gate and the dependency set are unchanged: `MassTransit_MustNotExceed_MajorVersion8`
still reads five package ids against an exclusive ceiling of 9 (`DependencyVersionTestsBase.cs:18-25`,
`:27-40`, `:34`), and all three repos sit on MassTransit 8.5.12
(`MMCA.Common/Directory.Packages.props:188-190`, `:193`, `:199`,
`MMCA.ADC/Directory.Packages.props:117`, `MMCA.Store/Directory.Packages.props:115`). What moved is
one statement of fact in **Decision** and a set of anchors.

1. Decision 3 no longer says there are four other semver-major ignores including `MessagePack`.
   `MessagePack` is no longer under `ignore:` (`MMCA.Common/.github/dependabot.yml:59`). The seven
   other semver-major ignores are `Microsoft.VisualStudio.Threading.Analyzers` (`:67-68`),
   `Microsoft.OpenApi` (`:75-76`), `StackExchange.Redis` (`:78-79`), `Xamarin.Firebase.Messaging`
   (`:83-84`), `Microsoft.EntityFrameworkCore*` (`:94-95`), `Microsoft.Data.Sqlite` (`:96-97`) and
   `Npgsql*` (`:101-102`), eight with `MassTransit*` (`:62-63`); `Xamarin.AndroidX.Biometric` is a
   version-range ignore (`>= 1.1.0.31`, `:85-86`), not a semver-major one. Every other comment gives a
   build-constraint, breaking-change, NU1608 or NU1202 reason, so `MassTransit*` is still the only
   license-motivated ignore and the only one paired with a fitness test.
2. **Transport exit options** is unchanged in substance. Both consumers' `cross-service-freshness`
   steps still require `cross-service` and `servicebus-emulator-smoke` in the same run within
   `window-days: '5'`, and both now reference the shared composite action pinned at a commit SHA
   tagged v1.313.0 (`MMCA.ADC/.github/workflows/deploy.yml:1289`,
   `MMCA.Store/.github/workflows/deploy.yml:1049`) rather than a branch.
3. Anchors re-verified against current source: the pin header and v8 comment at
   `MMCA.Common/Directory.Packages.props:182-187` (`MT_LICENSE` at `:185`), entries at `:188-190`,
   `:193`, `:199` (previously `:119-124`, `:125-127`, `:130`, `:136`); the dependabot `ignore:` at
   `MMCA.Common/.github/dependabot.yml:59` and `MassTransit*` at `:60-63` (previously `:56`,
   `:57-60`); `MMCA.Common.Infrastructure.csproj:49-50`, `:54` (previously `:52-53`, `:57`);
   `MMCA.Common.Azure.csproj:27` (previously `:28`); `MMCA.ADC/Directory.Packages.props:178`, `:183`
   and `MMCA.Store/Directory.Packages.props:37-38` (previously `:128-129`, `:17-18`); the ADC
   emulator-tier comment and entry at `MMCA.ADC/Directory.Packages.props:112-117` (patch named at
   `:113`, entry `:117`, previously `:68-73`, `:69`, `:73`) and Store's at
   `MMCA.Store/Directory.Packages.props:110-115` (patch-agnostic sentence `:111-112`, previously
   `:92-97`, `:93-94`); `AzureServiceBusTransport.cs:2` (using), `:29` (`ProviderName`), `:79`
   (`UsingAzureServiceBus`), `:85-93` (emulator branch) and `:99` (unconditional redelivery),
   previously `:1`, `:19`, `:33`, `:41-44`, `:52`; `BrokerMessageBus.cs:44` and `IMessageBus.cs:29`
   (previously `:43`, `:28`); the ImageSharp removal at `MMCA.Common/CHANGELOG.md:1035` under the
   1.258.0 heading at `:1031` (previously `:98`, `:94`); the `cross-service-freshness` step at
   `MMCA.ADC/.github/workflows/deploy.yml:1282-1303` (window `:1295`, `same-run` `:1300`) and
   `MMCA.Store/.github/workflows/deploy.yml:1042-1063` (window `:1055`, `same-run` `:1060`),
   previously `:886-907` and `:828-849`; the `servicebus-emulator-smoke` job at
   `MMCA.ADC/.github/workflows/cross-service-tests.yml:146` (rationale `:120-130`) and
   `MMCA.Store/.github/workflows/cross-service-tests.yml:146` (rationale `:126-140`), previously
   `:142`, `:116-126` and `:141`, `:121-135`; `common-VERSIONING.md:49-56`, `:73-74`, `:76-82`
   (previously `:44-50`, `:69-70`, `:72-78`). Unchanged: `MMCA.Common.Testing.Azure.csproj:21`,
   `DependencyVersionTests.cs:9`, `ArchitectureRules.Governance.cs:42-45` and
   `MMCA.Common/.github/actions/freshness-gate/action.yml:25-26`, `:143-145`. Anchors inside earlier
   revisions are left as recorded.

## Amendment (2026-11-24): the tag is the version, without MinVer
**Decision.** The lockstep rule is unchanged: one `vX.Y.Z` tag versions every `MMCA.Common.*` package.
What changes is how the tag reaches the build. MinVer is no longer referenced; `release.yml` passes the
tag as `-p:Version` to the build and `-p:PackageVersion` to the pack
(`MMCA.Common/.github/workflows/release.yml:85`, `:105`; the MAUI job the same at `:311`, `:314`),
and every other build, local or PR CI, carries the `0.0.0-dev` placeholder from
`MMCA.Common/Directory.Build.props:87-90`, so no build depends on git history
(`MMCA.Common/AGENTS.md:39`). "MinVer, derived from a single `vX.Y.Z` git tag" in Decision 1 reads as
"the single `vX.Y.Z` git tag, passed to the release build".

**Dependabot.** With `Microsoft.OpenApi` no longer pinned or referenced directly (MMCA.Common 1.318.0:
`Microsoft.AspNetCore.OpenApi` requires a patched version itself), its semver-major ignore is gone.
The remaining semver-major ignores are `Microsoft.VisualStudio.Threading.Analyzers`
(`MMCA.Common/.github/dependabot.yml:62`), `StackExchange.Redis` (`:65`),
`Xamarin.Firebase.Messaging` (`:70`), `Microsoft.EntityFrameworkCore*` (`:81`),
`Microsoft.Data.Sqlite` (`:83`) and `Npgsql*` (`:88`), with `Xamarin.AndroidX.Biometric` held by a
version range (`:72`); none is license-motivated now that `MassTransit*` is gone. Decision 3 is
corrected in place to drop `Microsoft.OpenApi`; its other anchors are left as recorded.

## Revision (2026-12-06)
Re-verified against current source (MMCA.Common `main` at 1.338.0, MMCA.ADC, MMCA.Store and
MMCA.Helpdesk `main`). The lockstep rule and the one-pass sweep (Decisions 1 and 2) are unchanged.
What moved is everything this record said about MassTransit: the library left the workspace in
MMCA.Common 1.316.0, as the 2026-11-23 amendment anticipated, so the live sections now describe the
pin as ended and link ADR-118 for the transport-library decision. The file name is unchanged.

1. The title drops "and the MassTransit-v8 Pin" and reads **Lockstep Package Versioning**.
2. Decision 1 no longer names MinVer, which no project, props or targets file in MMCA.Common
   references. The version is the `vX.Y.Z` tag passed explicitly (`MMCA.Common/.github/workflows/release.yml:47`,
   build `-p:Version` at `:125`, pack `-p:PackageVersion` at `:155`; the MAUI job at `:414`, `:419`),
   and every other build carries `0.0.0-dev` (`MMCA.Common/Directory.Build.props:90`), as the
   2026-11-24 amendment records.
3. Decision 3 keeps the license-pin pattern but states that no instance applies. No `MassTransit*`
   `PackageVersion` exists in MMCA.Common, MMCA.ADC or MMCA.Store (`MMCA.Common/Directory.Packages.props:164-167`,
   `MMCA.ADC/Directory.Packages.props:109-116`, `MMCA.Store/Directory.Packages.props:110-117`), and
   no project in MMCA.Common references a MassTransit package; the ids appear only in ban rules,
   their comments and the ban test's name (`Source/Build/MMCA.Common.LayerEnforcement.targets:81-88`,
   `:135-136`, `Source/Build/MMCA.Common.Shared.targets:24`, `:120`, and in
   `MMCA.Common.Testing.Architecture`: `Rules/Layering/ArchitectureRules.CloudVendors.cs:12`, `:38-39`,
   `:48`, `:59-60`, `Rules/Layering/ArchitectureRules.Transport.cs:7`, `:16`,
   `Bases/Layering/MicroserviceExtractionTestsBase.cs:5`, `Bases/Governance/DependencyVersionTestsBase.cs`
   and `PublicAPI.Shipped.txt:125`). The gate is no longer `MassTransit_MustNotExceed_MajorVersion8` over five ids with a
   ceiling of 9: `DependencyVersionTestsBase` (19 lines) holds only `MassTransit_MustNotBeReferenced`
   (`:13`), a prefix ban through `ArchitectureRules.NoPackageVersionWithPrefix`
   (`ArchitectureRules.Governance.cs:51-52`, `:61`) that cites ADR-118. `PinnedPackageMajorBelow`
   is gone (1.328.0, `MMCA.Common/CHANGELOG.md:289`). The dependabot list no longer carries
   `MassTransit*` (`MMCA.Common/.github/dependabot.yml:58`, dropped in 1.316.0,
   `MMCA.Common/CHANGELOG.md:613`), so no remaining ignore is license-motivated.
4. Decision 3's consumer paragraph is rewritten: all four repos now subclass the base and run the ban
   themselves (Common `DependencyVersionTests.cs:10`, previously `:9`; ADC and Store `:10`; Helpdesk
   `:9`), replacing the claim that only MMCA.Common does because the rule fails on a pin it cannot
   find. Store and ADC declare no MassTransit entry; their emulator tier pins `Testcontainers.ServiceBus`
   4.17.0 and `Azure.Messaging.ServiceBus` 7.21.0 (`MMCA.ADC/Directory.Packages.props:115-116`,
   `MMCA.Store/Directory.Packages.props:116-117`), so the app-side v8 entries, their patch alignment
   and the transitive MassTransit references through `MMCA.Common.Infrastructure`, `MMCA.Common.Azure`
   and `MMCA.Common.Testing.Azure` are gone from the record.
5. **Context**, **Rationale** and **Trade-offs** speak of MassTransit as history, and **Rationale**
   describes the dependabot-plus-fitness pair as the pattern with no live instance. The Store and ADC
   `dependabot.yml` comments still exclude NuGet and cite the lockstep sweep but no longer mention
   MassTransit (`MMCA.ADC/.github/dependabot.yml:1-4`, `MMCA.Store/.github/dependabot.yml:6-8`), and
   with no app-side MassTransit entry left, the trade-off about entries outside the gate's reach is
   dropped.
6. **Transport exit options** is closed as history. The fifteen-file `using MassTransit` inventory
   described removed code (MMCA.Common has no such directive; `FaultIntegrationEventConsumer` is
   removed), and the transports moved to `Messaging/Transports/RabbitMq/` and
   `Messaging/Transports/PostgreSql/`. ADR-118's Amendment (2026-11-23) chose the raw-SDK option
   (`118-message-transport-library-policy.md:480`, `:483`), so **Related** no longer says no
   replacement is implemented. The section's supporting claim about MassTransit v8's community-support
   end date, an external maintainer statement, is dropped. The trial point and the proving ground
   stay, with current anchors; the trial point now also records that the `IBrokerTransport` contract
   changed in 1.316.0 (`Register` replaced `Configure`, `MaxRedeliveryDelay` added).
7. Anchors re-verified against current source: `DependencyInjection.Messaging.cs` `AddBrokerTransport`
   `:189`, `ResolveBrokerTransport` `:214`, `IsRabbitMq` `:216`, `IsPostgreSql` `:221`, the
   remedy text `:241-243` and the throw `:245-246` (previously `:159`, `:188`, `:190`, `:195`,
   `:219-220`); the
   `servicebus-emulator-smoke` job at `MMCA.ADC/.github/workflows/cross-service-tests.yml:160`
   (rationale from `:134`) and `MMCA.Store/.github/workflows/cross-service-tests.yml:168` (rationale
   from `:148`), previously `:146`, `:120-130` and `:146`, `:126-140`; the `cross-service-freshness`
   step at `MMCA.ADC/.github/workflows/deploy.yml:1374-1393` (window `:1387`, `same-run` `:1392`) and
   `MMCA.Store/.github/workflows/deploy.yml:1158-1177` (window `:1171`, `same-run` `:1176`),
   previously `:1282-1303` and `:1042-1063`, with the composite action now pinned at v1.335.0
   (`MMCA.ADC/.github/workflows/deploy.yml:1381`, `MMCA.Store/.github/workflows/deploy.yml:1165`,
   previously v1.313.0); the freshness-gate floor and greater-than comparison at
   `MMCA.Common/.github/actions/freshness-gate/action.yml:158-164` (previously `:143-145`; the
   description at `:25-26` is unchanged); the 2026-11-24 amendment's `release.yml` anchors now sit at
   `:125`, `:155`, `:414`, `:419` (previously `:85`, `:105`, `:311`, `:314`) and its `AGENTS.md`
   citation at `MMCA.Common/AGENTS.md:40` (previously `:39`), with `Directory.Build.props:87-90`
   unchanged. Anchors inside earlier revisions and amendments are left as recorded.

## Revision (2026-12-08)
Re-verified against current source (MMCA.Common, MMCA.ADC and MMCA.Store `main`).
The lockstep rule, the one-pass sweep, the ended MassTransit pin and the five-day `same-run`
broker-proof gate are unchanged. What moved is the line numbers the live sections cite, and the
version of the shared freshness composite action both consumers pin.

1. **Transport exit options** now says the `cross-service-freshness` step uses the composite action
   pinned at v1.340.0 in both consumers (`MMCA.ADC/.github/workflows/deploy.yml:1398`,
   `MMCA.Store/.github/workflows/deploy.yml:1165`), previously v1.335.0.
2. Anchors re-verified against current source: the 1.316.0 MassTransit-removal entry at
   `MMCA.Common/CHANGELOG.md:648` under the heading at `:646`, the dropped `MassTransit*` dependabot
   ignore at `:682` and the 1.328.0 `PinnedPackageMajorBelow` removal at `:358` (previously `:579`,
   `:577`, `:613`, `:289`); the messaging comment in `MMCA.Common/Directory.Packages.props:166-169`
   and `Azure.Messaging.ServiceBus` at `:175` (previously `:164-167`, `:173`); ADR-118's Amendment
   (2026-11-23) at `118-message-transport-library-policy.md:490`, the raw-SDK choice at `:493`
   (previously `:480`, `:483`); the ADC `servicebus-emulator-smoke` job at
   `MMCA.ADC/.github/workflows/cross-service-tests.yml:169`, rationale from `:143` (previously `:160`,
   `:134`); the ADC `cross-service-freshness` step at `MMCA.ADC/.github/workflows/deploy.yml:1391-1410`
   (window `:1404`, jobs `:1406-1408`, `same-run` `:1409`), previously `:1374-1393` (`:1387`,
   `:1389-1391`, `:1392`). The Store anchors are unchanged. Anchors inside earlier revisions and
   amendments (the `MMCA.Common/AGENTS.md` citation, now `:41`, and `PublicAPI.Shipped.txt`, now
   `:130`) are left as recorded.

## Revision (2026-12-18)
Re-verified against current source (MMCA.Common `main` at 1.346.0, MMCA.ADC and MMCA.Store `main`).
The lockstep rule, the one-pass sweep, the ended MassTransit pin and the five-day `same-run`
broker-proof gate are unchanged. What moved is the version of the shared freshness composite action
both consumers pin, and the MMCA.Common and ADR-118 line numbers the live sections cite.

1. **Transport exit options** now says the `cross-service-freshness` step uses the composite action
   pinned at v1.343.0 in both consumers (`MMCA.ADC/.github/workflows/deploy.yml:1398`,
   `MMCA.Store/.github/workflows/deploy.yml:1165`), previously v1.340.0.
2. Anchors re-verified against current source: the 1.316.0 MassTransit-removal entry at
   `MMCA.Common/CHANGELOG.md:756` under the heading at `:754`, the dropped `MassTransit*` dependabot
   ignore at `:790` and the 1.328.0 `PinnedPackageMajorBelow` removal at `:466` (previously `:648`,
   `:646`, `:682`, `:358`); the messaging comment in `MMCA.Common/Directory.Packages.props:172-175`
   and `Azure.Messaging.ServiceBus` at `:181` (previously `:166-169`, `:175`); in
   `DependencyInjection.Messaging.cs`, `AddBrokerTransport` `:208`, `ResolveBrokerTransport` `:233`,
   `IsRabbitMq` `:235`, `IsPostgreSql` `:240`, the remedy text `:260-262` and the throw `:264-265`
   (previously `:189`, `:214`, `:216`, `:221`, `:241-243`, `:245-246`); ADR-118's Amendment
   (2026-11-23) at `118-message-transport-library-policy.md:503`, the raw-SDK choice at `:506`
   (previously `:490`, `:493`). The consumer workflow and props anchors are unchanged. Anchors inside
   earlier revisions and amendments are left as recorded.

## Related
ADR-015 (the fitness-function posture the license-pin pattern follows), ADR-003 / ADR-006 (the
outbox and database-per-service flows the broker transports carry).
[ADR-118](118-message-transport-library-policy.md) owns the transport-library decision and the
`MassTransit*` ban; its Amendment (2026-11-23) adopted native transports over the vendor SDKs, which
ended the MassTransit-v8 pin this record used to carry.
