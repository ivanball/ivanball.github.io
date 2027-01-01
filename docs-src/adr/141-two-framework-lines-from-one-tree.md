# ADR-141: Two .NET Framework Lines From One Source Tree (net10.0 and net11.0)

## Status
Accepted (2026-11-10); amended 2026-11-11 (decision 8: the MAUI head follows the application
switch). Builds on [ADR-016](016-lockstep-versioning-masstransit-pin.md): the lockstep
release policy is unchanged, and one package version now carries assets for two target frameworks.
Revised 2026-11-23: decision 5 reversed (EF Core and Npgsql now follow the framework, 11.0.0 on
`net11.0` since v1.315.0), the rollback line's cross-major EF Core gap added to the open items, and
anchors refreshed.
Revised 2026-11-24: MMCA.Common 1.318.0 drops `MmcaOpenApiVersion` (Microsoft.OpenApi is no longer
pinned directly) and its own Pkcs audit-suppression pair; decision 4 and the pruning alternative are
corrected in place.
Revised 2026-12-06: the conditional count moves to twelve, the `net10.0` check's suite scope and the
model-drift omission's reason are corrected, the missing integration and E2E tiers join the open
items, MMCA.ADC's audit suppression is recorded as absent, and anchors are refreshed.
Revised 2026-12-08: the open item cites the release-blocking device check and the store state,
decision 6 records the ten required checks, and anchors are refreshed.
Revised 2026-12-18: the store half of the open item is closed (mobile 1.11.0, build 111, is live in
the stores) and its device half narrowed to the iOS launch and the full device walk of the R8 Android
build, the per-line versions and the SDK pin are updated to the current pins, MMCA.ADC's required
checks are eleven, and anchors are refreshed.
Revised 2026-12-30: decision 4 names the Serilog and Firebase Messaging properties of v1.361.0, and
the Firebase Messaging hold in the trade-offs is now a version per line.
Revised 2027-01-01: decision 8 no longer says the second line proves the mobile head compiles on
`net10.0` (no CI job builds it there), decision 4 names the MCP SDK property, decision 1 records
MMCA.Store's copy of the switch, the conditional count is dated, and the consequences describe the
mobile head in the stores without a version number.

## Context
.NET 11 shipped on 2026-11-10. The workspace had one target framework, `net10.0`, named once per
repo. Three forces met on that day:

- MMCA.ADC wants the newer runtime in production, and MMCA.Store and MMCA.Helpdesk are not moving
  yet, so the framework packages must serve consumers on either framework from one release.
- The owner's decision is that .NET 10 stays a permanent, first-class second line rather than a
  migration step, in one branch, with no long-lived release branch per framework.
- The .NET 11 SDK adds analyzer rules that fail untouched `net10.0` code (CA1307 on single-character
  string calls, the Blazor BL0012, BL0013 and BL0016 rules, IDE0005 on a using that became
  implicit), so a repo cannot take the SDK without an analyzer pass in the same change.

Two facts found on a throwaway spike branch constrain the design. `Npgsql.EntityFrameworkCore.PostgreSQL`
had only a release candidate for EF Core 11, and that candidate pins EF Core to exactly its own
version. And the C# 15 `union` and `closed` features compile for `net11.0` only, because `net10.0`
lacks the runtime types the compiler needs.

## Decision

**1. Libraries multi-target; applications switch.**
MMCA.Common names its frameworks once, in `MMCA.Common/build/Frameworks.props`
(`MmcaNetVersions` = `net10.0;net11.0`, `MmcaDefaultNet` = `net11.0`), and every packaged library and
its tests build for both (`MMCA.Common/Directory.Build.props`). Projects that are run rather than
referenced build for the newest framework only (`Frameworks.props`); the benchmark harness is
held on the oldest because no stable BenchmarkDotNet recognizes `net11.0` (`Frameworks.props`).
The one MAUI package derives its platform targets from the same list, so it carries the four MAUI
platforms once per framework
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/MMCA.Common.UI.Maui.csproj`).

An application does not multi-target. MMCA.ADC has one switch, `MmcaNet`, defaulting to `net11.0`
and overridable by `-p:MmcaNet=net10.0` or an environment variable
(`MMCA.ADC/Directory.Build.props`). Its hosts publish with no `-f` and each service
writes one committed OpenAPI document, so an application builds for exactly one framework at a time.
MMCA.Store carries the same switch, defaulting to `net10.0`, and builds no second line in CI
(`MMCA.Store/Directory.Build.props`).

**2. Version-specific code is forward-only.**
Only `#if NET11_0_OR_GREATER`, with the existing code as the `#else` branch where the block replaces
code, never `#if NET10_0` (`Frameworks.props`). A block that only adds something for `net11.0`, in
source or in a test, has no `#else`: the Zstandard provider in `WebApplicationBuilderExtensions.cs` and
the `CryptographicOperations.VerifyHmac` test in `KeyedHashingRuleTests.cs` are examples. Retiring a
framework is then: remove it from the list and delete the `#else` branches. The two PRs that
introduced the policy needed one conditional each
(`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/OpenApi/OpenApiBaselineTests.cs`, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`); everything else was written in a form
valid on both frameworks. MMCA.Common's packaged source has such conditionals in two files
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.cs`, `MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/Fallback/FallbackAuthorizationHandler.cs`);
the rest are in its tests. The `Program.cs` block is the only one in MMCA.ADC; MMCA.Store and
MMCA.Helpdesk have none.

**3. The public API is identical on both frameworks.**
No new gate is needed for this. Every packable project except `MMCA.Common.UI.Maui` carries one
`PublicAPI.Shipped.txt` checked by RS0016 and RS0017 at error severity
(`MMCA.Common/.editorconfig`, `MMCA.Common/Directory.Build.props`; the gate at
`MMCA.Common/Directory.Build.props`, the exclusion in the condition), and the
analyzer runs once per target framework against that same file. A member present on one framework
only fails the build on the other. `MMCA.Common.UI.Maui` is outside the gate, so its
surface on its eight
targets is not checked this way. A deliberate framework-only member would need a per-framework
PublicAPI file; none exists.

**4. A package that follows the framework takes its version from a property.**
`MmcaFrameworkVersion` (10.0.16 / 11.0.1) covers ASP.NET Core and the runtime
`Microsoft.Extensions.*` packages;
`MmcaMauiVersion` (10.0.130 / 11.0.20), `MmcaMauiToolkitVersion` (16.0.0 / 18.0.0) and
`MmcaAndroidBiometricVersion` (1.1.0.30 / 1.1.0.33) cover the MAUI train, and
`MmcaFirebaseMessagingVersion` (125.0.0.1 / 125.0.2) the Android push binding. `MmcaMcpVersion`
(2.4.1 / 2.5.0) covers `ModelContextProtocol.AspNetCore`, because 2.5.0 needs the 11.x
`Microsoft.Extensions.*` packages on `net10.0` too. `MmcaEfCoreVersion` and
`MmcaNpgsqlVersion` (decision 5), `MmcaExtensionsVersion`, `MmcaAspNetOAuthVersion` and
`MmcaSerilogExtensionsVersion` follow the same pattern (`MMCA.Common/Directory.Packages.props`
for `net10.0`, for `net11.0`).
Never a second `PackageVersion` item. A consumer that pins the same packages mirrors the properties
(`MMCA.ADC/Directory.Packages.props`).

**5. EF Core and Npgsql follow the framework (reversed 2026-11-23).**
`MmcaEfCoreVersion` is 10.0.16 on `net10.0` and 11.0.1 on `net11.0`, and `MmcaNpgsqlVersion` is
10.0.4 and 11.0.0 (`MMCA.Common/Directory.Packages.props`). A `net11.0` host runs
EF Core 11; a `net10.0` host runs EF Core 10. This shipped as a breaking change for `net11.0`
consumers in v1.315.0 (`MMCA.Common/CHANGELOG.md`). MMCA.ADC mirrors the EF Core property
(`MMCA.ADC/Directory.Packages.props`) and pins no Npgsql package.

**6. Both lines are gated.** MMCA.Common's test projects run on both frameworks, one CI leg per framework
(`build-and-test-tfm`, `MMCA.Common/.github/workflows/ci.yml`, matrix). MMCA.ADC adds a required check
(`MMCA.ADC/CONTRIBUTING.md`), `build-and-test-net10` (`MMCA.ADC/.github/workflows/deploy.yml`), which restores
from a second lock file set (`packages.net10.0.lock.json`, `MMCA.ADC/Directory.Build.props`; `deploy.yml`),
builds with analyzers at error severity (stated in the job comment), fails if the build did not target
`net10.0`, and runs the `CI.slnf` unit, architecture and bUnit suites. `CI.slnf` holds no integration or E2E
project, so the `net10.0` line runs neither tier.

**7. The second line is deployable.**
`deploy.yml` takes a `runtime` input (`MMCA.ADC/.github/workflows/deploy.yml`). Each
Dockerfile selects one of two digest-pinned runtime stages from one build argument
(`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Dockerfile`). A build for
the second line pushes its commit tag only, never `:latest`, and uses its own build cache reference.

**8. The MAUI head follows the application switch (2026-11-11).**
MMCA.ADC's mobile head targets `$(MmcaNet)-android` and the other platforms
(`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MMCA.ADC.UI.csproj`), so the store build comes from the
default `net11.0` line, and `-p:MmcaNet=net10.0` selects the `net10.0` targets. No CI job builds the
head on `net10.0`: `CI.slnf`, which `build-and-test-net10` builds, leaves the head out, and the one
workflow that compiles it builds `net11.0-android` only, weekly or on demand
(`MMCA.ADC/.github/workflows/maui-audit.yml`, `AUDIT_TFM`). The head has
a lock file per line like every other project. The Android target API level is pinned per line,
37 on `net11.0` and 36 on `net10.0` (`MMCA.ADC.UI.csproj`): each Android workload accepts only
its own level, and the .NET 11 one rejects 36.0 outright (NETSDK1140). Targeting 37 for the store
build, instead of compiling against 37 while still declaring 36, was the owner's choice.

## Rationale
One tree and one release line keep ADR-016 intact: there is still one version to bump and one sweep.
Multi-targeting is the right tool for a library, where each consumer picks an asset, and the wrong
one for an application, where the artifact (an image, a contract file) is singular. The forward-only
conditional makes the cost of the second line proportional to the number of places the frameworks
really differ: two when the policy landed, and fourteen conditional blocks as of 2027-01-01,
thirteen in MMCA.Common (ten of them in tests) and one in MMCA.ADC (decision 2).

## Trade-offs
- MMCA.Common's test run roughly doubles, and both repos carry more lock file content (MMCA.ADC
  carries two sets).
- The two lines no longer share an EF Core major (decision 5). A `runtime=net10.0` rollback runs
  EF Core 10 against databases the `net11.0` line migrated with EF Core 11.
  `build-and-test-net10` omits the EF model-drift gate because the migrations are one set shared by
  both lines, checked once on the default line (`MMCA.ADC/.github/workflows/deploy.yml`; the
  gate itself); no gate covers the cross-major rollback combination.
- The Blazor WebAssembly payload grew with the .NET 11 runtime: MMCA.ADC's compressed budget went
  from 5900 KB to 6510 KB (`MMCA.ADC/.github/workflows/deploy.yml`, the earlier budget noted).
- The MAUI package builds eight targets instead of four, and its Android bindings need a version
  per framework (decision 4). `Xamarin.Firebase.Messaging` is held at 125.0.0.1 on
  `net10.0`, where 125.0.1 fails the android restore (NU1608), and at 125.0.2 on `net11.0`, where
  125.1.0 deprecates the token calls the framework makes and 125.1.1.1 fails the restore as well
  (`MMCA.Common/Directory.Packages.props`, the pin comment).
- The store build and the second line declare different Android target levels (decision 8), so a
  device pass on one line does not cover the other's Android behaviour.
- One analyzer rule is suppressed on the head's windows target only: the .NET 11 WinRT analyzer
  rejects a collection expression whose target is a read-only interface (CsWinRT1032), and the
  spellings that avoid it trip other rules.
- One toolchain: a repo that builds MMCA.Common from source needs the .NET 11 SDK. All four repos
  pin 11.0.101 (`MMCA.Store/global.json`); MMCA.Store and MMCA.Helpdesk still target `net10.0`
  (`MMCA.Store/Directory.Build.props`, `MMCA.Helpdesk/Directory.Build.props`).
- Both frameworks reach end of support on the same date, so the second line buys consumer choice,
  not a longer support window.

## Alternatives rejected
- **Hold the MAUI head on `net10.0`, or fix it on `net11.0` regardless of the switch**
  (2026-11-11). The hold needed a list of the projects the head references, each built for both
  frameworks; fixing it on `net11.0` keeps that list, mirrored, on the second line. Following the
  switch deletes the list. Revisit only if a `net10.0` mobile build must be made impossible.
- **Compile against Android API 37 but keep declaring target 36** (2026-11-11). It builds (one
  suppressed warning, XA1006) and would have changed the .NET version only. Rejected by the owner's
  decision in favor of one level per line; the cost is that the first `net11.0` store build also
  opts into Android 17 behaviour and needs the full device checklist.
- **Multi-target the application hosts** (2026-11-10). `dotnet publish` in the Dockerfiles passes
  no framework, and the build-time OpenAPI writer has one output path per host. Revisit only if a
  host ever needs to ship both frameworks in one artifact.
- **A long-lived branch per framework** (2026-11-10). Every fix would land twice. Rejected by the
  owner's decision; revisit only if the two lines diverge enough that shared source stops paying.
- **EF Core 11 on `net11.0`** (2026-11-10; superseded 2026-11-23). The only Npgsql provider was
  `11.0.0-rc.3`, which pins EF Core to that release candidate and fails restore against 11.0.0
  (NU1608). No longer rejected: a stable provider 11.0.0 exists, and the option is now decision 5.
- **`Result<T>` as a C# 15 union** (2026-11-10). Unions compile for `net11.0` only, so the type
  every handler returns would differ per framework, against decision 3. Revisit when `net10.0` is
  retired, with its own specification.
- **One OpenAPI document for both frameworks by normalizing the comparison** (2026-11-10).
  ASP.NET Core 11 stamps a different patch version, sorts tags and defaults to OpenAPI 3.2.
  MMCA.Common keeps one baseline per framework. The composed service-host start-up pins the
  specification version to 3.1
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`),
  and MMCA.ADC commits the default line's output only. The build-time generator ignores that option
  and is passed the version explicitly (`MMCA.ADC/Directory.Build.props`).
- **A cross-framework public-API fitness test** (2026-11-10). Redundant with decision 3: the
  existing analyzer already compares each framework against one file. Revisit when a per-framework
  PublicAPI file is introduced.
- **Disabling package pruning to clear the `net11.0` audit finding** (2026-11-10). It works but
  inflates every lock file. An accepted advisory is a `NuGetAuditSuppress` item instead. Neither
  repo carries one today: MMCA.Common 1.318.0 drops the direct `System.Security.Cryptography.Pkcs`
  pin and its pair, because the packages that brought the vulnerable transitive now require patched
  versions themselves (`MMCA.Common/Directory.Build.props`, no entries), and MMCA.ADC has no
  suppression item (`MMCA.ADC/Directory.Build.props` names the form for a future advisory).

## Consequences
- A consumer adopting `net11.0` needs: the SDK pin, an analyzer pass, the per-framework version properties,
  and, if it keeps the second line, a second lock file set excluded from the default content globs
  (`MMCA.ADC/Directory.Build.props`); without that exclusion the Web and Razor SDKs publish the file and fail
  on a duplicate path.
- A lock file regeneration in MMCA.ADC is two restores, the second with `-p:MmcaNet=net10.0`.
- A build compiler server left running across MAUI or second-line builds can report a wall of
  Razor errors on a clean tree; `dotnet build-server shutdown` clears it.
- The `net11.0` mobile head is in the stores (`MMCA.ADC/Docs/ManualTestSuite/02-attendee.md`), and its
  Android build targets API 37. The head's project file carries the version of the next
  store build (`ApplicationDisplayVersion` and `ApplicationVersion` in its Release groups,
  `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MMCA.ADC.UI.csproj`), which can be ahead of the version in
  the stores.
- Open: the iOS launch on the `net11.0` head is not yet confirmed on a device, and the manual suite
  marks that step release-blocking for iOS (`MMCA.ADC/Docs/ManualTestSuite/07-cross.md`). The
  R8 Android store build has had only partial checks on a physical phone (QR, share sheet and app
  links). No full walk of that build on a phone (the suite's Android step, `07-cross.md`) is
  recorded, and the head's R8 note records a smoke test on an API 35 emulator only
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MMCA.ADC.UI.csproj`).
  The `runtime=net10.0` deploy path has not been exercised against production, and with
  decision 5 that path would now run EF Core 10 against databases migrated by EF Core 11, a
  cross-major combination no gate covers (`MMCA.ADC/.github/workflows/deploy.yml`).
  The `net10.0` line also runs no integration tier and no E2E (decision 6), so a rollback deploys a
  line whose database and browser behavior no gate has exercised. No gate compiles the mobile head on
  `net10.0` either (decision 8).

## Revision (2026-11-23)
Re-verified against current source. Decisions 1 and 6 to 8 hold as written; decisions 2 to 4 hold in
substance, with the text corrections in items 3 to 5; decision 5 is reversed.

1. Decision 5 reversed. Its exit condition (a stable Npgsql provider 11.0.0) is met: the `net11.0`
   group sets `MmcaEfCoreVersion` and `MmcaNpgsqlVersion` to 11.0.0, while `net10.0` stays on
   10.0.15 and 10.0.4 (`MMCA.Common/Directory.Packages.props`). Shipped as a
   breaking change in v1.315.0 (`MMCA.Common/CHANGELOG.md`); MMCA.ADC mirrors EF Core 11.0.0
   on `net11.0` (`MMCA.ADC/Directory.Packages.props`). The trade-off, the rejected alternative and
   the open item that depended on the hold are updated to match.
2. The two lines no longer share an EF Core major. The `build-and-test-net10` job still omits the
   EF model-drift gate on the premise that EF Core is the same on both
   (`MMCA.ADC/.github/workflows/deploy.yml`), and a `runtime=net10.0` rollback would run
   EF Core 10 against databases the `net11.0` line migrated. Added to Trade-offs and Open.
3. Decision 2: the conditional count moved. MMCA.Common has ten `#if NET11_0_OR_GREATER` blocks in
   eight files (source: `WebApplicationBuilderExtensions.cs`, `FallbackAuthorizationHandler.cs`); MMCA.ADC has one (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`). Rationale
   updated to match.
4. Decision 3: `MMCA.Common.UI.Maui` is excluded from the PublicAPI gate
   (`MMCA.Common/Directory.Build.props`), so "every packable project" is narrowed.
5. Decision 4: `MmcaOpenApiVersion` is 2.13.1 / 3.11.1, and the list now names the other per-line
   properties (`MMCA.Common/Directory.Packages.props`).
6. The OpenAPI 3.1 pin lives in MMCA.Common's composed service-host start-up, not in each ADC
   `Program.cs` (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`; `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs` keeps a bare `AddOpenApi()`).
7. The audit suppression pair is unconditional in MMCA.Common (NU1105) and `net11.0`-only in
   MMCA.ADC (`MMCA.Common/Directory.Build.props`, `MMCA.ADC/Directory.Build.props`).
   Its removal condition is not met (`MMCA.Common/Directory.Packages.props`).
8. The SDK pin and the target framework are cited separately: `MMCA.Store/global.json` is the
   pin, `MMCA.Store/Directory.Build.props` and `MMCA.Helpdesk/Directory.Build.props` the target.
9. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. Decisions 1, 4, 5, 7 and 8 hold as written and decision 3 holds in
substance; decisions 2 and 6, the pruning alternative, one trade-off and the open item are corrected.

1. Decision 2 and Rationale: the conditional count moved. MMCA.Common has eleven
   `#if NET11_0_OR_GREATER` blocks in nine files, three in source
   (`WebApplicationBuilderExtensions.cs`, `FallbackAuthorizationHandler.cs`) and eight in
   seven test files (`WebApplicationBuilderExtensionsTests.cs`, among them). MMCA.ADC
   still has one (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`); MMCA.Store and
   MMCA.Helpdesk have none. The total across the repos is twelve, not eleven.
2. Decision 6: "runs the same suites" is narrowed. `build-and-test-net10` runs `CI.slnf` only
   (`MMCA.ADC/.github/workflows/deploy.yml`, described), so the `net10.0` line runs
   no integration tier and no E2E. Added to the open item.
3. Trade-offs: the stated reason `build-and-test-net10` omits the EF model-drift gate is that the
   migrations are one set shared by both lines, checked once on the default line
   (`MMCA.ADC/.github/workflows/deploy.yml`), not that EF Core is the same major on both.
   The cross-major rollback gap still has no gate.
4. Pruning alternative: MMCA.ADC carries no `NuGetAuditSuppress` item; in
   `MMCA.ADC/Directory.Build.props` only a comment names the form. The sentence saying ADC conditions a copy
   on `net11.0` is replaced. Items 5 and 7 of the 2026-11-23 revision (`MmcaOpenApiVersion` and the
   Common suppression pair) are superseded by the 2026-11-24 Status note: neither exists in
   MMCA.Common's props today.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. Decisions 1 to 5, 7 and 8 hold as written and decision 6 holds in
substance; the open item gains its evidence.

1. Consequences: the open item (no device run, no store upload) stays open. The manual suite's
   release case says the stores still carry 1.10.0 (build 100), built before the .NET 11 head,
   and that the device checklist must run on a build from `main` before any store upload, the iOS
   launch being release-blocking (`MMCA.ADC/Docs/ManualTestSuite/07-cross.md`). The head's R8
   note calls the Android store build device-verified
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MMCA.ADC.UI.csproj`), but the change that wrote it
   (ADC PR #380) records an API 35 emulator run, so the note does not close the device half.
2. Decision 6: MMCA.ADC's required-check list now names ten checks, `build-and-test-net10` among
   them (`MMCA.ADC/CONTRIBUTING.md`, the applied configuration). The `net10.0`
   test step carries the same solution-wide floor as the default leg
   (`--minimum-expected-tests 6800`, `MMCA.ADC/.github/workflows/deploy.yml`).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. Decisions 1 to 3, 7 and 8 hold as written, and decisions 4 to 6 hold in
substance; the pinned versions moved and the store half of the open item closed.

1. Consequences: the open item's store half is closed. Mobile 1.11.0 (build 111) is live in the
   stores (`MMCA.ADC/Docs/ManualTestSuite/02-attendee.md`), and store builds from 1.11.0 on
   target Android API 37 on the .NET 11 head (`MMCA.ADC/Docs/ManualTestSuite/07-cross.md`). The
   statement that the stores still carry 1.10.0 (build 100) is removed.
2. Consequences: the device half is narrowed, not closed. The iOS launch is still "not yet confirmed
   on a device" and release-blocking for iOS (`07-cross.md`). On Android, the workspace's private
   test records (not in the MMCA.ADC repo) show two runs on a physical phone: local run 21
   (2026-11-27), a full-suite run on a build of `main` at ADC PR #377, which predates R8 (ADC PR
   #380); and the owner session of run 22 (2026-12-07), where the Play-installed 1.11.0, an R8 build
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MMCA.ADC.UI.csproj`), passed the in-app QR, share
   sheet and verified app link checks. What stays open there is a recorded full walk of the R8 store
   build on a phone (`07-cross.md`).
3. Decisions 4 and 5: `MmcaFrameworkVersion` and `MmcaEfCoreVersion` are 10.0.16 / 11.0.1,
   `MmcaMauiVersion` is 10.0.130 / 11.0.20 and `MmcaMauiToolkitVersion` is 16.0.0 / 18.0.0
   (`MMCA.Common/Directory.Packages.props`). MMCA.ADC mirrors the EF Core pair
   (`MMCA.ADC/Directory.Packages.props`). Npgsql is unchanged at 10.0.4 / 11.0.0.
   The framework and EF Core values come from the December .NET security patch in v1.343.0
   (`MMCA.Common/CHANGELOG.md`); the MAUI and toolkit values from the v1.346.0 dependency refresh.
4. Decision 6: MMCA.ADC's required checks are eleven, not ten: ADC PR #421
   (2026-12-15) adds `coverage-risk` (`MMCA.ADC/CONTRIBUTING.md`; the full list, the applied configuration). `build-and-test-net10` is still among them.
5. Trade-offs: all four repos pin SDK 11.0.101 (`global.json` in each).
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-30)
Two statements corrected after MMCA.Common v1.361.0 (`MMCA.Common/Directory.Packages.props`). The
other decisions were not re-audited.

1. Decision 4: `MmcaSerilogAspNetCoreVersion` is gone, because MMCA.Common.Aspire references
   Serilog.Extensions.Logging instead of Serilog.AspNetCore; the property is now
   `MmcaSerilogExtensionsVersion`. `MmcaFirebaseMessagingVersion` joins the per-line properties.
2. Trade-offs: `Xamarin.Firebase.Messaging` is no longer held at 124.1.2 on both lines. It is
   125.0.0.1 on `net10.0` and 125.0.2 on `net11.0`, each the newest version that line can take.
   MMCA.ADC no longer pins the package (`MMCA.ADC/Directory.Packages.props`).

## Revision (2027-01-01)
Re-verified against current source. Decisions 3 and 5 to 7 hold as written and decisions 1, 2 and 4
hold in substance; one statement in decision 8 is corrected, and the consequences are updated.

1. Decision 8 and Consequences: the second line does not prove that the mobile head compiles on
   `net10.0`. `build-and-test-net10` restores, builds and tests `MMCA.ADC.CI.slnf`
   (`MMCA.ADC/.github/workflows/deploy.yml`), which does not list the head, and
   `MMCA.ADC/.github/workflows/maui-audit.yml` builds it for `net11.0-android` only. Added to the
   open item.
2. Decision 4: `MmcaMcpVersion` joins the per-line properties, 2.4.1 on `net10.0` and 2.5.0 on
   `net11.0` (`MMCA.Common/Directory.Packages.props`).
3. Decision 2 and Rationale: MMCA.Common has thirteen `#if NET11_0_OR_GREATER` blocks in eleven files.
   The two new ones are in `KeyedHashingRuleTests.cs` and `KeyedHashingFixtures.cs`
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Cryptography/`) and have
   no `#else` branch. With the one in MMCA.ADC the total is fourteen. Decision 2 now names the source
   files instead of a count, and states that a block that only adds `net11.0` code, in source or in a
   test, has no `#else`.
4. Decision 1: MMCA.Store has the same `MmcaNet` switch, defaulting to `net10.0`
   (`MMCA.Store/Directory.Build.props`).
5. Consequences: the head in the stores is described without a version or build number. The project
   file carries the version of the next store build, which can be ahead of the stores. The R8 note in `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MMCA.ADC.UI.csproj` now
   records an emulator smoke test, so the statement that it calls the build device-verified is
   removed.
