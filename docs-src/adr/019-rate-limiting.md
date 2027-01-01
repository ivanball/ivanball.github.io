# ADR-019: Layered Rate Limiting

## Status
Accepted. Revised 2026-08-01 (the `auth-ip` per-IP anonymous-authentication limiter, which the shared
auth controller applies to login and register by default, is recorded as the third layer; the
anonymous-surface trade-off was corrected to match; the edge trust posture behind every IP partition
key was made explicit). Revised 2026-08-18 (the hard-coded limits become a bound `RateLimitingSettings`
section, a sliding-window algorithm option joins the fixed window, and the global and `UserPolicy`
partitions gain an optional Redis-backed distributed limiter with a fail-open posture, which partly
retires the "in-process counters" trade-off below; `auth-ip` stays deliberately local. See the
Revision (2026-08-18) at the end).
Revised 2026-09-07 (the gRPC exemption keys on endpoint metadata and the negotiated protocol
instead of a caller-set header; anonymous `/hubs` traffic is metered per IP; ADC's tighter gateway
policy is scoped to the two credential-submission routes; and a trusted-internal-caller exemption
generalizes the synthetic-traffic bypass).
Revised 2026-09-19 (the Decision is brought in line with the two revisions below and with the
current `auth-ip` surface: the gRPC exemption reads endpoint metadata rather than a content type,
anonymous hub traffic is metered before the anonymous exemption applies, the second global
partition key is the subject claim, and `auth-ip` now covers password reset and email confirmation
alongside login and register).
Revised 2026-09-30 (the global and `UserPolicy` partitions key on the subject claim first and fall
back to identity name, because the name claim carries the non-unique full name, so two users with the
same name shared one bucket; MMCA.Common v1.213.0).
Revised 2026-09-10 (both gateways scope `auth-tight` to the two credential routes, and the
trusted-caller client half ships in the framework as `AddTrustedCallerHeader`).
Revised 2026-10-01 (the output-cache list reads as a sample, and the `auth-ip` no-IP rule no longer
claims to mirror the global limiter).
Revised 2026-10-06: every ADC service binds the `RateLimiting` section, and the email-confirmation
`auth-ip` decoration is recorded as owned by the framework base rather than by each app.
Revised 2026-10-07: the distributed limiter's Redis partition key is qualified by the application
namespace (MMCA.Common v1.232.0), so by default two MMCA applications sharing one Redis no longer
share counters.
Revised 2026-10-19: Store's three services bind the `RateLimiting` section too, so both apps call the
configuration overload in every service.
Revised 2026-10-21: the distributed limiter's increment and expiry run as one atomic Lua script, so
no fault between them can leave a counter key without a TTL, and the forwarded-header trade-off
records that both Bicep templates declare service ingress internal-only.
Revised 2026-10-26: anchors refreshed after the source moves since 2026-10-21, and Related names
ADR-135 as the record that owns the application-namespace decision the Redis partition key follows.
Revised 2026-10-28: anchors refreshed after the Bicep, UI host and Identity service source moves
since 2026-10-26.
Revised 2026-11-17: the opt-in `FixedPolicy` and `UserPolicy` named policies, their partition
selector and their `PermitLimit`, `QueueLimit` and `PerUserPermitLimit` settings are removed because
no consumer named them, so `auth-ip` and `mcp` are the only named policies (MMCA.Common v1.300.0).
See the Revision (2026-11-17).
Revised 2026-11-23: the `auth-ip` surface is recorded as twelve framework actions (machine-client
token, OAuth discovery, passkey sign-in and sign-in links join the original six), Store's own
`quote-ip` policy is recorded as the one consumer-registered policy, ADC's and Store's services and UI
hosts reach `AddCommonRateLimiting` and `AddTrustedCallerHeader` through the framework host builders
rather than a per-app call (Helpdesk's single web host still calls `AddCommonRateLimiting` itself),
ADC's gateway puts `auth-tight` on a third route (the machine-client token), and
anchors are refreshed.
Revised 2026-12-03 (MMCA.Common v1.331.0): every per-IP partition keys on one shared client-address
key that treats an IPv6 /64 as one client and unmaps an IPv4-mapped address; the idempotency filter's
anonymous subject keeps the raw address. See the Revision (2026-12-03).
Revised 2026-12-06: `auth-ip` joins the distributed windows (one Redis window per IP, counting
locally on a Redis fault instead of failing open), a third named policy `wellknown` meters the
JWKS and OIDC discovery documents per IP, the OAuth `exchange` POST carries `auth-ip` (thirteen framework
actions), and anchors are refreshed. See the Revision (2026-12-06).
Revised 2026-12-08: Store's `quote-ip` window is recorded as answering a refusal with the time left
in the current window as `Retry-After`, the same hint the framework's own in-memory fixed windows
give, and anchors are refreshed. See the Revision (2026-12-08).
Revised 2026-12-18: the anonymous exemption is reversed as the framework default, so the global
limiter also meters anonymous callers per client address (`AnonymousPermitLimit`, default 300 a minute;
0 on every ADC and Store service, 300 in Helpdesk), a trusted-caller secret counts a server-rendered UI
host's calls per visitor, `mcp` counts locally on a Redis fault, ADC's `ticket-claim-ip` is recorded
as a second consumer-registered policy, the title drops "Authenticated-Only", and anchors are
refreshed. See the Revision (2026-12-18).
Revised 2027-01-01: the reasons for the `auth-ip` default of 30 and for leaving `RefreshAsync` without
`auth-ip` are restated, because a Blazor Server host forwards the visitor's address on its sign-in and
refresh calls; both choices stand. See the Revision (2027-01-01).
## Context
Every service exposes read and write endpoints to the public internet through the gateway (ADR-008).
Abusive or runaway clients (scrapers, credential stuffing, retry storms, a buggy SPA stuck in a loop)
can exhaust a service's threads, database connections, and downstream quotas. ASP.NET Core ships a
rate-limiting middleware, but "turn on rate limiting" is not the decision: the load-bearing questions
are *who* gets limited, *by what partition key*, and *what is exempt*. A naive per-IP global limiter,
one that keys every request on the connection address at one permit count, is actively wrong here for
three reasons:

- Public read endpoints are output-cached, so legitimate anonymous browsing is cheap, and a cap on it
  has to be sized for browsing.
- Anonymous server-rendered (Blazor Server) traffic all shares the UI host's outbound IP, and behind a
  gateway every request shares the gateway's, so a partition on the raw connection address would
  throttle every public visitor as if they were a single abuser.
- Login and registration brute-force is a distinct threat with a distinct control (account lockout
  and per-IP registration throttling), not a general request cap.

## Decision
Rate limiting is **layered**: an always-on global limiter meters authenticated callers per user and, by
framework default, anonymous callers per client address, and named policies put a separate cap on the
endpoints that need one.

1. **A global limiter with one window per caller.** `AddCommonRateLimiting`
   (`MMCA.Common.API`) installs a `GlobalLimiter` (active on every request through `UseRateLimiter`)
   that:
   - **Exempts infrastructure traffic** outright (`NoLimiter`): `/health`, `/alive`, JWKS / OIDC
     discovery (`/.well-known/*`), and gRPC inter-service calls, recognized from the routed
     endpoint's gRPC metadata rather than from the caller-set `application/grpc` content type (see
     the Revision (2026-09-07)). These are legitimately high-frequency. The JWKS and OIDC discovery
     documents are still metered, by the `wellknown` named policy those endpoints carry themselves
     (item 4), not by the global limiter. The app-association documents
     (`/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association`, `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Endpoints/AppAssociationEndpointExtensions.cs`) carry no named policy. ADC and Store map them on their Blazor UI hosts, where
     the UI host's per-IP edge limiter, which does not exempt `/.well-known`
     (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`),
     is the only limiter that counts them.
   - **Caps each anonymous client address** at `AnonymousPermitLimit` requests per one-minute window
     (default 300; `null` or 0 turns the window off, `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs`, applied at
     `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs`).
     An anonymous request to a configured hub path prefix is counted first, in a window of its own per
     client IP at `AnonymousHubPermitLimit`, which stays on when the general window is off.
     The limit is set per host, by what address the host sees:
     - **ADC and Store set it to 0 on every service**
       (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`, applied), because their ingress is internal-only and the gateway edge
       already meters anonymous traffic per visitor
       (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingSettings.cs`).
       Store's template adds that every request reaches its services from the gateway or a peer service,
       so a window here would count every visitor as one client
       (`MMCA.Store/infra/main.bicep`); ADC's records that its services do see the visitor's
       address, which its UI host forwards, and that a second window is not wanted
       (`MMCA.ADC/infra/main.bicep`).
       Both AppHosts set the same 0 through the framework's `WithoutAnonymousRateLimit`
       (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/OriginSigningExtensions.cs`; `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`), and a
       `BackgroundHopDeploymentTests` class in each repo pins template and AppHost
       (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/Deployment/BackgroundHopDeploymentTests.cs`; `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/Deployment/BackgroundHopDeploymentTests.cs`).
     - **Helpdesk runs it at 300**, because its API is reachable directly rather than only through a
       gateway (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json`).
   - **Counts a trusted UI host's anonymous calls per visitor.** A request that presents
     `RateLimiting:TrustedCallerSecret` in `TrustedCallerHeaderName` (default
     `X-Internal-Caller-Key`, `RateLimitingSettings.cs`) as a single header value, compared
     in constant time (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs`), is counted
     against the visitor address it forwards rather than against its own. With no secret
     configured, the default, no caller is trusted. Helpdesk's AppHost gives its API and its Blazor
     UI host one generated value (`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.AppHost/Program.cs`), and the UI host stamps it through `AddTrustedCallerHeader`
     (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs`).
   - **Caps each authenticated caller** to `globalPermitLimit` (default 300) requests per fixed
     one-minute window, partitioned by the subject (`sub`) claim, then identity name, then remote IP,
     rejecting overage with `429 Too Many Requests`.
2. **The anonymous window is a coarse cap; each specific anonymous threat has its own control.** Public
   reads are served from the output cache (`UseOutputCache`; ADC's Conference service defines one
   public-endpoint policy per public aggregate, among them `EventsCache` / `CategoriesCache` /
   `QuestionsCache` / `RoomsCache`, registered in the `ConfigureOutputCache` callback it hands to
   `AddMmcaServiceHost`, `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`), and
   login/registration brute-force is handled by `LoginProtectionService`: a sign-in lockout counted per
   account and client network under a higher account-wide ceiling, plus per-IP registration throttling,
   a design owned by
   [ADR-029](029-authentication-brute-force-protection.md).
3. **A per-IP cap on the anonymous authentication endpoints, on by default.** `AddCommonRateLimiting`
   also registers the named policy `RateLimitPolicyAuthIp` (`"auth-ip"`): a fixed one-minute window
   keyed on the client IP, `authIpPermitLimit` (default 30) requests, overage rejected with `429`.
   It is not left to each app to attach. `AuthControllerBase`
   (`MMCA.Common.API`) decorates `LoginAsync` and `RegisterAsync`, and
   `PasswordResetAuthControllerBase` decorates the `forgot-password` and `reset-password` actions,
   and `EmailConfirmationControllerBase` decorates the two anonymous email-confirmation actions,
   `send-email-confirmation` and `confirm-email`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EmailConfirmationControllerBase.cs`). Seven more anonymous credential actions carry it the same way:
   `MachineTokenControllerBase` on the machine-client token action
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/MachineClients/MachineTokenControllerBase.cs`),
   `OAuthControllerBase` on `discover` (`.../Controllers/OAuthControllerBase.cs`) and on the
   `exchange` POST that redeems a single-use code for an access and refresh token pair,
   `PasskeysControllerBase` on `signin/options` and `signin`
   (`.../Controllers/Passkeys/PasskeysControllerBase.cs`), and `SignInLinkControllerBase`
   on `sign-in-link` and `sign-in-link/redeem`
   (`.../Controllers/SignInLinks/SignInLinkControllerBase.cs`). All thirteen carry
   `[EnableRateLimiting(WebApplicationBuilderExtensions.RateLimitPolicyAuthIp)]`,
   so any consumer that inherits one of those bases gets them without opting in. The list is not
   every anonymous OAuth action: the `complete` callback
   (`.../Controllers/OAuthControllerBase.cs`) and the provider challenge actions
   carry none, so only the anonymous window of item 1 counts them, where a host runs it. An app may also
   name the policy on its own anonymous actions: Store's guest-order controller does
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/GuestOrdersController.cs`). Store's and ADC's
   Identity `EmailConfirmationController` derive from that base and add no attribute of their own
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/EmailConfirmationController.cs`, `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/EmailConfirmationController.cs`).
   **What an override inherits, settled empirically
   (2026-08-13):** `EnableRateLimitingAttribute` leaves `AttributeUsage.Inherited` at its default of
   `true`, and a derived override therefore still sees the base attribute through
   `GetCustomAttributes(inherit: true)`, so a bare override very likely retains the policy rather
   than silently dropping it. The convention is unchanged regardless: apply the attribute explicitly
   on **every** override (ADC always did; Store now does), because endpoint metadata resolution is
   not something an app should have to reason about per action, and a dropped policy fails silently.
   Two guards pin it instead of leaving it to argument: a MMCA.Common reflection test that asserts
   both the base decoration and the inherited-on-an-override case, and a Store integration test that
   reads the booted host's `EndpointDataSource` and asserts `POST /Auth/register` carries the
   `auth-ip` policy in its metadata (the only check independent of the reflection question). It
   exists because the other two layers leave one hole between them: the anonymous window is sized for
   browsing, far too loose for credentials (and is off on every ADC and Store service), and the lockout
   counts per account, so a password spray (one password, many emails) from a single source would
   otherwise be barely throttled
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`).
   Three details are deliberate:
   `RefreshAsync` does **not** carry `auth-ip` (renewal is automatic and periodic, and one address is often
   many people, such as a venue behind one NAT address, who would share one bucket for renewals; a Blazor
   Server host issues it server-side and stamps the visitor's address in `X-Forwarded-For`,
   `MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/CookieSessionRefresher.cs`), so as an anonymous action it counts only in the
   anonymous window of item 1; a request with no attributable IP gets `NoLimiter` rather than sharing
   one bucket with every other such request, the choice the global limiter's anonymous
   window also makes
   (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs`) and a deliberate difference from
   its other two partitions, which put an unattributable authenticated request in one shared
   `"authenticated"` bucket (`WebApplicationBuilderExtensions.RateLimiting.cs`) and an unattributable
   anonymous hub request in one shared `"anonymous-hub"` bucket
   (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs`); and the default
   is 30 rather than a tighter 10 because many users can still share one address. A Server-circuit login
   leaves from the UI host, which stamps the visitor's address in `X-Forwarded-For`
   (`BrowserOriginHandler`,
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/BrowserOriginHandler.cs`), but the limiter
   counts that address only where the header survives the hops to the service.
4. **The two other named policies belong to endpoints the framework maps.** `AddCommonRateLimiting` also
   registers `RateLimitPolicyMcp` (`"mcp"`,
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`),
   one window per user id, then name, then client IP at `McpPermitLimit` requests per minute (default 60,
   `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs`). It is inert until
   an endpoint names it, and `MapCommonMcp` is the one caller that does
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs`, ADR-138). It also registers
   `RateLimitPolicyWellKnown` (`"wellknown"`): one window per client IP (`WellKnownRateLimitPartition`,
   `NoLimiter` for an unattributable IP) at `WellKnownPermitLimit` requests per minute (default 60,
   `RateLimitingSettings.cs`). The JWKS and OIDC discovery endpoints name it themselves
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Endpoints/JwksEndpointExtensions.cs`,
   `.../Endpoints/OidcDiscoveryEndpointExtensions.cs`), so it applies even though the global limiter bypasses
   `/.well-known` (`WebApplicationBuilderExtensions.RateLimiting.cs`). Both gateways declare an edge policy of
   the same name and attach it to their `/.well-known` routes
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`;
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`). The framework registers no general-purpose
   tightening policy: an action that needs a tighter cap than the global default needs a policy its host
   registers. The two opt-in policies that once filled that role were removed because no consumer named them
   (see the Revision (2026-11-17)). Two consumer modules register their own. Store's Sales module has
   `quote-ip` (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/QuoteRateLimiting.cs`), a fixed
   one-minute window per client IP at 120 permits with `NoLimiter` for an unknown IP, built by
   `RateLimitPartitions.FixedWindowWithRemainingRetryAfter` so a refused quote's `Retry-After` is the time
   left in the current window rather than the whole window
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitPartitions.cs`). That is the hint
   the framework's own policies already give: every in-memory fixed window `AddCommonRateLimiting` builds uses
   `RemainingWindowFixedWindowRateLimiter`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`),
   which rewrites the rejection's hint to the time remaining
   (`MMCA.Common/Source/Build/RateLimiting/RemainingWindowFixedWindowRateLimiter.cs`) and is linked into the
   gateway edge, UI.Web and Gateway route-policy limiters as well; the helper exists so a host policy answers
   a rejection the same way (`RateLimitPartitions.cs`). `quote-ip` is added to the host's limiter options by
   `AddQuoteRateLimiting` (`QuoteRateLimiting.cs`) and named by the bag-quote action and the best-sellers
   action (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/OrderQuotesController.cs`,
   `.../Controllers/BestSellersController.cs`). It is separate from `auth-ip` so a busy checkout's repeated
   re-pricing cannot spend the bucket that guest-order placement also draws on (`QuoteRateLimiting.cs`). ADC's
   Engagement module has `ticket-claim-ip`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/RateLimiting/TicketClaimRateLimiting.cs`,
   added from `.../MMCA.ADC.Engagement.API/DependencyInjection.cs`), named by the ticket claim action
   (`.../MMCA.ADC.Engagement.API/Controllers/TicketsController.cs`): 10 claims per 60 minutes per public
   client address (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/Tickets/TicketSettings.cs`),
   built by the same helper, with `NoLimiter` for a private, loopback or unknown address
   (`TicketClaimRateLimiting.cs`).
5. **The client IP these partitions key on is whatever the edge forwards, and that is trusted from any
   proxy.** Every IP-keyed partition above reads `HttpContext.Connection.RemoteIpAddress`, with one
   exception: the anonymous window reads, for a proven trusted caller only, the right-most
   `X-Forwarded-For` entry left after the forwarded-headers step, and falls back to the connection
   address when there is none
   (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs`). `UseForwardedHeaders` has
   already rewritten `RemoteIpAddress` from `X-Forwarded-For` earlier in the same shared pipeline
   (`UseCommonMiddlewarePipeline` runs forwarded headers before `UseRateLimiter`). That middleware is
   configured to trust **any** proxy: the pipeline clears both `KnownProxies` and `KnownIPNetworks`,
   because cloud reverse proxies (Azure Container Apps, AWS ALB) front the services from internal
   addresses that are not in the default allow-lists, and an unlisted proxy means the headers are
   ignored and every request is attributed to the proxy instead. The decision is to take a
   caller-supplied IP as canonical rather than to run with no usable client IP at all.
6. **Every per-IP partition keys on one client-address key, not the raw address.**
   `ClientAddressKey.For` unmaps an IPv4-mapped address (`::ffff:a.b.c.d`) to plain IPv4 and masks an
   IPv6 address to its /64 prefix, so a subscriber rotating the low 64 bits of its address, or one
   client seen through two spellings on a dual-stack hop, stays one partition
   (`MMCA.Common/Source/Build/RateLimiting/ClientAddressKey.cs`, the text overload, the reasoning). It
   is one source file linked as an internal type into `MMCA.Common.API`, `MMCA.Common.Infrastructure`,
   `MMCA.Common.Aspire`, `MMCA.Common.UI.Web` and `MMCA.Common.Gateway`, because the Gateway package
   references no MMCA project (`ClientAddressKey.cs`, `MMCA.Common/Source/Hosting/MMCA.Common.Gateway/MMCA.Common.Gateway.csproj`). The callers are
   the `auth-ip` window
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`),
   the `wellknown` window, the global limiter's IP fallback, the anonymous-hub and
   anonymous partitions
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs`), the `mcp` fallback
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/McpCallerKey.cs`), the Blazor
   host's edge limiter
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`),
   the gateway's per-IP and per-visitor windows
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs`; `MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewaySettings.cs`), the IPv6
   networks of the sign-in lockout
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.Lockout.cs`), and the
   registration cap in `LoginProtectionService`, which normalizes inside the service rather than where
   the controller reads the address, so the session record behind sign-in history keeps the real
   address; the stored key is a hex SHA-256 of the client-address key
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs`).
   A public wrapper exposes the same key to consumer limiters
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/ClientAddressPartitionKey.cs`).
   The idempotency filter's anonymous subject is deliberately not this key: it keeps users' cached
   replays apart and is not a limiter, so masking it to /64 would let neighbours share each other's
   replays (`ClientAddressKey.cs`; the raw `anon:{address}` subject at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyFilter.cs`, ADR-017).

## Rationale
- **Key each caller on the best identity available.** An authenticated request is tied to a principal
  and usually drives the database; capping per-principal stops a single account from monopolizing a
  service. An anonymous request has only its client address, and leaving it uncounted would leave
  every anonymous route that no named policy covers (the OAuth challenge starts and completion, token
  refresh, any `[AllowAnonymous]` route a consumer adds) unthrottled from a single source.
- **Do not punish shared-origin anonymous traffic.** Blazor Server fronts public browsing behind one
  IP, and a gateway fronts its services behind one, so a window keyed on that address would throttle
  legitimate visitors together. The anonymous window is therefore counted where the visitor is
  visible: a UI host that calls the API directly proves itself with the trusted-caller secret and is
  counted per visitor it forwards, and a service behind the gateway sets the window to 0 because the
  edge already counts each visitor.
- **Right control per threat.** Brute-force is an auth concern answered by the sign-in lockout plus a
  per-IP cap on the anonymous credential endpoints that carry it (login, register, password reset,
  email confirmation, the machine-client token, OAuth discovery and code exchange, passkey sign-in
  and sign-in links); general overload is a per-user or per-address request cap;
  infrastructure endpoints must never be throttled. A single global IP bucket conflates all three.

## Trade-offs
- **Anonymous protection at the service depends on how the host is reached.** With the framework
  default, an uncached anonymous endpoint added later inherits the per-address window. On a service
  that sets `AnonymousPermitLimit` to 0, every ADC and Store service today, it inherits nothing at the
  service and only the gateway edge counts it. The setting is a manual choice per host and each wrong
  choice has a cost: a service behind a gateway that keeps the default counts all its visitors as one
  client wherever it sees the gateway's address rather than theirs, and a directly reachable host that sets 0 leaves every anonymous route without a named policy
  unmetered. Under either setting the anonymous surface is also covered endpoint by endpoint: the
  anonymous credential endpoints (login, register, password reset, email confirmation,
  the machine-client token, OAuth discovery and code exchange, passkey sign-in and sign-in links) carry
  the `auth-ip` limiter, with the login-protection service on top of
  it for login and register; anonymous hub paths are metered per IP by the global limiter itself;
  the JWKS and OIDC discovery documents carry the `wellknown` policy; and public reads are served
  from the output cache. The app-association documents under `/.well-known` carry no named policy
  (`AppAssociationEndpointExtensions.cs`), so on the UI hosts that map them only the UI
  host's per-IP edge limiter counts them (`UiRateLimitingExtensions.cs`). An
  anonymous endpoint that needs a tighter cap than browsing still has to opt into a named policy or
  its own control.
- **The per-IP cap keys on a header a caller can set.** Trusting forwarded headers from any proxy is
  what makes the IP usable at all behind a cloud load balancer, but it makes a spoofable input the
  partition key of a security control. The exposure is bounded rather than absent: `ForwardLimit` is
  left at its default of 1, so only the rightmost `X-Forwarded-For` entry is consumed, and a proxy
  that appends the real client address wins for any traffic that actually traverses it. A caller that
  can reach a service **without** passing through that proxy can name its own IP and mint a fresh
  `auth-ip` or anonymous bucket per request, and the lockout's network scope keys on the same address,
  so the control still standing in front of password guessing is the lockout's account-wide ceiling
  (ADR-029), which no address influences. Containing this is a deployment concern, not a limiter one:
  either the gateway is the only reachable ingress, or the allow-lists carry the real proxy ranges.
  Neither is enforced in code: no source in Common, ADC or Store sets `ForwardLimit` or populates
  `KnownProxies` (the shared options only clear them, `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/CommonForwardedHeaders.cs`). The first
  is declared in infrastructure instead: both Bicep templates give every service container app
  internal-only ingress (`external: false`, `MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`) and expose only the gateway and the
  UI host (ADC; Store), so traffic from outside the environment
  reaches a service only through the gateway. A caller already inside the container-apps
  environment can still reach a service directly.
- **Per-user partitioning depends on the authenticated principal being populated** when the limiter
  partitions the request, so the limiter's placement relative to authentication in the request
  pipeline is load-bearing: move it and the partition sees a different (or empty) principal.
- **Defaults are deployment-agnostic.** 300 requests/min per user, and per anonymous
  client address, is a coarse backstop, not a tuned SLO; a service with heavier legitimate traffic must
  raise it, and a stricter endpoint needs a policy its host registers, since the framework ships none
  for that purpose.
- **In-process counters, where a limiter is not distributed.** A local limiter's state is
  per-instance, so across N replicas its effective ceiling is roughly N times the configured limit.
  This holds always for the gateway limiters and for the Blazor UI host's edge limiter (an
  in-memory fixed window with no Redis path, `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`),
  and for every service window (global, anonymous, hub, `mcp`,
  `wellknown` and `auth-ip`) in any host that leaves `Distributed` unset or registers no Redis
  multiplexer (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`; the settings list at `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs`).
  On the shared counter a Redis fault fails the global, anonymous, hub and `wellknown` windows open
  (`countLocallyOnRedisFault: false`, `WebApplicationBuilderExtensions.RateLimiting.cs`; `WebApplicationBuilderExtensions.AnonymousRateLimiting.cs`), while `auth-ip` and `mcp` count
  per instance until Redis recovers (`true`, `WebApplicationBuilderExtensions.RateLimiting.cs`): a login throttle, or a cap on calls that can drive a paid model, is worse open than local
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RedisFixedWindowRateLimiter.cs`, `AcquireLocally`). After a fault the connection's `RedisOutageCircuit` gives every
  request that same answer without contacting Redis until it probes again. ADC production sets `RateLimiting__Distributed=true` on all four services
  (`MMCA.ADC/infra/main.bicep`). The AppHost does the same only in
  its opt-in multi-replica run: it reads `MmcaReplicas.FromEnvironment("ADC_REPLICAS")` and passes
  `distributedRateLimiting: true` for the four services and `false` for the gateway
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`), and the framework helper floors
  the count at 1, changes nothing at 1 or less, and sets `Distributed` only when that flag is true
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/MmcaReplicas.cs`). So there
  every framework service window shares one Redis budget across replicas, `auth-ip` included, and only
  the in-memory `ticket-claim-ip` policy and the gateway and UI host edge limiters scale with replica
  count (`MMCA.ADC/infra/main.bicep`; the UI app scales to `conferenceScaledMaxReplicas`); ADC raises its
  conference-day `RateLimiting__AuthIpPermitLimit` to `'1200'` so that one shared window keeps the
  capacity four per-replica windows of 300 had. Store sets no
  `Distributed` value, so every Store limiter stays per-instance.

## Revision (2026-08-18)
The layering above is unchanged: the global limiter is still authenticated-only, infrastructure and
anonymous traffic are still exempt, `auth-ip` still covers login and register by default, and
`FixedPolicy` / `UserPolicy` are still opt-in with nothing applying them. Three things below it
changed.

1. **The limits are now a validated settings section.** `RateLimitingSettings`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs`) binds
   the `"RateLimiting"` section at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.cs`,
   falling back to a default instance when the section is absent, so an unconfigured host keeps
   exactly the behavior this record describes. Every figure the Decision quotes now has a named home
   and a `[Range]`: `GlobalPermitLimit` 300, `AuthIpPermitLimit` 30,
   `PerUserPermitLimit` 30 for `UserPolicy`, and `PermitLimit` 100 plus `QueueLimit` 2 for
   `FixedPolicy`.
2. **A sliding window is selectable.** `Algorithm` takes `RateLimitAlgorithm.FixedWindow`
   (the default) or `SlidingWindow`
   (`.../RateLimiting/RateLimitAlgorithm.cs`), with `SegmentsPerWindow` defaulting to 4
   (`[Range(1, 60)]`, ignored under `FixedWindow`). The window itself stays one minute under
   both algorithms (`RateLimitAlgorithm.cs`), so this is a smoothing choice, not a new cap: a
   fixed window lets a caller spend a full minute's budget in the last second of one window and again
   in the first second of the next, and the segmented window removes that doubling at the cost of
   holding per-segment state.
3. **The global and `UserPolicy` partitions can be Redis-backed.** `Distributed` (default
   `false`) swaps in `RedisFixedWindowRateLimiter`
   (`.../RateLimiting/RedisFixedWindowRateLimiter.cs`), which keys on
   `rl:{partitionKey}:{unixMinute}`, performs a `StringIncrementAsync`, and sets
   a 65-second TTL only on the increment that created the key (the 5 seconds of slack
   being deliberate clock skew), admitting the request when the returned count is within
   the permit limit. Three partitions opt in: the global limiter
   (`WebApplicationBuilderExtensions.cs`, Redis scope `"global"`), `UserPolicy`
   (scope `"user"`), and, since the 2026-09-07 revision below, the anonymous
   hub partition (`AnonymousPartition`, scope `"hub"` at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.cs`).

**`auth-ip` deliberately stays in-memory** (`allowDistributed: false`, `WebApplicationBuilderExtensions.cs`, rationale), as does `FixedPolicy`. The per-IP cap on the anonymous authentication endpoints is a coarse brute-force
backstop sitting in front of a control that is already global and stateful, the ADR-029 per-email
lockout; making it distributed would put a Redis round trip on the login path to tighten a limit whose
per-replica multiplication is already accounted for in its generous default of 30.

**The distributed limiter fails open.** Any Redis fault other than cancellation is caught and the
lease is granted, with a warning emitted at most once per window through an
`Interlocked.Exchange` guard on a static field. That is the same posture the
global limiter already takes for a request with no attributable IP: a rate limiter is a backstop, and
a broken backstop must not become an outage. Two consequences are worth naming. The increment and the
comparison are not transactional, so genuinely concurrent requests can overshoot the limit
slightly, which is accepted for a coarse cap. And setting `Distributed = true` in a host with no
`IConnectionMultiplexer` registered **silently degrades to the in-memory limiter** rather than failing
startup (documented at `RateLimitingSettings.cs`), so this setting sits outside the
ADR-070 fail-fast contract and a misconfiguration looks exactly like success.

The "In-process counters" trade-off above is therefore **narrowed rather than removed**: the effective
ceiling is still roughly N times the configured limit across N replicas for `auth-ip` and
`FixedPolicy`, and for the global and per-user partitions in any host that has not set `Distributed`
or has no multiplexer. Every other trade-off in this record stands unchanged, including the
forwarded-header trust posture, which the Redis partition key inherits verbatim.

## Revision (2026-09-07)
The layering is unchanged: the global limiter is still authenticated-only, login and register still
carry `auth-ip`, and infrastructure paths are still exempt. Four things below it moved, all from the
2026-09-07 security review.

1. **The gRPC exemption no longer trusts a request header** (SEC-Common-44). `IsRateLimitBypassed`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.cs`, applied) decides on gRPC **endpoint metadata**, which routing produces from the server's
   own `MapGrpcService` registrations, so stamping `Content-Type: application/grpc` on an ordinary
   request no longer switches off the per-user cap. The HTTPS-redirect skip that shared the old test
   keys on the negotiated protocol instead (`MiddlewarePipelineBuilder.IsCleartextHttp2`, `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs`, branched).
2. **Anonymous hub traffic is metered rather than exempt** (SEC-ADC-25). `IsAnonymousHubRequest`
   (`WebApplicationBuilderExtensions.cs`) matches the request path against
   `RateLimitingSettings.HubPathPrefixes` (default `["/hubs"]`, `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs`) and
   partitions those requests per client IP at `AnonymousHubPermitLimit` (default 60 per minute, applied at `WebApplicationBuilderExtensions.cs`). This is the one hole the
   "exempt anonymous traffic" rule left that no edge control reliably covers: a hub path is a
   long-lived upgrade an edge limiter is usually configured to pass through, and the traffic is
   anonymous until the connection is established.
3. **A trusted internal caller can be exempted at the gateway.**
   `GatewayRateLimitingSettings.TrustedCallerSecret` and `TrustedCallerHeaderName`
   (default `X-Internal-Caller-Key`)
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingSettings.cs`)
   generalize the synthetic-traffic bypass that already sat beside them. It is off
   unless the secret is configured, the header is single-valued, and the comparison is constant time
   (`CryptographicOperations.FixedTimeEquals`, `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs`, wired). It exists for the shared-origin problem this record already names: a
   server-rendered UI host's own back-end calls, token refresh above all, otherwise collapse into one
   client-IP partition and throttle every visitor together.
4. **ADC scopes its tighter gateway policy to the credential-submission routes.** The gateway's
   `auth-tight` policy (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`) is attached to
   `identity-auth-login` and `identity-auth-register` and to nothing else, so `/Auth/refresh` keeps the
   exemption this record requires for Blazor Server circuits, whose refreshes all leave from the UI host's
   address.

## Revision (2026-09-10)

**Both gateways now scope `auth-tight` the same way, and the trusted-caller exemption's client half
ships in the framework.** Two items, both landed.

1. **Store's gateway splits the credential routes out of the `/Auth` catch-all.** Its `auth-tight`
   policy (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`) is attached to `identity-auth-login`
   and `identity-auth-register`, and the remaining `identity-auth` route matching `/Auth/{**catch-all}`
   carries no `RateLimiterPolicy` at all, so refresh, logout, forgot-and-reset and the OAuth callbacks sit on
   the edge global limiter alone. That is the same three-route shape ADC has, and it is what item 4 above
   requires of any Blazor Server host: a circuit's refreshes all leave from the UI host's single address, so a
   per-IP cap on `/Auth` throttles every visitor together. The pin moved with it:
   `CredentialRoutes_CarryTheTightRateLimiterPolicy`
   (`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/MmcaGatewayTests.cs`) asserts both directions, that every
   credential route carries the policy and that the set of routes carrying any policy is exactly that pair, so
   re-attaching it to the catch-all fails the build.
2. **The trusted-caller client half is framework code, not per-app code.** The header a UI host sends
   so its own back-end calls take the exempt partition is registered by
   `AddTrustedCallerHeader`, shipped in `MMCA.Common.UI.Web` 1.191.0
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs`, in the
   `extension(IServiceCollection services)` block). Both UI hosts call it and nothing else
   does (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`). The client reads the same
   `GatewayRateLimiting` section the gateway side already binds
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingSettings.cs`), which
   is now the one section name in both repos: Store's UI host declares
   `GatewayRateLimiting:TrustedCallerHeaderName` at
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/appsettings.json` and ADC's gateway declares
   the section at `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json` (the header name), with the secret injected as `GatewayRateLimiting__TrustedCallerSecret` by each template
   (`MMCA.Store/infra/main.bicep` and `MMCA.ADC/infra/main.bicep`).
   One name on both sides of the boundary is the point: a client sending under one key while the
   gateway reads another fails open silently, as a plain throttled caller.

## Revision (2026-10-01)
No decision or rationale changed. Two current-state statements in the Decision were corrected. The ADC
Conference output-cache list now reads as a sample of a larger per-aggregate set
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`) rather than as the complete set. The
`auth-ip` no-IP rule (`NoLimiter`,
`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`) no
longer claims to mirror the global limiter, because the global limiter does not fail open for unattributable
traffic: an authenticated request with no subject, name or IP shares the `"authenticated"` bucket and an
anonymous hub request with no IP shares the `"anonymous-hub"` bucket; only anonymous non-hub traffic gets
`NoLimiter`, and that is the anonymous exemption, not a no-IP rule. The rate-limiting registration now lives
in the partial `WebApplicationBuilderExtensions.RateLimiting.cs`.

## Revision (2026-10-06)

**Every ADC service binds the `RateLimiting` section.** ADC's Identity and Notification services now call the
configuration overload, `AddCommonRateLimiting(builder.Configuration)`
(`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`,
`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`), so their declared limits bind through
`RateLimitingSettings` instead of being ignored by the int overload. The Bicep key moved to the bound property
name, `RateLimiting__AuthIpPermitLimit` (`MMCA.ADC/infra/main.bicep`).

- **The email-confirmation `auth-ip` decoration belongs to the framework, not the apps.** Decision
  item 3 said each app's `EmailConfirmationController` applied the policy to the two actions the
  framework bases did not own. `EmailConfirmationControllerBase` now carries the attribute on both
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EmailConfirmationControllerBase.cs`) and the Store and ADC controllers are subclasses with no attribute of their own, so the
  Decision now counts six framework-decorated actions.
- The code references in this ADR were re-checked against the source.
- Anchors in the live sections (the Conference output-cache range and the unattributable-bucket
  anchors in Decision item 3) were re-verified against current source.

## Revision (2026-10-07)

Re-verified against current source. The layering, every default, the `auth-ip` surface, the fail-open posture
and both gateways' `auth-tight` scoping are unchanged. One storage detail of the distributed limiter moved.

1. **The Redis partition key is namespaced per application** (SEC-Common-53, shipped in MMCA.Common
   v1.232.0). The framework builds
   each `RedisFixedWindowRateLimiter` with the partition key `{namespace}:{scope}:{partition}`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`, rationale), where the namespace is `Cache:KeyPrefix` with its trailing colon
   trimmed, or `ApplicationNamespace.Resolve` when no prefix is set. That matches how
   the distributed cache resolves its own prefix: a configured `Cache:KeyPrefix` as is, else the
   application namespace plus `:`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs`). The limiter still prefixes `rl:` and appends the
   Unix minute (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RedisFixedWindowRateLimiter.cs`, documented), so the stored key is `rl:{namespace}:{scope}:{partition}:{unixMinute}`.
   By default, two MMCA applications pointed at one Redis therefore do not share a counter. Two
   hosts that set the same `Cache:KeyPrefix` or `Application:Namespace` share a namespace on
   purpose (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/ApplicationNamespace.cs`),
   and a host with no application name falls back to `app` (`ApplicationNamespace.cs`).
   The `rl:` keyspace
   the Related section names still holds.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-19)

**Store's services bind the `RateLimiting` section as well.** Catalog, Sales and Identity now call
`AddCommonRateLimiting(builder.Configuration)`
(`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`, `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`, `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`) in place of the
parameterless int overload, matching ADC's four services (Conference, Engagement, Identity, Notification). Store declares no `RateLimiting` section in its service
configuration today, so the bound settings fall back to their defaults and its limits are
unchanged; what changes is that per-environment tuning and the distributed Redis limiter
(Revision 2026-08-18) are reachable in Store by configuration alone.

## Revision (2026-10-21)

Re-verified against current source. The layering, every default, the `auth-ip` surface, the fail-open posture,
the 65-second TTL and both gateways' `auth-tight` scoping are unchanged. One storage detail of the distributed
limiter moved and one trade-off gained its infrastructure context.

1. **Increment and expiry are one atomic Lua script.** `RedisFixedWindowRateLimiter` no longer issues
   a `StringIncrementAsync` followed by a separate `KeyExpireAsync` (the shape Revision 2026-08-18
   records). `IncrementScript`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RedisFixedWindowRateLimiter.cs`)
   runs `INCRBY` and then `EXPIRE` only when the returned count is no greater than the permits
   requested, which is the increment that created the key, with `KeyTtlSeconds` 65; it is
   sent through `ScriptEvaluateAsync`, and the type documents why: no failure between the two
   commands can leave a key with no expiry. The increment and the permit comparison are still not transactional, so the slight concurrent overshoot accepted in Revision
   2026-08-18 stands. The fail-open `catch` and its warn-once
   `Interlocked.Exchange` guard (on the static field) are unchanged. The Related
   section now names the `INCRBY` script rather than a raw `INCR`.
2. **The forwarded-header trade-off records the declared ingress.** Its closing statement said
   neither containment option was enforced. That holds for code (nothing in Common, ADC or Store sets
   `ForwardLimit` or populates `KnownProxies`, `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/CommonForwardedHeaders.cs`, and the
   gateway copy only clears too, `MMCA.Common/Source/Hosting/MMCA.Common.Gateway/ForwardedHeadersExtensions.cs`), but both Bicep
   templates declare every service's ingress internal-only and expose only the gateway and UI host,
   so the trade-off now says so and names the residual in-environment path.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)

Re-verified against current source. The layering, every default, the `auth-ip` surface, the fail-open posture,
the atomic `INCRBY` script and its 65-second TTL, the application-namespaced Redis key, the declared
internal-only service ingress and both gateways' `auth-tight` scoping are unchanged. No behavior moved, and
the Related section gains the record that owns the application namespace.

1. **Related names ADR-135.** The Redis partition key's namespace (Revision 2026-10-07) is the
   application namespace that ADR-135 records as the one isolation rule for shared infrastructure
   keyspaces, so the Related section now points there for that decision rather than leaving it
   implied by this record and ADR-026.
2. The code references in this ADR were re-checked against the source.
3. The Redis partition key `{namespace}:{scope}:{partition}` takes its namespace from `RateLimitKeyNamespace`
   (trailing colon trimmed), and with no multiplexer registered the factory falls through to the in-memory
   limiters. `AddTrustedCallerHeader` is called from `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs` and
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs` and from no other host (outside those two, only
   MMCA.Common's own tests call it). Every service calls `AddCommonRateLimiting(builder.Configuration)`. In
   `MMCA.ADC/infra/main.bicep` `RateLimiting__Distributed` is set (the AppHost,
   `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, sets it only when `ADC_REPLICAS` is greater than 1),
   `RateLimiting__AuthIpPermitLimit` is `'300'`, service ingress is internal, the gateway and UI host are
   external, and the trusted-caller secret is injected. In `MMCA.Store/infra/main.bicep` service ingress is
   internal, the gateway and UI host are external, the trusted-caller secret is injected, and no service-side
   `RateLimiting__` key is set.

## Revision (2026-10-28)

Re-verified against current source. The layering, every default, the `auth-ip` surface, the declared
internal-only service ingress (only the gateway and the UI host are external in both templates), ADC's
`Distributed=true` on all four services, Store's absence of any service-side `RateLimiting__` key, and the
two-host scope of `AddTrustedCallerHeader` are unchanged. No behavior moved.

1. The code references in this ADR were re-checked against the source. In `MMCA.ADC/infra/main.bicep` service
   ingress is internal (the `external: false` entry there is Notification's internal gRPC port mapping), the
   gateway and UI host are external, `RateLimiting__Distributed` is set, `RateLimiting__AuthIpPermitLimit` is
   `'300'`, and the trusted-caller secret is injected. In `MMCA.Store/infra/main.bicep` service ingress is
   internal (the `external: false` entry there is Sales' internal gRPC port mapping), the gateway and UI host
   are external, and the trusted-caller secret is injected; the only rate-limiting keys are
   `GatewayRateLimiting__*`.

## Revision (2026-11-17)

The layering is unchanged: the global limiter is still authenticated-only, infrastructure and
anonymous traffic outside the hub paths are still exempt, and `auth-ip` still covers the anonymous
credential endpoints by default. What changed is the set of named policies, removed in the
API-projects drift review (MMCA.Common v1.300.0) because no consumer named them.

1. **`FixedPolicy` and `UserPolicy` are gone.** `AddCommonRateLimiting(RateLimitingSettings)`
   registers the global limiter and the `mcp` policy
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`) plus `auth-ip`; the `UserPolicyRateLimitPartition` selector went with them. The
   int overload is now `AddCommonRateLimiting(int globalPermitLimit = 300, int authIpPermitLimit = 30)`.
2. **Their settings are gone.** `RateLimitingSettings` no longer carries `PermitLimit`, `QueueLimit`
   or `PerUserPermitLimit`; it keeps `GlobalPermitLimit` 300
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs`),
   `AuthIpPermitLimit` 30, `McpPermitLimit` 60, `Algorithm`,
   `SegmentsPerWindow` 4, `Distributed` and `AnonymousHubPermitLimit` 60.
3. **`Distributed` now names the windows it actually reaches.** It moves the global limiter, the
   anonymous hub partition and the `mcp` policy onto `RedisFixedWindowRateLimiter`
   (`RateLimitingSettings.cs`; `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RedisFixedWindowRateLimiter.cs`);
   `auth-ip` stays in memory (`WebApplicationBuilderExtensions.RateLimiting.cs`).

Decision item 4 and the Trade-offs now describe that set. The `FixedPolicy`, `UserPolicy`,
`PermitLimit`, `QueueLimit` and `PerUserPermitLimit` statements and anchors in the earlier revisions
(2026-08-18 items 1 and 3 and its in-memory paragraphs, and the later anchor lists) are history and
are superseded by this revision.

## Revision (2026-11-23)

Re-verified against current source. The layering, every default, the authenticated-only global limiter, the
fail-open distributed windows, the in-memory `auth-ip`, the declared internal-only service ingress in both
templates, ADC's `Distributed=true` on its four services and Store's absence of any service-side
`RateLimiting__` key are unchanged. What moved is the breadth of the `auth-ip` surface, one
consumer-registered policy, the path by which hosts reach the framework registrations, and one ADC gateway
route.

1. **`auth-ip` covers twelve framework actions, not six.** The original six stand
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs`; `PasswordResetAuthControllerBase.cs`; `EmailConfirmationControllerBase.cs`; `RefreshAsync` still carries none). Six more carry the same attribute: the machine-client token
   (`Controllers/MachineClients/MachineTokenControllerBase.cs`), OAuth `discover`
   (`Controllers/OAuthControllerBase.cs`), passkey `signin/options` and `signin`
   (`Controllers/Passkeys/PasskeysControllerBase.cs`) and `sign-in-link` and
   `sign-in-link/redeem` (`Controllers/SignInLinks/SignInLinkControllerBase.cs`). Store
   names the policy on two guest-order actions of its own
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/GuestOrdersController.cs`). The OAuth `exchange` POST (`Controllers/OAuthControllerBase.cs`), the
   `complete` callback and the provider challenge actions are anonymous
   but carry no rate-limiting attribute. Decision item 3, the Rationale and the Trade-offs now list
   that surface.
2. **One consumer registers its own named policy.** Store's `quote-ip`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/QuoteRateLimiting.cs`, added, 120 per IP per minute) is applied at `Controllers/OrderQuotesController.cs` and
   `Controllers/BestSellersController.cs`. It is the shape Decision item 4 prescribes (a tighter
   or differently sized cap is a policy the host registers), so item 4 now records it.
3. **No ADC or Store service calls `AddCommonRateLimiting` directly.** The composed service host
   does it:
   `AddMmcaServiceHost`
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`) calls the
   configuration overload, and every ADC and Store service calls `AddMmcaServiceHost`
   (ADC Conference `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`, Engagement, Identity, Notification; Store Catalog
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`, Identity, Sales).
   Helpdesk's single web host, which is not a composed service host, still calls the int overload
   itself (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`). The binding the 2026-10-06
   and 2026-10-19 revisions record still holds; the per-`Program.cs` call sites they and the
   2026-10-21, 2026-10-26 and 2026-10-28 revisions cite for ADC and Store are history.
4. **No UI host calls `AddTrustedCallerHeader` directly.** `AddMmcaBlazorWebHost`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`) calls
   it (definition unchanged at `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs`),
   and ADC's and Store's UI hosts call `AddMmcaBlazorWebHost`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`). It is still two hosts in practice,
   through framework composition rather than a per-app call.
5. **ADC's gateway attaches `auth-tight` to a third route.** `identity-auth-token` (`/Auth/token`,
   the ADR-140 machine-client token, a credential submission like login and register) carries it
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`, the policy), beside
   `identity-auth-login` and `identity-auth-register`. The
   `identity-auth` catch-all still carries none, so `/Auth/refresh` keeps its exemption;
   passkey sign-in rides that catch-all and relies on the service-side `auth-ip`. The
   "two credential routes and nothing else" statements in the 2026-09-07, 2026-09-10 and 2026-10-21
   revisions describe ADC as it was then. Store's gateway keeps the two-route set.
6. **The AppHost's multi-replica switch is framework code.** The `ADC_REPLICAS` gate and the
   `RateLimiting__Distributed=true` environment value now live in
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/MmcaReplicas.cs`, called
   from `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`; the Trade-offs cite them.
7. The code references in this ADR were re-checked against the source. In the rate-limiting registration the
   anonymous hub window, the global window and `McpRateLimitPartition` pass `allowDistributed: true`, and
   `auth-ip` passes `allowDistributed: false`. The Conference output-cache policies are registered in the
   `ConfigureOutputCache` callback (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`), all
   through `AddPublicEndpointPolicy` except `SessionsCache`, a plain `AddPolicy` over a
   `PublicEndpointOutputCachePolicy` that also bypasses by permission; the name `ConferencePublicCache` the
   earlier revisions cite no longer exists (the module-wide `ConferenceCache` policy,
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Caching/ConferenceCacheTags.cs`, is a plain
   `AddPolicy`). In `MMCA.ADC/infra/main.bicep` `RateLimiting__Distributed` is set,
   `RateLimiting__AuthIpPermitLimit` is `'300'` inside `conferenceMode` (the rationale's claim that
   `Program.cs` calls the configuration overload predates the move into `AddMmcaServiceHost`; the key it names
   is still the right one), service ingress is internal (the `external: false` entry there is Notification's
   gRPC port mapping), the gateway and UI host are external, and the trusted-caller secret is injected. In
   `MMCA.Store/infra/main.bicep` service ingress is internal (apart from Sales' gRPC port mapping), the
   gateway and UI host are external, the trusted-caller secret is injected, and the only rate-limiting keys
   are `GatewayRateLimiting__*`. Store's gateway declares `RateLimiterPolicies` (`auth-tight`) in
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`, attached to `identity-auth-login` and
   `identity-auth-register`, with the `identity-auth` catch-all carrying none;
   `CredentialRoutes_CarryTheTightRateLimiterPolicy`
   (`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/MmcaGatewayTests.cs`) checks each route in a loop and
   asserts the exact set with `BeEquivalentTo`.

## Revision (2026-12-03)
MMCA.Common v1.331.0. The layering, every default, the authenticated-only global limiter and the
forwarded-header trust posture are unchanged. What is new is the partition key every per-IP limiter
uses, now Decision item 6: `ClientAddressKey.For` masks IPv6 to its /64 and unmaps IPv4-mapped
addresses (`MMCA.Common/Source/Build/RateLimiting/ClientAddressKey.cs`), one linked source file
shared by the API, Infrastructure, Aspire, UI.Web and Gateway packages. The registration cap applies
it inside `LoginProtectionService` (`LoginProtectionService.cs`), so sign-in history still records
the real address. The idempotency anonymous key keeps the raw address (ADR-017). The same folder holds
`RetryAfterRejection.cs`, the `OnRejected` wrapper every MMCA limiter installs so a 429 carries
`Retry-After` when the lease has a hint, linked the same way into the API, Aspire, UI.Web and Gateway
packages (`MMCA.Common/Source/Build/RateLimiting/RetryAfterRejection.cs`).

## Revision (2026-12-06)
Re-verified against current source. The layering, the authenticated-only global limiter, every pre-existing
default, the forwarded-header trust posture, the declared internal-only service ingress in both templates and
both gateways' `auth-tight` scoping are unchanged. What moved is where `auth-ip` counts, one new named policy,
and one more `auth-ip` action.

1. **`auth-ip` is a distributed window, and it does not fail open.** The `allowDistributed` switch
   the earlier revisions cite is gone: every partition goes through `CreateLimitedPartition`, which
   takes a `countLocallyOnRedisFault` flag instead
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`).
   `AuthIpRateLimitPartition` passes scope `"auth-ip"` and `true`, so with
   `Distributed` and a multiplexer one IP shares one Redis window across replicas, and a Redis fault
   counts per instance (`RedisFixedWindowRateLimiter.cs`) rather than granting
   the lease. The global, hub, `mcp` and `wellknown` windows pass `false` and still fail open. A `RedisOutageCircuit` now short-circuits requests after a fault. This reverses the 2026-08-18 and 2026-11-17 statements that `auth-ip` stays in
   memory, and the ADR-029 "keep it local" reasoning in Related is dropped. ADC's conference-day
   `RateLimiting__AuthIpPermitLimit` is `'1200'` for that reason (`MMCA.ADC/infra/main.bicep`, rationale). The Trade-offs now say so.
2. **A third named policy, `wellknown`.** `RateLimitPolicyWellKnown` (`AddPolicy`) meters the JWKS and OIDC discovery documents per client IP at `WellKnownPermitLimit`
   60 (`RateLimitingSettings.cs`), named by the endpoints themselves
   (`JwksEndpointExtensions.cs`, `OidcDiscoveryEndpointExtensions.cs`); both gateways carry a
   policy of the same name on their `/.well-known` routes. So `auth-ip` and `mcp` are no longer the
   only named policies (Revision 2026-11-17). Store's gateway pin now expects the `auth-tight` pair
   plus the `wellknown` route as the exact set of routes carrying a policy
   (`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/MmcaGatewayTests.cs`, `WellKnownRoutePolicy`); the `auth-tight` set is still two routes. Decision items 1 and 4
   and the Trade-offs record it.
3. **The OAuth `exchange` POST carries `auth-ip`.** `ExchangeAsync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`) is
   decorated, so the framework surface is thirteen actions. `complete` and the
   provider challenges still carry none. Decision item 3, the Rationale and the
   Trade-offs list it.
4. **Store's Sales service declares a `RateLimiting` section.** It sets `HubPathPrefixes` to
   `["/hubs", "/Payments"]`, so anonymous Stripe webhook traffic is metered per IP by the hub
   partition, and leaves `Distributed` off
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json`, rationale). The Revision
   (2026-10-19) statement that Store declares no such section is history.
5. **The registration cap stores a hashed key.** `LoginProtectionService` keys the registration
   counter on a hex SHA-256 of the client-address key
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs`),
   still normalized inside the service; Decision item 6 cites it, the new `wellknown` caller
   (`WebApplicationBuilderExtensions.RateLimiting.cs`) and the public `ClientAddressPartitionKey`
   wrapper (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/ClientAddressPartitionKey.cs`).
6. The code references in this ADR were re-checked against the source. The atomic `INCRBY` then `EXPIRE`
   script moved to the shared `RedisCounterScript.Increment`
   (`MMCA.Common/Source/Build/Redis/RedisCounterScript.cs`), and `KeyTtlSeconds` is 65. The middleware order
   is unchanged. `AddMmcaServiceHost`
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`) calls the
   configuration overload; its callers are ADC Conference, Engagement, Identity and Notification and Store
   Catalog, Identity and Sales. `AddMmcaBlazorWebHost` is called by the ADC and Store UI.Web hosts, and
   Helpdesk calls the int overload (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`). In
   `MMCA.ADC/infra/main.bicep` `RateLimiting__Distributed` is set, service ingress is internal (apart from
   Notification's gRPC port mapping), the gateway and UI host are external, and the trusted-caller secret is
   injected. In `MMCA.Store/infra/main.bicep` service ingress is internal (apart from Sales' gRPC port
   mapping), the gateway and UI host are external, the trusted-caller secret is injected, and no service-side
   `RateLimiting__` key is set.

## Revision (2026-12-08)
Re-verified against current source. The layering, the authenticated-only global limiter, every default, the
three framework named policies, Store's `quote-ip` window (one minute, 120 permits per client-address key,
`NoLimiter` for an unknown IP), the idempotency filter's raw `anon:{address}` subject, the middleware order
and ADC's Bicep values (internal service ingress, `Distributed=true` on all four services, conference-day
`AuthIpPermitLimit` `'1200'`) are unchanged. What moved is one recorded `quote-ip` detail.

1. **A refused quote's `Retry-After` is the time left in the window.** `quote-ip` builds its
   partition with `RateLimitPartitions.FixedWindowWithRemainingRetryAfter`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/QuoteRateLimiting.cs`, documented; `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitPartitions.cs`, behavior), so the header carries the remaining window rather than the full minute, the
   same hint the framework's own in-memory fixed windows give through `RemainingWindowFixedWindowRateLimiter`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`).
   Decision item 4 records both.
2. The code references in this ADR were re-checked against the source. `GuestOrdersController.cs` names
   `auth-ip`. The middleware order is unchanged. In `MMCA.ADC/infra/main.bicep` `RateLimiting__Distributed` is
   set, service ingress is internal (apart from Notification's gRPC port mapping), the gateway and UI host are
   external, the trusted-caller secret is injected, and the conference-day limit is `'1200'`.

## Revision (2026-12-18)
Re-verified against current source (MMCA.Common 1.346.0, which ADC, Store and Helpdesk all pin). The layers
themselves are unchanged: the per-user cap and its 300 default, the infrastructure bypass, the separate
anonymous hub window, `auth-ip` on thirteen framework actions, `mcp`, `wellknown`, the shared client-address
key, the forwarded-header trust posture, the declared internal-only service ingress and both gateways'
`auth-tight` scoping. What moved is the global limiter's treatment of anonymous callers, the `mcp` fault
posture, and one consumer policy this record had missed.

1. **The "anonymous traffic is exempt" decision is reversed as the framework default.** Since
   MMCA.Common v1.343.0 (STRIDE-D-001, `MMCA.Common/CHANGELOG.md`) an anonymous request outside the
   hub paths counts in one window per client address at `AnonymousPermitLimit`, default 300 a minute
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs`).
   It takes `NoLimiter` only when the limit is `null` or 0 or the address is unattributable
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs`).
   The reason for the reversal: the exemption left every anonymous route that no named policy covers
   unthrottled from a single source. The reason the exemption existed, that a shared address would make
   all visitors one client, is answered in one of two ways instead. A server-rendered UI host that
   calls the API directly presents the trusted-caller secret and is counted per visitor it forwards
   (item 2). A service behind the gateway sets the window to 0, because the edge already meters each
   visitor. The title, Context, Decision items 1 to 3 and 5, Rationale and Trade-offs now say so, and
   every "authenticated-only global limiter" statement in the earlier revisions is history.
2. **A trusted-caller secret exists on the service side.** `TrustedCallerSecret` (`null` by default)
   and `TrustedCallerHeaderName` (`X-Internal-Caller-Key`) are `RateLimiting` settings
   (`RateLimitingSettings.cs`), checked by `IsTrustedAnonymousCaller`
   (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs`) and used by
   `AnonymousClientAddress`. It is the service-side counterpart of the gateway's
   trusted-caller settings of the Revision (2026-09-07), and it takes the value the UI host holds as
   `GatewayRateLimiting:TrustedCallerSecret`.
3. **The consumers set the window differently, on purpose.** ADC's four services and Store's three
   declare 0 in their templates (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`, applied), and both AppHosts match,
   pinned by `BackgroundHopDeploymentTests` in each repo. That is Store's first service-side
   `RateLimiting__` template key; it still sets no `Distributed` value. Helpdesk declares 300
   (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json`) and calls the configuration
   overload `AddCommonRateLimiting(builder.Configuration)` rather than the int overload
   (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`). Its Blazor UI host calls
   `AddTrustedCallerHeader` itself (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs`), so
   three UI hosts send the header, ADC's and Store's through the framework host builder.
4. **`mcp` no longer fails open on a Redis fault.** Since v1.343.0 (`MMCA.Common/CHANGELOG.md`) it
   passes `countLocallyOnRedisFault: true`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`),
   as `auth-ip` does, and so does the per-tool MCP limit
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolRateLimiter.cs`), because an MCP call can
   drive a paid model. The global, anonymous, hub and `wellknown` windows fail open.
5. **ADC registers a named policy too.** `ticket-claim-ip` caps ticket claims at 10 per 60 minutes per
   public client address
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/RateLimiting/TicketClaimRateLimiting.cs`), so Store's `quote-ip` is not the only consumer-registered policy. Decision item 4 records
   both.
6. **The sign-in lockout is no longer keyed on the account alone.** It counts per account and client
   network with an account-wide ceiling above it, a design [ADR-029](029-authentication-brute-force-protection.md)
   owns. Decision item 2 and the Trade-offs carry the consequence for this record: only the
   account-wide ceiling is independent of the client address.
7. The code references in this ADR were re-checked against the source. The hub partition moved to
   `WebApplicationBuilderExtensions.AnonymousRateLimiting.cs`. In `MMCA.ADC/infra/main.bicep` service ingress
   is internal (apart from Notification's gRPC port mapping), the gateway and UI host are external,
   `RateLimiting__Distributed` is set, and the conference-day `RateLimiting__AuthIpPermitLimit` is `'1200'`.
   In `MMCA.Store/infra/main.bicep` service ingress is internal (apart from Sales' gRPC port mapping) and the
   gateway and UI host are external.

## Revision (2027-01-01)
Re-verified against current source. The layering, every default, the `auth-ip` surface and its key, and the
absence of `auth-ip` on `RefreshAsync` are unchanged. What changed is the reasoning in Decision item 3, which
said that Server-circuit sign-ins and refreshes reach the limiter under the UI host's own address.

1. **The `auth-ip` default of 30 rests on shared addresses in general.** `AuthUIService.LoginAsync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/AuthUIService.cs`) uses the
   `"APIClient"` client, to which `AddCommonServerTokenStorage`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs`) attaches
   `BrowserOriginHandler`, so the call carries the visitor's address in `X-Forwarded-For`. `auth-ip` keys
   on the address left after the forwarded-headers step, which is the visitor's only where that header
   survives the hops to the service. Users behind one NAT address share a bucket either way.
2. **`RefreshAsync` stays without `auth-ip` for the same reason.** `CookieSessionRefresher`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/CookieSessionRefresher.cs`) stamps the
   visitor's address on the server-side refresh call, but one address is often many people, who would share
   one bucket for automatic renewals. ADC's gateway leaves `/Auth/refresh` out of `auth-tight` on the same
   ground (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`). The "UI host's address" wording in
   the 2026-09-07 and 2026-09-10 revisions is history.

## Related
ADR-004 (the JWKS/discovery traffic the limiter exempts, and the authenticated principal it keys on),
ADR-008 (the gateway edge this protects), ADR-017 (request idempotency, the other inbound-edge
safeguard against client retries), ADR-029 (the sign-in lockout and registration throttle that sit
on the login and register endpoints the `auth-ip` cap also covers), ADR-026 (the
Redis the distributed limiter reuses, and the `IncrementAsync` storage-format lesson the `INCRBY`
Lua script here avoids by owning its own `rl:` keyspace, qualified per application), ADR-070 (the fail-fast configuration contract
`RateLimitingSettings` binds into, and the `Distributed` degradation that sits outside it), ADR-079
(the shared middleware pipeline that places `UseRateLimiter` after authentication and after forwarded
headers, which is what makes both partition keys resolvable), ADR-135 (the application namespace that
qualifies the distributed limiter's Redis partition key, one rule for every shared infrastructure
keyspace), ADR-138 (the MCP endpoint that is the one caller of the `mcp` policy).
