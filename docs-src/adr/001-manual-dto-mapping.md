# ADR-001: Manual DTO Mapping over AutoMapper

## Status
Accepted. _Mechanism clarified 2026-06-26: the per-entity mappers are Riok.Mapperly source-generated (compile-time), not hand-written line by line. The decision to avoid runtime convention/reflection mapping (AutoMapper, Mapster) is unchanged._ _Mapper count refreshed 2026-08-23: 31 DTO mappers across Store + ADC._ _Revised 2026-09-11 (recount): 33 DTO mappers across Store + ADC (20 in ADC, 13 in Store)._ _Revised 2026-09-19 (recount): 35 DTO mappers across Store + ADC (22 in ADC, 13 in Store); ADC added `PartnerDTOMapper` and `SessionAssetDTOMapper`._ _Revised 2026-10-21: recount to 36 DTO mappers across Store + ADC (23 in ADC, 13 in Store); ADC added the hand-written `UserListDTOMapper`, the one mapper that is not Mapperly-generated._ _Revised 2026-10-28: anchors refreshed after the `SpeakerDTOMapper` wrapper lines moved._ _Revised 2026-12-06: recount to 34 DTO mappers across Store + ADC (21 in ADC, of which 20 are Mapperly and 1 hand-written, and 13 in Store), and the Decision now names the framework's own `AddAssignableTypes` scan as the registration mechanism instead of Scrutor._ _Revised 2026-12-08: anchors refreshed after the Scrutor version pin moved in `MMCA.Common/Directory.Packages.props`._ _Revised 2027-01-01: the mapper counts are scoped to the scan-registered public mappers, and the Decision now names Store's two hand-written private nested mappers, `ShopProductMapper` and `ShopCategoryMapper`, which the scan skips, with the Rationale and Trade-offs wording following it._

## Context
Domain entities must be mapped to DTOs for API responses. The two common approaches are:
1. Manual mapping classes (`IEntityDTOMapper<TEntity, TDTO, TId>`)
2. Convention-based reflection mapping (AutoMapper, Mapster)

## Decision
Use explicit, per-entity DTO mappers registered by MMCA.Common's own assembly scan (`AddAssignableTypes` in `ScanModuleApplicationServices`, Scoped, as self and interfaces), rather than a runtime convention/reflection mapper. All but one of the scan-registered mappers are Riok.Mapperly `[Mapper] partial class`es whose mapping body is source-generated at compile time. The `IEntityDTOMapper<TEntity, TEntityDTO, TIdentifierType>` interface in MMCA.Common supplies the invariant `MapToDTOs` batch method as a **default interface method** (it just projects each item through `MapToDTO`); most concrete mappers declare the `partial MapToDTO` that Mapperly generates (in practice every mapper also re-declares the one-line `MapToDTOs` projection, and a few add `[UserMapping]`/`[UseMapper]` helpers). Two Mapperly mappers instead hand-write their public `MapToDTO` to wrap a private generated `MapToDTOGenerated`: `SpeakerDTOMapper`, so its PII-redaction rule can run, and `EventDTOMapper`, to convert `LastSessionizeRefreshBy` to a string, which Mapperly cannot express. One scan-registered mapper is fully hand-written: ADC's `UserListDTOMapper` is a plain `sealed class` implementing `IEntityDTOMapper<User, UserListDTO, UserIdentifierType>` with no `[Mapper]` attribute, projecting the roster row field by field. Store also has two hand-written mappers outside the scan, each a private nested class that wraps the entity's Mapperly mapper to shape the public shop response: `ShopProductMapper` in `ShopProductQueryService` clears the brand, and `ShopCategoryMapper` in `ShopCategoryQueryService` keeps only the embedded products that are on sale and clears their brand. They are private because the scan registers only public classes, and a second public mapper for the same contract could replace the complete one for every consumer that injects the interface (the last registration wins; a consumer that injects the concrete mapper class is unaffected); each query service constructs its own instead. A parallel `IEntityRequestMapper<TEntity, TCreateRequest, TIdentifierType>` maps incoming create requests to entities via the entity factory, returning `Result<T>`.

## Rationale
- **Compile-time safety**: Mapping errors surface at build time, not runtime. Property renames break the build rather than silently mapping `null`.
- **Testability**: Each mapper is a small class (a Mapperly partial class with generated mapping code, or in the hand-written cases a plain class) whose `MapToDTO` is plain, steppable code with no runtime mapping framework. The scan-registered mappers are easily unit-tested in isolation; Store's two private nested mappers are tested through their query service.
- **Conditional logic**: Some mappers have business rules (e.g., `SpeakerDTOMapper` redacts PII for non-organizer roles). Convention-based tools make conditional mapping awkward.
- **Debuggability**: Stack traces point to a specific line in a specific mapper, not into a framework's pipeline.
- **Performance**: No reflection or expression compilation at mapping time.

## Trade-offs
- More files (34 scan-registered DTO mappers across Store + ADC: 21 in ADC, of which 20 are Mapperly and 1 hand-written, and 13 in Store, all Mapperly, plus Store's two private nested shop mappers and the parallel `IEntityRequestMapper` classes). The interface's default `MapToDTOs` implementation is available to remove the batch-mapping boilerplate, though in practice each concrete mapper re-declares the identical one-line projection rather than relying on the default.
- Adding a new entity requires creating a mapper class. This is consistent with the project's explicit-over-implicit philosophy.

## Revision (2026-10-21)
Re-verified against current source. The decision (explicit per-entity mappers, no runtime convention or reflection mapper) is unchanged; the mapper count moved and one mapper is not Mapperly-generated.

1. ADC now has 23 `*DTOMapper` classes, up from 22. The new one, `UserListDTOMapper` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/DTOs/UserListDTOMapper.cs`), is a hand-written `sealed class` implementing `IEntityDTOMapper<User, UserListDTO, UserIdentifierType>` with no `[Mapper]` attribute; its `MapToDTO` projects the roster row field by field and its `MapToDTOs` re-declares the one-line projection. The other 22 ADC mappers carry `[Mapper]` (one class per file; `EventDTOMapper`'s second match is a `[MapperIgnoreTarget]` at `EventDTOMapper.cs`, not a second class).
2. Store is unchanged at 13 `*DTOMapper` classes, all carrying `[Mapper]`. Total: 36 DTO mappers (23 ADC, 13 Store). The Decision, Rationale and Trade-offs now name the hand-written exception, and the Decision names both Mapperly mappers that wrap a private generated `MapToDTOGenerated` behind a hand-written public `MapToDTO`: `SpeakerDTOMapper` (`SpeakerDTOMapper.cs`, wrapping) and `EventDTOMapper` (`EventDTOMapper.cs`, wrapping). No Store mapper uses that shape.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision, the mapper count (36: 23 ADC, 13 Store) and the wrapper
shape are unchanged. In `SpeakerDTOMapper`, the public static `CanSeeEmail` read rule now precedes `MapToDTO`.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision (explicit per-entity mappers, no runtime
convention or reflection mapper), the one hand-written exception and the two wrapper mappers are
unchanged; the mapper count moved and the registration mechanism is the framework's own scan, not
Scrutor.

1. ADC now has 21 `*DTOMapper` classes, down from 23: 20 carry a line-start `[Mapper]` and
   `UserListDTOMapper` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/DTOs/UserListDTOMapper.cs`)
   is still the one hand-written class. Store is unchanged at 13, all Mapperly. Total: 34 DTO
   mappers (21 ADC, 13 Store). The Status and Trade-offs carry the new figures; the counts in the
   2026-10-21 and 2026-10-28 revisions stay as recorded then.
2. Mappers are registered by
   `services.AddAssignableTypes(moduleAssembly, typeof(IEntityDTOMapper<,,>), ScanRegistration.SelfWithInterfaces, ServiceLifetime.Scoped)`
   at `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.ModuleScanning.cs`,
   and `IEntityRequestMapper<,,>` the same way. `AddAssignableTypes` is the framework's
   own helper (`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`). No
   ADC or Store project references Scrutor; the only `PackageReference` to it is the test project
   `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/MMCA.Common.Application.Tests.csproj`
   (pinned at `MMCA.Common/Directory.Packages.props`). The Decision now says so.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision, the mapper count (34: 21 ADC, 13 Store), the
registration through `AddAssignableTypes` and the test-only Scrutor reference are unchanged; only
the Scrutor version pin cited in the 2026-12-06 revision moved.

1. The code references in this ADR were re-checked against the source. The Scrutor `PackageVersion` is 7.0.0,
   and the only Scrutor `PackageReference` stays at
   `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/MMCA.Common.Application.Tests.csproj`.

## Revision (2027-01-01)
Re-verified against current source. The decision, the scan-registered mapper count (34: 21 ADC,
13 Store), the two ADC wrapper mappers and the registration through `AddAssignableTypes` are
unchanged; the ADR now names two hand-written Store mappers that sit outside the scan.

1. Store has two `IEntityDTOMapper` implementations with no `[Mapper]` attribute, both private nested
   classes: `ShopProductMapper`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/ShopProductQueryService.cs`)
   and `ShopCategoryMapper`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Categories/ShopCategoryQueryService.cs`).
   Each calls the Mapperly mapper it wraps and then trims the result for the public shop endpoints.
   The Decision names both, the Rationale says they are tested through their query service, the
   Trade-offs count them apart, and "one hand-written mapper" is scoped to the scan-registered set.
2. The scan skips both because `IsScannableClass`
   (`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`) accepts only public
   and nested public classes, so the complete `ProductDTOMapper` and `CategoryDTOMapper` stay the
   registered mappers for those contracts.
