# ADR-125: Parameterized SQL Only, Enforced by a Fitness Gate

## Status
Accepted (2026-09-19). Revised 2026-10-01: citations refreshed and MMCA.Helpdesk counted as the fourth subclassing repo. Revised 2026-10-06: the relational limit is now a conditional registration that fails at container validation, not a `NotSupportedException` on the first statement. Revised 2026-10-07: the Cosmos-default failure is an unresolved-service error raised at startup only where the container is validated on build (Development under the default builder) and otherwise on first resolution, and the CHANGELOG anchors are refreshed after the v1.233.0 release. Revised 2026-10-21: the source comments now state the same Development-build versus first-resolution timing the ADR does, the `SET IDENTITY_INSERT` exemption is described as the SQL Server explicit-key insert dialect with a best-effort toggle-off on the failure path, and anchors are refreshed after v1.250.0. Revised 2026-10-26: anchors refreshed after v1.261.0. Revised 2026-10-28: anchors refreshed after v1.265.1. Revised 2026-11-23: the `SET IDENTITY_INSERT` call site states its reasoning in a plain comment with no `S2077` suppression, MMCA.ADC takes the base scan unchanged (Notification is now a mapped module), and anchors are refreshed after v1.315.0. Revised 2026-12-06: the Common allow-list reason now names the `CA2100` suppression on `SaveChangesAsync`, so the ADR no longer calls it stale, and anchors are refreshed after v1.338.0. Revised 2026-12-08: anchors refreshed after v1.341.0. Revised 2026-12-18: the trade-off on the textual scan now says the testing package ships its own IL reader, which this rule does not use, and the CHANGELOG anchors are refreshed after v1.346.0.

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
a `FormattableString` and turns every hole into a command parameter. Worse, handing a
`FormattableString` to a raw overload compiles too and silently loses the parameters, which is exactly
the mistake a reviewer skims past
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/RawSqlConventionTestsBase.cs:12-19`).
Two call sites that look identical, opposite safety, and the difference is three letters.

The framework also runs on four engines ([ADR-018](018-polyglot-persistence.md)), and one of them has
no SQL command surface at all, so "raw SQL" cannot be offered as a capability every host has. Before
v1.192.0 the landing shape for a raw scalar read was four keyless `ValReturn<T>` entities mapped to no
table and queried by nobody (`MMCA.Common/CHANGELOG.md:3822-3828`); the pair of additions this record
covers shipped in v1.192.0 (`MMCA.Common/CHANGELOG.md:3707`, the interface at `:3777-3786` and the
fitness base at `:3787-3790`).

## Decision
Give raw SQL exactly one door whose signature makes the unsafe call uncompilable, and ban the four raw
EF members in module code with a fitness test rather than a guideline.

- **The contract accepts `FormattableString` and nothing else.** `IRawSqlQueryExecutor`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRawSqlQueryExecutor.cs:25`)
  has two entry points, `QueryAsync<T>` (`:32`) and `QuerySingleOrDefaultAsync<T>` (`:40`), both typed
  `FormattableString`. A concatenated statement is a `string` and does not bind to either method, so
  injection on this path is a compile error rather than a review item, and the statement text stays
  stable across calls so the server keeps its plan (`:9-15`). `T` is a scalar or an unmapped DTO whose
  properties match the selected columns by name (`:28`, `:35`). The interface lives in Application, so
  a module reaches hand-written SQL without referencing EF Core.
- **The relational limit is explicit and named, not implied.** `EFRawSqlQueryExecutor`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/EFRawSqlQueryExecutor.cs:29`)
  resolves the host's default physical source (`:51`), and it is registered only when that default
  source is on a relational engine
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:517`, registration at
  `:519`). A Cosmos-default host has no registration, so a service that injects the interface there
  fails with an unresolved-service error rather than on its first statement. The interface
  (`IRawSqlQueryExecutor.cs:17-23`), the executor (`EFRawSqlQueryExecutor.cs:19-25`) and the
  registration method (`DependencyInjection.cs:498-504`) all document the missing registration and
  its timing: at container build in Development, where the default host validates the container, and
  on first resolution elsewhere (`IRawSqlQueryExecutor.cs:21-22`, `EFRawSqlQueryExecutor.cs:23-24`,
  `DependencyInjection.cs:502-503`). No host in the four repos sets `ValidateOnBuild` itself, and the
  hosts that register the executor build through `WebApplication.CreateBuilder` (for example
  `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:13`), so the container is validated at
  startup only where the default builder turns validation on (the Development environment), and
  elsewhere the error appears the first time a dependent service is resolved.
- **The statement joins the caller's unit of work.** The executor takes its context from the scoped
  `IDbContextFactory` and calls EF's `Database.SqlQuery<T>` on it (`EFRawSqlQueryExecutor.cs:52`), so
  the read shares the caller's connection and any transaction an `ITransactional` command opened. It is
  registered scoped, by the call that follows the singleton `IQueryableExecutor` and deliberately not a
  singleton itself (`DependencyInjection.cs:124`, the sibling at `:119` and the reason at `:121-123`;
  the scoped registration itself at `:519`), and is `internal sealed` (`EFRawSqlQueryExecutor.cs:29`),
  so the abstraction is the only public surface.
- **The ban is a test, not a paragraph.** `ModuleCode_UsesParameterizedSqlOnly`
  (`RawSqlConventionTestsBase.cs:67`) scans the `.cs` files of every mapped module and fails on member
  access to `FromSqlRaw`, `SqlQueryRaw`, `ExecuteSqlRaw` or `ExecuteSqlRawAsync` (`:116`), skipping
  whole-line comment lines (`:106`). The failure message names the four members, says why they are
  unsafe, and names the replacements (`:91-95`), so the test output is the instruction.
- **A vacuous scan is a failure, not a pass.** If the map declares no modules or the project folders
  moved, the run finds no directories and the test fails with an explanation and a pointer to the
  override (`:69-73`), so the gate cannot quietly stop checking anything.
- **Scope is every project a module owns, not just its Application layer.** The default scan walks the
  repo's `Source/` tree for each project name the map attributes to a business module (`:49-64`),
  because a raw statement is as dangerous in a module's Infrastructure as in its Application.
- **`AllowedFiles` is an adoption ratchet, and today it holds one entry across four repos.** The base
  declares it empty (`:40`) and skips a file whose name is listed (`:82`). MMCA.Common lists exactly
  one file, `DbContextFactory.cs`, with the reason inline
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Cqrs/RawSqlConventionTests.cs:25-32`):
  the `SET IDENTITY_INSERT` statement has no parameterized form, because a T-SQL identifier cannot be a
  command parameter, and the schema and table names are read off EF model metadata rather than caller
  input
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/DbContextFactory.cs:423-425`,
  the OFF statement built at `:427` and run at `:442`, or best-effort through `TryToggleOffAsync` at
  `:438` when the save fails, both built from the identity group's schema and table). The statement
  comes from the engine's explicit-key insert dialect (selected at `DbContextFactory.cs:295-296`,
  passed in at `:365` and received by the call site's method at `:388`), and SQL Server
  is the one engine that implements it
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/SQLServerDataSourceEngine.cs:162-163`).
  The call site restates the same reasoning in a plain comment above the ON statement
  (`DbContextFactory.cs:422`), with no analyzer suppression on the method that issues it. The same
  reasoning appears a third time as a `CA2100` suppression on `SaveChangesAsync`
  (`DbContextFactory.cs:271-272`), the method that selects the dialect, rather than on the method
  that runs the statement, and the allow-list reason names that `CA2100` suppression on
  `SaveChangesAsync` as the matching one (`RawSqlConventionTests.cs:29-30`).
  MMCA.ADC declares no override, so it inherits the empty list
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/RawSqlConventionTests.cs:14-16`, with
  the reason written in its class documentation at `:10-12`), and MMCA.Store declares the empty list
  explicitly
  (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/RawSqlConventionTests.cs:18`).
  MMCA.Helpdesk leaves the list un-overridden on purpose, so the scaffold hands an adopter an empty list
  rather than an inherited exemption
  (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:203-207`).
  The three application repos therefore start at zero: the rule blocks every new raw call site rather than
  ratcheting down from an inherited set.
- **All four repos subclass the same body.** MMCA.Common declares no business modules, so its subclass
  redirects the scan onto the framework's own Application and Infrastructure projects
  (`RawSqlConventionTests.cs:17-22`), on the grounds that the one place shipping a raw-SQL surface is
  the one place that must not leave a concatenated statement lying around as the example. MMCA.ADC
  takes the base scan unchanged (`RawSqlConventionTests.cs:14-16`); its map attributes the thin
  Notification module's three layers to a module, so the default scan already covers it
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/AdcArchitectureMap.cs:51-54`). MMCA.Store
  takes the base scan unchanged too
  (`RawSqlConventionTests.cs:12`, `:15`), and so does MMCA.Helpdesk
  (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:208-211`).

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
  (`RawSqlConventionTestsBase.cs:22-29`). A match inside a string literal or a trailing comment is
  a false positive that has to be parked in `AllowedFiles`, and the regex names exactly four EF members
  (`:116`), so concatenated SQL reaching the database some other way (raw ADO.NET, a micro-ORM, a
  stored procedure body) is not matched at all.
- **`AllowedFiles` matches on file name, not path** (`:82`). Exempting `DbContextFactory.cs` exempts
  every file with that name inside the scanned directories, which is a wider hole than the entry reads.
- **The default scan covers module code only** (`:49-64`). Host and service projects, migrations
  projects and test projects are outside it unless a subclass widens it. MMCA.Common's subclass
  replaces the scan with exactly two framework projects, `MMCA.Common.Application` and
  `MMCA.Common.Infrastructure`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Cqrs/RawSqlConventionTests.cs:17-23`),
  so the framework's API, hosting, Aspire, MCP and testing packages are outside it too; no consumer
  widens its scan.
- **One source, the default one.** The executor resolves the host's default physical source
  (`EFRawSqlQueryExecutor.cs:51`), so a statement that must run against a named non-default source has
  no route through this interface today.
- **The Cosmos refusal is discovered at run time, not at compile time.** The missing registration is
  documented (`IRawSqlQueryExecutor.cs:20-22`), but it surfaces as a resolution failure: at host
  startup only where the container is validated on build (the Development environment under the
  default builder), otherwise on the first resolution of a dependent service. Nothing at compile
  time tells a module author that the host it will be deployed into defaults to a non-relational engine.

## Revision (2026-10-01)
No decision or rationale changed. Citations refreshed: the CHANGELOG anchors (`MMCA.Common/CHANGELOG.md:1038`,
`:1108-1117`, `:1118-1121`, `:1153-1159`), the executor registration (`DependencyInjection.cs:110`, sibling
`:105`, reason `:107-109`) and the `SET IDENTITY_INSERT` call site (`DbContextFactory.cs:410-425`,
metadata at `:470-471`). The repo count moves from three to four: MMCA.Helpdesk also subclasses
`RawSqlConventionTestsBase` and leaves `AllowedFiles` empty
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:186-194`), so the
ratchet still holds one entry across all four repos.

## Revision (2026-10-06)
- The relational limit changed shape in v1.218.0 (`MMCA.Common/CHANGELOG.md:286`): the executor no
  longer throws `NotSupportedException` naming Cosmos DB. It is registered only when the default
  source is relational (`DependencyInjection.cs:409-411`), so a Cosmos-default host that injects
  `IRawSqlQueryExecutor` fails at container validation. The Decision, Rationale and Trade-offs bullets
  now say so. The v1.192.0 entry (`CHANGELOG.md:1449-1458`) still records the original exception, as a
  dated entry should.
- The registration is now the `AddRawSqlQueryExecutor` call after the singleton `IQueryableExecutor`
  (`DependencyInjection.cs:116`, sibling `:111`, reason `:113-115`), not a direct scoped registration;
  the executor is `internal sealed`.
- The `SET IDENTITY_INSERT` statements take their schema and table from the identity group
  (`DbContextFactory.cs:422`, `:432`); the EF metadata origin is stated in the `S2077` suppression
  comment (`:420`).
- All live-section anchors were re-verified against current source (executor, interface,
  `DependencyInjection.cs`, `DbContextFactory.cs`, CHANGELOG); the 2026-10-01 anchors above are left as
  recorded on that date.

## Revision (2026-10-07)
Re-verified against current source. The decision, the executor, the interface, the fitness base, the
one-entry `AllowedFiles` ratchet and every consumer subclass are unchanged. Three things moved: the
timing of the Cosmos-default failure was stated more strongly than the hosts support, the `T`-shape
anchor on `QueryAsync<T>` was one line early, and every CHANGELOG anchor shifted by 25 lines when the
v1.232.1 and v1.233.0 entries (`MMCA.Common/CHANGELOG.md:7-31`) landed above v1.192.0.

1. The Cosmos-default failure is an unresolved-service error whose timing depends on the host. No host
   in the four repos sets `ValidateOnBuild` (no match in any of their source trees); the hosts that
   register the executor build through `WebApplication.CreateBuilder` (for example
   `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:12`), whose default validates the container
   on build only in the Development environment. Elsewhere the error surfaces the first time a
   dependent service is resolved. The Decision, Rationale and Trade-offs bullets now say so; the
   registration itself is unchanged (`DependencyInjection.cs:409-411`). The source comments still say
   "fails when the container is validated" (`IRawSqlQueryExecutor.cs:21`,
   `EFRawSqlQueryExecutor.cs:22-23`, `DependencyInjection.cs:394-395`), which is the narrower wording
   this revision corrects; they are left for a source change.
2. The `QueryAsync<T>` row-shape `typeparam` is at `IRawSqlQueryExecutor.cs:27`, not `:26` (the
   method `summary`).
3. Anchors re-verified against current source: the v1.192.0 header (`MMCA.Common/CHANGELOG.md:1404`),
   the `IRawSqlQueryExecutor` entry (`:1474-1483`, still ending on the original
   `NotSupportedException` sentence at `:1483`), the `RawSqlConventionTestsBase` entry
   (`:1484-1487`) and the `ValReturn<T>` removal (`:1519-1525`). The v1.218.0 conditional registration
   bullet cited by the 2026-10-06 revision is now `:311`; that revision, and the 2026-10-06 sentence in
   Status, are left as recorded on their date.

## Revision (2026-10-21)
Re-verified against current source. The decision, the `FormattableString`-only contract, the
conditional relational registration, the fitness base, the one-entry `AllowedFiles` ratchet and every
consumer subclass are unchanged. Two things moved in substance: the source comments caught up with
the timing this ADR already states, and the `SET IDENTITY_INSERT` failure path now turns the toggle
off best-effort through `TryToggleOffAsync` (`MMCA.Common/CHANGELOG.md:98`, v1.247.0), with the
success-path OFF moved out of the `finally` block to `DbContextFactory.cs:443`. The engine dialect
that builds the statements predates this ADR's v1.233.0 baseline (it arrived in v1.218.0), so this
revision only records its anchors. Anchors that moved with the releases since v1.233.0 are refreshed
below; the rest (for example the `RawSqlConventionTestsBase.cs` anchors, the consumer subclass
anchors and `DependencyInjection.cs:111`, `:113-115`, `:116`) still hold as cited.

1. The interface, the executor and the registration method now word the Cosmos-default failure as
   at container build in Development, where the default host validates the container, and on first
   resolution elsewhere (`IRawSqlQueryExecutor.cs:21-22`; the executor and the registration method
   use a semicolon in place of ", and", `EFRawSqlQueryExecutor.cs:23-24`,
   `DependencyInjection.cs:401-402`), so the Decision bullet no longer calls the source wording
   narrower than the hosts' behavior. The 2026-10-07 revision's note on the stale wording is left as
   recorded on its date.
2. The `SET IDENTITY_INSERT` statements are built by the engine's explicit-key insert dialect
   (selected at `DbContextFactory.cs:296`, passed in at `:389`, used at `:425` and `:428`), and SQL
   Server is the one engine that implements it
   (`SQLServerDataSourceEngine.cs:162-163`). The OFF statement runs at `DbContextFactory.cs:443` after a
   successful save, and through the best-effort `TryToggleOffAsync` (`:439`, defined at `:463`) when
   the save fails. The exemption reasoning is unchanged.
3. Anchors re-verified against current source: `IRawSqlQueryExecutor.cs` interface `:25`,
   `QueryAsync<T>` `:32`, `QuerySingleOrDefaultAsync<T>` `:40`, row-shape `typeparam`s `:28` and
   `:35`, relational-limit paragraph `:17-23`; `EFRawSqlQueryExecutor.cs` class `:29`, default-source
   resolution `:51`, `Database.SqlQuery<T>` `:52`, relational-limit paragraph `:19-25`;
   `DependencyInjection.cs` `AddRawSqlQueryExecutor` docs `:397-403`, relational check `:416`,
   scoped registration `:418` (call site `:116`, sibling `:111`, reason `:113-115` unchanged);
   `DbContextFactory.cs` ON statement `:424-426`, `S2077` suppression `:423` restored at `:445`;
   `MMCA.Common/CHANGELOG.md` v1.192.0 header `:1723`, `IRawSqlQueryExecutor` entry `:1793-1802`
   (still ending on the original `NotSupportedException` sentence at `:1802`),
   `RawSqlConventionTestsBase` entry `:1803-1806`, `ValReturn<T>` removal `:1838-1844`; the v1.218.0
   conditional registration bullet is now `:630` (header `:623`). The earlier revisions and Status
   sentences keep their anchors as recorded on their dates.

## Revision (2026-10-26)
Re-verified against current source. The decision, the `FormattableString`-only contract, the
conditional relational registration and its timing, the fitness base, the one-entry `AllowedFiles`
ratchet and every consumer subclass are unchanged. Only anchors moved: `DependencyInjection.cs` grew
above `AddRawSqlQueryExecutor`, so the old `:397-403` range now points into unrelated documentation,
and every CHANGELOG anchor shifted as the releases through v1.261.0 landed above v1.192.0.

1. Anchors re-verified against current source: `DependencyInjection.cs` `AddRawSqlQueryExecutor`
   summary `:416-422` (timing wording `:420-421`, method `:426`), relational check `:435`, scoped
   registration `:437` (call site `:116`, sibling `:111`, reason `:113-115` unchanged);
   `MMCA.Common/CHANGELOG.md` v1.192.0 header `:1938`, `IRawSqlQueryExecutor` entry `:2008-2017`
   (still ending on the original `NotSupportedException` sentence at `:2017`),
   `RawSqlConventionTestsBase` entry `:2018-2021`, `ValReturn<T>` removal `:2053-2059`; the v1.218.0
   conditional registration bullet is now `:845` (header `:838`); the v1.247.0 failure-path toggle-off
   entry is `:313` (header `:260`, item M229), which describes the guarded `IDENTITY_INSERT` toggle-off
   without naming `TryToggleOffAsync`. The `DbContextFactory.cs` anchors (`:296`, `:389`, `:423`,
   `:439`, `:445`) still hold as cited. The earlier revisions and Status sentences keep their anchors
   as recorded on their dates.

## Revision (2026-10-28)
Re-verified against current source. The decision, the `FormattableString`-only contract, the
conditional relational registration and its timing, the fitness base, the one-entry `AllowedFiles`
ratchet and every consumer subclass are unchanged. Only CHANGELOG anchors moved, by 43 lines, as the
releases through v1.265.1 (`MMCA.Common/CHANGELOG.md:7`) landed above v1.192.0; the entry text still
matches what this record describes.

1. Anchors re-verified against current source: `MMCA.Common/CHANGELOG.md` v1.192.0 header `:1981`,
   `IRawSqlQueryExecutor` entry `:2051-2060` (still ending on the original `NotSupportedException`
   sentence at `:2060`), `RawSqlConventionTestsBase` entry `:2061-2064`, `ValReturn<T>` removal
   `:2096-2102` (its `IRawSqlQueryExecutor` mention at `:2099`); the v1.218.0 conditional registration
   bullet is now `:888` (header `:881`); the v1.247.0 failure-path toggle-off entry is `:356` (header
   `:303`, item M229). `DependencyInjection.cs` (`:111`, `:116`, `:426`, `:435`, `:437`),
   `EFRawSqlQueryExecutor.cs` (`:29`, `:52`) and `DbContextFactory.cs` (`:296`, `:389`, `:423`,
   `:439`, `:445`, `:463`) still hold as cited. The earlier revisions and Status sentences keep their
   anchors as recorded on their dates.

## Revision (2026-11-23)
Re-verified against current source. The decision, the `FormattableString`-only contract, the
conditional relational registration and its timing, the fitness base, the one-entry `AllowedFiles`
ratchet and the empty lists in the three application repos are unchanged. Two statements no longer
matched source and are corrected in place, and anchors moved as `DependencyInjection.cs`, the fitness
base and the CHANGELOG grew through v1.315.0 (`MMCA.Common/CHANGELOG.md:7`).

1. The `SET IDENTITY_INSERT` call site carries no Sonar `S2077` suppression: no `S2077` appears in
   MMCA.Common's `Source/` tree. The reasoning sits in a plain comment above the ON statement
   (`DbContextFactory.cs:423`), and a `CA2100` suppression with the same justification sits on
   `SaveChangesAsync` (`DbContextFactory.cs:272-273`), not on the method that runs the statement.
   The only remaining `S2077` mention is the allow-list comment in the Common subclass
   (`RawSqlConventionTests.cs:29-30`), which still describes the suppression and is stale; it is
   left for a source change. The Decision bullet now says so.
2. MMCA.ADC's subclass overrides only `Map` (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/RawSqlConventionTests.cs:14-16`);
   it no longer appends the Notification module to the scan, because its map now attributes
   Notification's Application, Shared and API layers to a module
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/AdcArchitectureMap.cs:51-54`) and the
   default scan covers it. The Decision and Trade-offs bullets now say so.
3. The explicit-key insert dialect is passed into `SaveExplicitKeyGroupsAsync` at
   `DbContextFactory.cs:366`; `:389` is that method's parameter, not the call.
4. Anchors re-verified against current source: `DependencyInjection.cs` call site `:117`, sibling
   `:112`, reason `:114-116`, `AddRawSqlQueryExecutor` summary `:440-446` (timing wording
   `:444-445`, method `:450`), relational check `:459`, scoped registration `:461`;
   `RawSqlConventionTestsBase.cs` limits paragraph `:22-29`, `AllowedFiles` `:40`, default scan
   `:49-64`, test `:67`, vacuous-scan check `:69-73`, file-name match `:82`, failure message
   `:91-95`, comment skip `:106`, regex `:116`; `DbContextFactory.cs` dialect selection `:296-297`,
   ON statement `:424-426`, OFF statement built `:428` and run `:443`, `TryToggleOffAsync` called at
   `:439` and defined at `:462`; `IRawSqlQueryExecutor.cs` relational-limit wording `:20-22`;
   `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:13` (`ValidateOnBuild` still has no match
   in any of the four repos' `Source/` trees); `MMCA.Common/CHANGELOG.md` v1.192.0 header `:2918`,
   `IRawSqlQueryExecutor` entry `:2988-2997` (still ending on the original `NotSupportedException`
   sentence at `:2997`), `RawSqlConventionTestsBase` entry `:2998-3001`, `ValReturn<T>` removal
   `:3033-3039` (its `IRawSqlQueryExecutor` mention at `:3036`); the v1.218.0 conditional
   registration bullet is now `:1825` (header `:1818`); the v1.247.0 failure-path toggle-off entry is
   `:1293` (header `:1240`, item M229). `EFRawSqlQueryExecutor.cs` (`:29`, `:51`, `:52`) and the
   consumer subclass anchors for Common, Store and Helpdesk still hold as cited. The earlier
   revisions and Status sentences keep their anchors as recorded on their dates.

## Revision (2026-12-06)
Re-verified against current source. The decision, the `FormattableString`-only contract, the
conditional relational registration and its timing, the fitness base, the one-entry `AllowedFiles`
ratchet and every consumer subclass are unchanged. One statement no longer matched source and is
corrected in place, and anchors moved as `DependencyInjection.cs`, `DbContextFactory.cs`, the
Helpdesk architecture tests and the CHANGELOG changed through v1.338.0 (`MMCA.Common/CHANGELOG.md:7`).

1. The Common allow-list reason no longer mentions an `S2077` suppression: it says
   `DbContextFactory` carries the matching `CA2100` suppression on `SaveChangesAsync` with the same
   reasoning (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Cqrs/RawSqlConventionTests.cs:29-30`),
   which matches the attribute at `DbContextFactory.cs:271-272`. The Decision bullet no longer calls
   that comment stale; the 2026-11-23 revision's note is left as recorded on its date.
2. Anchors re-verified against current source: `DependencyInjection.cs` call site `:118`, sibling
   `:113`, reason `:115-117`, `AddRawSqlQueryExecutor` summary `:492-498` (timing wording
   `:496-497`, method `:502`), relational check `:511`, scoped registration `:513`;
   `DbContextFactory.cs` `CA2100` suppression `:271-272` (on `SaveChangesAsync` at `:273`), dialect
   selection `:295-296`, passed into `SaveExplicitKeyGroupsAsync` at `:365`, that method's dialect
   parameter `:388`, plain comment `:422`, ON statement `:423-425`, OFF statement built `:427` and
   run `:442`, `TryToggleOffAsync` called at `:438` and defined at `:461`;
   `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs` comment
   `:203-207`, class `:208-211` (still no `AllowedFiles` override); `MMCA.Common/CHANGELOG.md`
   v1.192.0 header `:3530`, `IRawSqlQueryExecutor` entry `:3600-3609` (still ending on the original
   `NotSupportedException` sentence at `:3609`), `RawSqlConventionTestsBase` entry `:3610-3613`,
   `ValReturn<T>` removal `:3645-3651` (its `IRawSqlQueryExecutor` mention at `:3648`); the v1.218.0
   header `:2430`, its Breaking summary `:2434` and the conditional registration bullet `:2437`; the
   v1.247.0 failure-path toggle-off entry is `:1905` (header `:1852`, item M229), still without
   naming `TryToggleOffAsync`. `RawSqlConventionTestsBase.cs` (`:40`, `:67`, `:82`, `:116`),
   `SQLServerDataSourceEngine.cs:162-163`, `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:13`,
   the ADC (`:14-16`), Store (`:12`, `:15`, `:18`) and Common (`:17-22`, `:25-32`) subclasses and
   `AdcArchitectureMap.cs:51-54` still hold as cited. The earlier revisions and Status sentences keep
   their anchors as recorded on their dates.

## Revision (2026-12-08)
Re-verified against current source. The decision, the `FormattableString`-only contract, the
conditional relational registration and its timing, the fitness base, the one-entry `AllowedFiles`
ratchet and every consumer subclass are unchanged. Only anchors moved: `DependencyInjection.cs` grew
above the executor registration, and every CHANGELOG anchor shifted by 69 lines as the releases through
v1.341.0 (`MMCA.Common/CHANGELOG.md:7`) landed above v1.247.0.

1. Anchors re-verified against current source: `DependencyInjection.cs` call site `:124`, sibling
   `:119`, reason `:121-123`, `AddRawSqlQueryExecutor` summary `:498-504` (timing wording
   `:502-503`, method `:508`), relational check `:517`, scoped registration `:519`;
   `MMCA.Common/CHANGELOG.md` v1.192.0 header `:3599`, `IRawSqlQueryExecutor` entry `:3669-3678`
   (still ending on the original `NotSupportedException` sentence at `:3677-3678`),
   `RawSqlConventionTestsBase` entry `:3679-3682`, `ValReturn<T>` removal `:3714-3720` (its
   `IRawSqlQueryExecutor` mention at `:3717`); the v1.218.0 header `:2499`, its Breaking summary
   `:2503` and the conditional registration bullet `:2506`; the v1.247.0 failure-path toggle-off
   entry is `:1974` (header `:1921`, item M229), still without naming `TryToggleOffAsync`.
   `DbContextFactory.cs` (`:271-272`, `:295-296`, `:365`, `:388`, `:422`, `:423-425`, `:427`,
   `:438`, `:442`, `:461`) still holds as cited. The earlier revisions and Status sentences keep
   their anchors as recorded on their dates.

## Revision (2026-12-18)
Re-verified against current source. The decision, the `FormattableString`-only contract, the
conditional relational registration and its timing, the fitness base's scan, the one-entry
`AllowedFiles` ratchet and every consumer subclass are unchanged. One trade-off statement was
inaccurate and is corrected in place, and every CHANGELOG anchor shifted by 108 lines as the
releases through v1.346.0 (`MMCA.Common/CHANGELOG.md:7`) landed above v1.247.0.

1. The Trade-offs bullet said the testing package carries no IL dependency, which was already
   inaccurate at v1.192.0: the package's call-graph rules read IL through the Mono.Cecil that
   NetArchTest carried until v1.318.0, and through the package's own reader since
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Metadata/IlReader.cs:58`). This rule
   does not use that reader (`RawSqlConventionTestsBase.cs:23-25`) and is still a textual scan with
   the same limits; the bullet now says so.
2. Anchors re-verified against current source: `MMCA.Common/CHANGELOG.md` v1.192.0 header `:3707`,
   `IRawSqlQueryExecutor` entry `:3777-3786` (still ending on the original `NotSupportedException`
   sentence at `:3785-3786`), `RawSqlConventionTestsBase` entry `:3787-3790`, `ValReturn<T>` removal
   `:3822-3828` (its `IRawSqlQueryExecutor` mention at `:3825`); the v1.218.0 header `:2607`, its
   Breaking summary `:2611` and the conditional registration bullet `:2614`; the v1.247.0
   failure-path toggle-off entry is `:2082` (header `:2029`, item M229), still without naming
   `TryToggleOffAsync`. `DependencyInjection.cs` (`:119`, `:121-123`, `:124`, `:498-504`, `:508`,
   `:517`, `:519`), `DbContextFactory.cs` (`:271-272`, `:295-296`, `:365`, `:388`, `:422`,
   `:423-425`, `:427`, `:438`, `:442`, `:461`), `EFRawSqlQueryExecutor.cs` (`:29`, `:51`, `:52`) and
   the four repo subclasses still hold as cited. The earlier revisions and Status sentences keep
   their anchors as recorded on their dates.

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
