# ADR-108: Cross-Replica Mutual Exclusion via IDistributedLock

## Status
Accepted (2026-09-03). Revised 2026-09-19 (the second consumer moved: ADC's AI scoring pass now runs
as the internal command `ScoreEventSessionsInternalCommandHandler` under
[ADR-114](114-internal-commands-durable-job-queue.md), taking the lock as a constructor dependency
rather than resolving it from a service scope; and adoption is now three call sites rather than two,
the third being ADC's question submit path). Revised 2026-09-25 (point 12 now grounds the
absence of a lock in MMCA.Store and MMCA.Helpdesk on the rule in points 2 and 11 rather than on
current state alone; the outbox and scheduler claim-lease anchors and the question-submit key
anchor were re-pinned). Revised 2026-10-01 (adoption is four call sites, the fourth being the
framework's password-reset token redemption, and the key namespace now defaults to the host's
application namespace; see Revision below). Revised 2026-10-06: ADC's service ceiling is now
2 replicas by default and 4 in conference mode, and the Redis lock suite has seven cases, not six.
Revised 2026-10-07: adoption is five call sites, the fifth being the framework's OAuth exchange-code
redemption in `OAuthControllerBase`, which ADC's OAuth controller wires with the lock.
Revised 2026-10-19: adoption is six call sites, the sixth being Store's Stripe webhook registration, whose check-then-act on Stripe's endpoint list now runs under the lock; point 12 no longer says Store takes none.
Revised 2026-10-21: anchors refreshed after the AddCaching, SubmitQuestionHandler, OutboxProcessor and ADC Bicep line shifts.
Revised 2026-10-26: adoption is seven call sites, the seventh being the framework's two-factor
time-step acceptance in `TwoFactorAuthenticator`; anchors refreshed for the question submit handler,
the outbox claim and the ADC Bicep declarations.
Revised 2026-10-28: anchors refreshed after the `AddCaching` output-cache `InstanceName` block
(#615) and the ADC Bicep line shifts.
Revised 2026-11-23: adoption is eight call sites, the eighth being the framework's
`PasskeyChallenges`; the two-factor site now also guards recovery-code redemption and is registered
by Store's Identity service; ADC's Redis runs without high availability; anchors refreshed.
Revised 2026-12-06: adoption is nine direct call sites plus the opt-in `CycleLock` of
`PeriodicBackgroundService` (five framework cleanup sweeps and Store's payment reconciliation), the
ninth being the framework's `PermissionRoleEditUnit`; `OAuthControllerBase` now requires the lock and
has no unlocked path; anchors refreshed.
Revised 2026-12-08: anchors refreshed after the `OutboxProcessor` split into partial files, the
`AddInfrastructure` shift and the ADC Bicep line shifts.
Revised 2026-12-18: anchors refreshed after the public API baseline, `DependencyInjection.Auth.cs` and
ADC Bicep line shifts.

Revised 2026-12-24 (MMCA.Common v1.354.0): the OAuth exchange-code lock has a 30 second TTL, because the section it
guards can now hold a whole sign-in; see Revision (2026-12-24).
Revised 2027-01-01: adoption is ten direct call sites, the tenth being ADC's sample-data seeder, a
non-production exception to the rule in points 2 and 11; Redis lock commands go through an outage
guard, and a cycle lock that lapses on schedule is no longer reported as an overrun.

## Context
Both deployed apps can run more than one replica of every service. ADC's Conference container app
(`MMCA.ADC/infra/main.bicep`) scales with `minReplicas: 1` and `maxReplicas: conferenceScaledMaxReplicas`,
which is 2 by default and 4 in conference mode; Identity and Engagement scale the same way and Notification at
a fixed `maxReplicas: 2`. Anything in the framework that relies on "only one of these runs at a time"
therefore runs once per replica unless the exclusion lives somewhere all the replicas can see.

The in-process tools do not reach that far. A `SemaphoreSlim`, or the striped `KeyedSemaphoreStripe`
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Concurrency/KeyedSemaphoreStripe.cs`), serializes
callers inside one process only. The framework already had a second, stronger answer for durable
queue work: a database claim-lease. `OutboxProcessor` stamps `LockedUntil` and a `LockToken` in a
conditional `ExecuteUpdateAsync` so exactly one replica wins a row
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Claim.cs`, claim), and `ScheduledJobRunner` does the same on `ScheduledJobEntry`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobRunner.cs`, claim). That pattern needs a row to claim.

Some critical sections have no such row. The API idempotency filter's window between executing an
action and storing its response is guarded by a cache entry, not a database row (ADR-017, ADR-026):
two duplicates landing on different replicas both miss the cache, both execute, and the second
overwrites the first's stored response. ADC's AI scoring pass reaches the same place from the other
side: it runs as a durable internal command (ADR-114), so each trigger does own a claimable row, but
two rows for the same event can be claimed by different replicas at the same time, and each pass
issues one paid AI model call per session
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs`).
The exclusion the pass needs is per event, not per row.

ADR-017 records how the idempotency filter uses a distributed lock. Nothing records the primitive
itself: what it does and deliberately does not promise, what it degrades to, and when to reach for it
rather than for a claim-lease row. This record does.

## Decision
**The framework ships one cross-replica mutual-exclusion primitive, `IDistributedLock`: a
non-reentrant, TTL-bounded, explicitly best-effort lock with an owner-scoped idempotent release,
backed by single-instance Redis where a connection exists and by a warn-once process-local fallback
where it does not. It collapses duplicate work; it never carries a correctness invariant that
persistence can enforce.**

1. **One contract, one method.** `IDistributedLock`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/IDistributedLock.cs`) exposes only
   `TryAcquireAsync(string key, TimeSpan ttl, TimeSpan wait, CancellationToken)` returning
   `Task<IAsyncDisposable?>`. The interface is public and frozen in the API baseline
   (`Application/PublicAPI.Shipped.txt`); both implementations are `internal sealed` in
   Infrastructure, so a consumer binds to the contract and never to a backend.

2. **Best-effort, stated on the type.** The contract documents itself as "a best-effort lock, not a
   consensus protocol": a holder paused past its time-to-live loses the lock without knowing it, so
   the guarded section must stay correct (if slower or duplicated) when exclusion is lost, and the
   lock is to be used "to collapse duplicate work, never as the only guard on a correctness invariant
   that persistence can enforce" (`IDistributedLock.cs`).

3. **Non-reentrant, by contract.** A caller that already holds `key` and asks again waits for itself
   and then fails to acquire. There is no re-entry counter and no owner affinity.

4. **The TTL is the crash guard; the wait bounds the caller.** `ttl` is how long the lock survives
   without an explicit release, sized comfortably above the section's expected duration because work
   that outlives it is no longer protected. `wait` is how long to block for a current
   holder, with `TimeSpan.Zero` making the call a single non-blocking attempt. A `null`
   return means the lock was still held elsewhere when the wait elapsed.

5. **Release is owner-scoped and idempotent.** A handle releases only the acquisition it represents;
   disposing a handle whose TTL already expired is a no-op rather than a release of the new holder's
   lock, and disposal is idempotent. Callers dispose inside an `await using` or a `finally`, so release
   happens even when the guarded work throws.

6. **Redis implementation: conditional SET plus a compare-and-delete script.** `RedisDistributedLock`
   (`Infrastructure/Concurrency/RedisDistributedLock.cs`) acquires with a single
   `StringSetAsync(..., ttl, keepTtl: false, When.NotExists, ...)` carrying a
   per-acquisition random token. Release evaluates a Lua script that deletes the key only when
   its stored value still equals that token, which is what makes the
   release owner-scoped. A result of 0 means the holder's TTL had already lapsed, and `DisposeAsync`
   logs it as a warning that the section was not exclusive for all of it. The one holder that lets its
   lock lapse on purpose, the cycle lock of point 12, releases through the internal
   `ILapsingLockHandle.ReleaseAfterExpectedExpiryAsync`
   (`Infrastructure/Concurrency/ILapsingLockHandle.cs`), which skips that warning. A fault during
   release (a Redis exception or timeout) is caught and logged as a warning rather than thrown: the release runs after the guarded work has already committed, and the
   key expires on its own TTL, so a failed release never turns completed work into a failure. Keys carry a
   `lock:` prefix so locks cannot collide with cache entries in a shared instance, qualified
   by the same cache key namespace the cache uses (`CacheKeyNamespace.Qualify` at
   `Infrastructure/Caching/CacheKeyPrefix.cs`). Waiting polls every 50ms. Single-instance
   semantics are deliberate: "this is the one-Redis lock, not Redlock".
   Acquire and release both go through `RedisOutageGuard`
   (`Infrastructure/Redis/RedisOutageGuard.cs`), which shares one circuit per connection with the
   cache. A lost connection or a timeout opens the circuit for 10 seconds
   (`RedisOutageCircuit.OpenDuration`, `MMCA.Common/Source/Build/Redis/RedisOutageCircuit.cs`). While
   it is open and the client reports that it is disconnected, a command is not sent and fails at once
   with a `RedisConnectionException`; after each window one caller probes Redis again. The first command
   of an outage can still wait for the client timeout. A faulted acquire therefore throws rather than
   returning `null`, and each caller decides what that means.

7. **The fallback is process-local and says so once.** With no Redis client registered,
   `InProcessDistributedLock` (`Infrastructure/Concurrency/InProcessDistributedLock.cs`) serializes
   through a `ConcurrentDictionary` keyed on the exact key, polling every 25ms.
   `ttl` is accepted and ignored: the holder is a task in this process, and if the process dies the
   table dies with it. The first acquisition logs one warning naming the degradation and
   the fix, latched through `Interlocked` so a steady state warns once
   rather than per request. It keys on the exact key rather than on hashed stripes because
   a bounded wait would turn stripe false-sharing into a spurious "held elsewhere" for a key nobody
   holds.

8. **Registration rides with the cache, and is unconditional.** `AddCaching`
   (`Infrastructure/DependencyInjection.Caching.cs`, reached from `AddInfrastructure` at
   `Infrastructure/DependencyInjection.cs`) `TryAddSingleton`s an `IDistributedLock` (`DependencyInjection.Caching.cs`):
   `RedisDistributedLock` when an `IConnectionMultiplexer` resolves (`DependencyInjection.Caching.cs`),
   `InProcessDistributedLock` otherwise (`DependencyInjection.Caching.cs`).
   `TryAdd` means a host that registered its own implementation first keeps it. Both branches are
   asserted (`Infrastructure.Tests/DependencyInjectionTests.cs`). In production the
   multiplexer comes from `AddRedisCaching`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs`, client), which is itself a no-op when no connection string is configured.

9. **First consumer: the idempotency filter's execute-then-store window.** `IdempotencyFilter`
   resolves the lock with `GetService` on the slow path
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyFilter.cs`) and runs
   the guarded section under it with a 30s TTL and a 5s wait. A duplicate
   that cannot acquire within the wait re-checks the cache; finding nothing, it gets 409 Conflict
   rather than a second execution. A lock backend that faults is
   treated differently from a lock that is held: the action runs unguarded and the degradation is
   counted, so a Redis blip does not become a write outage. With no lock registered the
   filter falls back to its striped semaphore.

10. **Second consumer: ADC's AI scoring pass.** `ScoreEventSessionsInternalCommandHandler` takes the
    lock as a primary-constructor dependency rather than resolving it from a service scope
    (`ScoreEventSessionsInternalCommandHandler.cs`) and claims the event with
    `TryAcquireAsync(ClaimKey(eventId), ClaimTimeToLive, ClaimWait, ...)`, where the key is
    `scoring:inflight:{eventId}`, the TTL is 15 minutes and the wait is
    `TimeSpan.Zero`, so a duplicate trigger logs and reports success rather than queueing
    behind the pass already covering the same work. The `await using` on the handle releases
    on success, on failure, and by TTL when the replica is killed mid-pass.

11. **The choose-between rule.** Work that already owns a durable row uses the claim-lease: the
    outbox and the scheduler both stamp `LockedUntil` plus a `LockToken` in a conditional update whose
    predicate is the exclusion (`OutboxProcessor.Claim.cs` over the `FilterClaimable` predicate, `ScheduledJobRunner.cs`), which
    survives a Redis outage and needs no extra dependency. `IDistributedLock` is for a section whose
    state is not a row it can conditionally update: a cache entry, an external paid API call, a pass
    over rows it does not own. Inventing a row purely to hold a lease is not the answer for those, and
    neither is holding a database transaction open across the work.

12. **Adoption is these ten direct call sites plus the periodic-sweep cycle lock.** The third is ADC's question submit cap:
    `SubmitQuestionHandler` takes the lock as a constructor dependency
    (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`)
    and serializes the per-(session, user) open-question cap, whose count-then-insert is not one
    atomic statement, under a claim keyed `session-question:submit:{sessionId}:{userId}` with a 30 second TTL and a 2 second wait; a submit that cannot
    get in within the wait is answered with the same cap failure the count itself would have
    returned, so contention never surfaces as a fault. The fourth is the framework's password-reset
    token redemption: `PasswordResetTokenService` takes the lock as a constructor dependency
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordResetTokenService.cs`) and
    runs the read, compare and remove of one token under `lock:{tokenKey}` with a 10
    second TTL and a 5 second wait, so two concurrent redemptions of one token do not
    both succeed while the lock holds (best-effort per point 2: a holder paused past the TTL, or a host
    on the process-local fallback of point 7, is not excluded across replicas); a redemption that cannot take the lock is answered as an invalid token.
    The fifth is the framework's OAuth exchange-code redemption: `OAuthControllerBase` takes a
    required, non-nullable lock as its fourth primary-constructor parameter
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`) and
    always reads and burns the single-use code under `lock:{cacheKey}` with a 30 second TTL and a 5 second wait; a redeem that cannot
    take the lock is answered as an invalid code. There is no unlocked path, since
    `AddCaching` always registers a lock (`DependencyInjection.Caching.cs`, point 8). ADC's `OAuthController` passes the lock through
    (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/OAuthController.cs`).
    The sixth is Store's Stripe webhook registration: `StripeWebhookRegistrationService` runs as a
    background service on every Sales replica, and its list-then-delete-or-create reconcile is
    check-then-act on Stripe's endpoint list, not on a row it could conditionally update, so two
    replicas booting together could each mint an endpoint and hold different signing secrets. It takes
    the lock as a constructor dependency
    (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs`)
    and runs the reconcile under `stripe:webhook-registration:{expectedUrl}` with a 2 minute TTL and a 30 second wait; it re-reads the shared secret
    once the lock is held, so a replica that waited adopts the first one's mint instead of
    minting again, and a replica that cannot take the lock reads the shared secret once more and leaves
    Stripe alone. Two tests pin both branches
    (`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.Infrastructure.Tests/Services/StripeWebhookRegistrationServiceTests.cs`).
    The seventh is the framework's two-factor authenticator: `TwoFactorAuthenticator` takes the
    lock as a constructor dependency
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TwoFactor/TwoFactorAuthenticator.cs`)
    and guards two paths under one per-account key, `lock:` plus the account's step key,
    with a 10 second TTL and a 5 second wait. The time-step path runs the read,
    compare and write of the account's last accepted time step under it, so two
    concurrent submissions of one time-based code do not both pass while the lock holds; the
    recovery-code path runs its match-and-spend under the same key, so
    one recovery code is not spent twice. Both are best-effort per point 2 (a holder paused past the
    TTL, or a host on the process-local fallback of point 7, is not excluded across replicas), and a
    submission on either path that cannot take the lock is answered as an invalid code, never as a
    second success. Only the opt-in `AddTwoFactorAuthentication`
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`) registers
    `TwoFactorAuthenticator`. Store's Identity service calls it
    (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`); no host in MMCA.ADC or
    MMCA.Helpdesk does.
    The eighth is the framework's passkey challenge store: `PasskeyChallenges` (in
    `MMCA.Common.Application`) takes the lock as a constructor dependency
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Passkeys/PasskeyChallenges.cs`) with a
    10 second TTL and a 5 second wait, and takes two locks: it reads and burns a
    single-use challenge under `lock:passkeys:challenge:{flowId}`, answering a lock miss
    as no challenge to redeem, and it serializes an account's passkey deletes under
    `lock:passkeys:user:{userId}`. It is registered by the opt-in `AddPasskeys`
    (`MMCA.Common/Source/Core/MMCA.Common.Passkeys/PasskeysServiceCollectionExtensions.cs`), which
    ADC's Identity service calls
    (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`); ADC sets
    `Passkeys:Enabled` to false (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json`),
    so the site is registered there but inert.
    The ninth is the framework's role-permission edit: `PermissionRoleEditUnit` takes the lock as a
    constructor dependency
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/Administration/PermissionRoleEditUnit.cs`)
    and runs one edit of a role's stored grants under a per-role, case-folded key with a
    30 second TTL and a 5 second wait, inside one transaction, so two administrators
    editing the same role cannot each diff against rows the other is rewriting; an edit that cannot
    take the lock is answered with a `PermissionGrant.RoleBusy` conflict. Only the opt-in
    `AddStoredPermissionGrants` (`DependencyInjection.Auth.cs`) registers it. ADC's
    Identity service calls it
    (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`), and so does Store's
    (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`); no host in
    MMCA.Helpdesk does.
    The tenth is ADC's sample-data seeder: `ConferenceModuleSeeder` resolves the lock with
    `GetRequiredService`
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/ConferenceModuleSeeder.cs`) and runs
    the Conference seed under `conference:sample-seed` with a 5 minute TTL and a 2 minute wait, so
    replicas that start together on an empty database do not each add the sample rows. It takes the lock
    only when `Seeding:IncludeSampleConferenceData` is true, which the ADC AppHost sets
    (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`) and the production deployment does not;
    `SeedAsync_WithoutSampleData_TakesNoLock` pins that no lock is taken otherwise. A replica whose wait
    runs out seeds anyway, because a host must not start without its data, while a Redis fault during
    the acquire is not caught and fails the seeding.
    Beyond the direct sites, `PeriodicBackgroundService` exposes an opt-in `CycleLock`
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/PeriodicBackgroundService.cs`, `null` by default): a sweep that returns one takes it at the start of each cycle on a key naming
    the entry assembly and the service type, with a TTL of one interval and a zero wait, so other replicas that wake inside that interval skip the cycle. The turn is meant to lapse while the
    service waits for its next cycle, so its release skips the expired-lock warning of point 6 unless a
    finished cycle ran longer than the interval. A cycle that a host shutdown cancels is released
    without that warning, however long it ran. A lock store
    that faults runs the cycle anyway (fail open), which is why it is for
    idempotent work only. Five framework sweeps take an optional (nullable) lock and
    return it as their `CycleLock`: `OutboxCleanupService`
    (`Infrastructure/Persistence/Outbox/Administration/OutboxCleanupService.cs`),
    `InternalCommandCleanupService`, `RefreshSessionCleanupService`, `NotificationCleanupService`
    and `PostgreSqlDeadLetterCleanupService`. Store's `PaymentReconciliationService` instead takes a
    required, non-nullable lock
    (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Reconciliation/PaymentReconciliationService.cs`)
    and returns it as its `CycleLock` the same way, so one Sales replica per interval asks
    Stripe about stranded orders; its correctness
    rests on the rowversion token, not on the lock.
    No other MMCA.Common component takes a lock today, and nothing in MMCA.Helpdesk's own source
    does. The primitive is shipped and registered in every host that calls `AddInfrastructure`
    (the passkey site stays inert while ADC keeps `Passkeys:Enabled` false). That an application takes
    no lock of its own is the rule applied, not a gap to close: a lock is reached for only when there
    is duplicate work to collapse that persistence cannot guard (point 2), and work that owns a durable
    row takes the claim-lease instead (point 11). Store's two locks fit that rule: the Stripe
    registration is the one section whose state lives outside a row, and the reconciliation sweep's
    cycle lock only collapses duplicate Stripe calls that persistence already makes harmless. An adoption
    difference between the two apps is therefore sanctioned by points 2 and 11, and this point only
    records where the rule currently lands. ADC's
    sample-data seeder is the one exception. Events, questions and sample sessions are protected by a
    unique `SessionizeCode` index or fixed ids, but the sample speakers, sponsors, partners and
    activities are created without a fixed id or a unique key
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.cs`),
    so for those four the lock is the only guard against concurrent duplicates, although a unique key
    could enforce it. A wait that runs out, or a process-local lock, can therefore leave duplicate sample rows.
    The effect is confined to non-production sample data, and the site is not a pattern to copy.

## Rationale
- **The degraded mode had to be visible, not silent.** Registering nothing when Redis is absent would
  push a null check onto every caller, and registering a no-op lock would make a multi-replica host
  quietly non-exclusive. The warn-once fallback keeps the DI resolution total and puts one line in the
  log naming both the condition and the fix (`InProcessDistributedLock.cs`).
- **A handle makes release structural.** Returning `IAsyncDisposable?` rather than a boolean plus a
  `ReleaseAsync(key)` means the release cannot be skipped on a throw path and cannot be aimed at the
  wrong acquisition. A counter taken on entry and released in a `finally` gets both of those wrong,
  and a process killed between the two leaves the guard stuck until an operator clears it.
- **The owner token is the whole of release correctness.** Deleting without the comparison would let a
  caller whose lock already expired free the next holder's lock, which is the double execution the
  lock exists to prevent (`RedisDistributedLock.cs`).
- **Registering it beside the cache keeps one Redis decision.** The lock and the cache read the same
  `IConnectionMultiplexer` and the same key namespace, so a host has one thing to configure and the
  two degrade together rather than in different directions.
- **Single-instance Redis is the honest ceiling.** Redlock would add a quorum of independent instances
  to run, monitor and pay for, for a primitive whose contract already says the guarded section must
  survive losing exclusion.

## Trade-offs
- **Failover can hand the same key to two holders.** The lock inherits Redis's failover behavior
  (`RedisDistributedLock.cs`), so a primary loss between acquire and replicate is a window in
  which two replicas both believe they hold the key. That is why point 2 is a contract term and not a
  caveat. ADC's instance has no replica to fail over to (`highAvailability: 'Disabled'`, `MMCA.ADC/infra/main.bicep`), so there the same loss arrives by a different route: a node loss
  drops the stored lock keys, and a new caller can acquire a key whose previous holder is still
  working.
- **The fallback is correct only at one replica.** A multi-replica host with no Redis connection gets
  per-replica exclusion from `InProcessDistributedLock`, and after the first warning nothing repeats
  it. ADC's scoring handler names the condition that defeats it: Conference can scale to several replicas and the
  framework's processor polls on each of them
  (`ScoreEventSessionsInternalCommandHandler.cs`).
- **No renewal.** Nothing extends a TTL mid-section. A section that outlives its TTL silently loses
  exclusion; Redis notices only after the fact, when the release script returns 0 and the handle logs it
  (`RedisDistributedLock.cs`; a cycle lock that lapsed on schedule is not logged, point 6), and the in-process fallback cannot notice at all because it ignores
  `ttl`.
- **Waiting is polling, not notification.** Both implementations sleep and retry (50ms and 25ms, `RedisDistributedLock.cs`, `InProcessDistributedLock.cs`), so wake-up is granular and a long
  wait costs round trips: a 5s idempotency wait is up to about 100 conditional SET attempts.
- **ADC deliberately shares one key namespace across its services.** `lock:` separates locks from cache
  entries, and the cache key namespace separates hosts: an explicit `Cache:KeyPrefix` wins, otherwise the
  prefix defaults to `Application:Namespace` or, when that is unset, the host's
  `IHostEnvironment.ApplicationName` (`CacheKeyPrefix.cs`;
  `Infrastructure/Configuration/ApplicationNamespace.cs`), so by default each extracted service host gets its
  own prefix. ADC overrides that: all four ADC services set `Application:Namespace` to `adc` and the same
  `Cache:KeyPrefix` of `adc:` (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json`, and
  the same in the Identity, Engagement and Notification service hosts) and share one Redis instance
  (`MMCA.ADC/infra/main.bicep`, injected per app as `ConnectionStrings__redis`). Two ADC services choosing the
  same logical key would collide, and today only the callers' key shapes prevent it.
- **409 is a real cost to a caller.** The idempotency filter answers a duplicate whose original is
  still in flight with a conflict rather than a longer wait (`IdempotencyFilter.cs`), so the
  client has to retry. That is deliberate, but it is behavior the TTL and wait pairing tunes rather
  than removes.
- **Production evidence is thin at the edges.** Ten direct call sites and six cycle-lock sweeps
  are wired, though not all of them run in a deployed host: the passkey site is inert in ADC
  and the sample-data seeder takes no lock in production (point 12), and `PostgreSqlDeadLetterCleanupService` runs only under the PostgreSql broker
  transport (`Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`),
  which no ADC or Store service host configures. The sites that do run exercise the happy path, but
  the contract's edges (TTL loss, wait expiry, idempotent
  disposal) are exercised by unit tests against a mocked `IDatabase`
  (`Infrastructure.Tests/Concurrency/RedisDistributedLockTests.cs`) and by the
  in-process tests, not against a live Redis under failover. The behavior most likely to matter in
  production is the behavior least covered.

## Revision (2026-10-01)
Two statements no longer matched the code. First, adoption grew to four call sites: the framework's own `PasswordResetTokenService` takes `IDistributedLock` as a constructor dependency (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordResetTokenService.cs`) and serializes each token redemption under it, so point 12 and the Trade-offs consumer count now name four sites, and "no other MMCA.Common component takes a lock" now means beyond the idempotency filter and password reset. MMCA.Store and MMCA.Helpdesk still take none. Second, the cache key namespace is no longer empty by default: an unset `Cache:KeyPrefix` now falls back to `Application:Namespace` or, when that is unset, the host's `IHostEnvironment.ApplicationName` (`Infrastructure/Caching/CacheKeyPrefix.cs`, `Infrastructure/Configuration/ApplicationNamespace.cs`), and the four ADC services set an explicit shared `adc:` prefix (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json`), so the Trade-offs bullet now describes per-host separation by default that ADC deliberately overrides with one shared keyspace, rather than absent separation; the service-to-service collision risk inside ADC is unchanged. The primitive, its contract, both implementations and the choose-between rule are unchanged. `AddCaching` is now in `DependencyInjection.Caching.cs`.

## Revision (2026-10-06)
- Context: ADC's Conference, Identity and Engagement container apps no longer declare a literal
  `maxReplicas: 2`; they scale to `conferenceScaledMaxReplicas` (`MMCA.ADC/infra/main.bicep`),
  2 by default and 4 in conference mode, and only Notification keeps a fixed 2. The
  multi-replica premise is unchanged, and the Trade-offs fallback bullet now says "more than one
  replica" rather than "two replicas".
- Trade-offs: `RedisDistributedLockTests` now holds seven cases, not six.
- Anchors were re-verified against current source and re-pinned for the public API baseline,
  `AddInfrastructure`, the DI tests, the Redis release script, the scoring handler, the outbox
  claim, and the ADC Bicep Redis resource and injections.

## Revision (2026-10-07)
Re-verified against current source. The primitive, its contract, the in-process implementation, the
registration and the choose-between rule are unchanged; adoption grew by one framework call site,
and the Redis release now absorbs its own faults.
1. Point 12 and the Trade-offs consumer count now name five call sites, not four. The fifth is
   `OAuthControllerBase`, which takes an optional `IDistributedLock`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`) and,
   when given one, reads and burns the single-use exchange code under `lock:{cacheKey}`
   (10 second TTL, 5 second wait); ADC's `OAuthController` supplies it
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/OAuthController.cs`).
   MMCA.Store and MMCA.Helpdesk still take no lock and declare no `OAuthControllerBase` subclass.
2. The code references in this ADR were re-checked against the source.
3. Point 6 now records that a fault during the Redis release is caught and logged as a warning
   instead of propagating (`RedisDistributedLock.cs`), so a failed release never
   fails work that already committed; the key still expires on its TTL.

## Revision (2026-10-19)
The primitive, its contract, the registration and the choose-between rule are unchanged. One premise of
point 12 no longer held: it recorded that nothing in MMCA.Store takes a lock and called that the rule
applied, but Stores `StripeWebhookRegistrationService` is exactly the kind of section point 11 assigns
to the lock (check-then-act on external Stripe state across every Sales replica, not a row). It now
takes `IDistributedLock`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs`),
wraps the reconcile in `TryAcquireAsync` on `stripe:webhook-registration:{expectedUrl}` (2 minute TTL, 30 second wait), re-reads the shared secret after acquiring and, without the lock, adopts whatever a sibling published and makes no Stripe call
(tests at
`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.Infrastructure.Tests/Services/StripeWebhookRegistrationServiceTests.cs`). Point 12 and the Trade-offs consumer count now name six call sites; MMCA.Helpdesk still takes
none.

## Revision (2026-10-21)
Re-verified against current source. The primitive, its contract, both implementations, the registration, the
six call sites and the choose-between rule are unchanged.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The primitive, its contract, both implementations, the registration and
the choose-between rule are unchanged; adoption grew by one framework call site.
1. Point 12 and the Trade-offs consumer count now name seven call sites, not six. The seventh is
   `TwoFactorAuthenticator`, which takes `IDistributedLock` as a constructor dependency
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TwoFactor/TwoFactorAuthenticator.cs`)
   and serializes acceptance of an account's time step under `lock:{key}` (10 second TTL, 5 second wait), answering a lock miss as an invalid code. It is shipped but
   unadopted: only the opt-in `AddTwoFactorAuthentication` registers it
   (`DependencyInjection.Auth.cs`) and no host in MMCA.ADC, MMCA.Store or MMCA.Helpdesk
   calls that. The other six call sites
   are unchanged (`IdempotencyFilter.cs`, `PasswordResetTokenService.cs`, `OAuthControllerBase.cs`, `ScoreEventSessionsInternalCommandHandler.cs`, `SubmitQuestionHandler.cs`, `StripeWebhookRegistrationService.cs`); MMCA.Helpdesk still
   takes none.
2. Related now names [ADR-135](135-application-namespace-keyspace-isolation.md) as the record that
   owns the application-namespace decision the lock key namespace defaults to.
3. The code references in this ADR were re-checked against the source.
   The constructor dependency, TTL and wait of the question-submit lock (point 12) are unchanged.

## Revision (2026-10-28)
Re-verified against current source. The primitive, its contract, both implementations, the registration, the
seven call sites and the choose-between rule are unchanged.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The primitive, its contract, both implementations, the registration and
the choose-between rule are unchanged; adoption grew by one framework call site, and one existing site gained
a second guarded path and a host.
1. Point 12 and the Trade-offs consumer count now name eight call sites, not seven. The eighth is
   `PasskeyChallenges`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Passkeys/PasskeyChallenges.cs`), which
   reads and burns a single-use challenge under `lock:passkeys:challenge:{flowId}` and
   serializes an account's passkey deletes under `lock:passkeys:user:{userId}`, with a
   10 second TTL and a 5 second wait. `AddPasskeys` registers it
   (`MMCA.Common/Source/Core/MMCA.Common.Passkeys/PasskeysServiceCollectionExtensions.cs`); ADC's
   Identity service calls that (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`)
   with `Passkeys:Enabled` false (`appsettings.json`), so the site is registered but inert.
2. Point 12's two-factor site guards two paths, not one: the time-step accept and the
   recovery-code match-and-spend (`TwoFactorAuthenticator.cs`), both under the account's
   step key and both answering a lock miss as an invalid code.
3. Point 12 no longer calls the two-factor site unadopted: Store's Identity service calls
   `AddTwoFactorAuthentication`
   (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`). ADC and Helpdesk still
   do not. The closing count now says all eight sites are registered in an ADC or Store service host.
4. Point 12's `OAuthControllerBase` lock is a nullable fourth primary-constructor parameter
   (`OAuthControllerBase.cs`) beside a three-argument protected constructor that passes none; the behavior is unchanged.
5. Trade-offs: the failover bullet now notes that ADC's Redis runs with
   `highAvailability: 'Disabled'` (`MMCA.ADC/infra/main.bicep`), so there a node loss drops the
   lock keys rather than failing over.
6. Context: the scoring handler's remarks now name "one paid AI model call per session"
   (`ScoreEventSessionsInternalCommandHandler.cs`), not an Anthropic call.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The primitive, its contract, both implementations, the registration and
the choose-between rule are unchanged; adoption grew past the recorded eight sites, and the OAuth site lost
its optional form.
1. Point 12 no longer says "exactly these eight call sites". The ninth direct site is
   `PermissionRoleEditUnit`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/Administration/PermissionRoleEditUnit.cs`),
   which serializes one role's grant edit under a per-role key (30 second TTL, 5 second
   wait) and answers a lock miss with a `PermissionGrant.RoleBusy` conflict.
2. Point 12 now records the opt-in `CycleLock` of `PeriodicBackgroundService`
   (`Infrastructure/Hosting/Background/PeriodicBackgroundService.cs`): one turn per interval
   across replicas, TTL of one interval and zero wait, failing open. Five
   framework cleanup sweeps return it (for example `OutboxCleanupService.cs`), and so does
   Store's `PaymentReconciliationService`, from a required rather than optional lock
   (`PaymentReconciliationService.cs`), so Store's
   Stripe registration is no longer its one lock and the closing sentence that said so is rewritten.
   The Trade-offs bullet that called eight consumers a thin evidence base now counts nine direct
   sites and six cycle-lock sweeps, noting that the passkey site and the PostgreSql dead-letter
   sweep do not run in any deployed ADC or Store host; the edge-case coverage gap it records is
   unchanged. Point 12 also names the opt-in `AddStoredPermissionGrants` that registers the ninth
   site and the ADC and Store Identity hosts that call it.
3. Point 12's `OAuthControllerBase` lock is a required, non-nullable fourth primary-constructor
   parameter (`OAuthControllerBase.cs`); the three-argument constructor and the unlocked
   read-then-burn path are gone, so every redeem runs under the lock.
4. The code references in this ADR were re-checked against the source.
   `CacheKeyNamespace.Qualify` resolves its default namespace through `ApplicationNamespace.Resolve`
   (`ApplicationNamespace.cs`).

## Revision (2026-12-08)
Re-verified against current source. The primitive, its contract, both implementations, the registration, the
nine direct call sites, the cycle lock and the choose-between rule are unchanged. The outbox claim-lease now
lives in a partial file of `OutboxProcessor`.
1. The code references in this ADR were re-checked against the source.
   `ClaimEligibleAsync` is in `Persistence/Outbox/Processing/OutboxProcessor.Claim.cs` (called from
   `OutboxProcessor.cs`), and its conditional `ExecuteUpdateAsync` stamps `LockedUntil` and `LockToken`.

## Revision (2026-12-18)
Re-verified against current source. The primitive, its contract, both implementations, the registration, the
nine direct call sites, the cycle lock and the choose-between rule are unchanged.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)
MMCA.Common v1.354.0. The primitive, its implementations and the call sites are unchanged. The OAuth exchange-code
redemption holds its lock for up to 30 seconds instead of 10
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`): for an account with a
second factor the section also checks the code, counts a wrong one and opens the session
([ADR-036](036-external-oauth-login.md)), and a lease that ended early would let two calls spend one sign-in.

## Revision (2027-01-01)
Re-verified against current source. The contract, the in-process implementation, the registration, the nine
previously recorded direct call sites and the choose-between rule are unchanged; adoption grew by one ADC
call site, and the Redis implementation gained an outage guard and a silent release for a planned lapse.
1. Point 12 and the Trade-offs consumer count now name ten direct call sites, not nine. The tenth is
   `ConferenceModuleSeeder`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/ConferenceModuleSeeder.cs`), which takes
   `conference:sample-seed` (5 minute TTL, 2 minute wait) only when sample data is on. Point 12 records it
   as the one exception to points 2 and 11: for sample speakers, sponsors, partners and activities the
   lock is the only guard against duplicates. Production takes no lock there.
2. Point 6 now records that acquire and release go through `RedisOutageGuard`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Redis/RedisOutageGuard.cs`, MMCA.Common v1.352.0),
   so during an outage most commands fail at once instead of each waiting for the client timeout.
3. Points 6 and 12 and the no-renewal trade-off now say that the expired-lock warning is skipped when a
   `CycleLock` turn lapses on schedule (`ILapsingLockHandle`, MMCA.Common v1.362.0). On
   Redis, a finished cycle that outlasted its interval is still reported, and so is a direct call site
   that outlives its TTL; a cycle cancelled by a host shutdown is not.
4. Context and the fallback trade-off now say that the services can scale to more than one replica, since
   each declares `minReplicas: 1` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`).
5. Trade-offs no longer restates the number of cases in `RedisDistributedLockTests`; the Redis
   edge cases are still tested only against a mocked `IDatabase`.

## Related
[ADR-017](017-request-idempotency.md) (the HTTP idempotency filter, the first consumer, whose
409-on-lock-miss this record explains), [ADR-026](026-caching-strategy.md) (the cache registration
this lock is registered beside, and the source of the `IConnectionMultiplexer` and key namespace it
shares), [ADR-003](003-outbox-dual-dispatch.md) (the outbox claim-lease: the row-based alternative for
durable queue work), [ADR-074](074-recurring-job-scheduler.md) (the scheduler, which applies that same
claim-lease to cron rows), [ADR-052](052-background-job-execution.md) (in-process background work,
which is per-replica by design and names a distributed lock as the point at which it should become a
real job), [ADR-006](006-database-per-service.md) (database-per-service, which is why a shared database
is not itself the exclusion boundary), [ADR-135](135-application-namespace-keyspace-isolation.md)
(One Application Namespace Isolates Shared Infrastructure Keyspaces: the record that owns the
application-namespace decision the lock key namespace defaults to).
