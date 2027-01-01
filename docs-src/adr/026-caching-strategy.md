# ADR-026: Two-Tier Caching: a Swappable `ICacheService` Substrate plus an HTTP Output-Cache Edge

## Status
Accepted (2026-06-27, amended 2026-07-10, 2026-07-23, 2026-07-25, 2026-08-14). **Amended by
[ADR-077](077-hybridcache-substrate.md) (2026-08-13)**: Tier 1's substrate gains a third, opt-in
implementation (`HybridCacheService`, L1 plus L2) writing under a disjoint `hc:` keyspace. The default
path is unchanged; see the Revision (2026-08-13) below. Revised 2026-08-18: **Tier 2 stops being
per-process**. An `OutputCacheEvictionRequested` integration event lets a mutation in one service evict
another service's output cache over the existing outbox, broker and inbox path, per tag and
best-effort, on a new `MMCA.Common.OutputCache` meter. Tier 1 is untouched by that change, which is the
mirror image of ADR-077's Tier-1-only amendment; see the Revision (2026-08-18) at the end. Revised
2026-08-23: the counter trade-off now records that `ICacheService`'s own `<remarks>` still anticipates a
Redis `INCR` override that no implementation provides, so a reader who starts at the interface is not
left with the opposite conclusion; anchors re-verified throughout. Amended 2026-09-01: an **optional
third tier on the client** is recorded, `IUiReadCache`, a per-circuit read-through cache over the API
client whose keys are the relative URL (path plus the full query) so they line up with Tier 2's
`QueryKeys = "*"` policy. It is shipped and DI-registered, but opt-in per UI service and passed by no
consumer app today; both server tiers are unchanged. See the Revision (2026-09-01) at the end.
Revised 2026-09-03: **the Redis wiring moved into the framework**. All seven ADC and Store services
reach Redis through `MMCA.Common.Aspire`'s `AddRedisCaching()` / `AddRedisOutputCaching()` wrappers
rather than Aspire's integrations directly, because the raw integrations register an untagged health
check that gated readiness (ADR-025), and all seven also opt into ADR-077's `HybridCacheService`, so
the memory-or-distributed auto-swap is the no-Redis path rather than the production one. Tier 2 gains
a cache-bypassing-roles policy overload. See the Revision (2026-09-03) at the end.
Revised 2026-09-07 (Tier-1 query cache keys carry the caller for a caller-scoped query, the public
output-cache policy varies by resolved tenant and reads roles through the one shared helper, and the
cache key prefix is namespaced per application by default).
Revised 2026-09-25 (all seven services call both Redis wrappers unconditionally and reach
`AddCommonHybridCache()` only when the redis connection string is configured, today through the
framework's guarded `AddCommonHybridCacheWhenRedisConfigured(...)` helper; ADC Conference's bypass
overload covers eleven of its twelve policies; the service and substrate anchors are refreshed). See
the Revision (2026-09-25) at the end.
Also revised 2026-07-24, 2026-07-28, 2026-08-01, 2026-08-07 and 2026-08-31 (substrate corrections and
anchor refreshes; see those sections). Revised 2026-10-01 (the hybrid opt-in moved into the guarded
framework helper `AddCommonHybridCacheWhenRedisConfigured(...)`, and the client tier's store became
generation-checked). See the Revision (2026-10-01) at the end.
Revised 2026-10-06: the client tier invalidates after any write that may have landed, not only after
a successful one, the default TTL is host-configurable through `Cache:DefaultDuration`, and ADC
Conference's eleven-of-twelve count is scoped to its public-read policies beside the built-in
`ConferenceCache` policy. See the Revision (2026-10-06) at the end.
Revised 2026-10-07: with Redis configured, the 30-second local expiration is also the cross-replica
backstop, because a `HybridCacheService` removal does not reach other replicas' L1 copies; anchors
refreshed after the v1.233.0 release.
Revised 2026-10-21: `ICacheService`'s own comments now agree that no shipped `IncrementAsync` is
atomic or uses Redis `INCR`, so the interface caveat is retired; all seven services declare a `NoCache`
output-cache base, the two adopters included; the role-claim types are matched case-sensitively and
only role values case-insensitively; anchors refreshed.
Revised 2026-10-26: anchors refreshed after the v1.261.0 release and consumer sweep.
Revised 2026-10-28: anchors refreshed after the v1.265.1 release and consumer sweep.
Revised 2026-11-04 (Common v1.277.0): `DistributedCacheService` and `RedisPrefixScanner` are removed.
`HybridCacheService` is the only shared-store substrate, prefix invalidation is one Redis write of a
generation token instead of a keyspace SCAN, a non-empty prefix must end at `:` in every store, and
resolving `ICacheService` throws when a distributed cache has no hybrid cache over it. The Decision and
Trade-offs describe that state; the dated revisions below that name `DistributedCacheService`,
`RedisPrefixScanner` or SCAN record the removed design as it stood on their date. See the Revision
(2026-11-04) at the end.
Amended 2026-11-17: **the optional client tier is removed** (MMCA.Common v1.301.0). `IUiReadCache`,
`UiReadCache` and `UiReadCacheOptions` are deleted; the one consumer that adopted the tier withdrew it
the same day after stale reads failed its end-to-end gate, and none adopted it since. Caching is two
server tiers again, which is what this ADR always decided. The dated revisions that describe the
client tier record it as it stood on their date. See the Revision (2026-11-17) at the end.
Revised 2026-11-23: the Redis wrappers, the guarded hybrid helper and `AddOutputCache` with its
`NoCache` base are called once by the composed service host (`AddMmcaServiceHost`) rather than by
each service, the two output-cache adopters opt into the Redis store with `UseRedisOutputCaching`,
Store Catalog has three public-read policies, ADC Conference bypasses ten of its eleven (one by
permission too) beside a twelfth `ConferenceCache` policy, and anchors are refreshed; the
eviction handler's 2026-08-18 non-reuse reason is recorded as contradicted by source (the API
package already calls `BestEffort`).
Revised 2026-11-30 (v1.324.0): the CQRS query cache that consumes this substrate is a host opt-in,
`AddQueryCaching()`; without it `IQueryCacheable` and `ICacheInvalidating` are inert, so a host that
caches no query results no longer pays a prefix bump and a delayed re-eviction on every write. The
populate-lock wait defaults to five seconds instead of unbounded. The substrate and the output-cache
edge are unchanged; see the Revision (2026-11-30) at the end.
Revised 2026-12-03 (MMCA.Common v1.331.0): `CacheOptions` keeps only `DefaultDuration`; the
entry-options default is removed and the stores apply the configured duration themselves. See the
Revision (2026-12-03) at the end.
Revised 2026-12-06: counters moved off `ICacheService` to the atomic, fixed-window `ICounterStore`
(MMCA.Common v1.325.0), reversing the non-atomic counter position; `MemoryCacheService` invalidates
prefixes by generation tokens, `AddCommonHybridCache` throws at registration without a shared
distributed cache, the public output-cache policy also gates on and keys by the API version, ADC
Conference's `ConferenceCache` policy is gone, and anchors are refreshed. See the Revision
(2026-12-06) at the end.
Revised 2026-12-08: anchors refreshed after the v1.341.0 release.
Revised 2026-12-18: Store Sales is the third output-cache adopter (one five-minute policy on the Redis
store), a login lockout is also recorded in `ICounterStore` so one reached during a cache outage still
applies on the replica that counted it, the `ICacheService` member list is complete, and anchors are
refreshed.
Revised 2026-12-23 (MMCA.Common v1.352.0): the shared cache store, the invalidation tokens and the distributed lock
join the counter store's outage circuit, but only while the Redis client is disconnected, and every
framework Redis connection gives up on a command after two seconds; see Revision (2026-12-23).
Revised 2027-01-01: the store is described as an explicit startup registration rather than an auto-swap, ADC
Conference has twelve public-read policies with eleven bypassing privileged callers and the permission
bypass on its session materials policy, anonymous callers are no longer described as exempt from the
rate limiter, the removed client tier leaves Related, the output-cache key is recorded as leaving out the
host name, and the ended-view marker is recorded as read through a probe that reports an unreadable store.

## Context
The framework needs caching in two distinct places. Inside the application pipeline, query results
are memoized and invalidated on mutation (the Caching decorators of ADR-014, keyed by
`IQueryCacheable` / `ICacheInvalidating`), and a lockout flag backs login protection (ADR-029;
its brute-force counters live in `ICounterStore`, see Trade-offs). At the HTTP edge, public/anonymous read endpoints want their responses served without
touching a handler at all. These two needs have different lifetimes, different invalidation models,
and different failure tolerances, so a single cache primitive does not fit both.

The application-pipeline need also has to survive the monolith-to-services move (ADR-006/008): the
same handler code runs in a single process (where an in-process cache is correct and cheapest) and in
a scaled-out container app (where each replica's private memory cache would drift and a shared store
is needed). We did not want handlers to know which deployment they are in.

This ADR records the caching decisions themselves. ADR-014 owns the decorator *ordering* and the
marker interfaces; this ADR owns the *substrate, the two tiers, and the invalidation semantics* they
sit on.

## Decision
Cache in two tiers, each with its own substrate.

### Tier 1: an application `ICacheService` substrate with a memory-or-distributed store chosen at startup
- **One abstraction.** `ICacheService` (`MMCA.Common.Application/Interfaces/ICacheService.cs`) exposes
  `GetAsync`, `TryGetAsync` (which reports presence separately from the value, so a
  cached `default(T)` is not mistaken for a miss), `GetFromSharedStoreAsync` (which reads past
  any process-local copy), `SetAsync`, `RemoveAsync`, `RemoveByPrefixAsync`
  and `GetOrCreateAsync` (best-effort stampede protection per process). Application code (the ADR-014
  Caching decorators, `LoginProtectionService`) depends on this interface, never on a concrete
  cache or on Redis. Counters are not part of it: they live in `ICounterStore`
  (`MMCA.Common.Application/Interfaces/ICacheService.cs`, `ICounterStore.cs`), so
  `LoginProtectionService` takes both, counting in the counter store and keeping the lockout flag
  and the instant the lockout ends (a second key) in the cache
  (`MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs`; the two
  cache writes at `Auth/LoginProtectionService.Lockout.cs`). The lockout is also recorded as a
  marker counter in `ICounterStore` (`LoginProtectionService.Lockout.cs`) and the check honors
  either record, so a lockout reached during a Redis outage still applies on the replica
  that counted it (the counter store's process-local fallback, see Trade-offs); the flag and its
  expiry are read through `GetFromSharedStoreAsync`.
  [ADR-029](029-authentication-brute-force-protection.md) owns the lockout design, including its
  network and account scopes.
- **The backing store is chosen at startup, not in code (amended by ADR-077).** `AddCaching(configuration)`
  (`MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`, where the configuration parameter is optional,
  called from `AddInfrastructure` at `MMCA.Common.Infrastructure/DependencyInjection.cs`) registers
  `MemoryCacheService` with `TryAddSingleton` (`DependencyInjection.Caching.cs`). The shared-store substrate
  is `HybridCacheService` (L1 in-process plus L2 distributed, ADR-077), registered by
  `AddCommonHybridCache(...)` (`MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`), which replaces
  the registration this call made (`RemoveAll<ICacheService>`). A host that registers a real
  `IDistributedCache` (one that is not the in-memory `MemoryDistributedCache`) without that call does not fall
  back to memory: resolving `ICacheService` throws an `InvalidOperationException` naming
  `AddCommonHybridCache`, because a silent in-process fallback would make single-use records and the lockout
  flag per-replica. The monolith with no distributed cache gets in-process caching for free; a host that wires
  Redis gets the shared store with no application-code change. This is the same "monolith now, scale or
  extract later" extension point as `InProcessMessageBus` vs `BrokerMessageBus` (ADR-003/006/008).
  `AddCommonHybridCache`, unlike the Redis wrappers in Trade-offs below, does not no-op without Redis: it
  fails fast at registration, throwing an `InvalidOperationException` when no `IDistributedCache` is
  registered before it, or only the in-memory `MemoryDistributedCache`
  (`EnsureSharedDistributedCacheRegistered`). So the framework pairs it with a guarded helper,
  `AddCommonHybridCacheWhenRedisConfigured(configuration, connectionName = "redis")`
  (`MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`), which calls it only when the named connection
  string is non-empty and otherwise leaves the registration untouched. No service calls that helper itself:
  the composed service host does, once, for every service built on it
  (`services.AddCommonHybridCacheWhenRedisConfigured(configuration)`,
  `MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`), and all seven ADC and
  Store services are built on it through `builder.AddMmcaServiceHost(...)`: ADC Conference
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`), Notification
  (`.../MMCA.ADC.Notification.Service/Program.cs`), Engagement (`.../MMCA.ADC.Engagement.Service/Program.cs`),
  Identity (`.../MMCA.ADC.Identity.Service/Program.cs`), Store Catalog
  (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`), Sales
  (`.../MMCA.Store.Sales.Service/Program.cs`) and Identity (`.../MMCA.Store.Identity.Service/Program.cs`). So
  `HybridCacheService` is the live `ICacheService` wherever Redis is configured, and `MemoryCacheService` is
  what runs where it is not: local runs, tests, and any host that wires no Redis.
- **Prefix invalidation by generation tokens, in both stores.** Neither store walks the keyspace
  (`IMemoryCache` has no key-enumeration API, and the shared store must not SCAN): every `:` boundary
  of a key (the empty root, then each prefix ending at `:`) carries a generation token, the tokens in
  force are folded into the key an entry is stored under, and `RemoveByPrefixAsync` replaces one token,
  so every entry written under the old token stops being addressed and expires on its own TTL
  (`MMCA.Common.Infrastructure/Caching/CachePrefixGenerations.cs`, which serves both
  `HybridCacheService` and `MemoryCacheService`; the memory store holds no key index, `MemoryCacheService.cs`, the tokens). With Redis the invalidation is one `SET` under
  `{namespace}hcg:{prefix}`, whatever the size of the keyspace, and every replica observes it
  (`CachePrefixGenerations.cs`, the write, the key built); when no
  `IConnectionMultiplexer` is registered the tokens live in the process, so the invalidation reaches
  that process only and is warned once. `MemoryCacheService` never uses a multiplexer: it
  builds its tokens with no Redis and a discarded logger, so its invalidation is always process-local
  and logs no such warning (`MemoryCacheService.cs`). Both stores
  enforce one argument contract: a prefix is empty or ends at a `:` boundary, otherwise
  `ArgumentException` (`MMCA.Common.Infrastructure/Caching/CachePrefixContract.cs`, called at
  `MemoryCacheService.cs` and `HybridCacheService.cs`), the shape every
  `ICacheInvalidating.CachePrefix` takes (`MMCA.Common.Application/Interfaces/ICacheService.cs`, the shape named).
- **A short default TTL bounds staleness.** The 30 seconds is one figure with one home:
  `CacheOptions.DefaultDuration` (`= TimeSpan.FromSeconds(30)`, `MMCA.Common.Infrastructure/Caching/CacheOptions.cs`), a bare `TimeSpan` and the only member of
  that static class, so every store, whatever its entry-options type, defaults to the same policy
  instead of hard-coding a second 30 seconds; callers may override per entry. A host may also move the
  default without code: `CacheSettings.DefaultDuration`
  (`MMCA.Common.Infrastructure/Caching/CacheSettings.cs`, the `Cache:DefaultDuration` key, at least
  one second) defaults to `CacheOptions.DefaultDuration`, is bound and validated at startup by
  `AddCaching` when it receives configuration
  (`MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`), and is what the cache services
  apply to an entry whose caller supplies no expiration (`MemoryCacheService.cs`, `HybridCacheService.cs`). The same section carries the memory store's entry limit
  (`CacheSettings.cs`), an optional L1 ceiling for `HybridCacheService` (at least one second
  when set) and the populate-lock timeout. The short default means even a prefix invalidation that
  cannot reach every replica (memory mode, or the hybrid store without a multiplexer, where the
  generation tokens are process-local) self-heals within seconds. With Redis configured the bound is
  the local expiration: a single-key removal clears L2 and this process's L1, but other replicas' L1
  copies keep serving the removed value until their local expiration lapses
  (`MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`), and a prefix invalidation
  reaches another replica once its remembered generation token expires, within the local duration plus
  one refresh round trip (`MMCA.Common.Infrastructure/Caching/CachePrefixGenerations.cs`). Both
  are bounded by `Cache:LocalCacheDuration` (30 seconds by default, `HybridCacheService.cs`; the L1
  lifetime is the shorter of the entry TTL and that ceiling, `WriteOptions`, the
  comparison).

### Tier 2: an HTTP output-cache edge
- **The pipeline always enables it; policies are opt-in per host.** `MMCA.Common.API` calls
  `app.UseOutputCache()` in the shared middleware pipeline, which is a builder of named steps rather
  than a run of inline calls: the step is registered at
  `MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs` under the name
  `MiddlewarePipelineStepNames.OutputCache`
  (`MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineStepNames.cs`). The pipeline ships no
  policies. The composed service host registers `AddOutputCache(...)` once for every service built on
  it, with a `NoCache` base policy, then hands the options to the service's own
  `ConfigureOutputCache` callback
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`, the
  base), so all seven services carry the `NoCache` base and no service registers
  `AddOutputCache` itself. The two Identity services, Engagement and Notification supply no callback,
  while the services with public reads worth caching add real cacheable named policies on top of that
  base (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`, `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`, `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`). ADC Conference, Store Catalog
  and Store Sales are the adopters today, with named policies and `[OutputCache]` on their public read
  controllers. Sales registers one, `SalesCacheTags.BestSellersPolicy`, for five minutes,
  applied to the anonymous best-sellers ranking
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/BestSellersController.cs`).
- **Public-read policies cache authenticated requests too (amended by ADR-040).** The framework UI
  attaches a Bearer token to every outgoing API request, including reads of `[AllowAnonymous]`,
  user-independent endpoints, and ASP.NET Core's built-in default output-cache policy refuses to serve
  or store a cached response for any request carrying an `Authorization` header. So the adopters do not
  cache only anonymous traffic: they register their public-read policies through
  `OutputCacheOptions.AddPublicEndpointPolicy(name, expiration, tags)`
  (`MMCA.Common.API/Caching/OutputCacheOptionsExtensions.cs`), backed by
  `PublicEndpointOutputCachePolicy` (`MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs`),
  whose `CacheRequestAsync` caches GET/HEAD regardless of the caller's auth state
  (`MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs`, via the private helpers
  `IsCacheableRequest` / `IsBypassedCaller` at
  `MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs`). On a host that
  versions its API, caching also requires a readable API version: a request whose version is
  ambiguous or unparseable is neither served from nor stored into the cache, and the
  resolved version joins the key so a v1 body is never replayed to a v2 request. The host name is not part
  of the key, so the policy also requires a response that does not depend on it (ADR-040 owns that
  rule). ADC Conference, Store Catalog
  and Store Sales register these policies and apply them on their public read controllers; ADR-040 records
  that the built-in default policy served 0% of logged-in (bearer-carrying) traffic on conference day.
- **One adopter exempts a privileged role from the cache.** `AddPublicEndpointPolicy` has a second
  overload taking cache-bypassing roles, `AddPublicEndpointPolicy(name, expiration, bypassRoles, tags)`
  (`MMCA.Common.API/Caching/OutputCacheOptionsExtensions.cs`): a caller in one of the named roles
  skips the cache entirely, no lookup and no storage, and always reads fresh. The policy class also
  takes a list of cache-bypassing permissions through a four-argument constructor
  (`MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs`, the role check and the
  permission check), which no `AddPublicEndpointPolicy` overload exposes, so a host that
  needs it registers the policy with the built-in `AddPolicy(name, policy)`. Store Catalog's three
  policies and the one in Store Sales use the plain overload and cache every caller alike
  (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`; `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`).
  ADC Conference exempts privileged callers from eleven of its twelve public-read policies, passing an
  `adminBypassRoles` array projected from `ConferenceReadAudience.PrivilegedRoles`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`), the same list the API
  layer's visibility checks read, because those roles receive an elevated payload (unpublished rows)
  that must never be stored under a key the public shares. Ten of the eleven use the bypass overload. The
  eleventh, the session materials policy (`ConferenceCacheTags.SessionAssetsPolicy`), constructs the policy
  directly so it can also bypass a caller holding `ConferencePermissions.SessionAssetsManage`, because the
  session-assets read answers that permission with materials the public cannot see, and wraps it in
  `SessionAssetsOutputCachePolicy`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Caching/SessionAssetsOutputCachePolicy.cs`),
  which keeps a caller whose token carries a speaker id out of the cache as well
  ([ADR-040](040-authenticated-output-caching-for-public-reads.md) owns that rule).
  So "cache authenticated requests too" holds for the attendee and anonymous traffic that is the
  conference-day load, and stops at the privileged reader. The one public-read policy with no bypass
  list, `NowNextCache`, returns the same payload to every role. Those twelve are all the
  named policies Conference registers: there is no further plain built-in policy beside them.
- **The output-cache store itself is Redis-backed wherever a service that caches responses runs more
  than one replica.**
  `AddOutputCache` defaults to a per-replica in-memory store, so a tag eviction reaches only the replica
  that served the mutation. All three adopters register a shared store through the framework wrapper
  `builder.AddRedisOutputCaching()`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs`), which holds
  the framework's single `AddStackExchangeRedisOutputCache(...)` call and no-ops when the named
  connection string is blank. The store opens no connection of its own: it rides the
  host's `IConnectionMultiplexer`, registering the Redis client itself only when none is
  registered yet. They reach it by setting the service-host option
  `UseRedisOutputCaching = true`
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MmcaServiceHostOptions.cs`), which the
  composed host checks before calling the wrapper
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`): ADC
  Conference (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`), Store Catalog
  (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`) and Store Sales
  (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`). No other service sets it.
  Sales does so for a different reason than eviction: nothing evicts its ranking before the five-minute
  TTL (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/Caching/SalesCacheTags.cs`), and
  the shared store keeps each replica from computing the ranking for itself
  (`MMCA.Store.Sales.Service/Program.cs`).
  The adopters still lean on the wrapper's no-op where no Redis is configured.
  `AddOutputCache` registers its store with `TryAdd`, so the explicit registration wins regardless of
  call order, and with no Redis configured the in-memory store still applies, which is correct at a
  single replica. ADR-040's 2026-07-25 amendment
  makes the shared store the expected posture for any multi-replica deployment. The practical effect is
  that both tiers ride the same Redis instance: Tier 1 through `IDistributedCache`, Tier 2 through the
  output-cache store.

### The client tier was removed (amended 2026-11-17)
From 2026-09-01 to 2026-11-17 the framework shipped an optional third tier, `IUiReadCache`, a
per-circuit read-through cache over the API client keyed by the relative URL. It was opt-in per UI
service through an optional `EntityServiceBase` constructor parameter, and it is gone as of MMCA.Common
v1.301.0:

- **It failed the one adoption it had.** Store opted all six of its UI services in with v1.175.0 and
  withdrew them the same day (Store #110): child-entity writes did not invalidate the parent's prefix
  (a variant edit re-read a stale product) and cross-service journeys (profile, checkout) read values
  up to 60 seconds old, which failed four end-to-end workflows and skipped the deploy. No consumer
  opted in afterwards.
- **What replaced it is a plain read.** `EntityServiceBase.SendGetAsync<T>(url, cancellationToken)`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs`) is the GET
  through the retry pipeline that the cache path wrapped; the former `GetCachedAsync` callers call it.
  The `UiReadCache` configuration section is ignored, and sign-out no longer has a client cache to clear.
- **Client-side staleness stays an application decision.** A UI that needs to avoid re-reading hot
  reference data memoizes it in a purpose-built lookup service with its own invalidation (ADC's event
  and speaker lookups do), where the invalidation rules match the one read pattern they serve.

## Rationale
- **One substrate, chosen by environment.** Keeping `ICacheService` as the only thing application code
  sees lets the deployment decide memory vs distributed, with no per-handler branching. The shared store
  is an explicit registration, which the composed service host makes whenever the Redis connection string
  is configured, so a service built on it has nothing to remember. A host that registers a shared
  distributed cache itself and forgets `AddCommonHybridCache` fails when `ICacheService` resolves, rather
  than silently caching in memory.
- **Two tiers because the jobs differ.** Tier 1 memoizes handler results and invalidates them precisely
  on mutation (prefix/`ICacheInvalidating`). Tier 2 skips the handler entirely for public reads at the
  HTTP edge. It began as the anonymous-traffic lever ADR-019 leans on (anonymous callers were then exempt
  from the global rate limiter, so output caching absorbed that load instead; by framework default the
  limiter now meters them per client address, and [ADR-019](019-rate-limiting.md) owns the current rule
  and where each app applies it); as amended by ADR-040 the
  adopters' public-read policies now cache authenticated (bearer-carrying) requests too, so the edge
  absorbs logged-in read load as well (the anonymous-only description is the pre-ADR-040 behavior). They
  are not unified by design: different keys, different lifetimes, different eviction.
- **TTL-bounded correctness over distributed-invalidation guarantees.** A short default TTL makes the
  cache eventually consistent cheaply, so the system stays correct-enough even where prefix invalidation
  is best-effort, rather than depending on a perfectly fan-out invalidation.

## Trade-offs
- **Memory mode is per-replica.** In the in-process store each replica caches independently; a
  scaled-out deployment that did not wire Redis would see cross-replica staleness bounded only by the
  TTL. The framework's answer is to register a distributed cache once scaled out (both apps do), which
  bounds cross-replica staleness rather than removing it: with Redis configured each replica still
  holds an L1 copy, and an eviction on one replica leaves the others' copies serving for up to
  `Cache:LocalCacheDuration` (`MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`; see the next bullet).
- **Cross-replica prefix invalidation needs the multiplexer, and the composed service host registers it
  once through one framework wrapper.** `HybridCacheService.RemoveByPrefixAsync`
  (`MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`) writes its generation token
  through the `IConnectionMultiplexer` the registration resolves
  (`MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`); without one the tokens are
  process-local, so the invalidation reaches the invalidating process only and is warned once
  (`MMCA.Common.Infrastructure/Caching/CachePrefixGenerations.cs`). Putting it there is no
  longer each host's business: `builder.AddRedisCaching()`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs`) registers the
  distributed cache and the client together, both with `DisableHealthChecks = true`, and
  no-ops when the named connection string is blank. The wrapper exists because the raw Aspire
  integrations register an untagged `StackExchange.Redis` health check, which readiness therefore
  includes, and against Azure Managed Redis that check issues `CLUSTER INFO`, a command the client
  refuses outside admin mode: every probe threw and every replica reported not ready
  ([ADR-025](025-startup-warmup-readiness.md) owns that decision and the PING-only replacement check).
  The wrapper is called once, unconditionally, by the composed service host
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`), since it
  no-ops on its own (`RedisCachingExtensions.cs`), so all seven ADC and Store services reach it
  through `AddMmcaServiceHost` (Tier 1 above lists the seven call sites). Only
  `AddCommonHybridCache()`, which throws rather than no-ops without a shared distributed cache, is
  reached conditionally, through the guarded `AddCommonHybridCacheWhenRedisConfigured(...)` helper the
  same host calls (`ServiceHostBuilderExtensions.cs`). No service
  `Program.cs` in either repo's `Source/` tree calls `AddRedisCaching`. The wrappers in
  `RedisCachingExtensions.cs` hold the framework's `AddRedisDistributedCache` / `AddRedisClient`
  calls: `AddRedisCaching` makes both, and `AddRedisOutputCaching` registers the client a
  second way only when no client is registered yet. So whenever Redis is
  configured, a prefix invalidation is one Redis write that every replica observes, whatever the size
  of the keyspace. It does not reach every copy at once, though: another replica's L1 copy of a single
  removed key keeps serving until its local expiration lapses
  (`MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`), and another replica stops
  serving an invalidated prefix once its remembered token expires, within `Cache:LocalCacheDuration`
  (30 seconds by default) plus one refresh round trip
  (`MMCA.Common.Infrastructure/Caching/CachePrefixGenerations.cs`); a read that must see a
  removal everywhere goes through `GetFromSharedStoreAsync` (`HybridCacheService.cs`). So the 30-second
  bound is the cross-replica backstop in hybrid mode as well as the whole answer in memory mode, where
  prefix removal self-heals within seconds instead.
- **Distributed mode pays serialization and a network hop.** Values cross the wire as JSON; large or
  hot objects cost more than the in-process path.
- **Counters are not cache entries.** A counter written through a get and a set cannot be
  incremented atomically, so the cache has no increment member: counters live in `ICounterStore`
  (`MMCA.Common.Application/Interfaces/ICacheService.cs`; `MMCA.Common.Application/Interfaces/ICounterStore.cs`, `IncrementAsync`), registered by
  `AddCaching` beside the cache and chosen the same way as the distributed lock
  (`MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`). With a multiplexer the
  `RedisCounterStore` increments and sets the expiry in one Lua script, so the count is atomic across
  replicas (`MMCA.Common.Infrastructure/Caching/RedisCounterStore.cs`, the call)
  while Redis answers; on a Redis fault, or while its outage circuit is open, it counts in a
  process-local `InMemoryCounterStore` instead, so through an outage each replica enforces its limits
  on what it saw itself (`RedisCounterStore.cs`; `ICounterStore.cs`);
  with no multiplexer `InMemoryCounterStore` counts in the process. The window is fixed: the first increment
  sets the lifetime and later increments never extend it (`ICounterStore.cs`). The
  `WRONGTYPE` hazard that once kept counters non-atomic does not arise, because counters are plain
  Redis strings under their own `ctr:` segment, disjoint from the hash-shaped cache entries under
  `hc:` (`RedisCounterStore.cs`). This reverses the earlier accepted position (a non-atomic
  read-modify-write through the cache, chosen for readability) as of MMCA.Common v1.325.0
  (`MMCA.Common/CHANGELOG.md`); see the Revision (2026-12-06).
- **Output caching is opt-in per service.** The composed host registers `AddOutputCache` with the
  `NoCache` base for every service
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`), so a
  read-heavy service that supplies no `ConfigureOutputCache` callback with a real named policy
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MmcaServiceHostOptions.cs`) gets no edge
  caching (the `NoCache` base is the safe default), the same audit-the-inventory caveat as other opt-in
  capabilities (ADR-019/020/021). Adopting a policy is only half the decision: the store behind it is
  per-replica memory unless the service also sets `UseRedisOutputCaching` (`MmcaServiceHostOptions.cs`),
  which makes the host call the shared Redis output-cache wrapper (`ServiceHostBuilderExtensions.cs`, Tier 2 above), and that is what a multi-replica adopter needs for tag eviction to reach every replica
  (ADR-040).
- **No client tier, by decision.** The framework offers no client-side read cache (removed
  2026-11-17), so every UI read reaches Tier 2 or the handler. The cost is a round trip per read on a
  hot page; the gain is that a user never sees a value older than the server's own caches allow, and
  an application that measures a hot reference read memoizes that one read where its invalidation is
  obvious.

## Revision (2026-09-07)
Four changes from the 2026-09-07 security review. The tiers themselves are unchanged.

1. **Tier-1 keys are caller-scoped where the result is caller-scoped** (SEC-Common-19 /
   SEC-Common-37). `CachingQueryDecorator` composes
   `TenantCacheKey.Scope(tenantContext, UserCacheKey.Scope(cacheable, cacheable.CacheKey))`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/CachingQueryDecorator.cs`).
   `UserCacheKey`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/UserCacheKey.cs`) appends
   the target user when the query implements `IUserScopedRequest`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/IUserScopedRequest.cs`); the
   `ISharedQueryCache` marker
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Markers/ISharedQueryCache.cs`) opts a
   genuinely public result back out. Because the caller segment is a suffix, prefix invalidation
   still clears every caller's copy in one sweep.
2. **The public output-cache key varies by resolved tenant** (SEC-Common-46).
   `PublicEndpointOutputCachePolicy` stamps `ITenantContext.TenantId` into `CacheVaryByRules` under
   the `t` key
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs`), mirroring the `t:{tenantId}` prefix the CQRS decorators already used. An unresolved
   tenant (a single-tenant host, a background call) adds nothing to the key, so nothing changes for
   the deployments that have no tenant.
3. **Roles are read one way.** The policy's bypass check goes through
   `ClaimsPrincipalExtensions.HasRole`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`, over
   `GetRoleValues`, which reads `ClaimTypes.Role`, `role` and `roles`
   case-insensitively), applied at `PublicEndpointOutputCachePolicy.cs`. A narrower read here
   than the permission handler's meant a privileged caller under an unmapped claim type could have
   an elevated response stored under the shared public key.
4. **The cache key prefix is namespaced per application.** `Cache:KeyPrefix` left unset now defaults
   to the resolved application namespace
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs`, rationale), and the distributed-lock keyspace follows it. Two applications sharing one Redis no longer
   collide, at the cost of a cold cache on the deploy that adopts it.

## Revision (2026-12-23)
An outage test on ADC found that with Redis stopped each request waited out several client timeouts in
a row, longer than the deadline of the internal call it was serving, so pages failed that could have been
answered from the database.

1. **Two seconds, not five.** `RedisTimeoutDefaults`
   (`MMCA.Common/Source/Build/Redis/RedisTimeoutDefaults.cs`) sets the synchronous timeout of every
   connection the framework opens, and the asynchronous one follows it. A timeout named in the connection
   string, or set by a configurator, wins.
2. **One circuit per connection for everything that degrades.** `RedisOutageGuard`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Redis/RedisOutageGuard.cs`) sends the cache's, the invalidation
   tokens' and the lock's commands through the circuit `RedisCounterStore` already used. The two-level
   cache reaches Redis through `OutageAwareDistributedCache`, a keyed `IDistributedCache`; the host's own
   unkeyed registration is untouched.
3. **A command is held back only while the circuit is open and the client reports no connection.** The open
   circuit alone is a suspicion left by one slow command. A deleted-user, lockout or ended-view marker that
   is not read counts as absent, and an invalidation token that is not read lets an entry another replica
   dropped be served, so a suspicion may not skip a read. A counter has a local answer, so the counter store
   and the rate limiter still use the open circuit alone.
4. **What a held-back command answers.** A read is a miss, as a failing read already was. A write, a
   removal and a lock attempt fail with the exception an unreachable server raises.
5. **Only an outage opens the circuit.** A lost connection or a timeout does. An error reply (a server at
   its memory limit), an entry over the read limit and a caller that gave up do not.

The trade-off: a network path that hangs while the client still reports a connection costs each command
two seconds until the client notices. That was accepted over skipping a security marker.

## Related
ADR-014 (the Caching decorators and `IQueryCacheable` / `ICacheInvalidating` markers that consume this
substrate), ADR-019 (output caching as the anonymous-traffic lever, and `LoginProtectionService` is
another `ICacheService` consumer), ADR-006 / ADR-008 (the same monolith-to-services swap boundary this
substrate follows), [ADR-025](025-startup-warmup-readiness.md) (why both tiers reach Redis through
`MMCA.Common.Aspire`'s `AddRedisCaching` / `AddRedisOutputCaching` wrappers rather than Aspire's
integrations directly, and the PING-only health check that replaced the untagged one), ADR-040
(amends this ADR's Tier 2: the adopters' public-read policies cache authenticated, bearer-carrying
requests too, not only anonymous traffic),
[ADR-077](077-hybridcache-substrate.md) (amends this ADR's Tier 1: the opt-in `HybridCacheService`
substrate and the disjoint `hc:` keyspace that generalizes the `WRONGTYPE` lesson; counters now sit
under their own `ctr:` segment in `ICounterStore`, per the counter trade-off above),
[ADR-090](090-event-upcaster-registration.md) (the upcaster registration and the
`RegisterUpcastedIntegrationEventConsumer<TEvent>` sibling that a future reshape of this ADR's
`OutputCacheEvictionRequested` contract would go through).

## Revision (2026-07-24)
Three substrate corrections from a code review.

1. **An optional key namespace (`Cache:KeyPrefix`).** Services sharing one cache instance also share
   one keyspace, and nothing stopped two of them choosing the same key for different data. The prefix
   is applied inside `DistributedCacheService` rather than through `RedisCacheOptions.InstanceName`
   deliberately: `InstanceName` is prepended below this abstraction, where prefix invalidation cannot
   see it, so the SCAN in `RemoveByPrefixAsync` would look for `product:*` while the stored keys were
   `svc:product:*` and evict nothing, silently. Applying it here keeps get, set, remove, the SCAN
   pattern and the Redis counter working from one key shape. `MemoryCacheService` ignores it: its
   keyspace is private to the process by construction.
2. **Prefix invalidation survives an overwrite.** `MemoryCacheService` tracks live keys in a side
   dictionary because `IMemoryCache` cannot enumerate, and its post-eviction callback removed the key
   for *every* eviction reason. `IMemoryCache` queues those callbacks to the thread pool, so
   overwriting a live key fired the old entry's callback asynchronously and it could land after the
   replacement was tracked, deleting the tracking record for an entry that was still cached. That
   entry was then live but invisible to `RemoveByPrefixAsync` and clearable only by its TTL. The
   callback now skips `EvictionReason.Replaced`; genuine evictions still clean up.
3. **`ICacheService.IncrementAsync`.** A default interface member (so no implementer breaks), added as
   the single entry point for the ADR-029 counters. It is a read-modify-write, and
   `DistributedCacheService` deliberately keeps that shape rather than reaching for Redis `INCR`: see
   the counter trade-off above for the storage-format reason and why the non-atomicity is accepted.

The query-cache stampede lock also moved to a fixed-width `KeyedSemaphoreStripe`. The previous
per-key dictionary was documented as bounded by the set of distinct cache keys, which holds only for
parameterless keys; any `CacheKey` embedding a user id or filter value grew it without bound.

## Revision (2026-07-25)
An audit against the code. No behavior changed; the ADR text did.

1. **The `IncrementAsync` entry above was wrong.** It described a Redis `INCR` override. There is no
   such override, and none is intended: both the default interface member and
   `DistributedCacheService`'s implementation are read-modify-write, because a counter written by
   `INCR` (a Redis string) cannot be read back by the hash-shaped `StackExchangeRedisCache` path that
   consults it. The resulting non-atomicity is recorded in Trade-offs as the accepted position, not as
   an open defect.
2. **Tier 2 now records the output-cache store, not just the policies.** ADC Conference and Store
   Catalog back the output cache with Redis when Redis is configured, so tag eviction crosses replicas;
   the in-memory store remains the single-replica case. This tracks ADR-040's 2026-07-25 amendment.
3. **Refreshed line anchors** for `AddCaching` and for the two adopters' paired Redis registrations.
   That refresh did not hold: four of the per-service citations it covered no longer matched the code
   when the ADR was next swept, so read this item as the state on 2026-07-25 only. The 2026-07-28
   entry below re-anchored them.

## Revision (2026-07-28)
Line anchors only, re-verified against the current source. No decision, no behavior, and no
substantive prose changed.

1. **Tier 2.** Store Catalog's `AddStackExchangeRedisOutputCache(...)` is at `Program.cs`; the previously
   cited line had become part of the comment above the call. ADC Conference's `Program.cs` was re-checked and
   still holds.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-08-01)
Line anchors only, re-verified against the current source. No decision, no behavior, and no
substantive prose changed.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-08-07)
Line anchors only, re-verified against the current source. No decision, no behavior, and no
substantive prose changed.

1. **`AddCaching`.** Now at `MMCA.Common.Infrastructure/DependencyInjection.cs`. The registration behavior it
   describes (`DistributedCacheService` when a real, non-`MemoryDistributedCache` `IDistributedCache` is
   present, `MemoryCacheService` otherwise) is unchanged.
2. **The 30-second default TTL now cites its source.** The figure was asserted without a citation; it is
   verified and the citation added (`MMCA.Common.Infrastructure/Caching/CacheOptions.cs`,
   `TimeSpan.FromSeconds(30)`).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-08-13)
Tier 1 is amended by [ADR-077](077-hybridcache-substrate.md), which is where the decision and its
trade-offs are recorded. The three points that change the reading of this record:

1. **A third substrate, opted into rather than auto-selected.** `HybridCacheService` (L1 in-process
   plus L2 distributed, `Microsoft.Extensions.Caching.Hybrid`) joins `MemoryCacheService` and
   `DistributedCacheService`. `AddCaching()`'s presence-of-a-real-`IDistributedCache` swap still
   decides between the original two; `AddCommonHybridCache(...)` replaces the result. A host that does
   not call it gets byte-identical behavior to this record as written.
2. **The counter trade-off above is generalized into a keyspace rule.** The `WRONGTYPE` incident
   documented in Trade-offs (a Redis `INCR` string read back by the hash-shaped
   `StackExchangeRedisCache` path) is a class of bug, not one occurrence: two serialization formats
   must never share one keyspace. The hybrid substrate therefore writes under a disjoint
   `{prefix}hc:{key}` keyspace, so a cross-format read cannot happen at all, and prefix eviction scans
   that one keyspace: what this substrate writes is exactly what it evicts. The non-atomic
   read-modify-write `IncrementAsync` position is unchanged, and the hybrid implementation bypasses L1
   on both legs precisely to keep it unchanged.
3. **Nothing in Tier 2 moves.** The output-cache edge, its policies and its Redis-backed store are
   untouched by ADR-077.

## Revision (2026-08-14)
One substrate correction plus a line-anchor re-verification. No decision and no behavior changed.

1. **The 30-second default now has a named home, `CacheOptions.DefaultDuration`.** Tier 1 described
   the default TTL as a literal `TimeSpan.FromSeconds(30)` inside a `DistributedCacheEntryOptions`. `CacheOptions` has
   since gained a `DefaultDuration` property (`CacheOptions.cs`), a bare `TimeSpan` added for the
   ADR-077 `HybridCacheService`, whose entry options are `HybridCacheEntryOptions` rather than
   `DistributedCacheEntryOptions` and so could not have reused that entry-options value without
   hard-coding the figure a second time. The entry-options value then read
   `AbsoluteExpirationRelativeToNow = DefaultDuration` (`CacheOptions.cs`); it is gone since
   v1.331.0 (Revision 2026-12-03). The value is still
   30 seconds and every claim built on it still holds; there is now one place to change it.
2. **The seven paired Redis registrations are confirmed exhaustive.** Previous revisions re-anchored
   the seven named services one by one without ever asking whether an eighth had appeared. A sweep of
   both repos' `Source/` trees for `AddRedisDistributedCache` / `AddRedisClient` returns exactly these
   fourteen call sites, so "all seven services" is a verified count, not an assumption. The Trade-offs
   entry now says so.
3. The code references in this ADR were re-checked against the source.
4. **Counter anchors.** `DistributedCacheService`'s `IncrementAsync` is in `DistributedCacheService.cs`, as is
   the storage-format-mismatch `<remarks>` documenting it. The read-modify-write behavior and the reason for
   it are unchanged.

Item 4's `WebApplicationExtensions.cs` home no longer exists: read the entry as the state on 2026-08-14, and
see the 2026-08-23 entry below.

## Revision (2026-08-18)
Every previous revision moved Tier 1. This one moves **Tier 2**, and it is the first change to the
output-cache edge since [ADR-040](040-authenticated-output-caching-for-public-reads.md).

Tier 2 as decided here is per-process by construction: each host calls `UseOutputCache`, owns its own
policies, and evicts by tag through its own `IOutputCacheStore`. In a database-per-service deployment
(ADR-006/008) the thing that invalidates a cached read frequently happens somewhere else: a mutation in
one service makes another service's cached public read wrong, and that service has no way to hear about
it. The eviction call and the write that requires it were in different processes, so the only
invalidation that crossed a boundary was the expiry clock.

### An integration event carries the eviction
`OutputCacheEvictionRequested`
(`MMCA.Common/Source/Core/MMCA.Common.Domain/IntegrationEvents/OutputCacheEvictionRequested.cs`) is
a sealed record over `BaseIntegrationEvent` whose only own member is
`IReadOnlyList<string> Tags { get; init; } = []`, inheriting `SchemaVersion => 1`
(`.../DomainEvents/BaseIntegrationEvent.cs`) and therefore ADR-010's versioning contract. It is the
**first concrete integration event the framework itself ships**: a repository-wide search of `Source/`
finds no other, every prior hit being the interface, the abstract base or generic plumbing. Until now
the framework provided the delivery machinery and consumers provided all the messages.

**`Tags` defaulting to empty is a safety decision, not a formality.** An empty list means evict
nothing, so a message that arrives malformed, from an older producer, or with a property the consumer
cannot bind, degrades to a no-op instead of to a cache-wide flush. The failure mode of the default is a
stale response, which the TTL already bounds; the alternative default would have made a deserialization
accident indistinguishable from an intentional purge.

Delivery reuses the whole existing path rather than adding a channel: the producing service raises the
event, ADR-003's outbox persists and publishes it, ADR-066's broker carries it, and ADR-021's inbox
dedups the redelivery. Nothing about eviction is transactional or exactly-once, and it does not need to
be: evicting twice is free, and evicting late is what a TTL is for.

### The consumer side is two registrations in two packages
`RegisterOutputCacheEvictionConsumer(bool registerFaultConsumer = true)`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumerExtensions.cs`)
is the MassTransit-side shorthand for `RegisterIntegrationEventConsumer<OutputCacheEvictionRequested>()`,
so it inherits ADR-087's fault consumer by default. It now sits below a sibling in that same file,
`RegisterUpcastedIntegrationEventConsumer<TEvent>`, the
[ADR-090](090-event-upcaster-registration.md) registration a host adds while a retired contract still
drains from a queue. The two are alternatives on one event, never both: registering a plain and an
upcasting consumer for the same type puts two consumers on one queue. `AddOutputCacheEvictionHandler()`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionExtensions.cs`)
registers the handler itself, through `TryAddEnumerable`. They are in different packages
because the two halves are genuinely different concerns (broker registration is Infrastructure, output
caching is API), and **a host that calls only one gets silence**: the consumer without the handler
receives and discards, the handler without the consumer is never invoked.

`OutputCacheEvictionHandler`
(`.../MMCA.Common.API/Caching/OutputCacheEvictionHandler.cs`) loops the tags, skips blank ones, and
catches per tag so one failing tag cannot abandon the rest, rethrowing only
`OperationCanceledException` so a stopping host is not counted as a cache failure. Failures increment
`cache.eviction.failed`, tagged `cache_tag`, on a new meter `MMCA.Common.OutputCache`
(`.../Caching/OutputCacheMetrics.cs`, instrument), subscribed by the Aspire defaults
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`).

One deliberate non-reuse: the handler does **not** route through the `BestEffort.ExecuteAsync` helper
that shipped in the same release. `BestEffort` lives in the Application layer and counts on its own
`MMCA.Common.BestEffort` meter, which the API package cannot reach without either a layer-crossing
reference or a duplicated meter name; the handler therefore hand-rolls the same swallow-log-count shape
against its own instrument. That is a small duplication chosen over a worse coupling, and it is the
reason two "best effort" counters exist in one release.

### What this revision costs
- **Cross-service eviction is asynchronous and unordered relative to the write.** The stale window is
  at least an outbox poll plus broker delivery plus the consumer's own scheduling, so a reader can
  observe the old response after the writer's transaction has committed. Tier 2 was always
  eventually-consistent; this makes the eventual explicit and measurable rather than bounded by the TTL
  alone.
- **The tag vocabulary is a shared string contract nothing validates.** The producer names a tag the
  consumer's policies must also name. A typo evicts nothing and **counts nothing**, because evicting an
  unknown tag succeeds: the failure counter sees only faults, never misses, so the most likely error is
  the one with no signal.
- **`cache.eviction.failed` has no alert and no runbook section.** It joins the counters ADR-087 also
  left unwired ([ADR-062](062-slo-alerting-as-code.md)), so a service quietly failing every eviction is
  visible only to someone already looking at the meter.
- **The two-call registration is an inventory item.** Nothing fails a build, a test or a startup when a
  host wires one half, and both halves are opt-in per host on top of that.
- **The framework now owns a wire contract.** `OutputCacheEvictionRequested` is a published shape that
  ADR-010's rules apply to, so a future field is an additive change with an upcaster or a new type,
  never a reshape, and that obligation now sits on the framework rather than only on consumers.
- **Tier 1 and Tier 2 remain separate invalidation models.** A single mutation may need a Tier 1 prefix
  invalidation and a Tier 2 tag eviction, and nothing coordinates them; ADR-077 moved one, this
  revision moves the other, and they still do not meet.

## Revision (2026-08-23)
One correction of substance plus a line-anchor re-verification. No decision and no behavior changed.

1. **The counter trade-off now names the contradiction a reader will hit.** `ICacheService`'s
   `<remarks>` on `IncrementAsync` says that backing stores which can do better with Redis `INCR`
   override it (`MMCA.Common.Application/Interfaces/ICacheService.cs`). Nothing does. The only
   store that could, `DistributedCacheService`, deliberately keeps the read-modify-write and documents
   why at its own implementation (`DistributedCacheService.cs`). The Revision (2026-07-25)
   already recorded that no `INCR` override exists or is intended, but this ADR never said that the
   interface comment still points the other way, so a reader starting from the interface reached the
   opposite conclusion. Trade-offs now says which of the two comments describes shipped behavior. The
   source comment is unchanged by this entry; only the ADR is.
2. **Tier 2's `UseOutputCache` call has a new home, and a different shape of home.**
   `app.UseOutputCache()` is no longer an inline call in
   `MMCA.Common.API/Startup/WebApplicationExtensions.cs` (it is not in that file at all). The shared
   middleware pipeline is now assembled from named steps: the output-cache step is at
   `MMCA.Common.API/Startup/MiddlewarePipelineBuilder.cs`, named by
   `MiddlewarePipelineStepNames.OutputCache`
   (`MMCA.Common.API/Startup/MiddlewarePipelineStepNames.cs`). The decision is untouched, the
   pipeline still always enables output caching and still ships no policies, but the citation now
   points at a builder rather than at a sequence of calls.
3. **The eviction event's method surface gained an ADR-090 sibling.** `RegisterOutputCacheEvictionConsumer` is
   in `IntegrationEventConsumerExtensions.cs`, where `RegisterUpcastedIntegrationEventConsumer<TEvent>` was
   added, the registration [ADR-090](090-event-upcaster-registration.md) defines for draining a retired
   contract. The 2026-08-18 revision predates it and did not mention it; the consumer paragraph now does,
   including that the two are alternatives on one event rather than a pair. ADR-090 is added to Related.
4. The code references in this ADR were re-checked against the source.

Read items 1 and 4 as the state on 2026-08-23, and see the 2026-08-31 entry below. Item 2's
`MiddlewarePipelineStepNames.cs` citation was wrong from the start, corrected in the Decision by the
2026-09-01 entry below. The two file paths this entry records have also moved since: the pipeline builder and
its step names are now under `MMCA.Common.API/Startup/Pipeline/`, and `IntegrationEventConsumerExtensions.cs`
is now under `MMCA.Common.Infrastructure/Messaging/Consumers/`, both corrected in the live sections by the
2026-09-03 entry.

## Revision (2026-08-31)
Line anchors only, re-verified against the current source. No decision, no behavior, and no
substantive prose changed.

1. **`AddCaching`.** Now at `MMCA.Common.Infrastructure/DependencyInjection.cs`. The
   presence-of-a-real-`IDistributedCache` swap it describes is unchanged.
2. **`CacheOptions`.** `DefaultDuration` is in `CacheOptions.cs`, as is the entry-options value's
   `AbsoluteExpirationRelativeToNow = DefaultDuration`. The figure is still 30 seconds and still has exactly
   one home.
3. The code references in this ADR were re-checked against the source.
4. **Trade-offs, the seven paired Redis registrations.** The 2026-08-14 exhaustiveness check still holds: a
   sweep of both repos' `Source/` trees for `AddRedisDistributedCache` / `AddRedisClient` returns these same
   fourteen call sites and no eighth service.
5. **Counter anchors.** `DistributedCacheService`'s `IncrementAsync` override is in
   `DistributedCacheService.cs`, as is the storage-format-mismatch `<remarks>` documenting it. The
   read-modify-write behavior and the reason for it are unchanged, and `ICacheService.cs` was re-checked and
   still holds, so item 1 of the 2026-08-23 entry stands as written.
6. **The eviction event.** `OutputCacheEvictionRequested` now carries the
   `[EventName("Common.OutputCacheEvictionRequested.v1")]` attribute on the type, with the `using` it needs.
   Re-checked and unchanged: `IntegrationEventConsumerExtensions.cs`, and the Tier 2 policy code
   (`OutputCacheOptionsExtensions.cs`, `PublicEndpointOutputCachePolicy.cs`).

Items 3 and 4 describe calls the applications no longer make at all: read the whole entry as the state on
2026-08-31, and see the 2026-09-03 entry below for the current wiring.

## Revision (2026-09-01)
One amendment of substance (an optional third tier is recorded). No behavior changed, and neither server tier
changed.

1. **The eviction registration.** `AddOutputCacheEvictionHandler()` is now at
   `MMCA.Common.API/Caching/OutputCacheEvictionExtensions.cs` and its `TryAddEnumerable` call. The file gained
   a second `extension(T)` block above the `extension(IServiceCollection services)` one, holding the multi-tag
   eviction helpers `EvictTagsAsync` and its best-effort sibling `TryEvictTagsAsync` that a mutating
   controller calls after a write, plus the `EvictOperationPrefix` const they name their operations from. Two
   `extension(T)` blocks in one static class is also why the file now carries a CA1708 suppression. The
   registration behavior the citation describes, one handler however many callers register it, is unchanged.
2. **Re-checked and unchanged.** `OutputCacheEvictionHandler.cs` (the class and the per-tag loop with its
   swallow-log-count catch), `OutputCacheMetrics.cs` (the meter name and the `cache.eviction.failed`
   instrument plus its recorder), and `MMCA.Common.Aspire/Extensions.cs` (the meter subscription, which is the
   SIXTH of the seven chained `AddMeter` calls, not the fifth: they begin at `MMCA.Common.Outbox` and run
   Outbox, Cqrs, Idempotency, Scheduler, Broker, OutputCache, BestEffort).
3. **The output-cache step name was cited wrongly, and always had been.**
   `MiddlewarePipelineStepNames.OutputCache` is declared at
   `MMCA.Common.API/Startup/MiddlewarePipelineStepNames.cs`; the citation the Decision and the Revision
   (2026-08-23) carried pointed at the XML doc comment above it. The Decision's citation is corrected here and
   the 2026-08-23 entry is annotated in place rather than rewritten. `MiddlewarePipelineBuilder.cs`, the
   `app.UseOutputCache()` step itself, was re-read and holds.
4. **An optional third tier is recorded: `IUiReadCache`, the client-side read-through cache.** No code
   moves with this entry; this is shipped code the ADR had never described. A new Decision subsection
   and a new Trade-offs bullet record it: per-circuit read-through over the API client, keyed by the
   relative URL so the key shape matches Tier 2's `QueryKeys = "*"`
   (`PublicEndpointOutputCachePolicy.cs`), a default TTL plus longest-prefix per-route overrides
   (`UiReadCacheOptions.cs`), successes-only storage
   (`EntityServiceBase.cs`), prefix invalidation on a successful write and a clear on
   sign-out (`AuthUIService.cs`). It is DI-registered by `AddUIShared`
   (`MMCA.Common.UI/DependencyInjection.cs`) and still opt-in per service, through an optional
   constructor parameter that defaults to `null` (`EntityServiceBase.cs`), and **no consumer app
   passes it**: ADC, Store and Helpdesk contain no reference to the type at all. It is recorded as a
   capability and an inventory item, not as something to adopt in a sweep. The title stays
   "Two-Tier Caching" on purpose: two tiers are what this ADR decides, and the client one is optional.
5. The code references in this ADR were re-checked against the source.

Since this entry, `EntityServiceBase.cs` lives under `MMCA.Common.UI/Services/Api/`. Read the entry as the
state on 2026-09-01, and see the 2026-09-03 entry below.

## Revision (2026-09-03)
Two substrate corrections plus a line-anchor and file-path re-verification. No decision changed; what
changed is where the wiring lives and which substrate the applications actually run.

1. **Redis is wired through framework wrappers now, not by each host.** Neither repo calls Aspire's
   `AddRedisDistributedCache` / `AddRedisClient` / `AddStackExchangeRedisOutputCache` any more. All three
   calls live once, in `MMCA.Common.Aspire.Caching.RedisCachingExtensions`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs`), behind
   `AddRedisCaching()` (registering the cache and the client) and `AddRedisOutputCaching()` (the single
   `AddStackExchangeRedisOutputCache` call). Both wrappers disable the Aspire integrations' health checks and
   no-op when the connection string is absent, which is why a service can call them unconditionally (the four
   ADC services did from this entry on, and the three Store services followed, see the Revision (2026-09-25)).
   The reason is a production incident this ADR had no record of: the raw integrations register an untagged
   `StackExchange.Redis` check that readiness includes, it issues `CLUSTER INFO`, and Azure Managed Redis is
   detected as a cluster by StackExchange.Redis 3.x, which refuses the command without admin mode. Every probe
   threw and every replica reported not ready. [ADR-025](025-startup-warmup-readiness.md) owns that decision;
   it is added to Related and the Trade-offs bullet now names it.
2. **`HybridCacheService` is what production runs.** ADR-077's substrate was recorded here as opt-in, which is
   still true of the mechanism, but the Tier 1 narrative read as though the memory-or-distributed auto-swap is
   what runs everywhere. It is not: all seven ADC and Store services call `AddCommonHybridCache()`
   (`MMCA.Common.Infrastructure/DependencyInjection.cs`) inside their redis-connection-string conditional, so
   `DistributedCacheService` is the live `ICacheService` in no deployed service. The auto-swap is the no-Redis
   path: local runs, tests, and any host that wires no Redis. Tier 1 now says so and carries the seven
   citations.
3. **Tier 2 gains a cache-bypassing-roles policy overload.**
   `AddPublicEndpointPolicy(name, expiration, bypassRoles, tags)`
   (`MMCA.Common.API/Caching/OutputCacheOptionsExtensions.cs`) sits beside the three-argument
   overload the ADR already cited, and a caller in a named role skips the cache entirely, no
   lookup and no storage. ADC Conference uses it for every policy but one
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs` on that date); Store Catalog's four
   policies (`Program.cs`) use the plain overload. That materially qualifies "public-read
   policies cache authenticated requests too", so a new Decision bullet records it.
4. **Three cited files moved into sub-folders.** `MiddlewarePipelineBuilder.cs` and
   `MiddlewarePipelineStepNames.cs` are under `MMCA.Common.API/Startup/Pipeline/`. `EntityServiceBase.cs` is
   under `MMCA.Common.UI/Services/Api/`. `IntegrationEventConsumerExtensions.cs` is under
   `MMCA.Common.Infrastructure/Messaging/Consumers/`. Only the paths changed; the live sections carry the new
   ones.
5. The code references in this ADR were re-checked against the source.
6. **The client tier is still adopted by no app.** A search of all four repositories finds
   `IUiReadCache` only in MMCA.Common's own source and tests, so the 2026-09-01 entry's inventory
   claim stands.

Read items 1, 2, 3 and 5 of this entry as the state on 2026-09-03, and see the 2026-09-25 entry below for the
current wiring.

## Revision (2026-09-25)
One wiring convergence, one count correction, and a line-anchor re-verification of the service call
sites and the substrate registrations. No decision changed, and the ADC-only bypass list stays the
sanctioned asymmetry it was.

1. **Store calls both Redis wrappers unconditionally, as ADC does.** `AddRedisCaching()` and
   `AddRedisOutputCaching()` already no-op on a blank connection string
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs`),
   so an outer connection-string branch around them in a host did nothing. The three Store services
   now call them top-level (Catalog `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs` and Sales `.../MMCA.Store.Sales.Service/Program.cs`, Identity
   `.../MMCA.Store.Identity.Service/Program.cs`), and both repositories wire Redis one way. Only
   `AddCommonHybridCache()`, which has no guard of its own, stays behind the conditional in all seven
   services. Tier 1, Tier 2 and the multiplexer trade-off now say so.
2. **ADC Conference registers twelve public-read policies, and eleven take the bypass list.**
   `BookmarkCountsCache` passes `adminBypassRoles`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`) beside the ten
   five-minute policies; `NowNextCache` remains the one with no bypass list. The
   Decision bullet now gives the count as eleven of twelve.
3. `AddCaching` is declared in the partial file `MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`
   and called from `AddInfrastructure` in `DependencyInjection.cs`. The exhaustive sweep still holds: both
   repos' `Source/` trees carry exactly these nine wrapper calls and no direct `AddRedisDistributedCache` /
   `AddRedisClient` / `AddStackExchangeRedisOutputCache` call.

## Revision (2026-10-01)
One wiring correction and one recorded client-tier detail. No decision and no rationale changed.

1. **The hybrid opt-in is a framework helper now, not a host conditional.** All seven ADC and Store services
   call `AddCommonHybridCacheWhenRedisConfigured(builder.Configuration)`
   (`MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`), which calls `AddCommonHybridCache()` only
   when the `redis` connection string is non-empty. The outcome the 2026-09-25 entry recorded is unchanged
   (`HybridCacheService` wherever Redis is configured, the memory-or-distributed swap elsewhere); only where
   the guard lives moved. The call sites are the seven services' `Program.cs` files. Status, Tier 1 and the
   multiplexer trade-off now say so.
2. **The client tier's store is generation-checked.** `IUiReadCache` gained a `Generation` member
   (`MMCA.Common.UI/Services/Caching/IUiReadCache.cs`) and a `Set` overload taking it.
   `GetCachedAsync` captures the generation before the GET (`EntityServiceBase.cs`) and stores
   through that overload, and `UiReadCache` drops the value when an `InvalidatePrefix` or
   `Clear` moved the generation meanwhile (`UiReadCache.cs`), so a write that lands during an
   in-flight read is not undone by the late store. The client tier is still adopted by no app: ADC,
   Helpdesk and Store `origin/main` carry no reference to `IUiReadCache` under `Source/`.
3. The `MMCA.Common.OutputCache` meter subscription cited in the Revision (2026-08-18) is now in the partial
   file `MMCA.Common.Aspire/Extensions.Telemetry.cs`, the sixth of nine chained `AddMeter` calls.

## Revision (2026-10-06)
Three content corrections plus a line-anchor re-verification. No decision changed.

1. **The client tier invalidates after any write that may have landed.** `InvalidateOnSuccess` no
   longer exists; `InvalidateAfterWrite` (`MMCA.Common.UI/Services/Api/EntityServiceBase.cs`)
   drops the endpoint prefix on success and on every failure except validation, unprocessable-entity,
   unauthorized, forbidden and too-many-requests, so a 412, 404, 409, 5xx or
   transport failure invalidates too. The Decision bullet now says so.
2. **The default TTL is host-configurable.** `CacheSettings.DefaultDuration`
   (`MMCA.Common.Infrastructure/Caching/CacheSettings.cs`, key `Cache:DefaultDuration`) defaults to
   `CacheOptions.DefaultDuration`, is bound by `AddCaching(configuration)`
   (`DependencyInjection.Caching.cs`) and is applied by the cache services
   (`DistributedCacheService.cs`). The 30-second figure still has one home; Tier 1 now names the
   override.
3. **ADC Conference's count is scoped to its public-read policies.** Eleven of its twelve
   `AddPublicEndpointPolicy` registrations take the bypass list; a thirteenth named policy,
   `ConferenceCache` (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`), is a
   plain built-in `AddPolicy` because a permission-gated controller also references it. Tier 2 now
   says so.
4. Two members recorded only in the Revision (2026-08-18): `RegisterOutputCacheEvictionConsumer` is in
   `MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumerExtensions.cs`, as is
   `RegisterUpcastedIntegrationEventConsumer<TEvent>` (now also taking an optional endpoint-configuration
   callback), and the `MMCA.Common.OutputCache` meter subscription is at
   `MMCA.Common.Aspire/Extensions.Telemetry.cs`.

## Revision (2026-10-07)
Re-verified against current source. The two tiers, the substrate selection, the seven-service Redis and hybrid
wiring, ADC Conference's eleven-of-twelve bypass count and the client tier are unchanged. One behavior
description moved, and new `HybridCacheService` citations were added.

1. **Eviction in hybrid mode does not reach other replicas' L1.** The Trade-offs said that whenever Redis is
   configured cached entries are evicted on write and the 30-second TTL is the backstop only for memory mode.
   With Redis configured the live substrate is `HybridCacheService`, and its `RemoveAsync` and
   `RemoveByPrefixAsync` clear L2 and this process's L1 only: other replicas' L1 copies keep serving the
   removed value for up to `Cache:LocalCacheDuration` (30 seconds by default,
   `MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`; the L1 lifetime is the shorter of the entry TTL
   and that ceiling; see the method and class remarks). Registering Redis therefore bounds cross-replica
   staleness rather than removing it, and the prefix scan that runs is
   `HybridCacheService.RemoveByPrefixAsync` (a warn-once no-op without a multiplexer). A read that must see a
   removal everywhere goes through `GetFromSharedStoreAsync`. The Tier 1 TTL bullet and the Trade-offs bullet
   now say so; [ADR-077](077-hybridcache-substrate.md) owns the substrate itself.
2. **The interface caveat names both stale comments.** Besides the `<remarks>` sentence anticipating
   a Redis `INCR` override (`MMCA.Common.Application/Interfaces/ICacheService.cs`), the member's
   `<summary>` opens with "Atomically increments". Neither describes shipped behavior: the
   default member, `DistributedCacheService`'s override
   (`MMCA.Common.Infrastructure/Caching/DistributedCacheService.cs`) and the override that runs
   with Redis configured, `HybridCacheService.IncrementAsync`
   (`MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`, L2-only, remarks),
   are all read-modify-write.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The two tiers, the substrate selection, the seven-service Redis and hybrid
wiring, ADC Conference's eleven-of-twelve bypass count, Store Catalog's four plain policies and the client
tier are unchanged. The interface comment the counter trade-off warned about is fixed, and two descriptions
were corrected.

1. **The `ICacheService` caveat is retired.** The counter trade-off told a reader that the interface's
   `<summary>` opened with "Atomically increments" and its `<remarks>` anticipated a Redis `INCR`
   override. Both now match shipped behavior: the `<summary>` says the member is not atomic in any
   shipped implementation (`MMCA.Common.Application/Interfaces/ICacheService.cs`) and the
   `<remarks>` says no shipped implementation overrides it with `INCR`. The trade-off itself holds: the
   default member, `DistributedCacheService.IncrementAsync`
   (`MMCA.Common.Infrastructure/Caching/DistributedCacheService.cs`) and `HybridCacheService.IncrementAsync`
   (`MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`) are all read-modify-write. The Status
   sentences of 2026-08-23 and the 2026-10-07 item 2 describe the comments as they were then.
2. **Every service declares the `NoCache` base, the adopters included.** Tier 2 read as if only
   Identity, Sales, Engagement and Notification declared it. ADC Conference
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`) and Store Catalog
   (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`) declare it too and add their
   named policies on top.
3. **Role claim types are matched case-sensitively.** The Revision (2026-09-07) says `GetRoleValues`
   reads `ClaimTypes.Role`, `role` and `roles` case-insensitively. It matches those three claim types
   with `StringComparison.Ordinal`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`); only
   `HasRole` compares role values case-insensitively (`StringComparer.OrdinalIgnoreCase`).
   The policy applies `HasRole` through `Array.Exists` in `IsBypassedCaller`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The two tiers, the substrate selection, the seven-service Redis and hybrid
wiring (no eighth `AddRedisCaching` call), the seven `NoCache` bases, ADC Conference's eleven-of-twelve bypass
count, Store Catalog's four plain policies, the counter trade-off and the client tier are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The two tiers, the substrate selection, the seven-service Redis and hybrid
wiring (seven `AddRedisCaching` calls, seven `AddCommonHybridCacheWhenRedisConfigured` calls, two
`AddRedisOutputCaching` calls), the guarded helper's behavior (it registers the hybrid substrate only when the
named connection string is non-empty) and the client tier are unchanged.

1. In historical revisions, left as written there: the `MMCA.Common.OutputCache` meter subscription is now at
   `MMCA.Common.Aspire/Extensions.Telemetry.cs`, still the sixth of what are now ten chained `AddMeter` calls;
   `RegisterOutputCacheEvictionConsumer` and `RegisterUpcastedIntegrationEventConsumer<TEvent>` are in
   `MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumerExtensions.cs`; the tenant vary-by
   stamp reads `ITenantContext.TenantId` in `MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs` and
   writes the `t` key; and `GetRoleValues` (Ordinal claim-type matches) and `HasRole` (`OrdinalIgnoreCase`)
   are in `MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`.

## Revision (2026-11-04)
Common v1.277.0 (Common PR #668) changes Tier 1's substrate and its prefix-invalidation mechanism.
Tier 2, the client tier, the seven-service Redis and hybrid wiring and the counter trade-off's
conclusion are unchanged.

1. **`DistributedCacheService` and `RedisPrefixScanner` are removed.** `AddCaching` registers
   `MemoryCacheService` only (`MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`), and a
   host that registers a non-memory `IDistributedCache` without `AddCommonHybridCache` fails when
   `ICacheService` resolves, with an `InvalidOperationException` naming the call. The
   memory-or-distributed swap is now a memory-or-hybrid choice, and every first-party service host
   already made it.
2. **Prefix invalidation is a generation-token write, not a SCAN.** `HybridCacheService` folds the
   generation token of each `:` boundary of a key into the key it stores
   (`MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`, the boundaries listed at
   `MMCA.Common.Infrastructure/Caching/CachePrefixGenerations.cs`), and `RemoveByPrefixAsync`
   replaces one token with one `StringSetAsync` (`CachePrefixGenerations.cs`). Orphaned entries
   expire on their own TTL. The token keys sit under their own `hcg:` segment
   (`CachePrefixGenerations.cs`) and carry no TTL: one short string per distinct invalidated prefix.
3. **Outage posture.** A failed token read never fails the cache call: it answers with the last token
   this process knew for the boundary, or the empty baseline for a boundary it never saw, and is not
   retried for one local cache duration (`CachePrefixGenerations.cs`, `ReadFailed`, `FallbackToken`). A known token past its local duration is served while
   one background read per boundary refreshes it (the in-flight map).
4. **The boundary contract.** A non-empty prefix must end at `:` in every store, or
   `RemoveByPrefixAsync` throws `ArgumentException`
   (`MMCA.Common.Infrastructure/Caching/CachePrefixContract.cs`). The caching command decorator
   logs a rejected prefix at Error and still schedules its delayed re-invalidation
   (`MMCA.Common.Application/UseCases/Decorators/CachingCommandDecorator.cs`).
5. **Why not `HybridCache.RemoveByTagAsync`.** Recorded in [ADR-077](077-hybridcache-substrate.md)'s
   Revision (2026-11-04): in Microsoft.Extensions.Caching.Hybrid 10.11.0 each process reads a tag's
   invalidation time once and never refreshes it (`CachePrefixGenerations.cs`).
6. The dated revisions above that name `DistributedCacheService`, `RedisPrefixScanner`, `ScanAndDeleteAsync`
   or SCAN describe the design this revision removes.

## Revision (2026-11-17)
The optional client tier recorded by the Revision (2026-09-01) is removed in MMCA.Common v1.301.0
(MMCA.Common #758, the UI drift wave; plan in the workspace `Docs/Planning/Drift/UiProjects-plan.md`,
item C5). Neither server tier changes.

1. **Why.** The tier had one adoption, and it failed: Store opted all six UI services in with v1.175.0
   and withdrew them the same day (Store #110) after its end-to-end gate failed four workflows on reads
   up to 60 seconds stale (child-entity writes did not invalidate the parent prefix; cross-service
   journeys read old values). No consumer adopted it in the eleven weeks after, and adopting it safely
   needs per-service invalidation rules nobody designed. Shipping an inert capability whose one known
   use broke the gate is the opposite of keeping the framework simple.
2. **What was removed.** `IUiReadCache`, `UiReadCache`, `UiReadCacheOptions` (the `UiReadCache`
   configuration section), the optional `readCache` constructor parameter of `EntityServiceBase`,
   `AuthUIService` and `JwtAuthenticationStateProvider`, `EntityServiceBase.ReadCache` and
   `GetCachedAsync<T>(url, cancellationToken, bypassCache)`.
3. **What callers use instead.** `EntityServiceBase.SendGetAsync<T>(url, cancellationToken)`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs`), the same
   GET through the retry pipeline; Store's three `GetCachedAsync` call sites moved to it.
4. **The Decision and Trade-offs** now describe the removal (Decision "The client tier was removed",
   Trade-offs "No client tier, by decision"). The Revisions dated 2026-09-01, 2026-10-01 and
   2026-10-06 describe the tier as it stood on their date and are left as written.

## Revision (2026-11-23)
Re-verified against current source. The two tiers, the substrate, the invalidation semantics and the
counter trade-off are unchanged. What moved is where the services' caching registrations live, and
the policy counts in the two output-cache adopters.

1. **The services' Redis and hybrid wiring lives in the composed service host.** No ADC or Store
   service `Program.cs` calls `AddRedisCaching`, `AddRedisOutputCaching` or
   `AddCommonHybridCacheWhenRedisConfigured`. All seven are built through `builder.AddMmcaServiceHost`
   (ADC Conference `Program.cs`, Engagement, Identity, Notification; Store
   Catalog, Identity, Sales), and that host calls `AddRedisCaching()`
   unconditionally
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`) and the
   guarded hybrid helper. The wrapper holds the only `AddRedisDistributedCache` /
   `AddRedisClient` calls (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs`).
   The Decision (Tier 1) and the multiplexer trade-off now say so; the earlier Status sentences that
   name per-service wrapper calls describe the state on their date.
2. **The output-cache registration and its `NoCache` base are the host's.** The host registers
   `AddOutputCache` once with `AddBasePolicy(NoCache)` and then invokes the service's
   `ConfigureOutputCache` callback (`ServiceHostBuilderExtensions.cs`, base); ADC
   Conference (`Program.cs`) and Store Catalog (`Program.cs`) supply only named policies.
3. **The Redis output-cache store is opted into by a host option.** ADC Conference
   (`Program.cs`) and Store Catalog (`Program.cs`) set `UseRedisOutputCaching = true`
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MmcaServiceHostOptions.cs`), and the host
   calls `AddRedisOutputCaching()` only when it is set (`ServiceHostBuilderExtensions.cs`). No
   other service sets it. The wrapper still no-ops on a blank connection string
   (`RedisCachingExtensions.cs`).
4. **Store Catalog has three public-read policies, not four**, all on the plain overload
   (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`).
5. **ADC Conference bypasses privileged callers on ten of its eleven public-read policies.** Nine use
   the role-bypass overload (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`); the sessions policy constructs `PublicEndpointOutputCachePolicy` directly with
   a permission bypass for `ConferencePermissions.SessionAssetsManage` as well, through
   the four-argument constructor
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs`)
   that no `AddPublicEndpointPolicy` overload exposes. `NowNextCache` is the one without a
   bypass, and `ConferenceCache` is the twelfth named policy, not the thirteenth.
6. **The eviction handler's non-reuse reason no longer holds.** The Revision (2026-08-18) says the
   handler hand-rolls its swallow-log-count shape because the API package cannot reach
   `BestEffort` without a layer-crossing reference. The handler does still hand-roll it, counting on
   its own `MMCA.Common.OutputCache` meter
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionHandler.cs`; `OutputCacheMetrics.cs`), but the same package already calls `BestEffort.ExecuteAsync`
   for the controller-side `TryEvictTagsAsync` helper (`OutputCacheEvictionExtensions.cs`), on the `MMCA.Common.BestEffort` meter. What keeps the handler apart is its dedicated
   eviction-failure counter, not a missing reference; [ADR-096](096-best-effort-side-effects.md)
   records the same finding.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-11-30)
MMCA.Common v1.324.0 (`MMCA.Common/CHANGELOG.md`). Tier 1 (`ICacheService` and its backing
stores) and Tier 2 (the output-cache edge) are unchanged. What changed is whether the ADR-014 caching
decorators, this substrate's in-pipeline consumer, run at all, and how long a waiter queues behind a
populate.

1. **Query caching is a host opt-in.** `AddApplicationDecorators()` adds `CachingCommandDecorator` and
   `CachingQueryDecorator` to the pipeline only when the host called `AddQueryCaching()` first, before
   `AddMmcaApplicationPipeline(...)` or inside its callback; after the pipeline seals the call throws
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`; `AddQueryCaching`, its contract). Without it `IQueryCacheable` and
   `ICacheInvalidating` are inert markers: no query result is served from or written to the cache, and
   a write makes no `ICacheService` call. The reason is cost, not correctness: MMCA.ADC and MMCA.Store
   declare no `IQueryCacheable` query, yet every `ICacheInvalidating` command bumped a prefix
   generation and scheduled a delayed re-eviction against keys nothing populated. Neither calls
   `AddQueryCaching()`, and their order tests say so
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`).
   MMCA.Helpdesk, the consumer with cacheable queries, opts in in its v1.324.0 upgrade (pull request
   #261, open when this revision was written; `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs` on that branch). The cache itself is
   still registered separately by Infrastructure's `AddCaching`, which other consumers of
   `ICacheService` (login counters, OAuth state, idempotency records) keep using either way.
2. **The populate lock waits five seconds by default.** `QueryCachePipelineSettings.DefaultPopulateLockTimeout`
   is five seconds
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Settings/QueryCachePipelineSettings.cs`, the
   property), and `CacheSettings.PopulateLockTimeout` defaults to the same value
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheSettings.cs`); both were
   unbounded. A waiter that exhausts the wait runs the handler itself, uncached, and the request holding
   the lock still populates the entry
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/CachingQueryDecorator.cs`),
   so the setting bounds latency and never decides success. Zero or a negative value still means no
   bound (`QueryCachePipelineSettings.cs`).

## Revision (2026-12-03)
MMCA.Common v1.331.0. One substrate correction; no decision changed.

1. **`CacheOptions` is the duration alone.** The `DistributedCacheEntryOptions`-typed default and its factory
   are removed; `CacheOptions.DefaultDuration` (`CacheOptions.cs`) is the class's only member, and the stores
   apply the configured `CacheSettings.DefaultDuration` to an entry written without an expiration
   (`MemoryCacheService.cs`, `HybridCacheService.cs`). The Tier 1 default-TTL bullet is updated to match
   (`CacheSettings.cs`, `DependencyInjection.Caching.cs`). The value is still 30 seconds.

## Revision (2026-12-06)
Re-verified against current source. The two tiers, the memory-or-shared swap, the generation-token
invalidation in the shared store and the output-cache edge are unchanged. What moved: counters left
the cache (reversing this ADR's earlier non-atomic counter position), the memory store's prefix
mechanism, the hybrid registration's failure mode, the public policy's version handling, and one ADC
policy.

1. **Counters are atomic and live in `ICounterStore`; this reverses the earlier decision.** Up to
   this revision the Trade-offs accepted `ICacheService.IncrementAsync` as a non-atomic
   read-modify-write, trading atomicity for a counter readable through the cache. MMCA.Common v1.325.0
   removed that member (`MMCA.Common/CHANGELOG.md`); `ICacheService` now states counters live
   elsewhere (`MMCA.Common.Application/Interfaces/ICacheService.cs`). `ICounterStore`
   (`MMCA.Common.Application/Interfaces/ICounterStore.cs`, `IncrementAsync`, fixed window) is registered by `AddCaching`
   (`MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`): `RedisCounterStore` runs one
   Lua script on a plain string under `ctr:` (`Caching/RedisCounterStore.cs`), and
   `InMemoryCounterStore` counts in the process otherwise. `LoginProtectionService` takes both
   `ICacheService` and `ICounterStore`, counting in the latter and keeping the lockout flag and the
   lockout-end instant in the cache (`Auth/LoginProtectionService.cs`). The Context, the Tier 1 abstraction
   bullet, the counter trade-off and Related are rewritten to match.
2. **`MemoryCacheService` invalidates prefixes by generation tokens too.** It keeps no key index and
   no post-eviction callback; it uses `CachePrefixGenerations` with process-local tokens, the model
   `HybridCacheService` uses (`Caching/MemoryCacheService.cs`, `RemoveByPrefixAsync`; `CachePrefixGenerations.cs` names both stores). The Tier 1 prefix bullet says so.
3. **`AddCommonHybridCache` fails fast without a shared distributed cache.** It throws
   `InvalidOperationException` at registration when no `IDistributedCache` is registered, or only
   `MemoryDistributedCache` (`DependencyInjection.Caching.cs`). The guarded helper
   remains the conditional form for an optional Redis.
4. **The public output-cache policy is version-aware.** On a host that versions its API, a request
   whose version cannot be read is neither served from nor stored into the cache, and the resolved
   version joins the key (`MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs`).
5. **ADC Conference registers eleven named policies, not twelve.** The plain built-in
   `ConferenceCache` policy no longer exists; no `ConferencePolicy` reference remains in
   `MMCA.ADC/Source`, and the `ConfigureOutputCache` callback holds only the eleven public-read
   policies (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`). The earlier
   Status sentences and revisions that name it describe the state on their date.
6. **`AddRedisOutputCaching` rides the host multiplexer.** The output-cache store takes the host's
   `IConnectionMultiplexer` and registers the Redis client itself only when none is registered
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs`), so
   `AddRedisCaching` is no longer the only `AddRedisClient` call.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The two tiers, the substrate swap, the counter store and the output-cache
edge are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The two tiers, the substrate swap, the generation-token
invalidation and the counter store are unchanged. What moved: a third output-cache adopter, and where
a login lockout is recorded. The `ICacheService` member list is also completed.

1. **Store Sales adopts the output-cache edge.** It registers one public-read policy,
   `SalesCacheTags.BestSellersPolicy`, for five minutes on the plain overload
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`), applied at
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/BestSellersController.cs`, and
   sets `UseRedisOutputCaching` (`Program.cs`) so the ranking is shared rather than computed per
   replica. Nothing evicts it; the TTL is its only bound
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/Caching/SalesCacheTags.cs`). The
   adopters are now ADC Conference, Store Catalog and Store Sales. The Tier 2 store bullet is scoped to
   services that cache responses: the other four scale past one replica without setting the option
   (`MMCA.Store/infra/main.bicep`; `MMCA.ADC/infra/main.bicep`) and have no
   output-cached endpoint.
2. **A login lockout no longer depends on the cache alone.** Beside the cached flag and expiry,
   `LoginProtectionService` records the lockout as a marker counter in `ICounterStore` and honors either
   record
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.Lockout.cs`; `MMCA.Common/CHANGELOG.md`, v1.343.0). During a Redis fault the counter store counts
   in the process and reads only that fallback
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/RedisCounterStore.cs`), so a
   lockout reached during the outage applies per replica, while a marker written to Redis before it is
   not readable until Redis answers again. ADR-029 owns the design.
3. **The `ICacheService` member list is complete.** The Tier 1 abstraction bullet now also names
   `TryGetAsync`, `GetFromSharedStoreAsync` and `GetOrCreateAsync`
   (`MMCA.Common.Application/Interfaces/ICacheService.cs`), an omission rather than a
   source change.
4. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The two tiers, the generation-token invalidation and the counter store
are unchanged. One ADC policy is new, the output-cache key and the read of the ended-view marker changed,
and the remaining items correct or update descriptions.

1. **ADC Conference registers twelve public-read policies, and eleven bypass privileged callers.** The new
   one is `ConferenceCacheTags.SessionAssetsPolicy`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Caching/ConferenceCacheTags.cs`), used
   only by `SessionAssetsController.GetBySessionAsync`. It takes the
   `ConferencePermissions.SessionAssetsManage` bypass over from the sessions policy, which is now a plain
   role-bypass registration (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`), and adds a
   speaker rule through `SessionAssetsOutputCachePolicy`.
   [ADR-040](040-authenticated-output-caching-for-public-reads.md) owns both. Decision updated.
2. **The store is not auto-swapped.** The Rationale still described a swap triggered by the presence of an
   `IDistributedCache`, which the Revision (2026-11-04) removed, and the Tier 1 heading still called it a
   runtime swap. `AddCaching`
   registers the memory store only, its factory throws when a shared distributed cache has no hybrid cache
   over it (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`), and the
   composed service host makes the explicit call
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`). Both now say so.
3. **Anonymous callers are metered by framework default.** The Rationale gave their exemption from the rate
   limiter in the present tense. `RateLimitingSettings.AnonymousPermitLimit`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs`) reversed it;
   [ADR-019](019-rate-limiting.md) records the reversal and the value each app runs.
4. **Related no longer names the client tier**, removed on 2026-11-17. The `QueryKeys = "*"` rule itself is
   still in force
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs`).
5. **The eviction consumer registration changed shape.** The Revisions dated 2026-08-18, 2026-08-23,
   2026-10-06 and 2026-10-28 describe it as it stood on their date. `RegisterOutputCacheEvictionConsumer()`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumerExtensions.cs`)
   now takes no parameter and extends `IBrokerConsumerBuilder`. No fault consumer is registered: the
   framework's receive pipeline dead-letters an exhausted message, logs it and counts it
   (`broker.fault.count`). `RegisterUpcastedIntegrationEventConsumer<TEvent>()` is a member of that
   interface
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/IBrokerConsumerBuilder.cs`) and
   takes no endpoint-configuration callback. Registering one of the two per event, never both, still holds.
6. **The output-cache key leaves out the host name**, since MMCA.Common v1.356.0, for every adopter.
   `PublicEndpointOutputCachePolicy` sets `CacheVaryByRules.VaryByHost = false`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs`), so callers
   that reach a service by different names share one entry.
   [ADR-040](040-authenticated-output-caching-for-public-reads.md) owns the rule. Decision updated.
7. **An ended-view marker that cannot be read no longer counts as absent in the view-as guard.** Items 3 and
   4 of the Revision (2026-12-23) describe it as it stood on that date. Since MMCA.Common v1.357.0
   `AddCaching` also registers `ICrossServiceKeyProbe`, whose implementation
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CrossServiceKeyProbe.cs`) asks the host's own
   `IDistributedCache`, past the two-level cache and its outage circuit, and throws when the store cannot be
   read. On a service without the grant store, `ViewAsGuardMiddleware`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ViewAsGuardMiddleware.cs`) reads the marker
   through it and refuses the request on that error. Reads through `ICacheService`, the deleted-user and
   lockout markers included, still answer a held-back read as a miss.
   [ADR-137](137-read-only-view-as-support-access.md) owns the guard's rule and
   [ADR-077](077-hybridcache-substrate.md) the substrate side.
