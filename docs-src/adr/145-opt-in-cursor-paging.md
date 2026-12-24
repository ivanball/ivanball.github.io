# ADR-145: Opt-In Cursor Paging on List Endpoints (Beside Offset Paging)

## Status
Accepted (2026-11-12). Released in MMCA.Common v1.289.0
(`MMCA.Common/CHANGELOG.md:1479`, `:1497`). Off for every controller unless it carries
`[SupportsCursorPaging]`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Pagination/SupportsCursorPagingAttribute.cs:3-14`).
Revised 2026-11-23: anchors refreshed after later MMCA.Common releases (through v1.315.0) moved them.
Revised 2026-12-06: `IEntityQueryService.GetPageByCursorAsync` is an abstract interface member since
v1.330.0 (`MMCA.Common/CHANGELOG.md:201`, `:209`), so a custom query service must implement it to
compile instead of answering 500; anchors refreshed.
Revised 2026-12-08: anchors refreshed after the `ApplicationDbContext` split into partial files and
later MMCA.Common releases moved them.
Revised 2026-12-18: anchors refreshed after later MMCA.Common releases (through v1.346.0) and edits to
the Helpdesk ticket page moved them.
Revised 2026-12-24 (through MMCA.Common v1.353.0): the cursor read takes the same filters as the paged read
(since v1.349.0); anchors refreshed. See Revision (2026-12-24).

## Context
The generic list surface of [ADR-034](034-generic-entity-query-layer.md) pages by offset:
`GET {controller}/paged` takes a page number and size and reports the total in the `X-Pagination`
header (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs:26`,
`:156-159`). Two forces made that insufficient on its own:

- **Offset paging degrades with depth.** Page 37 costs the database a scan of the 36 pages before it,
  where a keyset read costs one index seek regardless of depth, given an index that covers the sort
  column and `Id` (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/KeysetPagination.cs:12-16`).
- **Offset pages shift under concurrent writes.** A row inserted ahead of the reader's position moves
  every later row by one, so "load more" over offsets can show a row twice or skip one. A seek reads
  "what comes after this row", which an insert elsewhere does not move. The reference adopter's ticket
  list states this as its reason for paging by cursor
  (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Components/Pages/Tickets.razor:110-112`).

A keyset read already existed below the controller. [ADR-055](055-repository-and-specification-contract.md)
records `IEntityQuerier.GetPageByCursorAsync` with `KeysetPageRequest`, `KeysetCollectionResult<T>`
and a versioned base64url cursor
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs:259-260`;
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs:645-702`).
No query-service method and no HTTP endpoint reached it, so a client could not use it.

## Decision
**Keyset paging is an opt-in action on `EntityControllerBase` and a method on the entity query service,
beside the offset-paged list, which stays as it is. An opt-in action is an endpoint only on a controller
that carries its marker; on every other controller it does not exist.**

1. **The action.** `GetCursorPageAsync` answers `GET {controller}/cursor` with the parameters
   `sortColumn`, `sortDirection`, `cursor`, `pageSize` (default 10, `[Range(1, int.MaxValue)]`) and
   `filters` (bound as on `paged`), and returns `KeysetCollectionResult<TEntityDTO>` or Problem Details (400, 500)
   (`EntityControllerBase.cs:417-428`). It is `virtual`, like the other generic reads.
2. **Page size is clamped twice, never rejected above the floor.** The action takes
   `Math.Min(pageSize, MaxPageSize)` (`EntityControllerBase.cs:438`), where `MaxPageSize` is
   `ApplicationSettings.MaxPageSize` (default 500) clamped to the pipeline's unbounded-result ceiling
   (`EntityControllerBase.cs:59-66`;
   `MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ApplicationSettings.cs:17`).
   `KeysetPageRequest` then clamps into `[1, 1000]` (`KeysetPagination.cs:27`, `:52`, `:63`).
3. **Direction.** `sortDirection` must be empty, `asc` or `desc` (case-insensitive); anything else is
   `Error.InvalidSortDirection`, answered before any read
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/QueryFieldService.cs:547-566`;
   `EntityControllerBase.cs:430-432`). Only `desc` sets `Descending` (`EntityControllerBase.cs:434`).
4. **One sort column, validated against the response contract.** `EntityQueryService.GetPageByCursorAsync`
   validates the name exactly as the list read does (`DTOToEntityPropertyMap`, `FieldContract` and the
   entity's properties) and fails before the repository runs; a name found in `DTOToEntityPropertyMap`
   is replaced by its entity value
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.Keyset.cs:27-53`). The
   repository resolves the name to a public instance property of the entity and answers
   `Error.InvalidEntityField` for anything else, a mapped navigation path included
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/KeysetQueryBuilder.cs:35-47`;
   `EFReadRepository.cs:652-661`). An empty `sortColumn` pages by `Id` alone.
5. **`Id` is the tie-break.** With a sort column the order is `(sortKey, Id)`, and the `Id` tie-break
   always ascends, which the seek predicate assumes; with no sort column the order is `Id` in the
   requested direction (`KeysetQueryBuilder.cs:50-51`, `:76-81`).
6. **The cursor is opaque and a malformed one is a 400.** A cursor is the base64url form of
   `v1|{hasSortValue}|{sortValue}|{id}` with each value segment base64url-encoded again, so a value
   containing the separator cannot forge one; it is neither signed nor encrypted and carries only values
   already in the rows the caller received (`KeysetPagination.cs:124-138`). Wrong version, bad base64,
   wrong segment count, or values that do not parse as the entity's key and sort types fail
   (`KeysetPagination.cs:183-204`; `EFReadRepository.cs:709-737`) as the validation error
   `Error.InvalidCursor`, never as a silent first page (`EFReadRepository.cs:667-677`).
7. **The next cursor comes from one probe row, not a count.** The read takes `PageSize + 1` rows; the
   extra row only proves a next page exists, and `NextCursor` is null on the last page
   (`EFReadRepository.cs:684-701`; `KeysetPagination.cs:106-120`).
8. **Read scope and tenant filter apply.** The action resolves `GetReadSpecificationAsync` once and
   passes it down (`EntityControllerBase.cs:435-440`), the hook the other generic reads use
   (`EntityControllerBase.cs:116`, `:173`). Only the specification's criteria apply
   (`applyShape: false`, `EFReadRepository.Keyset.cs:29-31`). The context's global query filters stay in
   force: the tenant filter is a named query filter (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs:191`;
   `ApplicationDbContext.QueryFilters.cs:126`), and the one filter a specification can lift is the soft-delete filter
   (`EFReadRepository.cs:36-42`, `:574-583`).
9. **Filters narrow the page, and the cursor does not carry them.** `filters` is the dictionary the paged
   read takes, validated by the same call against the same response contract, so an invalid filter is the
   same 400 on both (`EntityQueryService.Keyset.cs:116-119`). The repository applies it before the seek and
   the page size (`EFReadRepository.cs:663-665`), so every page is a full page of the narrowed set. A client
   sends the same filters with every page. Compared with `GET {controller}/paged` there is no total
   count, no `X-Pagination` header, no `fields` projection and no includes (`EntityControllerBase.cs:412-416`;
   `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Mapping/IEntityQueryService.cs:94-100`).
   The result type carries no total and no page number by design (`KeysetPagination.cs:92-99`).
10. **The service method is an abstract interface member.** `IEntityQueryService.GetPageByCursorAsync`
    has no default body, so every implementation of the interface provides it or does not compile
    (`IEntityQueryService.cs:82-104`; the default body was removed in v1.330.0,
    `MMCA.Common/CHANGELOG.md:565`). `EntityQueryService` implements it and maps the rows with
    `DTOMapper` in repository order (`EntityQueryService.Keyset.cs:27-58`, `:57`).
11. **The opt-in marker and the convention.** `[SupportsCursorPaging]` is a public, inherited class
    attribute, so declaring it on an abstract base opts in every derived controller
    (`SupportsCursorPagingAttribute.cs:9-14`). The action carries the internal
    `[OptInAction(typeof(SupportsCursorPagingAttribute))]` (`EntityControllerBase.cs:418`), an
    `IActionModelConvention` that removes the action from the controller's application model unless the
    controller carries the marker
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/Pagination/OptInActionAttribute.cs:16-33`). A
    removed action has no route and no API description, so the API document of a controller without the
    marker is exactly what it was; the convention is read off the base action, so an override that does
    not opt in is removed as well (`OptInActionAttribute.cs:10-14`). The change feed (`GetChangesAsync`,
    ADR-144) uses the same convention with its own marker (`EntityControllerBase.cs:469-470`).
12. **Reflection-based authorization tests skip what is not an endpoint.** The convention removes the
    action from the application model, not from the type: `GetCursorPageAsync` is still a public method of
    every derived controller. A fitness test that enumerates controller methods by reflection and demands
    a permission or an anonymous declaration on each read action must skip an action whose opt-in marker
    the controller lacks, and keep checking it on a controller that opts in. `OptInActionAttribute` is
    `internal` (`OptInActionAttribute.cs:17`), so a consumer test recognizes it by reflection rather than
    by type reference.

## Rationale
- **Depth and stability without giving up the grid.** Keyset paging fixes both forces in Context for
  clients that scroll ("load more", infinite lists, sync), while offset paging keeps what it is good at:
  random page access and a total for a pager (`KeysetPagination.cs:12-16`).
- **One read path, one contract.** The action runs the repository read ADR-055 already records, through
  the same read-scope hook and the same response-contract validation of sort names as the list read
  ([ADR-034](034-generic-entity-query-layer.md)), so a cursor page cannot return a row or sort by a
  column the list endpoint hides.
- **Opt-in costs nothing for a controller that does not use it.** Removing the action from the
  application model, rather than answering 404 from a live action, keeps the route, the API document and
  the authorization surface of every other controller unchanged.
- **Honest failures.** A bad cursor or an unknown sort column is a 400 the client can act on, never a
  silent first page, and a query service that lacks the read fails at compile time instead of returning
  a wrong page at run time.

## Trade-offs
- **No random access and no total.** A cursor client cannot jump to page N or show "1-20 of 3,412"; that
  is the price of the seek (`KeysetPagination.cs:12-16`, `:92-96`).
- **One sort key.** The read orders by a single column plus `Id`; a multi-column user sort stays on the
  offset endpoint (`EFReadRepository.cs:682`; `KeysetQueryBuilder.cs:62-81`).
- **A thinner read than `paged`.** No projection and no includes: a client that needs either uses `paged`.
- **The sort column must be on the response contract.** An entity property the DTO does not expose
  cannot key a cursor page, even when it would be the natural order (Consequences, the Helpdesk case).
- **A cursor carries values in clear.** It is opaque by contract, not by cryptography; that is safe only
  because it holds values the caller already received (`KeysetPagination.cs:135-136`).
- **A cursor does not record its sort.** It holds the last row's sort value and `Id`, not the column or
  the direction. A cursor replayed with a different `sortColumn` or `sortDirection` is accepted whenever
  its values still parse for the new column, and the read then seeks from a position that means nothing
  in the new order
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs:716-734`).
  A client keeps the sort fixed for the life of a cursor.
  The same holds for the filters.
- **The seek is only as cheap as the index.** Nothing creates or requires an index on the sort column:
  the read orders by the sort column and then `Id` and takes one row more than the page
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/KeysetQueryBuilder.cs:76-81`).
  Sorting by `Id` rides the primary key; any other sort column needs its own index to keep the cost flat.
- **Two hiding mechanisms to know.** A method present on the type but absent from the routing table
  surprises reflection-based tests until they skip it (Decision, point 12).

## Alternatives rejected
- **Replace offset paging with cursor paging** (weighed 2026-11-11). It would break every server-paged
  grid, which needs page numbers and a total, and every client of `GET {controller}/paged`. Revisit if
  the offset endpoint loses its last grid consumer.
- **A cursor endpoint on every entity controller, always on** (weighed 2026-11-11). It adds public
  surface to every entity in every consumer, a new route in every committed API document, and a new row
  for every authorization fitness test to account for, on entities no client pages by cursor. Revisit if
  most controllers in the consuming applications come to opt in.
- **Exposing the cursor's internals as query parameters** (`afterId`, `afterValue`; weighed
  2026-11-11). It freezes the seek format into the public contract, so a format change would break
  clients, and it invites hand-built boundaries the server must defend. The versioned opaque cursor lets
  a later `v2` encoding coexist while `TryDecode` keeps rejecting what it does not understand
  (`KeysetPagination.cs:128-132`). Revisit only if an external consumer needs a stable, documented seek
  key and accepts the versioning burden.

## Consequences
- **Adopting it is one attribute.** Put `[SupportsCursorPaging]` on the entity controller (or on an
  abstract base to opt in a family). A custom query service that does not derive from
  `EntityQueryService` must also implement `GetPageByCursorAsync`, which has no default body, or it does
  not compile (`IEntityQueryService.cs:101-104`).
- **The client call is the adopter's.** Common.UI ships no cursor client, so the adopter writes the GET.
- **Worked example: the Helpdesk ticket list.** `TicketsController` carries the marker
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.API/Controllers/TicketsController.cs:49-51`).
  `HelpdeskApiClient.GetTicketPageAsync` requests `Tickets/cursor?sortColumn=id&sortDirection=desc`
  with the page size and, after the first page, the previous `NextCursor`
  (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Services/HelpdeskApiClient.cs:39-54`). It sorts
  by `id` descending because ids are database-generated, so a higher id is a later ticket, and `id` is a
  column the ticket's response contract declares, which the endpoint requires of a sort column
  (`HelpdeskApiClient.cs:42-44`). The page loads 20 tickets at a time, appends each later page, and
  shows "Load more" only while the server returns a next cursor (`Tickets.razor:113-124`, `:163-188`).
- **Nothing changes for a controller that does not opt in**: no route, no API document change, no new
  authorization row. ADC and Store opt in nowhere today, so their committed documents are unchanged.
- **Watch:** a reflection-based authorization or anonymous-read fitness test added in any consumer must
  apply the skip in Decision, point 12, or it fails on the first controller without the marker.

## Revision (2026-11-23)
Re-verified against current source. The decision is unchanged: the `GET {controller}/cursor` action,
its clamping, direction and sort-column validation, the read-scope hook, the named tenant filter, the
deliberately thin keyset read and the opt-in convention all behave as Decision states. Only line
anchors moved, as later releases added lines above them.

1. Anchors re-verified against current source:
   - The v1.289.0 release heading and its cursor-paging entry: `MMCA.Common/CHANGELOG.md:511`, `:529`.
   - `GetCursorPageAsync`, from `[HttpGet("cursor")]` through the `[Range]` page size:
     `EntityControllerBase.cs:403-413`; `[OptInAction(typeof(SupportsCursorPagingAttribute))]` at `:404`;
     the remarks on the thin read at `:398-402`.
   - Direction check and failure: `EntityControllerBase.cs:415-417`; `Math.Min(pageSize, MaxPageSize)`
     at `:419`; the `desc`-only `Descending` at `:420`; `GetReadSpecificationAsync` and the
     `QueryService.GetPageByCursorAsync` call at `:422-427`.
   - The change feed's `[HttpGet("changes")]` and its `[OptInAction(typeof(SupportsChangeFeedAttribute))]`:
     `EntityControllerBase.cs:456-457`.
   - `EntityQueryService.GetPageByCursorAsync` validation and the mapped-name swap:
     `EntityQueryService.cs:528-560`; the repository call and the `DTOMapper.MapToDTOs` mapping at
     `:562-566`.
   - `TenantFilterName` and its `HasQueryFilter(TenantFilterName, filter)` application:
     `ApplicationDbContext.cs:626`, `:721`.

## Revision (2026-12-06)
Re-verified against current source. The endpoint, its clamping, direction and sort-column validation,
the opaque cursor, the probe row, the read-scope hook, the named tenant filter and the opt-in
convention all behave as Decision states. One thing changed in substance: the query-service method is
no longer a defaulted interface member, and several files moved to `Services/Query/`.

1. `IEntityQueryService.GetPageByCursorAsync` is abstract: its declaration ends with no body
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Mapping/IEntityQueryService.cs:164-167`),
   and the `CursorPagingNotSupported` code no longer exists anywhere under `MMCA.Common/Source`.
   v1.330.0 removed the default body (`MMCA.Common/CHANGELOG.md:201`, Breaking note at `:209`). Decision,
   point 10, the "Honest failures" rationale and the adoption consequence now say that a custom query
   service must implement the method to compile, instead of answering 500 at run time. The v1.289.0
   entry (`MMCA.Common/CHANGELOG.md:1141`) still describes the default body, which was accurate for that
   release.
2. Anchors re-verified against current source:
   - The v1.289.0 release heading and its cursor-paging entry: `MMCA.Common/CHANGELOG.md:1123`, `:1141`.
   - `X-Pagination` in the class summary: `EntityControllerBase.cs:26`; `[HttpGet("paged")]` and its
     response types at `:154-157`; `MaxPageSize` at `:59-66` (`Math.Clamp` at `:64`); the read-scope hook
     in the other generic reads at `:116`, `:171`.
   - `GetCursorPageAsync`, from `[HttpGet("cursor")]` through the signature:
     `EntityControllerBase.cs:417-427`; `[OptInAction(typeof(SupportsCursorPagingAttribute))]` at `:418`;
     the remarks on the thin read at `:412-416`; the direction check at `:429-431`;
     `Math.Min(pageSize, MaxPageSize)` at `:433`; the `desc`-only `Descending` at `:434`;
     `GetReadSpecificationAsync` and the `QueryService.GetPageByCursorAsync` call at `:436-441`.
   - The change feed's `[HttpGet("changes")]` and its `[OptInAction(typeof(SupportsChangeFeedAttribute))]`:
     `EntityControllerBase.cs:470-471`.
   - `QueryFieldService.ValidateSortDirection`:
     `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/QueryFieldService.cs:647-666`.
   - `EntityQueryService.GetPageByCursorAsync`:
     `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs:590-621`
     (sort-column validation `:597-607`, mapped-name swap `:609-614`, repository call and
     `DTOMapper.MapToDTOs` mapping `:616-620`); the keyset-read remark in the interface at
     `IEntityQueryService.cs:163`.
   - `EFReadRepository.cs`: the keyset read at `:651-708`; `Error.InvalidEntityField` at `:658-667`;
     `applyShape: false` at `:671`; `Error.InvalidCursor` at `:673-683`; `ApplyOrdering` at `:688`; the
     probe row at `:690-707`; `TryBuildSeekPredicate` at `:715-743` (decode and parse at `:722-740`);
     `SoftDeleteFilterOnly` at `:42` (doc `:36-41`); `BaseQueryFor` at `:580-589`, with
     `IgnoreQueryFilters(SoftDeleteFilterOnly)` at `:586-588`.
   - `TenantFilterName` at `ApplicationDbContext.cs:718` and its `HasQueryFilter(TenantFilterName, filter)`
     application at `:818`; `SoftDeleteFilterName` at `:715`, applied at `:706`.
   - `KeysetPagination.cs`: `MaxPageSize = 1000` at `:27`; the clamps at `:52`, `:63`; the
     `KeysetCollectionResult` doc and record at `:79-86`; the `KeysetCursor` doc at `:111-125` (format
     `:115-116`, versioning `:117-119`, not signed `:122-123`); `TryDecode` at `:170-191`.

## Revision (2026-12-08)
Re-verified against current source. The decision is unchanged: the named tenant filter still applies to
the keyset read, the soft-delete filter is still the one a specification can lift, and
`IEntityQueryService.GetPageByCursorAsync` is still abstract. Only anchors moved: `ApplicationDbContext`
is now a partial class, so the filter applications live in `ApplicationDbContext.QueryFilters.cs`, and
later releases pushed the changelog entries down.

1. Anchors re-verified against current source:
   - The v1.289.0 release heading and its cursor-paging entry: `MMCA.Common/CHANGELOG.md:1192`, `:1210`
     (the entry still describes the default body, which was accurate for that release).
   - The v1.330.0 release heading: `MMCA.Common/CHANGELOG.md:270`; the removed-surface note naming
     `IEntityQueryService.CursorPagingNotSupportedErrorCode` at `:276`; the abstract-members Breaking note
     naming `IEntityQueryService.GetPageByCursorAsync` at `:278`.
   - `SoftDeleteFilterName` and `TenantFilterName` constants:
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs:188`,
     `:191`.
   - `HasQueryFilter(SoftDeleteFilterName, filter)` and `HasQueryFilter(TenantFilterName, filter)`:
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs:30`,
     `:126`.

## Revision (2026-12-18)
Re-verified against current source. The decision is unchanged: the `GET {controller}/cursor` action, its
clamping and validation, the opaque cursor, the probe row, the read scope, the opt-in convention and the
Helpdesk adoption all behave as Decision and Consequences state. Only anchors moved, in the MMCA.Common
changelog and in the Helpdesk ticket page.

1. Anchors re-verified against current source:
   - The v1.289.0 release heading and its cursor-paging entry: `MMCA.Common/CHANGELOG.md:1300`, `:1318`
     (the entry still describes the default body, which was accurate for that release).
   - The v1.330.0 release heading: `MMCA.Common/CHANGELOG.md:378`; the removed-surface note naming
     `IEntityQueryService.CursorPagingNotSupportedErrorCode` at `:384`; the abstract-members Breaking note
     naming `IEntityQueryService.GetPageByCursorAsync` at `:386`.
   - The ticket list's reason for paging by cursor:
     `MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Components/Pages/Tickets.razor:94-96`; the
     "Load more" block guarded by `_nextCursor is not null` at `:97-104`; `PageSize = 20` at `:108`;
     `LoadAsync`, `LoadMoreAsync` and `LoadPageAsync`, through the `_nextCursor` assignment, at
     `:137-162`.

## Revision (2026-12-24)
The opt-in action, the opaque cursor and the probe row are unchanged. One statement was overtaken by
MMCA.Common v1.349.0 (`MMCA.Common/CHANGELOG.md:129`): the cursor read now takes a filter dictionary.

1. **Why.** Without filters, a client that needed a filtered page had to use `paged`, or the adopter had to
   narrow the read scope.
2. **What a consumer does.** `filters[Name].operator` and `filters[Name].value` go on the URL as on `paged`,
   and stay the same for the life of a cursor. A controller that overrides `GetCursorPageAsync` adds the
   parameter. A filter name that maps to an expression rather than a property path works on `paged` and
   answers 400 here.
3. MMCA.Common v1.353.0 changed nothing in this contract; only file anchors moved.
