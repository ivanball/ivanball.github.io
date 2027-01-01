# ADR-073: Multi-Tenancy (Shared-Schema Query Filter plus DB-per-Tenant Routing)

## Status
Accepted (2026-08-13). The implementation lands in the MMCA.Common enterprise capability wave release,
alongside the scheduler, audit trail, DSAR export, and CSV export work. It is opt-in:
`AddMultiTenancy(configuration)` binds the settings section, and with no host calling it the mechanism is
inert (`Tenancy:Enabled` false, no tenant resolved), so the framework release is non-breaking.
Revised 2026-08-14: re-anchored the `ApplicationDbContext`, middleware, repository, and outbox citations to
current source, and corrected the repository's named-filter exclusion (five call sites through one shared
field, not four inline arrays).
Revised 2026-08-18: that exclusion now runs at **six** call sites in `EFReadRepository`, and the field and
every call site were re-anchored again. The count has moved four to five to six across three revisions,
which is the point: the shared field is the invariant, the number of read paths using it is not.
Revised 2026-08-23: re-anchored the middleware citations after the edge pipeline moved into a named-step
registry (`MiddlewarePipelineBuilder` plus `MiddlewarePipelineStepNames`, the order frozen by the
`MiddlewarePipelineOrderTestsBase` fitness function rather than by inline calls); corrected the write-side
guard, which is **not** a no-op when no tenant is resolved (an insert of an untenanted `ITenantEntity` from
an untenanted scope throws); restated why `DesignTimeDbContextHelper` registers that interceptor, since
`OnConfiguring` now resolves it with `GetService` and its absence no longer breaks `dotnet ef`; and
replaced the claimed adoption-sweep grep with what is verifiable, namely zero parameterless
`IgnoreQueryFilters()` call sites in `MMCA.Common/Source` today and no automated gate against a future one.
Revised 2026-08-31: the named-filter exclusion now runs at **eight** call sites in `EFReadRepository`
(four to five to six to eight across four revisions, the shared field still the invariant), and the
`ApplicationDbContext` filter and interceptor anchors, the interceptor registrations in
`DependencyInjection` and `DesignTimeDbContextHelper`, and the outbox per-tenant scope and claim-lease
anchors were all re-anchored to current source.

Revised 2026-09-11: the tenant now crosses the broker. This record never listed the gap, but a
consumer service could not resolve the tenant of an integration event: the outbox row and the broker
message both arrived untenanted, so the delivery ran in the system context. The row now stores the
tenant it was written under and the consumer restores `MMCA-Tenant-Id` before anything reads the
scope; see the Revision (2026-09-11) at the end.
Revised 2026-10-01 (the Decision no longer claims the outbox row has no tenant column, and the
tenant-unaware factory is now `PhysicalDbContextFactory`; see Revision below).
Revised 2026-10-06: the background-work targets come from `TenantDataSourceTargets.Expand` (not
`ExpandRelational`), and the DB-per-tenant section now names the second context guard and the per-row
outbox scope.
Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: the default resolution order is the claim only since v1.243.0; header resolution is
an explicit opt-in (claim-before-header is a recommended order checked only by an optional conformance
base), Helpdesk opts in, and the unresolved-tenant 400 still names the header; anchors refreshed.
Revised 2026-10-26: the Decision now names all three facts of the optional `TenantResolutionTestsBase`
(header opt-in through `AllowsHeaderResolution`, claim before header, health endpoints excluded), not
only the claim-before-header one; anchors refreshed.
Revised 2026-10-28: anchors refreshed after the releases since v1.243.0 moved its `CHANGELOG.md` entry.
Revised 2026-11-07: the forgotten-marker trade-off is now caught by `TenantScopeConventionTestsBase` in a
tenancy host that subclasses it (every module entity tenant-scoped or declared global); see Revision
(2026-11-07).
Revised 2026-11-23: `MMCA.Common/Source` now carries one parameterless `IgnoreQueryFilters()` call site
(the feature-flag override store, on a non-tenant entity, so it drops only soft-delete), not zero, and
still no automated gate against one; anchors refreshed.
Revised 2026-11-30 (v1.324.0): **the tenant read filter fails closed.** A scope that resolved no tenant
reads no tenant-owned rows; seeing every tenant takes an explicit `ITenantContext.SetAllTenants()`,
exposed as `IsAllTenants`. The `Header` strategy is honoured only with `Tenancy:TrustTenantHeader`
true, listing it without that fails startup, and `TenantResolutionStrategy.Host` is removed. The
null-tenant-sees-all statements below are marked superseded in place; see the Revision (2026-11-30) at
the end.
Revised 2026-12-06: an unresolved scope that is not all-tenants may no longer update, delete or insert a
tenanted row (v1.330.0), the parameterless `IgnoreQueryFilters()` form is now gated by
`SoftDeleteEnforcementTestsBase` and has no call site left in Common, the `Header` strategy is read only
when trusted, Helpdesk subclasses both tenancy conformance bases, and the cache trade-off names the
unprefixed keyspace an all-tenants scope shares; anchors refreshed.
Revised 2026-12-08: the Decision now states the fail-closed tenant predicate
(`IsAllTenantsScope || TenantId == CurrentTenantId`) in place of the null-tenant-sees-all form, and
anchors are refreshed after v1.340.0 split `ApplicationDbContext` and `OutboxProcessor` into partial files.
Revised 2026-12-18: under enforced origin signing (opt-in, inactive by default) a row or broker message
whose origin is refused no longer restores its tenant
([ADR-150](150-authenticated-origin-on-background-hops.md)), the Decision names the framework gateway's
removal of a client-sent tenant header, and the design-time interceptor pipeline is no longer described
as exactly the runtime one; anchors refreshed.
Revised 2026-12-19 (v1.347.0): a Blazor Server host can name the tenant on its own API calls from the
host name the visitor used (`AddTenantFromBrowserHost`, MMCA.Common.UI.Web). The API gains no resolution
strategy and still reads the header it trusts; see the Revision (2026-12-19) at the end.
Revised 2026-12-21 (v1.349.0): issued access tokens carry the resolved tenant as a claim, live delivery is
addressed by tenant and user, and `IEntityCacheInvalidator` evicts a cached read from outside the command
pipeline under the same tenant key scope as the caching decorators; see the Revision (2026-12-21) at the end.
Revised 2026-12-24 (MMCA.Common v1.354.0): a scope that an event handler opens has the saver's tenant when the event is
handled in the process that raised it, as it already had in a background delivery; see Revision (2026-12-24).
Revised 2027-01-01: direct `ICacheService` entries are no longer described as safe without a tenant prefix (the
account-level ones are keyed by email or user id and carry no tenant), and the Decision names the output-cache
policy as a second tenant-aware cache layer, the background sweeps that run per tenant, and the all-tenants
members of `ITenantContext`; see Revision (2027-01-01). Since MMCA.Common v1.365.0 the framework's own
account-level entries carry the tenant (point 6 there).

## Context
MMCA.Common already partitions data along two axes and neither of them is a tenant. ADR-006 partitions by
**source name** (every entity resolves to a `DataSourceKey(Engine, Name)`, each module or service owning
its own database) and ADR-018 partitions by **engine**. A third axis, "which customer does this row belong
to", had no recorded answer, which meant every consumer that ever needed one would invent it: a `TenantId`
column here, a `Where` clause in each handler there, and one forgotten handler is a customer data leak.

The framework does have the machinery this needs, built for a different reason. `ApplySoftDeleteFilters`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs`, called from `OnModelCreating` (`ApplicationDbContext.Model.cs`)) proves that a global
predicate applied by expression tree to every matching entity type makes an invariant unforgettable, and
EF10's **named** query filters (`modelBuilder.Entity(clrType).HasQueryFilter(SoftDeleteFilterName, filter)`, `ApplicationDbContext.QueryFilters.cs`, the name itself a constant at `ApplicationDbContext.cs`)
mean a second filter can be added beside the first rather than replacing it. The interceptor pipeline
resolved in `OnConfiguring` (declared at `ApplicationDbContext.Model.cs`, the audit, tenant and
domain-event interceptors resolved, the origin-signing interceptor
([ADR-150](150-authenticated-origin-on-background-hops.md)) appended, the optional audit-trail
interceptor) proves that a write-side rule can be enforced once for every context.

That left a specific set of open questions: whether a tenant is a row discriminator or a database, what
happens when no tenant is resolved, where the tenant comes from on an inbound request, whether the outbox
and the migration runner (which have no request and therefore no claims) can reach tenant data at all, and
whether one cached EF model serves many tenants or each tenant compiles its own.

## Decision
**Ship shared-schema tenancy as a second named query filter, with per-tenant database routing as a
configuration override on the same source key, both opt-in and both inert until a host asks for them.**

### The tenant filter is a second named filter, composed with soft-delete
`ApplicationDbContext` gains `ApplyTenantFilters`, applied beside `ApplySoftDeleteFilters` in
`OnModelCreating`. Named filters compose with AND automatically, so an entity that is both
`IAuditableEntity` and `ITenantEntity` carries both predicates and neither knows about the other. The
tenant predicate is `e => IsAllTenantsScope || e.TenantId == CurrentTenantId`, built as an
expression tree that embeds `Expression.Constant(this)`: EF rewrites a context-typed constant inside a
filter to the executing context instance at query-compile time, so **one cached model per source serves
every tenant** and the tenant value arrives as a SQL parameter rather than as a literal baked into a
per-tenant model. A dedicated two-tenants-one-cached-model Sqlite test locks that in, because it is a
property of EF's filter rewriting rather than of code this repo owns.

A null tenant is the system context and sees everything: background services, the migration runner, and
admin flows run without a resolved tenant by construction. (**Superseded by the Revision (2026-11-30)**:
a null tenant now reads no tenant-owned rows, and only a scope that called `SetAllTenants()` sees every
tenant.) `CosmosDbContext.OnModelCreating` calls
`ApplyTenantFilters` too, because it builds its filters independently rather than inheriting them.

### `ITenantEntity` carries a plain `string`
`ITenantEntity` (Domain, `Source/Core/MMCA.Common.Domain/Interfaces/ITenantEntity.cs`) declares
`string TenantId { get; }`: max 64 characters, no public setter. The interceptor stamps it through
`entry.Property(...).CurrentValue`, so an entity cannot set its own tenant and a handler cannot move a row
between tenants by assignment. The type is `string` deliberately, and this is where the record departs
from ADR-048: a tenant identifier arrives from a JWT claim, an HTTP header, or a configuration key, all
three of which are text, so a `TenantIdentifierType` alias would add a conversion at every one of those
boundaries and buy nothing. A tenant is never a key this system generates the way an entity identifier is.

### `ITenantContext` mirrors `ICorrelationContext`, one scope means one tenant
`ITenantContext` (Application) exposes `TenantId`, `IsResolved`, and `SetTenant`, plus `IsAllTenants` and
`SetAllTenants()` for a scope declared to see every tenant, mirroring `ICorrelationContext` in shape and
lifetime. The scoped `TenantContext` implementation makes `SetTenant`
idempotent for the same value and **throws on a different value**: a scope that has already answered
queries for tenant A must not start answering them for tenant B, so the invariant is enforced, not advised.

### Resolution is claim-only by default, header by opt-in, and fails closed
`TenancySettings` binds section `Tenancy` through the ADR-070 chain: `Enabled` (false), `ResolutionOrder`
(empty, read through `EffectiveResolutionOrder`, which falls back to `[Claim]` alone,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Tenancy/TenancySettings.cs`), `ClaimType`
(`tenant_id`), `HeaderName` (`X-Tenant-Id`), `RequireTenant` (**true**), `TrustTenantHeader` (false),
`ExcludedPathPrefixes` (health, alive, `.well-known`), and a `Tenants:{id}:DataSources:{sourceName}` map of
per-tenant connection strings. Header resolution is never part of the default order: a caller-supplied header
lets any caller name any tenant, so a host that accepts it (service-to-service calls behind a trusted gateway)
lists `Header` in `Tenancy:ResolutionOrder` explicitly and sets `Tenancy:TrustTenantHeader`, and resolution
reads `HeaderName` only when `Header` is listed **and** the header is trusted (`TenancySettings.cs`;
`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/TenantResolutionMiddleware.cs`, inside `Resolve`).
The framework's own gateway is not such a header-setting gateway: `AddMmcaGateway` sets no tenant header and
removes the one a client sent from every proxied request, unless `MmcaGateway:ForwardTenantHeader` is true
(default false) (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewayReverseProxyExtensions.cs`,
`GatewaySettings.cs`, `Transforms/GatewayTenantHeaderTransformProvider.cs`). The name it removes comes from
the gateway host's own `Tenancy:HeaderName`, falling back to `X-Tenant-Id`, so a deployment whose services use
a custom name must set the same value on the gateway: otherwise the client-sent header passes through. With
the names matching, the header reaches a service behind the gateway only from a server-side client that calls
the service directly, or from a trusted edge in front of the gateway with `ForwardTenantHeader` on. Listing
`Claim` before `Header` is the recommended order rather than a startup rule: options validation rejects only
`Host` (**superseded by the Revision (2026-11-30)**: `Host` no longer exists, and validation now rejects an
unknown strategy name and `Header` without `Tenancy:TrustTenantHeader`)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Tenancy/TenancySettingsValidator.cs`), and
the claim-before-header check lives in the optional conformance base `TenantResolutionTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/TenantResolutionTestsBase.cs`), which a host
subclasses to enforce it. That base holds three facts, not one: header resolution must be an explicit opt-in
(gated by the virtual `AllowsHeaderResolution`, default `false`), the claim must be tried before the header,
and the health endpoints must stay excluded. With tenancy enabled, a host that lists `Header` and subclasses
the base therefore also overrides `AllowsHeaderResolution` (the opt-in fact returns early when tenancy is
disabled). Helpdesk opts in, listing the claim first with the header trusted, and subclasses that base with
the override (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json`;
`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Tenancy/TenantResolutionTests.cs`). The
fail-closed `400` names `HeaderName` beside `ClaimType` whatever the order lists
(`TenantResolutionMiddleware.cs`), so on a host that does not trust the header the detail names a source the
middleware never consults. Host-based resolution (tenant from subdomain) is deferred: it needs a
hostname-to-tenant map and certificate handling that no consumer needs today.

`TenantResolutionMiddleware` (`Source/Presentation/MMCA.Common.API/Middleware/TenantResolutionMiddleware.cs`)
mirrors `CorrelationIdMiddleware`, which is a named step of the same edge pipeline
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs`, its name a
constant at `MiddlewarePipelineStepNames.cs`). Tenant resolution is its own step
(`MiddlewarePipelineBuilder.cs`), placed immediately **after** the `Authentication` step, because a claim-first resolution order requires that `HttpContext.User` already be populated.
`UseCommonMiddlewarePipeline`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationExtensions.cs`, with a
`configure` overload) applies the steps through `ApplyPipeline`, which seeds
`MiddlewarePipelineBuilder.CreateDefault()` (`MiddlewarePipelineBuilder.cs`): the order is data,
frozen by the `MiddlewarePipelineOrderTestsBase` fitness function rather than by a sequence of inline
`Use*` calls. Like the `SoftDeletedUserFilter` step (`MiddlewarePipelineBuilder.cs`, its name at
`MiddlewarePipelineStepNames.cs`) the tenant step is registered unconditionally and inert by default,
keeping the pipeline one shape across every host. When `RequireTenant` is true and nothing resolves on a
non-excluded path, it returns 400 with a ProblemDetails body.

### Writes are guarded by their own interceptor
`TenantSaveChangesInterceptor` is a **separate** interceptor from the audit one (one concern per
interceptor, matching how audit stamping and domain-event capture are already split at
`ApplicationDbContext.Model.cs`, where it is registered between the two). It stamps `TenantId` on Added entries and throws
`CrossTenantWriteException` on any Added, Modified, or Deleted entry whose tenant differs from the
resolved one. It is always registered
(`TryAddSingleton<TenantSaveChangesInterceptor>`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), and it is inert for every
entity that does not carry `ITenantEntity`. With no tenant resolved, only an all-tenants scope (one that
called `SetAllTenants()`) is unrestricted, the same flag the read side requires: its updates and deletes
pass unchecked
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/TenantSaveChangesInterceptor.cs`),
and it may insert a row that names its tenant explicitly (a seeder, a per-tenant job). A scope
that merely resolved nothing reads no tenant-owned row, so it may not write one either: updating or
deleting a row that carries a tenant throws `CrossTenantWriteException.ForUnscopedWrite`, as
does inserting a row that names a tenant; the policy is documented. An Added
`ITenantEntity` that declares no tenant of its own throws `CrossTenantWriteException.ForUnresolvedTenant`
in both scopes, because a row that no tenant can ever read is a worse outcome than a failed
save.
`DesignTimeDbContextHelper` registers it too
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Design/DesignTimeDbContextHelper.cs`),
so `dotnet ef` builds with the tenant interceptor for consumers with and without tenancy. The design-time
pipeline is not the whole runtime one: the helper registers the audit, domain-event, tenant and
audit-trail interceptors but not the origin-signing one, which only stamps rows during a save
and so does not affect the scaffolded model. The tenant interceptor's absence is survivable rather than
fatal: `OnConfiguring` resolves it with `GetService` (`ApplicationDbContext.Model.cs`) and falls back to the two-interceptor chain, so a
directly-constructed test or design-time context that never registered it still builds.

### The tenant is read live, not copied at context creation
`ApplicationDbContext` gains `internal Func<string?>? TenantIdAccessor` and
`CurrentTenantId => TenantIdAccessor?.Invoke()` (`ApplicationDbContext.cs`). The scoped
context factory assigns `() => tenantContext.TenantId` when it creates a context, inside
`AttachScopeAccessors`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/DbContextFactory.cs`, the assignment), and the value is read at query-compile time
rather than captured at construction. Copying at creation would make correctness depend on the middleware
having run before the first context in the scope existed, a hazard no test catches and a reordered
pipeline reintroduces silently.

### DB-per-tenant is a connection-string override behind the same key
When `TenancySettings.Tenants[tenant].DataSources[key.Name]` has an entry, the scoped `DbContextFactory`
clones the resolver's `PhysicalDataSource`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/PhysicalDataSource.cs`)
with the override connection string (and the override Cosmos database name, when one is set) and the
**same `DataSourceKey`** (`ResolveTenantOverride`, `DbContextFactory.cs`, the clone), so EF's model cache key is unchanged
and one model still serves every tenant. Creation goes through a new
`IPhysicalDbContextFactory.Create(key, physical)` overload beside the original single member
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/IPhysicalDbContextFactory.cs`).
That overload is deliberately **not** a default interface member: it is additive-breaking for any consumer
with a custom implementation, and hiding that behind a default body would turn a compile error into a
runtime routing surprise, so it goes in the CHANGELOG as breaking-for-implementors. The tenant is not part
of the per-scope context cache key (still keyed by `DataSourceKey` alone, `DbContextFactory.cs`); instead two guards run when a cached context is handed back.
`GuardRoutedTenantUnchanged` throws if the scope's tenant changes after an overridden context
exists, and `GuardSharedContextNotRoutable` throws if a context created against the shared
database before the tenant resolved is requested for a tenant that turns out to override that source.
Both restate the one-scope-one-tenant invariant where it would otherwise break.

### `ignoreQueryFilters` stops meaning "ignore everything"
`EFReadRepository` names the one filter it means to drop instead of dropping every filter. A single shared
field carries the name,
`private static readonly string[] SoftDeleteFilterOnly = [DbContexts.ApplicationDbContext.SoftDeleteFilterName]`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs`), and
it is passed to `IgnoreQueryFilters` at all **eight** call sites: one field rather than eight inline arrays, so the set of filters a
soft-delete-inclusive read drops cannot diverge between two of them. The repository's `ignoreQueryFilters: true` parameter has always meant
"include soft-deleted rows", and naming the filter keeps that meaning exactly while making it impossible
for a soft-delete-inclusive read to cross tenants.

### Background work drains and migrates per tenant
These background processors and retention sweeps work per `(source, tenant?)` target: the outbox, the
internal-command queue, and the audit-trail, view-as grant, notification and refresh-session cleanups. Each opens
one scope per target through `CreateTenantScope`, except that the audit-trail cleanup sweeps a shared target on the
job's own scope and opens one only for a tenant's own database
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailCleanupJob.cs`,
`PurgeTargetAsync`). The outbox shows the mechanism.
`OutboxProcessor` and `OutboxCleanupService` enumerate `(source, tenant?)` pairs from `TenancySettings`
(`TenantDataSourceTargets.Expand`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/TenantDataSourceTargets.cs`, reached through the two-argument `FrameworkTableTargets.Relational` overload (`FrameworkTableTargets.cs`), which
`OutboxProcessor.GetOutboxTargets` (`OutboxProcessor.cs`) and `OutboxCleanupService.GetRelationalTargets` (`OutboxCleanupService.cs`) call: one shared target per
source plus one target per tenant that overrides that source) and call `ITenantContext.SetTenant` inside
the per-target scope before obtaining the context, through the shared `CreateTenantScope` helper
(`TenantDataSourceTargets.cs`, which sets the tenant under `AmbientOrigin.Suppress`; called at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs` and `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxCleanupService.cs`), so the
factory routes to the tenant's database and the claim-lease update (`OutboxProcessor.Claim.cs`, the
`ExecuteUpdateAsync` that sets `LockedUntil` and `LockToken`) runs against the right
rows. The processor also opens a fresh tenant scope per dispatched row through the same helper
(`OutboxProcessor.Dispatch.cs`), on which the row's stored origin, its tenant included, is restored
before dispatch (`AmbientOrigin.RestoreRow`, the tenant passed). The origin is
checked first only when origin signing is configured: by default (`Permissive` mode, no key) nothing is
checked
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningSettings.cs`, `OriginSigner.cs`), and a failed check is logged and the tenant still restored unless
signing is enforcing. A row whose origin is refused is dispatched with no tenant
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`), so on a shared
target it reads no tenant-owned rows, while a per-tenant target keeps the tenant its scope was opened
with; when an origin is refused is owned by
[ADR-150](150-authenticated-origin-on-background-hops.md). Routing does not depend on a tenant
column, but the row does carry one: `OutboxMessage.TenantId`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`, assigned from the origin) is a nullable string mapped with a 64-character, non-Unicode limit
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs`, inside the `OutboxMessage` mapping, the length from `TenantIdMaxLength` at
`ApplicationDbContext.cs`),
and it records the tenant the row was written under so delivery can restore it (see the Revision
(2026-09-11)).

`InitializeDatabaseAsync` gains a per-tenant pass: a fresh scope per tenant, `SetTenant`, then the same
`DatabaseInitStrategy` semantics and migrations assembly per overridden source. Module seeding stays
default-scope-only in v1, documented as such rather than half-implemented.

### An event handler's own scope has the saver's tenant
An event handler is a singleton and opens its own scope from the root factory. `TenantContext` seeds itself from the
origin published on the async flow
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/TenantContext.cs`), so that scope has the tenant
of the scope that saved: an outbox, broker or internal-command delivery publishes the tenant it restored
(`AmbientOrigin.cs`), and an in-process dispatch publishes the saver's (`PublishSaver`). A saver with
no tenant publishes none. The tenant of such a scope is fixed: `SetAllTenants()` and a different `SetTenant` throw
(`TenantContext.cs`). A handler that works for another tenant opens its scope with `CreateTenantScope`
and a target that names it; one that works for all of them passes a target with no tenant and calls
`SetAllTenants()` on that scope (`TenantDataSourceTargets.cs`). The helper is in
`MMCA.Common.Infrastructure`, so such a handler belongs in the module's Infrastructure project or behind an interface.

### Cache isolation lives above `ICacheService`
`ICacheService` is a singleton and cannot observe scoped state, so tenant awareness goes one layer up:
`CachingQueryDecorator` and `CachingCommandDecorator` take `ITenantContext` and prefix the cache key, the
invalidation prefix, and the stripe lock with `t:{tenantId}:` when a tenant is resolved. Doing it in both
decorators is what makes read isolation and invalidation isolation symmetric; doing it in one would let
tenant A's write evict tenant B's entry or fail to evict its own. The HTTP output cache is a separate store with
its own rule: `PublicEndpointOutputCachePolicy`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs`) adds the resolved
tenant to the entry's vary-by values under the key `t`. A direct `ICacheService` consumer builds its own
key, and nothing adds a tenant to it (see Trade-offs). `EntityCacheInvalidator` is one that scopes its prefix itself,
through the `TenantCacheKey.Scope` the decorators use
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/EntityCacheInvalidator.cs`).
`AddMultiTenancy(configuration)` additionally validates on start that every override names a source that
exists, so a typo fails the host rather than silently routing a tenant to the default database.

### Adoption: Helpdesk demonstrates it, ADC and Store do not adopt it
MMCA.ADC and MMCA.Store are single-tenant production applications, so adding a tenant filter and a
`TenantId` column to their aggregates is scope creep with real deploy risk (two production deployments,
migrations on every source) for a capability neither product sells. MMCA.Helpdesk is the reference demo:
`Ticket`, `TicketComment` and the Identity module's `User` implement `ITenantEntity`, it is configured with two
tenants, and one of them gets a per-tenant database override for the `Default` source (the Identity database
stays shared), so the runnable seed exercises both halves of this record.

## Rationale
- **A query filter is the only place the rule cannot be forgotten.** Per-handler `Where` clauses are
  correct until the tenth handler, and the tenth handler is a data leak rather than a bug report. The
  soft-delete filter has proven the mechanism across three applications.
- **Named filters are why this is additive at all.** Before EF10, a second global filter would have
  replaced the soft-delete one, forcing both predicates into one hand-composed expression. Naming them
  keeps `IgnoreQueryFilters(["SoftDelete"])` expressible, so the repository's contract survives unchanged.
- **Embedding the context constant is what keeps one model.** Closing over the tenant string at model-build
  time, the obvious implementation, produces a distinct compiled model per tenant and turns the model cache
  into a memory leak proportional to tenant count, buying nothing a SQL parameter does not.
- **Null-tenant-sees-all keeps background work simple.** The alternative, a system context that enumerates
  tenants to see everything, pushes tenancy into the outbox loop, the cleanup service, and the migration
  runner as a control-flow concern rather than as a routing detail. (**Superseded by the Revision
  (2026-11-30)**: an unresolved tenant could be an anonymous request rather than a system scope, so the
  system context is now an explicit `SetAllTenants()` call and null reads nothing.)
- **Fail-closed is the only defensible default for isolation.** `RequireTenant` defaults to true because
  the failure mode of the other default is serving one customer's data to another, silently, with a 200.
  A 400 is loud, immediate, and visible in the first smoke test.
- **Same `DataSourceKey`, different connection string, is the smallest possible DB-per-tenant.** An
  override changes where a source points, not what a source is, so the entity registry, the model cache,
  the migrations assembly, and the per-source outbox all keep working unchanged.
- **A live accessor removes an ordering hazard rather than documenting it.**
- **The layer above the cache is where scope is known.** Pushing tenancy into `ICacheService` would mean
  a singleton reaching for scoped state, which is exactly the shape that produces cross-request bleed.

## Trade-offs
- **Reads are on discipline where writes are on an invariant.** A consumer calling EF's own parameterless
  `IgnoreQueryFilters()` on the raw `TableNoTracking` query drops the tenant filter along with soft-delete. Writes
  remain guarded by `TenantSaveChangesInterceptor`. `MMCA.Common/Source` carries **no** parameterless
  `IgnoreQueryFilters()` call site: `EFFeatureFlagOverrideStore.SetAsync` names the soft-delete filter
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/FeatureFlags/EFFeatureFlagOverrideStore.cs`),
  and the remaining mentions of the parameterless form are comments and strings, not calls: the line
  comment beside that call (`EFFeatureFlagOverrideStore.cs`), doc comments (`EFReadRepository.cs`, `TenantSaveChangesInterceptor.cs`, `SoftDeleteEnforcementTestsBase.cs`, `ArchitectureRules.QueryFilters.cs`), and the gate's own message strings
  (`ArchitectureRules.QueryFilters.cs`). The parameterless form is now
  gated: `ArchitectureRules.NoParameterlessIgnoreQueryFilters`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.QueryFilters.cs`, its failure message naming the `Tenant` filter) scans the mapped assemblies' IL and runs as
  the `IgnoreQueryFilters_ShouldNameTheFilter_NotDropEveryFilter` fact of `SoftDeleteEnforcementTestsBase`
  (`.../Bases/Domain/SoftDeleteEnforcementTestsBase.cs`, its allow-list
  `AllowedParameterlessIgnoreQueryFiltersTypes` empty by default). MMCA.Common, ADC, Store and
  Helpdesk all subclass that base (for example
  `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/SoftDeleteEnforcementTests.cs`),
  so a new call site in a mapped assembly fails an architecture test (not the compile) in each of them.
  The rule scans only the assemblies registered as layers in the repo's `IArchitectureMap`
  (`ScannableAssemblyLocations`, `.../Rules/Domain/ArchitectureRules.SoftDelete.cs`, called at
  `ArchitectureRules.QueryFilters.cs`). What remains on discipline is a call in an assembly the map
  does not list (a host or migrations project, for example), a host that does not subclass the base, and
  a type someone adds to the allow-list.
- **The singleton physical factory is tenant-unaware by design.**
  `PhysicalDbContextFactory.Create` (both overloads, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/PhysicalDbContextFactory.cs`) has no scope and therefore no tenant: only the scoped `DbContextFactory` assigns `TenantIdAccessor`
  (`DbContextFactory.cs`), so a context obtained straight from the physical factory sees every tenant's rows.
  (**Superseded by the Revision (2026-11-30)**: with no accessor such a context is neither tenanted nor
  an all-tenants scope, so it now reads no tenant-owned rows.)
- **Fail-closed means a misconfigured claim takes the whole surface down.** A deployment whose identity
  provider stops emitting `tenant_id` returns 400 on every non-excluded route rather than degrading to a
  reduced view. That is the intended trade, and it is still an outage.
- **Shared-schema turns one bad filter into a data leak rather than an error,** and a missing
  `ITenantEntity` marker on a new entity silently includes that entity's rows in every tenant's
  queries. A tenancy host that subclasses `TenantScopeConventionTestsBase` fails an architecture test (not
  the compile) on that omission (see the Revision (2026-11-07)); Helpdesk does
  (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`), and a
  host that does not subclass it is still unguarded. The rule exempts one framework entity by name,
  `WebhookSubscription`, whose tenant is nullable and store-scoped rather than an `ITenantEntity`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Tenancy.cs`).
- **The system context is a privileged mode with no second gate.** Any code path that runs without a
  resolved tenant reads across all tenants, and nothing distinguishes "deliberately system" from
  "middleware did not run here". (**Superseded by the Revision (2026-11-30)**: "deliberately system" is
  now the explicit `SetAllTenants()` call, and "middleware did not run here" reads nothing.)
- **DB-per-tenant multiplies operational surface.** Each override adds a migration pass at startup and its
  own connection pool, so both scale with tenant count, and the per-tenant connection strings live in
  configuration, making the tenant roster a deployment artifact rather than data.
- **A direct cache or counter consumer gets no tenant prefix automatically.** The key it passes to
  `ICacheService` or `ICounterStore` is whatever it builds, and no rule requires a tenant in it. Some examples
  follow; the list is not complete. The OAuth exchange entries are keyed by a one-time code, which no two tenants
  share. The framework's own account-level entries add the tenant themselves, through the public
  `TenantCacheKey.Scope`: the password reset, email confirmation and sign-in link tokens and their request
  counts, the failed sign-in counts and lockouts
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.Lockout.cs`), the last
  accepted second-factor step
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TwoFactor/TwoFactorAuthenticator.cs`) and the
  idempotency record
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyFilter.CacheKey.cs`, `BuildCacheKey`).
  The deleted-or-locked marker names the tenant only when the tenant has its own accounts database
  ([ADR-047](047-soft-deleted-user-session-revocation.md)). The registration count per client address stays one
  count for the host. An app's own key that names an account by email address or user id has to go through
  `TenantCacheKey.Scope` too, and nothing enforces it. The
  decorators also prefix only when a tenant is resolved
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/TenantCacheKey.cs`) and
  never consult `IsAllTenants`, so an all-tenants scope and an unresolved scope share the unprefixed
  keyspace, and an invalidation from an all-tenants command evicts only unprefixed entries
  (`CachingCommandDecorator.cs`), not any `t:{tenantId}:` entry.
- **Module seeding is default-scope-only in v1.** A per-tenant database gets migrations but not seed data.

## Related
[ADR-006](006-database-per-service.md) (the source-name axis this composes with: an override re-points a
`DataSourceKey` without changing it, and the per-source outbox this record drains once per tenant),
[ADR-005](005-soft-delete-vs-erasure.md) (the filter this one sits beside and composes with by name, and
whose `IgnoreQueryFilters` contract narrows to `["SoftDelete"]`),
[ADR-018](018-polyglot-persistence.md) (the engine axis; `CosmosDbContext` applies the tenant filters
independently because it builds its own), [ADR-026](026-caching-strategy.md) and
[ADR-014](014-cqrs-decorator-pipeline.md) (the caching decorators that gain the `t:{tenantId}:` prefix on
key, invalidation prefix, and stripe lock), [ADR-048](048-primitive-identifier-type-aliases.md) (why
`TenantId` is a plain `string` and not an identifier alias),
[ADR-055](055-repository-and-specification-contract.md) (the raw-queryable rule that partially covers the
read-side bypass), [ADR-030](030-startup-sole-migrator.md) (who applies migrations, now once per tenant per
overridden source), [ADR-070](070-fail-fast-configuration-contract.md) (the validating settings chain
`TenancySettings` binds through, extended with a check that every override names a known source),
[ADR-150](150-authenticated-origin-on-background-hops.md) (the opt-in origin signing that, when
enforced, refuses a stored or brokered tenant that does not verify).

## Revision (2026-09-11)
**The gap this closes was never written down here.** Everything above is about the tenant inside a
request: the middleware resolves it, the named filter composes on it, the write interceptor stamps and
refuses on it, the outbox is drained once per source and tenant pair, and the caching decorators
prefix on it. What no section covered is an event leaving one service and arriving in another. The
outbox row carried no tenant and the broker message carried no tenant, so the delivery ran in the
system context, which this record's own Trade-offs already name as "a privileged mode with no second
gate": on a shared-schema host that delivery read across tenants, and on a database-per-tenant host it
had no way to pick a database at all.

**The tenant is now part of both hops, through one helper.** On the producer side the scoped context
factory captures `ITenantContext.TenantId` into the row's origin
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/DbContextFactory.cs`),
`OutboxMessage.TenantId` stores it
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`, mapped
as `varchar(64)` at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs`),
and the processor restores it before the row is dispatched
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`).
Across the broker, `BrokerMessageBus` stamps `MMCA-Tenant-Id`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMessageBus.cs`, the constant at
`MMCA.Common/Source/Core/MMCA.Common.Shared/Messaging/MessageHeaders.cs`) and the consuming side
reads it back
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/ConsumerOriginRestore.cs`)
before the inbox is touched
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumer.cs`),
which matters here specifically: under database-per-tenant the inbox store resolves its context
through the same scope, so restoring the tenant afterwards would put the dedup row in the wrong
database ([ADR-021](021-consumer-inbox-idempotency.md)).

**The restore respects the one-scope-one-tenant rule this record set.** `AmbientOrigin.Restore` sets
the tenant only when the scope has not already resolved a different one
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`), and it is
restored first, before any repository or context is resolved on that scope, because the tenant routes
the context factory and every query filter afterwards reads from it. A host running
database per tenant is unaffected by the guard, since its work is already one scope per tenant.

**What is still on discipline.** A message published by a service that has not upgraded carries no
tenant header, and a row written before the migration reads back as null, so those deliveries run
untenanted in the system context, exactly as every delivery did before. Nothing fails a build or a
startup to say that one publisher in the mesh is still behind: the signal is an absent tenant, which
looks the same as a legitimately system-raised event. Adoption is also unchanged, and it is why this
closes a hole rather than fixing an outage: ADC and Store are single-tenant, and Helpdesk remains the
reference adopter.

## Revision (2026-10-01)
**The body now agrees with the column the 2026-09-11 Revision added.** "Background work drains and
migrates per tenant" still stated that there was deliberately no `OutboxMessage` schema change, and the
Rationale still credited the absent column with keeping the upgrade free. Both were wrong after
2026-09-11: `OutboxMessage.TenantId` exists
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`), nullable and
mapped at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs`.
The Decision now says so and the Rationale clause is dropped. Database routing for background work is
unchanged in substance: the targets come from `TenantDataSourceTargets.ExpandRelational` and the tenant is
set through the shared `CreateTenantScope` helper
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/TenantDataSourceTargets.cs`).
That file's remarks (`TenantDataSourceTargets.cs`) still say the outbox has no tenant column; the
source comment is stale, not the column.

**The tenant-unaware factory named in Trade-offs no longer exists.** `DefaultSqlServerDbContextFactory` and
its siblings are gone from `MMCA.Common/Source`; the remaining runtime path with no tenant is the singleton
`PhysicalDbContextFactory.Create` (both overloads, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/PhysicalDbContextFactory.cs`), and at design time `DesignTimeDbContextHelper` constructs contexts directly without one
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Design/DesignTimeDbContextHelper.cs`), since only the scoped factory assigns `TenantIdAccessor`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/DbContextFactory.cs`, without a null-conditional). The trade itself is unchanged.

**Anchors refreshed.** The `ApplicationDbContext` filter, `OnConfiguring` and interceptor anchors, the
middleware step and `ApplyPipeline` anchors, the interceptor registrations in `DependencyInjection` and
`DesignTimeDbContextHelper`, `PhysicalDataSource`, the eight `EFReadRepository` call sites (still eight),
and the outbox scope and claim-lease anchors were re-anchored to current source. The anchors inside the
Revision (2026-09-11) are left as that record wrote them.

## Revision (2026-10-06)
- **Background-work targets named correctly.** `TenantDataSourceTargets.ExpandRelational` no longer
  exists; the targets come from `TenantDataSourceTargets.Expand`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/TenantDataSourceTargets.cs`)
  through `FrameworkTableTargets.Relational` (`FrameworkTableTargets.cs`), and `CreateTenantScope`
  (`TenantDataSourceTargets.cs`) now sets the tenant under `AmbientOrigin.Suppress`.
- **The processor opens a tenant scope per row as well as per target** (`OutboxProcessor.cs`), and
  the stored origin is restored on it (`AmbientOrigin.Restore`, `OutboxProcessor.cs`). The
  Decision now says so.
- **DB-per-tenant has two guards, not one.** Besides `GuardRoutedTenantUnchanged`
  (`DbContextFactory.cs`), `GuardSharedContextNotRoutable` refuses a shared context created
  before the tenant resolved once that tenant turns out to override the source. The override clone also
  carries the tenant's Cosmos database name when one is set.
- The code references in this ADR were re-checked against the source. The consumer header read
  (`ConsumerOriginRestore.cs`) is applied before the inbox, `AmbientOrigin.Restore` restores the tenant first
  through `RestoreTenant`, and `DbContextFactory.cs` holds the sole `TenantIdAccessor` assignment.

## Revision (2026-10-07)
Re-verified against current source. The decision is unchanged: the tenant filter still composes with
soft-delete by name, background work still drains per `(source, tenant?)` target through
`TenantDataSourceTargets.Expand` and `CreateTenantScope`, and the processor still restores each row's stored
origin on a fresh per-row tenant scope. The only change is one correction to a note in the Revision
(2026-10-01).

1. **The `TenantDataSourceTargets` remarks are no longer stale.** The Revision (2026-10-01) recorded
   that the file's remarks still said the outbox had no tenant column. They now say the outbox's
   `TenantId` column exists and does not partition the drain, because it records the raising scope's
   tenant and the processor restores it around each row's delivery
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/TenantDataSourceTargets.cs`).
   That section keeps its wording as written.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The isolation model is unchanged: the tenant filter still composes with
soft-delete by name, writes are still guarded by `TenantSaveChangesInterceptor`, DB-per-tenant is still a
connection-string override behind the same `DataSourceKey`, and background work still drains per
`(source, tenant?)` target. One default moved.

1. **The default resolution order is the claim only.** Since v1.243.0 (`MMCA.Common/CHANGELOG.md`, listed under Breaking) `TenancySettings` falls back to `[Claim]` when `ResolutionOrder` is empty
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Tenancy/TenancySettings.cs`), not `[Claim, Header]`. Header resolution is an explicit opt-in, because a caller-supplied
   header lets any caller name any tenant (`TenancySettings.cs`), and resolution reads
   `HeaderName` only when `Header` is listed (`TenantResolutionMiddleware.cs`). Listing
   the claim first is recommended, not enforced at startup: `TenancySettingsValidator.cs` rejects
   only `Host`, and the claim-before-header fact lives in the optional conformance base
   `TenantResolutionTestsBase.cs`. Helpdesk, the reference adopter, opts in with the claim first
   (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json`) and does not subclass that base.
   The unresolved-tenant `400` still names `HeaderName` beside `ClaimType` in every response
   (`TenantResolutionMiddleware.cs`), header listed or not. The Decision heading and the settings
   paragraph now say so.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The isolation model and the resolution defaults are unchanged: claim-only
by default, header by explicit opt-in, the unresolved-tenant `400` naming both `ClaimType` and `HeaderName`,
and background work draining per `(source, tenant?)` target. One description was incomplete.

1. **The optional conformance base holds three facts, not one.** The Decision named only the
   claim-before-header check. `TenantResolutionTestsBase` also asserts that header resolution is an
   explicit opt-in
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/TenantResolutionTestsBase.cs`, gated by the virtual `AllowsHeaderResolution`, default `false`) and that the health endpoints
   stay excluded, beside the claim-before-header fact. The v1.243.0 entry lists
   all three (`MMCA.Common/CHANGELOG.md`, the release heading). With tenancy enabled, a
   host that lists `Header`, as Helpdesk does
   (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json`), and subclasses the base also
   overrides `AllowsHeaderResolution` (the fact returns early when tenancy is disabled). The resolution-order Decision paragraph now says so.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The isolation model and the resolution defaults are unchanged: claim-only
by default, header by explicit opt-in, and the optional `TenantResolutionTestsBase` holding its three facts.

1. The code references in this ADR were re-checked against the source. The change the Revision (2026-10-21)
   and the Revision (2026-10-26) call the Breaking bullet is a `**Breaking:**` bullet under `### Changed` in
   the v1.243.0 entry of `MMCA.Common/CHANGELOG.md`, not a separate Breaking section.

## Revision (2026-11-07)
The forgotten-marker trade-off now has a gate a tenancy host can inherit. The isolation model, the
resolution defaults and the filters are unchanged.

1. **`TenantScopeConventionTestsBase`** ships in `MMCA.Common.Testing.Architecture`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/TenantScopeConventionTestsBase.cs`)
   with two facts. `EntitiesWithTenantId_ShouldImplement_ITenantEntity` fails when any
   concrete Domain or Infrastructure entity, framework or module, declares or inherits a `TenantId`
   property without implementing `ITenantEntity`, the marker that applies the named `Tenant` filter and
   the save interceptor (`.../Rules/Domain/ArchitectureRules.Tenancy.cs`).
   `ModuleEntities_ShouldBeTenantScoped_OrDeclaredGlobal` fails when a concrete module entity
   is neither tenant-scoped nor named in the subclass's `GlobalEntityTypes`, type full names or
   namespace prefixes matched ordinally (`ArchitectureRules.Tenancy.cs`). The second fact is the
   one that closes the trade-off: a new module entity without the marker now fails the build unless
   someone declares it global, and that declaration is a reviewed line in the test subclass rather than
   an absence. Framework entities are out of its scope, since whether a framework row is tenant-owned is
   the framework's decision (`ArchitectureRules.Tenancy.cs`).
2. **It is a host's opt-in, as the tenancy itself is.** The base is subclassed only in a host that
   enables tenancy, with an empty `GlobalEntityTypes` by default, so every module entity must be scoped
   until the subclass lists the shared ones (`TenantScopeConventionTestsBase.cs`). Common
   has no modules, so its own test calls only the first rule
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/EntityModel/TenantEntityConventionTests.cs`),
   and the second rule's fixture tests pin both outcomes
   (`.../Domain/EntityModel/TenantScopeFitnessTests.cs`). No consumer subclasses the
   base yet: Helpdesk, the reference tenancy adopter, is the planned first; ADC and Store stay
   single-tenant. Until a host subclasses it, the trade-off holds for that host as originally written.

## Revision (2026-11-23)
Re-verified against current source. The isolation model is unchanged: the tenant filter still composes with
soft-delete by name, writes are still guarded by `TenantSaveChangesInterceptor` registered between the audit
and domain-event interceptors, and background work still drains per `(source, tenant?)` target. One count in
Trade-offs was wrong.

1. **There is one parameterless `IgnoreQueryFilters()` call site in `MMCA.Common/Source`, not zero.**
   `EFFeatureFlagOverrideStore.SetAsync` calls it
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/FeatureFlags/EFFeatureFlagOverrideStore.cs`)
   on `FeatureFlagOverride`, an `AuditableBaseEntity<string>` that is not an `ITenantEntity`
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/FeatureFlags/FeatureFlagOverride.cs`), so it drops only
   the soft-delete filter and reads across no tenant. The doc comments at `EFReadRepository.cs` and
   `TenantSaveChangesInterceptor.cs` are still the only other mentions, and still nothing in
   `MMCA.Common/Source/Hosting` checks for the parameterless form. The Trade-offs bullet now says so;
   the Revised 2026-08-23 Status sentence keeps its "zero" as written.
2. The code references in this ADR were re-checked against the source. `OnConfiguring` keeps the
   three-interceptor chain and a two-interceptor fallback, `DbContextFactory.cs` holds the sole
   `TenantIdAccessor` assignment, and `BrokerMessageBus` stamps `MessageHeaders.TenantId`.

## Revision (2026-11-30)
MMCA.Common v1.324.0 (`MMCA.Common/CHANGELOG.md`). The isolation model (two named filters composed by
AND, one cached model per source, the write interceptor, DB-per-tenant routing) is unchanged; what an
unresolved tenant reads, and which callers may name a tenant, changed.

1. **The read filter fails closed.** The `Tenant` filter is now `IsAllTenantsScope || TenantId ==
   CurrentTenantId` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs`, documented). A required `TenantId` never equals null, so a scope that
   resolved no tenant reads no tenant-owned rows; before this release it read every tenant's rows. The
   write guard was already closed (an untenanted insert throws), so reads and writes now agree. Found
   because Helpdesk ran with `RequireTenant: false`, where an anonymous request that carried no tenant
   would have read every tenant's tickets.
2. **Seeing every tenant is an explicit call.** `ITenantContext` gains `IsAllTenants` and
   `SetAllTenants()` (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/ITenantContext.cs`). The scoped `TenantContext` keeps one answer per scope in both directions: `SetAllTenants()`
   throws once a tenant is set, and `SetTenant` throws once the scope is all-tenants
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/TenantContext.cs`). The
   context reads the flag live through `AllTenantsAccessor`, wired by `DbContextFactory` beside the
   tenant accessor (`ApplicationDbContext.cs`; `.../Persistence/DbContexts/Factory/DbContextFactory.cs`), so one compiled model still
   serves every scope. No framework processor calls it: Common declares no `ITenantEntity` of its own
   (the outbox, inbox and internal-command tables are not tenant-owned, and the outbox restores each
   row's origin tenant per dispatch), so only a host with tenant entities adds the call to its seeders,
   sweeps and operator flows (`MMCA.Common/UPGRADING.md`, [1.324.0] section).
3. **The header is trusted only on request.** `TenancySettings.TrustTenantHeader` (default false, `.../Persistence/Tenancy/TenancySettings.cs`) gates the `Header` strategy twice: the
   middleware ignores the header unless it is trusted
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/TenantResolutionMiddleware.cs`),
   and startup validation fails when `Tenancy:ResolutionOrder` lists `Header` without it
   (`.../Persistence/Tenancy/TenancySettingsValidator.cs`). Set it only where every request
   reaches the host through a gateway or a server-side client that sets the header itself.
4. **`TenantResolutionStrategy.Host` is removed.** It was defined and never implemented; the enum is
   `Claim` and `Header` (`TenancySettings.cs`). Because the configuration binder drops a list
   element it cannot convert, the raw `ResolutionOrder` values are checked at startup, so `"Host"` or a
   typo fails the boot instead of silently leaving the default order in force
   (`TenancySettingsValidator.cs`, registered at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`; a numeric value
   is caught at `TenancySettingsValidator.cs`).
5. **`RequireTenant: false` keeps meaning "global endpoints still run".** An unscoped request is not
   refused, but it now reaches only global data (`TenancySettings.cs`).
6. **Adoption.** ADC and Store stay single-tenant and are unaffected. MMCA.Helpdesk adopts the change in
   its v1.324.0 upgrade (pull request #261, open when this revision was written): `RequireTenant: true`,
   `TrustTenantHeader: true` because its UI is the server-side caller that sets the header, claim before
   header (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json` on that branch).
7. Superseded in place, marked rather than rewritten: the Decision's null-tenant paragraph, the "rejects
   only `Host`" sentence, the "Null-tenant-sees-all" Rationale bullet, and the physical-factory and
   "privileged mode" Trade-offs. The dated Revisions keep their wording.

## Revision (2026-12-06)
Re-verified against current source. The isolation model (two named filters composed by AND, one cached model
per source, the separate write interceptor, DB-per-tenant routing behind the same `DataSourceKey`) is
unchanged. The write side, the read-side bypass gate, the header trust rule and Helpdesk's adoption moved.

1. **An unresolved scope no longer writes tenanted rows.** Since MMCA.Common v1.330.0
   (`MMCA.Common/CHANGELOG.md`) only an all-tenants scope is unrestricted on the write side
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/TenantSaveChangesInterceptor.cs`).
   A scope that resolved no tenant and is not all-tenants throws `ForUnscopedWrite` on an update or
   delete of a tenanted row and on an insert that names a tenant; an untenanted
   insert throws `ForUnresolvedTenant` in both scopes. Reads and writes now require the same
   `SetAllTenants()` flag. The Decision's write paragraph says so. The Revision (2026-09-11) statement that
   untenanted deliveries run "in the system context, exactly as every delivery did before" is superseded
   too: an untenanted outbox row is delivered on a shared-target scope left unresolved
   (`.../Persistence/DataSources/TenantDataSourceTargets.cs`; `AmbientOrigin.RestoreTenant`
   returns early on a null tenant, `.../Context/AmbientOrigin.cs`), which reads no tenant-owned row
   and cannot update or delete one. That revision keeps its wording.
2. **The parameterless `IgnoreQueryFilters()` form is gated, and Common has none left.**
   `EFFeatureFlagOverrideStore.SetAsync` now names the soft-delete filter
   (`.../Persistence/FeatureFlags/EFFeatureFlagOverrideStore.cs`), so `MMCA.Common/Source` carries zero
   parameterless call sites. `ArchitectureRules.NoParameterlessIgnoreQueryFilters`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.QueryFilters.cs`)
   runs as a fact of `SoftDeleteEnforcementTestsBase` (`.../Bases/Domain/SoftDeleteEnforcementTestsBase.cs`, shipped in v1.330.0, `MMCA.Common/CHANGELOG.md`), which MMCA.Common, ADC, Store and Helpdesk each
   subclass. The Trade-offs bullet now says the read-side bypass fails an architecture test; ADR-055's
   rule is no longer the only partial cover.
3. **The header is read only when trusted.** The Decision's resolution paragraph now states the
   `TrustTenantHeader` condition (`TenantResolutionMiddleware.cs`) that the Revision (2026-11-30)
   added, and no longer says the unresolved-tenant 400 usefully tells a claim-only host's caller to send
   the header: the detail still names `HeaderName` regardless of the order, but a host that
   does not trust the header ignores it, and validation refuses to list `Header` without the trust flag
   (`.../Persistence/Tenancy/TenancySettingsValidator.cs`).
4. **Helpdesk is guarded by both tenancy conformance bases.** It subclasses `TenantScopeConventionTestsBase`
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`) and
   `TenantResolutionTestsBase`, overriding `AllowsHeaderResolution`
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Tenancy/TenantResolutionTests.cs`).
   Its upgrade to the fail-closed model is on `main`: `RequireTenant: true`, `TrustTenantHeader: true`,
   `ResolutionOrder` `[Claim, Header]` (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json`).
   The convention rule exempts `WebhookSubscription` by name
   (`.../Rules/Domain/ArchitectureRules.Tenancy.cs`).
5. **The cache trade-off names the all-tenants keyspace.** `TenantCacheKey.Scope` prefixes only a
   resolved tenant (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/TenantCacheKey.cs`)
   and no decorator reads `IsAllTenants`, so an all-tenants scope shares the unprefixed keyspace with an
   unresolved one and its invalidation evicts only unprefixed entries (`CachingCommandDecorator.cs`).
   Whether a cacheable query runs in an all-tenants scope today is not settled by this revision.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The isolation model (two named filters composed by AND, one cached model
per source, the separate write interceptor, DB-per-tenant routing behind the same `DataSourceKey`, per-tenant
background drain) is unchanged. MMCA.Common v1.340.0 split `ApplicationDbContext` and `OutboxProcessor` into
partial files, and one live Decision sentence still described the pre-v1.324.0 predicate.

1. **The Decision states the fail-closed predicate.** The tenant filter is
   `IsAllTenantsScope || TenantId == CurrentTenantId`, built with `Expression.OrElse`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs`, documented), so a scope with no resolved tenant reads no tenant-owned row. The Decision's
   predicate sentence still read `CurrentTenantId == null || ...` with no supersede marker (the Revision
   (2026-11-30) marked only the following null-tenant paragraph); it now gives the current predicate.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The isolation model (two named filters composed by AND, one cached model
per source, the separate write interceptor, DB-per-tenant routing behind the same `DataSourceKey`, per-tenant
background drain) is unchanged. What moved is when a background hop restores a stored tenant and what the
framework gateway does with a client-sent tenant header.

1. **A stored tenant can be verified before it is restored.** Verification is opt-in: the default
   (`Permissive`, no key) checks nothing, and with a key configured a failed check is only logged until
   `Enforce` is past any `EnforceAfterUtc`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningSettings.cs`, `OriginSigner.cs`). Since v1.343.0 (`MMCA.Common/CHANGELOG.md`)
   the outbox processor calls `AmbientOrigin.RestoreRow`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Dispatch.cs`, the tenant), which restores a refused row with no user and no tenant
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`) and every other
   row as before. `RestoreTenant` returns early on a null tenant, so the scope keeps
   whatever `CreateTenantScope` gave it: unresolved on a shared target, the target's tenant on a
   per-tenant one. On the broker hop a refused message is dead-lettered before any handler runs
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`).
   [ADR-150](150-authenticated-origin-on-background-hops.md) owns the design.
2. **The framework gateway removes a client-sent tenant header.** Since v1.342.0
   (`MMCA.Common/CHANGELOG.md`) `AddMmcaGateway` strips the tenant header from every proxied request
   unless `MmcaGateway:ForwardTenantHeader` is true
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewayReverseProxyExtensions.cs`, `GatewaySettings.cs`). The header name is the gateway host's own `Tenancy:HeaderName`, default
   `X-Tenant-Id` (`Transforms/GatewayTenantHeaderTransformProvider.cs`), and must match the services'. It sets no tenant header itself, so the
   Decision's resolution paragraph now says which callers can still use header resolution behind it.
3. **The design-time pipeline is not exactly the runtime one.** `DesignTimeDbContextHelper` registers the
   audit, domain-event, tenant and audit-trail interceptors
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Design/DesignTimeDbContextHelper.cs`)
   but not `OriginSigningSaveChangesInterceptor`, which every `AddInfrastructure` host registers
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`, `.../Messaging/OriginSigning/OriginSigningRegistration.cs`). The context resolves it with
   `GetService` (`ApplicationDbContext.Model.cs`), so design time still builds, and it acts only during
   a save, so the scaffolded model is the same.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-19)
The isolation model and the two resolution strategies are unchanged. What is added sits outside the API,
in the Blazor Server host that calls it.

1. **The need.** A system with no sign-in has no claim to resolve a tenant from, and its API, reachable
   only from the UI host, never sees the address a visitor typed. The UI host does. `Host` as an API
   strategy stays removed (Revision 2026-11-30): behind a server-side client the host name the API sees
   is the same for every visitor, so a strategy there could not tell two tenants apart.
2. **The mechanism.** `AddTenantFromBrowserHost(configuration)` on the server-side client of the host
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs`) binds
   `BrowserHostTenants` (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/BrowserHostTenantSettings.cs`; `HeaderName` defaulting to `X-Tenant-Id`, `Hosts`, a list of `BrowserHostTenantEntry`, each a `Host` and the `Tenant` it stands for) and adds `BrowserHostTenantHandler` to that
   client's pipeline. On every call the handler first removes any header of that name
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/BrowserHostTenantHandler.cs`), so a
   tenant named anywhere else on the client, default request headers included, never reaches the API. It
   then reads the host name of the request in scope (the page request during prerender, the connection
   of the circuit afterwards, the same source `BrowserOriginHandler` reads) without its port, and sets
   the header only when that host is listed (against a lookup that ignores case and is built
   once per handler instance, never per call). An unknown host, or a call with no visitor
   behind it, sends no tenant, and `Tenancy:RequireTenant` refuses it. There is no default tenant.
3. **A list, not a map keyed by host name.** A host name holds dots, and a map key becomes part of
   the configuration key, so a host set through an environment variable would put dots into the
   variable name (`BrowserHostTenants__Hosts__acme.example.com`). The list keeps every key a plain name
   (`BrowserHostTenants__Hosts__0__Host`, `BrowserHostTenants__Hosts__0__Tenant`), which is how a
   container platform passes settings.
4. **Fail-fast configuration** ([ADR-070](070-fail-fast-configuration-contract.md)). The host does not
   start when `Hosts` is empty, when an entry has a blank `Host` or `Tenant`, when a `Host` is not a
   bare host name (it carries a scheme, a port, a path or white space), when two entries name the same
   host in any case, or when `HeaderName` is blank; each failure names its key, with the index of the
   entry (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/BrowserHostTenantSettingsValidator.cs`, the per-entry rules, registered with `ValidateOnStart`).
5. **What this is and is not.** The API still resolves through the `Header` strategy with
   `Tenancy:TrustTenantHeader` true, which this ADR already allows where the only caller is a
   server-side client that sets the header itself. The handler makes that client the one writer. It is
   separation of tenants by address, not authentication: anyone who can reach the address of a tenant
   reads the data of that tenant, and a request that reaches the UI host under a forged host name is
   only as trustworthy as the forwarded-headers and ingress configuration of that host. It is safe only
   while the API is reachable from nothing but that host.

## Revision (2026-12-21)
MMCA.Common v1.349.0. Three additions, all inert with `Tenancy:Enabled` off.

1. **The tenant is in the issued access token.** `IAuthSessionIssuer` mints through
   `TenantStampingTokenService`, so every access token of the sign-in path (sign-in, refresh, two-factor
   completion) carries the tenant resolved in the scope under `Tenancy:ClaimType`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Tenancy/TenantStampingTokenService.cs`, registration factory `CreateIssuer`, claim added). Nothing is added when tenancy
   is off or no tenant is resolved, a claim of that type the caller already supplied stands, and tokens minted from `ITokenService` directly (view-as, machine clients) are not stamped. A token issued before this release carries no tenant claim until it is renewed; the next
   refresh stamps it (`MMCA.Common/UPGRADING.md`).
2. **Live delivery is addressed by tenant and user.** `TenantDeliveryAddress` is the one place that turns
   a tenant and a user into a live delivery address
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/TenantDeliveryAddress.cs`). A connection's user identifier is qualified with the tenant claim of its principal
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/ClaimBasedUserIdProvider.cs`, `TenantDeliveryAddress.cs`), and `SignalRPushNotificationSender` addresses the same
   qualified identifier from the tenant resolved in its own scope
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/SignalRPushNotificationSender.cs`). With no tenant the address is the bare user id (`TenantDeliveryAddress.cs`), so on a
   multi-tenant host a sender with no resolved tenant reaches no tenant's user: it fails closed
   (`SignalRPushNotificationSender.cs`). Channel groups are NOT qualified by tenant: two tenants
   that use one channel key share the group, so a multi-tenant app puts the tenant in its channel keys
   and checks it in its `IChannelJoinAuthorizer` (`MMCA.Common/UPGRADING.md`). The hub's side
   is in the Revision (2026-12-21) of [ADR-039](039-live-channel-push.md).
3. **Cache eviction by a consumer shares the tenant key scope.** Cached reads are keyed per tenant, so a
   caller holding only `ICacheService.RemoveByPrefixAsync` cannot build the key a read was stored under
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/IEntityCacheInvalidator.cs`). The
   scoped `IEntityCacheInvalidator.InvalidateAsync<TEntity>()`, registered by
   `AddApplication()` (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`),
   evicts `EntityCachePrefix.For<TEntity>()` scoped through `TenantCacheKey.Scope`, the same tenant-scoped
   prefix the caching decorators build
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/EntityCacheInvalidator.cs`).
   It evicts once now and once after a delay and is best effort: a cache failure is logged, not
   thrown. A scope with no resolved tenant evicts only the entries cached with no tenant,
   never a tenant's (`IEntityCacheInvalidator.cs`).

## Revision (2026-12-24)
MMCA.Common v1.354.0. The filter, the stamp and the routing are unchanged. What changed is the tenant of a scope that
an event handler opens while its event is handled in the process that raised it.

1. **The gap.** Such a scope had no tenant during a web request. Its reads returned no tenant-owned row, its writes of
   one were refused, a tenant with its own database was served from the shared one, a live message to a user reached
   nobody and a broadcast reached every tenant. The same handler under the outbox processor had the tenant.
2. **The rule.** The scope now has the saver's tenant and correlation id, with the outbox on or off, dispatched at once
   or after the commit. The Decision has a section on it. [ADR-003](003-outbox-dual-dispatch.md) records the dispatch.
3. **What breaks.** With tenancy on, a handler that called `SetAllTenants()` or `SetTenant` for another tenant on a
   plain scope now throws when the saver had a tenant. It opens the scope with `CreateTenantScope` instead
   (`MMCA.Common/UPGRADING.md`).
4. **Live delivery.** The Revision (2026-12-21) addresses a message by the tenant of the sender's scope. A sender
   resolved from a handler's scope now has that tenant, so its message reaches the user and its broadcast stays inside
   the tenant (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/SignalRPushNotificationSender.cs`).
5. **Process-wide caches read the shared database.** Stored permission grants and feature flag overrides are cached for
   the whole process, so their load withdraws the published origin and a tenant's database never fills them
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/PermissionGrantCache.cs`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/FeatureFlags/FeatureFlagOverrideSnapshot.cs`).
6. The anchors of the background-work section are refreshed.

## Revision (2027-01-01)
Re-verified against current source. The isolation model (two named filters composed by AND, one cached model per
source, the separate write interceptor, DB-per-tenant routing behind the same `DataSourceKey`) is unchanged. One
statement about the cache was wrong, and four descriptions were incomplete.

1. **Direct cache entries are not all safe without a tenant.** The Decision and the Trade-offs said that direct
   `ICacheService` consumers are keyed by subject and therefore safe. The login counters, one of the examples
   given, are in `ICounterStore` rather than `ICacheService` (only the lockout flag and its expiry are cache
   entries), and both are keyed by a hash of the email address, plus the client network in one scope, with no tenant
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.Lockout.cs`,
   `EmailIdentity.KeySegment`), and Helpdesk allows one account per address in each tenant (the unique index on
   `Email` and `TenantId` in its `UserConfiguration.cs`). The Trade-offs bullet now gives examples
   of keys that are separated and keys that are not, and the Decision names `EntityCacheInvalidator` as a direct
   consumer that scopes its own prefix.
2. **The output cache is tenant-aware on its own.** `PublicEndpointOutputCachePolicy` varies each entry by the
   resolved tenant
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs`). An unresolved
   tenant adds nothing to the key. The Decision's cache section now names it.
3. **More than the outbox runs per tenant.** `CreateTenantScope` is also called by the internal-command
   processors, cleanup and administration, `OutboxAdministration`, `AuditTrailCleanupJob`,
   `ViewAsGrantRetention`, `NotificationCleanupService` and `RefreshSessionCleanupService`
   (`AuditTrailCleanupJob` only for a tenant's own database). The Decision's background-work section now says so.
4. **`ITenantContext` is described in full.** The Decision now lists `IsAllTenants` and `SetAllTenants()`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/ITenantContext.cs`), which the Revision
   (2026-11-30) introduced.
5. **Helpdesk's tenant-owned entities include its accounts.** `User` in the Identity module implements
   `ITenantEntity` beside `Ticket` and `TicketComment`, and the per-tenant override covers the `Default` source
   only (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json`).
6. **Account-level entries carry the tenant (MMCA.Common v1.365.0).** Point 1 describes the keys up to v1.364.0,
   where one address in two tenants shared its tokens, counts and lockouts. The services that own those keys now
   take the scope's `ITenantContext` and build them with `TenantCacheKey.Scope`, which is public for an app's own
   keys (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/TenantCacheKey.cs`). An emailed link
   therefore works only at an address that resolves to the tenant that sent it. With no tenant resolved the keys
   are the same as before. The Trade-offs bullet now says so.
7. **A tenant with its own accounts database is recognized.** User ids start again in each such database.
   `IAccountDatabaseTenant`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/IAccountDatabaseTenant.cs`)
   answers the tenant when it overrides the data source of every account entity the host maps, and null
   otherwise (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Tenancy/AccountDatabaseTenant.cs`).
   `TenantStampingTokenService` then adds `acct_tenant` (`AuthClaimTypes.AccountTenant`) to the token, and it
   stamps view-as and machine-client tokens as well as those of the sign-in path.
