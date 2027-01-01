# ADR-135: One Application Namespace Isolates Shared Infrastructure Keyspaces

## Status
Accepted (2026-10-26). Revised 2026-10-28: the Redis output-cache store is now a fifth namespaced
keyspace (its `InstanceName` defaults to the cache key prefix), and the cache anchors are refreshed. Revised 2026-11-04: Common v1.277.0
removed `DistributedCacheService`; the namespace reaches the cache through `HybridCacheService`, which
applies it to both its entry keys and its generation keys. See the Revision (2026-11-04). Revised
2026-11-23: cross-service cache keys take a second namespace (`Cache:CrossServiceKeyPrefix`, else
`Jwt:Audience`, else the host namespace), the one exception to "one name", and the output-cache
store is adopted through the composed service host; anchors refreshed. Revised 2026-12-06: the
broker keyspace is now the topic prefix (queues are not namespaced), a broker host must set
`Application:Namespace` explicitly and fails at startup without it, the endpoint-prefix keys are gone,
ADC and Store share one namespace across their services, and the Redis counter store is recorded as
a namespaced keyspace; anchors refreshed. Revised 2026-12-08: anchors refreshed after the
Common CHANGELOG and `DependencyInjection.cs` lines moved. Revised 2026-12-18: anchors
refreshed after Common v1.343.0 moved the broker-messaging and rate-limiting lines and new
release entries moved the CHANGELOG lines. Revised 2027-01-01: the AI response cache is recorded as a
namespaced keyspace that derives its prefix outside the shared resolver, Store Sales also adopts the
output-cache store, and the Helpdesk AppHost and deploy recipe set `Application:Namespace`.

## Context
Several framework subsystems write into infrastructure that more than one deployed application can
point at: Redis (distributed cache entries, distributed-lock keys, fixed-window counters,
distributed rate-limit counters, output-cache entries and tag sets, cached AI responses, the SignalR
backplane) and the message broker (topic names). A keyspace that is shared by accident is a correctness and a security
problem, not a tidiness one, and nothing in the infrastructure itself warns when two applications
collide in it.

The resolver's own remarks record the failure this decision closes (SEC-Common-53, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/ApplicationNamespace.cs`).
Two MMCA hosts on one Redis or one broker shared every keyspace by default: the cache prefix
defaulted to empty, the lock keys reused it, the broker endpoint prefix was optional, and the SignalR
backplane had no prefix knob. Because `NotificationHub` ships in the framework, its backplane channel
name is identical in every consumer, so a user-targeted push or a live-channel event published in one
application reached the other application's clients holding the same numeric user id
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`).
On one broker the same shape puts two applications' publishers and consumers on the same topics,
which is why every topic carries the namespace
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`).

Until now the decision lived only as revision lines spread across the ADRs that own each keyspace
(see Related). This record states it once.

## Decision
One resolver, `ApplicationNamespace`, names the shared-infrastructure keyspaces of five subsystems
(distributed cache, lock and counter-store keys, distributed rate-limit counters, the Redis output-cache store, the
SignalR backplane, broker topic names). For the Redis keyspaces and the backplane, isolation is the
default rather than an opt-in. There are two exceptions: the cross-service cache keys follow the
token audience when one is configured, and a broker host must set the namespace explicitly (see the
bullets below). One further Redis keyspace, the opt-in AI response cache, reads the same setting
without going through the resolver (see its bullet).

- **One resolver, one precedence.** `ApplicationNamespace.Resolve`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/ApplicationNamespace.cs`)
  returns the explicit `Application:Namespace` value when set, otherwise the host
  application name from `IHostEnvironment.ApplicationName` or, when no environment is passed or its
  name is blank, the `applicationName` configuration key, otherwise the constant
  `app`.
- **The resolver sanitizes the value for all its consumers at once.** `Sanitize` replaces each run of characters
  outside `[a-zA-Z0-9_-]` with `-`, trims leading and trailing dashes, and returns `app` when nothing
  survives (`ApplicationNamespace.cs`), so one value is legal as a Redis key part, a
  SignalR channel prefix and a broker topic name.
- **Never empty.** Every branch of `Resolve` yields a non-empty string (`ApplicationNamespace.cs`), so a Redis or backplane host that configures nothing still gets its own keyspace. A broker
  host is the exception: it never reaches the fallback (see the broker bullet).
- **Distributed cache and distributed lock keys.** `CacheKeyNamespace.From(IServiceProvider)` uses an
  explicit `Cache:KeyPrefix` when set and otherwise `"{namespace}:"`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs`, the
  `Resolve` call). A set prefix must end in `:`, since it is concatenated verbatim;
  `CacheKeyPrefixOptionsValidator` refuses one that does not at startup (`CacheKeyPrefix.cs`, registered at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`).
  That one namespace is passed to `HybridCacheService`, the shared-store cache
  (`DependencyInjection.Caching.cs`), which qualifies both its `hc:` entry keys
  (other than the cross-service keys below) and its `hcg:` prefix-invalidation generation keys with
  it (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`, `CachePrefixGenerations.cs`), to `RedisDistributedLock` (`DependencyInjection.Caching.cs`),
  and to `RedisCounterStore`, the Redis `ICounterStore` for fixed-window counters such as brute-force
  throttles (`DependencyInjection.Caching.cs`, the namespace), which qualifies each
  counter as `{prefix}ctr:{key}`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/RedisCounterStore.cs`).
  The in-process `MemoryCacheService` takes no prefix, because its keyspace is private to the
  process.
- **Cross-service cache keys (the cache exception).** The keys one service writes and another reads
  (`CrossServiceCacheKeys`, such as the soft-deleted-user marker) take a second namespace,
  `CacheKeyNamespace.CrossServiceFrom`: an explicit `Cache:CrossServiceKeyPrefix` when set, otherwise
  the sanitized `Jwt:Audience` plus `:`, otherwise the host namespace from `From(IServiceProvider)`
  (`CacheKeyPrefix.cs`). It is passed to `HybridCacheService` alongside the host
  namespace (`DependencyInjection.Caching.cs`), which qualifies a cross-service key with it and
  adds no generation suffix, so every service of one deployment resolves the same stored key
  (`HybridCacheService.cs`). With an audience configured, these keys follow `Jwt:Audience`
  rather than `Application:Namespace` or `Cache:KeyPrefix`; two applications stay apart because they
  accept different audiences (`CacheKeyPrefix.cs`). `CrossServiceCacheKeyTests` pins the
  shared read across services, the survival of a prefix wipe, ordinary keys staying per service,
  separation from another application and the explicit override
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Caching/CrossServiceCacheKeyTests.cs`).
- **Redis output-cache store.** `AddCaching` post-configures `RedisOutputCacheOptions.InstanceName`
  to the same `CacheKeyNamespace` prefix when the host left it empty, and keeps an `InstanceName` a
  host set explicitly (`DependencyInjection.Caching.cs`, the keep-explicit check).
  The registration comment records that the store prefixes both its value keys and its tag keys
  with that name, so tag eviction sees the same key shape; no test pins that key shape. `AddInfrastructure` calls `AddCaching`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), so no consumer
  change is needed: `AddRedisOutputCaching` registers the store, adds a Redis client when none is
  registered yet, points the store at the shared `IConnectionMultiplexer` through
  `ConnectionMultiplexerFactory`, and sets no `InstanceName`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs`),
  so the isolation is applied downstream. The registration is inert when no store is registered.
  `OutputCacheNamespaceTests` pins the namespace default, the `Cache:KeyPrefix` override and the
  kept explicit value
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Caching/OutputCacheNamespaceTests.cs`). The store is adopted through the composed service host: `UseRedisOutputCaching = true`
  in `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`,
  `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs` and
  `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs` makes
  `MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs` call
  `AddRedisOutputCaching`; neither consumer calls it directly.
- **Distributed rate-limit counters.** `RateLimitKeyNamespace` uses `Cache:KeyPrefix` without its
  trailing colon when set, otherwise the resolved namespace
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`, the `Resolve` call), and qualifies each Redis counter key as
  `{namespace}:{scope}:{key}`.
- **SignalR Redis backplane.** When a `redis` connection string is present, the backplane
  `ChannelPrefix` is the resolved namespace
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`).
  There is no subsystem-specific override here: `Application:Namespace` is the only knob.
- **AI response cache (outside the resolver).** When `Ai:Enabled` and `Ai:EnableCache` are both on
  and the host registered an `IDistributedCache` before the call, `AddMmcaChatClient`
  (`MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`) wraps that cache in `NamespacedDistributedCache`, which prefixes every cached response with
  `{namespace}:ai:`
  (`MMCA.Common/Source/Core/MMCA.Common.AI/Chat/NamespacedDistributedCache.cs`). The AI package
  references no MMCA project (ADR-120), so its `ResolvePrefix` applies its own precedence
  (`Application:Namespace`, otherwise `IHostEnvironment.ApplicationName`, otherwise `app`) instead of
  calling `ApplicationNamespace.Resolve`. Unlike the resolver, it does not read the `applicationName`
  configuration key, and it trims the value without sanitizing it. `Cache:KeyPrefix` does not apply
  either, so services that share one `Application:Namespace`
  on one Redis share this keyspace even when their cache prefixes differ. The switch is off by
  default (`AiSettings.EnableCache`), and no consumer turns it on.
- **Broker topic names (the broker exception).** Every topic is `{namespace}-{event name}` in kebab
  case (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerNaming.cs`),
  built from the namespace `AddBrokerMessaging` resolves and passes to `BrokerTopology`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). For a broker transport the namespace must be explicit: `EnsureApplicationNamespaceConfigured`
  throws at registration when `Application:Namespace` is blank (`DependencyInjection.Messaging.cs`), because the fallback, the host's own application name, differs per service and would
  put one application's publishers and consumers on different topics (`ApplicationNamespace.cs`).
  Queue names are not namespaced: a host's queue is `MessageBus:QueueName`, otherwise its kebab-case
  application name with a trailing `-service` removed (`BrokerNaming.cs`; `DependencyInjection.Messaging.cs`). No broker-specific prefix key exists.
- **When to set the override.** Set `Application:Namespace` when hosts of the SAME application must
  share a keyspace (a web head and a worker draining one backplane, or every service of one
  application on a broker, which must carry the same value), and keep it different between
  applications (`ApplicationNamespace.cs`). The subsystem keys remain for pinning narrower
  scopes: `Cache:KeyPrefix` (`CacheKeyPrefix.cs`) pins five Redis keyspaces together, the cache,
  lock and counter-store keys (`CacheKeyPrefix.cs`), the rate-limit counters
  (`WebApplicationBuilderExtensions.RateLimiting.cs`) and the output-cache `InstanceName`
  (`DependencyInjection.Caching.cs`), so services that share one namespace for the broker can still
  keep separate Redis keyspaces. With no `Jwt:Audience` configured it pins the cross-service
  cache keys as well, since they fall back to the same namespace (`CacheKeyPrefix.cs`). It
  does not pin them when a `Jwt:Audience` is configured; `Cache:CrossServiceKeyPrefix` pins those, set to the same value on
  every service of the deployment (`CacheKeyPrefix.cs`). Only an explicit
  `RedisOutputCacheOptions.InstanceName`, set in code, pins the output cache alone
  (`DependencyInjection.Caching.cs`).

Adoption differs per consumer. Every MMCA.ADC service pins `Application:Namespace` to `adc` and
`Cache:KeyPrefix` to `adc:`
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json`; the Identity
service at `appsettings.json`, Engagement, and Notification),
so its four services deliberately share one Redis keyspace and one set of topics
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json`). Every MMCA.Store
service pins the same `Application:Namespace`, `store`
(`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json`; the Identity and Catalog
services at `appsettings.json`), so its publishers and consumers meet on one set of topics, and its
own `Cache:KeyPrefix` (`store-sales:` at Sales, `store-identity:` and `store-catalog:` at
Identity and Catalog), so the three services keep separate Redis keyspaces and a project rename
cannot move one (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json`). The
Store backplane reads only `Application:Namespace`, so its channel prefix is shared across the three
services. Both consumers pin one queue per service with `MessageBus:QueueName`
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json`, `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json`). In MMCA.Helpdesk
`Application:Namespace` arrives with the broker, not from the API host's settings files: the AppHost
sets it to `helpdesk` for the local stack
(`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.AppHost/Program.cs`), and the template's deploy recipe
sets it to the lowercased `appName` beside the Azure Service Bus provider
(`MMCA.Helpdesk/build/templates/overlay/mmca-app/infra/main.bicep`). `BrokerNamespaceTests` requires
both, or a value in the base `appsettings.json`. `Cache:KeyPrefix` and `MessageBus:QueueName` are set
nowhere, so the queue name keeps its default and the host's own Redis keys follow the namespace; the
cross-service cache keys follow the `Jwt:Audience` in
`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json`. A host started with neither the
AppHost nor the recipe (a bare `dotnet run`, the headless tests) uses the in-process bus and takes
the default namespace resolution.

## Rationale
- **One name, not one default per subsystem.** Each subsystem already had, or needed, its own
  prefix setting. Deriving all of them from one value means a host that is isolated for caching is
  also isolated in the output cache, on the backplane and on the broker, and an operator who needs
  two hosts to share a keyspace changes one key rather than remembering one per subsystem. The
  cross-service cache keys are the deliberate exception: they must be shared by every service of a
  deployment whether those services keep separate cache keyspaces through `Cache:KeyPrefix` (Store)
  or share one (ADC), so they follow the token audience those services share
  (`CacheKeyPrefix.cs`).
- **The safe state needs no configuration, except on a broker.** The host application name is
  distinct per deployed app and is available without configuration (`ApplicationNamespace.cs`),
  so isolation of the Redis keyspaces and the backplane does not depend on an operator remembering a
  setting; the collision that the default used to permit was silent. A broker host is the deliberate
  exception: that per-host default would split one application's topics and lose its cross-service
  events without an error, so a broker transport refuses to start without an explicit value
  (`ApplicationNamespace.cs`, `DependencyInjection.Messaging.cs`), trading the
  zero-configuration default for a loud startup failure.
- **Sharing is the deliberate act.** Two hosts of one application that must cooperate (a backplane
  they both drain, a lock both contend on, topics both publish and consume) are the case that needs
  a decision, so that case carries the explicit setting.
- **Tested as a contract.** `ApplicationNamespaceTests` pins the precedence, the host-key fallback,
  the never-empty rule, per-application distinctness, and the cache default and its explicit
  override (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Configuration/ApplicationNamespaceTests.cs`).

## Trade-offs
- **Adopting the default renames resources.** Cache and lock keys gain a prefix (a cold cache after
  deploy) and the backplane moves channel; the SEC-Common-53 CHANGELOG entry tells hosts to set
  `Application:Namespace` where two hosts of one application must share a keyspace
  (`MMCA.Common/CHANGELOG.md`). Output-cache entries and tag keys gain the same prefix, so
  the output cache also starts cold on the first deploy (`MMCA.Common/CHANGELOG.md`). Broker
  entity names come from `BrokerNaming` (topics carry the namespace, queues take
  `MessageBus:QueueName`), and existing entities under other names are not reused, so a deployment
  drains or republishes across a rename (`MMCA.Common/CHANGELOG.md`).
- **A broker host fails at startup without the namespace.** Any provider other than `InProcess`
  throws at registration when `Application:Namespace` is unset (`DependencyInjection.Messaging.cs`; `MMCA.Common/CHANGELOG.md`), so a service that relied on the per-service fallback to keep its
  cache and lock keys apart from its siblings sets `Cache:KeyPrefix` per service instead.
- **Two hosts of one application need the override.** If they run under different application
  names, the default separates keyspaces that are meant to be shared, so a backplane message or a
  lock held by one is invisible to the other until `Application:Namespace` is set on both.
- **The fallback is shared.** A host whose application name is unavailable resolves to `app`
  (`ApplicationNamespace.cs`), and two such hosts on one Redis share a keyspace again.
  The backplane call site passes no `IHostEnvironment`
  (`DependencyInjection.Notifications.cs`), so it reads the name from the `applicationName`
  configuration key (`ApplicationNamespace.cs`) and depends on the host having
  populated it; a host that leaves the key unset and sets no `Application:Namespace` resolves to
  `app` there. The broker call site also passes no environment (`DependencyInjection.Messaging.cs`),
  but it cannot reach the fallback, because it refuses a blank `Application:Namespace` first.
- **The cross-service keyspace is only as distinct as the audience.** With an audience configured
  and no `Cache:CrossServiceKeyPrefix`, the namespace is the sanitized audience plus `:`
  (`CacheKeyPrefix.cs`), so two applications configured with the same `Jwt:Audience` on one
  Redis share their cross-service keys. The deployed consumers use distinct audiences
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json`, `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/appsettings.json`).
- **Sanitization can merge names.** Distinct raw names that differ only in characters outside
  `[a-zA-Z0-9_-]` sanitize to the same value (`ApplicationNamespace.cs`).

## Revision (2026-10-28)
Re-verified against current source. The resolver, its precedence, sanitization, the rate-limit,
backplane and broker keyspaces, and the per-consumer adoption are unchanged. What moved is the
Redis output-cache store, which is now namespaced like the cache and lock keys.

1. The Redis output-cache store is a fifth covered keyspace. `AddCaching` post-configures
   `RedisOutputCacheOptions.InstanceName` to `CacheKeyNamespace.From(sp).Prefix` when it is empty
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`), and
   `AddInfrastructure` calls `AddCaching`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`). The Decision
   intro now names five subsystems, a Decision bullet records the store, Context lists it among the Redis
   users, and the Trade-offs bullet "The output cache is not covered" is removed. The tests are in
   `OutputCacheNamespaceTests.cs`; the CHANGELOG fix entry is in `MMCA.Common/CHANGELOG.md`.
2. The Rationale heading "One name, not four defaults" becomes "One name, not one default per
   subsystem", since the output cache follows `Cache:KeyPrefix` and no new MMCA configuration key
   was added for it (an explicit `RedisOutputCacheOptions.InstanceName` set in code is still kept, `DependencyInjection.Caching.cs`).
3. "Adopting the default renames resources" now also records that the output cache starts cold under
   the new prefix (`MMCA.Common/CHANGELOG.md`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-11-04)
Common v1.277.0 (Common PR #668) removed `DistributedCacheService`. The resolver, its precedence and
every covered keyspace are unchanged; the cache keyspace is now written by `HybridCacheService` alone.

1. The Decision's cache bullet names `HybridCacheService` as the namespace's cache consumer
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`).
   The same namespace also prefixes the prefix-invalidation generation keys, `{namespace}hcg:{prefix}`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CachePrefixGenerations.cs`), so two
   applications on one Redis cannot invalidate each other's prefixes.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The resolver, its precedence, sanitization, and the cache, lock,
output-cache, rate-limit, backplane and broker keyspaces behave as recorded. What moved is a second cache
namespace for cross-service keys and the path by which consumers adopt the output-cache store.

1. Cross-service cache keys are namespaced separately. `CacheKeyPrefixOptions.CrossServiceKeyPrefix`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs`) feeds
   `CacheKeyNamespace.CrossServiceFrom`: the explicit value, otherwise the sanitized
   `Jwt:Audience`, otherwise `From(IServiceProvider)`. `AddCommonHybridCache` passes it to
   `HybridCacheService`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`), which
   qualifies a cross-service key with it and no generation suffix
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`). A
   Decision bullet records it, the override paragraph notes that `Cache:KeyPrefix` does not pin these
   keys when an audience is configured (and does pin them when none is), the Decision intro and the
   Rationale's "One name" bullet name the exception, and a Trade-offs bullet records that two applications
   sharing one audience share these keys. The tests are in `CrossServiceCacheKeyTests.cs`; the CHANGELOG entry
   is in `MMCA.Common/CHANGELOG.md`.
2. The output-cache store is adopted through the composed service host, not by a direct call:
   `UseRedisOutputCaching = true` in
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs` and
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs` makes
   `MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs` call
   `AddRedisOutputCaching`.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The resolver, its precedence and sanitization, and the cache,
lock, cross-service, output-cache, rate-limit and backplane keyspaces behave as recorded. What moved
is the broker keyspace, which changed with the native broker transports (ADR-118), the consumers' adoption,
and a Redis counter keyspace the earlier passes did not record.

1. The broker keyspace is the topic prefix. Every topic is `{namespace}-{event name}`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerNaming.cs`),
   and queue names are not namespaced: a host's queue is `MessageBus:QueueName`, otherwise its
   kebab-case application name (`BrokerNaming.cs`; `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`).
   `MessageBus:EndpointPrefix` and `MessageBus:PreserveDefaultEndpointNames` no longer exist in
   MMCA.Common or in any consumer. The Context, the Decision intro, the broker bullet, the override
   paragraph and the first Trade-offs bullet now say so, and the Sanitize bullet names a broker topic
   name rather than a MassTransit queue name (`ApplicationNamespace.cs`).
2. A broker host must set `Application:Namespace`. `EnsureApplicationNamespaceConfigured` throws at
   registration for any provider other than `InProcess` when it is blank
   (`DependencyInjection.Messaging.cs`; `ApplicationNamespace.cs`; `MMCA.Common/CHANGELOG.md`), so the broker no longer reaches the application-name or `app`
   fallback. The Decision intro and the "Never empty" bullet name the exception, the Rationale's
   "safe state" bullet records why the broker trades the zero-configuration default for a startup
   failure, a Trade-offs bullet records the failure, and "The fallback is shared" now applies to the
   backplane alone.
3. Consumer adoption. ADC and Store both share one `Application:Namespace` across their services
   (`adc`; `store`, `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json`), which
   their topics require. Only Store's `Cache:KeyPrefix` differs per service
   (`store-sales:`, `store-identity:`, `store-catalog:`), so the Store services keep separate Redis
   keyspaces while sharing topics and the backplane channel; each host pins its queue with
   `MessageBus:QueueName`. The adoption paragraph and the Rationale's cross-service sentence (which
   assumed each service keeps its own namespace) are rewritten accordingly.
4. `CacheKeyPrefixOptionsValidator` refuses a set prefix that does not end in `:`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs`, registered
   at `DependencyInjection.Caching.cs`); the cache bullet records it. `AddRedisOutputCaching`
   now adds a Redis client when none is registered and points the store at the shared
   `IConnectionMultiplexer` (`RedisCachingExtensions.cs`); it still sets no
   `InstanceName`. Related now lists ADR-118, and the ADR-021 entry no longer cites an endpoint prefix.
5. The Redis `ICounterStore` is a namespaced keyspace. `AddCaching` passes `CacheKeyNamespace.From`
   to `RedisCounterStore` (`DependencyInjection.Caching.cs`), which keys each
   counter as `{prefix}ctr:{key}` (`RedisCounterStore.cs`). Context, the Decision intro
   and the cache bullet now name it, and the override paragraph counts five Redis keyspaces pinned by
   `Cache:KeyPrefix`, not four. The `CrossServiceFrom` remark in `CacheKeyPrefix.cs` still says each service's
   `Application:Namespace` differs, which no consumer now does.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The resolver, its precedence and sanitization, and every covered keyspace
behave as recorded in the Revision (2026-12-06).

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The resolver, its precedence and sanitization, and every covered keyspace
behave as recorded in the Revision (2026-12-06).

1. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The resolver, its precedence and sanitization, and the keyspaces
recorded so far behave as described. What changed is one keyspace the earlier passes did not record
and two adoption facts.

1. The AI response cache is a namespaced Redis keyspace. `NamespacedDistributedCache.ResolvePrefix`
   (`MMCA.Common/Source/Core/MMCA.Common.AI/Chat/NamespacedDistributedCache.cs`) reads
   `Application:Namespace` itself and appends `:ai:`, without `ApplicationNamespace.Sanitize`, the
   `applicationName` key or `Cache:KeyPrefix`, because the AI package references no MMCA project. A
   Decision bullet records it, the Decision intro points to it, Context lists it among the Redis
   users, the sanitizing bullet is scoped to the resolver's consumers, and Related lists ADR-120.
2. Store Sales adopts the Redis output-cache store as well: `UseRedisOutputCaching = true` in
   `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`. The output-cache bullet names all
   three adopting services.
3. MMCA.Helpdesk no longer runs on the default resolution alone. Its AppHost sets
   `Application:Namespace` to `helpdesk` on the API host
   (`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.AppHost/Program.cs`), and the template's deploy recipe
   sets it on the API app (`MMCA.Helpdesk/build/templates/overlay/mmca-app/infra/main.bicep`), because
   a broker host requires it. The adoption paragraph says so.
4. The `CrossServiceFrom` remark in
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs` now says that a
   service's `Cache:KeyPrefix`, or without a broker its `Application:Namespace`, may differ per
   service, so the closing note of item 5 in the Revision (2026-12-06) no longer applies.

## Related
- [ADR-019](019-rate-limiting.md) (Layered Rate Limiting): owns the distributed rate-limit counter
  keyspace qualified by the namespace.
- [ADR-021](021-consumer-inbox-idempotency.md) (Consumer-Side Inbox): owns idempotent consumption on each
  host's queue; the queue name is `MessageBus:QueueName` or the host name, not the namespace.
- [ADR-024](024-push-notifications.md) (Two-Channel User Notifications): owns `NotificationHub` and
  the SignalR Redis backplane channel the namespace prefixes.
- [ADR-039](039-live-channel-push.md) (Live channel push): owns the live-channel events that ride the
  same notification hub backplane.
- [ADR-108](108-distributed-lock-primitive.md) (Cross-Replica Mutual Exclusion via
  `IDistributedLock`): owns the Redis lock keyspace, which shares the cache key namespace.
- [ADR-114](114-internal-commands-durable-job-queue.md) (Internal Commands): owns durable deferred
  work on the outbox machinery; it links here for the application-namespace decision, and no
  internal-command code calls the resolver directly.
- [ADR-118](118-message-transport-library-policy.md) (Message Transport Library Policy): owns the
  native broker transports whose topic names the namespace prefixes.
- [ADR-120](120-governed-chat-client-boundary.md) (Governed Language-Model Boundary): owns the AI
  response cache and the package isolation that keeps its prefix outside the shared resolver.
