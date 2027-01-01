# ADR-124: The Server-Rendered UI Host Is Its Own Hardened Edge

## Status
Accepted (2026-09-19). Revised 2026-09-25 (the hardening kit is one framework copy in
`MMCA.Common.UI.Web/Hardening/`, first shipped in v1.206.0, which both UI hosts consume; the `/hubs`
exemption is a framework default; both hosts adopt forwarded headers through Common's
`UseCommonUiForwardedHeaders`; every anchor repointed; see the Revision below). Revised 2026-10-01 (the
`/_blazor` circuit transport is held to the per-IP window only and kept out of the concurrency ceiling, and the
circuit count releases a permit only for a circuit it admitted; see Revision below). Revised 2026-10-06 (the
extension exemption no longer applies under the same-origin API proxy prefix, proxied hub traffic is exempt at
the configured prefix, and ADC's replica count, container size and per-IP window widen under `conferenceMode`;
see Revision below). Revised 2026-10-07: under `conferenceMode` ADC's UI runs a fixed four replicas rather than
scaling up to four, ADR-079 is cited as the service pipeline the UI host composes around rather than one it
joins, and anchors refreshed after the v1.233.0 release. Revised 2026-10-21: anchors refreshed after the
v1.250.0 release. Revised 2026-10-26: the Decision now records that a fixed-window 429 carries
`Retry-After` and that the two hosts place `UseUiRateLimiting()` at different points relative to the
error-handling middleware (before it in ADC, after it in Store), and anchors refreshed against Common v1.261.0
(both consumers pin 1.260.0). Revised 2026-10-28: anchors refreshed after the v1.265.1 release (both
consumers pin `MMCA.Common.UI.Web` 1.265.1). Revised 2026-11-23: both hosts now run the one composed
`AddMmcaBlazorWebHost` / `UseMmcaBlazorWebPipeline` head, so the limiter sits at the same point (before the
error-handling middleware) in both, and the extension-bearing-path exemption is gone: a path is exempt by
prefix or by matching a real static asset, and a file extension alone exempts nothing. Revised 2026-12-06:
the Decision now records that the per-IP partition keys an IPv6 client by its /64 and unmaps IPv4-mapped
addresses, that a fixed-window `Retry-After` states the time left in the window, that antiforgery runs
after authentication and authorization in the composed pipeline, and that the separate-kit rationale names
`AddGatewayRateLimiting` in `MMCA.Common.Aspire`; anchors refreshed against Common v1.338.0. Revised
2026-12-08: a refused top-level browser GET navigation to an external sign-in route (`/auth/oauth`, also
under the same-origin proxy prefix) is redirected to `/login?error=oauth_throttled` (prefixed by
`OAuth:UIBaseUrl` when configured) instead of answering 429, and anchors refreshed against Common v1.341.0. Revised
2026-12-18: outside Development the composed pipeline runs response compression between the security headers
and the limiter, and anchors refreshed against Common v1.346.0. Revised 2027-01-01: a refused circuit leaves
its page non-interactive and the refusal itself reports nothing to the browser, neither the reconnect dialog
nor the unhandled-error bar; only page loads that start on the Server runtime open a circuit, not every one; and the
`/hubs` exemption mirrors the bypass ADC's Gateway configures, not a Gateway default.

## Context
[ADR-019](019-rate-limiting.md) layers rate limiting, and [ADR-088](088-gateway-edge-responsibilities.md)
makes the Gateway the layer that carries the outermost one. Both records describe traffic that arrives
through the Gateway. The server-rendered Blazor UI host is the case neither covers: it is a **separate
externally reachable origin** on its own Container Apps FQDN, so the Gateway's edge limiter guards the
Gateway's own hostname and never sees a single request to the front door a browser actually loads
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingSettings.cs`, and the same
statement in ADC's head at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`).

Two properties of this origin make that gap expensive rather than cosmetic.

**A page load here is not a cheap request.** Under [ADR-056](056-blazor-render-mode-strategy.md)'s
Interactive Auto strategy a visit made before the WebAssembly bundle is in the browser runs on a Server
circuit, so each such page load opens one, and each open circuit holds live render state for as long as the
connection lives (`MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitSettings.cs`). A returning visitor's session
runs on WebAssembly and holds no circuit, but a scripted client never has to make that move.
An unauthenticated loop over the page and negotiate endpoints therefore accumulates server memory, not
just request volume, and the container it accumulates in is typically 0.25 vCPU / 0.5 GiB
(`MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitSettings.cs`; ADC's UI container doubles to 0.5 vCPU /
1 GiB only under its `conferenceMode` deployment parameter, `MMCA.ADC/infra/main.bicep`).

**The framework knob that looks like the answer is not one.** `CircuitOptions` exposes
`DisconnectedCircuitMaxRetained` and `DisconnectedCircuitRetentionPeriod`, and both bound only circuits
that have already DROPPED their connection and are being held for reconnect; nothing in `CircuitOptions`
bounds circuits that are open and connected (`MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitSettings.cs`, `MMCA.Common.UI.Web/Hardening/BoundedCircuitHandler.cs`). A rate limiter does not close the gap either,
from the other direction: it bounds how fast requests ARRIVE, while a caller who opens circuits slowly
enough to stay inside the window still accumulates them
(`MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitSettings.cs`).

## Decision
The server-rendered UI host defends itself, in three layers bound from two configuration sections the
host owns, in both ADC and Store, using one framework kit.

- **A ceiling on concurrently ACTIVE circuits, held by a singleton `CircuitHandler`.**
  `BoundedCircuitHandler` counts opens and closes and refuses the ones past `MaxActiveCircuits`
  (`MMCA.Common.UI.Web/Hardening/BoundedCircuitHandler.cs`). It is registered as a **singleton**
  so one count spans the replica: circuit handlers are resolved from each circuit's own scope, so a scoped
  registration would count to one and cap nothing
  (`MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitExtensions.cs`). It runs last among the
  registered handlers (`Order => int.MaxValue`), so a refusal happens after cheaper handlers have done their
  work rather than in the middle of it (`MMCA.Common.UI.Web/Hardening/BoundedCircuitHandler.cs`).

- **The refusal is a thrown exception, and that is the one place the `Result` pattern does not apply.**
  `CircuitHandler.OnCircuitOpenedAsync` returns `Task` and has no "refuse" return value, so a faulted task
  is the only way to stop a circuit from starting; the code says so where it does it
  (`MMCA.Common.UI.Web/Hardening/BoundedCircuitHandler.cs`, the `Task.FromException`). The
  contract being implemented belongs to the framework, so the framework's refusal vocabulary wins over the
  codebase's. Refusal is observable: one Warning per refusal naming the ceiling.

- **The count is race-safe by construction and cannot leak permits in either direction.** The open path
  increments first and rolls back on refusal, because reading and then incrementing would let two
  simultaneous opens both observe the last free slot and both take it
  (`MMCA.Common.UI.Web/Hardening/BoundedCircuitHandler.cs`). The close path releases a permit only for
  a circuit the open path admitted, tracked in a set keyed by reference, because the framework also closes a
  refused circuit and that close would otherwise release a permit another circuit holds (the set, filled, checked). It then floors at zero rather than trusting the pairing, as a
  last line of defence against a count driven negative handing out permits forever.

- **Disconnected-circuit retention is tightened from the same section, as defence in depth.**
  `DisconnectedCircuitMaxRetained` drops from the framework's 100 to **25** by default, because a retained
  circuit holds the same state an active one does while serving nobody
  (`MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitSettings.cs`), and both hosts keep 25
  (`MMCA.ADC.UI.Web/appsettings.json`, `MMCA.Store.UI.Web/appsettings.json`). The retention **period** is
  where the two apps deliberately differ. The kit defaults it to 60 seconds, because a visitor who really did
  drop off wifi reconnects within seconds, and its own documentation names the exception
  (`MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitSettings.cs`): Store keeps 60
  (`MMCA.Store.UI.Web/appsettings.json`), while ADC raises it back to the ASP.NET Core default of 180
  (`MMCA.ADC.UI.Web/appsettings.json`) because a conference venue's shared wifi drops connections for far
  longer than a home network does and an attendee walking between rooms should come back to the session state
  they left.

- **A UI-host-local per-IP fixed window CHAINED with a replica-wide concurrency ceiling, both rejecting 429 (except a throttled sign-in page navigation, redirected, below).**
  The two limiters answer different questions, so a request must satisfy both:
  `PartitionedRateLimiter.CreateChained` over a per-client-IP fixed window and a single-partition concurrency
  limiter (`MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`). The per-IP partition key is
  the framework's shared client-address key, so an IPv6 client is one client across its /64 and an
  IPv4-mapped address is unmapped (`MMCA.Common/Source/Build/RateLimiting/ClientAddressKey.cs`; v1.331.0, `MMCA.Common/CHANGELOG.md`). The rejection status is 429, and a fixed-window rejection also
  carries a `Retry-After` header in whole seconds (v1.252.0, `MMCA.Common/CHANGELOG.md`), rounded up,
  stating the time left in the current window rather than the whole window, because each partition is a
  `RemainingWindowFixedWindowRateLimiter` rather than the framework's fixed-window partition (v1.267.0, `MMCA.Common/CHANGELOG.md`). A concurrency rejection has no hint and sends none. The header
  is written by the shared `RetryAfterRejection` wrapper
  (`MMCA.Common/Source/Build/RateLimiting/RetryAfterRejection.cs`, header write), wired. The same
  wrapper carries one exception to the 429: a refused top-level browser GET navigation to an external
  sign-in route (any path with an `/auth/oauth` segment, so the same-origin proxy prefix included, judged by
  the Fetch Metadata headers and else by an HTML `Accept`) is redirected to `/login?error=oauth_throttled`
  (prefixed by `OAuth:UIBaseUrl` when that key is configured, else relative to the refusing host)
  with `Cache-Control: no-store`, so a browser never shows a bare 429 page; fetches and every other path keep
  the 429 (`RetryAfterRejection.cs`; v1.339.0, `MMCA.Common/CHANGELOG.md`). The
  concurrency half queues nothing (`QueueLimit = 0`), so a saturated host sheds load instead of growing
  latency (rationale at `MMCA.Common.UI.Web/Hardening/UiRateLimitingSettings.cs`).
  The Blazor circuit transport (`/_blazor`: negotiate, the circuit WebSocket and its long-polling fallback) is
  the one path held to the per-IP window alone: a circuit WebSocket would hold a concurrency permit for the
  circuit's whole lifetime and starve page loads, so the concurrency half gives that prefix the no-limiter
  partition and open circuits are bounded by `MaxActiveCircuits` instead
  (`MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`).

- **Exemptions are what keep the limiter off the first real visitor rather than off the attacker.** Health and
  liveness probes are exempt, because throttling them turns a traffic spike into a failed probe and a container
  restart; so are the two framework asset roots (`/_framework`, `/_content`), matched on whole segments
  (`MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`, the match). Beyond those
  prefixes, a request is exempt only when the endpoint routing selected for it is a real static asset mapped by
  `MapStaticAssets`, read from its `StaticAssetDescriptor` metadata, since a single page load pulls dozens of
  them and each is served with an ETag for almost nothing. A file extension alone exempts nothing:
  a path such as `/missing.png` that maps to no static asset renders the not-found page and is counted like any
  page route, and proxied API traffic is counted whatever its last segment looks like. The default
  exempt list also carries `/hubs`, mirroring the bypass ADC's Gateway configures
  (`GatewayRateLimiting:BypassPathPrefixes` in `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`; the
  framework's Gateway limiter has no `/hubs` default), so a host that ever fronts a
  SignalR hub on this origin is covered by declaration rather than by accident, and the same hub
  traffic arriving through the proxy is exempt at `{SameOriginApiProxy:PathPrefix}/hubs`, with
  the prefix read through the proxy's own options so the limiter and the proxy cannot disagree (v1.232.0, `MMCA.Common/CHANGELOG.md`). Because these are the kit's defaults, both hosts exempt
  them. `/_blazor` deliberately has no exemption from the per-IP window, because the negotiate endpoint is
  exactly what opens a circuit; it is kept out of the concurrency ceiling only, as above
  (`MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`). An unresolvable client IP **fails open**
  rather than collapsing every unattributable request into one shared bucket, which would throttle an
  in-process `TestServer` to a standstill.

- **Forwarded headers come first, with one framework posture shared by every host.** The composed UI pipeline
  opens with `UseCommonUiForwardedHeaders()`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`), and both UI
  hosts run that pipeline (`MMCA.ADC.UI.Web/Program.cs`, `MMCA.Store.UI.Web/Program.cs`). The method
  is defined in `MMCA.Common.API`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/CommonForwardedHeadersExtensions.cs`, shipped in
  v1.211.0, `MMCA.Common/CHANGELOG.md`). It applies `CommonForwardedHeaders.Create()`: `X-Forwarded-For`,
  `X-Forwarded-Proto` and `X-Forwarded-Host` by default, with the known-proxy and known-network allow-lists
  cleared because cloud ingress reaches the container from addresses in neither default list
  (`.../MMCA.Common.API/Startup/CommonForwardedHeaders.cs`). The service pipeline's
  `ForwardedHeaders` step builds its options from the same factory
  (`.../MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs`), and the Gateway package keeps its
  own dependency-free copy of the same values (`CommonForwardedHeaders.cs`, `MMCA.Common/Source/Hosting/MMCA.Common.Gateway/ForwardedHeadersExtensions.cs`), so all three hosts
  read the scheme, host and client address the same way. That ordering is what makes the partition key below
  the caller's IP rather than the ingress's.

- **Both limiters go in after forwarded headers and before request localization, antiforgery and the component
  endpoints that open a circuit or render a page.** Neither host calls the kit directly: both register through
  the composed `builder.AddMmcaBlazorWebHost(...)` (`MMCA.ADC.UI.Web/Program.cs`,
  `MMCA.Store.UI.Web/Program.cs`) and build their pipeline through `app.UseMmcaBlazorWebPipeline(...)`
  (`MMCA.ADC.UI.Web/Program.cs`, `MMCA.Store.UI.Web/Program.cs`), shipped in v1.289.0
  (`MMCA.Common/CHANGELOG.md`). The registration half calls `AddUiRateLimiting`
  (`MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`), and the pipeline runs, in a fixed order,
  forwarded headers and security headers, response compression outside Development, `UseUiRateLimiting()`,
  then outside Development `UseExceptionHandler` (in Development the head's optional `DevelopmentPipeline`
  callback runs in its place, and ADC's net11.0 head passes none, `MMCA.ADC.UI.Web/Program.cs`),
  `UseStatusCodePagesWithReExecute("/not-found")`, `MapDefaultEndpoints`, `UseHttpsRedirection`, request
  localization, the authenticated no-store header, the cookie session refresh, authentication and
  authorization, and antiforgery after them, because an antiforgery token is bound to the signed-in user. The
  limiter therefore sits ahead of the exception handler and the status-code re-execute in both hosts, so a
  throttled request answers 429 without re-rendering a page; a throttled sign-in page navigation answers the
  redirect described above instead. The circuit ceiling is registered beside it, with the retention half
  applied to `AddInteractiveServerComponents` from the same section so the two numbers cannot drift apart
  (`RetentionFrom`, `AddBoundedBlazorCircuits()`, both through
  `MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitExtensions.cs`).

- **One framework kit, consumed by both hosts, with the same section names and the same shape.** The kit
  ships in `MMCA.Common.UI.Web` from v1.206.0 (`MMCA.Common/CHANGELOG.md`) and binds
  `UiRateLimiting` (`MMCA.Common.UI.Web/Hardening/UiRateLimitingSettings.cs`) and `BlazorCircuitLimits`
  (`MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitSettings.cs`). It ships the limiter **enabled** by
  default with one escape hatch for a load or capacity proof driven from a single runner IP
  (`UiRateLimitingSettings.cs`; the early return that honours it at
  `UiRateLimitingExtensions.cs`), and defaults `MaxActiveCircuits = 200`
  (`BlazorCircuitLimitSettings.cs`) and `GlobalConcurrencyLimit = 200` (`UiRateLimitingSettings.cs`).
  The kit is deliberately separate from the Gateway's limiter even though it is shaped like it, **because
  that limiter, `AddGatewayRateLimiting` in `MMCA.Common.Aspire`'s `MMCA.Common.Aspire.Gateway` namespace, is
  written for a reverse-proxy gateway and a UI host is not a reverse proxy** (`UiRateLimitingSettings.cs`, `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs`).

- **The two hosts tune the kit differently through configuration, and the tuning is the point.** The kit's
  per-IP window defaults to **300 per minute**, set well above a single visitor because an office or
  mobile-carrier NAT presents many visitors as one IP, and its documentation tells a host whose audience sits
  behind one address to raise it (`MMCA.Common.UI.Web/Hardening/UiRateLimitingSettings.cs`, window). Store keeps 300 (`MMCA.Store.UI.Web/appsettings.json`). ADC sets **1200 per minute**, four
  times the storefront's, because on conference day the attendees are physically in one venue behind one NAT
  and present to this limiter as a SINGLE client IP (`MMCA.ADC.UI.Web/appsettings.json`, restated at
  `MMCA.ADC.UI.Web/Program.cs`). A conference-day deployment widens it again: the `conferenceMode`
  parameter overrides the window to **12000 per minute per replica** through the environment
  (`MMCA.ADC/infra/main.bicep`). Every value is also written out explicitly in each host's
  `appsettings.json`, so the deployed posture is stated rather than inherited
  (`MMCA.ADC.UI.Web/appsettings.json`, `MMCA.Store.UI.Web/appsettings.json`).

## Rationale
- **A separate origin is a separate edge.** The Gateway cannot defend a hostname it never receives a request
  for, so the choice was between routing the UI through the Gateway and letting the UI carry its own limiter.
  The host carries it, which leaves the browser's front door as the direct origin it already is
  (`MMCA.Common.UI.Web/Hardening/UiRateLimitingSettings.cs`).
- **A circuit is resident state, so it needs a count and not a rate.** The rate limiter and the circuit ceiling
  bound different resources, and each leaves the other's failure mode open: this is why both exist rather than
  one (`MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitSettings.cs`).
- **`CircuitHandler` is the documented extension point that sees a circuit open and close**, which is why the
  count lives there rather than in middleware or in `CircuitOptions`
  (`MMCA.Common.UI.Web/Hardening/BoundedCircuitHandler.cs`).
- **Throwing is the framework's own refusal vocabulary here.** The circuit does not start, so the prerendered
  page stays on screen without becoming interactive (ASP.NET Core's `CircuitHost` ends the circuit when a
  handler throws). The count is decremented before the throw so a refusal never leaks a permit
  (`OnCircuitOpenedAsync` in `MMCA.Common.UI.Web/Hardening/BoundedCircuitHandler.cs`).
- **The ceilings are abuse ceilings, not capacity plans.** 200 active circuits per replica is derived from the
  container the host runs in (0.25 vCPU / 0.5 GiB, roughly 300 MiB left for circuit state against a MudBlazor
  render tree of a few hundred kilobytes up to about a megabyte), and it sits far above real demand because
  Interactive Auto moves a returning session to the WebAssembly runtime after the first render. The
  instruction that follows from that framing is written next to the number: raise it only together with the
  container's memory (`MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitSettings.cs`). ADC's busiest measured
  conference day peaked near 67 concurrent users, and its UI container scales between one and two replicas by
  default and runs a fixed four under `conferenceMode` (the floor is raised to the ceiling), which also
  doubles the container to 0.5 vCPU / 1 GiB (`MMCA.ADC.UI.Web/appsettings.json`, `MMCA.ADC/infra/main.bicep`,
  the `uiApp` container app).
- **Binding is validated at startup, and the hot path does not pay for it.** Both sections go through
  `ValidateDataAnnotations().ValidateOnStart()`, and the limiter then closes over the already-bound instance
  rather than resolving `IOptions` on every request, precisely because an out-of-range value has already failed
  the start-up validation (`MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`, `MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitExtensions.cs`).

## Trade-offs
- **Both ceilings are per replica, in memory.** The effective allowance is the configured number multiplied by
  the replica count (two at most for ADC's UI by default, a fixed four under `conferenceMode`, `MMCA.ADC/infra/main.bicep`), so two replicas carry an abuse ceiling of 400 circuits and four carry 800,
  against a real peak of well under 100. That is the same trade the Gateway edge limiter's settings document
  and is accepted for the same reason: an edge limiter has to answer in microseconds on every request, and a
  shared counter would put a network round trip in front of the whole site
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingSettings.cs`, `MMCA.Common.UI.Web/Hardening/UiRateLimitingSettings.cs`, `MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitSettings.cs`).
- **One kit moves both hosts at once.** Because the limiter, the circuit ceiling and the forwarded-header
  posture are framework code, a behaviour change reaches both UI hosts together at the lockstep version bump
  (ADR-016). Both hosts also run the same composed pipeline, so the limiter's placement is framework code too
  (`MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`), and the per-host differences are
  configuration values plus the head-specific callbacks the pipeline accepts. The cost is the other side of
  the same coin: a host that needs a different shape, not just a different number, has no local copy to bend
  and must change the framework.
- **A refusal is an exception on a framework contract**, so the diagnostic is a Warning log rather than a typed
  result a caller can branch on (`MMCA.Common.UI.Web/Hardening/BoundedCircuitHandler.cs`). The user-facing
  signal is weak: the page is visible and its plain links are ordinary anchors, but its interactive controls do
  not respond, and nothing says the site is full. The refusal itself reports nothing to the browser. The
  generic unhandled-error bar (`#blazor-error-ui`,
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/Layout/MainLayout.razor`) appears only if the page calls the
  ended circuit again, and the reconnect dialog only if the still-open connection drops first.
- **Fail-open on an unresolvable client IP is a deliberate hole.** A caller the host cannot attribute takes the
  no-limiter partition, which is the right call for an in-process `TestServer` and is a gap if anything else ever
  reaches this host without a remote address (`MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`).
- **The static-asset exemption depends on endpoint routing running first.** A static asset is told apart from
  a page route by the endpoint routing selected, not by the shape of the path, which a `WebApplication`
  resolves ahead of the whole user pipeline because it inserts `UseRouting` first; only a path in the
  static-asset manifest qualifies, so a dotted page route or a missing file is counted
  (`MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`). A host that composed its pipeline
  without that implicit routing step would lose the `StaticAssetDescriptor` exemption for every
  manifest asset outside the exempt prefixes; assets under `/_framework` and `/_content` stay exempt by
  prefix whatever routing does.
- **A per-IP window is the wrong shape for a venue, and is widened rather than replaced.** ADC's fourfold
  default widening buys a margin over one NAT'd venue at the cost of letting a single scripted client burn four
  times as many requests before it is shed, and the conference-day override to 12000 per minute makes that forty
  times the storefront's window for the day (`MMCA.ADC.UI.Web/appsettings.json`, `MMCA.ADC/infra/main.bicep`, `MMCA.Common.UI.Web/Hardening/UiRateLimitingSettings.cs`).

## Revision (2026-09-25): one framework kit, one forwarded-header posture
The hardening kit this record decides now lives once, in `MMCA.Common.UI.Web/Hardening/`, first shipped in
v1.206.0 (`MMCA.Common/CHANGELOG.md`). ADC and Store each import it
(`MMCA.ADC.UI.Web/Program.cs`, `MMCA.Store.UI.Web/Program.cs`) and carry no `Hardening/` folder of their
own, so the settings, the handler and the limiter are one implementation and the hosts differ only in the
configuration values recorded above. Two facts moved with it. The `/hubs` exemption became the kit's default
and so applies to both hosts rather than to ADC alone. And both hosts now adopt forwarded headers through
Common's `UseCommonUiForwardedHeaders()` (v1.211.0), which honours For, Proto and Host with the allow-lists
cleared, the same posture as the service pipeline and the Gateway, where Store's host previously honoured For
and Proto only. Every anchor in this record was repointed to the framework files and to the hosts' current
call sites.

## Revision (2026-10-01): the circuit transport and the circuit count
Two behaviours of the kit changed in v1.213.0 (`MMCA.Common/CHANGELOG.md`), and the Decision above
now states both. First, the chained limiter no longer applies the replica-wide concurrency ceiling to the Blazor
circuit transport: a circuit WebSocket held its concurrency permit for the circuit's whole lifetime, so open
circuits could starve page loads of permits. `/_blazor` now takes the no-limiter partition of the concurrency
half while staying inside the per-IP window, and open circuits are bounded by `MaxActiveCircuits` alone
(`MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`, `MMCA.Common.UI.Web/Hardening/UiRateLimitingSettings.cs`). Second, `BoundedCircuitHandler` tracks the
circuits it admitted and releases a permit only when one of those closes, because the framework also runs the
close callback for a refused circuit, which used to release a permit another circuit held
(`MMCA.Common.UI.Web/Hardening/BoundedCircuitHandler.cs`). The rest of the decision and its
rationale stand. The `UiRateLimitingExtensions.cs`, `BoundedCircuitHandler.cs`, `UiRateLimitingSettings.cs`,
Store `appsettings.json`, CHANGELOG and `main.bicep` citations in the Context, Decision, Rationale and Trade-offs sections were refreshed to current
lines.

## Revision (2026-10-06): the proxy prefix and conference mode
- The extension-bearing-path exemption now applies only outside the same-origin API proxy prefix, and proxied
  hub traffic is exempt at `{SameOriginApiProxy:PathPrefix}/hubs` rather than at a literal path, both since
  v1.232.0 (`MMCA.Common/CHANGELOG.md`, `MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`),
  which both consumers pin (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`).
  The Decision exemptions bullet and the Trade-offs heuristic bullet now say so.
- ADC's two-replica, 0.25 vCPU / 0.5 GiB and 1200-per-minute figures are the default deployment only: under
  `conferenceMode` the UI container runs up to four replicas at 0.5 vCPU / 1 GiB and the per-IP window is
  12000 per minute per replica (`MMCA.ADC/infra/main.bicep`). Context, Decision, Rationale and
  Trade-offs now state both postures.
- The v1.213.0 entries the 2026-10-01 Revision cites now sit at `MMCA.Common/CHANGELOG.md`, and the
  v1.206.0 kit entry the 2026-09-25 Revision cites at `MMCA.Common/CHANGELOG.md`.
- Every `path:line` anchor in the live sections was re-verified against current source and repointed.

## Revision (2026-10-07)
Re-verified against current source. The three layers, their defaults, the `/_blazor` carve-out, the
proxy-prefix exemption rules and both hosts' configuration are unchanged, and both consumers pin
`MMCA.Common.UI.Web` 1.233.0 (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`). Two
statements moved (items 1 and 2).

1. Under `conferenceMode` ADC's UI container does not scale up to four replicas: its floor is raised to the
   ceiling, so it runs a fixed four (`MMCA.ADC/infra/main.bicep`, ceiling defined). By
   default it scales between one and two. The Rationale and Trade-offs now say so.
2. The UI hosts do not join the [ADR-079](079-shared-http-middleware-pipeline.md) pipeline: that record scopes
   itself to REST and gRPC service hosts, and the UI hosts hand-compose their own, reusing two of its pieces
   through public methods: the forwarded-headers posture (`MMCA.ADC.UI.Web/Program.cs`, `MMCA.Store.UI.Web/Program.cs`) and the request-localization half (`MMCA.ADC.UI.Web/Program.cs`, `MMCA.Store.UI.Web/Program.cs`). `UseUiRateLimiting()` sits in the hand-composed pipeline
   (`MMCA.ADC.UI.Web/Program.cs`). The Related entry now says so.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The three layers, their defaults, both hosts' configuration and ADC's
`conferenceMode` posture (a fixed four UI replicas at 0.5 vCPU / 1 GiB, one to two at 0.25 vCPU / 0.5 GiB by
default, and the 12000-per-minute window) are unchanged; both consumers now pin `MMCA.Common.UI.Web` 1.250.0
(`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`).

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The three layers, their defaults, the `/_blazor` carve-out, the
proxy-prefix exemption rules, both hosts' configuration and ADC's `conferenceMode` posture are unchanged; both
consumers now pin `MMCA.Common.UI.Web` 1.260.0 (`MMCA.ADC/Directory.Packages.props`,
`MMCA.Store/Directory.Packages.props`); the cited UI host and framework source is unchanged between v1.260.0
and v1.261.0. Two statements moved (items 1 and 2). The Trade-offs bullet on one kit moving both hosts now
names the limiter placement as a per-host difference alongside configuration.

1. A rejection from the per-IP fixed window now carries a `Retry-After` header in whole seconds; a
   concurrency rejection has no retry hint and sends none
   (`MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`, wired; v1.252.0, `MMCA.Common/CHANGELOG.md`). The Decision's chained-limiter bullet now says so.
2. The two hosts do not place the limiter at the same point. ADC's `UseUiRateLimiting()` runs before
   `UseExceptionHandler`, `UseStatusCodePagesWithReExecute("/not-found")`, `MapDefaultEndpoints` and
   `UseHttpsRedirection` (`MMCA.ADC.UI.Web/Program.cs`, those); Store's runs after all four
   (`MMCA.Store.UI.Web/Program.cs`, limiter), so Store's status-code re-execute
   middleware wraps the limiter's 429. Both still sit after forwarded headers and before request localization
   and the component endpoints. The Decision's placement bullet now states both orders instead of one shared
   placement.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The three layers, their defaults, the `/_blazor` carve-out, the
proxy-prefix exemption rules, both hosts' configuration values, both hosts' limiter placement (before the
error-handling middleware in ADC, after it in Store) and ADC's `conferenceMode` posture are unchanged; both
consumers now pin `MMCA.Common.UI.Web` 1.265.1 (`MMCA.ADC/Directory.Packages.props`,
`MMCA.Store/Directory.Packages.props`), and no commit since v1.260.0 touches the cited `Hardening/` kit or
forwarded-headers files.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The three layers, their defaults, the `/_blazor` carve-out, the proxied
hub exemption, both hosts' configuration values and ADC's `conferenceMode` posture are unchanged; both
consumers now pin `MMCA.Common.UI.Web` 1.315.0 (`MMCA.ADC/Directory.Packages.props`,
`MMCA.Store/Directory.Packages.props`). Three statements moved (items 1 to 3).

1. Neither UI host composes its own registration or pipeline any longer. Both call the composed
   `builder.AddMmcaBlazorWebHost(...)` (`MMCA.ADC.UI.Web/Program.cs`, `MMCA.Store.UI.Web/Program.cs`) and
   `app.UseMmcaBlazorWebPipeline(...)` (`MMCA.ADC.UI.Web/Program.cs`, `MMCA.Store.UI.Web/Program.cs`),
   shipped in v1.289.0 (`MMCA.Common/CHANGELOG.md`), which register `RetentionFrom`,
   `AddBoundedBlazorCircuits` and `AddUiRateLimiting`
   (`MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`) and run forwarded headers, the limiter and
   request localization. The Decision's forwarded-headers and placement bullets, the
   Trade-offs bullet on one kit, and the Related entry for ADR-079 now say so; the UI host still does not join
   the ADR-079 service pipeline.
2. The two hosts no longer place the limiter at different points: the composed pipeline runs
   `UseUiRateLimiting()` before `UseExceptionHandler`, the `/not-found` status-code re-execute,
   `MapDefaultEndpoints` and `UseHttpsRedirection` (`BlazorWebHostExtensions.cs`) in both, so a
   throttled request answers 429 without a re-rendered page in Store as well as ADC. This replaces
   the 2026-10-26 Revision's item 2.
3. The extension-bearing-path exemption is gone. A request is exempt by prefix (`/health`, `/alive`, `/_framework`, `/_content`, `/hubs`, plus `{SameOriginApiProxy:PathPrefix}/hubs`; `MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`) or when its matched endpoint carries
   `StaticAssetDescriptor` metadata, and a file extension alone exempts nothing. The
   Decision's exemptions bullet now says so, and the Trade-offs bullet on the extension heuristic is replaced by
   one on the static-asset rule's dependence on endpoint routing.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The three layers, their defaults (`PermitLimit` 300, `WindowSeconds` 60,
`GlobalConcurrencyLimit` 200, `MaxActiveCircuits` 200), the `/_blazor` carve-out, the prefix and static-asset
exemptions, fail-open, both hosts' registration through the composed head and ADC's `conferenceMode` posture
are unchanged; both consumers now pin `MMCA.Common.UI.Web` 1.338.0 (`MMCA.ADC/Directory.Packages.props`,
`MMCA.Store/Directory.Packages.props`). Four statements moved (items 1 to 4).

1. The per-IP partition key is the framework's shared client-address key: an IPv6 client is one client
   across its /64 and an IPv4-mapped address is unmapped
   (`MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`, `MMCA.Common/Source/Build/RateLimiting/ClientAddressKey.cs`; v1.331.0, `MMCA.Common/CHANGELOG.md`).
   The Decision's chained-limiter bullet now says so.
2. Each per-IP partition is a `RemainingWindowFixedWindowRateLimiter`, so a fixed-window 429's `Retry-After`
   states the seconds left in the current window, rounded up, rather than the whole window
   (`UiRateLimitingExtensions.cs`; v1.267.0, `MMCA.Common/CHANGELOG.md`). The header is written
   by the shared `RetryAfterRejection` wrapper, linked into every package that registers a limiter
   (`MMCA.Common/Source/Build/RateLimiting/RetryAfterRejection.cs`), wired at
   `UiRateLimitingExtensions.cs`; a concurrency rejection still sends none. The Decision's chained-limiter
   bullet now says so.
3. In the composed pipeline antiforgery runs after the authenticated no-store header, the cookie session
   refresh, authentication and authorization, because an antiforgery token is bound to the signed-in user
   (`MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`). The limiter still precedes it
   and every other step after the security headers. The Decision's placement bullet now says so.
4. The Gateway limiter the kit is kept separate from is `AddGatewayRateLimiting` in `MMCA.Common.Aspire`
   (namespace `MMCA.Common.Aspire.Gateway`; `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs`); the
   settings documentation states the reason as that limiter being written for a reverse-proxy gateway
   (`MMCA.Common.UI.Web/Hardening/UiRateLimitingSettings.cs`). The Decision's one-kit bullet now names
   it, and the per-replica trade-off now names that limiter's settings as the place the trade is documented
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingSettings.cs`).
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The three layers, their defaults, the `/_blazor` carve-out, the prefix and
static-asset exemptions, fail-open, both hosts' registration through the composed head and ADC's
`conferenceMode` posture are unchanged; the rejection status is still 429
(`MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`, wrapper wired), and both consumers now pin
`MMCA.Common.UI.Web` 1.341.0 (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`). One
statement moved (item 1).

1. The shared `RetryAfterRejection` wrapper does more than write `Retry-After`. Because the UI limiter
   counts proxied API traffic, a refused top-level browser GET navigation to any path with an `/auth/oauth`
   segment, the same-origin proxy prefix included, is redirected to `/login?error=oauth_throttled`
   (prefixed by `OAuth:UIBaseUrl` when configured) with `Cache-Control: no-store` instead of answering 429; fetches and every other path keep the 429
   (`MMCA.Common/Source/Build/RateLimiting/RetryAfterRejection.cs`, navigation test, redirect target; v1.339.0, `MMCA.Common/CHANGELOG.md`). The Decision's chained-limiter
   bullet now says so.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The three layers, their defaults, the `/_blazor` carve-out, the prefix and
static-asset exemptions, fail-open, the sign-in redirect, both hosts' configuration values and ADC's
`conferenceMode` posture are unchanged, and both consumers now pin `MMCA.Common.UI.Web` 1.346.0
(`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`). One statement moved (item 1).

1. Outside Development the composed pipeline runs `UseResponseCompression` between the security headers and
   `UseUiRateLimiting()` (`MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`, registered; v1.346.0, `MMCA.Common/CHANGELOG.md`), so rendered pages, the `/Error` page and the
   `/not-found` re-execute are compressed. The limiter still runs ahead of the
   exception handler and the status-code re-execute. The Decision's placement bullet now says so, and
   Related names the compression registration shared with the service hosts.
2. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The three layers, their defaults, the `/_blazor` carve-out, the exemption
rules, the refusal by exception and the permit accounting are unchanged, and both consumers now pin
`MMCA.Common.UI.Web` 1.364.0 (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`).
Three statements are corrected (items 1 to 3).

1. The refusal of a circuit does not itself show the Blazor reconnect dialog, or any other message. The circuit
   does not start, so the prerendered page stays non-interactive, and ASP.NET Core marks the circuit's client
   disconnected before it would send the error, so no `JS.Error` reaches the browser. Two later events can
   show something. If the page calls the ended circuit again, the server answers with `JS.Error`, and Blazor
   shows the unhandled-error bar, `#blazor-error-ui`, whose text `MMCA.Common.UI` owns
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Layout/MainLayout.razor`), and skips the reconnect handler.
   If the still-open connection drops first, the reconnect dialog both hosts render does appear
   (`<ReconnectModal />`, `MMCA.ADC.UI.Web/Components/App.razor`, `MMCA.Store.UI.Web/Components/App.razor`).
   This comes from reading the ASP.NET Core code, not from a run at the ceiling. The Rationale bullet on
   throwing and the Trade-offs bullet on the refusal now say so.
2. Not every page load opens a Server circuit. Under Interactive Auto a returning visitor's session runs on
   WebAssembly and holds none (`MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitSettings.cs`,
   `MaxActiveCircuits`). The case for the ceiling stands, because a scripted client can keep opening circuits.
   The Context now says so.
3. `/hubs` is not a default of the framework's Gateway limiter: `GatewayRateLimitingSettings.BypassPathPrefixes`
   is empty by default (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingSettings.cs`),
   ADC's Gateway configures `/hubs` (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`) and Store's
   configures `/Payments` (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`). The Decision's
   exemptions bullet now names ADC's Gateway.

## Related
[ADR-019](019-rate-limiting.md) (the layered rate-limiting posture this adds a layer to),
[ADR-088](088-gateway-edge-responsibilities.md) (the Gateway edge whose limiter this host is outside of, and
which ADC's head comments name directly at `MMCA.ADC.UI.Web/Program.cs`),
[ADR-056](056-blazor-render-mode-strategy.md) (the Interactive Auto
strategy that makes a first render a Server circuit and a returning session a WebAssembly one, which is what
makes the ceiling both necessary and generous), [ADR-079](079-shared-http-middleware-pipeline.md) (the shared
service pipeline the UI hosts deliberately do not call: the composed UI pipeline reuses two pieces of it
through public methods, its forwarded-headers posture and its request-localization half
(`MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`), and shares the service hosts' response
compression registration, `AddCommonResponseCompression()`, while placing the stock
`UseResponseCompression` itself; this middleware sits in that composed
pipeline after forwarded headers and before the component endpoints),
[ADR-016](016-lockstep-versioning-masstransit-pin.md) (the lockstep bump that moves both hosts onto a kit change together).
