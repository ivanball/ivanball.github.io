# Getting Started: Build a New App on MMCA.Common

_As of: 2026-12-25 (MMCA.Templates 1.106.0, framework v1.355.0)._

MMCA.Common is a .NET 10 and .NET 11 framework for DDD, Clean Architecture, and CQRS, shipped as a set of
lockstep-versioned NuGet packages (the authoritative list and count live in
[FACTS.md](https://github.com/ivanball/MMCA.Common/blob/main/FACTS.md)). Its core promise: **build a
modular monolith now, and extract a module into its own microservice later, without a rewrite.**

Standing that up by hand means 13 projects and more than 10,000 lines of C# and Razor before a line
of your own business logic, several of them load-bearing in ways nothing tells you about until much later. So
you do not type it. One command writes the whole thing, green:

```powershell
dotnet new install MMCA.Templates
dotnet new mmca-app -n Contoso.Support --module Orders --aggregate Order
```

The six steps below take that from nothing to a running, migrated, browsable app. Everything after
them is optional depth.

> **Adding the framework to a solution that already exists?** The template creates a solution; it
> cannot retrofit one. Take the [build-by-hand walkthrough](common-BUILD-BY-HAND.md) instead. It is
> also where to read *what* the scaffold handed you and why, once you want to change it.

> **No Docker, or nothing to orchestrate yet?** Add `--database sqlite --no-aspire` and the same
> command produces a two-host app over a single database file: no container, no server, no AppHost,
> and the whole framework otherwise intact. That shape has its own guide,
> [Small Apps](common-SMALL-APPS.md), including what is deliberately off in it and which switch to
> flip when an assumption stops holding. The rest of this page describes the full shape.

---

## Before you start

- **.NET 10 SDK.** The generated solution targets `net10.0`, with `LangVersion: preview` for C#
  extension types. The framework packages carry `net10.0` and `net11.0`.
- **Docker Desktop.** Aspire provisions SQL Server as a container, so you do not install one.
- **EF Core tools:** `dotnet tool install --global dotnet-ef`.
- **A connection to nuget.org for the first build.** Building the AppHost uses the `aspire` command on
  your PATH, or fetches it when there is none.

No credentials, tokens, or extra feeds. `MMCA.Templates` and every `MMCA.Common.*` package restore
from nuget.org (see [ADR-053](../adr/053-dual-registry-package-publishing.md)).

> **One reference instead of six.** A standard application host takes the framework's core six
> packages (Shared, Domain, Application, Infrastructure, API, Aspire). The `MMCA.Common`
> **metapackage** bundles exactly those, so a hand-wired host can take one `PackageReference` and one
> version pin instead of six of each. It carries dependencies and no assembly, and it releases at the
> same version as everything else, so it is one more entry in the same lockstep sweep
> ([ADR-101](../adr/101-common-metapackage.md), [ADR-016](../adr/016-lockstep-versioning-masstransit-pin.md)).
> The specialised packages (UI, UI.Web, Grpc, Gateway, Aspire.Hosting, the `Testing.*` set) stay
> separate and are added per project. The scaffold below still emits explicit per-package pins (one
> `PackageVersion` per `MMCA.Common.*` package it uses, all at one version), so this is something to
> reach for when you are wiring a host yourself.

---

## 1. Install the template pack

```powershell
dotnet new install MMCA.Templates
```

Five templates arrive: `mmca-app` (a whole solution), `mmca-module` (a business module across all
five layers), `mmca-command` / `mmca-query` (a single vertical slice), and `mmca-page` (one Blazor
page for a module, with its resources and its component test).

## 2. Generate the solution

```powershell
dotnet new mmca-app -n Contoso.Support --module Orders --aggregate Order
cd Contoso.Support
```

Three names, and they are independent: the **solution** (also your root namespace), the first
**module** in plural PascalCase, and that module's **aggregate root** in singular PascalCase.
`--module Billing --aggregate Invoice` is equally fine. Everything derived from them follows: routes,
the Aspire database resource, the identifier alias, the cache-key prefix, the resource strings, and
the Blazor pages.

Five more parameters are worth knowing on day one:

- `--framework-version` pins the `MMCA.Common.*` set, defaulting to the version the pack was cut
  against. Every package in the set moves together and there is no phased rollout
  ([ADR-016](../adr/016-lockstep-versioning-masstransit-pin.md)); a fitness rule fails the build if
  the pins ever disagree.
- `--local-mmca` emits a `local.props` that builds against `../MMCA.Common/Source` by
  `ProjectReference` instead of the published packages. Use it only when your app sits beside the
  framework source in the same workspace.
- `--no-tenancy` generates a single-organization app. The default is multi-tenant with two sample
  tenants, `acme` and `globex`, and every API request must name one of them.
- `--sign-in` adds an Identity module (accounts, roles, registration, sign-in and token refresh) and
  puts every endpoint and page behind it. Without it the app is anonymous.
- `--broker` runs the integration events over a message broker, which also turns the outbox on.
  Without it they travel in process.

The full parameter table is in the [templates guide](common-TEMPLATES.md).

## 3. Build and test before you change anything

```powershell
dotnet build Contoso.Support.slnx
dotnet test  --solution Contoso.Support.slnx
```

That is a warning-free build with `TreatWarningsAsErrors` and all five analyzers at error severity,
and 349 passing tests in four projects (domain, application, architecture-fitness and UI components),
with **no database needed**. If it
is not green, that is a template bug rather than yours: the pack is generated from the reference app
whose CI keeps it building, and a separate smoke job builds five generated solutions in package mode
on every change.

Getting a green baseline **first** is the point of this step. It is the line you bisect against
later.

## 4. Check the first migration

The scaffold ships the migrations project, its design-time factory, and (in the default shape) the
sample's migrations already renamed for your aggregate. Look inside
`Source/Hosting/Contoso.Support.Migrations.SqlServer.Orders/Migrations/`:

- **Several `*.cs` files plus a model snapshot.** You scaffolded the full shape, and the migrations
  describe exactly the `Order` model you were handed. There is nothing to generate: running
  `dotnet ef migrations add InitialCreate` here fails with
  `The name 'InitialCreate' is used by an existing migration`. Move on to step 5.
- **Only `.editorconfig`.** You passed a shape flag (`--flat`, `--no-status`, `--no-description`,
  `--no-owner`), `--no-tenancy`, or `--database sqlite` / `--database postgresql`, and the sample migrations were
  dropped because they would describe a schema you did not ask for. Create your own before the
  first run. The command below is the SQL Server one; on the other engines the project is
  `Contoso.Support.Migrations.Sqlite.Orders` or `Contoso.Support.Migrations.PostgreSQL.Orders` and
  the context `SqliteDbContext` or `PostgreSQLDbContext`, and the generated `README.md` prints the
  exact command for the engine you picked. On SQLite, unless you also passed `--flat`, make the
  one-statement edit in [Small Apps, step 3](common-SMALL-APPS.md#3-create-the-first-migration-before-the-first-run)
  first:

```powershell
dotnet ef migrations add InitialCreate `
  --project Source/Hosting/Contoso.Support.Migrations.SqlServer.Orders `
  --startup-project Source/Hosting/Contoso.Support.Migrations.SqlServer.Orders `
  --context SQLServerDbContext
```

The design-time factory opens no connection for `migrations add`, so neither case needs a database.
Either way, every later migration is added the same way, and this is where to confirm the model and
the migrations agree before you change the aggregate:

```powershell
dotnet ef migrations has-pending-model-changes `
  --project Source/Hosting/Contoso.Support.Migrations.SqlServer.Orders `
  --startup-project Source/Hosting/Contoso.Support.Migrations.SqlServer.Orders `
  --context SQLServerDbContext
```

Always pass `--context SQLServerDbContext`. There is exactly one concrete context class per database
engine, and it comes from the framework: a module contributes entity configurations and has no context
class of its own
([ADR-006](../adr/006-database-per-service.md)). You get **one migrations project per (future)
service database** even while you are a monolith, which is what makes extraction later cost no
migration rework.

## 5. Run it

```powershell
dotnet run --project Source/Hosting/Contoso.Support.AppHost
```

> **Run this from a real, interactive terminal.** Launched from a headless or background shell the
> Aspire AppHost stalls at control-plane init and no dashboard appears.

The dashboard lists `sql` with its two databases (`support`, and `support-globex` for the
multi-tenancy demo, where the `globex` tenant is routed to its own database while every other tenant
shares the pooled one), `web` (the REST API), `ui` (Blazor Server + MudBlazor), and two generated
secret parameters, `origin-signing-key` and `trusted-caller-secret`. Open the **`ui`** endpoint to
create and browse orders in the browser. The UI picks the tenant from the address you use:
`https://localhost:<port>` is `acme` and `https://globex.localhost:<port>` is `globex`.

To exercise the API directly, call the `web` endpoint and **send the `X-Tenant-Id` header on every
request**, reads included. The app requires a tenant, and a request without one gets a 400 titled
"Tenant not resolved" (only the health endpoints are exempt):

```bash
curl -k -X POST https://localhost:<web-port>/Orders \
  -H "Content-Type: application/json" \
  -H "X-Tenant-Id: acme" \
  -d '{"title":"First order","description":"Written by curl","requesterUserId":1}'

curl -k -H "X-Tenant-Id: acme" https://localhost:<web-port>/Orders
```

Expect 201 then 200. The API root `/` has no page and returns 404 by design. After a
`DELETE /Orders/1` the order is gone from the list while its row stays, marked deleted, with its audit
columns stamped. The `web` log shows `Integration event: order 1 opened by user 1`: with no broker
configured, `OrderOpenedIntegrationEvent` is dispatched in process after the commit and the outbox is
off, so no `OutboxMessages` row is written. `MessageBus:EnableOutbox=true` turns the outbox on without
a migration, and a broker turns it on by itself
([ADR-100](../adr/100-outbox-opt-in-resolved-from-messaging-mode.md)).

The app runs **issuer-less**: with no Identity module it registers authentication with no scheme and
the orders controller is `[AllowAnonymous]`, so nothing blocks you on day one. (The webhook
subscription endpoints under `Admin/WebhookSubscriptions` need a permission, so they stay closed until
people can sign in.) That attribute is load-bearing,
not decoration: `AddAuthorizationPolicies()` installs a **fallback authorization policy** that
requires an authenticated caller on any endpoint declaring no authorization of its own, so an
endpoint you meant to be public has to say so with `[AllowAnonymous]` or `.AllowAnonymous()`.
Framework and static surfaces (the Blazor framework files and circuit, static asset roots, health
probes, well-known documents) are exempt by path prefix, and the opt-out is
`AddAuthorizationPolicies(options => options.Enabled = false)`. Adding real RS256/JWKS auth is
under [Then what](#then-what) below.

## 6. The one-time fixup

The scaffold deliberately does not hand this one over, because renaming invalidates it and no fixed
value is right for every name you could pick. It is covered in full in the
[templates guide](common-TEMPLATES.md).

**Using-directive order.** `using Contoso.Support.Orders.Shared;` sorts above
`MMCA.Common.*`, but `using Zeta.App.Orders.Shared;` sorts below it, so no checked-in order survives
every name. `SA1210` therefore ships as a suggestion in a marked `SCAFFOLD DELTA` block at the bottom of the generated `.editorconfig`, alongside `IDE0021`
(which is there for the shape flags: turning several axes off can leave the aggregate's private
constructor with a single statement). Sort them, then delete the whole block once you have stopped
scaffolding:

```powershell
dotnet format analyzers Contoso.Support.slnx --diagnostics SA1210 --severity info
```

The build stays warning-free with the block gone. Every later slice arrives with the same skew, so run
the command again after scaffolding one.

**Your integration-event wire contract ships frozen.** Integration events cross service boundaries,
so a renamed or retyped property breaks consumers elsewhere, and `IntegrationEventContractTestsBase`
fails the build on a silent reshape. The subclass is emitted by the template holding **your** event
under the names you scaffolded with, and it passes on arrival: member lists are compared as a set, so
nothing about the order of your properties has to be fixed up first. Evolve an event on purpose,
version it ([ADR-010](../adr/010-integration-event-schema-versioning.md)), and update the literal in
the same commit. The failure lists each missing and extra member; set the environment variable
`MMCA_CONTRACT_SNAPSHOT_OUT` to a file path and run it again, and the test writes the live contract
there as literals ready to paste:

```powershell
dotnet test --project Tests/Architecture/Contoso.Support.Architecture.Tests/Contoso.Support.Architecture.Tests.csproj `
  -- --filter-class "*IntegrationEventContract*"
```

---

## What you were handed

```
Contoso.Support.slnx
.editorconfig                 the five analyzers at error severity
Directory.Build.props         language settings, analyzers, the identifier-alias links
Directory.Build.targets       the local-source PackageReference -> ProjectReference swap
Directory.Packages.props      Central Package Management
Source/
  Modules/Orders/             Shared, Domain, Application, Infrastructure, API
  Hosts/Contoso.Support.Web           the monolith REST API host
  Hosts/UI/Contoso.Support.UI.Web     Blazor Server + MudBlazor
  Hosting/Contoso.Support.AppHost     Aspire orchestration
  Hosting/Contoso.Support.Migrations.SqlServer.Orders
Tests/
  Modules/Orders/             domain + application tests
  Architecture/               the fitness functions, parameterized by SupportArchitectureMap
  Hosts/UI/                   component tests for the Blazor pages, and UI host tests
build/add-module.ps1          adds a second module and wires it in
infra/                        the Azure deploy recipe, with .github/workflows/deploy.yml
AGENTS.md                     the same conventions, written for a coding agent
```

The `Order` aggregate arrives fully worked: a `Result`-returning factory, invariants, guarded
mutations raising domain events, a child entity, soft-delete cascade, the caching pair, an
integration event published from the create handler, `en-US` and `es` resource pairs, a REST controller,
and five Blazor pages (list, detail, edit, change history and status change).

Eight rules hold that solution together. Read the linked phase before you touch the
code around them:

| Know this | Because | Detail |
|---|---|---|
| every handler registration goes **inside** `AddMmcaApplicationPipeline(...)` (it runs `AddApplicationDecorators()` last and seals; only `AddModuleHealthChecks` follows it) | decorators wrap handlers that already exist, and modules register theirs during `ModuleLoader` | [Phase 5](common-BUILD-BY-HAND.md#phase-5-compose-the-monolith-host-and-run-it) |
| `WithSQLServerDataSource(...)` already makes the API wait for its database | Aspire creates the empty database once the server is up and the host migrates it at startup, so an extra `WaitFor` on the database changes nothing | [Phase 5](common-BUILD-BY-HAND.md#the-aspire-apphost) |
| the AppHost needs its `Properties/launchSettings.json` | without it the dashboard endpoints are never configured, and a missing dashboard presents as a hang | [Phase 5](common-BUILD-BY-HAND.md#the-aspire-apphost) |
| every module must appear in `IArchitectureMap` | the layering and isolation rules read only the assemblies the map names; `ArchitectureMapCompletenessTests` fails when a layer project on disk is not in it | [Phase 6](common-BUILD-BY-HAND.md#the-architecture-fitness-map-mandatory) |
| caching is a **pair**, matched by string prefix | a cacheable query and its invalidating commands are wired independently, and half a pair fails silently forever | [Phase 3](common-BUILD-BY-HAND.md#caching-is-a-pair-and-you-wire-both-halves) |
| the identifier alias is linked solution-wide | `OrderIdentifierType` is one `global using` made visible everywhere by a `Directory.Build.props` block; always use the alias, never the raw `int` | [Phase 1](common-BUILD-BY-HAND.md#directorybuildprops) |
| there is **one** concrete DbContext per engine | the framework owns it and finds a module's entity configurations by scanning; never write a per-module context | [Phase 3d](common-BUILD-BY-HAND.md#3d-infrastructure-ef-configuration-no-per-module-context) |
| `Result<T>` replaces exceptions for business failure | factories and handlers return it, and `HandleFailure` maps `ErrorType` to RFC 9457 ProblemDetails at the edge | [Phase 3e](common-BUILD-BY-HAND.md#3e-api-controller-and-error-mapping) |

---

## Add your next feature

**A vertical slice** (the path every feature follows) is one command, run from the module's
`UseCases` folder:

```powershell
cd Source/Modules/Orders/Contoso.Support.Orders.Application/Orders/UseCases

dotnet new mmca-command -n TransferOrder --app Contoso.Support --module Orders --aggregate Order --domain-method TransferToRequester

dotnet new mmca-query -n GetOrderByNumber --app Contoso.Support --module Orders --aggregate Order --child-collection Comments
```

Handlers, validators, and mappers are convention-scanned, so there is no DI registration to add.
Four things do need you.

**Write the `--domain-method` on your aggregate first.** The generated handler *calls* it, and the
scaffold cannot invent your business rule, so until the method exists the slice does not compile:
`'Order' does not contain a definition for 'TransferToRequester'`. The example (the order was opened
on behalf of the wrong customer; move it) is deliberately not a status transition: the scaffolded
`ChangeStatus` already owns that axis, and a second door to the same state would let callers bypass
whichever rule the new method added. It moves `RequesterUserId`, a field the scaffold already
persists, so nothing changes in the Shared layer or the database. Here is the whole of it, in the
two files it touches.

The rule goes in the invariants class, not in the method, so it can be composed with
`Result.Combine` and asserted directly in a domain test. It reuses a rule the scaffold already
enforces for comments: a `Closed` order is locked. `Order.Status` is an `OrderLifecycle`, the Domain
layer's own status type, and `OrderStatus` is the enum the API sends and receives:

```csharp
// Source/Modules/Orders/Contoso.Support.Orders.Domain/Orders/OrderInvariants.cs
public static Result EnsureStatusAllowsTransfer(OrderLifecycle status, string source)
    => status is { IsLocked: true }
        ? Result.Failure(Error.Invariant(
            code: "Order.Transfer.Closed",
            message: "A closed order cannot be transferred to another requester.",
            source: source,
            target: nameof(status)))
        : Result.Success();
```

And the method itself:

```csharp
// Source/Modules/Orders/Contoso.Support.Orders.Domain/Orders/Order.cs
public Result TransferToRequester(int requesterUserId)
{
    if (RequesterUserId == requesterUserId)
    {
        return Result.Success();
    }

    var validation = OrderInvariants.EnsureStatusAllowsTransfer(Status, nameof(TransferToRequester));
    if (validation.IsFailure)
    {
        return validation;
    }

    RequesterUserId = requesterUserId;
    AddDomainEvent(new OrderChanged(DomainEntityState.Updated, Id));

    return Result.Success();
}
```

Four things in that shape are the conventions, not decoration. It returns `Result` rather than
throwing, which is what lets the handler short-circuit on `IsFailure` and the edge map the failure to
RFC 9457 ProblemDetails. Transferring an order to the requester it already has succeeds rather than
failing, so a retried command is not an error. `AddDomainEvent` is what makes the change observable
in-process after `SaveChanges`. And the mutation goes through the aggregate, never through the
handler setting `RequesterUserId` itself. `AddComment`, which runs `EnsureStatusAllowsComments`
before mutating, is the same shape with a different rule; see
[Phase 3a](common-BUILD-BY-HAND.md#3a-domain-aggregate-invariants-events).

**Give the command its payload.** `--domain-method` carries only a name, so the scaffolded record
holds just the aggregate id and the generated handler calls `order.TransferToRequester()` with no
arguments. Three small edits finish the slice: add the field to the command record, pass it at
the call site, and give the generated validator a rule for it (rewrite the scaffolded summary comments
while you are in there; they describe the delete slice the template is staged from):

```csharp
public sealed record TransferOrderCommand(OrderIdentifierType OrderId, int RequesterUserId) : ICommand<Result>, ICacheInvalidating<Order>;
```

```csharp
var result = order.TransferToRequester(command.RequesterUserId);
```

```csharp
public TransferOrderCommandValidator()
{
    RuleFor(x => x.OrderId).NotEmpty();
    RuleFor(x => x.RequesterUserId).GreaterThan(0);
}
```

Keep the validator: `CommandValidatorCoverageTests` fails on a command that carries data and
has none. There is no cache test to write, because the module's cache-invalidation test finds every
`ICacheInvalidating` command by reflection and builds it itself. The solution builds and its 349 tests
pass at this point.

**Name a child collection when the handler needs one eager-loaded.** Both slices load through
`GetByIdAsync`, whose `includes:` argument is required, so there is always a list. The
`--child-collection Comments` above names the one collection a scaffolded `Order` owns; pass whichever
navigation that handler needs, and pass a name your aggregate actually has, since this is the argument
that ends up inside `nameof(...)`. Leave the parameter off and the handler passes an empty list, which
is what you want when the command only touches the aggregate root.

**Keep the query's `CacheKey` inside your module's `*CacheKeys.Prefix`,** because a key that drifts
out of the prefix goes stale silently. The generated key is that prefix, the
query's own name and the id, so no two queries share an entry. When you change what the query looks up,
put every input that changes the result in the key.

**A second module** across all five layers plus its test and migrations projects:

```powershell
pwsh build/add-module.ps1 -Name Billing -Aggregate Invoice
```

That script ships inside every solution `mmca-app` generates. It runs `dotnet new mmca-module` (the
same shape options, as PowerShell switches) and then applies every wire-up the template can only
print, because `dotnet new` cannot patch files that already exist: the solution entries, the host and
architecture-test project references, the identifier-alias link, the five architecture-map lines,
the host's module discovery, `AddStronglyTypedIds` and `AddErrorResources` entries, the module's own
Aspire database and `DataSources` routing in the Web host's `appsettings.json`, the new event appended
to your frozen wire contract, the module name in `infra/main.bicepparam`, and the first EF migration. Until
those are done the host does not load the module and the architecture tests fail. The [templates guide](common-TEMPLATES.md) documents the script and lists
each wire-up as the manual fallback. With both modules the solution has 21 projects and 418 passing tests.
The script adds no Blazor pages: generate them with
[`mmca-page`](common-TEMPLATES.md#mmca-page).

---

## Surface the slice at the edge

The scaffold stops at the handler, and the template's closing instructions tell you to map the
command in your module's controller. Every write in the generated app follows the same four touch
points, with `ChangeStatus` as the worked example in each one.

**A request record in Shared**, carrying only the payload; the order id comes from the route, the
same split `ChangeOrderStatusRequest` uses:

```csharp
// Source/Modules/Orders/Contoso.Support.Orders.Shared/Orders/TransferOrderRequest.cs
public sealed record TransferOrderRequest(int RequesterUserId);
```

**A controller endpoint.** Reads come from `EntityControllerBase`; writes inject their handler
directly. Add `ICommandHandler<TransferOrderCommand, Result> transferHandler` to the controller's
primary constructor, with a `using` for the `UseCases.TransferOrder` namespace, and map it:

```csharp
/// <summary>Transfers an order to another requester.</summary>
[HttpPut("{id}/transfer")]
[ProducesResponseType(StatusCodes.Status204NoContent)]
[ProducesResponseType(StatusCodes.Status400BadRequest)]
[ProducesResponseType(StatusCodes.Status404NotFound)]
public async Task<IActionResult> TransferAsync(
    OrderIdentifierType id,
    TransferOrderRequest request,
    CancellationToken cancellationToken)
{
    ArgumentNullException.ThrowIfNull(request);

    var result = await transferHandler.HandleAsync(
        new TransferOrderCommand(id, request.RequesterUserId),
        cancellationToken).ConfigureAwait(false);
    return result.IsFailure ? HandleFailure(result.Errors) : NoContent();
}
```

The command returns plain `Result`, so success maps to `204 No Content`; a command that returns a
DTO maps to `Ok(result.Value)` the way `AddCommentAsync` does. `ChangeStatusAsync` goes one step
further: `[SupportsIfMatch]` and `HandleConditionalCommandWithResponseAsync` make the write conditional
on the version the caller read, so a stale one answers 412
([ADR-035](../adr/035-optimistic-concurrency.md)). Copy that shape when two people can edit the same
row.

`OrdersControllerConditionalWriteTests` in the architecture test project builds the controller by hand,
so it stops compiling until its `CreateController` passes the new handler (it needs the same `using`):

```csharp
transferHandler: Mock.Of<ICommandHandler<TransferOrderCommand, Result>>(),
```

**A method on the typed client** (`SupportApiClient` in the UI host), which runs server-side and
reaches the API through Aspire service discovery, so there is no CORS and no token, and which already
sends the tenant header on every call. The client
**returns a `Result` and throws nothing for a server answer**, so the method signature says it can
fail:

```csharp
public Task<Result> TransferOrderAsync(int id, int requesterUserId, CancellationToken cancellationToken = default) =>
    HttpResultExecutor.ExecuteAsync(
        async () =>
        {
            using var response = await httpClient
                .PutAsJsonAsync(string.Create(CultureInfo.InvariantCulture, $"/Orders/{id}/transfer"), new { RequesterUserId = requesterUserId }, cancellationToken)
                .ConfigureAwait(false);

            return await ProblemDetailsResultReader.ReadAsync(response, cancellationToken).ConfigureAwait(false);
        },
        cancellationToken);
```

The two halves are what make the signature honest.
`ProblemDetailsResultReader` (`MMCA.Common.Shared.Http`) converts the **response**: a 2xx is a
success, and anything else is parsed back out of the RFC 9457 body into the errors the server
described, with the original `ErrorType` preserved. `HttpResultExecutor` (`MMCA.Common.UI.Services.Api`)
converts the **absence of a response**: a refused connection, a DNS failure, a dropped socket or a
client timeout becomes a failure coded `Http.TransportFailure` or `Http.Timeout` instead of an
exception. Your own cancellation still propagates, so a disposed component is never reported back
as an error to render.

A method that returns a value reads the same way, with the generic overload:

```csharp
public Task<Result<OrderDTO>> GetOrderAsync(int id, CancellationToken cancellationToken = default) =>
    HttpResultExecutor.ExecuteAsync(
        async () =>
        {
            using var response = await httpClient
                .GetAsync(new Uri(string.Create(CultureInfo.InvariantCulture, $"Orders/{id}/details"), UriKind.Relative), cancellationToken)
                .ConfigureAwait(false);

            return await ProblemDetailsResultReader.ReadAsync<OrderDTO>(response, cancellationToken: cancellationToken).ConfigureAwait(false);
        },
        cancellationToken);
```

Neither type needs registering: both are static, and the generated client already has the usings they
need (`MMCA.Common.Shared.Abstractions` for `Result`, `MMCA.Common.Shared.Http` and
`MMCA.Common.UI.Services.Api`).

**The page plus its resource pair.** Add a panel to `OrderDetail.razor` shaped like the Status one (a
`MudNumericField` for the new requester id and a button), with a `@code` handler shaped like
`ChangeStatusAsync`. Feedback goes through the `IToastService Toast` the page already injects.
Because the client returns a `Result`, the handler **branches instead of catching**:

```csharp
var result = await Api.TransferOrderAsync(Id, _transferRequesterUserId);
if (result.IsSuccess)
{
    Toast.Success(L["Snackbar.Transferred"]);
    await LoadAsync();
}
else
{
    Toast.Error(L["Snackbar.TransferFailed", result.LocalizedErrorMessage(L) ?? string.Empty]);
}
```

`LocalizedErrorMessage` comes from `ResultUiExtensions` (`_Imports.razor` already has
`@using MMCA.Common.UI.Common`); it composes the failure's distinct messages, most severe first, resolving each as
a resource key with pass-through, so a message the API already translated renders as-is. For a
result that carries a value, `result.TryGetValue(out var dto)` unwraps it inside the same
conditional. A form that wants an inline block rather than a toast can drop the shared
`<ErrorSummary Result="_result" Localizer="L" />` component into its markup instead
(`@using MMCA.Common.UI.Components.Forms`), which renders nothing when there is nothing to say.

Every new `L[...]` key needs an entry in **both** `OrderDetail.resx` and `OrderDetail.es.resx`. A key
missing from the Spanish file falls back to the English text and fails `TranslationCompletenessTests`; a
key missing from both renders as the raw key name.

Two conventions pay off here without extra work. The command's `ICacheInvalidating` prefix means the
page's reload after a transfer reads fresh data, not a stale cache entry. And transferring a closed
order exercises the whole error pipeline end to end: the invariant fails, `HandleFailure` maps it to
RFC 9457 ProblemDetails, `ProblemDetailsResultReader` reads it back into a failed `Result` with its
category intact, and the toast shows "A closed order cannot be transferred to another requester."

---

## Then what

- **Upgrade the framework.** Bump every `MMCA.Common.*` entry in `Directory.Packages.props` together,
  in one pass. See [Phase 7](common-BUILD-BY-HAND.md#phase-7-upgrading-the-framework-version) and the
  [versioning policy](common-VERSIONING.md).
- **Add real authentication.** On a new app, scaffold with `--sign-in`: it generates the Identity
  module, its database, the sign-in and register pages and a first administrator, with every endpoint
  and page behind them (see [Your own first administrator](common-TEMPLATES.md#your-own-first-administrator)).
  It needs SQL Server and the AppHost. On an app you already have, generate a throwaway `--sign-in`
  solution under the same names and bring its Identity module and host wiring over, or point
  `Authentication:JwtBearer:Authority` and `Jwt:Audience` at an issuer you run (a host with an
  authority and no audience refuses to start), and switch the controller to `[Authorize]`. Keep
  `[AllowAnonymous]` on the endpoints that stay public: with the fallback policy on, an endpoint that
  declares nothing requires a signed-in caller, and a YARP gateway route (which carries no endpoint
  metadata of its own) declares `"AuthorizationPolicy": "anonymous"` instead. See
  [ADR-020](../adr/020-permission-based-authorization.md).
- **Extract a module into its own service.** The generated solution already carries the
  `.Service` OpenAPI block in `Directory.Build.props`; you add the matching `.Contracts` proto block
  yourself. Your module code does not change:
  only host wiring and transport are added. See
  [Phase 8](common-BUILD-BY-HAND.md#phase-8-extract-a-module-into-its-own-service-the-payoff).

---

## Verification checklist

1. `dotnet new mmca-app -n <YourApp>` produced a solution that **builds and tests green before you
   changed anything**.
2. `dotnet build <YourApp>.slnx` is warning-free (TreatWarningsAsErrors + five analyzers). This is
   the primary automatable gate.
3. `dotnet test --solution <YourApp>.slnx` passes all four projects with no database, including
   your own frozen integration-event contract.
4. The migrations project holds your aggregate, its child entity, and the per-database
   `OutboxMessages` table: shipped in the default shape, generated by `dotnet ef migrations add
   InitialCreate ...` after a shape flag or `--no-tenancy`; `has-pending-model-changes` reports none either way.
5. Run interactively: the dashboard shows `sql`, `web`, and `ui` healthy; a `POST` then `GET` with
   the `X-Tenant-Id` header returns 201 then 200, a deleted order leaves the list, and the `web` log
   holds one `Integration event` line per order created.

---

## Where to look next

- **[Templates](common-TEMPLATES.md)**: every parameter of all five templates, dropping the Blazor UI
  host, and how the pack is built. [ADR-065](../adr/065-scaffolding-templates.md) explains why it is
  derived from the reference app rather than maintained beside it.
- **[Small apps](common-SMALL-APPS.md)**: the same scaffold with `--database sqlite --no-aspire`, the
  lowest floor the framework has, plus the honest list of what that shape gives up.
- **[Build by hand](common-BUILD-BY-HAND.md)**: the same solution, phase by phase, for retrofitting
  an existing solution or for understanding what you were handed.
- **[MMCA.Helpdesk](https://github.com/ivanball/MMCA.Helpdesk)**: the runnable reference app. It *is*
  the template content, staged at pack time, so what you generated is that repo under your own names.
- **[Build MMCA.ECommerce](common-ECOMMERCE-SAMPLE.md)**: the next step after this guide: the same
  scaffold taken to a two-module store (Products + Orders with line items), with the minimum
  hand-written code.
- **The ADRs** ([index](../adr/README.md)): the *why* behind every pattern you just used.
- **The [onboarding guide](../onboarding/00-index.md)**: a type-by-type tour of the framework internals.
- **MMCA.ADC and MMCA.Store**: two complete, production apps to copy patterns from. ADC is the richer
  one (four modules, OAuth social login, SignalR notifications); Store is the simpler one.
