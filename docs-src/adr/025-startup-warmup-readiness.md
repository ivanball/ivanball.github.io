# ADR-025: Startup Warm-Up and Readiness Gating for Cold-Start Mitigation

## Status
Accepted (2026-06-27). Revised 2026-07-28: `/health/ready` now excludes `optional`-tagged checks as well as `live`-tagged ones (see Decision), and the absence of a warm-up timeout was recorded as a known gap (see Trade-offs). Revised 2026-08-01: that gap is closed. Every warm-up task now runs under a 120-second per-task ceiling, so a task that hangs no longer holds the readiness gate closed (see Decision and Trade-offs). Revised 2026-08-31: the record now covers `SelfHttpWarmupTaskBase`, the shipped base class for warming a host's own inbound request path, which both production apps subclass (see Decision). Revised 2026-09-02: readiness checks are recorded as PING-class only, never admin-class, and the framework owns the Redis registration so that the untagged health check an Aspire client integration adds cannot reach `/health/ready` (see Context and Decision). Revised 2026-09-19: `/health` and `/health/ready` are served from a short-TTL single-flight report cache (`MapCachedHealthChecks` over `CachedHealthReportProvider`, 5 seconds by default), so an anonymous flood costs one probe round per window rather than one per request; `/alive` stays uncached (see Decision). Revised 2026-10-21: the built-in OIDC task is recorded as waking and JIT-warming the authority's discovery route, not a connection the JwtBearer middleware shares, and the single-digit-millisecond first-fetch claim is dropped. Revised 2026-10-28: the Polly pipeline is recorded as absorbing a lazy retry on the warming host's own hop only for a dependency called through a factory-built client (not the JwtBearer backchannel or a missed self-request warm-up, which a caller's factory-built client sees and retries once for idempotent verbs), and the `redis` PING check is cited at its real registration in `AddInfrastructureHealthChecks`, which adds it only for a connection string named `redis`. Revised 2026-11-12: the readiness and liveness semantics recorded here are asserted under a real dependency outage by the AppHost tier's `DependencyOutageTestBase` ([ADR-117](117-apphost-integration-test-base.md)): a database outage fails `/health` and `/health/ready`, a broker or cache outage fails `/health` only, and `/alive` answers 200 at the baseline and at one read during the outage, without being polled (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Aspire/Outages/OutageExpectation.cs`, `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Aspire/Outages/DependencyOutageTestBase.cs`). Every infrastructure check runs under `HealthChecks:CheckTimeoutSeconds` (5 seconds by default, 1 to 60), so a dependency that does not answer turns the report unhealthy instead of leaving the last one in place (`Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs`, default at `Source/Hosting/MMCA.Common.Aspire/Health/HealthReportCacheOptions.cs`). Revised 2026-11-23: the outage-test `/alive` assertion is scoped precisely (the baseline `/alive` check is polled until it answers 200; only the during-outage read is a single unpolled read). Revised 2026-12-06: the authority's discovery endpoint is recorded as keeping a serialized-document copy (rebuilt only when `Jwt:Issuer` changes) and advertising a 5-minute HTTP cache, so the OIDC task warms the route and the process and fills that copy only when it is the authority's first discovery request. Revised 2026-12-08: the caller-hop retry is recorded as also skipping a 429 whose `Retry-After` exceeds the 8-second `MaxRetryAfterWait` and a response carrying the commit-outcome-unknown header (set by the framework only on a 500). Revised 2026-12-25 (MMCA.Common v1.356.0): the self-HTTP warm-up asks for each path twice, plain and with `X-Forwarded-Proto: https`; see Revision (2026-12-25). Revised 2027-01-01: the caller-hop account is corrected: the UI `APIClient` in both production apps carries no standard resilience handler and retries through the UI services' own policy, a gRPC typed client retries only a failure to connect and ends a unary call at a 5-second default deadline, and neither retries a first request that is merely slow; the caller that starts a health-report round waits for it even when a stale report exists.

## Context
On the Azure Container Apps Consumption plan a replica that has been idle is CPU-throttled, and a
scale-from-zero or scaled-out replica starts cold. The first authenticated request on such a replica
pays costs that a warm replica does not: DNS resolution, TCP and TLS handshakes, the HTTP connection
pool warm-up, and the lazy fetch of the OIDC discovery document by the JwtBearer middleware. That fetch
can stretch past the client timeout, which is the textbook "first request fails, second succeeds"
symptom. The platform also routes traffic to a replica as soon as its readiness probe passes, so a
replica that is technically started but not yet warm gets live traffic it cannot serve cleanly. We need
a way to (a) pre-warm the expensive paths before the replica takes traffic and (b) hold the replica out
of rotation until that warm-up has had its chance, without letting a single stuck dependency keep a
replica permanently out of service.

A readiness probe also fails for reasons that have nothing to do with a dependency being down, and the
command a check chooses is one of them. Aspire's `AddRedisClient` and `AddRedisDistributedCache`
register the `AspNetCore.HealthChecks.Redis` check under the name `StackExchange.Redis` with no tags at
all, so it is neither `live` nor `optional` and lands in `/health/ready` by construction. Under
StackExchange.Redis 3.x, Azure Managed Redis reports itself as a cluster, so that check issues
`CLUSTER INFO`, and the client refuses the command on a connection that was not opened in admin mode:
readiness fails on every probe against a cache that is answering normally. That failure takes the worst
shape a deployment failure can take. The new Container Apps revision never activates, the previous
revision keeps serving, and the pipeline reports a successful deploy over a revision that never took a
single request.

## Decision
Ship a small warm-up subsystem in `MMCA.Common.Aspire`, wired into `AddServiceDefaults()` so every host
gets it.

- **A readiness gate that starts closed.** `WarmupReadinessGate` (singleton) begins not-ready;
  `WarmupReadinessHealthCheck` is registered tagged `ready` and reports `Unhealthy` until the gate opens.
  `MapDefaultEndpoints()` maps `/health/ready` through `MapCachedHealthChecks`, under a predicate that
  admits every check tagged neither `live` nor `optional`
  (`Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs`), so while warm-up is running the replica's
  readiness endpoint reports not-ready and the platform keeps traffic off it. The endpoint is served from
  a cached health report rather than a probe per request: the helper renders exactly what
  `MapHealthChecks` renders (the status name as `text/plain`, `503` only when unhealthy) but answers from
  `CachedHealthReportProvider`, keyed by path so two endpoints never share a report, and runs the
  dependency probes at most once per cache window (`Extensions.Health.cs`, helper, `Source/Hosting/MMCA.Common.Aspire/Health/CachedHealthReportProvider.cs`, `GetReportAsync`). The window is
  `HealthChecks:CacheSeconds`, 5 seconds by default and `0` to restore probe-per-request behaviour
  (`Source/Hosting/MMCA.Common.Aspire/Health/HealthReportCacheOptions.cs`, bypass at `CachedHealthReportProvider.cs`), and refreshes are
  single-flight: the caller that finds the report expired with no round in progress starts one and waits
  for its result, a caller that arrives during that round is served the stale report instead of
  queueing behind a slow dependency, and a caller with nothing cached yet waits for the round
  (`CachedHealthReportProvider.cs`, `GetReportAsync`). The round belongs to the provider, not to the
  caller that started it: a caller's token only stops that caller waiting. The window is counted from
  the moment a round finishes (`RunRoundAsync`), so the cache adds lag in both directions of up to one
  window plus the time the rounds themselves take: readiness can still report not-ready just after the
  gate opens, and a dependency that has just failed stays invisible to the probe for as long. (`/alive` maps
  only the `live`-tagged self check and is
  deliberately left uncached, `Extensions.Health.cs`, so liveness is unaffected and the container is not
  restarted.) The second exclusion, `optional` (`HealthCheckTags.cs`), covers a dependency the app
  degrades gracefully without: a distributed cache sitting behind an in-memory fallback, a broker behind
  a retrying outbox. Those checks are still reported on `/health`, so the degradation stays visible, but
  they do not gate readiness, because making them readiness-fatal converts a partial degradation into a
  total outage (every replica goes unready at once and the app stops serving traffic it could still
  serve). A check is left untagged only when the app genuinely cannot answer correctly without it.
- **Readiness checks are PING-class, never admin-class.** A check that participates in `/health/ready`
  may only issue the cheapest liveness command its dependency offers: a Redis `PING`, a trivial
  `SELECT 1`. It may never issue a command that needs elevated permissions or cluster topology (Redis
  `CLUSTER INFO` or `CLUSTER NODES`, anything that requires admin mode), because such a command reports
  the caller's privileges as much as the dependency's health, and a probe cannot tell those two answers
  apart. So MMCA.Common owns the Redis registration for hosts rather than leaving it to each host:
  `AddRedisCaching` in `MMCA.Common.Aspire` registers the client and the distributed cache with the
  health checks that the Aspire client integrations add automatically switched off, because those
  arrive untagged and therefore gate readiness
  (`Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs`, switched off). The framework's own `redis` check takes their place, tagged `optional` and performing a
  `PING` only, but it is registered separately, by `AddInfrastructureHealthChecks`
  (`Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs`; `Source/Hosting/MMCA.Common.Aspire/Health/RedisPingHealthCheck.cs`, the `PING`), and only
  when a connection string named exactly `redis` is configured (`Extensions.Health.cs`).
  `AddRedisCaching` accepts any connection name, so a host that passes a non-default one and configures
  no `redis` connection string gets the cache with no Redis health check at all. When a `redis` string
  is also configured the check exists, but `RedisPingHealthCheck` pings the `IConnectionMultiplexer`
  from DI first (`RedisPingHealthCheck.cs`), which is the client `AddRedisCaching` registered under
  the other name (`RedisCachingExtensions.cs`), so the check is keyed off a different connection
  string than the one it probes. A host that reaches for an Aspire client integration directly puts
  the untagged check back and defeats both rules at once.
- **A background runner that opens the gate once warm-up has had its chance.** `WarmupHostedService`
  runs every registered `IWarmupTask` exactly once, in parallel, then opens the gate. Critically the gate
  is opened in a `finally`, so it **opens even if tasks fail**: a stuck dependency must not keep a replica
  out of rotation forever. Each task additionally runs under a 120-second ceiling (`TaskTimeoutSeconds`, `Source/Hosting/MMCA.Common.Aspire/Warmup/WarmupHostedService.cs`, applied per task as
  `.WaitAsync(_taskTimeout, _timeProvider, cancellationToken)`), so a task that neither completes
  nor throws cannot hold the gate closed either.
- **Per-task failure is logged, not fatal, and falls back to lazy retry.** Each task runs in isolation; a
  thrown task is caught and logged at warning level ("will retry lazily on first use", `WarmupHostedService.cs`), so the missed warm-up simply happens on the first real
  request. The Polly pipeline (ADR-009) wraps only `IHttpClientFactory` clients, since the standard
  resilience handler is attached through `ConfigureHttpClientDefaults`
  (`Source/Hosting/MMCA.Common.Aspire/Extensions.cs`, the resilience handler), so on the warming host's own hop it covers a
  lazy retry only for a dependency called through such a client. Neither lazy path on that hop goes
  through one: the JwtBearer middleware's discovery re-fetch runs over its own default backchannel
  `HttpClient` (see the OIDC task below), and a missed self-request warm-up is paid by the first inbound
  request (a `SelfHttpWarmupTaskBase` task builds a plain `HttpClient` over its own
  `SocketsHttpHandler`, `Source/Hosting/MMCA.Common.Aspire/Warmup/SelfHttpWarmupTaskBase.cs`).
  What the caller does about that first request depends on its client. In ADC and Store neither the
  UI's `APIClient` nor a gRPC typed client retries a request that is merely slow. The UI's `APIClient`
  (`Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`) carries no standard handler in ADC or
  Store: the WebAssembly and MAUI heads never add one, and `AddMmcaBlazorWebHost` removes the one
  `AddServiceDefaults()` adds
  (`Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`,
  `RemoveApiClientResilienceHandler`). Its one time limit is the 90-second client timeout, whose
  cancellation is not retried. The UI service base classes own the retries
  (`Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs`, `BuildRetryPolicy`):
  up to three, on a transport failure or a retryable status (a 408, a 429, a 5xx other than 501 and
  505, or the framework's answer that the same idempotent request is still in progress). A POST or PATCH without an `Idempotency-Key` is retried only when it failed before it was sent.
  A UI host that calls `AddServiceDefaults()` and `AddUIShared` without that composite, as MMCA.Helpdesk
  does, keeps the standard handler, whose 30-second attempt timeout does count as a
  failure: it retries once, and never a POST or PATCH
  (`Source/Hosting/MMCA.Common.Aspire/Extensions.cs`, `ConfigureHttpClientDefaults`). Both policies
  refuse a 429 whose `Retry-After` exceeds the 8-second `MaxRetryAfterWait`
  (`Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs`) and a response carrying the
  commit-outcome-unknown header, which the framework sets only on a 500. A gRPC typed client
  (`Source/Presentation/MMCA.Common.Grpc/DependencyInjection.cs`, `AddTypedGrpcClient`) has its own
  handler, which retries once and only a failure to reach the service before the request was sent (name
  resolution, TCP connect, TLS handshake), never a status or an attempt timeout. It does not wait out a
  slow peer either: a unary call whose caller sets no deadline gets the 5-second `GrpcCallDeadline`
  (`HttpResilienceDefaults.cs`, applied by
  `Source/Presentation/MMCA.Common.Grpc/Interceptors/GrpcDefaultDeadlineInterceptor.cs`), below the
  handler's 8-second `GrpcAttemptTimeout`, and a deadline the caller sets wins. When the calling service
  leaves the expiry unhandled it answers 503
  (`Source/Presentation/MMCA.Common.Grpc/Middleware/UnavailableDependencyExceptionHandler.cs`), a status
  the UI policy above retries. Two narrower clients do retry a slow request once: the OIDC task's own
  client, a factory-built one that keeps the standard handler and its 30-second attempt timeout, and the
  WebAssembly heads' `client-config` fetch, which allows 15 seconds per attempt
  (`Source/Presentation/MMCA.Common.UI/Common/Settings/MmcaClientConfigBootstrap.cs`). A task that
  trips the 120-second ceiling is handled like one that throws: the `TimeoutException` is caught and logged at
  warning level (`WarmupHostedService.cs`), the abandoned task keeps running detached,
  and the dependency is retried lazily on first use. The one exception that is rethrown is an
  `OperationCanceledException` during host shutdown, so stopping the host is not mistaken for a task
  failure.
- **A built-in task that pre-warms OIDC discovery.** `OpenIdConnectMetadataWarmupTask` fetches
  `{Authority}/.well-known/openid-configuration` through a named client from the shared
  `IHttpClientFactory` (`Source/Hosting/MMCA.Common.Aspire/Warmup/OpenIdConnectMetadataWarmupTask.cs`),
  which wakes and JIT-warms the authority's discovery route (the gateway, or Identity when there is no
  gateway, as the AppHost wires it at
  `Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs`). What it warms is mainly the
  route and the process: the authority keeps the serialized document for the last issuer it built
  it for and rebuilds it only when `Jwt:Issuer` changes, so after its first request it serves that
  copy with `Cache-Control: public, max-age=300`
  (`Source/Presentation/MMCA.Common.API/Startup/Endpoints/OidcDiscoveryEndpointExtensions.cs`, which holds the cache class and its rebuild-on-issuer-change logic; `Source/Presentation/MMCA.Common.API/Startup/Endpoints/JwksEndpointExtensions.cs`). The warm-up
  fetch fills that in-process copy when it is the authority's first discovery request.
  The connection the task opens lives only in its own named-client pool, and nothing else reuses it.
  It no-ops when no `Authentication:JwtBearer:Authority` is configured. The JwtBearer
  middleware's `ConfigurationManager` caches discovery separately and fetches through its own default
  backchannel `HttpClient` (no `Backchannel` or `BackchannelHttpHandler` is configured anywhere in
  source), so its first fetch still runs, with its own handshakes over a connection of its own: what it
  gains is an authority that is already awake, not a shared warm connection.
- **A shipped base class for warming the host's own request path.** `SelfHttpWarmupTaskBase`
  (`Source/Hosting/MMCA.Common.Aspire/Warmup/SelfHttpWarmupTaskBase.cs`, public API at
  `Source/Hosting/MMCA.Common.Aspire/PublicAPI.Shipped.txt`) is the second warm-up family: where the
  OIDC task wakes one remote dependency (the authority), this replays a short list of hot read paths against the host's
  own Kestrel endpoint, so the cost paid down is the full inbound path (ingress connection, Kestrel,
  output cache, routing, authentication, handler, EF Core, SQL) rather than a single dependency. A derived task supplies only a name and its `WarmupPaths`; the mechanism is
  in the base. Each path is asked for twice, plain and with `X-Forwarded-Proto: https`, because the scheme is
  part of every output-cache key and real callers arrive with both
  ([ADR-040](040-authenticated-output-caching-for-public-reads.md)). It waits for `ApplicationStarted` before self-requesting, because the warm-up runner starts
  before Kestrel is listening, and it resolves the actual bound cleartext
  address from `IServer`, falling back to `ASPNETCORE_URLS` and then to port 8080,
  which is the only correct answer under Aspire's dynamic ports. Requests are pinned to HTTP/2 with
  `RequestVersionExact` by default because a host serving h2c-only cleartext endpoints
  rejects a silent downgrade to HTTP/1.1, which would fail the warm-up on every startup; a host that stays
  Http1AndHttp2 overrides both members. `RequireSuccessStatusCode` defaults to true but is overridable to
  false, so a self-request against an `[Authorize]` route counts as warmed: the 401 is by design
  and the refusal still traverses the whole pipeline. The task no-ops under the `Testing` environment, whose in-memory `TestServer` never opens a socket. Failures follow the same rule as
  the rest of the subsystem: caught, logged at warning level, never fatal. Both
  production apps subclass and register it: ADC in Conference
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/SelfHttpOutputCacheWarmupTask.cs`, registered
  at `Program.cs`), Engagement (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/SelfHttpWarmupTask.cs`, `Program.cs`) and Identity (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/SelfHttpWarmupTask.cs`, `Program.cs`); Store in Catalog
  (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/SelfHttpOutputCacheWarmupTask.cs`, `Program.cs`), Identity (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/SelfHttpOutputCacheWarmupTask.cs`, `Program.cs`) and Sales (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/SelfHttpOutputCacheWarmupTask.cs`, `Program.cs`).
- **Extensible per host.** `AddWarmupReadiness()` registers the gate, the runner, the readiness health
  check, and the built-in OIDC task; a host adds its own pre-fetches (output cache, reference data) with
  `AddWarmupTask<T>()`, which is also how a `SelfHttpWarmupTaskBase` subclass enters the run.

## Rationale
- **Keep cold replicas out of rotation, briefly.** Gating readiness on warm-up means the platform does
  not send a user request to a replica whose registered warm-up tasks have not yet had their chance,
  which is what turns a cold start into a visible 5xx. It does not cover every first handshake: the
  JwtBearer middleware's first discovery fetch still opens its own backchannel connection after the
  gate opens (see the OIDC task above).
- **Availability over strict warmth.** Opening the gate even when a task fails or hangs is the
  load-bearing choice: a warm-up that depends on a temporarily unreachable dependency would otherwise pin
  the replica out of service indefinitely. Falling back to lazy retry trades a possibly-slow first
  request for guaranteed eventual availability; on the warming host's own hop the resilience pipeline
  covers that retry only for a dependency called through a factory-built client (not the JwtBearer
  re-fetch or a missed self-request warm-up), while the caller's own policy retries a first request
  that fails in a retryable way. A first request that is only slow is, in ADC and Store, waited for by
  the UI `APIClient` up to its 90-second timeout and abandoned by a gRPC typed client at its deadline
  (see Decision).
- **Warm the path, not just the cache.** The OIDC fetch is the specific cold-start failure we saw; even
  though the middleware re-fetches over its own connection, waking the authority first means that
  fetch does not also pay the authority's own cold start. This is
  the active half of the same cold-start story ADR-004 references from the auth side.
- **A readiness probe answers one question.** Can this replica serve a request? A cluster-topology or
  admin-mode command answers a different one, and it answers it wrongly whenever the connection is not
  privileged, so it can only ever add false negatives to a gate whose false negatives take a replica out
  of rotation. Holding readiness checks to PING-class commands, and owning the registration in the
  framework so a host cannot inherit an untagged one by accident, keeps the gate measuring reachability.
- **Free for every host, cheap for the ones that do not need it.** Putting it in `AddServiceDefaults`
  makes it the default posture; the built-in task self-disables when there is no authority, so a host
  without JwtBearer pays only for the runner and the gate (`AddWarmupReadiness` is called
  unconditionally, `Source/Hosting/MMCA.Common.Aspire/Extensions.cs`; see Trade-offs).

## Trade-offs
- **A replica can enter rotation not fully warm.** The gate is opened in a `finally` once the
  `Task.WhenAll` over every registered task returns, that is, once each task has completed, thrown, or
  timed out (`Source/Hosting/MMCA.Common.Aspire/Warmup/WarmupHostedService.cs`); a thrown or
  timed-out task is caught and logged rather than retried, so a failed warm-up still admits the replica
  and its first request pays the lazy cost. Every host-registered task in ADC and Store is a
  `SelfHttpWarmupTaskBase` subclass, whose missed warm-up the warming host's own pipeline does not
  cover; the only mitigation is at the caller hop, where the caller's retry policy covers a first
  request that fails in a retryable way (see Decision). A first request that is only slow is
  not retried by either of the two main callers: the UI `APIClient` waits for it, up to 90 seconds, and
  a gRPC typed client fails the call at its deadline, 5 seconds by default.
  This is deliberate (availability over warmth) but means the gate is a best-effort warm-up signal,
  not a guarantee.
- **The per-task ceiling is a backstop, not a latency budget.** The gap recorded on 2026-07-28 (an
  unbounded `Task.WhenAll` with no per-task deadline anywhere in the subsystem, so a task that HANGS held
  the readiness gate closed for as long as the host ran) is closed: every task runs under a 120-second
  ceiling (`WarmupHostedService.cs`, applied), and a task that trips it surfaces as a
  `TimeoutException`, is logged, and lets the gate open. The number deliberately sits above the
  90-second shared Polly total-request timeout that already bounds the built-in OIDC task's HTTP call
  (`Extensions.cs`, `Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs`), so a
  host-registered task doing non-HTTP work, which previously had no bound at all, now inherits the same backstop. Two costs follow. A replica whose
  warm-up hangs stays out of rotation for the full two minutes before it is admitted, so the ceiling
  bounds the damage rather than making it cheap. And `WaitAsync` abandons rather than cancels, so the
  stuck task keeps running detached for the life of the host; the only token that can stop it is still the
  host's `stoppingToken` at shutdown.
- **The gate does not surface a broken dependency.** Since it opens regardless, a persistently failing
  warm-up task is visible only in logs and (for dependencies that have their own health checks) through
  the separate untagged readiness checks, not through the warm-up gate itself.
- **A PING-class check is a shallow check.** `PING` proves the connection is open and the server is
  answering; it does not prove the cache can serve the key sizes or the throughput the app needs. That
  is the trade the rule accepts: a readiness gate reports reachability, and deeper dependency assertions
  belong on `/health` where they can be observed without taking a replica out of rotation.
- **Framework-owned registration costs a hop of indirection.** A host that wants an Aspire Redis client
  option the framework does not surface has to go through `AddRedisCaching` (or extend it) rather than
  calling the client integration directly, since calling it directly is what re-introduces the untagged
  check.
- **Startup work on every host.** Every host runs the warm-up runner and the built-in task even if the
  benefit is marginal (the task no-ops without an authority, but the hosted service and gate still spin
  up).
- **Middleware cache and connection are separate.** The warm-up wakes the authority's discovery route,
  not the JwtBearer `ConfigurationManager`'s discovery cache and not its backchannel connection, so
  the very first authenticated request still triggers the middleware's own fetch over a connection of its
  own (`Source/Hosting/MMCA.Common.Aspire/Warmup/OpenIdConnectMetadataWarmupTask.cs`). How much
  faster that fetch runs against an already-awake authority is not measured or gated anywhere in the repo.

## Revision (2026-10-01)
No decision or rationale changed. Citations were refreshed: the `/health/ready` predicate, the
`MapCachedHealthChecks` helper and the uncached `/alive` mapping now live in
`Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs`; the shared
Polly total-request timeout is assigned at `Extensions.cs`; the `SelfHttpWarmupTaskBase` public API
starts at `PublicAPI.Shipped.txt`; and the per-host `AddWarmupTask` registrations moved to
ADC Conference `Program.cs`, Engagement, Identity and Store Catalog, Sales.

## Revision (2026-10-06)
No decision or rationale changed. The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. No decision or rationale changed: the readiness gate, the
120-second per-task ceiling, the PING-class rule and the six production `SelfHttpWarmupTaskBase`
subclasses are as recorded. Only the ADC Conference registration moved.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The readiness gate, the 120-second per-task ceiling, the PING-class
rule and the six production `SelfHttpWarmupTaskBase` subclasses (one `AddWarmupTask` per host) are
unchanged. What moved is the account of what the built-in OIDC task buys the JwtBearer middleware.

1. The OIDC warm-up task no longer records a single-digit-millisecond intent for the middleware's first
   fetch, and does not warm a connection the middleware shares. Its remarks
   (`Source/Hosting/MMCA.Common.Aspire/Warmup/OpenIdConnectMetadataWarmupTask.cs`) say the middleware fetches
   through its own default backchannel `HttpClient`: a warmed authority, not a shared warm connection.
   What the task actually warms is the authority's discovery route (a wake and JIT warm-up): the
   authority serves the document from a plain `MapGet` with no cache
   (`Source/Presentation/MMCA.Common.API/Startup/Endpoints/OidcDiscoveryEndpointExtensions.cs`),
   and nothing in source caches DNS, so the remarks' "discovery-doc cache" and "host-level DNS path" are
   not recorded here. The Decision bullet, the Rationale "Keep cold replicas out", "Warm the path" and
   "Free for every host" items and the "Middleware cache and connection are separate" trade-off now say so.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. No decision or rationale changed: the readiness gate, the cached
`/health/ready` predicate, the 120-second per-task ceiling, the PING-class rule, the OIDC task's behavior and
the six production `SelfHttpWarmupTaskBase` subclasses (one `AddWarmupTask` per host) are as recorded. One
Trade-offs citation now names the right constant.

1. The 90-second total-request timeout citation in Trade-offs pointed at
   `HttpResilienceDefaults.cs`, which is now `CircuitBreakerSamplingDuration` (60 seconds). It now
   cites `Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs` with its full path,
   since the file lives in `MMCA.Common.Shared`, not `MMCA.Common.Aspire`. The value (90 seconds, below
   the 120-second ceiling) is unchanged.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The readiness gate, the cached `/health/ready` predicate, the
120-second per-task ceiling, the PING-class rule, the OIDC task's behavior and the six production
`SelfHttpWarmupTaskBase` subclasses are unchanged. What moved is the account of what the Polly
pipeline absorbs and where the framework's Redis check is registered.

1. The record no longer says every missed warm-up is absorbed by the Polly pipeline. The standard
   resilience handler is attached through `ConfigureHttpClientDefaults`
   (`Source/Hosting/MMCA.Common.Aspire/Extensions.cs`), so it wraps only factory-built clients.
   The JwtBearer middleware's lazy discovery re-fetch runs over its own default backchannel (no
   `Backchannel` or `BackchannelHttpHandler` is configured in Common, ADC or Store source), and a
   missed self-request warm-up is paid by the first inbound request; the task's own client is a plain
   `HttpClient` (`Source/Hosting/MMCA.Common.Aspire/Warmup/SelfHttpWarmupTaskBase.cs`). That
   holds for the warming host's own hop only: the first inbound request normally comes from an MMCA
   caller's factory-built client (the UI `APIClient`, `Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`, or a gRPC typed client, `Source/Presentation/MMCA.Common.Grpc/DependencyInjection.cs`), whose pipeline sees the slow
   request and retries it once for idempotent verbs (POST and PATCH excluded, `Extensions.cs`). The
   Decision bullet, the Rationale "Availability over strict warmth" item, the first Trade-offs item and
   the ADR-009 entry in Related now scope the claim to the hop it holds on.
2. The `redis` check citation pointed at `AddRedisCaching`
   (`Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs`), which only switches the
   Aspire checks off. The `optional` PING check is registered by
   `AddInfrastructureHealthChecks` (`Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs`), as
   the class remarks say (`RedisCachingExtensions.cs`), and only for a connection string named
   exactly `redis` (`Extensions.Health.cs`), while `AddRedisCaching` accepts any connection name. The
   Decision bullet now records both: a non-default name with no `redis` string leaves the cache with
   no Redis health check, and a non-default name alongside a `redis` string gets a check that pings the
   DI multiplexer first (`Source/Hosting/MMCA.Common.Aspire/Health/RedisPingHealthCheck.cs`), which
   is the client registered under the other name (`RedisCachingExtensions.cs`).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. No decision or rationale changed: the readiness gate, the cached
`/health/ready` predicate (excluding `live` and `optional`), the uncached `/alive` mapping, the 5-second
report cache window, the 120-second per-task ceiling, the 90-second total-request timeout, the PING-class
rule, the OIDC task's behavior and the six production `SelfHttpWarmupTaskBase` subclasses (one `AddWarmupTask`
per host) are as recorded. One Status claim is scoped.

1. The 2026-11-12 Status sentence says `/alive` answers 200 "at the baseline and at one read during the
   outage, without being polled". Only the during-outage read is unpolled: it is a single
   `GetProbeStatusAsync` call asserted once
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Aspire/Outages/DependencyOutageTestBase.cs`).
   The baseline `/alive` check goes through `AssertProbeEventuallyAsync`, which re-probes on
   an interval until the expected status arrives or its budget runs out (loop, the re-probe).
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The readiness gate, the cached `/health/ready` predicate (excluding `live`
and `optional`), the uncached `/alive` mapping, the 5-second report cache window, the 5-second per-check
timeout, the 120-second per-task ceiling, the 90-second total-request timeout, the PING-class rule and the six
production `SelfHttpWarmupTaskBase` subclasses (one `AddWarmupTask` per host) are unchanged. What changed is
the account of what the authority does with the discovery document.

1. The record no longer says the authority keeps no discovery cache and rebuilds the document on every
   request. `MapOidcDiscoveryEndpoint` creates a `SerializedDocumentCache`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Endpoints/OidcDiscoveryEndpointExtensions.cs`)
   that keeps the serialized document for the last issuer and rebuilds it only when `Jwt:Issuer` changes, and
   the handler serves that copy with `Cache-Control: public, max-age=300`
   (`Source/Presentation/MMCA.Common.API/Startup/Endpoints/JwksEndpointExtensions.cs`). The OIDC task still
   wakes and JIT-warms the authority's discovery route, and fills that copy when it is the authority's first
   discovery request. The Decision bullet now says so. The task's own remarks still say the authority builds
   the document on every request
   (`Source/Hosting/MMCA.Common.Aspire/Warmup/OpenIdConnectMetadataWarmupTask.cs`); that comment is stale, so
   the Decision bullet and the "Middleware cache and connection are separate" trade-off now cite only the
   backchannel remarks.
2. The report cache's single-flight is recorded as current source has it: there is no refresh slot;
   while a round is in progress a caller is served the stale report, only a caller with nothing
   cached waits (`CachedHealthReportProvider.cs`), and the round belongs to the provider, so a
   caller's token only stops that caller waiting.
3. The code references in this ADR were re-checked against the source. `CachedHealthReportProvider` was reworked on 2026-12-01.

## Revision (2026-12-08)
Re-verified against current source. The readiness gate, the 120-second per-task ceiling, the 90-second
total-request timeout, the one-retry budget, the POST and PATCH retry exclusion and the unconditional
`AddWarmupReadiness` call in `AddServiceDefaults` are unchanged. What changed is the account of which
caller-hop failures the standard handler retries.

1. The standard resilience handler's retry also declines a 429 whose `Retry-After` exceeds the
   8-second `MaxRetryAfterWait` (`Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs`, compared at `Source/Core/MMCA.Common.Shared/Resilience/RetryAfterHeader.cs`) and a response
   carrying the commit-outcome-unknown header
   (`Source/Core/MMCA.Common.Shared/Http/CommitOutcomeUnknown.cs`), which the framework sets
   only on a 500 (`Source/Presentation/MMCA.Common.API/Middleware/GlobalExceptionHandler.cs`)
   (`Source/Hosting/MMCA.Common.Aspire/Extensions.cs`). The Decision bullet on per-task
   failure now says so; idempotent verbs are otherwise still retried once
   (`MaxRetryAttempts = 1`, `Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs`).
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. No decision or rationale changed: the readiness gate, the 120-second
per-task ceiling and the six production `SelfHttpWarmupTaskBase` subclasses (one `AddWarmupTask` per host) are
as recorded.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-25)
Re-verified against MMCA.Common v1.356.0. The gate, the runner and the per-task ceiling are unchanged.

1. `SelfHttpWarmupTaskBase.ExecuteAsync`
   (`Source/Hosting/MMCA.Common.Aspire/Warmup/SelfHttpWarmupTaskBase.cs`) replays each path for both schemes, so a
   caller behind an ingress that ended TLS finds a warm entry too. The requests go to `localhost`, so they fill
   an entry real callers read only under a policy that leaves the host name out of the key, as
   `PublicEndpointOutputCachePolicy` does. The Decision bullet now says so.

## Revision (2027-01-01)
Re-verified against current source (MMCA.Common v1.364.0). The readiness gate, the runner, the
120-second per-task ceiling and the 5-second report cache window are unchanged. What changed is the
account of what a caller does with the first request a cold replica serves slowly, and of who waits
for a health-report round.

1. The record no longer says the caller's factory-built client retries a slow first request once for
   idempotent verbs. The UI `APIClient` in ADC and Store has no standard resilience handler:
   `AddMmcaBlazorWebHost` removes it
   (`Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`,
   `RemoveApiClientResilienceHandler`), and the WebAssembly and MAUI heads never add one. Its retries
   come from `AuthenticatedServiceBase.BuildRetryPolicy`
   (`Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs`), up to three, on a
   transport failure or a retryable status; the 90-second client timeout is not retried.
   MMCA.Helpdesk, which does not use the composite, keeps the standard handler. This supersedes that
   part of item 1 of Revision (2026-10-28).
2. A gRPC typed client is recorded with its own rule: every gRPC call is a POST, so its handler
   retries once and only on a name-resolution, connect or TLS-handshake failure
   (`Source/Presentation/MMCA.Common.Grpc/DependencyInjection.cs`, `AddTypedGrpcClient`). A
   unary call with no deadline of its own ends at the 5-second `GrpcCallDeadline`
   (`Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs`), so a gRPC caller fails on a
   slow peer rather than waiting for it. The Decision bullet, the Rationale "Availability over strict warmth" item, the first Trade-offs item and the
   ADR-009 entry in Related now match items 1 and 2.
3. The report cache is recorded as making the caller that starts a round wait for it even when a stale
   report exists; only callers that arrive during the round get the stale one. The window starts when
   the round finishes, so the lag can exceed one window by the time the rounds take
   (`Source/Hosting/MMCA.Common.Aspire/Health/CachedHealthReportProvider.cs`, `GetReportAsync` and
   `RunRoundAsync`).
4. The OIDC task's remarks
   (`Source/Hosting/MMCA.Common.Aspire/Warmup/OpenIdConnectMetadataWarmupTask.cs`) now say the
   authority builds the discovery document on the first request and reuses it, which closes the stale
   comment noted in item 1 of Revision (2026-12-06).

## Related
ADR-004 (the OIDC discovery document the built-in task pre-fetches, and the auth-side view of the same
cold-start), ADR-009 (the Polly resilience pipeline that absorbs the lazy retry when the gate opens
before a task succeeds, on the warming host's hop, for a dependency called through a factory-built
client; the caller hop follows the caller's own retry policy, as the Decision describes), ADR-019 (the rate limiter that exempts `/health` and `/alive`, the endpoints
this gate drives), ADR-026 (the two-tier caching strategy whose Redis substrate the framework-owned
registration and the `optional`-tagged `PING` check belong to).
