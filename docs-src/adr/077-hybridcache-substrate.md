# ADR-077: HybridCache as an Opt-In `ICacheService` Substrate (Amends ADR-026)

## Status
Accepted (2026-08-13). **Amends [ADR-026](026-caching-strategy.md)**: Tier 1's substrate gains a third
implementation beside `MemoryCacheService` and `DistributedCacheService`. It is opt-in through
`AddCommonHybridCache(...)`; with no call the default path is byte-identical to today, so the release is
non-breaking. Revised 2026-10-01 (single-use records read through an L1-bypassing `GetFromSharedStoreAsync`, and consumers opt in through a Redis-guarded wrapper; see Revision below). Revised 2026-10-06: the ADR-029 registration counter also reads through `GetFromSharedStoreAsync`, so the member is no longer single-use-only. Revised 2026-10-07: the login-lockout flag and the soft-deleted-user marker also read through `GetFromSharedStoreAsync` (seven callers), and the source anchors are refreshed after the v1.233.0 release. Revised 2026-10-21: the `HybridCacheService` `TryGetAsync` override (presence probe flags and thrown miss sentinel) is now recorded, and the source anchors are refreshed against current source. Revised 2026-10-26: anchors refreshed after the Common releases since 2026-10-21 shifted `ICacheService`, `HybridCacheService`, three caller files and two consumer `Program.cs` files. Revised 2026-10-28: anchors refreshed after v1.262.0 shifted `DependencyInjection.Caching.cs`. Revised 2026-11-04 (Common v1.277.0): `HybridCacheService` is the only shared-store substrate (`DistributedCacheService` and `RedisPrefixScanner` are removed, so every `DistributedCacheService` named in this record is the removed type), prefix invalidation is a generation-token write instead of a SCAN, and `HybridCache.RemoveByTagAsync` is rejected on evidence; see Revision (2026-11-04). Revised 2026-11-23: `GetFromSharedStoreAsync` has eleven call sites (passkey challenge, sign-in link, lockout expiry and view-as-ended marker added), cross-service `xsvc:` keys carry no generation token and the constructor takes a sixth optional cross-service namespace, the soft-deleted-user marker now means "deleted or locked", consumers opt in through `AddMmcaServiceHost` rather than calling the wrapper themselves, and the "byte-identical" claim above holds only for a memory-only host; see Revision (2026-11-23). Revised 2026-12-06: counters moved off `ICacheService` to the atomic `ICounterStore` in v1.325.0 (so `IncrementAsync` and its L1 bypass are gone from this record), `GetOrCreateAsync`, `TryGetAsync` and `GetFromSharedStoreAsync` are abstract members rather than default interface members, `AddCommonHybridCache` throws unless a shared distributed cache is registered before it, the registration-limit read leaves the `GetFromSharedStoreAsync` call sites (the soft-deleted marker read-back joins them), and every anchor is refreshed; see Revision (2026-12-06). Revised 2026-12-08: anchors refreshed after later Common releases moved the v1.325.0 `CHANGELOG.md` breaking note. Revised 2026-12-18: `GetFromSharedStoreAsync` has twelve call sites (the sign-in link service's non-consuming `HasOutstandingAsync` check added), the lockout flag it reads is no longer the only lockout evidence (an `ICounterStore` marker counts too), the `net11.0` pin of `Microsoft.Extensions.Caching.Hybrid` is 11.1.0, the query decorator reads value-type results through `TryGetAsync`, and the moved anchors are refreshed; see Revision (2026-12-18). Revised 2027-01-01: the two-level cache reads its L2 through an outage guard (`OutageAwareDistributedCache`), so a disconnected Redis answers reads as misses without a wait or a log entry per read; the view-as-ended marker is read through `ICrossServiceKeyProbe`, which reports an unreadable store, instead of `GetFromSharedStoreAsync`; that member keeps twelve call sites with the waiting external sign-in added; and the `HybridCacheService` constructor takes an optional `TimeProvider`; see Revision (2027-01-01).

**Scope note (2026-08-18).** This record is Tier 1 only: the Status and Context sections above scope it to
ADR-026's Tier 1 substrate, and the Related entry for ADR-040 leaves the Tier 2 output-cache edge untouched.
The cross-service output-cache eviction shipped on 2026-08-18
(`OutputCacheEvictionRequested` plus a per-tag handler on the `MMCA.Common.OutputCache` meter) is a
**Tier 2** change and is recorded in [ADR-026](026-caching-strategy.md)'s Revision (2026-08-18). It
touches neither the `hc:` keyspace, the L1/L2 split, nor anything else decided here: the hybrid
substrate and the output-cache edge remain separate invalidation models.

**Revised (2026-08-31).** `HybridCacheService` takes a fifth optional constructor parameter,
`IOptions<CacheSettings>? cacheSettings`, which the opt-in registration supplies: the service reads its
default and local-cache durations from the bound `Cache` section instead of from hardcoded constants. The
decision is unchanged (disjoint keyspace, opt-in registration, L1 bypass on the counter path); only the
recorded constructor shape and the source anchors are.

## Context
[ADR-026](026-caching-strategy.md) settled Tier 1 as one abstraction (`ICacheService`) over two
implementations chosen at startup: in-process memory when no real `IDistributedCache` is present, Redis
otherwise. That swap is still right, but in the deployed shape a scaled-out service pays a network hop and
a JSON deserialize for **every** cache read, including reads of small, hot, rarely changing values that
every replica wants. `Microsoft.Extensions.Caching.Hybrid` shipped a two-level cache (an in-process L1 in
front of the distributed L2) that removes exactly that cost.

Adopting it is not a drop-in replacement, because ADR-026 also records a production failure that
constrains the design: a storage-format mismatch. `INCR` writes a Redis string while
`StackExchangeRedisCache` stores every entry as a Redis hash, so an `INCR`-written counter in the cache
keyspace answered `WRONGTYPE` on the next read and surfaced as a 500 on the endpoint that owned the
counter. A second cache implementation writing a different payload shape into the same keys is the same
failure with a different author, and a rolling deploy guarantees both writers are live at once. Counters
no longer live in the cache at all: since v1.325.0 they sit behind `ICounterStore`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/ICounterStore.cs`, `IncrementAsync`), whose Redis store increments plain strings atomically with `INCRBY` under its own `ctr:`
keyspace (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/RedisCounterStore.cs`), and
`ICacheService` says so (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/ICacheService.cs`).
That move applies the same rule this record makes: one format per keyspace.

Two further constraints came out of the code rather than the record: the caching decorators of
[ADR-014](014-cqrs-decorator-pipeline.md) cache only **successful** `Result`s, and the
[ADR-029](029-authentication-brute-force-protection.md) login-lockout flag is a value one replica sets
or clears and every other replica must see. Neither survives a naive port onto `HybridCache`'s
get-or-create and local cache.

## Decision
Ship `HybridCacheService` as a third `ICacheService` implementation, opt-in per host, under a disjoint
keyspace.

### Two serialization formats never share one keyspace
This is the structural rule the design is built around, and everything else follows from it. The
`WRONGTYPE` failure ADR-026 records is a class of bug, not an incident: whenever two writers with different
payload shapes address one key, one of them eventually reads what the other wrote. `HybridCacheService`
therefore writes under `{prefix}hc:{key}`, disjoint from the keyspace the since-removed
`DistributedCacheService` used, so an old-format and a new-format entry could never cross-read, including
during a rolling deploy where both versions served traffic against one Redis. With that type gone the rule
still holds against a host's own `IDistributedCache` use and the `hcg:` generation keys
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`).

The alternative considered was a payload discriminator: one keyspace, with each reader detecting and
skipping a foreign shape. It lost because it makes the failure unlikely rather than impossible, and because
the detection code is exercised only during the migration window it was written for. A disjoint keyspace
needs no detection: a reader that cannot see the other format cannot mis-read it. The cost of the split is
that a key belongs to exactly one substrate: entries another `ICacheService` implementation wrote are
invisible here and age out on their own TTL (the 30-second ADR-026 default for decorator entries, longer
only where a caller asked for longer, and 24 hours for the idempotency records of
[ADR-017](017-request-idempotency.md)). A host that changes substrate therefore starts cold, which is a
cost rather than a correctness problem. Prefix invalidation follows the same rule: its generation tokens
fold only into `hc:` keys (`HybridCacheService.cs`, the suffix), so what this
substrate writes is exactly what an invalidation stops addressing. The one exception is a cross-service
key (one starting `xsvc:`, `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/CrossServiceCacheKeys.cs`):
it is qualified with the cross-service namespace instead of the host's own and carries no generation token
(`HybridCacheService.cs`, `CrossServiceCacheKeys.cs`). That namespace is
`Cache:CrossServiceKeyPrefix` when set, otherwise the token audience (`Jwt:Audience`),
and otherwise the host's own namespace after all
(`CacheKeyNamespace.CrossServiceFrom` at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs`, the fallback), so it is deployment-wide only when one of the first two is configured. Given that, one service
writes it, every service reads it, and a prefix wipe in any one service cannot hide it from the others.

### `ICacheService` carries `GetOrCreateAsync`
`ICacheService`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/ICacheService.cs`, `GetAsync`, `SetAsync`, `RemoveAsync`, `RemoveByPrefixAsync`) carries
`GetOrCreateAsync<T>(key, factory, expiration?, cancellationToken)` beside `TryGetAsync` and `GetFromSharedStoreAsync`. All three are **abstract** members: they began as default
interface members, and v1.325.0 removed the bodies, a breaking change for any hand-written
`ICacheService` such as a test double (`MMCA.Common/CHANGELOG.md`). Each shipped store implements
them. `MemoryCacheService` does a presence check through `TryGetAsync`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/MemoryCacheService.cs`), so a cached
`default(T)` counts as a hit, then takes the key's stripe from its own `KeyedSemaphoreStripe`
field (the `QueryCacheKeyLocks` pattern), double-checks with `TryGetAsync`, calls the
factory and sets; its `GetFromSharedStoreAsync` is `GetAsync`, since it has no local tier to bypass. Every backing store therefore gets the process-local stampede protection the query
decorator already has, and `HybridCacheService` implements the member with its native two-level
primitive (`HybridCacheService.cs`).

### `HybridCacheService`
A new `internal sealed partial class HybridCacheService : ICacheService`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`) implements the
interface over `HybridCache`. It takes its dependencies through a constructor,
`(HybridCache hybrid, ILogger<HybridCacheService> logger, IConnectionMultiplexer? connectionMultiplexer = null, CacheKeyNamespace? keyNamespace = null, IOptions<CacheSettings>? cacheSettings = null, CacheKeyNamespace? crossServiceNamespace = null, TimeProvider? timeProvider = null)`, the last five optional so a directly constructed instance (a test) needs only the cache and
a logger: the multiplexer only carries the prefix-invalidation generation tokens (without it they stay
in the process), the cross-service namespace falls back to `keyNamespace`, the
settings fall back to `new CacheSettings()` for the TTL policy, and the time provider is the clock of the
outage circuit those tokens go through (the system clock when omitted). The registration passes all five
explicitly rather than leaving them to the container, the settings and
`CacheKeyNamespace.CrossServiceFrom(sp)` included (`DependencyInjection.Caching.cs`), so a
registered service reads its durations from the bound `Cache` section rather than from the defaults. It is
`partial` for the `LoggerMessage` source generator, not because the type is split across
hand-written files.

- **`GetAsync` is a read that never writes.** It calls `HybridCache.GetOrCreateAsync` with
  `HybridCacheEntryFlags.DisableUnderlyingData` (a shipped 9.0 GA API), which suppresses the factory and
  writes nothing on a miss. This is the call that earns the feature: an L2 hit is promoted into the calling
  replica's L1, so the next read of that key costs no hop. The call is wrapped fail-soft: a fault that
  reaches the service, such as an entry this build can no longer deserialize, logs a warning,
  self-heal-deletes the key, and returns the default. A failing L2 read is caught below that, by the
  library itself, and is a miss (`OutageAwareDistributedCache.cs`, the class remark).
- **`SetAsync` maps expiration to both levels**, with `LocalCacheExpiration` set to
  `min(local ceiling, expiration)` (in `WriteOptions`), the local ceiling being
  `Cache:LocalCacheDuration` (`CacheSettings.cs`) when set and otherwise the 30-second
  `LocalCacheDefault` (`HybridCacheService.cs`), read at `HybridCacheService.cs`. A shorter caller TTL applies at both levels; a longer one still leaves the L1 copy bounded at
  the local ceiling.
- **No counters.** The class keeps no counter state and has no increment member: counters live in
  `ICounterStore`, whose Redis store increments atomically (`HybridCacheService.cs`). A counter is
  therefore never served from a replica's L1 copy, which on the ADR-029 brute-force path would mean a
  lockout that never triggers, and needs no L1 bypass of its own here. The counter store still counts per
  replica in two cases: with no `IConnectionMultiplexer` the process-local store is registered
  (`ICounterStore.cs`), and while Redis faults the Redis store serves each call from a
  process-local `InMemoryCounterStore` until Redis answers again (`RedisCounterStore.cs`, the
  fallback calls).
- **`TryGetAsync` reports presence from whether the factory ran.** `HybridCache` has no
  presence-reporting read, so the override calls `GetOrCreateAsync` with a factory that
  throws a tagged `KeyNotFoundException` (built, caught as "not found")
  and a third flag set, `PresenceProbeOptions` (`DisableDistributedCacheWrite`), used by no other call so a probe
  is never joined with a real get-or-create on the same key. A hit, L1 or L2 promoted into L1, never runs
  the factory, so a cached `default(T)` is still found; faults are fail-soft like `GetAsync`.
- **`GetFromSharedStoreAsync` reads from L2 alone.** The override uses
  `SharedStoreReadOptions`, the read-only flag plus `DisableLocalCacheRead | DisableLocalCacheWrite`,
  so a record another replica already consumed (or a value another replica changed) is a miss or the shared
  value here rather than a stale local copy. It has twelve call sites in `MMCA.Common/Source`. Seven
  single-use records read through it: the OAuth exchange code
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`), the
  password-reset token (`PasswordResetTokenService.cs`), the email-confirmation token
  (`EmailConfirmationTokenService.cs`), the two-factor time step
  (`Auth/TwoFactor/TwoFactorAuthenticator.cs`), the passkey challenge
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Passkeys/PasskeyChallenges.cs`), the
  external sign-in waiting for its second-factor code
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/WaitingExternalSignIns.cs`,
  `RedeemAsync`: one right code spends it, while a wrong code is counted on the record until the limit
  removes it) and the sign-in link token (`Auth/SignInLinks/SignInLinkTokenService.cs`, read a second time by
  `HasOutstandingAsync`, which reports whether a link is still outstanding without consuming it).
  Cross-replica flags read through it as well,
  because the replica that reads them may not be the one that cleared or set them: the ADR-029 login-lockout
  flag and its expiry
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.Lockout.cs`), which a reset clears only from the resetting replica's L1 (the flag is not the only lockout
  evidence: the check also honors an `ICounterStore` marker, so during a Redis outage a replica
  still applies the lockouts it records itself, while one written to Redis before the fault does not carry
  over, see [ADR-029](029-authentication-brute-force-protection.md)); and the
  soft-deleted-user marker
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/SoftDeletedUserMiddleware.cs`). That
  marker means "deleted or locked": an erasure, an administrator's lock or a machine-client revocation
  writes it and an unlock clears it (`SoftDeletedUserMiddleware.cs`), and on the Identity host the
  middleware also writes it when its validator finds the user deleted. It is a cross-service
  key that the Identity service writes and every service reads
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/SoftDeletedUserCache.cs`), and the write
  itself is confirmed by reading it back through this member, retried once, because a two-level cache
  does not report a failed shared-store write (`SoftDeletedUserCache.cs`, the read-back). The ADR-029 per-IP registration count no longer reads through the cache: it is an
  `ICounterStore` read (`LoginProtectionService.cs`).
- **The view-as-ended marker is read through `ICrossServiceKeyProbe`, not through this service.** The
  grant-store host writes the marker, a cross-service key, through `ICacheService.SetAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ViewAsEndedMarker.cs`), and every other
  service asks the probe whether it exists
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ViewAsGuardMiddleware.cs`,
  `IsGrantLiveWithoutTheStoreAsync`). `GetFromSharedStoreAsync` cannot serve that check, because it
  answers an unreadable store as a miss and the marker is the only evidence that a view was ended.
  `CrossServiceKeyProbe.ExistsAsync`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CrossServiceKeyProbe.cs`) reads the
  host's registered `IDistributedCache` directly at the key's `hc:` address, past `HybridCache` and the
  outage guard, and throws when the store cannot be read, so the guard refuses the session. It accepts
  only cross-service keys, checks presence and never deserializes the payload, and on a host with no
  shared distributed cache asks `ICacheService.TryGetAsync` instead. `AddCaching` registers it, whether
  or not the host opts in to this substrate.
- **`RemoveByPrefixAsync` replaces one generation token** (revised 2026-11-04; the original SCAN through a
  shared `RedisPrefixScanner` is removed). Every `:` boundary of a key other than a cross-service `xsvc:`
  key (the empty root, then each prefix ending at `:`) carries a token, and the tokens in force are folded
  into the stored key
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`, boundaries at
  `CachePrefixGenerations.cs`), so `A:B:C` carries the tokens of `""`, `A:` and `A:B:`. A cross-service
  key carries none (`HybridCacheService.cs`), so no prefix invalidation reaches it: it is removed
  by its exact key.
  `RemoveByPrefixAsync` checks the boundary contract (`HybridCacheService.cs`, `CachePrefixContract.cs`) and writes one fresh random token under `{namespace}hcg:{prefix}`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CachePrefixGenerations.cs`, the
  token drawn from 8 random bytes, the write, the key). Every
  entry written under the old token stops being addressed and
  expires on its own TTL; nothing is scanned or deleted, so the cost is one Redis write whatever the size
  of the keyspace. The invalidating process adopts its token at once, before the write;
  another replica sees it within one local cache duration plus one refresh round trip.

### The caching decorators keep their own stampede logic
`CachingQueryDecorator` deliberately does **not** route through `GetOrCreateAsync`. It caches only
successful `Result`s, and `HybridCache.GetOrCreateAsync` cannot express "store this outcome but not that
one" without also caching failures, which would turn a transient handler failure into a cached one for the
entry's lifetime. Switching buys nothing anyway: HybridCache's stampede protection is process-local,
exactly like the stripe the decorator holds. The decorators keep their read/execute/write sequence and get
the L1 benefit for free, because their reads go through `GetAsync`, or through `TryGetAsync` for a
value-type result, whose `GetAsync` miss would look like a hit
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/CachingQueryDecorator.cs`);
both promote an L2 hit into L1 (`HybridCacheService.cs`).

### Registration is one opt-in call
`AddCommonHybridCache(Action<HybridCacheOptions>? configure = null)`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`) first checks
that a shared distributed cache is already registered: with no
`IDistributedCache` registration, or only the in-memory `MemoryDistributedCache`, it throws naming the
missing Redis configuration, because without a real L2 the shared-store path would always miss. It must therefore run after `AddRedisCaching()`. It then calls a bare `AddHybridCache()`, registers the guarded L2
described below, and sets the defaults through
`AddOptions<HybridCacheOptions>().Configure<IOptions<CacheSettings>>` from the bound `Cache`
section (`Expiration` from `DefaultDuration`, `LocalCacheExpiration` from `LocalCacheDuration` or the
30-second `LocalCacheDefault`, and `DistributedCacheServiceKey` pointing at the guarded L2), running the host's `configure` hook last, then `RemoveAll<ICacheService>()` and an `AddSingleton<ICacheService>` **factory**, not the two-generic-argument
`AddSingleton<ICacheService, HybridCacheService>` form: the lambda resolves the logger (falling back to
`NullLogger` when none is registered), the optional `IConnectionMultiplexer`, the `CacheKeyNamespace`, the
`IOptions<CacheSettings>`, the cross-service namespace (`CacheKeyNamespace.CrossServiceFrom(sp)`) and the
optional `TimeProvider` itself and hands them to the constructor, rather than leaving the optional parameters to the
container. Remove-then-add makes the call order-independent against `AddInfrastructure`, whose
`AddCaching` registers its substrate with `TryAddSingleton`: the opt-in wins either way.

### The L2 sits behind an outage guard
`HybridCache` does not read the host's `IDistributedCache` directly. `AddCommonHybridCache` registers a
keyed one (`OutageAwareDistributedCache.ServiceKey`) that wraps the registered cache when the host has an
`IConnectionMultiplexer` and is the registered cache itself otherwise. Because it is keyed, every other
consumer of `IDistributedCache` keeps the store as the host registered it. The wrapper
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Redis/OutageAwareDistributedCache.cs`) sends each
command through `RedisOutageGuard`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Redis/RedisOutageGuard.cs`), and the generation
tokens go through the same guard (`CachePrefixGenerations.cs`). The guard uses the connection's
`RedisOutageCircuit` (`MMCA.Common/Source/Build/Redis/RedisOutageCircuit.cs`), which the counter store
and the distributed lock share:

- **A command sent through the guard is held back only while the circuit is open and the client reports it
  is not connected.** A connection fault or a timeout opens the circuit for `OpenDuration` (10 seconds),
  after which one caller probes. So an outage costs one client timeout per window instead of one per
  command, and a single slow command on a live connection holds back no cache, generation-token or lock
  command.
- **Counter increments and reads fall back whenever the circuit is open, connected or not.**
  `RedisCounterStore` asks the circuit directly in `IncrementAsync` and `GetAsync`, so one timed-out cache
  command is enough to make this replica count in process until the circuit closes or its window passes.
  `ResetAsync` is still sent while the client is connected.
- **A held-back read is a miss.** The library's own `__MSFT_HCT__` reads are the exception and are always
  sent, because it takes a failed one as "everything was invalidated now" for the life of the process.
- **A held-back write or removal throws a `RedisConnectionException`.** `RemoveAsync` passes it on, so the
  caller learns that the record was not removed from Redis. `RemoveByPrefixAsync` passes it on too, but
  this process has already adopted the new generation token, so the invalidation applies here and only the
  other replicas miss it. `SetAsync` makes no such promise: whether a failed L2 write surfaces is the
  library's choice, which is why the soft-deleted-user marker is confirmed by a read-back.

### Tags are rejected on evidence
`HybridCache.RemoveByTagAsync` was first deferred (adopting tags means every cache-writing call site
declares its tags, a public-contract sweep across three repos) and is rejected as of 2026-11-04: it does
not invalidate across replicas. In Microsoft.Extensions.Caching.Hybrid 10.11.0 a tag invalidation stores a
timestamp under `__MSFT_HCT__{tag}` in L2, but each process reads that timestamp once, the first time it
meets the tag, and never refreshes it, so another replica that has already seen the tag keeps accepting the
L2 payload after its L1 copy expires
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CachePrefixGenerations.cs`). That was
observed in 10.11.0 and is not recorded as re-checked against the pinned versions, 10.11.1 on `net10.0`
and 11.1.0 on `net11.0` (`MMCA.Common/Directory.Packages.props`). The
generation token is the replacement. The Redis-tier test `HybridCacheCrossInstanceInvalidationTests`
builds two independent cache instances over one Testcontainers Redis
(`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Redis.Tests/HybridCacheCrossInstanceInvalidationTests.cs`)
and pins the cross-replica property the token provides.

### Packaging and adoption
`Microsoft.Extensions.Caching.Hybrid` is pinned in `Directory.Packages.props` and referenced by
`MMCA.Common.Infrastructure`, with lock files regenerated across the solution **and** the out-of-slnx Redis
tests project ([ADR-038](038-supply-chain-provenance.md)). Consumers opt in through the guarded wrapper
`AddCommonHybridCacheWhenRedisConfigured(configuration)` (`DependencyInjection.Caching.cs`), which
calls `AddCommonHybridCache` only when the connection string named by `connectionName` (default `redis`) is set. No consumer calls it directly: `AddMmcaServiceHost` calls `AddRedisCaching` and
then the wrapper on every service host
(`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`), which
is also the order the registration check requires, so
ADC's four service hosts (for example `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`)
and Store's three (for example `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`) opt
in through that one call. MMCA.Helpdesk uses neither the service host nor the wrapper (no Redis, so it
stays on the memory substrate). Since v1.277.0 the call is required of any host with a distributed cache:
without it `ICacheService` fails to resolve, naming the call (`DependencyInjection.Caching.cs`, the
throw).

## Rationale
- **The disjoint keyspace is the decision; everything else is implementation.** Rather than trusting a
  second implementation to write a shape compatible with the first, this record removes the possibility of
  the two shapes meeting. A cache key belongs to exactly one writer's format.
- **Each store implements `GetOrCreateAsync` itself.** The member entered as a default interface member
  so the first release broke no implementer; since v1.325.0 it is abstract, like `TryGetAsync` and
  `GetFromSharedStoreAsync`, so every store states its own presence and stampede behavior and a test
  double has to implement all three (`MMCA.Common/CHANGELOG.md`).
- **`DisableUnderlyingData` makes `GetAsync` honest.** Without it, mapping `GetAsync` onto a get-or-create
  API would need a factory that fabricates a value, or would write on a read. The flag turns get-or-create
  into a pure read while keeping the L1 promotion that is the point of adopting HybridCache.
- **Counters are excluded rather than tuned.** A short `LocalCacheExpiration` would have made the
  counters "mostly right", the wrong property for the control that decides whether an account is locked.
  They first stayed in this cache with L1 bypassed on both legs; since v1.325.0 they live outside it
  entirely, in the atomic `ICounterStore` (`ICounterStore.cs`), so no counter read or write passes
  through `HybridCacheService`. The cross-replica flags that remain here bypass L1 for the same reason,
  through `GetFromSharedStoreAsync` or, for the view-as-ended marker, `ICrossServiceKeyProbe`.
- **Fail-soft matches the existing substrate's posture.** ADR-026 already treats prefix invalidation as
  best-effort with a TTL backstop; a faulting read returning a miss is the same trade.
- **Opt-in kept the original release non-breaking and keeps the monolith cheap.** A host with no Redis
  gains nothing from a two-level cache over an in-process one, so automatic adoption would add a dependency
  and a second cache layer to hosts that cannot benefit. The non-breaking property held for the first
  release only: since v1.277.0 a host with a distributed cache must make the call
  (`DependencyInjection.Caching.cs`), and v1.325.0 broke hand-written `ICacheService`
  implementations (`MMCA.Common/CHANGELOG.md`).
- **A generation token makes invalidation constant-cost and convergent.** The removed SCAN walked every
  Redis primary on each invalidation, and a caching command invalidates twice (immediately and once more
  after a delay). A token write costs the same whatever the keyspace, and a random token rather than an
  `INCR` counter needs no atomicity: whichever concurrent write lands last wins and both invalidated
  (`CachePrefixGenerations.cs`).

## Trade-offs
- **Invalidation does not reach other replicas' L1 immediately.** A remove evicts the L2 entry and the
  calling replica's L1; every other replica keeps its copy for up to `LocalCacheExpiration` (30 seconds).
  The command decorator's delayed 5-second re-invalidation already tolerates a comparable race, but this is
  a second and longer staleness window that did not exist before. A prefix invalidation is bounded the
  same way: another replica adopts the new token within one local duration plus one refresh round trip
  (`CachePrefixGenerations.cs`).
- **Single-use records stay out of that window only when read through `GetFromSharedStoreAsync`.** The
  framework's own single-use reads (OAuth exchange code, password reset, email confirmation, two-factor time
  step, passkey challenge, waiting external sign-in, sign-in link) bypass L1, so their replay exposure is
  bounded by the record's removal; the login-lockout flag and its expiry and the soft-deleted-user
  marker (including its write read-back) take the same path, and the view-as-ended marker bypasses L1
  through `ICrossServiceKeyProbe`. A caller that reads a
  replay-guard value through plain `GetAsync` can still be served a stale local copy for up to
  `LocalCacheExpiration`.
- **`AddCommonHybridCache` overwrites a host's own `ICacheService`.** `RemoveAll<ICacheService>()` is what
  makes the call order-independent, and it is also indiscriminate: a host that registered a custom
  implementation loses it silently. Deliberate, and a sharp edge for anyone who had one.
- **A key belongs to exactly one substrate, so changing substrate costs a cold cache.** Entries another
  `ICacheService` implementation wrote are invisible here, and neither a read nor a prefix eviction reaches
  them: they age out on their own TTL, and until they do Redis holds both keyspaces at once.
- **Fail-soft turns a broken cache into database load, quietly.** The endpoint
  keeps answering while the database absorbs the traffic the cache used to, and the log volume does not
  show how much: a read held back during an outage is a miss with no entry of its own
  (`OutageAwareDistributedCache.cs`), and a failed generation-token read logs one warning and is not
  retried for one local cache duration (`CachePrefixGenerations.cs`). A flag read through
  `GetFromSharedStoreAsync` during that time reads as absent.
- **The counters get none of the benefit.** They live in `ICounterStore`, outside this substrate, so
  ADR-029's hot path pays one Redis round trip per increment: correct, and outside the L1 win entirely.
  During a Redis outage that path counts per replica instead (`RedisCounterStore.cs`), so a limit
  keeps applying but each replica enforces it only on what it saw itself.
- **A wider public contract.** `GetOrCreateAsync` is an abstract member every `ICacheService` implements
  (a breaking change for hand-written implementations in v1.325.0), and it caches unconditionally
  (failures included, unlike the decorators), so a caller who assumes decorator semantics can misuse it.
- **The registration order is enforced.** `AddCommonHybridCache` throws when no shared distributed cache
  is registered before it (`DependencyInjection.Caching.cs`), so a host that calls it directly
  has to call `AddRedisCaching()` first; the guarded wrapper and `AddMmcaServiceHost` already do.
- **Generation tokens trade the SCAN for orphans and a baseline window.** Invalidated entries are not
  deleted: they occupy Redis until their own TTL. A generation key carries no TTL, so if one is lost
  (eviction, or a failover or restart without persistence) its prefix reads as the empty baseline again and
  the entries written before that prefix's first invalidation are addressed until their TTL
  (`CachePrefixGenerations.cs`); keep generation keys out of eviction where that matters. During a
  partial Redis outage (L2 reads succeed, token reads fail) a cold replica can address a prefix's
  pre-invalidation entries until their TTL, the cost of the baseline fallback that keeps the lockout flag,
  the idempotency records and the single-use records in the shared keyspace; the counters are not part
  of it, since they live in the counter store outside this keyspace.

## Revision (2026-10-01)
Two decisions joined the record. First, `ICacheService` gained `GetFromSharedStoreAsync`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/ICacheService.cs`), which `HybridCacheService`
overrides (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`) with
`SharedStoreReadOptions`, bypassing L1 on both legs exactly as the counter path does, and the framework's
single-use records read through it (`OAuthControllerBase.cs`, `PasswordResetTokenService.cs`,
`EmailConfirmationTokenService.cs`, `TwoFactorAuthenticator.cs`). The former trade-off that OAuth state and
nonce records inherit the L1 staleness window no longer describes the code; no `ICacheService`-held OAuth
state or nonce record exists in Common (the UI's per-attempt OAuth flow state sits in the device-local
`ILocalCacheStore`,
`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/OAuth/OAuthFlowStateStore.cs`, which has no L1
window). Second, consumers opt in through `AddCommonHybridCacheWhenRedisConfigured`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`), so a host without the
`redis` connection string keeps its existing substrate. Also corrected: the default `GetOrCreateAsync` checks
presence through `TryGetAsync` (`ICacheService.cs`), the L1 ceiling is `Cache:LocalCacheDuration` with a
30-second fallback (`HybridCacheService.cs`) rather than `CacheOptions.DefaultDuration`, and
`AddCommonHybridCache` sets its defaults through the options pipeline (`DependencyInjection.Caching.cs`). The
registration now lives in `DependencyInjection.Caching.cs`. The disjoint keyspace, opt-in registration and
counter-path L1 bypass are unchanged.

## Revision (2026-10-06)
- `GetFromSharedStoreAsync` gained a fifth caller that is a counter, not a single-use record:
  `LoginProtectionService.CheckRegistrationRateLimitAsync` reads the ADR-029 per-IP registration count
  through it (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs`).
  The Decision, Rationale and Trade-offs entries now say so; the counter path's L1 bypass therefore covers
  this read as well as `IncrementAsync`.
- The OAuth exchange-code read moved to `OAuthControllerBase.cs`.
- The consumer examples are now `MMCA.ADC.Conference.Service/Program.cs` and
  `MMCA.Store.Catalog.Service/Program.cs` (four ADC hosts and three Store hosts, unchanged).

## Revision (2026-10-07)
Re-verified against current source. The disjoint `hc:` keyspace, opt-in registration through the Redis-guarded
wrapper, the counter-path L1 bypass, the constructor shape and the consumer adoption (four ADC hosts, three
Store hosts, none in MMCA.Helpdesk) are unchanged. What moved is the `GetFromSharedStoreAsync` caller list,
which v1.233.0 (Common #520) extended.
1. `GetFromSharedStoreAsync` now has seven callers in Common: v1.233.0 (#520) moved two cross-replica flag
   reads from `GetAsync` onto it, joining the four single-use records and the registration counter:
   `LoginProtectionService.CheckLockoutAsync` reads the ADR-029 lockout flag
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs`), and
   `SoftDeletedUserMiddleware` reads the soft-deleted-user marker
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/SoftDeletedUserMiddleware.cs`). The
   Decision and Trade-offs entries now say so.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The disjoint `hc:` keyspace, opt-in registration through the Redis-guarded
wrapper, the counter-path L1 bypass, the constructor shape, the seven `GetFromSharedStoreAsync` callers and
the consumer adoption (four ADC hosts, three Store hosts, none in MMCA.Helpdesk) are unchanged. What moved is
one undocumented mechanism.
1. `HybridCacheService` overrides `TryGetAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`) with a
   third flag set, `PresenceProbeOptions` (`DisableDistributedCacheWrite`), and a factory that
   throws a tagged `KeyNotFoundException` as the miss signal. The Decision's
   `HybridCacheService` bullets now describe it.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The disjoint `hc:` keyspace, opt-in registration through the Redis-guarded
wrapper, the counter-path L1 bypass, the presence probe, the constructor shape (`HybridCacheService.cs`), the
seven `GetFromSharedStoreAsync` callers and the consumer adoption (four ADC hosts, three Store hosts, none in
MMCA.Helpdesk) are unchanged.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The disjoint `hc:` keyspace, opt-in registration through the Redis-guarded
wrapper, the remove-then-add registration and its order-independence (doc comment
`DependencyInjection.Caching.cs`), the counter-path L1 bypass, the constructor shape and the consumer adoption
are unchanged.
1. v1.262.0 added one `using` and a `RedisOutputCacheOptions` `PostConfigure` block inside `AddCaching` in
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs` (the ADR-135
   output-cache namespacing). That block is a Tier 2 change outside this record's scope (see the Scope note);
   it does not touch the hybrid substrate.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-04)
Common v1.277.0 (Common PR #668). `HybridCacheService` becomes the only shared-store substrate, and prefix
invalidation changes mechanism. The disjoint `hc:` keyspace, the counter-path L1 bypass, the
`GetFromSharedStoreAsync` callers and the consumer adoption are unchanged.
1. **`DistributedCacheService` and `RedisPrefixScanner` are removed.** `AddCaching` registers
   `MemoryCacheService` only, and resolving `ICacheService` with a non-memory `IDistributedCache`
   registered and no `AddCommonHybridCache` call throws, naming the call
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`).
2. **Generation tokens replace the SCAN** (the Decision's `RemoveByPrefixAsync` bullet). The class is
   `CachePrefixGenerations`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CachePrefixGenerations.cs`, the `hcg:`
   segment).
3. **Outage posture.** A failed token read never fails the cache call: it falls back to the last token
   this process knew, or the empty baseline for a boundary it never saw, and is not retried for one local
   cache duration (`CachePrefixGenerations.cs`, the warning). Concurrent
   reads of one boundary share one in-flight read.
4. **`RemoveByTagAsync` is rejected.** The former "Tags are deferred" section now records why: tag
   invalidation in Microsoft.Extensions.Caching.Hybrid 10.11.0 does not cross replicas.
5. **Boundary contract.** A non-empty prefix must end at `:` in every store
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CachePrefixContract.cs`).
6. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The disjoint `hc:` keyspace, the Redis-guarded opt-in, the remove-then-add
registration, the counter-path L1 bypass, the presence probe, the generation-token invalidation and the
rejection of tags are unchanged. What moved is the `GetFromSharedStoreAsync` caller list, one keyspace
mechanism the record did not describe, the constructor shape, the marker semantics and the consumer adoption
path.
1. **Eleven `GetFromSharedStoreAsync` call sites.** Beyond the seven recorded on 2026-10-07, the passkey
   challenge (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Passkeys/PasskeyChallenges.cs`), the
   sign-in link token
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/SignInLinks/SignInLinkTokenService.cs`),
   the lockout expiry (`LoginProtectionService.cs`) and the view-as-ended marker
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ViewAsGuardMiddleware.cs`) read through
   it. The Decision bullet and the Trade-offs entry now list them.
2. **Cross-service keys.** A key starting `xsvc:`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/CrossServiceCacheKeys.cs`) is
   qualified with the cross-service namespace and carries no generation token
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`, `CrossServiceCacheKeys.cs`), so prefix invalidation does not reach it. That namespace is
   `Cache:CrossServiceKeyPrefix`, then `Jwt:Audience`, then the host's own namespace
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs`). Two keys use
   it: the soft-deleted-user marker (item 4) and the view-as-ended marker, which the grant-store host
   writes and every other service reads
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ViewAsEndedMarker.cs`). The keyspace
   section and the `RemoveByPrefixAsync` bullet now record the exception.
3. **Constructor shape.** `HybridCacheService` takes a sixth optional parameter,
   `CacheKeyNamespace? crossServiceNamespace` (`HybridCacheService.cs`), falling back to
   `keyNamespace`; the registration factory passes `CacheKeyNamespace.CrossServiceFrom(sp)`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`).
4. **The soft-deleted-user marker means "deleted or locked".** An erasure, an administrator's lock or a
   machine-client revocation writes it and an unlock clears it
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/SoftDeletedUserMiddleware.cs`); it is
   a cross-service key the Identity service writes and every service reads
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/SoftDeletedUserCache.cs`).
5. **Adoption runs through the service host.** No ADC or Store `Program.cs` calls
   `AddCommonHybridCacheWhenRedisConfigured` itself: `AddMmcaServiceHost` calls `AddRedisCaching` and the
   wrapper on every service host
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`). The
   host counts (four ADC, three Store, none in MMCA.Helpdesk) are unchanged.
6. **The Status "byte-identical" sentence is scoped.** It holds for a memory-only host. Since v1.277.0 a
   host with a non-memory `IDistributedCache` and no `AddCommonHybridCache` call fails to resolve
   `ICacheService`, naming the call (`DependencyInjection.Caching.cs`), as the Packaging section
   records.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The disjoint `hc:` keyspace, the Redis-guarded opt-in through
`AddMmcaServiceHost`, the remove-then-add registration, the constructor shape, the presence probe, the
eleven-call-site count, the generation-token invalidation, cross-service `xsvc:` keys and the rejection of
tags are unchanged. What moved is the counter path, which left this substrate, the interface's default
members, a new registration check and part of the `GetFromSharedStoreAsync` caller list. The dated revisions
above that name `IncrementAsync`, the counter-path L1 bypass, `CacheKeyLocks` or a default `GetOrCreateAsync`
describe the design before v1.325.0.
1. **Counters left `ICacheService`.** v1.325.0 removed `ICacheService.IncrementAsync`
   (`MMCA.Common/CHANGELOG.md`). Counters use `ICounterStore`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/ICounterStore.cs`, `IncrementAsync`, `GetAsync`, `ResetAsync`), atomic on Redis through an `INCRBY` script over plain
   strings under `{prefix}ctr:`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/RedisCounterStore.cs`), with a fixed
   window. `HybridCacheService` keeps no counters (`HybridCacheService.cs`), so the Decision's
   `IncrementAsync` bullet is replaced, and the Context, Rationale, Trade-offs and Related entries that
   described the read-modify-write counter and its L1 bypass now describe the counter store.
2. **`GetOrCreateAsync`, `TryGetAsync` and `GetFromSharedStoreAsync` are abstract.** None has a body
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/ICacheService.cs`),
   and `CacheKeyLocks` no longer exists: the stripe lives in `MemoryCacheService`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/MemoryCacheService.cs`, `GetOrCreateAsync`, presence check, stripe, double-check). The change was
   breaking for hand-written implementations (`CHANGELOG.md`). The Decision section heading and the
   Rationale and Trade-offs entries that called the member a non-breaking default now say so.
3. **`AddCommonHybridCache` checks its L2.** It throws unless a non-memory `IDistributedCache` is
   registered before it
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`, defined), so it runs after `AddRedisCaching()`. The Registration section and a new
   Trade-offs entry record it; the constructor's optional parameters now serve direct construction.
4. **One caller left `GetFromSharedStoreAsync`, one joined.** The ADR-029 registration count is an
   `ICounterStore` read (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs`);
   the soft-deleted-user marker write is confirmed by a read-back through the member
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/SoftDeletedUserCache.cs`, remark).
   The count stays eleven.
5. **Outage baseline.** The generation-token baseline keeps the lockout flag, the idempotency records and
   the single-use records in the shared keyspace; the counters are outside it
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CachePrefixGenerations.cs`). The tag
   rejection was observed in Microsoft.Extensions.Caching.Hybrid 10.11.0 and not re-checked against the
   pinned 10.11.1 and 11.0.1.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The design recorded above is unchanged.
1. The v1.325.0 counters-and-caching breaking note in `MMCA.Common/CHANGELOG.md` removes
   `ICacheService.IncrementAsync` in favor of `ICounterStore` and makes `TryGetAsync`,
   `GetFromSharedStoreAsync` and `GetOrCreateAsync` abstract.

## Revision (2026-12-18)
Re-verified against current source. The disjoint `hc:` keyspace, the opt-in registration and its L2 check, the
constructor shape, the generation-token invalidation, the cross-service `xsvc:` keys and the rejection of tags
are unchanged. What moved is one `GetFromSharedStoreAsync` call site, the standing of the lockout flag, one
package pin and the wording on the query decorator's read.
1. **Twelve `GetFromSharedStoreAsync` call sites.** `SignInLinkTokenService.HasOutstandingAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/SignInLinks/SignInLinkTokenService.cs`, the read) reads the sign-in link record without consuming it. The single-use records stay
   six.
2. **The lockout flag is not the only lockout evidence.** A lockout is also written as an `ICounterStore`
   marker
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.Lockout.cs`),
   and the check honors either, so a cache that answers a miss does not lift a lockout
   while the counter store still holds its marker. In a Redis outage the counter store answers from an
   in-process fallback
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/RedisCounterStore.cs`),
   so a replica applies only the lockouts it records itself during the outage, and a marker written to
   Redis before the fault does not carry over.
   [ADR-029](029-authentication-brute-force-protection.md) owns that design.
3. **The `net11.0` pin is 11.1.0.** `Microsoft.Extensions.Caching.Hybrid` is 10.11.1 on `net10.0` and
   11.1.0 on `net11.0` (`MMCA.Common/Directory.Packages.props`). The tag behavior was
   observed in 10.11.0, and no re-check against 11.1.0 is recorded.
4. **The query decorator reads through two members.** A reference-type result reads through `GetAsync`, a
   value-type result through `TryGetAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/CachingQueryDecorator.cs`, remark). The L1 benefit holds for both.
5. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The disjoint `hc:` keyspace, the opt-in registration and its L2 check,
the generation-token invalidation, the cross-service `xsvc:` keys, the query decorator's own stampede logic
and the rejection of tags are unchanged. What moved is the store the library reads as its L2, how the
view-as-ended marker is read, one `GetFromSharedStoreAsync` caller and the constructor shape.
1. **The L2 sits behind an outage guard.** Since v1.352.0 `AddCommonHybridCache` registers a keyed
   `IDistributedCache` and points `HybridCacheOptions.DistributedCacheServiceKey` at it, unless the host's
   own options already name one
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`). With a Redis
   connection it is `OutageAwareDistributedCache`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Redis/OutageAwareDistributedCache.cs`), which
   holds commands back while the connection's circuit is open and the client is disconnected. A new
   Decision section records the behavior.
2. **The view-as-ended marker left `GetFromSharedStoreAsync`.** Since v1.357.0 `ViewAsGuardMiddleware` asks
   `ICrossServiceKeyProbe`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CrossServiceKeyProbe.cs`), which reads the
   registered distributed cache directly and throws when it is unreadable, so a view-as session is refused
   while the shared store cannot be read.
3. **The waiting external sign-in joined, and the count stays twelve.** Since v1.354.0
   `WaitingExternalSignIns.RedeemAsync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/WaitingExternalSignIns.cs`) reads the
   sign-in of an account with a second factor through the member, which makes seven kinds of single-use
   record.
4. **Constructor shape.** `HybridCacheService` takes a seventh parameter, `TimeProvider? timeProvider`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`), the clock of the
   outage circuit, and the registration factory passes it.
5. **Fault logging is not per read.** The `GetAsync` bullet now limits the service's own warning and
   self-heal to faults that reach it, and the Trade-offs entry no longer calls a warning per fault the
   signal of a broken cache.

## Related
[ADR-026](026-caching-strategy.md) (amended by this record: its Tier 1 substrate gains a third
implementation, since 2026-11-04 its only shared-store one, its 30-second default TTL becomes the
local-cache bound as well, its prefix-invalidation model becomes a generation-token write over a disjoint
keyspace, and its `WRONGTYPE` counter failure is the
specific case this keyspace decision generalizes), [ADR-014](014-cqrs-decorator-pipeline.md) (the caching
decorators, which keep their own stampede protection and their cache-only-success rule and take the L1 win
through `GetAsync`, or `TryGetAsync` for a value-type result), [ADR-029](029-authentication-brute-force-protection.md) (the brute-force and rate-limit
counters, which live in `ICounterStore` outside this substrate since v1.325.0, and the login-lockout flag
that reads through `GetFromSharedStoreAsync`), [ADR-017](017-request-idempotency.md) (the
24-hour idempotency records, the longest-lived entries this substrate's prefix eviction has to reach),
[ADR-040](040-authenticated-output-caching-for-public-reads.md) (the Tier 2 output-cache edge, untouched by
this record: its own store, its own tag eviction), [ADR-038](038-supply-chain-provenance.md) (the lock-file
and vulnerability-audit obligations a new package pin carries, out-of-slnx projects included),
[ADR-016](016-lockstep-versioning-masstransit-pin.md) (the lockstep release and one-pass consumer sweep
that carries this to ADC, Store, and Helpdesk).
