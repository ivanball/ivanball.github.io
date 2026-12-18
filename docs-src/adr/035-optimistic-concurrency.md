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
Revised 2026-12-06: the update-request convention rule is recorded as scanning module Shared, Application and API assemblies (with fixture facts in MMCA.Common proving it bites), the global handler's Warning/Error log split is recorded, and stale anchors were refreshed.
Revised 2026-12-08: anchors refreshed after `ApplicationDbContext` was split into partial files (`ConfigureConcurrencyTokens` now lives in `ApplicationDbContext.QueryFilters.cs`); no decision changed.
Revised 2026-12-18: anchors refreshed after the MMCA.Common v1.342.0 and v1.343.0 releases; no decision changed.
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
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs:55`), so every
  aggregate root and child entity inherits it, and the base implements `IRowVersioned` (`:13`,
  declared in `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IRowVersioned.cs`) so a child
  row can be reached without a second generic parameter. EF configures the property on **every**
  non-owned `IAuditableEntity` in `ConfigureConcurrencyTokens`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs:142`,
  called from `OnModelCreating` at `ApplicationDbContext.Model.cs:167`). The mapping keys on the
  engine's declared capability
  (`Engine.Capabilities.RowVersion == RowVersionStrategy.StoreGenerated`, `:145`) rather than on the
  provider: SQL Server, the one engine declaring `StoreGenerated`, maps it to a server-generated
  `rowversion` (`IsRowVersion`, `:155`), and the other relational engines map it as a plain
  application-managed token (`IsConcurrencyToken`, `:159`). EF then includes the token in every change-tracked (`SaveChanges`)
  UPDATE/DELETE `WHERE` clause and raises `DbUpdateConcurrencyException` when it matches no row. The
  set-based `ExecuteUpdateAsync` path is the exception: its `WHERE` is only the caller's predicate and
  a non-match returns `0` rather than throwing
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs:491`;
  see Trade-offs).
- **A read carries the token; a write does not.** `IConcurrencyAware`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/DTOs/IConcurrencyAware.cs:15`) declares a
  **non-nullable** `byte[] RowVersion` (`:19`) and is implemented by read DTOs, so a row served to a
  client can be rendered with its version. An update request implements nothing of the kind: the
  precondition travels in the header alone (`:9-14`).
- **The read emits a weak `ETag`.** `EntityControllerBase.GetByIdAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs:376`) calls
  `SetConcurrencyETag(result.Value)` (`:397`). The helper lives on `ApiControllerBase`, the base of
  the entity and use-case controllers
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/ApiControllerBase.cs:136`; the OAuth and
  service-info bases derive `ControllerBase` directly, `OAuthControllerBase.cs:56`,
  `ServiceInfoControllerBase.cs:30`), and
  renders the served row's token as `W/"<base64>"` (formatted by `ConcurrencyETag.Format`,
  `MMCA.Common/Source/Core/MMCA.Common.Shared/Http/ConcurrencyETag.cs:40`, and written to the
  response at `ApiControllerBase.cs:144`). Weak is the honest
  strength: the tag identifies the row's version, not a byte-exact representation, and the same row
  legitimately serializes differently under a `fields=` projection. Those shaped responses are seen
  through rather than skipped: `ReadRowVersion` (`:250`) reads the `rowVersion` (else `RowVersion`)
  entry when the payload is a projection dictionary (`:252-256`) and the typed `RowVersion` property
  otherwise (`:259-260`). The property is resolved once per runtime type (`:26-30`), and a row with
  no token, or an empty one, gets no header (`:138-142`). It is `protected` so a hand-written read
  action, or a conditional write answering with the refreshed value, can emit the same header
  instead of re-implementing the format (`:129-134`), which is where the two would drift and a
  precondition would quietly stop working.
- **`[SupportsIfMatch]` decodes the header, and nothing else carries the token.**
  `SupportsIfMatchAttribute`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Concurrency/SupportsIfMatchAttribute.cs:58`) is a
  sealed `Attribute` implementing `IAsyncActionFilter` directly, so unlike `[Idempotent]` (a
  `ServiceFilterAttribute` resolving from DI, ADR-017) it is self-contained and needs no registration
  by a host. Before the action runs it parses `If-Match` with `ConcurrencyETag.TryParse`
  (`ConcurrencyETag.cs:62`) and places the decoded bytes in `HttpContext.Items` under `TokenItemKey`
  (`:66`, written at `:171`). The action reads them back through
  `SupportsIfMatchAttribute.RequiredToken(HttpContext)` (`:81`) and passes the token to its command,
  as the generic PUT does
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/CrudEntityControllerBase.cs:91` for
  the attribute, `:104` for the read). No bound argument is written to, so no request model has to
  loosen its immutability to receive a token.
- **The attribute owns its response metadata.** It is also an action and controller model
  convention (`SupportsIfMatchAttribute.cs:58`): at startup it appends a `ProblemDetails`-typed 412
  and 428 to the action's response types, each only when neither the action nor its controller
  already declares that status (`:96-110`), and applied to a controller it does so for every action
  (`:117-125`). An action therefore declares only the statuses its own body produces and OpenAPI
  still documents both precondition answers; an action that states them by hand, as the generic PUT
  still does (`CrudEntityControllerBase.cs:96-97`), is left as it is.
- **The conditional-write helpers are the standard action body.** `ApiControllerBase` carries the
  body a conditional action would otherwise hand-write: read the decoded token, build the command,
  dispatch it, map a failure. `HandleConditionalCommandWithResponseAsync`
  (`ApiControllerBase.cs:195`) reads the token through `RequiredToken` (`:204`), answers a failure
  through `HandleFailure` and a success with 200, the value and the value's weak `ETag`
  (`:233-241`), so a client can condition its next write without re-reading.
  `HandleConditionalCommandAsync` (`:164`, token at `:174`) is the form for a command whose value
  is discarded and answers 204 with no `ETag` (`:216-223`). Both await an optional success
  follow-up before answering (`:220-221`, `:237-238`), and both throw before the handler runs when
  the action carries no `[SupportsIfMatch]`, because no token was decoded (`:162-163`, `:193-194`).
  A stale token still surfaces as a `DbUpdateConcurrencyException` or a 409 result, which the
  filter turns into 412 exactly as it does for a hand-written body. ADC runs most of its
  conditional actions through them, the Activities update action among them
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Activities/ActivitiesController.cs:168`
  for the attribute, `:174` for the helper).
- **Three status codes, one problem-details shape.**
  - **A request that states no precondition is `428 Precondition Required`** and the action never
    runs (`SupportsIfMatchAttribute.cs:158-162`). A blank header and `*` are both no precondition:
    the wildcard names no particular version, so honouring it would be a last-write-wins write
    wearing a conditional request's clothes.
  - **A malformed tag is `400 Bad Request`** (`:165-168`): a precondition the server cannot read is a
    client error, and running the write would ignore a precondition the caller did state.
  - **A stale token is `412 Precondition Failed`**, produced after the action by
    `RewriteConflictToPreconditionFailed` (`:179`). A `DbUpdateConcurrencyException` is answered in
    the filter rather than left to the global handler (`:181-190`), and an already-produced 409
    result has its status and its `ProblemDetails.Status` rewritten in place with the body otherwise
    untouched (`:192-205`). Because the filter marks that exception handled, the global handler
    never sees it, so the filter counts the conflict itself through `ConcurrencyConflictMetrics`
    (`:186`), the same counter the global handler increments for an unconditioned
    `DbUpdateConcurrencyException` (`DbUpdateExceptionHandler.cs:56`).

  All three are RFC 9457 problem details built by one helper (`:255`) through the registered
  `ProblemDetailsFactory`, so they carry the same `traceId`/`requestId` diagnostics as every other
  problem response on the surface, and each carries the standard `errors` extension with a stable
  code: `Concurrency.PreconditionRequired` (`:220`), `Concurrency.MalformedIfMatch` (`:232`),
  `Concurrency.PreconditionFailed` (`:244`).
- **`SetOriginalRowVersion` is the persistence extension point.**
  `IWriteRepository.SetOriginalRowVersion(TEntity, byte[])`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs:412`)
  applies the caller's token as the tracked entity's **original** `RowVersion`; the `EFRepository`
  implementation writes it to `Entry(entity).Property(nameof(RowVersion)).OriginalValue`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFRepository.cs:55-57`).
  The shared write workflow calls it right after loading the aggregate and before the mutation runs
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs:308`), so
  EF compares the client's token against the row's current value inside the UPDATE statement,
  atomically, with no read-then-check race.
- **Child entities are reached by the `IRowVersioned` overload.** The first overload is typed to the
  repository's aggregate root (`TEntity`), so a child edit (a `ProductVariant` under a `Product`)
  cannot receive a token through it. A second overload,
  `SetOriginalRowVersion(IRowVersioned childEntity, byte[] rowVersion)` (`IRepository.cs:423`,
  implemented at `EFRepository.cs:61`), accepts any tracked auditable entity instead, and an update
  handler that mutates children through the aggregate's repository stamps each child itself. Both
  overloads reject a null token (`EFRepository.cs:53`, `:64`): there is no value that means "skip
  the check".
- **A fitness function keeps the token out of the body.**
  `ArchitectureRules.UpdateRequestsAreNotConcurrencyAware`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Governance.cs:30`)
  scans every module Shared, Application and API assembly (`UpdateRequestScanAssemblies`, `:76-80`;
  a module may declare an update request in any of them, including as a record nested in a
  controller) for types whose simple name ends in `UpdateRequest` and flags
  any that **does** implement `IConcurrencyAware`, because a token in the body would give the same
  check a second, competing source. `ConcurrencyConventionTestsBase` exposes it as a single `[Fact]`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/ConcurrencyConventionTestsBase.cs:15`),
  and all three consumers subclass it
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Domain/ConcurrencyConventionTests.cs:3`,
  `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Domain/ConcurrencyConventionTests.cs:3`,
  `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:56`, where
  `TicketUpdateRequest` is the request it inspects), each supplying its own `IArchitectureMap`. A
  module with no mutable aggregate is legitimately vacuous. MMCA.Common subclasses it as well
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/ConcurrencyConventionTests.cs:16`,
  over `CommonArchitectureMap`, `:18`), but that inherited run checks nothing: the rule keeps only
  layers with a non-empty module (`ArchitectureRules.Governance.cs:78`), and `CommonArchitectureMap`
  declares only framework layers
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/CommonArchitectureMap.cs:21-27`). A
  framework `*UpdateRequest` carrying a body token would not fail it. The same test class keeps the
  rule itself honest with fixture facts: a body-token request registered under a module Shared,
  Application or API layer is flagged, and under a framework layer it is not scanned
  (`ConcurrencyConventionTests.cs:20-41`).
- **The UI speaks the same format.** `ConcurrencyETag` lives in `MMCA.Common.Shared.Http` rather than
  in the API package precisely so both ends of the exchange can use it: the API reads an `If-Match`
  value with it and the UI writes one. `EntityServiceBase.UpdateAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs:191`) passes
  `ConcurrencyTagOf(entity)` (`:215`) as the write's `If-Match` (`:205`), and the request client
  (`CreateRequestClientAsync`, `AuthenticatedServiceBase.cs:232`) sets the header (`:253`), so a Blazor page conditions its writes with no per-page code.
- **Every auditable table carries the column.** The token exists in the database or it does not
  exist at all: each database's migrations add the `RowVersion` column to every table mapped from an
  auditable entity, typed `rowversion` in SQL Server, alongside the audit columns of the same base
  (`MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Catalog/Migrations/20260621192800_InitialCreate.cs:34`,
  `MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Conference/Migrations/20260606053146_InitialCreate.cs`).
  Framework tables such as `InboxMessages` and `OutboxMessages` carry none (Store `:48`, `:63`).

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
- **The header is the one transport.** HTTP already defines `ETag` and `If-Match` for precisely this
  exchange, so a generic REST client participates without knowing a framework DTO, and the
  precondition stays out of the write contract. A token in the request body would be a second,
  competing source for the same check: two places to populate, a precedence rule to define, and a
  silent divergence whenever a caller fills one and not the other. One carrier means one answer.
- **Required rather than optional.** A conditional write whose precondition is missing is refused,
  not quietly downgraded to last-write-wins. A token the caller may omit makes the guarantee a
  property of the caller rather than of the endpoint: the type says the field is there, and whether
  the row is actually protected depends on whether someone remembered to fill it.
- **412 rather than 409.** RFC 9110 reserves 412 for a precondition the client stated in a
  conditional request header, which is exactly what `If-Match` is. 409 stays the answer for a
  conflict the client did not condition on, which `DbUpdateExceptionHandler` still produces for any
  other `DbUpdateException`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs:59`, with
  a generic detail message so the schema is not leaked; the exception is logged rather than
  returned, at Warning for an expected conflict (`:43-46`) and at Error otherwise (`:47-50`)). Answering 409 for a failed precondition would make `If-Match` a decorative alias for an
  ordinary state conflict.
- **Invariant over discipline (ADR-015).** The `*UpdateRequest` naming convention is checked
  mechanically in all three consumers (ADC, Store, Helpdesk) over their module Shared, Application
  and API assemblies, so a newly added mutable request cannot reintroduce a body token by
  an author simply reaching for the interface. This is the same posture the framework prefers
  elsewhere.

## Trade-offs
- **The rewrite keys on the conflict outcome, not on its cause.** The filter turns any 409 result
  the action returns under an `If-Match` request into a 412 (`SupportsIfMatchAttribute.cs:192-205`),
  including a non-concurrency conflict a handler reports through the `Result` channel. A thrown
  `DbUpdateException` other than `DbUpdateConcurrencyException` (`:181`) is not touched: it leaves
  the filter unhandled and the global `DbUpdateExceptionHandler`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:166`) still answers 409
  (`DbUpdateExceptionHandler.cs:59`). The response keeps its original problem details
  and error codes, so the cause is still readable in the body, but one class of conflict wears a
  status code naming a precondition the client did not actually violate. The alternative, a dedicated
  concurrency error code threaded through the `Result` channel, was not worth a parallel failure path.
- **The attribute takes no constructor dependencies.** Being its own filter rather than a
  `ServiceFilterAttribute` means nothing is injected and the attribute exposes no options, so a
  dependency arrives by one of three routes: a rewrite to `ServiceFilterAttribute`, a lookup from
  `HttpContext.RequestServices`, or a static dependency. The problem helper already uses the
  lookup: it resolves `ProblemDetailsFactory` and `IErrorLocalizer` from the request's services
  (`SupportsIfMatchAttribute.cs:257-259`, `:268`), so a host-registered factory or localizer does
  shape the 428, 400 and 412 bodies. The conflict metric took the static route: the filter calls
  `ConcurrencyConflictMetrics.RecordConflict` (`:186`), an internal static class over a
  process-wide `Meter`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Concurrency/ConcurrencyConflictMetrics.cs:24`,
  `RecordConflict` at `:46`), which no host can replace or reconfigure.
- **An absent `ETag` carries no signal.** A DTO without a `RowVersion` property produces no header at
  all, so a client cannot distinguish "this resource has no concurrency control" from "this
  deployment does not emit one". The no-op is the correct behavior and it says nothing.
- **Nothing here decides conditional GET.** The `ETag` exists to be echoed back on the next write:
  there is no `If-None-Match` handling and no 304 path, and the read-side caching answer remains
  [ADR-040](040-authenticated-output-caching-for-public-reads.md)'s output cache. An `ETag` on a
  response does invite a client to try, and the attempt is simply ignored.
- **Opt-in per action.** `[SupportsIfMatch]` has to be applied, and no fitness rule requires it
  anywhere, so a conditional write exists exactly where someone annotated one. The inverse rule
  covers what an update request must **not** carry, not which actions are guarded.
- **Enforcement is bound to a naming convention.** The rule keys on the `UpdateRequest` suffix. A
  mutable request that does not follow that suffix is outside its scope.
- **Cross-engine asymmetry.** SQL Server gets a server-generated `rowversion`; SQLite and other
  relational providers get an application-managed `IsConcurrencyToken` over the same `byte[]`, and
  on PostgreSQL and SQLite (the engines declaring `RowVersionStrategy.ClientStamped`)
  `AuditSaveChangesInterceptor` writes a fresh random value (`Guid.NewGuid().ToByteArray()`) on
  every insert and every update
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/AuditSaveChangesInterceptor.cs:67`
  for the capability gate, `:88` on insert, `:97` on update, `StampRowVersion` at `:113-117`); the
  update re-stamp is what lets the next stale writer's `WHERE` clause miss. A set-based
  `ExecuteUpdateAsync` bypasses that interceptor, so `EFRepository` re-stamps there itself: on a
  `ClientStamped` engine, when the caller did not assign `RowVersion` and the entity maps one, it adds
  a fresh `Guid.NewGuid().ToByteArray()` assignment to the same statement
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFRepository.cs:131`,
  `StampRowVersion` at `:142`).
  Cosmos gets no framework concurrency token at all: `CosmosDbContext.OnModelCreating`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/CosmosDbContext.cs:119-147`)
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
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs:440`)
   is a default no-op on the interface, implemented by `EFRepository`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFRepository.cs:97`),
   and called by `MutateEntityHandlerBase` under a conditional write
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs:314`).
   It marks an otherwise-`Unchanged` aggregate root as modified, so the save always emits a root
   UPDATE carrying the caller's token. Without it, a mutation that touched only child rows produced
   no root UPDATE, EF Core had nothing to compare the `RowVersion` against, and a stale precondition
   was silently accepted: the caller got 200 while overwriting a concurrent edit it had never seen.
   With it, the same request answers 412.
2. **A conflict detector, so the Application layer does not catch provider exceptions.**
   `IConcurrencyConflictDetector`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IConcurrencyConflictDetector.cs:23`)
   and `EfCoreConcurrencyConflictDetector`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/EfCoreConcurrencyConflictDetector.cs:18`)
   sit beside `IUniqueConstraintViolationDetector` and are registered by `AddInfrastructure` with
   `TryAdd`. A handler that claims work by writing a row can now recognise losing that claim without
   referencing `DbUpdateConcurrencyException` from the Application layer, which the layer rules
   forbid. ADC's Sessionize refresh throttle is the first consumer: it turns a lost claim race into
   the same throttled answer a within-cooldown request gets
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/RefreshFromSessionize/RefreshFromSessionizeHandler.cs:87-92`).

## Revision (2026-10-01)
No decision changed; three current-state statements were corrected and stale citations refreshed.
(1) Only tables mapped from an auditable entity carry `RowVersion`; the framework's inbox and
outbox tables do not
(`MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Catalog/Migrations/20260621192800_InitialCreate.cs:47`,
`:62`). (2) The 409-to-412 rewrite applies to a 409 result returned by the action
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Concurrency/SupportsIfMatchAttribute.cs:141-158`);
a thrown unique-constraint or foreign-key `DbUpdateException` is not caught by the filter (`:132`
catches only `DbUpdateConcurrencyException`) and stays a 409 from `DbUpdateExceptionHandler`, which
matches the Rationale. (3) PostgreSQL and SQLite tokens are re-stamped on update as well as insert
(`AuditSaveChangesInterceptor.cs:59`, `:83`), and Cosmos receives no concurrency token, ETag-based
or otherwise (`CosmosDbContext.cs:124-151`). Refreshed anchors: `ApplicationDbContext.cs` (`:588`,
`:421`, `:601`, `:605`), `EntityControllerBase.cs` (`:352`, `:373`, `:408`, `:416`, `:425`,
`:430-433`, `:382`, `:410-411`), `IRepository.cs` (`:408`, `:419`), `MutateEntityHandlerBase.cs:294`
and `EntityServiceBase.cs:398`. Anchors inside the 2026-09-07 Revision are left as recorded.

## Revision (2026-10-06)
No decision changed.

- The concurrency-token mapping is selected by the engine's declared capability, not by a provider
  check: `ConfigureConcurrencyTokens` maps `IsRowVersion` when
  `Engine.Capabilities.RowVersion == RowVersionStrategy.StoreGenerated`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs:591`),
  which only the SQL Server engine declares, and `AuditSaveChangesInterceptor` re-stamps only when
  the engine declares `RowVersionStrategy.ClientStamped`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/AuditSaveChangesInterceptor.cs:67`),
  which PostgreSQL and SQLite declare. Decision and Trade-offs now say so.
- Facts recorded only in earlier Revisions whose anchors moved: `TouchConcurrencyToken` is now at
  `IRepository.cs:442`, `EFRepository.cs:98` and `MutateEntityHandlerBase.cs:320` (inside
  `if (conditionalWrite)` at `:319`); ADC's lost-claim handling in `RefreshFromSessionizeHandler.cs`
  is the `IsConcurrencyConflict` catch at `:90` returning the throttled answer at `:95`; the
  interceptor re-stamps on insert at `AuditSaveChangesInterceptor.cs:88` and on update at `:97`.
- Anchors in Decision and Trade-offs (`ApplicationDbContext.cs`, `EntityControllerBase.cs`,
  `EFRepository.cs`, `MutateEntityHandlerBase.cs`, `EntityServiceBase.cs`,
  `AuditSaveChangesInterceptor.cs`) were re-verified against current source and refreshed.

## Revision (2026-10-07)
Re-verified against current source. No decision changed: the token mapping, the header-only
transport, the three status codes, the original-value stamp and the Cosmos gap all hold as written.
One adoption statement was incomplete and several anchors had moved.

1. **The convention test has three consumers, and the framework's own run is vacuous.** Besides
   ADC and Store, MMCA.Helpdesk subclasses `ConcurrencyConventionTestsBase` over
   `TicketUpdateRequest`
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:56`).
   MMCA.Common's own architecture tests subclass it too
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/ConcurrencyConventionTests.cs:12`,
   over `CommonArchitectureMap` at `:14`), but the rule reads only module Application assemblies
   (`ArchitectureMapBase.cs:102`) and that map declares none (`CommonArchitectureMap.cs:21-27`), so
   the run passes over an empty set. Decision and Rationale now say so.
2. Anchors re-verified against current source: `ApplicationDbContext.cs` `ConfigureConcurrencyTokens`
   at `:589`, called from `OnModelCreating` at `:421`, the `StoreGenerated` check at `:592`,
   `IsRowVersion` at `:602`, `IsConcurrencyToken` at `:606` (the values the 2026-10-06 Revision
   recorded at `:591` and the 2026-10-01 Revision at `:588`/`:601`/`:605` are one line behind);
   `SupportsIfMatchAttribute.cs` `Concurrency.PreconditionFailed` at `:193` (one line on);
   `CosmosDbContext.OnModelCreating` at `CosmosDbContext.cs:119-146` (five lines earlier than the
   2026-10-01 Revision's `:124-151`), still with no
   `base.OnModelCreating` call (the explanatory comment is at `:139`) and no
   `ConfigureConcurrencyTokens` call. The 2026-10-01 Revision's `EntityControllerBase.cs:352`,
   `MutateEntityHandlerBase.cs:294` and `EntityServiceBase.cs:398` are now `:361`, `:300` and `:403`,
   the values the Decision already cites.

## Revision (2026-10-21)
Re-verified against current source. No decision changed: the token mapping, the header-only
transport, the three status codes, the original-value stamp and the Cosmos gap all hold as written.
One statement about the client-stamped re-stamp was incomplete and two anchors had moved.

1. **The set-based update path re-stamps the token too.** `EFRepository.ExecuteUpdateAsync` bypasses
   `AuditSaveChangesInterceptor`, so on a `RowVersionStrategy.ClientStamped` engine it adds a fresh
   `RowVersion` assignment to the statement unless the caller set one or the entity maps none
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFRepository.cs:157`,
   `StampRowVersion` at `:168-176`). Without it a client still holding the pre-update token would
   pass its `If-Match` check. Trade-offs now say so.
2. Anchors re-verified against current source: the global `DbUpdateExceptionHandler` registration
   is at `MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:161` (`:156` is
   the `AddProblemDetails` call); MMCA.Common's `ConcurrencyConventionTests` class is at
   `ConcurrencyConventionTests.cs:13` with its `CommonArchitectureMap` at `:15`;
   `AuditSaveChangesInterceptor.cs` still gates at `:67`, stamps at `:88` and `:97`, with
   `StampRowVersion` at `:113-117`. Anchors inside the 2026-09-07 and 2026-10-07 Revisions are left
   as recorded; the 2026-10-06 Revision already records the current `TouchConcurrencyToken` anchors.

## Revision (2026-10-26)
Re-verified against current source. No decision changed: the token mapping, the header-only
transport, the three status codes, the original-value stamp, the set-based re-stamp and the Cosmos
gap all hold as written. One trade-off described as a future possibility has already happened, and
the repository, filter and `DbUpdateExceptionHandler` anchors had moved.

1. **Conflicts are counted, and the count reached the filter through a static dependency.** Both
   places where an HTTP request turns a `DbUpdateConcurrencyException` into a response record it
   on the
   `persistence.concurrency.conflict` counter: the filter before rewriting to 412
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Concurrency/SupportsIfMatchAttribute.cs:137`)
   and the global handler before answering 409, for the concurrency kind only
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs:36-39`).
   `ConcurrencyConflictMetrics` is an internal static class
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Concurrency/ConcurrencyConflictMetrics.cs:24`,
   `RecordConflict` at `:46`), so the constructor-dependency trade-off now records that the metric
   took the static route while the problem helper resolves its services from the request. A
   handler that catches a concurrency conflict itself (through `IConcurrencyConflictDetector` or
   directly) does not record it, so the counter measures conflicts answered over HTTP, not every
   conflict. Decision and Trade-offs now say so.
2. Anchors re-verified against current source: `IRepository.cs` `SetOriginalRowVersion(TEntity,
   byte[])` at `:396`, the `IRowVersioned` overload at `:407`, `TouchConcurrencyToken` at `:430`,
   `ExecuteUpdateAsync` at `:468` (0 on a non-match, `:467`); `EFRepository.cs` original-value
   writes at `:52-54` and `:63-65`, the overloads at `:47` and `:58`, null-token rejection at `:50`
   and `:61`, `TouchConcurrencyToken` at `:69`, the `ExecuteUpdateAsync` re-stamp call at `:128`
   and `StampRowVersion` at `:139-147`; `SupportsIfMatchAttribute.cs` concurrency catch at
   `:132-141`, 409 rewrite at `:143-160`, codes at `:171`, `:183`, `:195`, the `Problem` helper at
   `:206`; `DbUpdateExceptionHandler.cs` 409 at `:41` with the generic detail at `:45` (its
   registration stays at `DependencyInjection.cs:161`). Anchors inside earlier Revisions are left as
   recorded.

## Revision (2026-11-23)
Re-verified against current source. No decision changed: the token mapping, the header-only
transport, the three status codes, the original-value stamp, the set-based re-stamp, the
conditional-write helpers and the Cosmos gap all hold as written. Only anchors had moved.

1. Anchors re-verified against current source: `ApplicationDbContext.cs`
   `ConfigureConcurrencyTokens` at `:737`, called from `OnModelCreating` at `:556`, the
   `StoreGenerated` check at `:740`, `IsRowVersion` at `:750`, `IsConcurrencyToken` at `:754`;
   `EntityControllerBase.cs` `GetByIdAsync` at `:362` with its `SetConcurrencyETag` call at `:383`;
   `ApiControllerBase.cs` `SetConcurrencyETag` at `:125` (null and empty-token guards `:127-131`,
   header write `:133`, protected-access remark `:119-123`), the per-type property cache at
   `:25-30`, `ReadRowVersion` at `:239` (dictionary entry `:241-245`, typed property `:248-249`),
   `HandleConditionalCommandAsync` at `:153` (token `:163`, follow-up `:209-210`, 204 at
   `:205-212`) and `HandleConditionalCommandWithResponseAsync` at `:184` (token `:193`, follow-up
   `:226-227`, `ETag` and 200 at `:222-230`), the no-attribute exception documented at `:151-152`
   and `:182-183`; `EFRepository.cs` original-value writes at `:54-56` and `:65-67`, the overloads
   at `:49` and `:60`, null-token rejection at `:52` and `:63`, the `ExecuteUpdateAsync`
   re-stamp call at `:130` and `StampRowVersion` at `:141-149`; the `DbUpdateExceptionHandler`
   registration at `DependencyInjection.cs:164`; `ArchitectureMapBase.cs` `ModuleApplication()` at
   `:43` over the `ModuleLayer` helper at `:103`; `EntityServiceBase.cs` `UpdateAsync` at `:169`,
   `ifMatch: ConcurrencyTagOf(entity)` at `:183`, `ConcurrencyTagOf` at `:193`,
   `CreateRequestClientAsync` at `:323` adding the header at `:344`; ADC
   `ActivitiesController.cs` update action with `[SupportsIfMatch]` at `:167` and
   `HandleConditionalCommandWithResponseAsync` at `:173`; Store Catalog `InitialCreate.cs`
   `InboxMessages` at `:48` and `OutboxMessages` at `:63`, neither with a `RowVersion` column.
   `IRepository.cs` (`:396`, `:407`, `:468`) and `ConcurrencyConventionTests.cs` (`:13`, `:15`) are
   unchanged. Anchors inside earlier Revisions are left as recorded.

## Revision (2026-12-01)
Re-verified against current ADC source. The token mapping, the header-only transport and the status
codes are unchanged. ADC's room and category-item PUTs became conditional, which gives the
`IRowVersioned` overload its child-entity shape in a consumer.

1. **A child PUT carries the child's own token.** The room and category-item updates carry
   `[SupportsIfMatch]`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/RoomsController.cs:253`,
   `.../Controllers/Categories/CategoryItemsController.cs:118`) and hand the decoded token to the command
   as its `RowVersion` (`CategoryItemsController.cs:125`). The handler stamps the token on the tracked
   child through `SetOriginalRowVersion(IRowVersioned, byte[])`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/UpdateRoom/UpdateRoomHandler.cs:36-41`;
   `.../Categories/UseCases/UpdateCategoryItem/UpdateCategoryItemHandler.cs:46`), so the child's UPDATE
   carries the caller's token and a stale one fails with 412. The room handler reports no root token
   (`UpdateRoomHandler.cs:25-30`), so the aggregate root, the `Event`, is not conditioned by the write:
   the `If-Match` value is the room's version, not the event's.
2. **The DTOs carry the version.** `RoomDTO` and `CategoryItemDTO` implement `IConcurrencyAware` with a
   `RowVersion`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Rooms/RoomDTO.cs:13`, `:31`;
   `.../Categories/CategoryItemDTO.cs:13`, `:22`), which is what a client reads the version from to send
   it back as `If-Match`.
3. **ADC makes a conditional PUT the default by test.** The framework still requires nothing (the
   Trade-offs bullet "Opt-in per action" holds for the framework), but ADC's
   `ConditionalWriteConventionTests.EveryPut_AcceptsTheConcurrencyTokenFromIfMatch_UnlessAllowListed`
   (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.API.Tests/Conventions/ConditionalWriteConventionTests.cs:50`)
   discovers every PUT the Conference API declares and fails one without `[SupportsIfMatch]` unless the
   allow-list names it with a reason (`:25-33`). Three entries stand: the two whole-value answer replaces
   (`EventQuestionAnswersController.UpdateAsync`, `SessionQuestionAnswersController.UpdateAsync`) and
   `SpeakerLinksController.LinkUserAsync`. `TheAllowList_NamesOnlyExistingUnconditionalPuts` (`:63`)
   fails a stale entry.

## Revision (2026-12-06)
Re-verified against current source. No decision changed: the token mapping, the header-only
transport, the three status codes, the original-value stamp, the set-based re-stamp, the
conditional-write helpers and the Cosmos gap all hold as written. The convention rule's scan scope
had widened, one logging statement was imprecise, and most anchors had moved.

1. **The convention rule scans module Shared, Application and API assemblies.**
   `ArchitectureRules.UpdateRequestsAreNotConcurrencyAware`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Governance.cs:30`)
   reads `UpdateRequestScanAssemblies` (`:76-80`), which keeps every layer with a non-empty module
   whose layer is Shared, Application or Api (`:78`), so an update request nested in a controller is
   judged too. MMCA.Common's own inherited run stays vacuous (`CommonArchitectureMap.cs:21-27`
   declares framework layers only), and the same test class now carries fixture facts proving the
   rule flags a body-token request under each scanned module layer and skips a framework layer
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/ConcurrencyConventionTests.cs:20-41`).
   Decision and Rationale now say so.
2. **The global handler logs at two levels.** `DbUpdateExceptionHandler` logs an expected conflict
   at Warning and any other `DbUpdateException` at Error
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs:43-50`)
   before answering 409 (`:59`). The Rationale now says so.
3. Anchors re-verified against current source: `AuditableBaseEntity.cs` `RowVersion` at `:55`
   (`IRowVersioned` still `:13`); `ApplicationDbContext.cs` `ConfigureConcurrencyTokens` at `:834`,
   called from `OnModelCreating` at `:656`, the `StoreGenerated` check at `:837`, `IsRowVersion` at
   `:847`, `IsConcurrencyToken` at `:851`; `IRepository.cs` `SetOriginalRowVersion(TEntity, byte[])`
   at `:412`, the `IRowVersioned` overload at `:423`, `TouchConcurrencyToken` at `:446`,
   `ExecuteUpdateAsync` at `:491`; `EFRepository.cs` overloads at `:50` and `:61`, null-token
   rejection at `:53` and `:64`, original-value writes at `:55-57` and `:66-68`,
   `TouchConcurrencyToken` at `:72`, the `ExecuteUpdateAsync` re-stamp call at `:131` and
   `StampRowVersion` at `:142`; `MutateEntityHandlerBase.cs` `SetOriginalRowVersion` at `:308`
   (the `conditionalWrite` flag at `:305`) and `TouchConcurrencyToken` at `:328` inside
   `if (conditionalWrite)` at `:327`; `EntityControllerBase.cs` `GetByIdAsync` at `:376` with its
   `SetConcurrencyETag` call at `:397`; `ApiControllerBase.cs` `SetConcurrencyETag` at `:136`
   (guards `:138-142`, header write `:144`, protected-access remark `:129-134`), the per-type
   property cache at `:26-30`, `ReadRowVersion` at `:250` (dictionary entry `:252-256`, typed
   property `:259-260`), `HandleConditionalCommandAsync` at `:164` (token `:174`, follow-up
   `:220-221`, 204 at `:216-223`) and `HandleConditionalCommandWithResponseAsync` at `:195` (token
   `:204`, follow-up `:237-238`, `ETag` and 200 at `:233-241`), the no-attribute exception
   documented at `:162-163` and `:193-194`; `EntityServiceBase.cs` `UpdateAsync` at `:191`,
   `ifMatch: ConcurrencyTagOf(entity)` at `:205`, `ConcurrencyTagOf` at `:215`;
   `CreateRequestClientAsync` lives in
   `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs:232`,
   adding the header at `:253`; `DbUpdateExceptionHandler.cs` `RecordConflict` at `:56`; the
   handler's registration at `DependencyInjection.cs:165`; `ConcurrencyConventionTestsBase.cs`
   `[Fact]` at `:15`; MMCA.Common's `ConcurrencyConventionTests` class at `:16` with its
   `CommonArchitectureMap` at `:18`. `SupportsIfMatchAttribute.cs` anchors are unchanged. Anchors
   inside earlier Revisions are left as recorded.

## Revision (2026-12-08)
Re-verified against current source. No decision changed: the token mapping, its capability key and
the Cosmos gap all hold as written. `ApplicationDbContext` is now a partial class split across
several files, so the concurrency-token anchors moved out of `ApplicationDbContext.cs`, and the
Cosmos `OnModelCreating` range grew by one line.

1. Anchors re-verified against current source: `ConfigureConcurrencyTokens` at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs:142`
   (the non-owned `IAuditableEntity` filter at `:147-148`, the `StoreGenerated` check at `:145`,
   `IsRowVersion` at `:155`, `IsConcurrencyToken` at `:159`), called at
   `ApplicationDbContext.Model.cs:160` inside `OnModelCreating` at `:151`;
   `CosmosDbContext.OnModelCreating` at `CosmosDbContext.cs:119-147` (no `base.OnModelCreating`
   call, with the reason at `:139-144`, and no `ConfigureConcurrencyTokens` call). Anchors inside
   earlier Revisions are left as recorded.

## Revision (2026-12-18)
Re-verified against current source. No decision changed: the token mapping, the header-only
transport, the three status codes, the original-value stamp and the Cosmos gap all hold as written.
Only two anchors cited in the live sections had moved.

1. Anchors re-verified against current source: `ConfigureConcurrencyTokens` is called at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs:167`
   inside `OnModelCreating` at `:158` (its declaration stays at
   `ApplicationDbContext.QueryFilters.cs:142`); the `DbUpdateExceptionHandler` registration is at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:166`. Anchors inside
   earlier Revisions are left as recorded.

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
[ADR-013](013-result-pattern.md) (the ProblemDetails edge the 428, the 400 and the 412 all speak).
