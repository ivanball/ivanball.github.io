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
     (`/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association`,
     `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Endpoints/AppAssociationEndpointExtensions.cs:18`,
     `:24`) carry no named policy (`:42-48`). ADC and Store map them on their Blazor UI hosts, where
     the UI host's per-IP edge limiter, which does not exempt `/.well-known`
     (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs:58`),
     is the only limiter that counts them.
   - **Caps each anonymous client address** at `AnonymousPermitLimit` requests per one-minute window
     (default 300; `null` or 0 turns the window off,
     `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:129-130`,
     applied at
     `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:67-82`).
     An anonymous request to a configured hub path prefix is counted first, in a window of its own per
     client IP at `AnonymousHubPermitLimit` (`:55-65`), which stays on when the general window is off.
     The limit is set per host, by what address the host sees:
     - **ADC and Store set it to 0 on every service**
       (`MMCA.ADC/infra/main.bicep:2800`, `:3083`, `:3242`, `:3420`; `MMCA.Store/infra/main.bicep:2196`,
       applied at `:2542`, `:2699`, `:2871`), because their ingress is internal-only and the gateway edge
       already meters anonymous traffic per visitor
       (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingSettings.cs:55-63`).
       Store's template adds that every request reaches its services from the gateway or a peer service,
       so a window here would count every visitor as one client
       (`MMCA.Store/infra/main.bicep:2190-2195`); ADC's records that its services do see the visitor's
       address, which its UI host forwards, and that a second window is not wanted
       (`MMCA.ADC/infra/main.bicep:2791-2799`).
       Both AppHosts set the same 0 through the framework's `WithoutAnonymousRateLimit`
       (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/OriginSigningExtensions.cs:93`;
       `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:245-248`,
       `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:269-271`), and a
       `BackgroundHopDeploymentTests` class in each repo pins template and AppHost
       (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/Deployment/BackgroundHopDeploymentTests.cs:122`,
       `:138`;
       `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/Deployment/BackgroundHopDeploymentTests.cs:105`,
       `:120`).
     - **Helpdesk runs it at 300**, because its API is reachable directly rather than only through a
       gateway (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json:13-23`).
   - **Counts a trusted UI host's anonymous calls per visitor.** A request that presents
     `RateLimiting:TrustedCallerSecret` in `TrustedCallerHeaderName` (default
     `X-Internal-Caller-Key`, `RateLimitingSettings.cs:143`, `:149`) as a single header value, compared
     in constant time (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:133-148`), is counted
     against the visitor address it forwards rather than against its own (`:103-121`). With no secret
     configured, the default, no caller is trusted. Helpdesk's AppHost gives its API and its Blazor
     UI host one generated value (`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.AppHost/Program.cs:111`,
     `:151`), and the UI host stamps it through `AddTrustedCallerHeader`
     (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs:121`).
   - **Caps each authenticated caller** to `globalPermitLimit` (default 300) requests per fixed
     one-minute window, partitioned by the subject (`sub`) claim, then identity name, then remote IP,
     rejecting overage with `429 Too Many Requests`.
2. **The anonymous window is a coarse cap; each specific anonymous threat has its own control.** Public
   reads are served from the output cache (`UseOutputCache`; ADC's Conference service defines one
   public-endpoint policy per public aggregate, among them `EventsCache` / `CategoriesCache` /
   `QuestionsCache` / `RoomsCache`, registered in the `ConfigureOutputCache` callback it hands to
   `AddMmcaServiceHost`,
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:142`, `:173-218`), and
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
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EmailConfirmationControllerBase.cs:88`,
   `:116`). Seven more anonymous credential actions carry it the same way:
   `MachineTokenControllerBase` on the machine-client token action
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/MachineClients/MachineTokenControllerBase.cs:48`),
   `OAuthControllerBase` on `discover` (`.../Controllers/OAuthControllerBase.cs:178`) and on the
   `exchange` POST that redeems a single-use code for an access and refresh token pair (`:316`),
   `PasskeysControllerBase` on `signin/options` and `signin`
   (`.../Controllers/Passkeys/PasskeysControllerBase.cs:240`, `:265`), and `SignInLinkControllerBase`
   on `sign-in-link` and `sign-in-link/redeem`
   (`.../Controllers/SignInLinks/SignInLinkControllerBase.cs:89`, `:117`). All thirteen carry
   `[EnableRateLimiting(WebApplicationBuilderExtensions.RateLimitPolicyAuthIp)]`,
   so any consumer that inherits one of those bases gets them without opting in. The list is not
   every anonymous OAuth action: the `complete` callback
   (`.../Controllers/OAuthControllerBase.cs:207`) and the provider challenge actions (`:117-157`)
   carry none, so only the anonymous window of item 1 counts them, where a host runs it. An app may also
   name the policy on its own anonymous actions: Store's guest-order controller does
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/GuestOrdersController.cs:57`,
   `:213`). Store's and ADC's
   Identity `EmailConfirmationController` derive from that base and add no attribute of their own
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/EmailConfirmationController.cs:33`,
   `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/EmailConfirmationController.cs:32`).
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
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:22-30`).
   Three details are deliberate:
   `RefreshAsync` does **not** carry `auth-ip` (renewal is automatic and periodic, and Blazor Server
   circuits issue it server-side from the UI host's IP), so as an anonymous action it counts only in the
   anonymous window of item 1; a request with no attributable IP gets `NoLimiter` rather than sharing
   one bucket with every other such request (`:331-332`), the choice the global limiter's anonymous
   window also makes
   (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:73-74`) and a deliberate difference from
   its other two partitions, which put an unattributable authenticated request in one shared
   `"authenticated"` bucket (`WebApplicationBuilderExtensions.RateLimiting.cs:142`) and an unattributable
   anonymous hub request in one shared `"anonymous-hub"` bucket
   (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:59`); and the default
   is 30 rather than a tighter 10 for the same shared-IP reason, since every Server-circuit user's login leaves from the UI host's address.
4. **The two other named policies belong to endpoints the framework maps.** `AddCommonRateLimiting`
   also registers `RateLimitPolicyMcp` (`"mcp"`,
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:39`,
   registered at `:459`), one window per user id, then name, then client IP (`:164-172`) at
   `McpPermitLimit` requests per minute (default 60,
   `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:42-43`). It
   is inert until an endpoint names it, and `MapCommonMcp` is the one caller that does
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs:136`, ADR-138). It also
   registers `RateLimitPolicyWellKnown` (`"wellknown"`, `:53`, registered at `:475-477`): one window
   per client IP (`WellKnownRateLimitPartition`, `:349-363`, `NoLimiter` for an unattributable IP)
   at `WellKnownPermitLimit` requests per minute (default 60, `RateLimitingSettings.cs:107-108`).
   The JWKS and OIDC discovery endpoints name it themselves
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Endpoints/JwksEndpointExtensions.cs:55`,
   `.../Endpoints/OidcDiscoveryEndpointExtensions.cs:79`), so it applies even though the global
   limiter bypasses `/.well-known` (`WebApplicationBuilderExtensions.RateLimiting.cs:76`). Both
   gateways declare an edge policy of the same name and attach it to their `/.well-known` routes
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:66`, attached at `:178` and `:184`;
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:45`, attached at `:143`). The
   framework registers no general-purpose tightening policy: an action that needs a tighter cap than
   the global default needs a policy its host registers. The two opt-in policies that once filled
   that role were removed because no consumer named them (see the Revision
   (2026-11-17)). Two consumer modules register their own. Store's Sales module has `quote-ip`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/QuoteRateLimiting.cs:30`), a fixed
   one-minute window per client IP at 120 permits (`:33`, `:36`) with `NoLimiter` for an unknown IP
   (`:47-48`), built by `RateLimitPartitions.FixedWindowWithRemainingRetryAfter` (`:49`) so a refused
   quote's `Retry-After` is the time left in the current window rather than the whole window
   (`:24-25`;
   `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitPartitions.cs:26`, the
   behavior documented at `:13-19`). That is the hint the framework's own policies already give: every
   in-memory fixed window `AddCommonRateLimiting` builds uses `RemainingWindowFixedWindowRateLimiter`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:294-300`),
   which rewrites the rejection's hint to the time remaining
   (`MMCA.Common/Source/Build/RateLimiting/RemainingWindowFixedWindowRateLimiter.cs:121-130`) and is
   linked into the gateway edge, UI.Web and Gateway route-policy limiters as well (`:15-19`); the
   helper exists so a host policy answers a rejection the same way (`RateLimitPartitions.cs:7-9`).
   `quote-ip` is added to the host's limiter options by `AddQuoteRateLimiting`
   (`QuoteRateLimiting.cs:59-60`) and named
   by the bag-quote action and the best-sellers action
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/OrderQuotesController.cs:36`,
   `.../Controllers/BestSellersController.cs:42`). It is separate from `auth-ip` so a busy checkout's
   repeated re-pricing cannot spend the bucket that guest-order placement also draws on
   (`QuoteRateLimiting.cs:14-17`). ADC's Engagement module has `ticket-claim-ip`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/RateLimiting/TicketClaimRateLimiting.cs:34`,
   added at `:49-56` from `.../MMCA.ADC.Engagement.API/DependencyInjection.cs:64`), named by the ticket
   claim action (`.../MMCA.ADC.Engagement.API/Controllers/TicketsController.cs:172`): 10 claims per 60
   minutes per public client address
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/Tickets/TicketSettings.cs:42`, `:31`),
   built by the same helper, with `NoLimiter` for a private, loopback or unknown address
   (`TicketClaimRateLimiting.cs:73-78`, `:91-103`).
5. **The client IP these partitions key on is whatever the edge forwards, and that is trusted from any
   proxy.** Every IP-keyed partition above reads `HttpContext.Connection.RemoteIpAddress`, with one
   exception: the anonymous window reads, for a proven trusted caller only, the right-most
   `X-Forwarded-For` entry left after the forwarded-headers step, and falls back to the connection
   address when there is none
   (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:94-99`, `:108-120`). `UseForwardedHeaders` has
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
   (`MMCA.Common/Source/Build/RateLimiting/ClientAddressKey.cs:42-65`, the text overload at `:73-77`, the reasoning at `:13-18`). It
   is one source file linked as an internal type into `MMCA.Common.API`, `MMCA.Common.Infrastructure`,
   `MMCA.Common.Aspire`, `MMCA.Common.UI.Web` and `MMCA.Common.Gateway`, because the Gateway package
   references no MMCA project (`ClientAddressKey.cs:25-28`,
   `MMCA.Common/Source/Hosting/MMCA.Common.Gateway/MMCA.Common.Gateway.csproj:23`). The callers are
   the `auth-ip` window
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:329`),
   the `wellknown` window (`:351`), the global limiter's IP fallback (`:141`), the anonymous-hub and
   anonymous partitions
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:59`,
   `:72`), the `mcp` fallback
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/McpCallerKey.cs:35`), the Blazor
   host's edge limiter
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs:135`),
   the gateway's per-IP and per-visitor windows
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs:249`,
   `:258`; `MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewaySettings.cs:285`), the IPv6
   networks of the sign-in lockout
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.Lockout.cs:340`), and the
   registration cap in `LoginProtectionService`, which normalizes inside the service rather than where
   the controller reads the address, so the session record behind sign-in history keeps the real
   address; the stored key is a hex SHA-256 of the client-address key
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs:147-150`).
   A public wrapper exposes the same key to consumer limiters
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/ClientAddressPartitionKey.cs:27`,
   `:36`).
   The idempotency filter's anonymous subject is deliberately not this key: it keeps users' cached
   replays apart and is not a limiter, so masking it to /64 would let neighbours share each other's
   replays (`ClientAddressKey.cs:21-22`; the raw `anon:{address}` subject at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyFilter.cs:548-549`,
   ADR-017).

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
  (`AppAssociationEndpointExtensions.cs:42-48`), so on the UI hosts that map them only the UI
  host's per-IP edge limiter counts them (`UiRateLimitingExtensions.cs:58`). An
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
  `KnownProxies` (the shared options only clear them,
  `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/CommonForwardedHeaders.cs:49`). The first
  is declared in infrastructure instead: both Bicep templates give every service container app
  internal-only ingress (`external: false`, `MMCA.ADC/infra/main.bicep:2701`, `:3013`, `:3181`,
  `:3346`; `MMCA.Store/infra/main.bicep:2376`, `:2608`, `:2745`) and expose only the gateway and the
  UI host (ADC `:3549`, `:3720`; Store `:2925`, `:3057`), so traffic from outside the environment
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
  in-memory fixed window with no Redis path,
  `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs:143-146`),
  and for every service window (global, anonymous, hub, `mcp`,
  `wellknown` and `auth-ip`) in any host that leaves `Distributed` unset or registers no Redis
  multiplexer (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:252-278`;
  the settings list at `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:60-65`).
  On the shared counter a Redis fault fails the global, anonymous, hub and `wellknown` windows open
  (`countLocallyOnRedisFault: false`, `WebApplicationBuilderExtensions.RateLimiting.cs:151`, `:362`;
  `WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:82`, `:64`), while `auth-ip` and `mcp` count
  per instance until Redis recovers (`true`, `WebApplicationBuilderExtensions.RateLimiting.cs:340`,
  `:172`): a login throttle, or a cap on calls that can drive a paid model, is worse open than local
  (`:234-239`;
  `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RedisFixedWindowRateLimiter.cs:227-247`,
  `AcquireLocally` at `:260`). After a fault the connection's `RedisOutageCircuit` gives every
  request that same answer without contacting Redis until it probes again (`:78`, `:147`,
  `:206-211`). ADC production sets `RateLimiting__Distributed=true` on all four services
  (`MMCA.ADC/infra/main.bicep:2790`, `:3081`, `:3240`, `:3418`). The AppHost does the same only in
  its opt-in multi-replica run: it reads `MmcaReplicas.FromEnvironment("ADC_REPLICAS")` and passes
  `distributedRateLimiting: true` for the four services and `false` for the gateway
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:452-457`), and the framework helper floors
  the count at 1, changes nothing at 1 or less, and sets `Distributed` only when that flag is true
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/MmcaReplicas.cs:43`, `:67-76`). So there
  every framework service window shares one Redis budget across replicas, `auth-ip` included, and only
  the in-memory `ticket-claim-ip` policy and the gateway and UI host edge limiters scale with replica
  count (`MMCA.ADC/infra/main.bicep:2782-2789`;
  the UI app scales to `conferenceScaledMaxReplicas`, `:3833-3834`); ADC raises its
  conference-day `RateLimiting__AuthIpPermitLimit` to `'1200'` so that one shared window keeps the
  capacity four per-replica windows of 300 had (`:2944`, rationale `:2933-2941`). Store sets no
  `Distributed` value, so every Store limiter stays per-instance.

## Revision (2026-08-18)
The layering above is unchanged: the global limiter is still authenticated-only, infrastructure and
anonymous traffic are still exempt, `auth-ip` still covers login and register by default, and
`FixedPolicy` / `UserPolicy` are still opt-in with nothing applying them. Three things below it
changed.

1. **The limits are now a validated settings section.** `RateLimitingSettings`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:21`) binds
   the `"RateLimiting"` section (`:24`) at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.cs:307`,
   falling back to a default instance when the section is absent, so an unconfigured host keeps
   exactly the behavior this record describes. Every figure the Decision quotes now has a named home
   and a `[Range]`: `GlobalPermitLimit` 300 (`:38-40`), `AuthIpPermitLimit` 30 (`:46-47`),
   `PerUserPermitLimit` 30 for `UserPolicy` (`:34-36`), and `PermitLimit` 100 plus `QueueLimit` 2 for
   `FixedPolicy` (`:26-32`).
2. **A sliding window is selectable.** `Algorithm` (`:53`) takes `RateLimitAlgorithm.FixedWindow`
   (the default) or `SlidingWindow`
   (`.../RateLimiting/RateLimitAlgorithm.cs:15,22`), with `SegmentsPerWindow` defaulting to 4
   (`:61-62`, `[Range(1, 60)]`, ignored under `FixedWindow`). The window itself stays one minute under
   both algorithms (`RateLimitAlgorithm.cs:5-6`), so this is a smoothing choice, not a new cap: a
   fixed window lets a caller spend a full minute's budget in the last second of one window and again
   in the first second of the next, and the segmented window removes that doubling at the cost of
   holding per-segment state.
3. **The global and `UserPolicy` partitions can be Redis-backed.** `Distributed` (`:72`, default
   `false`) swaps in `RedisFixedWindowRateLimiter`
   (`.../RateLimiting/RedisFixedWindowRateLimiter.cs:37`), which keys on
   `rl:{partitionKey}:{unixMinute}` (`:129-130`), performs a `StringIncrementAsync` (`:135`), and sets
   a 65-second TTL only on the increment that created the key (`:137-143`, the 5 seconds of slack
   being deliberate clock skew, `:139-141`), admitting the request when the returned count is within
   the permit limit (`:145`). Three partitions opt in: the global limiter
   (`WebApplicationBuilderExtensions.cs:79-104`, Redis scope `"global"` at `:99`), `UserPolicy`
   (`:114-128`, scope `"user"` at `:123`), and, since the 2026-09-07 revision below, the anonymous
   hub partition (`AnonymousPartition`, scope `"hub"` at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.cs:96`).

**`auth-ip` deliberately stays in-memory** (`allowDistributed: false`,
`WebApplicationBuilderExtensions.cs:234`, rationale at `:143-147`), as does `FixedPolicy`
(`:346-353`). The per-IP cap on the anonymous authentication endpoints is a coarse brute-force
backstop sitting in front of a control that is already global and stateful, the ADR-029 per-email
lockout; making it distributed would put a Redis round trip on the login path to tighten a limit whose
per-replica multiplication is already accounted for in its generous default of 30.

**The distributed limiter fails open.** Any Redis fault other than cancellation is caught and the
lease is granted (`:147-155`), with a warning emitted at most once per window through an
`Interlocked.Exchange` guard on a static field (`:149-151`, `:44`). That is the same posture the
global limiter already takes for a request with no attributable IP: a rate limiter is a backstop, and
a broken backstop must not become an outage. Two consequences are worth naming. The increment and the
comparison are not transactional (`:26-29`), so genuinely concurrent requests can overshoot the limit
slightly, which is accepted for a coarse cap. And setting `Distributed = true` in a host with no
`IConnectionMultiplexer` registered **silently degrades to the in-memory limiter** rather than failing
startup (`:150-167`, documented at `RateLimitingSettings.cs:64-71`), so this setting sits outside the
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
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.cs:75`,
   applied at `:171`) decides on gRPC **endpoint metadata**, which routing produces from the server's
   own `MapGrpcService` registrations, so stamping `Content-Type: application/grpc` on an ordinary
   request no longer switches off the per-user cap. The HTTPS-redirect skip that shared the old test
   keys on the negotiated protocol instead (`MiddlewarePipelineBuilder.IsCleartextHttp2`,
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs:362`,
   branched at `:98`).
2. **Anonymous hub traffic is metered rather than exempt** (SEC-ADC-25). `IsAnonymousHubRequest`
   (`WebApplicationBuilderExtensions.cs:111`) matches the request path against
   `RateLimitingSettings.HubPathPrefixes` (default `["/hubs"]`,
   `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:91`) and
   partitions those requests per client IP at `AnonymousHubPermitLimit` (default 60 per minute,
   `:99`, applied at `WebApplicationBuilderExtensions.cs:92-97`). This is the one hole the
   "exempt anonymous traffic" rule left that no edge control reliably covers: a hub path is a
   long-lived upgrade an edge limiter is usually configured to pass through, and the traffic is
   anonymous until the connection is established.
3. **A trusted internal caller can be exempted at the gateway.**
   `GatewayRateLimitingSettings.TrustedCallerSecret` (`:151`) and `TrustedCallerHeaderName`
   (default `X-Internal-Caller-Key`, `:123`)
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingSettings.cs`)
   generalize the synthetic-traffic bypass that already sat beside them (`:91`, `:115`). It is off
   unless the secret is configured, the header is single-valued, and the comparison is constant time
   (`CryptographicOperations.FixedTimeEquals`,
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs:162`,
   wired at `:138-139`). It exists for the shared-origin problem this record already names: a
   server-rendered UI host's own back-end calls, token refresh above all, otherwise collapse into one
   client-IP partition and throttle every visitor together.
4. **ADC scopes its tighter gateway policy to the credential-submission routes.** The gateway's
   `auth-tight` policy (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:63`) is attached to
   `identity-auth-login` (`:88-94`, the policy at `:93`) and `identity-auth-register` (`:95-101`, the
   policy at `:100`) and to nothing else, so `/Auth/refresh` keeps the exemption this record requires
   for Blazor Server circuits, whose refreshes all leave from the UI host's address.

## Revision (2026-09-10)

**Both gateways now scope `auth-tight` the same way, and the trusted-caller exemption's client half
ships in the framework.** Two items, both landed.

1. **Store's gateway splits the credential routes out of the `/Auth` catch-all.** Its `auth-tight`
   policy (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:37`, the block at `:36-43`)
   is attached to `identity-auth-login` (`:78-84`, the policy at `:83`) and `identity-auth-register`
   (`:85-91`, the policy at `:90`), and the remaining `identity-auth` route matching
   `/Auth/{**catch-all}` (`:94-98`) carries no `RateLimiterPolicy` at all, so refresh, logout,
   forgot-and-reset and the OAuth callbacks sit on the edge global limiter alone. That is the same
   three-route shape ADC has, and it is what item 4 above requires of any Blazor Server host: a
   circuit's refreshes all leave from the UI host's single address, so a per-IP cap on `/Auth`
   throttles every visitor together. The pin moved with it: `CredentialRoutes_CarryTheTightRateLimiterPolicy`
   (`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/MmcaGatewayTests.cs:150`) asserts both
   directions, that every credential route carries the policy (`:161-165`) and that the set of routes
   carrying any policy is exactly that pair (`:169-173`), so re-attaching it to the catch-all fails
   the build.
2. **The trusted-caller client half is framework code, not per-app code.** The header a UI host sends
   so its own back-end calls take the exempt partition is registered by
   `AddTrustedCallerHeader`, shipped in `MMCA.Common.UI.Web` 1.191.0
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:87`, in the
   `extension(IServiceCollection services)` block at `:20`). Both UI hosts call it and nothing else
   does (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:117`,
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:141`). The client reads the same
   `GatewayRateLimiting` section the gateway side already binds
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingSettings.cs:47`), which
   is now the one section name in both repos: Store's UI host declares
   `GatewayRateLimiting:TrustedCallerHeaderName` at
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/appsettings.json:32-34` and ADC's gateway declares
   the section at `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:21-33` (the header name at
   `:32`), with the secret injected as `GatewayRateLimiting__TrustedCallerSecret` by each template
   (`MMCA.Store/infra/main.bicep:1889` and `:2006`, `MMCA.ADC/infra/main.bicep:2223` and `:2363`).
   One name on both sides of the boundary is the point: a client sending under one key while the
   gateway reads another fails open silently, as a plain throttled caller.

## Revision (2026-10-01)
No decision or rationale changed. Two current-state statements in the Decision were corrected. The
ADC Conference output-cache list now reads as a sample of a larger per-aggregate set
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:266-295`) rather than as the
complete set. The `auth-ip` no-IP rule (`NoLimiter`,
`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:284-285`)
no longer claims to mirror the global limiter, because the global limiter does not fail open for
unattributable traffic: an authenticated request with no subject, name or IP shares the
`"authenticated"` bucket (`:149-152`) and an anonymous hub request with no IP shares the
`"anonymous-hub"` bucket (`:62`); only anonymous non-hub traffic gets `NoLimiter` (`:68`), and that
is the anonymous exemption, not a no-IP rule. The rate-limiting registration now lives in the
partial `WebApplicationBuilderExtensions.RateLimiting.cs`, so the `WebApplicationBuilderExtensions.cs`
anchors in the Revisions above are historical and are not rewritten.

## Revision (2026-10-06)

**Every ADC service binds the `RateLimiting` section.** ADC's Identity and Notification services now
call the configuration overload, `AddCommonRateLimiting(builder.Configuration)`
(`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:165`,
`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs:144`), so their declared limits bind
through `RateLimitingSettings` instead of being ignored by the int overload. The Bicep key moved to the
bound property name, `RateLimiting__AuthIpPermitLimit` (`MMCA.ADC/infra/main.bicep:1836`, rationale at
`:1831`). The gateway `auth-tight` anchors in item 4 and in Revision (2026-09-10) point at the current
lines.

- **The email-confirmation `auth-ip` decoration belongs to the framework, not the apps.** Decision
  item 3 said each app's `EmailConfirmationController` applied the policy to the two actions the
  framework bases did not own. `EmailConfirmationControllerBase` now carries the attribute on both
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EmailConfirmationControllerBase.cs:81`,
  `:109`) and the Store and ADC controllers are subclasses with no attribute of their own, so the
  Decision now counts six framework-decorated actions.
- **Current locations of facts recorded in the older Revisions** (those sections keep their original
  anchors). In `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`:
  `IsRateLimitBypassed` `:46`, `AnonymousPartition` `:62` (the `"anonymous-hub"` key `:66`, the
  anonymous `NoLimiter` `:72`), `IsAnonymousHubRequest` `:82`, the `__infra` `NoLimiter` `:145`, the
  global partition key chain ending in `"authenticated"` `:153-156`, `AuthIpRateLimitPartition` `:305`
  (`__unknown-ip` `NoLimiter` `:310`, `allowDistributed: false` `:318`), and `FixedPolicy`
  `allowDistributed: false` `:414`. In `RedisFixedWindowRateLimiter.cs`: `StringIncrementAsync`
  `:137`, the 65-second `KeyExpireAsync` `:144`, the fail-open `catch` `:149` and its
  `Interlocked.Exchange` warn-once guard `:151`. `MiddlewarePipelineBuilder.IsCleartextHttp2` is
  defined at `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs:350`
  and used at `:86`. `GatewayRateLimitingSettings.cs`: `SectionName` `:51`, `TrustedCallerHeaderName`
  `:126`, `TrustedCallerSecret` `:154`; `GatewayRateLimitingExtensions.cs`: `FixedTimeEquals` `:172`,
  wired at `:148-149`. `AddTrustedCallerHeader` is at
  `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:121`, called from
  `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:136` and
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:129`; Store's UI section is at
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/appsettings.json:35-36`. The trusted-caller secret is
  injected at `MMCA.Store/infra/main.bicep:1959` and `:2084` and `MMCA.ADC/infra/main.bicep:2444` and
  `:2602`.
- Anchors in the live sections (the Conference output-cache range and the unattributable-bucket
  anchors in Decision item 3) were re-verified against current source.

## Revision (2026-10-07)

Re-verified against current source. The layering, every default, the `auth-ip` surface, the
fail-open posture and both gateways' `auth-tight` scoping are unchanged. One storage detail of the
distributed limiter moved, and the anchors that drifted since the 2026-10-06 audit are re-pointed.

1. **The Redis partition key is namespaced per application** (SEC-Common-53, shipped in MMCA.Common
   v1.232.0). The framework builds
   each `RedisFixedWindowRateLimiter` with the partition key `{namespace}:{scope}:{partition}`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:254`,
   rationale at `:247-249`), where the namespace is `Cache:KeyPrefix` with its trailing colon
   trimmed, or `ApplicationNamespace.Resolve` when no prefix is set (`:199-205`). That matches how
   the distributed cache resolves its own prefix: a configured `Cache:KeyPrefix` as is, else the
   application namespace plus `:`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs:73-88`). The limiter still prefixes `rl:` and appends the
   Unix minute (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RedisFixedWindowRateLimiter.cs:132`,
   documented at `:24-26`), so the stored key is `rl:{namespace}:{scope}:{partition}:{unixMinute}`.
   By default, two MMCA applications pointed at one Redis therefore do not share a counter. Two
   hosts that set the same `Cache:KeyPrefix` or `Application:Namespace` share a namespace on
   purpose (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs:37-40`,
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/ApplicationNamespace.cs:22-25`),
   and a host with no application name falls back to `app` (`ApplicationNamespace.cs:34`, `:67`).
   The `rl:` keyspace
   the Related section names still holds.
2. **The Conference output-cache range drifted after the 2026-10-06 audit.** The range was correct
   when that audit re-verified it; MMCA.ADC #255 later moved it by two lines through comment edits
   higher in the file. The `AddPublicEndpointPolicy` calls now run from `ConferencePublicCache`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:269`) to `BookmarkCountsCache`
   (`:300`), and the four sampled names are all present (`EventsCache` `:270`, `RoomsCache` `:278`,
   `CategoriesCache` `:279`, `QuestionsCache` `:280`); Decision item 2 now cites `:269-300`. The
   unattributable-bucket anchors in Decision item 3 were and remain correct (`"anonymous-hub"` `:66`,
   `"authenticated"` `:156`, `__unknown-ip` `NoLimiter` `:310` in `WebApplicationBuilderExtensions.RateLimiting.cs`).
3. Anchors re-verified against current source: `AddTrustedCallerHeader` is called from
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:137` (Store `:129` and the definition at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:121` unchanged).
   `CredentialRoutes_CarryTheTightRateLimiterPolicy` is declared at
   `MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/MmcaGatewayTests.cs:144`, with the per-route
   assertion loop at `:155-161` and the exact-set `BeEquivalentTo` assertion at `:163-168`, still
   pinning both directions. `RateLimiting__AuthIpPermitLimit` is at `MMCA.ADC/infra/main.bicep:1868`
   (value `'300'` inside the `conferenceMode` block, rationale at `:1863-1865`), and the ADC
   `GatewayRateLimiting__TrustedCallerSecret` injections are at `:2491` and `:2650` (Store
   `MMCA.Store/infra/main.bicep:1959` and `:2084` unchanged).

## Revision (2026-10-19)

**Store's services bind the `RateLimiting` section as well.** Catalog, Sales and Identity now call
`AddCommonRateLimiting(builder.Configuration)`
(`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:141`,
`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:149`,
`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:136`) in place of the
parameterless int overload, matching ADC's four services (Conference `:221`, Engagement `:151`,
Identity `:165`, Notification `:144`). Store declares no `RateLimiting` section in its service
configuration today, so the bound settings fall back to their defaults and its limits are
unchanged; what changes is that per-environment tuning and the distributed Redis limiter
(Revision 2026-08-18) are reachable in Store by configuration alone.

## Revision (2026-10-21)

Re-verified against current source. The layering, every default, the `auth-ip` surface, the
fail-open posture, the 65-second TTL and both gateways' `auth-tight` scoping are unchanged. One
storage detail of the distributed limiter moved, one trade-off gained its infrastructure context,
and the anchors that drifted since the 2026-10-19 revision are re-pointed.

1. **Increment and expiry are one atomic Lua script.** `RedisFixedWindowRateLimiter` no longer issues
   a `StringIncrementAsync` followed by a separate `KeyExpireAsync` (the shape Revision 2026-08-18
   records). `IncrementScript`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RedisFixedWindowRateLimiter.cs:50-53`)
   runs `INCRBY` and then `EXPIRE` only when the returned count is no greater than the permits
   requested, which is the increment that created the key, with `KeyTtlSeconds` 65 (`:60`); it is
   sent through `ScriptEvaluateAsync` (`:166`), and the type documents why: no failure between the two
   commands can leave a key with no expiry (`:29-30`). The increment and the permit comparison
   (`:172`) are still not transactional, so the slight concurrent overshoot accepted in Revision
   2026-08-18 stands (`:31-33`). The fail-open `catch` (`:174`) and its warn-once
   `Interlocked.Exchange` guard (`:176`, on the static field at `:67`) are unchanged. The Related
   section now names the `INCRBY` script rather than a raw `INCR`.
2. **The forwarded-header trade-off records the declared ingress.** Its closing statement said
   neither containment option was enforced. That holds for code (nothing in Common, ADC or Store sets
   `ForwardLimit` or populates `KnownProxies`,
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/CommonForwardedHeaders.cs:49`, and the
   gateway copy only clears too,
   `MMCA.Common/Source/Hosting/MMCA.Common.Gateway/ForwardedHeadersExtensions.cs:62`), but both Bicep
   templates declare every service's ingress internal-only and expose only the gateway and UI host,
   so the trade-off now says so and names the residual in-environment path.
3. Anchors re-verified against current source: the Conference output-cache policies run from
   `ConferencePublicCache` (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:270`)
   to `BookmarkCountsCache` (`:301`), with `EventsCache` `:271`, `RoomsCache` `:279`,
   `CategoriesCache` `:280` and `QuestionsCache` `:281`, and Decision item 2 now cites `:270-301`.
   ADC Identity calls `AddCommonRateLimiting(builder.Configuration)` at
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:166` (Conference `:221`,
   Engagement `:151`, Notification `:144`, and Store's three services unchanged). The Redis key is
   built at `RedisFixedWindowRateLimiter.cs:161` (documented at `:24-28`). ADC's gateway attaches
   `auth-tight` (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:63`) to
   `identity-auth-login` (`:90-96`, the policy at `:95`) and `identity-auth-register` (`:97-103`, the
   policy at `:102`), and the `identity-auth` catch-all (`:106`) carries none, so the Revision
   (2026-09-07) item 4 anchors are historical. `RateLimiting__AuthIpPermitLimit` is at
   `MMCA.ADC/infra/main.bicep:2024` (value `'300'` inside the `conferenceMode` block, rationale at
   `:2016-2021`); the ADC `GatewayRateLimiting__TrustedCallerSecret` injections are at `:2647` and
   `:2806`, and Store's at `MMCA.Store/infra/main.bicep:2053` and `:2178`.

## Revision (2026-10-26)

Re-verified against current source. The layering, every default, the `auth-ip` surface, the
fail-open posture, the atomic `INCRBY` script and its 65-second TTL, the application-namespaced Redis
key, the declared internal-only service ingress and both gateways' `auth-tight` scoping are
unchanged. No behavior moved; the anchors that drifted since the 2026-10-21 revision are re-pointed,
and the Related section gains the record that owns the application namespace.

1. **Related names ADR-135.** The Redis partition key's namespace (Revision 2026-10-07) is the
   application namespace that ADR-135 records as the one isolation rule for shared infrastructure
   keyspaces, so the Related section now points there for that decision rather than leaving it
   implied by this record and ADR-026.
2. **The unattributable-bucket anchors in Decision item 3 moved.** Revision 2026-10-07 recorded them
   as unchanged; they have since moved with the file. In
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`
   the `"anonymous-hub"` fallback key is at `:87`, the `"authenticated"` fallback at `:177`, and the
   `auth-ip` `__unknown-ip` `NoLimiter` branch at `:330-331` (inside the settings overload of
   `AuthIpRateLimitPartition`, `:326`); Decision item 3 now cites those lines.
3. Anchors re-verified against current source. In `WebApplicationBuilderExtensions.RateLimiting.cs`:
   `IsRateLimitBypassed` `:67`, `AnonymousPartition` `:83` (the anonymous `NoLimiter` `:93`),
   `IsAnonymousHubRequest` `:103`, the `__infra` `NoLimiter` `:166`, `auth-ip`
   `allowDistributed: false` `:339`, and `FixedPolicy` `allowDistributed: false` `:439`. The Redis
   partition key `{namespace}:{scope}:{partition}` is built at `:275` (rationale `:268-270`), the
   namespace is resolved by `RateLimitKeyNamespace` (`:220-226`, trailing colon trimmed at `:225`),
   and with no multiplexer registered the factory falls through to the in-memory limiters (`:263`,
   `:280-283`). In
   `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RedisFixedWindowRateLimiter.cs`:
   `IncrementScript` `:50-53`, `KeyTtlSeconds` `:60`, the static `_lastLoggedFailureWindow` `:67`, the
   `rl:` key built at `:164`, `ScriptEvaluateAsync` `:169`, the permit comparison `:175`, the
   fail-open `catch` `:179` and its `Interlocked.Exchange` guard `:181`.
   `MiddlewarePipelineBuilder.IsCleartextHttp2` is defined at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs:349`
   and used at `:85`. `GatewayRateLimitingSettings.cs` keeps `SectionName` `:51`,
   `TrustedCallerHeaderName` `:126` and `TrustedCallerSecret` `:154`; in
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs` the
   `FixedTimeEquals` comparison is at `:195` inside the shared `PresentsSecret` helper (`:179`), which
   `IsTrustedInternalCaller` (`:164`) calls with the trusted-caller settings (`:171-172`), applied at
   `:208` (the last term of the `IsExemptFromLimiters` OR chain, `:205-208`) and `:225`. `AddTrustedCallerHeader`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:121`) is called from
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:143` and
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:135` and from no other host (outside those two, only MMCA.Common's own tests call it). Every service
   calls `AddCommonRateLimiting(builder.Configuration)`: ADC Conference
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:227`, Engagement `:157`, Identity
   `:172`, Notification `:150`; Store Catalog
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:147`, Sales `:155`, Identity
   `:142`. The Conference output-cache policies run from `ConferencePublicCache`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:276`) to `BookmarkCountsCache`
   (`:307`), with `EventsCache` `:277`, `RoomsCache` `:285`, `CategoriesCache` `:286` and
   `QuestionsCache` `:287`, and Decision item 2 now cites `:276-307`. In `MMCA.ADC/infra/main.bicep`
   `RateLimiting__Distributed` is set at `:1952`, `:2193`, `:2330` and `:2484` (rationale
   `:1946-1951`; the AppHost at `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:477`, only
   when `ADC_REPLICAS` is greater than 1, `:459-464`),
   `RateLimiting__AuthIpPermitLimit` `'300'` at `:2060` (rationale `:2052-2057`), service ingress is
   internal at `:1876`, `:2129`, `:2282` and `:2417` and the gateway and UI host are external at
   `:2607` and `:2770`, and the trusted-caller secret is injected at `:2683` and `:2842`. In
   `MMCA.Store/infra/main.bicep` service ingress is internal at `:1529`, `:1711` and `:1835`, the
   gateway and UI host are external at `:1987` and `:2116`, the trusted-caller secret is injected at
   `:2059` and `:2184`, and no service-side `RateLimiting__` key is set. The Trade-offs anchors now
   cite these lines.

## Revision (2026-10-28)

Re-verified against current source. The layering, every default, the `auth-ip` surface, the
declared internal-only service ingress (only the gateway and the UI host are external in both
templates), ADC's `Distributed=true` on all four services, Store's absence of any service-side
`RateLimiting__` key, and the two-host scope of `AddTrustedCallerHeader` are unchanged. No behavior
moved; only anchors drifted since the 2026-10-26 revision, and the Trade-offs section now cites the
lines below.

1. Anchors re-verified against current source. In `MMCA.ADC/infra/main.bicep` service ingress is
   internal at `:1873`, `:2126`, `:2279` and `:2414` (the `external: false` at `:2425` is
   Notification's internal gRPC port mapping), the gateway and UI host are external at `:2604` and
   `:2767`, `RateLimiting__Distributed` is set at `:1949`, `:2190`, `:2327` and `:2481` (rationale
   `:1943-1948`), `RateLimiting__AuthIpPermitLimit` `'300'` at `:2057` (rationale `:2049-2054`), and
   the trusted-caller secret is injected at `:2680` and `:2839`. In `MMCA.Store/infra/main.bicep`
   service ingress is internal at `:1530`, `:1712` and `:1836` (the `external: false` at `:1849` is
   Sales' internal gRPC port mapping), the gateway and UI host are external at `:1988` and `:2117`,
   and the trusted-caller secret is injected at `:2060` and `:2185`; the only rate-limiting keys are
   `GatewayRateLimiting__*`. `AddTrustedCallerHeader`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:121`) is called from
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:144` and
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:136`. ADC Identity calls
   `AddCommonRateLimiting(builder.Configuration)` at
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:173`. Store's UI
   `GatewayRateLimiting` section is at `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/appsettings.json:47`,
   with `TrustedCallerHeaderName` at `:48`.

## Revision (2026-11-17)

The layering is unchanged: the global limiter is still authenticated-only, infrastructure and
anonymous traffic outside the hub paths are still exempt, and `auth-ip` still covers the anonymous
credential endpoints by default. What changed is the set of named policies, removed in the
API-projects drift review (MMCA.Common v1.300.0) because no consumer named them.

1. **`FixedPolicy` and `UserPolicy` are gone.** `AddCommonRateLimiting(RateLimitingSettings)`
   registers the global limiter and the `mcp` policy
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:434`,
   `:439`) plus `auth-ip` (`:449`); the `UserPolicyRateLimitPartition` selector went with them. The
   int overload is now `AddCommonRateLimiting(int globalPermitLimit = 300, int authIpPermitLimit = 30)`
   (`:385`).
2. **Their settings are gone.** `RateLimitingSettings` no longer carries `PermitLimit`, `QueueLimit`
   or `PerUserPermitLimit`; it keeps `GlobalPermitLimit` 300
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:28`),
   `AuthIpPermitLimit` 30 (`:35`), `McpPermitLimit` 60 (`:43`), `Algorithm` (`:49`),
   `SegmentsPerWindow` 4 (`:58`), `Distributed` (`:68`) and `AnonymousHubPermitLimit` 60 (`:95`).
3. **`Distributed` now names the windows it actually reaches.** It moves the global limiter, the
   anonymous hub partition and the `mcp` policy onto `RedisFixedWindowRateLimiter`
   (`RateLimitingSettings.cs:60-68`;
   `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RedisFixedWindowRateLimiter.cs:9-14`);
   `auth-ip` stays in memory (`WebApplicationBuilderExtensions.RateLimiting.cs:353`).

Decision item 4 and the Trade-offs now describe that set. The `FixedPolicy`, `UserPolicy`,
`PermitLimit`, `QueueLimit` and `PerUserPermitLimit` statements and anchors in the earlier revisions
(2026-08-18 items 1 and 3 and its in-memory paragraphs, and the later anchor lists) are history and
are superseded by this revision.

## Revision (2026-11-23)

Re-verified against current source. The layering, every default, the authenticated-only global
limiter, the fail-open distributed windows, the in-memory `auth-ip`, the declared internal-only
service ingress in both templates, ADC's `Distributed=true` on its four services and Store's absence
of any service-side `RateLimiting__` key are unchanged. What moved is the breadth of the `auth-ip`
surface, one consumer-registered policy, the path by which hosts reach the framework registrations,
one ADC gateway route, and the anchors.

1. **`auth-ip` covers twelve framework actions, not six.** The original six stand
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs:78`, `:103`;
   `PasswordResetAuthControllerBase.cs:78`, `:102`; `EmailConfirmationControllerBase.cs:81`, `:109`;
   `RefreshAsync` still carries none). Six more carry the same attribute: the machine-client token
   (`Controllers/MachineClients/MachineTokenControllerBase.cs:48`), OAuth `discover`
   (`Controllers/OAuthControllerBase.cs:176`), passkey `signin/options` and `signin`
   (`Controllers/Passkeys/PasskeysControllerBase.cs:232`, `:257`) and `sign-in-link` and
   `sign-in-link/redeem` (`Controllers/SignInLinks/SignInLinkControllerBase.cs:83`, `:111`). Store
   names the policy on two guest-order actions of its own
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/GuestOrdersController.cs:58`,
   `:208`). The OAuth `exchange` POST (`Controllers/OAuthControllerBase.cs:289-293`), the
   `complete` callback (`:204-205`) and the provider challenge actions (`:115-155`) are anonymous
   but carry no rate-limiting attribute. Decision item 3, the Rationale and the Trade-offs now list
   that surface.
2. **One consumer registers its own named policy.** Store's `quote-ip`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/QuoteRateLimiting.cs:26`, added at `:56`,
   120 per IP per minute at `:29`) is applied at `Controllers/OrderQuotesController.cs:36` and
   `Controllers/BestSellersController.cs:35`. It is the shape Decision item 4 prescribes (a tighter
   or differently sized cap is a policy the host registers), so item 4 now records it.
3. **No ADC or Store service calls `AddCommonRateLimiting` directly.** The composed service host
   does it:
   `AddMmcaServiceHost`
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:63`) calls the
   configuration overload at `:108`, and every ADC and Store service calls `AddMmcaServiceHost`
   (ADC Conference `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:82`, Engagement
   `:58`, Identity `:82`, Notification `:58`; Store Catalog
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:32`, Identity `:37`, Sales `:51`).
   Helpdesk's single web host, which is not a composed service host, still calls the int overload
   itself (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:37`). The binding the 2026-10-06
   and 2026-10-19 revisions record still holds; the per-`Program.cs` call sites they and the
   2026-10-21, 2026-10-26 and 2026-10-28 revisions cite for ADC and Store are history.
4. **No UI host calls `AddTrustedCallerHeader` directly.** `AddMmcaBlazorWebHost`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:75`) calls
   it at `:126` (definition unchanged at `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:121`),
   and ADC's and Store's UI hosts call `AddMmcaBlazorWebHost`
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:26`,
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:30`). It is still two hosts in practice,
   through framework composition rather than a per-app call.
5. **ADC's gateway attaches `auth-tight` to a third route.** `identity-auth-token` (`/Auth/token`,
   the ADR-140 machine-client token, a credential submission like login and register) carries it
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:106-112`, the policy at `:111`), beside
   `identity-auth-login` (`:90-96`, `:95`) and `identity-auth-register` (`:97-103`, `:102`). The
   `identity-auth` catch-all (`:115-119`) still carries none, so `/Auth/refresh` keeps its exemption;
   passkey sign-in rides that catch-all and relies on the service-side `auth-ip` (`:147-149`). The
   "two credential routes and nothing else" statements in the 2026-09-07, 2026-09-10 and 2026-10-21
   revisions describe ADC as it was then. Store's gateway keeps the two-route set.
6. **The AppHost's multi-replica switch is framework code.** The `ADC_REPLICAS` gate and the
   `RateLimiting__Distributed=true` environment value now live in
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/MmcaReplicas.cs` (`:43`, `:67-76`), called
   from `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:446-451`; the Trade-offs cite them.
7. Anchors re-verified against current source. In
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`:
   `RateLimitPolicyMcp` `:57`, `IsRateLimitBypassed` `:76`, the `"anonymous-hub"` key `:96` and its
   `allowDistributed: true` `:101`, `IsAnonymousHubRequest` `:112`, `"authenticated"` `:187`, the
   global `allowDistributed: true` `:196`, `McpRateLimitPartition` `:209-225` (`allowDistributed: true`
   `:224`), `RateLimitKeyNamespace` `:233`, the Redis key `{namespace}:{scope}:{partition}` `:288`,
   the `auth-ip` `__unknown-ip` `NoLimiter` `:345-346` and `allowDistributed: false` `:354`, the int
   overload `:388`, `GlobalLimiter` `:437`, the `mcp` `AddPolicy` `:442` and the `auth-ip` `AddPolicy`
   `:452-453`. `RequireRateLimiting(RateLimitPolicyMcp)` is at
   `MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs:136`, and `McpPermitLimit`
   at `RateLimitingSettings.cs:42-43`. `MiddlewarePipelineBuilder.IsCleartextHttp2` is defined at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs:358`
   and used at `:85`, with `UseForwardedHeaders` `:68`, `UseAuthentication` `:104` and
   `UseRateLimiter` `:120`. In
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs`:
   `IsTrustedInternalCaller` `:181`, `PresentsSecret` `:196`, `FixedTimeEquals` `:212`,
   `IsExemptFromLimiters` `:222`, called at `:270` and `:350`. The Conference output-cache policies are
   registered in the `ConfigureOutputCache` callback (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:136`),
   with the public-endpoint policies running from `EventsCache` (`:175`) to `BookmarkCountsCache`
   (`:216`), all through `AddPublicEndpointPolicy` except `SessionsCache`, a plain `AddPolicy` over a
   `PublicEndpointOutputCachePolicy` that also bypasses by permission (`:186-192`), `RoomsCache` `:194`, `CategoriesCache` `:195` and `QuestionsCache` `:196`; the name
   `ConferencePublicCache` the earlier revisions cite no longer exists (the module-wide
   `ConferenceCache` policy, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Caching/ConferenceCacheTags.cs:51`,
   is a plain `AddPolicy`). Decision item 2 now cites `:136`, `:175-216`. In `MMCA.ADC/infra/main.bicep`
   `RateLimiting__Distributed` is set at `:2226`, `:2482`, `:2622` and `:2788` (rationale
   `:2220-2225`), `RateLimiting__AuthIpPermitLimit` `'300'` at `:2348` inside `conferenceMode`
   (rationale `:2340-2345`, whose claim that `Program.cs` calls the configuration overload predates
   the move into `AddMmcaServiceHost`; the key it names is still the right one), service ingress is internal at `:2146`, `:2417`, `:2571` and `:2719` (the
   `external: false` at `:2730` is Notification's gRPC port mapping), the gateway and UI host are
   external at `:2914` and `:3077`, and the trusted-caller secret is injected at `:2990` and `:3149`.
   In `MMCA.Store/infra/main.bicep` service ingress is internal at `:1844`, `:2043` and `:2167` (the
   `:2180` entry is Sales' gRPC port mapping), the gateway and UI host are external at `:2338` and
   `:2467`, the trusted-caller secret is injected at `:2410` and `:2535`, and the only rate-limiting
   keys are `GatewayRateLimiting__*`. Store's gateway declares `RateLimiterPolicies` at
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:37` (`auth-tight` `:38`), attached to
   `identity-auth-login` (`:86-92`, `:91`) and `identity-auth-register` (`:93-99`, `:98`) with the
   `identity-auth` catch-all at `:102` carrying none; `CredentialRoutes_CarryTheTightRateLimiterPolicy`
   is at `MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/MmcaGatewayTests.cs:127`, with the per-route
   loop at `:138` and the exact-set `BeEquivalentTo` at `:149`. Store's UI `GatewayRateLimiting`
   section is at `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/appsettings.json:48`, with
   `TrustedCallerHeaderName` at `:49`. The Trade-offs anchors now cite these lines.

## Revision (2026-12-03)
MMCA.Common v1.331.0. The layering, every default, the authenticated-only global limiter and the
forwarded-header trust posture are unchanged. What is new is the partition key every per-IP limiter
uses, now Decision item 6: `ClientAddressKey.For` masks IPv6 to its /64 and unmaps IPv4-mapped
addresses (`MMCA.Common/Source/Build/RateLimiting/ClientAddressKey.cs:42-65`), one linked source file
shared by the API, Infrastructure, Aspire, UI.Web and Gateway packages. The registration cap applies
it inside `LoginProtectionService` (`LoginProtectionService.cs:267`), so sign-in history still records
the real address. The idempotency anonymous key keeps the raw address (ADR-017). The same folder holds
`RetryAfterRejection.cs`, the `OnRejected` wrapper every MMCA limiter installs so a 429 carries
`Retry-After` when the lease has a hint, linked the same way into the API, Aspire, UI.Web and Gateway
packages (`MMCA.Common/Source/Build/RateLimiting/RetryAfterRejection.cs:7-18`).

## Revision (2026-12-06)
Re-verified against current source. The layering, the authenticated-only global limiter, every
pre-existing default, the forwarded-header trust posture, the declared internal-only service ingress
in both templates and both gateways' `auth-tight` scoping are unchanged. What moved is where
`auth-ip` counts, one new named policy, one more `auth-ip` action, and the anchors.

1. **`auth-ip` is a distributed window, and it does not fail open.** The `allowDistributed` switch
   the earlier revisions cite is gone: every partition goes through `CreateLimitedPartition`, which
   takes a `countLocallyOnRedisFault` flag instead
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:282-289`).
   `AuthIpRateLimitPartition` passes scope `"auth-ip"` and `true` (`:374-381`), so with
   `Distributed` and a multiplexer one IP shares one Redis window across replicas, and a Redis fault
   counts per instance (`RedisFixedWindowRateLimiter.cs:231-238`, `:259-277`) rather than granting
   the lease. The global, hub, `mcp` and `wellknown` windows pass `false` and still fail open
   (`:246`). A `RedisOutageCircuit` now short-circuits requests after a fault (`:77`, `:146`,
   `:205-210`). This reverses the 2026-08-18 and 2026-11-17 statements that `auth-ip` stays in
   memory, and the ADR-029 "keep it local" reasoning in Related is dropped. ADC's conference-day
   `RateLimiting__AuthIpPermitLimit` is `'1200'` for that reason (`MMCA.ADC/infra/main.bicep:2836`,
   rationale `:2825-2833`). The Trade-offs now say so.
2. **A third named policy, `wellknown`.** `RateLimitPolicyWellKnown` (`:52`, `AddPolicy` at
   `:517-519`) meters the JWKS and OIDC discovery documents per client IP at `WellKnownPermitLimit`
   60 (`RateLimitingSettings.cs:105-106`), named by the endpoints themselves
   (`JwksEndpointExtensions.cs:55`, `OidcDiscoveryEndpointExtensions.cs:79`); both gateways carry a
   policy of the same name on their `/.well-known` routes. So `auth-ip` and `mcp` are no longer the
   only named policies (Revision 2026-11-17). Store's gateway pin now expects the `auth-tight` pair
   plus the `wellknown` route as the exact set of routes carrying a policy
   (`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/MmcaGatewayTests.cs:142`, `:161-166`,
   `WellKnownRoutePolicy` `:38`); the `auth-tight` set is still two routes. Decision items 1 and 4
   and the Trade-offs record it.
3. **The OAuth `exchange` POST carries `auth-ip`.** `ExchangeAsync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs:313`) is
   decorated at `:316`, so the framework surface is thirteen actions. `complete` (`:206`) and the
   provider challenges (`:117-156`) still carry none. Decision item 3, the Rationale and the
   Trade-offs list it.
4. **Store's Sales service declares a `RateLimiting` section.** It sets `HubPathPrefixes` to
   `["/hubs", "/Payments"]`, so anonymous Stripe webhook traffic is metered per IP by the hub
   partition, and leaves `Distributed` off
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json:100-102`, rationale `:93-99`). The Revision
   (2026-10-19) statement that Store declares no such section is history.
5. **The registration cap stores a hashed key.** `LoginProtectionService` keys the registration
   counter on a hex SHA-256 of the client-address key
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs:284-287`),
   still normalized inside the service; Decision item 6 cites it, the new `wellknown` caller
   (`WebApplicationBuilderExtensions.RateLimiting.cs:392`) and the public `ClientAddressPartitionKey`
   wrapper (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/ClientAddressPartitionKey.cs:27`, `:36`).
6. Anchors re-verified against current source. In
   `WebApplicationBuilderExtensions.RateLimiting.cs`: `RateLimitPolicyAuthIp` `:29`,
   `RateLimitPolicyMcp` `:38`, `IsRateLimitBypassed` `:72-76`, the `"anonymous-hub"` key `:92`,
   `IsAnonymousHubRequest` `:108`, the global partition `:168-193` (`"authenticated"` `:183`),
   `McpRateLimitPartition` `:205-213`, `RateLimitKeyNamespace` `:221-227`, the Redis key
   `{namespace}:{scope}:{partition}` `:309`, the `auth-ip` int overload `:355` and settings overload
   `:367` (`__unknown-ip` `NoLimiter` `:372-373`), `AddCommonRateLimiting` int `:440`, configuration
   `:455` and settings `:478` overloads, `GlobalLimiter` `:496`, the `mcp` `AddPolicy` `:501` and the
   `auth-ip` `AddPolicy` `:511-513`. The atomic `INCRBY` then `EXPIRE` script moved to the shared
   `RedisCounterScript.Increment` (`MMCA.Common/Source/Build/Redis/RedisCounterScript.cs:24-27`); in
   `RedisFixedWindowRateLimiter.cs` `KeyTtlSeconds` 65 is at `:62`, `_lastLoggedFailureWindow` `:69`,
   the `rl:` key `:203`, `ScriptEvaluateAsync` `:215-218`, the `catch` `:226` and its
   `Interlocked.Exchange` `:229`. Controller attributes: `AuthControllerBase.cs:79`, `:104`;
   `PasswordResetAuthControllerBase.cs:83`, `:107`; `EmailConfirmationControllerBase.cs:88`, `:116`;
   `OAuthControllerBase.cs:178`, `:316`; `SignInLinks/SignInLinkControllerBase.cs:89`, `:117`
   (`MachineTokenControllerBase.cs:48` and `PasskeysControllerBase.cs:232`, `:257` unchanged).
   `AddMmcaServiceHost` is at
   `MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:65` and calls
   the configuration overload at `:110`; its callers are ADC Conference
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:88`, Engagement `:59`, Identity
   `:76`, Notification `:58` and Store Catalog
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:33`, Identity `:38`, Sales
   `:52`; `AddMmcaBlazorWebHost` is called at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:27`
   and `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:30`; Helpdesk calls the int overload
   at `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:42`. The Conference
   `ConfigureOutputCache` callback is at `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:142`,
   with the events policy `:173`, the sessions `AddPolicy` `:184`, rooms `:192`, categories `:193`,
   questions `:194` and bookmark counts `:214`; Decision item 2 cites `:142`, `:173-214`. In
   `MiddlewarePipelineBuilder.cs`: `UseForwardedHeaders` `:54`, `IsCleartextHttp2` used `:71` and
   defined `:364`, `UseAuthentication` `:96`, `UseRateLimiter` `:112` (order unchanged). The AppHost
   replica calls are at `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:452-457`. In
   `GatewayRateLimitingExtensions.cs`: `IsTrustedInternalCaller` `:161`, `PresentsSecret` `:176`,
   `FixedTimeEquals` `:192`, `IsExemptFromLimiters` `:204`, called at `:252` and `:333`. ADC's
   gateway: `auth-tight` `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:56`, login
   `:92` (policy `:97`), register `:99` (`:104`), token `:108` (`:113`), the `identity-auth`
   catch-all `:117`; Store's gateway: `RateLimiterPolicies` `:32`, `auth-tight` `:33`, login `:92`,
   register `:99`, catch-all `:108`. In `MMCA.ADC/infra/main.bicep` `RateLimiting__Distributed` is
   set at `:2692`, `:2971`, `:3125` and `:3300` (rationale `:2684-2691`), service ingress is
   internal at `:2605`, `:2905`, `:3068` and `:3230` (`:3241` is Notification's gRPC port mapping),
   the gateway and UI host are external at `:3430` and `:3593`, and the trusted-caller secret is
   injected at `:3506` and `:3665`. In `MMCA.Store/infra/main.bicep` service ingress is internal at
   `:2335`, `:2562` and `:2696` (`:2709` is Sales' gRPC port mapping), the gateway and UI host are
   external at `:2871` and `:3000`, the trusted-caller secret is injected at `:2943` and `:3066`, and
   no service-side `RateLimiting__` key is set. The Trade-offs anchors now cite these lines.

## Revision (2026-12-08)
Re-verified against current source. The layering, the authenticated-only global limiter, every
default, the three framework named policies, Store's `quote-ip` window (one minute, 120 permits per
client-address key, `NoLimiter` for an unknown IP), the idempotency filter's raw `anon:{address}`
subject, the middleware order and ADC's Bicep values (internal service ingress, `Distributed=true`
on all four services, conference-day `AuthIpPermitLimit` `'1200'`) are unchanged. What moved is one
recorded `quote-ip` detail and the anchors.

1. **A refused quote's `Retry-After` is the time left in the window.** `quote-ip` builds its
   partition with `RateLimitPartitions.FixedWindowWithRemainingRetryAfter`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/QuoteRateLimiting.cs:49`, documented at
   `:24-25`; `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitPartitions.cs:26`,
   behavior at `:13-19`), so the header carries the remaining window rather than the full minute, the
   same hint the framework's own in-memory fixed windows give through `RemainingWindowFixedWindowRateLimiter`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:333-335`).
   Decision item 4 records both.
2. Anchors re-verified against current source. In `QuoteRateLimiting.cs`: `PolicyName` `:30`,
   `PermitsPerWindow` `:33`, `WindowLength` `:36`, the `NoLimiter` branch `:47-48`,
   `AddQuoteRateLimiting` `:59` with its `AddPolicy` `:60`, and the separate-from-`auth-ip`
   rationale `:14-17`. `GuestOrdersController.cs` names `auth-ip` at `:58` and `:210`
   (`OrderQuotesController.cs:36` and `BestSellersController.cs:35` unchanged). The idempotency
   subject is at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyFilter.cs:602-603`. In
   `MiddlewarePipelineBuilder.cs`: `UseForwardedHeaders` `:55`, `IsCleartextHttp2` used `:72` and
   defined `:365`, `UseAuthentication` `:97`, `UseRateLimiter` `:113` (order unchanged). In
   `MMCA.ADC/infra/main.bicep` `RateLimiting__Distributed` is set at `:2711`, `:2990`, `:3144` and
   `:3319` (rationale `:2703-2710`), service ingress is internal at `:2624`, `:2924`, `:3087` and
   `:3249` (`:3260` is Notification's gRPC port mapping), the gateway and UI host are external at
   `:3449` and `:3612`, the trusted-caller secret is injected at `:3525` and `:3684`, the
   conference-day `'1200'` is at `:2855` (rationale `:2844-2852`), and the UI host's replica bounds
   are at `:3725-3726`. The Decision and Trade-offs anchors now cite these lines.

## Revision (2026-12-18)
Re-verified against current source (MMCA.Common 1.346.0, which ADC, Store and Helpdesk all pin). The
layers themselves are unchanged: the per-user cap and its 300 default, the infrastructure bypass, the
separate anonymous hub window, `auth-ip` on thirteen framework actions, `mcp`, `wellknown`, the shared
client-address key, the forwarded-header trust posture, the declared internal-only service ingress and
both gateways' `auth-tight` scoping. What moved is the global limiter's treatment of anonymous
callers, the `mcp` fault posture, one consumer policy this record had missed, and the anchors.

1. **The "anonymous traffic is exempt" decision is reversed as the framework default.** Since
   MMCA.Common v1.343.0 (STRIDE-D-001, `MMCA.Common/CHANGELOG.md:72`) an anonymous request outside the
   hub paths counts in one window per client address at `AnonymousPermitLimit`, default 300 a minute
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:127-128`).
   It takes `NoLimiter` only when the limit is `null` or 0 or the address is unattributable
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:67-74`).
   The reason for the reversal: the exemption left every anonymous route that no named policy covers
   unthrottled from a single source. The reason the exemption existed, that a shared address would make
   all visitors one client, is answered in one of two ways instead. A server-rendered UI host that
   calls the API directly presents the trusted-caller secret and is counted per visitor it forwards
   (item 2). A service behind the gateway sets the window to 0, because the edge already meters each
   visitor. The title, Context, Decision items 1 to 3 and 5, Rationale and Trade-offs now say so, and
   every "authenticated-only global limiter" statement in the earlier revisions is history.
2. **A trusted-caller secret exists on the service side.** `TrustedCallerSecret` (`null` by default)
   and `TrustedCallerHeaderName` (`X-Internal-Caller-Key`) are `RateLimiting` settings
   (`RateLimitingSettings.cs:141`, `:147`), checked by `IsTrustedAnonymousCaller`
   (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:133-148`) and used by
   `AnonymousClientAddress` (`:103-121`). It is the service-side counterpart of the gateway's
   trusted-caller settings of the Revision (2026-09-07), and it takes the value the UI host holds as
   `GatewayRateLimiting:TrustedCallerSecret`.
3. **The consumers set the window differently, on purpose.** ADC's four services and Store's three
   declare 0 in their templates (`MMCA.ADC/infra/main.bicep:2776`, `:3059`, `:3217`, `:3396`;
   `MMCA.Store/infra/main.bicep:2194`, applied at `:2540`, `:2697`, `:2869`), and both AppHosts match,
   pinned by `BackgroundHopDeploymentTests` in each repo. That is Store's first service-side
   `RateLimiting__` template key; it still sets no `Distributed` value. Helpdesk declares 300
   (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json:22`) and calls the configuration
   overload `AddCommonRateLimiting(builder.Configuration)` rather than the int overload
   (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:45`). Its Blazor UI host calls
   `AddTrustedCallerHeader` itself (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs:89`), so
   three UI hosts send the header, ADC's and Store's through the framework host builder.
4. **`mcp` no longer fails open on a Redis fault.** Since v1.343.0 (`MMCA.Common/CHANGELOG.md:64`) it
   passes `countLocallyOnRedisFault: true`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:172`),
   as `auth-ip` does (`:340`), and so does the per-tool MCP limit
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolRateLimiter.cs:46`), because an MCP call can
   drive a paid model. The global (`:151`), anonymous, hub and `wellknown` (`:362`) windows fail open.
5. **ADC registers a named policy too.** `ticket-claim-ip` caps ticket claims at 10 per 60 minutes per
   public client address
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/RateLimiting/TicketClaimRateLimiting.cs:33`,
   `:65-78`), so Store's `quote-ip` is not the only consumer-registered policy. Decision item 4 records
   both.
6. **The sign-in lockout is no longer keyed on the account alone.** It counts per account and client
   network with an account-wide ceiling above it, a design [ADR-029](029-authentication-brute-force-protection.md)
   owns. Decision item 2 and the Trade-offs carry the consequence for this record: only the
   account-wide ceiling is independent of the client address.
7. Anchors re-verified against current source. In `WebApplicationBuilderExtensions.RateLimiting.cs`:
   `RateLimitPolicyAuthIp` `:30`, `RateLimitPolicyMcp` `:39`, `RateLimitPolicyWellKnown` `:53`, the
   `/.well-known` bypass `:76`, the global IP fallback `:141` and `"authenticated"` `:142`,
   `McpRateLimitPartition` `:164-172`, the `Distributed` branch and its in-memory fall-through
   `:252-278`, the remaining-window fixed window `:294-300`, the `auth-ip` key `:329` and its
   `NoLimiter` `:331-332`, `WellKnownRateLimitPartition` `:349-363` (key `:351`), and the `AddPolicy`
   calls for `mcp` `:459`, `auth-ip` `:469-471` and `wellknown` `:475-477`. The hub partition moved to
   `WebApplicationBuilderExtensions.AnonymousRateLimiting.cs` (`"anonymous-hub"` `:59`).
   `WellKnownPermitLimit` is at `RateLimitingSettings.cs:106-107`. `PasskeysControllerBase.cs` carries
   `auth-ip` at `:240` and `:265`, and the OAuth `complete` route is at `OAuthControllerBase.cs:207`.
   Store's `GuestOrdersController.cs` names `auth-ip` at `:57` and `:213`, and
   `BestSellersController.cs` names `quote-ip` at `:42`. The client-address key is applied at
   `LoginProtectionService.cs:145-148`, `LoginProtectionService.Lockout.cs:340` and
   `GatewaySettings.cs:285`. The Conference output-cache policies run `:173-218` in
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`. In `MMCA.ADC/infra/main.bicep`
   service ingress is internal at `:2680`, `:2989`, `:3156` and `:3322` (`:3333` is Notification's gRPC
   port mapping), the gateway and UI host are external at `:3526` and `:3696`,
   `RateLimiting__Distributed` is set at `:2769`, `:3057`, `:3215` and `:3394` (rationale
   `:2761-2768`), the conference-day `RateLimiting__AuthIpPermitLimit` `'1200'` is at `:2920` (rationale
   `:2909-2917`) and the UI host's replica bounds are at `:3809-3810`. In `MMCA.Store/infra/main.bicep`
   service ingress is internal at `:2374`, `:2606` and `:2743` (`:2756` is Sales' gRPC port mapping) and
   the gateway and UI host are external at `:2923` and `:3052`.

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
