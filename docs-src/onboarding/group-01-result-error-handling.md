# 1. Result & Error Handling

**What this group covers.** This is the first capability chapter, and it is deliberately first
because the pattern it teaches underpins almost every other one in the guide. Before you read a
command handler, a domain factory, a controller action, or a gRPC call in any later chapter, you
need the **Result pattern** in your head: in this codebase an operation that can fail in an
*expected* way does not throw, it **returns** a value that is either a success or a structured
failure. The nineteen types here are that value ([`Result`](#result) and its small combinator
surface), the error it carries ([`Error`](#error)), the classification that drives HTTP and gRPC
status codes ([`ErrorType`](#errortype) plus the [`ErrorTypeSeverity`](#errortypeseverity) ranking
that picks *which* error speaks for a multi-error failure), the JSON machinery that lets a result
survive a round trip through the distributed cache
([`ResultJsonConverterFactory`](#resultjsonconverterfactory), [`ResultConverter`](#resultconverter),
[`PropertyReader`](#propertyreader)), and the collection envelopes that the generic list reads come back
in, offset ([`CollectionResult<T>`](#collectionresultt),
[`PagedCollectionResult<T>`](#pagedcollectionresultt), [`PaginationMetadata`](#paginationmetadata))
and keyset ([`KeysetPageRequest`](#keysetpagerequest),
[`KeysetCollectionResult<T>`](#keysetcollectionresultt), [`KeysetCursor`](#keysetcursor)), plus the
change-feed entry a delta read pages through
([`EntityChange<TEntityDTO, TIdentifierType>`](#entitychangetentitydto-tidentifiertype)) and a small
RFC 4180 reader that turns a malformed upload into a validation failure rather than an exception
([`CsvReader`](#csvreader), its [`CsvTable`](#csvtable) and [`CsvRow`](#csvrow) results, and its
private [`Parser`](#parser)), with [`CsvWriter`](#csvwriter) as its writing half. The primer
introduces the idea in [§2](00-primer.md#2-architectural-styles-this-codebase-commits-to); this
chapter is where it becomes concrete. The governing decision is
[ADR-013](https://ivanball.github.io/docs/adr/013-result-pattern.html): expected failures are
transport-agnostic values, only the edge maps them to HTTP or gRPC, and exceptions stay for the
genuinely exceptional.

Every type in this chapter lives in `MMCA.Common.Shared`, the innermost layer, which is why the Blazor
WebAssembly client can reference the exact same `Result`, `Error` and `PagedCollectionResult<T>` the
server-side query service produced, with no EF Core or ASP.NET dragged along. That placement is
[Rubric §3, Clean Architecture] in miniature: an HTTP-shaped concept (`ErrorType`) is modelled as a
pure enum in the core, and the translation to a status code is deferred to the presentation layer.

## Why a return value instead of an exception

Exceptions are expensive (stack capture and unwinding), they are invisible in a method's signature,
and they conflate *programmer errors* with *business outcomes*. "This order ID does not exist" and
"this email is already taken" are not exceptional, they are routine, expected branches of normal
control flow. Modelling them as data lets the compiler see them (a method that returns `Result<T>`
advertises that it can fail), lets them be collected into a list, passed through a pipeline,
inspected, and mapped to a response without any `try`/`catch`. That decision is the single most
pervasive idiom in the two repos: practically every entity factory method, CQRS command and query
handler, and client data service returns [`Result`](#result) or `Result<T>`, and the controller
actions unwrap one. This touches [Rubric §2, Design Patterns] (which assesses whether patterns are
idiomatic and solve real problems rather than being "pattern theater", and here Result is the
genuine, codebase-wide error-flow mechanism) and [Rubric §9, API & Contract Design] (which assesses
consistent, standardized error responses, because almost every failed result flows through the
same envelope and reaches the client in the same error shape; the exceptions follow someone else's
protocol, such as the OAuth error body of `MachineTokenControllerBase` and the OAuth callback's error
redirect).

## Three pieces: classification, carrier, envelope

[`ErrorType`](#errortype) (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/ErrorType.cs`)
is the **classification axis**, a ten-member enum whose per-member doc comments name the HTTP status
each maps to: `Validation` and `Invariant` to 400, `NotFound` to 404, `Conflict` to 409,
`Unauthorized` to 401, `Forbidden` to 403, `UnprocessableEntity` to 422, `Unexpected` to 500,
`TooManyRequests` to 429 (a temporary refusal such as a sign-in lockout), and `Unavailable` to 503
(a dependency that failed or did not answer in time). There is deliberately no "unclassified"
member: every error names a meaning, and the remarks give the rule for choosing one, `Validation`,
`Invariant` or `UnprocessableEntity` when the caller can fix the request, `Unavailable` when
retrying later can succeed, and `Unexpected` when neither holds. The numeric values are pinned
explicitly so an in-process or persisted value never moves, and 7 is retired (it was the removed
`Failure` member) and must not be reused, which is also why the enum carries a `CA1027` suppression.
`Unexpected` is the one to internalize: it is reserved for a genuine server-side fault that the
caller cannot fix by changing the request and that retrying will not cure, and its doc comment is
explicit that it must never be used for a business-rule violation.

[`Error`](#error) (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Error.cs`) is the
**carrier**, an immutable positional `record` with a machine-readable `Code` (for example
`"Order.NotFound"`, used for programmatic branching and, per
[ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html), as the localization key),
a human-readable `Message`, an `ErrorType`, and optional `Source` / `Target` context. Ten factory
methods, one per `ErrorType`, each hard-code the correct classification, so a caller that goes
through `Error.NotFoundError(...)` cannot pair it with the wrong type. Three pre-built static
singletons (`Error.NotFound`, `Error.AlreadyDeleted`, `Error.InvalidEntityField`) cover the
ubiquitous cases with one shared code each, and `WithSource` / `WithTarget` enrich an error through
`with`-expression copies, with `For<TTarget>(source)` setting both at once, the target being the
simple type name. One property sits outside the positional record: an optional `RetryAfter`, set
with `with { RetryAfter = ... }` on a `TooManyRequests` or `Unavailable` error so the HTTP edge can
tell the caller how long to wait, as the `Retry-After` header of a 429 or a 503. The `Unexpected`
factory's doc comment draws the line between the two server-side categories: a dependency that
failed or timed out belongs on `Unavailable`, not `Unexpected`.

[`Result`](#result) (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Result.cs`) is the
**outcome envelope**, either a success (no errors) or a failure carrying one or more `Error`s. The
sealed generic `Result<T>` (same file) adds a `Value` on the success path and the functional
combinators that make the pattern ergonomic.

## The railway, in one picture

"Railway-oriented programming" is the mental model: imagine two parallel tracks, a success track and a
failure track. An operation that takes the current result as input is skipped if the result is already
a failure (the train stays on the failure track), and runs only if it is a success, where it may stay
on the success track or switch to failure. Control flows forward without nested
`if (result.IsFailure)` checks.

The surface is deliberately small. On `Result<T>` there are four combinators.
`Match(onSuccess, onFailure)` terminates the railway by collapsing both tracks to a single value,
guaranteeing that exactly one branch runs. `Map(mapper)` transforms the success value while
propagating errors untouched. `Bind(binder)` and `BindAsync(binder)` are the **monadic bind**,
synchronous and asynchronous: they short-circuit on failure, returning the original errors without
invoking `binder`, and otherwise hand the success value to the next result-returning operation. For
a sequence of steps, though, the type's own doc comment names the house idiom, an early return
through `TryGetValue(out value)`, rather than a long chain: its `out` parameter carries
`[MaybeNullWhen(false)]`, so the compiler tracks the check, the value needs no `!` in the success
branch, and deleting or reordering the check breaks the build instead of letting a null escape.
Reading `Value` directly yields the default of `T` on a failure, which is exactly the slip
`TryGetValue` exists to prevent.

The non-generic base carries the valueless equivalents, `Match` and `Bind`. It also owns
`Combine(params ReadOnlySpan<Result> results)`, the **aggregate-all-failures** combinator that runs
several invariant checks and returns *all* their errors at once rather than failing on the first.
That is the workhorse of domain factory methods
(`Result.Combine(CheckName(name), CheckDate(date), ...)`), its `ReadOnlySpan` parameter avoids a
heap allocation in the common case, it allocates the aggregated error list only when something
actually failed, and it rejects an empty call outright because combining nothing has no defensible
answer.

Three implicit conversions remove the remaining ceremony: an `Error` lifts into a failed `Result`
(with the named alternate `FromError` for callers that prefer it) or into a failed `Result<T>`, and
a bare value lifts into a successful `Result<T>`, so a guard clause writes `return someError;` and a
happy path writes `return theValue;`. Keeping the surface to these few members, with no task-lifting
extension layer over `Task<Result<T>>`, is a [Rubric §15, Best Practices & Code Quality] choice: an
`await`, a `TryGetValue` guard and an early return read the same in every handler, so there is one
way to compose a sequence rather than several.

## Construction discipline, and the invariant it buys

You cannot `new` a `Result<T>` directly: its constructors are `internal`, and the non-generic base's
own constructor is `private protected`, so no subclass outside the assembly can bypass the failure
guards. Outside that assembly the only way to produce a result is through the static factory methods
on the base [`Result`](#result) class (`Success` / `Failure`) or the implicit conversions that call
them. That is what guarantees the invariant the rest of the codebase relies on: a result is *always*
either a clean success or a non-empty failure, never a half-built object. Two details make it
airtight. First, the valueless success is a single cached immutable instance and the error list is
allocated lazily, so a successful `Result` allocates nothing and a successful `Result<T>` allocates
only itself. Second, `ThrowIfNoErrors` throws `ArgumentException` when a failure factory is handed
an empty collection, because `IsSuccess` is derived from the error count and an accidentally-empty
collection would otherwise turn an explicit `Failure(...)` call into a *success*. Both the
non-generic `Failure` and the generic failure constructor route through that guard. Likewise,
[`Error`](#error)'s factory methods are the canonical construction path because they fix the
code-to-classification pairing at the call site. This is quiet [Rubric §15, Best Practices & Code
Quality] work: the type system and the factories, not documentation, keep the envelope well-formed.

## Severity, not position, classifies a failure

`Result.Combine` aggregates errors in **evaluation order**, so if a transport picked the first error
to classify the whole failure, an incidental validation failure evaluated early could downgrade a
real 403 or 500 into a 400. [`ErrorTypeSeverity`](#errortypeseverity)
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/ErrorTypeSeverity.cs`) is the answer: one
ranking over `ErrorType`, held in a `FrozenDictionary` because the table is fixed at startup and
read on every failure path. The ranks are `Unexpected` 70, `Unavailable` 65, `Unauthorized` 60,
`Forbidden` 50, `TooManyRequests` 45, `Conflict` 40, `NotFound` 30, `UnprocessableEntity` 20, and
`Invariant` and `Validation` both 10, so a broken server outranks a down dependency, which outranks
anything the caller did. `Rank` returns zero for an unmapped type, so a category added to
`ErrorType` without a rank here can never silently outrank a real 403 or 500. `MostSevere(errors)`
then picks the representative error with a deliberately index-based loop that keeps the earliest
error on a tie, its comment explaining that a LINQ `MaxBy` would allocate an enumerator and a
comparer closure on a path that runs for every failure response.

The point of hoisting this into `MMCA.Common.Shared` rather than into one presentation package is that
**both** edges classify the same aggregate identically: the HTTP side calls it from
`ErrorHttpMapping.GetStatusCode(IReadOnlyList<Error>)`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ErrorHttpMapping.cs`) and the gRPC
side from `ToRpcException`
(`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/ResultGrpcExtensions.cs`). Every error still
travels in the payload; ranking selects the status only. This is the 2026-08-26 and 2026-08-27
revision of [ADR-013](https://ivanball.github.io/docs/adr/013-result-pattern.html), and it is
[Rubric §9, API & Contract Design] in the small: the meaning of a failure must not depend on the order
in which its causes happened to be evaluated.

## Making a result survive a round trip

The construction discipline above creates a problem the moment a result must be *serialized*:
because the constructors are not public (`private protected` on `Result`, `internal` on `Result<T>`)
and the properties are get-only, System.Text.Json's default reflection-based deserializer cannot
rehydrate one. That matters because the CQRS query-caching decorator
[`CachingQueryDecorator<TQuery, TResult>`](group-05-cqrs-pipeline.md#cachingquerydecoratortquery-tresult)
writes the whole result of a cacheable query through `ICacheService`, never a failure
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/CachingQueryDecorator.cs`),
and those results are `Result<...>` values (see [Chapter 5](group-05-cqrs-pipeline.md) and
[Chapter 9](group-09-caching.md)).

[`ResultJsonConverterFactory`](#resultjsonconverterfactory)
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Serialization/ResultJsonConverterFactory.cs`) is the
fix: a `JsonConverterFactory` attached to both `Result` and `Result<T>` via `[JsonConverter(...)]`
whose `CanConvert` matches the non-generic `Result` and any closed `Result<T>` and whose
`CreateConverter` hands back the right per-type converter. It writes a compact
`{"value": ..., "errors": [...]}` shape and, crucially, rebuilds the object *through the public
factory methods*, so a round-tripped result obeys exactly the same success-or-non-empty-failure
invariant a freshly built one does.

[`ResultConverter`](#resultconverter) is the private nested `JsonConverter<Result>` for the
non-generic case, and a private generic `ResultConverter<T>` sibling handles the typed case. Both
lean on one small helper, the [`PropertyReader`](#propertyreader) delegate, a `ref Utf8JsonReader`
callback that the shared `ReadObject` walker invokes once per JSON property, so the object walk is
written once and each converter supplies only what to do with a property, and both emit their errors
through one `WriteErrors`. The typed converter is stricter than the untyped one on purpose: an
object carrying neither `value` nor `errors` is a corrupt or truncated cache entry, so it throws
rather than fabricate a success wrapping `null`, while the same empty object is the *legitimate*
success form for the non-generic `Result`. Without this converter the distributed cache could not
hold a handler result, which makes it quiet [Rubric §12, Performance & Scalability] plumbing.

## How a failure becomes an HTTP response

Follow a typical write through the layers. A domain factory or aggregate method validates its inputs
and returns `Result.Combine(...)`; a command handler in the application layer unwraps each step with
an early return through `TryGetValue`, so any failure ends the slice at that step; the controller
receives the `Result<T>` and, on failure, hands the errors to
[`ApiControllerBase`](group-12-api-hosting-mapping.md#apicontrollerbase)`.HandleFailure`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/ApiControllerBase.cs`). That method
delegates to [`ErrorHttpMapping`](group-12-api-hosting-mapping.md#errorhttpmapping)`.BuildFailure`,
which resolves the status from the **most severe** error present, never from position, through a
`FrozenDictionary` of all ten categories, then renders an **RFC 9457 Problem Details** body carrying
*all* the errors in an `errors` extension, each message localized when an `IErrorLocalizer` (the
framework's is [`ErrorLocalizer`](group-12-api-hosting-mapping.md#errorlocalizer)) resolves from the
request's services. A 429 whose `TooManyRequests` errors, or a 503 whose `Unavailable` errors, carry
a `RetryAfter` also gets a `Retry-After` header, the longest hint winning. An empty error list is
defended against too: `HandleFailure` answers it with a 500 rather than a silent 200. The mapping
table is shared rather than duplicated so that the controller base,
[`OAuthControllerBase`](group-12-api-hosting-mapping.md#oauthcontrollerbase) and
[`UnhandledResultFailureFilter`](group-12-api-hosting-mapping.md#unhandledresultfailurefilter)
cannot drift.

## And how the same failure crosses a service boundary, or reaches the browser

On the gRPC side, [`ResultGrpcExtensions`](group-13-grpc-contracts.md#resultgrpcextensions) carries
a *mirror* of that table, `ErrorType` to `Grpc.Core.StatusCode`, in its own `FrozenDictionary`
(`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/ResultGrpcExtensions.cs`, with `Unexpected`
mapping to `StatusCode.Internal`, `TooManyRequests` to `StatusCode.ResourceExhausted` and
`Unavailable` to `StatusCode.Unavailable`), reachable as an extension member `ToGrpcStatusCode()`. A
service implementation guards with a single `result.ThrowIfFailure()`, raising a
[`ResultFailureException`](group-13-grpc-contracts.md#resultfailureexception) that the server
interceptor
[`GrpcResultExceptionInterceptor`](group-13-grpc-contracts.md#grpcresultexceptioninterceptor)
translates through `ToRpcException`: the status comes from `ErrorTypeSeverity.MostSevere` and every
error is still written into the trailers as `error-{i}-code`, `error-{i}-message` and
`error-{i}-type` entries, plus `-source` / `-target` when present, so the far side can rebuild the
list (`ToErrors`, `ToResult`). `RetryAfter` is not among the trailers. See
[ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html) and
[Chapter 13](group-13-grpc-contracts.md).

The browser gets the same treatment from the other direction. Almost all
the API client services in `MMCA.Common.UI` return `Result` end to end (the OIDC discovery lookup,
the token refresher and the user-preference reader and writer are among the exceptions):
[`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader)
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Http/ProblemDetailsResultReader.cs`) parses an RFC 9457
body back into typed errors, and
[`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor) converts the *absence* of
a body (connection, DNS, socket, client timeout) into transport errors, so pages branch through
[`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions) rather than catch. Two
fidelity limits are worth carrying in your head, and both are stated in source. When a body does not
carry the error types itself, the reader derives them from the status, and that is lossy on 400
alone, because the forward map collapses `Validation` and `Invariant` onto it and the reader can
only pick `Validation` back, so a client that needs the distinction must consume an endpoint that
emits the MMCA error array. And `RetryAfter` travels only as the `Retry-After` header, so the
rebuilt errors carry none. Because all three edges are driven by the same ten-member enum and the
same severity ranking, there is one source of truth for "what does a not-found look like", which is
the [Rubric §9, API & Contract Design] payoff of putting the classification in the core rather than
at each edge.

## Offset paging: the read-side envelopes

The read side needs shapes of its own. The generic list and lookup endpoints declare
[`CollectionResult<T>`](#collectionresultt) (a hand-written query handler with an unpaged list usually
returns a plain `Result<IReadOnlyList<T>>`), a thin `[DataContract]` record
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/PaginationMetadata.cs`, the file all three
offset types share) whose single `required Items` property is normalized by the constructor from any
`IReadOnlyCollection<T>` into a list, reusing the caller's `List<T>` when it already is one. When
the read is paged, [`PagedCollectionResult<T>`](#pagedcollectionresultt) extends that base with one
extra required property, [`PaginationMetadata`](#paginationmetadata), the server-side paging state
(`TotalItemCount`, `PageSize`, `CurrentPage`) plus computed derivations (`TotalPageCount`,
`FirstRowOnPage`, `LastRowOnPage`).

Two details are worth internalizing. The three core values are validated *twice*, in the constructor
and again in each `init` accessor, precisely because object initializers, record `with` expressions,
and System.Text.Json all bypass the constructor guards (a comment in the type says so). And the
`[DataContract]`, `[DataMember(Order = ...)]` and `[IgnoreDataMember]` attributes govern only the
XML formatter `AddAPI` registers (`AddXmlDataContractSerializerFormatters`). System.Text.Json, which
writes the default JSON bodies, ignores them: the JSON form does carry the three computed values,
and it writes `paginationMetadata` before `items`. These envelopes are not part of the
success/failure machinery themselves, a paged query handler returns
`Result<PagedCollectionResult<T>>`, composing the two ideas, but they belong in this chapter because
they are the canonical *shapes* that the generic list reads return. They are also genuinely shared
contracts: the controller surface declares `ActionResult<PagedCollectionResult<TEntityDTO>>`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/IEntityControllerBase.cs`) and the
Blazor client deserializes the very same type in
[`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs`), so there is no
hand-written mirror DTO to drift
([ADR-034](https://ivanball.github.io/docs/adr/034-generic-entity-query-layer.html),
[ADR-094](https://ivanball.github.io/docs/adr/094-client-entity-data-access.html)).

## Keyset paging: the same envelope family, a different cost model

Offset paging answers "give me page 37" and costs the database a scan of the 36 pages before it.
[`KeysetPageRequest`](#keysetpagerequest)
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/KeysetPagination.cs`) asks the other
question, "give me what comes after this row", which costs one index seek regardless of depth
when the sort column is indexed, at the price of losing random page access and a total count (the type's own doc comment lays this out).
The request carries a page size clamped into `[1, MaxPageSize]` in both the constructor and the
`init` accessor, so a caller who asks for zero or a million gets a sane page instead of an error.
`MaxPageSize`, fixed at 1000, is the outer page ceiling: the query pipeline's unbounded-result
ceiling and the list page URL ceiling are both defined as this value, so none of those entry points
can be talked into an unbounded read. Other reads set lower caps of their own: the generic entity
controllers cap a page at `ApplicationSettings.MaxPageSize`, 500 by default. The request also carries `SortColumn`, `Descending`, the
opaque `Cursor`, and optional `Filters` that narrow the set before the page is cut (the cursor does
not carry them, so a caller sends the same filters with every page). Its answer is
[`KeysetCollectionResult<T>`](#keysetcollectionresultt), a sibling of `PagedCollectionResult<T>`
over the same [`CollectionResult<T>`](#collectionresultt) base that adds a single `NextCursor` and
deliberately no total and no page number.

[`KeysetCursor`](#keysetcursor) is the static codec for that token. `Encode` builds
`v1|{hasSortValue}|{sortValue}|{id}` with both value segments themselves base64url encoded so a
value containing the separator cannot forge one, then base64url encodes the whole payload.
`TryDecode` rejects anything it does not understand, wrong version, wrong segment count, bad flag,
invalid base64, rather than silently mis-seeking, and its private base64url helper checks validity
*before* decoding because the BCL's `Base64Url.TryDecodeFromChars` throws on an invalid character
rather than returning false, which is exactly the input a client-supplied cursor will contain. The
cursor is opaque but neither signed nor encrypted, so it must never carry anything the caller may
not already see, and by construction it carries only a sort key and an id from a row the caller just
received: that is the [Rubric §11, Security] boundary of this design, stated in source.

The consumer is the repository layer:
[`EFReadRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#efreadrepositorytentity-tidentifiertype)`.GetPageByCursorAsync`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs`)
returns a `Result<KeysetCollectionResult<TEntity>>`, turning an unknown sort column, an invalid
filter or a malformed cursor into a `Result` failure rather than an exception, fetching
`PageSize + 1` rows so the extra row acts as a next-page probe instead of paying for a `COUNT`, and
encoding the last kept row into the next cursor, with its values rendered by
[`KeysetQueryBuilder`](group-07-persistence-ef-core.md#keysetquerybuilder), when there is a next
page. The default list contract of
[ADR-034](https://ivanball.github.io/docs/adr/034-generic-entity-query-layer.html) stays offset
paging; the generic `GET cursor` action exists only on a controller that opts in with
[`SupportsCursorPagingAttribute`](group-12-api-hosting-mapping.md#supportscursorpagingattribute)
([ADR-145](https://ivanball.github.io/docs/adr/145-opt-in-cursor-paging.html),
[ADR-055](https://ivanball.github.io/docs/adr/055-repository-and-specification-contract.html)). Both
shapes together are the [Rubric §12, Performance & Scalability] story on the read side: the generic
list endpoints never return an unbounded list, and deep scrolling has a mode that does not degrade
with depth.

The same keyset envelope carries the change feed of
[ADR-144](https://ivanball.github.io/docs/adr/144-offline-writes-and-delta-reads.html). Each entry
is an [`EntityChange<TEntityDTO, TIdentifierType>`](#entitychangetentitydto-tidentifiertype)
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/EntityChange.cs`), a sealed
`[DataContract]` record with a required `Id`, `IsDeleted` and `ChangedOn` and an optional `Item` DTO
that is null for a tombstone.
[`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#entityqueryservicetentity-tentitydto-tidentifiertype)`.GetChangesSinceAsync`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.Keyset.cs`)
builds the entries and returns a `Result<KeysetCollectionResult<EntityChange<...>>>`, and the opt-in
`GET changes` action on
[`EntityControllerBase<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#entitycontrollerbasetentity-tentitydto-tidentifiertype)
serves it only on a controller carrying
[`SupportsChangeFeedAttribute`](group-12-api-hosting-mapping.md#supportschangefeedattribute). The
type's remarks state the client contract: page with the same `since` until the next cursor is null,
keep the largest `ChangedOn` as the next `since`, and apply entries idempotently by `Id`, because
the inclusive bound sends boundary rows again.

## Reading a CSV upload on the railway

[`CsvReader`](#csvreader) (`MMCA.Common/Source/Core/MMCA.Common.Shared/Serialization/CsvReader.cs`)
applies the same rule to file input: a malformed file is a validation failure naming the line, never
an exception, so an upload endpoint can answer 400 with it. `ReadRecords` runs the private
single-pass [`Parser`](#parser) and, on a quote left open or text straight after a closing quote,
returns `Error.Validation` with the code `Csv.Malformed` and the line number as the error's
`Target`, so the edge localizer can name it in the translated message. `ReadTable` treats the first
record as the header row and fails with `Csv.Empty` when there is none, and `ReadTableAsync` reads a
stream honoring a byte-order mark, leaving the size bound to the caller. The success value is a
[`CsvTable`](#csvtable), whose `FindColumn` matches a header by any of several accepted names
ignoring case and `FindColumnStartingWith` by prefix, over [`CsvRow`](#csvrow)s that answer an empty
string for a short record or an unknown column, so a missing optional column reads as blank instead
of throwing. The two callers of the reader are the API's
[`FormFileUploadExtensions`](group-12-api-hosting-mapping.md#formfileuploadextensions)
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Uploads/FormFileUploadExtensions.cs`) and ADC's
[`TicketLeapRosterParser`](group-22-engagement-module.md#ticketleaprosterparser)
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Tickets/TicketLeap/TicketLeapRosterParser.cs`).

## Where this leads

With these nineteen types you have the full error-and-result vocabulary the rest of the guide
assumes. You will see [`Result`](#result) returned by the domain building blocks of
[Chapter 2](group-02-domain-building-blocks.md) (factory methods that refuse to construct an invalid
entity), threaded through the CQRS decorator pipeline of [Chapter 5](group-05-cqrs-pipeline.md) and
carried through the distributed cache by that same pipeline ([Chapter 9](group-09-caching.md)),
produced by the querying and persistence layers of [Chapter 3](group-03-querying-specifications.md)
and [Chapter 7](group-07-persistence-ef-core.md), and unwrapped at the edges by the API, gRPC and UI
layers ([Chapter 12](group-12-api-hosting-mapping.md), [Chapter 13](group-13-grpc-contracts.md),
[Chapter 15](group-15-common-ui-framework.md)). Read this chapter's type sections next; everything
after them takes the railway for granted.

### CollectionResult<T>
> MMCA.Common.Shared · `MMCA.Common.Shared.Abstractions` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/PaginationMetadata.cs` · Level 0 · record

- **What it is**: a thin envelope wrapping a collection of items for API responses; the base type both paged variants ([`PagedCollectionResult<T>`](#pagedcollectionresultt) and [`KeysetCollectionResult<T>`](#keysetcollectionresultt)) extend.
- **Depends on**: nothing first-party. It shares a file with [`PaginationMetadata`](#paginationmetadata) and [`PagedCollectionResult<T>`](#pagedcollectionresultt), and it is inherited from another file by [`KeysetCollectionResult<T>`](#keysetcollectionresultt).
- **Concept introduced, the collection envelope.** Returning a *named wrapper* (`{ "items": [...] }`) instead of a bare JSON array is a small but deliberate `[Rubric §9, API & Contract Design]` choice (§9 assesses consistent, evolvable response contracts): a wrapper leaves room to add metadata later, pagination state or a cursor, without a breaking change to the response shape that a top-level array would force. That headroom is not hypothetical here, it is exactly what the two subtypes below spend.
- **Walkthrough**
  - One property: `required ICollection<T> Items { get; init; }`. `init` makes it write-once. `required` documents that a result always has items; it does not force a caller to set them, because both constructors below are marked `[SetsRequiredMembers]`.
  - Two constructors, both marked `[SetsRequiredMembers]`, so `new` compiles without an object initializer and System.Text.Json accepts a body with no `items` (it reads as an empty list): a parameterless one delegating to the data constructor with an empty collection, and the data constructor.
  - The data constructor null-checks its input with `ArgumentNullException.ThrowIfNull` and then normalizes to a list, reusing the instance when the caller already passed a `List<T>` and copying with a collection expression otherwise. That is a real allocation saving on the hot read path, where the repository has already materialized a `List<T>`.
  - `[DataContract]` on the type and `[DataMember(Order = 1)]` on `Items` name the members and their order for a data-contract serializer. In the API that is the XML formatter `AddAPI` registers; System.Text.Json, which writes the JSON bodies, ignores these attributes (see [`PaginationMetadata`](#paginationmetadata)).
- **Why it's built this way**: `init` means the property cannot be repointed after construction, the parameterless constructor starts from an empty list rather than a null one, and the data constructor rejects a null collection, while the explicit `[DataContract]` / `[DataMember(Order = ...)]` pair keeps the XML shape explicit instead of leaving it to the serializer's defaults.
- **Where it's used**: base of [`PagedCollectionResult<T>`](#pagedcollectionresultt) and [`KeysetCollectionResult<T>`](#keysetcollectionresultt). On its own it is the payload of the `GET lookup` action on [`EntityControllerBase<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#entitycontrollerbasetentity-tentitydto-tidentifiertype), which returns a `CollectionResult<BaseLookup<TIdentifierType>>` that the client's `EntityServiceBase` reads back. The unpaged `GET` list action also declares `CollectionResult<TEntityDTO>`, though the object it serves is the paged subtype [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#entityqueryservicetentity-tentitydto-tidentifiertype) returns. The keyset subtype comes from the repository layer of [Chapter 7](group-07-persistence-ef-core.md).

### EntityChange<TEntityDTO, TIdentifierType>
> MMCA.Common.Shared · `MMCA.Common.Shared.Abstractions` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/EntityChange.cs` · Level 0 · record (sealed)

- **What it is**: one entry of a change feed (a "what changed since this instant" read): either an upsert carrying the row's normal DTO, or a tombstone for a deleted row carrying no item. A page of the feed is a [`KeysetCollectionResult<T>`](#keysetcollectionresultt) of these.
- **Depends on**: nothing first-party at the type level. Externals: `System.Runtime.Serialization` (BCL) for the `[DataContract]` / `[DataMember]` wire attributes. The generic constraint `where TIdentifierType : notnull` is the only rule on the type parameters.
- **Concept introduced, the delta read with tombstones.** `[Rubric §9, API & Contract Design]` (§9 assesses consistent, evolvable response contracts): a client that already holds a copy of a list asks only for what changed, and the contract has to say not just "here are the new and edited rows" but also "this row is gone", or a deleted row would live on in the client's cache forever. The tombstone (`IsDeleted = true`, no `Item`) is that second message. `[Rubric §12, Performance & Scalability]` (§12 assesses whether reads stay bounded as data grows): a delta read moves a handful of rows where a full re-read moves the table, and because a feed page is a keyset page it starts after the cursor instead of skipping the rows before it. How cheap that start is depends on the entity's indexes: the framework adds none on `LastModifiedOn`. `[Rubric §11, Security]` applies to the tombstone's shape: it carries only the id and the change instant, so no field of a deleted row ever leaves the service.
- **Walkthrough**: four `init` properties, tagged `[DataMember(Order = 1..4)]` on a `[DataContract]` record like the rest of the family.
  - `required TIdentifierType Id`: the changed row's identifier, the key a client applies the entry by.
  - `required bool IsDeleted`: true for a tombstone.
  - `required DateTime ChangedOn`: the UTC instant of the change, the row's last modification, else its creation.
  - `TEntityDTO? Item`: the DTO for an upsert, `null` for a tombstone. It is the one member not marked `required`, since a tombstone legitimately has none.
  - The type-level remarks state the client protocol: page with the same `since` until the next cursor is null, then keep the largest `ChangedOn` as the next `since`. The bound is inclusive, so rows on the boundary arrive again, which is why entries must be applied idempotently by `Id` (plus the DTO's row version when it has one).
- **Why it's built this way**: an inclusive bound plus idempotent application trades a few repeated rows for never missing one that shares the boundary instant, and riding on the existing keyset page means the feed reuses the cursor, the clamp and the next-page probe of [`KeysetPageRequest`](#keysetpagerequest) rather than inventing a second paging scheme. See [ADR-144](https://ivanball.github.io/docs/adr/144-offline-writes-and-delta-reads.html).
- **Where it's used**: built by [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#entityqueryservicetentity-tentitydto-tidentifiertype)`.GetChangesSinceAsync` (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.Keyset.cs`), which reads one keyset page over `LastModifiedOn` ascending through [`ChangeFeedSpecification<TEntity, TIdentifierType>`](group-03-querying-specifications.md#changefeedspecificationtentity-tidentifiertype), maps only the live rows, and sets `ChangedOn` to `LastModifiedOn ?? CreatedOn`. The contract on [`IEntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#ientityqueryservicetentity-tentitydto-tidentifiertype) declares it with no default body, so every implementation supplies it, and documents a validation failure for a malformed cursor (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Mapping/IEntityQueryService.cs`). It reaches HTTP through `GET changes` on [`EntityControllerBase<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#entitycontrollerbasetentity-tentitydto-tidentifiertype), opt-in per controller through [`SupportsChangeFeedAttribute`](group-12-api-hosting-mapping.md#supportschangefeedattribute) (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`). No ADC or Store controller carries that attribute: ADC's [`BookmarksController`](group-22-engagement-module.md#bookmarkscontroller) declares its own `GET /Bookmarks/changes` action, which calls the query service with a specification scoped to one user.
- **Caveats / not-in-source**: a row that leaves the read scope without being deleted yields no tombstone (stated on `GetChangesAsync`), and only a soft delete is reported; a client that cached either kind of row keeps it until its next full read (ADR-144).

### ErrorType
> MMCA.Common.Shared · `MMCA.Common.Shared.Abstractions` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/ErrorType.cs` · Level 0 · enum

- **What it is**: an enum that classifies every domain error into one of ten categories, each of which the API layer maps to an HTTP status code and the gRPC layer maps to a status code of its own.
- **Depends on**: nothing first-party (BCL only). It is the seed of the Result family: [`Error`](#error) (Level 1) carries an `ErrorType`, [`ErrorTypeSeverity`](#errortypeseverity) (Level 2) ranks one, and [`Result`](#result) (Level 2) carries `Error`s.
- **Concept introduced, the Result pattern.** `[Rubric §2, Design Patterns]` (§2 assesses whether patterns are idiomatic and solve real problems rather than being pattern theater; here the Result pattern is the codebase's canonical error-flow mechanism, used by practically every factory method, handler, and controller action in both repos). Instead of throwing for *expected* failures (validation, not-found, conflict), an operation returns a [`Result`](#result) that is either a success or a failure carrying one or more [`Error`](#error)s; `ErrorType` is that pattern's classification axis. It also touches `[Rubric §9, API & Contract Design]` (§9 assesses consistent, standardized error responses): a failed result reaches the client in the same error shape, out of the same ten categories, whichever endpoint produced it. And `[Rubric §3, Clean Architecture]` (dependencies point inward, inner layers stay framework-free): this HTTP-shaped concept lives in the innermost assembly as a *pure enum* with no reference to ASP.NET, and the translation happens only at the edge. See [primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to) for where the pattern sits among the codebase's committed styles.
- **Walkthrough**: ten members, each with a pinned numeric value and documented with the status it is meant to produce: `Validation = 0` (400), `Invariant = 1` (400, a broken business rule), `NotFound = 2` (404), `Conflict = 3` (409, for example a duplicate or an already-deleted row), `Unauthorized = 4` (401), `Forbidden = 5` (403), `UnprocessableEntity = 6` (422, for example an attempt to change an immutable field), `Unexpected = 8` (500), `TooManyRequests = 9` (429, a temporary refusal such as a login or password-change lockout, where retrying later rather than changing the request is the fix), and `Unavailable = 10` (503, a dependency such as a storage or push provider, a remote service, or an expired request budget failed or did not answer in time).
  - There is **no "unclassified" member**, and the remarks say so first: every error names a meaning, either `Validation`, `Invariant` or `UnprocessableEntity` when the caller can fix the request, `Unavailable` when retrying later can succeed, or `Unexpected` when neither holds. The values are pinned explicitly so an in-process or persisted value never moves, and 7 is retired (it was the removed `Failure` member) and must not be reused. The wire forms (HTTP Problem Details, gRPC trailers) carry the member *name*, not the integer. The gap at 7 is also why the enum carries a `[SuppressMessage]` for CA1027: with 7 missing the sequence looks like bit flags to the analyzer, and the `Justification` states that a category is never a combination.
  - `Unexpected` carries the sharpest policy in source (and on the matching [`Error`](#error) factory): it is reserved for a *genuine server-side fault* the caller cannot fix by changing the request and that retrying will not cure (a misconfigured host, an unreachable branch, a corrupt state), and never for a business-rule violation. A dependency that failed or timed out belongs on `Unavailable` instead, which is what separates "try again later" (503) from "the server is broken" (500).
  - The type-level doc comment states the aggregation rule the categories obey: when a result carries several errors, the response status is the one belonging to the **highest-ranked category present**, so an aggregate can never be downgraded by the ordering of its errors. The ranking itself is [`ErrorTypeSeverity`](#errortypeseverity).
- **Why it's built this way**: separating *classification* (this enum) from *carrier* ([`Error`](#error)) from *severity* ([`ErrorTypeSeverity`](#errortypeseverity)) from *outcome* ([`Result`](#result)) keeps each piece tiny and lets the same ten categories drive domain logic, HTTP translation, and gRPC translation from one source of truth. [ADR-013](https://ivanball.github.io/docs/adr/013-result-pattern.html) states the rule the enum encodes: the domain never names an HTTP status.
- **Where it's used**: [`Error`](#error)'s ten factory methods each hard-code one member; [`ErrorHttpMapping`](group-12-api-hosting-mapping.md#errorhttpmapping) holds the HTTP table as a `FrozenDictionary<ErrorType, int>` built once at startup (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ErrorHttpMapping.cs`) and resolves through it with a 400 fallback. On the gRPC boundary, [`ResultGrpcExtensions`](group-13-grpc-contracts.md#resultgrpcextensions) performs the mirror translation, mapping `TooManyRequests` to `ResourceExhausted` and `Unavailable` to `Unavailable` (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/ResultGrpcExtensions.cs`; [ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)).
- **Caveats / not-in-source**: the per-member HTTP status codes written in this enum's doc comments are *documentation*, not the mapping. The executable table lives in `ErrorHttpMapping.cs` and currently agrees with them member for member.

### KeysetCursor
> MMCA.Common.Shared · `MMCA.Common.Shared.Abstractions` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/KeysetPagination.cs` · Level 0 · class (static)

- **What it is**: the encoder and decoder for the opaque cursor string that a keyset page hands back to the client and receives on the next request.
- **Depends on**: nothing first-party. Externals: `System.Buffers.Text.Base64Url` and `System.Text.Encoding` (BCL).
- **Concept introduced, the opaque, versioned cursor.** A cursor is a *position token*, not a page number. The client never parses it; it just echoes back whatever the previous page returned. That gives the server freedom to change the encoding without a client change, which is the `[Rubric §9, API & Contract Design]` point (§9 assesses evolvable contracts): the format carries an explicit `v1` prefix, so a future `v2` encoding is additive and `TryDecode` keeps rejecting what it does not recognize rather than mis-seeking silently (the type's doc comment states exactly this intent). It also touches `[Rubric §11, Security]`: the doc comment is blunt that the cursor is neither signed nor encrypted, so it must never carry anything the caller may not see. The two values it does carry, a sort key and an id, are already in the rows the caller just received, which is what makes the unsigned form acceptable rather than a leak.
- **Walkthrough**
  - Two private constants define the format: `Version = "v1"` and `Separator = '|'`.
  - `Encode(string? sortValue, string id)` null-checks the id, then builds the payload `v1|{hasSortValue}|{sortValue}|{id}` where `hasSortValue` is the literal `"0"` or `"1"` and both value segments are themselves base64url. Encoding the segments is what stops a sort value that happens to contain a `|` from forging an extra segment. The whole payload is then base64url encoded once more, which is what makes the result URL-safe and visibly opaque.
  - `TryDecode(string? cursor, out string? sortValue, out string id)` is a strict inverse and a `Try` method by design, because its input is client-supplied. It clears both outputs first, then rejects: a blank or non-base64url cursor, a payload that does not split into exactly four segments or whose first segment is not `v1`, a flag segment that is neither `"0"` nor `"1"`, and a segment that is not valid base64url. Only then does it publish the decoded values, honoring the flag by returning `null` for the sort value when the cursor carries none.
  - `TryFromBase64Url` holds the subtle bit and says so in a comment: `Base64Url.TryDecodeFromChars` **throws** on an invalid character instead of returning `false`, and a client-supplied cursor is precisely the input that will contain one, so the method calls `Base64Url.IsValid` first. An empty string short-circuits to a successful empty decode, which is how a cursor with no sort value round-trips.
- **Why it's built this way**: the version prefix plus the total-failure `Try` contract means a malformed or stale cursor becomes a *validation failure the caller can see*, never a silent reset to the first page. [`EFReadRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#efreadrepositorytentity-tidentifiertype) turns a `false` return into `Error.Validation("Error.InvalidCursor", ...)` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs`). This is the keyset half of [ADR-055](https://ivanball.github.io/docs/adr/055-repository-and-specification-contract.html).
- **Where it's used**: `Encode` is called by [`EFReadRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#efreadrepositorytentity-tidentifiertype) once for each page that has a following one, with the last row's sort value and id, both rendered invariantly by [`KeysetQueryBuilder`](group-07-persistence-ef-core.md#keysetquerybuilder); `TryDecode` is called from the same class's `TryBuildSeekPredicate` to rebuild the seek predicate.

### KeysetPageRequest
> MMCA.Common.Shared · `MMCA.Common.Shared.Abstractions` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/KeysetPagination.cs` · Level 0 · record (sealed)

- **What it is**: the request for one keyset ("seek") page: how many rows, ordered by which single sort key in which direction, starting after which cursor, and narrowed by which filters.
- **Depends on**: nothing first-party at the type level. It is paired with [`KeysetCollectionResult<T>`](#keysetcollectionresultt) (whose `NextCursor` becomes this request's `Cursor`) and decoded by [`KeysetCursor`](#keysetcursor).
- **Concept introduced, keyset paging versus offset paging.** The type's own doc comment teaches the trade directly: offset paging, the mode [`PaginationMetadata`](#paginationmetadata) describes, answers "give me page 37" and makes the database scan the 36 pages before it; keyset paging answers "give me what comes after this row" and costs one index seek no matter how deep you are (when the sort column is indexed), at the price of losing random page access and a total count. The two coexist, keyset does not replace offset. That is a textbook `[Rubric §12, Performance & Scalability]` concern (§12 assesses query efficiency and whether reads stay bounded as data grows): deep offset paging degrades linearly with depth, keyset does not. `[Rubric §9, API & Contract Design]` applies too, because the choice is visible in the response contract: a keyset page returns a cursor where an offset page returns a page number and a count.
- **Walkthrough**
  - `public const int MaxPageSize = 1000` is the framework's highest page cap; some reads set a lower one of their own. Its doc comment says two other ceilings are *defined as* this value so no entry point can be talked into an unbounded read, and the source does exactly that: [`EntityQueryPipeline`](group-03-querying-specifications.md#entityquerypipeline) declares `MaxUnboundedResultLimit = KeysetPageRequest.MaxPageSize` (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryPipeline.cs`), and the UI's list-page URL ceiling is `private const int MaxPageSize = KeysetPageRequest.MaxPageSize` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/ListPageQueryStateService.cs`).
  - Two constructors: a parameterless one delegating with `pageSize: 1`, and the full one.
  - The page size is **clamped, not rejected**: `Math.Clamp(pageSize, 1, MaxPageSize)` in the constructor and again in the `init` accessor, so a caller asking for zero or a million gets a sane page instead of an error. The `init` accessor uses the C# `field` keyword to write the clamped value into the compiler-generated backing field, which is what closes the hole that an object initializer, a `with` expression, or a System.Text.Json deserialization would otherwise open by bypassing the constructor entirely.
  - Three more properties are plain `init` values the constructor also takes: `SortColumn` (nullable; null means order by `Id` alone), `Descending`, and `Cursor` (nullable; null means the first page).
  - `Filters` is an optional dictionary from property to an operator and value pair, settable only through an object initializer or a `with` expression. The filters narrow the set *before* the seek and the page size, so every page is cut from the filtered set. The cursor does not carry them, and the doc comment states the consequence: a caller sends the same filters with every page, or the walk continues over a different set.
  - `[DataContract]` is on the record and `[DataMember(Order = 1..4)]` on the first four properties. `Filters` carries `[IgnoreDataMember]` instead, because the filter dictionary is a query-string concern that the query service validates and resolves to entity property paths before the repository reads it.
- **Why it's built this way**: exactly one sort key is supported, with the entity's `Id` as the tie-break, because that is what keeps the seek predicate a single composable comparison. The sort column must name a real public property: [`EFReadRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#efreadrepositorytentity-tidentifiertype) resolves it through [`KeysetQueryBuilder`](group-07-persistence-ef-core.md#keysetquerybuilder) and returns an `Error.InvalidEntityField` copy whose message names the offending column when it does not, so an unknown name is a validation failure rather than a silently ignored parameter. A filter that does not resolve or parse is refused too, because dropping it would widen the page past what the caller asked for. See [ADR-055](https://ivanball.github.io/docs/adr/055-repository-and-specification-contract.html).
- **Where it's used**: the request argument of `GetPageByCursorAsync`, beside an optional specification. The method is declared on [`IEntityQuerier<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#ientityqueriertentity-tidentifiertype) (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs`, inherited by [`IReadRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#ireadrepositorytentity-tidentifiertype)), implemented by [`EFReadRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#efreadrepositorytentity-tidentifiertype) and forwarded by [`EFReadRepositoryDecorator<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#efreadrepositorydecoratortentity-tidentifiertype). One level up, [`IEntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#ientityqueryservicetentity-tentitydto-tidentifiertype) has a method of the same name that takes DTO names and returns DTOs; the opt-in `GET cursor` action on [`EntityControllerBase<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#entitycontrollerbasetentity-tentitydto-tidentifiertype) builds the request for it ([ADR-145](https://ivanball.github.io/docs/adr/145-opt-in-cursor-paging.html)), and `GetChangesSinceAsync` builds one keyed on `LastModifiedOn`.
- **Caveats / not-in-source**: because the pipeline and list-page ceilings are defined in terms of `MaxPageSize`, changing this one constant moves all three caps at once. A host can go lower but not higher: the generic controllers clamp a requested page size to `ApplicationSettings.MaxPageSize` (500 by default), itself clamped to this ceiling.

### PaginationMetadata
> MMCA.Common.Shared · `MMCA.Common.Shared.Abstractions` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/PaginationMetadata.cs` · Level 0 · record (sealed)

- **What it is**: an immutable record carrying offset-pagination state (total items, page size, current page) plus three derived, read-only convenience properties.
- **Depends on**: nothing first-party. It shares a file with [`CollectionResult<T>`](#collectionresultt) and [`PagedCollectionResult<T>`](#pagedcollectionresultt).
- **Concept introduced, server-side offset pagination.** `[Rubric §9, API & Contract Design]` (§9 assesses uniform pagination and filtering conventions across endpoints) and `[Rubric §12, Performance & Scalability]` (§12 assesses whether reads page at the database rather than returning whole tables). Carrying explicit metadata is what lets the API page at the source and still tell the client how to navigate. The keyset alternative for deep scrolling is [`KeysetPageRequest`](#keysetpagerequest).
- **Walkthrough**
  - Two constructors: a parameterless one delegating to the main constructor with zeros, and the main constructor which guards all three arguments with `ArgumentOutOfRangeException.ThrowIfNegative` before assigning. Negative pagination is therefore unrepresentable.
  - Three stored values, each `init` and each tagged `[DataMember(Order = 1..3)]`: `TotalItemCount`, `PageSize`, and `CurrentPage`.
  - Each `init` accessor **re-validates** with `ArgumentOutOfRangeException.ThrowIfNegative` and assigns through the C# `field` keyword. The comment above them says why: object initializers, record `with` expressions, and System.Text.Json (which builds this type through the parameterless constructor plus the `init` setters) all bypass the constructor guards. Without the duplicated check the guard would be decorative on exactly the paths a client controls.
  - Three computed properties with no setter: `TotalPageCount`, a ceiling division that returns 0 when `PageSize` is 0; `FirstRowOnPage`, which returns 0 for the several empty cases and otherwise computes the 1-based first index; and `LastRowOnPage`, clamped to `TotalItemCount`. Note the `(long)` casts inside both row calculations: `CurrentPage * PageSize` is a deliberate overflow guard, since two large `int`s multiply out of range long before either is individually implausible.
  - The computed three are tagged `[IgnoreDataMember]`, and the doc comment calls them excluded from serialization. That holds for a data-contract serializer, which in the API is the XML formatter `AddAPI` registers with `AddXmlDataContractSerializerFormatters` (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`). System.Text.Json does not read data-contract attributes, so the JSON body and the pagination header both carry `totalPageCount`, `firstRowOnPage` and `lastRowOnPage` beside the three stored values. A System.Text.Json reader ignores them on the way in, because they have no setter, and computes them again.
- **Why it's built this way**: storing three values and deriving the rest means a computed value can never be stale against the three it comes from. The type does not check `CurrentPage` against the total: a page past the end reports a `FirstRowOnPage` above its `LastRowOnPage`. Constructor-plus-`init` validation makes an invalid instance unconstructable, which is the same "validate at the boundary of the type" discipline the value objects of [Chapter 2](group-02-domain-building-blocks.md) use.
- **Where it's used**: embedded in [`PagedCollectionResult<T>`](#pagedcollectionresultt); serialized whole into the `X-Pagination` response header by [`PaginationHeaderExtensions`](group-12-api-hosting-mapping.md#paginationheaderextensions)`.AppendPaginationHeader`, which the paged action on [`EntityControllerBase<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#entitycontrollerbasetentity-tentitydto-tidentifiertype) calls. For the CSV export on the same base class, [`EntityCsvExporter<TEntityDTO>`](group-12-api-hosting-mapping.md#entitycsvexportertentitydto) reads `TotalItemCount` from each fetched page to tell the last page from a clamped one, and to decide whether a file that reached the `MaxExportRows` ceiling exactly on a page boundary was cut short. Built by [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#entityqueryservicetentity-tentitydto-tidentifiertype) in one private helper, `BuildPaginationMetadata`, for the generic reads, and directly by the handlers that page for themselves, such as the notification history and inbox handlers and [`GetRemovedEntitiesHandler<TEntity, TEntityDTO, TIdentifierType>`](group-05-cqrs-pipeline.md#getremovedentitieshandlertentity-tentitydto-tidentifiertype).

### Error
> MMCA.Common.Shared · `MMCA.Common.Shared.Abstractions` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Error.cs` · Level 1 · record

- **What it is**: the immutable error value carried by [`Result`](#result). Every error has a machine-readable `Code`, a human-readable `Message`, an [`ErrorType`](#errortype) that drives the status at the edge, optional `Source` / `Target` context, and an optional `RetryAfter` hint for a lockout refusal or an unavailable dependency.
- **Depends on**: [`ErrorType`](#errortype) (Level 0). No externals beyond the BCL.
- **Concept introduced, the error as a value.** `[Rubric §2, Design Patterns]` (§2 assesses idiomatic patterns that solve real problems): an `Error` is a **value**, not an exception. It can be constructed, put in a list, threaded through a pipeline, merged with other errors, and inspected, all without a throw, a stack capture, or an unwind. `[Rubric §9, API & Contract Design]` (§9 assesses consistent, standardized error responses): the triple of `Code` (for programmatic branching by the client), `Message` (for humans), and [`ErrorType`](#errortype) (for the status selector) gives every failed result a uniform error shape with no controller deciding how to format anything.
- **Walkthrough**
  - The type is a positional `record` with five components: `Code`, `Message`, `Type`, and the two optional context strings `Source` and `Target`, both defaulting to `null`. Being a record it gets value equality, so two errors with the same components compare equal, which is what makes error assertions in tests trivial.
  - Three pre-built `static readonly` singletons for the ubiquitous cases: `Error.NotFound`, `Error.AlreadyDeleted`, and `Error.InvalidEntityField`. Each is itself built through a factory method, so the singletons cannot drift from the factory contract.
  - One property outside the positional list: `TimeSpan? RetryAfter { get; init; }`, null by default. It is not a factory parameter; a producer that knows how long a [`ErrorType`](#errortype)`.TooManyRequests` refusal lasts, or when a dependency behind an [`ErrorType`](#errortype)`.Unavailable` error will be back, sets it with a `with` expression, and the HTTP edge turns it into the `Retry-After` header of a 429 or a 503. Being an ordinary record property it also takes part in value equality.
  - **Ten factory methods**, one per [`ErrorType`](#errortype) member: `Validation`, `Invariant`, `NotFoundError`, `Conflict`, `Unauthorized`, `Forbidden`, `UnprocessableEntity`, `TooManyRequests` (for a temporary lockout refusal, HTTP 429), `Unavailable` (a dependency failed or did not answer in time, HTTP 503), and `Unexpected`. Each hard-codes the matching `ErrorType`, so a caller that uses one cannot pass a mismatched classification, and there is no catch-all factory for an unclassified failure. Two details worth carrying: the factory is `NotFoundError` rather than `NotFound` because the static field already owns that name and C# forbids a field and a method sharing one; and `Unexpected` carries a written usage policy on the factory itself, namely that it is for a genuine server-side fault the caller cannot fix by changing the request and that retrying will not cure, with a failed or timed-out dependency routed to `Unavailable` and business-rule violations to `Invariant` or `Validation`.
  - Three `with`-expression helpers: `WithSource(string)` and `WithTarget(string)` each return a copy with one component replaced, and `For<TTarget>(string source)` sets both at once, the target being `typeof(TTarget).Name`. That is how a generic framework error gets enriched with caller context without being mutated: the CRUD handlers write `Error.NotFound.For<TEntity>(HandlerName)` (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/DeleteEntityHandler.cs`; `MutateEntityHandlerBase` and `RestoreEntityHandler` do the same, and `ChildEntityHandlerBase` names the parent type).
  - The singletons are `record`s, so they are also freely refinable at the call site: [`EFReadRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#efreadrepositorytentity-tidentifiertype) takes `Error.InvalidEntityField with { Message = ..., Source = ..., Target = ... }` to report an unknown keyset sort column (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs`), keeping the shared `Code` and `Type` while specializing the message and the context.
- **Why it's built this way**: modeling an expected failure as data rather than as control flow is the whole point of [ADR-013](https://ivanball.github.io/docs/adr/013-result-pattern.html). The pre-built singletons give the common cases one shared code and message, and the factory methods fix the `Code` to `ErrorType` pairing at the point of creation, so nothing downstream has to look a classification up from a code.
- **Where it's used**: carried by every failing [`Result`](#result) in both repos; [`ValidationFailureExtensions`](group-06-validation.md#validationfailureextensions) converts each FluentValidation failure into an `Error.Validation(...)` carrying the rule's code, message, source, and property name (`MMCA.Common/Source/Core/MMCA.Common.Application/Extensions/ValidationFailureExtensions.cs`), where a FluentValidation default code (the validator's class name) is replaced by `{PropertyPath}.{Rule}` such as `Email.Required`, and a missing code by `{PropertyPath}.Invalid`; [`ApiControllerBase`](group-12-api-hosting-mapping.md#apicontrollerbase)`.HandleFailure` hands the whole list to [`ErrorHttpMapping`](group-12-api-hosting-mapping.md#errorhttpmapping)`.BuildFailure`, which renders it into the Problem Details `errors` extension, each message going through an [`IErrorLocalizer`](group-12-api-hosting-mapping.md#ierrorlocalizer) when one is registered, and on a 429 or a 503 answers the longest `RetryAfter` among the errors of the matching type (`TooManyRequests` or `Unavailable`) as a `Retry-After` header, for example the wait [`LoginProtectionService`](group-08-auth.md#loginprotectionservice) sets on its lockout error (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.Lockout.cs`); [`ErrorTypeSeverity`](#errortypeseverity) picks one of them to classify the whole failure; and [`ResultJsonConverterFactory`](#resultjsonconverterfactory) serializes the list as the `errors` array.

### KeysetCollectionResult<T>
> MMCA.Common.Shared · `MMCA.Common.Shared.Abstractions` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/KeysetPagination.cs` · Level 1 · record (sealed)

- **What it is**: the response shape for one keyset page, a [`CollectionResult<T>`](#collectionresultt) plus the cursor that fetches the following page.
- **Depends on**: [`CollectionResult<T>`](#collectionresultt) (Level 0). It is the counterpart of [`KeysetPageRequest`](#keysetpagerequest) and its cursor is produced by [`KeysetCursor`](#keysetcursor).
- **Concept**: this is the same envelope idea [`CollectionResult<T>`](#collectionresultt) introduced, extended in one orthogonal step, but the interesting part is what it deliberately **omits**. There is no total count and no page number, because a keyset read never pays for either. Compare [`PagedCollectionResult<T>`](#pagedcollectionresultt), which carries both. That asymmetry is honest `[Rubric §9, API & Contract Design]`: the contract advertises exactly what the read mode can actually deliver instead of faking a count with a second query. It is also the `[Rubric §12, Performance & Scalability]` payoff, since a page never pays for a `COUNT` over the whole set.
- **Walkthrough**
  - `sealed record` inheriting `CollectionResult<T>`, tagged `[DataContract]`.
  - Two constructors mirroring the base, both `[SetsRequiredMembers]`: a parameterless one producing an empty page with no next cursor, and the data constructor that passes items to `base(items)` and assigns the cursor.
  - One added property: `string? NextCursor { get; init; }` tagged `[DataMember(Order = 2)]`. Null means this page is the last one. The doc comment instructs consumers to treat it as opaque and warns that its encoding is versioned.
- **Why it's built this way**: nullable-means-last is what lets the repository skip a count entirely. It fetches `PageSize + 1` rows as a next-page probe, drops the extra row, and only then emits a cursor (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs`); the comment there states the trade explicitly, that a one-row probe is cheaper and more honest than a `COUNT` over the whole set. See [ADR-055](https://ivanball.github.io/docs/adr/055-repository-and-specification-contract.html).
- **Where it's used**: the success payload of `GetPageByCursorAsync`, declared on [`IEntityQuerier<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#ientityqueriertentity-tidentifiertype) as `Task<Result<KeysetCollectionResult<TEntity>>>` (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs`) and returned by [`EFReadRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#efreadrepositorytentity-tidentifiertype). The query service maps that page to a `KeysetCollectionResult<TEntityDTO>` for the opt-in `GET cursor` action, and to one of [`EntityChange<TEntityDTO, TIdentifierType>`](#entitychangetentitydto-tidentifiertype) for the change feed. Note the composition: the *outcome* is a [`Result`](#result), the *payload* is this envelope, which is the standard pairing throughout the codebase.

### PagedCollectionResult<T>
> MMCA.Common.Shared · `MMCA.Common.Shared.Abstractions` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/PaginationMetadata.cs` · Level 1 · record (sealed)

- **What it is**: a [`CollectionResult<T>`](#collectionresultt) augmented with a [`PaginationMetadata`](#paginationmetadata) property, the standard shape for an offset-paged API response.
- **Depends on**: [`CollectionResult<T>`](#collectionresultt) (Level 0) and [`PaginationMetadata`](#paginationmetadata) (Level 0).
- **Concept**: the same envelope-plus-one-step extension as [`KeysetCollectionResult<T>`](#keysetcollectionresultt), but for the offset mode, so it carries the count and page number a cursor page cannot. `[Rubric §12, Performance & Scalability]` (paged reads instead of whole tables) and `[Rubric §9, API & Contract Design]` (a stable, evolvable response contract). Reading the two subtypes side by side is the fastest way to internalize the difference between the two paging modes.
- **Walkthrough**
  - `sealed record` inheriting `CollectionResult<T>`, tagged `[DataContract]`.
  - Two constructors mirroring the base, both `[SetsRequiredMembers]`: a parameterless one producing an empty result with a default `PaginationMetadata`, and the data constructor that calls `base(items)` and null-checks the metadata with `ArgumentNullException.ThrowIfNull`.
  - One added property: `required PaginationMetadata PaginationMetadata { get; init; }` tagged `[DataMember(Order = 2)]`. The order applies to XML; System.Text.Json writes a derived type's properties first, so in the JSON body `paginationMetadata` comes before `items`.
- **Why it's built this way**: the data constructor takes the metadata as a parameter and rejects a null one, so that route cannot omit the paging state. The other route can: both constructors are `[SetsRequiredMembers]`, so the compiler does not enforce `required`, and an object initializer that sets only `Items` compiles and carries an all-zero `PaginationMetadata`. `EntityQueryService`, which builds the page with an initializer, sets both.
- **Where it's used**: the payload of the generic offset-paged entity reads and most others (the audit history endpoint, which returns a plain list, is an exception), and a genuinely *shared* contract rather than a server-only shape. The controller surface declares `Task<ActionResult<PagedCollectionResult<TEntityDTO>>>` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/IEntityControllerBase.cs`), its implementation in `EntityControllerBase` copies the metadata into the `X-Pagination` header, and the Blazor client deserializes the very same type (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs`), so there is no hand-written mirror DTO to drift. [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#entityqueryservicetentity-tentitydto-tidentifiertype) builds it for the generic reads, and the notification and removed-row read handlers in `MMCA.Common.Application` return it too.

### ErrorTypeSeverity
> MMCA.Common.Shared · `MMCA.Common.Shared.Abstractions` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/ErrorTypeSeverity.cs` · Level 2 · class (static)

- **What it is**: the single severity ranking over [`ErrorType`](#errortype), and the helper that picks the one representative [`Error`](#error) from a failure carrying several. Every transport edge classifies an aggregate failure through this one table.
- **Depends on**: [`ErrorType`](#errortype) (Level 0) and [`Error`](#error) (Level 1). Externals: `System.Collections.Frozen.FrozenDictionary` (BCL).
- **Concept introduced, ranking an aggregate failure instead of taking its first error.** `[Rubric §9, API & Contract Design]` (§9 assesses consistent, correct error responses across endpoints) and `[Rubric §7, Microservices Readiness]` (§7 assesses whether a capability behaves identically once a module is extracted behind a network boundary). Here is the problem this type exists to solve, and it is worth understanding before the code. [`Result.Combine`](#result) aggregates errors in **evaluation order**, so a domain factory that checks five fields produces a list ordered by the order the checks happened to run. If the edge classified the whole failure by the *first* error in that list, an incidental `Validation` failure could downgrade a real `Forbidden` or `Unexpected` in the same list to a 400: the response status would depend on the order somebody wrote the guard clauses. Ranking the *categories* makes the classification independent of ordering.

  The second half of the concept is *where* the ranking lives. It is in `MMCA.Common.Shared`, the innermost layer, and not inside `MMCA.Common.API`, because two edges consume it: HTTP and gRPC. Putting the table in one presentation package would leave the other edge to invent its own rule, and the type's own doc comment names exactly that outcome as the thing to avoid. This is the small, concrete version of a rule the whole framework follows: anything two transports must agree on belongs below both of them.
- **Walkthrough**
  - `Ranks`, a `private static readonly FrozenDictionary<ErrorType, int>` built once from a dictionary literal. The ranking, most to least severe: `Unexpected` 70, `Unavailable` 65 (a dependency is down or slow, below a broken server but above every caller-side category), `Unauthorized` 60, `Forbidden` 50, `TooManyRequests` 45 (a lockout ranks above a state conflict but below a missing or insufficient credential), `Conflict` 40, `NotFound` 30, `UnprocessableEntity` 20, and then `Invariant` and `Validation` sharing one rank of 10. All ten [`ErrorType`](#errortype) members have a rank. The reasoning for each rung is written onto the type itself as a numbered list: the server being broken outranks a dependency being unavailable, which outranks the caller not having proven who they are, which outranks the caller being known but not allowed, and so on down to the two categories the caller can fix by changing the request. `FrozenDictionary` is the chosen shape because the table is fixed at startup and read on every failure path.
  - `Rank(ErrorType)` is a one-line `GetValueOrDefault(errorType, 0)`. The **zero default is load-bearing**, and the doc comment says why: a category added to [`ErrorType`](#errortype) without a rank here ranks *lowest*, so a new member can never silently outrank a real 403 or 500. The failure mode of forgetting to update this table is a too-low status, which is visible, not a too-high one, which would be a security-shaped surprise.
  - `MostSevere(IReadOnlyList<Error>)` selects the representative error. It null-checks and rejects an empty list outright with `ArgumentException`, because a failure with no errors is not classifiable and the [`Result`](#result) factories already make that state unreachable. It then seeds from `errors[0]` and scans forward keeping strictly greater ranks. The strict `>` is what implements "ties keep the earliest error", so a list of same-rank errors behaves exactly as a positional selection would.
  - The scan is a hand-written index loop with a comment defending it: a LINQ `MaxBy` would allocate an enumerator plus a comparer closure on a path that runs on *every* failure response. That is `[Rubric §12, Performance & Scalability]` reasoning applied at the right scale, a hot path, with the trade written down rather than assumed.
- **Why it's built this way**: [ADR-013](https://ivanball.github.io/docs/adr/013-result-pattern.html) records the decision and its history. Only the *status* is ranked: every error still travels in the payload, in the Problem Details `errors` array on HTTP (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ErrorHttpMapping.cs`) and in the gRPC trailers on the other edge. The ranking answers exactly one question, "what is this failure, in one word", and answers it the same way on both transports.
- **Where it's used**: HTTP resolves a status through it, `ErrorHttpMapping.GetStatusCode(IReadOnlyList<Error>)` calling `MostSevere` on behalf of [`ApiControllerBase`](group-12-api-hosting-mapping.md#apicontrollerbase)`.HandleFailure` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/ApiControllerBase.cs`). gRPC does the same in [`ResultGrpcExtensions`](group-13-grpc-contracts.md#resultgrpcextensions)`.ToRpcException` (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/ResultGrpcExtensions.cs`, falling back to `Internal` for the impossible empty case). The UI orders messages with the other half of the type: [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions)`.LocalizedErrorMessages` orders the messages it shows a user by `Rank` descending, so the most severe error is read first (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/ResultUiExtensions.cs`). `MostSevere` also decides a branch in the external sign-in flow: the `OAuthComplete` page and [`WaitingExternalSignIns`](group-12-api-hosting-mapping.md#waitingexternalsignins) keep a pending sign-in alive when the leading error is `TooManyRequests`, `Unexpected` or `Unavailable`, because those can pass without the person starting again.

### Result
> MMCA.Common.Shared · `MMCA.Common.Shared.Abstractions` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Result.cs` · Level 2 · class

- **What it is**: the non-generic railway-oriented outcome type, either a success (no errors) or a failure carrying one or more [`Error`](#error) instances. The non-generic form covers void-equivalent operations (invariant checks, deletes, commands with nothing to return); the sealed generic `Result<T>` in the same file adds a `Value` on the success path and the full combinator set.
- **Depends on**: [`Error`](#error) (Level 1) and [`ResultJsonConverterFactory`](#resultjsonconverterfactory), which is attached to both classes by a type-level `[JsonConverter(typeof(ResultJsonConverterFactory))]`. Externals: `System.Collections.Generic`, `System.Text.Json.Serialization`, `System.Diagnostics.CodeAnalysis` (BCL).
- **Concept introduced, railway-oriented programming and the combinators.** `[Rubric §2, Design Patterns]` (the Result pattern as the codebase's canonical error-flow mechanism, not an exception crutch), `[Rubric §9, API & Contract Design]` (one structured failure shape behind every endpoint), and `[Rubric §12, Performance & Scalability]` in the allocation choices below.

  The **railway metaphor**: picture two parallel tracks, success and failure. Each step takes the current result as input; if it is already a failure the step is skipped and the train stays on the failure track, and if it is a success the step runs and may stay on the success track or switch. Control flows forward with no nested `try`/`catch` and no `if (result.IsFailure)` at every line. [`ErrorType`](#errortype) classifies the failure, [`Error`](#error) carries it, [`ErrorTypeSeverity`](#errortypeseverity) ranks it when there are several, and `Result` is the envelope that moves it.

  The non-generic `Result`:
  - Two shared instances back the cheap paths: `CachedSuccess` and an empty `NoErrors` array. Errors live in a lazily allocated `List<Error>? _errors`, and the comment above it states the reason: the success path, which is the overwhelming majority of results created per request, never pays for a list allocation.
  - `Errors` returns the list or falls back to the shared empty array; `IsSuccess` is `_errors is null || _errors.Count == 0` and `IsFailure` is its negation. Success is therefore *derived from the error count*, not stored, which is the fact the `ThrowIfNoErrors` guard below exists to protect.
  - **Implicit lifting.** `public static implicit operator Result(Error error)` lets a guard clause write `return someError;` with no factory named, and `FromError` is the named alternate the analyzers require for that operator. The generic type has two operators of its own: `Error` to `Result<T>` and, on the happy path, `T` to `Result<T>` so a handler writes `return theValue;`. Those two have no `From...` method (the inherited `Failure<T>` and `Success<T>` factories are their named alternates), so both carry a `[SuppressMessage]` with that reasoning written into the `Justification`, which is worth reading as an example of how this codebase documents an analyzer exception at the point of the exception.
  - The constructor is `private protected`, and the type remarks state why: a result is built only through the static factories and `Result<T>`, so no subclass outside this assembly can bypass the failure guards.
  - `private protected void AddErrors(IEnumerable<Error> errors)` is the only mutation point, and it null-coalescing-assigns the list on first use. Its doc comment names its two callers: the non-generic `Failure(IEnumerable<Error>)` factory and the failure constructor of `Result<T>`. Being `private protected` rather than `protected`, it is reachable only from `Result` itself and from `Result<T>` inside the same assembly.
  - `Result.Success()` returns the shared singleton; `Result.Success<T>(value)` wraps a value in a new `Result<T>`.
  - Four failure factories: `Failure<T>(IEnumerable<Error>)`, `Failure(IEnumerable<Error>)`, `Failure(Error)`, and `Failure<T>(Error)`, the single-error overloads delegating to the collection ones.
  - `private protected static void ThrowIfNoErrors(Result result)` is the guard that makes the derived-success design safe. Because `IsSuccess` is computed from the error count, an accidentally empty collection handed to `Failure(...)` would otherwise produce a **success** from a call that explicitly asked for a failure, so the guard throws `ArgumentException` instead. `Result.Failure(IEnumerable<Error>)` calls it after adding, and so does `Result<T>`'s failure constructor.
  - `Result.Combine(params ReadOnlySpan<Result> results)` is the aggregate-all-failures combinator: it walks every input, collects *all* errors into one list, and returns success only when every input succeeded. It throws `ArgumentException` on an empty span, since combining nothing is a logic bug. Two allocation details: `params ReadOnlySpan<Result>` means the common call site passes a stack-allocated span rather than an array, and `allErrors` is only allocated once a failure is actually seen.
  - Two combinators on the valueless type so a void-equivalent step composes the same way: `Match` and `Bind`, which returns this same failed instance without running the binder.

  The generic `Result<T>`:
  - `sealed class Result<T> : Result` adding `public T? Value { get; }`, which is the default of `T` (`null` for a reference type) when the result is a failure.
  - `bool TryGetValue([MaybeNullWhen(false)] out T value)` is the **house idiom** for consuming a result, and the type's own summary names it so: a step that fails returns early, and the next step uses the unwrapped value (for example `if (!getResult.TryGetValue(out var found))` at `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs`). Its doc comment gives the reason to prefer it over reading `Value` after an `IsSuccess` check: the compiler tracks the `[MaybeNullWhen(false)]` contract, so the success branch needs no `!`, and deleting or reordering the check breaks the build instead of letting a null escape.
  - Two `internal` constructors, one taking the value and one taking the errors, so outside this assembly only the base class's static factories (and the conversions that call them) can produce an instance. Application code can never write `new Result<Order>(...)`.
  - `Match<TResult>(onSuccess, onFailure)` terminates the railway by collapsing both tracks into one value; both delegates are null-checked and exactly one branch runs.
  - `Map<TOut>(mapper)` transforms the success value and propagates the errors untouched on failure, so a DTO projection needs no `if`.
  - `Bind<TOut>(binder)` and `BindAsync<TOut>(binder)` are the monadic bind, sync and async: on failure they short-circuit and return the original errors *without invoking* `binder`.
  - `Map`, `Bind` and `BindAsync` all short-circuit on failure. That uniformity is the property that makes them composable: you can read a chain top to bottom and know that nothing after the first failure ran.
- **Why it's built this way**: [ADR-013](https://ivanball.github.io/docs/adr/013-result-pattern.html) is the decision record. Expected failures are values, not exceptions, because an exception is invisible in the signature, easy to forget to catch, expensive on the throw path, and conflates "we will not do this" with "the process is broken". Keeping the base constructor `private protected`, the value-bearing constructors `internal`, and routing everything through the factories plus `ThrowIfNoErrors` is what makes the central invariant hold by construction: a result is always either a clean success or a non-empty failure, never a half-built object. The implicit conversions exist so that discipline costs nothing at the call site.
- **Where it's used**: as a *return type*, everywhere. Value-object and entity factories return it, for example [`PushNotification`](group-10-notifications.md#pushnotification)`.Create` gathers its title, body, dedup key and scope key checks with `Result.Combine` (`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`); the CQRS handlers of [Chapter 5](group-05-cqrs-pipeline.md) thread one through the decorator pipeline; the controller actions of [Chapter 12](group-12-api-hosting-mapping.md) unwrap one; the repository contract of [Chapter 7](group-07-persistence-ef-core.md) returns `Result<KeysetCollectionResult<TEntity>>` for a keyset page; and [`ResultGrpcExtensions`](group-13-grpc-contracts.md#resultgrpcextensions) carries one across a process boundary in [Chapter 13](group-13-grpc-contracts.md).
- **Caveats / not-in-source**: the two halves of the surface get very different amounts of use, and you should calibrate on that when you read the applications. `Result.Combine` and the early return (through `TryGetValue` when the next step needs the value, through an `IsFailure` check when it does not) are the dominant idioms, in the framework and in the apps alike. The fluent combinators (`Match`, `Map`, `Bind`, `BindAsync`) are implemented and unit-tested in `MMCA.Common/Tests/Core/MMCA.Common.Shared.Tests/Abstractions/ResultTests.cs`. Of the four, only `Map` has production callers, and they sit on the client side, almost all in the UI service layer, where a fetched result is reshaped for a component: the framework's `EntityServiceBase` reshapes its fetch-all, paged and lookup results with it (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs`), and the ADC module UI services follow suit (for example `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Feedback/OrganizerFeedbackService.cs` and `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/Services/UserService.cs`). A search of the `Source` folders of `MMCA.Common`, `MMCA.ADC` and `MMCA.Store` finds no production call site for `Match`, `Bind` or `BindAsync`. Read those three as available surface, not as prevailing style.

### CsvRow
> MMCA.Common.Shared · `MMCA.Common.Shared.Serialization` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Serialization/CsvReader.cs` · Level 0 · class (sealed)

- **What it is**: one parsed CSV record: the 1-based line it starts on plus its field values, exactly as written. [`CsvReader`](#csvreader) produces every row, and [`CsvTable`](#csvtable) holds the data rows below its header.
- **Depends on**: nothing first-party. Externals: `IReadOnlyList<string>` (BCL).
- **Concept introduced, a forgiving cell accessor.** `[Rubric §15, Best Practices & Code Quality]` (§15 assesses defensive, low-ceremony code that removes repeated guard clauses from callers). Real exports end a record early when its trailing cells are empty, so a caller indexing a short row would otherwise need a bounds check on every read. Both accessors here answer an empty string instead, and `Get(int?)` also absorbs the `null` that [`CsvTable`](#csvtable)`.FindColumn` returns for a missing optional header, so an importer can resolve its optional columns once and read them unconditionally.
- **Walkthrough**
  - Primary constructor `(int lineNumber, IReadOnlyList<string> fields)`; [`Parser`](#parser) calls it with the line the record started on and a copy of the collected fields.
  - `LineNumber`: the line the record *starts* on. A quoted field may span several physical lines, so this is not a record index.
  - `Fields`: the values untrimmed, in column order.
  - The indexer `this[int column]`: the value when `column` is within `0..Count-1`, otherwise `string.Empty` (a negative index included).
  - `Get(int? column)`: unwraps a non-null index into the indexer and returns `string.Empty` for `null`.
- **Why it's built this way**: carrying `LineNumber` on the row lets an importer report a failure against the line a person sees in a spreadsheet; [`ImportRowErrorDTO`](group-08-auth.md#importrowerrordto) documents its line as exactly this value (`MMCA.Common/Source/Core/MMCA.Common.Shared/Imports/ImportRowErrorDTO.cs`).
- **Where it's used**: ADC's [`TicketLeapRosterParser`](group-22-engagement-module.md#ticketleaprosterparser) reads each roster entry from a row (`ReadEntry(CsvRow row, Columns map)`, `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Tickets/TicketLeap/TicketLeapRosterParser.cs`) and builds a row-level failure from one.
- **Caveats / not-in-source**: the empty-string fallback cannot distinguish a cell written as empty from a cell the record never had; a caller that needs that difference reads `Fields.Count`.

### PropertyReader
> MMCA.Common.Shared · `MMCA.Common.Shared.Serialization` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Serialization/ResultJsonConverterFactory.cs` · Level 0 · delegate

- **What it is**: a small private delegate that [`ResultJsonConverterFactory`](#resultjsonconverterfactory) uses to hand each property of a `Result` JSON payload to a per-converter callback while one shared object-walker drives the reader.
- **Depends on**: `System.Text.Json.Utf8JsonReader` (BCL), taken by `ref`.
- **Concept introduced, a callback shape that can carry a `ref struct`.** `[Rubric §15, Best Practices & Code Quality]` (§15 assesses DRY and whether shared mechanics are factored out rather than copy-pasted). The two nested converters differ only in *which* JSON properties they care about, so the property loop is factored into a single `ReadObject` and this delegate is how `ReadObject` calls back into each one. The `ref` is not stylistic: `Utf8JsonReader` is a mutable `ref struct` that tracks its own position, and the `Action` and `Func` families take their parameters by value, so a callback of that shape would advance a copy and leave the walker's reader behind. A hand-written delegate with a `ref` parameter lets the callback advance the *same* reader the walker is driving.
- **Walkthrough**: a one-line private declaration, `private delegate void PropertyReader(ref Utf8JsonReader reader, string propertyName)`. `ReadObject` takes one as its third parameter, positions the reader on each property's *value* token, and invokes the delegate once per property.
- **Why it's built this way**: keeping all the token-stream bookkeeping (the `StartObject` check, the `EndObject` termination, the truncation guards) in one place and passing only "what to do with this property" as a delegate means the JSON walk exists once instead of twice, and a fix to the walk fixes both converters.
- **Where it's used**: only inside [`ResultJsonConverterFactory`](#resultjsonconverterfactory). [`ResultConverter`](#resultconverter)`.Read` passes a lambda of this shape and the generic `ResultConverter<T>.Read` passes a richer one.
- **Caveats / not-in-source**: it is `private` to the factory, so it is not part of any public API and no consumer can name it.

### CsvTable
> MMCA.Common.Shared · `MMCA.Common.Shared.Serialization` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Serialization/CsvReader.cs` · Level 1 · class (sealed)

- **What it is**: a parsed CSV file split into its trimmed header names and its data rows ([`CsvRow`](#csvrow)), with two header lookups that turn a column name into an index.
- **Depends on**: [`CsvRow`](#csvrow). Externals: `StringComparison.OrdinalIgnoreCase` (BCL).
- **Concept introduced, header-addressed columns.** `[Rubric §9, API & Contract Design]` (§9 assesses tolerant, stable contracts at a system's edge). An exported file's column order and capitalization are not under the importer's control, so the table resolves a column by *name*, case-insensitively, and accepts several spellings in preference order. An importer depends on the header text rather than on a position that a vendor can reorder.
- **Walkthrough**
  - Primary constructor `(IReadOnlyList<string> headers, IReadOnlyList<CsvRow> rows)`. [`CsvReader`](#csvreader)`.ReadTable` builds it from the first record's fields, each trimmed, and the remaining records.
  - `Headers` and `Rows`: file order, header row excluded from `Rows`.
  - `FindColumn(params string[] names)`: throws on a null array, then tries each name in order against every header with `string.Equals(..., name.Trim(), StringComparison.OrdinalIgnoreCase)`, returning the first match's zero-based index. The outer loop is over *names*, so the first accepted spelling that exists wins regardless of column position. No match returns `null`.
  - `FindColumnStartingWith(string prefix)`: the first header that starts with the trimmed prefix, case-insensitively, for exports that append a varying label (a question's full text) to a header; `null` when none does.
- **Why it's built this way**: returning `int?` rather than throwing or returning `-1` pairs directly with [`CsvRow`](#csvrow)`.Get(int?)`, so a missing optional column reads as empty and a missing required column is a plain `null` check the importer turns into its own validation failure.
- **Where it's used**: [`TicketLeapRosterParser`](group-22-engagement-module.md#ticketleaprosterparser) resolves its required and optional columns with `FindColumn` (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Tickets/TicketLeap/TicketLeapRosterParser.cs`); [`TicketRosterImportController`](group-22-engagement-module.md#ticketrosterimportcontroller) checks a table for blankness (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/TicketRosterImportController.cs`); and [`CsvUpload`](group-12-api-hosting-mapping.md#csvupload) carries one beside the raw upload (`MMCA.Common/Source/Presentation/MMCA.Common.API/Uploads/FormFileUploadExtensions.cs`).
- **Caveats / not-in-source**: both lookups are linear scans per call; callers resolve indexes once per file rather than per row. Duplicate headers resolve to the leftmost match.

### Parser
> MMCA.Common.Shared · `MMCA.Common.Shared.Serialization` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Serialization/CsvReader.cs` · Level 1 · class (private sealed, nested)

- **What it is**: the private single-pass state machine inside [`CsvReader`](#csvreader) that walks the text one character at a time and emits [`CsvRow`](#csvrow) records, or stops at the first malformed construct with a message and the line it names.
- **Depends on**: [`CsvRow`](#csvrow) and the enclosing class's `Quote` and `Comma` constants. Externals: `StringBuilder`, `CultureInfo.InvariantCulture` (BCL).
- **Concept introduced, a hand-rolled RFC 4180 tokenizer with errors as values.** `[Rubric §15, Best Practices & Code Quality]` (§15 assesses small, single-purpose members and avoiding exceptions for expected failures). Each token kind has its own private member, and those members return `string?`: `null` to continue, a message to stop. That keeps malformed input on the same return path as success, so the outer reader can wrap it in a validation [`Error`](#error) instead of catching anything.
- **Walkthrough**
  - State: the fields of the current record, the current field's `StringBuilder`, the read position (starting at 1 when the first character is a byte-order mark), the current physical line and the line the current record began on, plus two flags, `_recordHasContent` and `_fieldHasContent`.
  - `Records` and `ErrorLine`, the outputs.
  - `Run`: a `switch` per character. A quote opens a quoted field only when the field has no content yet; a quote mid-field falls through to `Append` as a literal. A comma ends the field, CR or LF ends the line, anything else is appended. The first non-null message is returned; at end of text the last record is flushed.
  - `Append` and `EndField`: both mark the record as having content, so a line holding only a comma is a record of two empty fields.
  - `EndLine`: flushes the record, consumes a CRLF pair as one break, and moves both line counters forward.
  - `ReadQuotedField`: remembers the opening line, appends everything (commas and line breaks included, each break counted through `CountLineBreak`), turns `""` into one quote, and on the closing quote hands off to `FollowsClosingQuote`. Running out of text sets `ErrorLine` to the opening line and returns "A quoted field opened on line N is never closed.".
  - `FollowsClosingQuote`: after a closing quote only end of text, a comma, CR or LF may follow; anything else sets `ErrorLine` and returns "Unexpected text after a closing quote on line N.".
  - `CountLineBreak` counts a CRLF inside a quoted field once, on its LF; `IsAt` is the bounds-safe lookahead.
  - `EndRecord`: adds the record only when it had content, so a truly blank line is skipped, stamping the row with the line the record started on, then resets the per-record state.
- **Why it's built this way**: tracking the record's starting line separately from the current line is what lets a [`CsvRow`](#csvrow) report the line a person sees even when a quoted field spans breaks, and lets the error name the line where an unclosed quote *opened* rather than the end of the file. Messages are built with the invariant culture so the line number never picks up a locale's digit formatting.
- **Where it's used**: only by [`CsvReader`](#csvreader)`.ReadRecords`; it is private, so no consumer can name it.
- **Caveats / not-in-source**: the delimiter is fixed to a comma; semicolon- or tab-separated exports are not supported. Parsing stops at the first error, so a file with several problems reports only the first.

### ResultConverter
> MMCA.Common.Shared · `MMCA.Common.Shared.Serialization` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Serialization/ResultJsonConverterFactory.cs` · Level 2 · class (private sealed, nested)

- **What it is**: the private nested `JsonConverter<Result>` for the non-generic [`Result`](#result). A structurally similar generic sibling, `ResultConverter<T>`, handles `Result<T>` and additionally round-trips the success `Value`.
- **Depends on**: [`Result`](#result), [`Error`](#error), [`PropertyReader`](#propertyreader), and the enclosing [`ResultJsonConverterFactory`](#resultjsonconverterfactory), which owns the shared `ReadObject` and `WriteErrors` helpers and the two property-name constants. Externals: `System.Text.Json`.
- **Concept introduced, round-tripping a factory-constructed type.** `[Rubric §12, Performance & Scalability]` (the distributed query cache stores handler results, so a `Result` must survive a serialize/deserialize cycle) and `[Rubric §9, API & Contract Design]` (a compact, stable wire shape). Because the constructors are not public (`private protected` on [`Result`](#result), `internal` on `Result<T>`) and the properties are get-only, System.Text.Json's default reflection-based deserializer cannot rebuild one. This converter reads the compact `{"value": ..., "errors": [...]}` shape and reconstructs **through the public factory methods**, which is what keeps a rehydrated result subject to the same success-or-non-empty-failure invariant a freshly built one obeys. Setting fields directly would have bypassed exactly that guard.
- **Walkthrough**
  - `Read`: declares `List<Error>? errors`, then drives the shared `ReadObject` with a [`PropertyReader`](#propertyreader) lambda that deserializes the `errors` array on a case-insensitive name match and calls `reader.Skip()` on everything else. It returns `Result.Failure(errors)` when errors were present and `Result.Success()` otherwise.
  - The comment above `Read` records a deliberate asymmetry: the non-generic `Result` carries no value, so `Write` emits a bare `{}` for a success. An empty object is therefore the *legitimate* wire form here and must stay a success, unlike in the generic converter where it means a corrupt payload.
  - `Write`: opens an object, delegates to the shared `WriteErrors`, closes it. `WriteErrors` returns immediately on success, so nothing but `{}` is written.
  - The generic `ResultConverter<T>` mirrors the shape but tracks two extra booleans, `sawValue` and `sawErrors`, set as the walker encounters each property. If neither was seen it throws `JsonException`, and the comment explains why in detail: `Write` always emits one of the two properties, so an object carrying neither is a truncated or partially overwritten cache entry, and returning `Result.Success(default!)` there would hand the caller a **fake success wrapping null**. A success whose value genuinely is null still writes `"value": null`, which sets `sawValue` and stays a success. Its `Write` emits `value` only when the result `IsSuccess` and then delegates to the same `WriteErrors`.
- **Why it's built this way**: reconstructing through `Result.Failure` / `Result.Success` rather than through field assignment keeps a deserialized result honest (a value only on success, errors only on failure), and the corrupt-payload guard turns a cache-level data problem into a loud `JsonException` instead of a silent wrong answer. Writing only the property that applies keeps the payload minimal, which matters when every cached query result pays for it. Nesting both converters privately inside the factory keeps them an implementation detail no consumer can bind to.
- **Where it's used**: instantiated only by [`ResultJsonConverterFactory`](#resultjsonconverterfactory)`.CreateConverter`; never referenced by application code.

### ResultJsonConverterFactory
> MMCA.Common.Shared · `MMCA.Common.Shared.Serialization` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Serialization/ResultJsonConverterFactory.cs` · Level 2 · class (sealed)

- **What it is**: a `JsonConverterFactory` that produces the right converter for [`Result`](#result) or for any closed `Result<T>`, wired onto both types by a type-level `[JsonConverter(typeof(ResultJsonConverterFactory))]` attribute (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Result.cs`).
- **Depends on**: [`Result`](#result), [`Error`](#error), [`ResultConverter`](#resultconverter) and its generic sibling, [`PropertyReader`](#propertyreader). Externals: `System.Text.Json` (`JsonConverterFactory`, `Utf8JsonReader`, `Utf8JsonWriter`) and `System.Activator`.
- **Concept introduced, the converter factory for an open generic.** A `JsonConverter<T>` is bound to one closed type, so `Result<Order>`, `Result<CategoryDTO>`, and every other closure would each need their own registration. A `JsonConverterFactory` inverts that: it answers "can I handle this type?" at runtime and manufactures the right closed converter on demand, so one attribute covers every `Result<T>` in every repo. `[Rubric §15, Best Practices & Code Quality]` (the mechanism exists once rather than per type) and `[Rubric §12, Performance & Scalability]`, since without it a cached handler result could not be read back from the distributed cache.
- **Walkthrough**
  - Two private constants fix the wire shape for both converters: `ValuePropertyName = "value"` and `ErrorsPropertyName = "errors"`.
  - `CanConvert`: true for `typeof(Result)` exactly, or for any generic type whose generic type definition is `Result<>`.
  - `CreateConverter`: returns a [`ResultConverter`](#resultconverter) for the non-generic case, and otherwise pulls the value type off the closed generic and constructs `ResultConverter<T>` reflectively via `Activator.CreateInstance(typeof(ResultConverter<>).MakeGenericType(valueType))`. That reflective construction happens once per closed type, not once per payload, because System.Text.Json caches converters per type in the `JsonSerializerOptions`.
  - `ReadObject` is the shared object walker both converters drive through a [`PropertyReader`](#propertyreader). It requires a `StartObject` token, returns on `EndObject`, demands a `PropertyName` token at each step, advances onto the value and throws on truncation, invokes the callback, and throws `JsonException` if the reader runs out before the closing brace. Its `options` parameter is deliberately discarded with `_ = options`.
  - `WriteErrors` is the shared writer: it returns without writing anything when the result is a success, and otherwise emits the `errors` array through the ambient options.
- **Why it's built this way**: the Result types deliberately keep non-public constructors and get-only properties (the construction discipline described under [`Result`](#result)), and the doc comment states the consequence plainly: default reflection-based deserialization cannot rehydrate them, so a purpose-built factory is what makes the type round-trippable for the distributed query cache. That cache path is real: [`CachingQueryDecorator<TQuery, TResult>`](group-05-cqrs-pipeline.md#cachingquerydecoratortquery-tresult) reads and writes whole handler results (a `Result<...>` in practice) through [`ICacheService`](group-09-caching.md#icacheservice) (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/CachingQueryDecorator.cs`), and [`HybridCacheService`](group-09-caching.md#hybridcacheservice) hands those values to `HybridCache` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`), which `AddHybridCache()` registers with no custom serializer (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`), so its default System.Text.Json path, and with it this converter, carries them into L2. Centralizing the token bookkeeping in `ReadObject` / `WriteErrors` and the callback shape in [`PropertyReader`](#propertyreader) keeps the two concrete converters small and structurally parallel.
- **Where it's used**: attached to [`Result`](#result) and `Result<T>` by attribute, so System.Text.Json picks it up automatically wherever a result is serialized. The path that depends on it is the cache path of [Chapter 9](group-09-caching.md): on the way to a client, controllers unwrap a result into its value or a Problem Details body, and gRPC services translate a failure into status and trailers.
- **Caveats / not-in-source**: the doc comment speaks only of an L2 store, and the code path is `IDistributedCache`-shaped: [`HybridCacheService`](group-09-caching.md#hybridcacheservice) is registered by `AddCommonHybridCache` for any host with a distributed L2, and a host without one keeps [`MemoryCacheService`](group-09-caching.md#memorycacheservice) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`). The converter is backing-store agnostic; which store a given host runs is a composition-time choice, not visible here.

### CsvReader
> MMCA.Common.Shared · `MMCA.Common.Shared.Serialization` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Serialization/CsvReader.cs` · Level 3 · class (static)

- **What it is**: the framework's RFC 4180 CSV reader. It turns text or a stream into a [`CsvTable`](#csvtable) (first record as header) or a flat list of [`CsvRow`](#csvrow) records, and reports malformed or empty input as a [`Result`](#result) failure, never as an exception.
- **Depends on**: [`Result`](#result), [`Error`](#error), [`CsvTable`](#csvtable), [`CsvRow`](#csvrow), and its private [`Parser`](#parser). Externals: `StreamReader`, `Encoding.UTF8`, `CultureInfo.InvariantCulture` (BCL).
- **Concept introduced, parsing on the Result railway.** `[Rubric §15, Best Practices & Code Quality]` (§15 assesses using exceptions only for the exceptional). A badly formed upload is an expected input, not a bug, so the reader returns a validation [`Error`](#error) and the doc comment states the intent directly: a malformed file is "a validation failure naming the line, never an exception, so an upload endpoint can answer 400 with it". `[Rubric §27, Internationalization]` (§27 assesses whether user-facing messages can be translated): the line number also travels as the error's `Target` so the edge localizer can parameterize the translated `Csv.Malformed` message on it.
- **Walkthrough**
  - Two public codes: `MalformedCode = "Csv.Malformed"`, whose error `Target` carries the offending line in invariant digits, and `EmptyCode = "Csv.Empty"` for text with no header row. Private `Quote` and `Comma` constants fix the syntax.
  - `ReadRecords(string text)`: throws on null text, runs a [`Parser`](#parser), and returns either the records or `Error.Validation(MalformedCode, message, nameof(ReadRecords), line)` with `parser.ErrorLine` formatted invariantly. No header interpretation happens here.
  - `ReadTable(string text)`: calls `ReadRecords`, passes a malformed failure through unchanged, returns `EmptyCode` when there are no records at all, and otherwise trims the first record's fields into headers and keeps the rest as rows.
  - `ReadTableAsync(Stream, CancellationToken)`: wraps the stream in a `StreamReader` that detects a byte-order mark, falls back to UTF-8 and leaves the stream open, reads to the end, then delegates to `ReadTable`. The doc comment puts size limits on the caller.
  - Format rules, from the remarks: quoted fields may hold commas, line breaks and doubled quotes; records end at CRLF, LF or a lone CR; a leading byte-order mark is dropped; blank lines are skipped; values are returned untrimmed while header names are trimmed.
- **Why it's built this way**: keeping the reader in `MMCA.Common.Shared` with only BCL dependencies means any layer can parse a file without a third-party CSV package, and splitting `ReadRecords` from `ReadTable` lets a header-less caller reuse the tokenizer. Returning the reader's own errors unchanged lets the upload layer surface them as-is: `ReadCsvAsync` documents that malformed or empty text comes back with these codes (`MMCA.Common/Source/Presentation/MMCA.Common.API/Uploads/FormFileUploadExtensions.cs`).
- **Where it's used**: the API upload helper `ReadCsvAsync` calls `ReadTableAsync` to build a [`CsvUpload`](group-12-api-hosting-mapping.md#csvupload); ADC's [`TicketLeapRosterParser`](group-22-engagement-module.md#ticketleaprosterparser) calls it directly (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Tickets/TicketLeap/TicketLeapRosterParser.cs`), and [`TicketRosterImportController`](group-22-engagement-module.md#ticketrosterimportcontroller) refers to `EmptyCode` (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/TicketRosterImportController.cs`).
- **Caveats / not-in-source**: `ReadTableAsync` reads the whole stream into one string before parsing, so it is not a streaming reader; bounding the input is the caller's job. The comma delimiter is fixed.

### CsvWriter
> MMCA.Common.Shared · `MMCA.Common.Shared.Serialization` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Serialization/CsvWriter.cs` · Level 5 · class (static)

- **What it is**: the framework's RFC 4180 CSV writer, the writing half beside [`CsvReader`](#csvreader). It writes a byte-order mark, a header record and data records one at a time into a caller-supplied `TextWriter`, formatting every cell with fixed, invariant rules.
- **Depends on**: [`Money`](group-02-domain-building-blocks.md#money) and [`Currency`](group-02-domain-building-blocks.md#currency) for their value forms. Externals: `TextWriter`, `UTF8Encoding`, `SearchValues<char>`, `ConcurrentDictionary`, `System.Text.Json`, `CultureInfo.InvariantCulture` (BCL).
- **Concept introduced, deterministic cell formatting.** `[Rubric §15, Best Practices & Code Quality]` (§15 assesses avoiding needless dependencies and keeping one implementation of a shared mechanic). The remarks record the choice to hand-write the writer rather than take a CsvHelper dependency, because the framework needs exactly three behaviours (quote when required, escape embedded quotes, end with CRLF) and every package it ships is inherited by every consumer. `[Rubric §27, Internationalization]` (§27 assesses culture-correct formatting): values are formatted invariantly "so the same row produces the same bytes on every machine".
- **Walkthrough**
  - `Utf8ByteOrderMark`: the BOM as a property rather than a constant so the declared public API stays plain ASCII; it is written unconditionally because Excel reads a BOM-less UTF-8 CSV in the machine's ANSI code page.
  - `LineEnding = "\r\n"`: CRLF regardless of the host operating system.
  - `Utf8NoPreamble`: UTF-8 with no encoder preamble, for the `StreamWriter` an export streams through, so the BOM is written once, by `WriteByteOrderMark`, and nowhere else.
  - `WriteByteOrderMark`: throws on a null writer, then writes the BOM; called once before the header row.
  - `WriteHeader`: writes each column name, comma-separated, escaped exactly like a data field (a null name becomes empty), then `LineEnding`.
  - `WriteRow`: the same loop over `object?` cells, each passed through `FormatCell` first.
  - `FormatCell`: `null` writes empty, a `string` verbatim, a `bool` as lowercase `true`/`false` to match the JSON the sibling endpoints emit, `DateTime` and `DateTimeOffset` in ISO 8601 round-trip `"O"`, any other `IFormattable` with the invariant culture, and everything else falls to `FormatObject`.
  - `FormatObject`: [`Money`](group-02-domain-building-blocks.md#money) writes its amount and currency code ("49.99 USD", or the amount alone when the code is empty), [`Currency`](group-02-domain-building-blocks.md#currency) writes its code, a type with no value text writes as compact JSON with `JsonSerializerOptions.Web`, and anything else writes `Convert.ToString` with the invariant culture.
  - `HasNoValueText`: true when the public `ToString` is inherited from `object` or `ValueType` or is compiler-generated (a record's `Name { Member = ... }` text), cached per type in a `ConcurrentDictionary` so the reflection runs once per type.
  - `WriteField`: quotes a field and doubles its embedded quotes only when it holds a comma, quote, CR or LF, found with the `MustQuote` search values.
- **Why it's built this way**: writing into a caller-supplied `TextWriter` one row at a time lets the generic export endpoint hold at most one page of rendered CSV in memory, while a report that builds a whole file can write into a `StringWriter`. The `"O"` date format is chosen over the sortable `"s"` because it keeps sub-second precision and the offset, so a parsed value equals the one exported.
- **Where it's used**: [`EntityCsvExporter<TEntityDTO>`](group-12-api-hosting-mapping.md#entitycsvexportertentitydto) opens one `StreamWriter` for the whole export with `Utf8NoPreamble`, over an in-memory buffer it drains to the response body after each page (`MMCA.Common/Source/Presentation/MMCA.Common.API/Export/EntityCsvExporter.cs`), writes the BOM and header on the first page, each data row, and a one-cell incomplete or truncation marker row. Its remarks rely on this writer's value forms to keep value-object columns in an export. In ADC, [`TicketInsightsCsv`](group-22-engagement-module.md#ticketinsightscsv) renders each ticket-insights report with `WriteRow` into a `StringWriter`, formatting its own cells and adding the byte-order mark itself. No Store source calls it.
- **Caveats / not-in-source**: the writer deliberately does not prefix fields a spreadsheet would evaluate as formulas (a leading `=`, `+`, `-` or `@`), because that would corrupt legitimate negative numbers; a host that opens untrusted exports in a spreadsheet should import them as text. The comma delimiter is fixed, as in [`CsvReader`](#csvreader).


---
[⬅ Index](00-index.md)  •  [Index](00-index.md)  •  [Domain Building Blocks (Entities, Value Objects, Aggregates) ➡](group-02-domain-building-blocks.md)
