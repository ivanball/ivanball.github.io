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
release entries moved the CHANGELOG lines.

## Context
Several framework subsystems write into infrastructure that more than one deployed application can
point at: Redis (distributed cache entries, distributed-lock keys, fixed-window counters,
distributed rate-limit counters, output-cache entries and tag sets, the SignalR backplane) and the message broker (topic names). A
keyspace that is shared by accident is a correctness and a security
problem, not a tidiness one, and nothing in the infrastructure itself warns when two applications
collide in it.

The resolver's own remarks record the failure this decision closes (SEC-Common-53,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/ApplicationNamespace.cs:15-20`).
Two MMCA hosts on one Redis or one broker shared every keyspace by default: the cache prefix
defaulted to empty, the lock keys reused it, the broker endpoint prefix was optional, and the SignalR
backplane had no prefix knob. Because `NotificationHub` ships in the framework, its backplane channel
name is identical in every consumer, so a user-targeted push or a live-channel event published in one
application reached the other application's clients holding the same numeric user id
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs:74-79`).
On one broker the same shape puts two applications' publishers and consumers on the same topics,
which is why every topic carries the namespace
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:89-91`).

Until now the decision lived only as revision lines spread across the ADRs that own each keyspace
(see Related). This record states it once.

## Decision
One resolver, `ApplicationNamespace`, names the shared-infrastructure keyspaces of five subsystems
(distributed cache, lock and counter-store keys, distributed rate-limit counters, the Redis output-cache store, the
SignalR backplane, broker topic names). For the Redis keyspaces and the backplane, isolation is the
default rather than an opt-in. There are two exceptions: the cross-service cache keys follow the
token audience when one is configured, and a broker host must set the namespace explicitly (see the
bullets below).

- **One resolver, one precedence.** `ApplicationNamespace.Resolve`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/ApplicationNamespace.cs:60`)
  returns the explicit `Application:Namespace` value when set (`:38`, `:62-66`), otherwise the host
  application name from `IHostEnvironment.ApplicationName` or, when no environment is passed or its
  name is blank, the `applicationName` configuration key (`:47`, `:68-72`), otherwise the constant
  `app` (`:41`, `:74`).
- **The value is sanitized for every consumer at once.** `Sanitize` replaces each run of characters
  outside `[a-zA-Z0-9_-]` with `-`, trims leading and trailing dashes, and returns `app` when nothing
  survives (`ApplicationNamespace.cs:49-50`, `:84-90`), so one value is legal as a Redis key part, a
  SignalR channel prefix and a broker topic name (`:78-80`).
- **Never empty.** Every branch of `Resolve` yields a non-empty string (`ApplicationNamespace.cs:52-56`,
  `:74`), so a Redis or backplane host that configures nothing still gets its own keyspace. A broker
  host is the exception: it never reaches the fallback (see the broker bullet).
- **Distributed cache and distributed lock keys.** `CacheKeyNamespace.From(IServiceProvider)` uses an
  explicit `Cache:KeyPrefix` when set and otherwise `"{namespace}:"`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs:116-131`, the
  `Resolve` call at `:126-128`). A set prefix must end in `:`, since it is concatenated verbatim;
  `CacheKeyPrefixOptionsValidator` refuses one that does not at startup (`CacheKeyPrefix.cs:58-86`,
  registered at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:50-51`).
  That one namespace is passed to `HybridCacheService`, the shared-store cache
  (`DependencyInjection.Caching.cs:232`, `:236-242`), which qualifies both its `hc:` entry keys
  (other than the cross-service keys below) and its `hcg:` prefix-invalidation generation keys with
  it (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs:401`,
  `CachePrefixGenerations.cs:284`), to `RedisDistributedLock` (`DependencyInjection.Caching.cs:125-126`),
  and to `RedisCounterStore`, the Redis `ICounterStore` for fixed-window counters such as brute-force
  throttles (`DependencyInjection.Caching.cs:134-149`, the namespace at `:145`), which qualifies each
  counter as `{prefix}ctr:{key}`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/RedisCounterStore.cs:39`, `:165`).
  The in-process `MemoryCacheService` takes no prefix, because its keyspace is private to the
  process (`:100-104`).
- **Cross-service cache keys (the cache exception).** The keys one service writes and another reads
  (`CrossServiceCacheKeys`, such as the soft-deleted-user marker) take a second namespace,
  `CacheKeyNamespace.CrossServiceFrom`: an explicit `Cache:CrossServiceKeyPrefix` when set, otherwise
  the sanitized `Jwt:Audience` plus `:`, otherwise the host namespace from `From(IServiceProvider)`
  (`CacheKeyPrefix.cs:55`, `:147-161`). It is passed to `HybridCacheService` alongside the host
  namespace (`DependencyInjection.Caching.cs:242`), which qualifies a cross-service key with it and
  adds no generation suffix, so every service of one deployment resolves the same stored key
  (`HybridCacheService.cs:395-398`). With an audience configured, these keys follow `Jwt:Audience`
  rather than `Application:Namespace` or `Cache:KeyPrefix`; two applications stay apart because they
  accept different audiences (`CacheKeyPrefix.cs:145`). `CrossServiceCacheKeyTests` pins the
  shared read across services, the survival of a prefix wipe, ordinary keys staying per service,
  separation from another application and the explicit override
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Caching/CrossServiceCacheKeyTests.cs:25`,
  `:53`, `:67`, `:79`, `:91`).
- **Redis output-cache store.** `AddCaching` post-configures `RedisOutputCacheOptions.InstanceName`
  to the same `CacheKeyNamespace` prefix when the host left it empty, and keeps an `InstanceName` a
  host set explicitly (`DependencyInjection.Caching.cs:75-82`, the keep-explicit check at `:78`).
  The registration comment records that the store prefixes both its value keys and its tag keys
  with that name, so tag eviction sees the same key shape (`:69-74`); no test pins that key shape. `AddInfrastructure` calls `AddCaching`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:153`), so no consumer
  change is needed: `AddRedisOutputCaching` registers the store, adds a Redis client when none is
  registered yet, points the store at the shared `IConnectionMultiplexer` through
  `ConnectionMultiplexerFactory`, and sets no `InstanceName`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs:112`, `:119-128`),
  so the isolation is applied downstream. The registration is inert when no store is registered.
  `OutputCacheNamespaceTests` pins the namespace default, the `Cache:KeyPrefix` override and the
  kept explicit value
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Caching/OutputCacheNamespaceTests.cs:41`,
  `:51`, `:61`). The store is adopted through the composed service host: `UseRedisOutputCaching = true`
  in `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:135` and
  `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:54` makes
  `MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:92-95` call
  `AddRedisOutputCaching`; neither consumer calls it directly.
- **Distributed rate-limit counters.** `RateLimitKeyNamespace` uses `Cache:KeyPrefix` without its
  trailing colon when set, otherwise the resolved namespace
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:180-186`,
  the `Resolve` call at `:184`), and qualifies each Redis counter key as
  `{namespace}:{scope}:{key}` (`:268`).
- **SignalR Redis backplane.** When a `redis` connection string is present, the backplane
  `ChannelPrefix` is the resolved namespace
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs:80-82`).
  There is no subsystem-specific override here: `Application:Namespace` is the only knob.
- **Broker topic names (the broker exception).** Every topic is `{namespace}-{event name}` in kebab
  case (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerNaming.cs:36-42`),
  built from the namespace `AddBrokerMessaging` resolves and passes to `BrokerTopology`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:93`,
  `:97-100`). For a broker transport the namespace must be explicit: `EnsureApplicationNamespaceConfigured`
  throws at registration when `Application:Namespace` is blank (`DependencyInjection.Messaging.cs:92`,
  `:304-315`), because the fallback, the host's own application name, differs per service and would
  put one application's publishers and consumers on different topics (`ApplicationNamespace.cs:28-33`).
  Queue names are not namespaced: a host's queue is `MessageBus:QueueName`, otherwise its kebab-case
  application name with a trailing `-service` removed (`BrokerNaming.cs:53`;
  `DependencyInjection.Messaging.cs:99`). No broker-specific prefix key exists.
- **When to set the override.** Set `Application:Namespace` when hosts of the SAME application must
  share a keyspace (a web head and a worker draining one backplane, or every service of one
  application on a broker, which must carry the same value), and keep it different between
  applications (`ApplicationNamespace.cs:23-33`). The subsystem keys remain for pinning narrower
  scopes: `Cache:KeyPrefix` (`CacheKeyPrefix.cs:35-45`) pins five Redis keyspaces together, the cache,
  lock and counter-store keys (`CacheKeyPrefix.cs:120-124`), the rate-limit counters
  (`WebApplicationBuilderExtensions.RateLimiting.cs:182-185`) and the output-cache `InstanceName`
  (`DependencyInjection.Caching.cs:80`), so services that share one namespace for the broker can still
  keep separate Redis keyspaces. With no `Jwt:Audience` configured it pins the cross-service
  cache keys as well, since they fall back to the same namespace (`CacheKeyPrefix.cs:157-160`). It
  does not pin them when a `Jwt:Audience` is configured; `Cache:CrossServiceKeyPrefix` pins those, set to the same value on
  every service of the deployment (`CacheKeyPrefix.cs:47-55`). Only an explicit
  `RedisOutputCacheOptions.InstanceName`, set in code, pins the output cache alone
  (`DependencyInjection.Caching.cs:78`).

Adoption differs per consumer. Every MMCA.ADC service pins `Application:Namespace` to `adc` and
`Cache:KeyPrefix` to `adc:`
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json:49`, `:56`; the Identity
service at `appsettings.json:45`, `:52`, Engagement at `:72`, `:79` and Notification at `:75`, `:82`),
so its four services deliberately share one Redis keyspace and one set of topics
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json:40-47`). Every MMCA.Store
service pins the same `Application:Namespace`, `store`
(`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json:50`; the Identity and Catalog
services at `appsettings.json:40`), so its publishers and consumers meet on one set of topics, and its
own `Cache:KeyPrefix` (`store-sales:` at Sales `:53`, `store-identity:` and `store-catalog:` at
Identity and Catalog `:43`), so the three services keep separate Redis keyspaces and a project rename
cannot move one (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json:39-48`). The
Store backplane reads only `Application:Namespace`, so its channel prefix is shared across the three
services. Both consumers pin one queue per service with `MessageBus:QueueName`
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json:77`,
`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json:71`). MMCA.Helpdesk sets none
of these keys, so it takes the default resolution.

## Rationale
- **One name, not one default per subsystem.** Each subsystem already had, or needed, its own
  prefix setting. Deriving all of them from one value means a host that is isolated for caching is
  also isolated in the output cache, on the backplane and on the broker, and an operator who needs
  two hosts to share a keyspace changes one key rather than remembering one per subsystem. The
  cross-service cache keys are the deliberate exception: they must be shared by every service of a
  deployment whether those services keep separate cache keyspaces through `Cache:KeyPrefix` (Store)
  or share one (ADC), so they follow the token audience those services share
  (`CacheKeyPrefix.cs:142-143`).
- **The safe state needs no configuration, except on a broker.** The host application name is
  distinct per deployed app and is available without configuration (`ApplicationNamespace.cs:23-24`),
  so isolation of the Redis keyspaces and the backplane does not depend on an operator remembering a
  setting; the collision that the default used to permit was silent. A broker host is the deliberate
  exception: that per-host default would split one application's topics and lose its cross-service
  events without an error, so a broker transport refuses to start without an explicit value
  (`ApplicationNamespace.cs:28-33`, `DependencyInjection.Messaging.cs:92`), trading the
  zero-configuration default for a loud startup failure.
- **Sharing is the deliberate act.** Two hosts of one application that must cooperate (a backplane
  they both drain, a lock both contend on, topics both publish and consume) are the case that needs
  a decision, so that case carries the explicit setting.
- **Tested as a contract.** `ApplicationNamespaceTests` pins the precedence, the host-key fallback,
  the never-empty rule, per-application distinctness, and the cache default and its explicit
  override (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Configuration/ApplicationNamespaceTests.cs:31`,
  `:41`, `:49`, `:57`, `:65`, `:84`, `:94`).

## Trade-offs
- **Adopting the default renames resources.** Cache and lock keys gain a prefix (a cold cache after
  deploy) and the backplane moves channel; the SEC-Common-53 CHANGELOG entry tells hosts to set
  `Application:Namespace` where two hosts of one application must share a keyspace
  (`MMCA.Common/CHANGELOG.md:4136-4143`). Output-cache entries and tag keys gain the same prefix, so
  the output cache also starts cold on the first deploy (`MMCA.Common/CHANGELOG.md:1773`). Broker
  entity names come from `BrokerNaming` (topics carry the namespace, queues take
  `MessageBus:QueueName`), and existing entities under other names are not reused, so a deployment
  drains or republishes across a rename (`MMCA.Common/CHANGELOG.md:758`).
- **A broker host fails at startup without the namespace.** Any provider other than `InProcess`
  throws at registration when `Application:Namespace` is unset (`DependencyInjection.Messaging.cs:304-315`;
  `MMCA.Common/CHANGELOG.md:764`), so a service that relied on the per-service fallback to keep its
  cache and lock keys apart from its siblings sets `Cache:KeyPrefix` per service instead.
- **Two hosts of one application need the override.** If they run under different application
  names, the default separates keyspaces that are meant to be shared, so a backplane message or a
  lock held by one is invisible to the other until `Application:Namespace` is set on both.
- **The fallback is shared.** A host whose application name is unavailable resolves to `app`
  (`ApplicationNamespace.cs:41`), and two such hosts on one Redis share a keyspace again.
  The backplane call site passes no `IHostEnvironment`
  (`DependencyInjection.Notifications.cs:80`), so it reads the name from the `applicationName`
  configuration key (`ApplicationNamespace.cs:47`, `:68-72`) and depends on the host having
  populated it; a host that leaves the key unset and sets no `Application:Namespace` resolves to
  `app` there. The broker call site also passes no environment (`DependencyInjection.Messaging.cs:93`),
  but it cannot reach the fallback, because it refuses a blank `Application:Namespace` first (`:92`).
- **The cross-service keyspace is only as distinct as the audience.** With an audience configured
  and no `Cache:CrossServiceKeyPrefix`, the namespace is the sanitized audience plus `:`
  (`CacheKeyPrefix.cs:157-160`), so two applications configured with the same `Jwt:Audience` on one
  Redis share their cross-service keys. The deployed consumers use distinct audiences
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json:153`,
  `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/appsettings.json:86`).
- **Sanitization can merge names.** Distinct raw names that differ only in characters outside
  `[a-zA-Z0-9_-]` sanitize to the same value (`ApplicationNamespace.cs:88`).

## Revision (2026-10-28)
Re-verified against current source. The resolver, its precedence, sanitization, the rate-limit,
backplane and broker keyspaces, and the per-consumer adoption are unchanged. What moved is the
Redis output-cache store, which is now namespaced like the cache and lock keys.

1. The Redis output-cache store is a fifth covered keyspace. `AddCaching` post-configures
   `RedisOutputCacheOptions.InstanceName` to `CacheKeyNamespace.From(sp).Prefix` when it is empty
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:66-73`), and
   `AddInfrastructure` calls `AddCaching`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:140`). The Decision
   intro now names five subsystems, a Decision bullet records the store, Context lists it among the
   Redis users, and the Trade-offs bullet "The output cache is not covered" is removed. The test
   anchors are `OutputCacheNamespaceTests.cs:41`, `:51`, `:61`; the CHANGELOG fix entry is
   `MMCA.Common/CHANGELOG.md:47`.
2. The Rationale heading "One name, not four defaults" becomes "One name, not one default per
   subsystem", since the output cache follows `Cache:KeyPrefix` and no new MMCA configuration key
   was added for it (an explicit `RedisOutputCacheOptions.InstanceName` set in code is still kept,
   `DependencyInjection.Caching.cs:69`).
3. "Adopting the default renames resources" now also records that the output cache starts cold under
   the new prefix (`MMCA.Common/CHANGELOG.md:47`).
4. Anchors re-verified against current source: `DependencyInjection.Caching.cs:67` -> `:83`, `:88`
   (`DistributedCacheService`, removed in Common v1.277.0; see the Revision (2026-11-04)); `:95-96` -> `:111-112` (`RedisDistributedLock`); `:173` -> `:189`,
   `:195` (`HybridCacheService`); `:76` -> `:92-95` (`MemoryCacheService`);
   `MMCA.Common/CHANGELOG.md:2367-2374` -> `:2410-2417` (the SEC-Common-53 entry).

## Revision (2026-11-04)
Common v1.277.0 (Common PR #668) removed `DistributedCacheService`. The resolver, its precedence and
every covered keyspace are unchanged; the cache keyspace is now written by `HybridCacheService` alone.

1. The Decision's cache bullet names `HybridCacheService` as the namespace's cache consumer
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:192`, `:198`).
   The same namespace also prefixes the prefix-invalidation generation keys, `{namespace}hcg:{prefix}`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CachePrefixGenerations.cs:278`), so two
   applications on one Redis cannot invalidate each other's prefixes.
2. Anchors re-verified against current source: `CacheKeyPrefix.cs:72-87` (`Resolve` at `:82`);
   `DependencyInjection.Caching.cs` `RedisDistributedLock` `:114-115`, `MemoryCacheService` `:94-97`,
   output-cache `PostConfigure` `:69-76` (keep-explicit check `:72`). The 2026-10-28 Revision's anchors
   record that pass as written.

## Revision (2026-11-23)
Re-verified against current source. The resolver, its precedence, sanitization, and the cache, lock,
output-cache, rate-limit, backplane and broker keyspaces behave as recorded. What moved is a second
cache namespace for cross-service keys, the path by which consumers adopt the output-cache store,
and most line anchors.

1. Cross-service cache keys are namespaced separately. `CacheKeyPrefixOptions.CrossServiceKeyPrefix`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs:55`) feeds
   `CacheKeyNamespace.CrossServiceFrom` (`:116-130`): the explicit value, otherwise the sanitized
   `Jwt:Audience`, otherwise `From(IServiceProvider)`. `AddCommonHybridCache` passes it to
   `HybridCacheService`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:204`), which
   qualifies a cross-service key with it and no generation suffix
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs:442-445`). A
   Decision bullet records it, the override paragraph notes that `Cache:KeyPrefix` does not pin these
   keys when an audience is configured (and does pin them when none is), the Decision intro and the
   Rationale's "One name" bullet name the exception, and a Trade-offs bullet records that two
   applications sharing one audience share these keys. The test anchors are
   `CrossServiceCacheKeyTests.cs:25`, `:53`, `:67`, `:79`, `:91`; the CHANGELOG entry is
   `MMCA.Common/CHANGELOG.md:111`.
2. The output-cache store is adopted through the composed service host, not by a direct call:
   `UseRedisOutputCaching = true` in
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:129` and
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:53` makes
   `MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:90-93` call
   `AddRedisOutputCaching`.
3. Anchors re-verified against current source: `ApplicationNamespace.cs` remarks `:14-19` -> `:15-20`
   and `:22-25` -> `:23-26` (rationale `:22-23` -> `:23-24`), `Resolve` `:53` -> `:54`,
   `ConfigurationKey` `:31` -> `:32`, explicit branch `:55-59` -> `:56-60`, host key `:40` -> `:41`,
   host-name branch `:61-65` -> `:62-66`, `Fallback` `:34` -> `:35`, return `:67` -> `:68`, regex
   `:42-43` -> `:43-44`, `Sanitize` `:77-83` -> `:78-84` (merge `:81` -> `:82`), never-empty doc
   `:46-48` -> `:47-49`; `CacheKeyPrefix.cs` `From(IServiceProvider)` `:72-87` -> `:85-100`
   (`Resolve` `:82` -> `:95-97`, explicit-prefix branch `:77-80` -> `:89-93`), `KeyPrefix`
   `:36-41` -> `:35-45`; `DependencyInjection.Caching.cs` `HybridCacheService` `:192`, `:198` ->
   `:194`, `:198-204`, `RedisDistributedLock` `:114-115` -> `:116-117`, `MemoryCacheService`
   `:94-97` -> `:95-98`, output-cache `PostConfigure` `:69-76` -> `:70-77` (keep-explicit check
   `:72` -> `:73`, assignment `:75`, comment `:60-65` -> `:64-69`), the override paragraph's `:71`
   -> `:75` and `:69` -> `:73`; `HybridCacheService.cs:417` -> `:448`;
   `CachePrefixGenerations.cs:278` -> `:281`; `DependencyInjection.cs:140` -> `:141`;
   `RedisCachingExtensions.cs:99` -> `:111`; `WebApplicationBuilderExtensions.RateLimiting.cs`
   `:220-226` -> `:233-239` (`Resolve` `:224` -> `:237`, override `:222-225` -> `:235-238`, key
   `:275` -> `:288`); `DependencyInjection.Notifications.cs` context `:50-55` -> `:53-58`,
   `ChannelPrefix` `:56-58` -> `:59-61`, trade-offs `:56` -> `:59`; ADC Conference `appsettings.json`
   `:38`, `:45`, `:62` -> `:52`, `:59`, `:85`, Engagement and Notification `Namespace`
   `:58`, `:72` -> `:64`, `:76`; `MMCA.Common/CHANGELOG.md:2410-2417` -> `:3347-3354` (SEC-Common-53)
   and `:47` -> `:984` (output cache starts cold). The earlier Revisions' anchors record those passes
   as written.

## Revision (2026-12-06)
Re-verified against current source. The resolver, its precedence and sanitization, and the cache,
lock, cross-service, output-cache, rate-limit and backplane keyspaces behave as recorded. What moved
is the broker keyspace, which changed with the native broker transports (ADR-118), the consumers'
adoption, a Redis counter keyspace the earlier passes did not record, and most line anchors.

1. The broker keyspace is the topic prefix. Every topic is `{namespace}-{event name}`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerNaming.cs:36-42`),
   and queue names are not namespaced: a host's queue is `MessageBus:QueueName`, otherwise its
   kebab-case application name (`BrokerNaming.cs:53`;
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:96`).
   `MessageBus:EndpointPrefix` and `MessageBus:PreserveDefaultEndpointNames` no longer exist in
   MMCA.Common or in any consumer. The Context, the Decision intro, the broker bullet, the override
   paragraph and the first Trade-offs bullet now say so, and the Sanitize bullet names a broker topic
   name rather than a MassTransit queue name (`ApplicationNamespace.cs:78-80`).
2. A broker host must set `Application:Namespace`. `EnsureApplicationNamespaceConfigured` throws at
   registration for any provider other than `InProcess` when it is blank
   (`DependencyInjection.Messaging.cs:89`, `:285-296`; `ApplicationNamespace.cs:28-33`;
   `MMCA.Common/CHANGELOG.md:587`), so the broker no longer reaches the application-name or `app`
   fallback. The Decision intro and the "Never empty" bullet name the exception, the Rationale's
   "safe state" bullet records why the broker trades the zero-configuration default for a startup
   failure, a Trade-offs bullet records the failure, and "The fallback is shared" now applies to the
   backplane alone.
3. Consumer adoption. ADC and Store both share one `Application:Namespace` across their services
   (`adc`; `store`, `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json:50`), which
   their topics require. Only Store's `Cache:KeyPrefix` differs per service
   (`store-sales:`, `store-identity:`, `store-catalog:`), so the Store services keep separate Redis
   keyspaces while sharing topics and the backplane channel; each host pins its queue with
   `MessageBus:QueueName`. The adoption paragraph and the Rationale's cross-service sentence (which
   assumed each service keeps its own namespace) are rewritten accordingly.
4. `CacheKeyPrefixOptionsValidator` refuses a set prefix that does not end in `:`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs:58-86`, registered
   at `DependencyInjection.Caching.cs:50-51`); the cache bullet records it. `AddRedisOutputCaching`
   now adds a Redis client when none is registered and points the store at the shared
   `IConnectionMultiplexer` (`RedisCachingExtensions.cs:112`, `:119-128`); it still sets no
   `InstanceName`. Related now lists ADR-118, and the ADR-021 entry no longer cites an endpoint prefix.
5. The Redis `ICounterStore` is a namespaced keyspace. `AddCaching` passes `CacheKeyNamespace.From`
   to `RedisCounterStore` (`DependencyInjection.Caching.cs:134-149`, `:145`), which keys each
   counter as `{prefix}ctr:{key}` (`RedisCounterStore.cs:39`, `:165`). Context, the Decision intro
   and the cache bullet now name it, and the override paragraph counts five Redis keyspaces pinned by
   `Cache:KeyPrefix`, not four. The cross-service citations of the `CrossServiceFrom` remarks narrow
   to `CacheKeyPrefix.cs:142-143` and `:145`, since the remark at `:144` still says each service's
   `Application:Namespace` differs, which no consumer now does.
6. Anchors re-verified against current source: `ApplicationNamespace.cs` `Resolve` `:54` -> `:60`,
   `ConfigurationKey` `:32` -> `:38`, explicit branch `:56-60` -> `:62-66`, host key `:41` -> `:47`,
   host-name branch `:62-66` -> `:68-72`, `Fallback` `:35` -> `:41`, return `:68` -> `:74`, regex
   `:43-44` -> `:49-50`, `Sanitize` `:78-84` -> `:84-90` (merge `:82` -> `:88`), never-empty doc
   `:47-49` -> `:52-56`; `CacheKeyPrefix.cs` `From(IServiceProvider)` `:85-100` -> `:116-131`
   (`Resolve` `:95-97` -> `:126-128`, explicit branch `:89-93` -> `:120-124`), `CrossServiceFrom`
   `:116-130` -> `:147-161` (audience fallback `:126-129`, `:127-128` -> `:157-160`, remarks
   `:110-115` -> `:141-146`); `DependencyInjection.Caching.cs` `HybridCacheService` `:194`,
   `:198-204` -> `:232`, `:236-242` (cross-service `:204` -> `:242`), `RedisDistributedLock`
   `:116-117` -> `:125-126`, `MemoryCacheService` `:95-98` -> `:100-104`, output-cache
   `PostConfigure` `:70-77` -> `:75-82` (keep-explicit `:73` -> `:78`, assignment `:75` -> `:80`,
   comment `:64-69` -> `:69-74`); `HybridCacheService.cs:448` -> `:401`, `:442-445` -> `:395-398`;
   `CachePrefixGenerations.cs:281` -> `:284`; `DependencyInjection.cs:141` -> `:147`;
   `RedisCachingExtensions.cs:111`, `:113-123` -> `:112`, `:119-128`;
   `ServiceHostBuilderExtensions.cs:90-93` -> `:92-95`; ADC Conference `Program.cs:129` -> `:135`,
   Store Catalog `Program.cs:53` -> `:54`; `WebApplicationBuilderExtensions.RateLimiting.cs`
   `:233-239` -> `:221-227` (`Resolve` `:237` -> `:225`, override `:235-238` -> `:223-226`, key
   `:288` -> `:309`); `DependencyInjection.Notifications.cs` context `:53-58` -> `:74-79`,
   `ChannelPrefix` `:59-61` -> `:80-82`, trade-offs `:59` -> `:80`;
   `DependencyInjection.Messaging.cs` context `:90-93` -> `:86-88`, trade-offs `:101` -> `:90`; ADC
   Conference `appsettings.json` `:52`, `:59` -> `:49`, `:56`, audience `:161` -> `:153`, Identity
   `:46` -> `:45`, `:52`, Engagement `:64` -> `:72`, `:79`, Notification `:76` -> `:75`, `:82`; Store
   Catalog audience `appsettings.json:84` -> `:86`; `MMCA.Common/CHANGELOG.md:3347-3354` ->
   `:3959-3966` (SEC-Common-53), `:984` -> `:1596` (output cache starts cold). The earlier Revisions'
   anchors record those passes as written.

## Revision (2026-12-08)
Re-verified against current source. The resolver, its precedence and sanitization, and every
covered keyspace behave as recorded in the Revision (2026-12-06). Only line anchors moved.

1. Anchors re-verified against current source:
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:147` -> `:153`
   (`AddInfrastructure` calls `AddCaching`); `MMCA.Common/CHANGELOG.md:3959-3966` -> `:4028-4035`
   (SEC-Common-53), `:1596` -> `:1665` (output cache starts cold), `:581` -> `:650` (broker entity
   names from `BrokerNaming`, drain or republish on cutover), `:587` -> `:656` (a broker host without
   `Application:Namespace` throws at registration). The earlier Revisions' anchors record those passes
   as written.

## Revision (2026-12-18)
Re-verified against current source. The resolver, its precedence and sanitization, and every
covered keyspace behave as recorded in the Revision (2026-12-06). Only line anchors moved.

1. Anchors re-verified against current source:
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs` context
   `:86-88` -> `:89-91`, the `EnsureApplicationNamespaceConfigured` call `:89` -> `:92` and its
   definition `:285-296` -> `:304-315`, the `Resolve` call `:90` -> `:93`, `BrokerTopology`
   `:94-97` -> `:97-100`, the queue name `:96` -> `:99`;
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`
   `RateLimitKeyNamespace` `:221-227` -> `:180-186` (`Resolve` `:225` -> `:184`, override
   `:223-226` -> `:182-185`), counter key `:309` -> `:268`; `MMCA.Common/CHANGELOG.md:4028-4035` ->
   `:4136-4143` (SEC-Common-53), `:1665` -> `:1773` (output cache starts cold), `:650` -> `:758`
   (broker entity names from `BrokerNaming`, drain or republish on cutover), `:656` -> `:764` (a
   broker host without `Application:Namespace` throws at registration). The earlier Revisions'
   anchors record those passes as written.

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
