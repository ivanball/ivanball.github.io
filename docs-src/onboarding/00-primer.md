# Primer, the concepts, stack, and conventions you need first

This chapter teaches the cross-cutting things **once**, so the per-type chapters can stay focused.
Read it before the group chapters (start with [`group-01`](group-01-result-error-handling.md)).
Everything here is either an architectural style the codebase commits to,
an external dependency (BCL/NuGet, "external Level 0"), a build/language convention, or the
architecture-evaluation lens the guide tags against. Later sections cross-reference back here.

---

## 1. The big picture

Two codebases are in scope:

- **`MMCA.Common`**: a **framework**, published as **thirty NuGet packages** (the count and list are owned by [`MMCA.Common/FACTS.md`](https://github.com/ivanball/MMCA.Common/blob/main/FACTS.md)) to nuget.org (the
  documented install path) and mirrored to GitHub Packages
  ([ADR-053](https://ivanball.github.io/docs/adr/053-dual-registry-package-publishing.html))
  (four core: `.Shared`, `.Domain`, `.Application`, `.Infrastructure`; six presentation: `.API`,
  `.Grpc`, `.UI`, `.UI.Maui`, `.UI.Web`, `.Mcp`; three AI: `.AI`, `.AI.Anthropic`, `.AI.OpenAI`; one
  sign-in: `.Passkeys`; four hosting: `.Aspire`, `.Aspire.Hosting`, `.Gateway`, `.ServiceHost`; four
  cloud adapters: `.Azure`, `.Azure.Startup`, `.Aws`, `.Gcp`; seven testing: `.Testing`,
  `.Testing.Aspire`, `.Testing.Azure`, `.Testing.E2E`, `.Testing.UI`, `.Testing.Architecture`,
  `.AI.Testing`; plus the `MMCA.Common` metapackage that bundles the six a standard host always takes,
  [ADR-101](https://ivanball.github.io/docs/adr/101-common-metapackage.html)). It is *not* a runnable app; it ships the base classes and
  infrastructure for building modular monoliths with DDD + Clean Architecture + CQRS, plus the extension points
  to extract a module into its own microservice later. The packages release **in lockstep**
  (one version tags all of them).
- **`MMCA.ADC`**: the **Atlanta Developers Conference** application, a consumer of those packages.
  It has modules (Conference, Engagement, Identity, Notification), a Blazor UI, a YARP gateway, and
  Azure infrastructure.

`MMCA.ADC` depends on `MMCA.Common`; `MMCA.Common` does not depend on any application. That is why most of the Common
framework groups (01 to 16) come first in this guide and the ADC groups (17 to 25) build on them; three more
framework groups (26 to 28) and the testing group (29) follow. A chapter is built from topic runs, and
inside a run the per-type sections mostly go in ascending dependency **Level**, starting low again at the next run.

### The layered dependency flow (Clean Architecture)

`MMCA.Common`'s own layering, enforced top-to-bottom (`MMCA.Common/AGENTS.md`):

```
API / Grpc        (presentation / transport)
     ↓
Infrastructure    (EF Core, caching, JWT, JWKS, outbox, message bus, SignalR)
     ↓
Application       (CQRS handlers, decorators, module system, IMessageBus)
     ↓
Domain            (entities, aggregates, domain events, specifications)
     ↓
Shared            (Result pattern, errors, DTOs, value objects)
```

Each layer references only layers **below** it, the **dependency rule** of Clean Architecture: source
dependencies point inward, toward the domain, and the domain depends on no persistence or web framework.
Two deliberate exceptions: **`UI`** and **`Grpc`** depend on **`Shared` only**, `UI` for Blazor
WebAssembly compatibility, `Grpc` because it is pure transport that must not couple to business
layers. The two host-support presentation packages sit above those: **`UI.Maui`** may reference
`UI` and `Shared` only, and **`UI.Web`** (the Blazor Web host bridge) references `Shared`, `UI`,
`API`, and `Aspire`, never `Domain`/`Application`/`Infrastructure` directly, which is why it disables
transitive project references and carries its own boundary check
(`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets`). The optional **AI**
packages stand apart: `MMCA.Common.AI` takes no other `MMCA.Common` reference, the two vendor
packages and `.AI.Testing` reference only `MMCA.Common.AI` (`EnforceAiLayerBoundary`, same file, bars
them from every layer above `Shared`), and no core layer references any of them (`AiDependencyIsolationTestsBase`
checks that direction for every layer except `Infrastructure`, where the rule allows a reference). The same file holds cloud SDKs inside the cloud adapter packages and `.Testing.Azure`
(`EnforceCloudVendorBoundary`, with two named exemptions for the Cosmos database engine: its EF Core
provider in `.Infrastructure` and its Aspire resource in `.Aspire.Hosting`) and the passkey library
inside `.Passkeys` (`EnforcePasskeysBoundary`).

`MMCA.ADC` repeats the same layering *per module*: each of Conference/Engagement/Identity has
`.Shared`, `.Domain`, `.Application`, `.Infrastructure`, `.API`, and `.UI` projects following the
same inward rule. Notification is smaller: it has only `.Shared`, `.Application`, and `.API`, because
its entities and persistence come from the framework.

---

## 2. Architectural styles this codebase commits to

These are the recurring ideas. Each is taught fully at its first concrete appearance in a group
chapter; here is the orientation so the vocabulary is familiar.

- **Domain-Driven Design (DDD).** The model mirrors the business. **Aggregates** (a root entity plus
  the children it owns) enforce invariants inside their boundary; references *between* aggregates are
  by ID (a few roots, such as `Session` with its `Event`, also expose a privately set navigation, used for reads). **Value objects** (Money, Address, Email) model concepts with no identity
  and are immutable. **Domain events** announce meaningful state changes. **Factory methods return
  `Result<T>`** so an invalid entity cannot be constructed. First concrete code:
  [`group-02`](group-02-domain-building-blocks.md) (`ValueObject`, `IBaseEntity<T>`) and
  [`group-04`](group-04-events-outbox.md) (`IDomainEvent`).

- **Clean Architecture.** See §1. The domain layer is free of EF/ASP.NET/serialization attributes;
  the application layer defines **ports** (interfaces) that infrastructure implements as **adapters**.

- **CQRS (Command/Query Responsibility Segregation).** Writes (**commands**, which mutate and return
  a `Result`) are separated from reads (**queries**, side-effect-free). Both flow through a
  **decorator pipeline**: commands run
  `ViewAs -> FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout -> Transactional -> handler`,
  queries run `FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout -> handler`
  (both sides validate; only the write side opens a transaction, for a command marked `ITransactional`,
  and refuses writes under a read-only view-as token). The Caching step is opt-in: it is present only in a host that calls
  `AddQueryCaching()`.
  The order is set in `AddApplicationDecorators`, which lists each pipeline outermost first; the
  framework's own decoration helper applies the list from the innermost out
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`).
  Cross-cutting concerns live in the pipeline, not in each handler. First concrete code: the
  `ICommandHandler`/`IQueryHandler` contracts and their decorators in
  [`group-05`](group-05-cqrs-pipeline.md).

- **One shared HTTP middleware pipeline ([ADR-079](https://ivanball.github.io/docs/adr/079-shared-http-middleware-pipeline.html)).** The
  HTTP-side sibling of the decorator chain: every REST/gRPC service host builds its request pipeline
  from one `UseCommonMiddlewarePipeline` call, which fixes the middleware order once (exception
  handler through controllers) with the load-bearing adjacencies commented in code (authentication
  before the rate limiter and before tenant resolution, forwarded headers before the HTTPS redirect).
  Conditional middleware registers unconditionally and reads its switch from configuration (tenant
  resolution is inert when off; the view-as guard, when off, refuses every view-as token), so hosts
  differ by configuration, not by pipeline shape. The one step a switch adds is MiniProfiler's, in a host composed with
  `AddMmcaServiceHost` (`UseMiniProfiler`, `false` in the committed settings). The pipeline is adopted by all seven ADC/Store service hosts, Helpdesk, and the template;
  the gateways and Blazor UI hosts sit deliberately outside it. First concrete code:
  [`group-12`](group-12-api-hosting-mapping.md).

- **Vertical Slice Architecture.** Within a module, a feature is a cohesive slice (command/query +
  handler + validator together in one use-case folder under its aggregate), not scattered across horizontal `Services/`,
  `Repositories/`, `Validators/` folders. The DTO mappers sit beside the slices in the aggregate's `DTOs/`
  folder, because several slices share them, and the DTOs themselves live in the module's `.Shared` project. Adding a feature means adding a slice.

- **Modular Monolith → extractable services.** Modules implement a common `IModule` contract and are
  discovered and registered in **dependency (topological) order** by a module loader. Each module can
  later run as its own service host behind a **YARP gateway** without a rewrite, because application
  code talks to abstractions (`IEventBus` for integration events, a module-owned interface for a
  synchronous call, backed by a typed gRPC client when the other module is remote) and the transport
  choice lives at the edges. (ADRs 007 "gRPC extraction", 008 "service-extraction topology".)

- **Cross-service auth without shared secrets ([ADR-004](https://ivanball.github.io/docs/adr/004-authentication-dual-fetch.html)).** Only
  the Identity service ever holds the key that signs user tokens. The moment auth crosses a service
  boundary, user tokens are signed asymmetrically (RS256 by default, or PS256 or ES384) and every
  other service validates them via
  **JWKS / OIDC discovery**: `AddForwardedJwtBearer` points the bearer middleware at an authority,
  fetches `/.well-known/openid-configuration`, and follows `jwks_uri` to the published public key.
  So a compromised non-Identity service cannot mint user tokens, and key rotation is publish-once at the
  issuer. The issuer is deliberately taken from the discovery document rather than pinned, because
  the internal service-discovery hostname differs from the public gateway origin, and both
  validators pin `ValidAlgorithms` so an attacker cannot force an algorithm swap. Downstream gRPC
  calls forward the already-validated JWT (ADR-007's `JwtForwardingClientInterceptor`). A call made
  with no user at all (a background consumer or job) is the exception: it can carry
  an HS256 service token, configured under `Grpc:ServiceToken` on both ends. This is the
  auth half of the extraction promise in the previous bullet: token validation survives the
  issuer/validator split without a rewrite.
  *Adoption note (verified by source):* the guarantee is scoped to *cross-service* auth. The
  `JwtSettings.SigningAlgorithm` switch defaults to RS256, and a single-host monolith can opt into HS256
  with a symmetric secret explicitly
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs`). MMCA.Helpdesk (the
  monolith seed) issues and validates its own tokens in one host: HS256 under its local AppHost, RS256
  in a deployment. ADC's Conference, Engagement, and Notification services all validate through
  discovery: locally through the gateway's route, in Azure from Identity's internal address. First
  concrete code: [`group-08`](group-08-auth.md).

- **Write-once UI, render everywhere (Blazor + .NET MAUI Hybrid).** A UI page is authored **once** as
  a Razor component in a per-module **Razor Class Library** (`MMCA.ADC.{Module}.UI`, e.g.
  `Conference.UI`'s `EventList.razor`/`EventDetail.razor`). Both the **web** host
  (`MMCA.ADC.UI.Web` / `.Web.Client`, Blazor Server + WebAssembly) and the **.NET MAUI** host
  (`MMCA.ADC.UI`) `ProjectReference` the *same* UI libraries, so one page renders across **Web,
  Android, iOS, macOS, and Windows** with no per-platform reimplementation. MAUI hosts the shared
  components in a `BlazorWebView` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MainPage.xaml`, wired by
  `AddMauiBlazorWebView()` in `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`). What stays
  platform-specific is small: the entry points (`App`/`AppDelegate`/`MainApplication`, `MauiProgram`)
  and a few device pieces such as the Android home-screen widget and the native sign-in callback. The
  native device capabilities themselves ship in `MMCA.Common.UI.Maui`. First concrete code: the MAUI
  bootstraps and host shells in [`group-25`](group-25-adc-host-composition.md); the supported
  platforms are the MAUI host's own `TargetFrameworks`
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MMCA.ADC.UI.csproj`), and the browser engines the E2E
  suite covers (chromium, firefox, webkit) are listed in `MMCA.ADC/AGENTS.md`.

- **Event-driven integration + the Outbox pattern.** When an aggregate changes, its domain events are
  serialized into `OutboxMessage` rows **in the same transaction** as the data. After the commit, local
  events are dispatched in-process, and a background processor publishes the integration events and
  retries any local event whose dispatch did not finish, so delivery is at-least-once. This avoids the "save then publish and hope" dual-write bug.
  The outbox is on by default when a broker is configured and off for the `InProcess` provider, and a
  local event that nothing in the host handles gets no row
  ([ADR-100](https://ivanball.github.io/docs/adr/100-outbox-opt-in-resolved-from-messaging-mode.html)).
  ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html) "outbox dual-dispatch".)

- **Database-per-service.** Each module/service owns its own SQL database and its own outbox table;
  there is one sealed context class per engine (`SQLServerDbContext`, `PostgreSQLDbContext`,
  `SqliteDbContext`, `CosmosDbContext`) but **one instance per database**. Cross-source
  relationships auto-degrade (the FK is dropped, navigation flows through batch loaders), and the
  outbox is the cross-source consistency mechanism. ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html).)

- **Engine-agnostic entities, the storage provider is a one-token choice ([ADR-018](https://ivanball.github.io/docs/adr/018-polyglot-persistence.html)).** A
  domain entity carries *no* persistence-engine choice; it is a plain class. What decides whether it
  is stored in **SQL Server, PostgreSQL, Cosmos DB, or SQLite** is a single `[UseDataSource(<engine>)]` attribute on
  its `{Entity}Configuration` class (under `Persistence/EntityConfiguration/` in the module's
  Infrastructure project), carried for you by
  one of four thin **engine shim** base classes (`EntityTypeConfigurationSQLServer<TEntity, TId>`,
  `...PostgreSQL<...>`, `...Cosmos<...>`, `...Sqlite<...>`). All four derive from a single engine-aware
  `EntityTypeConfiguration<TEntity, TId>` base (which reads the attribute and applies the matching
  table/container/schema/key conventions) over `EntityTypeConfigurationBase<TEntity, TId>`,
  [`group-07`](group-07-persistence-ef-core.md). So **swapping just that base (or attribute) re-points the
  same entity to a different engine** with no change to the domain or application layer. The
  configuration body stays the same unless it holds hand-written SQL: an index filter in SQL Server
  brackets, or a `HasSoftDeleteFilter()` call left on its SQL Server default, must be changed for
  PostgreSQL. Cosmos has limits of its own. It generates no keys, so an entity marked
  `[IdValueGenerated]` fails the Cosmos model build and must assign its own id first. It also has no outbox
  table, so events raised by an aggregate stored there are dispatched in-process only: nothing retries them, and
  an integration event raised that way does not reach a broker. A host that configures no connection for the
  declared engine stores the entity in an engine it does configure. The engine is
  resolved up front by the `EntityDataSourceRegistry`, the
  right `DbContext` is built per data source, cross-source relationships auto-degrade, and a cross-source
  filter goes through `CrossSourceSpecification` (so even a "published-event" predicate stays
  translatable). First concrete code: the configuration hierarchy in
  [`group-07`](group-07-persistence-ef-core.md); this is the per-entity half of database-per-service
  ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)) plus the polyglot story ([ADR-018](https://ivanball.github.io/docs/adr/018-polyglot-persistence.html), with PostgreSQL as the fourth engine in [ADR-113](https://ivanball.github.io/docs/adr/113-postgresql-as-a-first-class-engine.html)).
  *Adoption note (verified by source):* this is a real, **tested** capability that ADC does not use.
  **Every entity configuration in ADC derives from the `...SQLServer` base**, over four databases
  (`ADC_Identity`, `ADC_Conference`, `ADC_Engagement`, and `ADC_Notification`, declared in
  `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`). The framework carries the rest of the
  polyglot machinery (unified base, cross-source spec + fitness rule, Cosmos-index skip, SQLite
  `EnsureCreated`, Cosmos/SQLite Aspire helpers, portability tests). Treat Cosmos and SQLite as
  supported, tested extension points; the [coverage audit](99-coverage-audit.md) lists them.

- **The Result pattern.** Expected error paths use a `Result`/`Result<T>` return value carrying
  `Error`s, **not** exceptions. This is the single most pervasive idiom in the codebase, taught in
  full in [`group-01`](group-01-result-error-handling.md) (`ErrorType`, `Error`, `Result`).

- **Soft-delete + audit fields.** Deleting a business entity sets an `IsDeleted` flag, and EF global
  query filters exclude the row from then on; the row itself stays. Rows that are bookkeeping, not
  business records (outbox and inbox rows, expired refresh sessions), are removed for real by cleanup
  jobs. `CreatedOn/By` and `LastModifiedOn/By` are stamped centrally during
  `SaveChangesAsync` by the `AuditSaveChangesInterceptor`. For genuine erasure (GDPR/CCPA) there is a separate anonymize path. ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html).)
  [ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html) extends the same idea to
  an opt-in field-level **audit trail**: its own `SaveChangesInterceptor`, registered last so it
  diffs freshly stamped values
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs`), writes `AuditTrailEntries` (one row per changed property of an update, one summary row for an
  insert or a hard delete) in the same transaction as
  the data, with `[Pii]` values captured redacted (opt-in twice: the host calls `AddAuditTrail` and sets
  `AuditTrail:Enabled`, and each audited entity carries the `IAuditedEntity` marker; retention is an ADR-074 scheduled purge).

- **Multi-tenancy as a persistence-layer commitment ([ADR-073](https://ivanball.github.io/docs/adr/073-multi-tenancy-model.html)).**
  Tenancy is not per-handler filtering: a second **named** EF query filter, `"Tenant"`, composes by
  AND with the `"SoftDelete"` filter and embeds the executing tenant as a SQL parameter, so one
  cached model per source serves every tenant (a scope with no tenant sees no tenant-owned rows; seeing all of them takes an explicit
  `SetAllTenants()`). `TenantResolutionMiddleware` sets `ITenantContext` from the signed token claim
  (a request header only where the host opts in), a dedicated
  `SaveChangesInterceptor` stamps saves and refuses cross-tenant ones (`ExecuteUpdate` and
  `ExecuteDelete` do not pass through it), the outbox drains the shared
  database plus each tenant-owned one, the caching decorators prefix keys with the tenant, and DB-per-tenant is
  a per-tenant connection-string override under the same `DataSourceKey`.
  *Adoption note (verified by source):* like the polyglot machinery above, this is a real, tested
  capability with one reference adopter: **MMCA.Helpdesk** runs it end to end, while **ADC and Store
  stay single-tenant** (the filter is inert without opt-in). First concrete code:
  [`group-07`](group-07-persistence-ef-core.md) (filters, interceptor) and
  [`group-12`](group-12-api-hosting-mapping.md) (resolution middleware).

- **Primitive identifier type aliases ([ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html)).** Each entity's ID type is a per-module
  `global using XIdentifierType = int;` (or `= System.Guid;`) alias, linked into every project via
  `Directory.Build.props`. Code says `EventIdentifierType`, not bare `int`, so the ID type can change
  in one place: ADC's `SpeakerIdentifierType` and `SessionAssetIdentifierType` are `System.Guid`
  beside seventeen `int` siblings in the same file (`MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`, in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/`).
  These are **aliases, not wrapper structs**: the alias is erased at compile time, so it buys
  readability and one-place change, not compile-time protection against passing the wrong same-typed
  ID. An entity that needs that protection can opt into a wrapper type ([ADR-115](https://ivanball.github.io/docs/adr/115-strongly-typed-identifiers-opt-in.html)). (The identifier-alias mechanism is covered with the entity contracts in
  [`group-02`](group-02-domain-building-blocks.md).)

### The decision records (ADRs) this guide tags

The *why* behind these patterns lives in the accepted ADRs (the Website repo's
`docs-src/adr/README.md` owns the count and range), version-controlled in
`Website/docs-src/adr/` and published at <https://ivanball.github.io/docs/adr/> (its `README.md` is the
canonical index with one-line summaries). Group chapters tag the relevant one inline (e.g. "[ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)");
the full set, for orientation:

| ADR | Decision (one line) | First/most relevant chapter |
|-----|---------------------|------------------------------|
| 001 | Manual DTO mapping (Mapperly), not reflection-based AutoMapper | [g12](group-12-api-hosting-mapping.md) |
| 002 | `INavigationPopulator<T>` for cross-container/cross-source eager loading | [g11](group-11-navigation-populators.md) |
| 003 | Outbox + in-process dispatch + background processor (at-least-once); [ADR-100](https://ivanball.github.io/docs/adr/100-outbox-opt-in-resolved-from-messaging-mode.html) resolves the outbox from the messaging mode (`MessageBus:EnableOutbox` is `bool?`, unset means enabled iff the provider is not `InProcess`) | [g04](group-04-events-outbox.md) |
| 004 | Cross-service token validation through OIDC discovery and JWKS: user tokens are signed asymmetrically (RS256 by default, or PS256 or ES384) and only the issuer holds the private key; HS256 with a shared key is an option for a single-host app only | [g08](group-08-auth.md) |
| 005 | Soft-delete for lifecycle; `IAnonymizable` + outbox purge for GDPR/CCPA erasure | [g02](group-02-domain-building-blocks.md)/[g24](group-24-identity-module.md) |
| 006 | Database-per-service: each owns its DB + outbox; one sealed context class per engine (`SQLServerDbContext`, `PostgreSQLDbContext`, `SqliteDbContext`, `CosmosDbContext`), one instance per DB | [g07](group-07-persistence-ef-core.md) |
| 007 | `*.Contracts` + typed gRPC clients + `Result`-over-the-wire for synchronous inter-service calls | [g13](group-13-grpc-contracts.md) |
| 008 | One service host per module behind a YARP gateway; transport at the edge keeps extraction reversible | [g16](group-16-aspire-orchestration.md)/[g25](group-25-adc-host-composition.md) |
| 009 | Standard resilience handler on outbound service clients (a few clients are deliberate exceptions, such as the webhook sender, the gateway's proxy and health-probe clients, and the web UI host's `APIClient`); declared RTO/RPO + drilled restore | [g13](group-13-grpc-contracts.md)/[devops-runbooks](devops-runbooks.md) |
| 010 | Every integration event carries a `SchemaVersion`; breaking changes use a new type + upcaster | [g04](group-04-events-outbox.md) |
| 011 | ~~en-US-only i18n is a deliberate non-goal~~ **superseded by [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)** (multi-locale en-US + es) | [g15](group-15-common-ui-framework.md) |
| 012 | gRPC host transport: both consumers default to `Http2`-only h2c (Profile A); two hosts (ADC Notification for its WebSockets, Store Sales for REST and the Stripe webhook over HTTP/1.1) run a mixed profile instead, an `Http1AndHttp2` default endpoint with a dedicated `Http2` gRPC endpoint beside it | [g16](group-16-aspire-orchestration.md)/[g20](group-20-conference-api-grpc.md) |
| 013 | Expected failures are `Result`/`ErrorType` values; only the edge maps to HTTP/gRPC | [g01](group-01-result-error-handling.md) |
| 014 | CQRS decorator chain: ViewAs -> FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout -> Transactional -> Handler (queries: the same without ViewAs and Transactional); Caching joins only in a host that calls `AddQueryCaching()` | [g05](group-05-cqrs-pipeline.md) |
| 015 | Architecture fitness functions: compile-time layer guard + shared architecture rule library | [g29](group-29-testing-infrastructure.md) |
| 016 | Lockstep versioning of every package (one tag, one version, no phased rollout); its MassTransit v8 pin is superseded by [ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html), which bans MassTransit outright | [devops-cicd](devops-cicd.md) |
| 017 | `[Idempotent]` action filter dedups client retries via an `Idempotency-Key` header (24h replay) | [g12](group-12-api-hosting-mapping.md) |
| 018 | Polyglot persistence: four engines (SQL Server / PostgreSQL / Cosmos / SQLite) behind one entity model, engine via `[UseDataSource]` | [g07](group-07-persistence-ef-core.md)/[g03](group-03-querying-specifications.md) |
| 019 | Layered rate limiting: an always-on global limiter meters authenticated callers per user and anonymous callers per client address (300 requests a minute each by default), with infrastructure and gRPC traffic exempt; ADC and Store services switch the anonymous window off because their gateway meters visitors (088); named policies such as `auth-ip`, output caching and login protection cover the other layers | [g08](group-08-auth.md)/[g12](group-12-api-hosting-mapping.md) |
| 020 | Permission-based authorization: `[HasPermission(...)]` over an `IPermissionRegistry`, opt-in atop RBAC | [g08](group-08-auth.md) |
| 021 | Consumer-side inbox idempotency: `EfInboxStore` dedups broker redeliveries by `MessageId` and consumer, so a redelivery skips every handler already recorded for the message (a crash before the record re-runs that handler, so handlers stay idempotent); on by default for a broker transport | [g04](group-04-events-outbox.md) |
| 022 | Browser session-cookie auth: HttpOnly cookies + a non-validating SSR scheme so `[Authorize]` passes on prerender | [g08](group-08-auth.md) |
| 023 | Security-response headers + pluggable CSP (`ICspPolicyProvider`); the baseline CSP sets `script-src` and `style-src` at exactly the strength Blazor and MudBlazor need, and the ADC and Store UI hosts register the shared `BlazorCspPolicyProvider` | [g16](group-16-aspire-orchestration.md)/[g25](group-25-adc-host-composition.md) |
| 024 | Two-channel notifications: a durable `UserNotification` inbox **and** a transient SignalR push, which goes through `IPushNotificationSender` | [g10](group-10-notifications.md) |
| 025 | Startup warm-up + readiness gating: a `ready`-tagged health check over `WarmupReadinessGate` holds `/health/ready` until `WarmupHostedService` has run every warm-up task (a task that fails or times out does not keep it closed) | [g16](group-16-aspire-orchestration.md) |
| 026 | Two-tier caching: a swappable `ICacheService` substrate (Memory/Redis) + an HTTP output-cache edge tier | [g09](group-09-caching.md)/[g12](group-12-api-hosting-mapping.md) |
| 027 | Multi-locale i18n (supersedes 011): en-US + es via `.resx`/`IStringLocalizer`; backend errors localized at the edge by `Error.Code` | [g12](group-12-api-hosting-mapping.md)/[g15](group-15-common-ui-framework.md) |
| 028 | Day/Dark theme: `ThemeService` holds the choice and persists it to a cookie and localStorage, `ThemeToggle` also saves it to a signed-in user's `PreferredTheme`, and the shared `MmcaThemeProviders` component binds it to `MudThemeProvider`'s `IsDarkMode` | [g15](group-15-common-ui-framework.md) |
| 029 | Auth brute-force protection: `ILoginProtectionService` throttles the anonymous surface with an account lockout in two scopes (5 failures from one client network, 50 across all networks) plus a per-IP registration cap | [g08](group-08-auth.md) |
| 030 | Startup sole-migrator: each service self-applies its EF migrations at boot (`DatabaseInitStrategy=Migrate`), no `sqlcmd` backstop | [g07](group-07-persistence-ef-core.md)/[g12](group-12-api-hosting-mapping.md) |
| 031 | Feature-flag management: `[FeatureGate]` (404) + the `IFeatureGated` decorator for one config-driven flag name | [g12](group-12-api-hosting-mapping.md)/[g05](group-05-cqrs-pipeline.md) |
| 032 | ~~Password hashing: PBKDF2-HMAC-SHA512 (600k iters) with by-salt-length migration of legacy records~~ **superseded by [ADR-102](https://ivanball.github.io/docs/adr/102-pbkdf2-only-password-hashing.html)** (PBKDF2-only, the legacy branch deleted), itself superseded by [ADR-133](https://ivanball.github.io/docs/adr/133-versioned-password-hash-work-factor.html) | [g08](group-08-auth.md) |
| 033 | Resource-ownership authorization: `OwnerOrAdminFilter`/`OwnershipHelper` row-scope a single resource beside RBAC | [g08](group-08-auth.md) |
| 034 | Generic entity controllers + dynamic query contract (`EntityControllerBase`; `fields`/filter/sort/paging); the write side (generic create/update/delete, `CrudEntityControllerBase`) is completed by [ADR-099](https://ivanball.github.io/docs/adr/099-generic-write-side-entity-commands.html) | [g12](group-12-api-hosting-mapping.md)/[g03](group-03-querying-specifications.md) |
| 035 | Optimistic concurrency over HTTP preconditions: an `IConcurrencyAware` read DTO carries the `RowVersion` and the GET emits it as a weak `ETag`; a `[SupportsIfMatch]` write must echo it in `If-Match` (no precondition is 428, a stale token is 412 Precondition Failed) | [g07](group-07-persistence-ef-core.md)/[g12](group-12-api-hosting-mapping.md) |
| 036 | External OAuth login (Google/GitHub/Apple): `OAuthControllerBase` swaps a single-use 2-minute code for the local JWT pair (tokens never ride the redirect URL) | [g08](group-08-auth.md)/[g12](group-12-api-hosting-mapping.md) |
| 037 | Field-level encryption at rest: `EncryptedStringConverter` (AES-256-GCM), shipped + tested but **unadopted** (no ADC or Store entity configuration wires it) | [g07](group-07-persistence-ef-core.md) |
| 038 | Supply-chain provenance: SBOM release gate + committed lock files + transitive vuln audit + `packageSourceMapping` | [devops-cicd](devops-cicd.md) |
| 039 | Live channel push: hub `JoinChannel`/`LeaveChannel` groups + `ILiveChannelPublisher` publish ephemeral events over the one notification WebSocket | [g10](group-10-notifications.md)/[g15](group-15-common-ui-framework.md)/[g23](group-23-engagement-live-layer.md) |
| 040 | Authenticated output caching for public reads: `PublicEndpointOutputCachePolicy` stops a Bearer header from bypassing the output cache on `[AllowAnonymous]`, user-independent GETs | [g12](group-12-api-hosting-mapping.md) |
| 041 | Observability strategy: shared OTel baseline + CQRS RED histograms + outbox dead-letter counter + correlation middleware, with head-sampling and poll-span-filter cost knobs | [g16](group-16-aspire-orchestration.md)/[devops-aspire](devops-aspire.md) |
| 042 | Device capability abstraction (MAUI Blazor Hybrid): per-capability contracts + TryAdd null/browser fallbacks + MAUI-native overrides, `IDeepLinkDispatcher`; `MMCA.Common.UI.Maui` is the one MAUI-TFM package, built outside the main solution | [g26](group-26-device-capability-layer.md) |
| 043 | Mobile deep links + app association + native OAuth callback: allow-listed custom-scheme redirect of the single-use code; `assetlinks.json`/AASA served by the UI.Web host | [g12](group-12-api-hosting-mapping.md)/[g26](group-26-device-capability-layer.md) |
| 044 | Native push delivery (third channel, amends 024): `INativePushSender`/`IPushDeviceRegistrar` (Null defaults; adapters for Azure Notification Hubs, Amazon SNS and Firebase Cloud Messaging) reach backgrounded/killed apps; non-fatal after the inbox+SignalR legs | [g10](group-10-notifications.md)/[g07](group-07-persistence-ef-core.md)/[g28](group-28-common-cloud-provider-adapters.md) |
| 045 | Managed file storage + avatars: the framework's `IFileStorageService` (Null default; Azure Blob, Amazon S3 and Google Cloud Storage adapters) + ADC Identity's own `IImageProcessor` (crop, strip metadata, re-encode); 2 MB in, 256x256 JPEG out, `[Pii]` URL nulled on anonymize | [g07](group-07-persistence-ef-core.md)/[g24](group-24-identity-module.md) |
| 046 | HTTP API versioning: one `AddCommonApiVersioning` (header `api-version`, default 1.0); `ServiceInfoControllerBase` v1.0-deprecated + v2.0 exemplar, asserted by a shared integration contract test in ADC and Store | [g12](group-12-api-hosting-mapping.md)/[g20](group-20-conference-api-grpc.md) |
| 047 | Soft-deleted-user session revocation: `SoftDeletedUserMiddleware` 401s an authenticated caller whose account was deleted or locked, via a marker in the shared cache read on every host, with an uncached `ISoftDeletedUserValidator` query (deletion only) as the fallback on the Identity host, bounding the stateless-JWT revocation window | [g12](group-12-api-hosting-mapping.md) |
| 048 | Primitive identifier type aliases: entity IDs are primitives behind per-module `global using {Entity}IdentifierType`, chosen over strongly-typed ID structs (readability + zero EF/serializer friction) | [g02](group-02-domain-building-blocks.md)/[g14](group-14-module-system-composition.md) |
| 049 | Library-scoped `ConfigureAwait(false)` policy: packaged non-UI framework code is build-gated (CA2007 warning for `Source/**` in Common's `.editorconfig` delta, UI packages excluded); protects the MAUI head and any non-ASP.NET consumer from context-capture deadlocks | [devops-cicd](devops-cicd.md) |
| 050 | ~~JWT + single rotating refresh token: a short-lived stateless access token plus one server-stored opaque refresh token per user that rotates on every use (mismatch/expiry revokes + 401); the sliding expiry re-stamps on rotation, and single-token-per-user signs other devices out~~ **superseded by [ADR-097](https://ivanball.github.io/docs/adr/097-multi-device-refresh-sessions.html)** (rotation, reuse detection and sliding expiry survive over per-device rows hashed at rest) | [g08](group-08-auth.md) |
| 051 | Client-side auth token lifecycle across render modes: one `ITokenRefresher` with two head strategies (browser heads refresh through the same-origin proxy per ADR-022; MAUI refreshes directly and persists the rotated pair in OS SecureStorage) | [g15](group-15-common-ui-framework.md)/[g25](group-25-adc-host-composition.md) |
| 052 | ~~Background job execution: work outliving a request runs as a bounded `Channel<T>` plus a `SingleReader` hosted drain, never an untracked `Task` from a controller, so the host can cancel and await it on shutdown; full mode encodes what the work is worth (`DropOldest` vs `Wait`)~~ **superseded by [ADR-121](https://ivanball.github.io/docs/adr/121-ephemeral-in-process-work-queue.html)** | [g23](group-23-engagement-live-layer.md) |
| 053 | Dual-registry package publishing: one tag pushes the same nupkgs to nuget.org (the documented install path, authenticated keylessly through GitHub OIDC trusted publishing rather than a stored API key) and GitHub Packages (the mirror, pushed with a repository token) | [devops-cicd](devops-cicd.md) |
| 054 | Saga compensation + reconciliation backstop: each workflow step raises a domain event and its compensating action runs in its own handler and DI scope, committing after the originating transaction; idempotency is a persisted aggregate marker committed in the same transaction as the compensating writes | [g04](group-04-events-outbox.md) |
| 055 | Repository + Specification contract: the read side is ISP-split into `IEntityReader` (id lookups) and `IEntityQuerier` (collections, projections, counts), and a fitness rule fails the build when module Application code reads the raw `IQueryable` property `TableNoTracking` outside a per-repo allowlist | [g03](group-03-querying-specifications.md)/[g07](group-07-persistence-ef-core.md) |
| 056 | One render mode for the routable tree, chosen at the root on the `Routes` component: `InteractiveAuto` with prerendering left on in ADC and Store (Helpdesk runs `InteractiveServer`, and the shared `/Error` page opts out and renders statically). The double fetch that prerendering causes is removed in the pages, not by weakening the mode: ADC's public detail pages carry their data across with `[PersistentState]`, and `DataGridListPageBase` fetches only after the first interactive render | [g15](group-15-common-ui-framework.md)/[g21](group-21-conference-ui.md) |
| 057 | Expand/contract schema evolution enforced in CI (ADC and Store): adding nullable columns, tables and indexes is safe in any release, while a migration added by a PR whose `Up()` drops one, or renames a column or table, fails the merge check unless it carries an `EXPAND-CONTRACT-OVERRIDE` marker, because production rollback is revision-only and never un-migrates | [devops-cicd](devops-cicd.md)/[g07](group-07-persistence-ef-core.md) |
| 058 | Runtime conformance suites shipped in `MMCA.Common.Testing`: abstract behavioral bases (problem details, OpenAPI, `/ServiceInfo` versioning, security headers, graceful shutdown, decorator order, middleware order, tenant resolution, gateway hardening and others) that a host subclasses; most run against a really booted host, while the order and tenancy ones check the composed pipeline or settings, picking up where ADR-015's structural fitness tests stop | [g29](group-29-testing-infrastructure.md) |
| 059 | `IModule` is the one composition contract (four members, two defaulted): reflection discovery over the assemblies the host names explicitly (never an AppDomain scan) and Kahn topological registration order; a disabled module registers nothing, so any contract of it that another module resolves is the host's to register (for example a remote client) | [g14](group-14-module-system-composition.md) |
| 060 | Performance-regression gate: a `performance-smoke` job runs the BenchmarkDotNet suite on every code PR and verifies it against a committed `perf-baseline.json` of absolute allocation ceilings plus benchmark-to-benchmark ratio floors; no absolute wall-clock threshold, since a shared runner cannot deliver one | [devops-cicd](devops-cicd.md) |
| 061 | Runtime secrets live in Azure Key Vault and reach each Container App as a `keyVaultUrl` reference resolved by a user-assigned managed identity (one shared identity by default, one per app in production in both apps), consumed through `secretRef` with no inline values (with the shared identity the hosts also read the vault directly as a configuration source; with per-app identities that source is off); SQL managed-identity auth sits behind `useManagedIdentitySql`, false in the templates and on in production in both apps | [devops-iac](devops-iac.md) |
| 062 | SLO alerting as code: `sloAlertSpecs` in each consumer's Bicep materializes KQL scheduled query rules (401/499 and hub traffic excluded) on one action group, and a framework test base pairs every alert in that array with a severity-correct `OPERATIONS.md` triage section, failing the build in either direction | [devops-iac](devops-iac.md)/[g29](group-29-testing-infrastructure.md) |
| 063 | WCAG 2.1 AA as a shipped test contract: `AxeOptions.Wcag21Aa` pins the four WCAG tag sets and excludes axe's advisory rules, a violation throws instead of reporting, and the scan is a cross-browser required merge check in Common plus a chromium deploy gate in both apps | [g29](group-29-testing-infrastructure.md)/[devops-cicd](devops-cicd.md) |
| 064 | Deploy preconditions as proof of recency: one `freshness` job in `deploy.needs` runs the `dr-freshness`, `load-freshness`, `cross-service-freshness` and `cross-browser-freshness` checks and fails when the newest successful DR drill (8 days), k6 load run (35), broker round-trip (5) or per-engine firefox/webkit E2E leg (10) is older than its window; no successful run at all fails too | [devops-cicd](devops-cicd.md) |
| 065 | Scaffolding templates derived from the reference app: the `dotnet new` pack `MMCA.Templates` (`mmca-app`/`mmca-module`/`mmca-command`/`mmca-query`/`mmca-page`) is staged at pack time from the MMCA.Helpdesk tree itself (no second copy to drift); generated apps ship `build/add-module.ps1`, which performs the seven steps the module template can only print, the first migration included; a `template-smoke` CI job builds a generated app package-mode and sweeps for residual `Helpdesk`/`Ticket` tokens | [g14](group-14-module-system-composition.md)/[devops-cicd](devops-cicd.md) |
| 066 | Broker transport selection + dev/prod parity: one `IMessageBus` behind the `MessageBus:Provider` name (`InProcess` is the default when no provider is set, `RabbitMq` is wired by the AppHost's `WithBroker` locally, `AzureServiceBus` is injected by both apps' Bicep in production; `PostgreSql` is also built in, while `AzureServiceBus` and `AmazonSqs` ship as adapters), one shared retry and redelivery policy for every transport, and a Service Bus emulator test tier proving the production binding | [g14](group-14-module-system-composition.md)/[g28](group-28-common-cloud-provider-adapters.md)/[g16](group-16-aspire-orchestration.md) |
| 067 | Shared Blazor shell + `IUIModule` composition: the framework package ships the router, layout, nav menu and routable shell pages; each module contributes `NavItems`, an `Assembly` for `AdditionalAssemblies` route discovery, and app-bar/layout extension points, read at runtime by `Routes.razor` (assemblies), `NavMenu` and `MainLayout` (the UI-layer counterpart of ADR-059's `IModule`; Helpdesk keeps its own shell) | [g15](group-15-common-ui-framework.md)/[g25](group-25-adc-host-composition.md) |
| 068 | Value objects as validated domain primitives: four sealed `record` types (`Email`, `Money`, `Currency`, `Address`) over an abstract `ValueObject` base, each a private constructor plus a `Result`-returning static factory (`Create`, whose `Result` return type a fitness test enforces, or `FromCode` for `Currency`), mapped via `OwnsMoney`, `OwnsAddress` or value converters (no schema change); the deliberate opposite of ADR-048's identifier aliases (identifiers cross boundaries, domain values carry invariants) | [g02](group-02-domain-building-blocks.md) |
| 069 | Shared DataProtection key ring for scaled-out hosts: `AddAzureDataProtection` persists the key ring to one Azure blob so cookies and antiforgery tokens minted by one replica decrypt on another; Key Vault at-rest encryption is a deliberately independent second gate, and absent config is a full no-op (adopted by both ADC and Store; the AWS and Google Cloud packages carry the same call for their stores) | [g28](group-28-common-cloud-provider-adapters.md)/[g08](group-08-auth.md) |
| 070 | Fail-fast configuration contract: a settings section binds through `AddOptions().Bind().ValidateDataAnnotations().ValidateOnStart()` so a misconfigured host refuses to boot instead of failing at first use; consumers read the bound value through `IOptions<T>` of the concrete settings class, with no separate facade type to keep in sync (a few single values, such as `Cors:AllowedOrigins`, are read directly) | [g12](group-12-api-hosting-mapping.md)/[g14](group-14-module-system-composition.md) |
| 071 | Barcode scanning + QR display, split by what each depends on: `QrCodeImage` is a plain shared component (QRCoder PNG as a data URI, no device needed), while camera reads go through `IBarcodeScannerService`, an ADR-042 capability (never throws, `null` = cancelled/denied/unsupported) with a TryAdd null fallback and a ZXing.Net.MAUI implementation, opt-in per head | [g26](group-26-device-capability-layer.md)/[g15](group-15-common-ui-framework.md) |
| 072 | QR badge check-in + points gamification (ADC): the badge QR carries an opaque server-verified `Guid` (revocable by one `Regenerate()`), one `CheckIn` aggregate with Event/Session/Sponsor scopes behind filtered unique indexes, and an append-only points ledger whose unique `(UserId, ActivityType, SubjectKey)` index is both the redelivery-idempotency guard and the anti-farming rule | [g22](group-22-engagement-module.md)/[g17](group-17-conference-domain.md) |
| 073 | Multi-tenancy (shared-schema + DB-per-tenant): a second named EF query filter `"Tenant"` composes by AND with `"SoftDelete"`; `TenantResolutionMiddleware` sets `ITenantContext` from the token claim (a header only by opt-in), a scope with no tenant sees no tenant rows, a dedicated interceptor stamps writes and refuses cross-tenant ones, and DB-per-tenant is a per-tenant connection-string override (Helpdesk is the reference adopter) | [g07](group-07-persistence-ef-core.md)/[g12](group-12-api-hosting-mapping.md) |
| 074 | Recurring job scheduler: durable multi-replica-safe cron built on the outbox claim-lease idiom (not Hangfire/Quartz); `IScheduledJob` resolved scoped per execution, a `ScheduledJobEntry` store on the Default source, Cronos parsing, smart-wait runner via `TimeProvider`; missed schedules run once then advance | [g05](group-05-cqrs-pipeline.md)/[g14](group-14-module-system-composition.md) |
| 075 | Audit trail: an optional `SaveChangesInterceptor`, registered last so it diffs freshly stamped values, writes `AuditTrailEntries` (one per changed property of an update, one summary for an insert or a delete) in the **same transaction** as the data; opt-in per host (`AddAuditTrail` plus `AuditTrail:Enabled`, off by default) and per entity (`IAuditedEntity`), `[Pii]` values captured redacted, retention via an ADR-074 scheduled purge | [g07](group-07-persistence-ef-core.md) |
| 076 | Data-subject export (DSAR) contract: `ExportUserDataHandlerBase` mirrors the delete handler's ownership gate, fans out to registered `IUserDataExportSection`s, and assembles a versioned JSON export; per-section failure degrades to `Available = false` rather than failing the request, because a DSAR is a legal deadline | [g14](group-14-module-system-composition.md)/[g24](group-24-identity-module.md)/[g12](group-12-api-hosting-mapping.md) |
| 077 | HybridCache substrate (amends 026): `AddCommonHybridCache` swaps `ICacheService` to L1 in-process + L2 distributed under a **disjoint `{prefix}hc:{key}` keyspace**, making the two-serialization-formats-in-one-keyspace failure impossible rather than unlikely; atomic counters stay out of the cache, in their own `ICounterStore` | [g09](group-09-caching.md) |
| 078 | CSV export as a dedicated `[HttpGet("export")]` endpoint on `EntityControllerBase`, not content negotiation (the output cache does not vary by `Accept`); page-loops the capped query pipeline and streams up to `MaxExportRows`, announcing the ceiling in an `X-Export-Row-Limit` header and marking truncation with a trailing `# export truncated at N rows` comment row; RFC 4180 writer in-house | [g12](group-12-api-hosting-mapping.md)/[g03](group-03-querying-specifications.md) |
| 079 | Shared HTTP middleware pipeline: `UseCommonMiddlewarePipeline` gives every REST/gRPC host one default middleware order (exception handler through controllers) that a host can adjust through `MiddlewarePipelineBuilder`, whose `Build()` throws when a load-bearing ordering is broken; conditional middleware registers unconditionally and stays inert by config (the ADR-014 decorator-order sibling, for the HTTP side) | [g12](group-12-api-hosting-mapping.md) |
| 080 | Rollout + automatic revision rollback: both consumer deploys end in a post-deploy smoke gate asserting expected status codes; on failure each container app whose newest revision is not live goes back to its last active healthy revision (`az containerapp revision copy`), and an app whose newest revision is live is left alone; rollback is revision-only by construction, schema is never reverted (ADR-030/057) | [devops-cicd](devops-cicd.md) |
| 081 | Cost baseline as a deploy gate: a read-only `cost-guard` workflow in `deploy.needs` asserts the production footprint still matches its baseline (replica caps + accepted SQL tiers), so an un-reverted manual surge blocks the next deploy; it never mutates anything | [devops-cicd](devops-cicd.md)/[devops-iac](devops-iac.md) |
| 082 | Two-tier cross-origin posture: service hosts get a named allow-list CORS policy from one `AddCommonCors` (origins from config, empty by default), selected inside the shared pipeline; the gateways get a default policy restricting only origins, because a reverse proxy must forward arbitrary client headers; in Development both tiers allow any origin | [g12](group-12-api-hosting-mapping.md)/[g16](group-16-aspire-orchestration.md) |
| 083 | CRUD lifecycle event taxonomy: one `EntityChangedEvent<TId>` base (a `DomainEntityState` discriminator + the entity id) replaces per-entity Created/Updated/Deleted triples; business state-machine transitions deliberately keep their own event types, and an integration event that needs the discriminator carries its own wire enum (Store's `ProductChangeState`), because its values are a frozen contract | [g04](group-04-events-outbox.md)/[g02](group-02-domain-building-blocks.md) |
| 084 | Stripe webhook ingress contract (Store Sales): an anonymous raw-body POST verified by `Stripe-Signature` whose status code encodes ACCEPTED-vs-PROCESSED, not success/failure; 400 only when the event cannot be accepted at all, because rejections make Stripe retry and eventually disable the endpoint; post-acceptance failures log and return 200 with ADR-054's reconciliation as backstop, except two cases that answer 503 so Stripe redelivers later | [g04](group-04-events-outbox.md)/[g12](group-12-api-hosting-mapping.md) |
| 085 | Identifier type aliases revisited (revisits 048): the wrapper-struct alternative is re-evaluated, priced as a solution-wide migration, and deferred again behind three named revisit triggers instead of an open-ended "not now" | [g02](group-02-domain-building-blocks.md)/[g14](group-14-module-system-composition.md) |
| 086 | Process manager deferred (relates to 054): records the shape a durable coordinator across aggregates would take (framework code over `IMessageBus` and ADR-114's internal-command queue, per-instance state + deadlines) and the build trigger (3+ steps across 2+ services, state that fits no aggregate, a per-instance deadline); a flow whose state fits one aggregate has its own primitive in [ADR-143](https://ivanball.github.io/docs/adr/143-process-manager-primitive.html) | [g04](group-04-events-outbox.md) |
| 087 | Broker poison-message handling (amends 009): the framework's receive pipeline applies in-process retries and then delayed redelivery (one minute, ten minutes, one hour by default) the same way on every transport, except that Amazon SQS caps each delay at 15 minutes, and dead-letters an exhausted message with one Error log and a count on the `MMCA.Common.Broker` meter; on the send side a circuit breaker guards the outbox broker publish only; a per-query DB breaker is rejected (does not compose with EF's execution strategy) | [g14](group-14-module-system-composition.md)/[g04](group-04-events-outbox.md) |
| 088 | Gateway edge responsibilities (extends 019): the edge owns three cross-cutting behaviors via `MMCA.Common.Aspire`: `GatewayCorrelationMiddleware` ensures + forwards `X-Correlation-ID`, per-client-IP rate limiting (120 requests per 60 seconds by default) that includes anonymous callers, and downstream health probes tagged `Optional`, so they show on `/health` and never gate readiness; edge JWT pre-validation is declined with a trigger | [g16](group-16-aspire-orchestration.md) |
| 089 | Gateway topology owned by configuration (amends 008): the route table moves out of `MapForwarder` code into YARP `ReverseProxy` configuration as the single route source, with `RouteMapTests` as a drift gate in both consumers and the per-destination HTTP version policy (ADR-012 profiles) in cluster config; the AppHost/bicep keep address books, not route tables | [g16](group-16-aspire-orchestration.md) |
| 090 | Event upcaster registration extension point (completes 010): `IEventUpcaster<TSource, TTarget>` in the Application layer plus an `EventUpcasterRegistry` that chains V1 to V2 to V3 to the terminal contract and re-stamps `MessageId`/`DateOccurred` after every hop, so inbox dedup survives upcasting; both delivery paths consult it, and a duplicate/self-map/cycle throws at host start | [g04](group-04-events-outbox.md)/[g05](group-05-cqrs-pipeline.md) |
| 091 | Cache-backed password reset (extends 029/032): the reset credential is one `ICacheService` record (256-bit token, only its SHA-256 stored, 30-minute TTL, single live token per address, 5 validation attempts, 3 requests per 60 minutes) rather than three columns on the user row, and `ForgotPasswordHandlerBase` answers every address alike (the request only schedules an internal command and never looks the address up), so the endpoint is not an account-enumeration oracle | [g08](group-08-auth.md)/[g14](group-14-module-system-composition.md) |
| 092 | Core Web Vitals budget as a shipped test contract and deploy gate: `WebVitalsCollector` installs `PerformanceObserver` hooks as a Playwright init script, `WebVitalsBudget` defaults to the good band for LCP (2500 ms), FCP (1800 ms) and CLS (0.1) plus ceilings for TTFB (800 ms) and a single-interaction INP sample (500 ms), a breach throws naming the page, and both apps' assertions ride the chromium `e2e-gate` | [g29](group-29-testing-infrastructure.md)/[devops-cicd](devops-cicd.md) |
| 093 | Container image build posture: eleven multi-stage Dockerfiles where the GitHub Packages token is a BuildKit secret (never an `ARG`/`ENV`), there is deliberately no separate `dotnet build` stage (publish does its own restore and build; on the ReadyToRun images a build step writes to a different path, so the image would compile twice, about 75 s), and `PublishReadyToRun=true` on the nine service/gateway images only; every base image is digest-pinned and every final stage runs as a non-root user (`USER $APP_UID`) | [devops-aspire](devops-aspire.md)/[devops-cicd](devops-cicd.md) |
| 094 | Client-side entity data-access contract (the calling half of 034): hand-written typed bases in `MMCA.Common.UI` (`AuthenticatedServiceBase` + `EntityServiceBase<TEntityDTO, TIdentifierType>`), no generated client; the user-facing Polly retry lives in the client base rather than in ADR-009's resilience handler, and ADR-017's `Idempotency-Key` is minted client-side for creates and updates (never for deletes) and held constant across the retry burst | [g15](group-15-common-ui-framework.md)/[g12](group-12-api-hosting-mapping.md) |
| 095 | Uniqueness under soft delete: `SoftDeleteUniqueIndexConvention`, registered once in `ApplicationDbContext.ConfigureConventions`, filters every unique index on a non-owned `IAuditableEntity` to live rows, so a deleted record does not occupy its unique slot forever; a hand-authored filter is kept and extended with the same live-row condition, `HasSoftDeleteFilter` is the manual extension point, and Cosmos is a no-op | [g07](group-07-persistence-ef-core.md) |
| 096 | Best-effort side-effect contract: one `BestEffort.ExecuteAsync(operation, logger, action, ct)` helper awaits the side effect and turns any failure into exactly one Warning plus one `besteffort.dispatch.failed` increment on its own `MMCA.Common.BestEffort` meter; caller cancellation is rethrown rather than swallowed, and the operation name must stay low-cardinality because it becomes a metric tag | [g03](group-03-querying-specifications.md)/[g22](group-22-engagement-module.md) |
| 097 | Multi-device refresh sessions (supersedes 050): refresh tokens become rows in a `RefreshSessions` table, one live row per signed-in device, stored as an unsalted SHA-256 hex digest (a presented token is looked up by its hash, and the input is 64 bytes of CSPRNG output), chained on rotation via `ReplacedByTokenHash`; `RefreshSession` is a flat framework record (no audit stamps, no soft delete, no concurrency token, because a revoked row must stay findable for the reuse check), `IRefreshSessionStore` is the persistence contract and `RefreshSessionCleanupService` deletes rows revoked or expired longer ago than the retention window | [g08](group-08-auth.md)/[g07](group-07-persistence-ef-core.md) |
| 098 | Aspire for orchestration, not for service integration tests or production dashboards: each AppHost composes the local stack and every host calls `AddServiceDefaults`/`MapDefaultEndpoints`, but integration testing stays `WebApplicationFactory` against a real SQL Server (`SqlServerIntegrationTestFixtureBase<TEntryPoint>` per service, on a throwaway database; `CrossServiceFixtureBase` for the multi-host tier, on Testcontainers) and `DistributedApplicationTestingBuilder` is confined to the AppHost tier of [ADR-117](https://ivanball.github.io/docs/adr/117-apphost-integration-test-base.html); production observability is Application Insights, not the Aspire dashboard | [devops-testing](devops-testing.md)/[g29](group-29-testing-infrastructure.md)/[devops-aspire](devops-aspire.md) |
| 099 | Generic write-side entity commands (the half 034 left at create and delete): the module writes one `IEntityUpdateApplier<TEntity, TUpdateRequest, TIdentifierType>.ApplyAsync` that calls the aggregate's own guarded methods, so invariants and events keep exactly one home; `UpdateEntityCommand` carries id, request and `RowVersion` and invalidates the entity's cache prefix, `MutateEntityHandlerCore` hosts the shared load-apply-save sequence, and `CrudEntityControllerBase` exposes it as a PUT under the existing `[Idempotent]` and `[SupportsIfMatch]` attributes | [g05](group-05-cqrs-pipeline.md)/[g12](group-12-api-hosting-mapping.md) |
| 100 | Outbox resolved from the messaging mode (amends 003, on the rule 021 set for the inbox): `MessageBus:EnableOutbox` is `bool?`, `IsOutboxEnabled` resolves unset as `Provider != InProcess`, an explicit value wins in both directions; on the disabled path `AddInfrastructure` registers neither `OutboxProcessor` nor `OutboxCleanupService` and adds `OutboxDisabledNoticeService` instead, the schema is kept, and the one combination that cannot work (a broker with the outbox off) is refused at startup | [g04](group-04-events-outbox.md)/[g14](group-14-module-system-composition.md) |
| 101 | `MMCA.Common` metapackage (the Core 6): one `PackageReference` in place of the six a standard host always takes (Shared, Domain, Application, Infrastructure, API, Aspire), ordered so the bundle reads as the architecture it installs; it ships no assembly (`IncludeBuildOutput=false`, NU5128 suppressed in that project alone) and is versioned by the same release tag, so it releases in lockstep to both registries | [devops-cicd](devops-cicd.md) |
| 102 | ~~PBKDF2-only password hashing (supersedes 032): one `PasswordHasher`, PBKDF2-HMAC-SHA512 at a fixed 600,000 iterations, no legacy branch~~ **superseded by [ADR-133](https://ivanball.github.io/docs/adr/133-versioned-password-hash-work-factor.html)** (versioned hash that records its own work factor) | [g08](group-08-auth.md) |
| 103 | bUnit component-test tier as a package: `MMCA.Common.Testing.UI` ships `BunitComponentTestBase`, which fixes once the choices every consumer UI test tree would otherwise re-derive (bUnit v2 on the xUnit v3 / Microsoft Testing Platform line, `BunitContext` and `Render<T>` wrapped by `RenderUnderTest`/`RenderAs`, the MudBlazor service set and loose JS interop), so most of a move off that bUnit line lands in one file (some consumer tests still call `Render<T>` directly) | [g29](group-29-testing-infrastructure.md) |
| 104 | Plain enums by default, `Enumeration<T>` opt-in: a bounded set is a plain C# enum unless a member must carry data or behavior; the shipped smart-enum base discovers `public static readonly` members once by `DeclaredOnly` reflection, freezes per-type value and case-insensitive name lookups, returns `Result` from `FromValue`/`FromName` (013), uses type-guarded equality that deliberately declines `IEquatable<T>`, and does not derive from `ValueObject` | [g02](group-02-domain-building-blocks.md) |
| 105 | Data residency as a build gate: `DataResidencyTestsBase` (one `[Fact]`, rubric section 30) parses the region where a repo actually provisions PII-bearing storage from that repo's own infrastructure source of truth (ADC from the `SQL_LOCATION` value in `deploy.yml`, Store from its DR runbook) and fails the build unless `PRIVACY.md` states it, with a per-repo denylist that blocks a stale or copied region claim | [g29](group-29-testing-infrastructure.md)/[devops-cicd](devops-cicd.md) |
| 106 | Extension members as the public DI surface: the framework's `Add*` registration surface is written as C# `extension(T)` blocks inside static classes; the call site is indistinguishable from a classic extension method and the compiler-emitted classic static method keeps the choice reversible, with the public-API baselines recording both shapes | [g14](group-14-module-system-composition.md) |
| 107 | `ExecuteInTransactionAsync` is a re-entrant, retriable, commit-once unit: an inner call joins the ambient transaction instead of nesting, the whole delegate retries under EF's execution strategy with a change-tracker reset per attempt, a failed `Result` rolls back exactly like a throw, and a commit whose outcome cannot be known surfaces as `TransactionCommitAmbiguousException` naming what each physical source did | [g07](group-07-persistence-ef-core.md)/[g05](group-05-cqrs-pipeline.md) |
| 108 | One cross-replica mutual-exclusion primitive, `IDistributedLock` (`TryAcquireAsync(key, ttl, wait)`): non-reentrant, TTL-bounded on Redis (the process-local fallback ignores the TTL), explicitly best-effort, owner-scoped idempotent release; Redis-backed where a connection exists, a warn-once process-local fallback where not; it collapses duplicate work and is never the only guard on an invariant persistence can enforce | [g05](group-05-cqrs-pipeline.md)/[g14](group-14-module-system-composition.md) |
| 109 | Feature-by-folder as an enforced convention: the aggregate names the first folder level in Domain/Application/Shared, a technical root then the aggregate in UI/API/Infrastructure, at most twelve direct code files per folder, namespaces follow folders, and a layout change ships as a breaking release with a migration map (`FolderWidthTestsBase` enforces the cap in every repo) | [g29](group-29-testing-infrastructure.md) |
| 110 | Rubric v2 keeps 34 categories with stable numbering, replacing the two overlap-heavy ones in place: section 10 becomes Messaging & Integration Architecture and section 16 becomes AI-Native Application Architecture (N/A until a product feature calls a model), with criteria added to eleven others | [99-coverage-audit](99-coverage-audit.md) (rubric matrix), [g04](group-04-events-outbox.md) (section 10), [g19](group-19-conference-infrastructure.md) (section 16) |
| 111 | AI session scoring governed as a production dependency: the model call sits behind `IAiScoringService` (declared in Application, carrying `ModelId` + `PromptVersion`, both persisted with every score), a golden-replay + prompt-contract evaluation suite runs with the pull request tests and again, with a live judge, before a deploy that touches the scoring code, the untrusted half of the prompt is delimited, escaped and redacted, the response is schema-constrained, and token spend is metered and alerted against a budgeted ceiling | [g18](group-18-conference-application.md)/[g19](group-19-conference-infrastructure.md)/[devops-cicd](devops-cicd.md) |
| 112 | Catalog owns effective pricing: an admin-managed variant discount is a variant-level owned `ValueObject` (`VariantDiscount`: percentage off or special price, an optional inclusive-start / exclusive-end window, a 50-char label) flattened onto the variant row rather than a Promotion aggregate; Catalog computes the effective price and Sales snapshots it at checkout | [g02](group-02-domain-building-blocks.md) (the `ValueObject` base only; the Store worked example sits outside this guide's two codebases) |
| 113 | PostgreSQL as a fourth first-class engine: `DataSource.PostgreSQL` is appended to the enum, a sealed `PostgreSQLDbContext` sits over the abstract `ApplicationDbContext` per ADR-006, and `EntityTypeConfigurationPostgreSQL` mirrors the SQL Server footprint one for one, differing only where the server forces a difference | [g07](group-07-persistence-ef-core.md) |
| 114 | Internal commands, a durable job queue on the outbox's machinery: deferred work is an ordinary CQRS command marked `IInternalCommand`, scheduled into a per-source `InternalCommands` table by `IInternalCommandScheduler` and executed later by `InternalCommandProcessor` through the normal decorator pipeline, with dead-lettering and an administration surface | [g14](group-14-module-system-composition.md)/[g07](group-07-persistence-ef-core.md)/[g18](group-18-conference-application.md) |
| 115 | Strongly typed identifiers opt in, aliases stay the default: `IStronglyTypedId<TSelf, TValue>` plus a two-line record declaration, with the EF value converter and comparer, model configuration, filter strategy and OpenAPI schema transformer shipped complete; ADC and Store use none, and Helpdesk's `TicketCommentId` is the one adopter | [g08](group-08-auth.md)/[g07](group-07-persistence-ef-core.md)/[g03](group-03-querying-specifications.md)/[g12](group-12-api-hosting-mapping.md) |
| 116 | Identity completions as opt-in bases, not features: two-factor (`ITwoFactorService` plus a challenge step), email confirmation, operator-editable stored permission grants (`IPermissionGrantStore`, `IPermissionCatalog`) and the user/role administration API (`UsersAdminControllerBase`, `RolesAdminControllerBase`) ship as contracts and abstract bases, the first three behind their own `Add*` calls and the administration API as controllers the app derives; a consumer that adopts none observes no change | [g08](group-08-auth.md)/[g14](group-14-module-system-composition.md)/[g12](group-12-api-hosting-mapping.md)/[g15](group-15-common-ui-framework.md) |
| 117 | AppHost integration testing as a shipped package: `MMCA.Common.Testing.Aspire` gives a consumer's smoke tier `AppHostFixtureBase<TAppHost>` (one collection fixture, per-resource readiness waits) and a named skip when a precondition is missing, so the composition itself is asserted rather than only type-checked | [g29](group-29-testing-infrastructure.md)/[g16](group-16-aspire-orchestration.md)/[devops-testing](devops-testing.md) |
| 118 | Message transport library policy: MassTransit is banned (`DependencyVersionTestsBase` fails the build on any `MassTransit*` pin) and the framework runs its own transports over the broker SDKs behind `IMessageBus`; the outbox and inbox are the framework's own too | [g14](group-14-module-system-composition.md)/[g04](group-04-events-outbox.md)/[g29](group-29-testing-infrastructure.md) |
| 119 | Delete behavior is an explicit business rule: `RestrictDeleteByDefaultConvention` sets Restrict on every non-ownership relationship nobody configured when the model is finalized, any other cascade is an explicit opt-in, and the finished model records each foreign key's source (explicit, convention or ownership) | [g07](group-07-persistence-ef-core.md) |
| 120 | Governed language-model boundary: `MMCA.Common.AI` owns the LLM call as one optional package, the provider half is a separate adapter package per vendor (`MMCA.Common.AI.Anthropic`, `MMCA.Common.AI.OpenAI`), governance is a pipeline of delegating clients (`BoundedChatClient` bounds, `UsageRecordingChatClient` meters), prompts are versioned `PromptContract`s the framework hashes, and tools are off until a host turns them on | [g27](group-27-common-ai-integration.md) |
| 121 | Ephemeral in-process work queue (supersedes 052): best-effort work owned by one process runs as a bounded `Channel<T>` singleton (1024 items for live broadcasts, one slot for the bookmark cache-eviction signal) plus a `SingleReader` hosted drain the host cancels and awaits; a newer live tally replaces the one still waiting for the same poll or question, `DropOldest` is the last resort when the drain is stuck, nothing starts an untracked `Task` from a request, and nothing that must run lands here | [g22](group-22-engagement-module.md)/[g23](group-23-engagement-live-layer.md) |
| 122 | Dev-only relaxations are environment-gated and fail closed: `SensitiveDataLoggingGate`, `SmtpTransportSecurity` and the AI telemetry gate permit their relaxation only when the environment is positively identified as Development, and an absent or unrecognized environment yields the production posture; the one override is an explicit `Smtp:EnableSsl` value, which wins in any environment (`false` outside Development logs a warning) | [g07](group-07-persistence-ef-core.md)/[g14](group-14-module-system-composition.md)/[g27](group-27-common-ai-integration.md) |
| 123 | Speaker-published session materials: `SessionAsset` is its own Conference aggregate (a server-minted GUID id, plain `EventId` / `SessionId` keys, not a child of the Sessionize-synced `Session`), written by the session's own speakers, an organizer or a content editor; an uploaded file is admitted only through the framework's byte-level `DocumentContentSniffer` gate and stored public-read under an unguessable blob name, while a link carries only its URL | [g17](group-17-conference-domain.md)/[g18](group-18-conference-application.md)/[g21](group-21-conference-ui.md) |
| 124 | The server-rendered Blazor UI host is its own hardened edge, because it is a separate origin the Gateway limiter never sees: `BoundedCircuitHandler` (a singleton so one count spans the replica) refuses circuits past `MaxActiveCircuits`, and `UiRateLimitingSettings` puts a fixed-window limiter on the page and negotiate endpoints, both bound from host-owned configuration sections | [g15](group-15-common-ui-framework.md)/[g25](group-25-adc-host-composition.md) |
| 125 | Parameterized SQL only: Application code runs hand-written SQL queries through `IRawSqlQueryExecutor`, whose two entry points accept `FormattableString` and nothing else (a concatenated statement does not compile), `EFRawSqlQueryExecutor` names the relational-only limit, and `RawSqlConventionTestsBase` bans the four `*Raw` EF members in module code as a fitness gate (EF's own interpolated forms stay allowed) | [g07](group-07-persistence-ef-core.md)/[g29](group-29-testing-infrastructure.md) |
| 126 | Event sourcing is not adopted: aggregates stay current-state EF rows that raise domain events for notification, carry audit fields and soft-delete, so no repository gains an event store, per-aggregate stream, projection layer or rehydration path | [g02](group-02-domain-building-blocks.md)/[g04](group-04-events-outbox.md) |
| 127 | The actor model is not adopted: per-entity state stays in the owning module's database behind optimistic concurrency, read pressure stays on the caching tiers, and live fan-out stays on the notification hub, with no actor runtime as a hosting layer | [g07](group-07-persistence-ef-core.md)/[g09](group-09-caching.md)/[g10](group-10-notifications.md) |
| 128 | Time as an input: Domain and Application code never reads the ambient clock (`DateTime.UtcNow`, `Now`, `Today`, `DateTimeOffset.UtcNow`, `Now`); handlers inject `TimeProvider` and pass the instant into the domain, `BaseDomainEvent.DateOccurred` is the single exemption, and an IL-scanning fitness base (`ClockReadTestsBase`) enforces it | [g29](group-29-testing-infrastructure.md) |
| 129 | The tactical aggregate contract: entities are sealed classes over `BaseEntity` / `AuditableBaseEntity` / `AuditableAggregateRootEntity`, built only through static `Create*` factories returning `Result<T>`, with private setters, child access through the root and invariants in static `*Invariants` classes; `EntityConventionTestsBase` gates construction, encapsulation and placement | [g29](group-29-testing-infrastructure.md) |
| 130 | Per-engine data source strategy: one internal `IDataSourceEngine` per engine (SQL Server, PostgreSQL, SQLite, Cosmos DB) behind the static `DataSourceEngines.For(DataSource)` registry, so call sites read engine facts instead of branching on the `DataSource` enum, with `DataSourceBranchingFitnessTests` as the gate | [g07](group-07-persistence-ef-core.md)/[g29](group-29-testing-infrastructure.md) |
| 131 | Same-origin API proxy (backend-for-frontend): `AddCommonSameOriginApiProxy` plus `MapCommonSameOriginApiProxy` (always on in a host built with `AddMmcaBlazorWebHost`, opt-in otherwise) serves `/api/**` on the UI host's own origin and forwards to the gateway through YARP, attaching the bearer from the HttpOnly session cookie so no browser script ever holds an API token | [g15](group-15-common-ui-framework.md)/[g08](group-08-auth.md)/[g12](group-12-api-hosting-mapping.md) |
| 132 | Build strictness: all four repos treat compiler and code-analysis warnings as errors, run the five analyzer packages from root props with every analyzer diagnostic defaulting to error severity through the shared `.editorconfig` baseline, and give every CI test run except Common's load tier and ADC's live AI judge a `--minimum-expected-tests` floor, so a run that finds too few tests fails instead of passing empty | [devops-cicd](devops-cicd.md)/[devops-testing](devops-testing.md) |
| 133 | Versioned password hash work factor (supersedes 102): `PasswordHasher` writes a 69-byte hash (a `0x01` version byte, a 4-byte big-endian iteration count, then the 64-byte PBKDF2-HMAC-SHA512 digest) at 210,000 iterations; a bare 64-byte legacy hash still verifies at 600,000, and `NeedsRehash` lets a successful sign-in upgrade any hash not at the current format and count | [g08](group-08-auth.md) |
| 134 | Cloud-neutral core with vendor adapter packages: the core packages reference no cloud SDK beyond the two packages the Cosmos DB engine needs; `MMCA.Common.Azure` (with its small `MMCA.Common.Azure.Startup` half), `MMCA.Common.Aws` and `MMCA.Common.Gcp` (`MMCA.Common.Testing.Azure` holds only the Service Bus emulator test fixture) each implement the provider-neutral abstractions behind one opt-in registration call per capability, a no-op until its configuration key is set (the two broker transport calls always register, and `MessageBus:Provider` selects one) | [g28](group-28-common-cloud-provider-adapters.md)/[g14](group-14-module-system-composition.md) |
| 135 | One application namespace isolates shared infrastructure keyspaces: `ApplicationNamespace.Resolve` (`Application:Namespace`, else the host application name, else `app`, sanitized and never empty) prefixes the distributed cache and lock keys, rate-limit counters, the Redis output-cache store, the SignalR backplane and broker topic names, so isolation is the default; a host with a broker must set the value explicitly or it does not start | [g14](group-14-module-system-composition.md)/[g09](group-09-caching.md) |
| 136 | Installable web app through a framework service worker that never caches a page: `app.MapCommonServiceWorker()` serves a version-stamped `/service-worker.js` that handles GET navigations only, network first with navigation preload, and falls back to a precached script-free offline page; the framework ships the mechanism and each host supplies its own app identity | [g15](group-15-common-ui-framework.md) |
| 137 | Read-only view-as support access, off by default (`ViewAs:Enabled`): `POST {userId}/view-as` needs `users:view-as` on top of `users:manage` plus a 10 to 500 character reason, mints an at most 15-minute, never-renewed token carrying `act_sub` that reads only (enforced at the HTTP method and at the command), and records each grant as a row the viewed user sees in their sign-in history | [g08](group-08-auth.md)/[g24](group-24-identity-module.md)/[g15](group-15-common-ui-framework.md) |
| 138 | MCP endpoint over module queries: the opt-in `MMCA.Common.Mcp` package is the only reference to the official MCP C# SDK; `AddCommonMcpServer` plus `MapCommonMcp` (and `Mcp:Enabled`) expose read-only tools over the existing query handlers, each governed by configuration, permission and rate limit, and startup is refused when a description hides text or a tool leaves its access (`[McpToolPublic]` or `[McpToolPermission]`) undeclared | [g27](group-27-common-ai-integration.md)/[g20](group-20-conference-api-grpc.md) |
| 139 | Passkeys (WebAuthn) as an opt-in sign-in and second factor: `MMCA.Common.Passkeys` is the only reference to Fido2NetLib, behind the core `IPasskeyCeremony` (held there by `EnforcePasskeysBoundary` at build time and `PasskeysIsolationTests` at test time); credentials live in a gated framework table, a passkey sign-in mints the normal token pair with `mfa=passkey`, and registering one needs an interactive sign-in under ten minutes old (the `auth_time` claim); web heads only | [g08](group-08-auth.md)/[g24](group-24-identity-module.md)/[g26](group-26-device-capability-layer.md) |
| 140 | Machine clients through the OAuth 2.0 client credentials grant, off by default (`MachineClients:Enabled`): each client is backed one to one by its own service-account user created through a consumer-supplied `IServiceAccountProvisioner`, receives a short-lived token whose permissions come from that user's role, never signs in interactively, is revoked by stamping its row and writing the soft-deleted marker for its user, and can never be backed by a role that could escalate | [g08](group-08-auth.md)/[g24](group-24-identity-module.md) |
| 141 | Two .NET framework lines from one tree: libraries multi-target `net10.0;net11.0` from `build/Frameworks.props` and every package ships both assets under one version, ADC and Store switch with `MmcaNet` (default `net11.0` in ADC, `net10.0` in Store) and never multi-target, and version-specific code is forward-only (`#if NET11_0_OR_GREATER` with the existing code as the `#else`) | [devops-cicd](devops-cicd.md) |
| 142 | Outbound webhooks, off unless the host calls `AddWebhooks` and sets `Webhooks:Enabled`: `AddWebhookEvent<TEvent>` publishes one integration event contract under one webhook type name (the whole event is the payload), deliveries are HMAC-signed and scheduled as internal commands on a dedicated delivery lane so they never delay other internal commands, and an outbound address policy is enforced at validation time and again at connect time | [g04](group-04-events-outbox.md)/[g07](group-07-persistence-ef-core.md) |
| 143 | Process-manager primitive: a long-running flow whose state fits one aggregate derives `ProcessManagerAggregateRoot<TId>` (behaviour only, no column, so no table, migration or configuration key), a base handler runs one process step per domain event, and timeouts ride consumer-owned internal commands that the aggregate itself decides through `DecideTimeout` | [g04](group-04-events-outbox.md) |
| 144 | Offline writes and delta reads, both opt-in: `AddOfflineWriteQueue` plus one `IOfflineWriteHandler` per write kind keeps an unsent write in the device's local store (`localStorage` in the browser, files on MAUI), scoped per user with a coalesce key and a cap of 200 pending writes, and a change feed on `EntityControllerBase` (`[SupportsChangeFeed]`) returns the rows changed since a point in time with soft-deleted rows as tombstones | [g15](group-15-common-ui-framework.md)/[g03](group-03-querying-specifications.md)/[g12](group-12-api-hosting-mapping.md) |
| 145 | Opt-in cursor paging: `[SupportsCursorPaging]` adds `GET {controller}/cursor` (a keyset read over one sort column validated against the response contract, an oversized page clamped rather than rejected) beside the unchanged offset `paged` read, which stays the grid's read because it gives random access and a total | [g03](group-03-querying-specifications.md)/[g12](group-12-api-hosting-mapping.md) |
| 146 | UI page bases own the plumbing, pages own the model and the service call: `CancellablePageBase` owns the page-scoped `PageToken` and disposal, `CreatePageBase` the dirty flag, the kept save result and one fixed submit sequence, and `DataGridListPageBase<TDto>` gains a before-fetch hook and a phone fetcher for the list shell | [g15](group-15-common-ui-framework.md)/[g21](group-21-conference-ui.md) |
| 147 | Test gaps found by risk ratchets and traceability fitness functions: the shared `coverage-ratchet` action fails only on NEW risk against committed baselines meant only to shrink (`check: crap` fails a new method above CRAP 30 or a baselined one whose CRAP rose), three fitness bases apply the same rule to traceability, and an opt-in E2E route recorder only logs the routes a run reaches for the gap report | [g29](group-29-testing-infrastructure.md)/[devops-cicd](devops-cicd.md) |
| 148 | An optional framework table (job store, change trail, refresh sessions, permission grants, view-as grants, feature-flag overrides, passkeys, machine clients, webhook subscriptions) is an `IModelContributor`, registered by its feature's own `AddX` call or, for refresh sessions, view-as grants and passkeys, by `AddInfrastructure` and inert until enabled: `AppliesTo` gates it per physical data source, `Phase` places it before or after the entity passes, and the base context runs whatever applies without knowing any of them by name | [g07](group-07-persistence-ef-core.md) |
| 149 | Crypto agility for token signing: outside Development a host refuses to start with any configured key (signing, validation, JWKS or additional) it cannot read (except a missing or unreadable `Jwks:RsaPublicKeyPath` file, which fails at first use) or any RSA key below `Jwt:MinimumRsaKeySizeBits` (default 3072, never below 2048), and in every environment with an EC key not on P-384; keys rotate by `kid` with the outgoing public key published beside the new one, and discovery advertises the algorithms actually configured, so a later algorithm change is a configuration step | [g08](group-08-auth.md)/[g12](group-12-api-hosting-mapping.md) |
| 150 | Authenticated origin on background hops: the user, roles, permissions and tenant that a broker message, an outbox row or an internal-command row carries are signed with HMAC-SHA256 under a named key when written and verified before they are restored; `MessageBus:OriginSigning` runs `Off`, `Permissive` (the default) or `Enforce`, and under `Enforce` a message that fails is dead-lettered while a row runs without its captured identity | [g14](group-14-module-system-composition.md)/[g07](group-07-persistence-ef-core.md) |

The canonical index for the full set can be found at <https://ivanball.github.io/docs/adr/>.

---

## 3. The external stack (BCL / NuGet, "external Level 0")
<a id="3-the-external-stack-bcl--nuget--external-level-0"></a>

These are *not* first-party and get no per-type sections. Versions are from
`MMCA.Common/Directory.Packages.props` and `MMCA.ADC/Directory.Packages.props` (Central Package
Management, see §4). Both repos build for .NET 10 and .NET 11 ([ADR-141](https://ivanball.github.io/docs/adr/141-two-framework-lines-from-one-tree.html)), so the
Microsoft packages tied to a .NET version carry one version per line; Common ships both, and ADC runs on .NET 11. What each
is and why it's here:

**Web / API**
- **ASP.NET Core 10 / 11** (minimal hosting, MVC controllers), the API surface.
- **Asp.Versioning.Mvc 10**: API versioning for controllers.
- **Microsoft.AspNetCore.Authentication.JwtBearer 10 / 11**: validates JWT bearer tokens.
- **Yarp.ReverseProxy 2.3.0**: the **gateway** that fronts the extracted module services; with
  `Microsoft.Extensions.ServiceDiscovery.Yarp` it routes to services by name. The web UI host uses it
  too, for the same-origin API proxy.

**Application / mapping / validation**
- **FluentValidation 12**: request/command validators, run by a pipeline decorator.
- **Riok.Mapperly 4.3.1**: a *source-generated*, compile-time object mapper (no runtime reflection).
  Note [ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html) chose manual DTO mapping over reflection-based AutoMapper; Mapperly is the
  compile-time, reflection-free way to keep mapping explicit and fast.
- **No DI scanning library**: assembly scanning and **decorator registration** (how the CQRS decorator
  pipeline is wired) are the framework's own helpers
  (`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`). Scrutor is
  referenced only by a test project, to check that the helpers behave the same way.
- **Microsoft.FeatureManagement 4.8**: feature flags (e.g. `Notification.PushNotifications`).
- **System.Linq.Dynamic.Core**: dynamic `OrderBy`/filtering for query endpoints.

**Persistence**
- **EF Core 10 / 11** with providers **SqlServer**, **PostgreSQL** (`Npgsql.EntityFrameworkCore.PostgreSQL`,
  [ADR-113](https://ivanball.github.io/docs/adr/113-postgresql-as-a-first-class-engine.html)), **Cosmos**, and **Sqlite**: the ORM. Sqlite is used
  for fast integration tests; PostgreSQL is a peer relational engine to SqlServer; Cosmos is a
  supported document source. EF concepts you must know:
  `DbContext` (unit of work + change tracker), entity configurations (`IEntityTypeConfiguration<T>`),
  migrations (versioned schema deltas), global query filters (the soft-delete mechanism), and
  interceptors (`SaveChanges` hooks for audit + domain-event capture).
- **StackExchange.Redis** / SignalR Redis backplane, distributed cache and SignalR scale-out.

**Messaging**
- **Framework-owned broker transports** (no third-party messaging library): `BrokerMessageBus`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMessageBus.cs`) is
  `IMessageBus`'s broker implementation and publishes through the transport's `IBrokerPublisher`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/IBrokerPublisher.cs`). An
  `IBrokerTransport` only moves bytes (one exception: the PostgreSQL receiver applies its own delivery limit), while the framework's `BrokerReceivePipeline` owns origin
  restore, the inbox, retry, redelivery and the dead-letter decision
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/IBrokerTransport.cs`; `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`).
  RabbitMQ and PostgreSQL are built in, Azure Service Bus and Amazon SQS/SNS ship in `MMCA.Common.Azure`
  and `MMCA.Common.Aws`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/MessageBusProviders.cs`).
  MassTransit is banned ([ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html); see §4).
- **Cronos**: cron-expression parsing behind the recurring job scheduler
  ([ADR-074](https://ivanball.github.io/docs/adr/074-recurring-job-scheduler.html)), which is built on the outbox claim-lease idiom rather than on Hangfire or Quartz.

**AI (optional packages)**
- **Microsoft.Extensions.AI 10 / 11**: the `IChatClient` abstraction the governed language-model boundary
  (`MMCA.Common.AI`, [ADR-120](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html)) is written against; the official **Anthropic** and **OpenAI** SDKs sit
  behind one adapter package each (`MMCA.Common.AI.Anthropic`, `MMCA.Common.AI.OpenAI`).
- **ModelContextProtocol**: the official MCP C# SDK behind `MMCA.Common.Mcp`, which exposes read-only
  module queries as MCP tools ([ADR-138](https://ivanball.github.io/docs/adr/138-mcp-endpoint-over-module-queries.html)).

**Transport (service extraction)**
- **Grpc.AspNetCore / Grpc.Net.ClientFactory / Grpc.Tools / Google.Protobuf**: gRPC server + client
  + `.proto` compilation, for synchronous inter-service calls between extracted modules ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)).

**UI**
- **MudBlazor 9.16.0**: the Blazor **component library** and design system (grids, dialogs, forms,
  theme). Used by both `MMCA.Common.UI` and the ADC UIs.
- **Microsoft.AspNetCore.Components.***: Blazor (Server + WebAssembly) runtime and authorization.
- **Polly 8** (via `Microsoft.Extensions.Http.Resilience`, plus direct references where code builds its own policy, such as the client-side retry in `MMCA.Common.UI`), retry/timeout/circuit-breaker resilience
  on outbound HTTP/gRPC clients.

**Hosting / observability (.NET Aspire)**
- **Aspire.Hosting 17.0.2** (+ SQL Server, PostgreSQL, RabbitMQ, Redis, Azure CosmosDB integrations), local **orchestration**: the
  AppHost spins up every service, database, broker, and a dashboard with one command.
- **OpenTelemetry** (Api/Exporter/Instrumentation) + **Azure.Monitor.OpenTelemetry.AspNetCore**,
  structured logs, distributed traces, and metrics, exported to Azure Application Insights. The Azure
  exporter ships in `MMCA.Common.Azure.Startup`, so the core stays cloud-neutral.
- **Microsoft.Extensions.ServiceDiscovery**: resolves service names to endpoints (local and cloud).
- **Serilog.AspNetCore**: the host logging bootstrap beside the OpenTelemetry pipeline.
- **No health-check library**: `MMCA.Common.Aspire` ships its own health checks for RabbitMQ,
  Redis, and the relational engines (`RabbitMqHealthCheck`, `RedisPingHealthCheck`,
  `SqlServerHealthCheck`, `PostgreSqlHealthCheck`, `SqliteHealthCheck`, in
  `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Health/`). Only the database ones gate readiness; the
  RabbitMQ and Redis ones are tagged optional and show on `/health` alone. The Redis one sends only a
  `PING`, because the common community check fails against Azure Managed Redis.

**Auth / crypto**
- **System.IdentityModel.Tokens.Jwt 8**: JWT creation/validation; JWKS key publishing for
  cross-service token validation ([ADR-004](https://ivanball.github.io/docs/adr/004-authentication-dual-fetch.html)).
- **Fido2 4**: the WebAuthn library behind `MMCA.Common.Passkeys`, its only user
  ([ADR-139](https://ivanball.github.io/docs/adr/139-passkeys-webauthn-opt-in-sign-in.html)).

**Versioning / build**
- **No versioning package**: the release workflow passes the git tag (`vX.Y.Z`, without the `v`) as the
  build and package version, so releases are tag-driven; every other build is `0.0.0-dev`
  (`MMCA.Common/Directory.Build.props`), except the throwaway packages the `package-consumption` CI job
  packs for its own check.

**Analyzers (all at *error* severity, see §4)**
- **Meziantou.Analyzer**, **SonarAnalyzer.CSharp**, **StyleCop.Analyzers**, **Roslynator.Analyzers**,
  **Microsoft.VisualStudio.Threading.Analyzers**.

**Testing**
- **xunit.v3 4.0**: the test framework (xUnit **v3**, not v2).
- **Microsoft Testing Platform (MTP)**: the test *runner* (`global.json` sets
  `"runner": "Microsoft.Testing.Platform"`), **not** VSTest. This changes how you run a single test
  (see §5).
- **bUnit 2**: Blazor component testing, on the v2 API (`BunitContext`, `Render`).
- **Microsoft.Playwright 1.66** + **Deque.AxeCore.Playwright 4.14**: browser E2E and **axe-core**
  accessibility (WCAG 2.1 AA) scanning.
- **Testcontainers 4** (MsSql, PostgreSql, Redis, RabbitMq, ServiceBus, LocalStack, Firestore): the container-backed integration
  tiers beside the fast Sqlite tier. In the per-service SQL Server tiers **Respawn** resets the database
  before each test (`SqlServerIntegrationTestFixtureBase`).
- **BenchmarkDotNet**: the benchmark suite behind the `performance-smoke` regression gate
  ([ADR-060](https://ivanball.github.io/docs/adr/060-performance-regression-gate.html)).
- **`MMCA.Common.Testing.Architecture`**: **architecture fitness tests** on the framework's own rule
  engine (`ArchitectureTypes`, reading compiled assemblies through `System.Reflection.Metadata`, no
  third-party engine) to assert layer/purity rules.
- **Moq 4** (mocking), **AwesomeAssertions 9** (fluent assertions, a FluentAssertions-compatible
  fork). Coverage comes from the `dotnet-coverage` tool in CI, not from a package.

---

## 4. C#, build, and code-style conventions

- **`net10.0` and `net11.0` from one tree** ([ADR-141](https://ivanball.github.io/docs/adr/141-two-framework-lines-from-one-tree.html)): Common's libraries build for both, and ADC
  builds for one at a time, `net11.0` by default (`-p:MmcaNet=net10.0` selects the other). Code that
  needs .NET 11 sits behind `#if NET11_0_OR_GREATER`. `LangVersion` is `15.0` in both repos, and the
  codebase relies on **C# extension members** (`extension(T)` syntax, see below).
- **Central Package Management (CPM).** All NuGet versions live in each repo's
  `Directory.Packages.props` (`ManagePackageVersionsCentrally = true`); individual `.csproj` files
  reference packages by name only. To change a version, edit the props file. `[Rubric §15, §32]`
- **NuGet lock files + pinned, audited sources.** `MMCA.Common` commits lock files and pins
  `packageSourceMapping` to nuget.org, so it builds/tests with no GitHub token. `MMCA.ADC` commits
  lock files too, one set per framework line. CI runs the shared `nuget-vulnerability-audit` action
  (`dotnet list package --vulnerable`) and fails on any vulnerable package that is not on the reviewed
  accept-list. **MassTransit is
  banned** by an architecture test (`DependencyVersionTests`, over
  `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/DependencyVersionTestsBase.cs`),
  so any `MassTransit*` PackageVersion fails the test run by design. `[Rubric §32, Dependency & Supply-Chain]`
- **`TreatWarningsAsErrors` globally**, and **five analyzers at *error* severity.** The code must be
  warning-free to compile. `[Rubric §15, Best Practices & Code Quality]`
- **`.editorconfig` enforces style at error severity** (`MMCA.Common/.editorconfig`): file-scoped
  namespaces (`csharp_style_namespace_declarations = file_scoped:error`), `var` required when the type is apparent, expression-bodied members preferred, all accessibility modifiers
  required, `readonly` where possible,
  interfaces begin with `I` (error). Some declared styles are not checked by the build, among them braces
  (`csharp_prefer_braces = true:error`, but the brace diagnostics `IDE0011`, `SA1503` and `S121` are set to
  `none`, and single-line `if` bodies without braces are common), no `this.` qualification, and a conditional expression for a simple return (`IDE0046` is `none`). The naming rules below that (private fields
  `_camelCase`, constants `PascalCase`) are declared at `warning`, which `TreatWarningsAsErrors`
  promotes to a build break anyway. Test files relax nesting-depth, exception-handling and dispose rules, among others, via the
  `[Tests/**/*.cs]` section; the cyclomatic-complexity rule (`S1541`) still applies to them.

### C# `extension(T)` types, read this once
<a id="c-extensiont-types--read-this-once"></a>

C# 14 **extension members** let a static class add members to a type via an `extension`
block:

```csharp
public static class EntityTypeExtensions
{
    extension(Type entityType)            // receiver: the "this" value
    {
        public bool IsIdValueGenerated => ...;   // usable as typeof(Order).IsIdValueGenerated
    }
}
```

The codebase uses this heavily for **DI registration**, where a `DependencyInjection.cs` adds methods
like `AddApplication()` directly onto `IServiceCollection` through an `extension(IServiceCollection)`
block. You'll first meet the syntax in [`group-02`](group-02-domain-building-blocks.md)
(`EntityTypeExtensions`). (A practical note for the leveling: references written *inside* an extension block belong
to the enclosing static class, that's how this guide attributes their dependencies.)

### Architecture enforcement is doubled (fitness functions) `[Rubric §34, §3]`
<a id="architecture-enforcement-is-doubled-fitness-functions"></a>

The layer rules are not just convention, they are enforced **twice**:

1. **Compile-time**, `Source/Build/MMCA.Common.LayerEnforcement.targets`, imported for every
   `MMCA.Common.*` project under `Source/` (`MMCA.Common/Directory.Build.props`), inspects
   `ProjectReference`s before build and **fails** with a descriptive error if a layer references a
   forbidden upstream layer. It also checks package references: a broker client or gRPC package in a
   core layer, or a cloud SDK outside its adapter, fails the same way (the two Cosmos DB
   database packages are the named exemptions). Applications get the matching
   check for their own modules from `MMCA.Common.Shared.targets`, which ships inside the
   `MMCA.Common.Shared` package.
2. **Runtime (test)**, `Tests/Architecture/MMCA.Common.Architecture.Tests` (the `ArchitectureTypes` engine) asserts the
   same rules against compiled assemblies: layer flow, **domain purity**, and **microservice
   extraction** rules (e.g. *Application/Domain/Shared must never reference a broker client or gRPC
   directly*; application code publishes through `IEventBus` instead). The shared rule bodies live once in the shipped
   **`MMCA.Common.Testing.Architecture`** package (one of the lockstep-released packages, see `FACTS.md`): a reusable rule library +
   abstract `*TestsBase` classes that each repo's arch-test project subclasses, supplying a
   repo-specific `IArchitectureMap` plus its own allowlists and paths, so `MMCA.Common` and `MMCA.ADC` (and, outside this guide's
   scope, MMCA.Store and MMCA.Helpdesk) all draw on one rule library
   ([ADR-015](https://ivanball.github.io/docs/adr/015-architecture-fitness-functions.html)). A few
   framework-only rules, such as `PasskeysIsolationTests`, are written directly in Common's own test project.

When you move a type between packages, either gate can react: the compile-time one when a project or
package reference changes, the test one when the compiled dependencies do. This is the codebase's
"executable governance", covered fully in the architecture-tests chapter.

---

## 5. The solution / test layout

- **`*.slnx`**: the human solution (XML format). `*.slnf`, a **solution filter** used in CI to build
  a subset: `MMCA.ADC.CI.slnf` for the fast build-and-test run and `MMCA.ADC.Integration.slnf` for the
  per-service integration tiers, which need a real SQL Server (Store has the same pair). The E2E and
  cross-service tiers are in neither filter.
- **Microsoft Testing Platform**, not VSTest. To run one test class/method you target the test
  project and pass an MTP filter after `--`:
  ```bash
  dotnet test --project Tests/<path>/<Name>.Tests.csproj -- --filter-method "*Pattern*"
  #                                                      -- --filter-class  "*FooTests*"
  ```
  Always `--project <csproj>`, never a bare path, and get the flag right: a wrong filter flag ends
  the run with zero tests executed. Every test project must contain at least one test or MTP exits 8. CI also passes `--minimum-expected-tests`, a floor on how many tests must
  run, so a discovery problem that silently drops tests fails the build: `6800` on ADC's
  `MMCA.ADC.CI.slnf` runs (`MMCA.ADC/.github/workflows/deploy.yml`) and `11250` on each framework leg
  of MMCA.Common's full solution run (`MMCA.Common/.github/workflows/ci.yml`). The floors move with
  the suites, so read the workflow for the current value.
- Some projects are **deliberately excluded** from Common's `.slnx` so the main run stays fast and needs no
  browser, Docker or MAUI workload:
  the UI gallery and its browser tests (`MMCA.Common.UI.Gallery`, `MMCA.Common.UI.E2E.Tests`, run by
  the `ui-e2e` job), the MAUI package, the benchmarks (the `performance-smoke` job), the load tests (their
  own workflow), the AppHost tier with its sample host, and the test tiers that need containers. They
  run in CI jobs of their own and are built by csproj path.

---

## 6. The 34-category architecture-evaluation lens

This codebase is also scored against a **34-category rubric**
(`Website/docs-src/governance/ArchitectureEvaluationCriteria.md`, published at
<https://ivanball.github.io/docs/governance/>).
This guide **weaves the rubric in** so you learn the system *and* the lens it's judged by at the same
time. Each type section tags the categories it genuinely touches as **`[Rubric §N, Name]`**, with a
one-line "what §N assesses" and "how this code embodies (or under-uses) it". The first occurrence of a
category teaches it; later ones cross-reference back. A bare id such as `L105`, `L156` or
`L207` in the text is a different kind of tag: it is a backlog id quoted from a code comment, not a
source line number. **The guide explains categories; it does not
score them**, the filled scorecards live beside the rubric as one repo-prefixed file per repo
(`Website/docs-src/governance/common-ArchitectureScorecard.md`, `adc-ArchitectureScorecard.md`,
`store-ArchitectureScorecard.md`), each paired with a `*-RemediationBacklog.md`.

### Two axes (so a tag can say "mature but mediocre" or vice-versa)

- **Maturity (0 to 4)**, *process*: how consistently/automatically the pattern is governed
  (ad-hoc → enforced by CI).
- **Implementation (0 to 10)**, *substance*: how good the implementation is right now, against the
  category's criteria and red flags.

### The categories, in three parts (quick index, full criteria in the rubric file)

**Part A, Application / Backend (§1 to §17):** §1 SOLID · §2 Design Patterns · §3 Clean Architecture ·
§4 Domain-Driven Design · §5 Vertical Slice · §6 CQRS & Event-Driven · §7 Microservices Readiness ·
§8 Data Architecture · §9 API & Contract Design · §10 Messaging & Integration Architecture · §11 Security ·
§12 Performance & Scalability · §13 Observability & Operability · §14 Testability & Test Strategy ·
§15 Best Practices & Code Quality · §16 AI-Native Application Architecture · §17 DevOps & Deployment.

**Part B, Front-End / UI (§18 to §28):** §18 UI Architecture & Component Design · §19 State Management &
Data Flow · §20 Design System, Theming & UI Consistency · §21 Accessibility (a11y) · §22 Responsive
Design & Cross-Browser/Device · §23 Front-End Performance & Rendering · §24 Forms, Validation & UX Safety ·
§25 Navigation, Routing & Information Architecture · §26 Front-End Security · §27 Internationalization
& Localization · §28 Front-End Testing & Quality.

**Part C, Operational, Governance & Cross-Cutting (§29 to §34):** §29 Resilience, Reliability & Business
Continuity · §30 Compliance, Privacy & Data Governance · §31 Cost Efficiency / FinOps · §32 Dependency
& Supply-Chain Management · §33 Developer Experience & Inner Loop · §34 Architecture Governance &
Documentation.

Some categories live most naturally in the DevOps/test chapters (§13 to §14, §17, §28, §29 to §34) and are
explained there. The coverage audit's
[rubric coverage matrix](99-coverage-audit.md#4-rubric-coverage-matrix) records where each of the 34
is explained against real code or a real artifact.

---

You're ready for [`group-01`, Result & Error Handling](group-01-result-error-handling.md).
