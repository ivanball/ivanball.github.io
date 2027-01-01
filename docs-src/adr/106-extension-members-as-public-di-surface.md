# ADR-106: C# Extension Members as the Public DI Registration Surface

## Status
Accepted (2026-09-01; counts re-measured 2026-10-01). Revised 2026-10-06: counts re-measured against current source, and ADC's broker selection is now credited to the framework rather than to an ADC block. Revised 2026-10-07: anchors refreshed after the v1.233.0 release. Revised 2026-10-19: the Helpdesk host examples re-pointed after the host moved to `AddMmcaApplicationPipeline`. Revised 2026-10-21: counts re-measured (42 DI blocks, 117 extension blocks, 300 baseline lines), the Trade-offs package count made precise (17 packages with a baselined extension surface), and anchors refreshed. Revised 2026-10-26: counts re-measured after the cloud adapter packages landed (46 DI blocks over sixteen packages, 127 extension blocks, 307 shipped baseline lines plus 17 unshipped, 20 packages with a baselined extension surface, 30 CA1708 suppressions), and anchors refreshed. Revised 2026-10-28: the v1.264.0 release promoted every unshipped extension line (326 shipped baseline lines in 20 files, none unshipped), a PWA endpoint block raised the framework count to 128 extension blocks in 107 files, and anchors refreshed. Revised 2026-11-23: Common, Store and ADC compile the blocks under `LangVersion 15.0` (only Helpdesk keeps `preview` in its root props) on an SDK pinned to 11.0.100 with latestFeature roll-forward, so the preview framing is retired; counts re-measured (55 DI blocks over seventeen packages, 154 framework and 42 consumer extension blocks under `Source`, 396 shipped baseline lines in 24 packages, 40 CA1708 and eleven IDE0051 suppressions), and anchors refreshed. Revised 2026-12-06: the IDE0051 suppressions are gone, so CA1708 is the only analyzer suppressed for the shape; counts re-measured (54 DI blocks, 150 framework and 43 consumer extension blocks, 383 shipped baseline lines in 23 packages), and anchors refreshed. Revised 2026-12-08: the shipped baseline re-measured at 384 `.extension` lines in 23 packages, the CI dual-SDK install count re-measured at 16 sites in Common's `ci.yml`, and anchors refreshed. Revised 2026-12-18: the DI surface grew to 55 blocks with `AddKeyRingPersistenceNotice`, every `global.json` pins SDK `11.0.101` and the release publish jobs install exactly that version, the uniform-shape claim is limited to the DI surface, counts re-measured (152 framework extension blocks, 388 shipped baseline lines, 41 CA1708 suppressions), and anchors refreshed. Revised 2027-01-01: the DI block count grew to 56 because `AddApplicationProfiling` moved to its own partial file, Helpdesk now registers two modules through the idiom, counts re-measured (156 framework and 48 consumer extension blocks, 402 shipped baseline lines, 42 CA1708 suppressions) and kept in the Decision only, and the Helpdesk host examples match its current calls.

## Context
Every host in this workspace boots the same way: a `Program.cs` calls a short list of `Add*` methods
on `IServiceCollection`, one per layer, and all of the framework's wiring sits behind those names.
MMCA.Helpdesk's web host is the smallest of them, calling
`services.AddInfrastructure(builder.Configuration)`
(`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`),
`services.AddAPI(moduleHost.ModulesSettings, builder.Configuration)` and `services.AddMmcaApplicationPipeline(...)`, which runs `AddApplication()` first and `AddApplicationDecorators()` last around the
host's registration steps. Even that host is not three calls: its capability opt-ins arrive through
the same surface, as `services.AddAuditTrail(builder.Configuration)`,
`services.AddScheduledJobs(builder.Configuration)`,
`services.AddMultiTenancy(builder.Configuration)`,
`services.AddWebhooks(builder.Configuration)`,
`services.AddErrorResources<TicketsErrorResources>()` and
`s.AddBrokerMessaging(builder.Configuration, MMCA.Helpdesk.Web.Hosting.BrokerConsumers.Register)`
inside a pipeline `Register` step. Every one of them is an `Add*` name on `IServiceCollection`.

What is unusual is how those methods are declared. None of them is a classic static extension method
with a `this` parameter. Each is a member of a C# `extension(T)` block: `AddApplication` is written
as `public IServiceCollection AddApplication()` inside `extension(IServiceCollection services)`
(`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`, method), and
`AddInfrastructure`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`, method),
`AddAPI` (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`, method) and `AddUIShared` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`, method) take the identical shape. The framework says so on the types themselves:
Infrastructure's DI class documents itself as using "C# extension blocks (`extension(T)`) to add
methods directly to `IServiceCollection`" (`Infrastructure/DependencyInjection.cs`) and UI's
says it "Uses C# extension members to add `AddUIShared`" (`UI/DependencyInjection.cs`).

Compiling that needs a language version that includes extension members, and every repo in the
workspace sets one solution-wide: `LangVersion 15.0` in `MMCA.Common/Directory.Build.props`,
`MMCA.Store/Directory.Build.props` and `MMCA.ADC/Directory.Build.props`, and `LangVersion
preview` in `MMCA.Helpdesk/Directory.Build.props`, each beside the same `TreatWarningsAsErrors`. Common multi-targets `$(MmcaNetVersions)`
(`MMCA.Common/Directory.Build.props`), which is `net10.0;net11.0`
(`MMCA.Common/build/Frameworks.props`); Store and ADC target `$(MmcaNet)` (the ADC
`net10.0` line selected with `-p:MmcaNet=net10.0` per the comment at `MMCA.ADC/Directory.Build.props`)
and Helpdesk targets `net10.0`. It is a solution-wide property in a `Directory.Build.props`
that every project in each repo's solution inherits, not a per-project opt-in. The only projects
that set their own are two MMCA.Common build tools, `build/facts/facts.csproj` and
`build/perfgate/perfgate.csproj` (both `preview`), which sit outside `MMCA.Common.slnx`, ship no
package, and are deliberately cut off from the root props by `MMCA.Common/build/Directory.Build.props`.

This is therefore not a stylistic preference confined to one file. It is the shape of the entire
public registration surface of packages published to nuget.org and GitHub Packages under ADR-053,
frozen member by member by the ADR-015 public-API gate, and repeated by every consumer that writes
its own module registration. A recent language feature sits underneath all of it, and nothing in
the code records that as a decision with a stated cost and a stated way out. This record does.

## Decision
**The framework's public dependency-injection surface is written as C# extension members:
`extension(T)` blocks inside `public static class` types, compiled under `LangVersion 15.0` in
Common, Store and ADC and `LangVersion preview` in Helpdesk, and shipped to both registries in that
form. The compiler-emitted classic static extension method is what keeps the choice reversible, and
the public-API baselines record both shapes.**

1. **The language version is a workspace-wide property, not a local opt-in.** All four repos set
   `LangVersion` in their root `Directory.Build.props`: `15.0` in Common, Store and ADC
   (`MMCA.Common/Directory.Build.props`, `MMCA.Store/Directory.Build.props`, `MMCA.ADC/Directory.Build.props`) and `preview` in Helpdesk
   (`MMCA.Helpdesk/Directory.Build.props`), so every project in every solution compiles at it (the two build-tool projects outside
   `MMCA.Common.slnx` named in the Context are the only ones that set their own). The
   framework's blocks compile under the released `15.0`, so they do not depend on `preview`. All four
   `global.json` files are identical: each pins the SDK to `11.0.101` with `rollForward:
   latestFeature` (`MMCA.Common/global.json`) and selects the Microsoft Testing Platform runner, so the compiler that interprets these blocks is an 11.0 SDK at feature band 100 or later.

2. **The `extension(IServiceCollection services)` blocks are the DI surface.** Measured on
   2027-01-01 across `MMCA.Common/Source`, there are 56 such blocks in 56 files, spread over
   seventeen packages: Application (`Application/DependencyInjection.cs`, `Application/DependencyInjection.ModuleScanning.cs`, `Application/DependencyInjection.Crud.cs`, `Application/DependencyInjection.Extensibility.cs`, `Application/DependencyInjection.ProcessManagers.cs`, `Application/DependencyInjection.Profiling.cs`, `Application/DependencyInjection.Webhooks.cs`, `Application/Notifications/DependencyInjection.cs`), Infrastructure
   (`Infrastructure/DependencyInjection.cs`, `Infrastructure/DependencyInjection.Caching.cs`, `Infrastructure/DependencyInjection.Auth.cs`, `Infrastructure/DependencyInjection.Messaging.cs`, `Infrastructure/DependencyInjection.Jobs.cs`, `Infrastructure/DependencyInjection.Notifications.cs`, `Infrastructure/DependencyInjection.Persistence.cs`, `Infrastructure/DependencyInjection.FeatureFlags.cs`, `Infrastructure/DependencyInjection.MachineClients.cs`, `Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs`, `Infrastructure/DataProtection/KeyRingPersistenceNotice.cs`), Passkeys
   (`Passkeys/PasskeysServiceCollectionExtensions.cs`), AI (`AI/DependencyInjection.cs`, `AI/Guardrails/GuardrailServiceCollectionExtensions.cs`), AI.OpenAI
   (`AI.OpenAI/DependencyInjection.cs`), AI.Anthropic (`AI.Anthropic/DependencyInjection.cs`), API
   (`API/DependencyInjection.cs`, `API/Authentication/ExternalAuthExtensions.cs`, `API/Authorization/AuthorizationExtensions.cs`, `API/Caching/OutputCacheEvictionExtensions.cs`, `API/Startup/MiniProfilerExtensions.cs`, `API/Startup/WebApplicationBuilderExtensions.cs`, `API/Startup/WebApplicationBuilderExtensions.Authentication.cs`, `API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`), UI (`UI/DependencyInjection.cs`, `UI/Notifications/DependencyInjection.cs`, `UI/Services/Capabilities/DependencyInjection.cs`, `UI/Services/Diagnostics/DependencyInjection.cs`, `UI/TwoFactor/DependencyInjection.cs`), UI.Web
   (`UI.Web/DependencyInjection.cs`, `UI.Web/Hardening/BlazorCircuitLimitExtensions.cs`, `UI.Web/Hardening/UiRateLimitingExtensions.cs`, `UI.Web/SameOriginProxy/SameOriginApiProxyServiceExtensions.cs`), UI.Maui
   (`UI.Maui/DependencyInjection.cs`), Grpc
   (`Grpc/DependencyInjection.cs`, `Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs`), Aspire (`Aspire/Extensions.cs`, `Aspire/GatewayCorsExtensions.cs`, `Aspire/Security/SecurityHeaders.cs`, `Aspire/Gateway/GatewayRateLimitingExtensions.cs`, `Aspire/Gateway/GatewayHealthCheckExtensions.cs`), Gateway
   (`Gateway/RateLimiting/GatewayRoutePolicyExtensions.cs`), Testing
   (`Testing/Support/RateLimiterTestExtensions.cs`, `Testing/Support/ServiceCollectionFakeExtensions.cs`, `Testing/Fixtures/CrossServiceHostIsolation.cs`) and the three cloud vendor adapters, Azure
   (`Azure/AzureServiceCollectionExtensions.cs`), Aws (`Aws/AwsServiceCollectionExtensions.cs`)
   and Gcp (`Gcp/GcpServiceCollectionExtensions.cs`).
   A plain text search for that exact receiver finds the same 56 occurrences: every hit is a
   declaration.

3. **The idiom reaches well past DI.** Re-measured on 2027-01-01, the anchored search
   `^\s*extension(<[^>]*>)?\(` over `*.cs` finds 156 `extension` blocks across 129 files under
   `MMCA.Common/Source`, generic receivers included. Receivers include `WebApplicationBuilder`
   (`API/Startup/ModuleHostExtensions.cs`, `Aspire/Logging/SerilogHostExtensions.cs`),
   `WebApplication` (`API/Startup/WebApplicationExtensions.cs`), `IEndpointRouteBuilder`
   (`API/Startup/Endpoints/JwksEndpointExtensions.cs`, `API/SessionCookies/SessionCookieEndpoints.cs`),
   `IApplicationBuilder` (`Gateway/ForwardedHeadersExtensions.cs`),
   `IDistributedApplicationBuilder` (`Aspire.Hosting/Extensions.cs`), a generic
   `IResourceBuilder<TResource>` and `IResourceBuilder<DotnetProjectResource>`, `IPage` and `ILocator`
   (`Testing.E2E/Infrastructure/PageExtensions.cs`), `Assembly`, `Type` and
   `PropertyInfo` (`Testing.Architecture/RuleHelpers.cs`), and generic receivers
   such as `ISpecification<TEntity, TIdentifierType>`
   (`Domain/Specifications/SpecificationExtensions.cs`) and `EntityTypeBuilder<TOwner>`
   (`Infrastructure/Persistence/Configuration/EntityTypeBuilderExtensions.cs`).

4. **Module composition is registered through one of these blocks.** `AddModuleHost` binds the two
   settings sections, builds the `ModuleLoader` and registers it as a singleton, and it is an
   extension member on `WebApplicationBuilder` (`API/Startup/ModuleHostExtensions.cs`, method). The `IModule` contract of ADR-059 therefore reaches a host through the same surface this
   record describes.

5. **Consumers write them too.** The idiom is not confined to the framework. As of 2027-01-01, MMCA.ADC declares 21
   blocks across 21 files under `Source` (14 module DI classes, the four service-contract packages, `Modules/Conference/MMCA.ADC.Conference.API/Authorization/CurrentUserServiceExtensions.cs`, `Modules/Engagement/MMCA.ADC.Engagement.API/RateLimiting/TicketClaimRateLimiting.cs` and `Services/MMCA.ADC.Identity.Service/Authorization/TokenPermissionGrants.cs`; the web-host hardening
   registrations live in the framework at `UI.Web/Hardening/BlazorCircuitLimitExtensions.cs` and `UI.Web/Hardening/UiRateLimitingExtensions.cs`, and broker selection in
   `Aspire.Hosting/BrokerSelection.cs`),
   MMCA.Store 21 across 21, and MMCA.Helpdesk 6 across 6
   (`Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/DependencyInjection.cs`,
   `Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Application/DependencyInjection.cs` and
   the `.API` and `.Infrastructure` siblings of each). The reference seed teaches the shape by using it.

6. **The call site is indistinguishable from a classic extension method.** A host writes
   `services.AddInfrastructure(builder.Configuration);`
   (`Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`), and the
   same holds for every other entry point. Nothing about the declaration style is visible to the
   caller.

7. **The public-API gate records every extension member twice.** RS0016 and RS0017 stay at error
   severity (`MMCA.Common/Directory.Build.props`) and every packable Source project declares its
   surface in `PublicAPI.Shipped.txt` (gate comment at `MMCA.Common/Directory.Build.props`, rules described, gate item group). For an extension member the baseline
   holds a container line plus a member line, and a separate classic static line carrying a `this`
   parameter. `AddApplication` appears as
   `MMCA.Common.Application.DependencyInjection.extension(...IServiceCollection!).AddApplication()`
   (`Application/PublicAPI.Shipped.txt`, container) and as
   `static MMCA.Common.Application.DependencyInjection.AddApplication(this ...IServiceCollection! services)`. As of 2027-01-01 there are 402 `.extension` lines across the repo in 23 `PublicAPI.Shipped.txt` files
   and none in any `PublicAPI.Unshipped.txt` file, so 23 packages carry a baselined extension
   surface, all of it shipped. Gateway's surface is shipped like the rest: both shapes of
   `UseCommonForwardedHeaders` sit in `Gateway/PublicAPI.Shipped.txt`, and its
   `PublicAPI.Unshipped.txt` is a single line.

8. **One extension property exists in the whole surface, and it emits a different classic shape.**
   `IsIdValueGenerated` is declared as an extension property on `Type`
   (`Domain/Extensions/EntityTypeExtensions.cs`, property) and is recorded as
   `...EntityTypeExtensions.extension(System.Type!).IsIdValueGenerated.get -> bool`
   (`Domain/PublicAPI.Shipped.txt`) with the classic counterpart
   `static ...EntityTypeExtensions.get_IsIdValueGenerated(System.Type! entityType) -> bool`.
   A method emits `Name(this T x)`; a property emits `get_Name(T x)`. Those are different members.

9. **The MAUI package uses the idiom but sits outside the gate.** `MMCA.Common.UI.Maui` declares three
   blocks (`UI.Maui/DependencyInjection.cs` on `IServiceCollection`, `UI.Maui/HostingDependencyInjection.cs` on `MauiAppBuilder`, `UI.Maui/WindowLifecycleExtensions.cs` on `Window`) and is the one project excluded
   from the public-API analyzer, because it lives outside `MMCA.Common.slnx` and builds only on the
   windows MAUI job (`MMCA.Common/Directory.Build.props`, reason, naming ADR-042). Its
   extension surface is therefore unbaselined.

10. **Analyzer fallout is carried as documented suppressions, not by changing the code shape.**
    CA1708 ("identifiers should differ by more than case") fires on the compiler-generated grouping
    members of an `extension(T)` block and is suppressed at the type with an explicit
    false-positive justification in 42 files as of 2027-01-01, 41 of them under `MMCA.Common/Source` (for example
    `Gateway/ForwardedHeadersExtensions.cs`, `UI/Extensions/MoneyExtensions.cs`) and one
    in an ADC E2E page object
    (`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/PageObjects/Conference/Events/EventFilterPageExtensions.cs`).
    CA1708 is the only analyzer suppressed for the shape: no IDE0051 ("unused private member")
    suppression remains anywhere under `MMCA.Common`, although private helpers called from inside a
    block still exist (`Testing.E2E/Infrastructure/PageExtensions.cs`, called from the
    `IPage` block; `CloseSnackbarAsync` and `DescribeRemainingSnackbars` are reached only through the other helpers).

11. **A fitness function has to know the emitted shape.** The `DomainThrowsOnlyArgumentGuards` rule
    (`Testing.Architecture/Rules/Domain/ArchitectureRules.DomainThrows.cs`) walks IL and would
    otherwise flag the skeleton members an `extension(T)` block leaves in a Domain assembly, whose
    `NotSupportedException` nobody typed. It skips any method carrying
    `System.Runtime.CompilerServices.ExtensionMarkerAttribute`. The same
    predicate also skips explicit interface implementations on compiler-generated types, the other
    body shape no developer wrote.

12. **The exit path is a mechanical rewrite that does not reach callers.** If the feature changed
    shape, each block would be flattened back to classic static extension methods: a
    `public R M(...)` inside `extension(T x)` becomes `public static R M(this T x, ...)`, with the
    method names, parameters and return types unchanged. That is exactly the form the baselines
    already record on their `static ...(this ...)` lines
    (`Application/PublicAPI.Shipped.txt`), so the public API a
    consumer binds to would not move and no `Program.cs` line would change. The single exception is
    the extension property in Decision point 8, whose classic form is `get_IsIdValueGenerated(Type)`
    rather than a `this`-marked method.

## Rationale
- **One `Add*` name per layer is the point of the surface.** A host reads as a list of layers
  (`Program.cs`), and grouping the registrations by receiver in a single
  block is what keeps the declaration site organized by what it extends rather than by a repeated
  `this IServiceCollection services` parameter on every method.
- **The compiler already emits the classic shape, so the exposure is small.** Both forms are in the
  baseline for every extension member, which is direct evidence that the shipped metadata still
  contains an ordinary static extension method. The choice is about a declaration syntax, not about
  a new binding mechanism reaching consumers.
- **The public-API gate turns that into a reviewable diff.** RS0016 and RS0017 at error severity
  (`Directory.Build.props`) mean any change to an extension member, including one caused by a
  compiler change to the emitted shape, shows up as a text diff in `PublicAPI.Shipped.txt` before a
  package is published, which is the same protection ADR-015 gives every other member.
- **Consistency across four repos beats a mixed idiom.** With blocks throughout the framework and
  under the `Source` trees of ADC, Store and Helpdesk (counted in Decision points 3 and 5), a partial adoption would mean a reader has to know which of two
  declaration styles a given `Add*` uses. The property is set once per repo in
  `Directory.Build.props`, and across the public `Add*` surface on `IServiceCollection` the shape is
  uniform: no public type in any of the four repos' `Source` trees declares a classic
  `this IServiceCollection` method. That uniformity stops at the DI surface. Common still publishes
  classic `this` extension methods on other receivers (`Shared/Auth/ClaimsPrincipalExtensions.cs`, `UI/Common/ResultUiExtensions.cs`, `Infrastructure/Persistence/Auth/RefreshSessionModelBuilderExtensions.cs`).
- **The suppressions are cheaper than the alternative.** The type-level CA1708 suppressions
  (Decision point 10) are a bounded, documented cost. The alternative under `TreatWarningsAsErrors`
  plus `CodeAnalysisTreatWarningsAsErrors` (`Directory.Build.props`) would be lowering an
  analyzer's severity repo-wide, which hides real hits along with the false ones.

## Trade-offs
- **A recent language feature under a rolling SDK is a moving target.** Every `global.json` pins SDK
  `11.0.101` with `rollForward: latestFeature` (`MMCA.Common/global.json`), and Common's CI installs both
  `10.0.x` and `11.0.x` (every SDK install in `MMCA.Common/.github/workflows/ci.yml`, plus `release.yml` and `load-tests.yml`), so in every MMCA.Common job that
  builds, the compiler and the analyzers that interpret these blocks can move to any later 11.0
  feature band or patch with no repo edit. Common's two release publish jobs are exact: they install
  `11.0.101`
  (`release.yml`), which
  `Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/SampleDeploymentObservabilityTests.cs`
  holds equal to the `global.json` pin, but they push packages already built and compile nothing.
  The ADC and Store container image builds are exact too, and they do compile: each Dockerfile
  publishes on an SDK image pinned by digest (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Dockerfile`; `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Dockerfile`), so their compiler moves
  only with a Dockerfile edit.
  Helpdesk compiles under `preview`, whose meaning moves with the SDK as well.
- **Method to property inside a block is a binary break, and it does not look like one.** Both are
  members of the same block and the source edit is two words, but the emitted classic member changes
  from `Name(this T)` to `get_Name(T)` (`Domain/PublicAPI.Shipped.txt` beside, against
  `Application/PublicAPI.Shipped.txt` beside). RS0017 catches the removal at build time in
  MMCA.Common; a consumer that had already compiled against the old member does not get that warning.
- **Analyzers do not fully understand the shape.** CA1708 is wrong on every block it flags
  (Decision point 10 counts the type-level suppressions). Each suppression is a place where a genuine future hit on that type is
  silenced too.
- **Anything reflecting over the assemblies has to special-case the marker attribute.** The
  architecture fitness rule already does
  (`Testing.Architecture/Rules/Domain/ArchitectureRules.DomainThrows.cs`). Any future
  rule, source generator or documentation tool that walks methods in a framework assembly inherits
  the same requirement, and the failure mode is a false positive on a body no developer wrote.
- **The public-API baselines are roughly doubled for this surface.** The shipped
  `.extension` lines (Decision point 7) sit alongside their `static ...(this ...)` counterparts, so a single new
  registration method costs two or three baseline lines instead of one, and a reviewer reading a
  baseline diff sees the same member twice.
- **The one package with no gate is the one with the least coverage.** `MMCA.Common.UI.Maui`'s
  blocks (listed in Decision point 9) are
  excluded from RS0016/RS0017 (`Directory.Build.props`), so a reshape there would reach a
  published package without the text diff that protects every package whose extension surface is
  baselined (Decision point 7).
- **The declaration reads as an instance method that is not one.**
  `public IServiceCollection AddApplication()` (`Application/DependencyInjection.cs`) has no
  visible receiver parameter; the receiver comes from the enclosing block header above it. That is the ergonomic benefit and the readability cost in the same line: a reader of a
  private helper called from inside a block (`Testing.E2E/Infrastructure/PageExtensions.cs`)
  has to find the block member that calls it.

## Revision (2026-10-01)
No decision or rationale changed: the framework's DI surface is still written as `extension(T)` blocks
compiled under `LangVersion preview`, and both emitted shapes are still baselined. The counts were re-measured
against MMCA.Common v1.216.0. The Application and Infrastructure DI classes are now split into partial files,
so the `extension(IServiceCollection services)` blocks number 39 over thirteen packages (adding
`AI.OpenAI/DependencyInjection.cs` and `AI.Anthropic/DependencyInjection.cs`), and the four IDE0051
justification strings moved to `Infrastructure/DependencyInjection.Messaging.cs` and
`Infrastructure/DependencyInjection.Jobs.cs`. The ADC web-host hardening registrations moved into the
framework (`UI.Web/Hardening/BlazorCircuitLimitExtensions.cs`,
`UI.Web/Hardening/UiRateLimitingExtensions.cs`), so ADC now declares 21 blocks in 21 files and the framework
107 in 88. Every `.extension` baseline line is shipped (279 in 17 `PublicAPI.Shipped.txt` files, none
unshipped), including Gateway's (`Gateway/PublicAPI.Shipped.txt`). UI.Maui gained a third block
(`UI.Maui/WindowLifecycleExtensions.cs`), CA1708 is suppressed in 26 files and IDE0051 in eight places across
four files.

## Revision (2026-10-06)
No decision or rationale changed; the counts and one attribution were corrected against current source.
- The `extension(IServiceCollection services)` blocks number 41 in 41 files (still thirteen packages), adding
  `UI.Web/SameOriginProxy/SameOriginApiProxyServiceExtensions.cs` and
  `Testing/Fixtures/CrossServiceHostIsolation.cs`; a text search finds 45 hits, the four extra being the
  justification strings now in `Infrastructure/DependencyInjection.Messaging.cs` and
  `Infrastructure/DependencyInjection.Jobs.cs`.
- The framework declares 112 `extension` blocks in 92 files (the count includes generic-receiver blocks).
- ADC declares 20 blocks in 20 files: `AppHost/BrokerSelection.cs` is gone from ADC and broker selection
  lives in the framework at `Aspire.Hosting/BrokerSelection.cs`. Store declares 18 in 18; Helpdesk is
  unchanged at 3, so consumers add 41.
- The shipped baselines hold 290 `.extension` lines in 17 files, still none unshipped.
- CA1708 is suppressed in 27 files (26 in MMCA.Common, one in ADC). IDE0051 is suppressed in nine places
  across four files: seven attributes (a third in `Testing.E2E/Infrastructure/PageExtensions.cs`) and the two `#pragma` pairs.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. No decision, rationale, count or trade-off changed: the DI surface is
still written as `extension(T)` blocks under `LangVersion preview` and both emitted shapes are still
baselined.
1. The code references in this ADR were re-checked against the source. The classic `DependencyInjection` block
   ends at `VerifyDecoratorPipeline`, and `MMCA.Common/.github/workflows/release.yml` sets `dotnet-version:
   '10.0.x'`.

## Revision (2026-10-19)
Re-verified against current source. No decision, rationale, count or trade-off changed; the Helpdesk
host the Context and Decision use as their example composes through `AddMmcaApplicationPipeline`.
1. `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs` no longer calls `services.AddApplication()`
   or `services.AddApplicationDecorators()` directly: both run inside
   `services.AddMmcaApplicationPipeline(...)`. The Context lists `AddInfrastructure`,
   `AddAPI` and the pipeline call instead, with the opt-ins and the broker registration as a `Register` step; Decision point 6 uses the
   `AddInfrastructure` call site as its plain-extension example.

## Revision (2026-10-21)
Re-verified against current source. No decision, rationale or trade-off changed: the DI surface is still
written as `extension(T)` blocks under `LangVersion preview` and both emitted shapes are still baselined.
Three counts grew and one count in Trade-offs was made precise.
1. The `extension(IServiceCollection services)` blocks number 42 in 42 files (still thirteen
   packages), adding `Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs`; a plain text
   search finds 46 hits, the four extra still being the justification strings at
   `Infrastructure/DependencyInjection.Messaging.cs` and
   `Infrastructure/DependencyInjection.Jobs.cs`.
2. The framework declares 117 `extension` blocks in 96 files under `MMCA.Common/Source` (anchored
   search, generic receivers included). `Aspire.Hosting/Extensions.cs` holds five of them.
3. The shipped baselines hold 300 `.extension` lines (generic `.extension<T>(` lines included) in 17
   `PublicAPI.Shipped.txt` files, still none unshipped.
4. Trade-offs named "the other eighteen" projects behind the public-API gate. 21 Source projects
   carry a `PublicAPI.Shipped.txt` and are gated (every packable project except `MMCA.Common.UI.Maui`, `Directory.Build.props`), and 18 of them declare extension blocks, but the blocks in
   `Testing.Architecture` are internal (`Testing.Architecture/RuleHelpers.cs`), so the text diff
   protects 17 packages: the same 17 `PublicAPI.Shipped.txt` files that hold the 300 `.extension`
   lines in item 3. The text now names those 17 packages.
5. `IsCompilerSynthesized` in
   `Testing.Architecture/Rules/Domain/ArchitectureRules.DomainThrows.cs` now also skips
   explicit interface implementations on compiler-generated types; the `ExtensionMarkerAttribute`
   clause is unchanged.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. No decision or rationale changed: the DI surface is still written as
`extension(T)` blocks under `LangVersion preview` and both emitted shapes are still baselined. The cloud
vendor adapter packages (Azure, Aws, Gcp) and a persistence partial grew the framework counts (the consumer
block total and the IDE0051 count are unchanged) and the public-API baselines now hold unshipped extension
lines.
1. The `extension(IServiceCollection services)` blocks number 46 in 46 files over sixteen packages, adding
   `Infrastructure/DependencyInjection.Persistence.cs`, `Azure/AzureServiceCollectionExtensions.cs`,
   `Aws/AwsServiceCollectionExtensions.cs` and `Gcp/GcpServiceCollectionExtensions.cs`; a plain text search
   finds 50 hits, the four extra still being the justification strings, now in
   `Infrastructure/DependencyInjection.Messaging.cs` and `Infrastructure/DependencyInjection.Jobs.cs`.
2. The framework declares 127 `extension` blocks in 106 files under `MMCA.Common/Source` (anchored
   search, generic receivers included); the consumer total of 41 is unchanged, so the Rationale reads
   127 plus 41.
3. The baselines hold 307 `.extension` lines in 19 `PublicAPI.Shipped.txt` files and 17 in
   `PublicAPI.Unshipped.txt` files (`Gcp` 10, `Aws` 6, `Infrastructure` 1), so "none unshipped" no
   longer holds. 25 Source projects now carry a `PublicAPI.Shipped.txt`, and 20 packages have a
   baselined extension surface (the 19 shipped files plus Gcp, whose extension lines are all
   unshipped); Trade-offs names 20.
4. CA1708 is suppressed in 30 files: 29 under `MMCA.Common/Source` (the new ones include the Azure,
   Aws and Gcp service-collection extensions) and one in ADC
   (`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/PageObjects/Conference/Events/EventFilterPageExtensions.cs`);
   Store and Helpdesk have none. IDE0051 is still suppressed nine times across four files.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. No decision, rationale or trade-off changed: the DI surface is
still written as `extension(T)` blocks under `LangVersion preview` and both emitted shapes are still
baselined. The 46 `extension(IServiceCollection services)` blocks, the consumer total of 41 (ADC 20,
Store 18, Helpdesk 3) and the CA1708 and IDE0051 counts are unchanged; the v1.264.0 release moved the
baselines and added one framework block.
1. The framework declares 128 `extension` blocks in 107 files under `MMCA.Common/Source` (anchored
   search, generic receivers included). The new one is
   `UI.Web/Pwa/ServiceWorkerEndpointExtensions.cs`, on `IEndpointRouteBuilder`, so the DI count
   does not move; the Rationale reads 128 plus 41.
2. The release promoted every unshipped baseline line: the baselines hold 326 `.extension` lines in 20
   `PublicAPI.Shipped.txt` files (`API` 70 the largest; `Gcp` 10, `Aws` 9, `Azure` 10,
   `Infrastructure` 30), and every `PublicAPI.Unshipped.txt` holds only `#nullable enable`
   (`Gcp/PublicAPI.Unshipped.txt`). The 2026-10-26 entry's "17 unshipped" and "Gcp's is unshipped
   only" no longer hold; the 20 packages with a baselined extension surface are now all shipped.
   Gateway's shapes stay at `Gateway/PublicAPI.Shipped.txt`.
3. The code references in this ADR were re-checked against the source. The classic block ends at
   `VerifyDecoratorPipeline`.

## Revision (2026-11-23)
Re-verified against current source. The decision stands: the framework's DI surface is still
written as `extension(T)` blocks and both emitted shapes are still baselined. What moved is the
language and SDK footing under it, which the Context, the Decision headline, Decision point 1, the
Rationale and the first Trade-off described as `preview` on a floating 10.0.x SDK, and every count.
1. Common, Store and ADC now compile under `LangVersion 15.0`
   (`MMCA.Common/Directory.Build.props`, `MMCA.Store/Directory.Build.props`, `MMCA.ADC/Directory.Build.props`); only Helpdesk keeps `preview` in its root props
   (`MMCA.Helpdesk/Directory.Build.props`), and the two MMCA.Common build tools outside the
   solution (`build/facts/facts.csproj`, `build/perfgate/perfgate.csproj`) set `preview` on
   their own behind `MMCA.Common/build/Directory.Build.props`. The framework's blocks therefore compile under a
   released language version, and "compiling that requires a preview language version" no longer
   holds. The live text now names the version per repo.
2. All four `global.json` files now pin SDK `11.0.100` with `rollForward: latestFeature`
   (`MMCA.Common/global.json`) beside the Microsoft Testing Platform runner, and CI
   installs `10.0.x` and `11.0.x` together (`MMCA.Common/.github/workflows/ci.yml`, fourteen
   sites in all; `release.yml`, plus `11.0.x` alone; `load-tests.yml`).
   The first Trade-off now describes a pinned feature band that rolls forward within 11.0, not an
   unpinned 10.0.x SDK.
3. Common multi-targets `$(MmcaNetVersions)` (`MMCA.Common/Directory.Build.props`, `net10.0;net11.0`
   at `MMCA.Common/build/Frameworks.props`), and Store and ADC target `$(MmcaNet)`
   (`MMCA.Store/Directory.Build.props`, `MMCA.ADC/Directory.Build.props`); the Context no
   longer says every repo shares one `net10.0` target.
4. The `extension(IServiceCollection services)` blocks number 55 in 55 files over seventeen packages
   (Passkeys added), the new ones being `Application/DependencyInjection.ProcessManagers.cs`,
   `Application/DependencyInjection.Webhooks.cs`, `Infrastructure/DependencyInjection.FeatureFlags.cs`,
   `Infrastructure/DependencyInjection.MachineClients.cs`,
   `Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs`,
   `Passkeys/PasskeysServiceCollectionExtensions.cs`, `Testing/Support/ServiceCollectionFakeExtensions.cs`,
   `UI/Services/Diagnostics/DependencyInjection.cs` and `UI/TwoFactor/DependencyInjection.cs`; a
   plain text search finds 59 hits, the four extra still being the justification strings.
5. The framework declares 154 `extension` blocks in 128 files under `MMCA.Common/Source` (anchored
   search, generic receivers included). `Aspire.Hosting/Extensions.cs` holds five, now on
   `IDistributedApplicationBuilder`, a generic `IResourceBuilder<TResource>` and
   `IResourceBuilder<DotnetProjectResource>` rather than
   `IResourceBuilder<ProjectResource>`.
6. Consumers declare 42 blocks under `Source` (ADC's `Tests` tree adds one more, in
   `EventFilterPageExtensions.cs`): ADC 20 and Helpdesk 3 unchanged, Store 19 in 19 (up from 18). The
   Rationale reads 154 plus 42.
7. The baselines hold 396 `.extension` lines in 24 `PublicAPI.Shipped.txt` files (`API` 72 the
   largest; Passkeys, ServiceHost, Azure.Startup and Mcp newly baselined), still none unshipped, so
   24 packages carry a baselined extension surface.
8. CA1708 is suppressed in 40 files: 39 under `MMCA.Common/Source` and the same one in ADC; Store and
   Helpdesk have none. IDE0051 is suppressed by eleven `SuppressMessage` attributes across three
   files (seven in `Testing.E2E/Infrastructure/PageExtensions.cs`); `Shared/Extensions/DomainHelper.cs`
   no longer carries `#pragma` suppressions, only plain comments.
9. UI's DI class no longer repeats the "preview" wording: it says "Uses C# extension members"
   (`UI/DependencyInjection.cs`). Infrastructure's still says "C# preview extension types"
   (`Infrastructure/DependencyInjection.cs`).
10. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision stands: the framework's DI surface is still
written as `extension(T)` blocks under `LangVersion 15.0` (`MMCA.Common/Directory.Build.props`)
and both emitted shapes are still baselined. What moved is the IDE0051 fallout, which no longer
exists, and every count.
1. No IDE0051 suppression remains under `MMCA.Common` (a search of the repo finds no occurrence),
   so the eleven `SuppressMessage` attributes, the four justification strings that repeated the
   `extension(IServiceCollection services)` receiver and the SDK 10.0.201 / 10.0.104 example are
   gone. Decision point 10 now names CA1708 as the only analyzer suppressed for the shape, the
   Rationale and the "Analyzers do not fully understand the shape" Trade-off count only the CA1708
   suppressions, and the rolling-SDK and instance-method Trade-offs no longer cite IDE0051; the
   private helpers called from inside a block remain
   (`Testing.E2E/Infrastructure/PageExtensions.cs`, called from the `IPage` block).
2. The `extension(IServiceCollection services)` blocks number 54 in 54 files, still over seventeen
   packages: `Testing/Support/FeatureManagementTestExtensions.cs` is gone, leaving
   `Testing/Support/RateLimiterTestExtensions.cs` and
   `Testing/Support/ServiceCollectionFakeExtensions.cs`. A plain text search for the receiver
   now finds exactly the 54 declarations.
3. The framework declares 150 `extension` blocks in 125 files under `MMCA.Common/Source`, measured
   with the stated anchored search `^\s*extension(<[^>]*>)?\(` over `*.cs`.
4. Consumers declare 43 blocks under `Source`: ADC 21 in 21 (adding
   `Modules/Engagement/MMCA.ADC.Engagement.API/RateLimiting/TicketClaimRateLimiting.cs`), Store 19
   in 19 and Helpdesk 3 in 3, all by the same search. The Rationale reads 150 plus 43.
5. The baselines hold 383 `.extension` lines in 23 `PublicAPI.Shipped.txt` files (`API` 72 the
   largest), still none unshipped, so 23 packages carry a baselined extension surface.
6. Infrastructure's DI class no longer says "C# preview extension types": it says "Uses C#
   extension blocks (`extension(T)`)" (`Infrastructure/DependencyInjection.cs`).
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision, rationale and trade-offs stand: the framework's DI surface
is still written as `extension(T)` blocks and both emitted shapes are still baselined, with the Infrastructure
and UI DI classes still documenting themselves as extension blocks and extension members. Two counts moved
(the shipped baseline lines and the CI dual-SDK install sites).
1. The baselines hold 384 `.extension` lines in 23 `PublicAPI.Shipped.txt` files (`API` 72 still the
   largest) and none in any `PublicAPI.Unshipped.txt` file, so the package count with a baselined
   extension surface stays at 23. Decision point 7 and the baseline-doubling Trade-off now read 384.
2. CI installs `10.0.x` and `11.0.x` together at 16 sites in `MMCA.Common/.github/workflows/ci.yml`,
   the first; `release.yml` installs both and `11.0.x` alone; `load-tests.yml` installs both.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision and trade-offs stand: the framework's DI surface is still
written as `extension(T)` blocks and both emitted shapes are still baselined. What moved is the SDK pin and
how the release publish jobs install it, the scope of one Rationale sentence and four counts.
1. The `extension(IServiceCollection services)` blocks number 55 in 55 files, still over seventeen
   packages, adding `Infrastructure/DataProtection/KeyRingPersistenceNotice.cs` (public
   `AddKeyRingPersistenceNotice`). A plain text search for the receiver finds exactly the 55
   declarations.
2. The framework declares 152 `extension` blocks in 126 files under `MMCA.Common/Source` (the same
   anchored search). Consumers are unchanged at 43 (ADC 21, Store 19, Helpdesk 3), so the Rationale
   reads 152 plus 43.
3. All four `global.json` files are still identical and now pin SDK `11.0.101`
   (`MMCA.Common/global.json`). The two `release.yml` publish jobs install exactly that version
   (`MMCA.Common/.github/workflows/release.yml`) rather than a floating `11.0.x`, and
   `Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/SampleDeploymentObservabilityTests.cs`
   fails if the two differ. The first Trade-off now limits the no-repo-edit roll-forward to the
   MMCA.Common jobs that build, and names the ADC and Store image builds as exact: they compile on a
   digest-pinned SDK image (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Dockerfile`, `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Dockerfile`, built by the `build-images` job at
   `MMCA.ADC/.github/workflows/deploy.yml` and `MMCA.Store/.github/workflows/deploy.yml`).
4. The Rationale said the shape is uniform without a scope. It is uniform for the public `Add*`
   surface on `IServiceCollection`: the remaining classic `this IServiceCollection` methods in Common
   are all in internal classes
   (`Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`, `Infrastructure/Messaging/OriginSigning/OriginSigningRegistration.cs` and `UI.Maui/Capabilities/Interop/MauiCapabilitiesJsModuleRegistration.cs`), and ADC, Store and
   Helpdesk declare none under `Source`. Classic public extension methods on other receivers remain,
   and the Rationale now says so.
5. The baselines hold 388 `.extension` lines in 23 `PublicAPI.Shipped.txt` files, still none
   unshipped. CA1708 is suppressed in 41 files: 40 under `MMCA.Common/Source` (adding
   `Infrastructure/DataProtection/KeyRingPersistenceNotice.cs`) and the same one in ADC.
6. The Context's list of Helpdesk capability opt-ins gains `AddWebhooks`
   (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`).
7. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The decision, rationale and trade-offs stand: the framework's DI
surface is still written as `extension(T)` blocks and both emitted shapes are still baselined. What moved
is five counts, the reach of the idiom in Helpdesk and two Helpdesk call sites. The counts are now stated
once, in the Decision; the Rationale and Trade-offs point to it.
1. The `extension(IServiceCollection services)` blocks number 56 in 56 files, still over seventeen
   packages, adding `Application/DependencyInjection.Profiling.cs`. The block comes from a file split, not
   from a new registration method: the public `AddApplicationProfiling` moved there from
   `Application/DependencyInjection.cs`. A plain text search for the receiver finds exactly the 56
   declarations.
2. The framework declares 156 `extension` blocks in 129 files under `MMCA.Common/Source` (the same
   anchored search).
3. Consumers declare 48 blocks under `Source`: ADC is unchanged at 21 in 21, Store has 21 in 21, and
   Helpdesk has 6 in 6, because its Identity module registers its Application, Infrastructure and API
   layers the same way its Tickets module does
   (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Application/DependencyInjection.cs`
   and siblings).
4. The baselines hold 402 `.extension` lines in 23 `PublicAPI.Shipped.txt` files (`API` 72 still the
   largest), still none unshipped. CA1708 is suppressed in 42 files: 41 under `MMCA.Common/Source` and
   the same one in ADC.
5. The Context's Helpdesk examples now show the arguments the host passes: `AddAPI` also takes
   `builder.Configuration`, and `AddBrokerMessaging` also takes `BrokerConsumers.Register`
   (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`).
6. The first Trade-off no longer counts the CI install sites: every SDK install in
   `MMCA.Common/.github/workflows/ci.yml` takes both `10.0.x` and `11.0.x`.

## Related
[ADR-015](015-architecture-fitness-functions.md) (the RS0016/RS0017 baseline that freezes both
emitted shapes of every extension member, and the fitness-rule tier that had to learn about
`ExtensionMarkerAttribute`), [ADR-059](059-module-contract-and-composition.md) (the `IModule`
contract, whose host-side composition is registered through the `AddModuleHost` extension member),
[ADR-053](053-dual-registry-package-publishing.md) (the dual-registry publish that ships this surface
to nuget.org and GitHub Packages), [ADR-016](016-lockstep-versioning-masstransit-pin.md) (lockstep
versioning: a reshape of this surface lands in every package at one version and every consumer bumps
in one pass), [ADR-042](042-device-capability-abstraction.md) (the MAUI record named by the
`Directory.Build.props` exclusion that leaves `MMCA.Common.UI.Maui` outside the public-API gate),
[ADR-101](101-common-metapackage.md) (the metapackage a host installs to get most of these `Add*`
names in one `PackageReference`).
