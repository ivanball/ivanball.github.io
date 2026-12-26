# 3. Querying: Specifications, Filtering & the Entity Query Service

**What this group covers.** The generic list, lookup, and by-id reads in MMCA.Common and ADC ("list the published events", "get session 42", "the speakers in Atlanta, page 3, sorted by name, with only the `name` and `bio` fields") flow through one reusable read engine. This chapter is the read side of CQRS (the command/query split is introduced in [primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to)): side-effect-free queries that turn query-string knobs into `WHERE`, `ORDER BY`, and `OFFSET` clauses the database executes, then shape the response down to the fields the caller asked for. There is no per-entity repository method and no hand-rolled `IQueryable` plumbing in each controller: add an entity and it inherits filtering, sorting, paging, sparse-fieldset shaping, and eager loading of navigations. The trade-offs behind that generic read surface (dynamic filtering, sparse fieldsets, per-type filter strategies, the pagination header, the unbounded-result ceiling, and the two-path include strategy) are recorded in [ADR-034](https://ivanball.github.io/docs/adr/034-generic-entity-query-layer.html); the repository-plus-specification contract underneath it, including the richer `QuerySpecification` shape and the projection pushdown described below, is [ADR-055](https://ivanball.github.io/docs/adr/055-repository-and-specification-contract.html). Both compose with manual DTO mapping ([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html)), navigation populators ([ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html)), and the Result pattern at the edge ([ADR-013](https://ivanball.github.io/docs/adr/013-result-pattern.html)).

Three sub-systems cooperate here, and it pays to hold them apart from the start:

1. **The Specification pattern** (Domain layer): the type-safe, programmer-authored predicate. An `Expression<Func<TEntity, bool>>` that usually carries an authorization or business scope the caller must not be able to override ("only published events", "only the answers I submitted").
2. **Dynamic filtering, sorting, and field selection** (Application layer): the string-driven, user-authored shaping behind `?filters[Name].operator=contains&filters[Name].value=blazor&sortColumn=name&sortDirection=asc&fields=name,bio`. Untrusted input that must be validated against the response contract, and a filter or sort name then against the entity's real properties, before it reaches the database.
3. **The query pipeline and the entity query service** (Application layer): the orchestrator that composes both, decides how to load navigations given the data source's JOIN capabilities, runs the query, and packages the result with pagination metadata.

The split matters: specifications are trusted, server-authored code over base types that live in the Domain layer, dynamic filters are untrusted and are validated, capped, and reflection-cached at the application boundary.

## The Specification pattern, the trusted predicate

[`ISpecification<TEntity, TIdentifierType>`](#ispecificationtentity-tidentifiertype) (`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/ISpecification.cs`) exposes two faces of one rule: a `Criteria` expression tree that EF Core translates to SQL, so the filter runs in the database rather than in memory after a full-table load, and `IsSatisfiedBy(entity)` for in-memory evaluation. The abstract base [`Specification<TEntity, TIdentifierType>`](#specificationtentity-tidentifiertype) (`MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/Specification.cs`) leaves `Criteria` abstract, compiles it lazily on first use, and caches the delegate in a private field, so repeated in-memory checks do not recompile the tree.

The three combinators, [`AndSpecification<TEntity, TIdentifierType>`](#andspecificationtentity-tidentifiertype), [`OrSpecification<TEntity, TIdentifierType>`](#orspecificationtentity-tidentifiertype), and [`NotSpecification<TEntity, TIdentifierType>`](#notspecificationtentity-tidentifiertype), each delegate to the internal [`SpecificationComposer`](#specificationcomposer) and cache the composed expression in a per-instance `_criteria` field rather than rebuilding it on every `Criteria` read, because each repository read through the specification reads `Criteria` again. `Combine` takes the left lambda's own parameter, rebinds the right-hand body onto it, and joins the two with `Expression.AndAlso` or `Expression.OrElse` before closing the lambda; `Negate` wraps the body in `Expression.Not` while keeping the inner lambda's parameter. The rebinding is done by [`ParameterReplacer`](#parameterreplacer) (`MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/ParameterReplacer.cs`), an `ExpressionVisitor` whose static `Replace` short-circuits when the two parameters are already the same instance and whose `VisitParameter` swaps the rest. Composing by substitution rather than `Expression.Invoke` is a deliberate portability decision: an `InvocationExpression` stays in the composed tree for every reader of it to unwrap. The code comments say Cosmos refuses to translate one; EF Core 10 unwraps an invoked lambda on SQL Server and Cosmos alike, so the substitution keeps the tree simple rather than preventing a failure there. The visitor is `internal` and reaches the Application layer through `InternalsVisibleTo` so the cross-source builder shares one copy rather than carrying its own. [`SpecificationExtensions`](#specificationextensions) (`MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/SpecificationExtensions.cs`) puts a fluent face on those three, as `extension<TEntity, TIdentifierType>` members exposing `And`, `Or`, and `Not`, so a composed predicate reads left to right instead of inside out. A composed specification is criteria-only, so all three combinators throw an `ArgumentException` for an operand that is a `QuerySpecification` carrying includes, ordering, paging, tracking, or soft-delete scope, rather than dropping that shape silently.

Concrete specifications are how a controller scopes a query to allowed data without trusting the request to do it. ADC declares two plain ones, both one-liners (its other three derive from `QuerySpecification`, the next section): [`PublishedEventSpecification`](group-18-conference-application.md#publishedeventspecification) is `e => e.IsPublished` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/Specifications/PublishedEventSpecification.cs`), and [`PublicSessionStatusSpecification`](group-18-conference-application.md#publicsessionstatusspecification) allows the public session-status list (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/Specifications/PublicSessionStatusSpecification.cs`), exposing its predicate as a `public static readonly` expression so the cross-source filter and the visible-session id resolver share one definition rather than each re-deriving BR-49. The framework also ships one ready-made scope: [`OwnedByUserSpecification<TEntity, TIdentifierType>`](#ownedbyuserspecificationtentity-tidentifiertype) (`MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/OwnedByUserSpecification.cs`) filters on the audit field `CreatedBy` as the ownership marker, and its constraint is deliberately the concrete [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype) rather than an `IAuditableEntity` interface, because a member access declared on an interface is not guaranteed to map to the entity's audit column and the criteria must stay EF-translatable. ADC's [`QuestionAnswersControllerBase`](group-20-conference-api-grpc.md#questionanswerscontrollerbasetanswer-tanswerdto-tidentifiertype-tbatchaddcommand-tupdatecommand-tremovecommand), the shared base of the event and session question-answer controllers, is its caller, and it shows the intended shape: its `GetReadSpecificationAsync` returns `null` (no scoping at all) for an organizer and the specification bound to the caller's own user id for everyone else, both resolved through [`OwnershipHelper`](group-08-auth.md#ownershiphelper) (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Questions/QuestionAnswersControllerBase.cs`). A non-organizer whose owner claim cannot be resolved would also get `null`, so a separate fail-closed gate answers that caller with a 403 before any read runs. This is [Rubric §4, Domain-Driven Design] (the rule is a first-class, reusable domain object) and [Rubric §2, Design Patterns] (a textbook Specification), with a [Rubric §11, Security] overtone: an authorization predicate is server-supplied criteria the client cannot tamper with.

Two members round the family out for polyglot persistence ([ADR-018](https://ivanball.github.io/docs/adr/018-polyglot-persistence.html)). [`InlineSpecification<TEntity, TIdentifierType>`](#inlinespecificationtentity-tidentifiertype) wraps an already-composed `Criteria` expression as a first-class specification, for predicates built at runtime where no hand-written class exists. The static [`CrossSourceSpecification`](#crosssourcespecification) (`MMCA.Common/Source/Core/MMCA.Common.Application/Specifications/CrossSourceSpecification.cs`) builds the cross-source filter: when a dependent entity references a principal that lives in a different physical data source (database-per-service, [ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)), a navigating predicate like `s => s.Event.IsPublished` cannot be translated, so `BuildAsync` first projects the matching principal keys from the principal's own source through the read repository's `GetProjectedAsync`, materializes them once, and returns an `InlineSpecification` whose body is an `Enumerable.Contains(keys, dependent.ForeignKey)` call that translates to `IN` or `ARRAY_CONTAINS`. An optional local predicate on the dependent's own columns is rebound onto the foreign-key selector's parameter by the shared `ParameterReplacer` and ANDed in, again without `Expression.Invoke` so the combined predicate stays translatable on every provider. The doc comment is explicit about the limit: the keys are materialized and carried in the predicate, so the shape fits bounded principal sets. The list still reaches the database as a query parameter, never as inlined literals: the `Contains` call reads it through a member access on the private [`KeyCarrier<TPrincipalId>`](#keycarriertprincipalid), a one-property holder that gives the keys the shape a captured local has, which EF Core extracts as a parameter. A bare constant list would make EF emit `IN (1, 2)`, one distinct SQL text, query plan, and compiled-query cache entry per key set, and the key set changes whenever the principal set does. ADC uses it in production in two places, both filtering `Session` by its published `Event`, each passing `PublicSessionStatusSpecification.StatusCriteria` as the local predicate: [`GetPublicSessionFilterHandler`](group-18-conference-application.md#getpublicsessionfilterhandler) returns the specification as a query result (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/GetPublicSessionFilter/GetPublicSessionFilterHandler.cs`), and [`PublicConferenceVisibility`](group-18-conference-application.md#publicconferencevisibility) uses the same criteria to resolve the visible session ids so a session hidden from the session list cannot stay reachable through a speaker or junction read (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Common/PublicConferenceVisibility.cs`). The convention this exists to serve is guarded by an opt-in fitness rule, `ArchitectureRules.SpecificationsDoNotNavigateToOtherEntities` (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Specifications.cs`), which analyzes only the parameterless specifications it can instantiate and is exposed to repos as the single-fact base [`SpecificationConventionTestsBase`](group-29-testing-infrastructure.md#specificationconventiontestsbase) (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/SpecificationConventionTestsBase.cs`), which is [Rubric §14, Testability] applied to an architectural rule.

## QuerySpecification, a whole read in one object

A plain specification is only a predicate, which leaves includes, ordering, paging, and tracking to be threaded through every layer as loose arguments. [`QuerySpecification<TEntity, TIdentifierType>`](#queryspecificationtentity-tidentifiertype) (`MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/QuerySpecification.cs`) carries them instead. State is exposed read-only (`OrderBy`, `IncludePaths`, `Skip`, `Take`, `AsTracking`, `IgnoreQueryFilters`) and assembled through protected builder methods a derived specification calls from its constructor: `AddOrderBy`, `AddInclude` (blank and duplicate paths are ignored), `ApplyPaging` (both values are floored at zero), `WithTracking`, and `WithSoftDeleted`. Two design notes are worth carrying forward. The base chain stays `QuerySpecification` over `Specification` on purpose, because the fitness rule above keys on that base-type prefix and on a property literally named `Criteria`. And `WithSoftDeleted` drops the named `SoftDelete` global query filter and only that one, so a specification asking for deleted rows can never reach another tenant's data. Each ordering key is an [`OrderExpression`](#orderexpression), a record of an untyped `LambdaExpression` plus a descending flag, declared top-level rather than nested inside the generic class because a nested type is a different type per closed generic, which would stop the repository evaluator from handling an ordering list generically.

That object is consumed on the persistence side; the pipeline in this chapter receives only its `OrderBy`, as the default sort of a list read. The repository's `ListAsync(specification)` (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs`) takes any `ISpecification`, and [`SpecificationEvaluator`](group-07-persistence-ef-core.md#specificationevaluator) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/SpecificationEvaluator.cs`) applies the `Criteria` always and the rest only when the instance is a `QuerySpecification`. Tracking and soft-delete scope are deliberately not applied there: those choose the base queryable, which only the repository can do, in [`EFReadRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#efreadrepositorytentity-tidentifiertype)'s `BaseQueryFor` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs`), and the concrete reads sit beside it: `ListAsync`, its projecting overload (which selects last, so a paged specification pages the rows it means to), and `FirstOrDefaultAsync` (which keeps the full shape, because "first" is only meaningful against a defined order). `CountAsync(specification)` passes `applyShape: false`, so counting does not join in includes or count "page 3 of the matches", and `AnyAsync(specification)` applies only the criteria to that base queryable. `QueryFor(specification)` is the variant the query service below builds on: criteria, soft-delete scope, includes, and tracking, but never the ordering or the paging, which belong to the caller composing on top. Includes go through one shared helper that also opts the query into split-query mode whenever any include targets a collection navigation, so the string-include path, the specification path, and the query pipeline cannot drift apart. ADC's three query specifications are [`HighestIdInRangeSpecification<TEntity>`](group-18-conference-application.md#highestidinrangespecificationtentity), [`NewestRosterTicketSpecification`](group-22-engagement-module.md#newestrosterticketspecification), and [`AttendeeKeysetSpecification`](group-24-identity-module.md#attendeekeysetspecification), each an ordering plus a bounded `Take`.

## Dynamic filtering, one Strategy per CLR type

User filters arrive as a `Dictionary<string, (string Operator, string Value)>`, property name to operator key plus raw string value, parsed from the query string by [`QueryFilterModelBinder`](group-12-api-hosting-mapping.md#queryfiltermodelbinder) at the API edge. The binder keeps every complete entry (a presence check such as `IS EMPTY` is complete without a value) and only mirrors the cap (`MMCA.Common/Source/Presentation/MMCA.Common.API/ModelBinders/QueryFilterModelBinder.cs`); the cap itself is `QueryFilterService.MaxFilters = 50` (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/QueryFilterService.cs`), and a request over it is refused whole as `Filter.TooMany` before any key is resolved, because dropping the surplus would silently widen the result set past what the caller asked for. Turning `("Name", "CONTAINS", "blazor")` into a `.Where()` clause depends entirely on the property's CLR type, so instead of one large `switch` each type gets an [`IFilterStrategy`](#ifilterstrategy) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/IFilterStrategy.cs`) declaring an `Apply` method, the operator set it supports, which `ValidateFilters` checks before the strategy is applied (it has no default: every strategy declares its own), and a `CanParseValue` predicate that defaults to `true`. The interface is `internal`, because the strategy table in `QueryFilterService` is fixed and only the framework's own strategies implement it. `CanParseValue` exists because `Apply` fails open: a strategy that cannot parse a value silently returns the query unfiltered, so `?filters[Id].operator=equals&filters[Id].value=abc` would return the whole result set instead of no matches. Validating the value up front turns that into a 400, and the default of `true` serves the one strategy that does not override it, the e-mail strategy, which can compare any text once it is trimmed and lower-cased.

The strategy classes sit in `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/` and each declare `SupportedOperators` as a `FrozenSet`. [`StringFilterStrategy`](#stringfilterstrategy) speaks `CONTAINS`, `NOT CONTAINS`, `EQUALS`, `NOT EQUALS`, `STARTS WITH`, `ENDS WITH`, `IS EMPTY`, `IS NOT EMPTY`, and `IN`. The generic [`NumericFilterStrategy<TNumber>`](#numericfilterstrategytnumber), constrained to `struct, INumber<TNumber>`, is one type closed three times in the registry over `int`, `long`, and `decimal`, so a new numeric operator is written once; it has one operator set (equality, the four comparisons, `IN`, an inclusive `BETWEEN` range, and the two presence checks) and parses values through `TNumber.TryParse` with the invariant culture, which keeps each type's own default number style so the DSL means the same thing under every request culture. [`DateTimeFilterStrategy`](#datetimefilterstrategy) speaks `IS`, `IS NOT`, `IS AFTER`, `IS ON OR AFTER`, `IS BEFORE`, `IS ON OR BEFORE`, the two presence checks, `IN`, and `BETWEEN`, parsed with `CultureInfo.InvariantCulture`. [`BoolFilterStrategy`](#boolfilterstrategy) speaks `IS` plus the two presence checks, and [`GuidFilterStrategy`](#guidfilterstrategy) speaks `EQUALS`, `NOT EQUALS`, `IN`, and the two presence checks (GUIDs have no ordering, so no comparisons). Every value-typed strategy implements `CanParseValue` by delegating to one shared rule. `StringFilterStrategy` declares its own, narrower check: every string operator accepts any value, the empty string for `EQUALS` included, and only an `IN` list with no usable item is refused, because it would otherwise fail open and return the unfiltered set where every value-typed strategy refuses the same input. That shared rule lives in the internal [`FilterValueParser`](#filtervalueparser): `CanParse` says presence checks ignore the value, `IN` needs at least one item and every item to parse, `BETWEEN` needs exactly two bounds, and every other operator needs the single scalar to parse. The `IN` rule deliberately does not reuse the lenient list parser: skipping unparseable items would let `"1,abc"` validate, and the strategy would then silently narrow the filter to the items that happened to parse. `BETWEEN` gets its own stricter check that keeps empty and unparseable segments in play, because dropping them would let `"5,abc,10"` and `"5,,10"` validate as a two-bound range and the strategies would then apply a pair the caller never asked for. The same class decodes the lists at apply time: because validation refuses any unparseable item, a validated list always parses whole, and `ParseList<T>` skips an unparseable entry only for a caller that applies filters without validating them. `ParseStringList` splits on comma, trimming and dropping empty entries. Two more strategies are never registered up front because they cannot be: one closed strategy exists per type a model declares. [`StronglyTypedIdFilterStrategy<TSelf, TValue>`](#stronglytypedidfilterstrategytself-tvalue) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/StronglyTypedIdFilterStrategy.cs`) is `internal sealed` and generic over an identifier wrapper and its wrapped primitive. The client still sends the primitive (`filters[Id].value=42`); the strategy parses it into the wrapper and compares wrapper to wrapper, so EF Core's value converter turns both sides into the same primitive column and adopting a wrapper (ADR-115) does not change the filter DSL a client speaks. Only the equality family is supported, `EQUALS`, `NOT EQUALS`, `IN`, and the two presence checks: a record struct declares `==` and `!=` and nothing else, so there is no `>` to build a range from, and an unsupported operator is a 400 from validation rather than a silently widened result set. The non-generic companion `StronglyTypedIdFilterStrategy.TryCreate` closes the generic at runtime from `StronglyTypedId.TryDescribe`, which is what lets a consumer adopt wrappers with no per-identifier registration. [`EnumFilterStrategy<TEnum>`](#enumfilterstrategytenum) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/EnumFilterStrategy.cs`) does the same for an enumeration column, nullable or not: the client sends the member name in any casing (`filters[Status].value=closed`), the column is compared with the typed value, never through a `ToString()` of the column, so the predicate translates whether it is stored as an integer or as text, and a numeric string is refused so the wire never depends on member numbering. It speaks `EQUALS`, `NOT EQUALS`, their grid synonyms `IS` and `IS NOT`, `IN`, and the two presence checks.

The one built-in keyed to a value object rather than a primitive is [`EmailFilterStrategy`](#emailfilterstrategy) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/ValueObjects/EmailFilterStrategy.cs`), registered against the Common [`Email`](group-02-domain-building-blocks.md#email) type so a grid's Email column filters on an entity that stores the value object. It speaks the string vocabulary minus `IN` and, alone among the built-ins, builds its predicate as an expression tree rather than a Dynamic LINQ string, because the address has two translations. The value object is mapped through a value converter ([`EmailValueConverter`](group-07-persistence-ef-core.md#emailvalueconverter)) onto one string column, and EF Core cannot translate member access into a converted value, so `e.Email.Value.Contains(x)` fails at query time; against a database the predicate therefore reads the column as `(string)(object)e.Email`, whose two casts EF Core strips to compare the stored string itself, while LINQ to Objects, which cannot make that cast, reads `Email.Value` behind a null guard. The choice follows the query's provider, never configuration. A dotted path is walked to its leaf, and the filter is skipped unless that leaf is an `Email`. The needle is folded to lower case character by character with the invariant culture, the form `Email.Create` stores, so a match does not depend on the database collation, and it is wrapped in the private [`Needle`](#needle) record and read through a member access, which EF Core turns into a query parameter instead of an inlined literal: the same plan-cache concern the next paragraph describes, settled here without Dynamic LINQ.

Every other clause is built through **System.Linq.Dynamic.Core** string predicates with parameter placeholders (`@0`), never string-concatenated values, and every call site passes the one shared [`DynamicQueryConfig.Parameterized`](#dynamicqueryconfig) parsing config. That flag is not cosmetic: Dynamic LINQ defaults `UseParameterizedNamesInDynamicQuery` to `false`, which turns each `@0` into a `ConstantExpression` that EF inlines, so one filter value produces one distinct SQL string, one SQL Server plan-cache entry per value, and an EF compiled-query cache miss for every new value. With the flag on, a single string, number, date, boolean, or GUID is reached through a member access and EF parameterizes it. Dynamic LINQ does not wrap other argument types, so an enumeration member, a strongly typed identifier, and the list behind every `IN` still reach the SQL as literals. `QueryParameterizationTests` (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Specifications/QueryParameterizationTests.cs`) is the regression guard for single string and integer values: it renders the emitted SQL and asserts that they arrive as parameters. `SqlServerQueryShapeTests` beside it checks the SQL Server rendering of selected predicates. This is [Rubric §12, Performance & Scalability] hiding inside a one-property config object.

The static [`QueryFilterService`](#queryfilterservice) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/QueryFilterService.cs`) is the registry and dispatcher. It holds the built-ins in a `FrozenDictionary<Type, IFilterStrategy>` fixed at type initialization, both the value type and its `Nullable<>` form, plus the `Email` value object once, keeps a dedicated string instance used whenever the resolved value type is `string`, a flat property or a dotted path whose leaf is one, and keeps the strategies built for strongly typed identifier and enumeration columns apart in a `ConcurrentDictionary`, `ModelTypeStrategies`, keyed by the model's CLR types. There is no runtime registration call: the filterable types are the built-ins plus whatever identifier wrappers and enumerations the model declares. `ResolveStrategy` is the three-step dispatch behind both phases: the string instance for `string`, the built-in table next, and last the model-type fallback, which tries the identifier strategy and then the enumeration one and memoizes the answer per CLR type, `null` for a type neither can serve, so that dictionary grows with the number of CLR types the model declares, never with client input. Ahead of both phases, `NormalizeOperator` puts every operator into the vocabulary the strategies speak: upper case, so a grid's lower-case `"contains"` matches, and the comparison symbols a grid's number column sends (`=`, `!=`, `>`, `>=`, `<`, `<=`) mapped onto their word forms (`EQUALS`, `NOT EQUALS`, `GREATER THAN`, and so on), so a strategy that speaks the word form accepts the symbol too; the date and boolean strategies speak `IS` rather than `EQUALS`, so they refuse the symbols. An aliased key such as `"Name~search"` resolves as its bare property and ANDs with that property's own filter. The lookup of the entity's own property is case-insensitive and memoized per (entity type, property name) but **hits only**: the probed names come from the client's query string, so caching misses would let any caller grow a never-evicted static dictionary simply by filtering on names that do not exist, while the request still gets a clean 400; a miss is looked up by reflection again each time instead, which the `MaxFilters` cap bounds. A hit is stored under the property's canonical name and the key compares names ignoring case through the private [`TypeAndNameIgnoreCaseComparer`](#typeandnameignorecasecomparer), so every client casing of a real property lands on one entry; keyed by the probed spelling, each of the 2^N casings of an N-letter name would mint its own entry. What remains is capped at `MaxPropertyCacheEntries = 512`, past which a hit is resolved by reflection per request rather than admitted. One shared resolver, `ResolvePropertyInfo`, backs both phases so they cannot disagree about what resolves: if they did, a plain rename entry could pass validation and then be silently dropped, returning an unfiltered 200. A dotted path like `"Category.Name"` is walked segment by segment to its leaf type by `ResolveFilterValueType`, so the leaf's own strategy validates the operator instead of every nested path defaulting to the string strategy. A path whose leaf cannot be reached is failed closed rather than guessed at: validation rejects it as an unknown property and application skips it, because letting Dynamic LINQ meet an unexpressible filter turns a bad request into a 500.

What a client may name at all is decided before any of that, and the allow-list is the **response contract, not the entity**. [`QueryFieldContract`](#queryfieldcontract) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/QueryFieldContract.cs`) is a frozen, case-insensitive set of names: `For<TContract>()` reflects a DTO's public instance properties once per type and caches them, and `ForNames` narrows it to an explicit, server-authored list for a DTO that declares a field the response redacts per role. `AllowsClientKey` admits a name only when the contract declares it **and** it carries no dot, so a caller can neither address a column no DTO exposes nor walk the object graph, while the static `IsWithinNavigationDepth` caps any resolved path, server-authored ones included, at `MaxNavigationDepth = 3` segments. The reasoning is recorded on the type: an entity carries columns the response never does (audit fields, credential material, columns a mapper redacts per role), ordering a public list by one of them leaks its total order and a `STARTS WITH` filter over one turns a list endpoint into a character-by-character oracle, and an unbounded dotted path is another `LEFT JOIN` per segment in the emitted SQL. Map entries stay the escape hatch, because the server wrote them. In the filter service that gate is `IsAdmissibleKey`: depth first, then map-authored or contract-declared. This is [Rubric §11, Security] in one small type.

The two phases and their ordering are the rest of the security story. `ValidateFilters` (one signature whose `fieldContract` argument is always passed, `null` being the explicit opt-out to the entity-only check that is correct only for server-authored keys) runs before the query. Past the whole-request `Filter.TooMany` check it returns a [`Result`](group-01-result-error-handling.md#result) carrying every [`Error`](group-01-result-error-handling.md#error) it found: `Filter.Property.NotFound` three times over, for a key the contract refuses, a property the entity does not have, and a dotted path whose leaf does not resolve; then `Filter.Type.NotSupported`, `Filter.Operator.NotSupported`, and `Filter.Value.Invalid`, the last suppressed when the operator itself was already rejected so one mistake does not produce two errors. A bad filter is therefore a validation failure, not a SQL exception and not a silently widened result set. `ApplyFilters` (likewise with deliberately no overload that omits the contract, so the choice is visible at every call) then builds the actual `.Where()` chain, resolving the DTO name through the property map first, running the **same** admissibility gate so a caller that skipped validation cannot reach the Dynamic LINQ builder with a refused key, and skipping any property it cannot resolve. A flat client key is applied under the property's declared name, so the Dynamic LINQ member access never depends on how the client cased it, while a server-authored map entry is applied verbatim because it may be an expression rather than a member name. One more refusal happens a level up, in the query service: a filter on a DTO name whose entity member has no database column (calculated, ignored, a collection, or a whole owned value object, asked through the repository's `HasNoColumn`) gets the same `Filter.Property.NotFound`, because no query could be translated for it. Strategy dispatch plus allow-listing untrusted input against the response contract is [Rubric §2, Design Patterns] and [Rubric §11, Security] together.

## Sorting, sparse fieldsets, and paging arithmetic

[`QueryFieldService`](#queryfieldservice) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/QueryFieldService.cs`) owns the rest of read shaping. `ApplySorting` (one signature that always takes the `fieldContract`, a `null` being the explicit opt-out for server-authored names) resolves a DTO sort name through the server-authored map, and for a name the map does not cover it consults the response contract **before** the entity is reflected over at all: a column the DTO does not declare resolves to nothing, and the query falls back to the optional default sort instead. Whatever the source, the resolved path is refused past `QueryFieldContract.MaxNavigationDepth`. That guard is deliberate and documented on the method: a client-supplied string can never reach Dynamic LINQ to order by nested paths, nor order a public page by a column the response never carries. The same contract gates `fields`: `ValidateSingleField` checks the server-authored map first, capping its depth, then the response contract, and only then the type's own property set, reached through the `Validate<TEntity>` overload that takes the map and the contract. The sort column is validated by `ValidateSortColumn` with exactly the rules `ApplySorting` applies: a comma-separated list is refused because sorting honors one column, and the single trimmed name then goes through the same map, contract, and entity check. The query service adds one more rule for an unmapped name: a member the database does not store is refused as `Error.InvalidEntityField`, since no `ORDER BY` can be translated for it. Map entries, being server-authored, may be expressions: ADC sorts speakers by `FullName` through an entry that concatenates first and last name (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Speakers/SpeakerEntityQueryService.cs`). The method also takes an optional `tieBreakProperty` appended as a final ascending key, and used alone when neither a valid sort column nor a default sort was given. It exists because `Skip`/`Take` over a non-total `ORDER BY` is undefined: rows sharing a sort value can come back in a different order per statement, so the same row appears on two consecutive pages while another appears on neither, from data that never changed. The append is repeated-key aware, skipped when the requested sort column is already that key. The list read sorts through one more entry, the internal `ApplyListSorting`: the request's sort column when it resolves, otherwise a server-authored default ordering (a specification's `OrderBy`, applied key by key as typed expressions), otherwise the tie-break alone, so a specification's ordering is a default and never a second key layered under the client's. The tie-break is again skipped when the default ordering already sorts by that key, because SQL Server rejects a column repeated in an `ORDER BY`.

`ShapeData` and `ShapeCollectionData` serve the `fields=name,bio` request. They produce the wire shape: an `ExpandoObject` (or a list of them) holding only the requested fields under camelCase keys. A sparse fieldset trims the response after mapping, never the entity before it, because a mapper may read any member of the entity it is given; the columns the database returns are narrowed only by the projection path described below. To make shaping cheap on large result sets the service caches a per-type array of [`PropertyAccessor`](#propertyaccessor), a private `readonly record struct` bundling each property's name, its precomputed camelCase key, and a compiled `Func<object, object?>` getter built with `Expression.Lambda(...).Compile()` rather than `PropertyInfo.GetValue` ([Rubric §12, Performance & Scalability]); the field-filtered subset is cached again per field set, under an order- and case-insensitive key so `name,id` and `Id, Name` share one entry.

That field-set cache is bounded, and the reason is the same one that shapes the filter cache. Its key is half client-supplied, so a type with N properties admits up to 2^N distinct subsets and a caller could grow the dictionary by permuting the list. The cap is a `const int MaxCacheEntries = 512`, with deliberately no LRU, and admission runs under a lock so the bound is exact under concurrency: past the cap `GetShapedAccessors` filters per request instead, which is a scan over an already-compiled accessor array rather than an expression rebuild. Validation mirrors the filter side: `Validate<TEntity>` rejects unknown field names (and read-only properties, unless the caller allows them), and `ValidateSortDirection` refuses anything but `asc`, `desc`, or a blank direction. Paging arithmetic is small enough to look trivial and is not, which is why it has its own type: [`PagingMath.Clamp`](#pagingmath) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/PagingMath.cs`) clamps the page size into `[1, maxPageSize]` and the page number to at least 1, computes the offset in 64-bit, and for a page beyond the reachable offset range returns `Skip = 0, Take = 0`, materializing the empty page that page genuinely holds. A 32-bit `(pageNumber - 1) * pageSize` overflows and wraps negative near `int.MaxValue`, and SQL Server rejects a negative `OFFSET` outright, so the request would surface as a 500 instead of an empty page. The result is a [`PageWindow`](#pagewindow) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/PageWindow.cs`), a `readonly record struct` of the page number and page size actually served plus the `Skip`/`Take` pair that reads them. One record carries both halves so a caller reports exactly the page it read: the pagination metadata takes the page number and size, the query takes `Skip` and `Take`, and neither re-derives the clamp. On the unreachable-page sentinel the window's `PageSize` stays the clamped request while `Take` is 0, so the metadata never advertises a zero page size. The pipeline, the query service's pagination metadata, the handlers that paginate their own queryable (the notification inbox and history reads, ADC's bookmark and points reads, Store's storefront product list), and the view-as grant stores all page through it. Two reads that skip in SQL compute their own 64-bit offset instead: `AuditTrailReader.GetForEntityAsync`, and `GetRemovedEntitiesHandler`, which passes it to a `QuerySpecification` through `ApplyPaging`. A new caller must route through here rather than open-coding the multiply.

## The pipeline: two entity paths plus projection pushdown

[`IEntityQueryPipeline`](#ientityquerypipeline) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/IEntityQueryPipeline.cs`) is the execution contract, implemented by the sealed [`EntityQueryPipeline`](#entityquerypipeline) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryPipeline.cs`), which talks to the database through the [`IQueryableExecutor`](group-07-persistence-ef-core.md#iqueryableexecutor) abstraction rather than referencing EF Core from the Application layer ([Rubric §3, Clean Architecture]). Its inputs are bundled into [`EntityQueryParameters<TEntity>`](#entityqueryparameterstentity) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryParameters.cs`), an immutable record carrying an optional `Criteria`, the dynamic `Filters`, a server-authored `DefaultOrdering` used only when the request's sort column does not resolve, sort column and direction, page number and size, the two include flags, the DTO-to-entity property map (defaulting to an empty `FrozenDictionary`), and the response `FieldContract` the filter and sort resolvers gate client names against. The pipeline itself never inspects the contract: it threads it into `QueryFilterService.ApplyFilters` and `QueryFieldService.ApplyListSorting` on every path it runs, so the projection path and the two entity paths enforce one allow-list. `EntityQueryService` leaves `Criteria` unset, because it scopes the base query through the repository instead (described below), so the pipeline applies `Criteria` only for a direct caller that sets it.

`ExecuteAsync` runs a shared front half, `ApplyIncludesCriteriaAndFilters`: tag the query with the use case that is running (`IQueryableExecutor.TagWithUseCase`, see the query-tags section below), add every supported navigation as an `.Include()` through the executor, then apply any criteria and the dynamic filters **before** materializing anything so the data source does as much of the work as possible. A child collection loads in split-query mode, one SQL statement per collection, so that sibling collections do not multiply each other's rows in one joined result. (The comment above the include loop, annotated `R24/§8`, gives another reason, that paging a single-query include truncates child rows. EF Core does not behave that way: it pages the parents in a subquery and joins the children to that page.) The decision is not made in the pipeline: the executor's `Include` routes through the one split-query heuristic in `SpecificationEvaluator.ApplyIncludes`, so this path and the specification path cannot choose differently for the same include. It then branches on whether any requested navigation is unsupported. **Path 1, server-side includes**: sort, count before paging, `Skip`/`Take`, materialize. **Path 2, manual navigation**, taken when a requested navigation cannot be joined, because its two ends sit in different physical data sources or on a non-relational engine (Cosmos): sort and page at the database first, materialize the page, then invoke the `navigationPopulator` callback to batch-load those navigations, at most one further query per navigation, the [`INavigationPopulator<in TEntity>`](group-11-navigation-populators.md#inavigationpopulatorin-tentity) extension point of [ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html). Every path sorts through one helper, `ApplySorting`, which hands `QueryFieldService.ApplyListSorting` the request's sort, the `DefaultOrdering`, and the entity key as the tie-break, the key **only** when the read is paginated: an unpaginated read materializes one capped set in one statement, so it cannot suffer the split-across-pages incoherence, and adding an `ORDER BY` there would charge every unsorted list read for a sort nobody asked for.

`ExecuteProjectedAsync` is the third path: for a read whose result type has a registered [`IEntityDTOProjector<TEntity, TEntityDTO, TIdentifierType>`](group-05-cqrs-pipeline.md#ientitydtoprojectortentity-tentitydto-tidentifiertype), criteria, filters, sorting, and paging all run over entity rows and the projection is applied **last**, so the provider pages exactly the rows it means to and selects only that page's columns. Nothing is materialized as an entity and no mapper runs. It handles server-side navigations only: there is no populator hook, because a projection cannot be post-processed row by row, so a query with cross-source includes must use `ExecuteAsync` instead, and navigation includes are not applied here at all because the projection itself decides what the provider joins and selects.

All three paths share one [Rubric §12, Performance & Scalability] safety ceiling: an unpaginated query is capped at `MaxUnboundedResultLimit`, a public `const int` defined as `KeysetPageRequest.MaxPageSize` so the offset and keyset entry points share one cap, which is 1000 (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/KeysetPagination.cs`), and a paginated call has its page size clamped to that same ceiling inside `ApplyPaging`, which delegates the offset arithmetic to `PagingMath.Clamp`. A direct service caller who forgets or oversizes paging therefore can never trigger an unbounded full-table load. The reported total for an unpaginated read is not simply the materialized count: `CountUnpaginatedAsync` returns the materialized count only while it stays under the ceiling and issues a real `COUNT` otherwise, because at the cap the materialized number is the cap itself and reporting it would tell callers the set was exactly 1000 rows. Which navigations are eligible, and which path each takes, is decided by [`NavigationMetadataProvider`](group-11-navigation-populators.md#navigationmetadataprovider) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NavigationMetadataProvider.cs`) behind [`INavigationMetadataProvider`](group-11-navigation-populators.md#inavigationmetadataprovider) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/INavigationMetadataProvider.cs`). `BuildIncludes` asks separately for FK references and child collections, and the classifier reflects over the entity's public properties looking for [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute), unwraps `ICollection<T>` / `IReadOnlyCollection<T>` to find the target entity, and asks [`IDataSourceService`](group-07-persistence-ef-core.md#idatasourceservice) whether the two ends share a JOIN-capable source, sorting each [`NavigationPropertyInfo`](group-11-navigation-populators.md#navigationpropertyinfo) into the supported or unsupported bucket of [`NavigationMetadata`](group-11-navigation-populators.md#navigationmetadata). Results are cached per (entity type, [`NavigationType`](group-11-navigation-populators.md#navigationtype)) in an **instance-level** dictionary, not a static one, precisely so that a process hosting more than one data-source configuration (integration tests, for example) cannot share classifications across hosts.

## The query service, the public face

[`IEntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](#ientityqueryservicetentity-tentitydto-tidentifiertype) (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Mapping/IEntityQueryService.cs`) and its concrete [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](#entityqueryservicetentity-tentitydto-tidentifiertype) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs`) are what the read controllers, and ADC's `ConferenceMcpReader`, inject through the interface; no command or query handler takes it. The service is constructed from [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork), the metadata provider, the pipeline, an [`IEntityDTOMapper<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#ientitydtomappertentity-tentitydto-tidentifiertype) ([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html)), and an `INavigationPopulator<TEntity>`, and it resolves its [`IReadRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#ireadrepositorytentity-tidentifiertype) from the unit of work through a `virtual` property. The class is split over three files: `EntityQueryService.cs` holds the list, lookup, and by-id reads, `EntityQueryService.Keyset.cs` the keyset reads and the sort-column and filter validation the list read shares, and `EntityQueryService.Telemetry.cs` the measurement described at the end of this section. A second, six-argument constructor adds the optional `IEntityDTOProjector`: with two overloads the Microsoft DI container picks the longer one when a projector is registered and the shorter one when it is not, and a subclass that chains to the five-argument constructor needs no change. Beside the property map, whose keys sort and filter without consulting either contract, two `virtual` properties decide what a client may name against that service. `FieldContract` defaults to `QueryFieldContract.For<TEntityDTO>()`, so sort columns, filter keys, and `fields` are gated by the response contract rather than the entity; it is handed to the validators and packed into the pipeline parameters. A subclass narrows it with `QueryFieldContract.ForNames` for a DTO that declares a field the mapper redacts per role, and returning `null` restores resolution against the entity as a deliberate, documented decision rather than a convenience. `LookupNameContract` defaults to the same contract and gates `GetAllForLookupAsync`'s `nameProperty`, which projects the named column verbatim for every row up to the 1000-row ceiling: an existence check against the entity alone would be enough to dump a column the DTO never exposes. Two ADC services override them. `SpeakerEntityQueryService` narrows `FieldContract` to every `SpeakerDTO` field except the redacted `Email` and `LinkedUserId` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Speakers/SpeakerEntityQueryService.cs`) and pins `LookupNameContract` back to the full DTO contract, and `UserListEntityQueryService` overrides `FieldContract` with its own roster contract, every `UserListDTO` field except the computed `ActiveSessionCount` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UserListEntityQueryService.cs`); every other ADC read runs on the DTO-derived default.

`GetAllAsync` takes one [`EntityListRequest<TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#entitybyidrequesttentity-tidentifiertype-entitylistrequesttentity-tidentifiertype), a record whose every member is optional (specification, filters, sort, page, fields, include flags), and orchestrates four steps. It first asks the metadata provider which includes are supported and decides, through `CanProject`, whether the read will be projected. **(1) Validate** up front with `Result.Combine` over the fields, sort-column, sort-direction, and filter validators (the service clamps page number and size instead of validating them), so a bad `fields` fails before any database hit, re-stamping each error with the operation and entity name. `ValidateFields` checks every name against what shaping will actually reflect over, the DTO: it must belong to the field contract and be one of the DTO's own properties, so an entity-only name, or a `DTOToEntityPropertyMap` alias that exists for sorting and filtering only, is refused rather than shaping every row into an empty object. The entity is not consulted. **(2) Build the query**: pack everything into `EntityQueryParameters`, with the specification's `OrderBy` as the `DefaultOrdering`, and take the base query from `BaseQuery`: `Repository.TableNoTracking` when there is no specification, otherwise the repository's `QueryFor` view of it, so the specification's criteria, soft-delete scope, includes, and tracking all scope the base query and none of its shape is lost. Its own `Skip`/`Take` is never applied, because the request pages the list and the total counts the filtered set before that page is taken. The request has no tracking switch: a list read is untracked unless its specification calls `WithTracking()`. **(3) Execute** on one of two branches: a registered projector, no tracking specification, and no cross-source includes routes to `ExecuteProjectedAsync` and the mapper is never involved; otherwise `ExecuteAsync` runs and `DTOMapper.MapToDTOs` converts the materialized entities. Field shaping deliberately does not disqualify projection, because shaping runs after materialization over whatever object the pipeline produced. **(4) Shape and wrap**: shape **only when a field subset was requested**, otherwise return the typed DTOs as-is to avoid a per-row `ExpandoObject` allocation and boxing; both forms serialize to the same camelCase JSON, which is why the return type is `PagedCollectionResult<object>` rather than a typed collection ([`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt)). The [`PaginationMetadata`](group-01-result-error-handling.md#paginationmetadata) comes from `BuildPaginationMetadata`, whose job is to describe what the pipeline actually did rather than what the caller asked for: an unpaginated call reports the true total with the page size set to the rows actually returnable, `Math.Min(total, MaxUnboundedResultLimit)`, on page 1, and a paginated call reports the page number and page size of the same `PageWindow` that `PagingMath.Clamp` hands the pipeline, at the same `MaxUnboundedResultLimit` ceiling, so the metadata cannot drift from the page actually read; because the window keeps the clamped page size even when its `Take` is the 0 sentinel for an unreachable offset, the metadata never advertises `PageSize = 0` for a valid request.

The by-id path has a fast lane worth knowing. `GetByIdAsync` takes an [`EntityByIdRequest<TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#entitybyidrequesttentity-tidentifiertype-entitylistrequesttentity-tidentifiertype), of which only the typed `Id` is required, and reads the entity through the private `GetEntityByIdAsync`. That method validates the fields, then tries `TryGetByIdFastPathAsync`, which issues a single keyed `TOP 1 WHERE Id = @id` through the repository's include overload. `TryGetFastPathIncludes` decides eligibility: a field list or a specification disqualifies the request, and so do unsupported (cross-source) navigations, since only the pipeline's populator can batch-load those. Requested includes do **not** disqualify it: the repository's include overload applies the same `Include` calls and auto-applies `AsSplitQuery` for a child collection, and disqualifying on includes would send the default REST by-id read of every entity that declares a foreign-key navigation to the pipeline, because that action defaults `includeFKs` to true. The read runs untracked on the repository's filtered base query, so soft-delete query filters always apply, unlike `FindAsync`, which returns an already tracked row without checking them. Anything else falls through to the pipeline with a synthetic `Id EQUALS <value>` filter and returns `Error.NotFound` when the page comes back empty. That fallback starts from the same `BaseQuery` the list read does, so a specification scopes both reads alike and a `WithSoftDeleted()` scope is not silently lost on the by-id read alone. `GetByIdAsync` layers DTO mapping and the same shape-only-if-fields rule on top; `GetAllForLookupAsync` returns lightweight [`BaseLookup<TIdentifierType>`](group-12-api-hosting-mapping.md#baselookuptidentifiertype) id/name pairs for dropdowns; `ExistsAsync` delegates straight to the repository. The class is built for extension over modification ([Rubric §1, SOLID]): `Repository`, `DTOToEntityPropertyMap`, and every query method except `ExistsAsync` are `virtual`, so a module subclass such as [`SpeakerEntityQueryService`](group-18-conference-application.md#speakerentityqueryservice) overrides its property map and field contracts without reimplementing the engine. The service always reads the property map case-insensitively: a `Dictionary` or `FrozenDictionary` built with `StringComparer.OrdinalIgnoreCase` is used as is, and any other is copied into one.

Two keyset reads sit beside the offset-paged list. `GetPageByCursorAsync` validates the single sort column and the optional filters exactly as the list read does, swaps mapped DTO names for their entity paths, and hands the [`KeysetPageRequest`](group-01-result-error-handling.md#keysetpagerequest) to the repository's own `GetPageByCursorAsync`, which narrows by the specification and the filters before it seeks past the cursor and cuts the page, mapping the rows into a [`KeysetCollectionResult<T>`](group-01-result-error-handling.md#keysetcollectionresultt). `GetChangesSinceAsync` is the change feed built on that read, and its scope is one object, [`ChangeFeedSpecification<TEntity, TIdentifierType>`](#changefeedspecificationtentity-tidentifiertype) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/ChangeFeedSpecification.cs`), an `internal sealed` `QuerySpecification` constrained to `AuditableBaseEntity<TIdentifierType>`. Its constructor builds the criteria and calls `WithSoftDeleted()`, so a deleted row stays visible to be reported as a tombstone while every other global filter, the tenant filter included, stays in force. `BuildCriteria` turns the optional lower bound into an inclusive `LastModifiedOn >= since` `InlineSpecification`, wraps the caller's scope by its `Criteria` alone so a scope that is itself a shaped `QuerySpecification` is accepted, and ANDs whichever halves exist through `AndSpecification`, falling back to an always-true predicate when neither does. The service normalizes the bound first through the shared `AsUtc` extension, which converts a local value to UTC and stamps an unspecified one as UTC (`MMCA.Common/Source/Core/MMCA.Common.Shared/Time/UtcDateTimeExtensions.cs`), runs one keyset read ordered by `LastModifiedOn` ascending with `Id` as tie-break, maps only the live rows, and emits one [`EntityChange<TEntityDTO, TIdentifierType>`](group-01-result-error-handling.md#entitychangetentitydto-tidentifiertype) per row: a soft-deleted row becomes a tombstone with no `Item`, so none of its fields leave the service, and `ChangedOn` is `LastModifiedOn`, else `CreatedOn`. Both are ordinary members of `IEntityQueryService` with no default body, so every implementation provides them; the keyset read takes a specification and the filters its `KeysetPageRequest` carries, with no includes or field projection. The cursor does not carry the filters, so a caller sends the same ones with every page. Over HTTP the keyset page is an opt-in `GET cursor` action on `EntityControllerBase`, present only on a controller carrying [`SupportsCursorPagingAttribute`](group-12-api-hosting-mapping.md#supportscursorpagingattribute) ([ADR-145](https://ivanball.github.io/docs/adr/145-opt-in-cursor-paging.html)). The feed reaches HTTP through an opt-in `GET changes` action on the same base, present only on a controller carrying `SupportsChangeFeedAttribute`, which clamps the page size to `MaxPageSize` and passes its `GetReadSpecificationAsync` scope through (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`). The client contract is written on the interface: page with the same `since` until the next cursor is null, then keep the largest `ChangedOn` as the next `since`; the bound is inclusive, so boundary rows come again and are applied idempotently, and a row that left the scope without being deleted yields no tombstone. This is [Rubric §9, API & Contract Design]: an incremental-sync contract any entity can opt into without a bespoke endpoint.

Every one of these reads except `ExistsAsync` runs through the private `MeasureAsync`, which gives a read that reaches the service with no query handler around it (the REST read actions above all) the name, profiler step, and duration metric the decorator pipeline gives a handler, but none of its log lines. It opens a [`QueryTagScope`](#querytagscope) named `read:{Entity}.{Operation}` (the operations are `List`, `Lookup`, `ById`, `Cursor`, and `Changes`), adds a MiniProfiler step of the same name, and records the duration in the query histogram of [`CqrsMetrics`](group-05-cqrs-pipeline.md#cqrsmetrics) with the outcomes `completed`, `failed`, `cancelled`, or `exception`. When a scope is already open the read runs as is, because the surrounding handler's name is the more useful one and its measurement already covers the read. This is [Rubric §13, Observability & Operability].

## End to end, one list request

The request reaches a read controller, [`EntityControllerBase<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#entitycontrollerbasetentity-tentitydto-tidentifiertype) (Group 12), which resolves `MaxPageSize` per request from [`ApplicationSettings`](group-14-module-system-composition.md#applicationsettings), falling back to 500 when unset and never above the pipeline's own 1000-row ceiling (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`), clamps the requested page size to it, binds the `filters[Name].operator` and `filters[Name].value` query keys through `QueryFilterModelBinder`, and asks its own `GetReadSpecificationAsync` hook for a server-authored authorization scope. It packs them into an `EntityListRequest` and calls `IEntityQueryService.GetAllAsync`. The service classifies the requested includes, validates fields, sort, and filters (an early failure short-circuits to an error result), and packages an `EntityQueryParameters`. `EntityQueryPipeline` then takes the projection path when a projector is registered and the read qualifies, or one of the two entity paths otherwise, starting from the base query the specification scoped through the repository, applying the dynamic filters as translated `WHERE` clauses, sorting by the request's column or else the specification's default ordering, with the key tie-break when paginating, counting, paging through `PagingMath`, materializing, and batch-loading any cross-source navigations. The service maps to DTOs (or skips mapping entirely on the projected path), shapes only if a field subset was asked for, and returns a `Result<PagedCollectionResult<object>>` that the controller unwraps into the HTTP body. The `paged` action also writes an `X-Pagination` header carrying the serialized metadata; the plain list action returns the first `MaxPageSize` rows without that header. One pipeline, every entity, validated input, server-side execution, and a clean extension point for navigations that cross a service boundary ([Rubric §6, CQRS & Event-Driven] on the read side, [Rubric §9, API & Contract Design] for the uniform query contract).

## Query tags, naming the use case behind a statement

Two types in the `Services/Query` folder serve the operator reading a query store rather than the read path itself. [`QueryTagScope`](#querytagscope) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/QueryTagScope.cs`) is a static holder over an `AsyncLocal<string?>`. `Begin(handlerName)` publishes the name of the use case the current flow is executing and returns a handle that restores the previous value on dispose, so a nested scope (an internal command executed inside another handler) unwinds correctly; a `null`, empty, or whitespace name leaves the ambient value untouched, so no call site needs a guard; and `Current` reads the innermost open scope, or `null` when none is open, which is the normal state for a background service, a seeder, or a directly constructed repository in a test. The handle is the private [`AmbientScope`](#ambientscope), a one-line `IDisposable` that assigns the captured previous value back. The outermost scope of a request, whose previous value is `null`, is served by a single shared static instance, so opening a scope on the hot path allocates no handle and only a genuinely nested scope pays for one (setting the `AsyncLocal` value still copies the `ExecutionContext`).

The two ends are the code that names a use case and the code that issues SQL. The logging decorators open the scope around each handler (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingQueryDecorator.cs` and `LoggingCommandDecorator.cs`), and `EntityQueryService` opens one for a generic read no handler asked for. [`QueryTags`](group-07-persistence-ef-core.md#querytags) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/QueryTags.cs`) composes the ambient name with the query builder's own detail into the string passed to EF Core's `TagWith`. It is applied on the specification path, on the keyset page, on the base queryable most specification-less repository reads start from, and by the query pipeline through `IQueryableExecutor.TagWithUseCase`, because `TableNoTracking` itself carries no tag, turning an anonymous statement in a DBA's query store into a SQL comment naming the handler and the specification that asked for it. The value flows with the `ExecutionContext`, which is what lets a repository several awaits below the decorator read it without every signature in between growing a parameter, and it never changes what a query returns: a missing scope costs a less specific comment. The one place that branches on it is `EntityQueryService`'s own `MeasureAsync`, which records a duration and a profiler step for a read only when no scope is open, because a handler's own measurement already covers the read. It lives in the Application layer rather than Infrastructure because both ends need it and Application is the highest layer Infrastructure is allowed to see. This is [Rubric §13, Observability & Operability] bought for one `AsyncLocal` and one `using`.

## Also filed here: best-effort dispatch, domain event dispatch, and the upcaster registry

Five types in this group are not part of the read path at all; they are co-located in `MMCA.Common.Application/Services` and are grouped by that folder. [`BestEffort`](#besteffort) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs`) runs a side effect that must never fail its caller (cache eviction after a committed command, a fire-and-forget notification, an eviction broadcast onto the bus): `ExecuteAsync` awaits the action and turns any non-cancellation failure into exactly one Warning plus one metric increment instead of an exception that would roll back or 500 an operation whose real work already succeeded. Cancellation is explicitly **not** swallowed: when the caller's own token is the reason the action stopped, the `OperationCanceledException` is rethrown so a host shutdown unwinds promptly. The two companions carry the telemetry: [`BestEffortLog`](#besteffortlog) is the source-generated Warning message, kept separate so the public helper need not be `partial`, and [`BestEffortMetrics`](#besteffortmetrics) owns the `MMCA.Common.BestEffort` meter and its `besteffort.dispatch.failed` counter, tagged by a low-cardinality `operation` name. It is its own meter rather than a counter folded into the CQRS metrics so an operator can drop or keep it independently of the RED metrics. Callers span the framework, MMCA.ADC and MMCA.Store (MMCA.Helpdesk has none): the framework's own output-cache eviction (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionExtensions.cs`) and its password rehash after a sign-in (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs`), ADC's live broadcasts and its one cache-eviction processor (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Caching/BookmarkCacheEvictionProcessor.cs`, `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs`, `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`), its points award and speaker-cache evictions, and Store's inventory handlers, checkout preflight and customer-erasure handler. This is [Rubric §13, Observability & Operability] (a quietly broken side effect becomes a metric, not a line in a log nobody reads) and [Rubric §29, Resilience & Business Continuity] (a non-essential failure degrades instead of propagating).

[`DomainEventDispatcher`](#domaineventdispatcher) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Events/DomainEventDispatcher.cs`) is the sealed default [`IDomainEventDispatcher`](group-04-events-outbox.md#idomaineventdispatcher), the in-process dispatcher for domain events. `DispatchAsync` sends every event to each registered `IDomainEventHandler<T>`, and when the event is also an `IIntegrationEvent` it first runs it through the [`IEventUpcasterRegistry`](group-05-cqrs-pipeline.md#ieventupcasterregistry) to its terminal successor and dispatches that to each `IIntegrationEventHandler<T>`. A retired contract, including an outbox row written before an upgrade, therefore reaches the handlers written against the newest type, while intra-module domain handlers keep receiving the original type and instance (ADR-090). The registry is resolved lazily with `GetService` rather than `GetRequiredService`, so a dispatcher built directly in a test or in a bare provider that never called `AddApplication()` simply does no upcasting. Handler invocation avoids per-call reflection: a compiled expression tree per (event type, handler interface) is cached together with the closed handler type, which keeps `MakeGenericType` off the per-dispatch path, and a `null` handler resolved from DI is logged as a Warning and skipped rather than thrown on.

The last co-located type is [`EventUpcasterRegistry`](#eventupcasterregistry) (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Events/EventUpcasterRegistry.cs`), the default `IEventUpcasterRegistry`, which belongs to the integration-event story rather than to querying. It indexes every registered `IEventUpcaster` by its source contract and rejects a duplicate source, a self-mapping upcaster, or a chain cycle at construction time, throwing an `InvalidOperationException` that names the offenders; it precomputes each chain's terminal type once, because the graph is static after DI is built; and it preserves the event envelope across every hop by stamping `MessageId` and `DateOccurred` from the pre-hop instance onto the upcasted one through cached `PropertyInfo` handles, so consumer-side inbox deduplication stays keyed on the id the producer published.

### DynamicQueryConfig
> MMCA.Common.Application · `MMCA.Common.Application.Services.Filtering` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/DynamicQueryConfig.cs` · Level 0 · class (internal, static)

- **What it is**: a one-field static holder for the single `ParsingConfig` that every
  System.Linq.Dynamic.Core call in the read pipeline passes, with
  `UseParameterizedNamesInDynamicQuery` turned on.
- **Depends on**: nothing first-party. `System.Linq.Dynamic.Core` (`ParsingConfig`), the
  string-expression query API taught in
  [primer §3](00-primer.md#3-the-external-stack-bcl--nuget-external-level-0).
- **Concept introduced, why a dynamic-LINQ value must become a SQL parameter and not a literal.**
  Dynamic LINQ defaults `UseParameterizedNamesInDynamicQuery` to `false`, which compiles each `@0`
  argument into a `ConstantExpression`. EF Core inlines constants, so
  `filters["Name"] = ("EQUALS", "Widget")` would emit `WHERE [Name] = 'Widget'`: a *distinct SQL string
  per distinct filter value*. Two costs follow from that, both stated in the doc comment: SQL Server allocates a plan-cache entry per value, and EF's compiled-query
  cache misses on every value it has not seen, because the constant is part of the expression tree. With the flag on, a
  single string, number, date, boolean or GUID is reached through a member access on a closure object
  instead, so EF parameterizes it and one plan serves every value. Dynamic LINQ does not wrap other
  argument types: an enumeration member, a strongly typed identifier and the list behind every `IN`
  still reach the SQL as literals. `[Rubric §12, Performance & Scalability]` (assesses whether the hot
  path avoids repeated per-request work): this is a one-line configuration change that turns one
  cached plan per value into a single plan for the value types it covers. `[Rubric §14, Testability]` (assesses
  whether an invariant has an executable guard): the doc comment names its own regression test,
  `QueryParameterizationTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Specifications/QueryParameterizationTests.cs`),
  which renders the emitted SQL through `ToQueryString()` and asserts that a string value is not
  inlined in it, that a string or number value arrives as a parameter, and that two values of one
  filter produce the same SQL text.
- **Walkthrough**: the whole type is one field.
  `internal static readonly ParsingConfig Parameterized = new() { UseParameterizedNamesInDynamicQuery = true }`. The doc comment on the field explains why it is a single
  shared instance rather than a per-call `new`: building a config per call would reintroduce the
  parse cost that sharing one avoids.
- **Why it's built this way**: nothing writes to the `ParsingConfig` after it is built, so one static
  instance can serve every call, and every call site names the same setting. Nothing enforces that: a
  call that omits the argument would run with the default (constant-folding) config. The strategies
  take no config parameter, so a consumer cannot pass a different one into them.
- **Where it's used**: passed as the first argument to every `query.Where(...)` in the five built-in
  strategy classes below and in the two built at run time,
  [`EnumFilterStrategy<TEnum>`](#enumfilterstrategytenum) and
  [`StronglyTypedIdFilterStrategy<TSelf, TValue>`](#stronglytypedidfilterstrategytself-tvalue), and to
  every Dynamic LINQ ordering call in [`QueryFieldService.ApplySorting`](#queryfieldservice)
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/QueryFieldService.cs`).
- **Caveats / not-in-source**: [`EmailFilterStrategy`](#emailfilterstrategy) does not use it, because
  it builds its expression tree by hand and parameterizes the value its own way (see
  [`Needle`](#needle)).

---

### FilterValueParser
> MMCA.Common.Application · `MMCA.Common.Application.Services.Filtering` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/FilterValueParser.cs` · Level 0 · class (internal, static)

- **What it is**: a small internal helper that splits the comma-separated value list carried by the
  `IN` filter operator into a typed list (skipping any entry that fails to parse, for a caller that
  applies without validating), plus the shared up-front check that decides whether a raw value is
  usable at all for a given operator, which refuses a list with any unparseable item.
- **Depends on**: nothing first-party. BCL only (`string.Split`, `StringSplitOptions`, LINQ `All`).
- **Concept introduced, set membership in a URL filter, and the split between lenient application
  and strict validation.** The dynamic-filter vocabulary is one operator string plus one value string
  per property (see [`IFilterStrategy`](#ifilterstrategy)), so an `IN` filter has to smuggle a *set*,
  and `BETWEEN` a *pair of bounds*, through a single string. This class is the one place that decodes
  that convention:
  `value.Split(Separator, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)`, so `"1, 2 ,3"` and `"1,2,3"` behave identically and
  empty slots vanish. `[Rubric §9, API & Contract Design]` (assesses whether query conventions are
  uniform and predictable): every strategy that supports `IN` or `BETWEEN` decodes the list the same
  way, so a client never has to learn a per-type list syntax. `[Rubric §15, Best Practices & Code
  Quality]` (assesses defensive, exception-free handling of untrusted input): the class summary states the two halves. *Validation* refuses a list with ANY unparseable item, exactly as
  it refuses a malformed `BETWEEN` range, so a validated list always parses whole; *application*
  (`ParseList`) still skips an unparseable item rather than throwing, for a caller that applies
  filters without validating them.
- **Walkthrough**
  - `Separator`: a `static readonly char[]` holding a single comma, hoisted to a field so the
    array is allocated once rather than per call.
  - `ParseList<T>(string value, Func<string, T?> parse)`, constrained `where T : struct`.
    The caller supplies the per-item parse delegate, so the parser stays type-agnostic. A
    null/whitespace input returns an empty list; each part is run through `parse` and
    added only when the nullable result has a value (`if (parse(part) is { } parsed)`).
  - `ParseStringList(string value)`: the string overload, no per-item parse needed, just
    the split with the same options, returning `[]` for empty input.
  - `CanParse<T>(string op, string value, Func<string, T?> parse)`: the shared
    value-usability check every value-type strategy delegates its `CanParseValue` to. It encodes the
    shape the value-type strategies share (its summary), verbatim from the switch: presence checks
    (`IS EMPTY`, `IS NOT EMPTY`) ignore the value and always return `true`; `IN` delegates to
    `EveryItemParses`; `BETWEEN` delegates to `HasExactlyTwoBounds`; every other
    operator needs the single scalar to parse (`parse(value) is not null`). It null-guards the
    delegate.
  - `EveryItemParses<T>(string value, Func<string, T?> parse)` is the strict `IN` check:
    a null/whitespace value fails, otherwise it splits with the same options as
    `ParseList` and requires at least one item and every item to parse
    (`parts.Length > 0 && parts.All(...)`). Its remarks explain why it does not go
    through `ParseList`: skipping the unparseable items would let `"1,abc"` validate, and the
    strategy would then silently narrow the filter to the items that happened to parse, a set the
    caller never asked for. Empty entries (`"1,,2"`) are separators, not items, and are ignored.
  - `HasExactlyTwoBounds<T>(string value, Func<string, T?> parse)` is the strict
    `BETWEEN` check, and its remarks explain why it exists as a separate private method
    rather than reusing `ParseList`: it deliberately does **not** pass `RemoveEmptyEntries`, so it
    sees the raw segment count and requires exactly two segments that both parse.
    Going through `ParseList` would drop unparseable and empty segments first, which would let
    `"5,abc,10"` and `"5,,10"` validate as a two-bound range, and the strategies would then apply the
    surviving pair as bounds the caller never asked for.
- **Why it's built this way**: the `Func<string, T?>` shape lets each caller pass its own `TryParse`
  in a `static` lambda or a `static` method group, so no closure is allocated (see
  the `Parse` helper of [`NumericFilterStrategy<TNumber>`](#numericfilterstrategytnumber)). Returning a
  `List<T>` rather than an array matters downstream: LINQ Dynamic binds it as the receiver of a
  `Contains` call, and a strategy for a nullable column converts it to a `List<T?>` first. Putting `CanParse` here rather than in each strategy is what keeps the *validation*
  rule and the *application* rule from drifting apart, the same kind of drift
  [`QueryFilterService`](#queryfilterservice) guards against in `ResolvePropertyInfo`.
- **Where it's used**: every value strategy that supports `IN` or `BETWEEN` routes through
  `ParseList`: [`DateTimeFilterStrategy`](#datetimefilterstrategy), [`GuidFilterStrategy`](#guidfilterstrategy), and
  [`NumericFilterStrategy<TNumber>`](#numericfilterstrategytnumber) (serving `int`, `long` and `decimal`), plus
  [`EnumFilterStrategy<TEnum>`](#enumfilterstrategytenum) and
  [`StronglyTypedIdFilterStrategy<TSelf, TValue>`](#stronglytypedidfilterstrategytself-tvalue);
  [`StringFilterStrategy`](#stringfilterstrategy) calls
  `ParseStringList`, and also uses it for its narrower `CanParseValue`.
  `CanParse` backs the `CanParseValue` override on the four built-in value strategy classes
  and on the enumeration and strongly typed identifier strategies.
- **Caveats / not-in-source**: `internal`, so code outside this assembly cannot reuse it (and the
  strategy table in [`QueryFilterService`](#queryfilterservice) is fixed, so there is no public way
  to plug in an outside strategy anyway). There is no size cap on the parsed list in this class; the
  only bound on how many values an `IN` filter may carry comes from the request size. `MaxFilters =
  50` (declared on [`QueryFilterService`](#queryfilterservice), mirrored by
  [`QueryFilterModelBinder`](group-12-api-hosting-mapping.md#queryfiltermodelbinder) in
  `MMCA.Common/Source/Presentation/MMCA.Common.API/ModelBinders/QueryFilterModelBinder.cs`)
  caps the number of *filters*, not the number of values inside one.

---

### IFilterStrategy
> MMCA.Common.Application · `MMCA.Common.Application.Services.Filtering` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/IFilterStrategy.cs` · Level 0 · interface (internal)

- **What it is**: the Strategy-pattern contract for dynamic query filtering. Each implementation
  handles one CLR property-type family (string, the numeric types, DateTime, bool, Guid, the `Email`
  value object, an enumeration, a strongly typed identifier) and turns an operator key plus a raw string value into
  a `.Where()` predicate on an `IQueryable<T>`: a Dynamic LINQ string for most strategies, while the
  e-mail strategy builds the expression tree directly.
  It is `internal`: the summary
  states that the strategy table in [`QueryFilterService`](#queryfilterservice) is fixed, so only the
  framework's own strategies implement it.
- **Depends on**: nothing first-party. `System.Linq` (BCL).
- **Concept introduced, the Strategy pattern behind a fixed table.** `[Rubric §2, Design Patterns]`
  (assesses whether patterns are applied idiomatically to real problems): instead of one growing
  `switch (propertyType)` inside a single filtering class, every filterable type family gets its own
  strategy object and [`QueryFilterService`](#queryfilterservice) holds a `Type -> IFilterStrategy`
  table. Adding a filterable type inside the framework means adding a class and one table entry
  (or, for a type known only from the model, a factory the service tries when the table has no entry),
  with no edit to the existing strategies (`[Rubric §1, SOLID]`, Open/Closed). `[Rubric §9, API &
  Contract Design]` (assesses consistent query conventions across the API surface): a single
  operator vocabulary for every entity in both apps flows from this one contract.
- **Walkthrough**
  - `IQueryable<T> Apply<T>(IQueryable<T> query, string property, string op, string value)`. `property` is the entity property name or dotted path, `op` is the
    operator string **already uppercased by the caller** (stated in the doc comment), and
    `value` is the raw string. The documented return contract is to hand back the
    *original* query when the operator is unrecognized or the value cannot be applied: application
    is best-effort, and neither case is an exception.
  - `IReadOnlySet<string> SupportedOperators { get; }`, a required, non-nullable member.
    Every strategy declares its operator set (the built-in ones as a `FrozenSet`), and the doc
    comment names `QueryFilterService.ValidateFilters` as the check that runs before the
    strategy is applied, so an unknown operator is rejected up front as a validation failure instead
    of degrading into a silent no-op. There is no "skip validation" value: the service tests
    membership directly.
  - `bool CanParseValue(string op, string value) => true`, a **default interface member**
    (a body supplied on the interface itself, so an implementer may omit it) and the fix for the
    failure mode the remarks spell out. Because `Apply` fails *open* (an unparseable value
    yields the query unfiltered), an unvalidated
    `?filters[Id].operator=equals&filters[Id].value=abc` would return the **whole result
    set** instead of no matches. Validating the value before execution turns that into a 400.
    `[Rubric §11, Security]` (assesses whether malformed input can widen a response beyond what the
    caller is entitled to see): a filter that silently disappears is not a neutral no-op, it is a
    broadened read. The default of `true` is documented as correct only for a strategy
    whose `Apply` never parses the value into another type (the e-mail strategy compares the raw
    text); every parsing strategy overrides it.
- **Why it's built this way**: operators are plain strings rather than an enum, so the vocabulary
  can grow without a contract change; splitting per type keeps each type's parsing and comparison
  rules isolated and unit-testable. Keeping the interface `internal` and `SupportedOperators`
  required means every strategy that can reach a query also takes part in operator validation.
- **Where it's used**: implemented by the five built-in strategy classes below, by
  [`EmailFilterStrategy`](#emailfilterstrategy), and by the two built at run time,
  [`EnumFilterStrategy<TEnum>`](#enumfilterstrategytenum) and
  [`StronglyTypedIdFilterStrategy<TSelf, TValue>`](#stronglytypedidfilterstrategytself-tvalue); the
  table, the dispatch (`ResolveStrategy`), and the up-front validation that calls both validation
  hooks all live in [`QueryFilterService`](#queryfilterservice).

---

> The **five built-in filter strategy classes** that follow share one shape: each is an
> `internal sealed` class implementing [`IFilterStrategy`](#ifilterstrategy) for one CLR type family
> (the generic [`NumericFilterStrategy<TNumber>`](#numericfilterstrategytnumber) is closed once per
> numeric type, so five classes serve seven property types), declaring its
> `SupportedOperators` as a `HashSet` built with `StringComparer.Ordinal` and frozen with
> `.ToFrozenSet(StringComparer.Ordinal)` (a `FrozenSet` is the read-optimised immutable set the
> framework reaches for whenever a lookup table is built once and read many times), then switching on
> the operator to build a LINQ Dynamic `.Where()` string. Five rules hold across all five and are
> not repeated in every section below.
>
> 1. **Positional arguments, never string concatenation.** Values are passed
>    as the positional parameter `@0` (`@0`/`@1` for `BETWEEN`) rather than interpolated into the
>    expression text, and every call passes
>    [`DynamicQueryConfig.Parameterized`](#dynamicqueryconfig) so a single value reaches EF Core as a
>    real SQL parameter instead of a folded constant. The first is the injection-resistance property
>    (`[Rubric §11, Security]`), the second the plan-reuse property (`[Rubric §12, Performance &
>    Scalability]`); the list of an `IN` keeps the first only, because EF Core writes it as escaped
>    literals.
> 2. **Parse failure is a no-op at apply time.** A value that fails to parse (or an unrecognized
>    operator via the `_ =>` default arm) returns the **unfiltered** query rather than throwing,
>    exactly the no-op the [`IFilterStrategy`](#ifilterstrategy) contract promises.
> 3. **Validation closes the fail-open hole that rule 2 leaves.** Because an unfiltered query is a
>    *widened* response, the four value strategy classes override `CanParseValue` by delegating to
>    [`FilterValueParser.CanParse`](#filtervalueparser) with their own parse function, so
>    [`QueryFilterService`](#queryfilterservice) rejects the request before it executes.
>    [`StringFilterStrategy`](#stringfilterstrategy) overrides it more narrowly: every raw string is
>    a valid string, so only an `IN` list with no usable item is refused.
> 4. **`IN` is set membership.** The strategies that support `IN` decode a comma list through
>    [`FilterValueParser`](#filtervalueparser) and emit `@0.Contains({property})`, with the parsed
>    list as the *receiver* `@0` and the entity property as the argument, the shape EF Core translates
>    into SQL `IN (...)`. `Contains` needs the list's element type to be the column's own type, so each
>    value strategy that supports `IN` takes a `nullableColumn` constructor parameter and builds a list
>    of nullable values for a nullable column. A row whose column is null never matches.
>    An empty parsed list short-circuits to the unfiltered query at apply time.
>    `[Rubric §12, Performance & Scalability]`: a UI that fetches many rows by id issues one query
>    instead of a chain of round trips.
> 5. **`BETWEEN` is an inclusive range, `IS EMPTY` / `IS NOT EMPTY` are value-free null checks.**
>    `BETWEEN` reads exactly two comma-separated bounds and emits
>    `{property} >= @0 && {property} <= @1` (inclusive on both ends); a list that is not exactly two
>    bounds is a `Filter.Value.Invalid` error at validation time, and at apply time a no-op unless
>    exactly two of its items parse. `IS EMPTY`
>    / `IS NOT EMPTY` take no value at all and emit `{property} == null` / `{property} != null`
>    (a `== null || .Length == 0` length test for the string strategy), so a nullable column can be filtered for
>    presence.
>
> Two more strategies follow the same rules but are built at run time for a type the model declares,
> so they have no table entry: [`EnumFilterStrategy<TEnum>`](#enumfilterstrategytenum) and
> [`StronglyTypedIdFilterStrategy<TSelf, TValue>`](#stronglytypedidfilterstrategytself-tvalue). Their
> operators, and those of [`EmailFilterStrategy`](#emailfilterstrategy), are in their own sections.
>
> The operator matrix of the five, verbatim from source:
>
> | Strategy | File | Supported operators |
> |----------|-----------|---------------------|
> | `BoolFilterStrategy` | `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/BoolFilterStrategy.cs` | `IS`, `IS EMPTY`, `IS NOT EMPTY` |
> | `DateTimeFilterStrategy` | `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/DateTimeFilterStrategy.cs` | `IS`, `IS NOT`, `IS AFTER`, `IS ON OR AFTER`, `IS BEFORE`, `IS ON OR BEFORE`, `IS EMPTY`, `IS NOT EMPTY`, `IN`, `BETWEEN` |
> | `GuidFilterStrategy` | `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/GuidFilterStrategy.cs` | `EQUALS`, `NOT EQUALS`, `IN`, `IS EMPTY`, `IS NOT EMPTY` |
> | `NumericFilterStrategy<TNumber>` (`int`, `long`, `decimal`) | `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/NumericFilterStrategy.cs` | `EQUALS`, `NOT EQUALS`, `GREATER THAN`, `LESS THAN`, `GREATER THAN OR EQUAL`, `LESS THAN OR EQUAL`, `IN`, `BETWEEN`, `IS EMPTY`, `IS NOT EMPTY` |
> | `StringFilterStrategy` | `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/StringFilterStrategy.cs` | `CONTAINS`, `NOT CONTAINS`, `EQUALS`, `NOT EQUALS`, `STARTS WITH`, `ENDS WITH`, `IS EMPTY`, `IS NOT EMPTY`, `IN` |

### Needle
> MMCA.Common.Application · `MMCA.Common.Application.Services.Filtering.ValueObjects` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/ValueObjects/EmailFilterStrategy.cs` · Level 0 · record (private, sealed, nested in `EmailFilterStrategy`)

- **What it is**: a one-property carrier, `Needle(string Value)`, declared as a `private sealed record` inside [`EmailFilterStrategy`](#emailfilterstrategy). Its only job is to hold the folded filter value so the expression tree can read it through a member access.
- **Depends on**: nothing; it is a plain positional record.
- **Concept introduced, a captured value so EF Core parameterizes the needle.** The doc comment states the purpose: EF Core turns a member access on a captured object into a query parameter instead of inlining a literal. `BuildComparison` wraps the folded value as `Expression.Property(Expression.Constant(new Needle(...)), nameof(Needle.Value))`, the hand-built-expression equivalent of the bound `@0` parameter that the string-based strategies get from [`DynamicQueryConfig.Parameterized`](#dynamicqueryconfig). `[Rubric §11, Security]`: the filter value never becomes SQL text.
- **Why it's built this way**: a bare `Expression.Constant(string)` would be inlined as a literal, losing both parameterization and plan reuse; routing it through a record property forces the member-access shape.
- **Where it's used**: only inside `EmailFilterStrategy.BuildComparison`; no usage outside the defining file.
- **Caveats / not-in-source**: private, so no test addresses it directly; it is exercised through the Email filter tests.

---

### TypeAndNameIgnoreCaseComparer
> MMCA.Common.Application · `MMCA.Common.Application.Services.Filtering` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/QueryFilterService.cs` · Level 0 · class (private, sealed, nested in `QueryFilterService`)

- **What it is**: the equality comparer for the `(Type EntityType, string PropertyName)` keys of the
  `PropertyCache` inside [`QueryFilterService`](#queryfilterservice). Two keys are equal when the
  entity type is the same and the property names match ignoring case.
- **Depends on**: nothing first-party. `IEqualityComparer<T>`, `StringComparison.OrdinalIgnoreCase`,
  `StringComparer.OrdinalIgnoreCase`, `HashCode` (BCL).
- **Concept introduced, a cache key that matches the lookup it memoizes.** `LookupProperty` resolves
  a filter key with `BindingFlags.IgnoreCase`, so `name`, `Name` and
  `NAME` all reach one `PropertyInfo`. A cache keyed by the probed spelling would let each of the 2^N
  casings of an N-letter name mint its own never-evicted entry, which is the growth the
  `PropertyCache` remarks describe (the SEC-Store-14 fix also carried by the
  lookup-selector cache in `EFReadRepository`). This comparer makes the dictionary compare names the
  way reflection does, and `LookupProperty` stores the property's canonical `resolved.Name`, so every client casing of a real property lands on one entry. `[Rubric §11, Security]`
  (assesses whether a caller can grow server state at will) and `[Rubric §12, Performance &
  Scalability]`.
- **Walkthrough**
  - `Instance`: a single shared instance, passed to the `PropertyCache` constructor.
  - `Equals`: reference equality on the `Type`, then `string.Equals` with
    `StringComparison.OrdinalIgnoreCase` on the name.
  - `GetHashCode`: `HashCode.Combine` of the type and
    `StringComparer.OrdinalIgnoreCase.GetHashCode(name)`, so two casings that compare equal also hash
    equal, the invariant a hashed collection needs.
- **Why it's built this way**: canonicalizing the key bounds the cache to the real properties of the
  filtered entity types; the separate `MaxPropertyCacheEntries` cap of 512 bounds what
  remains, and a hit past the cap is resolved by reflection per request rather than admitted.
- **Where it's used**: only as the comparer of `PropertyCache` in
  [`QueryFilterService`](#queryfilterservice); it has no usage outside the defining file.
- **Caveats / not-in-source**: ordinal case-folding, not culture-aware; it compares exactly as the
  `BindingFlags.IgnoreCase` lookup is expected to resolve, and whether those two agree for every
  non-ASCII identifier is not determinable from source.

---

### BoolFilterStrategy
> MMCA.Common.Application · `MMCA.Common.Application.Services.Filtering` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/BoolFilterStrategy.cs` · Level 1 · class (internal, sealed)

- **What it is**: the [`IFilterStrategy`](#ifilterstrategy) for `bool` and `bool?` properties, and the
  smallest member of the family: one equality operator plus the two null checks.
- **Depends on**: [`IFilterStrategy`](#ifilterstrategy), [`FilterValueParser`](#filtervalueparser),
  [`DynamicQueryConfig`](#dynamicqueryconfig); `System.Collections.Frozen`,
  `System.Linq.Dynamic.Core` (the `query.Where(config, "expr", args)` string-expression API taught in
  [primer §3](00-primer.md#3-the-external-stack-bcl--nuget-external-level-0)).
- **Walkthrough**: `SupportedOperators` is the three-entry frozen set `{ "IS", "IS EMPTY", "IS NOT
  EMPTY" }`. `CanParseValue` delegates to
  [`FilterValueParser.CanParse`](#filtervalueparser) with a `static` lambda over `bool.TryParse`.
  `Apply<T>` puts the value-free presence checks *first*, before the parse, because they
  do not depend on the value (the inline comment states this):
  `"IS EMPTY" => query.Where(DynamicQueryConfig.Parameterized, $"{property} == null")` and the `!=`
  twin. The one equality arm parses inside a `when` guard,
  `"IS" when bool.TryParse(value, out var boolValue) => query.Where(DynamicQueryConfig.Parameterized,
  $"{property} == @0", boolValue)`, so an unparseable value falls to `_ => query`
  rather than throwing, and is caught earlier by `CanParseValue` at validation time.
- **Why it's built this way**: `IS` (rather than `EQUALS`) reads naturally for a boolean in a URL
  filter, and a boolean has no ordering, so no comparison operators exist to support; the null checks
  are the meaningful extra for a `bool?` column.
- **Where it's used**: registered against both `typeof(bool)` and `typeof(bool?)` in
  [`QueryFilterService`](#queryfilterservice). Note that the two keys
  get **two separate instances**, not one shared instance. Behavior is pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Filtering/BoolFilterStrategyTests.cs`.
- **Caveats / not-in-source**: there is no `IN` arm, since a boolean set is degenerate.

---

### DateTimeFilterStrategy
> MMCA.Common.Application · `MMCA.Common.Application.Services.Filtering` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/DateTimeFilterStrategy.cs` · Level 1 · class (internal, sealed)

- **What it is**: the [`IFilterStrategy`](#ifilterstrategy) for `DateTime` and `DateTime?`, covering
  the six temporal comparisons, the two null checks, set membership (`IN`), and an inclusive
  `BETWEEN` range.
- **Depends on**: [`IFilterStrategy`](#ifilterstrategy), [`FilterValueParser`](#filtervalueparser),
  [`DynamicQueryConfig`](#dynamicqueryconfig); `System.Globalization`, `System.Collections.Frozen`,
  `System.Linq.Dynamic.Core`.
- **Concept introduced, culture-invariant and zone-invariant parsing of untrusted input.**
  `FormatProvider` is a static `CultureInfo.InvariantCulture`, so `"2026-07-21"` parses
  identically regardless of the server's locale. That is the single-locale, culture-safe posture
  described in [primer §4](00-primer.md#4-c-build-and-code-style-conventions). The second half is
  the time zone: `ParseDateTime` passes
  `DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal`, so an offset or `Z` in the
  value is honoured and normalized to UTC, a bare value is taken as UTC, and the result is always a
  `DateTimeKind.Utc` instant. Its doc comment states the reason: that is how the framework
  stores every `DateTime`, and the host's local zone never enters the result, so the same filter
  selects the same rows on every server in the cluster.
- **Walkthrough**: `SupportedOperators` is the ten-entry frozen set. `CanParseValue` delegates to [`FilterValueParser.CanParse`](#filtervalueparser) with the `ParseDateTime`
  method group. `Apply<T>` parses **inside** each temporal arm via a `when` clause over
  the same helper, for example
  `"IS AFTER" when ParseDateTime(value) is { } dt =>
  query.Where(DynamicQueryConfig.Parameterized, $"{property} > @0", dt)`. A failed parse
  yields `null`, the property pattern does not match, and the arm is skipped. The two null operators
  need no value. The `_ =>` arm routes to `ApplyInOrRange`, which dispatches `IN`
  to `ApplyIn` and `BETWEEN` to `ApplyBetween`. `ApplyIn` parses through
  [`FilterValueParser.ParseList`](#filtervalueparser) with `ParseDateTime`, converts the list to
  `List<DateTime?>` when the constructor parameter `nullableColumn` is true, and emits
  `@0.Contains({property})`; `ApplyBetween` requires exactly two bounds
  and emits `{property} >= @0 && {property} <= @1`. `ParseDateTime` (`internal
  static`) is therefore the single parse path for validation, the scalar arms, `IN` and `BETWEEN`.
- **Why it's built this way**: parsing per arm keeps the value-taking and the value-free operators in
  one switch without a pre-parse that would reject `IS EMPTY` for having no parsable value; routing
  every arm through one helper means validation and application cannot disagree on the parse
  styles; `IN` and `BETWEEN` parse a comma-separated list rather than one instant, so they are handled
  in a helper outside the main switch (the inline comment records this).
- **Where it's used**: registered against `typeof(DateTime)` and `typeof(DateTime?)` in
  [`QueryFilterService`](#queryfilterservice), as two instances: `nullableColumn` is false for the
  first and true for the second.
  Behavior is pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Filtering/DateTimeFilterStrategyTests.cs`,
  and `IN` on a nullable column by `NullableInFilterTranslationTests`, which runs the filter on a real
  SQLite database
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Conversions/NullableInFilterTranslationTests.cs`).
- **Caveats / not-in-source**: a bare value is read as UTC, not as the caller's local time, so a
  client filtering on a local wall-clock time must send an explicit offset. Whether a given column
  actually holds UTC values depends on how the entity was written, which is not visible from this
  class.

---

### EnumFilterStrategy<TEnum>
> MMCA.Common.Application · `MMCA.Common.Application.Services.Filtering` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/EnumFilterStrategy.cs` · Level 1 · class (internal, sealed, generic)

- **What it is**: the [`IFilterStrategy`](#ifilterstrategy) for an enumeration column, its nullable
  twin, and an enumeration at the leaf of a dotted path. The client sends the member *name* in any
  casing (`filters[Status].value=closed`), and the query compares the column with the typed value.
- **Depends on**: [`IFilterStrategy`](#ifilterstrategy), [`FilterValueParser`](#filtervalueparser),
  [`DynamicQueryConfig`](#dynamicqueryconfig); `System.Collections.Frozen`,
  `System.Linq.Dynamic.Core`.
- **Concept introduced, filtering an enumeration by name but comparing it by value.** The predicate
  never calls `ToString()` on the column and never casts it to a string. It compares the column with
  a `TEnum` value, so EF Core translates it (as a literal, not a query parameter) whether the column is stored as the provider's integer
  or as text through a value conversion. On the wire only names are accepted: a numeric string is
  refused even when it is a defined value, so a client never depends on how the members are numbered.
  `[Rubric §9, API & Contract Design]` (assesses whether the contract is stable and predictable):
  renumbering an enumeration does not change what a saved filter means. `[Rubric §11, Security]`
  (assesses whether malformed input can widen a response): an unknown name is a
  `Filter.Value.Invalid` error, never an ignored filter.
- **Walkthrough**
  - Constructor parameter `nullableColumn`: whether the column is `TEnum?`. Only `ApplyIn` reads it.
  - `Members`: a static `FrozenDictionary<string, TEnum>` built once per enumeration from
    `Enum.GetNames`, with `StringComparer.OrdinalIgnoreCase`. When two names differ only in casing,
    the first one wins.
  - `SupportedOperators`: `EQUALS`, `NOT EQUALS`, `IS`, `IS NOT`, `IN`, `IS EMPTY` and
    `IS NOT EMPTY`. `IS` and `IS NOT` are synonyms of `EQUALS` and `NOT EQUALS`, because a grid's
    enumeration column sends them. There are no ordering operators.
  - `CanParseValue`: delegates to [`FilterValueParser.CanParse`](#filtervalueparser) with
    `ParseName`, so every name in an `IN` list must be a declared member.
  - `Apply<T>`: the equality arms look the name up inside a `when` guard and bind the member as `@0`;
    the two presence checks are value-free; `IN` routes to `ApplyIn`; anything else returns the query
    unchanged.
  - `ApplyIn`: parses the names with `FilterValueParser.ParseList` and emits
    `@0.Contains({property})`. For a nullable column it first converts the list to `List<TEnum?>`,
    because `Contains` needs the list's element type to be the column's own type.
  - `TryParseName` and `ParseName`: trim the value and look it up in `Members`.
- **Why it's built this way**: one closed strategy is needed per enumeration, and the framework cannot
  know a consumer's enumerations in advance. A non-generic companion class with the same name, in the
  same file, solves that: `EnumFilterStrategy.TryCreate` unwraps `Nullable<>`, returns `false` when
  the type is not an enumeration, and otherwise closes the generic with `MakeGenericType` and
  `Activator.CreateInstance`. No per-enumeration registration exists or is needed.
- **Where it's used**: created on demand by `ResolveStrategy` in
  [`QueryFilterService`](#queryfilterservice), after the built-in table and the strongly typed
  identifier check, and kept in `ModelTypeStrategies`. Behavior is pinned through that service by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Filtering/Enumerations/QueryFilterServiceEnumerationTests.cs`.
  `MMCA.Common/Tests/Shared/Persistence/EnumerationFilterTestsBase.cs` runs the same kind of filter on
  a real SQL Server and a real PostgreSQL, on integer and text columns.
- **Caveats / not-in-source**: `[Flags]` combinations are out of scope. A value names exactly one
  declared member and matches by plain equality, never bit by bit.

---

### GuidFilterStrategy
> MMCA.Common.Application · `MMCA.Common.Application.Services.Filtering` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/GuidFilterStrategy.cs` · Level 1 · class (internal, sealed)

- **What it is**: the [`IFilterStrategy`](#ifilterstrategy) for `Guid` and `Guid?`, supporting
  equality, set membership (`IN`), and the two null checks.
- **Depends on**: [`IFilterStrategy`](#ifilterstrategy), [`FilterValueParser`](#filtervalueparser),
  [`DynamicQueryConfig`](#dynamicqueryconfig); `System.Collections.Frozen`,
  `System.Linq.Dynamic.Core`.
- **Walkthrough**: `SupportedOperators` is `{ EQUALS, NOT EQUALS, IN, IS EMPTY, IS NOT
  EMPTY }`. `CanParseValue` delegates to
  [`FilterValueParser.CanParse`](#filtervalueparser) with `ParseGuid`. `Apply<T>` parses
  the two single-value equality arms with a `Guid.TryParse` `when` guard, handles the
  value-free null checks, and routes `IN` last because a comma-separated list
  would never parse as one GUID (the inline comment records this). `ApplyIn`
  parses through [`FilterValueParser.ParseList`](#filtervalueparser) with the `ParseGuid` method
  group, converts the list to `List<Guid?>` when the constructor parameter `nullableColumn` is true, and
  emits the receiver-inverted `@0.Contains({property})`. `ParseGuid` is the `TryParse` wrapper that
  validation and `ApplyIn` share.
- **Why it's built this way**: GUIDs have no meaningful ordering, so no comparison or range operators
  are provided; equality, membership, and presence are the full useful set for an opaque identifier.
- **Where it's used**: registered against `typeof(Guid)` and `typeof(Guid?)` in
  [`QueryFilterService`](#queryfilterservice), one instance each, with `nullableColumn` true only for
  the second. It is the strategy that
  serves by-id filtering wherever an entity's identifier alias resolves to `Guid`, and it is what the
  class doc comment on [`QueryFilterService`](#queryfilterservice) points at when it says
  `"Category.Id"` filters as a Guid rather than as a string.
- **Caveats / not-in-source**: no ordering operators and no `BETWEEN`, since a GUID range is
  meaningless.

---

### NumericFilterStrategy<TNumber>
> MMCA.Common.Application · `MMCA.Common.Application.Services.Filtering` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/NumericFilterStrategy.cs` · Level 1 · class (internal, sealed, generic)

- **What it is**: the one [`IFilterStrategy`](#ifilterstrategy) for every numeric column: `int`,
  `long` and `decimal`, each with its nullable twin (class summary).
  With ten operators it shares the widest surface in the family with the date strategy: equality, the four ordering comparisons,
  set membership (`IN`), an inclusive `BETWEEN`, and the two null checks.
- **Depends on**: [`IFilterStrategy`](#ifilterstrategy), [`FilterValueParser`](#filtervalueparser),
  [`DynamicQueryConfig`](#dynamicqueryconfig); `System.Numerics` (`INumber<TSelf>`),
  `System.Globalization`, `System.Collections.Frozen`, `System.Linq.Dynamic.Core`.
- **Concept introduced, one generic strategy over generic math.** The constraint
  `where TNumber : struct, INumber<TNumber>` lets a single class parse and compare any of
  the three numeric types through the static abstract members .NET's generic math interfaces carry,
  so the operator switch exists once rather than once per numeric type; the summary states the
  payoff directly: "a new operator is written once". `[Rubric §15, Best Practices & Code
  Quality]` (assesses duplication and maintainability): three structurally identical classes
  collapse into one, and the three numeric types cannot drift apart in what they accept.
- **Walkthrough**
  - Constructor parameter `nullableColumn`: whether the column is `TNumber?`. Only `ApplyIn` reads it.
  - `SupportedOperators`: the ten operators, frozen with `StringComparer.Ordinal`.
  - `CanParseValue`: delegates to [`FilterValueParser.CanParse`](#filtervalueparser) with
    the private `Parse` helper.
  - `Apply<T>`: the six single-value comparison arms each parse through the
    private `TryParse` helper inside a `when` guard and bind the value as `@0`; the two value-free
    null checks follow; the `_ =>` arm (with a comment explaining that
    `IN` and `BETWEEN` parse a list rather than a scalar) routes to `ApplyInOrRange`,
    whose own `_ => query` default is the no-op for an unknown operator.
  - `TryParse`: `TNumber.TryParse(value, CultureInfo.InvariantCulture, out result)`, the
    `IParsable<TSelf>` overload. The class remarks record why no explicit `NumberStyles`
    is passed: each type keeps its own default style (`NumberStyles.Integer` for `int` and `long`,
    `NumberStyles.Number` for `decimal`), and the invariant culture fixes `.` as the decimal
    separator, so the filter DSL means the same thing under every request culture.
  - `ApplyIn` parses through [`FilterValueParser.ParseList`](#filtervalueparser)
    and emits the receiver-inverted `@0.Contains({property})`, short-circuiting an empty list
    to the unfiltered query. For a nullable column it first converts the list to `List<TNumber?>`,
    because `Contains` needs the list's element type to be the column's own type.
  - `ApplyBetween` requires exactly two bounds (`bounds.Count == 2`) and emits
    `{property} >= @0 && {property} <= @1`, inclusive on both ends.
  - `Parse`: the `TNumber?` wrapper `ParseList` and `CanParse` take.
- **Why it's built this way**: `int` is the default identifier alias across most modules and
  `decimal` (not `double`) is the money and quantity type, so these columns carry most by-id,
  by-parent-id and range filtering; giving all three the identical comparison/`IN`/`BETWEEN` surface
  means a client never has to know the underlying width or precision.
- **Where it's used**: closed per type in the built-in table of
  [`QueryFilterService`](#queryfilterservice): `NumericFilterStrategy<int>` for `int` and `int?`,
  `NumericFilterStrategy<long>` for `long` and `long?`,
  and `NumericFilterStrategy<decimal>` for `decimal` and `decimal?`. Each pair is two instances, with
  `nullableColumn` true only for the nullable type. Reached indirectly by
  [`EntityQueryService`](#entityqueryservicetentity-tentitydto-tidentifiertype)'s synthetic
  `Id EQUALS` filter
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs`)
  whenever the identifier alias is numeric and the by-id fast path did not apply. Behavior is pinned by
  `IntFilterStrategyTests`, `LongFilterStrategyTests` and `DecimalFilterStrategyTests` under
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Filtering/`. All three derive from
  `NumericFilterStrategyTestsBase<T>` in the `Numeric/` sub-folder and reach this class through
  `QueryFilterService.ApplyFilters`. `NullableInFilterTranslationTests` runs `IN` on nullable `int`,
  `long` and `decimal` columns of a real SQLite database
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Conversions/NullableInFilterTranslationTests.cs`).
- **Caveats / not-in-source**: the nullable registrations use the same closed type
  (`NumericFilterStrategy<int>` serves `int?`), so the comparison and `BETWEEN` operators bind the
  non-nullable `TNumber` even when the column is nullable, which Dynamic LINQ accepts. Only `IN` needs
  the nullable list.

---

### StringFilterStrategy
> MMCA.Common.Application · `MMCA.Common.Application.Services.Filtering` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/StringFilterStrategy.cs` · Level 1 · class (internal, sealed)

- **What it is**: the [`IFilterStrategy`](#ifilterstrategy) for `string` properties, flat or at the
  leaf of a dotted path. Its nine operators are the widest surface after the two ten-operator strategies
  (numeric and date), and it is the only one of the five with text predicates (contains, starts with, ends with) beside equality.
- **Depends on**: [`IFilterStrategy`](#ifilterstrategy), [`FilterValueParser`](#filtervalueparser),
  [`DynamicQueryConfig`](#dynamicqueryconfig); `System.Collections.Frozen`,
  `System.Linq.Dynamic.Core`.
- **Concept introduced, method-call expressions in LINQ Dynamic.** Where the value strategies emit
  operator comparisons, the text operators emit *method calls* on the property:
  `{property}.Contains(@0)`, `!{property}.Contains(@0)`, `{property}.StartsWith(@0)`,
  `{property}.EndsWith(@0)`, and length tests for the presence checks:
  `({property} == null || {property}.Length == 0)` and
  `({property} != null && {property}.Length > 0)`. LINQ Dynamic parses the
  string into an expression tree, and EF Core then translates those calls (on SQL Server into `LIKE`
  predicates), so the match still runs in the database. `[Rubric §12, Performance & Scalability]`: `CONTAINS`
  translates to a leading-wildcard `LIKE`, which cannot use a normal B-tree index, that is a known
  cost of the convenience, not a defect of this class.
- **Concept introduced, why "empty" is a length test, not `string.IsNullOrEmpty`.** The comment above
  `ApplyPresenceOrSet` records the reason: for SQL Server, EF Core translates `string.IsNullOrEmpty` to
  `LIKE N''`, and under a non-supplementary-character collation (`SQL_Latin1_General_CP1_CI_AS`) an
  emoji-only value carries no sort weight, so it compares equal to `N''` and would wrongly match
  `IS EMPTY`. `LEN` counts code units instead, so the `.Length` form is correct for such a value, and
  `SQLServerPersistenceTests` pins that on a real SQL Server.
- **Walkthrough**: `SupportedOperators` is the nine-entry frozen set. `CanParseValue` is overridden, but narrowly: it returns `true` for every operator except `IN`, and for
  `IN` it requires [`FilterValueParser.ParseStringList`](#filtervalueparser) to yield at least one
  item. The remarks record why only `IN` has a value shape to reject: an `IN` list with no
  usable item would otherwise fail open and return the unfiltered set, where every value-typed
  strategy refuses the same input; every other string operator accepts any value, including the
  empty string for `EQUALS`. Unlike the value-typed strategies it does not delegate to
  `FilterValueParser.CanParse`, because a string has no scalar parse to fail. `Apply<T>`
  handles the six value-taking text operators, then delegates the rest to `ApplyPresenceOrSet`; the inline comment records why, the split keeps each method under the
  cyclomatic-complexity ceiling the analyzers enforce as errors. `ApplyPresenceOrSet` covers
  `IS EMPTY`, `IS NOT EMPTY`, and routes `IN` to `ApplyIn`, which uses
  [`FilterValueParser.ParseStringList`](#filtervalueparser) and emits the same
  `@0.Contains({property})` receiver-inverted form as the other `IN` strategies.
- **Why it's built this way**: the class doc comment scopes the nested-path case to a leaf
  that is itself a string: the strategy is "also used for a nested property path (e.g.
  `Category.Name`) whose leaf is a string", because `QueryFilterService` walks the path and picks the
  strategy by the leaf's type.
  [`QueryFilterService.ResolveFilterValueType`](#queryfilterservice)
  walks a dotted path to its leaf and returns the leaf's own type,
  and `ResolveStrategy` hands back this strategy only when that
  resolved type is `typeof(string)`. A path whose leaf cannot be walked does not fall back here at
  all: it fails closed (`ResolveFilterValueType` returns `null`, and its two callers reject or skip the
  filter). So a property-map entry that points at `"Category.Id"`, a Guid key, gets
  [`GuidFilterStrategy`](#guidfilterstrategy)'s operator set, and one that points at
  `"Category.Nonexistent"` gets a 400 rather than this strategy's operator set. A client cannot send
  such a path itself: a contract refuses any dotted key the map did not author.
- **Where it's used**: registered against `typeof(string)` in
  [`QueryFilterService`](#queryfilterservice), and held a second time as
  the dedicated `StringStrategy` field that `ResolveStrategy` returns for
  any resolved value type equal to `typeof(string)`. Behavior is
  pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Filtering/StringFilterStrategyTests.cs`.
- **Caveats / not-in-source**: nothing in this class escapes `LIKE` wildcards, because EF Core does it:
  on SQL Server a `%`, `_` or `[` inside a `CONTAINS` or `STARTS WITH` value is sent escaped, with an
  `ESCAPE` clause, so it matches itself and not any text. `SqlServerQueryShapeTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Specifications/SqlServerQueryShapeTests.cs`)
  pins this.

---

### StronglyTypedIdFilterStrategy<TSelf, TValue>
> MMCA.Common.Application · `MMCA.Common.Application.Services.Filtering` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/StronglyTypedIdFilterStrategy.cs` · Level 3 · class (internal, sealed)

- **What it is**: the [`IFilterStrategy`](#ifilterstrategy) for a column typed as a strongly typed
  identifier (ADR-115) instead of its wrapped primitive: the client still sends the primitive
  (`filters[Id].value=42`), the strategy parses it into the wrapper, and the query compares wrapper to
  wrapper so EF Core's value converter turns both sides into the same primitive column.
- **Depends on**: [`IFilterStrategy`](#ifilterstrategy), [`FilterValueParser`](#filtervalueparser),
  [`DynamicQueryConfig`](#dynamicqueryconfig); `MMCA.Common.Shared.Identifiers`
  (`IStronglyTypedId<TSelf, TValue>`, `StronglyTypedId`), `System.Collections.Frozen`,
  `System.Globalization`, `System.Linq.Dynamic.Core`.
- **Concept introduced, an equality-only operator surface because a record struct has no `<`.** The
  class doc comment states the constraint: only `EQUALS`, `NOT EQUALS`, `IN`, `IS EMPTY`,
  and `IS NOT EMPTY` are supported, because a `record struct` declares `==`/`!=` and nothing else, so
  there is no `>` to build a range predicate from and an ordering comparison on an opaque identifier
  is not something a caller should be asking for. An unsupported operator is refused by
  [`QueryFilterService.ValidateFilters`](#queryfilterservice) as a 400 rather than silently widening
  the result set, the same fail-closed posture the built-in strategies share.
- **Walkthrough**
  - `SupportedOperators` is the five-entry frozen set, matching the class doc's list.
  - `CanParseValue` delegates to [`FilterValueParser.CanParse`](#filtervalueparser) with
    `ParseIdentifier`.
  - `Apply<T>` mirrors [`GuidFilterStrategy`](#guidfilterstrategy)'s shape: `EQUALS` and
    `NOT EQUALS` parse inside a `when` guard through the private `TryParse`, the two null
    checks are value-free, and `IN` routes to `ApplyIn`.
  - `TryParse` wraps `StronglyTypedId.TryParse<TSelf, TValue>` with
    `CultureInfo.InvariantCulture`.
  - `ApplyIn` parses through [`FilterValueParser.ParseList`](#filtervalueparser) with
    `ParseIdentifier`, converts the list to `List<TSelf?>` when the constructor parameter
    `nullableColumn` is true, and emits the receiver-inverted `@0.Contains({property})`, the
    same form the other `IN` strategies use.
  - `ParseIdentifier` is the private wrapper both `CanParseValue` and `ApplyIn` pass to
    `FilterValueParser`.
- **Why it's built this way**: the strategy is closed over a specific `(TSelf, TValue)` pair only at
  runtime, by the non-generic partner class also named `StronglyTypedIdFilterStrategy`: `TryCreate` calls
  `StronglyTypedId.TryDescribe` to recognize the property type, nullable or not, then closes the generic
  with `MakeGenericType(identifierType, valueType)` and builds it through `Activator.CreateInstance`,
  passing `Nullable.GetUnderlyingType(propertyType) is not null` as `nullableColumn`.
  [`QueryFilterService.ResolveStrategy`](#queryfilterservice) calls
  `TryCreate` only after the string check and the `BuiltInStrategies` lookup both miss, from the factory
  it passes to `ModelTypeStrategies.GetOrAdd`, so a strategy is built once per property type (an
  identifier and its nullable form each get their own) and every later filter on that type reuses it. That runtime fallback is what lets a consumer adopt
  `services.AddStronglyTypedIds(...)` with no per-identifier registration.
- **Where it's used**: created on demand inside
  [`QueryFilterService.ResolveStrategy`](#queryfilterservice)
  whenever a filter's resolved value type is a strongly typed identifier, which has no built-in
  strategy. Behavior is pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Filtering/StronglyTypedIdFilterStrategyTests.cs`,
  and `IN` on a nullable identifier column by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Conversions/NullableInFilterTranslationTests.cs`.
- **Caveats / not-in-source**: `internal`, so it is reached only through
  [`QueryFilterService`](#queryfilterservice)'s reflection fallback, never registered explicitly by a
  consumer; no ordering or `BETWEEN` operators, the same rationale
  [`GuidFilterStrategy`](#guidfilterstrategy) gives for an opaque identifier having no meaningful
  range.

---

### EmailFilterStrategy
> MMCA.Common.Application · `MMCA.Common.Application.Services.Filtering.ValueObjects` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/ValueObjects/EmailFilterStrategy.cs` · Level 5 · class (internal, sealed)

- **What it is**: the [`IFilterStrategy`](#ifilterstrategy) for the `Email` value object (`MMCA.Common.Shared.ValueObjects.Contact`), so a grid's Email column filters on an entity that stores the value object rather than a string. It is registered against `typeof(Email)` in [`QueryFilterService`](#queryfilterservice). The doc comment lists the eight operators.
- **Depends on**: [`IFilterStrategy`](#ifilterstrategy), [`Needle`](#needle), [`Email`](group-02-domain-building-blocks.md#email); `System.Linq.Expressions`, `System.Reflection`, `System.Collections.Frozen`.
- **Concept introduced, two translations of "the address text", chosen by query provider.** The value object is mapped with a value converter onto one string column, and EF Core cannot translate member access into a converted value, so `e.Email.Value.Contains(x)` fails at query time. Against a database the predicate reads the column through `(string)(object)e.Email`: EF Core strips the two casts and compares the stored string. LINQ to Objects cannot do that cast, so an in-memory query (`query.Provider is EnumerableQuery`) reads `Email.Value` behind a null guard instead. The choice is made on the provider, never on configuration. Unlike its siblings it builds an `Expression` tree by hand rather than a LINQ Dynamic string.
- **Walkthrough**: `SupportedOperators` is the eight-entry frozen set (the string set without `IN`). `Apply<T>` returns the query unchanged for an unsupported operator or a path that does not resolve to an `Email`, then switches on the operator: `NOT CONTAINS` and `NOT EQUALS` wrap the positive comparison in `Expression.Not`, and `IS NOT EMPTY` negates `BuildIsEmpty`. `BuildMemberAccess` walks a dotted path case-insensitively and returns `null` unless the leaf type is `Email`. `BuildIsEmpty` is `IsNullOrEmpty(address)` against a database and adds a null-`Email` check in memory. `BuildComparison` folds the value with `ToStoredCase(value.Trim())`, wraps it in a [`Needle`](#needle), and emits `Contains`, `StartsWith`, `EndsWith` or equality. `ToStoredCase` lowers each character with `char.ToLowerInvariant`, the form `Email.Create` stores, so a match is case-insensitive on every database collation.
- **Why it's built this way**: a value-object column cannot go through the LINQ Dynamic string path the other strategies share, and a hand-built tree lets the strategy pick the translatable shape per provider while still parameterizing the needle (`[Rubric §11, Security]`). Folding to the stored case makes the match independent of the database collation.
- **Where it's used**: registered in the `BuiltInStrategies` table of [`QueryFilterService`](#queryfilterservice). Behavior is pinned by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Conversions/EmailFilterTranslationTests.cs` (database translation: run on SQLite, rendered for SQL Server) and by `QueryFilterServiceGridOperatorTests` (`CONTAINS` and `EQUALS` in memory). [ADR-034](https://ivanball.github.io/docs/adr/034-generic-entity-query-layer.html) records it.
- **Caveats / not-in-source**: it does not override `CanParseValue`, since every raw string is a valid needle. It does not support `IN`. Like the string strategy, `CONTAINS` becomes a leading-wildcard `LIKE` on SQL Server.

---

### QueryFilterService
> MMCA.Common.Application · `MMCA.Common.Application.Services.Filtering` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/QueryFilterService.cs` · Level 6 · class (public, static)

- **What it is**: the static strategy table plus dispatcher that applies and validates dynamic
  filters. It owns the fixed `Type -> IFilterStrategy` table, a memo of strategies built for
  strongly typed identifier and enumeration columns, a `PropertyInfo` cache and the per-request filter cap, and it
  is the single point where a parsed URL filter meets an `IQueryable`.
- **Depends on**: [`IFilterStrategy`](#ifilterstrategy) and the six built-in strategy classes
  ([`BoolFilterStrategy`](#boolfilterstrategy), [`DateTimeFilterStrategy`](#datetimefilterstrategy),
  [`GuidFilterStrategy`](#guidfilterstrategy),
  [`NumericFilterStrategy<TNumber>`](#numericfilterstrategytnumber),
  [`StringFilterStrategy`](#stringfilterstrategy),
  [`EmailFilterStrategy`](#emailfilterstrategy)), the nested
  [`TypeAndNameIgnoreCaseComparer`](#typeandnameignorecasecomparer),
  [`StronglyTypedIdFilterStrategy<TSelf, TValue>`](#stronglytypedidfilterstrategytself-tvalue) and
  [`EnumFilterStrategy<TEnum>`](#enumfilterstrategytenum) (both built on demand),
  `QueryFilterKeys` (`MMCA.Common.Shared.Http`),
  [`QueryFieldContract`](group-03-querying-specifications.md#queryfieldcontract),
  [`Result`](group-01-result-error-handling.md#result),
  [`Error`](group-01-result-error-handling.md#error); `System.Reflection`,
  `System.Collections.Concurrent`, `System.Collections.Frozen`.
- **Concept introduced, a fixed strategy table plus a validate-before-execute boundary.** `[Rubric
  §2, Design Patterns]` (Strategy): `BuiltInStrategies` is a
  `FrozenDictionary` built once at type initialization with fourteen entries, one per supported CLR
  type including each nullable variant (string, bool/bool?, int/int?, long/long?,
  DateTime/DateTime?, decimal/decimal?, Guid/Guid?) plus the `Email` value object ([`EmailFilterStrategy`](#emailfilterstrategy)); the three numeric pairs share the generic
  [`NumericFilterStrategy<TNumber>`](#numericfilterstrategytnumber), closed per type. There is no public registration method: the
  class doc comment states that the built-in table is fixed, and the only types resolved
  beyond it are strongly typed identifier columns (ADR-115) and enumeration columns, whose strategies
  are built on first use into the separate `ModelTypeStrategies` `ConcurrentDictionary`, keyed by the
  model's CLR types and never by client input. `[Rubric §9, API & Contract Design]` (assesses validation at
  the right boundary): `ValidateFilters` runs the count, property, path, type, operator, and value
  checks *before* the query is built, so a bad filter becomes a precise validation failure rather
  than a LINQ Dynamic parse exception at execution time or, worse, a silently widened result set.
- **Concept introduced, a per-request filter cap that refuses rather than truncates.** `MaxFilters`
  (a `public const int` of 50) bounds how many filters one request may carry. Its doc
  comment gives the two reasons: an unknown name is resolved by reflection rather than
  memoized (see `PropertyCache` below), so the cap bounds the reflection work a caller can demand,
  and a request over the cap is refused with `Filter.TooMany` before any key is
  resolved, because dropping the surplus would silently widen the result set past what the caller
  asked for. `[Rubric §11, Security]` and `[Rubric §12, Performance & Scalability]`.
  [`QueryFilterModelBinder`](group-12-api-hosting-mapping.md#queryfiltermodelbinder) re-exports the
  same constant (`MMCA.Common/Source/Presentation/MMCA.Common.API/ModelBinders/QueryFilterModelBinder.cs`)
  and keeps every complete entry, leaving the refusal to this class.
- **Concept introduced, resolving a nested filter path to its leaf, and failing closed when it will
  not resolve.** The class doc comment states the rule: a dotted path such as
  `"Category.Name"` is walked segment by segment, the **leaf's** type picks the strategy (so
  `"Category.Id"` filters as a Guid rather than as a string), and a path whose leaf cannot be reached
  is rejected by `ValidateFilters` as an unknown property. That second half is the fail-closed
  posture: `ResolveFilterValueType` returning `null` is treated as "the entity does not have this
  property", not as "guess at the string strategy". `[Rubric §11, Security]` (assesses whether
  malformed input can widen a response): guessing would let a filter the query cannot express
  disappear, returning an unfiltered 200. `[Rubric §9, API & Contract Design]`: the alternative
  failure, letting Dynamic LINQ blow up at query-build time, turns a bad request into a 500.
- **Concept introduced, gating an unmapped filter key against the response contract rather than the
  entity (SEC-Common-25, SEC-ADC-09, SEC-Store-13).** Each public entry point has exactly one
  overload, and it takes a [`QueryFieldContract`](group-03-querying-specifications.md#queryfieldcontract)`?`
  (`ApplyFilters`; `ValidateFilters`). Passing `null` is an explicit opt-out
  to entity-wide reflection, correct only for a caller whose filter keys are all server-authored, and
  the parameter doc records that there is deliberately no overload omitting
  the argument, so the choice is always visible at the call. Every key is routed through
  `IsAdmissibleKey` before it reaches reflection: a
  server-mapped key is trusted for *what* it names but is still capped at
  `QueryFieldContract.IsWithinNavigationDepth`, since every extra dotted segment past
  `MaxNavigationDepth` is another LEFT JOIN, the join-explosion load a self-referencing navigation
  repeated hundreds of times produces; a key the map did **not** author is client input and must both
  pass that depth check and be declared filterable by `fieldContract.AllowsClientKey`, so a
  caller can neither walk the object graph nor address a column no DTO exposes. `ApplyFilters` drops a
  key that fails the gate; `ValidateFilters`, through `ValidateSingleFilter`,
  turns it into the same `Filter.Property.NotFound` error an unknown property gets, so the two paths
  agree on what a caller may reach. `[Rubric §11, Security]`: without this gate an
  unmapped key could address any public entity property, including one the response DTO never carries.
- **Concept introduced, case-insensitive key resolution with a canonical member name.** A filter key
  resolves against the entity case-insensitively: `LookupProperty` passes `BindingFlags.IgnoreCase`
  (the comment naming the sort column, the field contract and the filter dictionary as
  the precedents). Resolving loosely is only half of it: the Dynamic LINQ expression must then name a
  member that actually exists, so `ApplyFilters` picks a `memberPath`. A flat client key
  is applied under the property's declared name (`propertyInfo.Name`), so the emitted member access
  never depends on how the client cased it; a server-authored map entry, or any dotted path, is
  applied verbatim. The comment records why the server-authored case must not be substituted: an
  entry may be an expression rather than a member (ADC maps Speaker `"FullName"` to a
  `FirstName + " " + LastName` concatenation because the entity's own `FullName` is unmapped), and
  replacing it with the property name produces a query EF cannot translate.
- **Concept introduced, aliased keys and one operator vocabulary.** Both `ApplyFilters` and
  `ValidateFilters` first reduce each dictionary key through `QueryFilterKeys.PropertyOf(key)`: an aliased key such as `"Name~search"` is a second filter on the same property,
  resolved as the bare key so it ANDs with that key's own filter. The operator then passes through
  `NormalizeOperator` once, ahead of both validation and
  application: it trims, upper-cases (so MudBlazor's lower-case `"contains"` and `"is empty"` match)
  and maps the comparison symbols a grid's number column sends (`=`/`==`, `!=`/`<>`, `>`, `>=`, `<`,
  `<=`) onto their word forms (`EQUALS`, `NOT EQUALS`, `GREATER THAN`, `GREATER THAN OR EQUAL`,
  `LESS THAN`, `LESS THAN OR EQUAL`), so every strategy accepts both spellings with identical
  meaning and no client translates (the doc comment names the numeric strategy's three
  types, `int`, `long` and `decimal`, as the beneficiaries).
- **Walkthrough**
  - `PropertyCache`: `ConcurrentDictionary<(Type EntityType, string PropertyName),
    PropertyInfo>` constructed with
    [`TypeAndNameIgnoreCaseComparer`](#typeandnameignorecasecomparer)`.Instance`, so a reflected
    lookup is paid once per entity/property pair. Read the doc comment and
    `LookupProperty<TEntity>` together: **only successful lookups are memoized**
    (`if (resolved is not null && PropertyCache.Count < MaxPropertyCacheEntries)`).
    Caching misses too would let any caller grow a process-lifetime static dictionary without bound
    simply by filtering on names that do not exist, and because the request still gets a clean 400
    the growth would be invisible in error metrics. A miss costs one reflection lookup, bounded per
    request by this class's own `MaxFilters` (cited as the bound in the `ResolvePropertyInfo`
    doc comment). This is an unbounded-memory-growth defense, `[Rubric §11, Security]`
    and `[Rubric §12, Performance & Scalability]`. A hit is stored under the property's canonical
    name (`TryAdd((typeof(TEntity), resolved.Name), resolved)`) and the comparer folds case,
    so every client casing of one property lands on one entry (the SEC-Store-14 fix). `MaxPropertyCacheEntries` (512) bounds what remains: past the cap a hit is
    resolved by reflection per request rather than admitted, and the `Count` check, which
    takes every bucket lock, runs only on a cache miss.
  - `BuiltInStrategies` and `ModelTypeStrategies`: the frozen built-in table and the on-demand memo
    for identifier and enumeration types described above, kept as two dictionaries so the
    client-independent built-ins are immutable after type initialization while only entries for
    types the model declares are ever added at run time.
  - `StringStrategy`: a dedicated [`StringFilterStrategy`](#stringfilterstrategy) instance
    held apart from the table, returned by `ResolveStrategy` whenever the resolved value type is
    `typeof(string)` (its doc comment names both cases: a flat string property, or a
    nested path whose leaf is one).
  - `ApplyFilters<TEntity>`: for each `(key, (op, value))` it reduces the key to its
    bare property and translates the DTO name through
    `dtoToEntityPropertyMap`, gates the resolved key through `IsAdmissibleKey`, resolves the `PropertyInfo` through `ResolvePropertyInfo` and **silently
    skips** an unresolvable property, then resolves the *value* type through
    `ResolveFilterValueType` and skips again when the path leaf cannot be reached. The
    comment above that second skip is explicit about the reasoning: `ValidateFilters`
    rejects all of these cases, so reaching here means the caller never validated, and applying a
    filter the query cannot express is worse than dropping it. Only then does it normalize the
    operator once (via `NormalizeOperator`, the caller-side half of the [`IFilterStrategy`](#ifilterstrategy)
    contract), choose the `memberPath`, resolve the strategy from the value type, and apply it under that member path when one exists. It does not enforce
    `MaxFilters`: the cap is a validation-time refusal.
  - `ValidateFilters<TEntity>`: returns success for a null/empty filter map, refuses a map over `MaxFilters` as a whole with a single `Filter.TooMany` error
    before resolving any key, otherwise runs `ValidateSingleFilter` per entry with
    `fieldContract` threaded through and collects **all** errors into one
    [`Result`](group-01-result-error-handling.md#result), so a client sees every problem
    at once rather than one per round trip.
  - `ValidateSingleFilter<TEntity>` is a five-gate ladder, each gate returning early so
    one filter never yields two errors about the same mistake. Gate zero: `IsAdmissibleKey` fails,
    `Filter.Property.NotFound` naming the key as not filterable. Gate one: reflection
    cannot resolve the property at all, the same code, a different message. Gate two: the
    property resolves but the dotted path's leaf does not, again
    `Filter.Property.NotFound` naming the path. Gate three: no strategy resolves for the value type, `Filter.Type.NotSupported`. Gate four: it delegates to
    `ValidateOperatorSupported` for `Filter.Operator.NotSupported` and
    `ValidateValueParseable` for `Filter.Value.Invalid`. Every error carries
    `source: nameof(ValidateFilters)` so the origin is identifiable in a problem-details payload.
  - `ValidateValueParseable` is the guard behind rule 3 of the family preamble: without
    it the strategy would return the query unfiltered, so a malformed value would **widen** the
    response to the full result set instead of narrowing it to no matches. It deliberately stays
    silent when the operator itself is already invalid (a direct
    `SupportedOperators.Contains` test, since every strategy must declare its set), so one bad
    filter does not produce two errors describing the same mistake; otherwise it asks
    `strategy.CanParseValue`, which for an `IN` list means every item must parse (see
    [`FilterValueParser`](#filtervalueparser)).
  - `ResolvePropertyInfo`: probes the DTO-facing name first, then the mapped entity name
    (its root segment for a dotted path). The doc comment records why both
    the apply path and the validate path share it: were the two to fall back in a different order, a
    plain rename entry such as `["Name"] = "Title"` could pass validation and then be **silently
    dropped**, returning an unfiltered result set with a 200.
  - `ResolveFilterValueType<TEntity>`: for a flat property this is the property's own
    type; for a dotted path it walks each segment to the **leaf's** type,
    starting from the path's own root rather than from the already-resolved property (because for a nested path the DTO-facing name and the path root need not agree). The walk stops
    the moment a segment is not a public instance property of the preceding segment's type, and the remarks spell out that the `null` result is a *fail-closed*
    signal, not a fallback: validation rejects it as an unknown property and application skips it.
  - `ResolveStrategy`: `typeof(string)` maps to `StringStrategy`, a
    built-in type is a `TryGetValue` hit on `BuiltInStrategies`; anything else goes to
    `ModelTypeStrategies.GetOrAdd`, whose factory tries
    [`StronglyTypedIdFilterStrategy.TryCreate`](#stronglytypedidfilterstrategytself-tvalue) and then
    [`EnumFilterStrategy.TryCreate`](#enumfilterstrategytenum). When neither fits, the answer is
    `null`, which is memoized too and fires gate three of the validation ladder.
- **Why it's built this way**: validating up front converts would-be runtime exceptions and silently
  widened responses into precise validation errors at the API boundary; the property cache amortises
  resolution to first use per process while refusing to memoize client-controlled misses, keying
  every casing of a real property to one entry and capping the total, and the
  filter cap refuses rather than truncates so the reflection bound never costs a silently widened
  result; freezing the built-in table removes process-global mutable state from the request path;
  gating an
  unmapped key against the response contract closes the same class of over-exposure the property
  cache and the nested-path fail-closed rule already close, just at the key-name layer instead of the
  type layer; resolving case-insensitively but emitting the declared name keeps the key matching
  rule consistent with sorting and the field contract without letting client casing reach the
  expression; and resolving a nested path to its leaf type is what lets one operator vocabulary apply
  uniformly to flat and nested properties without the string strategy standing in for everything.
- **Where it's used**: `ValidateFilters` is called from
  [`EntityQueryService`](#entityqueryservicetentity-tentitydto-tidentifiertype), for the list read and
  for the cursor read
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.Keyset.cs`);
  `ApplyFilters` is called inside [`EntityQueryPipeline`](#entityquerypipeline), on the projected path
  and on the shared front half of the two entity paths, before materialization
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryPipeline.cs`). Those calls
  pass the service's `FieldContract`. The repository's keyset read calls both methods again
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.Keyset.cs`)
  with `fieldContract: null`, because the service has by then validated the keys and rewritten them to
  entity paths. The
  filter map itself is produced at the API edge by
  [`QueryFilterModelBinder`](group-12-api-hosting-mapping.md#queryfiltermodelbinder). Its own behavior
  is pinned by six test classes under
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Filtering/` (`QueryFilterServiceTests`,
  `QueryFilterServiceValidateTests`, `QueryFilterServiceGridOperatorTests`,
  `QueryFilterServicePropertyCacheTests`, `StronglyTypedIdFilterStrategyTests`,
  `Enumerations/QueryFilterServiceEnumerationTests`) plus
  `MMCA.Common.Application.Tests/Services/Query/QueryFieldContractSecurityTests.cs` and
  `QueryFilterAliasedKeyTests.cs`, on top of the
  seven per-strategy suites in the same folder. `NullableInFilterTranslationTests` in the
  Infrastructure tests runs `IN` on nullable columns through `ApplyFilters` on a real SQLite database. Downstream, ADC pins its public schedule's Room filter
  through the same two methods
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.Application.Tests/Sessions/SessionRoomFilterTests.cs`),
  so a renamed or retyped `Session.RoomId` fails a test rather than silently dropping the filter.
- **Caveats / not-in-source**: this is a **static class**, not a DI-resolved service, and its
  built-in table is frozen, so a host cannot add a filter type: a custom value object column is not
  filterable unless it is `Email` or a strongly typed identifier (ADR-115), and there is no per-tenant table.
  Each nullable variant is a separate instance. For the numeric, date and Guid strategies the two
  differ in `nullableColumn`, which decides the element type of an `IN` list; the two `bool` instances
  are identical. `ResolveFilterValueType` walks only public
  instance properties (`BindingFlags.Public | BindingFlags.Instance`), so a path through a
  non-public member is unreachable by design. The case-insensitive lookup covers the root segment
  only: the segment walk past it does not pass `BindingFlags.IgnoreCase`, so a dotted path
  needs every segment after the first cased as declared, and because a dotted path is applied
  verbatim its casing reaches the Dynamic LINQ expression unchanged. `MaxFilters` is
  enforced only by `ValidateFilters`; a caller that applies without validating gets no cap.

### BestEffortLog
> MMCA.Common.Application · `MMCA.Common.Application.Services.Resilience` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs` · Level 0 · class (internal, static, partial)

- **What it is**: the source-generated logging companion of [`BestEffort`](#besteffort). One
  `[LoggerMessage]` method that emits the single Warning a swallowed side-effect failure produces.
- **Depends on**: nothing first-party. `Microsoft.Extensions.Logging` (`ILogger`, the
  `[LoggerMessage]` source generator).
- **Concept introduced, source-generated logging.** `[Rubric §13, Observability & Operability]`
  assesses whether diagnostic output is structured and cheap enough to leave on in production.
  `ILogger.LogWarning(ex, "... {Operation} ...", operation)` allocates an argument array and looks up
  the parsed message template on every call; the `[LoggerMessage]` attribute instead makes the compiler emit a
  strongly-typed, allocation-free `DispatchFailed` method with the template pre-parsed and the event
  wired up once. The type has to be `partial` for the generator to add the body, which is exactly why
  it is a separate companion class: the doc comment records that the reason is
  to keep the public [`BestEffort`](#besteffort) helper from having to be `partial` itself.
- **Walkthrough**: one member.
  `[LoggerMessage(Level = LogLevel.Warning, Message = "Best-effort operation '{Operation}' failed and
  was swallowed; the caller's outcome is unaffected")]` over
  `internal static partial void DispatchFailed(ILogger logger, string operation, Exception exception)`. The `Operation` placeholder becomes a structured log property, so an
  operator can group failures by side effect without parsing the message string, and the `Exception`
  parameter is passed to the logger as the exception rather than concatenated into the text.
- **Why it's built this way**: Warning, not Error, is the deliberate level. The caller's real work has
  already succeeded (that is the whole premise of a best-effort dispatch), so an Error would page
  someone for an outcome that is by definition not a failure of the operation.
  [ADR-096](https://ivanball.github.io/docs/adr/096-best-effort-side-effects.html) records the
  helper's contract that this log is half of.
- **Where it's used**: called from the catch-all arm of
  [`BestEffort.ExecuteAsync`](#besteffort) and nowhere else.

---

### BestEffortMetrics
> MMCA.Common.Application · `MMCA.Common.Application.Services.Resilience` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs` · Level 0 · class (internal, static)

- **What it is**: the OpenTelemetry instrument behind [`BestEffort`](#besteffort): a meter, one
  counter, and the one-line helper that increments it with the operation name as a tag.
- **Depends on**: nothing first-party. `System.Diagnostics.Metrics` (`Meter`, `Counter<long>`).
- **Concept introduced, a metric as the durable signal for a swallowed failure.** `[Rubric §13,
  Observability & Operability]` assesses whether a system's failure modes are visible in telemetry
  rather than only in logs. A swallowed exception is the classic invisible failure: nothing 500s,
  nothing retries, and the log line scrolls past. Counting each swallow on a counter turns "the cache
  eviction quietly stopped working three weeks ago" into a chart with a step change in it. The class
  doc explains why it is a meter of its own rather than a counter folded into
  the CQRS meter: best-effort dispatch is not part of the CQRS pipeline (handlers, hosted services and
  consumers all call it), so a separate meter lets an operator drop or keep it independently of the
  RED metrics.
- **Walkthrough**
  - `internal const string MeterName = "MMCA.Common.BestEffort"` and
    `private static readonly Meter Meter = new(MeterName)`: one process-wide
    meter, created once.
  - `internal static readonly Counter<long> DispatchFailed`, the instrument
    `besteffort.dispatch.failed` with unit `{operation}` and a description naming exactly what it
    counts.
  - `internal static void RecordFailure(string operation) => DispatchFailed.Add(1, new
    KeyValuePair<string, object?>("operation", operation))`: one increment,
    one tag. The tag is why the [`BestEffort`](#besteffort) doc insists the operation name be a
    low-cardinality constant: a tag value per request would multiply the time series.
- **Why it's built this way**: a host exports the counter by registering the meter name, and the
  Aspire service defaults do that already: the name is an entry of the `FrameworkMeterNames` list that
  the metrics setup passes to `AddMeter`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`). Note the meter name is
  duplicated there as a string literal rather than referenced, because the Aspire package has no
  reference to Application; the class doc records that duplication as
  deliberate.
- **Where it's used**: only from [`BestEffort.ExecuteAsync`](#besteffort)'s catch arm. The tagging behavior is pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Resilience/BestEffortTests.cs`, which asserts
  the counter records the failure with its `operation` tag.

---

### PropertyAccessor
> MMCA.Common.Application · `MMCA.Common.Application.Services.Query` (private, nested in `QueryFieldService`) · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/QueryFieldService.cs` · Level 0 · record struct (readonly, private)

- **What it is**: a tiny `private readonly record struct` declared inside
  [`QueryFieldService`](#queryfieldservice) that bundles a property's CLR name, its pre-computed
  camelCase JSON name, and a compiled `Func<object, object?>` getter, so a property value can be read
  without per-call reflection.
- **Depends on**: nothing first-party. `System.Reflection`, `System.Linq.Expressions`,
  `System.Text.Json` (`JsonNamingPolicy`) from the BCL.
- **Concept introduced, compile-once expression delegates instead of per-call reflection.**
  `[Rubric §12, Performance & Scalability]` (assesses whether hot paths avoid avoidable per-request
  work): `PropertyInfo.GetValue` goes through the reflection invoker on *every* call, and shaping a
  1,000-row page with 20 properties would pay that cost 20,000 times. The getter is instead built as
  an expression tree and compiled once per property, inside the per-type loop in `GetAccessors`: a parameter of `object`, a cast to the entity type,
  the property access, a box back to `object`, then
  `Expression.Lambda<Func<object, object?>>(...).Compile()`. Caching the result collapses each
  later read to a delegate call. The `readonly record struct` shape is the idiomatic .NET carrier for
  a small immutable tuple of values: no heap allocation per element, structural equality for free.
- **Walkthrough**: the whole type is one positional declaration,
  `private readonly record struct PropertyAccessor(string PropertyName, string CamelCaseName,
  Func<object, object?> GetValue)`.
  - `PropertyName` is the raw CLR name and is what a requested `fields=` entry is matched
    against, case-insensitively, when the accessor array is filtered down to the requested subset in
    `FilterAccessorsByFields` (the `StringComparer.OrdinalIgnoreCase` match).
  - `CamelCaseName` is computed once at construction with `CamelCase.ConvertName(prop.Name)` (`CamelCase` is a static field holding
    `JsonNamingPolicy.CamelCase`) and becomes the `ExpandoObject` key, so the
    shaped payload matches the JSON casing a typed DTO would produce.
  - `GetValue` is the compiled getter, invoked once per property per row, in `ShapeData` and in
    `ShapeCollectionData`.
- **Why it's built this way**: `private` keeps a hot-path implementation detail out of the public
  surface; the struct plus record combination gives an allocation-free value carrier that is cheap to
  store in the cached arrays.
- **Where it's used**: exclusively inside [`QueryFieldService`](#queryfieldservice). Two caches hold
  it: `AccessorCache` (`ConcurrentDictionary<Type, PropertyAccessor[]>`), populated once per
  shaped type (in practice a DTO) by `GetAccessors<TEntity>`, and `ShapedAccessorCache`
  (`ConcurrentDictionary<(Type EntityType, string Fields), PropertyAccessor[]>`), which holds
  the pre-filtered subset for a given `fields=` request. Both are read by `GetShapedAccessors`, which returns the full array when no field list was given and, once
  `ShapedAccessorCache` has reached the `MaxCacheEntries` cap of 512, filters per request
  rather than admitting another client-shaped key.

---

### AmbientScope
> MMCA.Common.Application · `MMCA.Common.Application.Services.Query` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/QueryTagScope.cs` · Level 0 · class (private, sealed, nested)

- **What it is**: the disposable handle [`QueryTagScope.Begin`](#querytagscope) returns: an
  `IDisposable` that restores whatever ambient value was in effect before the scope opened. A genuinely
  nested scope gets its own instance; every outermost scope shares one.
- **Depends on**: `System.IDisposable` only; it is a private nested class of
  [`QueryTagScope`](#querytagscope) and has no dependency outside it.
- **Walkthrough**: a primary constructor captures `previous`, the ambient value
  before this scope opened; `Dispose()` writes it straight back into `QueryTagScope`'s
  `AmbientHandler.Value`, unwinding the nesting.
- **Why it's built this way**: keeping the restore logic in a tiny disposable, rather than a
  `try`/`finally` at each call site, lets [`QueryTagScope.Begin`](#querytagscope) hand back a uniform
  `IDisposable` regardless of whether the scope is nested; the outermost, by far the most common, case
  never allocates one at all (see [`QueryTagScope`](#querytagscope)'s shared `OutermostScope` handle).
- **Where it's used**: constructed in two places, both in `QueryTagScope`: by `Begin` when a scope is
  already open, and once with a `null` previous value for the static `OutermostScope` field.

---

### QueryFieldContract
> MMCA.Common.Application · `MMCA.Common.Application.Services.Query` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/QueryFieldContract.cs` · Level 0 · class (sealed)

- **What it is**: the allow-list of field names a client-supplied sort column or filter key may resolve
  against when the caller has not already remapped it through `DTOToEntityPropertyMap`. It also caps how
  many navigation segments (`"Category.Name"`) a resolved path may carry.
- **Depends on**: `System.Reflection` (building a contract from a DTO's public properties),
  `System.Collections.Frozen` (the `FrozenSet<string>` backing store); consumed by
  [`EntityQueryParameters<TEntity>`](#entityqueryparameterstentity)'s `FieldContract` property and read
  by [`QueryFieldService`](#queryfieldservice), [`QueryFilterService`](#queryfilterservice) and
  [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](#entityqueryservicetentity-tentitydto-tidentifiertype).
- **Concept introduced, closing the sort/filter injection gap.** `[Rubric §11, Security]` assesses
  whether user-controlled input can widen what the server queries. Resolving a
  client-supplied sort column or filter key with no `DTOToEntityPropertyMap` entry directly
  against the entity's own properties (SEC-Common-25, SEC-ADC-09) would let a client sort or filter on
  any entity member, including ones the response never exposes. `QueryFieldContract` closes that gap by
  requiring the key to appear in an explicit set: either the response DTO's own public property names
  (`For<TContract>()`/`For(Type)`, reflected once per type and cached in
  `ContractNames`) or a server-authored list for a DTO that redacts a field per role (`ForNames`).
- **Walkthrough**:
  - `MaxNavigationDepth = 3`, the deepest a navigation path may go, counting its root; the doc
    comment frames each extra segment as another join in the emitted SQL.
  - `For<TContract>()` / `For(Type contractType)`, the reflected contract: public instance
    property names, compared case-insensitively, cached per type in the static `ContractNames`
    dictionary so the reflection cost is paid once.
  - `ForNames(IEnumerable<string> names)`, a contract limited to an explicit list, for a DTO
    field that is declared but redacted per role and so must never be orderable or filterable even
    though it exists on the type.
  - `Names`, the admitted set as a read-only collection, which is what an override filters to build a
    narrower contract with `ForNames`.
  - `Contains(string? name)`, whether a name is in the admitted set.
  - `AllowsClientKey(string? clientKey)`, the stricter check a raw client key must pass: it
    must name a contract field **and** must not itself be a navigation path (no `.` in it), so a client
    can never dot into a related entity that `DTOToEntityPropertyMap` did not explicitly authorize.
  - `IsWithinNavigationDepth(string? entityPath)`, a static check applied to both
    server-authored map entries and client keys: it walks the string counting `.` characters and refuses
    a path once the segment count exceeds `MaxNavigationDepth`, so a pathological map entry cannot emit
    an unbounded join chain either.
- **Why it's built this way**: an allow-list built from the response contract itself needs no separate
  maintenance: the DTO's own shape is the source of truth for what may be sorted or filtered on, and the
  frozen, cached set keeps the check allocation-light on the hot path. The depth ceiling is a second,
  independent defense: even a legitimate map entry cannot buy an unbounded join chain.
  [ADR-034](https://ivanball.github.io/docs/adr/034-generic-entity-query-layer.html) records the
  generic read layer this contract hardens.
- **Where it's used**: constructed by
  [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](#entityqueryservicetentity-tentitydto-tidentifiertype)
  and set on [`EntityQueryParameters<TEntity>.FieldContract`](#entityqueryparameterstentity); consulted
  by `QueryFieldService` (sort and field-name validation, sorting) and `QueryFilterService` (filter
  validation and application) whenever a key is not already covered by `DTOToEntityPropertyMap`, and by
  the service itself for a lookup's `nameProperty`. Two ADC query services narrow it with `ForNames`:
  [`SpeakerEntityQueryService`](group-18-conference-application.md#speakerentityqueryservice) removes the
  redacted `Email` and `LinkedUserId`, and
  [`UserListEntityQueryService`](group-24-identity-module.md#userlistentityqueryservice) removes the
  computed `ActiveSessionCount`. Exercised directly by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Query/QueryFieldContractSecurityTests.cs`.

---

### PageWindow
> MMCA.Common.Application · `MMCA.Common.Application.Services.Query` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/PageWindow.cs` · Level 0 · record struct (readonly)

- **What it is**: the value [`PagingMath.Clamp`](#pagingmath) returns: the page a request resolves to
  once it has been clamped, carrying both the page number and page size actually served and the
  `Skip`/`Take` pair that reads it.
- **Depends on**: nothing first-party; `System.Runtime.InteropServices` for the
  `[StructLayout(LayoutKind.Auto)]` attribute.
- **Concept**: one value for two consumers. `[Rubric §15, Best Practices & Code Quality]` assesses
  whether a subtle rule is computed once rather than re-derived per call site; the remarks state the rule this record enforces: the query takes `Skip` and `Take`, the
  pagination metadata takes `PageNumber` and `PageSize`, and neither re-derives the clamp, so a
  caller reports exactly the page it read.
- **Walkthrough**: four positional members on a `readonly record struct`:
  - `PageNumber`, the one-based page served, never below 1.
  - `PageSize`, the page size served, always within `[1, maxPageSize]`.
  - `Skip`, the rows to skip.
  - `Take`, normally equal to `PageSize`, or 0 for a page beyond the reachable offset range, which
    materializes the empty page that page actually holds. `PageSize` keeps the clamped request in
    that case, so the metadata never advertises a zero page size.
- **Why it's built this way**: a bare `Take` of 0 (the unreachable-offset sentinel) cannot double as
  the reported page size, so the served page number and size travel beside the offset. A hand-written
  handler reads both halves from one `Clamp` call; the generic list read calls `Clamp` twice, once to
  page and once for the metadata, with the same arguments, so the two agree. A `readonly record struct` keeps that return allocation-free.
- **Where it's used**: produced only by [`PagingMath.Clamp`](#pagingmath). Consumed by
  [`EntityQueryPipeline`](#entityquerypipeline)'s `ApplyPaging`, which reads `window.Skip` and
  `window.Take`, by
  [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](#entityqueryservicetentity-tentitydto-tidentifiertype)'s
  `BuildPaginationMetadata`, which reads `window.PageSize` and `window.PageNumber`, and by the
  hand-written paginating callers listed under [`PagingMath`](#pagingmath).

---

### BestEffort
> MMCA.Common.Application · `MMCA.Common.Application.Services.Resilience` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs` · Level 1 · class (public, static)

- **What it is**: the framework's shared helper for a side effect that must never fail its
  caller: a cache eviction after a committed command, a fire-and-forget notification, an eviction
  broadcast onto the bus. It awaits the action and converts any failure other than the caller's own
  cancellation into exactly one Warning log plus one metric increment.
- **Depends on**: [`BestEffortLog`](#besteffortlog) (the Warning),
  [`BestEffortMetrics`](#besteffortmetrics) (the counter); `Microsoft.Extensions.Logging` (`ILogger`).
- **Concept introduced, the deliberate swallow, and why it needs a single home.** `[Rubric §29,
  Resilience & Business Continuity]` assesses whether a failure in a non-essential path can take down
  an essential one: for a post-commit side effect the real work (the command, the transaction) has
  already succeeded by the time it runs, so letting it throw would retry or 500 an operation that was
  correct. `[Rubric §15, Best Practices & Code Quality]` is the other half: a bare
  `catch (Exception) { }` is a code smell precisely because it is usually silent, and the analyzers
  flag it (CA1031, S2221). Routing a swallow through one helper makes it explicit,
  logged, and counted, which is what turns it from a smell into a policy. The catch arm carries a
  scoped `#pragma warning disable CA1031` with its justification, restored right after the catch line,
  and the inline comment says the same: the broad catch is the contract, not an oversight.
  `[Rubric §13, Observability & Operability]` covers the output side, one Warning plus one counter
  increment per failure.
- **Walkthrough**: one method,
  `ExecuteAsync(string operation, ILogger logger, Func<CancellationToken, Task> action,
  CancellationToken cancellationToken = default)`:
  - Guards first: `ArgumentException.ThrowIfNullOrWhiteSpace(operation)` and two
    `ArgumentNullException.ThrowIfNull` calls. A programming error in the call
    itself still throws; only the *action's* failures are swallowed (pinned by
    `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Resilience/BestEffortTests.cs`).
  - `await action(cancellationToken).ConfigureAwait(false)`, the action is
    genuinely awaited, so this is not a fire-and-forget `Task` the runtime might lose.
  - `catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }`, the one exception that is **not** swallowed. The filter is the load-bearing
    detail: it rethrows only when the *caller's own* token is the reason, so a host shutdown or an
    abandoned request unwinds promptly, while an action that cancels itself for an unrelated reason
    falls through to the swallow arm.
  - `catch (Exception ex)` (the catch line itself bracketed by the CA1031
    pragma pair), the terminal arm:
    [`BestEffortMetrics.RecordFailure(operation)`](#besteffortmetrics) then
    [`BestEffortLog.DispatchFailed(logger, operation, ex)`](#besteffortlog). Nothing is rethrown.
- **Why it's built this way**:
  [ADR-096](https://ivanball.github.io/docs/adr/096-best-effort-side-effects.html) records the
  contract this helper implements, and the framework code that keeps its own catch instead, among it
  [`OutputCacheEvictionHandler`](group-12-api-hosting-mapping.md#outputcacheevictionhandler) and
  [`CachingCommandDecorator`](group-05-cqrs-pipeline.md#cachingcommanddecoratortcommand-tresult). The class doc states
  the caller's obligation that follows from the cancellation rule: a side effect that must outlive the
  request should be passed `CancellationToken.None`, not the request token. The framework's own
  output-cache eviction does exactly that, with the reason in the doc comment (the write has
  committed, so a client that disconnected mid-response must not abandon the cleanup):
  `MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionExtensions.cs`,
  with the `CancellationToken.None` argument. Keeping `operation` a low-cardinality constant
  is the other obligation, because it becomes a metric tag.
- **Where it's used**: in the framework, the `TryEvictTagsAsync` extension
  (`OutputCacheEvictionExtensions.cs`) and the post-sign-in password rehash,
  `RehashPasswordIfNeededAsync`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs`). In ADC,
  the Engagement real-time, points and cache-eviction paths, all of which broadcast, award, or evict
  after the aggregate has already been saved. Under `MMCA.ADC/Source/Modules/Engagement/`:
  `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`,
  `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Moderate/ModerateQuestionHandler.cs`,
  `MMCA.ADC.Engagement.Application/SessionQuestions/DomainEventHandlers/SessionQuestionUpvoteChangedHandler.cs`,
  `MMCA.ADC.Engagement.Application/LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs`,
  `MMCA.ADC.Engagement.Application/Points/DomainEventHandlers/SessionQuestionSubmittedPointsHandler.cs`,
  the bookmark eviction drain
  `MMCA.ADC.Engagement.Infrastructure/Caching/BookmarkCacheEvictionProcessor.cs`, and the SignalR
  publish processor `MMCA.ADC.Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs`.
  The Conference module's user integration-event handlers use it too
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Users/IntegrationEventHandlers/UserRegisteredHandler.cs`, `UserDeletedSpeakerErasureHandler.cs`). In Store it covers an
  eviction broadcast (`CustomerErasedHandler`) and three optional cross-service lookups whose failure
  must not fail the command (`BulkSetInventoryHandler`, `CreateInventoryItemHandler`,
  `CheckOutPreflight`). Its own behavior is pinned by
  [`BestEffortTests`](group-29-testing-infrastructure.md#per-project-test-rollup).
- **Caveats / not-in-source**: nothing here retries. A swallowed side effect is gone, not queued, so
  anything that must eventually happen belongs in the outbox
  ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)) rather than here.

---

### PagingMath
> MMCA.Common.Application · `MMCA.Common.Application.Services.Query` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/PagingMath.cs` · Level 1 · class (public, static)

- **What it is**: the one place a page number and page size are turned into the page actually served
  and a `Skip`/`Take` pair. A single static `Clamp` method that floors the page size, floors the page
  number, computes the offset in 64-bit, and refuses to hand back an offset that cannot fit in an `int`.
- **Depends on**: [`PageWindow`](#pagewindow), its return type; otherwise pure BCL arithmetic
  (`Math.Clamp`, `Math.Max`), which is why it can be shared by the pipeline and by hand-written
  handlers alike.
- **Concept introduced, arithmetic overflow as a production bug class.** `[Rubric §12, Performance &
  Scalability]` assesses whether reads are bounded and paginate correctly at the edges of their input
  range; `[Rubric §15, Best Practices & Code Quality]` assesses whether a subtle rule is expressed once rather than
  re-derived per call site. Both apply literally here. The naive expression `(pageNumber - 1) * pageSize`
  is a 32-bit multiply: for page numbers near `int.MaxValue` it overflows and wraps **negative**, and a
  negative `Skip` is not a benign no-op, because SQL Server rejects a negative `OFFSET` outright, so the
  request surfaces as a 500 instead of the empty page that page genuinely holds. The
  rule the doc states: a handler that paginates its own queryable routes through here rather than
  open-coding the multiply.
- **Walkthrough**: one method, `PageWindow Clamp(int pageNumber, int pageSize, int maxPageSize)`:
  - `var take = Math.Clamp(pageSize, 1, Math.Max(maxPageSize, 1));`, the page size
    is clamped into `[1, maxPageSize]`, so a zero or negative size cannot become `Take(0)` or a negative
    `Take`, and the inner `Math.Max` keeps the clamp range valid even if a caller passes a zero ceiling.
  - `var page = Math.Max(pageNumber, 1);`, a zero or negative page number is
    treated as page 1 rather than becoming a negative `Skip`. The comment above both lines explains why neither can be assumed away: these values arrive from callers
    outside the API boundary's `[Range]` attributes.
  - `long skip = (long)take * (page - 1);`, the offset is computed in 64-bit, so the
    multiply itself cannot wrap.
  - The return: a page beyond the reachable offset range yields
    `new PageWindow(page, take, Skip: 0, Take: 0)`, which materializes the empty page that page
    actually holds instead of throwing or erroring, while the page number and size still describe the
    request; otherwise `new PageWindow(page, take, (int)skip, take)`. See [`PageWindow`](#pagewindow)
    for why both halves travel together.
- **Why it's built this way**: a static, dependency-free helper is the cheapest way to share the
  invariant; the framework pipeline, the pagination metadata and the callers listed below
  call the same method, so none of them can reintroduce the overflow. The remarks name one exception:
  `AuditTrailReader.GetForEntityAsync` still computes its own offset. The remarks do not name a second,
  [`GetRemovedEntitiesHandler`](group-05-cqrs-pipeline.md#getremovedentitieshandlertentity-tentitydto-tidentifiertype).
  Both do the multiply in 64-bit, so neither wraps.
- **Where it's used**: [`EntityQueryPipeline`](#entityquerypipeline)'s private `ApplyPaging`
  (passing `MaxUnboundedResultLimit` as the ceiling) and
  [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](#entityqueryservicetentity-tentitydto-tidentifiertype)'s
  `BuildPaginationMetadata`, with the same ceiling; the two framework notification read handlers that paginate a queryable of their own (a join for the inbox, the single push-notification table for the history),
  [`GetMyNotificationsHandler`](group-10-notifications.md#getmynotificationshandler)
  (`.../Notifications/UserNotifications/UseCases/GetInbox/GetMyNotificationsHandler.cs`, ceiling 500) and [`GetNotificationHistoryHandler`](group-10-notifications.md#getnotificationhistoryhandler)
  (`.../Notifications/PushNotifications/UseCases/GetHistory/GetNotificationHistoryHandler.cs`, ceiling 500); the view-as grant listing in both its EF store and its in-memory test double,
  ceiling `ViewAsGrantListRequest.MaxPageSize`, which is 100
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/EFViewAsGrantStore.cs`, `MMCA.Common/Source/Hosting/MMCA.Common.Testing/Support/InMemoryViewAsGrantStore.cs`); two ADC
  handlers that page their own queries, the bookmarks read under BR-11's 500-row cap
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/UserSessionBookmarks/UseCases/GetUserBookmarks/GetUserBookmarksHandler.cs`)
  and the points read with a ceiling of 100
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Points/UseCases/GetMyPoints/GetMyPointsHandler.cs`);
  and Store's `GetStorefrontProductsHandler`, with `EntityQueryPipeline.MaxUnboundedResultLimit` as the
  ceiling.
  Covered directly by `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Query/PagingMathTests.cs`,
  including the far-page case and the largest non-overflowing page, which is the
  `[Rubric §14, Testability]` payoff of extracting the arithmetic into a pure function.

---

### EntityQueryParameters<TEntity>
> MMCA.Common.Application · `MMCA.Common.Application.Services.Query` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryParameters.cs` · Level 1 · record (sealed)

- **What it is**: an immutable parameter object that bundles every input the read pipeline needs into
  one value: specification criteria, dynamic filters, a server-authored default ordering, sort
  column/direction, pagination, the two navigation-include flags, the DTO-to-entity property map, and
  the optional field contract. The `fields=` list is not among them: it trims the response after
  mapping and never reaches the pipeline.
- **Depends on**: `System.Linq.Expressions` (the `Criteria` expression), `System.Collections.Frozen`
  (the default empty `DTOToEntityPropertyMap`), [`OrderExpression`](#orderexpression) (the element of
  `DefaultOrdering`), [`QueryFieldContract`](#queryfieldcontract) (the optional
  `FieldContract`). Consumed by [`IEntityQueryPipeline`](#ientityquerypipeline) and its implementation
  [`EntityQueryPipeline`](#entityquerypipeline).
- **Concept introduced, the parameter object.** `[Rubric §15, Best Practices & Code Quality]` assesses
  whether long, order-sensitive argument lists are replaced by a named, self-documenting shape; the
  query pipeline's `ExecuteAsync` would otherwise take eight-plus positional arguments, so they collapse
  into one `record` with named `init` properties. Being a `sealed record` with all-`init` members means
  no stage can reassign a property once it is built (the primer's `required`/`init` immutability
  convention; `Filters` itself is a mutable `Dictionary`, which no stage writes to), and the same object can
  feed either of the pipeline's two execution methods.
- **Walkthrough**: eleven `init`-only properties, all optional (nullable or defaulted):
  - `Expression<Func<TEntity, bool>>? Criteria`, a specification
    predicate (e.g. an authorization filter) applied server-side before materialization. The framework's
    query service leaves it null: it hands the pipeline a base query the specification already scopes.
  - `Dictionary<string, (string Operator, string Value)>? Filters`, the
    dynamic user-supplied filter map (property name to operator/value pair) that
    [`QueryFilterService`](#queryfilterservice) turns into `Where` clauses.
  - `IReadOnlyList<OrderExpression>? DefaultOrdering`, a
    server-authored ordering (a specification's `OrderBy` on the list read) applied only when
    `SortColumn` does not resolve to a sort, so the request's own sort always wins; `null` or empty
    leaves the read unsorted (doc comment). Only the list path sets it; the pipeline forwards it to
    `QueryFieldService.ApplyListSorting`.
  - `string? SortColumn` / `string? SortDirection`, the sort column and `"asc"`/`"desc"` direction consumed by
    [`QueryFieldService`](#queryfieldservice)`.ApplySorting`.
  - `int? PageNumber` / `int? PageSize`,
    1-based pagination; **both** must be present for the pipeline to treat the query as paginated,
    which is also what decides whether the key tie-break is appended to the sort.
  - `bool IncludeFKs` / `bool IncludeChildren`, whether FK reference navigations and/or child-collection navigations
    were requested.
  - `IReadOnlyDictionary<string, string> DTOToEntityPropertyMap`, maps
    DTO property names to entity property paths (e.g. `"CategoryName"` to `"Category.Name"`) so
    filtering and sorting can use DTO-facing names even when they differ from the entity's own
    properties; it defaults to `FrozenDictionary<string, string>.Empty` so callers that do not need
    remapping can omit it.
  - `QueryFieldContract? FieldContract`, the response contract a
    client-supplied sort column or filter key must belong to when `DTOToEntityPropertyMap` does not
    cover it (SEC-Common-25, SEC-ADC-09). `null` leaves the pipeline resolving names against the entity,
    which is only correct for a caller whose keys are server-authored rather
    than client-supplied. See [`QueryFieldContract`](#queryfieldcontract).
- **Why it's built this way**: threading one immutable value through a multi-stage pipeline keeps each
  stage's signature stable and its inputs unambiguous, and the frozen-empty default keeps the common
  no-remapping case allocation-light (the generic read layer's rationale is
  [ADR-034](https://ivanball.github.io/docs/adr/034-generic-entity-query-layer.html)).
- **Where it's used**: constructed by the concrete
  [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](#entityqueryservicetentity-tentitydto-tidentifiertype)
  in two places: the list read, from its
  [`EntityListRequest<TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#entitybyidrequesttentity-tidentifiertype-entitylistrequesttentity-tidentifiertype),
  and the by-id read's pipeline path, from its
  [`EntityByIdRequest<TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#entitybyidrequesttentity-tidentifiertype-entitylistrequesttentity-tidentifiertype).
  It is then handed to [`EntityQueryPipeline`](#entityquerypipeline) as the third argument of
  `ExecuteAsync` or the second of `ExecuteProjectedAsync`.

---

### QueryTagScope
> MMCA.Common.Application · `MMCA.Common.Application.Services.Query` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/QueryTagScope.cs` · Level 1 · class (public, static)

- **What it is**: an ambient, `AsyncLocal`-backed carrier for the name of the use case currently
  executing, so a repository deep in the call stack can tag its SQL with the handler name that a
  logging decorator published, without that name being threaded through every method signature.
- **Depends on**: `System.Threading.AsyncLocal<T>` only; its private nested handle type is
  [`AmbientScope`](#ambientscope).
- **Walkthrough**:
  - `AmbientHandler`, the backing `AsyncLocal<string?>`.
  - `Current`, the name carried by the innermost open scope, or `null` when nothing is open (a
    background service, a seeder, a directly-constructed repository in a test).
  - `Begin(string? handlerName)`: captures the `previous` ambient value, sets the new name
    only when `handlerName` is non-null/non-whitespace (so a caller never has to guard the
    call site), then returns a handle that restores `previous` on dispose. The comment above the return states the allocation trade-off: the overwhelmingly common case, the outermost scope of
    a request whose `previous` is `null`, is served by the single shared `OutermostScope` instance, so opening a scope allocates no handle on the hot path; only a genuinely nested scope (an
    internal command executed inside another handler) pays for an [`AmbientScope`](#ambientscope)
    object. The comment says the open allocates nothing at all, but setting an `AsyncLocal` value to a
    different one copies the `ExecutionContext`.
- **Why it's built this way**: `AsyncLocal` flows the value across `await` boundaries within the same
  logical call, which a plain field or a `ThreadStatic` cannot do reliably under async/await; sharing one
  instance for the outermost case is a deliberate allocation trade-off, since that case dominates in
  practice.
- **Where it's used**: opened by
  [`LoggingCommandDecorator`](group-05-cqrs-pipeline.md#loggingcommanddecoratortcommand-tresult) and
  [`LoggingQueryDecorator`](group-05-cqrs-pipeline.md#loggingquerydecoratortquery-tresult) around a
  handler's execution, and by
  [`EntityQueryService`](#entityqueryservicetentity-tentitydto-tidentifiertype)'s `MeasureAsync` under a
  `read:{Entity}.{Operation}` name when a generic read runs outside any handler. `Current` is read by
  that same method, to detect an enclosing handler, and by
  [`QueryTags`](group-07-persistence-ef-core.md#querytags), through which `EFReadRepository`,
  `SpecificationEvaluator`, `KeysetQueryBuilder` and `EFQueryableExecutor` tag the SQL they emit with the
  active use case's name. Exercised by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Specifications/SpecificationEvaluatorTests.cs`,
  `GenericReadTagTests` and `EntityReadTelemetryTests`.

---

### QueryFieldService
> MMCA.Common.Application · `MMCA.Common.Application.Services.Query` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/QueryFieldService.cs` · Level 3 · class (sealed, all members static)

- **What it is**: the read-side utility that owns three jobs: **field validation**, **data shaping**
  (sparse-fieldset projection onto `ExpandoObject`), and **dynamic sorting** (including the pagination
  tie-break). It caches reflected metadata and compiled getters per type so that work is paid once
  per process, not once per request.
- **Depends on**: [`Result`](group-01-result-error-handling.md#result),
  [`Error`](group-01-result-error-handling.md#error),
  [`PropertyAccessor`](#propertyaccessor) (its own nested struct),
  [`DynamicQueryConfig`](#dynamicqueryconfig), [`QueryFieldContract`](#queryfieldcontract),
  [`OrderExpression`](#orderexpression) (the default ordering `ApplyListSorting` takes);
  `System.Linq.Dynamic.Core`, `System.Dynamic`
  (`ExpandoObject`), `System.Reflection`, `System.Text.Json`, `System.Collections.Concurrent`,
  `System.Threading` (`Lock`).
- **Concept introduced, sparse fieldsets and a three-cache metadata layer.** `[Rubric §9, API &
  Contract Design]` (assesses whether clients can ask for exactly the data they need): a
  `fields=id,name` request narrows the JSON payload. It does not narrow the SQL `SELECT`: shaping runs
  on the DTO after mapping, because a mapper may read any member of the entity it is given. `[Rubric
  §12, Performance & Scalability]`: three static `ConcurrentDictionary` caches back the reflection work.
  - `PropertiesCache` (`Type -> PropertyInfo[]`) for the validation path and for building accessors.
  - `AccessorCache` (`Type -> PropertyAccessor[]`) for the shaping path, built by
    `GetAccessors<TEntity>`, which compiles one
    `Expression.Lambda<Func<object, object?>>` per property and pre-computes the camelCase
    name.
  - `ShapedAccessorCache` (`(Type, string Fields) -> PropertyAccessor[]`) so a repeated
    `fields=` request reuses the filtered accessor array instead of re-filtering per call.

  The field half of the last key is normalized by `NormalizeFieldsKey`, which uppercases and
  sorts the field names so `"name,id"` and `"Id, Name"` share one entry rather than multiplying the
  cache by however many spellings callers happen to send. The accessor `GetOrAdd` calls pass `static`
  lambdas, and the shaped one threads its state through the overload's extra argument, so no closure is
  allocated per call.
- **Concept introduced, the client-keyed cache cap.** `[Rubric §11, Security]` (assesses whether a
  caller can grow process-lifetime state at will) and `[Rubric §12]` both apply to
  `private const int MaxCacheEntries = 512`. `ShapedAccessorCache` is keyed partly by the
  client's `fields=` list, and a type with N properties has up to 2^N distinct subsets, so unlike the
  type-keyed caches the key space is **not** bounded by the number of entity types (the remarks spell
  this out). There is deliberately no LRU: past the cap the cache simply stops admitting
  entries and the accessors are filtered per request, which is correct and only slightly slower,
  rather than paying eviction bookkeeping on every lookup.
- **Concept introduced, an exact cap under concurrency.** A bare `Count` check followed by
  `GetOrAdd` lets several threads that all saw room add at once, so the cap would only be
  approximate. `private static readonly Lock CacheAdmissionLock` serializes
  admission to `ShapedAccessorCache`, making the count check and the add one step so `MaxCacheEntries`
  is an exact bound. The lock is taken on a miss only, in a double-checked shape: a lock-free
  `TryGetValue` hit returns first; a cache already at the cap answers without the
  lock, since nothing will be admitted; otherwise, inside the lock, the key is
  re-read and the cap re-checked before the `GetOrAdd`. `[Rubric §12]`
  (hits stay contention-free) and `[Rubric §11]` (the bound a client cannot exceed is exact).
- **Walkthrough** (members in teaching order)
  - `ShapeData<TEntity>(entity, fields)` and
    `ShapeCollectionData<TEntity>(entities, fields)`: resolve accessors through
    `GetShapedAccessors`, then fill an `ExpandoObject` keyed by `CamelCaseName`. An empty field list means all properties (`GetShapedAccessors`).
  - `ApplySorting<TEntity>` is a single public overload whose `fieldContract` parameter
    is required: its doc comment states there is deliberately no overload that omits the argument, so
    the choice is always visible at the call. It resolves the sort column through
    `ResolveSortExpression`, then emits
    `query.OrderBy(Filtering.DynamicQueryConfig.Parameterized, BuildOrdering(...))`. When
    no valid sort column survives it falls back to the optional `defaultSort` lambda (with the
    tie-break key appended when one was passed) and, failing that, to the tie-break key alone.
  - `ApplyListSorting<TEntity>`, internal, is the list read's sort. A request sort that resolves wins
    and goes through `ApplySorting`; otherwise the server-authored `defaultOrdering` is applied one typed
    step at a time (`ApplyOrderingStep`), with the tie-break key appended unless that ordering already
    sorts by it.
  - `ResolveSortExpression<TEntity>` is the security-relevant half, hardened by a
    [`QueryFieldContract`](#queryfieldcontract) parameter (SEC-ADC-09). It first trims the column, so a padded name that passed `ValidateSortColumn` is not silently ignored here. A
    server-authored map entry then wins outright; an unmapped name is refused immediately
    when a `fieldContract` was supplied and does not declare it (`AllowsClientKey`), and
    otherwise (a `null` contract, the explicit entity-only opt-out) is accepted only when reflection
    finds a real public property of the entity, matched with `BindingFlags.IgnoreCase`.
    Either way the resolved path is then refused past `QueryFieldContract.MaxNavigationDepth` segments
    (SEC-Store-13). Anything refused returns `null` and never reaches Dynamic LINQ.
  - `BuildOrdering` turns the resolved expression plus `"asc"`/`"desc"` into the Dynamic
    LINQ clause and appends `", {tieBreakProperty} ascending"` unless the caller already
    sorted by that very column, because repeating a key in an `ORDER BY` is redundant and
    some providers reject it outright.
  - Two `Validate` overloads. `Validate<TEntity>(fields, allowWriteableFields = false)`
    consults no DTO-to-entity map and no response contract; its doc comment points any name that is
    client input later resolved through a map at the other overload. The fully hardened
    `Validate<TEntity>(fields, dtoToEntityPropertyMap, allowWriteableFields, fieldContract)`
    (SEC-ADC-09) takes every argument with no default. Its remarks treat a `null` map
    as an empty one and note that `ApplySorting` and `QueryFilterService.ValidateFilters` do not
    accept `null`, so a caller with no mappings passes an empty map there. Both delegate to the shared
    `ValidateFields`, which loops the requested field set through
    `ValidateSingleField` per name. `ValidateSingleField` checks, in order: a
    **map entry wins unconditionally** and is never reflected over, except that a mapped
    path deeper than `QueryFieldContract.MaxNavigationDepth` is rejected too
    (SEC-Store-13); an unmapped name is refused when a `fieldContract` was supplied and
    does not declare it (the RESPONSE contract, not the entity, decides what a client may
    name); and only then does it fall through to the entity-reflection check, existence plus, when `allowWriteableFields` is false, not read-only. All
    offenders accumulate into one aggregate [`Result`](group-01-result-error-handling.md#result).
  - `ValidateSortColumn<TEntity>(sortColumn, dtoToEntityPropertyMap, fieldContract)` is
    the dedicated sort-column validator, so validation applies exactly the rules `ApplySorting` does.
    Null or blank is a success (default order). A comma-separated list is refused with
    `Error.InvalidEntityField` and the message "Only one sort column is accepted.",
    because sorting honors one column and the field-list validator would split and trim a list the
    sort then ignores. Otherwise the trimmed name goes through `ValidateSingleField` with
    `allowWriteableFields: true`, since a computed column may still be sortable, and any
    errors become one failure.
  - `ValidateSortDirection`: accepts only `"asc"`, `"desc"`, or null/empty, and returns
    an `Error.Validation("Error.InvalidSortDirection", ...)` failure otherwise.
  - Private helpers: `ParseFields` splits the comma list into a case-insensitive
    `HashSet`; `GetProperties<TEntity>` reads through `PropertiesCache`;
    `FilterAccessorsByFields` narrows an accessor array; `GetShapedAccessors` is the cached front door to it, filtering per request instead of caching once
    `ShapedAccessorCache` is at its cap (re-checked under the lock).
- **Concept introduced, gating client-named sort/filter/lookup columns on the response contract, not
  the entity.** `[Rubric §11, Security]`: `QueryFieldContract` (SEC-ADC-09, SEC-Common-24,
  SEC-Common-25, SEC-Store-13) is the allow-list a client-supplied name must clear before an unmapped
  name is even reflected over, so a caller cannot order, filter, or label a lookup by an entity column
  the response never carries (a redacted or audit-only field) just because it happens to exist on
  `TEntity`. A server-authored map entry is still the escape hatch for a navigation path or Dynamic
  LINQ expression no DTO property names, capped at `MaxNavigationDepth` like any other path.
  `fieldContract: null` is an explicit opt-out to the entity-only check, correct only for server-authored names. On `ApplySorting`, the hardened `Validate` and `ValidateSortColumn` the
  parameter has no default and no overload omits it, so every caller states its choice at the call
  site; only the two-argument `Validate`, which takes no map either, skips the contract.
- **Why it's built this way**: the sort path carries the security argument. The doc comment on
  `ApplySorting` names the three risks the property and contract check closes: inferring
  hidden-column data from the order, forcing an unindexed sort, and turning a Dynamic LINQ parse
  error into a 500. Server-authored map entries may be navigation paths or expressions, client-supplied
  strings may not. `[Rubric §11, Security]` and `[Rubric §12, Performance & Scalability]`.
  The `tieBreakProperty` parameter exists for a different failure: the remarks
  explain that `Skip`/`Take` over a non-total `ORDER BY` is undefined, so the same row can appear on
  two consecutive pages while another appears on neither, from data that never changed. The pipeline
  passes the entity key, which is server-supplied and therefore does not widen what a caller can order
  by.
- **Where it's used**: `Validate`, `ValidateSortColumn` and `ValidateSortDirection` are called by
  [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](#entityqueryservicetentity-tentitydto-tidentifiertype)
  before the database is touched (the sort column on the list and cursor reads, the sort direction on
  the list read, the lookup name, and the `fields` list, which is validated against the DTO type);
  `ShapeCollectionData` and `ShapeData` are called there on the mapped or projected DTOs; and `ApplySorting` is reached
  through `ApplyListSorting`, which [`EntityQueryPipeline`](#entityquerypipeline)'s private sort helper
  calls. Outside the query layer,
  [`EntityControllerBase`](group-12-api-hosting-mapping.md#entitycontrollerbasetentity-tentitydto-tidentifiertype)
  checks `ValidateSortDirection` on its cursor action, the
  [CSV exporter](group-12-api-hosting-mapping.md#entitycsvexportertentitydto) shapes rows with
  `ShapeData`, and Store's `ReviewsController` checks the public review list's sort column against its
  public DTO with the two-argument `Validate`.
- **Caveats / not-in-source**: the class is `sealed` but every member is `static`, so it is never
  instantiated or injected; treat it as a static utility despite the shape. One public overload
  carries a `SuppressMessage` for the public-API analyzer's optional-parameter rules: the
  two-argument `Validate` for RS0027, whose justification records a grandfathered overload
  whose signature cannot change without a breaking change (the RS0026/RS0027 baseline).

---

### IEntityQueryPipeline
> MMCA.Common.Application · `MMCA.Common.Application.Services.Query` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/IEntityQueryPipeline.cs` · Level 4 · interface

- **What it is**: the contract for the multi-step read pipeline. It has **two** execution methods: the
  entity path, which applies includes, criteria, filters, sorting and pagination and returns materialized entities plus the total row count, and the projected path, which runs the same
  filtering/sorting/paging over entity rows but lets the provider return a projected shape directly.
- **Depends on**: [`EntityQueryParameters<TEntity>`](#entityqueryparameterstentity) (the input bundle),
  [`NavigationMetadata`](group-11-navigation-populators.md#navigationmetadata) (supported vs unsupported
  includes), [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)
  (the `TEntity` constraint); `System.Linq` (`IQueryable`).
- **Concept introduced, the read pipeline behind one abstraction.** `[Rubric §5, Vertical Slice]`
  assesses whether a capability lives behind one focused abstraction rather than smeared across
  callers; the generic list read funnels through this interface (the cursor, change-feed and lookup
  reads go straight to the repository). Both methods return
  `Task<(IReadOnlyCollection<T> Items, int TotalCount)>`, so the
  page and the count needed to build pagination metadata come back in one call.
- **Walkthrough**
  - `ExecuteAsync<TEntity, TIdentifierType>`, constrained
    `where TEntity : AuditableBaseEntity<TIdentifierType>` and `where TIdentifierType : notnull`, takes the starting `IQueryable<TEntity>`, the
    [`NavigationMetadata`](group-11-navigation-populators.md#navigationmetadata) classification, the [`EntityQueryParameters<TEntity>`](#entityqueryparameterstentity), and a
    `Func<IReadOnlyCollection<TEntity>, NavigationMetadata, bool, bool, CancellationToken, Task>
    navigationPopulator` callback the pipeline invokes to manually load *unsupported*
    navigations (the two `bool`s are `includeFKs`/`includeChildren`). Passing the populator as a
    delegate keeps the pipeline free of any dependency on a concrete populator ([ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html), G11).
  - `ExecuteProjectedAsync<TEntity, TResult, TIdentifierType>` takes
    the same base query and parameters plus a `Func<IQueryable<TEntity>, IQueryable<TResult>> project` that rewrites the entity queryable into the projected one. Its remarks are the
    contract that matters: this path exists for reads whose result type has a registered
    `IEntityDTOProjector`, it skips two costs of the entity path (selecting every entity column, and
    mapping each materialized row), and it handles **server-side navigations only**. There is no
    populator hook, because a projection cannot be post-processed row by row, so a query with
    cross-source includes must use `ExecuteAsync` instead; navigation includes are not applied here
    either, since the projection itself decides what the provider joins and selects.
- **Why it's built this way**: abstracting the pipeline behind an interface lets the query service
  depend on the behavior, not the concrete steps, and lets the navigation-population strategy be
  injected as a delegate rather than a hard dependency (Clean Architecture, `[Rubric §3]`). Two methods
  rather than one flag keeps the two contracts honest: the projected one cannot even be handed a
  populator, so the unsupported combination is unrepresentable.
- **Where it's used**: implemented by [`EntityQueryPipeline`](#entityquerypipeline); injected into and
  called by the concrete
  [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](#entityqueryservicetentity-tentitydto-tidentifiertype),
  which takes the projected path for a list read it can serve by projection, and the entity path
  otherwise and for the by-id reads its keyed fast path cannot serve.

---

### ChangeFeedSpecification<TEntity, TIdentifierType>
> MMCA.Common.Application · `MMCA.Common.Application.Services.Query` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/ChangeFeedSpecification.cs` · Level 6 · class (internal, sealed)

- **What it is**: the read scope of the change feed. It selects the rows changed at or after a UTC
  instant, ANDed with the caller's own scope, and lifts the soft-delete filter so a deleted row can be
  reported as a tombstone, while every other global filter, the tenant filter included, stays in force
  (class doc).
- **Depends on**: [`QuerySpecification<TEntity, TIdentifierType>`](#queryspecificationtentity-tidentifiertype)
  (the base class, for its `Criteria` override and `WithSoftDeleted`),
  [`ISpecification<TEntity, TIdentifierType>`](#ispecificationtentity-tidentifiertype) (the caller's
  optional scope), [`InlineSpecification<TEntity, TIdentifierType>`](#inlinespecificationtentity-tidentifiertype)
  and [`AndSpecification<TEntity, TIdentifierType>`](#andspecificationtentity-tidentifiertype) (the
  composition), and
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)
  (the `TEntity` constraint that supplies `LastModifiedOn`); `System.Linq.Expressions` (BCL).
- **Concept introduced, the tombstone read.** `[Rubric §8, Data Architecture]` assesses whether a
  client can be brought up to date without a full re-read. A plain list read cannot report a deletion,
  because the soft-delete query filter hides the deleted row
  ([ADR-144](https://ivanball.github.io/docs/adr/144-offline-writes-and-delta-reads.html)). This
  specification calls `WithSoftDeleted()`, which makes the repository drop the named
  `SoftDelete` filter and only that one,
  so the deleted row comes back with `IsDeleted` set and the service can emit it as a tombstone.
  `[Rubric §11, Security]`: lifting only that one filter is what keeps a change feed from becoming a
  cross-tenant read.
- **Walkthrough**:
  - The constructor takes a nullable `sinceUtc` and a nullable `scope`, assigns
    `Criteria = BuildCriteria(sinceUtc, scope)` and calls `WithSoftDeleted()`. The
    `Criteria` override is a get-only property set once there.
  - `BuildCriteria` builds an optional time bound
    `e => e.LastModifiedOn >= bound` and wraps the caller's scope in
    a fresh `InlineSpecification` over `scope.Criteria` alone. The parameter doc gives the reason for
    the wrap: only the scope's `Criteria` is used, so a scope that is
    itself a shaped `QuerySpecification` (with its own includes, ordering or paging) is accepted and its
    shaping is ignored, where composing it directly would throw.
  - A tuple `switch` composes the result: both present gives
    `new AndSpecification(time, scoped).Criteria`, one present gives that one's criteria, and neither gives `_ => true`, a full read.
- **Why it's built this way**: expressing the feed's scope as a specification lets it run through the
  same repository keyset read (`GetPageByCursorAsync`) the cursor page uses, so the feed inherits the tenant filter and
  the store-side paging rather than re-implementing them. A row whose `LastModifiedOn` is null never
  matches the time bound, so it appears only in a full read (`since` null), a limit ADR-144 records.
- **Where it's used**: constructed only by
  [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](#entityqueryservicetentity-tentitydto-tidentifiertype)
  behind `GetChangesSinceAsync`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.Keyset.cs`),
  which pages it by cursor over `LastModifiedOn` ascending and maps only the live rows. Being `internal`, it is not
  part of the package's public surface.

---

### EntityQueryPipeline
> MMCA.Common.Application · `MMCA.Common.Application.Services.Query` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryPipeline.cs` · Level 7 · class (sealed)

- **What it is**: the concrete read pipeline. The entity path runs a **two-path include strategy**:
  PATH 1 uses EF Core `.Include()` when the data source can JOIN (server-side), PATH 2 materializes
  first and loads unsupported navigations manually. A third, projected path skips entity
  materialization altogether. Every path applies criteria, filters, sorting and pagination, with a hard
  row ceiling that keeps each read bounded.
- **Depends on**: [`IEntityQueryPipeline`](#ientityquerypipeline) (the contract),
  [`IQueryableExecutor`](group-07-persistence-ef-core.md#iqueryableexecutor) (the injected abstraction
  over EF's `Include`, `CountAsync`, `ToListAsync` and query tagging (`TagWithUseCase`), the four
  members this class calls, keeping this Application-layer class free of a direct EF reference),
  [`EntityQueryParameters<TEntity>`](#entityqueryparameterstentity),
  [`NavigationMetadata`](group-11-navigation-populators.md#navigationmetadata) (its
  `SupportedIncludes` and `UnsupportedIncludes` lists), the filtering and field
  helpers [`QueryFilterService`](#queryfilterservice) / [`QueryFieldService`](#queryfieldservice) (both
  receive `parameters.FieldContract`, forwarded unchanged so a client-supplied key not covered
  by `DTOToEntityPropertyMap` is checked against the DTO's [`QueryFieldContract`](#queryfieldcontract)),
  the shared [`PagingMath`](#pagingmath),
  [`KeysetPageRequest`](group-01-result-error-handling.md#keysetpagerequest) (the source of the row
  ceiling), and
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)
  (the `TEntity` constraint).
- **Concept introduced, the unbounded-result ceiling.** `[Rubric §12, Performance & Scalability]`
  assesses whether every read is bounded. The ceiling is codified as
  `public const int MaxUnboundedResultLimit = KeysetPageRequest.MaxPageSize;`, which is 1000
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/KeysetPagination.cs`), so the offset and
  keyset entry points share one cap. It is a defense-in-depth cap so that even an Application-layer
  caller that bypasses the API's page-size clamp cannot trigger an unbounded full-table load (the doc
  comment spells out that layering).
- **Concept introduced, the pagination tie-break.** `private const string PaginationTieBreakProperty =
  "Id"` is appended as a final ascending sort key on every **paginated**
  read: each path calls `ApplySorting` with its `isPaginated` flag, and
  `ApplySorting` passes the key as `tieBreakProperty` only when that flag is set. Its doc
  comment gives both halves of the reasoning: the key
  qualifies because every entity has it, it is unique, and it is server-supplied rather than client
  input; and only paginated reads get it, because an unpaginated read materializes one capped set in
  one statement and so cannot suffer the split-across-pages incoherence, while adding an `ORDER BY`
  there would charge every unsorted list read for a sort nobody asked for. `[Rubric §8, Data
  Architecture]` and `[Rubric §12]`: `Skip`/`Take` over a non-total order is undefined, and the
  tie-break is what makes it total.
- **Walkthrough**: constructed with an `IQueryableExecutor`.
  - `ExecuteAsync` is a thin dispatcher: it runs the shared front half
    (`ApplyIncludesCriteriaAndFilters`), then routes to
    `ExecuteWithManualNavigationAsync` when there is at least one unsupported include and to
    `ExecuteWithServerSideIncludesAsync` otherwise.
  - `ApplyIncludesCriteriaAndFilters` is that front half. It first passes the base query through
    `queryableExecutor.TagWithUseCase(...)`, so SQL composed on the repository's raw, untagged query
    names the use case that asked for it (see [`QueryTagScope`](#querytagscope)). **PATH 1 includes**: for each supported include, call `queryableExecutor.Include(...)`. The inline
    comment records the split-query rule and where it lives. A child collection loads in split-query
    mode, which keeps sibling collections from multiplying each other's rows. The comment's own reason
    (R24/§8), that paging a single-query include truncates child rows, does not hold: EF Core pages the
    parents in a subquery and joins the children to that page. The decision is not made in this method: the executor's `Include` routes through the one split-query heuristic in
    `SpecificationEvaluator.ApplyIncludes`, so this path and the specification path cannot choose
    differently for the same include. Then **server-side filtering before materialization**: apply `parameters.Criteria` via `Where`, then the dynamic filters via
    `QueryFilterService.ApplyFilters` (passing `parameters.FieldContract` as the fourth
    argument), so the store does as much filtering as possible. A key that neither
    `DTOToEntityPropertyMap` nor the contract covers is dropped here, not reported: the query service
    has already refused it.
  - `ExecuteWithManualNavigationAsync`: sort at the DB level with the tie-break when
    paginated, keep a handle on the unpaged query, then if paginated take the
    total count **before** paging and call `ApplyPaging`; if not paginated, cap with
    `.Take(MaxUnboundedResultLimit)`. Materialize, run the `navigationPopulator` on
    the paged subset only when it is non-empty, and settle the unpaginated total via
    `CountUnpaginatedAsync`.
  - `ExecuteWithServerSideIncludesAsync`: the same sort / count-before-paging / cap shape with no
    populator step. Both entity paths return complete entities; a `fields` list is applied later, by the
    query service, on the DTOs.
  - `ExecuteProjectedAsync` is the projection-pushdown path. It null-guards `parameters` and `project`,
    tags the base query the same way, applies criteria and filters, sorts with the same tie-break rule, counts before paging when paginated or caps at the ceiling when not, and only then calls `project(query)`. The comment above that line
    states the ordering rule and its consequence: projecting **last** means filtering, sorting and
    paging all run over entity rows, so the provider pages exactly the rows it means to and selects
    only that page's columns, and navigation includes are deliberately not applied because the
    projection decides which columns and joins the provider emits.
  - `ApplySorting`, the one sort every path applies: it forwards the request's
    `SortColumn`, `SortDirection`, `DTOToEntityPropertyMap`, `FieldContract` and `DefaultOrdering` to
    `QueryFieldService.ApplyListSorting`, so the request's sort column wins, the specification's
    default ordering applies otherwise, and a paginated read gets the key tie-break (doc comment).
  - `ApplyPaging`, the shared paging step: it delegates the offset arithmetic to
    [`PagingMath.Clamp`](#pagingmath) with `MaxUnboundedResultLimit` as the ceiling and
    returns `query.Skip(window.Skip).Take(window.Take)` from the resulting
    [`PageWindow`](#pagewindow). The page size is therefore clamped to the ceiling here as
    well as at the API boundary, defense in depth (doc comment).
  - `CountUnpaginatedAsync` guards a subtle reporting edge: for an unpaginated read the
    materialized count is only the truth while it stays *under* the ceiling; at the ceiling it is the
    cap itself, so the method issues a real `CountAsync` against the unpaged query rather than tell
    callers the set was exactly 1000 rows.
- **Why it's built this way**: pushing filters and projection to the store, leaving the split-query
  choice for paginated child collections to the one shared heuristic, capping every path, making
  every paginated order total, and reporting an honest total keeps reads correct and bounded regardless of engine; injecting `IQueryableExecutor`
  keeps EF out of the Application layer (Clean Architecture), and routing the offset math through
  [`PagingMath`](#pagingmath) keeps the overflow guard shared with the hand-written paginating
  handlers. [ADR-034](https://ivanball.github.io/docs/adr/034-generic-entity-query-layer.html) records
  the generic read layer's trade-offs.
- **Where it's used**: the sole implementation behind
  [`IEntityQueryPipeline`](#ientityquerypipeline); driven by the concrete
  [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](#entityqueryservicetentity-tentitydto-tidentifiertype),
  which also reads `MaxUnboundedResultLimit` directly when it builds the response's pagination
  metadata. The same constant caps the repository's lookup read (`EFReadRepository`), sizes
  `NavigationLoader`'s child-row ceiling (ten times the constant), bounds
  `EntityControllerBase`'s `MaxPageSize`, and is the ceiling Store's `GetStorefrontProductsHandler` pages with.
  The entity path is covered by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Query/EntityQueryPipelineTests.cs`, and
  the tie-break by `EntityQueryPipelineOrderingTests` beside it.

---

### EntityQueryService<TEntity, TEntityDTO, TIdentifierType>
> MMCA.Common.Application · `MMCA.Common.Application.Services.Query` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs` · Level 8 · class (partial)

- **What it is**: the reusable engine behind the generic read endpoints in ADC, Store and Helpdesk: filtered,
  sorted, paginated, field-shaped list reads, by-id reads, lookups, cursor pages and a change feed for
  any entity. It implements
  [`IEntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](#ientityqueryservicetentity-tentitydto-tidentifiertype).
  The class is split over three files in one folder: `EntityQueryService.cs` (constructors, list, lookup,
  by-id), `EntityQueryService.Keyset.cs` (the two keyset reads plus sort and filter validation) and
  `EntityQueryService.Telemetry.cs` (the measurement wrapper).
- **Depends on**: injected through a primary constructor,
  [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork),
  [`INavigationMetadataProvider`](group-11-navigation-populators.md#inavigationmetadataprovider),
  [`IEntityQueryPipeline`](#ientityquerypipeline),
  [`IEntityDTOMapper<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#ientitydtomappertentity-tentitydto-tidentifiertype),
  and [`INavigationPopulator<in TEntity>`](group-11-navigation-populators.md#inavigationpopulatorin-tentity);
  optionally [`IEntityDTOProjector<TEntity, TEntityDTO, TIdentifierType>`](group-05-cqrs-pipeline.md#ientitydtoprojectortentity-tentitydto-tidentifiertype)
  through the second constructor; plus
  [`IReadRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#ireadrepositorytentity-tidentifiertype),
  [`EntityListRequest<TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#entitybyidrequesttentity-tidentifiertype-entitylistrequesttentity-tidentifiertype)
  and [`EntityByIdRequest<TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#entitybyidrequesttentity-tidentifiertype-entitylistrequesttentity-tidentifiertype)
  (what a read is asked for),
  [`ISpecification<TEntity, TIdentifierType>`](#ispecificationtentity-tidentifiertype),
  [`QuerySpecification<TEntity, TIdentifierType>`](#queryspecificationtentity-tidentifiertype),
  [`EntityQueryParameters<TEntity>`](#entityqueryparameterstentity),
  [`NavigationMetadata`](group-11-navigation-populators.md#navigationmetadata),
  [`QueryFieldService`](#queryfieldservice), [`QueryFilterService`](#queryfilterservice),
  [`QueryFieldContract`](#queryfieldcontract), [`QueryTagScope`](#querytagscope),
  [`CqrsMetrics`](group-05-cqrs-pipeline.md#cqrsmetrics),
  [`QueryFilterKeys`](group-08-auth.md#queryfilterkeys),
  [`PaginationMetadata`](group-01-result-error-handling.md#paginationmetadata),
  [`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt),
  [`BaseLookup<TIdentifierType>`](group-12-api-hosting-mapping.md#baselookuptidentifiertype),
  and for the cursor and change-feed reads
  [`KeysetPageRequest`](group-01-result-error-handling.md#keysetpagerequest),
  [`KeysetCollectionResult<T>`](group-01-result-error-handling.md#keysetcollectionresultt),
  [`EntityChange<TEntityDTO, TIdentifierType>`](group-01-result-error-handling.md#entitychangetentitydto-tidentifiertype)
  and [`ChangeFeedSpecification<TEntity, TIdentifierType>`](#changefeedspecificationtentity-tidentifiertype).
  Constrained `where TEntity : AuditableBaseEntity<TIdentifierType>`,
  `where TEntityDTO : IBaseDTO<TIdentifierType>`, `where TIdentifierType : notnull`.
- **Concept introduced, one generic read pipeline for every entity.** `[Rubric §1, SOLID]`
  (Open/Closed: extend by subclassing and overriding, not by editing), `[Rubric §9, API & Contract
  Design]` (one filter/sort/page/fields convention across every read endpoint), `[Rubric §12,
  Performance & Scalability]` (filtering, sorting and paging run in the database through the pipeline),
  and `[Rubric §15, Best Practices & Code Quality]` (a new entity gets the full read surface from a
  DTO mapper and one service registration, with no query code). The list path, `GetAllAsync(EntityListRequest)`, is four steps:
  1. **Validate before touching the database**. `Result.Combine` of four private or shared checks:
     - `ValidateFields(request.Fields)` validates the `fields` list against the DTO type only, through
       [`QueryFieldService.Validate`](#queryfieldservice) with an empty map and the `FieldContract`. A
       DTO-only name is accepted. An entity-only name, or a `DTOToEntityPropertyMap` alias that exists
       for sorting and filtering only, is refused, because it has no DTO accessor and would shape every
       row into an empty object.
     - `ValidateSortColumn` applies `QueryFieldService.ValidateSortColumn` (one trimmed name, resolved
       through `PropertyMap`, `FieldContract` and the entity's properties). For a name the map does not
       cover, it then asks the repository's `HasNoColumn` and refuses a member the database does not
       store (calculated, ignored, a collection, a whole owned value object), so the caller gets a
       validation failure rather than a query-translation error.
     - `QueryFieldService.ValidateSortDirection`.
     - `ValidateFilters` applies the same `HasNoColumn` refusal per filter and hands the rest to
       [`QueryFilterService.ValidateFilters`](#queryfilterservice) with `PropertyMap` and
       `FieldContract`; a request over `QueryFilterService.MaxFilters` (50) is refused as a whole.

     `PropertyMap` is `DTOToEntityPropertyMap` read through a case-insensitive copy made once per map
     instance (cached in `CaseInsensitiveMaps`); an override whose comparer is already
     `OrdinalIgnoreCase` is used as is, and two keys that differ only by case throw
     `InvalidOperationException` on the first query that reads the map.
     On failure every
     [`Error`](group-01-result-error-handling.md#error) is re-stamped with
     `Source = nameof(GetAllAsync)` and `Target = typeof(TEntity).Name` via a `with` expression, so the
     caller sees which operation and which entity produced each problem.
  2. **Pack the parameters**. The requested navigations are already classified by then:
     [`NavigationMetadataProvider.BuildIncludes`](group-11-navigation-populators.md#navigationmetadataprovider)
     (which ones EF can `Include`) runs ahead of the validation. This step packs the filters, sort, page, include flags, `PropertyMap`,
     `FieldContract` and the specification's ordering (as `DefaultOrdering`) into an
     [`EntityQueryParameters<TEntity>`](#entityqueryparameterstentity), and takes the base query from
     `BaseQuery`: `Repository.TableNoTracking` when there is no specification, else the repository's
     `QueryFor` view of it. The comment records the rule: the specification scopes the base query
     (criteria, soft-delete scope, includes, tracking), its ordering is only the default for a request
     that names no sort, and its own `Skip`/`Take` is never applied. The request itself has no tracking
     flag: a read is tracked only when its `QuerySpecification` called `WithTracking()`.
  3. **Execute on one of two paths**. When `CanProject` says yes, the read goes through
     [`IEntityQueryPipeline.ExecuteProjectedAsync`](#ientityquerypipeline) with the projector's
     `ProjectTo`, so the provider selects the DTO's columns directly and nothing is ever
     materialized as an entity. Otherwise the entity path runs
     [`ExecuteAsync`](#ientityquerypipeline) with `NavigationPopulator.PopulateAsync` as the callback so
     cross-source navigations EF cannot join are batch-loaded after materialization
     ([ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html)), then maps with
     [`IEntityDTOMapper`](group-12-api-hosting-mapping.md#ientitydtomappertentity-tentitydto-tidentifiertype).
  4. **Shape only when asked, then wrap**: the DTOs are cast to `object` as-is unless a
     `fields` subset was requested, in which case
     [`QueryFieldService.ShapeCollectionData`](#queryfieldservice) produces `ExpandoObject`s. The
     comment explains the rule: typed DTOs already serialize to the
     same camelCase JSON, so paying the per-row `ExpandoObject` allocation and boxing only makes
     sense when it actually removes fields, and because shaping reflects over the runtime object it
     behaves identically on a mapped DTO and a projected one. A `fields` list therefore trims the
     payload, never the columns the database reads. The result is a
     `PagedCollectionResult<object>` with
     [`PaginationMetadata`](group-01-result-error-handling.md#paginationmetadata) from
     `BuildPaginationMetadata`.
- **Concept introduced, projection pushdown as an optional dependency.** `CanProject` gates the projected path on three conditions: a projector was registered, the
  specification does not ask for tracking, and there are no unsupported (cross-source) includes. The remarks give the reasons: a projection produces DTOs, which the change tracker has nothing to
  do with, and the navigation populator needs materialized rows a projection never produces. Field
  shaping deliberately does **not** disqualify. The projector arrives through a *second* constructor rather than an optional parameter. With two
  constructors, one parameter set a strict superset of the other, the container picks the longer one when an
  [`IEntityDTOProjector`](group-05-cqrs-pipeline.md#ientitydtoprojectortentity-tentitydto-tidentifiertype)
  is registered and the shorter one when it is not, and existing subclasses chaining to the
  five-argument constructor keep compiling. `[Rubric §12, Performance & Scalability]` (two costs
  skipped: selecting every entity column, and mapping each materialized row) and `[Rubric §1, SOLID]`
  (the projector is optional; an entity without one takes the entity path). Registered projectors are
  few: the framework ships
  [`PushNotificationDTOProjector`](group-10-notifications.md#pushnotificationdtoprojector), Helpdesk has
  `TicketDTOProjector`, and ADC and Store declare none of their own.
- **Concept introduced, telemetry for reads no handler asked for.** `[Rubric §13, Observability &
  Operability]` assesses whether every request path leaves a usable trace. A REST read action calls this
  service directly, so no decorator measures it. Each public read except `ExistsAsync` therefore wraps
  its body in the private `MeasureAsync`, which names it `read:{Entity}.{Operation}` (`List`, `Lookup`,
  `ById`, `Cursor`, `Changes`), opens a [`QueryTagScope`](#querytagscope) so the SQL carries that name,
  adds a MiniProfiler step, and records the duration in the query-handler histogram through
  [`CqrsMetrics`](group-05-cqrs-pipeline.md#cqrsmetrics) with the outcome `completed`, `failed`,
  `cancelled` or `exception`. When a scope is already open the read runs inside a handler, whose own name
  and measurement cover it, so nothing is added. Nothing is logged either way: a controller derived from
  `EntityControllerBase` logs the first error of a failed read (a plain `ApiControllerBase` controller does
  not), and the handling boundary logs an exception.
- **Concept introduced, gating client-named columns on the response contract.** `[Rubric §11,
  Security]`: `FieldContract` (SEC-Common-24, SEC-Common-25, SEC-ADC-09) is a
  `protected virtual QueryFieldContract?` defaulting to `QueryFieldContract.For<TEntityDTO>()`, so a
  client-supplied `sortColumn`, filter key, or lookup `nameProperty` can only name data the DTO
  declares: an entity column the DTO never exposes is not reachable just because it exists on `TEntity`.
  The default does not cover a field the DTO declares and the mapper redacts per role: that field stays
  orderable, which discloses its total order. The doc remarks record the override path: narrow with
  `QueryFieldContract.ForNames` for such a redaction, or return `null` to deliberately fall back to
  the entity-only check. `LookupNameContract` defaults to `FieldContract` and
  gates `GetAllForLookupAsync` specifically, with its own remarks noting it can be narrowed further,
  independent of the general `FieldContract`, to the one or two columns a lookup is meant to label rows
  with.
- **Walkthrough, the other read paths**
  - **The by-id fast path** (`TryGetByIdFastPathAsync`). For a plain primary-key lookup it
    issues a single keyed read through
    `Repository.GetByIdAsync(request.Id, includes, asTracking: false, ...)` and skips the dynamic-filter pipeline entirely. The doc comment states why
    this exists: the pipeline would parse a string predicate and emit a `TOP 1000` plus a client-side
    `FirstOrDefault`, and it notes that the repository overload runs on the filtered
    `TableNoTracking`, so soft-delete query filters always apply (EF's `FindAsync` skips
    them for a row the context already tracks). A miss returns `Error.NotFound` stamped with `WithSource`/`WithTarget`.
  - **What qualifies for it** (`TryGetFastPathIncludes`). A `fields` list or a
    specification disqualifies. Requested **includes do not**:
    the REST by-id action defaults `includeFKs` to true, so disqualifying on
    includes would send that read back to the pipeline for every entity declaring a navigation. The repository's include overload applies the same
    `Include` calls and auto-applies `AsSplitQuery` for child collections, so the two agree.
    **Unsupported** includes still disqualify, because those are cross-source navigations
    only the pipeline's
    [`INavigationPopulator`](group-11-navigation-populators.md#inavigationpopulatorin-tentity) can
    batch-load. Otherwise the supported navigation names are handed back. The whole fast path is a
    targeted `[Rubric §12, Performance & Scalability]` optimization of the keyed read.
  - `GetEntityByIdAsync`, private: validates `fields` with the same `ValidateFields`, tries the fast
    path, and otherwise runs the entity pipeline over `BaseQuery(request.Specification)` with a synthetic
    `Id EQUALS` filter (the id stringified, throwing `InvalidOperationException` if `ToString()` returns
    null), returning `Error.NotFound.WithSource(nameof(GetByIdAsync)).WithTarget(...)` when nothing came
    back. Its doc records why the base query is shared with the list read: handing the pipeline only the
    criteria would silently lose a `WithSoftDeleted()` scope on the by-id read alone.
  - `GetByIdAsync(EntityByIdRequest)`: delegates to `GetEntityByIdAsync`, unwraps the outcome with
    `Result<T>.TryGetValue(out var found)` so a failure forwards its errors unchanged and the success
    branch holds a non-null entity without a `Value!` suppression, maps that entity, and applies the
    same shape-only-when-asked rule as the list path. It always maps; the projector is not used here.
  - `GetAllForLookupAsync`: first checks `LookupNameContract` and rejects a `nameProperty`
    it does not declare (SEC-Common-24: the doc comment explains that without this gate,
    `?nameProperty=` would project ANY public entity property for every row), then
    validates the name with `allowWriteableFields: true` and refuses one the database does not store
    (`RequireColumn`), then delegates to the repository's untracked lookup query, forwarding
    the optional `where` predicate, and returns
    [`BaseLookup<TIdentifierType>`](group-12-api-hosting-mapping.md#baselookuptidentifiertype)
    id/name pairs for dropdowns.
  - `ExistsAsync`: a thin non-virtual pass-through to
    `Repository.ExistsAsync(where, ignoreQueryFilters, ...)`.
  - `GetPageByCursorAsync`: the opt-in keyset read
    ([ADR-145](https://ivanball.github.io/docs/adr/145-opt-in-cursor-paging.html)). It takes a
    [`KeysetPageRequest`](group-01-result-error-handling.md#keysetpagerequest), validates its
    `SortColumn` and its optional `Filters` with the list read's own `ValidateSortColumn` and
    `ValidateFilters`, and re-stamps each error with
    `Source = nameof(GetPageByCursorAsync)` and the entity name. `ToEntityKeysetRequest` then rewrites
    the request in entity terms before `Repository.GetPageByCursorAsync` runs. A sort column
    found in `PropertyMap` is replaced by its entity value; per the remarks
    a mapped navigation path is refused in the repository as `Error.InvalidEntityField`. Each filter key
    becomes its entity path aliased by position (`Category.Name~0`, see
    [`QueryFilterKeys`](group-08-auth.md#queryfilterkeys)), so two DTO keys that map onto one path both
    apply. Rows are mapped with
    `DTOMapper` in repository order into a
    [`KeysetCollectionResult<T>`](group-01-result-error-handling.md#keysetcollectionresultt) carrying
    the repository's `NextCursor`. No `fields` shaping or projection applies on this path.
  - `GetChangesSinceAsync`: the delta read
    ([ADR-144](https://ivanball.github.io/docs/adr/144-offline-writes-and-delta-reads.html)). It wraps
    the caller's optional specification in a
    [`ChangeFeedSpecification<TEntity, TIdentifierType>`](#changefeedspecificationtentity-tidentifiertype)
    built from the `since` bound normalized by `since.AsUtc()`, which per the remarks lifts
    the soft-delete filter only so the tenant filter stays in force, and runs one keyset read ordered
    by `LastModifiedOn` ascending (the remarks name `Id` as the tie-break). Only live rows
    are mapped, in page order; each row becomes an
    [`EntityChange<TEntityDTO, TIdentifierType>`](group-01-result-error-handling.md#entitychangetentitydto-tidentifiertype)
    with `ChangedOn = LastModifiedOn ?? CreatedOn`, and a soft-deleted row is a tombstone whose `Item`
    stays `default`, so none of its fields leave the service. The normalization is the
    shared [`UtcDateTimeExtensions`](group-08-auth.md#utcdatetimeextensions) `DateTime?` overload
    (`MMCA.Common/Source/Core/MMCA.Common.Shared/Time/UtcDateTimeExtensions.cs`), which keeps
    `null`, converts a `Local` bound and stamps an `Unspecified` one as UTC.
  - **Extensibility points**: `Repository`, `DTOToEntityPropertyMap`, `FieldContract` and
    `LookupNameContract` are `virtual`, as is every read method except `ExistsAsync`, and the class is deliberately **not** `sealed`, so a
    module subclass can override one behavior (a scoped repository, a
    `"CategoryName" -> "Category.Name"` mapping) without reimplementing the pipeline. `UnitOfWork` is
    `protected` and `DTOProjector` is `protected` for subclasses that need them.
- **Why it's built this way**: centralizing read mechanics means every entity gets identical
  filter/sort/page/shaping semantics for free, and validate-before-database turns a bad `fields`
  or operator into a validation failure rather than a SQL or expression-parser error. The
  [`INavigationPopulator`](group-11-navigation-populators.md#inavigationpopulatorin-tentity) callback
  is the database-per-service extension point
  ([ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html) and
  [ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)): EF cannot join across
  physical sources, so those navigations are filled by a second batch query against the page that was
  actually returned. [ADR-034](https://ivanball.github.io/docs/adr/034-generic-entity-query-layer.html)
  records the generic read layer's trade-offs.
- **Where it's used**: injected as the query service of the read controllers
  ([`EntityControllerBase<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#entitycontrollerbasetentity-tentitydto-tidentifiertype))
  in ADC, Store and Helpdesk, and subclassed per module wherever a default must change. The canonical override is a
  property map: `ProductEntityQueryService`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/ProductEntityQueryService.cs`)
  chains to the five-argument constructor and overrides `DTOToEntityPropertyMap`
  with a property map whose `"CategoryName" -> "Category.Name"` entry sits beside
  variant-count, rating and creation-date keys; `CategoryEntityQueryService`
  and ADC's [`SpeakerEntityQueryService`](group-18-conference-application.md#speakerentityqueryservice)
  follow the same shape
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Categories/CategoryEntityQueryService.cs`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Speakers/SpeakerEntityQueryService.cs`);
  the speaker one also narrows `FieldContract` and pins `LookupNameContract`. ADC's
  [`UserListEntityQueryService`](group-24-identity-module.md#userlistentityqueryservice) goes further
  and overrides `GetAllAsync` itself, to turn a signed-in filter into a specification and fill a
  per-user session count. Behavior is pinned by
  [`EntityQueryServiceTests`](group-29-testing-infrastructure.md#per-project-test-rollup),
  [`EntityQueryServiceProjectionTests`](group-29-testing-infrastructure.md#per-project-test-rollup),
  [`EntityQueryServiceResolutionTests`](group-29-testing-infrastructure.md#per-project-test-rollup),
  [`EntityQueryServiceSpecificationTests`](group-29-testing-infrastructure.md#per-project-test-rollup),
  [`EntityQueryServiceFieldShapingTests`](group-29-testing-infrastructure.md#per-project-test-rollup),
  [`EntityQueryServiceContractTests`](group-29-testing-infrastructure.md#per-project-test-rollup) (the lookup contract),
  [`EntityQueryServiceMapComparerTests`](group-29-testing-infrastructure.md#per-project-test-rollup) (the case-insensitive map copy),
  [`EntityReadTelemetryTests`](group-29-testing-infrastructure.md#per-project-test-rollup)
  and, for the two keyset reads,
  [`EntityQueryServiceCursorTests`](group-29-testing-infrastructure.md#per-project-test-rollup) and
  [`EntityQueryServiceChangeFeedTests`](group-29-testing-infrastructure.md#per-project-test-rollup).
- **Caveats / not-in-source**: this class does not clamp the page size it *applies* (the clamp lives
  in [`EntityQueryPipeline`](#entityquerypipeline)'s `ApplyPaging`),
  but it does clamp the page size
  it *reports*: `BuildPaginationMetadata` takes a paginated read's page number and page
  size from the same [`PageWindow`](#pagewindow) that [`PagingMath`](#pagingmath)`.Clamp` hands the
  pipeline, so the metadata cannot drift from the page actually read; the window's page size
  stays the clamped request even when its `Take` is the 0 sentinel for an unreachable offset, so the
  metadata never advertises `PageSize = 0` for a perfectly valid request (remarks). Every
  input is floored or clamped before it reaches the validating `PaginationMetadata` constructor,
  which throws on a negative value. It floors the total at zero, reports the row count
  actually returned (capped at `MaxUnboundedResultLimit`) as the page size for an unpaginated read, and for a paginated request reports the window, which holds at least one row and at
  most `MaxUnboundedResultLimit` (1000), with
  any page below 1 served as page 1.

### KeyCarrier<TPrincipalId>
> MMCA.Common.Application · `MMCA.Common.Application.Specifications` · `MMCA.Common/Source/Core/MMCA.Common.Application/Specifications/CrossSourceSpecification.cs` · Level 0 · class (private, sealed, nested in CrossSourceSpecification)

- **What it is**: a private holder nested inside [`CrossSourceSpecification`](#crosssourcespecification)
  that carries the materialized principal key list, so the criteria it builds reads the keys through a
  property access instead of embedding the list itself as an expression-tree constant.
- **Depends on**: nothing first-party. BCL only (`IReadOnlyList<T>`, `IEnumerable<T>`).
- **Concept introduced, a parameterized versus an inlined collection in EF Core.**
  `[Rubric §8, Data Architecture]` assesses whether queries reach the database in a shape the engine
  can execute and reuse efficiently. When EF Core translates an expression tree, a value read through a
  member access on a constant (the shape the C# compiler emits for a captured local: a field on a
  closure object) is extracted as a query parameter, while a bare constant collection is inlined as
  literal values; the type's doc comment states that rule.
  Inlined literals mean one distinct SQL text, query plan and compiled-query cache entry per distinct
  key set, and the key set changes whenever the principal set does (the class doc). A tree
  built by hand with `Expression` factory calls has no closure to capture, so the carrier object
  reproduces the captured-local shape explicitly.
- **Walkthrough**: a primary-constructor sealed class `KeyCarrier<TPrincipalId>(IReadOnlyList<TPrincipalId>
  keys)` with one get-only property, `IEnumerable<TPrincipalId> Keys`, initialized
  from the constructor argument. The property is typed `IEnumerable<TPrincipalId>` so it binds directly
  as the source argument of the `Enumerable.Contains` call.
- **Where it's used**: only `CrossSourceSpecification.BuildCriteria`, which passes
  `Expression.Property(Expression.Constant(new KeyCarrier<TPrincipalId>(keys)), nameof(KeyCarrier<>.Keys))`
  as the first argument of `Enumerable.Contains` (the comment there records the reason). The resulting
  SQL shape is pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Specifications/SqlServerQueryShapeTests.cs`;
  the caveats are under [`CrossSourceSpecification`](#crosssourcespecification).

---

### OrderExpression
> MMCA.Common.Domain · `MMCA.Common.Domain.Specifications` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/QuerySpecification.cs` · Level 0 · record (sealed)

- **What it is**: one ordering key of a [`QuerySpecification<TEntity, TIdentifierType>`](#queryspecificationtentity-tidentifiertype):
  a key selector plus a direction flag.
- **Depends on**: nothing first-party. `System.Linq.Expressions` (`LambdaExpression`).
- **Concept introduced, why the key selector is untyped.** The declaration is
  `public sealed record OrderExpression(LambdaExpression KeySelector, bool Descending)`. It holds a bare `LambdaExpression`, not an
  `Expression<Func<TEntity, TKey>>`, because a specification may order by a `string` key then an `int`
  key then a `DateTime` key, and those are three different closed generic types that cannot share one
  `List<T>`. Erasing the key type is what lets the ordering list be homogeneous; the repository-side
  evaluator binds each selector back to its concrete key type by reflection when it builds the
  `OrderBy`/`ThenBy` chain
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/SpecificationEvaluator.cs`, which calls `MakeGenericMethod(typeof(TEntity), keySelector.ReturnType)` and invokes the resulting
  `Queryable` method).
  `[Rubric §15, Best Practices & Code Quality]` (assesses whether a design choice that costs type
  safety is deliberate and documented): the doc comment on the parameter states exactly
  this trade.
- **Walkthrough**: two positional members, both from the record declaration.
  - `KeySelector`, the lambda, added by the protected builder
    `QuerySpecification.AddOrderBy`.
  - `Descending`, whether this key sorts descending. The evaluator turns the first entry into
    `OrderBy`/`OrderByDescending` and every later one into `ThenBy`/`ThenByDescending`: the loop passes
    `isFirst: i == 0` and a tuple `switch` picks the method name from the `(isFirst, descending)` pair.
  The remarks explain why it is a **top-level** type rather than a member nested inside
  the generic specification: a nested type of a generic class is a different type per closed generic,
  which would stop the evaluator from handling an ordering list generically.
- **Where it's used**: held in `QuerySpecification`'s private `_orderBy` list and exposed as
  `IReadOnlyList<OrderExpression> OrderBy`; consumed by
  [`SpecificationEvaluator`](group-07-persistence-ef-core.md#specificationevaluator)`.ApplyOrdering`,
  and, on a generic list read, carried as
  [`EntityQueryParameters<TEntity>`](#entityqueryparameterstentity)`.DefaultOrdering` into
  [`QueryFieldService`](#queryfieldservice)`.ApplyListSorting`.

---

### ParameterReplacer
> MMCA.Common.Domain · `MMCA.Common.Domain.Specifications` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/ParameterReplacer.cs` · Level 0 · class (internal, sealed)

- **What it is**: an `ExpressionVisitor` that rebinds every occurrence of one `ParameterExpression`
  onto another, so two independently authored lambdas can be merged into a single lambda body. It is
  the composition primitive the whole specification family is built on.
- **Depends on**: nothing first-party. `System.Linq.Expressions` (`ExpressionVisitor`,
  `ParameterExpression`).
- **Concept introduced, expression-tree rebinding via a visitor.** `[Rubric §8, Data Architecture]`
  assesses whether query predicates reach the database rather than filtering in memory after a full
  load. Two independently built lambdas each own their own `ParameterExpression` (their `x =>`
  variable), and a `ParameterExpression` is compared by **reference**, so you cannot merge two bodies
  just by giving the parameters the same name: you must physically visit one body and swap its
  parameter node for the other's. The class doc states why substitution
  is chosen over the obvious alternative, `Expression.Invoke(spec.Criteria, parameter)`: it says an
  `InvocationExpression` survives into the query tree and that several LINQ providers, Cosmos among
  them, refuse to translate one. EF Core 10 does unwrap an invoked lambda on SQL Server and Cosmos,
  so what remains of the reason is a simpler tree. Substitution produces a tree indistinguishable from a hand-written
  predicate, so it translates everywhere.
- **Walkthrough**: a primary-constructor sealed class taking `(ParameterExpression from,
  ParameterExpression to)` with one static entry point and one override.
  - `public static Expression Replace(Expression body, ParameterExpression from, ParameterExpression
    to)`: null-guards all three arguments, then short-circuits when `from` and
    `to` are already the same instance (`ReferenceEquals`) so a no-op rebind allocates no
    visitor at all, and otherwise walks the body with a fresh visitor.
  - `protected override Expression VisitParameter(ParameterExpression node) => node == from ? to :
    base.VisitParameter(node)`, the entire rewrite: when the visitor reaches the `from`
    parameter it returns `to`; every other node is left to the base visitor.
- **Why it's built this way**: it is `internal` by design (the remarks say so) because it
  is an implementation detail of specification composition, not part of the framework's public
  surface. `MMCA.Common.Application` sees it through `InternalsVisibleTo`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/MMCA.Common.Domain.csproj`, whose comment
  records the reason), which is what lets the Application-layer cross-source builder share this one
  visitor instead of carrying a private copy of it.
- **Where it's used**: [`SpecificationComposer.Combine`](#specificationcomposer)
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/Specification.cs`), which is the
  path every [`AndSpecification`](#andspecificationtentity-tidentifiertype) and
  [`OrSpecification`](#orspecificationtentity-tidentifiertype) takes; and
  [`CrossSourceSpecification`](#crosssourcespecification)`.BuildCriteria`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Specifications/CrossSourceSpecification.cs`),
  which rebinds an optional local predicate onto the foreign-key selector's parameter before ANDing
  the two bodies.

---

### ISpecification<TEntity, TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/ISpecification.cs` · Level 1 · interface

- **What it is**: the Specification pattern interface: an encapsulated, reusable predicate that exposes
  *both* an EF-translatable expression tree (`Criteria`) and an in-memory evaluation path
  (`IsSatisfiedBy`).
- **Depends on**: [`IBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#ibaseentitytidentifiertype)
  (the `TEntity` constraint); `System.Linq.Expressions` (BCL).
- **Concept introduced, the Specification pattern.** `[Rubric §4, DDD]` assesses whether business
  rules are modelled as first-class, named domain concepts rather than scattered conditionals; here a
  query criterion *is* a domain object. `[Rubric §3, Clean Architecture]` assesses whether the domain
  expresses rules while infrastructure translates them: `Criteria` is a pure expression tree the domain
  owns, and EF Core (an outer layer) is what turns it into SQL. A **specification** is a named,
  composable query criterion: instead of scattering `Where(e => e.CreatedBy == userId)` throughout the
  codebase, you write `new OwnedByUserSpecification<...>(userId)` once and reuse it. The doc comment lists the three use sites: authorization filtering, query scoping, and
  domain validation.
- **Walkthrough**: two members, both constrained `where TEntity : IBaseEntity<TIdentifierType>` and
  `where TIdentifierType : notnull`:
  - `Expression<Func<TEntity, bool>> Criteria { get; }`, the expression tree EF
    Core translates to SQL via LINQ-to-DB. It is an *expression*, not a compiled `Func`, precisely so EF
    can inspect and translate it.
  - `bool IsSatisfiedBy(TEntity entity)`, the compiled in-memory predicate, for
    unit-testing business rules or evaluating a rule against an already-materialized entity without a
    database.
  Both members on the same type is the key insight: one specification works against both EF and
  in-memory collections, eliminating duplicate filter logic. The two can still differ on text: the
  database compares strings by its collation, the compiled predicate by ordinal value. `[Rubric §14, Testability]` (business
  rules become testable without infrastructure).
- **Where it's used**: implemented by the abstract base
  [`Specification<TEntity, TIdentifierType>`](#specificationtentity-tidentifiertype) (next section),
  which is what the composites and every module-specific specification derive from (e.g. ADC's
  [`PublicSessionStatusSpecification`](group-18-conference-application.md#publicsessionstatusspecification), `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/Specifications/PublicSessionStatusSpecification.cs`);
  taken directly as the parameter type of the combinators
  ([`AndSpecification`](#andspecificationtentity-tidentifiertype),
  [`OrSpecification`](#orspecificationtentity-tidentifiertype),
  [`NotSpecification`](#notspecificationtentity-tidentifiertype)), of the fluent
  [`SpecificationExtensions`](#specificationextensions), of the two keyset reads of
  [`IEntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](#ientityqueryservicetentity-tentitydto-tidentifiertype)
  (its list and by-id reads take it as the `Specification` property of
  [`EntityListRequest`](group-05-cqrs-pipeline.md#entitybyidrequesttentity-tidentifiertype-entitylistrequesttentity-tidentifiertype) and
  [`EntityByIdRequest`](group-05-cqrs-pipeline.md#entitybyidrequesttentity-tidentifiertype-entitylistrequesttentity-tidentifiertype)),
  and of the repository's specification-driven reads
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs`).

---

### Specification<TEntity, TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.Specifications` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/Specification.cs` · Level 2 · class (abstract)

- **What it is**: the abstract base for the Specification pattern: subclasses supply an
  `Expression<Func<TEntity, bool>>` (`Criteria`, usable in EF `Where` clauses) and inherit an in-memory
  `IsSatisfiedBy` shortcut backed by a lazy-compiled, cached delegate.
- **Depends on**: [`ISpecification<TEntity, TIdentifierType>`](#ispecificationtentity-tidentifiertype)
  (the contract it implements),
  [`IBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#ibaseentitytidentifiertype)
  (the `TEntity` constraint); `System.Linq.Expressions` (BCL).
- **Concept reinforced, the Specification pattern with expression trees.** `[Rubric §2, Design
  Patterns]` assesses whether a pattern solves a real problem rather than being pattern theater; here
  specifications solve authorization scoping and reusable query predicates without leaking logic into
  repositories. `[Rubric §4, DDD]` (domain logic as reusable, composable predicates rather than
  scattered `if`s). The pattern is dual-purpose: because `Criteria` is an expression tree (not a
  compiled delegate), EF Core can translate it to SQL, so `Where(spec.Criteria)` becomes a `WHERE` clause
  in the database; for in-memory use, `IsSatisfiedBy` compiles the same expression once and caches the
  result. One object, two evaluation modes, zero duplicate logic. The class doc states the dual purpose
  outright.
- **Walkthrough**
  - `protected Specification() { }`, a do-nothing protected constructor so only
    subclasses (and the composites below) can construct one.
  - `public abstract Expression<Func<TEntity, bool>> Criteria { get; }`,
    subclasses provide the expression tree; this is the single piece of state a concrete specification
    must define.
  - `private Func<TEntity, bool>? _compiled`, the lazily-compiled delegate,
    cached to avoid recompiling the expression tree on every `IsSatisfiedBy` call (expression compilation
    is expensive; the comment says so).
  - `public virtual bool IsSatisfiedBy(TEntity entity)`: `_compiled ??=
    Criteria.Compile();` then `return _compiled(entity);`. First call
    compiles; subsequent calls reuse the delegate. It is `virtual`, so a subclass could override it,
    though none in the workspace does.
- **Why it's built this way**: placing `Specification` in `MMCA.Common.Domain` (not Infrastructure)
  keeps query business rules in the domain layer, where they are testable without an EF context or a
  database, and the domain stays free of any EF reference (the expression tree is plain BCL). The
  per-instance compile cache pays off for a specification instance that is reused, which the
  combinators below match: they cache their composed `Criteria` per instance too.
- **Where it's used**: base class for
  [`InlineSpecification`](#inlinespecificationtentity-tidentifiertype), the composites
  [`AndSpecification`](#andspecificationtentity-tidentifiertype) /
  [`OrSpecification`](#orspecificationtentity-tidentifiertype) /
  [`NotSpecification`](#notspecificationtentity-tidentifiertype), the read-shape base
  [`QuerySpecification`](#queryspecificationtentity-tidentifiertype), the ownership filter
  [`OwnedByUserSpecification`](#ownedbyuserspecificationtentity-tidentifiertype), and every
  module-specific access-control specification. It is also the declared result of ADC's
  specification-building query handlers (for example
  [`GetPublicSessionFilterHandler`](group-18-conference-application.md#getpublicsessionfilterhandler),
  which returns `Result<Specification<Session, SessionIdentifierType>>`) and of the controllers' read
  hook, `GetReadSpecificationAsync`. Behavior is
  pinned by `MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Specifications/SpecificationTests.cs`.

---

### DomainEventDispatcher
> MMCA.Common.Application · `MMCA.Common.Application.Services.Events` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Events/DomainEventDispatcher.cs` · Level 3 · class (public sealed)

- **What it is**: the in-process implementation of
  [`IDomainEventDispatcher`](group-04-events-outbox.md#idomaineventdispatcher). It dispatches each
  event to every registered `IDomainEventHandler<T>` and, if the event also implements
  [`IIntegrationEvent`](group-04-events-outbox.md#iintegrationevent), to every registered
  [`IIntegrationEventHandler<T>`](group-04-events-outbox.md#iintegrationeventhandlerin-tintegrationevent)
  after running the event through the upcaster chain. It uses **compiled expression-tree delegates
  cached per (event type, handler interface)** to eliminate per-dispatch reflection.
- **Depends on**: [`IDomainEvent`](group-04-events-outbox.md#idomainevent),
  [`IDomainEventDispatcher`](group-04-events-outbox.md#idomaineventdispatcher),
  [`IDomainEventHandler<in TDomainEvent>`](group-04-events-outbox.md#idomaineventhandlerin-tdomainevent),
  [`IIntegrationEvent`](group-04-events-outbox.md#iintegrationevent),
  [`IIntegrationEventHandler<in TIntegrationEvent>`](group-04-events-outbox.md#iintegrationeventhandlerin-tintegrationevent),
  [`IEventUpcasterRegistry`](group-05-cqrs-pipeline.md#ieventupcasterregistry); externally
  `IServiceProvider`, `System.Linq.Expressions`, `System.Collections.Concurrent`, and `ILogger<T>`.
- **Concept introduced, compiled expression-tree delegates for handler dispatch.**
  `[Rubric §12, Performance & Scalability]` (this is the hot post-`SaveChanges` path, so reflection
  cost compounds with every event on a busy request) and `[Rubric §6, CQRS & Event-Driven]` (an event
  fans out to every registered handler in sequence, and a handler that throws stops the ones after it).
  The problem:
  `IServiceProvider.GetServices(closedHandlerType)` returns
  `object` instances, so calling the generic `HandleAsync` on them would otherwise require reflection
  on every dispatch. The solution: on first encounter of a `(eventType, handlerInterfaceType)` pair,
  `BuildInvoker` uses `Expression.Lambda` to compile a
  `Func<object, object, CancellationToken, Task>` that casts the `object` arguments to their concrete
  types and calls `HandleAsync` directly. Subsequent dispatches
  of the same pair reuse the cached delegate, with zero reflection.
- **Concept introduced, where upcasting happens on the in-process path.** The class doc states the split precisely: the *integration* branch runs the
  event through [`IEventUpcasterRegistry`](group-05-cqrs-pipeline.md#ieventupcasterregistry) first, so
  a retired contract reaches the handlers written against its successor
  ([ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html)). That also
  covers outbox rows written before an upgrade, which deserialize back into the old type. The
  `IDomainEventHandler<T>` branch is deliberately left untouched, because intra-module handlers keep
  receiving the original type and the original instance. `[Rubric §9, API & Contract Design]`: only
  the *cross-boundary* contract needs version tolerance; an in-module event has no independent
  deployment to be out of step with. The registry that performs the walk is
  [`EventUpcasterRegistry`](#eventupcasterregistry), the next section.
- **Walkthrough**
  - `_serviceProvider`, null-checked in the field initializer.
  - `_upcasterRegistry`, a `Lazy<IEventUpcasterRegistry?>` over
    `serviceProvider.GetService`, resolved on first use and cached. `GetService` rather than
    `GetRequiredService` is deliberate and documented: this
    dispatcher is constructed directly in tests and in bare providers that never called
    `AddApplication()`, and no registry simply means no upcasting rather than a startup crash.
  - `_isService`, a `Lazy<IServiceProviderIsService?>` resolved the
    same way, and `_handlerPresence`, a per-instance
    `ConcurrentDictionary<Type, bool>`. The cache is deliberately not static, because two containers
    (two hosts, or two test fixtures) can register different handler sets.
  - `HasDomainEventHandlers(Type eventType)`, public but not on the
    interface, answers whether the container registers an `IDomainEventHandler<>` closed over exactly
    that type, through `IServiceProviderIsService.IsService`, cached per type. It is
    conservative: a provider that cannot answer yields `true` (the `!= false` comparison), and the
    remarks note that an open generic registration counts as present.
  - `DispatchCache`, a **static** `ConcurrentDictionary` keyed by
    `(Type EventType, Type HandlerInterface)` whose value is the tuple
    `(Type ClosedHandlerType, Func<object, object, CancellationToken, Task> Invoker)`. Caching the
    closed handler type alongside the invoker keeps `Type.MakeGenericType` off the per-dispatch path
    (doc comment). Being static, the warmed cache is shared
    process-wide, and `ConcurrentDictionary` makes that thread-safe.
  - `DispatchAsync` null-guards the batch, then per event always dispatches to `IDomainEventHandler<>` and dispatches to `IIntegrationEventHandler<>` only when the event
    is also an `IIntegrationEvent`. The upcast happens on that
    branch: `_upcasterRegistry.Value?.UpcastToTerminal(integrationEvent) ?? integrationEvent`, and the *terminal* event's runtime type is what selects the
    handler set.
  - `DispatchToHandlersAsync` `GetOrAdd`s the cached
    `(closedHandlerType, invoker)` pair with a `static` factory
    (`static` so the lambda allocates no closure), resolves all
    handlers, and awaits each through the invoker. A `null` resolved handler is logged as a likely DI
    misconfiguration and skipped rather than throwing.
  - `BuildInvoker` closes the open handler type, finds `HandleAsync` on it and throws a named
    `InvalidOperationException` if it is missing, builds
    `((IHandler<TEvent>)handler).HandleAsync((TEvent)event, ct)` as an expression, and `Compile()`s it.
- **Why it's built this way**: the in-process half of dual dispatch
  ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)) runs the
  dispatcher after each `SaveChangesAsync` that raised events (after the commit when a transaction is
  open), so with many events per request the reflection cost would compound; the expression-tree cache makes dispatch near zero-cost after warm-up. Routing
  domain and integration events through one dispatcher rather than two keeps the in-process path
  uniform, which is precisely what lets
  [`InProcessMessageBus`](group-04-events-outbox.md#inprocessmessagebus) be a thin adapter.
- **Where it's used**: registered as the singleton `IDomainEventDispatcher`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`, beside the
  [`IEventUpcasterRegistry`](group-05-cqrs-pipeline.md#ieventupcasterregistry) registration).
  Its callers take the `IDomainEventDispatcher` interface:
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`)
  additionally type-tests for the concrete `DomainEventDispatcher` in `NeedsOutboxRow` and calls
  `HasDomainEventHandlers`, so a local (non-integration) event that no handler in this host handles
  gets no outbox row, while any other `IDomainEventDispatcher` keeps a row for every local event.
  It then hands the dispatcher
  to the internal [`InProcessDispatch`](group-04-events-outbox.md#inprocessdispatch) loop after the save
  (`DispatchUnbackedAsync` when the local events have no outbox rows, `DispatchBackedAsync` when they
  do), and that loop calls `DispatchAsync` one event at a time, with the
  [`OutboxOrigin`](group-04-events-outbox.md#outboxorigin) of the scope that saved published on the async
  flow, so a handler that opens its own scope runs as the saver's tenant and correlation id
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/InProcessDispatch.cs`); the background [`OutboxProcessor`](group-04-events-outbox.md#outboxprocessor) resolves it
  per row and re-dispatches a persisted domain event
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Dispatch.cs`);
  [`InProcessMessageBus`](group-04-events-outbox.md#inprocessmessagebus) forwards to it directly
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessMessageBus.cs`),
  and [`InProcessEventBus`](group-04-events-outbox.md#inprocesseventbus) takes it as a constructor
  dependency and passes it to the same `InProcessDispatch` loop
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessEventBus.cs`).
  Behavior is pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Events/DomainEventDispatcherTests.cs`.

---

### EventUpcasterRegistry
> MMCA.Common.Application · `MMCA.Common.Application.Services.Events` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Events/EventUpcasterRegistry.cs` · Level 3 · class (public, sealed)

- **What it is**: the default
  [`IEventUpcasterRegistry`](group-05-cqrs-pipeline.md#ieventupcasterregistry). It indexes every
  registered [`IEventUpcaster`](group-05-cqrs-pipeline.md#ieventupcaster) by the contract it consumes,
  precomputes where each upcast chain ends, and walks an incoming integration event forward to that
  terminal contract while keeping the envelope the producer stamped.
- **Depends on**: [`IEventUpcasterRegistry`](group-05-cqrs-pipeline.md#ieventupcasterregistry) (the
  interface it implements), [`IEventUpcaster`](group-05-cqrs-pipeline.md#ieventupcaster),
  [`IIntegrationEvent`](group-04-events-outbox.md#iintegrationevent),
  [`IDomainEvent`](group-04-events-outbox.md#idomainevent) (only for the `nameof` of the two envelope
  properties); `System.Collections.Concurrent` (`ConcurrentDictionary`) and `System.Reflection`
  (`PropertyInfo`) from the BCL.
- **Concept introduced, upcasting a retired event contract.** `[Rubric §6, CQRS & Event-Driven]`
  assesses how well the event model handles change over time, and `[Rubric §7, Microservices
  Readiness]` assesses whether producers and consumers can deploy independently. Both meet here. Once
  an integration event has been published, its shape is a contract: a producer that has moved to
  `FooV2` cannot assume every consumer redeployed at the same moment, and a queue can still hold `Foo`
  messages written before the change. Upcasting resolves that without a flag day. An author registers
  a small mapper that converts `Foo` into `FooV2`
  (`services.AddEventUpcaster<Foo, FooV2, FooUpcaster>()`, `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Extensibility.cs`), and
  this registry converts on the way in so that exactly one handler shape exists in the codebase, the
  newest one. Registrations compose: V1 to V2 plus V2 to V3 delivers a V1 message to the V3 handler.
  `[Rubric §15, Best Practices & Code Quality]` covers the failure model: a bad registration graph is
  a programming error, so it throws at construction naming the offenders instead of returning a
  [`Result`](group-01-result-error-handling.md#result); the class remarks call that the
  permission-registry precedent, and note that because the graph is static once DI is built, terminal
  types are resolved once here rather than per message.
- **Walkthrough**
  - **State.** `EnvelopeProperties`
    (`static ConcurrentDictionary<Type, (PropertyInfo? MessageId, PropertyInfo? DateOccurred)>`) caches the two writable envelope handles per upcast target type, so a chain pays the
    reflection lookup once per contract for the life of the process. `_bySourceType`
    (`Dictionary<Type, IEventUpcaster>`) is the index the walk follows, and `_terminalTypes`
    (`Dictionary<Type, Type>`) is the precomputed answer to "where does this chain end".
  - **Constructor**. After `ArgumentNullException.ThrowIfNull(upcasters)` it makes
    one pass over the registrations, collecting *all* offenders instead of failing on the first: an
    upcaster whose `SourceType == TargetType` is rejected as mapping a type onto itself, a
    second upcaster claiming an already-claimed source is rejected as a duplicate naming both
    contenders, and anything else is indexed. If the offender list is non-empty it
    throws one `InvalidOperationException` joining every message and restating the rule, "exactly one
    upcaster may claim a source contract, and it must produce a different one". Only then
    is `BuildTerminalTypes` run, so cycle detection sees an already-validated graph.
  - `BuildTerminalTypes` walks each source forward, carrying a `visited` set and
    a `chain` list for the error message. Each hop advances by the upcaster's `TargetType`; a type that fails to enter `visited` means the ladder came back on itself, and the throw
    renders the whole chain as `A -> B -> C -> A`. The doc explains why a
    repeat is unambiguously a cycle rather than a diamond: the constructor already rejected duplicate
    sources, so the graph is functional (one outgoing edge per node). The final type reached is stored
    as that source's terminal.
  - `HasUpcasterFor(Type)` is a plain containment check on `_bySourceType`, and
    `ResolveTerminalType(Type)` is a dictionary read that **falls back to the type itself**, so an unregistered contract is its own terminal. That identity behavior is what lets the
    rest of the framework depend on the registry unconditionally.
  - `UpcastToTerminal(IIntegrationEvent)` is the hot path. It walks while a source has an
    upcaster, rejects a `null` return with an `InvalidOperationException` naming the offending
    upcaster, stamps the envelope, and then advances `currentType` by the
    upcaster's **declared** `TargetType`, not the runtime type of what was returned. The
    comment says why that matters: the constructor's acyclicity check was computed over
    declared types, so following declared types is what bounds this loop. With no registration at all,
    the loop never runs and the input instance is returned unchanged.
  - `PreserveEnvelope` is the correctness detail. It pulls the cached `MessageId` and
    `DateOccurred` handles for the produced type (keyed on `target.GetType()`), then copies
    both values from the pre-hop instance onto the new one. `Writable` is the
    filter that caches a handle only when `CanWrite` is true, so a target that does not expose the
    property simply gets nothing written rather than throwing. Both properties are `init`-only on
    [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent)
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/DomainEvents/BaseDomainEvent.cs`), which
    reflection can still set.
  - `Describe` renders a type or an upcaster instance as its `FullName`, which is what
    makes every one of the exception messages above name real types.
- **Why it's built this way**: [ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html)
  records the registration model, and the `AddEventUpcaster` remarks restate the policy it implements:
  a breaking event-shape change is a NEW event type plus a consumer-side upcaster.
  Envelope preservation is deliberately the registry's
  job rather than the upcaster author's (class remarks): an upcaster maps
  payload fields only, and
  consumer-side inbox deduplication is keyed on the `MessageId` the producer published
  ([ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)), so leaving the
  copy to each author would make dedup depend on every author remembering. Making it automatic also
  makes it idempotent: an author who does copy the envelope just gets the same values written twice,
  which
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Events/EventUpcasterRegistryTests.cs`
  pins.
- **Where it's used**: registered unconditionally as a singleton by `AddApplication`
  (`services.TryAddSingleton<IEventUpcasterRegistry, EventUpcasterRegistry>()`, `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`), and populated by each `AddEventUpcaster<TSource, TTarget, TUpcaster>()`
  call, which appends the upcaster through `TryAddEnumerable`. Both delivery paths consume
  it: the
  in-process branch of [`DomainEventDispatcher`](#domaineventdispatcher)
  (resolved through a `Lazy<IEventUpcasterRegistry?>`, so a host without one still works) and the
  broker-side
  [`UpcastingIntegrationEventConsumer<TEvent>`](group-14-module-system-composition.md#upcastingintegrationeventconsumertevent)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/UpcastingIntegrationEventConsumer.cs`),
  which probes with `HasUpcasterFor` and walks with `UpcastToTerminal`.
  [`EventUpcasterStartupValidator`](group-14-module-system-composition.md#eventupcasterstartupvalidator)
  exists purely to force construction at host start
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/EventUpcasterStartupValidator.cs`
  calls `ResolveTerminalType` for that side effect), so a broken graph fails the host rather than the
  first message. Behavior is pinned by
  [`EventUpcasterRegistryTests`](group-29-testing-infrastructure.md#per-project-test-rollup)
  (identity, chain walking, envelope preservation, and one test per constructor rejection).
- **Caveats / not-in-source**: the walk trusts declared types. An upcaster that returns an instance
  whose runtime type is not its declared `TargetType` still advances the walk by the declared type, and
  the envelope stamp is looked up by the runtime type, so the two can disagree; nothing in this class
  verifies the returned instance's type. Envelope stamping is also silently a no-op for a target that
  exposes no writable `MessageId`/`DateOccurred` (`Writable`).

---

### InlineSpecification<TEntity, TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.Specifications` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/Specification.cs` · Level 3 · class (sealed)

- **What it is**: a specification built from an *already-composed* `Criteria` expression, rather than
  from a fixed, hand-written specification subclass. It lets code that constructs a predicate
  dynamically (notably the cross-source filter built by
  [`CrossSourceSpecification`](#crosssourcespecification), below) hand that expression back as a
  first-class `Specification` without declaring a one-off class.
- **Depends on**: [`Specification<TEntity, TIdentifierType>`](#specificationtentity-tidentifiertype)
  (base class), [`ISpecification<TEntity, TIdentifierType>`](#ispecificationtentity-tidentifiertype)
  (via the base), [`IBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#ibaseentitytidentifiertype)
  (the `TEntity` constraint); `System.Linq.Expressions` (BCL).
- **Concept reinforced, a wrapper specification.** The composites
  ([`AndSpecification`](#andspecificationtentity-tidentifiertype) and siblings) build *new* trees from
  existing specs; `InlineSpecification` instead adopts a tree someone else built. This is the small
  extension point that lets a dynamic, runtime-assembled predicate participate in the same
  `Where(spec.Criteria)` / `IsSatisfiedBy` machinery every other specification uses.
- **Walkthrough**: a one-member sealed class with a primary constructor:
  - `InlineSpecification(Expression<Func<TEntity, bool>> criteria)`, the
    primary-constructor parameter is the pre-built criteria. Its doc comment
    states the caller's obligation: the expression must be EF-translatable to be usable in a DB query.
  - `public override Expression<Func<TEntity, bool>> Criteria { get; } = criteria ?? throw new ArgumentNullException(nameof(criteria));`, the inherited abstract `Criteria` is satisfied by a get-only
    auto-property initialized once (and null-guarded) from the constructor argument; `IsSatisfiedBy` is
    inherited unchanged from the base, so the lazy-compiled in-memory path works too.
- **Why it's built this way**: without it, every helper that assembles a predicate at runtime would have
  to emit a bespoke `Specification` subclass per call site; a single sealed wrapper keeps that machinery
  to one type. It lives in `MMCA.Common.Domain` alongside the base and composites so the whole
  Specification family stays in the domain layer, while the Application layer builds on top of it
  ([ADR-018](https://ivanball.github.io/docs/adr/018-polyglot-persistence.html)'s polyglot model is what
  makes that composition necessary).
- **Where it's used**: returned by
  [`CrossSourceSpecification`](#crosssourcespecification)`.BuildAsync` to wrap the
  `localPredicate AND principalKeys.Contains(fk)` expression it assembles
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Specifications/CrossSourceSpecification.cs`);
  by Common's own scope composition
  ([`ChangeFeedSpecification`](#changefeedspecificationtentity-tidentifiertype),
  [`EntityScope`](group-05-cqrs-pipeline.md#entityscope) and `GetRemovedEntitiesHandler`, which wrap a
  caller's `Criteria` before ANDing it);
  and, across ADC Conference, by the filter handlers that resolve ids first (from a join table or the
  published events) and then wrap the resulting `ids.Contains(x.Id)` predicate, for example
  [`GetSessionsBySpeakerFilterHandler`](group-18-conference-application.md#getsessionsbyspeakerfilterhandler)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/GetSessionsBySpeakerFilter/GetSessionsBySpeakerFilterHandler.cs`),
  [`GetSpeakersByEventFilterHandler`](group-18-conference-application.md#getspeakersbyeventfilterhandler)
  (`.../Speakers/UseCases/GetSpeakersByEventFilter/GetSpeakersByEventFilterHandler.cs`), and
  [`GetPublicSpeakerFilterHandler`](group-18-conference-application.md#getpublicspeakerfilterhandler)
  (`.../Speakers/UseCases/GetPublicSpeakerFilter/GetPublicSpeakerFilterHandler.cs`); and by
  [`PublicConferenceVisibility`](group-18-conference-application.md#publicconferencevisibility) for its
  event-scope id list (`.../Common/PublicConferenceVisibility.cs`).
  [`PublicReadScope`](group-20-conference-api-grpc.md#publicreadscope) uses it for the opposite case, a
  match-nothing specification when a public filter could not be built. Other callers wrap a short
  predicate inline: ADC's [`ConferenceMcpReader`](group-20-conference-api-grpc.md#conferencemcpreader)
  (sessions of one event), [`BookmarksController`](group-22-engagement-module.md#bookmarkscontroller)
  (one user's change feed) and
  [`UserListEntityQueryService`](group-24-identity-module.md#userlistentityqueryservice) (the signed-in
  filter), and Store's `StorefrontProductsSpecification`, which ANDs one per storefront filter.

---

### QuerySpecification<TEntity, TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.Specifications` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/QuerySpecification.cs` · Level 3 · class (abstract)

- **What it is**: a [`Specification`](#specificationtentity-tidentifiertype) that carries the rest of a
  read's shape alongside its predicate: eager-load paths, ordering, paging, tracking, and whether
  soft-deleted rows are in scope. A repository can then serve a whole query from one object
  (`ListAsync(spec)`) instead of the caller threading five loose arguments through every layer.
- **Depends on**: [`Specification<TEntity, TIdentifierType>`](#specificationtentity-tidentifiertype)
  (base class), [`OrderExpression`](#orderexpression) (the ordering list),
  [`IBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#ibaseentitytidentifiertype)
  (the `TEntity` constraint); `System.Linq.Expressions` (BCL).
- **Concept introduced, the specification as the whole read, not just the predicate.** `[Rubric §4,
  DDD]` and `[Rubric §5, Vertical Slice]` both apply: a named class such as
  `RecentOpenTicketsSpecification` encodes the filter, the includes, the ordering and the page in one
  domain object that the application layer passes around as a value, instead of a handler assembling
  five arguments at every call site. The class doc carries the canonical example. `[Rubric §11, Security]` covers the soft-delete opt-in: bringing
  deleted rows into scope drops the named `SoftDelete` filter and **only** that one, so the tenant
  filter stays in force and a specification asking for deleted rows can never reach another tenant's
  data (enforced repository-side in `EFReadRepository.BaseQueryFor`).
- **Walkthrough**: state is exposed read-only and assembled through protected builders a derived
  specification calls from its constructor.
  - Backing fields `_orderBy` and `_includePaths` with the read-only projections
    `IReadOnlyList<OrderExpression> OrderBy` and `IReadOnlyList<string> IncludePaths`,
    so a caller reads the shape through read-only interfaces (`QuerySpecificationTests.cs` asserts
    that the returned values are assignable to them).
  - `int? Skip` / `int? Take`, null when the specification does not page.
  - `bool AsTracking`, defaulting to `false`: the doc states the rule, a specification-driven
    read is a read.
  - `bool IgnoreQueryFilters`, defaulting to `false`, the soft-delete opt-in described above.
  - `protected void AddOrderBy<TKey>(Expression<Func<TEntity, TKey>> keySelector, bool descending =
    false)`: null-guards the selector and appends an [`OrderExpression`](#orderexpression). Call order is application order.
  - `protected void AddInclude(string path)`: ignores blank paths and refuses
    to add the same path twice, compared with `StringComparer.Ordinal`.
  - `protected void ApplyPaging(int skip, int take)`: both values are floored at zero, so a negative offset or size degrades to "from the start" / "no rows" instead of
    throwing inside the provider.
  - `protected void WithTracking()` and `protected void WithSoftDeleted()`, the two
    opt-ins, each one line.
- **Why it's built this way**: the base chain is deliberately `QuerySpecification -> Specification`, because the `SpecificationsDoNotNavigateToOtherEntities` fitness rule keys on that
  base-type prefix and on a property literally named `Criteria`, so a query specification is analyzed by
  exactly the same rule as a plain one, so the richer shape is no escape hatch of its own from
  the cross-source convention (`[Rubric §34, Architecture Governance & Documentation]`: the convention
  is machine-checked, not just written down). The rule has the same limit for both: it skips a
  specification with no parameterless constructor, and every production query specification in the
  workspace takes constructor arguments, so none of them is inspected.
- **Where it's used**: read by
  [`SpecificationEvaluator`](group-07-persistence-ef-core.md#specificationevaluator), which pattern-matches
  a plain `ISpecification` against this type and, when it matches,
  applies the includes, the ordering chain and the `Skip`/`Take` window.
  The count read passes `applyShape: false` so a count never joins in includes or pages; `QueryFor`
  and the keyset page read pass it too, because ordering and paging belong to what is composed on top
  (`QueryFor` then adds the includes back on their own). The tracking and soft-delete flags are
  consumed one level up, in `EFReadRepository.BaseQueryFor`, which chooses `Table` vs
  `TableNoTracking` and drops the named soft-delete filter
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs`).
  A generic list read uses it too:
  [`EntityQueryService`](#entityqueryservicetentity-tentitydto-tidentifiertype) starts from `QueryFor`
  and takes the specification's `OrderBy` as the default ordering. Concrete ones include
  [`ChangeFeedSpecification`](#changefeedspecificationtentity-tidentifiertype) in Common,
  `NewestRosterTicketSpecification` and `AttendeeKeysetSpecification` in ADC, and
  `StorefrontProductsSpecification` in Store. Behavior is pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Specifications/QuerySpecificationTests.cs`,
  including the defaults and the fact that an unshaped one still composes like any other specification.
  One that carries any shape does not: `And`, `Or` and `Not` refuse it (see
  [`SpecificationComposer`](#specificationcomposer)).

---

### SpecificationComposer
> MMCA.Common.Domain · `MMCA.Common.Domain.Specifications` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/Specification.cs` · Level 4 · class (internal, static)

- **What it is**: the shared body of the boolean composers. Two generic methods that merge two
  criteria lambdas into one, or negate a single one, without ever emitting an
  `InvocationExpression`, plus a guard (`RejectShaped`) that refuses a shaped query specification
  before any composition happens.
- **Depends on**: [`ISpecification<TEntity, TIdentifierType>`](#ispecificationtentity-tidentifiertype)
  (its arguments), [`QuerySpecification<TEntity, TIdentifierType>`](#queryspecificationtentity-tidentifiertype)
  (the type `RejectShaped` tests for), [`ParameterReplacer`](#parameterreplacer) (the rebind),
  [`IBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#ibaseentitytidentifiertype)
  (the `TEntity` constraint); `System.Linq.Expressions` (BCL).
- **Concept introduced, one composition algorithm instead of three copies.** `[Rubric §15,
  Best Practices & Code Quality]` assesses whether a rule with a subtle correctness argument is written once. And,
  Or and Not differ by exactly one expression node, so a per-combinator copy of the parameter-rebinding
  logic would be three places the `Expression.Invoke` mistake could come back. Collapsing them into
  `Combine` (parameterized by the binary-operator factory) and `Negate` leaves one implementation to
  reason about and one to test. The type doc names the invariant it
  guarantees: the composed tree contains no `InvocationExpression`.
- **Walkthrough**
  - `RejectShaped<TEntity, TIdentifierType>(spec, parameterName)`: the
    composed specification is criteria-only, so a
    [`QuerySpecification`](#queryspecificationtentity-tidentifiertype) carrying includes, ordering,
    paging, tracking or soft-delete scope would silently lose that shape. The guard throws an
    `ArgumentException` naming the offending parameter when the argument is a
    `QuerySpecification` and the private `HasShape` check finds a non-empty `OrderBy` or
    `IncludePaths`, a `Skip` or `Take`, `AsTracking`, or `IgnoreQueryFilters`. An unshaped query
    specification, or any other `ISpecification`, is returned unchanged. The message tells the caller to
    compose the predicates inside the query specification's own `Criteria` instead.
  - `Combine<TEntity, TIdentifierType>(spec1, spec2, Func<Expression, Expression, BinaryExpression>
    combine)`: null-guards both specifications, takes the
    **left** lambda's parameter as the one both sides will share, rebinds the right body onto
    it with [`ParameterReplacer`](#parameterreplacer)`.Replace`, applies the caller's operator
    factory to the two bodies, and re-wraps the result as
    `Expression.Lambda<Func<TEntity, bool>>(body, parameter)`. The operator factory is how one
    method serves both `Expression.AndAlso` and `Expression.OrElse`.
  - `Negate<TEntity, TIdentifierType>(spec)`: null-guards, then
    wraps the inner body in `Expression.Not` while **keeping the inner lambda's own parameter**. There is nothing to rebind with one operand, so no visitor runs at all.
- **Why it's built this way**: `internal` and `static`, because it is a composition mechanism rather
  than a domain concept; the three public combinators are the vocabulary a caller sees. The
  composition itself adds only nodes a LINQ provider can translate, so a composed tree is as
  translatable as the criteria it was built from, which is the property the whole family depends on.
- **Where it's used**: from the constructors and cached `Criteria` getters of
  [`AndSpecification`](#andspecificationtentity-tidentifiertype),
  [`OrSpecification`](#orspecificationtentity-tidentifiertype) and
  [`NotSpecification`](#notspecificationtentity-tidentifiertype): each runs its
  argument(s) through `RejectShaped` once at construction. The no-`Invoke` guarantee is
  pinned directly by
  `MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Specifications/SpecificationTests.cs` (one test per
  combinator plus a nested composition), and the same file pins the single-parameter property and the
  shaped-specification refusals.

---

### OwnedByUserSpecification<TEntity, TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.Specifications` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/OwnedByUserSpecification.cs` · Level 4 · class (sealed)

- **What it is**: the framework's one reusable ownership filter. It restricts a query to the rows a
  single user created, using the `CreatedBy` audit field as the ownership marker, so a "my own records"
  read (an attendee seeing only the answers they submitted) is one specification instance rather than a
  hand-written `Where` per controller.
- **Depends on**: [`Specification<TEntity, TIdentifierType>`](#specificationtentity-tidentifiertype)
  (base class),
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)
  (the `TEntity` constraint, which is what supplies `CreatedBy`),
  and the solution-wide `UserIdentifierType` alias (`int`, declared at
  `MMCA.Common/Source/Core/MMCA.Common.Domain/GlobalUsings.IdentifierType.cs` and linked into every
  project, see the primer's identifier-alias convention); `System.Linq.Expressions` (BCL).
- **Concept introduced, row-level authorization as a query predicate.** `[Rubric §11, Security]`
  assesses whether authorization is enforced where the data is fetched rather than after the fact:
  because this is a `Criteria` expression, the ownership test becomes part of the SQL `WHERE` clause, so
  rows the caller may not see are never materialized and cannot leak through a projection, a count, or a
  paging total. `[Rubric §12, Performance & Scalability]` is the same fact read the other way: filtering
  at the store means the page size bounds the owner's rows, not the whole table. The complementary half
  of the pattern lives at the call site: a caller holding a bypass role simply does not build the
  specification (the class doc spells that out).
- **Walkthrough**: a sealed primary-constructor subclass, `OwnedByUserSpecification<TEntity,
  TIdentifierType>(UserIdentifierType userId)`:
  - `public UserIdentifierType UserId { get; } = userId;`, the owning
    user's id kept as a readable property rather than a captured constructor parameter, so a caller (or
    a test) can assert what the specification is scoped to.
  - `public override Expression<Func<TEntity, bool>> Criteria => e => e.CreatedBy == UserId;`, the whole rule: one equality node over the audit column. It is
    an expression-bodied property, so a fresh tree is built per `get`, and `IsSatisfiedBy` comes free
    from the base class's lazy-compiled path.
  - The generic constraint is deliberate. `where TEntity : AuditableBaseEntity<TIdentifierType>` pins the constraint to the concrete base class rather than the
    `IAuditableEntity` interface: the remarks explain that a member
    access declared on an interface is not guaranteed to map to the entity's audit column, and the
    criteria has to stay EF-translatable. `CreatedBy` itself is declared `virtual` with a private setter
    on the base (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`) and is
    stamped by the infrastructure layer, never by the caller.
- **Why it's built this way**: ownership is already recorded by the framework's audit-field convention
  (see the primer's soft-delete + audit section), so the cheapest correct ownership filter is a
  predicate over that existing column: no extra `OwnerId` property per entity, no per-module duplicate
  of the same `Where`. Keeping it in `MMCA.Common.Domain` next to the base and the combinators means it
  composes with them ([`NotSpecification`](#notspecificationtentity-tidentifiertype) inverts it,
  [`AndSpecification`](#andspecificationtentity-tidentifiertype) narrows it further) with no extra
  machinery.
- **Where it's used**: ADC Conference's
  [`QuestionAnswersControllerBase`](group-20-conference-api-grpc.md#questionanswerscontrollerbasetanswer-tanswerdto-tidentifiertype-tbatchaddcommand-tupdatecommand-tremovecommand)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Questions/QuestionAnswersControllerBase.cs`),
  the shared base of
  [`SessionQuestionAnswersController`](group-20-conference-api-grpc.md#sessionquestionanswerscontroller)
  (BR-9) and
  [`EventQuestionAnswersController`](group-20-conference-api-grpc.md#eventquestionanswerscontroller)
  (BR-8). It overrides the framework's read hook, `GetReadSpecificationAsync`, and builds the
  specification there through
  [`OwnershipHelper`](group-08-auth.md#ownershiphelper)`.GetOwnershipSpecification` for every
  non-organizer caller, so every read action (list, paged, lookup, by-id, export) is scoped from one
  place and another attendee's answer is a 404 rather than a redacted record. Its `ReadMineAsync` builds
  one directly for the caller's own answers, whatever the caller's role. No other production code in
  the workspace constructs it. Behavior is pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Specifications/OwnedByUserSpecificationTests.cs`,
  which asserts not only the in-memory outcome but the *shape* of the expression (an
  `Equal` binary node whose left side is a `MemberExpression` for `CreatedBy` over the lambda parameter), which is exactly what keeps it translatable, plus the
  queryable-filtering case.
- **Caveats / not-in-source**: the ADC hook returns `null` (no scope) for two different callers, an
  organizer and a non-organizer whose owner claim cannot be resolved. Only the first may read
  unscoped, so the list, paged, lookup and by-id actions first run a fail-closed gate,
  `RequireResolvableOwner`, that answers 403 for the second. The export has its own gate,
  `AuthorizeExport`, which admits only an organizer. A controller that builds this specification from a claim needs the same gate.

---

### AndSpecification<TEntity, TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.Specifications` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/Specification.cs` · Level 5 · class (sealed)

- **What it is**: a **composite combinator** that ANDs two specifications into a new one whose `Criteria`
  is satisfied only when both children are. Its siblings
  [`OrSpecification`](#orspecificationtentity-tidentifiertype) and
  [`NotSpecification`](#notspecificationtentity-tidentifiertype) share the identical shape and differ
  only in the composer call they make, so this section teaches the mechanism once and those two
  cross-reference it.
- **Depends on**: [`Specification<TEntity, TIdentifierType>`](#specificationtentity-tidentifiertype)
  (base class), [`ISpecification<TEntity, TIdentifierType>`](#ispecificationtentity-tidentifiertype)
  (the two constructor parameters),
  [`SpecificationComposer`](#specificationcomposer) (the merge),
  [`IBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#ibaseentitytidentifiertype)
  (the `TEntity` constraint); `System.Linq.Expressions` (BCL).
- **Concept introduced, composing by parameter substitution rather than invocation.** `[Rubric §8,
  Data Architecture]` assesses whether query predicates reach the database rather than filtering
  in-memory after a full load, and `[Rubric §7, Microservices Readiness]` covers the engine-portability
  half. The remarks state the whole argument: the two criteria are merged by
  **parameter substitution** (see [`ParameterReplacer`](#parameterreplacer)), the right-hand body is
  rebound onto the left-hand lambda's parameter, and the two bodies are joined with
  `Expression.AndAlso`, giving a tree indistinguishable from a hand-written predicate. It deliberately
  does **not** use `Expression.Invoke`, which leaves an `InvocationExpression` in the composed tree
  that every reader of that tree has to unwrap. The class doc gives the reason as Cosmos refusing to
  translate one; EF Core 10 unwraps an invoked lambda on SQL Server and Cosmos alike, so the
  substitution keeps the tree simple rather than preventing a translation failure there.
- **Walkthrough**: a sealed primary-constructor subclass taking two `ISpecification`s, with four members:
  - `_spec1` and `_spec2`, private readonly fields initialized from the constructor
    parameters through `SpecificationComposer.RejectShaped(spec1, nameof(spec1))`, so a
    `QuerySpecification` carrying includes, ordering, paging, tracking or soft-delete scope throws an
    `ArgumentException` at construction instead of having that shape silently dropped (see
    [`SpecificationComposer`](#specificationcomposer)).
  - `private Expression<Func<TEntity, bool>>? _criteria`, the per-instance cache.
  - `public override Expression<Func<TEntity, bool>> Criteria => _criteria ??=
    SpecificationComposer.Combine<TEntity, TIdentifierType>(_spec1, _spec2, Expression.AndAlso)`. The `??=` is the second half of the remarks: rebuilding the whole tree on
    **every** `Criteria` read would repeat that work at least once per request, so the composed
    expression is built once per instance. Each instance still owns its own cache, so two separately
    constructed composites never share a tree.
- **Why it's built this way**: combinators let query callers compose access rules without the query
  service knowing the predicate internals, and composing at the *expression-tree* level (not by
  combining compiled `Func`s) preserves database translation throughout the composition. Keeping it
  `sealed` signals it is a leaf implementation, not meant for further subclassing.
- **Where it's used**: it is the one combinator with production call sites. Common constructs it
  directly in [`ChangeFeedSpecification`](#changefeedspecificationtentity-tidentifiertype),
  [`EntityScope`](group-05-cqrs-pipeline.md#entityscope)`.ById` and
  [`GetRemovedEntitiesHandler`](group-05-cqrs-pipeline.md#getremovedentitieshandlertentity-tentitydto-tidentifiertype),
  each time over `InlineSpecification` wrappers. The apps reach it through the fluent
  [`SpecificationExtensions`](#specificationextensions)`.And`. ADC's [`SessionsController`](group-20-conference-api-grpc.md#sessionscontroller) ANDs the
  public-session filter with the speaker-scoped filter when a `SpeakerId` filter is present
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionsController.cs`; the
  composite then travels as the `Specification` of the list request) and
  [`SpeakersController`](group-20-conference-api-grpc.md#speakerscontroller) does the same for its own
  public/event-filtered pair (`.../Controllers/Speakers/SpeakersController.cs`);
  [`ConferenceMcpReader`](group-20-conference-api-grpc.md#conferencemcpreader) chains three for a
  speaker's public sessions at one event;
  [`UserListEntityQueryService`](group-24-identity-module.md#userlistentityqueryservice) ANDs a
  signed-in filter onto the caller's scope; ADC's
  [`PublicConferenceVisibility`](group-18-conference-application.md#publicconferencevisibility) ANDs the
  shared status allow-list with an id-list
  [`InlineSpecification`](#inlinespecificationtentity-tidentifiertype) when resolving eligible session
  ids
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Common/PublicConferenceVisibility.cs`).
  In Store, `ReviewsController`, `ProductReviewChangedHandler` and `StorefrontProductsSpecification`
  compose with it.
  Combinator behavior (the semantics, the build-once property, the null-argument guard) is pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Specifications/SpecificationTests.cs`.

---

### NotSpecification<TEntity, TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.Specifications` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/Specification.cs` · Level 5 · class (sealed)

- **What it is**: the negating composite combinator: it wraps a single specification and satisfies its
  `Criteria` when the child does *not*. Same shape as
  [`AndSpecification`](#andspecificationtentity-tidentifiertype) (read that section for the
  substitution-over-invocation argument); it just takes one child instead of two.
- **Depends on**: same as `AndSpecification`, but its constructor takes a single
  [`ISpecification<TEntity, TIdentifierType>`](#ispecificationtentity-tidentifiertype).
- **Walkthrough**: a `_spec` field initialized through `SpecificationComposer.RejectShaped(spec,
  nameof(spec))`, so a shaped `QuerySpecification` is refused at construction with an
  `ArgumentException`; a `_criteria` cache field; and the getter
  `Criteria => _criteria ??= SpecificationComposer.Negate<TEntity, TIdentifierType>(_spec)`.
  [`Negate`](#specificationcomposer) wraps the inner body in `Expression.Not` and reuses the inner
  lambda's own parameter, so no rebinding is needed and no `Expression.Invoke` appears (doc comment). `sealed`.
- **Where it's used**: "exclude this set" predicates, composed with the other combinators and passed as
  a read's specification. No production call site in the workspace today; it
  is exercised by `MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Specifications/SpecificationTests.cs`
  (alone, nested inside a composition, and for the invocation-freedom and build-once properties), and
  wrapping the ownership filter in `OwnedByUserSpecificationTests.cs`.

---

### OrSpecification<TEntity, TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.Specifications` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/Specification.cs` · Level 5 · class (sealed)

- **What it is**: the disjunctive composite combinator: it ORs two specifications so its `Criteria` is
  satisfied when either child is. Structurally identical to
  [`AndSpecification`](#andspecificationtentity-tidentifiertype) (read that section for the mechanism);
  it differs by one argument to the composer.
- **Depends on**: identical to `AndSpecification`.
- **Walkthrough**: the `_spec1` and `_spec2` fields, each initialized through
  `SpecificationComposer.RejectShaped` (a shaped `QuerySpecification` throws `ArgumentException` at
  construction), the `_criteria` cache field and the getter
  `Criteria => _criteria ??= SpecificationComposer.Combine<TEntity, TIdentifierType>(_spec1, _spec2,
  Expression.OrElse)`, the And getter with `Expression.OrElse` (a short-circuiting logical
  OR) in place of `Expression.AndAlso`. `sealed`.
- **Where it's used**: "admin or owner" access patterns where either condition grants access, composed
  with the other combinators and passed as a read's specification. No
  production call site in the workspace today; it is exercised by
  `MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Specifications/SpecificationTests.cs`, including the
  invocation-freedom and build-once cases, and by the allocation benchmark that composes And over Or
  (`MMCA.Common/Tests/Performance/MMCA.Common.Benchmarks/SpecificationBenchmarks.cs`).

---

### SpecificationExtensions
> MMCA.Common.Domain · `MMCA.Common.Domain.Specifications` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/SpecificationExtensions.cs` · Level 6 · class (public, static)

- **What it is**: the fluent face of the three combinators. `And`, `Or` and `Not` as extension members
  on any [`ISpecification<TEntity, TIdentifierType>`](#ispecificationtentity-tidentifiertype), so a
  composed predicate reads left to right instead of inside out.
- **Depends on**: [`ISpecification<TEntity, TIdentifierType>`](#ispecificationtentity-tidentifiertype)
  (the receiver), [`AndSpecification`](#andspecificationtentity-tidentifiertype) /
  [`OrSpecification`](#orspecificationtentity-tidentifiertype) /
  [`NotSpecification`](#notspecificationtentity-tidentifiertype) (the return types),
  [`IBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#ibaseentitytidentifiertype)
  (the `TEntity` constraint).
- **Concept introduced, the C# `extension(T)` block.** The whole class body is a single
  `extension<TEntity, TIdentifierType>(ISpecification<TEntity, TIdentifierType> specification)` block carrying its own generic constraints, with the three members
  declared inside it as ordinary instance-looking methods. This is the extension-member syntax the
  workspace prefers (see the primer's `extension(T)` note): the receiver is named once on the
  block rather than repeated as a `this` parameter on every method, and the constraints are stated
  once. `[Rubric §15, Best Practices & Code Quality]` (assesses idiomatic use of current language
  features).
- **Walkthrough**: three members, each a thin factory that null-guards the receiver (and the argument,
  where there is one) before constructing the corresponding combinator.
  - `And(ISpecification<TEntity, TIdentifierType> other)` returning
    `AndSpecification<TEntity, TIdentifierType>`.
  - `Or(ISpecification<TEntity, TIdentifierType> other)` returning
    `OrSpecification<TEntity, TIdentifierType>`.
  - `Not()` returning `NotSpecification<TEntity, TIdentifierType>`.
  Note the return types are the **concrete** combinators, not `ISpecification`, so a fluent chain keeps
  composing without a cast.
- **Why it's built this way**: the class doc contrasts the two spellings directly, nested
  constructors versus the fluent chain, and closes with the performance note that follows from the
  combinators' per-instance caching: hold on to the composed specification (a field, a local) rather
  than rebuilding it per request if the composition itself is on a hot path.
- **Where it's used**: `And` is the spelling every production composition in ADC and Store uses (Common's
  own three call the constructor, see [`AndSpecification`](#andspecificationtentity-tidentifiertype)).
  ADC's [`SessionsController`](group-20-conference-api-grpc.md#sessionscontroller) writes
  `publicSpecification.And(speakerSpecification)`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionsController.cs`),
  [`SpeakersController`](group-20-conference-api-grpc.md#speakerscontroller) writes
  `publicSpecification.And(eventSpecification)` (`.../Controllers/Speakers/SpeakersController.cs`), and
  [`PublicConferenceVisibility`](group-18-conference-application.md#publicconferencevisibility) chains
  `.And(new InlineSpecification<Session, SessionIdentifierType>(...))`
  (`.../Common/PublicConferenceVisibility.cs`). The two controllers guard the null case first (a
  privileged reader has no public specification), because the
  extension throws on a null receiver. `Or` and `Not` have no production call site today. The whole
  fluent surface is exercised by
  `MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Specifications/SpecificationTests.cs`, including the
  left-to-right chain and the null-argument guards.

---

### CrossSourceSpecification
> MMCA.Common.Application · `MMCA.Common.Application.Specifications` · `MMCA.Common/Source/Core/MMCA.Common.Application/Specifications/CrossSourceSpecification.cs` · Level 8 · class (public, static)

- **What it is**: a static helper that builds a specification filtering a *dependent* entity by a
  condition on a **cross-source principal** it references by foreign key. Its single public method,
  `BuildAsync`, resolves the matching principal keys first (a scalar projection query against the
  principal's own data source) and returns an
  [`InlineSpecification`](#inlinespecificationtentity-tidentifiertype) whose criteria is the
  engine-portable `localPredicate AND principalKeys.Contains(dependent.ForeignKey)`.
- **Depends on**: [`InlineSpecification<TEntity, TIdentifierType>`](#inlinespecificationtentity-tidentifiertype)
  and [`Specification<TEntity, TIdentifierType>`](#specificationtentity-tidentifiertype) (the return
  type), [`ParameterReplacer`](#parameterreplacer) (the shared rebind visitor, reached through
  `InternalsVisibleTo`), [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) with
  `GetReadRepository<,>` / `GetProjectedAsync` (G07) to query the principal source,
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)
  (the `TPrincipal` constraint) and
  [`IBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#ibaseentitytidentifiertype)
  (the `TDependent` constraint); `System.Linq.Expressions` (BCL).
- **Concept introduced, cross-source filtering under polyglot persistence `[Rubric §8, Data
  Architecture]`.** In a database-per-service
  ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)) or polyglot
  ([ADR-018](https://ivanball.github.io/docs/adr/018-polyglot-persistence.html)) setup an entity and a
  related entity can live in *different physical data sources* (e.g. a Cosmos-stored `Session`
  referencing a SQL-Server `Event`). A query cannot join across physical sources, so a predicate that
  *navigates*, `s => s.Event.IsPublished`, is not translatable: on every engine,
  [`CrossDataSourceDegradeConvention`](group-07-persistence-ef-core.md#crossdatasourcedegradeconvention)
  removes a navigation to an entity of another physical source from the model.
  The engine-portable alternative is **resolve-then-filter-by-FK**: read the principal keys that satisfy
  the condition from the principal's own source, then filter the dependent by `foreignKey IN (those
  keys)`, which every provider translates (SQL `IN`, Cosmos `ARRAY_CONTAINS`). The convention is enforced
  by the opt-in fitness rule
  [`ArchitectureRules`](group-29-testing-infrastructure.md#architecturerules)`.SpecificationsDoNotNavigateToOtherEntities`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Specifications.cs`),
  which ADC, Store and Helpdesk each run by subclassing
  [`SpecificationConventionTestsBase`](group-29-testing-infrastructure.md#specificationconventiontestsbase)
  (for example `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Domain/SpecificationConventionTests.cs`). Note the
  rule analyzes only parameterless specifications, whose `Criteria` it can instantiate and inspect.
- **Walkthrough**
  - `BuildAsync<TDependent, TDependentId, TPrincipal, TPrincipalId>(IUnitOfWork unitOfWork,
    Expression<Func<TPrincipal, bool>> principalPredicate, Expression<Func<TDependent, TPrincipalId>>
    dependentForeignKey, Expression<Func<TDependent, bool>>? localPredicate = null, CancellationToken =
    default)`, four type parameters: the dependent plus its id, and
    the principal plus its id (which is also the dependent's FK type). Constraints require
    `TPrincipal : AuditableBaseEntity<TPrincipalId>`, and the three reference arguments are
    null-guarded up front.
  - Resolves keys: `unitOfWork.GetReadRepository<TPrincipal, TPrincipalId>()` then
    `GetProjectedAsync(p => p.Id, principalPredicate, asTracking: false, cancellationToken: cancellationToken)`,
    materialized once into a list so the predicate carries a stable collection
    EF can translate; the result is wrapped as an `InlineSpecification`.
  - `BuildCriteria` reuses the FK selector's own parameter and builds
    `Enumerable.Contains(keys, fk)` via `Expression.Call`. The keys argument is not the list
    as a constant: it is a property read on a private
    [`KeyCarrier<TPrincipalId>`](#keycarriertprincipalid) wrapped in a constant, the shape a
    captured local has, so EF extracts the keys as a query parameter instead of inlining them as
    literals (the comment). If a `localPredicate` is supplied it is rebound onto that same
    parameter via [`ParameterReplacer`](#parameterreplacer) and ANDed with
    `Expression.AndAlso`, deliberately **not** `Expression.Invoke`, so the combined predicate
    stays translatable on every provider. The comment there also records that the visitor is
    the one the Domain composers use, shared rather than duplicated here. The finished body is wrapped
    as a lambda over that parameter.
- **Why it's built this way**: it makes a module's storage engine a movable choice
  ([ADR-018](https://ivanball.github.io/docs/adr/018-polyglot-persistence.html)): a
  session-by-published-event filter written this way keeps working whether `Session` is in SQL Server,
  SQLite, or Cosmos, with no query rewrite. Returning an `InlineSpecification` means the result drops
  straight into the `Specification` of an existing
  [`IEntityQueryService`](#ientityqueryservicetentity-tentitydto-tidentifiertype) request, or into a
  read-repository specification read.
- **Where it's used**: two ADC Conference call sites, both resolving published `Event` ids and filtering
  `Session.EventId IN (...)` with the shared status allow-list
  [`PublicSessionStatusSpecification`](group-18-conference-application.md#publicsessionstatusspecification)`.StatusCriteria`
  passed as the `localPredicate` (BR-49: status unset or `Accepted`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/Specifications/PublicSessionStatusSpecification.cs`):
  [`GetPublicSessionFilterHandler`](group-18-conference-application.md#getpublicsessionfilterhandler)
  (`.../Sessions/UseCases/GetPublicSessionFilter/GetPublicSessionFilterHandler.cs`, with the
  `localPredicate`), which supplies the specification for the public session reads, and
  [`PublicConferenceVisibility`](group-18-conference-application.md#publicconferencevisibility)`.GetVisibleSessionIdsAsync`
  (`.../Common/PublicConferenceVisibility.cs`, with the same `localPredicate`), which uses the identical
  criteria to resolve the visible session ids so a session hidden from
  the session list cannot stay reachable through a speaker or junction read (the comment there
  says exactly that).
- **Caveats / not-in-source**: the matching keys are materialized and carried in the predicate, so this
  fits **small/bounded** principal sets (the common "published events", "active tenants" shape). The
  class doc states this explicitly, and adds that the key list
  reaches the database as a query parameter rather than inlined literals, because a literal list meant
  one SQL text, query plan and compiled-query cache entry per distinct key set. That is
  pinned against the SQL Server provider by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Specifications/SqlServerQueryShapeTests.cs`
  (the keys must render as `@` parameters inside the `IN`, never as `IN (1, 2)`, and two different key
  sets of the same size must render identical SQL). The SQL Server provider renders one parameter per key and pads the list, so six
  keys and seven keys both render ten parameters and share one SQL text, while a set that needs a larger
  padded size renders another. A set too large for SQL Server's parameter limit (2,100) is sent as one JSON
  parameter read through `OPENJSON`. The behavior on the other providers is not determinable from that test,
  which renders SQL Server only. It is also a point-in-time snapshot: the keys are read
  before the dependent query runs, so a principal that changes state in between is not reflected until
  the specification is rebuilt.

### IEntityQueryService<TEntity, TEntityDTO, TIdentifierType>
> MMCA.Common.Application · `MMCA.Common.Application.Interfaces.Mapping` · `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Mapping/IEntityQueryService.cs` · Level 5 · interface (generic)

- **What it is**: the central read-query contract of the framework: generic operations for
  `GetAllAsync` (with filter/sort/pagination/field shaping), `GetAllForLookupAsync`,
  `GetByIdAsync`, and `ExistsAsync` over any entity/DTO pair, plus two keyset reads,
  `GetPageByCursorAsync` (cursor paging) and `GetChangesSinceAsync` (the change feed). It is the
  read half of the application's CQRS split (the write half flows through command handlers).
- **Depends on**: [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)
  (the `TEntity` constraint),
  [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype)
  (the `TEntityDTO` constraint),
  [`EntityListRequest<TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#entitybyidrequesttentity-tidentifiertype-entitylistrequesttentity-tidentifiertype)
  and [`EntityByIdRequest<TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#entitybyidrequesttentity-tidentifiertype-entitylistrequesttentity-tidentifiertype)
  (what the list and by-id reads take),
  [`ISpecification<TEntity, TIdentifierType>`](#ispecificationtentity-tidentifiertype)
  (the optional scope), [`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt),
  [`Result`](group-01-result-error-handling.md#result),
  [`BaseLookup<TIdentifierType>`](group-12-api-hosting-mapping.md#baselookuptidentifiertype),
  [`KeysetPageRequest`](group-01-result-error-handling.md#keysetpagerequest),
  [`KeysetCollectionResult<T>`](group-01-result-error-handling.md#keysetcollectionresultt),
  [`EntityChange<TEntityDTO, TIdentifierType>`](group-01-result-error-handling.md#entitychangetentitydto-tidentifiertype);
  `System.Linq.Expressions` (BCL).
- **Concept introduced, the entity query service contract.** `[Rubric §5, Vertical Slice]` assesses
  whether a feature's read logic is encapsulated in one place; here the API controller delegates to this
  service and never touches `IQueryable` directly. `[Rubric §12, Performance & Scalability]` assesses
  whether result sets are bounded; a list request carries `PageNumber`/`PageSize`, a request without
  them is still capped at the framework's row ceiling, and a `Fields` list trims the response payload.
  `[Rubric §9, API & Contract Design]`
  assesses whether one contract can serve varied response shapes without proliferating types, and the
  most distinctive design choice here answers exactly that: the read methods return
  `object` rather than the DTO type (`Result<PagedCollectionResult<object>>` for a list,
  `Result<object>` for one row). The interface doc explains it: when **no**
  `fields` subset is requested the typed `TEntityDTO`s are returned as-is (no per-row shaping cost); when
  an explicit `fields` list is supplied, dynamically shaped objects carrying only the requested fields
  are returned. Both serialize to the same camelCase JSON, so one contract serves full-detail and
  sparse-field responses alike, without one DTO per projection.
- **Walkthrough**: constraints `where TEntity : AuditableBaseEntity<TIdentifierType>`,
  `where TEntityDTO : IBaseDTO<TIdentifierType>`, `where TIdentifierType : notnull`:
  - `GetAllAsync(EntityListRequest<TEntity, TIdentifierType> request, ...)`, the list read; returns
    `Task<Result<PagedCollectionResult<object>>>`. Everything it can be asked for is an optional member
    of the request record: `Specification` (the scope), `Filters`
    (`Dictionary<string, (string Operator, string Value)>`, a dynamic filter map), `SortColumn`,
    `SortDirection` ("asc"/"desc"), `Fields`, `PageNumber`, `PageSize`, `IncludeFKs` and
    `IncludeChildren`. A caller names only what it needs, and an empty request reads the whole set up to
    the row ceiling. There is no tracking flag: a caller that needs tracked rows passes a
    [`QuerySpecification`](#queryspecificationtentity-tidentifiertype) built with `WithTracking()`.
  - `GetAllForLookupAsync(string nameProperty, ...)`, returns
    lightweight `IReadOnlyCollection<BaseLookup<TIdentifierType>>` id/name pairs for dropdowns, with an
    optional `where` expression. The returns doc bounds the result at
    [`EntityQueryPipeline`](#entityquerypipeline)`.MaxUnboundedResultLimit` pairs (1000) and names
    two failures: a name property outside the response contract, or one that fails field validation.
    Results are ordered by the
    name property: the remarks say a string name is ordered by its
    value, while a non-string name is ordered by its raw value server-side and formatted with
    `ToString()` afterwards, so the order follows the property's own type rather than the display
    string. There is deliberately no ordering parameter, because the repository's lookup read has no
    ordering hook. Not offering a parameter that could not be honored is the contract choice,
    `[Rubric §9, API & Contract Design]`.
  - `GetByIdAsync(EntityByIdRequest<TEntity, TIdentifierType> request, ...)`, the single-row read;
    returns `Result<object>` (typed DTO, or shaped object when a field subset was requested). The request
    requires an `Id` and can add a `Specification`, `Fields`, `IncludeFKs` and `IncludeChildren`. A row
    outside the specification is a not-found, exactly like a row that does not exist. The parameter doc
    pins what a specification contributes: its criteria,
    soft-delete scope, includes and tracking apply exactly as on the list read, while its ordering and
    paging do not (a single row has nothing to order or page). The contract never hands out the entity
    itself: a command handler that needs the aggregate to change it loads it through a repository.
  - `ExistsAsync(Expression<Func<TEntity, bool>> where, bool ignoreQueryFilters = false, ...)`, a cheap existence check. Note it returns a bare `Task<bool>`, not
    a `Result`: absence is an answer, not a failure. `ignoreQueryFilters` drops the named
    soft-delete filter and only that one (the tenant filter stays in force), which is how a uniqueness
    check can still see a soft-deleted row.
  - `GetPageByCursorAsync(KeysetPageRequest request, ...)`, one
    keyset ("seek") page of typed `TEntityDTO`s as `Result<KeysetCollectionResult<TEntityDTO>>`: the rows
    after the request's cursor, ordered by a single DTO-named sort column with `Id` as tie-break, plus
    the next page's cursor. Two things narrow it: the optional `specification` argument, and the
    request's own `Filters`, validated exactly as the list read validates its filters. The remarks note
    that the cursor does not carry the filters, so a caller sends the same ones with every page, and
    that no includes or field projection apply.
  - `GetChangesSinceAsync(DateTime? since, string? cursor, int pageSize, ...)`, one page of the change feed as
    `Result<KeysetCollectionResult<EntityChange<TEntityDTO, TIdentifierType>>>`: every row whose
    `LastModifiedOn` is at or after `since` (soft-deleted rows included), ordered by
    `(LastModifiedOn, Id)` ascending, each an upsert carrying the DTO or a tombstone carrying no item.
    The remarks give the client protocol: page with the same `since`
    until the next cursor is null, then keep the largest `ChangedOn`; the inclusive bound replays
    boundary rows, which are applied idempotently, and a row that left the scope without being deleted
    yields no tombstone.

  Both keyset members are plain abstract members with no default body, so every implementation of the
  interface must serve them; their documented failures are
  validation failures only (an unknown sort column, a malformed cursor or an invalid filter for the
  cursor page, a malformed cursor for the change feed).
  The four scoped reads (list, by-id, cursor page, change feed) take the **interface**
  `ISpecification<TEntity, TIdentifierType>`, not the
  abstract base class, so any implementation (including a
  hand-rolled one that does not derive from [`Specification`](#specificationtentity-tidentifiertype)) can
  scope a read.
- **Why it's built this way**: a single generic read contract over every entity lets the generic
  controller base (G12) expose uniform list/detail/lookup/export endpoints without per-entity query
  code, while the `object` return plus `fields` shaping keeps the wire payload caller-controlled without
  paying a shaping cost when no subset is asked for. Request records in place of long optional-argument
  lists let a caller name only the inputs it uses, and returning only DTOs keeps the command side's need
  (an aggregate to mutate) out of the read contract.
  [ADR-034](https://ivanball.github.io/docs/adr/034-generic-entity-query-layer.html) records the
  trade-offs of the generic read layer;
  [ADR-145](https://ivanball.github.io/docs/adr/145-opt-in-cursor-paging.html) covers the opt-in cursor
  read and [ADR-144](https://ivanball.github.io/docs/adr/144-offline-writes-and-delta-reads.html) the
  delta (change-feed) read.
- **Where it's used**: implemented by
  [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](#entityqueryservicetentity-tentitydto-tidentifiertype)
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs`), which takes
  [`INavigationMetadataProvider`](group-11-navigation-populators.md#inavigationmetadataprovider) and
  [`IEntityQueryPipeline`](#ientityquerypipeline) as constructor dependencies and delegates
  navigation classification and query execution to them; consumed by the read endpoints of the
  generic controller base (G12), and directly by controllers that build their own scope, for example
  ADC's [`SessionsController`](group-20-conference-api-grpc.md#sessionscontroller), which passes its
  composed specification as the `Specification` of the list request
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionsController.cs`).
  Three ADC consumers are not generic endpoints:
  [`ConferenceMcpReader`](group-20-conference-api-grpc.md#conferencemcpreader) (the MCP tools' reads),
  [`BookmarksController`](group-22-engagement-module.md#bookmarkscontroller) (its change feed and
  existence check) and [`UsersController`](group-24-identity-module.md#userscontroller) (the paged
  organizer roster).

---


---
[⬅ Domain Building Blocks (Entities, Value Objects, Aggregates)](group-02-domain-building-blocks.md)  •  [Index](00-index.md)  •  [Domain & Integration Events + Outbox Dual-Dispatch ➡](group-04-events-outbox.md)
