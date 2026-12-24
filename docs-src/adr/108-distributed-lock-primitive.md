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

## Context
Both deployed apps run more than one replica of every service. ADC's Conference container app
(`MMCA.ADC/infra/main.bicep:2974`) scales with `minReplicas: 1` and
`maxReplicas: conferenceScaledMaxReplicas` (scale at `:3133`), which is 2 by default and 4 in
conference mode (`:245`); Identity and Engagement scale the same way (`:2966`, `:3299`) and
Notification at a fixed `maxReplicas: 2` (`:3499`). Anything in the framework that
relies on "only one of these runs at a time" therefore runs once per replica unless the exclusion
lives somewhere all the replicas can see.

The in-process tools do not reach that far. A `SemaphoreSlim`, or the striped `KeyedSemaphoreStripe`
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Concurrency/KeyedSemaphoreStripe.cs:22`), serializes
callers inside one process only. The framework already had a second, stronger answer for durable
queue work: a database claim-lease. `OutboxProcessor` stamps `LockedUntil` and a `LockToken` in a
conditional `ExecuteUpdateAsync` so exactly one replica wins a row
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Claim.cs:32`,
claim at `:55-63`), and `ScheduledJobRunner` does the same on `ScheduledJobEntry`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobRunner.cs:448`, claim at
`:475-481`). That pattern needs a row to claim.

Some critical sections have no such row. The API idempotency filter's window between executing an
action and storing its response is guarded by a cache entry, not a database row (ADR-017, ADR-026):
two duplicates landing on different replicas both miss the cache, both execute, and the second
overwrites the first's stored response. ADC's AI scoring pass reaches the same place from the other
side: it runs as a durable internal command (ADR-114), so each trigger does own a claimable row, but
two rows for the same event can be claimed by different replicas at the same time, and each pass
issues one paid AI model call per session
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs:15-23`).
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
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/IDistributedLock.cs:30`) exposes only
   `TryAcquireAsync(string key, TimeSpan ttl, TimeSpan wait, CancellationToken)` returning
   `Task<IAsyncDisposable?>` (`:59-63`). The interface is public and frozen in the API baseline
   (`Application/PublicAPI.Shipped.txt:630-631`); both implementations are `internal sealed` in
   Infrastructure, so a consumer binds to the contract and never to a backend.

2. **Best-effort, stated on the type.** The contract documents itself as "a best-effort lock, not a
   consensus protocol": a holder paused past its time-to-live loses the lock without knowing it, so
   the guarded section must stay correct (if slower or duplicated) when exclusion is lost, and the
   lock is to be used "to collapse duplicate work, never as the only guard on a correctness invariant
   that persistence can enforce" (`IDistributedLock.cs:24-27`).

3. **Non-reentrant, by contract.** A caller that already holds `key` and asks again waits for itself
   and then fails to acquire (`:20-22`). There is no re-entry counter and no owner affinity.

4. **The TTL is the crash guard; the wait bounds the caller.** `ttl` is how long the lock survives
   without an explicit release, sized comfortably above the section's expected duration because work
   that outlives it is no longer protected (`:37-42`). `wait` is how long to block for a current
   holder, with `TimeSpan.Zero` making the call a single non-blocking attempt (`:43-46`). A `null`
   return means the lock was still held elsewhere when the wait elapsed (`:48-53`).

5. **Release is owner-scoped and idempotent.** A handle releases only the acquisition it represents;
   disposing a handle whose TTL already expired is a no-op rather than a release of the new holder's
   lock, and disposal is idempotent (`:55-57`). Callers dispose inside an `await using`, so release
   happens even when the guarded work throws.

6. **Redis implementation: conditional SET plus a compare-and-delete script.** `RedisDistributedLock`
   (`Infrastructure/Concurrency/RedisDistributedLock.cs:24`) acquires with a single
   `StringSetAsync(..., ttl, keepTtl: false, When.NotExists, ...)` (`:66-68`) carrying a
   per-acquisition random token (`:59`). Release evaluates a Lua script that deletes the key only when
   its stored value still equals that token (`:36-37`, run at `:113-115`), which is what makes the
   release owner-scoped. A result of 0 means the holder's TTL had already lapsed, and it is logged as
   a warning that the section was not exclusive for all of it (`:84`, `:117-122`). A fault during
   release (a Redis exception or timeout) is caught and logged as a warning rather than thrown
   (`:87-88`, `:124-129`): the release runs after the guarded work has already committed, and the
   key expires on its own TTL, so a failed release never turns completed work into a failure
   (`:106-110`). Keys carry a
   `lock:` prefix so locks cannot collide with cache entries in a shared instance (`:30`), qualified
   by the same cache key namespace the cache uses (`:55`, `CacheKeyNamespace.Qualify` at
   `Infrastructure/Caching/CacheKeyPrefix.cs:164`). Waiting polls every 50ms (`:40`). Single-instance
   semantics are deliberate: "this is the one-Redis lock, not Redlock" (`:19-23`).

7. **The fallback is process-local and says so once.** With no Redis client registered,
   `InProcessDistributedLock` (`Infrastructure/Concurrency/InProcessDistributedLock.cs:31`) serializes
   through a `ConcurrentDictionary` keyed on the exact key (`:36`, `:61`), polling every 25ms (`:34`).
   `ttl` is accepted and ignored: the holder is a task in this process, and if the process dies the
   table dies with it (`:26-29`). The first acquisition logs one warning naming the degradation and
   the fix (`:52-55`, message at `:75`), latched through `Interlocked` so a steady state warns once
   rather than per request (`:38-39`). It keys on the exact key rather than on hashed stripes because
   a bounded wait would turn stripe false-sharing into a spurious "held elsewhere" for a key nobody
   holds (`:18-25`).

8. **Registration rides with the cache, and is unconditional.** `AddCaching`
   (`Infrastructure/DependencyInjection.Caching.cs:29`, reached from `AddInfrastructure` at
   `Infrastructure/DependencyInjection.cs:153`) `TryAddSingleton`s an `IDistributedLock` (`DependencyInjection.Caching.cs:118`):
   `RedisDistributedLock` when an `IConnectionMultiplexer` resolves (`DependencyInjection.Caching.cs:120-127`),
   `InProcessDistributedLock` otherwise (`DependencyInjection.Caching.cs:129-131`).
   `TryAdd` means a host that registered its own implementation first keeps it. Both branches are
   asserted (`Infrastructure.Tests/DependencyInjectionTests.cs:103-105`, `:116-118`). In production the
   multiplexer comes from `AddRedisCaching`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs:70`, client at
   `:78`), which is itself a no-op when no connection string is configured (`:72-74`).

9. **First consumer: the idempotency filter's execute-then-store window.** `IdempotencyFilter`
   resolves the lock with `GetService` on the slow path
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyFilter.cs:154`) and runs
   the guarded section under it (`:258`, acquired at `:269-271`) with a 30s TTL (`:101`) and a 5s wait (`:108`). A duplicate
   that cannot acquire within the wait re-checks the cache; finding nothing, it gets 409 Conflict
   rather than a second execution (`:281-293`, result at `:321`). A lock backend that faults is
   treated differently from a lock that is held: the action runs unguarded and the degradation is
   counted, so a Redis blip does not become a write outage (`:273-279`). With no lock registered the
   filter falls back to its striped semaphore (`:157`, stripe at `:94`).

10. **Second consumer: ADC's AI scoring pass.** `ScoreEventSessionsInternalCommandHandler` takes the
    lock as a primary-constructor dependency rather than resolving it from a service scope
    (`ScoreEventSessionsInternalCommandHandler.cs:55`) and claims the event with
    `TryAcquireAsync(ClaimKey(eventId), ClaimTimeToLive, ClaimWait, ...)` (`:84-86`), where the key is
    `scoring:inflight:{eventId}` (`:121-122`), the TTL is 15 minutes (`:66`) and the wait is
    `TimeSpan.Zero` (`:73`), so a duplicate trigger logs and reports success rather than queueing
    behind the pass already covering the same work (`:88-92`). The `await using` on the handle releases
    on success, on failure, and by TTL when the replica is killed mid-pass.

11. **The choose-between rule.** Work that already owns a durable row uses the claim-lease: the
    outbox and the scheduler both stamp `LockedUntil` plus a `LockToken` in a conditional update whose
    predicate is the exclusion (`OutboxProcessor.Claim.cs:55-63` over the `FilterClaimable` predicate
    at `:111`, `ScheduledJobRunner.cs:475-481`), which
    survives a Redis outage and needs no extra dependency. `IDistributedLock` is for a section whose
    state is not a row it can conditionally update: a cache entry, an external paid API call, a pass
    over rows it does not own. Inventing a row purely to hold a lease is not the answer for those, and
    neither is holding a database transaction open across the work.

12. **Adoption is these nine direct call sites plus the periodic-sweep cycle lock.** The third is ADC's question submit cap:
    `SubmitQuestionHandler` takes the lock as a constructor dependency
    (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs:36`)
    and serializes the per-(session, user) open-question cap, whose count-then-insert is not one
    atomic statement, under a claim keyed `session-question:submit:{sessionId}:{userId}` (`:116-117`,
    taken at `:156-157`) with a 30 second TTL (`:51`) and a 2 second wait (`:59`); a submit that cannot
    get in within the wait is answered with the same cap failure the count itself would have
    returned, so contention never surfaces as a fault. The fourth is the framework's password-reset
    token redemption: `PasswordResetTokenService` takes the lock as a constructor dependency
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordResetTokenService.cs:38`) and
    runs the read, compare and remove of one token under `lock:{tokenKey}` (taken at `:112`) with a 10
    second TTL (`:43`) and a 5 second wait (`:45`), so two concurrent redemptions of one token do not
    both succeed while the lock holds (best-effort per point 2: a holder paused past the TTL, or a host
    on the process-local fallback of point 7, is not excluded across replicas); a redemption that cannot take the lock is answered as an invalid token (`:114`).
    The fifth is the framework's OAuth exchange-code redemption: `OAuthControllerBase` takes a
    required, non-nullable lock as its fourth primary-constructor parameter
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs:61`) and
    always reads and burns the single-use code under `lock:{cacheKey}` (taken at `:359-361`, redeemed
    at `:367-370`) with a 30 second TTL (`:89`) and a 5 second wait (`:90`); a redeem that cannot
    take the lock is answered as an invalid code (`:362-365`). There is no unlocked path, since
    `AddCaching` always registers a lock (`DependencyInjection.Caching.cs:118`, point 8). ADC's `OAuthController` passes the lock through
    (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/OAuthController.cs:25`).
    The sixth is Store's Stripe webhook registration: `StripeWebhookRegistrationService` runs as a
    background service on every Sales replica, and its list-then-delete-or-create reconcile is
    check-then-act on Stripe's endpoint list, not on a row it could conditionally update, so two
    replicas booting together could each mint an endpoint and hold different signing secrets. It takes
    the lock as a constructor dependency
    (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs:52`)
    and runs the reconcile under `stripe:webhook-registration:{expectedUrl}` (`:248`, taken at
    `:147-149`) with a 2 minute TTL (`:69`) and a 30 second wait (`:76`); it re-reads the shared secret
    once the lock is held (`:164`), so a replica that waited adopts the first one's mint instead of
    minting again, and a replica that cannot take the lock reads the shared secret once more and leaves
    Stripe alone (`:151-159`). Two tests pin both branches
    (`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.Infrastructure.Tests/Services/StripeWebhookRegistrationServiceTests.cs:185`,
    `:224`).
    The seventh is the framework's two-factor authenticator: `TwoFactorAuthenticator` takes the
    lock as a constructor dependency
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TwoFactor/TwoFactorAuthenticator.cs:49`)
    and guards two paths under one per-account key, `lock:` plus the account's step key (`:156-157`),
    with a 10 second TTL (`:51`) and a 5 second wait (`:53`). The time-step path runs the read,
    compare and write of the account's last accepted time step under it (`:176-178`), so two
    concurrent submissions of one time-based code do not both pass while the lock holds; the
    recovery-code path runs its match-and-spend under the same key (`:117`, taken at `:122-124`), so
    one recovery code is not spent twice. Both are best-effort per point 2 (a holder paused past the
    TTL, or a host on the process-local fallback of point 7, is not excluded across replicas), and a
    submission on either path that cannot take the lock is answered as an invalid code, never as a
    second success (`:179-182`, `:125-128`). Only the opt-in `AddTwoFactorAuthentication`
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs:49`) registers
    `TwoFactorAuthenticator` (`:68`). Store's Identity service calls it
    (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:97`); no host in MMCA.ADC or
    MMCA.Helpdesk does.
    The eighth is the framework's passkey challenge store: `PasskeyChallenges` (in
    `MMCA.Common.Application`) takes the lock as a constructor dependency
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Passkeys/PasskeyChallenges.cs:21`) with a
    10 second TTL (`:31`) and a 5 second wait (`:32`), and takes two locks: it reads and burns a
    single-use challenge under `lock:passkeys:challenge:{flowId}` (`:63-64`), answering a lock miss
    as no challenge to redeem (`:65-69`), and it serializes an account's passkey deletes under
    `lock:passkeys:user:{userId}` (`:92-94`). It is registered by the opt-in `AddPasskeys`
    (`MMCA.Common/Source/Core/MMCA.Common.Passkeys/PasskeysServiceCollectionExtensions.cs:51`), which
    ADC's Identity service calls
    (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:174`); ADC sets
    `Passkeys:Enabled` to false (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json:131`),
    so the site is registered there but inert.
    The ninth is the framework's role-permission edit: `PermissionRoleEditUnit` takes the lock as a
    constructor dependency
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/Administration/PermissionRoleEditUnit.cs:22`)
    and runs one edit of a role's stored grants under a per-role, case-folded key (`:70-71`) with a
    30 second TTL (`:28`) and a 5 second wait (`:31`), inside one transaction, so two administrators
    editing the same role cannot each diff against rows the other is rewriting; an edit that cannot
    take the lock is answered with a `PermissionGrant.RoleBusy` conflict (`:51-61`). Only the opt-in
    `AddStoredPermissionGrants` (`DependencyInjection.Auth.cs:185`) registers it (`:207`). ADC's
    Identity service calls it
    (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:233`), and so does Store's
    (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:112`); no host in
    MMCA.Helpdesk does.
    Beyond the direct sites, `PeriodicBackgroundService` exposes an opt-in `CycleLock`
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/PeriodicBackgroundService.cs:55`,
    `null` by default): a sweep that returns one takes it at the start of each cycle on a key naming
    the entry assembly and the service type (`:62-63`), with a TTL of one interval and a zero wait
    (`:165-167`), so other replicas that wake inside that interval skip the cycle (`:181-185`), and a
    lock store that faults runs the cycle anyway (fail open, `:173-179`), which is why it is for
    idempotent work only (`:20-26`). Five framework sweeps take an optional (nullable) lock and
    return it as their `CycleLock`: `OutboxCleanupService`
    (`Infrastructure/Persistence/Outbox/Administration/OutboxCleanupService.cs:57`, `:85`),
    `InternalCommandCleanupService`, `RefreshSessionCleanupService`, `NotificationCleanupService`
    and `PostgreSqlDeadLetterCleanupService`. Store's `PaymentReconciliationService` instead takes a
    required, non-nullable lock
    (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Reconciliation/PaymentReconciliationService.cs:95`)
    and returns it as its `CycleLock` the same way (`:114`), so one Sales replica per interval asks
    Stripe about stranded orders; its correctness
    rests on the rowversion token, not on the lock (`:85-88`, `:108-113`).
    No other MMCA.Common component takes a lock today, and nothing in MMCA.Helpdesk's own source
    does. The primitive is shipped and registered in every host that calls `AddInfrastructure`
    (the passkey site stays inert while ADC keeps `Passkeys:Enabled` false). That an application takes
    no lock of its own is the rule applied, not a gap to close: a lock is reached for only when there
    is duplicate work to collapse that persistence cannot guard (point 2), and work that owns a durable
    row takes the claim-lease instead (point 11). Store's two locks fit that rule: the Stripe
    registration is the one section whose state lives outside a row, and the reconciliation sweep's
    cycle lock only collapses duplicate Stripe calls that persistence already makes harmless. An
    adoption difference between the two apps is therefore sanctioned by points 2 and 11, and this
    point only records where the rule currently lands.

## Rationale
- **The degraded mode had to be visible, not silent.** Registering nothing when Redis is absent would
  push a null check onto every caller, and registering a no-op lock would make a multi-replica host
  quietly non-exclusive. The warn-once fallback keeps the DI resolution total and puts one line in the
  log naming both the condition and the fix (`InProcessDistributedLock.cs:75`).
- **A handle makes release structural.** Returning `IAsyncDisposable?` rather than a boolean plus a
  `ReleaseAsync(key)` means the release cannot be skipped on a throw path and cannot be aimed at the
  wrong acquisition. A counter taken on entry and released in a `finally` gets both of those wrong,
  and a process killed between the two leaves the guard stuck until an operator clears it.
- **The owner token is the whole of release correctness.** Deleting without the comparison would let a
  caller whose lock already expired free the next holder's lock, which is the double execution the
  lock exists to prevent (`RedisDistributedLock.cs:32-37`).
- **Registering it beside the cache keeps one Redis decision.** The lock and the cache read the same
  `IConnectionMultiplexer` and the same key namespace, so a host has one thing to configure and the
  two degrade together rather than in different directions.
- **Single-instance Redis is the honest ceiling.** Redlock would add a quorum of independent instances
  to run, monitor and pay for, for a primitive whose contract already says the guarded section must
  survive losing exclusion.

## Trade-offs
- **Failover can hand the same key to two holders.** The lock inherits Redis's failover behavior
  (`RedisDistributedLock.cs:19-23`), so a primary loss between acquire and replicate is a window in
  which two replicas both believe they hold the key. That is why point 2 is a contract term and not a
  caveat. ADC's instance has no replica to fail over to (`highAvailability: 'Disabled'`,
  `MMCA.ADC/infra/main.bicep:2186`), so there the same loss arrives by a different route: a node loss
  drops the stored lock keys, and a new caller can acquire a key whose previous holder is still
  working.
- **The fallback is correct only at one replica.** A multi-replica host with no Redis connection gets
  per-replica exclusion from `InProcessDistributedLock`, and after the first warning nothing repeats
  it. ADC's scoring handler names the condition that defeats it: Conference runs more than one replica and the
  framework's processor polls on each of them
  (`ScoreEventSessionsInternalCommandHandler.cs:17-19`).
- **No renewal.** Nothing extends a TTL mid-section. A section that outlives its TTL silently loses
  exclusion; Redis notices only after the fact, when the release script returns 0 and logs
  (`RedisDistributedLock.cs:84`), and the in-process fallback cannot notice at all because it ignores
  `ttl`.
- **Waiting is polling, not notification.** Both implementations sleep and retry (50ms and 25ms,
  `RedisDistributedLock.cs:40`, `InProcessDistributedLock.cs:34`), so wake-up is granular and a long
  wait costs round trips: a 5s idempotency wait is up to about 100 conditional SET attempts.
- **ADC deliberately shares one key namespace across its services.** `lock:` separates locks from
  cache entries, and the cache key namespace separates hosts: an explicit `Cache:KeyPrefix` wins,
  otherwise the prefix defaults to `Application:Namespace` or, when that is unset, the host's
  `IHostEnvironment.ApplicationName` (`CacheKeyPrefix.cs:116-131`, explicit prefix at `:120-124`;
  `Infrastructure/Configuration/ApplicationNamespace.cs:60`), so by default each extracted service
  host gets its own prefix. ADC overrides that: all four ADC services set `Application:Namespace` to
  `adc` and the same `Cache:KeyPrefix` of `adc:`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json:49`, `:56`, and the same in the
  Identity, Engagement and Notification service hosts) and share one Redis instance
  (`MMCA.ADC/infra/main.bicep:2178`, injected per app as `ConnectionStrings__redis` at `:2760`,
  `:3055`, `:3213`, `:3392`). Two ADC
  services choosing the same logical key would collide, and today only the callers' key shapes
  prevent it.
- **409 is a real cost to a caller.** The idempotency filter answers a duplicate whose original is
  still in flight with a conflict rather than a longer wait (`IdempotencyFilter.cs:281-293`), so the
  client has to retry. That is deliberate, but it is behavior the TTL and wait pairing tunes rather
  than removes.
- **Production evidence is thin at the edges.** Nine direct call sites and six cycle-lock sweeps
  are wired, though not all of them run in a deployed host: the passkey site is inert in ADC
  (point 12), and `PostgreSqlDeadLetterCleanupService` runs only under the PostgreSql broker
  transport (`Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs:102-108`),
  which no ADC or Store service host configures. The sites that do run exercise the happy path, but
  the contract's edges (TTL loss, wait expiry, idempotent
  disposal) are exercised by unit tests against a mocked `IDatabase`
  (`Infrastructure.Tests/Concurrency/RedisDistributedLockTests.cs:60-202`, seven cases) and by the
  in-process tests, not against a live Redis under failover. The behavior most likely to matter in
  production is the behavior least covered.

## Revision (2026-10-01)
Two statements no longer matched the code. First, adoption grew to four call sites: the framework's
own `PasswordResetTokenService` takes `IDistributedLock` as a constructor dependency
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordResetTokenService.cs:36`) and
serializes each token redemption under it (`:106-117`), so point 12 and the Trade-offs consumer count
now name four sites, and "no other MMCA.Common component takes a lock" now means beyond the
idempotency filter and password reset. MMCA.Store and MMCA.Helpdesk still take none. Second, the cache
key namespace is no longer empty by default: an unset `Cache:KeyPrefix` now falls back to
`Application:Namespace` or, when that is unset, the host's `IHostEnvironment.ApplicationName` (`Infrastructure/Caching/CacheKeyPrefix.cs:73-88`,
`Infrastructure/Configuration/ApplicationNamespace.cs:53-68`), and the four ADC services set an
explicit shared `adc:` prefix (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json:45`),
so the Trade-offs bullet now describes per-host separation by default that ADC deliberately
overrides with one shared keyspace, rather than absent separation; the
service-to-service collision risk inside ADC is unchanged. The primitive, its contract, both
implementations and the choose-between rule are unchanged. Anchors were re-pinned for `AddCaching`
(now in `DependencyInjection.Caching.cs`), the idempotency filter, the scoring handler, the
scheduler claim, `CacheKeyNamespace.Qualify`, the `IDistributedLock` remarks, the public API
baseline and the ADC Bicep replica and Redis declarations.

## Revision (2026-10-06)
- Context: ADC's Conference, Identity and Engagement container apps no longer declare a literal
  `maxReplicas: 2`; they scale to `conferenceScaledMaxReplicas` (`MMCA.ADC/infra/main.bicep:191`),
  2 by default and 4 in conference mode, and only Notification keeps a fixed 2 (`:2341`). The
  multi-replica premise is unchanged, and the Trade-offs fallback bullet now says "more than one
  replica" rather than "two replicas".
- Trade-offs: `RedisDistributedLockTests` now holds seven cases (`:60` to `:202`), not six; the old
  `:22-40` range was fixture setup.
- Anchors were re-verified against current source and re-pinned for the public API baseline,
  `AddInfrastructure`, the DI tests, the Redis release script, the scoring handler, the outbox
  claim, and the ADC Bicep Redis resource and injections.

## Revision (2026-10-07)
Re-verified against current source. The primitive, its contract, the in-process implementation, the
registration and the choose-between rule are unchanged; adoption grew by one framework call site,
and the Redis release now absorbs its own faults.
1. Point 12 and the Trade-offs consumer count now name five call sites, not four. The fifth is
   `OAuthControllerBase`, which takes an optional `IDistributedLock`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs:54`) and,
   when given one, reads and burns the single-use exchange code under `lock:{cacheKey}`
   (`:253-264`, 10 second TTL at `:80`, 5 second wait at `:81`); ADC's `OAuthController` supplies it
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/OAuthController.cs:25`).
   MMCA.Store and MMCA.Helpdesk still take no lock and declare no `OAuthControllerBase` subclass.
2. Anchors re-verified against current source: the public API baseline
   (`Application/PublicAPI.Shipped.txt:321-322`), the outbox claim (`OutboxProcessor.cs:330`,
   conditional update at `:357-361`), and the ADC Bicep Conference app (`main.bicep:1922`), its scale
   (`:2067`), `conferenceScaledMaxReplicas` (`:192`), the Identity and Engagement scale lines
   (`:1914`, `:2202`), Notification's fixed ceiling (`:2388`), the Redis resource (`:1434`) and its
   per-app `ConnectionStrings__redis` environment injections (`:1759`, `:1999`, `:2136`, `:2290`).
3. Point 6 now records that a fault during the Redis release is caught and logged as a warning
   instead of propagating (`RedisDistributedLock.cs:87-88`, `:124-129`), so a failed release never
   fails work that already committed; the key still expires on its TTL.

## Revision (2026-10-19)
The primitive, its contract, the registration and the choose-between rule are unchanged. One premise of
point 12 no longer held: it recorded that nothing in MMCA.Store takes a lock and called that the rule
applied, but Stores `StripeWebhookRegistrationService` is exactly the kind of section point 11 assigns
to the lock (check-then-act on external Stripe state across every Sales replica, not a row). It now
takes `IDistributedLock`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs:52`),
wraps the reconcile in `TryAcquireAsync` on `stripe:webhook-registration:{expectedUrl}` (`:143-145`,
`:248`; 2 minute TTL at `:69`, 30 second wait at `:76`), re-reads the shared secret after acquiring
(`:160`) and, without the lock, adopts whatever a sibling published and makes no Stripe call
(`:147-155`; tests at
`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.Infrastructure.Tests/Services/StripeWebhookRegistrationServiceTests.cs:221`,
`:260`). Point 12 and the Trade-offs consumer count now name six call sites; MMCA.Helpdesk still takes
none.

## Revision (2026-10-21)
Re-verified against current source. The primitive, its contract, both implementations, the
registration, the six call sites and the choose-between rule are unchanged; only anchors moved.
1. Anchors re-verified against current source:
   - Registration: `TryAddSingleton<IDistributedLock>` at `DependencyInjection.Caching.cs:88`, the
     Redis branch at `:91-96` and the in-process fallback at `:99-101`.
   - Outbox claim-lease: `ClaimEligibleAsync` at `OutboxProcessor.cs:343`, its conditional
     `ExecuteUpdateAsync` stamping `LockedUntil` and `LockToken` at `:370-374`, over the predicate
     from `FilterClaimable` (`:422`) or `FilterUnblocked` (`:437`) chosen at `:366-368`.
   - Question submit (point 12): the lock constructor dependency at `SubmitQuestionHandler.cs:35`,
     the claim key at `:114`, the acquisition at `:153-154`, the 30 second TTL at `:50` and the
     2 second wait at `:58`.
   - ADC Bicep: the Conference app at `MMCA.ADC/infra/main.bicep:2078` with its scale at `:2223`,
     the Identity and Engagement scale lines at `:2070` and `:2358`, Notification's fixed
     `maxReplicas: 2` at `:2544`, the Redis resource at `:1584`, and the per-app
     `ConnectionStrings__redis` injections at `:1909`, `:2155`, `:2292` and `:2446`;
     `conferenceScaledMaxReplicas` stays at `:192`.

## Revision (2026-10-26)
Re-verified against current source. The primitive, its contract, both implementations, the
registration and the choose-between rule are unchanged; adoption grew by one framework call site,
and several anchors moved.
1. Point 12 and the Trade-offs consumer count now name seven call sites, not six. The seventh is
   `TwoFactorAuthenticator`, which takes `IDistributedLock` as a constructor dependency
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TwoFactor/TwoFactorAuthenticator.cs:45`)
   and serializes acceptance of an account's time step under `lock:{key}` (`:131`; 10 second TTL at
   `:47`, 5 second wait at `:49`), answering a lock miss as an invalid code. It is shipped but
   unadopted: only the opt-in `AddTwoFactorAuthentication` registers it
   (`DependencyInjection.Auth.cs:40`, `:51`) and no host in MMCA.ADC, MMCA.Store or MMCA.Helpdesk
   calls that. The other six call sites
   are unchanged (`IdempotencyFilter.cs:251`, `PasswordResetTokenService.cs:36`,
   `OAuthControllerBase.cs:54`, `ScoreEventSessionsInternalCommandHandler.cs:49`,
   `SubmitQuestionHandler.cs:35`, `StripeWebhookRegistrationService.cs:52`); MMCA.Helpdesk still
   takes none.
2. Related now names [ADR-135](135-application-namespace-keyspace-isolation.md) as the record that
   owns the application-namespace decision the lock key namespace defaults to.
3. Anchors re-verified against current source:
   - Question submit (point 12): the claim key at `SubmitQuestionHandler.cs:109-110` and the
     acquisition at `:150`; the constructor dependency (`:35`), TTL (`:50`) and wait (`:58`) are
     unchanged.
   - Outbox claim-lease: `ClaimEligibleAsync` at `OutboxProcessor.cs:345` (called at `:232`), its
     predicate chosen at `:368-370` and the conditional `ExecuteUpdateAsync` at `:373-375`. The
     scheduler claim stays at `ScheduledJobRunner.cs:410` with its predicate and update at
     `:437-445`.
   - ADC Bicep: the Conference app at `MMCA.ADC/infra/main.bicep:2114` with its scale at `:2259`,
     the Identity and Engagement scale lines at `:2106` and `:2394`, Notification's fixed
     `maxReplicas: 2` at `:2580`, the Redis resource at `:1620`, and the per-app
     `ConnectionStrings__redis` injections at `:1945`, `:2191`, `:2328` and `:2482`;
     `conferenceScaledMaxReplicas` stays at `:192`.

## Revision (2026-10-28)
Re-verified against current source. The primitive, its contract, both implementations, the
registration, the seven call sites and the choose-between rule are unchanged; only anchors moved.
1. Anchors re-verified against current source:
   - Registration (point 8): `AddCaching` at `DependencyInjection.Caching.cs:27`, its
     `TryAddSingleton<IDistributedLock>` at `:104`, the Redis branch at `:107-112` and the
     in-process fallback at `:115-117`. They moved with the `RedisOutputCacheOptions` `InstanceName`
     `PostConfigure` block now at `:66-73`. `AddInfrastructure` still reaches it at
     `DependencyInjection.cs:140`.
   - ADC Bicep (Context, Trade-offs): the Conference app at `MMCA.ADC/infra/main.bicep:2111` with
     its scale at `:2256`, the Identity and Engagement scale lines at `:2103` and `:2391`,
     Notification's fixed `maxReplicas: 2` at `:2577`, the Redis resource at `:1617`, and the
     per-app `ConnectionStrings__redis` injections at `:1942`, `:2188`, `:2325` and `:2479`;
     `conferenceScaledMaxReplicas` stays at `:192`.

## Revision (2026-11-23)
Re-verified against current source. The primitive, its contract, both implementations, the
registration and the choose-between rule are unchanged; adoption grew by one framework call site,
one existing site gained a second guarded path and a host, and most anchors moved.
1. Point 12 and the Trade-offs consumer count now name eight call sites, not seven. The eighth is
   `PasskeyChallenges`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Passkeys/PasskeyChallenges.cs:21`), which
   reads and burns a single-use challenge under `lock:passkeys:challenge:{flowId}` (`:64`) and
   serializes an account's passkey deletes under `lock:passkeys:user:{userId}` (`:92-94`), with a
   10 second TTL (`:31`) and a 5 second wait (`:32`). `AddPasskeys` registers it
   (`MMCA.Common/Source/Core/MMCA.Common.Passkeys/PasskeysServiceCollectionExtensions.cs:51`); ADC's
   Identity service calls that (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:194`)
   with `Passkeys:Enabled` false (`appsettings.json:134`), so the site is registered but inert.
2. Point 12's two-factor site guards two paths, not one: the time-step accept (`:176-178`) and the
   recovery-code match-and-spend (`TwoFactorAuthenticator.cs:122-124`), both under the account's
   step key (`:156-157`) and both answering a lock miss as an invalid code (`:179-182`, `:125-128`).
3. Point 12 no longer calls the two-factor site unadopted: Store's Identity service calls
   `AddTwoFactorAuthentication`
   (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:96`). ADC and Helpdesk still
   do not. The closing count now says all eight sites are registered in an ADC or Store service host.
4. Point 12's `OAuthControllerBase` lock is a nullable fourth primary-constructor parameter
   (`OAuthControllerBase.cs:60`) beside a three-argument protected constructor that passes none
   (`:102`); the behavior is unchanged.
5. Trade-offs: the failover bullet now notes that ADC's Redis runs with
   `highAvailability: 'Disabled'` (`MMCA.ADC/infra/main.bicep:1799`), so there a node loss drops the
   lock keys rather than failing over.
6. Context: the scoring handler's remarks now name "one paid AI model call per session"
   (`ScoreEventSessionsInternalCommandHandler.cs:19`), not an Anthropic call.
7. Anchors re-verified against current source:
   - Public API baseline: `Application/PublicAPI.Shipped.txt:598-599`.
   - `CacheKeyNamespace.Qualify` at `CacheKeyPrefix.cs:133`; the default namespace logic at
     `:85-100` (explicit prefix at `:89-93`).
   - Registration (point 8): `AddCaching` at `DependencyInjection.Caching.cs:30`,
     `TryAddSingleton<IDistributedLock>` at `:109`, the Redis branch at `:111-118`, the in-process
     fallback at `:120-122`; `AddInfrastructure` reaches it at `DependencyInjection.cs:141`; the DI
     tests at `DependencyInjectionTests.cs:82-84` and `:95-97`; `AddRedisCaching` at
     `RedisCachingExtensions.cs:69`, its no-op guard at `:71-74` and its client at `:77`.
   - Scoring handler (point 10): the lock at `:51`, TTL at `:63`, wait at `:70`, acquisition at
     `:85-87`, skip at `:89-93`, key at `:124-125`, remarks at `:15-23` (the multi-replica sentence at
     `:17-19`).
   - `OAuthControllerBase` (point 12): TTL at `:92`, wait at `:93`, unlocked path at `:304-307`,
     locked section at `:309-323` (taken at `:312-314`), lock miss at `:315-318`.
   - `StripeWebhookRegistrationService` (point 12): key at `:252`, acquisition at `:147-149`,
     not-acquired branch at `:151-159`, re-read at `:164`; tests at
     `StripeWebhookRegistrationServiceTests.cs:185` and `:224`.
   - `TwoFactorAuthenticator` (point 12): the lock at `:49`, TTL at `:51`, wait at `:53`;
     `AddTwoFactorAuthentication` at `DependencyInjection.Auth.cs:46`, registration at `:62`.
   - Outbox and scheduler claim-lease: `ClaimEligibleAsync` at `OutboxProcessor.cs:348`, predicate
     and conditional update at `:371-379`; `TryClaimNextDueAsync` at `ScheduledJobRunner.cs:413`,
     predicate and update at `:440-448`.
   - ADC appsettings: Conference `Application:Namespace` at `appsettings.json:52` and
     `Cache:KeyPrefix` at `:59`.
   - ADC Bicep: `conferenceScaledMaxReplicas` at `main.bicep:214`, the Conference app at `:2402`
     with its scale at `:2548`, the Identity and Engagement scale lines at `:2394` and `:2696`,
     Notification's fixed `maxReplicas: 2` at `:2887`, the Redis resource at `:1791`, and the
     per-app `ConnectionStrings__redis` injections at `:2219`, `:2480`, `:2620` and `:2786`.

## Revision (2026-12-06)
Re-verified against current source. The primitive, its contract, both implementations, the
registration and the choose-between rule are unchanged; adoption grew past the recorded eight sites,
the OAuth site lost its optional form, and most anchors moved.
1. Point 12 no longer says "exactly these eight call sites". The ninth direct site is
   `PermissionRoleEditUnit`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/Administration/PermissionRoleEditUnit.cs:22`),
   which serializes one role's grant edit under a per-role key (30 second TTL at `:28`, 5 second
   wait at `:31`) and answers a lock miss with a `PermissionGrant.RoleBusy` conflict (`:51-61`).
2. Point 12 now records the opt-in `CycleLock` of `PeriodicBackgroundService`
   (`Infrastructure/Hosting/Background/PeriodicBackgroundService.cs:55`): one turn per interval
   across replicas, TTL of one interval and zero wait (`:165-167`), failing open (`:173-179`). Five
   framework cleanup sweeps return it (for example `OutboxCleanupService.cs:85`), and so does
   Store's `PaymentReconciliationService`, from a required rather than optional lock
   (`PaymentReconciliationService.cs:94`, `:113`), so Store's
   Stripe registration is no longer its one lock and the closing sentence that said so is rewritten.
   The Trade-offs bullet that called eight consumers a thin evidence base now counts nine direct
   sites and six cycle-lock sweeps, noting that the passkey site and the PostgreSql dead-letter
   sweep do not run in any deployed ADC or Store host; the edge-case coverage gap it records is
   unchanged. Point 12 also names the opt-in `AddStoredPermissionGrants` that registers the ninth
   site and the ADC and Store Identity hosts that call it.
3. Point 12's `OAuthControllerBase` lock is a required, non-nullable fourth primary-constructor
   parameter (`OAuthControllerBase.cs:56`); the three-argument constructor and the unlocked
   read-then-burn path are gone, so every redeem runs under the lock (`:343-354`).
4. Anchors re-verified against current source:
   - Public API baseline: `Application/PublicAPI.Shipped.txt:626-627`.
   - `CacheKeyNamespace.Qualify` at `CacheKeyPrefix.cs:164`; the default namespace logic at
     `:116-131` (explicit prefix at `:120-124`), resolving through `ApplicationNamespace.Resolve`
     (`ApplicationNamespace.cs:60`).
   - Registration (point 8): `AddCaching` at `DependencyInjection.Caching.cs:29`,
     `TryAddSingleton<IDistributedLock>` at `:118`, the Redis branch at `:120-127`, the in-process
     fallback at `:129-131`; `AddInfrastructure` reaches it at `DependencyInjection.cs:147`; the DI
     tests at `DependencyInjectionTests.cs:103-105` and `:116-118`; `AddRedisCaching` at
     `RedisCachingExtensions.cs:70`, its no-op guard at `:72-74` and its client at `:78`.
   - Idempotency filter (point 9): `GetService` at `IdempotencyFilter.cs:154`, the locked section
     at `:258` (acquired at `:269-271`), TTL at `:101`, wait at `:108`, the 409 path at `:281-293`
     (result at `:321`), the fault path at `:273-279`, the stripe fallback at `:157` (stripe at `:94`).
   - Scoring handler (point 10): the lock at `:55`, TTL at `:66`, wait at `:73`, acquisition at
     `:84-86`, skip at `:88-92`, key at `:121-122`.
   - Question submit (point 12): the lock at `SubmitQuestionHandler.cs:36`, key at `:116-117`,
     acquisition at `:156-157`, TTL at `:51`, wait at `:59`.
   - Password reset (point 12): the lock at `PasswordResetTokenService.cs:38`, TTL at `:43`, wait
     at `:45`, acquisition at `:112`, lock miss at `:114`.
   - `OAuthControllerBase` (point 12): TTL at `:109`, wait at `:110`, acquisition at `:343-345`,
     lock miss at `:346-349`.
   - `StripeWebhookRegistrationService` (point 12): key at `:248`; the lock (`:52`), TTL (`:69`),
     wait (`:76`) and acquisition (`:147-149`) are unchanged.
   - Two-factor and passkeys (point 12): `AddTwoFactorAuthentication` at
     `DependencyInjection.Auth.cs:48`, registration at `:66`; Store's call at
     `MMCA.Store.Identity.Service/Program.cs:97`; ADC's `AddPasskeys` call at
     `MMCA.ADC.Identity.Service/Program.cs:174` and `Passkeys:Enabled` false at `appsettings.json:131`.
   - Outbox and scheduler claim-lease: `ClaimEligibleAsync` at `OutboxProcessor.cs:467`, the
     `FilterClaimable` predicate at `:553` (chosen at `:491-492`) and the conditional update at
     `:495-496`; `TryClaimNextDueAsync` at `ScheduledJobRunner.cs:448`,
     predicate and update at `:475-481`.
   - ADC appsettings: Conference `Application:Namespace` at `appsettings.json:49` and
     `Cache:KeyPrefix` at `:56`.
   - ADC Bicep: `conferenceScaledMaxReplicas` at `main.bicep:234`, the Conference app at `:2890`
     with its scale at `:3045`, the Identity and Engagement scale lines at `:2882` and `:3207`,
     Notification's fixed `maxReplicas: 2` at `:3403`, the Redis resource at `:2147` with
     `highAvailability: 'Disabled'` at `:2155`, and the per-app `ConnectionStrings__redis`
     injections at `:2683`, `:2969`, `:3123` and `:3298`.

## Revision (2026-12-08)
Re-verified against current source. The primitive, its contract, both implementations, the
registration, the nine direct call sites, the cycle lock and the choose-between rule are unchanged;
only anchors moved, the outbox claim-lease now living in a partial file of `OutboxProcessor`.
1. Anchors re-verified against current source:
   - Registration (point 8): `AddInfrastructure` reaches `AddCaching` at `DependencyInjection.cs:153`.
   - Outbox claim-lease (Context, point 11): `ClaimEligibleAsync` at
     `Persistence/Outbox/Processing/OutboxProcessor.Claim.cs:32` (called from `OutboxProcessor.cs:221`),
     the predicate chosen at `:55-57`, the conditional `ExecuteUpdateAsync` stamping `LockedUntil` and
     `LockToken` at `:59-63`, and `FilterClaimable` at `:111`. The scheduler claim stays at
     `ScheduledJobRunner.cs:448` with its predicate and update at `:475-481`.
   - ADC Bicep (Context, Trade-offs): `conferenceScaledMaxReplicas` at `main.bicep:241`, the
     Conference app at `:2909` with its scale at `:3064`, the Identity and Engagement scale lines at
     `:2901` and `:3226`, Notification's fixed `maxReplicas: 2` at `:3422`, the Redis resource at
     `:2154` with `highAvailability: 'Disabled'` at `:2162`, and the per-app
     `ConnectionStrings__redis` injections at `:2702`, `:2988`, `:3142` and `:3317`.

## Revision (2026-12-18)
Re-verified against current source. The primitive, its contract, both implementations, the
registration, the nine direct call sites, the cycle lock and the choose-between rule are unchanged;
only anchors moved.
1. Anchors re-verified against current source:
   - Public API baseline (point 1): `Application/PublicAPI.Shipped.txt:630-631`.
   - Opt-in registrations (point 12): `AddTwoFactorAuthentication` at
     `DependencyInjection.Auth.cs:49` with `TwoFactorAuthenticator` registered at `:68`, and
     `AddStoredPermissionGrants` at `:185` with `PermissionRoleEditUnit` registered at `:207`.
   - ADC Bicep (Context, Trade-offs): `conferenceScaledMaxReplicas` at `main.bicep:245`, the
     Conference app at `:2974` with its scale at `:3133`, the Identity and Engagement scale lines at
     `:2966` and `:3299`, Notification's fixed `maxReplicas: 2` at `:3499`, the Redis resource at
     `:2178` with `highAvailability: 'Disabled'` at `:2186`, and the per-app
     `ConnectionStrings__redis` injections at `:2760`, `:3055`, `:3213` and `:3392`.

## Revision (2026-12-24)
MMCA.Common v1.354.0. The primitive, its implementations and the call sites are unchanged. The OAuth exchange-code
redemption holds its lock for up to 30 seconds instead of 10
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs:86-90`): for an account with a
second factor the section also checks the code, counts a wrong one and opens the session
([ADR-036](036-external-oauth-login.md)), and a lease that ended early would let two calls spend one sign-in.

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
