# ADR-115: Strongly Typed Identifiers as an Opt-In Capability, Aliases Still the Default

## Status
Accepted (2026-09-09). Revised 2026-09-19 (the alias count and the migration-surface census this
record quotes were re-measured, the `CheckIn` parameter run was corrected from "consecutive", and the
fitness rule's subclass list was completed; see the Revision (2026-09-19) at the end). Revised
2026-10-01 (the `TypeDescriptor` nullable-converter failure mode, the shipped public API surface and
the `CheckIn` parameter types were corrected). Revised 2026-10-06: the `string` identity-path
rationale was corrected, since `System.String` does implement `IParsable<string>`. Revised
2026-10-21: the alias count is 49 (47 `int`), `StronglyTypedIdMappings` ships two conversions
rather than four, and the public API surface is 53 declarations rather than 55. Revised
2026-10-26: anchors refreshed after `AddStronglyTypedIds` moved within the Infrastructure
`DependencyInjection.cs`. Revised 2026-11-12: MMCA.Helpdesk is the first adopter (one
identifier, `TicketCommentId`, which takes no alias and is named directly), the design-time option
`AddStronglyTypedIdAssembly` and the model-cache key joined the capability, and Decision points 12,
13 and 14 were amended and point 15 added accordingly; the alias count is 50 (48 `int`), see the
Revision (2026-11-12) at the end. Revised 2026-11-23: anchors refreshed after the Common
framework files and the ADC Conference alias file they cite moved; behavior, counts and adoption
are unchanged. Revised 2026-12-06: `NullableStronglyTypedIdValueConverter` was removed in v1.330.0
(the one converter serves an optional identifier), so the shipped public API surface is 53
declarations and the Infrastructure persistence tests 12 methods; anchors refreshed. Revised
2026-12-08: anchors refreshed after `ApplicationDbContext` was split into partial files by concern
and the Infrastructure `DependencyInjection.cs` and `CHANGELOG.md` lines moved; behavior unchanged.
Revised 2026-12-18: Decision point 9 describes filter-strategy resolution as it stands (no
per-identifier registration method exists, and the strategy is instantiated on each resolve with the
first instance kept); anchors refreshed.
**Revisits [ADR-048](048-primitive-identifier-type-aliases.md) and
[ADR-085](085-identifier-type-aliases-revisited.md)** by adding the capability those records deferred,
without a workspace-wide migration. ADR-048's decision (every entity identity is a primitive named through a
per-module `global using {Entity}IdentifierType = ...` alias) stays the default, with one deliberate
exception in the reference app (Decision point 13), and ADR-085's priced
deferral of a workspace-wide migration stays in force. What changes is that the wrapper struct is now
a first-class thing the framework supports, rather than a shape a team would have to hand-roll at six
boundaries.

## Context
ADR-048 chose primitive identifier aliases over wrapper structs. ADR-085 re-opened that choice on
2026-08-18, priced the migration in numbers (44 aliases, 43 of them `int`, 3,192 occurrences across
1,001 files, the August figures), deferred again, and replaced the open-ended "not now" with three
named revisit triggers: a production defect traced to an identifier transposition, a greenfield fifth
consumer, or a cross-module identifier count that keeps climbing. Those numbers keep moving. A
recount of the ten `GlobalUsings.*IdentifierType.cs` files on 2026-10-21 gives **49 aliases, 47 of
them `int`** (the newest is ADC Engagement's `ErasedUserIdentifierType`,
`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/MMCA.ADC.Engagement.GlobalUsings.IdentifierType.cs:6`);
the two exceptions are both `System.Guid` and both in ADC's Conference module
(`SessionAssetIdentifierType` and `SpeakerIdentifierType`,
`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:20`
and `:26`). The migration surface is ADR-085's figure to own: its census is re-measured at each of
its revisions and has grown well past the August figure.

**None of the three has fired, and this record is not claiming otherwise.** The trigger here is a
different one: the 2026-09-09 framework gap analysis of what a .NET application framework is expected
to ship. The strongly typed identifier is named in four separate "modern .NET building blocks" lists
and is present in five of the surveyed repositories, two of them through Vogen with an ADR of their
own. It is the only tactical-DDD building block MMCA.Common still lacks. That is a statement about
the framework's surface, not about the four repositories' identifier model, and the two are answered
separately: the framework ships the capability, and the aliases stay the default.

This is exactly the posture [ADR-104](104-smart-enums-as-opt-in-capability.md) records for
smart enumerations. A plain CLR enum is the default there; `Enumeration<T>` is complete, tested,
wired into JSON and EF Core, and adopted only by the reference app MMCA.Helpdesk. That record's own argument applies verbatim
here: the default should be the cheap type, the expensive case still needs an answer, and a
capability that is ready is what stops the first team that needs it from arriving with a hand-rolled
variant, its own JSON shape and its own `HasConversion` lambda pair.

The framework's generic parameter already admits a wrapper. `BaseEntity<TIdentifierType>` constrains
its identifier only to `notnull`
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/BaseEntity.cs:34-37`), and
`EntityControllerBase<TEntity, TEntityDTO, TIdentifierType>` and `IBaseDTO<TIdentifierType>` do the
same (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs:43`,
`MMCA.Common/Source/Core/MMCA.Common.Shared/DTOs/IBaseDTO.cs:9-10`). A `readonly record struct`
satisfies `notnull`, so nothing in the entity, DTO or controller hierarchy had to change and no
shipped signature moved. What was missing was everything around the type: JSON, EF Core mapping,
MVC route and query binding, filtering, OpenAPI and object mapping.

## Decision
**The framework ships strongly typed identifiers as an opt-in capability. The primitive aliases
remain the default identifier model, MMCA.Store and MMCA.ADC migrate nothing, the reference app
MMCA.Helpdesk wraps exactly one identifier to show the opt-in end to end, and nothing in the
framework pushes a consumer toward a wrapper.**

1. **The declaration is two lines, and the second one is a factory.**
   `IStronglyTypedId<TSelf, TValue>`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Identifiers/IStronglyTypedId.cs:60`) is
   self-referencing (`TSelf : struct, IStronglyTypedId<TSelf, TValue>`, `:61-62`) and declares
   exactly two members: a `TValue Value` getter (`:65`) and `static abstract TSelf From(TValue)`
   (`:72`). A wrapper is therefore:
   ```csharp
   public readonly record struct OrderId(int Value) : IStronglyTypedId<OrderId, int>
   {
       public static OrderId From(int value) => new(value);
   }
   ```
   The positional record struct supplies `Value`, structural equality, `GetHashCode`, `ToString` and
   `Deconstruct`; the interface supplies the rest.

2. **`IParsable<TSelf>` comes for free, as an explicit default implementation.** The interface
   derives from `IParsable<TSelf>` (`:60`) and implements both legs by forwarding to the shared
   helper (`:82-83`, `:94-98`). The one visible consequence is that those implementations are
   EXPLICIT, because that is the only form a default implementation of an inherited static abstract
   member can take: `OrderId.Parse("42", null)` does not compile against the wrapper, and a caller
   parses through `StronglyTypedId.Parse<OrderId, int>(text, provider)` or from any generic context
   constrained to `IParsable<T>`. This is documented on the interface (`:29-40`) and is not a defect;
   every framework boundary reaches the implementation through the interface.

3. **Four primitives are supported end to end, and the parse path is built once per primitive.**
   `StronglyTypedId.TryParse<TSelf, TValue>`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Identifiers/StronglyTypedId.cs:63`) defaults a null
   provider to `CultureInfo.InvariantCulture` (`:68`), because a route segment is never
   culture-formatted. `StronglyTypedIdValueParser<TValue>` (`:173`) builds the parser once per closed
   primitive in a static initializer (`:180`): `string` takes an identity path, because the route
   segment already is the value (`:190-191`), and everything else binds a closed
   `IParsable<T>.TryParse` (`:193-200`). The identity path is a choice rather than a necessity:
   on net10.0 `System.String` implements `IParsable<string>` explicitly, so the `IParsable` leg
   would accept it too. `int`, `long`, `Guid` and `string` are
   covered; any other `IParsable` primitive parses too.

4. **JSON is the bare primitive, through a factory registered once.**
   `StronglyTypedIdJsonConverterFactory`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Identifiers/StronglyTypedIdJsonConverterFactory.cs:22`)
   converts only a type that implements the contract for itself, and its nested converter serializes
   `value.Value` and reads the primitive back through `From`. Dictionary keys are covered too, so
   `Dictionary<OrderId, T>` serializes exactly like `Dictionary<int, T>` (`:53-70`). `AddAPI` adds
   the factory to `JsonSerializerOptions.Converters` beside `EnumerationJsonConverterFactory`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:69`, rationale at
   `:65-68`), for the same reason ADR-104 gives: an attribute would have to be repeated on every
   wrapper a consumer declares.

5. **MVC route and query binding goes through a `TypeConverter`, not through `IParsable`.** That is
   the empirical finding this record exists to write down: minimal APIs bind through
   `IParsable<T>`, but an MVC `[FromRoute]` or `[FromQuery]` scalar binds through
   `TypeDescriptor.GetConverter`, so `GET /orders/42` does not bind without one.
   `StronglyTypedIdTypeConverter<TSelf, TValue>`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Identifiers/StronglyTypedIdTypeConverter.cs:21`)
   converts to and from both text and the primitive, and delegates its text leg to the same
   `IParsable` implementation, so both routes parse identically.
   `StronglyTypedIdTypeConverters.Register` / `.RegisterAll` (`:89`, `:119`) register it through
   `TypeDescriptor.AddAttributes`, so no `[TypeConverter]` attribute is needed on a consumer's
   wrapper.

6. **One call is the whole opt-in.**
   `services.AddStronglyTypedIds(typeof(OrderId).Assembly)`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:483`) scans the named
   assemblies for wrappers, registers the `TypeConverter` for each, and registers a
   `StronglyTypedIdRegistry` singleton through `TryAddSingleton`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Identifiers/StronglyTypedIdRegistry.cs:22`). A host
   that never calls it keeps the aliases and sees no behavioural change anywhere.

7. **EF Core maps a wrapper as a PRE-CONVENTION type mapping, registered once on the base
   context.** `ApplicationDbContext.ConfigureConventions` resolves the registry with `GetService` and
   applies it
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs:148-150`);
   `StronglyTypedIdModelConfiguration.Apply`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Conventions/StronglyTypedIdModelConfiguration.cs:29`)
   declares `configurationBuilder.Properties(identifierType).HaveConversion(converterType, comparerType)`
   for each. Because it is the ONE base context every engine context inherits, SQL Server,
   PostgreSQL, SQLite and Cosmos all get the mapping with no engine branch, and it reaches every
   property of that type: keys, cross-module scalar references and owned-type members alike.
   Pre-convention rather than a model-finalizing convention is load-bearing: a converter attached at
   finalization arrives after the provider's value-generation conventions have inspected the
   property, and a wrapped `int` key would silently lose its store-generated strategy
   (`StronglyTypedIdModelConfiguration.cs:13-19`).

8. **The column stays the primitive, so adoption is not a migration.**
   `StronglyTypedIdValueConverter<TSelf, TValue>`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Conversions/StronglyTypedIdValueConverter.cs:33`)
   writes `Value` and reads through `From`; both legs go through a static helper rather than an
   inline lambda body, because a static abstract interface member cannot be invoked inside an
   expression tree (`:27-28`, `:40-42`). The same converter serves an optional identifier
   (`OrderId?`): EF lifts a non-nullable struct converter over `Nullable<T>` itself, so an unset
   identifier stays a NULL column and there is no nullable counterpart (`:21-25`).
   `StronglyTypedIdValueComparer<TSelf>` (`:57`) gives snapshot and equality semantics through `EqualityComparer<T>.Default`, which resolves to the
   record struct's compiler-generated `IEquatable<T>` rather than boxing.

9. **Filtering, sorting and lookup keep speaking primitives.**
   `StronglyTypedIdFilterStrategy<TSelf, TValue>`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/StronglyTypedIdFilterStrategy.cs:24`)
   parses the primitive the client sends, wraps it, and compares wrapper to wrapper so EF's converter
   turns both sides into the same column. It supports the equality family only (EQUALS, NOT EQUALS,
   IN, IS EMPTY, IS NOT EMPTY, `:28-31`): a record struct declares `==` and `!=` and nothing else, so
   there is no `>` to build a range predicate from, and an ordering operator on a wrapped column is
   refused by `ValidateFilters` as a 400 rather than silently widening the result set.
   `QueryFilterService.ResolveStrategy` derives the strategy from the property type
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/QueryFilterService.cs:438-449`),
   so a consumer registers nothing per identifier, and no method to do so exists. For an identifier
   type, each resolve instantiates a strategy (`:446`) and a per-type cache returns the first one
   stored (`:447`). Sorting is untouched: an `ORDER BY`
   over a converted column is the primitive's ordering
   ([ADR-034](034-generic-entity-query-layer.md) sort keys).

10. **OpenAPI documents a wrapper as its primitive, in two places.**
    `StronglyTypedIdSchemaTransformer`
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/OpenApi/StronglyTypedIdSchemaTransformer.cs:24`)
    rewrites the DTO schema, which the default generator would otherwise emit as an object with a
    `value` member. `StronglyTypedIdParameterTransformer` (`:74`) does the same for route and query
    parameters, which a schema transformer never sees: MVC's API explorer describes a
    `TypeConverter`-bound parameter as a plain string. Both are registered by `AddCommonOpenApi`
    on every document the host registers with its own `services.AddOpenApi()` (since v1.217.0 the
    framework registers no document of its own; see ADR-046)
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.cs:118-119`).

11. **Mapperly needs nothing in the normal case and one attribute in the other.** A DTO implements
    `IBaseDTO<TIdentifierType>` over the SAME identifier type its entity uses, so a wrapper maps to
    itself as a plain assignment. For a contract that deliberately keeps primitives on the wire,
    `StronglyTypedIdMappings<TSelf, TValue>`
    (`MMCA.Common/Source/Core/MMCA.Common.Shared/Identifiers/StronglyTypedIdMappings.cs:36`) supplies
    two conversions, `ToValue` (`:43`) and `ToIdentifier` (`:48`), as plain public static methods,
    reached with `[UseStaticMapper(typeof(StronglyTypedIdMappings<OrderId, int>))]`. An optional
    identifier needs no third method: Mapperly lifts the pair over `Nullable<T>` itself (`:25-27`).
    They carry no Mapperly attribute, so the Shared layer takes no dependency on
    `Riok.Mapperly.Abstractions`.

12. **A fitness rule holds the shape, and one repository gives it something to check.**
    `StronglyTypedIdsAreReadonlyRecordStructs`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.StronglyTypedIds.cs:34`)
    flags a wrapper that is not a struct, is not `readonly`, is not a record, or declares instance
    state beyond the wrapped value. It is exposed by `StronglyTypedIdTestsBase`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/StronglyTypedIdTestsBase.cs:10`)
    and subclassed in all four repositories' architecture tests: MMCA.Common
    (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/StronglyTypedIdConventionTests.cs:12`),
    MMCA.ADC
    (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Domain/StronglyTypedIdTests.cs:9`),
    MMCA.Store
    (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Domain/StronglyTypedIdTests.cs:3`)
    and MMCA.Helpdesk
    (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:248`).
    The first three are satisfied by having nothing to check. Helpdesk's is not vacuous: it runs
    over `TicketCommentId`, and adds a fact that the Tickets module declares exactly one wrapper,
    that type, over `int` (`ArchitectureTests.cs:253-269`), inside the template's child region
    (`:252` to `:270`) so a scaffold with no child collection passes the base vacuously (`:243-247`). The rule holds every
    wrapper any repo declares to the shape the converters,
    comparer and route binding are written against. The rule is deliberately separate from
    `ValueObjectsAreImmutableSealedInShared`: an identifier is not a `ValueObject` derivative, it has
    no validation to fail and no `Result`-returning `Create` factory, which is the same reasoning
    ADR-104 records for `Enumeration<T>` sitting outside that rule.

13. **Adoption is one identifier, in the reference app, and this record says so.** No production
    type in MMCA.Common, MMCA.Store or MMCA.ADC implements `IStronglyTypedId<,>`. MMCA.Helpdesk, the
    reference app and template source, declares one: the ticket comment id, a `readonly record struct`
    over `int`
    (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/Tickets/TicketCommentId.cs:19`,
    factory at `:22`). It also carries `[JsonConverter(typeof(StronglyTypedIdJsonConverterFactory))]`
    (`:18`), because the UI's typed HttpClient and the cache register no converter factory and must
    still write the bare integer (`:12-14`). The wrapper takes no alias. The module's alias file is
    linked into every project of the solution, so an alias in it may only name a type every project
    can see, and a wrapper is a type of its own module that another module's projects cannot
    reference
    (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/MMCA.Helpdesk.Tickets.GlobalUsings.IdentifierType.cs:3-7`).
    The file therefore declares the primitive ticket alias alone (`:8`), and the entity and its DTO
    name `TicketCommentId` directly
    (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/TicketComment.cs:17`,
    `MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/Tickets/TicketCommentDTO.cs:8`,
    `:16`), so one module shows both styles side by side.
    The web host opts in with one call over the module's Shared assembly
    (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:93-97`). The adoption needed no
    migration, as point 8 predicts: the column stays the `int` it was, and the newest migration in
    the Tickets migrations project (`20261130191802_InboxConsumerAndOutboxDeadLetters`) names no
    comment column.
    The only other implementations anywhere are fixtures in the framework's own test files, among
    them the design-time wrapper `DesignWrappedId`
    (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/DataSources/DesignTimeDbContextHelperTests.cs:579`).
    Of the 50 aliases in force across the four repositories on 2026-12-06 (48 `int`, two
    `System.Guid`), none names a wrapper, and
    no consumer needs a version-bump behaviour change:
    without a call to `AddStronglyTypedIds`, every framework site that reads the registry treats its
    absence as "no wrappers in use".

14. **The contract is pinned by framework tests, and now by an adopter's.** Helpdesk
    asserts that its design-time model maps the wrapped key through
    `StronglyTypedIdValueConverter<TicketCommentId, int>`
    (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Persistence/TicketCommentIdMappingTests.cs:33`,
    design-time option at `:64`) and serializes the wrapper with both framework factories registered
    (`MMCA.Helpdesk/Tests/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain.Tests/Tickets/TicketCommentIdTests.cs:33`).
    The framework's own test methods follow. Shared: 30 methods
    across `StronglyTypedIdTests.cs`, `StronglyTypedIdSerializationTests.cs` and
    `StronglyTypedIdTypeConverterTests.cs` (equality, the compile-time separation of two
    same-primitive identifiers, parsing, JSON round trips including null, nesting, collections and
    dictionary keys, and the `TypeDescriptor` registration, including the nullable-converter refresh). Infrastructure: 12 methods in
    `StronglyTypedIdPersistenceTests.cs` (8 facts plus four theories over the three relational
    engines), including per-engine model assertions for SQLite, SQL Server and PostgreSQL, a SQLite
    round trip that inserts through a real database and reads a generated wrapped `int` key back, a
    raw-column read proving the stored value is the primitive, and filter and sort translated to SQL;
    beside them, the design-time and model-cache wrapper tests of point 15 in
    `.../Persistence/DataSources/DesignTimeDbContextHelperTests.cs` (`:207-296`) and
    `.../Persistence/DataSources/ModelCacheKeyGateTests.cs` (`:180-198`).
    Application: 13 methods across the filter strategy and a Mapperly test mapper that maps both ways in both
    DTO shapes. API: 5 methods over a started in-memory host running the real `AddAPI` + `AddCommonOpenApi`
    pipeline (route binding, query binding, the 400 for an unparseable segment, a JSON body, and the
    OpenAPI document). Architecture: 4 fixture-driven methods in `StronglyTypedIdFitnessTests.cs` that the rule flags a
    non-record, a mutable record struct and a wrapper carrying extra state and says nothing about the
    two compliant shapes, plus the vacuous run of the shared base over the framework's own
    assemblies.

15. **Design time and the model cache know the declared set.** A migrations project builds its
    context outside the host, so it never sees the host's `AddStronglyTypedIds` call, and without a
    registry the design-time model has no converter for a wrapped key and fails naming the property
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Design/DesignTimeDbContextOptions.cs:232-234`).
    `DesignTimeDbContextOptions.AddStronglyTypedIdAssembly` (`:241`, over the list at `:236`; the
    same assembly added twice keeps one entry, `:244-247`) names the same assemblies the host
    passes. When the list is non-empty the design-time helper registers a `StronglyTypedIdRegistry`
    over it, and when it is empty the model builds exactly as before
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Design/DesignTimeDbContextHelper.cs:221-228`).
    Helpdesk's SQL Server migrations factory names the Tickets Shared assembly
    (`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.Migrations.SqlServer.Tickets/DesignTimeSQLServerDbContextFactory.cs:52`).
    Because the declared set changes the model, it also joins EF's model cache key:
    `ApplicationDbContext` resolves the registry while configuring and records its identifier types
    as one string of assembly-qualified names (`ApplicationDbContext.Model.cs:71-75`, property at
    `ApplicationDbContext.cs:110`, computed once per registry through a weak table at
    `ApplicationDbContext.cs:82`), and `DataSourceModelCacheKeyFactory`
    puts that string in the key
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/DataSourceModelCacheKeyFactory.cs:31`).
    Two contexts that declare different wrappers never share a cached model, and two registries
    over the same types do, because the key is the content rather than the registry instance
    (`ApplicationDbContext.cs:107-108`). Both design-time members are shipped public API
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/PublicAPI.Shipped.txt:621`, `:648`).

## Rationale
- **The gap was the plumbing, not the type.** A `readonly record struct` wrapping an `int` is four
  lines any team can write. What stops teams is the six boundaries around it: EF mapping and value
  generation, JSON, MVC binding, OpenAPI, filtering and object mapping. Shipping those once is the
  whole value, and it is the part a hand-rolled variant gets subtly wrong.
- **Recording an unadopted capability is cheaper than discovering it twice.** ADR-104 made this call
  for smart enumerations and [ADR-037](037-field-level-encryption-at-rest.md) for the encryption
  converter. The alternative, leaving the code in place with no record, reads as unfinished adoption
  to the next reader.
- **The aliases are still right for the four repos.** ADR-085's conclusion did not change, though its
  arithmetic did: its census, re-measured at each of its revisions, has grown well past the 3,192
  occurrences across 1,001 files it priced in August. There is still no incident traced to a
  transposition, and a partial migration is still worse than either endpoint. A surface that grows on
  its own makes the migration more expensive, not the deferral less sound. Nothing here proposes
  moving any of it.
- **A greenfield consumer now has a first-class path.** ADR-085's second trigger says a new
  application on the framework pays none of the migration cost and is the right place to build
  wrappers first. That path now exists as one DI call rather than as a research project, which is
  what would have made the trigger expensive to act on.
- **Pre-convention beats a finalizing convention, and the difference is invisible until it bites.**
  A converter attached at model finalization leaves a wrapped `int` key with no store-generated
  strategy, which surfaces as rows inserted with a zero key rather than as an error. Declaring the
  mapping before EF picks the strategy is what makes a wrapped key behave exactly like the primitive
  did, and the per-engine tests assert it explicitly.
- **The wire and the schema are unchanged, which is what makes the switch reversible.** JSON is the
  bare primitive and the column is the primitive, so a property can become a wrapper and go back
  without a contract change or a migration, exactly as ADR-104 argues for the smart-enum column.

### Alternatives considered
- **Vogen (or another source generator).** Two of the surveyed repositories use it, and it would have
  removed the `From` line from the declaration and generated the converters. Declined for two
  reasons. First, dependency placement: a generator package would sit in `MMCA.Common.Shared` and
  therefore in the transitive graph of every consumer's Domain layer, which is the layer this
  workspace keeps most deliberately dependency-free. Second, the ergonomic gap is one line: a
  `readonly record struct` plus a `static abstract` factory on the interface gives the same call-site
  experience, and the framework still has to own the EF, JSON, MVC, OpenAPI and Mapperly wiring,
  because those are decisions about THIS framework's boundaries rather than about the wrapper type.
  Choosing a generator would have added a dependency and kept all of the work.
- **A model-finalizing EF convention instead of a pre-convention type mapping.** It would have
  discovered wrappers from the model with no registry and no `AddStronglyTypedIds` call, which is
  more convenient. Declined because it runs after the provider's value-generation conventions and
  silently costs a wrapped `int` key its store-generated strategy.
- **Making a wrapper a `ValueObject` derivative.** Declined for the reason ADR-104 gives for
  `Enumeration<T>`: the value-object fitness rule requires a sealed record with a `Result`-returning
  `Create` factory, and an identifier has nothing to validate. A wrapper gets its own rule instead.
- **Migrating the aliases.** Out of scope by construction. ADR-085 priced it and deferred it, and
  none of its three triggers has fired.

## Trade-offs
- **Two identifier styles can now coexist in one codebase, and nothing prevents that.** A repo can
  wrap some identifiers and leave others primitive, and the reader cannot tell from the absence of a
  compiler error whether a call site is protected. ADR-085 named that as the reason the migration is
  all-or-nothing; this record does not fix it, it only makes the wrapped half possible. Helpdesk
  mixes the two styles in one module on purpose (Decision point 13), and only its own count fact
  (Decision point 12) pins how many wrappers it declares; nothing but prose holds any other repo
  to the aliases.
- **The ADR-085 transposition risk is only closed for adopters.** `CheckIn`'s five identifier
  parameters
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/CheckIns/CheckIn.cs:57-64`) are
  still three `int`s and two `int?`s (`sessionId` and `sponsorId`, `:61-62`). They are not five in a
  row, as this record previously said: a `CheckInScope` parameter sits between `userId` and the run of
  four that follows it, which narrows the transposable window without closing it, since four adjacent
  `int`-aliased parameters remain and an `int` converts implicitly to `int?`. Shipping the capability does not retire the risk; it makes retiring it a choice
  someone can now make cheaply for one aggregate at a time.
- **A capability adopted only by the reference app is lightly stress-tested.** Helpdesk's ticket
  comment id is a real key with a real column, a real route and a real design-time model (Decision
  points 13 and 15), but it is a child identifier in a sample app, not a production module with a
  wire history and a large query surface. The same honesty ADR-104 applies to `Enumeration<T>`
  applies here.
- **The `IParsable` implementations are explicit, so `OrderId.Parse(...)` does not compile.** That is
  the price of the two-line declaration: a default implementation of an inherited static abstract
  member has no non-explicit form. A wrapper that wants the pair publicly adds two forwarding lines.
- **Ordering filters are unsupported on a wrapped column.** A record struct has no `>`, so GREATER
  THAN and BETWEEN are refused with a 400 where the same column as a primitive accepted them. That
  is a deliberate narrowing, and it is a behaviour difference a client would notice if a column
  changed type.
- **Public API surface with one consumer.** The 53 declarations these types add across Shared,
  Infrastructure, API and Testing.Architecture are in the shipped baselines (`PublicAPI.Shipped.txt`
  in each of the four packages) and are frozen under
  [ADR-015](015-architecture-fitness-functions.md)'s RS0016/RS0017 gate; the two design-time
  members of Decision point 15 shipped with v1.289.0
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/PublicAPI.Shipped.txt:621`, `:648`).
  Removing any of it later is a breaking change to the package surface, recorded as one in
  `MMCA.Common/CHANGELOG.md`, as v1.330.0 did for the nullable converter (`:378`, `:384`).
- **EF discovery needs the type list up front.** The mapping has to be declared pre-convention, and
  at `ConfigureConventions` time no entity type exists yet, so the framework cannot discover wrappers
  from the model. `AddStronglyTypedIds` therefore takes assemblies: a host that declares a wrapper in
  an assembly it forgets to name gets EF's "the database provider does not support this type" at
  model build, which is loud but not self-explanatory.
- **`TypeDescriptor` registration is process-global.** `StronglyTypedIdTypeConverters.Register` calls
  `TypeDescriptor.AddAttributes`, which is not scoped to a host. In a process running two hosts (an
  in-memory test server pair) the registration is shared, and sharing is not free: `TypeDescriptor`
  caches the `Nullable<TId>` converter with whatever underlying converter it saw first, so if anything
  resolved it before registration, MVC treated an optional wrapped query parameter as a complex type
  and the request answered 500. `Register` therefore refreshes the nullable type after adding the
  attribute
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Identifiers/StronglyTypedIdTypeConverter.cs:102-111`),
  pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Shared.Tests/Identifiers/StronglyTypedIdTypeConverterTests.cs:60`.
  The registration is idempotent, but it is not per-container state.

## Related
[ADR-048](048-primitive-identifier-type-aliases.md) (the primitive alias decision this record leaves
in force),
[ADR-085](085-identifier-type-aliases-revisited.md) (the priced deferral and its three revisit
triggers, none of which is the trigger here),
[ADR-104](104-smart-enums-as-opt-in-capability.md) (the posture this record copies exactly:
the framework ships the capability, the default does not move, and the reference app is the
only adopter),
[ADR-006](006-database-per-service.md) (the cross-module scalar reference that concentrates the
transposition risk a wrapper closes),
[ADR-013](013-result-pattern.md) (the `Result` posture the parse helpers deliberately do NOT follow,
because `IParsable<T>` is a framework contract that throws),
[ADR-015](015-architecture-fitness-functions.md) (the public-API baseline that will freeze this
surface, and the fitness-function library the new rule joins),
[ADR-034](034-generic-entity-query-layer.md) (the sort, filter and lookup key contract a wrapped
column has to keep speaking),
[ADR-113](113-postgresql-as-a-first-class-engine.md) (the fourth engine the one base-context
registration reaches without an engine branch).

## Revision (2026-09-19)
The decision is unchanged: the framework still ships the capability, the aliases are still the
default, and adoption is still zero. Four facts this record borrowed were re-measured against source.

**The alias count is 48, not 44, and 46 of them are `int`, not 43.** Recounted directly from the ten
`GlobalUsings.*IdentifierType.cs` files: Common Domain 1, Common Shared 2, ADC Notification 2, ADC
Identity 1, ADC Engagement 10, ADC Conference 19, Store Catalog 6, Store Identity 2, Store Sales 3,
Helpdesk Tickets 2. The two non-`int` aliases are both `System.Guid` and both in ADC Conference
(`SessionAssetIdentifierType` at
`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:17`,
`SpeakerIdentifierType` at `:23`), so the "one exception" framing earlier records used no longer
holds. The Context and Decision point 13 carried the August figure of 44.

**The migration surface is ADR-085's to own, and it moved.** That record's 2026-09-19 census reports
3,767 alias-carrying lines across 1,192 files against the 3,192 across 1,001 this record quoted. The
Rationale said the arithmetic had not changed; it had, twice, and the deferral survives it on its
own merits rather than on the numbers standing still.

**`CheckIn`'s five identifier parameters are not consecutive.** `CheckInScope scope` sits between
`userId` and the four identifier parameters that follow it in the private constructor. All five are
still `int`-aliased, so the trade-off holds; the word "consecutive" was wrong.

**The fitness rule is subclassed in three repositories, not one.** MMCA.Common, MMCA.ADC and
MMCA.Store each declare a `StronglyTypedIdTestsBase` subclass over their own architecture map, and
all three pass vacuously. MMCA.Helpdesk declares none. Decision point 12 named only MMCA.Common,
which was true when written and had become incomplete.

## Revision (2026-10-01)
The decision is unchanged: the framework still ships the capability, the aliases are still the
default, and adoption is still zero. Three statements were corrected against source and several
citations re-anchored.

**`TypeDescriptor` sharing had a real failure mode, now mitigated.** The trade-off said the
process-global registration was idempotent and its practical effect nil. It was not: `TypeDescriptor`
caches the `Nullable<TId>` converter with the underlying converter it first saw, so a lookup made
before registration (another host in the same process, a library scanning types) left an optional
wrapped query parameter bound as a complex type and the request answered 500. `Register` now calls
`TypeDescriptor.Refresh` on the nullable type
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Identifiers/StronglyTypedIdTypeConverter.cs:102-111`),
pinned by a new fact
(`MMCA.Common/Tests/Core/MMCA.Common.Shared.Tests/Identifiers/StronglyTypedIdTypeConverterTests.cs:60`)
whose fixture is a seventh test file declaring a wrapper. The executed-test count is therefore 78
(Shared 34), not 77 (Shared 33).

**The public API surface is shipped, not unshipped.** All 55 declarations sit in the four packages'
`PublicAPI.Shipped.txt` files (Shared 34, Infrastructure 10, API 6, Testing.Architecture 5), and no
`PublicAPI.Unshipped.txt` carries any of them, so the surface is already frozen.

**`CheckIn`'s identifier parameters are not all `int`.** `sessionId` and `sponsorId` are
`SessionIdentifierType?` and `SponsorIdentifierType?`
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/CheckIns/CheckIn.cs:61-62`), so the
five are three `int`s and two `int?`s. The transposition risk stands, because an `int` converts
implicitly to `int?`.

Re-anchored: `EntityControllerBase.cs:43`, `StronglyTypedIdTypeConverter.cs:119` (`RegisterAll`),
`DependencyInjection.cs:366`, `ApplicationDbContext.cs:407-409`, `QueryFilterService.cs:399-417` and
`WebApplicationBuilderExtensions.cs:104-105`.

## Revision (2026-10-06)
The decision is unchanged: the framework still ships the capability, the aliases are still the
default, and adoption is still zero.

- **The `string` identity path is a choice, not a necessity.** Decision point 3 said `string` takes
  the identity path because it is the one supported primitive that does not implement
  `IParsable<string>`. On net10.0 `System.String` implements `IParsable<string>` and
  `ISpanParsable<string>` explicitly, so the `IParsable` leg (`StronglyTypedId.cs:193`) would accept
  it; the identity short-circuit (`:190-191`) stays the code path because the route segment already
  is the value.
- Anchors re-verified against current source. Three cited in the Revision (2026-10-01) have moved:
  `AddStronglyTypedIds` is now `DependencyInjection.cs:376`, the registry lookup is
  `ApplicationDbContext.cs:406-408`, and the transformer registration is
  `WebApplicationBuilderExtensions.cs:110-111`; `QueryFilterService.cs:399-417` still holds.

## Revision (2026-10-21)
Re-verified against current source. The decision is unchanged: the framework still ships the
capability, the aliases are still the default, and adoption is still zero. The alias count, the
Mapperly helper and the public API surface moved, and four anchors were re-pointed.

1. **The alias count is 49, 47 of them `int`.** ADC Engagement gained `ErasedUserIdentifierType = int`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/MMCA.ADC.Engagement.GlobalUsings.IdentifierType.cs:6`),
   taking Engagement to 11 (`:4-14`). Every other per-module count in the Revision (2026-09-19) still
   holds, and the two `System.Guid` aliases are unmoved
   (`MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:17` and `:23`). The Context and Decision
   point 13 now carry 49.
2. **`StronglyTypedIdMappings` supplies two conversions, not four.** The class
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Identifiers/StronglyTypedIdMappings.cs:36`) keeps
   `ToValue` (`:43`) and `ToIdentifier` (`:48`); the nullable pair is gone, and the doc comment
   (`:25-27`) records that Mapperly lifts the two methods over `Nullable<T>` itself. Decision
   point 11 is updated.
3. **The public API surface is 53 declarations, not 55.** Shared's `PublicAPI.Shipped.txt` carries
   32 `StronglyTyped` lines (down from 34, the removed nullable mapping pair), Infrastructure 10,
   API 6 and Testing.Architecture 5. No `PublicAPI.Unshipped.txt` carries any of them, so the surface
   is still all shipped. The Trade-offs bullet now says 53.
4. **The migration surface is cited by reference, not by figure.** The Context and Rationale quoted
   ADR-085's 2026-09-19 census as if current, and ADR-085 has re-measured it since. This record now
   points at ADR-085 for the figure rather than restating one that goes stale with every alias.
5. Anchors re-verified against current source: `AddStronglyTypedIds` is
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:382` (singleton
   registered through `TryAddSingleton` at `:391`), the registry lookup is
   `ApplicationDbContext.cs:407-409`, `QueryFilterService.ResolveStrategy` is
   `QueryFilterService.cs:413-424` (the `:399-417` recorded by the Revision (2026-10-06) note was
   correct then; the method moved on 2026-10-10), and `StronglyTypedIdMappings.cs:36`.

## Revision (2026-10-26)
Re-verified against current source. The decision is unchanged: the framework still ships the
capability, the aliases are still the default, and adoption is still zero. Only the opt-in entry
point moved within its file; its behavior is the same.

1. Anchors re-verified against current source: `AddStronglyTypedIds` is
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:401`; it builds the
   registry (`:405`), registers each wrapper's converter through
   `StronglyTypedIdTypeConverters.Register` (`:408`), and registers the singleton through
   `TryAddSingleton` at `:410`. Decision point 6 now carries these anchors (the Revision
   (2026-10-21) item 5 anchors stay as recorded). `StronglyTypedIdRegistry.cs:22` still holds.

## Revision (2026-11-12)
Re-verified against current source. The decision is unchanged: the framework still ships the
capability and the aliases are still the default. Adoption is one identifier, in the reference app,
and that identifier takes no alias.

1. **A strongly typed identifier takes no alias.** A module's alias file is linked into every
   project of the solution, the other modules' projects included, so an alias in it may only name a
   type every project can see: a primitive. A wrapper is a type of its own module, which another
   module's projects cannot reference, so an alias naming it stops the first module compiling as
   soon as a second module exists. Helpdesk's alias file states the rule
   (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/MMCA.Helpdesk.Tickets.GlobalUsings.IdentifierType.cs:3-7`)
   and declares `TicketIdentifierType = int` alone (`:8`); the module generator carries the same
   rule (`MMCA.Helpdesk/build/templates/overlay/mmca-app/build/add-module.ps1:719-721`). Code names
   `TicketCommentId` directly
   (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/TicketComment.cs:17`,
   `MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/Tickets/TicketCommentDTO.cs:8`).
   Decision point 13 is updated.
2. **The alias count is 50, 48 of them `int`.** Recounted directly from the ten
   `GlobalUsings.*IdentifierType.cs` files: Common Domain 1, Common Shared 2, Store Catalog 6, Store
   Identity 2, Store Sales 3, ADC Conference 19, ADC Engagement 13, ADC Identity 1, ADC
   Notification 2, Helpdesk Tickets 1. ADC Engagement gained `TicketIdentifierType` and
   `TicketImportRunIdentifierType`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/MMCA.ADC.Engagement.GlobalUsings.IdentifierType.cs:14-15`),
   taking it to 13 (`:4-16`), and Helpdesk Tickets declares one alias, not two. The two
   `System.Guid` aliases are unmoved (`MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:17` and
   `:23`). Decision point 13 now carries 50; the Context keeps its dated 2026-10-21 census.
3. Anchors re-verified against current source: `TicketCommentId.cs:19` (factory `:22`, converter
   attribute `:18`) and the web host's opt-in at
   `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:82-86` still hold.
4. **The public API surface is 55 declarations, all shipped.** v1.289.0 promoted the two
   design-time members of Decision point 15 into Infrastructure's shipped baseline
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/PublicAPI.Shipped.txt:500`, `:526`), taking
   Infrastructure's `StronglyTyped` lines to 12; Shared carries 32, API 6 and Testing.Architecture 5.
   The Trade-offs bullet now says 55.

## Revision (2026-11-23)
Re-verified against current source. The decision is unchanged: the framework still ships the
capability, the aliases are still the default, and adoption is still one identifier in the
reference app. The alias count (50), the test method counts (Shared 30, Infrastructure 13,
Application 13, API 5, Architecture 4) and the 55 shipped declarations all still hold. Only
anchors moved, in the live sections; the dated anchors in the earlier revisions stay as recorded.

1. Anchors re-verified against current source:
   - Context: the two `System.Guid` aliases are `SessionAssetIdentifierType` at
     `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:18`
     and `SpeakerIdentifierType` at `:24` (a comment line was added above them).
   - Decision point 4: `AddAPI` adds the factory at
     `MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:66`, rationale at
     `:62-65` (`:60` is the `EnumerationJsonConverterFactory` registration).
   - Decision point 6: `AddStronglyTypedIds` is
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:425`; it builds the
     registry (`:429`), calls `StronglyTypedIdTypeConverters.Register` (`:432`) and registers the
     singleton through `TryAddSingleton` (`:434`).
   - Decision point 7: `ConfigureConventions` resolves and applies the registry at
     `ApplicationDbContext.cs:520-522` (comment `:515-519`), below the restrict-by-default delete
     convention registered at `:513`.
   - Decision point 10: `AddCommonOpenApi` (`WebApplicationBuilderExtensions.cs:108`) registers the
     two transformers at `:117-118`.
   - Decision point 12: `StronglyTypedIdTestsBase` is declared at `StronglyTypedIdTestsBase.cs:10`;
     Helpdesk's exactly-one fact runs `ArchitectureTests.cs:236-252`, inside the child region
     marked at `:235` and `:253`.
   - Decision point 14: the design-time wrapper tests run `DesignTimeDbContextHelperTests.cs:209-294`
     and the model-cache wrapper facts `ModelCacheKeyGateTests.cs:166-184`.
   - Decision point 15: `DesignTimeDbContextOptions.cs` carries the failure-mode remarks at
     `:232-234`, the list at `:236`, `AddStronglyTypedIdAssembly` at `:241` and the dedupe at
     `:244-247`; `DesignTimeDbContextHelper.cs:241-248` registers the registry; in
     `ApplicationDbContext.cs` the key is recorded at `:443-448`, the property is `:217`, the weak
     table `:183` and the content-not-instance note `:214-215`.
   - Decision point 15 and Trade-offs: the design-time members sit at
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/PublicAPI.Shipped.txt:506` and `:532`.

## Revision (2026-12-06)
Re-verified against current source. The decision is unchanged: the framework still ships the
capability, the aliases are still the default, and adoption is still one identifier in the
reference app. The alias count (50, 48 `int` and two `System.Guid`) still holds. The persistence
converter set, the public API count and the Infrastructure test count moved with one v1.330.0
removal, and the live anchors were re-pointed; the dated anchors in the earlier revisions stay as
recorded.

1. **There is one EF value converter, and it serves optional identifiers too.**
   `NullableStronglyTypedIdValueConverter<TSelf, TValue>` was removed as a breaking change in
   v1.330.0 (`MMCA.Common/CHANGELOG.md:201`, `:207`) and no longer exists in MMCA.Common.
   `StronglyTypedIdValueConverter<TSelf, TValue>`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Conversions/StronglyTypedIdValueConverter.cs:33`)
   is the only converter: EF lifts a non-nullable struct converter over `Nullable<T>` itself, so an
   unset `OrderId?` stays a NULL column (`:21-25`). Decision point 8 is updated; the Revision
   (2026-11-23) statement that behavior was unchanged predates the removal.
2. **The public API surface is 53 declarations, all shipped.** Infrastructure's
   `PublicAPI.Shipped.txt` carries 10 `StronglyTyped` lines (down from 12, the removed class and its
   constructor), Shared 32, API 6 and Testing.Architecture 5; no `PublicAPI.Unshipped.txt` carries
   any of them. The Trade-offs bullet now says 53.
3. **The Infrastructure persistence tests are 12 methods, not 13**: four theories (`:24`, `:37`,
   `:51`, `:69`) and eight facts (`:80` to `:235`) in
   `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Conversions/StronglyTypedIdPersistenceTests.cs`.
   Decision point 14 is updated.
4. Anchors re-verified against current source:
   - Context: the two `System.Guid` aliases are `SessionAssetIdentifierType` at
     `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:20`
     and `SpeakerIdentifierType` at `:26`.
   - Decision point 4: `AddAPI` adds the factory at
     `MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:68`, rationale at
     `:64-67` (`:62` is the `EnumerationJsonConverterFactory` registration).
   - Decision point 6: `AddStronglyTypedIds` is
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:477`; it builds the
     registry (`:481`), calls `StronglyTypedIdTypeConverters.Register` (`:484`) and registers the
     singleton through `TryAddSingleton` (`:486`).
   - Decision point 7: `ConfigureConventions` (`ApplicationDbContext.cs:608`) resolves and applies
     the registry at `:637-639` (comment `:632-636`), below the restrict-by-default delete
     convention registered at `:630`.
   - Decision point 8: comparer `StronglyTypedIdValueComparer<TSelf>` at
     `StronglyTypedIdValueConverter.cs:57`, static-helper rationale `:27-28`, constructor legs
     `:40-42`.
   - Decision point 9: `QueryFilterService.ResolveStrategy` is `QueryFilterService.cs:438-449`
     (`StronglyTypedIdFilterStrategy.TryCreate` at `:446`).
   - Decision point 10: `AddCommonOpenApi` (`WebApplicationBuilderExtensions.cs:109`) registers the
     two transformers at `:118-119`.
   - Decision point 12: Helpdesk's subclass is `ArchitectureTests.cs:248`; its exactly-one fact runs
     `:253-269`, inside the child region marked at `:252` and `:270`, with the vacuous-pass note at
     `:243-247`.
   - Decision point 13: the web host opts in at
     `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:88-94`; the newest Tickets migration
     is `20261130191802_InboxConsumerAndOutboxDeadLetters` (after `20261124001713_AddTraceFlags`),
     and neither names a comment column; `DesignWrappedId` is declared at
     `DesignTimeDbContextHelperTests.cs:579`.
   - Decision point 14: the design-time wrapper tests run `DesignTimeDbContextHelperTests.cs:207-296`
     and the model-cache wrapper facts `ModelCacheKeyGateTests.cs:180-198`.
   - Decision point 15: `DesignTimeDbContextHelper.cs:221-228` registers the registry when the list
     is non-empty; in `ApplicationDbContext.cs` the key is recorded at `:559-564`, the property is
     `:125`, the weak table `:97` and the content-not-instance note `:122-123`;
     `DataSourceModelCacheKeyFactory.cs:31` puts the key in the tuple.
   - Decision point 15 and Trade-offs: the design-time members sit at
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/PublicAPI.Shipped.txt:599` and `:626`.

## Revision (2026-12-08)
Re-verified against current source. The decision is unchanged: the framework still ships the
capability, the aliases are still the default, and adoption is still one identifier in the
reference app. The registration, the pre-convention mapping and the model-cache key behave as
before; only their anchors moved, because `ApplicationDbContext` is now an abstract partial class
split by concern (`ApplicationDbContext.cs:29`, `ApplicationDbContext.Model.cs:16`). The dated
anchors in the earlier revisions stay as recorded.

1. Anchors re-verified against current source:
   - Decision point 6: `AddStronglyTypedIds` is
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:483`; it builds the
     registry (`:487`), calls `StronglyTypedIdTypeConverters.Register` (`:490`) and registers the
     singleton through `TryAddSingleton` (`:492`). `StronglyTypedIdRegistry.cs:22` still holds.
   - Decision point 7: `ConfigureConventions` is
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs:112`;
     it resolves and applies the registry at `:141-143` (comment `:136-140`), below the
     restrict-by-default delete convention registered at `:134`.
     `StronglyTypedIdModelConfiguration.cs:29` still holds.
   - Decision point 15: the model-cache key is recorded in `OnConfiguring` at
     `ApplicationDbContext.Model.cs:64-68` (comment `:63`); in `ApplicationDbContext.cs` the
     property is `:110`, the weak table `:82` and the content-not-instance note `:107-108`;
     `DataSourceModelCacheKeyFactory.cs:31` still puts the key in the tuple.
   - Trade-offs: the v1.330.0 removal of `NullableStronglyTypedIdValueConverter` is recorded at
     `MMCA.Common/CHANGELOG.md:270` (release heading) and `:276` (the removed-surface entry); the
     class no longer exists in MMCA.Common source or tests.

## Revision (2026-12-18)
Re-verified against current source. The decision is unchanged: the framework still ships the
capability, the aliases are still the default, and adoption is still one identifier in the
reference app. Decision point 9's account of how a filter strategy is resolved was corrected, and
the live anchors that moved were re-pointed; the dated anchors in the earlier revisions stay as
recorded.

1. **There is no per-identifier strategy registration to call.** Decision point 9 said a consumer
   never calls `RegisterStrategy`. That method was removed in v1.324.0
   (`MMCA.Common/CHANGELOG.md:604`, `:616`): the built-in strategies are a `FrozenDictionary`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/QueryFilterService.cs:61`),
   and an identifier's strategy is derived from its type alone.
2. **An identifier's strategy is cached, but instantiated on each resolve.** Decision point 9 said
   `ResolveStrategy` builds the strategy on first use. After the built-in lookup (`:443`) it calls
   `StronglyTypedIdFilterStrategy.TryCreate` every time (`:446`), which creates an instance through
   `Activator.CreateInstance`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/StronglyTypedIdFilterStrategy.cs:82-83`);
   `IdentifierStrategies.GetOrAdd` (`:447`, cache declared at `:84`) then returns the first instance
   stored for that type and drops the new one. Filter results are the same either way.
3. Anchors re-verified against current source:
   - Decision point 4: `AddAPI` adds the factory at
     `MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:69`, rationale at
     `:65-68` (`:63` is the `EnumerationJsonConverterFactory` registration).
   - Decision point 7: `ConfigureConventions` is
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs:119`;
     it resolves and applies the registry at `:148-150` (comment `:143-147`), below the
     restrict-by-default delete convention registered at `:141`.
   - Decision point 13: `TicketCommentDTO` names the wrapper at `TicketCommentDTO.cs:8` and `:16`;
     the web host opts in at `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:93-97`
     (comment `:91-92`), one call over an assembly array that names the Tickets Shared project.
   - Decision point 15: the model-cache key is recorded at `ApplicationDbContext.Model.cs:71-75`
     (comment `:70`).
   - Decision point 15 and Trade-offs: the design-time members sit at
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/PublicAPI.Shipped.txt:621` and `:648`.
   - Trade-offs: the v1.330.0 removal of `NullableStronglyTypedIdValueConverter` is recorded at
     `MMCA.Common/CHANGELOG.md:378` (release heading) and `:384` (the removed-surface entry).
