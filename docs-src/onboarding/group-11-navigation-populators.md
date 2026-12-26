# 11. Navigation Metadata & Populators (EF-decoupled eager loading)

EF Core gives you `.Include()` for eager loading, and for a single SQL Server database that is the
right tool. But this codebase is a **database-per-service** modular monolith
([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)): two related entities
can live in **different physical data sources**, different SQL databases, or a Cosmos container, where
no query JOINs one document to another, and across that boundary EF's `Include` cannot produce a JOIN. The relationship
is real in the domain model, but the physical storage cannot satisfy it in one query. This chapter is
the framework's answer to that gap: a small, self-contained subsystem that decides *which*
navigations EF can load and *which* must be hand-loaded, then batch-loads the latter without leaking
EF or the physical split into the Application or Domain layers. It is the machinery behind
**[ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html) (navigation
populators)**, and it sits directly underneath the query pipeline taught in
[Group 03](group-03-querying-specifications.md).

The whole feature turns on one piece of metadata you author in the **Domain** layer and one piece the
framework computes at runtime. In the domain, a navigation property is tagged with
[`NavigationAttribute`](#navigationattribute)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/NavigationAttribute.cs`), a sealed
`[AttributeUsage(AttributeTargets.Property, Inherited = false, AllowMultiple = false)]` marker
carrying a single `IsCollection` init-only flag that says "this is a one-to-many child collection"
versus "this is a many-to-one FK reference". That attribute lives in `MMCA.Common.Domain` deliberately:
the domain entity declares *what relationships it has* with **zero EF dependency** (`[Rubric §3, Clean
Architecture]`, the inward dependency rule, so the domain stays persistence-ignorant). At runtime the
framework needs a richer, classified view of those navigations, which it carries in three
Application-layer types. Two share one file
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Navigation/NavigationPropertyInfo.cs`): the
[`NavigationType`](#navigationtype) enum (values `ForeignKey` and `ChildCollection`) and the
[`NavigationPropertyInfo`](#navigationpropertyinfo) record (one navigation's property name, kind,
declaring type, and unwrapped target type). The third is the sealed
[`NavigationMetadata`](#navigationmetadata) class
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Navigation/NavigationMetadata.cs`), whose two
read-only lists are the heart of the design: **`SupportedIncludes`** (navigations EF *can* JOIN, because
both ends share one relational data source) and **`UnsupportedIncludes`** (navigations that need manual
loading, because they do not). It backs each list with a `List<NavigationPropertyInfo>` and its only
mutators, `AddSupported` / `AddUnsupported` / `AddSupportedRange` / `AddUnsupportedRange`, are
`internal`, so no module can rewrite a classification after the fact.

That split is computed by [`NavigationMetadataProvider`](#navigationmetadataprovider)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NavigationMetadataProvider.cs`),
a sealed class whose only constructor dependency is `IDataSourceService`, registered behind the
[`INavigationMetadataProvider`](#inavigationmetadataprovider) port
(`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/INavigationMetadataProvider.cs`),
whose single member is `BuildIncludes<TEntity>(bool includeFKs, bool includeChildren)`. Given an entity
type and the caller's `includeFKs`/`includeChildren` choice, the implementation reflects over the
entity's public instance properties, keeps the `[Navigation]`-tagged ones whose `IsCollection` flag
matches the requested kind, unwraps `ICollection<T>` / `IReadOnlyCollection<T>` to get the real target
type, and then asks `IDataSourceService.HaveIncludeSupport`, with the full names of the declaring and
target types, whether EF can include one from the other. The answer is yes only when both entities are
mapped in this host, resolve to the same physical source, and that source is a relational engine
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/DataSourceService.cs`), so
every Cosmos DB navigation is a no. A yes puts the navigation in `SupportedIncludes`, a no in
`UnsupportedIncludes`. Results are cached in a `ConcurrentDictionary` keyed by
`(entity type, NavigationType)` so the reflection is not repeated, and that cache is deliberately
**instance-level rather than static**: classification depends on the host's data-source
configuration, so a process hosting several service configurations (integration tests, for example)
must not share classification results across hosts. The crucial architectural point is *where the EF
knowledge lives*: the Application layer classifies "what should be included" without referencing
`Microsoft.EntityFrameworkCore` at all, and it learns the physical topology only through
[`IDataSourceService`](group-07-persistence-ef-core.md#idatasourceservice), an Application interface
that Infrastructure implements (`[Rubric §3, Clean Architecture]`, `[Rubric §8, Data Architecture]`).

Once the metadata exists, the
[`EntityQueryPipeline`](group-03-querying-specifications.md#entityquerypipeline) (Group 03) executes it
via a **two-path strategy** in `ExecuteAsync`, and reading its real code
(`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryPipeline.cs`) is the
clearest way to see how the metadata earns its keep. Both paths share a front half,
`ApplyIncludesCriteriaAndFilters`. **Path 1 (server-side includes):**
if there are `SupportedIncludes`, each becomes an EF `Include` call through the queryable executor
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/EFQueryableExecutor.cs`), and,
importantly, that `Include` routes through the one split-query heuristic, `ApplyIncludes`, which switches
the query to `AsSplitQuery` if an include is a child *collection*
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/SpecificationEvaluator.cs`).
That split-query switch is not cosmetic: under EF's default single-query JOIN, two sibling collections
multiply each other's rows (a cartesian explosion), and a split query reads each collection in its own
statement instead. The comment above the include loop gives another reason, that `Skip`/`Take` over a
single-query collection include truncates child rows; EF Core does not behave that way, because it pages
the parents in a subquery before it joins the children.
After includes, the parameters' `Criteria` and the dynamic filters are applied *before* materialization so
the database does the filtering; a request's specification is already part of the base query the service
passes in, through the repository's `QueryFor`. **Path 2 (manual navigation loading):** the moment
`UnsupportedIncludes.Count != 0` the pipeline cannot rely on a JOIN, so
`ExecuteWithManualNavigationAsync` sorts server-side (with a key tie-break for paginated reads),
applies paging or, for an unpaginated read, caps the result set at the `MaxUnboundedResultLimit`
ceiling of 1000 rows (defined as `KeysetPageRequest.MaxPageSize` in
`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/KeysetPagination.cs`), materializes
that bounded page, and *then*, when the page is not empty, invokes a **navigation-populator delegate**
on it to fill in the cross-source relationships. The manual-load cost is
paid on one page of parents, not the whole table, and a populator built on `NavigationLoader` pays it in
one query per navigation, not as an N+1.

That delegate is the extension point to the second half of the chapter. Its signature,
`Func<IReadOnlyCollection<TEntity>, NavigationMetadata, bool, bool, CancellationToken, Task>`,
is exactly the shape of `PopulateAsync` on
[`INavigationPopulator<in TEntity>`](#inavigationpopulatorin-tentity)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Navigation/INavigationPopulator.cs`), the
per-entity port a module implements to load its own cross-source navigations.
The `in` variance makes it contravariant on the entity type; the
boolean pair mirrors the metadata provider's so a populator only loads what the caller asked for.
Entities with **no** cross-source navigations do not need a real implementation: the framework
supplies [`NullNavigationPopulator<TEntity>`](#nullnavigationpopulatortentity)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NullNavigationPopulator.cs`), a
textbook Null Object whose `PopulateAsync` is a single `Task.CompletedTask`,
so the pipeline always has *some* populator to call and never
branches on null (`[Rubric §2, Design Patterns]`). `AddApplication()` registers it as the
**open-generic default** for every entity,
`services.TryAdd(ServiceDescriptor.Scoped(typeof(INavigationPopulator<>), typeof(NullNavigationPopulator<>)))`
(`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`), so a module registers a
closed `INavigationPopulator<TEntity>` only for an entity that actually has a cross-data-source
navigation, and the container prefers that closed registration over the default. The framework's own
push-notification entity registers no closed populator and relies on that open-generic default
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`). The default
is not a silent hole: `NullNavigationPopulator` also implements
[`INavigationPopulatorCoverage`](group-05-cqrs-pipeline.md#inavigationpopulatorcoverage)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Navigation/INavigationPopulatorCoverage.cs`)
with `Handles` returning `false`, and the
[`NavigationPopulatorStartupValidator`](group-07-persistence-ef-core.md#navigationpopulatorstartupvalidator)
hosted service
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Navigation/NavigationPopulatorStartupValidator.cs`)
classifies every mapped entity's `[Navigation]` properties through the same `NavigationMetadataProvider`
and throws from `StartAsync` when an unsupported navigation is left on a populator that does not
handle it. A cross-source navigation with no loader
therefore fails the host at start instead of reading back empty. The check reads only properties that carry
`[Navigation]`, and it cannot see inside a hand-written populator that does not implement the coverage
contract: that one is trusted to load everything.

The actual batch loading is done by [`NavigationLoader`](#navigationloader)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NavigationLoader.cs`), a static helper
that exists to kill the N+1 problem. It exposes two methods: `LoadFKPropertyAsync`
(a reference navigation: the parent holds an optional key of one related
entity, e.g. `Product.Category`) and `LoadChildrenPropertyAsync` (one-to-many, children hold the
parent's FK, e.g. `Order` to `OrderLines`). The reference loader reads
the parent's key through a `Func<TEntity, object?>`, so a nullable
value-type key and a nullable `string` key are both written `p => p.CategoryId`, and a non-null key of
the wrong type throws. Both follow the same shape: collect the distinct
keys across *all* parents, short-circuit without a query
when there are none (the reference loader assigns every parent `null`; the children loader has no keys
only when it has no parents),
then hand the keys to one shared private `LoadBoundedAsync`. That method **builds a
`keys.Contains(child.Key)` predicate as an expression tree at runtime** so it translates to one
`WHERE ... IN (...)` statement and runs it once through an
[`IReadRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#ireadrepositorytentity-tidentifiertype)
as a [`BoundedChildLoad<TChildEntity, TChildIdentifierType>`](#boundedchildloadtchildentity-tchildidentifiertype)
specification. `BoundedChildLoad` is a private nested
`QuerySpecification` that sets the criteria, orders by the child `Id` so
the ceiling is deterministic, and applies a skip of `0` and a take of `MaxChildRowsPerLoad + 1`;
it never calls `WithTracking`, so the read stays untracked
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/QuerySpecification.cs`). **Every load is
bounded**: `MaxChildRowsPerLoad` is ten children per parent at the pipeline's parent ceiling, 10,000
rows, and the one extra row read lets an overflow be detected without reading the rest
and thrown as an `InvalidOperationException` naming the relationship, never returned as a silently
truncated collection. The loader then groups the results into a lookup
dictionary and assigns each parent its
match or slice via a callback, `O(1)` per parent after one query for the whole batch
(`[Rubric §12, Performance & Scalability]`). A `fields=` request trims the response after the entities
are mapped to DTOs, so these loads always read whole child entities. The compiled grouping
selectors are cached in a static `ConcurrentDictionary` keyed by source
type plus a parameter-name-independent member path, so repeated calls
for the same selector skip `Expression.Compile()`.

Writing a populator by hand for every entity would mean repeating the "is this navigation requested?
is it unsupported? which loader?" boilerplate per entity, which is what the **declarative layer**
removes. A navigation is described once as an
[`INavigationDescriptor<in TEntity>`](#inavigationdescriptorin-tentity)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/INavigationDescriptor.cs`), a
small strategy object carrying a `PropertyName` that must match the EF property name,
a `RequiresChildren` flag, and a
single `LoadAsync(entities, IUnitOfWork, cancellationToken)` method.
There are two concrete descriptors, structurally twins:
[`ChildNavigationDescriptor<TEntity, TParentId, TChild, TChildId>`](#childnavigationdescriptortentity-tparentid-tchild-tchildid)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/ChildNavigationDescriptor.cs`)
for collections (`RequiresChildren => true`, delegating to
`NavigationLoader.LoadChildrenPropertyAsync`) and
[`FKNavigationDescriptor<TEntity, TChild, TChildId>`](#fknavigationdescriptortentity-tchild-tchildid)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/FKNavigationDescriptor.cs`)
for references (`RequiresChildren => false`, its key type constrained only by
`where TChildId : notnull` so the related key may be a value type or
a `string`, with a `Func<TEntity, object?>` `ParentKeySelector` that reads either kind of nullable key,
delegating to `NavigationLoader.LoadFKPropertyAsync`). Each
descriptor's members are `required init`: the property name, the parent-key selector, the child-key
*expression* (kept as an `Expression<Func<...>>` precisely so `NavigationLoader` can turn it into the
`WHERE ... IN` predicate), and the assign callback. An incomplete descriptor therefore does not compile
(`[Rubric §1, SOLID]`, `[Rubric §15, Best Practices & Code Quality]`). Both resolve their child
repository from [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) at load time rather than
injecting one.

The generic [`DeclarativeNavigationPopulator<TEntity>`](#declarativenavigationpopulatortentity)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/DeclarativeNavigationPopulator.cs`)
then drives a *list* of those descriptors: it takes an `IUnitOfWork`, an
`IReadOnlyList<INavigationDescriptor<TEntity>>` and an `ILogger<DeclarativeNavigationPopulator<TEntity>>`
as primary-constructor parameters and implements both
`INavigationPopulator<TEntity>` and `INavigationPopulatorCoverage`.
Its `PopulateAsync` early-exits when there are no parents or no unsupported includes,
builds an ordinal `HashSet<string>` of the unsupported
property names, and for each descriptor loads it only when
the requested kind matches `RequiresChildren` **and** the property is actually in the unsupported set.
It then logs a warning (a source-generated `[LoggerMessage]`) for every unsupported navigation no
descriptor handles, the request-time backstop for a host whose start-up check
did not run. Its `Handles` answers the coverage question from the descriptor list: a descriptor covers a
navigation when the property names match ordinally and `RequiresChildren` agrees with the navigation
being a `ChildCollection`. Adding a new cross-source
navigation becomes "add one descriptor", not "write a new class" (`[Rubric §15, Best Practices & Code
Quality]`). The class is declared `public partial` and left unsealed, so a module populator can
subclass it with its own descriptor list or a host can construct it directly.

End to end, the runtime flow for a list query is: a REST controller built on
[`EntityControllerBase`](group-12-api-hosting-mapping.md#entitycontrollerbasetentity-tentitydto-tidentifiertype)
asks the
[`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#entityqueryservicetentity-tentitydto-tidentifiertype)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs`)
to run `GetAllAsync`; the service calls `BuildIncludes<TEntity>` on its metadata provider to get the
supported/unsupported split; it hands that
split plus its injected `INavigationPopulator<TEntity>` (as the method-group delegate
`NavigationPopulator.PopulateAsync`) to `EntityQueryPipeline.ExecuteAsync`;
the pipeline JOINs the supported navigations and, if any are
unsupported, materializes the page and calls the populator; a
`DeclarativeNavigationPopulator` built from descriptors iterates them and calls
`NavigationLoader` once per cross-source navigation. Not every list read takes this path. When a DTO projector
is registered, no include is unsupported, and the specification does not ask for tracking, the service
calls `ExecuteProjectedAsync` instead, which applies no includes because the projection picks the columns
and joins itself. The cursor and change-feed reads (`GetPageByCursorAsync` and `GetChangesSinceAsync`) go
straight to the repository, so they build no navigation metadata and call no populator. The same metadata also gates the service's keyed
by-id fast path: requested includes alone do not disqualify a keyed read, but a single unsupported
include does, because only the pipeline's populator can batch-load across physical sources.
In the current ADC tree no module registers a populator of its own:
the Conference query services still take an `INavigationPopulator<TEntity>`, for example
`INavigationPopulator<Session>` in
`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/SessionEntityQueryService.cs`,
and each resolves to the open-generic `NullNavigationPopulator` default, because no ADC source file
references `DeclarativeNavigationPopulator` or a navigation descriptor. The declarative path is
exercised in Common's own tests:
`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Navigation/DeclarativeNavigationPopulatorTests.cs`
covers which descriptors a call runs, using mocked descriptors, and
`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Navigation/NavigationPopulatorStartupValidatorTests.cs`
registers a `DeclarativeNavigationPopulator<PopulatorOrder>` to check that it covers only the navigations its
descriptors name.

Two architectural threads are worth holding onto as you read the per-type sections. First, this
subsystem is *why* the database-per-service split is feasible without rewriting query code
(`[Rubric §7, Microservices Readiness]`): when a relationship's ends move to different sources, the EF
model's [`CrossDataSourceDegradeConvention`](group-07-persistence-ef-core.md#crossdatasourcedegradeconvention)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Conventions/CrossDataSourceDegradeConvention.cs`)
drops the relationship and ignores the CLR navigation members, routing runtime navigation "through the
existing `INavigationPopulator` batch-loading machinery instead", and the metadata provider reports that
navigation as unsupported. What the module must add is one populator registration with a descriptor for
the navigation; the host refuses to start until it does. A read through the query service that
only asks for includes does not change; a filter, a sort or a specification that reaches through the
navigation does, because EF cannot translate a member its model ignores. When every entity resolves to the same physical source the convention is a
structural no-op. Second, the design is a clean
illustration of keeping policy out of the domain: the *what* (a `[Navigation]` marker) lives in
Domain, the *whether* (supported versus unsupported) is computed in Application from a capability
check that Infrastructure implements, and the *how* (the batch load) is an Application static helper
that reaches SQL only through the repository abstraction. Three responsibilities, each in its own place,
no EF leakage inward (`[Rubric §3, Clean Architecture]`,
[ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html)). The trade-off ADR-002
itself names is honest: for a pure single-SQL-database host where `Include` always works, this is an
extra abstraction layer, but it costs almost nothing at runtime there: the classification is cached per
entity and navigation kind, and the populator is invoked only when the metadata actually reports an
unsupported include, so in such a host it is never called.

### NavigationAttribute
> MMCA.Common.Domain · `MMCA.Common.Domain.Attributes` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/NavigationAttribute.cs` · Level 0 · class (sealed attribute)

- **What it is**: marks a domain entity property as a **navigation** (a relationship to another
  entity), with a single flag distinguishing a collection from a single reference.
- **Depends on**: `System.Attribute` (BCL) only. No first-party dependencies at all, which is the
  point.
- **Concept introduced, navigation metadata declared in the domain instead of read from EF.**
  `[Rubric §2, Design Patterns]` (assesses whether patterns are idiomatic and solve a real problem)
  and `[Rubric §3, Clean Architecture]` (assesses that dependencies point inward and the
  domain/application core stays framework-free).
  [ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html) is the governing
  decision: the Application layer needs to know an entity's navigations (to build EF `Include` paths
  and to know which relationships it must load by hand) **without** referencing Infrastructure or EF Core. Declaring navigations with
  a *domain-level* attribute lets
  [`NavigationMetadataProvider`](group-11-navigation-populators.md#navigationmetadataprovider)
  discover them by reflecting over the domain model, so the dependency arrow keeps pointing inward.
  The doc comment
  states exactly that: discovery is decoupled from EF Core's own metadata.
- **Walkthrough**
  - `[AttributeUsage(AttributeTargets.Property, Inherited = false, AllowMultiple = false)]`.
    `Inherited = false` means a property that *overrides* a tagged one does not carry the tag along; a
    tagged property a derived entity simply inherits is still discovered, because the provider reflects
    over all public instance properties, inherited ones included.
    `AllowMultiple = false` means one navigation classification per property.
  - `public bool IsCollection { get; init; }`: `true` for a one-to-many child collection,
    `false` (the default) for a many-to-one FK reference. `init`-only, so the classification is fixed
    at the attribute-application site.
- **Why it's built this way**: reading EF's own model metadata would force the Application layer to
  reference `Microsoft.EntityFrameworkCore`. A plain domain attribute costs one reflection pass
  (cached) and buys a framework-free core, which is the concrete §3 win behind
  [ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html). The single
  `IsCollection` boolean is the same FK-versus-collection axis that
  [`NavigationType`](#navigationtype) names in the Application layer.
- **Where it's used**: applied on domain entity properties (for example
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs` tags
  `SpeakerCategoryItems` and `SpeakerQuestionAnswers` with `[Navigation(IsCollection = true)]`, and
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sponsors/Sponsor.cs` tags the
  `Event` reference with a bare `[Navigation]`). Read by
  [`NavigationMetadataProvider`](group-11-navigation-populators.md#navigationmetadataprovider)
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NavigationMetadataProvider.cs`)
  to build the metadata the query path and the populators consume.

### NavigationType
> MMCA.Common.Application · `MMCA.Common.Application.Interfaces.Navigation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Navigation/NavigationPropertyInfo.cs` · Level 0 · enum

- **What it is**: a two-value enum classifying navigation properties. `ForeignKey` is a
  single-reference many-to-one (for example `Sponsor.Event`); `ChildCollection` is a one-to-many (for
  example `Speaker.SpeakerCategoryItems`).
- **Depends on**: BCL only. It shares the file `NavigationPropertyInfo.cs` with
  [`NavigationPropertyInfo`](#navigationpropertyinfo).
- **Concept**: `[Rubric §8, Data Architecture]` (assesses a deliberate persistence and query
  strategy). The two kinds are loaded by two different mechanisms, so the classification has to
  survive from the domain attribute all the way to the loader: FK navigations resolve by matching a
  parent's optional FK to the related entity's key, child collections resolve by matching children's FK to the
  parent key. Those are the two methods on [`NavigationLoader`](#navigationloader), and the two
  descriptor classes at the end of this chapter.
- **Walkthrough**: `ForeignKey`, `ChildCollection`. No explicit ordinals are
  assigned, so the values are the implicit `0` and `1` and every branch in the codebase switches on
  the names, not the numbers.
- **Where it's used**:
  [`NavigationMetadataProvider`](group-11-navigation-populators.md#navigationmetadataprovider)
  derives it from `NavigationAttribute.IsCollection`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NavigationMetadataProvider.cs`),
  stamps it onto each [`NavigationPropertyInfo`](#navigationpropertyinfo) it builds, and
  uses it as half of the provider's cache key so the FK and child-collection views of one
  entity are computed and memoized separately.
  [`DeclarativeNavigationPopulator<TEntity>`](#declarativenavigationpopulatortentity) reads it in
  `Handles`, to match a navigation's kind against a descriptor's `RequiresChildren`.

### NavigationPropertyInfo
> MMCA.Common.Application · `MMCA.Common.Application.Interfaces.Navigation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Navigation/NavigationPropertyInfo.cs` · Level 1 · record class (sealed, positional)

- **What it is**: the metadata unit for a single navigation property: its CLR name, its kind, the
  entity type that declares it, and the entity type it targets.
- **Depends on**: [`NavigationType`](#navigationtype) (Level 0, same file) and `System.Type`
  (BCL).
- **Concept**: `[Rubric §2, Design Patterns]`
  ([ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html)). The query pipeline
  needs a decision *per navigation*: EF can `Include` it (both ends in one relational data source) or a
  populator must batch-load it (they are not). `NavigationPropertyInfo` carries the facts behind that
  decision, and `DeclaringEntityType`/`TargetEntityType` are what get handed to
  the data-source capability check.
- **Walkthrough**: four positional members. `PropertyName` is the CLR property name on
  the declaring entity, and it is the join key against a descriptor's `PropertyName` later on.
  `Type` is the [`NavigationType`](#navigationtype). `DeclaringEntityType` and `TargetEntityType` are
  `System.Type`, and the target is *unwrapped from collection generics*: for a property typed
  `IReadOnlyCollection<SpeakerCategoryItem>` the target is `SpeakerCategoryItem`, not the collection
  (the unwrapping happens in `NavigationMetadataProvider.UnwrapCollectionType`, which handles
  `ICollection<T>` and `IReadOnlyCollection<T>`). Being a `record class` gives value equality for free, so two infos describing the same navigation compare equal.
- **Where it's used**: constructed by
  [`NavigationMetadataProvider`](group-11-navigation-populators.md#navigationmetadataprovider) and accumulated into the two lists of
  [`NavigationMetadata`](#navigationmetadata). It is also the argument of
  [`INavigationPopulatorCoverage`](group-05-cqrs-pipeline.md#inavigationpopulatorcoverage)'s `Handles`.

### NavigationMetadata
> MMCA.Common.Application · `MMCA.Common.Application.Interfaces.Navigation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Navigation/NavigationMetadata.cs` · Level 2 · class (sealed)

- **What it is**: an entity's navigations split into two buckets, those EF Core can eager-load with
  `.Include()` and those that require manual batch loading. It holds two
  `List<NavigationPropertyInfo>` (supported and unsupported) and exposes them read-only while keeping
  every mutator `internal`.
- **Depends on**: [`NavigationPropertyInfo`](#navigationpropertyinfo) (Level 1) and, through it,
  [`NavigationType`](#navigationtype) (Level 0).
- **Concept reinforced, the per-entity view of
  [ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html).** `[Rubric §2,
  Design Patterns]` and `[Rubric §8, Data Architecture]`: a navigation whose two ends live in
  different physical data sources cannot become a SQL JOIN, so it has to be a second query. This
  two-list split *is* that routing decision, computed up front and then obeyed by the query path.
  `[Rubric §7, Microservices Readiness]` is equally in play: database-per-service
  ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)) puts a navigation in
  `UnsupportedIncludes` as soon as it separates the two ends (a Cosmos DB navigation, or one whose
  target this host does not map, lands there too), so this bucketing is what lets an extracted module
  keep its object graph hydrated without cross-database foreign keys.
- **Concept reinforced, builder with a read-only public face.** `[Rubric §1, SOLID]` (the public
  surface is the minimum a caller needs). The two backing lists are private and collection-initialized
  to `[]`; the two `IReadOnlyList<...>` properties project them; the four add methods are `internal`.
  `internal` visibility is the enforcement mechanism: in production code only
  `MMCA.Common.Application` can fill an instance, and there only
  [`NavigationMetadataProvider`](group-11-navigation-populators.md#navigationmetadataprovider) does
  (the assembly's own unit tests see the internals too). A module-authored populator receives a fully
  built instance and can only read it.
- **Walkthrough**
  - `_supportedIncludes` / `_unsupportedIncludes`: the two backing lists.
  - `SupportedIncludes` / `UnsupportedIncludes`: the public `IReadOnlyList<NavigationPropertyInfo>`
    projections of them.
  - `AddSupported` and `AddUnsupported`: single-item mutators, used by
    `NavigationMetadataProvider.ClassifyNavigationProperty` right after the data-source capability
    check decides which bucket a navigation belongs in.
  - `AddSupportedRange` and `AddUnsupportedRange`: the bulk mutators used by the provider's
    `BuildIncludes` to merge the cached per-kind metadata into the instance it returns.
- **Why it's built this way**: the classification costs reflection over every public property plus a
  data-source lookup and is stable per `(entity type, NavigationType)`, so the provider caches a
  built `NavigationMetadata` per key and copies ranges out of it into a fresh instance per
  `BuildIncludes` call. The cached instances never leave the provider, and what does leave it is
  read-only to its callers.
- **Where it's used**: built by
  [`NavigationMetadataProvider`](group-11-navigation-populators.md#navigationmetadataprovider),
  read by [`EntityQueryService`](group-03-querying-specifications.md#entityqueryservicetentity-tentitydto-tidentifiertype)
  to choose a read path, threaded through the
  [`EntityQueryPipeline`](group-03-querying-specifications.md#entityquerypipeline),
  and handed, as that same instance, to the entity's
  [`INavigationPopulator<in TEntity>`](#inavigationpopulatorin-tentity).

### INavigationMetadataProvider
> MMCA.Common.Application · `MMCA.Common.Application.Services.Navigation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/INavigationMetadataProvider.cs` · Level 3 · interface

- **What it is**: the contract that inspects an entity type and classifies each of its navigation
  properties as **supported** (loadable via EF Core `.Include()`) or **unsupported** (needs manual
  loading), based on whether the two entities share a JOIN-capable data source.
- **Depends on**: [`NavigationMetadata`](#navigationmetadata) (Level 2, the return type); no other
  first-party dependency in the interface.
- **Concept introduced, include-capability classification.** `[Rubric §8, Data Architecture]` assesses
  whether the persistence strategy adapts to the physical store; in a database-per-service
  ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)) or polyglot
  ([ADR-018](https://ivanball.github.io/docs/adr/018-polyglot-persistence.html)) setup, two related
  entities may live in *different* stores, so an `.Include()` that generates a SQL JOIN cannot span
  them. This provider is where that "can EF JOIN these two?" decision is made, up front, before the
  query pipeline runs.
- **Walkthrough**: one method, `NavigationMetadata BuildIncludes<TEntity>(bool includeFKs, bool
  includeChildren)`, building the classification for the requested
  navigation kinds (FK references and/or child collections) on `TEntity`. There is no `CancellationToken`
  and no `Task`: the work is pure reflection plus a configuration lookup, so it is synchronous.
- **Where it's used**: implemented by [`NavigationMetadataProvider`](#navigationmetadataprovider) and
  registered as a singleton by `AddApplication()`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`). Injected into
  [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#entityqueryservicetentity-tentitydto-tidentifiertype)
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs`, null-guarded),
  which calls it in three places: `TryGetFastPathIncludes`, to decide whether a keyed by-id read can
  serve the requested includes; `ReadListAsync`, the body of `GetAllAsync`; and `GetEntityByIdAsync`,
  for a by-id read that goes through the pipeline. ADC's per-entity query services (for example
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Speakers/SpeakerEntityQueryService.cs`)
  pass it through to that base constructor.

### INavigationPopulator<in TEntity>
> MMCA.Common.Application · `MMCA.Common.Application.Interfaces.Navigation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Navigation/INavigationPopulator.cs` · Level 3 · interface

- **What it is**: the manual-loading port for navigations EF `Include` cannot serve. An
  implementation receives a page of already-materialized entities and fills in their cross-source
  relationships.
- **Depends on**: [`NavigationMetadata`](#navigationmetadata) (Level 2, a parameter on the single
  method).
- **Concept reinforced, the consumer side of
  [ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html).** `[Rubric §2,
  Design Patterns]` (a Strategy resolved per entity type from DI) and `[Rubric §7, Microservices
  Readiness]` (when a module is extracted and the related entity lives in another service's database,
  this is how the navigation still gets filled, with no cross-database FK; the framework's own descriptors
  read through a repository, so they need the related entity mapped in this host, and a target it does not
  map needs a hand-written populator). The `in TEntity`
  **contravariance** annotation means a populator written against a base entity type is assignable to the
  interface closed over a derived one. That is a compile-time property only: the container matches the
  exact closed type, so a populator registered for a base type does not serve a derived entity.
- **Walkthrough**: one method, `PopulateAsync`, taking
  `IReadOnlyCollection<TEntity> entities`, a [`NavigationMetadata`](#navigationmetadata), the
  `includeFKs` / `includeChildren` pair, and a `CancellationToken`. Two design choices are load
  bearing. First, the parameter is the **whole page at once**, which is what makes batch loading
  possible: one query per navigation for all parents, instead of one per parent. Second, the two
  booleans mirror the caller's original include request, so a populator loads only what was asked for
  rather than everything it knows how to load.
- **Why it's built this way**: declaring the port in `Application` (not `Infrastructure`) keeps the
  query pipeline that invokes it free of EF; implementations reach storage through the repository
  abstractions, via [`NavigationLoader`](#navigationloader). See
  [ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html).
- **Where it's used**: injected into
  [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#entityqueryservicetentity-tentitydto-tidentifiertype)
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs`, exposed as the
  null-guarded `NavigationPopulator` property). The service does not call it directly:
  its list and by-id reads pass the **method group** `NavigationPopulator.PopulateAsync` into the
  pipeline, which declares the parameter as a plain delegate
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryPipeline.cs`) and
  awaits it on the materialized page. A module registers a closed
  `INavigationPopulator<TEntity>` only for an entity with a cross-data-source navigation; every other
  entity resolves the open-generic default that `AddApplication()` registers
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`). ADC registers no
  closed populator, so its query services (for example the `INavigationPopulator<Speaker>` parameter in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Speakers/SpeakerEntityQueryService.cs`)
  receive that default.

### BoundedChildLoad<TChildEntity, TChildIdentifierType>
> MMCA.Common.Application · `MMCA.Common.Application.Services.Navigation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NavigationLoader.cs` · Level 4 · class (private, sealed, nested in [`NavigationLoader`](#navigationloader))

- **What it is**: the one query shape every [`NavigationLoader`](#navigationloader) load runs: a
  specification carrying the batch `IN (...)` criteria, a deterministic order, and a row ceiling one
  past `NavigationLoader.MaxChildRowsPerLoad`.
- **Depends on**: [`QuerySpecification<TEntity, TIdentifierType>`](group-03-querying-specifications.md#queryspecificationtentity-tidentifiertype)
  (Level 3, the base whose `AddOrderBy` and `ApplyPaging` it calls) and
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)
  (the constraint on `TChildEntity`). BCL: `System.Linq.Expressions`.
- **Concept**: a bounded read expressed as a specification, the pattern taught in the
  [`QuerySpecification<TEntity, TIdentifierType>`](group-03-querying-specifications.md#queryspecificationtentity-tidentifiertype)
  section. `[Rubric §12, Performance & Scalability]` assesses whether reads have an upper bound; this
  type is where the navigation loader's bound is applied, server-side.
- **Walkthrough**
  - Constructor: stores the caller's criteria, orders by the child key
    with `AddOrderBy(child => child.Id)`, and pages with
    `ApplyPaging(0, MaxChildRowsPerLoad + 1)`, so at most 10,001 rows come back.
  - `Criteria`: overridden as a get-only property set once in the constructor.
  - It never calls `WithTracking()`, so the read stays untracked: `AsTracking` defaults to `false`
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/QuerySpecification.cs`, opted in only
    through `WithTracking()`).
- **Why it's built this way**: the doc comment gives both reasons. Ordering by the
  child key makes the ceiling deterministic (the same rows fall inside it on every run), and reading
  one row past the ceiling lets `LoadBoundedAsync` detect an overflow and throw without materializing everything that matched.
- **Where it's used**: constructed only by `NavigationLoader.LoadBoundedAsync`, which passes it to
  `IReadRepository.ListAsync`. Being `private`, it is invisible
  outside [`NavigationLoader`](#navigationloader).

### NavigationMetadataProvider
> MMCA.Common.Application · `MMCA.Common.Application.Services.Navigation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NavigationMetadataProvider.cs` · Level 4 · class (sealed)

- **What it is**: the concrete implementation of
  [`INavigationMetadataProvider`](#inavigationmetadataprovider). It reflects over an entity's
  properties looking for [`NavigationAttribute`](#navigationattribute), then asks the data-source
  service whether EF Core can `.Include()` each navigation or whether it needs manual loading, caching
  the answer per entity and navigation kind.
- **Depends on**: [`INavigationMetadataProvider`](#inavigationmetadataprovider) (Level 3, the
  contract), [`IDataSourceService`](group-07-persistence-ef-core.md#idatasourceservice) (the
  `HaveIncludeSupport` check), [`NavigationAttribute`](#navigationattribute) (the marker it reflects
  on), [`NavigationMetadata`](#navigationmetadata) / [`NavigationPropertyInfo`](#navigationpropertyinfo)
  / [`NavigationType`](#navigationtype) (the result types); `System.Reflection` and
  `System.Collections.Concurrent` (BCL).
- **Concept introduced, reflection-driven, host-scoped include classification.** `[Rubric §12,
  Performance & Scalability]` assesses whether repeated expensive work is memoized; reflection over
  every entity's properties runs once per (entity type, navigation kind) and is cached. The cache is a
  deliberate instance field, not `static`: the doc comment
  explains that classification depends on the *host's* data-source configuration, so a process hosting
  multiple service configurations (integration tests) must not share classification results across
  hosts. That is `[Rubric §14, Testability]` paying for a small amount of per-host recomputation.
- **Walkthrough**: constructed with an `IDataSourceService`:
  - `private readonly ConcurrentDictionary<(Type EntityType, NavigationType NavType), NavigationMetadata>
    _cache`, the per-instance memoization store.
  - `BuildIncludes<TEntity>(bool includeFKs, bool includeChildren)` builds a fresh
    `NavigationMetadata`, adding the FK-reference classifications when `includeFKs` and
    the child-collection ones when `includeChildren`. The returned object is new per call
    even though the per-kind classifications are cached.
  - `GetNavigationProperties`, the cache lookup: `_cache.GetOrAdd(...)` computes
    `BuildNavigationMetadata` on a miss.
  - `BuildNavigationMetadata` reflects over the entity's public instance properties and classifies each.
  - `ClassifyNavigationProperty` reads the [`NavigationAttribute`](#navigationattribute)
    and skips properties without one, matches the attribute's `IsCollection` flag to the
    requested `NavigationType`, unwraps the collection element type, builds the
    [`NavigationPropertyInfo`](#navigationpropertyinfo), then calls
    `dataSourceService.HaveIncludeSupport(declaringEntityType.FullName, targetEntityType.FullName)`
    (it passes full type *names*, not `Type` handles) to sort the navigation into the
    supported or unsupported bucket. The answer is yes only when both entities are mapped in this host
    to the same physical source and that source is relational.
  - `UnwrapCollectionType` pulls the element type out of `ICollection<T>` /
    `IReadOnlyCollection<T>` so the compatibility check sees the actual target entity.
- **Why it's built this way**: classifying by reflection keeps navigation configuration declarative (an
  attribute on the property) rather than hand-registered, and caching per instance makes the
  reflection cost a one-time hit while staying correct across differently configured hosts
  ([ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html) for the populator half
  of this story; the class doc names [`NavigationLoader`](#navigationloader) as what
  handles the unsupported bucket).
- **Where it's used**: registered as the singleton
  [`INavigationMetadataProvider`](#inavigationmetadataprovider) by `AddApplication()`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`), so one cache lives per
  service provider. Through that interface it serves
  [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#entityqueryservicetentity-tentitydto-tidentifiertype)
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs`), whose
  `BuildIncludes` result feeds
  [`EntityQueryPipeline`](group-03-querying-specifications.md#entityquerypipeline) and the by-id fast
  path decision. The host-start check
  [`NavigationPopulatorStartupValidator`](group-07-persistence-ef-core.md#navigationpopulatorstartupvalidator)
  also constructs its own instance
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Navigation/NavigationPopulatorStartupValidator.cs`)
  so it classifies every mapped entity's navigations exactly as the query path does.

### NullNavigationPopulator<TEntity>
> MMCA.Common.Application · `MMCA.Common.Application.Services.Navigation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NullNavigationPopulator.cs` · Level 4 · class (sealed, generic)

- **What it is**: the no-op [`INavigationPopulator<in TEntity>`](#inavigationpopulatorin-tentity),
  the framework's default populator for every entity, correct for any entity whose navigations are
  all EF-resolvable so nothing needs manual loading.
- **Depends on**: [`INavigationPopulator<in TEntity>`](#inavigationpopulatorin-tentity) (Level 3),
  [`INavigationPopulatorCoverage`](group-05-cqrs-pipeline.md#inavigationpopulatorcoverage) (Level 2,
  the coverage contract the host-start check reads), [`NavigationMetadata`](#navigationmetadata)
  (Level 2) and [`NavigationPropertyInfo`](#navigationpropertyinfo) (Level 1), both in the signatures
  it satisfies.
- **Concept introduced, the Null Object pattern.** `[Rubric §2, Design Patterns]` (assesses idiomatic
  pattern use). Because
  [`EntityQueryService`](group-03-querying-specifications.md#entityqueryservicetentity-tentitydto-tidentifiertype)
  hard-requires a populator (it throws `ArgumentNullException` when the constructor argument is null), every entity
  it serves must have one. A null-object implementation lets the pipeline keep one uniform call site with no
  null checks and no conditional branch: branchless polymorphism.
- **Walkthrough**
  - `PopulateAsync`: a single expression-bodied method whose entire body is
    `=> Task.CompletedTask;`. It accepts the full contract signature and ignores every argument.
  - `Handles(NavigationPropertyInfo navigation) => false`: the
    `INavigationPopulatorCoverage` answer, declaring that this populator loads no navigation at all.
  - `sealed`, because there is nothing meaningful to extend.
- **Why it's built this way**: returning the already-completed `Task.CompletedTask` singleton (rather
  than `async` with no awaits) allocates nothing per call (`[Rubric §12, Performance & Scalability]`). The pipeline
  calls a populator only when a requested include is unsupported, so on an ordinary query route this one
  is never called at all. Answering `false` from
  `Handles` turns a silent gap into a startup failure: a cross-data-source navigation left on this
  default is reported by the host-start check instead of being returned empty.
- **Where it's used**: registered once as the **open-generic** default by `AddApplication()`,
  `services.TryAdd(ServiceDescriptor.Scoped(typeof(INavigationPopulator<>), typeof(NullNavigationPopulator<>)))`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`, with the rationale in
  the comment above the call). The container prefers any closed `INavigationPopulator<TEntity>`
  registration over it, so a module registers a populator only for an entity with a cross-source
  navigation. The notification composition relies on that default rather than a closed
  registration: a comment in
  `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs` states
  that `PushNotification`'s populator is the open-generic `NullNavigationPopulator<>`. Read by
  [`NavigationPopulatorStartupValidator`](group-07-persistence-ef-core.md#navigationpopulatorstartupvalidator),
  whose `IsHandled` switch
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Navigation/NavigationPopulatorStartupValidator.cs`)
  calls `Handles` on any populator that implements the coverage contract and trusts one that does
  not: a hand-written populator without the contract counts as handling every navigation of its entity
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Navigation/INavigationPopulatorCoverage.cs`).
- **Caveats**: because the default handles nothing, a host whose entity has an unsupported
  navigation and no closed populator fails at start with an `InvalidOperationException` naming each
  `{Entity}.{Navigation} -> {Target}`. The check
  resolves no populator at all when nothing is unsupported, so a single-database host pays only one
  reflection pass.

### INavigationDescriptor<in TEntity>
> MMCA.Common.Application · `MMCA.Common.Application.Services.Navigation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/INavigationDescriptor.cs` · Level 8 · interface

- **What it is**: the declaration of one navigation that needs manual loading: what it is called,
  which include flag turns it on, and how to load it for a batch of parents.
- **Depends on**: [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) (Level 7, passed into
  `LoadAsync` so the descriptor can resolve its own read repository rather than capturing one).
- **Concept introduced, the descriptor as a self-contained Strategy.** `[Rubric §2, Design Patterns]`
  (Strategy: one descriptor per navigation, interchangeable behind the interface) and `[Rubric §12,
  Performance & Scalability]` (each `LoadAsync` is one batch query, not one per parent). The `in TEntity`
  contravariance mirrors [`INavigationPopulator<in TEntity>`](#inavigationpopulatorin-tentity)'s.
- **Walkthrough**
  - `PropertyName`: must match the EF/CLR property name, because
    [`DeclarativeNavigationPopulator<TEntity>`](#declarativenavigationpopulatortentity) matches it by
    string against [`NavigationMetadata.UnsupportedIncludes`](#navigationmetadata).
  - `RequiresChildren`: `true` means the caller's `includeChildren` gates this navigation,
    `false` means `includeFKs` does. One boolean instead of a
    [`NavigationType`](#navigationtype) value, because the populator only ever needs to pick between
    the two flags it was handed.
  - `LoadAsync(entities, unitOfWork, cancellationToken)`: batch-loads the navigation for
    all parents. Taking `IUnitOfWork` as a parameter (rather than a constructor dependency) is what
    lets descriptors be plain `new`-ed object literals in a populator's base-constructor argument list.
- **Why it's built this way**: declaring each cross-source navigation as a small descriptor lets one
  generic populator serve every entity, and keeps the descriptor free of Infrastructure: it depends
  only on [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork), an Application abstraction,
  and reaches storage through [`NavigationLoader`](#navigationloader) and the read repository
  ([ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html)).
- **Where it's used**: implemented by
  [`ChildNavigationDescriptor<TEntity, TParentId, TChild, TChildId>`](#childnavigationdescriptortentity-tparentid-tchild-tchildid)
  and [`FKNavigationDescriptor<TEntity, TChild, TChildId>`](#fknavigationdescriptortentity-tchild-tchildid);
  consumed as an `IReadOnlyList<INavigationDescriptor<TEntity>>` by
  [`DeclarativeNavigationPopulator<TEntity>`](#declarativenavigationpopulatortentity).

### NavigationLoader
> MMCA.Common.Application · `MMCA.Common.Application.Services.Navigation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NavigationLoader.cs` · Level 8 · class (static)

- **What it is**: the batch-loading engine. Two public static methods load a navigation for a whole
  collection of parents with a single bounded `WHERE key IN (...)` query each, and a cache keeps the
  compiled grouping delegates around.
- **Depends on**: [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)
  (Level 3, the constraint on the child type),
  [`IReadRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#ireadrepositorytentity-tidentifiertype)
  (Level 5, the read port it queries through),
  [`QuerySpecification<TEntity, TIdentifierType>`](group-03-querying-specifications.md#queryspecificationtentity-tidentifiertype)
  (Level 3, the base of its nested
  [`BoundedChildLoad<TChildEntity, TChildIdentifierType>`](#boundedchildloadtchildentity-tchildidentifiertype)
  read) and [`EntityQueryPipeline`](group-03-querying-specifications.md#entityquerypipeline) (Level 7,
  whose `MaxUnboundedResultLimit` sizes the row ceiling). BCL: `System.Linq.Expressions` and
  `System.Collections.Concurrent`.
- **Concept introduced, runtime expression-tree composition as N+1 prevention.** `[Rubric §12,
  Performance & Scalability]` (assesses query efficiency, N+1 avoidance and bounded reads). Loading
  the category items for a page of 200 speakers one at a time is 200 round trips. `NavigationLoader`
  instead: (1) collects the distinct key values off the parent collection; (2) builds a
  `child => keys.Contains(child.Key)` expression tree by hand, so EF can translate it to a single SQL
  `IN (...)`; (3) executes one bounded repository read; (4) groups the results into a dictionary keyed
  by that key and assigns each parent its match or its slice. The expression tree is built rather
  than written as a lambda because the key selector is supplied by the caller at runtime, so there is
  no compile-time lambda to write. The class remarks add the second rule: **every load
  is bounded**, and an overflow throws instead of returning a silently truncated collection.
- **Walkthrough**
  - `MaxChildRowsPerLoad`: `public const int` set to
    `10 * EntityQueryPipeline.MaxUnboundedResultLimit`. The pipeline ceiling is
    `KeysetPageRequest.MaxPageSize`
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryPipeline.cs`), which
    is 1,000 (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/KeysetPagination.cs`), so one
    load returns at most 10,000 child rows: ten per parent at the parent ceiling.
  - `CompiledExpressionCache`: a `static readonly ConcurrentDictionary<string, Delegate>`,
    process-wide, holding compiled selectors keyed by source type plus member access path.
  - **`LoadFKPropertyAsync`** handles the reference direction (a parent holds an optional
    key of one related entity). It null-guards `parents`, `parentKeySelector` and `assignAction`. The parent key selector is typed `Func<TEntity, object?>` so a nullable
    value-type key (`int?`) and a nullable reference key (`string?`) are both written
    `p => p.CategoryId`. Each parent's key is read once through `KeyOf` and the distinct present keys collected. If there are none it assigns
    `null` to every parent and returns without querying. Otherwise it runs one
    `LoadBoundedAsync`, groups by the compiled selector keeping the first match per key
    (`g.First()`), and assigns each parent its match or `null`, walking the keys it
    already read by index rather than re-running the selector. The callback is
    `Action<TEntity, TChildEntity?>`, a single entity, and the constraint is
    `TChildIdentifierType : notnull`, so `string` keys work as well as value types.
  - **`LoadChildrenPropertyAsync`** handles the one-to-many direction (children hold the
    FK back to the parent). Same null guards, then the distinct parent primary keys
    with no null filtering, an early return without a query when there are none (which means there are no
    parents), one `LoadBoundedAsync`, grouping into lists and an
    assignment of each parent's list, or an empty one. The constraint is
    `TParentIdentifierType : notnull`.
  - **`LoadBoundedAsync`**, private and shared by both: builds the `Contains` call over the
    key list with `Expression.Call(Expression.Constant(keys), List<TKey>.Contains, selector body)` and
    wraps it in an `Expression.Lambda<Func<TChildEntity, bool>>`, then reads through
    `childRepository.ListAsync(new BoundedChildLoad<...>(criteria), ...)`. When more
    than `MaxChildRowsPerLoad` rows come back it throws `InvalidOperationException` naming the child
    type, the key's member path, the number of keys and the parent type, and the two remedies (fewer parents per
    page, or the children's own paged endpoint).
  - **`KeyOf`**: a pattern `switch` over the selector's answer: `null` is "no key", a
    `TKey` is the key, and anything else throws `InvalidOperationException` naming both types.
  - [`BoundedChildLoad<TChildEntity, TChildIdentifierType>`](#boundedchildloadtchildentity-tchildidentifiertype): the nested specification each load runs, ordered by the child's primary key (`Id`,
    not the load's match key) so the ceiling is deterministic, and paged to one row past the
    ceiling.
  - **`GetOrCompileExpression`** builds the cache key as
    `"{TSource.FullName}:{memberPath}"` and `GetOrAdd`s the compiled delegate.
  - **`GetMemberPath`** walks the `MemberExpression` chain and joins the names with `.`,
    so the key is independent of the lambda's parameter name: `x => x.Category.Name` and
    `e => e.Category.Name` both key on `"Category.Name"`.
    A non-member body falls back to `expression.ToString()`. The overflow message reuses it.
- **Why it's built this way**: the predicate must stay an **expression** so EF translates it to
  server-side SQL, while the grouping selector must be a **compiled delegate** because it runs in
  memory over the materialized rows. Those are two different needs from the same
  `Expression<Func<TChild, TKey>>` argument, which is why the type both composes it into the criteria
  and compiles it. Caching the compiled form means the compilation cost is paid once per distinct
  selector for the life of the process. The ceiling is enforced server-side with one extra row, so an
  overflow is detected without materializing the rest, and it throws rather than truncating so a
  caller never receives a partial collection that looks complete. This is
  [ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html)'s loading engine.
- **Where it's used**: in `Source/`, called through the two descriptor classes below
  ([`ChildNavigationDescriptor`](#childnavigationdescriptortentity-tparentid-tchild-tchildid) in
  `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/ChildNavigationDescriptor.cs`
  and [`FKNavigationDescriptor`](#fknavigationdescriptortentity-tchild-tchildid) in
  `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/FKNavigationDescriptor.cs`),
  which is how [`DeclarativeNavigationPopulator<TEntity>`](#declarativenavigationpopulatortentity)
  reaches it. Exercised directly by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Navigation/NavigationLoaderTests.cs`
  and `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/DataSources/MultiSourceSqliteIntegrationTests.cs`.
- **Caveats**: the ceiling counts every row one load matches across the whole page of parents, so a
  page whose children exceed 10,000 rows fails the request with `InvalidOperationException` instead of
  returning data. A `fields=` request does not shrink the read: the query service trims the response
  after mapping the entities to DTOs, so these loads always read whole child entities.
  The `ToString()` fallback in `GetMemberPath` does include the parameter name, so two structurally
  identical non-member selectors written with different parameter names would occupy two cache
  entries. That is a duplicate entry, not a wrong result. The cache is unbounded, and its keys are
  derived from type names and member paths, both of which are finite per process.

> The two concrete descriptors, `ChildNavigationDescriptor` and `FKNavigationDescriptor`, are a
> **structurally identical sibling pair**: both are sealed
> [`INavigationDescriptor<in TEntity>`](#inavigationdescriptorin-tentity) data objects with four
> `required init` members whose `LoadAsync` delegates to [`NavigationLoader`](#navigationloader). The
> `ChildNavigationDescriptor` section below teaches the shared shape in full;
> `FKNavigationDescriptor` (further down, after the populator that consumes them both) lists only
> what differs. They keep separate `###` headings so cross-links to each resolve.

### ChildNavigationDescriptor<TEntity, TParentId, TChild, TChildId>
> MMCA.Common.Application · `MMCA.Common.Application.Services.Navigation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/ChildNavigationDescriptor.cs` · Level 9 · class (sealed)

- **What it is**: the one-to-many descriptor. It loads a child *collection* (for example
  `Speaker.SpeakerCategoryItems`) by fetching every child whose FK matches one of the parents'
  primary keys.
- **Depends on**: [`INavigationDescriptor<in TEntity>`](#inavigationdescriptorin-tentity) (Level 8,
  the interface it implements),
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)
  (Level 3, the constraint on `TChild`),
  [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) (Level 7, the source of the read
  repository), and [`NavigationLoader`](#navigationloader) (Level 8). BCL:
  `System.Linq.Expressions`.
- **Concept introduced, configuration objects made total by `required`.** `[Rubric §2, Design
  Patterns]` and `[Rubric §15, Best Practices & Code Quality]` (assesses whether the language's own
  guarantees are used instead of runtime checks). All four members are `required init`, so the
  compiler rejects a partially configured descriptor at the construction site; the
  descriptor itself carries no validation code. `[Rubric §4, DDD]` also applies: the relationship is
  *declared* in the domain with [`NavigationAttribute`](#navigationattribute) and *loaded* in the
  Application layer here, with neither layer referencing EF.
- **Walkthrough**
  - `PropertyName`: `required`, matched by string against
    [`NavigationMetadata.UnsupportedIncludes`](#navigationmetadata).
  - `RequiresChildren => true`: a hardcoded expression-bodied property, so this descriptor
    is always gated on `includeChildren`.
  - `ParentKeySelector`: `Func<TEntity, TParentId>`, a plain delegate because it runs
    in memory over already-materialized parents.
  - `ChildForeignKeySelector`: `Expression<Func<TChild, TParentId>>`, an **expression**
    rather than a delegate because [`NavigationLoader`](#navigationloader) has to translate it into
    the EF `Where` predicate.
  - `AssignAction`: `Action<TEntity, List<TChild>>`, the write-back callback that hands
    each parent its loaded children (the unit-test factory defaults it to a no-op in
    `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Navigation/ChildNavigationDescriptorTests.cs`).
  - `LoadAsync`: a one-expression delegation to
    `NavigationLoader.LoadChildrenPropertyAsync`, resolving the child repository with
    `unitOfWork.GetReadRepository<TChild, TChildId>()`. Note the descriptor holds no
    repository of its own: it is a value that can be constructed in a field initializer and only
    touches storage when invoked.
  - Constraints: `TParentId : notnull`, `TChild : AuditableBaseEntity<TChildId>`,
    `TChildId : notnull`.
- **Why it's built this way**: [ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html)
  requires cross-source includes to bypass EF `Include` without the Application layer knowing about
  EF or the physical split. Making the descriptor a pure data object with a single delegating method
  is what lets a module declare its navigations as a collection literal in a constructor argument.
- **Where it's used**: meant to be constructed inline in a per-entity populator's descriptor list. No
  production module in ADC, Store or Helpdesk constructs one today; the only call sites are in its unit
  tests, the `CreateDescriptor` factory in
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Navigation/ChildNavigationDescriptorTests.cs`
  and one inline construction in the same file.
  Consumed by [`DeclarativeNavigationPopulator<TEntity>`](#declarativenavigationpopulatortentity).

### DeclarativeNavigationPopulator<TEntity>
> MMCA.Common.Application · `MMCA.Common.Application.Services.Navigation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/DeclarativeNavigationPopulator.cs` · Level 9 · class (partial)

- **What it is**: the generic [`INavigationPopulator<in TEntity>`](#inavigationpopulatorin-tentity)
  that drives a list of [`INavigationDescriptor<in TEntity>`](#inavigationdescriptorin-tentity). It
  decides *when* each descriptor runs; the descriptors know *how*. It also declares, from those same
  descriptors, which navigations it covers.
- **Depends on**: [`INavigationPopulator<in TEntity>`](#inavigationpopulatorin-tentity) (Level 3),
  [`INavigationPopulatorCoverage`](group-05-cqrs-pipeline.md#inavigationpopulatorcoverage) (Level 2),
  [`INavigationDescriptor<in TEntity>`](#inavigationdescriptorin-tentity) (Level 8),
  [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) (Level 7),
  [`NavigationMetadata`](#navigationmetadata) (Level 2) and
  [`NavigationPropertyInfo`](#navigationpropertyinfo) / [`NavigationType`](#navigationtype);
  `Microsoft.Extensions.Logging` for its `ILogger<T>` and source-generated log method.
- **Concept introduced, declaration over implementation.** `[Rubric §2, Design Patterns]` (the
  descriptor list is a tiny declarative program that this class interprets by iteration) and
  `[Rubric §15, Best Practices & Code Quality]` (adding a cross-source navigation means adding one
  object literal to a collection expression, not writing a class). The same list answers two
  questions: what to load at request time (`PopulateAsync`) and what is covered at host start
  (`Handles`), so a navigation is declared once for both. `Handles` is the stricter of the two: it also
  requires the descriptor's `RequiresChildren` to fit the navigation's kind, which `PopulateAsync` does not
  compare. The class remarks state that contract.
- **Walkthrough**
  - Primary constructor: `IUnitOfWork unitOfWork`,
    `IReadOnlyList<INavigationDescriptor<TEntity>> descriptors` and
    `ILogger<DeclarativeNavigationPopulator<TEntity>> logger`, implementing both
    `INavigationPopulator<TEntity>` and `INavigationPopulatorCoverage`.
  - `PopulateAsync` first throws on a null `navigationMetadata`, then returns immediately when `entities.Count == 0` or
    `navigationMetadata.UnsupportedIncludes.Count == 0`: if every navigation is EF-resolvable, this
    populator does no work at all, even for an entity that declares descriptors.
  - It then builds a `HashSet<string>` of the unsupported include property names with
    `StringComparer.Ordinal`, making the per-descriptor membership test O(1) and case sensitive
    (ordinal, so `PropertyName` must match the CLR name exactly, which `nameof(...)` guarantees at
    a well-formed call site).
  - The descriptor loop runs in declaration order:
    `shouldLoad = descriptor.RequiresChildren ? includeChildren : includeFKs`, and the
    descriptor's `LoadAsync` is awaited only when `shouldLoad` **and** the descriptor's
    `PropertyName` is in the unsupported set. The two conditions are independent: the
    caller decides what it wants, the metadata decides what EF cannot do, and only the intersection
    is loaded. `.ConfigureAwait(false)` keeps the loop off the captured synchronization
    context.
  - A last loop logs a warning, through `LogUnhandledNavigation`, for every unsupported navigation
    that `Handles` rejects, so a navigation no descriptor loads is named rather than silently
    returned empty.
  - `Handles(NavigationPropertyInfo navigation)`: `true` when some descriptor has the
    same `PropertyName` (ordinal) **and** the matching gate, `RequiresChildren` equal to
    `navigation.Type == NavigationType.ChildCollection`.
  - `LogUnhandledNavigation`: a `[LoggerMessage]` at `LogLevel.Warning`, which is why
    the class is `partial`.
- **Why it's built this way**: the descriptors are awaited **sequentially**, one query per navigation
  per page, which keeps the shared `IUnitOfWork` safe to use: it hands out repositories over one
  `DbContext` per physical source, two navigations can target the same source, and
  EF Core forbids concurrent operations on one context. That is a correctness constraint, not an
  oversight: parallelizing here would require a separate context per navigation.
  `[Rubric §12, Performance & Scalability]` still holds, because the cost is O(navigations) queries
  rather than O(parents). The warning path exists for a host whose hosted services did not run,
  where the start-up check never fired.
- **Where it's used**: meant to be subclassed or constructed once per entity that has cross-source
  navigations and registered as that entity's closed `INavigationPopulator<TEntity>`, overriding the
  open-generic [`NullNavigationPopulator<TEntity>`](#nullnavigationpopulatortentity) default.
  [`NavigationPopulatorStartupValidator`](group-07-persistence-ef-core.md#navigationpopulatorstartupvalidator)
  reads its `Handles` answer at host start and names it in the failure message
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Navigation/NavigationPopulatorStartupValidator.cs`).
  No production module in ADC, Store or Helpdesk currently registers one (the
  open-generic default covers every entity; the comment in
  `MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/DependencyInjection.cs`
  says when a module would register one); the exercised call sites are the tests, for example
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Navigation/NavigationPopulatorStartupValidatorTests.cs`.
- **Caveats**: unlike the descriptors and
  [`NullNavigationPopulator<TEntity>`](#nullnavigationpopulatortentity), this class is
  **not** `sealed`, so a module can subclass it with its own descriptor list. A subclass must
  forward an `ILogger<DeclarativeNavigationPopulator<TEntity>>` to the base constructor. An empty
  descriptor list is legal but yields a populator that handles nothing, so the host-start check treats
  it exactly like the null default.

### FKNavigationDescriptor<TEntity, TChild, TChildId>
> MMCA.Common.Application · `MMCA.Common.Application.Services.Navigation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/FKNavigationDescriptor.cs` · Level 9 · class (sealed)

- **What it is**: the many-to-one sibling of
  [`ChildNavigationDescriptor`](#childnavigationdescriptortentity-tparentid-tchild-tchildid). It
  loads a single *reference* (the class doc's example is `Product.Category`): the parent
  holds an optional key of one related entity, and each parent receives the related entity whose key
  matches, or `null`.
- **Depends on**: identical to its sibling:
  [`INavigationDescriptor<in TEntity>`](#inavigationdescriptorin-tentity),
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype),
  [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork),
  [`NavigationLoader`](#navigationloader), and `System.Linq.Expressions`.
- **Concept**: the same `required init` data-object Strategy taught in the
  [`ChildNavigationDescriptor`](#childnavigationdescriptortentity-tparentid-tchild-tchildid) section;
  only the differences are listed below.
- **Walkthrough, what differs**
  - Three type parameters instead of four: there is no `TParentId`, because the join runs
    on the related entity's own key type, which `TChildId` already names.
  - Constraint `TChildId : notnull`, the same as the sibling's: a value type (`int`, `Guid`) and a reference
    type (`string`) are both valid keys.
  - `ParentKeySelector` is `Func<TEntity, object?>`: typed `object` so a nullable value-type
    key and a nullable reference key read the same way (`p => p.CategoryId`). A parent whose selector
    answers `null` receives `null`; a non-null value that is not a `TChildId` throws on load, in [`NavigationLoader`](#navigationloader)'s `KeyOf`
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NavigationLoader.cs`).
  - `ChildKeySelector`, `Expression<Func<TChild, TChildId>>`, selects the key on the related
    entity that the parent's key matches, usually its primary key, `c => c.Id`. The sibling's equivalent member is named `ChildForeignKeySelector` because there the
    selected column really is the foreign key.
  - `AssignAction` is `Action<TEntity, TChild?>`: a single entity or `null`, not a list.
  - `RequiresChildren => false`, so this descriptor is gated on `includeFKs`.
  - `LoadAsync` null-guards `unitOfWork`, then delegates to
    `NavigationLoader.LoadFKPropertyAsync` instead of the children overload; the
    `unitOfWork.GetReadRepository<TChild, TChildId>()` resolution is identical.
  - `PropertyName` is declared exactly as on the sibling.
- **Where it's used**: meant to be constructed inline in a per-entity populator's descriptor list for
  a cross-source reference. No production module in ADC, Store or Helpdesk constructs one today;
  the only call site is the unit test factory in
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Navigation/FKNavigationDescriptorTests.cs`,
  which wires `ParentKeySelector` to `p => p.RelatedId` (an `int?`) and
  `ChildKeySelector` to `c => c.Id`.
  Consumed by [`DeclarativeNavigationPopulator<TEntity>`](#declarativenavigationpopulatortentity).
- **Caveats**: because `ParentKeySelector` returns `object?`, a selector of the wrong key type (for
  example a `long?` against an `int` key) compiles and fails only when the load runs, with an
  `InvalidOperationException` naming both types. If more than one related
  row shares a key, the parent receives the first one (`g.First()` in [`NavigationLoader`](#navigationloader)), which
  is the one with the lowest `Id` because each load is ordered by the child's `Id`.


---
[⬅ Notifications (Push + In-App Inbox + Email)](group-10-notifications.md)  •  [Index](00-index.md)  •  [API Hosting, Middleware, Idempotency & DTO/Contract Mapping ➡](group-12-api-hosting-mapping.md)
