# ADR-100: The Outbox Is Resolved from the Messaging Mode, Not Always On

## Status
Accepted (2026-08-29, framework v1.170.0). Amends [ADR-003](003-outbox-dual-dispatch.md) (the outbox
runs when the transport needs it, rather than in every host unconditionally) and follows the
resolve-from-transport default precedent [ADR-021](021-consumer-inbox-idempotency.md) set for the inbox. The
EF model is unchanged: the `OutboxMessages` table stays mapped on every relational source either way,
so this is a configuration decision and never a migration. Revised 2026-09-25 (re-anchored the
`MessageBusSettings`, registration, startup-guard and model-configuration citations, which have
moved; the guard now lives in the `DependencyInjection.Messaging.cs` partial). Revised 2026-10-01 (re-anchored the startup-guard and
model-configuration citations and named the guard's second call site). Revised 2026-10-06: Decision 1
now scopes the explicit-value-wins rule to the in-process transport, as its cited source does.
Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: anchors refreshed after the registration block and the outbox model
configuration moved.
Revised 2026-10-26: Decision 1 now quotes the resolution expression as source writes it
(`!MessageBusProviders.IsInProcess(Provider)` over a string provider, not a `MessageBusProvider`
enum), and anchors refreshed after the settings, registration, guard and interceptor moved.
Revised 2026-11-23: anchors refreshed after the registration block, the `InProcessEventBus` branch
and the outbox model configuration moved.
Revised 2026-12-06: Decision 1 and the Rationale no longer call the outbox rule identical to the
inbox rule (the unset default matches, but an in-process host can opt into the outbox and never into
an inbox), and anchors refreshed after the settings, registration, guard, interceptor, bus and model
configuration moved.
Revised 2026-12-08: anchors refreshed after the registration block moved and `ApplicationDbContext`
was split into partial files by concern (the outbox model configuration now sits in the `Model` and
`FrameworkTables` partials).
Revised 2026-12-18: anchors refreshed after the v1.343.0 release.
Revised 2027-01-01: Decision 3 now limits the outbox fallback to a caller that supplies no
`MessageBusSettings` options at all; options that resolve with nothing bound turn the outbox off.

## Context
ADR-003 gives every host a transactional outbox: domain and integration events are written to
`OutboxMessages` in the same transaction as the aggregate changes, `OutboxProcessor` publishes them,
and `OutboxCleanupService` ages the table out. That is the correct and only workable arrangement when
the publish crosses a process boundary, because the alternative is a broker call inside a database
transaction.

A single-process application takes no such hop. Its `IEventBus` dispatches every event inside the
process that raised it, so the store-and-forward round trip buys it two hosted services, a poll loop
and a table it reads to find rows it wrote a millisecond earlier. On a small application, where the
whole point of the shape is that a developer can run it with `dotnet run` against one file, those are
the background services printing log lines about work that never had to happen.

ADR-021 had already answered the same question on the consumer side. `MessageBus:EnableInbox` became `bool?`
and `IsInboxEnabled` resolves an unset value from the transport, ON for a broker and OFF for in-process, which
has no redelivery to dedup and ignores even an explicit value
(`Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`). The outbox had no such resolution:
it ran in every host, including the one that had nothing to forward to.

The reverse posture is a real hazard rather than a symmetrical option. A broker deployment publishes
integration events **exclusively** through the outbox: `BrokerEventBus` writes the rows and
`OutboxProcessor` publishes them, so a host with a broker configured and the outbox switched off has
no delivery channel at all and drops every cross-service event silently.

## Decision
Make the outbox a three-valued setting resolved from the transport, gate the components that cost
something, keep the schema, and refuse the one combination that cannot work.

1. **`MessageBus:EnableOutbox` is `bool?` and defaults to unset.**
   `MessageBusSettings.EnableOutbox` (`Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`)
   carries the explicit override; `IsOutboxEnabled` is the resolved posture every framework
   component reads: `EnableOutbox ?? !MessageBusProviders.IsInProcess(Provider)`, where `Provider` is
   a string and `IsInProcess` treats a blank value as `InProcess`
   (`Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/MessageBusProviders.cs`). The
   unset default resolves the same way as the inbox rule two properties above it, but the
   explicit value is handled differently: the inbox rule is
   `!MessageBusProviders.IsInProcess(Provider) && (EnableInbox ?? true)`, so an in-process host never
   has an inbox whatever it sets, while for the outbox an explicit value wins for the
   in-process transport, in both directions. A monolith that wants at-least-once delivery across a
   crash sets `MessageBus:EnableOutbox=true` and gets the full outbox back; an explicit `false` under
   a broker is refused instead (see Decision 4).

2. **Resolution happens once, at registration.** `AddInfrastructure` binds the section, and on the
   enabled path registers `OutboxProcessor` and `OutboxCleanupService`; on the disabled path it
   registers neither and adds `OutboxDisabledNoticeService` instead
   (`Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`, settings read, reasoning).

3. **The row writes are gated at both write points**, not only the background services:
   `InProcessEventBus` takes its direct-dispatch branch when the outbox is off, with no rows, no save
   and no processor to retry (`Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessEventBus.cs`, branch, documented), and `DomainEventSaveChangesInterceptor` captures and
   dispatches in-process without writing rows
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`, flag, contract, row-writing gate, in-process else branch). Both fall back to the outbox path only when they receive no
   `IOptions<MessageBusSettings>` at all (direct construction, or a container without the options
   services). Options that resolve with nothing bound are not that case: `Provider` defaults to
   `InProcess`, so the outbox resolves off. This is the same branch a context
   without outbox support (Cosmos) already took, reached by a second condition rather than a new one.

4. **A broker with the outbox explicitly disabled fails at startup.** `EnsureOutboxAvailableForProvider`
   throws when the provider is anything other than `InProcess` and `EnableOutbox` is explicitly `false`
   (`Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`; called from
   `DependencyInjection.cs` and from `AddBrokerMessaging` at `DependencyInjection.Messaging.cs`, so a broker
   host that skips `AddInfrastructure` still fails at startup). The message names the mechanism
   (`BrokerEventBus` writes the rows, `OutboxProcessor` publishes them), the consequence (every cross-service
   event dropped silently) and the fix. Leaving the setting unset under a broker resolves to enabled, so only
   a deliberate `false` reaches the throw.

5. **Being off is never silent.** `OutboxDisabledNoticeService`
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxDisabledNoticeService.cs`)
   logs one startup line naming exactly what is not running and what it costs: no rows are written,
   neither background service is present, an event whose handler fails is not retried, and a crash
   between the commit and the dispatch loses it, with `MessageBus:EnableOutbox=true` given as the
   restore path and the absence of any migration stated. It is the mirror of the inbox's
   `InboxDisabledWarningService` (ADR-021).

6. **The EF model does not change.** `OutboxMessage` is configured in `OnModelCreating` for every
   relational provider
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs`, `ConfigureOutbox` called, configuration in the
   `ApplicationDbContext.FrameworkTables.cs` partial),
   independent of the setting. Flipping the flag in either direction is a configuration change and a
   restart, with no migration in any consumer.

## Rationale
- **The outbox is a transport decision, not a persistence one.** Whether an event must survive a
  process boundary is exactly the question `MessageBus:Provider` already answers, so deriving the
  outbox from it puts the default where the information is instead of asking every host to restate
  it.
- **One default rule, already proven.** ADR-021 introduced null-means-resolve-from-transport for
  the inbox and it held: reaching the degraded path becomes a deliberate opt-out that says so in the
  log. Both settings resolve an unset value the same way (ON for a broker, OFF for in-process), so an
  operator learns the default once. The explicit overrides differ where the transports differ: an
  in-process host can opt into the outbox but never into an inbox, because only the outbox has
  something to give it there (Decision 1).
- **The dangerous direction is refused, not documented.** Broker plus disabled outbox has no correct
  behavior, so it is a startup failure rather than a paragraph in a guide. The other three
  combinations are all meaningful.
- **Keeping the table mapped is what makes the flag cheap.** Removing the entity from the model when
  the outbox is off would make every flip a schema move, and a table drop is precisely the
  contract-phase change ADR-057's expand/contract gate exists to stop shipping alongside the code
  that stopped using it. An unused empty table costs nothing; a migration pair costs a release.
- **It makes the small-app floor honest.** A `dotnet new mmca-app --database sqlite --no-aspire`
  application starts with no broker, so the poll loop it used to run had nothing to publish and no
  peer to publish to. Under this record it does not start one, and the developer reading its startup
  log is told that in one line.

## Trade-offs
- **The default for an in-process host changed.** A host on `InProcess` messaging (or with no
  `MessageBus` section at all, which resolves to the same provider) no longer runs the durable outbox
  unless it sets `MessageBus:EnableOutbox=true`. For a monolith that relied on the outbox to retry a
  failed in-process handler, or to survive a crash between commit and dispatch, that guarantee is
  gone until the flag is set. The startup notice is the only thing that tells an operator, and a log
  line is weaker than a compile error.
- **Two hosts with the same code can behave differently.** The same module, deployed as a monolith
  and as an extracted service, gets synchronous dispatch in one and store-and-forward in the other.
  That was already true of the delivery path (ADR-003 chose it deliberately); what is new is that the
  durability of a **domain** event now varies with the transport too.
- **The resolved posture is not visible in configuration.** An operator reading `appsettings.json`
  sees nothing about the outbox on either path, and has to know the resolution rule or read the
  startup log. The same cost ADR-021 accepted for the inbox.
- **An empty `OutboxMessages` table ships in every database.** Correct for the flip-back property,
  slightly confusing for anyone reading the schema of an application that has never written a row to
  it.
- **Nothing gates the setting against deployment topology.** A host that adds a broker later and
  leaves an explicit `EnableOutbox=false` in place fails at startup, which is the good case; a host
  that sets it `true` with no broker simply pays for the outbox, and nothing objects.

## Revision (2026-10-01)
No decision or rationale changed. Decision 4 now also names the guard's second call site, `AddBrokerMessaging`
(`DependencyInjection.Messaging.cs`), which was already in the code.

## Revision (2026-10-06)
- Decision 1 said an explicit `EnableOutbox` value wins in both directions; the cited settings doc
  scopes that to the in-process transport, and an explicit `false` under a broker is refused at
  registration (`MessageBusSettings.cs`). Decision 1 now says so and points to Decision 4.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. No decision, default or rationale changed: both write points still take
the direct-dispatch branch when the outbox resolves off, both still fall back to the outbox path (`?? true`)
when no options are resolvable, and `ConfigureOutbox` is still called unconditionally for every relational
engine.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. No decision, default or rationale changed: `AddInfrastructure` still
registers `OutboxProcessor` and `OutboxCleanupService` on the enabled path and `OutboxDisabledNoticeService`
otherwise, the startup guard still throws only for a non-`InProcess` provider with `EnableOutbox` explicitly
`false`, and `ConfigureOutbox` is still called unconditionally for every relational engine. The
`ConfigureOutbox` body grew by a third filtered index, `IX_OutboxMessages_Ordering`, which does not touch the
setting.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. No decision, default or rationale changed: `IsOutboxEnabled` still
resolves an unset `EnableOutbox` to ON for a broker and OFF for in-process, with the same shape as
`IsInboxEnabled`; `AddInfrastructure` still registers `OutboxProcessor` and `OutboxCleanupService` on the
enabled path and `OutboxDisabledNoticeService` otherwise; the startup guard still throws only for a
non-`InProcess` provider with `EnableOutbox` explicitly `false`; and `DomainEventSaveChangesInterceptor` still
falls back to the outbox path (`?? true`). One quoted expression was stale.

1. Decision 1 quoted the resolution as `EnableOutbox ?? Provider != MessageBusProvider.InProcess`.
   No `MessageBusProvider` type exists: `Provider` is a string (`MessageBusSettings.cs`) and the
   expression is `EnableOutbox ?? !MessageBusProviders.IsInProcess(Provider)`, with
   `IsInProcess` counting a blank provider as in-process (`Messaging/Transports/MessageBusProviders.cs`).
   The inbox rule has the identical shape, so the parity statement stands.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. No decision, default or rationale changed: `AddInfrastructure` still
registers `OutboxProcessor` and `OutboxCleanupService` on the enabled path and `OutboxDisabledNoticeService`
otherwise, `InProcessEventBus` still takes the direct-dispatch branch when the outbox resolves off and falls
back to the outbox path (`?? true`) when no options are resolvable, the startup guard is unchanged, and
`ConfigureOutbox` is still called unconditionally with no setting check.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. No decision, default or trade-off changed: an unset `EnableOutbox` still
resolves ON for a broker and OFF for in-process, `AddInfrastructure` still registers `OutboxProcessor` and
`OutboxCleanupService` on the enabled path and `OutboxDisabledNoticeService` otherwise, both write points
still take the direct-dispatch branch when the outbox resolves off and fall back to the outbox path (`??
true`) when no options are resolvable, the startup guard still throws only for a non-`InProcess` provider with
`EnableOutbox` explicitly `false`, and `ConfigureOutbox` is still called with no setting check. One parity
statement was wrong.

1. Decision 1 said the outbox rule is character for character the inbox rule, and the Rationale
   said it repeats that rule verbatim. Source disagrees: `IsInboxEnabled` is
   `!MessageBusProviders.IsInProcess(Provider) && (EnableInbox ?? true)`
   (`MessageBusSettings.cs`), forced off for in-process even with an explicit `true`, while `IsOutboxEnabled` is `EnableOutbox ?? !MessageBusProviders.IsInProcess(Provider)` and lets an explicit value win for in-process. Decision 1, the Context, the Rationale
   bullet and the ADR-021 line under Related now say the unset default is shared and the explicit
   override is not. The earlier revisions' parity wording is left as written.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. No decision, default or rationale changed: `AddInfrastructure` still calls
the startup guard and then registers `OutboxProcessor` and `OutboxCleanupService` on the enabled path and
`OutboxDisabledNoticeService` otherwise, and `OnModelCreating` still calls `ConfigureOutbox` with no setting
check. `ApplicationDbContext` is now split into partial files by concern, so Decision 6 names the `Model` and
`FrameworkTables` partials instead of `ApplicationDbContext.cs`.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. No decision, default or rationale changed: the startup guard still throws
only for a non-`InProcess` provider with `EnableOutbox` explicitly `false`, it is still called from
`AddInfrastructure` and `AddBrokerMessaging` and nowhere else, and `OnModelCreating` still calls
`ConfigureOutbox` with no setting check.

1. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. No decision, default or rationale changed: an unset `EnableOutbox` still
resolves ON for a broker and OFF for in-process, and both write points still read `IsOutboxEnabled` with the
`?? true` fallback. One consequence in Decision 3 was wrong.

1. Decision 3 said a container that binds no options keeps the previous (outbox) behavior. The fallback in
   `InProcessEventBus` (`Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessEventBus.cs`) and
   `DomainEventSaveChangesInterceptor`
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`)
   applies only when the optional `messageBusOptions` constructor argument is null. A container with the
   options services supplies a default `MessageBusSettings` even when no section is bound, and its
   `Provider` is `InProcess`, so `IsOutboxEnabled` is false and events dispatch directly. Decision 3 now
   says so.

## Related
[ADR-003](003-outbox-dual-dispatch.md) (the outbox itself: the dual-dispatch contract, the processor,
the retry and dead-letter policy, all unchanged for a host that runs it),
[ADR-021](021-consumer-inbox-idempotency.md) (the consumer-side sibling whose resolve-from-transport
default this record copies),
[ADR-006](006-database-per-service.md) (the per-source outbox tables this setting leaves mapped),
[ADR-057](057-expand-contract-schema-evolution-gate.md) (the schema-shape gate that keeping the entity
mapped avoids entirely),
[ADR-008](008-service-extraction-topology.md) (extraction is what turns the transport, and therefore
the resolved outbox posture, from in-process to broker),
[ADR-098](098-aspire-orchestration-not-testing-or-dashboards.md) (the per-service integration tier
that needs no Docker because the default provider is `InProcess`, the same default this record reads).
