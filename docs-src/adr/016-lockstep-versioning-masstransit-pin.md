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
Revised 2027-01-01: Decision 3 lists five semver-major dependabot ignores and three version-range ones
(`Xamarin.Firebase.Messaging` moved to a range, `ModelContextProtocol.AspNetCore` is new), **Transport
exit options** records that in ADC the two broker jobs are also required pull-request checks while in
Store only the recency gate enforces them, and **Rationale** says MassTransit v9 was pulled in twice,
while CI started no broker.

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
   (`MMCA.Common/.github/workflows/release.yml`) while every other build carries the
   `0.0.0-dev` placeholder (`MMCA.Common/Directory.Build.props`); a release tags every package (see `FACTS.md` for the authoritative list and count)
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
   (`Website/docs-src/guides/common-VERSIONING.md`). It is safe because every first-party
   caller moves in the same change set, an API removal is proven against Helpdesk's source build
   first (`common-VERSIONING.md`), and there is no `[Obsolete]` grace period to keep in step
   (`common-VERSIONING.md`).
3. **Pin a commercial-license dependency below its paid major, enforced by a fitness function.**
   The pattern: a fitness test parses `Directory.Packages.props` and fails the build when a pinned
   package reaches the major where its licensing changes (ADR-015), and the same major is mirrored
   as a dependabot ignore so the bump is never even proposed. **No instance applies today.**
   MassTransit below major 9 was the last one (v9 demands `MT_LICENSE` at startup, so every
   broker-enabled host crashed without one), and it ended when MassTransit left the framework in
   MMCA.Common 1.316.0: the four broker transports are now framework code over the vendor SDKs
   (`MMCA.Common/CHANGELOG.md`, under the 1.316.0 heading), and the transport-library
   decision is [ADR-118](118-message-transport-library-policy.md)'s (Amendment 2026-11-23). No `MassTransit*` `PackageVersion` remains in Common
   (`MMCA.Common/Directory.Packages.props`; the native Service Bus SDK is pinned),
   and the `MassTransit*` dependabot ignore went with it (`MMCA.Common/CHANGELOG.md`).
   SixLabors.ImageSharp, the earlier second instance (gated below major 4), left in v1.258.0. The
   fitness function that remains is a ban, not a ceiling: `DependencyVersionTestsBase` holds one
   test, `MassTransit_MustNotBeReferenced`, which fails on any `PackageVersion` whose id starts with
   `MassTransit`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/DependencyVersionTestsBase.cs`, the test, the call, over `ArchitectureRules.NoPackageVersionWithPrefix`, `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Governance.cs`); the ban is owned by ADR-118, not by this record. The pin-a-major helper this pattern used,
   `ArchitectureRules.PinnedPackageMajorBelow`, was removed in 1.328.0 once it had no use
   (`MMCA.Common/CHANGELOG.md`), so a new license-boundary pin would bring its own rule. None of
   the entries under `ignore:` (`MMCA.Common/.github/dependabot.yml`) is license-motivated, and none
   has a fitness test. `Microsoft.VisualStudio.Threading.Analyzers`, `StackExchange.Redis`,
   `Microsoft.EntityFrameworkCore*`, `Microsoft.Data.Sqlite` and `Npgsql*` are semver-major ignores
   that hold back breaking, build-constrained or NU1202 majors. Three more are version ranges:
   `Xamarin.Firebase.Messaging` and `Xamarin.AndroidX.Biometric`, whose newer versions fail the
   `net10.0-android` restore with NU1608, and `ModelContextProtocol.AspNetCore`, whose newer versions
   require `Microsoft.Extensions.*` 11.x on `net10.0` as well.

   All four repos subclass the base, so each runs the ban against its own
   `Directory.Packages.props`
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/DependencyVersionTests.cs`, `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Layering/DependencyVersionTests.cs`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Layering/DependencyVersionTests.cs`, `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Governance/DependencyVersionTests.cs`).
   Store and ADC declare no MassTransit entry: their Service Bus emulator test tier pins
   `Testcontainers.ServiceBus` 4.17.0 and `Azure.Messaging.ServiceBus` 7.21.0 under a comment saying no
   MassTransit package is pinned anywhere (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`).

## Rationale
- **One version, one compatibility story.** Lockstep removes the N-package matrix: "everything on
  `vX.Y.Z`" is the only supported combination, which is the right trade for a small team.
- **No skew.** Sweeping all consumers at once keeps the framework and both apps converged rather than
  drifting across releases.
- **A license pin is a build gate, not a comment.** A blanket "update all packages" sweep does not
  read license terms. MMCA.Common's pins moved to MassTransit v9 twice (while it was still a
  dependency), and because CI started no broker at the time, nothing in the build exercised the
  license check that would crash every broker-enabled host at startup. What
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
  the github-actions and docker ecosystems only (`MMCA.ADC/.github/dependabot.yml`, `MMCA.Store/.github/dependabot.yml`), whose own comment says NuGet is deliberately
  excluded because package versions are centrally pinned and `MMCA.Common.*` bumps happen only
  through this ADR's lockstep sweep (`MMCA.ADC/.github/dependabot.yml`, `MMCA.Store/.github/dependabot.yml`). Every other app-side package bump is therefore a hand
  edit, plus review.

## Transport exit options
This section is closed. It tracked the move off MassTransit v8, and the move is done: MMCA.Common 1.316.0 removed MassTransit and ships the
four broker transports as framework code over the vendor SDKs behind the unchanged `IMessageBus`
(`MMCA.Common/CHANGELOG.md`). [ADR-118](118-message-transport-library-policy.md) owns that
decision; its Amendment (2026-11-23) reverses its decision 4 and chooses the raw-SDK option over
Wolverine (`118-message-transport-library-policy.md`). Of the three candidates first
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
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`) before
`AddBrokerMessaging`, which `ResolveBrokerTransport` finds by its provider name after the
two built-in branches (`IsRabbitMq`, `IsPostgreSql`). When no transport by that
name is registered, registration throws with a remedy that names the adapter package and
its registration call for a known adapter name, and `AddBrokerTransport` otherwise. The
`IBrokerTransport` contract itself changed in 1.316.0: `Configure(IBusRegistrationConfigurator,
BrokerTransportContext)` became `Register(IServiceCollection, BrokerTransportContext)` and
`MaxRedeliveryDelay` was added
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/IBrokerTransport.cs`; `MMCA.Common/CHANGELOG.md`).

The proving ground also remains: both consumers' nightlies run an Azure Service Bus emulator smoke against
their real integration-event contracts, and the tier is authoritative rather than advisory
(`MMCA.ADC/.github/workflows/cross-service-tests.yml` and the equivalent `servicebus-emulator-smoke` job in
`MMCA.Store/.github/workflows/cross-service-tests.yml`; the deploy-side halves are recorded in ADR-066 and
ADR-064). In ADC the tier is a merge gate as well: the workflow also runs on every pull request to `main`,
and `cross-service` and `servicebus-emulator-smoke` are required checks (`MMCA.ADC/CONTRIBUTING.md`). In
Store the workflow runs only on its weeknight schedule and on dispatch, and neither job is a required
check, so there only the deploy gate enforces it. The deploy gate is a recency gate, not a per-run one:
`cross-service-freshness` requires the
`cross-service` and `servicebus-emulator-smoke` jobs to have both succeeded in one completed run of
`cross-service-tests.yml` (whatever triggered it, so a dispatched green run counts too, and in ADC a green
pull-request run) within `window-days:
'5'` (`MMCA.ADC/.github/workflows/deploy.yml`; `MMCA.Store/.github/workflows/deploy.yml`), through the shared
composite action, which each `deploy.yml` pins by commit SHA. The proof's age is floored to whole days and the gate fails only
when that age exceeds the window (`MMCA.Common/.github/actions/freshness-gate/action.yml`), so a red nightly
blocks a deploy only once the last run green on both jobs is six or more whole days old.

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
(`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`), and Store's emulator-tier comment, which named 8.5.10, now names the pin
without a patch number (`MMCA.Store/Directory.Packages.props`). `MMCA.Common.Infrastructure` references all three
MassTransit packages, so `MassTransit.Azure.ServiceBus.Core` also flows transitively
(`MMCA.Common.Infrastructure.csproj`). The Store and ADC `dependabot.yml` files now also
manage the docker ecosystem, still excluding NuGet (`MMCA.ADC/.github/dependabot.yml`, `MMCA.Store/.github/dependabot.yml`). The transport wiring lives in
`DependencyInjection.Messaging.cs`, and RabbitMQ second-level redelivery is opt-in behind
`EnableDelayedRedelivery` (default false), while Service Bus applies it unconditionally
(`DependencyInjection.Messaging.cs`). The `Directory.Packages.props`,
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
  (`FaultIntegrationEventConsumer.cs`) and the explicit `IEndpointRegistrationConfigurator`
  implementation (`IntegrationEventConsumerExtensions.cs`), which matter when sizing a
  hand-written adapter.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The pin, the gate and the dependency set are unchanged: MassTransit stays
below major 9, ImageSharp below major 4, and all three repos sit on MassTransit 8.5.11
(`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`,
`MMCA.Store/Directory.Packages.props`). The gate itself did not change (`window-days: '5'` with
`required-jobs-mode: same-run` was already in place); what changed is this record's description of it.

1. **Transport exit options** no longer says a transport regression blocks the next deploy. The
   `cross-service-freshness` step is a recency gate: it passes on the newest completed run of
   `cross-service-tests.yml` (any trigger, so a dispatched green run counts) in which
   `cross-service` and `servicebus-emulator-smoke` both succeeded within `window-days: '5'`
   (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`),
   with the age floored to whole days and compared as greater-than
   (`MMCA.Common/.github/actions/freshness-gate/action.yml`), so a red nightly
   blocks a deploy only once that last proving run is six or more whole days old
   (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`).
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The pin, the gate and the dependency set are unchanged: MassTransit stays
below major 9 and ImageSharp below major 4 in the fitness function, and all three repos sit on MassTransit
8.5.11 (`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`,
`MMCA.Store/Directory.Packages.props`). What moved is the dependabot half of the ImageSharp pin: MMCA.Common #576
(2026-10-21) replaced its semver-major ignore with a version range and rewrote its comment, so the record
follows.

1. Decision 3 no longer says each gated package is mirrored as a dependabot major-update ignore,
   which was accurate until #576. Of the two gated packages only MassTransit still is
   (`update-types: ["version-update:semver-major"]`, `MMCA.Common/.github/dependabot.yml`);
   ImageSharp is now ignored by the version range `>= 3.2.0`, which tightens the
   dependabot side from v3 to 3.1.x and is tighter than the major-4 gate.
2. Decision 3 now discloses that source is internally inconsistent about ImageSharp licensing:
   `MMCA.Common/.github/dependabot.yml` says 3.2.0+ already requires a commercial key at build
   time, while `DependencyVersionTestsBase.cs`, `MMCA.Common/Directory.Packages.props`
   and `MMCA.Common/Directory.Build.props` place the licensing line at v4, and the gate
   checks only major below 4. The HELD comment (`Directory.Packages.props`) treats
   the Split License as within the commercial-package exclusion. The record states these and does
   not adjudicate; which is right is an external licensing fact. Under the dependabot reading, a
   hand edit to 3.2.x passes the gate and is stopped by the build itself, not by the dependabot range,
   and **Rationale** now says the gate reads majors only.
3. The code references in this ADR were re-checked against the source. The freshness-gate floor and comparison
   (`MMCA.Common/.github/actions/freshness-gate/action.yml`) are unchanged.

## Revision (2026-10-25, ImageSharp leaves the framework)
Re-verified against current source (MMCA.Common `main` at v1.260.0, MMCA.ADC and MMCA.Store `main`).
The MassTransit ceiling is unchanged: every MassTransit package Common pins stays below major 9, and
all three repos sit on MassTransit 8.5.12 (`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`). What moved
is the second instance of the pattern, which no longer exists.

1. **SixLabors.ImageSharp is gone from the framework.** v1.258.0 (MMCA.Common #603) moved image
   normalization from ImageSharp to SkiaSharp (MIT) and removed, with the package,
   `DependencyVersionTestsBase.ImageSharp_MustNotExceed_MajorVersion3`, `ImageSharpPackageIds` and
   the five ImageSharp `NuGetAuditSuppress` entries (`MMCA.Common/CHANGELOG.md`, `MMCA.Common/UPGRADING.md`). The dependabot ignore went with it: the only package-specific
   license ignore left is `MassTransit*` (`MMCA.Common/.github/dependabot.yml`), and
   `MMCA.Common/Directory.Build.props` now says no NuGet advisory is accepted. v1.259.0
   (MMCA.Common #608) then removed image processing from the framework altogether, SkiaSharp
   included, because its native libraries were copied into every project referencing
   `MMCA.Common.Infrastructure` and ran consumer CI runners out of disk (`MMCA.Common/CHANGELOG.md`).
2. Decision 3, **Rationale** and **Trade-offs** therefore name MassTransit as the only gated
   package. The general rule is unchanged: a license-boundary major is pinned with a fitness test
   plus a dependabot ignore. The licensing inconsistency the 2026-10-21 revision disclosed (whether
   ImageSharp 3.2.0+ or only v4 needed a key) is moot with the package gone, so Decision 3 no longer
   carries it.
3. The MassTransit gate itself widened in v1.258.0: `MassTransitPackageIds` now also lists
   `MassTransit.AmazonSQS` and `MassTransit.SqlTransport.PostgreSQL`, so it reads five ids
   (`DependencyVersionTestsBase.cs`; `MMCA.Common/CHANGELOG.md`).
4. `MMCA.Common.Infrastructure.csproj` references `MassTransit`, `MassTransit.RabbitMQ` and
   `MassTransit.SqlTransport.PostgreSQL`; `MassTransit.Azure.ServiceBus.Core` now flows from
   `MMCA.Common.Azure.csproj` and `MMCA.Common.Testing.Azure.csproj`.

## Revision (2026-10-26)
Re-verified against current source (MMCA.Common `main` at v1.261.0, MMCA.ADC and MMCA.Store `main`).
The pin, the gate and the dependency set are unchanged, and so are the three candidates and their
ordering under ADR-118. What moved is the shape of the transport layer this record inventories: the
broker transports now sit behind an `IBrokerTransport` extension point with Azure Service Bus and
Amazon SQS shipped as adapter packages, so **Transport exit options** is restated.

1. The `using MassTransit` surface is now fifteen files across four packages (eleven in
   `MMCA.Common.Infrastructure`, two in `MMCA.Common.Azure`, one in `MMCA.Common.Aws`, one in
   `MMCA.Common.Testing.Azure`), which supersedes the nine-file, two-package figure. The four added
   Infrastructure files are `Messaging/Transports/IBrokerTransport.cs`,
   `BrokerTransportPolicies.cs`, `RabbitMqBrokerTransport.cs` and `PostgreSqlBrokerTransport.cs`;
   `AzureServiceBusTransport.cs` and `AmazonSqsTransport.cs` are the adapters; the emulator pair
   moved to `MMCA.Common.Azure/Messaging/ServiceBusEmulatorSupport.cs` and
   `MMCA.Common.Testing.Azure/Fixtures/ServiceBusEmulatorFixtureBase.cs`. Application, Domain and
   Shared still reference no MassTransit type.
2. The trial point is no longer a new case in a `MessageBusProvider` switch inside
   `ConfigureBrokerTransport` (neither exists): it is an `IBrokerTransport` registered through
   `AddBrokerTransport` (`DependencyInjection.Messaging.cs`) and resolved by provider name in
   `ResolveBrokerTransport` (built-in branches and the throw),
   with the built-in provider names as string constants in
   `Messaging/Transports/MessageBusProviders.cs` and each adapter carrying its
   own (`AzureServiceBusTransport.cs`). A
   candidate now ships beside four broker transports, not two.
3. Candidate 3's retry and redelivery description now points at the shared policy class
   (`BrokerTransportPolicies.cs`) and the per-transport switch
   (`RabbitMqBrokerTransport.cs` opt-in behind `EnableDelayedRedelivery`, `MessageBusSettings.cs`, default false; `AzureServiceBusTransport.cs` unconditional). The
   opt-in versus unconditional semantics are unchanged.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source (MMCA.Common, MMCA.ADC and MMCA.Store `main`, consumers on 1.265.1). The
pin, the gate and the dependency set are unchanged: the one gated test is
`MassTransit_MustNotExceed_MajorVersion8` over five package ids with an exclusive ceiling of 9
(`DependencyVersionTestsBase.cs`), and all three repos sit on MassTransit 8.5.12
(`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`,
`MMCA.Store/Directory.Packages.props`). What moved is two statements of fact in **Decision**.

1. Decision 3 no longer says `MassTransit*` is the only package ignore under `ignore:`.
   `MMCA.Common/.github/dependabot.yml` lists five semver-major ignores: `MassTransit*`,
   `Microsoft.VisualStudio.Threading.Analyzers`, `Microsoft.OpenApi`,
   `StackExchange.Redis` and `MessagePack`. `MassTransit*` is the only
   license-motivated one and the only one paired with a fitness test, which is how the 2026-10-25
   revision already worded it; Decision 3 now uses that wording.
2. Decision 3 no longer says ADC's emulator-tier comment names 8.5.11 above an 8.5.12 entry. The
   comment now reads "matches MMCA.Common's lockstep MassTransit 8.5.12 pin"
   (`MMCA.ADC/Directory.Packages.props`) above the 8.5.12 entry, so the two agree. It
   still carries a patch number, unlike Store's (`MMCA.Store/Directory.Packages.props`), and
   the gate still reads only Common's props, so alignment remains a convention.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source (MMCA.Common `main`, MMCA.ADC and MMCA.Store `main`, consumers on 1.315.0).
The pin, the gate and the dependency set are unchanged: `MassTransit_MustNotExceed_MajorVersion8` still reads
five package ids against an exclusive ceiling of 9 (`DependencyVersionTestsBase.cs`), and all three repos sit
on MassTransit 8.5.12 (`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`,
`MMCA.Store/Directory.Packages.props`). What moved is one statement of fact in **Decision**.

1. Decision 3 no longer says there are four other semver-major ignores including `MessagePack`.
   `MessagePack` is no longer under `ignore:` (`MMCA.Common/.github/dependabot.yml`). The seven
   other semver-major ignores are `Microsoft.VisualStudio.Threading.Analyzers`,
   `Microsoft.OpenApi`, `StackExchange.Redis`, `Xamarin.Firebase.Messaging`, `Microsoft.EntityFrameworkCore*`, `Microsoft.Data.Sqlite` and
   `Npgsql*`, eight with `MassTransit*`; `Xamarin.AndroidX.Biometric` is a
   version-range ignore (`>= 1.1.0.31`), not a semver-major one. Every other comment gives a
   build-constraint, breaking-change, NU1608 or NU1202 reason, so `MassTransit*` is still the only
   license-motivated ignore and the only one paired with a fitness test.
2. **Transport exit options** is unchanged in substance. Both consumers' `cross-service-freshness`
   steps still require `cross-service` and `servicebus-emulator-smoke` in the same run within
   `window-days: '5'`, and both now reference the shared composite action pinned at a commit SHA
   tagged v1.313.0 (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`) rather than a branch.
3. The code references in this ADR were re-checked against the source.

## Amendment (2026-11-24): the tag is the version, without MinVer
**Decision.** The lockstep rule is unchanged: one `vX.Y.Z` tag versions every `MMCA.Common.*` package.
What changes is how the tag reaches the build. MinVer is no longer referenced; `release.yml` passes the
tag as `-p:Version` to the build and `-p:PackageVersion` to the pack
(`MMCA.Common/.github/workflows/release.yml`; the MAUI job the same),
and every other build, local or PR CI, carries the `0.0.0-dev` placeholder from
`MMCA.Common/Directory.Build.props`, so no build depends on git history
(`MMCA.Common/AGENTS.md`). "MinVer, derived from a single `vX.Y.Z` git tag" in Decision 1 reads as
"the single `vX.Y.Z` git tag, passed to the release build".

**Dependabot.** With `Microsoft.OpenApi` no longer pinned or referenced directly (MMCA.Common 1.318.0:
`Microsoft.AspNetCore.OpenApi` requires a patched version itself), its semver-major ignore is gone. The
remaining semver-major ignores are `Microsoft.VisualStudio.Threading.Analyzers`
(`MMCA.Common/.github/dependabot.yml`), `StackExchange.Redis`, `Xamarin.Firebase.Messaging`,
`Microsoft.EntityFrameworkCore*`, `Microsoft.Data.Sqlite` and `Npgsql*`, with `Xamarin.AndroidX.Biometric`
held by a version range; none is license-motivated now that `MassTransit*` is gone. Decision 3 is corrected in
place to drop `Microsoft.OpenApi`.

## Revision (2026-12-06)
Re-verified against current source (MMCA.Common `main` at 1.338.0, MMCA.ADC, MMCA.Store and
MMCA.Helpdesk `main`). The lockstep rule and the one-pass sweep (Decisions 1 and 2) are unchanged.
What moved is everything this record said about MassTransit: the library left the workspace in
MMCA.Common 1.316.0, as the 2026-11-23 amendment anticipated, so the live sections now describe the
pin as ended and link ADR-118 for the transport-library decision. The file name is unchanged.

1. The title drops "and the MassTransit-v8 Pin" and reads **Lockstep Package Versioning**.
2. Decision 1 no longer names MinVer, which no project, props or targets file in MMCA.Common
   references. The version is the `vX.Y.Z` tag passed explicitly (`MMCA.Common/.github/workflows/release.yml`, build `-p:Version`, pack `-p:PackageVersion`; the MAUI job),
   and every other build carries `0.0.0-dev` (`MMCA.Common/Directory.Build.props`), as the
   2026-11-24 amendment records.
3. Decision 3 keeps the license-pin pattern but states that no instance applies. No `MassTransit*`
   `PackageVersion` exists in MMCA.Common, MMCA.ADC or MMCA.Store (`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`), and
   no project in MMCA.Common references a MassTransit package; the ids appear only in ban rules,
   their comments and the ban test's name (`Source/Build/MMCA.Common.LayerEnforcement.targets`, `Source/Build/MMCA.Common.Shared.targets`, and in
   `MMCA.Common.Testing.Architecture`: `Rules/Layering/ArchitectureRules.CloudVendors.cs`, `Rules/Layering/ArchitectureRules.Transport.cs`, `Bases/Layering/MicroserviceExtractionTestsBase.cs`, `Bases/Governance/DependencyVersionTestsBase.cs` and `PublicAPI.Shipped.txt`). The gate is no longer `MassTransit_MustNotExceed_MajorVersion8` over five ids with a
   ceiling of 9: `DependencyVersionTestsBase` (19 lines) holds only `MassTransit_MustNotBeReferenced`, a prefix ban through `ArchitectureRules.NoPackageVersionWithPrefix`
   (`ArchitectureRules.Governance.cs`) that cites ADR-118. `PinnedPackageMajorBelow`
   is gone (1.328.0, `MMCA.Common/CHANGELOG.md`). The dependabot list no longer carries
   `MassTransit*` (`MMCA.Common/.github/dependabot.yml`, dropped in 1.316.0, `MMCA.Common/CHANGELOG.md`), so no remaining ignore is license-motivated.
4. Decision 3's consumer paragraph is rewritten: all four repos now subclass the base and run the ban
   themselves (Common `DependencyVersionTests.cs`, previously; ADC and Store; Helpdesk), replacing the claim that only MMCA.Common does because the rule fails on a pin it cannot
   find. Store and ADC declare no MassTransit entry; their emulator tier pins `Testcontainers.ServiceBus`
   4.17.0 and `Azure.Messaging.ServiceBus` 7.21.0 (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`), so the app-side v8 entries, their patch alignment
   and the transitive MassTransit references through `MMCA.Common.Infrastructure`, `MMCA.Common.Azure`
   and `MMCA.Common.Testing.Azure` are gone from the record.
5. **Context**, **Rationale** and **Trade-offs** speak of MassTransit as history, and **Rationale**
   describes the dependabot-plus-fitness pair as the pattern with no live instance. The Store and ADC
   `dependabot.yml` comments still exclude NuGet and cite the lockstep sweep but no longer mention
   MassTransit (`MMCA.ADC/.github/dependabot.yml`, `MMCA.Store/.github/dependabot.yml`), and
   with no app-side MassTransit entry left, the trade-off about entries outside the gate's reach is
   dropped.
6. **Transport exit options** is closed as history. The fifteen-file `using MassTransit` inventory described
   removed code (MMCA.Common has no such directive; `FaultIntegrationEventConsumer` is removed), and the
   transports moved to `Messaging/Transports/RabbitMq/` and `Messaging/Transports/PostgreSql/`. ADR-118's
   Amendment (2026-11-23) chose the raw-SDK option (`118-message-transport-library-policy.md`), so **Related**
   no longer says no replacement is implemented. The section's supporting claim about MassTransit v8's
   community-support end date, an external maintainer statement, is dropped. The trial point and the proving
   ground stay; the trial point now also records that the `IBrokerTransport` contract changed in 1.316.0
   (`Register` replaced `Configure`, `MaxRedeliveryDelay` added).
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source (MMCA.Common, MMCA.ADC and MMCA.Store `main`). The lockstep rule, the
one-pass sweep, the ended MassTransit pin and the five-day `same-run` broker-proof gate are unchanged. What
moved is the version of the shared freshness composite action both consumers pin.

1. **Transport exit options** now says the `cross-service-freshness` step uses the composite action
   pinned at v1.340.0 in both consumers (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), previously v1.335.0.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source (MMCA.Common `main` at 1.346.0, MMCA.ADC and MMCA.Store `main`). The
lockstep rule, the one-pass sweep, the ended MassTransit pin and the five-day `same-run` broker-proof gate are
unchanged. What moved is the version of the shared freshness composite action both consumers pin.

1. **Transport exit options** now says the `cross-service-freshness` step uses the composite action
   pinned at v1.343.0 in both consumers (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), previously v1.340.0.
2. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source (MMCA.Common, MMCA.ADC and MMCA.Store `main`). The lockstep rule, the
one-pass sweep, the ended MassTransit pin and the five-day `same-run` broker-proof gate are unchanged. What
moved is the dependabot ignore list, where ADC enforces the broker proof, and the wording of the v9 history.

1. Decision 3 lists five semver-major ignores (`Microsoft.VisualStudio.Threading.Analyzers`,
   `StackExchange.Redis`, `Microsoft.EntityFrameworkCore*`, `Microsoft.Data.Sqlite`, `Npgsql*`) and three
   version-range ignores. `Xamarin.Firebase.Messaging` is now a range, like `Xamarin.AndroidX.Biometric`,
   and `ModelContextProtocol.AspNetCore` is a new range (`MMCA.Common/.github/dependabot.yml`). NU1608 is
   the reason for the two Android ranges only. None of the eight is license-motivated.
2. **Transport exit options** says that in ADC `cross-service` and `servicebus-emulator-smoke` also run on
   every pull request to `main` and are required checks
   (`MMCA.ADC/.github/workflows/cross-service-tests.yml`, `MMCA.ADC/CONTRIBUTING.md`), so a green
   pull-request run also refreshes the recency proof. Store runs the workflow on schedule and dispatch only
   (`MMCA.Store/.github/workflows/cross-service-tests.yml`), so its enforcement is the recency gate alone.
3. **Transport exit options** no longer names the release of the shared freshness composite action; each
   consumer's `deploy.yml` owns that pin.
4. **Rationale** says the MassTransit pins moved to v9 twice, not once, and that CI started no broker at
   the time. CI does now: MMCA.Common runs a RabbitMQ Testcontainers job (`rabbitmq-integration` in
   `MMCA.Common/.github/workflows/ci.yml`).

## Related
ADR-015 (the fitness-function posture the license-pin pattern follows), ADR-003 / ADR-006 (the
outbox and database-per-service flows the broker transports carry).
[ADR-118](118-message-transport-library-policy.md) owns the transport-library decision and the
`MassTransit*` ban; its Amendment (2026-11-23) adopted native transports over the vendor SDKs, which
ended the MassTransit-v8 pin this record used to carry.
