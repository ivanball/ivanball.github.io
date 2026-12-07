# ADR-083: One CRUD Lifecycle Event per Entity with a State Discriminator

## Status
Accepted (2026-08-14). Revised 2026-08-23: the adopter counts were refreshed (ADC Conference's
`ActivityChanged` joined the base-derived set) and three source citations were re-anchored.
Revised 2026-08-31: the lifecycle-event totals were recounted from source (32 across the three
apps, of which 8 are in Store), the selective-handler example was re-anchored to
`SpeakerDeletedHandler` (the previously cited `SessionCreatedHandler` and its test exist nowhere in
MMCA.ADC), and the Sales consumer's filter citation was re-anchored.
Revised 2026-09-11: Store's `ProductReviewChanged` was added to both adopter counts (33 lifecycle
events across the three apps, 9 of them in Store; 15 records derive the base), the wire
discriminator's type was corrected to Catalog's own `ProductChangeState`, the Sales consumer was
re-anchored to `ProductVariantChangedHandler` (which handles `Added` and `Updated`), and the
`Session`, `OrderPaid` and contract-test citations were re-anchored.
Revised 2026-09-19: both counts were recounted from source and raised. ADC Conference's
`PartnerChanged` and `SessionAssetChanged` were missing from the base-derived set, so 17 records now
derive `EntityChangedEvent<TId>` across the four repos (19 including the `MMCA.ECommerce` sample), and
the shape sweep finds 35 lifecycle events across the three apps (25 in ADC, of which 18 are in
Conference; 9 in Store; 1 in Helpdesk).
Revised 2026-10-06: `Session` now raises `SessionChanged` from four sites (a second `Updated` from
`UnassignRoom`), and the stale source citations were re-anchored.
Revised 2026-10-21: the list of integration-event fitness rules now names the `[EventName]`,
`*.IntegrationEvents` namespace, upcaster and payload-purity rules, records the domain-free purity
rule as a partial enforcer of the Shared-typed wire discriminator, and the contract snapshot
builder citation was re-anchored after the `[EventName]` rule landed above it.
Updated 2026-10-28: the MMCA.ECommerce sample is retired, so its two adopters leave the count (17
records derive the base, all in the four repos).
Revised 2026-11-23: `ProductVariantChanged`'s doc no longer names the four events it replaced, so
the Decision now quotes what it says, `OrderPaid` is recorded as also carrying the frozen savings,
and the stale source anchors were refreshed.
Revised 2026-12-06: the shape sweep was recounted (32 lifecycle events, 22 in ADC; 15 re-declare
the shape), the two Trade-offs examples that no longer exist were dropped, three more event and
internal-command fitness rules were listed, and the stale anchors were refreshed.

## Context
ADR-003 decides how a domain event **moves**: captured into the outbox inside `SaveChangesAsync`,
dispatched in-process after commit, or published to the broker when it is an integration event.
ADR-010 decides how a cross-boundary event contract **evolves**. Neither decides what an event *is*,
and that question lands on every new aggregate on its first day: does creating, editing and
soft-deleting a `Session` raise `SessionCreated`, `SessionChanged` and `SessionDeleted`, or one event
that says which of the three happened?

The `{Entity}Created` / `{Entity}Changed` / `{Entity}Deleted` triple is the default answer in most DDD
samples, and it scales badly in a modular monolith: three record types, three Scrutor-scanned handler
registrations and three serialized outbox payload shapes per entity, so a module with eight aggregates
carries twenty-four event types before a single business rule is expressed. It also splits the
subscriber's view. A handler that wants "something happened to this session" implements three
interfaces and has to keep three implementations in agreement, and adding a fourth transition later
means touching all of them.

## Decision
Every **generic CRUD lifecycle** transition of an entity raises **one event type for that entity**,
carrying a `DomainEntityState` discriminator; handlers filter on `State`.

- **One base record, two members.** `EntityChangedEvent<TIdentifierType>(DomainEntityState State,
  TIdentifierType EntityId) : BaseDomainEvent`, constrained `where TIdentifierType : notnull`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/DomainEvents/EntityChangedEvent.cs:24-27`). Its own XML
  doc states the intent: consolidate the `{Entity}Created` / `{Entity}Changed` / `{Entity}Deleted`
  pattern "into a single event type per entity" (`:6-8`). Deriving from `BaseDomainEvent` means every
  lifecycle event inherits the `MessageId` + `DateOccurred` envelope with no extra members
  (`.../DomainEvents/BaseDomainEvent.cs:28,35`).
- **The discriminator is a four-member enum, three of which are ever raised.** `DomainEntityState` is
  `Unchanged = 0`, `Added = 1`, `Updated = 2`, `Deleted = 3`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Enums/DomainEntityState.cs:7-13`). No production call
  site in any repo raises `Unchanged`: it is the zero default, and it appears only as a negative
  `[InlineData]` case in a handler test, whose helper has to hand-build the event because no
  transition on the aggregate produces one
  (`MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.Application.Tests/Points/DomainEventHandlers/SessionQuestionSubmittedPointsHandlerTests.cs:69,193-210`).
- **`Added` from the factory, `Updated` from mutators, `Deleted` from `Delete()`.** The base's usage
  note fixes the mapping (`EntityChangedEvent.cs:10-13`), and `Session` is the canonical shape: one
  event type, four raise sites, in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/Session.cs:243` (Added, from
  the static factory), `:305` (Updated, from `Update`), `:324` (Updated, from `UnassignRoom`) and `:345`
  (Deleted, inside the `Delete` override once the base soft delete and the child cascade succeed), all
  constructing the same `SessionChanged` (`.../Sessions/DomainEvents/SessionChanged.cs:13-18`).
- **Handlers filter on `State`, or deliberately do not.** The points award for asking a question
  subscribes to `SessionQuestionChanged` and returns immediately unless the state is `Added`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Points/DomainEventHandlers/SessionQuestionSubmittedPointsHandler.cs:65-69`).
  A handler that genuinely wants every transition writes no filter and logs the discriminator instead:
  `TicketChangedAuditHandler` passes `domainEvent.State` straight into its `LoggerMessage` template
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/Tickets/DomainEventHandlers/TicketChangedAuditHandler.cs:23,28-29`).
- **Business state-machine transitions keep their own event types.** The base's doc scopes it to
  generic CRUD and directs events such as `OrderPaid` and `ShoppingCartCheckedOut` to inherit
  `BaseDomainEvent` directly (`EntityChangedEvent.cs:16-19`), which is what they do: `OrderPaid` carries
  a customer, a frozen total and savings, and an order-line snapshot
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/DomainEvents/OrderPaid.cs:22-28`),
  and `ShoppingCartCheckedOut` names the checkout transition rather than an update
  (`.../Sales.Domain/ShoppingCarts/DomainEvents/ShoppingCartCheckedOut.cs:6-8`, raised at
  `.../ShoppingCarts/ShoppingCart.cs:120`). The test is payload plus intent: a transition with a name a
  business person uses and fields no other transition carries gets its own type.
- **The discriminator rides the wire, and it is frozen there.** Store's cross-module Catalog contract
  puts the discriminator first on a `BaseIntegrationEvent`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/IntegrationEvents/ProductVariantChanged.cs:34-35`)
  and its doc states that one event covers every variant lifecycle change (add; SKU, price or
  discount update; removal), told apart by `State` (`:9-10`). On the wire the discriminator
  is not the framework enum but Catalog's own `ProductChangeState`, declared with the same member names
  and ordinals because every type on a public contract has to live in a `*.Shared` assembly a consumer
  may reference while `DomainEntityState` ships from a `*.Domain` one
  (`.../IntegrationEvents/ProductChangeState.cs:7-12`). The Sales consumer takes `Added` and `Updated`
  and stops on `Deleted`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Inventory/DomainEventHandlers/ProductVariantChangedHandler.cs:56-59`).
  Because integration-event shapes are snapshot-frozen by an architecture test
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.Events.cs:206-213`),
  `State:ProductChangeState` is a committed line of the wire contract
  (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Contracts/IntegrationEventContractTests.cs:12`, and
  the sibling `ProductInfoChanged` entry at `:11` carries it too),
  so retyping or removing the discriminator fails the build and, under ADR-010, requires a new event
  type rather than a silent reshape.
- **The shared base is the convenience; the discriminator shape is the convention.** Seventeen concrete
  records derive `EntityChangedEvent<TId>` across the four repos: seven in Store (`OrderChanged.cs:19`,
  `ShoppingCartChanged.cs:15`, `InventoryItemChanged.cs:16` under `Sales.Domain`,
  `Catalog.Domain/Products/DomainEvents/ProductChanged.cs:23`,
  `Catalog.Domain/Categories/DomainEvents/CategoryChanged.cs:19`,
  `Catalog.Domain/Reviews/DomainEvents/ProductReviewChanged.cs:15-20`,
  `Identity.Domain/Customers/DomainEvents/CustomerChanged.cs:24`), nine in ADC Conference
  (`SponsorChanged.cs:16`, `EventChanged.cs:16`, `QuestionChanged.cs:16`, `CategoryChanged.cs:16`,
  `ActivityChanged.cs:16`, `SpeakerChanged.cs:16`, `SessionChanged.cs:18`, `PartnerChanged.cs:16`,
  `SessionAssetChanged.cs:18`), and one in Helpdesk
  (`TicketChanged.cs:15`).
  Fifteen further domain events follow the same one-event-with-`State` shape while inheriting
  `BaseDomainEvent` directly (`ProductVariantChanged` does the same over `BaseIntegrationEvent` on
  the wire), either because they identify a parent/child
  pair rather than a single entity (`RoomChanged` carries `EventId` + `RoomId`,
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/DomainEvents/RoomChanged.cs:13-18`;
  `ShoppingCartItemChanged` carries `CustomerId` + `ProductVariantId`,
  `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/ShoppingCarts/DomainEvents/ShoppingCartItemChanged.cs:15-21`;
  `ProductImageChanged` carries `ProductId` + `ImageId`,
  `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/DomainEvents/ProductImageChanged.cs:17-22`)
  or because the module took the shape without the base (all four ADC Engagement events, for example
  `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/UserSessionBookmarks/DomainEvents/UserSessionBookmarkChanged.cs:21-26`,
  whose doc cites the same rule as BR-60 at `:8-9`). Counting the shape rather than the base type, a
  sweep of every `DomainEvents/*.cs` declaring a `DomainEntityState State` member finds **22 in ADC**
  (18 Conference, 4 Engagement; ADC's Identity module declares no domain events and raises only
  integration events), **9 in Store** (of
  twenty-two domain events there, the other thirteen name business transitions) and **1 in
  Helpdesk**: **32** in total.
- **Nothing enforces the taxonomy.** The shared fitness rules require domain events to be sealed and to
  live in a `*.DomainEvents` namespace
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Governance/ArchitectureRules.Naming.cs:66-75`), to
  be immutable (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Immutability.cs:34-38`),
  and require integration events to inherit
  `BaseIntegrationEvent` and declare an `int SchemaVersion`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.Events.cs:6-25`),
  carry `[EventName]` (`:33-41`), hold no entity on the wire shape (`:91`) and live in a
  `*.IntegrationEvents` namespace, inside the Shared layer when the repo has modules
  (`:183-194`); the same base also requires every `[EventName]` to be unique across all event
  types, domain events included (`:53`), requires internal-command payloads to hold no entity
  (`.../Rules/Contracts/ArchitectureRules.InternalCommandPayloads.cs:26`) and checks the upcasters
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/EventConventionTestsBase.cs:46-50`,
  rule bodies at `.../Rules/Contracts/ArchitectureRules.Upcasters.cs:14,36`).
  Two purity rules require an integration event to ship from a `*.Shared` assembly and to expose no
  type from a `.Domain` assembly on its wire shape
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.IntegrationEventPurity.cs:18-34,56-78`,
  run by `.../Bases/Contracts/IntegrationEventPayloadPurityTestsBase.cs:38,41`, which all four repos
  subclass). No rule mentions `EntityChangedEvent` or the discriminator. The one partial exception is
  the domain-free rule: it rejects `DomainEntityState` (declared in `MMCA.Common.Domain`) on any
  integration event (`ArchitectureRules.IntegrationEventPurity.cs:105-108,151-152`), so it does
  enforce that a wire discriminator is a Shared type such as `ProductChangeState`, without checking
  that one exists or what it is called. The framework's own coverage of the base is
  five unit tests over two test doubles, one `int`-keyed and one `Guid`-keyed
  (`MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/DomainEvents/EntityChangedEventTests.cs:10-59`,
  doubles at `:63-69`).

The seed ships with the pattern, so an adopter starts on it. Helpdesk's `TicketChanged` is the
reference adopter
(`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/DomainEvents/TicketChanged.cs:12-15`),
and because the `MMCA.Templates` pack is staged from that tree rather than from a copy (ADR-065), it is
also what `dotnet new mmca-app` hands over. The seed also shows the one hole in "Added from the
factory": `Ticket`'s identifier is database-generated, so it is still `0` at factory time and the
aggregate deliberately raises **no** `Added` event, with creation signalled after commit by a separate
integration event instead
(`.../Tickets.Domain/Tickets/Ticket.cs:81-84`, published at
`.../Tickets.Application/Tickets/UseCases/Create/CreateTicketHandler.cs:47-49`); the audit handler's doc
records exactly that gap (`TicketChangedAuditHandler.cs:13-14`).

## Rationale
- **One type per entity is one subscription surface.** A subscriber declares interest in the entity,
  then decides which transitions matter, instead of the container deciding for it across three
  registrations that can drift apart.
- **The triple multiplies types without adding information.** `SessionCreated`, `SessionChanged` and
  `SessionDeleted` would carry the same identifier and the same fields; the only thing that differs is
  the verb, which is precisely what an enum member expresses.
- **The shape survives extraction.** The same record is the in-process domain event in the monolith and
  the serialized outbox payload once the module runs as a service (ADR-003 / ADR-008). Collapsing three
  types into one shrinks the contract surface a consumer must learn and the wire snapshot must freeze.
- **The carve-out keeps the model honest.** A CRUD discriminator is the right answer for "a row
  changed" and the wrong answer for "payment cleared": `OrderPaid` carries an order-line snapshot
  precisely so downstream handlers do not re-query inside an uncommitted transaction
  (`OrderPaid.cs:19-21`). Folding that into a lifecycle base would hang a nullable business payload off
  every entity's event.
- **Adding a transition is cheap.** A new lifecycle state is an enum member plus handler branches, not
  a new record, a new registration and a new payload shape.

## Trade-offs
- **Every selective handler pays a filter.** A handler that cares about one transition has to open with
  a `State` guard and return (`SessionQuestionSubmittedPointsHandler.cs:65-69` is the shape to copy); omit it and the
  handler fires on all three. The compiler cannot help, because the wrong behavior is an extra silent
  invocation, not a build error.
- **The subscription surface is coarser.** Subscribing means subscribing to the whole entity lifecycle:
  the dispatcher invokes every subscriber on every transition and the handler decides. With separate
  types the container would only ever call a creation handler on creation. Granularity is per entity,
  not per transition.
- **The business-event line is a judgment call, not a rule.** Nothing checks whether a transition
  deserves its own type, so a state machine can be folded into the CRUD shape (a status field
  beside `State`) without any test noticing; the line is held in review.
- **The base type is optional in practice.** 17 of the 32 lifecycle events across the three apps derive
  `EntityChangedEvent<TId>`; the other 15 re-declare the same two members on `BaseDomainEvent`.
  Consistency is a review convention, not a fitness function (ADR-015), so a new module can drift
  without a failing test.
- **`Unchanged` is reachable and meaningless.** It is the enum's zero value, so a default-constructed or
  partially deserialized event reads as `Unchanged` rather than failing loudly. Handlers that filter
  positively for the state they want are unaffected; a handler written as a two-branch test over
  `Added` versus everything else would silently treat it as the second branch.
- **A wire discriminator is a versioning obligation.** Once `State` is in the frozen contract
  (`IntegrationEventContractTests.cs:12`), the enum's member values are part of the payload: adding a
  member is additive, but renumbering or removing one is a breaking change under ADR-010.

## Alternatives rejected
- **Splitting each `XChanged` event into per-fact past-tense events** (`SpeakerRenamed`,
  `SessionCancelled`, and so on) with every handler and bridge updated to match. Proposed
  2026-08-26, after a naming audit flagged ADC's roughly 20 CRUD-shaped domain events as diverging
  from past-tense-fact naming, and declined the same day. The one-event-per-aggregate convention
  this record decides is deliberate; integration events are separately past-tense and stay that
  way; and the churn of renaming high-traffic events plus every handler was judged not worth the
  purity. Handler-side state filtering (the question-points handler narrowing to `Added`) is
  conformant with this record, not a smell.
- **A past-tense naming fitness rule in `EventConventionTestsBase`.** Rejected alongside the rename,
  and for a stronger reason: the rule would fail the build on the convention this ADR accepts.

## Revision (2026-10-06)
- `Session` has four `SessionChanged` raise sites, not three: `UnassignRoom` (O-60) raises a second
  `Updated` (`Session.cs:324`) alongside `Update` (`:305`); still one event type, and every `Updated`
  comes from a mutator. The `Deleted` raise now sits in the `Delete` override after the base soft
  delete and the child cascade (`:345`).
- Source citations re-verified against current code and re-anchored: `Session.cs` (`:243`, `:305`,
  `:324`, `:345`), the hand-built `Unchanged` test helper (`SessionQuestionSubmittedPointsHandlerTests.cs:79,203-220`),
  the `Added` guard (`SessionQuestionSubmittedPointsHandler.cs:66-70`) and the contract snapshot builder
  (`ArchitectureRules.Events.cs:40-57`).

## Revision (2026-10-21)
Re-verified against current source. The taxonomy, the adopter counts and the frozen wire
discriminator are unchanged; the contract snapshot builder moved down when a new integration-event
rule was inserted above it.

1. The "Nothing enforces the taxonomy" list now also names the rules that integration events carry
   `[EventName]` (`ArchitectureRules.Events.cs:33-41`) and live in a `*.IntegrationEvents`
   namespace (`:44-54`), the two upcaster rules (`EventConventionTestsBase.cs:26-30`) and the two
   payload-purity rules (`ArchitectureRules.IntegrationEventPurity.cs:18-34,56-78`, wired in all
   four repos through `IntegrationEventPayloadPurityTestsBase.cs:38,41`). No rule names
   `EntityChangedEvent` or the discriminator, but the domain-free purity rule is a partial
   exception: it rejects `DomainEntityState` on the wire
   (`ArchitectureRules.IntegrationEventPurity.cs:105-108,151-152`), which enforces the Decision's
   point that the wire discriminator is a Shared type such as `ProductChangeState`.
2. Anchors re-verified against current source: the contract snapshot builder
   (`ArchitectureRules.Events.cs:56-73`, keyed by `[EventName]` in `ContractKey` at `:93-105`) and the two
   `State:ProductChangeState` contract lines (`IntegrationEventContractTests.cs:11-12`, keyed
   `Catalog.ProductInfoChanged.v1` and `Catalog.ProductVariantChanged.v1`).

## Revision (2026-11-23)
Re-verified against current source. The taxonomy, the four `Session` raise sites and their state
mapping, the selective-handler guards and the adopter counts (17 records derive the base: 7 Store,
9 ADC, 1 Helpdesk) are unchanged; two payload descriptions moved and several anchors shifted.

1. `ProductVariantChanged`'s doc no longer lists the four events it consolidated. It now says one
   event covers every variant lifecycle change (add; SKU, price or discount update; removal), told
   apart by `State`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/IntegrationEvents/ProductVariantChanged.cs:9-10`),
   and no file under `MMCA.Store/Source/` names `ProductVariantAdded`, `ProductVariantRemoved`,
   `ProductVariantSkuChanged` or `ProductVariantPriceChanged` (the integration test names
   `ProductVariantAddedConsistencyTests` and `ProductVariantAdded_*` keep the old event name for the
   add case of the consolidated event). The Decision bullet now quotes the
   doc as it reads. The record and its leading `State` (`:34-35`) are unchanged.
2. `OrderPaid` also carries a frozen `TotalSavings` beside the total
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/DomainEvents/OrderPaid.cs:26`,
   doc `:15-18`). It still inherits `BaseDomainEvent` directly (`:28`), and the rationale for its
   line snapshot (no re-query inside an uncommitted transaction) is the `OrderLines` doc at
   `:19-21`.
3. Anchors re-verified against current source: `Session.cs:242` (Added, in `Create` at `:195`),
   `:304` (Updated, in `Update` at `:265`), `:323` (Updated, in `UnassignRoom` at `:316`) and
   `:344` (Deleted, in the `Delete` override at `:333`, after `base.Delete()` at `:341`); the
   `Unchanged` test case and its hand-built helper
   (`SessionQuestionSubmittedPointsHandlerTests.cs:69,193-210`); the `Added` guard
   (`SessionQuestionSubmittedPointsHandler.cs:65-69`); the `Deleted` guard
   (`SpeakerDeletedHandler.cs:30-31`); the `OrderPaid` record (`OrderPaid.cs:22-28`); and the Store
   base-derived records `OrderChanged.cs:18`, `ShoppingCartChanged.cs:15`,
   `InventoryItemChanged.cs:16` (under `Sales.Domain/Inventory/DomainEvents`) and
   `CustomerChanged.cs:24`.

## Revision (2026-12-06)
Re-verified against current source. The taxonomy, the four `Session` raise sites and their state
mapping, the business-event carve-out, the frozen wire discriminator and the base-derived count (17
records: 7 Store, 9 ADC Conference, 1 Helpdesk) are unchanged. The shape sweep shrank, two
Trade-offs examples no longer exist, and the fitness-rule list was incomplete.

1. The shape sweep now finds 22 lifecycle events in ADC (18 Conference, 4 Engagement:
   `LivePollVoteChanged`, `SessionQuestionChanged`, `SessionQuestionUpvoteChanged`,
   `UserSessionBookmarkChanged`), 9 in Store and 1 in Helpdesk: 32 in total, of which 15 re-declare
   the shape on `BaseDomainEvent`. ADC's Identity module declares no domain events (it raises only
   integration events, such as `UserRegistered` and `UserEmailVerified`), so the earlier "Identity's two events" parenthetical is dropped. Store has 22 domain events, so 13 name
   business transitions. The Decision and Trade-offs counts were corrected.
2. `LivePollChanged` and `PointsEntryChanged` exist nowhere in MMCA.ADC. The judgment-call
   Trade-offs bullet keeps its point without the example, and the padded-payload bullet, which rested
   only on `PointsEntryChanged`, is removed.
3. The fitness-rule list now also names the three rules `EventConventionTestsBase` runs beside the
   ones already listed: unique `[EventName]` across every event type, domain events included
   (`ArchitectureRules.Events.cs:53`, fact at
   `EventConventionTestsBase.cs:31`), no entity on an integration event's wire shape
   (`ArchitectureRules.Events.cs:91`, fact `:34`) and no entity on an internal-command payload
   (`ArchitectureRules.InternalCommandPayloads.cs:26`, fact `:41`). None of them names
   `EntityChangedEvent` or `DomainEntityState`.
4. No `SpeakerDeletedHandler` exists in MMCA.ADC, so the `Deleted` guard cited in the Status
   (2026-08-31) and in Revision (2026-11-23) item 3 is a dead citation; the live sections do not cite
   it, and `SessionQuestionSubmittedPointsHandler.cs:65-69` remains the selective-handler example.
5. Anchors re-verified against current source: `Session.cs:243` (Added, in `Create` at `:195`),
   `:305` (Updated, in `Update` at `:266`), `:324` (Updated, in `UnassignRoom` at `:317`) and `:345`
   (Deleted, in the `Delete` override at `:334`, after `base.Delete()` at `:342`);
   `ShoppingCart.cs:120`; the contract snapshot builder (`ArchitectureRules.Events.cs:206-213`, doc
   `:196-205`, keyed by `ContractKey` at `:244` through `DeclaredEventName` at `:252`); the
   `*.IntegrationEvents` namespace rule (`ArchitectureRules.Events.cs:183-194`); the upcaster facts
   (`EventConventionTestsBase.cs:46-50`, rule bodies `ArchitectureRules.Upcasters.cs:14,36`);
   `OrderChanged.cs:19`; `SpeakerChanged.cs:16`; `ShoppingCartItemChanged.cs:15-21`;
   `ProductImageChanged.cs:17-22`; and the `TicketOpenedIntegrationEvent` publish
   (`CreateTicketHandler.cs:47-49`, in `OnCreatedAsync` at `:43-50`).

## Related
ADR-003 (how these events are captured and dispatched; this ADR decides only their shape), ADR-010
(schema versioning for the discriminator once it crosses a service boundary), ADR-008 (the extraction
that turns the same record into a wire payload), ADR-015 (fitness functions: the taxonomy is
deliberately not one of them), ADR-021 (consumer-side dedup on the `MessageId` this base inherits),
ADR-065 (the template pack that ships the pattern to adopters).
