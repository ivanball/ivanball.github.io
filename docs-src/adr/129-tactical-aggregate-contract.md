# ADR-129: The Tactical Aggregate Contract

## Status
Accepted (2026-10-01). Revised 2026-10-21: anchors refreshed after the ADC `Speaker` aggregate moved its child-access call sites. Revised 2026-10-26: anchors refreshed after the framework aggregate base and the Helpdesk `Ticket`, ADC `Speaker` and Store `Product` aggregates moved their child-access and `Result.Combine` lines. Revised 2026-11-23: MMCA.Common now runs the full entity suite over its own aggregates through a framework-as-module map, and the existence of a soft-delete cascade to an aggregate's children is recorded as fitness-gated, with a test subclassed in all four repos; anchors refreshed. Revised 2026-12-06: the Store `internal` `SetXxx` wrappers are now attributed to the command handlers that call them (no navigation populator calls them), the ADC `Speaker` example no longer cites a `SetItems` call it does not make, the cascade trade-off gains the grandchild limit, and anchors refreshed. Revised 2026-12-08: anchors refreshed for the `AggregateConventionTestsBase` no-public-constructor fact and its rule body. Revised 2026-12-18: anchors refreshed after the Helpdesk v1.343.0 adoption moved the `TicketInvariants` lines. Revised 2027-01-01: Store now exempts two aggregates from the cascade rule (`Category` and the Sales `InventoryItem`), and the reviewed `AggregatesWithoutCreatePath` exemption from the factory rule is recorded.

## Context
Every entity in the four repos is written the same way: a sealed class over a framework base, a
private constructor, a static `Create(...)` returning `Result<T>`, private setters, named mutation
methods, child lookups through the root and invariants held in a static class. Agents and people copy
that shape from the nearest entity, which is why it is consistent today, but the contract itself is
recorded only in fragments. [ADR-013](013-result-pattern.md) makes factories return `Result<T>`,
[ADR-068](068-value-objects-as-validated-primitives.md) puts value-object invariants in a static
`*Invariants` class, and [ADR-126](126-event-sourcing-not-adopted.md) says an aggregate is a
current-state row. None of them states the whole entity contract, and none says which parts a build
enforces and which parts only exist because the next entity copied the last one.

A pattern that forty files copy needs one place that says what the pattern is, where its boundary
sits, and which half a fitness test holds. This record is that place, in the same way
[ADR-125](125-parameterized-sql-only.md) is for raw SQL.

## Decision
Entities follow one tactical contract. The construction, encapsulation and placement parts are
fitness-gated by `EntityConventionTestsBase`, and that a soft delete cascades to the children at all
is fitness-gated by `CascadeSoftDeleteConventionTestsBase` (an existence check, not a coverage
check); the child-access helpers themselves and the use
of `Result.Combine` are framework members and a convention every repo follows, not a test.

- **One hierarchy, three abstract levels.** `BaseEntity<TIdentifierType>`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/BaseEntity.cs`) carries identity;
  `AuditableBaseEntity<TIdentifierType>`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`) adds soft delete,
  the audit fields and the row version, all with private setters: `IsDeleted` is set by
  the domain methods `Delete()` (public virtual) and `Undelete()` (protected),
  while the audit fields are stamped at save time by `AuditSaveChangesInterceptor`; and
  `AuditableAggregateRootEntity<TIdentifierType>`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs`) adds the
  domain event list and the child-access members below. The fitness rules recognize an
  aggregate root by a base type whose name starts with `AuditableAggregateRootEntity`, and an entity
  by any of the three bases
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/RuleHelpers.cs`).
- **The gate is one shared base with eight facts.** `EntityConventionTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/EntityConventionTestsBase.cs`)
  declares the facts; each body lives once in
  `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Entities.cs`.
- **The suite refuses to pass vacuously.** The Domain layer must expose at least one aggregate root
  (`ArchitectureRules.Entities.cs`), so a broken filter fails instead of checking nothing.
- **Construction is factory-only.** Every aggregate root needs a public static `Create` with at least
  one overload returning `Result<TSelf>` (`ArchitectureRules.Entities.cs`), and no public
  instance constructor. A root the application never creates can be listed by full name in the virtual
  `AggregatesWithoutCreatePath` (on `EntityConventionTestsBase` and `AggregateConventionTestsBase`,
  empty by default). The exemption covers a missing `Create` only: a listed root whose `Create` has the
  wrong return type still fails, and an entry that has a valid `Create` or names no aggregate root fails
  as stale. No repo lists an aggregate there. The `Result<T>` rule also reaches every concrete type in Domain
  and Shared that exposes a `Create`; a type with no `Create` is unaffected, and other
  construction sugar such as `Money.Zero()` is out of scope because only the `Create` name is governed.
- **Entities are sealed.** Any concrete module-domain type inheriting one of the three bases must be
  sealed (`ArchitectureRules.Entities.cs`); the rule checks concrete classes only, so an abstract module-domain class over an entity base is not caught.
- **Entities live in Domain.** No concrete type inheriting an entity base may sit in an Application or
  Infrastructure layer assembly (`ArchitectureRules.Entities.cs`).
- **No public setters; mutation goes through named domain methods.** Every public instance property
  of a module-domain entity must have no setter, an `init`-only setter, or a non-public one
  (`ArchitectureRules.Entities.cs`, compliance stated). Navigation properties are
  included rather than exempted, so a collection is replaced through a `SetXxx` method.
  An `init` setter is detected by its `IsExternalInit` modreq and counts as compliant
  (`RuleHelpers.cs`, modreq test). Fields are not inspected (`ArchitectureRules.Entities.cs`).
- **DTOs and requests stay out of the model.** A type ending in `DTO` or `Request`, or implementing
  `IBaseDTO`, fails in Domain; a DTO fails in Infrastructure, while a `*Request` is allowed there as an
  outbound HTTP payload (`ArchitectureRules.Entities.cs`).
- **Child access goes through the root.** `GetChildOrNotFound<TChild, TChildId>` is a protected static member
  of the aggregate base that returns the active child by id or a `NotFound` failure carrying the caller as
  source and the child type as target, skipping soft-deleted children (`AuditableAggregateRootEntity.cs`).
  `SetItems<TChildEntity>` is the protected collection replacement: it copies the incoming items, calls the
  overridable `ValidateSetItems` hook (a no-op by default) and only then replaces the backing list. Three more
  protected static helpers build on the lookup: `RemoveChildOrNotFound` (lookup then the child's `Delete()`),
  `RestoreChild` (reactivates a soft-deleted child) and `DeleteChildren` (soft-deletes every active child for
  a cascading `Delete()`). All five are protected, so only the aggregate calls them directly; an aggregate
  whose child rows are loaded separately still exposes `internal` `SetXxx` wrappers over `SetItems` (for
  example `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/Product.cs`), and
  `SetProductImages` is the one Application-layer command handlers call, after loading the child rows
  themselves (the image upload, delete and reorder handlers, for example
  `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/UseCases/DeleteImage/DeleteProductImageHandler.cs`,
  also `ReorderImages/ReorderProductImagesHandler.cs` and `UploadImage/UploadProductImageHandler.cs`);
  `SetProductVariants` has no caller. No fitness rule requires the use of any of these helpers. What is gated
  is that a cascading delete exists: `AggregatesCascadeSoftDeleteToChildren`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.CascadeSoftDelete.cs`)
  reads the IL of every concrete aggregate root that declares a child collection and fails it when it has no
  `Delete()` override, or when that override's own instructions contain neither a call to `DeleteChildren` nor
  a virtual call to any zero-argument `Delete`, unless the type is on a reviewed exemption list. It runs as
  the one fact of `CascadeSoftDeleteConventionTestsBase`
  (`.../Bases/Domain/CascadeSoftDeleteConventionTestsBase.cs`), which all four repos subclass (for example
  `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Domain/CascadeSoftDeleteConventionTests.cs`).
  Three of those runs assert less than the sentence suggests. MMCA.Common runs the rule over
  `CommonArchitectureMap`, and the framework declares no child-bearing aggregate, so its run is a ratchet
  rather than an assertion
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/CascadeSoftDeleteConventionTests.cs`).
  The exemption lists are not empty: ADC exempts `Speaker`, the example aggregate below, because its junction
  rows deliberately outlive the soft-deleted root
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Domain/CascadeSoftDeleteConventionTests.cs`), and
  Store exempts two: `Category`, whose `Delete()` refuses while children are assigned, and the Sales
  `InventoryItem`, whose `StockMovement` children are a permanent stock history that outlives the
  soft-deleted item (`StockMovement.Delete()` always returns a failure,
  `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Inventory/StockMovement.cs`)
  (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Domain/CascadeSoftDeleteConventionTests.cs`).
- **Invariants are static classes composed with `Result.Combine`.** `Result.Combine(params
  ReadOnlySpan<Result>)` (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Result.cs`)
  throws on an empty argument list and otherwise returns success or one failure holding
  every error from every failed input. Its arguments are evaluated before the call, so
  every invariant runs and every violation is reported; it does not short-circuit. That an `*Invariants` class is static is fitness-gated
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Naming.cs`, run as `InvariantClasses_ShouldBe_Static` at `.../Bases/Governance/NamingConventionTestsBase.cs`, subclassed by
  MMCA.ADC, MMCA.Store and MMCA.Helpdesk); that one exists and that it uses `Result.Combine` is convention.
- **The reference shape is Helpdesk's `Ticket`.** It is sealed over the aggregate base
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/Ticket.cs`), has a
  private constructor and `Create` returning `Result<Ticket>`, composes
  `TicketInvariants` through `Result.Combine` in `Create` and `UpdateDetails`, and
  finds a comment through `GetChildOrNotFound`. `TicketInvariants` is the static class
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/TicketInvariants.cs`, `Result.Combine`). The ADC and Store aggregates use the same members, for
  example `Speaker` (`RestoreChild`, `RemoveChildOrNotFound` and `GetChildOrNotFound` at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs`) and `Product` (`SetItems`, `RemoveChildOrNotFound` and `GetChildOrNotFound` at
  `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/Product.cs`).
- **Adoption: all four repos subclass the full base.** The three application repos subclass it
  unchanged: MMCA.ADC
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Domain/EntityConventionTests.cs`),
  MMCA.Store
  (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Domain/EntityConventionTests.cs`)
  and MMCA.Helpdesk
  (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`)
  each supply only their architecture map.
- **MMCA.Common runs the full base over a framework-as-module map.**
  `EntityConventionTests` subclasses `EntityConventionTestsBase`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/EntityModel/EntityConventionTests.cs`)
  over `FrameworkModuleArchitectureMap`, which registers the framework's Shared, Domain and Application
  assemblies as one module named `Framework` and keeps Infrastructure a framework layer
  (`.../Domain/EntityModel/FrameworkModuleArchitectureMap.cs`). The sealed, setter and
  module-scoped constructor rules, which would be vacuous over the default `CommonArchitectureMap`
  (`FrameworkModuleArchitectureMap.cs`), therefore run over the aggregates the framework ships,
  the Notifications family, alongside the layer-placement and DTO/request rules. Common also
  keeps the smaller `AggregateConventionTestsBase` over `CommonArchitectureMap`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/AggregateConventionTests.cs`),
  which adds a no-public-constructor rule scoped to the whole Domain layer rather than module domains
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/AggregateConventionTestsBase.cs`, rule at `ArchitectureRules.Entities.cs`).

## Rationale
- **One contract, one record.** The pieces were each correct in their own ADR, but an agent writing a
  new entity needs the whole shape at once, and a reviewer needs to know which deviations a build
  catches. Naming the gated and ungated halves separately is the point of the record.
- **The factory is where invariants run.** A `Create` returning `Result<T>` lets construction fail
  as a value ([ADR-013](013-result-pattern.md)), and the no-public-constructor rule removes the path
  around it.
- **A public setter makes every invariant optional.** The factory can only guarantee the state it
  builds; a public setter lets any caller reach a state no invariant saw, and putting mutation behind
  a named method is also what keeps the state change and its domain event together
  (`ArchitectureRules.Entities.cs`).
- **Sealing keeps the boundary closed.** Inheriting a concrete aggregate would let a subclass bypass
  the factory and the named methods; only the abstract framework bases are meant to be extended.
- **Combine reports everything.** Because `Result.Combine` aggregates every failed input, a caller
  sees all broken invariants in one response rather than fixing them one round trip at a time.
- **Executable beats documented.** The gated parts follow the fitness-function style of
  [ADR-015](015-architecture-fitness-functions.md): the failure message names the fix, so nobody has
  to remember the rule.

## Trade-offs
- **Part of the contract is not enforced.** Child access through `GetChildOrNotFound`, `SetItems` and
  the remove, restore and cascade-delete helpers (that some cascade exists is gated, the helper that
  performs it is not), the existence of an `*Invariants` class and the use of `Result.Combine` hold by copying, not by a test; an abstract module-domain class over an entity base also escapes the sealed rule. An
  aggregate that reaches into a child list directly or validates inline still builds.
- **Eager evaluation has a cost.** Every argument to `Result.Combine` runs before the call, so an
  invariant that depends on an earlier one passing must guard itself or run in a separate step.
- **The setter rule sees accessibility, not intent.** A public setter called only from inside the
  aggregate still fails (`ArchitectureRules.Entities.cs`), and a public mutable field is left
  to the analyzers rather than this rule.
- **Layer placement covers two layers.** The rule scans Application and Infrastructure assemblies only
  (`ArchitectureRules.Entities.cs`); an entity declared in an API or UI assembly is not caught by
  it.
- **The cascade rule proves existence, not coverage.** An aggregate with two child collections that
  cascades only one still passes, so a unit test on the aggregate pins the second
  (`ArchitectureRules.CascadeSoftDelete.cs`); only direct calls in the override are read, so a
  loop moved into a private helper is reported even though it cascades; any virtual call
  to a zero-argument `Delete` counts as a child delete, with only the non-virtual `base.Delete()`
  excluded; only collections declared on the aggregate itself are inspected; and grandchildren reached through a child are left to that child's own cascade.
- **The `Create` check is by name.** A type with no `Create` method is outside the `Result<T>` rule
  entirely (`ArchitectureRules.Entities.cs`), so a factory under another name is unchecked.

## Revision (2026-10-06)
- No content changes: the contract described above still matches the code.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The contract is unchanged: ADC `Speaker` still uses the same child-access
members as Helpdesk `Ticket` and Store `Product`.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The contract is unchanged: the five protected child-access members, the
`SetItems`/`ValidateSetItems` pair and the `Result.Combine` usage in Helpdesk `Ticket`, ADC `Speaker` and
Store `Product` are as described.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The construction, encapsulation, placement and child-access contract is
unchanged. Two statements moved: MMCA.Common now runs the full entity suite over its own aggregates, and the
existence of a soft-delete cascade to an aggregate's children is fitness-gated, with the test subclassed in
all four repos.

1. MMCA.Common subclasses `EntityConventionTestsBase`
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/EntityModel/EntityConventionTests.cs`)
   over `FrameworkModuleArchitectureMap` (`FrameworkModuleArchitectureMap.cs`), so the sealed,
   setter, module-scoped constructor, layer-placement and DTO/request rules now cover the framework's
   Notifications aggregates. The Decision bullet that called those rules vacuous in Common and the
   trade-off "The framework's own model is gated more lightly" are replaced; the smaller
   `AggregateConventionTests` (`AggregateConventionTests.cs`) still runs alongside.
2. The cascade-delete part of the child-access contract is gated as an existence check:
   `AggregatesCascadeSoftDeleteToChildren`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.CascadeSoftDelete.cs`)
   fails a child-bearing aggregate root whose `Delete()` override contains neither a `DeleteChildren`
   call nor a virtual zero-argument `Delete` call, run by `CascadeSoftDeleteConventionTestsBase.cs`
   and subclassed in MMCA.ADC and MMCA.Store (`Domain/CascadeSoftDeleteConventionTests.cs`),
   MMCA.Helpdesk and MMCA.Common (a ratchet: no framework aggregate has children).
   ADC exempts `Speaker` and Store exempts `Category`. The helpers themselves stay optional; the
   Decision lead, the child-access bullet, the first trade-off and a new cascade trade-off now say so.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The construction, encapsulation, placement, child-access and
cascade-existence contract is unchanged, as are `Result.Combine` and the `RuleHelpers` recognition. Two
statements about the example aggregates were wrong and one limit of the cascade rule was missing.

1. The Store `internal` wrappers are called by command handlers, not by a navigation populator:
   `ProductNavigationPopulator` does not exist. `SetProductImages` is called by the image delete,
   reorder and upload handlers after they load the image rows
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/UseCases/DeleteImage/DeleteProductImageHandler.cs`, `ReorderImages/ReorderProductImagesHandler.cs`, `UploadImage/UploadProductImageHandler.cs`),
   and `SetProductVariants` has no caller (its only occurrence is its own definition). The child-access bullet now says so.
2. ADC `Speaker` no longer calls `SetItems`; its example now cites `RestoreChild`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs`),
   `RemoveChildOrNotFound` and `GetChildOrNotFound`.
3. The cascade trade-off gains the rule's fourth documented limit, grandchildren left to the child's
   own cascade
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.CascadeSoftDelete.cs`),
   and the "any virtual zero-argument `Delete` counts" limit now points at `IsChildDeleteCall`, which excludes only the non-virtual `base.Delete()`.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The contract is unchanged, including the smaller
`AggregateConventionTestsBase` Common keeps alongside the full entity suite. Only the anchor for its
no-public-constructor rule was imprecise: the cited range ran from the `Map` property through the
start of the last fact rather than landing on the rule.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The contract is unchanged: Helpdesk `TicketInvariants` is still a static
class whose three checks each return a `Result.Combine`. The file gained a `using` for the Shared contract its
length constants now come from.

1. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The construction, encapsulation, placement and child-access contract is
unchanged. The Store list of cascade exemptions has a second entry, and the factory rule has a reviewed
exemption list this record did not mention.

1. Store exempts `InventoryItem` as well as `Category` from `AggregatesCascadeSoftDeleteToChildren`
   (`AllowedCascadeExemptTypes` in
   `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Domain/CascadeSoftDeleteConventionTests.cs`).
   Its `StockMovement` rows are a permanent history, and `StockMovement.Delete()` always returns a failure
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Inventory/StockMovement.cs`). ADC still exempts
   only `Speaker`; MMCA.Common and MMCA.Helpdesk exempt nothing. The child-access bullet now says so.
2. `EntityConventionTestsBase` and `AggregateConventionTestsBase` expose `AggregatesWithoutCreatePath`,
   passed to `AggregateRootsHaveResultFactory`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Entities.cs`).
   It excuses a missing `Create` only, and a stale entry fails. It is empty by default, and the only
   overrides are the fixtures that test the rule
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/EntityModel/AggregateFactoryExemptionTests.cs`).
   The construction bullet now says so.

## Related
[ADR-013](013-result-pattern.md) (the `Result<T>` factories this contract requires),
[ADR-068](068-value-objects-as-validated-primitives.md) (value-object factories and the static
`*Invariants` class this contract reuses for entities),
[ADR-126](126-event-sourcing-not-adopted.md) (an aggregate is a current-state row that raises domain
events, which is the row this contract shapes),
[ADR-015](015-architecture-fitness-functions.md) (the fitness-function style and the shared
`*TestsBase` package all four repos subclass),
[ADR-125](125-parameterized-sql-only.md) (the precedent for a fitness-gated convention getting its own
record). Framework version and package figures live in `MMCA.Common/FACTS.md`.
