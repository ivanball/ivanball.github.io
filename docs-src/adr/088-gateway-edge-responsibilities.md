# ADR-088: Gateway Edge Responsibilities (and the Three It Declines)

## Status
Accepted (2026-08-18). **Extends [ADR-019](019-rate-limiting.md)** with a fourth, edge-tier layer whose
partition is the client address for every caller, signed in or not. ADR-019's service-tier global
limiter keys a signed-in caller on the user and, by framework default, an anonymous caller on the
client address; ADC and Store set that anonymous window to 0 on their services because this edge
meters each visitor, and nothing in the service-tier layers changes here. It also extends
[ADR-041](041-observability-and-telemetry.md)'s correlation id one hop outward, to the process that
sees a request first and its response last. [ADR-004](004-authentication-dual-fetch.md)'s validation
authority is **unchanged on purpose**: the gateway does not validate tokens, recorded below as a
rejection with a named trigger rather than as an omission. The framework half shipped in v1.154.0
(`MMCA.Common/CHANGELOG.md`) and both consumer gateways were wired to it in the same wave, so the
adoption statements below describe what each gateway does today.

**Revised 2026-08-27 (v1.163.0):** the framework now ships a **dedicated gateway package**,
`MMCA.Common.Gateway`, beside the `MMCA.Common.Aspire` edge kit this record originally described.
Three things change below: the one-package constraint in the Context is retired, a composition entry
point (`AddMmcaGateway`) joins the Decision, and the declines gain a companion list of
**delegations**, behaviors the gateway deliberately leaves to a layer better placed to perform them,
recorded so an audit reads them as decisions rather than as gaps. Both consumer gateways reference
the package in package mode (`MMCA.ADC/Directory.Packages.props:125`,
`MMCA.Store/Directory.Packages.props:14`).

**Revised 2026-08-31:** both consumers pin `MMCA.Common.Gateway` in lockstep with the rest of the
framework rather than on a version of its own (1.185.0 today, at the two lines cited above), and the
source citations below are refreshed against current line numbers. Nothing in the decision changes.

**Revised 2026-09-03:** the citations are refreshed again: the rate-limiting kit's anchors all moved
when the synthetic-traffic bypass tier (the 2026-09-01 amendment below) landed in the same two
files. Nothing in the decision changes.
Revised 2026-09-07 (health endpoints serve a cached report with single flight while keeping their
rate-limit bypass, and edge-shaped controls are no longer gateway-only: Store's storefront host
carries its own limiter and a circuit cap).

**Revised 2026-09-11:** the bypass tiers are **four**, not three. The 2026-09-07 security review added
a trusted-internal-caller exemption beside the synthetic-traffic one, recorded as a second amendment
below. Every rate-limiting citation is refreshed against current line numbers, which moved when that
code landed. Nothing else in the decision changes.

**Revised 2026-09-19:** both consumers pinned `MMCA.Common.Gateway` at 1.205.0 on that date, still in
lockstep with the rest of the framework rather than on a version of its own; the current pin is
1.232.0 in both (`MMCA.ADC/Directory.Packages.props:125`, `MMCA.Store/Directory.Packages.props:14`),
and the 1.185.0 figure above is the 2026-08-31 snapshot. Nothing in the decision changes.

**Revised 2026-09-25:** the bearer-delegation paragraph now records the one edge-authorization
difference between the two gateways: ADC's host evaluates the `anonymous` policy each route declares
through an authorization middleware pair, while Store's routes declare the same policy and its host
registers no authorization middleware, by design. Neither authenticates anyone. The ADC gateway
citations in the load-balancing delegation and the adoption trade-off are refreshed against current
line numbers. Nothing in the decision changes.

**Revised 2026-10-01:** both consumers now turn active destination probing off; see the Revision (2026-10-01) below.

Revised 2026-10-06: the edge correlation middleware now sanitizes a caller-supplied id, the gateway config filters are recorded as fixed for the process lifetime, and the citations are refreshed; see the Revision (2026-10-06) below.
Revised 2026-10-07: anchors refreshed after the v1.233.0 release; see the Revision (2026-10-07) below.
Revised 2026-10-21: `AddMmcaGateway` now fail-fast validates the nested gateway settings on both overloads, ADC's route-table comment now agrees with its no-fallback host, and anchors are refreshed after the v1.250.0 release; see the Revision (2026-10-21) below.
Revised 2026-10-26: edge 429s now carry a `Retry-After` header when the rejecting limiter has a hint, a gateway host takes a third framework package (`MMCA.Common.Azure`), and anchors are refreshed after the v1.261.0 release; see the Revision (2026-10-26) below.
Revised 2026-10-28: the Store gateway's source comments now match its five package references, its Azure calls and its disabled active probe, and anchors are refreshed after the v1.265.1 release; see the Revision (2026-10-28) below.
Revised 2026-11-12: `AddMmcaGateway` can install an opt-in connect-failure retry confined to a body-less GET or HEAD that never reached its destination, so the proxy-hop retry delegation now names its one exception, and the `Wire` anchors are refreshed; see What the edge delegates below.
Revised 2026-11-23: a trusted internal caller is now metered in its end visitor's window by default (`TrustedCallerMode.PerVisitor`) instead of being exempt from the per-IP and route limiters, the Gateway package adds a second request transform that strips the bypass headers and a Kestrel header-encoding post-configuration, gateway hosts take `MMCA.Common.Azure.Startup` rather than `MMCA.Common.Azure`, and anchors are refreshed after the v1.315.0 release; see the Revision (2026-11-23) below.
Revised 2026-12-01: the downstream health checks are tagged `Optional` instead of `Ready`, so they still run on `/health` and still fail as Unhealthy (availability tests alert) but never gate `/health/ready`, because one unreachable service made the single gateway unready and took every healthy route down (MMCA.Common v1.326.0); see the Revision (2026-12-01) below.
Revised 2026-12-03 (MMCA.Common v1.331.0): the edge limiter's `Retry-After` writer is the shared `RetryAfterRejection`, one source file linked into every package that registers a limiter, and the edge window keys an IPv6 /64 as one client (ADR-019); Decision item 2 is re-anchored. See the Revision (2026-12-03) below.
Revised 2026-12-06: both consumers meter the `/.well-known` discovery reads with a `wellknown` route policy beside the unconditional global bypass, neither consumer declares `HealthCheckDefaults` (active probing stays off through the framework default), the health-report cache's single flight is a shared round rather than a semaphore, and anchors are refreshed after the v1.338.0 release; see the Revision (2026-12-06) below.
Revised 2026-12-08: a refused top-level browser navigation to an `/auth/oauth/*` route is answered with a redirect to `/login?error=oauth_throttled` instead of a bare 429 (MMCA.Common v1.339.0), and the pin and bicep anchors are refreshed; see the Revision (2026-12-08) below.
Revised 2026-12-18: the gateway strips a client-supplied tenant header by default through a third request transform (MMCA.Common v1.342.0), the correlation middleware always rewrites the request header, the ADC gateway's throttled sign-in redirect is absolute to the UI, the relationship to ADR-019 is restated now that the service-tier global limiter also meters anonymous callers by default, the active-probing rationale rests on YARP's sole-destination routing, and anchors are refreshed; see the Revision (2026-12-18) below.

## Context
[ADR-008](008-service-extraction-topology.md) made the Gateway the only client entry point and gave it
three jobs: the route-to-service map, CORS, and forwarding the caller's `Authorization` header. Nothing
was added to it since. Meanwhile the service tier accumulated a standardized cross-cutting pipeline
(correlation id, rate limiting, forwarded headers, tenant resolution, output cache) that
[ADR-079](079-shared-http-middleware-pipeline.md) fixed into one ordered method, and that record
scopes the gateways **out** of it deliberately: a reverse proxy has no controllers, no localization and
no tenant context, so composing the service chain there would be wrong.

Scoping the gateways out was right, and it left a real gap, because three of those behaviors are not
service concerns at all. They are edge concerns the service tier had been performing one hop too late.
Before this record the gateway chains were four calls long and contained none of them: ADC registered
security headers, default endpoints, CORS, static files and a privacy endpoint around its forwarders
(`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:77`, `:117`, `:119`, `:120`, `:129`, `:134-135`),
and Store registered security headers, default endpoints and CORS
(`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:58`, `:64`, `:140`, `:142`, `:143`; both sets
of line numbers are as of the original 2026-08-18 record, before the edge kit landed). Neither
had a rate limiter or a correlation id of any kind.

**A correlation id minted per service is not a correlation id.** `CorrelationIdMiddleware` (ADR-041)
runs inside each service host and falls back to the W3C trace id when the client sends no
`X-Correlation-ID`. A browser call crossing the Gateway into two services therefore produced two
independent ids, neither present in the Gateway's own logs, and an operator holding the id from one
service could not find the request's first hop. The one process guaranteed to see every request
exactly once was the only one not stamping it.

**A service behind the Gateway is the wrong place to meter anonymous visitors.** When this record was
written, [ADR-019](019-rate-limiting.md) exempted anonymous traffic from the service-tier global
limiter for two stated reasons: Blazor Server fronts public browsing behind a single IP, so an
anonymous IP cap would throttle real visitors, and public reads are served from the output cache
anyway, so the backend they reach is already cheap. That exemption is no longer the framework default:
the global limiter meters anonymous callers per client address (`AnonymousPermitLimit`, default 300 a
minute,
`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:127-128`). ADC
and Store set it to 0 on every service (`MMCA.ADC/infra/main.bicep:2776`, `:3059`, `:3217`, `:3396`;
`MMCA.Store/infra/main.bicep:2194`, applied at `:2540`, `:2697`, `:2869`). The
templates give the reason: those services have internal-only ingress, so a window keyed on the
gateway's or a peer service's address would count every visitor as one client
(`MMCA.ADC/infra/main.bicep:2770-2775`, `MMCA.Store/infra/main.bicep:2188-2193`). Whether the services'
forwarded-headers step recovers the visitor's address there is a question ADR-019 records as not
settled by source. Both original
reasons are properties of a service sitting *behind* the Gateway. At the edge neither holds. The output cache that made an
anonymous read cheap lives behind the proxy, so a flood is paid for in full by the Gateway (accept,
route, forward, copy the response) before anything can be served from cache, and the fleet's only
shared choke point had no cap at all on the traffic class that most needs one.

**A gateway that is "healthy" while every downstream is unreachable still receives traffic.** The
Gateway's readiness endpoint reported only that the Gateway process was up. Azure Container Apps then
routed to it and it forwarded to services that were not answering, converting a downstream outage into
a wall of 502s from a replica the platform believed was ready. Readiness that fails on any one
downstream is no answer either: a single gateway fronts every route, so it would take the healthy
routes down with the failed one (item 3 below).

One packaging constraint shapes where the fix can live. A YARP host has no controllers, so it does not
take `MMCA.Common.API`, where `CorrelationIdMiddleware` and `AddCommonRateLimiting` live. At the time
of writing it referenced `MMCA.Common.Aspire` and nothing else in the framework, so anything the edge
owned had to be reachable from the Aspire package alone.

**That constraint is retired (2026-08-27).** A gateway host now takes three framework packages:
`MMCA.Common.Aspire` for the host-level kit above, `MMCA.Common.Gateway` for the YARP-level
composition below (the pair since 2026-08-27), and `MMCA.Common.Azure.Startup`, the startup slice
of the cloud adapters split out of `MMCA.Common.Azure` in v1.289.0, for the host's Key Vault
configuration source and Azure Monitor exporter (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/MMCA.ADC.Gateway.csproj:3`,
`:6`, `:7`, `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/MMCA.Store.Gateway.csproj:27-29`; called at
`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:75`, `:82` and
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:67`, `:74`). The Aspire and Gateway split is along a
real boundary rather than a packaging convenience: the Aspire kit registers **host** middleware and
health checks that any ASP.NET Core process could use, while the Gateway package registers YARP's own
extension points (config filters, transforms, per-route limiter policies) and therefore has to
reference YARP, which a service host has no reason to carry. Beside those it post-configures one
Kestrel option, the request-header encoding the correlation id needs (item 4 below). The Gateway
package also carries one piece of host middleware, `UseCommonForwardedHeaders()`
(`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/ForwardedHeadersExtensions.cs:36`), which both
gateway hosts call first so the per-client-IP window sees the real caller behind the ingress
(`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:183`,
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:170`).

## Decision
Ship a **gateway edge kit** in a `Gateway` namespace inside `MMCA.Common.Aspire`, owning exactly three
responsibilities, and record three more as deliberately declined. A fourth section, added 2026-08-27
with the `MMCA.Common.Gateway` package, records what the edge **delegates**: behaviors it does not
perform because another layer already performs them better, which is a different statement from
declining to own a behavior nobody performs.

### What the edge owns

**1. Correlation is ensured, not merely read.** `GatewayCorrelationMiddleware`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayCorrelationMiddleware.cs`) declares
`X-Correlation-ID` as a constant (`:38`). A caller-supplied value is not trusted as sent: `Sanitize`
(`:97`, called at `:73`) cuts it to `MaxLength` 64 characters (`:45`) and keeps it only when every
character is printable ASCII (the anchored pattern at `:51`, matched at `:104`), mirroring the service
middleware's own rule. When the header is absent or discarded the
middleware mints one from `Activity.Current?.TraceId`, falling back to `HttpContext.TraceIdentifier`
(`:73-75`), the same precedence ADR-041's service middleware uses. The mechanism that makes it *one*
id is that the value is always written back onto the **request** headers before forwarding (`:79`,
reasoning at `:77-78`), so a header sent several times collapses to the one value that is echoed: the
downstream service's own middleware then finds a single header already present and adopts it instead
of minting its own. The response echo is registered through
`Response.OnStarting` (`:82-86`), and the registration extension is `UseGatewayCorrelation()`
(`:122`).

The middleware is **context-free**, and that is a constraint rather than an accident of scope. Its only
constructor dependency is the `RequestDelegate` (`:31`): no `HttpContext.Items`, no logger, no scoped
service. The service-tier version sets a scoped `ICorrelationContext` that the CQRS logging decorators
read, and the Aspire package cannot reference the Application layer that declares that abstraction. The
edge version is therefore a deliberately smaller thing than its namesake, not a copy of it, and it
composes with a host that has no DI graph beyond YARP.

**2. Rate limiting at the edge counts anonymous callers, and chains a global concurrency cap behind
it.** `AddGatewayRateLimiting` installs a per-client-IP fixed window partitioned on
`Connection.RemoteIpAddress` with **no authentication exemption of any kind**
(`ClientIpPartition`, `.../Gateway/GatewayRateLimitingExtensions.cs:222`, the address read through
`ClientAddressKey.For` at `:258`, which keys an IPv6 /64 as one client per ADR-019, the window built by
`FixedWindowPartition` at `:300-315`), chained through `PartitionedRateLimiter.CreateChained` (`:395`)
with a process-wide concurrency limiter (`ConcurrencyPartition`, `:326`, the limiter at `:335`),
rejecting overage with 429 (`:386`). A rejection carries a `Retry-After` header, in whole seconds
rounded up, whenever the rejecting lease has a retry hint: `RetryAfterRejection.WithRetryAfterHeader`
(`MMCA.Common/Source/Build/RateLimiting/RetryAfterRejection.cs:60`, formatting at `:45`) wraps the
`OnRejected` callback (assigned at `GatewayRateLimitingExtensions.cs:390`), so the fixed window sends
the header and a concurrency rejection, which has no hint, sends none. The same wrapper turns one
rejection into a redirect: a refused top-level browser navigation (a `GET` judged by `Sec-Fetch-Dest`,
then `Sec-Fetch-Mode`, then an `Accept` asking for HTML) to an `/auth/oauth/*` route
(`RetryAfterRejection.cs:89-109`, case-insensitive path match at `:118`) is answered with
`Cache-Control: no-store` and a redirect to `/login?error=oauth_throttled`, prefixed by
`OAuth:UIBaseUrl` when that key is set (`:71-75`, error code `:29`, key `:36`); the `Retry-After`
header is written first (`:64-67`), so the redirect still carries it when the lease has a hint. It
matters at the ADC edge, whose gateway proxies the external sign-in routes
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/OAuthController.cs:19`) under its
`/Auth/{**catch-all}` route (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:120`). The ADC
gateway container sets `OAuth__UIBaseUrl` to the UI origin whenever any external provider is configured
(`MMCA.ADC/infra/main.bicep:3607-3609`, `hasAnyOAuth` at `:220`), the same value the Identity container
carries (`:2900`), so its redirect is absolute and lands on the UI's login page rather than on the
gateway's own `/login` (reasoning at `:3603-3606`). Store's gateway has the
same `/Auth` route (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:111`) but Store offers
no external sign-in
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs:69`),
so no `/auth/oauth/*` request reaches it. Every other rejection stays a 429.
The window is a
`RemainingWindowFixedWindowRateLimiter`
(`MMCA.Common/Source/Build/RateLimiting/RemainingWindowFixedWindowRateLimiter.cs:31`) rather than the
framework's fixed window, so the hint is the time actually left in the window, not the whole window
(`GatewayRateLimitingExtensions.cs:304-306`). `RetryAfterRejection` is one source file compiled as an
internal type into each of the four packages that register a limiter, the Gateway package among them
(`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/MMCA.Common.Gateway.csproj:24`), because that package
references no MMCA project (`RetryAfterRejection.cs:17-21`). The named per-route policies of
`MMCA.Common.Gateway` chain the same writer onto the shared `OnRejected` slot
(`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/RateLimiting/GatewayRoutePolicyExtensions.cs:82`). The two limiters answer different failures: the window answers one noisy
source, and the concurrency cap answers total in-flight work regardless of how many sources produced
it, which is the failure a per-IP window structurally cannot see. Defaults live in
`GatewayRateLimitingSettings` (section `"GatewayRateLimiting"`,
`.../Gateway/GatewayRateLimitingSettings.cs:53`): `PermitLimit` 120 (`:62`) per `WindowSeconds` 60
(`:66`), `GlobalConcurrencyLimit` 200 (`:76`).

**The settings are validated twice, because there are two ways in.** The configuration overload binds
through `AddOptions().Bind(section).ValidateDataAnnotations().ValidateOnStart()`
(`GatewayRateLimitingExtensions.cs:358-361`), so a host with an out-of-range value refuses to boot,
which is [ADR-070](070-fail-fast-configuration-contract.md)'s contract exactly. That alone would not be
enough here: the limiter closes over an eagerly-bound copy rather than resolving `IOptions` per
request, and a caller can hand settings straight to the object overload without passing through the
options pipeline at all. So the overload every path funnels into runs
`Validator.ValidateObject(settings, ..., validateAllProperties: true)` at registration (`:382`, with
the reasoning stated inline at `:379-381`). The `[Range]` bounds on the three numeric settings
(`GatewayRateLimitingSettings.cs:61`, `:65`, `:75`) are therefore load-bearing on both paths: an
invalid `PermitLimit` throws where it is configured, not at the first throttled request.

Bypasses are two-tier as first recorded, and two secret-gated tiers joined them in the amendments
below (synthetic traffic on 2026-09-01, a trusted internal caller on 2026-09-07), so four exist
today. The tiers are different kinds of thing. **Infrastructure bypasses are
unconditional**: `/health`, `/alive` and `/.well-known` are hard-coded
(`GatewayRateLimitingExtensions.cs:86`, matched by path segment, case-insensitively, `IsBypassed` at
`:98-107`, the comparison at `:106`), because
throttling them in the global window takes down probes and token validation (ADR-004's JWKS
discovery) as a side effect of throttling traffic. The global bypass is not the whole story for
`/.well-known`: both consumers meter the JWKS and OIDC discovery reads with a separate, looser named
route policy, `wellknown`, at 60 per 60 seconds per client IP
(`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:66-70`, applied to the two discovery
routes at `:178` and `:184`; `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:44-49`,
applied at `:142`), so a scraper hammering the Identity service through those documents is capped
while a validator's metadata refresh stays far below the limit. **Application bypasses are
configuration**, through `BypassPathPrefixes`
(`GatewayRateLimitingSettings.cs:87`, empty by default), and each consumer sets its own list in the
gateway's `appsettings.json` beside the `ReverseProxy` route table that same file now declares
([ADR-089](089-gateway-topology-owned-by-configuration.md)). The two entries are recorded here so they
are not rediscovered as incidents: Store's Stripe webhook route (`/Payments/{**catch-all}`, bypassed
by the `"/Payments"` prefix at
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:20`, route match at `:162`), because a 429
to Stripe is a retry and eventually a disabled endpoint, which silently stops every payment update
([ADR-084](084-stripe-webhook-ingress.md)); and ADC's SignalR hub route (`/hubs/{**catch-all}`,
bypassed by the `"/hubs"` prefix at
`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:25`, route at `:346-350`), because a
negotiate-plus-reconnect storm from one office's shared address is exactly the pattern a per-IP window
misreads as abuse ([ADR-039](039-live-channel-push.md)).

**A request with no attributable client IP is not limited.** It gets
`RateLimitPartition.GetNoLimiter` (`GatewayRateLimitingExtensions.cs:263`, the reasoning inline at
`:261-262`) rather than sharing one
bucket with every other unattributable request, which is the same fail-open posture [ADR-019](019-rate-limiting.md)
records for `auth-ip` and for the global limiter's anonymous window, for the same reason: a shared "unknown" bucket is
a single tripwire that one misbehaving caller pulls for everyone behind it.

**Amendment (2026-09-01): a third, secret-gated bypass tier for synthetic traffic.** The two tiers
above assume every caller is a real client. A capacity proof is not: both consumers run a monthly
single-runner k6 read-load test against production through the gateway
(`MMCA.ADC/.github/workflows/load-test.yml`, `MMCA.Store/.github/workflows/load-test.yml`), and the
whole run arrives from ONE runner IP at roughly 100 requests per second, which the per-IP window
(120 per 60 s) reads as exactly the flood it exists to stop. The first scheduled runs after the edge
limiter shipped failed on 2026-09-01 with 96% 429s in both apps (ADC run 33500095682, Store run
33499906085), and ADC's `load-freshness` deploy gate keys off the last green run, so an unfixed
limiter would have blocked every ADC deploy from 2026-09-05. Raising `PermitLimit` for everyone or
adding the read paths to `BypassPathPrefixes` would have removed the protection from the very
surface it guards, and lifting the limit from the load-test workflow via a temporary container-app
revision would have made a workflow that promises to be read-only mutate production twice a month.
The framework instead gained a **synthetic-traffic bypass** (v1.180.0): a request carrying the
configured header (`SyntheticTrafficHeaderName`, default `X-Synthetic-Traffic-Key`,
`GatewayRateLimitingSettings.cs:96`) whose single value matches the configured secret
(`SyntheticTrafficSecret`, `:120`) takes the same no-limiter partition as the two tiers above on BOTH
chained limiters: `IsSyntheticTraffic` (`GatewayRateLimitingExtensions.cs:125`) feeds the one
`IsExemptFromLimiters` predicate (`:204-207`) that each partition consults (`:252` and `:333`). It is
off by default (a null or blank secret disables it, `:178-181`), the comparison is constant-time
(`CryptographicOperations.FixedTimeEquals`, `:192`), exactly one header value is accepted (`:184`),
and a configured secret shorter than 32 characters fails at registration under the ADR-070 contract
(`[StringLength(int.MaxValue, MinimumLength = 32)]`, `GatewayRateLimitingSettings.cs:119`). The secret
is a deployment concern, never a checked-in setting: each consumer injects
`GatewayRateLimiting__SyntheticTrafficSecret` into its gateway from Key Vault the same way it injects
the SMTP password, and the k6 workflow sends the header from the matching repository secret. This
tier is for load and capacity proofs only; a monitoring probe belongs on the always-bypassed
infrastructure paths, and an application route that needs relief belongs in `BypassPathPrefixes`.

**Amendment (2026-09-07): a fourth tier, the trusted internal caller.** The synthetic-traffic tier
answers a load runner, and the 2026-09-07 security review found the same mechanism was needed for a
component the deployment owns. A server-rendered UI host makes every back-end call, token refresh
above all, from ONE container address on behalf of every signed-in visitor, so the per-IP window
collapses the whole site into a single partition and starts answering 429 as soon as the site is
busy: the limiter throttles the application rather than a caller. `TrustedCallerSecret`
(`GatewayRateLimitingSettings.cs:158`) with `TrustedCallerHeaderName` (default
`X-Internal-Caller-Key`, `:130`) generalizes the tier above from a load-test runner to any internal
caller the deployment trusts. The two share one implementation, so the guarantees are identical
rather than merely similar: `IsTrustedInternalCaller` (`GatewayRateLimitingExtensions.cs:161`) and
`IsSyntheticTraffic` (`:125`) both call `PresentsSecret` (`:176`), which is off when no secret is
configured (`:178-181`), rejects a multi-valued header (`:184`) and compares in constant time
(`:192`). **A proven trusted caller is metered per visitor, not exempt, by default.**
`TrustedCallerMode` defaults to `PerVisitor` (`GatewayRateLimitingSettings.cs:168`, documented at
`:161-167`). The per-IP partition tests `IsTrustedInternalCaller` first (`GatewayRateLimitingExtensions.cs:230`)
and, in that mode, reads the end visitor's address from the right-most `X-Forwarded-For` entry the
trusted caller wrote (`TrustedCallerVisitorIp`, `:280-297`); the request then counts in that
visitor's own fixed window, the same partition a direct request from that address takes, and the
address is stamped into `HttpContext.Items` under `TrustedCallerVisitorIpItemKey` (`:76`, set at
`:248`). The trusted caller takes the no-limiter partition only when the mode is `Exempt`, when no
parseable visitor address is present, when the path is bypassed or when the request is also proven
synthetic traffic (`:236-244`); that branch stamps `TrustedInternalCallerItemKey` instead (`:67`,
set at `:242`). The named per-route policies of `MMCA.Common.Gateway` follow the same items: a
visitor address keys the route policy on that visitor, so `auth-tight` applies per visitor, and
only the exempt stamp takes the no-limiter partition
(`RateLimiting/GatewayRoutePolicyExtensions.cs:122-126`, `:127-129`, the keys at `:40` and `:49`).
The concurrency ceiling still exempts every proven trusted caller in both modes, because it bounds
replica load rather than a visitor (`GatewayRateLimitingExtensions.cs:333`, reasoning at `:317-320`),
and synthetic traffic goes through the same `IsExemptFromLimiters` predicate (`:204-207`). Neither
consumer's checked-in configuration sets `TrustedCallerMode`, so both run the `PerVisitor` default
unless an operator overrides it. ADC's runbook documents a
`GatewayRateLimiting__TrustedCallerMode=Exempt` environment override
(`MMCA.ADC/infra/OPERATIONS.md:848`, command at `:897`), so the deployed mode is not determinable
from source.
A configured secret shorter than 32 characters fails at registration
(`GatewayRateLimitingSettings.cs:157`). The secret is deployment data on both sides of the boundary:
each consumer injects `GatewayRateLimiting__TrustedCallerSecret` into gateway and UI container alike
from Key Vault (`MMCA.ADC/infra/main.bicep:3602` and `:3768`, `MMCA.Store/infra/main.bicep:2994-2995` and
`:3118`), and the client half is framework code, `AddTrustedCallerHeader`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:121`, attaching
`TrustedCallerHandler`, `Security/TrustedCallerHandler.cs:35`, at `:156`). It identifies a component you
deployed, never a browser, so it must never reach client-side code.
[ADR-019](019-rate-limiting.md) records the same tier from the limiter-policy side.

**3. Downstream checks report on `/health`; they gate neither readiness nor liveness.**
`AddGatewayDownstreamHealthChecks(params string[] serviceNames)`
(`.../Gateway/GatewayHealthCheckExtensions.cs:135`) registers one check per named downstream with an
`HttpClient` whose `BaseAddress` is the Aspire service-discovery name `http://{name}` (`:199`),
deduplicated through a registry so a repeated name cannot double-probe (`:181`, `:186`). Each
check probes `/alive` (`DownstreamServiceHealthCheck.cs:48`) under a 2 second budget
(`GatewayHealthCheckExtensions.cs:86`) applied at both the client (`:200`) and the registration
(`:246`), reports `Unhealthy` on failure (`:244`) and carries the `Optional` tag (`:245`). A second
overload (`:153-156`) takes `GatewayDownstreamHealthCheckOptions`, whose `ProbeVersion` pins the HTTP
version the probe requests (negotiated by default), and the probe client has the standard resilience
handler stripped (`:208-225`), because a retry inside a two second budget only turns a healthy
downstream into a timed-out one.

The tag is the whole design. The Aspire defaults map `/health` to every check
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs:154`), `/alive` to checks
tagged `Live` (`:160`) and `/health/ready` to everything not tagged `Live` or `Optional` (`:176`), so
an `Optional`-tagged downstream check reaches `/health` and neither probe. Readiness stays off the
downstreams because a deployment usually runs one gateway in front of every route: a gateway made
unready by one downstream outage stops serving the healthy routes too, so one failed service becomes
a whole-site outage, and a downstream that scales to zero or rolls a deployment looks like one
(`GatewayHealthCheckExtensions.cs:117-123`). Liveness stays process-local because restarting the
gateway fixes nothing about a downstream outage (`:124`). The gateway's readiness is its own warm-up,
and a request to a service that is down fails on that service's routes alone (`:125-126`). The
failure status stays `Unhealthy` rather than `Degraded` because `/health` answers 503 only for
Unhealthy, so an availability test or dashboard polling the gateway's `/health` still alerts on a
downstream outage, and the report names the service that failed (`:129-132`). That is
[ADR-025](025-startup-warmup-readiness.md)'s split, applied to a dependency rather than to a startup
task: `/alive` answers "is this process wedged", `/health/ready` answers "can this process do useful
work", and only `/health` reports on what the process fronts.

**4. One call composes the YARP-level extension points (2026-08-27).** `AddMmcaGateway` has two
overloads on `IReverseProxyBuilder`
(`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewayReverseProxyExtensions.cs:56` taking
`IConfiguration`, `:82` taking a `GatewaySettings` instance), and both funnel into one `Wire` method
(`:100`) that first validates the settings with `GatewaySettingsValidator.ThrowIfInvalid` (`:105`,
reasoning at `:102-104`) and then registers, in order: the named per-route rate-limiter policies
(`:106`), the connect-failure retry only when `MmcaGateway:Retry:Enabled` is true (`:108-111`,
described under the delegations below), a `KestrelServerOptions` post-configuration that reads
`X-Correlation-ID` as Latin-1 so a non-ASCII value reaches the correlation middleware's sanitizer
instead of failing the request with a 400 (`:114`, `GatewayHeaderEncoding.cs:6-13`), the cluster
profile config filter that owns each cluster's `HttpRequest` version policy (`:117`), the
health-check defaults filter (`:118`), the trace-header transform (`:119`), the bypass-header
transform (`:120`) and, unless `MmcaGateway:ForwardTenantHeader` is true (default false,
`GatewaySettings.cs:59`), the tenant-header transform (`:122-126`). Filter order carries no meaning and
the type says so: the two filters own disjoint parts of a cluster and neither reads what the other
wrote (`:47-50`). Settings bind from the `"MmcaGateway"` section (`GatewaySettings.cs:16`) through
`ValidateDataAnnotations().ValidateOnStart()` (`GatewayReverseProxyExtensions.cs:63-66`), the same
ADR-070 contract the rate-limit settings honor. Because `ValidateDataAnnotations` does not recurse
into the nested trace-header and health-check objects, the configuration overload also registers
`GatewaySettingsValidator` as an `IValidateOptions<GatewaySettings>` (`:70-71`, reasoning at
`:68-69`), and the registration-time `ThrowIfInvalid` in `Wire` covers BOTH overloads, so a blank
trace-header name fails at startup rather than throwing on every proxied request (`:102-104`). The
per-route policies are additionally validated
at registration with `Validator.ValidateObject`
(`RateLimiting/GatewayRoutePolicyExtensions.cs:73`, reasoning at `:53-57`), because the limiter
factory closes over each policy object (`:91`, handed to `AddPolicy` at `:92`), so a bad value would otherwise surface only at the
first throttled request.

**It registers services and maps nothing, and it does not load the route table.** The host still
calls `MapReverseProxy()` and `UseRateLimiter()` itself (`GatewayReverseProxyExtensions.cs:52-53`),
and `LoadFromConfig` stays the host's call because which section owns the routes, and whether they
come from configuration at all, is a host decision (`:25-28`). That keeps
[ADR-089](089-gateway-topology-owned-by-configuration.md)'s "the route table is the consumer's data"
intact: this package supplies behavior around the table, never the table.

### What the edge declines

**Edge JWT pre-validation is deferred, and the deferral is the decision.** The obvious next move is to
validate the bearer token at the Gateway and reject an invalid one before it costs a forward. It is not
being made. [ADR-004](004-authentication-dual-fetch.md) puts validation authority in the services, and
a second validator does not add a check, it adds a second truth: two processes reading two JWKS caches
can disagree across a key rotation, and the one that rejects is the one the caller sees. The Gateway
would also acquire issuer and JWKS configuration it does not have today, making an Identity outage a
Gateway outage, and it would have to decide what to do about ADR-022's cookie-carried browser sessions,
which are not bearer tokens at all. The saving is one forward of a request the service was going to
reject in microseconds anyway.

The trigger to revisit is measured rather than felt: when invalid-or-absent-token traffic becomes a
material share of forwarded volume (visible in the edge limiter and downstream signals this record
adds), pre-validation becomes a cost argument instead of a correctness argument and can be taken then,
with the services **still** validating.

**The limiter is in-memory, per replica.** No Redis, no shared counter, and the type documents itself
that way (`GatewayRateLimitingSettings.cs:11-22`). With N Gateway replicas the effective ceiling is N
times `PermitLimit`, the same multiplication ADR-019 records for its own per-process limiters and only
partly retired there with its Redis option. It is accepted here rather than solved: the edge limiter
exists to bound a flood, not to meter a quota, and an approximate ceiling that needs no network call
and cannot fail is the right shape for the one process the whole fleet sits behind.

**The kit adds no authorization, no path or body rewriting and no response shaping.** Everything that
depends on knowing who the caller is or what the payload means stays behind the proxy, which is what
keeps the Gateway a transport concern and keeps ADR-008's extraction reversible.

**Narrowed 2026-08-27.** This originally read "no request rewriting", and the Gateway package now
adds three request transforms. `GatewayTraceHeaderTransformProvider` removes and re-adds
`X-MMCA-Route` and `X-MMCA-Cluster` on every proxied request
(`.../MMCA.Common.Gateway/Transforms/GatewayTraceHeaderTransformProvider.cs:60-71`, header names
defaulted at `GatewaySettings.cs:220`, `:223`). `GatewayBypassHeaderTransformProvider`
(`Transforms/GatewayBypassHeaderTransformProvider.cs:20`) removes the edge limiter's trusted-caller
and synthetic-traffic headers from every proxied request (`:55-60`), so a bypass secret proves
itself to the edge and never travels to a downstream. `GatewayTenantHeaderTransformProvider`
(`Transforms/GatewayTenantHeaderTransformProvider.cs:25`) removes the tenant header a client sent
(`Tenancy:HeaderName`, default `X-Tenant-Id`, `:31`, `:64-68`) from every proxied request (`:57-61`),
because a service that sets `Tenancy:TrustTenantHeader` would otherwise let a caller name its own
tenant (`:10-16`). A deployment whose own trusted edge sets the header in front of the gateway opts
out with `MmcaGateway:ForwardTenantHeader` (`GatewaySettings.cs:52-59`); neither consumer does. The trace exception is deliberate and narrow: it stamps
**which route and cluster YARP selected**, a fact only the proxy knows and one a downstream cannot
reconstruct, which is the same argument that made correlation an edge responsibility. It reads
nothing from the request and changes nothing a downstream parses. The decline that stands is the one
that matters: no path rewriting, no body rewriting, no response shaping, and nothing that depends on
the payload's meaning. ADR-089 anticipated this exact tension and left it open
(`089-gateway-topology-owned-by-configuration.md`, the "nothing prevents one from appearing" residual
in its Trade-offs); this is the answer, and the answer is three header-only transforms, each with
a stated reason, rather than an open door.

### What the edge delegates (2026-08-27)

Three behaviors a reader expects to find in a reverse proxy are absent on purpose, because a layer
better placed to perform them already does. They are recorded here so an inventory of the gateway
reads them as decisions rather than as omissions.

**Bearer validation is delegated to the backends; the gateway forwards.** This is the same decision
as the JWT decline above, stated from the delegation side, and the `MMCA.Common.Gateway` package
does not revisit it: nothing in it calls `AddAuthentication`, `AddJwtBearer`, `AddAuthorization` or
`RequireAuthorization`, and neither consumer gateway host registers an authentication scheme
(`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs`,
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`). The two hosts differ on authorization, and
the difference changes nothing about the caller: both route tables declare `"AuthorizationPolicy":
"anonymous"` on every route, and only ADC evaluates the declaration. ADC registers the authorization
middleware pair (`AddAuthorization` at `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:129`,
`UseAuthorization` at `:233`, the reasoning inline at `:115-128` and `:230-232`) so that each route's
declared policy is read rather than implied, with the framework fallback policy deliberately not
adopted, because it ships in `MMCA.Common.API` and would pull the MVC stack into a pure YARP host
(`:125-128`). Store's routes declare `anonymous` as well, but its host registers no authorization
middleware, by design (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:52-56`). With no
authentication scheme on either host, an evaluated `anonymous` policy admits every request, so both
gateways still forward every bearer untouched to the service that validates it. The `Authorization` header travels on
YARP's default request-header copy rather than through a transform of its own: the three transforms the
package installs touch five headers by default and no others, and `Authorization` is not one of them
(`Transforms/GatewayTraceHeaderTransformProvider.cs:60-71`, `Transforms/GatewayBypassHeaderTransformProvider.cs:55-60`,
`Transforms/GatewayTenantHeaderTransformProvider.cs:57-61`), and neither gateway's
`appsettings.json` declares a `Transforms` block. Store states the posture in the host itself
(`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:12-13`, "services validate JWTs themselves;
the gateway just forwards the Authorization header transparently") and again in its project file
(`MMCA.Store.Gateway.csproj:6-7`, "no JWT middleware"). The backends validate through JWKS discovery
against the authority (`AddForwardedJwtBearer`,
`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs:52`,
its `AddJwtBearer` at `:84` inside `AddForwardedJwtBearerCore` (`:77`), `Authority` at `:86`), served by `MapJwksEndpoint`
(`.../MMCA.Common.API/Startup/Endpoints/JwksEndpointExtensions.cs:43`). Adding validation at the edge would
give the gateway issuer and key-discovery configuration it does not have, which is the coupling the
decline above rejects: an Identity outage would become a Gateway outage.

**Load balancing is delegated to Azure Container Apps ingress.** No `LoadBalancingPolicy` appears
anywhere in the framework, in either consumer gateway's configuration, or in either repository's
bicep. It is not needed, because **every cluster fronts exactly one destination**: an Aspire
service-discovery name (`http://identity`, `http://conference`) that ACA ingress resolves and
balances across the replicas behind it. ADC declares five clusters with one destination each
(`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:352`, destinations at `:355`, `:364`,
`:373`, `:382`, `:387`) and Store three (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:170`,
destinations at `:177`, `:186`, `:191`), resolved through `AddServiceDiscoveryDestinationResolver`
(ADC `Program.cs:174`, Store `Program.cs:161`) against the bicep address book
(`MMCA.ADC/infra/main.bicep:3579-3582`). The shape is not incidental: both repositories **pin it as
an invariant**, asserting that each cluster contains a single destination
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs:297`,
`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/RouteMapTests.cs:322`). A second destination in
a cluster would be the gateway balancing across replicas the platform is already balancing across,
with two schedulers holding different opinions about which instance is healthy.

**Proxy-hop retries are delegated to client-side resilience, with one opt-in exception for a request
that never reached its destination.** By default the gateway retries nothing: `MmcaGateway:Retry:Enabled`
is false (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewaySettings.cs:74`), YARP's own
forwarder client factory stays in use (`:70-73`), and no Polly pipeline appears in the package or in
either host. Retries live in the client the user is waiting on, where the UI service base classes
run a Polly exponential-backoff-with-jitter policy declared on `AuthenticatedServiceBase`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs:41`,
built by `BuildRetryPolicy` at `:414`, backoff with jitter in `DefaultBackoff` at `:372`; executed
in the two `SendRequestAsync` overloads at `:185` and `:213`, which `EntityServiceBase` inherits),
and that policy itself refuses to resend a POST or PATCH without an `Idempotency-Key` once it may
have been sent (`IsRetryableException`, `:358`, rule at `:350-357`), while the server-to-server
budget is deliberately one retry beyond the initial attempt
(`.../MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs:32`, the up-to-16x storm argument at
`:23-30`). The decisive reason is [ADR-017](017-request-idempotency.md): the `Idempotency-Key` is
minted client-side and held constant across that client's own attempts, and it appears nowhere in
the gateway package or either gateway host. A proxy-hop retry would therefore be a replay with
nothing attached to make it safe, on a write the proxy cannot inspect to know whether replaying it
is harmless. Retrying where the key is is the only version that is correct.

**The opt-in connect-failure retry.** A host that sets `MmcaGateway:Retry:Enabled` to true (the
`Retry` block at `GatewaySettings.cs:50`, documented at `:62-67`) gets a retrying forwarder client
factory in place of YARP's (`GatewayReverseProxyExtensions.cs:108-111`, registered at `:162`), which
installs `GatewayConnectRetryHandler` as the outermost handler of every cluster client, so a retried
attempt runs the whole inner pipeline again
(`Forwarding/GatewayRetryForwarderHttpClientFactory.cs:64-68`). It retries only a request that
cannot have reached the destination. The request must be a GET or HEAD with no content
(`Forwarding/GatewayConnectRetryHandler.cs:36-38`), and the attempt must have thrown an
`HttpRequestException` whose `HttpRequestError` is `NameResolutionError`, `ConnectionError` or
`SecureConnectionError` (`:41-44`), the same before-send rule the gRPC client applies
([ADR-009](009-resilience-and-recovery-objectives.md)). Every other request goes straight to the
inner handler (`:30-32`), so a POST, PUT, PATCH or DELETE is never retried, and neither is a GET or
HEAD that carries a body; for a retryable request, a response of any status, any other exception and
a cancelled request pass through untouched (the exception filter at `:55-58`). The budget is
`MaxRetryAttempts` extra attempts after the first, default 1 and range 1 to 3
(`GatewaySettings.cs:77-78`), each after `Delay`, default 200 milliseconds and at most 5 seconds
(`:81-82`), waited on the injected clock (`GatewayConnectRetryHandler.cs:70-73`). Both ranges are
validated with the other nested settings (`GatewaySettingsValidator.cs:55`). When the budget is spent
the filter stops catching and the last exception propagates unchanged, so YARP still answers its usual
502 and the passive health policy counts one failure (`GatewayConnectRetryHandler.cs:11-14`); each
retry logs one Warning naming the method, the destination authority and the error (`:77-79`). This
does not reopen the delegation above: the ADR-017 argument is about replaying a request the
destination may already have acted on, and a connect failure on a body-less GET or HEAD is a request
it never received. A host that composed its own `IForwarderHttpClientFactory` keeps it: enabling the
retry beside one fails registration, naming the existing factory
(`GatewayReverseProxyExtensions.cs:148-154`).

**Active destination probing is available and off by default, and both consumers leave it off.** The
package can apply YARP health-check defaults to any cluster that declares none
(`Configuration/GatewayHealthCheckDefaultsConfigFilter.cs`, additive-only: an existing block is kept
verbatim, `:30-31`, class doc at `:9-14`). **Passive** checking is the default that is on
(`GatewaySettings.cs:174`, `TransportFailureRate` at `:178`, 60 second reactivation at `:181`),
because YARP watches the forwarded responses it is already making, so it costs no extra traffic
(`:167-170`). **Active** probing is opt-in (`Enabled` defaults to `false`, `:192`, reasoning at
`:184-188`: an extra probe per destination per interval is real traffic and real cost, and passive
checks already eject a destination failing the requests the gateway cares about); when enabled it
probes `/alive` (`:210`) on the `ConsecutiveFailures` policy (`:196`) every 10 seconds
(`:199`) under a 5 second budget (`:202`). `/alive` rather than `/health` is its own decision:
readiness on a downstream flips during that downstream's rolling deployment, and ejecting a
destination for that is the gateway reacting to a healthy deployment as if it were an outage
(`:204-208`). Neither consumer declares a `HealthCheckDefaults` block: both rely on the framework
default, which is off, and say so beside the `MmcaGateway` section. Every cluster fronts one
Container Apps address, so a probe has no healthy peer to steer traffic to: both configuration files
state that YARP's default `HealthyOrPanic` policy still sends traffic to a sole destination marked
unhealthy, and the framework filter sets no policy of its own
(`Configuration/GatewayHealthCheckDefaultsConfigFilter.cs:44`), so the marking changes no routing. Each
probe also bills an otherwise idle downstream replica at the active rate (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:51-54`,
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:26-31`). Both pin the effective result
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/GatewayHardeningTests.cs:85-90`,
`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/MmcaGatewayTests.cs:88`, `:137`), so the default is
off, the deployed answer is off, and passive checking stays on in both.

## Rationale
- **The edge is the only place that sees a request exactly once.** That is what makes ensure-at-the-edge
  correct and mint-per-service wrong: not that the service version is broken, but that it runs after
  the point where uniqueness is free.
- **The edge is where anonymous callers are counted, except on the paths it bypasses.** The Gateway
  sees each visitor's own address and pays for anonymous traffic before an output cache can help, so it
  counts callers per client address. The settings documentation says a service behind it sees only the
  Gateway's address (`GatewayRateLimitingSettings.cs:55-60`); [ADR-019](019-rate-limiting.md) records
  why source does not settle that. ADC and Store turn the service tier's general anonymous window off
  and leave that count to the edge. A configured bypass path is outside it, so there a 0 on the service
  matters:
  - ADC bypasses `/hubs` (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:25`), and the
    service counts anonymous hub requests in a separate window that stays on when the general one is 0
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:55-65`).
  - Store bypasses `/Payments` (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:20`), its
    route names no limiter policy (`:159-163`), and the anonymous Stripe webhook action carries no
    rate-limit attribute
    (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/PaymentsController.cs:72-92`), so
    no request limiter counts anonymous calls to it at either tier. Its bounds are the 1 MB request cap
    (`:91`) and the Stripe signature check.
- **A chained concurrency limiter answers the failure a window cannot.** A per-IP window is blind to
  ten thousand distinct addresses each behaving politely; a concurrency cap is blind to one address
  being rude but never lets in-flight work exceed what the process can carry. Neither alone bounds the
  Gateway's load.
- **Bypasses are split by kind because they fail differently.** A health probe or JWKS fetch caught in
  the general traffic window is an immediate self-inflicted outage, so the global bypass is not a
  setting. A throttled webhook or hub is application-specific and its correct list differs per app,
  so it is. Metering the discovery reads with their own looser route policy (`wellknown`) does not
  contradict this: that budget is sized for the documents alone, far above a validator's refresh, so
  it caps a scraper without letting ordinary traffic starve token validation.
- **`Optional`, neither `Ready` nor `Live`, keeps a downstream failure on its own routes.** Wiring
  downstream probes into liveness turns a recoverable downstream blip into a fleet-wide restart at
  the worst moment, and wiring them into the readiness of the one gateway that fronts every route
  turns one service's outage into a whole-site outage. Tagged `Optional`, the checks still surface
  the failure on `/health` without either self-inflicted consequence.
- **Declining JWT validation is a real decision with a cost.** It is recorded because the alternative
  is that someone reads the edge kit, notices the obvious missing piece, and adds it without knowing
  ADR-004 already placed the authority elsewhere.

## Trade-offs
- **The limiter closes over an eagerly-bound copy of the settings**
  (`GatewayRateLimitingExtensions.cs:363-364`, consumed at `:397` and `:399`), so an
  `IOptionsMonitor` reload never reaches it. Validation is not the gap (both paths validate, see the
  Decision), but liveness of the value is: changing a limit is a restart, not a config push, which is
  the opposite of what "it is
  a configuration section" usually implies. The double validation is itself a consequence of that
  shape rather than belt-and-braces, so the two must stay in step: a future change that made the
  limiter resolve `IOptions` per request would make the registration-time check redundant, and one
  that added a third construction path would need to route through the same overload to keep it.
- **Per-replica limits mean the configured number is not the enforced number.** An operator reading
  `PermitLimit` 120 sees a per-replica figure; the fleet ceiling depends on how many Gateway replicas
  are running at that instant, so it rises exactly when the load that motivated it arrives.
- **Fail-open on an unknown IP is a hole with a name.** A caller who can arrive without an attributable
  address is unlimited at the edge. The alternative (one shared bucket) is worse, and this is still a
  hole.
- **`BypassPathPrefixes` is a prefix match, so it is only as precise as the value given.** A broad
  prefix exempts more than intended and nothing warns; the two entries named above are narrow, and a
  third added carelessly is an unlimited path through the only choke point.
- **Downstream health checks add fan-out, and readiness no longer signals a dead downstream.** Every
  Gateway replica probes every named downstream on the health interval. Because the checks are
  `Optional`, the platform keeps routing to the Gateway while a downstream is down, and requests for
  that service's routes fail there; the signal is the Unhealthy `/health` report and the
  availability tests that poll it (`GatewayHealthCheckExtensions.cs:129-132`), not a replica leaving
  rotation.
- **Two correlation middlewares exist, and their literals are repeated.** The gateway type and
  the API type are separate, in separate packages, each declaring the header name, the 64
  character `MaxLength` its sanitizing rule cuts to and the printable-ASCII pattern it keeps
  (`GatewayCorrelationMiddleware.cs:38`, `:45`, `:51`;
  `MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/CorrelationIdMiddleware.cs:24`, `:27`,
  `:33`). The header name is written a third time in the Gateway package, for the Kestrel encoding
  rule (`GatewayHeaderEncoding.cs:20`). No compiler link ties the copies together, the same
  duplicated-literal cost ADR-041 already records for the meter names in this same Aspire package.
  Tests catch most one-sided changes, because they state the expected value themselves: the 64
  characters and the printable-ASCII rule on both sides
  (`MMCA.Common/Tests/Hosting/MMCA.Common.Aspire.Tests/Gateway/GatewayCorrelationMiddlewareTests.cs:103`,
  `:109-122`;
  `MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Middleware/CorrelationIdMiddlewareTests.cs:174`,
  `:50-70`), the encoding rule's header name
  (`MMCA.Common/Tests/Hosting/MMCA.Common.Gateway.Tests/GatewayHeaderEncodingTests.cs:33`, `:58`) and the
  edge's header name
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/MmcaGatewayHardeningTestsBase.cs:127`).
  The API type's own `HeaderName` is the exception: MMCA.Common's tests read it through the constant,
  so changing that copy alone fails none of them.
- **Two different `/alive` probes now exist, and they answer different questions.** The Aspire kit's
  `AddGatewayDownstreamHealthChecks` probes `/alive` under a 2 second budget and feeds the
  **Gateway's `/health` report** (tagged `Optional`, never its readiness), so a downstream outage
  raises an alert while the Gateway stays in ACA's rotation. The
  Gateway package's active health check, when a host enables it (neither consumer does), probes the
same path under a 5 second default and feeds
  **YARP's destination health state**, which steers forwards away from a failing destination only
  when its cluster has a healthy peer. A single-destination cluster, which is every cluster both
  consumers declare, keeps routing to it. Same path, same
  word "health", different mechanism and different consequence, and a reader who conflates them will
  misdiagnose the next incident. They are also tuned differently: the `/health` probe keeps the
  tighter 2 second budget (`GatewayHealthCheckExtensions.cs:86`).
- **`AddMmcaGateway`'s configuration overload closes over an eagerly-bound copy too**
  (`GatewayReverseProxyExtensions.cs:73`), so the per-route limiter policies never see an
  `IOptionsMonitor` reload, exactly as the Aspire kit's limiter does not. The config filters share
  that shape: each copies `IOptions<GatewaySettings>.Value` into a readonly field at construction
  (`Configuration/GatewayClusterProfileConfigFilter.cs:27`,
  `Configuration/GatewayHealthCheckDefaultsConfigFilter.cs:19`), and the code states that the filters
  close over the settings for the process lifetime (`GatewayReverseProxyExtensions.cs:87-89`). A
  change to `MmcaGateway` settings, filter-owned or limit, is therefore a restart; only the YARP
  route table itself hot-reloads.
- **The delegations are correct today because of facts nothing enforces framework-side.** Load
  balancing is safely delegated only while each cluster has one destination, and proxy-hop retries
  are safely absent only while the idempotency key is minted client-side. The one retry the package
  carries stays outside that argument only because it is confined to a body-less GET or HEAD whose
  connection never opened (`Forwarding/GatewayConnectRetryHandler.cs:36-38`, `:41-44`). Both consumers pin the
  first with a test; nothing pins the second beyond the fact that no gateway code mints a key. A
  future gateway that added a second destination to a cluster, or a retry, would invalidate a
  recorded decision without failing a build.
- **Nothing gates adoption.** A gateway that never calls the three registrations behaves exactly as
  before, and no fitness function names a gateway host. Both consumer gateways do call all three
  today (ADC `Program.cs:89`, `:105`, `:188`; Store `Program.cs:97`, `:124`, `:175`), but that is a
  wiring habit rather than an enforced invariant, which is the audit-the-inventory caveat ADR-005 and
  ADR-017 both record, now applied to the edge.

## Revision (2026-09-07)
Two changes from the 2026-09-07 security review.

1. **Health endpoints are cached server-side, and the bypass stays** (SEC-Common-71 / SEC-ADC-17 /
   SEC-ADC-56). `/health` and `/health/ready` are anonymous and rate-limit exempt by design, which is
   correct for a probe and wrong under a flood: each request ran every live dependency probe, and on
   a gateway it fanned out to every backend. `CachedHealthReportProvider`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Health/CachedHealthReportProvider.cs:25`) runs the
   probes at most once per `HealthChecks:CacheSeconds` (default 5,
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Health/HealthReportCacheOptions.cs:38`, read at
   `CachedHealthReportProvider.cs:59`) with single flight through a per-entry semaphore (`:39`), so a
   flood costs one probe round per window instead of one per request. The exemption is kept rather
   than replaced: a throttled probe is an outage signal the orchestrator would act on. `/alive` is
   unchanged and still uncached, which preserves the rule that startup gates read liveness, never
   readiness. ADC's gateway caches its downstream readiness probes the same way
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/HealthChecks/DownstreamReadinessCache.cs:24`,
   `GetOrProbeAsync` at `:78`).
2. **Edge-shaped controls are not gateway-only.** This record assigned rate limiting and connection
   bounds to the gateway, which left a public HTML origin fronted by a different ingress with
   neither (SEC-Store-56). Store's storefront host now carries its own fixed-window limiter
   (`UiRateLimitingSettings`, on by default,
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Hardening/UiRateLimitingSettings.cs:31`, 300
   requests per 60 seconds at `:54` and `:58`, global concurrency 200 at `:68`; registered at
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:107` and applied at `:239`) and a
   `BoundedCircuitHandler`
   (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Hardening/BoundedCircuitHandler.cs:37`, registered
   at `Program.cs:99`) that caps concurrent Blazor circuits at
   `BlazorCircuitLimitSettings.MaxActiveCircuits` (200,
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Hardening/BlazorCircuitLimitSettings.cs:39`), with
   `DisconnectedCircuitMaxRetained` 25 (`:47`) and `DisconnectedCircuitRetentionSeconds` 60 (`:55`).
   A request limiter alone does not bound a server-rendered origin, because the expensive resource is
   the circuit a single page load opens, not the request that opened it.

## Revision (2026-09-10)

**Both public UI hosts now carry the own-host hardening, so item 2 above is no longer a Store-only
remediation.** ADC's conference UI is externally reachable on its own FQDN, which is the same
condition that produced SEC-Store-56: a public HTML origin fronted by an ingress the gateway limiter
never sees.

ADC ships the same trio under
`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Hardening/`: `UiRateLimitingExtensions.cs:13` and
`UiRateLimitingSettings.cs:33` for the per-IP fixed window chained with a replica concurrency
ceiling, `BoundedCircuitHandler.cs:37` for the active-circuit cap, and
`BlazorCircuitLimitSettings.cs:17` for its bounds. The limiter is registered at
`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:127` and applied at `:197`.

One structural difference is worth naming so it is not read as drift. Store registers the circuit
handler directly (`Program.cs:99`), while ADC wraps registration and the `CircuitOptions` retention
callback in one `AddBoundedBlazorCircuits()` helper (`Program.cs:62`, the singleton at
`Hardening/BlazorCircuitLimitExtensions.cs:58`, the retention callback at `:26-39`, passed into
`AddInteractiveServerComponents` at `Program.cs:53`). The registered services are the same; only the
call shape differs.

The tuned numbers differ too, and that is the parameter doing its job rather than a divergence:

| Setting | ADC | Store |
| --- | --- | --- |
| `PermitLimit` per window | 1200 (`UiRateLimitingSettings.cs:60`) | 300 (`UiRateLimitingSettings.cs:54`) |
| `WindowSeconds` | 60 (`:64`) | 60 (`:58`) |
| `GlobalConcurrencyLimit` | 200 (`:76`) | 200 (`:68`) |
| `MaxActiveCircuits` | 200 (`BlazorCircuitLimitSettings.cs:40`) | 200 (`BlazorCircuitLimitSettings.cs:39`) |
| `DisconnectedCircuitMaxRetained` | 25 (`:48`) | 25 (`:47`) |
| `DisconnectedCircuitRetentionSeconds` | 180 (`:58`) | 60 (`:55`) |

ADC's window is four times Store's because conference-day traffic arrives as a room full of attendees
behind a handful of shared NAT addresses, where a storefront's per-IP assumption of roughly one
shopper per address holds. Its 180-second disconnected retention is the ASP.NET Core framework
default kept rather than tightened, for the same reason: an attendee walking between rooms drops
Wi-Fi and expects the page to reconnect, and Store's 60 seconds trades that for memory it would rather
spend elsewhere. ADC restates both in configuration so the shipped value is visible without reading
the settings class (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json:19-24` and `:28-32`).

The shipped values are pinned by tests in the gating tier, so a silent retune fails a pull request:
`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/UiRateLimitingTests.cs:16` asserts burst shedding, exempt
paths, per-IP partitioning and the three limiter values, and `BoundedCircuitHandlerTests.cs:16`
asserts the ceiling, permit release and the three circuit bounds.

**Still local, still not framework code.** The Decision above records the deliberate reason Store
declared this hardening in its own host rather than in MMCA.Common. Two near-identical copies now
exist, which strengthens the case for extraction without settling it: a shared UI-host hardening kit
would need its own decision, and this revision does not take one. **That decision is taken in the
2026-09-20 revision below**, which moves the kit into MMCA.Common and deletes both local copies.

## Revision (2026-09-20)

**The decision the last revision declined to take is taken here: the own-host UI hardening is
framework code.** Two near-identical copies in two consumers is the shape that says a kit has stopped
being one app's remediation, and the second copy landed with no new thinking in it. The kit now ships
in `MMCA.Common.UI.Web` under the `MMCA.Common.UI.Web.Hardening` namespace, released in the framework
wave merged as `82036e7` on MMCA.Common `main` (`MMCA.Common/CHANGELOG.md:24-36`).

Five files carry it, all under
`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/`:

| File | What it holds |
| --- | --- |
| `UiRateLimitingExtensions.cs:22` | the per-IP fixed window chained with the replica concurrency ceiling, the exempt-prefix list (`:42`) and the exemption rule (`:62`) |
| `UiRateLimitingSettings.cs:33` | the `UiRateLimiting` section (`:36`) and its three tuned values |
| `BlazorCircuitLimitExtensions.cs:19` | the two registration halves, which attach to different builders |
| `BlazorCircuitLimitSettings.cs:17` | the `BlazorCircuitLimits` section (`:20`) and its three bounds |
| `BoundedCircuitHandler.cs:39` | the ceiling on concurrently ACTIVE circuits, counted on open (`:58`) and released on close (`:79`) |

Three entry points are the whole public surface: `AddUiRateLimiting(configuration)`
(`UiRateLimitingExtensions.cs:145`), `UseUiRateLimiting()` (`:187`), and the circuit pair
`AddBoundedBlazorCircuits()` (`BlazorCircuitLimitExtensions.cs:51`) with
`BlazorCircuitLimitExtensions.RetentionFrom(configuration)` (`:28`), the callback handed to
`AddInteractiveServerComponents`. The retention and the active-circuit ceiling stay two calls because
they attach to different builders, and they read the same section so the two numbers cannot drift.

**Both consumers now consume the framework kit and their local copies are deleted.** Neither change is
merged yet; both sit on the branch `chore/common-wave-2026-09-20` in their repos.

- MMCA.ADC swaps one `using` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:31`) and keeps every
  call site where it was: the retention callback at `:53`, `AddBoundedBlazorCircuits()` at `:62`,
  `AddUiRateLimiting(builder.Configuration)` at `:127` and `UseUiRateLimiting()` at `:197`. Its whole
  `Hardening/` folder (five files) is gone.
- MMCA.Store swaps the same `using` (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:24`) and
  additionally loses an inline block: the hand-written `CircuitOptions` callback and the
  `AddOptions<BlazorCircuitLimitSettings>().BindConfiguration(...).ValidateDataAnnotations()` plus
  `AddSingleton<CircuitHandler, BoundedCircuitHandler>()` pair become
  `RetentionFrom(builder.Configuration)` at `:78` and `AddBoundedBlazorCircuits()` at `:86`. The limiter
  is registered at `:95` and applied at `:227`. Its `Hardening/` folder (four files) is gone.

**No configuration moved.** The framework binds the same two sections (`UiRateLimiting` at
`UiRateLimitingSettings.cs:36`, `BlazorCircuitLimits` at `BlazorCircuitLimitSettings.cs:20`) and the
same six keys, which are the names both apps were already shipping, so neither `appsettings.json`
changed a character. That is what made the adoption one `using` per host.

The tuned values recorded in the 2026-09-10 revision still hold, and they are now set purely in each
app's configuration against framework defaults rather than in a per-app settings class:

| Setting | Framework default | ADC | Store |
| --- | --- | --- | --- |
| `PermitLimit` per window | 300 (`UiRateLimitingSettings.cs:58`) | 1200 (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json:21`) | 300 (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/appsettings.json:22`) |
| `WindowSeconds` | 60 (`:62`) | 60 (`appsettings.json:22`) | 60 (`appsettings.json:23`) |
| `GlobalConcurrencyLimit` | 200 (`:74`) | 200 (`appsettings.json:23`) | 200 (`appsettings.json:24`) |
| `MaxActiveCircuits` | 200 (`BlazorCircuitLimitSettings.cs:38`) | 200 (`appsettings.json:29`) | 200 (`appsettings.json:36`) |
| `DisconnectedCircuitMaxRetained` | 25 (`:46`) | 25 (`appsettings.json:30`) | 25 (`appsettings.json:37`) |
| `DisconnectedCircuitRetentionSeconds` | 60 (`:57`) | 180 (`appsettings.json:31`) | 60 (`appsettings.json:38`) |

The defaults are Store's numbers, which is deliberate: a public origin should ship limited even when a
host configures nothing, and the tighter pair is the safe one to inherit. ADC's four-times-wider window
and its 180-second retention keep the reasons the 2026-09-10 revision recorded (a venue full of
attendees behind a handful of shared NAT addresses, and a walk between rooms that should reconnect),
and both are now visible in configuration rather than in a settings class.

**One behavior delta, and it is a widening.** The framework exempts `/hubs` alongside `/health`,
`/alive`, `/_framework` and `/_content` (`UiRateLimitingExtensions.cs:42`), because a SignalR
connection is long-lived and its negotiate and reconnect traffic must never be throttled; that mirrors
the Gateway's own `GatewayRateLimiting:BypassPathPrefixes`. ADC's local copy already had the `/hubs`
prefix; Store's did not (four prefixes at `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Hardening/UiRateLimitingExtensions.cs:30`
on `main`, before the deletion). Store's storefront origin serves no hub, so the exemption covers
nothing that exists there today and the observable behavior is unchanged; it is covered by declaration
rather than by accident if one ever appears. `/_blazor` keeps no exemption on either host, because the
negotiate endpoint is exactly what opens a circuit.

**The unit facts moved with the code; the wiring facts stayed.** The kit's own behavior is now tested
once, beside it, in `MMCA.Common/Tests/Presentation/MMCA.Common.UI.Web.Tests/Hardening/`:
`UiRateLimitingTests.cs` covers the exemption rule and the partition keys, and
`BoundedCircuitHandlerTests.cs` covers the ceiling, the rollback on refusal and the floor at zero.
What each consumer kept is the half only that repo can answer, which is whether its real host wires the
kit at all and on which numbers:

- MMCA.ADC: `MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/UiRateLimitingTests.cs:29` proves the real host
  registers the limiter and the file still drives a burst through the limiter the host actually
  registered, so the conference-day window is pinned; `BoundedCircuitHandlerTests.cs:25` proves the
  handler is registered as a SINGLETON (a scoped registration counts to one per circuit and caps
  nothing) and `:41` pins the tightened retention values.
- MMCA.Store: `MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/UiRateLimitingTests.cs:29` and
  `BoundedCircuitHandlerTests.cs:30` keep the same two registration assertions and nothing else.

This closes item 2 of the 2026-09-10 revision as a remediation: the hardening is no longer a thing each
public UI host has to remember to write, and a third Blazor host gets it with one `using` and two
registrations.

## Revision (2026-10-01)

**Both consumers now turn active destination probing off.** The framework half of the delegation is
unchanged: active checks stay opt-in (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewaySettings.cs:153`)
and passive checks stay on. What changed is each consumer's choice. Both gateways set
`MmcaGateway:HealthCheckDefaults:Active:Enabled` to `false`
(`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:52-61`,
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:26-35`), for the reason the configuration
states inline: every cluster fronts one Container Apps address the platform already routes only to
ready replicas, so an active probe could only eject the sole destination (turning a slow request into
a 503), and each probe bills an otherwise idle downstream replica at the active rate. The tests now pin
the OFF answer (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/GatewayHardeningTests.cs:85-89`,
`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/MmcaGatewayTests.cs:136-140`). The delegation
paragraph and the two-probes trade-off are corrected to match. Store's gateway host still describes
an active `/alive` probe every 30 seconds in its comments
(`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:40`, `:133`); the configuration and its test
are what run.

**Corrections that change no decision.** The trusted internal caller now also bypasses the named
per-route policies: the per-IP partition stamps `TrustedInternalCallerItemKey`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs:62`, set at
`:206`) and `auth-tight` reads it
(`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/RateLimiting/GatewayRoutePolicyExtensions.cs:99`).
The Gateway package carries one piece of host middleware, `UseCommonForwardedHeaders()`
(`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/ForwardedHeadersExtensions.cs:36`), now recorded in
the Context. The server-to-server budget is one retry beyond the initial attempt, not one attempt
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs:30`). Every other
citation in the current-state sections is refreshed against current line numbers (the rate-limiting
kit, the health mapping now in `Extensions.Health.cs`, the forwarded-JWT registration now in
`WebApplicationBuilderExtensions.Authentication.cs`, `EntityServiceBase` now under `Services/Api/`,
the route and cluster tables, both bicep files, the route-map tests and the package pins).

**Two statements are flagged rather than changed.** `AddServiceDefaults` attaches the standard Polly
resilience handler to every `IHttpClientFactory` client in both gateway hosts
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:39`, `:49`), so "no Polly pipeline
appears in either host" reads more broadly than the code. The comment above that registration says
the defaults also reach the YARP forwarder (`:37-38`), but no code in the gateway package or either
gateway host replaces YARP's forwarder client factory to route the proxy hop through
`IHttpClientFactory`, so this record does not adopt the comment's claim; whether the handler reaches
the proxy hop is left for review. ADC's route-table comment says the
framework fallback policy is registered and that an undeclared route fails closed
(`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:72-77`), while the host registers plain
`AddAuthorization()` with no fallback (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:108-112`);
this record follows `Program.cs`.

**Superseded statements in earlier revisions.** Those sections stay as written. ADC's app-side
`DownstreamReadinessCache` (2026-09-07 item 1) is deleted; the gateway relies on the framework
`CachedHealthReportProvider` with `HealthChecks:CacheSeconds` pinned to 10
(`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:40-42`,
`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:90-96`). The 2026-09-20 consumer changes are
merged, so neither consumer has a `Hardening/` folder and every per-app `Hardening/` anchor in the
2026-09-07 and 2026-09-10 revisions no longer resolves. The framework UI kit keeps `/_blazor` inside
the per-IP window but exempts it from the concurrency ceiling, because the same prefix carries the
circuit WebSocket
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs:140`,
reasoning at `:63-67`), and it also exempts any path with a file extension (`:80-81`).

## Revision (2026-10-06)

- **Edge correlation sanitizes what the caller sends.** `GatewayCorrelationMiddleware` no longer
  adopts any present header as-is: a caller-supplied id is cut to 64 characters and discarded (a new
  one minted) when it cannot be echoed safely, and the request header is rewritten only when the
  value changed. The Decision and the duplicated-literal trade-off (now two literals, the header
  name and `MaxLength`) are corrected to match.
- **The gateway config filters do not see a reload.** The trade-off that said a settings change
  reaches them at the next configuration reload is corrected: both copy `IOptions<T>.Value` at
  construction, so a `MmcaGateway` settings change is a restart for them as for the limiter.
- **The downstream readiness probes gained two behaviors** now recorded in the Decision: an options
  overload that pins the probe's HTTP version, and a probe client with the resilience handler
  stripped.
- **Superseded in earlier revisions, left as written there.** The framework UI kit's file-extension
  exemption now applies only outside the same-origin API proxy prefix, and the proxy's own `/hubs`
  path is exempt as well
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs:82-93`);
  the `/_blazor` concurrency exemption is at `:156`. The 2026-09-20 kit table now resolves to the
  class at `:25`, the exempt list at `:56`, `AddUiRateLimiting` at `:175` and `UseUiRateLimiting` at
  `:225`, `UiRateLimitingSettings.cs:76` for the concurrency default and
  `BoundedCircuitHandler.cs:43` (open `:72`, close `:102`). The consumer UI hosts call the kit at
  ADC `Program.cs:72`, `:81`, `:146`, `:218` and Store `Program.cs:78`, `:86`, `:95`, `:229`,
  which also replaces the Store and ADC `Program.cs` anchors in the 2026-09-07 and 2026-09-10
  revisions. Store's tuned UI values sit at `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/appsettings.json:25-27`
  and `:39-41`. The kit's release entry is `MMCA.Common/CHANGELOG.md:798` (`[1.206.0]`). The
  2026-09-20 "not merged yet" sentence is superseded by the 2026-10-01 note that both consumer
  changes are merged.
- Every `path:line` anchor in the Status, Context, Decision and Trade-offs sections was re-verified
  against current source and refreshed (the `MMCA.Common.Gateway` pin is 1.232.0 in both consumers).

## Revision (2026-10-07)

Re-verified against current source. Nothing in the decision changes: the edge responsibilities, the
three declines, the delegations, the four bypass tiers and ADC's no-fallback authorization all hold
as recorded. Only the version pin and line anchors moved with the v1.233.0 release.

1. **The `MMCA.Common.Gateway` pin is 1.233.0 in both consumers**
   (`MMCA.ADC/Directory.Packages.props:121`, `MMCA.Store/Directory.Packages.props:14`), still in
   lockstep with the rest of the framework. This supersedes the ADC `:125` anchor in the 2026-08-27
   and 2026-09-19 Status sentences and the 1.232.0 figure there and in the 2026-10-06 revision,
   which stay as written. The 2026-10-06 statement that every Status, Context, Decision and
   Trade-offs anchor was current no longer held at this audit; the Decision anchors are refreshed
   below, and the Status pin anchor is superseded here.
2. Anchors re-verified against current source:
   - ADC injects `GatewayRateLimiting__TrustedCallerSecret` into the gateway at
     `MMCA.ADC/infra/main.bicep:2491` and the UI at `:2650` (Decision refreshed); the Store anchors
     `MMCA.Store/infra/main.bicep:1958-1959` and `:2084` are unchanged.
   - ADC's service-discovery address book is `MMCA.ADC/infra/main.bicep:2468-2471` (Decision
     refreshed).
   - The ADC UI host calls the kit at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:72`
     (`RetentionFrom`), `:82` (`AddBoundedBlazorCircuits`), `:148` (`AddUiRateLimiting`) and `:221`
     (`UseUiRateLimiting`), superseding the ADC anchors in the 2026-10-06 revision. The Store anchors
     `:78`, `:86`, `:95`, `:229` hold, and the Store `using` of the kit namespace is at
     `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:23` (the 2026-09-20 revision cites `:24`).
   - The kit's release entry is `MMCA.Common/CHANGELOG.md:823` (`[1.206.0]`), superseding `:798` in
     the 2026-10-06 revision.
   - ADC's gateway registers plain `AddAuthorization()` at
     `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:114`, with the no-fallback reasoning at
     `:110-113`, superseding `:108-112` in the 2026-10-01 revision. The route-table comment at
     `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:72-77` still describes a registered
     fallback, and this record still follows `Program.cs`.

## Revision (2026-10-21)

Re-verified against current source. Nothing in the decision changes: the edge responsibilities, the
three declines, the delegations and the four bypass tiers hold as recorded. One validation path is
added to the Decision, one flagged discrepancy is retired, and the pin and anchors moved with the
v1.250.0 release.

1. **`AddMmcaGateway` validates the nested settings, on both overloads.** `Wire` now runs
   `GatewaySettingsValidator.ThrowIfInvalid(settings)` before registering anything
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewayReverseProxyExtensions.cs:97`, reasoning
   at `:94-96`), and the configuration overload adds the same validator as an
   `IValidateOptions<GatewaySettings>` (`:62-63`), because `ValidateDataAnnotations` does not recurse
   into the nested trace-header and health-check objects (`:60-61`). A blank trace-header name now
   fails at startup instead of throwing on every proxied request. Decision item 4 is corrected to
   record this third validation path.
2. **ADC's route-table comment now agrees with the host.** The comment flagged in the 2026-10-01
   revision and restated in the 2026-10-07 revision now says the framework fallback policy is
   deliberately not registered and that an undeclared route inherits the anonymous default rather
   than failing closed (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:72-79`), matching
   the plain `AddAuthorization()` at `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:114`
   (reasoning at `:110-113`). The flag is retired; those revisions stay as written.
3. **The client retry policy refuses an unsafe replay.** `IsRetryableException`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs:175-179`,
   rule at `:167-174`) retries a POST or PATCH without an `Idempotency-Key` only when it failed before
   it was sent, which reinforces the ADR-017 reason the proxy-hop retry delegation gives. The
   delegation paragraph now records it.
4. Anchors re-verified against current source:
   - The `MMCA.Common.Gateway` pin is 1.250.0 in both consumers
     (`MMCA.ADC/Directory.Packages.props:120`, `MMCA.Store/Directory.Packages.props:14`), still in
     lockstep with the rest of the framework, superseding the 1.233.0 figure and the ADC `:121`
     anchor in the 2026-10-07 revision.
   - `GatewayRateLimiting__TrustedCallerSecret` is injected at `MMCA.ADC/infra/main.bicep:2647`
     (gateway) and `:2806` (UI), and at `MMCA.Store/infra/main.bicep:2052-2053` (gateway) and `:2178`
     (UI), superseding the anchors in the 2026-10-07 revision (Decision refreshed).
   - ADC's service-discovery address book is `MMCA.ADC/infra/main.bicep:2624-2627` (Decision
     refreshed).
   - `AddMmcaGateway` overloads at `GatewayReverseProxyExtensions.cs:48` and `:74`, `Wire` at `:92`,
     route policies `:98`, cluster profile filter `:101`, health-check defaults filter `:102`,
     trace-header transform `:103`, options validation `:55-58`, filter-order remark `:39-41`,
     maps-nothing remark `:44-45`; the eager copy at `:65` and the process-lifetime comment at
     `:79-81` (Decision and Trade-offs refreshed).
   - ADC's `/hubs` route at `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:256-260` and
     its five clusters at `:263-271`, `:272-280`, `:281-289`, `:290-294`, `:295-299` (Decision
     refreshed); the `/hubs` bypass prefix at `:25` holds.
   - `BuildRetryPolicy` at `AuthenticatedServiceBase.cs:201-204`, the jittered backoff at
     `:184-186` (Decision refreshed).
   - The kit's release entry is `MMCA.Common/CHANGELOG.md:1142` (`[1.206.0]`), superseding `:823`
     in the 2026-10-07 revision.
   - ADC's health-report cache explanation is at
     `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:92-98` (`:90` is the
     `AddGatewayDownstreamHealthChecks` call), superseding `:90-96` in the 2026-10-01 revision;
     `appsettings.json:40-42` holds.

## Revision (2026-10-26)

Re-verified against current source. Nothing in the decision changes: the edge responsibilities, the
three declines, the delegations, the four bypass tiers and ADC's no-fallback authorization all hold
as recorded. Two statements are added or corrected, and the pin and anchors moved with the v1.261.0
release.

1. **Edge 429s carry a `Retry-After` header.** Both chained edge limiters share one `OnRejected`
   wrapper, `WithRetryAfterHeader`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs:75-85`,
   assigned at `:328`), which writes the header in whole seconds rounded up whenever the rejecting
   lease has a retry hint: the fixed window does, the concurrency cap does not and sends no header. A
   callback configured earlier still runs after the header is written. The named per-route policies
   chain the same writer
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/RateLimiting/GatewayRoutePolicyExtensions.cs:71`,
   through the gateway's internal Retry-After writer, an internal copy because that package references
   no MMCA package; since v1.331.0 that copy is the shared `RetryAfterRejection`, Revision 2026-12-03). The plain-429 statement in Decision item 2 still holds and now records the
   header beside it.
2. **A gateway host takes three framework packages, not two.** Both gateway project files reference
   `MMCA.Common.Azure` beside `MMCA.Common.Aspire` and `MMCA.Common.Gateway`
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/MMCA.ADC.Gateway.csproj:3-5`,
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/MMCA.Store.Gateway.csproj:25-27`), for the host's Key
   Vault configuration source and Azure Monitor exporter
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:68`, `:75`;
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:64`, `:71`). The Context is corrected; the
   Aspire and Gateway split it describes is unchanged. Store's `MMCA.Store.Gateway.csproj` still says
   "no JWT middleware" (`:6-7`), which holds, but the same comment block still calls its "Four
   package references" the entire dependency surface and omits `MMCA.Common.Azure` (`:12-22`)
   against five references in the `ItemGroup` (`:25-33`), and the "What it does have" header in
   Store's gateway `Program.cs` (`:22-44`) omits the Key Vault and Azure Monitor calls; the project
   file and the calls are what run.
3. Anchors re-verified against current source:
   - The `MMCA.Common.Gateway` pin is 1.261.0 in both consumers
     (`MMCA.ADC/Directory.Packages.props:134`, `MMCA.Store/Directory.Packages.props:19`), still in
     lockstep with every other `MMCA.Common.*` entry, superseding the 1.250.0 figure and both anchors
     in the 2026-10-21 revision.
   - The edge rate-limiting kit in `GatewayRateLimitingExtensions.cs`: `ItemKey` `:64` set at `:229`,
     always-bypassed prefixes `:92`, `IsBypassed` `:104-113` (comparison `:112`),
     `IsSyntheticTraffic` `:131`, `IsTrustedInternalCaller` `:164`, `PresentsSecret` `:179`
     (off-when-no-secret `:181-184`, single value `:187`, `FixedTimeEquals` `:195`),
     `IsExemptFromLimiters` `:205-208` (consulted at `:233` and `:271`), `ClientIpPartition` `:218`
     (trusted-first `:225-231`, address `:238`, unknown-IP reasoning `:241-242`, `GetNoLimiter`
     `:243`, fixed window `:246`), `ConcurrencyPartition` `:264-279` (limiter `:273`),
     `ValidateOnStart` chain `:296-299`, eager copy `:301-302`, `ValidateObject` `:320` (reasoning
     `:317-319`), 429 `:324`, `CreateChained` `:333`, consumed at `:335` and `:337` (Decision and
     Trade-offs refreshed).
   - `GatewayRoutePolicyExtensions.cs`: the trusted-caller item read at `:103` (inside `Partition`,
     `:98`), the captured policy at `:80` and `AddPolicy` at `:81`; `:38`, `:62` and `:45-46` hold.
   - ADC's gateway host: `AddGatewayRateLimiting` `:82`, `AddGatewayDownstreamHealthChecks` `:96`,
     the health-report cache explanation `:98-104`, the authorization reasoning `:106-119` (no
     fallback `:116-119`), `AddAuthorization` `:120`, `AddMmcaGateway` `:156`, the resolver `:157`,
     `UseCommonForwardedHeaders` `:166`, `UseGatewayCorrelation` `:171`, `UseAuthorization` `:237`
     (reasoning `:234-236`), all in `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs`, superseding
     the `:114`, `:110-113` and `:92-98` anchors in the 2026-10-07 and 2026-10-21 revisions.
   - Store's gateway host (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`):
     `AddGatewayRateLimiting` `:93`, `AddGatewayDownstreamHealthChecks` `:118`, `AddMmcaGateway`
     `:146`, the resolver `:147`, `UseCommonForwardedHeaders` `:156`, `UseGatewayCorrelation` `:161`;
     the posture comment at `:12-13` holds, and no authentication or authorization middleware is
     registered. The comments still describing an active `/alive` probe every 30 seconds are now at
     `:39-40` and `:138-140`, superseding `:40` and `:133` in the 2026-10-01 revision; configuration
     and its test are still what run.
   - `GatewayRateLimiting__TrustedCallerSecret` is injected at `MMCA.ADC/infra/main.bicep:2683`
     (gateway, `gatewayApp` at `:2592`) and `:2842` (UI, `uiApp` at `:2755`), and at
     `MMCA.Store/infra/main.bicep:2058-2059` (gateway, `:1972`) and `:2184` (UI, `:2101`); ADC's
     service-discovery address book is `MMCA.ADC/infra/main.bicep:2660-2663`. Both supersede the
     2026-10-21 anchors (Decision refreshed).
   - Client retries: `RetryPolicy` at `AuthenticatedServiceBase.cs:30`, `BuildRetryPolicy`
     `:239-255`, the jittered `DefaultBackoff` `:197-199`, `IsRetryableException` `:188-192` (rule
     `:180-187`), superseding the 2026-10-21 anchors; `EntityServiceBase.cs:365` and `:393` hold.
     `HttpResilienceDefaults.cs:33` carries `MaxRetryAttempts` 1 and `:24-29` the up-to-16x argument
     (Decision refreshed).
   - The kit's release entry is `MMCA.Common/CHANGELOG.md:1357` (`[1.206.0]`), superseding `:1142`
     in the 2026-10-21 revision.
   - The consumer UI hosts call the framework kit at ADC
     `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:32` (`using`), `:78` (`RetentionFrom`),
     `:88` (`AddBoundedBlazorCircuits`), `:143` (`AddTrustedCallerHeader`), `:154`
     (`AddUiRateLimiting`) and `:227` (`UseUiRateLimiting`), and at Store
     `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:24`, `:84`, `:92`, `:135`
     (`AddTrustedCallerHeader`), `:101` and `:235`, superseding the 2026-10-07 anchors.
   - The framework UI kit in `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/`: the
     class at `UiRateLimitingExtensions.cs:26`, the exempt list `:78`, the file-extension rule inside
     `IsExempt` `:104-115`, the `/_blazor` concurrency exemption `:178`, `AddUiRateLimiting` `:197`
     and `UseUiRateLimiting` `:251`, superseding the 2026-10-06 anchors;
     `UiRateLimitingSettings.cs:76` and `BoundedCircuitHandler.cs:43` (`:72`, `:102`) hold.
   - `AddServiceDefaults` (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`) calls
     `ConfigureHttpClientDefaults` at `:50` and `AddStandardResilienceHandler` at `:60`, with the
     comment naming the YARP forwarder at `:48-49`, superseding `:39`, `:49` and `:37-38` in the
     2026-10-01 revision; the question that revision left for review is unchanged.

## Revision (2026-10-28)

Re-verified against current source. Nothing in the decision changes: the edge responsibilities, the
three declines, the delegations, the four bypass tiers and ADC's no-fallback authorization all hold
as recorded. The stale comments the 2026-10-26 revision recorded no longer hold, and the pin and
anchors moved with the v1.265.1 release.

1. **Store's gateway comments now agree with what runs.** The 2026-10-26 revision (item 2 and the
   Store host anchor list) recorded three stale comments; all three are corrected in source. The
   `MMCA.Store.Gateway.csproj` comment block now reads "Five package references" (`:12`) and names
   `MMCA.Common.Azure` (`:16`), matching the five references in the `ItemGroup` (`:26-36`); "no JWT
   middleware" (`:6-7`) still holds. The "What it does have" header in Store's gateway `Program.cs`
   (from `:22`) now lists `MMCA.Common.Azure` with `AddAzureKeyVaultConfiguration` and
   `AddAzureMonitorExporter` (`:25-27`). No gateway host comment describes an active `/alive` probe
   every 30 seconds any more: the header says active probing is switched off (`:43`), the
   reverse-proxy comment says the active probe is switched off in `appsettings.json` (`:143-144`),
   and `appsettings.json` sets `HealthCheckDefaults:Active:Enabled` to false (`:31-35`) with no
   `Interval` key. The gateway test asserts the same (`ActiveHealthChecksExpected => false` at
   `MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/GatewayHardeningTests.cs:93`), but several of
   the test project's own comments still describe probing as on: `GatewayHardeningTests.cs` names
   "the active destination health probe on every cluster" (`:20`), says Store's configuration
   states the 30 second `Active:Interval` (`:25-31`), and says active probing is "deliberately left
   ON" for that fixture (`:101-104`), and `RouteMapTests.cs` calls its `Active:Enabled` false
   override "for this fixture only" (`:456`). Those test comments are stale; the assertions are not.
2. Anchors re-verified against current source:
   - The `MMCA.Common.Gateway` pin is 1.265.1 in both consumers
     (`MMCA.ADC/Directory.Packages.props:134`, `MMCA.Store/Directory.Packages.props:19`), still in
     lockstep with every other `MMCA.Common.*` entry (`MMCA.Common.Azure` at ADC `:128` and Store
     `:17`), superseding the 1.261.0 figure in the 2026-10-26 revision.
   - Store's gateway project references `MMCA.Common.Aspire`, `MMCA.Common.Azure` and
     `MMCA.Common.Gateway` at `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/MMCA.Store.Gateway.csproj:27-29`;
     ADC's `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/MMCA.ADC.Gateway.csproj:3-5` holds (Context
     refreshed).
   - Store's gateway host (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`):
     `AddAzureKeyVaultConfiguration` `:67`, `AddAzureMonitorExporter` `:74`, `AddGatewayRateLimiting`
     `:96`, `AddGatewayDownstreamHealthChecks` `:121`, `AddMmcaGateway` `:150`, the resolver `:151`,
     `UseCommonForwardedHeaders` `:160`, `UseGatewayCorrelation` `:165`, superseding the 2026-10-26
     anchors (Context, Decision and Trade-offs refreshed). ADC's gateway host anchors in the
     2026-10-26 revision hold.
   - `GatewayRateLimiting__TrustedCallerSecret` is injected at `MMCA.ADC/infra/main.bicep:2680`
     (gateway, `gatewayApp` at `:2589`) and `:2839` (UI, `uiApp` at `:2752`), and at
     `MMCA.Store/infra/main.bicep:2059-2060` (gateway, `gatewayApp` at `:1973`) and `:2185` (UI,
     `uiApp` at `:2102`); ADC's service-discovery address book is `MMCA.ADC/infra/main.bicep:2657-2660`.
     Both supersede the 2026-10-26 anchors (Decision refreshed).
   - The kit's release entry is `MMCA.Common/CHANGELOG.md:1400` (`[1.206.0]`), superseding `:1357`
     in the 2026-10-26 revision.
   - The consumer UI hosts call the framework kit at ADC
     `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:32` (`using`), `:79` (`RetentionFrom`),
     `:89` (`AddBoundedBlazorCircuits`), `:144` (`AddTrustedCallerHeader`), `:155`
     (`AddUiRateLimiting`) and `:228` (`UseUiRateLimiting`), and at Store
     `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:24` (`using`), `:85`
     (`RetentionFrom`), `:93` (`AddBoundedBlazorCircuits`), `:102` (`AddUiRateLimiting`), `:136`
     (`AddTrustedCallerHeader`) and `:236` (`UseUiRateLimiting`), superseding the 2026-10-26 anchors.

## Revision (2026-11-23)

Re-verified against current source. The three edge responsibilities, the three declines, the
delegations, the bypass tiers and ADC's no-fallback authorization hold, except that the
trusted-caller tier is no longer a full bypass by default (item 1). Four things moved in substance across three releases:
the trusted-caller default and the bypass-header transform in v1.313.0 (`MMCA.Common/CHANGELOG.md:56`,
`:89`), the Kestrel header encoding in v1.291.0 (`:491`) and the `MMCA.Common.Azure.Startup` split in
v1.289.0 (`:551`). Most anchors moved by the v1.315.0 pin, though several still hold (for example
Store `Program.cs:67` and `:74`, `GatewaySettings.cs:15` and `:49`); item 7 lists the current set.

1. **A trusted internal caller is metered per visitor by default, not exempt.**
   `TrustedCallerMode` defaults to `PerVisitor`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingSettings.cs:164`). A
   proven trusted caller with a parseable right-most `X-Forwarded-For` counts in that visitor's fixed
   window (`GatewayRateLimitingExtensions.cs:248-267`, `TrustedCallerVisitorIp` at `:297-314`) and is
   stamped under `TrustedCallerVisitorIpItemKey` (`:78`, set at `:266`). It takes the no-limiter
   partition only in `Exempt` mode, with no visitor address, on a bypassed path or as synthetic
   traffic (`:254-261`). The named route policies key on the same visitor address
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/RateLimiting/GatewayRoutePolicyExtensions.cs:122-126`),
   so `auth-tight` applies per visitor. The concurrency ceiling still exempts the trusted caller in
   both modes (`GatewayRateLimitingExtensions.cs:350`). Neither consumer's checked-in configuration sets
   `TrustedCallerMode`, so both run `PerVisitor` unless overridden at deploy time (ADC's runbook
   documents an `Exempt` override, `MMCA.ADC/infra/OPERATIONS.md:677`). The 2026-09-07 amendment
   in the Decision is corrected in place.
2. **The Gateway package adds a second request transform.** `Wire` registers
   `GatewayBypassHeaderTransformProvider` after the trace-header transform
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewayReverseProxyExtensions.cs:120`, class at
   `Transforms/GatewayBypassHeaderTransformProvider.cs:20`). It removes the trusted-caller and
   synthetic-traffic headers from every proxied request (`:55-60`). The two transforms touch four
   headers, and `Authorization` is still not one of them. The narrowed decline and the bearer
   delegation are corrected in place.
3. **`Wire` post-configures Kestrel's request-header encoding.** `GatewayHeaderEncoding.Apply`
   (`GatewayReverseProxyExtensions.cs:114`) reads `X-Correlation-ID` as Latin-1, so a non-ASCII
   value reaches `GatewayCorrelationMiddleware`'s sanitizer rather than failing the request with a
   400 (`GatewayHeaderEncoding.cs:6-13`). Item 4 of the Decision and the Context now name it.
4. **Gateway hosts take `MMCA.Common.Azure.Startup`, not `MMCA.Common.Azure`.** Both reference the
   startup package that v1.289.0 split out for Key Vault and the Azure Monitor exporter
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/MMCA.ADC.Gateway.csproj:3`, `:6`, `:7`;
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/MMCA.Store.Gateway.csproj:27-29`, `Azure.Startup` at
   `:28`). The Context is corrected in place.
5. **The open YARP-forwarder question is settled.** The `AddServiceDefaults` comment now states that
   the resilience defaults do not reach the YARP forwarder, which builds its own clients
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:54-56`;
   `ConfigureHttpClientDefaults` at `:57`, `AddStandardResilienceHandler` at `:68`). That agrees
   with the proxy-hop retry delegation.
6. **The consumer UI hosts no longer call the kit directly.** ADC calls `AddMmcaBlazorWebHost`
   and `UseMmcaBlazorWebPipeline`, and so does Store. The framework makes the calls itself:
   `RetentionFrom`, `AddBoundedBlazorCircuits`, `AddUiRateLimiting`, `AddTrustedCallerHeader` and
   `UseUiRateLimiting`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:92`,
   `:95`, `:96`, `:126`, `:187`). The 2026-10-28 UI-host anchors describe that date.
7. Anchors re-verified against current source:
   - The `MMCA.Common.Gateway` pin is 1.315.0 in both consumers (`MMCA.ADC/Directory.Packages.props:188`,
     `MMCA.Store/Directory.Packages.props:45`), still in lockstep with `MMCA.Common.Aspire`,
     `MMCA.Common.Azure` and `MMCA.Common.Azure.Startup` (ADC `:162`, `:178`, `:182`; Store `:33`,
     `:37`, `:41`), superseding the 1.232.0 and 1.265.1 figures above.
   - Edge limiter (`GatewayRateLimitingExtensions.cs`): `ClientIpPartition` `:240`, address `:275`,
     `FixedWindowPartition` `:317-332`, `ConcurrencyPartition` `:343` (limiter `:352`), 429 `:403`,
     `OnRejected` `:407`, `CreateChained` `:412`, `WithRetryAfterHeader` `:92`, `ValidateOnStart`
     chain `:375-378`, eager copy `:380-381` (consumed `:414`, `:416`), `ValidateObject` `:399`.
     Bypasses: always-bypassed list `:109`, `IsBypassed` `:121-130`, `IsSyntheticTraffic` `:148`,
     `IsTrustedInternalCaller` `:181`, `PresentsSecret` `:196`, `IsExemptFromLimiters` `:222-225`,
     unknown IP `:280`.
   - `GatewayReverseProxyExtensions.cs`: overloads `:56` and `:82`, `Wire` `:100`, `ThrowIfInvalid`
     `:105`, route policies `:106`, retry `:108-111`, filters `:117-118`, transforms `:119-120`,
     options chain `:63-66`, `IValidateOptions` `:70-71`, eager copy `:73`, conflict throw
     `:140-146`, factory registration `:154`.
   - `GatewayRoutePolicyExtensions.cs`: item keys `:40` and `:49`, `ValidateObject` `:73`,
     `OnRejected` `:82`, `AddPolicy` `:92`. `GatewayCorrelationMiddleware.cs`: every anchor moved
     one line (`:37`, `:44`, `:88`, `:109`, ctor `:30`). `Extensions.Health.cs`: `Live` `:160`,
     readiness `:176`. `GatewaySettings.cs`: passive `:164`, active `:182`, `/alive` `:200`, header
     names `:210` and `:213`.
   - ADC gateway `Program.cs`: Key Vault `:75`, Monitor `:82`, `AddGatewayRateLimiting` `:89`,
     downstream checks `:105`, `AddAuthorization` `:129`, `AddMmcaGateway` `:168`, resolver `:169`,
     `UseCommonForwardedHeaders` `:178`, `UseGatewayCorrelation` `:183`, `UseAuthorization` `:228`.
     Store gateway `Program.cs`: `AddGatewayRateLimiting` `:97`, downstream checks `:124`,
     `AddMmcaGateway` `:156`, resolver `:157`, `UseCommonForwardedHeaders` `:166`,
     `UseGatewayCorrelation` `:171`.
   - Route tables: ADC `/hubs` route `appsettings.json:342-346`, clusters `:349-385`; Store
     `/Payments` route `:152-156`, clusters from `:163`. Single-destination tests: ADC
     `RouteMapTests.cs:287`, Store `RouteMapTests.cs:300`; Store active-off assertions
     `MmcaGatewayTests.cs:79`, `:122`.
   - `GatewayRateLimiting__TrustedCallerSecret`: `MMCA.ADC/infra/main.bicep:2990` and `:3149`,
     `MMCA.Store/infra/main.bicep:2409-2410` and `:2535`; ADC address book `:2967-2970`.
   - Client retry: `AuthenticatedServiceBase.cs` `RetryPolicy` `:35`, `BuildRetryPolicy` `:286`,
     `IsRetryableException` `:230`; `EntityServiceBase.cs` `:285`, `:313`. The kit's release entry
     is `MMCA.Common/CHANGELOG.md:2337` (`[1.206.0]`).

## Revision (2026-12-01)

The downstream health checks change tag in MMCA.Common v1.326.0 (PR #833,
`MMCA.Common/CHANGELOG.md:21`). The three edge responsibilities, the three declines, the delegations
and the bypass tiers are unchanged.

1. **Downstream checks are `Optional`, not `Ready`.** `AddGatewayDownstreamHealthChecks` tags each
   check `Optional`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayHealthCheckExtensions.cs:245`), so
   it runs on `/health` and stays off `/health/ready` and `/alive`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs:154`, `:160`, `:176`). It
   still fails as `Unhealthy` (`GatewayHealthCheckExtensions.cs:244`), so availability tests polling
   `/health` still alert (`:129-132`). The reason is recorded beside the registration (`:117-126`):
   one gateway fronts every route, so a gateway made unready by one unreachable downstream took every
   healthy route down with it.
2. **Passages amended.** Decision item 3 (heading and both paragraphs), the Context paragraph on a
   gateway that is "healthy" while its downstreams are not, the Rationale bullet on the tag, the
   Trade-offs on downstream checks and on the two `/alive` probes, and the ADR-025 entry under
   Related. Earlier revisions that describe these checks as readiness checks (2026-09-07 item 1 and
   later) are left as written and are superseded by this one.
3. **The shared hardening fact is renamed.** `MmcaGatewayHardeningTestsBase`'s
   `Readiness_IncludesADownstreamCheckPerService` is now
   `Health_ReportsADownstreamCheckPerService_OutsideReadiness` (`MMCA.Common/CHANGELOG.md:21`).
4. Anchors re-verified against current source: `GatewayHealthCheckExtensions.cs` (budget `:86`,
   `AddGatewayDownstreamHealthChecks` `:135`, options overload `:153-156`, registry `:181` and
   `:186`, service-discovery address `:199`, client timeout `:200`, stripped resilience handler
   `:208-225`, registration `:241-246`); `Extensions.Health.cs` (`/health` `:154`, `Live` `:160`,
   readiness `:176`). The anchors for item 3 in earlier revisions are superseded by these.

## Revision (2026-12-03)
MMCA.Common v1.331.0. No decision changed.

1. **One Retry-After writer.** The Gateway package's private copy of the rejection wrapper is replaced
   by `RetryAfterRejection` (`MMCA.Common/Source/Build/RateLimiting/RetryAfterRejection.cs:19`, wrapper
   `:42`), linked as source into `MMCA.Common.API`, `MMCA.Common.Aspire`, `MMCA.Common.UI.Web` and
   `MMCA.Common.Gateway` (`MMCA.Common.Gateway.csproj:24`), so the edge window, the route policies
   (`GatewayRoutePolicyExtensions.cs:82`) and the service-tier limiters write the header the same way.
2. **The edge window keys clients through `ClientAddressKey`.** An IPv6 /64 is one client and an
   IPv4-mapped address counts as its IPv4 address (`GatewayRateLimitingExtensions.cs:249`, `:258`;
   ADR-019 Decision item 6).
3. Decision item 2's anchors are refreshed against the carrier (`GatewayRateLimitingExtensions.cs:222`,
   `:300-315`, `:326`, `:335`, `:386`, `:390`, `:395`).

## Revision (2026-12-06)

Re-verified against current source at MMCA.Common v1.338.0. The three edge responsibilities, the
three declines, the delegations, the four bypass tiers and every default value are unchanged. Two
statements about the consumers no longer matched their configuration, and one recorded mechanism
moved.

1. **The `/.well-known` discovery reads are metered by a route policy.** The global edge limiter
   still bypasses `/.well-known` unconditionally (`GatewayRateLimitingExtensions.cs:86`), but both
   consumers now declare a `wellknown` named route policy of 60 per 60 seconds per client IP
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:66-70`, applied at `:178` and `:184`;
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:44-49`, applied at `:142`). Decision
   item 2's bypass paragraph and the Rationale bullet on bypasses now record it.
2. **No consumer declares `HealthCheckDefaults`.** Both gateways leave active probing at the
   framework default, off (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewaySettings.cs:183`),
   and say so in configuration (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:51-54`,
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:26-31`) rather than setting
   `Active:Enabled` to false explicitly, as the delegation paragraph, the Revision (2026-10-01) and
   the Revision (2026-10-28) item on the Store `appsettings.json` said (and as the Status sentence
   dated 2026-10-01 implies). The effective answer is unchanged and still pinned
   (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/GatewayHardeningTests.cs:85-90`,
   `MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/MmcaGatewayTests.cs:88`, `:137`).
3. **The health-report cache's single flight is a shared round, not a semaphore.**
   `CachedHealthReportProvider`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Health/CachedHealthReportProvider.cs:32`) keeps
   one in-flight `Round` task per entry under one `Lock` (`:38`, `:76-98`) and serves the stale
   report while a round runs (`:86-92`), so the per-entry semaphore the Revision (2026-09-07) names
   is gone. `CacheSeconds` is read at `:69` (default 5,
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Health/HealthReportCacheOptions.cs:45`).
4. **The client retry runs in `AuthenticatedServiceBase`.** `EntityServiceBase` no longer executes
   the policy itself; both `SendRequestAsync` overloads of its base do
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs:185`,
   `:213`). The proxy-hop retry delegation is re-worded to match.
5. Anchors re-verified against current source:
   - The `MMCA.Common.Gateway` pin is 1.338.0 in both consumers (`MMCA.ADC/Directory.Packages.props:186`,
     `MMCA.Store/Directory.Packages.props:45`), still in lockstep with `MMCA.Common.Aspire`,
     `MMCA.Common.Azure` and `MMCA.Common.Azure.Startup` (ADC `:160`, `:176`, `:180`; Store `:33`,
     `:37`, `:41`), superseding the pin figures in the Status and earlier revisions.
   - `GatewayRateLimitingExtensions.cs`: always-bypassed list `:86`, `IsBypassed` `:98-107`
     (comparison `:106`), `IsSyntheticTraffic` `:125`, `IsTrustedInternalCaller` `:161`,
     `PresentsSecret` `:176` (off `:178-181`, one value `:184`, `FixedTimeEquals` `:192`),
     `IsExemptFromLimiters` `:204-207` (consulted `:252`, `:333`), trusted-first `:230`, no-limiter
     branch `:236-244`, item keys `:67` and `:76` (set `:242`, `:248`), `TrustedCallerVisitorIp`
     `:280-297`, unknown IP `:263` (reasoning `:261-262`), concurrency reasoning `:317-320`,
     `ValidateOnStart` chain `:358-361`, eager copy `:363-364` (consumed `:397`, `:399`),
     `ValidateObject` `:382` (reasoning `:379-381`). Decision item 2's `:222`, `:258`, `:300-315`,
     `:304-306`, `:326`, `:335`, `:386`, `:390`, `:395` hold.
   - `GatewayRateLimitingSettings.cs`: section `:53`, `PermitLimit` `:62`, `WindowSeconds` `:66`,
     `GlobalConcurrencyLimit` `:76`, `[Range]` `:61`, `:65`, `:75`, `BypassPathPrefixes` `:87`,
     synthetic header `:96`, secret `:120` (`StringLength` `:119`), trusted-caller header `:130`,
     secret `:158` (`StringLength` `:157`), `TrustedCallerMode` `:168` (doc `:161-167`).
   - `GatewaySettings.cs`: section `:16`, `Retry` `:50` (doc `:53-58`), `Enabled` `:65` (doc
     `:61-64`), `MaxRetryAttempts` `:68-69`, `Delay` `:72-73`, passive `:165`, `:169`, `:172` (doc
     `:158-161`), active `:183` (reasoning `:176-178`), `:187`, `:190`, `:193`, `/alive` `:201`
     (reasoning `:195-199`), header names `:211`, `:214`.
   - ADC gateway `Program.cs`: `AddMmcaGateway` `:173`, resolver `:174`, `UseCommonForwardedHeaders`
     `:183`, `UseGatewayCorrelation` `:188`, `UseAuthorization` `:233` (reasoning `:230-232`),
     `MapReverseProxy` `:236`; `:75`, `:82`, `:89`, `:105`, `:129`, `:115-128` hold. Store gateway
     `Program.cs`: `AddMmcaGateway` `:160`, resolver `:161`, `UseCommonForwardedHeaders` `:170`,
     `UseGatewayCorrelation` `:175`; `:12-13`, `:67`, `:74`, `:97`, `:124` hold.
   - Route tables: ADC `/hubs` route `appsettings.json:346-350`, clusters from `:352`; Store
     `/Payments` match `:162`, clusters `:170`, no-authorization comment `:52-56`. Single-destination
     tests: ADC `RouteMapTests.cs:297`, Store `RouteMapTests.cs:322`.
   - `GatewayRateLimiting__TrustedCallerSecret`: `MMCA.ADC/infra/main.bicep:3506` and `:3665`,
     `MMCA.Store/infra/main.bicep:2942-2943` and `:3066`; ADC address book `:3483-3486`;
     `MMCA.ADC/infra/OPERATIONS.md` `Exempt` override `:820`, command `:865`.
   - Client retry: `AuthenticatedServiceBase.cs` `RetryPolicy` `:41`, `BuildRetryPolicy` `:414`,
     `DefaultBackoff` `:372`, `IsRetryableException` `:358` (rule `:350-357`);
     `HttpResilienceDefaults.cs` `MaxRetryAttempts` `:32` (argument `:23-30`).
   - `JwksEndpointExtensions.cs` `MapJwksEndpoint` `:43`. `MMCA.Common.Aspire/Extensions.cs`: the
     forwarder comment `:55-57`, `ConfigureHttpClientDefaults` `:58`, `AddStandardResilienceHandler`
     `:69`, superseding the Revision (2026-11-23) item 5 anchors.
   - CHANGELOG line anchors in earlier revisions describe their own dates and are not re-pointed.

## Revision (2026-12-08)

Re-verified against current source. The three edge responsibilities, the three declines, the
delegations, the four bypass tiers and every default value are unchanged. One edge rejection is no
longer a plain 429, and the pin and bicep anchors moved.

1. **A throttled external sign-in redirects instead of answering 429.** Since MMCA.Common v1.339.0
   (`MMCA.Common/CHANGELOG.md:62`) the shared `RetryAfterRejection` wrapper
   (`MMCA.Common/Source/Build/RateLimiting/RetryAfterRejection.cs:60`) answers a refused top-level
   `GET` navigation to an `/auth/oauth/*` route (`IsTopLevelOAuthNavigation` `:89`, path match `:118`)
   with `Cache-Control: no-store` and a redirect to `/login?error=oauth_throttled` (`:71-75`, the
   redirect at `:74`, error code `:29`), prefixed by `OAuth:UIBaseUrl` when set (`:36`). It applies
   at the edge: the edge window in `MMCA.Common.Aspire` installs it from its own linked copy
   (`GatewayRateLimitingExtensions.cs:390`), and the `MMCA.Common.Gateway` route policies install it
   from the copy that package links (`GatewayRoutePolicyExtensions.cs:82`,
   `MMCA.Common.Gateway.csproj:24`). Only ADC hosts the sign-in routes
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/OAuthController.cs:19`),
   proxied under its gateway's `/Auth/{**catch-all}` route
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:120`); Store offers no external sign-in
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs:69`).
   The ADC gateway container sets no `OAuth__UIBaseUrl` (`MMCA.ADC/infra/main.bicep:2835` is outside
   the gateway block), so its redirect is the relative path. Decision item 2 now records it, which
   supersedes the plain-429 wording of Decision item 2 that the Revision (2026-10-26) item 1 carries
   forward. Every other fixed-window rejection keeps the 429 and its `Retry-After`; a concurrency
   rejection stays a 429 with no `Retry-After` (`:64-67`).
2. Anchors re-verified against current source:
   - `RetryAfterRejection.cs`: type `:23`, `Format` `:45`, `WithRetryAfterHeader` `:60`, the
     "references no MMCA project" remark `:17-21` (sentence `:20`), superseding `:19` and `:42` in the
     Revision (2026-12-03) and `:12-17` in Decision item 2.
   - The `MMCA.Common.Gateway` pin is 1.341.0 on `main` in both consumers
     (`MMCA.ADC/Directory.Packages.props:186`, `MMCA.Store/Directory.Packages.props:45`), still in
     lockstep with `MMCA.Common.Aspire`, `MMCA.Common.Azure` and `MMCA.Common.Azure.Startup` (ADC
     `:160`, `:176`, `:180`; Store `:33`, `:37`, `:41`). This supersedes the pin figures in the Status
     (1.185.0, 1.232.0, and the `:125` and `:14` anchors) and in the Revision (2026-12-06) item 5.
   - `GatewayRateLimiting__TrustedCallerSecret`: `MMCA.ADC/infra/main.bicep:3525` and `:3684`; ADC
     address book `:3502-3505`; Store `MMCA.Store/infra/main.bicep:2942-2943` and `:3066` hold.
   - Decision item 2's `GatewayRateLimitingExtensions.cs` anchors `:222`, `:258`, `:300-315`, `:326`,
     `:335`, `:386`, `:390`, `:395` hold, as does the Revision (2026-12-03) anchor `:249`.

## Revision (2026-12-18)

Re-verified against current source (MMCA.Common 1.346.0). The three edge responsibilities, the three
declines, the delegations, the four bypass tiers and every default value recorded earlier are
unchanged. One request transform joined the package, two behaviors are corrected, two rationales are
restated, and anchors moved.

1. **The gateway removes a client-supplied tenant header.** Since MMCA.Common v1.342.0
   (`MMCA.Common/CHANGELOG.md:108`) `Wire` registers a third transform,
   `GatewayTenantHeaderTransformProvider`, unless `MmcaGateway:ForwardTenantHeader` is true
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewayReverseProxyExtensions.cs:122-126`, setting
   at `GatewaySettings.cs:59`, default false). It strips `Tenancy:HeaderName` (default `X-Tenant-Id`)
   from every proxied request (`Transforms/GatewayTenantHeaderTransformProvider.cs:57-61`), so a service
   that trusts the header never reads a tenant the client named. Neither consumer sets the opt-out.
   Decision item 4, the narrowed decline and the bearer delegation now count three transforms and five
   headers, superseding "two transforms" and "four headers" in the Revision (2026-11-23).
2. **The correlation header is always rewritten.** Since v1.342.0 (`MMCA.Common/CHANGELOG.md:111`)
   `GatewayCorrelationMiddleware` writes the request header unconditionally
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayCorrelationMiddleware.cs:79`), so a
   header sent several times reaches the service as the one echoed value, and a caller value is kept
   only when an anchored match finds printable ASCII throughout (`:51`, `:104`). This supersedes the
   "rewritten only when the value changed" wording of the Revision (2026-10-06).
3. **The ADC gateway's throttled sign-in redirect is absolute.** Its container sets
   `OAuth__UIBaseUrl` to the UI origin whenever an external provider is configured
   (`MMCA.ADC/infra/main.bicep:3607-3609`), so a refused navigation lands on the UI's
   `/login?error=oauth_throttled`. This supersedes the relative-path statement in the Revision
   (2026-12-08) item 1.
4. **The relationship to ADR-019 is restated.** The service-tier global limiter is no longer
   authenticated-only: since v1.343.0 it also meters anonymous callers per client address by framework
   default
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:127-128`,
   applied at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:67-82`).
   ADC and Store set that window to 0 on every service (`MMCA.ADC/infra/main.bicep:2776`, `:3059`,
   `:3217`, `:3396`; `MMCA.Store/infra/main.bicep:2194`) because this edge meters visitors. The Status,
   Context, Decision item 2, Rationale and Related now say so; [ADR-019](019-rate-limiting.md) owns the
   service-side decision. The Rationale also names the bypassed paths the edge does not count: ADC's
   `/hubs`, metered by the service's own hub window, and Store's `/Payments` webhook, which no request
   limiter counts. The trade-off on the repeated correlation literals now names the tests that pin them
   and the one copy they do not.
5. **The active-probing rationale changed.** The reason both consumers state is that a probe has no
   healthy peer to steer to, because YARP's default `HealthyOrPanic` policy still routes to a sole
   destination marked unhealthy (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:51-54`,
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:26-31`), not that a probe would eject
   it. The billing reason stands, and the trade-off on the two `/alive` probes is corrected to match.
6. Anchors re-verified against current source:
   - The `MMCA.Common.Gateway` pin is 1.346.0 in both consumers (`MMCA.ADC/Directory.Packages.props:186`,
     `MMCA.Store/Directory.Packages.props:45`), still in lockstep with `MMCA.Common.Aspire`,
     `MMCA.Common.Azure` and `MMCA.Common.Azure.Startup` (ADC `:160`, `:176`, `:180`; Store `:33`,
     `:37`, `:41`), superseding the pin figures in the Status and earlier revisions.
   - `GatewayCorrelationMiddleware.cs`: constructor `:31`, `HeaderName` `:38`, `MaxLength` `:45`, mint
     chain `:73-75`, `OnStarting` `:82-86`, `Sanitize` `:97`, `UseGatewayCorrelation` `:122`. The
     literals repeat at `CorrelationIdMiddleware.cs:24`, `:27`, `:33` and `GatewayHeaderEncoding.cs:20`.
   - `GatewaySettings.cs`: `Retry` `:50` (class doc `:62-67`), `Enabled` `:74` (doc `:70-73`),
     `MaxRetryAttempts` `:77-78`, `Delay` `:81-82`, passive `:174`, `:178`, `:181` (doc `:167-170`),
     active `:192` (reasoning `:184-188`), `:196`, `:199`, `:202`, `/alive` `:210` (reasoning
     `:204-208`), header names `:220`, `:223`.
   - `GatewayReverseProxyExtensions.cs`: retry factory registered `:162`, conflict failure `:148-154`.
   - `GatewayRateLimiting__TrustedCallerSecret`: `MMCA.ADC/infra/main.bicep:3602` and `:3768`,
     `MMCA.Store/infra/main.bicep:2994-2995` and `:3118`; ADC address book `:3579-3582`; ADC Identity
     `OAuth__UIBaseUrl` `:2900`; `MMCA.ADC/infra/OPERATIONS.md` `Exempt` override `:848`, command `:897`.
   - `MMCA.Common.Aspire/Extensions.cs`: the forwarder comment `:69-71`, `ConfigureHttpClientDefaults`
     `:72`, `AddStandardResilienceHandler` `:83`, superseding the Revision (2026-12-06) item 5 anchors.

## Related
[ADR-008](008-service-extraction-topology.md) (the record that made the Gateway the only entry point
and gave it routing, CORS and auth forwarding; this is the first record to add cross-cutting behavior
to it), [ADR-019](019-rate-limiting.md) (the service-tier limiter layers this adds an edge-tier layer beside,
and whose anonymous per-address window ADC and Store set to 0 on their services because the edge meters
each visitor),
[ADR-079](079-shared-http-middleware-pipeline.md) (the shared service pipeline the gateways sit outside
of, which is what left these three behaviors unowned),
[ADR-041](041-observability-and-telemetry.md) (the correlation id extended one hop outward, and the
duplicated-literal cost the second header-name declaration repeats),
[ADR-004](004-authentication-dual-fetch.md) (the validation authority the edge declines to duplicate,
and the JWKS discovery path the unconditional bypass protects),
[ADR-025](025-startup-warmup-readiness.md) (the readiness model these downstream checks stay out of:
they report on `/health` only, and liveness stays process-local),
[ADR-070](070-fail-fast-configuration-contract.md) (the fail-fast contract this kit's settings honor on
both construction paths, the options pipeline and the registration-time check the closed-over copy
requires),
[ADR-084](084-stripe-webhook-ingress.md) and [ADR-039](039-live-channel-push.md) (the two traffic
shapes the configurable bypass list exists for),
[ADR-089](089-gateway-topology-owned-by-configuration.md) (the other half of this wave: what the
Gateway routes, as opposed to what it does to a request on the way through).
