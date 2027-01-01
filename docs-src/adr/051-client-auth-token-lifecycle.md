# ADR-051: Client-Side Authentication Token Lifecycle Across Render Modes

## Status
Accepted (2026-07-23). Revised 2026-08-07 (the SecureStorage-backed MAUI storage is hoisted from
the apps into the framework's MAUI-TFM package). Revised 2026-08-14 (`SetTokensAsync` writes the
refresh token and the access token under one shared guard, so a failed refresh-token write also drops
both tokens). Revised 2026-08-31 (MAUI storage splits into a freshness layer over a raw
`ISecureTokenStore`, and all three storage services carry the 30-second expiry check plus
single-flight refresh). Revised 2026-10-01 (citations re-anchored; the `SkipBearer` exemption and the
browser `SetTokensAsync` throw on a failed cookie write recorded). Revised 2026-10-06: the browser
refresher reports a three-way `TokenAcquisition`, the browser storage services hold a 15-second
anonymous grace, the MAUI single-flight is process-wide, and the bearer handler leaves an existing
`Authorization` header alone. Revised 2026-10-07: on the same-origin API proxy hosts (both
consumers) the Blazor Server circuit refreshes and seeds cookies through a protected handoff, the
browser receives only a claims-only token, and the proxy strips and re-stamps the bearer; the MAUI
refresher treats a 409 as transient and keeps the stored pair. See the Revisions below. Revised
2026-10-21: the MAUI refresher reports no session only for a refused token (400, 401 or 403), no
stored pair or an empty access token (other failures are unavailable), the Server storage is
recorded as seeing a non-null `HttpContext` on the circuit and telling it from the prerender by a
hub-connection request and by memory authority, both browser storage services discard a hydrate
overtaken by a login or logout, and the bearer handler marks replay safety on a transport failure;
anchors refreshed. Revised 2026-10-26: both browser storage services raise `SessionEnded`
(`ISessionAwareTokenStorage`) when a held session ends on the server and the auth-state provider
signs the shell out on it (no MAUI equivalent), the WASM clients pre-hydrate the token through
`TokenHydrationWarmup`, and Decision anchors are refreshed. Revised 2026-10-28: anchors refreshed
after the 2026-10-27 ADC and Store Server host `Program.cs` changes. Revised 2026-11-23: the
MAUI freshness layer is `SecureStoreTokenStorageService` in MMCA.Common.UI (only the raw store stays
in the MAUI package), all three storage services are session-aware so the MAUI head also signs out on
a definitive "no session", an API 401 to a request that carried a bearer now drives one refresh
through `RenewRejectedAccessTokenAsync`, the auth-state provider forgets list-page state rather than
a UI read cache, and the Server host wiring is recorded in the shared `AddMmcaBlazorWebHost`.
Revised 2026-12-03 (MMCA.Common v1.331.0): the server is the only writer of the browser session
cookies, the browser sync only clears them, and `/auth/session/token` always answers a claims-only
token; see the Revision (2026-12-03) at the end. Revised 2026-12-06: the Blazor Server
`ITokenStorageService` is a circuit router over `ServerTokenStorageService`, the auth-state provider
runs identity-transition participants on sign-in, sign-out and a server-ended session, the 30-second
skew is one shared `JwtTokenInfo` constant, the MAUI refresher treats an unreadable 2xx body as
unavailable, and the view-as overlay and the hub-handshake 401 are recorded; anchors refreshed
through MMCA.Common v1.338.0. Revised 2026-12-08: anchors refreshed against MMCA.Common v1.340.0
(the two UI registration files, the solution file and the windows MAUI CI job moved; no behavior
changed). Revised 2026-12-18: a Blazor Server circuit renews an API-refused token with a forced
refresh, the handoff endpoint answers 503 rather than 401 when the refresh could not be decided, and
the claim that a transient failure never ends a session is narrowed, because on WebAssembly an
identity outage does (a known limitation in Trade-offs); anchors refreshed through MMCA.Common
v1.346.0. Revised 2026-12-22 (MMCA.Common v1.350.0): that limitation is removed. `/auth/session/token` answers
503 for a refresh the identity endpoint could not decide, so a transient failure ends no session on any
head; see Revision (2026-12-22).
Revised 2026-12-23 (MMCA.Common v1.352.0): a renewed token that carries other claims about the user updates the
authentication state; see Revision (2026-12-23). Revised 2027-01-01: the auth-state provider and
all three storage services compare the token's expiry against an injectable `TimeProvider`.

## Context
ADR-022 and ADR-050 describe the two server halves of authentication: the Blazor host's
HttpOnly session cookie that survives SSR prerender (ADR-022), and the Identity service's single
rotating refresh token with reuse detection (ADR-050). Neither covers the client half: how a Blazor
or MAUI head actually holds an access token, attaches it to API calls, and reacquires one when it
nears expiry.

The awkward part is that the same UI code runs under three different render heads with three
different safe-storage stories:

- **Blazor Server** (interactive circuit): no direct DOM access from the server, JS interop is
  available only once the circuit is live, and during SSR prerender there is no circuit at all,
  only an `HttpContext`.
- **Blazor WebAssembly**: runs in the browser with a DOM and an XSS surface, so persisting a refresh
  token where JS can read it (localStorage) is unsafe.
- **MAUI** (Blazor Hybrid WebView): a native process with OS-backed secure storage and no
  cross-origin browser cookie jar to lean on.

A single access token acquisition path cannot serve all three: the browser heads must keep the
refresh token out of JS reach, while MAUI has no same-origin UI host to proxy a refresh through and
must talk to the API cross-origin. We wanted the application-facing surface (how a page reads auth
state, how an outgoing API request gets its bearer token) to be identical across heads, with the
head-specific storage and refresh mechanics hidden behind narrow abstractions.

## Decision
Model the client token lifecycle as three small abstractions (`ITokenStorageService`, the
freshness-checked persistence every caller consumes; `ISecureTokenStore`, raw persistence for the one
head that persists tokens itself; `ITokenRefresher` for reacquisition) plus a shared bearer-attaching
handler and a shared JWT-driven auth-state provider. Each head registers the implementations that
match its safe-storage story; the UI code above them never branches on render mode.

- **`ITokenRefresher` abstracts reacquisition, one implementation per head family.** The interface
  exposes a single `AcquireAccessTokenAsync` that returns a fresh access token or `null` when no
  valid session exists
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/ITokenRefresher.cs`, `ITokenRefresher.cs`). Where the refresh token lives and how rotation happens are internal to
  the implementation.
- **Browser heads refresh through the same-origin proxy.** `SameOriginProxyTokenRefresher` (the WASM
  client's refresher, and the Blazor Server default until the same-origin API proxy replaces it on
  the circuit, below) invokes `mmcaAuthSession.getToken` over JS interop
  (`SameOriginProxyTokenRefresher.cs`), which issues a
  `POST /auth/session/token` with `credentials:'same-origin'` so the browser sends its HttpOnly auth
  cookies and the UI host validates-or-refreshes server-side, returning a claims-only copy of the
  access token (below), never the credential
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/wwwroot/mmca-auth-cookie.js`). The refresh
  token never reaches JS. The script answers `null` for the endpoint's 401 and for a 2xx body that
  carries no token, and throws on any other non-OK status (`mmca-auth-cookie.js`). The refresher also implements
  `ISessionAwareTokenRefresher`, whose `TryAcquireAccessTokenAsync` returns a three-way
  `TokenAcquisition`: acquired, no session (a blank token), or unavailable when interop is missing
  (SSR prerender, disconnected circuit), the call is cancelled, or the request fails with anything but
  a 401, such as a 429 from the host limiter, a dropped connection, or the 503 with `Retry-After` that
  `/auth/session/token` answers for a refresh the identity endpoint could not decide
  (`SessionCookieEndpoints.cs`)
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/ISessionAwareTokenRefresher.cs`, `TokenAcquisition.cs`, `SameOriginProxyTokenRefresher.cs`). The plain
  `AcquireAccessTokenAsync` collapses that to the token or `null`, so it never throws
  (`SameOriginProxyTokenRefresher.cs`).
- **On a same-origin API proxy host the browser never holds a credential.** Both consumer Server
  hosts build through the shared `AddMmcaBlazorWebHost` and `UseMmcaBlazorWebPipeline`
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, `Program.cs` on net11.0 and `Program.cs` on the net10.0 line; `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`, `Program.cs`), which call
  `AddCommonSameOriginApiProxy` and `MapCommonSameOriginApiProxy`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`, `BlazorWebHostExtensions.cs`; ADR-131). That call replaces the Server circuit's `ITokenRefresher` with `HandoffTokenRefresher` and its
  `ISessionCookieSync` with `HandoffSessionCookieSync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyServiceExtensions.cs`).
  They call `mmcaAuthHandoff.getToken` / `mmcaAuthHandoff.setCookie`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/HandoffSessionServices.cs`, `HandoffSessionServices.cs`, `mmca-auth-cookie.js`) against `/auth/session/handoff` and
  `/auth/session-cookie/handoff` (`SessionHandoffEndpoints.cs`), so the page carries only
  `SessionHandoffProtector` ciphertext and the circuit opens it server-side; a handoff it cannot open
  is unavailable, not "no session" (`HandoffSessionServices.cs`). So is a refresh the identity
  endpoint could not decide: `/auth/session/handoff` answers it 503 with `Retry-After` and keeps 401
  for a session that is over, and the script throws on the 503 (`SessionHandoffEndpoints.cs`, `mmca-auth-cookie.js`, `HandoffSessionServices.cs`). Boot fails if a later registration
  displaces either replacement (`SameOriginApiProxyEndpointExtensions.cs`). The
  WASM client's `/auth/session/token` always answers with an unsigned `alg:none` claims copy rather
  than the access token
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieEndpoints.cs`, `SessionClaimsToken.cs`).
- **MAUI refreshes directly against the API.** `DirectApiTokenRefresher` reads the stored access and
  refresh tokens out of OS SecureStorage through `ISecureTokenStore`, posts them to the API's
  cross-origin `auth/refresh` endpoint, and persists the rotated pair back
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/DirectApiTokenRefresher.cs`, `DirectApiTokenRefresher.cs`).
  It is an `ISessionAwareTokenRefresher` too: a `409 Conflict` (`Auth.RefreshSuperseded`) is
  transient and never clears the stored pair, answering with a newer pair another refresh in this
  process already stored or otherwise unavailable, so a stolen-and-rotated token is caught by the
  server's reuse detection (BR-206) on the next presentation (`DirectApiTokenRefresher.cs`). Only a refusal of the
  presented token (400, 401 or 403) is no session; every other non-success status (a 408, a 429, a
  5xx) is unavailable (`DirectApiTokenRefresher.cs`, rationale at
  `DirectApiTokenRefresher.cs`), and so are a dropped connection and an `HttpClient` timeout the
  caller did not request (`DirectApiTokenRefresher.cs`), and a 2xx whose body does not
  deserialize as the token document, which keeps the pair (`DirectApiTokenRefresher.cs`).
  No session is also the answer when no pair is stored (`DirectApiTokenRefresher.cs`) and when
  a success body carries an empty access token (`DirectApiTokenRefresher.cs`). The MAUI
  storage hydrates through the session-aware
  `TryAcquireAccessTokenAsync`: an unavailable result reaches its callers as a `null` bearer and
  leaves the stored pair alone, while a definitive "no session" for a held pair clears it and raises
  `SessionEnded`; only a refresher that is not session-aware takes the collapsing
  `AcquireAccessTokenAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/SecureStoreTokenStorageService.cs`, `SecureStoreTokenStorageService.cs`).
  It takes the raw store rather than `ITokenStorageService` on purpose: every operation it performs is
  a raw read or write, and depending on the freshness-checking storage instead would close the loop and
  let a refresh re-enter the acquisition that started it (`DirectApiTokenRefresher.cs`). This
  head has no browser DOM (and thus no XSS surface), so direct token handling is acceptable.
- **`ITokenStorageService` abstracts persistence, one implementation per head.** The interface holds
  access-token and refresh-token get/set/clear
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/ITokenStorageService.cs`). The two
  browser implementations keep the access token **in memory only** and never hand a refresh token to JS:
  `WasmTokenStorageService` (in MMCA.Common.UI) hydrates the in-memory token on demand from the cookie and
  returns `null` for the refresh token unconditionally (`WasmTokenStorageService.cs`);
  `ServerTokenStorageService` (in MMCA.Common.UI.Web) answers from the HttpOnly cookie during SSR prerender
  and holds an in-memory token on the interactive circuit
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/ServerTokenStorageService.cs`). The Server
  host does not resolve it directly as `ITokenStorageService`: `AddCommonServerTokenStorage` registers it as a
  concrete scoped service and maps `ITokenStorageService` to `CircuitRoutedTokenStorage`, with a
  `CircuitServicesAccessorHandler` circuit handler beside it
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs`). The router answers from its
  own scope's storage, except that a call made from another DI scope during a circuit's inbound activity (the
  `IHttpClientFactory` handler scope `AuthDelegatingHandler` runs in, shared by every circuit) is forwarded to
  the calling circuit's own `ServerTokenStorageService`, so one instance never answers for several users
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/CircuitRoutedTokenStorage.cs`,
  `ServerTokenStorageService.cs`); its `SessionEnded` (and, since v1.352.0, `UserClaimsChanged`) is always its
  own scope's (`CircuitRoutedTokenStorage.cs`). The circuit still has an `HttpContext`: the request that
  opened the hub connection, whose cookie is stale by construction (`ServerTokenStorageService.cs`). So the
  cookie answers a hub-connection request only until this instance has stored, cleared or hydrated a token,
  and then only while that cookie is fresh or absent; an expired one goes to the refresher instead
  (`ServerTokenStorageService.cs`). A connection request whose cookie carries a token also marks the circuit
  as holding a session (`ServerTokenStorageService.cs`). Its refresh-token read returns the cookie value
  whenever an `HttpContext` is present, which on the circuit is that connection request's cookie
  (`ServerTokenStorageService.cs`). Both browser services discard a hydrate whose acquisition was in flight
  when a login or logout landed, through a token-version counter that `SetTokensAsync` bumps and
  `ClearTokensAsync` bumps both before and after its cookie clear, and a hydrate that finds the counter moved
  returns without storing what it acquired (`WasmTokenStorageService.cs`, `ServerTokenStorageService.cs`;
  discard check `WasmTokenStorageService.cs`). Both browser services remember a definitive "no session" for a
  15-second anonymous grace, so an anonymous visitor is answered from memory instead of one token POST per API
  call; a `null` from the refresher starts it unless an `ISessionAwareTokenRefresher` reports the result
  unavailable (a plain `ITokenRefresher`'s `null` counts as no session), and `SetTokensAsync` ends it at once
  (`WasmTokenStorageService.cs`, `ServerTokenStorageService.cs`). All three shipped refreshers are
  session-aware, and all three storage services implement `ISessionAwareTokenStorage`, as does the Server
  host's `CircuitRoutedTokenStorage` router, which forwards the event subscription to its own scope's
  `ServerTokenStorageService`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/CircuitRoutedTokenStorage.cs`). The
  `SessionEnded` event fires once when a session-aware refresher answers a definitive "no session" for a
  session the storage held (a session revoked from another device, or a deleted account); an outcome the
  refresher reports as unavailable never raises it. That covers a refresh that fails transiently (a network or
  identity failure) on every head
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/ISessionAwareTokenStorage.cs`,
  `WasmTokenStorageService.cs`, `ServerTokenStorageService.cs`). On MAUI the event is process-wide, like the
  single-flight below, and the definitive answer also clears the stored pair
  (`SecureStoreTokenStorageService.cs`). The interface also declares `RenewRejectedAccessTokenAsync` (a no-op
  by default), which the bearer handler calls for an API 401 (below): when the storage still holds the
  rejected token it runs ONE acquisition through the same single-flight, so a definitive "no session" ends the
  session exactly as an expired token's refresh does, and a token the storage no longer holds changes nothing
  (`ISessionAwareTokenStorage.cs`, `WasmTokenStorageService.cs`, `ServerTokenStorageService.cs`,
  `SecureStoreTokenStorageService.cs`). On the Server circuit that refresh is forced: the access cookie still
  holds the refused, unexpired token, so validate-or-refresh would return it unchanged.
  `ServerTokenStorageService` hydrates with `forceRefresh` and calls `TryRefreshAccessTokenAsync` when its
  refresher implements the internal `IForcedRefreshTokenRefresher`, as `HandoffTokenRefresher` does; the
  script adds `?refresh=1` and the handoff endpoint runs `RefreshAsync` instead of `ValidateOrRefreshAsync`
  (`ServerTokenStorageService.cs`,
  `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/IForcedRefreshTokenRefresher.cs`,
  `HandoffSessionServices.cs`, `mmca-auth-cookie.js`, `SessionHandoffEndpoints.cs`). A hydrate already in
  flight is joined rather than forced, and a live view-as overlay is answered first and never refreshed
  (`SessionHandoffEndpoints.cs`). The WASM storage starts a plain hydrate (`WasmTokenStorageService.cs`),
  which the host answers from the cookie's token while that is still fresh (`CookieSessionRefresher.cs`) or
  from a live view-as overlay (`SessionCookieEndpoints.cs`). What renews a refused token there is the host
  proxy, which refreshes and replays after a 401 only for a GET, HEAD or OPTIONS request that is not an
  upgrade and does not carry the overlay's bearer (`SameOriginApiProxyEndpoint.cs`), so a 401 to a WASM write
  or hub handshake renews nothing while the cookie's token is fresh. The Server storage renews nothing during
  the SSR prerender either: it still answers from the cookie token and has no JS interop to refresh with, so
  it returns that token unchanged and the circuit that follows re-checks the session
  (`ServerTokenStorageService.cs`). A session can therefore end before its token expires, when the refresh an
  API 401 leads to is refused, but an API 401 does not end it by itself. Each WASM client also starts
  `TokenHydrationWarmup.WarmAsync` after `builder.Build()` and discards the task, so the first hydration
  overlaps first render instead of running inline on the first API call; it only reads through
  `ITokenStorageService` and swallows every failure
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/TokenHydrationWarmup.cs`,
  `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/Program.cs`,
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web.Client/Program.cs`). The MAUI implementation is
  framework-shared too and is a pair: `SecureStoreTokenStorageService` (in MMCA.Common.UI, beside the browser
  services) is the freshness-checking layer
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/SecureStoreTokenStorageService.cs`)
  over the raw `ISecureTokenStore`, implemented in the MAUI package by `MauiSecureTokenStore`, which backs
  onto `SecureStorage.Default` (platform secure enclaves) and guards every read and write so an OS-invalidated
  keystore entry degrades to one clean re-login instead of an unhandled throw on launch
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Services/MauiSecureTokenStore.cs`); both MAUI heads
  register the pair through the one `AddCommonMauiTokenStorage` call
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`).
- **`ISecureTokenStore` isolates raw persistence, and only MAUI implements it.** It reads back exactly
  what was written and never triggers a refresh
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/ISecureTokenStore.cs`). Splitting
  it out of `ITokenStorageService` is what keeps the MAUI graph acyclic: storage depends on the
  refresher, and the refresher depends on the raw store rather than back on storage
  (`ISecureTokenStore.cs`). The browser heads implement nothing here, because they hold the access
  token in memory and leave the refresh token in an HttpOnly cookie, so they have no raw store to
  expose (`ISecureTokenStore.cs`).
- **The server writes the browser HttpOnly cookies; the browser only clears them.** `SetTokensAsync`
  on both browser storage services caches the access token in memory and calls
  `ISessionCookieSync.SyncAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/WasmTokenStorageService.cs`; `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/ServerTokenStorageService.cs`; contract `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/ISessionCookieSync.cs`). The browser implementation, `JsFetchSessionCookieSync`, writes nothing there and
  reports success, because the server is the only writer of those cookies and already wrote them
  when it obtained the pair; the refresh token never transits JS
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/JsFetchSessionCookieSync.cs`, class summary). Its `ClearAsync` fires `mmcaAuthCookie.clear`, a same-origin
  `DELETE /auth/session-cookie` tried twice, so the resulting `Set-Cookie` lands in the user's cookie
  jar (`JsFetchSessionCookieSync.cs`, `mmca-auth-cookie.js`). The sync is registered via
  `AddClientAuthSessionCookieSync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`), which the shared
  Server host and both WASM clients call
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`; `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/Program.cs`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web.Client/Program.cs`). The cookies are written on
  two server paths: the Server circuit seeds them through the protected handoff (above), and the
  proxy's `TokenIssuing` rewrite writes them from a sign-in response and hands the browser the
  claims-only token with `refreshToken` emptied
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginProxyTransformer.cs`, `SameOriginProxyTransformer.cs`).
- **Every outgoing API request is bearer-stamped by one handler.** `AuthDelegatingHandler` reads the
  current access token from `ITokenStorageService` and attaches it as a `Bearer` authorization header
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs`, `AuthDelegatingHandler.cs`). On the Blazor Server host the
  storage it resolves in its `IHttpClientFactory` handler scope is the `CircuitRoutedTokenStorage`
  router, so the token it reads is the calling circuit's own (above). It is registered into the shared named
  `"APIClient"` HttpClient pipeline via `AddHttpMessageHandler` (`DependencyInjection.cs`), so the handler is head-agnostic: it
  depends only on the storage abstraction, which supplies the correctly-hydrated token per head. Two
  requests pass through without reading storage: one that sets the `SkipBearer` option
  (`AuthDelegatingHandler.cs`), which the MAUI refresh POST sets
  (`DirectApiTokenRefresher.cs`), and one that already carries an `Authorization` header, so a
  forced-refresh replay keeps the token it just acquired instead of resending the rejected one
  (`AuthDelegatingHandler.cs`). The handler also catches an
  `HttpRequestException`, marks on it whether the request may be resent, and rethrows, so the shared
  retry policy can tell a replay-safe request from one that may not be resent
  (`AuthDelegatingHandler.cs`). It reads the response too: a 401 to a request that carried a
  bearer is reported through `RenewRejectedAccessTokenAsync` to the storage that attached that token
  (tracked per token, because the handler's own scope is not the component's), for one refresh; the
  401 itself is passed back unchanged and never replayed, and a 401 to a token that renewal produced
  is not reported again, so an API that keeps refusing a fresh token cannot drive a refresh per
  request (`AuthDelegatingHandler.cs`). The same `ReportRejectedAsync` also takes a 401 on the
  notification hub's WebSocket handshake, so a 401 outside the `"APIClient"` pipeline drives one
  renewal the same way
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Notifications/NotificationHubService.cs`).
  A 403 whose Problem Details body carries the
  multi-factor-required code raises `MultiFactorRequiredSignal` for that storage instead
  (`AuthDelegatingHandler.cs`). On a WASM client of a
  proxy host the handler's bearer never reaches the API: the `"APIClient"` base address is the proxy
  endpoint and an innermost `SameOriginProxyRequestHandler` strips every `Authorization` header
  (`DependencyInjection.cs`),
  and the host proxy stamps the bearer server-side: the endpoint takes it from the
  validated-or-refreshed cookie session, except when a view-as overlay (ADR-137) forwards its own
  bearer, in which case the cookie-session refresh is skipped and the overlay's bearer is forwarded,
  and the transformer sets it as the `Authorization` header
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyEndpoint.cs`, `SameOriginApiProxyEndpoint.cs`, `SameOriginProxyTransformer.cs`). The page drives
  view-as only through `mmcaViewAs`, whose start and end calls go through the proxy, which keeps the
  view-as token in its HttpOnly overlay cookie (`mmca-auth-cookie.js`).
- **Blazor auth state is derived from the JWT client-side.** `JwtAuthenticationStateProvider` reads
  the stored access token, parses and expiry-checks it without server validation, and builds an
  authenticated `ClaimsPrincipal` from the token's claims, falling back to anonymous on any failure
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/JwtAuthenticationStateProvider.cs`, `JwtAuthenticationStateProvider.cs`). Client-side parsing keeps the UI responsive
  (`AuthorizeView` reacts immediately after login or logout via `NotifyUserAuthentication` /
  `NotifyUserLogout`, `JwtAuthenticationStateProvider.cs`);
  the WebAPI still performs full token validation on every request. Its one constructor takes the
  storage, an optional `ListPageStateService`, the optional `IIdentityTransitionParticipant`
  enumerable, an optional logger and an optional `TimeProvider` (`TimeProvider.System` when absent),
  the clock the token's expiry is compared against (`JwtAuthenticationStateProvider.cs`). Sign-in and
  sign-out run the participants, then forget the per-tab list-page state, then push the new state
  (`JwtAuthenticationStateProvider.cs`); each
  participant is bounded by a 5-second timeout (`ParticipantTimeout` in
  `JwtAuthenticationStateProvider.cs`, applied by `IdentityTransitionRunner`), and the framework registers `LocalCacheIdentityTransitionParticipant`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`; ADR-144). The provider
  subscribes to `SessionEnded` when its storage is an `ISessionAwareTokenStorage` (it does not
  implement the interface), and on that event starts the participants without awaiting them,
  forgets the list-page state and flips the state to anonymous through `NotifyUserLogout`, so a
  session ended on the server signs the shell out instead of leaving it signed in behind 401s
  (`JwtAuthenticationStateProvider.cs`). Since
  all three storage services are session-aware, this holds on every head.
- **Concurrent callers share one refresh.** All three storage services proactively reacquire when the
  token they hold is within a 30-second expiry skew and collapse concurrent acquisitions (delegating
  handler, auth-state provider, SignalR) onto a single in-flight hydration. The skew is one shared
  constant, `JwtTokenInfo.DefaultExpirySkew`, that every storage service reads
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/JwtTokenInfo.cs`, `WasmTokenStorageService.cs`, `ServerTokenStorageService.cs`, `SecureStoreTokenStorageService.cs`); the single flight is at `WasmTokenStorageService.cs`,
  `ServerTokenStorageService.cs` and `SecureStoreTokenStorageService.cs`. The browser services hold that slot per instance; on
  MAUI it is process-wide (static), as are the token version and the `SessionEnded` event, because the
  `AuthDelegatingHandler` that `IHttpClientFactory` builds resolves its own scoped storage instance in
  its handler scope, and a per-instance slot let that scope and the component scope each rotate the
  same refresh token, which the server reads as reuse and answers by revoking the session
  (`SecureStoreTokenStorageService.cs`). On MAUI the
  check reads through the raw store first, so a token recovered from the enclave hours later is
  refreshed rather than handed to a caller as a bearer that answers 401
  (`SecureStoreTokenStorageService.cs`). After a stale-token refresh in
  `GetAccessTokenAsync` that produced a token, and only once the single-flight slot is cleared, the
  MAUI storage reports the device through the optional `IDeviceMetadataReporter` until one report in
  the process succeeds, so a session that began before the server stored device metadata is described
  with no new sign-in; a refresh driven by an API 401 through `RenewRejectedAccessTokenAsync` does not
  report (`SecureStoreTokenStorageService.cs`; registered
  at `MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`).
- **Each head wires its own trio in Program.cs.** The WASM client registers `WasmTokenStorageService`
  + `SameOriginProxyTokenRefresher` + `JwtAuthenticationStateProvider`
  (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web.Client/Program.cs`, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/Program.cs`); the Blazor Server host's
  registrations live in the shared `AddMmcaBlazorWebHost` both consumer hosts call (above), which
  registers `AddClientAuthSessionCookieSync`, then `ServerTokenStorageService` behind the
  `CircuitRoutedTokenStorage` router via `AddCommonServerTokenStorage`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs`, `DependencyInjection.cs`), then the same proxy refresher, then `AddCommonSameOriginApiProxy`,
  which overrides that refresher with `HandoffTokenRefresher`, and last the auth-state provider
  (`BlazorWebHostExtensions.cs`); the MAUI host
  registers the shared SecureStorage-backed pair via `AddCommonMauiTokenStorage` plus
  `DirectApiTokenRefresher` + `JwtAuthenticationStateProvider`
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiProgram.cs`).

## Rationale
- **One application surface, three storage stories.** Pages, services, and the HTTP pipeline talk to
  `ITokenStorageService` and `AuthenticationStateProvider` only; the head-specific choice of HttpOnly
  cookie versus SecureStorage lives entirely behind those abstractions and the Program.cs
  registration, so UI code never branches on render mode. `ISecureTokenStore` is below that line
  again: only the MAUI freshness layer and the MAUI refresher consume it.
- **Keep the refresh token off the highest-risk surface.** The browser heads are the ones with an XSS
  attack surface, so their refresh token stays in an HttpOnly cookie and rotation happens server-side
  through the same-origin proxy; the token the browser holds is memory-only and short-lived, and it is
  only a claims-only copy, never the credential
  (`SessionCookieEndpoints.cs`, `SameOriginProxyTransformer.cs`). MAUI, with no
  DOM, can safely hold both tokens in the OS secure enclave.
- **Reuse the ADR-022 cookie plumbing rather than duplicate it.** The browser refresher is a thin JS
  interop call onto the same `/auth/session/token` and `DELETE /auth/session-cookie` endpoints
  ADR-022 already stands up, so the client lifecycle adds no second server mechanism for reading or
  clearing the session. The same-origin API proxy adds the writers, the handoff endpoints and the
  proxy itself (`SessionHandoffEndpoints.cs`; ADR-131), so that the browser holds no credential
  at all.
- **Single-flight refresh avoids a token stampede.** On a heavily-concurrent page (delegating handler,
  auth-state, SignalR all asking at once) the shared in-flight hydration means one network round-trip,
  not several racing refreshes.

## Trade-offs
- **The browser heads depend on the same-origin UI host.** `SameOriginProxyTokenRefresher` only works
  where the UI host serves the `/auth/session/*` endpoints; a browser head deployed without that
  plumbing (ADR-022) cannot refresh. MAUI has no such dependency but pays for it with cross-origin
  direct token handling.
- **Client-side JWT parsing is advisory, not authoritative.** `JwtAuthenticationStateProvider` trusts
  the token's shape and expiry for UI responsiveness and does no signature validation; the security
  boundary is the WebAPI, which validates every request. A tampered local token can flip an
  `AuthorizeView` but cannot pass an API call.
- **The MAUI raw store ships only from a MAUI-TFM package.** All three storage services are
  framework-owned and live in MMCA.Common.UI, the MAUI freshness layer included, so it is unit-tested
  on the same path as the browser ones
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Auth/SecureStoreTokenStorageServiceTests.cs`).
  Only the raw `MauiSecureTokenStore` depends on the MAUI `SecureStorage` API, so it lives in
  `MMCA.Common.UI.Maui` (`MauiSecureTokenStore.cs`), which is deliberately outside
  `MMCA.Common.slnx` (the solution's Presentation folder lists `MMCA.Common.API`, `MMCA.Common.Mcp`, `MMCA.Common.Grpc`, `MMCA.Common.UI` and `MMCA.Common.UI.Web` but not the MAUI package, `MMCA.Common/MMCA.Common.slnx`) and is built for android, ios, maccatalyst and windows on each
  framework version by a separate windows-only CI job
  (`MMCA.Common/.github/workflows/ci.yml`, `ci.yml`; `MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/MMCA.Common.UI.Maui.csproj`; ADR-042). A
  change to the raw MAUI store is therefore verified on a different, slower path than the rest.
- **The split multiplies the paths to keep correct.** Four `ITokenStorageService` implementations
  (the three storage services plus the Server host's `CircuitRoutedTokenStorage` router, `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs`),
  the MAUI-only `ISecureTokenStore` implementation beneath one of them
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Services/MauiSecureTokenStore.cs`), two
  refreshers plus the proxy's handoff refresher, and two cookie-syncs, mean the same login/refresh/logout invariant is expressed in several
  places; each head's registration set must stay consistent or a head silently loses auth, and the
  MAUI head's storage registration is a pair rather than a single line.

## Revision (2026-12-23)
Before this release the auth-state provider heard about a sign-in, a sign-out and an ended session, but not
about a renewal. A role changed by an administrator reached the API with the next token while the menu and
the page gates kept the old role until the app was restarted.

`ISessionAwareTokenStorage` gains `UserClaimsChanged`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/ISessionAwareTokenStorage.cs`). All three storage services compare
the claims of the renewed token with those of the token on show (`JwtTokenInfo.UserClaimsDiffer`), ignoring
what every renewal changes (`exp`, `iat`, `nbf`, `jti`, `sid`), and raise it once when they differ.
`JwtAuthenticationStateProvider` then reports the new state from the event's own token. It is not an
identity transition: the account is the same, so no participant runs and the list pages keep their state.
The event has default accessors that ignore the subscription, so a storage written before it still compiles.
On MAUI the event is process-wide, like `SessionEnded` and for the same reason.

## Related
ADR-022 (the Blazor host's HttpOnly session cookie and the `/auth/session/*` endpoints the browser
refresher proxies through), ADR-050 (the single rotating refresh token with reuse detection that the
`auth/refresh` endpoint enforces and that this client lifecycle acquires against), ADR-042 (the
device-capability abstraction and the MAUI head whose SecureStorage backs `DirectApiTokenRefresher`
and the raw half of the shared storage pair, `MauiSecureTokenStore` in the MAUI-TFM package beneath
`SecureStoreTokenStorageService` in MMCA.Common.UI), ADR-131 (the same-origin API proxy whose handoff refresher, handoff cookie sync and
claims-only browser tokens replace the browser credential path on both consumer hosts), ADR-137 (the
read-only view-as overlay whose bearer the proxy forwards instead of the cookie session's), ADR-144
(the identity-transition participants the auth-state provider runs on sign-in, sign-out and a
server-ended session).

## Revision (2026-08-07)
The MAUI half of `ITokenStorageService` is no longer app-local. The original Decision left the
SecureStorage-backed implementation in each app because it depends on the MAUI `SecureStorage` API;
it has since been hoisted into the framework's MAUI-TFM package, so all three storage
implementations are now framework-owned.

1. **Framework-owned, in MMCA.Common.UI.Maui.** Both tokens live under the `auth_access_token` /
   `auth_refresh_token` keys in `SecureStorage.Default`, in the sealed class the 2026-08-31 Revision
   below names `MauiSecureTokenStore`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Services/MauiSecureTokenStore.cs`, `MauiSecureTokenStore.cs`). The per-app copies are gone: a workspace-wide search for the MAUI
   storage types returns only the framework files under `MMCA.Common.UI.Maui`, nothing under
   `MMCA.ADC/Source/` or `MMCA.Store/Source/`, so the "behavior can drift between the two apps" risk
   the Trade-offs section recorded no longer applies.
2. **Both heads register it through one extension method.** `AddCommonMauiTokenStorage()` is the
   single call each MAUI host makes
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiProgram.cs`). Its registrations are scoped, not
   singleton, to match the two browser siblings so component code depends on one lifetime on every
   head (`DependencyInjection.cs`, rationale at `DependencyInjection.cs`). The rest of
   each MAUI trio is unchanged: `DirectApiTokenRefresher` + `JwtAuthenticationStateProvider` still
   follow it (`MauiProgram.cs` in ADC, `MauiProgram.cs` in Store).
3. **The hoist added failure handling the app copies did not have.** Every read and write is guarded,
   because the OS invalidates keystore entries on its own schedule and the raw API then throws rather
   than returning nothing: a failed read drops the unreadable entry and degrades to "no token stored"
   (`MauiSecureTokenStore.cs`), a failed write retries once against a freshly removed key and
   otherwise propagates (`MauiSecureTokenStore.cs`), `ClearTokensAsync` is best-effort so
   logout always succeeds (`MauiSecureTokenStore.cs`), and `SetTokensAsync`
   writes both tokens under one shared guard so either write failing drops both, rather than leaving a
   mismatched pair (`MauiSecureTokenStore.cs`).
4. **What it cost.** The classes cannot live in `MMCA.Common.UI` (that package must stay
   Blazor-WASM-compatible and MAUI-free), so they sit in `MMCA.Common.UI.Maui`, outside
   `MMCA.Common.slnx` and built across its four TFMs by a windows-only CI job (ADR-042). The
   Trade-offs bullet above is rewritten accordingly: the risk is no longer divergent copies, it is a
   slower and separate verification path for the one shared copy.

## Revision (2026-08-14)
`SetTokensAsync` closed a gap the original hoist left open. Point 3 above previously described the
method as writing the refresh token first and dropping both tokens only when the following
access-token write failed, which left a window where a failing refresh-token write escaped before
the guard was entered and left the OLD pair in place: the app then held a stale access token it
believed was current until a manual sign-out cleared it.

`SetTokensAsync` performs both writes inside one `try`/`catch`, so either write failing drops both
tokens and forces a clean re-login instead of leaving a stale, partially-updated pair
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Services/MauiSecureTokenStore.cs`; the
comment there records the trap). Point 3's description above is updated accordingly: read
guarding, write-retry, and best-effort clearing are all unchanged, only the `SetTokensAsync` behavior
narrowed.

## Revision (2026-08-31)
MAUI storage is two classes, and the freshness check the browser heads always had is now on every
head.

1. **A raw store beneath the storage service.** `ISecureTokenStore` is the third abstraction: raw
   persistence, no freshness semantics, implemented only where a head persists tokens itself
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/ISecureTokenStore.cs`). The MAUI
   implementation `MauiSecureTokenStore` holds every line of `SecureStorage.Default` handling and all
   the guarding the 2026-08-07 Revision describes
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Services/MauiSecureTokenStore.cs`);
   `MauiTokenStorageService` keeps the `ITokenStorageService` surface and delegates the raw
   reads and writes to it (`MauiTokenStorageService.cs`).
2. **The split is what keeps the graph acyclic.** Storage depends on the refresher, and
   `DirectApiTokenRefresher` depends on the raw store rather than back on storage
   (`DirectApiTokenRefresher.cs`, rationale at `DirectApiTokenRefresher.cs`, `ISecureTokenStore.cs`). Depending on `ITokenStorageService` there would let a refresh
   re-enter the acquisition that started it.
3. **MAUI reads through an expiry check.** `MauiTokenStorageService` refreshes proactively when the
   stored token is within the same 30-second skew the browser services use, and collapses concurrent
   callers onto one in-flight acquisition (`MauiTokenStorageService.cs`). A token read back from the
   enclave can be hours or days old, so returning it verbatim handed the delegating handler, the
   auth-state provider and SignalR an expired bearer, which the user experienced as a random
   sign-out.
4. **Registration is a pair, still one call.** `AddCommonMauiTokenStorage()` registers both the raw
   store and the storage service, both scoped
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`, `DependencyInjection.cs`), so each MAUI host's wiring is unchanged
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI/MauiProgram.cs`). Both halves are required: the
   storage service cannot resolve without a raw store behind it.

## Revision (2026-10-01)
No decision or rationale changed. Two statements are corrected where they live. The Trade-offs bullet now
lists all four projects in the slnx Presentation folder (`MMCA.Common/MMCA.Common.slnx`), which never held
only the two UI packages. The bearer-handler bullet now records the `SkipBearer` request option: the MAUI
refresh POST goes through the same `"APIClient"` pipeline as every other call, so it opts out of the bearer
header and never reads the storage instance that is awaiting it, which is the HTTP-pipeline counterpart of the
raw-store split (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs`,
`DirectApiTokenRefresher.cs`). Also previously unrecorded: `SetTokensAsync` on both browser storage services
throws `InvalidOperationException` when the session-cookie write reports failure, after the in-memory token is
set, so a login whose cookie was never written surfaces as an error rather than signing out at the first
access-token expiry (`WasmTokenStorageService.cs`, `ServerTokenStorageService.cs`).

## Revision (2026-10-06)
No decision changed; four behaviors the Decision did not record are now stated where they live.

1. **The browser refresher tells "no session" from "unavailable".** `SameOriginProxyTokenRefresher`
   implements `ISessionAwareTokenRefresher` and returns a three-way `TokenAcquisition`; the script
   answers `null` only on a 401 and throws on any other non-OK status
   (`SameOriginProxyTokenRefresher.cs`, `mmca-auth-cookie.js`). The earlier wording
   ("returns `null` rather than throwing") now holds only for the collapsing `AcquireAccessTokenAsync`
   (`SameOriginProxyTokenRefresher.cs`).
2. **Both browser storage services hold a 15-second anonymous grace**, started only by a definitive
   no-session answer and cleared by `SetTokensAsync` (`WasmTokenStorageService.cs`, `ServerTokenStorageService.cs`). Each also gained a constructor taking a `TimeProvider`, with
   the original constructor kept (`WasmTokenStorageService.cs`).
3. **The MAUI single-flight is process-wide**, not per instance, so the handler scope and the
   component scope cannot each rotate the same refresh token (`MauiTokenStorageService.cs`).
4. **`AuthDelegatingHandler` leaves a request that already carries an `Authorization` header
   untouched**, so a forced-refresh replay is not overwritten with the rejected stored token
   (`AuthDelegatingHandler.cs`).

The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The three abstractions, the shared bearer handler, the
client-side auth-state provider and the MAUI storage story are unchanged. What moved is the
browser credential path on the same-origin API proxy hosts, which the Decision attributed to the
default refresher and cookie sync: there the browser holds only a claims-only token and the
handoff endpoints plus the proxy are a second server mechanism, so the Rationale bullets on the
browser token and on reusing the ADR-022 plumbing are qualified accordingly. Two MAUI refresher
outcomes the Decision did not record are also stated.

1. **The Server circuit uses the protected handoff on both consumer hosts.**
   `AddCommonSameOriginApiProxy` replaces `ITokenRefresher` with `HandoffTokenRefresher` and
   `ISessionCookieSync` with `HandoffSessionCookieSync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyServiceExtensions.cs`),
   and both hosts call it after their own registrations
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`). The page carries only
   `SessionHandoffProtector` ciphertext (`HandoffSessionServices.cs`, `mmca-auth-cookie.js`, `SessionHandoffEndpoints.cs`), so the circuit's
   `mmcaAuthSession.getToken` and `mmcaAuthCookie.set` paths are not used there, and boot fails if a
   later registration displaces either (`SameOriginApiProxyEndpointExtensions.cs`). ADR-131 is
   now cross-referenced in Related.
2. **Claims-only browser tokens.** Under the proxy `/auth/session/token` returns an unsigned claims
   copy (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieEndpoints.cs`
   as recorded then; since v1.331.0 it is the only answer, and no browser seed endpoint exists, Revision 2026-12-03), and WASM sign-in cookies are written by the proxy's `TokenIssuing` rewrite, which empties
   `refreshToken` in the body (`SameOriginProxyTransformer.cs`).
3. **The WASM bearer is stripped and re-stamped.** A WASM client of a proxy host points
   `"APIClient"` at the proxy and adds an innermost handler that strips `Authorization`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`, `DependencyInjection.cs`); the proxy stamps the cookie
   session's bearer server-side (`SameOriginApiProxyEndpoint.cs`, `SameOriginProxyTransformer.cs`).
4. **MAUI refresher outcomes.** `DirectApiTokenRefresher` is a sealed `ISessionAwareTokenRefresher`
   (`DirectApiTokenRefresher.cs`). A 409 (`Auth.RefreshSuperseded`) is transient and never
   clears the stored pair (`DirectApiTokenRefresher.cs`); any other non-success status is no session
   (`DirectApiTokenRefresher.cs`); MAUI storage hydrates through the collapsing overload, so an
   unavailable result reaches callers as a `null` bearer (`MauiTokenStorageService.cs`).
5. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The three abstractions, the head-specific trios, the same-origin proxy
handoff, the claims-only browser token, the 15-second grace, the 30-second skew and the single-flight refresh
are unchanged. What moved is how the MAUI refresher classifies failures, how the Server storage service tells
the circuit from the prerender, and two behaviors the Decision did not record.

1. **MAUI refresher: a refusal is "no session", other failures are unavailable.**
   `DirectApiTokenRefresher` answers no session
   for a 400, 401 or 403 and unavailable for every other non-success status, a dropped connection and
   an `HttpClient` timeout the caller did not request
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/DirectApiTokenRefresher.cs`, `DirectApiTokenRefresher.cs`, rationale at `DirectApiTokenRefresher.cs`). It also
   answers no session when no pair is stored and when a success body carries an empty access token
   (`DirectApiTokenRefresher.cs`). The Decision bullet is
   corrected in place; point 4 of the 2026-10-07 Revision ("any other non-success status is no
   session") no longer holds.
2. **Server storage: the circuit has an `HttpContext`.** It is the request that opened the hub
   connection, so a non-null `HttpContext` alone does not mean prerender: `ServerTokenStorageService`
   answers from memory when there is no `HttpContext` or memory has become authoritative, and
   otherwise lets a hub-connection request use its cookie only while that token is fresh or absent
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/ServerTokenStorageService.cs`, `ServerTokenStorageService.cs`). Its refresh-token read returns the cookie whenever an
   `HttpContext` is present, including that connection request on the circuit
   (`ServerTokenStorageService.cs`).
3. **A hydrate overtaken by a login or logout is discarded.** Both browser storage services carry a
   token-version counter that `SetTokensAsync` and `ClearTokensAsync` bump; a hydrate that sees it
   move returns the current token instead of its stale answer and starts no grace
   (`WasmTokenStorageService.cs`, `ServerTokenStorageService.cs`).
4. **The bearer handler marks replay safety.** `AuthDelegatingHandler` catches an
   `HttpRequestException`, records on it whether the request may be resent, and rethrows
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs`).
5. **What starts the anonymous grace.** A `null` from the refresher starts it unless a
   session-aware refresher reports the result unavailable; a plain `ITokenRefresher`'s `null` counts
   as no session (`WasmTokenStorageService.cs`, `ServerTokenStorageService.cs`). The
   Decision bullet, which said only a session-aware `NoSession` starts it, is corrected in place.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The three abstractions, the head-specific trios, the same-origin proxy
handoff, the claims-only browser token, the 15-second grace, the 30-second skew, the token-version counter and
the single-flight refresh are unchanged. What the Decision did not record is how a session that ends on the
server reaches the UI, and the WASM boot warm-up; both are now stated in place.

1. **A session ended on the server signs the shell out.** `ISessionAwareTokenStorage` extends
   `ITokenStorageService` with a `SessionEnded` event, raised once when a session-aware refresher
   answers a definitive "no session" for a session the storage held, and never on a transient
   failure
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/ISessionAwareTokenStorage.cs`, `ISessionAwareTokenStorage.cs`). Both browser storage services implement it
   (`WasmTokenStorageService.cs`, raised; `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/ServerTokenStorageService.cs`, raised). `JwtAuthenticationStateProvider` subscribes rather than implements:
   on the event it clears the optional `IUiReadCache` and calls `NotifyUserLogout`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/JwtAuthenticationStateProvider.cs`). `MauiTokenStorageService` implements only `ITokenStorageService`, so the
   MAUI head has no such path
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Services/MauiTokenStorageService.cs`).
2. **The Server storage marks a session held from the connection cookie.** A hub-connection request
   whose cookie carries a token sets the held flag before answering, so a circuit that started signed
   in can later raise `SessionEnded` (`ServerTokenStorageService.cs`).
3. **WASM boot pre-hydrates the token.** `TokenHydrationWarmup.WarmAsync` reads the access token once
   through `ITokenStorageService` and swallows any failure; both WASM clients start it after
   `builder.Build()` and discard the task
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/TokenHydrationWarmup.cs`, `TokenHydrationWarmup.cs`, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/Program.cs`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web.Client/Program.cs`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The head-specific trios, the same-origin proxy handoff and the override
order are unchanged: in both Server hosts `AddCommonSameOriginApiProxy` still follows the
`SameOriginProxyTokenRefresher` registration and precedes the auth-state provider, and the call still replaces
`ITokenRefresher` with `HandoffTokenRefresher` and `ISessionCookieSync` with `HandoffSessionCookieSync`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyServiceExtensions.cs`).

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The three abstractions, the browser trios, the same-origin proxy handoff,
the claims-only browser token, the 15-second grace, the 30-second skew, the token-version counter, the MAUI
refresher's 409 and refusal rules and the single-flight refresh are unchanged. What moved is where the MAUI
freshness layer lives and how a session ends: the MAUI layer is now `SecureStoreTokenStorageService` in
MMCA.Common.UI and is session-aware, an API 401 now drives a refresh, and the Server host wiring sits in the
shared web host. The Decision, Rationale, Trade-offs and Related are corrected in place. The dated Revisions
above keep their type names as written; their `MauiTokenStorageService`, `IUiReadCache` and "no MAUI
equivalent" statements are not current.

1. **The MAUI freshness layer is in MMCA.Common.UI.** `SecureStoreTokenStorageService` sits over
   `ISecureTokenStore`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/SecureStoreTokenStorageService.cs`);
   only the raw `MauiSecureTokenStore` stays in `MMCA.Common.UI.Maui`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Services/MauiSecureTokenStore.cs`),
   and `AddCommonMauiTokenStorage` registers the pair
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`).
   The layer is unit-tested on the slnx path
   (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Services/Auth/SecureStoreTokenStorageServiceTests.cs`),
   so only the raw store is on the windows-only build path, and `ISecureTokenStore` is consumed by
   that layer as well as by `DirectApiTokenRefresher`.
2. **The MAUI head has a `SessionEnded` path.** The MAUI storage implements
   `ISessionAwareTokenStorage` with a process-wide event and a static token version
   (`SecureStoreTokenStorageService.cs`). Its hydrate takes the
   session-aware `TryAcquireAccessTokenAsync` (the collapsing call only for a refresher that
   is not session-aware): unavailable still yields a `null` bearer, and a
   definitive "no session" for a held pair clears the pair and raises `SessionEnded`.
3. **An API 401 can end a session.** `ISessionAwareTokenStorage` also declares
   `RenewRejectedAccessTokenAsync`, a no-op by default
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/ISessionAwareTokenStorage.cs`),
   implemented by all three storages (`WasmTokenStorageService.cs`, `ServerTokenStorageService.cs`, `SecureStoreTokenStorageService.cs`).
   `AuthDelegatingHandler` reports every 401 to a request that carried a bearer to the storage that
   owns that token, except a token that renewal produced, which it never re-reports; the storage's
   token comparison and its single-flight are what collapse repeated reports of one token into one
   refresh
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs`); a 403 carrying the multi-factor-required code raises
   `MultiFactorRequiredSignal`.
4. **The auth-state provider forgets list-page state.** `IUiReadCache` no longer exists; the one
   constructor takes an optional `ListPageStateService`, and `OnSessionEnded` forgets that state and
   calls `NotifyUserLogout`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/JwtAuthenticationStateProvider.cs`).
5. **The Server host wiring is in the shared web host.** Neither consumer `Program.cs` registers
   the token services itself; both call `AddMmcaBlazorWebHost` and `UseMmcaBlazorWebPipeline`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, on net11.0, on net10.0; `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`), which register the cookie
   sync, the Server storage, the proxy refresher, the same-origin API proxy and then the auth-state
   provider, and map the proxy
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`). The override order is unchanged.
6. **MAUI refresh backfills device metadata.** After a stale-token refresh in `GetAccessTokenAsync`
   that produced a token (not a 401-driven renewal), the MAUI storage reports the device once per
   process through the optional `IDeviceMetadataReporter`
   (`SecureStoreTokenStorageService.cs`; registered at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/DependencyInjection.cs`).
7. **The MAUI package builds eight framework targets.** The project targets android, ios,
   maccatalyst and windows for each entry of `MmcaNetVersions` (`net10.0;net11.0`), not four TFMs
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/MMCA.Common.UI.Maui.csproj`, `MMCA.Common/build/Frameworks.props`).
8. The code references in this ADR were re-checked against the source.

## Revision (2026-12-03)
MMCA.Common v1.331.0. No decision changed; the browser cookie bullets are restated to match the source.

1. **The server is the only writer of the browser cookies.** No endpoint takes a token from the
   browser (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieEndpoints.cs`).
   `JsFetchSessionCookieSync.SyncAsync` writes nothing and reports success
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/JsFetchSessionCookieSync.cs`); the
   cookies are written by the proxy's `TokenIssuing` rewrite (`SameOriginProxyTransformer.cs`)
   and the Server circuit's protected handoff (`SessionHandoffEndpoints.cs`), and cleared by
   `DELETE /auth/session-cookie` (ADR-022). The Decision bullet "Login seeds the browser HttpOnly
   cookie through a JS fetch" is replaced by "The server writes the browser HttpOnly cookies; the
   browser only clears them".
2. **Claims-only is the only mode.** `/auth/session/token` always answers a `SessionClaimsToken`
   (`SessionCookieEndpoints.cs`); there is no setting that switches it, so the Server-host bullet no longer
   names one, and the two Rationale bullets on the browser token and the ADR-022 plumbing are restated to
   match (`SessionCookieEndpoints.cs`).

## Revision (2026-12-06)
Re-verified against current source (MMCA.Common v1.338.0). No decision changed: the three abstractions, the
per-head implementations, the same-origin proxy handoff, the claims-only browser token, the 15-second grace,
the 30-second skew value and the single-flight refresh stand. What moved is the Server storage registration,
the auth-state provider's sign-in and sign-out work, where the skew constant lives, one MAUI refresher outcome
and two unrecorded proxy and handler paths. The Decision, Trade-offs and Related are corrected in place.

1. **The Server `ITokenStorageService` is a circuit router.** `AddCommonServerTokenStorage` registers
   `ServerTokenStorageService` as a concrete scoped service and maps `ITokenStorageService` to
   `CircuitRoutedTokenStorage`, beside a `CircuitServicesAccessorHandler` circuit handler
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs`). A call
   made from another DI scope during a circuit's inbound activity, such as the `IHttpClientFactory`
   handler scope `AuthDelegatingHandler` resolves its storage in, is forwarded to the calling
   circuit's own storage
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/CircuitRoutedTokenStorage.cs`; `ServerTokenStorageService.cs`).
2. **The auth-state provider runs identity-transition participants.** Its one constructor now takes
   an optional `IIdentityTransitionParticipant` enumerable and logger
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/JwtAuthenticationStateProvider.cs`);
   sign-out and sign-in await them, a server-ended session starts them without
   awaiting, each bounded by 5 seconds. The framework registers
   `LocalCacheIdentityTransitionParticipant`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`); ADR-144 records the
   participant contract and is now in Related.
3. **The 30-second skew is one constant.** No storage class declares its own any more; all three read
   `JwtTokenInfo.DefaultExpirySkew`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/JwtTokenInfo.cs`, `WasmTokenStorageService.cs`, `ServerTokenStorageService.cs`, `SecureStoreTokenStorageService.cs`). The value is unchanged.
4. **An unreadable MAUI refresh body is unavailable.** A 2xx whose body does not deserialize
   (`JsonException` or `NotSupportedException`) keeps the stored pair
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/DirectApiTokenRefresher.cs`).
5. **The browser script answers `null` for a token-less 2xx too**, not only for a 401
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/wwwroot/mmca-auth-cookie.js`), and
   carries `mmcaViewAs` for the read-only view-as start and end calls.
6. **A view-as overlay forwards its own bearer.** The proxy endpoint skips the cookie-session
   refresh when the overlay forwards its bearer, and takes the cookie session's bearer otherwise
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyEndpoint.cs`); ADR-137 is now in Related.
7. **A hub-handshake 401 drives one renewal.** `AuthDelegatingHandler.ReportRejectedAsync` is also
   called for a 401 on the notification hub's WebSocket handshake
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs`, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Notifications/NotificationHubService.cs`).
8. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source (MMCA.Common v1.340.0). No decision changed: the bearer handler and the
innermost proxy strip on the `"APIClient"` pipeline, the cookie-sync registration, the framework's
identity-transition participant, the MAUI storage pair and device reporter, the slnx exclusion of the MAUI
package and its windows-only CI job all stand as described.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source (MMCA.Common v1.346.0, which ADC and Store both pin). The three
abstractions, the per-head implementations, the same-origin proxy handoff, the claims-only browser token, the
15-second grace, the 30-second skew and the single-flight refresh are unchanged. What moved is how a Server
circuit renews a token an API refused and how the handoff endpoint reports a refresh it could not decide. Two
Decision statements were broader than the source and are narrowed (items 1 and 3). The Decision, Rationale and
Trade-offs are corrected in place.

1. **The Server circuit renews a refused token with a forced refresh.** The access cookie still holds
   the refused, unexpired token, so validate-or-refresh would return it unchanged and a locked account
   would keep its circuit. `RenewRejectedAccessTokenAsync` hydrates with `forceRefresh`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/ServerTokenStorageService.cs`) through the internal `IForcedRefreshTokenRefresher`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/IForcedRefreshTokenRefresher.cs`),
   which `HandoffTokenRefresher` implements
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/HandoffSessionServices.cs`); the script sends `?refresh=1`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/wwwroot/mmca-auth-cookie.js`) and the
   endpoint calls `RefreshAsync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SessionHandoffEndpoints.cs`).
   A hydrate already in flight is joined, not forced; a live view-as overlay is answered first
   (`SessionHandoffEndpoints.cs`). The WASM storage starts a plain hydrate
   (`WasmTokenStorageService.cs`), which returns a still-fresh cookie token as it is
   (`CookieSessionRefresher.cs`); there the host proxy forces the refresh, and only for a GET,
   HEAD or OPTIONS request that is not an upgrade (`SameOriginApiProxyEndpoint.cs`). The
   Decision no longer says that an API 401 ends a session by itself.
2. **The handoff endpoint keeps "unavailable" apart from "no session".** `/auth/session/handoff`
   answers 503 with `Retry-After` when the identity endpoint could not decide, and 401 only for a
   session that is over (`SessionHandoffEndpoints.cs`), so the circuit sees unavailable and
   keeps its session (`HandoffSessionServices.cs`).
3. **A transient failure can end a WebAssembly session.** The Decision said a transient failure never
   raises `SessionEnded`. For a transient refresh failure (network or identity) that holds on MAUI and
   on the Server circuit of a same-origin API proxy host
   (`SameOriginApiProxyServiceExtensions.cs`); on WASM,
   `/auth/session/token` answers 401 for an unavailable refresh as well
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieEndpoints.cs`, `CookieSessionRefresher.cs`), which the client reads as a definitive "no
   session". The Decision is qualified and Trade-offs records the gap as a known limitation, not a
   decision.
4. **One leftover wording is corrected.** The browser-refresher bullet still said
   `/auth/session/token` returns the access token by default; it always answers the claims-only copy
   (`SessionCookieEndpoints.cs`), as the Revision (2026-12-03) records.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-22)
MMCA.Common v1.350.0 closes the known limitation the 2026-12-18 revision recorded.
`/auth/session/token` reduced every refresh without a session to a 401, so an identity outage reached
the WebAssembly client as a definitive "no session" and signed the user out. The endpoint now reads the
outcome: a session that is over is still 401 `no_session`, and one the identity endpoint could not
decide is 503 `session_refresh_unavailable` with `Retry-After` (the upstream value, or 5 seconds). The
script already threw on any status but 401, so the client keeps its session and asks again later. The
session cookies are left in place, as before. The endpoint and the circuit's handoff endpoint now
answer the same three outcomes.

## Revision (2027-01-01)
Re-verified against current source. No decision changed. What moved is the clock that the auth-state
provider and the three storage services compare a token's expiry against, and the constructors of the
two browser storage services; the Decision is corrected in place.

1. **Token expiry is compared against an injectable clock.** The one constructor of
   `JwtAuthenticationStateProvider` also takes an optional `TimeProvider`, falls back to
   `TimeProvider.System`, and `GetAuthenticationStateAsync` compares the token's expiry against it
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/JwtAuthenticationStateProvider.cs`),
   since MMCA.Common v1.354.0. The same release moves the 30-second freshness check of all three storage
   services off the system clock: `JwtTokenInfo.IsFresh` requires a `TimeProvider` and has no overload
   without one
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/JwtTokenInfo.cs`).
   `WasmTokenStorageService` and `ServerTokenStorageService` pass it the clock that already timed their
   anonymous grace, and the MAUI `SecureStoreTokenStorageService` takes a new optional `TimeProvider`,
   which means `TimeProvider.System` when null
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/SecureStoreTokenStorageService.cs`).
2. **Each browser storage service has one constructor.** The constructor without a `TimeProvider`, which
   item 2 of the 2026-10-06 Revision records as kept, was removed in MMCA.Common v1.326.0. Both
   `WasmTokenStorageService`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Tokens/WasmTokenStorageService.cs`) and
   `ServerTokenStorageService`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/ServerTokenStorageService.cs`) now have
   only the primary constructor, whose `TimeProvider` parameter is nullable, has no default, and means
   `TimeProvider.System` when null.
