# ADR-014: CQRS Handlers with a Decorator Pipeline

## Status
Accepted. Revised 2026-07-19 (Transactional semantics: rollback on business failure + post-commit
event dispatch; see Revision below). Revised 2026-08-18 (**the pipeline order changed**: an
Authorization decorator was inserted between FeatureGate and Logging, and a Timeout decorator between
Validating and Transactional, on both the command and the query chain; the order is now pinned by a
shipped conformance test. The order stated in the Decision below is the pre-2026-08-18 one: read the
Revision (2026-08-26) at the end for the current chain). Revised 2026-08-26 (a Validating decorator
joins the **query** chain, and the registration sequence gains a sealed composition path plus a
fitness hook). Revised 2026-08-31 (correction: both Validating decorators run **every** registered
validator and union the failures, they do not stop at the first registration; the sealed composition
path is the shipped idiom in all seven production service hosts; citations refreshed).
Revised 2026-09-07 (the caching decorator's key carries the calling user for a query that declares
itself caller-scoped, with an explicit opt-out marker).
Revised 2026-09-11 (an unhandled exception is logged once, at the boundary: both logging decorators
record the exception outcome at Warning and without the exception object, and the single Error row
with the full stack belongs to the handler that actually handles it; the duration histograms and
their `outcome=exception` tag are unchanged; see the Revision (2026-09-11) at the end).
Revised 2026-09-19 (the authorization decorators no longer hold the check themselves: both delegate to
a shared `AuthorizationGate.Evaluate(...)`, the capability test now grants on a permission **claim** as
well as on a registry role, and a second `IRequiresMfa` step-up gate runs after it. The description in
the Revision (2026-08-18) below is the pre-2026-09-19 one: read the Revision (2026-09-19) at the end.
The chain itself is unchanged, seven decorators on commands and six on queries).
Revised 2026-09-25 (ADC's decorator-order fitness test composes through `AddMmcaApplicationPipeline`
and runs `VerifyDecoratorPipeline`, as Store's already did; see the Revision (2026-09-25) at the end.
Citations refreshed: the Common `DependencyInjection` registration helpers now span
`DependencyInjection.cs`, `DependencyInjection.ModuleScanning.cs` and `DependencyInjection.Crud.cs`).
Revised 2026-10-01 (the record states where each kind of validation lives: UI form models, the
Validating decorator with its coverage fitness gate, and domain factories; see Revision below).
Revised 2026-10-06: the Decision states the shipped seven-decorator command chain and six-decorator query chain instead of the pre-2026-08-18 order. Revised 2026-10-07: anchors refreshed after the v1.233.0 release. Revised 2026-10-19: the Helpdesk
reference host composes through `AddMmcaApplicationPipeline` too, so all eight hosts take the sealed
path; see the Revision (2026-10-19) at the end. Revised 2026-10-21: anchors refreshed after
the ADC and Store service hosts moved their `AddMmcaApplicationPipeline` call sites. Revised 2026-10-26:
the Store UI adoption of `ModelValidation.For` is now 7 page call sites, and the Helpdesk
decorator-order test composes through `AddMmcaApplicationPipeline`; all seven service-host call sites
re-pointed. Revised 2026-10-28: anchors refreshed after the ADC Identity and Engagement hosts
gained an `AddAzureServiceBusTransport()` registration ahead of their pipeline call.
Revised 2026-11-07: the command chain gains an eighth decorator, `ViewAsCommandDecorator`, registered
outermost, which refuses every command while the caller holds a view-as token
(ADR-137); the query chain is unchanged. See the Revision
(2026-11-07) at the end.
Revised 2026-11-23: the seven ADC and Store service hosts no longer call `AddMmcaApplicationPipeline`
themselves but reach it through `AddMmcaServiceHost` in `MMCA.Common.ServiceHost`, supplying their
pipeline steps only through its `ConfigurePipeline` callback, and the Helpdesk order test is recorded as running the
`VerifyDecoratorPipeline` coverage fact too; the order-rationale sentence now names the view-as guard
as the first short-circuit on commands; anchors refreshed.
Revised 2026-11-24: the profiling pair is wired by the composed service host behind
`ApplicationSettings:UseMiniProfiler` (MMCA.Common 1.318.0; off by default, `/profiler` results
Development-only); the Decision's "no consumer host wires it" is corrected in place.
Revised 2026-11-30 (the timeout decorators return `Request.TimedOut` as `ErrorType.Unavailable`, HTTP
503, since ADR-013 removed `Failure` in MMCA.Common v1.323.0; see Revision below).
Revised 2026-11-30 (v1.324.0): Scrutor leaves the package graph; the framework's own internal scan and
decorate helpers compose the pipeline, which `AddApplicationDecorators()` now lists outermost first in
execution order. The FeatureGate, Validating and Timeout twins share one core each, the six copied
failure factories become one `ResultFailure<TResult>`, the caching pair is registered only after the
host's `AddQueryCaching()` opt-in (ADR-026), `VerifyDecoratorPipeline` also reports an open generic
handler registration, and `RegistrationGraphSnapshot` lets a host pin its composed registration graph.
The order is unchanged. The Decision's Scrutor wording and the reverse-registration Trade-off are
corrected in place; see the Revision (2026-11-30, v1.324.0) at the end.
Amended 2026-12-05: `AuthorizationGate` evaluates `ClaimsPrincipal.HoldsPermission`, so an unauthenticated principal is denied even with a permission claim or a granting role, and roles are read from the principal's role claims. See the Revision (2026-12-05) at the end.
Revised 2026-12-06: the Decision's registration note drops its leftover Scrutor `TryDecorate` and reverse-registration wording and states the outermost-first `DecorateInExecutionOrder` mechanism only; anchors refreshed after MMCA.Common v1.324.0 and later releases.
Revised 2026-12-08: the MMCA.ADC Conference UI adoption of `ModelValidation.For` is now 20 call
sites (one of them a panel rather than a page), and the timeout behavior is anchored in the shared
`TimeoutBudget` core the Revision (2026-11-30, v1.324.0) already recorded; anchors for the order-test
base, the three consumer order tests, Common's two conformance order tests and the timeout core
refreshed after MMCA.Common v1.324.0 and later releases. See the Revision (2026-12-08) at the end.
Revised 2026-12-18: anchors refreshed after the ADC Conference, Store Catalog, Store Sales and Helpdesk
hosts moved their pipeline registration lines.
Revised 2026-12-24 (MMCA.Common v1.354.0): `RegistrationGraphSnapshot` refuses a composition in which a singleton
holds a scoped service. See the Revision (2026-12-24) at the end.
Revised 2027-01-01: the `IRequiresMfa` step-up gate recorded on 2026-09-19 is gone since MMCA.Common
v1.324.0, so `AuthorizationGate` checks permissions only; the Decision now says that a returned failure
leaves the cache intact while a thrown exception still evicts, and that the markers sit on the command
or query, not the handler. See the Revision (2027-01-01) at the end.

## Context
Commands and queries share cross-cutting concerns: validation, transactions, cache invalidation,
logging / timing, and feature gating. Putting that logic inside each handler scatters it, makes the
ordering between concerns implicit, and couples use-case logic to infrastructure. We wanted each
handler to hold only its use-case logic, with the cross-cutting concerns applied uniformly and in a
known, intentional order, regardless of whether the handler is invoked from REST, gRPC, or an
integration-event consumer.

## Decision
Use single-responsibility handlers behind a composed decorator pipeline (Scrutor-composed until
MMCA.Common v1.324.0; the framework's own internal decorate helper since, see the Revision (2026-11-30,
v1.324.0)).

- `ICommandHandler<TCommand, TResult>` and `IQueryHandler<TQuery, TResult>`
  (`MMCA.Common.Application`) are one handler per use case, each returning `Result` / `Result<T>`
  (ADR-013).
- Cross-cutting concerns are decorators registered in `AddApplicationDecorators()`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`), which lists each
  chain outermost first, exactly in the execution order below (for commands, for
  queries), and applies it innermost first through the private `DecorateInExecutionOrder`
  over the internal `TryDecorateWith`
  (`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`). Caching is
  present only after the host's `AddQueryCaching()` (`DependencyInjection.cs`). How the chain
  reached this shape is in the Revisions (2026-08-18), (2026-08-26), (2026-11-07) and (2026-11-30,
  v1.324.0) below. The execution order (outermost to innermost) is:
  - **Commands:** ViewAs -> FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout ->
    Transactional -> Handler
  - **Queries:** FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout -> Handler
  - plus an optional pair of `Profiling` decorators (`ProfilingCommandDecorator` /
    `ProfilingQueryDecorator`) registered by a **separate** opt-in `AddApplicationProfiling()` call,
    not by `AddApplicationDecorators()`. `AddMmcaServiceHost` calls it after the sealed pipeline when
    `ApplicationSettings:UseMiniProfiler` is true (off by default)
    (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`),
    together with the profiler's services and middleware.
- **The order is load-bearing and hard-coded** (not config-driven): validation runs *before* the
  transaction opens (an invalid command never touches the DB), cache invalidation runs *outside* the
  transaction boundary (a command that returns a failure does not evict valid cache; one that throws
  still evicts, because its write may have committed before the throw), logging wraps the whole
  pipeline to time it, and the short-circuit guards run first (on commands the view-as guard ahead of
  the feature gate, on queries the feature gate).
- **Decoration is opt-in per concern** via marker interfaces: `ITransactional`, `ICacheInvalidating`
  (with `CachePrefix`), `IQueryCacheable` (with `CacheKey` + `CacheDuration`). The
  decorators test the command or query object, not the handler: one that implements none simply skips
  that decorator's work, so messages pay only for the concerns they declare.
- Handlers, validators, and mappers are auto-registered by convention (module handler scanning, driven
  by `ModuleLoader.DiscoverAndRegister` in the service hosts, or `ScanModuleApplicationServices<TMarker>()`
  directly); `AddApplicationDecorators()` MUST be called **last**, after every module's concrete handlers
  exist, because decoration wraps only registrations that already exist. The hand-written form of that sequence is `AddApplication` ->
  `AddInfrastructure` -> `AddAPI` -> module handler scan via `ModuleLoader.DiscoverAndRegister` ->
  `AddApplicationDecorators`. All eight hosts compose it through
  `AddMmcaApplicationPipeline(pipeline => ...)` instead, directly or through `AddMmcaServiceHost`, which runs `AddApplication` first, the
  callback's registration steps, and `AddApplicationDecorators` last, and seals the collection (see the
  Revision (2026-08-26) below). The Helpdesk reference host calls it directly
  (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`). The seven production service
  hosts reach it through the composed service-host start-up in `MMCA.Common.ServiceHost`:
  `builder.AddMmcaServiceHost(...)` makes the single call
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`, after
  `AddInfrastructure` and `AddAPI`), and each host supplies its pipeline steps
  only through the `ConfigurePipeline` option
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MmcaServiceHostOptions.cs`, required alongside
  `LogFilePath` and `ModuleAssemblies`), whose module discovery step is
  `pipeline.Register(moduleHost.RegisterModules)`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/ModuleHostContext.cs`, which runs
  `ModuleLoader.DiscoverAndRegister`): ADC Identity / Conference / Engagement /
  Notification (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, `...Conference.Service/Program.cs`, `...Engagement.Service/Program.cs`, `...Notification.Service/Program.cs`) and Store Identity /
  Catalog / Sales (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`, `...Catalog.Service/Program.cs`, `...Sales.Service/Program.cs`). Only that decorators-last
  ordering is load-bearing; the relative position of `AddInfrastructure`/`AddAPI` is not.
- **Each kind of validation has one home.** UI form models declare DataAnnotations rules once and
  bridge them onto `MudForm` through `ModelValidation.For(model, validator)`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Validation/ModelValidation.cs`) over a pluggable
  `IModelValidator` (`.../Validation/IModelValidator.cs`), so a FluentValidation adapter can supply
  the rules instead; that is UX feedback, not enforcement. Server-side FluentValidation is the
  Validating decorator step of this pipeline (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/ValidatingCommandDecorator.cs`),
  and `CommandValidatorCoverageTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/CommandValidatorCoverageTestsBase.cs`)
  fails the architecture test run when a data-carrying command has no validator, either its own or through the
  `CommandRequestValidator` bridge. Domain invariants stay in the entity
  factories and value objects, returning `Result` (ADR-013, ADR-068).

## Rationale
- **Thin, testable handlers.** A handler has no transaction, logging, or caching plumbing, so it is
  unit-tested in isolation.
- **One place to read and change the pipeline.** The order is explicit and intentional, documented
  inline at the registration site, not emergent from scattered code.
- **Transport-agnostic.** The pipeline runs around the handler itself, so REST, gRPC, and event
  consumers all get the same behavior; HTTP middleware would only cover the REST path.

## Trade-offs
- **Registration order is the reverse of execution order** (a Scrutor foot-gun), mitigated by the
  inline ordering comments in `AddApplicationDecorators()`. (**Withdrawn by the Revision (2026-11-30,
  v1.324.0)**: the lists are written in execution order and a private helper reverses them, so the
  foot-gun no longer reaches the reader of the registration site.)
- Decorators must be registered after handlers, so the DI sequence is a constraint consumers cannot
  reorder freely.
- A new cross-cutting concern means a new decorator inserted at the correct depth; placing it wrong can
  silently change semantics (for example, validating *inside* the transaction).

## Revision (2026-07-19)
Two Transactional-decorator semantics changed with the 2026-07-19 full review:

- **A returned business failure now rolls the transaction back.** Previously a handler returning
  `Result.Failure` committed whatever it had already saved (only exceptions rolled back), so a
  handler that saved and then failed a later invariant left the partial mutation committed. In a
  framework that mandates Result-over-exceptions (ADR-013), failure values must get the same
  atomicity as thrown exceptions: `DbContextFactory.ExecuteInTransactionAsync` inspects the
  returned `Result` and calls `RollbackTransaction()` when `IsFailure` is true. Cache invalidation
  was already skipped on failure; that is unchanged.
- **In-process domain event dispatch is deferred until after commit.** Post-save dispatch captured
  during an active transaction is queued (`DomainEventSaveChangesInterceptor` deferred table) and
  flushed only after a successful commit; rollback (including the new business-failure rollback)
  drops it. Handlers therefore never act on state that could still roll back, and a retrying
  execution strategy cannot dispatch the same events once per attempt. The events' outbox rows roll
  back with the data, so nothing is delivered on either failure path.

The pipeline order and the "cache invalidation outside the transaction" rule are unchanged.

## Revision (2026-08-18)
**Two decorators were added to both chains, so the order recorded in the Decision above is no longer the
shipped one.** The registration site is unchanged in kind: `AddApplicationDecorators()`
(`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`) still uses Scrutor `TryDecorate`
and still documents the reverse-registration rule inline, now with nesting diagrams of both chains beside it,
followed by the literal registration sequence for commands and for queries, so the execution order (outermost
to innermost) is now:

- **Commands:** FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout ->
  Transactional -> Handler
- **Queries:** FeatureGate -> Authorization -> Logging -> Caching -> Timeout -> Handler

**Both new decorators are opt-in by marker**, consistent with the existing `ITransactional` /
`IQueryCacheable` / `ICacheInvalidating` model, so a use case that declares neither pays nothing.

1. **Authorization, keyed on `IRequiresPermission`.** The marker is a single member,
   `string Permission { get; }`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Markers/IRequiresPermission.cs`).
   `AuthorizationCommandDecorator<TCommand, TResult>`
   (`.../UseCases/Decorators/AuthorizationCommandDecorator.cs`) and its query twin
   (`AuthorizationQueryDecorator.cs`) take `ICurrentUserService` and `IPermissionRegistry`, and
   resolve the check as `permissionRegistry.HasPermission(currentUser.Roles, requiresPermission.Permission)`
   (`AuthorizationCommandDecorator.cs`, `AuthorizationQueryDecorator.cs`), against
   `bool HasPermission(IEnumerable<string> roles, string permission)`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/IPermissionRegistry.cs`) and the
   `IEnumerable<string> Roles` default interface member on `ICurrentUserService`
   (`.../Interfaces/Infrastructure/ICurrentUserService.cs`). A denial returns
   `Error.Forbidden("Authorization.PermissionDenied", ...)` (/) rather than
   throwing, so it short-circuits as an ordinary ADR-013 failure value; a request that does not
   implement the marker passes straight through (/). Denials are counted on
   `cqrs.authorization.denied.count` (counter `AuthorizationDenied`, unit `{request}`, tag
   `request_type`, `.../Decorators/CqrsMetrics.cs`) on the existing `MMCA.Common.Cqrs`
   meter (`CqrsMetrics.cs`, ADR-041). This is the pipeline-side surface of ADR-020's permission
   registry, which previously had only the `[HasPermission]` controller attribute.
2. **Timeout, keyed on `IHasTimeout`.** The marker is `TimeSpan Timeout { get; }`
   (`.../UseCases/Markers/IHasTimeout.cs`), a `TimeSpan` rather than a seconds int, and a value
   `<= TimeSpan.Zero` means "no budget, pass through" (guard at
   `TimeoutCommandDecorator.cs`). The decorator links a fresh source to the caller's token
   (`CancellationTokenSource.CreateLinkedTokenSource(cancellationToken)` plus
   `budget.CancelAfter(hasTimeout.Timeout)`, `TimeoutCommandDecorator.cs`) and invokes the inner
   handler with `budget.Token`. On expiry it returns
   `Error.Unavailable("Request.TimedOut", ...)`; `Request.TimedOut` is the error **code**
   and the `ErrorType` is `Unavailable` (HTTP 503 at the edge, which a caller may retry later),
   because an expired budget means the work did not answer in time, not that the request was wrong
   (rationale at `TimeoutCommandDecorator.cs`). **Caller cancellation still propagates unchanged**: the catch
   is filtered as
   `catch (OperationCanceledException) when (budget.IsCancellationRequested && !cancellationToken.IsCancellationRequested)`, so a client that aborted fails the filter and the exception keeps travelling rather than
   being reported as a timeout. Expiries are counted on `cqrs.timeout.count` (counter
   `TimeoutExpired`, unit `{request}`, tag `request_type`, `CqrsMetrics.cs`, recorded at
   `TimeoutCommandDecorator.cs`). The query twin is identical (`TimeoutQueryDecorator.cs`).

**Two placements are load-bearing and are argued in code, not only here.** Authorization sits
**outside** caching deliberately: a cache lookup ahead of the permission check would serve another
caller's rows to a principal not allowed to run the query, so a denied request must neither read nor
populate the cache (`DependencyInjection.cs`, restated at
`AuthorizationCommandDecorator.cs`, which also notes that a denied command never starts a
transaction and never runs validation). FeatureGate stays outside Authorization so that a disabled
feature does not leak which permission guards it (`DependencyInjection.cs`), which preserves
ADR-031's "disabled is indistinguishable from nonexistent" property. Timeout sits **inside**
validation and **outside** the transaction, so an invalid command never consumes budget and an expired
budget still unwinds through the transactional decorator's rollback path.

**The order is now pinned by a test rather than by comments alone.** `DecoratorPipelineOrderTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/DecoratorPipelineOrderTestsBase.cs`) resolves the
handlers from a real `ServiceCollection` and unwraps the constructed object graph by reflection, asserting both sequences outermost-first (commands, queries) and that
the innermost element is not itself a decorator. Both expected sequences are
`protected virtual`, so a consumer with a different chain can override them. MMCA.Common subclasses it
against its own registration sequence
(`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/DecoratorPipelineOrderTests.cs`) without
overriding either list, so the base order is pinned in Common's default test pass. ADC, Store and
Helpdesk each subclass the same base
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`, `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/DecoratorPipelineOrderTests.cs`),
and none of the three overrides either list: the only definitions of `ExpectedCommandDecorators` and
`ExpectedQueryDecorators` workspace-wide are the base's own
(`DecoratorPipelineOrderTestsBase.cs`). All four repos therefore pin the same chain against
their own genuine registration sequence. ADC and Store build that sequence through the same
`AddMmcaApplicationPipeline(pipeline => pipeline.ScanModule<...Identity.Application.ClassReference>())`
call their hosts use
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`),
and each adds a `ComposedPipeline_LeavesNoHandlerUndecorated` fact that runs
`services.VerifyDecoratorPipeline()` over the Identity module's whole handler set (ADC, call; Store, call); Common and Helpdesk hand-sequence `AddApplication`, the module scan
and `AddApplicationDecorators`
(`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/DecoratorPipelineOrderTests.cs`, `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/DecoratorPipelineOrderTests.cs`). This closes the "one place to read the pipeline" claim in the Rationale, which until now rested
entirely on the inline comments the Trade-offs cite as the mitigation for the Scrutor foot-gun.

The trade-off list above gains one entry by construction: the chain is now seven decorators deep for a
command that declares every marker, and two of the seven were inserted between existing neighbours, so
the "placing it wrong can silently change semantics" warning is no longer hypothetical. The caching
and transactional placements from the original record are unchanged.

## Revision (2026-08-26)
**One decorator joins the query chain, and the registration sequence stops being a rule consumers
have to remember.** The query line in the Revision (2026-08-18) above is superseded; the shipped
execution order (outermost to innermost) is now:

- **Commands:** FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout ->
  Transactional -> Handler
- **Queries:** FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout -> Handler

1. **Validation is no longer command-only.** `ValidatingQueryDecorator<TQuery, TResult>`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/ValidatingQueryDecorator.cs`)
   is the twin of the command decorator: the same validator resolution, in which **every** registered
   `IValidator<TQuery>` runs, in registration order. The constructor takes
   `IEnumerable<IValidator<TQuery>> validators`, materialized once into an array and
   iterated sequentially (errors appended), so every broken rule from every
   validator is unioned into one `Result` failure. Running the whole set rather than the first
   registration is deliberate on both sides: a request commonly carries a module-authored validator
   beside a framework or cross-cutting one, and honoring only the first turns the others into dead code
   whose rules go silently unenforced, while running them all lets the caller see every broken rule in
   one response instead of one per round trip (`ValidatingCommandDecorator.cs`, command loop). The sequential walk is also deliberate: a validator may read through a scoped repository,
   and a `DbContext` is not thread-safe (`ValidatingQueryDecorator.cs`). The pass-through when a
   query has no validator is an array-length check, so a query type that registers none pays
   `_validators.Length == 0` (twin note). Queries carrying paging, filter or sort
   input therefore reject a malformed request the way commands do instead of pushing the bad values
   into the data source. The failure is built through the same reflection-built factory as
   the command side, lazily on the first short-circuit rather than in a static initializer,
   because Scrutor decorates unconditionally and an eager initializer would turn an unsupported
   `TResult` into a `TypeInitializationException` at resolve time for a query that never fails
   validation.
2. **Its placement is the interesting part: inside Caching, outside Timeout.** The registration sits
   between the caching and timeout decorators
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`, chain diagram). Validation sits **inside** caching deliberately, which is the opposite of the command
   side's outside-the-transaction placement and follows from what a cache hit means: an entry can only
   exist because the same query already passed validation when that entry was first produced, so
   re-validating on a hit spends work to reach a conclusion already reached (restated at
   `ValidatingQueryDecorator.cs`). It sits **outside** the timeout for the mirror of the
   command-side reason, so a caller is not charged a slice of its execution budget for validating its
   own bad input (`ValidatingQueryDecorator.cs`, `DependencyInjection.cs`).
3. **`AddMmcaApplicationPipeline(pipeline => ...)` is the composition path, and it seals.**
   (`DependencyInjection.cs`.) It runs `AddApplication()`, then the caller's handler
   registrations through a small builder (module scans, a `ModuleLoader` run, cross-service client
   registrations that replace a handler's dependencies:
   `.../MMCA.Common.Application/MmcaApplicationPipelineBuilder.cs`, argument contract at
   `DependencyInjection.cs`), then `AddApplicationDecorators()`, in that order. Closing the pipeline registers a private marker type on the
   service collection, and any
   later `AddApplicationDecorators`, `ScanModuleApplicationServices` or second
   `AddMmcaApplicationPipeline` **throws** naming the mistake (guards, including in `DependencyInjection.ModuleScanning.cs`). The same guard now also fronts the three generic-CRUD registration helpers, which close
   handler types over an entity and are therefore just as order-sensitive: `AddEntityCrud` (`DependencyInjection.Crud.cs`),
   `AddEntityUpdateVerb` and `AddEntityUpdate`. That converts the one
   load-bearing ordering rule of this record (decorators last, because `TryDecorate` only wraps
   registrations that already exist) from a documented convention whose violation is silent (a handler
   registered afterwards runs with no feature gate, no authorization, no validation, no timeout and no
   transaction, and nothing fails at startup to say so: `DependencyInjection.cs`) into a startup exception.
   Registrations that are not handlers stay outside the call: their order relative to the decorators
   does not matter.
4. **`VerifyDecoratorPipeline()` is the fitness hook.** (`DependencyInjection.cs`.) Never
   called automatically, it asserts that the pipeline was closed at all and that every
   registered `ICommandHandler<,>` / `IQueryHandler<,>` entry is wrapped, throwing with each unwrapped
   registration named. The check is registration-shape only: it
   reads `ServiceDescriptor` entries and never builds a provider, so a fitness test does not have to
   register a double for every decorator dependency. What it can see is a consequence of
   how Scrutor works: decoration rewrites a handler's descriptor into a factory over a keyed copy of
   the original, so a surviving implementation type on the effective (last non-keyed) registration is
   proof nothing wrapped it (`DependencyInjection.cs`). The outermost decorator's type cannot be read back at all after decoration, since it
   exists only inside a closure, which is why this complements rather than replaces
   `DecoratorPipelineOrderTestsBase`: that base resolves the real object graph to assert the *order*,
   this one asserts *coverage* without a provider.

The trade-off list gains nothing new in kind: a command that declares every marker is now seven
decorators deep and a query six, and the "registration order is the reverse of execution order"
foot-gun is unchanged, but its worst outcome (a handler that quietly runs undecorated) is now a throw
rather than a silence.

## Revision (2026-09-07)
One decorator's key composition changed (SEC-Common-19 / SEC-Common-37). `CachingQueryDecorator`
builds its entry key as `TenantCacheKey.Scope(tenantContext, UserCacheKey.Scope(cacheable, cacheable.CacheKey))`
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/CachingQueryDecorator.cs`):
the tenant scope that was always there now wraps a **caller** scope. `UserCacheKey`
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/UserCacheKey.cs`) appends the
target user when the query implements `IUserScopedRequest`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/IUserScopedRequest.cs`), and the new
`ISharedQueryCache` marker
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Markers/ISharedQueryCache.cs`) opts a
genuinely public result back out.

Two consequences for handler authors, which are the reason this sits in the pipeline record rather
than only in the caching one. A query whose result depends on who is asking has to say so on the
request type: the decorator cannot infer it, and a query that carries the target user in its own
payload already varies its `CacheKey` by construction. And because the user segment is a **suffix**,
the prefix-based invalidation the decorators already do still clears every caller's copy in one
sweep.

## Revision (2026-11-30)
Re-verified against current source. The decision, both decorator chains and the timeout mechanics
(the `IHasTimeout` marker, the linked budget, the caller-cancellation filter and the expiry metric)
are unchanged; the error type an expired budget returns moved with MMCA.Common v1.323.0.

1. **An expired budget is `Unavailable`, not `Failure`.** ADR-013 removed `ErrorType.Failure` and
   added `ErrorType.Unavailable` (HTTP 503, gRPC `Unavailable`; ADR-013 Revision (2026-11-30)). Both
   timeout decorators return `Error.Unavailable("Request.TimedOut", ...)`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/TimeoutCommandDecorator.cs`, `TimeoutQueryDecorator.cs`) and document it as a dependency that did not answer in time
   (`TimeoutCommandDecorator.cs`), so a timed-out request answers 503 instead of 400
   (`MMCA.Common/CHANGELOG.md`). The Timeout item in the Revision (2026-08-18) and the ADR-013 entry under Related are
   corrected in place; the code `Request.TimedOut` is unchanged.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-05)
The gate's capability test is now the framework's single registry-OR-claim rule.
`AuthorizationGate.Evaluate` (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/AuthorizationGate.cs`) denies an
`IRequiresPermission` request unless `currentUser.User.HoldsPermission(permissionRegistry, permission)`
is true. `HoldsPermission` requires an authenticated principal AND either the permission
as a claim or a role, read from the principal's own role claims, that the registry grants it
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`, rule stated). Two
consequences: an unauthenticated principal is denied even when it carries a permission claim or a
granting role, and `ICurrentUserService.Roles` is no longer consulted. A restored outbox or broker
origin is an authenticated principal, so deferred work passes as the request did (`AuthorizationGate.cs`).
The denial is unchanged: `Error.Forbidden("Authorization.PermissionDenied", ...)` with the request
type name as the source. The "grants on either source" wording of the earlier Revision
is superseded on the authentication leg only.

## Related
ADR-013 (Result, the short-circuit currency of the pipeline, and the `Unavailable` error type the
timeout decorators return for an expired budget), ADR-003 (handlers raise domain events
that the outbox drains after `SaveChanges`; its 2026-07-19 revision pairs with this one), ADR-020 (the
`IPermissionRegistry` and role-to-permission model the Authorization decorator consumes: this is its
pipeline-side surface beside the `[HasPermission]` controller attribute), ADR-041 (the
`MMCA.Common.Cqrs` meter the two new counters join), ADR-031 (the feature gate that stays outside
Authorization on both chains, outermost on queries and second to the view-as guard on commands, so
a disabled feature does not reveal which permission guards it), ADR-026 (the caching substrate the
Authorization decorator is deliberately placed outside of), ADR-058 (the runtime conformance suites a
consumer subclasses; the decorator-order base is one of them).

## Revision (2026-09-11)
One decorator behaviour changed on both chains, and it is a logging decision rather than a pipeline
one: the order, the markers, the sealing rule and the short-circuit currency are all unchanged.

**Two Error rows per failure became one.** `LoggingCommandDecorator` catches a thrown exception,
records the duration against the exception outcome and rethrows untouched
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingCommandDecorator.cs`).
Its own line is now Warning and carries no exception object (the reason stated); the message names what happened and where the stack will be, rather than repeating the
stack. `LoggingQueryDecorator` is identical
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingQueryDecorator.cs`, the line). Every unhandled exception previously produced two Error rows and two stacks,
which doubled the ingestion cost of the noisiest events in the system and made an operator counting
Errors count each failure twice.

**The boundary keeps the single Error and the single stack.** The exception travels on to whichever
boundary actually handles it: `GlobalExceptionHandler`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/GlobalExceptionHandler.cs`) or
`DbUpdateExceptionHandler`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs`) for a
request, and `InternalCommandProcessor` for a deferred command, whose dead-letter and cycle-failure
lines are Error
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs`). That is the place that also decided what the caller sees, which is why
it owns the record of the failure.

**Nothing about the metrics moved.** Both decorators still record their duration histogram through the
per-path helper with the outcome tag intact
(`LoggingCommandDecorator.cs`, `LoggingQueryDecorator.cs`), so the RED signal
[ADR-041](041-observability-and-telemetry.md) defines keeps the same shape and `outcome=exception`
still counts the same events. The decorator line and the boundary line carry the same correlation id
through the logging scope, so they still join.

**The cost.** Anything alerting on the decorator's Error level sees nothing now and has to alert on
the boundary's instead. A caller that invokes a handler outside any of those boundaries and swallows
the exception itself is left with a Warning and no stack, which is the trade this makes deliberately:
the stack belongs to the code that handles the failure.

## Revision (2026-09-19)
One decorator pair changed inside, and the pipeline around it did not: the order is still
FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout -> Transactional ->
Handler for commands (seven decorators) and the same chain without Transactional for queries (six),
registered at
`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`.

**The authorization check moved out of the two decorators into one shared helper.**
`AuthorizationCommandDecorator` now asks
`AuthorizationGate.Evaluate(command, currentUser, permissionRegistry, typeof(TCommand).Name)` for a
denial and runs the inner handler when the answer is `null`
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/AuthorizationCommandDecorator.cs`),
and `AuthorizationQueryDecorator` does the identical thing for a query
(`.../Decorators/AuthorizationQueryDecorator.cs`). Neither file contains a
`permissionRegistry.HasPermission(...)` call any more. The decorators keep only what actually differs
between them (which handler interface they wrap and which generic parameter names the request) plus the
lazily built failure factory (`AuthorizationCommandDecorator.cs`). The stated reason for the
extraction is drift: a rule enforced on commands but not on queries reads as working until a use case
moves from one side to the other (`.../Decorators/AuthorizationGate.cs`).

**The capability test now grants on either source.** `AuthorizationGate.Evaluate`
(`AuthorizationGate.cs`) denies an `IRequiresPermission` request only when the registry does not
grant the permission to any of the caller's roles **and** the principal carries no matching
`permission` claim (`ClaimsPrincipalExtensions.HasPermissionClaim` at
`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`, the claim type at
`.../Auth/AuthClaimTypes.cs`). The claim is what carries a stored grant across a service boundary,
since only the minting host reads the grant table, so a registry-only check would deny in one service
what the endpoint policy allows in another (`AuthorizationGate.cs`). The denial itself is
unchanged: `Error.Forbidden("Authorization.PermissionDenied", ...)` with the request type name as the
source, a failure value rather than a throw.

**A second gate joins the same pass: `IRequiresMfa`.** The marker is empty, a pure request-type
declaration (`.../UseCases/Markers/IRequiresMfa.cs`), and it is orthogonal to `IRequiresPermission`:
a use case may carry either, both, or neither, and both checks must pass. A marked request
reached by a principal with no `mfa` claim short-circuits with
`Error.Forbidden("Authorization.MultiFactorRequired", ...)` (`AuthorizationGate.cs`, presence
test at `ClaimsPrincipalExtensions.cs`). Two properties are deliberate. **Absence denies**:
there is no "this account has no second factor, so let it through" branch, because a marked use case is
one where step-up is the point, and the fix is enrolling rather than a fallback
(`IRequiresMfa.cs`). And the step-up check runs **second**, so a caller who lacks the capability
entirely is answered by the capability gate and never learns which use cases additionally demand a
factor (`AuthorizationGate.cs`).

**Both denials are counted on the one existing counter.** The gate records
`CqrsMetrics.RecordAuthorizationDenied(requestTypeName)` on either path (`AuthorizationGate.cs`), which is still `cqrs.authorization.denied.count` with the `request_type` tag on the
`MMCA.Common.Cqrs` meter (`.../Decorators/CqrsMetrics.cs`, ADR-041). A dashboard therefore
sees step-up denials and permission denials in one series, separable only by `request_type`. Recording
inside the gate is also what lets each decorator shape a failure and nothing else.

Nothing else in this record moves. The marker-driven opt-in model, the outside-caching and
inside-FeatureGate placements of Authorization and their arguments, the sealing rule of
`AddMmcaApplicationPipeline`, and the order pinned by `DecoratorPipelineOrderTestsBase` all stand as
written: the chain gained no member, so the conformance test's expected sequences are untouched.

## Revision (2026-09-25)
The consumer fitness tests changed, not the pipeline. ADC's `DecoratorPipelineOrderTests` now builds
its registration sequence through `AddMmcaApplicationPipeline`, the helper its four service hosts call,
instead of hand-sequencing `AddApplication`, `ScanModuleApplicationServices` and
`AddApplicationDecorators`, so a regression in the helper's own ordering surfaces as a wrong nesting in
the test run
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`). It
also gains the `ComposedPipeline_LeavesNoHandlerUndecorated` fact, which calls
`VerifyDecoratorPipeline()` over the whole Identity module. That is the
shape Store already had
(`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`), so both production consumers now pin the order and the coverage of their pipeline.
The order base asserts one command and one query; the coverage fact is what catches a handler anywhere
in the module that escaped the decorators. The expected sequences are still the base's own, and the
chain is unchanged.

## Revision (2026-10-01)
The Decision gains one bullet stating where each kind of validation lives, so the Validating
decorator's role is read against its neighbours rather than in isolation. The chain is unchanged.

- **UI form models.** A page declares DataAnnotations rules once on its form model and bridges them
  onto `MudForm` through `ModelValidation.For`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Validation/ModelValidation.cs`), whose rule
  engine is the pluggable `IModelValidator` (`.../Validation/IModelValidator.cs`). Adoption: 19
  page code-behind call sites in the MMCA.ADC Conference UI module (for example
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionCreate.razor.cs`),
  plus 2 Engagement UI feedback pages that use the single-field `ModelValidation.ForProperty`
  instead, which runs DataAnnotations only and does not go through `IModelValidator`
  (`.../Validation/ModelValidation.cs`), 4 page code-behind call sites across the MMCA.Store Catalog, Identity and Sales UI modules on `origin/main` (for example
  `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/Pages/Products/ProductCreate.razor.cs`),
  and none in MMCA.Helpdesk.
- **Server side.** FluentValidation runs as the Validating decorator step recorded above, and
  `CommandValidatorCoverageTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/CommandValidatorCoverageTestsBase.cs`)
  is the fitness gate that keeps the step from running empty: every data-carrying command handled in a
  module Application assembly needs its own `IValidator<TCommand>` or the `CommandRequestValidator`
  bridge. A request validator shipped in `MMCA.Common.Application` counts, and the
  framework's generic `DeleteEntityCommand<,>` is exempt without an entry. An explicit
  allow-list fails an entry that names no handled command, or only validated or exempt ones, as stale, and a non-vacuity floor backs it. ADC, Store and Helpdesk
  each subclass it
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/CommandValidatorCoverageTests.cs`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/CommandValidatorCoverageTests.cs`, `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`).
- **Domain.** Invariants stay in the entity factories and value objects that return `Result`
  (ADR-013, ADR-068), so neither the UI rules nor the decorator is the last line of defence.

The code references in this ADR were re-checked against the source.

## Revision (2026-10-06)
- **The Decision now states the shipped chain.** Its order bullet carried the pre-2026-08-18 chain
  (five command decorators, three query decorators) behind a "superseded" pointer; it now reads
  FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout -> Transactional ->
  Handler for commands and the same chain without Transactional for queries, citing the registration
  sequence (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`). The chain itself is unchanged since the Revision (2026-08-26).
- The `AddMmcaApplicationPipeline` call sites in the Decision moved again: ADC Identity, Conference,
  Engagement and Notification; Store Identity, Catalog and Sales.
- The `IRequiresPermission` marker cited in the Revision (2026-08-18) is now declared at
  `MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Markers/IRequiresPermission.cs`, with its
  single member `string Permission { get; }`; behavior is unchanged.
- Anchors in the live sections were re-verified against current source.

## Revision (2026-10-07)
Re-verified against current source. The decision, both decorator chains
(`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`) and the validation homes are
unchanged; only two `AddMmcaApplicationPipeline` call sites moved.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-19)
The Helpdesk reference host joins the sealed composition path. The decision and both decorator chains
are unchanged; what changed is that no host writes the decorators-last sequence by hand any more.

1. `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs` composes through
   `AddMmcaApplicationPipeline`, with module discovery as a `Register` step and
   the broker wiring as a second `Register` step; `AddInfrastructure`, `AddAPI`
   and `AddModuleHealthChecks` stay outside the call. The host no longer calls `AddApplication()`
   or `AddApplicationDecorators()` directly, so the Decision now names eight composing hosts.
2. The `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs` reference in the Decision and in the Revision
   (2026-10-07) above is dead (that file no longer calls `AddApplicationDecorators()`).

## Revision (2026-10-21)
Re-verified against current source. The decision, both decorator chains and the eight composing hosts are
unchanged; only six `AddMmcaApplicationPipeline` call sites in the Decision moved.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision, both decorator chains
(`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`), the eight composing hosts and the
validation homes are unchanged. Two facts recorded in earlier Revision sections moved, and all seven
service-host call sites in the Decision moved. The items below state current reality.

1. **Store UI adoption of `ModelValidation.For` is 7 page call sites, not 4.** The Revision
   (2026-10-01) counted 4; current source has Catalog x4
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/Pages/Products/ProductCreate.razor.cs`,
   `.../Products/ProductDetail.razor.cs`, `.../Categories/CategoryCreate.razor.cs`,
   `.../Categories/CategoryDetail.razor.cs`), Identity x2
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.UI/Pages/Customers/CustomerCreate.razor.cs`,
   `.../Customers/CustomerDetail.razor.cs`) and Sales x1
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Inventory/InventoryItemCreate.razor.cs`).
   MMCA.Helpdesk still has none.
2. **The Helpdesk decorator-order test composes through the sealed path.** The Revision (2026-08-18)
   records that Common and Helpdesk hand-sequence `AddApplication`, the module scan and
   `AddApplicationDecorators` in their order tests. Helpdesk's
   `DecoratorPipelineOrderTests` (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/DecoratorPipelineOrderTests.cs`)
   now builds its sequence with `services.AddMmcaApplicationPipeline(...)`, matching its host.
   Only Common's own conformance test still hand-sequences the calls
   (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/DecoratorPipelineOrderTests.cs`).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision, both decorator chains
(`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`), the eight composing hosts and the
validation homes are unchanged. Two ADC service-host call sites in the Decision moved by one line, because
each host now registers `services.AddAzureServiceBusTransport()` directly above its
`AddMmcaApplicationPipeline` call.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-07)
The command chain gains an outermost decorator. The query chain, the sealing rule and every other
position are unchanged. The shipped execution order (outermost to innermost) is now:

- **Commands:** ViewAs -> FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout ->
  Transactional -> Handler
- **Queries:** FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout -> Handler

1. **`ViewAsCommandDecorator` is registered last, so it runs first**
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`, after the
   FeatureGate registration). When the caller's principal carries the view-as actor claim
   (`IsViewAs()`, a presence check on `act_sub`:
   `MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`, `AuthClaimTypes.cs`), it returns a `Forbidden` failure with code `Auth.ViewAsReadOnly` without
   calling the inner handler
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/ViewAsCommandDecorator.cs`).
   Any other caller passes straight through after one claim lookup. View-as itself, a
   read-only, time-boxed support token, is ADR-137; this
   decorator is its command-level layer, the one that also covers a command sent from a GET handler or a
   hub method, which an HTTP-method check cannot see (`ViewAsCommandDecorator.cs`).
2. **Why outermost.** A refused command must cost nothing downstream: no feature-flag lookup, permission
   check, log line, validation or transaction (`ViewAsCommandDecorator.cs`). Placing it outside
   FeatureGate also means a view-as caller is refused the same way whether or not the command's flag is
   on, so the answer does not reveal flag state.
3. **Registered unconditionally.** `AddApplicationDecorators()` adds it for every host, whether or not
   the host offers view-as; a host that never issues the claim pays only the claim lookup per command.
   The failure is built lazily on the first refusal, for the reason `FeatureGateCommandDecorator`
   documents (`ViewAsCommandDecorator.cs`).
4. The command chain is now eight decorators and the query chain six. The Decision's registration reference is
   `DependencyInjection.cs`.

## Revision (2026-11-23)
Re-verified against current source. The decision, both decorator chains (eight on commands, six on queries),
the sealing rule, the marker opt-in model and the validation homes are unchanged; the conformance base's
expected sequences are still the only definitions workspace-wide. What moved is how the seven production
service hosts reach the sealed composition path, and one fact the earlier Revisions attribute too narrowly.

1. **The service hosts compose through `MMCA.Common.ServiceHost`.** None of the seven ADC and Store
   service hosts calls `AddMmcaApplicationPipeline` any more. Each calls
   `builder.AddMmcaServiceHost(...)`
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`), which
   registers `AddInfrastructure` and `AddAPI` and then makes the single
   `AddMmcaApplicationPipeline` call over the host's `ConfigurePipeline` callback. Module
   discovery inside that callback is `pipeline.Register(moduleHost.RegisterModules)`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/ModuleHostContext.cs`, running
   `ModuleLoader.DiscoverAndRegister`). The Decision now cites the `ConfigurePipeline` sites.
   The Helpdesk reference host still calls `AddMmcaApplicationPipeline` directly
   (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`, with `AddInfrastructure` and `AddAPI` outside it). The Revision (2026-09-25) phrase, "the helper its four service
   hosts call", now holds only indirectly, through `AddMmcaServiceHost`.
2. **Helpdesk runs the coverage fact too.** The Revisions (2026-08-18) and (2026-09-25) name ADC and
   Store as the consumers that add `ComposedPipeline_LeavesNoHandlerUndecorated`. Helpdesk's order
   test (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/DecoratorPipelineOrderTests.cs`)
   composes through `AddMmcaApplicationPipeline` and carries the same fact, calling
   `services.VerifyDecoratorPipeline()`, so all three consumers pin both the order and the
   coverage of their pipeline. Common's own conformance test still hand-sequences the calls
   (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/DecoratorPipelineOrderTests.cs`).
3. **The order-rationale sentence names the right first guard.** The Decision said "the feature gate
   short-circuits first", which since the Revision (2026-11-07) holds for queries only: on commands
   `ViewAsCommandDecorator` is registered last
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`) and so runs ahead of
   the feature gate, as the inline diagram and rationale state. The
   sentence now says so.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-11-30, v1.324.0)
MMCA.Common v1.324.0 (`MMCA.Common/CHANGELOG.md`). The decision and both
execution orders are unchanged; the mechanism that composes them is the framework's own, and the
decorators share their logic.

1. **Own scan and decorate, Scrutor gone from the product graph.** Assembly scanning and decoration
   run on one internal helper, `ServiceCollectionDecoration`
   (`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`; `AddAssignableTypes`, `TryDecorateWith`), compiled into Application, Infrastructure and UI as linked
   source rather than shipped as a package or a public type
   (`MMCA.Common/Source/Core/MMCA.Common.Application/MMCA.Common.Application.csproj`, `.../MMCA.Common.Infrastructure/MMCA.Common.Infrastructure.csproj`, `MMCA.Common/Source/Presentation/MMCA.Common.UI/MMCA.Common.UI.csproj`). It covers the module
   scans, both decorator pipelines and the profiling pair, the entity configuration scan, the
   `ICurrentUserService`, `IPermissionRegistry`, `IFeatureDefinitionProvider` and UI localizer
   decorations, and the `AddUIModule` scan. Decoration closes per registered handler, keeping the
   original as a private keyed copy. It was held identical to Scrutor before the swap by a
   differential test that builds every scan and decoration both ways, Scrutor staying only as a test
   oracle (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/DependencyInjection/ServiceCollectionDecorationDifferentialTests.cs`, `ApplicationPipelineDifferentialTests.cs` beside it; the package reference at
   `.../MMCA.Common.Application.Tests.csproj`), and by golden registration graphs per runtime for
   the service host and the UI (`MMCA.Common/Tests/Hosting/MMCA.Common.ServiceHost.Tests/Registrations/`,
   `MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Registrations/`). A consumer that called
   Scrutor itself through the transitive reference adds its own package reference.
2. **The pipeline is written outermost first.** `AddApplicationDecorators()`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`) lists the command chain and the query chain in execution order, and `DecorateInExecutionOrder`
   applies each list innermost first. The reverse-registration rule the original Decision
   and Trade-offs described no longer exists at the registration site. `SealPipeline` and the
   sealed-pipeline guards are unchanged.
3. **Shared decorator cores.** The FeatureGate, Validating and Timeout command and query twins delegate
   to one core each, `FeatureFlagGate`, `ValidationGate` and `TimeoutBudget`
   (`.../UseCases/Decorators/FeatureFlagGate.cs`, `ValidationGate.cs`, `TimeoutBudget.cs`),
   the way the Authorization pair already shared `AuthorizationGate` (`AuthorizationGate.cs`), and the
   lazily built failure factory that six decorators each carried is one `ResultFailure<TResult>`
   (`ResultFailure.cs`). The Logging twins stay separate on purpose (their levels and the query tag
   scope differ). Behavior is unchanged: the shared decorator test suites run unchanged against both
   twins.
4. **The caching pair is opt-in.** Caching is in both lists only when the host called
   `AddQueryCaching()` (`DependencyInjection.cs`; the opt-in, which throws once the pipeline is sealed). Opted in, it sits exactly where this record puts it; opted
   out, every other position is unchanged. Why it became opt-in is ADR-026's subject.
   `DecoratorPipelineOrderTestsBase` gains `UsesQueryCaching` (default false) and expects the pair only
   when it returns true
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/DecoratorPipelineOrderTestsBase.cs`).
5. **`VerifyDecoratorPipeline` reports open generic handler registrations.** An open generic
   `ICommandHandler<,>` or `IQueryHandler<,>` registration can never be wrapped, because the container
   has no open generic factories, so the check now lists it beside the undecorated closed ones
   (`DependencyInjection.cs`, check). No consumer registers one.
6. **A host can pin its composed graph.** `RegistrationGraphSnapshot` (MMCA.Common.Testing; `Capture`, `CaptureText`, `TypeName`, `MMCA.Common/Source/Hosting/MMCA.Common.Testing/Registrations/RegistrationGraphSnapshot.cs`) writes one line per registration, including each decorator chain outermost first,
   independent of how a mechanism writes its descriptors. MMCA.ADC and MMCA.Store pin their service
   hosts with it
   (`MMCA.ADC/Tests/Services/MMCA.ADC.Services.Tests/Registrations/ServiceHostRegistrationSnapshotTests.cs`,
   `MMCA.Store/Tests/Services/MMCA.Store.Services.Tests/Registrations/ServiceHostRegistrationSnapshotTests.cs`),
   generated before the upgrade and reviewed after it.
7. Corrected in place: the Decision's opening sentence, the registration-sequence note before the two
   chains, and the reverse-registration Trade-off. The dated Revisions keep their Scrutor wording.

## Revision (2026-12-06)
Re-verified against current source. The decision, both execution orders, the caching opt-in and the sealed
composition path are unchanged. The Decision's registration note still described the pre-v1.324.0 Scrutor
mechanism as its main clause.

1. **The Decision's registration note states the current mechanism only.** `AddApplicationDecorators()`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`) lists the command chain and the
   query chain outermost first and applies each innermost first through `DecorateInExecutionOrder` over
   `TryDecorateWith` (`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`). The
   leftover "registered with Scrutor `TryDecorate` ... reverse registration order" clause is removed from the
   Decision, and the decorators-last bullet now gives the behavioral reason (decoration wraps only
   registrations that already exist) instead of "so `TryDecorate` can find them". The Revision (2026-11-30,
   v1.324.0) keeps its wording as a dated record.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision, both execution orders, the caching opt-in, the sealed
composition path and the Unavailable (HTTP 503) timeout outcome are unchanged. The ADC form validation
adoption grew by one call site, and the timeout logic has lived in the shared `TimeoutBudget` core since the
Revision (2026-11-30, v1.324.0), item 3.

1. **ADC Conference UI adoption of `ModelValidation.For` is 20 call sites.** The Revision (2026-10-01)
   counted 19, which held then; `SpeakerDashboard.razor.cs`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/`) is the twentieth. One
   of the 20, `.../Pages/Categories/ConferenceCategoryItemsPanel.razor.cs`, is a panel component
   rather than a routed page. The Engagement module still binds `ModelValidation.ForProperty` on two
   pages (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/Feedback/EventFeedback.razor.cs`, `.../SessionFeedback.razor.cs`), MMCA.Store still has 7 call sites (Catalog 4, Identity 2,
   Sales 1), and MMCA.Helpdesk has none.
2. **Where the timeout behavior lives now.** As the Revision (2026-11-30, v1.324.0) item 3 recorded,
   `TimeoutCommandDecorator` and `TimeoutQueryDecorator` each make a single call to `TimeoutBudget.RunAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/TimeoutCommandDecorator.cs`,
   `TimeoutQueryDecorator.cs`). The behavior lives in
   `MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/TimeoutBudget.cs`: a request with no
   positive `IHasTimeout` budget passes straight through, otherwise a linked token source is armed with
   `CancelAfter`, the inner handler runs on the budget token, only a cancellation the budget caused and the
   caller did not is caught, the timeout is recorded, and the result is `Error.Unavailable("Request.TimedOut",
   ...)` through `ResultFailure<TResult>.From`.
3. **The order tests follow each host's caching opt-in.** The MMCA.Helpdesk order test overrides
   `UsesQueryCaching` to true
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/DecoratorPipelineOrderTests.cs`),
   so it expects the caching pair; the MMCA.ADC and MMCA.Store order tests keep the false default,
   matching hosts that do not call `AddQueryCaching()`. Common's own conformance file covers both
   orders: `DecoratorPipelineOrderTests`
   (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/DecoratorPipelineOrderTests.cs`)
   keeps the false default and configures without the opt-in, and
   `DecoratorPipelineOrderWithQueryCachingTests` overrides `UsesQueryCaching` to true
   over the same sequence with `AddQueryCaching()`.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision, both execution orders, the caching opt-in and the sealed
composition path are unchanged. Four host call sites in the Decision moved.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)
MMCA.Common v1.354.0. The pipeline and its order are unchanged. `RegistrationGraphSnapshot.Capture`, with which a host
pins its composed registrations (Revision (2026-11-30, v1.324.0)), now throws when a singleton's constructor ends up
with a scoped service, directly or through another registration, and names each one
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Registrations/RegistrationGraphSnapshot.cs`). An
integration event handler is a singleton, for example: it takes `IServiceScopeFactory` and opens a scope per call.
`ScopedCaptureCheck.Find` (`ScopedCaptureCheck.cs`) runs the same check without a snapshot. A registration written
as a factory or an instance is not looked into.

## Revision (2027-01-01)
Re-verified against current source. The decision, both execution orders, the caching opt-in and the sealed
composition path are unchanged. One gate recorded in an earlier Revision no longer exists, and three
statements in the live sections are corrected.

1. **There is no `IRequiresMfa` step-up gate.** MMCA.Common v1.324.0 removed the marker and the branch it
   drove (`MMCA.Common/CHANGELOG.md`, [1.324.0] section; ADR-116 Revision (2026-11-30)).
   `AuthorizationGate.Evaluate`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/AuthorizationGate.cs`) checks
   `IRequiresPermission` only. The Revision (2026-09-19) text on the second gate, its
   `Authorization.MultiFactorRequired` denial from the pipeline and the step-up denials in
   `cqrs.authorization.denied.count` is superseded: that counter holds permission denials only. The `mfa`
   claim and `ClaimsPrincipalExtensions.HasMultiFactor`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`) remain, so a host that
   needs a step-up checks it in the API or the UI.
2. **A thrown exception evicts the cache; a returned failure does not.** The Decision said a rolled-back
   command does not evict valid cache, which holds only for a returned failure `Result`.
   `CachingCommandDecorator.HandleAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/CachingCommandDecorator.cs`)
   catches any exception, evicts the command's prefix, schedules the delayed second eviction and rethrows
   unchanged. A command that is not `ITransactional` can throw from a post-save hook after its write
   committed, and skipping the eviction there would leave stale entries until their TTL. When the throw
   did roll the write back, the eviction costs one cache miss. This applies to an `ICacheInvalidating`
   command with a non-empty `CachePrefix`, in a host that called `AddQueryCaching()`.
3. **The markers sit on the message.** The Decision said "a handler that implements none"; the decorators
   test the command or query object (for example `TransactionalCommandDecorator.cs` and
   `TimeoutBudget.cs`, beside the file above).
4. **The feature gate is outermost on queries only.** The ADR-031 entry under Related now says that it is
   second to `ViewAsCommandDecorator` on commands. It sits outside Authorization on both chains.
