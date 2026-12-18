# ADR-131: Same-Origin API Proxy (a Backend-for-Frontend That Keeps Tokens Out of Browser Script)

## Status
Accepted (2026-10-01). Shipped in MMCA.Common v1.218.0. Revised 2026-10-06: v1.218.0 is released,
ADC adopted it through 1.218.1, HTTP/2 WebSocket CONNECT is exempt from the CSRF header, and proxied
hub traffic is exempt from the UI rate limiter.
Records the owner's TD-08 decision for Option A of the token-storage design note; the implementing
MMCA.Common commits are 4cfb4a35 (the proxy), b542dde1 (downloads through the proxy) and fba02c29
(refresh outcomes and the same-origin gate). Opt-in per host: a host that does not call
`AddCommonSameOriginApiProxy` is unchanged (`MMCA.Common/UPGRADING.md:2323`). Extends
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
unchanged) is now recorded, the session cookie lifetime follows the refresh-token lifetime, and
anchors are refreshed. Revised 2026-10-26: the `OPTIONS` step and the ADR-082 link now say that no
preflight reaches the gateway while a forwarded request keeps the browser's `Origin` for the gateway's
CORS middleware, the session cookie is also `Secure` on any HTTPS request in Development (MMCA.Common
#588), and anchors are refreshed after MMCA.Common #587, #588, #590, #612 and the release notes through
v1.261.0. Revised 2026-10-28: anchors refreshed after MMCA.Common #615 (first tagged v1.262.0).
Revised 2026-11-23: passkey sign-in is a default token-issuing path, a token-issuing path opens a
session only on a 200 or 201 (a 202 registration passes through with no cookie), two settings join
(`RevokeCurrentPath`, treated like `RevokePath`, and `ViewAsEndPath`), the proxy carries the
[ADR-137](137-read-only-view-as-support-access.md) view-as overlay cookie, the UI rate limiter
exempts no path by its file extension alone, two gate classes join, and anchors are refreshed
through MMCA.Common v1.315.0.
Revised 2026-12-03 (MMCA.Common v1.331.0): the claims-only browser token is the framework's only
mode rather than a setting the proxy turns on, and no endpoint accepts a token from script; see the
Revision (2026-12-03).
Revised 2026-12-06: the Decision now records the authenticated download's click path through the
`"APIClient"` and the two overlay deletions outside the proxy (sign-out and the cookie handoff), and
anchors are refreshed through MMCA.Common v1.338.0.
Revised 2026-12-08: the composed Blazor Web host helper registers and maps the proxy unconditionally,
so the opt-in is per host only for a host that wires the primitives itself; sign-out first ends the
refresh session at the identity endpoint; the session-cookie endpoints' cross-site 403 bypasses
status-code pages (v1.339.0); and anchors are refreshed through MMCA.Common v1.341.0.
Revised 2026-12-18: the circuit's token handoff forces a real refresh when an API refused its token
and answers 503 rather than 401 when the identity endpoint cannot decide (v1.343.0), the composed
pipeline runs response compression ahead of the proxy outside Development (v1.346.0), and anchors are
refreshed through MMCA.Common v1.346.0.

## Context
A Blazor WebAssembly client calls the API through the gateway, which is a different origin from the
UI host, so the HttpOnly session cookies the UI host writes (ADR-022) never travel with those calls.
The client therefore authenticates with a bearer token script can read: a host that does not opt in
still attaches the stored token to the notification hub through
`options.AccessTokenProvider = _tokenStorageService.GetAccessTokenAsync`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Notifications/NotificationHubService.cs:600`;
off the browser the hub's own socket factory sets that bearer on the upgrade, `:602-605`, `:632`, `:646-650`),
and to every `"APIClient"` call through `AuthDelegatingHandler`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs:37`). One
successful script injection can then lift a live token and use it from anywhere until it expires.

The ADC token-storage design note (kept in the private ADC repository) weighed four answers to "how
does an HttpOnly credential reach a cross-origin API": A, a same-origin proxy on the UI host; B, a
cookie scoped to a registrable domain shared by UI and API, sent straight to the gateway; C, keep the
script-readable token and shrink the blast radius (enforced CSP, short TTLs); and C+, an interim
hybrid with the refresh token in the HttpOnly cookie and the access token held in memory. C+ removes
the long-lived prize but still leaves a usable access token in script for its lifetime. The pieces A
needs already existed: the cookie pair and its writer (`ISessionCookieStore`,
`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/ISessionCookieStore.cs:17`, HttpOnly,
Secure outside Development and on any HTTPS request in Development, `SessionCookieJar.cs:113-114`, with a
lifetime that defaults to `Jwt:RefreshTokenExpirationDays` when
that section is bound and to 7 days otherwise,
`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieSettings.cs:21-28`,
resolved at `SessionCookieJar.cs:80-92`), and a single-flight refresher over that cookie
(`ICookieSessionRefresher`,
`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/CookieSessionRefresher.cs:35`, striped
per refresh token, `:75-79`, `:95`).

## Decision
The UI host serves the API on its own origin and forwards to the gateway server-side, attaching the
bearer it reads from the HttpOnly cookie. The browser never holds a token that any API accepts.

- **Opt-in, hosted in MMCA.Common.UI.Web.** `AddCommonSameOriginApiProxy(IConfiguration)`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyServiceExtensions.cs:51`)
  binds and validates the settings on start (`:55-67`), registers YARP's forwarder (`:72`) and data
  protection (`:73`), and replaces the Blazor Server circuit's `ITokenRefresher` and
  `ISessionCookieSync` with protected-handoff implementations (`:79-80`).
  `MapCommonSameOriginApiProxy()`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyEndpointExtensions.cs:33`)
  maps `{PathPrefix}/{**path}` for every method, WebSocket upgrades included, anonymous by
  declaration, without antiforgery and outside the OpenAPI description (`:49-52`). It fails the boot
  when the registration call is missing (`:38-42`) or when a later registration displaced the handoff
  services, because that would put the access token back in the page (`:59-69`, `:85-90`). The
  opt-in is per host only for a host that wires these primitives itself: the composed Blazor Web host
  helper `AddMmcaBlazorWebHost` registers the proxy unconditionally
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:141-142`)
  and `UseMmcaBlazorWebPipeline` maps it unconditionally (`:228`), with no option to turn it off, so
  every host built on the composed helper runs the proxy (MMCA.ADC,
  `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:27`, and MMCA.Store,
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:30`, `:86`).
- **Settings.** `SameOriginApiProxySettings`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxySettings.cs:22`,
  section `SameOriginApiProxy`, `:25`): `PathPrefix` `/api` (`:40`), `GatewayAddress` defaulting to
  `Api:ApiEndpoint` so an Aspire discovery name resolves as it does for the host's other clients
  (`:48`, filled at `SameOriginApiProxyServiceExtensions.cs:57-64`), token-issuing paths
  `auth/login`, `auth/register`, `auth/oauth/exchange`, `auth/sign-in-link/redeem`,
  `auth/passkeys/signin` plus any `AdditionalTokenIssuingPaths` (`:33`, `:54`),
  `MaxRequestBodySizeByPath` (`:56-77`), `RefreshPath` `auth/refresh` (`:84`), `RevokePath`
  `auth/revoke` (`:91`), `RevokeCurrentPath` `auth/revoke/current`, the this-device sign-out, treated
  exactly like `RevokePath` (`:99`, `SameOriginApiProxyEndpoint.cs:332-337`), `ViewAsEndPath`
  `auth/view-as/end` (`:108`) and `SessionCookieSameSite` `Strict` (`:116`).
  `MaxRequestBodySizeByPath` is empty by default; each key is a gateway-relative path, matched
  case-insensitively on a whole-segment prefix with the longest key winning, and its value in bytes
  replaces the server default (Kestrel's is 30,000,000 bytes) for that path, so an upload the API
  accepts is not refused 413 at the UI host first. The validator refuses a prefix with route syntax,
  a non-absolute gateway and any `SameSite` other than `Strict` or `Lax`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxySettingsValidator.cs:28-45`),
  a `RefreshPath`, `RevokePath`, `RevokeCurrentPath`, `ViewAsEndPath` or additional token-issuing
  path that is not a non-empty relative path (`:47-51`), and a `MaxRequestBodySizeByPath` entry whose key is not such a path or whose limit is not
  positive (`:53-66`).
- **The request pipeline, in order.** `SameOriginApiProxyEndpoint`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyEndpoint.cs:30`)
  first disables the host's status-code pages for the request, so a proxied 401 or 404 with an empty
  body reaches the client as sent rather than as a re-executed HTML page (`:77-82`), then runs every
  gate before anything is forwarded (`:84`, `:254-283`):
  1. **Same-origin gate.** An `Origin` that is not exactly the host's own (scheme, host and port as the
     app sees them; a sibling subdomain is another origin), a WebSocket upgrade with no `Origin`
     (HTTP/1.1 upgrade or HTTP/2 extended `CONNECT`), or a `Sec-Fetch-Site` other than `same-origin`
     is refused 403 `cross_origin_rejected`; `none` is allowed only on a plain GET or HEAD, for a
     user-initiated navigation such as a pasted download link (`:132-224`, own-origin comparison
     `:156-177`, refusal `:256-261`).
  2. **`OPTIONS` answered locally** with 204 and no CORS grant, never forwarded, so no preflight
     reaches the gateway on the proxy's behalf (`:263-272`). A request that clears the remaining steps
     and is forwarded keeps the browser's `Origin`, so the gateway's CORS middleware still sees it:
     the transformer starts from YARP's default header copy and never removes `Origin`
     (`SameOriginProxyTransformer.cs:72`, its rewrites at `:79-81`).
  3. **CSRF header.** Every unsafe method must carry exactly `X-CSRF: 1` or gets 403
     `csrf_header_required` (`:124-130`, `:275-280`). The one exemption is a WebSocket opened over
     HTTP/2, an RFC 8441 extended `CONNECT` to which a browser cannot add headers and which the
     same-origin gate has already held to the host's own `Origin` (`:179-189`, `:275`). The
     constants are `SameOriginProxyHeaders`
     (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/SameOriginProxyHeaders.cs:11`,
     `:14`, `:17`).
  4. **Body-size cap.** When a `MaxRequestBodySizeByPath` key covers the gateway-relative path, the
     request's body limit is set to that value before anything reads the body
     (`SameOriginApiProxyEndpoint.cs:91-92`, `:369-392`, keys ordered longest first at `:65-71`).
  5. **Local refresh.** A browser POST to the refresh path resolves to no forward mode and is answered
     by the proxy itself, so nothing below runs for it (`SameOriginApiProxyEndpoint.cs:94-99`; what
     it returns is under "What the forward rewrites").
  6. **View-as overlay.** A live `mmca_view_as` overlay cookie
     (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/ViewAsOverlayCookie.cs:40`,
     [ADR-137](137-read-only-view-as-support-access.md)) supplies the bearer for every request except
     a sign-in or a sign-out, and one that is present but no longer readable as live (expired or
     unreadable) is marked for deletion (`SameOriginApiProxyEndpoint.cs:101`, `:399-422`, `:413`,
     `:420`).
  7. **Session step.** A request with a session cookie is validated or refreshed through
     `ICookieSessionRefresher.ValidateOrRefreshAsync`; sign-in requests skip it so a stale session
     cannot block a login, and so does a request that forwards the overlay's bearer
     (`SameOriginApiProxyEndpoint.cs:102-113`).
  8. **Forward** through YARP over HTTP/1.1 with a 100-second activity timeout, so an HTTP/1.1
     WebSocket upgrade forwards as a plain upgrade and an HTTP/2 one is turned into an HTTP/1.1 GET
     upgrade to the gateway (`:45-53`, `:427-437`), with the bearer attached server-side.
  9. **One forced refresh and replay** when a safe, bodiless method comes back 401 with the session's
     bearer (a revoked token or a rotated key); nothing with a body, no upgrade and no view-as bearer
     is re-sent (`:118-121`, `:230-239`, `:351-367`).
- **What the forward rewrites.** `SameOriginProxyTransformer` replaces any browser `Authorization` with
  the request's bearer, drops the `X-CSRF` header and strips the two session cookies and the view-as
  overlay cookie from the upstream `Cookie` header
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginProxyTransformer.cs:79-81`,
  names at `:60-61`, `:295-317`). A token-issuing response that opens a session, a 200 or a 201,
  moves the pair into the cookies and reaches the browser with `accessToken` replaced by its
  claims-only form and `refreshToken` emptied (`:156-157`, `:223-262`); any other success, such as a
  202 for a registration that awaits confirmation, passes through unchanged with no cookie written
  and `no-store` (`:135-150`). A revoke forwards the bearer and clears the cookies whatever the
  upstream answered (`:108-113`). A view-as grant, a POST whose last segment is `view-as`, answered
  with a 2xx whose `accessToken` is a readable JWT carrying both the `act_sub` and `vag` claims, moves
  that token into the overlay cookie and sends the claims-only form, leaving the session cookies alone
  (`:120-124`, `:171-215`, `:264-288`, `SameOriginApiProxyEndpoint.cs:344-348`); any other grant
  response, a non-2xx or a body whose token fails those checks, passes through unchanged, token
  included (`SameOriginProxyTransformer.cs:126`, `:190`, `:207-209`). A present overlay is deleted on
  a view-as end, a sign-out, a sign-in answered 200 or 201, an overlay that is no longer readable as
  live (expired or unreadable), or an upstream 401 to its bearer (`:164-169`,
  `SameOriginApiProxyEndpoint.cs:413`, `:420`); a 401 captured for the forced refresh and replay
  deletes nothing, since the transformer returns before that check and the replay runs with no
  overlay treatment (`SameOriginProxyTransformer.cs:95-99`, `:103`,
  `SameOriginApiProxyEndpoint.cs:366`, `:424-425`). Outside the proxy the web host also deletes a
  present overlay on `DELETE /auth/session-cookie`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieEndpoints.cs:63-66`),
  which first ends the refresh session behind the cookies at the identity endpoint, best effort and
  only when `ICookieSessionEnder` is registered (`SessionCookieEndpoints.cs:57-60`, registered by
  `AddServerAuthSessionCookie` at `MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:201`),
  and on the circuit's cookie handoff, which opens a new session
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SessionHandoffEndpoints.cs:86-89`).
  A browser POST to the refresh path is answered by the proxy itself from the refresh cookie, with
  the claims-only `accessToken`, an empty `refreshToken` and the `accessTokenExpiry`; under a live
  overlay it answers from the overlay's claims and expiry and rotates nothing
  (`SameOriginApiProxyEndpoint.cs:94-99`, `:322-325`, `:439-479`, overlay branch `:446-461`).
- **Stateless: tokens stay in the existing cookie.** No server-side session store; the proxy reads and
  writes the same HttpOnly pair through `ISessionCookieStore` (`ISessionCookieStore.cs:23`, `:27`).
- **The browser holds an unsigned claims copy.** `SessionClaimsToken.Create`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionClaimsToken.cs:25-33`)
  keeps the access token's payload under an `{"alg":"none","typ":"JWT"}` header with an empty
  signature (`:17`), enough to render authentication state and nothing any API accepts (`:7-13`).
  `/auth/session/token` always returns the claims copy, never the access token
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieEndpoints.cs:106-108`;
  under a live view-as overlay it answers first with the overlay's claims copy, `:94-97`), and both
  session-cookie endpoints refuse a cross-site request 403 with the host's status-code pages switched
  off for it, as the proxy does (`:52-55`, `:86-89`, `:122-130`). No endpoint takes a token from
  script: the server is the only writer of the session cookies
  (`SessionCookieEndpoints.cs:17-19`), through the proxy's `TokenIssuing` rewrite, which writes the
  pair and hands the browser the claims copy with `refreshToken` emptied
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginProxyTransformer.cs:258-260`),
  and the circuit's protected cookie handoff (`SessionHandoffEndpoints.cs:80`).
- **Refresh outcomes are three, not two.** `SessionRefreshStatus`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionRefreshOutcome.cs:4`) is
  `Refreshed`, `Rejected` (no refresh cookie, or the identity endpoint answered 400, 401 or 403) and
  `Unavailable` (any other status, a timeout, a network failure or an unreadable body) (`:10-23`),
  classified at `CookieSessionRefresher.cs:131-134`. "Any other status" covers 5xx, 429, 408, a 404
  from a misrouted gateway, and 409 `Auth.RefreshSuperseded` when another request rotated the same
  token inside `RefreshSessions:ReuseGraceSeconds` (`CookieSessionRefresher.cs:122-130`). The proxy
  clears the cookies and answers 401 only on `Rejected`; on `Unavailable` it keeps them, forwards and
  replays nothing, and answers 503 with the upstream `Retry-After`, or 5 seconds when there is none
  (`SameOriginApiProxyEndpoint.cs:55-56`, `:292-309`).
- **The Blazor Server circuit trades handoffs, not tokens.** The circuit keeps calling the gateway
  server-to-server; it exchanges tokens with the cookies only as data-protected, purpose-bound
  handoffs that live one minute
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SessionHandoffProtector.cs:19`,
  `:21-27`). The token handoff validates or refreshes from the cookies; when the circuit renews a token
  an API refused (a locked or revoked account, a rotated key) it posts
  `/auth/session/handoff?refresh=1`, which forces a refresh, because the access cookie still holds
  that unexpired token and the circuit's API calls never pass through the proxy's own forced refresh
  (`SessionHandoffEndpoints.cs:47-53`, `:103-104`, called from `HandoffSessionServices.cs:24-32`). A
  live view-as overlay answers first and is never refreshed (`SessionHandoffEndpoints.cs:39-45`). The
  endpoint answers 401 `no_session` only when the session is over; an `Unavailable` refresh is 503
  `session_refresh_unavailable` with the upstream `Retry-After`, or 5 seconds when there is none, and
  the circuit does not read it as a sign-out (`:101`, `:111-126`, `HandoffSessionServices.cs:31-49`).
- **The WebAssembly client switches by configuration.** `/client-config` adds
  `SameOriginApiEndpoint` only on an opted-in host
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/ClientConfig/ClientConfigEndpointExtensions.cs:151-160`),
  the bootstrap resolves it against the app base address
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Settings/MmcaClientConfigBootstrap.cs:98`),
  and `ApiSettings.SameOriginApiEndpoint`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Settings/ApiSettings.cs:39`) then becomes the
  `"APIClient"` base address
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs:182`) and adds
  `SameOriginProxyRequestHandler` (`DependencyInjection.cs:195-201`), which removes any
  `Authorization` header and stamps `X-CSRF: 1`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/SameOriginProxyRequestHandler.cs:11`,
  `:18-20`).
- **Hubs are proxied too.** On an opted-in client the notification hub connects through the proxy
  with no token, no extra header and no access-token provider (`NotificationHubService.cs:106-107`,
  `:112-116`, `:595-598`). A browser cannot add headers to a WebSocket upgrade, so the proxy needs no
  `X-CSRF` there: a GET upgrade is a safe method and an HTTP/2 extended `CONNECT` is exempt
  (`SameOriginApiProxyEndpoint.cs:275`), and both are held to the host's own `Origin` by the
  same-origin gate (`:197-205`); the proxy attaches the bearer to
  the upgrade server-side. Both modes skip negotiation and use WebSockets only, with no Server-Sent
  Events or long-polling fallback (`NotificationHubService.cs:592-593`).
- **Downloads follow the API client.** `ApiFileDownloadButton` resolves its anchor base as
  `SameOriginApiEndpoint`, then `WasmApiEndpoint`, then `ApiEndpoint`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Forms/ApiFileDownloadButton.razor.cs:136`),
  so a top-level GET carries the cookie and the proxy supplies the bearer. A button with
  `RequiresAuthentication` renders no link: its click fetches the file through its `HttpClientName` client
  (`"APIClient"` by default, `ApiFileDownloadButton.razor.cs:88`; used at `:220`; `DownloadThroughClientAsync`, `:146`;
  `ApiFileFetcher.GetAsync`, `:223`), which on an opted-in WebAssembly client targets the proxy and
  strips any `Authorization` header like every other `"APIClient"` call.
- **MAUI is excluded.** Native heads keep OS SecureStorage and talk to the gateway directly; the
  `"APIClient"` pipeline changes only when `SameOriginApiEndpoint` is configured, which only an
  opted-in host's WebAssembly client receives (`DependencyInjection.cs:163-167`).
- **SameSite: Strict by default, Lax allowed.** The framework-wide cookie default stays `Lax`
  (`SessionCookieSettings.cs:19`); opting in raises it to the proxy's `SessionCookieSameSite`,
  `Strict` unless the host chooses `Lax` (`SameOriginApiProxySettings.cs:110-116`). CSRF protection
  rests on the header and origin gates above, not on `SameSite`. MMCA.ADC, which adopted the proxy
  with MMCA.Common 1.218.1 (ADC #236), sets `Lax` so a signed-in user arriving from a mailed deep
  link keeps the session on the first server render, and raises the body cap for
  `SessionAssets/file` to 52,494,336 bytes so session-material uploads the gateway and API accept are
  not refused at the UI host
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json:77-91`, the two settings at `:87`,
  `:88-90`). MMCA.Store also sets `Lax`, so a shopper returning from Stripe Checkout or arriving
  from a mailed deep link keeps the session on the first server render
  (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/appsettings.json:60-65`).
- **Gates.** The behavior is pinned by `SameOriginApiProxyOptInTests` (hosts that do not opt in are
  unchanged,
  `MMCA.Common/Tests/Presentation/MMCA.Common.UI.Web.Tests/SameOriginProxy/SameOriginApiProxyOptInTests.cs:22`),
  `SameOriginApiProxyCsrfTests` (`SameOriginApiProxyCsrfTests.cs:12`), `SameOriginApiProxyOriginTests`
  (`SameOriginApiProxyOriginTests.cs:14`), `SameOriginApiProxyRefreshOutcomeTests`
  (`SameOriginApiProxyRefreshOutcomeTests.cs:14`), `SameOriginApiProxyHubTests`
  (`SameOriginApiProxyHubTests.cs:29`), `SameOriginApiProxyTokenTests`
  (`SameOriginApiProxyTokenTests.cs:15`), `SameOriginApiProxyAuthFlowTests`
  (`SameOriginApiProxyAuthFlowTests.cs:19`), `SameOriginApiProxyBodySizeTests`
  (`SameOriginApiProxyBodySizeTests.cs:40`), `SameOriginApiProxyRegistrationTests`
  (`SameOriginApiProxyRegistrationTests.cs:15`), `SameOriginApiProxyViewAsTests`
  (`SameOriginApiProxyViewAsTests.cs:17`) and `SessionHandoffServicesTests`
  (`SessionHandoffServicesTests.cs:14`), all in the same folder.

## Rationale
- **Tokens out of script, with no infrastructure prerequisite.** An injected script can still call the
  API as the user while the page is open, but it cannot carry a token away: the only token in script
  is the unsigned claims copy (`SessionClaimsToken.cs:7-13`). Option B buys the same property only
  once UI and API share a registrable domain in every environment.
- **Reuse, not a second auth system.** The proxy is built on the cookie writer and the single-flight
  refresher that already served server-side rendering (`ISessionCookieStore.cs:17`,
  `CookieSessionRefresher.cs:75-79`), so there is one place a session is refreshed and one cookie
  format.
- **The right package.** MMCA.Common.UI.Web is server-only; the MMCA.Common.UI Razor class library is
  loaded by WebAssembly and MAUI heads, which cannot host a forwarder, and MMCA.Common.API is
  referenced by every service, which would carry a YARP dependency into hosts that never front a
  browser.
- **Defense in depth for CSRF.** A cookie that authenticates data calls must not be usable from
  another origin. The custom header cannot be sent cross-origin without a preflight, and the proxy
  never answers a preflight with a grant (`SameOriginApiProxyEndpoint.cs:263-272`); the origin gate
  covers what the header cannot, a WebSocket upgrade, which is not CORS-protected
  (`:139-141`). Both gates were added after an adversarial review found upgrades and preflights open
  (commit fba02c29, which reached `main` in the squash commit e9c28d15, #469).
- **A blip at the identity endpoint must not sign users out.** Treating every failed refresh as the
  end of the session cleared the cookies on a 5xx or a timeout; separating `Unavailable` from
  `Rejected` keeps a live session and tells the client when to retry
  (`SessionRefreshOutcome.cs:12-23`).
- **SameSite is a usability choice, not the CSRF control.** Because the header and origin gates carry
  CSRF, a consumer can choose `Lax` for deep links without weakening the data path; `None` stays
  impossible (`SameOriginApiProxySettingsValidator.cs:42-45`).

## Trade-offs
- **One extra hop.** Every browser API call and every hub frame passes through the UI host before the
  gateway (`SameOriginApiProxyEndpoint.cs:427-437`).
- **The UI host becomes a stateful-ish auth edge.** It owns refresh, the refresh race, the 401 replay
  and cookie rotation for browser traffic (`SameOriginApiProxyEndpoint.cs:351-367`,
  `:439-479`); a UI host outage now takes the browser's API path down with it.
- **Upload limits are the UI host's too.** Every proxied body passes through the UI host, so an
  upload larger than its server default is refused 413 there unless the host maps that path in
  `MaxRequestBodySizeByPath` (`SameOriginApiProxySettings.cs:56-77`); a consumer that raises a limit
  at the gateway or the API raises it here as well.
- **The UI host rate limiter now meters API traffic.** Its exempt prefixes are `/health`, `/alive`,
  `/_framework`, `/_content` and `/hubs`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs:58`),
  and proxied hub traffic under `{PathPrefix}/hubs` (the hub at `/api/hubs/notifications`,
  `NotificationHubService.cs:109`) is exempt too (`UiRateLimitingExtensions.cs:53-56`, `:80-82`).
  Beyond those prefixes only a request routed to a real static asset in the static-asset manifest is
  exempt; no path is exempt by its file extension alone (`:68-70`, `:97-98`). Every other proxied `/api/**`
  call counts against the per-IP window and the concurrency ceiling of
  [ADR-124](124-blazor-circuit-ceiling-ui-edge.md) (`UiRateLimitingExtensions.cs:100-106`,
  `:129`, `:177`, the chained limiters at `:233-237`).
- **Ingress hosts must adopt forwarded headers or lose every POST.** The origin gate compares against
  the scheme, host and port as the app sees them (`SameOriginApiProxyEndpoint.cs:156-177`), so a host
  behind a TLS-terminating ingress must call `UseCommonUiForwardedHeaders()`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/CommonForwardedHeadersExtensions.cs:24`)
  first, or every browser POST is refused (`UPGRADING.md:2313-2316`).
- **Registration order matters.** `AddCommonSameOriginApiProxy` must come after every
  `ITokenRefresher` and `ISessionCookieSync` registration; the boot fails otherwise
  (`SameOriginApiProxyServiceExtensions.cs:29-35`).
- **Client code that presented the browser-held token breaks.** Decoding it for claims still works;
  sending it to the gateway does not (`UPGRADING.md:2317-2318`), and requests a host writes by hand
  must add `X-CSRF: 1` on unsafe methods (`UPGRADING.md:2311-2312`).
- **Script on the page can still act as the user.** The proxy removes theft, not use: an injected
  script runs same-origin and passes both gates. Content Security Policy
  ([ADR-023](023-security-response-headers.md)) stays the control for that.
- **Response compression sits in front of the proxy.** Outside Development the composed pipeline runs
  `UseResponseCompression` ahead of the proxy endpoint (`BlazorWebHostExtensions.cs:197-200`, `:228`),
  enabled for HTTPS
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.cs:70-82`).
  It acts only on a response that arrives unencoded. The proxy never decompresses an upstream body
  (`SameOriginProxyInvoker.cs:54`), and a response that already carries a `Content-Encoding` passes
  through unchanged (`BlazorWebCompressionTests.cs:128-159`), so an answer the API host has already
  compressed (`ServiceHostBuilderExtensions.cs:118`) is not compressed again. The sign-in and view-as
  grant bodies are the exception: the proxy asks for them unencoded in order to rewrite them
  (`SameOriginProxyTransformer.cs:83-87`), so any compression of those happens on the UI host.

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
  (`SameOriginApiProxyEndpoint.cs:263-266`).
- **Proxying MAUI too** (rejected 2026-10-01). A native head has no DOM and no script-injection
  surface, keeps tokens in OS SecureStorage, and would only gain a hop.

## Consequences
- **Adoption, per Blazor Web host.** A host on the composed `AddMmcaBlazorWebHost` /
  `UseMmcaBlazorWebPipeline` helpers already registers and maps the proxy
  (`BlazorWebHostExtensions.cs:141-142`, `:228`) and only configures the section where a default
  does not fit. A host that wires the primitives itself registers after the session-cookie and token
  registrations, maps next to the session-cookie endpoints after `UseAuthorization`, configures the
  section only where a default does not fit, and calls `UseCommonUiForwardedHeaders()` first behind
  an ingress (`UPGRADING.md:2292-2323`). Step 4 there (`:2308`) still names a
  `POST /auth/session-cookie`, which is not mapped: the session-cookie endpoints are
  `DELETE /auth/session-cookie` and `POST /auth/session/token` (`SessionCookieEndpoints.cs:50`,
  `:79`).
- **The gateway URL stays configured.** `ApiEndpoint` keeps the gateway address for full-page
  navigations that must reach the gateway itself, such as the external sign-in challenge
  (`ApiSettings.cs:35-36`).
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
  (`SameOriginApiProxyEndpoint.cs:169-172`, `:251`); YARP turns it into an HTTP/1.1 GET upgrade
  upstream (`:40-48`).
- **Rate limiter and hub traffic.** Proxied hub traffic under `{PathPrefix}/hubs` is exempt from the
  UI host limiter, while non-hub proxied paths count even with a file extension
  (`UiRateLimitingExtensions.cs:51-56`, `:65-70`); the Trade-offs and Consequences text no longer
  says the hub is metered.
- Every `path:line` anchor in the live sections was re-verified against current source and moved
  where the code had moved.

## Revision (2026-10-07)
Re-verified against current source. The proxy's own code, its gates and its settings are unchanged.
MMCA.Common v1.233.0 (#520, commit b222df4f) changed the hub transport, and it added
`RefreshSessionSettings.ReuseGraceSeconds` (section `RefreshSessions`, default 10,
`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/RefreshSessionSettings.cs:12`, `:98`) with a new
identity-endpoint answer, 409 `Auth.RefreshSuperseded` for a rotation inside that window
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs:276-280`, `:330`,
`:438`). The proxy's unchanged `ClassifyFailure` routes that answer to `Unavailable`, a 503 with
`Retry-After` (`CookieSessionRefresher.cs:122-125`, `:195-197`), so the refresh behavior the browser
sees changed, and the hub, refresh and What-to-watch text moved.

1. **The proxied hub sends no CSRF header.** The Decision bullet no longer says the hub connects with
   the `X-CSRF` header: it connects with no token and no extra header
   (`NotificationHubService.cs:518-521`, `:540-543`), and the proxy lets the upgrade through because a
   GET upgrade is a safe method and an HTTP/2 extended `CONNECT` is exempt
   (`SameOriginApiProxyEndpoint.cs:251`), both held to the host's own `Origin` (`:175-188`).
2. **WebSocket-only hub transport.** Both modes skip negotiation and use WebSockets only, with no
   Server-Sent Events or long-polling fallback (`NotificationHubService.cs:537-538`). Off the browser,
   the direct connection's socket factory sets the stored bearer on the upgrade
   (`NotificationHubService.cs:547-550`, `:590-594`); the Context paragraph now says so.
3. **`Unavailable` covers every non-refusal status.** The Decision bullet now names 408, a misrouted
   404 and 409 `Auth.RefreshSuperseded` inside `RefreshSessions:ReuseGraceSeconds` alongside 5xx and
   429 (`CookieSessionRefresher.cs:113-125`).
4. **Implementing commits.** 4cfb4a35, b542dde1 and fba02c29 are on the feature branch only; the work
   reached `main` as the squash commit e9c28d15 (#469), contained in tag `v1.218.0`. The Rationale
   citation now names it.
5. Anchors re-verified against current source: `NotificationHubService.cs:528` -> `:545`;
   `NotificationHubService.cs:97` -> `:100-102` (Decision and Trade-offs); `:522-526` -> `:540-543`;
   `CookieSessionRefresher.cs:119-121` -> `:122-125`. The other live anchors still hold.

## Revision (2026-10-21)
Re-verified against current source. The gates, their order, the refresh outcomes, the claims-only
browser token, the WebAssembly switch and the release provenance are unchanged. MMCA.Common v1.237.0
(#541, commit 87758096) added a seventh setting and moved most anchors in the endpoint and settings
files; the session cookie lifetime is no longer a fixed 7 days.

1. **`MaxRequestBodySizeByPath`.** A new setting maps gateway-relative paths to request body limits
   in bytes (case-insensitive, whole-segment prefix, longest key wins, replacing Kestrel's
   30,000,000-byte default;
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxySettings.cs:55-76`).
   The endpoint applies it after the gates and before the session step
   (`SameOriginApiProxyEndpoint.cs:86-87`, `:344-367`). The Settings bullet, the pipeline list (new
   step 4), the SameSite bullet (MMCA.ADC raises `SessionAssets/file`,
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json:71-73`) and the Trade-offs now say so.
2. **Validator.** Besides the prefix, gateway and `SameSite` checks
   (`SameOriginApiProxySettingsValidator.cs:28-45`), it refuses a malformed `RefreshPath`,
   `RevokePath` or additional token-issuing path (`:47-51`) and an invalid
   `MaxRequestBodySizeByPath` key or non-positive limit (`:53-66`).
3. **Status-code pages disabled.** The endpoint turns the host's status-code pages off for the
   request before the gates, so a proxied empty-bodied 401 or 404 is not re-executed as an HTML page
   (`SameOriginApiProxyEndpoint.cs:72-77`); the pipeline lead now says so.
4. **Local refresh answer.** The refresh-path answer carries the claims-only `accessToken`, an empty
   `refreshToken` and `accessTokenExpiry` (`SameOriginApiProxyEndpoint.cs:404-411`); the Decision
   bullet names those fields instead of calling it the same shape as a forwarded sign-in response.
5. **Cookie lifetime.** `SessionCookieSettings.Lifetime` defaults to `Jwt:RefreshTokenExpirationDays`
   when bound and otherwise 7 days
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieSettings.cs:31-38`,
   `SessionCookieJar.cs:35-47`); the Context paragraph no longer says 7-day.
6. **Gates.** `SameOriginApiProxyBodySizeTests` (`SameOriginApiProxyBodySizeTests.cs:40`) and
   `SessionHandoffServicesTests` (`SessionHandoffServicesTests.cs:14`) join the listed gate classes.
7. Anchors re-verified against current source: `AuthDelegatingHandler.cs:14` -> `:15`;
   `CookieSessionRefresher.cs:67-71`, `:87` -> `:68-73`, `:88`; `:122-125` -> `:123-126`;
   `:113-121` -> `:114-122`; `SameOriginApiProxySettings.cs:21`, `:24`, `:31`, `:38`, `:46`, `:52`,
   `:59`, `:66`, `:74`, `:68-74` -> `:22`, `:25`, `:32`, `:39`, `:47`, `:53`, `:83`, `:90`, `:98`,
   `:92-98`; `SameOriginApiProxySettingsValidator.cs:26-43`, `:40-43` -> `:28-45`, `:42-45`;
   `SameOriginApiProxyEndpoint.cs:71`, `:232-259` -> `:79`, `:241-272`; `:115-207` -> `:128-220`;
   `:146-160` and `:139-160` -> `:152-173`; `:234-239` -> `:247-252`; `:241-248` -> `:254-261`;
   `:241-242` -> `:254-255`; `:110-113`, `:250-256` -> `:123-126`, `:263-269`; `:169-172`, `:251` ->
   `:175-185`, `:264`; `:175-188` -> `:193-201`; `:122-124` -> `:135-137`; `:85-96` -> `:96-109`;
   `:339-349` -> `:377-387`; `:339-342` -> `:377-380`; `:98-104`, `:213-217`, `:313-329` ->
   `:111-117`, `:226-230`, `:326-342`; `:76-81`, `:291-301`, `:351-374` -> `:89-94`, `:300-324`,
   `:389-412`; `:268-285` -> `:281-298`; `DependencyInjection.cs:136`, `:153-154`, `:117-121` ->
   `:144`, `:161-162`, `:125-129`; `appsettings.json:60-65` -> `:60-74`; `UPGRADING.md:243-274`,
   `:261-263`, `:264-267`, `:268-269` -> `:659-690`, `:677-679`, `:679-683`, `:684-685` (the Status
   paragraph's `UPGRADING.md:274` is now `:690`). The other live anchors still hold.

## Revision (2026-10-26)
Re-verified against current source. The gates, their order, the refresh outcomes, the claims-only
browser token, the hub transport, the rate-limiter exemptions and the proxy settings are unchanged.
MMCA.Common #587 (commit 51c321fe) rewrote the comment above the `OPTIONS` answer, shifting the endpoint
anchors after it by two; #588 (commit e450a762) changed the session cookie's `Secure` flag; #590
(commit 622633f3) moved the rate-limiter anchors; #612 (commit 1c481e69) moved the hub anchors; and the
release notes added since, through v1.261.0 (#613), moved the `UPGRADING.md` anchors.

1. **`OPTIONS` and the gateway's CORS policy.** `OPTIONS` is still answered locally with 204 and
   never forwarded, so no preflight reaches the gateway (`SameOriginApiProxyEndpoint.cs:254-263`). A
   request that clears the remaining steps and is forwarded keeps the browser's `Origin`, because the
   transformer starts from YARP's default header copy and never removes `Origin`
   (`SameOriginProxyTransformer.cs:53`); it replaces or nulls `Authorization`, removes `X-CSRF` and
   strips the session cookies (`:60-62`). So the gateway's CORS middleware still sees those requests.
   Decision step 2 and the ADR-082 entry in Related no longer say the gateway's CORS policy is never
   consulted.
2. **Adoption pointer.** The `UPGRADING.md` opt-in steps sit at `:887-918`. Step 3 there
   (`:898-901`) lists the settings a host may configure without `MaxRequestBodySizeByPath`; the
   Settings bullet above remains the reference for that seventh setting.
3. **Session cookie `Secure` flag.** The cookie is `Secure` outside Development and, in Development,
   on any HTTPS request, so only a plain `http://localhost` run goes without it
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieJar.cs:68`,
   `ISessionCookieStore.cs:9`); the Context paragraph now says so.
4. Anchors re-verified against current source: `SameOriginApiProxyEndpoint.cs:241-272` ->
   `:241-274`; `:254-261` -> `:254-263`; `:263-269`, `:264` -> `:265-271`, `:266`; `:344-367` ->
   `:346-369`; `:377-387`, `:377-380` -> `:379-389`, `:379-382`; `:326-342` -> `:328-344`;
   `:300-324` -> `:302-326`; `:389-412` -> `:391-414`; `:281-298` -> `:283-300`;
   `ISessionCookieStore.cs:14`, `:20`, `:24` -> `:15`, `:21`, `:25`;
   `NotificationHubService.cs:545` -> `:546`; `:547-550`, `:590-594` -> `:548-551`, `:591-595`;
   `:100-102` -> `:100-101` (endpoint selection) and `:103` (the `/hubs/notifications` URL);
   `:518-521`, `:540-543`, `:537-538` -> `:519-522`, `:541-544`, `:538-539`;
   `UiRateLimitingExtensions.cs:56` -> `:78`; `:51-54` -> `:73-76`, `:107`; `:65-70` ->
   `:104-116` (carve-out `:112-115`); `UPGRADING.md:274` -> `:918`; `:659-690` -> `:887-918`;
   `:677-679`, `:679-683`, `:684-685` -> `:906-907`, `:907-911`, `:912-913`. Anchors inside the
   dated revisions above stay as written. The other live anchors still hold.

## Revision (2026-10-28)
Re-verified against current source. The gates, their order, the refresh outcomes, the session cookie
flags and lifetime, the proxy settings and the `UPGRADING.md` anchors are unchanged. MMCA.Common #615
(commit 0d40fff3, first tagged v1.262.0) rewrote the comment above the session cookie options, which
moved the `Secure` anchor by one line.

1. **`Secure` flag scope.** The cookie drops `Secure` for any plain-http request in Development,
   whatever the host name (`Secure = !environment.IsDevelopment() || context.Request.IsHttps`,
   `MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieJar.cs:69`); the
   2026-10-26 item 3 wording "only a plain `http://localhost` run" names the common case, not the rule.
   The Context paragraph already states the rule.
2. Anchors re-verified against current source: `SessionCookieJar.cs:68` -> `:69` (Context);
   `SessionCookieJar.cs:35-47` still holds. Anchors inside the dated revisions above stay as written
   (`RefreshSessionSettings.cs:98` is now `:99`). The other live anchors still hold.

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
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxySettings.cs:27-33`);
   the Settings bullet names it.
2. **Only a 200 or 201 opens a session.** On a token-issuing path the transformer moves the pair into
   the cookies only for a 200 or a 201; any other success, such as a 202 for a registration that
   awaits confirmation, is copied through with no cookie and `no-store`
   (`SameOriginProxyTransformer.cs:133-148`, `:154-155`). The transformer bullet now says so, and
   `SameOriginApiProxyRegistrationTests` (`SameOriginApiProxyRegistrationTests.cs:15`) joins the
   gate classes.
3. **Two new settings, nine in all.** `RevokeCurrentPath` (`auth/revoke/current`,
   `SameOriginApiProxySettings.cs:99`) is treated exactly like `RevokePath`
   (`SameOriginApiProxyEndpoint.cs:330-335`), and `ViewAsEndPath` (`auth/view-as/end`,
   `SameOriginApiProxySettings.cs:108`) ends a view-as session; the validator checks both
   (`SameOriginApiProxySettingsValidator.cs:47-51`). The `UPGRADING.md` opt-in step 3 (`:1676-1679`)
   still lists neither, nor `MaxRequestBodySizeByPath`; the Settings bullet remains the reference.
4. **View-as overlay.** A live `mmca_view_as` cookie
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/ViewAsOverlayCookie.cs:31`)
   supplies the forwarded bearer except on a sign-in or sign-out, and the session step is skipped
   when it does (`SameOriginApiProxyEndpoint.cs:99-100`, `:397-419`); a view-as bearer is never
   refreshed or replayed (`:236-237`). A POST whose last segment is `view-as` is a grant; on a 2xx
   whose `accessToken` is a JWT carrying both `act_sub` and `vag` the token moves into the overlay
   cookie with the session cookies untouched, and any other grant response passes through unchanged,
   token included (`SameOriginApiProxyEndpoint.cs:337-346`, `SameOriginProxyTransformer.cs:31`,
   `:118-121`, `:169-213`, `:267-286`); a present overlay is deleted on a view-as end, a sign-out, a
   sign-in answered 200 or 201, an overlay no longer readable as live, or an upstream 401 to its
   bearer, but not on a 401 captured for replay (`SameOriginProxyTransformer.cs:34`, `:93-101`,
   `:162-167`, `SameOriginApiProxyEndpoint.cs:410`, `:417`, `:421`); the overlay cookie is stripped
   from the upstream `Cookie` header with the session pair (`:58-59`, `:306`); and the local refresh answer under a
   live overlay returns the overlay's claims and expiry and rotates nothing
   (`SameOriginApiProxyEndpoint.cs:443-458`). The pipeline gains the overlay step, and
   `SameOriginApiProxyViewAsTests` (`SameOriginApiProxyViewAsTests.cs:15`) joins the gate classes.
5. **No file-extension exemption from the UI rate limiter.** MMCA.Common #793 (commit 17b34b20,
   v1.313.0) replaced the rule that exempted any extension path outside the proxy prefix with one
   that exempts only a request routed to a real static asset
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs:89-92`,
   `:122-128`); the Trade-offs bullet now says so, and drops the proxy-prefix carve-out it no
   longer needs.
6. **The pipeline lists the local refresh.** A POST to the refresh path is answered after the
   body-size cap and before the overlay step (`SameOriginApiProxyEndpoint.cs:92-97`), now step 5 of
   the pipeline; the steps after it are renumbered.
7. Anchors re-verified against current source: `SameOriginApiProxySettings.cs:32`, `:39`, `:47`,
   `:53`, `:55-76`, `:83`, `:90`, `:98`, `:92-98` -> `:33`, `:40`, `:48`, `:54`, `:56-77`, `:84`,
   `:91`, `:116`, `:110-116`; `SameOriginApiProxyEndpoint.cs:72-77`, `:79`, `:241-274` -> `:75-80`,
   `:82`, `:248-281`; `:128-220`, `:152-173`, `:247-252` -> `:130-222`, `:154-175`, `:254-259`;
   `:254-263`, `:254-255` -> `:261-270`, `:261-264`; `:123-126`, `:265-271`, `:266` -> `:125-128`,
   `:272-278`, `:273`; `:175-185` -> `:177-187`; `:193-201` -> `:195-203`; `:135-137` ->
   `:137-139`; `:86-87`, `:346-369`, `:60-66` -> `:89-90`, `:367-390`, `:63-69`; `:96-109` ->
   `:100-111`; `:40-48`, `:379-389`, `:379-382` -> `:43-51`, `:424-434`; `:111-117`, `:226-230`,
   `:328-344` -> `:116-119`, `:228-237`, `:349-365`; `:89-94`, `:302-326`, `:391-414` -> `:92-97`,
   `:320-323`, `:436-476`; `:51`, `:283-300` -> `:54`, `:290-307`; `SameOriginProxyTransformer.cs:53`,
   `:60-62`, `:156-172`, `:91`, `:134-143`, `:84-87` -> `:70`, `:77-79`, `:297-315`, `:154-155`,
   `:237-260`, `:106-111`; `CookieSessionRefresher.cs:32`, `:68-73`, `:88`, `:123-126`, `:114-122`
   -> `:31`, `:68-72`, `:87`, `:122-125`, `:113-121`; `NotificationHubService.cs:546`, `:548-551`,
   `:591-595` -> `:585`, `:587-590`, `:631-635`; `:100-101`, `:519-522`, `:541-544`, `:538-539`,
   `:103` -> `:106-107`, `:112-116`, `:580-583`, `:577-578`, `:109`;
   `UiRateLimitingExtensions.cs:78`, `:73-76`, `:107`, `:104-116`, `:112-115` -> `:80`, `:75-78`,
   `:104`, `:102-104` and `:122-128` (chained limiters `:254`); `appsettings.json:60-74`, `:70`,
   `:71-73` -> `:77-91`, `:87`, `:88-90`; `UPGRADING.md:918`, `:887-918`, `:906-907`, `:907-911`,
   `:912-913` -> `:1696`, `:1665-1696`, `:1683-1685`, `:1685-1689`, `:1690-1691`;
   `ClientConfigEndpointExtensions.cs:99` -> `:137-146`; `DependencyInjection.cs:144`, `:161-162`,
   `:125-129` -> `:162`, `:175-181`, `:143-147`; `ApiFileDownloadButton.razor.cs:98` -> `:127`;
   `AuthDelegatingHandler.cs:15` -> `:36`; `SameOriginApiProxyAuthFlowTests.cs:20` -> `:19`. Anchors
   inside the dated revisions above stay as written. The other live anchors still hold.

## Revision (2026-12-03)
MMCA.Common v1.331.0. No decision changed. The "browser holds an unsigned claims copy" bullet no longer
describes a setting or a browser seed endpoint, because neither exists: `/auth/session/token` always
answers a `SessionClaimsToken` (`SessionCookieEndpoints.cs:105-107`), the server is the only writer of
the cookies (`SessionCookieEndpoints.cs:16-18`, `ISessionCookieStore.cs:17`, `:23`), and the writes
come from the `TokenIssuing` rewrite (`SameOriginProxyTransformer.cs:258-260`) and the cookie handoff
(`SessionHandoffEndpoints.cs:73`). The proxy's own cookie setting is the `SameSite` override
(`SameOriginApiProxyServiceExtensions.cs:70`).

## Revision (2026-12-06)
Re-verified against current source (MMCA.Common v1.338.0). No decision changed: the gates, their
order, the refresh outcomes, the claims-only browser token, the hub transport, the rate limiter's
exempt prefixes, the session cookie flags and lifetime, and the SameSite rules hold as written. Two
existing behaviors the ADR did not mention are now recorded, and most anchors moved.

1. **Authenticated downloads go through the API client.** An `ApiFileDownloadButton` with
   `RequiresAuthentication` renders no link and fetches through its `"APIClient"`
   (`ApiFileDownloadButton.razor.cs:88`, `:146`, `:223`), so on an opted-in WebAssembly client it
   reaches the proxy like any other API call (`DependencyInjection.cs:171`, `:184-190`). The
   Downloads bullet now says so.
2. **The overlay is also deleted outside the proxy.** The web host deletes a present view-as overlay
   on `DELETE /auth/session-cookie` (`SessionCookieEndpoints.cs:62-65`) and on the circuit's cookie
   handoff (`SessionHandoffEndpoints.cs:79-82`), as `ViewAsOverlayCookie.cs:19-22` states; the
   transformer bullet now names both.
3. Anchors re-verified against current source: `SameOriginApiProxyServiceExtensions.cs:76`, `:77`,
   `:83-84` -> `:72`, `:73`, `:79-80`; `SameOriginApiProxyEndpoint.cs:29`, `:75-80`, `:82`,
   `:248-281` -> `:30`, `:77-82`, `:84`, `:254-283`; `:130-222`, `:154-175`, `:254-259` ->
   `:132-224`, `:156-177`, `:256-261`; `:261-270`, `:261-264` -> `:263-272`, `:263-266`;
   `:125-128`, `:272-278`, `:273` -> `:124-130`, `:275-280`, `:275`; `:177-187` -> `:179-189`;
   `:195-203` -> `:197-205`; `:137-139` -> `:139-141`; `:89-90`, `:367-390`, `:63-69` -> `:91-92`,
   `:369-392`, `:65-71`; `:92-97` -> `:94-99`; `:99`, `:397-419`, `:410`, `:417` -> `:101`,
   `:399-422`, `:413`, `:420`; `:100-111` -> `:102-113`; `:43-51`, `:424-434` -> `:45-53`,
   `:427-437`; `:116-119`, `:228-237`, `:349-365`, `:364`, `:421` -> `:118-121`, `:230-239`,
   `:351-367`, `:366`, `:424-425`; `:330-335`, `:337-346`, `:320-323` -> `:332-337`, `:344-348`,
   `:322-325`; `:436-476`, `:443-458` -> `:439-479`, `:446-461`; `:54`, `:290-307` -> `:55-56`,
   `:292-309`; `SameOriginProxyTransformer.cs:70`, `:77-79`, `:58-59`, `:297-315` -> `:72`,
   `:79-81`, `:60-61`, `:295-317`; `:154-155`, `:237-260`, `:133-148`, `:106-111` -> `:156-157`,
   `:223-262`, `:135-150`, `:108-113`; `:118-121`, `:169-213`, `:267-286`, `:124`, `:188`,
   `:205-207` -> `:120-124`, `:171-215`, `:264-288`, `:126`, `:190`, `:207-209`; `:162-167`,
   `:93-97`, `:101` -> `:164-169`, `:95-99`, `:103`; `NotificationHubService.cs:585`, `:587-590`,
   `:631-635`, `:580-583`, `:577-578` -> `:600`, `:602-605`, `:632` and `:646-650`, `:595-598`,
   `:592-593`; `UiRateLimitingExtensions.cs:80`, `:75-78`, `:104`, `:89-92`, `:102-104`,
   `:122-128`, `:254` -> `:58`, `:53-56`, `:80-82`, `:68-70` and `:97-98`, `:100-106`, `:129` and
   `:177`, `:233-237`; `SessionCookieJar.cs:69`, `:35-47` -> `:113-114`, `:80-92`;
   `SessionCookieSettings.cs:31-38` -> `:21-28`; `ISessionCookieStore.cs:15`, `:21`, `:25` -> `:17`,
   `:23`, `:27`; `CookieSessionRefresher.cs:31`, `:68-72`, `:87`, `:122-125`, `:113-121` -> `:35`,
   `:75-79`, `:95`, `:131-134`, `:122-130`; `ApiFileDownloadButton.razor.cs:127` -> `:136`;
   `ClientConfigEndpointExtensions.cs:137-146` -> `:151-160`; `ApiSettings.cs:33`, `:25-31` ->
   `:39`, `:35-36`; `DependencyInjection.cs:162`, `:175-181`, `:143-147` -> `:171`, `:184-190`,
   `:152-156`; `UPGRADING.md:1696`, `:1665-1696`, `:1683-1685`, `:1685-1689`, `:1690-1691` ->
   `:2064`, `:2033-2064`, `:2051-2053`, `:2054-2057`, `:2058-2059`; `ViewAsOverlayCookie.cs:31` ->
   `:40`; `AuthDelegatingHandler.cs:36` -> `:37`; `SameOriginApiProxyOptInTests.cs:21` -> `:22`;
   `SameOriginApiProxyViewAsTests.cs:15` -> `:17`. The `SameSite` override anchor
   (`SameOriginApiProxyServiceExtensions.cs:70`) and `SameOriginProxyTransformer.cs:258-260` still
   hold. Anchors inside the dated revisions above stay as written.

## Revision (2026-12-08)
Re-verified against current source (MMCA.Common v1.341.0). No decision changed: the gates, their
order, the refresh outcomes, the claims-only browser token, the WebAssembly switch, the hub transport
and the SameSite rules hold as written. Three existing behaviors the ADR did not record are now
recorded, and the anchors in `SessionCookieEndpoints.cs`, the UI `DependencyInjection.cs` and
`UPGRADING.md` moved (MMCA.Common #868, commit ca6f5993, first released in v1.339.0).

1. **The composed host runs the proxy.** `AddMmcaBlazorWebHost` calls `AddCommonSameOriginApiProxy`
   unconditionally (`BlazorWebHostExtensions.cs:141-142`) and `UseMmcaBlazorWebPipeline` calls
   `MapCommonSameOriginApiProxy` unconditionally (`:213`), so every host on the composed helper runs
   the proxy (MMCA.ADC, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:27`, and MMCA.Store,
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:30`, `:86`, which also sets `Lax`).
   "A host that does not call `AddCommonSameOriginApiProxy` is unchanged" (`UPGRADING.md:2143`)
   still holds, but only a host that wires the primitives itself can stay out. The first Decision
   bullet, the SameSite bullet and the Adoption consequence now say so.
2. **Sign-out ends the refresh session first.** `DELETE /auth/session-cookie` calls
   `ICookieSessionEnder.EndAsync` before it clears the cookies (`SessionCookieEndpoints.cs:57-60`),
   best effort and only when `AddServerAuthSessionCookie` registered the ender
   (`MMCA.Common.API/DependencyInjection.cs:200`); the transformer bullet now says so.
3. **Cross-site refusals bypass status-code pages.** Both session-cookie endpoints answer a
   cross-site request 403 through a `Forbidden` helper that switches the host's status-code pages
   off for it, mirroring the proxy (`SessionCookieEndpoints.cs:52-55`, `:86-89`, `:122-130`); the
   claims-copy bullet now says so, and names the overlay branch that answers `/auth/session/token`
   first under a live view-as overlay (`:94-97`).
4. **Stale adoption step.** `UPGRADING.md` step 4 (`:2128`) still names a `POST /auth/session-cookie`
   that is not mapped (the endpoints are `DELETE /auth/session-cookie`, `SessionCookieEndpoints.cs:50`,
   and `POST /auth/session/token`, `:79`); the Adoption consequence flags it. Step 3 (`:2123-2126`)
   still omits `RevokeCurrentPath`, `ViewAsEndPath` and `MaxRequestBodySizeByPath`; the Settings
   bullet remains the reference.
5. Anchors re-verified against current source: `SessionCookieEndpoints.cs:62-65`, `:105-107`,
   `:16-18` -> `:63-66`, `:106-108`, `:17-19`; `DependencyInjection.cs:171`, `:184-190`, `:152-156`
   -> `:182`, `:195-201`, `:163-167`; `UPGRADING.md:2054-2057`, `:2058-2059`, `:2051-2053`,
   `:2033-2064` -> `:2133-2136`, `:2137-2138`, `:2131-2132`, `:2112-2143` (the Status paragraph's
   `UPGRADING.md:2064` is now `:2143`). `ClientConfigEndpointExtensions.cs:151-160`,
   `MmcaClientConfigBootstrap.cs:98`, `ApiSettings.cs:39`, `SameOriginProxyRequestHandler.cs:11`,
   `:18-20`, `SameOriginApiProxyEndpoint.cs:94-99` and `SameOriginProxyTransformer.cs:258-260` still
   hold. Anchors inside the dated revisions above stay as written.

## Revision (2026-12-18)
Re-verified against current source (MMCA.Common v1.346.0). No decision changed: the gates, their
order, the proxy's refresh outcomes, the claims-only browser token, the WebAssembly switch, the hub
transport, the rate limiter and the SameSite rules hold as written. The Blazor Server circuit's token
handoff changed behavior in v1.343.0 (MMCA.Common #885, commit cb414525), the composed pipeline gained
response compression in v1.346.0 (#901, commit fc8d7150), and a few anchors moved.

1. **The circuit can force a refresh.** `POST /auth/session/handoff?refresh=1` calls
   `ICookieSessionRefresher.RefreshAsync` instead of validate-or-refresh
   (`SessionHandoffEndpoints.cs:47-53`, `:103-104`). The circuit sends it when it renews a token an
   API refused (`ServerTokenStorageService.cs:177`, `:266-267`, `HandoffSessionServices.cs:24-32`,
   `mmca-auth-cookie.js:76`), so a locked or revoked account's session ends instead of being handed
   its own unexpired token back. The circuit bullet now says so, and
   `SameOriginApiProxyAuthFlowTests.cs:184` covers it.
2. **The handoff tells "over" from "unavailable".** The endpoint answers 503
   `session_refresh_unavailable` with `Retry-After` (5 seconds by default) for an `Unavailable` refresh
   and 401 `no_session` only for a session that is over (`SessionHandoffEndpoints.cs:101`,
   `:111-126`); the circuit bullet now says so. `SameOriginApiProxyAuthFlowTests` covers the 503 with
   `Retry-After` (`SameOriginApiProxyAuthFlowTests.cs:213`) and the 401 for a refused forced refresh
   (`:202`).
3. **Response compression ahead of the proxy.** `UseMmcaBlazorWebPipeline` runs
   `UseResponseCompression` outside Development, before the proxy endpoint
   (`BlazorWebHostExtensions.cs:197-200`, `:228`). It leaves a response that already carries a
   `Content-Encoding` unchanged; a new Trade-offs bullet records both.
4. Anchors re-verified against current source: `BlazorWebHostExtensions.cs:213` -> `:228`;
   `SessionHandoffEndpoints.cs:73`, `:79-82` -> `:80`, `:86-89`; `MMCA.Common.API/DependencyInjection.cs:200`
   -> `:201`; `UPGRADING.md:2064` (Status), `:2133-2136`, `:2137-2138`, `:2131-2132`, `:2112-2143`,
   `:2128` -> `:2323`, `:2313-2316`, `:2317-2318`, `:2311-2312`, `:2292-2323`, `:2308`. Anchors inside
   the dated revisions above stay as written.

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
