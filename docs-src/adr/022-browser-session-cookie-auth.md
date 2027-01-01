# ADR-022: Browser Session-Cookie Authentication for Blazor SSR

## Status
Accepted. Extended by [ADR-131](131-same-origin-api-proxy.md) (the same-origin API proxy). Revised
2026-10-06: both apps run the same-origin API proxy, so the server writes the session cookies, the
browser receives only a claims-only token, and SameSite is a configured value (Lax in both apps).
Revised 2026-10-07: anchors refreshed after the v1.233.0 release. Revised 2026-10-21: anchors
refreshed after the v1.247.0 release. Revised 2026-10-26: the `X-CSRF` gate is documented with
its one exemption (an HTTP/2 WebSocket extended `CONNECT`, held to the same-origin check instead),
and anchors refreshed after the v1.255.0 consumer adoption. Revised 2026-10-28: anchors refreshed
after the v1.265.1 consumer adoption. Revised 2026-11-23: `auth/passkeys/signin` is documented as the
fifth token-issuing path, the view-as overlay answer on both token endpoints (ADR-137) and the
`/auth/session/handoff` endpoint are named, the proxy registration is credited to
`AddMmcaBlazorWebHost`, and anchors refreshed. Revised 2026-12-03 (MMCA.Common v1.331.0):
`DELETE /auth/session-cookie` ends the refresh session behind the cookie before deleting it, through
the identity endpoint's anonymous `POST auth/session/end`, and expires a present view-as overlay; the
cookie bullets now state that the server is the only writer, with no browser seed endpoint; see
Revision (2026-12-03). Revised 2026-12-06: anchors refreshed against MMCA.Common v1.338.0.
Revised 2026-12-08: anchors refreshed after the `SessionCookieEndpoints.cs` status-page fix (the
`Forbidden` helper) moved them.
Revised 2026-12-18: a tampered or planted access cookie is documented as reading as no cookie
(DataProtection), so its content yields no prerender claims and a page navigation re-issues it from the
refresh cookie; the token handoff's forced refresh (`?refresh=1`) is documented; and anchors refreshed;
see Revision (2026-12-18).
Revised 2026-12-22 (MMCA.Common v1.350.0): `/auth/session/token` answers 503 with
`Retry-After` when the identity endpoint could not decide the refresh, and 401 only when there is no
session; see Revision (2026-12-22).
Revised 2027-01-01: a missing or unreadable access cookie is not re-issued from the refresh cookie, which
corrects the 2026-12-18 sentence above (one that unprotects is exchanged when it has expired or the
refresh is forced); the server-side refresher is named as the place the cookies are rotated; and a
live view-as overlay is named as the SSR principal;
see Revision (2027-01-01).

## Context
The apps are Blazor Web Apps: a server-rendered (SSR) prerender pass runs on the first request, then
an interactive phase (Blazor Server or WebAssembly) takes over. Authentication against the API is
JWT-based (ADR-004): login returns an access token plus a refresh token, and the gateway expects the
access token as a bearer header on API calls. (In both apps the WebAssembly client and the
notification hub now call the same-origin proxy
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyServiceExtensions.cs`),
which attaches that bearer from the HttpOnly cookie (`SameOriginApiProxyEndpoint.cs`, `SameOriginProxyTransformer.cs`); see ADR-131.) That leaves a gap on **fresh GET requests**
the browser issues directly: a deep link, an F5 refresh, or "open in new tab" of an `[Authorize]`
page. At SSR-prerender time there is no interactive client yet and no `Authorization` header, so
`[Authorize]` would fail and bounce the user to `/login` even though they are logged in. Storing the
JWT in `localStorage` does not help: SSR runs on the server and cannot read it, and exposing the
refresh token to JavaScript is an XSS-exfiltration risk.

## Decision
Carry the session in **HttpOnly cookies** and add an authentication scheme that reads them during SSR
prerender. The mechanism ships in `MMCA.Common.API` (`SessionCookies/`) with a `MMCA.Common.UI`
companion, and both apps' Web UI hosts wire it.

- **Two HttpOnly cookies, written only by the server.** `mmca_auth_access` (the JWT, stored
  DataProtection-protected) and `mmca_auth_refresh` (the refresh token)
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieEndpoints.cs`). No endpoint takes a token from the browser: the server is the only writer, through
  `ISessionCookieStore` (`.../SessionCookies/ISessionCookieStore.cs`, which appends with
  `SessionCookieJar`) and the server-side refresher (`CookieSessionRefresher.cs`), as the
  endpoint class states (`SessionCookieEndpoints.cs`). Both apps run the same-origin proxy:
  `AddMmcaBlazorWebHost` registers it for every Blazor Web host
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`, called at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs` and `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`), and `UseMmcaBlazorWebPipeline`
  (`BlazorWebHostExtensions.cs`) maps it through `MapCommonSameOriginApiProxy`, called at
  ADC `Program.cs` and Store `Program.cs`. A new session's cookies are written on two paths: by
  the proxy transformer on a successful response from a token-issuing path, `auth/login`,
  `auth/register`, `auth/oauth/exchange`, `auth/sign-in-link/redeem` and `auth/passkeys/signin` plus
  any a host adds (`SameOriginApiProxySettings.cs`; matched at
  `SameOriginApiProxyEndpoint.cs`), which moves the tokens into the cookies and hands the
  browser a claims-only token with an empty refresh token instead
  (`SameOriginProxyTransformer.cs`); and by `POST /auth/session-cookie/handoff`
  for the Server circuit (`SessionHandoffEndpoints.cs`). After that, `CookieSessionRefresher` rewrites
  both cookies each time it rotates the session, whether the page-navigation middleware, the proxy,
  `POST /auth/session/token` or `POST /auth/session/handoff` asked for it. `DELETE /auth/session-cookie`
  ends the session and clears them at logout (`SessionCookieEndpoints.cs`; see the next bullet),
  and a proxied sign-out clears them whatever the upstream answered (`SameOriginProxyTransformer.cs`).
- **Sign-out ends the server session, not only the cookies.** `DELETE /auth/session-cookie` refuses a
  cross-site request with 403 first (`SessionCookieEndpoints.cs`), then, on a host that called
  `AddServerAuthSessionCookie`, asks `ICookieSessionEnder` to end the refresh session behind the
  request's refresh cookie (registered at
  `MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`), then always deletes
  the session cookies and any view-as overlay cookie (ADR-137) and answers 204. The ender
  posts the refresh token server-to-server, as `EndSessionRequest(RefreshToken)`, to the identity
  endpoint's `POST auth/session/end` through the same named client the cookie refresher uses, waits at
  most 5 seconds on its own timeout rather than the request's, and logs a refusal or a failure at
  Warning without stopping the sign-out
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/CookieSessionEnder.cs`). `AuthControllerBase.EndSessionAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs`) is
  anonymous, `[NonIdempotent]`, not throttled (for the same reason as `auth/refresh`: every
  Server-circuit sign-out reaches it from the UI host's one address, and a refresh token is
  high-entropy) and always answers 204, so the answer reveals nothing about the token. It calls
  `IAuthSessionIssuer.SignOutByRefreshTokenAsync`, which revokes only the one live session whose token
  hash matches and treats an empty, unknown, expired or already-revoked token as a no-op, never falling
  back to the user's other sessions
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/IAuthSessionIssuer.cs`, `.../Auth/Sessions/AuthSessionIssuer.cs`). This is what makes a Server-circuit sign-out
  during a view-as session revoke the staff user's own session: the circuit holds only the view-as
  token, which the UI's `LogoutAsync` spends on the exempt `auth/view-as/end` rather than on
  `auth/revoke/current` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/AuthUIService.cs`),
  so the refresh cookie is the only remaining handle on the staff session. The Server-circuit cookie
  handoff also expires a present overlay, so a new session never opens on the viewed account
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SessionHandoffEndpoints.cs`).
- **SameSite is a setting.** `SessionCookieSettings.SameSite` defaults to `Lax`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieSettings.cs`). The
  proxy replaces it with `SameOriginApiProxy:SessionCookieSameSite` (default `Strict`, `SameOriginApiProxySettings.cs`, applied at `SameOriginApiProxyServiceExtensions.cs`), and both
  apps configure `Lax` so a signed-in user arriving from a mailed deep link keeps the session on the
  first server render (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/appsettings.json`).
- **An SSR-time scheme reads the access cookie.** `SessionCookieAuthenticationHandler` (scheme
  `"SessionCookie"`) reads the session's access token during prerender, parses its claims
  (`SessionCookieAuthenticationHandler.cs`), checks expiry, and populates
  `HttpContext.User`, so `[Authorize]` passes on fresh GETs. `CookieTokenReader.ReadAccessToken` picks
  the token: a live view-as overlay (ADR-137) first, so the page renders as the viewed account, then a
  token refreshed during this request, then `mmca_auth_access`. The handler **does not validate the JWT
  signature** (the UI host holds no signing keys); integrity comes from the cookie instead. The server
  writes the access token protected with ASP.NET Core DataProtection (`SessionCookieJar.cs`), and the
  handler reads it through `CookieTokenReader` (`SessionCookieAuthenticationHandler.cs`, `CookieTokenReader.cs`), which unprotects it: a value that was planted, tampered with or protected
  under a key this host does not hold reads as no access cookie (`SessionCookieJar.cs`). On a page
  navigation (a `GET` accepting `text/html`, `CookieSessionRefreshMiddleware.cs`) the host runs
  `UseCookieSessionRefresh` before `UseAuthentication` (`BlazorWebHostExtensions.cs`), so an
  expired access cookie that still unprotects is re-issued from the refresh cookie when that one is
  still valid (`CookieSessionRefresher.cs`), and the handler reads the fresh token in
  the same pass (`CookieTokenReader.cs`). A missing or unreadable access cookie is not re-issued, even
  beside a valid refresh cookie: the refresher sends an empty access token, and the identity endpoint
  requires the expired one (`RefreshTokenRequestValidator`, then `GetPrincipalFromExpiredToken` in
  `AuthenticationServiceBase.RefreshTokenAsync`) and refuses. Without a live view-as overlay (which is
  answered first and leaves the session cookies alone), the pass then renders signed out, `POST
  /auth/session/token` answers 401, and a proxied data call clears both cookies and answers 401
  (`SameOriginApiProxyEndpoint.cs`). The one case where such a request still gets a new pair is the
  refresher's 10-second rotation cache: a request from the same IP and user agent, carrying a refresh
  token that was just rotated, receives the new pair whatever its access cookie holds. The API still
  fully validates the JWT on every API call (ADR-004), so the handler is not the security boundary.
  Under the proxy the same cookie also authenticates data calls (`SessionCookieSettings.cs`), but only
  by being forwarded as the bearer to the gateway, where the API validates it.
- **The refresh token never leaves the server.** `POST /auth/session/token`
  (`SessionCookieEndpoints.cs`) is a same-origin "validate-or-refresh" endpoint the browser calls to
  hydrate its **in-memory** claims; `CookieSessionRefresher` reads the HttpOnly refresh cookie
  server-side, refreshes if needed, and the endpoint answers 401 `no_session` when there is no
  valid session, 503 `session_refresh_unavailable` with `Retry-After` when the identity
  endpoint could not decide the refresh, or a token plus expiry otherwise. That token is always
  `SessionClaimsToken`, an unsigned copy of the claims that no API accepts, never the access token
  (`.../SessionCookies/SessionClaimsToken.cs`). A live view-as overlay cookie
  (ADR-137) is answered first, also as a claims-only token, without touching the staff user's session
  and without ever being refreshed (`SessionCookieEndpoints.cs`). The circuit's token handoff
  (`POST /auth/session/handoff`) also answers a live overlay first and never refreshes it, but hands
  the circuit the real view-as access token as `SessionHandoffProtector` ciphertext, not a claims-only
  token (`SessionHandoffEndpoints.cs`). Without an overlay it validates or refreshes from
  the cookies, and with `?refresh=1` it always refreshes: the circuit sends that
  flag when it renews a token the API refused (a locked or revoked account, a rotated key), because the
  access cookie still holds that same unexpired token
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/HandoffSessionServices.cs`).
  A refresh the identity endpoint could not decide answers 503 with `Retry-After`, so the circuit keeps
  the session, and only a session that is over answers 401 (`SessionHandoffEndpoints.cs`). The
  refresh token is never exposed to JavaScript.
- **CSRF defense-in-depth.** The two cookie endpoints, `DELETE /auth/session-cookie` and
  `POST /auth/session/token`, deliberately disable antiforgery (they carry no antiforgery token, `SessionCookieEndpoints.cs`), rest on the cookies' `SameSite` value, and both refuse a
  cross-site request via the `Sec-Fetch-Site` header (`IsCrossSite`).
  Under the proxy, unsafe methods on `/api/**` and both handoff endpoints require the `X-CSRF: 1`
  header (`SameOriginApiProxyEndpoint.cs`, `SessionHandoffEndpoints.cs`), which is the
  CSRF gate the apps rely on rather than SameSite. The one exemption is an HTTP/2 WebSocket extended
  `CONNECT`, which cannot carry the header and is instead held to this host's own `Origin` by the
  proxy's same-origin gate (`SameOriginApiProxyEndpoint.cs`).

This is a backend-for-frontend (BFF) style token-storage layer: the browser holds an HttpOnly session
whose refresh half it cannot read, the SSR pass authenticates from the access cookie without trusting
it as the security boundary, and the real enforcement stays at the API.

## Rationale
- **Fixes the fresh-GET prerender gap.** Without a server-readable session, every deep-link or F5 to
  an `[Authorize]` page would redirect to `/login` despite a valid session; the cookie scheme closes
  that without a per-page workaround.
- **HttpOnly keeps the refresh token out of JS.** Storing the refresh token where a script can read it
  (localStorage) is the classic XSS-exfiltration risk; HttpOnly cookies plus a server-side refresh
  endpoint keep it inaccessible to scripts.
- **Skipping signature validation at SSR is safe because the API is the boundary.** The SSR handler
  only needs the user's claims to render; every state-changing or data-returning call goes to the API,
  which validates the JWT properly (ADR-004), and DataProtection already proves that the host itself
  wrote the cookie, so prerender does not need to re-verify the JWT inside it.
- **Shared in the framework.** Both apps face the identical Blazor-Web-App prerender problem, so the
  scheme, the cookie jar, the endpoints, and the refresher live in MMCA.Common rather than being
  re-derived per app.

## Trade-offs
- **An auth scheme that skips the JWT signature exists.** `SessionCookieAuthenticationHandler` trusts
  the token inside the cookie without validating its signature. This is sound only because (a) the
  cookie is HttpOnly, written only by the server and DataProtection-protected, so a value the server did
  not write is never read as a token, and (b) the API independently validates every call. Authorizing
  a sensitive action purely on the SSR principal without an API round-trip would break the safety
  argument.
- **Cookie and header dual path.** The session lives both in cookies (browser GETs / SSR, and proxied
  data calls in both apps) and in the Blazor Server circuit's own token store (server-to-server gateway
  calls); the two must stay in sync. With the proxy on, the circuit's `ITokenRefresher` and
  `ISessionCookieSync` are replaced by `HandoffTokenRefresher` and `HandoffSessionCookieSync`
  (`SameOriginApiProxyServiceExtensions.cs`), so the sync runs through the protected handoff
  endpoints `POST /auth/session/handoff` and `POST /auth/session-cookie/handoff`
  (`SessionHandoffEndpoints.cs`).
- **CSRF surface.** Cookie-based auth reintroduces CSRF considerations a pure bearer-header scheme
  avoids; mitigated by the cookies' `SameSite` value (Lax in both apps), the refresh endpoint's
  `Sec-Fetch-Site` check and, under the proxy, the `X-CSRF` header on unsafe methods, but it is a
  surface a header-only design would not have.
- **A lost or unreadable access cookie costs a new sign-in.** The refresh cookie alone cannot renew it
  (outside the 10-second rotation cache), so a user whose access cookie is missing, tampered with or
  protected under a key this host does not hold has to sign in again, although the refresh token is
  still valid. A multi-replica host therefore has to share its DataProtection key ring.
- **Only expiry and cookie integrity are checked at the SSR edge.** The content of a tampered
  access cookie never yields claims (the cookie reads as absent, and the pass normally renders signed
  out), but a genuine, unexpired token that the API would now
  refuse (a revoked or locked account, a rotated signing key) still renders the prerendered HTML for that
  pass from its claims; the refusal comes from the API on the next call.

## Revision (2026-10-06)
- Both apps run the same-origin API proxy (ADR-131): the browser seed request then answered 204
  without writing (the seed endpoint is gone since v1.331.0, Revision 2026-12-03), and the cookies are written server-side by the proxy transformer and the
  `/auth/session-cookie/handoff` endpoint.
- `SameSite` is documented as a setting (default Lax, proxy default Strict, configured Lax in both
  apps); the proxy's `X-CSRF` header is the CSRF gate on unsafe proxied methods.
- `/auth/session/token` returns a claims-only `SessionClaimsToken` in both apps, not the access token;
  the refresh token is still never returned.
- The session cookie also authenticates proxied data calls (as the forwarded bearer), not only SSR;
  the Server circuit syncs through the handoff implementations.
- Status and Related now point to ADR-131. Anchors were added and re-verified against current source.

## Revision (2026-10-07)
Re-verified against current source. The decision is unchanged: the server is the only writer of the session
cookies under the proxy, the browser seed request answered 204 without writing, the refresh endpoint returns a
claims-only token and checks `Sec-Fetch-Site`, and both apps run the proxy.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The decision is unchanged: both apps run the same-origin proxy, the
browser seed request answered 204 without writing, the server writes the cookies through the proxy transformer
and the handoff endpoint, the refresh endpoint returns a claims-only token and checks `Sec-Fetch-Site`, and
unsafe proxied methods require `X-CSRF`. The default-mode `POST` gained a missing-token 400 check ahead of the
cookie write in v1.247.0 (`SessionCookieEndpoints.cs`).

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision is unchanged: both apps run the same-origin proxy, the server
is the only writer of the session cookies, and unsafe proxied methods require `X-CSRF`. One long-standing
omission is corrected.

1. The CSRF bullet in the Decision now names the gate's one exemption: an HTTP/2 WebSocket extended
   `CONNECT` cannot carry the `X-CSRF` header, so it is admitted without it and relies on the proxy's
   same-origin gate, which requires this host's own `Origin` on a WebSocket upgrade
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyEndpoint.cs`).
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision is unchanged: both apps run the same-origin proxy, the server
is the only writer of the session cookies, and both apps configure `SameOriginApiProxy:SessionCookieSameSite`
as `Lax`.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision is unchanged: both apps run the same-origin proxy, the server
is the only writer of the session cookies, `/auth/session/token` returns a claims-only token and checks
`Sec-Fetch-Site`, unsafe proxied methods require `X-CSRF`, and both apps configure `SessionCookieSameSite` as
`Lax`. Three omissions are corrected.

1. The token-issuing paths now name the fifth default, `auth/passkeys/signin`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxySettings.cs`).
2. The refresh bullet names the view-as overlay branch (ADR-137): a live overlay cookie is answered
   first on `/auth/session/token`, claims-only on the proxy, and never refreshed
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieEndpoints.cs`),
   and the circuit's token handoff `POST /auth/session/handoff` also answers a live overlay first and
   never refreshes it, but returns the view-as access token as `SessionHandoffProtector` ciphertext
   rather than a claims-only token (`SessionHandoffEndpoints.cs`), which the Trade-offs
   now also name.
3. Neither host calls `AddCommonSameOriginApiProxy` directly any more: `AddMmcaBlazorWebHost`
   registers it (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`),
   called at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs` and
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`, and `UseMmcaBlazorWebPipeline` maps it through `MapCommonSameOriginApiProxy`, called at ADC `Program.cs`
   and Store `Program.cs`.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-03)
MMCA.Common v1.331.0. The cookies, the SSR scheme, the proxy and the CSRF posture are unchanged. Sign-out
now reaches the server session: `DELETE /auth/session-cookie` ends the refresh session behind the cookie
through `ICookieSessionEnder` and the new anonymous `POST auth/session/end` before deleting the cookies,
and it and the cookie handoff expire a present view-as overlay (the new Decision bullet "Sign-out ends
the server session, not only the cookies"; `MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieEndpoints.cs`, `.../SessionCookies/CookieSessionEnder.cs`, `.../Controllers/AuthControllerBase.cs`, `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs`). The
end call is best effort with a 5-second budget; when it fails the cookies are deleted anyway and the
session lapses at its expiry. `IAuthSessionIssuer` gains `SignOutByRefreshTokenAsync`, a breaking
addition for an implementer.

The Decision's cookie bullets are also restated to match the source. No browser seed endpoint exists and no
claims-only switch exists: the server is the only writer of the cookies (`SessionCookieEndpoints.cs`,
`ISessionCookieStore.cs`), `/auth/session/token` always answers a `SessionClaimsToken`
(`SessionCookieEndpoints.cs`), and the proxy transformer and the cookie handoff are the two write paths
(`SameOriginProxyTransformer.cs`, `SessionHandoffEndpoints.cs`). The CSRF bullet names the two cookie
endpoints that exist, both refusing a cross-site request (`SessionCookieEndpoints.cs`).

## Revision (2026-12-06)
Re-verified against current source. The cookies, the SSR scheme, the proxy, the CSRF posture and the sign-out
path are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The cookies, the SSR scheme, the sign-out path, the refresh endpoint and
the CSRF posture are unchanged; a cross-site request is still refused with 403 on both cookie endpoints, now
through a `Forbidden` helper that switches status pages off so the 403 is answered as sent.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The cookies, the proxy, the sign-out path and the CSRF posture are
unchanged. The integrity of the access cookie was understated, one mode of the circuit's token handoff was
missing.

1. The Trade-offs no longer say that a tampered cookie yields claims for one prerender pass, and the
   Decision and Rationale now name DataProtection as the source of the cookie's integrity. The access
   cookie is DataProtection-protected on write
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieJar.cs`) and
   unprotected on read, and a value that does not unprotect reads as no access cookie, which
   is the path the SSR handler reads through (`CookieTokenReader.cs`, `SessionCookieAuthenticationHandler.cs`). The Decision also names the re-issue: on a page navigation
   the refresh middleware runs before authentication and exchanges a valid refresh cookie for a fresh
   token, which that same pass renders from
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`, `CookieSessionRefresher.cs`, `CookieTokenReader.cs`). The remaining
   exposure is a genuine, unexpired token the API would now refuse: it still renders one pass, because
   the JWT signature and the account state are not checked at the SSR edge.
2. The refresh bullet names the forced refresh of `POST /auth/session/handoff`: without a live
   view-as overlay, `?refresh=1` skips the validate step, so a session token the API refused is not
   handed back to the circuit (a live overlay is answered first, flag or not)
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SessionHandoffEndpoints.cs`), and an undecided refresh answers 503 with `Retry-After` rather than 401.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-22)
MMCA.Common v1.350.0: `POST /auth/session/token` keeps "the session is over" apart from "the identity
endpoint could not decide". The first is still 401 `no_session`; the second, which used to be the same
401, is 503 `session_refresh_unavailable` with `Retry-After`. ADR-051 records what that changes for the
WebAssembly client.

## Revision (2027-01-01)
Re-verified against current source. The two cookies, the sign-out path, the proxy's role in this
decision and the CSRF posture are unchanged (ADR-131 records the proxy's own changes). The Decision and
Trade-offs are corrected on what re-issues an access cookie, which code writes the cookies, and which
token the SSR pass renders from.

1. A missing or unreadable access cookie is not re-issued from the refresh cookie, which replaces what
   Revision (2026-12-18) and its Status sentence say about the re-issue. `CookieSessionRefresher` sends
   an empty access token for such a cookie
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/CookieSessionRefresher.cs`), and
   `RefreshTokenRequestValidator` refuses it
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Validation/RefreshTokenRequestValidator.cs`,
   called from `AuthenticationServiceBase.RefreshTokenAsync`). An access cookie that unprotects, and
   whose JWT signature the identity endpoint accepts, is exchanged when it has expired
   (`ValidateOrRefreshAsync`) or when the refresh is forced (`RefreshAsync`: the handoff's `?refresh=1`,
   the proxy's replay after an upstream 401 and its locally answered `auth/refresh`). The 10-second
   rotation cache is the one case that does not look at the access cookie. The Trade-offs name the cost:
   the user signs in again.
2. The Decision separates issuing from rotating. The proxy transformer and the cookie handoff write a new
   session's cookies; `CookieSessionRefresher` rewrites both on every rotation. The server is still the
   only writer.
3. The SSR bullet names the order `CookieTokenReader.ReadAccessToken` uses: a live view-as overlay
   (ADR-137), then a token refreshed during the request, then the access cookie
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/CookieTokenReader.cs`).

## Related
ADR-004 (the JWT/JWKS validation the API performs on every call, which is why the SSR handler can skip
signature validation), ADR-008 (the gateway and topology the UI talks to), ADR-019 (rate limiting on the
auth surface), ADR-029 (the login brute-force protection this session seeds from), ADR-131 (the
same-origin API proxy that extends this cookie to authenticate data calls and makes the server its only
writer).
