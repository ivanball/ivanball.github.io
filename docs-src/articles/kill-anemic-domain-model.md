# Kill the anemic domain model: rich aggregates with factory methods that return Result

> Series: MMCA.Common · Article #5 · Pillar P2 · Group G02 · Rubric §4 · ADR-068 · ADR-115 · ADR-129 ·
> Status: grounded in `MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/` (the three entity
> rungs), `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/` and `.../Identifiers/`,
> `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/EntityConventionTestsBase.cs`,
> `.../Bases/Domain/SoftDeleteEnforcementTestsBase.cs` and `.../Rules/Domain/ArchitectureRules.Entities.cs`,
> `Website/docs-src/onboarding/group-02-domain-building-blocks.md`,
> `Website/docs-src/adr/068-value-objects-as-validated-primitives.md`,
> `Website/docs-src/adr/115-strongly-typed-identifiers-opt-in.md` and
> `Website/docs-src/adr/129-tactical-aggregate-contract.md`. No em dashes.

**Subtitle:** Public setters plus logic-in-services is not a domain model, it is a database row with
extra steps. Here is the three-rung entity hierarchy in MMCA.Common that makes invalid state
unconstructable.

---

You have seen this class. You have probably written it. Maybe this week:

```csharp
public class Order
{
    public int Id { get; set; }
    public OrderStatus Status { get; set; }
    public decimal Total { get; set; }
    public List<OrderLine> Lines { get; set; } = new();
}

public class OrderService
{
    public void Ship(Order order)
    {
        if (order.Status != OrderStatus.Paid)
            throw new InvalidOperationException("Cannot ship an unpaid order");
        order.Status = OrderStatus.Shipped;
    }
}
```

The `Order` is a bag of public setters. It knows nothing and protects nothing. Anyone can set
`Status = Shipped` directly and skip the check. Anyone can set `Total` to a negative number. The rule
about not shipping an unpaid order lives in a *service*, off to the side, where it is one of many such
services that all reach into the order and mutate it from outside.

Martin Fowler named this the anemic domain model, and the name is precise: the objects have data but no
behavior. The behavior has been drained out into a procedural layer. You get all the ceremony of
object orientation (classes, properties, a "domain" folder) with none of its protection. The
invariants are not enforced by the type; they are enforced by everyone remembering to call the right
service in the right order.

## Why it matters

The cost is not theoretical. When the rules live outside the object:

- **Invalid state is representable.** You can construct an `Order` with a negative total and no lines,
  because the only thing standing between you and that object is a property setter. Bugs become
  "how did this row get into this state" tickets that nobody can reproduce.
- **The rules drift.** The shipping check lives in `OrderService.Ship`. Six months later someone adds
  `BulkOrderService.ShipAll` and forgets the check, because nothing tied the rule to the object.
- **You cannot trust the object you are holding.** Every method that receives an `Order` has to
  re-validate, because the type guarantees nothing.

A rich domain model inverts this. The object owns its rules. The only way to get an `Order` is through
a path that has already validated it, and the only way to change it is through a method that enforces
the invariant. If you are holding an `Order`, it is valid, by construction.

## The MMCA answer: a three-rung hierarchy, one capability per rung

MMCA.Common builds its entities on a three-class inheritance chain. Read it bottom-up; each rung adds
exactly one capability.

```
BaseEntity<TId>                    // identity
   -> AuditableBaseEntity<TId>     // + soft-delete, audit fields, optimistic concurrency
      -> AuditableAggregateRootEntity<TId>   // + domain events, child-collection helpers
```

**`BaseEntity<TId>`** carries identity and nothing else: a `required init TId Id` with a
`where TId : notnull` constraint, plus identity equality (`Equals`, `GetHashCode` and `==` / `!=`
compare the concrete type and the id, and two transient instances whose ids are still the default are
never equal). The `required init` is the load-bearing choice. A factory method sets `Id` once at
construction, and `init` makes it immutable thereafter, while EF Core still materializes existing rows
through the parameterless constructor and assigns `Id` via the same `init` accessor. One identity, set
once, never reassigned, on both the application path and the persistence path.

**`AuditableBaseEntity<TId>`** adds the cross-cutting facts every persisted row needs. Soft-delete
(`IsDeleted`, plus a `Delete()` / `Undelete()` pair that return `Result` and refuse to double-delete),
audit fields (`CreatedOn/By`, `LastModifiedOn/By`, `DeletedOn/By`) with *private* setters, and a `RowVersion`
optimistic-concurrency token. The domain never writes the audit fields; they are stamped centrally
by the `AuditSaveChangesInterceptor` that EF Core runs inside `SaveChangesAsync`. Three concerns
that would otherwise be copy-pasted into every entity are inherited once and enforced in one place.

**`AuditableAggregateRootEntity<TId>`** is the top rung, the one that earns the DDD name "aggregate
root." It owns a private domain-event list (`AddDomainEvent` / `ClearDomainEvents` / a read-only
`DomainEvents` view, plus `RemoveDomainEvents`), and it adds six protected helpers that let a root
police its own consistency boundary: `SetItems` (replace a child collection, routed through an
overridable `ValidateSetItems` hook so a root can veto removing, say, a shipped order line),
`GetChildOrNotFound<TChild, TChildId>` (find an active child by id or return an `Error.NotFound`
failure), and the rest of the child lifecycle in `RemoveChildOrNotFound`, `RestoreChild` and
`DeleteChildren`. Only aggregate roots raise domain events, which is how the persistence layer knows
where to look.

One optional rung extends the top of the chain rather than changing it.
`ProcessManagerAggregateRoot<TId>` derives from `AuditableAggregateRootEntity<TId>` for an aggregate
that *is* the state of a long-running process, and it adds behavior only: no property and no field, so
deriving from it leaves the EF model untouched. Store's `Order` is built on it.

### The factory method that returns Result

Here is the heart of it. The constructor is private. The only public way in is a static `Create` that
returns `Result<T>`:

```csharp
public sealed class Order : AuditableAggregateRootEntity<OrderIdentifierType>
{
    private readonly List<OrderLine> _lines = [];
    public OrderStatus Status { get; private set; }
    public Money Total { get; private set; }

    private Order() { }   // EF materialization only

    public static Result<Order> Create(CustomerIdentifierType customerId, Money total)
    {
        var validation = Result.Combine(
            CommonInvariants.EnsureIdIsNotDefault(
                customerId,
                "Order.CustomerId.Invalid",
                "An order needs a customer.",
                nameof(Create),
                nameof(customerId)),
            EnsureTotalIsNonNegative(total));

        if (validation.IsFailure)
        {
            return Result.Failure<Order>(validation.Errors);
        }

        return Result.Success(new Order { Id = default, Total = total, Status = OrderStatus.Pending });
    }

    public Result Ship()
    {
        if (Status != OrderStatus.Paid)
        {
            return Error.Invariant("Order.NotPaid", "Cannot ship an unpaid order");
        }

        Status = OrderStatus.Shipped;
        AddDomainEvent(new OrderShipped(Id));
        return Result.Success();
    }
}
```

Compare this to the anemic version. There are no public setters: `Status` and `Total` have
`private set`. There is no service holding the shipping rule; `Ship()` *is* the rule, and it lives on
the object. You cannot `new Order(...)` from outside, so an invalid order cannot exist. The
`Result.Combine` reports *every* broken invariant at once (covered in the Result railway article), and
`Ship()` raises an `OrderShipped` domain event as a first-class outcome rather than a side effect the
caller might forget. Invalid state is, quite literally, unconstructable.

### Value objects: the same trick, one level down

The aggregate is built from value objects that play by the same rules. `ValueObject` is the cheapest
possible base, `public abstract record ValueObject;`, so every value object inherits structural
equality and immutability from `record` for free. Two `Money(10, USD)` are equal because their values
match, not because they are the same row.

Each concrete value object (`Email`, `Money`, `Address`) uses the same private-constructor
plus static `Create` returning `Result<T>` idiom, so an invalid `Email` simply cannot be constructed.
The validation lives in static *invariants* classes (`EmailInvariants`, `AddressInvariants`), and
their `MaxLength` fields are read rather than restated. Inside MMCA.Common, `AddressValidationRules.cs`
reads the six `AddressInvariants` fields for FluentValidation, and the `OwnsAddress` mapping extension
reads the same six for `HasMaxLength` on the owned `Address` columns, so a consuming app (Store's
`CustomerConfiguration`) gets the field-length rule from one source of truth through a single
`builder.OwnsAddress(p => p.Address);` call that names no length itself. Store's checkout validator
reads the same fields for the delivery address. `EmailInvariants.MaxLength` (256) works as a ceiling:
Common's `EmailRules<T>` validator clamps any caller-supplied limit to it, so a validator cannot admit an
address the `Email` factory refuses, the UI's `OptionalEmailAttribute` checks against it, and ADC's
`TicketInvariants.OrderEmailMaxLength` is defined as it. An app that wants a tighter column declares
its own limit beneath that ceiling (Store's `CustomerInvariants.EmailMaxLength` aliases the 100 its own
DTO declares, ADC's `UserInvariants.EmailMaxLength` is 100, and ADC's
`SpeakerInvariants.EmailMaxLength` aliases the 255 its own DTO declares).

### Identifier aliases: the war on primitive obsession

There is one more piece that is easy to miss but does heavy lifting against bugs. Look back at the
factory signature: `Create(CustomerIdentifierType customerId, Money total)`, not
`Create(int customerId, decimal total)`.

MMCA.Common defines per-entity identifier aliases, for example
`global using UserIdentifierType = int;`, declared once in `MMCA.Common.Domain` and linked into every
other `MMCA.Common.*` project via `Directory.Build.props`. The
underlying type is still `int`, but the name carries meaning. A method that takes a
`UserIdentifierType` and an `OrderIdentifierType` reads unambiguously at every call site, the way two
bare `int`s never do. The id is also strongly named at the entity level (`BaseEntity<TId>` is generic
over the alias), and `Money` instead of `decimal` means the currency travels with the amount. This is
primitive obsession addressed at the type level rather than in code review.

### The opt-in alternative: a wrapper struct the compiler enforces

The alias is the default, and it stays the default: every entity and DTO in MMCA.Common, MMCA.Store
and MMCA.ADC identifies itself through a primitive alias, and the one wrapper in the workspace is a
deliberate demonstration in the Helpdesk reference app (its ticket comment id). An alias is a name for a primitive, though, so it buys
readability rather than enforcement. `UserIdentifierType` and `OrderIdentifierType` are both `int`, and
a call that transposes them compiles. For the case where you want that to be a compile error,
MMCA.Common ships the wrapper struct as an opt-in capability (ADR-115).

The contract is one interface with two members. `IStronglyTypedId<TSelf, TValue>` is self-referencing
(`where TSelf : struct, IStronglyTypedId<TSelf, TValue>`) and declares a `TValue Value` getter and a
`static abstract TSelf From(TValue value)` factory. It also derives from `IParsable<TSelf>` and
supplies both parse legs as default implementations, so a wrapper writes neither. Declaring one is two
lines:

```csharp
public readonly record struct OrderId(int Value) : IStronglyTypedId<OrderId, int>
{
    public static OrderId From(int value) => new(value);
}
```

The positional record struct supplies `Value`, structural equality and `ToString`; the interface
supplies the rest. Because `BaseEntity<TId>` constrains its identifier to `notnull` and a
`readonly record struct` satisfies that, an entity keyed by `OrderId` needs no change anywhere in the
hierarchy.

One registration call is the whole opt-in. `services.AddStronglyTypedIds(typeof(OrderId).Assembly)`
scans the named assemblies, registers a `StronglyTypedIdRegistry` singleton, and registers a
`StronglyTypedIdTypeConverter<TSelf, TValue>` for each wrapper it finds through
`StronglyTypedIdTypeConverters.Register`. The `TypeConverter` is the load-bearing piece for MVC: a
minimal API binds a route segment through `IParsable<T>`, but an MVC `[FromRoute]` scalar binds through
`TypeDescriptor.GetConverter`, so `GET /orders/42` does not bind without one. JSON goes through
`StronglyTypedIdJsonConverterFactory`, which writes the bare primitive and covers dictionary keys, so
the wire shape of `OrderId` is the wire shape of `int`.

Persistence decides whether adopting this is cheap, and it is. `ApplicationDbContext` asks the
container for the registry inside `ConfigureConventions` and, when it finds one, hands it to
`StronglyTypedIdModelConfiguration.Apply`, which declares a pre-convention type mapping per identifier
built from `StronglyTypedIdValueConverter<TSelf, TValue>` and `StronglyTypedIdValueComparer<TSelf>`
(the same converter serves an optional `OrderId?`, because EF lifts it over `Nullable<T>`). Two
consequences follow: the column stays the primitive, so wrapping an identifier is a code change rather
than a schema migration, and because the mapping lives on the one base context every engine context
inherits, every database engine gets it with no engine branch. A host that never calls
`AddStronglyTypedIds` resolves no registry, and the entire path is a no-op.

For a contract that deliberately keeps primitives on the wire, `StronglyTypedIdMappings<TSelf, TValue>`
exposes `ToValue` and `ToIdentifier` as plain static methods that a Mapperly-generated mapper discovers
by signature. The posture the framework takes is worth stating plainly: the aliases are the identifier
model for the framework and both production apps, nothing pushes a consumer toward a wrapper, and the capability
exists so that a team that does want transposition caught by the compiler gets JSON, EF Core, MVC
binding, filtering and OpenAPI answered in one place instead of hand-rolling a variant at six
boundaries.

### Soft-delete, not destruction

Entities are soft-deleted by default, and a fitness test holds the default:
`SoftDeleteEnforcementTestsBase` fails any call to EF Core's row-erasing members outside a reviewed
list, which holds the framework's own erasers (the repository's `ExecuteDeleteAsync` escape hatch and
the retention sweeps, among others) plus the purge types a repo names for itself. `Delete()` flips
`IsDeleted` to `true` and an EF global query filter
hides the row; the data and its foreign-key relationships stay intact. `Delete()` returns `Result` and
guards against double-deletion (returning `Error.AlreadyDeleted`), so even "remove this" flows through
the same error railway as everything else.

### One contract, and which half the build holds

Everything above is one tactical contract, recorded as ADR-129, and that record is explicit about a
split: part of the contract is a fitness test, and part is a convention that holds because each new
entity copies the nearest one.

The test half is `EntityConventionTestsBase`, a shared base in `MMCA.Common.Testing.Architecture` with
eight facts. **Construction:** the Domain layer must expose at least one aggregate root (so a broken
filter fails instead of checking nothing), every root needs a public static `Create` returning
`Result<TSelf>` (unless it sits on a reviewed exemption list, empty today) and no public instance
constructor, and any concrete Domain or Shared type that
exposes a `Create` must return `Result<T>` from it. **Encapsulation:** every concrete module-domain
entity is sealed, and none of its public instance properties has a public setter (`init` and
non-public setters pass; navigation properties are included, so a child collection is replaced
through a `SetXxx` method). **Placement:** no entity sits in an Application or Infrastructure
assembly, no DTO or request type sits in Domain, and no DTO sits in Infrastructure. MMCA.ADC,
MMCA.Store and MMCA.Helpdesk each subclass the base unchanged and supply only their architecture map.
MMCA.Common subclasses it too, over its own Domain: it has no business modules, so its map declares
the framework's Shared, Domain and Application assemblies as one module, and the module-scoped rules
run over the aggregates it ships (the Notifications family) instead of checking nothing. It also runs
the smaller `AggregateConventionTestsBase`, which pins the four construction facts on their own.

The convention half is the rest. `GetChildOrNotFound`, `SetItems` and the remove, restore and
cascade-delete helpers are protected members of `AuditableAggregateRootEntity`, and no fitness rule
requires an aggregate to use them. One adjacent fact is gated: `CascadeSoftDeleteConventionTestsBase`
fails an aggregate root that owns child entities when its `Delete()` override does not delete them
(unless the type sits on a reviewed exemption list), so that a soft delete reaches the children is a
test, while which helper performs it is not. `Result.Combine` is a framework member too: its arguments are
evaluated before the call, so every invariant runs and the one failure it returns carries every error.
Whether an aggregate composes its invariants that way is convention; the single gated piece is a
naming rule, separate from the entity base, that a class named `*Invariants` must be static.
Helpdesk's `Ticket` is the reference shape: sealed over the aggregate base, a private constructor,
`Create` returning `Result<Ticket>`, `TicketInvariants` composed through `Result.Combine`, and a
comment found through `GetChildOrNotFound`. The practical reading: an aggregate that reaches into its
child list directly, or validates inline, still builds. Review and the nearest example hold that half.

## Trade-offs, honestly

Rich aggregates are the right default, but they are not free, and the scorecard's §4 review names the
gaps:

- **More boilerplate per entity.** A private constructor, a static factory, private setters, and
  invariant checks are more code than four public auto-properties. The protection is worth it, but the
  first entity feels heavier than the anemic version.
- **EF Core needs the parameterless constructor.** The materialization path is a real constraint: EF
  builds the object through `private Order()` and sets `Id` via `init`, which is why the constructor
  exists at all. You are designing around two construction paths, the factory and the ORM, and that
  costs a little ceremony.
- **Strategic DDD is downstream work, not framework work.** The tactical conventions are
  machine-enforced: an `AggregateConventionTests` fitness function, merge-gated, pins that every
  aggregate root exposes a static `Create` returning `Result<T>` (the same reviewed exemption list
  applies) and has no public constructors, so
  "private constructor plus a `Create` factory" is an executable check, not a convention held by
  review. What no base class can give you is the strategic half of DDD: bounded contexts and a
  ubiquitous language are realized in the apps that build modules on these classes, not in the
  framework itself, and the scorecard's §4 names that as one of its two open criteria (the other is
  the tenant identifier, a plain string by deliberate decision rather than a strong type).
- **Aggregate boundaries are a judgment call.** Deciding what belongs inside a root and what is its own
  aggregate is genuine modeling work that no base class makes for you.

## Apply this even without MMCA

You do not need this framework to drop the anemic model. The moves are portable:

1. **Make constructors private and add a static factory** that validates and returns a result type. If
   the only public way to build an object runs through validation, an invalid object cannot exist.
2. **Replace public setters with behavior methods.** `order.Ship()`, not `order.Status = Shipped`. The
   rule lives on the object that owns the data.
3. **Use strong identifier types,** even if they are thin wrappers over `int` or `Guid`. Transposed-id
   bugs are silent and expensive; the type system can catch them for free.
4. **Push validation into value objects.** An `Email` that cannot be constructed invalid means every
   method downstream can stop re-checking it.

The rule of thumb: **if you are holding the object, it should be valid, by construction, and the only
way to change it should be a method that keeps it valid.**

---

**What we covered:** why the anemic model drains protection out of your types, the
`BaseEntity` to `AuditableBaseEntity` to `AuditableAggregateRootEntity` hierarchy (identity, then
audit/soft-delete, then domain events), the private-constructor-plus-`Create`-returning-`Result` idiom
that makes invalidity unconstructable, value objects and identifier aliases against primitive
obsession (with the strongly typed identifier struct as the opt-in alternative), domain events
raised on the aggregate root, and which half of the entity contract the fitness tests enforce.

**Next in the series:** specifications over LINQ spaghetti, the composable, reusable query intent that
keeps read logic out of your controllers.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, skim the domain building-blocks chapter,
or `dotnet add package MMCA.Common.API` and try it.*
- Repo: `https://github.com/ivanball/MMCA.Common`
- Onboarding chapter: `Website/docs-src/onboarding/group-02-domain-building-blocks.md`.

*Tags: .NET, C Sharp, Software Architecture, Programming, Domain-Driven Design*

*Notes: 2026-12-24: the `Create` rule now names its reviewed exemption list
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/EntityConventionTestsBase.cs:19`,
`AggregateConventionTestsBase.cs:21`; no repo overrides it outside Common's own test of the hook). re-verified 2026-12-11 against MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:14`); paths
under `Source/` are relative to `MMCA.Common/`.
**2026-12-11 run (v1.344.0):** five body passages corrected. (1) `BaseEntity` is no longer described
as "a single" member: it also implements identity equality (anchors under "Entity rungs"). (2) "every
entity on a three-class chain" narrowed to "its entities", with a paragraph added on the optional
fourth rung `ProcessManagerAggregateRoot<TId>` (anchors under "Entity rungs"). (3) The invariants-reuse
passage was wrong twice: Store's checkout validator is a third `AddressInvariants` reuse site, and
`EmailInvariants.MaxLength` IS read (Common's `EmailRules<T>` clamp, `OptionalEmailAttribute`, ADC's
`TicketInvariants`); rewritten as a ceiling with tighter per-app limits beneath it (anchors under
"Invariants reuse"). (4) `NullableStronglyTypedIdValueConverter` was removed in v1.330.0
(`MMCA.Common/UPGRADING.md:354`, section `:350`); the parenthetical now says the one converter serves
`OrderId?` (`StronglyTypedIdValueConverter.cs:22-24`). (5) "Entities are never hard-deleted" replaced by
the soft-delete default plus its reviewed hard-delete allow-list (anchors under "Soft-delete gate").
Every anchor below was re-read at v1.344.0 and re-based where it moved: `Result.cs`, `Error.Invariant`,
`CommonInvariants`, `Money`/`Email`, `AddressValidationRules`, `OwnsAddress`/`HasMaxLength`, Store
`CustomerConfiguration` (47 lines, `:41`), ADC `SpeakerInvariants`/`SpeakerDTO`, the domain-event
interceptor, `ApplicationDbContext` (split into partial files), `AddStronglyTypedIds`, the converter
file, the scorecard row and indices, and ADR-129's no-fitness-rule line.
**2026-11-25 run (v1.319.0):** three body passages corrected and one sentence added. (1) Identifier
posture: the "every entity, DTO and consumer in this workspace" alias sentence and the "everything
shipped here" posture clause were narrowed to MMCA.Common, MMCA.Store and MMCA.ADC, because
MMCA.Helpdesk declares one wrapper, `TicketCommentId`
(`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/Tickets/TicketCommentId.cs:19`,
`From` at `:22`), recorded in ADR-115's Decision (`Website/docs-src/adr/115-strongly-typed-identifiers-opt-in.md:70-73`)
and Decision point 13 (`:227-231`). (2) Store email length: `CustomerInvariants.EmailMaxLength` is an
alias of `CustomerDTO.EmailMaxLength`, which declares the 100 (anchors under "Invariants reuse"), so
the body says it aliases the 100 its DTO declares. (3) Convention half: added the cascade-soft-delete
gate. `CascadeSoftDeleteConventionTestsBase`
(`Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/CascadeSoftDeleteConventionTestsBase.cs:18`,
doc `:3-17`, the `AllowedCascadeExemptTypes` list `:22-27`, its one fact `:30-31`) runs
`ArchitectureRules.AggregatesCascadeSoftDeleteToChildren`
(`Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.CascadeSoftDelete.cs:100`);
ADR-129's Decision names it (`129-tactical-aggregate-contract.md:22-26`) and records that the helpers
themselves stay ungated (ADR-129, anchor under "ADR-129 split"); that run also re-based anchors.
**Earlier runs (2026-10-02 to 2026-10-29):** the 2026-10-02 run re-grounded the header `Status` line
on source folders, added `DeletedOn/By` to the audit-field list, narrowed the identifier-alias
sentence to where the alias is linked, and reworded the section 4 residual to the scorecard row's two
open criteria; the 2026-10-02 ADR-129 fold-in added the section "One contract, and which half the
build holds"; the 2026-10-22 run corrected the Store `CustomerConfiguration` sentence and the
"Common runs only the smaller base" sentence; the other runs re-based anchors only.
**Entity rungs:** `BaseEntity<TIdentifierType>` with `where TIdentifierType : notnull` and
`public required TIdentifierType Id { get; init; }`
(`Source/Core/MMCA.Common.Domain/Entities/BaseEntity.cs:34-37`), plus identity equality: `operator ==`
(`:51`) and `!=` (`:60`) delegate to the `Equals` override (`:71-77`: same reference, or same concrete
type with both ids assigned and equal, so two transient instances are unequal), and `GetHashCode`
combines type and id (`:93`).
Optional fourth rung: `ProcessManagerAggregateRoot<TIdentifierType> : AuditableAggregateRootEntity<TIdentifierType>`
(`Source/Core/MMCA.Common.Domain/ProcessManagers/ProcessManagerAggregateRoot.cs:17`; doc `:5-15`:
process-manager state, "declares no property and no field"), used by Store's `Order`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs:42`). ADR-129 still records
"three abstract levels" (`129-tactical-aggregate-contract.md:28`).
`AuditableBaseEntity<TIdentifierType>` (`AuditableBaseEntity.cs:13`): `IsDeleted` (`:20`),
`CreatedOn`/`CreatedBy` (`:25`, `:27`), `LastModifiedOn`/`LastModifiedBy` (`:29`, `:31`),
`DeletedOn`/`DeletedBy` (`:39`, `:45`), all `private set`; `RowVersion` (`:55`); `public virtual
Result Delete()` (`:69`) returning `Error.AlreadyDeleted` when already deleted (`:74`;
`Source/Core/MMCA.Common.Shared/Abstractions/Error.cs:26`); `protected Result Undelete()` (`:91`)
refusing a not-deleted entity with `Entity.NotDeleted` (`:97`). Soft-delete is a global named query
filter (`SoftDelete`) per the `ApplicationDbContext` class doc
(`Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs:16`; the filter
name constant `SoftDeleteFilterName` is `:188`).
**Soft-delete gate:** `SoftDeleteEnforcementTestsBase`
(`Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/SoftDeleteEnforcementTestsBase.cs:17`,
doc `:3-16` naming `DbSet.Remove`/`RemoveRange`, `DbContext.Remove`/`RemoveRange` and
`ExecuteDelete`/`ExecuteDeleteAsync`) allows the framework list `FrameworkHardDeleteTypes` (`:25`),
whose entries include `EFRepository` as the `ExecuteDeleteAsync` escape hatch (`:27-32`), the
internal-command purge (`:34-37`) and the retention-sweep delete loop (`:39`), plus the repo-supplied
`AllowedHardDeleteTypes` (`:80`, empty by default), checked by
`HardDeletes_ShouldOnlyOccurIn_AllowedPurgeTypes` (`:90`).
**Aggregate-root API:** `AuditableAggregateRootEntity<TIdentifierType>` (`AuditableAggregateRootEntity.cs:14`)
holds a private `_domainEvents` list (`:17`), a read-only `DomainEvents` view (`:19`),
`AddDomainEvent` (`:25`), `ClearDomainEvents` (`:35`), public `RemoveDomainEvents` (`:38`), and six
protected helpers (the file's only `protected` members): `SetItems` (`:61`), the overridable
`ValidateSetItems` (`:88`), `GetChildOrNotFound<TChild, TChildId>` (`:106`, returning `Result.Failure`
over `Error.NotFound` at `:116-119`; `Error.NotFound` is `Error.cs:23`), `RemoveChildOrNotFound`
(`:159`), `RestoreChild` (`:213`) and `DeleteChildren` (`:274`). Only roots carry events: the
domain-event interceptor walks `ChangeTracker.Entries<IAggregateRoot>()`
(`Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs:267`).
**Audit stamping:** `AuditSaveChangesInterceptor(TimeProvider)`
(`Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/AuditSaveChangesInterceptor.cs:38`,
`SavingChangesAsync` at `:41`, `StampAuditFields` at `:63` walking
`context.ChangeTracker.Entries<IAuditableEntity>()` at `:69`). `ApplicationDbContext` delegates the
concern on purpose: its class doc assigns audit stamping to that interceptor (`ApplicationDbContext.cs:14-15`)
and `OnConfiguring` (`DbContexts/ApplicationDbContext.Model.cs:19`) resolves it (`:26`) so stamping
happens "via the EF interceptor pipeline rather than inline in SaveChangesAsync" (`:22-24`).
**Snippet API shape:** the `Order` snippet is illustrative of the documented entity shape, not copied
from one source file. Its calls match shipped signatures: `Result.Combine(params ReadOnlySpan<Result>)`
(`Source/Core/MMCA.Common.Shared/Abstractions/Result.cs:134`), `Result.Failure<T>(IEnumerable<Error>)`
(`:84`), the implicit `Error` to `Result` conversion (`:50`), `Error.Invariant(code, message, ...)`
(`Error.cs:55`), and the five-argument
`EnsureIdIsNotDefault<TId>(TId id, string code, string message, string source, string target)`
(`Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs:64-65`).
**Value objects:** `public abstract record ValueObject;`
(`Source/Core/MMCA.Common.Shared/ValueObjects/ValueObject.cs:8`); private ctor plus
`Result<T>`-returning `Create` on `Money` (`Financial/Money.cs:62`, `:104`), `Email`
(`Contact/Email.cs:23`, `:33`) and `Address` (`Contact/Address.cs:43`, `:69`), re-read 2026-12-11.
**Invariants reuse:** inside MMCA.Common,
`AddressInvariants.{AddressLine1,AddressLine2,City,State,ZipCode,Country}MaxLength` are read by
`AddressValidationRules` for FluentValidation
(`Source/Core/MMCA.Common.Application/Validation/AddressValidationRules.cs:42,55,68,81,94,107`), and by the
`OwnsAddress` mapping extension (declared at `:138`) for EF `HasMaxLength` on the owned `Address` columns
(`Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeBuilderExtensions.cs:151,156,160,164,168,172`).
Store's checkout validator reads all six for the delivery address
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Checkout/CheckoutDeliveryRequestValidator.cs:63,64,67,69,80,85,91,93`);
Store's UI forms also bind them as `MaxLength`/`Counter`
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.UI/Pages/Customers/CustomerFormFields.razor:61-104`,
`.../Pages/Users/Profile/Profile.razor:63-88`), not named in the body.
Store's `CustomerConfiguration` (47 lines) maps `Address` only through `builder.OwnsAddress(p => p.Address);`
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Infrastructure/Persistence/EntityConfiguration/CustomerConfiguration.cs:41`),
with no further `OwnsOne` over that navigation (the file's only `OwnsOne` mention is the comment at `:30`
about `Email`); it names no `AddressInvariants` field itself.
`EmailInvariants.MaxLength` (256, `Source/Core/MMCA.Common.Shared/ValueObjects/Contact/EmailInvariants.cs:14`)
is the ceiling: `EmailRules<T>` takes `Math.Min(maxLength, EmailInvariants.MaxLength)`
(`Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs:131`, rationale `:110-112`,
format-check skip `:141`), `OptionalEmailAttribute` checks against it
(`Source/Presentation/MMCA.Common.UI/Validation/OptionalEmailAttribute.cs:65`), and ADC's
`TicketInvariants.OrderEmailMaxLength = EmailInvariants.MaxLength`
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Tickets/TicketInvariants.cs:33`).
`Email.Create` calls `EmailInvariants.EnsureEmailIsValid` (`Email.cs:37`). Store's
`CustomerInvariants.EmailMaxLength` is an alias, `EmailMaxLength = CustomerDTO.EmailMaxLength`
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Customers/CustomerInvariants.cs:25`),
of the 100 the DTO declares
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Shared/Customers/CustomerDTO.cs:27`),
ADC's `UserInvariants.EmailMaxLength` is 100
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/UserInvariants.cs:18`), and ADC's
`SpeakerInvariants.EmailMaxLength`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/SpeakerInvariants.cs:25`) is
an alias of `SpeakerDTO.EmailMaxLength`, which declares the 255
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/SpeakerDTO.cs:28`).
**Identifier alias:** `global using UserIdentifierType = int;`
(`Source/Core/MMCA.Common.Domain/GlobalUsings.IdentifierType.cs:1`), linked into every `MMCA.Common*`
project other than `MMCA.Common.Domain` by `MMCA.Common/Directory.Build.props:176-180` (condition `:177`).
**Fitness enforcement:** the merge-gated `AggregateConventionTests`
(`Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/AggregateConventionTests.cs:9`) drives
`AggregateConventionTestsBase`
(`Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/AggregateConventionTestsBase.cs:12`:
`Domain_ShouldExpose_AggregateRoots` at `:17`, `AggregateRoots_ShouldHave_ResultReturningCreateFactory`
at `:20`, `AggregateRoots_ShouldHave_NoPublicConstructors` at `:23`, `DomainFactories_ShouldReturn_Result`
at `:26`).
**Scorecard:** `Website/docs-src/governance/common-ArchitectureScorecard.md` section 4, the Domain-Driven Design
row at `:68` (weight 3, Maturity 4 / Implementation 8, 12/24, crediting `AggregateConventionTests` by
name), held at 8 by two open criteria: strategic DDD realized downstream, and the tenant identifier kept
a plain string by deliberate decision. Current indices: Maturity 97.3% (319/328, `:9`) and
Implementation 85.1% (698/820, `:10`). The article states no index value in its body.
**ADR mapping:** ADR-068 names the memberless `public abstract record ValueObject` base
(`Website/docs-src/adr/068-value-objects-as-validated-primitives.md:46-47`), the private-constructor plus
`Result`-returning `Create` factory shape (`:53-58`), and records that the shape is fitness-enforced by
`ArchitectureRules.DomainFactoriesReturnResult` (`:73-77`).
**Strongly typed identifiers:** `IStronglyTypedId<TSelf, TValue> : IParsable<TSelf>` with its
`TValue Value` getter and `static abstract TSelf From(TValue)`
(`Source/Core/MMCA.Common.Shared/Identifiers/IStronglyTypedId.cs:60`, `:65`, `:72`, the `IParsable<TSelf>`
default implementations just below), the `StronglyTypedId` static helper (`StronglyTypedId.cs:19`,
`Parse` `:40`, `TryParse` `:63`), `StronglyTypedIdJsonConverterFactory`
(`StronglyTypedIdJsonConverterFactory.cs:22`), `StronglyTypedIdTypeConverter<TSelf, TValue>`
(`StronglyTypedIdTypeConverter.cs:21`) with `StronglyTypedIdTypeConverters.Register` (`:89`) and
`.RegisterAll` (`:119`), `StronglyTypedIdRegistry` (`StronglyTypedIdRegistry.cs:22`),
`StronglyTypedIdMappings<TSelf, TValue>` with `ToValue`/`ToIdentifier`
(`StronglyTypedIdMappings.cs:36,43,48`), the opt-in call `AddStronglyTypedIds`
(`Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:483`, registry at `:487`, converter
registration at `:490`, registry singleton through `TryAddSingleton` at `:492`), `StronglyTypedIdModelConfiguration.Apply`
(`Source/Core/MMCA.Common.Infrastructure/Persistence/Conventions/StronglyTypedIdModelConfiguration.cs:21,29`),
and `StronglyTypedIdValueConverter<TSelf, TValue>` / `StronglyTypedIdValueComparer<TSelf>`
(`Source/Core/MMCA.Common.Infrastructure/Persistence/Conversions/StronglyTypedIdValueConverter.cs:33,57`),
whose doc records that the one converter also serves `OrderId?` because EF lifts it over
`Nullable<T>` (`:22-24`).
Filtering and OpenAPI each have a dedicated type (`Source/Core/MMCA.Common.Application/Services/Filtering/StronglyTypedIdFilterStrategy.cs`,
`Source/Presentation/MMCA.Common.API/OpenApi/StronglyTypedIdSchemaTransformer.cs`).
The registry resolve and the pre-convention apply happen in `ApplicationDbContext.ConfigureConventions`
(`ApplicationDbContext.Model.cs:119`; comment `:143-147`, `GetService<StronglyTypedIdRegistry>` `:148`,
`Apply` `:150`), where the comment records that absent the service it is a no-op and the aliases stay the
identifier model. The posture (aliases default, wrapper opt-in, Store and ADC migrate nothing, Helpdesk
wraps one identifier) is ADR-115's Decision
(`Website/docs-src/adr/115-strongly-typed-identifiers-opt-in.md:70-73`), which revisits ADR-048 and
ADR-085 (`:20-21`) and records the MVC `TypeConverter` binding finding (`:122-131`).
**ADR-129 split** (section "One contract, and which half the build holds", header ADR cell and
`Status` line, one closing clause in "What we covered"): the gated/convention split is ADR-129's
Decision (`Website/docs-src/adr/129-tactical-aggregate-contract.md:22-26`) and its first trade-off
(`:160-163`). `EntityConventionTestsBase`
(`Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/EntityConventionTestsBase.cs:10`)
declares eight facts (`:15`, `:18`, `:21`, `:24`, `:27`, `:30`, `:33`, `:36`) whose bodies are in
`Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Entities.cs`: at least
one aggregate root (`:8-16`), a static `Create` returning `Result<TSelf>` on every root (`:19-41`), every
Domain/Shared `Create` returning `Result<T>` with no-`Create` types skipped (`:53-80`, skip `:67-70`),
module-domain entities sealed (`:103-113`), no public setter with `init`/non-public passing and
navigations included (`:150-165`, compliance `:130-137`), no public constructor on module-domain roots
(`:167-178`), no entity in Application or Infrastructure (`:180-192`, layers `:183`), and DTO/request
placement (`:200-218`; DTO in Infrastructure `:210-214`). Adopters: MMCA.ADC
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Domain/EntityConventionTests.cs:3`),
MMCA.Store (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Domain/EntityConventionTests.cs:3`)
and MMCA.Helpdesk
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:89`). Common
subclasses both bases: `EntityConventionTestsBase`
(`Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/EntityModel/EntityConventionTests.cs:12`, map
at `:14`) over `FrameworkModuleArchitectureMap` (`.../Domain/EntityModel/FrameworkModuleArchitectureMap.cs:16`),
whose doc (`:5-15`) records that it declares the framework's Shared, Domain and Application assemblies as
one module so the module-scoped rules run over the Notifications family (`PushNotification`,
`UserNotification`), where under `CommonArchitectureMap` they are vacuous
(`ArchitectureRules.Entities.cs:142-145`); and `AggregateConventionTestsBase`
(`AggregateConventionTests.cs:9`, `CommonArchitectureMap` at `:11`), whose constructor fact calls the
whole-Domain rule (`AggregateConventionTestsBase.cs:23`; `ArchitectureRules.Entities.cs:91-101`).
Child-access members are the protected helpers already anchored above (`AuditableAggregateRootEntity.cs:61`,
`:106`, `:159`, `:213`, `:274`); ADR-129 records that no fitness rule requires them
(`129-tactical-aggregate-contract.md:82`).
`Result.Combine` (`Result.cs:134`) collects every failed input's errors into one failure (`:141-154`).
The static-`*Invariants` rule is `ArchitectureRules.InvariantClassesAreStatic`
(`Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Naming.cs:79`, summary `:78`),
run as `InvariantClasses_ShouldBe_Static` (`Bases/Governance/NamingConventionTestsBase.cs:31`).
Reference shape: Helpdesk `Ticket`
(`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/Ticket.cs:26` sealed over
the aggregate base, private constructor `:52`, `Create` returning `Result<Ticket>` `:66`,
`Result.Combine` over `TicketInvariants` `:68` and `:117`, `GetChildOrNotFound` `:143`).*

- Full series index: https://ivanball.github.io/writing.html
