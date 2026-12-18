# ADR-023: Centralized Security-Response-Headers Middleware with a Pluggable CSP

## Status
Accepted (2026-07-02). Revised 2026-09-01 (the static default is now a complete hardened baseline: it
ships `script-src 'self' 'wasm-unsafe-eval'` and `style-src 'self' 'unsafe-inline'` instead of omitting
both directives; `BlazorCspPolicyProvider` fails closed on an API/Gateway origin it cannot resolve,
narrowing `connect-src` to `'self'` while staying enforced, rather than degrading to a permissive
Report-Only policy; the middleware also substitutes a per-request nonce for a `{nonce}` token in the
resolved policy).
Revised 2026-09-07 (HSTS and forwarded headers are applied on the UI hosts and not only at the
gateway, and credential-carrying paths additionally answer `Referrer-Policy: no-referrer` and
`Cache-Control: no-store`).
Revised 2026-09-10 (both UI origins are pinned by a host-level conformance test in the no-database
CI filter).
Revised 2026-09-19 (the Blazor provider's emitted policy is recorded in full: it also carries
`img-src` and `font-src`, an opt-in startup-validated `frame-src`, and a Development-only
`script-src 'unsafe-inline'`; and the UI host's forwarded-headers options clear `KnownProxies` and
`KnownIPNetworks` on purpose).
Revised 2026-10-01 (a custom provider registered after `AddCommonSecurityHeaders` with plain
`AddSingleton` still wins; only a late `TryAdd` registration loses to the static default).
Revised 2026-10-06 (credential paths also answer `Pragma: no-cache`, re-apply their cache headers at
response start over a weaker downstream value, and have their prefixes validated at startup).
Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: re-verified against current source, no content or anchor change.
Revised 2026-10-26: anchors refreshed after ADC #291 moved the Blazor host's pipeline lines.
Revised 2026-10-28: anchors refreshed after ADC #300 moved the Blazor host's pipeline lines.
Revised 2026-11-23: the UI hosts no longer wire the security headers themselves; both get the Blazor
CSP, the security headers and the pipeline order from the framework's `AddMmcaBlazorWebHost` and
`UseMmcaBlazorWebPipeline`, while the Gateways still wire them directly.
Revised 2026-12-06: a host composed through `AddMmcaBlazorWebHost` registers a custom CSP provider
after that call (the composed call's own plain `AddSingleton` would otherwise win), not before
`AddCommonSecurityHeaders`; anchors refreshed.
Revised 2026-12-18: the ADC and Store Blazor heads turn off the interactive server render mode's own
second CSP header (the Helpdesk head does not), and the composed UI pipeline runs response compression
right after the security headers outside Development; anchors refreshed.
## Context
Every client-facing host (the YARP Gateway and the Blazor UI web host in each app) must stamp the same
hardened HTTP response headers: `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`,
`Permissions-Policy`, HSTS, and a Content-Security-Policy. These were previously hand-rolled per host, so
the values drifted between Gateway and UI and between apps, and a new edge host could ship with weaker
headers (or none) by omission. A `Content-Security-Policy` is the hard part: an API or Gateway host that
serves JSON, WebSockets, and a static privacy page wants a strict, fixed policy, but a Blazor/MudBlazor
host needs `script-src 'wasm-unsafe-eval'` and `style-src 'unsafe-inline'` and must pin `connect-src` to
its own API/Gateway origin (which it only knows at runtime from configuration). One static policy cannot
serve both, and a wrong CSP hard-breaks the app, so the policy cannot simply be a constant in the
framework.

## Decision
Ship one security-headers middleware in `MMCA.Common.Aspire` (`MMCA.Common.Aspire.Security`), registered
with `AddCommonSecurityHeaders(configuration?, configure?)` and inserted early with
`UseCommonSecurityHeaders()`.

- **`SecurityHeadersMiddleware` stamps every response** with `X-Content-Type-Options: nosniff`,
  `X-Frame-Options` (default `DENY`), `Referrer-Policy` (default `strict-origin-when-cross-origin`),
  `Permissions-Policy` (default `geolocation=(), microphone=(), camera=(), payment=()`), and HSTS
  (`max-age=31536000; includeSubDomains`, emitted only outside Development and only when `EnableHsts`).
  All values are overridable via the `"SecurityHeaders"` configuration section or the `configure`
  delegate (`SecurityHeadersSettings`).
- **The CSP is resolved through an `ICspPolicyProvider` extension point**, not stamped as a constant. The provider
  returns a `CspPolicy(string Value, bool Enforce)`: when `Enforce` is true the middleware writes
  `Content-Security-Policy`, otherwise `Content-Security-Policy-Report-Only`. Returning `null` emits no
  CSP. A resolved policy that carries the literal token `{nonce}` gets a fresh 128-bit value per request,
  substituted into the header as `'nonce-<value>'` and stashed in `HttpContext.Items` (read with
  `CspNonce.Get`) before the rest of the pipeline runs, so a layout can stamp it onto its own tags.
- **The default provider (`StaticCspPolicyProvider`) returns a complete hardened baseline** from
  `SecurityHeadersSettings.ContentSecurityPolicy`:
  `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`.
  It ships `script-src` and `style-src` at exactly the strength Blazor (`'wasm-unsafe-eval'`) and
  MudBlazor (`'unsafe-inline'` styles) need, so an HTML host that never registers a fuller provider gets
  a functional policy rather than one silently missing both directives, while the JSON, WebSocket and
  static responses of API and Gateway hosts are unaffected. A host wanting a stricter or looser policy
  configures the `"SecurityHeaders"` section or registers its own provider.
- **An HTML host's `ICspPolicyProvider` is registered** before `AddCommonSecurityHeaders` runs
  (the default registration uses `TryAddSingleton`, so it is skipped when a provider is already
  registered). Both apps get
  one shared `BlazorCspPolicyProvider` (a single `internal sealed` class living in
  `MMCA.Common.UI.Web`) through the framework's composed Blazor host registration, which calls
  `AddCommonBlazorCsp` ahead of `AddCommonSecurityHeaders`. It pins
  `connect-src` to `'self'` plus the configured API/Gateway origin (https + wss, from the shared
  `ApiSettings`), adds `script-src 'self' 'wasm-unsafe-eval'`, `style-src 'self' 'unsafe-inline'`,
  `img-src 'self' data: https:` and `font-src 'self'`, emits an opt-in `frame-src` when the host
  configures one, and **fails closed when that origin cannot
  be resolved or parsed**: `connect-src` narrows to `'self'` and the policy is still enforced, so a
  misconfiguration shows up immediately as blocked cross-origin calls in the browser console rather than
  as a header that is emitted but inert. Development loosens two directives, not one: `connect-src`
  gains `http://localhost:* ws://localhost:*` and `script-src` additionally gains `'unsafe-inline'`
  (Visual Studio Browser Link / Hot Reload injects an inline bootstrap script as well as opening a
  localhost WebSocket), and the second of those is not localhost-scoped. The 2026-09-19 revision below
  records the emitted policy directive by directive.
- **Adopted at both edges of both apps:** Store and ADC each wire `AddCommonSecurityHeaders` +
  `UseCommonSecurityHeaders` directly in their Gateway host. Neither UI web host calls them itself:
  both call the framework's `AddMmcaBlazorWebHost` and `UseMmcaBlazorWebPipeline`, which register
  `BlazorCspPolicyProvider` (via `AddCommonBlazorCsp`) ahead of the security headers and insert
  `UseCommonSecurityHeaders` right after the forwarded headers. The middleware carries a unit test
  (`SecurityHeadersMiddlewareTests` in `MMCA.Common.Aspire.Tests`).

## Rationale
- **One hardened default, defined once.** Centralizing the header set removes per-host drift and makes a
  new edge host secure by default rather than by remembering to copy headers.
- **An extension point, because one CSP cannot fit all hosts.** The `ICspPolicyProvider` indirection is the minimum
  needed to let a Blazor host inject a runtime, origin-pinned policy while API/Gateway hosts keep the
  strict static one, without the framework guessing either app's origins.
- **A default that is complete and still Blazor-compatible.** The baseline carries `script-src` and
  `style-src` at the weakest strength a Blazor/MudBlazor host actually needs, so every directive is
  covered even for a host that never registers a provider, and the shared middleware is still never the
  thing that blanks out such a host. Tightening past that is an explicit act: configure the section or
  register a provider, both visible and testable.
- **Fail closed when a dynamic policy cannot be built.** A `connect-src` origin that cannot be resolved
  is a misconfiguration, so the policy keeps enforcing on the strictest value it can be sure of
  (`'self'`). The mistake surfaces as blocked cross-origin calls, which someone notices, instead of a
  Report-Only header that protects nothing.

## Trade-offs
- **The baseline is complete, not maximal.** Shipping a policy that works for a Blazor/MudBlazor host
  means the default carries `style-src 'unsafe-inline'` (MudBlazor injects styles at runtime), so inline
  styles are not blocked out of the box, and an API or Gateway host that serves no HTML inherits a
  script/style allowance it does not need. Either host tightens the string in the `"SecurityHeaders"`
  section or registers its own provider; the `{nonce}` placeholder is the supported path off
  `'unsafe-inline'`. The default is documented on `SecurityHeadersSettings.ContentSecurityPolicy`.
- **Registration order matters only for `TryAdd`.** The static default is registered with
  `TryAddSingleton`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs:288`), so a custom
  `ICspPolicyProvider` registered *before* `AddCommonSecurityHeaders` suppresses it. A custom provider
  added afterwards with plain `AddSingleton` (as `AddCommonBlazorCsp` does,
  `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:85`) still wins, because
  a single-service resolve returns the last registration; the static default wins silently only when
  the late custom provider is itself added with `TryAdd`. Registering first remains the documented
  convention for a host that calls `AddCommonSecurityHeaders` directly (`SecurityHeaders.cs:265-266`
  and the interface summary at `:83-84`, `DependencyInjection.cs:64-66`). It does not hold for a host
  composed through `AddMmcaBlazorWebHost`, which never makes that call itself (see the next bullet);
  the interface summary does not mention that path.
- **A shared Blazor CSP provider constrains per-host divergence.** `BlazorCspPolicyProvider` now lives
  once in `MMCA.Common.UI.Web`, over the shared `ApiSettings` type, and both apps get it through
  `AddCommonBlazorCsp` (called by `AddMmcaBlazorWebHost`), so the connect-src/origin logic is no longer copied per app. The remaining
  trade-off is that a host needing genuinely different CSP logic cannot edit an app-local class: it must
  supply its own `ICspPolicyProvider` instead. Neither app's UI host does so today; a host composed
  through `AddMmcaBlazorWebHost` (as both are) would register it after that call with plain
  `AddSingleton`: the composed call always
  runs `AddCommonBlazorCsp`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:159`),
  whose own plain `AddSingleton` would otherwise be the last registration and win, and it offers no
  option to skip that step. Only a host that calls `AddCommonSecurityHeaders` itself can register its
  provider before it instead.
- **Failing closed moves the pain onto a running app.** A Blazor host whose `ApiSettings` endpoint is
  wrong still serves pages, but the enforced `connect-src 'self'` blocks every cross-origin API call and
  the SignalR notification hub. That loud signal is the point (a security header that quietly stops
  being enforced is the worse failure mode), and the cost is that the configuration mistake lands on the
  users of that deployment rather than in a passive report.

## Revision (2026-09-07)
Two changes from the 2026-09-07 security review.

1. **Credential-carrying paths get a stricter referrer and cache posture.**
   `SecurityHeadersSettings.CredentialPathPrefixes`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs:46`) defaults to
   `["/reset-password", "/auth/oauth-complete"]`. `SecurityHeadersMiddleware` matches the request
   path against it (`:175`) and, on a hit, replaces the site-wide
   `strict-origin-when-cross-origin` with `no-referrer` (`:188`) and writes
   `Cache-Control: no-store, no-cache, must-revalidate, max-age=0` (`:194`). Both pages carry a
   single-use secret in the URL: the reset token and the OAuth authorization code. `no-referrer`
   keeps that URL out of the `Referer` header of every asset and outbound link the page loads, and
   `no-store` keeps the rendered page out of the browser's back/forward cache and out of any shared
   proxy. The list is a settings property rather than a constant so an app that mounts these flows on
   its own routes can name them.
2. **The UI origin emits its own HSTS.** These headers used to be a gateway responsibility, which
   left a server-rendered HTML origin behind a different ingress with none (SEC-ADC-18 /
   SEC-Store-27). ADC's Blazor host registers the middleware
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:111`) and runs `UseForwardedHeaders` with
   `XForwardedFor | XForwardedProto | XForwardedHost` (`:128-134`) ahead of it, which is what makes
   `Request.IsHttps` true behind a container ingress that terminates TLS: without that step the host
   sees plain HTTP on port 8080, `UseHttpsRedirection` (`:153`) is inert and no
   `Strict-Transport-Security` is emitted (`:137`). The forwarded-headers options mirror the gateway
   and the service pipeline exactly, so all three hosts agree on what they trust
   (`:121-122`). Store's storefront host carries the same posture with a conformance test beside it
   (`MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/SecurityHeadersTests.cs`), closing the gap where
   only the JSON gateway was pinned by a test.

## Revision (2026-09-10)

**Both UI origins are now pinned by a test, not just Store's.** ADC has
`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/SecurityHeadersTests.cs:17-18`, a one-line subclass of
the framework's `SecurityHeadersTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/SecurityHeadersTestsBase.cs:16`) over a
`ConferenceUiHostApplicationFactory` that boots the real Blazor host Production-pinned
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/ConferenceUiHostApplicationFactory.cs:17`, deriving
`ProductionHostApplicationFactory<Program>`). Production-pinned is what makes the assertion mean
anything here, because `Strict-Transport-Security` is emitted on that environment and not in
Development. The shape matches Store's exactly
(`MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/SecurityHeadersTests.cs:17-18`).

The test project is in the no-database CI filter (`MMCA.ADC/MMCA.ADC.CI.slnf:61`, the same place
Store's sits at `MMCA.Store/MMCA.Store.CI.slnf:55`), so the guard runs on every pull request rather
than existing and never being executed. That is the whole difference between a conformance suite that
is adopted and one that is merely present: item 2 above records the UI origin emitting its own HSTS,
and a host-level test in the gating tier is what keeps a later pipeline edit from quietly undoing it.

## Revision (2026-09-19)

**The Blazor policy is wider than the Decision above recorded, and the UI host's forwarded-headers
options clear their allow-lists on purpose.** The provider is no longer the copy that was hoisted out
of the two app hosts: it now takes `IOptions<BlazorCspSettings>` alongside `ApiSettings`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Security/BlazorCspPolicyProvider.cs:33-40`), so
"identical to the app-local copies" is history and the emitted string is what follows.

1. **The full policy it emits.** `BuildPolicy` (`.../Security/BlazorCspPolicyProvider.cs:103-113`)
   concatenates, in order: `default-src 'self'` (`:104`), `script-src 'self' 'wasm-unsafe-eval'`
   (`:105`), `style-src 'self' 'unsafe-inline'` (`:106`), `img-src 'self' data: https:` (`:107`),
   `font-src 'self'` (`:108`), the computed `connect-src` (`:109`), an optional `frame-src` (`:110`),
   then `base-uri 'self'`, `form-action 'self'` and `frame-ancestors 'none'` (`:111-113`). `img-src`
   is open to any https source on purpose, because profile pictures and content images come from
   arbitrary external hosts, while the directives that matter for exfiltration (`script-src` and
   `connect-src`) stay pinned (`:99-102`). Two differences from the static baseline in the Decision
   above are worth stating: this policy adds `img-src` and `font-src`, and it carries no `object-src`
   directive at all, so objects fall back to `default-src 'self'` rather than the baseline's explicit
   `object-src 'none'`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs:65-67`).
2. **Development loosens `script-src`, not just localhost `connect-src`.** On `IsDevelopment` the
   provider appends `http://localhost:* ws://localhost:*` to `connect-src` (`:74-77`) and
   `'unsafe-inline'` to `script-src` (`:105`). Only the first is localhost-scoped; the second is a
   blanket inline-script allowance for that environment. Both exist for Visual Studio's Browser Link
   and Hot Reload, which inject an inline bootstrap script and open a WebSocket on a port that changes
   every run (`:70-73`). Neither reaches a non-Development host, because the flag is
   `IWebHostEnvironment.IsDevelopment()` read once at construction (`:41`).
3. **`frame-src` is opt-in and startup-validated.** The directive is emitted only when
   `BlazorCspSettings.FrameSources`
   (`.../Security/BlazorCspSettings.cs:35`, bound from the `"BlazorCsp"` configuration section,
   `:21`) lists at least one origin, as `frame-src 'self' <origins>` (`:85-97`); with the default
   empty list there is no `frame-src` at all and frames fall back to `default-src 'self'`, leaving the
   policy unchanged. Each entry must be a plain absolute https origin: `BlazorCspSettingsValidator`
   (`.../Security/BlazorCspSettingsValidator.cs:40-56`) refuses a wildcard, quote, semicolon, comma,
   whitespace, user info, query, fragment or non-root path (`:19`), and `AddCommonBlazorCsp` registers
   it with `ValidateOnStart`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:52-60`), so a bad entry
   fails the boot with a message naming it instead of being spliced verbatim into a security response
   header. Validated entries are canonicalized and de-duplicated before the splice (`:91-96`). This
   governs only what the host may frame: `frame-ancestors 'none'` is never relaxed by this path.
4. **The forwarded-headers allow-lists are cleared deliberately.** Item 2 of the 2026-09-07 revision
   records that the UI host's options mirror the gateway and the service pipeline
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:173-176`). What it leaves out is
   load-bearing: `KnownProxies` and `KnownIPNetworks` are both cleared before the middleware is added
   (`:184-185`), because a cloud reverse proxy fronts the app from internal addresses that are in
   neither default list, and leaving the defaults in place makes `UseForwardedHeaders` ignore every
   forwarded header it receives (`:177-179`). Populated allow-lists therefore make the whole
   2026-09-07 fix inert: `Request.IsHttps` stays false behind the ingress and no
   `Strict-Transport-Security` is emitted.

## Revision (2026-10-01)

No decision or rationale changed; one Trade-offs statement was corrected and the current homes of
the forwarded-headers posture are recorded.

1. **The registration-order trade-off overstated the risk.** It said a custom provider registered
   after `AddCommonSecurityHeaders` loses silently to the static default. Only the default uses
   `TryAddSingleton`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs:263`);
   `AddCommonBlazorCsp` uses plain `AddSingleton`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:62`), and a
   single-service resolve returns the last registration, so a late `AddSingleton` provider still
   wins. The Decision and Trade-offs bullets now say so.
2. **The forwarded-headers posture now lives in the framework.** The ADC Blazor host no longer
   builds its own `ForwardedHeadersOptions`, so the `Program.cs` anchors in the 2026-09-07 and
   2026-09-19 revisions point at other code today. The host registers `AddCommonBlazorCsp` and
   `AddCommonSecurityHeaders` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:177-178`), calls
   `app.UseCommonUiForwardedHeaders()` first (`:192`), then `UseCommonSecurityHeaders()` (`:198`)
   and later `UseHttpsRedirection()` (`:216`); the HSTS and `IsHttps` rationale is in the comments at
   `:171-176`, `:182-186` and `:194-197`. The helper wraps `UseForwardedHeaders`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/CommonForwardedHeadersExtensions.cs:24-25`)
   over `CommonForwardedHeaders.Create`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/CommonForwardedHeaders.cs:42-53`), which
   honors `XForwardedFor | XForwardedProto | XForwardedHost` (`:33-34`) and clears `KnownProxies`
   and `KnownIPNetworks` (`:49-50`, rationale `:14-20`). Behavior is unchanged. The Gateway carries
   the same values in its own dependency-free copy (`:23-24`), so the three hosts agree by value,
   not through one shared object.
3. **Two frame-src anchors in the 2026-09-19 revision resolve against the wrong file.** The
   `frame-src` emission is `BlazorCspPolicyProvider.cs:85-97` and the canonicalize-and-dedupe step
   is `BlazorCspPolicyProvider.cs:92-94`, not lines of `BlazorCspSettings.cs` or
   `DependencyInjection.cs`.

## Revision (2026-10-06)

1. **The credential-path cache posture is stronger than the 2026-09-07 revision recorded.** The
   value is the constant `CredentialCacheControl`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs:156`), written by
   `ApplyCredentialCacheHeaders` (`:246-250`), which also sets `Pragma: no-cache` (`:249`). The
   middleware applies it on a matching path (`:197-199`) and re-applies it in a
   `Response.OnStarting` callback (`:205-211`), because the Razor Components endpoint writes its own
   weaker `Cache-Control` while rendering and the callback settles the value last. `CredentialPathPrefixes`
   (`:48`, defaults unchanged) carries `[LeadingSlashPathPrefixes]` (`:47`) and
   `AddCommonSecurityHeaders` registers the settings with `ValidateDataAnnotations().ValidateOnStart()`
   (`:276-277`), so a malformed prefix fails the boot instead of every request. The match is the
   segment-based `IsCredentialPath` (`:179-182`, used at `:192` and `:197`), and `no-referrer` is at
   `:193`.
2. **Current homes of facts recorded in earlier revisions.** The static baseline with its explicit
   `object-src 'none'` is `SecurityHeaders.cs:67-69`. `AddCommonBlazorCsp` is
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:67-78`
   (`ValidateOnStart` at `:69-71`, validator at `:74-75`). In the ADC Blazor host
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`), `AddCommonBlazorCsp` and
   `AddCommonSecurityHeaders` are at `:192-193`, `UseCommonUiForwardedHeaders()` at `:207`,
   `UseCommonSecurityHeaders()` at `:213` and `UseHttpsRedirection()` at `:231`, with the rationale
   comments at `:181-191`, `:197-206` and `:209-212`; `UseUiRateLimiting()` (`:218`, ADR-019) now
   sits between the security headers and the HTTPS redirect. The ordering is unchanged.
3. Anchors in the live sections were re-verified against current source; the Trade-offs anchors
   moved.

## Revision (2026-10-07)

Re-verified against current source. No decision, rationale or trade-off changed, and the live-section
anchors (`SecurityHeaders.cs:288`, `:265-266`, `:83-84`; `DependencyInjection.cs:77`, `:56-58`) still
hold. What moved is the ADC Blazor host: its `Program.cs` lines shifted after the 2026-10-06
revision, so the anchors that revision recorded for it are stale, and one validator anchor from the
2026-09-19 revision is stated more precisely here.

1. **The `frame-src` validator checks are spread over three places, not one.** `ForbiddenCharacters`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Security/BlazorCspSettingsValidator.cs:19`)
   refuses only `*`, `'`, `"`, `;`, `,`, `@`, `?` and `#` (the last three cover user info, query and
   fragment). Whitespace is refused separately (`:43`), the https scheme is required at `:52` and the
   root-only path at `:54`, all inside `IsValidOrigin` (`:40-55`). The refused set the 2026-09-19
   revision lists is unchanged.
2. Anchors re-verified against current source: in the ADC Blazor host
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`), `AddCommonBlazorCsp` is at `:194` and
   `AddCommonSecurityHeaders` at `:195`, `UseCommonUiForwardedHeaders()` at `:210`,
   `UseCommonSecurityHeaders()` at `:216`, `UseUiRateLimiting()` at `:221` and
   `UseHttpsRedirection()` at `:234`, with the rationale comments at `:183-193` (CSP and HSTS),
   `:199-209` (forwarded headers), `:212-215` (security headers, no `UseHsts`) and `:218-220` (rate
   limiter). The ordering is unchanged: forwarded headers, then security headers, then rate limiting,
   then the HTTPS redirect.

## Revision (2026-10-21)

Re-verified against current source. No decision, rationale or trade-off changed, and no live-section
anchor moved since the 2026-10-07 revision.

1. Anchors re-verified against current source: the static default's `TryAddSingleton` registration
   is still `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs:288`, the
   register-first guidance still `:265-266` and the `ICspPolicyProvider` summary `:83-84` (interface
   at `:86`); `AddCommonBlazorCsp` (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:67`)
   still registers with plain `AddSingleton` at `:77`, with its call-before comment at `:56-58`. The
   Decision defaults hold as written: `X-Frame-Options: DENY` (`SecurityHeaders.cs:25`),
   `strict-origin-when-cross-origin` (`:28`), the `Permissions-Policy` value (`:31`), HSTS
   `max-age=31536000; includeSubDomains` (`:51`) gated on `EnableHsts` outside Development (`:175`),
   the static baseline (`:67-69`), and the 128-bit `{nonce}` (16 bytes, `:153`, generated at `:228`).

## Revision (2026-10-26)

Re-verified against current source. No decision, rationale or trade-off changed, and the live-section
anchors still hold. What moved is the ADC Blazor host: its `Program.cs` lines shifted by six after
the 2026-10-21 revision (ADC #291), so the host anchors recorded by the 2026-10-07 revision are
stale. The pipeline ordering is unchanged: forwarded headers, then security headers, then rate
limiting, then the HTTPS redirect.

1. Anchors re-verified against current source: in the ADC Blazor host
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`), `AddCommonBlazorCsp` is at `:200` and
   `AddCommonSecurityHeaders` at `:201`, `UseCommonUiForwardedHeaders()` at `:216`,
   `UseCommonSecurityHeaders()` at `:222`, `UseUiRateLimiting()` at `:227` and
   `UseHttpsRedirection()` at `:240`, with the rationale comments at `:189-199` (CSP and HSTS),
   `:205-215` (forwarded headers), `:218-221` (security headers, no `UseHsts`) and `:224-226` (rate
   limiter). In the framework, the static default's `TryAddSingleton` is still
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs:288` (interface at
   `:86`), `CredentialPathPrefixes` `:48`, `IsCredentialPath` `:179-182` (used at `:192` and `:197`),
   `no-referrer` `:193`, `CredentialCacheControl` `:156` (written at `:248`) and the HSTS value
   `:51`; `AddCommonBlazorCsp`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:67`) still calls
   `ValidateOnStart` at `:71` and registers with plain `AddSingleton` at `:77`.

## Revision (2026-10-28)

Re-verified against current source. No decision, rationale or trade-off changed, and the framework
anchors still hold. What moved is the ADC Blazor host again: its `Program.cs` lines shifted by one
after the 2026-10-26 revision (ADC #300), so the host anchors recorded there are stale. The pipeline
ordering is unchanged: forwarded headers, then security headers, then rate limiting, then the HTTPS
redirect.

1. Anchors re-verified against current source: in the ADC Blazor host
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`), `AddCommonBlazorCsp` is at `:201` and
   `AddCommonSecurityHeaders` at `:202`, `UseCommonUiForwardedHeaders()` at `:217`,
   `UseCommonSecurityHeaders()` at `:223`, `UseUiRateLimiting()` at `:228` and
   `UseHttpsRedirection()` at `:241`, with the rationale comments at `:190-200` (CSP and HSTS),
   `:206-216` (forwarded headers), `:219-222` (security headers, no `UseHsts`) and `:225-227` (rate
   limiter). In the framework, the static default's `TryAddSingleton` is still
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs:288` (interface at
   `:86`), `CredentialPathPrefixes` `:48`, `IsCredentialPath` `:179-182` (used at `:192` and `:197`),
   `no-referrer` `:193`, `CredentialCacheControl` `:156` (written at `:248`) and the HSTS value
   `:51`; `AddCommonBlazorCsp`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:67`) still calls
   `ValidateOnStart` at `:71` and registers with plain `AddSingleton` at `:77`.

## Revision (2026-11-23)

Re-verified against current source. The headers, the emitted policies, the fail-closed behavior and
the pipeline ordering are unchanged, and the framework anchors in the live sections still hold. What
moved is ownership of the UI host's wiring: the composed Blazor host helpers in Common now register
and order it, so the ADC Blazor host anchors in the earlier revisions point at other code or past the end of the file today.

1. **The UI hosts take the security headers from the framework.** Neither UI host calls
   `AddCommonBlazorCsp`, `AddCommonSecurityHeaders` or `UseCommonSecurityHeaders` itself. Store's
   calls `AddMmcaBlazorWebHost` and `UseMmcaBlazorWebPipeline`
   (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:30`, `:92`), and ADC's does the same
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:26`, `:128` on the net11.0 line and `:130`
   on the `#else` net10.0 line). `AddMmcaBlazorWebHost` registers `AddCommonBlazorCsp` and then
   `AddCommonSecurityHeaders`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:157-158`,
   comment `:156`), and `UseMmcaBlazorWebPipeline` (`:181`) runs `UseCommonUiForwardedHeaders()`
   (`:185`), `UseCommonSecurityHeaders()` (`:186`), `UseUiRateLimiting()` (`:187`) and later
   `UseHttpsRedirection()` (`:200`). The ordering is still forwarded headers, then security
   headers, then rate limiting, then the HTTPS redirect. The ADC host's rationale comments are now
   `Program.cs:73-82` (CSP and per-origin HSTS) and `:108-115` (pipeline order, no `UseHsts`).
2. **The Gateways still wire the middleware directly**: ADC
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:135`, `:188`) and Store
   (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:81`, `:175`). The Decision and
   Trade-offs bullets now say who registers what.
3. Anchors re-verified against current source: `BlazorCspPolicyProvider`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Security/BlazorCspPolicyProvider.cs`) has its
   constructor at `:33-42` (`IOptions<BlazorCspSettings>` at `:35`, `IsDevelopment()` read once at
   `:41`), the Browser Link and Hot Reload comment at `:67-70`, the Development `connect-src`
   block at `:71-74` (append `:73`), `BuildFrameSrc` at `:82-94` (canonicalize and de-duplicate
   `:89-91`, return `:93`), the `img-src` rationale at `:96-99`, and `BuildPolicy` at `:100` with
   its string at `:101-110`: `default-src` `:101`, `script-src` with the Development
   `'unsafe-inline'` `:102`, `style-src` `:103`, `img-src` `:104`, `font-src` `:105`,
   `connect-src` `:106`, the optional `frame-src` `:107`, then `base-uri`, `form-action` and
   `frame-ancestors` `:108-110`. The ADC UI host test project sits in the no-database CI filter at
   `MMCA.ADC/MMCA.ADC.CI.slnf:64` (Store's stays at `MMCA.Store/MMCA.Store.CI.slnf:55`). In the
   framework, the static default's `TryAddSingleton` is still
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs:288` (register-first
   guidance `:265-266`, interface summary `:83-84`, interface `:86`), and `AddCommonBlazorCsp`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:67`) still
   registers with plain `AddSingleton` at `:77`, with its call-before comment at `:56-58`.

## Revision (2026-12-06)

Re-verified against current source. The headers, the emitted policies, the fail-closed behavior, the
pipeline ordering and who registers what are unchanged. One Trade-offs statement was wrong for the
composed UI hosts, and the framework and host anchors moved.

1. **A composed host registers its custom provider after `AddMmcaBlazorWebHost`, not before
   `AddCommonSecurityHeaders`.** The Trade-offs bullet said a host needing different CSP logic
   registers its own `ICspPolicyProvider` before `AddCommonSecurityHeaders`. Both UI hosts reach
   that call only through `AddMmcaBlazorWebHost`, which always runs `AddCommonBlazorCsp`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:156`,
   the only CSP call in that folder, and `MmcaBlazorWebHostOptions` has no CSP member, so no
   option skips it), and `AddCommonBlazorCsp`
   registers with plain `AddSingleton`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:85`). A provider
   registered earlier is therefore not the last registration and loses; per the registration-order
   bullet, a composed host adds its own with plain `AddSingleton` after the composed call. The
   Trade-offs bullet now says so.
2. Anchors re-verified against current source: `AddCommonBlazorCsp`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:75`) calls
   `ValidateOnStart` at `:79`, adds the validator with `TryAddEnumerable` at `:82-83` and registers
   with plain `AddSingleton` at `:85`, with its call-before comment at `:64-66`.
   `AddMmcaBlazorWebHost` registers `AddCommonBlazorCsp` and then `AddCommonSecurityHeaders`
   (`.../Hosting/BlazorWebHostExtensions.cs:156-157`, comment `:155`); `UseMmcaBlazorWebPipeline`
   (`:181`) still runs `UseCommonUiForwardedHeaders()` (`:185`), `UseCommonSecurityHeaders()`
   (`:186`), `UseUiRateLimiting()` (`:187`) and `UseHttpsRedirection()` (`:200`). The ADC UI host
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`) calls `AddMmcaBlazorWebHost` at `:27`
   and `UseMmcaBlazorWebPipeline` at `:120` on the net11.0 line (`#if` at `:117`) and `:122` on the
   `#else` net10.0 line, with its rationale comments at `:68-78` (CSP and per-origin HSTS) and
   `:99-106` (pipeline order, no `UseHsts`). The Store UI host
   (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`) calls them at `:30` and `:86`. The
   Gateways wire the middleware at `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:135`, `:193`
   and `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:81`, `:179`. The static default's
   `TryAddSingleton` is still
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs:288` (register-first
   guidance `:265`, interface summary `:83`, interface `:86`), and the ADC UI host test project
   still sits in the no-database CI filter at `MMCA.ADC/MMCA.ADC.CI.slnf:64`.

## Revision (2026-12-18)

Re-verified against current source. The headers, the emitted policies, the fail-closed behavior and who
registers what are unchanged. The composed UI pipeline gained a response-compression step in Common
v1.346.0, one per-head requirement this ADR did not mention is recorded, and the framework host anchors
moved.

1. **The ADC and Store heads turn off the render mode's own CSP header; Helpdesk does not.** The
   interactive server render mode adds a second `Content-Security-Policy` header with
   `frame-ancestors 'self'` to component responses by default, beside the `frame-ancestors 'none'` the
   framework policy already sends. The ADC and Store heads set
   `ContentSecurityFrameAncestorsPolicy = null` on `AddInteractiveServerRenderMode` so that
   exactly one CSP header is left (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:155`, comment
   `:148-151`; `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:116`, comment `:110-113`).
   Nothing in `MMCA.Common/Source` sets it: render-mode registration stays per head, so any other
   Blazor host that wants the single header has to set it too. Store pins the single header with a test
   (`MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/ContentSecurityPolicyHeaderTests.cs:23`).
   The exception is the Helpdesk head, which is also the source tree of the `dotnet new mmca-app`
   template: it calls `AddInteractiveServerRenderMode()` with no options
   (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs:135`) while sending the framework's
   static default CSP (`:36`, `:104`;
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs:67-69`), so by the render
   mode's default its component responses carry both headers (inferred from source, not observed at run
   time).
2. **Response compression sits between the security headers and the rate limiter.**
   `UseMmcaBlazorWebPipeline`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:185`) runs
   `UseCommonUiForwardedHeaders()` (`:189`), `UseCommonSecurityHeaders()` (`:190`),
   `UseResponseCompression()` outside Development only (`:197-200`), `UseUiRateLimiting()` (`:202`) and
   later `UseHttpsRedirection()` (`:215`). The security headers still come right after the forwarded
   headers, and the relative order of the earlier steps is unchanged.
3. Anchors re-verified against current source: `AddMmcaBlazorWebHost` registers `AddCommonBlazorCsp`
   and then `AddCommonSecurityHeaders` (`.../Hosting/BlazorWebHostExtensions.cs:159-160`, comment
   `:158`), still the only CSP registration in that folder; the Trade-offs anchor is re-pointed to
   `:159`.

## Related
ADR-019 (rate limiting, the other always-on edge protection living in the same Aspire layer), ADR-022
(browser session-cookie auth, the other browser-edge security control), ADR-008 (the gateway topology
whose Gateway and UI hosts are where these headers are stamped).
