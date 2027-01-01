# ADR-094: Client-Side Entity Data-Access Contract

## Status
Accepted (2026-08-23). Revised 2026-08-31: `GetByIdAsync` is recorded with its real signature (`id`,
`includeChildren`, `CancellationToken`; a missing entity is a `NotFound` failure, there is no
`treatNotFoundAsDefault` switch), `ChildEntityServiceBase` is recorded with both `PostAsync` overloads
and with a missing join row answering `NotFound` rather than `false`, and the line anchors into
`EntityServiceBase`, `IEntityService`, `ChildEntityServiceBase`, `DataGridListPageBase` and the
idempotency-retry tests are re-pinned. Revised 2026-09-19: the optional client read cache and the
`If-Match` conditional-write header are recorded as part of the contract, and the adoption inventory
is recounted. Revised 2026-10-01 (Blazor Server per-circuit UI state is recorded as a fitness-enforced rule, and Store's
`CartStateService` now derives from `AuthenticatedServiceBase`; see Revision below). Revised 2026-10-06: the retry
policy is recorded as never replaying a POST or PATCH that carries no `Idempotency-Key`, write
invalidation as skipping only a pre-write rejection, and the direct-root count as twenty-two (see
Revision below). Revised 2026-10-07: the opt-in same-origin proxy base address and handler, the
shared Aspire handler's refusal to retry POST and PATCH, and the `IdempotentReadRetry` GET path for
read services outside the hierarchy are recorded, and the `IsNotFound` anchor is corrected.
Revised 2026-10-19: Store's two Sales lookup services now run their GETs through `IdempotentReadRetry`, so the helper has eleven call sites across both apps.
Revised 2026-10-21: the retry policy is recorded with its transport-failure arm (a keyless POST or PATCH is resent only when it failed before it was sent), the `EntityServiceBase` count is twenty with the two `UserListService` types, the list-page base's opt-in virtualized fetch path is recorded, and anchors are refreshed.
Revised 2026-10-26: the client retry policy and the shared Aspire handler are recorded as refusing a 429 whose `Retry-After` exceeds `MaxRetryAfterWait` (a shorter one is waited out in place of the backoff), the list-page base's superseded-load handling, `EmptyConfirmed` flag and aliased page-filter keys are recorded, and anchors are refreshed.
Revised 2026-10-28: Store's new `BestSellerService` and `CheckoutApiService` raise the `IdempotentReadRetry` call sites to twelve across nine files and the direct `AuthenticatedServiceBase` count to twenty-three, and Store anchors are refreshed; `CheckoutApiService` mints one key per guest action (three) and `CartStateService` one per add request, merged guest-cart lines included.

Amended 2026-11-17 (MMCA.Common v1.301.0): reads go straight through `SendGetAsync<T>`, because the optional client read cache is removed (ADR-026, Revision 2026-11-17), and `UpdateAsync` sends an `Idempotency-Key` minted once beside `If-Match`, so a retried update whose response was lost replays the stored 204 instead of answering 412. See the Revision (2026-11-17) at the end.

Revised 2026-11-23: the client backoff is recorded as 0.5s / 1s / 2s plus up to 250 ms of jitter, a bare-factory `"APIClient"` call is recorded as anonymous on Blazor Server (so Store's `CustomerLookupService` now derives from the root), the root's 401 renewal hand-off, Store's quote keys and the list page's out-of-range clamp are recorded, the direct-root count is twenty-nine and Common exempts four static members, and anchors are refreshed.
Revised 2026-11-30: the `Result` dispatch bullet no longer names a domain exception type that MMCA.Common v1.323.0 removed; see Revision below.
Revised 2026-12-06: `ChildEntityServiceBase` join POSTs are keyed and every join call is retried (the "outside `RetryPolicy`, no key" bullet and two trade-offs were wrong), `SendRequestAsync` is recorded on the root with non-CRUD services dispatching through it, a `CommitOutcomeUnknown` 500 is recorded as never retried by either layer, `GetAllAsync`'s paged re-read past the server page cap is recorded, the `ChildEntityServiceBase` count is three and the ADC list-page split is six direct and seven through `EventFilteredListPageBase`, and anchors are refreshed; see Revision below.
Revised 2026-12-08: the per-circuit UI state rule is recorded as running in all four repos (Helpdesk declares a subclass), Common's `ApiFileFetcher` is recorded as running its GET through `IdempotentReadRetry`, the list-page base is cited across its partial files, and anchors are refreshed; see Revision below.
Revised 2026-12-18: Store's guest-cart merge is recorded as single-flight and four ADC reads (the speaker, event and category-item lookups and `LiveEventService`) as memoized per scope, the quote path is cited in its new `CartStateService.Quote.cs` partial, and anchors are refreshed; see Revision below.
Revised 2026-12-24 (MMCA.Common v1.353.0): the retry policy also resends a write whose first attempt is still running, Store sends the API's own request records, and Store's `UserDataService` gives way to the framework's `AccountUIService`; see Revision (2026-12-24).
Revised 2027-01-01: on Blazor Server a bare-factory `"APIClient"` call carries the calling circuit's bearer, hosts on `AddMmcaBlazorWebHost` run no resilience handler under the client retries (Helpdesk's web head still stacks both), the handlers other registrations add to the client and the list page's `KeepFiltersOutOfUrl` opt-in are recorded, and the adoption counts are recounted.

## Context
ADR-034 decided the **server** half of entity data access: a generic controller base with a dynamic
query contract, where filters arrive as `filters[Property].operator` / `filters[Property].value` query
pairs bound by `QueryFilterModelBinder`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/ModelBinders/QueryFilterModelBinder.cs`, the
key matching in `IsFilterKey` and the property extraction in `GetFilterPropertyName`).
It says nothing about who calls that surface or how.

In practice the calling half is just as decided, and just as load-bearing, but it was never recorded.
Every Blazor and MAUI head in both applications reaches the API through one hand-written class
hierarchy in `MMCA.Common.UI`, and three of its choices are the kind that a new module author copies
without knowing they were choices: the framework ships **hand-written typed bases instead of a
generated client**, the **user-facing retry lives in the client base** rather than in ADR-009's
standard resilience handler, and the `Idempotency-Key` that ADR-017 requires is **minted on the client
and held constant across retry attempts**. ADR-017 specifies only the server filter and says the
client owns the identity of an operation; it never says which client code mints the value or what
keeps it stable. ADR-051 covers only how a bearer token is obtained, stored and refreshed across
render modes, not how an entity request is shaped.

This record fixes the client-side contract, and (because the same layer owns it) the generic list-page
contract that consumes it.

## Decision
Client-side entity data access goes through one hand-written base hierarchy in `MMCA.Common.UI`.

- **One HTTP root: `AuthenticatedServiceBase`**
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs`). It owns
  the named `"APIClient"` (`ApiClientName`), the bearer attachment
  (`CreateAuthenticatedClientAsync`, tolerating the SSR pre-render case where JS interop is
  unavailable), the explicit-token variant used to replay a 401 with a freshly refreshed
  token (`CreateClientWithToken`, the client end of ADR-051), the retry policy, the
  idempotency-key mint, and the central dispatch every typed base and most derived services send
  through (`SendRequestAsync`, over `CreateRequestClientAsync`). The
  bearer is read from the component's own token store because the handlers `IHttpClientFactory`
  builds resolve in a separate DI scope. That is also why
  `CreateAuthenticatedClientAsync` registers the store the bearer came from with
  `AuthDelegatingHandler.TrackTokenOwner`: the handler reports a 401 to a bearer-carrying
  request to that store for one renewal attempt and passes the 401 through unreplayed
  (`.../MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs`, the report), and a
  derived service that replays the request reads the renewed token (`StorageRenewsRejectedTokens`; `ReadRenewedAccessTokenAsync`) instead of refreshing a second time (the token
  lifecycle itself is ADR-051's). The client's base registration is in `AddUIShared`
  (`.../MMCA.Common.UI/DependencyInjection.cs`): base address from `ApiSettings`
  (`SameOriginApiEndpoint` when set, otherwise `ApiEndpoint`), `Accept:
  application/json`, `AuthDelegatingHandler` plus `CultureDelegatingHandler`, and a transport timeout
  pinned to the shared 90-second budget (`MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs`)
  so the BCL's uncoordinated 100-second default cannot cut a call off mid-policy. When
  `Api:SameOriginApiEndpoint` is configured (the opt-in same-origin proxy a WebAssembly
  client receives from its Server host), one more handler, `SameOriginProxyRequestHandler`, is added
  innermost, so it sees and strips every `Authorization` header the outer handlers
  attached and stamps the proxy's CSRF header; without it `AddUIShared` adds only those two handlers.
  Other registrations append to the same named client. On Blazor Server,
  `AddCommonServerTokenStorage` adds browser-origin forwarding, which sends the visitor's
  `X-Forwarded-For` and `User-Agent`, and `AddTrustedCallerHeader` puts `TrustedCallerHandler`
  outermost on every factory client when a trusted-caller secret is configured
  (both in `.../MMCA.Common.UI.Web/DependencyInjection.cs`). Helpdesk's web head also chains
  `AddTenantFromBrowserHost` (same file), whose `BrowserHostTenantHandler` sets the tenant header from
  the host name the visitor used. On a MAUI head,
  `AddCommonMauiAppUserAgent` adds `MauiAppUserAgentHandler`
  (`.../MMCA.Common.UI.Maui/DependencyInjection.cs`). A host that calls `AddServiceDefaults` also
  gets the service-discovery and standard resilience handlers on the client through
  `ConfigureHttpClientDefaults` (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`);
  `AddMmcaBlazorWebHost`, which the ADC and Store web heads use, takes the resilience handler back
  off this one client (see the retry bullet).
- **Typed CRUD is `EntityServiceBase<TEntityDTO, TIdentifierType>`**
  (`.../MMCA.Common.UI/Services/Api/EntityServiceBase.cs`), implementing
  `IEntityService<TEntityDTO, TIdentifierType>` (`.../MMCA.Common.UI/Common/Interfaces/IEntityService.cs`).
  It is a **hand-written typed base over the ADR-034 REST surface, not a generated client**: no Refit,
  Kiota or NSwag client generator appears in any of the four repos' `Directory.Packages.props`.
- **The client owns query-string construction for the dynamic query contract.**
  `GetPagedAsync` builds `pageNumber`, `pageSize`, `sortColumn`, `sortDirection`, `includeChildren`
  (`EntityServiceBase.cs`, in `GetPagedAsync`), adds `includeFKs=True` only when a subclass overrides
  `PagedIncludeFKs`, and emits exactly the bracketed filter pairs the
  server binder parses, escaping every component.
  `GetAllAsync`, `GetAllForLookupAsync` and `GetByIdAsync` (taking
  `id`, `includeChildren` and the caller's `CancellationToken`) cover the remaining reads.
  `GetAllAsync` never returns a silently truncated set: when the GET-all answer is cut at the
  server's `ApplicationSettings.MaxPageSize` (the controller's GET-all reads one page of
  `MaxPageSize` rows, `MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`, page size, the cap clamped; its paging metadata reports more rows than it carried),
  the whole set is read again through `/paged` in stable id order by `PagedReadAll` (remarks, the page URL built by `AllPagesUrl`). A read for a
  missing entity is a `NotFound` failure, not a default value: the caller tells it apart
  from a transport failure through `ResultUiExtensions.IsNotFound`
  (`.../MMCA.Common.UI/Common/ResultUiExtensions.cs`) rather than by asking for a null.
- **Reads go straight to the API; there is no client read cache.** All four reads dispatch through
  `SendGetAsync<T>` (`EntityServiceBase.cs`, also called
  for the paged re-read), a GET through the same retry policy and `Result` dispatch as the
  writes, exposed as a protected member so a derived service's own read (a storefront page, a
  filtered lookup) takes the same path. Caching stays on the server's two tiers
  (ADR-026, Revision 2026-11-17, records the removal of the optional client tier), so a write
  carries no client-side invalidation step.
- **Retry is owned by the client base, not by a resilience handler.** `RetryPolicy`
  (`AuthenticatedServiceBase.cs`, built by `BuildRetryPolicy`) is a static Polly
  policy: three retries after the initial attempt, on a retryable `HttpRequestException` or
  a retryable response, with 0.5s / 1s / 2s exponential backoff plus up to 250 ms of jitter
  (`DefaultBackoff`, documented) so a fleet of clients does not re-converge
  on one instant; the three backoff waits come to 3.5 s plus under 750 ms of jitter, so under
  4.25 s in all (three retries), except that a 429 whose `Retry-After` is
  waited out in place of the backoff (below) can wait up to eight seconds per retry. Every retried response is disposed in
  `onRetry` so only the
  final one reaches the caller. `IsRetryableResponse` retries 5xx **except** 501 and
  505 (permanent verdicts) and adds 408, 429 and the one 409 the server marks as "the first
  attempt is still running" (`IdempotentRequestInFlight`, [ADR-017](017-request-idempotency.md)), all
  three inviting a later attempt (any other 409 is final), but only for a request that is safe to send again: `IsReplaySafe` answers false for a POST or PATCH carrying no `Idempotency-Key`,
  so a keyless write that got a response is never replayed. A 500 the server marked as a commit
  with an unknown outcome (`CommitOutcomeUnknown`) is never retried, keyed or not, because the write
  may already be durable and the server stores no idempotency record for a non-2xx, so a resend
  under the same key would run it again. A 429 is bounded by its own
  `Retry-After`: one asking for longer than `HttpResilienceDefaults.MaxRetryAfterWait` (eight
  seconds, `HttpResilienceDefaults.cs`, well past the longest backoff step) is not retried at all
  (`RetryAfterHeader.ExceedsRetryBudget`, checked, defined at
  `MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/RetryAfterHeader.cs`, which reads only
  a 429), so a rate-limited action surfaces at once instead of holding the user for the rest of the
  window (the test is a strict "longer than", so a `Retry-After` of exactly eight seconds is still
  retried, `RetryAfterHeader.cs`); a shorter or equal one is waited out exactly in place of the
  backoff (`RetryDelay`, used), while a 5xx, and a 429 with no `Retry-After`,
  keeps the backoff. The exception arm
  sees no request, so `AuthDelegatingHandler`, the outermost of the handlers `AddUIShared` registers
  on `"APIClient"` (on a host that calls `AddServiceDefaults` the service-discovery handler wraps
  it, `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`; the default resilience
  handler that call adds to every factory client, is taken back off this one client by
  `AddMmcaBlazorWebHost`, `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`, through `RemoveApiClientResilienceHandler`, so every render mode runs one 90 s `HttpClient.Timeout` under these retries), stamps each transport failure that passes through it with the request's replay safety
  (`.../MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs`, in the catch, through `MarkReplaySafety`, `AuthenticatedServiceBase.cs`, under `ReplaySafeDataKey`). `IsRetryableException` then resends a keyless POST or PATCH only when it failed before it
  was sent (name resolution, the TCP connect or the TLS handshake), since any later failure may
  have reached the handler; every other request, and an exception no handler marked, keeps the
  retry. Every dispatch the framework bases make (`EntityServiceBase` and `ChildEntityServiceBase`)
  runs through `SendRequestAsync`, which lives on the root
  (`AuthenticatedServiceBase.cs` for the value-returning overload, for the body-less
  one, both taking an optional idempotency key and `If-Match` value) and passes the caller's
  `CancellationToken` into the policy so cancellation aborts the wait between
  attempts instead of sleeping out the backoff budget.
- **The `Idempotency-Key` is minted client-side and survives retries.** `NewIdempotencyKey()` returns a
  compact GUID (`AuthenticatedServiceBase.cs`); the header name is the shared constant
  `IdempotencyHeaders.IdempotencyKey` (`MMCA.Common/Source/Core/MMCA.Common.Shared/Http/IdempotencyHeaders.cs`).
  `AddAsync` and `UpdateAsync` supply one (`EntityServiceBase.cs`; an update mints it beside the `If-Match`
  value), and so do both `ChildEntityServiceBase.PostAsync` overloads (below); reads and deletes send none
  (`SendGetAsync`; `DeleteAsync`). A create is not naturally idempotent, and an update keyed once means a
  `PUT` whose first attempt landed and only lost its response is replayed by the server's idempotency filter
  (the stored 204) instead of being re-run against the version it just replaced, which would answer 412. The
  key is set as a **default header on the single `HttpClient` that serves every attempt**
  (`CreateRequestClientAsync`, `AuthenticatedServiceBase.cs`, the header added), which is what makes the value
  constant across the retry burst and therefore dedupable by the ADR-017 filter. These properties are pinned
  by tests
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Api/EntityServiceBaseIdempotencyRetryTests.cs`):
  a key on creates and updates, the same key (and, for an update, the same `If-Match`) on every retry, no key
  on reads or deletes, and the 501-not-retried / 429-retried edges.
- **The `If-Match` precondition is set the same way, from the DTO's own concurrency token.**
  `UpdateAsync` is the only verb that sends one: it passes `ConcurrencyTagOf(entity)`
  (`EntityServiceBase.cs`) into the dispatch, and that helper renders an
  `IConcurrencyAware` DTO's `RowVersion` as a weak entity tag and answers null when the DTO type
  carries no token. The header rides on the same per-operation `HttpClient` as the idempotency key
  (`CreateRequestClientAsync`, `AuthenticatedServiceBase.cs`, added under the
  shared name `ConcurrencyETag.IfMatchHeaderName`), so every retry attempt states the same
  precondition rather than a later attempt succeeding against a version the caller never saw; when
  the first attempt landed and only its response was lost, the idempotency key sent beside it lets
  the server replay the stored outcome instead of re-checking the precondition against the version
  that attempt just wrote. This is the client end of
  [ADR-035](035-optimistic-concurrency.md): the `If-Match` header is the only route the token travels,
  and a DTO carrying none sends no header and is refused instead of overwriting another editor's
  change (`EntityServiceBase.cs`).
- **The dispatch returns a `Result`; it does not throw** (2026-08-27, v1.164.0). `SendRequestAsync`
  wraps the whole send-and-read in `HttpResultExecutor.ExecuteAsync` and hands the response to
  `ProblemDetailsResultReader`, in both the value-returning overload
  (`AuthenticatedServiceBase.cs`, composition) and the body-less one. The reader turns a non-success response back into the errors the server described,
  with the original `ErrorType` preserved when the payload carries the MMCA error array, and the
  executor turns a call that never got a response (connection, DNS, socket, timeout) into a failure
  of its own. A page therefore branches on a `Result` instead of catching, and sees the business
  reason rather than "500" without any exception being minted to carry it
  ([ADR-013](013-result-pattern.md)). This replaces the earlier arrangement, in which the client
  pulled the domain wording out of the ProblemDetails body and **rethrew** it as a domain exception
  before falling back to `EnsureSuccessStatusCode`: that helper is deleted, not deprecated, and the
  framework no longer ships a domain exception type for a client to rethrow into (removed in
  v1.323.0, `MMCA.Common/CHANGELOG.md`). `ChildEntityServiceBase` dispatches through the same
  `SendRequestAsync` (`.../MMCA.Common.UI/Services/Api/ChildEntityServiceBase.cs`).
- **Join entities use `ChildEntityServiceBase`**
  (`.../MMCA.Common.UI/Services/Api/ChildEntityServiceBase.cs`), the many-to-many sibling: two
  `PostAsync` overloads, one reading the created DTO back and one for an endpoint answering
  204, plus `DeleteByIdAsync`. A join row that is not there answers 404, which arrives
  as an `ErrorType.NotFound` failure, so the caller can still separate "nothing to remove" from "the
  remove failed". It shares the bearer helper, the `Result` dispatch and the retry policy
  with `EntityServiceBase`: each join POST mints an `Idempotency-Key` once per call and holds it
  across every retry attempt, because the join creates are
  `[Idempotent]` endpoints, and the join DELETE runs through the same policy with no key, since a
  DELETE is replay-safe.
- **Non-CRUD services take the root directly and reuse the same dispatch.** Services whose endpoints
  are not entity CRUD derive from `AuthenticatedServiceBase` itself and call the inherited
  `SendRequestAsync`, passing a key from `NewIdempotencyKey()` where the endpoint is `[Idempotent]`
  (for example
  `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Services/SessionLive/LivePollUIService.cs` and `.../SessionQuestionUIService.cs`). A dispatch `SendRequestAsync` cannot express
  builds its client through `CreateRequestClientAsync` and runs the inherited `RetryPolicy` by hand
  (ADC's `SessionSelectionService`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Sessions/Selection/SessionSelectionService.cs`).
  Not every derived dispatch is retried: Store's guest claim and cancel build a client through
  `CreateAuthenticatedClientAsync` and send once under `HttpResultExecutor`, with no
  `SendRequestAsync` and no `RetryPolicy`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/Checkout/CheckoutApiService.cs`).
- **Read services that run a GET on their own client reuse the same policy.**
  `IdempotentReadRetry`
  (`.../MMCA.Common.UI/Services/Api/IdempotentReadRetry.cs`) is a public static class whose only
  public entry point is a GET (`GetAsync`), run through the very policy object the root exposes
  (`AuthenticatedServiceBase.SharedRetryPolicy`, `AuthenticatedServiceBase.cs`, over `RetryPolicy`; taken at `IdempotentReadRetry.cs`), so the two paths cannot drift. It takes whatever
  `HttpClient` the caller hands it. Some callers create the named `"APIClient"` straight from the
  factory without inheriting the root (Store's `ProductVariantLookupService`, whose constructor
  takes the factory and `IOptions<ApiSettings>` but no token store, `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/Lookups/ProductVariantLookupService.cs`, `BestSellerService`). Such a bare-factory client leaves the bearer to `AuthDelegatingHandler`
  (`.../MMCA.Common.UI/DependencyInjection.cs`), which attaches the token held by its own
  handler-scope storage to a request with no `Authorization` header
  (`.../MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs`). That storage resolves in
  the `IHttpClientFactory` handler scope, which in a browser host is not the instance the component
  holds (`AuthDelegatingHandler.cs`, `AuthenticatedServiceBase.cs`). On Blazor Server it still
  answers for the right user: `AddCommonServerTokenStorage` registers `CircuitRoutedTokenStorage`
  (`.../MMCA.Common.UI.Web/Services/CircuitRoutedTokenStorage.cs`), which forwards to the calling
  circuit's own storage during that circuit's inbound activity (`CircuitServicesAccessorHandler`)
  and answers from the request's cookie during the SSR prerender. A permission-gated read can
  therefore use a bare-factory client, as Store's `OrderReportService` does
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/Orders/OrderReportService.cs`), or
  derive from the root and take its client from `CreateAuthenticatedClientAsync` before calling the
  helper, which does not depend on a circuit activity being in progress, as Store's
  `CustomerLookupService` does
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/Lookups/CustomerLookupService.cs`, base, client). Without the helper such a GET would get only the shared handler's
  single retry on a host that keeps that handler on the client (see Trade-offs), and one attempt on
  every other head. As of 2027-01-01, thirteen call sites across ten files in the two apps use it. In ADC, seven across six
  files: four lookup services
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/SpeakerLookupService.cs`, `.../Services/Events/EventLookupService.cs`, `.../Services/Categories/CategoryItemLookupService.cs`, `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Services/Lookups/SessionLookupService.cs`)
  plus `.../Services/SessionLive/LiveEventService.cs` and
  `.../Services/HappeningNow/NowNextService.cs`. Four of those six services hold the read in a
  per-scope `ScopedMemo`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/ScopedMemo.cs`), so every caller in
  the scope shares one retried read and a successful result is reused: for 5 minutes in
  `SpeakerLookupService`, `EventLookupService` and
  `CategoryItemLookupService`, and for 60 seconds in `LiveEventService`.
  In Store, six across four files: four in its
  two Sales lookup services
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/Lookups/CustomerLookupService.cs` and `.../Services/Lookups/ProductVariantLookupService.cs`), which enrich the admin grids
  (the variant lookup also serves the storefront through `BestSellerService`, `.../Services/Storefront/BestSellerService.cs`, and the public guest order page, `.../Pages/GuestOrders/GuestOrderDetail.razor.cs`), one in `OrderReportService`, which reads the packing list and the sales figures, and one in `BestSellerService`
  (`.../Services/Storefront/BestSellerService.cs`), which fills the storefront's Best Sellers
  rows: the home page's
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/Pages/Home/StoreHome.razor.cs`, injected) and the catalog browse page's suggestions when a filtered search comes back
  empty (`.../Pages/Catalog/CatalogBrowse.razor.cs`, loaded; `CatalogBrowse.Filters.razor.cs`). Inside the framework, `ApiFileFetcher` runs its GET through
  the helper's internal `Policy` (`.../MMCA.Common.UI/Services/Api/ApiFileFetcher.cs`, the
  property at `IdempotentReadRetry.cs`), building a fresh request per attempt. Helpdesk does not
  call it.
  Writes are deliberately not offered: a write that needs retries goes through `EntityServiceBase`,
  whose creates and updates carry an `Idempotency-Key`.
- **UI state is per circuit, never process-wide.** Blazor Server runs every user's circuit in one
  process, so client-side state lives in scoped services: UI assemblies declare no mutable static
  field and no settable static property, and no `*StateService` or `*StateContainer` type is
  registered as a singleton, so one user's state cannot leak into another circuit. The rule is a
  fitness function authored once in
  `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Ui/StateManagementConventionTestsBase.cs`
  (reflection over the `Layer.Ui` assemblies; a source scan for singleton stateful
  registrations, pattern). A subclass may exempt named members through
  `AllowedStaticMembers`. Common's subclass exempts five
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Ui/StateManagementConventionTests.cs`, rationale): `ErrorMessages._localizer`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/ErrorMessages.cs`), a write-once
  localizer wiring rather than per-user state, and the four `SecureStoreTokenStorageService`
  statics (`_hydrateInFlight`, `_tokenVersion`, `_processSessionEnded`,
  `_processUserClaimsChanged`), process-wide on purpose
  because only a MAUI head (one process, one signed-in user) registers that storage and no Blazor
  Server host does. It also adds a singleton-scan test of its own.
  The rule runs in
  `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Ui/StateManagementConventionTests.cs`,
  `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/StateManagementConventionTests.cs`,
  `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Ui/StateManagementConventionTests.cs`
  and `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Ui/StateManagementConventionTests.cs`,
  so all four repos enforce it; Helpdesk exempts no static member.

Adoption inventory as of 2027-01-01. Most services sit under their aggregate folder; a module with a
single aggregate per service keeps them at the `Services/` root (both `UserListService` types and
Store's `CustomerService`, `ProductService` and `CategoryService`).
**Twenty production services derive from `EntityServiceBase`**: eleven in ADC, ten of them in
Conference
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/`:
`Activities/ActivityService.cs`, `Categories/CategoryItemService.cs`,
`Categories/ConferenceCategoryService.cs`, `Events/EventService.cs`, `Partners/PartnerService.cs`,
`Questions/QuestionService.cs`, `Rooms/RoomService.cs`, `Sessions/SessionService.cs`,
`Speakers/SpeakerService.cs`, `Sponsors/SponsorService.cs`) plus Identity's `UserListService`
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/Services/UserListService.cs`), eight in Store
(`Catalog.UI/Services/ProductService.cs`, `CategoryService.cs` and `Reviews/ReviewService.cs`;
`Sales.UI/Services/Orders/OrderService.cs`, `ShoppingCarts/ShoppingCartService.cs`,
`Inventory/InventoryItemService.cs`; `Identity.UI/Services/CustomerService.cs` and `UserListService.cs`), and
one inside the framework itself
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Notifications/PushNotificationService.cs`). The
count leaves out the private `ManagedReads` class nested in Store's `ProductService` and in its
`CategoryService`, which sends their staff reads to the `manage` routes. **Three
derive from `ChildEntityServiceBase`** (recounted 2026-12-06), all in ADC Conference and all in one file
(`.../Services/Common/ChildEntityServices.cs`: `SessionSpeakerService`, `SessionCategoryItemService` and
`SpeakerCategoryItemService`; the same file's `ChildEntityDeletePath` is a static helper that builds the
parent-id query suffix the join DELETEs require, not a service). **Thirty more take
`AuthenticatedServiceBase` directly** (each cited at its base clause): sixteen in ADC, ten of them in
Engagement, five in Conference (four files: `Services/Feedback/OrganizerFeedbackService.cs` declares two of
them, next to `Services/Speakers/SpeakerDashboardService.cs`,
`Services/Sessions/Selection/SessionSelectionService.cs` and `Services/SessionAssets/SessionAssetService.cs`)
and Identity's `Services/UserService.cs`; ten in the framework
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/`: `Account/AccountUIService.cs`,
`Notifications/NotificationInboxService.cs`, `Legal/LegalAcceptanceUIService.cs`,
`Administration/UserAdminService.cs`, `Administration/RoleAdminService.cs`,
`Administration/FeatureFlagAdminService.cs`, `Administration/MachineClientAdminService.cs`,
`Administration/ViewAsGrantsService.cs`, `Auditing/AuditHistoryService.cs` and
`Auth/TwoFactor/TwoFactorUIService.cs`); and four in Store: `StaffProductVariantLookupService`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/Lookups/StaffProductVariantLookupService.cs`,
which reads Catalog's permission-gated `products/manage` routes), `CustomerLookupService`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/Lookups/CustomerLookupService.cs`, see the
`IdempotentReadRetry` bullet), `CartStateService`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/ShoppingCarts/CartStateService.cs`, a partial
class whose quote path sits in `CartStateService.Quote.cs`), which sends its writes mostly through the
inherited `SendRequestAsync` (the inherited `RetryPolicy` is still run by hand in places, including in
`CartStateService.Quote.cs`) and uses `NewIdempotencyKey()` under the same rule: one key per add request,
reused by every attempt (in `SendAddItemAsync`, which runs once per user add, and once per line when
`MergeGuestCartCoreAsync` merges a guest cart; one key per checkout, shared by the checkout PUT and the
payment POST). The key does not dedup two merges of the same bag, since each would mint its own, so
`MergeGuestCartAsync` is single-flight: concurrent callers for one customer await the merge already running
instead of sending the lines again. The service also mints one key per quote request in `FetchQuoteAsync`
(`CartStateService.Quote.cs`, sent through `CheckoutApiService.QuoteRequest`), but that key is not a dedup
key: the quote writes nothing, its endpoint is `[NonIdempotent]`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/OrderQuotesController.cs`) and the server
ignores the key and re-prices on every attempt, so the key only lets the client retry policy resend the POST
(`CheckoutApiService.cs`). `CheckoutApiService`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/Checkout/CheckoutApiService.cs`) mints one key
per keyed guest action, three in all: order placement (`PlaceGuestOrderAsync`), the guest Stripe payment
session (`CreateGuestPaymentSessionAsync`) and the guest order-link request (`RequestGuestOrderLinkAsync`).
Its two other guest writes, `ClaimGuestOrderAsync` and `CancelGuestOrderAsync`, send no key. Its pricing read
`GetQuoteAsync` (dispatched through `SendRequestAsync`) mints a key too (carried by the message `QuoteRequest`
builds), for the same retry-only reason.

### The list-page contract: `DataGridListPageBase<TDto>`

The consumer side of that data-access contract is equally uniform, and is recorded here rather than
separately because the two are used as a pair: a list page inherits the base and hands it a fetch
delegate that is almost always an `EntityServiceBase.GetPagedAsync` call.

`DataGridListPageBase<TDto>`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs`, an
abstract partial class split across the main file and its partial siblings in the same folder, among them the paged load in
`DataGridListPageBase.PagedLoad.cs`, the fetch wrapper and virtualized path in
`DataGridListPageBase.Fetch.cs`, filter and sort extraction in `DataGridListPageBase.FetchParameters.cs`, the mobile and viewport path in `DataGridListPageBase.Layout.cs`, state writes in
`DataGridListPageBase.StatePersistence.cs`, the route guard in `DataGridListPageBase.Navigation.cs`, the pager-restore workarounds in `DataGridListPageBase.Restore.cs`, column-filter state in
`DataGridListPageBase.ColumnFilters.cs` and the filter-free page address in
`DataGridListPageBase.AddressFilters.cs`) owns:

- **Server-side paging through MudDataGrid `ServerData`.** `LoadServerDataAsync`
  (`DataGridListPageBase.PagedLoad.cs`) is a thin entry point over `LoadPagedAsync` and
  `FetchPagedAsync`. A page can run its own asynchronous step before every fetch through
  the `OnBeforeFetchAsync` hook (called in the paged fetch). The fetch flattens the
  grid's filter definitions into a dictionary keyed by column, with the newest row winning when the
  user stacks two filters on one column (`ExtractGridFilters`, `DataGridListPageBase.FetchParameters.cs`), then lets the page's own filter callback (search
  box, status dropdown) edit it through `ApplyAdditionalFilters`: an injected filter that
  collides with a grid column filter does not overwrite it but moves to the aliased key
  `QueryFilterKeys.Alias(key, SearchTag)` (`Name~search`), which the server resolves to the
  same property and ANDs, so one column can carry two keys. Sort is resolved once, when the load
  starts, and passed into the fetch (`ResolveSortParameters`, called in `LoadPagedAsync` at
  `DataGridListPageBase.PagedLoad.cs`, defined at `DataGridListPageBase.FetchParameters.cs`:
  it reads the grid's own `SortDefinition` through `ExtractSortParameters`, and falls back to
  the sort restored from the query string when the grid has not picked one up yet, which is the
  normal case on a first fetch with a URL-driven sort), and the grid's zero-based page is converted
  to the API's one-based `pageNumber` (`DataGridListPageBase.PagedLoad.cs`).
- **A page past the end falls back to the last page.** `FetchWithinRangeAsync`
  (`DataGridListPageBase.PagedLoad.cs`) refetches the last page when the requested one comes
  back empty while `TotalItems` is above zero (a hand-typed or stale `?p=` past the end, or rows deleted
  since), and `MovePagerToRows` moves the pager to the page whose rows the grid receives, so the grid never
  shows no rows under a non-empty total.
- **The newest load owns the grid.** MudDataGrid applies whichever `ServerData` call completes last,
  so a superseded paged call does not hand back its own result: `NewestPagedResultAsync`
  (`DataGridListPageBase.PagedLoad.cs`, tracking `_newestPagedLoad`, `DataGridListPageBase.cs`) answers it with the newest load's result. A load checks it is
  still current (`IsCurrentLoad`, `DataGridListPageBase.Fetch.cs`) and `ThrowIfSuperseded` after each fetch, so only the newest load writes rows, flags and the empty state.
- **Cancellation-token management.** Each fetch swaps in a fresh source before tearing down the
  previous one, tolerating the `ObjectDisposedException` race a debounced reload after disposal would
  otherwise raise (`ResetCancellationTokenAsync`, `DataGridListPageBase.Fetch.cs`); during SSR
  pre-render the token additionally times out after `PrerenderFetchTimeoutMs` (5000 ms) so a cold
  backend cannot block the page load (`DataGridListPageBase.cs`, `CreateFetchCts`, `DataGridListPageBase.Fetch.cs`, the timeout applied).
- **An opt-in virtualized fetch path.** A page that overrides `VirtualizeGrid`
  (`DataGridListPageBase.cs`, default false) binds MudDataGrid `VirtualizeServerData` to
  `LoadVirtualizedServerDataAsync` (`DataGridListPageBase.Fetch.cs`), which maps the requested
  row window onto the same page-based fetch delegate (one or two pages, trimmed to the window)
  through the same `RunFetchAsync` and `ExtractGridFilters`, so a page switches to
  virtualization without a second API contract. A virtualized grid renders no pager, so the
  pager-restore workarounds are skipped for it (`RestoreGridStateAsync`, `DataGridListPageBase.Restore.cs`, the skip).
- **A `LoadFailed` flag that distinguishes error-with-retry from genuinely empty**
  (`DataGridListPageBase.cs`). The paged grid, virtualized grid and mobile paths share one fetch
  wrapper, `RunFetchAsync` (`DataGridListPageBase.Fetch.cs`), which clears the flag and
  sets it on a thrown fetch of the current load; a thrown fetch from a superseded load
  returns its cancelled result and leaves the flag alone, since it describes a query nobody
  is showing. `FailedFetch` sets it on a failed `Result`. A failed fetch renders
  zero rows, which is visually identical to an empty list once the error snackbar expires, so pages
  branch on this flag in `NoRecordsContent` instead of showing the "no records" state.
- **An `EmptyConfirmed` flag for the genuinely empty case** (`DataGridListPageBase.cs`). It is
  true only when the newest load completed with `TotalItems == 0` (set at
  `DataGridListPageBase.PagedLoad.cs` and `DataGridListPageBase.Fetch.cs` and `DataGridListPageBase.Layout.cs`, cleared by `RunFetchAsync` at
  `DataGridListPageBase.Fetch.cs`) and only while the renderer is interactive, and a page binds
  it to `ListNoRecordsContent.EmptyConfirmed`, so the "no records" text does not flash before a
  non-empty page arrives.
- **Viewport-driven mobile card state.** `IsMobile` (`DataGridListPageBase.cs`) flips from the
  browser-viewport observer (`NotifyBrowserViewportChangeAsync`, `DataGridListPageBase.Layout.cs`)
  below the 960 px Sm breakpoint (`BreakpointConstants.IsMobileBreakpoint`, `DataGridListPageBase.Layout.cs`; the sidebar collapses separately, below 1024 px, `.../MMCA.Common.UI/Common/BreakpointConstants.cs`), and the card view has its own paged fetch path
  (`MobileItems` / `MobileTotalItems` / `MobileCurrentPage` / `MobilePageSize`, `DataGridListPageBase.cs`; `LoadMobileDataAsync`, `DataGridListPageBase.Layout.cs`).
- **List state persisted and restored three ways.** `ListPageState`
  (`.../MMCA.Common.UI/Services/ListPageStateService.cs`) carries page, page size, mobile page, sort,
  density, filters and scroll position; `ListPageStateService` holds it in memory and mirrors
  it to `sessionStorage`, and `ListPageQueryStateService`
  (`.../MMCA.Common.UI/Services/ListPageQueryStateService.cs`) encodes it into the URL. The URL is
  the source of truth on initialization (filters excepted on a page that opts in to the last bullet
  below), with the in-memory entry as the fallback and scroll position
  read only from it (`DataGridListPageBase.cs`); writes go to all three (`SaveCurrentState`, `DataGridListPageBase.StatePersistence.cs`). Column filter state is restored and persisted
  through the `ColumnFilters` partial (`ResolveColumnFilters`, `DataGridListPageBase.ColumnFilters.cs`); a save that passes no column filters, as the mobile
  card path does (`DataGridListPageBase.Layout.cs`), keeps the saved ones
  (`DataGridListPageBase.StatePersistence.cs`). Deferred writes are dropped once the user has
  navigated away, because the route is pinned at initialization rather than read from the live URI
  at write time (`_ownRoutePath`, field at `DataGridListPageBase.cs`, pinned, read by
  `GetRoutePath`, `DataGridListPageBase.Navigation.cs`; `IsOwnRouteCurrent`).
- **An opt-in that keeps filters out of the address.** A page searched by personal data can
  override `KeepFiltersOutOfUrl` (`DataGridListPageBase.cs`, default false). Its address then carries page,
  page size, sort and density but no filter (`AddressState`,
  `DataGridListPageBase.AddressFilters.cs`), and the filters are restored from the in-memory entry or
  from `sessionStorage` (`ResolveOpeningState`, `ResolveLateRestore`). A link that does carry
  filters is honored, then its filters are moved out of the address (`DropFiltersFromAddress`). The
  framework's `UserAdminList<TUser>` and ADC's `AttendeeSearchPanel` opt in. No other list page does, Store's
  `CustomerList` included, so their filters stay in the address.

**Twenty-one application types inherit this base** (as of 2027-01-01): thirteen in ADC (six directly, seven through the abstract
`Pages/Common/EventFilteredListPageBase.cs`) and eight in Store, twenty of them routable list
pages plus ADC's non-routable `AttendeeSearchPanel`
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/CheckIns/AttendeeSearchPanel.razor.cs`).
The framework itself adds one more: the generic `UserAdminList<TUser>`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Administration/UserAdminList.razor`), which
binds `EmptyConfirmed` like the application pages.
ADR-056 owns the render-mode aspect of the same type (the `PersistentComponentState` pre-render
handoff and the `InteractiveAuto` registration) and inventories the same set of pages.

## Rationale
- **A hand-written typed base beats a generated client here because the surface is already generic.**
  ADR-034 collapsed N entity endpoints into one shape, so there is exactly one client shape to write.
  A generator would emit N near-identical clients from an OpenAPI document, add a build step and a
  regeneration discipline, and still need hand-written policy for retry, idempotency and error
  extraction. The typed base gives compile-time DTO safety for the same cost as the generic call.
- **User-facing retry belongs where the user is.** The client base retries a browser-to-gateway call
  the user is waiting on, with second-scale backoff a person will tolerate; ADR-009's standard handler
  is tuned for server-to-server hops. Keeping them separate lets each move on its own.
- **One key per logical operation is the only version of ADR-017 that works.** The server dedups on the
  key; if the client minted a new one per attempt, a retried create would produce a second record,
  which is precisely the failure the filter exists to prevent. Setting the header on the client that
  serves every attempt makes the invariant structural rather than a rule to remember.
- **Returning the domain error is what makes failures speakable.** The API already returns a
  specific business reason; a client that answered with a generic status-code exception would throw
  that reason away. The original design extracted the reason and rethrew it, which preserved the
  wording but kept the failure in the exception channel; returning a `Result` preserves the wording
  **and** the category, so a page can turn a 404 into an empty state and a 401 into a redirect
  instead of pattern-matching on message text ([ADR-013](013-result-pattern.md)).
- **The list page is repeated across both apps, so it is worth a base class.** Paging, cancellation,
  filter and sort extraction, viewport switching, error state and state restoration are identical
  across every list in both apps; a hand-rolled copy per page is a fresh chance each time to get the
  cancellation race or the empty-versus-failed distinction wrong.

## Trade-offs
- **No generated client means drift is caught at runtime, not at build time.** A server-side rename of
  a query parameter or a DTO property does not fail the UI build; it fails the call. The mitigation is
  that both halves live in one solution and share the DTO types, so the common case (a DTO change) is
  a compile error anyway, and so is a renamed request property wherever the client sends the API's own
  request record. A body built as an anonymous object is still exposed (ADC's join creates, `ChildEntityServices.cs`), and so is the query-string vocabulary, which is asserted on each
  side separately (`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/ModelBinders/QueryFilterModelBinderTests.cs`
  for the binder, `EntityServiceBaseTests.cs` for the emitter) rather than end to end.
- **Retry budgets stack across hops, and are deliberately bounded rather than eliminated.** A host that
  calls `AddServiceDefaults` applies the standard resilience handler to every factory client through
  `ConfigureHttpClientDefaults` (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`).
  On `"APIClient"` the two layers stack only where a host keeps that handler: Helpdesk's web head
  does (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs`, with `AddUIShared` in
  `Hosting/SignInHosting.cs`), while the ADC and Store web heads run on `AddMmcaBlazorWebHost`, which
  removes it, and a WebAssembly or MAUI head never adds it. Because the UI base already makes up to
  four attempts and later hops add their own, the shared
  per-hop retry count is pinned to **one**
  (`HttpResilienceDefaults.cs`, reasoned, applied at `Extensions.cs`), with the reason stated in both
  places: full budgets at every hop turned a backend brownout into an up-to-16x request storm. The
  shared handler also never replays a POST or PATCH
  (`options.Retry.DisableFor(HttpMethod.Post, HttpMethod.Patch)`, `Extensions.cs`), because a
  timed-out attempt may still be running server-side and the handler does not look for an
  idempotency key (even on `"APIClient"`, where the UI base's creates and join POSTs do carry one),
  so a client create is retried only by the UI base, under its key. It also wraps the handler's own
  `ShouldHandle` (`Extensions.cs`) to refuse two responses the UI base refuses too: a 429
  whose `Retry-After` exceeds `MaxRetryAfterWait` (the same `RetryAfterHeader.ExceedsRetryBudget`
  check), so a rate-limited request is retried at neither layer rather than held open for
  the rest of the window, and a 500 marked `CommitOutcomeUnknown`, so
  a PUT or DELETE is not run again against a write that may be durable. The cost is that,
  where more than one layer retries, the effective attempt count for a UI action is a product of the
  layers and cannot be read off any one alone.
- **The retry policy is `static` and not configurable.** `RetryPolicy` is a `protected static readonly`
  field (`AuthenticatedServiceBase.cs`), so its counts and delays are compile-time constants shared
  by every service in the process. A per-endpoint or per-environment retry profile would need a change
  to the framework, not configuration.
- **Only the framework bases' creates, updates and join POSTs get an idempotency key automatically.**
  `EntityServiceBase.AddAsync` and `UpdateAsync` and both `ChildEntityServiceBase.PostAsync`
  overloads mint one (`EntityServiceBase.cs`; `ChildEntityServiceBase.cs`).
  Any non-CRUD write (a hand-written POST on a service deriving from `AuthenticatedServiceBase`,
  such as `CartStateService`) has to pass a key to `SendRequestAsync` itself, and nothing fails the
  build if it does not. The omission mostly costs resilience rather than correctness: `RetryPolicy`
  never replays a keyless POST or PATCH that got a response (`IsReplaySafe`, `AuthenticatedServiceBase.cs`), and resends one that failed in transport only when it
  failed before it was sent, provided `AuthDelegatingHandler` saw the failure and marked it
  (`IsRetryableException`; the mark at `AuthDelegatingHandler.cs`, the call). An exception raised outside that handler carries no mark and keeps the retry,
  so the guarantee is "not resent once the handler saw it fail", not an absolute no-duplicate
  rule; any other transient fault on such a write surfaces to the user instead of being absorbed.
- **The list-page base is deep.** It coordinates render-mode-aware persistence, three state stores, JS
  interop for scroll tracking, and two MudDataGrid v9 parameter-setter workarounds
  (`RestoreCurrentPageAfterRowsPerPageReset`, `DataGridListPageBase.Restore.cs`, and the
  `RestoreGridStateAsync` safety net), spread across the main file and its partial siblings. That depth is the price of every list page behaving
  identically, but it makes the base itself the hardest type in the UI package to change safely.

## Revision (2026-10-01)
The Blazor Server per-circuit state rule is recorded as a Decision bullet. It was already enforced
but not written down: UI assemblies carry no mutable static members outside a subclass's
`AllowedStaticMembers` list (Common exempts only `ErrorMessages._localizer`) and `*StateService` /
`*StateContainer` types are never registered as singletons, held by
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Ui/StateManagementConventionTestsBase.cs`
and its subclasses in Common (`StateManagementConventionTests.cs`), ADC and Store; MMCA.Helpdesk has none. Store's `CartStateService` now derives from
`AuthenticatedServiceBase` (`CartStateService.cs`) and uses the inherited `RetryPolicy` and
`NewIdempotencyKey()` instead of local copies, so the direct-root count is twenty and the
Trade-offs bullet no longer calls it code outside the hierarchy. Store's `EmailConfirmationService`
no longer exists, so the `EntityServiceBase` count is eighteen. `LoadFailed` is now set in the
shared fetch wrapper `RunFetchAsync` (`DataGridListPageBase.cs`) and its `FailedFetch` helper rather than at
four per-path sites. The client data-access contract itself and its rationale are unchanged.

## Revision (2026-10-06)
- The retry bullet now records that `IsRetryableResponse` consults `IsReplaySafe`
  (`AuthenticatedServiceBase.cs`), so a POST or PATCH with no `Idempotency-Key` is never
  replayed, and that `onRetry` disposes every retried response. The idempotency-key
  trade-off is restated accordingly: a missing key now costs transient-fault absorption, not a
  duplicate record.
- The read-cache bullet now records `InvalidateAfterWrite` (`EntityServiceBase.cs`): a write
  invalidates the endpoint unless every error is a pre-write refusal (`IsRejectedBeforeWrite`), so a 412, 404, 409, 5xx or transport failure invalidates like a success. The earlier
  "a rejected write invalidates nothing" held only for that pre-write set.
- `GetPagedAsync` records the `PagedIncludeFKs` override (`EntityServiceBase.cs`), and both
  `SendRequestAsync` overloads are recorded as taking the idempotency key and `If-Match` value.
- The direct-root count is twenty-two, not twenty: Common's `LegalAcceptanceUIService`
  (`LegalAcceptanceUIService.cs`) and Store's `UserDataService` (`UserDataService.cs`) were
  missing. The `EntityServiceBase` (eighteen) and `ChildEntityServiceBase` (four) counts were
  recounted and hold.
- Line anchors into `AuthenticatedServiceBase`, `EntityServiceBase`, `ResultUiExtensions`, the UI
  `DependencyInjection`, `EventService`, `SpeakerService`, `CartStateService` and
  `DataGridListPageBase` were re-verified against current source.

## Revision (2026-10-07)
Re-verified against current source. The client data-access contract, the retry policy, the
idempotency-key mint and the adoption counts are unchanged; three behaviors around them were not recorded.
1. The `"APIClient"` registration now records the opt-in same-origin proxy: the base address is
   `SameOriginApiEndpoint` when set, else `ApiEndpoint`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`), and when
   `Api:SameOriginApiEndpoint` is configured an innermost
   `SameOriginProxyRequestHandler` joins the chain.
2. The stacked-retry trade-off now records that the shared standard resilience handler never retries
   a POST or PATCH (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`), so only the
   UI base retries a client create.
3. A new Decision bullet records `IdempotentReadRetry`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/IdempotentReadRetry.cs`), the
   GET-only path that reuses `AuthenticatedServiceBase.SharedRetryPolicy`
   (`AuthenticatedServiceBase.cs`) for read services that create `"APIClient"` themselves without
   inheriting the root (the chain's `AuthDelegatingHandler` still attaches a stored bearer); seven
   call sites across six ADC files use it, four of them lookup services (for example
   `SpeakerLookupService.cs`) plus `LiveEventService.cs` and `NowNextService.cs`.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-19)
No decision changed. Store adopts `IdempotentReadRetry`: its two Sales lookup services, which create the
named `"APIClient"` themselves, now run every GET through the helper
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/Lookups/CustomerLookupService.cs`; `.../Services/Lookups/ProductVariantLookupService.cs`), so a transient 5xx, 408 or 429 on
those admin-grid enrichment reads gets the same policy the hierarchy uses rather than only the shared
handlers single retry. The Decision bullet no longer says Store does not call it, and the count moves
from seven call sites across six ADC files to eleven across eight files (ADC seven in six, Store four
in two).

## Revision (2026-10-21)
Re-verified against current source. The client data-access contract, the idempotency-key mint, the
`ChildEntityServiceBase` count (four) and the list-page paging, cancellation and state contract are
unchanged; the retry bullet understated the policy's exception arm, the `EntityServiceBase` count
missed two services and the list-page section omitted the virtualized fetch path.
1. The retry bullet now records the transport-failure arm. `BuildRetryPolicy`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs`)
   handles `HttpRequestException` through `IsRetryableException`, which reads the replay
   safety `AuthDelegatingHandler` stamps on the exception
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs`, `MarkReplaySafety` at `AuthenticatedServiceBase.cs`): a keyless POST or PATCH is resent
   only after a name-resolution, connect or TLS failure, and an unmarked exception keeps the retry.
   "A keyless write is never replayed" held for the response arm only; the idempotency-key
   trade-off is restated to match.
2. **Twenty** production services derive from `EntityServiceBase`, not eighteen: ADC's
   `UserListService` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/Services/UserListService.cs`)
   and Store's (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.UI/Services/UserListService.cs`)
   were missing, so the split is eleven in ADC, eight in Store and one in Common. The inventory no
   longer claims every service sits under an aggregate folder: those two and Store's
   `CustomerService`, `ProductService` and `CategoryService` sit at their module's `Services/` root.
3. `AuthDelegatingHandler` is recorded as the outermost of the handlers `AddUIShared` registers, not
   of the whole `"APIClient"` chain: on a host that calls `AddServiceDefaults`, the default
   resilience and service-discovery handlers wrap it (`Extensions.cs`). The
   idempotency-key trade-off now states the transport guarantee as "not resent once the handler saw
   it fail", since an exception raised outside that handler carries no mark and keeps the retry
   (`AuthenticatedServiceBase.cs`).
4. The list-page section now records the opt-in virtualized path: `VirtualizeGrid`
   (`DataGridListPageBase.cs`) and `LoadVirtualizedServerDataAsync`, which runs through
   the shared `RunFetchAsync` and `ExtractGridFilters`, with the pager-restore
   workarounds skipped for a virtualized grid. The `LoadFailed` bullet names three
   paths sharing the fetch wrapper, not two.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The client data-access contract, the idempotency-key mint, the
adoption counts and the list-page paging, cancellation and state contract are unchanged; the retry
policy and the shared handler gained a `Retry-After` bound that was not recorded, the list page
gained superseded-load handling, an `EmptyConfirmed` flag and filter aliasing.
1. The retry bullet now records the 429 bound: `IsRetryableResponse` refuses a 429 whose
   `Retry-After` exceeds `HttpResilienceDefaults.MaxRetryAfterWait` (eight seconds, `MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs`) through
   `RetryAfterHeader.ExceedsRetryBudget`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs`; `MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/RetryAfterHeader.cs`), and
   `RetryDelay` (`AuthenticatedServiceBase.cs`, used) waits out a 429
   `Retry-After` at or under the budget in place of the backoff (the budget test is a strict `>`, `RetryAfterHeader.cs`), while a 429 with no `Retry-After` keeps the backoff.
2. The stacked-retry trade-off now records that the shared standard resilience handler applies the
   same refusal by wrapping its `ShouldHandle`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`), so the shared handler's
   behavior is no longer only "one retry, never a POST or PATCH".
3. The list-page section now records that a superseded load does not own the grid:
   `NewestPagedResultAsync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs`)
   answers a superseded paged call with the newest result, `IsCurrentLoad` and
   `ThrowIfSuperseded` keep stale loads from writing state, and a thrown fetch from a
   superseded load no longer sets `LoadFailed`.
4. A new bullet records `EmptyConfirmed` (`DataGridListPageBase.cs`, set), the flag a page binds to `ListNoRecordsContent.EmptyConfirmed`.
5. The paging bullet no longer calls the emitted filters strictly one per column:
   `ApplyAdditionalFilters` (`DataGridListPageBase.cs`) moves a page-injected filter that
   collides with a grid column filter to `QueryFilterKeys.Alias(key, SearchTag)`, which the
   server ANDs on the same property.
6. The code references in this ADR were re-checked against the source.
7. The list-page inheritor count is now qualified as twenty application types (thirteen ADC, seven
   Store), and the framework's own `UserAdminList<TUser>`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Administration/UserAdminList.razor`) is
   recorded as a further inheritor.

## Revision (2026-10-28)
Re-verified against current source. The client data-access contract, the retry policy, the
idempotency-key mint, the `EntityServiceBase` count (twenty) and the `ChildEntityServiceBase` count
(four) are unchanged; Store added two services that use the shared policy, so two adoption counts moved.
1. `IdempotentReadRetry` has twelve call sites across nine files, not eleven across eight: Store's
   `BestSellerService`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/Storefront/BestSellerService.cs`)
   reads the storefront's Best Sellers rows through it: the home page's
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/Pages/Home/StoreHome.razor.cs`) and
   the catalog browse page's suggestions after an empty filtered search
   (`.../Pages/Catalog/CatalogBrowse.razor.cs`, `CatalogBrowse.Filters.razor.cs`). Store
   therefore has five in three files. The two lookup services enrich the admin grids, and the
   variant lookup also serves `BestSellerService` (`BestSellerService.cs`) and the public
   guest order page
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/GuestOrders/GuestOrderDetail.razor.cs`).
   ADC is unchanged at seven in six.
2. Twenty-three services take `AuthenticatedServiceBase` directly, not twenty-two: Store's
   `CheckoutApiService`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/Checkout/CheckoutApiService.cs`, base) joins `UserDataService` and `CartStateService`, and mints one idempotency key per
   guest action: order placement, the guest Stripe payment session and the guest
   order-link request.
3. `CartStateService` mints one key per add request rather than per user action: the mint
   sits in `SendAddItemAsync`, called once per user add and once per line when
   `MergeGuestCartAsync` merges a guest cart on sign-in or checkout.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-11-17)
Two client behaviors changed in MMCA.Common v1.301.0 (MMCA.Common #758, the UI drift wave; plan in
the workspace `Docs/Planning/Drift/UiProjects-plan.md`). The hierarchy, the retry policy, the
list-page contract and the adoption counts are unchanged.

1. **The client read cache is removed.** `EntityServiceBase` no longer takes an `IUiReadCache` and
   has no `ReadCache`, `GetCachedAsync` or `InvalidateAfterWrite`; all four reads dispatch through
   `SendGetAsync<T>`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs`, called). Why the tier went, and what was deleted with it, is
   recorded in ADR-026's Revision (2026-11-17). The Decision bullet that described the cache now
   describes the direct read, the `If-Match` bullet no longer ties a lost-response 412 to cache
   invalidation, and the ADR-040 entry under Related no longer names a client cache. Earlier
   revisions that mention the cache record it as it stood on their dates.
2. **`UpdateAsync` sends an `Idempotency-Key`.** The key is minted once, outside the retry, beside
   the `If-Match` value (`EntityServiceBase.cs`), and rides the same per-operation client as a
   default header, so a `PUT` whose first attempt landed and only lost its response is
   answered by the server's idempotency filter with the stored 204 rather than a 412 that would tell
   the user someone else changed the item. The idempotency bullet no longer says updates send no
   key; the tests pin a key on an update
   (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Api/EntityServiceBaseIdempotencyRetryTests.cs`)
   and the same key and `If-Match` on every retry. The `IdempotentReadRetry` bullet and the
   idempotency-key trade-off now name updates beside creates.

## Revision (2026-11-23)
Re-verified against current source. The hierarchy, the three-retry policy and its replay-safety
rules, the idempotency-key mint, the `EntityServiceBase` (twenty), `ChildEntityServiceBase` (four)
and `IdempotentReadRetry` (twelve in nine files) counts and the list-page contract are unchanged;
the backoff schedule shrank, the direct-root count grew, the bare-factory bearer claim no longer holds and
several behaviors were unrecorded.

1. **The backoff is 0.5s / 1s / 2s plus up to 250 ms of jitter**, not 2s / 4s / 8s plus 1000 ms
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs`, documented), so the three backoff waits come to under 4.25 s; a 429 waited out by its
   `Retry-After` can still take up to eight seconds per retry. `MaxRetryAfterWait` is still eight
   seconds (`MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs`),
   which the retry bullet still calls well past the longest backoff step (now about 2.25 s).
2. **The root's 401 handling is recorded.** `CreateAuthenticatedClientAsync` registers the store its
   bearer came from (`AuthDelegatingHandler.TrackTokenOwner`, `AuthenticatedServiceBase.cs`), the
   handler reports a 401 to that store for one renewal and passes the 401 through unreplayed
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs`),
   and a replaying service reads the renewed token through `StorageRenewsRejectedTokens`
   and `ReadRenewedAccessTokenAsync`. The lifecycle stays ADR-051's.
3. **A bare-factory client does not carry the signed-in user's bearer on Blazor Server.** The
   `IdempotentReadRetry` bullet said such calls carry it whenever a user is signed in; source says
   the handler's storage resolves in a separate DI scope (`AuthenticatedServiceBase.cs`, `AuthDelegatingHandler.cs`), and the Store comment records that on Blazor Server that
   store is empty, so the read went out anonymous
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/Lookups/CustomerLookupService.cs`).
   Store's `CustomerLookupService` now derives from the root and takes its client from
   `CreateAuthenticatedClientAsync` before calling the helper, so the
   bullet no longer describes the helper's callers as all outside the hierarchy;
   `ProductVariantLookupService` keeps the factory-only shape (`ProductVariantLookupService.cs`).
4. **Twenty-nine services take `AuthenticatedServiceBase` directly**, not twenty-three: ADC sixteen
   (unchanged), Common nine (adding `FeatureFlagAdminService`, `MachineClientAdminService`,
   `ViewAsGrantsService`, `AuditHistoryService` and `TwoFactorUIService`), Store four (adding
   `CustomerLookupService`).
5. **Store's quote requests carry a retry-only key.** `CheckoutApiService.GetQuoteAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/Checkout/CheckoutApiService.cs`, key, on a client from `CreateAuthenticatedClientAsync`, request built by
   `QuoteRequest`) and `CartStateService.FetchQuoteAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/ShoppingCarts/CartStateService.cs`, key) mint one key per quote, but the quote endpoint is `[NonIdempotent]`: the server
   ignores the key and re-prices each attempt, and the key only lets the client retry policy resend
   the POST (`CheckoutApiService.cs`). The keyed guest actions stay three: placement,
   the payment session and the order-link request; `ClaimGuestOrderAsync` and `CancelGuestOrderAsync` send no key.
6. **Common's per-circuit rule exempts four static members**, not one: `ErrorMessages._localizer`
   plus the three `SecureStoreTokenStorageService` statics
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Ui/StateManagementConventionTests.cs`, rationale).
7. **The list page clamps an out-of-range page and exposes a pre-fetch hook.** `FetchWithinRangeAsync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs`)
   refetches the last page when a page past the end comes back empty under a non-zero total, and
   `MovePagerToRows` moves the pager to match; `OnBeforeFetchAsync` runs before every fetch; column filter
   state is restored and persisted through the `ColumnFilters` partial
   (`DataGridListPageBase.ColumnFilters.cs`).
8. The code references in this ADR were re-checked against the source.

## Revision (2026-11-30)
Re-verified against current source. The hierarchy, the retry policy, the idempotency-key mint, the
counts and the list-page contract are unchanged; one sentence named a type that no longer exists.
MMCA.Common v1.323.0 removed `DomainException` and `DomainInvariantViolationException` (the whole
`MMCA.Common.Shared.Exceptions` namespace) and `DomainExceptionHandler`, since nothing threw them
(`MMCA.Common/CHANGELOG.md`; [ADR-013](013-result-pattern.md), Revision 2026-11-30). The
"dispatch returns a `Result`" bullet named `DomainInvariantViolationException` as the exception the
client used to rethrow; it now says "a domain exception" and records that the framework ships none.
The dispatch itself is unchanged: both `SendRequestAsync` overloads wrap the call in
`HttpResultExecutor.ExecuteAsync` and read through `ProblemDetailsResultReader`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs`).

## Revision (2026-12-06)
Re-verified against current source. The hierarchy, the three-retry policy and its backoff, the
idempotency-key mint for creates and updates, the `If-Match` carriage, the `Result` dispatch, the
`EntityServiceBase` (twenty) and `IdempotentReadRetry` (twelve in nine files) counts, the
twenty list-page inheritors and the list-page contract are unchanged; the join-entity base was
recorded wrongly, the dispatch moved to the root, two behaviors were unrecorded and two counts were wrong.

1. **`ChildEntityServiceBase` calls are keyed and retried.** The Decision bullet said the base
   issues its calls outside `RetryPolicy` with no idempotency key, and the Trade-offs said its
   POSTs send no key and its calls are not retried. Source says both `PostAsync` overloads
   dispatch through the inherited `SendRequestAsync` with a key minted once per call
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/ChildEntityServiceBase.cs`), which runs `RetryPolicy`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs`), and `DeleteByIdAsync` goes through the same policy with no key. The Decision bullet now says so, the idempotency bullet names the join POSTs, the
   idempotency-key trade-off names them among the automatic keys, and the "not retried" trade-off
   is removed.
2. **`SendRequestAsync` and `CreateRequestClientAsync` live on `AuthenticatedServiceBase`**
   (`AuthenticatedServiceBase.cs`), not on `EntityServiceBase`, so the
   dispatch, `Result` and `If-Match` bullets cite the root. The non-CRUD bullet no longer says
   those services call `RetryPolicy` by hand: `LivePollUIService` and `SessionQuestionUIService`
   pass keys to the inherited `SendRequestAsync`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Services/SessionLive/LivePollUIService.cs`; `.../SessionQuestionUIService.cs`), and a hand-run policy remains only where
   `SendRequestAsync` cannot express the dispatch (for example
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Sessions/Selection/SessionSelectionService.cs`),
   and the dispatch bullet now limits its "every dispatch" claim to the framework bases, because
   Store's guest claim and cancel send once through `CreateAuthenticatedClientAsync` with no
   `SendRequestAsync` and no retry (`CheckoutApiService.cs`). Store's `CartStateService` likewise sends most writes through `SendRequestAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/ShoppingCarts/CartStateService.cs`) and runs `RetryPolicy` by hand only;
   `CheckoutApiService.GetQuoteAsync` dispatches through `SendRequestAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/Checkout/CheckoutApiService.cs`).
3. **A `CommitOutcomeUnknown` 500 is never retried.** The retry bullet listed the response rules
   without it: `IsRetryableResponse` refuses such a 500 whatever the request, keyed or not
   (`AuthenticatedServiceBase.cs`, remarks), and the shared Aspire handler's
   `ShouldHandle` wrap refuses it too
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`, reasoned). The
   retry bullet and the stacked-retry trade-off now record it.
4. **`GetAllAsync` re-reads a truncated set.** When the GET-all answer is cut at the server's
   `ApplicationSettings.MaxPageSize` (server side
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`, page
   size, cap), the whole set is read again through `/paged` in stable id
   order (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs`, remarks, `AllPagesUrl`). The query bullet now records it.
5. **Three services derive from `ChildEntityServiceBase`**, not four:
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/ChildEntityServices.cs`; is the static `ChildEntityDeletePath` helper. No other derivative
   exists in ADC, Store, Common or Helpdesk source.
6. **ADC's thirteen list pages split six direct and seven through `EventFilteredListPageBase`**
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/EventFilteredListPageBase.cs`),
   not seven and six: `ActivityList`, `PartnerList`, `PublicSpeakerList`, `RoomList`,
   `SessionList`, `SpeakerList` and `SponsorList` take the event-filtered base. The totals hold.
7. **Store's `ProductVariantLookupService` constructor takes the factory and
   `IOptions<ApiSettings>`**
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/Lookups/ProductVariantLookupService.cs`),
   not the factory alone; it still takes no token store, so the bare-factory point stands.
8. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The hierarchy, the retry policy, the idempotency-key mint, the
`Result` dispatch, the adoption counts and the list-page contract are unchanged; the per-circuit
rule's reach and the `IdempotentReadRetry` callers were recorded wrongly, and the list-page base is now split
across partial files.

1. **The per-circuit UI state rule runs in all four repos.** The Decision bullet said MMCA.Helpdesk
   declares no subclass; it declares one
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Ui/StateManagementConventionTests.cs`)
   with no `AllowedStaticMembers` override, so it exempts nothing. The bullet now lists it beside
   Common, ADC and Store.
2. **Common's `ApiFileFetcher` runs its GET through `IdempotentReadRetry`.** The bullet said the rest
   of Common does not call the helper; `ApiFileFetcher` executes through its internal `Policy`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/ApiFileFetcher.cs`, property at
   `IdempotentReadRetry.cs`), so the bullet now says the public entry point is still only
   `GetAsync` and names this framework caller. Helpdesk still has none. The twelve
   application call sites across nine files hold.
3. **`DataGridListPageBase<TDto>` is split across partial files.** The class is at
   `DataGridListPageBase.cs` with ten partial siblings, so the list-page section cites each
   member in the file that declares it, and the sort is recorded as resolved once at load start in
   `LoadPagedAsync` (`DataGridListPageBase.PagedLoad.cs`) and passed into the fetch.
4. The code references in this ADR were re-checked against the source. `DataGridListPageBase` is split across
   partial files: paged loading is in `DataGridListPageBase.PagedLoad.cs`, filter and sort parameter building
   in `DataGridListPageBase.FetchParameters.cs`, the virtualized load and the shared fetch wrapper in
   `DataGridListPageBase.Fetch.cs`, the viewport and mobile loading in `DataGridListPageBase.Layout.cs`, state
   saving in `DataGridListPageBase.StatePersistence.cs`, route handling in
   `DataGridListPageBase.Navigation.cs` and state restore in `DataGridListPageBase.Restore.cs`. The removal of
   the client rethrow exception types is recorded in `MMCA.Common/CHANGELOG.md`.

## Revision (2026-12-18)
Re-verified against current source. The hierarchy, the retry policy, the idempotency-key mint, the
`Result` dispatch, the `IdempotentReadRetry` call sites (twelve in nine files), the twenty list-page
inheritors and the list-page contract are unchanged. Sharing behavior in five app services, most of it
older than this revision, is now recorded, and one service was split across partial files.

1. **Store's guest-cart merge is single-flight**, which earlier revisions did not record.
   `MergeGuestCartAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Services/ShoppingCarts/CartStateService.cs`)
   starts `MergeGuestCartCoreAsync` only when no merge is in flight for that customer, so concurrent callers share one merge. The per-line add, and its one key per request,
   is unchanged.
2. **`CartStateService` is a partial class.** `FetchQuoteAsync` is in `CartStateService.Quote.cs`
   (key, hand-run `RetryPolicy`, `QuoteRequest`). The reason its key is retry-only is
   now cited where it is stated, at `CheckoutApiService.cs` and the `[NonIdempotent]` attribute
   at `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/OrderQuotesController.cs`.
3. **Four ADC reads are memoized per scope.** Their `IdempotentReadRetry` GETs run behind a
   `ScopedMemo` that reuses a successful read. Three hold it for 5 minutes, which earlier revisions did
   not record, under `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/`:
   `Speakers/SpeakerLookupService.cs`, `Events/EventLookupService.cs` and
   `Categories/CategoryItemLookupService.cs`. The fourth is new:
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Services/SessionLive/LiveEventService.cs`
   holds its published events read for 60 seconds.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)
The decision is unchanged. Three facts moved.
1. **A write whose first attempt is still running is retried.** The server answers such a repeat with a
   409 it marks (`IdempotentRequestInFlight`, [ADR-017](017-request-idempotency.md)), and `RetryPolicy`
   waits and sends the same key again
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs`).
   Before, the user saw a conflict for a write that was about to succeed. A service on the framework
   bases gets this with no change.
2. **Store sends the API's own request records.** Its product, category, customer, inventory and cart
   services used to post anonymous objects, so a renamed property failed only at runtime. The records
   now sit in each module's Shared project, under the aggregate's `Requests` folder (for example
   `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Shared/Customers/Requests/CustomerChangeNameRequest.cs`),
   and the UI and the API use the same type. A new write should do the same.
3. **Direct-root services stay at twenty-nine, split differently.** Store's `UserDataService` is gone
   and the framework gains `AccountUIService`, which deletes the signed-in user's account for both apps
   ([ADR-076](076-data-subject-export.md)).

## Revision (2027-01-01)
Re-verified against current source. The hierarchy, the client retry policy, the idempotency-key mint,
the `If-Match` carriage, the `Result` dispatch and the `EntityServiceBase` (twenty) and
`ChildEntityServiceBase` (three) counts are unchanged. The bearer on a bare-factory client, the
handlers on `"APIClient"` and the list page's address were recorded wrongly or incompletely, and four
counts moved.

1. **A bare-factory client carries the signed-in user's bearer on Blazor Server.** The
   `IdempotentReadRetry` bullet said the handler-scope storage is empty there, so the read goes out
   anonymous. `AddCommonServerTokenStorage`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs`) registers
   `CircuitRoutedTokenStorage`, which forwards to the calling circuit's storage during its inbound
   activity and answers from the request's cookie during the prerender. A permission-gated read no
   longer has to derive from the root: Store's `OrderReportService` does not.
2. **The two retry layers do not stack on every host.** `AddMmcaBlazorWebHost` calls
   `AddServiceDefaults` and then `RemoveApiClientResilienceHandler`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`), so the
   ADC and Store web heads run only the client base's retries on `"APIClient"`. The retry bullet
   already said so; the root bullet and the stacked-retry trade-off now agree with it and name
   Helpdesk's web head as the host where both layers run.
3. **Other registrations add handlers to `"APIClient"`.** The root bullet said the chain holds only
   the two handlers `AddUIShared` adds. It now names browser-origin forwarding and
   `TrustedCallerHandler` on Blazor Server, `BrowserHostTenantHandler` on Helpdesk's web head, and
   `MauiAppUserAgentHandler` on MAUI.
4. **`KeepFiltersOutOfUrl` is recorded.** A page that opts in keeps its filters in the tab's saved
   state and out of its address
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.AddressFilters.cs`),
   so on `UserAdminList<TUser>` and `AttendeeSearchPanel`, the two pages that opt in, the URL is the
   source of truth for filters only when a link carries them, and it then loses them.
5. **Adoption counts.** Store's `OrderReportService` takes `IdempotentReadRetry` to thirteen call
   sites across ten files, `StaffProductVariantLookupService` takes the direct
   `AuthenticatedServiceBase` count to thirty, and `OrdersToPack`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Packing/OrdersToPack.razor.cs`) takes
   the list-page inheritors to twenty-one, twenty of them routable. Common's per-circuit rule exempts
   five static members, with `SecureStoreTokenStorageService._processUserClaimsChanged` added
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Ui/StateManagementConventionTests.cs`).
   The number of partial files behind `DataGridListPageBase<TDto>` is no longer stated.

## Related
[ADR-034](034-generic-entity-query-layer.md) (the server surface this contract calls, and the filter
grammar the client constructs), [ADR-017](017-request-idempotency.md) (the server-side filter whose
client half is specified here: who mints the key and what keeps it constant),
[ADR-051](051-client-auth-token-lifecycle.md) (how the bearer token this base attaches is obtained,
stored and refreshed across render modes), [ADR-009](009-resilience-and-recovery-objectives.md) (the
server-to-server resilience handler whose budget interacts with, but does not replace, the client
retry), [ADR-056](056-blazor-render-mode-strategy.md) (the render-mode aspect of
`DataGridListPageBase<TDto>`, including the pre-render data handoff and the same inheritor
inventory), [ADR-035](035-optimistic-concurrency.md) (the concurrency token whose `If-Match` carriage
this base owns), [ADR-040](040-authenticated-output-caching-for-public-reads.md) (the server-side
output caching of public reads; this base keeps no client read cache, see
[ADR-026](026-caching-strategy.md), Revision 2026-11-17).
