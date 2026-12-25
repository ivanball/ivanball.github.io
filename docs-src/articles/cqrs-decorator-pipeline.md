# The CQRS decorator pipeline: logging, caching, and transactions without touching a handler

> Series: MMCA.Common · Article #7 (deep-dive) · Pillar P2 · Group G05 · Rubric §1,§6,§10 ·
> ADR-014, ADR-079 · Status: grounded in `Website/docs-src/adr/014-cqrs-decorator-pipeline.md`,
> `Website/docs-src/adr/079-shared-http-middleware-pipeline.md`, `MMCA.Common/AGENTS.md`
> (the "CQRS Decorator Pipeline" and "DI Registration Sequence" sections), and
> `Website/docs-src/onboarding/group-05-cqrs-pipeline.md`. No em dashes.

**Subtitle:** Cross-cutting concerns belong around a handler, not inside it. Here is a decorator
pipeline where logging, validation, and transactions (and, on a host opt-in, caching) wrap every command
and query, and a handler stays a single method of business logic.

---

Open a command handler in a typical .NET service and count how much of it is the actual use case.

You will find a transaction scope. A log line at the start and a stopwatch at the end. A cache eviction
call after the save. Maybe a feature-flag check up top. Somewhere in the middle, four lines that are the
thing the handler is actually for. The cross-cutting concerns outnumber the business logic, they are
copy-pasted into every handler with subtle drift, and the order they run in is whatever order someone
typed them.

That is the problem the CQRS decorator pipeline solves. A handler holds only its use-case logic. Logging,
validation, and transactions (and caching, on a host that opts in) live in decorators that wrap the
handler uniformly, in a known order, and the handler never knows they are there.

## Why it matters

The scattered approach fails in two specific ways.

First, **drift**. When the transaction boilerplate lives in every handler, one handler eventually forgets
it, or wraps the wrong span, or commits before it should. There is no single place to read "how do we do
transactions here," so the answer is "differently in each file."

Second, **implicit ordering**. The order in which cross-cutting concerns run is load-bearing, and when it
is emergent from hand-written code nobody can see it. Should validation run before or after the
transaction opens? Should cache invalidation happen inside the transaction or after the commit? These are
correctness questions, and scattered code answers them by accident.

The decorator pipeline makes both problems go away: each concern is written once, and the order is
declared in one place on purpose.

## The shape: thin handlers, fat pipeline

Every write and every read in MMCA.Common is a use case behind one of two interfaces:

```csharp
public interface ICommandHandler<in TCommand, TResult>
{
    Task<TResult> HandleAsync(TCommand command, CancellationToken cancellationToken = default);
}

public interface IQueryHandler<in TQuery, TResult>
{
    Task<TResult> HandleAsync(TQuery query, CancellationToken cancellationToken = default);
}
```

One method each. `TResult` is almost always a `Result` or `Result<T>` (the railway error type from
ADR-013): a handler returns a failure value, it does not throw for expected error paths. Commands mutate
state, queries are side-effect-free reads, and splitting them into two interfaces is what lets the
container apply a *different* set of concerns to each. Both get validation, only writes get
transactions, and a host that opts into the query cache gets read-through result caching on reads.

A decorator implements the *same* interface, takes the next handler in via its constructor, does its one
cross-cutting job, and delegates. Because each decorator is itself an `ICommandHandler` or
`IQueryHandler`, they nest arbitrarily, and the concrete handler at the bottom never knows it is wrapped.
That is the textbook Decorator pattern applied to the application boundary.

## How the pipeline is assembled, and why order is the whole game

The wiring is the framework's own decoration helper, an internal `TryDecorateWith` extension linked
into the Application package (no third-party container extension). `AddApplicationDecorators()` writes
each chain as a list, **outermost first, exactly as a request travels through it**, and a private helper
applies that list innermost first: each decoration wraps the registration as it stands, so the last one
applied is the outermost at runtime. Reading the registration site top to bottom reads the execution
order.

For commands, outermost to innermost, the chain is seven decorators deep by default, and eight once the
host opts into the query cache:

```
ViewAs -> FeatureGate -> Authorization -> Logging -> [Caching] ->
Validating -> Timeout -> Transactional -> Concrete Handler
```

And for queries, two decorators shorter (five, or six with the cache): everything the command chain
carries except the view-as guard and the transaction.

```
FeatureGate -> Authorization -> Logging -> [Caching] ->
Validating -> Timeout -> Concrete Handler
```

The bracketed Caching pair is the one conditional position. It is registered only when the host calls
`AddQueryCaching()` before the pipeline closes; without that call the pair is left out of both lists,
every other position is unchanged, and the `IQueryCacheable` and `ICacheInvalidating` markers are inert.
Both production applications run the default chains, and the reference app opts in.

(The framework also ships an optional pair of MiniProfiler decorators, `ProfilingCommandDecorator` and
`ProfilingQueryDecorator`, registered only by a separate opt-in `AddApplicationProfiling()` call; called
after `AddApplicationDecorators()`, they wrap both chains from the outside. The composed service host
`AddMmcaServiceHost` makes that call, with the profiler's services and middleware, only when
`ApplicationSettings:UseMiniProfiler` is true, which it is not by default.)

Each position is a deliberate cost-and-correctness argument:

- **The view-as guard is outermost on commands, and exists only there.** A staff user viewing the app as
  another user (ADR-137) can read but never write in that user's name, so while the caller holds a
  view-as token every command is refused with `Error.Forbidden("Auth.ViewAsReadOnly", ...)` before any
  feature-flag lookup, permission check, log scope, validation, or transaction. The HTTP edge already
  refuses unsafe methods for such a caller; this is the second layer, the one that also covers a command
  sent from a GET handler or a hub method. An ordinary caller pays one claim lookup and passes straight
  through. Queries carry no such guard, because reading is exactly what a view-as session is for.
- **Feature-gating is outermost on queries, and directly inside the view-as guard on commands,** so a
  disabled feature is rejected with zero downstream work: no
  permission lookup, no log scope, no cache touch, no validation, no transaction. It short-circuits with
  a `NotFound` failure when the flag is off. It also sits outside the permission check on purpose: a
  feature that is off must answer the same way for every caller rather than leaking which permission
  guards it.
- **Authorization sits directly inside the gate** and outside caching. Both decorators delegate to one
  shared `AuthorizationGate.Evaluate(...)` helper that answers with a denial `Error` or with `null`, and
  it applies one check, the capability check: a request declaring `IRequiresPermission` is granted when
  the permission registry grants one of the caller's roles, or when the principal carries a matching
  permission claim, and is otherwise denied with `Error.Forbidden("Authorization.PermissionDenied", ...)`
  without invoking the handler. The placement in the chain is the whole point: a cache lookup ahead of the permission check would serve
  another caller's rows to a principal not allowed to run the query, and a denied command never starts
  a transaction or runs validation either.
- **Logging sits inside the gate and the permission check** so it measures only *enabled, authorized*
  executions. It opens a structured log scope carrying the correlation id, times the whole inner pipeline
  with `Stopwatch.GetTimestamp()` (a timestamp rather than a `Stopwatch` instance, one fewer allocation
  per command), and records the duration to an OpenTelemetry histogram under one of four outcomes:
  `completed`, `failed` (a business failure), `cancelled` (the caller's own token was cancelled, logged
  at Debug rather than counted as a fault), and `exception`. The exception line carries the exception
  type name, not the exception object: the exception is rethrown untouched, and the boundary that
  finally handles it logs the single Error row with the stack.
- **Caching, when the host opts in, sits outside validation**, so a validation failure never touches
  the cache, and a failure `Result` (which persisted nothing) skips eviction. A handler that *throws*
  still gets the eviction before the exception is rethrown, because a throw can come after the write
  committed (a post-save hook on a command that is not `ITransactional`); when the throw rolled the
  write back instead, the eviction costs one cache miss.
- **Validation sits outside the transaction** so a malformed command never opens a database transaction.
  The validating decorator takes every registered `IValidator<TCommand>`, runs them one after another
  (sequentially on purpose, since a validator may reach the database through a scoped repository and a
  `DbContext` is not thread-safe), and, when any of them fails, returns one `Result` failure carrying the
  union of their errors, each tagged `ErrorType.Validation` (which the API edge maps to HTTP 400),
  *without ever calling the handler*. Those validators are composed from reusable rule fragments rather than copy-pasted
  per command, a validation kit that gets its own deep-dive later in the series. On the query side the
  same concern sits one layer deeper, *inside* caching, for a deliberate reason: a cached entry can only
  exist because the same query already passed validation when that entry was produced, so re-validating
  on a cache hit spends work to reach a conclusion already reached.
- **The timeout budget sits inside validation and outside the transaction**, so it covers the database
  work that actually hangs, never charges the caller for validation time, and cancels the transaction
  instead of leaving it open. On the query side it is innermost, so a cache hit is served without
  starting a budget at all.
- **Transaction is innermost**, closest to the handler, so the unit-of-work boundary is as tight as
  possible.

Place a decorator at the wrong depth and you silently change semantics: validate *inside* the transaction
and you open a database transaction for a request you were going to reject anyway. Cache *outside* the
permission check and you hand one caller's rows to another. That is exactly why the order is hard-coded
and documented inline at the registration site, not config-driven, and why the registration method
carries a text nesting diagram of both chains in its own doc comment.

## Transactional behavior, in detail

The transactional decorator wraps the handler in `IUnitOfWork.ExecuteInTransactionAsync` **only when the
command implements `ITransactional`**. Three outcomes, three behaviors:

- **An exception from the handler rolls back.** The transaction unwinds, nothing is persisted.
- **A business failure (`Result.IsFailure`, no exception) also rolls back.** This is the subtle one. A
  failed `Result` means the handler decided "no" through a value rather than an exception, and the unit of
  work treats that decision exactly like a thrown fault:
  `if (result is Result { IsFailure: true }) { RollbackTransaction(); return (result, null); }`. Atomicity wins
  over partial persistence, so any writes the handler made before returning the failure are discarded, and
  the deferred domain events roll back with them. Cache invalidation (on a host running the caching
  pair) is skipped as well, because nothing committed and there is nothing stale to evict.
- **A success commits and then, with the cache opted in, invalidates it.** Only a success reaches the commit,
  and only after one pre-commit check: internal-command rows the handler enrolled are saved inside the
  transaction, but any other tracked change it left unsaved throws an `InvalidOperationException`
  and the whole unit rolls back, because committing would silently discard that change while
  reporting success. A nested transactional call joins the outer transaction and leaves the commit to
  the outermost call. In-process domain events are flushed *after* the commit, so a handler never acts on state that could
  still roll back, and cache eviction runs *outside* the transaction boundary against committed state.
  The one failure this cannot classify is the commit itself: the database may have applied the
  transaction and lost only the acknowledgement, so a failed commit is never retried or treated as a
  rollback. It surfaces as a `TransactionCommitAmbiguousException`, its writes possibly durable, and
  the caller owns recovery.

That "a business failure rolls back like an exception" rule is the kind of decision that, in scattered
code, would be implemented three different ways in three handlers. Here it is one place, one behavior,
every command.

## Opt in by marker interface: pay only for what you use

The pipeline is registered for *every* handler, but most decorators are dormant unless the use case asks
for them, through a set of tiny marker interfaces:

```csharp
// Open a DB transaction around this command.
public sealed record PlaceOrderCommand(...) : ITransactional;

// Evict cached reads under "Catalog:Products" after this command succeeds (host opt-in: AddQueryCaching).
public sealed record UpdateProductCommand(...) : ICacheInvalidating
{
    public string CachePrefix => "Catalog:Products";
}

// Read-through cache this query under a stable key (same host opt-in).
public sealed record GetProductQuery(...) : IQueryCacheable
{
    public string CacheKey => $"Catalog:Products:{ProductId}";
    public TimeSpan CacheDuration => TimeSpan.FromMinutes(5);
}

// Deny this command with a Forbidden failure unless the caller holds the permission.
public sealed record DeleteProductCommand(...) : IRequiresPermission
{
    public string Permission => "catalog.products.delete";
}

// Give this query its own execution budget.
public sealed record GetSalesReportQuery(...) : IHasTimeout
{
    public TimeSpan Timeout => TimeSpan.FromSeconds(10);
}
```

Each marker-driven decorator does an `is`-check (`command is ITransactional`, `command is
IRequiresPermission`, and so on) and passes straight through when the interface is absent. Three
decorators carry no marker: logging always runs, validation passes straight through when no
validator is registered for the request, and the view-as guard keys on the caller's token rather than
on the request. A read-only command pays nothing for
transactions. An un-cached query pays nothing for caching. The authorization decorator is a defense in
depth layer that moves the capability check next to the use case, so a request that declares a
permission is checked the same way whether it arrives over HTTP, gRPC, an integration event handler, or
an internal command. A request that declares none runs for any caller the hop admits: over HTTP it still
sits behind the endpoint's `[Authorize]` policy, but on the other hops nothing else stands in front of
it. That openness is meant to be chosen, not inherited, so `[AuthorizationNotRequired(reason)]` records
the decision, and a repo that adopts `RequestAuthorizationDeclarationTestsBase` fails its build on any
concrete request that neither implements `IRequiresPermission` nor carries the attribute. A timeout of `TimeSpan.Zero` or
less means "no budget" and passes the caller's token through untouched, because a misconfigured value must
not fail every request instantly. The *capability* is uniformly present for
every handler, but the *cost* is opt-in per handler. Leaving a marker off is a genuine decision too, not
just an oversight: a command whose writes already flush through a single atomic `SaveChangesAsync` gains
nothing from `ITransactional` except a wider lock window across whatever the handler runs first (a
cross-service price fetch, say), so it deliberately stays unmarked and lets optimistic concurrency guard
the read-then-write gap.

This is the Open/Closed Principle made literal. A new handler turns a concern on by implementing an
interface. There is no decorator to write, no registration to add, no pipeline to touch. The pipeline is
closed for modification and open for extension, and "extension" is one interface on a record.

## The DI sequence that makes it work

Because decoration can only wrap registrations that already exist, the decorators must be registered
*after* every module's concrete handlers. One step of this sequence is load-bearing, and only one:

```csharp
services.AddApplication()                              // core services, event dispatcher
    .AddInfrastructure(configuration)
    .AddAPI(modulesSettings)
    .ScanModuleApplicationServices<ModuleAClassRef>()  // Module A handlers, validators, mappers
    .ScanModuleApplicationServices<ModuleBClassRef>()  // Module B handlers, validators, mappers
    .AddApplicationDecorators();                       // MUST be last: decoration wraps existing handlers
```

ADR-014 is precise about the scope of the constraint: only the decorators-last ordering is
load-bearing, and the relative position of `AddInfrastructure` and `AddAPI` is not. Hosts are free to
arrange those two however they like.

`AddApplicationDecorators()` **must be last** among the application registrations. Call it before a
module's handler scan and decoration finds nothing to wrap, so that module's handlers would run with
no feature gate, no authorization, no logging, no validation, and no transactions. The cache opt-in
follows the same rule: `AddQueryCaching()` is a flag that `AddApplicationDecorators()` reads, so it runs
before that call, and after it the opt-in throws.

Which is why the framework does not leave that to the host's memory. `AddApplicationDecorators()` seals
the pipeline on the service collection as its final act, and the registration methods that add
handlers in bulk (the module scan, the entity CRUD helpers) check the seal first and throw an
`InvalidOperationException` naming the caller: *"anything registered now would run completely
undecorated. Move this call before AddApplicationDecorators(), or compose the whole sequence with
AddMmcaApplicationPipeline(...)"*. The constraint is real either way; the difference is that violating
it stops the host at startup with the fix in the message, instead of booting a service that quietly
does less.

The suggestion in that message is the shorter road. `AddMmcaApplicationPipeline(configure)` composes the
whole sequence itself: it registers the application services, hands a builder to the delegate for the
module scans and anything else the host wants registered, and finishes with
`AddApplicationDecorators()`, so the ordering rule is executed by the framework rather than remembered
by the host:

```csharp
services.AddMmcaApplicationPipeline(pipeline => pipeline
    .ScanModule<TicketsClassReference>()
    .Register(s => moduleLoader.DiscoverAndRegister(
        s, configuration, appSettings, moduleSettings, moduleAssemblies)));
```

## The same argument, one layer out: the HTTP pipeline

The decorator chain covers everything that happens once a command or query reaches a handler. But the
request had to cross an edge to get there, and that edge is an ordered chain too: ASP.NET Core
middleware. It has exactly the same failure mode. Put the rate limiter before authentication and it
partitions every request as anonymous. Put a tenant resolver before authentication and it reads an
empty principal. Redirect a gRPC call to HTTPS and the call breaks. Each of those compiles, passes
every analyzer, and reads as correct.

So the framework treats the edge the way it treats the decorators: one fixed order, written down
once, called by every host. `UseCommonMiddlewarePipeline()` is a single extension method over
`WebApplication` that registers the whole edge and finishes by mapping controllers:

```
exception handler -> correlation id -> request localization -> forwarded headers ->
HTTPS redirect (skipped for cleartext HTTP/2) -> response compression -> routing ->
JSON body size limit -> CORS -> authentication -> tenant resolution -> rate limiter ->
soft-deleted-user check -> view-as guard -> authorization -> output cache ->
JWKS + OIDC discovery -> controllers
```

The builder re-validates six of those orderings when it builds the step list, one of them a strict
adjacency, each with its reason carried in the exception it would throw. An invariant binds only while
both of its steps are present, so a host that drops a whole capability stays legal:

- **Authentication immediately before tenant resolution.** The claim-first tenant strategy reads the
  request principal, which carries the token's claims only once authentication has run.
- **Authentication before the rate limiter.** The global partition keys on the authenticated
  principal and by default meters anonymous traffic per client address, so an unpopulated user makes
  every request look anonymous: signed-in users behind one address share the anonymous allowance and
  the per-user cap never engages.
- **Forwarded headers before the HTTPS redirect.** The redirect decision has to see the proxy-reported
  scheme from `X-Forwarded-Proto` rather than the internal transport scheme.
- **Authentication before the soft-deleted-user check, and before the view-as guard.** Both read the
  authenticated principal (the subject, and the view-as claim), so either one ahead of authentication
  sees every request as anonymous and lets it through.
- **Routing before the view-as guard.** The guard reads the selected endpoint's metadata to let the
  end-view-as action through, and before routing no endpoint is selected.

The gRPC exemption on the HTTPS redirect is a step predicate rather than an ordering rule, and it is keyed
on the protocol Kestrel negotiated, not on the request's content type. The step runs ahead of routing,
so no endpoint metadata exists yet; what does exist is the negotiated protocol, which no header can
fake. Cleartext HTTP/2 is exactly the gRPC-over-plaintext case that a 307 would break, and every
browser-reachable request is HTTP/1.1 or HTTP/2 over TLS, so it keeps being redirected instead of being
served plaintext on the strength of a forged header.

The pieces that only some hosts need are registered unconditionally too. Tenant resolution is
always in the chain and stays inert unless the host called `AddMultiTenancy` and set
`Tenancy:Enabled`. The view-as guard (ADR-137) is always present too: a request without a view-as
token passes on one claim lookup, a view-as request with any method other than GET, HEAD, or OPTIONS
is answered 403 (bar the end-view-as action and endpoints a host marks read-only), and while
`ViewAs:Enabled` is false every view-as request is answered 401. The soft-deleted-user check (which
sits after the limiter and ahead of the view-as guard and authorization, so a revoked account is
rejected before any endpoint gets to authorize it) has no setting at all: on every
host it answers an authenticated request with a 401 when the shared cache carries that user's
deleted marker, and only a host that registers an `ISoftDeletedUserValidator` (the one hosting
Identity) falls back to the database on a cache miss, while every other host passes the request
through. That keeps the edge literally one shape on every host rather than a per-host permutation, so
a diff between two hosts' pipelines is empty by construction. Every REST and gRPC service host in both
production applications calls the method, and so does the reference app.

The edge carries the same two defenses as the decorator chain it mirrors. First, **the order is
frozen by a test, not by review**. Every step is named and the defaults are seeded by a builder, so
the order is data: a conformance test base mirroring the decorator one asserts the step sequence in
the fast unit tier, and a reorder goes red before the semantics go quiet. Swapping two steps still
compiles and still passes every analyzer, but it no longer passes the test pass. Second, **the
extension point is scoped**. The method takes an optional configure delegate: a host can insert,
replace, or remove steps by name, and the builder re-validates the load-bearing orderings at
startup, so a customized edge fails while the host is starting instead of misordering silently. A
host whose edge is genuinely different still composes its own, which is what the Blazor UI hosts and
the YARP gateways do; the escape hatch comes in two sizes, not one.

## Trade-offs, honestly

The pipeline is not free. ADR-014 names the first two rough edges, and the third follows from the
design:

- **Decorators must come after handlers.** That one step of the DI sequence is a constraint, not a
  suggestion, and the guard that turns violating it into a startup exception is itself extra machinery:
  a seal on the service collection that each handler-registering method has to check.
- **A new concern means a new decorator at the correct depth.** Inserting it at the wrong position can
  silently change semantics, as with validating inside the transaction. Adding to the pipeline requires
  understanding the ordering argument, not just appending a class. Authorization and
  timeout show why: both sit *between* other decorators, and placing either one wrong is a
  correctness bug rather than a style choice.
- **The chain is deep.** Every command walks seven decorators and every query five (eight and six on a
  host that opts into the query cache), even when it declares none of the markers, because each one in
  the chain wraps every handler and decides at runtime whether it has work to do. The pass-through cost of a dormant decorator is small, but it is not zero, and it grows every
  time a concern is added.

The response to the second one is the interesting part, because the order is defended by more than
comments and review. A reusable conformance test base resolves the
handlers from a real service collection, unwraps the constructed object graph by reflection, and asserts
both sequences outermost-first, including that the innermost element is not itself a decorator. Both
expected sequences are `protected virtual`, so a consumer whose chain differs can override them, and a
third virtual, `UsesQueryCaching` (false by default), decides whether the caching pair is expected, so a
host states its opt-in instead of rewriting a list. MMCA.Common pins both shapes in its own test pass,
one subclass per shape (without the cache, and with `AddQueryCaching()`), neither overriding a list.
Reorder an entry in either registration list and the test goes red before the semantics go quiet.

None of these are reasons to scatter the concerns back into the handlers. They are the reasons to keep
the ordering documented in one place, pinned by a test, and to treat the DI sequence as load-bearing.

## Apply this even without MMCA

The idea ports to any DI container that supports decoration (Scrutor for Microsoft.Extensions.DI,
or the equivalent in your stack):

1. Define a **single handler interface** per category (command, query) returning a result type, and keep
   handlers to one use case each.
2. Write each cross-cutting concern as a **decorator** over that interface, not as code inside handlers.
3. **Declare the order explicitly** in one place, and write down *why* each concern is at its depth
   (validation before the transaction, cache eviction after the commit).
4. Make decoration **opt-in by marker interface** so handlers pay only for the concerns they declare.

The takeaway is the argument ADR-014's Context makes, in one line: **if a concern is cross-cutting, it should wrap the
handler, not live inside it. The order it wraps in is a design decision you write down once, not an
accident you rediscover per file.**

---

**What we covered:** why cross-cutting concerns scattered into handlers drift and hide their ordering, how
the MMCA.Common pipeline wraps every command with `ViewAs -> FeatureGate -> Authorization -> Logging ->
[Caching] -> Validating -> Timeout -> Transactional` decorators in a deliberate order, the Caching pair
present only on a host that calls `AddQueryCaching()` (and every query with the same chain minus the
view-as guard and the transaction), how `ITransactional` / `ICacheInvalidating` / `IQueryCacheable` /
`IRequiresPermission` / `IHasTimeout` make each concern opt-in, why
`AddApplicationDecorators()` must be registered last and how sealing the pipeline turns forgetting that
into a startup exception, how a conformance test pins the order instead of leaving it to comments, and
how the same fixed-order argument runs one layer out at the HTTP edge through a single shared
middleware pipeline.

**Next in the series:** the reusable validation kit that plugs into this pipeline's Validating
decorator, composed from shared rule fragments instead of copy-pasted per command.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the 2-minute ADR-014 behind this
pattern, or `dotnet add package MMCA.Common.API` and try it.*
- Repo: `https://github.com/ivanball/MMCA.Common`
- ADR-014 (CQRS decorator pipeline): `Website/docs-src/adr/014-cqrs-decorator-pipeline.md` in the docs site.
- ADR-079 (shared HTTP middleware pipeline): `Website/docs-src/adr/079-shared-http-middleware-pipeline.md` in the docs site.

*Tags: .NET, C Sharp, Software Architecture, CQRS, Design Patterns*

*Notes: 2026-12-24: the rate-limiter ordering bullet says anonymous traffic is metered per client address, not left
unlimited (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:53-83`,
default 300 at `.../RateLimiting/RateLimitingSettings.cs:130`); the opening and two code comments name caching as a host
opt-in (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs:182`, `:240`).
2026-12-11 refresh, re-verified 2026-12-11 against MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:14`; tag at
Common HEAD). Anchors below were opened this run unless marked "carried" (last re-read 2026-11-25 or earlier, not
reopened this run). `DependencyInjection.cs` is split into six partial files (main, `Crud`, `ModuleScanning`,
`Extensibility`, `ProcessManagers`, `Webhooks`).
**2026-12-11 entry (MMCA.Common v1.344.0).** Body changes, each against the source line opened:
(1) Decoration engine: Scrutor left the package graph in v1.324.0 (audit anchor `MMCA.Common/CHANGELOG.md:586`, not
reopened); decoration runs on the internal `TryDecorateWith`
(`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs:115`). The subtitle, the "How the pipeline
is assembled" opening, the DI-sequence prose and code comment, the trade-offs and the conformance paragraph drop
`TryDecorate`. `AddApplicationDecorators` (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs:149`,
doc `:82-147`, "Listed in execution order" `:87-89`) writes both lists outermost first (commands `:171-182`, queries
`:184-193`), and `DecorateInExecutionOrder` (`:407-413`) applies them innermost first.
(2) Caching opt-in (v1.324.0): `var caching = IsQueryCachingEnabled(services)` (`:166-169`, helper `:380`) gates
`CachingCommandDecorator` (`:178`) and `CachingQueryDecorator` (`:190`); `AddQueryCaching()` (`:227`, doc `:200-226`,
seal check `:229`). Default depth is 7 commands and 5 queries, 8 and 6 with the opt-in; the chain diagrams, the trade-off
count, the "Why order" paragraph and the closing summary bracket Caching. Adopters: Helpdesk opts in
(`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:131`, before `AddMmcaApplicationPipeline` `:141`); no
`AddQueryCaching` match under `MMCA.ADC/Source` or `MMCA.Store/Source` (Grep, `*.cs`, this run). Queries are validated
too (`ValidatingQueryDecorator` `:191`), so the "Writes get ... reads get" sentence is reworded.
(3) Authorization gate: one check only, `IRequiresPermission`
(`MMCA.Common.Application/UseCases/Decorators/AuthorizationGate.cs:41` `Evaluate`, check `:47-48`, `Error.Forbidden`
`:52-55`, summary `:9-12`). `IRequiresMfa` and the step-up branch were removed in v1.324.0 (audit anchor
`CHANGELOG.md:584`); `UseCases/Markers/` holds no `IRequiresMfa.cs` (Glob, this run). The MFA paragraph and the
closing-summary marker are dropped.
(4) Logging outcomes: four, `failed` `:50`, `completed` `:55`, `cancelled` `:68` (the caller's own token,
`catch ... when (cancellationToken.IsCancellationRequested)` `:60-69`, logged at Debug per `:62-65`), `exception` `:88`;
the exception line omits the exception object (`:75-81`); `Stopwatch.GetTimestamp()` `:40` (all
`LoggingCommandDecorator.cs`).
(5) Caching bullet: `CachingCommandDecorator.cs` evicts on a throw then rethrows (summary `:18-22`, code `:71-77`) and
skips eviction only on a failure `Result` (`:80-85`). The `DependencyInjection.cs:134-135` rationale comment still says
"a rollback ... leaves cache intact"; the article follows the code.
(6) Open-by-default requests: `AuthorizationNotRequiredAttribute`
(`MMCA.Common.Application/UseCases/Markers/AuthorizationNotRequiredAttribute.cs:19`, summary `:4-8` "runs for anyone,
whatever hop reaches it", test reader `:11-13`) and `RequestAuthorizationDeclarationTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Security/RequestAuthorizationDeclarationTestsBase.cs:24`).
The marker paragraph now says an undeclared request is open on non-HTTP hops.
(7) Code sample: `ModuleLoader.DiscoverAndRegister`
(`MMCA.Common.Application/Modules/ModuleLoader.cs:58-63`) takes five parameters; `environmentName` dropped, matching the
XML example at `DependencyInjection.cs:281-284`.
(8) HTTP edge: `CreateDefault()` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs:32`,
19 steps): exception handler `:35`, correlation id `:39`, request localization `:43`, forwarded headers `:50`, HTTPS
redirect `:57` (`IsCleartextHttp2` used `:72`, declared `:365`), response compression `:75`, routing `:79`,
`JsonBodySizeLimit` `:83-87`, CORS `:89`, authentication `:95`, tenant resolution `:99` (comment `:101-104`), rate
limiting `:107` (comment `:109-112`), soft-deleted-user filter `:115`, view-as guard `:119` (comment `:121-125`),
authorization `:128`, output cache `:132`, JWKS `:136`, OIDC discovery `:145`, controllers `:149`. `PreForwardedCapture`
was removed in v1.331.0 (ADR-079 `Website/docs-src/adr/079-shared-http-middleware-pipeline.md:32`, `:483-484`,
`JsonBodySizeLimit` `:503`). `Build()` (`:257`, summary `:227-256`) enforces six invariants, one strict adjacency:
authentication immediately before tenant resolution `:259-262`, authentication before rate limiting `:264-267`,
forwarded headers before HTTPS redirect `:269-272`, authentication before soft-deleted-user filter `:274-277`,
authentication before view-as guard `:279-282`, routing before view-as guard `:284-287`. The capture bullet is removed.
`MiddlewarePipelineOrderTestsBase.ExpectedStepNames`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/MiddlewarePipelineOrderTestsBase.cs:38`) lists
`JsonBodySizeLimit` `:47` and `ViewAsGuard` `:53`.
(9) Trade-offs: ADR-014 marks "Registration order is the reverse of execution order" withdrawn
(`Website/docs-src/adr/014-cqrs-decorator-pipeline.md:158-161`, Revision (2026-11-30, v1.324.0) `:763`) and names two
remaining edges (`:162-165`); the bullet is removed, "the third one" becomes "the second one", and the intro says the
depth edge is the article's own.
(10) Conformance: `DecoratorPipelineOrderTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/DecoratorPipelineOrderTestsBase.cs:39`) adds
`UsesQueryCaching` (`:56`, default false) beside the `protected virtual` lists (`:62`, `:78`, Caching spliced at `:68`,
`:83`). Common's subclasses: `DecoratorPipelineOrderTests`
(`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/DecoratorPipelineOrderTests.cs:25`, `queryCaching:
false` `:28`) and `DecoratorPipelineOrderWithQueryCachingTests` (`:75`, `UsesQueryCaching => true` `:78`); neither
overrides a list.
**DI sequence (re-read 2026-12-11).** `ThrowIfPipelineSealed` is called by the module scan
(`DependencyInjection.ModuleScanning.cs:52`), the CRUD helpers (`DependencyInjection.Crud.cs:80,142,193`),
`AddApplicationDecorators` (`DependencyInjection.cs:151`), `AddQueryCaching` (`:229`) and `AddMmcaApplicationPipeline`
(`:290`; method `:288`, sequence `:292-296`); the guard is declared `:418` with the quoted message at `:422-426`, and
`SealPipeline` (`:415-416`) is called at `:195`. `VerifyDecoratorPipeline()` is the opt-in fitness check (`:325`).
Optional profiling: `AddApplicationProfiling()` (`:241`) decorates both chains at `:243-244`. Carried:
`AddNotificationApplicationServices()` does not check the seal (`MMCA.Common.Application/Notifications/DependencyInjection.cs`);
`AddMmcaServiceHost` calls `AddApplicationProfiling()` only when `ApplicationSettings:UseMiniProfiler` is true (also
stated in `MMCA.Common/AGENTS.md`, CQRS section); production service hosts compose with `AddMmcaApplicationPipeline`
(for example `MMCA.ADC.Conference.Service/Program.cs`, `MMCA.Store.Catalog.Service/Program.cs`).
**Markers (re-listed 2026-12-11).** `UseCases/Markers/` holds seven interfaces (`ITransactional`, `ICacheInvalidating`,
`IQueryCacheable`, `IRequiresPermission`, `IHasTimeout`, `IFeatureGated`, `ISharedQueryCache`) plus the
`EntityCachePrefix` helper and `AuthorizationNotRequiredAttribute` (Glob, this run). Carried: member anchors
`ICacheInvalidating.CachePrefix`, `IQueryCacheable.CacheKey`/`CacheDuration`, `IRequiresPermission.Permission`,
`IHasTimeout.Timeout`, and the handler contracts `UseCases/Contracts/ICommandHandler.cs:9`, `IQueryHandler.cs:9`.
**Carried (last re-read 2026-11-25, not reopened).** The view-as guard bullet (`ViewAsCommandDecorator.cs:21`,
`IsViewAs()` `:38-39`, `Error.Forbidden("Auth.ViewAsReadOnly", ...)` `:42-44`); the feature-gate pass-through and
`NotFound` short-circuit (`FeatureGateCommandDecorator.cs`); validators run sequentially and pass through when none is
registered (`ValidatingCommandDecorator.cs`, `ValidationFailureExtensions.cs:21`, `ErrorHttpMapping.cs:22`); timeout
pass-through for a budget `<= TimeSpan.Zero` and `Error.Unavailable("Request.TimedOut", ...)` (`TimeoutCommandDecorator.cs`,
re-read 2026-11-30); the transactional path (`DbContextFactory.ExecuteInTransactionAsync`, the business-failure
rollback, `FlushEnrolledCommandsBeforeCommitAsync`, `TryCommit()`, `TransactionCommitAmbiguousException`, post-commit
`FlushDeferredAsync`); `ViewAsGuardMiddleware` (401 when `ViewAs:Enabled` is false, 403 on an unsafe method except the
end-view-as action and host-marked read-only endpoints); `SoftDeletedUserMiddleware`; `WebApplicationExtensions.cs`;
ADR-079 `:9-16`; and the adopters' `UseCommonMiddlewarePipeline()` calls (Helpdesk re-confirmed this run at
`Program.cs:163`).
**Mapping.** Carried: rubric sections 1 (`Website/docs-src/governance/ArchitectureEvaluationCriteria.md:122`), 6 (`:229`)
and 10 (`:329`); the header ADR cell lists 014 and 079 per the 2026-10-22 owner decision, matching the README row. The
view-as guard rests on ADR-137, which neither the header ADR cell nor the README row names; left for the mapping owner,
since the README row is outside this run's scope.
**History.** The 2026-11-25 refresh added the view-as guard (ADR-137) to the command chain, the edge diagram and the
marker sentence. The 2026-10-29, 2026-10-22, 2026-10-19, 2026-10-08 and 2026-10-02 refreshes added the commit pre-flush
and re-entrant join, narrowed the seal scope to the module scan and CRUD helpers, scoped the marker `is`-check sentence,
framed the takeaway as ADR-014's Context, narrowed the profiling parenthetical, added commit ambiguity, made validators
plural and corrected the edge conditionals. Their full evidence is in this file's Website repo history.*

- Full series index: https://ivanball.github.io/writing.html
