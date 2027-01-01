# ADR-002: NavigationPopulators for Cross-Container Loading

## Status
Accepted

Revised 2026-10-06: four engines including PostgreSQL; Include support is classified by source identity on relational engines, with every Cosmos DB navigation unsupported. Revised 2026-12-06: an open-generic `NullNavigationPopulator<>` default replaces per-entity no-op populators, and a host-start validator fails on any unsupported navigation no populator covers. Revised 2026-12-08: anchors refreshed after the startup-validator registration moved in `MMCA.Common.Infrastructure/DependencyInjection.cs`; the decision is unchanged. Revised 2027-01-01: the `fields=` list trims the response after mapping or projection and is never passed to the query pipeline, so child loads still read whole entities; the 2026-12-03 revision, which capped child loads and reshaped `FKNavigationDescriptor`, is now named here.

## Context
The application supports multiple database backends (SQL Server, PostgreSQL, SQLite, Cosmos DB: the `DataSource` enum at `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IDataSourceService.cs`). EF Core's `.Include()` works on a relational engine (SQL Server, PostgreSQL, SQLite) when both ends live in the same physical database, and never on Cosmos DB, which is non-relational (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/CosmosDataSourceEngine.cs`). Navigation properties are tagged with `[Navigation]` (the attribute's `IsCollection` flag distinguishes a child collection from an FK reference). Whether a given navigation can actually be loaded via `Include` is *not* a static attribute value: it is classified at runtime by `NavigationMetadataProvider`, which asks `IDataSourceService.HaveIncludeSupport(declaringEntityType.FullName, targetEntityType.FullName)` with the two entity full names (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NavigationMetadataProvider.cs`, against the string overload at `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IDataSourceService.cs`, which also returns false when either entity has no registered `DataSourceKey`: `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/DataSourceService.cs`). Include is used only when both ends resolve to the same `DataSourceKey` and that engine is relational (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/DataSourceService.cs`); any other navigation (every Cosmos DB navigation, same container or not, and any cross-database navigation under database-per-service) is classified **unsupported** and routed to manual population instead.

## Decision
Each entity that has unsupported navigations gets a `INavigationPopulator<TEntity>` implementation. A `DeclarativeNavigationPopulator<TEntity>` base class (added in MMCA.Common) allows populators to be defined as a list of `INavigationDescriptor<TEntity>` declarations rather than imperative if-check boilerplate. No consumer module (ADC, Store, Helpdesk) registers a populator today: every entity runs on the `NullNavigationPopulator<>` default, so the mechanism is in place for the first cross-source navigation rather than in use.

Two descriptor types exist:
- `ChildNavigationDescriptor`: for child collection navigations (illustrative example: `Event.Rooms`)
- `FKNavigationDescriptor`: for FK reference navigations (illustrative example: `Product.Category`). The parent's key is read by `ParentKeySelector`, a `Func<TEntity, object?>` that answers `null` when the parent has no reference, so a nullable value-type key and a nullable reference key read the same way; `ChildKeySelector` selects the matching key on the related entity, usually its primary key; `AssignAction` is an `Action<TEntity, TChild?>` that receives the one match or `null`; and `TChildId` is constrained only to `notnull`, so `int`, `Guid` and `string` keys all fit (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/FKNavigationDescriptor.cs`).

Both delegate to `NavigationLoader`, which batch-loads related entities in a single `WHERE FK IN (...)` query to avoid N+1 problems. Every load is bounded: the parents are already capped by the query pipeline, and one load reads at most `NavigationLoader.MaxChildRowsPerLoad` child rows, ten per parent at the pipeline's parent ceiling, 10,000 rows (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NavigationLoader.cs`). The read is ordered by the child entity's primary key (`Id`) and asks for one row past the ceiling, so an overflow is detected server-side without materializing the rest (`NavigationLoader.cs`), and an overflow throws `InvalidOperationException` naming the relationship instead of returning a silently truncated collection (`NavigationLoader.cs`). The remedy is to request fewer parents per page, or to read the children through their own paged endpoint.

## Rationale
- **Multi-DB support**: The query pipeline automatically falls back from Include to NavigationPopulator when the data source reports navigations as unsupported.
- **Batch efficiency**: All related entities for all parents are loaded in one query per navigation, not per-parent.
- **Declarative**: The `DeclarativeNavigationPopulator` replaces the repeated per-navigation if-checks each populator used to carry. Each populator is now just a list of descriptors.

## Trade-offs
- Extra abstraction layer for SQL Server (where Include works fine). Mitigated: the populator is only called when the query pipeline's metadata says navigations are unsupported.
- Entities that need no manual loading register nothing: `AddApplication` registers an open-generic `INavigationPopulator<>` -> `NullNavigationPopulator<>` default, and a module registers a closed `INavigationPopulator<TEntity>` only for an entity with a cross-source navigation, which the container always prefers over the default (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`). The cost of that default is that a forgotten populator would load nothing, so `NavigationPopulatorStartupValidator` classifies every `[Navigation]` the host maps exactly as the query path does and fails host start when an unsupported one is not handled by the registered populator: the default handles nothing, a `DeclarativeNavigationPopulator<TEntity>` handles what its descriptors name, and a hand-written populator that does not declare its coverage through `INavigationPopulatorCoverage` is trusted (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Navigation/NavigationPopulatorStartupValidator.cs`; registered at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`).
- A navigation whose children exceed `MaxChildRowsPerLoad` for one page of parents fails loudly rather than loading partially. That is deliberate: a truncated child collection would look complete to the caller.

## Revision (2026-10-06)
- Context: the engine list now names all four `DataSource` values, adding PostgreSQL (`IDataSourceService.cs`).
- Context: Include support is stated as the code computes it, same `DataSourceKey` on a relational engine (`DataSourceService.cs`). Every Cosmos DB navigation is unsupported, not only cross-container ones (`CosmosDataSourceEngine.cs`), and the "certain SQLite configurations" case is dropped: SQLite is relational like SQL Server and PostgreSQL (`SqliteDataSourceEngine.cs`, `SQLServerDataSourceEngine.cs`, `PostgreSQLDataSourceEngine.cs`).
- Rationale: the "~30-40 lines per entity" figure is dropped as overstated; the Store adoption commit saved fewer lines per populator than that.
- Anchors and type names (`NavigationMetadataProvider`, `DeclarativeNavigationPopulator`, `ChildNavigationDescriptor`, `FKNavigationDescriptor`, `NavigationLoader`, `NullNavigationPopulator`) were re-verified against current MMCA.Common source.

## Revision (2026-12-03): bounded child loads and the reshaped FK descriptor
MMCA.Common v1.331.0. The descriptor and loader layer stays as decided.

- Child loads are capped at `MaxChildRowsPerLoad` (10,000) rows per load, ordered by the child key, and throw `InvalidOperationException` past the cap (`NavigationLoader.cs`). A `fields=` projection is applied by the query pipeline after the populator ran, so these loads always read whole child entities (`NavigationLoader.cs`).
- `FKNavigationDescriptor` takes `ChildKeySelector`, a `Func<TEntity, object?>` `ParentKeySelector`, an `Action<TEntity, TChild?>` `AssignAction`, and a `notnull` `TChildId` (`FKNavigationDescriptor.cs`); a non-null parent key of the wrong type throws on load (`NavigationLoader.cs`).

## Revision (2026-12-06)
Re-verified against current source. The populator, descriptor and bounded-loader decision is unchanged; the
"no-op populator per entity" trade-off no longer holds.

1. Trade-offs: an entity with no cross-source navigation needs no populator registration, because `AddApplication` registers the open-generic `NullNavigationPopulator<>` default (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`). `NavigationPopulatorStartupValidator` fails host start when an unsupported navigation is left on that default or is not named by a `DeclarativeNavigationPopulator<TEntity>` descriptor, judged through `INavigationPopulatorCoverage` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Navigation/NavigationPopulatorStartupValidator.cs`; `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Navigation/INavigationPopulatorCoverage.cs`).
2. Decision: no consumer module registers or implements a populator today, so every entity runs on the `NullNavigationPopulator<>` default and the `Event.Rooms` and `Product.Category` examples are illustrative. Child loads are ordered by the child entity's primary key `Id`, not by a descriptor's key selector (`NavigationLoader.cs`).
3. The code references in this ADR were re-checked against the source. `NavigationMetadataProvider` lives
   under `Services/Navigation/`.

## Revision (2026-12-08)
Re-verified against current source. The populator, descriptor, bounded-loader and startup-validator decision
is unchanged.

1. The code references in this ADR were re-checked against the source. `NavigationPopulatorStartupValidator`
   is registered through `services.TryAddEnumerable(...)` in
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`.

## Revision (2027-01-01)
Re-verified against current source. The populator, descriptor, bounded-loader and startup-validator decision
is unchanged. One statement in the 2026-12-03 revision no longer holds.

1. A `fields=` projection is no longer a step of the query pipeline: `EntityQueryParameters` carries no
   field list. `EntityQueryService` obtains the DTOs, by mapping the loaded entities or, on a list read
   that a registered projector can serve, straight from the query, and then shapes them to the requested
   fields through `QueryFieldService.ShapeCollectionData` (lists) or `QueryFieldService.ShapeData`
   (single reads). A read that needs a populator always takes the mapping path, because an unsupported
   navigation rules projection out
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs`). The
   conclusion drawn in that revision stands: `NavigationLoader` always reads whole child entities
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NavigationLoader.cs`).
2. Status: the 2026-12-03 revision was missing from the list of revisions and is now named there. It capped
   child loads at `NavigationLoader.MaxChildRowsPerLoad` and reshaped `FKNavigationDescriptor`:
   `ParentKeySelector` is typed `Func<TEntity, object?>` and `TChildId` is constrained to `notnull`, so
   value-type and reference-type keys read the same way; the related entity's key is selected by
   `ChildKeySelector`; and `AssignAction` receives the one match or `null` instead of a list.
