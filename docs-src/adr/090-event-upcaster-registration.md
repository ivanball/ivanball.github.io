# ADR-090: Event Upcaster Registration Extension Point

## Status
Accepted (2026-08-21). **Completes the follow-up named in [ADR-010](010-integration-event-schema-versioning.md)**:
that record established the versioning policy (a `SchemaVersion` signal plus a new-type-and-upcaster
discipline for breaking changes) and named the missing upcaster registration extension point as
follow-up work. It ships one now. ADR-010's policy is unchanged; this record covers the
mechanism that enforces its consumer-side half. Revised 2026-09-03 (outbox type resolution is no
longer assembly-qualified-name-only, so the aliasing trade-off is narrower than recorded, and three
citations are re-anchored after the flat-namespace split): see the revision at the end.
Revised 2026-10-01: citations refreshed only. Revised 2026-10-06: a terminal unresolvable-type
miss leaves `ProcessedOn` null rather than stamping it, so the row stays listed and replayable.
Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: anchors refreshed after the outbox releases through v1.247.0.
Revised 2026-10-26: a terminal unresolvable-type miss now stamps `LockedUntil` to the current time
instead of clearing it, so the dead-letter retention window runs from the last failed attempt.
Revised 2026-11-23: anchors refreshed after the outbox releases through v1.309.0.
Revised 2026-12-06: the broker half now runs on the framework's own transports (MassTransit is
banned, ADR-118), so the draining registration is an `IBrokerConsumerBuilder` member and no fault
consumer is registered, and a terminal unresolvable-type miss now stamps `DeadLetteredOn` rather than
saturating `RetryCount`, clears `LockedUntil`, and starts the dead-letter retention window from
`DeadLetteredOn`.
Revised 2026-12-08: the outbox aliasing trade-off now states declared-name-aware resolution and the
one retry before an unresolvable type dead-letters, and outbox anchors are refreshed after the
`OutboxProcessor` partial-class split.

## Context
ADR-010 splits event evolution into a signal and a discipline. The signal (`SchemaVersion`, a
fitness-function-gated property on every integration event) shipped with ADR-010 itself. The
discipline (a breaking change means a NEW event type plus a consumer-side upcaster that maps the old
shape to the new one before any handler runs) had no supporting machinery: nothing to write an
upcaster against, nowhere to register one, and no pipeline that would apply it. The policy was
enforced by convention plus review, and ADR-010's own Trade-offs section named building the extension
point as follow-up work.

The gap matters on both delivery paths the framework supports. On the broker path, the framework's
own broker topology binds each subscription to one event's wire name (its `[EventName]` declared
name, or its CLR full name, in kebab case) and deserializes the body to that subscription's .NET
type, so a retired contract keeps arriving as its old type until every
producer has moved and every queue has drained; without an upcaster pipeline, a consumer either keeps
handlers for both shapes or breaks. On the in-process path (`InProcessMessageBus` in monolith mode),
outbox rows written before an upgrade deserialize to the old type and dispatch as-is. In both cases
the load-bearing transform, old shape to new shape, lived in application code with no framework
support and no fitness function watching it.

## Decision
1. **A typed upcaster abstraction, in the Application layer.**
   `IEventUpcaster<TSource, TTarget>`
   (`Source/Core/MMCA.Common.Application/Interfaces/Events/IEventUpcaster.cs`)
   is a pure payload mapping from a retired integration-event contract to its successor. A
   non-generic `IEventUpcaster` base (`SourceType`, `TargetType`, `Upcast(IIntegrationEvent)`) lets
   the registry store and route upcasters by runtime type; the generic interface supplies those
   members as default interface implementations so an author writes exactly one method. The
   abstraction lives in Application, not Domain (upcasting is a consumer-side concern) and not
   Infrastructure (both delivery paths need it, and the microservice-extraction rules keep
   Application free of any broker client).
2. **A chaining registry with envelope preservation.** `EventUpcasterRegistry`
   (`Source/Core/MMCA.Common.Application/Services/Events/EventUpcasterRegistry.cs`) indexes upcasters by
   source type and follows chains (V1 to V2 to V3) to the terminal contract, walking by each
   upcaster's declared `TargetType` so the constructor's acyclicity validation is what bounds the
   walk. After every hop the registry stamps `MessageId` and `DateOccurred` from the pre-hop
   instance onto the result, so inbox deduplication keys survive upcasting by construction and
   upcaster authors map payload fields only. Misconfiguration (two upcasters sharing a source type, a
   self-map, a cycle) throws at construction with the offending types named, and an internal hosted
   service resolves the registry at host start so a bad configuration fails startup, not the first
   message.
3. **Both delivery paths consult the registry.** `DomainEventDispatcher` upcasts the
   integration-event branch to the terminal type before selecting `IIntegrationEventHandler<>`
   implementations (domain-event dispatch is untouched: intra-module handlers migrate with the
   code). Broker hosts register `RegisterUpcastedIntegrationEventConsumer<TOld>()`, a member of
   `IBrokerConsumerBuilder`
   (`Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/IBrokerConsumerBuilder.cs`, implemented
   in `Messaging/Consumers/BrokerConsumerBuilder.cs`), which binds a dedicated
   `UpcastingIntegrationEventConsumer<TOld>` to the retired type: it dedups on the original
   `MessageId`, upcasts to the terminal contract, and dispatches that contract's handlers, rethrowing
   failures so the framework receive pipeline's retry and redelivery apply. No separate fault
   consumer is registered: a message that exhausts its retries and redeliveries is dead-lettered by
   that pipeline, which logs it and counts it (`broker.fault.count`). Registering the same event both
   as a current and as a retired contract throws. The existing `IntegrationEventConsumer<TEvent>` hot
   path is untouched.
4. **Registration follows the accumulate-across-modules idiom.**
   `services.AddEventUpcaster<TSource, TTarget, TUpcaster>()`
   (`Source/Core/MMCA.Common.Application/DependencyInjection.Extensibility.cs`) registers the upcaster as a
   singleton via `TryAddEnumerable`, the same shape as `AddScheduledJob` and
   `AddUserDataExportSection`: each module contributes its own upcasters independently, duplicates
   are idempotent, and the registry is assembled once from the union. The generic source and target
   parameters exist so the call site is shape-checked at compile time.
5. **Two new fitness functions gate upcaster sanity.** `ArchitectureRules.Upcasters.cs`
   (`Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/`) adds
   `EventUpcastersHaveUniqueSourceTypes`
   and `EventUpcastersIncreaseSchemaVersion` (the target must declare a strictly higher
   `SchemaVersion` than its source), surfaced as two new facts on `EventConventionTestsBase` so
   every consumer tree that already subclasses it inherits them with no edit. They pass trivially at
   zero upcasters.

The migration recipe the mechanism supports, end to end:

```csharp
// DI (module registration):
services.AddEventUpcaster<ProductVariantChanged, ProductVariantChangedV2, ProductVariantChangedUpcaster>();
// Broker hosts (Program.cs, inside AddBrokerMessaging's consumer callback):
x.RegisterIntegrationEventConsumer<ProductVariantChangedV2>();       // the new contract
x.RegisterUpcastedIntegrationEventConsumer<ProductVariantChanged>(); // the old contract drains via the upcaster
// Handlers are written once, against V2 only. Monolith hosts need only the DI call.
// After every producer publishes V2 and the old-type queues drain: delete the upcaster,
// the draining registration, and eventually the old type.
```

## Rationale
- **The discipline becomes a mechanism.** ADR-010's own framing (a thing that matters is a check,
  not a comment) now applies to the upcaster half: the transform has a first-class type, a
  registration extension point, a pipeline that applies it on both delivery paths, and fitness
  functions that gate its shape.
- **Envelope preservation belongs to the framework, not the author.** Inbox dedup keys off
  `MessageId`; an upcaster author who forgot to copy it would silently break exactly the
  at-least-once guarantees the outbox and inbox exist to provide. Stamping it centrally makes the
  failure impossible rather than reviewable.
- **A dedicated draining consumer keeps the transition visible.** The old type's broker binding is
  an explicit line in Program.cs, matching the repo's explicit per-event registration idiom: "this
  contract is draining" is readable at the composition root, and deleting the line is the retirement
  step ADR-010 already prescribes.
- **Declared-type keying matches ADR-010.** `SchemaVersion` is informational on the wire (it
  round-trips out, not back in); the upcaster reads the declared .NET type. The registry keys on that
  type, and each broker subscription is closed over it, even though the broker routes by the event's
  wire name (its `[EventName]` identity or CLR full name) rather than by the type itself.

## Trade-offs
- **The upcast walk advances by declared target type, not runtime type.** A misbehaving upcaster
  that returns an instance of some other type cannot send the walk into an unvalidated path or an
  infinite loop; the cost is that the registry trusts the declaration, which the compile-time
  constraints on `AddEventUpcaster` make safe.
- **About 25 lines of compiled-invoker plumbing are duplicated** between `DomainEventDispatcher`
  (Application) and the internal `UpcastDispatch` helper that `UpcastingIntegrationEventConsumer`
  calls (Infrastructure), accepted to avoid growing
  Application's public surface with a shared invoker service.
- **Outbox type-name aliasing is deliberately out of scope.** `OutboxMessage.DeserializeEvent`
  resolves the stored event name (CLR name first, then the `[EventName]` declared identity) and
  dead-letters an unresolvable type (after one retry through the normal backoff when `MaxRetries` is
  above 1, on the first miss otherwise). That is not a gap this
  mechanism needs to close: the policy keeps the old CLR type alive until every consumer has drained
  it, so resolution always succeeds during the migration window. Remapping stale type names for
  types deleted ahead of policy would paper over a policy violation rather than support the policy.
  (**Narrowed by the Revision (2026-09-03)**: the outbox stores a declared event identity when the
  event carries one and resolves it by that name, so resolution is no longer assembly-qualified-name
  only. The out-of-scope call stands for this record; the mechanism belongs to
  [ADR-003](003-outbox-dual-dispatch.md).)
- **Producer-side upcasting (rewriting old rows at publish time) is also out of scope**: the outbox
  is an immutable record of what happened, and the consumer-side transform is the one place the old
  shape and the new shape are both in scope.
- **The framework still ships no V2 event of its own.** Its one concrete integration event
  (`OutputCacheEvictionRequested`) remains at version 1, so the framework's own build exercises the
  registry and rules through test doubles; the first real consumer migration will be the first
  production use of the pipeline. The fitness functions inherited by every consumer tree gate that
  day's upcasters already.

## Revision (2026-09-03)
**The decision, the mechanism, and both delivery paths are unchanged.** What changed is one
trade-off's premise and three file locations.

1. **Outbox type resolution is no longer assembly-qualified-name-only.** `OutboxMessage.FromDomainEvent`
   stores `EventNameResolver.GetStorageName(type)`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`),
   which is the `[EventName]` declared identity when the event carries one and its assembly-qualified
   name otherwise. `ResolveEventType` (`OutboxMessage.cs`) reads that stored name CLR-name-first
   and falls back to an attribute scan
   (`Type.GetType(typeName) ?? EventNameResolver.FindTypeByDeclaredName(typeName)`), so a
   rename, a namespace move, or an assembly move leaves rows already written still resolvable. That
   is [ADR-003](003-outbox-dual-dispatch.md)'s mechanism, not this one's, and it does not move the
   policy: a breaking reshape is still a new type plus an upcaster, and the old contract still stays
   alive until every consumer has drained it. What the Trade-offs bullet above no longer states
   correctly is the premise, that resolution keys on the assembly-qualified name alone.
2. **The dead-letter half holds, with one retry in front of it.** A row whose type does not resolve
   goes to `HandleUnresolvableType`
   (`.../Outbox/Processing/OutboxProcessor.cs`, on the null return from `DeserializeEvent`; method), which schedules exactly one
   more attempt through the normal backoff (skipped when the host configured `MaxRetries` as 1);
   only the second miss stamps `ProcessedOn` and increments the dead-letter counter tagged
   `reason` `type_unresolvable`.
3. **Three citations are re-anchored after the flat-namespace split.** `IEventUpcaster` now lives
   under `MMCA.Common.Application/Interfaces/Events/`, `IntegrationEventConsumerExtensions` under
   `MMCA.Common.Infrastructure/Messaging/Consumers/`, and `ArchitectureRules.Upcasters.cs` under
   `MMCA.Common.Testing.Architecture/Rules/Contracts/`. The Decision section carries the current
   paths; the types and their members are unchanged.

## Revision (2026-10-01)
No decision, mechanism, or rationale changed; this revision refreshes citations only. `AddEventUpcaster` is
defined in `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Extensibility.cs` (singleton
via `TryAddEnumerable`), while `DependencyInjection.cs` registers only `IEventUpcasterRegistry`; Decision item
4 now carries that path.

## Revision (2026-10-06)
No decision, mechanism, or rationale changed.

- **Correction to the 2026-09-03 revision, item 2.** The terminal miss does not stamp
  `ProcessedOn`. `HandleUnresolvableType`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`)
  dead-letters the row the way exhausted retries do: `RetryCount` is set to `MaxRetries` and
  `LockedUntil` cleared while `ProcessedOn` stays null, so the row leaves the poll but
  stays listed and replayable by the outbox administration (XML doc). The dead-letter
  counter increment tagged `reason` `type_unresolvable` is unchanged.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The decision, the mechanism, both delivery paths, and the terminal
unresolvable-type behavior recorded by the 2026-10-06 revision are unchanged.

1. In `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`,
   the terminal miss sets `RetryCount` to `MaxRetries` and clears `LockedUntil` (`ProcessedOn` stays null),
   and the dead-letter counter is incremented with the `reason` `type_unresolvable` tag. In
   `OutboxMessage.cs`, `FromDomainEvent` stores `GetStorageName` and `DeserializeEvent` calls
   `ResolveEventType`. `AddEventUpcaster` remains at `DependencyInjection.Extensibility.cs` (singleton via
   `TryAddEnumerable`). The Decision section paths for `IEventUpcaster`, `EventUpcasterRegistry`,
   `IntegrationEventConsumerExtensions` and `ArchitectureRules.Upcasters.cs` are unchanged.

## Revision (2026-10-21)
Re-verified against current source. The decision, the mechanism, both delivery paths, and the terminal
unresolvable-type behavior recorded by the 2026-10-06 revision are unchanged. The v1.247.0 release added the
`UserPermissions` ambient-context column to the outbox row.

1. In `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`,
   the terminal miss sets `RetryCount` to `MaxRetries` and clears `LockedUntil` (`ProcessedOn` stays null),
   and the dead-letter counter is incremented with the `reason` `type_unresolvable` tag. In
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`, `FromDomainEvent`
   stores `GetStorageName`, and `DeserializeEvent` calls `ResolveEventType` with the `Type.GetType(...) ??
   EventNameResolver.FindTypeByDeclaredName(...)` fallback. `AddEventUpcaster` remains at
   `DependencyInjection.Extensibility.cs` (singleton via `TryAddEnumerable`). The Decision section paths for
   `IEventUpcaster`, `EventUpcasterRegistry`, `IntegrationEventConsumerExtensions` and
   `ArchitectureRules.Upcasters.cs` are unchanged.

## Revision (2026-10-26)
Re-verified against current source. The decision, the mechanism, and both delivery paths are unchanged, and a
terminal unresolvable-type miss still leaves `ProcessedOn` null so the row stays listed and replayable. One
detail of that terminal path moved in v1.261.0, which the 2026-10-21 revision's "unchanged" no longer covers
(item 1).

1. **The terminal miss stamps `LockedUntil` rather than clearing it.** `HandleUnresolvableType`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`)
   sets `RetryCount` to `MaxRetries` and then sets `LockedUntil` to the current UTC time, so the dead-letter retention window runs from the last failed attempt. The row still leaves the poll through the `RetryCount < MaxRetries` filter in
   `FetchCandidatesAsync` (the backlog gauge `CountPendingAsync` copies
   it), and the dead-letter sweep keys its cutoff on `LockedUntil ?? OccurredOn`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxCleanupService.cs`).
   The dead-letter counter increment tagged `reason` `type_unresolvable` is unchanged.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision, the mechanism, both delivery paths, and the terminal
unresolvable-type behavior recorded by the 2026-10-26 revision (`RetryCount` set to `MaxRetries`,
`LockedUntil` stamped to the current UTC time, `ProcessedOn` left null) are unchanged.

1. In `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`,
   the terminal miss sets `RetryCount` to `MaxRetries` and stamps `LockedUntil` (`ProcessedOn` stays null),
   and the dead-letter counter is tagged `event_type` and `reason` `type_unresolvable`. The `RetryCount <
   MaxRetries` poll filter sits in `FetchCandidatesAsync`, and the backlog gauge `CountPendingAsync` copies
   it. In
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxCleanupService.cs`,
   `SweepDeadLettersAsync` computes the cutoff and keys it on `LockedUntil ?? OccurredOn`. In
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`, `FromDomainEvent`
   stores `GetStorageName`, and `DeserializeEvent` calls `ResolveEventType`, all unchanged. `AddEventUpcaster`
   remains at `DependencyInjection.Extensibility.cs` (singleton via `TryAddEnumerable`).

## Revision (2026-12-06)
Re-verified against current source. The decision, the upcaster abstraction, the chaining registry with
envelope preservation, the registration idiom and the fitness functions are unchanged, and the migration
recipe still matches the API (`AddBrokerMessaging` takes an `Action<IBrokerConsumerBuilder>?
configureConsumers` callback,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). What moved is the
broker half, now framework code over vendor SDKs ([ADR-118](118-message-transport-library-policy.md)), and the
outbox's dead-letter state.

1. **The broker binds by wire name, not by .NET type.** Each subscription is keyed by the event's
   wire name, its `[EventName]` declared name or its CLR full name in kebab case
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerNaming.cs`), and
   the topology indexes subscriptions by that name (`Messaging/Broker/BrokerTopology.cs`). The
   consumer is still closed over the .NET type
   (`Messaging/Consumers/BrokerConsumerBuilder.cs`) and the registry still keys on it
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Events/EventUpcasterRegistry.cs`).
   Context, Decision item 1 and the declared-type Rationale bullet now say so; the extraction rule
   they cite is that Application references no broker client.
2. **The draining registration is a builder member, and no fault consumer exists.**
   `RegisterUpcastedIntegrationEventConsumer<TEvent>()` is declared on `IBrokerConsumerBuilder`
   (`Messaging/Broker/IBrokerConsumerBuilder.cs`) and implemented at
   `Messaging/Consumers/BrokerConsumerBuilder.cs`; `IntegrationEventConsumerExtensions.cs` now
   holds only `RegisterOutputCacheEvictionConsumer`. No `FaultIntegrationEventConsumer`
   type exists and the call has no opt-out: the framework receive pipeline dead-letters, logs and
   counts `broker.fault.count` (`IBrokerConsumerBuilder.cs`). Registering one event both as a
   current and a retired contract throws at `BrokerConsumerBuilder.cs` and again at
   `Messaging/Broker/BrokerTopology.cs`. The consumer is an `IBrokerMessageConsumer`
   (`Messaging/Consumers/UpcastingIntegrationEventConsumer.cs`), takes the original
   `MessageId` before upcasting, upcasts to the terminal contract and runs the
   inbox handler loop, whose failures rethrow to the pipeline
   (`Messaging/Consumers/InboxHandlerLoop.cs`).
3. **The duplicated invoker plumbing moved into `UpcastDispatch`.** The Infrastructure copy is the
   internal static class at `Messaging/Consumers/UpcastDispatch.cs` (`BuildInvoker`),
   called at `UpcastingIntegrationEventConsumer.cs`; it is still duplicated against
   `DomainEventDispatcher.BuildInvoker`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Events/DomainEventDispatcher.cs`).
4. **Correction to the 2026-10-26 and 2026-11-23 revisions: a terminal unresolvable-type miss is a
   stamped dead letter.** `HandleUnresolvableType`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`)
   still schedules one retry through the normal backoff on the first miss when `MaxRetries` is
   above 1; with `MaxRetries` of 1 the first miss is already terminal. The
   terminal miss increments `RetryCount` and calls `DeadLetter` with the
   `type_unresolvable` reason, which stamps `DeadLetteredOn` and
   `DeadLetterReason` and clears `LockedUntil`; `ProcessedOn` stays null (XML doc). There is no `RetryCount < MaxRetries` poll filter: the poll and the backlog gauge
   exclude rows by `DeadLetteredOn == null` (`PendingCandidates`, `CountPendingAsync`
   with the predicate), and exhausted retries dead-letter through the same
   method. The dead-letter sweep keys on `DeadLetteredOn`
   (`.../Persistence/Outbox/Administration/OutboxCleanupService.cs`, predicate).
   The counter is tagged `event_type` and `reason` `type_unresolvable`.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision, the mechanism, both delivery paths, and the terminal
unresolvable-type behavior recorded by the 2026-12-06 revision (one retry through the normal backoff, then
`RetryCount` incremented, `DeadLetteredOn` and `DeadLetterReason` stamped, `LockedUntil` cleared,
`ProcessedOn` left null) are unchanged. What moved is the code's layout: `OutboxProcessor` is now a partial
class split across files.

1. **The outbox aliasing trade-off now states the current resolution.** The Trade-offs bullet said
   `DeserializeEvent` resolves by assembly-qualified name alone and dead-letters a miss outright.
   `FromDomainEvent` stores `EventNameResolver.GetStorageName`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`),
   and `ResolveStoredEventType` tries `Type.GetType` first and falls back to
   `EventNameResolver.FindTypeByDeclaredName`, treating a resolved type that is not an
   `IDomainEvent` as unresolvable. The first miss is retried once through the normal
   backoff when `MaxRetries` is above 1 (`.../Outbox/Processing/OutboxProcessor.Retry.cs`)
   before the row dead-letters. The bullet now says both; the out-of-scope call is unchanged.
2. **Where the logic lives now.** In
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/`,
   `HandleUnresolvableType` is in `OutboxProcessor.Retry.cs` (`ProcessedOn` stays null), with the one-shot
   retry (a `MaxRetries` of 1), the `RetryCount` increment, the `DeadLetter(message, TypeUnresolvableReason)`
   call and the counter tagged `event_type` and `reason`. `DeadLetter` is also in `OutboxProcessor.Retry.cs`,
   stamping `DeadLetteredOn` and `DeadLetterReason` and clearing `LockedUntil`; exhausted retries dead-letter
   through it. The `type_unresolvable` constant is in `OutboxProcessor.cs`. The `DeserializeEvent` and
   `HandleUnresolvableType` calls are in `OutboxProcessor.Dispatch.cs`; the failed row persists through
   `RecordFailureAsync` (`OutboxProcessor.Outcomes.cs`). The poll and the backlog gauge still exclude rows by
   `DeadLetteredOn == null`: `PendingCandidates` and `CountPendingAsync` are in `OutboxProcessor.Fetch.cs`,
   and the claim repeats the filter in `OutboxProcessor.Claim.cs`; there is still no `RetryCount < MaxRetries`
   poll filter. In `OutboxMessage.cs`, `FromDomainEvent`, `DeserializeEvent` (calling `ResolveEventType`),
   `ResolveEventType` and `ResolveStoredEventType` are unchanged from the 2026-12-06 revision.
