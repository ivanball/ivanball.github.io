# ADR-001: Manual DTO Mapping over AutoMapper

## Status
Accepted. _Mechanism clarified 2026-06-26: the per-entity mappers are Riok.Mapperly source-generated (compile-time), not hand-written line by line. The decision to avoid runtime convention/reflection mapping (AutoMapper, Mapster) is unchanged._ _Mapper count refreshed 2026-08-23: 31 DTO mappers across Store + ADC._ _Revised 2026-09-11 (recount): 33 DTO mappers across Store + ADC (20 in ADC, 13 in Store)._ _Revised 2026-09-19 (recount): 35 DTO mappers across Store + ADC (22 in ADC, 13 in Store); ADC added `PartnerDTOMapper` and `SessionAssetDTOMapper`._ _Revised 2026-10-21: recount to 36 DTO mappers across Store + ADC (23 in ADC, 13 in Store); ADC added the hand-written `UserListDTOMapper`, the one mapper that is not Mapperly-generated._ _Revised 2026-10-28: anchors refreshed after the `SpeakerDTOMapper` wrapper lines moved._ _Revised 2026-12-06: recount to 34 DTO mappers across Store + ADC (21 in ADC, of which 20 are Mapperly and 1 hand-written, and 13 in Store), and the Decision now names the framework's own `AddAssignableTypes` scan as the registration mechanism instead of Scrutor._ _Revised 2026-12-08: anchors refreshed after the Scrutor version pin moved in `MMCA.Common/Directory.Packages.props`._

## Context
Domain entities must be mapped to DTOs for API responses. The two common approaches are:
1. Manual mapping classes (`IEntityDTOMapper<TEntity, TDTO, TId>`)
2. Convention-based reflection mapping (AutoMapper, Mapster)

## Decision
Use explicit, per-entity DTO mappers registered by MMCA.Common's own assembly scan (`AddAssignableTypes` in `ScanModuleApplicationServices`, Scoped, as self and interfaces), rather than a runtime convention/reflection mapper. All but one are Riok.Mapperly `[Mapper] partial class`es whose mapping body is source-generated at compile time. The `IEntityDTOMapper<TEntity, TEntityDTO, TIdentifierType>` interface in MMCA.Common supplies the invariant `MapToDTOs` batch method as a **default interface method** (it just projects each item through `MapToDTO`); most concrete mappers declare the `partial MapToDTO` that Mapperly generates (in practice every mapper also re-declares the one-line `MapToDTOs` projection, and a few add `[UserMapping]`/`[UseMapper]` helpers). Two Mapperly mappers instead hand-write their public `MapToDTO` to wrap a private generated `MapToDTOGenerated`: `SpeakerDTOMapper`, so its PII-redaction rule can run, and `EventDTOMapper`, to convert `LastSessionizeRefreshBy` to a string, which Mapperly cannot express. One mapper is fully hand-written: ADC's `UserListDTOMapper` is a plain `sealed class` implementing `IEntityDTOMapper<User, UserListDTO, UserIdentifierType>` with no `[Mapper]` attribute, projecting the roster row field by field. A parallel `IEntityRequestMapper<TEntity, TCreateRequest, TIdentifierType>` maps incoming create requests to entities via the entity factory, returning `Result<T>`.

## Rationale
- **Compile-time safety**: Mapping errors surface at build time, not runtime. Property renames break the build rather than silently mapping `null`.
- **Testability**: Each mapper is a small class (a Mapperly partial class with generated mapping code, or in the one hand-written case a plain class) whose `MapToDTO` is plain, steppable code with no runtime mapping framework, easily unit-tested in isolation.
- **Conditional logic**: Some mappers have business rules (e.g., `SpeakerDTOMapper` redacts PII for non-organizer roles). Convention-based tools make conditional mapping awkward.
- **Debuggability**: Stack traces point to a specific line in a specific mapper, not into a framework's pipeline.
- **Performance**: No reflection or expression compilation at mapping time.

## Trade-offs
- More files (34 DTO mappers across Store + ADC: 21 in ADC, of which 20 are Mapperly and 1 hand-written, and 13 in Store, all Mapperly, plus the parallel `IEntityRequestMapper` classes). The interface's default `MapToDTOs` implementation is available to remove the batch-mapping boilerplate, though in practice each concrete mapper re-declares the identical one-line projection rather than relying on the default.
- Adding a new entity requires creating a mapper class. This is consistent with the project's explicit-over-implicit philosophy.

## Revision (2026-10-21)
Re-verified against current source. The decision (explicit per-entity mappers, no runtime convention or reflection mapper) is unchanged; the mapper count moved and one mapper is not Mapperly-generated.

1. ADC now has 23 `*DTOMapper` classes, up from 22. The new one, `UserListDTOMapper` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/DTOs/UserListDTOMapper.cs:14`), is a hand-written `sealed class` implementing `IEntityDTOMapper<User, UserListDTO, UserIdentifierType>` with no `[Mapper]` attribute; its `MapToDTO` (`:17`) projects the roster row field by field and its `MapToDTOs` (`:34`) re-declares the one-line projection. The other 22 ADC mappers carry `[Mapper]` (one class per file; `EventDTOMapper`'s second match is a `[MapperIgnoreTarget]` at `EventDTOMapper.cs:51`, not a second class).
2. Store is unchanged at 13 `*DTOMapper` classes, all carrying `[Mapper]`. Total: 36 DTO mappers (23 ADC, 13 Store). The Decision, Rationale and Trade-offs now name the hand-written exception, and the Decision names both Mapperly mappers that wrap a private generated `MapToDTOGenerated` behind a hand-written public `MapToDTO`: `SpeakerDTOMapper` (`SpeakerDTOMapper.cs:43`, wrapping `:59`) and `EventDTOMapper` (`EventDTOMapper.cs:31`, wrapping `:52`). No Store mapper uses that shape.
3. Anchors re-verified against current source: the hand-written class declaration at `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/DTOs/UserListDTOMapper.cs:14`, and the `[Mapper]` attribute lines of the two wrapper mappers at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/DTOs/EventDTOMapper.cs:14` and `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Speakers/DTOs/SpeakerDTOMapper.cs:16` (their class declarations follow at `:15` and `:17`).

## Revision (2026-10-28)
Re-verified against current source. The decision, the mapper count (36: 23 ADC, 13 Store) and the
wrapper shape are unchanged; only the `SpeakerDTOMapper` line anchors cited in the 2026-10-21
revision moved; the public static `CanSeeEmail` read rule now precedes `MapToDTO` in that file.

1. Anchors re-verified against current source: `SpeakerDTOMapper`'s hand-written public `MapToDTO`
   at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Speakers/DTOs/SpeakerDTOMapper.cs:45`,
   wrapping the private generated `MapToDTOGenerated` at `:62`, with the redaction at `:52` (it
   nulls `Email` and `LinkedUserId` unless `CanSeeEmail`, `:38`, admits the caller as Organizer).
   `EventDTOMapper`'s public `MapToDTO` stays at
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/DTOs/EventDTOMapper.cs:31`,
   wrapping `:52`. The `[Mapper]` lines stay at `SpeakerDTOMapper.cs:16` and `EventDTOMapper.cs:14`.

## Revision (2026-12-06)
Re-verified against current source. The decision (explicit per-entity mappers, no runtime
convention or reflection mapper), the one hand-written exception and the two wrapper mappers are
unchanged; the mapper count moved and the registration mechanism is the framework's own scan, not
Scrutor.

1. ADC now has 21 `*DTOMapper` classes, down from 23: 20 carry a line-start `[Mapper]` and
   `UserListDTOMapper` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/DTOs/UserListDTOMapper.cs:14`)
   is still the one hand-written class. Store is unchanged at 13, all Mapperly. Total: 34 DTO
   mappers (21 ADC, 13 Store). The Status and Trade-offs carry the new figures; the counts in the
   2026-10-21 and 2026-10-28 revisions stay as recorded then.
2. Mappers are registered by
   `services.AddAssignableTypes(moduleAssembly, typeof(IEntityDTOMapper<,,>), ScanRegistration.SelfWithInterfaces, ServiceLifetime.Scoped)`
   at `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.ModuleScanning.cs:60`,
   and `IEntityRequestMapper<,,>` the same way at `:67`. `AddAssignableTypes` is the framework's
   own helper (`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs:59`). No
   ADC or Store project references Scrutor; the only `PackageReference` to it is the test project
   `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/MMCA.Common.Application.Tests.csproj:14`
   (pinned at `MMCA.Common/Directory.Packages.props:94`). The Decision now says so.
3. Anchors re-verified against current source: `UserListDTOMapper.cs:14` (class), `:17`
   (`MapToDTO`) and `:34` (`MapToDTOs`); the wrapper mappers' class declarations at
   `EventDTOMapper.cs:15` and `SpeakerDTOMapper.cs:17`.

## Revision (2026-12-08)
Re-verified against current source. The decision, the mapper count (34: 21 ADC, 13 Store), the
registration through `AddAssignableTypes` and the test-only Scrutor reference are unchanged; only
the Scrutor version pin cited in the 2026-12-06 revision moved.

1. Anchors re-verified against current source: the Scrutor `PackageVersion` (7.0.0) now sits at
   `MMCA.Common/Directory.Packages.props:96` (the 2026-12-06 revision's `:94` stays as recorded
   then). The mapper registrations stay at
   `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.ModuleScanning.cs:60`
   (`IEntityDTOMapper<,,>`) and `:67` (`IEntityRequestMapper<,,>`), and the only Scrutor
   `PackageReference` stays at
   `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/MMCA.Common.Application.Tests.csproj:14`.
