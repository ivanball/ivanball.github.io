# Optimistic concurrency with a required If-Match: RowVersion from the database to a 412

> Series: MMCA.Common · Article #13 (deep-dive) · Pillar P2/P3 · Group G07 · Rubric §8 · ADR-035 ·
> Status: grounded in `Website/docs-src/adr/035-optimistic-concurrency.md`, `MMCA.Common.Shared/DTOs/IConcurrencyAware.cs`,
> `MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`, `MMCA.Common.Application/.../Persistence/IRepository.cs`,
> `MMCA.Common.Infrastructure/.../EFRepository.cs`, `MMCA.Common.Application/.../MutateEntityHandlerBase.cs`,
> `ApplicationDbContext.QueryFilters.cs` (`ConfigureConcurrencyTokens`), `DataSources/Engines/RowVersionStrategy.cs` and the four
> engine capability declarations, `CosmosDbContext.cs`, `AuditSaveChangesInterceptor.cs`,
> `MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs`, `MMCA.Common.API/Controllers/ApiControllerBase.cs`,
> `MMCA.Common.API/Concurrency/SupportsIfMatchAttribute.cs`, `MMCA.Common.Shared/Http/ConcurrencyETag.cs`,
> `MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Governance.cs`,
> `MMCA.Common.Testing.Architecture/Rules/Api/ArchitectureRules.Controllers.cs`, and the ADC/Store/Helpdesk adopters. No em dashes.

**Subtitle:** Two admins open the same session, both edit it, both hit Save. Without a precondition the
second write silently wins and the first admin's change is gone, with no error, no log, no trace. Here is
the concurrency token that travels from the database out as a weak `ETag`, back in a required `If-Match`
header, and into EF's WHERE clause, so a stale edit is a `412 Precondition Failed` and a write that states
no precondition at all is a `428 Precondition Required`, formalized in ADR-035.

---

An organizer opens a conference session to fix the room. A speaker opens the same session, at the same
time, to fix the abstract. Both read the row. The organizer saves first. Then the speaker saves, over the
top, and the room change vanishes. Nobody typed anything wrong. Nobody saw an error. The system did
exactly what a load-modify-save handler does by default: it loaded the freshest row, applied the request,
and wrote it back. Last write wins.

That default is fine for a single-user admin tool and quietly wrong for a multi-actor system. Every
mutable aggregate in the framework is edited through the same shape: the update handler fetches the
tracked entity, applies the request, and calls `SaveChangesAsync`. With one shared context per engine
(ADR-006) and no concurrency token, two editors who both read a row and save in turn overwrite each other
and nothing surfaces the collision.

## Why it matters, and why it is not idempotency

The lost update is a data-integrity bug that never announces itself. It does not throw. It does not log.
It leaves a perfectly valid-looking row. You find out when the organizer reopens the session a day later
and their room assignment is simply not there, and by then the winning write is indistinguishable from a
correct one.

It is worth being precise about what this is, because the framework already carries two things that sound
adjacent. Request idempotency (ADR-017) dedups a client that retries the *same* request. The consumer
inbox (ADR-021) dedups a broker that redelivers the *same* event. Both answer "I saw this one action more
than once." Optimistic concurrency answers the opposite question: "two *distinct* actions targeted the
same row, which one is stale?" Same neighborhood, different problem. Idempotency collapses duplicates into
one effect; concurrency control keeps two genuine edits from silently clobbering each other.

## The MMCA answer: a database token, handed out as an ETag, demanded back as a precondition

The mechanism is a concurrency token that the database manages, the read model exposes, the client states
back in the `If-Match` header, and the persistence layer plants as EF's *original* value so a stale update
fails inside the UPDATE statement itself. There is exactly one transport for it, and on a guarded action
no way past it: a conditional write that states no precondition never reaches the action.

It rests on four members.

`AuditableBaseEntity<TId>` carries a `byte[] RowVersion` property with a private setter, so every
aggregate root and every child entity inherits it and no domain code ever sets it. On SQL Server it maps
to a server-generated `rowversion` that auto-increments on every write; the value is populated by EF, and
the aggregate's behavior never sees it. Concurrency stays a persistence concern, not a domain one.

`IConcurrencyAware` is the read contract, a single non-nullable `byte[] RowVersion { get; init; }`. Read
DTOs implement it so the API can render the current token as the response `ETag`. Update requests do not
implement it: the precondition travels in the header alone, and the token is the header's whole content,
so it is never optional.

`IWriteRepository.SetOriginalRowVersion` is the persistence extension point. `MutateEntityHandlerBase`
calls it right after loading the entity and before applying the request, with the token the concrete
handler reports through its `RowVersion(command)` override. The EF implementation writes that token to
`Entry(entity).Property(nameof(RowVersion)).OriginalValue`, and it rejects null: there is no value that
means skip the check. A second overload takes any tracked `IRowVersioned` child, because the
aggregate-typed one can only reach the root.

`IWriteRepository.TouchConcurrencyToken` closes the hole that stamping alone leaves. Setting the original
value does not make the entry dirty, so an applier that changed only child rows would leave the root
`Unchanged`, EF would emit no root UPDATE, and there would be nothing for the database to compare the
token against. Under a conditional write the handler base marks the root as modified, so the save emits
a root UPDATE carrying the caller's token. The one exit before that point is the idempotent no-op: a
mutation that calls `MutationContext.SkipSave` finishes successfully with nothing written, so no UPDATE
runs and no precondition is evaluated on that path.

```csharp
// The read DTO exposes the token; the API renders it as the response ETag.
public record class SessionDTO : IBaseDTO<SessionIdentifierType>, IConcurrencyAware
{
    public byte[] RowVersion { get; init; } = [];   // the version the client last read
}

// The update request carries no token: the precondition travels in If-Match.
public record class SessionUpdateRequest : ISessionFieldsRequest
{
    public required string Title { get; init; }
}

// SessionsController.UpdateAsync reads the decoded header token itself and puts it on the command
// (most guarded actions hand this step to ApiControllerBase.HandleConditionalCommandAsync).
var rowVersion = SupportsIfMatchAttribute.RequiredToken(HttpContext);
var result = await UpdateHandler.HandleAsync(
    new UpdateSessionCommand(id, request, rowVersion), cancellationToken);

// The handler reports the token; the shared base does the stamping.
protected override byte[]? RowVersion(UpdateSessionCommand command) => command.RowVersion;
// MutateEntityHandlerBase: SetOriginalRowVersion(entity, rowVersion), then
// TouchConcurrencyToken(entity) so a conditional save emits a root UPDATE.
// A stale token matches no row -> DbUpdateConcurrencyException -> 412 Precondition Failed.
```

That is the client contract: the read hands you an entity tag, and the edit is refused unless you state
that tag back.

## The detail that actually makes it a conflict

The interesting part is not "store a version number." It is *where* the comparison happens. A hand-rolled
"read the current token, compare it to the client's, then save if they match" reintroduces the exact race
it is meant to close: another writer can slip in between the compare and the save.

`SetOriginalRowVersion` sidesteps that entirely. Once the client's token is EF's original value for the
row, EF includes it in the UPDATE's `WHERE` clause. The comparison runs *in the database*, atomically,
as part of the write. If the row's current token no longer matches (someone else wrote since the client
read), the UPDATE affects zero rows and EF raises `DbUpdateConcurrencyException`. There is no window. The
check and the write are the same statement.

`ConfigureConcurrencyTokens` wires this for every non-owned `IAuditableEntity` in a relational context's
model, uniformly, and the engine decides how. Each data source engine declares a `RowVersionStrategy` in
its capabilities. SQL Server declares `StoreGenerated`, so the property is configured with `IsRowVersion`
(server-generated). PostgreSQL and SQLite declare `ClientStamped`: the property falls back to
`IsConcurrencyToken` over the same `byte[]`, and `AuditSaveChangesInterceptor` writes a fresh value on
every insert and every update, so the next stale writer's `WHERE` clause misses. The set-based
`ExecuteUpdateAsync` path never reaches that interceptor, so `EFRepository` adds the fresh value to the
set-based update itself unless the caller already sets the column. Cosmos declares `None`,
and its context never calls `ConfigureConcurrencyTokens`. One configuration, every auditable table on a
relational engine, no per-entity boilerplate.

## From exception to a status at the edge

`DbUpdateConcurrencyException` is a `DbUpdateException`, and the framework already has one handler for
that whole family. `DbUpdateExceptionHandler` translates any `DbUpdateException` into an RFC 9457
`409 Conflict` ProblemDetails, logs the full exception, and returns a deliberately generic detail message
("A data conflict occurred. Please retry or contact support.") so the database schema never leaks to the
client. This is the same edge that returns 409 for unique-constraint and foreign-key violations, so on an
unguarded endpoint a concurrency conflict inherits its translation, logging, and schema-safe message with
no new middleware. On a guarded action the concurrency conflict never reaches that handler: the filter
catches the `DbUpdateConcurrencyException` itself and answers `412` with its own problem details (title
"Precondition failed", stable error code `Concurrency.PreconditionFailed`). A unique or foreign-key
`DbUpdateException` thrown on the same action is not caught there and still reaches the client as the
generic 409. Either way the caller gets a status it can act on: reload, show the fresh values, let the
human decide.

Both of those places count what they answer. The filter and `DbUpdateExceptionHandler` each record the
conflict through `ConcurrencyConflictMetrics`, a `persistence.concurrency.conflict` counter on the
`MMCA.Common.Persistence` meter tagged with the conflicting entity type, and a given exception reaches
exactly one of them, so each conflict is counted once. Only the concurrency kind is counted: a unique or
foreign-key failure is a different problem and would hide the contention signal. No alert ships on it; a
sustained rate on one entity type points at contended rows, which is a design question.

## The transport: a weak ETag out, a required If-Match back

The same `RowVersion`, the same `SetOriginalRowVersion` extension point, the same comparison inside the
UPDATE. The header is where the token lives on the wire, which means anything that speaks HTTP can
participate: a generic REST tool, a mobile stack, curl.

The read emits it. `EntityControllerBase` calls `SetConcurrencyETag` on the DTO it is about to return.
That emitter is a protected member of `ApiControllerBase`, so any controller that serves a row writes the
same header the same way: a weak `ETag` (`W/"<base64 of the token>"`). Weak is the honest strength: the tag
identifies the row's version, not a byte-exact representation, and the same row serializes differently
under a `fields=` projection (the emitter reads the token out of the shaped dictionary in that case). A
DTO with no `RowVersion` property, or an empty token, gets no header at all. A conditional write that
answers with the updated row emits its refreshed tag through the same member, so the client can state it
on the next write without a second read.

The write consumes it. `[SupportsIfMatch]` is a sealed attribute that implements `IAsyncActionFilter`
directly, so unlike the DI-resolved `[Idempotent]` filter it needs no host registration. It is also an
action and controller model convention: it goes on an action or on a whole controller, and it documents
its own two answers, a ProblemDetails `412` and `428`, in the action's response metadata. A fitness rule,
`ConditionalActionsDoNotRedeclarePreconditionResponses`, run over each consumer's module controllers, fails
the build on a guarded action there that declares either status by hand (the framework's own
`CrudEntityControllerBase.UpdateAsync` declares both itself and sits outside the rule's reach). Before the action runs the filter decodes `If-Match` and places the token in
`HttpContext.Items` under `TokenItemKey`, where the action reads it back with
`SupportsIfMatchAttribute.RequiredToken`. Most actions never make that call themselves: `ApiControllerBase`
carries two conditional-write helpers that read the token, build the command from it and dispatch it,
`HandleConditionalCommandAsync` answering `204 No Content` and `HandleConditionalCommandWithResponseAsync`
answering `200 OK` with the value and its fresh `ETag`. No bound argument is written to, so no
request model has to loosen its immutability to receive a token. Three decisions matter: a request that
states **no precondition** is refused with `428 Precondition Required` and the action never runs (a blank
header and `*` both count, because the wildcard names no particular version), a **malformed** tag is a
`400` short-circuit because the server cannot tell what the caller meant, and only a decodable tag lets
the action run.

Then the status changes. After the action, `RewriteConflictToPreconditionFailed` turns two conflict
outcomes into `412 Precondition Failed`: a thrown `DbUpdateConcurrencyException` gets a fresh 412 problem
response, and a 409 result the action itself returned keeps its problem-details body and has only its
status relabeled. It does so unconditionally, because every request that reached the action stated a
precondition. RFC 9110 reserves 412 for a precondition the client stated in a conditional request
header, which is exactly what `If-Match` is; 409 stays the answer on the unconditional endpoints, for a
conflict the client never conditioned on.

```http
PUT /orders/42/pay
(no If-Match header)
428 Precondition Required

GET /orders/42
200 OK
ETag: W/"AAAAAAAAB9E="

(another admin updates order 42 first, so its token moves on)

PUT /orders/42/pay
If-Match: W/"AAAAAAAAB9E="
412 Precondition Failed
```

The generic `UpdateAsync` on `CrudEntityControllerBase` carries the attribute, so every CRUD `PUT`
inherits the precondition without anyone remembering it. Beyond that it is applied by hand, on 48 actions
across 27 controllers in the three consumer apps today: 27 across twelve controllers in Store (in Sales,
two in `OrdersController`, one in `GuestOrdersController`, three in `OrderFulfillmentController` and three
in `InventoryItemsController`; in Catalog, four each in
`ProductAttributesController` and `ProductVariantsController`, two each in `CategoriesController` and
`ReviewModerationController`, and one each in `ProductsController`, `ProductImagesController` and
`ReviewsController`; in Identity, three in `CustomersController`) and 18 across fourteen in ADC (three in
Engagement's `SessionQuestionsController`, two in its `LivePollsController`, two in Conference's
`EventLifecycleController`, and one each in eleven more Conference controllers), and three in Helpdesk's
`TicketsController`. All but three of those 48 run through the `ApiControllerBase` helpers; Store's
`GuestOrdersController.CancelAsync` and the ADC `EventsController` and `SessionsController` updates read
the token with `RequiredToken` themselves, as the generic `UpdateAsync` does. Nothing here decides
conditional GET. The tag exists to be stated back on the next write, and there is no `If-None-Match`
handling and no 304 path.

## The invariant: one source for the precondition

A convention that lives only in a code-review checklist rots. So the one-transport rule is enforced
mechanically. `ArchitectureRules.UpdateRequestsAreNotConcurrencyAware` scans each module's Shared,
Application and API assemblies for every class or struct whose simple name ends in `UpdateRequest` and
flags any that *does* implement `IConcurrencyAware`, because a token in the body would give the same check
a second, competing source. `ConcurrencyConventionTestsBase` exposes it as a single `[Fact]`,
`UpdateRequests_ShouldNotImplement_IConcurrencyAware`, and all three consumers subclass it: ADC, Store
and Helpdesk each supply their own `IArchitectureMap`. The rule only has something to check where a
mapped module layer declares an `*UpdateRequest` type. ADC's Conference Application layer declares nine,
and Helpdesk's one, `TicketUpdateRequest`, lives in the Tickets Shared assembly its map registers, so
both of those runs exercise it. Store declares none, so its run passes vacuously. MMCA.Common's own
inherited run is vacuous too, because the framework's map declares no module layers; the same test class
carries fixture facts that register a body-token request under each scanned module layer and assert that
the rule bites. This is invariant-over-discipline (ADR-015), and it is the type-level half of the
rule, narrow by construction: it matches the name suffix plus the interface, so a request named
otherwise, or one carrying a plain token property without implementing `IConcurrencyAware`, passes it.
The 428 is the caller-level half, and that half holds on every guarded action: a client cannot skip the
precondition. Which actions are guarded is a separate question the framework leaves to each consumer:
the attribute is opt-in per action, and an unguarded write is still last-write-wins. ADC answers it for
its Conference API with its own test, `ConditionalWriteConventionTests`, which fails any PUT that lacks
`[SupportsIfMatch]` unless an allow-list names it with a reason, and fails an allow-list entry that no
longer names an unconditional PUT.

Both apps have adopted the pattern end to end. In ADC, `UpdateSessionHandler` overrides `RowVersion` to
report the token that arrived on `UpdateSessionCommand`, `SessionDTO` implements `IConcurrencyAware`, and
`SessionUpdateRequest` implements only its field contract. In Store, the same shape runs across all three
modules: Catalog and Identity edits are appliers over the shared handler base (changing a customer's
email, changing a product's brand), and the Sales order transitions (`PayOrderHandler`,
`DeliverOrderHandler`, `CancelOrderHandler`, `GuestCancelOrderHandler`, `ShipOrderHandler`,
`UpdateShipmentHandler`) each report the command's token the same way. Three of them also compare the
token by hand (`OrderConcurrency.EnsureCurrent`) before they call the payment provider: `PayOrderHandler`
directly, and the two cancel handlers through the cancellation sequence they share,
`OrderCancellation.CancelAsync`. The framework's check runs at the save, after the mutation, and a
provider call cannot be taken back. That
compare is an early refusal, not the guard: the `WHERE`-clause check still runs on the save. A stale
token caught early is an `Error.Conflict` with code `Order.Concurrency.Stale`, which the filter relabels
to 412, so the `/orders/42/pay` exchange above answers 412 under that code rather than
`Concurrency.PreconditionFailed`. The guest cancel route, `GuestOrdersController.CancelAsync`, dispatches
a `GuestCancelOrderCommand` to `GuestCancelOrderHandler`, which finds the order by its access token and
then runs that same shared cancellation, but the route answers every handler failure as a 404, so there an
early stale refusal is a 404; only a thrown `DbUpdateConcurrencyException` still becomes a 412 through the
filter. Both apps run
one database per service (ADR-006), and every table mapped
from an auditable entity carries the `RowVersion` column from the migration that creates it: Store's
Catalog `InitialCreate` adds it to the aggregate tables (its inbox and outbox tables carry none), and the
later `AddProductReviews` migration adds it with the review tables.

## Trade-offs, honestly

- **On a guarded action the precondition is mandatory, and that is a real constraint.** A caller that
  has not read the resource cannot write it. There is no null token, no wildcard escape, no legacy-client
  path: a write with no `If-Match` is a 428 and stops there. Scripts and generic REST tools have to do a
  GET first, and a client that drops the header sees an immediate error instead of a silent overwrite.
  That is the trade the framework makes, deliberately.
- **Opt-in per action.** `[SupportsIfMatch]` has to be applied, and no framework fitness rule requires it,
  so a conditional write exists exactly where someone annotated one. The handler base's `RowVersion`
  override defaults to no token, and with no token it skips the stamp, so an endpoint nobody guarded is
  last-write-wins with no error. The framework's fitness rule covers what an update request must not
  carry, not which actions are guarded; a consumer that wants a conditional default writes that check
  itself, as ADC does for its Conference PUTs.
- **The 409 is coarse, and only the guarded concurrency path escapes it.** Every `DbUpdateException`
  that reaches the global handler maps to one 409 with a generic message, so on an unguarded endpoint a
  client cannot tell a concurrency conflict from a unique-constraint or foreign-key violation. That is
  deliberate (no schema leak), but it means retry logic treats the three the same. On a guarded action the
  concurrency conflict is a 412 with its own error code, and a thrown unique or foreign-key violation
  stays a 409. The relabel of a returned 409 keys on the conflict *outcome*, not its cause, so an action
  whose own `Error.Conflict` result means a duplicate key reports it as a 412, error codes intact, under a
  status naming a precondition the client did not actually violate.
- **It does not merge.** Optimistic concurrency detects the collision and refuses the stale write. It does
  not reconcile the two edits for you. What to do on a 412 (reload and retry, or surface a diff to the
  human) is the caller's decision, not the framework's.
- **Cross-engine asymmetry.** SQL Server gets a server-generated `rowversion`; PostgreSQL and SQLite get
  an application-managed `IsConcurrencyToken` over the same `byte[]`, re-stamped by the audit interceptor
  on every insert and update and by `EFRepository` on a set-based `ExecuteUpdateAsync`. Cosmos gets no framework concurrency token at all: its engine declares
  `RowVersionStrategy.None` and its context skips `ConfigureConcurrencyTokens`, so `[SupportsIfMatch]`
  over a Cosmos-mapped entity stamps an original value on a property EF does not compare.
- **A child-level precondition costs a second field or the root's guard.** `If-Match` names exactly one
  version, so a write that conditions on a child row decides which version that slot carries. Store keeps
  it for the aggregate root and states the child's precondition in the body: its
  `ProductVariantChangePriceRequest` carries a required `VariantRowVersion` (and no product token at all),
  which the child-typed `SetOriginalRowVersion` overload stamps on the tracked variant. A conflicting edit
  to the *same* variant then fails the precondition even when the product row was untouched. Two
  preconditions on one write is the price of conditioning both rows. ADC's room and category-item PUTs give
  the slot to the child instead: the handler stamps the header's token on the tracked room or category
  item through the same overload and reports no root token, so the child's UPDATE is guarded and the
  aggregate root is not conditioned by that write at all.
- **A write that conditions the root also touches it.** When the handler reports a root token,
  `TouchConcurrencyToken` marks an otherwise unchanged aggregate root modified so the precondition is
  actually evaluated, which means the write emits a root UPDATE and advances the root's token, even when
  only a child row changed. (An idempotent no-op that calls `SkipSave` writes nothing, so it neither
  touches the root nor evaluates the token, and a child-token write such as ADC's room PUT reports no
  root token, so it leaves the root alone.) Correctness over a spared statement: the cost is that every
  other editor holding that aggregate's tag now has a stale one.
- **Adoption is a schema step per database.** Every auditable table needs the `RowVersion` column for the
  token to exist there, so a new database, or a table added later, has no version to condition on until
  its migration carries the column.

None of these are reasons to keep last-write-wins. They are the reasons to state the precondition
explicitly and to decide, per endpoint, what a conflict means to your user.

## Apply this even without MMCA

The pattern ports to any load-modify-save stack:

1. Put a **database-managed concurrency token** on your rows (SQL Server `rowversion`, a Postgres `xmin`,
   or an application-managed version column). Do not hand-maintain it in domain code.
2. **Hand it out on the read, demand it back on the write.** Expose the token as a weak `ETag` on the
   read and require the client to state it in `If-Match` on the update. Pick one transport and keep it:
   a second copy in the payload gives the same check a competing source, and nothing at runtime tells you
   which one was honored.
3. **Do the comparison in the write, not before it.** Set the client's token as the row's *expected*
   value so it lands in the UPDATE's `WHERE` clause. A read-then-compare-then-save reopens the race. Make
   sure the write actually happens: if only child rows changed, the parent row needs touching or the
   comparison never runs.
4. **Answer with a status the caller can act on:** `428 Precondition Required` when no precondition was
   stated, `400 Bad Request` when it cannot be decoded, `412 Precondition Failed` when it is stale. Then
   let the caller decide how to recover.
5. **Make the rule a build failure, not a review comment.** A naming-convention fitness test (here: no
   `*UpdateRequest` type carries the token) keeps a new mutable endpoint from growing a second source of
   the same precondition.

The takeaway: **a lost update is the write you never see fail. Give the row a database-managed token, hand
it out as an `ETag`, require it back as an `If-Match` precondition, and compare it inside the UPDATE, so a
stale save is a `412` the caller can handle and a save that states no precondition is a `428`, instead of
an overwrite nobody notices.**

---

**What we covered:** why a load-modify-save handler silently loses the first of two concurrent edits, how
MMCA.Common gives every auditable entity on a relational engine a `RowVersion` token whose mapping each
engine declares, renders it on the read as a weak `ETag` through `IConcurrencyAware`, requires it back in
`If-Match` on a guarded action so a write with no precondition is a `428 Precondition Required`, plants it
as EF's original value via `SetOriginalRowVersion` (and touches the root so the comparison always runs) to
detect the conflict atomically inside the UPDATE, answers that conflict with `412 Precondition Failed` at
the edge, and backs the header-only rule with a naming-convention fitness function over `*UpdateRequest`
types.

**Next in the series:** self-ordering modules, discovered and Kahn-sorted so a dependency is always
registered before the modules that need it.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read ADR-035 for the decision record, or
`dotnet add package MMCA.Common.API` and try it.*
- ⭐ Repo: https://github.com/ivanball/MMCA.Common
- 📚 Full series index: https://ivanball.github.io/writing.html
- 📄 ADR-035 (optimistic concurrency) in the docs site.

*Tags: .NET, C Sharp, Software Architecture, Entity Framework, Concurrency*

*Notes: 2026-12-11 refresh, re-verified 2026-12-11 against MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:14`).
Changed this run: (1) the guest cancel route dispatches `GuestCancelOrderCommand` to its own
`GuestCancelOrderHandler` (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/GuestOrdersController.cs:191-193`,
`[SupportsIfMatch]` `:174`, every failure mapped to 404 at `:195-197`), and both cancel handlers run the shared
`OrderCancellation.CancelAsync`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Cancel/OrderCancellation.cs:44`,
shared-sequence doc `:9-15`, `EnsureCurrent` call `:56`; callers `CancelOrderHandler.cs:48` and
`GuestOrders/GuestCancelOrderHandler.cs:65`), while `PayOrderHandler.cs:60` still calls `EnsureCurrent` itself;
(2) `GuestCancelOrderHandler` joins the token-reporting list (`RowVersion` override `GuestCancelOrderHandler.cs:35`;
`CancelOrderHandler.cs:38`, `PayOrderHandler.cs:44`); (3) explicit `[SupportsIfMatch]` adoption is 48 actions across
27 controllers (Store 27/12 with `InventoryItemsController.cs` at `:137`, `:163`, `:189`; ADC 18/14 adding
`Controllers/Events/RoomsController.cs` and `Controllers/Categories/CategoryItemsController.cs`; Helpdesk 3/1;
Grep count `^\s*\[SupportsIfMatch\]\s*$` over `*.cs` in each repo's `Source`), 45 of them through the
`ApiControllerBase` helpers (Store 26 of 27, ADC 16 of 18 with `SessionQuestionsController.cs:222-228` serving three
actions through `ModerateAsync`, Helpdesk 3 of 3), and the three direct `RequiredToken` callers are Store
`GuestOrdersController.cs:192`, ADC `Conference.API/Controllers/Events/EventsController.cs:187` and
`Sessions/SessionsController.cs:291`; (4) `UpdateRequestsAreNotConcurrencyAware` scans module Shared, Application
and API layers and matches classes and structs, so Helpdesk's run is no longer vacuous (anchors in the catalog
below); (5) ADC's `ConditionalWriteConventionTests` makes a conditional Conference PUT the default
(`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.API.Tests/Conventions/ConditionalWriteConventionTests.cs:50`,
allow-list `:26-34`, stale-entry fact `:63`; ADR-035 revision 2026-12-01 `:477-485`); (6) the child-precondition
trade-off now records ADC's child-token PUTs (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/UpdateRoom/UpdateRoomHandler.cs:36-41`,
no-root-token remark `:25-30`; `Categories/UseCases/UpdateCategoryItem/UpdateCategoryItemHandler.cs:46`; ADR-035
revision 2026-12-01 `:461-471`); (7) the root-touch trade-off is scoped to writes that report a root token
(`MutateEntityHandlerBase.cs:305-310`, touch `:327-328`; `EFRepository.cs:81-89` touches only an `Unchanged` root);
(8) `ConditionalActionsDoNotRedeclarePreconditionResponses` is scoped to consumer module controllers
(`ArchitectureRules.Controllers.cs:141`, `DeclaredOnly` `:146`, `ModuleApiConcreteClasses` `:159`, fed at
`Bases/Api/ControllerConventionTestsBase.cs:40`; the framework's `CrudEntityControllerBase.cs:91` declares 412 and
428 at `:96-97`); (9) `ConfigureConcurrencyTokens` moved with the partial split of `ApplicationDbContext`, and
`TouchConcurrencyToken` is a required interface member (catalog below). The title and the HTTP block are unchanged.
Earlier entries: the 2026-11-25 refresh at v1.319.0 (the `ApiControllerBase.SetConcurrencyETag` emitter, the two
conditional-write helpers, `[SupportsIfMatch]` as a model convention, the no-redeclare fitness rule, the
intervening write in the HTTP block, the direct-read code comment); the 2026-10-29 refresh (adoption 45/25 with
Helpdesk counted, the guest-cancel 404, vacuous Store and Helpdesk fitness runs, the set-based re-stamp, the
conflict metric); the 2026-10-08 refresh at v1.233.0 (three fitness-rule consumers, the `SkipSave` exit, Store's
pre-provider compare); the 2026-10-02 refresh at v1.221.0 (guarded-action conflict path, Cosmos, per-engine
`RowVersionStrategy`, opt-in trade-off, the narrowed invariant).
Anchors marked (carried) were not re-read in this run and were not flagged as moved by the same-day audit.
Prior run detail, kept for its anchors (ApiControllerBase and SupportsIfMatchAttribute, carried): (a) the ETag emitter is the protected `ApiControllerBase.SetConcurrencyETag`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/ApiControllerBase.cs:125`, `ReadRowVersion`
`:239`, shaped dictionary `:241-245`), called on the read from `EntityControllerBase.cs:383`, and a
successful conditional write that answers with the value emits the refreshed tag too
(`CrudEntityControllerBase.cs:120`, re-read; `ApiControllerBase.cs:229`); (b) the conditional-write helpers:
`HandleConditionalCommandAsync` (`ApiControllerBase.cs:153`, `RequiredToken` `:163`, 204 `:212`)
and `HandleConditionalCommandWithResponseAsync` (`:184`, `RequiredToken` `:193`, 200 plus `ETag`
`:229-230`), with Helpdesk's three calls at `TicketsController.cs:133`, `:156`, `:220`;
(c) `[SupportsIfMatch]` is also an action and controller model convention (`SupportsIfMatchAttribute.cs:58`,
`AttributeUsage(Method | Class)` `:57`) that appends the ProblemDetails 412 and 428 response types itself
(`Apply(ActionModel)` `:96-110`, `Apply(ControllerModel)` `:117-125`, remark `:50-55`), and
`ArchitectureRules.ConditionalActionsDoNotRedeclarePreconditionResponses`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Api/ArchitectureRules.Controllers.cs:141`,
message `:153-155`, run by `Bases/Api/ControllerConventionTestsBase.cs:40`) forbids declaring either by
hand within consumer module controllers (ADR-035 status `:13`, revision 2026-11-12); (d) the code-block
comment names `SessionsController.UpdateAsync` as the direct-read case
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionsController.cs:283-295`,
re-read).
Evidence catalog. `IConcurrencyAware` at `Source/Core/MMCA.Common.Shared/DTOs/IConcurrencyAware.cs:15`
declares a non-nullable `byte[] RowVersion { get; init; }` at `:19`; the remarks at `:10-13` state that the
token is never optional and that "Update requests carry no token: the precondition travels in the header
alone" (carried). `RowVersion` private-setter property on the audit base at
`Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs:55` (re-read; the base implements
`IRowVersioned` at `:13`, carried). `IWriteRepository` lives at
`Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs` (re-read): the
root overload `void SetOriginalRowVersion(TEntity entity, byte[] rowVersion)` at `:412`, the child overload
`SetOriginalRowVersion(Domain.Interfaces.IRowVersioned childEntity, byte[] rowVersion)` at `:423`, and
`TouchConcurrencyToken(TEntity entity)` at `:446`, a required member with no default body (doc `:441-443`:
every implementer provides it; SEC-Common-77). EF implementations at
`Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFRepository.cs` (re-read): root `:50-58`
(`OriginalValue` write `:55-57`), child `:61-69`, `TouchConcurrencyToken` `:72` (touches only an `Unchanged`
root, `:81-89`); both overloads reject a null token with `ArgumentNullException.ThrowIfNull(rowVersion)`
(`:53`, `:64`); set-based re-stamp at `:101` (call `:130`, `StampRowVersion` `:141-148`) (carried). The shared
write pipeline `Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs` declares
`protected virtual byte[]? RowVersion(TCommand command) => null` at `:91` (carried), stamps only when the
override reports a non-empty token (`:306`, `SetOriginalRowVersion` `:308`, `conditionalWrite` `:305-310`),
returns early on the idempotent no-op when `context.SaveSkipped` (`:318-319`), and otherwise calls
`TouchConcurrencyToken` at `:328` (inside `if (conditionalWrite)` at `:327`) (re-read). Per-engine mapping:
`ConfigureConcurrencyTokens` at
`Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs:142`
(non-owned `IAuditableEntity` filter `:148`, `IsRowVersion` `:155`, `IsConcurrencyToken` `:159`), called at
`ApplicationDbContext.Model.cs:167` inside `OnModelCreating` at `:158` (re-read). `RowVersionStrategy` (`None`, `StoreGenerated`, `ClientStamped`)
at `.../Persistence/DataSources/Engines/RowVersionStrategy.cs:8-18`; declarations at
`SQLServerDataSourceEngine.cs:46` (`StoreGenerated`), `PostgreSQLDataSourceEngine.cs:44` and
`SqliteDataSourceEngine.cs:43` (`ClientStamped`), `CosmosDataSourceEngine.cs:46` (`None`) (carried).
`AuditSaveChangesInterceptor.cs` stamps `Guid.NewGuid().ToByteArray()` when `ClientStamped` (capability gate
`:67`, insert stamp `:88`, update stamp `:97`, `StampRowVersion` `:113-119`) (carried).
`CosmosDbContext.OnModelCreating` at `.../DbContexts/CosmosDbContext.cs:119-146` calls neither
`base.OnModelCreating` nor `ConfigureConcurrencyTokens` (comment `:139-143`) (carried).
`DbUpdateExceptionHandler` maps any `DbUpdateException` to `409 Conflict` with a generic detail plus a
full log at `Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs:28-59` (status set
`:41`, concurrency-only conflict count `:36-39`) (carried). `ConcurrencyConflictMetrics` at
`Source/Presentation/MMCA.Common.API/Concurrency/ConcurrencyConflictMetrics.cs:24` (meter `:27`, counter
`:37-40`) (carried), recorded by the filter at `SupportsIfMatchAttribute.cs:186` (re-read).
HTTP transport: `ConcurrencyETag` at `Source/Core/MMCA.Common.Shared/Http/ConcurrencyETag.cs:24` formats
the weak tag `W/"<base64>"` at `:40-45` (`If-Match` header name `:27`, `ETag` `:30`, wildcard `:33`)
(carried); the class sits in the Shared package so the UI can format the header too (the header-only
transport landed in Common v1.173.0, `CHANGELOG.md:4761`, header-only text `:4772`, re-read). The read side: `EntityControllerBase.cs:383`
calls the emitter `ApiControllerBase.SetConcurrencyETag` (`:125`; reads the token through `ReadRowVersion`
`:239`, the shaped dictionary under `fields=` at `:241-245`, otherwise the typed `RowVersion` property at
`:248-249`). The write side is `Source/Presentation/MMCA.Common.API/Concurrency/SupportsIfMatchAttribute.cs`
(re-read): sealed `Attribute, IAsyncActionFilter, IActionModelConvention, IControllerModelConvention` at
`:58` ("Attribute IS the filter", no DI registration, remark `:45-48`), `TokenItemKey`
(`"MMCA.Common.API.Concurrency.IfMatchToken"`) at `:66` with the no-token-in-the-body doc at `:61-64`,
`RequiredToken(HttpContext)` at `:81-89`, the filter entry `:128-142`, no precondition (blank or `*`)
short-circuited to `428 Precondition Required` at `:158-163` (result `:213-222`), a malformed tag to `400`
at `:165-169` (result `:225-234`), the decode into `HttpContext.Items` at `:171`, and
`RewriteConflictToPreconditionFailed` at `:141` and `:179-210` ("every request reaching the action stated a
precondition", `:176`): the exception branch matches only `DbUpdateConcurrencyException` (`:181`) and
answers with `PreconditionFailedResult` (`:237-246`, code `Concurrency.PreconditionFailed`), while a
returned 409 has only its status relabeled (`:192-205`; outcome-keyed remark `:38-43`).
The generic conditional `PUT` is `CrudEntityControllerBase.UpdateAsync`: `[SupportsIfMatch]` at
`Source/Presentation/MMCA.Common.API/Controllers/CrudEntityControllerBase.cs:91`, `RequiredToken` read at
`:104`, refreshed `ETag` at `:120`, with 409/412/428 `ProducesResponseType` at `:95-97` (re-read).
Explicit `[SupportsIfMatch]` adoption (re-read, Grep count over `*.cs`) is 48 actions across 27
controllers: 27 across twelve in `MMCA.Store/Source` (Sales `OrdersController.cs` 2 at `:263`, `:316`;
`GuestOrdersController.cs` 1 at `:174`; `OrderFulfillmentController.cs` 3 at `:55`, `:81`, `:122`;
`InventoryItemsController.cs` 3 at `:137`, `:163`, `:189`; Catalog `ProductAttributesController` 4,
`ProductVariantsController` 4, `CategoriesController` 2, `ReviewModerationController` 2, `ProductsController` 1,
`ProductImagesController` 1, `ReviewsController` 1; Identity `CustomersController` 3) and 18 across fourteen in
`MMCA.ADC/Source` (`Engagement.API/Controllers/SessionQuestionsController.cs` 3, `LivePollsController.cs` 2;
`Conference.API/Controllers/Events/EventLifecycleController.cs` 2; one each in the `Events`, `Rooms`, `Sponsors`,
`Speakers`, `Sessions`, `SessionAssets`, `Questions`, `Partners`, `ConferenceCategories`, `CategoryItems` and
`Activities` Conference controllers), plus 3 in Helpdesk `TicketsController.cs` (`:122`, `:145`, `:208`, carried).
Fitness rule `UpdateRequestsAreNotConcurrencyAware` at
`Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Governance.cs:30` (scope doc
`:24-27`; classes and structs with the `UpdateRequest` suffix `:36-37`; violation message `:41-42`) reads
`UpdateRequestScanAssemblies` (`:76-80`: module layers of kind Shared, Application or Api, filter `:78`)
(re-read); single `[Fact]` base `ConcurrencyConventionTestsBase.UpdateRequests_ShouldNotImplement_IConcurrencyAware`
at `.../Bases/Domain/ConcurrencyConventionTestsBase.cs:14` (carried); three consumers subclass it (ADC and
Store `Domain/ConcurrencyConventionTests.cs:3`, Helpdesk `ArchitectureTests.cs:56`) (carried). ADC's run is
non-vacuous (nine `*UpdateRequest` records under `MMCA.ADC.Conference.Application`, Grep), and so is Helpdesk's:
`TicketUpdateRequest` at
`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Shared/Tickets/TicketUpdateRequest.cs:11` (carried)
sits in the assembly mapped as `Module("Tickets", Layer.Shared, ...)` at `HelpdeskArchitectureMap.cs:25`
(re-read). Store declares no `*UpdateRequest` type in `Source` (Grep, zero), so its run is vacuous. MMCA.Common's
own subclass (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/ConcurrencyConventionTests.cs:16`,
vacuous-run doc `:7-15`) carries fixture facts proving the rule bites in each scanned module layer (`:20-33`) and
skips a framework layer (`:35-41`) (re-read); ADR-035 status `:15` (2026-12-06).
ADC conditional-PUT default: `ConditionalWriteConventionTests.EveryPut_AcceptsTheConcurrencyTokenFromIfMatch_UnlessAllowListed`
(`ConditionalWriteConventionTests.cs:50`, allow-list `:26-34`, `TheAllowList_NamesOnlyExistingUnconditionalPuts`
`:63`) (re-read). ADC child-token PUTs: `UpdateRoomHandler.cs:36-41` stamps the room through the child overload
and reports no root token (remark `:25-30`); `UpdateCategoryItemHandler.cs:46` does the same for the category
item (re-read).
ADC adoption: `UpdateSessionHandler.cs:35` overrides `RowVersion(command) => command.RowVersion`;
`UpdateSessionCommand.cs:16` declares `byte[] RowVersion` on the command (doc `:11-15`: "read from the
request's `If-Match` header ... It is required"); `SessionDTO.cs:15` implements `IConcurrencyAware`;
`SessionUpdateRequest.cs:6` implements only `ISessionFieldsRequest` (carried); `SessionsController.cs:291`
reads the token and `:294` builds `UpdateSessionCommand` (re-read). Store adoption: Sales transitions
override the same template method with `command.RowVersion` (`PayOrderHandler.cs:44`, `CancelOrderHandler.cs:38`,
`GuestCancelOrderHandler.cs:35` re-read; `DeliverOrderHandler.cs:38`, `ShipOrderHandler.cs:32`,
`UpdateShipmentHandler.cs:24` carried); `PayOrderHandler.cs:60` and `OrderCancellation.cs:56` (run by both cancel
handlers) call the pre-provider compare
`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/OrderConcurrency.cs:34`
(`EnsureCurrent`), whose stale result is `Error.Conflict` code `Order.Concurrency.Stale` (`:41-45`) (carried);
Catalog and Identity edits are appliers over the shared base (`CustomerChangeEmailApplier.cs`,
`ProductChangeBrandApplier.cs`); `ProductVariantChangePriceRequest.cs:15` implements nothing and carries a
single `public required byte[] VariantRowVersion { get; init; }` at `:24`, stamped by
`ChangeVariantPriceHandler.cs:48` through the child overload (guarded by `trackedVariant is not null` `:44`),
while the handler reports the header token for the root (`:32`) (re-read `:24`, `:32`, `:48`).
Schema (carried): in
`MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Catalog/Migrations/20260621192800_InitialCreate.cs`
the aggregate tables carry a `rowversion` column (`:34`, `:98`, `:128`, `:158`, `:184`) and
`InboxMessages` (`:48`) and `OutboxMessages` (`:63`) carry none; the review tables get theirs from
`20260906030347_AddProductReviews.cs` (`:52`, `:77`).
The HTTP block is an illustrative exchange over the real `[HttpPut("{id}/pay")]` (`OrdersController.cs:262`)
+ `[SupportsIfMatch]` (`:263`) action, whose body is `HandleConditionalCommandAsync` (`:272`);
`OrdersController` emits the ETag on its read at `:186` (re-read).
Rubric §8 = "Data Architecture" (`Website/docs-src/governance/ArchitectureEvaluationCriteria.md:276`)
(carried); Group G07 persistence covers both `SetOriginalRowVersion` overloads under its `IWriteRepository`
section (`Website/docs-src/onboarding/group-07-persistence-ef-core.md`). Design in
`Website/docs-src/adr/035-optimistic-concurrency.md` (re-read): Accepted 2026-07-02 and revised ten times
in its status, `:3-16` (2026-11-12 at `:13`, 2026-11-23 at `:14`, 2026-12-06 at `:15`, 2026-12-08 at `:16`);
trade-offs from `:233`; revision sections 2026-09-07 `:289`, 2026-10-01 `:316`, 2026-10-06 `:332`, 2026-10-07
`:352`, 2026-10-21 `:378`, 2026-10-26 `:397`, 2026-11-23 `:428`, 2026-12-01 `:456` (not listed in the status),
2026-12-06 `:487`, 2026-12-08 `:534`. The C# code block is illustrative of the documented shape (composed from the
real `SessionDTO`, `SessionUpdateRequest`, `UpdateSessionCommand`, `UpdateSessionHandler` and
`SessionsController`); neither block is a verbatim copy of one file.*
