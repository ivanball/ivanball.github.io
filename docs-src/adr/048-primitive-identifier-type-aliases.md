# ADR-048: Primitive Identifier Type Aliases over Strongly-Typed ID Structs

## Status
Accepted (2026-07-15). Revised 2026-07-21 (corrected the empty-placeholder-folder inventory and the
`Directory.Build.props` and ADC `User` source citations). Revised 2026-07-28 (refreshed the Common
`Directory.Build.props` alias-block line range and corrected the framing of what Common's
`UserIdentifierType` alias types). Revised 2026-07-29 (dropped the `StronglyTypedIds` placeholder-folder
evidence and deleted the folders themselves: being empty, they were untracked by git and absent from
every fresh clone, so the deferral now rests on the verifiable absence of any wrapper-struct type).
Revised 2026-08-14 (Conference's alias file now declares sixteen aliases, `SponsorIdentifierType` having
been added, and the ADC `User` source citations were re-anchored after an expanded doc comment).
Revised 2026-08-23 (Conference's alias file now declares seventeen aliases, `ActivityIdentifierType`
having been added, and the workspace alias count was recounted; see the Revision (2026-08-23) at the end).
Revised 2026-09-11 (recount): Store Catalog's alias file now declares six aliases, the Reviews aggregate
having added `ProductReviewIdentifierType` and `VerifiedPurchaseIdentifierType`, which took the workspace
total to 46 aliases across 10 files; three Decision citations were re-anchored after expanded doc comments
moved them. See the Revision (2026-09-11) at the end.
Revised 2026-09-19 (recount): Conference's alias file now declares nineteen aliases,
`SessionAiScoreIdentifierType` and `SessionAssetIdentifierType` having been added, so the workspace total is
**48 aliases across 10 files** and there are now **two** `Guid`-backed aliases rather than one. The Context
and the Decision's last bullet were also corrected: concrete wrapper-struct identifiers now exist in
Common's test tree, so what is zero is adoption in the four `Source` trees, not existence. See the Revision
(2026-09-19) at the end.
Revised 2026-10-01 (the Trade-offs entry on identifier swapping now names both `Guid`-backed aliases, and
the Conference and ADC/Store `Directory.Build.props` citations were re-anchored; see the Revision
(2026-10-01) at the end).
Revised 2026-10-06: the Status block now lists the 2026-10-01 revision, and the Common
`Directory.Build.props` and `AuthenticationServiceBase` citations were re-anchored; see the Revision
(2026-10-06) at the end.
Revised 2026-10-21: Engagement's alias file now declares eleven aliases, `UserSessionBookmarkIdentifierType`
having been added, so the workspace total is 49 aliases across 10 files, 47 of them `int`; the three
`Directory.Build.props` alias-block citations were re-anchored. See the Revision (2026-10-21) at the end.
Revised 2026-10-26: anchors refreshed after the three `Directory.Build.props` alias link blocks, the
`AuthenticationServiceBase<TUser>` constraint and the ADC `User` declarations moved without their
content changing. See the Revision (2026-10-26) at the end.
**Revisited by [ADR-085](085-identifier-type-aliases-revisited.md) (2026-08-18)**: the wrapper-struct
alternative this record deferred was re-evaluated, priced, and deferred again, now against named
revisit triggers instead of open-endedly. The decision below is unchanged; see the Revision
(2026-08-18) at the end.
**Revisited again by
[ADR-115](115-strongly-typed-identifiers-opt-in.md) (2026-09-09)**: the wrapper struct becomes a
shipped opt-in framework capability, while the aliases below stay the default, nothing migrates and
adoption is zero by design. The decision here is unchanged.
Revised 2026-11-23: MMCA.Helpdesk adopts one wrapper-struct identifier, `TicketCommentId`, which takes
no alias, so the Context, the Decision and its last bullet now name that exception; the census is 50
aliases across 10 files, 48 of them `int`, Engagement having grown to thirteen and Helpdesk Tickets
declaring one after its child-id alias was removed; this supersedes the "adoption is zero" wording in
the 2026-09-19 sentence and the ADR-115 note above, and the Decision now names the three Common
framework entities typed by a bare primitive; anchors re-pointed. See the Revision (2026-11-23) at the
end.
Revised 2026-12-06: the `AuthenticationServiceBase<TUser>` constraint now also requires
`IEmailIdentifiedUser`, the `Speaker` `Guid` reason now reads client-assigned (the Sessionize id for an
imported speaker, a new GUID otherwise), the Decision now records that Sessionize-imported `int` ids
sit beside a reserved manual range for organizer-created ones, and anchors were re-pointed. See the
Revision (2026-12-06) at the end.
Revised 2026-12-08: anchors refreshed after the `AuthenticationServiceBase<TUser>` constraint moved
without its text changing. See the Revision (2026-12-08) at the end.
Revised 2027-01-01: the census is 52 aliases across 11 files, 50 of them `int`, and its full breakdown
now lives in ADR-085 only; the Trade-offs entry on revisiting the decision now says that the framework
ships the converters and the JSON and OpenAPI handling a wrapper needs, so the cost is the change
surface; and the ADC `LinkedSpeakerId` citation names the partial file that declares it. See the
Revision (2027-01-01) at the end.

## Context
Every entity needs an identity type. The framework's base entity is generic over that type:
`BaseEntity<TIdentifierType>` constrains it to `notnull` and exposes a single `required init Id`
(`Source/Core/MMCA.Common.Domain/Entities/BaseEntity.cs`), over the equally generic
`IBaseEntity<TIdentifierType>` (`Source/Core/MMCA.Common.Domain/Interfaces/IBaseEntity.cs`). That
generic parameter accepts either of the two common identity styles:

1. A **primitive** (`int`, `Guid`) named through a per-entity alias (`UserIdentifierType = int`).
2. A **strongly-typed wrapper struct** (`readonly record struct UserId(int Value)`) as tactical DDD
   prescribes, to make identifiers non-interchangeable at compile time.

The codebase chose the first, but until now that choice lived only as a CLAUDE.md convention with no
recorded trade-off. The wrapper-struct alternative was considered and left unadopted as the default:
**no entity in the Common, ADC or Store `Source` trees is identified by a wrapper struct**, and Helpdesk
identifies exactly one, `TicketComment : AuditableBaseEntity<TicketCommentId>`
(`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/TicketComment.cs`). The
type itself ships as opt-in machinery under [ADR-115](115-strongly-typed-identifiers-opt-in.md) in Common
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Identifiers/IStronglyTypedId.cs`), and the concrete
wrapper structs that pin its contract live in Common's test tree
(`MMCA.Common/Tests/Core/MMCA.Common.Shared.Tests/Identifiers/TestIdentifiers.cs`). This ADR records the
primitive-alias decision and its cost so the deferral is deliberate and legible.

## Decision
Model every module identifier as a **primitive named through a global-using alias**, declared per
module, not as a wrapper struct. The one sanctioned exception is an identifier a module opts into a
wrapper struct under [ADR-115](115-strongly-typed-identifiers-opt-in.md): it gets no alias, because the
alias file is linked into every project and may only name a type every project can see, so code names
the wrapper type directly
(`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/MMCA.Helpdesk.Tickets.GlobalUsings.IdentifierType.cs`).
Separately, three framework entities in Common are typed by a bare primitive with no alias at all:
`MachineClient : AuditableBaseEntity<Guid>`
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/MachineClients/MachineClient.cs`),
`WebhookSubscription : AuditableBaseEntity<Guid>`
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Webhooks/WebhookSubscription.cs`) and
`FeatureFlagOverride : AuditableBaseEntity<string>`
(`MMCA.Common/Source/Core/MMCA.Common.Domain/FeatureFlags/FeatureFlagOverride.cs`).

- **Identity is a primitive behind an alias.** Each module declares
  `global using {Entity}IdentifierType = <primitive>;` in its `.Shared` project. Common declares
  `UserIdentifierType = int` for itself
  (`Source/Core/MMCA.Common.Domain/GlobalUsings.IdentifierType.cs`), with the push-notification
  aliases alongside it (`Source/Core/MMCA.Common.Shared/GlobalUsings.NotificationIdentifierType.cs`).
  Common owns no `User` aggregate of its own: that alias types the audit fields every auditable
  entity inherits, `CreatedBy` and `LastModifiedBy` on `AuditableBaseEntity`
  (`Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`), and constrains the user
  type parameter of `AuthenticationServiceBase<TUser>`
  (`where TUser : AuditableAggregateRootEntity<UserIdentifierType>, IAuthUser, IEmailIdentifiedUser`, `Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`), with each consuming
  app supplying the concrete `User` entity that satisfies it.
  Consumers follow the same pattern: ADC Identity
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/MMCA.ADC.Identity.GlobalUsings.IdentifierType.cs`),
  ADC Conference with nineteen aliases
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`),
  and Store Catalog with six
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/MMCA.Store.Catalog.GlobalUsings.IdentifierType.cs`).
- **The alias is the type; there is no wrapping struct.** The right-hand side is a bare primitive. Most
  resolve to `int`, including the Conference entities imported from Sessionize: categories, category items,
  questions, rooms and sessions carry Sessionize-assigned integer IDs, with organizer-created questions, rooms
  and sessions taking ids from a reserved manual range (`MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`).
  The two deviations are both in Conference, and the file header comment records a distinct reason for each.
  `SpeakerIdentifierType = System.Guid` is a `Guid` because speaker IDs are client-assigned rather than
  database-generated: the Sessionize id for an imported speaker, a new GUID otherwise (same file).
  `SessionAssetIdentifierType = System.Guid` is a server-minted GUID because the id is a path segment of the
  public blob name and so has to be unguessable rather than sequential (same file).
- **Aliases are linked solution-wide via `Directory.Build.props`.** Each `GlobalUsings.*.cs` file is
  pulled into every project with a `<Compile Include ... Link=... />` block, so the alias is visible
  everywhere without a project reference: Common
  (`MMCA.Common/Directory.Build.props`), ADC
  (`MMCA.ADC/Directory.Build.props`), Store (`MMCA.Store/Directory.Build.props`) and Helpdesk
  (`MMCA.Helpdesk/Directory.Build.props`, which leaves out its AppHost and its template pack, neither of
  which uses an alias). Adding a
  solution-wide alias is a new `GlobalUsings.*.cs` plus a matching `<Compile Include>` line, nothing more.
- **The alias flows unchanged through every layer.** Tracing the ADC `User` aggregate: the domain
  entity is `User : AuditableAggregateRootEntity<UserIdentifierType>`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`); the cross-context
  reference to a speaker is typed `SpeakerIdentifierType? LinkedSpeakerId`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.SpeakerLink.cs`); the EF
  configuration is `EntityTypeConfigurationSQLServer<User, UserIdentifierType>`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Infrastructure/Persistence/EntityConfiguration/UserConfiguration.cs`);
  the repository handle is `GetRepository<User, UserIdentifierType>()`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Infrastructure/Persistence/DbContexts/Seeding/IdentityModuleDbSeeder.cs`);
  the API contract is `UserAdminDTO : IBaseDTO<UserIdentifierType>`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Users/UserAdminDTO.cs`); and the
  integration event carries `UserIdentifierType UserId`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Users/IntegrationEvents/UserRegistered.cs`).
  No converter, serializer shim, or OpenAPI schema mapping appears at any hop: `int` and `Guid` are the
  values on the wire and in the store.
- **The wrapper-struct alternative stays opt-in, not the default.** The framework ships the opt-in
  machinery ([ADR-115](115-strongly-typed-identifiers-opt-in.md), `MMCA.Common/Source/Core/MMCA.Common.Shared/Identifiers/IStronglyTypedId.cs`), pinned by test
  fixtures (`MMCA.Common/Tests/Core/MMCA.Common.Shared.Tests/Identifiers/TestIdentifiers.cs`).
  Adoption is zero in the Common, ADC and Store `Source` trees and one identifier in Helpdesk:
  `TicketCommentId(int Value) : IStronglyTypedId<TicketCommentId, int>`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/Tickets/TicketCommentId.cs`),
  which Helpdesk's architecture tests pin as the module's only wrapper
  (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`).
  Every other identifier in the workspace is a primitive: behind an alias in every module, and bare
  in the three Common framework entities named above.

## Rationale
- **Readable signatures at zero runtime cost.** `GetRepository<User, UserIdentifierType>()` reads as
  intent while the CLR sees a plain `int`. There is no allocation, boxing, or wrapper indirection per
  identifier.
- **No persistence or transport friction.** `int` and `Guid` are natively understood by EF Core, the
  SQL provider, `System.Text.Json`, and the OpenAPI schema generator, so an identifier needs no value
  converter, no `JsonConverter`, and no schema customization anywhere in the trace above. A wrapper
  struct demands one (or several) at every one of those boundaries, which is what the opt-in machinery of
  [ADR-115](115-strongly-typed-identifiers-opt-in.md) supplies.
- **The generic base infrastructure already carries the type parameter.** Because `BaseEntity<TId>`,
  `IBaseEntity<TId>`, the repository handle, `IBaseDTO<TId>`, the per-entity `IEntityDTOMapper<...,TId>`
  (ADR-001), and the generic entity query surface (ADR-034) are all parameterized by the identifier
  type, the alias slots in with no extra plumbing.
- **Per-module declaration mirrors the ownership boundary.** Each module declaring its own aliases in
  its `.Shared` project keeps identity definitions with the module that owns them, consistent with
  database-per-service ownership (ADR-006).

## Trade-offs
- **No compile-time protection against swapping same-typed identifiers.** An alias is a type synonym,
  not a distinct type. Because most aliases resolve to `int`, the compiler will not stop code from
  passing a `SessionIdentifierType` where a `UserIdentifierType` is expected. The two `Guid`-backed
  aliases, `SessionAssetIdentifierType` and `SpeakerIdentifierType`
  (`MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`), are guarded against the `int` aliases
  only incidentally, because their underlying type differs, not by design, and nothing stops one being
  passed for the other. This is the exact safety a wrapper struct would buy and that this decision forgoes.
- **The alias is documentation-strength, erased at compile time.** Reflection, tooling, serialized
  payloads, and the OpenAPI document all see `int`/`Guid`; the alias name never survives the build.
- **Convention, not a build-gated invariant.** Unlike many framework rules that are enforced by
  fitness functions (ADR-015), nothing gates that a new entity uses an alias rather than a bare `int`,
  or that the alias is declared in the right `.Shared` project. It rests on author discipline and
  review.
- **Revisiting the trade would be a broad change.** The cost is the change surface, which
  [ADR-085](085-identifier-type-aliases-revisited.md) measures, not the plumbing. The framework already
  ships the EF value converter
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Conversions/StronglyTypedIdValueConverter.cs`),
  the type converter and the JSON converter factory
  (`StronglyTypedIdTypeConverter` and `StronglyTypedIdJsonConverterFactory` in
  `MMCA.Common/Source/Core/MMCA.Common.Shared/Identifiers/`), and the OpenAPI transformers
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/OpenApi/StronglyTypedIdSchemaTransformer.cs`), so an
  adopter writes none of them. The host calls `AddStronglyTypedIds` and the design-time context factory
  calls `AddStronglyTypedIdAssembly`; `AddAPI` already registers the JSON factory and
  `AddCommonOpenApi` the OpenAPI transformers. The struct needs its own `[JsonConverter]` attribute only
  where a serializer has no such factory registered: Helpdesk's `TicketCommentId` carries one for the
  UI's typed `HttpClient` and the cache. Each module's `.Shared` project is where the
  wrappers would live if that cost were ever judged worth paying.

## Related
ADR-001 (the per-entity DTO mappers are parameterized by this identifier type, `IEntityDTOMapper<TEntity, TEntityDTO, TIdentifierType>`), ADR-034 (the generic entity controllers and query contract ride on the same identifier type parameter), ADR-006 (aliases are declared per module in the module's own `.Shared` project, matching database-per-service ownership), ADR-015 (the contrast: this convention is not fitness-enforced, unlike the invariants that gate the build), [ADR-085](085-identifier-type-aliases-revisited.md) (the 2026-08-18 revisit of the wrapper-struct deferral recorded in the Trade-offs below: same decision, now with a price and named triggers), [ADR-115](115-strongly-typed-identifiers-opt-in.md) (the opt-in wrapper-struct capability, whose one adopter takes no alias), ADR-068 (the deliberate opposite case, where domain values do get wrapper types).

## Revision (2026-08-18)
No decision, no behavior and no citation in this record changed. What changed is the standing of the
deferral it records.

The last Trade-offs entry above ("Revisiting the trade would be a broad change") described the
wrapper-struct migration as expensive without ever measuring it, and the Decision's last bullet left
the alternative "deliberately deferred, not planned" with no condition that would re-open it.
[ADR-085](085-identifier-type-aliases-revisited.md) closes both gaps: it counts the aliases (the current
census is the Revision (2026-09-11) below), counts the migration surface in occurrences of the alias token
across the `.cs`/`.razor` files of the four `Source` trees, tests excluded and `TIdentifierType` generic
parameters not counted (ADR-085 carries that figure),
names the concrete failure the deferral leaves open with a live example (ADC's `CheckIn` constructor,
which takes two different `UserIdentifierType` arguments that can be transposed silently), and records
three triggers that would re-open the question: a production defect traced to an identifier
transposition, a greenfield fifth consumer, or a materially growing cross-module identifier reference
graph.

Read the two records together as one position: this record is the decision and its evidence, ADR-085
is its price and its expiry condition.

## Revision (2026-08-23)
No decision and no rationale changed. Two counts did, both because Conference gained an alias. The
workspace census below is superseded by the Revision (2026-09-11), and Conference's seventeen aliases are
superseded by the Revision (2026-09-19): Conference now declares nineteen.

Conference's alias file declares **seventeen** aliases, `ActivityIdentifierType = int` having been added at
the head of the list
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`).

Recounting the alias files across the four repositories gives **44 aliases across 10 files**: Common
Domain 1 (`MMCA.Common/Source/Core/MMCA.Common.Domain/GlobalUsings.IdentifierType.cs`) and Common
Shared 2 (`MMCA.Common/Source/Core/MMCA.Common.Shared/GlobalUsings.NotificationIdentifierType.cs`);
ADC Notification 2
(`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Shared/MMCA.ADC.Notification.GlobalUsings.IdentifierType.cs`),
Identity 1
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/MMCA.ADC.Identity.GlobalUsings.IdentifierType.cs`),
Engagement 10
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/MMCA.ADC.Engagement.GlobalUsings.IdentifierType.cs`)
and Conference 17; Store Catalog 4
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/MMCA.Store.Catalog.GlobalUsings.IdentifierType.cs`),
Identity 2
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Shared/MMCA.Store.Identity.GlobalUsings.IdentifierType.cs`)
and Sales 3
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/MMCA.Store.Sales.GlobalUsings.IdentifierType.cs`);
and Helpdesk Tickets 2
(`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/MMCA.Helpdesk.Tickets.GlobalUsings.IdentifierType.cs`).
43 of the 44 resolve to `int`; `SpeakerIdentifierType` remains the single `Guid`. The count in the
Revision (2026-08-18) above is refreshed to those numbers, and ADR-085 carries the same pair.

## Revision (2026-09-11)
No decision and no rationale changed. The workspace alias count did, because Store Catalog gained the
Reviews aggregate's two identifiers. The census in this revision is itself superseded by the Revision
(2026-09-19) below, which is the current one; Catalog's six aliases stand.

Catalog's alias file declares **six** aliases, `ProductReviewIdentifierType = int` and
`VerifiedPurchaseIdentifierType = int` joining the original four
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/MMCA.Store.Catalog.GlobalUsings.IdentifierType.cs`).

Recounting every `GlobalUsings.*IdentifierType.cs` file in the four repositories, one
`global using X = <primitive>;` line counting as one alias, gives **46 aliases across 10 files**: Common
Domain 1 (`MMCA.Common/Source/Core/MMCA.Common.Domain/GlobalUsings.IdentifierType.cs`) and Common
Shared 2 (`MMCA.Common/Source/Core/MMCA.Common.Shared/GlobalUsings.NotificationIdentifierType.cs`);
ADC Notification 2
(`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Shared/MMCA.ADC.Notification.GlobalUsings.IdentifierType.cs`),
Identity 1
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/MMCA.ADC.Identity.GlobalUsings.IdentifierType.cs`),
Engagement 10
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/MMCA.ADC.Engagement.GlobalUsings.IdentifierType.cs`)
and Conference 17
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`);
Store Catalog 6, Identity 2
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Shared/MMCA.Store.Identity.GlobalUsings.IdentifierType.cs`)
and Sales 3
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/MMCA.Store.Sales.GlobalUsings.IdentifierType.cs`);
and Helpdesk Tickets 2
(`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/MMCA.Helpdesk.Tickets.GlobalUsings.IdentifierType.cs`).
45 of the 46 resolve to `int`; `SpeakerIdentifierType = System.Guid` remains the single `Guid`. ADR-085
carries the same pair.

Three Decision citations moved without their text changing, each pushed down by an expanded XML doc
comment: the `AuthenticationServiceBase<TUser>` constraint is at
`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`, ADC's
`SpeakerIdentifierType? LinkedSpeakerId` at `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`,
and the `UserIdentifierType UserId` record parameter at
`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Users/IntegrationEvents/UserRegistered.cs`.

## Revision (2026-09-19)
No decision and no rationale changed. Three facts stated above did, two of them counts and one of them a
claim about what exists.

Conference's alias file declares **nineteen** aliases, `SessionAiScoreIdentifierType = int` and
`SessionAssetIdentifierType = System.Guid` having been added
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`).
`SessionAssetIdentifierType` is the second `Guid`-backed alias in the workspace, for a reason of its own
rather than Sessionize's: the id is a path segment of the public blob name, so it has to be unguessable rather
than sequential (same file).

Recounting every `GlobalUsings.*IdentifierType.cs` file in the four repositories, one
`global using X = <primitive>;` line counting as one alias, gives **48 aliases across 10 files**: Common
Domain 1 (`MMCA.Common/Source/Core/MMCA.Common.Domain/GlobalUsings.IdentifierType.cs`) and Common
Shared 2 (`MMCA.Common/Source/Core/MMCA.Common.Shared/GlobalUsings.NotificationIdentifierType.cs`);
ADC Notification 2
(`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Shared/MMCA.ADC.Notification.GlobalUsings.IdentifierType.cs`),
Identity 1
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/MMCA.ADC.Identity.GlobalUsings.IdentifierType.cs`),
Engagement 10
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/MMCA.ADC.Engagement.GlobalUsings.IdentifierType.cs`)
and Conference 19; Store Catalog 6
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/MMCA.Store.Catalog.GlobalUsings.IdentifierType.cs`),
Identity 2
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Shared/MMCA.Store.Identity.GlobalUsings.IdentifierType.cs`)
and Sales 3
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/MMCA.Store.Sales.GlobalUsings.IdentifierType.cs`);
and Helpdesk Tickets 2
(`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/MMCA.Helpdesk.Tickets.GlobalUsings.IdentifierType.cs`).
**46 of the 48 resolve to `int`**, and the two `Guid` aliases are both in Conference:
`SessionAssetIdentifierType` and `SpeakerIdentifierType`. The counts in the
Revisions (2026-08-23) and (2026-09-11) above are superseded by these, and ADR-085 carries the same pair.

The Context and the Decision's last bullet claimed that no wrapper-struct identifier type existed anywhere
in the workspace. That is no longer true, and both passages now say what is: the framework ships the
opt-in wrapper-struct machinery
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Identifiers/IStronglyTypedId.cs`) under
[ADR-115](115-strongly-typed-identifiers-opt-in.md), and concrete wrapper structs exist as the test
fixtures that pin its contract, five in Common's Shared tests
(`MMCA.Common/Tests/Core/MMCA.Common.Shared.Tests/Identifiers/TestIdentifiers.cs`) plus the
architecture-rule fixtures
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/StronglyTypedIdFixtures/StronglyTypedIdFixtures.cs`).
What is zero is adoption: no entity in any of the four `Source` trees is identified by a wrapper struct,
and no `Source` type in ADC, Store or Helpdesk references `IStronglyTypedId` at all. The decision this
record makes is unchanged by that.

## Revision (2026-10-01)
No decision and no rationale changed. One Trade-offs statement and three Decision citations did.

The Trade-offs entry on identifier swapping still treated `SpeakerIdentifierType` as the only
`Guid`-backed alias. Conference declares two, `SessionAssetIdentifierType` and `SpeakerIdentifierType`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`),
so the incidental guard holds only against the `int` aliases and the two `Guid` aliases can be
transposed silently; the entry now says so.

The code references in this ADR were re-checked against the source.

## Revision (2026-10-06)
No decision and no rationale changed.

- The Status block omitted the Revision (2026-10-01); it is now listed there.
- The code references in this ADR were re-checked against the source.
- The `AuthenticationServiceBase<TUser>` constraint is unchanged.
- Every other anchor in the Context and Decision sections was re-verified against current source and
  holds.

## Revision (2026-10-21)
Re-verified against current source. No decision and no rationale changed, and both `Guid`-backed aliases
are where the Revision (2026-09-19) put them. One count moved because Engagement gained an alias, and the
`Directory.Build.props` alias link blocks moved without their content changing.

1. Engagement's alias file declares **eleven** aliases, `UserSessionBookmarkIdentifierType = int` having
   been added at the end of the list
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/MMCA.ADC.Engagement.GlobalUsings.IdentifierType.cs`).
2. Recounting every `GlobalUsings.*IdentifierType.cs` file in the four repositories, one
   `global using X = <primitive>;` line counting as one alias, gives **49 aliases across 10 files**: Common
   Domain 1 (`MMCA.Common/Source/Core/MMCA.Common.Domain/GlobalUsings.IdentifierType.cs`) and Common
   Shared 2 (`MMCA.Common/Source/Core/MMCA.Common.Shared/GlobalUsings.NotificationIdentifierType.cs`);
   ADC Notification 2
   (`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Shared/MMCA.ADC.Notification.GlobalUsings.IdentifierType.cs`),
   Identity 1
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/MMCA.ADC.Identity.GlobalUsings.IdentifierType.cs`),
   Engagement 11 and Conference 19
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`);
   Store Catalog 6
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/MMCA.Store.Catalog.GlobalUsings.IdentifierType.cs`),
   Identity 2
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Shared/MMCA.Store.Identity.GlobalUsings.IdentifierType.cs`)
   and Sales 3
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/MMCA.Store.Sales.GlobalUsings.IdentifierType.cs`);
   and Helpdesk Tickets 2
   (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/MMCA.Helpdesk.Tickets.GlobalUsings.IdentifierType.cs`).
   **47 of the 49 resolve to `int`**; the two `Guid` aliases are unchanged, `SessionAssetIdentifierType`
   and `SpeakerIdentifierType` (Conference file). The census in the Revision (2026-09-19)
   above is superseded by this one.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. No decision, no rationale and no count changed: the alias census in
the Revision (2026-10-21) stands, and the four ADC and three Store `<Compile Include>` entries are in the
order that revision recorded. Five Decision citations moved without their text changing.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision and its rationale are unchanged: no identifier in the Common,
ADC or Store `Source` trees is a wrapper struct, and both `Guid`-backed aliases are still the only two. What
moved is the adoption claim, because Helpdesk now identifies one entity by a wrapper struct, plus the alias
census (Engagement up two, Helpdesk Tickets down one) and a correction about unaliased framework identifiers.

1. Helpdesk adopts one wrapper-struct identifier. `TicketComment : AuditableBaseEntity<TicketCommentId>`
   (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/TicketComment.cs`)
   over `TicketCommentId(int Value) : IStronglyTypedId<TicketCommentId, int>`
   (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/Tickets/TicketCommentId.cs`),
   pinned as the module's only wrapper by
   `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`.
   No `Source` type in ADC or Store references `IStronglyTypedId`. The Context and the Decision's last
   bullet now say adoption is zero in Common, ADC and Store and one identifier in Helpdesk, rather than
   zero in all four trees.
2. The Decision now names the sanctioned exception to "every identifier is an alias": a wrapper-struct
   identifier gets no alias and code names the wrapper type directly, because the alias file is linked
   into every project and may only name a type every project can see
   (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/MMCA.Helpdesk.Tickets.GlobalUsings.IdentifierType.cs`).
   The Decision also stops claiming that every identifier sits behind an alias: three Common framework
   entities are typed by a bare primitive, `MachineClient` and `WebhookSubscription` by `Guid` and
   `FeatureFlagOverride` by `string`
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/MachineClients/MachineClient.cs`, `MMCA.Common/Source/Core/MMCA.Common.Domain/Webhooks/WebhookSubscription.cs`, `MMCA.Common/Source/Core/MMCA.Common.Domain/FeatureFlags/FeatureFlagOverride.cs`). No ADC or
   Store entity is typed by a bare primitive.
3. Recounting every `GlobalUsings.*IdentifierType.cs` file under the four `Source` trees, one `global using X
   = <primitive>;` line counting as one alias, gives **50 aliases across 10 files**: Common Domain 1 and
   Shared 2; ADC Notification 2, Identity 1, Engagement 13
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/MMCA.ADC.Engagement.GlobalUsings.IdentifierType.cs`)
   and Conference 19; Store Catalog 6, Identity 2 and Sales 3; and Helpdesk Tickets 1, `TicketIdentifierType`
   (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/MMCA.Helpdesk.Tickets.GlobalUsings.IdentifierType.cs`).
   **48 of the 50 resolve to `int`**. Against the Revision (2026-10-21) census of 49, Engagement gained two
   and Helpdesk Tickets lost its child-id alias when `TicketCommentId` replaced it, so 49 + 2 - 1 = 50. The
   census in the Revision (2026-10-21) above is superseded by this one. The gitignored template-staging copies
   under `MMCA.Helpdesk/artifacts/` are not counted.
4. The Related list now names [ADR-115](115-strongly-typed-identifiers-opt-in.md) alongside ADR-085.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision, its rationale and the alias census in the Revision
(2026-11-23) are unchanged: Conference still declares nineteen aliases, `SessionAssetIdentifierType` and
`SpeakerIdentifierType` are still the only two `Guid`-backed ones, and Helpdesk's `TicketCommentId` is still
its only wrapper. What changed is one quoted constraint, one recorded reason and one newly recorded fact (the
reserved manual id range beside the Sessionize-assigned `int` ids).

1. The `AuthenticationServiceBase<TUser>` constraint now reads
   `where TUser : AuditableAggregateRootEntity<UserIdentifierType>, IAuthUser, IEmailIdentifiedUser`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`); the
   Decision quotes it in full. The `UserIdentifierType` part this record depends on is unchanged.
2. The Conference alias file header grew to nine lines and restates the `Speaker` reason: speaker IDs
   are client-assigned GUIDs, the Sessionize id for an imported speaker and a new one otherwise, not
   database-generated (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`).
   The header also records that organizer-created questions, rooms and sessions take ids from a
   reserved manual range (same file). The Decision's second bullet now says both instead of
   attributing the `Guid` to Sessionize alone.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision, its rationale, the alias census in the Revision (2026-11-23)
and the constraint text quoted in the Revision (2026-12-06) are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The decision is unchanged: `TicketCommentId` in Helpdesk is still the only
wrapper-struct identifier in the four `Source` trees, and `SessionAssetIdentifierType` and
`SpeakerIdentifierType` are still the only two `Guid`-backed aliases. What changed is the alias census, one
Trade-offs entry that overstated what an adopter has to write, and one citation.

1. The census is **52 aliases across 11 files**, **50 of the 52 resolving to `int`**: Common 3, ADC 35,
   Store 12 and Helpdesk 2. Against the 50 of the Revision (2026-11-23), Store Sales gained
   `StockMovementIdentifierType`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/MMCA.Store.Sales.GlobalUsings.IdentifierType.cs`),
   and Helpdesk gained an eleventh alias file, its Identity module's, declaring `UserIdentifierType`
   (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Shared/MMCA.Helpdesk.Identity.GlobalUsings.IdentifierType.cs`).
   That supersedes the census in the Revision (2026-11-23), including its statement that Helpdesk declares
   aliases in Tickets only. [ADR-085](085-identifier-type-aliases-revisited.md) owns the per-module
   breakdown from here on. The Decision's list of `Directory.Build.props` files that link aliases now
   includes Helpdesk's, which skips the AppHost and the template pack.
2. The Trade-offs entry on revisiting the trade no longer says an adopter would have to add converters and
   JSON/OpenAPI handling, or that every generic call site would change. The framework ships the first
   part: `AddStronglyTypedIds`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`) registers the EF mapping
   and the type converters, and the API layer already adds the JSON factory
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`) and, in
   `AddCommonOpenApi`, the OpenAPI transformers
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.cs`). A
   `[JsonConverter]` attribute on the struct is needed only for a serializer without that factory. The
   entry points at ADR-085 for the measured change surface, and the Rationale entry on persistence and
   transport friction names ADR-115 as what supplies the converters.
3. ADC's `User` is a partial class, and `LinkedSpeakerId` is declared in
   `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.SpeakerLink.cs`, not in `User.cs`
   as the Revision (2026-09-11) records. Its type is unchanged.
