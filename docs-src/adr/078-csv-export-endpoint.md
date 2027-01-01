# ADR-078: CSV Export as a Dedicated Endpoint, Not Content Negotiation

## Status
Accepted (2026-08-13; revised 2026-08-18, 2026-08-31, 2026-09-19, 2026-10-01, 2026-10-06, 2026-10-07, 2026-10-21). The endpoint ships in the MMCA.Common
"enterprise capability wave" release (v1.150.0), its scoping hook in v1.151.0, and the widened
read hook that supersedes that hook in v1.165.0; all three consumers run on pins that carry them.
Every controller deriving from `EntityControllerBase` gains the route by default, under that
controller's own authorization posture, so the consumers that carry OpenAPI contract tests (ADC and
Store) re-baseline their snapshots in the sweep. What it returns is not automatic: since v1.218.0 the
export is fail-closed, and a derivative that declares no row scope and does not opt in through
`AllowUnscopedExport` answers 403 `Export.RowScopeRequired`.
Revised 2026-10-06: the export is fail-closed since v1.218.0 (an unscoped derivative must opt in through `AllowUnscopedExport` or get 403), and since v1.219.0 each page is rendered into memory and written to the response with awaited writes only.
Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: anchors refreshed after the v1.250.0 release.
Revised 2026-10-26: the "CSV flattens" trade-off now says collection-valued fields are dropped (only nested values get a convention rendering), Related cites ADR-073 for the no-interface-member reasoning, and anchors are refreshed.
Revised 2026-10-28: anchors refreshed after the v1.265.1 release.
Revised 2026-11-23: the read hook is honored by seven read actions, the cache bypass covers bypass permissions as well as roles, ADC's `Forbid` gates sit on twelve export overrides, and the file-import contract (dry run 200, commit 202, file-level 400 Problem Details, row-level `ImportRowErrorDTO`; ADC the only adopter) is recorded as the import-side twin; anchors refreshed.
Revised 2026-12-06: the `AuthorizeExport()` caller gate (v1.327.0) is recorded as the export's first step and as the gate ADC's twelve controllers and Store's two owner checks now use in place of `Forbid` gates in `ExportAsync` overrides (five overrides remain only as attribute carriers that delegate to the base), the `ExportIncludeFKs`/`ExportIncludeChildren` switches (v1.313.0) are recorded, the output-cache key is corrected to vary by resolved API version as well as tenant, and anchors are refreshed.
Revised 2026-12-08: anchors refreshed after the v1.329.0 release (the v1.327.0 `AuthorizeExport()` CHANGELOG anchor).
Revised 2026-12-18: the default `GetReadSpecificationAsync` resolves a registered `IEntityScopeProvider` before falling back to `GetExportSpecification()` (v1.343.0), so a row scope can be declared outside the controller, Store's order and cart controllers now scope their reads and export through `OrderScopeProvider` and `ShoppingCartScopeProvider` instead of hook overrides, and anchors are refreshed.
Revised 2026-12-24 (MMCA.Common v1.353.0): `GetExportSpecification()` is removed, so `GetReadSpecificationAsync` is the one hook that scopes the export and the reads it mirrors; see Revision (2026-12-24).
Revised 2027-01-01: the `# export incomplete` marker and its warning cover only a page query that returns a failed `Result`, so a database exception after streaming began cuts the response off with neither, and a derivative can remove the inherited route with `[NonAction]`, as Store's `ProductsController` and `CategoriesController` do in favor of their staff controllers.

## Context
The request is "export what you filtered". The generic entity surface of
[ADR-034](034-generic-entity-query-layer.md) already accepts a full query vocabulary on the paged route
(`Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`): sparse fieldsets through
`fields`, dynamic per-type filtering bound by `QueryFilterModelBinder` (`EntityControllerBase.cs`),
`sortColumn` / `sortDirection`, and pagination reported in `X-Pagination`. A user who has narrowed a grid
to the rows they care about wants those exact rows as a file. The framework produced no file at all: the
four generic reads that predate this record (`EntityControllerBase.cs`)
return JSON and nothing else.

The obvious implementation is content negotiation: keep the same URL, have the client send
`Accept: text/csv`, and register an `OutputFormatter`. Exploration of the real source found two behaviors
that make that the wrong shape here.

- **The output cache does not vary by `Accept`.** `PublicEndpointOutputCachePolicy`
  ([ADR-040](040-authenticated-output-caching-for-public-reads.md)) sets
  `context.CacheVaryByRules.QueryKeys = "*"`
  (`Source/Presentation/MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs`). The key has
  two other dimensions, both stamped into `CacheVaryByRules.VaryByValues`. When `ITenantContext`
  resolves a tenant the policy stamps it under `TenantVaryByKey` (`PublicEndpointOutputCachePolicy.cs`, the `"t"` key constant), and an unresolved tenant adds nothing. The resolved API version is
  stamped under `ApiVersionVaryByKey` (the `"v"` constant), and a host that does not
  version its API (no `IApiVersionReader` registered) adds nothing; versioning reads the
  `api-version` request header (`Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.cs`),
  and a request whose version cannot be read skips cache lookup and storage. A caller
  holding one of the policy's configured bypass roles, or one of its configured bypass permissions, is
  out of the cache altogether rather than in a different entry: the policy leaves `AllowCacheLookup`
  and `AllowCacheStorage` false for that request (`IsBypassedCaller`, the
  role check and the permission check). Nothing in the policy varies by `Accept`.
  On any endpoint carrying that policy, a CSV request and a JSON request to the same URL with the same
  query string, from the same tenant, at the same API version and from a non-bypass caller, are the
  same cache entry, so a CSV request can be served a stored JSON body with a `Content-Type` that no
  longer matches what the formatter would have produced.
- **A negotiation failure is silent.** `AddAPI` sets `options.ReturnHttpNotAcceptable = false`
  (`Source/Presentation/MMCA.Common.API/DependencyInjection.cs`), so a request for a media type no
  formatter can produce does not get 406: it falls back to the default formatter. A caller asking for CSV
  against a controller where the formatter did not apply receives JSON with a 200 and no signal that it
  asked for something else.

Neither global setting is free to change: flipping `ReturnHttpNotAcceptable` changes the failure mode of
every endpoint in every consumer in one release, and adding `Accept` to the cache variance multiplies
cache entries on the read-scaling path for a format almost nobody requests. A second question had no
answer either: how many rows an export returns. The query pipeline caps any
unpaginated read at `EntityQueryPipeline.MaxUnboundedResultLimit`, 1000
(`Source/Core/MMCA.Common.Application/Services/Query/EntityQueryPipeline.cs`, defined as
`KeysetPageRequest.MaxPageSize`, `Source/Core/MMCA.Common.Shared/Abstractions/KeysetPagination.cs`; applied by `Take(...)` at `EntityQueryPipeline.cs`, and clamping a paged read's page
size in `ApplyPaging`), and there
is no `IAsyncEnumerable` path through it. A naive "read it all, write CSV"
export therefore returns 1000 rows and says nothing about the rest.

## Decision

### A dedicated route, not a media type
`EntityControllerBase` gains a virtual `[HttpGet("export")] ExportAsync(...)` action
(`Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`, method). It accepts the same query
surface as the paged route: `sortColumn`, `sortDirection`, `fields`, `includeFKs`, and `filters` bound by
`[ModelBinder(typeof(QueryFilterModelBinder))]`, so a grid that produced a `paged` URL produces an
`export` URL by changing one path segment. Two protected virtual switches, both `false` by default, let a
controller load navigations for every export page whatever the request says: `ExportIncludeFKs`
(ORed with the request's `includeFKs`) and `ExportIncludeChildren`, applied, so a DTO value computed from a loaded parent or child collection is exported rather than
left empty; a child collection still earns no column. It returns a streamed `text/csv` response with a
`Content-Disposition` attachment filename of `{controller}-{yyyyMMddTHHmmssZ}.csv`: the routed controller
name as the stem (`ExportFileNamePrefix`, `EntityControllerBase.cs`) and a UTC timestamp in basic-format
ISO 8601, a literal `T` separator and a trailing `Z` with no other separators, so the name is legal on every
file system and sorts chronologically in any locale (`BuildExportFileName`, protected virtual).

A distinct path avoids both findings without touching either global setting: the route is not the cached
route, and a client cannot ask for CSV and silently receive JSON, because asking for CSV means calling a
different URL.

### The page loop is how the row cap is answered
`ExportAsync` does not issue one unpaged query. It hands the CSV work to the internal static
`EntityCsvExporter<TEntityDTO>` (`Source/Presentation/MMCA.Common.API/Export/EntityCsvExporter.cs`, called
from `EntityControllerBase.cs`), whose loop (`WriteAsync`, `EntityCsvExporter.cs`) runs server-side over the
existing paged `IEntityQueryService.GetAllAsync`
(`Source/Core/MMCA.Common.Application/Interfaces/Mapping/IEntityQueryService.cs`) at a page size of
`ApplicationSettings.MaxPageSize` (`Source/Core/MMCA.Common.Application/Settings/ApplicationSettings.cs`,
default 500), writing each page into the response as it materializes, until the last page is written or the
export cap is reached. Each page is rendered into an in-memory buffer (a `MemoryStream`, behind the
`StreamWriter`) and `DrainAsync` then copies it to the response body with awaited `WriteAsync` and
`FlushAsync` only, so the export never performs synchronous I/O, which Kestrel forbids by default; only one
page is ever held in memory. A short page counts as the last page only when the rows written have reached the
page's reported `TotalItemCount` (or the page is empty), because the query pipeline clamps every page to its
own ceiling and a full clamped page can come back shorter than the requested size (`IsLastPage`,
`EntityCsvExporter.cs`). Every page is a bounded, already-supported read, so `MaxUnboundedResultLimit` is
never the thing that decides how large an export is.

Adding an `IAsyncEnumerable` path through `EntityQueryPipeline` is the better long-term answer: one
query, one open reader, no repeated `Skip`. It is deliberately deferred out of this wave. It changes the
shared read path that every entity in every consumer uses, and this record buys the capability without
touching it.

### The row ceiling is a setting, and hitting it is visible in the body
`ApplicationSettings` gains `MaxExportRows`, default 100,000, range-attributed `[Range(1, 10_000_000)]`
(`Source/Core/MMCA.Common.Application/Settings/ApplicationSettings.cs`); the controller independently
treats a configured value of zero or less as unconfigured and falls back to the same default
(`EntityControllerBase.cs`, `DefaultMaxExportRows`), because a cap of zero would serve every
caller a header-only file. The ceiling is advertised in a header and the truncation is not, and the split is
forced by streaming. `BeginExportResponse` sets the content type, the `Content-Disposition` filename and one
export header, `X-Export-Row-Limit`, carrying the configured cap (`ExportRowLimitHeaderName`, `EntityControllerBase.cs`, sent, invoked by the exporter at `EntityCsvExporter.cs`
once the first page has succeeded) before the first body byte goes out. Whether the cap was
actually reached is known only after the last page is read, by which time the headers are frozen, and
buffering the whole file to learn the answer first would defeat the streaming the endpoint exists for. So at
the ceiling the export stops and writes a final CSV comment row into the body,
`# export truncated at N rows` (`TruncationMarker`, `EntityCsvExporter.cs`, written), where it is still
writable. A page cut short by the cap marks the export truncated at once. When the cap lands exactly on a page boundary, the page's reported `TotalItemCount` decides
whether rows were left behind, without querying a further page. There is no `X-Export-Truncated` header. Truncation is a normal outcome with a signal, not an
error: the response has already begun streaming by the time the cap is reached, so a status code is no longer
available to carry it either.

The same reasoning answers the other post-header failure. A page query that returns a failed `Result`
*after* streaming began cannot return Problem Details either, so the export logs a warning (`LogExportPageFailure`, `EntityControllerBase.cs`, passed to the exporter) and
closes the file with a second trailing marker, `# export incomplete after N rows` (`IncompleteMarker`,
`EntityCsvExporter.cs`, written inside the mid-stream failure branch). The two markers say
different things on purpose: truncated means the cap stopped a healthy read, incomplete means the read
itself reported a failure. Without the second one such an export would look like a complete export of fewer rows. A
failure on the FIRST page, before any byte is written, comes back from the exporter as a failed `Result`
(`EntityCsvExporter.cs`) that the controller still returns through `HandleFailure`
(`EntityControllerBase.cs`).

The incomplete marker does not cover an exception. Neither `WriteAsync` nor `ExportAsync` catches one, and the
query service rethrows it (`MeasureAsync`,
`Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.Telemetry.cs`). The default
`EntityQueryService` returns a failed `Result` from a list read only when the request does not validate
(`ReadListAsync`, `Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs`), and that
already fails page one. With the default service, a database error or a timeout on a later page is therefore
an exception: the response is cut off after the last page written, with no marker row and no
`LogExportPageFailure` warning. Only a query service that returns its own failures (an override of
`GetAllAsync` or another implementation) can reach the marker.

### An unscoped export is refused unless the controller opts in
Since v1.218.0 the export is fail-closed. When the read specification resolves to null and the
controller's `AllowUnscopedExport` (protected virtual, `false` by default, `EntityControllerBase.cs`) is not overridden, `ExportAsync` queries nothing and returns
`HandleFailure([UnscopedExportRefused()])`: a 403 built with `Error.Forbidden` carrying `ExportRowScopeRequiredErrorCode = "Export.RowScopeRequired"`. A non-null
specification is always honored and never consults the property, so a scoped export needs no opt-in.
The property is read per request, so it may depend on the principal. A null specification still means
an unscoped read for the JSON routes; only the bulk file is refused. A controller whose
rows really are visible to every caller allowed to reach it opts in with `=> true` (Helpdesk's
`TicketsController`, Store's `InventoryItemsController`), and one that scopes everyone except an
administrator opts in for that role only (Store's `OrdersController` and `ShoppingCartsController`).

The specification can come from the controller or from DI: since v1.343.0 the default
`GetReadSpecificationAsync` (`EntityControllerBase.cs`) returns the scope of a registered
`IEntityScopeProvider<TEntity, TIdentifierType>`
(`Source/Core/MMCA.Common.Application/UseCases/Crud/Scoping/IEntityScopeProvider.cs`), the same scope
the built-in write handlers apply, and null when none is registered
(`Source/Presentation/MMCA.Common.API/Scoping/EntityReadScope.cs`). A controller that overrides the
hook replaces the provider's scope for the export and the reads.

### A caller gate runs before anything else
Since v1.327.0 (`MMCA.Common/CHANGELOG.md`) a controller whose download audience is narrower than
its list audience declares it by overriding `protected virtual Result AuthorizeExport()`
(`EntityControllerBase.cs`, `Result.Success()` by default) instead of overriding `ExportAsync`
(the action's own remarks). `ExportAsync` runs it first, before field
validation and before the read specification is resolved, so a refused caller
gets a 403 with nothing queried and nothing written. `ExportNotPermitted()` (an
`Error.Forbidden`) builds the standard refusal, carrying
`ExportNotPermittedErrorCode = "Export.NotPermitted"`. The gate decides who may download; the
read specification and `AllowUnscopedExport` still decide which rows they get.

### The CSV writer is in-house
`CsvWriter` (public static, `Source/Core/MMCA.Common.Shared/Serialization/CsvWriter.cs`) implements
RFC 4180: quote a field when it contains the separator, a quote, or a line break; escape an embedded quote by
doubling it; terminate rows with CRLF; lead with a UTF-8 BOM. The BOM is **unconditional**, not a setting
(`CsvWriter.cs`). It is written once by the exporter at `EntityCsvExporter.cs` (through
`WriteByteOrderMark`, `CsvWriter.cs`), via the
page-buffer `StreamWriter` constructed with `CsvWriter.Utf8NoPreamble` (`EntityCsvExporter.cs`, encoding at
`CsvWriter.cs`), so the encoding emits no preamble of its own and the file gets exactly one BOM rather
than two. Without it Excel reads a UTF-8 file in
the machine's ANSI code page and every accented character becomes mojibake on the desktops these exports are
opened on; three bytes is a cheaper price than a flag nobody would find in time, and the parsers that show a
junk first column are the minority that pays for it.

No CsvHelper dependency is taken. The framework's export input is already a rectangle of stringified
shaped values, the escaping rules are a page of code, and a published framework that takes a dependency
imposes it on every consumer of every package pin
([ADR-038](038-supply-chain-provenance.md), [ADR-016](016-lockstep-versioning-masstransit-pin.md)).

### Column names come from the same shaper the JSON response uses
`ResolveColumns` (`EntityCsvExporter.cs`) takes the header row from the keys of the first row of page one,
normalized by `ShapeRow` (`EntityCsvExporter.cs`): a field-subset request already arrives as a shaped
dictionary from the query service, and a full-DTO request is shaped by `QueryFieldService.ShapeData`
(`Source/Core/MMCA.Common.Application/Services/Query/QueryFieldService.cs`), the single-row sibling of the
`ShapeCollectionData` the JSON reads run over a page. Both project through the same cached accessors and write
each value under its camelCase name via `JsonNamingPolicy.CamelCase` (`QueryFieldService.cs`), so there is no
second naming convention to keep in step. When page one comes back empty there is no row to read keys from, so
the columns fall back to reflection over `TEntityDTO` in property-declaration order, filtered by the requested
fields (`EntityCsvExporter.cs`), which is the order the shaper would have produced had there been a row.

The one place the CSV columns are not the JSON property names is subtraction, never renaming: both paths
drop the columns CSV cannot render faithfully (`IsExportableColumn`, `EntityCsvExporter.cs`, applied by type),
so a binary or collection-typed property is absent from the file while it is present in the JSON
response for the same request.

### `IEntityControllerBase` is deliberately not touched
The endpoint is a base-class method only. Adding a member to the public
`IEntityControllerBase` interface
(`Source/Presentation/MMCA.Common.API/Controllers/IEntityControllerBase.cs`) is breaking for any
consumer that implements it explicitly rather than inheriting the base, and a default interface member
would hide that break behind a runtime surprise instead of removing it. This is the same reasoning
[ADR-073](073-multi-tenancy-model.md) applies to the new `IPhysicalDbContextFactory.Create` overload.

### The streamed response passes the failure filter untouched
`UnhandledResultFailureFilter` acts only when the action result is an `ObjectResult` carrying a failed
`Result` (`Source/Presentation/MMCA.Common.API/Middleware/UnhandledResultFailureFilter.cs`). `ExportAsync`
returns an `EmptyResult` (`EntityControllerBase.cs`), which is neither, so it flows through the filter
pipeline unmodified and the [ADR-013](013-result-pattern.md) contract stays intact for the JSON routes
without a special case for this one. A failure detected before streaming begins, the caller-gate and
fail-closed 403s included, still returns through `HandleFailure` (`EntityControllerBase.cs`).

### The route is inherited; the rows need a declared scope or an opt-in
By default, ADC, Store, and Helpdesk inherit the `/export` route on every `EntityControllerBase`
derivative the moment they take the pin, and no registration call exists to make. Since v1.218.0 the route alone
returns rows only where a row scope is declared (a controller hook or a registered
`IEntityScopeProvider`) or the controller opts in through `AllowUnscopedExport`.

A derivative can also remove the inherited action, by overriding `ExportAsync` and marking the override
`[NonAction]`. Store does this on two controllers whose own reads are public and output-cached:
`ProductsController` and `CategoriesController`
(`Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/`). The inherited product reads show only
products on sale; the category reads return every category but embed and count only the products on sale
(`ShopCategoryQueryService`). Their staff siblings serve the export at the
same addresses: `ProductManagementController` through `[HttpGet("~/Products/export")]` and
`CategoryManagementController` through `[HttpGet("~/Categories/export")]` (`Controllers/Management/`). Both
carry a class-level `[HasPermission]`, opt in with `AllowUnscopedExport => true`, are not output-cached, and
override `ExportFileNamePrefix` so the file is named after its address.

Helpdesk's `TicketsController` derives from the base at
`Source/Modules/Tickets/MMCA.Helpdesk.Tickets.API/Controllers/TicketsController.cs` and carries one
line of export code: `AllowUnscopedExport => true`, because tickets are a shared queue every
caller of the controller already lists in full. The visible work in the ADC and Store sweep PRs is
re-baselining the OpenAPI contract snapshots asserted by `OpenApiContractTestsBase`
([ADR-058](058-runtime-conformance-suites-as-a-package.md)), which otherwise fail on the added path;
Helpdesk subclasses no `OpenApiContractTestsBase` and has no snapshots to move.

### The import side is a file upload with a dry run
The twin of the export is a file-import endpoint, and its contract is a set of shared conventions in
`MMCA.Common/Source/Core/MMCA.Common.Shared/Imports/ImportConventions.cs`, not a base-class action.
A dry run is asked for through a form or query field named `ImportConventions.DryRunFieldName`
(`"dryRun"`), default false; it writes nothing and answers 200 with a report. A synchronous
commit answers 200 with a report, and a queued commit answers 202 with the application's own run DTO. A file-level problem (a malformed file, missing columns, a file over the size cap) is a 400
Problem Details, never a report, and a row-level problem is an `ImportRowErrorDTO` (file line, optional
column, code, message; `Imports/ImportRowErrorDTO.cs`) in the report (`ImportConventions.cs`).
ADC is the only adopter today, and Store and Helpdesk do not use it. ADC adopts it partially: its
server-side roster report derives from `ImportReportDTO`
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Tickets/UseCases/ImportTicketRoster/TicketRosterImportReport.cs`),
but the 200 dry-run body on the wire is its own `TicketRosterImportResultDTO` mapped by `ToResult()`
(which carries no row errors), not an `ImportReportDTO`
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/TicketRosterImportController.cs`).

## Rationale
- **A route is an unambiguous request; an `Accept` header is a preference.** Given a cache policy that
  ignores `Accept` and a pipeline configured to never return 406, a client that negotiates has no way to
  know what it got. A separate path makes the request explicit and the response deterministic, and it does
  it without editing two settings that every consumer's every endpoint depends on.
- **The cheapest correct fix beats the most idiomatic one here.** `OutputFormatter` is the textbook answer
  and would have been right if the two findings had gone the other way. The cost of making them go the
  other way (a 406 behavior change plus a cache-entry multiplier on the read-scaling path) is paid by
  every consumer for a feature used by few.
- **Page-looping reuses a read that is already correct.** Filtering, validation, sorting, projection,
  include handling, and DTO mapping stay exactly as the paged route runs them, so an export cannot
  disagree with the grid it was launched from, and no new code touches the query pipeline in this wave.
- **A hard ceiling with a signal beats an unbounded stream.** 100,000 rows is a number an operator can
  reason about; an unbounded export is a way to hold a connection and a database read open for as long as
  the data allows. `X-Export-Row-Limit` names the boundary up front rather than hiding it, and a trailing
  marker row says when the export ran into it (or, when a later page query returns a failed `Result`, that
  the read stopped before the rows ran out).
- **A framework declines dependencies its consumers cannot decline.** Every pin MMCA.Common takes is one
  its packages carry into three applications under lockstep versioning (ADR-016), and RFC 4180 quoting is
  small, stable, and fully testable in-repo.
- **One naming source keeps two formats honest.** Deriving the header row from the same shaper the JSON
  response uses makes the CSV columns a projection of an existing contract instead of a second one. CSV
  subtracts from that contract (the columns it cannot render) and never renames within it.

## Trade-offs
- **Every derivative gains the route by default, and every consumer has to declare what it returns.** The route is
  inherited unless the derivative removes it with `[NonAction]`, but since v1.218.0 an unscoped bulk read is opt-in: a controller with no row
  scope answers 403 `Export.RowScopeRequired` until it overrides `AllowUnscopedExport`
  (`EntityControllerBase.cs`). The cost moved from exposure to work: the v1.218.0 sweep had every
  consumer either declare a scope or opt in controller by controller, and a scoped resource that was safe
  to page 20 rows at a time is still exportable 100,000 rows at a time by the same caller.
- **Ownership scoping does not carry over by default.** The read specification is null unless a controller
  overrides the read hook or an `IEntityScopeProvider` is registered for the entity. Before v1.218.0 that
  meant a controller whose list endpoints row-scope by owner (the ADR-033 ownership axis) still answered
  `/export` unscoped: during the v1.150.0 sweep this would have let a Store customer token export every
  customer's orders. The v1 mitigation is gating: consumers with owner-scoped reads override `ExportAsync`
  behind a privileged-role posture (Store and ADC did, with a test pinning each gate); since v1.327.0 that
  caller gate is declared through the `AuthorizeExport()` hook (`EntityControllerBase.cs`) rather than an
  `ExportAsync` override. The follow-up shipped in v1.151.0 as a synchronous export-only hook whose result the
  export applied to every page it streamed. v1.165.0 widened it: the hook is
  `GetReadSpecificationAsync(CancellationToken)` (`EntityControllerBase.cs`), honored by all **seven** read
  actions (the cursor read and the changes read among them), and v1.353.0 removed the export-only one.
  Asynchrony is the point: row scoping is usually resolved through a query handler or a claim lookup that hits
  a store, and a synchronous hook forced such a controller to hand-override every read action just to get an
  `await` in first. With the hook not overridden and no provider registered the specification is null, which
  leaves the JSON reads unscoped and, since v1.218.0, makes the export refuse unless `AllowUnscopedExport`
  opts in; the specification is resolved once per request so one instance filters every page of the loop.
  v1.343.0 adds the second way to declare the scope, an `IEntityScopeProvider` in DI, which the default hook
  returns. Store scopes that way: `OrderScopeProvider`
  (`Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Scoping/OrderScopeProvider.cs`) and
  `ShoppingCartScopeProvider` (`ShoppingCarts/Scoping/ShoppingCartScopeProvider.cs`), registered by the module
  scan at `Source/Modules/Sales/MMCA.Store.Sales.Application/DependencyInjection.cs`, narrow a customer to
  their own rows, and neither controller overrides the read hook. Both controllers declare the fail-closed
  owner check as `AuthorizeExport() => ResolvableOwnerGate()`
  (`Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/OrdersController.cs`; `ShoppingCartsController.cs`).
  `OrdersController` has no `ExportAsync` override, and the one on `ShoppingCartsController` only carries
  `[AllowMissingOwner]` and delegates to the base. Both providers return null for an administrator, so both
  controllers also opt that role in with `AllowUnscopedExport => OwnershipHelper.IsAdmin(...)`
  (`OrdersController.cs`, `ShoppingCartsController.cs`); without it an admin export would be refused. ADC's
  Conference controllers express their read predicates as specifications by overriding the hook
  (`Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/EventsController.cs`,
  `Controllers/Questions/QuestionAnswersControllerBase.cs` for both question-answer controllers,
  `Controllers/Sessions/SessionsController.cs`, `Controllers/Speakers/SpeakersController.cs`,
  `Controllers/Sponsors/SponsorsController.cs` among others), opt their privileged readers in through
  `AllowUnscopedExport` (for example `EventsController.cs`, `SessionsController.cs`, `SpeakersController.cs`,
  `SponsorsController.cs`, and the Organizer only at `QuestionAnswersControllerBase.cs`;
  `CategoryItemsController`, `ConferenceCategoriesController` and `QuestionsController` opt every caller in
  with `=> true`, `Controllers/Questions/QuestionsController.cs`), and narrow the download audience anyway
  through `AuthorizeExport()` on twelve controllers. Nine use
  `IsPrivileged ? Result.Success() : ExportNotPermitted()` (`Controllers/Activities/ActivitiesController.cs`,
  `Controllers/Events/EventSpeakersController.cs`, `Controllers/Partners/PartnersController.cs`,
  `Controllers/Sessions/SessionCategoryItemsController.cs`,
  `Controllers/Sessions/SessionSpeakersController.cs`, `Controllers/Sessions/SessionsController.cs`,
  `Controllers/Speakers/SpeakerCategoryItemsController.cs`, `Controllers/Speakers/SpeakersController.cs`,
  `Controllers/Sponsors/SponsorsController.cs`), Events uses `IsPrivilegedConferenceReader()`
  (`EventsController.cs`), and the two question-answer controllers admit the Organizer only
  (`Controllers/Events/EventQuestionAnswersController.cs`,
  `Controllers/Sessions/SessionQuestionAnswersController.cs`). Four of them (Activities, Partners, Speakers,
  Sponsors) still override `ExportAsync`, only to carry a `[HasPermission(ConferencePermissions.*Manage)]`
  attribute and delegate to the base (for example `SponsorsController.cs`). It is a deliberate
  privileged-reader-only policy on a whole-catalog file, not a gap in what the framework can scope. v1.151.0
  also hardened the formatter: binary and collection properties produce no column instead of rendering type
  names (`IsExportableType`, `EntityCsvExporter.cs`, which excludes `byte[]`, `ReadOnlyMemory<byte>` and
  non-string enumerables), and a `fields=` request naming one fails validation up front (`ValidateFields`,
  `EntityCsvExporter.cs`, called in `ExportAsync` at `EntityControllerBase.cs`, right after the
  `AuthorizeExport()` caller gate).
- **N queries, not one stream.** An export at the default settings is up to 200 round trips
  (`MaxExportRows` 100,000 over `MaxPageSize` 500), each with its own `Skip`/`Take`, and it holds a
  response open for their combined duration. There is no export-specific timeout budget: the page loop
  (`EntityCsvExporter.cs`) opens no `CancellationTokenSource` of its own, so the limits are the
  row cap and whatever the host and client already enforce.
- **A short file is signalled where spreadsheets do not look.** The one export header,
  `X-Export-Row-Limit`, names the ceiling and never says whether the export hit it, and both trailing
  comment rows that do say so (truncated at the cap, incomplete on a mid-stream failed `Result`) are
  invisible to a user who double-clicks the downloaded file: each opens as one more row at the bottom of a
  sheet. A partial export can therefore be read as a complete one. An export cut off by an exception after
  streaming began has no marker row at all, so nothing in the file says it is short.
- **No `Accept: text/csv` support at all.** A client that negotiates instead of routing gets JSON. That is
  the behavior this record chose, and it is still surprising to anyone who expects a modern API to answer
  a media type request.
- **The framework now owns a CSV implementation.** Embedded quotes, embedded newlines, a leading
  separator, and encoding all become framework correctness obligations covered by framework tests. The
  spreadsheet formula-injection question (a cell whose value begins with `=`, `+`, `-`, or `@`) is answered
  by the shipped writer, and answered in the exposed direction: it does **not** prefix or otherwise
  neutralize such values (`Serialization/CsvWriter.cs`; pinned by
  `CsvWriterTests.WriteRow_FormulaLikeValue_IsWrittenVerbatim`, `Tests/Core/MMCA.Common.Shared.Tests/Serialization/CsvWriterTests.cs`), because CSV is treated here as a data-faithful
  format and mangling a field that opens with a minus sign would corrupt legitimate negative numbers. The
  price is a known spreadsheet risk carried by every consumer: a host that opens untrusted exports has to
  import them as text rather than double-click them.
- **CSV flattens, and the query surface does not.** A collection-valued field has no natural cell and is
  dropped as a column (`IsExportableType`, `EntityCsvExporter.cs`). A nested or class-typed field
  is kept and rendered by a framework convention, not a standard (`CsvWriter.FormatCell` and `FormatObject`, `Serialization/CsvWriter.cs`): an `IFormattable` value in its invariant form,
  `Money` as amount and currency code (`"49.99 USD"`), `Currency` as its code, a type
  whose `ToString` is compiler-generated or inherited from `object` as compact web-default JSON (`HasNoValueText`), and any other type as its own `ToString` text. The `Money`
  and `Currency` cells do not round-trip back into the JSON shape those values have on the sibling read
  routes.
- **The endpoint is not output-cached, by construction.** Every export is a live read against the database,
  which is correct for an operator extract and means an export cannot be absorbed by the cache tier the
  way the read routes are ([ADR-019](019-rate-limiting.md) rate limiting is the only load control on it).
- **Adding an endpoint to a shared base moves every consumer's OpenAPI document in one release.** Under
  lockstep versioning (ADR-016) there is no phased rollout: the consumers with OpenAPI contract tests (ADC
  and Store) re-baseline their contract snapshots (ADR-058) in the same sweep.

## Revision (2026-10-01)
No decision or rationale changed. The CSV machinery now lives outside the controller, in the internal static
`EntityCsvExporter<TEntityDTO>` (`Source/Presentation/MMCA.Common.API/Export/EntityCsvExporter.cs`): the page
loop, both trailing markers, column resolution and row shaping (renamed `ResolveColumns` and `ShapeRow`), the
exportability checks and field validation (renamed `ValidateFields`), along with the `StreamWriter` and BOM
write. The controller keeps the action, the row scope, the file name and the headers
(`EntityControllerBase.cs`), and passes `BeginExportResponse` and `LogExportPageFailure` to the exporter as
callbacks. Two statements are corrected to match the code: a short page ends the loop only once the rows
written reach the reported `TotalItemCount`, because the pipeline clamps pages (`IsLastPage`,
`EntityCsvExporter.cs`; the clamp is `EntityQueryPipeline.cs`), and at a cap that falls on a page boundary
truncation is decided from that total (`EntityCsvExporter.cs`). The contract-snapshot sweep work applies to
ADC (four `OpenApiContractTestsBase` subclasses) and Store (three), not to Helpdesk, which has none. ADC also
commits build-time OpenAPI documents that list the added `/export` paths
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/openapi/MMCA.ADC.Conference.Service.json`).

## Revision (2026-10-06)
- The export decision changed, which the 2026-10-01 revision predates: since v1.218.0 (a Breaking entry in
  `MMCA.Common/CHANGELOG.md`) the export is fail-closed. A null read specification plus the default
  `AllowUnscopedExport => false` (`EntityControllerBase.cs`) answers 403 `Export.RowScopeRequired`. The Status block, the new "An unscoped export is refused unless the
  controller opts in" decision, the adoption section and the first two trade-offs are rewritten: the route
  is still inherited automatically, but an unscoped bulk read is now opt-in rather than opt-out.
- Corrected: Helpdesk's `TicketsController` is not free of export code; it opts in with
  `AllowUnscopedExport => true` (`TicketsController.cs`). Store's `OrdersController` and
  `ShoppingCartsController` opt administrators in, and `ShoppingCartsController` carries
  its own `ExportAsync` owner-check override; ADC's Conference controllers opt privileged
  readers in (for example `EventsController.cs`).
- Added: since v1.219.0 (`CHANGELOG.md`) each page is rendered into an in-memory buffer and copied to
  the response with awaited writes only (`EntityCsvExporter.cs`, `DrainAsync`), so
  the export no longer fails on a host that forbids synchronous I/O. `IsExportableType` also excludes
  `ReadOnlyMemory<byte>`.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. No decision, default or rationale changed: the dedicated route, the page
loop, the fail-closed unscoped export, the unconditional BOM, the absence of formula-injection neutralization
and the ADC privileged-reader `Forbid` gates all hold as written.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. No decision, default or rationale changed: the cache policy still varies
by query string and resolved tenant only (never by `Accept`), bypass-role callers still skip lookup and
storage, and ADC's Conference controllers still scope reads, opt privileged readers in and keep their `Forbid`
gates on bulk export.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. No decision, default or rationale changed: the dedicated route, the page
loop, the fail-closed unscoped export, the unconditional BOM and the ADC privileged-reader `Forbid` gates all
hold as written. One trade-off and the Related list are corrected.

1. Corrected: the "CSV flattens" trade-off said a collection-valued shaped field gets a writer-convention
   rendering. It does not: a non-string enumerable is dropped as a column (`IsExportableType`, `MMCA.Common/Source/Presentation/MMCA.Common.API/Export/EntityCsvExporter.cs`), as the
   column-subtraction section already says. Only nested or class-typed values are rendered by
   convention (`IFormattable` invariant, `Money` as amount and currency code, `Currency` as its code, a type with compiler-generated or inherited `ToString` as compact JSON, anything else as its own
   `ToString`; `MMCA.Common/Source/Presentation/MMCA.Common.API/Export/CsvWriter.cs`, `MMCA.Common/CHANGELOG.md`).
2. Corrected: Related credited ADR-016 and ADR-038 with "why a public interface gains no member".
   Neither carries that reasoning; ADR-073 does (the deliberately non-default
   `IPhysicalDbContextFactory.Create` overload), and the body already cites it. ADR-073 is added to
   Related and the second clause is dropped from the ADR-016/ADR-038 gloss.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. No decision, default or rationale changed: Store's ownership scoping
through both read hooks, the fail-closed owner checks on the two `ExportAsync` overrides and the administrator
opt-in through `AllowUnscopedExport` hold as written.

1. The code references in this ADR were re-checked against the source. The Trade-offs text now names
   `ShoppingCartsController.cs` on its async-hook reference, which previously read as an `OrdersController`
   one.

## Revision (2026-11-23)
Re-verified against current source. No export decision, default or rationale changed: the dedicated route, the
page loop, the fail-closed unscoped export, the unconditional BOM, the absence of formula-injection
neutralization and the `Accept`-blind cache key all hold as written. The read-hook count, the cache bypass
rule and the ADC gate list are corrected, the import-side contract is added.

1. Corrected: `GetReadSpecificationAsync` is honored by seven read actions, not five: both `GetAll`
   overloads, lookup, by-id, export, cursor and changes
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`; the summary, "all seven read actions"). The Trade-offs text now says seven.
2. Corrected: the output-cache bypass is a role OR a permission. `PublicEndpointOutputCachePolicy`
   takes `bypassPermissions` beside `bypassRoles` (`Caching/PublicEndpointOutputCachePolicy.cs`)
   and `IsBypassedCaller` checks them through `PermissionAuthorizationHandler.Holds`. The
   Context text names both.
3. Corrected: ADC keeps privileged-reader `Forbid` gates on twelve `ExportAsync` overrides, not two,
   all in the Conference API: Events, EventSpeakers, EventQuestionAnswers, Sessions, SessionSpeakers,
   SessionCategoryItems, SessionQuestionAnswers, Speakers, SpeakerCategoryItems, Sponsors, Partners and
   Activities (under
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/`, for example
   `Speakers/SpeakersController.cs`, `Sponsors/SponsorsController.cs`, `Events/EventQuestionAnswersController.cs`, `Activities/ActivitiesController.cs`). The
   Trade-offs text lists all twelve gates and gives the `AllowUnscopedExport` opt-ins (sixteen
   controllers) as examples.
4. Added: the file-import endpoint contract, as the import-side twin of this export, in a new Decision
   subsection. The conventions are
   `MMCA.Common/Source/Core/MMCA.Common.Shared/Imports/ImportConventions.cs`: a `dryRun` field
   (`DryRunFieldName`, default false) whose request writes nothing and answers 200 with a
   report; a synchronous commit answers 200 with a report and a queued commit answers 202 with the
   application's run DTO; a file-level problem is a 400 Problem Details, never a report,
   and a row-level problem is an `ImportRowErrorDTO` (`Imports/ImportRowErrorDTO.cs`) in the
   report (`ImportConventions.cs`).
5. Added: ADC is the only adopter, and Store and Helpdesk do not use the import conventions. ADC's
   `TicketRosterImportController` reads the upload through `ReadCsvAsync`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/TicketRosterImportController.cs`),
   answers a dry run with 200 and a commit with 202 and the queued run, and
   its client posts the flag under `ImportConventions.DryRunFieldName`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Services/Tickets/TicketService.cs`).
   Its server-side report derives from the framework's `ImportReportDTO`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Tickets/UseCases/ImportTicketRoster/TicketRosterImportReport.cs`),
   but `ToResult()` maps it to the roster's own `TicketRosterImportResultDTO` of counts,
   which is the response type (`TicketRosterImportController.cs`), so no `ImportRowErrorDTO` row
   travels on that endpoint today. The Decision text states this partial adoption.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. No export decision, default or rationale changed: the dedicated route, the
page loop, the 100,000-row ceiling and its markers, the fail-closed unscoped export, the unconditional BOM,
the absence of formula-injection neutralization and the `Accept`-blind cache key all hold as written. The
caller gate, the export navigation switches, the cache key's second dimension and the consumer gate mechanism
are corrected.

1. Added: `ExportAsync` now runs `protected virtual Result AuthorizeExport()`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`, `Result.Success()` by default) first, before `ValidateFields` and the
   read specification. `ExportNotPermitted()` (`Error.Forbidden`) carries
   `ExportNotPermittedErrorCode = "Export.NotPermitted"`. Shipped in v1.327.0
   (`MMCA.Common/CHANGELOG.md`). A new Decision subsection records it, the `ValidateFields`
   trade-off no longer says field validation runs first, and the ownership trade-off names the hook as
   the current caller gate.
2. Added: `ExportIncludeChildren` and `ExportIncludeFKs`, both `false` by default,
   applied; shipped in v1.313.0 (`MMCA.Common/CHANGELOG.md`). The dedicated-route
   Decision text names them.
3. Corrected: the output-cache key has two `VaryByValues` dimensions, not one. Besides the tenant
   (`Caching/PublicEndpointOutputCachePolicy.cs`), the resolved API version is stamped under
   `ApiVersionVaryByKey` (stamped; a host with no `IApiVersionReader` stamps
   nothing), read from the `api-version` header
   (`Startup/WebApplicationBuilderExtensions.cs`), and a request whose version cannot be read skips
   lookup and storage. Nothing varies by `Accept`, so the forcing finding holds.
4. Corrected: ADC no longer keeps `Forbid` gates in twelve `ExportAsync` overrides. The same twelve
   Conference controllers override `AuthorizeExport()`: nine with
   `IsPrivileged ? Result.Success() : ExportNotPermitted()`, Events with
   `IsPrivilegedConferenceReader()`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/EventsController.cs`),
   and the two question-answer controllers with an Organizer-only check
   (`Events/EventQuestionAnswersController.cs`, `Sessions/SessionQuestionAnswersController.cs`).
   Only Activities, Partners, Speakers and Sponsors keep an `ExportAsync` override, carrying a
   `[HasPermission]` attribute and delegating to the base (`Sponsors/SponsorsController.cs`).
   No export path calls `Forbid()`.
5. Corrected: Store's `OrdersController` no longer overrides `ExportAsync`; its fail-closed owner check
   is `AuthorizeExport() => ResolvableOwnerGate()`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/OrdersController.cs`, the gate). `ShoppingCartsController` declares the same check, and its `ExportAsync`
   override exists only to carry `[AllowMissingOwner]`.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. No export decision, default or rationale changed: the caller gate, the
export navigation switches, the dedicated route, the page loop and the fail-closed unscoped export all hold as
written.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The dedicated route, the caller gate, the page loop and the fail-closed
unscoped export (`AllowUnscopedExport` still defaults to `false`) all hold as written. The default body of
`GetReadSpecificationAsync` did change, and behaves as before only where no scope provider is registered.
Where a row scope can be declared, and how Store declares its own, are corrected.

1. Added: since v1.343.0 (`MMCA.Common/CHANGELOG.md`) the default `GetReadSpecificationAsync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`)
   resolves a registered `IEntityScopeProvider<TEntity, TIdentifierType>`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/Scoping/IEntityScopeProvider.cs`)
   and falls back to `GetExportSpecification()` (null by default) only when none is registered
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Scoping/EntityReadScope.cs`). A null scope
   from a provider is final and does not consult the fallback; the export then refuses unless
   `AllowUnscopedExport` opts in. The fail-closed and inherited-route Decision subsections and the
   ownership trade-off say so.
2. Corrected: Store's `OrdersController` and `ShoppingCartsController` no longer override either read
   hook. Their reads and exports are scoped by `OrderScopeProvider`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Scoping/OrderScopeProvider.cs`)
   and `ShoppingCartScopeProvider` (`ShoppingCarts/Scoping/ShoppingCartScopeProvider.cs`),
   registered at `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/DependencyInjection.cs`.
   ADC and Helpdesk register no provider: ADC's Conference controllers keep their hook overrides, and
   Helpdesk's `TicketsController` keeps its `AllowUnscopedExport => true`.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)
The route, the caller gate, the page loop and the fail-closed refusal are unchanged. MMCA.Common v1.353.0
removes `GetExportSpecification()`.

1. **One hook scopes the export and the reads.** The old hook's name said "export" while its result scoped
   every read, and it yielded to a registered `IEntityScopeProvider`. Only `GetReadSpecificationAsync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`) remains,
   and an override of it replaces a provider for the reads and the export. A consumer moves its override
   there; nothing else about the export changes for it. ADC moved `EventsController` and the two
   question-answer controllers, which now share a base that holds the hook and the `AllowUnscopedExport`
   opt-in.
2. **A declared provider is registered by the module scan** ([ADR-033](033-resource-ownership-authorization.md),
   Revision 2026-12-24), so an export is no longer refused because a provider was written and never registered.
3. **`fields=` on the export follows the reads.** The columns are trimmed from the mapped row, and a name the
   response does not carry answers 400 ([ADR-034](034-generic-entity-query-layer.md), Revision 2026-12-24).

## Revision (2027-01-01)
Re-verified against current source. The dedicated route, the caller gate, the page loop, the row ceiling and
its truncation marker, and the fail-closed unscoped export all hold as written. What the incomplete marker
covers, and whether a derivative must keep the inherited route, are corrected.

1. **The incomplete marker covers a returned failure, not an exception.** `EntityCsvExporter.WriteAsync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Export/EntityCsvExporter.cs`) writes
   `# export incomplete after N rows` and reports to `LogExportPageFailure` only when a later page query
   returns a failed `Result`. It catches nothing, and neither does `ExportAsync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`). The default
   `EntityQueryService` (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs`)
   returns a failure only from request validation, so a database error on a later page is an exception and
   the response is cut off with no marker and no export warning. The row-ceiling Decision subsection, the
   Rationale and the short-file trade-off say so.
2. **A derivative can remove the inherited route.** Store's `ProductsController` and `CategoriesController`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/`) mark their `ExportAsync`
   overrides `[NonAction]`, and `ProductManagementController` and `CategoryManagementController`
   (`Controllers/Management/`) serve `/Products/export` and `/Categories/export` instead, behind a
   class-level `[HasPermission]`. ADC and Helpdesk remove none. The inherited-route Decision subsection and
   the first trade-off record it.

## Related
[ADR-034](034-generic-entity-query-layer.md) (the generic entity surface and query contract this extends,
and the `MaxUnboundedResultLimit` ceiling that forced the page loop),
[ADR-040](040-authenticated-output-caching-for-public-reads.md) (the output-cache policy whose
`Accept`-blind cache key is one of the two forcing findings),
[ADR-013](013-result-pattern.md) (the `Result` contract at the edge and the unhandled-failure filter the
streamed result passes through untouched),
[ADR-058](058-runtime-conformance-suites-as-a-package.md) (the shipped OpenAPI contract snapshots ADC and
Store re-baseline for the added path),
[ADR-016](016-lockstep-versioning-masstransit-pin.md) and [ADR-038](038-supply-chain-provenance.md) (why a
published framework declines a CSV dependency),
[ADR-073](073-multi-tenancy-model.md) (the same no-default-interface-member reasoning that keeps
`IEntityControllerBase` untouched),
[ADR-019](019-rate-limiting.md) (the per-principal limiter that is the only load control standing in front
of a bulk read), [ADR-076](076-data-subject-export.md) (the other export in this wave, and the boundary
between a data-subject package assembled for one person and an operator's filtered extract of a table).
