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

ADR-021 had already answered the same question on the consumer side. `MessageBus:EnableInbox` became
`bool?` and `IsInboxEnabled` resolves an unset value from the transport, ON for a broker and OFF for
in-process, which has no redelivery to dedup and ignores even an explicit value
(`Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:149`, documented at
`:117-137`). The outbox had no such
resolution: it ran in every host, including the one that had nothing to forward to.

The reverse posture is a real hazard rather than a symmetrical option. A broker deployment publishes
integration events **exclusively** through the outbox: `BrokerEventBus` writes the rows and
`OutboxProcessor` publishes them, so a host with a broker configured and the outbox switched off has
no delivery channel at all and drops every cross-service event silently.

## Decision
Make the outbox a three-valued setting resolved from the transport, gate the components that cost
something, keep the schema, and refuse the one combination that cannot work.

1. **`MessageBus:EnableOutbox` is `bool?` and defaults to unset.**
   `MessageBusSettings.EnableOutbox` (`Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:179`)
   carries the explicit override; `IsOutboxEnabled` (`:187`) is the resolved posture every framework
   component reads: `EnableOutbox ?? !MessageBusProviders.IsInProcess(Provider)`, where `Provider` is
   a string (`:26`) and `IsInProcess` treats a blank value as `InProcess`
   (`Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/MessageBusProviders.cs:45`). The
   unset default resolves the same way as the inbox rule two properties above it (`:149`), but the
   explicit value is handled differently: the inbox rule is
   `!MessageBusProviders.IsInProcess(Provider) && (EnableInbox ?? true)`, so an in-process host never
   has an inbox whatever it sets (`:133-136`), while for the outbox an explicit value wins for the
   in-process transport, in both directions. A monolith that wants at-least-once delivery across a
   crash sets `MessageBus:EnableOutbox=true` and gets the full outbox back; an explicit `false` under
   a broker is refused instead (`:165-172`, see Decision 4).

2. **Resolution happens once, at registration.** `AddInfrastructure` binds the section, and on the
   enabled path registers `OutboxProcessor` and `OutboxCleanupService`; on the disabled path it
   registers neither and adds `OutboxDisabledNoticeService` instead
   (`Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:305-313`, settings read at
   `:301-302`, reasoning at `:295-300`).

3. **The row writes are gated at both write points**, not only the background services:
   `InProcessEventBus` takes its direct-dispatch branch when the outbox is off, with no rows, no save
   and no processor to retry (`Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessEventBus.cs:62`,
   branch at `:117-128`, documented at `:92-97`), and `DomainEventSaveChangesInterceptor` captures and
   dispatches in-process without writing rows
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs:60`,
   flag at `:70`, contract at `:50-56`, row-writing gate at `:283`, in-process else branch at
   `:319-325`). Both fall back to the outbox path when no options are resolvable, so a
   container that binds neither keeps the previous behavior. This is the same branch a context
   without outbox support (Cosmos) already took, reached by a second condition rather than a new one.

4. **A broker with the outbox explicitly disabled fails at startup.**
   `EnsureOutboxAvailableForProvider` throws when the provider is anything other than `InProcess` and
   `EnableOutbox` is explicitly `false`
   (`Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:282`, guard at `:284`,
   throw at `:286-287`; called from `DependencyInjection.cs:303` and from `AddBrokerMessaging` at
   `DependencyInjection.Messaging.cs:83`, so a broker host that skips `AddInfrastructure` still fails
   at startup). The message names the
   mechanism (`BrokerEventBus` writes the rows, `OutboxProcessor` publishes them), the consequence
   (every cross-service event dropped silently) and the fix. Leaving the setting unset under a broker
   resolves to enabled, so only a deliberate `false` reaches the throw.

5. **Being off is never silent.** `OutboxDisabledNoticeService`
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxDisabledNoticeService.cs:22`)
   logs one startup line naming exactly what is not running and what it costs: no rows are written,
   neither background service is present, an event whose handler fails is not retried, and a crash
   between the commit and the dispatch loses it, with `MessageBus:EnableOutbox=true` given as the
   restore path and the absence of any migration stated (`:37`). It is the mirror of the inbox's
   `InboxDisabledWarningService` (ADR-021).

6. **The EF model does not change.** `OutboxMessage` is configured in `OnModelCreating` for every
   relational provider
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs:158`,
   `ConfigureOutbox` called at `:170`, configuration in the
   `ApplicationDbContext.FrameworkTables.cs` partial at `:63-131`),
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
No decision or rationale changed. Re-anchored the startup-guard citations in Decision 4
(`DependencyInjection.Messaging.cs:196`, guard `:198`, throw `:200-201`) and the model-configuration
citations in Decision 6 (`ApplicationDbContext.cs:417`, `ConfigureOutbox` call `:424`, body
`:664-717`), which moved again. Decision 4 now also names the guard's second call site,
`AddBrokerMessaging` (`DependencyInjection.Messaging.cs:59`), which was already in the code.

## Revision (2026-10-06)
- Decision 1 said an explicit `EnableOutbox` value wins in both directions; the cited settings doc
  scopes that to the in-process transport, and an explicit `false` under a broker is refused at
  registration (`MessageBusSettings.cs:159-163`). Decision 1 now says so and points to Decision 4.
- Anchors in Decisions 2, 4 and 6 re-verified against current source and updated (registration
  `DependencyInjection.cs:217-225`, guard `DependencyInjection.Messaging.cs:202`, second call site
  `:60`, `OnModelCreating` at `ApplicationDbContext.cs:416`); no decision or rationale changed.

## Revision (2026-10-07)
Re-verified against current source. No decision, default or rationale changed: both write points
still take the direct-dispatch branch when the outbox resolves off, both still fall back to the
outbox path (`?? true`) when no options are resolvable, and `ConfigureOutbox` is still called
unconditionally for every relational engine. Only line anchors in Decisions 3 and 6 moved.

1. Anchors re-verified against current source: `InProcessEventBus.cs:43` (flag, unchanged), branch
   `:82-86` (was `:81-85`), doc `:70-74` (unchanged); `DomainEventSaveChangesInterceptor.cs:54`
   (class, was `:55`), `_outboxEnabled` at `:64`, `messageBusOptions` contract `:46-50` (was
   `:42-45`), row-writing gate `:257`; `ApplicationDbContext.cs:417` (`OnModelCreating`, was `:416`),
   `ConfigureOutbox` call `:424` (was `:423`), body `:662-715` (was `:661-714`), Cosmos skip
   documented at `:654`.

## Revision (2026-10-21)
Re-verified against current source. No decision, default or rationale changed: `AddInfrastructure`
still registers `OutboxProcessor` and `OutboxCleanupService` on the enabled path and
`OutboxDisabledNoticeService` otherwise, the startup guard still throws only for a non-`InProcess`
provider with `EnableOutbox` explicitly `false`, and `ConfigureOutbox` is still called
unconditionally for every relational engine. The `ConfigureOutbox` body grew by a third filtered
index, `IX_OutboxMessages_Ordering`, which does not touch the setting. Only line anchors in
Decisions 2, 4 and 6 moved.

1. Anchors re-verified against current source: `DependencyInjection.cs:222-230` (enabled/disabled
   registration, was `:217-225`; processor `:224`, cleanup `:225`, notice `:229`), settings read
   `:218-219` (was `:213-214`), reasoning comment `:212-217` (was `:207-212`),
   `EnsureOutboxAvailableForProvider` call `:220` (was `:215`); `DependencyInjection.Messaging.cs:202`
   (method, unchanged), guard `:204`, throw `:206-207`, `AddBrokerMessaging` call site `:60`;
   `ApplicationDbContext.cs:417` (`OnModelCreating`, unchanged), `ConfigureOutbox` call `:424`
   (unchanged), body `:662-720` (was `:662-715`; `IX_OutboxMessages_Ordering` at `:709-719`), Cosmos
   skip documented at `:654`.

## Revision (2026-10-26)
Re-verified against current source. No decision, default or rationale changed: `IsOutboxEnabled`
still resolves an unset `EnableOutbox` to ON for a broker and OFF for in-process, with the same
shape as `IsInboxEnabled`; `AddInfrastructure` still registers `OutboxProcessor` and
`OutboxCleanupService` on the enabled path and `OutboxDisabledNoticeService` otherwise; the startup
guard still throws only for a non-`InProcess` provider with `EnableOutbox` explicitly `false`; and
`DomainEventSaveChangesInterceptor` still falls back to the outbox path (`?? true`). One quoted
expression was stale and the anchors in Context and Decisions 1 to 4 moved.

1. Decision 1 quoted the resolution as `EnableOutbox ?? Provider != MessageBusProvider.InProcess`.
   No `MessageBusProvider` type exists: `Provider` is a string (`MessageBusSettings.cs:25`) and the
   expression is `EnableOutbox ?? !MessageBusProviders.IsInProcess(Provider)` (`:185`), with
   `IsInProcess` counting a blank provider as in-process (`Messaging/Transports/MessageBusProviders.cs:44`).
   The inbox rule (`:147`) has the identical shape, so the parity statement stands.
2. Anchors re-verified against current source: `MessageBusSettings.cs:177` (`EnableOutbox`, was
   `:167`), `IsOutboxEnabled` `:185` (was `:175`), `IsInboxEnabled` `:147` (was `:141`), inbox
   transport-resolution doc `:121-131` (was `:115-118`), in-process-wins and broker-refused doc
   `:164-168` (was `:159-163`); `DependencyInjection.cs:237-245` (enabled/disabled registration, was
   `:222-230`; processor `:239`, cleanup `:240`, notice `:244`), settings read `:233-234` (was
   `:218-219`), reasoning comment `:227-232` (was `:212-217`), `EnsureOutboxAvailableForProvider`
   call `:235` (was `:220`); `DependencyInjection.Messaging.cs:241` (method, was `:202`), guard
   `:243`, throw `:245-246`, `AddBrokerMessaging` call site `:65` (was `:60`, after the in-process
   early return at `:57-60`); `DomainEventSaveChangesInterceptor.cs:56` (class, was `:54`),
   `_outboxEnabled` `:66` (was `:64`), `messageBusOptions` contract `:46-52` (was `:46-50`),
   row-writing gate `:259` (was `:257`). Unchanged: `InProcessEventBus.cs:43` and branch `:82`,
   `ApplicationDbContext.cs:417`, `ConfigureOutbox` call `:424` and body start `:662`.

## Revision (2026-11-23)
Re-verified against current source. No decision, default or rationale changed: `AddInfrastructure`
still registers `OutboxProcessor` and `OutboxCleanupService` on the enabled path and
`OutboxDisabledNoticeService` otherwise, `InProcessEventBus` still takes the direct-dispatch branch
when the outbox resolves off and falls back to the outbox path (`?? true`) when no options are
resolvable, the startup guard is unchanged, and `ConfigureOutbox` is still called unconditionally
with no setting check. Only line anchors in Decisions 2, 3, 4 and 6 moved.

1. Anchors re-verified against current source: `DependencyInjection.cs:260-268` (enabled/disabled
   registration, was `:237-245`; processor `:262`, cleanup `:263`, notice `:267`), settings read
   `:256-257` (was `:233-234`), reasoning comment `:250-255` (was `:227-232`),
   `EnsureOutboxAvailableForProvider` call `:258` (was `:235`), section bound into
   `IOptions<MessageBusSettings>` at `:215-216`; `InProcessEventBus.cs:44` (flag, was `:43`), branch
   `:83-87` (was `:82-86`), outbox-off doc paragraph `:71-76` (was `:70-74`);
   `ApplicationDbContext.cs:530` (`OnModelCreating`, was `:417`), `ConfigureOutbox` call `:559` (was
   `:424`), body `:810-868` (was `:662-720`; `IX_OutboxMessages_Ordering` at `:862-867`), Cosmos skip
   documented at `:802`. Unchanged: `DependencyInjection.Messaging.cs:241` (method), guard `:243`,
   throw `:245-246`, `AddBrokerMessaging` call site `:65`; `DomainEventSaveChangesInterceptor.cs:56`,
   `_outboxEnabled` `:66`, row-writing gate `:259`; `MessageBusSettings.cs:177`, `:185`, `:147`.

## Revision (2026-12-06)
Re-verified against current source. No decision, default or trade-off changed: an unset
`EnableOutbox` still resolves ON for a broker and OFF for in-process, `AddInfrastructure` still
registers `OutboxProcessor` and `OutboxCleanupService` on the enabled path and
`OutboxDisabledNoticeService` otherwise, both write points still take the direct-dispatch branch when
the outbox resolves off and fall back to the outbox path (`?? true`) when no options are resolvable,
the startup guard still throws only for a non-`InProcess` provider with `EnableOutbox` explicitly
`false`, and `ConfigureOutbox` is still called with no setting check. One parity statement was wrong
and every anchor moved.

1. Decision 1 said the outbox rule is character for character the inbox rule, and the Rationale
   said it repeats that rule verbatim. Source disagrees: `IsInboxEnabled` is
   `!MessageBusProviders.IsInProcess(Provider) && (EnableInbox ?? true)`
   (`MessageBusSettings.cs:149`), forced off for in-process even with an explicit `true`
   (`:133-136`), while `IsOutboxEnabled` is `EnableOutbox ?? !MessageBusProviders.IsInProcess(Provider)`
   (`:187`) and lets an explicit value win for in-process. Decision 1, the Context, the Rationale
   bullet and the ADR-021 line under Related now say the unset default is shared and the explicit
   override is not. The earlier revisions' parity wording is left as written.
2. Anchors re-verified against current source: `MessageBusSettings.cs:179` (`EnableOutbox`, was
   `:177`), `IsOutboxEnabled` `:187` (was `:185`), `Provider` `:26` (was `:25`), `IsInboxEnabled`
   `:149` (was `:147`), inbox doc `:117-137` (was `:121-131`), in-process-wins and broker-refused doc
   `:165-172` (was `:164-168`); `Messaging/Transports/MessageBusProviders.cs:45` (`IsInProcess`, was
   `:44`); `DependencyInjection.cs:299-307` (enabled/disabled registration, was `:260-268`;
   processor `:301`, cleanup `:302`, notice `:306`), settings read `:295-296` (was `:256-257`),
   reasoning comment `:289-294` (was `:250-255`), `EnsureOutboxAvailableForProvider` call `:297`
   (was `:258`); `DependencyInjection.Messaging.cs:263` (method, was `:241`), guard `:265`, throw
   `:267-268`, `AddBrokerMessaging` call site `:80` (was `:65`, after the in-process early return at
   `:72-75`); `InProcessEventBus.cs:62` (flag, was `:44`), branch `:117-128` (was `:83-87`), outbox-off
   doc paragraph `:92-97` (was `:71-76`); `DomainEventSaveChangesInterceptor.cs:60` (class, was
   `:56`), `_outboxEnabled` `:70` (was `:66`), `messageBusOptions` contract `:50-56` (was `:46-52`),
   `SavedChanges` gate `:148`, row-writing gate `:283` (was `:259`), in-process else branch
   `:319-325`; `ApplicationDbContext.cs:647` (`OnModelCreating`, was `:530`), `ConfigureOutbox` call
   `:659` (was `:559`), body `:905-973` (was `:810-868`; `IX_OutboxMessages_Ordering` at `:967-972`),
   Cosmos skip documented at `:897`. Unchanged: `OutboxDisabledNoticeService.cs:22`, message `:37`.

## Revision (2026-12-08)
Re-verified against current source. No decision, default or rationale changed: `AddInfrastructure`
still calls the startup guard and then registers `OutboxProcessor` and `OutboxCleanupService` on the
enabled path and `OutboxDisabledNoticeService` otherwise, and `OnModelCreating` still calls
`ConfigureOutbox` with no setting check. `ApplicationDbContext` is now split into partial files by
concern, so the model-configuration anchors in Decision 6 name the `Model` and `FrameworkTables`
partials instead of `ApplicationDbContext.cs`. Only anchors in Decisions 2, 4 and 6 moved.

1. Anchors re-verified against current source: `DependencyInjection.cs:305-313` (enabled/disabled
   registration, was `:299-307`; processor `:307`, cleanup `:308`, notice `:312`), settings read
   `:301-302` (was `:295-296`), reasoning comment `:295-300` (was `:289-294`),
   `EnsureOutboxAvailableForProvider` call `:303` (was `:297`);
   `Persistence/DbContexts/ApplicationDbContext.Model.cs:151` (`OnModelCreating`, was
   `ApplicationDbContext.cs:647`), `ConfigureOutbox` call `:163` (was `:659`);
   `Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs:63-131` (`ConfigureOutbox` body,
   was `ApplicationDbContext.cs:905-973`; `IX_OutboxMessages_Ordering` at `:125-130`), Cosmos skip
   documented at `:55`.

## Revision (2026-12-18)
Re-verified against current source. No decision, default or rationale changed: the startup guard
still throws only for a non-`InProcess` provider with `EnableOutbox` explicitly `false`, it is still
called from `AddInfrastructure` and `AddBrokerMessaging` and nowhere else, and `OnModelCreating`
still calls `ConfigureOutbox` with no setting check. Only anchors in Decisions 4 and 6 moved.

1. Anchors re-verified against current source: `DependencyInjection.Messaging.cs:282`
   (`EnsureOutboxAvailableForProvider`, was `:263`), guard `:284` (was `:265`), throw `:286-287` (was
   `:267-268`), `AddBrokerMessaging` call site `:83` (was `:80`, after the in-process early return at
   `:75-78`); `Persistence/DbContexts/ApplicationDbContext.Model.cs:158` (`OnModelCreating`, was
   `:151`), `ConfigureOutbox` call `:170` (was `:163`). Unchanged: `DependencyInjection.cs:303` (guard
   call) and `:305-313` (enabled/disabled registration),
   `Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs:63-131`.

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
