# Generic entity controllers and the dynamic query contract (ADR-034)

> Series: MMCA.Common · Article #28 (deep-dive) · Pillar P2 · Group G12 · Rubric §9 ·
> ADR-034, ADR-125, ADR-145 · Status: grounded in `Website/docs-src/adr/034-generic-entity-query-layer.md`,
> `Website/docs-src/adr/125-parameterized-sql-only.md`, `Website/docs-src/adr/145-opt-in-cursor-paging.md`,
> `EntityControllerBase.cs`, `AggregateRootEntityControllerBase.cs`, `EntityCsvExporter.cs`,
> `QueryFilterModelBinder.cs`, `EntityQueryService.cs`, `EntityQueryPipeline.cs`,
> `QueryFilterService.cs`, `IFilterStrategy.cs`, `QueryFieldService.cs`, `DynamicQueryConfig.cs`, `ApplicationSettings.cs`,
> `PaginationMetadata.cs`, `SupportsCursorPagingAttribute.cs`,
> `IRawSqlQueryExecutor.cs`, `RawSqlConventionTestsBase.cs`. No em dashes.

**Subtitle:** The write-once REST surface every entity inherits. How list, page, lookup, by-id, create, and delete come from two base classes, plus a bounded OData-lite query contract that is dynamic over the wire but never open SQL in the engine.

---

Here is a controller that looks fine until you have a second entity:

```csharp
[ApiController]
[Route("products")]
public sealed class ProductsController : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> GetAll(
        string? sort, string? dir, int page = 1, int size = 20,
        string? name = null, decimal? minPrice = null)   // ad-hoc filter params
    {
        var q = _db.Products.AsQueryable();
        if (name is not null) q = q.Where(p => p.Name.Contains(name));      // hand-rolled
        if (minPrice is not null) q = q.Where(p => p.Price >= minPrice);    // hand-rolled
        if (sort == "name")
            q = dir == "desc" ? q.OrderByDescending(p => p.Name) : q.OrderBy(p => p.Name);
        var items = await q.Skip((page - 1) * size).Take(size).ToListAsync();
        return Ok(items);   // no total count, no page-size cap, leaks the entity to the wire
    }
    // ... GetById, Create, Delete, each subtly different from CategoriesController
}
```

Now write `CategoriesController`, `OrdersController`, and twenty more. A different person writes each one in a different sprint. One paginates with `page`/`size`, the next with `pageNumber`/`pageSize`. One filters with `?name=`, another with `?nameContains=`. One returns a total count, most do not. One forgets the `Take` clamp entirely, so a query with no filter streams the whole table into memory. Each leaks its EF entity straight to JSON, so a column rename is a silent wire break. This is the single largest pile of boilerplate a modular monolith accumulates as it grows, and the pile drifts in shape with every commit.

A client cannot learn one query dialect and reuse it. It learns one per resource, defensively, and still gets surprised. And the day you want a uniform feature (a max page size, a filter operator, a sparse-fieldset projection) you are editing dozens of controllers by hand and missing some.

## Why it matters

Most entities need the same six things: list them, page through them, fetch a lightweight id/name list for a dropdown, get one by id, create one, delete one. That surface is so uniform that hand writing it per entity is pure repetition, and repetition without a single source of truth is how drift gets in. The shape that should be identical across a hundred entities ends up almost-identical, which is worse than identical because callers cannot rely on it.

There is also a safety dimension. A read endpoint with no upper bound on result size is one missing `Where` clause away from a full-table load that pins a database. A filter parameter assembled from raw client input is an injection and over-fetch surface. If those guards are the responsibility of each author, they are missing somewhere.

ADR-034 records the framework's opposite default: write the resource surface and the query contract once, on a base class, and let every entity inherit it. A concrete controller becomes a few lines that close the generic type parameters. The verbs, routes, filtering, sorting, pagination, field projection, include behavior, and the safety ceiling all come from the base. New entities cost almost nothing and cannot drift in shape.

## The MMCA answer: two base classes and an OData-lite contract

The read surface is `EntityControllerBase<TEntity, TEntityDTO, TIdentifierType>`. It is an `[ApiController]` with `[Route("[controller]")]` and `[ApiVersion("1.0")]`, and it exposes five GET routes that any entity inherits for free: `[HttpGet]` for the capped list, `[HttpGet("paged")]` for the filterable/sortable page, `[HttpGet("export")]` for a streamed CSV of the same filtered, sorted, projected rows, `[HttpGet("lookup")]` for an id/name dropdown collection (`CollectionResult<BaseLookup<TIdentifierType>>`), and `[HttpGet("{id}")]` for a single record. The same base declares two more GET routes that are opt-in rather than inherited: `[HttpGet("cursor")]`, a keyset page (ADR-145, covered below), and `[HttpGet("changes")]`, a change feed of upserts and soft-delete tombstones (ADR-144). Each exists only on a controller that carries its marker attribute; on every other controller the action is removed from the routing table and the API document.

The write surface is `AggregateRootEntityControllerBase<TEntity, TEntityDTO, TIdentifierType, TCreateRequest>`. It inherits the read surface and adds `[HttpPost]` create (returning `201 Created`) and `[HttpDelete("{id}")]` (returning `204 NoContent`). The create action is decorated `[Idempotent]`, so a retried POST carrying the same `Idempotency-Key` header replays the original response instead of creating a duplicate (ADR-017). The base resolves the 201's `Location` header before it returns: through the route named by `GetByIdRouteName` (`Get{EntityName}ById` by default) when a concrete controller declares one, and otherwise by appending the new id to the collection path the POST targeted, which is where the inherited `[HttpGet("{id}")]` answers. Naming the by-id route is therefore optional.

A third base, `CrudEntityControllerBase`, derives from the write surface and adds `[HttpPut("{id}")]` update, conditional on `If-Match` and also `[Idempotent]` (ADR-099). This article stays on the two bases it extends.

A concrete controller needs only the constructor. The one below also names its by-id route, which is optional, so its `Location` resolves through the named route:

```csharp
[Route("products")]
public sealed class ProductsController(
    IEntityQueryService<Product, ProductDTO, int> queryService,
    ICommandHandler<CreateProductRequest, Result<ProductDTO>> createHandler,
    ICommandHandler<DeleteEntityCommand<Product, int>, Result> deleteHandler,
    ILogger<EntityControllerBase<Product, ProductDTO, int>> logger)
    : AggregateRootEntityControllerBase<Product, ProductDTO, int, CreateProductRequest>(
        queryService, createHandler, deleteHandler, logger)
{
    // Optional: with this name present, POST links its Location through the GetProductById route.
    [HttpGet("{id}", Name = "GetProductById")]
    public override Task<ActionResult<ProductDTO>> GetByIdAsync(
        int id, bool includeFKs = true, bool includeChildren = false,
        [FromQuery] string? fields = null, CancellationToken cancellationToken = default)
        => base.GetByIdAsync(id, includeFKs, includeChildren, fields, cancellationToken);
}

// GET, GET /paged, GET /export, GET /lookup, POST, and DELETE /{id} are inherited
// unchanged, and GET /{id} keeps the base behavior under its new name, with filter,
// sort, page, and field projection on the read routes and idempotent create on the write route.
```

What that inheritance buys is a uniform query contract on every list and detail route:

- **Sparse fieldsets.** A comma-separated `fields` query parameter drives a server-side projection. `QueryFieldService.ApplyFieldSelection` builds a `MemberInit` expression that selects only the requested writable properties, so only those columns leave the database, and the compiled expression is cached per entity type and field set so a repeated `fields=` request does not rebuild the tree. That cache is capped at 512 entries, since the field set is client-supplied; past the cap a request skips server-side projection instead of growing the cache further, though the response body is still trimmed to the requested fields. Every requested name must resolve to a field the DTO declares, so an entity-only name is refused. When the read materializes entities and then maps them, each name must also be a writable entity property, so read-only and computed properties are rejected at validation on that path, since its projection needs setters; on the projection-pushdown path described below only the DTO check applies.
- **Dynamic per-type filtering.** The paged route binds `Dictionary<string, (string Operator, string Value)> filters` through `[ModelBinder(typeof(QueryFilterModelBinder))]`. The binder parses `?filters[Name].operator=contains&filters[Name].value=shirt` style keys into the dictionary, case-insensitively. It silently drops an entry with no operator, or with no value for an operator that compares against one; `IS EMPTY` and `IS NOT EMPTY` take no value, so a grid sends the operator alone and the entry stands. It does not trim the count: every complete entry reaches validation. `QueryFilterService.ApplyFilters` then resolves one `IFilterStrategy` per property CLR type from a strategy registry (string, bool, int, long, DateTime, decimal, Guid and their nullables, plus the `Email` value object, out of the box, and for a strongly typed identifier column (ADR-115) a strategy built on first use and memoized beside the built-ins, so adopting identifier wrappers needs no registration call), and each built-in strategy declares its operator set through `SupportedOperators`. This is the load-bearing constraint: filtering is dynamic over the wire but it is not free-form expression evaluation. Every property routes through a registered strategy, and `QueryFilterService.ValidateFilters` rejects, before the database is touched, a request carrying more than 50 filters (`MaxFilters`, refused whole as `Filter.TooMany` before any key is resolved, since dropping the surplus would silently widen the result set), a key the DTO does not declare (or a dotted path the server did not map), a resolved path deeper than three navigation segments, an unknown property, an unsupported operator, and a value the strategy cannot parse. The strategy set is closed: `IFilterStrategy` is internal, so only the framework's own strategies implement it, and `SupportedOperators` is a required member, so the operator check applies to every filter. The value check is per strategy: `CanParseValue` defaults to `true`, and the built-in `Email` strategy, which compares the raw text, takes that default, so an email filter value is not checked at validation.
- **Sort.** `sortColumn` and `sortDirection` feed `QueryFieldService.ApplySorting`, an `OrderBy("<col> ascending|descending")` over the entity property the DTO name maps to. On a paginated query the pipeline appends `Id ascending` as a final tie-break key, so `Skip`/`Take` runs over a total order even when the requested sort column has duplicates.
- **Pagination and the `X-Pagination` header.** The paged route clamps the requested page size with `Math.Min(pageSize, MaxPageSize)`. `MaxPageSize` reads `ApplicationSettings.MaxPageSize` through `IOptions<ApplicationSettings>`, falls back to 500, and is itself clamped to the range 1 to `EntityQueryPipeline.MaxUnboundedResultLimit` (1000), so a configured value above 1000 has no effect and the pagination metadata never promises a page size the pipeline does not serve. The pagination metadata (total count, page size, current page) is serialized into the `X-Pagination` response header as JSON, and the same metadata also travels in the body: the action returns the whole `PagedCollectionResult`, which carries `paginationMetadata` beside the items, so a client can read either.
- **A streamed CSV export.** `[HttpGet("export")]` reuses the same filter, sort, and `fields` contract and writes rows to the response body a page at a time, so the file never lands in memory. Row scoping is fail-closed: the export reads through the same `GetReadSpecificationAsync` hook as the list routes, and when that hook resolves to no specification the request is refused with a 403 (`Export.RowScopeRequired`) before anything is queried, unless the controller opts in through `AllowUnscopedExport`. It stops at `MaxExportRows` (`ApplicationSettings.MaxExportRows`, where an unset, zero, or negative value falls back to 100,000), announces that ceiling up front in an `X-Export-Row-Limit` header, and ends a truncated file with a trailing marker row: headers are frozen the moment the first body byte is flushed, so the marker is the only signal still writable once the export is under way. It takes no `includeChildren` parameter, since a child collection has no faithful representation in a flat CSV cell, and its column set drops every DTO property that cannot render as a scalar cell (a binary row version, a collection), refusing a `fields=` request that names one. A controller whose DTO computes a scalar from a loaded navigation (a count of children, a parent's name) loads it through the `ExportIncludeChildren` and `ExportIncludeFKs` overrides, both `false` by default.
- **A last-resort ceiling.** Independent of the API clamp, `EntityQueryPipeline.MaxUnboundedResultLimit = 1000` caps any unpaginated query with `query.Take(MaxUnboundedResultLimit)`. Even a direct service caller who omits pagination entirely cannot trigger an unbounded full-table load.
- **Two include paths.** `includeFKs` and `includeChildren` select navigation loading, and `EntityQueryPipeline` runs one of two strategies. PATH 1 handles source-supported includes via EF Core `.Include()` translated to SQL (forcing split-query when a child collection is included, so pagination does not truncate the JOIN-expanded rows). PATH 2 handles includes the source cannot JOIN by materializing the page first, then batch-loading related data via an `INavigationPopulator` (the cross-source loader of ADR-002).

Under all of this sits `EntityQueryService`, which validates the parameters up front, runs the pipeline, and by default projects the materialized entities to DTOs through an injected `IEntityDTOMapper` (the manual mapping of ADR-001). A module that registers an `IEntityDTOProjector` gets projection pushdown on list reads instead: a second constructor takes the projector, and when the read is untracked and every requested include is source-supported, the provider selects the DTO's columns directly and the mapper is never involved. On that path the server-side `fields` projection is not applied, so the selected columns are the DTO's and `fields` trims the response after the read. Every action returns a `Result`, and a failure flows through `HandleFailure(result.Errors)` into the same RFC 9457 Problem Details shape the rest of the API uses (ADR-013). The wire speaks DTO names; the engine speaks entity names; a per-service `DTOToEntityPropertyMap` translates between them for filtering and sorting.

## Cursor paging, opt-in beside the offset page

The offset page has two weaknesses a scrolling client feels. Page 37 costs the database a scan of the 36 pages before it, and a row inserted ahead of the reader's position shifts every later row by one, so "load more" over offsets can show a row twice or skip one. ADR-145 answers both with a keyset read that sits beside `paged` rather than replacing it, because a server-paged grid still needs page numbers and a total.

The read is `GetCursorPageAsync`, answering `GET {controller}/cursor?sortColumn=&sortDirection=&cursor=&pageSize=`, and it exists only on a controller that carries `[SupportsCursorPaging]`. The action is declared on the base with an internal `[OptInAction(typeof(SupportsCursorPagingAttribute))]` convention that removes it from the application model unless the controller opts in, so a controller without the marker has no route and an unchanged API document. The marker is inherited, so putting it on an abstract base opts in a whole family of controllers.

- **One validated sort column plus an `Id` tie-break.** `sortColumn` is checked against the same response contract and `DTOToEntityPropertyMap` as the list read, and the order is `(sortKey, Id)` with the tie-break always ascending; no sort column pages by `Id` alone. `sortDirection` must be empty, `asc` or `desc`, and anything else is a 400 before the read runs.
- **An opaque cursor.** The cursor is a versioned base64url token holding the last row's sort value and `Id`. A malformed one is a 400, never a silent first page. It is opaque by contract, not by cryptography: it carries only values the caller already received.
- **No total.** The read takes one row more than the page, and that probe row is what decides whether `NextCursor` is null. There is no count query, no `X-Pagination` header, no `fields` projection, no includes and no filter dictionary: the keyset read takes the controller's `GetReadSpecificationAsync` scope and nothing else.
- **The same ceiling.** The page size is clamped by the same `Math.Min(pageSize, MaxPageSize)` as the paged route.

MMCA.Helpdesk is the only adopter: its `TicketsController` carries the marker, and its ticket list requests `Tickets/cursor?sortColumn=id&sortDirection=desc`, then passes back each `NextCursor` until the server returns none. Neither MMCA.ADC nor MMCA.Store opts in, so their API documents carry no cursor route.

The trade is explicit. A cursor client cannot jump to page N or show a total. A cursor does not record its sort, so a client keeps `sortColumn` and `sortDirection` fixed for the life of one. The seek is only as cheap as the index behind the sort column: sorting by `Id` rides the primary key, and nothing creates an index for any other column. A custom query service that does not derive from `EntityQueryService` must also implement `GetPageByCursorAsync`, or the endpoint answers 500.

## The line where the user's value stops being code

There is one more constraint under all of this, and it is the one that decides whether a
user-supplied filter DSL is a good idea or a liability. When a strategy builds its predicate, the
property name is interpolated into the expression string but **the user's value never is**:

```csharp
"CONTAINS" => query.Where(DynamicQueryConfig.Parameterized, $"{property}.Contains(@0)", value),
"EQUALS" => query.Where(DynamicQueryConfig.Parameterized, $"{property} == @0", value),
```

The asymmetry is deliberate. `property` has already survived `ValidateFilters`, so it is a name from
a known allow-list rather than user text. `value` is arbitrary user input, and it is passed as the
`@0` argument, never concatenated into the predicate.

That alone is the injection story, but the `DynamicQueryConfig.Parameterized` part is the half most
teams miss. System.Linq.Dynamic.Core defaults `UseParameterizedNamesInDynamicQuery` to `false`, which
turns each `@0` argument into a `ConstantExpression`. EF inlines constants. So with the default
config, `filters["Name"] = ("EQUALS", "Widget")` emits:

```sql
WHERE [Name] = 'Widget'
```

A distinct SQL string per distinct filter value. Every search term a user types costs its own SQL
Server plan-cache entry and misses EF's compiled-query cache on the way in. The filter DSL you built
for convenience quietly becomes a plan-cache eviction engine, and the symptom is not a slow query,
it is the whole instance getting slower as the cache churns.

Flipping the flag on makes the value reachable through a member access instead, so EF parameterizes
it and one plan serves every value. The config is a single shared static, because building a
`ParsingConfig` per call would reintroduce the parse cost it exists to avoid.
`QueryParameterizationTests` guards it by sampling the emitted SQL: string `EQUALS`, string
`CONTAINS`, an int comparison, two values of one filter producing identical SQL, and sorting. It does
not walk the strategy registry, so a new strategy that forgets the config is outside what it
checks.

This is worth internalizing as a general shape: the same change bought both a closed injection
surface and a fixed plan-cache hit rate, because both problems have the same root cause, which is a
user's value ending up in the text of a query instead of beside it.

## The same rule for hand-written SQL

The filter DSL is not the only path from a caller's value to the database. Some reads need a window
function, a recursive CTE, or a vendor-specific operator that LINQ cannot express, and ADR-125 gives
those exactly one door: `IRawSqlQueryExecutor`. Its two methods, `QueryAsync<T>` and
`QuerySingleOrDefaultAsync<T>`, accept a `FormattableString` and nothing else. The provider turns
every interpolation hole into a command parameter, and a concatenated statement is a plain `string`
that does not compile against either method:

```csharp
// Compiles: customerId becomes a command parameter, and the statement text stays stable.
var count = await rawSql.QuerySingleOrDefaultAsync<int>(
    $"SELECT COUNT(*) FROM Orders WHERE CustomerId = {customerId}", cancellationToken);

// Does not compile: concatenation produces a string, not a FormattableString.
// await rawSql.QueryAsync<OrderRow>("SELECT * FROM Orders WHERE Name = '" + name + "'");
```

The signature closes the door it owns, but it cannot stop module code from calling EF Core directly,
where `FromSqlRaw`, `SqlQueryRaw`, `ExecuteSqlRaw`, and `ExecuteSqlRawAsync` take a plain string and
sit one word away from their parameterizing twins. So the ban is a fitness test rather than a
guideline: `RawSqlConventionTestsBase.ModuleCode_UsesParameterizedSqlOnly` scans the source of every
mapped module, fails on any of those four members, and names `FromSql`/`SqlQuery`/`ExecuteSql` or
`IRawSqlQueryExecutor` as the replacement in its failure message, so the test output is the
instruction. A scan that finds no module directories fails instead of passing vacuously. MMCA.Store
subclasses the base with its own architecture map and an explicitly empty `AllowedFiles` list, so
every new raw call site in the store fails its architecture test suite. The root cause is the one above: the value
belongs beside the query text, never inside it, and plan reuse comes with it.

The limits are worth stating. `FormattableStringFactory.Create` can still wrap an already-concatenated
string, so the contract blocks the careless path rather than proving safety. The test is a textual
scan of exactly four member names, so SQL reaching the database through raw ADO.NET or a micro-ORM is
outside it. And the executor is relational only: a host whose default source is Cosmos DB has no
registration, so a service that injects the interface there fails to resolve: at container build in
Development, where the default host validates the container, and on first resolution elsewhere.

## Trade-offs, honestly

A generic, dynamically queryable contract coupled to the entity model is a real trade against narrow bespoke endpoints. ADR-034 names the costs rather than hiding them.

- **The wire contract tracks the response contract.** A client sort or filter key must name a field the DTO declares (the default `FieldContract` is `QueryFieldContract.For<TEntityDTO>()`), so a DTO change is an API change by default, and an entity column the DTO does not expose is not addressable from the wire. The server-authored `DTOToEntityPropertyMap` is the escape hatch that decouples the two: a subclass overrides the map to point a DTO field name (`CategoryName`) at an entity path (`Category.Name`), and the wire name stops moving with the column. Overriding `FieldContract` with `null` resolves client names against the entity instead, which is a deliberate opt-out, not a default.
- **Dynamic filtering is an injection and over-fetch surface, and it is bounded, not open.** Arbitrary client-supplied property/operator/value triples are an attack surface. The framework bounds it in layers: `ValidateFilters` refuses a request carrying more than 50 filters, a key outside the DTO contract, a dotted path the server did not author, a path deeper than three navigation segments, an unsupported operator, and an unparseable value, all as a 400 before any query runs; each type is filtered only by its strategy from a closed, framework-internal `IFilterStrategy` set rather than free-form expression evaluation; and `MaxUnboundedResultLimit` caps rows. The value check is only as strict as the strategy: every strategy declares its operators, but the built-in `Email` strategy leaves the value check at its permissive default. This is per-type strategy filtering, deliberately narrower than full OData.
- **The create `Location` takes one of two shapes.** `CreateAsync` resolves the header before it returns `Created`: an absolute link through the route named by `GetByIdRouteName` when that route resolves, otherwise a host-relative path built from the collection the POST targeted plus the new id. A controller that only closes the type parameters still answers a working 201, but which shape its clients see depends on whether the derived controller declared the named route, and a controller that names its by-id route differently has to override `GetByIdRouteName` to keep the absolute form.
- **Generic endpoints are less self-documenting than bespoke ones.** One uniform shape per entity is consistent but conveys less domain intent than a named, purpose-built endpoint. The filter-key syntax and operator names are learned once across the API rather than read off each endpoint.
- **Opting out means overriding, not abandoning.** All seven reads and both writes are `virtual`. A controller that needs bespoke behavior overrides the specific action and keeps the rest, but the five default reads are opt-out, not opt-in: you inherit them whether or not you wanted every route. Only the cursor page and the change feed run the other way, absent until a controller carries their marker.

## Apply this even without MMCA

The pattern ports to any stack where you expose more than a handful of CRUD resources:

1. **Put the CRUD shape on a generic base and close the type parameters per entity.** The verbs, routes, and response shapes belong in one place, inherited, not copied. A new entity should be a few lines, not a new file of near-duplicate actions.
2. **Parse filter, sort, and page once into a typed structure.** A single model binder that turns a structured query string into a `(property, operator, value)` dictionary beats per-action parameter lists that drift in name and semantics.
3. **Filter through a per-type strategy registry with validated operators.** Resolve a strategy by the property's CLR type and validate the operator up front. That is dynamic without being arbitrary, and it keeps free-form expression evaluation (the injection risk) out of the engine.
4. **Always cap an unpaginated read.** A last-resort `Take(N)` ceiling in the query pipeline, independent of any API page-size clamp, means a forgotten pagination clause degrades to a bounded result instead of a database-pinning full scan.
5. **Mediate the wire contract through a DTO and a name map.** Projecting entities straight to JSON couples your API to your schema. A DTO plus a DTO-to-entity property map lets a column rename stay an internal change instead of a breaking one.

---

**What we covered:** why hand writing a list/paged/by-id CRUD controller plus ad-hoc filter/sort/paging parsing per entity is the bulk of a monolith's boilerplate and drifts in shape, and how MMCA.Common answers with two base classes (`EntityControllerBase` for the five default reads plus two opt-in ones, `AggregateRootEntityControllerBase` for idempotent create and delete, with the base resolving the create response's `Location` itself) over a shared `EntityQueryService` and `EntityQueryPipeline`, plus a bounded OData-lite query contract: sparse `fields` projection, `QueryFilterModelBinder` plus per-type `IFilterStrategy` filtering with up-front validation, sort, an `X-Pagination` header with a `MaxPageSize` clamp, a streamed CSV export bounded by `MaxExportRows`, a `MaxUnboundedResultLimit` ceiling, and a two-path include strategy, composing with manual DTO mapping (ADR-001), navigation populators (ADR-002), the Result edge (ADR-013), and idempotency (ADR-017); an opt-in keyset cursor page behind `[SupportsCursorPaging]` with one validated sort column, an `Id` tie-break, an opaque cursor and no total (ADR-145); and hand-written SQL held to the same parameterize-the-value rule by the `FormattableString`-only `IRawSqlQueryExecutor` and a fitness test that bans EF's raw-string members (ADR-125).

**Next in the series:** resource-ownership authorization, the row-level axis that decides not just what a caller may do but which rows they may touch.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the 2-minute ADR-034 behind this pattern, or `dotnet add package MMCA.Common.API` and try it.*
- ⭐ Repo: `https://github.com/ivanball/MMCA.Common`
- 📄 ADR-034 (generic entity query layer): `Website/docs-src/adr/034-generic-entity-query-layer.md` in the docs site.

*Tags: .NET, C Sharp, Web API, Software Architecture, Programming*

*Notes: 2026-12-11 refresh against MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:14`), audit run wf_8bed0277-173. Paths are under `MMCA.Common/` unless stated. Substance changes this pass, each re-read in source this run: (1) the filter cap. `QueryFilterModelBinder.MaxFilters` only aliases `QueryFilterService.MaxFilters` (`Source/Presentation/MMCA.Common.API/ModelBinders/QueryFilterModelBinder.cs:34`, doc `:27-33`: the binder keeps every complete entry); the cap is `QueryFilterService.MaxFilters = 50` (`Source/Core/MMCA.Common.Application/Services/Filtering/QueryFilterService.cs:34`, rationale `:27-33`) and `ValidateFilters` (`:181`) refuses an over-cap request whole as `Filter.TooMany` before any key is resolved (`:191-198`). The prior "at most 50 honored, surplus dropped" was wrong; the filter bullet's binder sentence and `ValidateFilters` list and the bounded-filtering Trade-offs bullet follow. (2) Incomplete entries. The binder removes an entry only when `IsIncomplete` holds (`QueryFilterModelBinder.cs:68-77`, predicate `:89-91`), and `IS EMPTY` / `IS NOT EMPTY` stand with no value (`IsValueLessOperator` `:99-105`, doc `:16-18`). (3) The strategy contract. `IFilterStrategy` is `internal` with a fixed strategy table (`Services/Filtering/IFilterStrategy.cs:4-8`), `SupportedOperators` is a required, non-nullable member (`:29`) checked unconditionally (`QueryFilterService.cs:480`, value check gated on it `:323-326`), and `CanParseValue` defaults to `true` (`IFilterStrategy.cs:49`, raw-text e-mail note `:45-46`). The prior "`SupportedOperators` defaults to `null`" and "a custom strategy must opt into both" no longer match source and are removed. `EmailFilterStrategy` (`Services/Filtering/ValueObjects/EmailFilterStrategy.cs:27`) declares operators (`:35`) and has no `CanParseValue`. Anchors re-read this run and corrected in place below: the binder, the built-in registry (`QueryFilterService.cs:61-78`, `Email` `:77`), the identifier strategies (`:84`, doc `:80-83`), `ResolveStrategy` (`:438-449`, `StronglyTypedIdFilterStrategy.TryCreate` and memoization `:446-447`, doc `:431-437`), `ApplyFilters` `:109`, `ValidateFilters` `:181`.
2026-11-25 refresh, re-verified 2026-11-25 against MMCA.Common v1.319.0 (`MMCA.Common/FACTS.md:14`). Substance changes that pass, each read in source this run: (1) the read routes. `EntityControllerBase.cs` keeps the five default GETs (`[HttpGet]` `:106`, `paged` `:153`, `export` `:253`, `lookup` `:318`, `{id}` `:357`) and declares two opt-in GETs: `[HttpGet("cursor")]` `:403` gated by `[OptInAction(typeof(SupportsCursorPagingAttribute))]` `:404`, action `GetCursorPageAsync` `:408`, and `[HttpGet("changes")]` `:456` gated by `SupportsChangeFeedAttribute` `:457`, action `GetChangesAsync` `:461`; seven `public virtual` reads (`:109`, `:157`, `:258`, `:321`, `:362`, `:408`, `:461`); ADR-034 records them (`034-generic-entity-query-layer.md:26`, `:58-63`, `:189`, Revision (2026-11-23) `:406-414`). The route paragraph, the write-surface "inherits" sentence, the opt-out Trade-offs bullet and the summary follow. (2) The new section "Cursor paging, opt-in beside the offset page" (a user-approved ADR-145 fold-in): `SupportsCursorPagingAttribute` (`Source/Presentation/MMCA.Common.API/Pagination/SupportsCursorPagingAttribute.cs:14`, `Inherited = true` `:13`, route and unchanged API document `:4-7`, 500 for a query service without `GetPageByCursorAsync` `:10-11`); direction check `EntityControllerBase.cs:415-417`, clamp `:419`, `desc`-only `:420`, read scope `:422`, `KeysetPageRequest` `:424-427`, thin-read remarks (no total, no header, no projection, no includes, no filter dictionary) `:399-401`. The keyset internals (sort-column validation, `(sortKey, Id)` order with an ascending tie-break, versioned base64url cursor, 400 on a malformed cursor, the probe row, no index created, a cursor not recording its sort) rest on ADR-145's anchors (`Website/docs-src/adr/145-opt-in-cursor-paging.md:51-72`, Trade-offs `:124-145`, Revision (2026-11-23) `:182-202`), not re-read in `KeysetQueryBuilder.cs`/`EFReadRepository.cs`/`KeysetPagination.cs` this run. Adopter: `MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.API/Controllers/TicketsController.cs:49`; a Grep for `[SupportsCursorPaging` and `[SupportsChangeFeed` under `MMCA.ADC/Source` and `MMCA.Store/Source` returned nothing; the Helpdesk request shape is from ADR-145 `:170-176`. (3) The pagination body: `Response.AppendPaginationHeader(page.PaginationMetadata)` `EntityControllerBase.cs:187` then `Ok(page)` `:188`, and `PagedCollectionResult` carries `[DataMember(Order = 2)] PaginationMetadata` with no ignore attribute (`Source/Core/MMCA.Common.Shared/Abstractions/PaginationMetadata.cs:138-139`); the prior "body stays just the items" was wrong. (4) The export: no `includeChildren` parameter (`EntityControllerBase.cs:258-264`), the page query passes `includeFKs: includeFKs || ExportIncludeFKs` and `includeChildren: ExportIncludeChildren` (`:283-284`), `ExportIncludeChildren` `:557` and `ExportIncludeFKs` `:564` both default `false`, rationale and the dropped non-scalar columns with the `fields=` refusal (`:222-229`, check `:266-268`). (5) The filter registry: built-ins `Source/Core/MMCA.Common.Application/Services/Filtering/QueryFilterService.cs:61-78` (`Email` `:77`, re-anchored 2026-12-11), the strongly typed identifier fallback in `ResolveStrategy` (`:438-449`, `StronglyTypedIdFilterStrategy.TryCreate` and memoization `:446-447`, doc `:431-437`, re-anchored 2026-12-11). (6) `EmailFilterStrategy` (`Services/Filtering/ValueObjects/EmailFilterStrategy.cs:27`) declares `SupportedOperators` (`:35`) and has no `CanParseValue`, so it takes the default (`IFilterStrategy.cs:49`, re-anchored 2026-12-11; recorded at ADR-034 `:25`, `:388-401`); the filter bullet and the bounded-filtering Trade-offs bullet follow. (7) The Store raw-SQL enforcement is a failing architecture test, not a compile error (`Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/RawSqlConventionTestsBase.cs:66-67`, `ArchitectureAssert.NoViolations` `:91-95`). Ledger correction: Store's `ProductsController` (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ProductsController.cs:47`, base `:55`) names no by-id route and has no `GetByIdAsync` override (its GETs are `:78`, `:106`, `:122`), so it uses the `CollectionMemberPath` fallback; the illustrative `ProductsController` block is unchanged because it shows the optional named-route shape, not Store's file.
Controllers (re-read this run). `EntityControllerBase<TEntity, TEntityDTO, TIdentifierType>` (`Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs:33`) with `[ApiController]`/`[Route("[controller]")]`/`[ApiVersion("1.0")]` (`:30-32`). `[HttpGet]` (`:106`, action `GetAllAsync` `:109`, capped at `pageSize: MaxPageSize` `:123`), `[HttpGet("paged")]` (`:153`, action `:157`), `[HttpGet("export")]` (`:253`, action `ExportAsync` `:258`), `[HttpGet("lookup")]` returning `CollectionResult<BaseLookup<TIdentifierType>>` (`:318`, `:321`), `[HttpGet("{id}")]` (`:357`, action `:362`). `MaxPageSize` is `Math.Clamp(settings?.MaxPageSize ?? 500, 1, EntityQueryPipeline.MaxUnboundedResultLimit)` (`:63`); `Math.Min(pageSize, MaxPageSize)` (`:168`); `HandleFailure(result.Errors)` (`:185`, logging override `:485`); `EntityName` is `typeof(TEntity).Name` (`:91`). Export: `[ModelBinder(typeof(QueryFilterModelBinder))]` filters (`:263`); fail-closed scoping via `GetReadSpecificationAsync` (`:271-275`, remarks `:232-239`), `ExportRowScopeRequiredErrorCode = "Export.RowScopeRequired"` (`:528`), `AllowUnscopedExport` default `false` (`:549`); `MaxExportRows` with zero-or-less treated as unconfigured (`:78-85`), `DefaultMaxExportRows = 100_000` (`:513`); `ExportRowLimitHeaderName = "X-Export-Row-Limit"` (`:522`); export page size `Math.Max(1, MaxPageSize)` (`:278`); handed `Response.Body` (`:280-281`); frozen-headers rationale (`:213-219`). Carried from the 2026-10-29 pass and confirmed by this run's audit, not re-anchored here: `ApplicationSettings.cs:17` and `:33`, `EntityCsvExporter.cs` (class `:17`, begin callback `:160`, flushes `:212`/`:220`, marker `:357`), `AggregateRootEntityControllerBase.cs` (class `:29`, `GetByIdRouteName` `:57`, `[HttpPost][Idempotent]` `:75-76`, `CreateAsync` `:80`, `Url.Link`/`CollectionMemberPath` `:93-95`, `Created` `:97`, `[HttpDelete("{id}")]` `:106`, `DeleteAsync` `:111`, `NoContent()` `:119`), `QueryFilterModelBinder.cs` (class `:25`, `MaxFilters` alias of `QueryFilterService.MaxFilters` `:34`, case-insensitive dictionary `:42`, incomplete entries removed `:71-77` via `IsIncomplete` `:89-91`; re-anchored 2026-12-11).
Query layer (anchors from this run's audit, `findings/28.json`). `QueryFieldService.cs`: `ApplySorting` `:162`/`:191`, `ApplyFieldSelection` `:290`, `CanWrite` `:358`, `MemberInit` `:373`. `QueryFilterService.cs`: `ApplyFilters` `:109`, `ValidateFilters` `:181`, over-cap refusal `:191-198` (re-anchored 2026-12-11; registry and `ResolveStrategy` re-read this run, above). `EntityQueryService.cs`: `ValidateFields` `:638-646`, `CanProject` `:664-667`. `EntityQueryPipeline.cs` (`MaxUnboundedResultLimit = 1000`, `PaginationTieBreakProperty = "Id"`, PATH 1 / PATH 2, `AsSplitQuery`), `DynamicQueryConfig.cs`, the two quoted `StringFilterStrategy.cs` lines and `QueryParameterizationTests` were confirmed by the audit; their 2026-10-29 anchors are not re-stated here.
ADR-125 fold-in. `Website/docs-src/adr/125-parameterized-sql-only.md` (status `:4`, revisions through 2026-11-23 `:174-300`). `RawSqlConventionTestsBase` (`Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/RawSqlConventionTestsBase.cs:32`): `AllowedFiles` default empty (`:40`), `ModuleCode_UsesParameterizedSqlOnly` (`:66-67`), vacuous-scan failure (`:71-73`), file-name allow-list check (`:82`), failure message naming the replacements (`:91-95`), four-member regex (`:116`). MMCA.Store subclass `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/RawSqlConventionTests.cs:12`, map `:15`, explicitly empty `AllowedFiles` `:18` (confirmed by this run's audit). `IRawSqlQueryExecutor.cs` anchors (`:25`, `:32`, `:40`, Cosmos note `:17-23`) and `EFRawSqlQueryExecutor.cs:52` carried from the 2026-10-29 pass, confirmed by the audit.
2026-10-22 refresh (MMCA.Common v1.250.0). Substance changes that pass: (1) the create `Location`. `CreateAsync` returns `Created(location, created)` (`Source/Presentation/MMCA.Common.API/Controllers/AggregateRootEntityControllerBase.cs:97`) with the `Location` resolved before return (remarks `:67-74`): `Url.Link(GetByIdRouteName, ...)` as an absolute URI when the named route resolves (`:93-94`), otherwise the host-relative `CollectionMemberPath` (`:95`, helper `:126-131`); `GetByIdRouteName` is `protected virtual` with default `Get{EntityName}ById` (`:57`, override note `:52-56`). The change landed in v1.234.0 (`MMCA.Common/CHANGELOG.md:322`, release heading `:313`). The "name its by-id route" sentences, the `ProductsController` lead-in and comment, the create Trade-offs bullet and the summary follow it; Store still names the route (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ProductsController.cs:159`, delegating to `base.GetByIdAsync` at `:168`). (2) The filter registry adds `[typeof(Email)] = new ValueObjects.EmailFilterStrategy()` (`Source/Core/MMCA.Common.Application/Services/Filtering/QueryFilterService.cs:50`; strategy `Services/Filtering/ValueObjects/EmailFilterStrategy.cs:27`, operators `:35`). (3) The `fields` validation is qualified: `ValidateFields` (`Services/EntityQueryService.cs:544-552`, doc `:528-542`) checks the DTO contract always and adds the entity writable check (`:551`; `CanWrite` test `Services/QueryFieldService.cs:559`) only when the read is not projected. (4) The quoted `EQUALS` line is byte-verbatim with `StringFilterStrategy.cs:34` (the prior copy was column-aligned).
2026-10-08 refresh (MMCA.Common v1.233.0). Substance changes this pass, each re-read against source: (1) the by-id route name, then required for the create response; superseded by the 2026-10-22 pass above (the base by-id action is still `[HttpGet("{id}")]` with no `Name`, `EntityControllerBase.cs:356`, action `:361`). (2) The third base: `CrudEntityControllerBase` (`Controllers/CrudEntityControllerBase.cs:54`) derives from `AggregateRootEntityControllerBase` (`:67-68`) and adds `[HttpPut("{id}")]` with `[Idempotent]` and `[SupportsIfMatch]` (`:88-90`). (3) The response contract: `FieldContract` defaults to `QueryFieldContract.For<TEntityDTO>()` (`Source/Core/MMCA.Common.Application/Services/EntityQueryService.cs:123`, null opt-out doc `:116-121`), the admissibility check refuses a non-contract key or an unauthored dotted path (`Services/Filtering/QueryFilterService.cs:216-226`, applied `:236-239`), `MaxNavigationDepth = 3` (`Services/Query/QueryFieldContract.cs:42`, `For<TContract>` `:56`, `AllowsClientKey` `:103`, `IsWithinNavigationDepth` `:115`); value parsing is validated as a 400 (`QueryFilterService.cs:297`, `ValidateValueParseable` `:305`, operator check `:455`, parse check `:318`); `SupportedOperators` defaults to `null` (`IFilterStrategy.cs:24`) and `CanParseValue` to `true` (`:44`), both overridden by every built-in (e.g. `StringFilterStrategy.cs:14`, `:26`); the binder's `MaxFilters = 50` (`Source/Presentation/MMCA.Common.API/ModelBinders/QueryFilterModelBinder.cs:34`, enforced `:61`). This replaces the "entity's property set" trade-off and the "three ways" list, which mirrored ADR-034's own stale Trade-offs bullet (`034-generic-entity-query-layer.md:154`) rather than its 2026-09-07 Revision (`:184-220`). (4) Projection pushdown: the opt-in `IEntityDTOProjector` constructor (`EntityQueryService.cs:70-78`, rationale `:52-63`), `CanProject` (`:570-573`, field-shaping note `:566-567`), dispatch with `DTOMapper` bypassed (`:340-349`), `ExecuteProjectedAsync` (`Services/Query/EntityQueryPipeline.cs:60-114`) which never calls `ApplyFieldSelection` (called only at `:210` and `:254`). (5) `QueryParameterizationTests` is described as a sample: five facts at `:51`, `:60`, `:69`, `:77`, `:88`, none walking the strategy registry. (6) The Cosmos-default failure wording follows `IRawSqlQueryExecutor.cs:18-22`. Anchors corrected in place below: `QueryFieldService` from `BuildOrdering` onward (+4), `IRawSqlQueryExecutor` (+1), `EntityCsvExporter` (+1), `EFRawSqlQueryExecutor` `SqlQuery` (`:52`), ADR-125 status and Trade-offs range, ADR-034 status range; the prior ADR-125 "observed drift" is resolved by that ADR's Revision (2026-10-06).
2026-10-02 refresh (MMCA.Common v1.221.0). Every citation below was re-read against current source in this run; paths are under `MMCA.Common/` unless stated. Substance changes this pass: the pagination bullet (`MaxPageSize` is `Math.Clamp(settings?.MaxPageSize ?? 500, 1, EntityQueryPipeline.MaxUnboundedResultLimit)` read through `IOptions<ApplicationSettings>`, `Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs:59-64`, rationale `:55-57`, so a configured value above 1000 has no effect; the prior text named `IApplicationSettings` and a bare 500 fallback); the export bullet (settings type corrected, fail-closed row scoping added); the Sort bullet (pagination tie-break added, closing the prior UNVERIFIABLE item); and the section "The same rule for hand-written SQL", a user-approved ADR-125 fold-in.
ADR-034: `Website/docs-src/adr/034-generic-entity-query-layer.md` (Accepted 2026-06-30, amended and revised through Revised 2026-11-23, status `:4-27`; the two opt-in routes `:58-63`; Revision (2026-11-23) `:406`). ADR-145: `Website/docs-src/adr/145-opt-in-cursor-paging.md` (Accepted 2026-11-12, released v1.289.0, revised 2026-11-23, `:4-8`). History: 2026-07-27 added the parameterization section; 2026-08-14 corrected four GET routes to five (the export route); 2026-09-19 anchors-only pass at v1.205.0; 2026-10-22 pass at v1.250.0 (create `Location`, `Email` filter, `fields` validation qualifier); 2026-10-29 anchors-only pass at the prior release; 2026-11-25 pass at v1.319.0 (opt-in routes, cursor-paging section, pagination body, export overrides, typed-identifier strategy, `Email` value check, Store raw-SQL wording); 2026-12-11 pass at v1.344.0 (over-cap filter refusal, incomplete-entry rule, closed strategy contract). The cold-open controller, the `ProductsController` block and the raw-SQL snippet are illustrative of the documented shape, not copied from a source file; every type, route, default and behavior they reference is grounded above.*

- Full series index: https://ivanball.github.io/writing.html
