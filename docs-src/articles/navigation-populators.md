# EF Core Include chains are a trap: navigation populators decouple eager loading

> Series: MMCA.Common · Article #12 · Pillar P2/P3 · Group G11 · Rubric §8 · ADR-002 ·
> Status: grounded in `Website/docs-src/adr/002-navigation-populators.md` (revised 2026-12-08), `Website/docs-src/onboarding/group-11-navigation-populators.md`,
> and `MMCA.Common/AGENTS.md` (cross-source degrade convention). No em dashes.

**Subtitle:** `Include(x).Include(y).ThenInclude(z)` couples your read model to one physical database.
Here is the eager-loading boundary that batch-loads related data and survives a database split.

---

You write a query handler, you need the related rows, and EF Core hands you the obvious tool:

```csharp
var events = await _db.Events
    .Include(e => e.Rooms)
    .Include(e => e.EventSpeakers).ThenInclude(es => es.Speaker)
    .Include(e => e.EventQuestionAnswers)
    .ToListAsync();
```

It compiles. It works on your laptop against one SQL Server. And it has quietly made three decisions
you did not mean to make.

First, you asked the database to JOIN every one of those relationships into a single result set. For a
parent with several child collections, that is a cartesian product: rows multiply, the wire payload
balloons, and a list query that should return a page of events drags back a cross-product of rooms,
speakers, and answers. Second, you coupled the read model directly to the EF model. The shape of the
query now depends on the navigation properties EF knows about, so the day the physical storage changes,
the query changes with it. Third, and this is the one that bites later, you assumed every navigation
can be satisfied by a JOIN. The moment two related entities live in different physical data sources,
that assumption is false and `Include` simply cannot produce a JOIN.

## Why it matters

The cartesian explosion is the famous failure, and EF Core has a fix for it (`AsSplitQuery`), but
split query is a band-aid on the deeper problem: `Include` is a JOIN, and a JOIN only exists inside one
database.

A modular monolith that intends to extract modules into services later (the whole thesis of this
framework) is built database-per-service from day one (ADR-006). Two entities that are related in the
domain model can sit in different SQL databases, or one can live in a Cosmos container that has no
JOINs at all. The relationship is real. The physical storage cannot satisfy it in one query. An
`Include` chain that assumed otherwise does not degrade gracefully here. It breaks.

There is also a quieter coupling cost even when everything lives in one database. Every `Include` chain
is application code reaching down to name EF navigation properties. The read pipeline now knows the
persistence topology. When you split a module out, you have to hunt down and rewrite every one of those
chains. That is exactly the rewrite the framework exists to avoid.

## The MMCA answer: classify, then batch-load through a populator

MMCA.Common splits the question into three responsibilities that live in three different layers, and
no EF knowledge leaks upward.

The Domain layer declares only *what relationships an entity has*. A navigation property is tagged with
a plain `[Navigation]` attribute (`NavigationAttribute`) carrying one `IsCollection` flag (child
collection versus FK reference). The domain entity stays persistence-ignorant: zero EF dependency.

The Application layer decides *which navigations EF can actually load*. `NavigationMetadataProvider`
reflects over the entity's `[Navigation]`-tagged properties and, for each, asks the Infrastructure
boundary `IDataSourceService.HaveIncludeSupport` (passing the two entities' full type names) whether both
ends resolve to the same physical source on a relational engine. The result is a split:
`SupportedIncludes` (EF can JOIN these: one source, relational engine) and `UnsupportedIncludes` (these
need manual loading: the ends are split, either entity has no registered source, or the engine is Cosmos
DB, which has no JOINs even inside one container). Crucially, the Application
layer never references `Microsoft.EntityFrameworkCore` to make that call. The only component that knows
the physical topology is the data-source service at the Infrastructure edge.

The Application layer does the actual *batch loading*, through the populator (`INavigationPopulator<T>`
and `NavigationLoader` both live in `MMCA.Common.Application`; the EF execution they call is injected
from Infrastructure, so the populator itself never touches `Microsoft.EntityFrameworkCore`). Each entity with
cross-source navigations gets an `INavigationPopulator<TEntity>`. Every other entity needs no
registration at all: `AddApplication` registers `NullNavigationPopulator<>` as the open-generic default, a
textbook Null Object whose `PopulateAsync` is one `Task.CompletedTask`, so the pipeline always has
something to call and never branches on null, and a module's closed `INavigationPopulator<TEntity>`
registration always wins over that default.

```csharp
// The query pipeline runs a two-path strategy (EntityQueryPipeline):
//
// Path 1 - SupportedIncludes exist:
//   each becomes an EF .Include(); if any is a child collection, switch to AsSplitQuery()
//   (a single-query collection-Include + pagination truncates child rows - real bug, fixed here)
//
// Path 2 - UnsupportedIncludes exist:
//   sort + paginate the BASE query server-side (load only the requested page),
//   materialize it, THEN invoke the navigation populator on that one page.
//
// The populator never runs as an N+1: it pays the manual-load cost on one page of
// parents, not the whole table.
```

The batch loading itself is the part that kills N+1. `NavigationLoader` collects the distinct keys
across all parents on the page, builds a `WHERE childFK IN (...)` predicate as an expression tree at
runtime (so it translates to one SQL statement), runs it once through a read repository, groups the
results into a lookup, and assigns each parent its slice. That is one query per cross-source
navigation for the whole batch, then O(1) assignment per parent. The compiled grouping selectors are
cached, so repeated calls skip `Expression.Compile()`.

Every load is also bounded. The parents are already capped by the query pipeline, and one load reads at
most `NavigationLoader.MaxChildRowsPerLoad` children: ten per parent at the pipeline's 1,000-parent
ceiling, so 10,000 rows. The read is ordered by the child entity's primary key (`Id`), so the ceiling is
deterministic, and asks for one row past the ceiling, so
an overflow is detected server-side without materializing the rest, and it throws an
`InvalidOperationException` that names the relationship instead of handing back a collection that is
silently cut short. The remedy is in the message: request fewer parents per page, or read the children
through their own paged endpoint.

Writing that classify-and-load boilerplate by hand means repeating the same checks in every populator: is
this navigation requested, is it unsupported, which loader applies. The declarative layer removes it. A navigation is described once as an
`INavigationDescriptor<TEntity>` (a `ChildNavigationDescriptor` for collections, an
`FKNavigationDescriptor` for references), and `DeclarativeNavigationPopulator<TEntity>` drives a list of
them. A reference descriptor reads the parent's key through `ParentKeySelector`, a function that answers
`null` when the parent has no reference, matches it against `ChildKeySelector` on the related entity
(usually its primary key), and hands each parent its one match, or `null`, through `AssignAction`; the
key type only has to be non-null, so `int`, `Guid` and `string` keys all fit. For the `Event` in the
opening example, the whole populator would be a `DeclarativeNavigationPopulator<Event>` constructed with
three `ChildNavigationDescriptor`s for `Rooms`, `EventSpeakers`, and `EventQuestionAnswers`. No
imperative loading code at all. Once an entity has a declarative populator, adding a new cross-source
navigation to it is "add one descriptor," not "write a new loader." The descriptor list is a constructor
argument that DI cannot supply on its own, so an entity still on the `NullNavigationPopulator<>` default
first gets a closed registration that supplies it (a small subclass or a factory), and that registration
replaces the Null Object for that entity.

That mechanism is in place rather than in use. No consumer module (ADC, Store, Helpdesk) registers a
populator today: every entity in those applications resolves to the open-generic default. The first
cross-source navigation is what turns it on.

## The boundary that survives extraction

Here is why this is not over-engineering. When you split a module's data out and a relationship's two
ends move to different physical sources, the EF model's `CrossDataSourceDegradeConvention` drops the FK constraint
and the navigations from the model (the scalar FK columns and a compensating index survive; the foreign
entity type is removed). Independently, `NavigationMetadataProvider` reads the same entity-to-source
registry and starts reporting that navigation as `Unsupported`, so the query pipeline routes it to the
populator path. The populator loads it once it carries a descriptor for that navigation, and a split
that leaves one uncovered does not ship quietly. `NavigationPopulatorStartupValidator`, a hosted service
that `AddInfrastructure` registers, classifies every `[Navigation]` the host maps exactly as the query
path does and fails host start with a message naming each unsupported navigation no registered
populator handles: the `NullNavigationPopulator<>` default handles none, and a declarative populator
handles only what its descriptors name. So the split means adding that one descriptor (and, for an
entity still on the default, the declarative registration that carries it), not rewriting the query.

The application code that issued the query never changes. The read handler still asks for events with
their rooms and speakers. With both ends in one database, EF JOINs them. With the ends split, the
populator batch-loads them across the source boundary. Cross-source consistency is the outbox's job; cross-source eager
loading is the populator's job. Neither is a JOIN, and neither requires you to rewrite the query.

The boundary has a precise reach. The populator reads the child rows through
`IUnitOfWork.GetReadRepository`, which opens a context for the child entity's own data source, so it
covers any host that can reach both databases. Once a module moves into its own process (each ADC
service host declares exactly one database), a cross-module read crosses the process boundary through a
gRPC adapter instead, not through a populator.

This is the same line that runs through the whole framework: the transport choice (one database or two)
lives at the edge, and your business logic does not know which it got.

## Trade-offs, honestly

ADR-002 names three of these rough edges (the extra abstraction, the open-generic default and its
startup check, and the load ceiling); the reflection cost is documented in
`Website/docs-src/onboarding/group-11-navigation-populators.md`, and the last is the deliberate scope of
the design.

- **Extra abstraction for the single-database case.** For a pure single-SQL-Server host where `Include`
  always works, the populator is a layer you do not strictly need. It is mitigated by being free at
  runtime there: the populator is only invoked when the metadata actually reports an unsupported
  include, and otherwise no populator runs at all. You pay in concepts, not in cycles.
- **A forgotten populator is caught at host start, not at query time.** Entities that need no manual loading
  register nothing, because the open-generic `NullNavigationPopulator<>` default covers them. The price
  of that default is that a missing populator would load nothing, so the startup check refuses to boot
  a host with an unsupported navigation no populator covers. It judges coverage through
  `INavigationPopulatorCoverage`, so a hand-written populator that does not declare its coverage is
  trusted: the check is exactly as precise as the populator's own declaration.
- **The classification is runtime reflection (cached).** The supported/unsupported split is computed by
  reflecting over properties, then cached per `(entity type, navigation kind)`. The first query for a
  shape pays the reflection cost once.
- **A load has a ceiling, and it fails loudly.** A page whose children exceed 10,000 rows for one
  navigation throws rather than loading part of the collection. That is the intended answer, because a
  truncated child list looks complete to the caller, but it means a wide page over a high-fan-out
  relationship needs a smaller page size or its own paged endpoint for the children.
- **It is eager loading, not a general ORM.** This is a deliberate, narrow boundary for cross-source eager
  loading on a paged read. It is not trying to replace EF for the co-located case, and it does not give
  you cross-source JOINs (those do not exist); it gives you batch loads.

## Apply this even without MMCA

The pattern ports to any stack that might outgrow one database:

1. **Stop assuming a relationship is a JOIN.** Treat "can these two be loaded together in one query?"
   as a runtime capability question, not a static fact baked into your read code.
2. **Batch-load, never N+1.** When you cannot JOIN, collect the parent keys and issue one
   `WHERE fk IN (...)` per relationship, then assign in memory. One query per relationship for the whole
   page beats one query per parent.
3. **Keep the topology knowledge at one edge.** The component that knows which entity lives where should
   be the only one that knows. Everything above it asks "what should be loaded," not "where does it
   live."
4. **Make the extension point declarative.** Describe each loadable relationship once as data (name, key selectors,
   assign callback) and drive a list of them, so adding a relationship is a one-liner, not a new class.

The rule of thumb: an `Include` chain is a promise that two things share a database. If you might ever
break that promise, do not encode it in your query code.

---

**What we covered:** why `Include` chains couple your read model to one physical database and break
across data sources, how MMCA.Common classifies navigations as supported or unsupported and routes the
unsupported ones through `INavigationPopulator` batch loading, and why that same boundary lets a
cross-source relationship degrade automatically when a module's data moves to its own source, with no
query rewrite.

**Next in the series:** optimistic concurrency, where a database-managed RowVersion goes out as an
`ETag` and comes back in a required `If-Match` header, so on a guarded action a stale edit is refused with a
412 instead of a silent lost update.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the 2-minute ADR-002 behind this
pattern, or `dotnet add package MMCA.Common.API` and try it.*
- Repo: `https://github.com/ivanball/MMCA.Common`
- ADR-002 (navigation populators): `Website/docs-src/adr/002-navigation-populators.md` in the docs site.

*Tags: .NET, C Sharp, Software Architecture, Entity Framework Core, Microservices*

*Notes: 2026-12-24: the "Next in the series" teaser names the 412 a stale guarded write gets
(`MMCA.Common.API/Concurrency/SupportsIfMatchAttribute.cs:179-204`), not a 409. Earlier:
verified type/behavior names: `NavigationAttribute`/`[Navigation]`, `IsCollection`,
`NavigationMetadataProvider`, `IDataSourceService.HaveIncludeSupport`, `SupportedIncludes`/
`UnsupportedIncludes`, `EntityQueryPipeline` (Path 1 `AsSplitQuery`, Path 2 populator delegate),
`NavigationLoader` (`WHERE FK IN (...)` expression-tree batch load), `INavigationPopulator<TEntity>`,
`NullNavigationPopulator<TEntity>`, `DeclarativeNavigationPopulator<TEntity>`,
`ChildNavigationDescriptor`/`FKNavigationDescriptor`, `CrossDataSourceDegradeConvention`,
`NavigationPopulatorStartupValidator`, `INavigationPopulatorCoverage`. Trade-offs drawn from ADR-002 and
`group-11-navigation-populators.md`, stated as trade-offs, not hidden.
**2026-12-11 run (v1.344.0, `MMCA.Common/FACTS.md:14`; update-medium wf_8bed0277-173):** six body
corrections and an anchor sweep. Paths under `Source/` are relative to `MMCA.Common/`. (1) Header cites
ADR-002 revised 2026-12-08 (`Website/docs-src/adr/002-navigation-populators.md:6`), absorbing the
2026-12-06 decision change. (2) The no-op populator is the open-generic default registered by
`AddApplication` (`Source/Core/MMCA.Common.Application/DependencyInjection.cs:54-60`); a closed
registration wins. Body paragraph on the populator and trade-off bullet 2 rewritten: the old "a
registration line per entity" cost is gone, replaced by the host-start check
`NavigationPopulatorStartupValidator` (`Source/Core/MMCA.Common.Infrastructure/Persistence/Navigation/NavigationPopulatorStartupValidator.cs:11-24`,
`IHostedService` `:36-40`, throw `:46-58`, coverage judgment `:108-113`), registered by `AddInfrastructure`
(`Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:275-276`); `NullNavigationPopulator.Handles`
is false (`NullNavigationPopulator.cs:24`); a declarative populator's coverage is its descriptors
(`DeclarativeNavigationPopulator.cs:66-74`) and an unhandled navigation reached at runtime logs a warning
(`:54-57`); ADR-002:27, :45. (3) Child loads are ordered by the child's primary key `Id`, not "the child
key" (`Source/Core/MMCA.Common.Application/Services/Navigation/NavigationLoader.cs:229-230`, `:240-241`;
ADR-002:46). (4) `EventNavigationPopulator` and `LivePollNavigationPopulator` no longer exist (deleted in
MMCA.ADC d89bdf529, 2026-11-30); a Grep of `MMCA.ADC/Source` for `NavigationPopulator` finds only the
`INavigationPopulator<T>` constructor parameters of five `*EntityQueryService` classes. The Event example
is now framed as illustrative, and a paragraph states no consumer module registers a populator (ADR-002:12;
`group-11-navigation-populators.md:225`; Store `Source/` Grep for `DeclarativeNavigationPopulator` or
`NavigationDescriptor` finds nothing; Helpdesk registers none,
`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/DependencyInjection.cs:22-25`). (5) The closed registration that supplies the descriptor list is
"a subclass or a factory", not a required subclass: the constructor takes the list
(`DeclarativeNavigationPopulator.cs:22-25`) and the validator's remedy is "Register a
DeclarativeNavigationPopulator<TEntity> ... with a navigation descriptor" (`NavigationPopulatorStartupValidator.cs:56-57`).
(6) Extraction section: a split left uncovered fails host start instead of returning the navigation
unloaded. Trade-offs lead now credits ADR-002 with three bullets (ADR-002:25-28). Anchor moves, superseding
the older entries below, which stay as recorded: `EntityQueryPipeline.cs:53-56` -> `:55-56`; `:199-202`
-> `:185-188`; Path 1 `:132-143` -> includes `:134-135`, with `AsSplitQuery` decided in Infrastructure
`Persistence/Repositories/SpecificationEvaluator.cs:103` via `Persistence/EFQueryableExecutor.cs:19-23`;
Path 2 `:176-202` -> `:163-197`; `UnitOfWork.cs:75-77` -> `GetReadRepository` `:85-94`;
`MMCA.Common/AGENTS.md:136` -> `:138`; `EntityQueryService.cs:37,94` -> ctor `:36-41`, null guard `:98`;
`NavigationLoader.cs:239-240` -> `:240-241`, class `:21` -> `:39`, compiled cache `:27` -> `:51`,
`Contains` predicate -> `:195-199`, `GroupBy` -> `:109,173`, cache lookup -> `:254`;
`NullNavigationPopulator.cs:11`/`:19` -> `:13`/`:21`; `DeclarativeNavigationPopulator.cs:14-16`/`:30-37` ->
ctor `:22-25`/load loop `:45-52`. Unchanged and re-read: `NavigationLoader.cs:45`, `:207-212`;
`NavigationMetadataProvider.cs:20`, `:28`; `MMCA.ADC/AGENTS.md:76`.
**2026-12-03 run (v1.331.0 carrier 981ecf18):** two additions, no correction. (1) The per-load child
ceiling: `NavigationLoader.MaxChildRowsPerLoad` is `10 * EntityQueryPipeline.MaxUnboundedResultLimit`
(`Source/Core/MMCA.Common.Application/Services/Navigation/NavigationLoader.cs:45`; the pipeline ceiling
1,000 at `Source/Core/MMCA.Common.Application/Services/Query/EntityQueryPipeline.cs:25` via
`KeysetPageRequest.MaxPageSize`, value in `Source/Core/MMCA.Common.Application/PublicAPI.Shipped.txt:1782`),
read ordered by the child key with one row past the ceiling (`NavigationLoader.cs:239-240`) and an
overflow thrown with the remedy in the message (`:207-212`); body paragraph after the batch-load
paragraph and a new trade-off bullet. (2) The reference descriptor's shape: `ParentKeySelector`
`Func<TEntity, object?>`, `ChildKeySelector`, `AssignAction` `Action<TEntity, TChild?>`, `TChildId : notnull`
(`Source/Core/MMCA.Common.Application/Services/Navigation/FKNavigationDescriptor.cs:16-19`, `:33`, `:39`,
`:42`). Header grounding cited ADR-002 revised 2026-12-03. The older anchors below are as recorded;
paths under `Source/` are relative to `MMCA.Common/`.
**2026-11-25 run (v1.319.0):** one body correction and four anchor moves. (1) The single-database
trade-off said the `NullNavigationPopulator` no-ops when no include is unsupported; in fact no
populator of any type is invoked then: the pipeline takes the populator path only when
`UnsupportedIncludes.Count != 0` (`Source/Core/MMCA.Common.Application/Services/Query/EntityQueryPipeline.cs:53-56`)
and calls the populator only for a non-empty page (`:199-202`), so the bullet reads "otherwise no
populator runs at all". (2) Anchors moved, corrected in the entries below: cross-source degrade
convention `MMCA.Common/AGENTS.md:118` -> `:136`; one database per ADC host `MMCA.ADC/AGENTS.md:64` ->
`:76`; `LivePollNavigationPopulator` registration `DependencyInjection.cs:61` -> `:67`; the
no-populator comment for PointsEntry/LeaderboardOptIn `:81-83` -> `:87-89`. Every other anchor below
re-read this run and unchanged (`UnitOfWork.cs:68,75`, `EntityQueryService.cs:37,94`,
`DeclarativeNavigationPopulator.cs:14-16,27-34`, `NullNavigationPopulator.cs:19`, ADR-002:25-27,32).
**2026-10-29 run:** four corrections. (1) The trade-offs lead no longer credits all four
bullets to ADR-002: its Trade-offs section names only the extra abstraction and the no-op populator
(`Website/docs-src/adr/002-navigation-populators.md:25-27`); the cached reflection is from
`group-11-navigation-populators.md:54-56,358-361`. (2) "Add one descriptor" is scoped to an entity that
already has a declarative populator: the descriptor list is a constructor parameter
(`DeclarativeNavigationPopulator.cs:14-16`), so a Null Object entity needs a subclass
(`EventNavigationPopulator.cs:11-13`) and a replacing registration (example
`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/DependencyInjection.cs:67`). (3) The
extraction story is scoped to a data-source split the host can still reach: children load through
`GetReadRepository`, which opens a context for the child's `DataSourceKey`
(`Source/Core/MMCA.Common.Infrastructure/Persistence/UnitOfWork.cs:75-77`), while an ADC service host
declares exactly one database (`MMCA.ADC/AGENTS.md:76`); subtitle, extraction section and recap
reworded to match. (4) Header source moved from `MMCA.Common/CLAUDE.md`, which now only imports
`AGENTS.md`, to `MMCA.Common/AGENTS.md:136`; `EventNavigationPopulator` anchor widened to `11-36`.
**2026-10-22 run (v1.250.0):** four body corrections. (1) The "30 to 40 lines per entity" figure is
gone, matching ADR-002's 2026-10-06 revision that drops it as overstated
(`Website/docs-src/adr/002-navigation-populators.md:32`). (2) `HaveIncludeSupport` takes entity full
names, not types (`NavigationMetadataProvider.cs:96`, string overload `IDataSourceService.cs:70`), and
is supported only for the same `DataSourceKey` on a relational engine, false when either entity is
unregistered (`DataSourceService.cs:31-32,35-38`); co-located Cosmos navigations are unsupported
(ADR-002:6,9). (3) The populator requirement is scoped to entities read through `EntityQueryService`
(ctor `EntityQueryService.cs:37`, null guard `:94`); ADC registers none for PointsEntry,
LeaderboardOptIn, CheckIn and AttendeeBadge (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/DependencyInjection.cs:87-89`).
(4) "picks it up automatically" became a precise account: the degrade convention and the metadata
provider each read the registry, the pipeline routes unsupported includes to the populator
(`EntityQueryPipeline.cs:53-54`), and a declarative populator loads only declared unsupported
properties (`DeclarativeNavigationPopulator.cs:30-37`) while the Null Object loads nothing
(`NullNavigationPopulator.cs:19`).
Anchors confirmed in the 2026-10-22 run (current values in the 2026-12-11 entry above):
`NavigationAttribute.cs:10` (`IsCollection` `:16`),
`NavigationMetadataProvider.cs:20` (cache keyed by `(Type, NavigationType)` `:28`),
`EntityQueryPipeline.cs:132-143` (Path 1, `AsSplitQuery` on a child collection `:141-142`),
`:176-202` (Path 2 sort, page, materialize, then populate), `NavigationLoader.cs:21` (expression-tree
`Contains` predicate `:71-75,144-148`, `GroupBy` `:89,162`, compiled-selector cache `:27,178-180`),
`INavigationPopulator.cs:9`, `NullNavigationPopulator.cs:11`, `DeclarativeNavigationPopulator.cs:14`,
`ChildNavigationDescriptor.cs:15`, `FKNavigationDescriptor.cs:14`,
`CrossDataSourceDegradeConvention.cs:10-34`, ADC `EventNavigationPopulator.cs:11-36`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/`, deleted since).*

- Full series index: https://ivanball.github.io/writing.html
