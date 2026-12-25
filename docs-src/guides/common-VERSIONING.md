# Versioning & Breaking-Change Policy

_As of: 2026-12-24 (framework v1.354.0)._

MMCA.Common publishes its NuGet packages (the authoritative list and count live in
[FACTS.md](https://github.com/ivanball/MMCA.Common/blob/main/FACTS.md)) versioned and released
**together** as a single unit. They share one version number so a consumer never has to reason about cross-package
compatibility. (`MMCA.Common.UI.Maui` rides the same tag but is built and packed by a dedicated
windows job in `release.yml`, since its MAUI target frameworks cannot build on the ubuntu runner.) The
`MMCA.Templates` package is versioned and released separately, from the MMCA.Helpdesk repository.

Every release goes to **two registries** ([ADR-053](../adr/053-dual-registry-package-publishing.md)):
nuget.org (the public install path, credential-free) and GitHub Packages (retained as a mirror, and the only home of versions
predating nuget.org publishing, which were not backfilled). One tag drives both pushes. The nuget.org
push authenticates with **OIDC trusted publishing**, not a stored API key: each publishing job mints a
short-lived key immediately before the push, so no long-lived nuget.org key exists in the repository. The
publishing jobs run in the `release` environment, which waits for a reviewer's approval.

## Semantic Versioning

Versions follow [SemVer 2.0](https://semver.org/): `MAJOR.MINOR.PATCH`:

- **MAJOR**: reserved (see "Breaking changes within 1.x" below).
- **MINOR**: new capability, and the channel breaking changes currently ship in.
- **PATCH**: backward-compatible bug fix.

A release version is the git tag of the form `vMAJOR.MINOR.PATCH`
(e.g. `v1.354.0`): `release.yml` strips the `v` and passes it as the build and package version
(`-p:Version`, `-p:PackageVersion`). Every other build, local or PR CI, carries the `0.0.0-dev`
placeholder from `Directory.Build.props`, so no build depends on git history. There is no hand-edited
release version property; tag a commit on merged `main` and the release workflow packs and pushes. It
refuses to publish a tag that is not three plain numbers, whose commit is not reachable from `origin/main`, or
whose version has no section in `CHANGELOG.md`. After both registries have the packages it creates the GitHub
release from that section.

## Supported .NET versions

Every library package is built for `net10.0` and `net11.0` and carries one `lib/` folder for each
(`MMCA.Common.UI.Maui` carries the matching MAUI platform targets). The list is `MmcaNetVersions` in
`build/Frameworks.props`, and the public API is the same on both. MMCA.ADC runs `net11.0` and keeps a `net10.0`
build line; MMCA.Store and MMCA.Helpdesk run `net10.0`.

## What counts as breaking

A change is **breaking** if it is any of:

- Removing or renaming a public type/member, or changing a signature.
- Changing the meaning of an existing configuration key, or changing a default in a way that
  alters runtime behavior for an unchanged consumer (e.g. the `Outbox:RetentionDays` default,
  call these out in [CHANGELOG.md](https://github.com/ivanball/MMCA.Common/blob/main/CHANGELOG.md) and, when a
  consumer can notice them, in the upgrade guide).
- Tightening a base-class contract (e.g. making a virtual member abstract, or a factory now
  returning `Result<T>` where it returned a bare entity).
- Removing or narrowing a supported transport/provider/data-source engine, or dropping a target framework.
- Adding a rule to a shipped test base (`MMCA.Common.Testing.*`) that can fail an unchanged consumer's build.

Additive, opt-in changes (new settings with safe defaults, new overloads, new interfaces) are not
breaking.

One part of this list is enforced by the build. Every package except `MMCA.Common.UI.Maui` declares its public
surface in `PublicAPI.Shipped.txt` and `PublicAPI.Unshipped.txt`, and the build fails when a public member is
added or removed without a matching line, so a signature change is always visible in the pull request. Changed
defaults, changed meanings and new test rules have no such check: the author records them in the changelog.

## Breaking changes within 1.x

**Breaking changes ship as MINOR bumps, not MAJOR ones**, and the version number is therefore not a
reliable breakage signal on its own. This is deliberate and follows from the lockstep model: the
framework and every first-party consumer are released and swept by the same owner in one pass
([ADR-016](../adr/016-lockstep-versioning-masstransit-pin.md)), so a removal is only ever observed
together with the change set that fixes it. Two examples: `v1.79.0` renamed the Aspire.Hosting
extension `WithDataSource` to `WithSQLServerDataSource`, and `v1.123.0` removed the
`IIntegrationEventPublisher` interface and its `IntegrationEventPublisher` adapter outright, callers
moving to `IEventBus`.

**What this means for you:** read the
[CHANGELOG](https://github.com/ivanball/MMCA.Common/blob/main/CHANGELOG.md) before every bump, not
just before a major one. A release that contains a breaking change marks each one in bold (**Breaking**, with
the package it affects), in recent entries under a **Breaking** heading at the top. For almost every
release that breaks a consumer (v1.183.0 onward; 1.254.0 and 1.301.0 are described only in the changelog), the repo root
[UPGRADING.md](https://github.com/ivanball/MMCA.Common/blob/main/UPGRADING.md) keeps the full
old-to-new map per release, the mechanical fix, and the behavior changes a consumer can notice. Pin an exact version and upgrade deliberately; do not use a floating version range.

## Consumer rollout

Per project convention, framework upgrades are **swept across all consumers in one pass**:
there are no opt-in flags or phased rollouts for a MMCA.Common change. When a release contains a
breaking change, the consuming repos (MMCA.ADC, MMCA.Store, MMCA.Helpdesk) are updated in the same
sweep: one version bump covers every `MMCA.Common.*` entry in a repo. MMCA.Helpdesk is the early gate, because
it builds against framework source: a required check on every MMCA.Common code pull request (`Consumer source
build (Helpdesk)`) builds and tests it against the change. For a breaking change the check uses the Helpdesk
branch with the same name as the pull request branch, when there is one, so the replacement API is proven
before the packages are cut. A second required check packs the packages and consumes them from a local feed.

## Deprecation

There is **no `[Obsolete]` grace period** today. Because the lockstep sweep updates every first-party
caller, a superseded API is removed in the release that supersedes it rather
than marked obsolete and carried. `[Obsolete]` is reserved for cases where the compiler warning is
the point (steering authors away from a pattern that still compiles), not a removal countdown. One use exists
in the framework source: the `ILoginProtectionService` overloads without the client address, which point to the
overloads that take it.

The replacement is named in the CHANGELOG entry or in `UPGRADING.md` alongside the removal. The trigger that ends
this policy is a first external adopter: a nuget.org dependent outside the ivanball repositories, or
a signed client engagement. When it fires, this page is revised first, before any release relies on
the change, to adopt:

- **Scheduled MAJOR releases.** Breaking changes are batched into a scheduled MAJOR release instead of
  shipping in a MINOR.
- **A one-release `[Obsolete]` window** for removed members and types where C# allows it. A namespace
  move cannot carry one.
- **The Infrastructure package split re-opened.** It is recorded as FR-1 in the
  [remediation backlog](../governance/common-RemediationBacklog.md), which already names an external
  adopter as its re-open trigger.
- **Supported extension points marked** on the public base classes.
- **Stable diagnostic IDs** for framework startup and configuration errors.

## Supply chain

- All package versions are centrally pinned (`Directory.Packages.props`).
- NuGet **lock files** are committed for reproducible restores.
- No messaging library: the broker transports are framework code over the vendor SDKs, and
  `MassTransit` is **banned** outright, enforced by a fitness test that fails the build on any
  `MassTransit*` pin, not just a comment
  ([ADR-118](../adr/118-message-transport-library-policy.md)).
- Two **CycloneDX SBOMs** are produced at release (the main package set and `MMCA.Common.UI.Maui`) and attached
  to the GitHub release. The packages and the SBOMs carry **build provenance attestations**.
- Dependency vulnerabilities, transitive ones included, are audited in CI and again at release; a known
  advisory fails the job.
