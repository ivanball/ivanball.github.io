# ADR-010: Integration-Event Schema Versioning & Upcaster Policy

## Status
Accepted (2026-06-19). Updated 2026-06-27 (Helpdesk enforcement gap closed; all three consumers now gate the convention). Updated 2026-08-14 (ADC now gates seven events, and a fourth tree, the local MMCA.ECommerce sample, subclasses the same base). Revised 2026-08-18 (MMCA.Common now ships its own concrete integration event, `OutputCacheEvictionRequested`, so the framework's convention test is no longer vacuous: enforcement runs at five points, not four). Updated 2026-08-21: the upcaster registration extension point named below as follow-up work now ships; see [ADR-090](090-event-upcaster-registration.md). Amended 2026-09-11: **payload purity** is now part of the contract and is build-gated, so an integration event may neither ship from outside a `*.Shared` assembly nor expose a type declared in a `*.Domain` assembly on its wire shape (see the amendment section at the end). Updated 2026-09-19 (Store now ships four concrete integration events, not one: `ProductVariantChanged`, `ProductInfoChanged`, `OrderFulfilled` and `CustomerErased`). Revised 2026-10-21: `EventConventionTestsBase` now carries the `[EventName]` rule as a third event-shape companion rule, the ECommerce sample is disclosed as pinned to an older rule set, and anchors moved. Updated 2026-10-28: the MMCA.ECommerce sample is retired, so three consumer trees gate the convention and all of them resolve the current rule set. Revised 2026-11-23: ADC now ships nine integration
events, the frozen wire-contract snapshot (`IntegrationEventContractTestsBase`, subclassed by all
three consumers) is recorded as a companion gate, and the `IEventBus` anchors moved. Revised
2026-12-06: `EventConventionTestsBase` now carries nine rules (event-name uniqueness and the
no-entity rules for integration events and internal commands joined it), the broker hop is the
framework's own System.Text.Json transport rather than MassTransit (ADR-118), and anchors moved.
Revised 2026-12-08: re-verified with no decision change; the `SchemaVersion` release (1.69.0) and
all three consumers resolving the current rule set are now confirmed from source.
Revised 2027-01-01: Store now ships six integration events, not four (`ProductWithdrawn` and
`StockAvailabilityChanged` joined), and the `IEventBus` guarantee the amendment relies on is recorded as
covering four publish members, including the owner-routed `PublishForAsync<TOwner>`.

## Context
Integration events cross service boundaries (Identity → Conference, Conference ↔ Engagement, …) and
are resolved by consumers solely by their type string: the outbox serializes the event to JSON keyed
by `EventType` (`OutboxMessage.FromDomainEvent`), and the MassTransit broker path binds by .NET message
type. Events carried only `MessageId` (idempotency) and `DateOccurred` (when the business action
happened): **no version signal**. With database-per-service (ADR-006) and async integration over the
outbox (ADR-003), a producer that reshapes an event's payload can silently break every consumer: there
is nothing on the wire that says "this is a different shape than you expect," and no agreed rule for how
a shape may evolve. Rubric §6 flags this as the one substantive CQRS/event gap.

## Decision
1. **Every integration event carries an explicit `SchemaVersion`.** `BaseIntegrationEvent` exposes
   `public virtual int SchemaVersion => 1;`. It is serialized with the payload (System.Text.Json on
   both the outbox and the broker path, through one shared options instance), so a consumer always
   sees the producer's declared version. A fitness function asserts every concrete `IIntegrationEvent` declares an
   `int SchemaVersion`, so a new event cannot ship without one. The rule body
   (`ArchitectureRules.IntegrationEventsDeclareSchemaVersion`) lives once in the shared
   `MMCA.Common.Testing.Architecture` package and is surfaced through `EventConventionTestsBase`,
   alongside three event-shape companion rules: every integration event inherits `BaseIntegrationEvent`,
   declares `[EventName]` (the stable wire identity its outbox and inbox rows store), and resides in a
   Shared-layer `*.IntegrationEvents` namespace. Beside them sit a uniqueness rule (no two events
   share one `[EventName]`, since the outbox resolves a stored name to the first type declaring it)
   and two no-entity rules (neither an integration event nor an internal command may hold an entity, because an entity graph is how a payload acquires a reference cycle, which the default
   System.Text.Json reference handling refuses: the outbox serializer and the internal-command
   serializer each run on default options, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs` and `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandMessage.cs`).
   The same base also carries the two upcaster rules of
   [ADR-090](090-event-upcaster-registration.md).
2. **Additive, optional changes keep the same version.** Adding a nullable/optional field, or a field
   with a safe default, is backward-compatible: consumers ignore unknown fields (System.Text.Json
   default) and old payloads deserialize with the default. No version bump required.
3. **Breaking changes require a new type + an upcaster, never a silent reshape.** Renaming, removing,
   or retyping a field is breaking. The producer introduces a NEW event type (e.g. `UserRegisteredV2`,
   `SchemaVersion => 2`) and publishes it; consumers register an **upcaster** that maps the old
   type/version to the new shape before their handler runs. The old type is retired only after all
   consumers have drained it (the broker routes each event by its wire identity to one bound type,
   so a rename is a parallel-publish/drain migration, not an in-place edit).
4. **Rollout follows the framework's lockstep policy.** Adding `SchemaVersion` is a non-breaking
   `[C→A]` change (virtual default → existing events stay version 1 with no edits); it ships in a Common
   release and is swept into all consumers in one pass.

## Rationale
- **A signal, enforced.** A version field plus a build-gating convention test turns "remember the
  contract" into something the tooling checks: the same invariant-over-discipline approach as the layer
  rules, the build-gated MassTransit ban of [ADR-118](118-message-transport-library-policy.md), and ADR-009's
  resilience gate.
- **Non-breaking by construction.** A `virtual` get-only default (`=> 1`) means no existing event
  changes and no outbox row migrates: System.Text.Json tolerates the missing field on old payloads and
  the type supplies the default; new rows simply gain `"SchemaVersion":1` (the outbox serializer
  options set no naming policy, so outbox payloads keep PascalCase:
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`).
- **New-type-for-breaking-change** is the only safe option when the transport binds each wire
  identity to one CLR type (the framework broker keys its subscriptions by event name, each bound to
  one event type) and consumers are independently deployed: an in-place reshape has no compatibility
  window.

## Trade-offs
- `SchemaVersion` is a **signal, not a mechanism**: by itself it does not stop a consumer breaking on a
  real reshape. The load-bearing half is the discipline (new type + upcaster). At the time this record
  was accepted the framework shipped no upcaster registration extension point and the policy was
  enforced by convention + review; that follow-up closed on 2026-08-21 with
  [ADR-090](090-event-upcaster-registration.md): `IEventUpcaster<TSource, TTarget>` +
  `AddEventUpcaster<...>()` + `RegisterUpcastedIntegrationEventConsumer<TOld>()`, applied on both
  delivery paths, with two new fitness functions on `EventConventionTestsBase` gating upcaster shape.
- The convention test is **no longer vacuous in MMCA.Common**: the framework now ships one concrete
  integration event, `OutputCacheEvictionRequested`
  (`Source/Core/MMCA.Common.Domain/IntegrationEvents/OutputCacheEvictionRequested.cs`), a sealed
  record inheriting `BaseIntegrationEvent`, and `CommonArchitectureMap` registers the Domain assembly it
  lives in (`Tests/Architecture/MMCA.Common.Architecture.Tests/CommonArchitectureMap.cs`), so
  `EventVersioningConventionTests` gates a real event in Common's own build. Enforcement therefore runs
  at four points. (Common's map declares no modules, so the namespace rule's Shared-layer half
  is relaxed there: `ArchitectureRules.IntegrationEventsResideInSharedIntegrationEventsNamespace`
  (`Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.Events.cs`) applies the
  `sharedAssemblies` check only when `map.ModuleNames.Count > 0`, which is why the framework's own
  event may sit in a Domain-assembly `*.IntegrationEvents` namespace while every module-bearing consumer
  is still held to Shared.) The other three are the consumer trees, which subclass
  `EventConventionTestsBase` and run its rules against their own event assemblies (each at the rule
  set of the MMCA.Common release it resolves; all three track the current release):
  `EventConventionTests` in `MMCA.ADC.Architecture.Tests` (ADC's nine events, spread across the
  Identity, Conference and Engagement Shared assemblies the map registers) and
  `MMCA.Store.Architecture.Tests`
  (`Tests/Architecture/MMCA.Store.Architecture.Tests/Contracts/EventConventionTests.cs`, Store's
  six events across three modules: `ProductVariantChanged`
  (`Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/IntegrationEvents/ProductVariantChanged.cs`), `ProductInfoChanged`
  (`Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/IntegrationEvents/ProductInfoChanged.cs`)
  and `ProductWithdrawn`
  (`Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/IntegrationEvents/ProductWithdrawn.cs`)
  in Catalog Shared, `OrderFulfilled`
  (`Source/Modules/Sales/MMCA.Store.Sales.Shared/Orders/IntegrationEvents/OrderFulfilled.cs`) and
  `StockAvailabilityChanged`
  (`Source/Modules/Sales/MMCA.Store.Sales.Shared/Inventory/IntegrationEvents/StockAvailabilityChanged.cs`)
  in Sales Shared, and `CustomerErased`
  (`Source/Modules/Identity/MMCA.Store.Identity.Shared/Customers/IntegrationEvents/CustomerErased.cs`)
  in Identity Shared), and a matching `EventConventionTests` in
  `MMCA.Helpdesk.Architecture.Tests` (`ArchitectureTests.cs`) that gates the seed's
  `TicketOpenedIntegrationEvent`. The earlier Helpdesk gap (the rule was once subclassed only in ADC and
  Store) is **closed**: every concrete integration event across the three consumer trees is enforced, and
  so is the framework's own.
- In a module-bearing map the shared event scan covers only module assemblies, so framework-shipped
  events such as `OutputCacheEvictionRequested` are gated in Common's own build and not re-gated in
  consumer runs (`IntegrationEvents(map)` at
  `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.Events.cs`).
- `SchemaVersion` and the shape rules do not notice an in-place reshape on their own; a frozen
  wire-contract snapshot does. `IntegrationEventContractTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/IntegrationEventContractTestsBase.cs`)
  rebuilds the live contract with `ArchitectureRules.BuildIntegrationEventContract`
  (`.../Rules/Contracts/ArchitectureRules.Events.cs`, called at `IntegrationEventContractTestsBase.cs`):
  one line per event keyed by its `[EventName]` (full type name otherwise), its public properties
  other than those declared by the framework envelope, sorted by name (the filter is by declaring
  namespace, so `SchemaVersion` drops out unless the event overrides it, in which case the line
  carries `SchemaVersion:Int32`; `ArchitectureRules.Events.cs`), and fails when that
  differs from the subclass's committed `ExpectedContract`. Members compare as a set, so a
  reorder is not a failure, while a missing, extra or retyped member, or a changed event set, is.
  All three consumer trees subclass it: `IntegrationEventContractTests` in
  `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Contracts/IntegrationEventContractTests.cs`,
  `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Contracts/IntegrationEventContractTests.cs`
  and `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`.
  A failing snapshot is the prompt to take the new-type-plus-upcaster path of Decision item 3 for a
  breaking change; every intentional change, a new `FooV2` type (reported as `NEW EVENT`, `IntegrationEventContractTestsBase.cs`) or an additive member alike, then updates
  `ExpectedContract` in the same commit (`IntegrationEventContractTestsBase.cs`). [ADR-065](065-scaffolding-templates.md) records how the template seeds it.
- A get-only `SchemaVersion` is informational on the wire (it round-trips out, not back in): intentional
  (version is a property of the type, not per-instance data), but it means you read it off the concrete
  type/JSON, not by mutating it.

## Amendment (2026-09-11): integration-event payload purity

Versioning answers "how may this contract change". It does not answer "what may be in it in the
first place", and that gap is where the more expensive failure lives. An event whose property is
typed as a domain entity or a domain value object exports the producer's internal model to every
consumer: an ordinary internal refactor becomes a cross-service breaking change, and fields the
producer never meant to publish ride along on the wire. A `SchemaVersion` on such an event is a
version number attached to something that was never a contract.

**The rule.** Integration events are the public contract; domain events are not the public API.
Therefore:

1. **Every concrete `IIntegrationEvent` implementor is declared in a `*.Shared` assembly.** A
   consuming module may reference only Shared, so an event declared anywhere else is a contract
   nobody is allowed to reference.
2. **No public property on an integration event reaches a type declared in a `*.Domain` assembly**,
   directly or through a nested payload record this repo declares. Project the value onto a
   primitive or onto a contract record in Shared instead.

**Enforcement.** `IntegrationEventPayloadPurityTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/IntegrationEventPayloadPurityTestsBase.cs`)
exposes the two rules as `IntegrationEvents_ShouldShipFrom_SharedAssemblies` and
`IntegrationEventPayloads_ShouldNotExpose_DomainTypes`, over the rule bodies in
`Rules/Contracts/ArchitectureRules.IntegrationEventPurity.cs`
(`IntegrationEventsLiveInSharedAssemblies`, `IntegrationEventPayloadsAreDomainFree`). The payload walk recurses through payload types the repo itself declares, because burying an
entity one level down hides the leak without removing it; it stops at framework and BCL types, which
are not the repo's to police, and it unwraps arrays, nullables and generic collection arguments, so
`IReadOnlyList<OrderLine>` is judged on `OrderLine`
(`UnwrapTypeArguments` at `.../ArchitectureRules.IntegrationEventPurity.cs`, called from the
walk). Recursion is bounded by a visited set, so a
payload record that refers back to itself terminates. Only the residency rule is vacuous for a
module-less map: MMCA.Common is the framework rather than a module, so its own shipped
event answers to the public API baseline rather than to a module's Shared assembly. The payload rule
has no such guard and walks `OutputCacheEvictionRequested` in Common's own build
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Contracts/IntegrationEventPayloadPurityTests.cs`).

**Why the type system alone was not enough.** `BaseIntegrationEvent` still derives from
`BaseDomainEvent` (`MMCA.Common/Source/Core/MMCA.Common.Domain/DomainEvents/BaseIntegrationEvent.cs`),
which is what lets one outbox row and one dispatcher carry both kinds of event, and `IEventBus`
already accepts only `IIntegrationEvent` on both of its overloads
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Events/IEventBus.cs`). Those
two facts together stop a domain event from being *published* outward. What they cannot stop is a
domain type travelling *inside* a properly typed integration event, which is a payload question
rather than an envelope question. The compiler gates the envelope; these rules gate the payload.

**Not in scope: renaming.** Existing event names are unchanged. The `XChanged` naming is a
deliberate decision on its own axis and nothing in this amendment revisits it; a purity fix projects
a property onto a contract type, it does not rename the event carrying it. A rename would be the
new-type-plus-upcaster migration this record already governs
([ADR-090](090-event-upcaster-registration.md)), which is a far larger act than the one this
amendment asks for.

## Revision (2026-10-01)

No decision or rationale changed; two statements and one citation were corrected against source.
The amendment claimed both purity rules are vacuous for a module-less map; only the residency rule
returns early when `map.ModuleNames.Count == 0`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.IntegrationEventPurity.cs`),
while `IntegrationEventPayloadsAreDomainFree` walks the framework's own event. The unwrapping citation now
names `UnwrapTypeArguments`. The Rationale's outbox example now shows `"SchemaVersion":1`, because the outbox
serializer options set only `ReferenceHandler.IgnoreCycles` and no naming policy
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`).

## Revision (2026-10-06)

No decision, rationale or content changed; one citation moved.

- The outbox serializer options are unchanged.
- The Context's "type string" is, in current code, the stored name from `EventNameResolver.GetStorageName`
  (`OutboxMessage.cs`): the `[EventName]` identity when the event declares one, otherwise the
  assembly-qualified name. That identity is governed by
  [ADR-003](003-outbox-dual-dispatch.md); the Context is left as decision-time framing.
- All other anchors in the live sections were re-verified against current source and still hold.

## Revision (2026-10-21)

Re-verified against current source. The versioning policy, the upcaster rule and the payload-purity amendment
are unchanged; the convention base gained a rule.

1. `EventConventionTestsBase` now surfaces three event-shape companion rules, not two (beside the
   SchemaVersion rule and the two ADR-090 upcaster rules): beside the inherit rule
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/EventConventionTestsBase.cs`)
   and the namespace rule sits `IntegrationEvents_ShouldDeclare_EventName`, whose
   body `IntegrationEventsDeclareEventName` is at
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.Events.cs`.
   Decision item 1 now names it.
2. The `MMCA.ECommerce` sample pins `MMCA.Common.Testing.Architecture` `1.142.0`
   (`MMCA.ECommerce/Directory.Packages.props`), so in package mode it runs that release's rule
   set (no `[EventName]` rule, no upcaster rules) rather than the current one; source mode via
   `local.props` would swap in current source (`MMCA.ECommerce/Directory.Build.targets`). The
   Trade-offs entry now says so and no longer claims the consumer trees run identical rules.
3. In a module-bearing map, `IntegrationEvents(map)` scans only module assemblies
   (`ArchitectureRules.Events.cs`), so framework-shipped events are gated in Common's own
   build and not in consumer runs; recorded as a Trade-offs entry.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)

Re-verified against current source. The versioning policy, the upcaster rule and the payload-purity amendment
are unchanged; ADC's event count grew and a shipped companion gate is now recorded.

1. ADC ships nine integration events, not seven, all in module Shared assemblies the map registers
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/AdcArchitectureMap.cs`):
   Identity Shared carries `UserRegistered`, `UserDeleted`, `UserEmailVerified` and
   `TicketHolderInvited` (`Source/Modules/Identity/MMCA.ADC.Identity.Shared/Users/IntegrationEvents/`),
   Conference Shared carries `SpeakerLinkedToUser`, `SpeakerUnlinkedFromUser`,
   `EventFeedbackSubmitted` and `SessionFeedbackSubmitted`, and Engagement Shared carries
   `AttendeeCheckedIn`. The Trade-offs entry now says nine; the 2026-08-14 Status sentence keeps
   "seven" as recorded on that date.
2. The frozen wire-contract snapshot is recorded as a Trade-offs entry: `IntegrationEventContractTestsBase`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/IntegrationEventContractTestsBase.cs`)
   compares `ArchitectureRules.BuildIntegrationEventContract`
   (`.../Rules/Contracts/ArchitectureRules.Events.cs`) to a committed `ExpectedContract`, and ADC,
   Store and Helpdesk each subclass it
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Contracts/IntegrationEventContractTests.cs`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Contracts/IntegrationEventContractTests.cs`, `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`).
3. Both `IEventBus` overloads
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Events/IEventBus.cs`) still take only
   `IIntegrationEvent` / `IEnumerable<IIntegrationEvent>`.

## Revision (2026-12-06)

Re-verified against current source. The versioning policy, the upcaster rule and the payload-purity
amendment are unchanged; the convention base gained three rules, the broker hop is now framework code rather
than MassTransit.

1. `EventConventionTestsBase` now carries nine facts, not six: beside the SchemaVersion, inherit,
   `[EventName]` and namespace rules and the two ADR-090 upcaster rules sit `EventNames_ShouldBe_Unique`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/EventConventionTestsBase.cs`),
   `IntegrationEvents_ShouldNotHold_Entities` and `InternalCommands_ShouldNotHold_Entities`. The class summary ties the no-entity rules to the outbox serializer refusing a
   reference cycle; internal commands are serialized with their own default-options instance
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandMessage.cs`, used), which shares that default reference handling (`EventConventionTestsBase.cs`).
   Decision item 1 now names them.
2. The broker hop no longer runs on MassTransit: the library is banned and build-gated
   (`MMCA.Common/Directory.Packages.props`, [ADR-118](118-message-transport-library-policy.md)).
   `BrokerMessageBus` serializes with System.Text.Json
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMessageBus.cs`) using
   `BrokerWire.JsonOptions`, which is the same instance as `OutboxMessage.SerializerOptions`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerWire.cs`). The framework
   broker keys its subscriptions by event name, each bound to one event type
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerTopology.cs`, topic
   per event name). Decision items 1 and 3 and the Rationale now say so. The Context's
   "MassTransit broker path binds by .NET message type" is left as decision-time framing, as the
   2026-10-06 Revision did for its "type string"; in current code the broker binds by event name.
3. The outbox serializer options are now the bare System.Text.Json defaults
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`, rationale in the doc comment): no naming policy, so outbox payloads keep PascalCase as
   the Rationale says, but `ReferenceHandler.IgnoreCycles` is gone and a reference cycle now throws at
   write time. The 2026-10-01 Revision keeps "only `ReferenceHandler.IgnoreCycles`" as recorded on
   that date.
4. `IntegrationEventsResideInSharedIntegrationEventsNamespace`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.Events.cs`)
   runs with `enforceSharedLayer = map.ModuleNames.Count > 0`; `BuildIntegrationEventContract` keeps the
   declaring-namespace filter against `FrameworkEnvelopeNamespace` and the most-derived override; and
   `IntegrationEvents(map)` uses `includeFrameworkLayers = map.ModuleNames.Count == 0`.

## Revision (2026-12-08)

Re-verified against current source. The versioning policy, the upcaster rule and the payload-purity amendment
are unchanged; two statements about adoption are now confirmed from source rather than taken as recorded.

1. Decision item 4's release half holds: `SchemaVersion` shipped in MMCA.Common 1.69.0, whose
   changelog entry records the `virtual int SchemaVersion` with default `1`
   (`MMCA.Common/CHANGELOG.md`). The one-pass consumer sweep is a historical
   event that source cannot confirm; the item stays as the policy it states.
2. The Trade-offs claim that all three consumer trees track the current rule set holds: ADC, Store
   and Helpdesk each pin `MMCA.Common.Testing.Architecture` 1.341.0
   (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`, `MMCA.Helpdesk/Directory.Packages.props`).
3. The Rationale's build-gated MassTransit ban still holds: `DependencyVersionTests` fails on any
   `MassTransit*` PackageVersion
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/DependencyVersionTests.cs`).

## Revision (2027-01-01)

Re-verified against current source. The versioning policy, the upcaster rule and the payload-purity amendment
are unchanged; Store's event count grew and `IEventBus` has more publish members than the amendment named.

1. Store ships six integration events, not four, across the same three modules. `ProductWithdrawn`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/IntegrationEvents/ProductWithdrawn.cs`)
   joins Catalog Shared and `StockAvailabilityChanged`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/Inventory/IntegrationEvents/StockAvailabilityChanged.cs`)
   joins Sales Shared. Both inherit `BaseIntegrationEvent`, declare `[EventName]` and appear in the
   frozen `ExpectedContract`
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Contracts/IntegrationEventContractTests.cs`).
   The Trade-offs entry now says six; the 2026-09-19 Status sentence keeps "four" as recorded on that
   date.
2. `IEventBus`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Events/IEventBus.cs`) has four publish
   members, not two: `PublishAsync` and the owner-routed `PublishForAsync<TOwner>`, each with a single
   and a batch overload. All four take only `IIntegrationEvent` or `IEnumerable<IIntegrationEvent>`,
   so the amendment's conclusion holds: a domain event cannot be published outward. The 2026-09-11
   Amendment ("both of its overloads") and the 2026-11-23 Revision keep their wording as recorded on
   those dates.
