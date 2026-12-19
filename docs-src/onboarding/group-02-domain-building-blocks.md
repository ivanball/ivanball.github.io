# 2. Domain Building Blocks (Entities, Value Objects, Aggregates)

**What this group covers.** This is the DDD heart of the framework, the small, dependency-light
primitives every business model in `MMCA.Common` and `MMCA.ADC` is built from. There are three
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
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/BaseEntity.cs:34`) carries a single
`required init` identifier of the per-entity alias type, constrained `where TIdentifierType : notnull`
(`BaseEntity.cs:35-37`), and it implements
[`IBaseEntity<TIdentifierType>`](#ibaseentitytidentifiertype)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IBaseEntity.cs:7`), which declares `Id` with an
`init` accessor so the contract itself forbids reassignment (`IBaseEntity.cs:11`). See
[identifier aliases](00-primer.md#2-architectural-styles-this-codebase-commits-to) for where the alias
types come from, and [ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html)
(revisited with named re-open triggers in
[ADR-085](https://ivanball.github.io/docs/adr/085-identifier-type-aliases-revisited.html)) for why they
are `global using` aliases over primitives rather than strongly-typed ID structs. `required init` is the
load-bearing choice: a factory method sets `Id` once at construction and it is immutable thereafter,
while EF Core still materializes the entity through the parameterless constructor.

The base rung also owns **identity equality**, which is the DDD definition of what makes two entity
references the same thing. `Equals(object?)` is true for the same reference, or for another instance of
the *same concrete type* whose `Id` is assigned and equal (`BaseEntity.cs:71-77`), with `==`/`!=`
delegating to it (`BaseEntity.cs:51-61`) and `GetHashCode` combining the concrete type with the id
(`BaseEntity.cs:93`). Two *transient* instances (both ids still at the identifier type's default, the
state of an `[IdValueGenerated]` entity before the database stamps its key) are equal only when they are
the same reference, because a default id means "not identified yet" and not "identified as zero"
(`HasAssignedId` at `BaseEntity.cs:102-103`). The consequence worth memorizing is the hashing caveat
written on the type itself: the hash *changes* when the store assigns the key, so a database-generated
entity must not be bucketed in a `HashSet` or used as a dictionary key before the save that identifies
it (`BaseEntity.cs:84-91`). Code that has to track pre-save instances keys them by reference instead.
Note also what the type deliberately omits: `IEquatable<T>` is not implemented, because an unsealed
`IEquatable<T>` breaks the equality contract for subclasses (S4035), the same trade-off documented on
`Enumeration` and `RoleValue` (`BaseEntity.cs:26-31`).

[`AuditableBaseEntity<TIdentifierType>`](#auditablebaseentitytidentifiertype)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs:13`) adds the
cross-cutting facts every persisted row needs: **soft-delete** (`IsDeleted` at
`AuditableBaseEntity.cs:20`, with `Delete()` at `AuditableBaseEntity.cs:69` refusing to double-delete
and returning [`Result`](group-01-result-error-handling.md#result)), **audit fields** (`CreatedOn/By`,
`LastModifiedOn/By` at `AuditableBaseEntity.cs:25-31`) and the **deletion stamp pair** `DeletedOn` /
`DeletedBy` (`AuditableBaseEntity.cs:39` and `:45`) that answers "when was this deleted, and by whom"
without an audit-trail lookup, all with *private* setters, plus the `RowVersion`
optimistic-concurrency token (`AuditableBaseEntity.cs:55`), which is mapped per engine: a
database-generated `rowversion` on SQL Server, a plain token the audit interceptor stamps on every insert
and update on PostgreSQL and SQLite, and none on Cosmos (`AuditableBaseEntity.cs:47-54`). The domain
never writes any of them: they are stamped centrally by
[`AuditSaveChangesInterceptor`](group-07-persistence-ef-core.md#auditsavechangesinterceptor), which
walks `ChangeTracker.Entries<IAuditableEntity>()` and assigns through `entry.Property(...).CurrentValue`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/AuditSaveChangesInterceptor.cs:69-83`),
freezes `CreatedOn/By` as unmodified on updates (`AuditSaveChangesInterceptor.cs:91-92`), and writes or
clears `DeletedOn/By` only when the soft-delete flag actually transitions
(`AuditSaveChangesInterceptor.cs:136-143`). On a client-stamped engine the same pass writes a fresh
`RowVersion` on insert and update (`AuditSaveChangesInterceptor.cs:67`, `:113-117`), so the token moves
on every save whether or not the database generates it. `Undelete()` is deliberately `protected`
(`AuditableBaseEntity.cs:91`): reversing a soft delete is a per-entity business decision, not a
capability the base hands out. The class declares both [`IAuditableEntity`](#iauditableentity) and
[`IRowVersioned`](#irowversioned) (`AuditableBaseEntity.cs:13`); the latter exists so a repository can
accept *any* tracked child entity for a concurrency check without a second generic parameter for the
child's identifier type, exposing the same `byte[] RowVersion` getter
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IRowVersioned.cs:11`, `IRowVersioned.cs:18`,
rationale in the type's own doc comment at `IRowVersioned.cs:3-10` and in
[ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)). This rung is where
[Rubric §8, Data Architecture] (soft-delete, audit, concurrency) meets [Rubric §12, Performance & Scalability]:
three concerns that would otherwise be copy-pasted into every entity are inherited once and enforced
centrally ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html) for
soft-delete versus erasure).

[`AuditableAggregateRootEntity<TIdentifierType>`](#auditableaggregaterootentitytidentifiertype)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs:14`) is the top
rung and the one that earns the DDD name "aggregate root". It implements
[`IAggregateRoot`](#iaggregateroot), so it owns a private domain-event list with `AddDomainEvent`, a
read-only `DomainEvents` view, `ClearDomainEvents`, and the surgical `RemoveDomainEvents`
(`AuditableAggregateRootEntity.cs:17-51`), and it adds five `protected` helpers that let a root police
its own consistency boundary without each aggregate hand-rolling the same loops:

- `SetItems<TChildEntity>` replaces a child collection through an overridable `ValidateSetItems` hook,
  so a root can veto (say) removing a shipped order line
  (`AuditableAggregateRootEntity.cs:61-93`).
- `GetChildOrNotFound<TChild, TChildId>` finds an *active*, non-soft-deleted child by id or returns an
  [`Error.NotFound`](group-01-result-error-handling.md#error) failure
  (`AuditableAggregateRootEntity.cs:106-123`).
- `RemoveChildOrNotFound<TChild, TChildId>` is that lookup followed by the child's own `Delete()`,
  short-circuiting on either failure and handing the deleted child *back* rather than consuming it,
  because which domain event a removal raises is aggregate vocabulary the framework must not invent
  (`AuditableAggregateRootEntity.cs:159-179`).
- `RestoreChild<TChild, TChildId>` brings a soft-deleted child back (BR-135). It takes the child as an
  instance rather than an id, because a soft-deleted row is excluded by the global query filter and is
  not reachable through the loaded collection: the caller resolves it with an `ignoreQueryFilters` read
  and hands it in. The helper enforces only the "must actually be soft-deleted" rule, calls
  `Reactivate()`, and re-adds the child only when no collection member already carries its `Id`
  (`AuditableAggregateRootEntity.cs:213-250`, the duplicate guard at `:244`). Its `TChild` is
  constrained to [`IReactivatable`](#ireactivatable), which is exactly how the type system expresses
  "resurrection is opt-in".
- `DeleteChildren<TChild, TChildId>` cascades a soft delete across a child collection, skipping
  already-deleted children so re-deleting a parent stays idempotent, and combining the failures into one
  result (`AuditableAggregateRootEntity.cs:274-293`).

`RemoveDomainEvents` is worth pausing on: it takes out exactly the events the persistence layer
captured, matched by **reference** equality (`AuditableAggregateRootEntity.cs:44`), because two
structurally equal events raised separately are still two distinct occurrences. Only aggregate roots
raise domain events, and that is how the persistence layer knows where to look. This rung is the
clearest [Rubric §4, Domain-Driven Design] and [Rubric §6, CQRS & Event-Driven] expression in the
codebase: invariants are enforced *inside* the boundary, and state changes are announced as events
rather than leaked as side effects.

## Three opt-in markers beside the chain

Not every cross-cutting capability belongs on the inheritance chain, because not every entity should
pay for it. [`ITenantEntity`](#itenantentity)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/ITenantEntity.cs:37`) declares a single
read-only `string TenantId` (`ITenantEntity.cs:43`), and marking an entity with it buys two behaviors
at once. On reads, a **named** `Tenant` global query filter is applied alongside the existing
`SoftDelete` filter (`ApplyTenantFilters` at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs:68`
and `entity.HasQueryFilter(TenantFilterName, filter)` at `ApplicationDbContext.QueryFilters.cs:126`, with the filter
name constant at `ApplicationDbContext.cs:191` and the soft-delete filter at `ApplicationDbContext.QueryFilters.cs:30`);
named filters compose with AND, so a tenant sees neither another tenant's rows nor soft-deleted ones. On
writes, [`TenantSaveChangesInterceptor`](group-07-persistence-ef-core.md#tenantsavechangesinterceptor)
stamps the value on insert and refuses a cross-tenant save, which is why the property is read-only on
the domain type: the value is not a caller's to choose (`ITenantEntity.cs:17-22`). The identifier is a
64-character `string` on purpose, because it arrives from a claim, a header, or configuration, all of
which are strings (`ITenantEntity.cs:24-27`). Adopting tenancy is three things together: marking
entities, calling `AddMultiTenancy(configuration)`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:366`), and setting
`Tenancy:Enabled`. Marking itself is not host-gated: the filter and the interceptor are always
present and inert only for unmarked entities, so a marked entity in a scope that resolved no tenant
fails closed, reading no rows and writing no tenanted row unless the scope was declared all-tenants
(`ITenantEntity.cs:28-35`, [ADR-073](https://ivanball.github.io/docs/adr/073-multi-tenancy-model.html)).

[`IAuditedEntity`](#iauditedentity)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAuditedEntity.cs:34`) is a pure marker, no
members at all, and it opts an entity into a field-level change history: every insert, update and
delete recorded as immutable rows by
[`AuditTrailSaveChangesInterceptor`](group-07-persistence-ef-core.md#audittrailsavechangesinterceptor)
into [`AuditTrailEntry`](group-07-persistence-ef-core.md#audittrailentry) rows. The doc comment is the
best explanation of why it is a marker and not a default: a trail is one row per changed property per
save, so trailing everything multiplies write volume without anyone asking for it
(`IAuditedEntity.cs:9-14`). It composes with [`IAuditableEntity`](#iauditableentity) but does not
require it, because the two answer different questions: `IAuditableEntity` stamps the CURRENT state,
`IAuditedEntity` records the SEQUENCE that produced it, and when both are present the trail rows see the
freshly stamped values because the trail is captured after the stamping interceptor has run
(`IAuditedEntity.cs:16-21`). Unlike tenancy marking, recording is host-gated behind
`AddAuditTrail(configuration)` (`DependencyInjection.Jobs.cs:113`) plus `AuditTrail:Enabled`, so
marking an entity in a host that never opted in is inert (`IAuditedEntity.cs:23-26`).

[`IReactivatable`](#ireactivatable)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IReactivatable.cs:19`) is the third marker and
the smallest: one `Result Reactivate()` member (`IReactivatable.cs:25`). It exists because
`AuditableBaseEntity.Undelete()` is non-public, so an entity that wants to support un-deletion publishes
that decision by implementing this interface, typically as
`public Result Reactivate() => Undelete();` (`IReactivatable.cs:5-17`). The payoff is compile-time: the
`RestoreChild` helper constrains its child to `IReactivatable`, so a child that never opted in simply
cannot be restored through the framework. All three markers are [Rubric §8, Data Architecture] and
[Rubric §30, Compliance/Privacy/Data Governance] concerns
([ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html) for the trail), and each costs nothing
where it is not used (a marker is inert on unmarked entities, and the trail records nothing in a host
that never opted in), which is the [Rubric §31, Cost/FinOps] half of the same
decision.

## How a domain event leaves an aggregate

The runtime flow ties this group to the events/outbox group. A command handler loads an aggregate,
calls a business method, and that method calls `AddDomainEvent(...)`; the event sits in the aggregate's
private list, doing nothing yet. On save, EF Core interceptors take over.
[`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
captures every tracked [`IAggregateRoot`](#iaggregateroot) that has pending events via
`context.ChangeTracker.Entries<IAggregateRoot>()`, snapshotting each aggregate's event list at capture
time
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs:267`,
`:261-271`), serializes them into [`OutboxMessage`](group-04-events-outbox.md#outboxmessage) rows **in
the same transaction** as the data (`DomainEventSaveChangesInterceptor.cs:297-315`), then after a
successful save dispatches the local [`IDomainEvent`](group-04-events-outbox.md#idomainevent)s in
process, marks their outbox rows processed, and removes exactly the captured events from each aggregate
(`DomainEventSaveChangesInterceptor.cs:421-439`, `:481-484`). That last step is why `IAggregateRoot` carries
`RemoveDomainEvents`: clearing wholesale would also discard anything a handler raised on the same
aggregate during in-process dispatch, and those events would never dispatch and never reach the outbox
(`IAggregateRoot.cs:28-34`). `ClearDomainEvents` stays on the contract, but the persistence pipeline
does not call it (`IAggregateRoot.cs:18-22`). Integration events
([`IIntegrationEvent`](group-04-events-outbox.md#iintegrationevent)) deliberately get rows but no
in-process dispatch; the [`OutboxProcessor`](group-04-events-outbox.md#outboxprocessor) publishes them
(`DomainEventSaveChangesInterceptor.cs:285-287`, `:301-304`). Two cases skip that path: a local event
nothing in the host handles gets no row and no dispatch (`:296-297`), and with no outbox table (Cosmos,
for example) or an outbox the host turned off, no rows are written and every event, integration events
included, is dispatched in process (`:319-325`). Inside a transactional command the whole flush is
deferred until after commit: on an open transaction `DispatchAndFinalizeAsync` removes the captured
events and queues the flush through `DeferUntilCommit` onto a per-context work list
(`DomainEventSaveChangesInterceptor.cs:397-403`, `:192-193`, the list at `:88`), which runs after a
successful commit and is dropped on rollback (`FlushDeferredAsync` at `:170`, `DropDeferred` at `:202`),
so a handler never acts on state that could still roll back. The [`DomainEntityState`](#domainentitystate) enum (`Unchanged`/`Added`/`Updated`/`Deleted`, with
explicit numeric values at
`MMCA.Common/Source/Core/MMCA.Common.Domain/Enums/DomainEntityState.cs:9-12`) is the small vocabulary an
event uses to say *what kind* of change happened, and it is the discriminator the CRUD lifecycle
taxonomy is built on ([ADR-083](https://ivanball.github.io/docs/adr/083-crud-lifecycle-event-taxonomy.html)).
The aggregate base is the producer end of the at-least-once outbox pipeline
([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)); the consumer end lives in
[Group 04](group-04-events-outbox.md).

Two domain-side declarations shape what that pipeline does with an event, and both live here rather
than in infrastructure because they are properties of the *contract*, not of the transport.
[`EventNameAttribute`](#eventnameattribute)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/EventNameAttribute.cs:32`) pins a stable
serialization identity such as `"Sales.OrderPlaced.v1"` (`EventNameAttribute.cs:35`, rejecting an empty
or whitespace name at construction at `:45`). Without it an outbox row records the event's CLR
assembly-qualified name, so renaming the class or moving it to another namespace or assembly orphans
every row already written under the old name; with it, the row records a name no refactoring touches
(`EventNameAttribute.cs:8-11`). The catch is timing: it changes only what NEW rows store, so applying it
while the outbox holds pending rows is a two-step move, drain first and then rename
(`EventNameAttribute.cs:15-19`). [`EventNameResolver`](group-04-events-outbox.md#eventnameresolver)
reads the attribute in both directions
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/EventNameResolver.cs:37` and
`:80`), and a versioned name leaves room for the upcasting path
([ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html)).

[`IHasOrderingKey`](#ihasorderingkey)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IHasOrderingKey.cs:34`) is the opt-in ordering
contract: an event returns a key naming the entity whose stream must stay sequential, typically the
aggregate id, or `null` to opt that individual instance out (`IHasOrderingKey.cs:36-40`). The outbox
copies the value onto the row it writes
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs:203`) and the
processor refuses to claim a row while an earlier unprocessed, non-dead-lettered row carries the same
key in the same data source
(the shared `WhereNotBlocked` predicate at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Fetch.cs:158-163`,
applied by the claim at `OutboxProcessor.Claim.cs:131`, the claim-side rationale at `OutboxProcessor.Claim.cs:17-24`,
with an in-batch one-row-per-key guard at `OutboxProcessor.Claim.cs:98`), so ordering holds across batches and across scaled-out replicas
rather than only within one batch. Read the doc comment before adopting it, because the trade-off is
explicit: this is head-of-line blocking by design, so keys must be as NARROW as the requirement really
is (one key per aggregate serializes that aggregate, a constant key serializes the whole outbox), and a
dead-lettered row stops blocking so one poison event cannot freeze its key forever
(`IHasOrderingKey.cs:17-24`). That pairing of a domain-declared intent with an indexed infrastructure
predicate (the filtered `IX_OutboxMessages_Ordering` index on `(OrderingKey, OccurredOn)` at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs:125-130`) is a compact [Rubric §12, Performance & Scalability] and
[Rubric §29, Resilience & Business Continuity] example.

## Value objects, invalid instances cannot exist

The second family models concepts with **no identity**: two `Money(10, USD)` are equal because their
values match, not because they are the same row. [`ValueObject`](#valueobject) is the cheapest possible
base, `public abstract record ValueObject;`
(`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/ValueObject.cs:8`), so every value object
inherits compiler-generated structural equality for free, while immutability is not inherited but
enforced by the `ValueObjectsAreImmutableSealedInShared` fitness rule described below (the canonical
Value Object teaching is in [primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to)).

`Address`, `Email`, and `Money` share the **private-constructor + static `Create` factory returning
[`Result<T>`](group-01-result-error-handling.md#result)** idiom (`Currency`, below, has no `Create`
and exposes fixed members plus `FromCode` instead): you cannot `new` one, and the only way in from
application code runs through validation, so code cannot build an invalid `Email`, `Money`, or
`Address`. Each of the three also has a private `[JsonConstructor]` round-trip constructor that
deserialization uses and that does not go through `Create`, so a `Money` read from JSON may carry
excess scale
(`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Money.cs:138-139`; the guards that
constructor does apply are covered below)
([ADR-068](https://ivanball.github.io/docs/adr/068-value-objects-as-validated-primitives.html)).
The validation logic itself is factored out into static *invariants* classes,
[`AddressInvariants`](#addressinvariants)
(`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/AddressInvariants.cs:9`),
and [`EmailInvariants`](#emailinvariants)
(`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/EmailInvariants.cs:11`), which also
publish the length constants that EF entity configurations and FluentValidation validators reuse
(`Email` at 256 characters, `EmailInvariants.cs:14`; the six address field limits at
`AddressInvariants.cs:12-27`), so the
field-length rules have **one source of truth**. [`CommonInvariants`](#commoninvariants)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs:14`) is the reusable lower
layer that Domain-level invariants delegate to (`AddressInvariants` and `EmailInvariants` sit below it
in Shared and carry their own checks), and it has grown into a 27-method toolbox: the
string/id basics `EnsureStringIsNotEmpty` (`:31`), `EnsureStringMaxLength` (`:48`),
`EnsureIdIsNotDefault<TId>` (`:64`) and `EnsureBytesAreNotEmpty` (`:80`); the numeric checks
`EnsureIntIsPositive` (`:95`), `EnsureMoneyIsNotNegative` (`:111`), `EnsureNullableIntIsPositive`
(`:505`) and `EnsureIntIsNotNegative` (`:521`); the collection checks `EnsureCollectionIsNotEmpty<T>`
(`:127`), `EnsureCollectionIsEmpty<T>` (`:422`), `EnsureCountIsWithin` (`:405`) and
`EnsureValuesAreUnique<T>` (`:443`); the string-shape checks `EnsureStringLengthIsWithin` (`:288`),
`EnsureOptionalStringMaxLength` (`:311`), `EnsureUrlIsWellFormed` (`:362`) and
`EnsureUrlIsAbsoluteHttps` (`:388`); the typed checks `EnsureEnumIsDefined<TEnum>` (`:178`),
`EnsureEndIsNotBeforeStart<T>` (`:199`), the two `EnsureEndIsAfterStart<T>` overloads (`:247`, `:266`)
and `EnsureTimeZoneIsValid` (`:335`); the boolean assertions `EnsureFlagIsTrue` (`:473`) and
`EnsureFlagIsFalse` (`:489`); the two preference checks `EnsurePreferredCultureIsValid` (`:143`)
and `EnsurePreferredThemeIsValid` (`:159`, matching the `light`/`dark` constants at
`CommonInvariants.cs:17-20` case-insensitively); plus the two `bool` predicate overloads
`IsEndAfterStart<T>` (`:215`, `:230`). The other 25 each return a `Result`, and a calling invariants
class folds them together with `Result.Combine` so one call reports every broken rule at once, as the
framework's own push-notification invariants do
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/Invariants/PushNotificationInvariants.cs:19-26`). This whole family is the [Rubric §4, Domain-Driven Design] and
[Rubric §1, SOLID] (the factory enforces invariants; invariants are a single-responsibility unit) story.

The concrete value objects split into a few patterns worth knowing up front:

- **Owned-type composites**: [`Address`](#address)
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Address.cs:16`) and [`Money`](#money)
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Money.cs:22`) are stored by EF as `OwnsOne`
  nested columns; both carry `[DataContract]` with ordered `[DataMember(Order = n)]` properties to pin
  the serialization shape (`Address.cs:19-40`, `Money.cs:21-42`). `Address` requires only
  `AddressLine1` and leaves the other five fields optional for international formats
  (`Address.cs:69-78`). `Money` is the richest: it pairs a `decimal Amount` with a
  [`Currency`](#currency), refuses in `Create` an amount whose value needs more decimal places than
  the currency's `MinorUnits` allows, with an `ExcessScale` failure, so the in-memory value equals what
  the `decimal(18,2)` column stores (trailing zeros do not count: 10.500 USD is accepted, 10.005 USD is
  not; `Money.cs:104-119`, the error at `Money.cs:34`), defines `+` and `*` operators *and* a
  `Result`-returning `Add` (`Money.cs:152`, `:164`, `:175`), and treats `Currency.None` as an additive identity so `Money.Zero()`
  works as an accumulator seed regardless of the eventual currency (`Money.cs:199-210`). Note the
  asymmetry worth remembering: the `+` operator *throws* `InvalidOperationException` on a currency
  mismatch (`Money.cs:157`) while `Add` returns a `CurrencyMismatch` failure (`Money.cs:180`), so prefer
  `Add` in domain code. Because JSON and EF materialize `Money` through its round-trip constructor
  rather than through `Create`, that constructor guards the wire on its own: a missing or `null`
  currency throws `JsonException` (`Money.cs:61-71`), the same exception an EF value converter that
  yields `null` gets, because that is a broken contract rather than a value (`Money.cs:53-55`), and
  the type implements `IJsonOnDeserialized`
  (`Money.cs:22`) to refuse a non-zero amount carrying the `Currency.None` sentinel (`Money.cs:82-88`),
  so a malformed payload becomes a 400 rather than a value whose amount the arithmetic silently drops.
  That callback is JSON-only, so a stored row is never refused on read (`Money.cs:78-79`). `Money` also
  asks to be mapped through the shipped `OwnsMoney` helper rather than a hand-rolled `OwnsOne` block,
  so the currency round-trip fallback is not re-typed per entity (`Money.cs:15-20`).
- **Closed enumeration**: [`Currency`](#currency)
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Currency.cs:16`) is a record with a private
  constructor taking a code and its ISO 4217 minor units (`Currency.cs:33`), exposed as `MinorUnits`
  (2 for both members, `Currency.cs:46`), and a fixed `All` set of exactly `Usd` and `Eur`
  (`Currency.cs:66-70`), plus an `internal` `None` sentinel that is deliberately *not* in `All`
  (`Currency.cs:25`) and crosses the wire only as the empty code of a zero amount
  (`Currency.cs:10-13`). Besides the public static `Usd`, `Eur` and `All` members (`Currency.cs:28`,
  `:31`, `:66`), `FromCode` resolves one from its code and matches case-insensitively
  (`Currency.cs:53-63`), and [`CurrencyJsonConverter`](#currencyjsonconverter) (`Currency.cs:85`)
  serializes it as its bare ISO-4217 code on the wire, reading the empty code back as `None` so a
  serialized `Money.Zero()` round-trips (`Currency.cs:95-99`) and throwing a `JsonException` on a
  non-string token or an unknown code (`Currency.cs:90-91`, `:101-103`).
- **Converted scalar**: [`Email`](#email)
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Email.cs:16`) is stored via EF
  `HasConversion` (not `OwnsOne`) through the shipped `EmailValueConverter`, or
  `NullableEmailValueConverter` for an optional `Email?`, so the column stays a flat `nvarchar`
  (`Email.cs:7-13`). It normalizes on creation, trimming then lowercasing with `ToLowerInvariant`
  (`Email.cs:33-42`), and overrides `ToString` to return the underlying value (`Email.cs:47`).
- **Reference data, not a value object**: [`UsPostalRegions`](#uspostalregions)
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/UsPostalRegions.cs:12`) is a static
  class holding the USPS regions as an `All` list of [`UsPostalRegion`](#uspostalregion) code/name
  pairs (`UsPostalRegions.cs:15-32`, the record itself at `UsPostalRegions.cs:77`): the 50 states and
  DC, the five inhabited territories, and the three military regions, in that display order
  (`UsPostalRegions.cs:7-9`, `:14`). It answers three questions: `IsKnownCode` (case-insensitive,
  trimmed, `UsPostalRegions.cs:43`), `ToCode` (accepts a code or a full name such as `"Georgia"`, for
  addresses saved before a picker existed, and returns the upper-case code or `null`,
  `UsPostalRegions.cs:51-61`), and `IsValidZipCode` (5 digits or ZIP+4, through a source-generated
  regex with a 100 ms match timeout, `UsPostalRegions.cs:66-71`). The first two read a case-insensitive
  `FrozenSet` of codes and a `FrozenDictionary` of names built once from `All`
  (`UsPostalRegions.cs:34-38`), and the ZIP pattern spells its digits `[0-9]` rather than `\d` because
  .NET's `\d` also matches non-ASCII decimal digits such as Arabic-Indic or full-width ones
  (`UsPostalRegions.cs:69-70`). It lives in Shared so a UI state
  picker and server validation accept exactly the same codes (`UsPostalRegions.cs:9-10`); the server
  half is the US rule classes an app composes on top of `AddressValidator` under its own country
  condition (`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/UsAddressValidationRules.cs:12-14`),
  where `UsStateRules<T>` and `UsZipCodeRules<T>` call `IsKnownCode` and `IsValidZipCode`
  (`UsAddressValidationRules.cs:25`, `:40`).
  [`Address`](#address) itself stays country-neutral: the US rules are layered on by the caller.

## Smart enumerations, a closed set that can carry behavior

[`Enumeration<TEnumeration>`](#enumerationtenumeration)
(`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Enumeration.cs:77`) is the answer to a
recurring shape a CLR `enum` handles badly: a closed set of named members that need behavior hanging off
them (policies, rates, display rules) instead of a `switch` statement somewhere else
(`Enumeration.cs:13-18`). Members are declared as `public static readonly` fields on the derived type and
discovered by reflection over that type's own declared fields on first use, then frozen into a
`ReadOnlyCollection` plus two `FrozenDictionary` lookups keyed by value and by name
(`Enumeration.cs:80-88`, `Enumeration.cs:171`); `All`, `FromValue`, and `FromName` read from those
(`Enumeration.cs:111`, `:121`, `:142`). The two resolvers return
[`Result<TEnumeration>`](group-01-result-error-handling.md#result) with `Enumeration.UnknownValue` /
`Enumeration.UnknownName` codes rather than throwing, which is the same contract every value-object
factory in this group honors. Plain CLR enums stay the default, and this base is the documented opt-in
for the one case they cannot cover
([ADR-104](https://ivanball.github.io/docs/adr/104-smart-enums-as-opt-in-capability.html)).

The interesting part is what it deliberately does *not* do. It does **not** derive from
[`ValueObject`](#valueobject), because the `ValueObjectsAreImmutableSealedInShared` fitness rule
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Immutability.cs:56`)
requires every concrete `ValueObject` derivative to be sealed, to live in the Shared layer and to
expose no public mutable setter, so deriving would pin every concrete enumeration to Shared and to
`sealed`, which is not where a consumer declares a per-module set; the rule names no record and does
not forbid the static-field idiom this type exists for (`Enumeration.cs:27-33`). It also does not implement
`IEquatable<T>`, for the same S4035 reason [`BaseEntity<TIdentifierType>`](#baseentitytidentifiertype)
does not; equality is a type-guarded `Equals(object?)` override instead (`Enumeration.cs:43-48`,
`Enumeration.cs:158`). On the wire, [`EnumerationJsonConverterFactory`](#enumerationjsonconverterfactory)
(`Enumeration.cs:201`) walks the base chain to confirm a type is the self-referencing closed type and no
further derivative (`Enumeration.cs:204-205`, `:219-228`), then builds the private nested
[`EnumerationConverter<TEnumeration>`](#enumerationconvertertenumeration) (`Enumeration.cs:230`), which
writes the member's `Name` and reads it back through `FromName`, throwing `JsonException` on a non-string
token or an unknown name (`Enumeration.cs:233-248`) as `CurrencyJsonConverter` does, except that an
empty string is an unknown name here while `CurrencyJsonConverter` reads it back as `Currency.None`
(`Currency.cs:98-99`), so the
non-MVC paths (cache, outbox, integration events, typed `HttpClient` calls) fail the same way MVC model
binding does. Note the registration gotcha the doc comment calls out: System.Text.Json reads
`[JsonConverter]` off the type being converted without walking base types, so a concrete enumeration
either repeats the attribute or the host registers the factory once in `JsonSerializerOptions.Converters`
(`Enumeration.cs:50-55`). This is a [Rubric §9, API & Contract Design] and [Rubric §15, Best Practices &
Code Quality] decision: one serialization shape, chosen once, with the trade-off written down where the
next reader will find it.

## Governance markers, metadata that other layers act on

The last family is tiny attributes and helpers that carry *intent* the rest of the stack reads
reflectively. [`PiiAttribute`](#piiattribute)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/PiiAttribute.cs:37`) tags a property as
data-subject PII, and it is a sealed, property-only, inherited, single-use attribute (`PiiAttribute.cs:36-37`).
Several governance mechanisms rely on the marker (`PiiAttribute.cs:5-23`), and two of them shape this part. First, an architecture fitness test asserts that any entity
declaring a `[Pii]` property also implements [`IAnonymizable`](#ianonymizable), so every piece of
personal data has an erasure path (`PiiConventionTests`, driven by the shared `PiiConventionTestsBase`,
at `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/PiiConventionTests.cs:26` over the rule
body at
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Governance.cs:11-17`; inside
the framework the scan is not vacuous, `PiiConventionTests.cs:12-13`: `RefreshSession` carries `[Pii]`
properties and implements `IAnonymizable`,
`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs:48`). Second, the audit trail masks the marked values, and
[`PiiRedactor`](#piiredactor)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Privacy/PiiRedactor.cs:19`) is the small static helper
that mechanism shares. It carries exactly two public members: the `RedactedToken` constant `"[REDACTED]"`
(`PiiRedactor.cs:22`) and the type probe `HasPii(Type)` (`PiiRedactor.cs:32`), which answers whether
a type declares any readable, non-indexer public instance property marked `[Pii]`. The probe goes
through `Attribute.IsDefined(..., inherit: true)` rather than the `PropertyInfo` instance method, so an
override of a marked base property counts even when it does not repeat the marker
(`PiiRedactor.cs:36-42`), and the answer per type is cached in a `ConcurrentDictionary<Type, bool>`
(`PiiRedactor.cs:24`, `:35`) so asking on a hot save path costs one dictionary read
(`PiiRedactor.cs:14-18`). A masked value is replaced wholesale, never truncated or hashed, because even
a value's length or hash can leak information about a data subject (`PiiRedactor.cs:15-16`).
[`AuditTrailSaveChangesInterceptor`](group-07-persistence-ef-core.md#audittrailsavechangesinterceptor)
calls `PiiRedactor.HasPii` per entity type and writes `PiiRedactor.RedactedToken` on *both* sides of a
change for a `[Pii]` property
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs:341`,
`:365-366`), and does the same for the value columns of an owned entry (`:429`, `:450-451`), so the
trail never becomes a second, unerasable copy of a data subject's personal data.

[`SensitiveAttribute`](#sensitiveattribute)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/SensitiveAttribute.cs:21`) is the deliberate
counterpart for values that are secret but are *not* personal data: a hash, a salt, an API key, a
signing secret (`SensitiveAttribute.cs:3-5`). It shares `[Pii]`'s shape exactly, a sealed,
property-only, inherited, single-use attribute (`SensitiveAttribute.cs:20`). Keeping the two
markers separate is the point: a `[Sensitive]` property does not make `PiiRedactor.HasPii` true and
does not oblige the entity to implement [`IAnonymizable`](#ianonymizable) (`SensitiveAttribute.cs:7-10`), so tagging a credential never drags a
non-personal entity into the erasure convention. At run time its consumer is the audit trail (a
packaged fitness rule also reads the marker,
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.AuditedSecrets.cs:12`):
the interceptor folds every `[Sensitive]` property into a per-type cached set of credential names
(`AuditTrailSaveChangesInterceptor.cs:814-841`, the attribute probe at `:837`), and a property in that
set is written as the same `RedactedToken` on both sides of the change regardless of whether the type
carries any PII (`AuditTrailSaveChangesInterceptor.cs:776-779`). The password hash and salt of an
`IAuthUser` entity, and the two-factor secret and recovery-code hashes of an `ITwoFactorUserState`
entity, are treated the same way without any marker, so the attribute is for the secrets the
framework cannot recognize on its own (`SensitiveAttribute.cs:15-17`; the built-in set is the
members of `CredentialInterfaces = [typeof(IAuthUser), typeof(ITwoFactorUserState)]`,
`AuditTrailSaveChangesInterceptor.cs:146`, resolved through the interface map at `:820-834`, with
`IsTwoFactorEnabled` kept readable as audited state at `:848-849`).

[`IAnonymizable`](#ianonymizable)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAnonymizable.cs:22`) defines the erasure
contract itself: an idempotent `Anonymize()` returning
[`Result`](group-01-result-error-handling.md#result) (`IAnonymizable.cs:30`) that an application-layer
handler invokes to overwrite personal fields in place while keeping the row for referential integrity
and audit history. Fields that must remain retrievable are persisted through the AES-256-GCM
`EncryptedStringConverter` instead (`IAnonymizable.cs:16-20`). Together these are the [Rubric §11,
Security] and [Rubric §30, Compliance/Privacy/Data Governance] story, and they are why soft-delete and
erasure are *different* mechanisms
([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html), cited at
`IAnonymizable.cs:19`): soft-delete hides a row but keeps its data, anonymize destroys the data but
keeps the row.

[`IdValueGeneratedAttribute`](#idvaluegeneratedattribute)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/IdValueGeneratedAttribute.cs:12`) marks a class
whose id the database generates (SQL Server `IDENTITY`); factory methods consult it at runtime through
[`EntityTypeExtensions`](#entitytypeextensions)'s `IsIdValueGenerated`, a C# `extension(Type)` member
that is a `GetCustomAttribute` probe cached per type
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Extensions/EntityTypeExtensions.cs:36-50`), to decide
whether to assign an explicit id or leave it `default` for the database to fill. This is the same
attribute the equality caveat above turns on, which is why the two types are worth reading together.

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
> MMCA.Common.Domain · `MMCA.Common.Domain.Enums` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Enums/DomainEntityState.cs:7` · Level 0 · enum

- **What it is**: describes the state change that triggered a domain event: `Unchanged`, `Added`,
  `Updated`, `Deleted`.
- **Depends on**: nothing first-party.
- **Concept**: a small payload enum for domain events. `[Rubric §6, CQRS & Event-Driven]` assesses
  whether events carry enough context to be acted on; when an aggregate raises an event about itself or
  a child, this enum communicates *what kind* of change happened so handlers can filter and react
  appropriately.
- **Walkthrough**: four explicitly-numbered members (`DomainEntityState.cs:9-12`); `Unchanged = 0` so
  the default value is the no-op state.
- **Why it's built this way**: explicit numeric values make the enum stable across serialization (a
  reordering will not change the wire meaning), relevant since these values travel inside events. The
  enum also collapses what would otherwise be three near-identical event types per entity
  (`Added`/`Updated`/`Deleted`) into one, which is exactly the rationale recorded on
  [`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype)
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/DomainEvents/EntityChangedEvent.cs:5-8`, taxonomy
  recorded in [ADR-083](https://ivanball.github.io/docs/adr/083-crud-lifecycle-event-taxonomy.html)).
- **Where it's used**: it is the first positional member of
  [`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype)
  (`EntityChangedEvent.cs:24-26`), so every derived per-entity change event carries it; the base's own
  usage note spells out the convention (`EntityChangedEvent.cs:10-13`): raise `Added` from factories,
  `Updated` from mutation methods, `Deleted` from `Delete()`. Aggregates follow it literally (for
  example [`Category`](group-17-conference-domain.md#category) at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/Category.cs:75,100,116`
  for the root and `Category.cs:152,186,203` for its child items), and handlers short-circuit on it
  (for example
  `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Points/DomainEventHandlers/SessionQuestionSubmittedPointsHandler.cs:65`).

### EventNameAttribute
> MMCA.Common.Domain · `MMCA.Common.Domain.Attributes` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/EventNameAttribute.cs:32` · Level 0 · class (sealed attribute)

- **What it is**: declares a **stable serialization identity** for a domain or integration event, used
  wherever the event is stored rather than passed in memory: the outbox row that carries it to the bus
  and the inbox row that dedupes it on the consumer side.
- **Depends on**: `System.Attribute` (BCL) only. It is read by
  [`EventNameResolver`](group-04-events-outbox.md#eventnameresolver) in Infrastructure.
- **Concept introduced, contract identity versus CLR identity.** `[Rubric §9, API & Contract Design]`
  (assesses whether a published contract has a name independent of its implementation) and
  `[Rubric §15, Best Practices & Code Quality]` (assesses whether an ordinary refactoring can break persisted data).
  The problem the attribute solves is stated in its own doc comment (`EventNameAttribute.cs:3-13`):
  without it, an outbox row records the event's CLR assembly-qualified name, so renaming the class,
  moving it to another namespace, or moving it to another assembly orphans every row already written
  under the old name (the processor cannot resolve the type and eventually dead-letters it). With it,
  the row records a name that no refactoring changes. `[Rubric §7, Microservices Readiness]` also
  applies: once an event crosses a service boundary, its name is part of the wire contract, and a
  contract name such as `"Sales.OrderPlaced.v1"` is exactly what a consumer in another deployable
  binds to.
- **Walkthrough**
  - `[AttributeUsage(AttributeTargets.Class, Inherited = false, AllowMultiple = false)]`
    (`EventNameAttribute.cs:31`). `Inherited = false` is load-bearing: a derived event does not
    silently borrow its base's identity, and
    [`EventNameResolver`](group-04-events-outbox.md#eventnameresolver) reflects with `inherit: false`
    to match (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/EventNameResolver.cs:37`).
  - A primary constructor takes the name and `Name` exposes it (`EventNameAttribute.cs:32,35`).
  - `Validated(string)` (`EventNameAttribute.cs:43-47`) runs
    `ArgumentException.ThrowIfNullOrWhiteSpace` at construction (line 45): a blank identity would be
    stored on every row of that event and could never be resolved back to a type, so the failure is
    moved to type-load time rather than discovered in a dead-letter queue.
  - The remarks (`EventNameAttribute.cs:14-24`) carry two operational rules. First, the attribute only
    changes what **new** rows store, so rows already persisted under a CLR name keep resolving by that
    name and stop resolving if it goes away: adopting it while an outbox holds pending rows is a
    two-step move (drain, then rename). Second, the name must be unique across the events a host can
    resolve, because reverse lookup matches on it; a versioned contract name leaves room for the
    upcasting path ([ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html))
    when the payload itself changes shape. The doc includes a worked example (lines 25-28).
- **Why it's built this way**: the attribute lives in **Domain** with no infrastructure reference, so
  the contract identity is declared next to the event it names, while the two places that consume it
  (outbox write, inbox dedupe key) stay in Infrastructure. The decision and its trade-off are recorded
  in [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html) (`003-outbox-dual-dispatch.md:283-295`).
- **Where it's used**: the single reader is
  [`EventNameResolver`](group-04-events-outbox.md#eventnameresolver)
  (`EventNameResolver.cs:18`), which caches the declared name per type including the `null` "no
  attribute" answer (`EventNameResolver.cs:25,34-37`) and exposes three views: `GetStorageName`
  (declared name, else assembly-qualified name, `:47-51`) written into
  [`OutboxMessage`](group-04-events-outbox.md#outboxmessage)`.EventType`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs:188`);
  `GetInboxName` (declared name, else short type name, `:59-60`) used as the inbox dedup key by
  `IntegrationEventConsumer`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumer.cs:81`) and
  `UpcastingIntegrationEventConsumer` (`.../UpcastingIntegrationEventConsumer.cs:73`); and
  `FindTypeByDeclaredName` (`:75-81`), the reverse lookup that scans loaded assemblies when a stored
  name is not a CLR type name, reached from `OutboxMessage`'s cached type resolution
  (`OutboxMessage.cs:260`) and degrading gracefully past an unloadable assembly (`:90-100`).
  Applied today to the framework's own
  [`OutputCacheEvictionRequested`](group-04-events-outbox.md#outputcacheevictionrequested)
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/IntegrationEvents/OutputCacheEvictionRequested.cs:28`)
  and, in the apps, to fourteen events. ADC's nine: `UserRegistered`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Users/IntegrationEvents/UserRegistered.cs:37`),
  `UserDeleted` (`.../UserDeleted.cs:29`), `TicketHolderInvited` (`.../TicketHolderInvited.cs:31`),
  `UserEmailVerified` (`.../UserEmailVerified.cs:30`), `SpeakerLinkedToUser`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/IntegrationEvents/SpeakerLinkedToUser.cs:16`),
  `SpeakerUnlinkedFromUser` (`.../SpeakerUnlinkedFromUser.cs:14`), `SessionFeedbackSubmitted`
  (`.../Sessions/IntegrationEvents/SessionFeedbackSubmitted.cs:20`), `EventFeedbackSubmitted`
  (`.../Events/IntegrationEvents/EventFeedbackSubmitted.cs:19`), `AttendeeCheckedIn`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/CheckIns/IntegrationEvents/AttendeeCheckedIn.cs:24`);
  Store's four: `ProductVariantChanged`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/IntegrationEvents/ProductVariantChanged.cs:33`),
  `ProductInfoChanged` (`.../ProductInfoChanged.cs:26`), `CustomerErased`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Shared/Customers/IntegrationEvents/CustomerErased.cs:21`),
  `OrderFulfilled`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/Orders/IntegrationEvents/OrderFulfilled.cs:23`);
  and Helpdesk's `TicketOpenedIntegrationEvent`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/Tickets/IntegrationEvents/TicketOpenedIntegrationEvent.cs:16`).
  Covered by `OutboxMessageTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Outbox/OutboxMessageTests.cs:26`) and
  `IntegrationEventConsumerTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Consumers/IntegrationEventConsumerTests.cs:22`).
- **Caveats / not-in-source**: uniqueness of the declared name is a documented requirement
  (`EventNameAttribute.cs:20-22`) enforced at test time, not at runtime. The architecture rule
  `EventNamesAreUnique`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.Events.cs:53`)
  groups every concrete class in the assemblies of a repo's architecture map by declared name,
  ordinally, and fails on any name two types share (`ArchitectureRules.Events.cs:57-72`); a repo runs it
  through `EventNames_ShouldBe_Unique`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/EventConventionTestsBase.cs:31`).
  There is no startup check, so a type outside the scanned map is not covered, and at runtime
  `FindTypeByDeclaredName` simply takes the first match its assembly scan produces
  (`EventNameResolver.cs:79`).

### IAuditableEntity
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAuditableEntity.cs:8` · Level 0 · interface

- **What it is**: the contract for entities that support **soft-delete** and **audit tracking**:
  `IsDeleted`, `CreatedOn/By`, `LastModifiedOn/By`, `DeletedOn/By`.
- **Depends on**: nothing first-party (uses the `UserIdentifierType` alias).
- **Concept introduced, soft-delete + centralized audit.** `[Rubric §8, Data Architecture]`
  (assesses soft-delete + global query filters and audit fields stamped centrally, not per-handler).
  Entities are never hard-deleted; `IsDeleted` (`IAuditableEntity.cs:11`) flips to `true` and EF global
  query filters hide the row. The audit fields (`CreatedOn` line 14, `CreatedBy` line 17,
  `LastModifiedOn?` line 20, `LastModifiedBy?` line 23, `DeletedOn?` line 26, `DeletedBy?` line 29) are
  **read-only from the domain's view**: the doc comment (lines 4-7) states infrastructure populates
  them in `SaveChangesAsync` via EF's `ChangeTracker`. So the domain *declares* the audit contract; the
  *stamping* happens centrally in one interceptor
  ([`AuditSaveChangesInterceptor`](group-07-persistence-ef-core.md#auditsavechangesinterceptor)).
  This is also `[Rubric §30, Compliance, Privacy & Data Governance]` (an audit trail supports
  accountability) and ties to [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html) (soft-delete vs. erasure).
- **Walkthrough**: seven getter-only properties. `CreatedBy` is `UserIdentifierType`; the other two
  identifier members (`LastModifiedBy`, `DeletedBy`) are `UserIdentifierType?`, null until the
  corresponding transition happens, and they pair with their nullable timestamps so "when was this
  deleted, and by whom" is answerable from the row itself. No setters at all: the domain can *read*
  audit state but only infrastructure writes it.
- **Why it's built this way**: making audit a contract (not a base-class detail) lets the EF
  interceptor recognize "any `IAuditableEntity`" and stamp it uniformly; centralizing it is exactly the
  centralizing discipline §8/§15 reward. The identifier alias keeps "who" strongly named.
- **Where it's used**: implemented by [`AuditableBaseEntity<TIdentifierType>`](#auditablebaseentitytidentifiertype)
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs:13`, with private
  setters populated by EF, lines 20-45); recognized by the audit `SaveChanges` interceptor and the
  soft-delete query filter (G07), and read by
  [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext) when it decides
  whether a tenant index needs an `IsDeleted` second column
  (`.../Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs:99-101`). It answers "who touched this row
  last"; the *sequence* that produced the row is the separate, opt-in
  [`IAuditedEntity`](#iauditedentity) marker. Its `IsDeleted` flag is the counterpart that
  [`IAnonymizable`](#ianonymizable) deliberately does *not* satisfy on its own
  (see [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html), and the
  explicit statement of that gap in `IAnonymizable.cs:11-12`).

### IAuditedEntity
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAuditedEntity.cs:34` · Level 0 · interface (marker)

- **What it is**: an opt-in marker. An entity that carries it has every insert, update and delete
  recorded as an immutable field-level change history (who changed which field, from what to what,
  and when).
- **Depends on**: nothing first-party. The declaration is a bodyless interface,
  `public interface IAuditedEntity;` (`IAuditedEntity.cs:34`); all of the behavior lives in
  infrastructure that recognizes the marker.
- **Concept introduced, change history as a per-entity opt-in.** `[Rubric §30, Compliance, Privacy &
  Data Governance]` (assesses whether a system can answer "who changed this, and when" for the records
  where someone will actually ask) and `[Rubric §31, Cost/FinOps]` (assesses whether a capability's
  running cost is a decision rather than a default). The doc comment makes the trade-off explicit
  (`IAuditedEntity.cs:9-14`): a trail is **one row per changed property per save**, so trailing every
  entity multiplies write volume and storage without anyone asking for it. Marking entities one at a
  time makes that volume deliberate: trail the aggregates whose history will be demanded (an order, a
  permission grant, a ticket) and leave high-churn bookkeeping tables alone. This is also
  `[Rubric §8, Data Architecture]`, since the trail rows are written **in the same transaction** as the
  change they describe.
- **Walkthrough**: the type itself has no members; the four remarks paragraphs are the contract.
  - *Marker, not a global default* (`IAuditedEntity.cs:9-14`): the volume rationale above.
  - *Composes with [`IAuditableEntity`](#iauditableentity) but does not require it*
    (`IAuditedEntity.cs:16-21`): the two answer different questions. `IAuditableEntity` stamps the
    CURRENT state (who touched this row last); this marker records the SEQUENCE that produced it. An
    entity may carry either, both, or neither, and when both are present the trail rows see the freshly
    stamped values because capture runs after the stamping interceptor.
  - *Recording is host-gated* (`IAuditedEntity.cs:22-26`): nothing is written unless the host called
    `AddAuditTrail(configuration)` and set `AuditTrail:Enabled`. Marking an entity in a host that never
    opted in is inert: no table, no rows, no cost.
  - *Personal data is redacted at capture* (`IAuditedEntity.cs:27-32`): a property marked with
    [`PiiAttribute`](#piiattribute) records a redaction placeholder on both sides of the change, so the
    trail never becomes a second, unerasable copy of a data subject's personal data
    ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)).
- **Why it's built this way**: an empty interface is the cheapest thing a domain type can declare that
  infrastructure can key off, and it keeps the *policy* ("this aggregate's history matters") in the
  domain while the *mechanism* stays in EF Core. The decision is recorded in
  [ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html).
- **Where it's used**: the recognizer is
  [`AuditTrailSaveChangesInterceptor`](group-07-persistence-ef-core.md#audittrailsavechangesinterceptor)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs:84`),
  whose `ShouldAudit` predicate is `entry.Entity is IAuditedEntity` plus a framework-entity exclusion
  and a "being written" state check (`AuditTrailSaveChangesInterceptor.cs:266-269`, applied to the
  change-tracker entries at `:239`); it writes
  [`AuditTrailEntry`](group-07-persistence-ef-core.md#audittrailentry) rows and is registered last,
  after the audit and domain-event interceptors, so it diffs final values
  (`AuditTrailSaveChangesInterceptor.cs:33-36`). The host gate is `AddAuditTrail`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs:113`) plus
  [`AuditTrailSettings`](group-07-persistence-ef-core.md#audittrailsettings)`.Enabled`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSettings.cs:26`, an
  uninitialized `bool` and therefore `false` unless configured). Marked aggregates today: ADC's
  [`User`](group-24-identity-module.md#user)
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs:39`, rationale at
  `User.cs:32-35`), `Event`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs:24`), `Session`
  (`.../Sessions/Session.cs:22`), `Speaker` (`.../Speakers/Speaker.cs:30`), `CheckIn`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/CheckIns/CheckIn.cs:28`),
  `PointsEntry` (`.../Points/PointsEntry.cs:29`) and the Engagement `Ticket`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Tickets/Ticket.cs:30`); Store's
  `Product` and its child `ProductVariant`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/Product.cs:27`,
  `.../Products/ProductVariant.cs:24`), `ProductReview` (`.../Reviews/ProductReview.cs:30`),
  `Customer` (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Customers/Customer.cs:28`),
  `User` (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Users/User.cs:31`),
  `InventoryItem`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Inventory/InventoryItem.cs:22`), `Order`
  (`.../Orders/Order.cs:42`) and `ShoppingCart` (`.../ShoppingCarts/ShoppingCart.cs:24`); and
  Helpdesk's `Ticket`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/Ticket.cs:26`); the child
  `TicketComment` deliberately does NOT carry it, and says so
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/TicketComment.cs:13,17`).
  The opting-in hosts are the three ADC services
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:203`,
  `MMCA.ADC.Conference.Service/Program.cs:278`, `MMCA.ADC.Engagement.Service/Program.cs:129`), the
  three Store services (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:95`,
  `MMCA.Store.Identity.Service/Program.cs:102`, `MMCA.Store.Sales.Service/Program.cs:120`) and the
  Helpdesk web host (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:130`).
- **Caveats / not-in-source**: retention is not automatic. `AuditTrailSettings.RetentionDays` defaults
  to 90 (`AuditTrailSettings.cs:38`), but the doc comment states the purge only happens if the host
  also runs the scheduler; without it the trail still records and the table grows until an operator
  prunes it (`AuditTrailSettings.cs:32-36`).

### IBaseEntity<TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IBaseEntity.cs:7` · Level 0 · interface

- **What it is**: the base contract for every domain entity: a single strongly-typed, immutable
  identifier.
- **Depends on**: nothing first-party.
- **Concept introduced, entity identity.** `[Rubric §4, DDD]` (assesses aggregates/entities with
  clear identity). An **entity** (unlike a [value object](#valueobject)) *has* identity, it is the same
  thing across changes because its `Id` is the same. This interface is the minimal expression of that:
  `TIdentifierType Id { get; init; }` with `where TIdentifierType : notnull` (`IBaseEntity.cs:7-11`).
- **Walkthrough**: one `init` property (`IBaseEntity.cs:11`). `init` (set at construction, immutable
  after) encodes "an entity's identity is assigned once and never changes", and the doc comment
  (`IBaseEntity.cs:10`) says exactly this.
- **Why it's built this way**: generic id type so each entity binds its strong-id alias
  ([ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html)); the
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
> MMCA.Common.Domain · `MMCA.Common.Domain.Attributes` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/IdValueGeneratedAttribute.cs:12` · Level 0 · class (sealed attribute)

- **What it is**: marks an entity whose `Id` is **generated by the database** (for example SQL Server
  `IDENTITY`) rather than assigned by the application.
- **Depends on**: `System.Attribute` (BCL) only.
- **Concept introduced, attribute-driven behavior in the domain.** `[Rubric §8, Data Architecture]`
  (deliberate key-generation strategy). A factory method needs to know whether to assign an explicit
  `Id` or leave it `default` for the database to fill. Rather than hard-code that per entity, the
  decision is declared with this attribute and read reflectively at runtime
  ([`EntityTypeExtensions.IsIdValueGenerated`](#entitytypeextensions)). The doc comment
  (`IdValueGeneratedAttribute.cs:3-10`) describes exactly this. `[Rubric §3, Clean Architecture]`:
  this is a *domain-level* attribute (no EF reference), so the key-generation policy lives with the
  entity, not in infrastructure.
- **Walkthrough**: `[AttributeUsage(AttributeTargets.Class, Inherited = false, AllowMultiple = false)]`
  (line 11); the attribute body is empty (`sealed class IdValueGeneratedAttribute : Attribute;`, line
  12), it is a pure marker.
- **Why it's built this way**: `Inherited = false` means a subclass does not silently inherit
  database-generated semantics; the marker keeps key-generation policy *declarative* and co-located with
  the entity.
- **Where it's used**: read by [`EntityTypeExtensions`](#entitytypeextensions) (Level 1), whose
  `IsIdValueGenerated` extension property is a `GetCustomAttribute<IdValueGeneratedAttribute>()
  is not null` check cached per type
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Extensions/EntityTypeExtensions.cs:48-50`), and consumed by
  the data-source engines when they map an entity's key: the SQL Server, PostgreSQL and SQLite engines
  choose `ValueGeneratedOnAdd()` for a marked entity and `ValueGeneratedNever()` otherwise
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/SQLServerDataSourceEngine.cs:103-106`,
  `.../Engines/PostgreSQLDataSourceEngine.cs:102-105`, `.../Engines/SqliteDataSourceEngine.cs:99-102`),
  while the Cosmos engine refuses a marked entity at model build because Cosmos DB generates no keys
  (`.../Engines/CosmosDataSourceEngine.cs:98-104`),
  as well as by entity factory methods deciding whether to set `Id` (for example ADC's
  [`User`](group-24-identity-module.md#user), marked `[IdValueGenerated]` at
  `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs:38`).

### IHasOrderingKey
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IHasOrderingKey.cs:34` · Level 0 · interface

- **What it is**: an opt-in contract for a domain or integration event that must be delivered **in
  order** relative to other events sharing the same key. One member, `string? OrderingKey`
  (`IHasOrderingKey.cs:40`), returning a value that identifies the entity whose event stream must stay
  sequential, typically the aggregate id.
- **Depends on**: nothing first-party. Implemented on an event record, most often a
  [`BaseIntegrationEvent`](group-04-events-outbox.md#baseintegrationevent).
- **Concept introduced, per-key ordered delivery over an at-least-once outbox.**
  `[Rubric §6, CQRS & Event-Driven]` (assesses whether event delivery guarantees are explicit) and
  `[Rubric §29, Resilience & Business Continuity]` (assesses what happens when one message keeps
  failing). The outbox's default is unordered and fully parallel: rows are claimed and dispatched
  independently, which is what makes it fast and horizontally scalable, but it means two events raised
  from the same aggregate can reach the bus out of order. This interface buys ordering back **per
  key**, and the doc comment is unusually explicit about the price (`IHasOrderingKey.cs:17-24`): a
  keyed row that is failing and backing off blocks every later row with the same key until it succeeds
  or exhausts its retries. That is head-of-line blocking by design. Keys must therefore be as **narrow**
  as the requirement really is: one key per aggregate serializes that aggregate only, while a constant
  key serializes the whole outbox.
- **Walkthrough**
  - The summary (`IHasOrderingKey.cs:3-8`) fixes the usage shape: implement on the event record and
    return something like `"order-1042"` or `$"cart-{CartId}"`.
  - The enforcement paragraph (`:9-14`) states where ordering lives: the outbox copies the value onto
    the row it writes, and the processor refuses to claim a row while an EARLIER unprocessed,
    non-dead-lettered row carrying the same key exists in the same data source, so ordering holds
    across batches **and** across scaled-out processor replicas, not merely within one batch.
  - `OrderingKey` is `string?` and the nullability is meaningful (`:36-38`): returning `null` opts that
    individual event instance out of ordered delivery even though its type implements the interface.
    That is why the framework does an instance-level interface test rather than a type-level flag, and
    the code comment at the copy site says so
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs:200-203`).
- **Why it's built this way**: ordering is enforced at **claim** time rather than at fetch time, which
  is what makes it survive batching and scale-out
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Claim.cs:17-23`).
  Making it opt-in per event keeps the unordered fast path free: a batch containing no keyed row runs
  the plain claim, with no subquery for the optimizer to prove away
  (`OutboxProcessor.Claim.cs:52-57`). The decision is recorded in
  [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html) (`003-outbox-dual-dispatch.md:223-245`).
- **Where it's used**: [`OutboxMessage`](group-04-events-outbox.md#outboxmessage) copies the key onto
  the row it writes (`OutboxMessage.cs:128` for the column, `:203` inside `FromDomainEvent` at `:180`).
  [`OutboxProcessor`](group-04-events-outbox.md#outboxprocessor) enforces it in two places:
  `SelectOrderedCandidates` (`OutboxProcessor.Claim.cs:89-105`) keeps at most one row per key in this
  cycle's candidate set (`:98`), and `FilterUnblocked` (`OutboxProcessor.Claim.cs:127-131`) adds the
  `NOT EXISTS` predicate (the shared `WhereNotBlocked` guard at `OutboxProcessor.Fetch.cs:159-164`) to
  the claim update itself, so a second replica racing the same key loses on the row rather than on a
  check made before the race (`OutboxProcessor.Claim.cs:120-126`; the `DeadLetteredOn == null`
  conjunct at `OutboxProcessor.Fetch.cs:163` is what lets a dead-lettered predecessor stop blocking). The storage side is configured on
  [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext): a 200-character
  non-Unicode column (`.../Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs:86`) and the filtered
  `IX_OutboxMessages_Ordering` index over `(OrderingKey, OccurredOn)`, which stays empty for hosts that
  never declare a key (`ApplicationDbContext.FrameworkTables.cs:120-130`). Covered by `OutboxProcessorOrderingTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Outbox/Processing/OutboxProcessorOrderingTests.cs:106,188,204`)
  and `OutboxMessageTests` (`.../OutboxMessageTests.cs:151,159`).
- **Caveats / not-in-source**: no event in ADC, Store or Helpdesk implements this interface today; the
  only implementors in the workspace are test doubles in MMCA.Common's infrastructure tests
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Outbox/OutboxMessageTests.cs:21`,
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Interceptors/DomainEventSaveChangesInterceptorOutboxRoutingTests.cs:315`,
  `.../Interceptors/DomainEventSaveChangesInterceptorPerEventTests.cs:113` and
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/InProcessEventBusOutboxTests.cs:293`).
  The capability is shipped and
  tested, not exercised by an application event. Ordering is also **not** total under a timestamp tie:
  the predecessor test is on `OccurredOn` alone, so two rows sharing a key and an exact timestamp are
  ordered within a cycle by `Id` but neither blocks the other in SQL, which the code states as a
  deliberate non-guarantee (`OutboxProcessor.Claim.cs:26-31`).

### IRowVersioned
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IRowVersioned.cs:11` · Level 0 · interface

- **What it is**: a one-member contract for any entity that carries an optimistic-concurrency
  token, exposing `byte[] RowVersion` (`IRowVersioned.cs:18`). Its doc comment states who produces
  the token per engine: a database-generated `rowversion` on SQL Server, a token the audit
  interceptor stamps on PostgreSQL and SQLite (`IRowVersioned.cs:13-16`).
- **Depends on**: nothing first-party; the property type is BCL `byte[]`, EF Core's native
  `rowversion` shape.
- **Concept introduced, optimistic concurrency as an entity-shape contract.** `[Rubric §8, Data
  Architecture]` (assesses concurrency control on writes) and `[Rubric §9, API & Contract Design]`
  (assesses how a stale-write conflict is surfaced to a client). Optimistic concurrency means the
  database does not lock a row while a user edits it; instead every row carries a version token, the
  client sends back the token it last read, and the `UPDATE` includes it in the `WHERE` clause. If
  someone else changed the row in between, zero rows match, EF Core raises
  `DbUpdateConcurrencyException`, and the API answers it as `412` through `SupportsIfMatchAttribute`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs:405-409`).
  The interesting design point is *why the token needs its own interface at all*: the repository's
  aggregate-typed overload `SetOriginalRowVersion(TEntity, byte[])` (`IRepository.cs:412`) can only
  reach the aggregate **root**, because `TEntity` is the root type. A child entity edit (a
  `ProductVariant` under a `Product`) would otherwise need a second generic parameter for the child's
  own identifier type. `IRowVersioned` erases that identifier type: the child overload
  (`IRepository.cs:423`) accepts any `IRowVersioned`, so child-level edits get the same stale-token
  protection as the root. The doc comment states this rationale and cites [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)
  (`IRowVersioned.cs:3-10`).
- **Walkthrough**: one getter, `byte[] RowVersion` (`IRowVersioned.cs:18`), wrapped in a scoped
  `#pragma warning disable CA1819` (lines 17-19) with the justification that `byte[]` is EF Core's
  native rowversion shape and mirrors `AuditableBaseEntity.RowVersion`. The interface is getter-only:
  the domain never assigns the token, infrastructure does. On SQL Server the database generates it;
  on an engine whose capability is `RowVersionStrategy.ClientStamped` (PostgreSQL, SQLite),
  `AuditSaveChangesInterceptor` writes a fresh `Guid.NewGuid().ToByteArray()` into the `RowVersion`
  property on each tracked save
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/AuditSaveChangesInterceptor.cs:67,113-117`),
  and `EFRepository` re-stamps it the same way for set-based updates that do not set it themselves
  (`.../Persistence/Repositories/EFRepository.cs:141-148`).
- **Why it's built this way**: an identifier-type-free contract is the smallest change that lets one
  repository method serve both roots and children; the alternative (a second generic parameter, or a
  non-generic `object` overload) would either leak type parameters through the whole repository surface
  or lose type safety. [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html) records the decision.
- **Where it's used**: implemented by
  [`AuditableBaseEntity<TIdentifierType>`](#auditablebaseentitytidentifiertype)
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs:13`), whose
  `RowVersion` property is a private-set `byte[]` defaulting to `[]` (`AuditableBaseEntity.cs:55`), so
  every auditable entity (aggregate roots **and** their children) satisfies it. Consumed by
  [`IRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#irepositorytentity-tidentifiertype)
  (`IRepository.cs:423`) and implemented in
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFRepository.cs:61-68`,
  which casts the child to `object`, walks to
  `Context.Entry(...).Property(nameof(AuditableBaseEntity<>.RowVersion))` and assigns `OriginalValue`;
  the decorator forwards both overloads unchanged
  (`.../EFRepositoryDecorator.cs:31-36`).
- **Caveats / not-in-source**: both `SetOriginalRowVersion` overloads reject a null token outright with
  `ArgumentNullException.ThrowIfNull` (`EFRepository.cs:52-53,63-64`), but neither rejects an **empty**
  array: `[]` is assigned as the original value like any other token. Whether an empty token can ever
  match a real SQL Server `rowversion` is not determinable from source here; it is decided by the
  provider's comparison, not by this code.

### ITenantEntity
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/ITenantEntity.cs:37` · Level 0 · interface

- **What it is**: an opt-in marker plus one property. An entity that carries it belongs to exactly one
  tenant, and every read and write the framework performs on it is scoped to the tenant resolved for
  the current request.
- **Depends on**: nothing first-party; the single member is a `string` getter (`ITenantEntity.cs:43`).
- **Concept introduced, shared-schema multi-tenancy declared in the domain.** `[Rubric §11, Security]`
  (assesses whether one customer's data can be read or written by another) and `[Rubric §8, Data
  Architecture]` (assesses how isolation is expressed in the model rather than remembered by every
  query author). Shared-schema tenancy means all tenants live in the same tables and a discriminator
  column keeps them apart. The risk of that model is a forgotten `WHERE TenantId = ...`, so the
  framework never asks a caller to write one: marking the entity is the whole opt-in, and both sides
  are enforced by infrastructure. `[Rubric §30, Compliance, Privacy & Data Governance]` also applies,
  since tenant boundaries are usually a contractual data-segregation commitment.
- **Walkthrough**: one getter, `string TenantId { get; }` (`ITenantEntity.cs:39-43`). Four remarks
  paragraphs carry the contract.
  - *Reads* (`ITenantEntity.cs:8-15`): a named `Tenant` global query filter is applied to every
    non-owned entity carrying the interface, alongside the existing `SoftDelete` filter; named filters
    compose with AND, so a tenant never sees another tenant's rows and never sees soft-deleted ones.
    When no tenant is resolved the filter fails closed and the query sees no tenant-owned rows; a
    system operation (a processor, a seeder, a retention sweep) that must see every tenant declares an
    all-tenants scope with `ITenantContext.SetAllTenants()` (`ITenantEntity.cs:11-14`; the filter body
    is `IsAllTenantsScope || TenantId == CurrentTenantId`,
    `.../Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs:57-65`, built at `:120-126`).
  - *Writes* (`ITenantEntity.cs:16-22`): the interceptor stamps `TenantId` on insert and refuses a save
    that would write across the boundary, which is why the property is read-only on the domain type
    (the value is not a caller's to choose; EF writes it through the backing field).
  - *A `string` capped at 64 characters* (`ITenantEntity.cs:23-27`): the identifier arrives from a
    claim, a header, or configuration, all of which are strings, so a stronger domain type would only
    add a conversion at every boundary without adding a guarantee. The cap is enforced at the model
    (`TenantIdMaxLength = 64` at
    `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs:197`,
    applied via `IsRequired().HasMaxLength(...).IsUnicode(false)` at
    `.../Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs:85-88`).
  - *Marking is not host-gated* (`ITenantEntity.cs:28-35`): the filter and the interceptor are always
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
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/TenantSaveChangesInterceptor.cs:37-42`).
- **Where it's used**: the read side is
  [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext)`.ApplyTenantFilters`
  (`.../Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs:68-128`, called from
  `OnModelCreating` at `ApplicationDbContext.Model.cs:166`), which selects every non-owned
  `ITenantEntity` type (`ApplicationDbContext.QueryFilters.cs:79-81`), indexes the discriminator on
  relational engines, widening it to `(TenantId, IsDeleted)` when the entity is also auditable
  (`:97-107`), and installs the named filter
  `IsAllTenantsScope || EF.Property<string>(e, "TenantId") == CurrentTenantId` (`:109-126`; a scope
  that resolved no tenant therefore reads no tenant-owned rows, and seeing every tenant takes an
  explicit `ITenantContext.SetAllTenants`, `:57-65`). The filter-name and property-name constants are
  at `ApplicationDbContext.cs:191,194`, and the ambient values are read off the context at
  `ApplicationDbContext.cs:135,151`. The write side is
  [`TenantSaveChangesInterceptor`](group-07-persistence-ef-core.md#tenantsavechangesinterceptor)
  (`TenantSaveChangesInterceptor.cs:44`), which reads the tenant once per save (`:76`), walks
  `ChangeTracker.Entries<ITenantEntity>()` skipping owned types (`:86-87`), and routes each entry by
  state (`:89-104`); an untenanted insert from an untenanted scope throws
  [`CrossTenantWriteException`](group-07-persistence-ef-core.md#crosstenantwriteexception) rather than
  writing a row nobody can read (`:125-126`), and a declared-versus-current mismatch is rejected the
  same way (`:141-142`). The host gate is `AddMultiTenancy`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:366`) plus
  [`TenancySettings`](group-07-persistence-ef-core.md#tenancysettings) (`Tenancy:Enabled` at
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Tenancy/TenancySettings.cs:67`; the
  default resolution order is the signed claim only, and header resolution is an explicit opt-in,
  `TenancySettings.cs:51-57`). The only entities marked in the workspace apps today
  are Helpdesk's `Ticket` and its child `TicketComment`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/Ticket.cs:26` and
  `.../TicketComment.cs:17`), opted in at
  `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:132`; ADC and Store carry no `ITenantEntity`
  today.
- **Caveats / not-in-source**: `Tenancy:Enabled` gates **resolution**, not isolation. The filter and the
  interceptor are always registered; they are inert only for entities that do not carry the marker,
  and for a tenant-owned entity they fail closed when no tenant is resolved: the scope reads no
  tenant-owned rows and an untenanted insert is refused (`TenancySettings.cs:31-35`, and the
  registration note at `DependencyInjection.cs:401-406`). An untenanted code path (a job, a seeder)
  that must see every tenant opts in explicitly with `ITenantContext.SetAllTenants`, which the filter
  reads as `IsAllTenantsScope`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs:151`).

### PiiAttribute
> MMCA.Common.Domain · `MMCA.Common.Domain.Attributes` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/PiiAttribute.cs:37` · Level 0 · class (sealed attribute)

- **What it is**: marks a property as **personally identifiable information** belonging to a data
  subject, and classifies it for log redaction at the same time.
- **Depends on**: `DataClassificationAttribute` and `DataClassification` from
  `Microsoft.Extensions.Compliance.Classification` (`PiiAttribute.cs:1,37`).
- **Concept introduced, privacy governance reconciled with soft-delete.** `[Rubric §30, Compliance,
  Privacy & Data Governance]` (assesses a PII inventory, retention/erasure, and, critically,
  reconciling soft-delete with right-to-erasure) and `[Rubric §13, Observability & Operability]`
  (keeping PII out of logs). This one small attribute is the marker several governance mechanisms
  read, per its doc comment (`PiiAttribute.cs:5-23`): (1) an **architecture fitness test** asserts that
  any entity declaring a `[Pii]` property also implements [`IAnonymizable`](#ianonymizable), so every
  data subject's data has a real right-to-erasure path (soft-delete preserves rows, so erasure needs a
  separate anonymize path, the exact §30 red flag this avoids; [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)),
  `PiiAttribute.cs:9-11`; (2) the audit trail records the
  [`PiiRedactor`](#piiredactor)`.RedactedToken` placeholder (the literal `[REDACTED]`,
  `PiiRedactor.cs:22`) in place of the old and new values of a `[Pii]`-marked member, so the change
  history never becomes a second, unerasable copy of the data subject's PII (`PiiAttribute.cs:12-14`);
  (3) further fitness rules check the reverse of (1) (a property `Anonymize()` overwrites carries the
  marker), require a property whose name says it holds personal data to carry the marker unless it is
  allow-listed with a reason, and reconcile every marked member with the `PRIVACY.md` inventory in
  both directions (`PiiAttribute.cs:15-18`); and (4) **log redaction**: because the attribute is a
  `DataClassificationAttribute`, a marked property logged through a source-generated
  `[LoggerMessage]` method with `[LogProperties]` is emitted as a classified tag that the redaction
  `AddServiceDefaults` enables erases (`PiiAttribute.cs:19-22`). Mechanisms (1) and (3) are
  `[Rubric §34, Architecture Governance & Documentation]`, rules enforced by executable fitness
  functions rather than prose. Note what is and is not automatic for §13: the remarks
  (`PiiAttribute.cs:28-35`) state that only source-generated logging sees the classification (the
  project declaring the `[LoggerMessage]` method must reference
  `Microsoft.Extensions.Telemetry.Abstractions` directly, since its generator does not flow
  transitively), and a marked value passed to an ad-hoc `logger.LogInformation("{User}", user)`,
  destructured by a logging library, interpolated into a message or serialized by hand is **not**
  classified and **not** redacted.
- **Walkthrough**: `[AttributeUsage(AttributeTargets.Property, Inherited = true, AllowMultiple =
  false)]` (line 36) on `sealed class PiiAttribute : DataClassificationAttribute` (line 37). The
  constant `TaxonomyName = "MMCA"` (line 40) names the taxonomy; the parameterless constructor passes
  `PiiClassification` to the base (lines 46-49), so `[Pii]` needs no arguments at the use site; and
  `PiiClassification` is the static `DataClassification` value `new(TaxonomyName, "Pii")` (line 57). Its
  doc comment (lines 51-56) gives the host's override: map the classification to a redactor of its
  choice with `AddRedaction(r => r.SetRedactor<TRedactor>(new DataClassificationSet(PiiAttribute.PiiClassification)))`,
  and without such a mapping the service defaults erase it. The summary (lines 24-26) adds important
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
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs:57,61,65,88,100,104,118,181`);
  `User` reaches [`IAnonymizable`](#ianonymizable) through
  [`IErasableUser`](group-08-auth.md#ierasableuser), which extends it
  (`User.cs:39-40` and
  `MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IErasableUser.cs:22`). `User` is not the only
  marked type: in ADC the marker also sits on `Speaker.Email`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs:42`),
  `LeaderboardOptIn`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Points/LeaderboardOptIn.cs:39`), the
  Engagement `Ticket`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Tickets/Ticket.cs:57,64,68,72`) and
  `TicketImportRun` (`.../Tickets/TicketImportRun.cs:79`); in the framework on `RefreshSession`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs:124-163`); and in Store on
  `Customer` (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Customers/Customer.cs:30-39`),
  `User` (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Users/User.cs:34`),
  `ProductReview`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Reviews/ProductReview.cs:51,56,69`) and
  `Order` (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs:81,85,93,97,130`).
  Helpdesk marks no property. The log-redaction side is
  wired by `AddClassifiedLogRedaction`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Logging/LogRedactionExtensions.cs:39`), which calls
  `EnableRedaction()` and registers `ErasingRedactor` as the fallback redactor (`:41-42`). The erasure
  detection lives **once** in the shared `MMCA.Common.Testing.Architecture` package: the
  `EntitiesWithPiiImplementAnonymizable` rule
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Governance.cs:11`)
  scans every Domain-layer type for a `[Pii]` property via the `HasPiiProperty` helper (same file,
  lines 82-84), which matches by attribute type *name* (`a.GetType().Name == "PiiAttribute"`), not a
  typed `GetCustomAttribute<PiiAttribute>()`, because the rule library does not reference the Domain
  attribute type. The `IAnonymizable` side, by contrast, is matched on the **full** name
  `MMCA.Common.Domain.Interfaces.IAnonymizable` (`ArchitectureRules.Governance.cs:7`) so a
  same-named local interface cannot satisfy the rule. The same name match backs the newer rules:
  `PropertiesOverwrittenByAnonymizeCarryPii` (`.../Rules/Governance/ArchitectureRules.Anonymization.cs:49`),
  the personal-data naming rule (`.../Rules/Governance/ArchitectureRules.PiiMarking.cs:50`), and the
  two-way inventory pair `PiiMembersHaveInventoryRows` / `PiiInventoryRowsMapToPiiMembers`
  (`.../Rules/Governance/ArchitectureRules.PiiInventory.cs:23,61`). Each repo then supplies a thin sealed subclass of
  `PiiConventionTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/PiiConventionTestsBase.cs:25`)
  that just passes its `IArchitectureMap`:
  `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/PiiConventionTests.cs:26` (the *scan*
  is not vacuous there: the framework Domain ships `RefreshSession`, marked `[Pii]` and
  `IAnonymizable`, and the class doc at `:10-20` says which population each rule is pointed at),
  `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Privacy/PiiConventionTests.cs:22`, and
  `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Privacy/PiiConventionTests.cs:25`. The framework
  adds an end-to-end companion, `PiiErasureContractFitnessTests`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/PiiErasureContractFitnessTests.cs:18`),
  which forces a representative `[Pii]`-carrying sample through both halves end to end (recognized by
  [`PiiRedactor`](#piiredactor)`.HasPii` at `:22`, then erased idempotently via
  [`IAnonymizable`](#ianonymizable)). Two reflective readers exist in shipped Domain and
  Infrastructure code: `PiiRedactor.HasPii` itself
  (`Attribute.IsDefined(p, typeof(PiiAttribute), inherit: true)`, so an override of a marked base
  property still counts,
  `MMCA.Common/Source/Core/MMCA.Common.Domain/Privacy/PiiRedactor.cs:32-42`) and
  [`AuditTrailSaveChangesInterceptor`](group-07-persistence-ef-core.md#audittrailsavechangesinterceptor),
  which short-circuits per type with `PiiRedactor.HasPii`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs:341`),
  caches the per-property verdict (`IsPiiMember`, `:793-806`), and writes `PiiRedactor.RedactedToken`
  into **both** the old and new value columns of a change row (`:365-366`; the same for a column of an
  owned value object whose owner navigation is marked, `:450-451`).
- **Caveats / not-in-source**: the interceptor's per-property check only sees properties EF maps to a
  real CLR member. A shadow property or a field-only navigation has no `PropertyInfo` and therefore
  cannot carry the attribute, so it is never treated as personal data
  (`AuditTrailSaveChangesInterceptor.cs:782-797`). Log redaction covers source-generated logging only
  (see **Concept introduced** above), so the marker alone does not keep PII out of an ad-hoc log call.

### SensitiveAttribute
> MMCA.Common.Domain · `MMCA.Common.Domain.Attributes` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/SensitiveAttribute.cs:21` · Level 0 · class (sealed attribute)

- **What it is**: marks a property as a **secret or credential** (a hash, a salt, an API key, a
  signing secret) whose value must never be written in readable form to a persisted history such as
  the audit trail.
- **Depends on**: `System.Attribute` (BCL) only.
- **Concept introduced, secrets are not personal data.** `[Rubric §30, Compliance, Privacy & Data
  Governance]` and `[Rubric §13, Observability & Operability]`. The doc comment is explicit that this
  is deliberately NOT a PII marker (`SensitiveAttribute.cs:7-12`): a `[Sensitive]` property is not
  data-subject PII, so it does not feed the mechanisms [`PiiAttribute`](#piiattribute) drives. It
  does not make [`PiiRedactor`](#piiredactor)`.HasPii` true (`PiiRedactor.cs:32`), and it does not
  oblige the entity to implement [`IAnonymizable`](#ianonymizable). The
  audit trail records the redaction placeholder in place of the old and new values instead.
- **Walkthrough**: `[AttributeUsage(AttributeTargets.Property, Inherited = true, AllowMultiple =
  false)]` (line 20); empty body (`sealed class SensitiveAttribute : Attribute;`, line 21). Note
  `Inherited = true`, the same as `PiiAttribute` (`PiiAttribute.cs:36`). The password hash and salt of an entity
  implementing `IAuthUser` are treated this way without any marker; the attribute is for other
  secrets the framework cannot recognize (`SensitiveAttribute.cs:14-18`).
- **Why it's built this way**: keeping secrets and personal data on separate markers means the
  erasure fitness test does not demand an anonymize path for a signing key, and the audit trail can
  still refuse to persist the secret.
- **Where it's used**: read reflectively by
  [`AuditTrailSaveChangesInterceptor`](group-07-persistence-ef-core.md#audittrailsavechangesinterceptor),
  which collects the per-type set of redacted property names with
  `Attribute.IsDefined(property, typeof(SensitiveAttribute), inherit: true)`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs:837`,
  computed once per type and cached, `:812-815`). The same redaction rule is documented on `AuditTrailEntry`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailEntry.cs:62,73`)
  and exercised in `AuditTrailSaveChangesInterceptorTests`.

### IAggregateRoot
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAggregateRoot.cs:9` · Level 1 · interface

- **What it is**: the contract that marks a type as a DDD aggregate root and gives it the ability
  to accumulate domain events for post-persistence dispatch.
- **Depends on**: [`IDomainEvent`](group-04-events-outbox.md#idomainevent) (Level 0).
- **Concept introduced, the Aggregate Root.** `[Rubric §4, DDD]` (aggregates as the sole
  external-change entry point; transactional consistency boundary). An **aggregate root** owns a
  cluster of related objects (the aggregate) and is the *only* entity in that cluster that
  the rest of the system interacts with directly. DDD's rule is: "save or delete as a unit, never
  reference internal entities from outside". By implementing `IAggregateRoot`, a class declares
  itself as that transactional boundary. The doc comment (`IAggregateRoot.cs:3-8`) states the
  contract explicitly: aggregates are the only entities that can raise domain events and they define
  the transactional consistency boundary; the infrastructure layer (`DomainEventSaveChangesInterceptor`)
  uses this interface to discover pending events across all tracked aggregates during `SaveChangesAsync`, the
  hook that feeds the [outbox pattern](group-04-events-outbox.md#outboxmessage) ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)).
- **Walkthrough**: four members (`IAggregateRoot.cs:12-35`):
  `IReadOnlyCollection<IDomainEvent> DomainEvents { get; }`, the pending event queue (read-only
  from outside, line 12); `void AddDomainEvent(IDomainEvent)`, called by the aggregate's own methods to
  record that something happened (line 16); `void ClearDomainEvents()`, the wholesale reset (line 22),
  whose doc comment notes that the persistence pipeline does not call it (lines 18-21);
  and `void RemoveDomainEvents(IEnumerable<IDomainEvent>)` (line 35), which removes **only** the events
  a caller captured. That last member exists to fix a real delivery hole, spelled out in its remarks
  (`IAggregateRoot.cs:28-34`): the persistence pipeline captures an aggregate's events before saving
  and clears them afterwards, so clearing wholesale would discard anything a handler raised on the same
  aggregate during in-process dispatch (those events arrive after the capture and would be wiped before
  any later capture could see them, so they would never dispatch and never reach the outbox).
  `[Rubric §8, Data Architecture]` (SaveChanges flow): the sequence is aggregate mutates state, calls
  `AddDomainEvent`, EF saves data and serializes events to the outbox in the same DB transaction, the
  captured events are removed, and the dispatcher dispatches in-process copies (for immediate reactions
  that do not need the outbox).
- **Why it's built this way**: keeping the event queue behind a read-only collection plus
  explicit add/remove/clear methods means only the aggregate's own behavior can raise events and only
  infrastructure can retire them after a successful save, preserving the at-least-once outbox
  contract ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)).
- **Where it's used**: implemented by
  [`AuditableAggregateRootEntity<TIdentifierType>`](#auditableaggregaterootentitytidentifiertype)
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs:14`), which
  backs it with a private `List<IDomainEvent>` (line 17), exposes it as `DomainEvents` (line 19), and
  implements `AddDomainEvent` (line 25), `ClearDomainEvents` (line 35) and `RemoveDomainEvents`
  (lines 38-51, matching by **reference** equality so two structurally equal events raised separately
  stay two distinct occurrences, lines 42-44); every aggregate in the three consumer apps (ADC, Store,
  Helpdesk) inherits from that.
  Discovered by the
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
  during persistence, whose `RemoveCapturedEvents(CapturedState)` helper retires exactly what it captured
  by calling `RemoveDomainEvents` per capture
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs:475-485`),
  in the synchronous `SavedChanges` path (`:153`), on the deferred-transaction path (`:401`), after
  in-process dispatch (`:437`) and again in the `finally` that covers a dispatch failure (`:471`).

### IAnonymizable
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAnonymizable.cs:22` · Level 3 · interface

- **What it is**: a single-method contract (`Result Anonymize()`) for aggregates that store
  personal data and must support GDPR/CCPA right-to-erasure.
- **Depends on**: [`Result`](group-01-result-error-handling.md#result) (via
  `MMCA.Common.Shared.Abstractions`, `IAnonymizable.cs:1`).
- **Concept reinforced, reconciling soft-delete with erasure.** `[Rubric §30, Compliance,
  Privacy & Data Governance]` (assesses a real erasure path, not just soft-delete). The doc comment
  (lines 5-21) explains the tension: soft-delete ([`IAuditableEntity.IsDeleted`](#iauditableentity))
  hides a row from queries but retains its personal data, so it does not by itself satisfy an erasure
  request (`IAnonymizable.cs:11-12`). `IAnonymizable` provides the erasure path: an application-layer
  erasure handler loads the aggregate, calls `Anonymize()`, and saves, overwriting PII fields with
  non-identifying placeholders **in place** rather than hard-deleting (lines 12-15), so foreign keys
  and the audit trail survive. The row stays; the person's data is gone. This is the second half of the
  [`PiiAttribute`](#piiattribute) story ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)): `[Pii]` marks *what* is PII; `IAnonymizable` defines
  *how* it is erased. `[Rubric §34, Architecture Governance & Documentation]`: an architecture rule
  asserts that any Domain type with a `[Pii]` property implements `IAnonymizable`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Governance.cs:11-21`),
  enforcing the contract executably rather than by review.
- **Walkthrough**: `Anonymize()` (line 30): a `Result` return type (not `void`) because anonymization
  can fail, and the doc comment describes the failure case as "a failure describing why anonymization
  could not be applied" (line 29). The summary mandates **idempotency** (lines 25-27): calling
  `Anonymize()` on an already-anonymized entity must be a no-op returning success, important under
  at-least-once erasure-event delivery. The remarks (lines 16-20) add the storage guidance: fields that
  must remain retrievable after erasure are persisted through the AES-256-GCM
  [`EncryptedStringConverter`](group-07-persistence-ef-core.md#encryptedstringconverter);
  fields that need not survive are overwritten with placeholders inside `Anonymize()`.
- **Why it's built this way**: making erasure a one-method contract keeps the *policy* (which fields,
  what placeholders) inside the aggregate that owns the data, while the *trigger* lives in an
  application handler, and the `[Pii]` implies `IAnonymizable` fitness rule guarantees no PII-holding
  entity silently lacks an erasure path ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)).
- **Where it's used**: satisfied by the ADC Identity [`User`](group-24-identity-module.md#user)
  aggregate, which holds `[Pii]` properties such as `Email`/`FirstName`/`LastName`/`AvatarUrl`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs:57,61,65,118`) and declares
  [`IErasableUser`](group-08-auth.md#ierasableuser) (`User.cs:39-40`), which extends `IAnonymizable`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IErasableUser.cs:22`); `User` keeps the inherited
  soft-delete, which raises no domain event, and the erasure is announced by the `UserDeleted`
  integration event `DeleteUserHandler` raises (`User.cs:25-30`). The implementation is
  `User.Anonymize` at `User.cs:671`. `User` is one implementor among several: in ADC also `Speaker`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs:30`), the
  Engagement `Ticket`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Tickets/Ticket.cs:30`),
  `LeaderboardOptIn` (`.../Points/LeaderboardOptIn.cs:23`) and `TicketImportRun`
  (`.../Tickets/TicketImportRun.cs:26`); in the framework `RefreshSession`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs:48`); and in Store `Customer`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Customers/Customer.cs:28`),
  `ProductReview`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Reviews/ProductReview.cs:30`), `Order`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs:42`) and, through
  `IErasableUser`, Store's `User`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Users/User.cs:31`). Enforced by
  `PiiConventionTests` (G25), and exercised together with
  [`PiiRedactor`](#piiredactor) by `PiiErasureContractFitnessTests`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/PiiErasureContractFitnessTests.cs:18`).

### IReactivatable
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IReactivatable.cs:19` · Level 3 · interface

- **What it is**: a single-method contract (`Result Reactivate()`) that a soft-deletable entity
  implements to publish that it may be brought back into the visible set (BR-135).
- **Depends on**: [`Result`](group-01-result-error-handling.md#result) (via
  `MMCA.Common.Shared.Abstractions`, `IReactivatable.cs:1`).
- **Concept introduced, capability opt-in over base-class inheritance.** `[Rubric §4, DDD]` (assesses
  whether the model expresses business rules rather than technical convenience) and `[Rubric §1,
  SOLID]` (interface segregation: a capability nobody needs is not forced on every entity). The
  mechanism is a deliberate visibility choice, and the doc comment states it
  (`IReactivatable.cs:5-11`): `AuditableBaseEntity.Undelete()` is `protected`, not public
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs:91`), so reversing a
  soft delete is a decision each entity makes for itself. Implementing this interface is how an entity
  publishes that decision, typically as the one-liner `public Result Reactivate() => Undelete();`. The
  contrast with soft-delete is the teaching point: **every** auditable entity can be deleted, but only
  the ones that say so can come back.
- **Walkthrough**
  - `Reactivate()` (`IReactivatable.cs:25`) returns `Result`, not `void`, because the operation has a
    real failure mode: the entity is not deleted. The base `Undelete()` supplies exactly that guard,
    returning `Error.Invariant("Entity.NotDeleted", ...)` when `IsDeleted` is already `false`
    (`AuditableBaseEntity.cs:93-101`) and flipping the flag and returning success otherwise
    (`AuditableBaseEntity.cs:103-105`). The audit interceptor clears `DeletedOn`/`DeletedBy` on the
    next save (`AuditableBaseEntity.cs:87-88`).
  - The second paragraph of the doc (`IReactivatable.cs:10-17`) records the constraint that gives the
    interface teeth: the aggregate helper
    [`AuditableAggregateRootEntity<TIdentifierType>`](#auditableaggregaterootentitytidentifiertype)`.RestoreChild<TChild, TChildId>`
    constrains its child to `where TChild : AuditableBaseEntity<TChildId>, IReactivatable`
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs:213-219`). A
    child that does not implement the interface simply cannot be passed to the helper: resurrection is
    a business decision per entity, not a capability the base class hands out to every soft-deletable
    row.
- **Why it's built this way**: `RestoreChild` shows the payoff. It checks only the framework-level rule
  ("this candidate is soft-deleted", `AuditableAggregateRootEntity.cs:224-232`), delegates the entity's
  own rule to `child.Reactivate()` and propagates its failure verbatim (`:233-237`), then re-adds the
  child to the aggregate's collection only when it is not already there, because a caller who resolved
  the child through an `ignoreQueryFilters` read holds an instance the loaded collection never
  contained (`:243-245`). Ownership checks and field re-validation stay in the calling aggregate method,
  which runs them BEFORE the helper so a rejected restore leaves the child untouched and still deleted
  (`:191-195`). Soft-delete as the default deletion model, and undelete (BR-135) as one of its
  motivations, is recorded in
  [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html).
- **Where it's used**: five ADC Conference child entities implement it, each as the one-line delegation
  to `Undelete()`: [`Room`](group-17-conference-domain.md#room)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Room.cs:15`, implementation at
  `Room.cs:160`), [`EventSpeaker`](group-17-conference-domain.md#eventspeaker) (`.../Events/EventSpeaker.cs:14`),
  [`SessionSpeaker`](group-17-conference-domain.md#sessionspeaker)
  (`.../Sessions/SessionSpeaker.cs:14`, implementation at `SessionSpeaker.cs:57`),
  [`SessionCategoryItem`](group-17-conference-domain.md#sessioncategoryitem) (`.../Sessions/SessionCategoryItem.cs:14`),
  and [`SpeakerCategoryItem`](group-17-conference-domain.md#speakercategoryitem)
  (`.../Speakers/SpeakerCategoryItem.cs:14`). The helper path is covered by
  `AuditableAggregateRootEntityTests`, which defines its own reactivatable child double
  (`MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Entities/AuditableAggregateRootEntityTests.cs:26`).
- **Caveats / not-in-source**: nothing stops an implementer from writing a `Reactivate()` that does not
  call `Undelete()`. The interface constrains the shape (a `Result`-returning, idempotent-friendly
  member), not the implementation; no fitness test asserts the delegation.

### ValueObject
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/ValueObject.cs:8` · Level 0 · record

- **What it is**: the abstract base for the value-object family, declared as a single line:
  `public abstract record ValueObject;` (`ValueObject.cs:8`).
- **Depends on**: nothing first-party. Not even a namespace import: the file is a namespace
  declaration, a doc comment, and the type.
- **Concept introduced, the Value Object.** `[Rubric §4, Domain-Driven Design]` (assesses whether the
  model mirrors the business: aggregates, value objects, ubiquitous language, immutability). A
  **value object** models a concept with **no identity**: two `Money(10, USD)` instances are equal
  because their *values* are equal, not because they are the same row. By inheriting from `record`,
  every value object gets compiler-generated **structural equality** (`Equals` / `GetHashCode` over
  all declared properties) plus non-destructive `with` mutation for free; the doc comment
  (`ValueObject.cs:3-7`) states exactly that rationale. This is the cheapest possible base: it adds a
  *type* (so code and fitness tests can say "this is a value object") without adding a single member.
- **Walkthrough**: there are no members. The whole contract is "be a record, be abstract, be named
  `ValueObject`". All the work happens in the derived types below.
- **Why it's built this way**: using C#'s `record` for value-object semantics avoids hand-writing
  equality, a classic DDD chore and bug source. The base type exists so the *family* is nameable and
  enforceable, not for shared behaviour. `[Rubric §34, Architecture Governance]` (assesses whether
  rules are executable rather than aspirational): the family is policed by the fitness rule
  `ArchitectureRules.ValueObjectsAreImmutableSealedInShared`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Immutability.cs:56`),
  driven from `ImmutabilityTestsBase.ValueObjects_ShouldBe_ImmutableSealedAndInShared`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/ImmutabilityTestsBase.cs:25`),
  which every repo subclasses. That rule is why every derivative below is sealed and lives in the
  Shared layer: it checks exactly three things, sealed, Shared-layer assembly and no public mutable
  setter (`ArchitectureRules.Immutability.cs:64-70`), and names no `record` (each derivative is a
  `sealed record` by choice).
- **Where it's used**: base of [`Address`](#address), [`Currency`](#currency),
  [`Email`](#email) and [`Money`](#money), the four derivatives in Common
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Address.cs:16`,
  `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Email.cs:16`,
  `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Currency.cs:16`,
  `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Money.cs:22`). Each adds a
  static factory returning
  [`Result<T>`](group-01-result-error-handling.md#result) so an invalid value object cannot be
  constructed. Note the deliberate non-member: [`Enumeration<TEnumeration>`](#enumerationtenumeration)
  does **not** derive from `ValueObject`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Enumeration.cs:25-34` explains why):
  deriving would pin every concrete enumeration to the Shared layer and to `sealed`, which is not
  where a consumer declares a per-module set. The rule does not forbid the static-member idiom that
  type exists for.
- **Caveats / not-in-source**: equality is purely structural; if a future value object held a mutable
  collection, record equality would compare references, not contents. None of the current ones do.

### UsPostalRegion
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Contact` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/UsPostalRegions.cs:77` · Level 0 · record (sealed)

- **What it is**: one United States postal region as a two-field positional record,
  `public sealed record UsPostalRegion(string Code, string Name);` (`UsPostalRegions.cs:77`): the
  two-letter USPS code (`"GA"`) and the region's name (`"Georgia"`), per the parameter docs
  (`UsPostalRegions.cs:74-76`).
- **Depends on**: nothing first-party. It is declared in the same file as its catalog,
  [`UsPostalRegions`](#uspostalregions), after that class closes.
- **Concept introduced**: none new. It is a plain data row, not a [`ValueObject`](#valueobject): it
  has no factory and no invariant, because every instance that exists is one of the fixed entries the
  catalog constructs. Being a `record` still gives it structural equality and a readable
  `ToString()` for free.
- **Walkthrough**: no members beyond the two positional properties `Code` and `Name`.
- **Why it's built this way**: a picker needs both the value to store (the code) and the text to show
  (the name), so the catalog exposes pairs rather than two parallel lists that could fall out of step.
- **Where it's used**: only as the element type of `UsPostalRegions.All` (`UsPostalRegions.cs:15`);
  no first-party code outside the defining file names the type. Consumers iterate it indirectly, for
  example Store's checkout state picker
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Checkout/Checkout.razor:192`).
- **Caveats / not-in-source**: `Code` and `Name` are unvalidated strings, so nothing stops code
  outside the catalog from constructing a `UsPostalRegion("ZZ", "Nowhere")`; membership checks go
  through [`UsPostalRegions.IsKnownCode`](#uspostalregions), never through the record.

### BaseEntity<TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.Entities` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/BaseEntity.cs:34` · Level 1 · class (abstract)

- **What it is**: the concrete root of the entity hierarchy. It implements
  [`IBaseEntity<TIdentifierType>`](#ibaseentitytidentifiertype) with a single `required init` `Id`
  and supplies **identity equality** (`==`, `!=`, `Equals`, `GetHashCode`) for every entity in both
  applications.
- **Depends on**: [`IBaseEntity<TIdentifierType>`](#ibaseentitytidentifiertype) (Level 0). Externals
  are BCL only: `EqualityComparer<T>`, `HashCode`, and `SuppressMessageAttribute`.
- **Concept introduced, entity identity equality.** `[Rubric §4, Domain-Driven Design]` (assesses
  whether the model distinguishes entities from value objects: an entity is defined by its
  identifier over time, a value object by its contents). The contrast with
  [`ValueObject`](#valueobject) two levels up is the whole point: value objects compare by value,
  entities compare by id. The class states it in the remarks (`BaseEntity.cs:16-18`): two instances
  are equal when they are the same concrete type and carry the same **assigned** `Id`, so the same
  row loaded twice through two different contexts compares equal instead of answering the reference
  comparison the CLR would give by default.
  <br>The second half of the concept is **transience**. An entity whose `Id` is still the identifier
  type's default (zero for an `int` alias, `null` for a reference alias) has not been identified yet,
  which is exactly the state of an [`IdValueGeneratedAttribute`](#idvaluegeneratedattribute) entity
  before the database stamps its key. Two such instances are equal only when they are the same
  reference (`BaseEntity.cs:20-24`), because a default id means "not identified yet", not
  "identified as zero".
  <br>`[Rubric §1, SOLID]` (assesses substitutability among other things): the type guard
  `other.GetType() == GetType()` (`BaseEntity.cs:74`) is what keeps the equality contract symmetric
  under inheritance. A derived entity never compares equal to its base or to a sibling type.
  `[Rubric §15, Best Practices & Code Quality]` (assesses whether analyzer suppressions are scoped
  and justified rather than blanket): the one suppression here, S3875 on `operator ==`
  (`BaseEntity.cs:47-50`), carries a paragraph of justification explaining why the rule's own escape
  hatch (`IEquatable<T>`) is deliberately not taken.
- **Walkthrough**
  - `public required TIdentifierType Id { get; init; }` (`BaseEntity.cs:37`): `required` means a
    factory method cannot forget to set it; `init` means nothing can change it afterwards. Both
    construction paths land here, an application factory setting the value explicitly and EF Core
    materializing an existing row (`BaseEntity.cs:7-9`).
  - `operator ==` / `operator !=` (`BaseEntity.cs:51-52`, `BaseEntity.cs:60-61`): the `==` operator
    treats `null` as equal only to `null` and otherwise delegates straight to `Equals`, so there is
    exactly one equality implementation rather than two that can drift.
  - `Equals(object?)` (`BaseEntity.cs:71-77`): five conjoined guards after the reference check, the
    type is `BaseEntity<TIdentifierType>`, the concrete types match, **both** ids are assigned (two
    separate `HasAssignedId` calls), and the ids compare equal under
    `EqualityComparer<TIdentifierType>.Default`.
  - `GetHashCode()` (`BaseEntity.cs:93`): `HashCode.Combine(GetType(), Id)`, matching `Equals` for
    any entity that already has an id.
  - `HasAssignedId(TIdentifierType id)` (`BaseEntity.cs:102-103`): the private test, expressed as
    "not equal to `default`" through the default comparer so it handles both shapes an identifier
    alias can take (zero for an integer key, `null` for a reference key).
- **Why it's built this way**: the class deliberately does **not** implement `IEquatable<T>`
  (`BaseEntity.cs:26-31`). An unsealed `IEquatable<T>` breaks the equality contract for subclasses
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
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs:113`,
  `:244`), so neither the type guard nor the assigned-id guard applies there.
- **Caveats / not-in-source**: the hash **changes** when a database-generated key is stamped
  (`BaseEntity.cs:84-90`), so an `[IdValueGenerated]` entity must not be put into a `HashSet<T>` or
  used as a dictionary key before the save that assigns its id, or it becomes unfindable in its own
  collection afterwards. Code that has to track pre-save instances keys them by reference instead:
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
  builds its exclusion set with `ReferenceEqualityComparer.Instance`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs:227`),
  and `RemoveDomainEvents` does the same
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs:44`).

### UsPostalRegions
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Contact` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/UsPostalRegions.cs:12` · Level 1 · class (static, partial)

- **What it is**: the static catalog of United States postal regions by USPS code (the 50 states,
  the District of Columbia, the five inhabited territories AS, GU, MP, PR, VI and the three military
  regions AA, AE, AP), plus three lookups over it: `IsKnownCode`, `ToCode` and `IsValidZipCode`
  (`UsPostalRegions.cs:6-11`).
- **Depends on**: [`UsPostalRegion`](#uspostalregion) (Level 0). Externals are BCL only:
  `System.Collections.Frozen` and `System.Text.RegularExpressions` (`UsPostalRegions.cs:1-2`).
- **Concept introduced, one reference list shared by client and server.** `[Rubric §3, Clean
  Architecture]` (assesses whether code sits in the layer that lets every consumer reach it without
  inverting a dependency): the class lives in Shared precisely so a UI's state picker and the
  server's validation accept exactly the same codes (`UsPostalRegions.cs:9-10`). A Blazor page and a
  FluentValidation rule read one list, so the picker can never offer a value the server then rejects.
  `[Rubric §15, Best Practices & Code Quality]` (assesses idiomatic, modern-language use): the lookup
  tables are `FrozenSet` / `FrozenDictionary` (read-optimized, built once) and the ZIP pattern is a
  source-generated `[GeneratedRegex]` with a match timeout.
- **Walkthrough**
  - `All` (`UsPostalRegions.cs:15-32`): an `IReadOnlyList<UsPostalRegion>` collection expression in
    display order, states and DC first (alphabetical by name, with DC placed among them), then the
    territories, then the military regions (`UsPostalRegions.cs:14`). 59 entries in total, which the
    test pins as "50 states + DC + 5 territories + 3 military regions"
    (`MMCA.Common/Tests/Core/MMCA.Common.Shared.Tests/ValueObjects/Contact/UsPostalRegionsTests.cs:15`).
  - `Codes` (`UsPostalRegions.cs:34-35`) and `CodesByName` (`UsPostalRegions.cs:37-38`): private
    frozen lookups built from `All`, both with `StringComparer.OrdinalIgnoreCase`.
  - `IsKnownCode(string?)` (`UsPostalRegions.cs:43`): `false` for `null`, otherwise a trimmed,
    case-insensitive membership test, so `"ga"` and `" AE "` are both known.
  - `ToCode(string?)` (`UsPostalRegions.cs:51-61`): normalizes either shape to the upper-case code.
    Blank input returns `null`; a code is upper-cased; a full name (`"Georgia"`) is mapped through
    `CodesByName`; anything else returns `null`. The doc comment names the case it serves: an address
    saved as a full state name before a picker existed (`UsPostalRegions.cs:45-48`).
  - `IsValidZipCode(string?)` (`UsPostalRegions.cs:66-67`): a trimmed match against
    `^[0-9]{5}(-[0-9]{4})?$` (`UsPostalRegions.cs:70`), that is five ASCII digits or ZIP+4
    (`UsPostalRegions.cs:63`). The character class is `[0-9]` rather than `\d` on purpose: .NET's
    `\d` matches every Unicode decimal digit, so Arabic-Indic or full-width digits would otherwise
    pass (`UsPostalRegions.cs:69`). The regex is `CultureInvariant | ExplicitCapture` with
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
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/UsAddressValidationRules.cs:11-16`).
- **Where it's used**: in Common,
  [`UsStateRules<T>`](group-06-validation.md#usstaterulest) calls `.Must(UsPostalRegions.IsKnownCode)`
  (`UsAddressValidationRules.cs:25`) and [`UsZipCodeRules<T>`](group-06-validation.md#uszipcoderulest)
  calls `.Must(UsPostalRegions.IsValidZipCode)` (`UsAddressValidationRules.cs:40`). In Store, the
  checkout request validator uses the same two checks
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Checkout/CheckoutDeliveryRequestValidator.cs:79`,
  `:84`); the checkout and profile pages render `All` as the state picker
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Checkout/Checkout.razor:195`,
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.UI/Pages/Users/Profile/Profile.razor:76`);
  the checkout form model normalizes a stored state with `ToCode` before binding it
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Checkout/AddressFormModel.cs:33`);
  and the checkout mapper does the same for a US address
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Checkout/CheckoutDeliveryMapper.cs:49`).
  Covered by
  [`UsPostalRegionsTests`](group-29-testing-infrastructure.md#per-project-test-rollup) and
  [`UsAddressValidationRulesTests`](group-29-testing-infrastructure.md#per-project-test-rollup).
- **Caveats / not-in-source**: the list covers USPS regions only and carries no country; deciding
  that an address is a US one is the caller's job. The freely associated states that also take USPS
  codes (for example the Marshall Islands) are not in the list (`UsPostalRegions.cs:6-8` names
  exactly what is included).

### PiiRedactor
> MMCA.Common.Domain · `MMCA.Common.Domain.Privacy` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Privacy/PiiRedactor.cs:19` · Level 1 · class (static)

- **What it is**: a small static helper that answers one question for the
  [`PiiAttribute`](#piiattribute) contract, "does this type carry personal data?", and owns the
  placeholder written in place of a masked value (`PiiRedactor.cs:7-13`). It has exactly two public
  members: the `RedactedToken` constant and `HasPii(Type)`.
- **Depends on**: [`PiiAttribute`](#piiattribute) (the marker it reads, `PiiRedactor.cs:3,42`); BCL
  only (`System.Reflection`, `System.Collections.Concurrent`, `PiiRedactor.cs:1-2`).
- **Concept introduced, value-erasing PII masking in the change history.** `[Rubric §13, Observability
  & Operability]` (assesses keeping personal data out of operational records) and `[Rubric §30,
  Compliance, Privacy & Data Governance]` (assesses a real data-minimization control, not just an
  intent). Masking is deliberately **value-erasing** rather than truncating or hashing
  (`PiiRedactor.cs:15-16`): even a value's length or hash can leak information about a data subject,
  so a masked value is replaced wholesale with `RedactedToken`. This is the record-side counterpart
  to [`IAnonymizable`](#ianonymizable)'s storage-side erasure: together they are the two halves of the
  §30/[ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html) story (`[Pii]`
  says *what* is personal; `PiiRedactor` lets the audit trail keep it out of its change rows;
  `IAnonymizable` erases it from *storage*).
- **Walkthrough**
  - `RedactedToken` (`PiiRedactor.cs:22`): the public `const string = "[REDACTED]"` substituted for
    every masked value, so the audit trail and its tests assert against one constant.
  - `Cache` (`PiiRedactor.cs:24`): a private `ConcurrentDictionary<Type, bool>` holding the per-type
    answer, so asking on a hot save path costs one dictionary read (`PiiRedactor.cs:16-17`).
  - `HasPii(Type)` (`PiiRedactor.cs:32`): throws on a null `type` (`PiiRedactor.cs:34`), then
    `Cache.GetOrAdd` runs a `static` lambda that reflects public instance properties and returns
    whether any is readable, not an indexer, and carries the marker via
    `Attribute.IsDefined(p, typeof(PiiAttribute), inherit: true)` (`PiiRedactor.cs:35-42`). The static
    `Attribute.IsDefined` is used rather than the `PropertyInfo` instance method because the instance
    method ignores `inherit` for properties, while the static one walks an override back to its base
    declaration (`PiiRedactor.cs:39-41`): a derived type that overrides a `[Pii]` property without
    repeating the marker still counts (asserted at
    `MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Privacy/PiiRedactorTests.cs:48`). This matches
    [`PiiAttribute`](#piiattribute)'s `Inherited = true`
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/PiiAttribute.cs:36`), and
    `AuditTrailSaveChangesInterceptor` resolves the per-property marker the same way
    (`AuditTrailSaveChangesInterceptor.cs:802-804`).
- **Why it's built this way**: a `static` pure helper has no DI dependency, so it can be called from
  any layer without wiring. Per-type caching keeps the save path cheap; value-erasure (over
  truncation/hashing) is the conservative §30 choice; and one named constant plus one named check
  make the redaction policy auditable in one place ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)).
- **Where it's used**: both members have a production consumer.
  [`AuditTrailSaveChangesInterceptor`](group-07-persistence-ef-core.md#audittrailsavechangesinterceptor)
  calls `HasPii` once per changed entity type and once per owned target
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs:341,429`)
  and writes `RedactedToken` into both the `OldValue` and `NewValue` columns of a redacted property's
  change row (`:365-366,450-451`); per the type's own summary that covers a
  [`PiiAttribute`](#piiattribute) or [`SensitiveAttribute`](#sensitiveattribute) property
  (`PiiRedactor.cs:10-12`). That is how the change history avoids becoming a second copy of personal
  data ([ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html)); the behavior is asserted
  in `AuditTrailSaveChangesInterceptorTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/AuditTrail/AuditTrailSaveChangesInterceptorTests.cs:181-182`)
  and `AuditTrailOwnedAndTwoFactorRedactionTests` (same folder, `AuditTrailOwnedAndTwoFactorRedactionTests.cs:92-93`).
  It is unit-verified by `PiiRedactorTests` (`PiiRedactorTests.cs:48-75`, G25), and the
  [`IAnonymizable`](#ianonymizable) composition is exercised by `PiiErasureContractFitnessTests`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/PiiErasureContractFitnessTests.cs:22`).
- **Caveats / not-in-source**: there is no general-purpose object redaction API: the type answers a
  per-type yes/no and supplies the token, and masking an individual value is the caller's job (today
  only the audit trail). `PiiRedactorTests` pins the public surface to exactly `HasPii` and
  `RedactedToken` (`PiiRedactorTests.cs:75`). Only public instance, readable, non-indexer properties
  are inspected (`PiiRedactor.cs:35-37`), so fields and non-public members are ignored. `HasPii`
  looks only at [`PiiAttribute`](#piiattribute): a type whose only marked member is
  [`SensitiveAttribute`](#sensitiveattribute) answers `false` (`PiiRedactorTests.cs:69`).

### EntityTypeExtensions
> MMCA.Common.Domain · `MMCA.Common.Domain.Extensions` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Extensions/EntityTypeExtensions.cs:34` · Level 1 · class (static, extension block)

- **What it is**: a static class that extends `System.Type` with the computed property
  `IsIdValueGenerated`, answering "does this entity let the database assign its key?", plus the id
  reconciliation helpers built on it: `TryResolveId` (`EntityTypeExtensions.cs:62`, string overload
  `:75`), `TryResolveImportedId` (`:88`, string overload `:101`) and `ResolveIdOrNewGuid` (`:111`),
  all funnelling into one private `TryResolve` (`EntityTypeExtensions.cs:115-142`).
- **Depends on**: [`IdValueGeneratedAttribute`](#idvaluegeneratedattribute) (Level 0),
  [`Error`](group-01-result-error-handling.md#error) (the failure the `Try*` methods report), and
  `System.Reflection`, `System.Collections.Concurrent` and `System.Diagnostics.CodeAnalysis` from the
  BCL (`EntityTypeExtensions.cs:1-5`).
- **Concept reinforced, C# `extension(T)` members.** The `extension(Type entityType)` block
  (`EntityTypeExtensions.cs:39`) is a C# extension-member block; here it is used to hang a **property** (not a method) off a type
  the framework does not own, so call sites read `typeof(Ticket).IsIdValueGenerated` rather than
  `EntityTypeExtensions.IsIdValueGenerated(typeof(Ticket))`. `[Rubric §8, Data Architecture]`
  (assesses whether key-generation strategy is a deliberate, declared decision rather than an
  accident of configuration): the strategy is declared once, as an attribute on the entity, and this
  property is the single reader of that declaration. `[Rubric §15, Best Practices & Code Quality]`: the reflection
  call lives in exactly one place, so a change in how the strategy is declared is a one-file change.
- **Walkthrough**: the property is one expression-bodied member
  (`EntityTypeExtensions.cs:48-50`) that evaluates
  `type.GetCustomAttribute<IdValueGeneratedAttribute>() is not null` through
  `IdValueGeneratedCache.GetOrAdd`, so the answer is cached per type in a static
  `ConcurrentDictionary<Type, bool>` (`EntityTypeExtensions.cs:37`), because the attribute lookup
  allocates and factories ask on every create (`EntityTypeExtensions.cs:36`). The doc comment
  (`EntityTypeExtensions.cs:41-47`) states the intended caller, a factory method deciding at runtime
  whether to assign an explicit id or pass `default`.
  <br>The reconciliation helpers turn a factory's optional `id` argument into the key to assign,
  under two policies named by the method (`EntityTypeExtensions.cs:16-26`). `TryResolveId` ignores a
  supplied id for a generated type and requires one otherwise; `TryResolveImportedId` lets a supplied
  id win even for a generated type (an imported row keeps its external key). Both go through
  `TryResolve`, which returns `true` with the supplied id when `hasId && (suppliedIdWins ||
  !generated)`, `true` with `default` for a generated type, and otherwise `false` with
  `Error.Invariant(code: "Entity.Id.Required", ...)` targeting `"Id"`
  (`EntityTypeExtensions.cs:127-141`), so a missing required id is a failure value, not a throw.
  `ResolveIdOrNewGuid` is the client-assigned Guid case and cannot fail: the supplied id, else
  `Guid.Empty` for a generated type, else `Guid.NewGuid()` (`EntityTypeExtensions.cs:111-112`).
- **Why it's built this way**: a factory cannot ask EF Core what the key strategy is (the Domain
  layer sits below Infrastructure and has no `DbContext`), so the declaration has to live on the
  domain type itself. An attribute plus a reflection reader keeps the Domain layer self-contained
  and keeps the strategy visible on the entity where a reader of the code will look for it.
- **Where it's used**: Helpdesk's entity factory reads the property directly,
  `bool isIdValueGenerated = typeof(Ticket).IsIdValueGenerated;`, immediately before building the
  entity (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/Ticket.cs:74`),
  while Store's factories go through the `TryResolveId` reconciliation instead
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/OrderLine.cs:139`,
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Customers/Customer.cs:89`). In
  Common the property is also read by each data-source engine's `ApplyKeyAndTableMapping`, which maps
  the key as `ValueGeneratedOnAdd()` or `ValueGeneratedNever()` accordingly (for example
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/SQLServerDataSourceEngine.cs:103`).
  The class summary says every aggregate and child factory uses the `TryResolveId` reconciliation
  (`EntityTypeExtensions.cs:9-13`). In Store ten domain files call `TryResolveId`, the `OrderLine`
  and `Customer` factories above among them. ADC's Conference factories use all three helpers:
  `TryResolveId` in most of them (for example
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs:209`),
  `TryResolveImportedId` in `Category` and `CategoryItem`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/Category.cs:67`,
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/CategoryItem.cs:57`),
  and `ResolveIdOrNewGuid` in `Speaker`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs:173`).
  Common's own source declares the helpers but calls none of them. Covered
  by `EntityTypeExtensionsTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Extensions/EntityTypeExtensionsTests.cs:16`)
  and, for the reconciliation, `EntityTypeIdResolutionTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Extensions/EntityTypeIdResolutionTests.cs:14`).

### Address
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Contact` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Address.cs:16` · Level 3 · record (sealed)

- **What it is**: an immutable value object for a postal address. `AddressLine1` is required; the
  remaining five fields (`AddressLine2`, `City`, `State`, `ZipCode`, `Country`) are nullable to
  accommodate international formats (`Address.cs:18-40`).
- **Depends on**: [`AddressInvariants`](#addressinvariants) (mutual, see the cycle note),
  [`Result`](group-01-result-error-handling.md#result), [`ValueObject`](#valueobject), plus
  `System.Runtime.Serialization` and `System.Text.Json.Serialization` from the BCL.
- **Concept introduced, the value-object factory method returning `Result<T>`.** `[Rubric §4,
  Domain-Driven Design]` (value objects with enforced invariants) and `[Rubric §15, Best Practices &
  Code Quality]` (unconstructable invalid state). The pattern: the constructor is `private`
  (`Address.cs:43`), so nothing outside the type can call `new Address(...)`. The only public entry
  point is `static Result<Address> Create(...)` (`Address.cs:69-89`). Pass the invariants and you get
  `Result.Success(new Address(...))`; fail and you get `Result.Failure<Address>(result.Errors)`. An
  *invalid `Address` is therefore unconstructable*. The `[JsonConstructor]` on the private constructor
  (`Address.cs:42`) is the one sanctioned exception: `System.Text.Json` may round-trip an object whose
  fields were already validated on the way in. `[DataContract]` (`Address.cs:15`) plus
  `[DataMember(Order = 1..6)]` on each property (`Address.cs:19,23,27,31,35,39`) pin the wire shape and
  field order for the XML formatter, so the contract stays stable across releases. `[Rubric §9, API &
  Contract Design]`.
- **Documented cycle, `Address` and `AddressInvariants`.** Both types sit at Level 3 in the same
  strongly connected component. `Address.Create` calls `AddressInvariants.EnsureAddressLine1IsValid`
  (`Address.cs:78`), while `AddressInvariants.EnsureAddressIsValid` takes an `Address?` parameter
  (`AddressInvariants.cs:37`). This is deliberate: the invariant helper is the canonical home for the
  constraints (max-length constants, error codes), the value object owns construction. Because each
  references the other, the levelling algorithm assigns them the same level rather than an impossible
  ordering. `[Rubric §2, Design Patterns]` (mutual delegation is acceptable here; neither type owns
  the other's core identity).
- **Walkthrough**
  - `Create(...)` (`Address.cs:69`): wraps the single check in `Result.Combine(...)`
    (`Address.cs:77-78`) so more invariants can be added without restructuring the method, then
    returns `Result.Failure<Address>(result.Errors)` on failure (`Address.cs:80`). Only
    `AddressLine1` is enforced at the value-object level; the optional fields are length-checked by
    the FluentValidation rules in the Application layer.
  - `ToString()` (`Address.cs:93-104`): joins the non-empty parts with `", "` via
    `string.Join` + `Where(part => !string.IsNullOrEmpty(part))`, producing a single human-readable
    line.
- **Why it's built this way**: EF Core stores `Address` as an **owned type** via `OwnsOne`, stated in
  the remarks (`Address.cs:12-14`) and done for real in
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Infrastructure/Persistence/EntityConfiguration/CustomerConfiguration.cs:42`,
  which flattens the six properties into `AddressLine1`, `AddressLine2`, `AddressCity`,
  `AddressState`, `AddressZipCode`, `AddressCountry` columns on the `Customer` table rather than a
  child table. Owned types have value semantics at the persistence level, which is exactly the
  domain semantic.
- **Where it's used**: the Store Identity `Customer` aggregate owns one (configuration cited above,
  through Common's `OwnsAddress`, where every `HasMaxLength` reads an `AddressInvariants` constant, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeBuilderExtensions.cs:149-175`, adopted as a single `OwnsAddress` call with no per-column overrides, `CustomerConfiguration.cs:42`);
  [`RegisterRequest`](group-08-auth.md#registerrequest) carries an optional `Address? Address = null`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Requests/RegisterRequest.cs:25`); the
  [`AddressLine1Rules<T>`](group-06-validation.md#addressline1rulest-addressline2rulest-cityrulest-countryrulest) family and
  [`AddressValidator`](group-06-validation.md#addressvalidator) validate the request-side shape.

### AddressInvariants
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Contact` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/AddressInvariants.cs:9` · Level 3 · class (static)

- **What it is**: a static helper holding the address field **max-length constants** (shared by EF
  configurations and FluentValidation validators) plus two invariant checks that return
  [`Result`](group-01-result-error-handling.md#result).
- **Depends on**: [`Address`](#address) (mutual cycle, same SCC),
  [`Error`](group-01-result-error-handling.md#error),
  [`Result`](group-01-result-error-handling.md#result).
- **Concept introduced, the shared-constants invariant class.** `[Rubric §34, Architecture Governance & Documentation &
  Evolvability]` (assesses whether a constraint has exactly one place to change). Six
  `public static readonly int` constants are declared (`AddressInvariants.cs:12-27`):
  `AddressLine1MaxLength = 200`, `AddressLine2MaxLength = 200`, `CityMaxLength = 100`,
  `StateMaxLength = 100`, `ZipCodeMaxLength = 20`, `CountryMaxLength = 100`. EF entity
  configurations, FluentValidation rules, and these invariants all read the same fields, so changing
  a limit in one place propagates to schema and validation together. This is the shape repeated for
  every validated value type in this group: the invariant class is the single source of truth for
  both the constraint value and the error identity.
- **Walkthrough**
  - `EnsureAddressIsValid(Address? address, string source)` (`AddressInvariants.cs:37`): returns
    `Result.Success()` for a `null` address (an address is optional on many entities,
    `AddressInvariants.cs:39-40`), otherwise delegates to the line-1 check through `Result.Combine`
    (`AddressInvariants.cs:42-43`). Line 1 is the only field checked here; the other fields carry
    only the max-length constants, enforced by schema and validators (`AddressInvariants.cs:29-33`).
  - `EnsureAddressLine1IsValid(string addressLine1, string source)` (`AddressInvariants.cs:52`): an
    expression-bodied conditional over `string.IsNullOrWhiteSpace`; on failure it returns
    `Error.Invariant(code: "Address.Line1.Empty", ...)` (`AddressInvariants.cs:54-58`) carrying the
    caller's method name as `source` and `nameof(addressLine1)` as `target`, which is how failures
    stay traceable without a stack trace.
- **Why it's built this way**: keeping the constants out of the value object lets an EF configuration
  reference `AddressInvariants.AddressLine1MaxLength` without depending on `Address` itself, keeping
  the Infrastructure-to-Shared coupling thin. `[Rubric §3, Clean Architecture]`.
- **Where it's used**: called from `Address.Create` (`Address.cs:78`); every max-length constant is
  read by Common's `OwnsAddress`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeBuilderExtensions.cs:149-175`),
  which `CustomerConfiguration` in Store Identity calls
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Infrastructure/Persistence/EntityConfiguration/CustomerConfiguration.cs:42`)
  and by the [`AddressLine1Rules<T>`](group-06-validation.md#addressline1rulest-addressline2rulest-cityrulest-countryrulest) family in the
  Application layer.

### EmailInvariants
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Contact` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/EmailInvariants.cs:11` · Level 3 · class (static, partial)

- **What it is**: the invariant checks for email addresses (not empty, at most 256 characters, and a
  practical format check) plus the shared `MaxLength` constant.
- **Depends on**: [`Error`](group-01-result-error-handling.md#error),
  [`Result`](group-01-result-error-handling.md#result), and
  `System.Text.RegularExpressions`.
- **Concept introduced, `[GeneratedRegex]` for compile-time regex.** `[Rubric §12, Performance &
  Scalability]` (assesses avoided allocations and avoided per-call work). The class is
  `static partial` (`EmailInvariants.cs:11`) so the source generator can implement the partial
  property `EmailRegex` declared at `EmailInvariants.cs:55-56`. The attribute
  `[GeneratedRegex(@"^[^@\s]+@[^@\s]+\.[^@\s]+$", RegexOptions.None, matchTimeoutMilliseconds: 1000)]`
  bakes a compiled matcher at build time (no `new Regex(...)` at runtime) and the 1000 ms match
  timeout caps any catastrophic-backtracking exposure, which is the `[Rubric §11, Security]` angle on
  a user-supplied string. The pattern is deliberately practical rather than full RFC 5322; the doc
  comment (`EmailInvariants.cs:16-18`) says so plainly instead of overselling it.
- **Walkthrough**: `EnsureEmailIsValid(string email, string source)` (`EmailInvariants.cs:23`) runs
  three sequential guards, each returning a distinct error code so a caller can tell the failures
  apart: `"Email.Empty"` on `string.IsNullOrWhiteSpace` (`EmailInvariants.cs:25-32`),
  `"Email.TooLong"` past `MaxLength` with the limit interpolated through
  `string.Create(CultureInfo.InvariantCulture, ...)` so the message never picks up an ambient locale
  (`EmailInvariants.cs:34-41`), and `"Email.InvalidFormat"` on a regex miss
  (`EmailInvariants.cs:43-50`). All three use `Error.Invariant` rather than `Error.Validation`,
  marking them as domain-level data-integrity rules.
- **Why it's built this way**: `MaxLength = 256` (`EmailInvariants.cs:14`) is one `static readonly`
  field referenced by EF `HasMaxLength` calls and FluentValidation rules alike, the same
  single-source-of-truth idea as [`AddressInvariants`](#addressinvariants).
- **Where it's used**: called by [`Email.Create`](#email) (`Email.cs:37`) and by the email rule
  helpers in the Application validation layer.

### Enumeration<TEnumeration>
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Enumeration.cs:77` · Level 3 · class (abstract, generic)

- **What it is**: the abstract base for a **smart enumeration**: a closed set of named, integer-valued
  members declared on the derived type as `public static readonly` fields. Unlike a CLR `enum`, each
  member is a real object, so behaviour (policies, rates, display rules) can hang off it instead of
  living in a `switch` somewhere else (`Enumeration.cs:13-18`).
- **Depends on**: [`Error`](group-01-result-error-handling.md#error),
  [`Result`](group-01-result-error-handling.md#result), and
  [`EnumerationJsonConverterFactory`](#enumerationjsonconverterfactory) (mutual: the base carries
  `[JsonConverter(typeof(EnumerationJsonConverterFactory))]` at `Enumeration.cs:72` while the factory
  is constrained on `Enumeration<T>`). Externals: `System.Collections.Frozen`,
  `System.Collections.ObjectModel`, `System.Reflection`, `System.Text.Json`.
- **Concept introduced, the self-referencing generic (curiously recurring) constraint.** `[Rubric §4,
  DDD]` (a closed domain vocabulary that carries behaviour) and `[Rubric §1, SOLID]` (open for
  extension: adding a member is a field, not a new `case` in every switch). The declaration is
  `abstract class Enumeration<TEnumeration> where TEnumeration : Enumeration<TEnumeration>`
  (`Enumeration.cs:77-78`). The type parameter is the concrete type itself, which is what lets `All`,
  `FromValue` and `FromName` be **per-enumeration** and strongly typed: `Priority.FromValue(2)`
  returns `Result<Priority>` with no type argument written by hand, and each closed type gets its own
  static lookup tables (static fields on a generic type are per-constructed-type). The
  `CA1000` suppression (`Enumeration.cs:73-76`) exists for exactly this and states the reasoning: a
  non-generic sibling would return the base type and force a cast at every call site.
- **Concept introduced, lazy reflection frozen into a lookup.** `[Rubric §12, Performance &
  Scalability]`. Three `Lazy<T>` statics (`Enumeration.cs:80-88`) build the member set once per closed
  type on first touch: `MembersLazy` runs `DiscoverMembers`, `ByValueLazy` and `ByNameLazy` project it
  into `FrozenDictionary` instances (the name dictionary using `StringComparer.OrdinalIgnoreCase`).
  `FrozenDictionary` is the right structure for a build-once, read-forever table: construction is more
  expensive, lookups are faster than `Dictionary`. `ToFrozenDictionary` also throws `ArgumentException`
  on a duplicate key, which turns two members sharing a `Value` or a `Name` into a fail-fast at first
  use rather than a silent shadowing bug (`Enumeration.cs:35-41`).
- **Walkthrough**
  - `protected Enumeration(int value, string name)` (`Enumeration.cs:93`): the only constructor;
    derived types keep theirs private and expose members as static fields.
  - `Name` (`Enumeration.cs:101`) and `Value` (`Enumeration.cs:105`): getter-only, tagged
    `[DataMember(Order = 1)]` and `[DataMember(Order = 2)]` under the class-level `[DataContract]`
    (`Enumeration.cs:71`). The split is intentional and documented: `Value` is the **persisted**
    representation, `Name` is the **serialized/display** one.
  - `All` (`Enumeration.cs:111`): `IReadOnlyCollection<TEnumeration>`, ordered by `Value`, cached for
    the lifetime of the closed type.
  - `FromValue(int value)` (`Enumeration.cs:121`): `TryGetValue` on the frozen by-value map, else
    `Error.Invariant(code: "Enumeration.UnknownValue", ...)` naming the concrete type in the message
    (`Enumeration.cs:126-130`).
  - `FromName(string name)` (`Enumeration.cs:142`): the case-insensitive twin, null-coalescing the
    argument to `string.Empty` first (`Enumeration.cs:144`), else
    `Error.Invariant(code: "Enumeration.UnknownName", ...)`.
  - `ToString()` (`Enumeration.cs:155`): returns `Name`.
  - `Equals(object?)` (`Enumeration.cs:158-161`) and `GetHashCode()` (`Enumeration.cs:164`):
    type-guarded equality, `GetType() == other.GetType() && Value == other.Value`, hashed as
    `HashCode.Combine(GetType(), Value)`. The class deliberately does **not** implement
    `IEquatable<T>`: the remark at `Enumeration.cs:42-48` cites Sonar S4035 (an unsealed
    `IEquatable<T>` breaks the equality contract for subclasses) and leaves that to a sealed derived
    type. `[Rubric §15, Best Practices & Code Quality]`.
  - `DiscoverMembers()` (`Enumeration.cs:171-180`): reflects over
    `BindingFlags.Public | BindingFlags.Static | BindingFlags.DeclaredOnly`, keeps fields that are
    `IsInitOnly` (that is, `readonly`) and assignable to `TEnumeration`, reads their values, orders by
    `Value` and freezes to a `ReadOnlyCollection`. `DeclaredOnly` is the load-bearing flag: a derived
    hierarchy never inherits another type's members.
- **Why it's built this way**: the remarks (`Enumeration.cs:25-34`) explain the placement and the one
  surprising choice. It lives in `MMCA.Common.Shared` so it stays dependency-free and usable from
  Blazor WASM as well as Domain, and it deliberately does **not** derive from
  [`ValueObject`](#valueobject) because the `ValueObjectsAreImmutableSealedInShared` fitness rule
  asserts that every `ValueObject` derivative is sealed, sits in the Shared layer and has no public
  mutable setter, so deriving would pin every concrete enumeration to Shared and to `sealed`, which
  is not where a consumer declares a per-module set. The rule names no `record` and does not forbid
  the `public static readonly` field idiom this type exists for (`Enumeration.cs:26-33`). `RoleValue`
  ([group-08](group-08-auth.md#rolevalue)) is named in-source as the shipped precedent for the same
  trade-off. `[Rubric §34, Architecture Governance]`: the exception is documented at the point of
  deviation rather than hidden.
- **Where it's used**: the framework ships the base plus its EF and JSON adapters;
  [`EnumerationValueConverter<TEnumeration>`](group-07-persistence-ef-core.md#enumerationvalueconvertertenumeration)
  maps a member to its `int` `Value` and back through `FromValue`, serving optional properties as
  well, and
  [`EnumerationNameValueConverter<TEnumeration>`](group-07-persistence-ef-core.md#enumerationnamevalueconvertertenumeration)
  maps it to its `Name` and back through `FromName`. The value converter throws
  `InvalidOperationException` on any stored value no member declares
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Conversions/EnumerationValueConverter.cs:38,47`);
  the name converter throws only on a non-empty unknown name and materializes empty text as a
  `null` member (`EnumerationValueConverter.cs:77,86-88`),
  and `AddAPI` registers the JSON factory
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:63`).
- **Caveats / not-in-source**: no concrete enumeration ships in ADC or Store today. The one
  production derivative is Helpdesk's `TicketLifecycle`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/TicketLifecycle.cs:21`);
  the other derived types are test fixtures in
  `MMCA.Common.Shared.Tests/ValueObjects/EnumerationTests.cs`,
  `MMCA.Common.Shared.Tests/ValueObjects/Serialization/EnumerationSerializationTests.cs` and
  `MMCA.Common.Infrastructure.Tests/Persistence/Conversions/EnumerationValueConverterTests.cs`. Treat
  the `Priority` sample in the doc comment (`Enumeration.cs:56-68`) as the usage template.

### EnumerationConverter<TEnumeration>
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Enumeration.cs:230` · Level 3 · class (private nested, sealed)

- **What it is**: the actual `JsonConverter<TEnumeration>` for one closed enumeration type. It is a
  **private nested class** inside
  [`EnumerationJsonConverterFactory`](#enumerationjsonconverterfactory) (`Enumeration.cs:230-249`),
  constrained the same way as the base: `where TEnumeration : Enumeration<TEnumeration>`
  (`Enumeration.cs:231`).
- **Depends on**: [`Enumeration<TEnumeration>`](#enumerationtenumeration) (it calls
  `Enumeration<TEnumeration>.FromName`) and `System.Text.Json`.
- **Concept, the generic worker behind a converter factory.** `[Rubric §2, Design Patterns]`
  (factory + strategy: the factory decides *whether* a type is convertible, the worker decides *how*).
  Being private is the point: nothing outside the factory can construct it directly, so the only way
  to obtain one is through `CreateConverter`, which guarantees the generic argument is a legal closed
  enumeration.
- **Walkthrough**
  - `Read` (`Enumeration.cs:233`): rejects a non-string token with
    `throw new JsonException($"{typeof(TEnumeration).Name} must be a string.")`
    (`Enumeration.cs:235-236`), reads the string (`Enumeration.cs:238`), resolves it through
    `Enumeration<TEnumeration>.FromName(name)` (`Enumeration.cs:240`) and throws a naming
    `JsonException` when that fails (`Enumeration.cs:241-242`). It matches
    [`CurrencyJsonConverter`](#currencyjsonconverter) on a non-string token and an unknown value
    (`Enumeration.cs:185-188`), with one difference: an empty string reads back as `Currency.None`
    there (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Currency.cs:98-99`) but
    fails `FromName` and throws here.
  - `Write` (`Enumeration.cs:247-248`): `writer.WriteStringValue(value.Name)`. The wire shape is the
    member name, never the integer, so a JSON payload stays readable and a renumbering is not a
    breaking API change (the integer is the *persistence* representation, handled by
    [`EnumerationValueConverter<TEnumeration>`](group-07-persistence-ef-core.md#enumerationvalueconvertertenumeration)).
- **Where it's used**: instantiated reflectively by
  `EnumerationJsonConverterFactory.CreateConverter` (`Enumeration.cs:208-210`). It has no other
  caller and no public surface.

### EnumerationJsonConverterFactory
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Enumeration.cs:201` · Level 3 · class (sealed)

- **What it is**: a `JsonConverterFactory` that hands System.Text.Json a
  [`EnumerationConverter<TEnumeration>`](#enumerationconvertertenumeration) for any concrete smart
  enumeration, so every member serializes as its `Name`.
- **Depends on**: [`Enumeration<TEnumeration>`](#enumerationtenumeration) (mutual: the base type
  carries `[JsonConverter(typeof(EnumerationJsonConverterFactory))]` at `Enumeration.cs:72`),
  [`EnumerationConverter<TEnumeration>`](#enumerationconvertertenumeration), and
  `System.Text.Json.Serialization`.
- **Concept introduced, why an *open generic* needs a factory.** `[Rubric §9, API & Contract
  Design]`. A `JsonConverter<T>` is closed over one `T`; there is no way to write one converter that
  serves `Priority`, `Severity` and every future enumeration. `JsonConverterFactory` is the
  System.Text.Json extension point for exactly that: `CanConvert` answers "is this type mine?" and
  `CreateConverter` builds the closed converter on demand. There is a second, subtler reason the
  factory has to exist at all, documented at `Enumeration.cs:49-55` and again at `Enumeration.cs:190-194`:
  System.Text.Json reads `[JsonConverter]` off the type it is converting **without walking base
  types**, so the attribute on `Enumeration<T>` does not reach `Priority`. A host therefore either
  repeats the attribute on each concrete type or registers this factory once. `AddAPI` takes the
  second route (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:63`, with the
  inline comment explaining the `inherit: false` behaviour).
- **Walkthrough**
  - `CanConvert(Type typeToConvert)` (`Enumeration.cs:204-205`):
    `GetEnumerationArgument(typeToConvert) == typeToConvert`. Read that carefully: it is true only
    when the type *is* the type argument of its own `Enumeration<T>` base, that is, only for the
    self-referencing closed type. A class deriving further from a concrete enumeration is left to the
    default converter rather than being silently serialized as its base (`Enumeration.cs:212-218`).
  - `CreateConverter(...)` (`Enumeration.cs:208-210`):
    `Activator.CreateInstance(typeof(EnumerationConverter<>).MakeGenericType(typeToConvert))` cast to
    `JsonConverter`. Reflection runs once per type; System.Text.Json caches the resulting converter.
  - `GetEnumerationArgument(Type?)` (`Enumeration.cs:219-228`): walks `type.BaseType` upward looking
    for a generic type whose definition is `typeof(Enumeration<>)`, returning its single generic
    argument, or `null` at the top of the chain.
- **Why it's built this way**: registering one factory in `JsonSerializerOptions.Converters` gives
  uniform name-based JSON for every enumeration across the whole API surface, including the non-MVC
  paths (cache entries, outbox payloads, integration events, typed `HttpClient` calls) that never see
  MVC model binding. The `HandleNull` default of `false` is left alone on purpose
  (`Enumeration.cs:195-199`) so nullable members still deserialize to `null`.
- **Where it's used**: registered in `AddAPI`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:63`), named in that
  method's doc comment alongside `StronglyTypedIdJsonConverterFactory`, with a note that `Currency`
  carries its own converter in Shared (`DependencyInjection.cs:33-35`); also reachable via the `[JsonConverter]` attribute on
  [`Enumeration<TEnumeration>`](#enumerationtenumeration) (`Enumeration.cs:72`) for a member typed as
  the base itself.

### AuditableBaseEntity<TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.Entities` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs:13` · Level 3 · class (abstract)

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
  `entry.Property(...).CurrentValue` during `SaveChangesAsync` (`AuditableBaseEntity.cs:8-10`,
  `AuditableBaseEntity.cs:22-23`). `[Rubric §9, API & Contract Design]` (assesses whether such
  concerns are centralized rather than repeated per handler): no command handler anywhere sets
  `CreatedBy` or `LastModifiedOn`, because
  [`AuditSaveChangesInterceptor`](group-07-persistence-ef-core.md#auditsavechangesinterceptor) does
  it for every tracked `IAuditableEntity`.
  <br>**Soft delete** is the other half. `[Rubric §8, Data Architecture]` (assesses retention and
  deletion semantics): a delete flips a flag rather than removing a row, so foreign keys stay intact
  and history survives; EF global query filters then hide deleted rows from ordinary reads. ADR-005
  (`Website/docs-src/adr/005-soft-delete-vs-erasure.md`) is where soft delete and true erasure are
  reconciled, and [`IAnonymizable`](#ianonymizable) is the erasure half of that pair.
- **Walkthrough**
  - `IsDeleted` (`AuditableBaseEntity.cs:20`): `virtual bool` with a private setter, the soft-delete
    flag itself.
  - `CreatedOn`, `CreatedBy`, `LastModifiedOn`, `LastModifiedBy` (`AuditableBaseEntity.cs:25`,
    `:27`, `:29`, `:31`): the classic audit quartet, all `virtual` with private setters. The pair of
    `#pragma warning disable S1144, CA1819` / `restore` lines that bracket the block
    (`AuditableBaseEntity.cs:24` and `AuditableBaseEntity.cs:56`) is scoped to exactly these members
    and justified inline: the setters look unused because only EF calls them, and `byte[]` is
    required for the rowversion mapping.
  - `DeletedOn` and `DeletedBy` (`AuditableBaseEntity.cs:39`, `AuditableBaseEntity.cs:45`): nullable
    while the entity is active. Together they answer "when was this deleted, and by whom" without a
    separate audit-trail lookup (`AuditableBaseEntity.cs:33-38`).
  - `RowVersion` (`AuditableBaseEntity.cs:55`): `byte[]` initialized to `[]`, mapped per engine by
    `ApplicationDbContext.ConfigureConcurrencyTokens`
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs:142`):
    a database-generated `rowversion` on SQL Server (`IsRowVersion()`, `ApplicationDbContext.QueryFilters.cs:155`),
    a plain concurrency token on PostgreSQL and SQLite (`IsConcurrencyToken()`,
    `ApplicationDbContext.QueryFilters.cs:159`) that the interceptor stamps with a fresh value on every insert and
    update (`AuditSaveChangesInterceptor.cs:113-117`), and none on Cosmos. Where it is mapped, EF
    includes it in every `UPDATE`/`DELETE` `WHERE` clause, which is what turns a lost update into a
    `DbUpdateConcurrencyException` instead of silent data loss (`AuditableBaseEntity.cs:47-54`).
  - `Delete()` (`AuditableBaseEntity.cs:69-82`): `public virtual Result`. It guards on `IsDeleted`
    first and returns `Error.AlreadyDeleted` tagged with the `Delete` source and, as its target, the
    runtime type name `GetType().Name`, so the error names the concrete entity (`Room`, `OrderLine`)
    rather than the base class (`AuditableBaseEntity.cs:73-77`); otherwise it sets the flag and
    returns success. Note what it does
    **not** do: it never touches `DeletedOn`/`DeletedBy`, because the interceptor derives those from
    the flag transition (`AuditableBaseEntity.cs:61-66`).
  - `Undelete()` (`AuditableBaseEntity.cs:91-106`): `protected`, deliberately. Reversing a soft
    delete is a per-entity business decision (BR-135), so an entity opts in by implementing
    [`IReactivatable`](#ireactivatable), typically as `public Result Reactivate() => Undelete();`
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IReactivatable.cs:5-17`). The method
    mirrors `Delete()`: guard (an `Error.Invariant` with code `Entity.NotDeleted`, source `Undelete`
    and the same `GetType().Name` target, `AuditableBaseEntity.cs:95-100`), mutate, return
    [`Result`](group-01-result-error-handling.md#result); the interceptor clears `DeletedOn`/
    `DeletedBy` from the reverse transition on the next save (`AuditableBaseEntity.cs:87-88`).
- **Why it's built this way**: splitting identity, audit, and aggregate behavior across three base
  classes lets a child entity take audit and concurrency without inheriting a domain-event
  collection it will never use. Returning `Result` from `Delete()`/`Undelete()` rather than throwing
  keeps deletion on the same flow-control rail as everything else in the domain (see the Result
  pattern in the [primer](00-primer.md)). Leaving the timestamps to the interceptor is what makes
  the stamps consistent: a single `now` and a single resolved user id per save, applied to every
  entry.
- **Where it's used**: base of
  [`AuditableAggregateRootEntity<TIdentifierType>`](#auditableaggregaterootentitytidentifiertype)
  and, directly, of the child entities inside aggregates (ADC's `Room`, `EventSpeaker`,
  `CategoryItem`, `SessionSpeaker`; Store's `OrderLine`, `ShoppingCartItem`). The stamping side is
  implemented by
  [`AuditSaveChangesInterceptor`](group-07-persistence-ef-core.md#auditsavechangesinterceptor)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/AuditSaveChangesInterceptor.cs:142-143`)
  and covered by
  [`AuditableBaseEntityTests`](group-29-testing-infrastructure.md#per-project-test-rollup) and
  [`AuditableBaseEntityAdditionalTests`](group-29-testing-infrastructure.md#per-project-test-rollup).
- **Caveats / not-in-source**: the delete stamps are written only on a **transition** of the flag
  (`AuditSaveChangesInterceptor.cs:136-140`), so updating an already-deleted row keeps the stamps of
  the delete that produced it rather than refreshing them.

### Email
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Contact` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Email.cs:16` · Level 4 · record (sealed)

- **What it is**: a validated, normalized value object for an email address. Every construction path
  goes through `Create`, which rejects an empty, over-length (above `EmailInvariants.MaxLength`, 256,
  `EmailInvariants.cs:14`) or malformed value (`Email.cs:29-32`) and lowercases the result; the private
  constructor exists for JSON round-tripping only.
- **Depends on**: [`ValueObject`](#valueobject) (Level 0), [`EmailInvariants`](#emailinvariants)
  (Level 3), [`Result<T>`](group-01-result-error-handling.md#result) (Level 2).
- **Concept introduced, normalization at construction.** `[Rubric §4,
  Domain-Driven Design]` (rich value objects with invariant-protected construction). Three ideas
  combine here: (1) the `[JsonConstructor]`-tagged private constructor (`Email.cs:22-23`) keeps
  ad-hoc construction out while letting System.Text.Json rehydrate; (2) `Create` validates *and
  normalizes*, returning `Result<Email>` instead of throwing; (3) there is no implicit conversion to
  `string`, so leaving the value object is always explicit, through `Value` or `ToString()`
  (`Email.cs:47`). The `#pragma warning disable CA1308` around `ToLowerInvariant` (`Email.cs:41-43`) is a scoped
  suppression with its justification on the same line ("Email addresses are conventionally lowercase
  per RFC 5321"). `[Rubric §15, Best Practices & Code Quality]` (suppressions are narrow and
  explained, never blanket).
- **Walkthrough**
  - `Value` (`Email.cs:20`): getter-only `string`, the normalized address, tagged
    `[DataMember(Order = 1)]` under the class-level `[DataContract]` (`Email.cs:15`).
  - `Create(string value)` (`Email.cs:33`): trims null-safely with `value?.Trim() ?? string.Empty`
    (`Email.cs:35`), calls `EmailInvariants.EnsureEmailIsValid(trimmed, nameof(Create))`
    (`Email.cs:37`), propagates `result.Errors` on failure (`Email.cs:39`), and only then lowercases
    (`Email.cs:42`). Order matters: validation runs on the trimmed input, normalization on the
    validated value.
  - `ToString()` (`Email.cs:47`): returns `Value`; there is no implicit conversion to `string`.
- **Why it's built this way**: normalizing once at construction means the rest of the system can
  compare, index and store emails case-insensitively without a `.ToLower()` at every use. The remarks
  (`Email.cs:7-14`) also pin the persistence shape: EF maps this with `HasConversion`, **not**
  `OwnsOne`, so the column stays a flat `nvarchar`, and the framework ships the converter pair rather
  than asking each configuration to hand-roll the lambdas:
  [`EmailValueConverter`](group-07-persistence-ef-core.md#emailvalueconverter)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Conversions/EmailValueConverter.cs:33`)
  and
  [`NullableEmailValueConverter`](group-07-persistence-ef-core.md#nullableemailvalueconverter)
  (`.../EmailValueConverter.cs:60`) for an optional `Email?`.
- **Where it's used**: the Store Identity `Customer` aggregate holds `public Email Email`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Customers/Customer.cs:36`) and
  builds it through `Email.Create` in both `Create` (`Customer.cs:78`) and `ChangeEmail`
  (`Customer.cs:154`); its EF configuration applies `.HasConversion(new EmailValueConverter())`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Infrastructure/Persistence/EntityConfiguration/CustomerConfiguration.cs:33`).
  Note the layering: `RegisterRequest` still carries a raw `string Email`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Requests/RegisterRequest.cs:21`), and the
  conversion into the value object happens inside the domain factory. `[Rubric §9, API & Contract Design]`.

### AuditableAggregateRootEntity<TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.Entities` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs:14` · Level 4 · class (abstract)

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
  operation, and `DomainEventSaveChangesInterceptor` captures them during `SaveChangesAsync`,
  dispatches them only after successful persistence (after commit inside a transaction), then
  removes them from the aggregate (`AuditableAggregateRootEntity.cs:6-12`), which is the entry point
  ADR-003 (`Website/docs-src/adr/003-outbox-dual-dispatch.md`) builds the outbox on.
- **Walkthrough**
  - `private readonly List<IDomainEvent> _domainEvents = []` (`AuditableAggregateRootEntity.cs:17`)
    with `IReadOnlyCollection<IDomainEvent> DomainEvents` (`:19`): the accumulator, exposed only as
    a read-only view. It is not closed to outside appends, though: `AddDomainEvent` below is
    `public` (`:25`), so any caller holding the aggregate can enqueue an event.
  - `AddDomainEvent(IDomainEvent)` (`AuditableAggregateRootEntity.cs:25-29`): null-guards, then
    appends. Called from the aggregate's own factory and mutation methods.
  - `ClearDomainEvents()` (`AuditableAggregateRootEntity.cs:35`): empties the queue wholesale. The
    persistence pipeline does not call it; it removes exactly the events it captured through
    `RemoveDomainEvents` (`:31-34`).
  - `RemoveDomainEvents(IEnumerable<IDomainEvent>)` (`AuditableAggregateRootEntity.cs:38-51`): the
    surgical version. It builds a `HashSet<IDomainEvent>` over
    **`ReferenceEqualityComparer.Instance`** (`:44`) and removes only the captured instances, because
    two structurally equal events raised separately are still two distinct occurrences (`:42-43`).
    An empty input returns early (`:45-48`).
  - `SetItems<TChildEntity>(List<TChildEntity>, IEnumerable<TChildEntity>)`
    (`AuditableAggregateRootEntity.cs:61-77`): always materializes the incoming sequence into a
    **fresh** `List<TChildEntity>` (`:72`), which both avoids double enumeration and guards the
    case where the caller passes the backing collection itself (or a read-only view over it): an
    in-place reuse would be emptied by the `Clear()` before `AddRange` could read it (`:70-71`).
    It then calls the validation hook (`:73`) and runs `Clear()` + `AddRange()` on the **same list
    instance** (`:75-76`). Never replacing the list reference is what keeps EF change tracking able
    to see the adds and removes.
  - `ValidateSetItems<TChildEntity>` (`AuditableAggregateRootEntity.cs:88-93`): `protected virtual`,
    empty by default. The extension point for rules such as "a fulfilled order line cannot be
    removed".
  - `GetChildOrNotFound<TChild, TChildId>` (`AuditableAggregateRootEntity.cs:106-123`): a
    `FirstOrDefault` over the in-memory collection matching on `Id.Equals(childId) && !c.IsDeleted`
    (`:113`), returning `Error.NotFound` with source and target rather than throwing or returning
    `null`.
  - `RemoveChildOrNotFound<TChild, TChildId>` (`AuditableAggregateRootEntity.cs:159-179`): the
    lookup above followed by the child's own `Delete()`, short-circuiting on either failure. The
    lookup is unwrapped with `TryGetValue(out var child)` (`:167`), so the failed lookup result is
    returned as-is and the success path reads the child without a null-forgiving `Value!`. The
    deleted child comes back **in the result** rather than being consumed here, because which domain
    event a removal raises is aggregate vocabulary and therefore the caller's decision
    (`:136-147` shows the intended call shape, which unwraps the same way with
    `TryGetValue(out var removed)`, `:141`).
  - `RestoreChild<TChild, TChildId>` (`AuditableAggregateRootEntity.cs:213-250`): constrained
    `where TChild : AuditableBaseEntity<TChildId>, IReactivatable` (`:218`). It takes the child as an
    **instance**, not an id, because a soft-deleted row is hidden by the global query filter and is
    not reachable through the loaded collection: the caller resolves it with an `ignoreQueryFilters`
    read (`:185-187`). It rejects a candidate that is not soft-deleted using an error code the
    **caller** supplies (`:224-232`), calls `Reactivate()` (`:234`), and re-adds the child only when
    the collection does not already carry that id (`:244-247`).
  - `DeleteChildren<TChild, TChildId>` (`AuditableAggregateRootEntity.cs:274-293`): cascades a soft
    delete across a child collection, **skipping** children that are already deleted (`:284-287`) so
    re-deleting a parent is idempotent, and combining the rest with
    [`Result.Combine`](group-01-result-error-handling.md#result) (`:292`). The results list is
    allocated lazily (`:280`, `:289`), so a childless cascade allocates nothing.
- **Why it's built this way**: each of these helpers is the loop an aggregate method would
  otherwise hand-roll (for `DeleteChildren`, iterate the children, call `Delete()`, collect the
  results, combine; `:258-261`). The consistent split is that the base class owns the mechanics (find, delete,
  restore, cascade, aggregate the errors) while the aggregate method owns the vocabulary (which
  event, which error code), which is why `RemoveChildOrNotFound` and `RestoreChild` hand the child
  back instead of raising an event themselves, and why `RestoreChild` takes
  `notDeletedErrorCode` as a parameter for the same reason `GetChildOrNotFound` takes `source`
  (`AuditableAggregateRootEntity.cs:202-207`). Ownership checks and field re-validation stay in the
  calling method and run **before** the helper, so a rejected restore leaves the child untouched
  (`:192-195`).
- **Where it's used**: base class for every aggregate root in the consumers. ADC's `Event` uses
  three `DeleteChildren` calls in one `Result.Combine`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs:373-375`) and
  `RestoreChild` for room and event-speaker reinstatement (`Event.cs:533`, `Event.cs:613`);
  `Session` cascades to its speakers, question answers and category items
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/Session.cs:339-341`),
  restores speakers and category items (`Session.cs:397`, `Session.cs:472`) and removes speakers,
  category items and question answers with `RemoveChildOrNotFound` (`Session.cs:414`,
  `Session.cs:492`, `Session.cs:557`); `Category`
  cascades to its items
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/Category.cs:112`) and
  removes one with `RemoveChildOrNotFound` (`Category.cs:198`). The
  event queue is drained by
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor),
  which calls `RemoveDomainEvents` per captured entry
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs:484`).
  Covered by
  [`AuditableAggregateRootEntityTests`](group-29-testing-infrastructure.md#per-project-test-rollup)
  and
  [`AuditableAggregateRootEntityAdditionalTests`](group-29-testing-infrastructure.md#per-project-test-rollup).
- **Caveats / not-in-source**: `SetItems` and the child helpers operate purely on the in-memory
  collection. If an aggregate was loaded without its children included, `GetChildOrNotFound` returns
  `NotFound` for a child that exists in the database; nothing in this class detects that case.

### Currency
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Financial` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Currency.cs:16` · Level 3 · record (sealed)

- **What it is**: an ISO 4217 currency value object built as a **closed set**: `Currency.Usd` and
  `Currency.Eur` are the only public instances (`Currency.cs:28,31`), the constructor is private
  and takes the code plus its ISO 4217 minor units (`Currency.cs:33-37`), and `None` is an
  `internal` sentinel used by [`Money`](#money) (`Currency.cs:25`).
- **Depends on**: [`CurrencyJsonConverter`](#currencyjsonconverter) (mutual cycle),
  [`Error`](group-01-result-error-handling.md#error),
  [`Result`](group-01-result-error-handling.md#result), [`ValueObject`](#valueobject).
- **Documented cycle, `Currency` and `CurrencyJsonConverter`.** Both live in the same file
  (`Currency.cs:16` and `Currency.cs:85`). `Currency` carries
  `[JsonConverter(typeof(CurrencyJsonConverter))]` (`Currency.cs:15`) while the converter's `Read`
  calls `Currency.FromCode` (`Currency.cs:101`). The mutual reference puts both at Level 3.
- **Concept introduced, the closed-set (type-safe enum) value object.** `[Rubric §4, DDD]`
  (eliminates primitive obsession: no raw `"USD"` strings travelling through the domain). Instead of
  a `string`, all code holds `Currency.Usd`, a statically typed singleton. Validation happens once, at
  the boundary, in `FromCode`; inside the domain you are guaranteed to hold a known currency. Adding
  a currency means adding a field (with its minor units) and listing it in `All`
  (`Currency.cs:66-70`), which is the single extension point.
- **Walkthrough**
  - `EmptyCurrency` / `InvalidCurrency` (`Currency.cs:19,22`): pre-built `Error.Validation` singletons
    for the two failure paths, so a bad call reuses the same `Error` instance (each failure still
    wraps it in a new `Result`, `Currency.cs:56,60`).
  - `None` (`Currency.cs:25`): `internal static readonly Currency None = new(string.Empty,
    minorUnits: 2)`, the empty-code sentinel behind `Money.Zero()`; the doc comment
    (`Currency.cs:10-13`) states it crosses the wire only as the empty code of a zero amount, which
    [`CurrencyJsonConverter`](#currencyjsonconverter) reads back as the sentinel and
    [`Money`](#money)'s JSON read refuses beside a non-zero amount.
  - `Code` (`Currency.cs:40`): `string` with an `init` accessor, the ISO three-letter code.
  - `MinorUnits` (`Currency.cs:46`): get-only `int`, the number of decimal places an amount in this
    currency may carry; the doc comment (`Currency.cs:42-45`) names `Money.Create` as the consumer
    that refuses an amount with more.
  - `FromCode(string code)` (`Currency.cs:53`): empty-guard first (`Currency.cs:55-56`), then a
    case-insensitive `FirstOrDefault` scan over `All` (`Currency.cs:58`), returning the *singleton*
    on success, so `Currency.Usd` is reference-identical everywhere.
  - `All` (`Currency.cs:66`): `IReadOnlyCollection<Currency>` collection expression containing `Usd`
    and `Eur`.
- **Why it's built this way**: pre-constructed singletons mean no `Currency` or `Error` is built per
  call and make comparison trivial; the closed set makes an unknown code representable only *outside*
  the domain. `[Rubric §12, Performance & Scalability]` for the reused instances.
- **Where it's used**: [`Money`](#money) holds a `Currency` (`Money.cs:42`);
  [`CurrencyJsonConverter`](#currencyjsonconverter) serializes it everywhere, MVC included: `AddAPI`
  registers no currency converter of its own, only the enumeration and strongly typed identifier
  factories (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:58-69`).
- **Caveats / not-in-source**: `All` has exactly two entries today, and every instance, `None`
  included, declares `minorUnits: 2` (`Currency.cs:25,28,31`). A deployment needing a third
  currency changes framework source, not configuration.

### CurrencyJsonConverter
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Financial` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Currency.cs:85` · Level 3 · class (sealed)

- **What it is**: a `JsonConverter<Currency>` that writes [`Currency`](#currency) as its ISO code
  string and reads it back through `Currency.FromCode`.
- **Depends on**: [`Currency`](#currency) (mutual cycle, see above) and `System.Text.Json`.
- **Concept introduced, the strict boundary converter.** `[Rubric §9, API & Contract Design]`
  (assesses consistent, stable serialization) and `[Rubric §11, Security]` (assesses input rejected at
  the edge rather than coerced). The class doc (`Currency.cs:73-84`) states the design goal: a
  non-string token and an unknown code both throw `JsonException`, and the same converter serves MVC
  model binding and the non-MVC paths (cache, outbox, integration events, typed HttpClient calls), so
  they all fail the same way (`Currency.cs:75-78`). That matters because a `Currency` crosses far more than the controller
  boundary: it is also serialized into outbox rows and cache entries.
- **Walkthrough**
  - `Read` (`Currency.cs:88`): rejects any token that is not a JSON string with
    `throw new JsonException("Currency must be a string.")` (`Currency.cs:90-91`), so `{"currency": 5}`
    fails loudly instead of coercing. An empty string maps to the `Currency.None` sentinel
    (`Currency.cs:98-99`), symmetric with `Write` so a serialized `Money.Zero()` round-trips; this
    converter sees only the currency, so refusing a non-zero amount with that sentinel is left to
    [`Money`](#money)'s JSON read. Any other code goes through `Currency.FromCode(code)`
    (`Currency.cs:101`) and a second
    `JsonException` naming the offending code on failure (`Currency.cs:102-103`). Throwing (rather than
    returning a `Result`) is correct here: malformed JSON is a deserialization error, not a domain
    outcome.
  - `Write` (`Currency.cs:109-110`): `writer.WriteStringValue(value.Code)`. The wire shape is just the
    three-letter string.
  - Null handling: `HandleNull` is left at its default `false` (documented at `Currency.cs:80-83`), so
    System.Text.Json short-circuits a JSON `null` before this converter runs and a `Currency?` or
    `Money?` member still deserializes to `null` rather than throwing.
- **Where it's used**: applied automatically through the `[JsonConverter]` attribute on `Currency`
  (`Currency.cs:15`). There is no separate API-layer converter: the class doc states that the same
  converter serves MVC model binding and the non-MVC paths (`Currency.cs:73-78`), and `AddAPI` adds
  only the enumeration and strongly typed identifier factories
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:58-69`).
- **Caveats / not-in-source**: there is no version sentinel. If the closed code set ever shrinks,
  deserializing a previously stored code (a stale cache entry, an old outbox row) throws
  `JsonException`.

### Money
> MMCA.Common.Shared · `MMCA.Common.Shared.ValueObjects.Financial` · `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Money.cs:22` · Level 4 · record (sealed)

- **What it is**: a value object pairing a `decimal Amount` with a [`Currency`](#currency)
  (`Money.cs:38,42`), carrying arithmetic operators, a `Result`-safe `Add`, and `Currency.None` as a
  zero-accumulator sentinel.
- **Depends on**: [`ValueObject`](#valueobject) (Level 0), [`Currency`](#currency) (Level 3),
  [`Error`](group-01-result-error-handling.md#error) (Level 1),
  [`Result<T>`](group-01-result-error-handling.md#result) (Level 2).
- **Concept introduced, behaviour on the value object (and a deliberate two-path API).** `[Rubric §4,
  DDD]` (a rich value object encapsulates behaviour, not just data). `Money` is the most
  concept-dense type in this group:
  - **Errors as named constants.** `NoCurrency`, `CurrencyMismatch` and `ExcessScale`
    (`Money.cs:25,28,34`) are `public static readonly Error` fields, so a caller can compare against
    the constant instead of string-matching a message.
  - **Two addition paths.** `operator +` (`Money.cs:152`) delegates to `Add`, unwraps the sum with
    `result.TryGetValue(out var sum)`, and otherwise *throws* `InvalidOperationException` carrying
    `result.Errors[0].Message` when the currencies clash (`Money.cs:154-157`); the doc comment above it (`Money.cs:145-148`) tells you to "prefer `Add` for
    Result-based error handling". This is an intentional usability trade-off: operator syntax for
    trusted arithmetic inside one currency, the `Result` path for anything derived from untrusted
    input.
  - **`Currency.None` as an additive identity.** `AddUnchecked` (`Money.cs:199-206`) returns the other
    operand untouched when either side has no currency, which is what makes `Zero()` usable as an
    `Aggregate` seed before the target currency is known.
  - **Fail-fast round-trip constructor.** The `[JsonConstructor]` private constructor
    (`Money.cs:61-71`) throws `JsonException("Money requires a currency.")` when `currency` is
    `null` (`Money.cs:64-67`), and its doc comment (`Money.cs:47-57`) explains the contract: "no
    currency" is `Currency.None`, never `null`. A JSON payload that omits the currency or carries a
    JSON `null` is therefore refused as invalid JSON, so the MVC body formatter answers 400 with the
    JSON path instead of a 500; an EF value converter that yields `null` is a broken contract and
    fails fast with the same exception rather than surfacing as a NullReferenceException three layers
    away. `Create` keeps `ArgumentNullException` for non-JSON callers (`Money.cs:106`).
    `[Rubric §15, Best Practices & Code Quality]`.
  - **A JSON-only guard for the sentinel.** `Money` implements `IJsonOnDeserialized`
    (`Money.cs:22`), and its explicit `OnDeserialized` (`Money.cs:82`) throws
    `JsonException("A non-zero amount requires a currency.")` when `Currency == Currency.None` and
    `Amount != 0`. The round-trip constructor bypasses `Create`, and the JSON currency converter
    ([`CurrencyJsonConverter`](#currencyjsonconverter)) reads the empty code back as `Currency.None` so a serialized `Zero()` round-trips; only a zero amount
    may carry that sentinel, otherwise the amount would be silently dropped by the arithmetic. It
    surfaces as invalid JSON (a 400 on the MVC path). EF materialization does not run the callback, so
    a stored row is never refused here.
  - **An assembly-private unchecked factory.** `internal static Money CreateUnsafe(decimal, Currency)`
    (`Money.cs:221`) builds a value without currency validation, and its doc comment
    (`Money.cs:217-220`) states it is for callers inside `MMCA.Common.Shared` only: no
    `InternalsVisibleTo` exposes it, so test assemblies cannot reach it and the illegal-value path
    stays closed outside the assembly.
- **Walkthrough**
  - `Amount` (`Money.cs:38`) and `Currency` (`Money.cs:42`): `init`-only, `[DataMember(Order = 1)]`
    and `[DataMember(Order = 2)]` under `[DataContract]` (`Money.cs:21`). `IsNegative`
    (`Money.cs:45`) is a computed predicate; negative amounts are explicitly allowed (refunds,
    adjustments).
  - `Create(decimal amount, Currency currency)` (`Money.cs:104`): null-guards the reference, then
    rejects `Currency.None` with `NoCurrency` (`Money.cs:108-109`), because external callers must name a
    real currency. It then refuses an amount whose value needs more decimal places than
    `currency.MinorUnits`: when `!FitsScale(amount, currency.MinorUnits)` it returns `ExcessScale`
    enriched with `.WithSource(nameof(Create))` and `.WithTarget(currency.Code)`
    (`Money.cs:111-116`). The doc comment (`Money.cs:90-96`) gives the reason, that the in-memory
    value must equal what the `decimal(18,2)` column stores, and the rule that trailing zeros do not
    count: 10.500 USD is accepted (it equals 10.50), 10.005 USD is refused. Only `Create` enforces this
    check; the round-trip constructor, the operators and `CreateUnsafe` do not.
  - `FitsScale(decimal amount, int minorUnits)` (`Money.cs:132-133`) is that scale rule as a public
    predicate, `amount == Math.Round(amount, minorUnits, MidpointRounding.ToZero)`, for a caller that
    holds a bare amount and a minor-unit count rather than a `Money` (a configured threshold, a
    validator over a request field, per `Money.cs:121-127`); `minorUnits` outside 0 to 28 throws
    `ArgumentOutOfRangeException` (`Money.cs:131`). The instance form `FitsCurrencyScale()`
    (`Money.cs:143`) applies it to `Amount` and `Currency.MinorUnits`. A value built by `Create` always
    fits, but one deserialized from JSON may not, because the round-trip constructor does not check
    scale. Its doc comment (`Money.cs:135-140`) explains why it is a method rather than a property: a
    property would be serialized with every `Money` and change the API's response shape.
  - `operator +` (`Money.cs:152`) and `operator *` (`Money.cs:164`, by an `int` quantity), with
    `Multiply(Money, int)` (`Money.cs:192`) as the named alias the operator-averse analyzers expect.
  - `Add(Money first, Money second)` (`Money.cs:175`): returns `CurrencyMismatch` enriched with
    `.WithSource(nameof(Add))` and `.WithTarget($"{first.Currency.Code} + {second.Currency.Code}")`
    (`Money.cs:180-182`) **only** when both sides carry a real and differing currency; otherwise it
    delegates to `AddUnchecked`.
  - `Zero()` (`Money.cs:210`) returns `new(0, Currency.None)`; `Zero(Currency)` (`Money.cs:215`) fixes
    the currency. `IsZero()` (`Money.cs:225`) is `this == Zero(Currency)`, which works precisely
    because record equality is structural.
- **Why it's built this way**: putting arithmetic on the type removes scattered `a.Amount + b.Amount`
  expressions that quietly ignore currency. Persistence follows the same "ship the helper" rule as
  `Email`: the remarks (`Money.cs:15-20`) direct configurations at
  `EntityTypeBuilderExtensions.OwnsMoney`
  ([group-07](group-07-persistence-ef-core.md#entitytypebuilderextensions),
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeBuilderExtensions.cs:66`),
  which produces the amount column plus ISO-code column mapping together with the currency round-trip
  fallback every hand-rolled `OwnsOne` block would otherwise have to repeat.
- **Where it's used**: the Store Sales `Order` aggregate holds `public Money Total`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs:138`) and seeds `Total`,
  `Subtotal`, `ShippingCost` and `TaxAmount` with `Money.Zero()` in its private constructor
  (`Order.cs:301-304`). Its derived `TotalSavings` (`Order.cs:168`) shows both sides of the sentinel:
  it accumulates `Money.Add(total, line.Savings)` (`Order.cs:179`) from `Money.Zero(Total.Currency)`
  (`Order.cs:176`), and the comment above it (`Order.cs:172-175`) explains why it does not seed with
  the currency-less `Money.Zero()`: a read that does not load the lines would sum nothing and hand the
  client a currency-less zero, whose empty code the JSON converter reads back only as the
  `Currency.None` sentinel (`Currency.cs:98-99`), never as the order's currency. A failed `Add` returns the
  running total rather than throwing (`Order.cs:180-181`).
  The Catalog module carries prices the same way, and the UI formats values through
  [`MoneyExtensions`](group-15-common-ui-framework.md#moneyextensions).

### CommonInvariants
> MMCA.Common.Domain · `MMCA.Common.Domain.Invariants` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs:14` · Level 5 · class (static)

- **What it is**: the shared catalogue of reusable domain invariant checks, 27 public static methods
  that every module's own invariant class delegates to. 25 of them return
  [`Result`](group-01-result-error-handling.md#result), so a check either passes with
  `Result.Success()` or yields a typed invariant failure; the other two are the `bool` predicates
  `IsEndAfterStart` (`CommonInvariants.cs:215,230`) behind the strict range check. Nothing here throws.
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
  executable content the moment a link or an image renders them
  (`CommonInvariants.cs:345-351`). Requiring an absolute URI on an `http`/`https` scheme closes that
  without constraining host or path. Its stricter sibling `EnsureUrlIsAbsoluteHttps` accepts `https`
  only, for a value every visitor's client fetches (an image, a tracking link), where an `http:`
  value would be mixed content (`CommonInvariants.cs:368-373`).
- **Walkthrough**: two constants, `LightTheme = "light"` (`CommonInvariants.cs:17`) and
  `DarkTheme = "dark"` (`:20`), then the catalogue. Every method is `static`, most are
  expression-bodied ternaries, and every `Result`-returning one ends with the same
  `code, message, source, target` quartet.

  | Method | File:Line | What it enforces (and what passes) |
  |--------|-----------|------------------------------------|
  | `EnsureStringIsNotEmpty` | `CommonInvariants.cs:31` | Fails on null, empty, or whitespace. |
  | `EnsureStringMaxLength` | `CommonInvariants.cs:48` | Fails only when a non-null value exceeds `maxLength`; null and empty pass. |
  | `EnsureIdIsNotDefault<TId>` | `CommonInvariants.cs:64` | `where TId : struct, IEquatable<TId>`; fails on `default` (0 for `int`, `Guid.Empty`). |
  | `EnsureBytesAreNotEmpty` | `CommonInvariants.cs:80` | Fails on a null or zero-length `byte[]`. |
  | `EnsureIntIsPositive` | `CommonInvariants.cs:95` | Fails on `value <= 0`. |
  | `EnsureMoneyIsNotNegative` | `CommonInvariants.cs:111` | Fails on null or `Money.IsNegative`; zero passes (free items). |
  | `EnsureCollectionIsNotEmpty<T>` | `CommonInvariants.cs:127` | Fails on null or `Count == 0`. |
  | `EnsurePreferredCultureIsValid` | `CommonInvariants.cs:143` | Null passes (follow the request default); otherwise must be in `SupportedCultures` (ADR-027). |
  | `EnsurePreferredThemeIsValid` | `CommonInvariants.cs:159` | Null passes (follow the system); otherwise `light`/`dark`, `OrdinalIgnoreCase` (ADR-028). |
  | `EnsureEnumIsDefined<TEnum>` | `CommonInvariants.cs:178` | `Enum.IsDefined`, rejecting the arbitrary integers a cast or a deserialized payload can produce. |
  | `EnsureEndIsNotBeforeStart<T>` | `CommonInvariants.cs:199` | `where T : IComparable<T>`; equal endpoints pass, so a single-day range is allowed. Its doc comment points a domain that forbids a zero-length range at `EnsureEndIsAfterStart` (`:186-189`). |
  | `IsEndAfterStart<T>` | `CommonInvariants.cs:215`, `:230` | `bool` predicate, `end.CompareTo(start) > 0`; the nullable overload (`where T : struct, IComparable<T>`) answers `true` when either side is null. Public for a caller that reports the violation under its own error type or only warns (`:207-209`). |
  | `EnsureEndIsAfterStart<T>` | `CommonInvariants.cs:247`, `:266` | The strict sibling: equal endpoints fail, so a zero-length range is refused. The nullable overload lets an open range (either side null) pass. |
  | `EnsureStringLengthIsWithin` | `CommonInvariants.cs:288` | Required string within an inclusive `[min, max]`; null/empty/whitespace fails. One error instead of two. |
  | `EnsureOptionalStringMaxLength` | `CommonInvariants.cs:311` | Same bound as `EnsureStringMaxLength`; exists so an optional field states that intent at the call site (`:298-303`). |
  | `EnsureTimeZoneIsValid` | `CommonInvariants.cs:335` | Null passes; otherwise `TimeZoneInfo.TryFindSystemTimeZoneById`, which answers `false` for an unknown or a corrupt identifier and never throws, keeping the check off the exception path (`:321-328`). |
  | `EnsureUrlIsWellFormed` | `CommonInvariants.cs:362` | Null/empty passes; otherwise absolute `http`/`https` only. Carries a justified CA1054 suppression (`:358-361`). |
  | `EnsureUrlIsAbsoluteHttps` | `CommonInvariants.cs:388` | Null/empty passes; otherwise absolute `https` only, through `HttpsUrl.IsAbsoluteHttps` (`:375`). Same justified CA1054 suppression (`:384-387`). |
  | `EnsureCountIsWithin` | `CommonInvariants.cs:405` | Inclusive `[minCount, maxCount]` range on a count. |
  | `EnsureCollectionIsEmpty<T>` | `CommonInvariants.cs:422` | The mirror of `EnsureCollectionIsNotEmpty`: the guard a delete needs when dependants must go first. Null passes. |
  | `EnsureValuesAreUnique<T>` | `CommonInvariants.cs:443` | No duplicates under a caller-supplied `IEqualityComparer<T>` (null = the type default). A null sequence passes, vacuously unique. |
  | `EnsureFlagIsTrue` | `CommonInvariants.cs:473` | The state guard for an action a flag requires (an event must be published). |
  | `EnsureFlagIsFalse` | `CommonInvariants.cs:489` | The state guard for an action a flag forbids (a service session cannot be edited). |
  | `EnsureNullableIntIsPositive` | `CommonInvariants.cs:505` | Null passes; zero and negatives fail. |
  | `EnsureIntIsNotNegative` | `CommonInvariants.cs:521` | Zero passes, which is what separates it from `EnsureIntIsPositive` (an on-hand quantity may be zero). |

  The one private member, `IsAbsoluteHttpUrl` (`CommonInvariants.cs:531-534`), backs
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
  comments tell the caller to compose instead (`CommonInvariants.cs:326-327`, `:349-350`, `:376`),
  keeping each error attributable to one rule.
- **Where it's used**: inside the framework by
  [`PushNotificationInvariants`](group-10-notifications.md#pushnotificationinvariants)
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/Invariants/PushNotificationInvariants.cs:20-26`),
  by `PushNotification` itself
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs:132,139`),
  and by two Application-layer
  validators that call a check directly
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ChangePreferences/ChangePreferencesCommandValidatorBase.cs:66,73`,
  `MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs:170`).
  [`AddressInvariants`](#addressinvariants) and [`EmailInvariants`](#emailinvariants) do not use it:
  they live in Shared, below Domain, and build their failures with `Error.Invariant` directly
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/AddressInvariants.cs:54`,
  `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/EmailInvariants.cs:27`). Beyond
  the framework, the module invariant classes in every consumer call it, MMCA.Helpdesk's included
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/TicketInvariants.cs:26-40`). In MMCA.ADC alone there are 144 call lines across 24
  files, for example
  [`EventInvariants`](group-17-conference-domain.md#eventinvariants)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/EventInvariants.cs:75-76`,
  `:96`, `:120`, `:142`, `:158`),
  [`SessionInvariants`](group-17-conference-domain.md#sessioninvariants) (the strict range check,
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionInvariants.cs:151`),
  [`SpeakerInvariants`](group-17-conference-domain.md#speakerinvariants) (the https-only check,
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/SpeakerInvariants.cs:122`),
  [`UserSessionBookmarkInvariants`](group-22-engagement-module.md#usersessionbookmarkinvariants),
  and [`UserInvariants`](group-24-identity-module.md#userinvariants). MMCA.Store uses
  `EnsureMoneyIsNotNegative` in
  `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/OrderInvariants.cs:43` and
  `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/ProductInvariants.cs:134`.
  Exercised directly by `CommonInvariantsTests` and `CommonInvariantsRangeAndHttpsTests`
  ([per-project test rollup](group-29-testing-infrastructure.md#per-project-test-rollup)).
- **Caveats / not-in-source**: `EnsureTimeZoneIsValid` resolves against the **host's** time zone
  database (`CommonInvariants.cs:337`), so an identifier valid on a Windows developer machine and an
  identifier valid on a Linux CI runner are not guaranteed to be the same set. Nothing in this file
  normalizes between the two naming schemes.


---
[⬅ Result & Error Handling](group-01-result-error-handling.md)  •  [Index](00-index.md)  •  [Querying: Specifications, Filtering & the Entity Query Service ➡](group-03-querying-specifications.md)
