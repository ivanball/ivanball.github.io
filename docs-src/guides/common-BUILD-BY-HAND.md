# Building on MMCA.Common by Hand

_As of: 2026-12-25 (framework v1.355.0)._

This is the long-form walkthrough: every project, every file, and every load-bearing line that goes
into an application on the MMCA.Common framework, in the order you would create them. MMCA.Common is
a .NET framework (for .NET 10 and .NET 11) for DDD, Clean Architecture, and CQRS, shipped as a set of lockstep-versioned
NuGet packages (the authoritative list and count live in
[FACTS.md](https://github.com/ivanball/MMCA.Common/blob/main/FACTS.md)). Its core promise: **build a
modular monolith now, and extract a module into its own microservice later, without a rewrite.**

> **Starting a brand-new solution? Do not type phases 1 through 6.**
> `dotnet new mmca-app` writes all of it, green, in one command. Take the
> [Getting Started](common-GETTING-STARTED.md) path instead, and come back here for the *why*.
>
> This page is for the two cases the scaffold does not cover: **adding the framework to a solution
> that already exists**, and **understanding what the scaffold handed you** well enough to change it
> safely. Phases 7 (upgrading) and 8 (extracting a service) are not scaffolded at all, and apply to
> every app however it was created.

The walkthrough builds **monolith-first** (the fastest path to a running app), then shows the
**extraction** of one module into its own service behind a gateway, so the "extract later" promise is
concrete rather than theoretical. Each phase opens with a note saying whether `mmca-app` generates it.

The worked names below are `Contoso.Support` (the solution), `Orders` (the first business module),
and `Order` (its aggregate root): the same names the [templates guide](common-TEMPLATES.md) uses, so
the two read together. Substitute your own throughout.

Everything here traces to real, working code. Wherever a step says "pattern source", that points at
[MMCA.Helpdesk](https://github.com/ivanball/MMCA.Helpdesk), the runnable reference app whose `Tickets`
module has the shape of the `Orders` module below (it is also the template content, staged at
pack time). The two production apps, MMCA.ADC and MMCA.Store, are private, so nothing here sends you to
their code.

> **Helpdesk carries more than this guide builds.** It also has sign-in (an `Identity` module),
> multi-tenancy, an audit trail, outbound webhooks, live messages, a message broker, and an integration
> test project. Those parts are marked with `template:begin <name>` and `template:end <name>` comments, so
> a file copied straight from it needs trimming by hand. The easier source is a throwaway app that
> already carries your names and has the optional parts resolved:
> `dotnet new mmca-app --name Contoso.Support --module Orders --aggregate Order --no-tenancy`.
> That app still includes the audit trail, webhooks, and the secrets its AppHost generates: leave their
> files and tests out until you want them.
> Wherever a step says to copy a file from Helpdesk, the same file from that app works too.

> **Reading the framework itself:** for the *why* behind each pattern, read the relevant
> [ADR](../adr/README.md). For a type-by-type tour of the framework internals, see the
> [onboarding guide](../onboarding/00-index.md).

---

## What you will build

A modular monolith with one business module and two hosts:

- **Orders** (your business module): an `Order` aggregate with `OrderComment` children, opened
  through a `Result`-returning factory, mutated through guarded methods that raise domain events, and
  exposed end-to-end through a REST controller. This is the module you later extract into its own
  service.
- A **Web API host** (the monolith) and a **Blazor Server + MudBlazor UI host** that calls the API
  server-side through Aspire service discovery.

It runs **issuer-less**: with no Identity module it registers a bare auth scheme and the
controller is `[AllowAnonymous]`, so you get a running app immediately. **Identity** is the standard
auth module you add when you want real RS256/JWKS authentication (and which becomes the **JWKS issuer**
when you extract Orders): that path is shown in Phase 2 and Phase 8.

By the end you will have a green-building solution, applied EF migrations, a running Aspire stack
(`sql` with its database, `web`, and `ui`), and passing architecture-fitness tests, plus a documented path to add Identity
and pull Orders out into a microservice.

---

## Phase 0: Prerequisites and decisions

**Install:**

- **.NET 10 SDK.** Your app targets `net10.0`; the packages ship for both `net10.0` and `net11.0`. Local
  source mode (below) needs the **.NET 11 SDK**, because it compiles the framework for both.
- **SQL Server** reachable locally (LocalDB, a container, or the one Aspire starts for you).
- **Docker Desktop** (Aspire provisions SQL Server as a container for the monolith; Redis and RabbitMQ
  join in the extraction phase).
- **EF Core tools:** `dotnet tool install --global dotnet-ef`.

**Decide how to consume MMCA.Common (two modes, switchable in one file):**

1. **NuGet (nuget.org)** is the production path for any standalone app. The `MMCA.Common.*` packages
   are published to nuget.org, so `dotnet add package MMCA.Common.API` (or any other package in the
   set) restores with no token, no credentials, and no extra feed. GitHub Packages is kept as a
   mirror of the same releases rather than the primary path: its NuGet registry requires a personal
   access token with `read:packages` even for public packages, so reach for it only if you already
   restore from it. See [ADR-053](../adr/053-dual-registry-package-publishing.md).
2. **Local source (`UseLocalMMCA`)** references `../MMCA.Common/Source/` directly via `local.props`.
   Use this when your app sits in the same workspace as MMCA.Common and you want to co-develop the
   framework and the app together. It needs no token (MMCA.Common itself restores only from nuget.org).

> When using local source mode, after editing MMCA.Common source you must **rebuild MMCA.Common in
> Debug** before your app, or the IDE binds the stale last-built Debug reference assembly and reports
> phantom `CS0103` errors against new members. Build MMCA.Common with `-c Debug`, then build your app.

**Pick the framework version.** Every package moves together. Use the latest released tag
(see [FACTS.md](https://github.com/ivanball/MMCA.Common/blob/main/FACTS.md) for the current version; the `1.355.0` in the samples below was
current when this guide was last refreshed). Choose one version and use it for every `MMCA.Common.*` entry (Phase 1). See
[ADR-016](../adr/016-lockstep-versioning-masstransit-pin.md): there is no phased rollout and no version
skew across the set. The rule is enforced, not just advisory: the shared
`FrameworkVersionConsistencyTestsBase` fitness rule (Phase 6) fails the build when the `MMCA.Common.*`
pins in `Directory.Packages.props` disagree, so a half-finished sweep cannot ship.

---

## Phase 1: Create the solution and the build plumbing

> **Scaffolded.** `dotnet new mmca-app` writes every file in this phase. Read it to know what each
> one does; you do not need to type any of it.

The plumbing files are the load-bearing, easy-to-get-wrong part: about 1,050 lines across eight
files, including an 800-line `.editorconfig` and 59 package pins. Copy them from `MMCA.Helpdesk`, or
from a throwaway generated app. Lay out the repo like this:

```
Contoso.Support/
  Contoso.Support.slnx
  Directory.Build.props
  Directory.Build.targets         (local-source swap: PackageReference -> ProjectReference when UseLocalMMCA)
  Directory.Packages.props
  global.json
  nuget.config
  local.props.template            (copy to local.props for local-source mode; gitignore it in a real app)
  .editorconfig                   (copy MMCA.Helpdesk's verbatim; it drives the 5 analyzers)
  .gitignore
  Source/
    Modules/                      (one folder per business module: Orders)
    Hosts/                        (runnable entry points)
      Contoso.Support.Web           (the monolith REST API host)
      UI/Contoso.Support.UI.Web     (the Blazor Server + MudBlazor front end)
    Hosting/                      (Aspire AppHost + one migrations project per database)
    Services/                     (added later, in the extraction phase)
  Tests/
    Modules/  Hosts/  Architecture/   (four projects: domain, application, UI pages, architecture; Integration/E2E are optional adds)
```

### `Directory.Packages.props` (Central Package Management)

Versions live here, not in individual `.csproj` files. List **every** `MMCA.Common.*` package you
consume at one version (the count is owned by [FACTS.md](https://github.com/ivanball/MMCA.Common/blob/main/FACTS.md),
the lockstep rule by [ADR-016](../adr/016-lockstep-versioning-masstransit-pin.md)). Pin no messaging
library: the broker transports are framework code, and MassTransit is banned, so
`DependencyVersionTestsBase` fails the build on any `MassTransit*` entry
([ADR-118](../adr/118-message-transport-library-policy.md)):

```xml
<Project>
  <PropertyGroup>
    <ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>
  </PropertyGroup>
  <ItemGroup>
    <!-- MMCA Common packages: all at one version, bumped in lockstep -->
    <PackageVersion Include="MMCA.Common.Shared" Version="1.355.0" />
    <PackageVersion Include="MMCA.Common.Domain" Version="1.355.0" />
    <PackageVersion Include="MMCA.Common.Application" Version="1.355.0" />
    <PackageVersion Include="MMCA.Common.Infrastructure" Version="1.355.0" />
    <PackageVersion Include="MMCA.Common.API" Version="1.355.0" />
    <PackageVersion Include="MMCA.Common.Grpc" Version="1.355.0" />
    <PackageVersion Include="MMCA.Common.UI" Version="1.355.0" />
    <PackageVersion Include="MMCA.Common.UI.Web" Version="1.355.0" />
    <!-- MAUI heads only: the one MAUI-TFM package (ADR-042); web-only apps skip it -->
    <PackageVersion Include="MMCA.Common.UI.Maui" Version="1.355.0" />
    <PackageVersion Include="MMCA.Common.Aspire" Version="1.355.0" />
    <PackageVersion Include="MMCA.Common.Aspire.Hosting" Version="1.355.0" />
    <PackageVersion Include="MMCA.Common.Testing" Version="1.355.0" />
    <PackageVersion Include="MMCA.Common.Testing.E2E" Version="1.355.0" />
    <PackageVersion Include="MMCA.Common.Testing.UI" Version="1.355.0" />
    <PackageVersion Include="MMCA.Common.Testing.Architecture" Version="1.355.0" />
    <!-- Third-party versions: copy the relevant rows from MMCA.Helpdesk/Directory.Packages.props -->
    <!-- (EF Core, Riok.Mapperly, MudBlazor, xunit.v3, bunit, Aspire.*, OpenTelemetry.*, the 5 analyzers, etc.) -->
  </ItemGroup>
</Project>
```

Then in each `.csproj` you reference a package with **no version**:
`<PackageReference Include="MMCA.Common.Domain" />`.

### `Directory.Build.props`

This sets the language/build mode, wires the five analyzers at error severity, and links the per-module
identifier-alias files into every project. Copy
`MMCA.Helpdesk/Directory.Build.props` and adapt the module-alias `<Compile Include ... Link>` block to
your modules. The critical pieces:

```xml
<Project>
  <!-- Optional: local.props sets UseLocalMMCA; the actual PackageReference -> ProjectReference swap
       lives in a companion Directory.Build.targets (copy MMCA.Helpdesk's verbatim). -->
  <Import Project="local.props" Condition="Exists('local.props')" />

  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
    <LangVersion>preview</LangVersion>
    <TreatWarningsAsErrors>true</TreatWarningsAsErrors>
    <AnalysisLevel>latest</AnalysisLevel>
    <AnalysisMode>All</AnalysisMode>
    <CodeAnalysisTreatWarningsAsErrors>true</CodeAnalysisTreatWarningsAsErrors>
    <EnforceCodeStyleInBuild>true</EnforceCodeStyleInBuild>
    <GenerateDocumentationFile>true</GenerateDocumentationFile>
    <NoWarn>$(NoWarn);CS1591;RMG020;EXTEXP0001</NoWarn>
  </PropertyGroup>

  <!-- Test projects: xUnit1051 (pass a CancellationToken) everywhere, CA2263 (prefer the generic
       overload) in the reflection-based architecture tests -->
  <PropertyGroup Condition="$(MSBuildProjectName.EndsWith('Tests'))">
    <NoWarn>$(NoWarn);xUnit1051</NoWarn>
  </PropertyGroup>
  <PropertyGroup Condition="$(MSBuildProjectName.EndsWith('.Architecture.Tests'))">
    <NoWarn>$(NoWarn);CA2263</NoWarn>
  </PropertyGroup>

  <!-- The five analyzers, all at error severity (Meziantou, VS.Threading, Roslynator, Sonar, StyleCop) -->
  <ItemGroup Condition="'$(MSBuildProjectExtension)' != '.dcproj'">
    <PackageReference Include="Meziantou.Analyzer"> ... </PackageReference>
    <PackageReference Include="Microsoft.VisualStudio.Threading.Analyzers"> ... </PackageReference>
    <PackageReference Include="Roslynator.Analyzers"> ... </PackageReference>
    <PackageReference Include="SonarAnalyzer.CSharp"> ... </PackageReference>
    <PackageReference Include="StyleCop.Analyzers"> ... </PackageReference>
  </ItemGroup>

  <!-- Identifier-type aliases linked into all projects (one block per module Shared project). Not into
       the AppHost, which references no module assembly. -->
  <ItemGroup Condition="'$(MSBuildProjectExtension)' != '.dcproj' and '$(IsAspireHost)' != 'true'">
    <Compile Include="$(MSBuildThisFileDirectory)Source\Modules\Orders\Contoso.Support.Orders.Shared\Contoso.Support.Orders.GlobalUsings.IdentifierType.cs"
             Link="GlobalUsings\Contoso.Support.Orders.GlobalUsings.IdentifierType.cs"
             Condition="'$(MSBuildProjectName)' != 'Contoso.Support.Orders.Shared'" />
    <!-- ...one more block per additional module's *.Shared alias file -->
  </ItemGroup>

  <!-- OpenAPI for extracted service hosts (used from Phase 8 on) -->
  <ItemGroup Condition="$(MSBuildProjectName.EndsWith('.Service'))">
    <PackageReference Include="Microsoft.AspNetCore.OpenApi" />
  </ItemGroup>
</Project>
```

> **Why the identifier-alias linking matters.** Each module declares `global using
> {Entity}IdentifierType = int;` (or `Guid`) in one file in its `*.Shared` project. The
> `<Compile Include ... Link>` block makes that alias visible in **every** project solution-wide.
> Always use the alias (`OrderIdentifierType`), never the raw `int`. An alias may only name a
> primitive, a type every project can see. A strongly typed identifier (Phase 3b) gets no alias.

### `global.json`, `nuget.config`, `local.props.template`

```jsonc
// global.json: the .NET 10 SDK band, and Microsoft Testing Platform (xUnit v3) as the test runner,
// not VSTest. In local source mode pin the .NET 11 SDK instead (MMCA.Helpdesk does).
{
  "sdk": { "version": "10.0.100", "rollForward": "latestFeature" },
  "test": { "runner": "Microsoft.Testing.Platform" }
}
```

```xml
<!-- nuget.config (NuGet mode): everything, MMCA.* included, comes from nuget.org. No credentials.
     The single `*` mapping is also supply-chain hygiene: it stops a package from another feed being
     substituted for one you expect. This is MMCA.Common's own nuget.config shape. -->
<configuration>
  <packageSources>
    <clear />
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
  </packageSources>
  <packageSourceMapping>
    <packageSource key="nuget.org"><package pattern="*" /></packageSource>
  </packageSourceMapping>
</configuration>
```

You only need the GitHub Packages mirror in two cases: you are pinning a version released before
nuget.org publishing began (there was no backfill, so those versions exist on GitHub Packages only),
or your organization already restores `MMCA.*` from that feed. In that case add the feed *beside*
nuget.org, source-map `MMCA.*` to it, and supply a token. Note the `auditSources` block: GitHub
Packages serves no NuGet vulnerability data, so an unrestricted audit reports NU1900 against it.

```xml
<!-- Optional: MMCA.* from the GitHub Packages mirror. Needs a token with read:packages. -->
<configuration>
  <packageSources>
    <add key="github-mmca" value="https://nuget.pkg.github.com/ivanball/index.json" />
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
  </packageSources>
  <auditSources>            <!-- GitHub Packages serves no vuln data; restrict audit to nuget.org -->
    <clear />
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
  </auditSources>
  <packageSourceMapping>
    <packageSource key="github-mmca"><package pattern="MMCA.*" /></packageSource>
    <packageSource key="nuget.org"><package pattern="*" /></packageSource>
  </packageSourceMapping>
  <packageSourceCredentials>
    <github-mmca>
      <add key="Username" value="<your-user>" />
      <add key="ClearTextPassword" value="%GITHUB_TOKEN%" />
    </github-mmca>
  </packageSourceCredentials>
</configuration>
```

```xml
<!-- local.props.template: copy to local.props (gitignored) to build against MMCA.Common source.
     Directory.Build.targets reads UseLocalMMCA and swaps each MMCA.Common.* PackageReference for a
     ProjectReference under LocalMMCAPath. MMCA.Helpdesk ships local.props ACTIVE (so it builds
     straight against framework source); a generated app only gets one with --local-mmca. -->
<Project>
  <PropertyGroup>
    <UseLocalMMCA>true</UseLocalMMCA>
    <LocalMMCAPath>$(MSBuildThisFileDirectory)..\MMCA.Common\Source\</LocalMMCAPath>
  </PropertyGroup>
</Project>
```

**Checkpoint:** create the solution with `dotnet new sln --name Contoso.Support --format slnx`.
`dotnet build Contoso.Support.slnx` then succeeds with one warning, "Unable to find a project to restore"
(there are no projects yet). The build properties and package pins are first used when Phase 2 adds a project.

---

## Phase 2: Scaffold the module project set

> **Scaffolded.** `dotnet new mmca-app` creates this project set for your first module, and
> `pwsh build/add-module.ps1` adds another one later: it drives `dotnet new mmca-module` and then
> applies the wire-ups the template can only print (the solution entries, the host and
> architecture-test project references, the identifier-alias link, the map lines, the three host
> registrations, the frozen event contract, the per-module database wiring, and the first migration). See the
> [templates guide](common-TEMPLATES.md).

Each business module is a set of layered projects under `Source/Modules/<Module>/`. Pattern source:
`MMCA.Helpdesk/Source/Modules/Tickets/`. For
**Orders**:

| Project | References | Holds |
|---|---|---|
| `Contoso.Support.Orders.Shared` | `MMCA.Common.Shared`, `MMCA.Common.Domain` | DTOs, request records, **identifier aliases** and strongly typed ids, the status enum, integration events |
| `Contoso.Support.Orders.Domain` | `MMCA.Common.Domain`, the Shared project | aggregate, child entities, invariants, the lifecycle enumeration, domain events |
| `Contoso.Support.Orders.Application` | `MMCA.Common.Application`, Riok.Mapperly, the Shared + Domain projects | use cases (command/query + handler), validators, mappers, event handlers, module DI |
| `Contoso.Support.Orders.Infrastructure` | `MMCA.Common.Infrastructure`, the Application project | EF entity configurations, infra DI |
| `Contoso.Support.Orders.API` | `MMCA.Common.API`, the Application + Infrastructure projects | REST controller, the `IModule`, the module-composition DI, error-text resources |

Every one of them is a plain class library, because `Directory.Build.props` holds everything they share.
The whole Application project file, for example:

```xml
<!-- Contoso.Support.Orders.Application.csproj -->
<Project Sdk="Microsoft.NET.Sdk">
  <ItemGroup>
    <PackageReference Include="MMCA.Common.Application" />
    <PackageReference Include="Riok.Mapperly" PrivateAssets="all" />
    <ProjectReference Include="..\Contoso.Support.Orders.Domain\Contoso.Support.Orders.Domain.csproj" />
    <ProjectReference Include="..\Contoso.Support.Orders.Shared\Contoso.Support.Orders.Shared.csproj" />
  </ItemGroup>
</Project>
```

The layering is enforced twice by the framework (compile-time MSBuild guard + the architecture fitness rules in
Phase 6), so a forbidden reference fails the build. See
[ADR-015](../adr/015-architecture-fitness-functions.md).

**Identity is optional and omitted here.** Running issuer-less (a bare auth scheme + an
`[AllowAnonymous]` controller) is the fastest path to a running app. Add an
Identity module when you want people to sign in or are about to extract a service (Phase
8). The fastest start is `dotnet new mmca-app --sign-in`, or the `Identity` module in MMCA.Helpdesk with
its namespaces renamed: local accounts, with the API host as its own token issuer
(`AddCommonAuthentication` in place of the bare scheme of Phase 5). Then flip the controller to `[Authorize]`.
Set `Authentication:JwtBearer:Authority` and `Jwt:Audience` only when another host issues the tokens,
which is the Phase 8 case.

---

## Phase 3: The vertical slice end-to-end (the heart of it)

> **Scaffolded.** The generated module already contains this slice and six more, worked end to end.
> `dotnet new mmca-command` and `dotnet new mmca-query` add another one. This phase is the one to
> actually read: it is the path every feature you add will follow.

Implement Orders create and read. This traces the same path for every feature you will ever add (the
reference app then repeats it for update, delete, status change, and comment add/edit/remove). Pattern
source for each step is the MMCA.Helpdesk `Ticket` aggregate, which is this code under its own names.
The code blocks leave out `using` directives and namespaces (a namespace follows its folder); the file of
the same name in the reference app shows them.

### 3a. Domain: aggregate, invariants, events

Entities inherit the framework hierarchy: `BaseEntity<TId>` to `AuditableBaseEntity<TId>` (adds
soft-delete `IsDeleted` + audit fields) to `AuditableAggregateRootEntity<TId>` (adds the domain-events
collection and child-collection helpers). **Aggregates use factory methods that return `Result<T>`,
never public constructors.** See [ADR-013](../adr/013-result-pattern.md).

Use **database-generated** integer ids (the `[IdValueGenerated]` attribute + the
`OrderIdentifierType = int` alias), as the reference app does. That has one important consequence:
the factory does **not** raise an "Added" domain event, because the id is still `0` at that point:
creation is signalled by an integration event the create handler publishes *after the save*, once the
real id exists (see 3c). Mutations raise a single `OrderChanged` domain event carrying the kind of
change:

```csharp
// Source/Modules/Orders/Contoso.Support.Orders.Domain/Orders/DomainEvents/OrderChanged.cs
public sealed record class OrderChanged(DomainEntityState State, OrderIdentifierType OrderId)
    : EntityChangedEvent<OrderIdentifierType>(State, OrderId);
```

The aggregate's status is a **smart enumeration** ([ADR-104](../adr/104-smart-enums-as-opt-in-capability.md)), so the
lifecycle rules sit on its members. The wire contract stays the plain `OrderStatus` enum (3b), and the two
meet at two conversion points only: the status handler on the way in (`FromContract`) and the DTO mapper
on the way out (`ToContract`):

```csharp
// Source/Modules/Orders/Contoso.Support.Orders.Domain/Orders/OrderLifecycle.cs
[JsonConverter(typeof(EnumerationJsonConverterFactory))]
public sealed class OrderLifecycle : Enumeration<OrderLifecycle>
{
    // Each value AND name equals the OrderStatus member's: the number goes on the wire, the name into the column.
    public static readonly OrderLifecycle Open = new(0, "Open", isLocked: false);
    public static readonly OrderLifecycle InProgress = new(1, "InProgress", isLocked: false);
    public static readonly OrderLifecycle Resolved = new(2, "Resolved", isLocked: false);
    public static readonly OrderLifecycle Closed = new(3, "Closed", isLocked: true);

    private OrderLifecycle(int value, string name, bool isLocked)
        : base(value, name) => IsLocked = isLocked;

    public bool IsLocked { get; } // a locked order takes no comment changes

    public static Result<OrderLifecycle> FromContract(OrderStatus status) => FromValue((int)status);

    public OrderStatus ToContract() => (OrderStatus)Value;
}
```

Then the aggregate root itself:

```csharp
// Source/Modules/Orders/Contoso.Support.Orders.Domain/Orders/Order.cs
[IdValueGenerated]
public sealed class Order : AuditableAggregateRootEntity<OrderIdentifierType>
{
    public string Title { get; private set; }
    public string Description { get; private set; }
    public OrderLifecycle Status { get; private set; }
    public int RequesterUserId { get; private set; } // resolved from Identity once you add it

    private readonly List<OrderComment> _comments = [];

    [Navigation(IsCollection = true)]
    public IReadOnlyCollection<OrderComment> Comments => _comments.AsReadOnly();

    private Order(string title, string description, int requesterUserId) // EF + factory materializer
    {
        Title = title;
        Description = description;
        RequesterUserId = requesterUserId;
        Status = OrderLifecycle.Open;
    }

    public static Result<Order> Create(OrderIdentifierType? id, string title, string description, int requesterUserId)
    {
        var validation = Result.Combine(
            OrderInvariants.EnsureTitleIsValid(title, nameof(Create)),
            OrderInvariants.EnsureDescriptionIsValid(description, nameof(Create)));
        if (validation.IsFailure)
        {
            return Result.Failure<Order>(validation.Errors);
        }

        // When the id is DB-generated, leave it default; the supplied id is only used for engines that
        // do not generate keys. No "Added" domain event here (the id is still 0).
        var order = new Order(title, description, requesterUserId)
        {
            Id = typeof(Order).IsIdValueGenerated ? default : id!.Value,
        };
        return Result.Success(order);
    }

    public Result ChangeStatus(OrderLifecycle newStatus)
    {
        ArgumentNullException.ThrowIfNull(newStatus);

        if (Status.Equals(newStatus))
        {
            return Result.Success();
        }

        Status = newStatus;
        AddDomainEvent(new OrderChanged(DomainEntityState.Updated, Id)); // dispatched after SaveChanges
        return Result.Success();
    }

    public override Result Delete() // soft-delete + cascade to comments
    {
        var result = base.Delete();
        if (result.IsFailure)
        {
            return result;
        }

        foreach (var comment in _comments.Where(c => !c.IsDeleted))
        {
            comment.Delete();
        }

        AddDomainEvent(new OrderChanged(DomainEntityState.Deleted, Id));
        return result;
    }

    // AddComment / EditComment / RemoveComment / UpdateDetails follow the same shape: guard with an
    // invariant, mutate, AddDomainEvent(new OrderChanged(DomainEntityState.Updated, Id)).
}
```

The reference aggregate also implements two framework markers, `IAuditedEntity` (field-level change
history) and `ITenantEntity` (rows separated per tenant). Add either one when you turn that feature on.

Invariants are static methods returning `Result` (each takes a `source` for error provenance),
combined with `Result.Combine(...)`. The framework's `CommonInvariants` covers the usual string checks,
with one error code per rule; write `Error.Invariant(...)` yourself for the rules only your domain knows:

```csharp
// Source/Modules/Orders/Contoso.Support.Orders.Domain/Orders/OrderInvariants.cs
public static class OrderInvariants
{
    // The lengths come from the wire contract (3b), so the UI, the validators and the column agree.
    public const int TitleMaxLength = OrderDTO.TitleMaxLength;
    public const int DescriptionMaxLength = OrderDTO.DescriptionMaxLength;
    public const int CommentBodyMaxLength = OrderCommentDTO.BodyMaxLength;

    public static Result EnsureTitleIsValid(string title, string source)
        => Result.Combine(
            CommonInvariants.EnsureStringIsNotEmpty(title, "Order.Title.Empty", "Order title cannot be empty.", source, nameof(title)),
            CommonInvariants.EnsureStringMaxLength(title, TitleMaxLength, "Order.Title.TooLong", $"Order title cannot exceed {TitleMaxLength} characters.", source, nameof(title)));

    public static Result EnsureStatusAllowsComments(OrderLifecycle status, string source)
        => status is { IsLocked: true }
            ? Result.Failure(Error.Invariant(
                code: "Order.Closed",
                message: "Comments cannot be added to a closed order.",
                source: source,
                target: nameof(status)))
            : Result.Success();

    // EnsureDescriptionIsValid and EnsureCommentBodyIsValid follow the shape of EnsureTitleIsValid.
}
```

`OrderComment` inherits `AuditableBaseEntity<OrderCommentId>` and is `[IdValueGenerated]`
too, with its own `Create(...)` factory. Manage children **through the aggregate root**: `Order`
exposes `AddComment` / `EditComment` / `RemoveComment` that validate, mutate `_comments`, and raise
`OrderChanged`: never mutate the collection or a comment from outside the aggregate.

### 3b. Shared: DTO, request, integration event, aliases

```csharp
// Contoso.Support.Orders.GlobalUsings.IdentifierType.cs  (linked solution-wide via Directory.Build.props)
global using OrderIdentifierType = int;
```

The child's id is a **strongly typed identifier** ([ADR-115](../adr/115-strongly-typed-identifiers-opt-in.md)), so
the compiler refuses a comment id where an order id belongs. It is a bare integer on the wire and in the
database, and code names the wrapper directly:

```csharp
// Source/Modules/Orders/Contoso.Support.Orders.Shared/Orders/OrderCommentId.cs
[JsonConverter(typeof(StronglyTypedIdJsonConverterFactory))]
public readonly record struct OrderCommentId(int Value) : IStronglyTypedId<OrderCommentId, int>
{
    public static OrderCommentId From(int value) => new(value);

    public override string ToString() => Value.ToString(CultureInfo.InvariantCulture);
}
```

The read model implements `IBaseDTO<TId>` (the framework read-side contract) and carries its children.
It also implements **`IConcurrencyAware`**, exposing the `RowVersion` the controller emits as the
response `ETag`. The client hands that tag straight back as the `If-Match` precondition of its next
write, so a conflicting concurrent edit surfaces as 412 instead of silently last-write-winning (see
[ADR-035](../adr/035-optimistic-concurrency.md)):

```csharp
public record class OrderDTO : IBaseDTO<OrderIdentifierType>, IConcurrencyAware
{
    public const int TitleMaxLength = 200; // the UI caps its input boxes at these
    public const int DescriptionMaxLength = 4000;

    public required OrderIdentifierType Id { get; init; }
    public required byte[] RowVersion { get; init; } // ADR-035: served as the response ETag
    public required string Title { get; init; }
    public required string Description { get; init; }
    public required OrderStatus Status { get; init; } // the wire enum; sent as its number
    public required int RequesterUserId { get; init; }
    public IReadOnlyCollection<OrderCommentDTO> Comments { get; init; } = [];
}

// Orders/IntegrationEvents/OrderOpenedIntegrationEvent.cs (the *.IntegrationEvents namespace is a fitness rule).
// Integration events derive BaseIntegrationEvent, which supplies SchemaVersion (default 1,
// fitness-enforced): a breaking change uses a NEW event type + upcaster, never a reshape. See ADR-010.
// [EventName] is the stable outbox/inbox identity, and EventConventionTestsBase fails an
// integration event that does not declare one.
[EventName("Orders.OrderOpened.v1")]
public sealed record class OrderOpenedIntegrationEvent(OrderIdentifierType OrderId, int RequesterUserId)
    : BaseIntegrationEvent;
```

Plain request bodies (e.g. `OrderUpdateRequest`, `AddCommentRequest`) live in Shared too. Name the
update body with the **`*UpdateRequest`** suffix and give it **no** concurrency token: the precondition
travels in the `If-Match` header alone, and a token in the body would give the same check a second,
competing source. The `ConcurrencyConventionTestsBase` fitness rule (Phase 6) keys off that suffix and
fails an `*UpdateRequest` that implements `IConcurrencyAware`.

```csharp
public sealed record class OrderUpdateRequest
{
    public required string Title { get; init; }
    public required string Description { get; init; }
}
```

The **create request doubles as the command** and is co-located with its use case in Application (next
section). `ICommand<TResult>` states its answer, `ICacheInvalidating<Order>` makes a successful create
evict cached order reads, and `ITransactional` puts the insert and the event the handler publishes in one
transaction. Every command and query also states who may run it: `IRequiresPermission`, or
`[AuthorizationNotRequired]` with the reason:

```csharp
// Source/Modules/Orders/.../Application/Orders/UseCases/Create/OrderCreateRequest.cs
[AuthorizationNotRequired("Every caller the endpoint admits may open an order.")]
public record class OrderCreateRequest : ICreateRequest, ICommand<Result<OrderDTO>>, ICacheInvalidating<Order>, ITransactional
{
    public required string Title { get; init; }
    public required string Description { get; init; }
    public required int RequesterUserId { get; init; }
}
```

How the eviction finds the cached reads is worth
reading in ["Caching is a pair"](#caching-is-a-pair-and-you-wire-both-halves) below.

### 3c. Application: use case, validator, mapper, DI

A command handler implements `ICommandHandler<TCommand, TResult>` and stays thin: the decorator
pipeline supplies logging, caching, validation, and the transaction around it. The request is turned
into the aggregate by an `IEntityRequestMapper` (which calls the domain factory), and a FluentValidation
validator + the Mapperly `*RequestMapper`/`*DTOMapper` are all auto-discovered by convention scanning.
A create handler derives the framework's `CreateEntityHandlerBase<TCreateRequest, TEntity, TId, TDTO>`,
which runs the mapper, adds the entity, calls `SaveChangesAsync`, and maps the result to the DTO.
Because the id is DB-generated, the handler publishes the **integration event after the save**, when
the real id exists, from the base's `OnCreatedAsync` hook. The request is `ITransactional`, so the hook
runs before the commit, and the event is dispatched only after it: a rollback drops both the order and
the event:

```csharp
public sealed class CreateOrderHandler(
    IUnitOfWork unitOfWork,
    IEntityRequestMapper<Order, OrderCreateRequest, OrderIdentifierType> requestMapper,
    IEventBus eventBus,
    OrderDTOMapper dtoMapper)
    : CreateEntityHandlerBase<OrderCreateRequest, Order, OrderIdentifierType, OrderDTO>(
        unitOfWork, requestMapper, dtoMapper)
{
    // Runs after SaveChangesAsync, so the DB-generated entity.Id is populated, and inside the
    // transaction. PublishForAsync names the entity the event belongs with, so an outbox row is written
    // to that entity's database. In-process now, over the broker once Orders is extracted (no handler change).
    protected override Task OnCreatedAsync(Order entity, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(entity);

        return eventBus.PublishForAsync<Order>(
            new OrderOpenedIntegrationEvent(entity.Id, entity.RequesterUserId), cancellationToken);
    }
}
```

The reference module keeps the update verb too, with a small subclass of the framework's
`UpdateEntityHandler` that eager-loads the comments the response carries.

Module DI uses C# extension types (the framework's registration idiom). You make one explicit
registration (the entity query service that powers read endpoints), let
`ScanModuleApplicationServices` find your handlers, validators, mappers, update appliers, and event
handlers by convention, then call `AddEntityCrud<...>()`, which closes the framework's generic
create, update, and delete handlers over the module's types. A verb the module handles itself (here,
create and update) keeps its own handler in either call order: the scan appends its handlers,
`AddEntityCrud` only `TryAdd`s the generic ones, and the container resolves the last registration. What
does lose a verb silently is a handler you register by hand with `TryAdd` *after* `AddEntityCrud`. The
same call registers the validator bridge for the closed `UpdateEntityCommand<,,>`, which is what keeps an
`OrderUpdateRequestValidator` running in the validating decorator:

```csharp
public static class DependencyInjection
{
    extension(IServiceCollection services)
    {
        public IServiceCollection AddModuleOrdersApplication()
        {
            // No navigation populator: eager loading goes through repository includes, and AddApplication
            // registers a null populator for every entity.
            services.TryAddScoped<IEntityQueryService<Order, OrderDTO, OrderIdentifierType>,
                EntityQueryService<Order, OrderDTO, OrderIdentifierType>>();

            services.ScanModuleApplicationServices<ClassReference>(); // ClassReference = an anchor type in this assembly

            // The generic write side: TryAdd, so CreateOrderHandler and OrderUpdateHandler keep their verbs.
            services.AddEntityCrud<Order, OrderDTO, OrderIdentifierType, OrderCreateRequest, OrderUpdateRequest>();
            return services;
        }
    }
}
```

That scan is also what picks up the **consuming** side of both event paths, and the reference app ships
one of each so the distinction is visible in running code rather than only in prose:

- `Orders/DomainEventHandlers/OrderChangedAuditHandler` implements `IDomainEventHandler<OrderChanged>`.
  Intra-module, dispatched in-process by `DomainEventDispatcher` after `SaveChangesAsync` (deferred
  until after the commit when a transaction is open, so a handler never acts on state that rolls back).
- `Orders/IntegrationEventHandlers/OrderOpenedHandler` implements
  `IIntegrationEventHandler<OrderOpenedIntegrationEvent>`. Cross-module, published through `IEventBus`:
  dispatched in-process after the commit today, delivered through the outbox and the broker once Orders is
  extracted, with no change to this handler. The outbox is off by default while the bus is in-process, so
  a failed handler is logged and not retried; set `MessageBus:EnableOutbox` to `true` when a handler needs
  retry before you have a broker. See [ADR-003](../adr/003-outbox-dual-dispatch.md).

Neither is registered by hand. Put a handler in the module's Application assembly and the convention
scan finds it.

### 3d. Infrastructure: EF configuration, no per-module context

There is exactly **one** context at runtime, the framework's sealed `SQLServerDbContext` (one
instance per database), and a module declares **no DbContext class of its own**, abstract or
concrete. The model is built from the entity configurations alone, so there is no `DbSet` list to
keep in step. **Never write a per-module or per-app DbContext class** (see
[ADR-006](../adr/006-database-per-service.md) and the "Don't split SQLServerDbContext" rule).

You supply EF configurations that inherit `EntityTypeConfigurationSQLServer<TEntity, TId>` (the base
wires `Id`, `IsDeleted` + soft-delete query filter, audit fields, and the concurrency token):

```csharp
internal sealed class OrderConfiguration : EntityTypeConfigurationSQLServer<Order, OrderIdentifierType>
{
    public override void Configure(EntityTypeBuilder<Order> builder)
    {
        base.Configure(builder); // Id, IsDeleted + filter, audit fields, concurrency token
        builder.Property(t => t.Title).HasMaxLength(OrderInvariants.TitleMaxLength).IsRequired();
        builder.Property(t => t.Description).HasMaxLength(OrderInvariants.DescriptionMaxLength).IsRequired();
        builder.Property(t => t.Status) // stored as the member name
            .HasConversion(new EnumerationNameValueConverter<OrderLifecycle>()).HasMaxLength(32).IsRequired();
        builder.HasMany(t => t.Comments).WithOne(c => c.Order).HasForeignKey(c => c.OrderId).IsRequired();
        builder.Navigation(t => t.Comments).UsePropertyAccessMode(PropertyAccessMode.Field);
    }
}
```

The child gets its own configuration of the same shape (`OrderCommentConfiguration`, which caps `Body`).

Configurations are **auto-discovered by assembly-name convention**: at run time the framework scans the
`*.Infrastructure` assemblies **already loaded** into the process. So the module's
`Infrastructure/DependencyInjection.cs` registers nothing (`AddModuleOrdersInfrastructure()` just
returns `services`) and must still be called: that call is what makes the host load the assembly, and
without it the model silently maps no order table. The design-time factory names the assembly instead
(Phase 4), through an `AssemblyReference` anchor class. You obtain a repository through
`IUnitOfWork.GetRepository<Order, OrderIdentifierType>()` (`GetReadRepository` in a query handler); you
never hand-write a context or a repository class. The module's layers are composed in the **API layer's**
DI (`AddOrdersModule` calls the Application and Infrastructure registrations; the API layer registers
nothing itself, since MVC discovers its controllers), which the module's `IModule.Register` invokes:

```csharp
// Source/Modules/Orders/Contoso.Support.Orders.API/OrdersModule.cs
public sealed class OrdersModule : IModule
{
    public string Name => "Orders";

    public void Register(IServiceCollection services, IConfigurationBuilder configuration, ApplicationSettings applicationSettings) =>
        services.AddOrdersModule();
}
```

### 3e. API: controller and error mapping

Read endpoints (get-all, paged, lookup, by id, CSV export) come for free from `EntityControllerBase<TEntity, TDTO, TId>`, which
you parameterize with the entity query service; write endpoints inject handlers directly. On failure,
`HandleFailure(result.Errors)` maps the transport-agnostic `ErrorType` to the right HTTP status as RFC
9457 ProblemDetails (Validation/Invariant to 400, NotFound to 404, Conflict to 409, Unauthorized to
401, Forbidden to 403). See [ADR-013](../adr/013-result-pattern.md). The controller is
**`[AllowAnonymous]`** while the app runs issuer-less; flip it to `[Authorize]` once you add Identity.

```csharp
[ApiController]
[Route("[controller]")]
[ApiVersion("1.0")]
[AllowAnonymous] // issuer-less seed; switch to [Authorize] after adding Identity (Phase 8)
public sealed class OrdersController(
    IEntityQueryService<Order, OrderDTO, OrderIdentifierType> queryService,
    ICommandHandler<OrderCreateRequest, Result<OrderDTO>> createHandler,
    ILogger<OrdersController> logger)
    : EntityControllerBase<Order, OrderDTO, OrderIdentifierType>(queryService, logger)
{
    // Every caller here already lists every order. Without this opt-in, GET Orders/export answers 403.
    protected override bool AllowUnscopedExport => true;

    [HttpPost]
    [Idempotent] // an Idempotency-Key header replays the first response instead of creating twice
    public async Task<ActionResult<OrderDTO>> CreateAsync(OrderCreateRequest request, CancellationToken cancellationToken)
    {
        var result = await createHandler.HandleAsync(request, cancellationToken);
        if (!result.TryGetValue(out var dto))
        {
            return HandleFailure(result.Errors);
        }

        // Build the Location URI directly: CreatedAtAction against the versioned base GetById route
        // throws "No route matches the supplied values".
        return Created(new Uri(string.Create(CultureInfo.InvariantCulture, $"Orders/{dto.Id}"), UriKind.Relative), dto);
    }
}
```

The reference app's controller goes further: `GET {id}/details`, `PUT {id}`, `PUT {id}/status`,
`DELETE {id}`, and `POST|PUT|DELETE {id}/comments[/{commentId}]`, each one a few lines: call
the handler, `HandleFailure` on failure, else return the success shape. It also carries
`[SupportsCursorPaging]`, which turns on the cursor-paged list read (`GET Orders/cursor`) its UI uses.
`PUT {id}` closes the ADR-035 loop, and the token reaches the command from the `If-Match` header rather than the body: mark
the action **`[SupportsIfMatch]`** and hand the framework's `HandleConditionalCommandWithResponseAsync` the
handler and a function that builds the command from the decoded token. The helper answers 200 with the
refreshed order and its new `ETag`. The filter refuses a request that states no
precondition with 428 before the action runs, answers 400 to a malformed tag, and rewrites a conflict
outcome to 412, which is what turns a stale write into a refusal instead of an overwrite:

```csharp
// updateHandler is ICommandHandler<UpdateEntityCommand<Order, OrderUpdateRequest, OrderIdentifierType>,
// Result<OrderDTO>>, injected into the controller's primary constructor beside createHandler.
[HttpPut("{id}")]
[SupportsIfMatch]
public Task<ActionResult<OrderDTO>> UpdateAsync(
    OrderIdentifierType id, OrderUpdateRequest request, CancellationToken cancellationToken)
{
    ArgumentNullException.ThrowIfNull(request);

    return HandleConditionalCommandWithResponseAsync(
        updateHandler,
        token => new UpdateEntityCommand<Order, OrderUpdateRequest, OrderIdentifierType>(id, request, token),
        cancellationToken: cancellationToken);
}
```

`UpdateEntityCommand<TEntity, TUpdateRequest, TId>` is the framework's generic command that
`AddEntityCrud` registered a handler for; its third positional parameter, `RowVersion`, is a
non-nullable `byte[]`, because a conditional write with no precondition never reaches a handler. The
mutation lives on the aggregate behind an `IEntityUpdateApplier`. A verb that is not a plain update
(the reference app's `PUT {id}/status`) uses a hand-written command instead and passes the same
token as its init-only `RowVersion`:
`token => new ChangeOrderStatusCommand(id, request.Status) { RowVersion = token }`.

### What the pipeline does for you

Once `AddMmcaApplicationPipeline(...)` closes the pipeline (Phase 5), every handler is wrapped by the framework's
decorator chain (outermost first). See [ADR-014](../adr/014-cqrs-decorator-pipeline.md):

```
Commands: ViewAs -> FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout -> Transactional -> your handler
Queries:  FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout -> your handler
```

The caching step is there only when the host calls `AddQueryCaching()` (Phase 5), and `ViewAs` refuses
writes from an administrator who is viewing the app as another user.

The order is load-bearing: authorization runs outside caching, so a denied query never reads or
populates the cache; validation runs before the transaction opens; cache invalidation happens after a
successful commit (outside the transaction). For a command that opts into a transaction
(`ITransactional`), both an exception and a business `Result.Failure` roll the transaction back, and a
failure also skips cache invalidation.

#### Caching is a pair, and you wire both halves

The Caching decorator is two extension points that only do something **together**, once the host has
opted in with `services.AddQueryCaching()`:

- a query implements **`IQueryCacheable`** (`CacheKey` + `CacheDuration`) and is served from cache,
- a command implements **`ICacheInvalidating<TEntity>`** and, on success, evicts every entry whose key
  starts with that entity's prefix, `EntityCachePrefix.For<TEntity>()`.

Implement only the command half and you get a write path that faithfully invalidates an empty cache;
leave out the host call and both markers are inert. Neither case gives an error or a warning,
so the reference app wires all of it. Start from the key, because the decorator matches the two sides by
**string prefix** and nothing at compile time is watching:

```csharp
// Source/Modules/Orders/.../Application/Orders/OrderCacheKeys.cs
public static class OrderCacheKeys
{
    // The framework's prefix for the aggregate (its full type name), which is what the commands evict.
    public static string Prefix { get; } = EntityCachePrefix.For<Order>();
}
```

The read side opts in by implementing `IQueryCacheable`. Its key is that prefix, the query's own name
(so two queries over one id never share an entry), and every input that changes the result. The duration is a **staleness budget**, not
a performance knob: a write through the pipeline evicts the entry immediately, so it only bounds the
window for changes that bypass the pipeline (a migration, a manual edit, another writer on the same
database):

```csharp
// Source/Modules/Orders/.../Application/Orders/UseCases/GetById/GetOrderByIdQuery.cs
[AuthorizationNotRequired("Every caller the endpoint admits may read an order.")]
public sealed record GetOrderByIdQuery(OrderIdentifierType Id) : IQuery<Result<OrderDTO>>, IQueryCacheable
{
    public string CacheKey =>
        string.Create(CultureInfo.InvariantCulture, $"{OrderCacheKeys.Prefix}{nameof(GetOrderByIdQuery)}:{Id}");
    public TimeSpan CacheDuration => TimeSpan.FromMinutes(5);
}
```

The write side names the aggregate its write dirties, and states no prefix of its own. A hand-typed
prefix in one of seven commands is one rename away from a read that is never evicted, and the symptom
appears later as a stale order rather than as a failure at the write; `CacheInvalidationConventionTestsBase`
(Phase 6) fails a command that writes one.

```csharp
// Source/Modules/Orders/.../Application/Orders/UseCases/AddComment/AddCommentCommand.cs
[AuthorizationNotRequired("Every caller the endpoint admits may comment on an order.")]
public sealed record AddCommentCommand(OrderIdentifierType OrderId, string Body, int AuthorUserId)
    : ICommand<Result<OrderCommentDTO>>, ICacheInvalidating<Order>;
```

Two properties of the decorator are worth knowing before you rely on it:

- **Invalidation runs only on success.** A `Result.Failure` persisted nothing, so evicting valid
  entries would be pure loss. Assert this, because it is invisible in normal use.
- **Invalidation runs outside the transaction**, after the commit. It cannot roll back with the
  write, which is the correct trade: a spurious eviction costs one cache miss, whereas invalidating
  inside the transaction would leave the cache holding pre-write state if the commit then failed.

Both halves are testable without a database. Wire the two real decorators around stub handlers and a
dictionary-backed `ICacheService`, and the assertions say nothing about whether the substrate is
in-memory or Redis (source, in the reference app:
`Tests/Modules/Tickets/MMCA.Helpdesk.Tickets.Application.Tests/Caching/TicketCacheInvalidationTests.cs`):

```csharp
var cache = new DictionaryCache(); // a plain Dictionary behind ICacheService
var handler = new CountingQueryHandler(OrderResult()); // counts how often the real read is reached
var read = new CachingQueryDecorator<GetOrderByIdQuery, Result<OrderDTO>>(
    handler, cache, NullLogger<CachingQueryDecorator<GetOrderByIdQuery, Result<OrderDTO>>>.Instance);
var write = new CachingCommandDecorator<ChangeOrderStatusCommand, Result<OrderDTO>>(
    new StubCommandHandler(OrderResult(OrderStatus.Closed)), cache,
    NullLogger<CachingCommandDecorator<ChangeOrderStatusCommand, Result<OrderDTO>>>.Instance);

await read.HandleAsync(new GetOrderByIdQuery(OrderId)); // miss: runs the handler, caches
await read.HandleAsync(new GetOrderByIdQuery(OrderId)); // hit: handler not reached
handler.Invocations.Should().Be(1);

await write.HandleAsync(new ChangeOrderStatusCommand(OrderId, OrderStatus.Closed) { RowVersion = Token });

await read.HandleAsync(new GetOrderByIdQuery(OrderId)); // miss again: the write evicted it
handler.Invocations.Should().Be(2);
```

Add the negative case (a command returning `Result.Failure` must leave the entry in place) and one
guard that the read key still starts with the prefix every command evicts. That last test is the
one that survives a rename.

---

## Phase 4: DbContext model and migrations

> **Partly scaffolded.** The migrations project and its design-time factory are generated. Running
> `dotnet ef migrations add InitialCreate` is still yours for the first module.
> `build/add-module.ps1` runs it for a module you add later, against that module's own entities.

Create **one migrations project per (future) service database**, even while you are a monolith. This
costs nothing now and means extraction (Phase 8) needs zero migration rework. Pattern source:
`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.Migrations.SqlServer.Tickets/`.

```
Source/Hosting/Contoso.Support.Migrations.SqlServer.Orders/
  Contoso.Support.Migrations.SqlServer.Orders.csproj   (refs EF Design + SqlServer + the Orders.Infrastructure project)
  DesignTimeSQLServerDbContextFactory.cs
  Migrations/
    .editorconfig   (copy it: it turns the analyzers off for the generated files)
```

Without that `.editorconfig` (copy it from the same folder of a generated app or of Helpdesk), the
analyzers fail the build on the files EF generates.

The design-time factory uses the framework helper so `dotnet ef` can build a per-source context:

```csharp
public sealed class DesignTimeSQLServerDbContextFactory : IDesignTimeDbContextFactory<SQLServerDbContext>
{
    public SQLServerDbContext CreateDbContext(string[] args) =>
        DesignTimeDbContextHelper.CreateSqlServer(args, options =>
        {
            var connectionString = Environment.GetEnvironmentVariable("SUPPORT_ORDERS_SQL")
                ?? "Server=localhost;Database=Support;Trusted_Connection=True;TrustServerCertificate=True;MultipleActiveResultSets=True";

            options.DataSourceName = "Orders";
            // The top-level string and the "Orders" entry carry the SAME value on purpose: the
            // resolver collapses a logical name onto Default when the two connections match, which
            // is exactly what the host does at run time. The scaffolded model therefore matches the
            // running one, including the framework tables that live only on Default (ScheduledJobs).
            // Migrations add/script never connect; the string only matters for apply/database update.
            options.ConnectionStrings = new ConnectionStringSettings { SQLServerConnectionString = connectionString };
            options.DataSources["Orders"] = new DataSourceEntrySettings
            {
                SQLServerConnectionString = connectionString,
                SQLServerMigrationsAssembly = typeof(DesignTimeSQLServerDbContextFactory).Assembly.GetName().Name!,
            };
            options.AddConfigurationAssembly(typeof(Contoso.Support.Orders.Infrastructure.AssemblyReference).Assembly);
            // Where OrderCommentId is declared, so the model gives it an int column.
            options.AddStronglyTypedIdAssembly(typeof(Contoso.Support.Orders.Shared.Orders.OrderDTO).Assembly);
        });
}
```

Add the first migration (run per migrations project, always `--context SQLServerDbContext`):

```powershell
dotnet ef migrations add InitialCreate `
  --project Source/Hosting/Contoso.Support.Migrations.SqlServer.Orders `
  --startup-project Source/Hosting/Contoso.Support.Migrations.SqlServer.Orders `
  --context SQLServerDbContext
```

The optional framework tables (audit trail, scheduled jobs, webhooks) enter the model through
`options.EnableAuditTrail`, `EnableScheduler`, and `EnableWebhooks`. Set each one to match the host's own
setting, or the host starts with a model the migrations do not cover.

At runtime the host applies migrations via the framework's `InitializeDatabaseAsync(...)` driven by
`ApplicationSettings.DatabaseInitStrategy`. It takes two values: `Migrate` (the default, and the host
is the sole migrator) or `None` (throws if migrations are pending, a safety check). Anything else
fails startup before a single source is created, so a misspelled strategy is a loud configuration
error rather than a database created the wrong way.

> **Monolith collapse:** while every logical source resolves to the same connection, every entity
> collapses onto one physical database (one context, FK constraints intact) and behaves exactly like
> a classic single-DB monolith. Two configuration shapes reach that state: a top-level
> `ConnectionStrings` section and no `DataSources` at all, or `DataSources` entries that all name the
> same database (one distinct connection per engine seeds `Default`, so the framework-owned tables
> route with no top-level key). The same configurations and migrations later route to separate
> databases when you give each `DataSources` entry its own connection in the extraction phase. This
> collapse is what makes "monolith now, services later" free. See
> [ADR-006](../adr/006-database-per-service.md).

---

## Phase 5: Compose the monolith host and run it

> **Scaffolded.** Both hosts, the AppHost, and the `.resx` pairs are generated. Read this phase
> before you touch any of them: the DI sequence, the top-level connection string under Aspire,
> and the AppHost `launchSettings.json` all fail quietly rather than loudly.

### The Web host

Create `Source/Hosts/Contoso.Support.Web` (the REST API host): a `Microsoft.NET.Sdk.Web` project that
references `MMCA.Common.Aspire`, `Contoso.Support.Orders.API`, and the migrations project (the host
applies those migrations at startup). Its `appsettings.json` names the module and the database:

```json
{
  "AllowedHosts": "*",
  "Modules": { "Orders": { "Enabled": true } },
  "ApplicationSettings": { "DatabaseInitStrategy": "Migrate" },
  "ConnectionStrings": {
    "SQLServerConnectionString": "Server=localhost;Database=Support;Trusted_Connection=True;TrustServerCertificate=True;MultipleActiveResultSets=True",
    "SQLServerMigrationsAssembly": "Contoso.Support.Migrations.SqlServer.Orders"
  }
}
```

Its `Program.cs` follows the **fixed DI
sequence**, and the load-bearing rule is that `AddApplicationDecorators()` comes **last**: decorators
wrap handlers that already exist, and the module handlers are registered by `ModuleLoader` (each
`IModule.Register` composes its Application and Infrastructure layers). The host does not write that
order by hand: every handler registration (module discovery, the broker wiring) goes inside
`AddMmcaApplicationPipeline(...)`, which runs `AddApplication()` first, then each `Register` step in
order, then `AddApplicationDecorators()` last, and **seals** the collection, so a handler registered
after it throws at startup instead of running unwrapped. Registrations that are not handlers
(`AddInfrastructure`, `AddAPI`, error resources, health checks) stay outside the call, because their
order relative to the decorators does not matter:

```csharp
using MMCA.Common.API;
using MMCA.Common.API.Authorization;
using MMCA.Common.API.Startup;
using MMCA.Common.API.Startup.Auth;
using MMCA.Common.Application;
using MMCA.Common.Application.Modules;
using MMCA.Common.Aspire;
using MMCA.Common.Infrastructure;
using Contoso.Support.Orders.API;
using Contoso.Support.Orders.API.Resources;

var builder = WebApplication.CreateBuilder(args);
builder.AddServiceDefaults(); // from MMCA.Common.Aspire: OpenTelemetry, health checks, resilience

var services = builder.Services;

// Binds and validates ApplicationSettings and Modules, then builds the ModuleLoader. The host NAMES the
// module assemblies, one marker type per module: a referenced assembly no code path has touched yet is
// not loaded, so an ambient scan would silently miss it.
using var loggerFactory = LoggerFactory.Create(logging => logging.AddConsole());
var moduleHost = builder.AddModuleHost(
    [typeof(OrdersModule).Assembly],
    loggerFactory.CreateLogger<ModuleLoader>());

// Health checks. The database is REQUIRED: a host that cannot resolve its own connection string
// should fail fast rather than report healthy and take traffic it cannot serve. The flag is
// engine-agnostic because an application picks its engine from configuration. Redis/RabbitMQ checks
// are tagged optional upstream, so they report on /health without gating readiness.
builder.AddInfrastructureHealthChecks(requireDatabase: true);

// Cross-cutting edge.
services.AddCommonCors(builder.Configuration);
services.AddCommonApiVersioning();
services.AddCommonRateLimiting(builder.Configuration);
services.AddOutputCache(options => options.AddBasePolicy(policy => policy.NoCache()));
services.AddCommonResponseCompression();

// Auth. Issuer-less by default: with no Authentication:JwtBearer:Authority configured, register a
// bearer scheme that accepts no token: [AllowAnonymous] endpoints work, and a protected one answers 401. Set the authority (after you
// add Identity) to validate RS256 tokens against its JWKS instead, and set Jwt:Audience with it: there is
// no fallback audience, so a host with an authority and no audience fails at startup.
var jwtAuthority = builder.Configuration["Authentication:JwtBearer:Authority"];
if (!string.IsNullOrWhiteSpace(jwtAuthority))
{
    services.AddForwardedJwtBearer(
        authority: jwtAuthority,
        audience: JwtAudience.RequireConfigured(builder.Configuration[JwtAudience.ConfigKey]),
        configuration: builder.Configuration,
        environment: builder.Environment);
}
else
{
    services.AddAuthentication().AddJwtBearer();
    // AddAuthorizationPolicies, not the bare AddAuthorization, so both branches register the same
    // model: its fallback policy makes an endpoint that declares no authorization metadata require
    // an authenticated caller instead of publishing it anonymously.
    services.AddAuthorizationPolicies();
}

services.AddCommonExceptionHandlers();

services.AddInfrastructure(builder.Configuration); // repos, UoW, context, caching, outbox

// Teaches JSON, route binding and EF about OrderCommentId. Name every assembly that declares such an id.
services.AddStronglyTypedIds(typeof(Contoso.Support.Orders.Shared.Orders.OrderDTO).Assembly);

// Optional opt-ins on top of AddInfrastructure, each inert until its configuration section turns it
// on: field-level audit trail, the cron job runner (it runs the audit-trail retention job), and
// multi-tenancy (its resolution middleware is already part of UseCommonMiddlewarePipeline()).
services.AddAuditTrail(builder.Configuration);
services.AddScheduledJobs(builder.Configuration);
services.AddMultiTenancy(builder.Configuration);

services.AddAPI(moduleHost.ModulesSettings); // controllers, idempotency, exception handlers

// Contribute the module's error-code translations to the edge localizer (ADR-027), so domain
// Error.Code values come back as localized ProblemDetails messages. One call per module.
services.AddErrorResources<OrdersErrorResources>();

// Turns the caching decorators on. Without it IQueryCacheable and ICacheInvalidating do nothing.
services.AddQueryCaching();

// Application pipeline (ADR-014): AddApplication() first, each Register step in order,
// AddApplicationDecorators() LAST, then the collection is sealed.
services.AddMmcaApplicationPipeline(pipeline => pipeline
    .Register(moduleHost.RegisterModules)
    // InProcessMessageBus until a broker is configured; after the modules so its Replace calls win.
    .Register(s => s.AddBrokerMessaging(builder.Configuration)));

services.AddModuleHealthChecks(moduleHost.ModuleLoader); // per-module readiness, after the modules are known

var app = builder.Build();
await app.Services.InitializeDatabaseAsync(moduleHost.ApplicationSettings, moduleHost.ModuleLoader); // migrations / seeds
app.MapDefaultEndpoints(); // /health, /health/ready, /alive
// exception -> correlation -> request localization -> forwarded headers -> HTTPS -> compression ->
// routing -> JSON body size limit -> CORS -> authentication -> tenant resolution -> rate limiting ->
// soft-deleted-user filter -> view-as guard -> authorization -> output cache -> JWKS/OIDC endpoints ->
// controllers. Rate limiting sits AFTER authentication on
// purpose (ADR-019): the partition keys off the authenticated principal.
app.UseCommonMiddlewarePipeline();
await app.RunAsync();
```

Modules are discovered by `ModuleLoader` in the assemblies the host names and registered in
topological dependency order (Kahn's algorithm) from their `IModule` implementations. Adding a module
means adding its marker assembly to that list. `OrdersModule` is a leaf (no dependencies); its
`Register(...)` calls `AddOrdersModule`, which wires the Application (handler/validator/mapper scan)
and Infrastructure layers. Disabled peers get stub registrations so cross-module interfaces still
resolve. See [ADR-008](../adr/008-service-extraction-topology.md). Monolith config: one database
(every logical source on the same connection) and no `MessageBus:Provider`, so the framework selects
the `InProcessMessageBus`.

The reference app's host adds what a deployment needs: Key Vault configuration, the Azure Monitor
exporter, and a shared DataProtection key ring, all from `MMCA.Common.Azure` and all inactive until
configured.

### The Blazor UI host

`Source/Hosts/UI/Contoso.Support.UI.Web` is a **Blazor Server + MudBlazor** front end. It holds no domain
logic and no DbContext. It references `MudBlazor`, `MMCA.Common.UI`, `MMCA.Common.UI.Web`,
`MMCA.Common.Aspire`, and the module's `Shared` project, and calls the API through a typed `SupportApiClient` registered with
`AddHttpClient<SupportApiClient>(...)`, whose base address (`https+http://web`, from config) is
resolved by the service-discovery handler that `AddServiceDefaults()` installs. Because Blazor Server
runs the calls **server-side**, there is no browser CORS and no token to forward.

**The client returns `Result` and throws nothing for a server answer.** Every method wraps its call
in `HttpResultExecutor.ExecuteAsync` (`MMCA.Common.UI.Services.Api`) and hands the response to
`ProblemDetailsResultReader.ReadAsync` (`MMCA.Common.Shared.Http`): a 2xx is a success, and anything
else is parsed back out of the RFC 9457 body into the errors the server described, with the original
`ErrorType` preserved, so the page can show "Comments cannot be added to a closed order." and can
tell a 404 apart from a 403 without reading message text. The executor covers the other half, the
calls that never got a response at all (connection, DNS, socket, client timeout), turning them into
failures coded `Http.TransportFailure` and `Http.Timeout` rather than exceptions; the caller's own
cancellation still propagates. This is the same pattern `MMCA.Common.UI`'s `EntityServiceBase` uses.

Neither type is registered: both are static classes, so the client needs only the `using` directives
(`MMCA.Common.Shared.Abstractions`, `MMCA.Common.Shared.Http`, `MMCA.Common.UI.Services.Api`) and the
pages need `@using MMCA.Common.UI.Common` in `_Imports.razor` for the `TryGetValue` /
`LocalizedErrorMessage` helpers they branch with. `Program.cs` is the standard Razor-components host
plus `AddServiceDefaults()` / `MapDefaultEndpoints()`, `AddMudServices()`, `AddLocalization()`,
`AddScoped<ThemeService>()`, and `AddCommonUiFacades()` (the notification and dialog services the pages
inject). The reference app also bounds the circuits, rate limits its visitors, sends security headers,
and forwards each visitor's address to the API: `Program.cs` there explains each call.

Two wiring details in the layout are easy to miss, because the build passes without them:

- **`<MmcaThemeProviders />` owns the Mud providers.** Drop that one framework component at the top of
  `MainLayout.razor` instead of hand-placing `MudThemeProvider`/`MudPopoverProvider`/`MudDialogProvider`/
  `MudSnackbarProvider`: it also carries the dark/light lifecycle from
  [ADR-028](../adr/028-dark-theme-mode.md), so `<ThemeToggle />` has something to toggle.
- **`<CultureSwitcher />` needs an `ICultureApplier`.** The switcher delegates the actual switch to that
  service, which `AddUIShared()` normally registers. A UI host that does not call `AddUIShared` (this
  seed does not: it has no `ApiSettings`-backed client pipeline) must register the Blazor Web default
  itself, `services.AddScoped<ICultureApplier, EndpointCultureApplier>()`, or every page that renders the
  layout fails.

### Internationalization (ADR-027): every visible string follows the selected language

The framework ships multi-locale i18n (`en-US` + `es`) end to end; adopting it in a new app is five
mechanical steps, and MMCA.Helpdesk is the worked example for each:

1. **Externalize page strings to co-located `.resx` pairs.** Inject
   `IStringLocalizer<YourPage> L` and render `@L["Key"]`; put `YourPage.resx` + `YourPage.es.resx`
   next to the page (see `MMCA.Helpdesk.UI.Web/Components/Pages/TicketPages/Tickets.resx` and its `es` sibling).
   Snackbar/confirmation text uses whole-sentence keys (`Snackbar.Created` = "Order created
   successfully."); never compose sentences from fragments, which is why the framework offers no
   helper that stitches an entity name onto an action word: Spanish gender agreement breaks the
   moment the two halves are chosen independently. Always add the `en` and `es` values in the same
   commit, or the completeness gate below fails the build.
2. **Wire request localization + the culture switcher.** API-layer hosts get request localization for
   free from `UseCommonMiddlewarePipeline()`. A UI host calls the framework's two helpers itself:
   `app.UseCommonRequestLocalization()`, and `app.MapCultureEndpoint(httpOnly: true)` for the
   `/culture/set` endpoint the switcher navigates to (see `MMCA.Helpdesk.UI.Web/Program.cs`). Both
   admit the pseudo-locale in Development only. Drop the shared
   `<CultureSwitcher />` (and `<ThemeToggle />`) into the layout; a WASM client also calls
   `MmcaCultureBootstrap.SetBrowserCultureAsync` before `RunAsync()`.
3. **Localize backend error text by `Error.Code`.** Register
   `services.AddErrorResources<YourModuleErrorResources>()` in the host and keep a
   `YourModuleErrorResources.{resx,es.resx}` pair keyed by the module's `Error.Code` values; the
   HTTP edge then returns localized ProblemDetails messages while domain code stays culture-agnostic.
4. **Subclass the two i18n fitness gates** in your architecture-test project (Phase 6):
   `LocalizationResourceTestsBase` (every base `.resx` must have a complete, non-empty `es` sibling)
   and `LocalizedTextConventionTestsBase` (no hard-coded snackbar/title/`<PageTitle>`/breadcrumb
   literals, and every `NavItem` row states the resource type its title resolves against; mark
   deliberate literals such as brand names with an `i18n: allow` comment).
5. **Verify visually with the pseudo-locale.** In Development, pick `qps-Ploc` in the culture
   switcher: every properly externalized string renders with a `[!!` sentinel and ~40% padding, so a
   hard-coded literal or a clipped layout is immediately visible without translating anything.

MudBlazor's own component chrome (pager, pickers, filter menus) localizes automatically through the
framework's `ResxMudLocalizer`. Nav menu items localize through `NavItem`'s fourth positional
parameter, `TitleResource`: the resource type its `Title` and `Group` are resolved against at render
time, per circuit, so the menu follows the active culture.

```csharp
public IReadOnlyList<NavItem> NavItems { get; } =
[
    new("Nav.Orders", OrdersRoutePaths.Orders, Icons.Material.Filled.Receipt, typeof(OrdersUIModule)),
    new("Nav.Admin", OrdersRoutePaths.Admin, Icons.Material.Filled.Settings, typeof(OrdersUIModule),
        RequiredPermission: OrdersPermissions.Manage, Section: NavSection.Admin),
];
```

A key the resource type does not declare renders as the raw string, which keeps a not-yet-translated
entry legible instead of blank.

Gate the admin entry on a capability, not on a role name. `OrdersPermissions.Manage` above is a
`const string` your own module declares (`"orders:manage"`) and grants to a role in its
`AddPermissions(...)` call, the [ADR-020](../adr/020-permission-based-authorization.md) model.
`RequiredPermission` is matched against the
caller's `permission` claims
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/NavItem.cs`, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Layout/NavMenu.razor.cs`), which the access token
carries, one per permission your registry grants the token's role
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs`). The framework
declares no role vocabulary, so `RequiredRole` would name one of your own `RoleNames` constants and
would then have to change every time you re-cut the grants; `RequiredPermission` states what the entry
needs and leaves who gets it to the `AddPermissions(...)` call in your module registration.

### The Aspire AppHost

`Source/Hosting/Contoso.Support.AppHost` orchestrates the local stack. It is a plain `Microsoft.NET.Sdk`
project that names the hosts by path, so it has no project reference to them:

```xml
<!-- Contoso.Support.AppHost.csproj -->
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <IsAspireHost>true</IsAspireHost>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Aspire.Hosting.AppHost" />
    <PackageReference Include="Aspire.Hosting.Dotnet" />
    <PackageReference Include="Aspire.Hosting.SqlServer" />
    <PackageReference Include="MMCA.Common.Aspire.Hosting" />
  </ItemGroup>
</Project>
```

For the monolith `Program.cs` is small:

```csharp
using MMCA.Common.Aspire.Hosting;

var builder = DistributedApplication.CreateBuilder(args);
var sql = builder.AddSqlServer("sql").WithLifetime(ContainerLifetime.Persistent);
var db = sql.AddDatabase("support", "Support");

// WithSQLServerDataSource injects DataSources__Orders__SQLServerConnectionString and waits for db. It sets
// only the module's own DataSources entry, so the top-level string is set too: without it the appsettings
// localhost value survives under Aspire, the Default source and the readiness check miss the container,
// and web never turns healthy.
var web = builder.AddDotnetProject("web", "../../Hosts/Contoso.Support.Web/Contoso.Support.Web.csproj")
    .WithSQLServerDataSource(db, "Orders")
    .WithEnvironment("ConnectionStrings__SQLServerConnectionString", db.Resource.ConnectionStringExpression)
    .WithHttpHealthCheck("/health/ready") // makes WaitFor(web) mean "API healthy", not "process started"
    .WithExternalHttpEndpoints();

// The Blazor UI calls the API server-side; WithReference("web") gives its typed HttpClient the endpoint
// to resolve via service discovery, and WaitFor(web) gates the UI until the API is healthy.
builder.AddDotnetProject("ui", "../../Hosts/UI/Contoso.Support.UI.Web/Contoso.Support.UI.Web.csproj")
    .WithReference(web)
    .WaitFor(web)
    .WithExternalHttpEndpoints();

await builder.Build().RunAsync();
```

> **`WithSQLServerDataSource` already waits for the database.** It adds the reference and the
> `WaitFor(db)`. Aspire creates the empty database itself once the server accepts connections, and then the
> host's EF `Migrate` creates the tables. The extra `.WaitFor(sql)` you will see in the reference app is
> redundant.

The AppHost also needs a `Properties/launchSettings.json` (the AppHost template always ships one).
Without it, the Aspire **dashboard endpoints are never configured**, so on F5 the dashboard never
opens, no browser launches, and the AppHost appears to hang at control-plane init. Copy Helpdesk's and
give it its own ports:

```jsonc
// Source/Hosting/Contoso.Support.AppHost/Properties/launchSettings.json
{
  "profiles": {
    "https": {
      "commandName": "Project",
      "launchBrowser": true,
      "applicationUrl": "https://localhost:17300;http://localhost:15300",
      "environmentVariables": {
        "ASPNETCORE_ENVIRONMENT": "Development",
        "DOTNET_ENVIRONMENT": "Development",
        "DOTNET_DASHBOARD_OTLP_ENDPOINT_URL": "https://localhost:21300",
        "DOTNET_RESOURCE_SERVICE_ENDPOINT_URL": "https://localhost:22300"
      }
    }
  }
}
```

Run it:

```powershell
dotnet run --project Source/Hosting/Contoso.Support.AppHost
```

> **Run it interactively, from a real terminal.** The Aspire AppHost stalls at control-plane init if
> launched from a headless or background shell (no dashboard appears). Use an interactive terminal for
> any manual verification.

The dashboard lists `sql` with its `support` database, `web` (the API), and `ui` (the Blazor front end). Open the
**`ui`** endpoint to browse and open orders in the browser. To exercise the API directly, hit `POST
/Orders` then `GET /Orders` against the `web` endpoint (the API root `/` has no page and returns 404
by design). An `Idempotency-Key` header is optional: a repeated POST with the same key gets the first
response back. Confirm 201 then 200, that audit fields are stamped, that soft-deleted rows are filtered
out, and that the `OrderOpenedHandler` line for the new order is in the `web` log. Do not look for a row
in `OutboxMessages`: with the in-process bus the outbox is off and the table stays empty.

---

## Phase 6: Tests and the architecture-fitness map

> **Scaffolded.** All four test projects and the map are generated, and so is the
> `IntegrationEventContractTests` subclass: the contract compares each event's members as a set and
> keys it on the `[EventName]` value, both of which the template renames with everything else, so
> the generated app arrives with its OWN wire contract already frozen and green on the first run.
> `build/add-module.ps1` appends a later module's event to it. Setting `MMCA_CONTRACT_SNAPSHOT_OUT`
> to a file path makes the test write the live contract there as ready-to-paste literals when you
> evolve a contract on purpose.

### Test projects

Ship four test projects, all of which run anywhere with **no database** and finish in a few seconds:

- `Tests/Modules/Orders/...Domain.Tests`: xUnit v3 + AwesomeAssertions. Test factory methods,
  invariants, state transitions, and domain events (including the assertion that `Create` raises **no**
  domain event, since the id is DB-generated; don't "fix" it).
- `Tests/Modules/Orders/...Application.Tests`: handler and decorator behavior against test doubles.
  This is where the caching pair is proved end to end (`Caching/OrderCacheInvalidationTests.cs`,
  shown in Phase 3); add mocked-`IUnitOfWork` handler tests here as the module grows.
- `Tests/Hosts/UI/...UI.Web.Tests`: bUnit tests for the order pages, plus tests that boot the UI host in
  memory and check its headers and rate limits.
- `Tests/Architecture/...Architecture.Tests`: the fitness functions (below).

Optional addition as the app grows:

- `Tests/Integration/...IntegrationTests`: boot the host with `WebApplicationFactory` and use
  `IntegrationTestBase<TFixture>` plus `JwtTokenGenerator` (both from `MMCA.Common.Testing`). These
  need a reachable SQL Server, so run them in an environment that has one (Aspire, a container, or CI
  with a SQL service); they cannot run where no SQL is reachable. `dotnet new mmca-app --integration-tests`
  generates this project, in a solution of its own.

### The architecture-fitness map (mandatory)

The framework enforces layering and module isolation by running the **same** architecture rule library
(shipped in `MMCA.Common.Testing.Architecture`, on its own metadata-based engine) against a per-repo map. You implement one
`IArchitectureMap` by subclassing `ArchitectureMapBase`: declare a `RepoToken` and list every layer
assembly. See [ADR-015](../adr/015-architecture-fitness-functions.md). Pattern source: the
`*.Architecture.Tests` project in MMCA.Helpdesk, ADC, or Store.

```csharp
internal sealed class SupportArchitectureMap : ArchitectureMapBase
{
    public override string RepoToken => "Contoso.Support";

    protected override IEnumerable<LayerRef> DefineLayers() =>
    [
        // Framework (MMCA.Common): one anchor type per layer assembly
        Framework(Layer.Shared, typeof(MMCA.Common.Shared.Abstractions.Result).Assembly),
        Framework(Layer.Domain, typeof(MMCA.Common.Domain.Entities.BaseEntity<>).Assembly),
        Framework(Layer.Application, typeof(MMCA.Common.Application.Services.Query.EntityQueryService<,,>).Assembly),
        Framework(Layer.Infrastructure, typeof(MMCA.Common.Infrastructure.Persistence.DbContexts.ApplicationDbContext).Assembly),
        Framework(Layer.Api, typeof(MMCA.Common.API.Controllers.ApiControllerBase).Assembly),

        // Orders module
        Module("Orders", Layer.Domain, typeof(Contoso.Support.Orders.Domain.Orders.Order).Assembly),
        Module("Orders", Layer.Application, typeof(Contoso.Support.Orders.Application.ClassReference).Assembly),
        Module("Orders", Layer.Infrastructure, typeof(Contoso.Support.Orders.Infrastructure.AssemblyReference).Assembly),
        Module("Orders", Layer.Shared, typeof(Contoso.Support.Orders.Shared.Orders.OrderDTO).Assembly),
        Module("Orders", Layer.Api, typeof(Contoso.Support.Orders.API.Controllers.OrdersController).Assembly),
        // The order pages live in the UI host, so the host assembly is the module's UI layer.
        Module("Orders", Layer.Ui, typeof(Contoso.Support.UI.Web.Components.App).Assembly),
        // ...add the same lines per additional module (e.g. Identity).
    ];
}
```

Each test class is then a tiny sealed subclass of a framework `*TestsBase` that supplies your map:

```csharp
public sealed class LayerDependencyTests : LayerDependencyTestsBase
{
    protected override IArchitectureMap Map { get; } = new SupportArchitectureMap();
}
```

The package ships far more bases than the four structural ones (the authoritative base and method
counts live in [FACTS.md](https://github.com/ivanball/MMCA.Common/blob/main/FACTS.md)), and the
reference app subclasses more than sixty. That is the realistic target for a new app, not a stretch goal:
each base is a few lines. Start with the structural group and add the rest as the corresponding
feature appears:

| Group | Bases | What it catches |
|---|---|---|
| Structure (start here) | `LayerDependencyTestsBase`, `DomainPurityTestsBase`, `ModuleIsolationTestsBase`, `SharedLayerTestsBase` | the layer dependency flow, a Domain that reaches for infrastructure, cross-module internal references |
| Extraction | `MicroserviceExtractionTestsBase`, `IntegrationEventContractTestsBase`, `EventConventionTestsBase`, `OwnerRoutedMessagingTestsBase` | broker/gRPC packages leaking out of the edges; an integration event reshaped instead of versioned; an event published without naming its owning entity |
| Conventions | `NamingConventionTestsBase`, `HandlerConventionTestsBase`, `ControllerConventionTestsBase`, `EntityConventionTestsBase`, `StronglyTypedIdTestsBase`, `ImmutabilityTestsBase`, `SliceCohesionTestsBase`, `SpecificationConventionTestsBase`, `CacheInvalidationConventionTestsBase` | factory-name, handler, controller, entity, and identifier drift away from the framework shape; a command with a hand-written cache prefix |
| Access | `RequestAuthorizationDeclarationTestsBase`, `EntityReadScopeDeclarationTestsBase` | a command or query that does not state who may run it; a controller that does not state who may read its rows |
| Policy gates | `ConcurrencyConventionTestsBase` (ADR-035), `FrameworkVersionConsistencyTestsBase` (ADR-016), `PiiConventionTestsBase` (ADR-005) | an `*UpdateRequest` that implements `IConcurrencyAware` (the token belongs in `If-Match`, not the body), a half-finished version sweep, unmarked personal data |
| i18n (ADR-027) | `LocalizationResourceTestsBase`, `LocalizedTextConventionTestsBase` | a base `.resx` with no complete `es` sibling; a hard-coded user-visible literal |
| Pipeline and endpoints | `DecoratorPipelineOrderTestsBase<TCommand, TCommandResult, TQuery, TQueryResult>` and `MiddlewarePipelineOrderTestsBase` (both in `MMCA.Common.Testing`), `AnonymousEndpointTestsBase`, `IdempotencyConventionTestsBase`, `CommandValidatorCoverageTestsBase`, `FeatureFlagLifecycleTestsBase` | a handler the decorators do not wrap, a reordered middleware step, an anonymous endpoint, a POST that states neither `[Idempotent]` nor `[NonIdempotent("why")]`, a command with no validator, a temporary feature flag past its `RemoveBy` |
| More conventions | `ContractImplementationTestsBase`, `ServiceContractPurityTestsBase`, `IntegrationEventPayloadPurityTestsBase`, `DeleteBehaviorConventionTestsBase`, `RawSqlConventionTestsBase`, `AiDependencyIsolationTestsBase`, `FolderWidthTestsBase` | drift in marked contract and service-contract types and in integration-event payloads, a relationship's delete behavior, raw SQL, the AI package boundary, a folder over the 12-file cap |

Two things to know before you copy the list wholesale:

- **`IntegrationEventContractTestsBase` freezes your wire contract.** You override `ExpectedContract`
  with the literal shape of every integration event, keyed on its `[EventName]`
  (`"Orders.OrderOpened.v1 { RequesterUserId:Int32, OrderId:Int32 }"`).
  Editing that list is the deliberate act of evolving the contract, so a silent reshape fails the build.
- **Some bases fail deliberately when they find nothing**, which is an anti-vacuity guard rather than a
  bug. `ConstructorDependencyCountTestsBase` scans Application `*Service` classes and fails when there
  are none, so the reference app leaves it unsubclassed until its first Application service exists.
  Others (`DataResidencyTestsBase`, `BrandColorTokenTestsBase`, `FormsConventionTestsBase`) stay
  unsubclassed for scope reasons. Record *why* you skipped one next to the ones you kept: an
  unsubclassed rule is invisible otherwise.

> **Register every layer assembly in the map.** If you add a module or a layer and forget to add its
> `Module(...)` / `Framework(...)` line here, the layering and isolation rules do not cover it. The
> reference app's `ArchitectureMapCompletenessTests` compares the map with the projects on disk and fails
> on a missing one; the framework ships the same check as `ArchitectureMapCompletenessTestsBase`.

**Checkpoint:** `dotnet build Contoso.Support.slnx` is warning-free (the five analyzers at error
severity), and all four test projects pass (`dotnet test --solution Contoso.Support.slnx`, no database
needed). To run one class or method, target the project and pass a Microsoft Testing Platform filter
after `--`. A filter that matches nothing runs zero tests and exits with code 8:

```powershell
dotnet test --project Tests/Architecture/Contoso.Support.Architecture.Tests/Contoso.Support.Architecture.Tests.csproj `
  -- --filter-class "*ModuleIsolationTests*"
```

---

## Phase 7: Upgrading the framework version

> **Not scaffolded.** `dotnet new mmca-app --framework-version` picks the version you START on;
> moving to a later one is this phase.

When a new MMCA.Common release ships, upgrade in **one pass**: bump **every** `MMCA.Common.*` entry in
`Directory.Packages.props` to the new version together. There is no phased rollout and no per-package
skew, and `FrameworkVersionConsistencyTestsBase` fails the build if you miss an entry. See [ADR-016](../adr/016-lockstep-versioning-masstransit-pin.md) and the
[versioning policy](common-VERSIONING.md). Read
[UPGRADING.md](https://github.com/ivanball/MMCA.Common/blob/main/UPGRADING.md) for the source changes each
version needs.

If your app commits `packages.lock.json` files (the reference app deliberately does not), the pin bump
is only half the upgrade: regenerate the locks with `dotnet restore <your.slnx> --force-evaluate` and
commit them alongside the pins, with `local.props` set aside so the restore runs in package mode.

For local framework co-development, flip `UseLocalMMCA` in `local.props`, and remember to rebuild
MMCA.Common in Debug before your app after editing framework source.

---

## Phase 8: Extract a module into its own service (the payoff)

> **Not scaffolded.** The generated solution carries one piece of the plumbing (the `.Service` OpenAPI
> block in `Directory.Build.props`), but the extraction itself is a decision, not a rename.

This phase is the documented next step beyond the reference app (which is build- and test-verified as
the monolith through Phase 6). MMCA.Store and MMCA.ADC run in production in the shape described here.

> **See it done.** [mmca-extraction-sample](https://github.com/ivanball/mmca-extraction-sample) follows this phase on a
> generated app, one commit and one tag per step, with a script that fails if any file of the Orders module
> changed. "Pattern source" below points into that repository.

Now make the "extract later, without a rewrite" promise concrete. We pull **Orders** out of the monolith
into its own service
behind a gateway. The Orders Domain, Application, Shared, Infrastructure, and API code is
**unchanged**: only host wiring and transport are added. This works because the application talks to
abstractions (`IUnitOfWork`, `IMessageBus`, gRPC service interfaces) and the framework keeps transport
at the edges. See [ADR-008](../adr/008-service-extraction-topology.md). This is also where you add the
**Identity** module, since an extracted service needs a real JWKS issuer to validate tokens against.
The background is in two articles: [the idea](../articles/modular-monolith-to-microservices.md) and
[the extraction itself](../articles/extract-module-to-grpc-service.md).

The steps depend on each other. The hosts of 8a cannot validate a token before the gateway of 8c exists, and events
do not cross between processes before 8d. Add the new hosts beside the monolith first, and switch over in 8d.

### 8a. A service host per module

Create `Source/Services/Contoso.Support.Orders.Service` (and one for Identity). Each boots exactly one
module (`Modules:Orders:Enabled=true`). `MMCA.Common.ServiceHost` packages the monolith host's DI sequence
as one call and adds what a service needs: **Http2-only Kestrel** on cleartext (h2c) for gRPC, a separate
HTTP/1.1 health-probe endpoint when its port is configured, `AddGrpcServiceDefaults()`, Serilog, the Redis
cache, and JWKS-validated auth. See [ADR-012](../adr/012-grpc-host-transport.md) (Profile A). Pattern source:
`Source/Services/Contoso.Support.Orders.Service/` (`Program.cs`, the project file, and
`appsettings.json`).

```csharp
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddOpenApi(); // the host's own call: startup fails without it

var host = builder.AddMmcaServiceHost(new()
{
    LogFilePath = "logs/OrdersService.txt",
    ModuleAssemblies = [typeof(OrdersModule).Assembly],
    ConfigureServices = b =>
    {
        b.Services.AddStronglyTypedIds(typeof(OrderDTO).Assembly);
        b.Services.AddErrorResources<OrdersErrorResources>();
        b.Services.AddQueryCaching(); // the caching decorators stay opt-in, as in the monolith host
    },
    ConfigurePipeline = (pipeline, moduleHost) => pipeline
        .Register(s => s.AddBrokerMessaging(
            builder.Configuration,
            // one line for every event a handler in THIS host listens to, its own events included
            x => x.RegisterIntegrationEventConsumer<OrderOpenedIntegrationEvent>()))
        .Register(moduleHost.RegisterModules),
});

var app = builder.Build();
await app.UseMmcaServiceHostAsync(host); // database init, middleware pipeline, health endpoints
await app.RunAsync();
```

The Identity host sets `Authentication = ServiceHostAuthentication.TokenIssuer` and carries the RSA
signing keys: `Jwt:SigningAlgorithm` is `RS256`, `Jwks:Enabled` is `true`, and `Jwt:RsaPrivateKeyPem`,
`Jwt:RsaPublicKeyPem` and `Jwks:RsaPublicKeyPem` hold a key pair of at least 3072 bits from a secret store. Every service sets the same `Application:Namespace` in its `appsettings.json`: it prefixes
the broker topics, and a host with a broker configured refuses to start without it. Every service also
sets the same `Jwt:Audience`; the authority comes from the AppHost (8d). Pin
`MMCA.Common.ServiceHost` and `MMCA.Common.Gateway` (8c) in `Directory.Packages.props`.

**A host with one database calls it `Default`.** The framework takes the only `DataSources` entry as the default
source, so a setting that names a source (`RefreshSessions:DataSourceName`) says `Default` there. The framework
also keeps its scheduled jobs table in the default source, so a module that shared a database before needs one
more migration when it gets its own. In the sample that is `AddScheduledJobs` for Identity and Billing. It
belongs to the migrations project of the module, not to the module.

### 8b. A `.Contracts` project for synchronous calls

If Orders needs a synchronous answer from Identity (for example, the requester's display name),
define it in `Source/Services/Contoso.Support.Identity.Contracts` as a `.proto` under `Protos/`. Add the
convention that compiles it into server + client stubs to `Directory.Build.props`:

```xml
<ItemGroup Condition="$(MSBuildProjectName.EndsWith('.Contracts'))">
  <PackageReference Include="Grpc.Tools" PrivateAssets="all" />
  <PackageReference Include="Google.Protobuf" />
  <PackageReference Include="Grpc.Net.ClientFactory" />
  <Protobuf Include="Protos\**\*.proto" GrpcServices="Both" />
</ItemGroup>
```

The consumer
registers a typed client with `AddTypedGrpcClient<TClient>(serviceName)` (from `MMCA.Common.Grpc`),
which resolves `http://identity` via Aspire service discovery over h2c, forwards the caller's JWT, and
wraps calls in the standard Polly pipeline. Failures cross the wire as `Result` via
`GrpcResultExceptionInterceptor`. Wrap the generated client in an adapter that implements the module's own
interface, so application code never sees gRPC. The service maps its side with
`app.MapGrpcService<T>()`. See [ADR-007](../adr/007-grpc-extraction.md).

### 8c. A YARP gateway

`Source/Hosts/Contoso.Support.Gateway` is a pure reverse proxy (no DbContext, no controllers). The
route table is **configuration**, not code: `appsettings.json`'s `ReverseProxy` section owns every
route pattern and every cluster, so repointing a route is an edit rather than a redeploy of
hand-written forwarders. That section is the source of truth for which service owns which endpoint:

```json
"ReverseProxy": {
  "Routes": {
    "orders":              { "ClusterId": "orders",   "AuthorizationPolicy": "anonymous", "Match": { "Path": "/Orders/{**catch-all}" } },
    "identity-auth":       { "ClusterId": "identity", "AuthorizationPolicy": "anonymous", "Match": { "Path": "/Auth/{**catch-all}" } },
    "identity-well-known": { "ClusterId": "identity", "AuthorizationPolicy": "anonymous", "Match": { "Path": "/.well-known/{**catch-all}" } }
  },
  "Clusters": {
    "orders": {
      "Destinations": { "orders": { "Address": "http://orders" } },
      "HttpRequest": { "Version": "2.0", "VersionPolicy": "RequestVersionExact" }
    },
    "identity": {
      "Destinations": { "identity": { "Address": "http://identity" } },
      "HttpRequest": { "Version": "2.0", "VersionPolicy": "RequestVersionExact" }
    }
  }
}
```

`"anonymous"` describes the proxy only: the services behind it validate the token and enforce their own
permissions. The host loads that section and layers the framework's gateway package on top:

```csharp
builder.Services.AddReverseProxy()
    .LoadFromConfig(builder.Configuration.GetSection("ReverseProxy"))
    .AddMmcaGateway(builder.Configuration) // MMCA.Common.Gateway
    .AddServiceDiscoveryDestinationResolver(); // "identity" is a service name, not a DNS host

var app = builder.Build();
// UseCommonForwardedHeaders() first, then correlation, security headers, CORS, and rate limiting
app.MapDefaultEndpoints();
app.MapReverseProxy();
await app.RunAsync();
```

`MMCA.Common.Aspire` ships the edge pieces that comment names (`AddCommonGatewayCors`,
`AddGatewayRateLimiting`, `AddGatewayDownstreamHealthChecks`, and their `Use...` calls);
`Source/Hosts/Contoso.Support.Gateway/Program.cs` shows them in order.

**Every endpoint needs a route.** That includes the ones a module brings along (`/Admin/AuditHistory`,
`/Admin/WebhookSubscriptions`) and those of the modules that stay in the old host. A path without a route answers 404.

**With tenants, decide who may name one.** The gateway removes the `X-Tenant-Id` header from every request, so
signing in, which happens before there is a token, is answered 400. Keep the header only for a caller that proves it
is your UI host. The sample does it in `TrustedTenantHeaderMiddleware`, with
`MmcaGateway:ForwardTenantHeader` on. Never turn that setting on without such a check: any client could then
choose its tenant.

Which clusters speak HTTP/2 is expressed as the cluster's own request profile: the pair
`Version: "2.0"` + `VersionPolicy: "RequestVersionExact"` is h2c prior knowledge, which is what the
Http2-only cleartext services (gRPC, JWKS) require. A cluster that must stay on HTTP/1.1 (a SignalR
hub, a WebSocket upgrade path) states nothing and keeps YARP's defaults. Cross-cutting values that
would otherwise be copied into every cluster live once in the `MmcaGateway` section as
`ClusterRequestDefaults`, with `ClusterRequestOverrides` keyed by cluster id for the one cluster whose
profile genuinely differs; resolution is per property and most-specific-wins, so a cluster that states
only a version still inherits the shared activity timeout. See
[ADR-012](../adr/012-grpc-host-transport.md).

### 8d. The AppHost grows up

Now wire the distributed topology with the `MMCA.Common.Aspire.Hosting` extensions:

```csharp
var sql = builder.AddSqlServer("sql").WithLifetime(ContainerLifetime.Persistent);
var identityDb = sql.AddDatabase("support-identity", "Support_Identity");
var ordersDb = sql.AddDatabase("support-orders", "Support_Orders");
var redis = builder.AddRedis("redis").WithLifetime(ContainerLifetime.Persistent);
var broker = builder.AddMessageBroker().WithLifetime(ContainerLifetime.Persistent); // RabbitMQ

var identity = builder.AddDotnetProject(
        "identity",
        "../../Services/Contoso.Support.Identity.Service/Contoso.Support.Identity.Service.csproj",
        options => options.LaunchProfileName = "https")
    .WithSQLServerDataSource(identityDb, "Identity").WithReference(redis).WithBroker(broker).WithH2cHealthCheck();

var orders = builder.AddDotnetProject(
        "orders",
        "../../Services/Contoso.Support.Orders.Service/Contoso.Support.Orders.Service.csproj",
        options => options.LaunchProfileName = "https")
    .WithSQLServerDataSource(ordersDb, "Orders").WithReference(redis).WithBroker(broker).WithH2cHealthCheck();

// References and waits for both services, probes /alive, and pins the https endpoint to port 6001.
var gateway = builder.AddDotnetProject("gateway", "../../Hosts/Contoso.Support.Gateway/Contoso.Support.Gateway.csproj")
    .WithMmcaGateway(6001, identity, orders);

orders.WithJwksDiscovery(identity, gateway); // two-arg gateway form: orders validates Identity's JWKS through the gateway
identity.WithIssuer(gateway); // the issuer written into the tokens is the gateway's address
```

The AppHost also needs the `Aspire.Hosting.Redis` package. `WithMmcaServiceInfrastructure` packages the
database, cache, mail server, broker, and probe calls into one, and `AddSelectedBroker` picks RabbitMQ or
the Azure Service Bus emulator from an environment variable.

**The old host changes too.** It keeps the modules that did not move, and it is a service now: it validates
tokens through the gateway instead of issuing them, registers the events it consumes, and has its own database.
The UI host gets one address, the gateway's. Architecture tests that name the old host move to the new ones.

> Use the **two-argument** `WithJwksDiscovery(identity, gateway)` form. The single-argument form points
> the backchannel directly at the Http2-only Identity HTTPS endpoint and fails the local ALPN
> negotiation; routing JWKS through the gateway (which terminates TLS) is what works.

What changed for the application code: nothing. `WithSQLServerDataSource` now gives each service its own database
(`Support_Identity`, `Support_Orders`, each with its own `OutboxMessages` table, so services never
race for each other's outbox rows, see [ADR-006](../adr/006-database-per-service.md)). The
`OrderOpenedIntegrationEvent` you wrote in Phase 3 now flows monolith-to-broker over the framework's
broker transport instead of in-process, selected purely by configuration. Cross-service references become scalar columns
plus eventual consistency through the outbox, never cross-database foreign keys.

---

## Verification checklist

1. **Build green:** `dotnet build Contoso.Support.slnx` with no warnings (TreatWarningsAsErrors + five
   analyzers). This is the primary automatable gate.
2. **Unit + architecture tests pass:** `dotnet test --solution Contoso.Support.slnx` (all four
   projects, no DB needed). The `IArchitectureMap` rules must be green, including your own frozen
   integration-event contract (Phase 6).
3. **Migrations:** `dotnet ef migrations add InitialCreate ...` succeeds for each migrations project
   (generates the `Order` and `OrderComment` tables in the `Orders` schema, plus the framework's own
   `OutboxMessages`, `InboxMessages`, and `InternalCommands` tables).
4. **Run (interactive):** `dotnet run --project ...AppHost`; the dashboard shows `sql`, `web`, and `ui`
   healthy. Open `ui` to use the app, or hit `POST /Orders` then `GET /Orders` on `web`; confirm
   201/200, stamped audit fields, soft-delete filtering, and the `OrderOpenedHandler` line in the `web`
   log. (Issuer-less, so no token is needed.)
5. **Extraction smoke:** after Phase 8, the dashboard shows Identity + Orders + Gateway healthy; a
   request through the gateway to Orders succeeds and JWKS-validates; the integration event is
   delivered over the broker.

---

## Where to look next

- **[Getting Started](common-GETTING-STARTED.md)**: the one-command path that writes phases 1 through
  6 for you. If you are starting a new solution rather than adding the framework to an existing one,
  that is the page you want.
- **[Templates](common-TEMPLATES.md)**: every parameter of `mmca-app`, `mmca-module`,
  `mmca-command`, `mmca-query`, and `mmca-page`.
  [ADR-065](../adr/065-scaffolding-templates.md) explains why the pack is derived from the reference
  app rather than maintained beside it.
- **[MMCA.Helpdesk](https://github.com/ivanball/MMCA.Helpdesk)**: the build- and test-verified
  monolith this walkthrough is the companion to: every step above maps to real code there, under the
  names `Helpdesk` / `Tickets` / `Ticket`. Read its `README.md` and `AGENTS.md` for the
  Helpdesk-specific picture (sign-in, tenancy, the two event paths, the optional features).
- **The ADRs** ([index](../adr/README.md)): the *why* behind every pattern you just used.
- **[`MMCA.Common/AGENTS.md`](https://github.com/ivanball/MMCA.Common/blob/main/AGENTS.md)**: the framework's layer rules, DI sequence, and extension points in depth.
- **The [onboarding guide](../onboarding/00-index.md)**: a type-by-type tour of the framework internals.
- **MMCA.ADC and MMCA.Store**: the two production apps built on the framework. Their code is private; what
  they do is described in [the case study](../articles/two-real-apps-case-study.md).
