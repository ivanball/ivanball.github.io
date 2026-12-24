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
refreshed.

## Context
A command that has already committed often has follow-up work attached to it: evict the output-cache
entries the write invalidated, broadcast the new state to a live channel, send the notification the
user is waiting for. That work can fail on its own, and when it does the question is not whether to
retry but what the failure is allowed to do to the caller. Turning it into an exception would roll
back, retry or 500 an operation whose real work already succeeded.

Four records each answer that question locally, for their own feature, and each answer is right:
ADR-024 makes a push delivery failure non-fatal per page and records `MarkAsFailed` instead
(`024-push-notifications.md:120-130`), ADR-026 makes cross-service cache eviction best-effort so a broken
eviction store cannot dead-letter a coherence hint, ADR-076 degrades a data-subject export per section
rather than failing the package (`076-data-subject-export.md:124-131`), and ADR-054 makes compensation
best-effort per order line (`054-saga-compensation-and-reconciliation.md:346-355`). ADR-091 is not a
swallow: its forgot-password send runs as a retried internal command and is not wrapped, so a failed
send propagates and the row is retried with backoff (`091-cache-backed-password-reset.md:147-149`;
`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs:136`,
no catch around it), the durable alternative to swallowing. What none of the four decides is the **policy**:
which failures may be swallowed at all, at what severity, whether cancellation counts as one of them,
and how a swallow is made visible to somebody who is not reading the log. Answered per call site, that
produces a repo full of hand-rolled `catch (Exception)` blocks, each choosing its own severity, its
own treatment of cancellation and its own decision to count nothing. ADR-041 records the counter this
record's helper emits and notes that it is wired to no alert (`041-observability-and-telemetry.md:387-396`,
`:414-417`), but it records the instrument, not the contract behind it.

## Decision
One framework helper defines the contract, and a swallow that does not go through it is a deliberate,
documented exception.

- **`BestEffort.ExecuteAsync(operation, logger, action, cancellationToken = default)`**, a static
  helper in the Application layer
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs:45-49`), runs the side
  effect and absorbs its failure.
- **The action is awaited, not fire-and-forget.** The helper awaits `action(cancellationToken)`
  (`:57`), so the side effect completes (or fails) before the caller continues; nothing is left as an
  orphan task racing the response.
- **A failure produces exactly one Warning.** `BestEffortLog.DispatchFailed` is a source-generated
  `[LoggerMessage]` at `Warning` (`:83-86`) reading "Best-effort operation '{Operation}' failed and
  was swallowed; the caller's outcome is unaffected" (`:85`), with the exception attached. The catch
  is deliberately broad, with the reason written into the code: the whole contract is that nothing the
  side effect throws reaches the caller (`:65-73`).
- **A failure produces exactly one metric increment.** `besteffort.dispatch.failed` is a `Counter<long>`
  on its own meter, `MMCA.Common.BestEffort` (`:104`, instrument at `:109-112`), incremented with an
  `operation` tag (`:116-117`). It is a meter of its own rather than a counter folded into
  `MMCA.Common.Cqrs`, because best-effort dispatch is not part of the CQRS pipeline and an operator can
  drop or keep it independently of the RED metrics (`:95-98`). The Aspire service defaults subscribe it:
  the name is listed in `FrameworkMeterNames`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:67`), which is passed to
  `AddMeter` (`:353`).
- **The operation name is a low-cardinality constant.** It becomes a metric tag (`:21-22`), so call sites
  pass a `const` or a fixed prefix plus a value from a small fixed set. A blank name throws
  `ArgumentException` and a null logger or action throws `ArgumentNullException` (`:51-53`): the helper
  swallows the side effect's failures, never its own caller's bugs.
- **Cancellation is not swallowed.** An `OperationCanceledException` raised while the caller's own
  token is cancelled is rethrown (`:59-63`), so a host shutdown or an abandoned request unwinds
  promptly instead of being recorded as a spurious side-effect failure. A cancellation that is not the
  caller's (an inner timeout) is a genuine failure of the side effect and is swallowed like any other.
- **Post-commit work passes `CancellationToken.None` on purpose.** The write has committed, so its
  follow-up must outlive a caller that has already walked away: the framework's own output-cache
  eviction helper passes it explicitly
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionExtensions.cs:78-92`,
  the token at `:90`), and so does the framework's post-sign-in password rehash, because the sign-in
  is complete and an abandoned request must not surface a cancellation from it
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs:273`, the
  reasoning at `:237-238`); the ADC submit and moderation broadcasts take the parameter's default for
  the same reason (`.../SubmitQuestionHandler.cs:207-210`, the call closing at `:243`, and
  `.../ModerateQuestionHandler.cs:146`, the call closing at `:163` with no token argument), while
  the three ADC domain-event handlers pass their own `cancellationToken` (`.../SessionQuestionUpvoteChangedHandler.cs:94`,
  `.../LivePollVoteChangedHandler.cs:87` and `.../SessionQuestionSubmittedPointsHandler.cs:101`), as
  do the two ADC Conference integration-event handlers (`.../UserDeletedSpeakerErasureHandler.cs:106`
  and `.../UserRegisteredHandler.cs:130`) and Store's review-anonymization handler
  (`.../Reviews/IntegrationEventHandlers/CustomerErasedHandler.cs:118`), and the hosted bookmark
  eviction processor passes its `stoppingToken` (`.../Caching/BookmarkCacheEvictionProcessor.cs:77`),
  as does the live-channel drain worker (`.../Live/LiveChannelPublishProcessor.cs:98`, passed on to
  the helper at `:146`).
  Those six handlers are post-commit work too (the Conference handlers save at
  `.../UserDeletedSpeakerErasureHandler.cs:97` and `.../UserRegisteredHandler.cs:121`, the Store
  handler at `CustomerErasedHandler.cs:101`, before their calls), and none records a reason for
  keeping its own token, so this rule is followed by the framework sites and the two ADC broadcasts,
  not by every post-commit caller.
- **The contract is pinned by tests.** `BestEffortTests` covers the transparent success path, token
  passthrough, one-Warning-per-failure, the `operation`-tagged increment observed through a
  `MeterListener`, the rethrow of the caller's cancellation, the swallow of a non-caller cancellation,
  and argument validation
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Services/Resilience/BestEffortTests.cs:15-169`).

Adoption today is **fifteen call sites**: nine in ADC (seven in Engagement, two in Conference), four
in Store, and two in the framework (its own eviction helper and the post-sign-in password rehash). The
ADC Engagement seven are the
live-channel drain worker, whose operation name is the prefix `live-channel-publish:` plus the work
item's event name and whose own catch turns the rethrown cancellation into a quiet stop
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs:49`,
`:133`, `:102`); three session-question broadcasts, `session-question-submit-broadcast`
(`.../SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs:43`, call at `:216`, which enqueues
onto the live-channel publish queue rather than publishing inline, exactly once per submit: the
approved branch at `:227-228` or the pending-count branch at `:238-239`),
`session-question-moderation-broadcast` (`.../UseCases/Moderate/ModerateQuestionHandler.cs:31`, call at
`:146`) and `session-question-upvote-broadcast`
(`.../DomainEventHandlers/SessionQuestionUpvoteChangedHandler.cs:46`, call at `:53`); the poll-results
broadcast `livepoll-results-broadcast`
(`.../LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs:44`, call at `:51`); and the
cross-host cache eviction `bookmark-cache-evict-broadcast`
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Caching/BookmarkCacheEvictionProcessor.cs:49`,
call at `:62-77`, a hosted processor that drains the signal the domain-event handler raises); and the
question-asked points award `session-question-points-award`, which runs after the question's transaction
commits so a failed award never fails the committed question
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Points/DomainEventHandlers/SessionQuestionSubmittedPointsHandler.cs:58`,
call at `:81-101`). The two ADC Conference sites share the speaker-list eviction operation name
`speaker-cache-evict`. One is raised after a user deletion anonymizes and unlinks that user's
speakers, so a broker fault cannot fail an erasure that has already been saved
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Users/IntegrationEventHandlers/UserDeletedSpeakerErasureHandler.cs:100-106`,
after `SaveChangesAsync` at `:97`). The other is raised after a registering user is linked to a
matching speaker, right after the save that commits the link together with its `SpeakerLinkedToUser`
outbox row
(`.../Users/IntegrationEventHandlers/UserRegisteredHandler.cs:124-130`, the operation name at `:125`,
after `SaveChangesAsync` at `:121`, the outbox note at `:116`). The Store four are a checkout display label, `checkout-customer-name`, resolved by the
checkout preflight outside the transaction so an unreachable Identity leaves the name null instead of
failing an otherwise valid checkout
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/ShoppingCarts/UseCases/CheckOut/CheckOutPreflight.cs:63-73`,
the operation name at `:64`, the outside-the-transaction reasoning at `:19-29`);
two inventory label fetches sharing the operation name `inventory-catalog-labels`, so a Catalog service
that drops out leaves rows with whatever labels they had
(`.../Inventory/UseCases/Create/CreateInventoryItemHandler.cs:168-180`, the operation name at `:169`,
and `.../Inventory/UseCases/BulkSet/BulkSetInventoryHandler.cs:85-96`, the operation name at `:86`);
and the post-save eviction broadcast
`review-anonymize-cache-evict-broadcast` raised after a customer erasure anonymizes reviews, where a
broker fault must not fail an erasure that has already committed
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Reviews/IntegrationEventHandlers/CustomerErasedHandler.cs:65`,
call at `:112-118`, after `SaveChangesAsync` at `:101`). Three of those four are pre-commit reads
rather than post-commit follow-ups (the preflight lookup; the create fetch, which runs before
`base.PersistAsync` on the create path at `CreateInventoryItemHandler.cs:157-158` and before
`SaveChangesAsync` on the restore path at `:110-111`; and the bulk fetch before `SaveChangesAsync`
at `BulkSetInventoryHandler.cs:115`): the
contract is about what a failure is allowed to do to the caller, not about where in the handler the
work sits. The framework's first site is its post-sign-in password rehash, `password-rehash`, which
runs after the tokens are issued so a concurrency conflict or a dropped connection is swallowed by the
helper and cannot fail a sign-in that has already succeeded
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs:81`, call at
`AuthenticationServiceBase.Login.cs:250-273`, invoked after token issuance at `:165`). A refused
invariant never reaches the swallow: the action logs `PasswordRehashRejected`
and returns normally, with no Warning from the helper and no `besteffort.dispatch.failed` increment
(`AuthenticationServiceBase.Login.cs:262-269`), and the method's remark says the same, separating
that path from "any other failure", which is logged and counted through the helper (`:231-239`). The second is its own
multi-tag eviction helper, `OutputCacheEvictionExtensions.TryEvictTagsAsync`, whose operation name is
the constant prefix `output-cache-evict:` plus the tag being evicted
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionExtensions.cs:34`,
`:78-92`). No consumer calls it directly: each `[EvictOutputCache]` filter attribute instance calls
it with its own tags that the request has not yet evicted, so each tag is evicted at most once per
request (`.../Caching/EvictOutputCacheAttribute.cs:114`, `:100-105`, `:30-32`; the attribute allows
multiple instances, `:35`), logging through `ILogger<EvictOutputCacheAttribute>` (`:111-112`). It
evicts only when the final result status is 2xx on a method other than GET or HEAD, and it does so
before the result executes, so before the response body is written (`:80-85`, `:89-96`, `:19-21`).
Store Catalog applies
that attribute at class level on seven controllers, each naming fixed low-cardinality cache tags,
and every one of them evicts `catalog:products` and `catalog:categories` together:
`Controllers/CategoriesController.cs:33`, `ProductsController.cs:46`, `ProductVariantsController.cs:38`,
`ProductImagesController.cs:47`, `ReviewsController.cs:54`, `ReviewModerationController.cs:47` and
`ProductAttributesController.cs:42`. Three actions add a method-level instance naming
`catalog:product-images`, the tag carried by the image blobs alone
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Caching/CatalogCacheTags.cs:27`):
product delete (`ProductsController.cs:149`), image upload (`ProductImagesController.cs:133`) and
image delete (`:152`). That tag is not among the class-level ones, so a successful request to one of
those three makes two `TryEvictTagsAsync` calls, and every other successful write makes one. ADC
Conference applies the attribute on seventeen controllers: fifteen at class level (for example
`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionsController.cs:47`),
one of which adds a method-level instance (`.../Categories/CategoryItemsController.cs:64`, `:132`),
and two at method level only (`.../Events/EventsController.cs:158`, `:181`, `:217` and
`.../Events/EventLifecycleController.cs:61`, `:91`, `:127`).

Three cache-eviction swallows inside the framework stay hand-rolled. They are not the only
hand-rolled best-effort catch-alls there: the session-cookie revoke
(`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/CookieSessionEnder.cs:67`), the
in-process publish of committed outbox rows
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessEventBus.cs:187`), native push
delivery
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommandHandler.cs:214`)
and the distributed-lock release
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Concurrency/RedisDistributedLock.cs:124`) each
suppress CA1031 and log without the helper, and this record does not inventory those. The framework's own
`OutputCacheEvictionHandler` hand-rolls the same swallow-log-count shape against
`cache.eviction.failed` on the `MMCA.Common.OutputCache` meter
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionHandler.cs:51-63`): it is
the one non-reuse of this helper that another record documents. The rationale ADR-026 first recorded for it
(`026-caching-strategy.md:695-700`) does not match source, and ADR-026 has since withdrawn it itself
(its Status note at `026-caching-strategy.md:67-68` and its Revision (2026-11-23) item 6 at
`:1283-1292`), naming the dedicated eviction-failure counter, not a missing reference, as what keeps
the handler apart. That first rationale said the API package cannot reach `BestEffort` without either
a layer-crossing reference or a duplicated meter name; yet the same package's `TryEvictTagsAsync`
imports `MMCA.Common.Application.Services.Resilience` and calls `BestEffort.ExecuteAsync` on the
helper's own meter, with no meter name restated
(`.../Caching/OutputCacheEvictionExtensions.cs:7`, `:86-90`), the allowed API-to-Application
direction. What the handler does differently is observable: it counts per tag on
`cache.eviction.failed`, tagged `cache_tag` (`.../Caching/OutputCacheMetrics.cs:30`, `:37`), rather than
on the `operation`-tagged `besteffort.dispatch.failed`; it rethrows every `OperationCanceledException`
(`OutputCacheEvictionHandler.cs:56`), where the helper rethrows only the caller's own cancellation and
swallows any other (`BestEffort.cs:59-63`); and it logs a Debug line on each successful eviction
(`OutputCacheEvictionHandler.cs:54`).

The other two are in the caching command decorator, in the same Application package as the helper.
It hand-rolls the post-commit invalidation of an `ICacheInvalidating` command's prefix
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/CachingCommandDecorator.cs:123-128`)
and a delayed second invalidation (`:150-155`), each a `CA1031`-suppressed catch-all that logs a
Warning, counts no metric and passes `CancellationToken.None` (`:112`, `:147-148`). The second runs
as a follow-up task assigned at `:136` and not awaited by the decorator, the detached shape this
record's awaited rule rejects. The helper's own summary names the decorator as its model for passing
`CancellationToken.None` (`BestEffort.cs:15-16`), and no reason for not reusing the helper is
recorded in source or in any record.

Store's `AddVariantHandler` used to be the second hand-rolled case, and it now shows what the contract
says to do when a side effect is too important to swallow: stop swallowing it. It no longer catches
anything and no longer publishes inline. After `SaveChangesAsync` populates the database-generated
`ProductVariantId`, it schedules a durable ADR-114 internal
command, `PublishProductVariantChangedInternalCommand`, carrying the `ProductId` and that
`ProductVariantId`, with `CancellationToken.None` so the follow-up outlives a caller
that has walked away
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/UseCases/AddVariant/AddVariantHandler.cs:91-94`).
The command is `ITransactional` (`AddVariantCommand.cs:28`), so the scheduler only enrolls the row and
the transactional pipeline saves it just before the commit: the row commits with the variant
(`AddVariantHandler.cs:76`, `:78-81`, `:96-97`).
The scheduled row is the durable record, so a broker fault retries with backoff instead of stranding the
variant without inventory; an inline publish left a window in which a crash between the commit and the
publish lost the event outright, and the outbox could not help because the row only lands there once
`PublishAsync` has been reached. What survives is much narrower: only a failure to write the row itself
loses the event. That failure arrives as a `Result`, not an exception, and is still isolated from the
caller's outcome (the variant is committed, and a client retry with a null SKU would create a duplicate),
and it is still logged at **Error** with both ids, because it is the case where an admin has to create
the inventory record by hand (`:98-99`, the `[LoggerMessage]` at `:109-112`).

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
  default at `MMCA.Common/.editorconfig:314`), so a bare catch-all needs a suppression; the reason
  that suppression should carry is a convention written in the baseline's comment
  (`MMCA.Common/.editorconfig:324-327`), not something any gate checks. CA1031 does not flag a
  filtered catch such as `catch (Exception ex) when (...)`, so that form needs no suppression at all
  (`OutputCacheEvictionHandler.cs:56-59`). Sonar S2221 (catch specific exceptions) is set only to
  suggestion (`MMCA.Common/.editorconfig:499`). Neither steers anyone to the helper; the helper is a
  convention backed by review. The only inventory is a search, which is how the fifteen call sites
  and the three hand-rolled framework cache-eviction swallows above were enumerated.
- **The Warning carries the operation name and the exception, nothing else.** No entity id, no
  correlation payload beyond the ambient scope. `SubmitQuestionHandler` records that cost explicitly:
  the question id is one log line earlier, not in the best-effort warning
  (`.../Submit/SubmitQuestionHandler.cs:210-212`).
- **The counter is failure-only and alerts on nothing.** A healthy system emits zero, and zero is
  indistinguishable from a host that never wired the meter. ADR-041 puts it in exactly that gap
  (`041-observability-and-telemetry.md:414-417`).
- **The meter name is a duplicated literal.** `MMCA.Common.Aspire` subscribes it by string because that
  package has no reference to Application (`BestEffort.cs:92-93`, `Extensions.Telemetry.cs:67`), so a
  rename has to move in two places. A rename that moves only one fails the build rather than silently
  dropping the export: `FrameworkMeterExportTests` collects every `MeterName` constant and static
  `Meter` across the `MMCA.Common.*` assemblies and requires that set and `FrameworkMeterNames` to
  contain each other
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Telemetry/FrameworkMeterExportTests.cs:17-32`).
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
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Inventory/UseCases/Set/AdjustInventoryHandler.cs:66-67`).
The `checkout-customer-name` call lives in the checkout preflight, not the handler
(`.../ShoppingCarts/UseCases/CheckOut/CheckOutPreflight.cs:77-87`). Four of the five Store sites are
pre-commit reads, not two. Only the ADC submit and moderation broadcasts take the token parameter's
default; the two domain-event handlers pass their own token
(`.../SessionQuestionUpvoteChangedHandler.cs:84`, `.../LivePollVoteChangedHandler.cs:83`) and the
bookmark eviction processor passes its `stoppingToken` (`.../BookmarkCacheEvictionProcessor.cs:77`). Store Catalog reaches `TryEvictTagsAsync` from
seven controllers, three of them evicting two tags at once (`CategoriesController.cs:171`). The
`AddVariantHandler` schedule runs inside the `ITransactional` command and commits with the variant
rather than after the commit (`AddVariantHandler.cs:76-79`, `:94-95`). Citations refreshed: the meter
subscription (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:313`),
`SubmitQuestionHandler`, `AddVariantHandler`, the controller lines, and the ADR-024, ADR-026 and
ADR-041 cross-references.

## Revision (2026-10-06)
No decision or rationale changed; the adoption inventory is corrected again.
- Adoption is thirteen call sites, not twelve: ADC adds the question-asked points award,
  `session-question-points-award`
  (`.../Points/DomainEventHandlers/SessionQuestionSubmittedPointsHandler.cs:59`, call at `:82-102`),
  which passes its own `cancellationToken` (`:102`), so three ADC domain-event handlers do, not two.
- All seven Store Catalog controllers now evict `catalog:products` and `catalog:categories` together;
  none evicts `catalog:products` alone (`ReviewsController.cs:324`).
- The hand-rolled `OutputCacheEvictionHandler` paragraph no longer claims the code itself documents
  the non-reuse: the handler's comment justifies only the broad catch (`OutputCacheEvictionHandler.cs:58-59`).
- Anchors re-verified against current source: the ADR-026, ADR-054 and ADR-091 cross-references,
  `AddVariantHandler` and the seven controller lines.

## Revision (2026-10-07)
Re-verified against current source. No decision, rationale or adoption count changed; only anchors
moved.
- Anchors re-verified against current source: the live-channel drain worker's operation-name prefix
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs:46`),
  its `BestEffort.ExecuteAsync` call (`:120-121`) and the quiet-stop catch for the rethrown
  cancellation (`:96-101`); the ADR-024 non-fatal delivery bullet (`024-push-notifications.md:74-77`);
  the ADR-076 per-section degradation section (`076-data-subject-export.md:87-89`); and the ADR-041
  counter record and its failure-only, no-alert paragraph (`041-observability-and-telemetry.md:243-252`,
  `:270-273`).

## Revision (2026-10-21)
Re-verified against current source. No decision or adoption count changed; this record stops relying
on one ADR-026 rationale that source contradicts, one call-site description is corrected, and anchors
moved.
1. The hand-rolled `OutputCacheEvictionHandler` paragraph no longer leans on ADR-026's stated reason
   that the API package cannot reach `BestEffort` without either a layer-crossing reference or a
   duplicated meter name: the same package's `TryEvictTagsAsync` already imports
   `MMCA.Common.Application.Services` and calls the helper on its own meter
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionExtensions.cs:7`,
   `:86-90`), so both halves fail and the "worse coupling" conclusion with them. The handler still
   hand-rolls its swallow; the paragraph now lists what it does differently with no rationale attached:
   its `cache_tag`-tagged `cache.eviction.failed` counter (`.../Caching/OutputCacheMetrics.cs:30`, `:37`),
   rethrowing every cancellation (`.../Caching/OutputCacheEvictionHandler.cs:56`) and a Debug line on
   success (`:54`).
2. The submit broadcast enqueues onto the live-channel publish queue from one of two mutually exclusive
   branches, once per submit: approved
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs:223-224`)
   or pending count (`:238-239`).
3. Anchors re-verified against current source: the Aspire meter subscription
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:314`); the live-channel drain
   worker's prefix, call and quiet-stop catch (`.../Live/LiveChannelPublishProcessor.cs:47`,
   `:125-126`, `:100-105`); `SubmitQuestionHandler` (constant `:42`, call `:212`, token rationale
   `:203-206`, call closing `:241`, cost note `:206-208`); `SessionQuestionUpvoteChangedHandler`
   (`:47`, `:54`, token `:91`); `BestEffortTests.cs:15-169`; the moved controller lines
   (`ProductsController.cs:190`, `ProductVariantsController.cs:212`, `ReviewsController.cs:329`); and
   the ADR-026 (`:614-619`), ADR-041 (`:251-260`, `:278-281`), ADR-054 (`:254-265`) and ADR-091
   (`:86-93`) cross-references.

## Revision (2026-10-26)
Re-verified against current source. No decision or rationale changed; the adoption inventory grows by
two call sites, the `CancellationToken.None` bullet names both framework callers, and anchors moved.
1. Adoption is fifteen call sites, not thirteen: eight in ADC, five in Store and two in the framework.
   ADC Conference adds `speaker-cache-evict`, raised after the user-deletion speaker erasure saves and
   passing the handler's own token
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Users/IntegrationEventHandlers/UserDeletedSpeakerErasureHandler.cs:102-108`,
   `SaveChangesAsync` at `:99`). The framework adds the post-sign-in password rehash,
   `password-rehash`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs:78`, call at
   `:682-705`).
2. The rehash passes `CancellationToken.None` explicitly, so the Decision's post-commit bullet now
   names it beside the eviction helper (`AuthenticationServiceBase.cs:705`, reasoning at `:664-671`),
   and lists the Conference handler among the callers that pass their own token (`:108`).
3. Anchors re-verified against current source: the Aspire meter subscription
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:311`);
   `SubmitQuestionHandler` (call `:208`, token rationale `:199-202`, call closing `:237`, cost note
   `:202-204`, approved branch `:219-220`, pending-count branch `:234-235`); `AdjustInventoryHandler`
   (call `:64-65`, `SaveChangesAsync` `:79`); `ProductImagesController.cs:219`; and the ADR-024
   (`:76-79`), ADR-041 (`:288-292`, `:311-314`), ADR-076 (`:91-98`) and ADR-091 (`:87-96`)
   cross-references.
4. The `CancellationToken.None` bullet now says the four handler sites that keep their own token are
   post-commit work with no recorded reason, and the password-rehash paragraph separates the
   refused-invariant path, which is logged as `PasswordRehashRejected` without reaching the helper's
   swallow or counter (`AuthenticationServiceBase.cs:693-700`).

## Revision (2026-10-28)
Re-verified against current source. No decision, rationale or adoption count changed; the moderation
broadcast still takes the token parameter's default, the checkout name lookup still leaves the name
null on an unreachable Identity, and all seven Store Catalog controllers still evict both catalog
tags. Only anchors moved.
1. Anchors re-verified against current source: `ModerateQuestionHandler` (constant `:31`, call
   `:146`, the call closing at `:165` with no token argument)
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Moderate/ModerateQuestionHandler.cs`);
   `CheckOutPreflight` (call `:62-72`, operation name `:63`, outside-the-transaction remarks
   `:18-27`, the null-name fallback `:58-61`)
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/ShoppingCarts/UseCases/CheckOut/CheckOutPreflight.cs`);
   and `ProductsController.cs:230`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ProductsController.cs:230`).

## Revision (2026-11-23)
Re-verified against current source. No decision or rationale changed: the helper's Warning, counter,
cancellation rule and argument checks read as before, the Store set and bulk-set label fetches still
run before their saves, and all seven Store Catalog controllers still evict both catalog tags. The
adoption inventory grows by one, the eviction path is described as source has it, one stale
contradiction is withdrawn, and anchors moved.
1. Adoption is sixteen call sites, not fifteen: nine in ADC, five in Store and two in the framework.
   ADC Conference adds a second `speaker-cache-evict`, raised after a registering user is linked to a
   matching speaker
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Users/IntegrationEventHandlers/UserRegisteredHandler.cs:125-131`,
   operation name `:126`, `SaveChangesAsync` at `:120`). It passes its own `cancellationToken`
   (`:131`) with no recorded reason, so the Decision's post-commit bullet now counts five handlers
   that keep their own token, not four.
2. The Store Catalog controllers no longer call `TryEvictTagsAsync` themselves. Each carries a
   class-level `[EvictOutputCache(...)]` naming both catalog tags, and the framework attribute calls
   the helper with the tags the request has not yet evicted, gated on a final 2xx status for a
   non-GET, non-HEAD request and run before the result executes
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/EvictOutputCacheAttribute.cs:114`,
   `:100-105`, `:80-85`, `:89-96`); with a single class-level instance per controller and no
   method-level one, that is one call per Store request (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ProductsController.cs:46`
   and the six peers).
3. The password-rehash paragraph drops its claim that the method's remark contradicts the rejected
   path: the remark now says a refused invariant is logged as `PasswordRehashRejected` and returns,
   and only any other failure is logged and counted through the helper
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs:989-997`).
4. The "Nothing gates use of the helper" trade-off now names CA1031, which stays at error severity
   in the shared analyzer baseline (`MMCA.Common/.editorconfig:313`) and so forces some suppression
   on a bare catch-all, with the reason it should carry left to the baseline's comment convention
   (`:323-326`), and Sonar S2221 at suggestion severity (`:497-498`); neither points anyone at
   `BestEffort`.
5. Anchors re-verified against current source: `BestEffort.cs` (log `:83-86`, message `:85`, meter
   `:104`, instrument `:109-112`, tag `:116-117`, separate-meter rationale `:95-98`, Aspire literal
   note `:92-93`); the Aspire subscription (`Extensions.Telemetry.cs:313`);
   `AuthenticationServiceBase.cs` (constant `:85`, call `:1008-1031`, token `:1031`, reasoning
   `:995-996`, rejected branch `:1020-1027`); `SessionQuestionUpvoteChangedHandler.cs` (`:46`, `:53`,
   token `:90`); `SessionQuestionSubmittedPointsHandler.cs` (`:58`, call `:81-101`, token `:101`);
   `UserDeletedSpeakerErasureHandler.cs` (call `:100-106`, token `:106`, save `:97`);
   `BulkSetInventoryHandler.cs` (call `:70`, save `:115`); `AdjustInventoryHandler.cs` (call `:93-94`,
   save `:111`); `CustomerErasedHandler.cs` (constant `:64`, call `:111-117`, save `:100`); the seven
   controller attribute lines; and the ADR-024 (`:78-81`), ADR-026 (`:641-646`), ADR-041 (`:295-304`,
   `:322-325`), ADR-054 (`:303-313`), ADR-076 (`:103-110`) and ADR-091 (`:90-99`) cross-references.

## Revision (2026-12-06)
Re-verified against current source. No decision changed: the helper's Warning, counter, cancellation
rule and argument checks read as before, and all seven Store Catalog controllers still evict both
catalog tags through a class-level attribute with no direct `TryEvictTagsAsync` caller in any
consumer. The adoption inventory shrinks by one, two hand-rolled framework swallows are recorded, two
statements about other records and about the meter literal are corrected, and anchors moved after the
helper changed folders.
1. Adoption is fifteen call sites, not sixteen: nine in ADC, four in Store and two in the framework
   (Helpdesk has none). The Store inventory set handler no longer fetches catalog labels, so two
   `inventory-catalog-labels` sites remain
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Inventory/UseCases/Create/CreateInventoryItemHandler.cs:168-180`,
   `.../Inventory/UseCases/BulkSet/BulkSetInventoryHandler.cs:85-96`), and three of the four Store
   sites are pre-commit reads, not four of five. The create fetch also runs on the restore path,
   before `SaveChangesAsync` (`CreateInventoryItemHandler.cs:110-111`). The Revision (2026-11-23)
   statement that "the Store set and bulk-set label fetches still run before their saves" no longer
   holds for a set fetch.
2. Store's review-anonymization handler passes its own `cancellationToken` after its save
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Reviews/IntegrationEventHandlers/CustomerErasedHandler.cs:118`,
   save at `:101`) with no recorded reason, so the Decision's post-commit bullet counts six handlers
   that keep their own token, not five.
3. The caching command decorator hand-rolls two post-commit swallows beside the eviction handler
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/CachingCommandDecorator.cs:123-128`,
   `:150-155`), the second as a follow-up not awaited by the decorator (`:136`), so the framework
   holds three hand-rolled cache-eviction swallows, not one; the paragraph and the inventory
   trade-off now say so, and the paragraph names other hand-rolled best-effort catch-alls outside
   cache eviction that this record does not inventory (`CookieSessionEnder.cs:67`,
   `InProcessEventBus.cs:187`, `DeliverPushNotificationPageInternalCommandHandler.cs:214`,
   `RedisDistributedLock.cs:124`).
4. ADR-026 has withdrawn its own non-reuse reason for the eviction handler
   (`026-caching-strategy.md:67-68`, `:1253-1262`); this record now cites that withdrawal instead of
   describing the reason as still recorded there.
5. The registering-user speaker eviction is not followed by a back-link publish: the
   `SpeakerLinkedToUser` outbox row commits in the same save before the call
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Users/IntegrationEventHandlers/UserRegisteredHandler.cs:116`,
   `:121`, call `:124-130`).
6. The duplicated meter literal no longer risks a silent export loss: `FrameworkMeterExportTests`
   fails the build when the published meter names and `FrameworkMeterNames` disagree in either
   direction
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Telemetry/FrameworkMeterExportTests.cs:17-32`).
7. Anchors re-verified against current source: `BestEffort.cs`, now under
   `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/` (call `:45-49`, broad
   catch `:65-73`, tag note `:21-22`; the other in-file anchors unchanged); the
   `OutputCacheEvictionExtensions.cs:7` import of `MMCA.Common.Application.Services.Resilience`;
   the Aspire subscription (`Extensions.Telemetry.cs:69`, `AddMeter` at `:353`);
   `BestEffortTests.cs` under `Services/Resilience/` (`:15-169`); `LiveChannelPublishProcessor.cs`
   (prefix `:49`, call `:133`, quiet-stop catch `:102`); `SubmitQuestionHandler.cs` (constant `:43`,
   call `:216`, token rationale `:207-210`, closing `:243`, approved `:227-228`, pending `:238-239`,
   cost note `:210-212`); `ModerateQuestionHandler.cs` closing `:163`;
   `SessionQuestionUpvoteChangedHandler.cs` token `:94`; `LivePollVoteChangedHandler.cs` token `:87`;
   `UserRegisteredHandler.cs` (call `:124-130`, name `:125`, token `:130`, save `:121`);
   `CheckOutPreflight.cs` (call `:63-73`, name `:64`, remarks `:19-29`);
   `CustomerErasedHandler.cs` (constant `:65`, call `:112-118`, save `:101`);
   `AuthenticationServiceBase.cs` (constant `:89`, call `:1016-1039`, token `:1039`, reasoning
   `:1003-1004`, rejected branch `:1028-1035`, remark `:997-1005`); `ReviewsController.cs:54`;
   `AddVariantHandler.cs` (schedule `:91-94`, save `:76`, `:78-81`, `:96-97`, failure `:98-99`, Error
   `[LoggerMessage]` `:109-112`) and `AddVariantCommand.cs:24`; `MMCA.Common/.editorconfig` (`:314`,
   `:324-327`, `:499`); and the ADR-026 (`:664-669`) and ADR-041 (`:360-369`, `:387-390`)
   cross-references.

## Revision (2026-12-08)
Re-verified against current source. No decision changed: the helper's Warning, counter, cancellation
rule and adoption count read as before, and the password rehash still runs through the helper after
token issuance with `CancellationToken.None`. One record leaves the list of local leniencies, and
anchors moved after the authentication service was split into partial files.
1. ADR-091 is no longer a best-effort swallow. Its forgot-password send runs as a retried internal
   command and is not wrapped, so a failed send propagates and the row is retried with backoff
   (`091-cache-backed-password-reset.md:129-131`;
   `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs:136`,
   no catch in the file). The Context now counts four local leniencies, not five, and names ADR-091
   as the durable alternative to swallowing; the Rationale bullet and the Related entry follow.
2. Anchors re-verified against current source: the rehash constant
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs:81`) and, in
   `AuthenticationServiceBase.Login.cs`, the call (`:250-273`), token (`:273`), reasoning
   (`:237-238`), rejected branch (`:262-269`), remark (`:231-239`) and the invocation after token
   issuance (`:165`); and the ADR-024 (`:103-113`), ADR-026 (`:672-677`, Revision (2026-11-23) item 6
   at `:1261-1270`), ADR-041 (`:377-386`, `:404-407`), ADR-054 (`:329-340`) and ADR-076 (`:122-129`)
   cross-references.

## Revision (2026-12-18)
Re-verified against current source. No decision or rationale changed: the helper's Warning, counter,
cancellation rule and argument checks read as before, adoption is still fifteen call sites, and all
seven Store Catalog controllers still evict both catalog tags through a class-level attribute. The
attribute's consumer use is described more fully, and anchors moved.
1. Three Store Catalog actions carry a method-level `[EvictOutputCache(CatalogCacheTags.ProductImages)]`
   beside the class-level instance: product delete
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ProductsController.cs:149`),
   image upload and image delete (`.../Controllers/ProductImagesController.cs:133`, `:152`). The tag
   `catalog:product-images` (`.../MMCA.Store.Catalog.Shared/Caching/CatalogCacheTags.cs:27`) is not a
   class-level one, so a successful request to one of them makes two `TryEvictTagsAsync` calls
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/EvictOutputCacheAttribute.cs:100-105`,
   `:114`). The Revision (2026-11-23) statement that no method-level instance exists, "one call per
   Store request", no longer holds for those three; each tag is still evicted at most once per request.
2. ADC Conference is recorded as an adopter of the attribute, on seventeen controllers: fifteen at
   class level and two at method level only
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/EventsController.cs:158`,
   `.../Events/EventLifecycleController.cs:61`). This adds no call site to the count, because every use
   reaches the helper through the framework's own `TryEvictTagsAsync`.
3. Anchors re-verified against current source: the Aspire meter name (`Extensions.Telemetry.cs:67`,
   `AddMeter` still at `:353`); `ProductImagesController.cs:47`; `AddVariantCommand.cs:28`; and the
   ADR-024 (`:120-130`), ADR-026 (`:66-68`, `:694-699`, Revision (2026-11-23) item 6 at
   `:1283-1292`), ADR-041 (`:385-394`, `:412-415`), ADR-054 (`:339-350`), ADR-076 (`:124-131`) and
   ADR-091 (`:142-144`) cross-references.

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
