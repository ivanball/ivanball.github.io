# ADR-034: Generic Entity Controllers with a Dynamic Query Contract

## Status
Accepted (2026-06-30). Amended (2026-07-23): the filter strategy registry now also
covers `long`/`long?` via `LongFilterStrategy`. Amended (2026-07-25): the keyed
by-id fast path is named `TryGetFastPathIncludes` in code; citations rebased.
**Extended by [ADR-099](099-generic-write-side-entity-commands.md)** (2026-08-29, v1.170.0): the write
half this record left at create and delete gains a generic update, through an
`IEntityUpdateCommandApplier` the module implements, an `UpdateEntityCommand` / `UpdateEntityHandler` pair,
an `AddEntityCrud` registration for all three verbs, and a `CrudEntityControllerBase` carrying the
PUT. The PUT ships on a **new derived base** rather than on `AggregateRootEntityControllerBase`, whose
generic arity is deliberately unchanged; everything below is untouched.
Revised (2026-08-31): the update-applier interface is named `IEntityUpdateCommandApplier`
(`Source/Core/MMCA.Common.Application/UseCases/Crud/IEntityUpdateCommandApplier.cs:38`); source
citations below rebased to their current lines.
Revised 2026-09-07 (sort keys, filter keys and lookup name columns resolve against the response
contract rather than the entity, navigation depth and lookup rows are capped, and the selector cache
is bounded).
Revised 2026-10-21: the generic create now builds its `Location` itself and returns `Created`
rather than `CreatedAtRoute`, the filter registry also covers the `Email` value object, and the
fail-closed CSV export is recorded among the virtual reads; anchors refreshed.
Revised 2026-10-26: anchors refreshed after the create's `Location` and `Created` lines and the
delete action in `AggregateRootEntityControllerBase.cs` moved up one line.
Revised 2026-10-28: eight filter strategies (seven built-in primitive strategies plus the strongly
typed identifier) implement `CanParseValue`, not six; `EmailFilterStrategy` takes the default.
Revised 2026-11-23: the read base also declares two opt-in GET routes, a keyset `cursor` page and a
`changes` feed, both `virtual` and clamped to `MaxPageSize`; anchors refreshed.
Revised 2026-11-30 (v1.324.0): an `IN` filter with an unparseable item and a request with more than
`MaxFilters` (50) filters are validation errors (400) instead of a silently narrowed or widened result;
`QueryFilterService.RegisterStrategy` and its mutable registry are removed; `PagingMath.Clamp` returns a
`PageWindow`; a list read with a specification takes the specification's ordering as its default when
the request names no sort, and the request's sort and paging win otherwise (the repository side is
ADR-055's). System.Linq.Dynamic.Core stays, deliberately. See the Revision (2026-11-30) at the end.
Revised 2026-12-06: the `fields` column narrowing and the non-writable rejection hold on the entity
path only (a projector-served list read selects DTO columns instead), `ApplyFilters` and
`ValidateFilters` are single methods, int, long and decimal share one `NumericFilterStrategy<TNumber>`
(six strategy classes implement `CanParseValue`; this supersedes the `LongFilterStrategy` of the
2026-07-23 amendment and the eight-strategy count of the 2026-10-28 revision), and anchors are refreshed.
Revised 2026-12-08: anchors refreshed after the System.Linq.Dynamic.Core package pin moved; the
v1.324.0 changelog entries are now cited by section heading rather than by line.
Revised 2026-12-18: the generic delete honors the caller's read scope (404 for an entity the caller
cannot read), and a registered `IEntityScopeProvider` supplies one row scope to the reads, the CSV
export and the write handlers; the System.Linq.Dynamic.Core pin is 1.8.1.
Revised 2026-12-24 (MMCA.Common v1.353.0): the generic reads take one request object, `fields=` trims the
response and neither narrows the query nor loads anything, and a read that no handler runs is named and
timed; see Revision (2026-12-24).
Revised 2026-12-24 (MMCA.Common v1.354.0): a sort, filter or lookup on a member the database does not store answers
400; see Revision (2026-12-24): stored members.
## Context
Every module exposes many entities, and most of them need the same read and write
surface: list, page, look up for a dropdown, fetch by id, create, delete. Hand
writing a controller, a query service, and a filter/sort/paginate implementation
per entity is repetitive, drifts in shape from one entity to the next, and is the
bulk of the boilerplate a modular monolith accumulates as it grows.

The framework chose the opposite default: a generic resource layer plus an
OData-lite dynamic query contract that every entity inherits for free, rather than
bespoke per-entity endpoints. A concrete controller is a few lines that close the
generic type parameters; the verbs, routes, filtering, sorting, pagination, field
projection, and include behavior come from the base. The mechanics are documented
in the onboarding chapters; the trade-off this represents (a generic, dynamically
queryable contract coupled to the entity model versus narrow bespoke endpoints) was
never recorded as a decision.

## Decision
Give every entity a generic REST resource surface and a bounded dynamic query
contract, supplied by two controller bases over a shared query pipeline.

1. **Generic read controller.** `EntityControllerBase<TEntity, TEntityDTO,
   TIdentifierType>`
   (`Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs:34`,
   `[ApiController]` / `[Route("[controller]")]` / `[ApiVersion("1.0")]` at
   `EntityControllerBase.cs:31-33`) exposes four core GET routes for any entity
   (plus a `[HttpGet("export")]` CSV action at `EntityControllerBase.cs:265`, between
   the paged and lookup routes): `[HttpGet]` list (`EntityControllerBase.cs:107`),
   `[HttpGet("paged")]` (`EntityControllerBase.cs:156`), `[HttpGet("lookup")]` for
   id/name dropdown entries (`EntityControllerBase.cs:337`), and `[HttpGet("{id}")]`
   (`EntityControllerBase.cs:375`). Two further GET routes are declared on the base but
   are opt-in through `[OptInAction]`: `[HttpGet("cursor")]` (`EntityControllerBase.cs:417`,
   gated on `SupportsCursorPagingAttribute` at `:418`), a keyset page ordered by the sort
   column with `Id` as tie-break, and `[HttpGet("changes")]` (`EntityControllerBase.cs:469`,
   gated on `SupportsChangeFeedAttribute` at `:470`), a change feed of upserts and
   tombstones ordered by `(LastModifiedOn, Id)`. Both clamp the page size to `MaxPageSize`
   (`:438`, `:480`) and are scoped by `GetReadSpecificationAsync`; the cursor read takes the paged
   route's `filters` dictionary (`:427`) but no field projection or includes, and emits no pagination
   header (remarks at `:413-415`). Every action hands the query service one request: an
   `EntityListRequest`
   (`Source/Core/MMCA.Common.Application/Interfaces/Mapping/EntityListRequest.cs:16`) for the list,
   paged and export reads, an `EntityByIdRequest`
   (`Source/Core/MMCA.Common.Application/Interfaces/Mapping/EntityByIdRequest.cs:9`) for the by-id read.

2. **Generic write controller.** `AggregateRootEntityControllerBase<TEntity,
   TEntityDTO, TIdentifierType, TCreateRequest>`
   (`Source/Presentation/MMCA.Common.API/Controllers/AggregateRootEntityControllerBase.cs:29`)
   inherits all of the above and adds `[HttpPost]` create
   (`AggregateRootEntityControllerBase.cs:75`) and `[HttpDelete("{id}")]`
   (`AggregateRootEntityControllerBase.cs:106`). The create returns 201 through
   `Created(location, created)` (`AggregateRootEntityControllerBase.cs:97`), with the
   `Location` resolved before the result is returned: `Url.Link(GetByIdRouteName, ...)` when
   the named route resolves (`:93`, `GetByIdRouteName` defaulting to `Get{EntityName}ById` at
   `:57`), otherwise the new id appended to the collection path the POST was made to (`:95`).
   The create action is decorated with `[Idempotent]`
   (`AggregateRootEntityControllerBase.cs:76`) so a retried POST does not create a
   duplicate (ADR-017). The delete honors the caller's read scope: unless
   `ScopeWritesToReadSpecification` (`:138`, default `true`) is overridden to `false`,
   `RefuseOutOfScopeWriteAsync` (`:172`, called at `:115-119`) looks the entity up through
   `GetReadSpecificationAsync` and answers the same 404 as `GET {id}` when the scope excludes it.
   When an `IEntityScopeProvider<TEntity, TIdentifierType>`
   (`Source/Core/MMCA.Common.Application/UseCases/Crud/Scoping/IEntityScopeProvider.cs:29`) is
   registered for the entity, the controller skips that pre-check (`HandlersApplyScope`,
   `:146-147`) because `DeleteEntityHandler` applies the scope in the query that loads the target
   (`Source/Core/MMCA.Common.Application/UseCases/Crud/DeleteEntityHandler.cs:113-114`).

3. **Sparse fieldsets via `fields`.** A comma-separated `fields` query parameter
   (`EntityControllerBase.cs:111`, `:165`, `:384`) trims the response after mapping
   (`Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs:343-345` for lists,
   `:425-427` by id, through `QueryFieldService.ShapeCollectionData` and `ShapeData`,
   `Source/Core/MMCA.Common.Application/Services/Query/QueryFieldService.cs:100`, `:79`). It does not
   change the SQL and it loads nothing: a related record or a child list named in `fields` is filled
   only when `includeFKs` or `includeChildren` loads it. Every name is checked against the response
   contract before the read (`ValidateFields`, `EntityQueryService.cs:507-509`), so a name the response
   does not carry, a sort alias included, answers 400. The property getters of a field set are cached,
   capped at `MaxCacheEntries` 512 (`QueryFieldService.cs:36`); once the cache is full, a new field set
   is filtered per request (`:622-623`, rechecked under the lock at `:630-631`). When the query service
   has an `IEntityDTOProjector` (`EntityQueryService.cs:84`) and `CanProject` holds (`:527-530`: no
   unsupported includes, and no specification that asks for tracking), the list read runs
   `EntityQueryPipeline.ExecuteProjectedAsync`
   (`Source/Core/MMCA.Common.Application/Services/Query/EntityQueryPipeline.cs:62`), which selects
   the DTO's columns through the projector. That is what keeps the SQL of a list read narrow (the
   projector path is ADR-055's).

4. **Dynamic per-type filtering.** The paged route binds
   `Dictionary<string, (string Operator, string Value)> filters` through
   `[ModelBinder(typeof(QueryFilterModelBinder))]` (`EntityControllerBase.cs:168`),
   which parses `filters[Property].operator` / `filters[Property].value` query keys
   (`Source/Presentation/MMCA.Common.API/ModelBinders/QueryFilterModelBinder.cs:25`).
   `QueryFilterService.ApplyFilters`
   (`Source/Core/MMCA.Common.Application/Services/Filtering/QueryFilterService.cs:110`, a
   single method: the doc comment at `:104-107` states there is deliberately no overload that
   omits the field contract) resolves a `IFilterStrategy`
   (`Source/Core/MMCA.Common.Application/Services/Filtering/IFilterStrategy.cs:8`)
   per property CLR type from a strategy registry (string, bool, int, long, DateTime,
   decimal, Guid and their nullables, plus the `Email` value object through
   `EmailFilterStrategy`; a `FrozenDictionary` declared at `QueryFilterService.cs:61`, entries
   at `:64-77`, with one generic `NumericFilterStrategy<TNumber>` serving int, long and decimal
   at `:67-74`), each strategy declaring its `SupportedOperators` (`IFilterStrategy.cs:29`).
   No extra type registers: `RegisterStrategy` was removed by the Revision (2026-11-30). A
   strongly typed identifier column (ADR-115) and an enumeration column need no registration, because
   `ResolveStrategy` (`QueryFilterService.cs:439`) builds a `StronglyTypedIdFilterStrategy` or an
   `EnumFilterStrategy` on first use (`:447-448`) and memoizes it in a separate `ModelTypeStrategies`
   dictionary (`:85`), apart from the frozen built-ins.

5. **Sort.** `sortColumn` / `sortDirection` (`EntityControllerBase.cs:163-164`)
   feed `QueryFieldService.ApplySorting` (`QueryFieldService.cs:165`), an
   `OrderBy("<col> ascending|descending")` through Dynamic LINQ
   (`DynamicQueryConfig.Parameterized`, `:178-180`) over the entity property the DTO name
   maps to (`ResolveSortExpression`, `:303`). A list read enters through the internal
   `ApplyListSorting` (`:211`), which calls `ApplySorting` whenever the request's sort
   resolves or no default ordering is set (`:220-224`).

6. **Pagination and the `X-Pagination` header.** The paged route clamps the
   requested page size with `Math.Min(pageSize, MaxPageSize)`
   (`EntityControllerBase.cs:171`), where `MaxPageSize` resolves
   `IOptions<ApplicationSettings>` from the request's services and falls back to
   500 (`EntityControllerBase.cs:59`, resolution at `:63`, default at
   `Source/Core/MMCA.Common.Application/Settings/ApplicationSettings.cs:17`), then
   clamps the configured value to between 1 and
   `EntityQueryPipeline.MaxUnboundedResultLimit` (`EntityControllerBase.cs:64`), so
   configuration cannot raise the page size above the pipeline ceiling. It
   is read per request rather than captured in the constructor so a configuration
   change takes effect without a restart. The pagination metadata is serialized
   into the `X-Pagination` response header by `Response.AppendPaginationHeader`
   (`EntityControllerBase.cs:192`; header name at
   `Source/Presentation/MMCA.Common.API/Pagination/PaginationHeaderExtensions.cs:17`).

7. **A last-resort safety ceiling.** Independent of the API page-size clamp,
   `EntityQueryPipeline.MaxUnboundedResultLimit`
   (`Source/Core/MMCA.Common.Application/Services/Query/EntityQueryPipeline.cs:25`) is
   `KeysetPageRequest.MaxPageSize`, 1000
   (`Source/Core/MMCA.Common.Shared/Abstractions/KeysetPagination.cs:27`), and
   caps any unpaginated query with `query.Take(MaxUnboundedResultLimit)`, at three
   call sites (`EntityQueryPipeline.cs:95`, `:181`, `:228`), and `ApplyPaging` clamps
   a paged request to the same limit (`EntityQueryPipeline.cs:268-277`), so even a direct service
   caller that omits pagination cannot trigger an unbounded full-table load.

8. **Two include paths.** `includeFKs` / `includeChildren`
   (`EntityControllerBase.cs:112-113` for the list overload, `:161-162` for the
   paged overload) select navigation loading. `EntityQueryPipeline`
   (`EntityQueryPipeline.cs:14`) runs PATH 1 for source-supported includes via EF
   Core `.Include()` translated to SQL (`EntityQueryPipeline.cs:125-135`) and PATH 2
   for unsupported includes via manual `INavigationPopulator` batch loading after
   materialization (`EntityQueryPipeline.cs:52-56`), the populator strategy of ADR-002.
9. **Reads are named and timed.** A list, by-id, lookup, cursor or change-feed read that no handler
   runs carries the name `read:{Entity}.{Operation}` (`List`, `ById`, `Lookup`, `Cursor`, `Changes`) in
   the SQL comment, in the `cqrs.query.duration` histogram and in the profiler step (`MeasureAsync`,
   `Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.Telemetry.cs:28-60`). A read
   made inside a handler keeps the handler's name and is not measured twice (`:34-35`).

## Rationale
- **Write the resource surface once, inherit it everywhere.** The verbs, routes,
  filter contract, pagination, and header are defined once on the two bases; a
  concrete controller closes the type parameters and gets a uniform, predictable
  contract. New entities cost almost nothing and cannot drift in shape.
- **Bounded dynamic querying, not open SQL.** Filtering is dynamic over the wire but
  not unbounded in the engine: each property is filtered only by a registered
  `IFilterStrategy` whose `SupportedOperators` are validated before the database is
  touched (`QueryFilterService.ValidateFilters`, `QueryFilterService.cs:182`,
  invoked through `Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs:272`), and a
  sort, filter or lookup name must be a member the database stores (`EntityQueryService.Keyset.cs:126-181`),
  and `MaxUnboundedResultLimit` (`EntityQueryPipeline.cs:25`) plus the `MaxPageSize`
  clamp (`EntityControllerBase.cs:171`) bound the result size.
- **Composes with manual DTO mapping (ADR-001).** Entities are projected to DTOs by
  an injected `IEntityDTOMapper` (`EntityQueryService.cs:35`, property at `:90`) via
  `DTOMapper.MapToDTOs` (`EntityQueryService.cs:333`); a `DTOToEntityPropertyMap`
  (`EntityQueryService.cs:108`) translates DTO field names to entity property paths
  for filter and sort, so the wire contract speaks DTO names while the engine speaks
  entity names.
- **Composes with populators (ADR-002).** The unsupported-include path delegates to
  `INavigationPopulator` (`EntityQueryService.cs:36`), the same cross-source batch
  loader that bridges relationships EF cannot JOIN.

## Trade-offs
- **The wire contract tracks the entity model.** The filterable and sortable surface is the entity's
  property set, as far as the DTO exposes it. A model change is an API change
  unless mediated by the DTO and `DTOToEntityPropertyMap` (`EntityQueryService.cs:108`),
  which is the boundary that decouples the two when needed.
- **Dynamic filtering is an injection and over-fetch surface.** Arbitrary
  client-supplied property/operator/value triples are an attack surface; it is
  bounded by validating properties, that they are stored, and operators up front
  (`QueryFilterService.ValidateFilters`, `QueryFilterService.cs:182`; `EntityQueryService.Keyset.cs:155-181`), routing each
  type through its registered `IFilterStrategy` rather than free-form expression
  evaluation, and capping rows with `MaxUnboundedResultLimit`
  (`EntityQueryPipeline.cs:25`). `fields` never reaches the entity: a name is accepted only when the
  response contract and the DTO's own properties carry it (`EntityQueryService.cs:507-509`).
- **`fields` saves payload, not database work.** On the entity path every column of the entity is read
  whatever `fields` names, because the mapper may read any member. An entity whose rows are wide
  enough to matter gets an `IEntityDTOProjector`, which narrows its list reads.
- **Generic endpoints are less self-documenting than bespoke ones.** One generic
  shape per entity is consistent but conveys less domain intent than a named,
  purpose-built endpoint; the query contract (filter key syntax, operators) must be
  learned once rather than read off each endpoint.
- **Opting out means overriding the base.** All five default reads (list, paged, CSV export,
  lookup and by-id: `EntityControllerBase.cs:110`, `:160`, `:270`, `:340`, `:380`), the two
  opt-in reads (cursor and change feed: `:422`, `:474`) and the two writes
  (`AggregateRootEntityControllerBase.cs:80`, `:111`) are `virtual`, so a controller that
  needs bespoke behavior overrides the specific action rather than abandoning the base, but
  the default surface is opt-out, not opt-in. The two opt-in reads are the exception: their
  convention is read off the base action, so an override still needs `[SupportsCursorPaging]`
  or `[SupportsChangeFeed]` on the controller or it is removed as well
  (`OptInActionAttribute.cs:12-13`, `:29-32`; `SupportsCursorPagingAttribute.cs:14`,
  `SupportsChangeFeedAttribute.cs:14`).
- **The CSV export widens the inherited surface, so it fails closed.** `ExportAsync`
  (`EntityControllerBase.cs:270`) reads pages of `MaxPageSize` rows (`:295`) up to
  `MaxExportRows` (default `DefaultMaxExportRows` 100_000, `EntityControllerBase.cs:526`;
  settings default at `Source/Core/MMCA.Common.Application/Settings/ApplicationSettings.cs:33`),
  announcing that ceiling in the `X-Export-Row-Limit` header (`ExportRowLimitHeaderName`
  `EntityControllerBase.cs:535`, appended at `:710`). When neither the controller nor a registered
  `IEntityScopeProvider` supplies a row scope (`GetReadSpecificationAsync`, `:684-686`, returns the
  provider's scope unless the controller overrides it) it refuses with a
  403 carrying `Export.RowScopeRequired` (`:291-292`, code at `:541`) unless
  `AllowUnscopedExport` (`:602`, default `false`) opts in, so a controller that forgot to
  scope its export serves no rows rather than every row.

## Revision (2026-09-07)
The query layer's shape is unchanged. What a caller is allowed to **name** is not, from the
2026-09-07 security review.

1. **Client keys resolve against the DTO contract** (SEC-Common-25 / SEC-ADC-09). `QueryFieldContract`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/QueryFieldContract.cs:34`) holds a
   response type's public property names, built with `For<TContract>()` (`:56`) or narrowed with
   `ForNames` (`:83`), and tested through `AllowsClientKey` (`:103`).
   `EntityQueryService.FieldContract` defaults to `QueryFieldContract.For<TEntityDTO>()`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/EntityQueryService.cs:123`) and flows
   through `EntityQueryParameters` into sorting and filtering. A key the property map does not cover
   must name a contract field, and a dotted path the server did not author is refused, so a caller
   can neither order a public page by a column the mapper redacts nor turn a list endpoint into an
   inference oracle over the object graph. Overriding `FieldContract` with `null` restores the old
   entity-based resolution.
2. **Navigation depth is capped at three segments.** `QueryFieldContract.MaxNavigationDepth` (`:42`)
   is enforced by `IsWithinNavigationDepth` (`:115`, `:130`) on any resolved entity path, whoever
   authored it. A self-referencing segment repeated hundreds of times is otherwise that many LEFT
   JOINs from one anonymous request (SEC-Store-13).
3. **The lookup read is contract-bound and capped** (SEC-Common-24).
   `EntityQueryService.LookupNameContract` (`:135`, defaulting to `FieldContract`) validates the
   caller's `nameProperty` and answers 400 for anything else (`:393`), and
   `EFReadRepository.GetAllForLookupAsync` applies `EntityQueryPipeline.MaxUnboundedResultLimit`
   (1000,
   `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryPipeline.cs:23`) at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs:244`.
   The lookup was the one read that never entered the pipeline enforcing that limit.
4. **The selector cache is bounded and canonically keyed** (SEC-Store-14). `QueryFieldService` caps
   the compiled-selector cache at `MaxCacheEntries` 512
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/QueryFieldService.cs:39`, documented at
   `:323` and `:574`) and keys on the property's canonical name, so the case permutations of one real
   column collapse onto a single entry instead of minting an unevictable one each.

**Adopting this is a behaviour change.** A client key naming a field only the entity carries now
answers 400. The fix is to add the field to the DTO, map it in `DTOToEntityPropertyMap`, or override
`FieldContract`.

## Related
ADR-001 (manual DTO mapping: the generic controllers project through
`IEntityDTOMapper`), ADR-002 (navigation populators: the unsupported-include path),
ADR-013 (Result pattern at the edge: every action returns through
`HandleFailure(result.Errors)`, `EntityControllerBase.cs:131`), ADR-017 (idempotency:
the generic create is `[Idempotent]`, `AggregateRootEntityControllerBase.cs:76`),
ADR-019 (rate limiting: these GET routes are the authenticated read surface the
always-on global limiter caps per principal).

## Revision (2026-07-24)
Filter and pagination corrections from a code review. The contract shape is unchanged; these close
cases where the engine widened a result set instead of narrowing it, or reported a total it did not
have.

1. **An unparseable filter value is a 400, not an unfiltered read.** Every strategy silently returned
   the query unchanged when it could not parse a value, and validation never looked at values at all,
   so `?filter=id:equals:abc` returned the whole (capped) result set rather than no matches. That is
   the wrong direction for a fail-safe default on an endpoint whose filter may be the only scoping.
   `IFilterStrategy.CanParseValue` (a default interface member returning `true`, so custom strategies
   are unaffected until they opt in) is implemented by the six value-type strategies and checked in
   `ValidateFilters`, which now emits `Filter.Value.Invalid`. Presence operators still ignore the
   value, `IN` needs at least one parseable item, and `BETWEEN` needs exactly two bounds.
2. **A mapped filter is applied, not silently dropped.** `ApplyFilters` and `ValidateFilters`
   disagreed on how to resolve a `DTOToEntityPropertyMap` entry: validation fell back to the mapped
   entity name while application retried the DTO name. A plain rename entry therefore passed
   validation and was then skipped, returning an unfiltered result set with a 200. Both now share one
   resolver, so anything validation accepts is what gets applied.
3. **Pagination edges.** The Skip offset was computed with checked 32-bit arithmetic, so a page
   number near `int.MaxValue` overflowed into a 500 instead of the empty page it describes; it is now
   64-bit and range-checked. An unpaginated read reported the `MaxUnboundedResultLimit` safety cap as
   `TotalItemCount`, telling callers the set was exactly that size; it now issues a count query only
   when the materialized rows actually reach the cap. `PaginationMetadata.PageSize` reports the size
   the pipeline applied rather than the one requested.
4. **The keyed by-id fast path is reachable again.** The fast-path predicate treated `includeFKs` as
   disqualifying while `GetByIdAsync` defaults it to `true`, so every REST by-id read fell through to
   the dynamic-filter pipeline (a parsed string predicate, `TOP 1000`, and a client-side
   `FirstOrDefault`) where a keyed `TOP 1 WHERE Id = @id` would do. The flags now disqualify only when
   the entity actually has navigations to include.

## Revision (2026-07-25)
Citation maintenance from an ADR audit. No decision or behavior changed; the source anchors above were
rebased to their current declaration and call-site lines.

1. **The fast-path predicate is named `TryGetFastPathIncludes`.** Revision item 4 above referred to it
   as `IsPrimaryKeyOnlyLookup`, a symbol that no longer exists in the framework source. The current
   method (`Source/Core/MMCA.Common.Application/Services/EntityQueryService.cs:162`, called from the
   by-id fast path at `EntityQueryService.cs:130`) both decides whether the request is a plain key
   lookup and returns the navigations it must eager-load. The described behavior is unchanged:
   requested include flags no longer disqualify on their own, and only unsupported (cross-source)
   includes send the read back to the pipeline (`EntityQueryService.cs:185-188`).

## Revision (2026-10-01)
No decision or rationale changed; this records clarifications and refreshed citations from an ADR audit.

1. **`MaxPageSize` is clamped to the pipeline ceiling.** The resolved setting is now
   `Math.Clamp(settings?.MaxPageSize ?? 500, 1, EntityQueryPipeline.MaxUnboundedResultLimit)`
   (`Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs:64`), so a configured
   page size above 1000 or below 1 no longer reaches the pipeline, and `ApplyPaging` clamps to the same
   limit (`Source/Core/MMCA.Common.Application/Services/Query/EntityQueryPipeline.cs:278-281`).
2. **The column-narrowing projection is bounded.** Once the field-set projection cache holds
   `MaxCacheEntries` 512 entries (`Source/Core/MMCA.Common.Application/Services/QueryFieldService.cs:39`),
   a new field set skips server-side projection (`QueryFieldService.cs:298-299`) rather than growing the
   cache; the response is still shaped to the requested fields.
3. **Strongly typed identifiers filter without registration.** `ResolveStrategy` builds and memoizes a
   `StronglyTypedIdFilterStrategy` for an ADR-115 identifier column
   (`Source/Core/MMCA.Common.Application/Services/Filtering/QueryFilterService.cs:406-416`).
4. **Non-writable sparse fields are rejected at validation.** `InvalidEntityField` is raised in
   `ValidateFields` (`QueryFieldService.cs:517-523`); the projection only filters to writable properties
   (`QueryFieldService.cs:337`).

Citations in Decision, Rationale, Trade-offs and Related were rebased to their current lines
(`EntityControllerBase.cs`, `QueryFieldService.cs`, `QueryFilterService.cs`, `EntityQueryPipeline.cs`,
`EntityQueryService.cs`). Anchors inside the earlier Revision sections are left as recorded.

## Revision (2026-10-06)
No decision, rationale or behavior changed; this pass refreshes citations from an ADR audit.

1. **Anchors recorded in earlier Revision sections have moved.** They stay as recorded; the current
   locations are: the fast-path predicate `TryGetFastPathIncludes` is declared at
   `Source/Core/MMCA.Common.Application/Services/EntityQueryService.cs:196`, called from the by-id fast
   path at `:164`, and sends a read with unsupported includes back to the pipeline at `:219-222`;
   `EFReadRepository.GetAllForLookupAsync` applies `MaxUnboundedResultLimit` at
   `Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs:246`; the
   `MaxCacheEntries` cap is documented at `QueryFieldService.cs:328` and `:619`; the projection-cache
   skip is at `QueryFieldService.cs:302-303`, the writable-only projection at `:341`, and the
   non-writable `InvalidEntityField` rejection at `:559-561`.

Anchors in Decision and Trade-offs were re-verified against current source and rebased
(`EntityControllerBase.cs`, `QueryFieldService.cs`). Anchors inside the earlier Revision sections are
left as recorded.

## Revision (2026-10-21)
Re-verified against current source. The two controller bases, the dynamic query contract and the
pipeline bounds are unchanged; the create's 201 construction, the filter type list and the read
surface moved.

1. **The create resolves its own `Location`.** `CreateAsync`
   (`Source/Presentation/MMCA.Common.API/Controllers/AggregateRootEntityControllerBase.cs:80`)
   returns `Created(location, created)` (`:98`) instead of `CreatedAtRoute`. The location is
   `Url.Link(GetByIdRouteName, ...)` when that route resolves (`:94`), otherwise the new id
   appended to the request's collection path (`:96`), so a derived controller that does not
   declare the named route no longer turns a saved create into a 500 when the result executes
   (rationale at `:67-74`).
2. **The filter registry covers `Email`.** The built-in entries
   (`Source/Core/MMCA.Common.Application/Services/Filtering/QueryFilterService.cs:37-50`) now
   include `[typeof(Email)] = new ValueObjects.EmailFilterStrategy()` (`:50`); Decision item 4
   lists it.
3. **The CSV export is part of the inherited read surface.** `ExportAsync`
   (`Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs:257`) is a fifth
   `virtual` read. It pages at `MaxPageSize` (`:277`), stops at `MaxExportRows` (default
   100_000, `:472`), announces the ceiling in `X-Export-Row-Limit` (`:481`, appended at `:625`)
   and refuses an unscoped export with a 403 `Export.RowScopeRequired` (`:273-274`, `:487`)
   unless `AllowUnscopedExport` (`:508`) opts in. Trade-offs records it.
4. Anchors re-verified against current source: `AggregateRootEntityControllerBase.cs` class `:29`,
   `[HttpPost]` `:75`, `[Idempotent]` `:76`, `[HttpDelete("{id}")]` `:107`, `DeleteAsync` `:112`;
   `EntityControllerBase.cs` reads `:110`, `:158`, `:257`, `:320`, `:361`;
   `QueryFilterService.cs` registry `:34`, `ApplyFilters` `:81` and `:102`, `RegisterStrategy`
   `:65`, `ValidateFilters` `:166` and `:182`, `ResolveStrategy` `:413`,
   `StronglyTypedIdFilterStrategy.TryCreate` `:421`; `EntityQueryService.cs` `ValidateFilters`
   call `:304`, `MapToDTOs` `:361`, and (for revision 2026-09-07 item 3, left as recorded) the
   `LookupNameContract` check at `:394`; `EFReadRepository.GetAllForLookupAsync` applies
   `MaxUnboundedResultLimit` at
   `Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs:245`, with
   the other `Take` at `:288`.

## Revision (2026-10-26)
Re-verified against current source. No decision, rationale or behavior changed: the create still
resolves its own `Location` and returns `Created`, and the delete is still a `virtual` write. Only
the line anchors in `AggregateRootEntityControllerBase.cs` moved.

1. Anchors re-verified against current source:
   `Source/Presentation/MMCA.Common.API/Controllers/AggregateRootEntityControllerBase.cs` class
   `:29`, `GetByIdRouteName` `:57`, rationale remarks `:67-74`, `[HttpPost]` `:75`, `[Idempotent]`
   `:76`, `CreateAsync` `:80`, `Url.Link` `:93`, collection-path fallback `:95`,
   `Created(location, created)` `:97`, `[HttpDelete("{id}")]` `:106`, `DeleteAsync` `:111`
   (rebased in Decision item 2 and Trade-offs). Anchors inside the earlier Revision sections are
   left as recorded; the revision 2026-09-07 item 3 `LookupNameContract` check stays at the `:394`
   revision 2026-10-21 item 4 gives.

## Revision (2026-10-28)
Re-verified against current source. No decision, rationale or behavior changed. The fail-closed
value check of revision 2026-07-24 item 1 holds, but its count of implementing strategies is stale;
that section is left as recorded and the current set is stated here.

1. **Eight strategies implement `CanParseValue`, not six.** The default interface member returns
   `true` (`Source/Core/MMCA.Common.Application/Services/Filtering/IFilterStrategy.cs:44`). The
   private helper `ValidateValueParseable` checks it
   (`Source/Core/MMCA.Common.Application/Services/Filtering/QueryFilterService.cs:318`), called
   from `ValidateSingleFilter` at `QueryFilterService.cs:297` under `ValidateFilters`
   (`QueryFilterService.cs:182`), and the error it adds still names `ValidateFilters` as its source
   (`QueryFilterService.cs:323`). Seven built-in primitive strategies implement it: `StringFilterStrategy.cs:26`, `BoolFilterStrategy.cs:20`,
   `IntFilterStrategy.cs:25`, `LongFilterStrategy.cs:24`, `DateTimeFilterStrategy.cs:25`,
   `DecimalFilterStrategy.cs:24` and `GuidFilterStrategy.cs:21` (all under
   `Source/Core/MMCA.Common.Application/Services/Filtering/`), plus
   `StronglyTypedIdFilterStrategy.cs:34`. `EmailFilterStrategy`
   (`Source/Core/MMCA.Common.Application/Services/Filtering/ValueObjects/EmailFilterStrategy.cs:27`)
   does not implement it and so takes the default.
2. Anchors re-verified against current source: `IFilterStrategy.CanParseValue` default `:44`,
   `QueryFilterService.cs` value check `:318` and `Email` registry entry `:50`. The by-id fast path
   anchors recorded in revisions 2026-07-25 and 2026-09-07 stay as recorded; revision 2026-10-06
   item 1 already gives their current locations.

## Revision (2026-11-23)
Re-verified against current source. The two controller bases, the dynamic query contract, the
pipeline bounds and the fail-closed export are unchanged; the read base gained two opt-in routes and
the `EntityControllerBase.cs`, `QueryFieldService.cs` and `QueryFilterService.cs` anchors moved.

1. **Two opt-in GET routes sit on the read base.** `[HttpGet("cursor")]`
   (`Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs:403`,
   `GetCursorPageAsync` `:408`) returns a keyset page ordered by the sort column with `Id` as
   tie-break, and `[HttpGet("changes")]` (`:456`, `GetChangesAsync` `:461`) returns a change feed of
   upserts and tombstones ordered by `(LastModifiedOn, Id)`. Each exists only on a controller carrying
   its attribute through `[OptInAction]` (`SupportsCursorPagingAttribute` `:404`,
   `SupportsChangeFeedAttribute` `:457`), clamps the page size to `MaxPageSize` (`:419`, `:467`) and
   is scoped by `GetReadSpecificationAsync`. Both are `virtual`. Decision item 1 and Trade-offs record
   them.
2. Anchors re-verified against current source: `EntityControllerBase.cs` attributes `:30-32`, class
   `:33`, `MaxPageSize` `:58`, settings read `:62`, `Math.Clamp` `:63`, `[HttpGet]` `:106`, list read
   `:109`, list `fields` `:110` and include flags `:111-112`, `HandleFailure(result.Errors)` `:128`,
   `[HttpGet("paged")]` `:153`, paged read `:157`, paged include flags `:158-159`, sort parameters
   `:160-161`, paged `fields` `:162`, filter binder `:165`, `Math.Min` `:168`,
   `AppendPaginationHeader` `:187`, `[HttpGet("export")]` `:253`, `ExportAsync` `:258`, unscoped
   refusal `:274-275`, export page size `:278`, `[HttpGet("lookup")]` `:318`, lookup read `:321`,
   `[HttpGet("{id}")]` `:357`, by-id read `:362`, by-id `fields` `:366`, `DefaultMaxExportRows`
   `:513`, `ExportRowLimitHeaderName` `:522`, `ExportRowScopeRequiredErrorCode` `:528`,
   `AllowUnscopedExport` `:549`, header append `:681`;
   `Source/Presentation/MMCA.Common.API/Pagination/PaginationHeaderExtensions.cs:17` (`X-Pagination`);
   `Source/Core/MMCA.Common.Application/Settings/ApplicationSettings.cs:17` (`MaxPageSize` 500) and
   `:33` (`MaxExportRows` 100_000); `QueryFieldService.cs` `MaxCacheEntries` `:39`, `ApplySorting`
   `:162` and `:191`, `ApplyFieldSelection` `:290`, cache-full skip `:310-318`, writable-only
   projection `:358`, non-writable `InvalidEntityField` `:576-578`; `QueryFilterService.cs`
   `ApplyFilters` `:82` and `:103`, `RegisterStrategy` `:66`, `ValidateFilters` `:167` and `:183`,
   `ValidateValueParseable` call `:298` and declaration `:306`, `Filter.Value.Invalid` `:322` with
   source `nameof(ValidateFilters)` `:324`, `ResolveStrategy` `:413`. Anchors inside the earlier
   Revision sections are left as recorded.

## Revision (2026-11-30)
MMCA.Common v1.324.0 (`MMCA.Common/CHANGELOG.md:19`, `:37`). The generic surface and the query contract
are unchanged in shape; four places where a malformed or oversized request was silently reinterpreted
now answer 400, and the list order follows a specification when the request names none.

1. **`IN` is strict.** An `IN` value list is valid only when every item parses
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/FilterValueParser.cs:55-63`,
   `EveryItemParses` at `:78-82`); one unparseable item fails validation with `Filter.Value.Invalid`, the
   code `BETWEEN` already used (`.../Services/Filtering/QueryFilterService.cs:331-338`). Before this
   release at least one parseable item sufficed (the Revision (2026-10-28) records that rule) and the
   others were dropped, narrowing the result without telling the caller.
2. **Too many filters is an error, not a truncation.** `QueryFilterService.MaxFilters` is 50
   (`QueryFilterService.cs:42`), and `ValidateFilters` refuses a larger set as a whole, before any key is
   resolved, with `Filter.TooMany` (`:196-203`; translated at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Resources/ErrorResources.resx:202` and
   `ErrorResources.es.resx:202`). `QueryFilterModelBinder.MaxFilters` is the same constant
   (`.../MMCA.Common.API/ModelBinders/QueryFilterModelBinder.cs:34`), and the binder no longer drops the
   surplus, which widened the result past what the caller asked for.
3. **The strategy registry is frozen.** `RegisterStrategy` and its process-wide mutable registry are
   removed (no adopter); the built-in strategies are a `FrozenDictionary` fixed at type initialization
   (`QueryFilterService.cs:45-62`), and strongly typed identifier strategies are still built on first use
   and memoized, keyed by model CLR types only (`:68`, resolved at `:425`).
4. **`PagingMath.Clamp` returns a `PageWindow`.** `PageWindow(PageNumber, PageSize, Skip, Take)`
   (`.../Services/Query/PageWindow.cs:23`; `PagingMath.cs:33`) replaces the `(Skip, Take)` tuple, so the
   clamped page and size used for the pagination metadata come from the same computation as the skip.
5. **Sort precedence on a list read with a specification: the request wins.** The specification's
   `OrderBy` becomes `EntityQueryParameters.DefaultOrdering`
   (`.../Services/Query/EntityQueryParameters.cs:25`, set at `.../Services/Query/EntityQueryService.cs:329`)
   and applies only when the request sends no `sortColumn` (`.../Services/Query/EntityQueryPipeline.cs:250-261`);
   the request's paging pages the read and the specification's own `Skip`/`Take` does not, and
   `TotalCount` counts the filtered set before the page is taken (`EntityQueryService.cs:321-326`). A
   consumer list endpoint that passes a specification with `OrderBy` and no sort now returns that order.
   How the specification reaches the list read at all is ADR-055's Revision (2026-11-30).
6. **System.Linq.Dynamic.Core stays, deliberately** (decided 2026-11-30). Replacing it with hand-built
   expression trees was weighed and deferred: sorting resolves a DTO property through each query
   service's `DTOToEntityPropertyMap` and hands the result to Dynamic LINQ
   (`.../Services/Query/QueryFieldService.cs:204-214`, parsing config in
   `.../Services/Filtering/DynamicQueryConfig.cs`), and consumer maps hold free-form expressions, not only
   property paths: MMCA.Store maps `VariantCount` to `ProductVariants.Count()`, `ProductCount` to
   `Products.Count()` and `IsOutOfStock` to `(AvailableQuantity == 0)`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/ProductEntityQueryService.cs:34`,
   `.../Categories/CategoryEntityQueryService.cs:33`,
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Inventory/InventoryItemEntityQueryService.cs:35`).
   The package stays referenced (`MMCA.Common/Directory.Packages.props:95`,
   `MMCA.Common/Source/Core/MMCA.Common.Application/MMCA.Common.Application.csproj:29`). Revisit when no
   consumer map holds an expression, or when the maps move to typed expressions.
7. Marked in place: the Decision's `RegisterStrategy` sentence. The dated Revisions keep their wording.

## Revision (2026-12-06)
Re-verified against current source. The two controller bases, the dynamic query contract, the
pipeline bounds and the fail-closed export are unchanged. What moved: the column-narrowing claim is
scoped to the entity path, several "second overload" references no longer exist, the numeric filter
strategies are one generic class, and the query sources sit under `Services/Query/`.

1. **`fields` narrows columns on the entity path only.** When an `IEntityDTOProjector` is registered
   (`Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs:89`) and `CanProject`
   holds (`:709-712`), the list read runs `ExecuteProjectedAsync`
   (`Source/Core/MMCA.Common.Application/Services/Query/EntityQueryPipeline.cs:62`), which never
   calls `ApplyFieldSelection` (called only at `EntityQueryPipeline.cs:196` and `:234`), and
   `ValidateFields` adds the entity writability check only when the read is not projected
   (`EntityQueryService.cs:688-690`). Decision item 3 and Trade-offs now say so and point to
   ADR-055 for the projector path.
2. **No second overloads.** `QueryFilterService.ApplyFilters` is one method
   (`Source/Core/MMCA.Common.Application/Services/Filtering/QueryFilterService.cs:109`; the comment at
   `:103-106` rules out an overload that omits the field contract), `ValidateFilters` is one method
   (`:181`), and `QueryFieldService.ApplySorting` is one public method
   (`Source/Core/MMCA.Common.Application/Services/Query/QueryFieldService.cs:168`); the list read
   reaches it through the internal `ApplyListSorting` (`:214`), where the request's sort wins over a
   specification's default ordering (`:223-227`). Decision items 4 and 5 and Rationale are corrected.
3. **Six strategy classes implement `CanParseValue`.** The revision 2026-10-28 count (and the Status
   sentences naming `LongFilterStrategy` and seven primitive strategies) is stale and left as
   recorded: `IntFilterStrategy`, `LongFilterStrategy` and `DecimalFilterStrategy` no longer exist,
   and one `NumericFilterStrategy<TNumber>` (`.../Services/Filtering/NumericFilterStrategy.cs:23`,
   `CanParseValue` `:35`) is registered for int, long, decimal and their nullables
   (`QueryFilterService.cs:67-74`). The implementers are `StringFilterStrategy.cs:26`,
   `BoolFilterStrategy.cs:20`, `NumericFilterStrategy.cs:35`, `DateTimeFilterStrategy.cs:25`,
   `GuidFilterStrategy.cs:21` and `StronglyTypedIdFilterStrategy.cs:34`; the default member returning
   `true` is at `IFilterStrategy.cs:49`, and `EmailFilterStrategy`
   (`.../Services/Filtering/ValueObjects/EmailFilterStrategy.cs:27`) still takes it.
4. **Identifier strategies memoize apart from the built-ins.** `ResolveStrategy`
   (`QueryFilterService.cs:438`) checks the frozen `BuiltInStrategies` (`:61`), then builds through
   `StronglyTypedIdFilterStrategy.TryCreate` (`:446`) into the separate `IdentifierStrategies`
   dictionary (`:84`, `GetOrAdd` `:447`). Decision item 4 is corrected.
5. **The pipeline ceiling is a shared constant.** `MaxUnboundedResultLimit` (`EntityQueryPipeline.cs:25`)
   is `KeysetPageRequest.MaxPageSize`
   (`Source/Core/MMCA.Common.Shared/Abstractions/KeysetPagination.cs:27`, 1000); one of its three
   `Take` sites (`:95`) is on the projected path. Decision item 7 records it.
6. Anchors re-verified against current source (earlier Revision sections keep theirs as recorded;
   the current locations of anchors they cite are given here):
   `Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs` attributes `:31-33`, class
   `:34`, `MaxPageSize` `:59`, settings read `:63`, `Math.Clamp` `:64`, `[HttpGet]` `:107`, list read
   `:110`, list `fields` `:111` and include flags `:112-113`, `HandleFailure(result.Errors)` `:129`,
   `[HttpGet("paged")]` `:154`, paged read `:158`, paged include flags `:159-160`, sort parameters
   `:161-162`, paged `fields` `:163`, filter binder `:166`, `Math.Min` `:169`,
   `AppendPaginationHeader` `:188`, `[HttpGet("export")]` `:262`, `ExportAsync` `:267`, unscoped
   refusal `:288-289`, export page size `:292`, `[HttpGet("lookup")]` `:332`, lookup read `:335`,
   `[HttpGet("{id}")]` `:371`, by-id read `:376`, by-id `fields` `:380`, cursor route `:417` with
   `[OptInAction]` `:418`, remarks `:412-416`, `GetCursorPageAsync` `:422`, clamp `:433`, changes route
   `:470` with `[OptInAction]` `:471`, `GetChangesAsync` `:475`, clamp `:481`, `DefaultMaxExportRows`
   `:527`, `ExportRowLimitHeaderName` `:536`, `ExportRowScopeRequiredErrorCode` `:542`,
   `AllowUnscopedExport` `:603`, header append `:735`;
   `Source/Core/MMCA.Common.Application/Services/Query/QueryFieldService.cs` `MaxCacheEntries` `:39`
   (documented at `:417` and `:692`), `ApplyFieldSelection` `:362`, cache-full skip `:382` and `:389`,
   writable-only projection `:430`, non-writable `InvalidEntityField` `:632-634`, `ResolveSortExpression`
   `:306`, Dynamic LINQ hand-off `:177-183`;
   `Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs` `IEntityDTOMapper`
   parameter `:40`, `INavigationPopulator` `:41`, `DTOMapper` `:95`, `DTOToEntityPropertyMap` `:113`,
   `FieldContract` `:167` (revision 2026-09-07 item 1 cites a `Services/` path), `LookupNameContract`
   `:179` checked at `:448`, `TryGetFastPathIncludes` `:244` called at `:212`, `ValidateFilters` call
   `:353`, `DefaultOrdering` set at `:376` (paging and `TotalCount` comment `:368-373`), `MapToDTOs`
   `:415`; `EntityQueryPipeline.cs` class `:14`, PATH 2 `:52-56`, count before paging `:90-91`, PATH 1
   `:125-135`, `Take` `:95`, `:181`, `:230`, `ApplyPaging` `:272-281`, the `DefaultOrdering` sort wrapper
   `:250-261`; `QueryFilterService.cs` `MaxFilters` `:34`, registry `:61` with entries `:64-77`
   (`Email` `:77`), `Filter.TooMany` check `:192` (code `:195`, source `:197`),
   `ValidateValueParseable` call `:305` and declaration `:313`, `Filter.Value.Invalid` `:329` with source
   `nameof(ValidateFilters)` `:331`; `IFilterStrategy.cs` interface `:8`, `SupportedOperators` `:29`;
   `Source/Presentation/MMCA.Common.API/ModelBinders/QueryFilterModelBinder.cs` class `:25`,
   `MaxFilters` `:34`; `Filter.TooMany` resource at
   `Source/Presentation/MMCA.Common.API/Resources/ErrorResources.resx:211` and
   `ErrorResources.es.resx:211`; `.../Services/Query/PagingMath.cs:34` (`Clamp`);
   `Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs` `Take` `:246`
   and `:289`; `MMCA.Common/Source/Core/MMCA.Common.Application/MMCA.Common.Application.csproj:26`
   (System.Linq.Dynamic.Core reference); the v1.324.0 section of `MMCA.Common/CHANGELOG.md` at `:427`
   (`DefaultOrdering` entry `:457`).

## Revision (2026-12-08)
Re-verified against current source. The two controller bases, the dynamic query contract, the
filter strategy set (one `NumericFilterStrategy<TNumber>` plus five other classes implementing
`CanParseValue`) and the System.Linq.Dynamic.Core decision are unchanged. Only anchors moved.

1. Anchors re-verified against current source (earlier Revision sections keep theirs as recorded;
   the current locations of anchors they cite are given here): the System.Linq.Dynamic.Core
   `PackageVersion` (1.8.0) at `MMCA.Common/Directory.Packages.props:97` and its `PackageReference`
   at `MMCA.Common/Source/Core/MMCA.Common.Application/MMCA.Common.Application.csproj:26` (revision
   2026-11-30 item 6 cites `:95` and `:29`); `Filter.TooMany` at
   `Source/Presentation/MMCA.Common.API/Resources/ErrorResources.resx:211` and
   `ErrorResources.es.resx:211` (revision 2026-11-30 item 2 cites `:202`); the release is recorded
   under the `## [1.324.0] - 2026-11-30` heading of `MMCA.Common/CHANGELOG.md`, with the
   `EntityQueryParameters<TEntity>.DefaultOrdering` entry in that section (cited by heading, since
   the changelog grows at the top with every release and any line anchor into it drifts);
   `.../Services/Filtering/NumericFilterStrategy.cs:23` (`CanParseValue` `:35`), registered for int,
   long, decimal and their nullables at `QueryFilterService.cs:67-74`; the other `CanParseValue`
   implementers at `StringFilterStrategy.cs:26`, `BoolFilterStrategy.cs:20`,
   `DateTimeFilterStrategy.cs:25`, `GuidFilterStrategy.cs:21` and
   `StronglyTypedIdFilterStrategy.cs:34`, with the default member at `IFilterStrategy.cs:49`.

## Revision (2026-12-18)
Re-verified against current source. The route surface, the dynamic query contract, the filter
strategy set, the pipeline bounds and the System.Linq.Dynamic.Core decision are unchanged. What moved:
the generic delete is row-scoped, and a row scope can be declared once in DI for reads and writes.

1. **The generic delete honors the read scope** (v1.342.0). `DeleteAsync`
   (`Source/Presentation/MMCA.Common.API/Controllers/AggregateRootEntityControllerBase.cs:111`) calls
   `RefuseOutOfScopeWriteAsync` (`:115-119`, declared `:170`), which looks the entity up through
   `GetReadSpecificationAsync` and answers the failure `GET {id}` answers (404) without sending the
   command. A `null` specification costs no extra read (`:178-181`), and a controller whose writes are
   deliberately broader than its reads overrides `ScopeWritesToReadSpecification` (`:136`, default
   `true`). Decision item 2 records it.
2. **One registered scope serves reads and writes** (v1.343.0). `IEntityScopeProvider<TEntity,
   TIdentifierType>`
   (`Source/Core/MMCA.Common.Application/UseCases/Crud/Scoping/IEntityScopeProvider.cs:29`) declares
   the caller's row scope in DI. The default `GetReadSpecificationAsync`
   (`Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs:681-683`) returns the
   registered provider's scope, else `GetExportSpecification`
   (`Source/Presentation/MMCA.Common.API/Scoping/EntityReadScope.cs:40-48`). With a provider
   registered the controller pre-check is skipped (`AggregateRootEntityControllerBase.cs:144-145`) and
   `DeleteEntityHandler` loads the target through `EntityScope.LoadAsync`
   (`Source/Core/MMCA.Common.Application/UseCases/Crud/DeleteEntityHandler.cs:112-113`), so the scope
   applies whatever `ScopeWritesToReadSpecification` returns, and to a delete command sent from
   outside the controller too. Decision item 2 records it.
3. **The export refuses when no scope is supplied from either place.** The fail-closed check is on the
   resolved specification (`EntityControllerBase.cs:285-289`), so a registered provider satisfies it
   as a controller override does. Trade-offs is corrected.
4. Anchors re-verified against current source: the System.Linq.Dynamic.Core `PackageVersion` is 1.8.1
   at `MMCA.Common/Directory.Packages.props:97` (revision 2026-12-08 item 1 records 1.8.0), with its
   `PackageReference` still at
   `MMCA.Common/Source/Core/MMCA.Common.Application/MMCA.Common.Application.csproj:26`;
   `EntityControllerBase.cs` `ExportAsync` `:267`, unscoped refusal `:288-289`,
   `ExportRowScopeRequiredErrorCode` `:542`, `AllowUnscopedExport` `:603`, `GetExportSpecification`
   `:711`; `AggregateRootEntityControllerBase.cs` `[HttpPost]` `:75`, `[HttpDelete("{id}")]` `:106`.

## Revision (2026-12-24)
The routes, the paging limits and the filter syntax are unchanged. MMCA.Common v1.353.0 changes how the
controllers call the query service, what `fields=` does, and what a read reports about itself.

1. **One request object per read.** `IEntityQueryService.GetAllAsync` took eleven parameters and
   `GetByIdAsync` eight, and each new option broke every caller and every mock. They now take an
   `EntityListRequest` and an `EntityByIdRequest`, where a caller names only what it needs. `asTracking`
   left the service because no production caller asked for it (a specification still can), and
   `GetEntityByIdAsync` and `DTOMapper` left the interface: a handler that needs an entity reads the
   repository, and code that needs the mapper injects `IEntityDTOMapper`.
2. **`fields=` only trims the response.** `QueryFieldService.ApplyFieldSelection` is removed. It built the
   entity with nothing but the requested members, so `fields=` answered 500 for an entity with value
   objects or without a parameterless constructor, and the mapper worked on a half-filled entity. The
   entity is now read whole and the DTO is shaped after mapping. Two answers change for a client. A name
   that exists only as a sort alias answers 400, where it answered 200 with empty objects. A related
   record or a child list is empty unless `includeFKs=true` or `includeChildren=true` stands beside it
   (the by-id route already defaults `includeFKs` to true).
3. **Generic reads still skip the decorator pipeline, but not unseen.** They reach the service straight
   from a controller, so nothing named their SQL or measured them. The alternative, a query type and a
   handler for every entity and operation, is the per-entity code this layer exists to avoid. The service
   opens the same tag scope, histogram and profiler step a query handler gets. It writes no log line,
   because the controller already logs a failed read. A chart or an alert over all names of
   `cqrs.query.duration` counts more reads than before.
4. **Two statements an earlier release had overtaken are corrected.** Since v1.349.0 the cursor read takes
   the filter dictionary ([ADR-145](145-opt-in-cursor-paging.md)) and an enumeration column is filterable
   by member name without registration.

## Revision (2026-12-24): stored members (MMCA.Common v1.354.0)
A name that passed the response contract but that the entity only computes reached the database provider, which
cannot translate it, so the read answered 500. The list, paged, export, lookup and cursor reads now refuse it with
400: `Error.InvalidEntityField` for a sort column or a lookup's name property, `Filter.Property.NotFound` for a
filter, the answers an unknown name gets.

1. **The EF model decides, not the CLR property**
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.Columns.cs:16`). A property
   without a setter can be stored and a settable one can be ignored. A collection and a whole owned value object have
   no column of their own. A reference to another entity counts as stored.
2. **A mapped name is trusted for a sort or a filter.** A name in `DTOToEntityPropertyMap` is the service's own
   statement of what it reads, so it is not checked. A lookup's name property always is.
3. **A repository without a model answers as before.** `IReadRepository.HasNoColumn` has a default that refuses
   nothing (`Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs:299`).
