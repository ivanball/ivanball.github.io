# Primer, the concepts, stack, and conventions you need first

This chapter teaches the cross-cutting things **once**, so the per-type chapters can stay focused.
Read it before the group chapters (start with [`group-01`](group-01-result-error-handling.md)).
Everything here is either an architectural style the codebase commits to,
an external dependency (BCL/NuGet, "external Level 0"), a build/language convention, or the
architecture-evaluation lens the guide tags against. Later sections cross-reference back here.

---

## 1. The big picture

Two codebases are in scope:

- **`MMCA.Common`**: a **framework**, published as **twenty-two NuGet packages** (the count and list are owned by [`MMCA.Common/FACTS.md`](https://github.com/ivanball/MMCA.Common/blob/main/FACTS.md)) to nuget.org (the
  documented install path) and mirrored to GitHub Packages
  ([ADR-053](https://ivanball.github.io/docs/adr/053-dual-registry-package-publishing.html))
  (four core: `.Shared`, `.Domain`, `.Application`, `.Infrastructure`; five presentation: `.API`,
  `.Grpc`, `.UI`, `.UI.Maui`, `.UI.Web`; three AI: `.AI`, `.AI.Anthropic`, `.AI.OpenAI`; three hosting:
  `.Aspire`, `.Aspire.Hosting`, `.Gateway`; six testing: `.Testing`, `.Testing.Aspire`, `.Testing.E2E`,
  `.Testing.UI`, `.Testing.Architecture`, `.AI.Testing`; plus the `MMCA.Common` metapackage that bundles the six a standard host always takes,
  [ADR-101](https://ivanball.github.io/docs/adr/101-common-metapackage.html)). It is *not* a runnable app; it ships the base classes and
  infrastructure for building modular monoliths with DDD + Clean Architecture + CQRS, plus the extension points
  to extract a module into its own microservice later. The packages release **in lockstep**
  (one version tags all of them).
- **`MMCA.ADC`**: the **Atlanta Developers Conference** application, a consumer of those packages.
  It has modules (Conference, Engagement, Identity, Notification), a Blazor UI, a YARP gateway, and
  Azure infrastructure.

`MMCA.ADC` depends on `MMCA.Common`; `MMCA.Common` depends on neither. That is why the Common
framework groups come first in this guide and the ADC business-module groups build on them, and
within every group, the per-type sections run in ascending dependency **Level**.

### The layered dependency flow (Clean Architecture)

`MMCA.Common`'s own layering, enforced top-to-bottom (`MMCA.Common/CLAUDE.md`, "Architecture"):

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
dependencies point inward, toward the domain, and the domain depends on nothing framework-specific.
Two deliberate exceptions: **`UI`** and **`Grpc`** depend on **`Shared` only**, `UI` for Blazor
WebAssembly compatibility, `Grpc` because it is pure transport that must not couple to business
layers. The two host-support presentation packages sit above those: **`UI.Maui`** may reference
`UI` and `Shared` only, and **`UI.Web`** (the Blazor Web host bridge) references `UI`, `API`, and
`Aspire`, never `Domain`/`Application`/`Infrastructure` directly, which is why it disables transitive
project references and carries its own boundary check
(`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets:117-150`). The optional **AI**
packages stand apart in both directions: they take no `MMCA.Common` project reference and nothing in
the framework references them (`EnforceAiLayerBoundary`, same file, line 86).

`MMCA.ADC` repeats the same layering *per module*: each of Conference/Engagement/Identity has
`.Shared`, `.Domain`, `.Application`, `.Infrastructure`, `.API`, and `.UI` projects following the
same inward rule.

---

## 2. Architectural styles this codebase commits to

These are the recurring ideas. Each is taught fully at its first concrete appearance in a group
chapter; here is the orientation so the vocabulary is familiar.

- **Domain-Driven Design (DDD).** The model mirrors the business. **Aggregates** (a root entity plus
  the children it owns) enforce invariants inside their boundary; references *between* aggregates are
  by ID, not object graph. **Value objects** (Money, Address, Email) model concepts with no identity
  and are immutable. **Domain events** announce meaningful state changes. **Factory methods return
  `Result<T>`** so an invalid entity cannot be constructed. First concrete code:
  [`group-02`](group-02-domain-building-blocks.md) (`ValueObject`, `IBaseEntity<T>`) and
  [`group-04`](group-04-events-outbox.md) (`IDomainEvent`).

- **Clean Architecture.** See §1. The domain layer is free of EF/ASP.NET/serialization attributes;
  the application layer defines **ports** (interfaces) that infrastructure implements as **adapters**.

- **CQRS (Command/Query Responsibility Segregation).** Writes (**commands**, which mutate and return
  a `Result`) are separated from reads (**queries**, side-effect-free). Both flow through a
  **decorator pipeline**: commands run
  `FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout -> Transactional -> handler`,
  queries run `FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout -> handler`
  (both sides validate; only the write side opens a transaction).
  The order is set by the registrations in `AddApplicationDecorators`, which Scrutor's `TryDecorate`
  applies in **reverse**, so the last registered is the outermost
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs:134-148`).
  Cross-cutting concerns live in the pipeline, not in each handler. First concrete code: the
  `ICommandHandler`/`IQueryHandler` contracts and their decorators in
  [`group-05`](group-05-cqrs-pipeline.md).

- **One shared HTTP middleware pipeline ([ADR-079](https://ivanball.github.io/docs/adr/079-shared-http-middleware-pipeline.html)).** The
  HTTP-side sibling of the decorator chain: every REST/gRPC service host builds its request pipeline
  from one `UseCommonMiddlewarePipeline` call, which fixes the middleware order once (exception
  handler through controllers) with the load-bearing adjacencies commented in code (authentication
  before the rate limiter and before tenant resolution, forwarded headers before both). Conditional
  middleware registers unconditionally and stays inert by config, so hosts differ by configuration,
  not by pipeline shape. Adopted by all seven ADC/Store service hosts, Helpdesk, and the template;
  the gateways and Blazor UI hosts sit deliberately outside it. First concrete code:
  [`group-12`](group-12-api-hosting-mapping.md).

- **Vertical Slice Architecture.** Within a module, a feature is a cohesive slice (command/query +
  handler + validator + DTO + mapper together), not scattered across horizontal `Services/`,
  `Repositories/`, `Validators/` folders. Adding a feature means adding a slice.

- **Modular Monolith → extractable services.** Modules implement a common `IModule` contract and are
  discovered and registered in **dependency (topological) order** by a module loader. Each module can
  later run as its own service host behind a **YARP gateway** without a rewrite, because application
  code talks to abstractions (`IMessageBus`, typed gRPC clients) and the transport choice lives at the
  edges. (ADRs 007 "gRPC extraction", 008 "service-extraction topology".)

- **Cross-service auth without shared secrets ([ADR-004](https://ivanball.github.io/docs/adr/004-authentication-dual-fetch.html)).** Only
  the Identity service ever holds token-signing key material. The moment auth crosses a service
  boundary, tokens are signed asymmetrically (RS256) and every other service validates them via
  **JWKS / OIDC discovery**: `AddForwardedJwtBearer` points the bearer middleware at an authority,
  fetches `/.well-known/openid-configuration`, and follows `jwks_uri` to the published public key.
  So a compromised non-Identity service cannot mint tokens, and key rotation is publish-once at the
  issuer. The issuer is deliberately taken from the discovery document rather than pinned, because
  the internal service-discovery hostname differs from the public gateway origin, and both
  validators pin `ValidAlgorithms` so an attacker cannot force an algorithm swap. Downstream gRPC
  calls forward the already-validated JWT (ADR-007's `JwtForwardingClientInterceptor`). This is the
  auth half of the extraction promise in the previous bullet: token validation survives the
  issuer/validator split without a rewrite.
  *Adoption note (verified by source):* the guarantee is scoped to *cross-service* auth. The
  `JwtSettings.SigningAlgorithm` switch defaults to RS256, and a single-host monolith opts into HS256
  with a shared symmetric secret explicitly
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs:24-29`); MMCA.Helpdesk (the monolith seed) runs issuer-less.
  ADC's Conference, Engagement, and Notification services all validate through the gateway-routed
  discovery path today. First concrete code: [`group-08`](group-08-auth.md).

- **Write-once UI, render everywhere (Blazor + .NET MAUI Hybrid).** A UI page is authored **once** as
  a Razor component in a per-module **Razor Class Library** (`MMCA.ADC.{Module}.UI`, e.g.
  `Conference.UI`'s `EventList.razor`/`EventDetail.razor`). Both the **web** host
  (`MMCA.ADC.UI.Web` / `.Web.Client`, Blazor Server + WebAssembly) and the **.NET MAUI** host
  (`MMCA.ADC.UI`) `ProjectReference` the *same* UI libraries, so one page renders across **Web,
  Android, iOS, macOS, and Windows** with no per-platform reimplementation, MAUI hosts the shared
  components in a `BlazorWebView` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MainPage.xaml:17`, wired by
  `AddMauiBlazorWebView()` in `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs:94`). The only
  platform-specific code is tiny entry
  points (`App`/`AppDelegate`/`MainApplication`, `MauiProgram`). First concrete code: the MAUI
  bootstraps and host shells in [`group-25`](group-25-adc-host-composition.md); the supported
  platforms are the MAUI host's own `TargetFrameworks`
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MMCA.ADC.UI.csproj:7-8`), and the browser engines the E2E
  suite covers (chromium, firefox, webkit) are listed in `MMCA.ADC/AGENTS.md`.

- **Event-driven integration + the Outbox pattern.** When an aggregate changes, its domain events are
  serialized into an `OutboxMessage` row **in the same transaction** as the data, then a background
  processor delivers them at-least-once. This avoids the "save then publish and hope" dual-write bug.
  ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html) "outbox dual-dispatch".)

- **Database-per-service.** Each module/service owns its own SQL database and its own outbox table;
  there is one sealed context class per engine (`SQLServerDbContext`, `PostgreSQLDbContext`,
  `SqliteDbContext`, `CosmosDbContext`) but **one instance per database**. Cross-source
  relationships auto-degrade (the FK is dropped, navigation flows through batch loaders), and the
  outbox is the cross-source consistency mechanism. ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html).)

- **Engine-agnostic entities, the storage provider is a one-token choice ([ADR-018](https://ivanball.github.io/docs/adr/018-polyglot-persistence.html)).** A
  domain entity carries *no* persistence-engine choice; it is a plain class. What decides whether it
  is stored in **SQL Server, PostgreSQL, Cosmos DB, or SQLite** is a single `[UseDataSource(<engine>)]` attribute on
  its `Infrastructure/Persistence/EntityConfiguration/{Entity}Configuration` class, carried for you by
  one of four thin **engine shim** base classes (`EntityTypeConfigurationSQLServer<TEntity, TId>`,
  `...PostgreSQL<...>`, `...Cosmos<...>`, `...Sqlite<...>`). All four derive from a single engine-aware
  `EntityTypeConfiguration<TEntity, TId>` base (which reads the attribute and applies the matching
  table/container/schema/key conventions) over `EntityTypeConfigurationBase<TEntity, TId>`,
  [`group-07`](group-07-persistence-ef-core.md). So **swapping just that base (or attribute) re-points the
  same entity to a different engine** with no configuration-body edits and zero change to the domain,
  application layer, or entity, the engine is resolved up front by the `EntityDataSourceRegistry`, the
  right `DbContext` is built per data source, cross-source relationships auto-degrade, and a cross-source
  filter goes through `CrossSourceSpecification` (so even a "published-event" predicate stays
  translatable). First concrete code: the configuration hierarchy in
  [`group-07`](group-07-persistence-ef-core.md); this is the per-entity half of database-per-service
  ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)) plus the polyglot story ([ADR-018](https://ivanball.github.io/docs/adr/018-polyglot-persistence.html), with PostgreSQL as the fourth engine in [ADR-113](https://ivanball.github.io/docs/adr/113-postgresql-as-a-first-class-engine.html)).
  *Adoption note (verified by source):* this is a real, **tested** capability that no entity routes
  to yet. Today **every entity configuration in ADC derives from the `...SQLServer` base** (ADC runs
  SQL Server only, four databases: `ADC_Identity`, `ADC_Conference`, `ADC_Engagement`,
  `ADC_Notification`, `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:37-40`), and the
  [ADR-018](https://ivanball.github.io/docs/adr/018-polyglot-persistence.html) work shipped the full polyglot machinery (unified base,
  cross-source spec + fitness rule, Cosmos-index skip, SQLite `EnsureCreated`, Cosmos/SQLite Aspire
  helpers, portability tests). An end-to-end trial moving ADC Conference's `Session` to Cosmos and
  `Room` to SQLite was built and tested locally, then **deliberately reverted** to all-SQL-Server
  with every framework extension point kept. Treat Cosmos/SQLite as supported, exercised extension
  points, see the coverage audit's extension-point inventory.

- **The Result pattern.** Expected error paths use a `Result`/`Result<T>` return value carrying
  `Error`s, **not** exceptions. This is the single most pervasive idiom in the codebase, taught in
  full in [`group-01`](group-01-result-error-handling.md) (`ErrorType`, `Error`, `Result`).

- **Soft-delete + audit fields.** Entities are never hard-deleted; an `IsDeleted` flag plus EF global
  query filters exclude them. `CreatedOn/By` and `LastModifiedOn/By` are stamped centrally in
  `SaveChangesAsync`. For genuine erasure (GDPR/CCPA) there is a separate anonymize path. ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html).)
  Since [ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html) the same idea extends to
  an opt-in field-level **audit trail**: its own `SaveChangesInterceptor`, registered after the audit,
  tenant and domain-event interceptors so it diffs freshly stamped values
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs:300-317`), writes per-property `AuditTrailEntries` in the same transaction as
  the data, with `[Pii]` values captured redacted (opt-in twice: `AddAuditTrail` plus an
  `IAuditedEntity` marker per entity; retention is an ADR-074 scheduled purge).

- **Multi-tenancy as a persistence-layer commitment ([ADR-073](https://ivanball.github.io/docs/adr/073-multi-tenancy-model.html)).**
  Tenancy is not per-handler filtering: a second **named** EF query filter, `"Tenant"`, composes by
  AND with the `"SoftDelete"` filter and embeds the executing tenant as a SQL parameter, so one
  cached model per source serves every tenant (a null tenant is the system context and sees all).
  `ITenantContext` resolves claim-then-header behind `TenantResolutionMiddleware`, a dedicated
  `SaveChangesInterceptor` stamps writes and refuses cross-tenant ones, the outbox drains per
  `(source, tenant)` pair, the caching decorators prefix keys with the tenant, and DB-per-tenant is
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
  beside seventeen `int` siblings in the same file (`MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:17,23`, in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/`).
  These are **aliases, not wrapper structs**: the alias is erased at compile time, so it buys
  readability and one-place change, not compile-time protection against passing the wrong same-typed
  ID. (The identifier-alias mechanism is covered with the entity contracts in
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
| 003 | Outbox + in-process dispatch + background processor (at-least-once); since [ADR-100](https://ivanball.github.io/docs/adr/100-outbox-opt-in-resolved-from-messaging-mode.html) the outbox is resolved from the messaging mode (`MessageBus:EnableOutbox` is `bool?`, unset means enabled iff the provider is not `InProcess`) | [g04](group-04-events-outbox.md) |
| 004 | JWKS discovery + fallback for cross-service token validation | [g08](group-08-auth.md) |
| 005 | Soft-delete for lifecycle; `IAnonymizable` + outbox purge for GDPR/CCPA erasure | [g02](group-02-domain-building-blocks.md)/[g24](group-24-identity-module.md) |
| 006 | Database-per-service: each owns its DB + outbox; one sealed context class per engine (`SQLServerDbContext`, `PostgreSQLDbContext`, `SqliteDbContext`, `CosmosDbContext`), one instance per DB | [g07](group-07-persistence-ef-core.md) |
| 007 | `*.Contracts` + typed gRPC clients + `Result`-over-the-wire for synchronous inter-service calls | [g13](group-13-grpc-contracts.md) |
| 008 | One service host per module behind a YARP gateway; transport at the edge keeps extraction reversible | [g16](group-16-aspire-orchestration.md)/[g25](group-25-adc-host-composition.md) |
| 009 | Standard resilience handler on every outbound client; declared RTO/RPO + drilled restore | [g13](group-13-grpc-contracts.md)/[devops-runbooks](devops-runbooks.md) |
| 010 | Every integration event carries a `SchemaVersion`; breaking changes use a new type + upcaster | [g04](group-04-events-outbox.md) |
| 011 | ~~en-US-only i18n is a deliberate non-goal~~ **superseded by [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)** (multi-locale en-US + es) | [g15](group-15-common-ui-framework.md) |
| 012 | gRPC host transport: both consumers now default to `Http2`-only h2c (Profile A); `Http1AndHttp2` survives on the WebSocket hosts only (ADC Notification, which adds a dedicated `Http2` gRPC endpoint beside it, and Store Sales) | [g16](group-16-aspire-orchestration.md)/[g20](group-20-conference-api-grpc.md) |
| 013 | Expected failures are `Result`/`ErrorType` values; only the edge maps to HTTP/gRPC | [g01](group-01-result-error-handling.md) |
| 014 | CQRS decorator chain: FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout -> Transactional -> Handler (queries: the same without Transactional) | [g05](group-05-cqrs-pipeline.md) |
| 015 | Architecture fitness functions: compile-time layer guard + shared architecture rule library | [g29](group-29-testing-infrastructure.md) |
| 016 | Lockstep versioning of every package (one tag, one version, no phased rollout); its MassTransit v8 pin is superseded by ADR-118's 2026-11-23 amendment, which bans MassTransit outright | [devops-cicd](devops-cicd.md) |
| 017 | `[Idempotent]` action filter dedups client retries via an `Idempotency-Key` header (24h replay) | [g12](group-12-api-hosting-mapping.md) |
| 018 | Polyglot persistence: four engines (SQL Server / PostgreSQL / Cosmos / SQLite) behind one entity model, engine via `[UseDataSource]` | [g07](group-07-persistence-ef-core.md)/[g03](group-03-querying-specifications.md) |
| 019 | Layered rate limiting: an always-on global limiter caps only authenticated callers; anonymous/infra traffic is exempted, with output cache + login-protection for the other layers | [g08](group-08-auth.md)/[g12](group-12-api-hosting-mapping.md) |
| 020 | Permission-based authorization: `[HasPermission(...)]` over an `IPermissionRegistry`, opt-in atop RBAC | [g08](group-08-auth.md) |
| 021 | Consumer-side inbox idempotency: `EfInboxStore` dedups broker redeliveries by `MessageId` | [g04](group-04-events-outbox.md) |
| 022 | Browser session-cookie auth: HttpOnly cookies + a non-validating SSR scheme so `[Authorize]` passes on prerender | [g08](group-08-auth.md) |
| 023 | Security-response headers + pluggable CSP (`ICspPolicyProvider`); the baseline CSP omits `script-src`/`style-src` so it cannot break Blazor | [g16](group-16-aspire-orchestration.md)/[g25](group-25-adc-host-composition.md) |
| 024 | Two-channel notifications: a durable `UserNotification` inbox **and** a transient SignalR push, behind `IPushNotificationSender` | [g10](group-10-notifications.md) |
| 025 | Startup warm-up + readiness gating: `WarmupHostedService` + a `ready`-tagged `WarmupReadinessGate` hold `/health/ready` until warm | [g16](group-16-aspire-orchestration.md) |
| 026 | Two-tier caching: a swappable `ICacheService` substrate (Memory/Redis) + an HTTP output-cache edge tier; amended 2026-09-01 with an optional third, client-side tier (`IUiReadCache`, a per-circuit read-through cache over the API client, registered by `AddUIShared` but opt-in per UI service and adopted by no consumer today) | [g09](group-09-caching.md)/[g15](group-15-common-ui-framework.md) |
| 027 | Multi-locale i18n (supersedes 011): en-US + es via `.resx`/`IStringLocalizer`; backend errors localized at the edge by `Error.Code` | [g12](group-12-api-hosting-mapping.md)/[g15](group-15-common-ui-framework.md) |
| 028 | Day/Dark theme: `ThemeService` binds `MudThemeProvider`'s `IsDarkMode`, persisting cookie/localStorage/`PreferredTheme` | [g15](group-15-common-ui-framework.md) |
| 029 | Auth brute-force protection: `ILoginProtectionService` throttles the anonymous surface (email-keyed lockout + per-IP registration cap) | [g08](group-08-auth.md) |
| 030 | Startup sole-migrator: each service self-applies its EF migrations at boot (`DatabaseInitStrategy=Migrate`), no `sqlcmd` backstop | [g07](group-07-persistence-ef-core.md)/[g12](group-12-api-hosting-mapping.md) |
| 031 | Feature-flag management: `[FeatureGate]` (404) + the `IFeatureGated` decorator for one config-driven flag name | [g12](group-12-api-hosting-mapping.md)/[g05](group-05-cqrs-pipeline.md) |
| 032 | ~~Password hashing: PBKDF2-HMAC-SHA512 (600k iters) with by-salt-length migration of legacy records~~ **superseded by [ADR-102](https://ivanball.github.io/docs/adr/102-pbkdf2-only-password-hashing.html)** (PBKDF2-only, the legacy branch deleted) | [g08](group-08-auth.md) |
| 033 | Resource-ownership authorization: `OwnerOrAdminFilter`/`OwnershipHelper` row-scope a single resource beside RBAC | [g08](group-08-auth.md) |
| 034 | Generic entity controllers + dynamic query contract (`EntityControllerBase`; `fields`/filter/sort/paging); the write side (generic create/update/delete, `CrudEntityControllerBase`) is completed by [ADR-099](https://ivanball.github.io/docs/adr/099-generic-write-side-entity-commands.html) | [g12](group-12-api-hosting-mapping.md)/[g03](group-03-querying-specifications.md) |
| 035 | Optimistic concurrency over HTTP preconditions: an `IConcurrencyAware` read DTO carries the `RowVersion` and the GET emits it as a weak `ETag`; a `[SupportsIfMatch]` write must echo it in `If-Match` (no precondition is 428, a stale token is 412 Precondition Failed) | [g07](group-07-persistence-ef-core.md)/[g12](group-12-api-hosting-mapping.md) |
| 036 | External OAuth login (Google/GitHub/Apple): `OAuthControllerBase` swaps a single-use 2-minute code for the local JWT pair (tokens never ride the redirect URL) | [g08](group-08-auth.md)/[g12](group-12-api-hosting-mapping.md) |
| 037 | Field-level encryption at rest: `EncryptedStringConverter` (AES-256-GCM), shipped + tested but **unadopted** (no entity config wires it yet) | [g07](group-07-persistence-ef-core.md) |
| 038 | Supply-chain provenance: SBOM release gate + committed lock files + transitive vuln audit + `packageSourceMapping` | [devops-cicd](devops-cicd.md) |
| 039 | Live channel push: hub `JoinChannel`/`LeaveChannel` groups + `ILiveChannelPublisher` publish ephemeral events over the one notification WebSocket | [g10](group-10-notifications.md)/[g15](group-15-common-ui-framework.md)/[g23](group-23-engagement-live-layer.md) |
| 040 | Authenticated output caching for public reads: `PublicEndpointOutputCachePolicy` stops a Bearer header from bypassing the output cache on `[AllowAnonymous]`, user-independent GETs | [g12](group-12-api-hosting-mapping.md) |
| 041 | Observability strategy: shared OTel baseline + CQRS RED histograms + outbox dead-letter counter + correlation middleware, with head-sampling and poll-span-filter cost knobs | [g16](group-16-aspire-orchestration.md)/[devops-aspire](devops-aspire.md) |
| 042 | Device capability abstraction (MAUI Blazor Hybrid): per-capability contracts + TryAdd null/browser fallbacks + MAUI-native overrides, `IDeepLinkDispatcher`; `MMCA.Common.UI.Maui` is the one MAUI-TFM package, built outside the main solution | [g26](group-26-device-capability-layer.md) |
| 043 | Mobile deep links + app association + native OAuth callback: allow-listed custom-scheme redirect of the single-use code; `assetlinks.json`/AASA served by the UI.Web host | [g12](group-12-api-hosting-mapping.md)/[g26](group-26-device-capability-layer.md) |
| 044 | Native push delivery (third channel, amends 024): `INativePushSender`/`IPushDeviceRegistrar` (Azure Notification Hubs, Null defaults) reach backgrounded/killed apps; non-fatal after the inbox+SignalR legs | [g10](group-10-notifications.md)/[g07](group-07-persistence-ef-core.md) |
| 045 | Managed file storage + avatars: `IFileStorageService` (Azure Blob/Null) + `IImageProcessor` (crop, strip metadata, re-encode); 2 MB in, 256x256 JPEG out, `[Pii]` URL nulled on anonymize | [g07](group-07-persistence-ef-core.md)/[g24](group-24-identity-module.md) |
| 046 | HTTP API versioning: one `AddCommonApiVersioning` (header `api-version`, default 1.0); `ServiceInfoControllerBase` v1.0-deprecated + v2.0 exemplar, fitness-asserted per repo | [g12](group-12-api-hosting-mapping.md)/[g20](group-20-conference-api-grpc.md) |
| 047 | Soft-deleted-user session revocation: `SoftDeletedUserMiddleware` 401s an authenticated caller whose `User.IsDeleted`, via a 30s-cached `ISoftDeletedUserValidator`, bounding the stateless-JWT revocation window | [g12](group-12-api-hosting-mapping.md) |
| 048 | Primitive identifier type aliases: entity IDs are primitives behind per-module `global using {Entity}IdentifierType`, chosen over strongly-typed ID structs (readability + zero EF/serializer friction) | [g02](group-02-domain-building-blocks.md)/[g14](group-14-module-system-composition.md) |
| 049 | Library-scoped `ConfigureAwait(false)` policy: packaged non-UI framework code is build-gated (CA2007 warning for `Source/**` in Common's `.editorconfig` delta, UI packages excluded); protects the MAUI head and any non-ASP.NET consumer from context-capture deadlocks | [devops-cicd](devops-cicd.md) |
| 050 | ~~JWT + single rotating refresh token: a short-lived stateless access token plus one server-stored opaque refresh token per user that rotates on every use (mismatch/expiry revokes + 401); the sliding expiry re-stamps on rotation, and single-token-per-user signs other devices out~~ **superseded by [ADR-097](https://ivanball.github.io/docs/adr/097-multi-device-refresh-sessions.html)** (rotation, reuse detection and sliding expiry survive over per-device rows hashed at rest) | [g08](group-08-auth.md) |
| 051 | Client-side auth token lifecycle across render modes: one `ITokenRefresher` with two head strategies (browser heads refresh through the same-origin proxy per ADR-022; MAUI refreshes directly and persists the rotated pair in OS SecureStorage) | [g15](group-15-common-ui-framework.md)/[g25](group-25-adc-host-composition.md) |
| 052 | ~~Background job execution: work outliving a request runs as a bounded `Channel<T>` plus a `SingleReader` hosted drain, never an untracked `Task` from a controller, so the host can cancel and await it on shutdown; full mode encodes what the work is worth (`DropOldest` vs `Wait`)~~ **superseded by [ADR-121](https://ivanball.github.io/docs/adr/121-ephemeral-in-process-work-queue.html)** | [g23](group-23-engagement-live-layer.md) |
| 053 | Dual-registry package publishing: one tag pushes the same nupkgs to nuget.org (the documented install path) and GitHub Packages (mirror), authenticated keylessly through GitHub OIDC trusted publishing rather than a stored API key | [devops-cicd](devops-cicd.md) |
| 054 | Saga compensation + reconciliation backstop: each workflow step raises a domain event and its compensating action runs in its own handler and DI scope, committing after the originating transaction; idempotency is a persisted aggregate marker written by the same `SaveChanges` as the compensating writes | [g04](group-04-events-outbox.md) |
| 055 | Repository + Specification contract: the read side is ISP-split into `IEntityReader` (id lookups) and `IEntityQuerier` (collections, projections, counts), and a fitness rule fails the build on raw `IQueryable` surfaces in Application code | [g03](group-03-querying-specifications.md)/[g07](group-07-persistence-ef-core.md) |
| 056 | One render mode for the whole routable tree, chosen at the root on the shared `Routes` component: `InteractiveAuto` with prerendering left on, and the resulting SSR-to-interactive double fetch removed in `DataGridListPageBase` through `PersistentComponentState` rather than by weakening the mode | [g15](group-15-common-ui-framework.md) |
| 057 | Expand/contract schema evolution enforced in CI: adding columns, tables and indexes is safe in any release, while a migration added by a PR whose `Up()` drops one fails the merge check unless it carries an `EXPAND-CONTRACT-OVERRIDE` marker, because production rollback is revision-only and never un-migrates | [devops-cicd](devops-cicd.md)/[g07](group-07-persistence-ef-core.md) |
| 058 | Runtime conformance suites shipped in `MMCA.Common.Testing`: seven abstract behavioral bases (problem details, OpenAPI, `/ServiceInfo` versioning, security headers, graceful shutdown, decorator order, gateway hardening) that a host subclasses and that run against a really booted host, picking up where ADR-015's structural fitness tests stop | [g29](group-29-testing-infrastructure.md) |
| 059 | `IModule` is the one composition contract (five members, three defaulted): reflection discovery over the assemblies the host names explicitly (never an AppDomain scan), Kahn topological registration order, and a disabled module represented by null-object stub registrations rather than by absence | [g14](group-14-module-system-composition.md) |
| 060 | Performance-regression gate: a `performance-smoke` job runs the BenchmarkDotNet suite on every code PR and verifies it against a committed `perf-baseline.json` of absolute allocation ceilings plus benchmark-to-benchmark ratio floors; no absolute wall-clock threshold, since a shared runner cannot deliver one | [devops-cicd](devops-cicd.md) |
| 061 | Runtime secrets live in Azure Key Vault and reach each Container App as a `keyVaultUrl` reference resolved by one shared user-assigned managed identity, consumed only through `secretRef` (no inline values); SQL managed-identity auth is staged behind `useManagedIdentitySql`, still false by default | [devops-iac](devops-iac.md) |
| 062 | SLO alerting as code: `sloAlertSpecs` in each consumer's Bicep materializes KQL scheduled query rules (401/499 and hub traffic excluded) on one action group, and a framework test base pairs every alert with a severity-correct `OPERATIONS.md` triage section, failing the build in either direction | [devops-iac](devops-iac.md)/[g29](group-29-testing-infrastructure.md) |
| 063 | WCAG 2.1 AA as a shipped test contract: `AxeOptions.Wcag21Aa` pins the four WCAG tag sets and excludes axe's advisory rules, a violation throws instead of reporting, and the scan is a cross-browser required merge check in Common plus a chromium deploy gate in both apps | [g29](group-29-testing-infrastructure.md)/[devops-cicd](devops-cicd.md) |
| 064 | Deploy preconditions as proof of recency: `dr-freshness`, `load-freshness`, `cross-service-freshness` and `cross-browser-freshness` sit in `deploy.needs` and fail when the newest successful DR drill (8 days), k6 load run (35), broker round-trip (5) or per-engine firefox/webkit E2E leg (10) is older than its window; no successful run at all fails too | [devops-cicd](devops-cicd.md) |
| 065 | Scaffolding templates derived from the reference app: the `dotnet new` pack `MMCA.Templates` (`mmca-app`/`mmca-module`/`mmca-command`/`mmca-query`) is staged at pack time from the MMCA.Helpdesk tree itself (no second copy to drift); generated apps ship `build/add-module.ps1`, which performs the seven wire-ups the template can only print, plus the first migration; a `template-smoke` CI job builds a generated app package-mode and sweeps for residual `Helpdesk`/`Ticket` tokens | [g14](group-14-module-system-composition.md)/[devops-cicd](devops-cicd.md) |
| 066 | Broker transport selection + dev/prod parity: one `IMessageBus` with three `MessageBusProvider` values (`InProcess` for tests and the monolith, RabbitMQ wired by the AppHost's `WithBroker` locally, Azure Service Bus injected by both apps' Bicep in production), identical exponential retry per transport, and a non-gating Service Bus emulator test tier proving the production binding | [g04](group-04-events-outbox.md)/[g16](group-16-aspire-orchestration.md) |
| 067 | Shared Blazor shell + `IUIModule` composition: the framework package ships the router, layout, nav menu and routable shell pages; each module contributes `NavItems`, an `Assembly` for `AdditionalAssemblies` route discovery, and app-bar/layout extension points, enumerated by `Routes.razor` at runtime (the UI-layer counterpart of ADR-059's `IModule`; Helpdesk keeps its own shell) | [g15](group-15-common-ui-framework.md)/[g25](group-25-adc-host-composition.md) |
| 068 | Value objects as validated domain primitives: seven sealed `record` types over an abstract `ValueObject` base, each a private constructor plus a `Result`-returning `Create` factory (fitness-enforced), mapped via `OwnsMoney` or value converters (no schema change); the deliberate opposite of ADR-048's identifier aliases (identifiers cross boundaries, domain values carry invariants) | [g02](group-02-domain-building-blocks.md) |
| 069 | Shared DataProtection key ring for scaled-out hosts: `AddCommonDataProtection` persists the key ring to one Azure blob under `DefaultAzureCredential` so cookies and antiforgery tokens minted by one replica decrypt on another; Key Vault at-rest encryption is a deliberately independent second gate, and absent config is a full no-op (adopted by both ADC and Store) | [g16](group-16-aspire-orchestration.md)/[g08](group-08-auth.md) |
| 070 | Fail-fast configuration contract: every settings section binds through `AddOptions().Bind().ValidateDataAnnotations().ValidateOnStart()` so a misconfigured host refuses to boot instead of failing at first use; consumers read the bound value through `IOptions<T>` of the concrete settings class, with no separate facade type to keep in sync | [g12](group-12-api-hosting-mapping.md)/[g14](group-14-module-system-composition.md) |
| 071 | Barcode scanning + QR display, split by what each depends on: `QrCodeImage` is a plain shared component (QRCoder PNG as a data URI, no device needed), while camera reads go through `IBarcodeScannerService`, an ADR-042 capability (never throws, `null` = cancelled/denied/unsupported) with a TryAdd null fallback and a ZXing.Net.MAUI implementation, opt-in per head | [g26](group-26-device-capability-layer.md)/[g15](group-15-common-ui-framework.md) |
| 072 | QR badge check-in + points gamification (ADC): the badge QR carries an opaque server-verified `Guid` (revocable by one `Regenerate()`), one `CheckIn` aggregate with Event/Session/Sponsor scopes behind filtered unique indexes, and an append-only points ledger whose unique `(UserId, ActivityType, SubjectKey)` index is both the redelivery-idempotency guard and the anti-farming rule | [g22](group-22-engagement-module.md)/[g17](group-17-conference-domain.md) |
| 073 | Multi-tenancy (shared-schema + DB-per-tenant): a second named EF query filter `"Tenant"` composes by AND with `"SoftDelete"`; `ITenantContext` resolves claim-then-header behind `TenantResolutionMiddleware`, a dedicated interceptor stamps writes and refuses cross-tenant ones, and DB-per-tenant is a per-tenant connection-string override (Helpdesk is the reference adopter) | [g07](group-07-persistence-ef-core.md)/[g12](group-12-api-hosting-mapping.md) |
| 074 | Recurring job scheduler: durable multi-replica-safe cron built on the outbox claim-lease idiom (not Hangfire/Quartz); `IScheduledJob` resolved scoped per execution, a `ScheduledJobEntry` store on the Default source, Cronos parsing, smart-wait runner via `TimeProvider`; missed schedules run once then advance | [g04](group-04-events-outbox.md) |
| 075 | Audit trail: a third `SaveChangesInterceptor` (registered last, so it diffs freshly stamped values) writes per-property `AuditTrailEntries` in the **same transaction** as the data; opt-in twice (`AddAuditTrail` + `IAuditedEntity` per entity), `[Pii]` values captured redacted, retention via an ADR-074 scheduled purge | [g07](group-07-persistence-ef-core.md) |
| 076 | Data-subject export (DSAR) contract: `ExportUserDataHandlerBase` mirrors the delete handler's ownership gate, fans out to registered `IUserDataExportSection`s, and assembles a versioned JSON export; per-section failure degrades to `Available = false` rather than failing the request, because a DSAR is a legal deadline | [g24](group-24-identity-module.md)/[g12](group-12-api-hosting-mapping.md) |
| 077 | HybridCache substrate (amends 026): `AddCommonHybridCache` swaps `ICacheService` to L1 in-process + L2 distributed under a **disjoint `{prefix}hc:{key}` keyspace**, making the two-serialization-formats-in-one-keyspace failure impossible rather than unlikely; `IncrementAsync` bypasses L1 to keep counter semantics | [g09](group-09-caching.md) |
| 078 | CSV export as a dedicated `[HttpGet("export")]` endpoint on `EntityControllerBase`, not content negotiation (the output cache does not vary by `Accept`); page-loops the capped query pipeline and streams up to `MaxExportRows`, announcing the ceiling in an `X-Export-Row-Limit` header and marking truncation with a trailing `# export truncated at N rows` comment row; RFC 4180 writer in-house | [g12](group-12-api-hosting-mapping.md)/[g03](group-03-querying-specifications.md) |
| 079 | Shared HTTP middleware pipeline: `UseCommonMiddlewarePipeline` fixes one middleware order for every REST/gRPC host (exception handler through controllers), with the load-bearing adjacencies commented in code; conditional middleware registers unconditionally and stays inert by config (the ADR-014 decorator-order sibling, for the HTTP side) | [g12](group-12-api-hosting-mapping.md) |
| 080 | Rollout + automatic revision rollback: both consumer deploys end in a post-deploy smoke gate asserting expected status codes; on failure every container app walks back to its previous revision (`az containerapp revision copy`); rollback is revision-only by construction, schema is never reverted (ADR-030/057) | [devops-cicd](devops-cicd.md) |
| 081 | Cost baseline as a deploy gate: a read-only `cost-guard` workflow in `deploy.needs` asserts the production footprint still matches its baseline (replica caps + accepted SQL tiers), so an un-reverted manual surge blocks the next deploy; it never mutates anything | [devops-cicd](devops-cicd.md)/[devops-iac](devops-iac.md) |
| 082 | Two-tier cross-origin posture: service hosts get named allow-listed CORS policies from one `AddCommonCors` (origins from config, empty by default), selected inside the shared pipeline; the gateways get a default policy restricting only origins, because a reverse proxy must forward arbitrary client headers | [g12](group-12-api-hosting-mapping.md)/[g16](group-16-aspire-orchestration.md) |
| 083 | CRUD lifecycle event taxonomy: one `EntityChangedEvent<TId>` base (a `DomainEntityState` discriminator + the entity id) replaces per-entity Created/Updated/Deleted triples; business state-machine transitions deliberately keep their own event types, and the discriminator rides integration events as a frozen wire field | [g04](group-04-events-outbox.md)/[g02](group-02-domain-building-blocks.md) |
| 084 | Stripe webhook ingress contract (Store Sales): an anonymous raw-body POST verified by `Stripe-Signature` whose status code encodes ACCEPTED-vs-PROCESSED, not success/failure; 400 only when the event cannot be accepted at all, because rejections make Stripe retry and eventually disable the endpoint; post-acceptance failures log and return 200 with ADR-054's reconciliation as backstop | [g04](group-04-events-outbox.md)/[g12](group-12-api-hosting-mapping.md) |
| 085 | Identifier type aliases revisited (revisits 048): the wrapper-struct alternative is re-evaluated, priced (48 aliases, 46 of them `int`; 3,767 lines across 1,192 files to migrate, recounted 2026-09-19) and deferred again, now behind three named revisit triggers instead of an open-ended "not now" | [g02](group-02-domain-building-blocks.md)/[g14](group-14-module-system-composition.md) |
| 086 | Process manager deferred (relates to 054): a documented deferral shipping no code; records the shape a durable coordinator would take (framework code over `IMessageBus` and ADR-114's internal-command queue, per-instance state + deadlines) and the build trigger (3+ steps across 2+ services, state that fits no aggregate, a per-instance deadline); ADR-054's compensation + sweep suffice until then | [g04](group-04-events-outbox.md) |
| 087 | Broker poison-message handling (amends 009): transport-aware second-level redelivery (opt-in on RabbitMQ, native on Azure Service Bus), an auto-registered `FaultIntegrationEventConsumer<TEvent>` that makes an exhausted message visible but never replays it (meter `MMCA.Common.Broker`), and a circuit breaker on the outbox broker publish only; a per-query DB breaker is rejected (does not compose with EF's execution strategy) | [g04](group-04-events-outbox.md)/[g07](group-07-persistence-ef-core.md) |
| 088 | Gateway edge responsibilities (extends 019): the edge owns three cross-cutting behaviors via `MMCA.Common.Aspire`: `GatewayCorrelationMiddleware` ensures + forwards `X-Correlation-ID`, per-client-IP rate limiting that deliberately includes anonymous callers (inverting ADR-019's exemption), and downstream health probes on the `Ready` tag only; edge JWT pre-validation is declined with a trigger | [g16](group-16-aspire-orchestration.md) |
| 089 | Gateway topology owned by configuration (amends 008): the route table moves out of `MapForwarder` code into YARP `ReverseProxy` configuration as the single route source, with `RouteMapTests` as a drift gate in both consumers and the per-destination HTTP version policy (ADR-012 profiles) in cluster config; the AppHost/bicep keep address books, not route tables | [g16](group-16-aspire-orchestration.md) |
| 090 | Event upcaster registration extension point (completes 010): `IEventUpcaster<TSource, TTarget>` in the Application layer plus an `EventUpcasterRegistry` that chains V1 to V2 to V3 to the terminal contract and re-stamps `MessageId`/`DateOccurred` after every hop, so inbox dedup survives upcasting; both delivery paths consult it, and a duplicate/self-map/cycle throws at host start | [g04](group-04-events-outbox.md)/[g05](group-05-cqrs-pipeline.md) |
| 091 | Cache-backed password reset (extends 029/032): the reset credential is one `ICacheService` record (256-bit token, only its SHA-256 stored, 30-minute TTL, single live token per address, 5 validation attempts, 3 requests per 60 minutes) rather than three columns on the user row, and `ForgotPasswordHandlerBase` returns success on every path so the endpoint is not an account-enumeration oracle | [g08](group-08-auth.md)/[g14](group-14-module-system-composition.md) |
| 092 | Core Web Vitals budget as a shipped test contract and deploy gate: `WebVitalsCollector` installs `PerformanceObserver` hooks as a Playwright init script, `WebVitalsBudget` defaults to the good band (LCP 2500, FCP 1800, TTFB 800 ms, CLS 0.1, INP 500), a breach throws naming the page, and both apps' assertions ride the chromium `e2e-gate` | [g29](group-29-testing-infrastructure.md)/[devops-cicd](devops-cicd.md) |
| 093 | Container image build posture: eleven four-stage Dockerfiles where the GitHub Packages token is a BuildKit secret (never an `ARG`/`ENV`), there is deliberately no separate `dotnet build` stage (publish re-restores; the RID split made every image compile twice, about 75 s), and `PublishReadyToRun=true` on the nine service/gateway images only; every base image is digest-pinned and every final stage runs as a non-root user (`USER $APP_UID`) | [devops-aspire](devops-aspire.md)/[devops-cicd](devops-cicd.md) |
| 094 | Client-side entity data-access contract (the calling half of 034): hand-written typed bases in `MMCA.Common.UI` (`AuthenticatedServiceBase` + `EntityServiceBase<TEntityDTO, TIdentifierType>`), no generated client; the user-facing Polly retry lives in the client base rather than in ADR-009's resilience handler, and ADR-017's `Idempotency-Key` is minted client-side for creates only and held constant across the retry burst | [g15](group-15-common-ui-framework.md)/[g12](group-12-api-hosting-mapping.md) |
| 095 | Uniqueness under soft delete: `SoftDeleteUniqueIndexConvention`, registered once in `ApplicationDbContext.ConfigureConventions`, filters every unique index on a non-owned `IAuditableEntity` to live rows, so a deleted record stops occupying its unique slot forever; a hand-authored filter wins, `HasSoftDeleteFilter` is the manual extension point, and Cosmos is a no-op | [g07](group-07-persistence-ef-core.md) |
| 096 | Best-effort side-effect contract: one `BestEffort.ExecuteAsync(operation, logger, action, ct)` helper awaits the side effect and turns any failure into exactly one Warning plus one `besteffort.dispatch.failed` increment on its own `MMCA.Common.BestEffort` meter; caller cancellation is rethrown rather than swallowed, and the operation name stays a low-cardinality constant | [g03](group-03-querying-specifications.md)/[g22](group-22-engagement-module.md) |
| 097 | Multi-device refresh sessions (supersedes 050): refresh tokens become rows in a `RefreshSessions` table, one per signed-in device, stored as an unsalted SHA-256 hex digest (every lookup is by hash and the input is 64 bytes of CSPRNG output), chained on rotation via `ReplacedByTokenHash`; `RefreshSession` is a flat framework record (no audit stamps, no soft delete, no concurrency token, because a revoked row must stay findable for the reuse check), `IRefreshSessionStore` is the persistence contract and `RefreshSessionCleanupService` sweeps expired rows | [g08](group-08-auth.md)/[g07](group-07-persistence-ef-core.md) |
| 098 | Aspire for orchestration, not for testing or production dashboards: each AppHost composes the local stack and every host calls `AddServiceDefaults`/`MapDefaultEndpoints`, but integration testing stays `WebApplicationFactory` + Testcontainers (`SqlServerIntegrationTestFixtureBase<TEntryPoint>` per service, `CrossServiceFixtureBase` for the three-host tier) and `DistributedApplicationTestingBuilder` stays out; production observability is Application Insights, not the Aspire dashboard | [devops-testing](devops-testing.md)/[g29](group-29-testing-infrastructure.md)/[devops-aspire](devops-aspire.md) |
| 099 | Generic write-side entity commands (the half 034 left at create and delete): the module writes one `IEntityUpdateApplier<TEntity, TUpdateRequest, TIdentifierType>.ApplyAsync` that calls the aggregate's own guarded methods, so invariants and events keep exactly one home; `UpdateEntityCommand` carries id, request and `RowVersion` and reuses the existing concurrency/idempotency markers, `MutateEntityHandlerCore` hosts the shared load-apply-save sequence, and `CrudEntityControllerBase` exposes it over HTTP | [g05](group-05-cqrs-pipeline.md)/[g12](group-12-api-hosting-mapping.md) |
| 100 | Outbox resolved from the messaging mode (amends 003, on the rule 021 set for the inbox): `MessageBus:EnableOutbox` is `bool?`, `IsOutboxEnabled` resolves unset as `Provider != InProcess`, an explicit value wins in both directions; on the disabled path `AddInfrastructure` registers neither `OutboxProcessor` nor `OutboxCleanupService` and adds `OutboxDisabledNoticeService` instead, the schema is kept, and the one combination that cannot work (a broker with the outbox off) is refused at startup | [g04](group-04-events-outbox.md)/[g14](group-14-module-system-composition.md) |
| 101 | `MMCA.Common` metapackage (the Core 6): one `PackageReference` in place of the six a standard host always takes (Shared, Domain, Application, Infrastructure, API, Aspire), ordered so the bundle reads as the architecture it installs; it ships no assembly (`IncludeBuildOutput=false`, NU5128 suppressed in that project alone) and is versioned by the same release tag, so it releases in lockstep to both registries | [devops-cicd](devops-cicd.md) |
| 102 | ~~PBKDF2-only password hashing (supersedes 032): one `PasswordHasher`, PBKDF2-HMAC-SHA512 at a fixed 600,000 iterations, no legacy branch~~ **superseded by [ADR-133](https://ivanball.github.io/docs/adr/133-versioned-password-hash-work-factor.html)** (versioned hash that records its own work factor) | [g08](group-08-auth.md) |
| 103 | bUnit component-test tier as a package: `MMCA.Common.Testing.UI` ships `BunitComponentTestBase`, which fixes once the choices every consumer UI test tree would otherwise re-derive (bUnit v2 on the xUnit v3 / Microsoft Testing Platform line, `BunitContext` and `Render<T>` isolated behind `RenderUnderTest`/`RenderAs`, the MudBlazor service set and the JS-interop stubs), so a move off that bUnit line changes one file | [g29](group-29-testing-infrastructure.md) |
| 104 | Plain enums by default, `Enumeration<T>` opt-in: a bounded set is a plain C# enum unless a member must carry data or behavior; the shipped smart-enum base discovers `public static readonly` members once by `DeclaredOnly` reflection, freezes per-type value and case-insensitive name lookups, returns `Result` from `FromValue`/`FromName` (013), uses type-guarded equality that deliberately declines `IEquatable<T>`, and does not derive from `ValueObject` | [g02](group-02-domain-building-blocks.md) |
| 105 | Data residency as a build gate: `DataResidencyTestsBase` (one `[Fact]`, rubric section 30) parses the region where a repo actually provisions PII-bearing storage from that repo's own infrastructure source of truth (ADC from the `SQL_LOCATION_OVERRIDE` default in `deploy.yml`, Store from its DR runbook) and fails the build unless `PRIVACY.md` states it, with a per-repo denylist that blocks a stale or copied region claim | [g29](group-29-testing-infrastructure.md)/[devops-cicd](devops-cicd.md) |
| 106 | Extension members as the public DI surface: the framework's entire `Add*` registration surface is written as C# `extension(T)` blocks inside static classes under `LangVersion preview` in all four repos (86 blocks in the framework, 24 of them `extension(IServiceCollection services)`, measured 2026-09-19); the call site is indistinguishable from a classic extension method and the compiler-emitted classic static method keeps the choice reversible, with the public-API baselines recording both shapes | [g14](group-14-module-system-composition.md) |
| 107 | `ExecuteInTransactionAsync` is a re-entrant, retriable, commit-once unit: an inner call joins the ambient transaction instead of nesting, the whole delegate retries under EF's execution strategy with a change-tracker reset per attempt, a failed `Result` rolls back exactly like a throw, and a commit whose outcome cannot be known surfaces as `TransactionCommitAmbiguousException` naming what each physical source did | [g07](group-07-persistence-ef-core.md)/[g05](group-05-cqrs-pipeline.md) |
| 108 | One cross-replica mutual-exclusion primitive, `IDistributedLock` (`TryAcquireAsync(key, ttl, wait)`): non-reentrant, TTL-bounded, explicitly best-effort, owner-scoped idempotent release; Redis-backed where a connection exists, a warn-once process-local fallback where not; it collapses duplicate work and is never the only guard on an invariant persistence can enforce | [g05](group-05-cqrs-pipeline.md)/[g14](group-14-module-system-composition.md) |
| 109 | Feature-by-folder as an enforced convention: the aggregate names the first folder level in Domain/Application/Shared, a technical root then the aggregate in UI/API/Infrastructure, at most twelve direct code files per folder, namespaces follow folders, and a layout change ships as a breaking release with a migration map (`FolderWidthTestsBase` enforces the cap in every repo) | [g29](group-29-testing-infrastructure.md) |
| 110 | Rubric v2 keeps 34 categories with stable numbering, replacing the two overlap-heavy ones in place: section 10 becomes Messaging & Integration Architecture and section 16 becomes AI-Native Application Architecture (N/A until a product feature calls a model), with criteria added to eleven others | [99-coverage-audit](99-coverage-audit.md) (rubric matrix; every chapter tag carries the v2 names since the 2026-09-05 retag), [g04](group-04-events-outbox.md) (section 10), [g19](group-19-conference-infrastructure.md) (section 16) |
| 111 | AI session scoring governed as a production dependency: the model call sits behind `IAiScoringService` (declared in Application, carrying `ModelId` + `PromptVersion`, both persisted with every score), a golden-replay + prompt-contract evaluation suite is a deploy precondition, the untrusted half of the prompt is delimited, escaped and redacted, the response is schema-constrained, and token spend is metered and alerted against a budgeted ceiling | [g18](group-18-conference-application.md)/[g19](group-19-conference-infrastructure.md)/[devops-cicd](devops-cicd.md) |
| 112 | Catalog owns effective pricing: an admin-managed variant discount is a variant-level owned `ValueObject` (`VariantDiscount`: percentage off or special price, an optional inclusive-start / exclusive-end window, a 50-char label) flattened onto the variant row rather than a Promotion aggregate; Catalog computes the effective price and Sales snapshots it at checkout | [g02](group-02-domain-building-blocks.md) (the `ValueObject` base only; the Store worked example sits outside this guide's two codebases) |
| 113 | PostgreSQL as a fourth first-class engine: `DataSource.PostgreSQL` is appended to the enum, a sealed `PostgreSQLDbContext` sits over the abstract `ApplicationDbContext` per ADR-006, and `EntityTypeConfigurationPostgreSQL` mirrors the SQL Server footprint one for one, differing only where the server forces a difference | [g07](group-07-persistence-ef-core.md) |
| 114 | Internal commands, a durable job queue on the outbox's machinery: deferred work is an ordinary CQRS command marked `IInternalCommand`, scheduled into a per-source `InternalCommands` table by `IInternalCommandScheduler` and executed later by `InternalCommandProcessor` through the normal decorator pipeline, with dead-lettering and an administration surface | [g14](group-14-module-system-composition.md)/[g07](group-07-persistence-ef-core.md)/[g18](group-18-conference-application.md) |
| 115 | Strongly typed identifiers opt in, aliases stay the default: `IStronglyTypedId<TSelf, TValue>` plus a two-line record declaration, with the EF value converter and comparer, model configuration, filter strategy and OpenAPI schema transformer shipped complete; no existing entity, consumer or test migrates and nothing pushes a consumer toward a wrapper | [g08](group-08-auth.md)/[g07](group-07-persistence-ef-core.md)/[g03](group-03-querying-specifications.md)/[g12](group-12-api-hosting-mapping.md) |
| 116 | Identity completions as opt-in bases, not features: two-factor (`ITwoFactorService` plus a challenge step), email confirmation, operator-editable stored permission grants (`IPermissionGrantStore`, `IPermissionCatalog`) and the user/role administration API (`UsersAdminControllerBase`, `RolesAdminControllerBase`) ship as contracts and abstract bases behind their own `Add*` calls; a consumer that adopts none observes no change | [g08](group-08-auth.md)/[g14](group-14-module-system-composition.md)/[g12](group-12-api-hosting-mapping.md)/[g15](group-15-common-ui-framework.md) |
| 117 | AppHost integration testing as a shipped package: `MMCA.Common.Testing.Aspire` gives a consumer's smoke tier `AppHostFixtureBase<TAppHost>` (one collection fixture, per-resource readiness waits) and a named skip when a precondition is missing, so the composition itself is asserted rather than only type-checked | [g29](group-29-testing-infrastructure.md)/[g16](group-16-aspire-orchestration.md)/[devops-testing](devops-testing.md) |
| 118 | Message transport library policy (amended 2026-11-23, exit executed): MassTransit is banned (`DependencyVersionTestsBase` fails the build on any `MassTransit*` pin) and the framework runs its own transports over the broker SDKs behind `IMessageBus`; the outbox and inbox stay custom, which is what kept the swap to one release | [g04](group-04-events-outbox.md)/[g29](group-29-testing-infrastructure.md) |
| 119 | Delete behavior is an explicit business rule: `RestrictDeleteByDefaultConvention` sets Restrict on every relationship nobody configured when the model is finalized, a cascade is an opt-in with a stated reason, and the finished model records which of the two each foreign key is | [g07](group-07-persistence-ef-core.md) |
| 120 | Governed language-model boundary: `MMCA.Common.AI` owns the LLM call as one optional package, the provider half is the official SDK's `IChatClient` adapter, governance is a pipeline of delegating clients (`BoundedChatClient` bounds, `UsageRecordingChatClient` meters), prompts are versioned `PromptContract`s the framework hashes, and tools are off until a host turns them on | [g27](group-27-common-ai-integration.md) |
| 121 | Ephemeral in-process work queue (supersedes 052): best-effort work owned by one process runs as a bounded 1024-item `Channel<T>` singleton (`DropOldest`, the one full mode) plus a `SingleReader` hosted drain the host cancels and awaits, `TryWrite` always succeeds, nothing starts an untracked `Task` from a request, and nothing that must run lands here | [g23](group-23-engagement-live-layer.md) |
| 122 | Dev-only relaxations are environment-gated and fail closed: `SensitiveDataLoggingGate`, `SmtpTransportSecurity` and the AI telemetry gate apply a relaxation only when the environment is positively identified as Development; an absent or unparseable environment yields the production posture | [g07](group-07-persistence-ef-core.md)/[g14](group-14-module-system-composition.md)/[g27](group-27-common-ai-integration.md) |
| 123 | Speaker-published session materials: `SessionAsset` is its own Conference aggregate (a server-minted GUID id, plain `EventId` / `SessionId` keys, not a child of the Sessionize-synced `Session`), written by the session's own speakers or an organizer, stored public-read under an unguessable blob name, and admitted only by the framework's byte-level `DocumentContentSniffer` gate | [g17](group-17-conference-domain.md)/[g18](group-18-conference-application.md)/[g21](group-21-conference-ui.md) |
| 124 | The server-rendered Blazor UI host is its own hardened edge, because it is a separate origin the Gateway limiter never sees: `BoundedCircuitHandler` (a singleton so one count spans the replica) refuses circuits past `MaxActiveCircuits`, and `UiRateLimitingSettings` puts a fixed-window limiter on the page and negotiate endpoints, both bound from host-owned configuration sections | [g15](group-15-common-ui-framework.md)/[g25](group-25-adc-host-composition.md) |
| 125 | Parameterized SQL only: hand-written SQL has exactly one door, `IRawSqlQueryExecutor`, whose two entry points accept `FormattableString` and nothing else (a concatenated statement does not compile), `EFRawSqlQueryExecutor` names the relational-only limit, and `RawSqlConventionTestsBase` bans the four `*Raw` EF members in module code as a fitness gate | [g07](group-07-persistence-ef-core.md)/[g29](group-29-testing-infrastructure.md) |
| 126 | Event sourcing is not adopted: aggregates stay current-state EF rows that raise domain events for notification, carry audit fields and soft-delete, so no repository gains an event store, per-aggregate stream, projection layer or rehydration path | [g02](group-02-domain-building-blocks.md)/[g04](group-04-events-outbox.md) |
| 127 | The actor model is not adopted: per-entity state stays in the owning module's database behind optimistic concurrency, read pressure stays on the caching tiers, and live fan-out stays on the notification hub, with no actor runtime as a hosting layer | [g07](group-07-persistence-ef-core.md)/[g09](group-09-caching.md)/[g10](group-10-notifications.md) |
| 128 | Time as an input: Domain and Application code never reads the ambient clock (`DateTime.UtcNow`, `Now`, `Today`, `DateTimeOffset.UtcNow`, `Now`); handlers inject `TimeProvider` and pass the instant into the domain, `BaseDomainEvent.DateOccurred` is the single exemption, and an IL-scanning fitness base (`ClockReadTestsBase`) enforces it | [g29](group-29-testing-infrastructure.md) |
| 129 | The tactical aggregate contract: entities are sealed classes over `BaseEntity` / `AuditableBaseEntity` / `AuditableAggregateRootEntity`, built only through a `Create` returning `Result<T>`, with private setters, child access through the root and invariants in static `*Invariants` classes; `EntityConventionTestsBase` gates construction, encapsulation and placement | [g29](group-29-testing-infrastructure.md) |
| 130 | Per-engine data source strategy: one internal `IDataSourceEngine` per engine (SQL Server, PostgreSQL, SQLite, Cosmos DB) behind the static `DataSourceEngines.For(DataSource)` registry, so call sites read engine facts instead of branching on the `DataSource` enum, with `DataSourceBranchingFitnessTests` as the gate | [g07](group-07-persistence-ef-core.md)/[g29](group-29-testing-infrastructure.md) |
| 131 | Same-origin API proxy (backend-for-frontend): an opt-in `AddCommonSameOriginApiProxy` plus `MapCommonSameOriginApiProxy` serves `/api/**` on the UI host's own origin and forwards to the gateway through YARP, attaching the bearer from the HttpOnly session cookie so no browser script ever holds an API token | [g15](group-15-common-ui-framework.md)/[g08](group-08-auth.md)/[g12](group-12-api-hosting-mapping.md) |
| 132 | Build strictness: all four repos treat compiler and code-analysis warnings as errors, run the five analyzer packages from root props with every analyzer diagnostic defaulting to error severity through the shared `.editorconfig` baseline, and give each CI test run a `--minimum-expected-tests` floor so a silently skipped tier fails instead of passing empty | [devops-cicd](devops-cicd.md)/[devops-testing](devops-testing.md) |
| 133 | Versioned password hash work factor (supersedes 102): `PasswordHasher` writes a 69-byte hash (a `0x01` version byte, a 4-byte big-endian iteration count, then the 64-byte PBKDF2-HMAC-SHA512 digest) at 210,000 iterations; a bare 64-byte legacy hash still verifies at 600,000, and `NeedsRehash` lets a successful sign-in upgrade any hash not at the current format and count | [g08](group-08-auth.md) |
| 134 | Cloud-neutral core with vendor adapter packages: the core packages reference no cloud SDK; `MMCA.Common.Azure`, `MMCA.Common.Aws` and `MMCA.Common.Gcp` (plus `MMCA.Common.Testing.Azure`) each implement the provider-neutral abstractions behind one opt-in registration call per capability, a no-op until its configuration key is set | [g28](group-28-common-cloud-provider-adapters.md)/[g14](group-14-module-system-composition.md) |
| 135 | One application namespace isolates shared infrastructure keyspaces: `ApplicationNamespace.Resolve` (`Application:Namespace`, else the host application name, else `app`, sanitized and never empty) prefixes the distributed cache and lock keys, rate-limit counters, the Redis output-cache store, the SignalR backplane and broker endpoint names, so isolation is the default | [g14](group-14-module-system-composition.md)/[g09](group-09-caching.md) |
| 136 | Installable web app through a framework service worker that never caches a page: `app.MapCommonServiceWorker()` serves a version-stamped `/service-worker.js` that handles GET navigations only, network first with navigation preload, and falls back to a precached script-free offline page; the framework ships the mechanism and each host supplies its own app identity | [g15](group-15-common-ui-framework.md) |
| 137 | Read-only view-as support access, off by default (`ViewAs:Enabled`): `POST {userId}/view-as` needs `users:view-as` on top of `users:manage` plus a 10 to 500 character reason, mints an at most 15-minute, never-renewed token carrying `act_sub` that reads only (enforced at the HTTP method and at the command), and records each grant as a row the viewed user sees in their sign-in history | [g08](group-08-auth.md)/[g24](group-24-identity-module.md)/[g15](group-15-common-ui-framework.md) |
| 138 | MCP endpoint over module queries: the opt-in `MMCA.Common.Mcp` package is the only reference to the official MCP C# SDK; `AddCommonMcpServer` plus `MapCommonMcp` (and `Mcp:Enabled`) expose read-only tools over the existing query handlers, each governed by configuration, permission and rate limit, and startup is refused when a description hides text or a tool leaves its access (`[McpToolPublic]` or `[McpToolPermission]`) undeclared | [g27](group-27-common-ai-integration.md)/[g20](group-20-conference-api-grpc.md) |
| 139 | Passkeys (WebAuthn) as an opt-in sign-in and second factor: `MMCA.Common.Passkeys` is the only reference to Fido2NetLib, behind the core `IPasskeyCeremony` (held there by `EnforcePasskeysBoundary` at build time and `PasskeysIsolationTests` at test time); credentials live in a gated framework table, a passkey sign-in mints the normal token pair with `mfa=passkey`, and registering one needs an interactive sign-in under ten minutes old (the `auth_time` claim); web heads only | [g08](group-08-auth.md)/[g24](group-24-identity-module.md)/[g26](group-26-device-capability-layer.md) |
| 140 | Machine clients through the OAuth 2.0 client credentials grant, off by default (`MachineClients:Enabled`): each client is backed one to one by its own service-account user created through a consumer-supplied `IServiceAccountProvisioner`, receives a short-lived token whose permissions come from that user's role, never signs in interactively, is revoked by writing the soft-deleted marker, and can never be backed by a role that could escalate | [g08](group-08-auth.md)/[g24](group-24-identity-module.md) |
| 141 | Two .NET framework lines from one tree: libraries multi-target `net10.0;net11.0` from `build/Frameworks.props` and every package ships both assets under one version, an application switches with `MmcaNet` (default `net11.0`) and never multi-targets, and version-specific code is forward-only (`#if NET11_0_OR_GREATER` with the existing code as the `#else`) | [devops-cicd](devops-cicd.md) |
| 142 | Outbound webhooks, off unless the host calls `AddWebhooks` and sets `Webhooks:Enabled`: `AddWebhookEvent<TEvent>` publishes one integration event contract under one webhook type name (the whole event is the payload), deliveries are HMAC-signed and scheduled as internal commands on a dedicated delivery lane so they never delay other internal commands, and an outbound address policy is enforced at validation time and again at connect time | [g04](group-04-events-outbox.md)/[g07](group-07-persistence-ef-core.md) |
| 143 | Process-manager primitive: a long-running flow whose state fits one aggregate derives `ProcessManagerAggregateRoot<TId>` (behaviour only, no column, so no table, migration or configuration key), a base handler runs one process step per domain event, and timeouts ride consumer-owned internal commands that the aggregate itself decides through `DecideTimeout` | [g04](group-04-events-outbox.md) |
| 144 | Offline writes and delta reads, both opt-in: `AddOfflineWriteQueue` plus one `IOfflineWriteHandler` per write kind keeps an unsent write in the device's local store (`localStorage` in the browser, files on MAUI), scoped per user with a coalesce key and a cap of 200 pending writes, and a change feed on `EntityControllerBase` (`[SupportsChangeFeed]`) returns the rows changed since a point in time with soft-deleted rows as tombstones | [g15](group-15-common-ui-framework.md)/[g03](group-03-querying-specifications.md)/[g12](group-12-api-hosting-mapping.md) |
| 145 | Opt-in cursor paging: `[SupportsCursorPaging]` adds `GET {controller}/cursor` (a keyset read over one sort column validated against the response contract, page size clamped rather than rejected) beside the unchanged offset `paged` read, which stays the grid's read because it gives random access and a total | [g03](group-03-querying-specifications.md)/[g12](group-12-api-hosting-mapping.md) |
| 146 | UI page bases own the plumbing, pages own the model and the service call: `CancellablePageBase` owns the page-scoped `PageToken` and disposal, `CreatePageBase` the dirty flag, the kept save result and one fixed submit sequence, and `DataGridListPageBase<TDto>` gains a before-fetch hook and a phone fetcher for the list shell | [g15](group-15-common-ui-framework.md)/[g21](group-21-conference-ui.md) |
| 147 | Test gaps found by risk ratchets and traceability fitness functions: the shared `coverage-ratchet` action fails only on NEW risk against committed baselines that only shrink (`check: crap` fails a new method above CRAP 30 or a baselined one whose CRAP rose), and three fitness bases plus a route recorder apply the same only-shrinks rule to traceability | [g29](group-29-testing-infrastructure.md)/[devops-cicd](devops-cicd.md) |
| 148 | An optional framework table (job store, change trail, refresh sessions, permission grants, view-as grants, feature-flag overrides, passkeys, machine clients, webhook subscriptions) is an `IModelContributor` registered by its feature's own `AddX` call: `AppliesTo` gates it per physical data source, `Phase` places it before or after the entity passes, and the base context runs whatever applies without knowing any of them by name | [g07](group-07-persistence-ef-core.md) |
| 149 | Crypto agility for token signing: outside Development a host refuses to start with any configured RSA key (signing, validation, JWKS or additional) below `Jwt:MinimumRsaKeySizeBits` (default 3072, never below 2048) or any EC key not on P-384; keys rotate by `kid` with the outgoing public key published beside the new one, and discovery advertises the algorithms actually configured, so a later algorithm change is a configuration step | [g08](group-08-auth.md)/[g12](group-12-api-hosting-mapping.md) |
| 150 | Authenticated origin on background hops: the user, roles, permissions and tenant that a broker message, an outbox row or an internal-command row carries are signed with HMAC-SHA256 under a named key when written and verified before they are restored; `MessageBus:OriginSigning` runs `Off`, `Permissive` (the default) or `Enforce`, and under `Enforce` a message that fails is dead-lettered while a row runs without its captured identity | [g14](group-14-module-system-composition.md)/[g07](group-07-persistence-ef-core.md) |

The canonical index for the full set can be found at <https://ivanball.github.io/docs/adr/>.

---

## 3. The external stack (BCL / NuGet, "external Level 0")
<a id="3-the-external-stack-bcl--nuget--external-level-0"></a>

These are *not* first-party and get no per-type sections. Versions are from
`MMCA.Common/Directory.Packages.props` and `MMCA.ADC/Directory.Packages.props` (Central Package
Management, see §4). What each is and why it's here:

**Web / API**
- **ASP.NET Core 10** (minimal hosting, MVC controllers), the API surface.
- **Asp.Versioning.Mvc 10**: API versioning for controllers.
- **Microsoft.AspNetCore.Authentication.JwtBearer 10**: validates JWT bearer tokens.
- **Yarp.ReverseProxy 2.3.0** (ADC), the **gateway** that fronts the extracted module services; with
  `Microsoft.Extensions.ServiceDiscovery.Yarp` it routes to services by name.

**Application / mapping / validation**
- **FluentValidation 12**: request/command validators, run by a pipeline decorator.
- **Riok.Mapperly 4.3.1**: a *source-generated*, compile-time object mapper (no runtime reflection).
  Note [ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html) chose manual DTO mapping over reflection-based AutoMapper; Mapperly is the
  compile-time, allocation-free way to keep mapping explicit and fast.
- **Scrutor 7**: assembly scanning and **decorator registration** (`TryDecorate`) for DI; this is how
  the CQRS decorator pipeline is wired.
- **Microsoft.FeatureManagement 4.7**: feature flags (e.g. `Notification.PushNotifications`).
- **System.Linq.Dynamic.Core**: dynamic `OrderBy`/filtering for query endpoints.

**Persistence**
- **EF Core 10** with providers **SqlServer**, **PostgreSQL** (`Npgsql.EntityFrameworkCore.PostgreSQL`,
  [ADR-113](https://ivanball.github.io/docs/adr/113-postgresql-as-a-first-class-engine.html)), **Cosmos**, and **Sqlite**: the ORM. Sqlite is used
  for fast integration tests; PostgreSQL is a peer relational engine to SqlServer; Cosmos is a
  supported document source. EF concepts you must know:
  `DbContext` (unit of work + change tracker), entity configurations (`IEntityTypeConfiguration<T>`),
  migrations (versioned schema deltas), global query filters (the soft-delete mechanism), and
  interceptors (`SaveChanges` hooks for audit + domain-event capture).
- **StackExchange.Redis** / SignalR Redis backplane, distributed cache and SignalR scale-out.

**Messaging**
- **Framework-owned broker transports** (no third-party messaging library): `BrokerMessageBus`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMessageBus.cs:46`) is
  `IMessageBus`'s broker implementation and publishes through the transport's `IBrokerPublisher`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/IBrokerPublisher.cs:9`). An
  `IBrokerTransport` only moves bytes, while the framework's `BrokerReceivePipeline` owns origin
  restore, the inbox, retry, redelivery and the dead-letter decision
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/IBrokerTransport.cs:8-14`, `:22`;
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs:26`).
  RabbitMQ and PostgreSQL are built in, Azure Service Bus and Amazon SQS ship in `MMCA.Common.Azure`
  and `MMCA.Common.Aws`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/MessageBusProviders.cs:19`, `:27`, `:37-38`).
  MassTransit is banned ([ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html), amended 2026-11-23; see §4).
- **Cronos**: cron-expression parsing behind the recurring job scheduler
  ([ADR-074](https://ivanball.github.io/docs/adr/074-recurring-job-scheduler.html)), which is built on the outbox claim-lease idiom rather than on Hangfire or Quartz.

**AI (optional packages)**
- **Microsoft.Extensions.AI 10**: the `IChatClient` abstraction the governed language-model boundary
  (`MMCA.Common.AI`, [ADR-120](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html)) is written against; the official **Anthropic** and **OpenAI** SDKs sit
  behind one adapter package each (`MMCA.Common.AI.Anthropic`, `MMCA.Common.AI.OpenAI`).

**Transport (service extraction)**
- **Grpc.AspNetCore / Grpc.Net.ClientFactory / Grpc.Tools / Google.Protobuf**: gRPC server + client
  + `.proto` compilation, for synchronous inter-service calls between extracted modules ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)).

**UI**
- **MudBlazor 9.10.0**: the Blazor **component library** and design system (grids, dialogs, forms,
  theme). Used by both `MMCA.Common.UI` and the ADC UIs.
- **Microsoft.AspNetCore.Components.***: Blazor (Server + WebAssembly) runtime and authorization.
- **Polly 8** (via `Microsoft.Extensions.Http.Resilience`), retry/timeout/circuit-breaker resilience
  on outbound HTTP/gRPC clients.

**Hosting / observability (.NET Aspire)**
- **Aspire.Hosting 13.5.4** (+ RabbitMQ, Azure CosmosDB integrations), local **orchestration**: the
  AppHost spins up every service, database, broker, and a dashboard with one command.
- **OpenTelemetry** (Api/Exporter/Instrumentation) + **Azure.Monitor.OpenTelemetry.AspNetCore**,
  structured logs, distributed traces, and metrics, exported to Azure Application Insights.
- **Microsoft.Extensions.ServiceDiscovery**: resolves service names to endpoints (local and cloud).
- **Serilog.AspNetCore**: the host logging bootstrap beside the OpenTelemetry pipeline.
- **AspNetCore.HealthChecks.*** (Rabbitmq, SqlServer, NpgSql, Sqlite): readiness probes for the broker
  and the relational engines. Redis is deliberately not among them: that package's check fails
  against Azure Managed Redis Enterprise, so `MMCA.Common.Aspire` ships a PING-only
  `RedisPingHealthCheck` instead (`MMCA.Common/Directory.Packages.props:310-317`).

**Auth / crypto**
- **System.IdentityModel.Tokens.Jwt 8**: JWT creation/validation; JWKS key publishing for
  cross-service token validation ([ADR-004](https://ivanball.github.io/docs/adr/004-authentication-dual-fetch.html) "authentication dual-fetch").

**Versioning / build**
- **No versioning package**: the release workflow passes the git tag (`vX.Y.Z`) as the build and
  package version, so releases are tag-driven; every other build is `0.0.0-dev`
  (`MMCA.Common/Directory.Build.props:87-90`).

**Analyzers (all at *error* severity, see §4)**
- **Meziantou.Analyzer**, **SonarAnalyzer.CSharp**, **StyleCop.Analyzers**, **Roslynator.Analyzers**,
  **Microsoft.VisualStudio.Threading.Analyzers**.

**Testing**
- **xunit.v3 4.0**: the test framework (xUnit **v3**, not v2).
- **Microsoft Testing Platform (MTP)**: the test *runner* (`global.json` sets
  `"runner": "Microsoft.Testing.Platform"`), **not** VSTest. This changes how you run a single test
  (see §6).
- **bUnit 2**: Blazor component testing (the v2 line is the one compatible with xUnit v3 / MTP).
- **Microsoft.Playwright 1.62** + **Deque.AxeCore.Playwright 4.13**: browser E2E and **axe-core**
  accessibility (WCAG 2.1 AA) scanning.
- **Testcontainers 4** (MsSql, PostgreSql, Redis, RabbitMq, ServiceBus): the real-server integration
  tiers beside the fast Sqlite tier, with **Respawn** resetting the database between tests.
- **BenchmarkDotNet**: the benchmark suite behind the `performance-smoke` regression gate
  ([ADR-060](https://ivanball.github.io/docs/adr/060-performance-regression-gate.html)).
- **`MMCA.Common.Testing.Architecture`**: **architecture fitness tests** on the framework's own rule
  engine (`ArchitectureTypes`, reading compiled assemblies through `System.Reflection.Metadata`, no
  third-party engine) to assert layer/purity rules.
- **Moq 4** (mocking), **AwesomeAssertions 9** (fluent assertions, a FluentAssertions-compatible
  fork), **coverlet** (coverage).

---

## 4. C#, build, and code-style conventions

- **.NET 10.0**, **`LangVersion: preview`**: required because the codebase uses **C# extension
  types** (`extension(T)` syntax, see below).
- **Central Package Management (CPM).** All NuGet versions live in each repo's
  `Directory.Packages.props` (`ManagePackageVersionsCentrally = true`); individual `.csproj` files
  reference packages by name only. To change a version, edit the props file. `[Rubric §15, §32]`
- **NuGet lock files + pinned, audited sources.** `MMCA.Common` commits lock files and pins
  `packageSourceMapping` to nuget.org, so it builds/tests with no GitHub token. CI runs
  `dotnet list package --vulnerable` and fails on any vulnerable package. **MassTransit is
  banned** by a build-time test (`DependencyVersionTests`, over
  `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/DependencyVersionTestsBase.cs:13-18`),
  so any `MassTransit*` PackageVersion fails the build by design. `[Rubric §32, Dependency & Supply-Chain]`
- **`TreatWarningsAsErrors` globally**, and **five analyzers at *error* severity.** The code must be
  warning-free to compile. `[Rubric §15, Best Practices & Code Quality]`
- **`.editorconfig` enforces style at error severity** (`MMCA.Common/.editorconfig`): file-scoped
  namespaces (`csharp_style_namespace_declarations = file_scoped:error`, line 102), braces always
  required (`csharp_prefer_braces = true:error`, line 138), `var` only when the type is apparent
  (lines 105-107), expression-bodied members preferred (lines 110-117), all accessibility modifiers
  required (line 73), no `this.` qualification (lines 57-60), `readonly` where possible (line 94),
  interfaces begin with `I` (error, line 212). The naming rules below that (private fields
  `_camelCase`, constants `PascalCase`) are declared at `warning`, which `TreatWarningsAsErrors`
  promotes to a build break anyway. Test files relax method-naming and complexity rules via the
  `[Tests/**/*.cs]` section (line 741).

### C# `extension(T)` types, read this once
<a id="c-extensiont-types--read-this-once"></a>

C# 14 (preview) **extension members** let a static class add members to a type via an `extension`
block:

```csharp
public static class DomainHelper
{
    extension(string? id)                 // receiver: the "this" value
    {
        public TIdentifier Parse<TIdentifier>() { ... }   // usable as someString.Parse<int>()
    }
}
```

The codebase uses this heavily for **DI registration**, every `DependencyInjection.cs` adds methods
like `AddApplication()` directly onto `IServiceCollection` through an `extension(IServiceCollection)`
block. You'll first meet the syntax in [`group-02`](group-02-domain-building-blocks.md)
(`DomainHelper`, `EntityTypeExtensions`). (A practical note for the leveling: references written *inside* an extension block belong
to the enclosing static class, that's how this guide attributes their dependencies.)

### Architecture enforcement is doubled (fitness functions) `[Rubric §34, §3]`
<a id="architecture-enforcement-is-doubled-fitness-functions"></a>

The layer rules are not just convention, they are enforced **twice**:

1. **Compile-time**, `Source/Build/MMCA.Common.LayerEnforcement.targets`, imported for every
   `MMCA.Common.*` project under `Source/` (`MMCA.Common/Directory.Build.props:140-142`), inspects
   `ProjectReference`s before build and **fails** with a descriptive error if a layer references a
   forbidden upstream layer.
2. **Runtime (test)**, `Tests/Architecture/MMCA.Common.Architecture.Tests` (the `ArchitectureTypes` engine) asserts the
   same rules against compiled assemblies: layer flow, **domain purity**, and **microservice
   extraction** rules (e.g. *Application/Domain/Shared must never reference MassTransit directly*,
   depend on `IMessageBus` instead). The rule bodies themselves now live once in the shipped
   **`MMCA.Common.Testing.Architecture`** package (one of the lockstep-released packages, see `FACTS.md`): a reusable rule library +
   abstract `*TestsBase` classes that each repo's arch-test project subclasses, supplying only a
   repo-specific `IArchitectureMap`, so `MMCA.Common` and `MMCA.ADC` (and, outside this guide's
   scope, MMCA.Store and MMCA.Helpdesk) all enforce one rule set
   ([ADR-015](https://ivanball.github.io/docs/adr/015-architecture-fitness-functions.html)).

When you move a type between packages, expect *both* gates to react. This is the codebase's
"executable governance", covered fully in the architecture-tests chapter.

---

## 5. The solution / test layout

- **`*.slnx`**: the human solution (XML format). `*.slnf`, a **solution filter** used in CI to build
  a subset fast (`MMCA.Store.CI.slnf`, `MMCA.ADC.CI.slnf`).
- **Microsoft Testing Platform**, not VSTest. To run one test class/method you target the test
  project and pass an MTP filter after `--`:
  ```bash
  dotnet test --project Tests/<path>/<Name>.Tests.csproj -- --filter-method "*Pattern*"
  #                                                      -- --filter-class  "*FooTests*"
  ```
  Always `--project <csproj>`, never a bare path, and get the flag right: a wrong filter flag exits
  5 having run zero tests instead of erroring out loudly. Every test project must contain at least
  one test or MTP exits 8, so CI passes `--minimum-expected-tests` on every run: `1` on the ADC legs
  (`MMCA.ADC/.github/workflows/deploy.yml:338`) and `2000` on MMCA.Common's full solution run, where
  the point is to fail a discovery regression that silently drops thousands of tests
  (`MMCA.Common/.github/workflows/ci.yml:158`).
- Some UI test projects (`MMCA.Common.UI.Gallery`, `MMCA.Common.UI.E2E.Tests`) are **deliberately
  excluded** from the `.slnx` so the unit-test run stays fast; they run in a dedicated CI job and are
  built by csproj path.

---

## 6. The 34-category architecture-evaluation lens

This codebase is also scored against a **34-category rubric**
(`Website/docs-src/governance/ArchitectureEvaluationCriteria.md`, published at
<https://ivanball.github.io/docs/governance/>).
This guide **weaves the rubric in** so you learn the system *and* the lens it's judged by at the same
time. Each type section tags the categories it genuinely touches as **`[Rubric §N, Name]`**, with a
one-line "what §N assesses" and "how this code embodies (or under-uses) it". The first occurrence of a
category teaches it; later ones cross-reference back. **The guide explains categories; it does not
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
