# ADR-079: One Shared, Ordered HTTP Middleware Pipeline for Every Service Host

## Status
Accepted (2026-08-14). Revised 2026-08-19 (refreshed the `WebApplicationBuilderExtensions.cs`
cross-reference anchor, which moved to `:555`). Revised 2026-08-21: the order became data (named
steps seeded by `MiddlewarePipelineBuilder.CreateDefault()`), gained a scoped configure overload
with startup-validated invariants, and is frozen by the `MiddlewarePipelineOrderTestsBase` fitness
function; the two costs this record originally carried as open trade-offs are retired below. Revised
2026-09-19: the HTTPS-redirect gRPC exemption is now keyed on the negotiated protocol
(`MiddlewarePipelineBuilder.IsCleartextHttp2`) rather than on a forgeable `Content-Type` header
(SEC-Common-44), and the fitness function is recorded as adopted by all three consumer repos.
Revised 2026-09-25: the `ForwardedHeaders` step builds its options from `CommonForwardedHeaders.Create()`
(v1.211.0), the same factory both Blazor UI hosts now adopt through `UseCommonUiForwardedHeaders()`, so
the UI hosts reuse the forwarded-headers posture as well as the localization half; the
`MiddlewarePipelineBuilder.cs`, `WebApplicationExtensions.cs` and UI-host anchors that change moved are
refreshed. Revised 2026-10-01 (anchor refresh only). Revised 2026-10-06: the soft-deleted-user check
is recorded as still honoring the shared deleted-user marker on hosts without a validator, rather than
as a no-op there. Revised 2026-10-07: anchors refreshed after the v1.233.0 release. Revised
2026-10-21: the tenant-resolution pass-through is recorded as also covering excluded paths and the
`RequireTenant` opt-out, the pre-forwarded-capture trade-off now names all four texts that still claim
a consumer, and the call-site and cross-ADR anchors are refreshed. Revised 2026-10-26: the
pre-forwarded-capture trade-off now names the one text that still claims a consumer (the fitness
function's `because` text), since the keys' XML doc, the step comment and the class summary now say
the captured Items have no reader; anchors refreshed after the call sites and pipeline files moved.
Revised 2026-10-28: the pre-forwarded-capture trade-off no longer names any text that claims a
consumer, since the fitness function's `because` text now pins the capture only for fidelity;
anchors refreshed after the ADC service, UI host and Store gateway lines moved.
Revised 2026-11-23: the seven service hosts now reach the pipeline through `UseMmcaServiceHostAsync`
(which has no configure overload) and the UI hosts through `UseMmcaBlazorWebPipeline`, Helpdesk is
the one direct caller, the no-validator pass-through also covers an unreachable cache and a cached
`false` entry, and anchors moved after the view-as guard step was added.
Revised 2026-12-03 (MMCA.Common v1.331.0): the `PreForwardedCapture` step, its step-name constant and
its two `HttpContext.Items` keys are removed, so the default order has eighteen steps and the
dead-weight trade-off is retired; `Build()` gains three invariants (authentication before the
soft-deleted-user check and before the view-as guard, routing before the view-as guard). See
Revision (2026-12-03).
Revised 2026-12-06: the default order has nineteen steps again (the JSON request-body size limit sits
between routing and CORS), the composed service-host start-up adds a MiniProfiler step through the
configure overload when `UseMiniProfiler` is true, OpenAPI is recorded as Development-only unless
opted out, and the no-validator pass-through no longer cites a cached `false` entry that is never
written; anchors refreshed. See Revision (2026-12-06).
Revised 2026-12-08: the rate-limit bullet records that an anonymous request on a real-time hub path
is metered per client IP rather than sent down the `NoLimiter` branch, the builder anchors are
refreshed after a one-line shift, and the ADR-019 citation follows that record's forwarded-headers
item to its current lines. See Revision (2026-12-08).
Revised 2026-12-18: the rate-limit bullet records that the global limiter meters anonymous traffic
outside the hub paths per client address by default (300 a minute), that infrastructure traffic
bypasses it and that the seven service hosts turn that window off, the Blazor host pipeline is scoped
to the ADC and Store UI hosts because Helpdesk's UI host composes its own chain, and anchors are
refreshed after the v1.346.0 release. See Revision (2026-12-18).

## Context
In ASP.NET Core, middleware order is behavior, not style: a rate limiter placed before authentication
partitions every request as anonymous, an HTTPS redirect placed in front of a gRPC call breaks the
call, and a tenant resolver that reads `HttpContext.User` before `UseAuthentication` resolves nothing.
Each of those is a silent, correct-looking build.

The framework already ships that pipeline as a single call. Three accepted records cite it as *where*
their middleware sits: ADR-019 relies on forwarded headers running before the rate limiter
(`019-rate-limiting.md:263-275`), ADR-047 pins `SoftDeletedUserMiddleware` between authentication and
authorization (`047-soft-deleted-user-session-revocation.md:73`), and ADR-073 places
`TenantResolutionMiddleware` immediately after `UseAuthentication` because claim-first resolution needs
a populated principal (`073-multi-tenancy-model.md:177-178`). All three take the pipeline as given
context. None of them decides it, and nothing else does either, so the one ordering that every host in
both production apps depends on has been an implementation detail of a method rather than a recorded
decision. This record makes the pipeline itself the decision.

It is the HTTP counterpart of ADR-014, which does the same job for the CQRS decorator chain: one fixed,
documented order that handler and host authors do not re-litigate per project.

## Decision
Ship the edge as **one ordered pipeline in the framework**, `UseCommonMiddlewarePipeline`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationExtensions.cs:28`), and have
every REST/gRPC host run it (directly, or through the composed service-host start-up) instead of
composing its own.

- **One call, whole edge, controllers included.** The method is an `extension(WebApplication app)`
  member (`WebApplicationExtensions.cs:17`) that applies every edge middleware and finishes by
  mapping controllers, returning the app for chaining. A host's composition root is one line, not a
  hand-ordered list.
- **The order is data, not prose.** Each step is a named `MiddlewarePipelineStep` (a name plus the
  configure delegate), the names are constants on `MiddlewarePipelineStepNames`
  (`Startup/Pipeline/MiddlewarePipelineStepNames.cs:17-81`, declared in application order), and
  `MiddlewarePipelineBuilder.CreateDefault()` (`Startup/Pipeline/MiddlewarePipelineBuilder.cs:32-152`) seeds
  the nineteen defaults: exception handler, correlation id, request localization, forwarded headers, gRPC-exempt HTTPS redirect, response compression, routing,
  JSON request-body size limit (after routing because the ceiling applies only to an endpoint that
  states no request size of its own, which is endpoint metadata, `:83-87`), CORS, authentication, tenant resolution, rate limiter, soft-deleted-user check, read-only view-as
  guard (ADR-137), authorization,
  output cache, JWKS and OIDC discovery endpoints, controllers. Both overloads route through one
  private helper that builds the list and applies it in order (`WebApplicationExtensions.cs:164-175`).
- **A scoped escape hatch, validated at startup.** The
  `UseCommonMiddlewarePipeline(Action<MiddlewarePipelineBuilder>)` overload
  (`WebApplicationExtensions.cs:40`) hands the host the seeded builder, which can `InsertBefore`,
  `InsertAfter`, `Replace`, or `Remove` steps by name (`MiddlewarePipelineBuilder.cs:154-225`;
  unknown anchors and duplicate names throw). `Build()` (`:257-290`) then re-checks the load-bearing
  adjacencies below and throws naming the violated invariant: authentication immediately before
  tenant resolution (`:259-262`), authentication before rate limiting (`:264-267`), forwarded
  headers before the HTTPS redirect (`:269-272`), authentication before the soft-deleted-user check
  (`:274-277`), authentication before the view-as guard (`:279-282`) and routing before the view-as
  guard (`:284-287`), each with its reason in the message, so a customized pipeline fails while
  the host is starting instead of misordering silently. An invariant binds only when both of its
  steps are still present, so dropping a whole capability (both members of a pair) stays legal.
- **Authentication before tenant resolution, and the code says why.** The `TenantResolution` step
  sits immediately after `Authentication` (`MiddlewarePipelineBuilder.cs:99-105`), because the claim
  strategy reads `HttpContext.User`, which carries token claims only once authentication has run
  (comment at `:101-104`, ADR-073). `Build()` enforces the adjacency (`:259-262`).
- **Authentication before rate limiting, and the code says why.** The `RateLimiting` step runs
  after authentication on purpose: the global partition keys on the authenticated principal, so an
  unpopulated `HttpContext.User` would make every request look anonymous and the per-user cap would
  never engage (comment at `MiddlewarePipelineBuilder.cs:109-112`, ADR-019; the same comment still
  says anonymous traffic outside the hub paths goes down a `NoLimiter` branch, which the code below
  no longer does by default). The global partition first exempts infrastructure traffic, authenticated
  or not: `/health`, `/alive`, `/.well-known` and routed gRPC endpoints get `NoLimiter`
  (`Startup/WebApplicationBuilderExtensions.RateLimiting.cs:129-132`, predicate `:73-77`). The
  remaining anonymous requests take their own branch, `AnonymousPartition`
  (`Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:53-83`, called from
  `Startup/WebApplicationBuilderExtensions.RateLimiting.cs:136`). A request on a real-time hub path
  (`IsAnonymousHubRequest`, `WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:158`) is tested
  first and metered per client IP (`:55-65`). Any other in that branch is metered per client address
  at `RateLimiting:AnonymousPermitLimit` requests per minute (`:72-82`; default 300,
  `RateLimiting/RateLimitingSettings.cs:130`), unless that setting is null or 0
  (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:67-70`) or the address is unattributable
  (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:74`), when it gets `NoLimiter`. The seven
  service hosts set it to 0, because their ingress is internal and the gateway edge already meters
  anonymous traffic per visitor (`MMCA.ADC/infra/main.bicep:2791-2800`, `:3083`, `:3242`, `:3420`;
  `MMCA.Store/infra/main.bicep:2190-2196`, applied at `:2542`, `:2699`, `:2871`), so there the global
  limiter meters anonymous traffic on hub paths only. The named per-client-IP policies are separate
  and still apply: `wellknown` (default 60 a minute, `RateLimiting/RateLimitingSettings.cs:108`) on
  the JWKS and OIDC discovery endpoints (`Startup/Endpoints/JwksEndpointExtensions.cs:55`,
  `Startup/Endpoints/OidcDiscoveryEndpointExtensions.cs:79`), and `auth-ip` on the credential actions
  of a host that serves them (`Controllers/AuthControllerBase.cs:79`, `:104`). Helpdesk Web runs the
  anonymous window at 300 (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json:22`).
  `Build()` enforces the precedence (`MiddlewarePipelineBuilder.cs:264-267`).
- **Forwarded headers before anything that reads the client IP, trusting any proxy.**
  The `ForwardedHeaders` step (`MiddlewarePipelineBuilder.cs:50-55`) builds its options from the
  framework's one posture, `CommonForwardedHeaders.Create()` (`:55`;
  `Startup/CommonForwardedHeaders.cs:42-53`): `XForwardedFor | XForwardedProto | XForwardedHost`
  (`CommonForwardedHeaders.cs:33-34`) with both `KnownProxies` and `KnownIPNetworks` cleared
  (`:49-50`), because cloud reverse proxies front the services from internal addresses that are not in
  the default allow-lists (`:14-20`, and the step's own comment at `MiddlewarePipelineBuilder.cs:52-54`).
  The same factory is what the server-rendered UI hosts adopt through `UseCommonUiForwardedHeaders()`
  (`Startup/CommonForwardedHeadersExtensions.cs:24-25`), so a service and a UI host behind the same
  ingress read the scheme, host and client address identically. It sits ahead of the rate limiter,
  which is the ordering ADR-019 depends on, and `Build()` enforces that it precedes the HTTPS redirect
  (`MiddlewarePipelineBuilder.cs:269-272`).
- **HTTPS redirect is exempted for cleartext HTTP/2, which is the gRPC case.** The redirect is wrapped
  in `app.UseWhen` and skipped for any request that matches
  `MiddlewarePipelineBuilder.IsCleartextHttp2` (`MiddlewarePipelineBuilder.cs:71-73`), a predicate
  defined as `!Request.IsHttps && HttpProtocol.IsHttp2(Request.Protocol)` (`:365-371`), because
  extracted services are reached over HTTP/2 cleartext (h2c) and a 307 on those requests breaks the
  call (comment at `:59-63`, ADR-012). The exemption keys on the protocol Kestrel negotiated during
  connection setup, which no header can fake; it does not read `Content-Type` and it does not read
  routed-endpoint gRPC metadata, because the step runs before `UseRouting` and no endpoint metadata
  exists yet (comment at `:65-70`). Matching on a `Content-Type` of `application/grpc` was the
  original shape and was replaced as forgeable: any caller could have set that header and been served
  plaintext (SEC-Common-44). The predicate is `public` so a host that rebuilds this step through the
  configure overload reuses it rather than reinventing the weaker check (`:360-364`).
- **The soft-deleted-user check sits between the limiter and authorization.**
  `SoftDeletedUserMiddleware` (`Source/Presentation/MMCA.Common.API/Middleware/SoftDeletedUserMiddleware.cs:41`)
  is the `SoftDeletedUserFilter` step (`MiddlewarePipelineBuilder.cs:115-117`), after `RateLimiting`
  and before `Authorization`, so a revoked account is rejected before any endpoint authorizes it
  (ADR-047).
- **JWKS and OIDC discovery are always mapped.** The `JwksEndpoint` and `OidcDiscoveryEndpoint` steps
  (`MiddlewarePipelineBuilder.cs:136-147`) are unconditional; a non-Identity host answers with an
  empty key set or a 404 rather than a different pipeline shape (comment at `:138-142`;
  `OidcDiscoveryEndpointExtensions.cs:67-70` is the 404 path).
- **The order is frozen by a fitness function.** `MiddlewarePipelineOrderTestsBase`
  (`Source/Hosting/MMCA.Common.Testing/Conformance/MiddlewarePipelineOrderTestsBase.cs:29`) is the edge
  counterpart of ADR-014's `DecoratorPipelineOrderTestsBase`: it seeds the default builder, applies
  the subclass's `Configure` customization if any (`:35`), and asserts the step sequence is exactly
  the documented order (`:61-68`) and that `Build()`'s invariants hold (`:70-78`). No
  `WebApplication` is built, so it runs in the fast unit tier. The framework subclasses it in its own
  test pass (`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/MiddlewarePipelineOrderTests.cs:12`), and all
  three consumer repos subclass it next to their decorator-order tests, each with no overrides
  because every host runs the zero-argument overload as configured (the seven service hosts through
  `UseMmcaServiceHostAsync` with `UseMiniProfiler` false, Helpdesk Web by calling it directly):
  `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Api/MiddlewarePipelineOrderTests.cs:20`,
  `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Api/MiddlewarePipelineOrderTests.cs:19`
  and `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/MiddlewarePipelineOrderTests.cs:17`.
- **Conditional middleware is registered unconditionally and adapts at runtime.** Both
  `TenantResolutionMiddleware` (the `TenantResolution` step, `MiddlewarePipelineBuilder.cs:99-105`) and
  `SoftDeletedUserMiddleware` (the `SoftDeletedUserFilter` step, `:115-117`) are always in the chain:
  the first passes the request straight through unless `Tenancy:Enabled` is set, and also when the
  request path is excluded (`Middleware/TenantResolutionMiddleware.cs:63`, settings read at `:61`).
  On an enabled host a request that resolves no tenant is rejected, unless the host has opted out
  with `RequireTenant` false (default `true`, `Persistence/Tenancy/TenancySettings.cs:100` in
  `MMCA.Common.Infrastructure`), in which case it also passes through with no tenant set and runs as
  a system caller (`TenantResolutionMiddleware.cs:76-82`). The second resolves `ISoftDeletedUserValidator`
  lazily (remarks at `Middleware/SoftDeletedUserMiddleware.cs:52-62`, the `GetService` call at `:118`)
  rather than taking it as a parameter, so a host with no implementation registered does not fail.
  It is not a pure no-op there, though: an unauthenticated request passes straight through (`:76-84`),
  but an authenticated one still reads the shared deleted-user cache marker (`:86-107`) and is
  answered 401 when the marker is set (`:109-116`); with no validator, every other cache result
  (a cache miss or an unreachable cache) passes the request through at the validator null check
  (`:118-126`, remarks `:59-61`). No `false` entry exists to read: a "not deleted" answer is never
  cached (comment at `:128-130`), and the middleware's only cache write stores the `true` marker (`:155`), as does the
  framework's other writer of the same key
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/SoftDeletedUserCache.cs:111`). Either way the pipeline is literally one shape on
  every host rather than a per-host permutation.
- **Every REST/gRPC host runs it.** All seven extracted services in the two production apps reach it
  through the composed service-host start-up in `MMCA.Common.ServiceHost`: each calls
  `await app.UseMmcaServiceHostAsync(host)` (ADC Identity
  `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:300`, ADC Conference
  `MMCA.ADC.Conference.Service/Program.cs:384`, ADC Engagement
  `MMCA.ADC.Engagement.Service/Program.cs:255`, ADC Notification
  `MMCA.ADC.Notification.Service/Program.cs:152`, Store Catalog
  `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:120`, Store Identity
  `MMCA.Store.Identity.Service/Program.cs:142` and Store Sales
  `MMCA.Store.Sales.Service/Program.cs:169`), and that method
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs:44`) maps
  the health endpoints (`:56`), then runs the pipeline (`:57-64`), then maps the OpenAPI document
  (`:66`) and, in Development only, gRPC reflection (`:68-73`). The pipeline call branches on
  `ApplicationSettings:UseMiniProfiler` (`:57`; the property defaults to false,
  `MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ApplicationSettings.cs:14`): when false it
  is the zero-argument `UseCommonMiddlewarePipeline()` (`:63`); when true it is the configure overload
  with the framework's own `ServiceHostProfiling.InsertMiddleware` (`:59`), which inserts a
  `MiniProfiler` step immediately after `TenantResolution` (`ServiceHostProfiling.cs:24-27`). All seven
  service `appsettings.json` files set it false (for example
  `MMCA.ADC.Conference.Service/appsettings.json:25`, `MMCA.Store.Catalog.Service/appsettings.json:26`),
  so as configured every service host runs the zero-argument pipeline. The
  reference app calls the pipeline directly
  (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:219`), the one host that does, and because
  that tree **is** the `mmca-app` template (`MMCA.Helpdesk/.template.config/template.json:5,7`,
  ADR-065), a scaffolded app gets the same line.
- **Hosts extend it by appending, after the call, or through the builder.** OpenAPI needs no host
  line: it is mapped inside the composed call (`ServiceHostApplicationExtensions.cs:66`), and the
  document is served in Development only unless `OpenApi:ExposeOutsideDevelopment` is true
  (`OpenApiEndpointExtensions.cs:71-72`), so Staging answers 404 like Production. Service hosts map
  their other extra endpoints below the
  composed call: the Notification host adds the SignalR hub
  (`MMCA.ADC.Notification.Service/Program.cs:157`, whose mapping method `SignalRExtensions.cs:18-19`
  documents as "This should be called after
  `WebApplicationExtensions.UseCommonMiddlewarePipeline`") and gRPC services (`:167` and `:175`). A
  host that needs a change inside the edge uses the configure overload instead. Only a host that
  calls the pipeline directly can do that: `UseMmcaServiceHostAsync` has one overload, which takes no
  `Action<MiddlewarePipelineBuilder>` (`MMCA.Common.ServiceHost/PublicAPI.Shipped.txt:32`), so a
  service host would have to give up the composed call to customize its edge. No host does today, and
  every one of the eight production and reference hosts runs the zero-argument overload.

Scope is REST and gRPC service hosts. The Blazor UI hosts and the YARP gateways deliberately do not
call it: the gateways compose a much thinner chain (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:180-238`,
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:167-195`), and the ADC and Store UI hosts run the
framework's own Blazor host pipeline instead, `UseMmcaBlazorWebPipeline`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:185`; ADC
`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:121`, `:123` on the net10.0 `#else` branch,
Store `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:86`), which reuses two pieces of this
pipeline through public methods. The first is the forwarded-headers posture, opened first via
`UseCommonUiForwardedHeaders()` (`BlazorWebHostExtensions.cs:189`), which applies the same
`CommonForwardedHeaders.Create()` options the `ForwardedHeaders` step uses
(`Startup/CommonForwardedHeadersExtensions.cs:24-25`). The second is the localization half via
`UseCommonRequestLocalization()` (`BlazorWebHostExtensions.cs:216`), which is the public method the
pipeline's `RequestLocalization` step calls (`MiddlewarePipelineBuilder.cs:48`,
`WebApplicationExtensions.cs:53`). The Helpdesk UI host does not call `UseMmcaBlazorWebPipeline`: it
composes its own chain and calls the same two public methods directly
(`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs:179`, `:201`).

## Rationale
- **Order is behavior, so it belongs to the framework, not to each host.** Four of the adjacencies above
  fail silently when reversed: the per-user rate cap stops engaging, the tenant resolver resolves
  nothing, the client IP becomes the proxy's, and gRPC calls get redirected. Centralizing removes the
  chance to get any of them wrong once per host, which is the same invariant-over-discipline posture as
  ADR-015.
- **One place to change means one place to review.** ADR-019, ADR-047 and ADR-073 each added middleware
  by editing this method, and each got a comment explaining its position. The comments accumulate where
  the ordering lives instead of being copied into seven `Program.cs` files.
- **Unconditional registration keeps the shape stable.** Gating on configuration and runtime state
  rather than on registration means a host that turns multi-tenancy on later changes a setting, not its pipeline, and
  a diff between two hosts' edges is empty by construction.
- **It preserves the extraction path.** ADR-008 promises a module can be lifted into its own service
  without a rewrite. A host-owned pipeline would make the new service's edge a hand-transcribed copy;
  one shared call makes the extracted service inherit the identical edge behavior for free.
- **It is the HTTP sibling of a pattern already proven in-process.** ADR-014 fixes the decorator order
  for commands and queries for the same reason and with the same result: authors reason about one
  documented sequence.

## Trade-offs
- **Two of this record's original costs are retired (2026-08-21).** As accepted, nothing froze the
  order (no test referenced the method; the adjacencies were protected by comments and review, and
  that was the weakest point of the decision) and there was no extension point (the method took no
  parameters, so the escape hatch was all-or-nothing: stop calling it and compose a different chain,
  which is what the Blazor UI hosts still deliberately do, ADC and Store through the framework's
  `UseMmcaBlazorWebPipeline`,
  `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:185-216`,
  and Helpdesk by hand).
  Both are addressed by the revision above: `MiddlewarePipelineOrderTestsBase` turns a reorder into a
  red test, `Build()` turns a misordered customization into a startup failure, and the configure
  overload makes the escape hatch scoped instead of all-or-nothing for a host that calls the pipeline
  directly (today only Helpdesk Web). For the seven service hosts the hatch is all-or-nothing again:
  they reach the pipeline through `UseMmcaServiceHostAsync`, whose one overload takes no builder
  delegate and chooses the pipeline form itself (the zero-argument pipeline, or the framework's
  MiniProfiler insertion when `UseMiniProfiler` is true)
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs:44`,
  `:57-64`), so customizing their edge means giving up the composed start-up and calling the pipeline
  by hand. What remains true: the fitness function is opt-in per repo. All
  three consumer repos have taken it up, so nothing is currently uncovered, but a future repo that
  never subclasses it would get only the startup validation, and only for the invariants `Build()`
  knows about, not for the full sequence.
- **The extension API is a new public surface to hold stable.** Step names are now contract:
  renaming a constant on `MiddlewarePipelineStepNames`, or reordering in a way the invariants do not
  cover, is a behavior change for any host using the configure overload. No consumer host calls it
  directly yet, but the framework's own composed start-up does when `UseMiniProfiler` is true
  (`ServiceHostApplicationExtensions.cs:57-59`), anchoring its step by name with
  `InsertAfter(MiddlewarePipelineStepNames.TenantResolution, ...)` (`ServiceHostProfiling.cs:24-27`),
  so a rename or reorder already has one consumer inside the framework (off as configured). That
  makes this cheap today and easy to underestimate later.
- **Controllers are mapped inside the call.** Because the `Controllers` step is last
  (`MiddlewarePipelineBuilder.cs:149-151`), every endpoint a host maps after the call is registered
  after controller routing. Hosts that need a hub or a gRPC service simply map it later; a host that
  calls the pipeline directly and genuinely needs something ahead of controllers can
  `InsertBefore(Controllers, ...)` through the configure overload instead of abandoning the method. A
  service host cannot: `UseMmcaServiceHostAsync` takes no builder delegate and picks the pipeline
  form itself (`ServiceHostApplicationExtensions.cs:57-64`), so it would have to abandon the composed
  start-up.
- **Trusting any proxy is a deliberate security trade.** With `KnownProxies` and `KnownIPNetworks`
  cleared (`Startup/CommonForwardedHeaders.cs:49-50`), `X-Forwarded-For` is accepted from any caller, so the IP-keyed rate-limit
  partitions are spoofable by anything that can reach a service directly. This is safe only because the
  services are not publicly routable and sit behind the gateway; ADR-019 records the same caveat. The UI
  hosts take the identical posture through `UseCommonUiForwardedHeaders()`, which rests on the same
  assumption stated in the code: the ingress is the only thing that can reach the container
  (`CommonForwardedHeaders.cs:19-20`).
- **Security-response headers are not in this pipeline.** ADR-023's `UseCommonSecurityHeaders` is applied
  by the gateways and UI hosts only (`MMCA.ADC.Gateway/Program.cs:195`, `MMCA.Store.Gateway/Program.cs:181`,
  for the ADC and Store UI hosts inside `UseMmcaBlazorWebPipeline` at `BlazorWebHostExtensions.cs:190`,
  and for the Helpdesk UI host directly at `MMCA.Helpdesk.UI.Web/Program.cs:180`). A
  service host exposed directly, without a gateway in front, would serve responses without them.
- **The method summary does not restate the order.** The method's summary comment
  points at the step-name contract instead of listing the steps.

## Revision (2026-10-01)
Anchor refresh only; no decision or rationale changed. Refreshed citations: the private
`ApplyPipeline` helper (`WebApplicationExtensions.cs:163-179`), the lazy validator resolution in
`SoftDeletedUserMiddleware.cs` (`:43-47`, call at `:75`), the eight `UseCommonMiddlewarePipeline()` call
sites (ADC Identity `:343`, Conference `:442`, Engagement `:318`, Notification `:263`; Store Catalog
`:313`, Identity `:297`, Sales `:297`; Helpdesk Web `:142`), the Notification host extras (OpenAPI
`:270-277`, hub `:284`, gRPC `:293` and `:301`), and the gateway chains (ADC `:158-221` with security
headers at `:168`; Store `:150-173`).

## Revision (2026-10-06)
- The `SoftDeletedUserMiddleware` bullet no longer calls the middleware a no-op on a host without
  an `ISoftDeletedUserValidator`: such a host still reads the shared deleted-user cache marker for an
  authenticated request and answers 401 when it is set (`SoftDeletedUserMiddleware.cs:84-109`); only
  unauthenticated requests and a cache miss pass through. The Rationale bullet is reworded from
  "unconditional-and-inert" to "unconditional registration" to match.
- Anchors re-verified against current source and refreshed: the `ApplyPipeline` helper
  (`WebApplicationExtensions.cs:170-181`), the middleware class (`:33`) and lazy resolution (`:51-59`,
  `:111`), the seven service call sites, the Notification host extras, the framework fitness-test
  subclass path (now under `Conformance/`), the ADC gateway chain (`:160-234`, security headers
  `:170`), and the UI-host forwarded-headers, security-headers and localization lines.

## Revision (2026-10-07)
Re-verified against current source. No decision, behavior or rationale changed: the eighteen-step
order, the startup invariants, the soft-deleted-user marker behavior on hosts without a validator,
the eight `UseCommonMiddlewarePipeline()` call sites and the UI-host reuse all hold as written. Only
line anchors moved.
1. Anchors re-verified against current source: the `SoftDeletedUserMiddleware` class
   (`SoftDeletedUserMiddleware.cs:37`), its lazy-resolution remarks (`:49-57`), unauthenticated
   pass-through (`:72-80`), shared-store marker read (`:82-103`), 401 on the marker (`:105-112`),
   `GetService` call (`:114`) and no-validator pass-through (`:114-122`); the ADC Conference
   (`MMCA.ADC.Conference.Service/Program.cs:448`) and Engagement
   (`MMCA.ADC.Engagement.Service/Program.cs:325`) call sites, the other six confirmed unchanged; and
   the ADC UI host's `UseCommonUiForwardedHeaders()` (`MMCA.ADC.UI.Web/Program.cs:210`),
   `UseCommonSecurityHeaders()` (`:216`) and `UseCommonRequestLocalization()` (`:238`), with the
   Store UI host confirmed unchanged at `:200`, `:204` and `:233`.

## Revision (2026-10-21)
Re-verified against current source. The eighteen-step order, the startup invariants and the eight
zero-argument `UseCommonMiddlewarePipeline()` call sites hold as written; two statements were sharpened
and several anchors moved.
1. The `TenantResolutionMiddleware` pass-through is not only `Tenancy:Enabled` being false: the same
   check also passes an excluded path straight through
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/TenantResolutionMiddleware.cs:63`,
   settings read at `:61`), and an enabled host that has set `RequireTenant` false (default `true`,
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Tenancy/TenancySettings.cs:102`)
   passes an unresolved request through as a system caller (`TenantResolutionMiddleware.cs:76-82`).
   The Conditional-middleware bullet now says so.
2. The pre-forwarded-capture trade-off named only the keys' XML doc as stale. Three more texts still
   say the OIDC discovery endpoint needs the captured values: the step's comment
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs:51-56`),
   and in the fitness function the class summary
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/MiddlewarePipelineOrderTestsBase.cs:13-18`,
   "an unreachable `jwks_uri`" at `:16-17`) and the `because` text (`:66`).
   A search of the Common, ADC, Store and Helpdesk sources finds no reader of either `Items` key; the
   only references are the writer (`MiddlewarePipelineBuilder.cs:59-60`) and the key constants
   (`WebApplicationExtensions.cs:24`, `:35`).
3. Anchors re-verified against current source: the ADC call sites (Identity
   `MMCA.ADC.Identity.Service/Program.cs:361`, Conference `:450`, Engagement `:326`, Notification
   `:270`), Store Identity (`MMCA.Store.Identity.Service/Program.cs:307`) and Sales
   (`MMCA.Store.Sales.Service/Program.cs:309`), Store Catalog confirmed at `:320`; the Notification
   host extras (OpenAPI `:272-277` with the call at `:277`, hub `:284`, gRPC `:293` and `:301`); and the
   cross-ADR citations in Context (`019-rate-limiting.md:117-121`,
   `047-soft-deleted-user-session-revocation.md:51-63`, `073-multi-tenancy-model.md:111-116`).

## Revision (2026-10-26)
Re-verified against current source. The eighteen-step order, the four `Build()` invariants, the eight
zero-argument `UseCommonMiddlewarePipeline()` call sites (no host passes a configure delegate) and the
UI-host reuse hold as written; one trade-off statement changed and most anchors moved.
1. The pre-forwarded-capture trade-off no longer names four stale texts. The keys' XML doc
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationExtensions.cs:18-24`,
   `:27-35`), the step's comment
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs:51-55`)
   and the fitness function's class summary
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/MiddlewarePipelineOrderTestsBase.cs:17-19`)
   now say the captured Items have no reader; only the `because` text (`:68`) still ties the capture
   to a reachable `jwks_uri`. A search of the Common sources still finds no reader: the writer
   (`MiddlewarePipelineBuilder.cs:58-59`), the key constants (`WebApplicationExtensions.cs:25`,
   `:36`), the step name and the `Build()` invariant are the only references.
2. Anchors re-verified against current source: the zero-argument overload
   (`WebApplicationExtensions.cs:49`), its `extension(WebApplication app)` block (`:38`), the configure
   overload (`:61`), `ApplyPipeline` (`:171-182`) and `UseCommonRequestLocalization` (`:74`);
   `CreateDefault()` (`MiddlewarePipelineBuilder.cs:31-150`), the capture step (`:49-61`), forwarded
   headers (`:63-68`, comment `:65-67`), HTTPS redirect (`:84-86`, comments `:72-76` and `:78-83`),
   tenant resolution (`:106-112`, comment `:108-111`), the rate-limit comment (`:116-119`), the
   soft-deleted-user step (`:122-124`), output cache (`:130-132`), JWKS and OIDC discovery (`:134-145`,
   comment `:136-140`), controllers (`:147-149`), the edit methods (`:160-223`), `Build()` (`:251-274`,
   invariants `:258-261`, `:263-266`, `:268-271`) and `IsCleartextHttp2` (`:349-355`, remarks
   `:344-348`); the fitness class (`MiddlewarePipelineOrderTestsBase.cs:31`), `Configure` (`:37`), and
   its two tests (`:62-69`, `:71-79`); the service call sites (ADC Identity
   `MMCA.ADC.Identity.Service/Program.cs:372`, Conference `:461`, Engagement `:337`, Notification
   `:281`; Store Catalog `MMCA.Store.Catalog.Service/Program.cs:331`, Identity
   `MMCA.Store.Identity.Service/Program.cs:318`, Sales `MMCA.Store.Sales.Service/Program.cs:320`;
   Helpdesk Web confirmed at `:149`); the Notification host extras (OpenAPI `:283-288` with the call
   at `:288`, hub `:295`, gRPC `:304` and `:312`); the gateway chains
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:161-240`, security headers `:176`;
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:151-179`, security headers `:165`); the UI
   hosts (ADC `MMCA.ADC.UI.Web/Program.cs:216`, `:222`, `:244`; Store `MMCA.Store.UI.Web/Program.cs:206`,
   `:210`, `:239`); and the three cross-ADR citations in Context: ADR-019 item 5 now at
   `019-rate-limiting.md:119-123`, the ADR-047 position bullet at
   `047-soft-deleted-user-session-revocation.md:52-64`, and the ADR-073 placement statement at
   `073-multi-tenancy-model.md:132-134`.

## Revision (2026-10-28)
Re-verified against current source. The eighteen-step order, the `Build()` invariants, the eight
zero-argument `UseCommonMiddlewarePipeline()` call sites and the UI-host reuse hold as written; one
trade-off statement changed and a few anchors moved.
1. The pre-forwarded-capture trade-off no longer names a text that claims a consumer. The fitness
   function's `because` text
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/MiddlewarePipelineOrderTestsBase.cs:68`)
   now pins the capture immediately before `UseForwardedHeaders` "so the captured pre-forwarded
   scheme and host stay faithful" and no longer mentions `jwks_uri`. With the keys' XML doc
   (`WebApplicationExtensions.cs:18-24`, `:27-35`), the step comment
   (`MiddlewarePipelineBuilder.cs:51-55`) and the class summary
   (`MiddlewarePipelineOrderTestsBase.cs:17-19`), no framework text ties the captured Items to a
   reader; `jwks_uri` is still derived from `Jwt:Issuer`
   (`OidcDiscoveryEndpointExtensions.cs:76`).
2. Anchors re-verified against current source: the ADC Identity
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:373`) and Engagement
   (`MMCA.ADC.Engagement.Service/Program.cs:338`) call sites, Conference (`:461`) and Notification
   (`:281`) confirmed; the Store gateway chain
   (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:155-183`, from the forwarded-headers
   comment to `MapReverseProxy`, with `UseCommonSecurityHeaders` at `:169`), the ADC gateway
   confirmed at `:161-240` and `:176`; and the UI hosts' `UseCommonUiForwardedHeaders()`,
   `UseCommonSecurityHeaders()` and `UseCommonRequestLocalization()` (ADC
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:217`, `:223`, `:245`; Store
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:207`, `:211`, `:240`).

## Revision (2026-11-23)
Re-verified against current source. The nineteen-step order (`MiddlewarePipelineBuilder.cs:31-159`),
the four `Build()` invariants and the zero-argument overload on every host hold as written; how the
service hosts and the UI hosts reach their pipelines moved, and every builder anchor after the
read-only view-as guard step (`:126-133`) shifted.
1. The seven extracted services no longer call `UseCommonMiddlewarePipeline` in their `Program.cs`.
   Each calls `await app.UseMmcaServiceHostAsync(host)` (ADC Identity
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:323`, Conference `:375`, Engagement
   `:246`, Notification `:145`; Store Catalog `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:118`,
   Identity `:141`, Sales `:154`), which runs the zero-argument pipeline
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs:56`)
   between the health endpoints (`:55`) and the OpenAPI document (`:57`). Helpdesk Web is now the one
   host that calls it directly (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:170`). The
   "Every REST/gRPC host" bullet now says so.
2. The configure overload is reachable only from a host that calls the pipeline directly:
   `UseMmcaServiceHostAsync` has one overload and it takes no builder delegate
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/PublicAPI.Shipped.txt:32`). OpenAPI is no
   longer mapped by the Notification host but inside the composed call
   (`ServiceHostApplicationExtensions.cs:57`, Production gate at `OpenApiEndpointExtensions.cs:61`).
   The extension bullet now says both, and the retired-costs and controllers-mapped-inside trade-offs
   now record that for the seven service hosts the escape hatch is all-or-nothing again, since
   `UseMmcaServiceHostAsync` hard-codes the zero-argument call (`ServiceHostApplicationExtensions.cs:56`).
   The Decision summary and the fitness-function bullet now say every host runs the zero-argument
   overload rather than calls it.
3. The Blazor UI hosts no longer hand-compose their chain. Both call `UseMmcaBlazorWebPipeline`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:128`, `:130` on net10.0;
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:92`), and that framework method
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:181`) is
   where `UseCommonUiForwardedHeaders()` (`:185`, still first), `UseCommonSecurityHeaders()` (`:186`)
   and `UseCommonRequestLocalization()` (`:201`) now run. The Scope paragraph, the retired-costs
   trade-off and the security-headers trade-off now cite it.
4. The soft-deleted-user bullet said only a cache miss with no validator passes through. With no
   validator, every non-marker result passes the request through: a cache miss, an unreachable
   cache, or an explicit cached `false` entry
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/SoftDeletedUserMiddleware.cs:117-125`,
   remarks `:58-60`), because the validator null check runs before the `cachedResult is false`
   branch (`:127-134`).
5. Anchors re-verified against current source: output cache (`MiddlewarePipelineBuilder.cs:139-141`),
   JWKS and OIDC discovery (`:143-154`, comment `:145-149`), controllers (`:156-158`), the edit methods
   (`:169-232`), `Build()` (`:260-283`, invariants `:267-270`, `:272-275`, `:277-280`; the capture
   invariant at `:262-265`), `IsCleartextHttp2` (`:358-364`, remarks `:353-357`); the
   `SoftDeletedUserMiddleware` class (`:40`), lazy-resolution remarks (`:51-61`), unauthenticated
   pass-through (`:75-83`), marker read (`:85-106`), 401 on the marker (`:108-115`), `GetService`
   (`:117`); the fitness tests (`MiddlewarePipelineOrderTestsBase.cs:63-70`, `because` text `:69`,
   `:72-80`); the Notification hub (`MMCA.ADC.Notification.Service/Program.cs:150`) and gRPC services
   (`:160`, `:168`); the gateway chains (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:173-231`,
   security headers `:188`; `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:161-189`, security
   headers `:175`); the OIDC 404 path (`OidcDiscoveryEndpointExtensions.cs:58-62`), `jwks_uri` (`:72`)
   and its rationale (`:64-71`); and the cross-ADR citations in Context (`019-rate-limiting.md:159-163`,
   `047-soft-deleted-user-session-revocation.md:62-66`, `073-multi-tenancy-model.md:139-141`).

## Revision (2026-12-03)
MMCA.Common v1.331.0. The pipeline, its order rules and the fitness function are unchanged apart from
two points.

1. **The pre-forwarded capture is gone.** `MiddlewarePipelineStepNames` no longer declares
   `PreForwardedCapture` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineStepNames.cs:17-74`;
   the removal is recorded at `MMCA.Common/Source/Presentation/MMCA.Common.API/PublicAPI.Unshipped.txt:2`),
   `CreateDefault()` seeds eighteen steps with forwarded headers right after request localization
   (`MiddlewarePipelineBuilder.cs:31-147`), and the two `HttpContext.Items` keys are deleted with it.
   The step had no reader, which the trade-off this revision retires recorded. A host that removed or
   anchored on it drops that call, and a subclass of `MiddlewarePipelineOrderTestsBase` that listed it
   in its expected names drops the entry.
2. **`Build()` checks three more orderings.** Authentication must precede `SoftDeletedUserFilter` and
   `ViewAsGuard`, because both read the authenticated subject (the guard reads `act_sub`, ADR-137), and
   `Routing` must precede `ViewAsGuard`, because the guard reads the selected endpoint's metadata to
   let the end-view-as action through (`MiddlewarePipelineBuilder.cs:267-280`).

## Revision (2026-12-06)
Re-verified against current source. The ordering rules, the six `Build()` invariants, the fitness
function and the eight call sites hold as written; the step count, the composed service-host
pipeline call, the OpenAPI gate and the no-validator wording moved, and most anchors shifted.

1. **The default order has nineteen steps.** `CreateDefault()`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs:31-151`)
   seeds a `JsonBodySizeLimit` step (`JsonRequestBodyLimitMiddleware`, `:82-86`) between `Routing` and
   `Cors`; its constant is declared in order (`MiddlewarePipelineStepNames.cs:42`), listed in the
   fitness function's expected names (`MiddlewarePipelineOrderTestsBase.cs:47`) and shipped
   (`MMCA.Common.API/PublicAPI.Shipped.txt:580`). The Decision list now names it.
2. **The composed service-host start-up has a second pipeline form.** `UseMmcaServiceHostAsync`
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs:44`) calls
   the configure overload with `ServiceHostProfiling.InsertMiddleware` when
   `ApplicationSettings:UseMiniProfiler` is true (`:57-60`), inserting a `MiniProfiler` step right after
   `TenantResolution` (`ServiceHostProfiling.cs:24-27`), and the zero-argument form otherwise (`:63`).
   The setting defaults to false (`ApplicationSettings.cs:14`) and every service `appsettings.json` sets
   it false, so the service hosts run the zero-argument pipeline as configured. It still has one
   public overload with no builder delegate (`MMCA.Common.ServiceHost/PublicAPI.Shipped.txt:32`). The
   "Every REST/gRPC host" bullet, the fitness-function bullet, the controllers trade-off (which said
   it "hard-codes the zero-argument call") and the retired-costs trade-off (which said it "calls the
   zero-argument pipeline") now say so, and the step-names trade-off records the framework's own use
   of the configure overload.
3. **OpenAPI is Development-only, not Production-gated.** `MapCommonOpenApi` (called at
   `ServiceHostApplicationExtensions.cs:66`) serves the document in Development, or anywhere
   `OpenApi:ExposeOutsideDevelopment` is true (`OpenApiEndpointExtensions.cs:71-72`), so Staging also
   answers 404. The extension bullet no longer says "outside Production".
4. **No cached `false` entry exists.** The soft-deleted-user middleware never caches a "not deleted"
   answer (`SoftDeletedUserMiddleware.cs:128-130`) and writes only the `true` marker (`:155`); there is
   no `cachedResult is false` branch. With no validator, a cache miss or an unreachable cache passes at
   the null check (`:118-126`). The Conditional-middleware bullet drops the stale case and branch.
5. Anchors re-verified against current source: `MiddlewarePipelineStepNames.cs:17-81`; the builder's
   forwarded headers (`:49-54`), tenant resolution (`:98-104`, comment `:100-103`), rate-limit comment
   (`:108-111`), soft-deleted-user step (`:114-116`), JWKS and OIDC discovery (`:135-146`, comment
   `:137-141`), output cache (`:131-133`), controllers (`:148-150`), edit methods (`:153-224`),
   `Build()` (`:256-289`, invariants `:258-261`, `:263-266`, `:268-271`, `:273-276`, `:278-281`,
   `:283-286`) and `IsCleartextHttp2` (`:364-370`, remarks `:359-363`); `UseCommonRequestLocalization`
   (`WebApplicationExtensions.cs:53`); the service host's health endpoints (`:56`) and gRPC reflection
   (`:68-73`); the `SoftDeletedUserMiddleware` class (`:41`), lazy-resolution remarks (`:52-62`),
   unauthenticated pass-through (`:76-84`), marker read (`:86-107`), 401 (`:109-116`) and `GetService`
   (`:118`); `TenancySettings.cs:100`; the OIDC 404 path (`OidcDiscoveryEndpointExtensions.cs:67-70`);
   the fitness class (`MiddlewarePipelineOrderTestsBase.cs:29`), `Configure` (`:35`) and its tests
   (`:61-68`, `:70-78`), with the ADC subclass at `:20` and Store at `:19`; the service call sites (ADC
   Identity `:300`, Conference `:380`, Engagement `:255`, Notification `:152`; Store Catalog `:119`,
   Identity `:142`, Sales `:155`) and Helpdesk Web (`MMCA.Helpdesk.Web/Program.cs:160`); the
   Notification hub (`:157`) and gRPC services (`:167`, `:175`); the UI hosts (ADC
   `MMCA.ADC.UI.Web/Program.cs:120`, `:122`; Store `MMCA.Store.UI.Web/Program.cs:86`); the gateway
   chains (ADC `:178-236`, security headers `:193`; Store `:165-193`, security headers `:179`); and the
   cross-ADR citations in Context (`019-rate-limiting.md:183-192`,
   `047-soft-deleted-user-session-revocation.md:72`, `073-multi-tenancy-model.md:160`).

## Revision (2026-12-08)
Re-verified against current source. The nineteen-step order, the six `Build()` invariants, the
fitness function and the eight call sites hold as written; the rate-limit bullet gains the hub
exception, and every builder anchor from the `StepNames` property down moved one line (a
suppression attribute was added to `StepNames`, which sits above `CreateDefault()`).

1. **Anonymous traffic is not all unmetered.** The rate-limit bullet said the global partition routes
   all anonymous traffic down a `NoLimiter` branch. An anonymous request on a real-time hub path is
   instead metered per client IP: `IsAnonymousHubRequest`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:108`)
   selects a limited partition keyed on the client address (`:88-97`, key at `:92`), and every other
   anonymous request gets `NoLimiter` (`:98`). The step comment says the same
   (`MiddlewarePipelineBuilder.cs:109-112`). The bullet now carries the exception.
2. Anchors re-verified against current source: `CreateDefault()`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs:32-152`),
   the `RequestLocalization` call (`:48`), forwarded headers (`:50-55`, `Create()` at `:55`, comment
   `:52-54`), the HTTPS redirect (`:71-73`, comments `:59-63` and `:65-70`), the JSON body-size limit
   (`:83-87`), tenant resolution (`:99-105`, comment `:101-104`), the rate-limit comment
   (`:109-112`), the soft-deleted-user step (`:115-117`), output cache (`:132-134`), JWKS and OIDC
   discovery (`:136-147`, comment `:138-142`), controllers (`:149-151`), the edit methods
   (`:154-225`), `Build()` (`:257-290`, invariants `:259-262`, `:264-267`, `:269-272`, `:274-277`,
   `:279-282`, `:284-287`) and `IsCleartextHttp2` (`:365-371`, remarks `:360-364`); and the ADR-019
   citation in Context, whose forwarded-headers item 5 now sits at `019-rate-limiting.md:204-213`.

## Revision (2026-12-18)
Re-verified against current source. The nineteen-step order, the six `Build()` invariants, the
fitness function and the eight call sites hold as written; the anonymous half of the rate-limit bullet
and the scope of the Blazor host pipeline changed, and the anchors those files moved are refreshed.

1. **Anonymous traffic outside the hub paths has its own window.** `AnonymousPartition`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:53-83`)
   meters it per client address at `AnonymousPermitLimit` requests per minute (`:72-82`; default 300,
   `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:128`).
   Within that branch `NoLimiter` is left for a null or 0 setting
   (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:67-70`) and an unattributable address
   (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:74`). Infrastructure traffic (`/health`,
   `/alive`, `/.well-known`, routed gRPC endpoints) never reaches it, because the global partition
   exempts it first (`WebApplicationBuilderExtensions.RateLimiting.cs:129-132`, predicate `:73-77`). A
   caller that proves the trusted-caller secret is counted per visitor it forwards
   (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:103-121`). All seven
   service hosts set 0 in production (`MMCA.ADC/infra/main.bicep:2776`, `:3059`, `:3217`, `:3396`;
   `MMCA.Store/infra/main.bicep:2194`, applied at `:2540`, `:2697`, `:2869`) and under the AppHosts
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/BackgroundHopSettings.cs:52`,
   `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/BackgroundHopSettings.cs:51`); Helpdesk Web sets 300
   (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json:22`). Hub paths stay metered
   even at 0, because the hub test runs first
   (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:55`), and so do the endpoints under the
   named `wellknown` and `auth-ip` policies, which the setting does not touch. The rate-limit bullet
   now says so, and notes that the step comment (`MiddlewarePipelineBuilder.cs:109-112`) still
   describes the `NoLimiter` branch.
2. **What a reversed limiter loses is the per-user cap.** The Rationale said "the limiter stops
   limiting", which holds only where `AnonymousPermitLimit` is off: at a positive value every caller
   would be metered per client address instead. It now names the per-user cap, which stops engaging on
   every host.
3. **`UseMmcaBlazorWebPipeline` runs on the ADC and Store UI hosts only.** The Helpdesk UI host
   composes its own chain from the same public methods: `UseCommonUiForwardedHeaders()`
   (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs:103`), `UseCommonSecurityHeaders()`
   (`:104`) and `UseCommonRequestLocalization()` (`:118`). The Scope paragraph, the retired-costs
   trade-off and the security-headers trade-off now say so.
4. Anchors re-verified against current source: the anonymous branch, now in
   `WebApplicationBuilderExtensions.AnonymousRateLimiting.cs` (hub partition `:55-65`,
   `IsAnonymousHubRequest` `:158`) and called from `WebApplicationBuilderExtensions.RateLimiting.cs:136`;
   the call sites ADC Conference (`MMCA.ADC.Conference.Service/Program.cs:384`), Store Catalog
   (`MMCA.Store.Catalog.Service/Program.cs:120`), Store Sales (`MMCA.Store.Sales.Service/Program.cs:169`)
   and Helpdesk Web (`MMCA.Helpdesk.Web/Program.cs:163`), the other four confirmed unchanged;
   `UseMmcaBlazorWebPipeline`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:185`) with
   its forwarded headers (`:189`), security headers (`:190`) and request localization (`:216`); and
   the cross-ADR citations in Context (`019-rate-limiting.md:263-275`,
   `047-soft-deleted-user-session-revocation.md:73`, `073-multi-tenancy-model.md:177-178`).

## Related
[ADR-014](014-cqrs-decorator-pipeline.md) (the in-process sibling: one fixed decorator order for commands
and queries), [ADR-019](019-rate-limiting.md) (depends on forwarded headers before the limiter and on the
limiter after authentication), [ADR-047](047-soft-deleted-user-session-revocation.md) (depends on the slot
between authentication and authorization), [ADR-073](073-multi-tenancy-model.md) (depends on the slot
immediately after authentication), [ADR-027](027-multi-locale-i18n.md) (the request localization this
pipeline wires at `:48`), [ADR-012](012-grpc-host-transport.md) (the h2c transport the HTTPS-redirect
exemption exists for), [ADR-040](040-authenticated-output-caching-for-public-reads.md) (the output cache
at `:132-134`), [ADR-023](023-security-response-headers.md) (the edge middleware deliberately NOT in this
pipeline), [ADR-008](008-service-extraction-topology.md) (the extraction path this shared edge preserves).
