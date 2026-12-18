# ADR-082: Two-Tier Cross-Origin Posture: Allow-Listed Service Policies, an Any-Header Gateway Policy

## Status
Accepted (2026-08-14). Revised 2026-10-07: anchors refreshed after the v1.233.0 release. Revised 2026-10-21: the ADC and Store browser clients now send API traffic through the UI host's same-origin proxy (ADR-131), whose own deny-all cross-origin gate replaces the "no UI API surface" statement; anchors refreshed. Revised 2026-10-26: anchors refreshed after the host, Bicep and pipeline-extension lines shifted. Revised 2026-10-28: anchors refreshed after the host and Bicep lines shifted again. Revised 2026-11-23: the service hosts now reach `AddCommonCors` and `UseCommonMiddlewarePipeline()` through the MMCA.Common.ServiceHost package and the UI heads reach the same-origin proxy through the UI.Web host package, the service header allow-list is recorded as a fixed four that omits headers the framework reads, the unsupported SignalR load-bearing claim is withdrawn, and anchors are refreshed. Revised 2026-12-06: anchors refreshed after the framework pipeline, service-host, UI host, proxy and Bicep lines shifted. Revised 2026-12-08: anchors refreshed after the framework pipeline builder and ADC gateway Bicep lines shifted, and the step-order test range now includes its assertion. Revised 2026-12-18: the Key Vault path for the gateway allow-list is recorded on both gateways rather than Store only, the test trade-off is narrowed to the headers the two policies emit, Related no longer places the security headers in the service pipelines or calls the ADR-070 omission deliberate, and anchors are refreshed.

## Context
Both deployed applications put a YARP gateway in front of per-module service hosts (ADR-008), and
clients reach the gateway origin while the services answer on their own internal origins. MAUI
clients call the gateway directly. On ADC and Store the WebAssembly client sends its API and hub
traffic to the UI host's same-origin proxy instead (ADR-131), which forwards it server-side, so the
browser itself reaches the gateway only for full-page navigations such as the external sign-in
challenge (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Settings/ApiSettings.cs:27-39`).
That makes CORS an edge decision taken in **two different kinds of host**: a
service host that owns controllers and therefore knows exactly which headers and methods its API
accepts, and a reverse proxy that owns no API surface at all and has to relay whatever a client
sends to the service behind it.

Those two hosts cannot run the same policy. A proxy that allow-lists headers would have to
enumerate every header any fronted service will ever accept, and would break the next endpoint that
introduces one. A service host that allowed any header would be giving away precision it actually
has.

CORS already appears in the record twice, but only in passing: ADR-008 lists it as gateway
middleware and as a reason the gateway exists
(`Website/docs-src/adr/008-service-extraction-topology.md:88`, `:137`), and ADR-058 pins its test
hosts to Production so the restrictive branch is the one under test
(`Website/docs-src/adr/058-runtime-conformance-suites-as-a-package.md:90-93`). Its edge siblings
each have their own record: ADR-023 for the security-response headers and ADR-019 for rate limiting
and the forwarded-header trust that feeds it. This ADR records the posture itself.

## Decision
Ship **two** cross-origin policies from the framework: an allow-listed one for service hosts and a
deliberately broader one for gateways.

- **Service hosts register two named policies from one call.** `AddCommonCors(IConfiguration)`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.cs:140`)
  adds `_allowSpecificOrigins` (`:27`, `:144`) and `_allowAll` (`:30`, `:153`). Neither is the
  default policy, so nothing applies until the pipeline names one.
- **The service policy allow-lists origins, headers and methods, and allows credentials.** Origins
  come from `Cors:AllowedOrigins` (`:146`), headers are a fixed four (`Content-Type`,
  `Authorization`, `x-signalr-user-agent`, `x-requested-with`, `:148`), methods are five explicit
  verbs (`GET`, `POST`, `PUT`, `DELETE`, `PATCH`, `:149`), and `AllowCredentials()` (`:150`) is
  what lets cookie and bearer traffic cross. The four are not every header the framework reads:
  the `api-version` versioning header (`:48`), `Idempotency-Key`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Http/IdempotencyHeaders.cs:19`) and `If-Match`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Http/ConcurrencyETag.cs:27`) are absent, so a
  cross-origin browser call that sends one of them fails preflight against this policy. No
  first-party browser call depends on the list today, because the ADC and Store WebAssembly clients
  send API and hub traffic through the same-origin proxy (Context), and no ADC, Store or Helpdesk
  source names `x-signalr-user-agent` any longer.
- **The environment picks between the two policies in the shared middleware pipeline, not at
  registration.** The selection is one named step of the ADR-079 pipeline: the `Cors` step calls
  `app.UseCors(...)` with `CorsPolicyAllowAll` when `app.Environment.IsDevelopment()` and
  `CorsPolicyAllowSpecificOrigins` otherwise
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs:89-93`),
  seeded by `CreateDefault()` (`:32`) after the `Routing` step (`:79-81`) and before
  `Authentication` (`:95-97`). Hosts reach it through `UseCommonMiddlewarePipeline()`
  (`WebApplicationExtensions.cs:28`, `:40`), which delegates to that builder (`:164`, `:166`).
  Registration stays environment-agnostic; one step decides the posture.
- **The gateway gets a different policy, and it is the default policy.**
  `AddCommonGatewayCors(IConfiguration, IHostEnvironment)`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/GatewayCorsExtensions.cs:24`) lives in the Aspire
  hosting package, not in the API package, and calls `AddDefaultPolicy` (`:37`, `:48`) so a gateway
  pairs it with a bare `app.UseCors()`.
- **The gateway policy restricts origins only.** Outside Development it is
  `WithOrigins(Cors:AllowedOrigins).AllowAnyHeader().AllowAnyMethod().AllowCredentials()`
  (`GatewayCorsExtensions.cs:45-52`). A reverse proxy must pass arbitrary client headers through to
  the services it fronts, so origin is the one axis it can still constrain while keeping credentials
  flowing.
- **Both tiers carry a Development-only allow-any-origin branch behind an S5122 suppression.** The
  service `_allowAll` policy is `AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod()` under
  `#pragma warning disable S5122` whose comment points at the `Cors` step of
  `MiddlewarePipelineBuilder.CreateDefault` as the place that gates it
  (`WebApplicationBuilderExtensions.cs:152-157`; the gating step itself is
  `MiddlewarePipelineBuilder.cs:89-93`); the gateway's Development branch is the same shape
  under the same suppression (`GatewayCorsExtensions.cs:34-41`), selected by `environment
  .IsDevelopment()` at registration time because the gateway has only one policy slot.
- **Allowed origins are configuration, empty by default, filled at deploy time.** Every host ships
  `"Cors": { "AllowedOrigins": [] }`
  (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:18-19`,
  `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:13-14`,
  `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json:10-11`,
  `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json:21-22`), and Bicep injects the
  real value into the gateway container of both applications as
  `Cors__AllowedOrigins__0`, pointing at the UI container app's FQDN
  (`MMCA.ADC/infra/main.bicep:3573`, `MMCA.Store/infra/main.bicep:2973`). With the ADC and Store
  WebAssembly clients routed through the same-origin proxy (Context), no first-party browser fetch
  to the gateway remains, so that allow-listed UI origin now governs no cross-origin browser call
  from the UI; the grant stays in place for any client that still calls the gateway from that
  origin. On both gateways the same key can
  also arrive from Key Vault as `Cors--AllowedOrigins--0`, which is one reason the vault provider is
  registered before anything reads configuration: the allow-list binds eagerly
  (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:66-74`, `:75`;
  `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:58-66`, `:67`). The provider does nothing
  without a `KeyVault:Uri`, which Bicep gives both gateways unless `usePerAppIdentities` is set
  (`MMCA.ADC/infra/main.bicep:3589`; `MMCA.Store/infra/main.bicep:2336-2339`, `:2971`).
- **Adoption is complete on both tiers.** The seven ADC and Store service hosts get both calls from
  the MMCA.Common.ServiceHost package rather than their own `Program.cs`: `AddMmcaServiceHost` runs
  `AddCommonCors` unconditionally
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:108`) and
  `UseMmcaServiceHostAsync` runs `UseCommonMiddlewarePipeline()` so the selection above applies
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs:59` with
  the MiniProfiler insertion, `:63` without).
  Every service host calls that pair (`AddMmcaServiceHost` / `UseMmcaServiceHostAsync` at
  `MMCA.ADC.Identity.Service/Program.cs:76`, `:300`; `MMCA.ADC.Conference.Service/Program.cs:88`,
  `:384`; `MMCA.ADC.Engagement.Service/Program.cs:59`, `:255`;
  `MMCA.ADC.Notification.Service/Program.cs:58`, `:152`; `MMCA.Store.Catalog.Service/Program.cs:33`,
  `:120`; `MMCA.Store.Identity.Service/Program.cs:38`, `:142`;
  `MMCA.Store.Sales.Service/Program.cs:54`, `:169`). The Helpdesk reference host is the one host
  that still makes both calls itself (`AddCommonCors` at
  `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:40`, `UseCommonMiddlewarePipeline()` at
  `:163`). Both gateways call `AddCommonGatewayCors` and the bare `app.UseCors()`
  (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:140`, `:196`;
  `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:87`, `:182`).

The Blazor UI hosts register neither call, and no UI host runs the CORS middleware. The ADC and
Store UI.Web hosts do expose an API surface, the same-origin proxy of ADR-131
(registered by `AddCommonSameOriginApiProxy` inside `AddMmcaBlazorWebHost` and mapped by
`MapCommonSameOriginApiProxy` inside `UseMmcaBlazorWebPipeline`,
`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:142`, `:228`;
the heads call those two at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:27`, `:120`,
`:122` and `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:30`, `:86`), but it carries its own
deny-all cross-origin posture outside the CORS middleware: a foreign `Origin` or `Sec-Fetch-Site` gets 403, and `OPTIONS`
is answered locally with 204, no CORS grant and no forwarding, so no preflight ever reaches the
gateway and the gateway policy never decides whether a proxied request may proceed
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyEndpoint.cs:256-272`).
Other proxied requests still pass through the gateway's `app.UseCors()`: the proxy's request
transform starts from YARP's default header copy and, besides rewriting the request URI and
clearing `Accept-Encoding` on the token-issuing and view-as responses it rewrites, changes only
`Authorization`, the CSRF header and the session cookies
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginProxyTransformer.cs:72`,
`:77`, `:79-81`, `:83-87`), so a browser `Origin` naming the UI host is forwarded and matches the allow-listed UI
FQDN; the resulting `Access-Control-*` response headers go to the proxy, not to a browser deciding
on them. Helpdesk's UI host does not adopt the proxy.

## Rationale
- **A proxy cannot allow-list what it does not own.** The gateway has no controllers and no
  knowledge of which headers the fronted services accept, so a header allow-list there would be a
  guess that silently breaks the next endpoint. Origin is the axis the proxy genuinely knows, and
  restricting it is what keeps `AllowCredentials()` meaningful.
- **A service host can be precise, so it is.** Four headers and five methods is a real reduction of
  the preflight-accepted surface, and it costs nothing where the API surface is known.
- **Named versus default policy follows from the count.** The service tier needs two policies, so
  they must be named and selected explicitly; the gateway needs one, so the default policy plus a
  bare `UseCors()` is the smaller thing to get wrong.
- **Deciding in the pipeline keeps registration environment-free.** `AddCommonCors` takes no
  `IHostEnvironment` and no host passes one: the single decision point lives beside the other
  ordering decisions in `UseCommonMiddlewarePipeline`, where ADR-019's rate limiter and the auth
  middleware are also placed.
- **Credentials forbid a wildcard origin.** Any policy that allows credentials has to enumerate
  origins, which is exactly why both production branches read `Cors:AllowedOrigins` and only the
  Development branches use `AllowAnyOrigin()` (which drops credentials with it).

## Trade-offs
- **The gateway policy is broad on two of three axes.** Any header and any method are accepted for
  an allow-listed origin. The origin list is the only lever there, so a mistake in
  `Cors:AllowedOrigins` on a gateway is a bigger mistake than the same error on a service host.
- **The allow-any-origin branch ships in production binaries.** Both tiers keep a policy that
  allows every origin and gate it solely on `IHostEnvironment.IsDevelopment()`. Anything that boots
  one of these hosts with `ASPNETCORE_ENVIRONMENT=Development` on a reachable network gets the open
  policy, and the S5122 suppressions
  (`WebApplicationBuilderExtensions.cs:152`, `GatewayCorsExtensions.cs:36`) mean the analyzer will
  not say so again. The compensating control is ADR-058's `ProductionHostApplicationFactory`, which
  pins `UseEnvironment("Production")` so conformance runs exercise the restrictive branch.
- **The service allow-list is a framework edit, not a host setting.** Headers and methods are
  hardcoded in `AddCommonCors` (`:148-149`), so a service that needs a sixth verb or a fifth header
  needs an MMCA.Common change and a lockstep version bump (ADR-016), not an appsettings entry. That
  is the deliberate direction of the trade (precision over per-host configurability), but it does
  make the cheap change the expensive one.
- **Origins are a deploy-time responsibility with no startup validation.** `Cors:AllowedOrigins` is
  read with a raw `configuration.GetSection(...).Get<string[]>() ?? []` in both registrations
  (`WebApplicationBuilderExtensions.cs:146`, `GatewayCorsExtensions.cs:45-47`); there is no options
  class, no `ValidateOnStart`, and no entry in the fail-fast configuration contract (ADR-070). A
  host deployed without the value starts happily and fails closed at the first cross-origin request,
  which is the safe direction but shows up as a browser console error rather than a boot failure.
- **Nothing asserts the `Access-Control-*` headers either policy emits.** The tests assert the registered policy
  objects (origins, credentials, the allow-all shape, and fail-closed with no configured origins:
  `MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Startup/WebApplicationBuilderExtensionsTests.cs:235-358`
  for the service tier, none of which asserts the header or method allow-list,
  `MMCA.Common/Tests/Hosting/MMCA.Common.Aspire.Tests/Gateway/GatewayCorsExtensionsTests.cs:22`, `:36`,
  `:46` for the gateway), not a real preflight response. The only tests that send `OPTIONS` and check those
  headers are the same-origin proxy's, which assert that no grant is returned
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Web.Tests/SameOriginProxy/SameOriginApiProxyOriginTests.cs:235-236`,
  `:251`) and touch neither policy. For service hosts the position of `UseCors`
  is still pinned, by the shared pipeline's step-order test
  (`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Startup/Pipeline/MiddlewarePipelineBuilderTests.cs:14-40`,
  `Cors` between `Routing` and `Authentication`); the gateways' hand-written `app.UseCors()` has no
  such guard, so an ordering regression there would not be caught by a test.

## Revision (2026-10-01)
No decision changed. Citations were re-anchored to the current source: `AddCommonCors` and its
policy lines (`WebApplicationBuilderExtensions.cs:124-141`), the pipeline `Cors` step
(`MiddlewarePipelineBuilder.cs:97-101`) and its delegation (`WebApplicationExtensions.cs:168`,
`:170`), every host call site, the gateway Bicep entries, and the ADR-008 and ADR-058 cross-references.
Two statements were corrected: the S5122 comment names `UseCommonMiddlewarePipeline` rather than the
gating line (`WebApplicationBuilderExtensions.cs:136`), and the test trade-off now credits the gateway
policy suite (`GatewayCorsExtensionsTests.cs:22`) and the step-order test that pins `UseCors` for
service hosts (`MiddlewarePipelineBuilderTests.cs:14-39`), leaving the ordering gap on the gateways only.

## Revision (2026-10-06)
- No content changed: the two-tier posture, both policies, the environment selection step, the call-site adoption and the test coverage all still hold as written.
- Anchors were re-verified against current source and moved where the code shifted: the `AddCommonCors` policy lines (`WebApplicationBuilderExtensions.cs:132`, `:144-149`), the pipeline delegation (`WebApplicationExtensions.cs:170`, `:172`), the gateway Bicep entries, every host call site, the ADC gateway CORS lines, the service-tier test range (`WebApplicationBuilderExtensionsTests.cs:210-334`) and the ADR-008 cross-reference (`:95`).

## Revision (2026-10-07)
Re-verified against current source. The two-tier posture, both policies, the environment selection
step, the deploy-time origin injection and the adoption on all eight service-tier hosts and both
gateways are unchanged; only three anchors moved after the v1.233.0 release.

1. Anchors re-verified against current source: the ADC gateway Bicep entry for
   `Cors__AllowedOrigins__0` (`MMCA.ADC/infra/main.bicep:2462`; Store unchanged at
   `MMCA.Store/infra/main.bicep:1937`) and the `UseCommonMiddlewarePipeline()` calls in
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:448` and
   `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:325`.

## Revision (2026-10-21)
Re-verified against current source. The two tiers, both policies, the environment selection step,
the deploy-time origin injection and adoption on all eight service-tier hosts and both gateways are
unchanged. What moved is who calls the gateway from a browser, and the UI hosts' API surface.

1. The ADC and Store WebAssembly clients send API and hub traffic to the UI host's
   `SameOriginApiEndpoint` rather than the gateway
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Settings/ApiSettings.cs:21-33`;
   `SameOriginProxyTokenRefresher` at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/Program.cs:49`
   and `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web.Client/Program.cs:46`). MAUI and the external
   sign-in navigation still reach the gateway origin; Context now says so.
2. The UI hosts are no longer free of an API surface: the same-origin proxy (ADR-131) is registered
   at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:161`, `:284` and
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:153`, `:262`. It refuses a foreign
   origin with 403 and answers `OPTIONS` locally with 204 and no CORS grant
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyEndpoint.cs:247-260`),
   a deny-all posture outside the CORS middleware. Only preflight stops there: other proxied
   requests keep the browser `Origin` through YARP's default header copy
   (`SameOriginProxyTransformer.cs:53`, `:60-62`) and so still meet the gateway's `app.UseCors()`.
   The Decision paragraph replacing "no third tier" records this; Related now cites ADR-131.
3. The gateway's `Cors__AllowedOrigins__0` injection is unchanged, but with the ADC and Store
   WebAssembly clients on the proxy no first-party browser fetch to the gateway remains, so the
   UI-origin grant no longer governs a cross-origin browser call from the UI. The Decision bullet
   on allowed origins now says so.
4. Anchors re-verified against current source: the gateway Bicep entries
   (`MMCA.ADC/infra/main.bicep:2618`, `MMCA.Store/infra/main.bicep:2031`), `AddCommonCors` in
   `MMCA.ADC.Identity.Service/Program.cs:154`, `MMCA.ADC.Conference.Service/Program.cs:219`,
   `MMCA.Store.Identity.Service/Program.cs:134`, `MMCA.Store.Sales.Service/Program.cs:147`, and
   `UseCommonMiddlewarePipeline()` in `MMCA.ADC.Identity.Service/Program.cs:361`,
   `MMCA.ADC.Conference.Service/Program.cs:450`, `MMCA.ADC.Engagement.Service/Program.cs:326`,
   `MMCA.ADC.Notification.Service/Program.cs:270`, `MMCA.Store.Identity.Service/Program.cs:307`,
   `MMCA.Store.Sales.Service/Program.cs:309`.

## Revision (2026-10-26)
Re-verified against current source. The two tiers, both policies, the environment selection step,
the deploy-time origin injection, the Store Key Vault ordering, adoption on all eight service-tier
hosts and both gateways, and the UI hosts' proxy-only API surface (no `AddCommonCors` or `UseCors`
in either UI.Web host) are unchanged; only anchors moved.

1. Anchors re-verified against current source: the `UseCommonMiddlewarePipeline` overloads
   (`WebApplicationExtensions.cs:49`, `:61`) and their delegation (`ApplyPipeline` at `:171`,
   `CreateDefault()` at `:173`); the SignalR header comment
   (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs:140-141`); the gateway Bicep
   entries (`MMCA.ADC/infra/main.bicep:2654`, `MMCA.Store/infra/main.bicep:2037`); the Store gateway
   Key Vault comment and call (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:55-63`,
   `:64`); `AddCommonCors` in `MMCA.ADC.Identity.Service/Program.cs:160`,
   `MMCA.ADC.Conference.Service/Program.cs:225`, `MMCA.ADC.Engagement.Service/Program.cs:155`,
   `MMCA.ADC.Notification.Service/Program.cs:144`, `MMCA.Store.Catalog.Service/Program.cs:145`,
   `MMCA.Store.Identity.Service/Program.cs:140`, `MMCA.Store.Sales.Service/Program.cs:153`;
   `UseCommonMiddlewarePipeline()` in `MMCA.ADC.Identity.Service/Program.cs:372`,
   `MMCA.ADC.Conference.Service/Program.cs:461`, `MMCA.ADC.Engagement.Service/Program.cs:337`,
   `MMCA.ADC.Notification.Service/Program.cs:281`, `MMCA.Store.Catalog.Service/Program.cs:331`,
   `MMCA.Store.Identity.Service/Program.cs:318`, `MMCA.Store.Sales.Service/Program.cs:320` (Helpdesk
   unchanged at `:34` and `:149`); the gateway CORS calls
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:131`, `:179`;
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:83`, `:168`); the same-origin proxy
   registration and mapping (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:167`, `:290`;
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:159`, `:268`); and the ADR-008
   (`:71`, `:101`) and ADR-058 (`:82-84`) cross-references.

## Revision (2026-10-28)
Re-verified against current source. The two tiers, both policies, the environment selection step,
the deploy-time origin injection, the Store Key Vault ordering, adoption on all eight service-tier
hosts and both gateways, and the UI hosts' proxy-only API surface are unchanged; only anchors moved.

1. Anchors re-verified against current source: the gateway Bicep entries for
   `Cors__AllowedOrigins__0` (`MMCA.ADC/infra/main.bicep:2651`, `MMCA.Store/infra/main.bicep:2038`);
   the Store gateway Key Vault comment and call
   (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:58-66`, `:67`) and its CORS calls
   (`AddCommonGatewayCors` at `:86`, `app.UseCors()` at `:172`); `AddCommonCors` in
   `MMCA.ADC.Identity.Service/Program.cs:161`; `UseCommonMiddlewarePipeline()` in
   `MMCA.ADC.Identity.Service/Program.cs:373` and `MMCA.ADC.Engagement.Service/Program.cs:338`
   (the other six call sites unchanged); and the same-origin proxy registration and mapping
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:168`, `:291`;
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:160`, `:269`).

## Revision (2026-11-23)
Re-verified against current source. The two tiers, both policies and their shapes, the environment
selection step, the deploy-time origin injection, the Store Key Vault ordering and the UI hosts'
proxy-only API surface are unchanged. What moved is where the service hosts and UI heads make the
calls, and two statements about the service header allow-list did not hold.

1. The seven ADC and Store service hosts no longer call `AddCommonCors` or
   `UseCommonMiddlewarePipeline()` in their own `Program.cs`. `AddMmcaServiceHost` makes the first
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:106`) and
   `UseMmcaServiceHostAsync` the second
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs:56`),
   and each service host calls that pair (for example
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:82`, `:323`). Adoption is still
   complete; Helpdesk is the one host that makes both calls directly
   (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:35`, `:170`). The adoption bullet now
   says so.
2. The UI heads likewise no longer register or map the same-origin proxy themselves:
   `AddMmcaBlazorWebHost` and `UseMmcaBlazorWebPipeline` do
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:142`,
   `:210`), called at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:26`, `:128`, `:130` and
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:30`, `:92`.
3. The service header allow-list is a fixed four, not "the four the APIs actually use": the
   framework also reads `api-version`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.cs:48`),
   `Idempotency-Key` (`MMCA.Common/Source/Core/MMCA.Common.Shared/Http/IdempotencyHeaders.cs:19`)
   and `If-Match` (`MMCA.Common/Source/Core/MMCA.Common.Shared/Http/ConcurrencyETag.cs:27`), none
   of them on the list at `WebApplicationBuilderExtensions.cs:147`. The Decision bullet now says so.
4. The statement that `x-signalr-user-agent` is load-bearing for cross-origin hub negotiation is
   withdrawn: the Notification service comment it cited is gone, no ADC, Store or Helpdesk source
   names the header, and the WebAssembly notification hub goes through the same-origin proxy
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Settings/ApiSettings.cs:26`). The
   header stays on the list.
5. The S5122 suppression comment now names the `Cors` step of `MiddlewarePipelineBuilder.CreateDefault`
   rather than `UseCommonMiddlewarePipeline` (`WebApplicationBuilderExtensions.cs:151`).
6. The proxy request transform is described more exactly: besides `Authorization`, the CSRF header
   and the session cookies (`SameOriginProxyTransformer.cs:77-79`), it rewrites the request URI
   (`:75`) and clears `Accept-Encoding` in the token-issuing and view-as modes (`:81-85`). The
   browser `Origin` is still forwarded.
7. Anchors re-verified against current source: `AddCommonCors` and its policy lines
   (`WebApplicationBuilderExtensions.cs:139`, `:143`, `:145`, `:147-149`, `:151-156`, `:152`); the
   gateway CORS calls (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:140`, `:191`;
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:87`, `:178`); the gateway Bicep entries
   for `Cors__AllowedOrigins__0` (`MMCA.ADC/infra/main.bicep:2961`,
   `MMCA.Store/infra/main.bicep:2388`); the proxy gate
   (`SameOriginApiProxyEndpoint.cs:252-270`) and transform (`SameOriginProxyTransformer.cs:70`);
   the service-tier CORS tests (`WebApplicationBuilderExtensionsTests.cs:235-358`); and the
   ADR-008 (`:76`, `:112-113`) and ADR-058 (`:85-87`) cross-references.

## Revision (2026-12-06)
Re-verified against current source. The two tiers, both policies and their shapes, the fixed four
headers and five methods, the environment selection step and its `Routing` -> `Cors` ->
`Authentication` order, the deploy-time origin injection, the Store Key Vault ordering, adoption on
the seven service hosts, Helpdesk and both gateways, and the UI hosts' proxy-only API surface are
unchanged; only anchors moved.

1. Anchors re-verified against current source: `AddCommonCors` and its policy lines
   (`WebApplicationBuilderExtensions.cs:140`, `:144`, `:146`, `:148-150`, `:152-157`, `:153`); the
   pipeline `Cors` step and its neighbours (`MiddlewarePipelineBuilder.cs:78-80`, `:88-92`,
   `:94-96`); the `UseCommonMiddlewarePipeline` overloads and delegation
   (`WebApplicationExtensions.cs:28`, `:40`, `:164`, `:166`); the composed service host
   (`ServiceHostBuilderExtensions.cs:108`; `ServiceHostApplicationExtensions.cs:59`, `:63`); the
   seven service-host call sites (`MMCA.ADC.Identity.Service/Program.cs:76`, `:300`;
   `MMCA.ADC.Conference.Service/Program.cs:88`, `:380`; `MMCA.ADC.Engagement.Service/Program.cs:59`,
   `:255`; `MMCA.ADC.Notification.Service/Program.cs:58`, `:152`;
   `MMCA.Store.Catalog.Service/Program.cs:33`, `:119`; `MMCA.Store.Identity.Service/Program.cs:38`,
   `:142`; `MMCA.Store.Sales.Service/Program.cs:52`, `:155`); Helpdesk
   (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:40`, `:160`); the gateway CORS calls
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:140`, `:196`;
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:87`, `:182`); the gateway Bicep entries
   for `Cors__AllowedOrigins__0` (`MMCA.ADC/infra/main.bicep:3477`,
   `MMCA.Store/infra/main.bicep:2921`); the UI host proxy registration and mapping
   (`BlazorWebHostExtensions.cs:142`, `:213`; `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:27`,
   `:120`, `:122`; `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:30`, `:86`); the proxy
   gate (`SameOriginApiProxyEndpoint.cs:256-272`) and transform (`SameOriginProxyTransformer.cs:72`,
   `:77`, `:79-81`, `:83-87`); `SameOriginApiEndpoint` (`ApiSettings.cs:27-39`); and the ADR-008
   (`:82`, `:123`) and ADR-058 (`:89-91`) cross-references. `GatewayCorsExtensions.cs`, the
   `appsettings.json` entries, the `api-version`, `Idempotency-Key` and `If-Match` anchors and the
   test anchors were re-checked and did not move.

## Revision (2026-12-08)
Re-verified against current source. The two tiers, both policies and their shapes, the environment
selection step and its `Routing` -> `JsonBodySizeLimit` -> `Cors` -> `Authentication` order, the
deploy-time origin injection into the gateway container and the step-order test that pins it are
unchanged; only anchors moved.

1. Anchors re-verified against current source: the pipeline `Cors` step
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs:89-93`),
   `CreateDefault()` (`:32`), the `Routing` step (`:79-81`) and the `Authentication` step
   (`:95-97`); the ADC gateway Bicep entry for `Cors__AllowedOrigins__0`
   (`MMCA.ADC/infra/main.bicep:3496`); and the step-order test range, widened to include its
   assertion (`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Startup/Pipeline/MiddlewarePipelineBuilderTests.cs:14-40`).

## Revision (2026-12-18)
Re-verified against current source. The two tiers, both policies and their shapes, the environment
selection step, the deploy-time origin injection and adoption on the seven service hosts, Helpdesk
and both gateways are unchanged. What moved is four statements around the posture, and anchors.

1. The Key Vault path for `Cors--AllowedOrigins--0` is not Store-only. The ADC gateway also calls
   `AddAzureKeyVaultConfiguration()` before anything binds settings, and its comment names the CORS
   allow-list among the reasons (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:66-74`, `:75`).
   Bicep gives both gateways the vault URI unless `usePerAppIdentities` is set
   (`MMCA.ADC/infra/main.bicep:3589`; `MMCA.Store/infra/main.bicep:2336-2339`, `:2971`). The
   Decision bullet on allowed origins now says so.
2. The test trade-off is narrowed to the `Access-Control-*` headers the two policies emit. The
   same-origin proxy tests do send `OPTIONS` and assert that no grant comes back
   (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Web.Tests/SameOriginProxy/SameOriginApiProxyOriginTests.cs:235-236`,
   `:251`), but they exercise neither policy.
3. Related no longer places the ADR-023 security headers in the service pipelines. The callers of
   `UseCommonSecurityHeaders` are the two gateways
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:193`,
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:179`), the composed Blazor pipeline
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:190`) and
   the Helpdesk UI host (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs:104`).
4. Related no longer calls the absence of `Cors:AllowedOrigins` from the ADR-070 contract
   deliberate: the absence holds, but neither ADR-070 nor the code records it as a choice.
5. Anchors re-verified against current source: `UseMmcaServiceHostAsync` in
   `MMCA.ADC.Conference.Service/Program.cs:384`, `MMCA.Store.Catalog.Service/Program.cs:120` and
   `MMCA.Store.Sales.Service/Program.cs:169` (its `AddMmcaServiceHost` at `:54`);
   `UseCommonMiddlewarePipeline()` in `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:163`;
   the gateway Bicep entries for `Cors__AllowedOrigins__0` (`MMCA.ADC/infra/main.bicep:3573`,
   `MMCA.Store/infra/main.bicep:2973`); the proxy mapping (`BlazorWebHostExtensions.cs:228`); and the
   ADR-008 (`:88`, `:137`) and ADR-058 (`:90-93`) cross-references.

## Related
[ADR-079](079-shared-http-middleware-pipeline.md) (the shared middleware pipeline whose fixed order
places the environment-selected CORS policy between routing and authentication), ADR-008 (the
gateway plus per-module service topology this posture splits along, and the record that
first named CORS as a gateway responsibility), ADR-023 (the security-response headers the
gateways register next to CORS; the service hosts do not apply them), ADR-019 (rate limiting and the
forwarded-header trust that share the same edge and the same middleware ordering), ADR-058 (the
conformance fixtures that pin Production so the restrictive branch is what runs under test),
ADR-070 (the fail-fast configuration contract that `Cors:AllowedOrigins` is not part
of), ADR-016 (why widening the service allow-list is a lockstep framework release),
[ADR-131](131-same-origin-api-proxy.md) (the UI host's same-origin API proxy, which refuses
cross-origin callers itself and answers preflight locally, so no preflight reaches the gateway
policy).
