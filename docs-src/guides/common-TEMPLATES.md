# Templates: scaffolding an MMCA app

_As of: 2026-12-25 (MMCA.Templates 1.106.0, framework v1.355.0)._

`MMCA.Templates` is a `dotnet new` pack that scaffolds solutions, modules, and vertical slices on the
[MMCA.Common](https://www.nuget.org/packages?q=MMCA.Common) framework. It exists because standing up
a new app by hand means 13 projects and more than 10,000 lines of C# and Razor before a line of
business logic, several
of them load-bearing in ways nothing tells you about until much later. See
[ADR-065](../adr/065-scaffolding-templates.md) for the reasoning,
[Getting Started](common-GETTING-STARTED.md) for the six-step path from nothing to a running app,
[Small Apps](common-SMALL-APPS.md) for the `--database sqlite --no-aspire` floor, and
[Building by Hand](common-BUILD-BY-HAND.md) for what the generated code actually does, phase by phase.

```powershell
dotnet new install MMCA.Templates
dotnet new mmca-app -n Contoso.Support --module Orders --aggregate Order
cd Contoso.Support
dotnet build Contoso.Support.slnx
dotnet test  --solution Contoso.Support.slnx
```

That is a warning-free build under all five analyzers and a passing test run, including the
architecture-fitness rules, with no database needed. The solution includes an Aspire AppHost, and
building one needs the Aspire CLI bundle: the build uses the `aspire` command on your PATH, or fetches
it through `dnx` when there is none. `--no-aspire` removes that need.

| Short name | Generates | Run it from |
|---|---|---|
| `mmca-app` | the whole solution | anywhere; it creates the solution directory |
| `mmca-module` | a business module across all five layers, both test projects, a migrations project | your solution root |
| `mmca-command` | one write-side slice: command record + validator + handler | your module's `UseCases` folder |
| `mmca-query` | one read-side slice: cacheable query record + handler | your module's `UseCases` folder |
| `mmca-page` | one Blazor page for an existing module, in one of five patterns: the page, its resources, its component test | your solution root |

`mmca-app` also lays down `build/add-module.ps1` inside the solution it generates (its own section
below): it drives `mmca-module` and then performs every wire-up `dotnet new` cannot reach.

---

## `mmca-app`

| Parameter | Default | Meaning |
|---|---|---|
| `-n, --name` | the output folder's name | solution name and root namespace, for example `Contoso.Support` |
| `-m, --module` | `Tickets` | the first business module, plural PascalCase |
| `-p:a, --aggregate` | `Ticket` | that module's aggregate root, singular PascalCase |
| `-c, --child` | `Comment` | the aggregate's child entity, singular PascalCase (1.3.0) |
| `--title` | `Title` | the aggregate's main text property, singular PascalCase (1.4.0) |
| `--event-verb` | `Opened` | verb naming the creation integration event, past tense PascalCase (1.4.0) |
| `--flat` | off | generate the module with no child collection at all (1.3.0) |
| `--no-status` | off | generate the module with no status axis (1.3.0) |
| `--no-description` | off | generate the module with no long-text property (1.4.0) |
| `--no-owner` | off | generate the module with no owning-user property (1.4.0) |
| `--database` | `sqlserver` | relational engine for the sample module: `sqlserver`, `sqlite` or `postgresql` |
| `--no-aspire` | off | generate the solution with no Aspire AppHost |
| `--no-webhooks` | off | ship outbound webhooks switched off; the wiring and the table stay |
| `--no-spanish` | off | generate an English-only app: no Spanish resources and no check that asks for them |
| `--integration-tests` | off | add a SQL Server test tier in its own solution, with a CI job (SQL Server scaffolds only) |
| `--sign-in` | off | people sign in: an Identity module, the API host as its own token issuer, and a seeded first administrator (SQL Server with the AppHost only) (1.101.0) |
| `--no-tenancy` | off | generate an app without multi-tenancy (1.101.0) |
| `--broker` | off | carry integration events over a message broker, with an Azure Service Bus namespace in the deploy recipe (SQL Server with the AppHost only) (1.101.0) |
| `--notifications` | off | push on-screen messages to a signed-in person; implies `--sign-in` (SQL Server with the AppHost only) (1.101.0) |
| `-f, --framework-version` | the version the pack was cut against | the `MMCA.Common.*` version to pin |
| `--local-mmca` | off | emit a `local.props` that builds against `../MMCA.Common/Source` instead of the published packages, and pin the .NET 11 SDK in `global.json` (the default pin is .NET 10) |
| `--no-restore` | off | skip the restore after generation |

The module and aggregate names are independent, so `--module Billing --aggregate Invoice` is fine.
Everything derived from them follows: routes, the Aspire database resource, the design-time
connection-string environment variable, the identifier alias, the cache-key prefix, the resource
strings, and the Blazor pages.

### Shaping the sample module

Seven options decide what the generated aggregate is made of, so you stop deleting or renaming the
sample's shape by hand after the fact. `--child`, `--flat` and `--no-status` arrived in
`MMCA.Templates` **1.3.0**; `--title`, `--event-verb`, `--no-description` and `--no-owner` in
**1.4.0**. Four of them are shape decisions and three are renames.

**The four shape flags** remove an axis. The code for an axis you turn off is never generated, so
there is nothing to delete afterwards:

| Option | What it drops |
|---|---|
| `--flat` | the child collection entirely: no child entity, DTO, requests, mapper, EF configuration, `Add`/`Edit`/`Remove` slices, controller endpoints, strongly typed child identifier, or tests |
| `--no-status` | the status axis: no status enum, no `ChangeStatus` slice, request, or endpoint, no `Status` property, no `<Aggregate>Lifecycle` type, no status-change page, no status invariant or tests |
| `--no-description` | the long-text property: no `Description` property or invariant, no max-length constant, no DTO, request, or command field, no validator rule, no EF max-length configuration, no error-resource entries, no UI field, no tests |
| `--no-owner` | the owning-user property: no `RequesterUserId` property, no create-request field or validator rule, no member on the creation integration event, no EF index, no UI field or column, no tests |

Reach for them when the aggregate genuinely lacks the axis, which is more common than the sample
suggests: a catalog product, a customer, a price list, a tax rate. Passing all four leaves a leaf
aggregate that is nothing but its own scalar fields, which is the smallest honest starting point the
pack can generate, and it still arrives with the full five-layer wiring and a green test run.

**The three renames** are plain substring replacements rather than shape decisions. `--child` renames
the child concept everywhere; the generated type is `<aggregate><child>`, so:

```powershell
dotnet new mmca-app -n Contoso.Shipping --module Shipments --aggregate Shipment --child Line
```

gives you a `ShipmentLine` entity and DTO, `AddLine` / `EditLine` / `RemoveLine` use-case slices,
`/lines` routes on the controller, an `AddLineRequest` / `EditLineRequest` pair, and a
`ShipmentLineId` strongly typed identifier. The plural comes from an English pluralizer (`Line` to `Lines`,
`Entry` to `Entries`, `Box` to `Boxes`), so an irregular noun is the one case you rename by hand.
`--child` is ignored under `--flat`, since there is no child left to name.

`--title` renames the aggregate's main text property, and everything that names it moves with it: the
domain property and its invariant, the `<Aggregate>.<Title>.Empty` / `.TooLong` error codes, the
`<Title>MaxLength` constant, the DTO and request properties, the EF column, the FluentValidation
rule, the UI field and column resources, the typed API client, and the domain tests. A camel-case form is derived for
parameters, private fields, named arguments and `nameof()` targets, using first-letter lowering
rather than full lowering so a multi-word value stays a valid identifier (`CustomerName` to
`customerName`, not `customername`). The price of a substring replacement is that the camel-case form
also reaches **English prose**: with a multi-word `--title`, the two shipped error messages arrive
reading "Order customerName cannot be empty.", and the pages ask to "Enter a customerName." under a
`CustomerName` label. Identifiers have to compile; those strings are edits to make after generating,
in the module's error resources and in the `.resx` files of the list, detail and edit pages. The
Spanish resources keep their own word for "title" whatever you pass. Together with `--notifications`,
`--title` has [a known fault](#shaping-the-solution).

`--event-verb` names the creation integration event's verb, past tense. `--aggregate Order
--event-verb Placed` gives `OrderPlacedIntegrationEvent` and its `OrderPlacedHandler` consumer. The
id is database-generated, so the create handler publishes this event after the save that assigns the
id, rather than the factory raising it as a domain event. That is why naming it is a rename and not a
shape decision.

Passing **any** of the four shape flags also drops the sample's checked-in migration, because that
migration describes the full shape (child table, status column, owner index) and would be wrong on
arrival. Generate your own `InitialCreate` against the shape you asked for;
`Migrations/.editorconfig` still ships, since `dotnet ef` never recreates it.

**What you get** (names shown for `-n Contoso.Support --module Orders --aggregate Order`):

```
Contoso.Support.slnx
AGENTS.md, CLAUDE.md, .claude/   guidance for AI coding agents, with a skill for adding slices
.editorconfig                 the five analyzers at error severity
Directory.Build.props         language settings, analyzers, the identifier-alias links
Directory.Build.targets       the local-source PackageReference -> ProjectReference swap
Directory.Packages.props      Central Package Management
.github/workflows/            the build-and-test workflow, plus the deploy workflow (SQL Server)
build/add-module.ps1          adds a second module and wires it in
infra/                        the Azure deploy recipe (SQL Server)
Source/
  Modules/Orders/             Shared, Domain, Application, Infrastructure, API
  Hosts/Contoso.Support.Web           the monolith REST API host
  Hosts/UI/Contoso.Support.UI.Web     Blazor Server + MudBlazor
  Hosting/Contoso.Support.AppHost     Aspire orchestration
  Hosting/Contoso.Support.Migrations.SqlServer.Orders
Tests/
  Modules/Orders/             domain + application tests
  Architecture/               the fitness functions, parameterized by SupportArchitectureMap
  Hosts/UI/Contoso.Support.UI.Web.Tests   the UI host's tests
```

The `Order` aggregate arrives fully worked: a `Result`-returning factory, invariants, guarded
mutations raising domain events, a child entity, soft-delete cascade, the caching pair (a cacheable
read plus invalidating commands, both keyed through one `*CacheKeys` type), an integration event
published by the create handler, `en-US` and `es` resource pairs, a REST controller, and five Blazor
pages (four with `--no-status`). The child entity, the status, the long text and the owner are
optional: see the shape options above.

The integration event travels in process, and the outbox is off, so a handler that fails is logged and
not retried. `MessageBus:EnableOutbox` set to `true` in the API host's settings turns the outbox on,
and so does a message broker (`--broker` below).

That is thirteen projects. The solution-shape options below change the list: the AppHost
disappears under `--no-aspire`, the migrations project is named for the engine
(`Contoso.Support.Migrations.Sqlite.Orders` under `--database sqlite`), `--sign-in` and
`--notifications` add the Identity module's eight, and `--integration-tests` adds one in a solution of
its own.

A SQL Server scaffold also ships an Azure deploy recipe, `infra/` and `.github/workflows/deploy.yml`,
which deploys the solution to Azure Container Apps with one Azure SQL database per module.
`--database sqlite` and `--database postgresql` leave it out. `infra/DEPLOYMENT.md` in the generated
app describes the recipe and what it needs before the first deploy.

### Shaping the solution

Nine options decide the shape of the **solution** rather than of the module. They compose with each
other and with all seven module options, within three limits:

- `--integration-tests` needs `--database sqlserver`, and `--sign-in`, `--broker` and
  `--notifications` need `--database sqlserver` and the AppHost. On any other shape the option is
  ignored: `dotnet new` prints a note and generates the rest.
- `--notifications` implies `--sign-in`, so there is no need to pass both.

`--database sqlite --no-aspire` together are the small-app floor that
[Small Apps](common-SMALL-APPS.md) is written about.

| Option | Default | What changes |
|---|---|---|
| `--database sqlserver\|sqlite\|postgresql` | `sqlserver` | The relational engine. Under `sqlite`: entity configurations inherit `EntityTypeConfigurationSqlite`, the migrations project becomes `<App>.Migrations.Sqlite.<Module>` against `Microsoft.EntityFrameworkCore.Sqlite`, the design-time factory becomes `DesignTimeSqliteDbContextFactory` over `SqliteDbContext`, tenancy stays on with one sample tenant (`acme`) and no database-per-tenant example, and the whole database is one file beside the host (beside the AppHost when there is one). Under `postgresql` ([ADR-113](../adr/113-postgresql-as-a-first-class-engine.md)): the AppHost declares a Postgres container and its databases, entity configurations inherit `EntityTypeConfigurationPostgreSQL`, the migrations project becomes `<App>.Migrations.PostgreSQL.<Module>` against `Npgsql.EntityFrameworkCore.PostgreSQL`, the context is `PostgreSQLDbContext`, and the two-tenant demo is kept, so database-per-tenant is exercised as on SQL Server. |
| `--no-aspire` | off | No orchestration project: no AppHost, no `Aspire.Hosting.*` pins, and the UI host reaches the API at the fixed dev address `https://localhost:60801` instead of through service discovery. Both hosts keep `AddServiceDefaults()` and `MapDefaultEndpoints()`, so telemetry, `/health` + `/alive` and the resilience pipeline are all still there and adding an AppHost later is additive. |
| `--no-webhooks` | off | Outbound webhooks ship switched **off**: `Webhooks:Enabled` is `false` in every settings file of the API host, and the test that pins the setting expects off. Nothing is removed: the registration calls, the subscriptions controller (it answers 404 while the feature is off) and the `WebhookSubscriptions` table stay, because the design-time factory still maps the table. Switching webhooks on later is therefore a settings change, not a migration and not a rebuild of any module. |
| `--no-spanish` | off | An English-only app: no `*.es.resx` file anywhere, no culture switcher in the layout, no culture endpoint, and request localization fixed to the default culture instead of following the browser. The two checks that have nothing left to check are not generated (the translation-completeness test and the Spanish accent test); English resources and `IStringLocalizer` stay, so a second language can be added later. `mmca-module` takes the same option, and `build/add-module.ps1` passes it by itself when the solution holds no Spanish resource. |
| `--integration-tests` | off | Adds `Tests/Integration/<App>.Integration.Tests` on the framework's SQL Server integration bases: the real API host booted in process against a throwaway database. It holds a round-trip test of the first module's row (create, list, read, update under the current version, a stale version refused, delete) and, in a tenant-aware app, one test that two tenants never see, change or remove each other's rows, which is the proof the tenant query filter needs and no in-memory tier can give. With `--sign-in` it also holds sign-in tests, and with the worked example of `--notifications` in a tenant-aware app, tests that a message reaches its person in their own tenant only. The tests use LocalDB unless the environment variable `<APP>_TEST_SQL_BASE` (`SUPPORT_TEST_SQL_BASE` for `Contoso.Support`) names a server. The project is kept out of `<App>.slnx`, so the default `dotnet test` still needs no database; it has its own `<App>.Integration.slnx` and its own workflow, `.github/workflows/integration.yml`, which starts a SQL Server service container, runs every test project of that solution, one that you add included, and uploads one xUnit report per project, named after it, as the artifact `integration-test-results`, passed or failed. A project that runs no test fails the step, and the other projects still run. The workflow also holds a Redis service, commented out, for the day a test needs one. With `--database sqlite` or `postgresql` the option is ignored and `dotnet new` says so. |
| `--sign-in` | off | People sign in (1.101.0). Adds an Identity module (accounts, roles and the token service, in an `Identity` database of its own), makes the API host its own token issuer, requires a signed-in caller on every endpoint of the business module and a signed-in visitor on every page, and seeds a first administrator at startup from a configured email and a password delivered as a secret, only while no administrator exists. Locally the email and the name come from the AppHost's user secrets (`FirstAdministrator:Email`, `FirstAdministrator:Name`), with an example value for each one that is not set; see [Your own first administrator](#your-own-first-administrator). A user belongs to exactly one tenant. The local stack generates the signing key and the administrator's password as AppHost parameters; the deploy recipe generates an RS256 key pair once and reads the password from an environment secret. The scope is register, sign in, refresh and sign out, plus API endpoints to list, name and end a person's own sessions and to read their own sign-in history: no user administration, no password reset by email, no external providers. `build/add-module.ps1` and `mmca-page --sign-in` keep later modules and pages signed in. SQL Server with the AppHost only: with another `--database` or with `--no-aspire` the option is ignored and `dotnet new` says so. |
| `--no-tenancy` | off | An app without multi-tenancy (1.101.0): every caller the endpoints admit shares one set of rows. The aggregates carry no `ITenantEntity` and no `TenantId`, the API host leaves `AddMultiTenancy` out, the UI host forwards no tenant header, no tenancy test is generated, and with `--sign-in` an email is unique across the whole app. The deploy recipe takes its custom domains as a plain list of host names. No module migration ships, Identity's included, so the generated README gives the command for each. `mmca-module` and `mmca-page` take the same option, and `build/add-module.ps1` passes it by itself. Composes with every other option. |
| `--broker` | off | Integration events travel over a message broker (1.101.0). The AppHost starts RabbitMQ at every start (or the Azure Service Bus emulator, when the environment variable `<APP>_BROKER`, `SUPPORT_BROKER` for `Contoso.Support`, reads `servicebus`) and attaches it to the API host; the API host registers the Azure Service Bus transport and declares the events it consumes in `Hosting/BrokerConsumers.cs`, with a fitness test that fails when a handled event has no consumer; and the deploy recipe adds an Azure Service Bus namespace on the Standard tier with key authentication disabled, the app identity's role granted by `infra/bootstrap.ps1`. A broker turns the outbox on, so an event commits with its row and is retried until delivered. A host started without the AppHost or the recipe (the tests, a bare `dotnet run`) stays on the in-process bus. `build/add-module.ps1` declares a later module's events too. SQL Server with the AppHost only: elsewhere it is ignored with a note. |
| `--notifications` | off | A signed-in person gets on-screen messages pushed from the API as things happen (1.101.0). The API host serves the framework's SignalR hub (`AddPushNotifications`, `MapNotificationHub`, `PushNotifications:Enabled` on) and the UI host renders `NotificationListener` for a signed-in visitor only, turning each message into a toast; under the AppHost the UI host reaches the API at the concrete endpoint the AppHost injects (`Hosting/ApiAddress.cs`), because the hub client cannot connect to a service-discovery name. With a status and an owner on the sample module it ships a worked example, a domain event handler that tells the user who raised a row when its status changes, and opens a scope for each message to send it from (an app generated by pack 1.101.0 to 1.104.0 [needs a repair](#repairing-the-message-handler-of-packs-11010-to-11040)); without either, the generated `AGENTS.md` says how to send one through `IPushNotificationSender`. Delivery is in-process SignalR, so the deploy recipe pins the API app to one replica (`apiMaxReplicas`); a second replica needs a Redis backplane, which the recipe does not add. There is no inbox page and no bell. Implies `--sign-in`, because the hub admits only a signed-in person. SQL Server with the AppHost only: elsewhere it is ignored with a note, and no sign-in arrives through it. |

```powershell
dotnet new mmca-app -n Contoso.Notes --module Notes --aggregate Note --database sqlite --no-aspire
```

Three properties are worth knowing before you pick:

- **`--database` is a swap, not a removal.** Unlike the four module-shape flags, which take an axis
  away, this one exchanges one engine's code for another's. Everything above the configuration base
  is untouched: the same module, handlers, controller and tests build against either engine, which
  is the point of the framework's data-source routing
  ([ADR-018](../adr/018-polyglot-persistence.md)).
- **A non-default `--database` drops the checked-in sample migration**, for the same reason any shape
  flag does and for a second one: those migrations are SQL Server DDL and their model snapshot names
  `SQLServerDbContext`. Run `dotnet ef migrations add InitialCreate` against the generated
  `.Migrations.Sqlite.<Module>` project with `--context SqliteDbContext` (or the
  `.Migrations.PostgreSQL.<Module>` project with `--context PostgreSQLDbContext`), and run it
  **before the first run of the API host**. The generated settings name a `SqliteMigrationsAssembly`
  (or a `PostgreSQLMigrationsAssembly`), and a source that names one is migrated at startup rather than
  created outright, so an empty migrations assembly leaves the host with an empty database and a first
  request that fails on a missing table. The generated README says the same thing in its own "Before the first run" section.
- **`--database` reaches `mmca-module`, `--no-aspire` does not, and neither reaches the slice
  templates.** A module is not engine-neutral (its EF configurations inherit an engine-specific
  configuration base and its migrations project references an engine-specific provider), so
  `mmca-module` declares the engine option in its own right and `build/add-module.ps1` passes it
  through. Only the app owns an orchestration project, so `--no-aspire` stays `mmca-app`'s alone;
  `mmca-command`, `mmca-query` and `mmca-page` carry no engine coupling at all.

### Repairing the message handler of packs 1.101.0 to 1.104.0

An app generated by one of these versions with `--notifications`, a status and an owner holds a handler,
`NotifyRequesterOfStatusChangeHandler`, that takes `IPushNotificationSender` in its constructor. Event
handlers are singletons and the sender needs a scope, so:

- in Development the API host does not start ("Cannot consume scoped service
  '...IPushNotificationSender' from singleton '...IDomainEventHandler...'");
- in any other environment it starts, but in a tenant-aware app the messages reach nobody.

An app generated with `--no-status`, with `--no-owner` or without `--notifications` does not hold the
handler. The repair is in `<Module>/DomainEventHandlers/` of the first module's Application project:

```csharp
using Microsoft.Extensions.DependencyInjection;

public sealed class NotifyRequesterOfStatusChangeHandler(
    IServiceScopeFactory scopeFactory,              // was: IPushNotificationSender sender
    ILogger<NotifyRequesterOfStatusChangeHandler> logger)
    // the base class stays as generated
{
    // HandleSafelyAsync becomes async; its early exit becomes a plain return, and the send:
    await using var scope = scopeFactory.CreateAsyncScope();
    await scope.ServiceProvider.GetRequiredService<IPushNotificationSender>().SendToUserAsync(/* as generated */);
}
```

A tenant-aware app also needs MMCA.Common 1.354.0 or later, where the scope a handler opens has the tenant
of the request that saved the change. A handler of your own that takes a sender, a repository or a unit of
work in its constructor needs the same repair.

### Your own first administrator

With `--sign-in`, the AppHost reads the first administrator's email and name from its own configuration
and falls back to an example value for each. Set yours in its user secrets:

```bash
dotnet user-secrets set "FirstAdministrator:Email" "you@example.com" --project Source/Hosting/<App>.AppHost
dotnet user-secrets set "FirstAdministrator:Name" "Your Name" --project Source/Hosting/<App>.AppHost
```

Do it **before the first run**. The administrator is created only while there is none, and the `sql`
container keeps its data between runs, so a later change does not reach an account that exists. The
password is generated: read the `first-administrator-password` parameter in the Aspire dashboard.

### Dropping the Blazor UI host

There is no `--ui` flag: a conditional big enough to remove a host cannot be expressed without
`#if` regions that would either break the reference app's own build or leave it compiling the
wrong variant. Removing it afterwards is five steps. A default scaffold builds and passes its
tests after them, but no CI run covers the result, so build and test yours too:

1. Delete `Source/Hosts/UI/` and `Tests/Hosts/UI/`, whose test project references the UI host.
2. Remove the `<Project Path="Source/Hosts/UI/..." />` and `<Project Path="Tests/Hosts/UI/..." />`
   lines from the `.slnx`.
3. In `<App>.Architecture.Tests`, remove the UI `ProjectReference` from the project file and the
   `Layer.Ui` line from the `*ArchitectureMap.cs`, together with the comment above it (left behind, it
   fails the build with SA1512); neither reference compiles without the host. Then
   delete the tests that read the UI host: the `Ui/` folder, `Hosting/AppHostTrustedCallerTests.cs`
   and `Tenancy/BrowserHostTenantSettingsTests.cs` (with `--sign-in`, also the UI host's entries in
   `Identity/SignInHostSettingsTests.cs`), and the `LocalizedTextConventionTests` class in
   `ArchitectureTests.cs`. In the same file, take the page names out of `ShippedBaseResources`, which
   leaves the module's error resources.
4. Remove the `builder.AddDotnetProject("ui", ...)` statement from the AppHost `Program.cs`. The
   AppHost names both hosts by path and references neither, so a statement left behind **still
   compiles**, and points at a project that is gone. The `trusted-caller-secret` parameter above it
   exists for the UI host's calls and can go too.
5. On a SQL Server scaffold, remove the UI from the deploy recipe: the `publish` line and `UI_IMAGE` in
   `.github/workflows/deploy.yml`, and the UI container app and everything that names it in `infra/`.
   The recipe gives the API internal ingress only, so without the UI nothing reaches it from outside
   until you change that.

The API host, the module, the migrations project, and the module's two test projects are unaffected.

### The one-time fixup

One thing the scaffold deliberately does not hand over, because renaming invalidates it and no fixed
value is right for every name you could pick.

**Using-directive order.** `using Contoso.Support.Orders.Shared;` sorts above
`MMCA.Common.*`, but `using Zeta.App.Orders.Shared;` sorts below it. `SA1210` has no notion of
blank-line-separated groups, so no checked-in order survives both. It ships as a suggestion, via a
clearly marked `SCAFFOLD DELTA` block at the bottom of the generated `.editorconfig`. Sort them with:

```powershell
dotnet format analyzers Contoso.Support.slnx --diagnostics SA1210 --severity info
```

That block relaxes a **second** rule, `IDE0021`, and it is there for the shape flags rather than the
renames: the aggregate's private constructor assigns one property per optional axis, so turning
several of them off can leave it with a single statement, which the baseline would then require you
to write as an expression body. Fold it to an expression body by hand (or add your own second
property) and the line has nothing left to relax. Only those two rules are relaxed; every other
analyzer stays at error severity throughout. Every `mmca-command` / `mmca-query` slice arrives with
the same using skew, so either re-run the format command after scaffolding, or leave the block until
you have stopped scaffolding and then delete the whole thing.

**Why the pack does not run that command for you.** A `dotnet new` run-script post action needs
`--allow-scripts yes` on the command line and **prompts** otherwise, which would stall the pack's own
smoke job and every adopter's scripted generation; it would also run before the solution has been
built. A post action was evaluated on that basis and deliberately not added. The `.editorconfig`
delta plus the command above is the supported answer.

### Your integration-event contract ships frozen

The template emits the `IntegrationEventContractTestsBase` subclass, holding **your** event under the
names you scaffolded with, and it passes on arrival.

What makes that possible is that `IntegrationEventContractTestsBase` compares each event's member
list as a **set** rather than a sequence. JSON carries no member order, so reordering two properties
changes nothing a consumer can observe, and the aggregate's own id moving position in the literal is
not a difference. Everything observable is still a failure: a missing member, an extra member,
a changed type, and any change to the set of events itself.

`build/add-module.ps1` appends each new module's integration event to `ExpectedContract` as one of
its wire-ups, so adding a second module does not turn your next test run red either. When you evolve
an event on purpose, version it ([ADR-010](../adr/010-integration-event-schema-versioning.md)) and
update the literal in the same commit. The failure lists each difference, and with
`MMCA_CONTRACT_SNAPSHOT_OUT` set to a file path the test also writes the live contract there as
literals ready to paste:

```powershell
$env:MMCA_CONTRACT_SNAPSHOT_OUT = "$PWD/contract.txt"
dotnet test --project Tests/Architecture/Contoso.Support.Architecture.Tests/Contoso.Support.Architecture.Tests.csproj `
  -- --filter-class "*IntegrationEventContract*"
```

---

## `mmca-module`

```powershell
cd Contoso.Support
dotnet new mmca-module -n Billing --app Contoso.Support --aggregate Invoice
```

| Parameter | Default | Meaning |
|---|---|---|
| `-n, --name` | the output folder's name | the module, plural PascalCase, for example `Billing`; always pass it |
| `--app` | none | your solution / root namespace, for example `Contoso.Support` (required) |
| `-p:a, --aggregate` | none | the module's aggregate root, singular PascalCase (required) |
| `-c, --child` | `Comment` | the aggregate's child entity, singular PascalCase (1.3.0) |
| `--title` | `Title` | the aggregate's main text property, singular PascalCase (1.4.0) |
| `--event-verb` | `Opened` | verb naming the creation integration event, past tense PascalCase (1.4.0) |
| `--flat` | off | generate the module with no child collection at all (1.3.0) |
| `--no-status` | off | generate the module with no status axis (1.3.0) |
| `--no-description` | off | generate the module with no long-text property (1.4.0) |
| `--no-owner` | off | generate the module with no owning-user property (1.4.0) |
| `--database` | `sqlserver` | relational engine for this module: `sqlserver`, `sqlite` (1.7.0) or `postgresql` (1.11.0) |
| `--no-spanish` | off | generate the module with no Spanish error resources, for an English-only solution |
| `--sign-in` | off | generate the module for a solution that signs people in: its controller requires a signed-in caller (1.101.0) |
| `--no-tenancy` | off | generate the module for a solution without multi-tenancy: its entities carry no tenant (1.101.0) |

The seven shape options behave exactly as they do for `mmca-app`, and they are per module: a solution
can hold a flat, status-less catalog module beside one whose aggregate owns a growing child
collection and a guarded lifecycle. The one difference is that `--title` here does not reach UI
resources or the typed API client, because `mmca-module` generates no UI host code.

`--database` is the eighth, and it is not a shape option: it **must match the engine the surrounding
solution was generated with**, because the engine decides which configuration base the module's EF
configurations inherit and which provider package its migrations project references, and a module
built for the other engine does not compile in the solution it was added to. Under
`--database sqlite` the migrations project arrives named `.Migrations.Sqlite.<Module>` against
`Microsoft.EntityFrameworkCore.Sqlite`, with a `DesignTimeSqliteDbContextFactory` over
`SqliteDbContext`, and the wire-up instructions it prints name `SqliteMigrationsAssembly`. Under
`--database postgresql` it arrives named `.Migrations.PostgreSQL.<Module>` against
`Npgsql.EntityFrameworkCore.PostgreSQL`, with a design-time factory over `PostgreSQLDbContext`.
`build/add-module.ps1` detects the solution's engine and passes this flag for you.

**If your solution came from `mmca-app`, use `build/add-module.ps1` instead** (below): it runs this
template and then applies every wire-up the template can only print.

```powershell
dotnet new mmca-module -n Orders --app Contoso.Shop --aggregate Order --child Item
```

That produces an `OrderItem` entity and DTO, `AddItem` / `EditItem` / `RemoveItem` slices, `/items`
routes, and an `OrderItemId` strongly typed identifier, with no post-generation renaming.

Generates eight projects into the right places: the five layer projects under
`Source/Modules/<Module>/`, both test projects under `Tests/Modules/<Module>/`, and a migrations
project under `Source/Hosting/`. The migrations project ships a `Migrations/` folder holding only its
`.editorconfig`: you create the first migration against your own entities.

### The wire-ups it prints

`dotnet new` cannot patch files that already exist, so it prints seven items (the six below plus the
first migration). **`build/add-module.ps1` performs all of them for you**, so read this list as the
manual fallback, or as the answer to "what did that script just do to my solution". Until they are
done the module is invisible to the host and to the fitness rules; the first two are what make it
compile.

1. **Solution.** `dotnet sln <App>.slnx add Source/Modules/<Module>/*/*.csproj Tests/Modules/<Module>/*/*.csproj Source/Hosting/<App>.Migrations.SqlServer.<Module>/*.csproj`
   (bash globbing; in PowerShell expand with `(Get-ChildItem ...).FullName`, as the printed
   instructions show)
2. **Project references.** `<App>.Web.csproj` needs `<App>.<Module>.API` and
   `<App>.Migrations.SqlServer.<Module>`. `<App>.Architecture.Tests.csproj` needs **all five** layer
   projects, because the map in step 4 names a type from each.
3. **Identifier alias.** Copy the existing `<Compile Include ... Link>` block in
   `Directory.Build.props` and point it at the new module's `*.GlobalUsings.IdentifierType.cs`.
   Without it the alias is invisible outside its own project.
4. **Architecture map.** Five lines in your `*ArchitectureMap.cs`, one per layer. **A module missing
   from the map is silently not covered by the layering and isolation rules** (ADR-015).
5. **Host.** Three edits in the Web host's `Program.cs`. Add `typeof(<Module>Module).Assembly` to the
   assembly list handed to `builder.AddModuleHost`, beside the existing entry: discovery
   scans only the assemblies the host names, so a module left out of that list registers nothing.
   Then add `services.AddErrorResources<<Module>ErrorResources>();` next to the existing ones.
   Last, add the module's Shared assembly to the list handed to `AddStronglyTypedIds`: without it EF
   has no converter for the strongly typed child identifier and a route cannot bind it.
6. **Database.** An AppHost database resource plus a `DataSources` entry per module in the Web
   host's appsettings, the top-level migrations-assembly pin deleted, and a top-level
   `"Outbox": { "DatabaseName": "<FirstModule>" }` pin. The generated handlers publish with
   `PublishForAsync<TOwner>`, which goes to the owning entity's own database; the pin is for a publish
   that names no owner, which goes to one configured outbox source per host. The
   [ecommerce sample guide](common-ECOMMERCE-SAMPLE.md) walks each edit.

Then create the first migration:

```powershell
dotnet ef migrations add InitialCreate `
  --project Source/Hosting/Contoso.Support.Migrations.SqlServer.Billing `
  --startup-project Source/Hosting/Contoso.Support.Migrations.SqlServer.Billing `
  --context SQLServerDbContext
```

Every path and context name above carries the engine, so on a `--database sqlite` module the project
is `Contoso.Support.Migrations.Sqlite.Billing` and the context is `SqliteDbContext`. On every engine,
create the migration before the next run of the API host: the host migrates the module's database at
startup instead of creating it outright, so without one the module's tables do not exist and its
requests fail.

---

## `build/add-module.ps1`

Since **1.4.0** every solution `mmca-app` generates ships this script, and it is the supported way to
add a second module. It runs `mmca-module` with your shape options passed through, then performs the
seven printed wire-ups plus up to three of its own: the new module's integration event is appended to
`ExpectedContract` in your architecture tests, so the frozen wire contract stays green; when the
solution has `infra/main.bicepparam` the module joins that deploy recipe's `modules` array; and in a
solution generated with `--broker` the events the module handles join the host's declared consumers. The
orchestration step is skipped rather than failed when the solution has no AppHost (a `--no-aspire`
app), where a `DataSources` entry is the whole database wire-up.

```powershell
pwsh build/add-module.ps1 -Name Orders -Aggregate Order -Child Item -EventVerb Placed
```

| Parameter | Maps to | Meaning |
|---|---|---|
| `-Name` | `-n` | the module, plural PascalCase (required) |
| `-Aggregate` | `--aggregate` | the module's aggregate root, singular PascalCase (required) |
| `-Child` | `--child` | rename the child entity |
| `-Title` | `--title` | rename the aggregate's main text property |
| `-EventVerb` | `--event-verb` | verb of the creation integration event |
| `-Flat` | `--flat` | no child collection |
| `-NoStatus` | `--no-status` | no status axis |
| `-NoOwner` | `--no-owner` | no owning-user property |
| `-NoDescription` | `--no-description` | no long-text property |
| `-Database` | `--database` | override the engine the solution is read to be running on: `sqlserver`, `sqlite` or `postgresql` |
| `-SkipMigration` | | print the `dotnet ef migrations add` command instead of running it |
| `-Resume` | | finish a run that died part-way: rerun the same command with it to keep the module as it is on disk and run every step after generation again |
| `-KeepShared` | | complete a module of which only the `.Shared` project exists, keeping every file of it (1.109.0) |

`-Aggregate`, `-Child` and `-Title` must not be a reserved word of C# in lower case (`Event`, `Case`,
`Operator`): the generated code uses that form as a variable name. Since 1.109.0 the script refuses such a
name before it writes anything. `dotnet new mmca-app` and `mmca-module` cannot check a value, so
choose another name there too (`EventEntry`).

Run it with `-?` for the full help, and run it **from the solution root**: it refuses to run anywhere
else, and everything else it discovers there at run time (the solution file, which is also the app's
root namespace, the modules already present, the relational engine the solution runs on, and the web
host, AppHost and architecture-test projects by glob). Nothing about the app that generated it is
baked in, which is why it ships `copyOnly`,
verbatim, with no token replacement at all: the flag names it passes through have to survive whatever
`--title` / `--event-verb` / `--child` values your solution was generated with.

Five properties worth knowing before you run it:

- **The engine is detected, so `-Database` is the exception rather than the rule.** The script reads
  it off the API host's own `appsettings.json`, from the key spelling inside the top-level
  `ConnectionStrings` section (`SQLServerConnectionString`, `SqliteConnectionString` or
  `PostgreSQLConnectionString`). That file
  was picked over the alternatives because it is the file the script also **writes**: detecting from
  the same place the new data source is written into is what makes the two impossible to disagree.
  The existing `<App>.Migrations.<Engine>.<Module>` folder is then cross-checked against that
  reading, and a disagreement stops the run rather than adding a project half the solution cannot
  compile against. Pass `-Database` when a solution has grown a second engine and the detection can
  no longer answer for the module you are adding (a disagreement is then a warning); either way the preflight summary echoes the engine
  and says whether it was read or passed.
- **It fails fast rather than half-applying.** A `Name` already under `Source/Modules` is refused
  before anything is generated, and a `.slnx` count other than one (`<App>.Integration.slnx` is not counted), a missing host project, or an
  ambiguous architecture map all stop the run at preflight.
- **Every edit is anchored, and a missing anchor throws with the manual edit printed.** The edits are
  anchored text insertions, never a parse-and-reserialize round trip, so `git diff` after the run
  shows the added lines and nothing else. If the scaffold's shape has moved (or you reworked a file
  by hand), the script leaves that file as it is, stops, and hands you the exact edit to make instead.
  The steps before it have landed: make the edit, then finish with `-Resume`.
- **A rerun is safe.** Every step after generation detects its own work and skips it with a note.
  Generating over a module that already exists is refused, so a run that died part-way is finished
  with `-Resume`, which keeps the module as it is on disk and runs the remaining steps again. A module
  that exists as its messages alone (its `.Shared` project, because another module already consumes them)
  is completed with `-KeepShared`; until then it owns no database, so it gets no `DataSources` entry.
- **It follows the solution's options with no parameter of its own.** In a solution generated with
  `--sign-in` it passes `--sign-in` to `mmca-module`, in one generated with `--no-tenancy` it passes
  `--no-tenancy`, in one with no Spanish resource it passes `--no-spanish`, and in one generated with
  `--broker` it adds the new module's handled integration event to `Hosting/BrokerConsumers.cs`.

`-SkipMigration` is worth passing when the module is about to be reshaped: the migration would
describe the scaffolded entities, and you would delete and regenerate it anyway. The script also
degrades to printing the command on its own when the `dotnet-ef` tool is not installed, rather than
failing a run whose other steps landed. In both cases run that command before the next run of the API
host, which migrates the module's database at startup instead of creating it outright. The script
prints that warning on a SQLite solution only, but it holds on every engine.

Two things it deliberately does not do: the Blazor UI pages for the new module, and that module's
page-level localization resources. It prints both reminders when it finishes;
[`mmca-page`](#mmca-page) generates both. The
[ecommerce sample guide](common-ECOMMERCE-SAMPLE.md) is a worked two-module run.

---

## `mmca-command` and `mmca-query`

Run these from the module's `UseCases` folder. Each creates a folder named after the slice: the
query's holds its query record and handler, the command's holds its command record, validator and
handler. The command slice writes no cache-invalidation test: the app's shared convention test and
the module's cache-invalidation tests cover a new command by reflection.

```powershell
cd Source/Modules/Billing/Contoso.Support.Billing.Application/Billing/UseCases

dotnet new mmca-command -n ArchiveInvoice --app Contoso.Support --module Billing `
  --aggregate Invoice --domain-method Archive

dotnet new mmca-query -n GetInvoiceByNumber --app Contoso.Support --module Billing `
  --aggregate Invoice --child-collection Comments
```

| Parameter | Applies to | Default | Meaning |
|---|---|---|---|
| `-n, --name` | both | the output folder's name | the use case, PascalCase; names the folder, the namespace segment, and the types; always pass it |
| `--app` | both | none | your solution / root namespace (required) |
| `-m, --module` | both | none | the module this slice goes into (required) |
| `-p:a, --aggregate` | both | none | the aggregate the handler loads (required) |
| `--domain-method` | `mmca-command` | `Delete` | the guarded method the command calls on the aggregate |
| `--child-collection` | both | empty | navigation to eager-load; unset loads the aggregate root alone |

`--child-collection` exists because both handlers load through `GetByIdAsync`, whose `includes:`
argument is **required**: there is always a list, so the only question is what goes in it. Naming a
navigation eager-loads it, and leaving the parameter off passes an empty list. The name goes straight
into `nameof(...)`, so pass one your aggregate actually has (a scaffolded aggregate owns one,
`Comments` unless `--child` renamed it, and none with `--flat`).

Handlers are convention-scanned by the framework's own assembly scan, so there is no DI registration to add. Four things do
need you:

- **The command slice calls `--domain-method` on your aggregate**, and the scaffold cannot invent it.
  The default, `Delete`, exists on a scaffolded aggregate. For any other name, add that
  method returning `Result` before you build, or the generated handler fails with
  `'Invoice' does not contain a definition for 'Archive'`. `dotnet new` prints the same reminder as a
  post-action; the [getting-started guide](common-GETTING-STARTED.md#add-your-next-feature) shows the
  shape to copy.
- **Keep the query's `CacheKey` inside your module's `*CacheKeys.Prefix`.** The caching decorator
  matches cacheable reads to invalidating commands **by string prefix**, so a key that drifts out of
  the prefix goes stale silently and nothing fails.
- **Keep the query's own name in its `CacheKey`.** The generated key is the prefix, the query's name
  and the id. The key alone selects the cache entry, so two queries that share one can be answered with
  each other's result, for example the aggregate without its children. When you add an input that
  changes the result, add it to the key too.
- **Decide who may run each slice.** Both records carry `[AuthorizationNotRequired]`, so every caller
  the endpoint admits may run them. Implement `IRequiresPermission` instead to narrow one to a
  permission.

Map both in your module's controller: reads generally come from `EntityControllerBase`, and writes
inject handlers directly.

---

## `mmca-page`

One Blazor page for a module that already exists, in one of five patterns. Each pattern is staged
from a real page of the reference application, with the component test that page is held to, so a
generated page arrives working and tested rather than as an outline to fill in.

```powershell
dotnet new create mmca-page --pattern edit --app Contoso.Support --module Shipping --aggregate Shipment
```

Run it from the solution root, and keep the `create` verb: without it `dotnet new` reads a bare
`list` argument as its own `list` command (`--pattern=list` also works).

| Parameter | Default | Meaning |
|---|---|---|
| `--pattern` | required | `list`, `detail`, `edit`, `report` or `task` |
| `--app` | required | the solution's root namespace; names the UI host and its test project |
| `-m, --module` | required | the module the page shows, plural PascalCase |
| `-p:a, --aggregate` | required | that module's aggregate root, singular PascalCase |
| `-c, --child`, `--title`, `--event-verb` | `Comment`, `Title`, `Opened` | the names the module was generated with |
| `--flat`, `--no-status`, `--no-description`, `--no-owner` | off | the module's shape; pass the flags it was generated with |
| `--no-spanish` | off | write no Spanish resource file, for an English-only solution |
| `--sign-in` | off | generate the page for a solution that signs people in: it requires a signed-in visitor, and the list and edit pages name that person as the requester (1.101.0) |
| `--no-tenancy` | off | accepted so the same flags generate every template of one solution; a page carries no tenancy of its own (1.101.0) |

| Pattern | Page and route | What it does |
|---|---|---|
| `list` | `<Module>` at `/<module>` | rows paged by cursor with "load more", a quick create form, and per-row view, status and delete |
| `detail` | `<Aggregate>Detail` at `/<module>/{id}` | the details with save, the status, the child list with add, edit and remove, and delete |
| `edit` | `<Aggregate>Edit` at `/<module>/new` and `/<module>/{id}/edit` | create and edit in one form; a refusal lands on its field, and a stale row version tells the user and offers a reload instead of overwriting |
| `report` | `<Aggregate>History` at `/<module>/{id}/history` | the change history, oldest first, read through the framework's audit history endpoint, with "System" where no user made the change |
| `task` | `<Aggregate>StatusChange` at `/<module>/{id}/status` | one command on one row (the status change), then back to `returnUrl`, which is followed only when it is an app-relative path |

Four things to know before using it:

- **It writes new files only.** What belongs in a file you already have is printed after
  generation, the way `mmca-module` prints its wire-ups: the API client methods the page calls, cut
  to the module's shape, for the module's own part of the client class
  (`Services/<Short>ApiClient.<Module>.cs`, 1.110.0); for a module added after the first, the UI host's reference to its Shared
  project; and the links into the page. Every client method name carries the aggregate
  (`Get<Aggregate>Async`, `Change<Aggregate>StatusAsync`), so a method that is already there is that
  module's own. The `report` pattern needs none: it reads through `IAuditHistoryUIService`, which
  the generated client already implements.
- **The module's shape flags are yours to repeat.** The template cannot read how the module was
  generated, so a `--no-description` module needs `--no-description` here too, and an English-only
  solution needs `--no-spanish`.
- **Two limits.** The `task` pattern is the status change, so with `--no-status` it writes nothing
  and says why. And `dotnet new` refuses to create a page that already exists (the first module's
  pages come with `mmca-app`), so it never overwrites one.
- **A solution generated by 1.109.0 or earlier needs three things (1.110.0).** Every `MMCA.Common.*`
  version is 1.359.0 or later; the client class in `Services/<Short>ApiClient.cs` is declared
  `partial`; and you do not generate a page that solution already has, because its pages lie directly in
  `Components/Pages`, where `dotnet new` does not look, and two pages would answer one route.

The pages of one aggregate share `Components/Pages/<Aggregate>Pages`, and their tests
`Pages/<Aggregate>Pages` in the UI host's test project, so no folder grows with the number of modules
(the folder-width rule allows twelve units in one).

## How the pack is built

The template content is the [MMCA.Helpdesk](https://github.com/ivanball/MMCA.Helpdesk) reference
application itself, staged at pack time. There is no second copy of the solution, so the template
cannot drift from the app whose CI keeps it building.

That also means the seed's green CI is **not** the template's gate. The seed builds in local-source
mode against `MMCA.Common@main`, while a generated app builds in package mode against a released
version, and a source-mode build can pass where package-mode Release fails on an analyzer. A separate
`template-smoke` job generates **five** solutions whose names share no substring with the seed,
sweeps each for residual and for missing tokens, builds package-mode Release and runs the tests. The
same script runs again before a version of the pack is published. The five are shapes rather than names:

| Solution | Options | Second module |
|---|---|---|
| `Contoso.Support` | `--flat --no-status --no-owner --title Name --no-webhooks --no-spanish --integration-tests --no-tenancy` | after the build, then rebuilt |
| `Zeta.Warehouse` | `--integration-tests`, everything else at its default | none |
| `Nordic.Books` | `--database sqlite --no-aspire` with a two-word `--child`, plus the four options that shape ignores | after the build, then rebuilt |
| `Harbor.Freight` | `--sign-in --broker --notifications` | before the build |
| `Lumen.Desk` | `--notifications --no-status --no-owner`, with no `--sign-in` | none |

The default shape is what makes the absence sweeps of the others non-vacuous. The job builds the
integration tier and does not run it. Other combinations are generated and swept without a build:
`--no-tenancy` on every engine and with `--sign-in`, `--broker` or `--notifications`,
`--notifications` with `--no-status` or `--no-owner` alone, `--integration-tests` with `--sign-in` or
`--no-aspire`, `--sign-in` alone, and `--sign-in`, `--broker` and `--notifications` on the shapes that
ignore them. Any other combination that is not in the canaries below has no check of its own.

**Three of the five add a second module through `build/add-module.ps1`**, each for a reason of its
own. The first proves the **wire-ups**: every edit the script makes except the broker's, the child rename,
`--no-description` and `--event-verb`, the slices, every page pattern, the refused rerun, and a third
module finished with `-Resume`, on the default engine. `Harbor.Freight` proves that a later module and
its five pages follow the solution's sign-in and its broker and stay inside the size limits. The sqlite case proves
the **engine reaches the second module**, because `--database` is declared twice, once per
`template.json`, staged by two separate passes, so a module added to a sqlite solution can come out
SQL-Server-shaped with every one of the first case's assertions still green. It asserts what a second
sqlite module has to be: a `.Migrations.Sqlite.<Module>` project with a `DesignTimeSqliteDbContextFactory`
and no SQL Server residue in what the template wrote, two `DataSources` entries pinned to their own
`SqliteMigrationsAssembly` values and pointing at **separate** files (one shared file would collide
the two modules' outbox tables), the outbox pinned to the first module, a migration created against
`SqliteDbContext` when `dotnet-ef` is installed, and a green Release build and test run of the
two-module solution, three generated pages included. Only the first case scaffolds slices.

Two advisory jobs beside `template-smoke` use a real server:

- **PostgreSQL canary** (`build/templates/canary-postgresql.ps1`): generates a solution with
  `--database postgresql`, builds and tests it in package mode, scaffolds the first migration and
  applies it to a `postgres:17` service container. It is the one place a generated app's migration runs
  on a PostgreSQL server.
- **Integration canary** (`build/templates/canary-integration.ps1`): generates a solution with
  `--integration-tests --sign-in --no-tenancy --notifications`, adds a second module, creates the first
  migrations, and runs the integration tier against a SQL Server service container. It is the one place
  a generated app's integration tier runs.

To work on the templates:

```powershell
git clone https://github.com/ivanball/MMCA.Helpdesk
cd MMCA.Helpdesk
pwsh build/templates/smoke.ps1        # stage, pack, install, generate, build, test
```

The script compiles the generated Bicep with the Azure CLI (`az`) and stops when it is not installed;
`-SkipBicep` leaves that check out.
