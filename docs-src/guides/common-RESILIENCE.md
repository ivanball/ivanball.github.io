# Resilience & Business Continuity (rubric §29)

_As of: 2026-12-25 (framework v1.355.0)._

MMCA.Common is a library, so it cannot *operate* a deployment: restores, RTO/RPO, and SLO alerting
are executed in the consumer apps' IaC (e.g. MMCA.ADC's `infra/DISASTER-RECOVERY.md`,
`scripts/dr-restore-drill.ps1`, `dr-drill.yml`, and the SLO alert rules in `infra/main.bicep`).
What the framework *can* do is (1) ship the failure-isolation and graceful-startup mechanisms, tested
centrally, (2) run a **central, headless restore-drill smoke** against an ephemeral database that
exercises the backup → catastrophic-loss → restore → verify cycle and records a baseline restore time,
so the recovery *procedure* itself is demonstrated in CI rather than only described, and (3) give
consumers a baseline SLO/error-budget template and a restore-drill runbook so the recovery story is
defined once and adopted, not reinvented per app. This complements
[ADR-009](../adr/009-resilience-and-recovery-objectives.md)
(the *decision*); this file is the *operational reference*.

## What the framework provides (and verifies in-repo)

| Mechanism | Where | Test |
|-----------|-------|------|
| Standard Polly resilience handler (timeout + retry w/ backoff + circuit breaker) on every `HttpClient` the factory builds and every typed gRPC client (two are not covered: the YARP forwarder, which builds its own clients, and the `APIClient` of a head built with `AddMmcaBlazorWebHost`, which relies on the next row). HTTP: 30 s per attempt, 90 s in total. gRPC: 8 s and 20 s, with a 5 s deadline on a unary call that sets none. One retry each: HTTP never retries `POST` or `PATCH`, nor a 429 that asks for more than 8 s, and gRPC retries only a failure to connect | `Aspire/Extensions.cs` (`AddStandardResilienceHandler` via `ConfigureHttpClientDefaults`), `Grpc/DependencyInjection.cs` (typed gRPC clients), every timeout and socket value in `Shared/Resilience/HttpResilienceDefaults.cs` | `ServiceDefaultsRetryTests`, `ResilienceCircuitBreakerFaultInjectionTests` (trips a breaker, asserts `BrokenCircuit` short-circuiting), `GrpcCircuitBreakerFaultInjectionTests`, `ResilienceHandlerTests` |
| User-facing retry in the UI service base classes: three retries after about 0.5, 1 and 2 seconds plus jitter; a `POST` or `PATCH` is sent again only when it carries an `Idempotency-Key` or never reached the server | `UI/Services/Api/AuthenticatedServiceBase.cs` | `AuthenticatedServiceBaseRetryTests`, `EntityServiceBaseIdempotencyRetryTests` |
| Graceful degradation: integration-event publish failure buffers for redelivery (at-least-once) | `Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`; a circuit breaker around the publish call (`Shared/Resilience/BrokerResilienceDefaults.cs`: half of at least 10 calls failing in 30 s opens it for 15 s) skips publishes while the broker is down | `OutboxProcessorTests.IntegrationEventPublishFailure_DegradesGracefully_BuffersForRedelivery` |
| Broker retry (exponential in-process retry, then delayed redelivery through the broker) on every broker transport (RabbitMQ, PostgreSQL, Azure Service Bus, Amazon SQS) | `Infrastructure` (`Messaging/Transports/BrokerTransportPolicies.cs`, `MessageBusSettings.RetryLimit` (5) / `RetryMinIntervalSeconds` (1) / `RetryMaxIntervalSeconds` (30), `RedeliveryIntervalsSeconds` (default 60 s, 600 s, 3600 s; Amazon SQS shortens any longer interval to its 15-minute delay cap; RabbitMQ redelivers through one delay queue per interval, with no plugin)) | covered by messaging tests |
| Broker backpressure (consumer prefetch and concurrency ceiling) on every broker transport | each transport's receiver (`MessageBusSettings.PrefetchCount` / `MessageBusSettings.ConcurrentMessageLimit`; both optional, null keeps the transport default, so a burst is bounded per replica) | covered by the transport tests; `MessageBusBackpressureTestsBase` lets a consumer require both keys in every service |
| Warm-up / readiness gate: holds `/health/ready` closed until startup warm-up runs, opens **even when a task fails or runs past its 120 s limit** (availability over warmth), pre-warms OIDC discovery to kill ACA cold-start | `Aspire/Warmup/` (`WarmupHostedService`, `WarmupReadinessGate`, `WarmupReadinessHealthCheck`, `OpenIdConnectMetadataWarmupTask`): wired by `AddServiceDefaults` | `WarmupReadinessGateTests`, `WarmupReadinessHealthCheckTests`, `WarmupHostedServiceTests` (ADR-025) |
| **Restore drill (central, in-repo)**: seed a database → take a backup → simulate catastrophic data loss → restore from the backup → verify zero data loss, timing the recovery (RTO) | `Tests/Core/MMCA.Common.Infrastructure.Tests/Resilience/DatabaseRestoreDrillTests.cs` (ephemeral SQLite via the SQLite online-backup API, the same primitive a real backup/restore uses) | `DatabaseRestoreDrillTests` (recovers every row after simulated loss; completes within a bounded RTO ceiling; emits the measured restore time to test output) |
| **Outbox and inbox recovery drill**: restore a database that holds outbox and inbox rows, then drain it with the framework's own processor | `Tests/Core/MMCA.Common.Infrastructure.Tests/Resilience/OutboxInboxRecoveryDrillTests.cs` (ephemeral SQLite) | `OutboxInboxRecoveryDrillTests` (publishes only the rows that were never dispatched; the inbox refuses a replay of a consumed message) |

Failure isolation, graceful degradation, graceful startup, **and the restore procedure itself** are
therefore demonstrated and tested centrally: the framework drills backup→restore against an ephemeral
DB and records a baseline restore time (see below). The gaps a library structurally cannot fill
(production RTO/RPO against real cloud backups and measured production SLOs) remain the consumer's, with
the templates below.

### In-repo restore-drill baseline (measured, automatically gated)

`DatabaseRestoreDrillTests` runs in **every CI build that compiles the solution** (it lives in the in-solution
unit tier; a documentation-only pull request skips it), so the recovery *procedure* is enforced automatically, not
just described: it seeds a 500-row table, backs it
up, deletes all rows (the simulated disaster), restores from the backup, and asserts every row returns
with the value it was seeded with. The measured restore time is emitted to test output (`Restore RTO (measured): … ms`); the
assertion ceiling is a deliberately generous 30 s hang-detector, **not** a performance gate (CI runners
vary, so a tight latency assertion would be flaky; the drill proves *correctness of recovery*, and the
measured time is recorded as an informational baseline).

**Recorded baseline** (framework's own measured restore objective, distinct from the consumer template
below; this is the in-repo half §29 owns):

| SLI | Scope | Measured | Notes |
|-----|-------|----------|-------|
| Restore RTO | the restore copy of a 500-row ephemeral SQLite database (backup, wipe and verify are not timed) | **~5 ms** (local median; 4.7–7.0 ms over 5 runs) | emitted per run as `Restore RTO (measured): … ms`; bounded by a 30 s ceiling |
| Data loss after restore (RPO proxy) | same | **0 rows** (every value compared, asserted) | `RestoreDrill_RecoversEveryRow_AfterSimulatedDataLoss` |

This is the framework's own analog of the consumer cloud drill below, proving the *procedure* and a
measured baseline centrally; the consumer drill proves it against production-grade backups and real cloud
RTO targets (orders of magnitude larger, hence the per-app template below rather than a shared number).

## Caching is fail-open (configurable, never load-bearing)

The query cache is an optimization, never the system of record, so nothing about it can turn a cache
problem into a failed request. A miss, an unreachable cache, a failed write, or a populate that outlives
the lock timeout all degrade the same way: the request falls through to the real handler, runs uncached, and
still answers correctly. A command whose cache invalidation fails still succeeds: the failure is logged, and
readers can see the old entry until its TTL ends. There is no stale-serving tier (nothing like FusionCache's fail-safe, which
keeps returning an expired entry while the backing store is unreachable). That absence is the
deliberate half of the tradeoff, not a gap.

The guarantee comes from the caching decorators. Code that calls `ICacheService` itself gets it for reads
only: `SetAsync`, `RemoveAsync` and `RemoveByPrefixAsync` can throw. Features that keep single-use records in
the cache (password-reset and email-confirmation tokens, sign-in links, passkey challenges, the
authenticator-code step, and external sign-in) need the store to be up.

`CacheSettings` (`Source/Core/MMCA.Common.Infrastructure/Caching/CacheSettings.cs`, bound from the
`Cache` section) makes the policy configurable per host without changing that posture. The section is
optional: a host that configures nothing gets the framework policy.

| Key | Default | What it sets |
|-----|---------|--------------|
| `Cache:DefaultDuration` | 30 s (`CacheOptions.DefaultDuration`) | Absolute TTL for an entry whose caller supplies no expiration |
| `Cache:LocalCacheDuration` | unset (built-in 30 s ceiling) | Ceiling on the in-process L1 copy of a two-level entry, so a replica that never sees an invalidation still re-reads L2 within the window; ignored by the single-level cache services, which have no L1 |
| `Cache:MemoryEntryLimit` | 100,000 | The most entries the in-process cache of a host with no distributed cache holds; past it a new entry is not stored |
| `Cache:PopulateLockTimeout` | 5 s | How long a request that missed waits for the per-key populate lock before giving up and running the query itself, uncached; zero or a negative value removes the bound |

Why fail-open rather than stale-serve:

- **Correctness is not a framework-level tradeoff to make silently.** How stale a value may be is a
  per-read business judgment, and a framework that served known-expired entries during an outage would
  change what every consumer's queries return at the worst possible moment. Falling through to the
  handler is the one behavior that is correct for every caller.
- **A cache outage degrades to load, not to errors.** The database sees the traffic it would have seen
  with no cache configured, which is a capacity question the mechanisms above (timeouts, retries,
  circuit breakers, rate limiting) already answer, rather than a correctness one.
- **The pathological case has its own bounded knob.** The populate lock is stampede protection: on each
  replica, waiters block until the one request holding the lock has populated the entry.
  `PopulateLockTimeout` trades some of that protection for a latency bound: once it elapses the waiter
  proceeds uncached instead of queueing behind a slow populate or a wedged handler. The cost is several
  concurrent executions of the same query, which is the cheaper failure of the two.

The decisions behind this behavior are [ADR-026](../adr/026-caching-strategy.md) (caching strategy)
and [ADR-077](../adr/077-hybridcache-substrate.md) (the HybridCache substrate); this section is the
availability posture they imply.

## Baseline SLO / error-budget template (consumers fill in)

Adopt and tune per app; ADC's filled-in version lives in `infra/DISASTER-RECOVERY.md` + the SLO
alert rules in `infra/main.bicep` (`sloAlertSpecs`: log queries over a 15-minute window, for example average
response time above 3 s, more than 10 failed requests, or any circuit breaker opening). MMCA.Store carries the
same rules, except ADC's rule on AI scoring tokens, which looks at two days.

| SLI | Suggested SLO | Error budget | Measured by |
|-----|---------------|--------------|-------------|
| Availability (successful requests / total) | 99.5% monthly | ~3.6 h/month | Log query over `AppRequests` (failed count alert) |
| Latency (server response time) | p95 < 1 s (read), < 3 s (write) | - | Log query over `AppRequests` (duration alert) |
| Dependency success | 99.5% | - | Log query over `AppDependencies` (failed count alert) |
| Restore drill | ≥ 1 successful drill per release train, within the stated RTO | a missed/failed drill is a release-blocking §29 regression | the drill runbook below |

Define **RTO/RPO per service** (ADC's worked example):

| Scenario | RPO | RTO |
|----------|-----|-----|
| Accidental data loss / bad migration (within retention) | ≤ ~10 min (continuous PITR) | ≤ 2 h |
| Single-service DB corruption | ≤ ~10 min | ≤ 1 h |
| Full region loss | ≤ 1 h (geo-redundant backup lag) | ≤ 4 h |

A conscious, documented acceptance of single-region risk is a valid §29 posture: state it explicitly
(as ADC does) rather than leaving it implicit.

## Restore-drill runbook (reference)

The only evidence backups actually restore is a periodic **drill**: restore a throwaway copy, confirm
it comes back Online, record the measured restore time, then delete the copy. The live databases are
never touched. Run it **per release train** and after any backup/retention change. MMCA.ADC and MMCA.Store
schedule it weekly, rotating across their databases, and their deploys fail when the newest successful drill is
more than 8 days old (a run can skip that gate only with a written justification).

```powershell
# PITR restore of a throwaway COPY (Azure SQL example: adapt to your store)
az sql db restore -g <rg> -s <sqlServer> -n <Db> --dest-name <Db>-drill --time "<recent-utc>"
# verify status Online (and a row/table spot-check for a deeper check), record elapsed minutes, then:
az sql db delete -g <rg> -s <sqlServer> -n <Db>-drill --yes
```

Wire this as a manual/scheduled workflow + script (worked example: MMCA.ADC's
`.github/workflows/dr-drill.yml` + `scripts/dr-restore-drill.ps1`, which restore a copy, measure RTO,
verify Online, clean up, and emit a drill-result row; the check is the database status, not the data, and a
restore slower than 60 minutes warns without failing). Record each run:

| Drill date | Source | Result |
|------------|--------|--------|
| _yyyy-mm-dd_ | _Db (PITR)_ | _PASS: restored in N min (RTO target …); status Online_ |
