# 2. Domain Building Blocks (Entities, Value Objects, Aggregates)

**What this group covers.** This is the DDD heart of the framework, the small, dependency-light
primitives every business model in `MMCA.Common` and its consumer apps is built from. There are three
families here, and they interlock:

1. **The entity hierarchy**, a three-rung inheritance chain ([`BaseEntity<TIdentifierType>`](#baseentitytidentifiertype) to
   [`AuditableBaseEntity<TIdentifierType>`](#auditablebaseentitytidentifiertype) to
   [`AuditableAggregateRootEntity<TIdentifierType>`](#auditableaggregaterootentitytidentifiertype)) plus the
   contracts that describe each rung ([`IBaseEntity<TIdentifierType>`](#ibaseentitytidentifiertype),
   [`IAuditableEntity`](#iauditableentity), [`IRowVersioned`](#irowversioned),
   [`IAggregateRoot`](#iaggregateroot)). Each rung adds exactly one capability: identity (and identity
   *equality*), then audit/soft-delete/concurrency, then domain-event collection and the aggregate
   helpers. Three **opt-in markers** sit beside the chain rather than in it:
   [`ITenantEntity`](#itenantentity) (this row belongs to one tenant),
   [`IAuditedEntity`](#iauditedentity) (record this entity's change history), and
   [`IReactivatable`](#ireactivatable) (this entity's soft delete may be reversed).
2. **The value-object family**, the [`ValueObject`](#valueobject) base and the concrete, immutable
   concepts built on it: [`Address`](#address), [`Money`](#money), [`Currency`](#currency),
   and [`Email`](#email), with the two contact types guarded by a matching invariants helper
   ([`AddressInvariants`](#addressinvariants), [`EmailInvariants`](#emailinvariants)) plus the shared
   [`CommonInvariants`](#commoninvariants) toolbox, and the [`CurrencyJsonConverter`](#currencyjsonconverter) that puts `Currency` on the wire.
   Beside them sits one piece of reference data, [`UsPostalRegions`](#uspostalregions), the closed
   list of [`UsPostalRegion`](#uspostalregion) codes that US address validation checks a state against.
   The **smart-enumeration** trio ([`Enumeration<TEnumeration>`](#enumerationtenumeration) with its
   [`EnumerationJsonConverterFactory`](#enumerationjsonconverterfactory) and the factory's nested
   [`EnumerationConverter<TEnumeration>`](#enumerationconvertertenumeration)) is a deliberate cousin of
   this family rather than a member of it, for a reason spelled out below.
3. **The governance markers and helpers**, the attributes and small utilities that drive
   metadata-based behavior across the stack: [`PiiAttribute`](#piiattribute) (erasure and audit-trail
   redaction) with its cached probe-and-placeholder helper [`PiiRedactor`](#piiredactor), its non-PII sibling
   [`SensitiveAttribute`](#sensitiveattribute) (secrets kept out of the audit trail),
   [`IdValueGeneratedAttribute`](#idvaluegeneratedattribute) + [`EntityTypeExtensions`](#entitytypeextensions)
   (database-generated IDs), [`IAnonymizable`](#ianonymizable) (GDPR/CCPA erasure), the
   [`DomainEntityState`](#domainentitystate) enum (state-change classification for domain events),
   and [`EventNameAttribute`](#eventnameattribute) and [`IHasOrderingKey`](#ihasorderingkey) (the two
   things an event declares in the domain that the outbox reads in infrastructure).

All of these live in the two innermost layers, `MMCA.Common.Shared` (value objects, invariants,
enumerations, reference data) and `MMCA.Common.Domain` (entities, interfaces, attributes, enums,
`CommonInvariants`, privacy helpers), so the whole group sits below Application and Infrastructure in
the dependency flow
(see [primer §1](00-primer.md#1-the-big-picture)). Nothing here references EF Core, ASP.NET, or a
message broker; persistence and dispatch are *described* by these types and *implemented* by higher
groups. That separation is the [Rubric §3, Clean Architecture] and [Rubric §4, Domain-Driven Design]
story in miniature: the model is framework-free, and the framework adapts to it.

## The entity chain, one capability per rung

Read the chain bottom-up. [`BaseEntity<TIdentifierType>`](#baseentitytidentifiertype)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/BaseEntity.cs`) carries a single `required init`
identifier of the per-entity alias type, constrained `where TIdentifierType : notnull`, and it implements
[`IBaseEntity<TIdentifierType>`](#ibaseentitytidentifiertype)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IBaseEntity.cs`), which declares `Id` with an
`init` accessor so the contract itself forbids reassignment. See [identifier
aliases](00-primer.md#2-architectural-styles-this-codebase-commits-to) for where the alias types come
from, and [ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html)
(revisited with named re-open triggers in
[ADR-085](https://ivanball.github.io/docs/adr/085-identifier-type-aliases-revisited.html)) for why they
are `global using` aliases over primitives rather than strongly-typed ID structs (Helpdesk's
`TicketCommentId` is the one app identifier that opts in to a wrapper struct,
[ADR-115](https://ivanball.github.io/docs/adr/115-strongly-typed-identifiers-opt-in.html)). `required init` is the
load-bearing choice: a factory method sets `Id` once at construction and it is immutable thereafter,
while EF Core still materializes the entity through its non-public constructor (parameterless on most
entities; Store's `Order` and Helpdesk's `Ticket` and `TicketComment` have only one with parameters, which
EF Core binds to mapped properties).

The base rung also owns **identity equality**, which is the DDD definition of what makes two entity
references the same thing. `Equals(object?)` is true for the same reference, or for another instance of
the *same concrete type* whose `Id` is assigned and equal, with `==`/`!=` delegating to it and
`GetHashCode` combining the concrete type with the id. Two *transient* instances (both ids still at the
identifier type's default, the state of an `[IdValueGenerated]` entity before the database stamps its
key) are equal only when they are the same reference, because a default id means "not identified yet" and
not "identified as zero" (the private `HasAssignedId` test). The consequence worth memorizing is the
hashing caveat written on the type itself: the hash *changes* when the store assigns the key, so a
database-generated entity must not be bucketed in a `HashSet` or used as a dictionary key before the save
that identifies it. Code that has to track pre-save instances keys them by reference instead. Note also
what the type deliberately omits: `IEquatable<T>` is not implemented, because an unsealed `IEquatable<T>`
breaks the equality contract for subclasses (S4035), the same trade-off documented on `Enumeration` and
`RoleValue`.

[`AuditableBaseEntity<TIdentifierType>`](#auditablebaseentitytidentifiertype)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`) adds the cross-cutting
facts most business rows share: **soft-delete** (`IsDeleted`, with `Delete()` refusing to double-delete
and returning [`Result`](group-01-result-error-handling.md#result)), **audit fields** (`CreatedOn/By`,
`LastModifiedOn/By`) and the **deletion stamp pair** `DeletedOn` / `DeletedBy` that answers "when was
this deleted, and by whom" without an audit-trail lookup, all with *private* setters, plus the
`RowVersion` optimistic-concurrency token, which is mapped per engine: a database-generated `rowversion`
on SQL Server, a plain token the audit interceptor stamps on every insert and update on PostgreSQL and
SQLite, and none on Cosmos. Apart from `IsDeleted`, which `Delete()` flips, the domain never writes any
of them: they are stamped centrally by
[`AuditSaveChangesInterceptor`](group-07-persistence-ef-core.md#auditsavechangesinterceptor), which walks
`ChangeTracker.Entries<IAuditableEntity>()` and assigns through `entry.Property(...).CurrentValue`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/AuditSaveChangesInterceptor.cs`),
freezes `CreatedOn/By` as unmodified on updates, and writes or clears `DeletedOn/By` only when the
soft-delete flag actually transitions. On a client-stamped engine the same pass writes a fresh
`RowVersion` on insert and update, so the token moves on every save whether or not the database generates
it. `Undelete()` is deliberately `protected`: reversing a soft delete is a per-entity business decision,
not a capability the base hands out. The class declares both [`IAuditableEntity`](#iauditableentity) and
[`IRowVersioned`](#irowversioned); the latter exists so a repository can accept *any* tracked child
entity for a concurrency check without a second generic parameter for the child's identifier type,
exposing the same `byte[] RowVersion` getter
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IRowVersioned.cs`, rationale in the type's own
doc comment and in [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)). This
rung is where [Rubric §8, Data Architecture] (soft-delete, audit, concurrency) meets [Rubric §12,
Performance & Scalability]: three concerns that would otherwise be copy-pasted into every entity are
inherited once and enforced centrally
([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html) for soft-delete versus
erasure).

[`AuditableAggregateRootEntity<TIdentifierType>`](#auditableaggregaterootentitytidentifiertype)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs`) is the top rung
and the one that earns the DDD name "aggregate root". It implements [`IAggregateRoot`](#iaggregateroot),
so it owns a private domain-event list with a read-only `DomainEvents` view, `ClearDomainEvents`, and the
surgical `RemoveDomainEvents`. Adding an event is not part of that contract: `AddDomainEvent` is a
`protected` member of this class, because an event states what the aggregate did, so only the method that
did it raises it. The class also adds five `protected` helpers that let a root police its own consistency
boundary without each aggregate hand-rolling the same loops:

- `SetItems<TChildEntity>` replaces a child collection through an overridable `ValidateSetItems` hook, so
  a root can veto (say) removing a shipped order line.
- `GetChildOrNotFound<TChild, TChildId>` finds an *active*, non-soft-deleted child by id or returns an
  [`Error.NotFound`](group-01-result-error-handling.md#error) failure.
- `RemoveChildOrNotFound<TChild, TChildId>` is that lookup followed by the child's own `Delete()`,
  short-circuiting on either failure and handing the deleted child *back* rather than consuming it,
  because which domain event a removal raises is aggregate vocabulary the framework must not invent.
- `RestoreChild<TChild, TChildId>` brings a soft-deleted child back (BR-135). It takes the child as an
  instance rather than an id, because a soft-deleted row is excluded by the global query filter and is
  not reachable through the loaded collection: the caller resolves it with an `ignoreQueryFilters` read
  and hands it in. The helper enforces only the "must actually be soft-deleted" rule, calls
  `Reactivate()`, and re-adds the child only when no collection member already carries its `Id`. Its
  `TChild` is constrained to [`IReactivatable`](#ireactivatable), which is exactly how the type system
  expresses "resurrection is opt-in".
- `DeleteChildren<TChild, TChildId>` cascades a soft delete across a child collection, skipping
  already-deleted children so a child removed earlier does not fail the delete of its parent, and combining the failures into one
  result.

`RemoveDomainEvents` is worth pausing on: it takes out exactly the events the persistence layer captured,
matched by **reference** equality, because two structurally equal events raised separately are still two
distinct occurrences. Only aggregate roots raise domain events, and that is how the persistence layer
knows where to look. This rung is the clearest [Rubric §4, Domain-Driven Design] and [Rubric §6, CQRS &
Event-Driven] expression in the codebase: invariants are enforced *inside* the boundary, and state
changes are announced as events rather than leaked as side effects.

## Three opt-in markers beside the chain

Not every cross-cutting capability belongs on the inheritance chain, because not every entity should pay
for it. [`ITenantEntity`](#itenantentity)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/ITenantEntity.cs`) declares a single read-only
`string TenantId`, and marking an entity with it buys two behaviors at once. On reads, a **named**
`Tenant` global query filter is applied alongside the existing `SoftDelete` filter (`ApplyTenantFilters`
in
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs`);
named filters compose with AND, so a tenant sees neither another tenant's rows nor soft-deleted ones. On
writes, [`TenantSaveChangesInterceptor`](group-07-persistence-ef-core.md#tenantsavechangesinterceptor)
stamps the value on insert and refuses a cross-tenant save, which is why the property is read-only on the
domain type: the value is not a caller's to choose. The identifier is a `string` of at most 64 characters on purpose,
because it arrives from a claim, a header, or configuration, all of which are strings. Adopting tenancy
is three things together: marking entities, calling `AddMultiTenancy(configuration)`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), and setting
`Tenancy:Enabled`. Marking itself is not host-gated: the filter and the interceptor are always present
and inert only for unmarked entities, so a marked entity in a scope that resolved no tenant fails closed,
reading no rows and writing no tenanted row unless the scope was declared all-tenants
([ADR-073](https://ivanball.github.io/docs/adr/073-multi-tenancy-model.html)).

[`IAuditedEntity`](#iauditedentity)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAuditedEntity.cs`) is a pure marker, no members
at all, and it opts an entity into a change history: every insert, update and delete that goes through
`SaveChanges` is recorded (one row per changed property for an update, one summary row for an insert or a
hard delete) by
[`AuditTrailSaveChangesInterceptor`](group-07-persistence-ef-core.md#audittrailsavechangesinterceptor)
into [`AuditTrailEntry`](group-07-persistence-ef-core.md#audittrailentry) rows. The doc comment is the
best explanation of why it is a marker and not a default: an update costs one row per changed property per
save, so trailing everything multiplies write volume without anyone asking for it. It composes with
[`IAuditableEntity`](#iauditableentity) but does not require it, because the two answer different
questions: `IAuditableEntity` stamps the CURRENT state, `IAuditedEntity` records the SEQUENCE that
produced it, and when both are present the trail rows see the freshly stamped values because the trail is
captured after the stamping interceptor has run. Unlike tenancy marking, recording is host-gated behind
`AddAuditTrail(configuration)` plus `AuditTrail:Enabled`, so marking an entity in a host that never opted
in is inert.

[`IReactivatable`](#ireactivatable)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IReactivatable.cs`) is the third marker: one
`Result Reactivate()` member. It exists because `AuditableBaseEntity.Undelete()` is non-public, so an
entity that wants to support un-deletion publishes that decision by implementing this interface,
typically as `public Result Reactivate() => Undelete();`. The payoff is compile-time: the `RestoreChild`
helper constrains its child to `IReactivatable`, so a child that never opted in simply cannot be restored
through the framework, and
[`RestoreEntityHandler<TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#restoreentityhandlertentity-tidentifiertype)
puts the same constraint on an aggregate root. All three markers are [Rubric §8, Data Architecture] and
[Rubric §30, Compliance/Privacy/Data Governance] concerns
([ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html) for the trail), and each costs
nothing where it is not used (a marker is inert on unmarked entities, and the trail records nothing in a
host that never opted in), which is the [Rubric §31, Cost/FinOps] half of the same decision.

## How a domain event leaves an aggregate

The runtime flow ties this group to the events/outbox group. A command handler loads an aggregate, calls
a business method, and that method calls `AddDomainEvent(...)`; the event sits in the aggregate's private
list, doing nothing yet. On save, EF Core interceptors take over.
[`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
captures every tracked [`IAggregateRoot`](#iaggregateroot) that has pending events via
`context.ChangeTracker.Entries<IAggregateRoot>()`, snapshotting each aggregate's event list at capture
time
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`),
serializes them into [`OutboxMessage`](group-04-events-outbox.md#outboxmessage) rows **in the same
transaction** as the data, then after a successful save dispatches the local
[`IDomainEvent`](group-04-events-outbox.md#idomainevent)s in process, removes exactly the captured events
from each aggregate, and marks the rows of the delivered ones processed (a failed one keeps its row, and
the outbox processor retries it). The removal is why `IAggregateRoot` carries `RemoveDomainEvents`:
clearing wholesale would also discard anything a handler raised on the same aggregate during in-process
dispatch, and those events would never dispatch and never reach the outbox. `ClearDomainEvents` stays on
the contract, but the persistence pipeline does not call it. Integration events
([`IIntegrationEvent`](group-04-events-outbox.md#iintegrationevent)) deliberately get rows but no
in-process dispatch; the [`OutboxProcessor`](group-04-events-outbox.md#outboxprocessor) publishes them.
Three cases differ: a local event nothing in the host handles gets no row and no dispatch; with no outbox
table (Cosmos, for example) or with the outbox off (the default for the in-process transport), no rows are
written and every event, integration events included, is dispatched in process; and a synchronous
`SaveChanges` dispatches nothing: with the outbox on it writes the rows and leaves every one to the outbox
processor, and without one the events stay on the aggregate for a later asynchronous save. Inside a transactional command the whole
flush is deferred until after commit: on an open transaction `DispatchAndFinalizeAsync` removes the
captured events and queues the flush through `DeferUntilCommit` onto a per-context work list, which runs
after a successful commit and is dropped on rollback (`FlushDeferredAsync`, `DropDeferred`), so a handler
never acts on state that could still roll back. The [`DomainEntityState`](#domainentitystate) enum
(`Unchanged`/`Added`/`Updated`/`Deleted`, with explicit numeric values at
`MMCA.Common/Source/Core/MMCA.Common.Domain/Enums/DomainEntityState.cs`) is the small vocabulary an event
uses to say *what kind* of change happened, and it is the discriminator the CRUD lifecycle taxonomy is
built on ([ADR-083](https://ivanball.github.io/docs/adr/083-crud-lifecycle-event-taxonomy.html)). The
aggregate base is the producer end of the at-least-once outbox pipeline
([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)); the consumer end lives in
[Group 04](group-04-events-outbox.md).

Two domain-side declarations shape what that pipeline does with an event, and both live here rather than
in infrastructure because they are properties of the *contract*, not of the transport.
[`EventNameAttribute`](#eventnameattribute)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/EventNameAttribute.cs`) pins a stable
serialization identity such as `"Sales.OrderPlaced.v1"` (an empty or whitespace name is rejected when the
attribute is constructed). Without it an outbox row records the event's CLR assembly-qualified name, so
renaming the class or moving it to another namespace or assembly orphans every row already written under
the old name; with it, the row records a name no refactoring touches. The catch is timing: it changes
only what NEW rows store, so applying it while the outbox holds pending rows is a two-step move, drain
first and then rename. [`EventNameResolver`](group-04-events-outbox.md#eventnameresolver) reads the
attribute in both directions
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/EventNameResolver.cs`),
and a versioned name leaves room for the upcasting path
([ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html)).

[`IHasOrderingKey`](#ihasorderingkey)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IHasOrderingKey.cs`) is the opt-in ordering
contract: an event returns a key naming the entity whose stream must stay sequential, typically the
aggregate id, or `null` to opt that individual instance out. The outbox copies the value onto the row it
writes (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`) and the
processor refuses to claim a row while an earlier unprocessed, non-dead-lettered row carries the same key
in the same data source (the shared `WhereNotBlocked` predicate in
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Fetch.cs`,
applied by the claim in `OutboxProcessor.Claim.cs`, which also keeps at most one row per key in a batch),
so the processor's deliveries stay in order across batches and across scaled-out replicas rather than only
within one batch (the in-process dispatch right after a save does not look for an earlier pending row). Read
the doc comment before adopting it, because the trade-off is explicit: this is head-of-line blocking by
design, so keys must be as NARROW as the requirement really is (one key per aggregate serializes that
aggregate, a constant key serializes the whole outbox), and a dead-lettered row stops blocking so one
poison event cannot freeze its key forever. That pairing of a domain-declared intent with an indexed
infrastructure predicate (the filtered `IX_OutboxMessages_Ordering` index on `(OrderingKey, OccurredOn)`,
declared in
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs`)
is a compact [Rubric §12, Performance & Scalability] and [Rubric §29, Resilience & Business Continuity]
example.

## Value objects, invalid instances cannot exist

The second family models concepts with **no identity**: two `Money(10, USD)` are equal because their
values match, not because they are the same row. [`ValueObject`](#valueobject) is the cheapest possible
base, `public abstract record ValueObject;`
(`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/ValueObject.cs`), so every value object
inherits compiler-generated structural equality for free, while immutability is not inherited but
enforced by the `ValueObjectsAreImmutableSealedInShared` fitness rule described below (the canonical
Value Object teaching is in [primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to)).

`Address`, `Email`, and `Money` share the **private-constructor + static `Create` factory returning
[`Result<T>`](group-01-result-error-handling.md#result)** idiom (`Currency`, below, has no `Create` and
exposes fixed members plus `FromCode` instead): you cannot `new` one, and application code
cannot build an invalid `Email` or `Address`, because `Create` validates and their properties have no
setter. `Money` is looser: its `Zero` factories and its operators do not go through `Create`, and its
`Amount` and `Currency` are `init` properties, so a `with` expression can set an amount `Create` would refuse.
Each of the three also has a private `[JsonConstructor]` round-trip constructor that deserialization uses
and that does not go through `Create`, so a `Money` read from JSON may carry excess scale
(`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Money.cs`; the guards that
constructor does apply are covered below)
([ADR-068](https://ivanball.github.io/docs/adr/068-value-objects-as-validated-primitives.html)). The
validation logic itself is factored out into static *invariants* classes,
[`AddressInvariants`](#addressinvariants)
(`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/AddressInvariants.cs`), and
[`EmailInvariants`](#emailinvariants)
(`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/EmailInvariants.cs`), which also
publish the length constants that EF entity configurations and FluentValidation validators reuse (`Email`
at 256 characters, plus the six address field limits), so the value objects' own length limits have **one
source of truth**. An app that stores an email in a narrower column adds its own limit on top (ADC's
`UserInvariants.EmailMaxLength` is 100). [`CommonInvariants`](#commoninvariants)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs`) is the reusable lower layer
that Domain-level invariants delegate to (`AddressInvariants` and `EmailInvariants` sit below it in
Shared and carry their own checks), and it has grown into a 27-method toolbox: the string/id basics
`EnsureStringIsNotEmpty`, `EnsureStringMaxLength`, `EnsureIdIsNotDefault<TId>` and
`EnsureBytesAreNotEmpty`; the numeric checks `EnsureIntIsPositive`, `EnsureMoneyIsNotNegative`,
`EnsureNullableIntIsPositive` and `EnsureIntIsNotNegative`; the collection checks
`EnsureCollectionIsNotEmpty<T>`, `EnsureCollectionIsEmpty<T>`, `EnsureCountIsWithin` and
`EnsureValuesAreUnique<T>`; the string-shape checks `EnsureStringLengthIsWithin`,
`EnsureOptionalStringMaxLength`, `EnsureUrlIsWellFormed` and `EnsureUrlIsAbsoluteHttps`; the typed checks
`EnsureEnumIsDefined<TEnum>`, `EnsureEndIsNotBeforeStart<T>`, the two `EnsureEndIsAfterStart<T>`
overloads and `EnsureTimeZoneIsValid`; the boolean assertions `EnsureFlagIsTrue` and `EnsureFlagIsFalse`;
the two preference checks `EnsurePreferredCultureIsValid` and `EnsurePreferredThemeIsValid` (matching the
`LightTheme`/`DarkTheme` constants case-insensitively); plus the two `bool` predicate overloads
`IsEndAfterStart<T>`. The other 25 each return a `Result`, and a calling invariants class folds them
together with `Result.Combine` so one call reports every broken rule at once, as the framework's own
push-notification invariants do
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/Invariants/PushNotificationInvariants.cs`).
This whole family is the [Rubric §4, Domain-Driven Design] and [Rubric §1, SOLID] (the factory enforces
invariants; invariants are a single-responsibility unit) story.

The concrete value objects split into a few patterns worth knowing up front:

- **Owned-type composites**: [`Address`](#address)
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Address.cs`) and [`Money`](#money)
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Money.cs`) are stored by EF as
  `OwnsOne` nested columns; both carry `[DataContract]` with ordered `[DataMember(Order = n)]` properties,
  which set the XML formatter's member order only (`System.Text.Json` ignores them). `Address` requires only `AddressLine1` and leaves the other five fields
  optional for international formats, and limits the length of all six. `Money` is the richest: it pairs a `decimal Amount` with a
  [`Currency`](#currency), refuses in `Create` an amount whose value needs more decimal places than the
  currency's `MinorUnits` allows, with an `ExcessScale` failure, so the in-memory value equals what the
  `decimal(18,2)` column stores (trailing zeros do not count: 10.500 USD is accepted, 10.005 USD is not),
  defines `+` and `*` operators *and* a `Result`-returning `Add`, and treats `Currency.None` as an
  additive identity so `Money.Zero()` works as an accumulator seed regardless of the eventual currency.
  Note the asymmetry worth remembering: the `+` operator *throws* `InvalidOperationException` on a
  currency mismatch while `Add` returns a `CurrencyMismatch` failure, so prefer `Add` in domain code.
  Because JSON and EF materialize `Money` through its round-trip constructor rather than through
  `Create`, that constructor guards the wire on its own: a missing or `null` currency throws
  `JsonException`, the same exception an EF value converter that yields `null` gets, because that is a
  broken contract rather than a value, and the type implements `IJsonOnDeserialized` to refuse a non-zero
  amount carrying the `Currency.None` sentinel, so a malformed payload becomes a 400 rather than a value
  whose amount the arithmetic silently drops. That callback is JSON-only, so it never refuses a
  stored row; what a read from the database does refuse is a stored non-empty currency code outside
  `Currency.All`, on which the `OwnsMoney` mapping throws `InvalidOperationException`. `Money` also asks to be mapped through the shipped `OwnsMoney` helper rather than a
  hand-rolled `OwnsOne` block, so the currency round-trip fallback is not re-typed per entity.
- **Closed enumeration**: [`Currency`](#currency)
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Currency.cs`) is a record with a
  private constructor taking a code and its ISO 4217 minor units, exposed as `MinorUnits` (2 for both
  members), and a fixed `All` set of exactly `Usd` and `Eur`, plus an `internal` `None` sentinel that is
  deliberately *not* in `All` and crosses the wire only as the empty code of a zero amount. Besides the
  public static `Usd`, `Eur` and `All` members, `FromCode` resolves one from its code and matches
  case-insensitively, and [`CurrencyJsonConverter`](#currencyjsonconverter) serializes it as its bare
  ISO-4217 code on the wire, reading the empty code back as `None` so a serialized `Money.Zero()`
  round-trips and throwing a `JsonException` on a non-string token or an unknown code.
- **Converted scalar**: [`Email`](#email)
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Email.cs`) is stored via EF
  `HasConversion` (not `OwnsOne`) through the shipped `EmailValueConverter`, or
  `NullableEmailValueConverter` for an optional `Email?`, so the column stays a flat `nvarchar`. It
  normalizes on creation, trimming then lowercasing with `ToLowerInvariant`, and overrides `ToString` to
  return the underlying value.
- **Reference data, not a value object**: [`UsPostalRegions`](#uspostalregions)
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/UsPostalRegions.cs`) is a static
  class holding the USPS regions as an `All` list of [`UsPostalRegion`](#uspostalregion) code/name pairs:
  the 50 states and DC, the five inhabited territories, and the three military regions, in that display
  order. It answers three questions: `IsKnownCode` (case-insensitive, trimmed), `ToCode` (accepts a code
  or a full name such as `"Georgia"`, for addresses saved before a picker existed, and returns the
  upper-case code or `null`), and `IsValidZipCode` (5 digits or ZIP+4, through a source-generated regex
  with a 100 ms match timeout). The first two read a case-insensitive `FrozenSet` of codes and a
  `FrozenDictionary` of names built once from `All`, and the ZIP pattern spells its digits `[0-9]` rather
  than `\d` because .NET's `\d` also matches non-ASCII decimal digits such as Arabic-Indic or full-width
  ones. It lives in Shared so a UI state picker and server validation accept exactly the same codes; the
  server half is the US rule classes an app composes on top of `AddressValidator` under its own country
  condition (`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/UsAddressValidationRules.cs`),
  where `UsStateRules<T>` and `UsZipCodeRules<T>` call `IsKnownCode` and `IsValidZipCode`.
  [`Address`](#address) itself stays country-neutral: the US rules are layered on by the caller.

## Smart enumerations, a closed set that can carry behavior

[`Enumeration<TEnumeration>`](#enumerationtenumeration)
(`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Enumeration.cs`) is the answer to a recurring
shape a CLR `enum` handles badly: a closed set of named members that need behavior hanging off them
(policies, rates, display rules) instead of a `switch` statement somewhere else. Members are declared as
`public static readonly` fields on the derived type and discovered by reflection over that type's own
declared fields on first use, then frozen into a `ReadOnlyCollection` plus two `FrozenDictionary` lookups
keyed by value and by name; `All`, `FromValue`, and `FromName` read from those. The two resolvers return
[`Result<TEnumeration>`](group-01-result-error-handling.md#result) with `Enumeration.UnknownValue` /
`Enumeration.UnknownName` codes rather than throwing, which is how the value-object
factories in this group answer an invalid value too (`Money.Create` throws only for a `null` currency). Plain CLR enums stay the default, and this base is the documented opt-in
for the one case they cannot cover
([ADR-104](https://ivanball.github.io/docs/adr/104-smart-enums-as-opt-in-capability.html)).

The interesting part is what it deliberately does *not* do. It does **not** derive from
[`ValueObject`](#valueobject), because the `ValueObjectsAreImmutableSealedInShared` fitness rule
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Immutability.cs`)
requires every concrete `ValueObject` derivative to be sealed, to live in the Shared layer and to expose
no public mutable setter, so deriving would pin every concrete enumeration to Shared and to `sealed`,
which is not where a consumer declares a per-module set; the rule names no record and does not forbid the
static-field idiom this type exists for. It also does not implement `IEquatable<T>`, for the same S4035
reason [`BaseEntity<TIdentifierType>`](#baseentitytidentifiertype) does not; equality is a type-guarded
`Equals(object?)` override instead. On the wire,
[`EnumerationJsonConverterFactory`](#enumerationjsonconverterfactory) walks the base chain to confirm a
type is the self-referencing closed type and no further derivative, then builds the private nested
[`EnumerationConverter<TEnumeration>`](#enumerationconvertertenumeration), which writes the member's
`Name` and reads it back through `FromName`, throwing `JsonException` on a non-string token or an unknown
name as `CurrencyJsonConverter` does, except that an empty string is an unknown name here while
`CurrencyJsonConverter` reads it back as `Currency.None`, so the non-MVC paths (cache, outbox,
integration events, typed `HttpClient` calls) fail the same way MVC model binding does. Note the
registration gotcha the doc comment calls out: System.Text.Json reads `[JsonConverter]` off the type
being converted without walking base types, so a concrete enumeration either repeats the attribute or the
host registers the factory once in `JsonSerializerOptions.Converters`. This is a [Rubric §9, API &
Contract Design] and [Rubric §15, Best Practices & Code Quality] decision: one serialization shape,
chosen once, with the trade-off written down where the next reader will find it.

## Governance markers, metadata that other layers act on

The last family is tiny attributes and helpers that carry *intent* the rest of the stack reads
reflectively. [`PiiAttribute`](#piiattribute)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/PiiAttribute.cs`) tags a property as data-subject
PII, and it is a sealed, property-only, inherited, single-use attribute. Several governance mechanisms
rely on the marker, and two of them shape this part. First, an architecture fitness test asserts that any
entity declaring a `[Pii]` property also implements [`IAnonymizable`](#ianonymizable), so every marked
piece of personal data has an erasure path (`PiiConventionTests`, driven by the shared `PiiConventionTestsBase`,
in `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/PiiConventionTests.cs` over
the rule body in
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Governance.cs`;
inside the framework the scan is not vacuous: `RefreshSession` carries `[Pii]` properties and implements
`IAnonymizable`, `MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs`). Second, the audit
trail masks the marked values, and [`PiiRedactor`](#piiredactor)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Privacy/PiiRedactor.cs`) is the small static helper that
mechanism shares. It carries exactly two public members: the `RedactedToken` constant `"[REDACTED]"` and
the type probe `HasPii(Type)`, which answers whether a type has any readable, non-indexer
instance property marked `[Pii]`, whatever its visibility and base classes included. The probe goes through `Attribute.IsDefined(..., inherit: true)` rather
than the `PropertyInfo` instance method, so an override of a marked base property counts even when it
does not repeat the marker, and the answer per type is cached in a `ConcurrentDictionary<Type, bool>` so
asking on a hot save path costs one dictionary read. A masked value is replaced wholesale, never
truncated or hashed, because even a value's length or hash can leak information about a data subject.
[`AuditTrailSaveChangesInterceptor`](group-07-persistence-ef-core.md#audittrailsavechangesinterceptor)
calls `PiiRedactor.HasPii` per entity type and writes `PiiRedactor.RedactedToken` on *both* sides of a
change for a `[Pii]` property
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs`),
and does the same for the value columns of an owned entry, so the trail never becomes a second,
unerasable copy of a data subject's personal data.

[`SensitiveAttribute`](#sensitiveattribute)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/SensitiveAttribute.cs`) is the deliberate
counterpart for values that are secret but are *not* personal data: a hash, a salt, an API key, a signing
secret. It shares `[Pii]`'s shape exactly, a sealed, property-only, inherited, single-use attribute.
Keeping the two markers separate is the point: a `[Sensitive]` property does not make
`PiiRedactor.HasPii` true and does not oblige the entity to implement [`IAnonymizable`](#ianonymizable),
so tagging a credential never drags a non-personal entity into the erasure convention. At run time its
consumer is the audit trail (a packaged fitness rule also reads the marker,
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.AuditedSecrets.cs`):
the interceptor folds every `[Sensitive]` property into a per-type cached set of credential names, and a
property in that set is written as the same `RedactedToken` on both sides of the change regardless of
whether the type carries any PII. The members an entity implements for `IAuthUser` (the password hash and
salt, and the service-account flag), and the two-factor secret and recovery-code hashes of an
`ITwoFactorUserState` entity, are treated the same way without any marker, so at run time the attribute is for the
secrets the framework cannot recognize on its own, although the fitness rule still asks for it (or `[Pii]`) on an
audited entity's `string` or `byte[]` property whose name ends in `Hash`, `Secret`, `Token`, `Salt` or
`Password` (the built-in set is the members of
`CredentialInterfaces = [typeof(IAuthUser), typeof(ITwoFactorUserState)]`, resolved through the interface
map, with `IsTwoFactorEnabled` kept readable as audited state). A column mapped through
`EncryptedStringConverter` is masked as well.

[`IAnonymizable`](#ianonymizable)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAnonymizable.cs`) defines the erasure contract
itself: an idempotent `Anonymize()` returning [`Result`](group-01-result-error-handling.md#result) that
an application-layer handler invokes to overwrite personal fields in place while keeping the row for
referential integrity and audit history. For fields that must remain retrievable the framework ships the
AES-256-GCM `EncryptedStringConverter` instead; no app maps a column through it.
Together these are the [Rubric §11, Security] and [Rubric §30, Compliance/Privacy/Data Governance] story, and they are why soft-delete and erasure are *different*
mechanisms ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)): soft-delete
hides a row but keeps its data, anonymize destroys the data but keeps the row.

[`IdValueGeneratedAttribute`](#idvaluegeneratedattribute)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/IdValueGeneratedAttribute.cs`) marks a class
whose id the database generates (for example SQL Server `IDENTITY`); factory methods consult it at
runtime through [`EntityTypeExtensions`](#entitytypeextensions)'s `IsIdValueGenerated`, a C#
`extension(Type)` member that is a `GetCustomAttribute` probe cached per type
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Extensions/EntityTypeExtensions.cs`), to decide whether to
assign an explicit id or leave it `default` for the database to fill. This is the same attribute the
equality caveat above turns on, which is why the two types are worth reading together.

## Where this group sits

Everything above is consumed by the layers that follow: every module entity (for example the
[Conference domain](group-17-conference-domain.md), Engagement, and Identity modules) derives from one
of the three entity base classes; the persistence group ([Group 07](group-07-persistence-ef-core.md))
maps value objects, stamps the audit and deletion fields these types declare, applies the global
soft-delete query filter keyed off [`IAuditableEntity`](#iauditableentity) and the tenant filter keyed
off [`ITenantEntity`](#itenantentity), and writes the change history for
[`IAuditedEntity`](#iauditedentity); the events/outbox group ([Group 04](group-04-events-outbox.md))
drains the domain events aggregates raise and reads the [`EventNameAttribute`](#eventnameattribute) and
[`IHasOrderingKey`](#ihasorderingkey) declarations they carry; and the CQRS handlers throughout the
application return the [`Result`](group-01-result-error-handling.md#result) values these factories
produce. Read this group as the *grammar* of the domain: the rest of the guide is the sentences written
in it.

### DomainEntityState
> MMCA.Common.Domain · `MMCA.Common.Domain.Enums` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Enums/DomainEntityState.cs` · Level 0 · enum

- **What it is**: describes the state change that triggered a domain event: `Unchanged`, `Added`,
  `Updated`, `Deleted`.
- **Depends on**: nothing first-party.
- **Concept**: a small payload enum for domain events. `[Rubric §6, CQRS & Event-Driven]` assesses
  whether events carry enough context to be acted on; when an aggregate raises an event about itself or
  a child, this enum communicates *what kind* of change happened so handlers can filter and react
  appropriately.
- **Walkthrough**: four explicitly-numbered members; `Unchanged = 0` so
  the default value is the no-op state.
- **Why it's built this way**: explicit numeric values make the enum stable across serialization (a
  reordering will not change the wire meaning), relevant since these values travel inside events. The
  enum also collapses what would otherwise be three near-identical event types per entity
  (`{Entity}Created`/`{Entity}Changed`/`{Entity}Deleted`) into one, which is exactly the rationale recorded on
  [`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype)
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/DomainEvents/EntityChangedEvent.cs`, taxonomy
  recorded in [ADR-083](https://ivanball.github.io/docs/adr/083-crud-lifecycle-event-taxonomy.html)).
- **Where it's used**: it is the first positional member of
  [`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype),
  so every derived per-entity change event carries it; the base's own usage note spells out the
  convention: raise `Added` from factories, `Updated` from mutation methods, `Deleted` from `Delete()`.
  Events about a child entity, and some aggregate-root events that carry several ids, derive from
  [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent) directly and declare the same first
  member themselves, for example [`CategoryItemChanged`](group-17-conference-domain.md#categoryitemchanged)
  and [`SessionQuestionChanged`](group-23-engagement-live-layer.md#sessionquestionchanged).
  Aggregates follow the convention (for example [`Category`](group-17-conference-domain.md#category), whose
  `Create`, `Update` and `Delete` raise the root's event and whose `AddCategoryItem`,
  `UpdateCategoryItem` and `RemoveCategoryItem` raise the child's, in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/Category.cs`), and handlers
  short-circuit on it (for example
  `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Points/DomainEventHandlers/SessionQuestionSubmittedPointsHandler.cs`).

### EventNameAttribute
> MMCA.Common.Domain · `MMCA.Common.Domain.Attributes` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/EventNameAttribute.cs` · Level 0 · class (sealed attribute)

- **What it is**: declares a **stable serialization identity** for a domain or integration event, used
  wherever the event is stored or sent rather than passed in memory: the outbox row that carries it to
  the bus, the broker topic it is published on, and the inbox row a consumer writes for it.
- **Depends on**: `System.Attribute` (BCL) only. It is read by
  [`EventNameResolver`](group-04-events-outbox.md#eventnameresolver) in Infrastructure and by
  `InboxConsumer` in Application.
- **Concept introduced, contract identity versus CLR identity.** `[Rubric §9, API & Contract Design]`
  (assesses whether a published contract has a name independent of its implementation) and
  `[Rubric §15, Best Practices & Code Quality]` (assesses whether an ordinary refactoring can break persisted data).
  The problem the attribute solves is stated in its own doc comment:
  without it, an outbox row records the event's CLR assembly-qualified name, so renaming the class,
  moving it to another namespace, or moving it to another assembly orphans every row already written
  under the old name (the processor cannot resolve the type and eventually dead-letters it). With it,
  the row records a name that no refactoring changes. `[Rubric §7, Microservices Readiness]` also
  applies: once an event crosses a service boundary, its name is part of the wire contract, and a
  contract name such as `"Sales.OrderPlaced.v1"` is exactly what a consumer in another deployable
  binds to.
- **Walkthrough**
  - `[AttributeUsage(AttributeTargets.Class, Inherited = false, AllowMultiple = false)]`. `Inherited = false` is load-bearing: a derived event does not
    silently borrow its base's identity, and
    [`EventNameResolver`](group-04-events-outbox.md#eventnameresolver) reflects with `inherit: false`
    to match (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/EventNameResolver.cs`).
  - A primary constructor takes the name and `Name` exposes it.
  - `Validated(string)` runs `ArgumentException.ThrowIfNullOrWhiteSpace` at construction: a blank
    identity would be stored on every row of that event and could never be resolved back to a type, so
    the failure appears the first time the attribute is read rather than in a dead-letter queue.
  - The remarks carry two operational rules. First, the attribute only
    changes what **new** rows store, so rows already persisted under a CLR name keep resolving by that
    name and stop resolving if it goes away: adopting it while an outbox holds pending rows is a
    two-step move (drain, then rename). Second, the name must be unique across the events a host can
    resolve, because reverse lookup matches on it; a versioned contract name leaves room for the
    upcasting path ([ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html))
    when the payload itself changes shape. The doc includes a worked example.
- **Why it's built this way**: the attribute lives in **Domain** with no infrastructure reference, so the
  contract identity is declared next to the event it names, while the code that consumes it (outbox
  write, broker topic name, inbox event name) stays in the outer layers. The decision and its trade-off
  are recorded in [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html).
- **Where it's used**: the main reader is
  [`EventNameResolver`](group-04-events-outbox.md#eventnameresolver), which caches the declared name per
  type including the `null` "no attribute" answer and exposes four lookups: `GetDeclaredName` (the
  declared name or `null`), from which
  [`BrokerNaming`](group-14-module-system-composition.md#brokernaming) derives the event's topic name
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerNaming.cs`);
  `GetStorageName` (declared name, else assembly-qualified name) written into
  [`OutboxMessage`](group-04-events-outbox.md#outboxmessage)`.EventType`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`);
  `GetInboxName` (declared name, else short type name) written as the event name of an inbox row by
  `IntegrationEventConsumer`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumer.cs`)
  and `UpcastingIntegrationEventConsumer` (`.../UpcastingIntegrationEventConsumer.cs`), for diagnostics
  only, since the row's key is the message id plus the consumer; and `FindTypeByDeclaredName`, the
  reverse lookup that scans loaded assemblies when a stored name is not a CLR type name, reached from
  `OutboxMessage`'s cached type resolution and skipping any type that fails to load. The
  second reader, `InboxConsumer`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/InboxConsumer.cs`), applies the
  `GetInboxName` rule itself because the Application layer cannot reach the resolver. Applied today to
  the framework's own
  [`OutputCacheEvictionRequested`](group-04-events-outbox.md#outputcacheevictionrequested)
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/IntegrationEvents/OutputCacheEvictionRequested.cs`) and,
  in the apps, to fourteen events. ADC's nine: `UserRegistered`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Users/IntegrationEvents/UserRegistered.cs`),
  `UserDeleted` (`.../UserDeleted.cs`), `TicketHolderInvited` (`.../TicketHolderInvited.cs`),
  `UserEmailVerified` (`.../UserEmailVerified.cs`), `SpeakerLinkedToUser`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/IntegrationEvents/SpeakerLinkedToUser.cs`),
  `SpeakerUnlinkedFromUser` (`.../SpeakerUnlinkedFromUser.cs`), `SessionFeedbackSubmitted`
  (`.../Sessions/IntegrationEvents/SessionFeedbackSubmitted.cs`), `EventFeedbackSubmitted`
  (`.../Events/IntegrationEvents/EventFeedbackSubmitted.cs`), `AttendeeCheckedIn`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/CheckIns/IntegrationEvents/AttendeeCheckedIn.cs`);
  Store's four: `ProductVariantChanged`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/IntegrationEvents/ProductVariantChanged.cs`),
  `ProductInfoChanged` (`.../ProductInfoChanged.cs`), `CustomerErased`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Shared/Customers/IntegrationEvents/CustomerErased.cs`),
  `OrderFulfilled`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/Orders/IntegrationEvents/OrderFulfilled.cs`);
  and Helpdesk's `TicketOpenedIntegrationEvent`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/Tickets/IntegrationEvents/TicketOpenedIntegrationEvent.cs`).
  Covered by `OutboxMessageTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Outbox/OutboxMessageTests.cs`)
  and `IntegrationEventConsumerTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Consumers/IntegrationEventConsumerTests.cs`);
  `InboxEventNameParityTests` (`.../Persistence/Inbox/InboxEventNameParityTests.cs`) checks that the two
  writers of an inbox row store the same name.
- **Caveats / not-in-source**: the runtime treats the attribute as optional, but the architecture rule
  `IntegrationEventsDeclareEventName` (run as `IntegrationEvents_ShouldDeclare_EventName`, same two files as
  the uniqueness rule below) fails on any concrete integration event without it. Uniqueness of the declared name is a documented requirement enforced at
  test time, not at runtime. The architecture rule `EventNamesAreUnique`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.Events.cs`)
  groups every concrete class in the assemblies of a repo's architecture map by declared name, ordinally,
  and fails on any name two types share; a repo runs it through `EventNames_ShouldBe_Unique`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/EventConventionTestsBase.cs`).
  There is no startup check, so a type outside the scanned map is not covered, and at runtime
  `FindTypeByDeclaredName` simply takes the first match its assembly scan produces.

### IAuditableEntity
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAuditableEntity.cs` · Level 0 · interface

- **What it is**: the contract for entities that support **soft-delete** and **audit tracking**:
  `IsDeleted`, `CreatedOn/By`, `LastModifiedOn/By`, `DeletedOn/By`.
- **Depends on**: nothing first-party (uses the `UserIdentifierType` alias).
- **Concept introduced, soft-delete + centralized audit.** `[Rubric §8, Data Architecture]` (assesses
  soft-delete + global query filters and audit fields stamped centrally, not per-handler). Deletion is
  soft by default: `IsDeleted` flips to `true` and EF global query filters hide the row. The audit fields
  (`CreatedOn`, `CreatedBy`, `LastModifiedOn?`, `LastModifiedBy?`, `DeletedOn?`, `DeletedBy?`) are
  **read-only from the domain's view**: the doc comment states infrastructure populates them in
  `SaveChangesAsync` via EF's `ChangeTracker`. So the domain *declares* the audit contract; the
  *stamping* happens centrally in one interceptor
  ([`AuditSaveChangesInterceptor`](group-07-persistence-ef-core.md#auditsavechangesinterceptor)). This is
  also `[Rubric §30, Compliance, Privacy & Data Governance]` (an audit trail supports accountability) and
  ties to [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html) (soft-delete vs.
  erasure).
- **Walkthrough**: seven getter-only properties. `CreatedBy` is `UserIdentifierType`; the other two
  identifier members (`LastModifiedBy`, `DeletedBy`) are `UserIdentifierType?`. The interceptor stamps
  `LastModifiedOn`/`By` on insert as well as on every update, while `DeletedOn`/`By` stay null until the
  entity is soft-deleted. Each identifier pairs with its timestamp, so "when was this deleted,
  and by whom" is answerable from the row itself. No setters at all: the domain can *read* audit state
  but only infrastructure writes the stamps; `IsDeleted` is the one the domain changes, through the base
  class's `Delete()` and `Undelete()`.
- **Why it's built this way**: making audit a contract (not a base-class detail) lets the EF interceptor
  recognize "any `IAuditableEntity`" and stamp it uniformly; centralizing it is exactly the discipline
  §8/§15 reward. The identifier alias keeps "who" strongly named.
- **Where it's used**: implemented by [`AuditableBaseEntity<TIdentifierType>`](#auditablebaseentitytidentifiertype)
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`, with private
  setters populated by EF); recognized by the audit `SaveChanges` interceptor and the
  soft-delete query filter (G07), and read by
  [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext) when it decides
  whether a tenant index needs an `IsDeleted` second column
  (`.../Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs`). It answers "who touched this row
  last"; the *sequence* that produced the row is the separate, opt-in
  [`IAuditedEntity`](#iauditedentity) marker. Its `IsDeleted` flag is the counterpart that
  [`IAnonymizable`](#ianonymizable) deliberately does *not* satisfy on its own
  (see [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html), and the
  explicit statement of that gap in `IAnonymizable.cs`).

### IAuditedEntity
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAuditedEntity.cs` · Level 0 · interface (marker)

- **What it is**: an opt-in marker. An entity that carries it has every insert, update and delete that
  goes through `SaveChanges` recorded as a change history. An update writes one row per changed property
  (who changed which field, from what to what, and when); an insert or a hard delete writes a single
  summary row with no property values, and a soft delete is recorded as an update of `IsDeleted`.
- **Depends on**: nothing first-party. The declaration is a bodyless interface,
  `public interface IAuditedEntity;`; all of the behavior lives in
  infrastructure that recognizes the marker.
- **Concept introduced, change history as a per-entity opt-in.**
  `[Rubric §30, Compliance, Privacy & Data Governance]` (assesses whether a system can answer "who
  changed this, and when" for the records where someone will actually ask) and
  `[Rubric §31, Cost/FinOps]` (assesses whether a capability's running cost is a decision rather than a
  default). The doc comment makes the trade-off explicit: an update costs **one row per changed property per
  save**, so trailing every entity multiplies write volume and storage without anyone asking for it.
  Marking entities one at a time makes that volume deliberate: trail the aggregates whose history will be
  demanded (an order, a ticket) and leave high-churn bookkeeping tables alone. This is also
  `[Rubric §8, Data Architecture]`, since the trail rows are written **in the same transaction** as the
  change they describe.
- **Walkthrough**: the type itself has no members; the four remarks paragraphs are the contract.
  - *Marker, not a global default*: the volume rationale above.
  - *Composes with [`IAuditableEntity`](#iauditableentity) but does not require it*: the two answer different questions. `IAuditableEntity` stamps the
    CURRENT state (who touched this row last); this marker records the SEQUENCE that produced it. An
    entity may carry either, both, or neither, and when both are present the trail rows see the freshly
    stamped values because capture runs after the stamping interceptor.
  - *Recording is host-gated*: nothing is written unless the host called
    `AddAuditTrail(configuration)` and set `AuditTrail:Enabled`. Marking an entity in a host that never
    opted in is inert: no table, no rows, no cost.
  - *Personal data is redacted at capture*: a property marked with
    [`PiiAttribute`](#piiattribute) records a redaction placeholder on both sides of the change, so the
    trail never becomes a second, unerasable copy of a data subject's personal data
    ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)).
- **Why it's built this way**: an empty interface is the cheapest thing a domain type can declare that
  infrastructure can key off, and it keeps the *policy* ("this aggregate's history matters") in the
  domain while the *mechanism* stays in EF Core. The decision is recorded in
  [ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html).
- **Where it's used**: the recognizer is
  [`AuditTrailSaveChangesInterceptor`](group-07-persistence-ef-core.md#audittrailsavechangesinterceptor)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs`),
  whose `ShouldAudit` predicate is `entry.Entity is IAuditedEntity` plus a framework-entity exclusion and
  a "being written" state check (an unchanged owner counts when an owned value or an owned collection item changed); it
  writes [`AuditTrailEntry`](group-07-persistence-ef-core.md#audittrailentry) rows and is registered
  last, after the audit and domain-event interceptors, so it diffs final values. The host gate is
  `AddAuditTrail` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`) plus
  [`AuditTrailSettings`](group-07-persistence-ef-core.md#audittrailsettings)`.Enabled`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSettings.cs`, an
  uninitialized `bool` and therefore `false` unless configured). Marked entities today: ADC's
  [`User`](group-24-identity-module.md#user)
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`), `Event`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs`), `Session`
  (`.../Sessions/Session.cs`), `Speaker` (`.../Speakers/Speaker.cs`), `CheckIn`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/CheckIns/CheckIn.cs`), `PointsEntry`
  (`.../Points/PointsEntry.cs`) and the Engagement `Ticket`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Tickets/Ticket.cs`); Store's `Product`
  and its child `ProductVariant`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/Product.cs`,
  `.../Products/ProductVariant.cs`), `ProductReview` (`.../Reviews/ProductReview.cs`), `Customer`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Customers/Customer.cs`), `User`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Users/User.cs`), `InventoryItem`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Inventory/InventoryItem.cs`), `Order`
  (`.../Orders/Order.cs`) and `ShoppingCart` (`.../ShoppingCarts/ShoppingCart.cs`); and Helpdesk's
  `Ticket` (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/Ticket.cs`); the
  child `TicketComment` deliberately does NOT carry it, and says so
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/TicketComment.cs`). The
  opting-in hosts are the three ADC services
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`,
  `MMCA.ADC.Conference.Service/Program.cs`, `MMCA.ADC.Engagement.Service/Program.cs`), the three Store
  services (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`,
  `MMCA.Store.Identity.Service/Program.cs`, `MMCA.Store.Sales.Service/Program.cs`) and the Helpdesk web
  host (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`).
- **Caveats / not-in-source**: the set-based `ExecuteUpdateAsync` and `ExecuteDeleteAsync` of the
  repository bypass the save pipeline, so they write no trail rows. Retention is not automatic. `AuditTrailSettings.RetentionDays` defaults to
  90, but the doc comment states the purge only happens if the host also runs the scheduler; without it
  the trail still records and the table grows until an operator prunes it. A value of `0` turns the purge
  off, and the rows stay until an operator removes them.

### IBaseEntity<TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IBaseEntity.cs` · Level 0 · interface

- **What it is**: the base contract for every domain entity: a single immutable identifier of the
  entity's own identifier type.
- **Depends on**: nothing first-party.
- **Concept introduced, entity identity.** `[Rubric §4, DDD]` (assesses aggregates/entities with
  clear identity). An **entity** (unlike a [value object](#valueobject)) *has* identity, it is the same
  thing across changes because its `Id` is the same. This interface is the minimal expression of that:
  `TIdentifierType Id { get; init; }` with `where TIdentifierType : notnull`.
- **Walkthrough**: one `init` property. `init` (set at construction, immutable
  after) encodes "an entity's identity is assigned once and never changes", and the doc comment says exactly this.
- **Why it's built this way**: generic id type so each entity binds its own identifier alias
  ([ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html)) or, by opt-in, a
  strongly typed wrapper (Helpdesk's `TicketComment` uses `TicketCommentId`,
  [ADR-115](https://ivanball.github.io/docs/adr/115-strongly-typed-identifiers-opt-in.html)); the
  contract is intentionally tiny so the concrete base classes
  ([`BaseEntity<TIdentifierType>`](#baseentitytidentifiertype) to
  [`AuditableBaseEntity<TIdentifierType>`](#auditablebaseentitytidentifiertype) to
  [`AuditableAggregateRootEntity<TIdentifierType>`](#auditableaggregaterootentitytidentifiertype)) can
  layer behavior on top.
- **Where it's used**: implemented (indirectly) by every entity in the three consumer apps (ADC,
  Store, Helpdesk) via the
  [`BaseEntity<TIdentifierType>`](#baseentitytidentifiertype) hierarchy; the parallel DTO contract is
  [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype).

### IdValueGeneratedAttribute
> MMCA.Common.Domain · `MMCA.Common.Domain.Attributes` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/IdValueGeneratedAttribute.cs` · Level 0 · class (sealed attribute)

- **What it is**: marks an entity whose `Id` is **generated by the database** (for example SQL Server
  `IDENTITY`) rather than assigned by the application.
- **Depends on**: `System.Attribute` (BCL) only.
- **Concept introduced, attribute-driven behavior in the domain.** `[Rubric §8, Data Architecture]`
  (deliberate key-generation strategy). A factory method needs to know whether to assign an explicit
  `Id` or leave it `default` for the database to fill. Rather than hard-code that per entity, the
  decision is declared with this attribute and read reflectively at runtime
  ([`EntityTypeExtensions.IsIdValueGenerated`](#entitytypeextensions)). The doc comment describes exactly this. `[Rubric §3, Clean Architecture]`:
  this is a *domain-level* attribute (no EF reference), so the key-generation policy lives with the
  entity, not in infrastructure.
- **Walkthrough**: `[AttributeUsage(AttributeTargets.Class, Inherited = false, AllowMultiple = false)]`;
  the attribute body is empty (`sealed class IdValueGeneratedAttribute : Attribute;`), so it is a pure
  marker.
- **Why it's built this way**: `Inherited = false` means a subclass does not silently inherit
  database-generated semantics; the marker keeps key-generation policy *declarative* and co-located with
  the entity.
- **Where it's used**: read by [`EntityTypeExtensions`](#entitytypeextensions) (Level 2), whose
  `IsIdValueGenerated` extension property is a
  `GetCustomAttribute<IdValueGeneratedAttribute>() is not null` check cached per type
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Extensions/EntityTypeExtensions.cs`), and consumed by the
  data-source engines when they map an entity's key: the SQL Server, PostgreSQL and SQLite engines choose
  `ValueGeneratedOnAdd()` for a marked entity and `ValueGeneratedNever()` otherwise
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/SQLServerDataSourceEngine.cs`,
  `.../Engines/PostgreSQLDataSourceEngine.cs`, `.../Engines/SqliteDataSourceEngine.cs`), while the Cosmos
  engine refuses a marked entity at model build because Cosmos DB generates no keys
  (`.../Engines/CosmosDataSourceEngine.cs`), as well as by entity factory methods deciding whether to set
  `Id` (for example ADC's [`Event`](group-17-conference-domain.md#event), marked `[IdValueGenerated]`,
  whose `Create` calls `TryResolveId`, at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs`).

### IHasOrderingKey
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IHasOrderingKey.cs` · Level 0 · interface

- **What it is**: an opt-in contract for a domain or integration event that must be delivered **in
  order** relative to other events sharing the same key. One member, `string? OrderingKey`, returning a value that identifies the entity whose event stream must stay
  sequential, typically the aggregate id.
- **Depends on**: nothing first-party. Implemented on an event record, most often a
  [`BaseIntegrationEvent`](group-04-events-outbox.md#baseintegrationevent).
- **Concept introduced, per-key ordered delivery over an at-least-once outbox.**
  `[Rubric §6, CQRS & Event-Driven]` (assesses whether event delivery guarantees are explicit) and
  `[Rubric §29, Resilience & Business Continuity]` (assesses what happens when one message keeps
  failing). By default the outbox promises no order. One processor works through its batch row by row,
  oldest first, but a row that fails is retried on a later cycle while the rows behind it go ahead, and
  a second replica can claim later rows at the same time, so two events raised from the same aggregate
  can reach the bus out of order. This interface buys ordering back **per
  key**, and the doc comment is unusually explicit about the price: a
  keyed row that is failing and backing off blocks every later row with the same key until it succeeds
  or exhausts its retries. That is head-of-line blocking by design. Keys must therefore be as **narrow**
  as the requirement really is: one key per aggregate serializes that aggregate only, while a constant
  key serializes the whole outbox.
- **Walkthrough**
  - The summary fixes the usage shape: implement on the event record and
    return something like `"order-1042"` or `$"cart-{CartId}"`.
  - The enforcement paragraph states where ordering lives: the outbox copies the value onto
    the row it writes, and the processor refuses to claim a row while an EARLIER unprocessed,
    non-dead-lettered row carrying the same key exists in the same data source, so ordering holds
    across batches **and** across scaled-out processor replicas, not merely within one batch.
  - `OrderingKey` is `string?` and the nullability is meaningful: returning `null` opts that
    individual event instance out of ordered delivery even though its type implements the interface.
    That is why the framework does an instance-level interface test rather than a type-level flag, and
    the code comment at the copy site says so
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`).
- **Why it's built this way**: ordering is enforced at **claim** time rather than at fetch time, which is
  what makes it survive batching and scale-out
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Claim.cs`).
  Making it opt-in per event keeps the unordered fast path free: a batch containing no keyed row runs the
  plain claim, with no subquery for the optimizer to prove away. The decision is recorded in
  [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html).
- **Where it's used**: [`OutboxMessage`](group-04-events-outbox.md#outboxmessage) copies the key onto the
  row it writes, inside `FromDomainEvent`. [`OutboxProcessor`](group-04-events-outbox.md#outboxprocessor)
  enforces it in two places: `SelectOrderedCandidates` keeps at most one row per key in this cycle's
  candidate set, and `FilterUnblocked` adds the `NOT EXISTS` predicate (the shared `WhereNotBlocked`
  guard in `OutboxProcessor.Fetch.cs`) to the claim update itself, so a second replica racing the same
  key loses on the row rather than on a check made before the race (the guard's `DeadLetteredOn == null`
  conjunct is what lets a dead-lettered predecessor stop blocking). The key-aware fetch,
  `UnblockedCandidates`, applies the same guard to skip blocked rows early, but the claim is what
  enforces the order. The in-process path reads the key too:
  [`InProcessDispatch`](group-04-events-outbox.md#inprocessdispatch) stops dispatching later events of a
  key once an event of that key has failed in the same batch, and hands them to the processor. The storage side is configured on
  [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext): a 200-character
  non-Unicode column (`.../Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs`) and the
  filtered `IX_OutboxMessages_Ordering` index over `(OrderingKey, OccurredOn)`, which stays empty for
  hosts that never declare a key. Covered by `OutboxProcessorOrderingTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Outbox/Processing/OutboxProcessorOrderingTests.cs`)
  and `OutboxMessageTests` (`.../OutboxMessageTests.cs`), and for the in-process hold-back by
  `DomainEventSaveChangesInterceptorPerEventTests` and `InProcessEventBusOutboxTests`.
- **Caveats / not-in-source**: no event in ADC, Store or Helpdesk implements this interface today; the
  only implementors in the workspace are test doubles in MMCA.Common's infrastructure tests
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Outbox/OutboxMessageTests.cs`,
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Interceptors/DomainEventSaveChangesInterceptorOutboxRoutingTests.cs`,
  `.../Interceptors/DomainEventSaveChangesInterceptorPerEventTests.cs` and
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/InProcessEventBusOutboxTests.cs`).
  The capability is shipped and tested, not exercised by an application event. The in-process path compares
  keys only within one save or one published batch: it does not check for an earlier row of the same key
  that a previous save left pending, so the cross-batch guarantee belongs to the processor. Ordering is also **not**
  total under a timestamp tie: the predecessor test is on `OccurredOn` alone, so two rows sharing a key
  and an exact timestamp are ordered within a cycle by `Id` but neither blocks the other in SQL, which
  the code states as a deliberate non-guarantee.

### IRowVersioned
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IRowVersioned.cs` · Level 0 · interface

- **What it is**: a one-member contract for any entity that carries an optimistic-concurrency
  token, exposing `byte[] RowVersion`. Its doc comment states who produces
  the token per engine: a database-generated `rowversion` on SQL Server, a token the audit
  interceptor stamps on PostgreSQL and SQLite.
- **Depends on**: nothing first-party; the property type is BCL `byte[]`, EF Core's native
  `rowversion` shape.
- **Concept introduced, optimistic concurrency as an entity-shape contract.**
  `[Rubric §8, Data Architecture]` (assesses concurrency control on writes) and
  `[Rubric §9, API & Contract Design]` (assesses how a stale-write conflict is surfaced to a client).
  Optimistic concurrency means the database does not lock a row while a user edits it; instead every row
  carries a version token, the client sends back the token it last read, and the `UPDATE` includes it in
  the `WHERE` clause. If someone else changed the row in between, zero rows match, EF Core raises
  `DbUpdateConcurrencyException`, and the API answers it as `412` on an action that carries
  `SupportsIfMatchAttribute` and as `409` on any other. The
  interesting design point is *why the token needs its own interface at all*: the repository's
  aggregate-typed overload `SetOriginalRowVersion(TEntity, byte[])` can only reach the aggregate
  **root**, because `TEntity` is the root type. A child entity edit (a `ProductVariant` under a
  `Product`) would otherwise need a second generic parameter for the child's own identifier type.
  `IRowVersioned` erases that identifier type: the child overload accepts any `IRowVersioned`, so
  child-level edits get the same stale-token protection as the root. The doc comment states this
  rationale and cites [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html).
- **Walkthrough**: one getter, `byte[] RowVersion`, wrapped in a scoped
  `#pragma warning disable CA1819` with the justification that `byte[]` is EF Core's
  native rowversion shape and mirrors `AuditableBaseEntity.RowVersion`. The interface is getter-only:
  the domain never assigns the token, infrastructure does. On SQL Server the database generates it;
  on an engine whose capability is `RowVersionStrategy.ClientStamped` (PostgreSQL, SQLite),
  `AuditSaveChangesInterceptor` writes a fresh `Guid.NewGuid().ToByteArray()` into the `RowVersion`
  property on each tracked save
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/AuditSaveChangesInterceptor.cs`),
  and `EFRepository` re-stamps it the same way for set-based updates that do not set it themselves
  (`.../Persistence/Repositories/EFRepository.cs`).
- **Why it's built this way**: an identifier-type-free contract is the smallest change that lets one
  repository method serve both roots and children; the alternative (a second generic parameter, or a
  non-generic `object` overload) would either leak type parameters through the whole repository surface
  or lose type safety. [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html) records the decision.
- **Where it's used**: implemented by
  [`AuditableBaseEntity<TIdentifierType>`](#auditablebaseentitytidentifiertype)
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`), whose `RowVersion`
  property is a private-set `byte[]` defaulting to `[]`, so every auditable entity (aggregate roots
  **and** their children) satisfies it. Consumed by the two `SetOriginalRowVersion` overloads of
  [`IWriteRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#iwriterepositorytentity-tidentifiertype)
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs`),
  which
  [`IRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#irepositorytentity-tidentifiertype)
  inherits, and implemented in
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFRepository.cs`, which
  casts the child to `object`, walks to
  `Context.Entry(...).Property(nameof(AuditableBaseEntity<>.RowVersion))` and assigns `OriginalValue`;
  the decorator forwards both overloads unchanged (`.../EFRepositoryDecorator.cs`).
- **Caveats / not-in-source**: both `SetOriginalRowVersion` overloads reject a null token outright with
  `ArgumentNullException.ThrowIfNull`, but neither rejects an **empty** array: `[]` is assigned as the
  original value like any other token. Whether an empty token can ever match a real SQL Server
  `rowversion` is not determinable from source here; it is decided by the provider's comparison, not by
  this code.

### ITenantEntity
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/ITenantEntity.cs` · Level 0 · interface

- **What it is**: an opt-in marker plus one property. An entity that carries it belongs to exactly one
  tenant, and every read and write the framework performs on it is scoped to the tenant resolved for
  the current request.
- **Depends on**: nothing first-party; the single member is a `string` getter.
- **Concept introduced, shared-schema multi-tenancy declared in the domain.** `[Rubric §11, Security]`
  (assesses whether one customer's data can be read or written by another) and `[Rubric §8, Data
  Architecture]` (assesses how isolation is expressed in the model rather than remembered by every
  query author). Shared-schema tenancy means all tenants live in the same tables and a discriminator
  column keeps them apart. The risk of that model is a forgotten `WHERE TenantId = ...`, so the
  framework never asks a caller to write one: marking the entity is the whole opt-in, and both sides
  are enforced by infrastructure. `[Rubric §30, Compliance, Privacy & Data Governance]` also applies,
  since tenant boundaries are usually a contractual data-segregation commitment.
- **Walkthrough**: one getter, `string TenantId { get; }`. Four remarks
  paragraphs carry the contract.
  - *Reads*: a named `Tenant` global query filter is applied to every non-owned entity carrying the
    interface, alongside the existing `SoftDelete` filter; named filters compose with AND, so a tenant
    never sees another tenant's rows and never sees soft-deleted ones. When no tenant is resolved the
    filter fails closed and the query sees no tenant-owned rows; a system operation (a processor, a
    seeder, a retention sweep) that must see every tenant declares an all-tenants scope with
    `ITenantContext.SetAllTenants()` (the filter body is
    `IsAllTenantsScope || TenantId == CurrentTenantId`,
    `.../Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs`).
  - *Writes*: the interceptor stamps `TenantId` on insert and refuses a save
    that would write across the boundary, which is why the property is read-only on the domain type
    (the value is not a caller's to choose; EF writes it through the backing field).
  - *A `string` capped at 64 characters*: the identifier arrives from a
    claim, a header, or configuration, all of which are strings, so a stronger domain type would only
    add a conversion at every boundary without adding a guarantee. The cap is enforced at the model
    (`TenantIdMaxLength = 64` at
    `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs`, applied via `IsRequired().HasMaxLength(...).IsUnicode(false)` at
    `.../Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs`).
  - *Marking is not host-gated*: the filter and the interceptor are always
    present, so a marked entity in a scope that resolved no tenant fails closed (unless the scope was
    declared all-tenants it reads no rows and may not write a row that names a tenant, and an
    untenanted insert is refused in either scope). Adopting tenancy is marking entities, calling
    `AddMultiTenancy(configuration)`, and setting `Tenancy:Enabled`.
- **Why it's built this way**: putting the marker in Domain and the enforcement in Infrastructure keeps
  the model framework-free while making isolation impossible to forget, which is the
  [ADR-073](https://ivanball.github.io/docs/adr/073-multi-tenancy-model.html) decision. Splitting read
  enforcement (query filter) from write enforcement (interceptor) is deliberate: the interceptor's doc
  comment notes that a caller who bypasses the filter with EF's parameterless `IgnoreQueryFilters()`
  can read across tenants but still cannot write across them
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/TenantSaveChangesInterceptor.cs`).
  That holds for writes made through `SaveChanges`: a set-based `ExecuteUpdate` or `ExecuteDelete` runs no
  save interceptor, so there the query filter is the only guard.
- **Where it's used**: the read side is
  [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext)`.ApplyTenantFilters`
  (`.../Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs`, called from `OnModelCreating` in
  `ApplicationDbContext.Model.cs` and, for Cosmos, in `CosmosDbContext.cs`), which selects every
  non-owned `ITenantEntity` type, indexes the discriminator on relational engines, widening it to
  `(TenantId, IsDeleted)` when the entity is also auditable, and installs the named filter
  `IsAllTenantsScope || EF.Property<string>(e, "TenantId") == CurrentTenantId` (a scope that resolved no
  tenant therefore reads no tenant-owned rows, and seeing every tenant takes an explicit
  `ITenantContext.SetAllTenants`). The filter-name and property-name constants and the ambient tenant
  values the filter reads all sit on `ApplicationDbContext` itself. The write side is
  [`TenantSaveChangesInterceptor`](group-07-persistence-ef-core.md#tenantsavechangesinterceptor), which
  reads the tenant once per save, walks `ChangeTracker.Entries<ITenantEntity>()` skipping owned types,
  and routes each entry by state; an untenanted insert from an untenanted scope throws
  [`CrossTenantWriteException`](group-07-persistence-ef-core.md#crosstenantwriteexception) rather than
  writing a row nobody can read, and a declared-versus-current mismatch is rejected the same way, as is
  an update or delete of a tenanted row from a scope that has no tenant and was not declared all-tenants.
  The host gate is `AddMultiTenancy`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`) plus
  [`TenancySettings`](group-07-persistence-ef-core.md#tenancysettings) (`Tenancy:Enabled`, declared in
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Tenancy/TenancySettings.cs`; the
  default resolution order is the signed claim only, and header resolution is an explicit opt-in that
  also needs `TrustTenantHeader`). The only entities marked in the workspace apps today are three in
  Helpdesk: the Identity `User`
  (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Domain/Users/User.cs`), `Ticket` and its
  child `TicketComment`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/Ticket.cs` and
  `.../TicketComment.cs`), opted in from `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`; ADC
  and Store carry no `ITenantEntity` today.
- **Caveats / not-in-source**: `Tenancy:Enabled` gates **resolution**, not isolation. The filter and the
  interceptor are always registered; they are inert only for entities that do not carry the marker, and
  for a tenant-owned entity they fail closed when no tenant is resolved: the scope reads no tenant-owned
  rows and an untenanted insert is refused. An untenanted code path (a job, a seeder) that must see every
  tenant opts in explicitly with `ITenantContext.SetAllTenants`, which the filter reads as
  `IsAllTenantsScope`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs`).

### PiiAttribute
> MMCA.Common.Domain · `MMCA.Common.Domain.Attributes` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/PiiAttribute.cs` · Level 0 · class (sealed attribute)

- **What it is**: marks a property as **personally identifiable information** belonging to a data
  subject, and classifies it for log redaction at the same time.
- **Depends on**: `DataClassificationAttribute` and `DataClassification` from
  `Microsoft.Extensions.Compliance.Classification`.
- **Concept introduced, privacy governance reconciled with soft-delete.**
  `[Rubric §30, Compliance, Privacy & Data Governance]` (assesses a PII inventory, retention/erasure,
  and, critically, reconciling soft-delete with right-to-erasure) and
  `[Rubric §13, Observability & Operability]` (keeping PII out of logs). This one small attribute is the
  marker several governance mechanisms read, per its doc comment: (1) an **architecture fitness test**
  asserts that any entity declaring a `[Pii]` property also implements [`IAnonymizable`](#ianonymizable),
  so every data subject's data has a real right-to-erasure path (soft-delete preserves rows, so erasure
  needs a separate anonymize path, the exact §30 red flag this avoids;
  [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)); (2) the audit trail
  records the [`PiiRedactor`](#piiredactor)`.RedactedToken` placeholder (the literal `[REDACTED]`) in
  place of the old and new values of a `[Pii]`-marked member, so the change history never becomes a
  second, unerasable copy of the data subject's PII; (3) further fitness rules check the reverse of (1)
  (a property `Anonymize()` overwrites carries the marker), require a property whose name says it holds
  personal data to carry the marker unless it is allow-listed with a reason, and reconcile every marked
  member with the `PRIVACY.md` inventory in both directions; and (4) **log redaction**: because the
  attribute is a `DataClassificationAttribute`, a marked property logged through a source-generated
  `[LoggerMessage]` method with `[LogProperties]` is emitted as a classified tag that the redaction
  `AddServiceDefaults` enables erases. Mechanisms (1) and (3) are
  `[Rubric §34, Architecture Governance & Documentation]`, rules enforced by executable fitness functions
  rather than prose. Note what is and is not automatic for §13: the remarks state that only
  source-generated logging sees the classification (the project declaring the `[LoggerMessage]` method
  must reference `Microsoft.Extensions.Telemetry.Abstractions` directly, since its generator does not
  flow transitively), and a marked value passed to an ad-hoc `logger.LogInformation("{User}", user)`,
  destructured by a logging library, interpolated into a message or serialized by hand is **not**
  classified and **not** redacted.
- **Walkthrough**: `[AttributeUsage(AttributeTargets.Property, Inherited = true, AllowMultiple =
  false)]` on `sealed class PiiAttribute : DataClassificationAttribute`. The
  constant `TaxonomyName = "MMCA"` names the taxonomy; the parameterless constructor passes
  `PiiClassification` to the base, so `[Pii]` needs no arguments at the use site; and
  `PiiClassification` is the static `DataClassification` value `new(TaxonomyName, "Pii")`. Its
  doc comment gives the host's override: map the classification to a redactor of its
  choice with `AddRedaction(r => r.SetRedactor<TRedactor>(new DataClassificationSet(PiiAttribute.PiiClassification)))`,
  and without such a mapping the service defaults erase it. The summary adds important
  *judgement*: apply only to genuine data-subject PII (an account holder's email/name), **not** to
  public content that merely contains a name (for example a public conference speaker profile, whose
  erasure obligation flows through the linked user account), a nuance that prevents over-tagging.
- **Why it's built this way**: marking PII declaratively at the property lets the erasure fitness
  rules, [`PiiRedactor`](#piiredactor), the audit trail and the logging redactor all find it from one
  declaration; the alternative (a hand-maintained list of which fields are personal) drifts out of
  sync with the model. Deriving from `DataClassificationAttribute` rather than plain `Attribute` is
  what lets the Microsoft compliance redaction pipeline recognize the same marker without a second
  attribute.
- **Where it's used**: applied to properties of the ADC Identity
  [`User`](group-24-identity-module.md#user) aggregate: `Email`, `FirstName`, `LastName`,
  `LinkedSpeakerId`, `LoginProvider`, `ProviderKey`, `AvatarUrl` and the computed `FullName`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`); `User` reaches
  [`IAnonymizable`](#ianonymizable) through [`IErasableUser`](group-08-auth.md#ierasableuser), which
  extends it (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IErasableUser.cs`). `User` is not the only
  marked type: in ADC the marker also sits on `Speaker.Email`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs`),
  `LeaderboardOptIn`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Points/LeaderboardOptIn.cs`), the
  Engagement `Ticket` (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Tickets/Ticket.cs`)
  and `TicketImportRun` (`.../Tickets/TicketImportRun.cs`); in the framework on `RefreshSession`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs`); and in Store on `Customer`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Customers/Customer.cs`), `User`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Users/User.cs`), `ProductReview`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Reviews/ProductReview.cs`) and `Order`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs`). Helpdesk marks `Email` and
  `Name` on its Identity `User`
  (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Domain/Users/User.cs`). The framework
  also marks personal properties of Application records that are not entities:
  [`ServiceAccount`](group-08-auth.md#serviceaccount),
  [`AccessTokenContext`](group-08-auth.md#accesstokencontext),
  [`SignInLinkProfile`](group-08-auth.md#signinlinkprofile),
  [`ViewAsSubject`](group-08-auth.md#viewassubject) and the session record that
  [`RefreshSessionUserDataExportSection`](group-14-module-system-composition.md#refreshsessionuserdataexportsection)
  exports. The log-redaction side is wired by `AddClassifiedLogRedaction`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Logging/LogRedactionExtensions.cs`), which calls
  `EnableRedaction()` and registers `ErasingRedactor` as the fallback redactor. The erasure detection
  lives **once** in the shared `MMCA.Common.Testing.Architecture` package: the
  `EntitiesWithPiiImplementAnonymizable` rule
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Governance.cs`)
  scans every Domain-layer type for a public `[Pii]` property via the `HasPiiProperty` helper (same file), which
  matches by attribute type *name* (`a.GetType().Name == "PiiAttribute"`), not a typed
  `GetCustomAttribute<PiiAttribute>()`, because the rule library does not reference the Domain attribute
  type. The `IAnonymizable` side, by contrast, is matched on the **full** name
  `MMCA.Common.Domain.Interfaces.IAnonymizable` so a same-named local interface cannot satisfy the rule.
  The same name match backs the other rules: `PropertiesOverwrittenByAnonymizeCarryPii`
  (`.../Rules/Governance/ArchitectureRules.Anonymization.cs`), the personal-data naming rule
  (`.../Rules/Governance/ArchitectureRules.PiiMarking.cs`), and the two-way inventory pair
  `PiiMembersHaveInventoryRows` / `PiiInventoryRowsMapToPiiMembers`
  (`.../Rules/Governance/ArchitectureRules.PiiInventory.cs`), which ADC and Store run through
  `PiiInventoryTestsBase`. Each repo then supplies a sealed subclass
  of `PiiConventionTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/PiiConventionTestsBase.cs`)
  that passes its `IArchitectureMap` and may override the inputs of the other facts
  (for example `AnonymizableSamples`, `PersonalDataTypes` and `UnmarkedPersonalDataAllowList`):
  `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/PiiConventionTests.cs` (the
  *scan* is not vacuous there: the framework Domain ships `RefreshSession`, marked `[Pii]` and
  `IAnonymizable`),
  `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Privacy/PiiConventionTests.cs`,
  `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Privacy/PiiConventionTests.cs`, and a
  class in `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`. The
  framework adds an end-to-end companion, `PiiErasureContractFitnessTests`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/PiiErasureContractFitnessTests.cs`),
  which forces a representative `[Pii]`-carrying sample through both halves end to end (recognized by
  [`PiiRedactor`](#piiredactor)`.HasPii`, then erased idempotently via
  [`IAnonymizable`](#ianonymizable)). Two reflective readers exist in shipped Domain and Infrastructure
  code: `PiiRedactor.HasPii` itself (`Attribute.IsDefined(p, typeof(PiiAttribute), inherit: true)`, so an
  override of a marked base property still counts, and over properties of any visibility, a private one
  declared on a base class included,
  `MMCA.Common/Source/Core/MMCA.Common.Domain/Privacy/PiiRedactor.cs`) and
  [`AuditTrailSaveChangesInterceptor`](group-07-persistence-ef-core.md#audittrailsavechangesinterceptor),
  which short-circuits per type with `PiiRedactor.HasPii`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs`),
  caches the per-property verdict (`IsPiiMember`), and writes `PiiRedactor.RedactedToken` into **both**
  the old and new value columns of a change row (the same for a column of an owned value object or
  owned collection item whose owner navigation is marked).
- **Caveats / not-in-source**: the interceptor's per-property check only sees properties EF maps to a
  real CLR member. A shadow property or a field-only navigation has no `PropertyInfo` and therefore
  cannot carry the attribute, so it is never treated as personal data. Log redaction covers
  source-generated logging only (see **Concept introduced** above), so the marker alone does not keep PII
  out of an ad-hoc log call.

### SensitiveAttribute
> MMCA.Common.Domain · `MMCA.Common.Domain.Attributes` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/SensitiveAttribute.cs` · Level 0 · class (sealed attribute)

- **What it is**: marks a property as a **secret or credential** (a hash, a salt, an API key, a
  signing secret) whose value must never be written in readable form to a persisted history such as
  the audit trail.
- **Depends on**: `System.Attribute` (BCL) only.
- **Concept introduced, secrets are not personal data.**
  `[Rubric §30, Compliance, Privacy & Data Governance]` and `[Rubric §13, Observability & Operability]`.
  The doc comment is explicit that this is deliberately NOT a PII marker: a `[Sensitive]` property is not
  data-subject PII, so it does not feed the mechanisms [`PiiAttribute`](#piiattribute) drives. It does
  not make [`PiiRedactor`](#piiredactor)`.HasPii` true, and it does not oblige the entity to implement
  [`IAnonymizable`](#ianonymizable). The audit trail records the redaction placeholder in place of the
  old and new values instead.
- **Walkthrough**:
  `[AttributeUsage(AttributeTargets.Property, Inherited = true, AllowMultiple = false)]`; empty body
  (`sealed class SensitiveAttribute : Attribute;`). Note `Inherited = true`, the same as `PiiAttribute`.
  The password hash and salt of an entity implementing `IAuthUser`, and the two-factor secret and
  recovery-code hashes of one implementing `ITwoFactorUserState`, are treated this way without any
  marker; the attribute is for other secrets the framework cannot recognize.
- **Why it's built this way**: keeping secrets and personal data on separate markers means the
  erasure fitness test does not demand an anonymize path for a signing key, and the audit trail can
  still refuse to persist the secret.
- **Where it's used**: read reflectively by
  [`AuditTrailSaveChangesInterceptor`](group-07-persistence-ef-core.md#audittrailsavechangesinterceptor),
  which collects the per-type set of redacted property names with
  `Attribute.IsDefined(property, typeof(SensitiveAttribute), inherit: true)`
  over properties of any visibility, base classes included
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs`,
  computed once per type and cached). The same redaction rule is documented on `AuditTrailEntry`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailEntry.cs`) and
  exercised in `AuditTrailSaveChangesInterceptorTests`. The fitness rule `AuditedSecretsAreMarked`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.AuditedSecrets.cs`)
  also looks for the marker: a string or byte-array property of any visibility named like a secret on an audited entity must carry `[Sensitive]`
  or `[Pii]`. In the apps it marks `PasswordHash` and `PasswordSalt` on the `User` of ADC, Store and
  Helpdesk, `TwoFactorSecret` on Store's `User`, and `GuestAccessTokenHash` on Store's `Order`.

### IAggregateRoot
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAggregateRoot.cs` · Level 1 · interface

- **What it is**: the contract that marks a type as a DDD aggregate root and exposes the domain events it
  has accumulated for post-persistence dispatch.
- **Depends on**: [`IDomainEvent`](group-04-events-outbox.md#idomainevent) (Level 0).
- **Concept introduced, the Aggregate Root.** `[Rubric §4, DDD]` (aggregates as the sole
  external-change entry point; transactional consistency boundary). An **aggregate root** owns a
  cluster of related objects (the aggregate) and is the *only* entity in that cluster that
  the rest of the system interacts with directly. DDD's rule is: "save or delete as a unit, never
  reference internal entities from outside". By implementing `IAggregateRoot`, a class declares
  itself as that transactional boundary. The doc comment states the
  contract explicitly: aggregates are the only entities that can raise domain events and they define
  the transactional consistency boundary; the infrastructure layer (`DomainEventSaveChangesInterceptor`)
  uses this interface to discover pending events across all tracked aggregates during `SaveChangesAsync`, the
  hook that feeds the [outbox pattern](group-04-events-outbox.md#outboxmessage) ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)).
- **Walkthrough**: three members: `IReadOnlyCollection<IDomainEvent> DomainEvents { get; }`, the pending
  event queue (read-only from outside); `void ClearDomainEvents()`, the wholesale reset, whose doc
  comment notes that the persistence pipeline does not call it; and
  `void RemoveDomainEvents(IEnumerable<IDomainEvent>)`, which removes **only** the events a caller
  captured. That last member exists to fix a real delivery hole, spelled out in its remarks: the
  persistence pipeline captures an aggregate's events before saving and clears them afterwards, so
  clearing wholesale would discard anything a handler raised on the same aggregate during in-process
  dispatch (those events arrive after the capture and would be wiped before any later capture could see
  them, so they would never dispatch and never reach the outbox). `[Rubric §8, Data Architecture]`
  (SaveChanges flow): the sequence is aggregate mutates state, calls the base class's protected
  `AddDomainEvent`, EF saves data and serializes events to the outbox in the same DB transaction, the
  dispatcher runs the in-process handlers of the local events (for immediate reactions that do not need
  the outbox), and the captured events are removed. Inside an open transaction the captured events are
  removed first and the dispatch waits for the commit.
- **Why it's built this way**: the contract offers a read-only view plus the two ways to retire events,
  and deliberately no way to add one. Raising is a `protected` member of the base class, because an event
  states what the aggregate did, so only the aggregate's own behavior can raise events while
  infrastructure retires them after a successful save, preserving the at-least-once outbox contract
  ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)).
- **Where it's used**: implemented by
  [`AuditableAggregateRootEntity<TIdentifierType>`](#auditableaggregaterootentitytidentifiertype)
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs`), which backs it
  with a private `List<IDomainEvent>`, exposes it as `DomainEvents`, implements `ClearDomainEvents` and
  `RemoveDomainEvents` (matching by **reference** equality so two structurally equal events raised
  separately stay two distinct occurrences), and adds the `protected` method `AddDomainEvent`; every
  aggregate in the three consumer apps (ADC, Store, Helpdesk) inherits from that. Discovered by the
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
  during persistence, whose `RemoveCapturedEvents(CapturedState)` helper retires exactly what it captured
  by calling `RemoveDomainEvents` per capture
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`),
  in the synchronous `SavedChanges` path, on the deferred-transaction path, after in-process dispatch and
  again in the `finally` that covers a dispatch failure.

### IAnonymizable
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAnonymizable.cs` · Level 3 · interface

- **What it is**: a single-method contract (`Result Anonymize()`) for aggregates that store
  personal data and must support GDPR/CCPA right-to-erasure.
- **Depends on**: [`Result`](group-01-result-error-handling.md#result) (via
  `MMCA.Common.Shared.Abstractions`).
- **Concept reinforced, reconciling soft-delete with erasure.** `[Rubric §30, Compliance,
  Privacy & Data Governance]` (assesses a real erasure path, not just soft-delete). The doc comment explains the tension: soft-delete ([`IAuditableEntity.IsDeleted`](#iauditableentity))
  hides a row from queries but retains its personal data, so it does not by itself satisfy an erasure
  request. `IAnonymizable` provides the erasure path: an application-layer
  erasure handler loads the aggregate, calls `Anonymize()`, and saves, overwriting PII fields with
  non-identifying placeholders **in place** rather than hard-deleting, so foreign keys
  and the audit trail survive. The row stays; the person's data is gone. This is the second half of the
  [`PiiAttribute`](#piiattribute) story ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)): `[Pii]` marks *what* is PII; `IAnonymizable` defines
  *how* it is erased. `[Rubric §34, Architecture Governance & Documentation]`: an architecture rule
  asserts that any Domain type with a `[Pii]` property implements `IAnonymizable`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Governance.cs`),
  enforcing the contract executably rather than by review.
- **Walkthrough**: `Anonymize()`: a `Result` return type (not `void`) because anonymization
  can fail, and the doc comment describes the failure case as "a failure describing why anonymization
  could not be applied". The summary mandates **idempotency**: calling
  `Anonymize()` on an already-anonymized entity must be a no-op returning success, important under
  at-least-once erasure-event delivery. The remarks add the storage guidance: fields that
  must remain retrievable after erasure are persisted through the AES-256-GCM
  [`EncryptedStringConverter`](group-07-persistence-ef-core.md#encryptedstringconverter);
  fields that need not survive are overwritten with placeholders inside `Anonymize()`.
- **Why it's built this way**: making erasure a one-method contract keeps the *policy* (which fields,
  what placeholders) inside the aggregate that owns the data, while the *trigger* lives in an
  application handler, and the `[Pii]` implies `IAnonymizable` fitness rule guarantees no PII-holding
  entity silently lacks an erasure path ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)).
- **Where it's used**: satisfied by the ADC Identity [`User`](group-24-identity-module.md#user)
  aggregate, which holds `[Pii]` properties such as `Email`/`FirstName`/`LastName`/`AvatarUrl`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`) and declares
  [`IErasableUser`](group-08-auth.md#ierasableuser), which extends `IAnonymizable`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IErasableUser.cs`); `User` keeps the inherited
  soft-delete, which raises no domain event, and the erasure is announced by the `UserDeleted`
  integration event, which the aggregate raises when `DeleteUserHandler` calls its `AnnounceErasure`
  method. The implementation is `User.Anonymize`. `User` is one implementor among several: in ADC also
  `Speaker` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs`), the
  Engagement `Ticket`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Tickets/Ticket.cs`), `LeaderboardOptIn`
  (`.../Points/LeaderboardOptIn.cs`) and `TicketImportRun` (`.../Tickets/TicketImportRun.cs`); in the
  framework `RefreshSession` (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs`); and
  in Store `Customer`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Customers/Customer.cs`),
  `ProductReview`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Reviews/ProductReview.cs`), `Order`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs`) and, through
  `IErasableUser`, Store's `User`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Users/User.cs`). Helpdesk's Identity
  `User` implements the interface directly
  (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Domain/Users/User.cs`). Enforced by
  `PiiConventionTests` (G25), and exercised together with [`PiiRedactor`](#piiredactor) by
  `PiiErasureContractFitnessTests`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/PiiErasureContractFitnessTests.cs`).

### IReactivatable
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IReactivatable.cs` · Level 3 · interface

- **What it is**: a single-method contract (`Result Reactivate()`) that a soft-deletable entity
  implements to publish that it may be brought back into the visible set (BR-135).
- **Depends on**: [`Result`](group-01-result-error-handling.md#result) (via
  `MMCA.Common.Shared.Abstractions`).
- **Concept introduced, capability opt-in over base-class inheritance.** `[Rubric §4, DDD]` (assesses
  whether the model expresses business rules rather than technical convenience) and `[Rubric §1,
  SOLID]` (interface segregation: a capability nobody needs is not forced on every entity). The
  mechanism is a deliberate visibility choice, and the doc comment states it: `AuditableBaseEntity.Undelete()` is `protected`, not public
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`), so reversing a
  soft delete is a decision each entity makes for itself. Implementing this interface is how an entity
  publishes that decision, typically as the one-liner `public Result Reactivate() => Undelete();`. The
  contrast with soft-delete is the teaching point: **every** auditable entity can be deleted, but only
  the ones that say so can come back.
- **Walkthrough**
  - `Reactivate()` returns `Result`, not `void`, because the operation has a real failure mode: the
    entity is not deleted. The base `Undelete()` supplies exactly that guard, returning
    `Error.Invariant("Entity.NotDeleted", ...)` when `IsDeleted` is already `false` and flipping the flag
    and returning success otherwise. The audit interceptor clears `DeletedOn`/`DeletedBy` on the next
    save.
  - The second paragraph of the doc records the constraint that gives the interface teeth: the aggregate
    helper
    [`AuditableAggregateRootEntity<TIdentifierType>`](#auditableaggregaterootentitytidentifiertype)`.RestoreChild<TChild, TChildId>`
    constrains its child to `where TChild : AuditableBaseEntity<TChildId>, IReactivatable`
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs`). A child that
    does not implement the interface simply cannot be passed to the helper: resurrection is a business
    decision per entity, not a capability the base class hands out to every soft-deletable row. The
    generic restore of a whole aggregate carries the same constraint:
    [`RestoreEntityHandler<TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#restoreentityhandlertentity-tidentifiertype),
    its `AddEntityRestore` registration and
    [`RemovedEntityControllerBase<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#removedentitycontrollerbasetentity-tentitydto-tidentifiertype)
    accept only an aggregate root that implements `IReactivatable`.
- **Why it's built this way**: `RestoreChild` shows the payoff. It checks only the framework-level rule
  ("this candidate is soft-deleted"), delegates the entity's own rule to `child.Reactivate()` and
  propagates its failure verbatim, then re-adds the child to the aggregate's collection only when it is
  not already there, because a caller who resolved the child through an `ignoreQueryFilters` read holds
  an instance the loaded collection never contained. Ownership checks and field re-validation stay in the
  calling aggregate method, which runs them BEFORE the helper so a rejected restore leaves the child
  untouched and still deleted. Soft-delete as the default deletion model, and undelete (BR-135) as one of
  its motivations, is recorded in
  [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html).
- **Where it's used**: five ADC Conference child entities implement it, each as the one-line delegation
  to `Undelete()`: [`Room`](group-17-conference-domain.md#room)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Room.cs`),
  [`EventSpeaker`](group-17-conference-domain.md#eventspeaker) (`.../Events/EventSpeaker.cs`),
  [`SessionSpeaker`](group-17-conference-domain.md#sessionspeaker) (`.../Sessions/SessionSpeaker.cs`),
  [`SessionCategoryItem`](group-17-conference-domain.md#sessioncategoryitem)
  (`.../Sessions/SessionCategoryItem.cs`), and
  [`SpeakerCategoryItem`](group-17-conference-domain.md#speakercategoryitem)
  (`.../Speakers/SpeakerCategoryItem.cs`). No app registers the generic aggregate restore. The helper
  path is covered by `AuditableAggregateRootEntityTests`, which defines its own reactivatable child
  double
  (`MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Entities/AuditableAggregateRootEntityTests.cs`).
- **Caveats / not-in-source**: nothing stops an implementer from writing a `Reactivate()` that does not
  call `Undelete()`. The interface constrains the shape (a parameterless member returning `Result`), not
  the implementation; no fitness test asserts the delegation. A public `Reactivate` method alone is not
  the opt-in either: ADC's `UserSessionBookmark`, `SessionQuestionUpvote`, `LivePollVote` and
  `LeaderboardOptIn`, and Store's `User` and `ShoppingCart`, each have one without implementing the
  interface, and their own module's code calls it directly.

### ValueObject
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/ValueObject.cs` · Level 0 · record

- **What it is**: the abstract base for the value-object family, declared as a single line:
  `public abstract record ValueObject;`.
- **Depends on**: nothing first-party. Not even a namespace import: the file is a namespace
  declaration, a doc comment, and the type.
- **Concept introduced, the Value Object.** `[Rubric §4, Domain-Driven Design]` (assesses whether the
  model mirrors the business: aggregates, value objects, ubiquitous language, immutability). A
  **value object** models a concept with **no identity**: two `Money(10, USD)` instances are equal
  because their *values* are equal, not because they are the same row. By inheriting from `record`,
  every value object gets compiler-generated **structural equality** (`Equals` / `GetHashCode` over
  all declared properties) plus non-destructive `with` copies for free (a `with` can only change a
  property that declares `init`); the doc comment states the structural equality half of that rationale. This is the cheapest possible base: it adds a
  *type* (so code and fitness tests can say "this is a value object") without adding a single member.
- **Walkthrough**: there are no members. The whole contract is "be a record, be abstract, be named
  `ValueObject`". All the work happens in the derived types below.
- **Why it's built this way**: using C#'s `record` for value-object semantics avoids hand-writing
  equality, a classic DDD chore and bug source. The base type exists so the *family* is nameable and
  enforceable, not for shared behaviour. `[Rubric §34, Architecture Governance]` (assesses whether rules
  are executable rather than aspirational): the family is policed by the fitness rule
  `ArchitectureRules.ValueObjectsAreImmutableSealedInShared`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Immutability.cs`),
  driven from `ImmutabilityTestsBase.ValueObjects_ShouldBe_ImmutableSealedAndInShared`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/ImmutabilityTestsBase.cs`),
  which every repo subclasses. That rule is why every derivative below is sealed and lives in the Shared
  layer: it checks exactly three things, sealed, Shared-layer assembly and no public mutable setter, and
  names no `record` (each derivative is a `sealed record` by choice).
- **Where it's used**: base of [`Address`](#address), [`Currency`](#currency), [`Email`](#email) and
  [`Money`](#money), the four derivatives in Common
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Address.cs`,
  `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Email.cs`,
  `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Currency.cs`,
  `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Money.cs`). Store adds four more in
  its Shared projects: `RatingSummary` and `VariantDiscount`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/`), and `Shipment` and
  `ShippingLabel` (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/Orders/`). Each of Common's
  four has a private constructor and a static factory returning
  [`Result<T>`](group-01-result-error-handling.md#result), so `new` cannot bypass the checks from
  application code. A `with` expression still can on `Money` (`Amount`, `Currency`) and `Currency`
  (`Code`), whose properties are public `init`; `Address` and `Email` are getter-only. Note the
  deliberate non-member:
  [`Enumeration<TEnumeration>`](#enumerationtenumeration) does **not** derive from `ValueObject`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Enumeration.cs` explains why): deriving would
  pin every concrete enumeration to the Shared layer and to `sealed`, which is not where a consumer
  declares a per-module set. The rule does not forbid the static-member idiom that type exists for.
- **Caveats / not-in-source**: equality is purely structural; if a future value object held a mutable
  collection, record equality would compare references, not contents. None of the current ones do.

### UsPostalRegion
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Contact` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/UsPostalRegions.cs` · Level 0 · record (sealed)

- **What it is**: one United States postal region as a two-field positional record,
  `public sealed record UsPostalRegion(string Code, string Name);`: the
  two-letter USPS code (`"GA"`) and the region's name (`"Georgia"`), per the parameter docs.
- **Depends on**: nothing first-party. It is declared in the same file as its catalog,
  [`UsPostalRegions`](#uspostalregions), after that class closes.
- **Concept introduced**: none new. It is a plain data row, not a [`ValueObject`](#valueobject): it
  has no factory and no invariant, because every instance that exists is one of the fixed entries the
  catalog constructs. Being a `record` still gives it structural equality and a readable
  `ToString()` for free.
- **Walkthrough**: no members beyond the two positional properties `Code` and `Name`.
- **Why it's built this way**: a picker needs both the value to store (the code) and the text to show
  (the name), so the catalog exposes pairs rather than two parallel lists that could fall out of step.
- **Where it's used**: only as the element type of `UsPostalRegions.All`;
  no first-party code outside the defining file names the type. Consumers iterate it indirectly, for
  example Store's checkout state picker
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Checkout/Checkout.razor`).
- **Caveats / not-in-source**: `Code` and `Name` are unvalidated strings, so nothing stops code
  outside the catalog from constructing a `UsPostalRegion("ZZ", "Nowhere")`; membership checks go
  through [`UsPostalRegions.IsKnownCode`](#uspostalregions), never through the record.

### BaseEntity<TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.Entities` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/BaseEntity.cs` · Level 1 · class (abstract)

- **What it is**: the concrete root of the entity hierarchy. It implements
  [`IBaseEntity<TIdentifierType>`](#ibaseentitytidentifiertype) with a single `required init` `Id` and
  supplies **identity equality** (`==`, `!=`, `Equals`, `GetHashCode`) for every entity in the three
  consumer apps.
- **Depends on**: [`IBaseEntity<TIdentifierType>`](#ibaseentitytidentifiertype) (Level 0). Externals
  are BCL only: `EqualityComparer<T>`, `HashCode`, and `SuppressMessageAttribute`.
- **Concept introduced, entity identity equality.** `[Rubric §4, Domain-Driven Design]` (assesses whether
  the model distinguishes entities from value objects: an entity is defined by its identifier over time,
  a value object by its contents). The contrast with [`ValueObject`](#valueobject) is the whole point:
  value objects compare by value, entities compare by id. The class states it in the remarks: two
  instances are equal when they are the same concrete type and carry the same **assigned** `Id`, so the
  same row loaded twice through two different contexts compares equal instead of answering the reference
  comparison the CLR would give by default.
  <br>The second half of the concept is **transience**. An entity whose `Id` is still the identifier
  type's default (zero for an `int` alias, `null` for a reference alias) has not been identified yet,
  which is exactly the state of an [`IdValueGeneratedAttribute`](#idvaluegeneratedattribute) entity
  before the database stamps its key. Two such instances are equal only when they are the same
  reference, because a default id means "not identified yet", not
  "identified as zero".
  <br>`[Rubric §1, SOLID]` (assesses substitutability among other things): the type guard
  `other.GetType() == GetType()` is what keeps the equality contract symmetric
  under inheritance. A derived entity never compares equal to its base or to a sibling type.
  `[Rubric §15, Best Practices & Code Quality]` (assesses whether analyzer suppressions are scoped
  and justified rather than blanket): the one suppression here, S3875 on `operator ==`, carries a paragraph of justification explaining why the rule's own escape
  hatch (`IEquatable<T>`) is deliberately not taken.
- **Walkthrough**
  - `public required TIdentifierType Id { get; init; }`: `required` means a
    factory method cannot forget to set it; `init` means nothing can change it afterwards. Both
    construction paths land here, an application factory setting the value explicitly and EF Core
    materializing an existing row.
  - `operator ==` / `operator !=`: the `==` operator
    treats `null` as equal only to `null` and otherwise delegates straight to `Equals`, so there is
    exactly one equality implementation rather than two that can drift.
  - `Equals(object?)`: five conjoined guards after the reference check, the
    type is `BaseEntity<TIdentifierType>`, the concrete types match, **both** ids are assigned (two
    separate `HasAssignedId` calls), and the ids compare equal under
    `EqualityComparer<TIdentifierType>.Default`.
  - `GetHashCode()`: `HashCode.Combine(GetType(), Id)`, matching `Equals` for
    any entity that already has an id.
  - `HasAssignedId(TIdentifierType id)`: the private test, expressed as
    "not equal to `default`" through the default comparer so it handles both shapes an identifier
    alias can take (zero for an integer key, `null` for a reference key).
- **Why it's built this way**: the class deliberately does **not** implement `IEquatable<T>`. An unsealed `IEquatable<T>` breaks the equality contract for subclasses
  (Sonar S4035), so equality is provided through the type-guarded `object.Equals` override instead,
  and a sealed derived entity may layer a strongly-typed `IEquatable<TSelf>` on top. The same
  trade-off is documented for the same reason on
  [`Enumeration<TEnumeration>`](#enumerationtenumeration) and
  [`RoleValue`](group-08-auth.md#rolevalue).
- **Where it's used**: base of [`AuditableBaseEntity<TIdentifierType>`](#auditablebaseentitytidentifiertype)
  and, transitively, of [`AuditableAggregateRootEntity<TIdentifierType>`](#auditableaggregaterootentitytidentifiertype);
  every domain entity in MMCA.ADC, MMCA.Store, and MMCA.Helpdesk inherits from one of those two.
  The aggregate helpers
  [`AuditableAggregateRootEntity<TIdentifierType>.GetChildOrNotFound`](#auditableaggregaterootentitytidentifiertype)
  and `RestoreChild` do **not** go through this equality: their in-memory child lookups compare raw
  ids with `Id.Equals`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs`), so neither the type guard nor the assigned-id guard applies there.
- **Caveats / not-in-source**: the hash **changes** when a database-generated key is stamped, so an `[IdValueGenerated]` entity must not be put into a `HashSet<T>` or
  used as a dictionary key before the save that assigns its id, or it becomes unfindable in its own
  collection afterwards. Code that has to track pre-save instances keys them by reference instead:
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
  builds its exclusion set with `ReferenceEqualityComparer.Instance`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`),
  and `RemoveDomainEvents` does the same
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs`).

### UsPostalRegions
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Contact` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/UsPostalRegions.cs` · Level 1 · class (static, partial)

- **What it is**: the static catalog of United States postal regions by USPS code (the 50 states,
  the District of Columbia, the five inhabited territories AS, GU, MP, PR, VI and the three military
  regions AA, AE, AP), plus three lookups over it: `IsKnownCode`, `ToCode` and `IsValidZipCode`.
- **Depends on**: [`UsPostalRegion`](#uspostalregion) (Level 0). Externals are BCL only:
  `System.Collections.Frozen` and `System.Text.RegularExpressions`.
- **Concept introduced, one reference list shared by client and server.** `[Rubric §3, Clean
  Architecture]` (assesses whether code sits in the layer that lets every consumer reach it without
  inverting a dependency): the class lives in Shared precisely so a UI's state picker and the
  server's validation accept exactly the same codes. A Blazor page and a
  FluentValidation rule read one list, so the picker can never offer a value the server then rejects.
  `[Rubric §15, Best Practices & Code Quality]` (assesses idiomatic, modern-language use): the lookup
  tables are `FrozenSet` / `FrozenDictionary` (read-optimized, built once) and the ZIP pattern is a
  source-generated `[GeneratedRegex]` with a match timeout.
- **Walkthrough**
  - `All`: an `IReadOnlyList<UsPostalRegion>` collection expression in
    display order, states and DC first (alphabetical by name, with DC placed among them), then the
    territories, then the military regions. 59 entries in total, which the
    test pins as "50 states + DC + 5 territories + 3 military regions"
    (`MMCA.Common/Tests/Core/MMCA.Common.Shared.Tests/ValueObjects/Contact/UsPostalRegionsTests.cs`).
  - `Codes` and `CodesByName`: private
    frozen lookups built from `All`, both with `StringComparer.OrdinalIgnoreCase`.
  - `IsKnownCode(string?)`: `false` for `null`, otherwise a trimmed,
    case-insensitive membership test, so `"ga"` and `" AE "` are both known.
  - `ToCode(string?)`: normalizes either shape to the upper-case code.
    Blank input returns `null`; a code is upper-cased; a full name (`"Georgia"`) is mapped through
    `CodesByName`; anything else returns `null`. The doc comment names the case it serves: an address
    saved as a full state name before a picker existed.
  - `IsValidZipCode(string?)`: a trimmed match against
    `^[0-9]{5}(-[0-9]{4})?$`, that is five ASCII digits or ZIP+4. The character class is `[0-9]` rather than `\d` on purpose: .NET's
    `\d` matches every Unicode decimal digit, so Arabic-Indic or full-width digits would otherwise
    pass. The regex is `CultureInvariant | ExplicitCapture` with
    `matchTimeoutMilliseconds: 100`.
- **Why it's built this way**: the region list is fixed reference data, so a static catalog with
  frozen lookups beats a database table or a configuration section: it costs nothing at runtime,
  needs no I/O, and is available identically in WebAssembly, MAUI and the server. Keeping it apart
  from [`Address`](#address) is deliberate: `Address` accepts international formats, and US-specific
  rules are opt-in through the rule classes
  [`UsStateRules<T>`](group-06-validation.md#usstaterulest) and
  [`UsZipCodeRules<T>`](group-06-validation.md#uszipcoderulest) (a required city is a plain
  `RequiredStringRules<T>`), whose remarks state that an app
  composes them under whatever country condition it applies, because the rules do not check the
  country
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/UsAddressValidationRules.cs`).
- **Where it's used**: in Common, [`UsStateRules<T>`](group-06-validation.md#usstaterulest) calls
  `.Must(UsPostalRegions.IsKnownCode)` and [`UsZipCodeRules<T>`](group-06-validation.md#uszipcoderulest)
  calls `.Must(UsPostalRegions.IsValidZipCode)`. In Store, the checkout request validator includes those
  two rule classes when the country is the United States
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Checkout/CheckoutDeliveryRequestValidator.cs`);
  the checkout and profile pages render `All` as the state picker
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Checkout/Checkout.razor`,
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.UI/Pages/Users/Profile/Profile.razor`); the
  checkout page's code-behind also calls `IsValidZipCode` for its ZIP field; the checkout form model normalizes a stored state with `ToCode` before binding it and calls `IsKnownCode`
  and `IsValidZipCode` to decide whether the address is complete
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Checkout/AddressFormModel.cs`); and the
  checkout mapper calls `ToCode` for a US address
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Checkout/CheckoutDeliveryMapper.cs`).
  Covered by [`UsPostalRegionsTests`](group-29-testing-infrastructure.md#per-project-test-rollup) and
  [`UsAddressValidationRulesTests`](group-29-testing-infrastructure.md#per-project-test-rollup).
- **Caveats / not-in-source**: the list covers USPS regions only and carries no country; deciding that an
  address is a US one is the caller's job. The freely associated states that also take USPS codes (for
  example the Marshall Islands) are not in the list.

### PiiRedactor
> MMCA.Common.Domain · `MMCA.Common.Domain.Privacy` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Privacy/PiiRedactor.cs` · Level 1 · class (static)

- **What it is**: a small static helper that answers one question for the
  [`PiiAttribute`](#piiattribute) contract, "does this type carry personal data?", and owns the
  placeholder written in place of a masked value. It has exactly two public
  members: the `RedactedToken` constant and `HasPii(Type)`.
- **Depends on**: [`PiiAttribute`](#piiattribute) (the marker it reads); BCL
  only (`System.Reflection`, `System.Collections.Concurrent`).
- **Concept introduced, value-erasing PII masking in the change history.** `[Rubric §30, Compliance, Privacy & Data Governance]` (assesses keeping personal data out of operational records through a real data-minimization control, not just an
  intent). Masking is deliberately **value-erasing** rather than truncating or hashing: even a value's length or hash can leak information about a data subject,
  so a masked value is replaced wholesale with `RedactedToken`. This is the record-side counterpart
  to [`IAnonymizable`](#ianonymizable)'s storage-side erasure: together they are the two halves of the
  §30/[ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html) story (`[Pii]`
  says *what* is personal; `PiiRedactor` lets the audit trail keep it out of its change rows;
  `IAnonymizable` erases it from *storage*).
- **Walkthrough**
  - `RedactedToken`: the public `const string = "[REDACTED]"` substituted for
    every masked value, so the audit trail and its tests assert against one constant.
  - `Cache`: a private `ConcurrentDictionary<Type, bool>` holding the per-type
    answer, so asking on a hot save path costs one dictionary read.
  - `HasPii(Type)`: throws on a null `type`, then `Cache.GetOrAdd` runs a `static` lambda over
    `DeclaredProperties(t)` and returns whether any is not an indexer and carries the
    marker via `Attribute.IsDefined(p, typeof(PiiAttribute), inherit: true)`. The static
    `Attribute.IsDefined` is used rather than the `PropertyInfo` instance method because the instance
    method ignores `inherit` for properties, while the static one walks an override back to its base
    declaration: a derived type that overrides a `[Pii]` property without repeating the marker still
    counts (asserted at `MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Privacy/PiiRedactorTests.cs`).
    This matches [`PiiAttribute`](#piiattribute)'s `Inherited = true`
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/PiiAttribute.cs`), and
    `AuditTrailSaveChangesInterceptor` resolves the per-property marker the same way.
  - `DeclaredProperties(Type)`: a private iterator that yields every readable instance property a type
    and its base classes declare, level by level, whatever the visibility. An internal property can be a
    mapped column, and so can a private one declared on a base class, which no single reflection call on
    the derived type reports (`PiiRedactorTests` covers internal, private and inherited private
    markers).
- **Why it's built this way**: a `static` pure helper has no DI dependency, so it can be called from
  any layer without wiring. Per-type caching keeps the save path cheap; value-erasure (over
  truncation/hashing) is the conservative §30 choice; and one named constant plus one named check
  make the redaction policy auditable in one place ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)).
- **Where it's used**: both members have a production consumer.
  [`AuditTrailSaveChangesInterceptor`](group-07-persistence-ef-core.md#audittrailsavechangesinterceptor)
  calls `HasPii` for each changed entry, for each owned target, and to decide whether an owned item's key
  may be shown in the clear
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs`)
  and writes `RedactedToken` into both the `OldValue` and `NewValue` columns of a redacted property's
  change row; per the type's own summary that covers a [`PiiAttribute`](#piiattribute) or
  [`SensitiveAttribute`](#sensitiveattribute) property. That is how the change history avoids becoming a
  second copy of personal data ([ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html)); the
  behavior is asserted in `AuditTrailSaveChangesInterceptorTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/AuditTrail/AuditTrailSaveChangesInterceptorTests.cs`),
  `AuditTrailOwnedAndTwoFactorRedactionTests` (same folder) and `AuditTrailNonPublicRedactionTests`
  (its `Redaction` subfolder). It is unit-verified by
  `PiiRedactorTests` (G25), and the [`IAnonymizable`](#ianonymizable) composition is exercised by
  `PiiErasureContractFitnessTests`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/PiiErasureContractFitnessTests.cs`).
- **Caveats / not-in-source**: there is no general-purpose object redaction API: the type answers a
  per-type yes/no and supplies the token, and masking an individual value is the caller's job (today only
  the audit trail). `PiiRedactorTests` pins the public surface to exactly `HasPii` and `RedactedToken`.
  Readable, non-indexer instance properties of any visibility are inspected; fields and static properties
  are ignored. `HasPii` looks only at [`PiiAttribute`](#piiattribute): a type whose only marked member is
  [`SensitiveAttribute`](#sensitiveattribute) answers `false`.

### EntityTypeExtensions
> MMCA.Common.Domain · `MMCA.Common.Domain.Extensions` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Extensions/EntityTypeExtensions.cs` · Level 2 · class (static, extension block)

- **What it is**: a static class that extends `System.Type` with the computed property
  `IsIdValueGenerated`, answering "does this entity let the database assign its key?", plus the id
  reconciliation helpers built on it: `TryResolveId` and `TryResolveImportedId`, each with a value-type
  generic and a `string` overload and both funnelling into one private `TryResolve`, and
  `ResolveIdOrNewGuid`.
- **Depends on**: [`IdValueGeneratedAttribute`](#idvaluegeneratedattribute) (Level 0),
  [`Error`](group-01-result-error-handling.md#error) (the failure the `Try*` methods report), and
  `System.Reflection`, `System.Collections.Concurrent` and `System.Diagnostics.CodeAnalysis` from the
  BCL.
- **Concept reinforced, C# `extension(T)` members.** The `extension(Type entityType)` block is a C# extension-member block; here it is used to hang a **property** (not a method) off a type
  the framework does not own, so call sites read `typeof(Ticket).IsIdValueGenerated` rather than
  `EntityTypeExtensions.IsIdValueGenerated(typeof(Ticket))`. `[Rubric §8, Data Architecture]`
  (assesses whether key-generation strategy is a deliberate, declared decision rather than an
  accident of configuration): the strategy is declared once, as an attribute on the entity, and this
  property is the single reader of that declaration. `[Rubric §15, Best Practices & Code Quality]`: the reflection
  call lives in exactly one place, so a change in how the strategy is declared is a one-file change.
- **Walkthrough**: the property is one expression-bodied member that evaluates
  `type.GetCustomAttribute<IdValueGeneratedAttribute>() is not null` through
  `IdValueGeneratedCache.GetOrAdd`, so the answer is cached per type in a static
  `ConcurrentDictionary<Type, bool>`, because the attribute lookup
  allocates and factories ask on every create. The doc comment states the intended caller, a factory method deciding at runtime
  whether to assign an explicit id or pass `default`.
  <br>The reconciliation helpers turn a factory's optional `id` argument into the key to assign,
  under two policies named by the method. `TryResolveId` ignores a
  supplied id for a generated type and requires one otherwise; `TryResolveImportedId` lets a supplied
  id win even for a generated type (an imported row keeps its external key). Both go through
  `TryResolve`, which returns `true` with the supplied id when `hasId && (suppliedIdWins ||
  !generated)`, `true` with `default` for a generated type, and otherwise `false` with
  `Error.Invariant(code: "Entity.Id.Required", ...)` targeting `"Id"`, so a missing required id is a failure value, not a throw.
  `ResolveIdOrNewGuid` is the client-assigned Guid case and cannot fail: the supplied id, else
  `Guid.Empty` for a generated type, else `Guid.NewGuid()`.
- **Why it's built this way**: a factory cannot ask EF Core what the key strategy is (the Domain
  layer sits below Infrastructure and has no `DbContext`), so the declaration has to live on the
  domain type itself. An attribute plus a reflection reader keeps the Domain layer self-contained
  and keeps the strategy visible on the entity where a reader of the code will look for it.
- **Where it's used**: Helpdesk's two Tickets factories, `Ticket` and `TicketComment`, read the property
  directly, as in `bool isIdValueGenerated = typeof(Ticket).IsIdValueGenerated;`, immediately before
  building the entity
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/Ticket.cs`), while Store's
  factories go through the `TryResolveId` reconciliation instead
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/OrderLine.cs`,
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Customers/Customer.cs`). In Common the
  property is also read by each data-source engine's `ApplyKeyAndTableMapping`, which on the relational
  engines maps the key as `ValueGeneratedOnAdd()` or `ValueGeneratedNever()` accordingly (for example
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/SQLServerDataSourceEngine.cs`)
  and on Cosmos refuses a marked entity. In Store ten domain files call `TryResolveId`, the `OrderLine`
  and `Customer` factories above among them, and `CatalogModuleDbSeeder` reads the property directly
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Infrastructure/Persistence/DbContexts/Seeding/CatalogModuleDbSeeder.cs`). ADC's Conference factories use all three helpers:
  `TryResolveId` in most of them (for example
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs`),
  `TryResolveImportedId` in `Category` and `CategoryItem`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/Category.cs`,
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/CategoryItem.cs`), and
  `ResolveIdOrNewGuid` in `Speaker`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs`). Common's own
  source declares the helpers but calls none of them. Covered by `EntityTypeExtensionsTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Extensions/EntityTypeExtensionsTests.cs`) and, for
  the reconciliation, `EntityTypeIdResolutionTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Extensions/EntityTypeIdResolutionTests.cs`).

### Address
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Contact` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Address.cs` · Level 3 · record (sealed)

- **What it is**: an immutable value object for a postal address. `AddressLine1` is required; the
  remaining five fields (`AddressLine2`, `City`, `State`, `ZipCode`, `Country`) are nullable to
  accommodate international formats. Every field has a maximum length.
- **Depends on**: [`AddressInvariants`](#addressinvariants) (mutual, see the cycle note),
  [`Result`](group-01-result-error-handling.md#result), [`ValueObject`](#valueobject), plus
  `System.Runtime.Serialization` and `System.Text.Json.Serialization` from the BCL.
- **Concept introduced, the value-object factory method returning `Result<T>`.** `[Rubric §4,
  Domain-Driven Design]` (value objects with enforced invariants) and `[Rubric §15, Best Practices &
  Code Quality]` (unconstructable invalid state). The pattern: the constructor is `private`, so nothing outside the type can call `new Address(...)`. The only public entry
  point is `static Result<Address> Create(...)`. Pass the invariants and you get
  `Result.Success(new Address(...))`; fail and you get `Result.Failure<Address>(result.Errors)`. An
  *invalid `Address` cannot be built through the public API*. The `[JsonConstructor]` on the private constructor is the one sanctioned exception: `System.Text.Json` builds an `Address` through it and it runs
  no check, so an address in a request body is checked afterwards, by
  [`AddressValidator`](group-06-validation.md#addressvalidator) and by
  `AddressInvariants.EnsureAddressIsValid` in the aggregate. `[DataContract]` plus
  `[DataMember(Order = 1..6)]` on each property pin the wire shape and
  field order for the XML formatter, so the contract stays stable across releases. `[Rubric §9, API &
  Contract Design]`.
- **Documented cycle, `Address` and `AddressInvariants`.** Both types sit at Level 3 in the same strongly
  connected component. `Address.Create` calls `AddressInvariants.EnsureFieldsAreValid`, while
  `AddressInvariants.EnsureAddressIsValid` takes an `Address?` parameter. This is deliberate: the
  invariant helper is the canonical home for the constraints (max-length constants, error codes), the
  value object owns construction. Because each references the other, the levelling algorithm assigns them
  the same level rather than an impossible ordering. `[Rubric §2, Design Patterns]` (mutual delegation is
  acceptable here; neither type owns the other's core identity).
- **Walkthrough**
  - `Create(...)`: passes the six fields to `AddressInvariants.EnsureFieldsAreValid`, then
    returns `Result.Failure<Address>(result.Errors)` on failure. That check requires
    `AddressLine1` and limits the length of all six fields, and it reports every violated rule, not
    only the first one.
  - `ToString()`: joins the non-empty parts with `", "` via
    `string.Join` + `Where(part => !string.IsNullOrEmpty(part))`, producing a single human-readable
    line.
- **Why it's built this way**: EF Core stores `Address` as an **owned type** via `OwnsOne`, stated in
  the remarks and done for real in
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Infrastructure/Persistence/EntityConfiguration/CustomerConfiguration.cs`,
  which flattens the six properties into `AddressLine1`, `AddressLine2`, `AddressCity`,
  `AddressState`, `AddressZipCode`, `AddressCountry` columns on the `Customer` table rather than a
  child table. Owned types have value semantics at the persistence level, which is exactly the
  domain semantic.
- **Where it's used**: the Store Identity `Customer` aggregate owns one (configuration cited above, a
  single call with no per-column overrides to Common's `OwnsAddress`, where every `HasMaxLength` reads an
  `AddressInvariants` constant,
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeBuilderExtensions.cs`);
  [`RegisterRequest`](group-08-auth.md#registerrequest) carries an optional `Address? Address = null`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Requests/RegisterRequest.cs`); the
  [`AddressLine1Rules<T>`](group-06-validation.md#addressline1rulest-addressline2rulest-cityrulest-countryrulest)
  family and [`AddressValidator`](group-06-validation.md#addressvalidator) validate the request-side
  shape.

### AddressInvariants
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Contact` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/AddressInvariants.cs` · Level 3 · class (static)

- **What it is**: a static helper holding the address field **max-length constants** (shared by EF
  configurations, FluentValidation validators and form fields) plus three invariant
  checks, two public and one internal (the internal one reads the length limits), each returning
  [`Result`](group-01-result-error-handling.md#result).
- **Depends on**: [`Address`](#address) (mutual cycle, same SCC),
  [`Error`](group-01-result-error-handling.md#error),
  [`Result`](group-01-result-error-handling.md#result), and `System.Globalization` from the BCL.
- **Concept introduced, the shared-constants invariant class.** `[Rubric §34, Architecture Governance &
  Documentation]` (assesses whether a constraint has exactly one place to change). Six
  `public static readonly int` constants are declared:
  `AddressLine1MaxLength = 200`, `AddressLine2MaxLength = 200`, `CityMaxLength = 100`,
  `StateMaxLength = 100`, `ZipCodeMaxLength = 20`, `CountryMaxLength = 100`. EF entity
  configurations, FluentValidation rules, and these invariants all read the same fields, so changing
  a limit in one place propagates to schema and validation together. This is the shape repeated for
  every validated value type in this group: the invariant class is the single source of truth for
  both the constraint value and the error identity.
- **Walkthrough**
  - `EnsureAddressIsValid(Address? address, string source)`: returns `Result.Success()` for a `null`
    address (an address is optional on many entities), otherwise passes its six fields to
    `EnsureFieldsAreValid`.
  - `EnsureFieldsAreValid(...)` (`internal`): the rules themselves, over the six fields and the
    `source`. `Result.Combine` joins the line-1 check with one length check per field, so every
    violated rule is reported. A field over its limit fails with `Error.Invariant` under
    `Address.{Field}.MaxLength` (for example `Address.City.MaxLength`), the same code
    [`AddressValidator`](group-06-validation.md#addressvalidator) answers under. The message quotes the limit, formatted with the invariant culture.
  - `EnsureAddressLine1IsValid(string addressLine1, string source)`: an
    expression-bodied conditional over `string.IsNullOrWhiteSpace`; on failure it returns
    `Error.Invariant(code: "Address.Line1.Empty", ...)` carrying the
    caller's method name as `source` and `nameof(addressLine1)` as `target`, which is how failures
    stay traceable without a stack trace.
- **Why it's built this way**: keeping the constants out of the value object lets an EF configuration
  reference `AddressInvariants.AddressLine1MaxLength` without depending on `Address` itself, keeping
  the Infrastructure-to-Shared coupling thin. `[Rubric §3, Clean Architecture]`.
- **Where it's used**: `Address.Create` calls `EnsureFieldsAreValid`; Store's `Customer.Create` and
  `Customer.ChangeAddress` call `EnsureAddressIsValid`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Customers/Customer.cs`); every
  max-length constant is read by Common's `OwnsAddress`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeBuilderExtensions.cs`),
  which `CustomerConfiguration` in Store Identity calls
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Infrastructure/Persistence/EntityConfiguration/CustomerConfiguration.cs`)
  and by the
  [`AddressLine1Rules<T>`](group-06-validation.md#addressline1rulest-addressline2rulest-cityrulest-countryrulest)
  family in the Application layer. Store reads the constants in its forms too, as the `MaxLength` and
  `Counter` of each address field
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.UI/Pages/Customers/CustomerFormFields.razor`),
  and in its checkout validator
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Checkout/CheckoutDeliveryRequestValidator.cs`).

### EmailInvariants
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Contact` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/EmailInvariants.cs` · Level 3 · class (static, partial)

- **What it is**: the invariant checks for email addresses (not empty, at most 256 characters, and a
  practical format check) plus the shared `MaxLength` constant.
- **Depends on**: [`Error`](group-01-result-error-handling.md#error),
  [`Result`](group-01-result-error-handling.md#result), and
  `System.Text.RegularExpressions`.
- **Concept introduced, `[GeneratedRegex]` for compile-time regex.**
  `[Rubric §12, Performance & Scalability]` (assesses avoided allocations and avoided per-call work). The
  class is `static partial` so the source generator can implement the partial property `EmailRegex`. The
  attribute
  `[GeneratedRegex(@"^[^@\s]+@[^@\s]+\.[^@\s]+$", RegexOptions.None, matchTimeoutMilliseconds: 1000)]`
  bakes a compiled matcher at build time (no `new Regex(...)` at runtime) and the 1000 ms match timeout
  caps any catastrophic-backtracking exposure, which is the `[Rubric §11, Security]` angle on a
  user-supplied string. The pattern is deliberately practical rather than full RFC 5322; the doc comment
  says so plainly instead of overselling it.
- **Walkthrough**: `EnsureEmailIsValid(string email, string source)` runs
  three sequential guards, each returning a distinct error code so a caller can tell the failures
  apart: `"Email.Empty"` on `string.IsNullOrWhiteSpace`,
  `"Email.TooLong"` past `MaxLength` with the limit interpolated through
  `string.Create(CultureInfo.InvariantCulture, ...)` so the message never picks up an ambient locale, and `"Email.InvalidFormat"` on a regex miss. All three use `Error.Invariant` rather than `Error.Validation`,
  marking them as domain-level data-integrity rules.
- **Why it's built this way**: `MaxLength = 256` is one `static readonly`
  field beside the check that reads it, the same single-source-of-truth idea as
  [`AddressInvariants`](#addressinvariants). `EmailRules<T>` lowers a caller's larger limit to it, and
  ADC's `TicketInvariants.OrderEmailMaxLength` is an alias of it that `TicketConfiguration` passes to
  `HasMaxLength`. Other email columns declare their own limit, so no EF configuration names
  `EmailInvariants.MaxLength` directly.
- **Where it's used**: `EnsureEmailIsValid` is called by [`Email.Create`](#email), by `EmailRules<T>`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs`) and by the UI's
  [`OptionalEmailAttribute`](group-15-common-ui-framework.md#optionalemailattribute)
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Validation/OptionalEmailAttribute.cs`). The last two
  leave an over-long address to a length rule.

### Enumeration<TEnumeration>
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Enumeration.cs` · Level 3 · class (abstract, generic)

- **What it is**: the abstract base for a **smart enumeration**: a closed set of named, integer-valued
  members declared on the derived type as `public static readonly` fields. Unlike a CLR `enum`, each
  member is a real object, so behaviour (policies, rates, display rules) can hang off it instead of
  living in a `switch` somewhere else.
- **Depends on**: [`Error`](group-01-result-error-handling.md#error),
  [`Result`](group-01-result-error-handling.md#result), and
  [`EnumerationJsonConverterFactory`](#enumerationjsonconverterfactory) (mutual: the base carries
  `[JsonConverter(typeof(EnumerationJsonConverterFactory))]` while the factory is constrained on
  `Enumeration<T>`). Externals: `System.Collections.Frozen`, `System.Collections.ObjectModel`,
  `System.Reflection`, `System.Text.Json`.
- **Concept introduced, the self-referencing generic (curiously recurring) constraint.** `[Rubric §4,
  DDD]` (a closed domain vocabulary that carries behaviour) and `[Rubric §1, SOLID]` (open for
  extension: adding a member is a field, not a new `case` in every switch). The declaration is
  `abstract class Enumeration<TEnumeration> where TEnumeration : Enumeration<TEnumeration>`. The type parameter is the concrete type itself, which is what lets `All`,
  `FromValue` and `FromName` be **per-enumeration** and strongly typed: `Priority.FromValue(2)`
  returns `Result<Priority>` with no type argument written by hand, and each closed type gets its own
  static lookup tables (static fields on a generic type are per-constructed-type). The
  `CA1000` suppression exists for exactly this and states the reasoning: a
  non-generic sibling would return the base type and force a cast at every call site.
- **Concept introduced, lazy reflection frozen into a lookup.**
  `[Rubric §12, Performance & Scalability]`. Three `Lazy<T>` statics build the member set once per closed
  type on first touch: `MembersLazy` runs `DiscoverMembers`, `ByValueLazy` and `ByNameLazy` project it
  into `FrozenDictionary` instances (the name dictionary using `StringComparer.OrdinalIgnoreCase`).
  `FrozenDictionary` is the right structure for a build-once, read-forever table: construction is more
  expensive, lookups are faster than `Dictionary`. `ToFrozenDictionary` also throws `ArgumentException`
  on a duplicate key, which turns two members sharing a `Value` or a `Name` into a fail-fast at the first
  `FromValue` or `FromName` call rather than a silent shadowing bug. Enumerating `All` alone does not
  detect the duplicate.
- **Walkthrough**
  - `protected Enumeration(int value, string name)`: the only constructor;
    derived types keep theirs private and expose members as static fields.
  - `Name` and `Value`: getter-only, tagged
    `[DataMember(Order = 1)]` and `[DataMember(Order = 2)]` under the class-level `[DataContract]`. The split is intentional and documented: `Value` is the **persisted**
    representation, `Name` is the **serialized/display** one.
  - `All`: `IReadOnlyCollection<TEnumeration>`, ordered by `Value`, cached for
    the lifetime of the closed type.
  - `FromValue(int value)`: `TryGetValue` on the frozen by-value map, else
    `Error.Invariant(code: "Enumeration.UnknownValue", ...)` naming the concrete type in the message.
  - `FromName(string name)`: the case-insensitive twin, null-coalescing the
    argument to `string.Empty` first, else
    `Error.Invariant(code: "Enumeration.UnknownName", ...)`.
  - `ToString()`: returns `Name`.
  - `Equals(object?)` and `GetHashCode()`: type-guarded equality,
    `GetType() == other.GetType() && Value == other.Value`, hashed as
    `HashCode.Combine(GetType(), Value)`. The class deliberately does **not** implement `IEquatable<T>`:
    its remarks cite Sonar S4035 (an unsealed `IEquatable<T>` breaks the equality contract for
    subclasses) and leave that to a sealed derived type. `[Rubric §15, Best Practices & Code Quality]`.
  - `DiscoverMembers()`: reflects over
    `BindingFlags.Public | BindingFlags.Static | BindingFlags.DeclaredOnly`, keeps fields that are
    `IsInitOnly` (that is, `readonly`) and assignable to `TEnumeration`, reads their values, orders by
    `Value` and freezes to a `ReadOnlyCollection`. `DeclaredOnly` is the load-bearing flag: a derived
    hierarchy never inherits another type's members.
- **Why it's built this way**: the remarks explain the placement and the one
  surprising choice. It lives in `MMCA.Common.Shared` so it stays dependency-free and usable from
  Blazor WASM as well as Domain, and it deliberately does **not** derive from
  [`ValueObject`](#valueobject) because the `ValueObjectsAreImmutableSealedInShared` fitness rule
  asserts that every `ValueObject` derivative is sealed, sits in the Shared layer and has no public
  mutable setter, so deriving would pin every concrete enumeration to Shared and to `sealed`, which
  is not where a consumer declares a per-module set. The rule names no `record` and does not forbid
  the `public static readonly` field idiom this type exists for. `RoleValue`
  ([group-08](group-08-auth.md#rolevalue)) is named in-source as the shipped precedent for the same
  trade-off. `[Rubric §34, Architecture Governance]`: the exception is documented at the point of
  deviation rather than hidden.
- **Where it's used**: the framework ships the base plus its EF and JSON adapters;
  [`EnumerationValueConverter<TEnumeration>`](group-07-persistence-ef-core.md#enumerationvalueconvertertenumeration)
  maps a member to its `int` `Value` and back through `FromValue`, serving optional properties as well,
  and
  [`EnumerationNameValueConverter<TEnumeration>`](group-07-persistence-ef-core.md#enumerationnamevalueconvertertenumeration)
  maps it to its `Name` and back through `FromName`. The value converter throws
  `InvalidOperationException` on any stored value no member declares
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Conversions/EnumerationValueConverter.cs`);
  the name converter throws only on a non-empty unknown name and materializes empty text as a `null`
  member, and `AddAPI` registers the JSON factory
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`).
- **Caveats / not-in-source**: no concrete enumeration ships in ADC or Store today. The production
  derivatives are Helpdesk's three: `TicketLifecycle`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/TicketLifecycle.cs`),
  `UserLifecycle` and `UserRole`
  (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Domain/Users/`); the other derived types
  are test fixtures in `MMCA.Common.Shared.Tests/ValueObjects/EnumerationTests.cs`,
  `MMCA.Common.Shared.Tests/ValueObjects/Serialization/EnumerationSerializationTests.cs` and
  `MMCA.Common.Infrastructure.Tests/Persistence/Conversions/EnumerationValueConverterTests.cs`. Treat the
  `Priority` sample in the doc comment as the usage template.

### EnumerationConverter<TEnumeration>
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Enumeration.cs` · Level 3 · class (private nested, sealed)

- **What it is**: the actual `JsonConverter<TEnumeration>` for one closed enumeration type. It is a
  **private nested class** inside
  [`EnumerationJsonConverterFactory`](#enumerationjsonconverterfactory),
  constrained the same way as the base: `where TEnumeration : Enumeration<TEnumeration>`.
- **Depends on**: [`Enumeration<TEnumeration>`](#enumerationtenumeration) (it calls
  `Enumeration<TEnumeration>.FromName`) and `System.Text.Json`.
- **Concept, the generic worker behind a converter factory.** `[Rubric §2, Design Patterns]`
  (factory + strategy: the factory decides *whether* a type is convertible, the worker decides *how*).
  Being private is the point: nothing outside the factory can construct it directly, so the only way
  to obtain one is through `CreateConverter`, which guarantees the generic argument is a legal closed
  enumeration.
- **Walkthrough**
  - `Read`: rejects a non-string token with
    `throw new JsonException($"{typeof(TEnumeration).Name} must be a string.")`, reads the string, resolves it through
    `Enumeration<TEnumeration>.FromName(name)` and throws a naming
    `JsonException` when that fails. It matches
    [`CurrencyJsonConverter`](#currencyjsonconverter) on a non-string token and an unknown value, with one difference: an empty string reads back as `Currency.None`
    there (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Currency.cs`) but
    fails `FromName` and throws here.
  - `Write`: `writer.WriteStringValue(value.Name)`. The wire shape is the
    member name, never the integer, so a JSON payload stays readable and a renumbering is not a
    breaking API change (the integer is the *persistence* representation, handled by
    [`EnumerationValueConverter<TEnumeration>`](group-07-persistence-ef-core.md#enumerationvalueconvertertenumeration)).
- **Where it's used**: instantiated reflectively by
  `EnumerationJsonConverterFactory.CreateConverter`. It has no other
  caller and no public surface.

### EnumerationJsonConverterFactory
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Enumeration.cs` · Level 3 · class (sealed)

- **What it is**: a `JsonConverterFactory` that hands System.Text.Json a
  [`EnumerationConverter<TEnumeration>`](#enumerationconvertertenumeration) for any concrete smart
  enumeration, so every member serializes as its `Name`.
- **Depends on**: [`Enumeration<TEnumeration>`](#enumerationtenumeration) (mutual: the base type carries
  `[JsonConverter(typeof(EnumerationJsonConverterFactory))]`),
  [`EnumerationConverter<TEnumeration>`](#enumerationconvertertenumeration), and
  `System.Text.Json.Serialization`.
- **Concept introduced, why an *open generic* needs a factory.** `[Rubric §9, API & Contract Design]`. A
  `JsonConverter<T>` is closed over one `T`; there is no way to write one converter that serves
  `Priority`, `Severity` and every future enumeration. `JsonConverterFactory` is the System.Text.Json
  extension point for exactly that: `CanConvert` answers "is this type mine?" and `CreateConverter`
  builds the closed converter on demand. There is a second, subtler reason the factory has to exist at
  all, documented on both types: System.Text.Json reads `[JsonConverter]` off the type it is converting
  **without walking base types**, so the attribute on `Enumeration<T>` does not reach `Priority`. A host
  therefore either repeats the attribute on each concrete type or registers this factory once. `AddAPI`
  takes the second route (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`, with
  the inline comment explaining the `inherit: false` behaviour).
- **Walkthrough**
  - `CanConvert(Type typeToConvert)`:
    `GetEnumerationArgument(typeToConvert) == typeToConvert`. Read that carefully: it is true only
    when the type *is* the type argument of its own `Enumeration<T>` base, that is, only for the
    self-referencing closed type. A class deriving further from a concrete enumeration is left to the
    default converter rather than being silently serialized as its base.
  - `CreateConverter(...)`:
    `Activator.CreateInstance(typeof(EnumerationConverter<>).MakeGenericType(typeToConvert))` cast to
    `JsonConverter`. Reflection runs once per type; System.Text.Json caches the resulting converter.
  - `GetEnumerationArgument(Type?)`: walks `type.BaseType` upward looking
    for a generic type whose definition is `typeof(Enumeration<>)`, returning its single generic
    argument, or `null` at the top of the chain.
- **Why it's built this way**: registering one factory in `JsonSerializerOptions.Converters` gives
  uniform name-based JSON for every enumeration serialized with those options. `AddAPI` adds it to the MVC
  JSON options, so it covers controller requests and responses. A path with its own options (a cache
  entry, an outbox payload, a typed `HttpClient` call) writes the name only when the concrete type
  repeats the attribute, as Helpdesk's three enumerations do, or when those options add the factory. The `HandleNull` default of `false` is left alone on purpose so nullable members still deserialize to `null`.
- **Where it's used**: registered in `AddAPI`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`), named in that method's doc
  comment alongside `StronglyTypedIdJsonConverterFactory`, with a note that `Currency` carries its own
  converter in Shared. Helpdesk's `TicketLifecycle`, `UserLifecycle` and `UserRole` name it in a
  `[JsonConverter]` attribute of their own.
- **Caveats / not-in-source**: the attribute on [`Enumeration<TEnumeration>`](#enumerationtenumeration)
  itself does not serve a member typed as the base. `CanConvert` answers `false` for
  `Enumeration<Priority>`, so System.Text.Json throws an `InvalidOperationException` for such a member.
  Type the member as the concrete enumeration.

### AuditableBaseEntity<TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.Entities` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs` · Level 3 · class (abstract)

- **What it is**: the second rung of the entity ladder. It extends
  [`BaseEntity<TIdentifierType>`](#baseentitytidentifiertype) with **soft delete**, **audit
  stamping**, and **optimistic concurrency**, and it is the base every non-aggregate child entity
  derives from directly.
- **Depends on**: [`BaseEntity<TIdentifierType>`](#baseentitytidentifiertype) (Level 1),
  [`IAuditableEntity`](#iauditableentity) and [`IRowVersioned`](#irowversioned) (Level 0),
  [`Result`](group-01-result-error-handling.md#result) and
  [`Error`](group-01-result-error-handling.md#error). The `UserIdentifierType` alias comes from the
  solution-wide global usings (see the [primer](00-primer.md)).
- **Concept introduced, audit fields the domain reads but never writes.** `[Rubric §3, Clean
  Architecture]` (assesses whether dependencies point inward and infrastructure concerns stay out of
  the domain): the clock and the current user both live in infrastructure, so this class exposes the
  audit fields with `private set` and lets `AuditSaveChangesInterceptor` write them through
  `entry.Property(...).CurrentValue` during `SaveChangesAsync`. `[Rubric §8, Data Architecture]` (assesses whether such
  concerns are centralized rather than repeated per handler): no command handler anywhere sets
  `CreatedBy` or `LastModifiedOn`, because
  [`AuditSaveChangesInterceptor`](group-07-persistence-ef-core.md#auditsavechangesinterceptor) does
  it for every `IAuditableEntity` a save adds or modifies, including an owner whose only change is an
  edit or replacement of an owned value object (clearing an optional owned reference to null is not
  detected, so that owner is not stamped). The set-based `EFRepository.ExecuteUpdateAsync` runs no interceptor and stamps the
  last-modified pair itself.
  <br>**Soft delete** is the other half. `[Rubric §8, Data Architecture]` (assesses retention and
  deletion semantics): a delete flips a flag rather than removing a row, so foreign keys stay intact
  and history survives; EF global query filters then hide deleted rows from ordinary reads. ADR-005
  (`Website/docs-src/adr/005-soft-delete-vs-erasure.md`) is where soft delete and true erasure are
  reconciled, and [`IAnonymizable`](#ianonymizable) is the erasure half of that pair.
- **Walkthrough**
  - `IsDeleted`: `virtual bool` with a private setter, the soft-delete
    flag itself.
  - `CreatedOn`, `CreatedBy`, `LastModifiedOn`, `LastModifiedBy`: the classic audit quartet, all
    `virtual` with private setters. The last-modified pair is stamped on insert as well as on every
    update. The pair of `#pragma warning disable S1144, CA1819` / `restore` lines that bracket the block
    is scoped to the stamped members (these four, `DeletedOn`, `DeletedBy` and `RowVersion`) and justified inline: the setters look unused because only EF
    calls them, and `byte[]` is required for the rowversion mapping.
  - `DeletedOn` and `DeletedBy`: nullable
    while the entity is active. Together they answer "when was this deleted, and by whom" without a
    separate audit-trail lookup.
  - `RowVersion`: `byte[]` initialized to `[]`, mapped per engine by
    `ApplicationDbContext.ConfigureConcurrencyTokens`
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs`):
    a database-generated `rowversion` on SQL Server (`IsRowVersion()`), a plain concurrency token on
    PostgreSQL and SQLite (`IsConcurrencyToken()`) that the interceptor stamps with a fresh value on
    every insert and update, and none on Cosmos. Where it is mapped, EF includes it in every
    `UPDATE`/`DELETE` `WHERE` clause, which is what turns a lost update into a
    `DbUpdateConcurrencyException` instead of silent data loss.
  - `Delete()`: `public virtual Result`. It guards on `IsDeleted`
    first and returns `Error.AlreadyDeleted` tagged with the `Delete` source and, as its target, the
    runtime type name `GetType().Name`, so the error names the concrete entity (`Room`, `OrderLine`)
    rather than the base class; otherwise it sets the flag and
    returns success. Note what it does
    **not** do: it never touches `DeletedOn`/`DeletedBy`, because the interceptor derives those from
    the flag transition.
  - `Undelete()`: `protected`, deliberately. Reversing a soft
    delete is a per-entity business decision (BR-135), so an entity opts in by implementing
    [`IReactivatable`](#ireactivatable), typically as `public Result Reactivate() => Undelete();`
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IReactivatable.cs`). The method
    mirrors `Delete()`: guard (an `Error.Invariant` with code `Entity.NotDeleted`, source `Undelete`
    and the same `GetType().Name` target), mutate, return
    [`Result`](group-01-result-error-handling.md#result); the interceptor clears `DeletedOn`/
    `DeletedBy` from the reverse transition on the next save.
- **Why it's built this way**: splitting identity, audit, and aggregate behavior across three base
  classes lets a child entity take audit and concurrency without inheriting a domain-event
  collection it will never use. Returning `Result` from `Delete()`/`Undelete()` rather than throwing
  keeps deletion on the same flow-control rail as everything else in the domain (see the Result
  pattern in the [primer](00-primer.md)). Leaving the timestamps to the interceptor is what makes
  the stamps consistent: a single `now` and a single resolved user id per save, applied to every
  entry it stamps.
- **Where it's used**: base of
  [`AuditableAggregateRootEntity<TIdentifierType>`](#auditableaggregaterootentitytidentifiertype) and,
  directly, of the child entities inside aggregates (ADC's `Room`, `EventSpeaker`, `CategoryItem`,
  `SessionSpeaker`; Store's `OrderLine`, `ShoppingCartItem`). The stamping side is implemented by
  [`AuditSaveChangesInterceptor`](group-07-persistence-ef-core.md#auditsavechangesinterceptor)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/AuditSaveChangesInterceptor.cs`)
  and covered by `AuditSaveChangesInterceptorTests`; the class itself is covered by
  [`AuditableBaseEntityTests`](group-29-testing-infrastructure.md#per-project-test-rollup).
- **Caveats / not-in-source**: the delete stamps are written only on a **transition** of the flag, so
  updating an already-deleted row keeps the stamps of the delete that produced it rather than refreshing
  them.

### Email
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Contact` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Email.cs` · Level 4 · record (sealed)

- **What it is**: a validated, normalized value object for an email address. Application code and
  the EF Core converters go through `Create`, which rejects an empty, over-length (above
  `EmailInvariants.MaxLength`, 256) or malformed value and lowercases the result; JSON deserialization
  calls the private constructor directly, so it neither validates nor lowercases.
- **Depends on**: [`ValueObject`](#valueobject) (Level 0), [`EmailInvariants`](#emailinvariants)
  (Level 3), [`Result<T>`](group-01-result-error-handling.md#result) (Level 2).
- **Concept introduced, normalization at construction.** `[Rubric §4,
  Domain-Driven Design]` (rich value objects with invariant-protected construction). Three ideas
  combine here: (1) the `[JsonConstructor]`-tagged private constructor keeps
  ad-hoc construction out while letting System.Text.Json rehydrate; (2) `Create` validates *and
  normalizes*, returning `Result<Email>` instead of throwing; (3) there is no implicit conversion to
  `string`, so leaving the value object is always explicit, through `Value` or `ToString()`. The `#pragma warning disable CA1308` around `ToLowerInvariant` is a scoped
  suppression with its justification on the same line ("Email addresses are conventionally lowercase
  per RFC 5321"). `[Rubric §15, Best Practices & Code Quality]` (suppressions are narrow and
  explained, never blanket).
- **Walkthrough**
  - `Value`: getter-only `string`, the normalized address, tagged
    `[DataMember(Order = 1)]` under the class-level `[DataContract]`.
  - `Create(string value)`: trims null-safely with `value?.Trim() ?? string.Empty`, calls `EmailInvariants.EnsureEmailIsValid(trimmed, nameof(Create))`, propagates `result.Errors` on failure, and only then lowercases. Order matters: validation runs on the trimmed input, normalization on the
    validated value.
  - `ToString()`: returns `Value`; there is no implicit conversion to `string`.
- **Why it's built this way**: normalizing once at construction means the rest of the system can
  compare, index and store emails case-insensitively without a `.ToLower()` at every use. The remarks also pin the persistence shape: EF maps this with `HasConversion`, **not**
  `OwnsOne`, so the column stays a flat `nvarchar`, and the framework ships the converter pair rather
  than asking each configuration to hand-roll the lambdas:
  [`EmailValueConverter`](group-07-persistence-ef-core.md#emailvalueconverter)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Conversions/EmailValueConverter.cs`)
  and
  [`NullableEmailValueConverter`](group-07-persistence-ef-core.md#nullableemailvalueconverter)
  (`.../EmailValueConverter.cs`) for an optional `Email?`.
- **Where it's used**: the Store Identity `Customer` aggregate holds `public Email Email`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Customers/Customer.cs`) and builds it
  through `Email.Create` in `Create`, `ChangeEmail` and `Anonymize`; its EF configuration applies
  `.HasConversion(new EmailValueConverter())`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Infrastructure/Persistence/EntityConfiguration/CustomerConfiguration.cs`).
  The `User` aggregates of MMCA.ADC, MMCA.Store and MMCA.Helpdesk hold a required `Email` the same way,
  and ADC's [`Speaker`](group-17-conference-domain.md#speaker) and
  [`Event`](group-17-conference-domain.md#event) hold an optional one through the nullable converter.
  Note the layering: `RegisterRequest` carries a raw `string Email`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Requests/RegisterRequest.cs`), and the domain factory
  converts it into the value object the aggregate stores; `AuthenticationServiceBase.RegisterAsync` also
  parses it once with `Email.Create`, only to check whether the address is taken.
  `[Rubric §9, API & Contract Design]`.

### AuditableAggregateRootEntity<TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.Entities` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs` · Level 4 · class (abstract)

- **What it is**: the base class for **aggregate roots**. It adds a domain-event queue and a set of
  protected child-collection helpers on top of
  [`AuditableBaseEntity<TIdentifierType>`](#auditablebaseentitytidentifiertype), and implements
  [`IAggregateRoot`](#iaggregateroot).
- **Depends on**: [`AuditableBaseEntity<TIdentifierType>`](#auditablebaseentitytidentifiertype)
  (Level 3), [`IAggregateRoot`](#iaggregateroot) (Level 1),
  [`IAuditableEntity`](#iauditableentity) and [`IReactivatable`](#ireactivatable),
  [`IDomainEvent`](group-04-events-outbox.md#idomainevent),
  [`Result`](group-01-result-error-handling.md#result) and
  [`Error`](group-01-result-error-handling.md#error).
- **Concept introduced, the aggregate as a consistency boundary.** `[Rubric §4, Domain-Driven
  Design]` (assesses whether aggregates own their children and are the only external entry point
  for change): children are held in private `List<T>` fields, exposed read-only, and mutated only
  through methods on the root. The helpers on this class are the mechanics of that rule, so the
  aggregate method above them is left to express the **meaning**. `[Rubric §6, CQRS &
  Event-Driven]` (assesses where events originate and when they are dispatched): the root
  accumulates [`IDomainEvent`](group-04-events-outbox.md#idomainevent) instances during the business
  operation, and `DomainEventSaveChangesInterceptor` captures them during `SaveChangesAsync` and
  removes exactly those from the aggregate once the save succeeds. Local events are dispatched
  in-process only after successful persistence (after the commit inside a transaction). When the
  context writes an outbox, an integration event is saved as an outbox row and `OutboxProcessor`
  publishes it later. This is the entry point ADR-003 (`Website/docs-src/adr/003-outbox-dual-dispatch.md`) builds the outbox on.
- **Walkthrough**
  - `private readonly List<IDomainEvent> _domainEvents = []` with
    `IReadOnlyCollection<IDomainEvent> DomainEvents`: the accumulator, exposed only as a read-only view.
  - `AddDomainEvent(IDomainEvent)`: `protected`; null-guards, then appends. Only the aggregate's own
    factory and mutation methods can call it, because an event states what the aggregate did, so the
    method that did it raises it.
  - `ClearDomainEvents()`: empties the queue wholesale. The
    persistence pipeline does not call it; it removes exactly the events it captured through
    `RemoveDomainEvents`.
  - `RemoveDomainEvents(IEnumerable<IDomainEvent>)`: the
    surgical version. It builds a `HashSet<IDomainEvent>` over
    **`ReferenceEqualityComparer.Instance`** and removes only the captured instances, because
    two structurally equal events raised separately are still two distinct occurrences.
    An empty input returns early.
  - `SetItems<TChildEntity>(List<TChildEntity>, IEnumerable<TChildEntity>)`: always materializes the incoming sequence into a
    **fresh** `List<TChildEntity>`, which both avoids double enumeration and guards the
    case where the caller passes the backing collection itself (or a read-only view over it): an
    in-place reuse would be emptied by the `Clear()` before `AddRange` could read it.
    It then calls the validation hook and runs `Clear()` + `AddRange()` on the **same list
    instance**. Never replacing the list reference is what keeps EF change tracking able
    to see the adds and removes.
  - `ValidateSetItems<TChildEntity>`: `protected virtual`,
    empty by default. The extension point for rules such as "a fulfilled order line cannot be
    removed".
  - `GetChildOrNotFound<TChild, TChildId>`: a
    `FirstOrDefault` over the in-memory collection matching on `Id.Equals(childId) && !c.IsDeleted`, returning `Error.NotFound` with source and target rather than throwing or returning
    `null`.
  - `RemoveChildOrNotFound<TChild, TChildId>`: the lookup above followed by the child's own `Delete()`,
    short-circuiting on either failure. The lookup is unwrapped with `TryGetValue(out var child)`, so the
    failed lookup result is returned as-is and the success path reads the child without a null-forgiving
    `Value!`. The deleted child comes back **in the result** rather than being consumed here, because
    which domain event a removal raises is aggregate vocabulary and therefore the caller's decision. The
    doc comment's `RemoveOrderLine` example shows the intended call shape, which unwraps the same way
    with `TryGetValue(out var removed)`.
  - `RestoreChild<TChild, TChildId>`: constrained
    `where TChild : AuditableBaseEntity<TChildId>, IReactivatable`. It takes the child as an
    **instance**, not an id, because a soft-deleted row is hidden by the global query filter and is
    not reachable through the loaded collection: the caller resolves it with an `ignoreQueryFilters`
    read. It rejects a candidate that is not soft-deleted using an error code the
    **caller** supplies, calls `Reactivate()`, and re-adds the child only when
    the collection does not already carry that id.
  - `DeleteChildren<TChild, TChildId>`: cascades a soft
    delete across a child collection, **skipping** children that are already deleted so a child removed earlier does not fail the delete of its parent, and combining the rest with
    [`Result.Combine`](group-01-result-error-handling.md#result). The results list is
    allocated lazily, so a childless cascade allocates nothing.
- **Why it's built this way**: each of these helpers is the loop an aggregate method would
  otherwise hand-roll (for `DeleteChildren`, iterate the children, call `Delete()`, collect the
  results, combine). The consistent split is that the base class owns the mechanics (find, delete,
  restore, cascade, aggregate the errors) while the aggregate method owns the vocabulary (which
  event, which error code), which is why `RemoveChildOrNotFound` and `RestoreChild` hand the child
  back instead of raising an event themselves, and why `RestoreChild` takes
  `notDeletedErrorCode` as a parameter for the same reason `GetChildOrNotFound` takes `source`. Ownership checks and field re-validation stay in the
  calling method and run **before** the helper, so a rejected restore leaves the child untouched.
- **Where it's used**: base class for every aggregate root in the consumers. ADC's `Event` uses three
  `DeleteChildren` calls in one `Result.Combine`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs`) and `RestoreChild`
  for room and event-speaker reinstatement; `Session` cascades to its speakers, question answers and
  category items (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/Session.cs`),
  restores speakers and category items and removes speakers, category items and question answers with
  `RemoveChildOrNotFound`; `Category` cascades to its items
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/Category.cs`) and removes
  one with `RemoveChildOrNotFound`. The event queue is drained by
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor),
  which calls `RemoveDomainEvents` per captured entry
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`).
  Covered by
  [`AuditableAggregateRootEntityTests`](group-29-testing-infrastructure.md#per-project-test-rollup).
- **Caveats / not-in-source**: `SetItems` and the child helpers operate purely on the in-memory
  collection. If an aggregate was loaded without its children included, `GetChildOrNotFound` returns
  `NotFound` for a child that exists in the database; nothing in this class detects that case.

### Currency
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Financial` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Currency.cs` · Level 3 · record (sealed)

- **What it is**: an ISO 4217 currency value object built as a **closed set**: `Currency.Usd` and
  `Currency.Eur` are the only public instances, the constructor is private
  and takes the code plus its ISO 4217 minor units, and `None` is an
  `internal` sentinel used by [`Money`](#money).
- **Depends on**: [`CurrencyJsonConverter`](#currencyjsonconverter) (mutual cycle),
  [`Error`](group-01-result-error-handling.md#error),
  [`Result`](group-01-result-error-handling.md#result), [`ValueObject`](#valueobject).
- **Documented cycle, `Currency` and `CurrencyJsonConverter`.** Both live in the same file. `Currency` carries
  `[JsonConverter(typeof(CurrencyJsonConverter))]` while the converter's `Read`
  calls `Currency.FromCode`. The mutual reference puts both at Level 3.
- **Concept introduced, the closed-set (type-safe enum) value object.** `[Rubric §4, DDD]`
  (eliminates primitive obsession: no raw `"USD"` strings travelling through the domain). Instead of
  a `string`, all code holds `Currency.Usd`, a statically typed singleton. Validation happens once, at
  the boundary, in `FromCode`, which only ever returns a known currency. Adding
  a currency means adding a field (with its minor units) and listing it in `All`, which is the single extension point.
- **Walkthrough**
  - `EmptyCurrency` / `InvalidCurrency`: pre-built `Error.Validation` singletons
    for the two failure paths, so a bad call reuses the same `Error` instance (each failure still
    wraps it in a new `Result`).
  - `None`: `internal static readonly Currency None = new(string.Empty,
    minorUnits: 2)`, the empty-code sentinel behind `Money.Zero()`; the doc comment states it crosses the wire only as the empty code of a zero amount, which
    [`CurrencyJsonConverter`](#currencyjsonconverter) reads back as the sentinel and
    [`Money`](#money)'s JSON read refuses beside a non-zero amount.
  - `Code`: `string` with a public `init` accessor, the ISO three-letter code. The accessor leaves one
    gap in the closed set: `Currency.Usd with { Code = "XYZ" }` compiles anywhere and is not checked.
  - `MinorUnits`: get-only `int`, the number of decimal places an amount in this
    currency may carry; the doc comment names `Money.Create` as the consumer
    that refuses an amount with more.
  - `FromCode(string code)`: empty-guard first, then a
    case-insensitive `FirstOrDefault` scan over `All`, returning the *singleton*
    on success, so every `"USD"` it resolves is the same `Currency.Usd` reference.
  - `All`: `IReadOnlyCollection<Currency>` collection expression containing `Usd`
    and `Eur`.
- **Why it's built this way**: pre-constructed singletons mean no `Currency` or `Error` is built per
  call and make comparison trivial; the closed set turns an unknown code away at `FromCode` and at the
  JSON read. `[Rubric §12, Performance & Scalability]` for the reused instances.
- **Where it's used**: [`Money`](#money) holds a `Currency`;
  [`CurrencyJsonConverter`](#currencyjsonconverter) serializes it everywhere, MVC included: `AddAPI`
  registers no currency converter of its own, only the enumeration and strongly typed identifier
  factories (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`).
- **Caveats / not-in-source**: `All` has exactly two entries today, and every instance, `None`
  included, declares `minorUnits: 2`. A deployment needing a third
  currency changes framework source, not configuration.

### CurrencyJsonConverter
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Financial` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Currency.cs` · Level 3 · class (sealed)

- **What it is**: a `JsonConverter<Currency>` that writes [`Currency`](#currency) as its ISO code
  string and reads it back through `Currency.FromCode`.
- **Depends on**: [`Currency`](#currency) (mutual cycle, see above) and `System.Text.Json`.
- **Concept introduced, the strict boundary converter.** `[Rubric §9, API & Contract Design]`
  (assesses consistent, stable serialization) and `[Rubric §11, Security]` (assesses input rejected at
  the edge rather than coerced). The class doc states the design goal: a
  non-string token and an unknown code both throw `JsonException`, and the same converter serves MVC
  model binding and the non-MVC paths (cache, outbox, integration events, typed HttpClient calls), so
  they all fail the same way. That matters because a `Currency` crosses far more than the controller
  boundary: it is also serialized into outbox rows and cache entries.
- **Walkthrough**
  - `Read`: rejects any token that is not a JSON string with
    `throw new JsonException("Currency must be a string.")`, so `{"currency": 5}`
    fails loudly instead of coercing. An empty string maps to the `Currency.None` sentinel, symmetric with `Write` so a serialized `Money.Zero()` round-trips; this
    converter sees only the currency, so refusing a non-zero amount with that sentinel is left to
    [`Money`](#money)'s JSON read. Any other code goes through `Currency.FromCode(code)` and a second
    `JsonException` naming the offending code on failure. Throwing (rather than
    returning a `Result`) is correct here: malformed JSON is a deserialization error, not a domain
    outcome.
  - `Write`: `writer.WriteStringValue(value.Code)`. The wire shape is just the
    three-letter string, or the empty string for `Currency.None`.
  - Null handling: `HandleNull` is left at its default `false`, so System.Text.Json short-circuits a JSON
    `null` before this converter runs and a `Currency?` or `Money?` member still deserializes to `null`
    rather than throwing.
- **Where it's used**: applied automatically through the `[JsonConverter]` attribute on `Currency`. There is no separate API-layer converter: the class doc states that the same
  converter serves MVC model binding and the non-MVC paths, and `AddAPI` adds
  only the enumeration and strongly typed identifier factories
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`).
- **Caveats / not-in-source**: there is no version sentinel. If the closed code set ever shrinks,
  deserializing a previously stored code (a stale cache entry, an old outbox row) throws
  `JsonException`.

### Money
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Financial` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Money.cs` · Level 4 · record (sealed)

- **What it is**: a value object pairing a `decimal Amount` with a [`Currency`](#currency), carrying arithmetic operators, a `Result`-safe `Add`, and `Currency.None` as a
  zero-accumulator sentinel.
- **Depends on**: [`ValueObject`](#valueobject) (Level 0), [`Currency`](#currency) (Level 3),
  [`Error`](group-01-result-error-handling.md#error) (Level 1),
  [`Result<T>`](group-01-result-error-handling.md#result) (Level 2).
- **Concept introduced, behaviour on the value object (and a deliberate two-path API).** `[Rubric §4,
  DDD]` (a rich value object encapsulates behaviour, not just data). `Money` is the most
  concept-dense type in this group:
  - **Errors as named constants.** `NoCurrency`, `CurrencyMismatch` and `ExcessScale` are `public static readonly Error` fields, so a caller can compare an error's `Code` with
    the constant's instead of string-matching a message. Compare the code, not the whole record:
    `CurrencyMismatch` and `ExcessScale` are returned with a source and a target added, so the returned
    error does not equal the constant.
  - **Two addition paths.** `operator +` delegates to `Add`, unwraps the sum with
    `result.TryGetValue(out var sum)`, and otherwise *throws* `InvalidOperationException` carrying
    `result.Errors[0].Message` when the currencies clash; the doc comment above it tells you to "prefer `Add` for
    Result-based error handling". This is an intentional usability trade-off: operator syntax for
    trusted arithmetic inside one currency, the `Result` path for anything derived from untrusted
    input.
  - **`Currency.None` as an additive identity.** `AddUnchecked` returns the other
    operand untouched when either side has no currency, which is what makes `Zero()` usable as an
    `Aggregate` seed before the target currency is known.
  - **Fail-fast round-trip constructor.** The `[JsonConstructor]` private constructor throws `JsonException("Money requires a currency.")` when `currency` is
    `null`, and its doc comment explains the contract: "no
    currency" is `Currency.None`, never `null`. A JSON payload that omits the currency or carries a
    JSON `null` is therefore refused as invalid JSON, so the MVC body formatter answers 400 with the
    JSON path instead of a 500; an EF value converter that yields `null` is a broken contract and
    fails fast with the same exception rather than surfacing as a NullReferenceException three layers
    away. `Create` keeps `ArgumentNullException` for non-JSON callers.
    `[Rubric §15, Best Practices & Code Quality]`.
  - **A JSON-only guard for the sentinel.** `Money` implements `IJsonOnDeserialized`, and its explicit `OnDeserialized` throws
    `JsonException("A non-zero amount requires a currency.")` when `Currency == Currency.None` and
    `Amount != 0`. The round-trip constructor bypasses `Create`, and the JSON currency converter
    ([`CurrencyJsonConverter`](#currencyjsonconverter)) reads the empty code back as `Currency.None` so a serialized `Zero()` round-trips; only a zero amount
    may carry that sentinel, otherwise the amount would be silently dropped by the arithmetic. It
    surfaces as invalid JSON (a 400 on the MVC path). EF materialization does not run the callback, so
    a stored row is never refused here.
  - **An assembly-private unchecked factory.** `internal static Money CreateUnsafe(decimal, Currency)` builds a value without currency validation, and its doc comment states it is for callers inside `MMCA.Common.Shared` only: no
    `InternalsVisibleTo` exposes it, so test assemblies cannot reach it, and no code in the assembly
    calls it. It is not the only unchecked path: `Amount` and `Currency` have public `init` accessors, so
    a `with` expression builds an unvalidated copy from any assembly, as Store's `ProductService` does
    with `Money.Zero(...) with { Amount = amount }`
    (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/Services/ProductService.cs`).
- **Walkthrough**
  - `Amount` and `Currency`: `init`-only, `[DataMember(Order = 1)]`
    and `[DataMember(Order = 2)]` under `[DataContract]`. `IsNegative` is a computed predicate; negative amounts are explicitly allowed (refunds,
    adjustments).
  - `Create(decimal amount, Currency currency)`: null-guards the reference, then
    rejects `Currency.None` with `NoCurrency`, because external callers must name a
    real currency. It then refuses an amount whose value needs more decimal places than
    `currency.MinorUnits`: when `!FitsScale(amount, currency.MinorUnits)` it returns `ExcessScale`
    enriched with `.WithSource(nameof(Create))` and `.WithTarget(currency.Code)`. The doc comment gives the reason, that the in-memory
    value must equal what the `decimal(18,2)` column stores, and the rule that trailing zeros do not
    count: 10.500 USD is accepted (it equals 10.50), 10.005 USD is refused. Only `Create` enforces this
    check; the round-trip constructor, the operators, a `with` copy and `CreateUnsafe` do not.
  - `FitsScale(decimal amount, int minorUnits)` is that scale rule as a public predicate,
    `amount == Math.Round(amount, minorUnits, MidpointRounding.ToZero)`, for a caller that holds a bare
    amount and a minor-unit count rather than a `Money` (a configured threshold, a validator over a
    request field); `minorUnits` outside 0 to 28 throws `ArgumentOutOfRangeException`. The instance form
    `FitsCurrencyScale()` applies it to `Amount` and `Currency.MinorUnits`. A value built by `Create`
    always fits, but one deserialized from JSON may not, because the round-trip constructor does not
    check scale. Its doc comment explains why it is a method rather than a property: a property would be
    serialized with every `Money` and change the API's response shape.
  - `operator +` and `operator *` (by an `int` quantity), with
    `Multiply(Money, int)` as the named alias the operator-averse analyzers expect.
  - `Add(Money first, Money second)`: returns `CurrencyMismatch` enriched with
    `.WithSource(nameof(Add))` and `.WithTarget($"{first.Currency.Code} + {second.Currency.Code}")` **only** when both sides carry a real and differing currency; otherwise it
    delegates to `AddUnchecked`.
  - `Zero()` returns `new(0, Currency.None)`; `Zero(Currency)` fixes
    the currency. `IsZero()` is `this == Zero(Currency)`, which works precisely
    because record equality is structural.
- **Why it's built this way**: putting arithmetic on the type removes scattered `a.Amount + b.Amount`
  expressions that quietly ignore currency. Persistence follows the same "ship the helper" rule as
  `Email`: the remarks direct configurations at
  `EntityTypeBuilderExtensions.OwnsMoney`
  ([group-07](group-07-persistence-ef-core.md#entitytypebuilderextensions), `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeBuilderExtensions.cs`),
  which produces the amount column plus ISO-code column mapping together with the currency round-trip
  fallback every hand-rolled `OwnsOne` block would otherwise have to repeat.
- **Where it's used**: the Store Sales `Order` aggregate holds `public Money Total`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs`) and seeds `Total`,
  `Subtotal`, `ShippingCost` and `TaxAmount` with `Money.Zero()` in its private constructor. Its derived
  `TotalSavings` shows both sides of the sentinel: it accumulates `Money.Add(total, line.Savings)` from
  `Money.Zero(Total.Currency)`, not from the currency-less `Money.Zero()`, because a read that does not
  load the lines would sum nothing and hand the client a zero without the order's currency. (The comment
  there says the JSON converter rejects such an empty code; `CurrencyJsonConverter` in fact reads it back
  as the `Currency.None` sentinel.) A failed `Add` returns the running total rather than throwing.
  The Catalog module carries prices the same way, and the UI formats values through
  [`MoneyExtensions`](group-15-common-ui-framework.md#moneyextensions).

### CommonInvariants
> MMCA.Common.Domain · `MMCA.Common.Domain.Invariants` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs` · Level 5 · class (static)

- **What it is**: the shared catalogue of reusable domain invariant checks, 27 public static methods
  that every module's own invariant class delegates to. 25 of them return
  [`Result`](group-01-result-error-handling.md#result), so a check either passes with
  `Result.Success()` or yields a typed invariant failure; the other two are the `bool` predicates
  `IsEndAfterStart` behind the strict range check. Nothing here throws.
- **Depends on**: [`Result`](group-01-result-error-handling.md#result) and
  [`Error`](group-01-result-error-handling.md#error) (via the `Error.Invariant(...)` factory),
  [`Money`](#money) for the monetary check,
  [`SupportedCultures`](group-12-api-hosting-mapping.md#supportedcultures) for the culture check, and
  [`HttpsUrl`](group-08-auth.md#httpsurl) for the https-only URL check.
  Everything else is BCL: `string`, `Enum`, `TimeZoneInfo`, `Uri`, `HashSet<T>`.
- **Concept introduced, the invariant-helper library.** `[Rubric §4, Domain-Driven Design]`
  (assesses whether business rules live in the domain and are expressed in its language): the
  helpers standardize the **shape** of an invariant failure (`code`, `message`, `source`, `target`)
  while leaving the vocabulary to the caller, which is why every `Result`-returning method takes
  those four strings and invents none of them. `[Rubric §15, Best Practices & Code Quality]` (assesses whether a repeated rule has one
  source of truth): without this class, every module would re-code
  `string.IsNullOrWhiteSpace` with slightly different codes and messages; with it, tightening a
  bound is a one-line change in one file. `[Rubric §1, SOLID]`: one place owns each kind of check,
  the DRY corollary of single responsibility.
  <br>`[Rubric §11, Security]` (assesses whether untrusted input is validated at the boundary it
  enters): `EnsureUrlIsWellFormed` is a security check, not a formatting one. A bounded-string
  check alone lets `javascript:` and `data:` values through, and those reach the browser as
  executable content the moment a link or an image renders them. Requiring an absolute URI on an `http`/`https` scheme closes that
  without constraining host or path. Its stricter sibling `EnsureUrlIsAbsoluteHttps` accepts `https`
  only, for a value every visitor's client fetches (an image, a tracking link), where an `http:`
  value would be mixed content.
- **Walkthrough**: two constants, `LightTheme = "light"` and
  `DarkTheme = "dark"`, then the catalogue. Every method is `static`, most are
  expression-bodied ternaries, and every `Result`-returning one ends with the same
  `code, message, source, target` quartet.

  | Method | What it enforces (and what passes) |
  |--------|------------------------------------|
  | `EnsureStringIsNotEmpty` | Fails on null, empty, or whitespace. |
  | `EnsureStringMaxLength` | Fails only when a non-null value exceeds `maxLength`; null and empty pass. |
  | `EnsureIdIsNotDefault<TId>` | `where TId : struct, IEquatable<TId>`; fails on `default` (0 for `int`, `Guid.Empty`). |
  | `EnsureBytesAreNotEmpty` | Fails on a null or zero-length `byte[]`. |
  | `EnsureIntIsPositive` | Fails on `value <= 0`. |
  | `EnsureMoneyIsNotNegative` | Fails on null or `Money.IsNegative`; zero passes (free items). |
  | `EnsureCollectionIsNotEmpty<T>` | Fails on null or `Count == 0`. |
  | `EnsurePreferredCultureIsValid` | Null passes (follow the request default); otherwise must be in `SupportedCultures` (ADR-027). |
  | `EnsurePreferredThemeIsValid` | Null passes (follow the system); otherwise `light`/`dark`, `OrdinalIgnoreCase` (ADR-028). |
  | `EnsureEnumIsDefined<TEnum>` | `Enum.IsDefined`, rejecting the arbitrary integers a cast or a deserialized payload can produce. |
  | `EnsureEndIsNotBeforeStart<T>` | `where T : IComparable<T>`; equal endpoints pass, so a single-day range is allowed. Its doc comment points a domain that forbids a zero-length range at `EnsureEndIsAfterStart`. |
  | `IsEndAfterStart<T>` | `bool` predicate, `end.CompareTo(start) > 0`; the nullable overload (`where T : struct, IComparable<T>`) answers `true` when either side is null. Public for a caller that reports the violation under its own error type or only warns. |
  | `EnsureEndIsAfterStart<T>` | The strict sibling: equal endpoints fail, so a zero-length range is refused. The nullable overload lets an open range (either side null) pass. |
  | `EnsureStringLengthIsWithin` | Required string within an inclusive `[min, max]`; null/empty/whitespace fails. One error instead of two. |
  | `EnsureOptionalStringMaxLength` | Same bound as `EnsureStringMaxLength`; exists so an optional field states that intent at the call site. |
  | `EnsureTimeZoneIsValid` | Null passes; otherwise `TimeZoneInfo.TryFindSystemTimeZoneById`, which answers `false` for an unknown or a corrupt identifier and never throws, keeping the check off the exception path. |
  | `EnsureUrlIsWellFormed` | Null/empty passes; otherwise absolute `http`/`https` only. Carries a justified CA1054 suppression. |
  | `EnsureUrlIsAbsoluteHttps` | Null/empty passes; otherwise absolute `https` only, through `HttpsUrl.IsAbsoluteHttps`. Same justified CA1054 suppression. |
  | `EnsureCountIsWithin` | Inclusive `[minCount, maxCount]` range on a count. |
  | `EnsureCollectionIsEmpty<T>` | The mirror of `EnsureCollectionIsNotEmpty`: the guard a delete needs when dependants must go first. Null passes. |
  | `EnsureValuesAreUnique<T>` | No duplicates under a caller-supplied `IEqualityComparer<T>` (null = the type default). A null sequence passes, vacuously unique. |
  | `EnsureFlagIsTrue` | The state guard for an action a flag requires (an event must be published). |
  | `EnsureFlagIsFalse` | The state guard for an action a flag forbids (a service session cannot be edited). |
  | `EnsureNullableIntIsPositive` | Null passes; zero and negatives fail. |
  | `EnsureIntIsNotNegative` | Zero passes, which is what separates it from `EnsureIntIsPositive` (an on-hand quantity may be zero). |

  The one private member, `IsAbsoluteHttpUrl`, backs
  `EnsureUrlIsWellFormed`: `Uri.TryCreate(url, UriKind.Absolute, out var uri)` plus an ordinal
  scheme comparison against `Uri.UriSchemeHttp`/`Uri.UriSchemeHttps`.
- **Why it's built this way**: the class lives in `MMCA.Common.Domain` rather than
  `MMCA.Common.Shared` so it sits below the Application layer while staying reachable from every
  module's domain invariant class. Returning [`Result`](group-01-result-error-handling.md#result)
  rather than throwing is the codebase-wide flow-control convention, and it is what lets a factory
  compose many checks with `Result.Combine` and report **every** violation at once instead of the
  first. `Error.Invariant` tags each failure with
  [`ErrorType`](group-01-result-error-handling.md#errortype)`.Invariant`, which the API layer later
  maps to an HTTP status. Note the deliberate non-overlap policy visible in the doc comments: where
  two helpers could have been merged (length plus URL scheme, time zone plus emptiness), the
  comments tell the caller to compose instead,
  keeping each error attributable to one rule.
- **Where it's used**: inside the framework by
  [`PushNotificationInvariants`](group-10-notifications.md#pushnotificationinvariants)
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/Invariants/PushNotificationInvariants.cs`),
  by `PushNotification` itself
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`), and
  by two Application-layer validators that call a check directly
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ChangePreferences/ChangePreferencesCommandValidatorBase.cs`,
  `MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs`).
  [`AddressInvariants`](#addressinvariants) and [`EmailInvariants`](#emailinvariants) do not use it: they
  live in Shared, below Domain, and build their failures with `Error.Invariant` directly
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/AddressInvariants.cs`,
  `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/EmailInvariants.cs`). Beyond the
  framework, the module invariant classes in every consumer call it, MMCA.Helpdesk's included
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/TicketInvariants.cs` and
  `MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Domain/Users/UserInvariants.cs`). In
  MMCA.ADC alone there are 147 call lines, mostly in invariant classes and a few in Application-layer
  types, for example [`EventInvariants`](group-17-conference-domain.md#eventinvariants)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/EventInvariants.cs`),
  [`SessionInvariants`](group-17-conference-domain.md#sessioninvariants) (the strict range check,
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionInvariants.cs`),
  [`SpeakerInvariants`](group-17-conference-domain.md#speakerinvariants) (the https-only check,
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/SpeakerInvariants.cs`),
  [`UserSessionBookmarkInvariants`](group-22-engagement-module.md#usersessionbookmarkinvariants), and
  [`UserInvariants`](group-24-identity-module.md#userinvariants). MMCA.Store uses
  `EnsureMoneyIsNotNegative` in
  `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/OrderInvariants.cs` and
  `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/ProductInvariants.cs`. Exercised
  directly by `CommonInvariantsTests` and `CommonInvariantsRangeAndHttpsTests` ([per-project test
  rollup](group-29-testing-infrastructure.md#per-project-test-rollup)).
- **Caveats / not-in-source**: `EnsureTimeZoneIsValid` resolves against the **host's** time zone
  database, so an identifier valid on a Windows developer machine and an
  identifier valid on a Linux CI runner are not guaranteed to be the same set. Nothing in this file
  normalizes between the two naming schemes.


---
[⬅ Result & Error Handling](group-01-result-error-handling.md)  •  [Index](00-index.md)  •  [Querying: Specifications, Filtering & the Entity Query Service ➡](group-03-querying-specifications.md)
