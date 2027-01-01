# ADR-096: Best-Effort Side-Effect Contract

## Status
Accepted (2026-08-23). Revised 2026-08-31. Revised 2026-09-19. Revised 2026-09-25 (the ADR-054 cross-reference is
re-anchored onto that record's current best-effort trade-off). Revised 2026-10-01. Revised 2026-10-06:
adoption is thirteen call sites with the ADC points award, and every Store Catalog controller evicts
both catalog tags. Revised 2026-10-07: anchors refreshed after the v1.233.0 release. Revised
2026-10-21: the ADR-026 layer-crossing reason for the hand-rolled eviction handler is recorded as
contradicted by source (the API package already calls `BestEffort` on its own meter), the submit
broadcast's two mutually exclusive enqueue branches are cited, and anchors are refreshed. Revised
2026-10-26: adoption is fifteen call sites, adding the ADC Conference speaker-cache eviction and the
framework's post-sign-in password rehash (a second explicit `CancellationToken.None` caller), and
anchors are refreshed. Revised 2026-10-28: anchors refreshed after the ADC moderation handler, the
Store checkout preflight and the Store products controller moved. Revised 2026-11-23: adoption is
sixteen call sites with a second ADC Conference `speaker-cache-evict` after a speaker link, the Store
Catalog controllers evict through a class-level `[EvictOutputCache]` attribute rather than calling
`TryEvictTagsAsync` themselves, the password-rehash remark no longer contradicts its rejected path,
CA1031 is recorded as the one error-severity analyzer near the helper, and anchors are refreshed.
Revised 2026-12-06: adoption is fifteen call sites (the Store inventory set path no longer fetches
labels), the caching command decorator's two hand-rolled swallows are recorded beside the eviction
handler, ADR-026 is recorded as having withdrawn its own non-reuse reason, a meter rename now fails a
fitness test instead of going silent, Store's review-anonymization handler is counted among the
post-commit callers that keep their own token, and anchors are refreshed after the helper moved to
`Services/Resilience/`. Revised 2026-12-08: ADR-091 is no longer counted among the local
leniencies (its reset email is a retried internal command whose failed send propagates), and the
password-rehash anchors are refreshed after the authentication service split into partial files.
Revised 2026-12-18: three Store Catalog actions add a method-level `[EvictOutputCache]` for the
product-image tag, so a successful request to one of them makes two eviction-helper calls,
seventeen ADC Conference controllers are recorded as adopters of the same attribute, and anchors are
refreshed. Revised 2027-01-01: adoption is sixteen call sites with Store's stock-availability eviction
broadcast, a seventh post-commit handler that keeps its own token, the framework's hand-rolled swallowed
prefix and tag evictions of cached query results and responses are five with
`EntityCacheInvalidator`, and two ADC controllers, not one, add a method-level `[EvictOutputCache]`.

## Context
A command that has already committed often has follow-up work attached to it: evict the output-cache
entries the write invalidated, broadcast the new state to a live channel, send the notification the
user is waiting for. That work can fail on its own, and when it does the question is not whether to
retry but what the failure is allowed to do to the caller. Turning it into an exception would roll
back, retry or 500 an operation whose real work already succeeded.

Four records each answer that question locally, for their own feature, and each answer is right:
ADR-024 makes a push delivery failure non-fatal per page and records `MarkAsFailed` instead
(`024-push-notifications.md`), ADR-026 makes cross-service cache eviction best-effort so a broken
eviction store cannot dead-letter a coherence hint, ADR-076 degrades a data-subject export per section
rather than failing the package (`076-data-subject-export.md`), and ADR-054 makes compensation
best-effort per order line (`054-saga-compensation-and-reconciliation.md`). ADR-091 is not a
swallow: its forgot-password send runs as a retried internal command and is not wrapped, so a failed
send propagates and the row is retried with backoff (`091-cache-backed-password-reset.md`; `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs`, no catch around it), the durable alternative to swallowing. What none of the four decides is the **policy**:
which failures may be swallowed at all, at what severity, whether cancellation counts as one of them,
and how a swallow is made visible to somebody who is not reading the log. Answered per call site, that
produces a repo full of hand-rolled `catch (Exception)` blocks, each choosing its own severity, its
own treatment of cancellation and its own decision to count nothing. ADR-041 records the counter this
record's helper emits and notes that it is wired to no alert (`041-observability-and-telemetry.md`), but it records the instrument, not the contract behind it.

## Decision
One framework helper defines the contract, and a swallow that does not go through it is a deliberate,
documented exception.

- **`BestEffort.ExecuteAsync(operation, logger, action, cancellationToken = default)`**, a static
  helper in the Application layer
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs`), runs the side
  effect and absorbs its failure.
- **The action is awaited, not fire-and-forget.** The helper awaits `action(cancellationToken)`, so the side effect completes (or fails) before the caller continues; nothing is left as an
  orphan task racing the response.
- **A failure produces exactly one Warning.** `BestEffortLog.DispatchFailed` is a source-generated
  `[LoggerMessage]` at `Warning` reading "Best-effort operation '{Operation}' failed and
  was swallowed; the caller's outcome is unaffected", with the exception attached. The catch
  is deliberately broad, with the reason written into the code: the whole contract is that nothing the
  side effect throws reaches the caller.
- **A failure produces exactly one metric increment.** `besteffort.dispatch.failed` is a `Counter<long>`
  on its own meter, `MMCA.Common.BestEffort`, incremented with an
  `operation` tag. It is a meter of its own rather than a counter folded into
  `MMCA.Common.Cqrs`, because best-effort dispatch is not part of the CQRS pipeline and an operator can
  drop or keep it independently of the RED metrics. The Aspire service defaults subscribe it:
  the name is listed in `FrameworkMeterNames`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`), which is passed to
  `AddMeter`.
- **The operation name is a low-cardinality constant.** It becomes a metric tag, so call sites
  pass a `const` or a fixed prefix plus a value from a small fixed set. A blank name throws
  `ArgumentException` and a null logger or action throws `ArgumentNullException`: the helper
  swallows the side effect's failures, never its own caller's bugs.
- **Cancellation is not swallowed.** An `OperationCanceledException` raised while the caller's own
  token is cancelled is rethrown, so a host shutdown or an abandoned request unwinds
  promptly instead of being recorded as a spurious side-effect failure. A cancellation that is not the
  caller's (an inner timeout) is a genuine failure of the side effect and is swallowed like any other.
- **Post-commit work passes `CancellationToken.None` on purpose.** The write has committed, so its
  follow-up must outlive a caller that has already walked away: the framework's own output-cache
  eviction helper passes it explicitly
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionExtensions.cs`, the token), and so does the framework's post-sign-in password rehash, because the sign-in
  is complete and an abandoned request must not surface a cancellation from it
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs`, the
  reasoning); the ADC submit and moderation broadcasts take the parameter's default for
  the same reason (`.../SubmitQuestionHandler.cs` and `.../ModerateQuestionHandler.cs`, where each call closes with no token argument), while
  the three ADC domain-event handlers pass their own `cancellationToken` (`.../SessionQuestionUpvoteChangedHandler.cs`, `.../LivePollVoteChangedHandler.cs` and `.../SessionQuestionSubmittedPointsHandler.cs`), as
  do the two ADC Conference integration-event handlers (`.../UserDeletedSpeakerErasureHandler.cs` and `.../UserRegisteredHandler.cs`) and two Store integration-event handlers
  (`.../Reviews/IntegrationEventHandlers/CustomerErasedHandler.cs` and
  `.../Products/IntegrationEventHandlers/StockAvailabilityChangedHandler.cs`), and the hosted bookmark
  eviction processor passes its `stoppingToken` (`.../Caching/BookmarkCacheEvictionProcessor.cs`),
  as does the live-channel drain worker (`.../Live/LiveChannelPublishProcessor.cs`, passed on to
  the helper).
  Those seven handlers are post-commit work too (the Conference handlers save at
  `.../UserDeletedSpeakerErasureHandler.cs` and `.../UserRegisteredHandler.cs`, the Store
  handlers at `CustomerErasedHandler.cs` and `StockAvailabilityChangedHandler.cs`, before their calls), and none records a reason for
  keeping its own token, so this rule is followed by the framework sites and the two ADC broadcasts,
  not by every post-commit caller.
- **The contract is pinned by tests.** `BestEffortTests` covers the transparent success path, token
  passthrough, one-Warning-per-failure, the `operation`-tagged increment observed through a
  `MeterListener`, the rethrow of the caller's cancellation, the swallow of a non-caller cancellation,
  and argument validation
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Resilience/BestEffortTests.cs`).

Adoption today is **sixteen call sites**: nine in ADC (seven in Engagement, two in Conference), five
in Store, and two in the framework (its own eviction helper and the post-sign-in password rehash). The
ADC Engagement seven are the
live-channel drain worker, whose operation name is the prefix `live-channel-publish:` plus the work
item's event name and whose own catch turns the rethrown cancellation into a quiet stop
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs`); three session-question broadcasts, `session-question-submit-broadcast`
(`.../SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`, call, which enqueues
onto the live-channel publish queue rather than publishing inline, exactly once per submit: the
approved branch or the pending-count branch),
`session-question-moderation-broadcast` (`.../UseCases/Moderate/ModerateQuestionHandler.cs`, call) and `session-question-upvote-broadcast`
(`.../DomainEventHandlers/SessionQuestionUpvoteChangedHandler.cs`, call); the poll-results
broadcast `livepoll-results-broadcast`
(`.../LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs`, call); and the
cross-host cache eviction `bookmark-cache-evict-broadcast`
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Caching/BookmarkCacheEvictionProcessor.cs`, call, a hosted processor that drains the signal the domain-event handler raises); and the
question-asked points award `session-question-points-award`, which runs after the question's transaction
commits so a failed award never fails the committed question
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Points/DomainEventHandlers/SessionQuestionSubmittedPointsHandler.cs`, call). The two ADC Conference sites share the speaker-list eviction operation name
`speaker-cache-evict`. One is raised after a user deletion anonymizes and unlinks that user's
speakers, so a broker fault cannot fail an erasure that has already been saved
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Users/IntegrationEventHandlers/UserDeletedSpeakerErasureHandler.cs`, after `SaveChangesAsync`). The other is raised after a registering user is linked to a
matching speaker, right after the save that commits the link together with its `SpeakerLinkedToUser`
outbox row
(`.../Users/IntegrationEventHandlers/UserRegisteredHandler.cs`, the operation name, after `SaveChangesAsync`, the outbox note). The Store five are a checkout display label, `checkout-customer-name`, resolved by the
checkout preflight outside the transaction so an unreachable Identity leaves the name null instead of
failing an otherwise valid checkout
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/ShoppingCarts/UseCases/CheckOut/CheckOutPreflight.cs`, the operation name, the outside-the-transaction reasoning);
two inventory label fetches sharing the operation name `inventory-catalog-labels`, so a Catalog service
that drops out leaves rows with whatever labels they had
(`.../Inventory/UseCases/Create/CreateInventoryItemHandler.cs`, the operation name, `.../Inventory/UseCases/BulkSet/BulkSetInventoryHandler.cs`, the operation name);
the post-save eviction broadcast
`review-anonymize-cache-evict-broadcast` raised after a customer erasure anonymizes reviews, where a
broker fault must not fail an erasure that has already committed
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Reviews/IntegrationEventHandlers/CustomerErasedHandler.cs`, call, after `SaveChangesAsync`);
and the post-save eviction broadcast `stock-availability-cache-evict-broadcast`, raised after Catalog
stores the per-variant availability that Sales announces and only when something a shopper sees
changed, where a page that stays stale until its cache entry expires is not worth failing the message
for
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/IntegrationEventHandlers/StockAvailabilityChangedHandler.cs`, `HandleScopedAsync`, after `SaveChangesAsync`). Three of those five are pre-commit reads
rather than post-commit follow-ups (the preflight lookup; the create fetch, which runs before
`SaveChangesAsync` on both the create path (`PersistAsync`) and the restore path (`RestoreAsync`) of
`CreateInventoryItemHandler.cs`; and the bulk fetch before `SaveChangesAsync`
at `BulkSetInventoryHandler.cs`): the
contract is about what a failure is allowed to do to the caller, not about where in the handler the
work sits. The framework's first site is its post-sign-in password rehash, `password-rehash`, which
runs after the tokens are issued so a concurrency conflict or a dropped connection is swallowed by the
helper and cannot fail a sign-in that has already succeeded
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`, call at
`AuthenticationServiceBase.Login.cs`, invoked after token issuance). A refused
invariant never reaches the swallow: the action logs `PasswordRehashRejected`
and returns normally, with no Warning from the helper and no `besteffort.dispatch.failed` increment
(`AuthenticationServiceBase.Login.cs`), and the method's remark says the same, separating
that path from "any other failure", which is logged and counted through the helper. The second is its own
multi-tag eviction helper, `OutputCacheEvictionExtensions.TryEvictTagsAsync`, whose operation name is
the constant prefix `output-cache-evict:` plus the tag being evicted
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionExtensions.cs`). No consumer calls it directly: each `[EvictOutputCache]` filter attribute instance calls
it with its own tags that the request has not yet evicted, so each tag is evicted at most once per
request (`.../Caching/EvictOutputCacheAttribute.cs`; the attribute allows
multiple instances), logging through `ILogger<EvictOutputCacheAttribute>`. It
evicts only when the final result status is 2xx on a method other than GET or HEAD, and it does so
before the result executes, so before the response body is written.
Store Catalog applies
that attribute at class level on seven controllers, each naming fixed low-cardinality cache tags,
and every one of them evicts `catalog:products` and `catalog:categories` together:
`Controllers/CategoriesController.cs`, `ProductsController.cs`, `ProductVariantsController.cs`,
`ProductImagesController.cs`, `ReviewsController.cs`, `ReviewModerationController.cs` and
`ProductAttributesController.cs`. Three actions add a method-level instance naming
`catalog:product-images`, the tag carried by the image blobs alone
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Caching/CatalogCacheTags.cs`):
product delete (`ProductsController.cs`), image upload (`ProductImagesController.cs`) and
image delete. That tag is not among the class-level ones, so a successful request to one of
those three makes two `TryEvictTagsAsync` calls, and every other successful write makes one. ADC
Conference applies the attribute on seventeen controllers: fifteen at class level (for example
`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionsController.cs`),
two of which add a method-level instance on their delete action naming the session and speaker tags
(`.../Categories/CategoryItemsController.cs` and `.../Categories/ConferenceCategoriesController.cs`),
and two at method level only (`.../Events/EventsController.cs`, `.../Events/EventLifecycleController.cs`).

Five prefix or tag evictions of cached query results and cached responses inside the framework
swallow their failure by hand: one in the output-cache eviction handler, two in the caching command decorator and two in
`EntityCacheInvalidator`. The count is of eviction attempts, not catch blocks. They are not the only
hand-rolled best-effort catch-alls there: the session-cookie revoke
(`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/CookieSessionEnder.cs`), the
in-process publish of committed outbox rows
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessEventBus.cs`), native push
delivery
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommandHandler.cs`)
and the distributed-lock release
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Concurrency/RedisDistributedLock.cs`) each
suppress CA1031 and log without the helper. Other cache removals, of other data or
of a single entry, have their own filtered swallows, which need no suppression: the feature-flag override snapshot
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/FeatureFlags/FeatureFlagAdministrationService.cs`, `InvalidateAsync`),
the deleted-user marker cleared by an unlock
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Administration/UserAdministrationServiceBase.cs`, `ClearMarkerAsync`)
and the two-level cache's own self-heal, which drops an entry it could not read, a cached query result
included
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs`, `SelfHealAsync`).
These are examples: this record does not inventory the swallows outside those prefix and tag
evictions. The framework's own
`OutputCacheEvictionHandler` hand-rolls the same swallow-log-count shape against
`cache.eviction.failed` on the `MMCA.Common.OutputCache` meter
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionHandler.cs`): it is
the one non-reuse of this helper that another record documents. The rationale ADR-026 first recorded for it
(`026-caching-strategy.md`) does not match source, and ADR-026 has since withdrawn it itself
(its Status note at `026-caching-strategy.md` and its Revision (2026-11-23) item 6), naming the dedicated eviction-failure counter, not a missing reference, as what keeps
the handler apart. That first rationale said the API package cannot reach `BestEffort` without either
a layer-crossing reference or a duplicated meter name; yet the same package's `TryEvictTagsAsync`
imports `MMCA.Common.Application.Services.Resilience` and calls `BestEffort.ExecuteAsync` on the
helper's own meter, with no meter name restated
(`.../Caching/OutputCacheEvictionExtensions.cs`), the allowed API-to-Application
direction. What the handler does differently is observable: it counts per tag on
`cache.eviction.failed`, tagged `cache_tag` (`.../Caching/OutputCacheMetrics.cs`), rather than
on the `operation`-tagged `besteffort.dispatch.failed`; it rethrows every `OperationCanceledException`
(`OutputCacheEvictionHandler.cs`), where the helper rethrows only the caller's own cancellation and
swallows any other (`BestEffort.cs`); and it logs a Debug line on each successful eviction
(`OutputCacheEvictionHandler.cs`).

Two more are in the caching command decorator, in the same Application package as the helper.
It hand-rolls the post-commit invalidation of an `ICacheInvalidating` command's prefix
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/CachingCommandDecorator.cs`)
and a delayed second invalidation, each a `CA1031`-suppressed catch-all that logs a
Warning, counts no metric and passes `CancellationToken.None`. The second runs
as a follow-up task assigned and not awaited by the decorator, the detached shape this
record's awaited rule rejects. The helper's own summary names the decorator as its model for passing
`CancellationToken.None` (`BestEffort.cs`), and no reason for not reusing the helper is
recorded in source or in any record. The immediate attempt has one further branch: an
`ArgumentException`, a prefix the cache rejects because it does not end at a `:` boundary, is a bug in
the command, so it is logged at **Error**, swallowed, and gets no follow-up
(`LogMisconfiguredCachePrefix`).

The last two are in `EntityCacheInvalidator`, which evicts one entity's cached reads for code that runs
outside the command pipeline, such as an integration-event consumer or a scheduled job
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/EntityCacheInvalidator.cs`). It
has the decorator's two-pass shape: an immediate eviction and a delayed, detached second one
(`ReInvalidateAfterDelayAsync`), each a `CA1031`-suppressed catch-all that logs a Warning and counts no
metric. The immediate eviction runs under the caller's token and rethrows only the caller's own
cancellation, the same rule as the helper's; the delayed one passes `CancellationToken.None`. It has no counterpart
to the decorator's Error branch: every other failure of the immediate eviction is a Warning, and the
follow-up is still scheduled. Its
remarks say it is best effort as the decorator is, and give no reason for not reusing the helper.

Store's `AddVariantHandler` used to be the second hand-rolled case, and it now shows what the contract
says to do when a side effect is too important to swallow: stop swallowing it. It no longer catches
anything and no longer publishes inline. After `SaveChangesAsync` populates the database-generated
`ProductVariantId`, it schedules a durable ADR-114 internal
command, `PublishProductVariantChangedInternalCommand`, carrying the `ProductId` and that
`ProductVariantId`, with `CancellationToken.None` so the follow-up outlives a caller
that has walked away
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/UseCases/AddVariant/AddVariantHandler.cs`).
The command is `ITransactional` (`AddVariantCommand.cs`), so the scheduler only enrolls the row and
the transactional pipeline saves it just before the commit: the row commits with the variant
(`AddVariantHandler.cs`).
The scheduled row is the durable record, so a broker fault retries with backoff instead of stranding the
variant without inventory; an inline publish left a window in which a crash between the commit and the
publish lost the event outright, and the outbox could not help because the row only lands there once
`PublishAsync` has been reached. What survives is much narrower: only a failure to write the row itself
loses the event. That failure arrives as a `Result`, not an exception, and is still isolated from the
caller's outcome (the variant is committed, and a client retry with a null SKU would create a duplicate),
and it is still logged at **Error** with both ids, because it is the case where an admin has to create
the inventory record by hand (the `[LoggerMessage]`).

## Rationale
- **One policy beats four local leniencies.** Each feature record is still right about its own
  degradation; what they could not each decide is the shape of the swallow. A single helper fixes
  severity, cardinality and the cancellation rule once, so a new post-commit side effect inherits them
  instead of re-litigating them.
- **A swallowed failure has to be countable.** A Warning in a log nobody reads is how a side effect
  quietly stops working for weeks. The counter turns "the broadcast has been failing since Tuesday"
  into a question a dashboard can answer, which is the only thing that makes swallowing defensible.
- **Cancellation is not a failure.** Swallowing it would turn an orderly shutdown into a burst of
  spurious warnings and a metric spike, and would let a stopping host keep doing work it was told to
  stop. Rethrowing keeps shutdown a shutdown.
- **Awaiting keeps the failure attributable.** A detached task would still fail, just later, off the
  request's context and without the logger scope that names what it was doing.
- **Fixing the severity at Warning is a filter, not a limitation.** A swallow that genuinely deserves
  Error, with ids an operator must act on, is evidence the work is not best-effort. `AddVariantHandler`
  was exactly that case, and the answer was to make the work durable rather than to keep it outside the
  helper: the publish became a scheduled internal command, and only the narrow failure to record that
  command still logs at Error.

## Trade-offs
- **Nothing gates use of the helper.** There is no fitness rule or architecture test that fails a
  build for a hand-rolled `catch (Exception)` that should have been a `BestEffort` call. The one
  analyzer in the area at error severity, CA1031, stays there in the shared baseline (the global
  default at `MMCA.Common/.editorconfig`), so a bare catch-all needs a suppression; the reason
  that suppression should carry is a convention written in the baseline's comment
  (`MMCA.Common/.editorconfig`), not something any gate checks. CA1031 does not flag a
  filtered catch such as `catch (Exception ex) when (...)`, so that form needs no suppression at all
  (`OutputCacheEvictionHandler.cs`). Sonar S2221 (catch specific exceptions) is set only to
  suggestion (`MMCA.Common/.editorconfig`). Neither steers anyone to the helper; the helper is a
  convention backed by review. The only inventory is a search, which is how the sixteen call sites
  and the five hand-rolled prefix and tag eviction swallows above were enumerated.
- **The Warning carries the operation name and the exception, nothing else.** No entity id, no
  correlation payload beyond the ambient scope. `SubmitQuestionHandler` records that cost explicitly:
  the question id is one log line earlier, not in the best-effort warning
  (`.../Submit/SubmitQuestionHandler.cs`).
- **The counter is failure-only and alerts on nothing.** A healthy system emits zero, and zero is
  indistinguishable from a host that never wired the meter. ADR-041 puts it in exactly that gap
  (`041-observability-and-telemetry.md`).
- **The meter name is a duplicated literal.** `MMCA.Common.Aspire` subscribes it by string because that
  package has no reference to Application (`BestEffort.cs`, `Extensions.Telemetry.cs`), so a
  rename has to move in two places. A rename that moves only one fails the build rather than silently
  dropping the export: `FrameworkMeterExportTests` collects every `MeterName` constant and static
  `Meter` across the `MMCA.Common.*` assemblies and requires that set and `FrameworkMeterNames` to
  contain each other
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Telemetry/FrameworkMeterExportTests.cs`).
- **A swallow is still a loss.** The helper decides that the caller does not see the failure; it does
  not make the side effect happen. A cache entry heals on its own TTL, but a lost broadcast never
  replays, and callers whose loss is unrecoverable have to say so themselves.
- **Two "best effort" counters exist.** `cache.eviction.failed` and `besteffort.dispatch.failed` count
  the same shape of event on different meters, one per the ADR-026 non-reuse and one from this helper,
  so an operator asking "what is silently failing" has two places to look.

## Revision (2026-10-01)
No decision or rationale changed; the adoption inventory and several statements about it are
corrected. Adoption is twelve call sites, not eleven: Store's inventory set path is a fifth Store site,
a third `inventory-catalog-labels` fetch
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Inventory/UseCases/Set/AdjustInventoryHandler.cs`).
The `checkout-customer-name` call lives in the checkout preflight, not the handler
(`.../ShoppingCarts/UseCases/CheckOut/CheckOutPreflight.cs`). Four of the five Store sites are
pre-commit reads, not two. Only the ADC submit and moderation broadcasts take the token parameter's
default; the two domain-event handlers pass their own token
(`.../SessionQuestionUpvoteChangedHandler.cs`, `.../LivePollVoteChangedHandler.cs`) and the
bookmark eviction processor passes its `stoppingToken` (`.../BookmarkCacheEvictionProcessor.cs`). Store Catalog reaches `TryEvictTagsAsync` from
seven controllers, three of them evicting two tags at once (`CategoriesController.cs`). The
`AddVariantHandler` schedule runs inside the `ITransactional` command and commits with the variant
rather than after the commit (`AddVariantHandler.cs`). Citations refreshed: the meter
subscription (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`),
`SubmitQuestionHandler`, `AddVariantHandler`, the controller lines, and the ADR-024, ADR-026 and
ADR-041 cross-references.

## Revision (2026-10-06)
No decision or rationale changed; the adoption inventory is corrected again.
- Adoption is thirteen call sites, not twelve: ADC adds the question-asked points award,
  `session-question-points-award`
  (`.../Points/DomainEventHandlers/SessionQuestionSubmittedPointsHandler.cs`, call),
  which passes its own `cancellationToken`, so three ADC domain-event handlers do, not two.
- All seven Store Catalog controllers now evict `catalog:products` and `catalog:categories` together;
  none evicts `catalog:products` alone (`ReviewsController.cs`).
- The hand-rolled `OutputCacheEvictionHandler` paragraph no longer claims the code itself documents
  the non-reuse: the handler's comment justifies only the broad catch (`OutputCacheEvictionHandler.cs`).
- The code references in this ADR were re-checked against the
  source.

## Revision (2026-10-07)
Re-verified against current source. No decision, rationale or adoption count changed.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. No decision or adoption count changed; this record stops relying on one
ADR-026 rationale that source contradicts, one call-site description is corrected.
1. The hand-rolled `OutputCacheEvictionHandler` paragraph no longer leans on ADR-026's stated reason
   that the API package cannot reach `BestEffort` without either a layer-crossing reference or a
   duplicated meter name: the same package's `TryEvictTagsAsync` already imports
   `MMCA.Common.Application.Services` and calls the helper on its own meter
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionExtensions.cs`), so both halves fail and the "worse coupling" conclusion with them. The handler still
   hand-rolls its swallow; the paragraph now lists what it does differently with no rationale attached:
   its `cache_tag`-tagged `cache.eviction.failed` counter (`.../Caching/OutputCacheMetrics.cs`),
   rethrowing every cancellation (`.../Caching/OutputCacheEvictionHandler.cs`) and a Debug line on
   success.
2. The submit broadcast enqueues onto the live-channel publish queue from one of two mutually exclusive
   branches, once per submit: approved
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`)
   or pending count.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. No decision or rationale changed; the adoption inventory grows by two call
sites, the `CancellationToken.None` bullet names both framework callers.
1. Adoption is fifteen call sites, not thirteen: eight in ADC, five in Store and two in the framework.
   ADC Conference adds `speaker-cache-evict`, raised after the user-deletion speaker erasure saves and
   passing the handler's own token
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Users/IntegrationEventHandlers/UserDeletedSpeakerErasureHandler.cs`, `SaveChangesAsync`). The framework adds the post-sign-in password rehash,
   `password-rehash`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`, call).
2. The rehash passes `CancellationToken.None` explicitly, so the Decision's post-commit bullet now
   names it beside the eviction helper (`AuthenticationServiceBase.cs`, reasoning),
   and lists the Conference handler among the callers that pass their own token.
3. The code references in this ADR were re-checked against the source.
4. The `CancellationToken.None` bullet now says the four handler sites that keep their own token are
   post-commit work with no recorded reason, and the password-rehash paragraph separates the
   refused-invariant path, which is logged as `PasswordRehashRejected` without reaching the helper's
   swallow or counter (`AuthenticationServiceBase.cs`).

## Revision (2026-10-28)
Re-verified against current source. No decision, rationale or adoption count changed; the moderation broadcast
still takes the token parameter's default, the checkout name lookup still leaves the name null on an
unreachable Identity, and all seven Store Catalog controllers still evict both catalog tags.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. No decision or rationale changed: the helper's Warning, counter,
cancellation rule and argument checks read as before, the Store set and bulk-set label fetches still run
before their saves, and all seven Store Catalog controllers still evict both catalog tags. The adoption
inventory grows by one, the eviction path is described as source has it, and one stale contradiction is
withdrawn.
1. Adoption is sixteen call sites, not fifteen: nine in ADC, five in Store and two in the framework.
   ADC Conference adds a second `speaker-cache-evict`, raised after a registering user is linked to a
   matching speaker
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Users/IntegrationEventHandlers/UserRegisteredHandler.cs`, operation name, `SaveChangesAsync`). It passes its own `cancellationToken` with no recorded reason, so the Decision's post-commit bullet now counts five handlers
   that keep their own token, not four.
2. The Store Catalog controllers no longer call `TryEvictTagsAsync` themselves. Each carries a
   class-level `[EvictOutputCache(...)]` naming both catalog tags, and the framework attribute calls
   the helper with the tags the request has not yet evicted, gated on a final 2xx status for a
   non-GET, non-HEAD request and run before the result executes
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/EvictOutputCacheAttribute.cs`); with a single class-level instance per controller and no
   method-level one, that is one call per Store request (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ProductsController.cs`
   and the six peers).
3. The password-rehash paragraph drops its claim that the method's remark contradicts the rejected
   path: the remark now says a refused invariant is logged as `PasswordRehashRejected` and returns,
   and only any other failure is logged and counted through the helper
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`).
4. The "Nothing gates use of the helper" trade-off now names CA1031, which stays at error severity
   in the shared analyzer baseline (`MMCA.Common/.editorconfig`) and so forces some suppression
   on a bare catch-all, with the reason it should carry left to the baseline's comment convention, and Sonar S2221 at suggestion severity; neither points anyone at
   `BestEffort`.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. No decision changed: the helper's Warning, counter, cancellation rule and
argument checks read as before, and all seven Store Catalog controllers still evict both catalog tags through
a class-level attribute with no direct `TryEvictTagsAsync` caller in any consumer. The adoption inventory
shrinks by one, two hand-rolled framework swallows are recorded, two statements about other records and about
the meter literal are corrected, and the helper changed folders.
1. Adoption is fifteen call sites, not sixteen: nine in ADC, four in Store and two in the framework
   (Helpdesk has none). The Store inventory set handler no longer fetches catalog labels, so two
   `inventory-catalog-labels` sites remain
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Inventory/UseCases/Create/CreateInventoryItemHandler.cs`, `.../Inventory/UseCases/BulkSet/BulkSetInventoryHandler.cs`), and three of the four Store
   sites are pre-commit reads, not four of five. The create fetch also runs on the restore path,
   before `SaveChangesAsync` (`CreateInventoryItemHandler.cs`). The Revision (2026-11-23)
   statement that "the Store set and bulk-set label fetches still run before their saves" no longer
   holds for a set fetch.
2. Store's review-anonymization handler passes its own `cancellationToken` after its save
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Reviews/IntegrationEventHandlers/CustomerErasedHandler.cs`, save) with no recorded reason, so the Decision's post-commit bullet counts six handlers
   that keep their own token, not five.
3. The caching command decorator hand-rolls two post-commit swallows beside the eviction handler
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/CachingCommandDecorator.cs`), the second as a follow-up not awaited by the decorator, so the framework
   holds three hand-rolled cache-eviction swallows, not one; the paragraph and the inventory
   trade-off now say so, and the paragraph names other hand-rolled best-effort catch-alls outside
   cache eviction that this record does not inventory (`CookieSessionEnder.cs`, `InProcessEventBus.cs`, `DeliverPushNotificationPageInternalCommandHandler.cs`, `RedisDistributedLock.cs`).
4. ADR-026 has withdrawn its own non-reuse reason for the eviction handler
   (`026-caching-strategy.md`); this record now cites that withdrawal instead of
   describing the reason as still recorded there.
5. The registering-user speaker eviction is not followed by a back-link publish: the
   `SpeakerLinkedToUser` outbox row commits in the same save before the call
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Users/IntegrationEventHandlers/UserRegisteredHandler.cs`, call).
6. The duplicated meter literal no longer risks a silent export loss: `FrameworkMeterExportTests`
   fails the build when the published meter names and `FrameworkMeterNames` disagree in either
   direction
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Telemetry/FrameworkMeterExportTests.cs`).
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. No decision changed: the helper's Warning, counter, cancellation rule and
adoption count read as before, and the password rehash still runs through the helper after token issuance with
`CancellationToken.None`. One record leaves the list of local leniencies, and the authentication service was
split into partial files.
1. ADR-091 is no longer a best-effort swallow. Its forgot-password send runs as a retried internal
   command and is not wrapped, so a failed send propagates and the row is retried with backoff
   (`091-cache-backed-password-reset.md`; `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs`, no catch in the file). The Context now counts four local leniencies, not five, and names ADR-091
   as the durable alternative to swallowing; the Rationale bullet and the Related entry follow.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. No decision or rationale changed: the helper's Warning, counter,
cancellation rule and argument checks read as before, adoption is still fifteen call sites, and all seven
Store Catalog controllers still evict both catalog tags through a class-level attribute. The attribute's
consumer use is described more fully.
1. Three Store Catalog actions carry a method-level `[EvictOutputCache(CatalogCacheTags.ProductImages)]`
   beside the class-level instance: product delete
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ProductsController.cs`),
   image upload and image delete (`.../Controllers/ProductImagesController.cs`). The tag
   `catalog:product-images` (`.../MMCA.Store.Catalog.Shared/Caching/CatalogCacheTags.cs`) is not a
   class-level one, so a successful request to one of them makes two `TryEvictTagsAsync` calls
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/EvictOutputCacheAttribute.cs`). The Revision (2026-11-23) statement that no method-level instance exists, "one call per
   Store request", no longer holds for those three; each tag is still evicted at most once per request.
2. ADC Conference is recorded as an adopter of the attribute, on seventeen controllers: fifteen at
   class level and two at method level only
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/EventsController.cs`, `.../Events/EventLifecycleController.cs`). This adds no call site to the count, because every use
   reaches the helper through the framework's own `TryEvictTagsAsync`.
3. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. No decision or rationale changed: the helper's Warning, counter and
cancellation rule read as before, and all seven Store Catalog controllers still evict both catalog tags
through a class-level attribute. The adoption inventory grows by one, the hand-rolled eviction inventory
grows by two and states its scope, and two descriptions are corrected.
1. Adoption is sixteen call sites, not fifteen: nine in ADC, five in Store and two in the framework
   (Helpdesk has none). Store Catalog adds `stock-availability-cache-evict-broadcast`, raised after the
   handler saves the availability Sales announced and only when a visible value changed
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/IntegrationEventHandlers/StockAvailabilityChangedHandler.cs`, `HandleScopedAsync`). Three of the five Store sites are pre-commit
   reads.
2. That handler passes its own `cancellationToken` after its save with no recorded reason, so the
   Decision's post-commit bullet counts seven handlers that keep their own token, not six.
3. `EntityCacheInvalidator` hand-rolls two more swallows, an immediate eviction and a delayed one
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/EntityCacheInvalidator.cs`,
   `InvalidateAsync` and `ReInvalidateAfterDelayAsync`), so the count is five, not three. The count now
   covers attempts to evict cached query results or responses by prefix or by tag only; swallowed
   removals of other data or of a single entry
   (`FeatureFlagAdministrationService.cs`, `UserAdministrationServiceBase.cs`, `HybridCacheService.cs`)
   are named as examples and not inventoried. The caching command decorator's Error-level branch for a
   prefix the cache rejects, which `EntityCacheInvalidator` does not have, is now described
   (`CachingCommandDecorator.cs`, `InvalidateAsync`).
4. The create-path label fetch no longer precedes a `base.PersistAsync` call: the `PersistAsync` override
   stamps the labels, adds the row, announces availability and then saves. With no transaction open, the
   scheduler behind the announcement already saves the row together with its internal command
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandScheduler.cs`, `ScheduleCoreAsync`), and the labels are stamped before either save
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Inventory/UseCases/Create/CreateInventoryItemHandler.cs`). The fetch is still pre-commit.
5. Two of the fifteen ADC Conference controllers with a class-level `[EvictOutputCache]` add a
   method-level instance, not one: `ConferenceCategoriesController` does so on `DeleteAsync`, as
   `CategoryItemsController` does
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Categories/ConferenceCategoriesController.cs`).

## Related
[ADR-024](024-push-notifications.md) (push delivery failure is non-fatal and recorded rather than
raised, one of the local leniencies this policy generalizes),
[ADR-026](026-caching-strategy.md) (eviction is best-effort, and its `OutputCacheEvictionHandler` is
the one non-reuse of this helper another record documents, though ADR-026 has withdrawn its first reason),
[ADR-041](041-observability-and-telemetry.md) (records `besteffort.dispatch.failed`, its meter, and
that it is wired to no alert),
[ADR-054](054-saga-compensation-and-reconciliation.md) (compensation is best-effort per line, and its
one hand-rolled swallow is the same question answered locally),
[ADR-076](076-data-subject-export.md) (per-section degradation makes an incomplete package the
contract rather than a failure),
[ADR-091](091-cache-backed-password-reset.md) (the reset email runs as a retried internal command
and a failed send propagates, so it is not a swallow but the durable alternative to one),
[ADR-114](114-internal-commands-durable-job-queue.md) (the durable queue `AddVariantHandler` now
schedules onto, the alternative to swallowing a side effect whose loss is unrecoverable).
