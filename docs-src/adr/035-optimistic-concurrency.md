# ADR-035: Optimistic Concurrency via RowVersion Round-Trip

## Status
Accepted (2026-07-02).
Revised 2026-09-07 (a conditional write always stamps the aggregate root, so `If-Match` is enforced
even when only child rows changed, and a concurrency-conflict detector joins the infrastructure
contracts).
Revised 2026-10-01 (current-state corrections and refreshed citations, no decision changed).
Revised 2026-10-06: the RowVersion mapping and the PostgreSQL/SQLite re-stamp are selected by the engine's declared `RowVersionStrategy` capability rather than by provider, and stale citations were refreshed.
Revised 2026-10-07: MMCA.Helpdesk also subclasses `ConcurrencyConventionTestsBase` (three consumers), MMCA.Common's own subclass is recorded as vacuous (its map declares no module layer), and stale anchors were refreshed against current source.
Revised 2026-10-21: the set-based `ExecuteUpdateAsync` path is recorded as re-stamping the client-stamped `RowVersion` itself (it bypasses the audit interceptor), and stale anchors were refreshed.
Revised 2026-10-26: concurrency conflicts are counted by `ConcurrencyConflictMetrics` in both the `[SupportsIfMatch]` filter and the global handler, the constructor-dependency trade-off records that this metric took the static-dependency route while the problem helper resolves its services from the request, and stale repository, filter and `DbUpdateExceptionHandler` anchors were refreshed.
Revised 2026-11-12: `SetConcurrencyETag` is recorded on `ApiControllerBase`, `[SupportsIfMatch]` declares its own 412 and 428 response metadata for OpenAPI, the conditional-write helpers on `ApiControllerBase` are recorded as the standard action body that answers a successful update with a weak `ETag`, and the filter anchors were refreshed.
Revised 2026-11-23: anchors refreshed against current source; no decision changed.
Revised 2026-12-01: ADC's room and category-item PUTs are conditional on the child row's own token, and an ADC test requires `[SupportsIfMatch]` on Conference PUTs.
Revised 2026-12-06: the update-request convention rule is recorded as scanning module Shared, Application and API assemblies (with fixture facts in MMCA.Common proving it bites), the global handler's Warning/Error log split is recorded, and stale anchors were refreshed.
Revised 2026-12-08: anchors refreshed after `ApplicationDbContext` was split into partial files (`ConfigureConcurrencyTokens` now lives in `ApplicationDbContext.QueryFilters.cs`); no decision changed.
Revised 2026-12-18: anchors refreshed after the MMCA.Common v1.342.0 and v1.343.0 releases; no decision changed.
Revised 2026-12-28 (MMCA.Common v1.359.0): work that does not depend on what a person saw can run again by itself after a conflict, which is [ADR-152](152-running-work-again-after-a-lost-save.md); no decision here changed.
Revised 2027-01-01: a write that is also conditional on a row other than the one `If-Match` names carries that row's token in the body (MMCA.Store's four variant edits), MMCA.Store's batch inventory write carries one body token per row and answers a stale one with 409, and ADC's own test is recorded as requiring `[SupportsIfMatch]` on its Conference PUTs.
## Context
Every mutable aggregate in the framework is edited through a load-modify-save handler: the update use
case fetches the tracked entity, applies the request, and calls `SaveChangesAsync`. With one shared
context per engine (ADR-006) and no concurrency token, two editors who both read the same row and
save in turn silently overwrite each other. The second write wins, the first editor's change
vanishes, and nothing surfaces the collision. That last-write-wins default is fine for a single-user
admin tool and wrong for a multi-actor system where an organizer and a speaker can both be editing
the same session.

This is a **different concern** from the two idempotency mechanisms the framework already records.
ADR-017 (request idempotency) dedups a client retrying the **same** request, and ADR-021 (consumer
inbox) dedups the broker redelivering the **same** integration event. Both answer "I saw this one
action more than once." Optimistic concurrency answers the opposite question: "two **distinct**
actions targeted the same row, which one is stale?" We wanted a first-class, framework-wide mechanism
that turns a conflicting concurrent edit into a status the caller can react to, rather than a silent
overwrite.

HTTP has described that exchange since long before this framework: a response `ETag` naming the
version the client holds, and an `If-Match` request header making the next write conditional on it.
A design that invents its own carrier for the same value leaves a generic REST tool, a mobile HTTP
stack, anything not generated from our DTOs, unable to participate in a check the protocol already
standardizes.

## Decision
Give every auditable entity a database-managed `RowVersion` concurrency token, round-trip it through
the client as an HTTP entity tag, and stamp the client's last-seen value as EF's original value so a
stale update fails inside the UPDATE statement.

- **A `RowVersion` token on the audit base.** `AuditableBaseEntity<TIdentifierType>` carries a
  `byte[] RowVersion` property with a private setter
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`), so every
  aggregate root and child entity inherits it, and the base implements `IRowVersioned` (declared in `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IRowVersioned.cs`) so a child
  row can be reached without a second generic parameter. EF configures the property on **every**
  non-owned `IAuditableEntity` in `ConfigureConcurrencyTokens`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs`, called from `OnModelCreating` at `ApplicationDbContext.Model.cs`). The mapping keys on the
  engine's declared capability
  (`Engine.Capabilities.RowVersion == RowVersionStrategy.StoreGenerated`) rather than on the
  provider: SQL Server, the one engine declaring `StoreGenerated`, maps it to a server-generated
  `rowversion` (`IsRowVersion`), and the other relational engines map it as a plain
  application-managed token (`IsConcurrencyToken`). EF then includes the token in every change-tracked (`SaveChanges`)
  UPDATE/DELETE `WHERE` clause and raises `DbUpdateConcurrencyException` when it matches no row. The
  set-based `ExecuteUpdateAsync` path is the exception: its `WHERE` is only the caller's predicate and
  a non-match returns `0` rather than throwing
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs`; see Trade-offs).
- **A read carries the token; a write does not.** `IConcurrencyAware`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/DTOs/IConcurrencyAware.cs`) declares a
  **non-nullable** `byte[] RowVersion` and is implemented by read DTOs, so a row served to a
  client can be rendered with its version. An update request implements nothing of the kind: the
  precondition on the addressed resource travels in the header alone. A token for a row the header
  does not name is the exception, described under "A further row's token travels in the body" below.
- **The read emits a weak `ETag`.** `EntityControllerBase.GetByIdAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`) calls
  `SetConcurrencyETag(result.Value)`. The helper lives on `ApiControllerBase`, the base of
  the entity and use-case controllers
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/ApiControllerBase.cs`; the OAuth and
  service-info bases derive `ControllerBase` directly, `OAuthControllerBase.cs`, `ServiceInfoControllerBase.cs`), and
  renders the served row's token as `W/"<base64>"` (formatted by `ConcurrencyETag.Format`, `MMCA.Common/Source/Core/MMCA.Common.Shared/Http/ConcurrencyETag.cs`, and written to the
  response at `ApiControllerBase.cs`). Weak is the honest
  strength: the tag identifies the row's version, not a byte-exact representation, and the same row
  legitimately serializes differently under a `fields=` projection. Those shaped responses are seen
  through rather than skipped: `ReadRowVersion` reads the `rowVersion` (else `RowVersion`)
  entry when the payload is a projection dictionary and the typed `RowVersion` property
  otherwise. The property is resolved once per runtime type, and a row with
  no token, or an empty one, gets no header. It is `protected` so a hand-written read
  action, or a conditional write answering with the refreshed value, can emit the same header
  instead of re-implementing the format, which is where the two would drift and a
  precondition would quietly stop working.
- **`[SupportsIfMatch]` decodes the header, and nothing else carries that token.** `SupportsIfMatchAttribute`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Concurrency/SupportsIfMatchAttribute.cs`) is a sealed
  `Attribute` implementing `IAsyncActionFilter` directly, so unlike `[Idempotent]` (a `ServiceFilterAttribute`
  resolving from DI, ADR-017) it is self-contained and needs no registration by a host. Before the action runs
  it parses `If-Match` with `ConcurrencyETag.TryParse` (`ConcurrencyETag.cs`) and places the decoded bytes in
  `HttpContext.Items` under `TokenItemKey`. The action reads them back through
  `SupportsIfMatchAttribute.RequiredToken(HttpContext)` and passes the token to its command, as the generic
  PUT does (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/CrudEntityControllerBase.cs`). No
  bound argument is written to, so no request model has to loosen its immutability to receive a token.
- **The attribute owns its response metadata.** It is also an action and controller model
  convention (`SupportsIfMatchAttribute.cs`): at startup it appends a `ProblemDetails`-typed 412
  and 428 to the action's response types, each only when neither the action nor its controller
  already declares that status, and applied to a controller it does so for every action. An action therefore declares only the statuses its own body produces and OpenAPI
  still documents both precondition answers; an action that states them by hand, as the generic PUT
  still does (`CrudEntityControllerBase.cs`), is left as it is.
- **The conditional-write helpers are the standard action body.** `ApiControllerBase` carries the
  body a conditional action would otherwise hand-write: read the decoded token, build the command,
  dispatch it, map a failure. `HandleConditionalCommandWithResponseAsync`
  (`ApiControllerBase.cs`) reads the token through `RequiredToken`, answers a failure
  through `HandleFailure` and a success with 200, the value and the value's weak `ETag`, so a client can condition its next write without re-reading.
  `HandleConditionalCommandAsync` is the form for a command whose value
  is discarded and answers 204 with no `ETag`. Both await an optional success
  follow-up before answering, and both throw before the handler runs when
  the action carries no `[SupportsIfMatch]`, because no token was decoded.
  A stale token still surfaces as a `DbUpdateConcurrencyException` or a 409 result, which the
  filter turns into 412 exactly as it does for a hand-written body. ADC runs most of its
  conditional actions through them, the Activities update action among them
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Activities/ActivitiesController.cs`,
  `UpdateAsync`).
- **Three status codes, one problem-details shape.**
  - **A request that states no precondition is `428 Precondition Required`** and the action never
    runs (`SupportsIfMatchAttribute.cs`). A blank header and `*` are both no precondition:
    the wildcard names no particular version, so honouring it would be a last-write-wins write
    wearing a conditional request's clothes.
  - **A malformed tag is `400 Bad Request`**: a precondition the server cannot read is a
    client error, and running the write would ignore a precondition the caller did state.
  - **A stale token is `412 Precondition Failed`**, produced after the action by
    `RewriteConflictToPreconditionFailed`. A `DbUpdateConcurrencyException` is answered in
    the filter rather than left to the global handler, and an already-produced 409
    result has its status and its `ProblemDetails.Status` rewritten in place with the body otherwise
    untouched. Because the filter marks that exception handled, the global handler
    never sees it, so the filter counts the conflict itself through `ConcurrencyConflictMetrics`, the same counter the global handler increments for an unconditioned
    `DbUpdateConcurrencyException` (`DbUpdateExceptionHandler.cs`).

  All three are RFC 9457 problem details built by one helper through the registered
  `ProblemDetailsFactory`, so they carry the same `traceId`/`requestId` diagnostics as every other
  problem response on the surface, and each carries the standard `errors` extension with a stable
  code: `Concurrency.PreconditionRequired`, `Concurrency.MalformedIfMatch`,
  `Concurrency.PreconditionFailed`.
- **`SetOriginalRowVersion` is the persistence extension point.**
  `IWriteRepository.SetOriginalRowVersion(TEntity, byte[])`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs`)
  applies the caller's token as the tracked entity's **original** `RowVersion`; the `EFRepository`
  implementation writes it to `Entry(entity).Property(nameof(RowVersion)).OriginalValue`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFRepository.cs`).
  The shared write workflow calls it right after loading the aggregate and before the mutation runs
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs`), so
  EF compares the client's token against the row's current value inside the UPDATE statement,
  atomically, with no read-then-check race.
- **Child entities are reached by the `IRowVersioned` overload.** The first overload is typed to the
  repository's aggregate root (`TEntity`), so a child edit (a `ProductVariant` under a `Product`)
  cannot receive a token through it. A second overload,
  `SetOriginalRowVersion(IRowVersioned childEntity, byte[] rowVersion)` (`IRepository.cs`, implemented at `EFRepository.cs`), accepts any tracked auditable entity instead. Stamping a
  child is the handler's own step, taken when the caller supplied that child's token: a handler that
  has only the root's token changes children under the root's precondition alone, as MMCA.Store's
  product-wide discount does
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/UseCases/SetProductDiscount/SetProductDiscountHandler.cs`). Both
  overloads reject a null token (`EFRepository.cs`): there is no value that means "skip
  the check".
- **A further row's token travels in the body.** One `If-Match` header names one version, so a write
  that is conditional on another row carries that row's token as a required request property.
  MMCA.Store has both shapes:
  - **A child beside its root.** The four variant edits (SKU, price, set discount, clear discount) in
    `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ProductVariantsController.cs`
    carry `[SupportsIfMatch]` for the `Product` root, and their requests carry a `VariantRowVersion`
    (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/Requests/ProductVariantChangePriceRequest.cs`
    and its three siblings) that the handler stamps through the `IRowVersioned` overload
    (`ChangeVariantPriceHandler.cs`). A stale root token answers 412, and so does a stale variant token
    whenever the save updates that variant.
  - **A batch with no root.** `InventoryItemsController.BulkSetInventoryAsync`
    (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/InventoryItemsController.cs`)
    carries no `[SupportsIfMatch]`. Each entry of `BulkSetInventoryRequest` has its own `RowVersion`,
    and `BulkSetInventoryHandler` stamps and touches every row, so an unchanged quantity is still
    checked. A missing token is 400, and one stale entry fails the whole batch with 409: no
    `If-Match` was stated, so 412 does not apply.
- **A fitness function keeps `IConcurrencyAware` off update requests.**
  `ArchitectureRules.UpdateRequestsAreNotConcurrencyAware`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Governance.cs`)
  scans every module Shared, Application and API assembly (`UpdateRequestScanAssemblies`; a module may declare an update request in any of them, including as a record nested in a
  controller) for types whose simple name ends in `UpdateRequest` and flags
  any that **does** implement `IConcurrencyAware`, because a token in the body would give the same
  check a second, competing source. It reads the interface only: a plain `byte[]` property, such as
  the further-row tokens above, is not inspected. `ConcurrencyConventionTestsBase` exposes it as a single `[Fact]`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/ConcurrencyConventionTestsBase.cs`),
  and all three consumers subclass it
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Domain/ConcurrencyConventionTests.cs`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Domain/ConcurrencyConventionTests.cs`, `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`, where
  `TicketUpdateRequest` is the request it inspects), each supplying its own `IArchitectureMap`. A
  module with no mutable aggregate is legitimately vacuous. MMCA.Common subclasses it as well
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/ConcurrencyConventionTests.cs`, over `CommonArchitectureMap`), but that inherited run checks nothing: the rule keeps only
  layers with a non-empty module (`ArchitectureRules.Governance.cs`), and `CommonArchitectureMap`
  declares only framework layers
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/CommonArchitectureMap.cs`). A
  framework `*UpdateRequest` carrying a body token would not fail it. The same test class keeps the
  rule itself honest with fixture facts: a body-token request registered under a module Shared,
  Application or API layer is flagged, and under a framework layer it is not scanned
  (`ConcurrencyConventionTests.cs`).
- **The UI speaks the same format.** `ConcurrencyETag` lives in `MMCA.Common.Shared.Http` rather than
  in the API package precisely so both ends of the exchange can use it: the API reads an `If-Match`
  value with it and the UI writes one. `EntityServiceBase.UpdateAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs`) passes
  `ConcurrencyTagOf(entity)` as the write's `If-Match`, and the request client
  (`CreateRequestClientAsync`, `AuthenticatedServiceBase.cs`) sets the header, so a Blazor page conditions its writes with no per-page code.
- **Every auditable table carries the column.** The token exists in the database or it does not
  exist at all: each database's migrations add the `RowVersion` column to every table mapped from an
  auditable entity, typed `rowversion` in SQL Server, alongside the audit columns of the same base
  (`MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Catalog/Migrations/20260621192800_InitialCreate.cs`, `MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Conference/Migrations/20260606053146_InitialCreate.cs`).
  Framework tables such as `InboxMessages` and `OutboxMessages` carry none (Store).

## Rationale
- **Database-managed token over a hand-maintained version field.** A SQL Server `rowversion`
  auto-increments on the server on every write; no domain code sets or reads it (the setter is
  private, populated by EF). The token stays invisible to the aggregate's behavior, so concurrency is
  a persistence concern, not a domain one.
- **Round-trip over a server-side reload.** Reloading and re-saving on the server hides the collision
  (both writes succeed against the freshest row). Forcing the client to echo the version it last read
  is what makes a competing edit a real conflict instead of a silent overwrite.
- **One extension point over a per-handler compare.** `SetOriginalRowVersion` plus EF's `WHERE`-clause
  check does the comparison in the database, atomically with the UPDATE. A hand-rolled "read the
  current token, compare, then save" would reintroduce the exact race it is meant to close.
- **The header is the one transport for the addressed resource's precondition.** HTTP already defines `ETag` and `If-Match` for precisely this
  exchange, so a generic REST client participates without knowing a framework DTO, and the
  addressed resource's precondition stays out of the write contract. A token for that same resource in
  the request body would be a second, competing source for the same check: two places to populate, a precedence rule to define, and a
  silent divergence whenever a caller fills one and not the other. One carrier means one answer. A
  further row's token in the body does not compete, because it is the only source for its own row.
- **Required rather than optional.** A conditional write whose precondition is missing is refused,
  not quietly downgraded to last-write-wins. A token the caller may omit makes the guarantee a
  property of the caller rather than of the endpoint: the type says the field is there, and whether
  the row is actually protected depends on whether someone remembered to fill it.
- **412 rather than 409.** RFC 9110 reserves 412 for a precondition the client stated in a
  conditional request header, which is exactly what `If-Match` is. 409 stays the answer for a
  conflict the client did not condition through `If-Match`, including a stale body token in a batch
  write that states no `If-Match`. `DbUpdateExceptionHandler` produces it for any
  `DbUpdateException` the filter did not answer
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs`, with
  a generic detail message so the schema is not leaked; the exception is logged rather than
  returned, at Warning for an expected conflict and at Error otherwise). Answering 409 for a failed precondition would make `If-Match` a decorative alias for an
  ordinary state conflict.
- **Invariant over discipline (ADR-015).** The `*UpdateRequest` naming convention is checked
  mechanically in all three consumers (ADC, Store, Helpdesk) over their module Shared, Application
  and API assemblies, so a newly added mutable request cannot reintroduce a body token by
  an author simply reaching for the interface. This is the same posture the framework prefers
  elsewhere.

## Trade-offs
- **The rewrite keys on the conflict outcome, not on its cause.** The filter turns any 409 result
  the action returns under an `If-Match` request into a 412 (`SupportsIfMatchAttribute.cs`),
  including a non-concurrency conflict a handler reports through the `Result` channel. A thrown
  `DbUpdateException` other than `DbUpdateConcurrencyException` is not touched: it leaves
  the filter unhandled and the global `DbUpdateExceptionHandler`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`) still answers 409
  (`DbUpdateExceptionHandler.cs`). The response keeps its original problem details
  and error codes, so the cause is still readable in the body, but one class of conflict wears a
  status code naming a precondition the client did not actually violate. The alternative, a dedicated
  concurrency error code threaded through the `Result` channel, was not worth a parallel failure path.
- **The attribute takes no constructor dependencies.** Being its own filter rather than a
  `ServiceFilterAttribute` means nothing is injected and the attribute exposes no options, so a
  dependency arrives by one of three routes: a rewrite to `ServiceFilterAttribute`, a lookup from
  `HttpContext.RequestServices`, or a static dependency. The problem helper already uses the
  lookup: it resolves `ProblemDetailsFactory` and `IErrorLocalizer` from the request's services
  (`SupportsIfMatchAttribute.cs`), so a host-registered factory or localizer does
  shape the 428, 400 and 412 bodies. The conflict metric took the static route: the filter calls
  `ConcurrencyConflictMetrics.RecordConflict`, an internal static class over a
  process-wide `Meter`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Concurrency/ConcurrencyConflictMetrics.cs`, `RecordConflict`), which no host can replace or reconfigure.
- **An absent `ETag` carries no signal.** A DTO without a `RowVersion` property produces no header at
  all, so a client cannot distinguish "this resource has no concurrency control" from "this
  deployment does not emit one". The no-op is the correct behavior and it says nothing.
- **Nothing here decides conditional GET.** The `ETag` exists to be echoed back on the next write:
  there is no `If-None-Match` handling and no 304 path, and the read-side caching answer remains
  [ADR-040](040-authenticated-output-caching-for-public-reads.md)'s output cache. An `ETag` on a
  response does invite a client to try, and the attempt is simply ignored.
- **Opt-in per action.** `[SupportsIfMatch]` has to be applied, and no framework fitness rule requires
  it, so a conditional write exists exactly where someone annotated one. The inverse rule
  covers what an update request must **not** carry, not which actions are guarded. A consumer can
  close the gap itself: ADC's
  `ConditionalWriteConventionTests.EveryPut_AcceptsTheConcurrencyTokenFromIfMatch_UnlessAllowListed`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.API.Tests/Conventions/ConditionalWriteConventionTests.cs`)
  fails a PUT declared in its Conference API without the attribute unless an allow-list gives the
  reason. It covers that one module and PUTs only.
- **Enforcement is bound to a naming convention and an interface.** The rule keys on the
  `UpdateRequest` suffix and on `IConcurrencyAware`. A mutable request that does not follow that
  suffix, or that declares a token without the interface, is outside its scope.
- **Cross-engine asymmetry.** SQL Server gets a server-generated `rowversion`; SQLite and other
  relational providers get an application-managed `IsConcurrencyToken` over the same `byte[]`, and
  on PostgreSQL and SQLite (the engines declaring `RowVersionStrategy.ClientStamped`)
  `AuditSaveChangesInterceptor` writes a fresh random value (`Guid.NewGuid().ToByteArray()`) on
  every insert and every update
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/AuditSaveChangesInterceptor.cs`,
  where `StampAuditFields` reads the capability and `StampRowVersion` writes the value); the
  update re-stamp is what lets the next stale writer's `WHERE` clause miss. A set-based
  `ExecuteUpdateAsync` bypasses that interceptor, so `EFRepository` re-stamps there itself: on a
  `ClientStamped` engine, when the caller did not assign `RowVersion` and the entity maps one, it adds
  a fresh `Guid.NewGuid().ToByteArray()` assignment to the same statement
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFRepository.cs`, `StampRowVersion`).
  Cosmos gets no framework concurrency token at all: `CosmosDbContext.OnModelCreating`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/CosmosDbContext.cs`)
  calls neither the base nor `ConfigureConcurrencyTokens`, and no ETag concurrency is configured
  anywhere in the framework, so `[SupportsIfMatch]` over a Cosmos-mapped entity stamps an original
  value on a property EF does not compare.
- **Adoption is a schema step per database.** Every auditable table needs the `RowVersion` column for the token
  to exist there, so a new database, or a table introduced outside the migrations that carry it, has
  no version to condition on.

## Revision (2026-09-07)
Two additions from the 2026-09-07 security review.

1. **`If-Match` is enforced even when the root row is otherwise unchanged** (SEC-Common-77).
   `IWriteRepository.TouchConcurrencyToken`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs`)
   is a default no-op on the interface, implemented by `EFRepository`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFRepository.cs`),
   and called by `MutateEntityHandlerBase` under a conditional write
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs`).
   It marks an otherwise-`Unchanged` aggregate root as modified, so the save always emits a root
   UPDATE carrying the caller's token. Without it, a mutation that touched only child rows produced
   no root UPDATE, EF Core had nothing to compare the `RowVersion` against, and a stale precondition
   was silently accepted: the caller got 200 while overwriting a concurrent edit it had never seen.
   With it, the same request answers 412.
2. **A conflict detector, so the Application layer does not catch provider exceptions.**
   `IConcurrencyConflictDetector`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IConcurrencyConflictDetector.cs`)
   and `EfCoreConcurrencyConflictDetector`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/EfCoreConcurrencyConflictDetector.cs`)
   sit beside `IUniqueConstraintViolationDetector` and are registered by `AddInfrastructure` with
   `TryAdd`. A handler that claims work by writing a row can now recognise losing that claim without
   referencing `DbUpdateConcurrencyException` from the Application layer, which the layer rules
   forbid. ADC's Sessionize refresh throttle is the first consumer: it turns a lost claim race into
   the same throttled answer a within-cooldown request gets
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/RefreshFromSessionize/RefreshFromSessionizeHandler.cs`).

## Revision (2026-10-01)
No decision changed; three current-state statements were corrected. (1) Only tables mapped from an auditable
entity carry `RowVersion`; the framework's inbox and outbox tables do not
(`MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Catalog/Migrations/20260621192800_InitialCreate.cs`).
(2) The 409-to-412 rewrite applies to a 409 result returned by the action
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Concurrency/SupportsIfMatchAttribute.cs`); a thrown
unique-constraint or foreign-key `DbUpdateException` is not caught by the filter (catches only
`DbUpdateConcurrencyException`) and stays a 409 from `DbUpdateExceptionHandler`, which matches the Rationale.
(3) PostgreSQL and SQLite tokens are re-stamped on update as well as insert
(`AuditSaveChangesInterceptor.cs`), and Cosmos receives no concurrency token, ETag-based or otherwise
(`CosmosDbContext.cs`).

## Revision (2026-10-06)
No decision changed.

- The concurrency-token mapping is selected by the engine's declared capability, not by a provider
  check: `ConfigureConcurrencyTokens` maps `IsRowVersion` when
  `Engine.Capabilities.RowVersion == RowVersionStrategy.StoreGenerated`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs`),
  which only the SQL Server engine declares, and `AuditSaveChangesInterceptor` re-stamps only when
  the engine declares `RowVersionStrategy.ClientStamped`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/AuditSaveChangesInterceptor.cs`),
  which PostgreSQL and SQLite declare. Decision and Trade-offs now say so.
- The code references in this ADR were re-checked against the source. `TouchConcurrencyToken` is now in
  `IRepository.cs`, `EFRepository.cs` and `MutateEntityHandlerBase.cs` (inside `if (conditionalWrite)`); ADC's
  lost-claim handling in `RefreshFromSessionizeHandler.cs` is the `IsConcurrencyConflict` catch returning the
  throttled answer; the interceptor in `AuditSaveChangesInterceptor.cs` re-stamps on insert and on update.
- Anchors in Decision and Trade-offs (`ApplicationDbContext.cs`, `EntityControllerBase.cs`,
  `EFRepository.cs`, `MutateEntityHandlerBase.cs`, `EntityServiceBase.cs`,
  `AuditSaveChangesInterceptor.cs`) were re-verified against current source and refreshed.

## Revision (2026-10-07)
Re-verified against current source. No decision changed: the token mapping, the header-only transport, the
three status codes, the original-value stamp and the Cosmos gap all hold as written. One adoption statement
was incomplete.

1. **The convention test has three consumers, and the framework's own run is vacuous.** Besides
   ADC and Store, MMCA.Helpdesk subclasses `ConcurrencyConventionTestsBase` over
   `TicketUpdateRequest`
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`).
   MMCA.Common's own architecture tests subclass it too
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/ConcurrencyConventionTests.cs`, over `CommonArchitectureMap`), but the rule reads only module Application assemblies
   (`ArchitectureMapBase.cs`) and that map declares none (`CommonArchitectureMap.cs`), so
   the run passes over an empty set. Decision and Rationale now say so.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. No decision changed: the token mapping, the header-only transport, the
three status codes, the original-value stamp and the Cosmos gap all hold as written. One statement about the
client-stamped re-stamp was incomplete.

1. **The set-based update path re-stamps the token too.** `EFRepository.ExecuteUpdateAsync` bypasses
   `AuditSaveChangesInterceptor`, so on a `RowVersionStrategy.ClientStamped` engine it adds a fresh
   `RowVersion` assignment to the statement unless the caller set one or the entity maps none
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFRepository.cs`, `StampRowVersion`). Without it a client still holding the pre-update token would
   pass its `If-Match` check. Trade-offs now say so.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. No decision changed: the token mapping, the header-only transport, the
three status codes, the original-value stamp, the set-based re-stamp and the Cosmos gap all hold as written.
One trade-off described as a future possibility has already happened.

1. **Conflicts are counted, and the count reached the filter through a static dependency.** Both
   places where an HTTP request turns a `DbUpdateConcurrencyException` into a response record it
   on the
   `persistence.concurrency.conflict` counter: the filter before rewriting to 412
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Concurrency/SupportsIfMatchAttribute.cs`)
   and the global handler before answering 409, for the concurrency kind only
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs`).
   `ConcurrencyConflictMetrics` is an internal static class
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Concurrency/ConcurrencyConflictMetrics.cs`, `RecordConflict`), so the constructor-dependency trade-off now records that the metric
   took the static route while the problem helper resolves its services from the request. A
   handler that catches a concurrency conflict itself (through `IConcurrencyConflictDetector` or
   directly) does not record it, so the counter measures conflicts answered over HTTP, not every
   conflict. Decision and Trade-offs now say so.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. No decision changed: the token mapping, the header-only transport, the
three status codes, the original-value stamp, the set-based re-stamp, the conditional-write helpers and the
Cosmos gap all hold as written.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-01)
Re-verified against current ADC source. The token mapping, the header-only transport and the status
codes are unchanged. ADC's room and category-item PUTs became conditional, which gives the
`IRowVersioned` overload its child-entity shape in a consumer.

1. **A child PUT carries the child's own token.** The room and category-item updates carry
   `[SupportsIfMatch]`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/RoomsController.cs`, `.../Controllers/Categories/CategoryItemsController.cs`) and hand the decoded token to the command
   as its `RowVersion` (`CategoryItemsController.cs`). The handler stamps the token on the tracked
   child through `SetOriginalRowVersion(IRowVersioned, byte[])`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/UpdateRoom/UpdateRoomHandler.cs`; `.../Categories/UseCases/UpdateCategoryItem/UpdateCategoryItemHandler.cs`), so the child's UPDATE
   carries the caller's token and a stale one fails with 412. The room handler reports no root token
   (`UpdateRoomHandler.cs`), so the aggregate root, the `Event`, is not conditioned by the write:
   the `If-Match` value is the room's version, not the event's.
2. **The DTOs carry the version.** `RoomDTO` and `CategoryItemDTO` implement `IConcurrencyAware` with a
   `RowVersion`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Rooms/RoomDTO.cs`; `.../Categories/CategoryItemDTO.cs`), which is what a client reads the version from to send
   it back as `If-Match`.
3. **ADC makes a conditional PUT the default by test.** The framework still requires nothing (the
   Trade-offs bullet "Opt-in per action" holds for the framework), but ADC's
   `ConditionalWriteConventionTests.EveryPut_AcceptsTheConcurrencyTokenFromIfMatch_UnlessAllowListed`
   (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.API.Tests/Conventions/ConditionalWriteConventionTests.cs`)
   discovers every PUT the Conference API declares and fails one without `[SupportsIfMatch]` unless the
   allow-list names it with a reason. Three entries stand: the two whole-value answer replaces
   (`EventQuestionAnswersController.UpdateAsync`, `SessionQuestionAnswersController.UpdateAsync`) and
   `SpeakerLinksController.LinkUserAsync`. `TheAllowList_NamesOnlyExistingUnconditionalPuts`
   fails a stale entry.

## Revision (2026-12-06)
Re-verified against current source. No decision changed: the token mapping, the header-only transport, the
three status codes, the original-value stamp, the set-based re-stamp, the conditional-write helpers and the
Cosmos gap all hold as written. The convention rule's scan scope had widened and one logging statement was
imprecise.

1. **The convention rule scans module Shared, Application and API assemblies.**
   `ArchitectureRules.UpdateRequestsAreNotConcurrencyAware`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Governance.cs`)
   reads `UpdateRequestScanAssemblies`, which keeps every layer with a non-empty module
   whose layer is Shared, Application or Api, so an update request nested in a controller is
   judged too. MMCA.Common's own inherited run stays vacuous (`CommonArchitectureMap.cs`
   declares framework layers only), and the same test class now carries fixture facts proving the
   rule flags a body-token request under each scanned module layer and skips a framework layer
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/ConcurrencyConventionTests.cs`).
   Decision and Rationale now say so.
2. **The global handler logs at two levels.** `DbUpdateExceptionHandler` logs an expected conflict
   at Warning and any other `DbUpdateException` at Error
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs`)
   before answering 409. The Rationale now says so.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. No decision changed: the token mapping, its capability key and the Cosmos
gap all hold as written. `ApplicationDbContext` is now a partial class split across several files, so the
concurrency-token code moved out of `ApplicationDbContext.cs`.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. No decision changed: the token mapping, the header-only
transport, the three status codes, the original-value stamp and the Cosmos gap all hold as written.


1. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The token mapping, the `If-Match` exchange and its three status
codes, the original-value stamp and the Cosmos gap are unchanged. The ADR described the header as the
only carrier of any token, which does not match MMCA.Store's four variant edits and its batch
inventory write.

1. **A further row's token travels in the body.** MMCA.Store's four variant requests carry a required
   `VariantRowVersion` beside the `If-Match` that conditions the `Product` root
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/Requests/ProductVariantChangePriceRequest.cs`
   and its siblings). A write that changes child rows without their tokens, such as the product-wide
   discount (`SetProductDiscountHandler`), stays conditional on the root alone. Decision and
   Rationale now say so.
2. **A batch write is conditional without `[SupportsIfMatch]`.** `BulkSetInventoryAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/InventoryItemsController.cs`)
   takes one token per entry and answers a stale one with 409 rather than 412. Decision now says so.
3. **The body-token rule reads an interface.** `UpdateRequestsAreNotConcurrencyAware`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Governance.cs`)
   flags only `*UpdateRequest` types that implement `IConcurrencyAware`, so it does not inspect the
   tokens of items 1 and 2. Decision and Trade-offs now say so.
4. **The opt-in trade-off is scoped to the framework.** It now names the ADC Conference test that
   requires the attribute on PUTs, recorded in the 2026-12-01 revision.
5. **`TouchConcurrencyToken` is a required member.** `IWriteRepository` declares it with no default
   body
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs`),
   so an implementation that omits it does not compile. The default no-op described in the 2026-09-07
   revision no longer exists.

## Related
ADR-017 (HTTP request idempotency, which dedups retries of the **same** request, the mirror-image
concern to two **distinct** edits racing here, and whose declared-intent gate sits at this same
edge), ADR-021 (consumer-side inbox, which dedups broker redeliveries of the **same** event,
likewise distinct from concurrency), ADR-006 (the one-shared-context-per-engine model over which the
`RowVersion` token is configured uniformly), ADR-015 (the fitness-function-over-discipline
enforcement this reuses), ADR-005 (soft-delete and audit fields live on the same
`AuditableBaseEntity` base that carries `RowVersion`),
[ADR-034](034-generic-entity-query-layer.md) (the generic entity controller whose `GetByIdAsync`
emits the `ETag`, and whose `fields=` shaping the emitter has to see through),
[ADR-099](099-generic-write-side-entity-commands.md) (the generic PUT that carries
`[SupportsIfMatch]` and hands the decoded token to `UpdateEntityCommand`),
[ADR-013](013-result-pattern.md) (the ProblemDetails edge the 428, the 400 and the 412 all speak),
[ADR-152](152-running-work-again-after-a-lost-save.md) (running work again after a conflict, which is never right for a
write that carries an `If-Match` token).
