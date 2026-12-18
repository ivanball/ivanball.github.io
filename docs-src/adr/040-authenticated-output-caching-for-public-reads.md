# ADR-040: Authenticated output caching for public reads

## Status

Accepted (2026-07-10). Amended (2026-07-10): explicit query-string variance parity with the
built-in default policy (the initial release accidentally dropped it, collapsing every query
variant of a path onto one cache entry), plus an opt-in `bypassRoles` escape hatch for endpoints
whose payload is elevated for one privileged role. Amended (2026-07-25): a shared Redis-backed
output-cache store is now the expected posture for any multi-replica deployment; the per-replica
in-memory store is the single-replica case, not the accepted default (see Trade-offs). Amended
(2026-08-01): the bypass is a shared, singly-declared privileged read AUDIENCE, not one role (ADC
names two, `Organizer` and `ContentEditor`, and the API-layer visibility check reads the same
list), and it now backs almost every public policy rather than a lone exception; five minutes is
the usual TTL, not the rule, since a clock-dependent or cross-service payload takes a shorter one
(see Decision and Trade-offs). Amended (2026-08-14): ADC's public-policy set grew to ten with
`SponsorsCache`, and nine of the ten now pass the bypass audience; `NowNextCache` remains the only
policy without it. Amended (2026-08-19): the cross-service eviction limit in
Trade-offs is narrowed by [ADR-026](026-caching-strategy.md)'s Revision (2026-08-18): a mutation in
another service can now request this host's tag eviction over the outbox, broker and inbox path via
`OutputCacheEvictionRequested`, best-effort and per tag, and ADC's bookmark counts now pair that
event with their short TTL rather than relying on the TTL alone (see Trade-offs). Amended
(2026-08-31): ADC's public-policy set gained `ActivitiesCache`, and `NowNextCache` remains the only
policy without the bypass audience. Revised 2026-09-10: Store's `CustomerErasedHandler` publishes
`OutputCacheEvictionRequested` and the Catalog host registers both eviction halves (see the
Revision (2026-09-10)). Revised 2026-09-25: ADC's public-policy set is twelve and
eleven pass the bypass audience (the site-wide `ConferencePublicCache` and `BookmarkCountsCache`
among them); Store's `ProductsCache` runs a 60-second TTL because a variant's effective price moves
on the clock; both hosts register the Redis output-cache store unconditionally through the
framework wrapper; anchors refreshed (see the Revision (2026-09-25) at the end). Revised
2026-10-01: anchors only (see the Revision (2026-10-01)). Revised 2026-10-06: ADC bookmark eviction
is raised by a paced hosted processor, the admin-freshness driver is broker-round-trip latency rather
than unevicted writes, and ADC Conference scales to four replicas in conference mode (see the
Revision (2026-10-06)). Revised 2026-10-07: the Decision now records the policy's tenant vary
rule (the key varies by the resolved tenant) and its wide `HasRole` bypass check, and anchors are
refreshed after the v1.233.0 release (see the Revision (2026-10-07)). Revised 2026-10-21: the
Context now records that `AuthDelegatingHandler` also leaves a request that already carries an
`Authorization` header untouched (the header `AuthenticatedServiceBase` sets itself), and the
Bicep scale-rule anchors, which had drifted into other resources, are refreshed with the rest (see
the Revision (2026-10-21)). Revised 2026-10-26: anchors refreshed after the hosts, the shared UI
service base and both Bicep templates grew (see the Revision (2026-10-26)). Revised 2026-10-28:
the Trade-offs now record that the framework wrapper's own XML doc also states the `TryAdd`
store-precedence claim (still unverified by any test), and anchors are refreshed (see the
Revision (2026-10-28)). Revised 2026-11-23: the Decision now records the policy's permission
bypass, its third departure (no request coalescing) and the `[PublicCachedReads]` and
`[EvictOutputCache]` conventions; ADC has eleven public policies with ten passing the bypass
audience, Store Catalog has three, and the Redis output-cache store is switched on by the composed
host's `UseRedisOutputCaching` flag, whose registration a test now pins (see the Revision
(2026-11-23)). Revised 2026-12-06: the Decision now records a fourth departure (the cache key varies
by the resolved API version, and an unreadable version is neither served nor stored), the
permission bypass is restated as the shared `HoldsPermission` extension, the non-existent twelfth
ADC policy `ConferenceCache` is dropped, the Redis output-cache store now rides the host's
`IConnectionMultiplexer`, and anchors are refreshed (see the Revision (2026-12-06)). Revised
2026-12-08: the Trade-offs now say that no test asserts which `IOutputCacheStore` a provider
resolves over the `TryAdd` memory store (several tests do resolve one, none asserting which wins),
and anchors are refreshed (see the Revision (2026-12-08)). Revised 2026-12-17: ADC's bookmark
counts evict their own `conference:bookmark-counts` tag instead of the sessions tag, Store's image
blobs carry their own `catalog:product-images` tag, and Store Sales registers its first public
policy, `BestSellersCache` (see the Revision (2026-12-17)). Revised 2026-12-18: the Decision and
Trade-offs now count Store Sales as the third host on the Redis output-cache store and the public
policy, the Trade-offs say the eviction filter's successful-write unit tests also resolve their
recording store from a provider, and anchors are refreshed (see the Revision (2026-12-18)).

## Context

The framework's read-scaling design leans on ASP.NET Core output caching: anonymous-readable
endpoints (`[AllowAnonymous]` GETs like event/session/speaker catalogs) carry named policies with
tag-based eviction, primed by startup warmup and load-tested by k6. Five minutes is the usual TTL,
but it is a default, not a rule: a payload that cannot wait five minutes takes a shorter one. Two
of Store Catalog's three policies run five minutes
(`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:60-61`, `:70-71`), while
`ProductsCache` runs 60 seconds because each variant's effective price moves on the clock when a
discount window opens or closes, with no mutation to evict on (`:65-66`, the reasoning at
`:63-64`). Store Sales adds one five-minute policy, `BestSellersCache`, over the anonymous
best-sellers ranking (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:84-85`).
ADC runs two 60-second policies (`NowNextCache`, a clock-dependent now-and-next snapshot, and
`BookmarkCountsCache`, written by another service;
`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:200,218`).

That design was silently inert for the traffic that matters. The shared UI HttpClient pipeline
attaches the stored Bearer token to every outgoing API request: the main authenticated path,
`AuthenticatedServiceBase.CreateAuthenticatedClientAsync`, sets it on the client's default
`Authorization` header itself
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs:73-83`,
the handler scope issue it avoids at `:67-72`), and `AuthDelegatingHandler` attaches it as the
fallback for any request still lacking one
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs:231-236`; a
request that sets the `SkipBearer` option, which the token-refresh POST does, passes through
untouched, `:45`, checked at `:226`, and so does a request that already carries an
`Authorization` header, such as the forced-refresh replay, `:16-19`, `:231`). That covers reads of
public endpoints whose payload is identical for every caller. ASP.NET Core's
built-in default output-cache policy refuses both cache lookup and cache storage for any request
carrying an `Authorization` header (or an authenticated identity). The result: every logged-in
user bypassed the output cache on every read, and on conference day (when every attendee is
logged in) 100% of agenda/session/speaker reads landed on Basic-tier SQL. The gap was invisible
in load evidence because the k6 scripts of the time and the warmup requests were anonymous, which
is exactly the traffic slice the default policy still cached.

Two ways out were considered:

1. Route public reads through a second, unauthenticated named HttpClient in the UI.
2. Replace the default policy server-side for the affected endpoints.

Option 1 bifurcates the UI's HTTP stack (two clients, two resilience pipelines, per-call-site
decisions that silently regress when someone picks the wrong client) and still leaves any other
authenticated caller (mobile hosts, cross-service calls, curl with a token) uncached.

## Decision

`MMCA.Common.API` ships `PublicEndpointOutputCachePolicy`, an `IOutputCachePolicy` that mirrors
the built-in default policy with four deliberate departures: a relaxation, two tightenings (tenant
and API version) and no request coalescing. The relaxation: it does not disable cache lookup or
storage when the request carries an `Authorization` header or an authenticated identity
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs:123-129`). It
enforces the same response-side guards (GET/HEAD only, `:233-234`; never store `Set-Cookie`
responses or non-200s, `:170-183`), varies the cache key by every query-string parameter
(`CacheVaryByRules.QueryKeys = "*"`, `:140`, the same rule as the default policy; a raw
`IOutputCachePolicy` registration replaces the whole default chain, so the policy must restate
it), and takes the expiration and eviction tags as constructor arguments. The first tightening,
which the default policy lacks: when a tenant has been resolved for the request, the key varies by
`ITenantContext.TenantId` under `VaryByValues["t"]`, so one tenant's rows are never served to
another from the shared entry (`PublicEndpointOutputCachePolicy.cs:142-150`,
the key constant at `:61`). An unresolved tenant (a single-tenant host, a background call) adds
nothing, and the vary rule is a backstop, not a license: a caller-dependent payload still must not
use this policy (`:42-46`). The second tightening: on a host that versions its API (an
`IApiVersionReader` is registered), the key also varies by the RESOLVED API version under
`VaryByValues["v"]` (`:152-157`, the key constant at `:64`, the class doc at `:47-53`), so a v1
body is never replayed to a v2 request on the same path. The version is resolved and normalized,
not read raw: an absent header falls back to the configured default version, and `1` and `1.0`
normalize to one spelling, so all three share one entry (`TryResolveApiVersionKey`, `:194-222`;
`NormalizeApiVersion`, `:228-231`). A request whose version is named but unparseable, or
ambiguous, is neither served from nor stored into the cache (`:123-126`, `:208-217`). All three
consuming hosts (ADC Conference, Store Catalog and Store Sales) get this rule, because the composed
service host always calls
`AddCommonApiVersioning`
(`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:109`). The
fourth departure: the policy sets `AllowLocking = false` (`:131-135`), where the default policy
enables locking. With locking on, concurrent misses for one
key wait on the first request's execution, which runs under that request's `RequestAborted` token,
so one client disconnecting cancels the shared query and every waiter answers 500. The cost is that
simultaneous misses each run the query once.

Hosts register it per named policy via the `OutputCacheOptions.AddPublicEndpointPolicy(name,
expiration, tags)` extension and reference it from `[OutputCache(PolicyName = ...)]` exactly like
any built-in policy. An entity controller can instead mark its inherited base reads with the
class-level `[PublicCachedReads(policy)]` convention
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/PublicCachedReadsAttribute.cs:42`), which
appends `[AllowAnonymous]` and `[OutputCache(PolicyName = ...)]` to those reads and throws when an
override of one declares its own authorization requirement without `[AllowAnonymous]` (`:29-33`).
Tag-based eviction from mutating requests is unchanged; controllers declare it with the
`[EvictOutputCache]` result filter
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/EvictOutputCacheAttribute.cs:36`). Both
apps use both. ADC Conference marks 14 controllers with `[PublicCachedReads]` (for example
`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/EventsController.cs:47`,
`Sessions/SessionsController.cs:42`, `Speakers/SpeakersController.cs:48`,
`Sponsors/SponsorsController.cs:39`) and declares `[EvictOutputCache]` in 17 Conference API
controller files, with no hand-written `EvictByTagAsync` left in that project. Store Catalog uses
both on its categories and products controllers
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/CategoriesController.cs:32-33`,
`ProductsController.cs:45-46`). Image blobs are the one Store payload on a tag of their own: image
upload, image delete and product delete add a method-level
`[EvictOutputCache(CatalogCacheTags.ProductImages)]` (`ProductImagesController.cs:133`, `:152`;
`ProductsController.cs:149`), so a product edit or a review write leaves the cached bytes in place.

The contract for applying it is strict: ONLY endpoints that are `[AllowAnonymous]` AND whose
response does not vary by caller identity. A cached response is served verbatim to every
subsequent caller, so a user-dependent payload behind this policy is an information-disclosure
bug, not a perf tweak.

One bounded relaxation exists for role-elevated payloads: the `AddPublicEndpointPolicy(name,
expiration, bypassRoles, tags)` overload makes callers in a bypass role skip the cache entirely
(no lookup, no storage), so they always read fresh and their elevated responses are never stored.
Use it when the payload is identical for every caller EXCEPT a privileged read audience (ADC's
audience is two roles, `Organizer` and `ContentEditor`, who see unpublished rows per BR-108).
Per-user payloads remain out of scope: bypass roles and bypass permissions handle role- and
permission-shaped variance, not identity-shaped variance. Membership is checked with the framework's wide `HasRole` extension
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs:110-112`, which reads
`ClaimTypes.Role` plus bare `role`/`roles` claims through `GetRoleValues`, `:61-66`, and its
`IsRoleClaim` predicate, `:86-102`, and compares the role value case-insensitively, `:112`), not
the BCL `ClaimsPrincipal.IsInRole`, which matches only the identity's own role claim type: against an identity provider
that emits bare `role`/`roles` claims, `IsInRole` would miss the bypass while the permission
handler granted the elevated payload, and that response would be stored under the shared public
key (`PublicEndpointOutputCachePolicy.cs:236-257`, the `HasRole` call at `:243`).

When the elevated payload is gated by a permission rather than a fixed role, the policy also takes
bypass PERMISSIONS: its four-argument constructor accepts `bypassPermissions`
(`PublicEndpointOutputCachePolicy.cs:103`), checked after the roles through the registered
`IPermissionRegistry` and the shared `HoldsPermission` extension (`:253-256`;
`ClaimsPrincipalExtensions.cs:154-160`, which requires an authenticated identity), the same
extension the permission handler grants the payload by
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/PermissionAuthorizationHandler.cs:24`),
so a holder by claim, by role or by stored grant
skips the cache the same way. The `AddPublicEndpointPolicy` extension has no permission overload
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheOptionsExtensions.cs:20`,
`:34`), so a host registers that form directly with `AddPolicy(name, new
PublicEndpointOutputCachePolicy(...))`. ADC's sessions policy does, passing
`ConferencePermissions.SessionAssetsManage` beside the role audience
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:184-190`).

That audience is declared ONCE and shared, never restated per policy. ADC keeps it in
`ConferenceReadAudience.PrivilegedRoles`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Authorization/ConferenceReadAudience.cs:34-38`)
and the API-layer visibility check reads the same list
(`CurrentUserServiceExtensions.IsPrivilegedConferenceReader`,
`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Authorization/CurrentUserServiceExtensions.cs:24`).
Two lists naming different roles would put a privileged payload in the shared public entries and
serve it to everyone, so the single declaration is the guard, not a convention. Nor is the bypass a
narrow exception in practice: ten of ADC's eleven public policies pass it
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:173-218`, the array at `:172`),
the exception being `NowNextCache` (`:200`), whose published-data payload is identical for every
role. Those eleven are every named policy the host registers (`ConfigureOutputCache`, `:142-219`).
Breadth has a second driver that role-shaped variance does not cover: the admin surfaces read
back right after mutating, and a write that never touches a controller (the BR-207 speaker
auto-link, an Engagement bookmark) evicts only by publishing `OutputCacheEvictionRequested`, a
broker round trip that is prompt but not instant (`Program.cs:157-163`), so a cached stale row
version makes the next save throw `DbUpdateConcurrencyException` (`Program.cs:164-166`).

## Rationale

- The response payload, not the request's auth state, is what determines cacheability. For a
  user-independent payload, `Authorization` is noise; refusing to cache on it turns the whole
  read-scaling mechanism off for the real workload.
- A server-side policy fixes every caller (UI, MAUI hosts, service-to-service, tooling) at the
  single point that owns the endpoint's caching semantics, instead of asking every client to
  special-case its transport.
- Constructor-parameterized expiration/tags keep the policy self-contained and testable; it does
  not depend on builder-chain internals that assume the default policy runs first.

## Trade-offs

- Consumers must audit which named policies move to `AddPublicEndpointPolicy`. Policies on
  permission-gated endpoints (e.g. an organizer dashboard) must NOT move; if such an endpoint
  needs caching, that is a separate decision with per-user vary rules.
- The output-cache store must be Redis-backed wherever the service runs more than one replica.
  **This supersedes the original trade-off, which accepted a per-replica in-memory store and its
  bounded staleness window.** That acceptance did not survive contact with the deployed topology:
  ADC's Conference service and Store's Catalog service both run `minReplicas: 1` with an HTTP scale
  rule at 50 concurrent requests and a ceiling of at least two replicas (Store `maxReplicas: 2`,
  `MMCA.Store/infra/main.bicep:2715`; ADC `conferenceScaledMaxReplicas`,
  `MMCA.ADC/infra/main.bicep:3133`, which is 2 normally and 4 with `conferenceMode` on, `:245`), so
  every `EvictByTagAsync` reached only the replica that handled the mutation and the others kept
  serving the pre-edit payload for the full 5-minute TTL.

  **Be precise about when this bites: it is a LATENT defect, not a continuously active one.** Both
  services sat at one live replica at ordinary traffic when the running apps were checked on
  2026-07-25. That is a runtime observation, not a repo fact: the committed Bicep pins only the
  allowed range (`minReplicas: 1` up to the ceilings above), so re-checking the live count means looking at
  Azure again. At one replica there is nothing to propagate. The staleness appears only once the scale rule adds the second
  replica, which is to say under exactly the load the cache exists to absorb: ADC conference day
  (~67 peak concurrent) and a Store traffic spike. At that point an organizer renaming a session,
  or an admin repricing a product, sees the change apply to roughly half of subsequent reads at
  random. Each replica also fills its own copy, doubling cold-database traffic on the Basic-tier
  databases this policy protects, and in Store's case a few multi-megabyte image entries per
  replica crowd out the product and category JSON that matters most.

  A defect that only surfaces at peak is a worse one to carry, not a lesser one: it cannot be
  reproduced in the steady state and it arrives when there is least room to diagnose it.

  Both apps had Redis provisioned and already wired as `IDistributedCache`, so closing this was a
  registration rather than new infrastructure. Store Sales, which runs the same one-to-two replica
  range as Catalog (`MMCA.Store/infra/main.bicep:2896`), rides the shared store for its one public
  policy too. No host calls the wrapper itself: each of the three sets
  `UseRedisOutputCaching = true` on the composed service host
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:135`,
  `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:54`,
  `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:77`), which then calls the
  framework wrapper `AddRedisOutputCaching()` only when that flag is set
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:92-94`,
  after `AddRedisCaching` at `:91`), before `AddOutputCache` (`:112`, with its `NoCache` base
  policy at `:114`). The wrapper
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs:112`) holds the
  framework's single `AddStackExchangeRedisOutputCache` call (`:124`) and opens no connection of
  its own: it points `RedisOutputCacheOptions.ConnectionMultiplexerFactory` at the host's
  `IConnectionMultiplexer` (`:125-128`), so a replica holds one Redis connection and a Redis
  configurator that reaches the client reaches the store with it (`:94-100`). When no Redis client
  is registered yet it registers one through `AddRedisClient` with the health check disabled
  (`:119-122`), and it no-ops when the connection string is blank (`:114-117`). Precedence over the
  built-in store leans on framework behavior that the comments state: `AddOutputCache` registers
  its store with `TryAdd` (the ADC host comment, `Program.cs:126-127`, and the wrapper's own XML
  doc, `RedisCachingExtensions.cs:89-91`, which adds that the explicit Redis store wins either way;
  the Store comments, Catalog `Program.cs:52-53` and Sales `Program.cs:75-76`, state neither).
  Read that as framework behavior per those comments. Tests now pin the registration but not the
  resolution:
  `MMCA.Common/Tests/Hosting/MMCA.Common.ServiceHost.Tests/ServiceHostBuilderExtensionsTests.cs:304-313`
  asserts a Redis `IOutputCacheStore` descriptor is registered when `UseRedisOutputCaching` is true
  and `:289-300` that none is when it is false; the tests that call the wrapper directly
  (`MMCA.Common/Tests/Hosting/MMCA.Common.Aspire.Tests/Health/RedisReadinessSafetyTests.cs:65` and
  `:94-100`, the health check and the no-op;
  `MMCA.Common/Tests/Hosting/MMCA.Common.Azure.Tests/Redis/RedisConfiguratorConnectionPathTests.cs:52`,
  the configurator connection path;
  `MMCA.Common/Tests/Hosting/MMCA.Common.Aspire.Tests/Caching/RedisOutputCachingTests.cs:30`,
  `:48` and `:59`, of which only the first builds a provider, resolving
  `IOptions<RedisOutputCacheOptions>` to assert the shared multiplexer, `:32`, while the other two
  count unkeyed `IConnectionMultiplexer` descriptors, `:64-65`) do not resolve the store either. No
  test asserts which `IOutputCacheStore` a provider resolves, so which store wins over the `TryAdd`
  memory store is still unasserted. Several tests do resolve one from a real provider, and none of
  them asserts which store wins over that memory store. Three pipeline tests share one test host
  (`EvictOutputCacheAttributeTests.cs:448-487`, called at `:355`, `:370` and `:385`) that
  registers a recording double (`:454`) and never calls `AddOutputCache`, so no memory store
  competes there; the filter reads the store
  through `RequestServices`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/EvictOutputCacheAttribute.cs:107`),
  and `:363` asserts the eviction landed on that double.
  `MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Caching/OutputCacheEvictionHandlerTests.cs:107-118`
  registers a Moq store (`:110`) and resolves the eviction handler from a built provider
  (`:116-117`), whose constructor takes the store
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionHandler.cs:33`).
  Store's wiring test resolves the same handler from the booted Catalog host
  (`MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Infrastructure/OutputCacheEvictionWiringTests.cs:35-36`),
  asserting only that one handler is registered, and Store's Catalog integration tests send
  successful writes through `[EvictOutputCache]` controllers in that host (for example
  `MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Catalog/CategoriesTests.cs:44`,
  `:86`, `:105` and `:117`, against the class-level attribute at
  `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/CategoriesController.cs:33`),
  each resolving the host's store at `EvictOutputCacheAttribute.cs:107` past the 2xx-write gate
  (`:89-96`) without checking which store it got. The eviction filter's own
  successful-write unit tests (for example `EvictOutputCacheAttributeTests.cs:94-145`) resolve the
  same hand-rolled recording store (`:500`) from a real provider too: `BuildServices` registers it
  (`:398-414`), the test context carries that provider as `RequestServices` (`:422`), and the filter
  resolves the store from it, again with no competing memory store. The read and failed-write tests
  stop at the gate before any store is resolved, and one test registers no store at all
  (`:246-255`). Most remaining test references are Moq mocks used directly, such as
  `OutputCacheEvictionHandlerTests.cs:25` and `OutputCacheEvictTagsTests.cs:21`.

  A single-replica service may still use the in-memory store: with one replica there is no
  propagation problem to solve. The rule is about replica count, not about environment.

- Tag eviction reaches directly only the caches the mutating process can address; crossing a
  service boundary takes an explicit eviction event. Since [ADR-026](026-caching-strategy.md)'s
  Revision (2026-08-18), a mutation owned by a DIFFERENT service can request eviction through
  `OutputCacheEvictionRequested` over the existing outbox, broker and inbox path, best-effort and
  per tag. ADC's bookmark counts, written by Engagement and read through Conference, now use
  exactly that: `UserSessionBookmarkCacheEvictionHandler`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/UserSessionBookmarks/DomainEventHandlers/UserSessionBookmarkCacheEvictionHandler.cs:38`)
  only signals a request (`:59`), and the hosted `BookmarkCacheEvictionProcessor` raises the event
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Caching/BookmarkCacheEvictionProcessor.cs:70`)
  for the `conference:bookmark-counts` tag alone (`:73`), which only `BookmarkCountsCache`
  carries, so a star evicts the counts and never the session reads,
  paced to at most one broadcast per 10-second `PacingWindow` per replica (`:46`) so a burst of
  stars cannot keep the tag permanently cold. The Conference host consumes it
  (`AddOutputCacheEvictionHandler()` at
  `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:263`, and
  `RegisterOutputCacheEvictionConsumer()` at
  `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/ConferenceBrokerConsumers.cs:36`, wired
  through `AddBrokerMessaging` at `Program.cs:368`), keeping the short TTL as the backstop for a
  lost or late event rather than the only defense (`BookmarkCountsCache`, 60 seconds,
  `Program.cs:218`). A payload that changes on the clock still has no mutation to evict on, so a
  short TTL remains its whole answer (`NowNextCache`, 60 seconds, ADC `Program.cs:200`; Store's
  `ProductsCache`, 60 seconds, `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:65-66`, whose discount
  edits still evict the `catalog:products` tag at once but whose discount windows open and close with
  no write at all). When adding a cached endpoint, check
  which process owns every write that can change its payload, and whether time alone changes it.
- Cache hit rate becomes meaningful for authenticated load tests; k6 scripts that log in now
  exercise the same cache path as anonymous ones.

## Revision (2026-09-10)

**Store now uses the cross-service eviction path too, and the first case is an Application-layer
handler rather than a controller.** The trade-off above says to check which process owns every write
that can change a cached payload. Store's anonymous review list failed that check in a way the
controller-side eviction could not reach.

Catalog's `CustomerErasedHandler` consumes Identity's `CustomerErased` and clears the reviewer's
name, title and body while keeping the star rating (ADR-005 erasure across a database boundary),
looping the reviews at
`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Reviews/IntegrationEventHandlers/CustomerErasedHandler.cs:89-96`
and saving at `:98`. Those three fields are exactly what the cached public list returns
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Reviews/PublicProductReviewDTO.cs:45`,
`:48`, `:51`), so before this change an erasure kept being served under the pre-erasure name for up
to the full five-minute TTL, on every replica. Store's eviction lived entirely in API controllers,
and an Application-layer handler has no `IOutputCacheStore` to call.

The answer is the one ADC already uses: publish the eviction rather than perform it. The handler
raises `OutputCacheEvictionRequested` for the `catalog:products` tag after the save
(`CustomerErasedHandler.cs:113`, the tag constant at `:59`, inside the publish block at `:108-115`),
wrapped in `BestEffort.ExecuteAsync` so a broker fault degrades the erasure to TTL-bounded staleness
instead of failing the consume and re-delivering it.

**Both halves are registered, because one alone is silently inert.**
`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs` calls
`AddOutputCacheEvictionHandler()` at `:179` and `RegisterOutputCacheEvictionConsumer()` at `:286`.
The first registers the handler that evicts; the second subscribes the host to the message. A host
with only the handler never receives the event, and a host with only the consumer receives it and
does nothing, and neither mistake produces an error, only a cache that quietly stops being evicted.
The mechanism itself is framework code and needed no change
(`MMCA.Common/Source/Core/MMCA.Common.Domain/IntegrationEvents/OutputCacheEvictionRequested.cs:29`,
`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionExtensions.cs:111`,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumerExtensions.cs:108-110`).

**Unchanged and deliberate: Store registers no `bypassRoles` overload.** Its four public policies take
the no-bypass form (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:153-164`),
which is correct rather than an omission. The bypass exists for a privileged audience that reads the
same cached endpoint and needs to see more than it caches; Store has no such audience, because its
anonymous review list serves published rows only and moderator visibility is a separate,
permission-gated, uncached surface. Adding a bypass would be adding a partition nothing reads.

## Revision (2026-09-25)

**Store's `ProductsCache` TTL is 60 seconds, because its payload moves on the clock.** A product
payload carries each variant's effective price, and a discount window opening or closing changes
that price with no write to evict on, so under a five-minute TTL a cached product kept the old
price for up to five minutes past the window's edge. This record already gives a clock-dependent
payload a short TTL as its whole answer (Status, and the eviction trade-off above, with ADC's
`NowNextCache` as the precedent), and Store now applies it: `ProductsCache` expires after 60
seconds (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:161`, the reasoning at
`:156-160`). Discount edits still evict `catalog:products` immediately; `CatalogCache`,
`CategoriesCache` and `ProductImagesCache` keep five minutes (`:154`, `:155`, `:164`). The Context
now states the TTL mix.

**Both hosts register the shared output-cache store the same way.** ADC Conference and Store
Catalog each call the framework's `AddRedisOutputCaching()` unconditionally, top-level
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:193`,
`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:98`), relying on the wrapper's own
blank-connection-string no-op
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs:94`). The
multi-replica trade-off above now cites the wrapper rather than a per-host branch.

**ADC's public-policy count is twelve, and eleven pass the bypass audience.** The set is
`ConferencePublicCache` and `EventsCache` (`:268`, `:269`), eight more five-minute policies
(`:275-282`), `NowNextCache` (`:285`) and `BookmarkCountsCache` (`:297`); only `NowNextCache` omits
`adminBypassRoles`. The Decision's count and every ADC Conference anchor are refreshed. The
`bypassRoles` asymmetry between the two apps is unchanged and stays sanctioned, for the reason the
2026-09-10 revision gives.

## Revision (2026-10-01)

No decision or rationale changed. Citations in Context, Decision and Trade-offs are re-anchored to
the current hosts: ADC Conference `Program.cs` (the `adminBypassRoles` array at `:265`, the twelve
public policies at `:266-295` with `NowNextCache` at `:283` and `BookmarkCountsCache` at `:295`,
the `DbUpdateConcurrencyException` reasoning at `:257-258`, `AddRedisOutputCaching()` at `:194`,
`AddOutputCacheEvictionHandler()` at `:301`, `RegisterOutputCacheEvictionConsumer()` at `:413`) and
Store Catalog `Program.cs` (`CatalogCache` `:151`, `CategoriesCache` `:152`, `ProductsCache` `:158`
with its reasoning at `:153-157`, `ProductImagesCache` `:161`). The twelve/eleven bypass count and
Store's four no-bypass policies are unchanged. The Trade-offs wording on the `TryAdd` comments is
narrowed: the ADC comment (`Program.cs:190-191`) states only that `AddOutputCache` registers its
store with `TryAdd`, and only the Store comment (`Program.cs:95-96`) adds that the explicit
registration wins regardless of order. One observation, not a change: Store's `CatalogCache`
(`Program.cs:151`) is registered but no `[OutputCache(PolicyName = "CatalogCache")]` references it
in Store `Source`, so of the four Store policies three back endpoints. The earlier Revision sections
keep the anchors they were written with.

## Revision (2026-10-06)

- **ADC bookmark eviction is raised by a paced processor, not the handler.**
  `UserSessionBookmarkCacheEvictionHandler` only signals a request
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/UserSessionBookmarks/DomainEventHandlers/UserSessionBookmarkCacheEvictionHandler.cs:56`);
  the hosted `BookmarkCacheEvictionProcessor` publishes `OutputCacheEvictionRequested`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Caching/BookmarkCacheEvictionProcessor.cs:71`)
  at most once per 10-second `PacingWindow` per replica (`:46`). Trade-offs updated.
- **The admin-freshness driver for the broad bypass is restated.** Application-layer writes now do
  request eviction, so the reason is that their eviction is a broker round trip (prompt, not
  instant), not that some writes never evict
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:251-259`). Decision updated.
- **ADC Conference's replica ceiling is conditional.** `conferenceScaledMaxReplicas` is 2 normally
  and 4 with `conferenceMode` on (`MMCA.ADC/infra/main.bicep:191`, used at `:2033`); Store Catalog
  stays at `maxReplicas: 2` (`MMCA.Store/infra/main.bicep:1715`). Trade-offs updated.
- **The anonymous-load-evidence sentence in Context is now past tense.** One k6 script now logs in
  and sends a Bearer token (`MMCA.ADC/Tests/Load/k6/conference-day-attendee-load.js:107`, `:157`),
  so "the k6 scripts are anonymous" no longer holds for every script.
- **Correction to the 2026-09-10 revision.** The cached anonymous review list does not return the
  reviewer name: `PublicProductReviewDTO` deliberately carries none
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Reviews/PublicProductReviewDTO.cs:8`,
  `:16-18`). Of the erased fields it returns `Title` (`:45`) and `Body` (`:48`); `:51` is
  `Status`. The list rides `ProductsCache`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ReviewsController.cs:90`),
  so the pre-erasure window is bounded by its 60-second TTL, not five minutes. The eviction
  publish that revision describes is unaffected.
- **The `RegisterOutputCacheEvictionConsumer` anchors moved.** The framework method is at
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumerExtensions.cs:158-160`;
  Store Catalog calls `AddOutputCacheEvictionHandler()` at `Program.cs:177` and
  `RegisterOutputCacheEvictionConsumer()` at `:290`.
- Anchors in Context, Decision and Trade-offs were re-verified against current source (ADC
  Conference `Program.cs` array `:266`, policies `:267-298`, `NowNextCache` `:284`,
  `BookmarkCountsCache` `:298`, `AddRedisOutputCaching()` `:195` with its comment `:191-192`; Store
  Catalog `Program.cs` policies `:152`, `:153`, `:159` (reasoning `:154-158`), `:162`,
  `AddRedisOutputCaching()` `:99` with its comment `:96-97`; `IsPrivilegedConferenceReader` at
  `CurrentUserServiceExtensions.cs:24`). Store's `CatalogCache` (`:152`) is still unreferenced.

## Revision (2026-10-07)

Re-verified against current source. The decision, the strict apply-only-to-identity-independent
contract, the twelve/eleven ADC bypass count, Store's four no-bypass policies and the three
60-second TTLs (ADC `NowNextCache` and `BookmarkCountsCache`, Store `ProductsCache`) are unchanged. What moved: the Decision now records two properties of the policy it did not
mention, and the ADC Conference and Bicep anchors shifted after the v1.233.0 release.

1. **The cache key varies by the resolved tenant.** `PublicEndpointOutputCachePolicy` stamps
   `ITenantContext.TenantId` into `VaryByValues["t"]` when a tenant is resolved
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs:98-106`,
   the key constant at `:50`, the class-level SECURITY (tenancy) note at `:37-42`), so the policy is
   not only a relaxation of the default: it adds a tenancy tightening the default lacks. Decision
   updated.
2. **The bypass check is the wide `HasRole` read, not `IsInRole`** (`:137-142`), so an identity
   provider emitting bare `role`/`roles` claims cannot get an elevated response stored under the
   shared key. Decision updated.
3. **`AuthDelegatingHandler` has a `SkipBearer` opt-out.** It attaches the stored Bearer only when
   no `Authorization` header is set (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs:34-40`),
   and a request carrying the `SkipBearer` option (the token-refresh POST) passes through untouched
   (`:18-22`, `:29`). Context updated; the reads the policy targets still carry the token.
4. Anchors re-verified against current source: ADC Conference `Program.cs` (`adminBypassRoles`
   array `:268`, the twelve public policies `:269-300`, `NowNextCache` `:286`,
   `BookmarkCountsCache` `:300`, the broker-round-trip reasoning `:253-259`, the
   `DbUpdateConcurrencyException` sentence `:260-262`, `AddRedisOutputCaching()` `:195` with its
   `TryAdd` comment `:191-192`, `AddOutputCacheEvictionHandler()` `:306`, `AddBrokerMessaging` with
   `ConferenceBrokerConsumers.Register` `:419`); `RegisterOutputCacheEvictionConsumer()` at
   `ConferenceBrokerConsumers.cs:37`; `MMCA.ADC/infra/main.bicep` (`conferenceScaledMaxReplicas`
   defined at `:192`, the Conference scale rule at `:2067`); Store Catalog `Program.cs` (policies
   `:152`, `:153`, `:159` with reasoning `:154-158`, `:162`, `AddRedisOutputCaching()` `:99`) and
   `MMCA.Store/infra/main.bicep:1715`; `RedisCachingExtensions.cs:91`, `:94`, `:99`. The earlier
   Revision sections keep the anchors they were written with.

## Revision (2026-10-21)

Re-verified against current source. The decision, the strict apply-only-to-identity-independent
contract, the tenant vary rule, the wide `HasRole` bypass check, the twelve/eleven ADC bypass count
(only `NowNextCache` omits `adminBypassRoles`), Store's four no-bypass policies, the three
60-second TTLs and both replica ceilings are unchanged. What moved: the Context now states the
second `AuthDelegatingHandler` pass-through and that `AuthenticatedServiceBase` sets the header
itself, and anchors (the two Bicep scale-rule anchors among them) shifted after recent releases.

1. **`AuthDelegatingHandler` leaves an existing `Authorization` header alone.** `SendAsync` now
   wraps `SendWithBearerAsync`; the stored Bearer is attached only when the request carries no
   `Authorization` header
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs:52-58`),
   so the forced-refresh replay keeps the token it just acquired (class doc `:10-13`). A request
   setting `SkipBearer` (declared `:18-23`) still passes through untouched (`:47-50`). `:34-40` is
   now the `HttpRequestException` catch that marks replay safety. Context updated.
2. **The Bicep scale-rule anchors drifted.** Both previous anchors were correct when the
   2026-10-07 revision was written; later Bicep growth moved the lines, so in current source the old
   ADC anchor `:2067` now falls inside `identityApp` (`MMCA.ADC/infra/main.bicep:1825`) and the old
   Store anchor `:1715` on a secret entry. The Conference scale rule (`minReplicas: 1`,
   `maxReplicas: conferenceScaledMaxReplicas`, `http-scale` at 50 concurrent requests) is now at
   `MMCA.ADC/infra/main.bicep:2223`, inside `conferenceApp` (`:2078`); Store Catalog's scale rule
   (`minReplicas: 1`, `maxReplicas: 2`, 50 concurrent) is now at `MMCA.Store/infra/main.bicep:1806`,
   inside `catalogApp` (`:1690`). Trade-offs updated; the values are unchanged.
3. Anchors re-verified against current source: `PublicEndpointOutputCachePolicy.cs` (tenant vary
   block `:103-111`, the key constant `:50`, the tenancy note `:37-42`, the `HasRole` bypass
   `:142-147`, the relaxed lookup/storage `:83-90`); ADC Conference `Program.cs`
   (`AddRedisOutputCaching()` `:196` with its `TryAdd` sentence `:192-193`, `AddOutputCache` `:229`,
   the broker-round-trip reasoning `:254-260`, the `DbUpdateConcurrencyException` sentence
   `:261-263`, `adminBypassRoles` array `:269`, the twelve public policies `:270-301`, `NowNextCache`
   `:287`, `BookmarkCountsCache` `:301`, `AddOutputCacheEvictionHandler()` `:307`, `AddBrokerMessaging`
   with `ConferenceBrokerConsumers.Register` `:421`); `ConferenceBrokerConsumers.cs:37`;
   `MMCA.ADC/infra/main.bicep` (`conferenceScaledMaxReplicas` `:192`, Conference scale rule
   `:2223`); Store Catalog `Program.cs` (`AddRedisOutputCaching()` `:99` with its comment `:96-97`,
   policies `:152`, `:153`, `:159` with reasoning `:154-158`, `:162`) and
   `MMCA.Store/infra/main.bicep:1806`. The earlier Revision sections keep the anchors they were
   written with.

## Revision (2026-10-26)

Re-verified against current source. The decision, the strict apply-only-to-identity-independent
contract, the tenant vary rule, the wide `HasRole` bypass check, the twelve/eleven ADC bypass count
(only `NowNextCache` omits `adminBypassRoles`), Store's four no-bypass policies, the three
60-second TTLs, both registered eviction halves on each host and both replica ceilings are
unchanged. What moved: line anchors, after ADC Conference and Store Catalog `Program.cs`,
`AuthenticatedServiceBase.cs` and both `main.bicep` files grew. The `TryAdd` store-precedence claim
is still asserted only by the host comments; nothing in these repos verifies it.

1. Anchors re-verified against current source: `AuthenticatedServiceBase.cs`
   (`CreateAuthenticatedClientAsync` through the default `Authorization` header `:62-73`, the
   handler-scope summary `:56-61`); ADC Conference `Program.cs` (`AddRedisOutputCaching()` `:202`
   with its comment `:193-201` and `TryAdd` sentence `:198-199`, the broker-round-trip reasoning
   `:260-266`, the `DbUpdateConcurrencyException` sentence `:267-269`, `adminBypassRoles` array
   `:275`, the twelve public policies `:276-307`, `NowNextCache` `:293`, `BookmarkCountsCache`
   `:307`, `AddOutputCacheEvictionHandler()` `:313`, `AddBrokerMessaging` with
   `ConferenceBrokerConsumers.Register` `:432`); `ConferenceBrokerConsumers.cs:37`;
   `MMCA.ADC/infra/main.bicep` (`conferenceScaledMaxReplicas` `:192`, the Conference scale rule
   `:2259` inside `conferenceApp` `:2114`); Store Catalog `Program.cs` (`AddRedisOutputCaching()`
   `:105` with its comment `:97-104` and `TryAdd` sentence `:102-103`, policies `:158`, `:159`,
   `:165` with reasoning `:160-164`, `:168`, `AddOutputCacheEvictionHandler()` `:183`,
   `RegisterOutputCacheEvictionConsumer()` `:301`); the framework
   `RegisterOutputCacheEvictionConsumer` at `IntegrationEventConsumerExtensions.cs:158-160`;
   `MMCA.Store/infra/main.bicep` (Catalog scale rule `:1812` inside `catalogApp` `:1696`). The
   earlier Revision sections keep the anchors they were written with.

## Revision (2026-10-28)

Re-verified against current source. The decision, the strict apply-only-to-identity-independent
contract, the tenant vary rule, the wide `HasRole` bypass check and its claim types, the ADC and
Store scale-rule values (`minReplicas: 1`, 50 concurrent requests, Store `maxReplicas: 2`, ADC
`conferenceScaledMaxReplicas` at 2 normally and 4 in conference mode) and the host `TryAdd` comments
are unchanged. What moved: the Trade-offs attribution of the `TryAdd` store-precedence claim, and
line anchors in the role helper and both Bicep templates.

1. **The `TryAdd` store-precedence claim is not asserted only by the host comments.** The
   framework wrapper's XML doc states it too, consequence included: `AddOutputCache` "registers its
   store with `TryAdd`, so the explicit Redis store registered here wins either way"
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs:76-78`). So the
   Store host comment (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:102-103`)
   is not the only one that spells out the consequence; the ADC comment
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:198-199`) still states only the
   `TryAdd`. Nothing verifies it: the only tests that call `AddRedisOutputCaching()` directly
   (`MMCA.Common/Tests/Hosting/MMCA.Common.Aspire.Tests/Health/RedisReadinessSafetyTests.cs:65`,
   `:94-100`) cover the health check and the no-op with the connection string absent (the
   whitespace-only branch of `RedisCachingExtensions.cs:94` is not exercised); the
   `WebApplicationFactory<Program>` integration tests reach it only through the host's
   `Program.cs`; and no test asserts which `IOutputCacheStore` is registered. Trade-offs updated.
2. Anchors re-verified against current source: `ClaimsPrincipalExtensions.cs` (`HasRole` `:76-78`,
   `GetRoleValues` `:60-68`, the three claim types `:65-67`); `MMCA.ADC/infra/main.bicep`
   (`conferenceScaledMaxReplicas` `:192`, the Conference scale rule `:2256` inside `conferenceApp`
   `:2111`); `MMCA.Store/infra/main.bicep` (Catalog scale rule `:1813` inside `catalogApp` `:1697`);
   `RedisCachingExtensions.cs` (`AddRedisOutputCaching` `:91`, the blank-string no-op `:94`,
   `AddStackExchangeRedisOutputCache` `:99`). The earlier Revision sections keep the anchors they
   were written with.

## Revision (2026-11-23)

Re-verified against current source. The decision, the strict apply-only-to-identity-independent
contract, the tenant vary rule, the wide `HasRole` bypass check, the three 60-second TTLs (ADC
`NowNextCache` and `BookmarkCountsCache`, Store `ProductsCache`), both registered eviction halves on
each host and both replica ceilings are unchanged. What moved: the Decision now records three
properties of the policy and two framework conventions it did not mention, the ADC and Store policy
counts are corrected, and the Redis output-cache registration path is restated.

1. **The bypass also takes permissions.** `PublicEndpointOutputCachePolicy` has a four-argument
   constructor with `bypassPermissions`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs:92`),
   checked after the roles (`:175`) through `IPermissionRegistry` and
   `PermissionAuthorizationHandler.Holds` (`:180-188`). The `AddPublicEndpointPolicy` extension
   still has only the two role-or-none overloads
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheOptionsExtensions.cs:20`,
   `:34`), so ADC's sessions policy registers the permission form directly with `AddPolicy` and
   `ConferencePermissions.SessionAssetsManage`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:186-192`). Decision updated.
2. **The policy disables request coalescing.** It sets `AllowLocking = false` (`:118-122`), so one
   client disconnecting cannot cancel a shared query and turn every waiter into a 500. The built-in
   default enables locking, so this is a third departure, not the two the Decision listed. Decision
   updated.
3. **Two framework conventions apply the policy and eviction declaratively.** The class-level
   `[PublicCachedReads(policy)]`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/PublicCachedReadsAttribute.cs:42`)
   stamps `[AllowAnonymous]` and `[OutputCache]` onto an entity controller's base reads and throws
   on a gated override (`:29-33`); `[EvictOutputCache]`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/EvictOutputCacheAttribute.cs:36`)
   declares controller eviction. ADC Conference uses both: `[PublicCachedReads]` on 14 controllers
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/EventsController.cs:48`
   among them) and `[EvictOutputCache]` in 17 Conference API controller files, with no hand-written
   `EvictByTagAsync` in that project. Store Catalog uses both too
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/CategoriesController.cs:32-33`,
   `ProductsController.cs:45-46`). Decision updated.
4. **ADC has eleven public policies, and ten pass the bypass audience.** They are registered at
   `Program.cs:175-216` (the audience array at `:174`); only `NowNextCache` (`:202`) omits it.
   `ConferenceCache` is registered with built-in default semantics (`:143-144`) because a
   `[HasPermission]`-gated controller references it, and no `ConferencePublicCache` name exists in
   ADC `Source`. The twelve/eleven count of earlier revisions no longer holds. Decision updated.
5. **Store Catalog has three public policies, all without a bypass.** `CategoriesCache` and
   `ProductImagesCache` run five minutes and `ProductsCache` 60 seconds
   (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:59-60`, `:68-69`, `:64-65`).
   `CatalogCache` no longer exists: the policy names are declared at
   `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Caching/CatalogCacheTags.cs:25`,
   `:31` and `:34`. Context updated.
6. **The Redis output-cache store is switched on by a host flag, not a host call.** Both hosts set
   `UseRedisOutputCaching = true` (ADC `Program.cs:129`, Store `Program.cs:53`), and the composed
   host calls `AddRedisOutputCaching()` only then
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:90-93`),
   before `AddOutputCache` (`:110`). The wrapper also applies a `RedisConfigurationOptionsPipeline`
   configurator (`RedisCachingExtensions.cs:113-123`). The Store host comment no longer states the
   `TryAdd` or the order. A test now asserts the Redis store descriptor is registered
   (`MMCA.Common/Tests/Hosting/MMCA.Common.ServiceHost.Tests/ServiceHostBuilderExtensionsTests.cs:304-313`,
   and its absence when the flag is off at `:289-300`), but no test resolves `IOutputCacheStore`,
   so resolution precedence over the `TryAdd` memory store is still unasserted. A second test calls
   the wrapper directly
   (`MMCA.Common/Tests/Hosting/MMCA.Common.Azure.Tests/Redis/RedisConfiguratorConnectionPathTests.cs:52`),
   and not every test store is a Moq mock (`EvictOutputCacheAttributeTests.cs:500`). Trade-offs
   updated.
7. Anchors re-verified against current source: `PublicEndpointOutputCachePolicy.cs` (relaxed
   lookup/storage `:106-116`, `QueryKeys` `:127`, tenant vary `:129-137`, key constant `:53`, the
   tenancy note `:40-45`, the `HasRole` bypass `:168-189`); `AuthenticatedServiceBase.cs`
   (`CreateAuthenticatedClientAsync` `:67` through the header `:76-77`, the scope note `:61-66`);
   `AuthDelegatingHandler.cs` (`SkipBearer` `:44`, checked `:187`, the header-null check `:192`,
   the attach `:197`, the class doc on both pass-throughs `:15-18`); ADC Conference `Program.cs`
   (the `TryAdd` comment `:120-121`, the broker-round-trip reasoning `:159-165`, the
   `DbUpdateConcurrencyException` sentence `:166-168`, `BookmarkCountsCache` `:216`,
   `AddOutputCacheEvictionHandler()` `:279`, `AddBrokerMessaging` with
   `ConferenceBrokerConsumers.Register` `:359`); `ConferenceBrokerConsumers.cs:37`;
   `RedisCachingExtensions.cs` (`AddRedisOutputCaching` `:103`, the blank-string no-op `:106-109`,
   `AddStackExchangeRedisOutputCache` `:111`, the `TryAdd` doc `:88-90`);
   `UserSessionBookmarkCacheEvictionHandler.cs` (class `:38`, `signal.Request()` `:58`);
   `MMCA.ADC/infra/main.bicep` (`conferenceScaledMaxReplicas` `:214`, the Conference scale rule
   `:2548` inside `conferenceApp` `:2402`); `MMCA.Store/infra/main.bicep` (Catalog scale rule
   `:2144` inside `catalogApp` `:2028`). Store Catalog's eviction consumer is registered in
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/CatalogBrokerConsumers.cs:43`, wired
   through `AddBrokerMessaging` at `Program.cs:110`, with `AddOutputCacheEvictionHandler()` at
   `Program.cs:86`. The earlier Revision sections keep the anchors they were written with.

## Revision (2026-12-06)

Re-verified against current source. The decision, the strict apply-only-to-identity-independent
contract, the relaxation, the tenant vary rule, the disabled request coalescing, the wide `HasRole`
bypass check, the eleven/ten ADC bypass count (only `NowNextCache` omits `adminBypassRoles`),
Store Catalog's three no-bypass policies, the three 60-second TTLs, both registered eviction halves
on each host and both replica ceilings are unchanged. What moved: the Decision now records a fourth
departure of the policy, the permission-bypass mechanism is restated, a non-existent ADC policy is
dropped, the Redis output-cache store's connection path changed, and anchors shifted.

1. **The cache key varies by the resolved API version.** On a host that registers an
   `IApiVersionReader`, `PublicEndpointOutputCachePolicy` stamps the normalized resolved version
   under `VaryByValues["v"]`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs:152-157`,
   the key constant at `:64`, the class doc at `:47-53`). An absent header resolves to the default
   version and `1` and `1.0` normalize alike, so they share one entry (`:194-222`, `:228-231`); a
   named but unparseable or ambiguous version is neither served nor stored (`:123-126`,
   `:208-217`). Both hosts are affected, since the composed host always calls
   `AddCommonApiVersioning`
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:109`).
   Decision updated: four departures, not three.
2. **The permission bypass runs through the `HoldsPermission` extension.** No
   `PermissionAuthorizationHandler.Holds` method exists; the policy calls
   `user.HoldsPermission(registry, permission)` (`PublicEndpointOutputCachePolicy.cs:256`), the
   extension at
   `MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs:154-160`, which
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/PermissionAuthorizationHandler.cs:24`
   also calls, so the "same evaluation" semantics hold. Decision updated.
3. **ADC has no twelfth `ConferenceCache` policy.** Neither `ConferenceCache` nor
   `ConferencePublicCache` appears in ADC `Source`; `ConfigureOutputCache`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:142-215`) registers exactly
   the eleven public policies, and `:143` is the lambda's opening brace and `:144` a comment. The sentence that described it is
   removed from the Decision rather than re-anchored.
4. **The Redis output-cache store rides the host's connection.** `AddRedisOutputCaching` no longer
   applies a `RedisConfigurationOptionsPipeline` configurator: it sets
   `RedisOutputCacheOptions.ConnectionMultiplexerFactory` to the registered
   `IConnectionMultiplexer`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs:125-128`), and
   registers a client through `AddRedisClient`, health check disabled, when none exists
   (`:119-122`). `RedisOutputCachingTests.cs` also calls the wrapper directly
   (`MMCA.Common/Tests/Hosting/MMCA.Common.Aspire.Tests/Caching/RedisOutputCachingTests.cs:30`,
   `:48`, `:59`) and asserts the shared multiplexer through the options (`:32`); like the other
   wrapper tests it does not resolve `IOutputCacheStore`, so store precedence over the `TryAdd`
   memory store is still unasserted. Trade-offs updated.
5. Anchors re-verified against current source: `PublicEndpointOutputCachePolicy.cs` (relaxed
   lookup/storage `:123-129`, `AllowLocking = false` `:131-135`, `QueryKeys` `:140`, tenant vary
   `:142-150`, tenant key constant `:61`, the tenancy note `:42-46`, the response guards
   `:170-183`, GET/HEAD `:233-234`, the four-argument constructor `:103`, the bypass check
   `:236-257` with `HasRole` at `:243` and the permission check at `:253-256`);
   `ClaimsPrincipalExtensions.cs` (`HasRole` `:110-112`, `GetRoleValues` `:61-66`, `IsRoleClaim`
   `:86-102` with the three claim types at `:93-95`); `AuthenticatedServiceBase.cs` (the scope
   summary `:67-72`, `CreateAuthenticatedClientAsync` `:73` through the header `:82-83`);
   `AuthDelegatingHandler.cs` (`SkipBearer` `:45`, checked `:226`, the header-null check `:231`, the
   attach `:236`, the class doc on both pass-throughs `:16-19`); ADC Conference `Program.cs`
   (`UseRedisOutputCaching` `:135` with its `TryAdd` comment `:126-127`, the broker-round-trip
   reasoning `:157-163`, the `DbUpdateConcurrencyException` sentence `:164-166`, the
   `adminBypassRoles` array `:172`, the eleven public policies `:173-214`, the sessions permission
   policy `:184-190`, `NowNextCache` `:200`, `BookmarkCountsCache` `:214`,
   `AddOutputCacheEvictionHandler()` `:259`, `AddBrokerMessaging` with
   `ConferenceBrokerConsumers.Register` `:364`); `ConferenceBrokerConsumers.cs:36`; Store Catalog
   `Program.cs` (`UseRedisOutputCaching` `:54` with its comment `:52-53`, `CategoriesCache`
   `:60-61`, `ProductsCache` `:65-66` with reasoning `:63-64`, `ProductImagesCache` `:69-70`,
   `AddOutputCacheEvictionHandler()` `:87`, `AddBrokerMessaging` `:111`);
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/CatalogBrokerConsumers.cs:31`;
   `ServiceHostBuilderExtensions.cs` (`AddRedisCaching` `:91`, the flag check `:92`, the wrapper
   call `:94`, `AddOutputCache` `:112`, the `NoCache` base policy `:114`);
   `RedisCachingExtensions.cs` (`AddRedisOutputCaching` `:112`, the blank-string no-op `:114-117`,
   `AddStackExchangeRedisOutputCache` `:124`, the `TryAdd` doc `:89-91`, the one-connection doc
   `:94-100`); `MMCA.ADC/infra/main.bicep` (`conferenceScaledMaxReplicas` `:234`, the Conference
   scale rule `:3045` inside `conferenceApp` `:2890`); `MMCA.Store/infra/main.bicep` (Catalog scale
   rule `:2668` inside `catalogApp` `:2542`). The earlier Revision sections keep the anchors they
   were written with.

## Revision (2026-12-08)

Re-verified against current source. The decision, the four departures, the eleven/ten ADC bypass
count, the 14 `[PublicCachedReads]` controllers, both replica ceilings (2 normally, 4 with
`conferenceMode` on, for ADC Conference) and the unasserted store precedence are unchanged. What
moved: the Trade-offs sentence about which tests resolve the store is corrected, and anchors
shifted.

1. **Some tests resolve an `IOutputCacheStore`; none asserts which one.** The Trade-offs said no
   test resolves the store from a provider. Several do: three pipeline tests share a test host
   (`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Caching/EvictOutputCacheAttributeTests.cs:448-487`)
   that registers a recording double (`:454`) the filter reads through `RequestServices`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/EvictOutputCacheAttribute.cs:107`),
   with no `AddOutputCache` call and so no competing memory store;
   `MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Caching/OutputCacheEvictionHandlerTests.cs:107-118`
   resolves the eviction handler, whose constructor takes the store
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionHandler.cs:33`),
   from a provider holding a Moq store;
   `MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Infrastructure/OutputCacheEvictionWiringTests.cs:35-36`
   resolves that handler from the booted Catalog host and asserts only a single registered handler
   (`:42-43`); and Store's Catalog integration tests drive successful writes through
   `[EvictOutputCache]` controllers in that host (for example
   `MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Catalog/CategoriesTests.cs:44`).
   None checks which store wins over the `TryAdd` memory store. Trade-offs updated.
2. Anchors re-verified against current source: the `[PublicCachedReads]` examples
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/EventsController.cs:47`,
   `Sessions/SessionsController.cs:42`, `Speakers/SpeakersController.cs:48`,
   `Sponsors/SponsorsController.cs:39`); `MMCA.ADC/infra/main.bicep` (`conferenceScaledMaxReplicas`
   `:241`, the Conference `http-scale` rule `:3064` inside `conferenceApp` `:2909`).

## Revision (2026-12-17)

Re-verified against current source. The decision, the four departures, the eleven/ten ADC bypass
count and the 14 `[PublicCachedReads]` controllers are unchanged. What changed is which tags three
payloads ride, all from the 2026-12-17 performance work (ADC #423, Store #341), and anchors moved.

1. **ADC bookmark counts have their own tag.** `ConferenceCacheTags.BookmarkCounts`
   (`"conference:bookmark-counts"`,
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Caching/ConferenceCacheTags.cs:52`)
   joins the Conference and Sessions tags on `BookmarkCountsCache`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:218`, was `:214`), and the
   Engagement side requests eviction of that tag alone
   (`UserSessionBookmarkCacheEvictionHandler.BookmarkCountsCacheTag`, `:48` of its file;
   `BookmarkCacheEvictionProcessor.cs:73`). Before, every paced broadcast evicted the sessions tag,
   which also emptied the 5-minute session list and session detail entries on conference day. A
   session write still evicts the counts, because the policy keeps the Sessions tag. Trade-offs
   updated.
2. **Store image blobs have their own tag.** `CatalogCacheTags.ProductImages`
   (`"catalog:product-images"`,
   `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Caching/CatalogCacheTags.cs:27`)
   replaces the products tag on `ProductImagesCache`
   (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:70-71`, was `:69-70`).
   Image upload, image delete and product delete evict it
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ProductImagesController.cs:133`,
   `:152`; `ProductsController.cs:149`); an image URL is keyed by product and image id, so those
   are the only writes that can change what a cached URL serves. Product edits, variant, attribute
   and discount writes, and review writes no longer re-read multi-megabyte blobs from SQL. Decision
   updated.
3. **Store Sales registers a public policy.** `BestSellersCache` (five minutes, tags `sales` and
   `sales:best-sellers`, `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/Caching/SalesCacheTags.cs:11-21`)
   is registered on the Sales host with the Redis-backed store
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:77`, `:84-85`) and applied to
   the anonymous best-sellers ranking
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/BestSellersController.cs:38`),
   whose payload (variant ids and unit counts over every paid order) is identical for every caller.
   Nothing evicts it, so the TTL bounds its staleness; the endpoint keeps its per-IP rate limit,
   which runs before the output cache. Context updated.
4. Anchors re-verified against current source:
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs` (`NowNextCache` `:200`,
   unchanged; `AddOutputCacheEvictionHandler()` `:263`, was `:259`; `AddBrokerMessaging` `:368`,
   was `:364`); `UserSessionBookmarkCacheEvictionHandler.cs` (class `:38`, unchanged; signal
   request `:59`, was `:58`); `BookmarkCacheEvictionProcessor.cs` (publish `:70`, was `:71`;
   `PacingWindow` `:46`, unchanged).

## Revision (2026-12-18)

Re-verified against current source. The decision, the four departures, the eleven/ten ADC bypass
count and the replica ceilings (2 normally and 4 with `conferenceMode` on for ADC Conference, 2 for
Store Catalog) are unchanged, and no test asserts which `IOutputCacheStore` wins over the `TryAdd`
memory store. What moved: two passages that still counted two consuming hosts, the description of
the eviction filter's unit tests, and anchors.

1. **Three hosts consume the policy and the Redis output-cache store, not two.** Store Sales sets
   `UseRedisOutputCaching = true`
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:77`) and registers
   `BestSellersCache` through `AddPublicEndpointPolicy` (`:84-85`), beside ADC Conference
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:135`) and Store Catalog
   (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:54`). It runs
   `minReplicas: 1` and `maxReplicas: 2` (`MMCA.Store/infra/main.bicep:2896`), so the shared-store
   rule applies to it, and the composed host gives it the API-version vary rule as well
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:109`).
   Decision and Trade-offs updated.
2. **The eviction filter's successful-write unit tests resolve their store from a provider.** The
   Trade-offs said the recording store was used directly. `BuildServices` registers it in a real `ServiceProvider`
   (`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Caching/EvictOutputCacheAttributeTests.cs:398-414`),
   passed as `RequestServices` (`:422`), and the filter resolves it at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/EvictOutputCacheAttribute.cs:107`,
   past the 2xx-write gate (`:89-97`) that the read and failed-write tests never pass. Most
   remaining test references are Moq mocks used directly. Trade-offs updated.
3. Anchors re-verified against current source: ADC Conference `Program.cs` (the eleven public
   policies `:173-218`, was `:173-214`; `ConfigureOutputCache` `:142-219`, was `:142-215`);
   `MMCA.ADC/infra/main.bicep` (`conferenceScaledMaxReplicas` `:245`, was `:241`; the Conference
   scale rule `:3133` inside `conferenceApp` `:2974`, was `:3064`); `MMCA.Store/infra/main.bicep`
   (the Catalog scale rule `:2715` inside `catalogApp` `:2586`, was `:2668`).
