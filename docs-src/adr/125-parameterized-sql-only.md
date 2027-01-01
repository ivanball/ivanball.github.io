# ADR-125: Parameterized SQL Only, Enforced by a Fitness Gate

## Status
Accepted (2026-09-19). Revised 2026-10-01: citations refreshed and MMCA.Helpdesk counted as the fourth subclassing repo. Revised 2026-10-06: the relational limit is now a conditional registration that fails at container validation, not a `NotSupportedException` on the first statement. Revised 2026-10-07: the Cosmos-default failure is an unresolved-service error raised at startup only where the container is validated on build (Development under the default builder) and otherwise on first resolution, and the CHANGELOG anchors are refreshed after the v1.233.0 release. Revised 2026-10-21: the source comments now state the same Development-build versus first-resolution timing the ADR does, the `SET IDENTITY_INSERT` exemption is described as the SQL Server explicit-key insert dialect with a best-effort toggle-off on the failure path, and anchors are refreshed after v1.250.0. Revised 2026-10-26: anchors refreshed after v1.261.0. Revised 2026-10-28: anchors refreshed after v1.265.1. Revised 2026-11-23: the `SET IDENTITY_INSERT` call site states its reasoning in a plain comment with no `S2077` suppression, MMCA.ADC takes the base scan unchanged (Notification is now a mapped module), and anchors are refreshed after v1.315.0. Revised 2026-12-06: the Common allow-list reason now names the `CA2100` suppression on `SaveChangesAsync`, so the ADR no longer calls it stale, and anchors are refreshed after v1.338.0. Revised 2026-12-08: anchors refreshed after v1.341.0. Revised 2026-12-18: the trade-off on the textual scan now says the testing package ships its own IL reader, which this rule does not use, and the CHANGELOG anchors are refreshed after v1.346.0. Revised 2027-01-01: the one allow-listed file is now `UnitOfWorkSaver.cs`, which took over the `SET IDENTITY_INSERT` statements from `DbContextFactory.cs`; the raw-overload trap is described as an interpolated string literal rather than a `FormattableString` argument; the vacuous-scan guard is limited to a scan that finds no directory at all; and the scan covers more projects, because the MMCA.ADC and MMCA.Store maps now attribute every module's Contracts project and the MMCA.Helpdesk map adds the Identity module.

## Context
The supported way to read data is the repository plus specification contract
([ADR-055](055-repository-and-specification-contract.md)), and LINQ answers almost everything. It does
not answer a window function, a recursive CTE or a vendor-specific operator, so a framework that
refuses hand-written SQL outright pushes those reads into whatever each module improvises. The
question is not whether raw SQL exists, it is what shape the one supported door has.

EF Core offers the dangerous and the safe form of every raw call as overloads that differ by one
word: `FromSqlRaw` beside `FromSql`, `SqlQueryRaw` beside `SqlQuery`, `ExecuteSqlRaw` and
`ExecuteSqlRawAsync` beside `ExecuteSql` and `ExecuteSqlInterpolated`. The `*Raw` half takes a plain
`string`, so a statement built by concatenating a caller-supplied value into a `WHERE` clause compiles
and runs, which makes injection a code-review question rather than a build failure, and every distinct
value produces its own statement text, so the server cannot reuse a plan. The interpolated half takes
a `FormattableString` and turns every hole into a command parameter. Worse, an interpolated string
literal passed to a raw overload binds to its `string` parameter with the values already inlined, so
the parameters are silently lost, which is exactly the mistake a reviewer skims past
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/RawSqlConventionTestsBase.cs`).
Two call sites that look identical, opposite safety, and the difference is three letters.

The framework also runs on four engines ([ADR-018](018-polyglot-persistence.md)), and one of them has no SQL
command surface at all, so "raw SQL" cannot be offered as a capability every host has. Before v1.192.0 the
landing shape for a raw scalar read was four keyless `ValReturn<T>` entities mapped to no table and queried by
nobody (`MMCA.Common/CHANGELOG.md`); the pair of additions this record covers shipped in v1.192.0
(`MMCA.Common/CHANGELOG.md`, the interface and the fitness base).

## Decision
Give raw SQL exactly one door whose signature makes the unsafe call uncompilable, and ban the four raw
EF members in module code with a fitness test rather than a guideline.

- **The contract accepts `FormattableString` and nothing else.** `IRawSqlQueryExecutor`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRawSqlQueryExecutor.cs`)
  has two entry points, `QueryAsync<T>` and `QuerySingleOrDefaultAsync<T>`, both typed
  `FormattableString`. A concatenated statement is a `string` and does not bind to either method, so
  injection on this path is a compile error rather than a review item, and the statement text stays
  stable across calls so the server keeps its plan. `T` is a scalar or an unmapped DTO whose
  properties match the selected columns by name. The interface lives in Application, so
  a module reaches hand-written SQL without referencing EF Core.
- **The relational limit is explicit and named, not implied.** `EFRawSqlQueryExecutor`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/EFRawSqlQueryExecutor.cs`)
  resolves the host's default physical source, and it is registered only when that default
  source is on a relational engine
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`, registration). A Cosmos-default host has no registration, so a service that injects the interface there
  fails with an unresolved-service error rather than on its first statement. The interface
  (`IRawSqlQueryExecutor.cs`), the executor (`EFRawSqlQueryExecutor.cs`) and the
  registration method (`DependencyInjection.cs`) all document the missing registration and
  its timing: at container build in Development, where the default host validates the container, and
  on first resolution elsewhere (`IRawSqlQueryExecutor.cs`, `EFRawSqlQueryExecutor.cs`, `DependencyInjection.cs`). No host in the four repos sets `ValidateOnBuild` itself, and the
  hosts that register the executor build through `WebApplication.CreateBuilder` (for example
  `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`), so the container is validated at
  startup only where the default builder turns validation on (the Development environment), and
  elsewhere the error appears the first time a dependent service is resolved.
- **The statement joins the caller's unit of work.** The executor takes its context from the scoped
  `IDbContextFactory` and calls EF's `Database.SqlQuery<T>` on it (`EFRawSqlQueryExecutor.cs`), so the read
  shares the caller's connection and any transaction an `ITransactional` command opened. It is registered
  scoped, by the call that follows the singleton `IQueryableExecutor` and deliberately not a singleton itself
  (`DependencyInjection.cs`), and is `internal sealed` (`EFRawSqlQueryExecutor.cs`), so the abstraction is the
  only public surface.
- **The ban is a test, not a paragraph.** `ModuleCode_UsesParameterizedSqlOnly`
  (`RawSqlConventionTestsBase.cs`) scans the `.cs` files of every mapped module and fails on member
  access to `FromSqlRaw`, `SqlQueryRaw`, `ExecuteSqlRaw` or `ExecuteSqlRawAsync`, skipping
  whole-line comment lines. The failure message names the four members, says why they are
  unsafe, and names the replacements, so the test output is the instruction.
- **A fully vacuous scan is a failure, not a pass.** If the scan finds no directory at all (the map
  declares no modules, or no project folder matches a mapped name), the test fails with an explanation
  and a pointer to the override. The guard checks the directory list as a whole and nothing below it: in
  the default scan, one mapped project whose folder no longer carries the expected name drops out without
  a failure while the others are still found, and directories that hold no `.cs` file to read pass.
- **Scope is every project a module owns, not just its Application layer.** The default scan walks the
  repo's `Source/` tree for each project name the map attributes to a business module,
  because a raw statement is as dangerous in a module's Infrastructure as in its Application.
- **`AllowedFiles` is an adoption ratchet, and today it holds one entry across four repos.** The base declares
  it empty and skips a file whose name is listed. MMCA.Common lists exactly one file, `UnitOfWorkSaver.cs`,
  with the reason inline
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Cqrs/RawSqlConventionTests.cs`): the `SET
  IDENTITY_INSERT` statement has no parameterized form, because a T-SQL identifier cannot be a command
  parameter, and the schema and table names are read off EF model metadata rather than caller input
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/UnitOfWorkSaver.cs`,
  the OFF statement built and run, or run best-effort through `TryToggleOffAsync` when the save fails, both
  built from the identity group's schema and table). The statement comes from the engine's explicit-key insert
  dialect (selected in `UnitOfWorkSaver.SaveChangesAsync` and passed down to
  `SaveExplicitKeyGroupsAsync`, which runs the statement), and SQL Server is the one engine that implements it
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/SQLServerDataSourceEngine.cs`).
  The call site restates the same reasoning in a plain comment above the ON statement (`UnitOfWorkSaver.cs`),
  with no analyzer suppression on the method that issues it. The same reasoning appears a third time as a
  `CA2100` suppression on `SaveChangesAsync` (`UnitOfWorkSaver.cs`), the method that selects the dialect,
  rather than on the method that runs the statement, and the allow-list reason names that `CA2100` suppression
  on `SaveChangesAsync` as the matching one (`RawSqlConventionTests.cs`). MMCA.ADC declares no override, so it
  inherits the empty list
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/RawSqlConventionTests.cs`, with the reason
  written in its class documentation), and MMCA.Store declares the empty list explicitly
  (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/RawSqlConventionTests.cs`). MMCA.Helpdesk
  leaves the list un-overridden on purpose, so the scaffold hands an adopter an empty list rather than an
  inherited exemption
  (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`). The three
  application repos therefore start at zero: the rule blocks every new raw call site rather than ratcheting
  down from an inherited set.
- **All four repos subclass the same body.** MMCA.Common declares no business modules, so its subclass
  redirects the scan onto the framework's own Application and Infrastructure projects
  (`RawSqlConventionTests.cs`), on the grounds that the one place shipping a raw-SQL surface is
  the one place that must not leave a concatenated statement lying around as the example. MMCA.ADC
  takes the base scan unchanged (`RawSqlConventionTests.cs`); its map attributes the thin
  Notification module's Application, Shared, API and Contracts projects to a module, so the default
  scan already covers it
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/AdcArchitectureMap.cs`). MMCA.Store
  takes the base scan unchanged too
  (`RawSqlConventionTests.cs`), and so does MMCA.Helpdesk
  (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`).

## Rationale
- **A signature outranks a guideline.** Both halves of this decision aim at the same thing from
  different directions: the contract removes the unsafe call from the type system, and the fitness test
  removes the unsafe call from the code that never touches the contract. Either alone leaves a door
  open (the interface does not stop a module calling EF directly; the test does not give a module
  anywhere good to go), which is why both shipped in one release.
- **Executable beats documented.** This is the enforcement style
  [ADR-015](015-architecture-fitness-functions.md) sets and
  [ADR-109](109-feature-by-folder-convention.md) applies to folder layout: a convention that exists
  only in prose gets followed until somebody is in a hurry, while a failing test whose message names
  the fix needs nobody to remember anything.
- **Plan stability is the second prize and it is not small.** The parameterized form keeps one
  statement text across every value, so the server reuses its cached plan instead of compiling one per
  distinct literal.
- **An empty ratchet is worth stating.** The `AllowedFiles` list exists so a repo with existing raw
  call sites can adopt the rule the day it lands instead of after a cleanup. Three of the four repos
  needed nothing, and the fourth needed one file for a statement T-SQL cannot parameterize at all, so
  the exemption surface is a known, justified constant rather than a growing list.
- **Relational-only is a stated limit rather than an assumption.** Under
  [ADR-018](018-polyglot-persistence.md) a host can default to Cosmos DB, which speaks its own query
  language. Withholding the registration on such a host turns the limit into a dependency-resolution
  failure (at startup where the container is validated, otherwise when the first dependent service
  is resolved), which is earlier and more legible than a provider-level error on the first
  statement; the real options stay the same (express the read with LINQ, or move the entity to a
  relational source).

## Trade-offs
- **`FormattableString` blocks the accident, not the intent.** `FormattableStringFactory.Create` builds
  a `FormattableString` out of an already-concatenated string with no interpolation holes, and the
  executor accepts it like any other. The contract makes the careless path uncompilable and leaves a
  deliberate one open, so this is a large reduction in exposure, not a proof of safety.
- **Interpolating an identifier fails at the server.** Every hole becomes a parameter, so a table or
  column name interpolated into the statement produces an error at execution time rather than working.
  That is the correct outcome and it is still a runtime failure, which is precisely why
  `SET IDENTITY_INSERT` needed an exemption instead of a rewrite.
- **The fitness test is a textual scan with the limits of one.** The package carries no Roslyn
  dependency, this rule does not use the IL reader the package's call-graph rules use, and reflection
  cannot see member usage inside method bodies, so the rule reads source text
  (`RawSqlConventionTestsBase.cs`). A match inside a string literal or a trailing comment is
  a false positive that has to be parked in `AllowedFiles`, and the regex names exactly four EF members, so concatenated SQL reaching the database some other way (raw ADO.NET, a micro-ORM, a
  stored procedure body) is not matched at all.
- **`AllowedFiles` matches on file name, not path**. Exempting `UnitOfWorkSaver.cs` exempts
  every file with that name inside the scanned directories, which is a wider hole than the entry reads.
- **The default scan covers module code only**. A project the map does not attribute to a module (the
  service hosts, gateways, AppHosts and migrations projects) and every test project are outside it
  unless a subclass widens it. MMCA.Common's subclass
  replaces the scan with exactly two framework projects, `MMCA.Common.Application` and
  `MMCA.Common.Infrastructure`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Cqrs/RawSqlConventionTests.cs`),
  so the framework's API, hosting, Aspire, MCP and testing packages are outside it too; no consumer
  widens its scan.
- **One source, the default one.** The executor resolves the host's default physical source
  (`EFRawSqlQueryExecutor.cs`), so a statement that must run against a named non-default source has
  no route through this interface today.
- **The Cosmos refusal is discovered at run time, not at compile time.** The missing registration is
  documented (`IRawSqlQueryExecutor.cs`), but it surfaces as a resolution failure: at host
  startup only where the container is validated on build (the Development environment under the
  default builder), otherwise on the first resolution of a dependent service. Nothing at compile
  time tells a module author that the host it will be deployed into defaults to a non-relational engine.

## Revision (2026-10-01)
No decision or rationale changed. The repo count moves from three to four: MMCA.Helpdesk also subclasses
`RawSqlConventionTestsBase` and leaves `AllowedFiles` empty
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`), so the ratchet
still holds one entry across all four repos.

## Revision (2026-10-06)
- The relational limit changed shape in v1.218.0 (`MMCA.Common/CHANGELOG.md`): the executor no
  longer throws `NotSupportedException` naming Cosmos DB. It is registered only when the default
  source is relational (`DependencyInjection.cs`), so a Cosmos-default host that injects
  `IRawSqlQueryExecutor` fails at container validation. The Decision, Rationale and Trade-offs bullets
  now say so. The v1.192.0 entry (`CHANGELOG.md`) still records the original exception, as a
  dated entry should.
- The registration is now the `AddRawSqlQueryExecutor` call after the singleton `IQueryableExecutor`
  (`DependencyInjection.cs`), not a direct scoped registration; the executor is `internal sealed`.
- The `SET IDENTITY_INSERT` statements take their schema and table from the identity group
  (`DbContextFactory.cs`); the EF metadata origin is stated in the `S2077` suppression
  comment.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The decision, the executor, the interface, the fitness base, the one-entry
`AllowedFiles` ratchet and every consumer subclass are unchanged. The timing of the Cosmos-default failure was
stated more strongly than the hosts support.

1. The Cosmos-default failure is an unresolved-service error whose timing depends on the host. No host
   in the four repos sets `ValidateOnBuild` (no match in any of their source trees); the hosts that
   register the executor build through `WebApplication.CreateBuilder` (for example
   `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`), whose default validates the container
   on build only in the Development environment. Elsewhere the error surfaces the first time a
   dependent service is resolved. The Decision, Rationale and Trade-offs bullets now say so; the
   registration itself is unchanged (`DependencyInjection.cs`). The source comments still say
   "fails when the container is validated" (`IRawSqlQueryExecutor.cs`, `EFRawSqlQueryExecutor.cs`, `DependencyInjection.cs`), which is the narrower wording
   this revision corrects; they are left for a source change.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The decision, the `FormattableString`-only contract, the conditional
relational registration, the fitness base, the one-entry `AllowedFiles` ratchet and every consumer subclass
are unchanged. Two things moved in substance: the source comments caught up with the timing this ADR already
states, and the `SET IDENTITY_INSERT` failure path now turns the toggle off best-effort through
`TryToggleOffAsync` (`MMCA.Common/CHANGELOG.md`, v1.247.0), with the success-path OFF moved out of the
`finally` block to `DbContextFactory.cs`. The engine dialect that builds the statements predates this ADR's
v1.233.0 baseline (it arrived in v1.218.0).

1. The interface, the executor and the registration method now word the Cosmos-default failure as
   at container build in Development, where the default host validates the container, and on first
   resolution elsewhere (`IRawSqlQueryExecutor.cs`; the executor and the registration method
   use a semicolon in place of ", and", `EFRawSqlQueryExecutor.cs`, `DependencyInjection.cs`), so the Decision bullet no longer calls the source wording
   narrower than the hosts' behavior. The 2026-10-07 revision's note on the stale wording is left as
   recorded on its date.
2. The `SET IDENTITY_INSERT` statements are built by the engine's explicit-key insert dialect (selected at
   `DbContextFactory.cs`, passed in, used), and SQL Server is the one engine that implements it
   (`SQLServerDataSourceEngine.cs`). The OFF statement runs at `DbContextFactory.cs` after a successful save,
   and through the best-effort `TryToggleOffAsync` when the save fails. The exemption reasoning is unchanged.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision, the `FormattableString`-only contract, the conditional
relational registration and its timing, the fitness base, the one-entry `AllowedFiles` ratchet and every
consumer subclass are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision, the `FormattableString`-only contract, the conditional
relational registration and its timing, the fitness base, the one-entry `AllowedFiles` ratchet and every
consumer subclass are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision, the `FormattableString`-only contract, the conditional
relational registration and its timing, the fitness base, the one-entry `AllowedFiles` ratchet and the empty
lists in the three application repos are unchanged. Two statements no longer matched source and are corrected
in place.

1. The `SET IDENTITY_INSERT` call site carries no Sonar `S2077` suppression: no `S2077` appears in
   MMCA.Common's `Source/` tree. The reasoning sits in a plain comment above the ON statement
   (`DbContextFactory.cs`), and a `CA2100` suppression with the same justification sits on
   `SaveChangesAsync` (`DbContextFactory.cs`), not on the method that runs the statement.
   The only remaining `S2077` mention is the allow-list comment in the Common subclass
   (`RawSqlConventionTests.cs`), which still describes the suppression and is stale; it is
   left for a source change. The Decision bullet now says so.
2. MMCA.ADC's subclass overrides only `Map` (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/RawSqlConventionTests.cs`);
   it no longer appends the Notification module to the scan, because its map now attributes
   Notification's Application, Shared and API layers to a module
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/AdcArchitectureMap.cs`) and the
   default scan covers it. The Decision and Trade-offs bullets now say so.
3. The explicit-key insert dialect is passed into `SaveExplicitKeyGroupsAsync` at
   `DbContextFactory.cs`; is that method's parameter, not the call.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision, the `FormattableString`-only contract, the conditional
relational registration and its timing, the fitness base, the one-entry `AllowedFiles` ratchet and every
consumer subclass are unchanged. One statement no longer matched source and is corrected in place.

1. The Common allow-list reason no longer mentions an `S2077` suppression: it says
   `DbContextFactory` carries the matching `CA2100` suppression on `SaveChangesAsync` with the same
   reasoning (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Cqrs/RawSqlConventionTests.cs`),
   which matches the attribute at `DbContextFactory.cs`. The Decision bullet no longer calls
   that comment stale; the 2026-11-23 revision's note is left as recorded on its date.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision, the `FormattableString`-only contract, the conditional
relational registration and its timing, the fitness base, the one-entry `AllowedFiles` ratchet and every
consumer subclass are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision, the `FormattableString`-only contract, the conditional
relational registration and its timing, the fitness base's scan, the one-entry `AllowedFiles` ratchet and
every consumer subclass are unchanged. One trade-off statement was inaccurate and is corrected in place.

1. The Trade-offs bullet said the testing package carries no IL dependency, which was already
   inaccurate at v1.192.0: the package's call-graph rules read IL through the Mono.Cecil that
   NetArchTest carried until v1.318.0, and through the package's own reader since
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Metadata/IlReader.cs`). This rule
   does not use that reader (`RawSqlConventionTestsBase.cs`) and is still a textual scan with
   the same limits; the bullet now says so.
2. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The decision, the `FormattableString`-only contract, the conditional
relational registration and its timing, the fitness base's scan, the one-entry size of the `AllowedFiles`
ratchet and every consumer subclass are unchanged. The exempted file changed, the three application maps
grew, and two statements were inaccurate and are corrected in place.

1. The one allow-listed file is `UnitOfWorkSaver.cs`
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Cqrs/RawSqlConventionTests.cs`). The
   `SET IDENTITY_INSERT` statements, the dialect selection, the best-effort `TryToggleOffAsync`, the plain
   comment above the ON statement and the `CA2100` suppression on `SaveChangesAsync` all live in
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/UnitOfWorkSaver.cs`;
   `DbContextFactory` delegates its save to that class and issues no raw SQL. The reason for the exemption
   is unchanged.
2. The Context section said that a `FormattableString` passed to a raw overload compiles and loses its
   parameters. Every raw overload takes a `string`, so a `FormattableString` argument does not bind. The
   trap is an interpolated string literal, which binds as a `string` with its values already inlined. The
   failure message in `RawSqlConventionTestsBase.cs` describes that trap; the class documentation in the
   same file still states the `FormattableString` version and is left for a source change.
3. The vacuous-scan guard is one check that the whole directory list is not empty
   (`ModuleCode_UsesParameterizedSqlOnly` in `RawSqlConventionTestsBase.cs`). It does not notice a single
   mapped project that matches no folder, or directories with no `.cs` file to read, so the Decision
   bullet no longer says the gate cannot quietly stop checking anything.
4. The default scan reads more projects, because the maps attribute more of them to a module. MMCA.ADC
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/AdcArchitectureMap.cs`) and MMCA.Store
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/StoreArchitectureMap.cs`) declare every
   module's Contracts project, and MMCA.Helpdesk
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/HelpdeskArchitectureMap.cs`)
   declares the five layers of its Identity module. Those Contracts projects sit beside the service hosts
   under `Source/Services/`, so the Trade-offs bullet on scope now names the projects that stay outside.

## Related
[ADR-055](055-repository-and-specification-contract.md) (the repository plus specification path this
escape hatch sits beside, and the reason the hatch stays narrow),
[ADR-015](015-architecture-fitness-functions.md) (the fitness-function style this rule is written in,
including the shared `*TestsBase` package all four repos subclass),
[ADR-018](018-polyglot-persistence.md) (the four-engine model that makes "relational only" a real
constraint rather than a formality),
[ADR-109](109-feature-by-folder-convention.md) (the same move applied to folder layout: a convention
becomes a test rather than a paragraph), ADR-006 (one context class per engine and one instance per
database, which is what the executor resolves its context through). Framework version and package
figures live in `MMCA.Common/FACTS.md`.
