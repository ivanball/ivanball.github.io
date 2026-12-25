# Small Apps: the lowest floor MMCA.Common has

_As of: 2026-12-24 (MMCA.Templates 1.105.0, framework v1.354.0)._

Two `mmca-app` options decide the shape of the **solution** rather than the shape of the sample
module, and together they are the smallest thing the framework generates:

```powershell
dotnet new install MMCA.Templates
dotnet new mmca-app -n Contoso.Notes --module Notes --aggregate Note --database sqlite --no-aspire
```

That is two hosts, one module, one database file, and `dotnet run`. No Docker, no SQL Server, no
orchestrator, and no broker. Everything else is the same framework the two production applications
run on: the same `Result` pipeline, the same CQRS decorators, the same soft delete, audit stamping
and health endpoints, and the same extraction path when the app outgrows its own shape.

This guide is the positioning of that shape: what it costs, what it does not, and which switch to
flip when one of its assumptions stops holding. For the full-shape path (SQL Server, Aspire, six
steps from nothing to a running app) read [Getting Started](common-GETTING-STARTED.md) instead; for
every parameter of every template, the [templates guide](common-TEMPLATES.md).

---

## Why this shape exists

The default `mmca-app` output is a thirteen-project solution: five module layers, a REST API host, a
Blazor UI host, an Aspire AppHost, a migrations project, and four test projects. It assumes Docker
is running, because the AppHost provisions SQL Server as a container, and it assumes you want an
orchestrator.

Those assumptions are right for an application that will grow modules, be deployed to Container Apps,
and eventually extract a service. They are the wrong first question for an internal tool, a workshop
sample, a proof of concept, or the app someone wants to read on a plane, where an answer that starts
with "install Docker Desktop" is the wrong one.

`--database sqlite --no-aspire` removes the two assumptions and nothing else:

| | Default shape | Small-app shape |
|---|---|---|
| Projects | 13 | 12 (no AppHost) |
| Database | SQL Server in a container | one SQLite file in the API host's folder |
| Startup | `dotnet run` the AppHost | `dotnet run` each host |
| Prerequisites | .NET 10 SDK, Docker Desktop, `dotnet-ef` | .NET 10 SDK and `dotnet-ef` (the first migration is required before the first run) |
| Service discovery | Aspire resolves `web` for the UI | the UI's `Api:BaseAddress` names the API's dev URL |
| Messaging | in-process, outbox off (see below) | the same |
| Tenants | two, one of them database-per-tenant | one (`acme`) |
| Azure deploy recipe | `infra/` and a deploy workflow | none |

The two options are independent and compose with each other and with every module-shape flag, so
`--database sqlite` on its own is an Aspire solution whose one data source happens to be a file (the
AppHost declares it with `WithSqliteDataSource` and has no container to wait for), and `--no-aspire`
on its own is a two-host SQL Server solution you start yourself.

Three more options are worth a look for a small app, and all of them compose with these two:

- **`--no-tenancy`** generates a single-organization app: no tenant on any row and no tenant header on
  any request. Pass it unless you expect more than one organization to share the app.
- **`--no-spanish`** leaves out the Spanish resources and the language switcher.
- **`--no-webhooks`** ships outbound webhooks switched off.

`--sign-in`, `--broker`, `--notifications` and `--integration-tests` need SQL Server (the first three
need the AppHost too). Here `dotnet new` ignores them and prints a note saying so.

---

## The five-minute path

### 1. Scaffold

```powershell
dotnet new install MMCA.Templates
dotnet new mmca-app -n Contoso.Notes --module Notes --aggregate Note --database sqlite --no-aspire
cd Contoso.Notes
```

Add `--flat` if the aggregate owns no child collection (it also makes the edit in step 3 unnecessary);
the four module-shape flags all still apply (see the
[templates guide](common-TEMPLATES.md#shaping-the-sample-module)).

### 2. Build and test before you change anything

```powershell
dotnet build Contoso.Notes.slnx
dotnet test  --solution Contoso.Notes.slnx
```

Warning-free under all five analyzers with `TreatWarningsAsErrors`, and 342 passing domain,
application, architecture-fitness and UI component tests, with no database. That green line is what you bisect
against later.

### 3. Create the first migration, before the first run

This step is required rather than tidy-up. The scaffold ships the migrations project
(`Source/Hosting/Contoso.Notes.Migrations.Sqlite.Notes`) and its design-time factory but no
migration, because the sample one is SQL Server DDL against a different shape. The generated
`DataSources:Notes` entry names a `SqliteMigrationsAssembly`, and a SQLite source that names one is
**migrated** at startup rather than created outright, so an empty migrations assembly leaves you with
an empty file and a first request that fails on a missing table.

**First, one edit.** The child entity's key is a strongly typed identifier (`NoteCommentId`), and on
SQLite the migration tooling records that key differently from the way the running model describes it.
Unless the configuration says the key is generated, the host stops at startup with
`PendingModelChangesWarning`: "The model for context 'SqliteDbContext' has pending changes". In
`Source/Modules/Notes/Contoso.Notes.Notes.Infrastructure/Persistence/EntityConfiguration/NoteCommentConfiguration.cs`,
add the `using` at the top and the statement right after `base.Configure(builder);`:

```csharp
using Microsoft.EntityFrameworkCore;
```

```csharp
builder.Property(p => p.Id)
    .UseAutoincrement();
```

A solution scaffolded with `--flat` has no child entity and needs no edit. Then create the migration:

```powershell
dotnet ef migrations add InitialCreate `
  --project Source/Hosting/Contoso.Notes.Migrations.Sqlite.Notes `
  --startup-project Source/Hosting/Contoso.Notes.Migrations.Sqlite.Notes `
  --context SqliteDbContext
```

`--context SqliteDbContext` because there is exactly one concrete context class per engine, and it comes
from the framework: a module contributes entity configurations and has no context class of its own
([ADR-006](../adr/006-database-per-service.md)). `dotnet ef` is a global tool rather than part of the
SDK: install it with `dotnet tool install --global dotnet-ef` if the command is not found. The
design-time factory in that project opens no connection for `migrations add`, so this needs no
running database, and every later schema change is the same two steps: add the migration, restart the
host.

### 4. Run the API

```powershell
dotnet run --project Source/Hosts/Contoso.Notes.Web
```

The host listens on `https://localhost:60801` (and `http://localhost:60802`), from its own
`Properties/launchSettings.json`. On startup it applies the migrations to `notes.db` in the host's project folder,
under the generated `DatabaseInitStrategy: "Migrate"` (the strategy takes `Migrate` or `None`, and
anything else fails startup). A SQLite source is created outright by EF instead, without migrations,
only when no migrations assembly is configured for it, which is not the shape this scaffold
generates.

`GET /health`, `/health/ready` and `/alive` are live and need no header, and readiness is gated on the
SQLite connection. The API root `/` has no page.

### 5. Call it, with the tenant header

The generated app has tenancy enabled with one tenant, `acme`, and resolution is claim first then the
`X-Tenant-Id` header. It runs issuer-less, so no request carries a claim: **send the header on every
request, reads included.** (An app scaffolded with `--no-tenancy` needs no header.)

```bash
curl -k -X POST https://localhost:60801/Notes \
  -H "Content-Type: application/json" \
  -H "X-Tenant-Id: acme" \
  -d '{"title":"First note","description":"Written by curl","requesterUserId":1}'

curl -k -H "X-Tenant-Id: acme" https://localhost:60801/Notes
```

Expect 201 then 200. The row is written with its audit columns and tenant, and the API log shows
`Integration event: note 1 opened by user 1`: the `Note` aggregate's creation event, dispatched in
process.

### 6. Browse the UI

```powershell
dotnet run --project Source/Hosts/UI/Contoso.Notes.UI.Web
```

In a second terminal, with the API already up: the UI's first page render calls it. Open
`https://localhost:7300`. The Blazor host reads the API address from `Api:BaseAddress` in its own
`appsettings.json`, fixed at the API's development URL. It sends `X-Tenant-Id` on every call, looked up
from the host name in the browser's address (`BrowserHostTenants:Hosts` in
`appsettings.Development.json` maps `localhost` to `acme`), so the browser path needs no header from
you. The call goes over HTTPS, so the .NET development certificate has to be trusted on your machine
(`dotnet dev-certs https --trust`, once). Change the API's port in `launchSettings.json` and change
`Api:BaseAddress` with it.

---

## What you get anyway

Nothing in the framework is disabled by this shape. The application code is identical to the
SQL-Server-plus-Aspire output: the engine is a configuration-base choice plus a connection string,
which is what [ADR-018](../adr/018-polyglot-persistence.md) exists to make true.

- **The `Result` pattern end to end** ([ADR-013](../adr/013-result-pattern.md)): expected failures
  are values with a transport-agnostic `ErrorType`, mapped to RFC 9457 ProblemDetails at the edge and
  read back into typed errors by the UI's own client, which returns `Result` and throws nothing for a
  server answer ([ADR-094](../adr/094-client-entity-data-access.md)).
- **The CQRS decorator pipeline** ([ADR-014](../adr/014-cqrs-decorator-pipeline.md)): feature gate,
  authorization, logging, caching, validation, timeout and (for commands) transaction, in that order,
  wrapped around convention-scanned handlers, with the ordering sealed so a late registration throws
  instead of going unwrapped.
- **Soft delete with filtered unique indexes** ([ADR-005](../adr/005-soft-delete-vs-erasure.md),
  [ADR-095](../adr/095-soft-delete-unique-indexes.md)) and audit fields stamped by the context on
  every save.
- **Optimistic concurrency** ([ADR-035](../adr/035-optimistic-concurrency.md)): `GET /Notes/{id}` serves the row's
  `RowVersion` as an `ETag`, the write states it as an `If-Match` precondition, and a guarded endpoint
  answers 428 with no header, 400 with a malformed one, and 412 with a stale one.
- **Health, telemetry and resilience.** Both hosts still call `AddServiceDefaults()` and
  `MapDefaultEndpoints()`, so OpenTelemetry, `/health` + `/alive`, warm-up readiness
  ([ADR-025](../adr/025-startup-warmup-readiness.md)) and the standard HTTP resilience handler
  ([ADR-009](../adr/009-resilience-and-recovery-objectives.md)) are all present with no orchestrator
  above them. That is what makes adding an AppHost later additive.
- **The architecture fitness functions** ([ADR-015](../adr/015-architecture-fitness-functions.md)),
  including your own frozen integration-event wire contract, which the template emits already
  passing.
- **The generic entity surface** ([ADR-034](../adr/034-generic-entity-query-layer.md)): list, paged,
  lookup, by-id, CSV export, sparse fieldsets, dynamic filters, sort and pagination, inherited by
  every entity. Aggregates you add later can also take the generic write side
  ([ADR-099](../adr/099-generic-write-side-entity-commands.md)) and reuse the generic create, update
  and delete handlers, including for shapes that would otherwise need a hand-written one (a delete
  that has to load its children or refuse, through the generic delete handler's `Includes` and
  `OnDeletingAsync`; two verbs over one request shape, through `AddEntityUpdateVerb`; a response that
  is not the aggregate's DTO); the scaffolded module registers them with `AddEntityCrud` and keeps its own
  create, update and delete handlers on top.
- **Multi-tenancy, audit trail, outbound webhooks and the scheduled-job runner**, all switched on in the
  generated `appsettings.json` and all running against the one SQLite file. The UI's history page for a
  note reads the audit trail.

---

## What is deliberately off

- **The transactional outbox.** With in-process messaging (the default, since no `MessageBus:Provider`
  is configured) the outbox resolves off: events are dispatched inside the process that raised them,
  no `OutboxMessages` rows are written, and neither `OutboxProcessor` nor `OutboxCleanupService`
  starts. The host says so once at startup, naming what that costs (a failed handler is not retried,
  and a crash between the commit and the dispatch loses the event) and the setting that restores it.
  The table stays part of the model, so turning it on is a restart and never a migration
  ([ADR-100](../adr/100-outbox-opt-in-resolved-from-messaging-mode.md)).
- **A broker.** No RabbitMQ, no Azure Service Bus, and therefore no consumer-side inbox either: there
  is no redelivery to deduplicate ([ADR-021](../adr/021-consumer-inbox-idempotency.md)).
- **An Identity module.** The app runs issuer-less: it registers authentication with no scheme and the
  generated notes controller is `[AllowAnonymous]`, so nothing blocks the first call. Anything that needs
  a permission stays closed until there is an issuer, which includes the webhook subscription endpoints
  under `Admin/WebhookSubscriptions`.
- **A second tenant.** The SQL Server output demonstrates both isolation modes (shared schema and
  database per tenant); the SQLite output configures one tenant, because database per tenant needs a
  second server-backed database.
- **Redis, output caching at the edge, and a gateway.** All configuration-gated in the framework and
  unconfigured here: caching falls back to the in-memory store
  ([ADR-026](../adr/026-caching-strategy.md)).

---

## Adding a second module

`mmca-module` takes `--database sqlserver|sqlite|postgresql`, and a solution generated by `mmca-app`
adds its modules through `build/add-module.ps1`, which reads the engine off the API host's own
`appsettings.json`: the key spelling inside the top-level `ConnectionStrings` section
(`SQLServerConnectionString`, `SqliteConnectionString` or `PostgreSQLConnectionString`) is the
detection, and it is the same file
the script writes the new data source into, so the two cannot disagree. The existing
`<App>.Migrations.<Engine>.<Module>` folder is cross-checked against that reading, and a
disagreement stops the run rather than adding a project half the solution cannot compile against.
`-Database sqlserver|sqlite|postgresql` overrides both, which is the answer for a solution that has grown a
second engine.

From the solution root:

```powershell
pwsh build/add-module.ps1 -Name Tasks -Aggregate TaskItem -Flat
```

So a second module on a SQLite app is SQLite-shaped end to end: its EF configurations inherit
`EntityTypeConfigurationSqlite`, its migrations project is `<App>.Migrations.Sqlite.<Module>` over
`Microsoft.EntityFrameworkCore.Sqlite` with a `DesignTimeSqliteDbContextFactory`, and its
`DataSources` entry names its own file plus its own `SqliteMigrationsAssembly`. Each module gets its
own file rather than sharing one, which is database per module on this engine too: the framework
tables a source carries (its own `OutboxMessages` among them) stay inside it. The script creates the
module's first migration as its last step. Without `-Flat` the module has a child entity and needs the
edit from step 3 before that migration exists: pass `-SkipMigration`, make the edit in the new module's
`TaskItemCommentConfiguration.cs`, then run the `dotnet ef` command the script prints. Do it before the
next run, since the host migrates that source at startup instead of creating it. With the command above,
the two-module solution builds with 385 passing tests.

---

## Two limitations worth knowing before you start

**1. Every request needs the `X-Tenant-Id` header.** The generated app enables tenancy with
`RequireTenant: true`, so a request that names no tenant, a read as much as a write, is refused with a
**400** carrying RFC 9457 ProblemDetails titled "Tenant not resolved", whose detail names the claim and
the header to supply. Only the health endpoints and `/.well-known` are exempt. Send
`X-Tenant-Id: acme` as the quickstart above does and as the UI host already does. The header is trusted
as it arrives, so an API that callers other than the UI host can reach must not rely on it to keep
tenants apart. Removing the requirement means either giving the app a real issuer whose tokens carry a
`tenant_id` claim, or scaffolding with `--no-tenancy`. Do not just switch `Tenancy:Enabled` off: the
rows still belong to a tenant, so with none resolved a read returns nothing and a write is refused.

**2. It is a development shape, not a deployment posture.** One file, and one process writing to it.
Nothing here says a SQLite host cannot be deployed, only that this guide does not describe how, and
that the framework's deployment story ([ADR-030](../adr/030-startup-sole-migrator.md),
[ADR-093](../adr/093-container-image-posture.md)) is written for the SQL Server shape, which is also the
only one that gets the generated Azure recipe in `infra/`.

---

## When to flip each switch

Each of these is additive: the code you have written does not change, and the change is confined to
configuration or to a host project.

| Signal | Switch | What it costs |
|---|---|---|
| More than one writer process, or a real deployment target | **SQL Server**: `--database sqlserver` on a new scaffold, or swap the entity configuration bases and connection string on an existing one | A container or a server, and the migrations project's provider. The module code is unchanged: the engine is a configuration-base choice ([ADR-018](../adr/018-polyglot-persistence.md)). |
| A third process to start, or you want the dashboard, service discovery and health-based startup ordering | **Aspire**: add an AppHost project that references the two hosts, and replace the UI's fixed `Api:BaseAddress` with `WithReference` | One project. Both hosts already call `AddServiceDefaults()`, which is the half that would have been a rewrite ([ADR-098](../adr/098-aspire-orchestration-not-testing-or-dashboards.md)). |
| An event must survive a crash, or a handler failure must be retried | **The outbox**: `MessageBus:EnableOutbox=true` | A restart. Two background services and a poll loop start; the table is already in the model, so there is no migration ([ADR-100](../adr/100-outbox-opt-in-resolved-from-messaging-mode.md)). |
| A second process must consume your events | **A broker**: configure `MessageBus:Provider` | The broker itself. The outbox then resolves ON automatically and the inbox with it; explicitly disabling the outbox under a broker is refused at startup ([ADR-003](../adr/003-outbox-dual-dispatch.md), [ADR-021](../adr/021-consumer-inbox-idempotency.md)). |
| Real users, roles, or a per-user tenant claim | **An Identity module**: `--sign-in` generates one, on a new scaffold with SQL Server and the AppHost. On this shape, set `Authentication:JwtBearer:Authority` and `Jwt:Audience` to an issuer you run and switch the controller to `[Authorize]` | The module and its database, or the issuer. It also retires limitation 1 above, because the tenant then arrives as a claim ([ADR-004](../adr/004-authentication-dual-fetch.md), [ADR-020](../adr/020-permission-based-authorization.md)). |
| One module needs its own scaling, deploy cadence, or database | **Extraction**: a service host, a gateway, per-service databases and JWKS discovery | Host wiring only. Domain, Application, Shared, Infrastructure and API code do not change, which is the promise the whole shape exists to keep ([ADR-008](../adr/008-service-extraction-topology.md)). Extract on an observable constraint, not on principle. |

---

## Where to look next

- **[Getting started](common-GETTING-STARTED.md)**: the full-shape path, in six steps, with Aspire
  and SQL Server.
- **[Templates](common-TEMPLATES.md)**: every parameter of all five templates, including the two
  solution-shape options this guide is about.
- **[Building by hand](common-BUILD-BY-HAND.md)**: what the generated code does, phase by phase, and
  the route for retrofitting a solution the template cannot create.
- **[MMCA.Helpdesk](https://github.com/ivanball/MMCA.Helpdesk)**: the reference app the template is
  staged from, so what you generated is that repository under your own names.
- **The ADRs** ([index](../adr/README.md)): the reasoning behind every pattern above.
