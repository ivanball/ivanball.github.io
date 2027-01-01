# ADR-047: Runtime Revocation of Soft-Deleted Users' Active Sessions

## Status
Accepted (2026-07-15). Revised 2026-08-07 (validator hoisted into a shared generic, the 30-second
constant moved, the two apps revoke at different speeds). Revised 2026-08-23: the pipeline
registration moved out of `WebApplicationExtensions` into the named-step `MiddlewarePipelineBuilder`
(ADR-079), and a tenant-resolution step (ADR-073) now sits between authentication and rate limiting.
Revised 2026-09-03 (MMCA.Common 1.185.0): the deleted-marker write was lifted out of the apps into
`DeleteUserHandlerBase`, so the revocation window is now uniform across every consumer and the
per-app asymmetry the 2026-08-07 revision recorded is gone. Revised 2026-10-01 (ADC's erasure tail
re-described, middleware tests listed, anchors refreshed). Revised 2026-10-06: the deleted marker now
lives 15 minutes while a "not deleted" answer still caches for 30 seconds, and the marker is honored
on every host, including one with no validator. Revised 2026-10-07: a "not deleted" answer is no
longer cached at all and the marker is read from the shared store, so an Identity host runs the
validator query on every authenticated request and the 30-second window is gone. Revised
2026-10-21: the shared erasure base now also revokes and anonymizes the account's refresh sessions
before the save, both middleware write-failure tests exercise a failed marker write, and anchors are
refreshed. Revised 2026-10-26: anchors refreshed after line shifts in the pipeline builder, the
cache service, the shared erasure base and ADC's delete handler. Revised 2026-10-28: anchors
refreshed after line shifts in ADC's delete handler and the cache registration. Revised 2026-11-08: the marker
lifetime is stated as 20 minutes (the earlier text said 15, which is the default access-token lifetime
alone), writers use the longer of 20 minutes and the access-token lifetime plus clock skew, and
`DeleteUserHandlerBase` writes through `ISoftDeletedUserMarkerWriter`, so a host no longer writes its own marker.
Revised 2026-11-23: the marker now means "deleted or locked" (an administrator's lock and a
machine-client revocation write it, an unlock clears it, and only the marker rejects a locked
user's already-issued access token), the marker key moved to the cross-service
`xsvc:user:deleted:{userId}`, a view-as guard step sits between this middleware and authorization,
the erasure base blanks the account's email snapshot on view-as grants and schedules the
push-installation delete before the save, Store's delete command is now `ITransactional` so both
apps write the marker before the commit, a host with a non-memory `IDistributedCache` but no hybrid
cache service now fails to resolve `ICacheService` instead of building a plain distributed one, and
anchors are refreshed. Revised 2026-12-06: on a host with a validator a cached `false` no longer passes the middleware (only a
cached `true` short-circuits, so a stale `false` falls through to the validator query),
`MiddlewarePipelineBuilder.Build()` now enforces authentication ahead of this step at startup, the
erasure base's refresh-session, view-as and push-scheduling steps are required and always run, the
marker write is confirmed by a shared-store read-back that throws after one retry, a lock whose
marker did not land answers 503, `ICacheService.GetFromSharedStoreAsync` has no default body, and
anchors are refreshed. Revised 2026-12-08: anchors refreshed after a one-line shift in the pipeline
builder. Revised 2026-12-18: anchors refreshed after the MMCA.Common v1.343.0 adoption in the apps.
Revised 2026-12-23 (MMCA.Common v1.352.0): during a Redis outage the marker read fails at once instead of
waiting for the client timeout, and only while the client is disconnected; see Revision (2026-12-23).
Revised 2027-01-01: Helpdesk now hosts an Identity module and still registers no validator, so it is the
example of an Identity host on the marker-only path, and the SSR prerender pass is described as not
gated by this middleware. Since MMCA.Common v1.365.0 the marker names the tenant when the tenant has its own
accounts database (point 4 of Revision (2027-01-01)).

## Context
Soft-delete is the framework's default deletion model (ADR-005): `AuditableBaseEntity.Delete()` sets
`IsDeleted = true` and EF global query filters hide the row, but the record survives for audit,
referential integrity, and undelete. Deactivating a user account is therefore a soft-delete, not a
row removal.

Authentication is stateless JWT (ADR-004): Identity mints an access token, and every service
validates it by signature and expiry without a per-request lookup against the account store. That is
exactly what makes it scale, and it is also the problem here. A JWT is a bearer credential that stays
valid until it expires; nothing in signature validation asks "is this account still active?" So when
an administrator soft-deletes a user, that user's already-issued access token keeps passing
validation on every service until it expires on its own. The same gap applies to the SSR session
cookie that carries the JWT for fresh browser GETs (ADR-022): the cookie handler populates
`HttpContext.User` from a token the API already issued, so a deleted user's prerender path also stays
authenticated until the token lifetime runs out.

Closing that gap the textbook way (a token deny-list or a per-request account-status check) reintroduces
exactly the stateful, per-request store lookup that stateless JWT was chosen to avoid. We wanted the
deletion to take effect quickly without coupling every extracted service to the Identity database.
Avoiding a database round trip on every authenticated request was an aim too, and the current design
keeps it only on hosts that register no validator: on a host that registers one it pays one
account-status query per authenticated request, because a cached "not deleted" answer held by one
replica would outlive a delete made on another (see the Decision).

## Decision
Add a shared-pipeline middleware, `SoftDeletedUserMiddleware`
(`Source/Presentation/MMCA.Common.API/Middleware/SoftDeletedUserMiddleware.cs`, BR-133), that
rejects an authenticated caller with HTTP 401 once the caller's account has been soft-deleted or
locked. A deleted-or-locked marker in the shared cache store answers on every host; a
host that registers the validator (the Identity services of ADC and Store) also falls back to an
uncached account-status query, which checks deletion only, when no marker is set.

- **It runs after authentication, before authorization.** That position is data in a named-step
  pipeline builder (ADR-079), not a hand-ordered sequence of `Use*` calls:
  `UseCommonMiddlewarePipeline`
  (`Source/Presentation/MMCA.Common.API/Startup/WebApplicationExtensions.cs`, the configure
  overload) delegates to the
  private `ApplyPipeline` helper (`WebApplicationExtensions.cs`), which seeds the framework steps
  from `MiddlewarePipelineBuilder.CreateDefault()` (`WebApplicationExtensions.cs`; `Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs`). This middleware
  is the `SoftDeletedUserFilter` step (`MiddlewarePipelineStepNames.cs`), applied as
  `app.UseMiddleware<SoftDeletedUserMiddleware>()` at `MiddlewarePipelineBuilder.cs`.
  Consecutive steps fix its place: `UseAuthentication`, then `TenantResolutionMiddleware`
  (ADR-073, which has to sit immediately after authentication because its claim strategy
  reads `HttpContext.User`), then `UseRateLimiter` (ADR-019), then this middleware, then the read-only view-as guard, `ViewAsGuardMiddleware` (ADR-137), and
  only after them `UseAuthorization`. So `HttpContext.User` is already populated when the
  check runs, and the check still gates every downstream endpoint. The order is frozen by a fitness
  function rather than by a comment: `MiddlewarePipelineOrderTestsBase.ExpectedStepNames` asserts
  `SoftDeletedUserFilter` after `RateLimiting` and ahead of `ViewAsGuard` and `Authorization`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/MiddlewarePipelineOrderTestsBase.cs`).
  `MiddlewarePipelineBuilder.Build()` (`MiddlewarePipelineBuilder.cs`) also validates at
  startup that `Authentication` precedes `SoftDeletedUserFilter`, so a host that moves this step ahead of authentication through the configure overload
  fails at startup. Its place relative to `RateLimiting`, `ViewAsGuard` and `Authorization` is held
  only by the fitness function.
- **Anonymous requests pass straight through.** When `ICurrentUserService.UserId` is null the
  middleware calls the next delegate and returns without any lookup
  (`SoftDeletedUserMiddleware.cs`), so unauthenticated traffic pays nothing.
- **The account-status check is an abstraction, implemented once in the framework.**
  `ISoftDeletedUserValidator`
  (`Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/ISoftDeletedUserValidator.cs`)
  exposes a single `IsUserSoftDeletedAsync(userId, ...)` method
  (`ISoftDeletedUserValidator.cs`). One shared generic implementation,
  `SoftDeletedUserValidator<TUser>`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/SoftDeletedUserValidator.cs`), runs
  the filter-bypassing existence query
  `repository.ExistsAsync(u => u.Id == userId && u.IsDeleted, ignoreQueryFilters: true, ...)`
  (`SoftDeletedUserValidator.cs`) against whichever aggregate it is closed over
  (`TUser : AuditableAggregateRootEntity<UserIdentifierType>`, `SoftDeletedUserValidator.cs`). ADC
  and Store each close it over their own `User` at registration and write no subclass of their own
  (`services.TryAddScoped<ISoftDeletedUserValidator, SoftDeletedUserValidator<User>>()` at
  `MMCA.ADC.Identity.Application/DependencyInjection.cs` and `MMCA.Store.Identity.Application/DependencyInjection.cs`). The query bypasses the soft-delete
  global query filter deliberately, because a plain read would hide the very row it needs to find.
- **Only the deleted answer is cached, and it is read from the shared store.** The key shape and the marker
  lifetime live in a shared class rather than inside the middleware, because a module that deletes an account
  has to write the exact key the middleware reads and a private constant in the presentation layer is
  unreachable from an application-layer handler. `SoftDeletedUserCache.MarkerDuration` is
  `TimeSpan.FromMinutes(20)` (`Source/Core/MMCA.Common.Application/Auth/SoftDeletedUserCache.cs`), the
  15-minute default access-token lifetime plus the 5-minute default JWT clock skew, so the marker outlives
  every token issued before the delete or lock (its remarks, `SoftDeletedUserCache.cs`). That constant is the
  floor: `SoftDeletedUserCache.MarkerDurationFor(accessTokenLifetime, clockSkew)` returns the longer of it and
  the lifetime plus skew. `MarkDeletedForAsync` writes with that duration and confirms the write by reading it
  back through `GetFromSharedStoreAsync`, retrying once and then throwing an `InvalidOperationException`,
  because a two-level cache does not report a failed shared-store write.
  `SoftDeletedUserCache.KeyFor(userId)` builds `xsvc:user:deleted:{userId}` under the invariant culture
  (`SoftDeletedUserCache.cs`). The `xsvc:` prefix is `CrossServiceCacheKeys.Prefix`
  (`Source/Core/MMCA.Common.Application/Interfaces/CrossServiceCacheKeys.cs`): the Identity service writes the
  marker and every other service reads it, so the key is not qualified with each host's own namespace.
  Where a tenant has its own accounts database, two people can hold the same user id, so the writers use
  `KeyFor(userId, tenantId)`, which builds `xsvc:user:deleted:t:{tenantId}:{userId}`. Accounts in a shared
  database keep the key without a tenant, whatever tenant the request runs in. The
  middleware picks the key from the token (`SoftDeletedUserMiddleware.cs`, `MarkerKeys`; point 4 of the
  Revision (2027-01-01)) and reads it through
  `ICacheService.GetFromSharedStoreAsync<bool?>`, never from a replica's local copy. The interface member has
  no default body (`Source/Core/MMCA.Common.Application/Interfaces/ICacheService.cs`, its remarks): its
  contract is that a store with no process-local tier answers it exactly as `GetAsync` and a store with one
  reads past it. `MemoryCacheService` implements it as a plain `GetAsync`
  (`Source/Core/MMCA.Common.Infrastructure/Caching/MemoryCacheService.cs`), while `HybridCacheService` skips
  its process-local tier (`Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`, its
  remarks). A cached `true` short-circuits to 401 with no database call (`SoftDeletedUserMiddleware.cs`),
  before the validator is even resolved. It is the only cached value that does: anything else, a stale cached
  `false` included, falls through to validator resolution and, on a host with a validator, to the query; a
  deleted answer writes the marker (the `SetAsync` call) for the host's lifetime, which the private
  `MarkerDurationFor` helper takes from the registered `ITokenService.AccessTokenLifetime` plus the bearer
  clock skew, falling back to `MarkerDuration` only when no token service is registered, and answers 401, and
  a live answer falls through to the next delegate without being written back. A "not deleted" answer is never
  cached, because each replica would keep its own copy and it would outlive a delete made elsewhere. So on a
  host that registers the validator a live user costs one shared-store read and one status query on every authenticated
  request, as the class summary states.
- **The check fails open.** Every external call on the path is wrapped: a cache read failure is logged
  and falls through to the validator query (`SoftDeletedUserMiddleware.cs`), a validator failure
  is logged and the request proceeds, and a failed marker write for a deleted user only
  costs the next request another lookup. `HybridCacheService.GetFromSharedStoreAsync` is
  itself fail-soft (`HybridCacheService.cs`), so with that cache a read fault reaches the
  middleware as a miss rather than an exception. The class states the reasoning in its own remarks
  (`SoftDeletedUserMiddleware.cs`): failing
  closed would turn any cache or database blip into a total outage for every authenticated request,
  because this middleware sits on the hot path of all of them, while failing open leaves a residual
  exposure bounded by the access-token lifetime (15 minutes by default, the figure the remarks
  give; a host that raises it widens the bound) and by the refresh-token revocation the deletion or
  lock already performed (`SoftDeletedUserMiddleware.cs`).
- **Services that do not host Identity honor the marker but have no fallback query.** The class
  summary states it (`SoftDeletedUserMiddleware.cs`): the marker is honored on every host. The
  validator is resolved lazily via `context.RequestServices.GetService<ISoftDeletedUserValidator>()`
  (`SoftDeletedUserMiddleware.cs`) rather than as an `InvokeAsync` parameter, and only after the
  cached-`true` check. In an extracted service that does not host Identity (for example Store's
  Catalog or Sales service), no implementation is registered, so a set marker still answers 401,
  while a cache miss, a cached `false` or an unreachable cache passes the request through
  (`SoftDeletedUserMiddleware.cs`; the method remarks): Identity is the source of
  truth. Resolving the validator as a constructor/parameter dependency would instead 500 every
  request in those services. A host that does run an Identity module but registers no validator takes
  the same marker-only path; MMCA.Helpdesk is that case (see "Enforcement depends on registration"
  under Trade-offs).
- **The marker also carries a lock, and only the marker rejects a locked user's issued tokens.** The
  same key means "deleted or locked" (`SoftDeletedUserCache.cs`). An administrator's lock writes
  it and an unlock clears it, both through `ISoftDeletedUserMarkerWriter`
  (`Source/Core/MMCA.Common.Application/Auth/Administration/UserAdministrationServiceBase.cs`, the class remarks naming the writer; ADR-116). After the save
  (`UserAdministrationServiceBase.cs`) the lock writes the marker first and then revokes
  the account's live refresh sessions; an unlock clears the marker only when it lifted a
  lock, and the removal goes through
  `SoftDeletedUserCache.ClearMarkerAsync` (`SoftDeletedUserCache.cs`). Unlike an erasure, a
  lock does not swallow a failed marker write: the sessions are still revoked, but the lock answers a
  503 `UserAdministration.LockMarkerNotWritten` error so the administrator retries (`UserAdministrationServiceBase.cs`, code; the remarks), while a failed clear on unlock stays best effort. A machine-client
  revocation writes it for the client's service account
  (`Source/Core/MMCA.Common.Application/Auth/MachineClients/MachineClientService.cs`, ADR-140).
  The validator query checks deletion only (`SoftDeletedUserValidator.cs`), so a locked
  user's already-issued token is rejected by the marker alone on every host, Identity included; once
  the marker expires, the sign-in and refresh gates refuse the locked account a new token
  (`SoftDeletedUserMiddleware.cs`): ADC's `CheckNotLocked` over `User.IsLocked`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs`)
  runs on sign-in, refresh and external login, and Store refuses an
  inactive `User.IsActive` on sign-in and refresh
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs`).

`SoftDeletedUserMiddlewareTests`
(`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Middleware/SoftDeletedUserMiddlewareTests.cs`) holds
twenty tests. Eleven cover the branches: anonymous pass-through (`SoftDeletedUserMiddlewareTests.cs`); the
four no-validator cases, a cache miss passing through, a set marker answering 401, a cached `false` passing
through, and a cache read failure passing through; a deleted user found by the validator caching the marker
for `MarkerDuration`; a host with a raised access-token lifetime writing a marker that covers it; a live
non-deleted pass and a live deleted 401; a cached-deleted 401 with no database call; and a stale cached
`false` falling through to the validator, which runs once. Six sit under the fail-open policy: a cache read
failure with a deleted or a live user, cache and validator both failing, a validator failure, and two
marker-write failures for a deleted user. Both arm a throwing `SetAsync` against a user the validator finds
deleted, so both exercise a failed write: one also asserts the next delegate is never called and the write was
attempted once for `MarkerDuration`, while the other asserts only the 401. Three pin the shared-store
behavior: the marker is read from the shared store and never through `GetAsync`, a live user is not written
back, and a deleted user still writes the marker for `MarkerDuration`.

**The marker write is part of the shared erasure workflow, so the window is uniform.** Without a
marker a host that registers the validator still rejects a soft-deleted account on its next request, through
the uncached validator query (`SoftDeletedUserMiddleware.cs`), unless the query faults and
fails open; a service with no validator keeps serving the account's still-valid tokens
until the token itself expires. Writing the marker at delete time collapses that to the next
request on every host, and spares a host with a validator the query. That write is not left to each app's
delete handler: it is a step of `DeleteUserHandlerBase.HandleAsync`, the shared account-erasure workflow in
`MMCA.Common.Application`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`),
so every app that derives from the base gets the identical revocation window with no per-app code.

- **The base requires the marker writer to do it.** `ISoftDeletedUserMarkerWriter` is a required
  constructor parameter of the base (`DeleteUserHandlerBase.cs`, in the primary constructor), registered by `AddApplication`
  (`Source/Core/MMCA.Common.Application/DependencyInjection.cs`), so an app cannot derive
  from it and silently skip the marker; the compiler asks for the dependency. The base takes no
  `ICacheService`: `SoftDeletedUserMarkerWriter` holds the cache and the host's `ITokenService`
  and writes through `SoftDeletedUserCache.MarkDeletedForAsync` with
  `MarkerDurationFor(tokenService.AccessTokenLifetime)`
  (`Source/Core/MMCA.Common.Application/Auth/SoftDeletedUsers/SoftDeletedUserMarkerWriter.cs`).
- **It runs after the save and before the post-save `afterCommit` tail.** The order is the app's
  `OnAfterSoftDeleteAsync` hook (the base documents it as "the app's erasure tail"), then `Anonymize`, then
  `RefreshSessionRevocation.RevokeAndAnonymizeAllAsync`, which revokes and anonymizes
  the account's refresh sessions in the same unit of work, then `viewAsGrants.ForgetUserAsync`
  (ADR-137), then the scheduling of a `DeleteUserPushInstallationsInternalCommand`
  (ADR-114; a scheduling failure fails the erasure), then `SaveChangesAsync`, then `markerWriter.MarkDeletedAsync(command.UserId, cancellationToken)`, then
  the queued `afterCommit` actions. The three pre-save steps always run: the refresh
  session store, the view-as grant store and the internal-command scheduler are required,
  non-nullable constructor parameters (each documented as required), and the base summary says so. The save is
  the commit only when the command is not `ITransactional`; under an `ITransactional` command the
  marker and the `afterCommit` actions run before the transaction commits (the base summary, `DeleteUserHandlerBase.cs`). Both apps' `DeleteUserCommand` is `ITransactional`, ADC's
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/DeleteUser/DeleteUserCommand.cs`)
  and Store's
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserCommand.cs`, its remarks), so in both the marker precedes the commit. The base's own
  remarks give the reason: the post-save `afterCommit` tail is unbounded app work
  (deleting a blob, calling storage) that can be slow or throw, and every second it takes is a second
  the deleted account's token still works, so revoking first bounds the exposure to the cache round
  trip regardless of what the app queued behind it. Neither deployed app queues an `afterCommit`
  action today (ADC schedules its blob delete inside the transaction instead, below), so the ordering
  guards future app work rather than any current tail.
- **It is best effort, and deliberately so.** A non-cancellation exception is caught and logged as a
  warning via the base's own private `SoftDeletedMarkerFailed` logger message
  (`DeleteUserHandlerBase.cs`, the call; declared)
  rather than failing an erasure that has already been saved; that includes the
  `InvalidOperationException` `MarkDeletedForAsync` throws when its read-back never finds the marker
  (`SoftDeletedUserCache.cs`). A failed write costs only the
  shortening on hosts without a validator: there the token keeps working until it expires, as the
  base's remarks say (`DeleteUserHandlerBase.cs`). A host that registers the validator still rejects
  the account on its next request through the validator query, as described above.
- **Apps are told not to write it themselves.** The `afterCommit` parameter's own documentation says
  the base already wrote the marker ahead of the tail, so a subclass must not queue a second write
  (`DeleteUserHandlerBase.cs`).

Both deployed apps therefore revoke at the same speed. MMCA.ADC's `DeleteUserHandler`
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`)
carries no marker code of its own (its remarks defer to the base) and forwards the
`ISoftDeletedUserMarkerWriter` it takes to the base, together with its
refresh-session store, view-as grant store and internal-command scheduler. Its
`OnAfterSoftDeleteAsync` tail raises the cross-service `UserDeleted` integration event on the
aggregate and schedules the avatar blob delete as a durable internal command enrolled in the
erasure transaction (the call; ADR-114) rather than queuing it
post-commit; MMCA.Store's
handler (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`)
keeps its linked-`Customer` cascade and gains the marker behavior purely by forwarding the
`ISoftDeletedUserMarkerWriter` it takes to the base. Neither app contains a marker
write.

## Rationale
- **Bounds the stateless-JWT revocation gap cheaply.** Stateless JWT (ADR-004) has no built-in
  revocation, so a deactivated account would otherwise stay usable for the full remaining token
  lifetime. The deleted marker turns "valid until the token expires" into "rejected on the next
  request", and where no marker was written a host that registers the validator still rejects on the
  next request through that query, which is the point of the middleware.
- **The shared-store marker is what keeps non-Identity hosts stateless-friendly.** A service that
  does not host Identity never queries the account store; it pays one shared-store read per
  authenticated request. A host that registers the validator gives that up on purpose: it pays one status query per
  authenticated request, because a cached "not deleted" answer held in one replica's local tier
  would outlive a delete made on another (`SoftDeletedUserMiddleware.cs`), and correctness
  across replicas was chosen over the lookup rate.
- **The validator abstraction keeps the middleware in the framework.** The middleware lives in
  `MMCA.Common.API` and depends only on `ISoftDeletedUserValidator`, so it needs no reference to any
  app's `User` entity. The query itself is generic over the app's aggregate
  (`SoftDeletedUserValidator<TUser>`), so the Identity modules of ADC and Store supply only the type
  argument and the registration, not a copy of the query.
- **Lazy resolution is what makes it safe everywhere.** One pipeline runs in Identity-hosting and
  non-Identity hosts alike; resolving the validator lazily lets the same middleware run the full
  check where a validator is registered and enforce only the marker where none is, without a per-host
  pipeline variant.

## Trade-offs
- **Next-request revocation without a marker costs a query per request.** With no "not deleted"
  cache, every authenticated request on a host that registers the validator runs one shared-store read and
  one account-status query (`SoftDeletedUserMiddleware.cs`). There is no lookup window to tune:
  the database load scales with authenticated traffic on that host instead of with live users.
  The marker floor is compile-time (`SoftDeletedUserCache.MarkerDuration`, `SoftDeletedUserCache.cs`, 20 minutes), but a writer lengthens it for a raised access-token lifetime
  through `MarkerDurationFor`. `DeleteUserHandlerBase` takes a required
  `ISoftDeletedUserMarkerWriter` (`DeleteUserHandlerBase.cs`), whose implementation writes the marker with
  `MarkerDurationFor(tokenService.AccessTokenLifetime)` (`SoftDeletedUserMarkerWriter.cs`), so a host that raises the lifetime cannot keep a shorter marker by omission. The
  Application-layer writers assume the 5-minute default clock skew (`SoftDeletedUserCache.cs`; `SoftDeletedUserMarkerWriter.cs`), while the middleware's own write passes the host's bearer
  clock skew (`SoftDeletedUserMiddleware.cs`).
- **The marker only covers erasures that go through the shared base.** The framework now both
  supplies the key and TTL (`SoftDeletedUserCache.KeyFor` and `MarkerDurationFor`, `SoftDeletedUserCache.cs`) and writes the marker on the app's behalf through
  `ISoftDeletedUserMarkerWriter` (`DeleteUserHandlerBase.cs`), so no app can forget it. What
  the base cannot cover is a soft-delete that never reaches it: an administrative `IsDeleted = true`
  applied by a migration, a support script or any handler other than a `DeleteUserHandlerBase`
  subclass writes no marker. Those deletions still revoke on the next request on a
  host that registers the validator, through its query (`SoftDeletedUserMiddleware.cs`),
  except while the query fails open,
  and not at all before token expiry on a service with no validator.
  Uniformity here is uniformity across the *erasure use case*, not across every path that can set the
  flag.
- **On an erasure, a cache fault silently degrades the window rather than failing.** The write is
  swallowed and logged at Warning (`DeleteUserHandlerBase.cs`), which is the right trade for an
  already-committed irreversible erasure, but it means the shortened window is a best-effort property:
  the caller gets a success result either way, and only the log says whether revocation was actually
  accelerated. A lock does not share this trade-off: its failed marker write answers 503
  (`UserAdministrationServiceBase.cs`).
- **Failing open is a deliberate availability-over-strictness trade.** A cache or database failure on
  this path lets the request through instead of rejecting it
  (`SoftDeletedUserMiddleware.cs`), so while either store is unhealthy a deleted
  user keeps being served for the remaining lifetime of an already-issued access token. The
  alternative, failing closed, would convert the same blip into a 401 for every authenticated request
  in the application.
- **The marker-only posture trusts the marker.** In a service with no validator registered, a
  soft-deleted user is rejected only when the deleted marker is present in that service's cache; on a
  miss, a cached `false` or a cache failure the token is accepted for its remaining lifetime there,
  on the assumption that Identity is the source of truth. Only hosts that register the validator re-check
  the database; every other host enforces the revocation only through the marker.
- **Cache-scope-dependent.** The marker reaches every replica and service only when a distributed
  store backs the cache. The default `ICacheService` is `MemoryCacheService` when no non-memory
  `IDistributedCache` is registered
  (`Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`, the fallback), and there
  `GetFromSharedStoreAsync` is a plain `GetAsync` (`MemoryCacheService.cs`), so a marker written by
  the Identity host is not visible to another process, and a validator-less host on a memory-only
  cache never sees it. A host that registers a non-memory `IDistributedCache` without
  `AddCommonHybridCache` does not fall back silently: resolving `ICacheService` throws an
  `InvalidOperationException` naming the call (`DependencyInjection.Caching.cs`, the throw).
- **Enforcement depends on registration.** An Identity-hosting service that fails to register
  `ISoftDeletedUserValidator` silently degrades to the marker-only path, the same
  audit-the-inventory caveat other opt-in framework capabilities carry (ADR-005). MMCA.Helpdesk is in
  this position: its host wires the shared pipeline and names an Identity module
  (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`), but `AddModuleIdentityApplication`
  (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Application/DependencyInjection.cs`)
  registers only the sign-in service and its validator bundle. Helpdesk has no account-deletion,
  lock or machine-client use case, so nothing in it writes the marker either: its sign-in and refresh
  checks refuse a deactivated or deleted account a new token, and a token already issued works until
  it expires.

## Revision (2026-12-23)
The check still fails open and its exposure is unchanged. The marker read goes through the connection's
outage circuit (ADR-026, Revision 2026-12-23): after a fault, and only while the client reports no
connection, the read is a miss at once, and an Identity host goes on to the validator query as before.
While the client is connected the marker is always read, because a skipped read would admit a deleted or
locked user although Redis could have answered. The confirmed marker write keeps its rule: it is held back
only while disconnected, and then throws, so no deletion or lock is reported as done without its marker.

## Related
ADR-005 (soft-delete is the deletion model whose still-authenticated tokens this middleware revokes;
deleting a user is a soft-delete, not a row removal), ADR-004 (the stateless RS256/JWKS validation
that has no built-in revocation, which this bounds without a per-request store lookup), ADR-022 (the
SSR session cookie carries the same JWT into the prerender pass, which this middleware does not gate; it
gates the calls that reach an API host), ADR-079
(the shared named-step HTTP pipeline that now owns this middleware's registration and its order),
ADR-073 (multi-tenancy, whose `TenantResolutionMiddleware` step sits between authentication and the
rate limiter, ahead of this one), ADR-019 (the rate limiter that runs immediately before it, for its
own authentication-dependent reason), ADR-137 (read-only view-as: its guard step runs right after
this one, the middleware's marker lifetime uses its bearer clock skew, and the erasure base blanks the
account on view-as grants), ADR-116 (user administration, whose lock and unlock write and clear
this marker), ADR-140 (machine clients, whose revocation writes this marker for the service
account), ADR-114 (internal commands, through which the erasure schedules ADC's avatar delete and
the push-installation delete inside the transaction).

## Revision (2026-08-07)
Re-verified against current source. The decision is unchanged, but three things it described have
moved: the validator implementation, the home of the 30-second constant, and the claim that both apps
revoke at the same speed.

1. **The per-app validators were hoisted into one shared generic.** The ADR cited a filter-bypassing existence
   query duplicated in each app (`MMCA.ADC.Identity.Application/Users/SoftDeletedUserValidator.cs` and the
   Store equivalent). Neither file exists now. The query lives once in the framework as
   `SoftDeletedUserValidator<TUser>`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/SoftDeletedUserValidator.cs`, its own remarks
   stating no per-app subclass is needed), closed over each app's `User` at registration
   (`MMCA.ADC.Identity.Application/DependencyInjection.cs`;
   `MMCA.Store.Identity.Application/DependencyInjection.cs`). The behavior of the query is what it was; only
   its location changed.
2. **The 30-second value moved out of the middleware.** There is no `CacheDuration` member in
   `SoftDeletedUserMiddleware` any more. The figure is
   `SoftDeletedUserCache.MarkerDuration => TimeSpan.FromSeconds(30)`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/SoftDeletedUserCache.cs`), referenced by
   the middleware's cache write at `SoftDeletedUserMiddleware.cs`. The extraction is what lets a
   delete handler write the same key and TTL the middleware reads (`SoftDeletedUserCache.cs`).
3. **The fail-open policy is now recorded.** The middleware wraps its cache read, validator query and
   cache write in handlers that let the request proceed on failure
   (`SoftDeletedUserMiddleware.cs`), a trade-off argued in the class's
   own remarks. The ADR asserted neither the behavior nor the reasoning before; both are now
   in the Decision and Trade-offs sections.
4. **The uniform revocation window was wrong for ADC.** ADC's `DeleteUserHandler` writes the deleted
   marker in an after-commit callback
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`),
   so its revocation lands on the next request rather than after the passive window. Store's handler
   does not
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`),
   so Store is the app the original "at most 30 seconds" wording actually described. The asymmetry is
   stated in the Decision and carried as its own trade-off.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-08-23)
Re-verified against current source. The decision, the cache design, the fail-open policy and the
per-app asymmetry are all unchanged; what moved is where the middleware's position is expressed, and
one new neighbour now sits ahead of it.

1. **The registration left `WebApplicationExtensions.cs` entirely.** That file no longer calls
   `UseAuthentication`, `UseRateLimiter`, `UseMiddleware<SoftDeletedUserMiddleware>` or `UseAuthorization` at
   all: `UseCommonMiddlewarePipeline` (`WebApplicationExtensions.cs`, and the configure overload) only routes
   into the private `ApplyPipeline` helper, which seeds `MiddlewarePipelineBuilder.CreateDefault()`. The step
   registrations now live in
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs`:
   `UseAuthentication`, `UseRateLimiter`, `UseMiddleware<SoftDeletedUserMiddleware>()`, `UseAuthorization`.
   The behavior is what it was; the order became data in a named-step builder (ADR-079).
2. **A tenant-resolution step now runs between authentication and rate limiting.**
   `TenantResolutionMiddleware` is applied at `MiddlewarePipelineBuilder.cs` under the
   `TenantResolution` step name (ADR-073), so the current run of steps is Authentication,
   TenantResolution, RateLimiting, SoftDeletedUserFilter, Authorization. The ADR's own claim, that the check runs after authentication and before authorization,
   still holds exactly; it is simply no longer adjacent to `UseAuthentication`. That new step follows
   the same opt-in, inert-unless-configured posture this middleware established, and its own comment
   names this middleware as the precedent (`MiddlewarePipelineBuilder.cs`).
3. **The order is now held by a fitness function.**
   `MiddlewarePipelineOrderTestsBase.ExpectedStepNames`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/MiddlewarePipelineOrderTestsBase.cs`) lists
   `SoftDeletedUserFilter` between `RateLimiting` and `Authorization`, so a reorder fails a
   test. Note the limit: `MiddlewarePipelineBuilder.Build()` validates four load-bearing adjacencies at
   startup (`MiddlewarePipelineBuilder.cs`) and none of them names this step, so a host that
   moves it with the configure overload gets no startup error, only the fitness-function failure.
4. `app.UseCommonMiddlewarePipeline()` is called in `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`,
   after `var app = builder.Build();` and `app.MapDefaultEndpoints()`. The substance is unchanged: Helpdesk
   wires the shared pipeline, registers no `ISoftDeletedUserValidator`, and takes the no-op path.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-09-03, MMCA.Common 1.185.0)
Re-verified against current source. The middleware, the cache design, the 30-second window and the
fail-open policy are all unchanged. What changed is who writes the deleted marker, and with it the
central asymmetry this record has carried since 2026-08-07.

1. **The marker write moved into the framework.** `DeleteUserHandlerBase.HandleAsync` now writes it
   itself, between `SaveChangesAsync` and the app's post-commit tail
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`). The base's remarks argue the ordering: the app's tail is
   unbounded work, and every second of it is a second a deleted account's token still works, so the
   revocation goes first and the exposure is bounded by the cache round trip alone.
2. **`ICacheService` became a required constructor parameter.** The base is now
   `DeleteUserHandlerBase<TUser, TCommand>(IUnitOfWork unitOfWork, ICacheService cacheService,
   ILogger logger)` (`DeleteUserHandlerBase.cs`). This is a breaking constructor change for
   every subclass, and it is the mechanism that makes the guarantee real: an app cannot derive from
   the base and quietly omit the marker, because the compiler asks for the dependency.
3. **The window is uniform, so the "two apps revoke at different speeds" claim is retired.** Item 4
   of the 2026-08-07 revision and the trade-off that restated it are superseded. ADC's hand-rolled
   after-commit closure and its local `LogSoftDeletedMarkerFailed` partial were deleted from
   `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`,
   leaving only its avatar-blob tail; Store gained the behavior without writing any marker code, by
   adding an `ICacheService` parameter to
   `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`
   and forwarding it to the base. Both landed in the 1.185.0 consumer sweep.
4. **Best effort is now a framework property rather than an app one.** The base catches any
   non-cancellation exception from the write and logs it at Warning through
   `UserUseCaseLog.SoftDeletedMarkerFailed`
   (`DeleteUserHandlerBase.cs`; `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UserUseCaseLog.cs`), for the reason the
   remarks give: the erasure is already committed and irreversible, so a cache fault must
   not turn it into a failure the caller would retry. On failure the revocation falls back to the
   passive 30-second bound.
5. **Subclasses are told not to duplicate it.** The `afterCommit` parameter's documentation states
   that the base already wrote the marker ahead of the tail
   (`DeleteUserHandlerBase.cs`), so a second write from an app hook is a documented mistake
   rather than a silent duplicate.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-10-01)
Re-verified against current source (MMCA.Common v1.216.0). The decision, the middleware, the
30-second window, the fail-open policy and the shared marker write are unchanged. One description was
wrong and the anchors had drifted.

1. **ADC's erasure tail is no longer only an avatar-blob tail.** ADC's `OnAfterSoftDeleteAsync`
   raises the `UserDeleted` integration event on the aggregate, so the outbox row commits with the
   erasure (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`),
   and schedules the avatar blob delete as a durable internal command inside the erasure transaction
   (`DeleteUserHandler.cs`; ADR-114) instead of a post-commit closure. It still
   writes no marker. The Decision paragraph is corrected.
2. **The middleware tests cover the fail-open policy.** `SoftDeletedUserMiddlewareTests` holds twelve
   tests: the six branches the Decision listed (`SoftDeletedUserMiddlewareTests.cs`) plus six
   fail-open cases. The Decision now lists them.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-06)
Re-verified against current source. The decision, the pipeline position, the fail-open policy and the
shared marker write are unchanged; the cache lifetimes and the behavior of hosts without a validator
moved.

1. **The marker and the lookup cache now have different lifetimes.** `SoftDeletedUserCache.MarkerDuration`
   is `TimeSpan.FromMinutes(15)` (`SoftDeletedUserCache.cs`), sized to the default access-token
   lifetime, no longer 30 seconds. The middleware caches a deleted answer for `MarkerDuration` and a
   "not deleted" answer for its private 30-second `NotDeletedLookupDuration`
   (`SoftDeletedUserMiddleware.cs`, chosen). The Decision, Rationale and Trade-offs now
   say which figure is which.
2. **The marker is honored on hosts with no validator.** The cache is read and a cached `true`
   answers 401 before the validator is resolved (`SoftDeletedUserMiddleware.cs`),
   so a service that does not host Identity, Helpdesk included, rejects a marked user instead of
   no-opping; only a cache miss, a cached `false` or a cache failure passes through there.
   The "no-op" bullet, the Rationale's "stay inert" wording and the no-op trade-off are rewritten.
3. **Marker failure logging lives on the base.** `UserUseCaseLog.cs` no longer exists;
   `SoftDeletedMarkerFailed` is a private `LoggerMessage` on `DeleteUserHandlerBase`
   (`DeleteUserHandlerBase.cs`).
4. **The middleware tests number sixteen**, adding four no-validator cases and the marker-duration
   write (`SoftDeletedUserMiddlewareTests.cs`).
5. The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source (MMCA.Common v1.233.0). The pipeline position, the validator
abstraction, the lazy resolution, the fail-open policy and the shared marker write are unchanged.
What moved is the lookup cache: a "not deleted" answer is no longer cached, and the marker is read
from the shared store, so the 30-second window the Decision, Rationale and Trade-offs described is
gone.

1. **A live answer is never cached.** `NotDeletedLookupDuration` no longer exists. The middleware
   writes only the deleted marker (`SoftDeletedUserMiddleware.cs`) and states why a live
   answer is not written, so an Identity-hosting service pays one shared-store read and
   one validator query on every authenticated request. A cached `false` is still honored
   on such a host, but only an earlier framework version wrote one. The Context,
   Decision, Rationale and the first two Trade-offs are rewritten; the revocation bound without a
   marker is now the next request on an Identity host, not 30 seconds.
2. **The marker is read from the shared store.** The read is
   `ICacheService.GetFromSharedStoreAsync<bool?>` (`SoftDeletedUserMiddleware.cs`), which
   `HybridCacheService` serves from L2 only (`HybridCacheService.cs`) and which is itself
   fail-soft. The interface default is a plain `GetAsync`
   (`ICacheService.cs`), and `MemoryCacheService` is the default when no non-memory
   `IDistributedCache` is registered (`DependencyInjection.Caching.cs`), so the cache-scope
   trade-off is rewritten to keep its memory-only half and drop the per-instance window.
3. **The marker is not always written after the commit.** Under an `ITransactional` command the
   base's save is not the commit, so the marker and the `afterCommit` actions run before it
   (`DeleteUserHandlerBase.cs`). ADC's `DeleteUserCommand` is `ITransactional`
   (`MMCA.ADC.Identity.Application/Users/UseCases/DeleteUser/DeleteUserCommand.cs`); Store's is
   not (`MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserCommand.cs`). The
   ordering bullet now says "after the save".
4. **A failed marker write no longer falls back to a 30-second path.** On an Identity host the
   validator still rejects on the next request; only a host with no validator waits for token
   expiry, which is what the base's remarks describe (`DeleteUserHandlerBase.cs`).
5. **The middleware tests number nineteen.** Three were added: the marker read from the shared store
   (`SoftDeletedUserMiddlewareTests.cs`), a live user not written back, and a deleted
   user still writing the marker. The cached-`false` test now covers a
   legacy-written entry, and `InvokeAsync_CacheWriteThrows_PassesThrough` arms a throwing
   write for a live user that the middleware never performs, so only a deleted-user marker-write test exercises a failed write.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The middleware, the pipeline position, the shared-store marker read, the
fail-open policy and the shared marker write are unchanged. What moved is the erasure workflow ahead of the
save, and the description of the two write-failure tests.

1. **The erasure base revokes refresh sessions before the save.** `DeleteUserHandlerBase` takes an
   optional `IRefreshSessionStore` (`DeleteUserHandlerBase.cs`, documented) and calls
   `RefreshSessionRevocation.RevokeAndAnonymizeAllAsync` before `SaveChangesAsync`, so the revocation and the anonymized session rows commit with the erasure. ADC forwards
   the store to the base (`DeleteUserHandler.cs`), as does Store
   (`MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`). The
   ordering bullet now names that step; the marker still follows the save and precedes the
   `afterCommit` actions.
2. **Both write-failure tests exercise a failed write.** The live-user write test the 2026-10-07
   revision described no longer exists. The two tests are
   `InvokeAsync_DeletedUserAndMarkerWriteThrows_StillReturns401`
   (`SoftDeletedUserMiddlewareTests.cs`) and `InvokeAsync_CacheWriteThrowsForDeletedUser_Returns401`; each arms a throwing `SetAsync` for a user the validator finds deleted. The count stays nineteen. The Decision paragraph is corrected.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The middleware, its place between `RateLimiting` and `Authorization`, the
shared-store marker read, the fail-open policy, the marker write in the shared erasure base and ADC's
in-transaction avatar schedule are unchanged.

1. `MiddlewarePipelineBuilder.Build()` still has four invariants, none naming this step. The code references
   in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The middleware, its place between `RateLimiting` and `Authorization`, the
shared-store marker read, the fail-open policy, the marker write in the shared erasure base, ADC's
in-transaction avatar schedule and the memory-only default cache are unchanged. ADC's delete handler gained a
constructor parameter ahead of `ICacheService`.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The pipeline position (after authentication, before authorization), the
shared-store marker read, the uncached validator query, the lazy resolution, the fail-open policy and the
marker write in the shared erasure base are unchanged. What moved is what the marker means, the step that now
follows this one, the erasure steps ahead of the save, and Store's transaction posture.

1. **The marker means "deleted or locked".** An administrator's lock writes it and an unlock clears
   it through `ISoftDeletedUserMarkerWriter`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Administration/UserAdministrationServiceBase.cs`; ADR-116), the removal through the new `SoftDeletedUserCache.ClearMarkerAsync`
   (`SoftDeletedUserCache.cs`), and a machine-client revocation writes it
   (`MachineClientService.cs`, ADR-140). The validator checks deletion only
   (`SoftDeletedUserValidator.cs`), so a locked user's already-issued token is rejected by
   the marker alone
   (`SoftDeletedUserMiddleware.cs`; `SoftDeletedUserCache.cs`). The Decision gains a
   bullet for it.
2. **The middleware's own marker write follows the host's token lifetime.** The `SetAsync` passes
   the private `MarkerDurationFor(context.RequestServices)` (`SoftDeletedUserMiddleware.cs`),
   which uses the registered `ITokenService.AccessTokenLifetime` plus the bearer clock skew and
   falls back to `MarkerDuration` only with no token service. A matching test was added
   (`SoftDeletedUserMiddlewareTests.cs`), so the suite holds twenty tests, eleven of them branch
   tests.
3. **The key carries the cross-service prefix.** `KeyFor` builds `xsvc:user:deleted:{userId}`
   (`SoftDeletedUserCache.cs`; `CrossServiceCacheKeys.Prefix` at `CrossServiceCacheKeys.cs`).
4. **A view-as guard step now separates this middleware from authorization.** `ViewAsGuardMiddleware`
   runs at `MiddlewarePipelineBuilder.cs` (ADR-137), before `UseAuthorization`, and
   the fitness list orders `SoftDeletedUserFilter`, `ViewAsGuard`, `Authorization`
   (`MiddlewarePipelineOrderTestsBase.cs`).
5. **The erasure base takes the marker writer, not the cache.** Its constructor takes
   `ISoftDeletedUserMarkerWriter` and no `ICacheService`; the base calls
   `markerWriter.MarkDeletedAsync` (`DeleteUserHandlerBase.cs`), and `SoftDeletedUserMarkerWriter`
   writes through `MarkDeletedForAsync` with `MarkerDurationFor(tokenService.AccessTokenLifetime)`
   (`SoftDeletedUserMarkerWriter.cs`, registered at `MMCA.Common.Application/DependencyInjection.cs`).
   The fixed-lifetime `SoftDeletedUserCache.MarkDeletedAsync` (`SoftDeletedUserCache.cs`) has no
   caller in Common `Source/`. Both apps forward the writer (ADC `DeleteUserHandler.cs`; Store `DeleteUserHandler.cs`). The Decision bullet, the closing paragraph and the
   Trade-offs are corrected.
6. **Two pre-save erasure steps were added.** When forwarded, the base blanks the account on view-as
   grants (`DeleteUserHandlerBase.cs`, ADR-137) and schedules a
   `DeleteUserPushInstallationsInternalCommand` whose scheduling failure fails the erasure
   (ADR-114). The ordering bullet names both.
7. **Store's delete command is now `ITransactional`.**
   `MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserCommand.cs`, like ADC's, so in both apps the marker precedes the commit. The ADC/Store contrast
   in the ordering bullet is removed.
8. **A non-memory distributed cache without the hybrid service now fails.** With a non-memory `IDistributedCache` and no
   `AddCommonHybridCache`, resolving `ICacheService` now throws `InvalidOperationException`
   (`DependencyInjection.Caching.cs`); `MemoryCacheService` is returned only with no such cache. The cache-scope trade-off says so.
9. **Related ADRs added**: ADR-137, ADR-116, ADR-140 and ADR-114.
10. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision, the pipeline position, the shared-store marker,
the fail-open policy and the shared erasure write are unchanged. What moved: on a host with a validator a cached `false` no
longer passes the middleware, `Build()` now names this step, the erasure base's pre-save steps are
required, the marker write is confirmed by a read-back, a lock surfaces a failed marker write, and
`ICacheService.GetFromSharedStoreAsync` lost its default body.

1. **A cached `false` is no longer honored.** Only a cached `true` short-circuits
   (`SoftDeletedUserMiddleware.cs`); any other cached value falls through to validator resolution and, on a
   host with a validator, the query; a host with no validator still passes it to the next step. The test in
   `SoftDeletedUserMiddlewareTests.cs` is now `InvokeAsync_StaleFalseEntry_FallsThroughToTheValidator` and
   asserts the validator runs once. The legacy-`false` exception is removed from the cache bullet, the
   marker-write paragraph and the shared-base trade-off.
2. **`Build()` enforces authentication ahead of this step.** `RequirePrecedes(Authentication,
   SoftDeletedUserFilter)` runs at startup (`MiddlewarePipelineBuilder.cs`); the Decision no longer says the startup invariants omit this step. Its position
   relative to `RateLimiting`, `ViewAsGuard` and `Authorization` is still held only by the fitness
   function.
3. **The erasure base's pre-save steps are required.** The refresh-session store, the view-as grant
   store and the internal-command scheduler are non-nullable constructor parameters
   (`DeleteUserHandlerBase.cs`), documented as required, and their steps run unconditionally. The ordering
   bullet no longer describes them as conditional.
4. **The marker write is confirmed in the shared store.** `SoftDeletedUserCache.MarkDeletedForAsync`
   (`SoftDeletedUserCache.cs`) reads the marker back through `GetFromSharedStoreAsync`, retries once and then throws `InvalidOperationException`. The erasure base catches it as best effort (`DeleteUserHandlerBase.cs`).
5. **A lock surfaces a failed marker write.** The lock revokes the sessions anyway and answers a 503
   `UserAdministration.LockMarkerNotWritten` error (`UserAdministrationServiceBase.cs`, code); an unlock clears the marker only when it lifted a lock. The lock bullet
   says so and the silent-degradation trade-off is scoped to erasure.
6. **`GetFromSharedStoreAsync` has no default body.** The interface member is abstract
   (`ICacheService.cs`, the no-local-tier contract);
   `MemoryCacheService` implements it as `GetAsync` (`MemoryCacheService.cs`). The cache
   bullet and the cache-scope trade-off cite those instead of a default body.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision, the pipeline position, the step order, and the startup
invariant are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision, the marker-only path on Helpdesk and the `ITransactional`
delete commands in both apps are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The middleware, its pipeline position, the shared-store marker, the
fail-open policy and the shared erasure write are unchanged. What changed is the description of
Helpdesk, of the SSR prerender pass, and of one constructor parameter.

1. **Helpdesk hosts an Identity module.** `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`
   names `IdentityModule` beside `TicketsModule`, and `AddModuleIdentityApplication` registers no
   `ISoftDeletedUserValidator`. The marker-only outcome is the same, but the reason is a missing
   registration, not the absence of Identity, so the example moved from the "Services that do not host
   Identity" bullet to the "Enforcement depends on registration" trade-off. The live sections now tie
   the fallback query to a host that registers the validator, not to hosting Identity, and name ADC and
   Store as the two apps that close the shared validator over their `User`.
2. **The prerender pass is not gated by this middleware.** `UseMmcaBlazorWebPipeline`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`) runs the
   cookie refresh, authentication and authorization without `SoftDeletedUserMiddleware`, and
   `SessionCookieAuthenticationHandler` checks only that the token is readable and unexpired. A deleted
   or locked user's unexpired token still renders prerendered HTML, and the API refuses the call. The
   ADR-022 entry under Related says so.
3. **ADC forwards an ordinary refresh-session store.** The `DeleteUserHandler` parameter is
   `IRefreshSessionStore`; only `IViewAsGrantStore` is a view-as type. The Decision is corrected.
4. **The marker names the tenant where user ids repeat (MMCA.Common v1.365.0).** `SoftDeletedUserMarkerWriter`
   asks `IAccountDatabaseTenant` whether the accounts of its scope are in the tenant's own database
   ([ADR-073](073-multi-tenancy-model.md)) and writes the key with the tenant only then. A token of such an account
   carries `acct_tenant` (`AuthClaimTypes.AccountTenant`,
   `MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/AuthClaimTypes.cs`) and is checked against that one key. A token
   without the claim is checked against the key without a tenant and, when its tenant is known, against that
   tenant's key as well, which covers a token issued before the claim existed or minted by the app itself. In such
   an app the other services are upgraded before Identity, because an older service does not read the key with the
   tenant. An app without tenants writes and reads the same key as before.
