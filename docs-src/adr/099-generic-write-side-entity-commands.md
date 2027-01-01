# ADR-099: Generic Write-Side Entity Commands (Create, Update, Delete Without a Handler per Aggregate)

## Status
Accepted (2026-08-29, framework v1.170.0). Extends
[ADR-034](034-generic-entity-query-layer.md), which gave every entity a generic read surface plus
create and delete, by completing the write half: a generic update command, its handler, a one-call DI
registration for all three verbs, and a controller base carrying the PUT. Additive throughout; no
existing controller, handler or registration changes. Revised 2026-08-30 (framework v1.172.0): five
surface extensions complete the record by closing the shapes that still forced a hand-written handler
(a mutation context carrying side data plus an idempotent-no-op short circuit, a payload-returning
mutate base, attempt-scope parity on the mutate path, an extensible `DeleteEntityHandler`, and a
verb-discriminated command with a command-aware applier). Still additive: every existing subclass,
command and applier compiles and behaves exactly as before. See the Revision at the end. Revised
2026-08-31: both consumer applications run on the extended surface from their own `main`, so the
closing note records adoption in production rather than a branch. Revised 2026-09-03 (framework
v1.177.0): `AddEntityCrud` also registers the update command's validator bridge, so a module's
update-request rules reach the generic command with no hand-registered pairing. Revised 2026-09-19:
the shared mutate workflow now carries one more step, a concurrency-token touch on a conditional
write just before the save (SEC-Common-77), and ADC's Conference module registers a fourth
`AddEntityCrud` aggregate, `Partner`. Revised 2026-10-01: the generic update gets the transactional,
permission and timeout steps only when a derived command opts in. Revised 2026-10-06: the payment
override now runs on the shared mutate workflow with its provider call inside `MutateAsync`, so the
generic-path boundary is the generic update path, not the presence of a provider call. Revised
2026-10-21: anchors refreshed after the controller base and the consumer DI registrations shifted.
Revised 2026-10-26: anchors refreshed after #590 shifted the controller base delete action.
Revised 2026-10-28: re-verified against current source; no decision, behavior, adoption or anchor
changed. Revised 2026-11-12: Decision 2 records the generic commands' cache prefix beside the
entity-keyed `ICacheInvalidating<TEntity>` marker and its convention test, Decision 6 places the
`ETag` helper on `ApiControllerBase`, Decisions 7 and 8 add the conditional-write helpers for
narrow updates and the controller-level read caching and eviction attributes, and the cache-prefix
trade-off names the allow-list. Revised 2026-11-23: MMCA.Helpdesk joins the adopters, the list of
kept `UpdateEntityHandler` subclasses grows to six (four beside `AddEntityCrud`, two beside Store
Sales' `AddEntityUpdateVerb`), Decision 7 records that the no-attribute throw lives in
`SupportsIfMatchAttribute.RequiredToken` and that ADC's activity update makes one helper call, and
the record now notes that ADC's password change derives the framework's `ChangePasswordHandlerBase`.
Revised 2026-12-06: the kept update handlers are eight (Store Sales' third inventory verb and ADC's
`UpdateSpeakerHandler`), Decision 2's hand-written-command example moves to MMCA.Helpdesk after Store
dropped its cache markers, Decision 5 names the framework's own decoration helper instead of Scrutor,
and Decision 7's ADC ratio is 14 helper calls across 12 controllers against 18 conditional actions.
Revised 2026-12-18: by default the PUT refuses a write outside the caller's read scope before it
dispatches (a controller can opt out), the generic update and delete handlers apply a registered
scope provider's scope in their own load, in which case the PUT skips its check, and the adoption
paragraph names Store Sales' three inventory update handlers among the eight kept.
Revised 2026-12-24 (MMCA.Common v1.353.0): each mutate hook has one version, the one that takes the
mutation context, and `MutateAsync` is abstract; see Revision (2026-12-24).
Revised 2027-01-01: the adoption paragraph names Store Sales' low-stock level update, an
`AddEntityUpdateVerb` verb that the framework handler serves with no module subclass.

## Context
ADR-034 records the read side of the generic resource layer and stops one verb short. Its
`AggregateRootEntityControllerBase` ships `[HttpPost]` create and `[HttpDelete("{id}")]`
(`Source/Presentation/MMCA.Common.API/Controllers/AggregateRootEntityControllerBase.cs`),
and the framework already carried a generic delete command and handler. Update was the verb every
aggregate still hand-wrote.

That gap is small for an application with four aggregates and expensive for the shape this release
targets: a first module scaffolded from the template, where the aggregate is a title, a description,
a status and a child collection, and the update handler is the same twelve lines every time. The
shared load-mutate-save machinery already existed
(`Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs`, whose `MutateCoreAsync` loads
the aggregate, stamps the caller's concurrency token, runs the mutation, touches the root's concurrency token
when the request was conditional (`MutateEntityHandlerBase.cs`, added 2026-09-07 for SEC-Common-77 so a write
that changed only child rows still emits a root `UPDATE` carrying the caller's token) and saves), so what was
missing was not the workflow but a command and a handler generic enough to close over any aggregate, plus
somewhere for the module to say which aggregate method a request maps to.

Two constraints shaped the answer.

**The mutation cannot move into the framework.** An update names fields, and a framework type that
names fields is a framework type per aggregate. Worse, writing properties directly would route around
the aggregate's guarded methods, which is where the invariants and the domain events live (ADR-083).

**The four-parameter controller base is a shipped public surface.** Adding an update-request type
parameter to `AggregateRootEntityControllerBase<TEntity, TEntityDTO, TIdentifierType, TCreateRequest>`
changes its generic arity, and every concrete controller in every consuming application stops
compiling on the next version bump: a source-breaking change to buy one action.

## Decision
Ship the generic write side as four additive pieces plus a registration helper.

1. **The aggregate keeps the mutation, behind one interface.**
   `IEntityUpdateApplier<TEntity, TUpdateRequest, TIdentifierType>`
   (`Source/Core/MMCA.Common.Application/Interfaces/Mapping/IEntityDTOMapper.cs`) has a single
   member, `ApplyAsync(entity, request, cancellationToken)` returning `Task<Result>`. The
   module implements it by calling the aggregate's own guarded methods. It answers with a bare
   `Result` rather than a new entity because the instance handed in is the tracked one: a successful
   apply has already mutated it in place, and a refusal must leave it untouched so nothing reaches
   the database. It is the write-side sibling of the `IEntityDTOMapper` and
   `IEntityRequestMapper` a module already writes, and it is picked up by the same
   `ScanModuleApplicationServices` scan.

2. **One generic update command.**
   `UpdateEntityCommand<TEntity, TUpdateRequest, TIdentifierType>`
   (`Source/Core/MMCA.Common.Application/UseCases/Crud/UpdateEntityCommand.cs`) carries the id,
   the request and the caller's last-observed `RowVersion`. That token is a non-nullable
   `byte[]` taken from the request's `If-Match` header rather than from the body (ADR-035):
   an update request carries no token of its own, and a conditional write that states no precondition
   never reaches the handler. `TEntity` is a type parameter the command never otherwise uses: it
   distinguishes update handlers for two aggregates that share an identifier type, and it supplies
   the default cache prefix.
   - It implements `ICommandWithRequest<TUpdateRequest>`, so it is validated through a
     `CommandRequestValidator<TCommand, TRequest>`
     (`Source/Core/MMCA.Common.Application/Validation/CommandRequestValidator.cs`). The module
     scan's reflection bridge registers that pairing for every command a module assembly declares
     (`Source/Core/MMCA.Common.Application/DependencyInjection.ModuleScanning.cs`), and
     because this command is a closed generic constructed at registration time, which the scan cannot
     see, `AddEntityCrud` registers the bridge for it explicitly
     (`Source/Core/MMCA.Common.Application/DependencyInjection.Crud.cs`). A module writes
     `IValidator<TUpdateRequest>` and nothing else; the command is validated by the same Validating
     decorator every hand-written command goes through (ADR-014).
   - It implements the non-generic `ICacheInvalidating` with an `init`-settable
     `CachePrefix` defaulting to `EntityCachePrefix.For<TEntity>()`, the
     `"{typeof(TEntity).FullName}:"` key space an aggregate's cached reads live under
     (`Source/Core/MMCA.Common.Application/UseCases/Markers/ICacheInvalidating.cs`), because
     the generic controller constructs the command itself and cannot supply one. Setting it to an
     empty string opts out, and a derived command can narrow it to a per-verb prefix
     (`UpdateEntityCommand.cs`). `DeleteEntityCommand` carries the same default
     (`Source/Core/MMCA.Common.Application/UseCases/Crud/DeleteEntityCommand.cs`).
   - A hand-written command takes the entity-keyed form instead. `ICacheInvalidating<TEntity>`
     supplies the same prefix as a default interface member, so the command names its aggregate
     and carries no `CachePrefix` getter (`ICacheInvalidating.cs`), as MMCA.Helpdesk's ticket
     commands do
     (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/Tickets/UseCases/ChangeStatus/ChangeTicketStatusCommand.cs`).
     `CacheInvalidationConventionTestsBase`
     (`Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/CacheInvalidationConventionTestsBase.cs`, rule at `Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Cqrs/ArchitectureRules.CacheInvalidation.cs`)
     fails every concrete invalidating command that uses only the non-generic marker or declares a
     prefix of its own (`ArchitectureRules.CacheInvalidation.cs`) unless it is allow-listed.
     The generic commands keep the non-generic marker because their prefix is a per-instance
     opt-out, so MMCA.Common's own run allow-lists their open definitions
     (`Tests/Architecture/MMCA.Common.Architecture.Tests/Cqrs/Caching/CommonCacheInvalidationConventionTests.cs`);
     an allow-listed open generic exempts its closed forms and every type deriving from it
     (`CacheInvalidationConventionTestsBase.cs`).

3. **One generic update handler, on the existing base.**
   `UpdateEntityHandler<TEntity, TEntityDTO, TIdentifierType, TUpdateRequest>`
   (`Source/Core/MMCA.Common.Application/UseCases/Crud/UpdateEntityHandler.cs`) derives from the
   DTO-returning `MutateEntityHandlerBase` (`MutateEntityHandlerBase.cs`) and overrides three
   members: the id (`UpdateEntityHandler.cs`), the row version, and `MutateAsync`, which
   is a single delegation to the applier. It is left unsealed so a module can subclass it
   to declare the `Includes` a particular aggregate's mutation needs, or to add a `[LoggerMessage]`
   partial, without giving up the shared workflow. `HandlerName` reports the open handler
   name so a `NotFound` failure reads the same as the hand-written handler it replaces.
   **It raises no events of its own**: domain events belong to the aggregate's mutation
   methods, which the applier calls, and a handler that published anything would fire on the generic
   path and stay silent on a hand-written one (ADR-083).

4. **The create handler gets a concrete, hook-free form.**
   `CreateEntityHandler<TCreateRequest, TEntity, TIdentifierType, TEntityDTO>`
   (`Source/Core/MMCA.Common.Application/UseCases/Crud/CreateEntityHandler.cs`) is
   `CreateEntityHandlerBase` with none of its hooks overridden, and it is `sealed` because the base,
   not this type, is the extension point.

5. **One registration call per aggregate.**
   `AddEntityCrud<TEntity, TEntityDTO, TIdentifierType, TCreateRequest, TUpdateRequest>()`
   (`Source/Core/MMCA.Common.Application/DependencyInjection.Crud.cs`) registers the create,
   update and delete handlers closed over that aggregate's types, plus the update
   command's validator bridge, which the module scan cannot register because the command
   is a closed generic constructed here. Two properties are deliberate:
   - **Closed, not open-generic**, because the framework's own decoration helper wraps closed
     service types: an open `ICommandHandler<,>` registration can never be wrapped, because
     the container has no open generic factories, so `VerifyDecoratorPipeline()` reports it as
     undecorated (`DependencyInjection.cs`).
   - **`TryAdd`, not `Add`**, so an aggregate that outgrows one verb (a create needing a retry loop,
     a delete that must load its children first) registers its own handler for that verb before this
     call and keeps the generic pair for the other two.

   It calls `ThrowIfPipelineSealed`, so registering after `AddApplicationDecorators()` fails
   loudly rather than leaving three handlers unwrapped (ADR-014).

6. **PUT ships on a new derived controller base, not on the shipped one.**
   `CrudEntityControllerBase<TEntity, TEntityDTO, TIdentifierType, TCreateRequest, TUpdateRequest>`
   (`Source/Presentation/MMCA.Common.API/Controllers/CrudEntityControllerBase.cs`) inherits
   `AggregateRootEntityControllerBase` and adds `[HttpPut("{id}")]`. A controller offering
   only create and delete keeps inheriting the four-parameter base; one that also offers update
   inherits this and gains the action. The action is `[Idempotent]` (ADR-017) and
   `[SupportsIfMatch]` (ADR-035), so the PUT is conditional: the filter decodes the caller's
   `If-Match` header, refuses a request that states no precondition with 428, and the action reads
   the decoded token with `SupportsIfMatchAttribute.RequiredToken(HttpContext)` and hands it to the
   command. A failed precondition is answered with 412 rather than
   409. The request body carries no token. Before it dispatches, the action refuses a write to an
   entity outside the caller's read scope through the inherited `RefuseOutOfScopeWriteAsync`, unless the controller overrides `ScopeWritesToReadSpecification` (default `true`, `AggregateRootEntityControllerBase.cs`) to `false`. The action skips that check when a scope
   provider is registered, because the generic update and delete handlers then apply the scope in
   their own load (`MutateEntityHandlerBase.cs`, `DeleteEntityHandler.cs`; ADR-033, ADR-034).
   On success the refreshed token is emitted as a weak `ETag` through
   `SetConcurrencyETag`, which the entity and use-case controllers inherit from
   `ApiControllerBase` (`Source/Presentation/MMCA.Common.API/Controllers/ApiControllerBase.cs`; the
   OAuth and service-info bases derive `ControllerBase` directly, `OAuthControllerBase.cs`, `ServiceInfoControllerBase.cs`), so a client can
   condition its next write without re-reading.

7. **A narrow update outside the generic PUT uses the conditional-write helpers.** A write that is
   not the whole-request PUT (a lifecycle transition, a single-field change) is still conditional,
   and `ApiControllerBase` carries its action body. `HandleConditionalCommandWithResponseAsync`
   (`ApiControllerBase.cs`) reads the token `[SupportsIfMatch]` decoded, builds the
   command from it, and hands it to `RunConditionalCommandWithResponseAsync`, which
   dispatches it, awaits an optional success follow-up and answers 200 with the value and its weak
   `ETag`. `HandleConditionalCommandAsync` is the form for a
   command whose value is discarded; its `RunConditionalCommandAsync` answers 204. A failure goes through `HandleFailure`, and an action without the
   attribute throws before the handler runs: the token read
   `SupportsIfMatchAttribute.RequiredToken`
   (`Source/Presentation/MMCA.Common.API/Concurrency/SupportsIfMatchAttribute.cs`) throws when no
   token was decoded, as both helpers document (`ApiControllerBase.cs`). ADC runs most of its conditional actions through them (14 helper calls across 12
   controllers, against 18 `[SupportsIfMatch]` actions across 14), for example the activity update
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Activities/ActivitiesController.cs`);
   its event update keeps its own body because the handler answers with an envelope the action
   unwraps after adding a warning header
   (`.../Controllers/Events/EventsController.cs`).

8. **Read caching and eviction are declared on the controller.** `[PublicCachedReads(policyName)]`
   (`Source/Presentation/MMCA.Common.API/Caching/PublicCachedReadsAttribute.cs`) is a controller
   model convention that marks the base reads of an `EntityControllerBase` (`GetAllAsync`, `GetAllForLookupAsync`, `GetByIdAsync`), whether inherited or overridden (a read is
   matched through its base definition), anonymous and output-cached under the named
   policy, each only when the selector does not already carry one, and names the by-id
   route. It throws on a controller that is not an entity controller,
   and on an overridden base read that declares its own authorization attribute without
   `[AllowAnonymous]`, naming the controller and the action, because the anonymous
   marker would otherwise replace that requirement silently. It leaves alone the export, the writes,
   the opt-in cursor and change-feed reads, and every action the application declares itself, as
   opposed to an override of a base read.
   `[EvictOutputCache(tags)]`
   (`Source/Presentation/MMCA.Common.API/Caching/EvictOutputCacheAttribute.cs`) is a result
   filter on the controller or the action. It evicts its tags only for a request that is not a GET
   or HEAD and whose final status is 2xx, so it runs after `[SupportsIfMatch]` has
   rewritten a conflict to 412 and evicts nothing for it. Eviction is best effort: a
   cache-store fault is logged as a Warning and never fails the committed write, and a tag named at class and method level is evicted once per request.
   ADC declares both on its Conference controllers (`ActivitiesController.cs`). Output-cache
   eviction is separate from the `CachePrefix` the caching decorator evicts (ADR-026, ADR-040).

## Rationale
- **The one thing that varies per aggregate is the one thing the module writes.** Load, concurrency
  stamping, `NotFound`, save, DTO projection, cache invalidation and validation are identical for
  every aggregate and now exist once; the field assignments are not, and they stay in the aggregate
  behind `IEntityUpdateApplier`. That is the same split ADR-034 made on the read side, where the
  module supplies `IEntityDTOMapper` and inherits everything else.
- **Invariants and events keep exactly one home.** The applier calls the aggregate's guarded methods,
  so a generic PUT raises the same `{Entity}Changed` event with the same state discriminator a
  hand-written handler would (ADR-083), and a refused invariant stops the write before the save
  (`MutateEntityHandlerBase.cs`).
- **A new base beats a wider one.** Adding a fifth type parameter to the shipped base would break
  every consumer's controllers at compile time in exchange for one action. Inheritance costs one word
  in a class declaration for the controllers that want the verb and nothing at all for those that do
  not.
- **The command is a command, not a shortcut.** It implements two existing markers,
  `ICommandWithRequest<TUpdateRequest>` and `ICacheInvalidating` (`UpdateEntityCommand.cs`), and
  runs through the same ADR-014 decorator chain as a hand-written command rather than a parallel path
  with its own semantics. The marker-driven steps apply on the same terms as everywhere else: it is
  validated and invalidates its cache prefix, and it gets a transaction, a permission check or a
  timeout only when a derived command adds `ITransactional`, `IRequiresPermission` or `IHasTimeout`
  (`Source/Core/MMCA.Common.Application/UseCases/Decorators/TransactionalCommandDecorator.cs`, `AuthorizationGate.cs`, `TimeoutBudget.cs`, which `TimeoutCommandDecorator` delegates
  to), exactly as a hand-written command
  that does not declare them.
- **`TryAdd` makes the helper partial-adoptable.** Reaching for one bespoke handler does not mean
  abandoning the other two, which is the failure mode of an all-or-nothing scaffold.

## Trade-offs
- **The update request is the write contract, so it tracks the aggregate.** Exactly the coupling
  ADR-034 records for the read side, on the other axis: what a caller may change is what the request
  exposes, and the applier is the only place that decides how far a request reaches into the
  aggregate.
- **The generic commands' default prefix is a convention, not a check.**
  `EntityCachePrefix.For<TEntity>()` is correct only for a module keying its cached reads under the
  aggregate prefix. A module that keys reads differently and does not set `CachePrefix` invalidates
  nothing, and nothing fails: the same silent-staleness property the caching decorator has always
  had (ADR-026). The cache-invalidation convention test checks hand-written commands, and the
  generic ones are on its allow-list
  (`CommonCacheInvalidationConventionTests.cs`).
- **`AddEntityCrud` registers three handlers whether or not all three verbs are exposed.** An
  aggregate with no delete endpoint still gets a delete handler in the container. It is inert, and
  the alternative is three parameters that would be wrong more often than the extra registration is.
- **Two controller bases now exist for one resource shape.** A reader has to know which base carries
  which verbs, and the four-parameter one cannot be retired without the arity break this decision
  exists to avoid.
- **The applier can be written badly.** Nothing stops an implementation from assigning properties
  directly instead of calling the aggregate's guarded methods, which would skip the invariants and
  raise no events. No fitness rule checks it today; the interface makes the right thing easy, not the
  wrong thing impossible.
- **Nothing in the framework opts a consumer in: every registration is a line the module writes.**
  Adoption is per aggregate and partial. ADC's Conference module registers it for four aggregates,
  `Category`, `Activity`, `Sponsor` and `Partner`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/DependencyInjection.cs`, `Partner`),
  Store's Catalog for `Product` (one call per field-scoped update request) and `Category`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/DependencyInjection.cs`),
  Store's Identity for `Customer`, one call per field-scoped update request
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/DependencyInjection.cs`),
  and MMCA.Helpdesk's Tickets module for `Ticket`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/DependencyInjection.cs`).
  Each module also runs the convention scan (ADC Conference, Store Catalog, Store
  Identity, Helpdesk), which is what registers the hand-written handlers those modules
  keep. The scan appends them and `AddEntityCrud` only `TryAdd`s its generic handlers, so the
  hand-written ones keep their verbs whichever call runs first (the Helpdesk comment at
  `.../MMCA.Helpdesk.Tickets.Application/DependencyInjection.cs`). They are the
  create verbs, Catalog's `DeleteCategoryHandler` and `DeleteProductHandler` (named in the comments
  at `.../MMCA.Store.Catalog.Application/DependencyInjection.cs`), and four subclasses
  of `UpdateEntityHandler` that keep one `AddEntityCrud` update verb each: Catalog's
  `CategoryAssignParentUpdateHandler` and `ProductAssignCategoryUpdateHandler`
  (`.../Products/UseCases/AssignCategory/ProductAssignCategoryUpdateHandler.cs`, base),
  Identity's `CustomerChangeEmailUpdateHandler`
  (`.../MMCA.Store.Identity.Application/Customers/UseCases/ChangeEmail/CustomerChangeEmailUpdateHandler.cs`, base) and Helpdesk's `TicketUpdateHandler`
  (`.../MMCA.Helpdesk.Tickets.Application/Tickets/UseCases/Update/TicketUpdateHandler.cs`, base). ADC Conference keeps two more: Category's cascading `DeleteConferenceCategoryHandler`
  (`.../MMCA.ADC.Conference.Application/Categories/UseCases/Delete/DeleteConferenceCategoryHandler.cs`, named in the comment at `.../MMCA.ADC.Conference.Application/DependencyInjection.cs`) beside
  `AddEntityCrud`, and `UpdateSpeakerHandler`
  (`.../Speakers/UseCases/Update/UpdateSpeakerHandler.cs`, base `UpdateEntityCommandHandler`) beside `AddEntityUpdate` (`DependencyInjection.cs`). Store's Sales module keeps three
  more beside its `AddEntityUpdateVerb` calls for `InventoryItem`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/DependencyInjection.cs`, scan), each a subclass of the verb-discriminated `UpdateEntityHandler`:
  `IncreaseInventoryHandler`
  (`.../Inventory/UseCases/Adjust/IncreaseInventoryHandler.cs`, base),
  `DecreaseInventoryHandler` (`.../Adjust/DecreaseInventoryHandler.cs`, base) and
  `SetInventoryHandler` (`.../Inventory/UseCases/Set/SetInventoryHandler.cs`, base). That
  makes eight kept update handlers in all. Sales' fourth `AddEntityUpdateVerb` verb over
  `InventoryItem`, the low-stock level (`InventoryItemLowStockLevelRequest` with `SetLowStockLevelApplier`,
  `.../Inventory/UseCases/LowStock/SetLowStockLevelApplier.cs`), has no module subclass: it moves no
  stock, so the framework's verb-discriminated `UpdateEntityHandler` serves it as it is. An
  aggregate whose lifecycle is guarded rather than plain CRUD keeps its own handlers, and no
  migration is asked of anyone.
- **A gated read cannot live on a `[PublicCachedReads]` controller.** The attribute matches an
  override through its base definition and adds `[AllowAnonymous]` whenever the selector carries no
  `IAllowAnonymous` (`Source/Presentation/MMCA.Common.API/Caching/PublicCachedReadsAttribute.cs`), and anonymous access wins over `[Authorize]` and over a permission attribute. So an
  override that declares one is refused instead of being made public: the convention throws when the
  application model is built. The author either removes the attribute from the read,
  adds `[AllowAnonymous]` to say the read is public, or moves the gated read to another controller.
  Authorization declared on the controller class is not affected, which is the usual shape (gated
  writes, public reads).

## Related
[ADR-034](034-generic-entity-query-layer.md) (the read side plus create and delete this record
completes; its `AggregateRootEntityControllerBase` is what `CrudEntityControllerBase` derives from),
[ADR-083](083-crud-lifecycle-event-taxonomy.md) (the events the aggregate raises, which is why the
generic handler raises none),
[ADR-035](035-optimistic-concurrency.md) (the `RowVersion` token, the required `If-Match`
precondition and the 412 the PUT honours),
[ADR-017](017-request-idempotency.md) (the `[Idempotent]` filter on the PUT, matching the generic
create),
[ADR-014](014-cqrs-decorator-pipeline.md) (the decorator chain the command runs through, and the
sealed-pipeline guard `AddEntityCrud` respects),
[ADR-013](013-result-pattern.md) (the `Result` the applier answers with and the failure mapping at
the edge),
[ADR-026](026-caching-strategy.md) (the prefix-keyed invalidation the command's `CachePrefix` drives),
[ADR-001](001-manual-dto-mapping.md) (the `IEntityDTOMapper` the handler projects through).

## Revision (2026-08-30): the five surfaces that complete the write side

The decision above shipped the generic update and left the bases where it found them. Reading real
write handlers against those bases surfaced five shapes that still forced a hand-written copy of the
load-mutate-save workflow, and in every case the reason was a missing extension point rather than a
case the generic path was wrong for: a value derived before the mutation, an idempotent no-op, a
fresh-scope retry, a delete that has to load its children or refuse, and a command that carries more
than its request. All five are additive.

**1. A mutation context on every write handler.** `MutationContext`
(`Source/Core/MMCA.Common.Application/UseCases/Crud/MutationContext.cs`) is a per-command side
channel: a typed bag (`Set`, `TryGet`, `GetOrDefault`, `Contains`) plus `SkipSave()` and the `SaveSkipped` flag it sets.
`MutateEntityHandlerCore` creates one per run (`MutateEntityHandlerBase.cs`) and threads it through
`LoadAsync`, `MutateAsync`, `LogMutated` and `OnMutatedAsync`, each
of them a new overload that forwards to the context-free one by default, so a handler that needs
neither keeps overriding what it always overrode and never sees the context. It exists because the
workflow answers with the mutated aggregate, so a value the mutation computed on the way (the
pre-mutation state, the blob the write is about to orphan) had nowhere to go except handler instance
state, which a scoped handler must not carry between calls (`MutationContext.cs`).
`SkipSave()` is read in the workflow itself (`MutateEntityHandlerBase.cs`): the command
returns the loaded aggregate as a success, with no save, no `LogMutated` and no `OnMutatedAsync`,
because an already-satisfied request (remove an avatar that is not there) is a success and must not
log a mutation that did not happen. The one behavioral note for anyone writing a new handler is that
`MutateAsync(entity, command, token)` is now `virtual` rather than `abstract`: a handler overrides
exactly one of the two overloads, and overriding neither throws at the call site naming the type.

**2. A payload-returning mutate base.**
`MutateEntityPayloadHandlerBase<TCommand, TEntity, TIdentifierType, TResultPayload>` is the
third mutate flavor beside the bare-`Result` one and the refreshed-DTO one, for a
command whose response is a purpose-built envelope rather than the aggregate's DTO. `TResultPayload`
is unconstrained, and the subclass builds the answer in `BuildResult(entity, command, context)`, called only on success, reading both the mutated aggregate and whatever the
mutation wrote into the context. That pair is the point: a pre-mutation value reaches the response
without handler instance state. It is a sibling type rather than a fourth type parameter on the DTO
flavor because generic types overload by arity alone and a four-parameter `MutateEntityHandlerBase`
already exists.

**3. Attempt-scope parity on the mutate path.** `MutateCoreAsync(attemptUnitOfWork, command, token)` and its context-taking overload take the unit of work as a parameter, exactly as the
create workflow's `CreateCoreAsync` already did
(`Source/Core/MMCA.Common.Application/UseCases/Crud/CreateEntityHandlerBase.cs`). A handler whose
write can lose a unique-key race overrides `HandleAsync`, wraps the workflow in a retry loop and
runs each attempt against a fresh DI scope's unit of work, instead of reimplementing
load-stamp-mutate-save around the base. The parameter is load-bearing rather than cosmetic: the
ambient context still tracks the failed attempt, so a retry on the injected unit of work would never
persist.

**4. `DeleteEntityHandler` is opened.** `HandleAsync` is `virtual`
(`Source/Core/MMCA.Common.Application/UseCases/Crud/DeleteEntityHandler.cs`) and the workflow is
split into `Includes`, `AsTracking`, `LoadAsync`, the `Result`-returning
pre-delete hook `OnDeletingAsync`, `LogDeleted`, `HandlerName` and a
protected `UnitOfWork`. The two things a real delete outgrows are both structural: the child
collections the aggregate's own `Delete()` cascade has to see, because an unloaded collection leaves
its rows live under a soft-deleted parent, and an invariant that spans more than the
aggregate, which `OnDeletingAsync` refuses before `Delete()` is called and before anything is saved. With no `Includes` the load is the same bare by-id query the handler always issued, so an existing consumer sees no change. Events stay the aggregate's, as before.

**5. A verb-discriminated command and a command-aware applier.** Two related shapes, both about a
command that the three-parameter form cannot express.

- *Two verbs over one request DTO.* The generic path keys the handler and its applier on (entity,
  request, identifier), so an aggregate with two mutations that take the same request shape (an
  inventory item increased or decreased by one `Quantity` payload) cannot close the command twice.
  `UpdateEntityCommand<TEntity, TUpdateRequest, TIdentifierType, TApplier>`
  (`Source/Core/MMCA.Common.Application/UseCases/Crud/UpdateEntityCommand.cs`) derives from the
  three-parameter command and adds the applier type as a phantom discriminator. `UpdateEntityHandler<TEntity, TEntityDTO, TIdentifierType, TUpdateRequest,
  TApplier>` (`UpdateEntityHandler.cs`) injects that applier by its concrete type, which
  the module scan registers alongside its interfaces, and reports a `HandlerName` naming the verb so
  two verbs produce distinguishable `NotFound` failures. Registration is one
  `AddEntityUpdateVerb<...>()` per verb (`DependencyInjection.cs`), `TryAdd` like `AddEntityCrud` and bridging the verb's command to `IValidator<TUpdateRequest>`. The
  wire shape does not move: same route, same request DTO.
- *A command carrying state beside the request.* `UpdateEntityCommand<TEntity, TUpdateRequest,
  TIdentifierType>` is no longer sealed (`UpdateEntityCommand.cs`, rationale), so a
  module derives a positional record that adds a route-derived child id, a server-decided flag or a
  second concurrency token while inheriting `Id`, `Request`, `RowVersion`, the `ICommandWithRequest`
  validator bridge and the `CachePrefix` default. Those belong on the command rather than
  smuggled into the request DTO, where a caller could set them, so the applier has to see the command:
  `IEntityUpdateCommandApplier<TEntity, TUpdateRequest, TIdentifierType, TCommand>`
  (`IEntityUpdateCommandApplier.cs`) takes the whole command and the mutation context
  and still answers with a bare `Result` for the same reason the request-only applier does.
  `UpdateEntityCommandHandler<TCommand, ...>` (`UpdateEntityHandler.cs`) runs it on the shared
  workflow, delegating through the context-aware `MutateAsync`, and
  `AddEntityUpdate<TCommand, ...>()` registers the pair (`DependencyInjection.cs`).
- Both helpers call `ThrowIfPipelineSealed` like `AddEntityCrud`, and both call the
  new `AddCommandRequestValidator<TCommand, TRequest>()`: the explicit form of the bridge the
  module scan applies by reflection, for a command the scan cannot see because it is a closed generic
  constructed at registration time. It is `TryAdd`, so an explicit `IValidator<TCommand>`
  still wins, and registering it with no `IValidator<TRequest>` present is harmless.
- Post-load, pre-mutate work needs no new hook. A subclass that has to stamp `SetOriginalRowVersion`
  on a tracked child row (ADR-035's second token, which the base's root-stamping `RowVersion` hook
  cannot reach) overrides `MutateAsync`, does its work against
  `UnitOfWork.GetRepository<TEntity, TIdentifierType>()` and awaits `base.MutateAsync(...)`, which is
  now documented on the handler itself (`UpdateEntityHandler.cs`).

The behavior is pinned in
`Tests/Core/MMCA.Common.Application.Tests/UseCases/WriteSideExtensionsTests.cs`, whose classes map one
to one onto the five: `MutationContextTests`, `MutationContextHandlerTests`,
`MutateAttemptScopeTests`, `DeleteEntityHandlerExtensionTests`,
`VerbDiscriminatedUpdateTests`, `DerivedUpdateCommandTests` and
`WriteSideRegistrationTests`.

### Where the generic path stops

The extensions widen the shape the framework serves; they do not make the generic path the answer for
every write. It covers a write whose shape is: load one aggregate, run its guarded methods, save.
Four kinds of handler stay hand-written by design, and the boundary is where a write stops being that
shape rather than where a handler happens to be long.

- **Domain-verb state machines.** An order that pays, cancels and delivers
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Pay/PayOrderHandler.cs`)
  is a transition set, not a field assignment: what a verb is allowed to do depends on the state the
  aggregate is in, and expressing that as a request DTO the caller fills in would put the state
  machine on the wire.
- **Sagas and payment flows.** A handler that talks to a payment provider between the load and the
  save
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs`)
  runs work that is not a mutation, with its own compensation and its own idempotency, inside a
  workflow whose entire contract is load-mutate-save.
- **The auth verticals.** Password change, reset, external login and session revocation
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ChangePassword/ChangePasswordHandler.cs`)
  mint tokens, hash credentials and send mail. Their side effects, not their aggregate writes, are the
  reason they exist.
- **Multi-aggregate orchestration.** The generic workflow loads exactly one aggregate by id. A write
  that has to touch two roots is outside it by construction, and pretending otherwise would hide a
  transaction boundary inside a base class.

Nothing in the framework opts a consumer in, which is unchanged from the original decision: adoption
stays per aggregate, per verb, and partial, and `TryAdd` keeps a hand-written handler in place. Both
consumer applications run on these surfaces. MMCA.ADC serves its speaker update through a
command-aware applier
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Speakers/UseCases/Update/SpeakerUpdateApplier.cs`)
registered with `AddEntityUpdate`
(`.../MMCA.ADC.Conference.Application/DependencyInjection.cs`); its session, event and room
writes sit on the payload base
(`.../Sessions/UseCases/Update/UpdateSessionHandler.cs`, `.../Events/UseCases/Update/UpdateEventHandler.cs`, `.../Events/UseCases/AddRoom/AddRoomHandler.cs`), as does the avatar write
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/SetUserAvatar/SetUserAvatarHandler.cs`),
and the avatar removal takes the mutation context on the bare-`Result` base
(`.../Users/UseCases/RemoveUserAvatar/RemoveUserAvatarHandler.cs`). MMCA.Store registers
the verb discriminator for the two inventory verbs that share one request DTO
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/DependencyInjection.cs`). Those
writes run the generic path in production; the four kinds listed above are what stays outside it.

### What these cost

- **The context is a string-keyed, untyped bag.** A key typo reads as absent and a type mismatch reads
  as absent (`MutationContext.cs`), so a writer and a reader that disagree fail quietly rather than
  at compile time. It is also deliberately not thread-safe.
- **`MutateAsync` moved from `abstract` to `virtual`**, which trades a compile error for a runtime
  throw when a new handler overrides neither overload (`MutateEntityHandlerBase.cs`).
- **`SkipSave` returns success on a command that wrote nothing.** A caller reading a 2xx as proof a
  write happened is now wrong, and the response is deliberately indistinguishable from one that did
  write.
- **Three mutate bases now exist** where there were two, and choosing between them is a reader's
  problem before it is a writer's.
- **The verb discriminator is a phantom type parameter.** It buys two commands over one request DTO at
  the price of a type name that carries an applier name into log lines and failure sources
  (`UpdateEntityHandler.cs`).
- **A `virtual HandleAsync` on `DeleteEntityHandler` allows a subclass to replace the workflow
  entirely**, not just extend it, and `Includes` is a string collection resolved at query time, so a
  renamed navigation property fails on a request rather than in a build.

## Revision (2026-10-01)

No decision changed; two statements in the current-state sections were corrected. The Rationale claimed the
generic update inherits every ADR-014 step including the transaction and timeout. `UpdateEntityCommand`
implements only `ICommandWithRequest<TUpdateRequest>` and `ICacheInvalidating` (`UpdateEntityCommand.cs`), and
the transactional, permission and timeout steps are marker-driven (`TransactionalCommandDecorator.cs`,
`AuthorizationGate.cs`, `TimeoutCommandDecorator.cs`), so the generic update gets them only when a derived
command opts in; Decision 2 no longer says it is validated "before the transaction opens". The list of
hand-written handlers that `TryAdd` leaves in place now also names Store Catalog's `DeleteProductHandler` and
`CategoryAssignParentUpdateHandler` (`MMCA.Store.Catalog.Application/DependencyInjection.cs`). The
registration helpers are now split into partial files (`DependencyInjection.Crud.cs`;
`DependencyInjection.ModuleScanning.cs`).

## Revision (2026-10-06)

- **The payment-override example needs a nuance.** "Where the generic path stops" cites
  `PayOrderHandler` as a hand-written domain-verb state machine and separately says a handler that
  talks to a payment provider between load and save sits outside the load-mutate-save workflow.
  `PayOrderHandler` now runs on the bare-`Result` mutate base
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Pay/PayOrderHandler.cs`, base) and retires the provider's hosted payment page inside `MutateAsync`, between the load
  and the save (`PaymentSessionRetirement.RetireAsync`). The base invites exactly that: a
  mutation that first has to consult another service fits in `MutateAsync`, with the aggregate loaded
  and its token stamped (`MutateEntityHandlerBase.cs`). So the boundary is not "a provider
  call happens"; it is a hand-written subclass of the shared workflow versus the generic
  `UpdateEntityHandler` path. The state-machine verbs still stay off the generic update path (no
  request DTO, no applier), and a flow with its own compensation and idempotency that does not fit
  one load-mutate-save, such as `ProcessPaymentWebhookHandler` (still a direct `ICommandHandler`, `.../ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs`), stays fully hand-written.
- **Current locations for facts recorded in the 2026-08-30 Revision** (its text is left as recorded):
  the mutate workflow is `MutateCoreAsync` at `MutateEntityHandlerBase.cs`, `OnMutatedAsync` with
  the context, the `SaveSkipped` short circuit, the injected-unit-of-work
  overload and the attempt-scope overload (failed-attempt rationale). `BuildResult` is called only on success. The registration
  helpers live in `DependencyInjection.Crud.cs`, not `DependencyInjection.cs`: `AddEntityUpdateVerb` (seal, `TryAdd`, bridge), `AddEntityUpdate` (seal, `TryAdd`, bridge), `AddCommandRequestValidator` (`TryAddTransient`).
  Consumers: ADC `AddEntityUpdate<UpdateSpeakerCommand, ...>` at
  `MMCA.ADC.Conference.Application/DependencyInjection.cs`, `SpeakerUpdateApplier.cs`,
  `SetUserAvatarHandler.cs` (payload base), `RemoveUserAvatarHandler.cs` (bare base, context-taking `MutateAsync`); Store `AddEntityUpdateVerb` pair at
  `MMCA.Store.Sales.Application/DependencyInjection.cs`; ADC `ChangePasswordHandler.cs`.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)

Re-verified against current source. No decision, behavior or adoption changed: the same four ADC
Conference aggregates, the same Store Catalog and Identity registrations, and the same create and delete
actions on the four-parameter controller base.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)

Re-verified against current source. No decision, behavior or adoption changed: the generic create, update and
delete commands and the controller base actions are as recorded.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)

Re-verified against current source. No decision, behavior or adoption changed: the generic create, update and
delete commands, the two controller bases, the registration helpers and the consumer registrations are as
recorded.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)

Re-verified against current source. No decision changed: the generic commands, the two controller
bases, the registration helpers and the conditional-write helpers behave as recorded. What moved is the
adoption record, and two statements in Decision 7.

1. **MMCA.Helpdesk adopts the generic write side.** Its Tickets module registers
   `AddEntityCrud<Ticket, TicketDTO, TicketIdentifierType, TicketCreateRequest, TicketUpdateRequest>`
   (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/DependencyInjection.cs`)
   after its scan and keeps its update verb in `TicketUpdateHandler`, a subclass of
   `UpdateEntityHandler`
   (`.../Tickets/UseCases/Update/TicketUpdateHandler.cs`, base). The Trade-offs adoption
   paragraph now names it.
2. **The kept update handlers are six, not one.** Four keep an `AddEntityCrud` update verb. Beside
   Store Catalog's
   `CategoryAssignParentUpdateHandler`, `TryAdd` leaves in place Catalog's
   `ProductAssignCategoryUpdateHandler`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/UseCases/AssignCategory/ProductAssignCategoryUpdateHandler.cs`, base), Identity's `CustomerChangeEmailUpdateHandler`
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Customers/UseCases/ChangeEmail/CustomerChangeEmailUpdateHandler.cs`, base) and Helpdesk's `TicketUpdateHandler`. The Trade-offs list also no longer cites the
   hand-written handlers as registrations in the Catalog DI file: the scan registers them,
   and that file names them only in comments. The other two are on the
   verb side: Store Sales' `IncreaseInventoryHandler`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Inventory/UseCases/Adjust/IncreaseInventoryHandler.cs`, base) and `DecreaseInventoryHandler` (`.../Adjust/DecreaseInventoryHandler.cs`, base) subclass the verb-discriminated `UpdateEntityHandler` and keep the increase and decrease
   verbs under `TryAdd` (named together in the comment at
   `MMCA.Store.Sales.Application/DependencyInjection.cs`).
3. **The no-attribute throw lives in the token read.** Decision 7 said the conditional helpers throw
   on an action without `[SupportsIfMatch]`. The throw is in
   `SupportsIfMatchAttribute.RequiredToken`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Concurrency/SupportsIfMatchAttribute.cs`, throw), which both helpers call (`ApiControllerBase.cs`) and document. Each helper now delegates the awaited half to a private runner
   (`RunConditionalCommandAsync`, `RunConditionalCommandWithResponseAsync`).
4. **ADC's activity controller makes one helper call, not two.** Decision 7 now cites the update at
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Activities/ActivitiesController.cs`
   and states the ratio behind "most": 12 helper calls across 10 ADC controllers against 16
   `[SupportsIfMatch]` actions across 12.
5. **ADC's password change derives a framework base.** This corrects the record rather than a code
   change: the 2026-08-30 Revision calls the handler hand-written, but it already derived the base
   then (since the v1.138.0 adoption sweep, 2026-08-03). `ChangePasswordHandler` derives the
   framework's `ChangePasswordHandlerBase`
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ChangePassword/ChangePasswordHandler.cs`, base; `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ChangePassword/ChangePasswordHandlerBase.cs`).
   It stays off the generic update path, so the auth verticals remain outside it as "Where the generic
   path stops" records; what that section calls hand-written is partly a framework base.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)

Re-verified against current source. No decision changed: the generic commands, the handler, the
mutate workflow, the two controller bases and the conditional-write helpers behave as recorded.
What moved is the kept-handler record, the hand-written-command example in Decision 2, the decoration
rationale in Decision 5 and the ADC ratio in Decision 7.

1. **Store Sales registers three inventory verbs, not two.** Beside the increase and decrease pair
   over `InventoryItemAdjustRequest`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/DependencyInjection.cs`),
   a third `AddEntityUpdateVerb` closes the absolute set over `InventoryItemSetRequest` with
   `SetInventoryApplier` (SEC-Store-62). Its verb is kept by `SetInventoryHandler`, a
   subclass of the verb-discriminated `UpdateEntityHandler`
   (`.../Inventory/UseCases/Set/SetInventoryHandler.cs`, base), under the same `TryAdd`
   precedence the comment at `DependencyInjection.cs` states. The kept
   `UpdateEntityHandler` subclasses are therefore seven: four beside `AddEntityCrud` and three
   beside `AddEntityUpdateVerb`.
2. **ADC's speaker update is kept by a module subclass.** This corrects the record rather than a
   code change. The 2026-08-30 Revision says ADC serves its speaker update through a command-aware
   applier registered with `AddEntityUpdate`; the applier is real
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Speakers/UseCases/Update/SpeakerUpdateApplier.cs`),
   but the verb is held by the module's own `UpdateSpeakerHandler`
   (`.../Speakers/UseCases/Update/UpdateSpeakerHandler.cs`), a subclass of the framework's
   `UpdateEntityCommandHandler` registered by the scan. `AddEntityUpdate`'s `TryAdd` defers
   the handler to it and completes the validator bridge
   (`.../MMCA.ADC.Conference.Application/DependencyInjection.cs`). Counting it, eight
   framework update-handler subclasses keep a verb across the three consumers.
3. **Decision 2's hand-written-command example moves to MMCA.Helpdesk.** Store no longer carries any
   `ICacheInvalidating` marker (no match under `MMCA.Store/Source`), and `HideReviewCommand` is a
   plain record
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Reviews/UseCases/Hide/HideReviewCommand.cs`).
   Helpdesk's ticket commands still take the entity-keyed form, for example
   `ChangeTicketStatusCommand`
   (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/Tickets/UseCases/ChangeStatus/ChangeTicketStatusCommand.cs`),
   which Decision 2 now cites.
4. **Decision 5 names the framework's decoration helper.** The closed-registration rationale said
   Scrutor's `TryDecorate` wraps concrete service types. Decoration is the framework's own helper
   (`TryDecorateWith`, a linked internal source at
   `MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`), and the
   `AddEntityCrud` documentation says decoration wraps closed service types
   (`DependencyInjection.Crud.cs`). The stated consequence of an open registration is
   corrected: it is not invisible to `VerifyDecoratorPipeline()`, which reports it as undecorated
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`; `ServiceCollectionDecoration.cs`). Closed registrations remain the only form that is
   decorated.
5. **ADC's conditional-write ratio grew.** A count over the ADC controllers finds 14
   `HandleConditionalCommandAsync` / `HandleConditionalCommandWithResponseAsync` calls across 12
   controllers against 18 `[SupportsIfMatch]` actions across 14. The two new conditional actions
   are in Conference: the category-item update
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Categories/CategoryItemsController.cs`, helper) and the room update (`.../Controllers/Events/RoomsController.cs`, helper). Decision 7 states the new ratio.
6. **The timeout opt-in lives in `TimeoutBudget`.** `TimeoutCommandDecorator` delegates to
   `TimeoutBudget`, whose `IHasTimeout` check is
   `MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/TimeoutBudget.cs`. The
   behavior (opt-in only) is unchanged; the Rationale cites the new location.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)

Re-verified against current source. No decision changed: the generic commands, the registration
helpers and the conditional-write helpers behave as recorded. What moved is the PUT action, which
carries a read-scope check this record did not describe, the default load of the update and delete handlers,
which applies a registered caller scope, and the body's list of kept update handlers.

1. **The PUT honors the caller's read scope.** `CrudEntityControllerBase.UpdateAsync` calls the
   inherited `RefuseOutOfScopeWriteAsync` before it dispatches the command
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/CrudEntityControllerBase.cs`; declared at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AggregateRootEntityControllerBase.cs`),
   so a write to an entity the read specification excludes answers the same 404 as `GET {id}`. A
   controller whose writes are deliberately broader than its reads overrides
   `ScopeWritesToReadSpecification` (default `true`) to `false`, and the check then lets the
   write proceed. When an `IEntityScopeProvider<TEntity, TIdentifierType>` is registered
   for the entity, the action skips the check (`HandlersApplyScope`) because the handler
   applies the scope (item 2). Decision 6 now says so.
2. **The update and delete handlers load inside a registered scope.** The default `LoadAsync` of the
   mutate workflow
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs`)
   and of `DeleteEntityHandler`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/DeleteEntityHandler.cs`)
   goes through `EntityScope.LoadAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/Scoping/EntityScope.cs`),
   which filters by the id and the caller's scope in one query, so an out-of-scope target answers
   `NotFound` like a missing one. With no scope for the caller, the handler's own by-id load runs
   unchanged. The scope itself is recorded in ADR-033 and ADR-034.
3. **The Trade-offs list names all eight kept update handlers.** It listed the four beside
   `AddEntityCrud` and ADC's `UpdateSpeakerHandler`, while the Status and the 2026-12-06 Revision
   count eight. It now adds Store Sales' `IncreaseInventoryHandler`, `DecreaseInventoryHandler` and
   `SetInventoryHandler`, which keep their verbs beside `AddEntityUpdateVerb`. The count is
   unchanged.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)

MMCA.Common v1.353.0. The workflow and the generic commands are unchanged. The Revision (2026-08-30)
added the mutation context beside the older hooks, so each hook existed twice and a handler had to
override exactly one of the pair. That second version is removed.

1. **One version of each hook.** `MutateAsync`, `LoadAsync`, `LogMutated` and `OnMutatedAsync` of
   `MutateEntityHandlerCore` exist only with the `MutationContext` parameter
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs`). A handler that has no use for the context ignores it.
2. **The compiler asks for the mutation.** `MutateAsync` is abstract. A handler that overrode neither
   version used to compile and throw on its first request; it now fails to build.
3. **What a consumer does.** Add `MutationContext context` before the `CancellationToken` (last, on
   `LogMutated`) in every override. `UpdateEntityHandler` and its siblings take the same parameter, so
   a subclass that overrides `MutateAsync` and calls the base passes it on.

## Revision (2027-01-01)

Re-verified against current source. No decision changed: the generic commands, the mutate workflow and
the registration helpers behave as recorded. What moved is the adoption record.

1. **Store Sales registers a low-stock level verb that no module handler keeps.** Beside the
   increase, decrease and absolute-set verbs, `AddEntityUpdateVerb` closes the command over
   `InventoryItemLowStockLevelRequest` with `SetLowStockLevelApplier`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/DependencyInjection.cs`). The
   module declares no `UpdateEntityHandler` subclass for it, so the framework handler runs the verb.
   `InventoryItemsController.SetLowStockLevelAsync` exposes it at `PUT {id}/lowstocklevel` as a
   conditional write through `HandleConditionalCommandAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/InventoryItemsController.cs`).
   The count of kept update handlers stays at eight. The Trade-offs adoption paragraph now names the
   verb.
