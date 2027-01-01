# ADR-131: Same-Origin API Proxy (a Backend-for-Frontend That Keeps Tokens Out of Browser Script)

## Status
Accepted (2026-10-01). Shipped in MMCA.Common v1.218.0. Revised 2026-10-06: v1.218.0 is released,
ADC adopted it through 1.218.1, HTTP/2 WebSocket CONNECT is exempt from the CSRF header, and proxied
hub traffic is exempt from the UI rate limiter.
Records the owner's TD-08 decision for Option A of the token-storage design note; the implementing
MMCA.Common commits are 4cfb4a35 (the proxy), b542dde1 (downloads through the proxy) and fba02c29
(refresh outcomes and the same-origin gate). Opt-in per host: a host that does not call
`AddCommonSameOriginApiProxy` is unchanged (`MMCA.Common/UPGRADING.md`). Extends
[ADR-022](022-browser-session-cookie-auth.md) (the HttpOnly session cookie, until now read only for
server-side rendering) and [ADR-051](051-client-auth-token-lifecycle.md) (the client token
lifecycle) without changing [ADR-088](088-gateway-edge-responsibilities.md) (the gateway stays the
API edge). Revised 2026-10-07: the proxied hub connection carries no `X-CSRF` header and both hub
modes are WebSocket-only with negotiation skipped, `Unavailable` covers every non-refusal status
including 409 `Auth.RefreshSuperseded`, and the implementing commits are on `main` as squash e9c28d15
(#469). Revised 2026-10-21: a seventh setting, `MaxRequestBodySizeByPath` (v1.237.0), raises the
request body cap per gateway-relative path before the session step, the validator also refuses
malformed endpoint paths and body-size entries, the proxy's switch-off of status-code pages for the
whole request (shipped in e9c28d15, so that a proxied empty-body 401 or 404 reaches the client
unchanged) is now recorded, and the session cookie lifetime follows the refresh-token lifetime. Revised
2026-10-26: the `OPTIONS` step and the ADR-082 link now say that no preflight reaches the gateway while a
forwarded request keeps the browser's `Origin` for the gateway's CORS middleware, the session cookie is also
`Secure` on any HTTPS request in Development (MMCA.Common #588). Revised 2026-10-28 (see Revision below).
Revised 2026-11-23: passkey sign-in is a default token-issuing path, a token-issuing path opens a session only
on a 200 or 201 (a 202 registration passes through with no cookie), two settings join (`RevokeCurrentPath`,
treated like `RevokePath`, and `ViewAsEndPath`), the proxy carries the
[ADR-137](137-read-only-view-as-support-access.md) view-as overlay cookie, the UI rate limiter exempts no path
by its file extension alone, and two gate classes join. Revised 2026-12-03 (MMCA.Common v1.331.0): the
claims-only browser token is the framework's only mode rather than a setting the proxy turns on, and no
endpoint accepts a token from script; see the Revision (2026-12-03). Revised 2026-12-06: the Decision now
records the authenticated download's click path through the `"APIClient"` and the two overlay deletions
outside the proxy (sign-out and the cookie handoff). Revised 2026-12-08: the composed Blazor Web host helper
registers and maps the proxy unconditionally, so the opt-in is per host only for a host that wires the
primitives itself; sign-out first ends the refresh session at the identity endpoint; the session-cookie
endpoints' cross-site 403 bypasses status-code pages (v1.339.0). Revised 2026-12-18: the circuit's token
handoff forces a real refresh when an API refused its token and answers 503 rather than 401 when the identity
endpoint cannot decide (v1.343.0), the composed pipeline runs response compression ahead of the proxy outside
Development (v1.346.0). Revised 2026-12-28 (MMCA.Common v1.359.0): a host can keep the forwarding off with
`SameOriginApiProxy:ForwardApiRequests`, and `MapProviderNotice` and `MapSignInCallback` pass single addresses on to
the API; see Revision (2026-12-28). Revised 2027-01-01: the statement above that a host
that does not call `AddCommonSameOriginApiProxy` is unchanged held only until v1.325.0, since when
such a host gets no session cookie at sign-in from the framework, and the hidden-prefix gate class is listed.

## Context
A Blazor WebAssembly client calls the API through the gateway, which is a different origin from the
UI host, so the HttpOnly session cookies the UI host writes (ADR-022) never travel with those calls.
The client therefore authenticates with a bearer token script can read: a host that does not opt in
still attaches the stored token to the notification hub through
`options.AccessTokenProvider = _tokenStorageService.GetAccessTokenAsync`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Notifications/NotificationHubService.cs`; off the browser the hub's own socket factory sets that bearer on the upgrade),
and to every `"APIClient"` call through `AuthDelegatingHandler`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs`). One
successful script injection can then lift a live token and use it from anywhere until it expires.

The ADC token-storage design note (kept in the private ADC repository) weighed four answers to "how
does an HttpOnly credential reach a cross-origin API": A, a same-origin proxy on the UI host; B, a
cookie scoped to a registrable domain shared by UI and API, sent straight to the gateway; C, keep the
script-readable token and shrink the blast radius (enforced CSP, short TTLs); and C+, an interim
hybrid with the refresh token in the HttpOnly cookie and the access token held in memory. C+ removes
the long-lived prize but still leaves a usable access token in script for its lifetime. The pieces A
needs already existed: the cookie pair and its writer (`ISessionCookieStore`, `MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/ISessionCookieStore.cs`, HttpOnly, Secure outside Development and on any HTTPS request in Development, `SessionCookieJar.cs`, with a
lifetime that defaults to `Jwt:RefreshTokenExpirationDays` when
that section is bound and to 7 days otherwise, `MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieSettings.cs`, resolved at `SessionCookieJar.cs`), and a single-flight refresher over that cookie
(`ICookieSessionRefresher`, `MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/CookieSessionRefresher.cs`, striped
per refresh token).

## Decision
The UI host serves the API on its own origin and forwards to the gateway server-side, attaching the
bearer it reads from the HttpOnly cookie. The browser never holds a token that any API accepts.

- **Opt-in, hosted in MMCA.Common.UI.Web.** `AddCommonSameOriginApiProxy(IConfiguration)`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyServiceExtensions.cs`)
  binds and validates the settings on start, registers YARP's forwarder and data
  protection, and replaces the Blazor Server circuit's `ITokenRefresher` and
  `ISessionCookieSync` with protected-handoff implementations.
  `MapCommonSameOriginApiProxy()`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyEndpointExtensions.cs`)
  maps `{PathPrefix}/{**path}` for every method, WebSocket upgrades included, anonymous by
  declaration, without antiforgery and outside the OpenAPI description. It fails the boot
  when the registration call is missing or when a later registration displaced the handoff
  services, because that would put the access token back in the page. The
  opt-in is per host only for a host that wires these primitives itself: the composed Blazor Web host
  helper `AddMmcaBlazorWebHost` registers the proxy unconditionally
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`)
  and `UseMmcaBlazorWebPipeline` maps it unconditionally, so
  every host built on the composed helper has the proxy, and `ForwardApiRequests` decides whether it forwards (MMCA.ADC, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, and MMCA.Store, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`).
  A host that leaves the proxy out has no proxy route, a `/client-config` without the same-origin address and
  `Lax` session cookies, but the framework writes it no session cookie at sign-in: `JsFetchSessionCookieSync.SyncAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/JsFetchSessionCookieSync.cs`) sends nothing, and
  the sign-in writers are the proxy's own rewrite and cookie handoff. Such a host calls
  `ISessionCookieStore.Write` itself if it wants the cookies.
- **Forwarding can be off.** `ForwardApiRequests` is `true` unless a host says otherwise. With `false`, for a site that
  renders everything on the server, every request under the prefix is answered 404 before any gate or session step, with
  the host's status-code pages off, and nothing of it reaches the gateway. The circuit goes on calling the gateway
  server-to-server and keeps its two handoff endpoints. A host with a WebAssembly client, or a page that calls the
  prefix from the browser (the view-as button and banner do), leaves it on.
- **Single addresses can pass.** `MapProviderNotice` and `MapSignInCallback`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/ApiPassThrough/ApiPassThroughEndpointExtensions.cs`) hand one
  address of the website on to one address of the API, whether or not forwarding is on, for callers the gates below
  would refuse: a payment or email provider, and a browser coming back from an outside sign-in. Both need the
  registration call, take literal paths only, are anonymous and give up on an API that is silent for 20 seconds
  (`ApiPassThroughEndpoint.cs`; no setting changes it). See Revision (2026-12-28) for what each lets through.
- **Settings.** `SameOriginApiProxySettings`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxySettings.cs`, section `SameOriginApiProxy`): `PathPrefix` `/api`, `GatewayAddress` defaulting to
  `Api:ApiEndpoint` so an Aspire discovery name resolves as it does for the host's other clients
  (filled at `SameOriginApiProxyServiceExtensions.cs`), token-issuing paths
  `auth/login`, `auth/register`, `auth/oauth/exchange`, `auth/sign-in-link/redeem`,
  `auth/passkeys/signin` plus any `AdditionalTokenIssuingPaths`,
  `MaxRequestBodySizeByPath`, `RefreshPath` `auth/refresh`, `RevokePath`
  `auth/revoke`, `RevokeCurrentPath` `auth/revoke/current`, the this-device sign-out, treated
  exactly like `RevokePath` (`SameOriginApiProxyEndpoint.cs`), `ViewAsEndPath`
  `auth/view-as/end` and `SessionCookieSameSite` `Strict`.
  `MaxRequestBodySizeByPath` is empty by default; each key is a gateway-relative path, matched
  case-insensitively on a whole-segment prefix with the longest key winning, and its value in bytes
  replaces the server default (Kestrel's is 30,000,000 bytes) for that path, so an upload the API
  accepts is not refused 413 at the UI host first. The validator refuses a prefix with route syntax,
  a non-absolute gateway and any `SameSite` other than `Strict` or `Lax`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxySettingsValidator.cs`),
  a `RefreshPath`, `RevokePath`, `RevokeCurrentPath`, `ViewAsEndPath` or additional token-issuing
  path that is not a non-empty relative path, and a `MaxRequestBodySizeByPath` entry whose key is not such a path or whose limit is not
  positive.
- **The request pipeline, in order.** `SameOriginApiProxyEndpoint`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyEndpoint.cs`)
  first disables the host's status-code pages for the request, so a proxied 401 or 404 with an empty
  body reaches the client as sent rather than as a re-executed HTML page, then runs every
  gate before anything is forwarded:
  1. **Same-origin gate.** An `Origin` that is not exactly the host's own (scheme, host and port as the
     app sees them; a sibling subdomain is another origin), a WebSocket upgrade with no `Origin`
     (HTTP/1.1 upgrade or HTTP/2 extended `CONNECT`), or a `Sec-Fetch-Site` other than `same-origin`
     is refused 403 `cross_origin_rejected`; `none` is allowed only on a plain GET or HEAD, for a
     user-initiated navigation such as a pasted download link (own-origin comparison, refusal).
  2. **`OPTIONS` answered locally** with 204 and no CORS grant, never forwarded, so no preflight
     reaches the gateway on the proxy's behalf. A request that clears the remaining steps
     and is forwarded keeps the browser's `Origin`, so the gateway's CORS middleware still sees it:
     the transformer starts from YARP's default header copy and never removes `Origin`
     (`SameOriginProxyTransformer.cs`, its rewrites).
  3. **CSRF header.** Every unsafe method must carry exactly `X-CSRF: 1` or gets 403
     `csrf_header_required`. The one exemption is a WebSocket opened over
     HTTP/2, an RFC 8441 extended `CONNECT` to which a browser cannot add headers and which the
     same-origin gate has already held to the host's own `Origin`. The
     constants are `SameOriginProxyHeaders`
     (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/SameOriginProxyHeaders.cs`).
  4. **Body-size cap.** When a `MaxRequestBodySizeByPath` key covers the gateway-relative path, the
     request's body limit is set to that value before anything reads the body
     (`SameOriginApiProxyEndpoint.cs`, keys ordered longest first).
  5. **Local refresh.** A browser POST to the refresh path resolves to no forward mode and is answered
     by the proxy itself, so nothing below runs for it (`SameOriginApiProxyEndpoint.cs`; what
     it returns is under "What the forward rewrites").
  6. **View-as overlay.** A live `mmca_view_as` overlay cookie
     (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/ViewAsOverlayCookie.cs`, [ADR-137](137-read-only-view-as-support-access.md)) supplies the bearer for every request except
     a sign-in or a sign-out, and one that is present but no longer readable as live (expired or
     unreadable) is marked for deletion (`SameOriginApiProxyEndpoint.cs`).
  7. **Session step.** A request with a session cookie is validated or refreshed through
     `ICookieSessionRefresher.ValidateOrRefreshAsync`; sign-in requests skip it so a stale session
     cannot block a login, and so does a request that forwards the overlay's bearer
     (`SameOriginApiProxyEndpoint.cs`).
  8. **Forward** through YARP over HTTP/1.1 with a 100-second activity timeout, so an HTTP/1.1
     WebSocket upgrade forwards as a plain upgrade and an HTTP/2 one is turned into an HTTP/1.1 GET
     upgrade to the gateway, with the bearer attached server-side.
  9. **One forced refresh and replay** when a safe, bodiless method comes back 401 with the session's
     bearer (a revoked token or a rotated key); nothing with a body, no upgrade and no view-as bearer
     is re-sent.
- **What the forward rewrites.** `SameOriginProxyTransformer` replaces any browser `Authorization` with
  the request's bearer, drops the `X-CSRF` header and strips the two session cookies and the view-as
  overlay cookie from the upstream `Cookie` header
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginProxyTransformer.cs`, names). A token-issuing response that opens a session, a 200 or a 201,
  moves the pair into the cookies and reaches the browser with `accessToken` replaced by its
  claims-only form and `refreshToken` emptied; any other success, such as a
  202 for a registration that awaits confirmation, passes through unchanged with no cookie written
  and `no-store`. A revoke forwards the bearer and clears the cookies whatever the
  upstream answered. A view-as grant, a POST whose last segment is `view-as`, answered
  with a 2xx whose `accessToken` is a readable JWT carrying both the `act_sub` and `vag` claims, moves
  that token into the overlay cookie and sends the claims-only form, leaving the session cookies alone
  (`SameOriginApiProxyEndpoint.cs`); any other grant
  response, a non-2xx or a body whose token fails those checks, passes through unchanged, token
  included (`SameOriginProxyTransformer.cs`). A present overlay is deleted on
  a view-as end, a sign-out, a sign-in answered 200 or 201, an overlay that is no longer readable as
  live (expired or unreadable), or an upstream 401 to its bearer (`SameOriginApiProxyEndpoint.cs`); a 401 captured for the forced refresh and replay
  deletes nothing, since the transformer returns before that check and the replay runs with no
  overlay treatment (`SameOriginProxyTransformer.cs`, `SameOriginApiProxyEndpoint.cs`). Outside the proxy the web host also deletes a
  present overlay on `DELETE /auth/session-cookie`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieEndpoints.cs`),
  which first ends the refresh session behind the cookies at the identity endpoint, best effort and
  only when `ICookieSessionEnder` is registered (`SessionCookieEndpoints.cs`, registered by
  `AddServerAuthSessionCookie` at `MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`),
  and on the circuit's cookie handoff, which opens a new session
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SessionHandoffEndpoints.cs`).
  A browser POST to the refresh path is answered by the proxy itself from the refresh cookie, with
  the claims-only `accessToken`, an empty `refreshToken` and the `accessTokenExpiry`; under a live
  overlay it answers from the overlay's claims and expiry and rotates nothing
  (`SameOriginApiProxyEndpoint.cs`, overlay branch).
- **Stateless: tokens stay in the existing cookie.** No server-side session store; the proxy reads and
  writes the same HttpOnly pair through `ISessionCookieStore` (`ISessionCookieStore.cs`).
- **The browser holds an unsigned claims copy.** `SessionClaimsToken.Create`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionClaimsToken.cs`)
  keeps the access token's payload under an `{"alg":"none","typ":"JWT"}` header with an empty
  signature, enough to render authentication state and nothing any API accepts.
  `/auth/session/token` always returns the claims copy, never the access token
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieEndpoints.cs`; under a live view-as overlay it answers first with the overlay's claims copy), and both
  session-cookie endpoints refuse a cross-site request 403 with the host's status-code pages switched
  off for it, as the proxy does. No endpoint takes a token from
  script: the server is the only writer of the session cookies
  (`SessionCookieEndpoints.cs`), through the proxy's `TokenIssuing` rewrite, which writes the
  pair and hands the browser the claims copy with `refreshToken` emptied
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginProxyTransformer.cs`),
  and the circuit's protected cookie handoff (`SessionHandoffEndpoints.cs`).
- **Refresh outcomes are three, not two.** `SessionRefreshStatus`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionRefreshOutcome.cs`) is
  `Refreshed`, `Rejected` (no refresh cookie, or the identity endpoint answered 400, 401 or 403) and
  `Unavailable` (any other status, a timeout, a network failure or an unreadable body),
  classified at `CookieSessionRefresher.cs`. "Any other status" covers 5xx, 429, 408, a 404
  from a misrouted gateway, and 409 `Auth.RefreshSuperseded` when another request rotated the same
  token inside `RefreshSessions:ReuseGraceSeconds` (`CookieSessionRefresher.cs`). The proxy
  clears the cookies and answers 401 only on `Rejected`; on `Unavailable` it keeps them, forwards and
  replays nothing, and answers 503 with the upstream `Retry-After`, or 5 seconds when there is none
  (`SameOriginApiProxyEndpoint.cs`).
- **The Blazor Server circuit trades handoffs, not tokens.** The circuit keeps calling the gateway
  server-to-server; it exchanges tokens with the cookies only as data-protected, purpose-bound
  handoffs that live one minute
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SessionHandoffProtector.cs`). The token handoff validates or refreshes from the cookies; when the circuit renews a token
  an API refused (a locked or revoked account, a rotated key) it posts
  `/auth/session/handoff?refresh=1`, which forces a refresh, because the access cookie still holds
  that unexpired token and the circuit's API calls never pass through the proxy's own forced refresh
  (`SessionHandoffEndpoints.cs`, called from `HandoffSessionServices.cs`). A
  live view-as overlay answers first and is never refreshed (`SessionHandoffEndpoints.cs`). The
  endpoint answers 401 `no_session` only when the session is over; an `Unavailable` refresh is 503
  `session_refresh_unavailable` with the upstream `Retry-After`, or 5 seconds when there is none, and
  the circuit does not read it as a sign-out (`HandoffSessionServices.cs`).
- **The WebAssembly client switches by configuration.** `/client-config` adds
  `SameOriginApiEndpoint` only on an opted-in host that forwards
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/ClientConfig/ClientConfigEndpointExtensions.cs`),
  the bootstrap resolves it against the app base address
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Settings/MmcaClientConfigBootstrap.cs`),
  and `ApiSettings.SameOriginApiEndpoint`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Settings/ApiSettings.cs`) then becomes the
  `"APIClient"` base address
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`) and adds
  `SameOriginProxyRequestHandler` (`DependencyInjection.cs`), which removes any
  `Authorization` header and stamps `X-CSRF: 1`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/SameOriginProxyRequestHandler.cs`).
- **Hubs are proxied too.** On an opted-in client the notification hub connects through the proxy
  with no token, no extra header and no access-token provider (`NotificationHubService.cs`). A browser cannot add headers to a WebSocket upgrade, so the proxy needs no
  `X-CSRF` there: a GET upgrade is a safe method and an HTTP/2 extended `CONNECT` is exempt
  (`SameOriginApiProxyEndpoint.cs`), and both are held to the host's own `Origin` by the
  same-origin gate; the proxy attaches the bearer to
  the upgrade server-side. Both modes skip negotiation and use WebSockets only, with no Server-Sent
  Events or long-polling fallback (`NotificationHubService.cs`).
- **Downloads follow the API client.** `ApiFileDownloadButton` resolves its anchor base as
  `SameOriginApiEndpoint`, then `WasmApiEndpoint`, then `ApiEndpoint`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Forms/ApiFileDownloadButton.razor.cs`),
  so a top-level GET carries the cookie and the proxy supplies the bearer. A button with
  `RequiresAuthentication` renders no link: its click fetches the file through its `HttpClientName` client
  (`"APIClient"` by default; `ApiFileDownloadButton.razor.cs`, `DownloadThroughClientAsync`,
  `ApiFileFetcher.GetAsync`), which on an opted-in WebAssembly client targets the proxy and strips any
  `Authorization` header like every other `"APIClient"` call.
- **MAUI is excluded.** Native heads keep OS SecureStorage and talk to the gateway directly; the
  `"APIClient"` pipeline changes only when `SameOriginApiEndpoint` is configured, which only an
  opted-in host's WebAssembly client receives (`DependencyInjection.cs`).
- **SameSite: Strict by default, Lax allowed.** The framework-wide cookie default stays `Lax`
  (`SessionCookieSettings.cs`); opting in raises it to the proxy's `SessionCookieSameSite`,
  `Strict` unless the host chooses `Lax` (`SameOriginApiProxySettings.cs`). CSRF protection
  rests on the header and origin gates above, not on `SameSite`. MMCA.ADC, which adopted the proxy
  with MMCA.Common 1.218.1 (ADC #236), sets `Lax` so a signed-in user arriving from a mailed deep
  link keeps the session on the first server render, and raises the body cap for
  `SessionAssets/file` to 52,494,336 bytes so session-material uploads the gateway and API accept are
  not refused at the UI host
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json`, the two settings). MMCA.Store also sets `Lax`, so a shopper returning from Stripe Checkout or arriving
  from a mailed deep link keeps the session on the first server render
  (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/appsettings.json`).
- **Gates.** The behavior is pinned by `SameOriginApiProxyOptInTests` (a host that does not
  opt in has no proxy route, an unchanged `/client-config` and `Lax` cookies, `MMCA.Common/Tests/Presentation/MMCA.Common.UI.Web.Tests/SameOriginProxy/SameOriginApiProxyOptInTests.cs`),
  `SameOriginApiProxyCsrfTests` (`SameOriginApiProxyCsrfTests.cs`), `SameOriginApiProxyOriginTests`
  (`SameOriginApiProxyOriginTests.cs`), `SameOriginApiProxyRefreshOutcomeTests`
  (`SameOriginApiProxyRefreshOutcomeTests.cs`), `SameOriginApiProxyHubTests`
  (`SameOriginApiProxyHubTests.cs`), `SameOriginApiProxyTokenTests`
  (`SameOriginApiProxyTokenTests.cs`), `SameOriginApiProxyAuthFlowTests`
  (`SameOriginApiProxyAuthFlowTests.cs`), `SameOriginApiProxyBodySizeTests`
  (`SameOriginApiProxyBodySizeTests.cs`), `SameOriginApiProxyRegistrationTests`
  (`SameOriginApiProxyRegistrationTests.cs`), `SameOriginApiProxyViewAsTests`
  (`SameOriginApiProxyViewAsTests.cs`) and `SessionHandoffServicesTests`
  (`SessionHandoffServicesTests.cs`), all in the same folder, and by `HiddenApiTests` in its `Hidden/`
  subfolder (`Hidden/HiddenApiTests.cs`), which pins `ForwardApiRequests`: `true` by default, and with `false`
  an empty 404 for every method and for a WebSocket upgrade, no session refresh, and working handoff endpoints.

## Rationale
- **Tokens out of script, with no infrastructure prerequisite.** An injected script can still call the
  API as the user while the page is open, but it cannot carry a token away: the only token in script
  is the unsigned claims copy (`SessionClaimsToken.cs`). Option B buys the same property only
  once UI and API share a registrable domain in every environment.
- **Reuse, not a second auth system.** The proxy is built on the cookie writer and the single-flight
  refresher that already served server-side rendering (`ISessionCookieStore.cs`, `CookieSessionRefresher.cs`), so there is one place a session is refreshed and one cookie
  format.
- **The right package.** MMCA.Common.UI.Web is server-only; the MMCA.Common.UI Razor class library is
  loaded by WebAssembly and MAUI heads, which cannot host a forwarder, and MMCA.Common.API is
  referenced by every service, which would carry a YARP dependency into hosts that never front a
  browser.
- **Defense in depth for CSRF.** A cookie that authenticates data calls must not be usable from
  another origin. The custom header cannot be sent cross-origin without a preflight, and the proxy
  never answers a preflight with a grant (`SameOriginApiProxyEndpoint.cs`); the origin gate
  covers what the header cannot, a WebSocket upgrade, which is not CORS-protected. Both gates were added after an adversarial review found upgrades and preflights open
  (commit fba02c29, which reached `main` in the squash commit e9c28d15, #469).
- **A blip at the identity endpoint must not sign users out.** Treating every failed refresh as the
  end of the session cleared the cookies on a 5xx or a timeout; separating `Unavailable` from
  `Rejected` keeps a live session and tells the client when to retry
  (`SessionRefreshOutcome.cs`).
- **SameSite is a usability choice, not the CSRF control.** Because the header and origin gates carry
  CSRF, a consumer can choose `Lax` for deep links without weakening the data path; `None` stays
  impossible (`SameOriginApiProxySettingsValidator.cs`).

## Trade-offs
- **One extra hop.** Every browser API call and every hub frame passes through the UI host before the
  gateway (`SameOriginApiProxyEndpoint.cs`).
- **The UI host becomes a stateful-ish auth edge.** It owns refresh, the refresh race, the 401 replay
  and cookie rotation for browser traffic (`SameOriginApiProxyEndpoint.cs`); a UI host outage now takes the browser's API path down with it.
- **Upload limits are the UI host's too.** Every proxied body passes through the UI host, so an
  upload larger than its server default is refused 413 there unless the host maps that path in
  `MaxRequestBodySizeByPath` (`SameOriginApiProxySettings.cs`); a consumer that raises a limit
  at the gateway or the API raises it here as well.
- **The UI host rate limiter now meters API traffic.** Its exempt prefixes are `/health`, `/alive`,
  `/_framework`, `/_content` and `/hubs`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`),
  and proxied hub traffic under `{PathPrefix}/hubs` (the hub at `/api/hubs/notifications`, `NotificationHubService.cs`) is exempt too (`UiRateLimitingExtensions.cs`).
  Beyond those prefixes only a request routed to a real static asset in the static-asset manifest is
  exempt; no path is exempt by its file extension alone. Every other proxied `/api/**`
  call counts against the per-IP window and the concurrency ceiling of
  [ADR-124](124-blazor-circuit-ceiling-ui-edge.md) (`UiRateLimitingExtensions.cs`, the chained limiters).
- **Ingress hosts must adopt forwarded headers or lose every POST.** The origin gate compares against
  the scheme, host and port as the app sees them (`SameOriginApiProxyEndpoint.cs`), so a host
  behind a TLS-terminating ingress must call `UseCommonUiForwardedHeaders()`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/CommonForwardedHeadersExtensions.cs`)
  first, or every browser POST is refused (`UPGRADING.md`).
- **Registration order matters.** `AddCommonSameOriginApiProxy` must come after every
  `ITokenRefresher` and `ISessionCookieSync` registration; the boot fails otherwise
  (`SameOriginApiProxyServiceExtensions.cs`).
- **Client code that presented the browser-held token breaks.** Decoding it for claims still works;
  sending it to the gateway does not (`UPGRADING.md`), and requests a host writes by hand
  must add `X-CSRF: 1` on unsafe methods (`UPGRADING.md`).
- **Script on the page can still act as the user.** The proxy removes theft, not use: an injected
  script runs same-origin and passes both gates. Content Security Policy
  ([ADR-023](023-security-response-headers.md)) stays the control for that.
- **Response compression sits in front of the proxy.** Outside Development the composed pipeline runs
  `UseResponseCompression` ahead of the proxy endpoint (`BlazorWebHostExtensions.cs`),
  enabled for HTTPS
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.cs`).
  It acts only on a response that arrives unencoded. The proxy never decompresses an upstream body
  (`SameOriginProxyInvoker.cs`), and a response that already carries a `Content-Encoding` passes
  through unchanged (`BlazorWebCompressionTests.cs`), so an answer the API host has already
  compressed (`ServiceHostBuilderExtensions.cs`) is not compressed again. The sign-in and view-as
  grant bodies are the exception: the proxy asks for them unencoded in order to rewrite them
  (`SameOriginProxyTransformer.cs`), so any compression of those happens on the UI host.

## Alternatives rejected
- **Option B: a same-site cookie sent straight to the API** (weighed 2026-10-01). Rejected because it
  needs UI and gateway under one registrable domain in every environment (DNS, certificates,
  infrastructure), a cookie-JWT path in every service, and credentialed gateway CORS. Revisit if
  production puts UI and API under one parent domain for other reasons.
- **Stopping at the C+ hybrid** (weighed 2026-10-01). Rejected because the access token stays in
  script for its lifetime, so theft is shortened rather than removed. C+ was the interim step, not the
  target.
- **A server-side session store** (rejected 2026-10-01). Holding tokens in a store keyed by an opaque
  session id would make every UI host depend on a stateful store and its availability; the existing
  HttpOnly cookie already keeps the tokens out of script, so the proxy stays stateless. Revisit if
  token size outgrows a cookie or server-side revocation of a browser session becomes a requirement.
- **Hosting the proxy in MMCA.Common.UI or MMCA.Common.API** (rejected 2026-10-01). The Razor class
  library is loaded by WebAssembly and MAUI heads, and the API package by every service, which would
  push YARP into hosts that front no browser.
- **`SameSite` or an antiforgery token as the CSRF control** (rejected 2026-10-01). `SameSite=Lax`
  must remain available for deep links, and the API client is not a form post; the fixed header plus
  the origin gate cover both fetches and WebSocket upgrades.
- **Forwarding `OPTIONS` to the gateway** (rejected 2026-10-01, after review). The gateway's CORS
  policy would then decide whether `X-CSRF` may be sent cross-origin to the proxy
  (`SameOriginApiProxyEndpoint.cs`).
- **Proxying MAUI too** (rejected 2026-10-01). A native head has no DOM and no script-injection
  surface, keeps tokens in OS SecureStorage, and would only gain a hop.

## Consequences
- **Adoption, per Blazor Web host.** A host on the composed `AddMmcaBlazorWebHost` /
  `UseMmcaBlazorWebPipeline` helpers already registers and maps the proxy
  (`BlazorWebHostExtensions.cs`) and only configures the section where a default
  does not fit. A host that wires the primitives itself registers after the session-cookie and token
  registrations, maps next to the session-cookie endpoints after `UseAuthorization`, configures the
  section only where a default does not fit, and calls `UseCommonUiForwardedHeaders()` first behind
  an ingress (`UPGRADING.md`). Step 4 there marks
  `POST /auth/session-cookie` as removed in 1.325.0: the session-cookie endpoints are
  `DELETE /auth/session-cookie` and `POST /auth/session/token` (`SessionCookieEndpoints.cs`).
- **The gateway URL stays configured.** `ApiEndpoint` keeps the gateway address for full-page
  navigations that must reach the gateway itself, such as the external sign-in challenge
  (`ApiSettings.cs`).
- **What to watch.** UI host 429s and concurrency rejections on `/api/**` after a consumer opts in
  (the limiter above now sees API traffic; proxied hub traffic stays exempt), 503
  `session_refresh_unavailable` rates as a signal of identity-endpoint health (read alongside the 409
  `Auth.RefreshSuperseded` rotation races it also counts, from a second tab or another replica inside
  `RefreshSessions:ReuseGraceSeconds`), and 403 `cross_origin_rejected` spikes after an ingress
  change, which usually mean forwarded headers are missing.

## Revision (2026-10-06)
- **Release state.** MMCA.Common v1.218.0 is released (tags `v1.218.0` and `v1.218.1`), and MMCA.ADC
  adopted the proxy with 1.218.1 (ADC #236); the Status line and the SameSite bullet no longer
  describe an unreleased version or an unmerged adoption branch.
- **CSRF exemption for HTTP/2 WebSockets.** An RFC 8441 extended `CONNECT` with `:protocol websocket`
  is exempt from the `X-CSRF` header and still held to the host's own `Origin`
  (`SameOriginApiProxyEndpoint.cs`); YARP turns it into an HTTP/1.1 GET upgrade
  upstream.
- **Rate limiter and hub traffic.** Proxied hub traffic under `{PathPrefix}/hubs` is exempt from the
  UI host limiter, while non-hub proxied paths count even with a file extension
  (`UiRateLimitingExtensions.cs`); the Trade-offs and Consequences text no longer
  says the hub is metered.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The proxy's own code, its gates and its settings are unchanged.
MMCA.Common v1.233.0 (#520, commit b222df4f) changed the hub transport, and it added
`RefreshSessionSettings.ReuseGraceSeconds` (section `RefreshSessions`, default 10, `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/RefreshSessionSettings.cs`) with a new
identity-endpoint answer, 409 `Auth.RefreshSuperseded` for a rotation inside that window
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs`). The proxy's unchanged `ClassifyFailure` routes that answer to `Unavailable`, a 503 with
`Retry-After` (`CookieSessionRefresher.cs`), so the refresh behavior the browser
sees changed, and the hub, refresh and What-to-watch text moved.

1. **The proxied hub sends no CSRF header.** The Decision bullet no longer says the hub connects with
   the `X-CSRF` header: it connects with no token and no extra header
   (`NotificationHubService.cs`), and the proxy lets the upgrade through because a
   GET upgrade is a safe method and an HTTP/2 extended `CONNECT` is exempt
   (`SameOriginApiProxyEndpoint.cs`), both held to the host's own `Origin`.
2. **WebSocket-only hub transport.** Both modes skip negotiation and use WebSockets only, with no
   Server-Sent Events or long-polling fallback (`NotificationHubService.cs`). Off the browser,
   the direct connection's socket factory sets the stored bearer on the upgrade
   (`NotificationHubService.cs`); the Context paragraph now says so.
3. **`Unavailable` covers every non-refusal status.** The Decision bullet now names 408, a misrouted
   404 and 409 `Auth.RefreshSuperseded` inside `RefreshSessions:ReuseGraceSeconds` alongside 5xx and
   429 (`CookieSessionRefresher.cs`).
4. **Implementing commits.** 4cfb4a35, b542dde1 and fba02c29 are on the feature branch only; the work
   reached `main` as the squash commit e9c28d15 (#469), contained in tag `v1.218.0`. The Rationale
   citation now names it.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The gates, their order, the refresh outcomes, the claims-only
browser token, the WebAssembly switch and the release provenance are unchanged. MMCA.Common v1.237.0
(#541, commit 87758096) added a seventh setting; the session cookie lifetime is no longer a fixed 7 days.

1. **`MaxRequestBodySizeByPath`.** A new setting maps gateway-relative paths to request body limits
   in bytes (case-insensitive, whole-segment prefix, longest key wins, replacing Kestrel's
   30,000,000-byte default; `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxySettings.cs`).
   The endpoint applies it after the gates and before the session step
   (`SameOriginApiProxyEndpoint.cs`). The Settings bullet, the pipeline list (new
   step 4), the SameSite bullet (MMCA.ADC raises `SessionAssets/file`, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json`) and the Trade-offs now say so.
2. **Validator.** Besides the prefix, gateway and `SameSite` checks
   (`SameOriginApiProxySettingsValidator.cs`), it refuses a malformed `RefreshPath`,
   `RevokePath` or additional token-issuing path and an invalid
   `MaxRequestBodySizeByPath` key or non-positive limit.
3. **Status-code pages disabled.** The endpoint turns the host's status-code pages off for the
   request before the gates, so a proxied empty-bodied 401 or 404 is not re-executed as an HTML page
   (`SameOriginApiProxyEndpoint.cs`); the pipeline lead now says so.
4. **Local refresh answer.** The refresh-path answer carries the claims-only `accessToken`, an empty
   `refreshToken` and `accessTokenExpiry` (`SameOriginApiProxyEndpoint.cs`); the Decision
   bullet names those fields instead of calling it the same shape as a forwarded sign-in response.
5. **Cookie lifetime.** `SessionCookieSettings.Lifetime` defaults to `Jwt:RefreshTokenExpirationDays`
   when bound and otherwise 7 days
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieSettings.cs`, `SessionCookieJar.cs`); the Context paragraph no longer says 7-day.
6. **Gates.** `SameOriginApiProxyBodySizeTests` (`SameOriginApiProxyBodySizeTests.cs`) and
   `SessionHandoffServicesTests` (`SessionHandoffServicesTests.cs`) join the listed gate classes.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The gates, their order, the refresh outcomes, the claims-only
browser token, the hub transport, the rate-limiter exemptions and the proxy settings are unchanged.
MMCA.Common #587 (commit 51c321fe) rewrote the comment above the `OPTIONS` answer, and #588 (commit e450a762)
changed the session cookie's `Secure` flag.

1. **`OPTIONS` and the gateway's CORS policy.** `OPTIONS` is still answered locally with 204 and
   never forwarded, so no preflight reaches the gateway (`SameOriginApiProxyEndpoint.cs`). A
   request that clears the remaining steps and is forwarded keeps the browser's `Origin`, because the
   transformer starts from YARP's default header copy and never removes `Origin`
   (`SameOriginProxyTransformer.cs`); it replaces or nulls `Authorization`, removes `X-CSRF` and
   strips the session cookies. So the gateway's CORS middleware still sees those requests.
   Decision step 2 and the ADR-082 entry in Related no longer say the gateway's CORS policy is never
   consulted.
2. **Adoption pointer.** Step 3 of the `UPGRADING.md` opt-in steps lists the settings a host may configure
   without `MaxRequestBodySizeByPath`; the Settings bullet above remains the reference for that seventh
   setting.
3. **Session cookie `Secure` flag.** The cookie is `Secure` outside Development and, in Development,
   on any HTTPS request, so only a plain `http://localhost` run goes without it
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieJar.cs`, `ISessionCookieStore.cs`); the Context paragraph now says so.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The gates, their order, the refresh outcomes, the session cookie
flags and lifetime, and the proxy settings are unchanged. MMCA.Common #615 (commit 0d40fff3, first tagged
v1.262.0) rewrote the comment above the session cookie options.

1. **`Secure` flag scope.** The cookie drops `Secure` for any plain-http request in Development,
   whatever the host name (`Secure = !environment.IsDevelopment() || context.Request.IsHttps`, `MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieJar.cs`); the
   2026-10-26 item 3 wording "only a plain `http://localhost` run" names the common case, not the rule.
   The Context paragraph already states the rule.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source (MMCA.Common v1.315.0). The gates, their order, the refresh
outcomes, the claims-only browser token, the hub transport, the rate limiter's exempt prefixes and
the SameSite rules are unchanged. Since the last revision the proxy gained passkey sign-in as a
default token-issuing path, a this-device sign-out path, the view-as overlay of
[ADR-137](137-read-only-view-as-support-access.md) and a pass-through for a token-issuing success that
opens no session, and the UI rate limiter dropped its file-extension exemption. Two existing
behaviors changed for an opted-in host: a token-issuing 2xx other than 200 or 201 no longer writes
the cookies even when it carries a token pair (item 2), and a POST to `auth/revoke/current`, once a
plain forward, now clears the session cookies (item 3). A host that does not opt in is unchanged.

1. **Passkey sign-in issues a session.** `DefaultTokenIssuingPaths` now has a fifth entry,
   `auth/passkeys/signin`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxySettings.cs`);
   the Settings bullet names it.
2. **Only a 200 or 201 opens a session.** On a token-issuing path the transformer moves the pair into
   the cookies only for a 200 or a 201; any other success, such as a 202 for a registration that
   awaits confirmation, is copied through with no cookie and `no-store`
   (`SameOriginProxyTransformer.cs`). The transformer bullet now says so, and
   `SameOriginApiProxyRegistrationTests` (`SameOriginApiProxyRegistrationTests.cs`) joins the
   gate classes.
3. **Two new settings, nine in all.** `RevokeCurrentPath` (`auth/revoke/current`, `SameOriginApiProxySettings.cs`) is treated exactly like `RevokePath`
   (`SameOriginApiProxyEndpoint.cs`), and `ViewAsEndPath` (`auth/view-as/end`, `SameOriginApiProxySettings.cs`) ends a view-as session; the validator checks both
   (`SameOriginApiProxySettingsValidator.cs`). The `UPGRADING.md` opt-in step 3
   still lists neither, nor `MaxRequestBodySizeByPath`; the Settings bullet remains the reference.
4. **View-as overlay.** A live `mmca_view_as` cookie
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/ViewAsOverlayCookie.cs`)
   supplies the forwarded bearer except on a sign-in or sign-out, and the session step is skipped
   when it does (`SameOriginApiProxyEndpoint.cs`); a view-as bearer is never
   refreshed or replayed. A POST whose last segment is `view-as` is a grant; on a 2xx
   whose `accessToken` is a JWT carrying both `act_sub` and `vag` the token moves into the overlay
   cookie with the session cookies untouched, and any other grant response passes through unchanged,
   token included (`SameOriginApiProxyEndpoint.cs`, `SameOriginProxyTransformer.cs`); a present overlay is deleted on a view-as end, a sign-out, a
   sign-in answered 200 or 201, an overlay no longer readable as live, or an upstream 401 to its
   bearer, but not on a 401 captured for replay (`SameOriginProxyTransformer.cs`, `SameOriginApiProxyEndpoint.cs`); the overlay cookie is stripped
   from the upstream `Cookie` header with the session pair; and the local refresh answer under a
   live overlay returns the overlay's claims and expiry and rotates nothing
   (`SameOriginApiProxyEndpoint.cs`). The pipeline gains the overlay step, and
   `SameOriginApiProxyViewAsTests` (`SameOriginApiProxyViewAsTests.cs`) joins the gate classes.
5. **No file-extension exemption from the UI rate limiter.** MMCA.Common #793 (commit 17b34b20,
   v1.313.0) replaced the rule that exempted any extension path outside the proxy prefix with one
   that exempts only a request routed to a real static asset
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`); the Trade-offs bullet now says so, and drops the proxy-prefix carve-out it no
   longer needs.
6. **The pipeline lists the local refresh.** A POST to the refresh path is answered after the
   body-size cap and before the overlay step (`SameOriginApiProxyEndpoint.cs`), now step 5 of
   the pipeline; the steps after it are renumbered.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-03)
MMCA.Common v1.331.0. No decision changed. The "browser holds an unsigned claims copy" bullet no longer
describes a setting or a browser seed endpoint, because neither exists: `/auth/session/token` always
answers a `SessionClaimsToken` (`SessionCookieEndpoints.cs`), the server is the only writer of
the cookies (`SessionCookieEndpoints.cs`, `ISessionCookieStore.cs`), and the writes
come from the `TokenIssuing` rewrite (`SameOriginProxyTransformer.cs`) and the cookie handoff
(`SessionHandoffEndpoints.cs`). The proxy's own cookie setting is the `SameSite` override
(`SameOriginApiProxyServiceExtensions.cs`).

## Revision (2026-12-06)
Re-verified against current source (MMCA.Common v1.338.0). No decision changed: the gates, their
order, the refresh outcomes, the claims-only browser token, the hub transport, the rate limiter's
exempt prefixes, the session cookie flags and lifetime, and the SameSite rules hold as written. Two
existing behaviors the ADR did not mention are now recorded.

1. **Authenticated downloads go through the API client.** An `ApiFileDownloadButton` with
   `RequiresAuthentication` renders no link and fetches through its `"APIClient"`
   (`ApiFileDownloadButton.razor.cs`), so on an opted-in WebAssembly client it
   reaches the proxy like any other API call (`DependencyInjection.cs`). The
   Downloads bullet now says so.
2. **The overlay is also deleted outside the proxy.** The web host deletes a present view-as overlay
   on `DELETE /auth/session-cookie` (`SessionCookieEndpoints.cs`) and on the circuit's cookie
   handoff (`SessionHandoffEndpoints.cs`), as `ViewAsOverlayCookie.cs` states; the
   transformer bullet now names both.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source (MMCA.Common v1.341.0). No decision changed: the gates, their
order, the refresh outcomes, the claims-only browser token, the WebAssembly switch, the hub transport
and the SameSite rules hold as written. Three existing behaviors the ADR did not record are now recorded.

1. **The composed host runs the proxy.** `AddMmcaBlazorWebHost` calls `AddCommonSameOriginApiProxy`
   unconditionally (`BlazorWebHostExtensions.cs`) and `UseMmcaBlazorWebPipeline` calls
   `MapCommonSameOriginApiProxy` unconditionally, so every host on the composed helper runs
   the proxy (MMCA.ADC, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, and MMCA.Store, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`, which also sets `Lax`).
   "A host that does not call `AddCommonSameOriginApiProxy` is unchanged" (`UPGRADING.md`)
   still holds, but only a host that wires the primitives itself can stay out. The first Decision
   bullet, the SameSite bullet and the Adoption consequence now say so.
2. **Sign-out ends the refresh session first.** `DELETE /auth/session-cookie` calls
   `ICookieSessionEnder.EndAsync` before it clears the cookies (`SessionCookieEndpoints.cs`),
   best effort and only when `AddServerAuthSessionCookie` registered the ender
   (`MMCA.Common.API/DependencyInjection.cs`); the transformer bullet now says so.
3. **Cross-site refusals bypass status-code pages.** Both session-cookie endpoints answer a
   cross-site request 403 through a `Forbidden` helper that switches the host's status-code pages
   off for it, mirroring the proxy (`SessionCookieEndpoints.cs`); the
   claims-copy bullet now says so, and names the overlay branch that answers `/auth/session/token`
   first under a live view-as overlay.
4. **Stale adoption step.** `UPGRADING.md` step 4 still names a `POST /auth/session-cookie`
   that is not mapped (the endpoints are `DELETE /auth/session-cookie`, `SessionCookieEndpoints.cs`, `POST /auth/session/token`); the Adoption consequence flags it. Step 3
   still omits `RevokeCurrentPath`, `ViewAsEndPath` and `MaxRequestBodySizeByPath`; the Settings
   bullet remains the reference.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source (MMCA.Common v1.346.0). No decision changed: the gates, their
order, the proxy's refresh outcomes, the claims-only browser token, the WebAssembly switch, the hub
transport, the rate limiter and the SameSite rules hold as written. The Blazor Server circuit's token
handoff changed behavior in v1.343.0 (MMCA.Common #885, commit cb414525), the composed pipeline gained
response compression in v1.346.0 (#901, commit fc8d7150).

1. **The circuit can force a refresh.** `POST /auth/session/handoff?refresh=1` calls
   `ICookieSessionRefresher.RefreshAsync` instead of validate-or-refresh
   (`SessionHandoffEndpoints.cs`). The circuit sends it when it renews a token an
   API refused (`ServerTokenStorageService.cs`, `HandoffSessionServices.cs`, `mmca-auth-cookie.js`), so a locked or revoked account's session ends instead of being handed
   its own unexpired token back. The circuit bullet now says so, and
   `SameOriginApiProxyAuthFlowTests.cs` covers it.
2. **The handoff tells "over" from "unavailable".** The endpoint answers 503
   `session_refresh_unavailable` with `Retry-After` (5 seconds by default) for an `Unavailable` refresh
   and 401 `no_session` only for a session that is over (`SessionHandoffEndpoints.cs`); the circuit bullet now says so. `SameOriginApiProxyAuthFlowTests` covers the 503 with
   `Retry-After` (`SameOriginApiProxyAuthFlowTests.cs`) and the 401 for a refused forced refresh.
3. **Response compression ahead of the proxy.** `UseMmcaBlazorWebPipeline` runs
   `UseResponseCompression` outside Development, before the proxy endpoint
   (`BlazorWebHostExtensions.cs`). It leaves a response that already carries a
   `Content-Encoding` unchanged; a new Trade-offs bullet records both.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-28)
MMCA.Common v1.359.0. The gates, their order, the refresh outcomes and the cookies are unchanged, and so is a host that
sets nothing. A website that calls its API only from the server had to close the prefix itself, and then had no
way to let a provider's notice through.

1. **`ForwardApiRequests`** is a new setting of `SameOriginApiProxySettings`, default `true`. With `false` the prefix is
   mapped to a 404 (`SameOriginApiProxyEndpointExtensions.cs`), and `/client-config` names no same-origin address
   (`ClientConfigEndpointExtensions.cs`). MMCA.Helpdesk's website sets it
   (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/appsettings.json`).
2. **`MapProviderNotice(path, apiPath, forwardedHeaders, maxRequestBodySize)`** is for the signed notice of a provider.
   It takes a POST and nothing else, sends the body byte for byte, and passes only the content type, the length and the
   headers it is told to, never a cookie. The default size limit is 256 KB (`DefaultMaxNoticeSize`). An API that
   cannot be reached is a 502 and a silent one a 504, so the provider sends again; the website itself never sends
   twice. The API must verify the signature and expect repeats.
3. **`MapSignInCallback(path, apiPath)`** is for the return of an outside sign-in. It takes a GET and nothing else, with
   the query string and the cookies except the website's own session, and hands back the API's redirect and cookies. The
   API must trust the forwarded host and scheme. The request that starts the sign-in needs a mapping of its own.
4. Both carry the trusted-caller secret of the UI host when one is configured, and both stay under its rate limiter.

The gate classes are `ProviderNoticeTests`, `SignInCallbackTests`, `PassThroughMappingTests` and
`PassThroughTrustedCallerTests`
(`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Web.Tests/ApiPassThrough/`).

## Revision (2027-01-01)
Re-verified against current source (MMCA.Common v1.364.0). No decision changed: this revision corrects what the
ADR says about a host without the proxy, one gate class it left out and one adoption note.

1. **A host without the proxy is not wholly unchanged.** The Status sentence describes v1.218.0, when
   `JsFetchSessionCookieSync.SyncAsync` still posted the tokens to the UI host. Item 1 of the 2026-12-08
   revision repeated it for v1.341.0, where it no longer held. Since v1.325.0 the
   `POST /auth/session-cookie` route and the `mmcaAuthCookie.set` script function do not exist
   (`MMCA.Common/UPGRADING.md`, section 1.325.0) and `SyncAsync` sends nothing
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/JsFetchSessionCookieSync.cs`). The framework
   writes the session pair at sign-in only from the proxy's rewrite (`SameOriginProxyTransformer.cs`) and the
   cookie handoff (`SessionHandoffEndpoints.cs`); `CookieSessionRefresher.cs` only rewrites a pair it has
   refreshed. What holds without the proxy is no proxy route, an unchanged `/client-config` and `Lax` cookies
   (`SameOriginApiProxyOptInTests.cs`). The first Decision bullet and the Gates bullet now say so.
2. **Gate class for the closed prefix.** `HiddenApiTests`
   (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Web.Tests/SameOriginProxy/Hidden/HiddenApiTests.cs`) pins
   `ForwardApiRequests` and joins the Gates bullet.
3. **Adoption step 4.** `UPGRADING.md` step 4 now marks `POST /auth/session-cookie` as removed in 1.325.0, so the
   Adoption consequence no longer warns about it.

## Related
[ADR-022](022-browser-session-cookie-auth.md) (the HttpOnly session cookie the proxy reads),
[ADR-051](051-client-auth-token-lifecycle.md) (client token lifecycle across render modes),
[ADR-023](023-security-response-headers.md) (security headers and the CSP),
[ADR-082](082-two-tier-cors-posture.md) (the gateway CORS posture, which never sees a proxied preflight
but still sees the browser's `Origin` on every forwarded request),
[ADR-088](088-gateway-edge-responsibilities.md) and
[ADR-089](089-gateway-topology-owned-by-configuration.md) (the gateway behind the proxy),
[ADR-124](124-blazor-circuit-ceiling-ui-edge.md) (the UI host as its own hardened edge),
[ADR-070](070-fail-fast-configuration-contract.md) (startup validation of the proxy settings).
Framework version and package figures live in `MMCA.Common/FACTS.md`.
