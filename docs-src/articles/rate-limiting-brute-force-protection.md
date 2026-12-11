# Defending the API edge: three controls that cover the whole surface

> Series: MMCA.Common · Article #30 (deep-dive) · Pillar P2/P4 · Group G08 · Rubric §11 · ADR-019/029/124 ·
> Status: grounded in the `MMCA.Common.API` rate-limit source (`WebApplicationBuilderExtensions.RateLimiting.cs`,
> `WebApplicationBuilderExtensions.AnonymousRateLimiting.cs` and `RateLimitingSettings`), the linked
> `Source/Build/RateLimiting` sources (`ClientAddressKey`, `RetryAfterRejection`), the anti-spray defaults on
> seven `MMCA.Common.API` controller bases and the tests that pin them, the `MMCA.Common.Infrastructure/Auth`
> login-protection source, the `MMCA.Common.Application` call sites, both apps' Identity adoption and
> production settings, the composed `MMCA.Common.ServiceHost` and `MMCA.Common.UI.Web` host builders, the
> `MMCA.Common.UI.Web/Hardening` kit both UI hosts consume, and
> `Website/docs-src/adr/019-rate-limiting.md` (Accepted, revised 2026-08-01, 2026-08-18, 2026-09-07,
> 2026-09-10, 2026-09-19, 2026-09-30, 2026-10-01, 2026-10-06, 2026-10-07, 2026-10-19, 2026-10-21,
> 2026-10-26, 2026-10-28, 2026-11-17, 2026-11-23, 2026-12-03, 2026-12-06 and 2026-12-08),
> `Website/docs-src/adr/029-authentication-brute-force-protection.md` (Accepted 2026-06-27, revised through
> 2026-12-08) and `Website/docs-src/adr/124-blazor-circuit-ceiling-ui-edge.md` (Accepted 2026-09-19, revised
> 2026-09-25, 2026-10-01, 2026-10-06, 2026-10-07, 2026-10-21, 2026-10-26, 2026-10-28, 2026-11-23, 2026-12-06
> and 2026-12-08). No em dashes.

**Subtitle:** A global "N requests per minute" limiter feels like edge protection until you ask what N is
sized for. Size the anonymous window for browsing and a credential-stuffing bot fits comfortably inside it:
300 guesses a minute from one address is 432,000 a day. Lock the account after five failures and you
catch the bot guessing one address; you still miss one password sprayed across a thousand of them. Here
are the three complementary controls that close the gap, and why it takes three.

---

You turn on rate limiting and you feel safer. The middleware ships in ASP.NET Core, you wire a global
limiter at "300 requests per minute," and the abusive-client problem feels handled. A scraper stuck in a
loop, a buggy SPA retrying forever, one account hammering an expensive endpoint: all capped.

Then you think about how you would actually cap that 300-per-minute. By what key? If you partition by IP,
you have a problem the moment a Blazor Server UI fronts your public browsing: every anonymous visitor
shares the UI host's outbound IP, so the IP bucket throttles all of them as if they were a single abuser.
If you partition by authenticated principal instead, you have the opposite problem: an anonymous request
has no principal to key on. And the single most attractive anonymous target you have, the login and
registration endpoints, is exactly where there is no principal yet. A credential-stuffing bot submitting a
thousand email/password guesses is, to a per-principal limiter, a thousand unauthenticated requests with
nothing to count them by.

So the global limiter keys every caller on the best identity it can prove: the principal when there is
one, the client address when there is not. And it sizes the anonymous window for what most anonymous
traffic is, browsing, at 300 a minute per address. Which means the most-attacked endpoints in the whole
application sit inside a window generous enough for a page of browsing, and therefore generous enough for
a password spray. That is not a bug in the limiter. A window sized for browsing cannot also be sized for
credentials, and that is the reason one layer is never enough at the edge.

## Why it matters

"Add rate limiting" is not a decision. The load-bearing questions are *who* gets limited, *by what
partition key*, and *what is exempt*. A naive global IP bucket gets all three wrong for this deployment:
it throttles cached public reads that should be cheap, it throttles every Blazor Server visitor as one
shared-IP abuser, and it treats login brute-force as if it were the same threat as general overload when
it is a completely different one with a completely different control.

The threats genuinely differ. General overload is a caller driving too much database work, and the right
control is a request cap per principal, or per address for a caller without one. Credential stuffing is
an anonymous attacker guessing passwords against a *known* email, and the right control is account
lockout keyed on the submitted identity. Registration spam is an anonymous attacker creating accounts in
bulk from an IP, and the right control is a per-IP signup throttle. And password spray is one password
tried once each against a thousand different emails, which every per-account counter reads as a single
failure and a browsing-sized anonymous window barely slows: the right control there is a tight cap on
credential submission per source. One global bucket conflates all of them and serves none of them well.

So MMCA.Common does not ship one limiter. It ships three controls, drawn along the lines where the first
one runs out: a global limiter that caps ordinary traffic per principal or per address, a
pre-authentication service that keys on the identity being tried and the network trying it rather than
on a principal, and a tight per-IP throttle on the anonymous auth endpoints that catches the spray neither
of the other two can stop. Together they cover the whole edge.

## The MMCA answer: a global limiter sized for ordinary traffic, plus two controls sized for credentials

### Layer one: cap every caller by the best key it has

`AddCommonRateLimiting` (in `MMCA.Common.API`, the partial
`Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:436`) installs a
`GlobalLimiter` (`:454-455`) that runs on every request. Its partition function,
`GlobalRateLimitPartition` (`WebApplicationBuilderExtensions.RateLimiting.cs:127-152`), makes three decisions
in order, and the order is the whole design.

First, it exempts infrastructure traffic outright. `IsRateLimitBypassed` (`:73-77`) sends the request to
`GetNoLimiter("__infra")` (`:131`) for `/health` (`:74`), `/alive` (`:75`), JWKS and OIDC discovery under
`/.well-known` (`:76`), and any request that routed to a mapped gRPC method (`IsGrpcEndpoint`, `:77`,
implemented at `:92-111`). That last arm is keyed on the routed endpoint's `Grpc.AspNetCore.Server`
metadata (`GrpcServerMetadataNamespace`, `:84`), never on the request's `Content-Type`, and the remark above
it says why (`:58-72`, SEC-Common-44 at `:61`): a content type is caller-supplied and unverifiable, so keying on one
hands any authenticated account the no-limiter partition for the price of stamping
`Content-Type: application/grpc` on an ordinary request. Endpoint metadata is produced by routing from the
server's own `MapGrpcService` registrations, so it cannot be forged, and the predicate runs from middleware
that sits after `UseRouting`, so the endpoint is already resolved (`:65-66`). All of these are legitimately
high-frequency: a probe that gets throttled is an outage, and a JWKS fetch the auth middleware depends on
must never queue behind a per-user cap. The discovery documents are not unbounded, though: the endpoints
that serve them carry a named policy of their own, covered below.

Second, it hands anonymous traffic to its own partition. When
`httpContext.User?.Identity?.IsAuthenticated != true` (`:134`) the request goes to `AnonymousPartition`
(`:136`), declared in a second partial,
`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:53-83`. Outside the hub paths it meters one
window per client address at `AnonymousPermitLimit`, which defaults to 300 a minute
(`RateLimitingSettings.cs:109-128`), under Redis scope `"anonymous"` and an `anon:` key prefix
(`AnonymousRateLimiting.cs:72-82`, prefix `:22`), so an anonymous client never shares a bucket with an
authenticated caller whose only key is the same address (`:18-21`). An address it cannot read gets
`GetNoLimiter("__unknown-ip")` (`:73-74`) rather than one bucket every such request shares (`:49-51`), and
a limit of null or 0 turns the window off, returning `GetNoLimiter("__anonymous")` (`:67-70`).

The shared-IP problem from the opening has an answer here, in two parts. The address is the connection's,
after the forwarded-headers step, except for a caller that proves it is a trusted internal one: a
server-rendered UI host presenting `TrustedCallerSecret` in the `X-Internal-Caller-Key` header
(`RateLimitingSettings.cs:130-147`), compared in constant time (`IsTrustedAnonymousCaller`,
`AnonymousRateLimiting.cs:133-148`), is counted per visitor it forwards in `X-Forwarded-For` rather than
all against its own address (`AnonymousClientAddress`, `:103-121`). `X-Forwarded-For` from any other sender
is never read here, so a forged header buys nothing (`:39-40`). And a service behind the gateway sets the
limit to 0 (`RateLimitingSettings.cs:116-119`): the gateway already meters anonymous traffic per visitor at
the edge, while every request it forwards reaches the service from the gateway's own address, so a window
at the service would count every visitor as one client. Both apps do exactly that in production: ADC sets
`RateLimiting__AnonymousPermitLimit=0` on its four services (`MMCA.ADC/infra/main.bicep:2769`, `:3052`,
`:3210`, `:3389`) and Store on its services (`MMCA.Store/infra/main.bicep:2194`).

The hub paths keep a window of their own, checked first. `IsAnonymousHubRequest`
(`AnonymousRateLimiting.cs:158-168`) matches the request path against `HubPathPrefixes` (default
`["/hubs"]`, `RateLimitingSettings.cs:89`), and a match is metered per client IP at
`AnonymousHubPermitLimit` (default 60, `RateLimitingSettings.cs:97`) under Redis scope `"hub"`
(`AnonymousRateLimiting.cs:60`), even where `AnonymousPermitLimit` is off (`RateLimitingSettings.cs:78-79`).
A hub request with no readable IP is not waved through: it shares one `"anonymous-hub"` bucket
(`AnonymousRateLimiting.cs:59`). The reason for metering sits on the setting (`RateLimitingSettings.cs:71-88`,
SEC-ADC-25): the gateway bypasses `/hubs` at the edge, because ADR-024's hub authenticates from a
query-string token the edge cannot read, which leaves `/hubs/*/negotiate` as the one anonymous route
nothing else counts, where an unauthenticated loop costs full middleware plus auth-reject CPU per request.
Authenticated hub traffic is untouched by this: it already takes the per-user partition
(`RateLimitingSettings.cs:86`).

Third, for an authenticated caller, it caps per principal. The partition key is the subject claim from
`FindUserIdValue()`, falling back to the principal's identity name, then the client address, then a literal
`"authenticated"` (`WebApplicationBuilderExtensions.RateLimiting.cs:139-142`). The subject leads because it
is unique per account, while the name claim carries the full name, which two users can share (`:113-116`).
The address step goes through `ClientAddressKey.For`
(`Source/Build/RateLimiting/ClientAddressKey.cs:42-65`), the key every per-IP limiter in the framework
shares: it unmaps an IPv4-mapped address and masks an IPv6 address to its /64, because a subscriber
normally holds a whole /64 and rotating the low bits would otherwise buy a fresh window per request
(`:13-18`). The final fallback is a shared bucket, not a free pass: an authenticated request with no
subject, no name and no IP is still counted, together with every other such request. That key goes to
`CreateLimitedPartition` (`WebApplicationBuilderExtensions.RateLimiting.cs:144-151`, declared at
`:241-301`), which by default builds a fixed one-minute window with a permit limit of `GlobalPermitLimit`,
which defaults to 300 (`RateLimitingSettings.cs:28`), and a queue limit of zero so overage is rejected
rather than buffered (`WebApplicationBuilderExtensions.RateLimiting.cs:294-300`). Rejection is a
`429 Too Many Requests` (`:446`), and the refused caller learns when its window resets:
`RetryAfterRejection.WithRetryAfterHeader` (`Source/Build/RateLimiting/RetryAfterRejection.cs:60`, wired
at `WebApplicationBuilderExtensions.RateLimiting.cs:452`) writes a `Retry-After` header, in whole seconds
rounded up (`RetryAfterRejection.cs:45-48`), whenever the rejecting lease carries a retry hint, which the
fixed-window and Redis limiters do, as does the sliding window on .NET 11
(`WebApplicationBuilderExtensions.RateLimiting.cs:448-451`). The fixed window is a
`RemainingWindowFixedWindowRateLimiter` rather than the stock fixed-window limiter, because the stock
limiter's hint is always the whole window, while the wrapper reports the time actually left in it
(`:292-293`).

The code is short enough to read whole. This is condensed from the real partition function
(`WebApplicationBuilderExtensions.RateLimiting.cs:127-152`) plus the anonymous partition it delegates to
(`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:53-83`). The factory all of them call has two
further branches, a sliding window (`WebApplicationBuilderExtensions.RateLimiting.cs:280-290`) and a shared
Redis counter (`:252-278`), which are the configuration layer covered further down; neither is on by
default:

```csharp
// Illustrative of the real GlobalRateLimitPartition shape (condensed, default settings).
// Order is load-bearing: infra exempt, then the anonymous partition, then cap the principal.
internal static RateLimitPartition<string> GlobalRateLimitPartition(HttpContext ctx, RateLimitingSettings settings)
{
    if (IsRateLimitBypassed(ctx))                          // /health, /alive, /.well-known, gRPC endpoints
        return RateLimitPartition.GetNoLimiter("__infra");

    if (ctx.User?.Identity?.IsAuthenticated != true)       // no principal: key on the client address
        return AnonymousPartition(ctx, settings);

    var partitionKey = ctx.User.FindUserIdValue()          // the subject claim: unique per account
        ?? ctx.User.Identity.Name                          // the name claim: a full name, not unique
        ?? ClientAddressKey.For(ctx.Connection.RemoteIpAddress) // an IPv6 client by its /64
        ?? "authenticated";                                // one shared bucket, still counted

    return CreateLimitedPartition(ctx, partitionKey, redisScope: "global",
        permitLimit: settings.GlobalPermitLimit,           // default 300
        queueLimit: 0,                                     // reject overage, do not buffer
        settings, countLocallyOnRedisFault: false);        // capacity protection fails open
}

// ...and the anonymous partition: a hub window, else one window per client address.
private static RateLimitPartition<string> AnonymousPartition(HttpContext ctx, RateLimitingSettings settings)
{
    if (IsAnonymousHubRequest(ctx, settings))              // metered even when the window below is off
        return CreateLimitedPartition(ctx,
            partitionKey: ClientAddressKey.For(ctx.Connection.RemoteIpAddress) ?? "anonymous-hub",
            redisScope: "hub",
            permitLimit: settings.AnonymousHubPermitLimit, // default 60
            queueLimit: 0,
            settings, countLocallyOnRedisFault: false);

    if (settings.AnonymousPermitLimit is not { } permitLimit || permitLimit <= 0)
        return RateLimitPartition.GetNoLimiter("__anonymous"); // 0 on a service behind the gateway

    // A proven trusted UI host is counted per visitor it forwards, everyone else per connection.
    var clientKey = ClientAddressKey.For(AnonymousClientAddress(ctx, settings));
    return clientKey is null
        ? RateLimitPartition.GetNoLimiter("__unknown-ip")
        : CreateLimitedPartition(ctx, partitionKey: "anon:" + clientKey, redisScope: "anonymous",
            permitLimit,                                   // default 300: sized for browsing
            queueLimit: 0,
            settings, countLocallyOnRedisFault: false);
}
```

The same registration adds three named policies alongside the global limiter, each inert until an
endpoint names it (`WebApplicationBuilderExtensions.RateLimiting.cs:457-477`). `mcp` (`:39`, registered at
`:459`) is the MCP endpoint's policy, which `MapCommonMcp` applies (`:32-37`): `McpRateLimitPartition`
(`:164-172`) keys it subject-first like the global limiter, falls back to the client IP so an anonymous
caller of a public tool is metered too, and allows `McpPermitLimit` requests a minute (default 60,
`RateLimitingSettings.cs:43`). `wellknown` (`WebApplicationBuilderExtensions.RateLimiting.cs:53`,
registered at `:475-477`) is the discovery documents' policy: `MapJwksEndpoint` and
`MapOidcDiscoveryEndpoint` apply it (`:41-52`), and `WellKnownRateLimitPartition` (`:349-363`) gives each
client IP `WellKnownPermitLimit` requests a minute (default 60, `RateLimitingSettings.cs:99-107`). The
global limiter still bypasses `/.well-known`; this policy is what bounds it (`:473-474`). The third is the
per-IP auth throttle registered at `WebApplicationBuilderExtensions.RateLimiting.cs:469-471`, and the
framework attaches that one for you. That is layer three.

### Layer two: a pre-authentication guard keyed on the submitted identity

The second layer exists for one reason: the login and registration endpoints have no principal, and a
window sized for browsing is far too loose for credentials. `ILoginProtectionService`
(`Source/Core/MMCA.Common.Application/Auth/ILoginProtectionService.cs:23`) is the contract, and
`LoginProtectionService` (`Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs:44`, with
its lockout half in the partial `LoginProtectionService.Lockout.cs:31`) is the implementation. It is
registered unconditionally by `AddInfrastructure`
(`Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:60`) via
`TryAddScoped<ILoginProtectionService, LoginProtectionService>()` (`DependencyInjection.cs:183`), so every
host that wires infrastructure has it. Its state lives in two stores, never in a table: the counters in
`ICounterStore`, atomic and in a fixed window, and the lockout flag and its expiry in `ICacheService`
(`LoginProtectionService.cs:14-16`).

It keys on the *submitted* identity, the client network and the client IP, not on a principal, which is
exactly what lets it work before authentication.

**Login lockout, keyed by account and network.** `IncrementFailedAttemptsAsync(email, clientIpAddress)`
(`LoginProtectionService.Lockout.cs:85`) counts every failure in two scopes at once (`:87-88`). The
network scope is the account on one client network, an IPv4 /24 or an IPv6 /64 (`NetworkScope`,
`:285-297`; `NetworkKeySegment`, `:318-344`), and it locks after `MaxFailedAttempts` (default 5,
`LoginProtectionSettings.cs:20`). The account scope is the account on every network (`AccountScope`,
`Lockout.cs:300-310`), and it locks after the much higher `MaxFailedAttemptsPerAccount` (default 50,
`LoginProtectionSettings.cs:30`), the backstop against guessing spread across many networks. A lockout
tripped from one network never refuses another, so knowing an address is not enough to keep its owner
out (`Lockout.cs:14-18`). Each increment is atomic in the counter store, so a burst of genuinely
concurrent guesses counts every one, inside a window of `FailedAttemptWindowMinutes` (default 30,
`LoginProtectionSettings.cs:43`) that the first failure fixes and later failures never extend
(`Lockout.cs:206-215`).

Once a scope reaches its threshold, `LockAsync` (`:230-261`) writes the lockout with exponential backoff:
`Math.Min(1 << Math.Min(excessAttempts, 30), _settings.MaxLockoutSeconds)` (`:238`), so each extra
failure doubles the wait up to the `MaxLockoutSeconds` cap (default 300, `LoginProtectionSettings.cs:36`).
The inner `Math.Min(excessAttempts, 30)` clamps the shift exponent: a large `excessAttempts` would overflow
the `int` shift (C# masks the count to five bits, so `1 << 31` is negative and `1 << 32` wraps back to 1),
silently shrinking the lockout, and 30 already exceeds any permitted cap (`Lockout.cs:234-237`). The
lockout is written three times: a counter-store marker first (`:241-245`), so a cache that throws on the
flag write still leaves a lockout, then the cache flag (`:246`) and the instant the lockout ends
(`:247-251`). `CheckLockoutAsync(email, clientIpAddress)` (`:45`) reads the network scope and then the
account scope (`:47-58`), takes the flag from the shared store rather than a replica's in-process copy
(`:142-145`), and, while either is locked, returns
`Result.Failure(lockedOut with { RetryAfter = retryAfter })`, where `lockedOut` is
`Error.TooManyRequests("Auth.TooManyAttempts", ...)` and `retryAfter` is the time left on the lockout
(`:70-74`, rationale `LoginProtectionService.cs:35-42`). `ResetFailedAttemptsAsync(email, clientIpAddress)`
(`Lockout.cs:111`) clears the four keys of each scope on a successful login (`:264-278`). The email-only
overloads stay compilable but carry `[Obsolete]` (`:39-41`, `:79-81`, `:105-107`), and a call with no
usable address counts in the account's own "unknown network" bucket, which never stands in for a known
network (`:16-18`, `:23-28`).

That account segment is neither the raw request string nor the address itself, and the difference is
the whole control. `NetworkScope` and `AccountScope` take it from `EmailIdentity.KeySegment`
(`Source/Core/MMCA.Common.Infrastructure/Auth/EmailIdentity.cs:25-26`): a hex SHA-256 of the address after
`EmailIdentity.Normalize` (`EmailIdentity.cs:36-45`), the one address normalization the auth services
share. `Normalize` runs the address through the same `Email` value object the user lookup uses and falls
back to a plain trim-and-lowercase when the address is malformed, so `User@x.com`, `user@x.com` and a
padded variant share one counter (`LoginProtectionService.Lockout.cs:280-284`). Key off raw input instead
and they hit one account but get three independent counters: an attacker defeats the backoff by varying
capitalization. The hash keeps the address itself out of the key, because a key travels further than the
entry it names (Redis key names, cache read-fault warnings, Redis client exception text) and none of those
places may carry an email address (`EmailIdentity.cs:16-22`). The network segment is a hash for the same
reason (`LoginProtectionService.Lockout.cs:312-317`, `:343`).

**Registration throttle, keyed by IP.** `CheckRegistrationRateLimitAsync(ip)`
(`LoginProtectionService.cs:77`) fails with
`Error.TooManyRequests("Auth.RegistrationRateLimitExceeded", ...)`, carrying the full window as its
`RetryAfter` (`:96-107`), once `MaxRegistrationsPerIpPerHour` (default 10, `LoginProtectionSettings.cs:49`)
signups from one IP land inside `RegistrationRateLimitWindowMinutes` (default 60,
`LoginProtectionSettings.cs:55`). The count lives under a `registration:ip:{ip}` key whose segment is a hex
SHA-256 of `ClientAddressKey.For(ip)`, so an IPv6 client counts as its /64 and rotating inside it buys no
fresh allowance (`RegistrationKey`, `LoginProtectionService.cs:145`, segment `:147-148`, rationale
`:132-144`). `IncrementRegistrationCountAsync(ip)` (`:111`) bumps that counter atomically, in a fixed window
anchored to the first registration from the address (`:118-124`). A missing or empty IP is a deliberate
no-op that fails open (`:79-82`, `:113-116`): the check returns `Result.Success()` rather than blocking a
request it cannot attribute.

Every check returns `Result` (ADR-013), so the HTTP edge maps each failure through the shared error-type
table without the endpoint special-casing it. Both failures are `TooManyRequests` errors, which map to
`429` (`Source/Presentation/MMCA.Common.API/Middleware/ErrorHttpMapping.cs:33`), and each `RetryAfter`
becomes a `Retry-After` header on that response, in the same whole rounded-up seconds the rate limiters
send (`Source/Presentation/MMCA.Common.API/Controllers/ApiControllerBase.cs:89-111`). And because every
key carries a lifetime, the state self-expires: a lockout is inherently ephemeral, so expiry *is* the
reset.

Here is the backoff, the one line that does the work. It mirrors `LockAsync`
(`LoginProtectionService.Lockout.cs:230-261`, backoff at `:238`), with the source comments condensed and
the trailing `.ConfigureAwait(false)` elided, and two statements left out: the `LockoutUntil` write
(`:247-251`) and the one Warning and lockout metric recorded when a scope first trips (`:253-260`):

```csharp
// scope is the network scope (threshold 5) or the account scope (threshold 50).
var excessAttempts = (int)Math.Min(failureCount - scope.Threshold, int.MaxValue);
// Clamp the shift exponent to 30: C# masks int shift counts to 5 bits, so 1 << 31 is
// negative and 1 << 32 wraps back to 1, silently shrinking the lockout.
var lockoutSeconds = Math.Min(1 << Math.Min(excessAttempts, 30), _settings.MaxLockoutSeconds); // doubles, cap 300s
var lockoutDuration = TimeSpan.FromSeconds(lockoutSeconds);

// The counter-store marker first, so a cache that throws on the flag write still leaves a lockout.
await counterStore.ResetAsync(scope.Marker, cancellationToken);
await counterStore.IncrementAsync(scope.Marker, lockoutDuration, cancellationToken);
// The scope's keys hash the normalized email (and the network): no principal needed.
await cacheService.SetAsync(scope.Lockout, true, lockoutDuration, cancellationToken);
```

### Layer three: throttle anonymous credential submission per source, by default

Two layers still leave one threat standing, and it is the one an attacker reaches for precisely because
lockout works. Per-account lockout counts failures against a *single* account, so it sees five bad
guesses at one address from one network. Password spray inverts the shape: one popular password tried
once each against a thousand different addresses. Every per-account counter reads one failure, nothing
trips, and the global limiter's anonymous window, where a host runs it, is sized for browsing: 300 a
minute from one address is 432,000 guesses a day.

`RateLimitPolicyAuthIp`, the `"auth-ip"` policy (`WebApplicationBuilderExtensions.RateLimiting.cs:30`,
rationale in its XML docs at `:22-29`, which name that anonymous window as too loose for credentials), is
the control shaped for that: a fixed one-minute window keyed on the client IP, applied to the anonymous
credential endpoints only. Its partition selector is `AuthIpRateLimitPartition` (`:326-341`), which keys
on `ClientAddressKey.For(Connection.RemoteIpAddress)` (`:329`), so an IPv6 client counts as its /64, from
the value `UseForwardedHeaders` has already resolved from `X-Forwarded-For` earlier in the shared pipeline
(`:461-468`). An IP it cannot read returns `GetNoLimiter("__unknown-ip")` (`:331-332`) rather than
collapsing every unattributable request into one shared bucket, which would throttle the in-process test
server and the integration tier to a standstill (`:307-312`). The global limiter's anonymous window makes
the same choice (`WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:73-74`), while its authenticated
and hub fallbacks do pool unattributable traffic into the shared `"authenticated"` and `"anonymous-hub"`
buckets (`WebApplicationBuilderExtensions.RateLimiting.cs:142`, `AnonymousRateLimiting.cs:59`), and ADR-019
records that difference rather than a shared posture (`Website/docs-src/adr/019-rate-limiting.md:155-161`,
Revision 2026-10-01 from `:458`). Everything else goes through the same factory with
`permitLimit: settings.AuthIpPermitLimit` and `queueLimit: 0`
(`WebApplicationBuilderExtensions.RateLimiting.cs:333-340`), rejected with the same `429`. It is registered
by the same `AddCommonRateLimiting` call (`:469-471`), which takes a second parameter for it:

```csharp
// Illustrative of the real AuthIpRateLimitPartition shape (condensed).
// No limiter on an IP it cannot read, rather than pooling every such request into one bucket.
internal static RateLimitPartition<string> AuthIpRateLimitPartition(HttpContext ctx, RateLimitingSettings settings)
{
    var clientIp = ClientAddressKey.For(ctx.Connection.RemoteIpAddress); // an IPv6 client by its /64

    return clientIp is null
        ? RateLimitPartition.GetNoLimiter("__unknown-ip")
        : CreateLimitedPartition(ctx, clientIp, redisScope: "auth-ip",
            permitLimit: settings.AuthIpPermitLimit,       // default 30
            queueLimit: 0,
            settings, countLocallyOnRedisFault: true);     // a Redis fault counts per replica, never fails open
}
```

The signature that registers all of this reads
`AddCommonRateLimiting(int globalPermitLimit = 300, int authIpPermitLimit = 30)`
(`WebApplicationBuilderExtensions.RateLimiting.cs:398`), although every Store and ADC service host reaches the
`IConfiguration` overload, covered under the settings layer below, instead. The
default of 30 rather than a tighter 10 is documented on the parameter itself (`:390-397`): Blazor Server
circuits issue the login call server-side, so every Server-circuit user shares the UI host's IP and a
legitimate login burst has to fit inside the window. At 30 a minute a spray from one address is held to
roughly 43,000 attempts per day, a tenth of what the browsing window allows, with per-account lockout
intact on top (`:394-396`). Tightening toward 10 waits on real client IPs being forwarded end to end.

The part worth copying is not the policy, though. It is that the framework attaches it for you.
`AuthControllerBase.LoginAsync`
(`Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs:79`, action at `:83`) and
`RegisterAsync` (`:104`, action at `:110`) both carry
`[EnableRateLimiting(WebApplicationBuilderExtensions.RateLimitPolicyAuthIp)]`, so any consumer
inheriting the base gets per-IP protection without opting in. Its sibling
`PasswordResetAuthControllerBase` carries the same attribute on `forgot-password` (`:83`) and
`reset-password` (`:107`), and `EmailConfirmationControllerBase` carries it on `send-email-confirmation`
(`EmailConfirmationControllerBase.cs:88`) and `confirm-email` (`:116`). Four more bases carry it the same
way: `MachineTokenControllerBase` on the machine-client token action
(`Controllers/MachineClients/MachineTokenControllerBase.cs:48`), `OAuthControllerBase` on `discover` and
on the `exchange` POST (`OAuthControllerBase.cs:178`, `:316`), `PasskeysControllerBase` on `signin/options`
and `signin` (`Controllers/Passkeys/PasskeysControllerBase.cs:240`, `:265`), and `SignInLinkControllerBase`
on `sign-in-link` and `sign-in-link/redeem` (`Controllers/SignInLinks/SignInLinkControllerBase.cs:89`,
`:117`). So the framework's default surface is thirteen anonymous credential actions on seven bases. It is
not every anonymous action on those bases: in `OAuthControllerBase` only `discover` and `exchange` carry
the policy. Both apps' `EmailConfirmationController` derive from that base and add no attribute of their
own (ADC `EmailConfirmationController.cs:32`, Store `:33`), and ADR-019 records the whole list
(`Website/docs-src/adr/019-rate-limiting.md:111-161`). The base documents why the default is attached rather
than opt-in (`AuthControllerBase.cs:27-35`): a policy that ships in the framework but leaves each app to
attach it is a policy an app can silently lack, and an app that simply inherited these actions would
have no spray protection at all. A consumer that inherits the base without calling `AddCommonRateLimiting`
fails loudly on the unregistered policy, at startup when no rate limiter is registered at all and
otherwise on the first request to the action (`:43-48`), which is the loud failure rather than the silent
one.

`RefreshAsync` carries no rate-limit attribute at all (attribute block `:165-170`, action `:171`), and
that is deliberate rather than an oversight (`:36-42`): refresh is automatic and periodic rather than
user-initiated, Blazor Server circuits issue it server-side so every Server-circuit user shares one IP,
and refresh tokens are high-entropy, so brute force is not the threat password spraying is. A per-IP
window there would throttle ordinary token renewal for everyone behind that host.

### The settings layer: the same three controls, tunable without a recompile

There are three controls, not four: the settings layer is configuration, not another defence. ADR-019
(`Website/docs-src/adr/019-rate-limiting.md`, Revision 2026-08-18 from `:324`) records what it buys, the
ability to tune the three without a recompile, and one way to make each of them mean the same thing
behind a load balancer.

The limits live in `RateLimitingSettings`
(`Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:21`), bound from a
`"RateLimiting"` configuration section (`:24`) with a `[Range]` on every count.
`AddCommonRateLimiting` has three overloads: the permit-count one quoted above
(`WebApplicationBuilderExtensions.RateLimiting.cs:398-403`), which only builds a settings object and
delegates; an `IConfiguration` one that binds the section with validation on start and falls back to a
default instance when it is absent (`:413-425`, `ValidateOnStart` at `:420`); and the settings one that
actually calls `AddRateLimiter` (`:436-479`, the call at `:444`). Every default matches the framework's
shipped value, so a host that configures nothing behaves exactly as described above.

The section also holds the controls layer one uses for anonymous traffic, `AnonymousPermitLimit`
(`RateLimitingSettings.cs:128`), `TrustedCallerSecret` (`:141`), `HubPathPrefixes` (`:89`) and
`AnonymousHubPermitLimit` (`:97`), plus the `wellknown` budget, `WellKnownPermitLimit` (`:107`), so which
anonymous traffic is metered, how hard and by which address is a deployment decision rather than a
constant.

Two knobs do more than relocate a constant. `Algorithm` (`RateLimitingSettings.cs:49`) can select
`RateLimitAlgorithm.SlidingWindow` (`RateLimitAlgorithm.cs:22`) instead of the default `FixedWindow`
(`:15`), dividing the same one-minute window into `SegmentsPerWindow` segments (default 4,
`RateLimitingSettings.cs:58`) so a caller cannot spend a full minute's allowance at the end of one
window and again at the start of the next. That is a smoothing choice, not a new cap. And `Distributed`
(`:69`, default `false`) swaps the in-process counter for `RedisFixedWindowRateLimiter`
(`RateLimiting/RedisFixedWindowRateLimiter.cs:55`), which counts one key per partition per minute in
Redis so N replicas share one allowance instead of holding N of them. The increment and the key's expiry
run as one atomic Lua script (`RedisCounterScript.Increment`, `:34-37`), so no fault between the two can
leave a counter key without a TTL.

Every partition the framework builds may take that shared counter, each under its own Redis scope: the
global limiter (`"global"`, `WebApplicationBuilderExtensions.RateLimiting.cs:147`), the anonymous window
(`"anonymous"`, `WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:78`), the anonymous hub partition
(`"hub"`, `:60`), and the `mcp`, `wellknown` and `auth-ip` policies
(`WebApplicationBuilderExtensions.RateLimiting.cs:168`, `:358`, `:336`). What differs is the answer to a
Redis fault, which the factory's `countLocallyOnRedisFault` parameter carries (`:234-239`). The capacity
windows (global, anonymous, hub and `wellknown`) fail open, because capacity protection must never reject a
healthy request. `auth-ip` (`:340`) and `mcp` (`:172`) count in this process for the outage instead,
because a login throttle, or a limit on calls that can drive a paid model, that fails open for an
outage's length is the worse trade (`:160-161`). ADR-019 records `auth-ip` joining the distributed windows
(`019-rate-limiting.md:56-59`, Revision 2026-12-06 from `:839`).

Whether the section reaches the limiter is a host decision, because a declared section only binds through
the `IConfiguration` overload. Every ADC and Store service reaches it the same way: each host calls
`AddMmcaServiceHost` (ADC Identity `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:76`,
Conference `MMCA.ADC.Conference.Service/Program.cs:88`, Engagement `MMCA.ADC.Engagement.Service/Program.cs:59`,
Notification `MMCA.ADC.Notification.Service/Program.cs:58`; Store Catalog
`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:33`, Identity
`MMCA.Store.Identity.Service/Program.cs:38`, Sales `MMCA.Store.Sales.Service/Program.cs:52`), and that
composed host calls `services.AddCommonRateLimiting(configuration)`
(`Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:110`) and registers the Redis
connection the shared counter needs through `AddRedisCaching` (`:91`). Notification also declares a
section in its own settings, `"RateLimiting": { "AnonymousHubPermitLimit": 600 }`
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/appsettings.json:54-56`), with a rationale above it
(`:45-53`) that the venue's NAT puts roughly 67 attendees behind a single address, so a 60-per-minute
budget goes in seconds when the room reconnects, while 600 still bounds an unauthenticated loop to 10 a
second from one address. ADC production sets the rest as container-app environment variables.
`RateLimiting__Distributed=true` is on the Identity, Conference, Engagement and Notification apps
(`MMCA.ADC/infra/main.bicep:2762`, `:3050`, `:3208`, `:3387`; the apps are declared at `:2658`, `:2967`,
`:3134` and `:3300`), beside the `AnonymousPermitLimit=0` that hands anonymous metering to the gateway, so
every ADC partition, `auth-ip` included, counts in Redis. `RateLimiting__AuthIpPermitLimit=1200` is set on
Identity under `conferenceMode` only (`main.bicep:2913`), and its rationale is that shared counter
(`:2902-2910`): the venue NAT makes every attendee one client IP, and one Redis window shared by every
Identity replica at 1200 keeps the capacity of four replicas at 300 each. Beside it,
`LoginProtection__MaxRegistrationsPerIpPerHour=500` (`:2914`) widens the registration throttle; without
the `auth-ip` key the window stays at the default 30, as the Identity host's comment says
(`MMCA.ADC.Identity.Service/Program.cs:110-113`). Store's `main.bicep` sets `AnonymousPermitLimit=0` for
its services (`MMCA.Store/infra/main.bicep:2194`) and no other key in their `RateLimiting` section (its
other rate-limit keys are the Gateway's `GatewayRateLimiting__*` secrets, `:2989`, `:2995`, `:3118`), so
Store runs the in-memory fixed-window defaults this article describes, with one deliberate addition: Sales
declares `"RateLimiting": { "HubPathPrefixes": [ "/hubs", "/Payments" ] }`
(`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json:100-102`, rationale `:93-99`), which
meters the anonymous Stripe webhook per client IP on the anonymous hub partition, because the Gateway
bypasses `/Payments` and nothing else counts it. Sales also registers a policy of its own beside the
framework's, through `AddQuoteRateLimiting` (`MMCA.Store.Sales.Service/Program.cs:98`): a per-IP window
for the anonymous bag quote, so busy checkouts never spend the shared `auth-ip` bucket (`:96-97`). ADR-019
records it as the one consumer-registered policy (`019-rate-limiting.md:46-52`).

### Where the three controls meet

This is the connective tissue, and it is worth stating plainly. The global limiter protects *throughput*:
per principal for an authenticated caller, per client address for an anonymous one, at limits sized for
ordinary use, with infrastructure exempt and the hub paths on a window of their own. The `"auth-ip"`
policy covers the credential endpoints at the HTTP edge at a tenth of that rate, keyed per *source*, and
catches the one-guess-per-account spray that no per-account counter can see. The login-protection service
covers the same surface one level in, keyed per *submitted identity and network* for lockout, with an
account-wide ceiling behind it, and per *IP* for signup, and catches the many-guesses-at-one-account run
the per-source window would not reach on its own. Anonymous read abuse, meanwhile, is absorbed by output
caching as well as the anonymous window. Four mechanisms, one edge: each one is keyed
on, or sized for, something the others are not.

Both real apps adopt the second layer through one shared base rather than wiring it per app. The
check-before, increment-on-failure, reset-on-success sequence around login and the registration check
around sign-up lives in `AuthenticationServiceBase<TUser>`, split across partial files under
`Source/Core/MMCA.Common.Application/Auth/`: `AuthenticationServiceBase.Login.cs` calls
`CheckLockoutAsync` (`:46`), `IncrementFailedAttemptsAsync` (`:73`, `:83`) and `ResetFailedAttemptsAsync`
(`:144`), `AuthenticationServiceBase.SignInGates.cs` increments once more (`:79`), and
`AuthenticationServiceBase.Registration.cs` calls `CheckRegistrationRateLimitAsync` (`:41`) and
`IncrementRegistrationCountAsync` (`:104`), every one passing the client's IP. The ADC and Store
`AuthenticationService` are sealed subclasses that take `ILoginProtectionService` as a constructor
parameter (ADC `AuthenticationService.cs:57`, Store `:30`) and forward it to the base constructor (ADC
`:66`, Store `:37`). The login and registration workflow, and every protection call in it, lives once in
the base.

Six framework call sites sit outside it, and each passes no client address, so it counts in the
account's unknown-network bucket and the account scope (`LoginProtectionService.Lockout.cs:23-28`).
`ResetPasswordHandlerBase` takes `ILoginProtectionService` as a constructor dependency
(`Source/Core/MMCA.Common.Application/Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs:46`) and
calls `ResetFailedAttemptsAsync` once the new credential is persisted (`:122`), so a user who resets the
password because of a lockout is not left locked out by it. `ChangePasswordHandlerBase` takes it too
(`Source/Core/MMCA.Common.Application/Users/UseCases/ChangePassword/ChangePasswordHandlerBase.cs:60`) and
runs the whole sequence on its own key: `CheckLockoutAsync` before the current-password check (`:104`),
`IncrementFailedAttemptsAsync` on a wrong current password (`:112`) and `ResetFailedAttemptsAsync` on a
right one (`:117`). The counter is keyed per principal, `password-change:{userId}` (`:146-147`, rationale
at `:48-53`), so a signed-in session is not an unthrottled password oracle, and a change-password lockout
does not lock the owner out of sign-in. `AccountClaimService` runs the same check, increment and reset on
the email it claims
(`Source/Core/MMCA.Common.Application/Auth/EmailConfirmation/AccountClaimService.cs:39`, `:50`, `:89`). The
other three are the post-sign-in second-factor handlers under
`Source/Core/MMCA.Common.Application/Users/UseCases/TwoFactor/`:
`ConfirmTwoFactorEnrollmentHandlerBase` (`ConfirmTwoFactorEnrollmentHandlerBase.cs:78-93`),
`DisableTwoFactorHandlerBase` (`DisableTwoFactorHandlerBase.cs:57-84`) and
`RegenerateRecoveryCodesHandlerBase` (`RegenerateRecoveryCodesHandlerBase.cs:60-85`). Each runs the same
check, increment and reset sequence on one shared per-account key, `two-factor:{userId}`
(`TwoFactorAttemptKey.cs:20-21`), so a wrong code on any of them counts against one budget, kept apart
from both the sign-in counter and the change-password counter (`:10-14`). ADR-029 records the six
(`Website/docs-src/adr/029-authentication-brute-force-protection.md:17-19`, `:44-48`, the principal-keyed
two-factor uses at `:566`). Settings bind from the `"LoginProtection"` configuration section
(`LoginProtectionSettings.cs:12`).

They adopt the third the same way, and the redundancy in that is deliberate. ADC's Identity service
re-declares the attribute on both actions it overrides
(`MMCA.ADC.Identity.API/Controllers/AuthController.cs:55` on register and `:123` on login, the overrides
at `:60` and `:127`) and tunes the window from configuration through the `RateLimiting` section its
composed host binds (`MMCA.ADC.Identity.Service/Program.cs:110-113`, the comment recording that the host's
limiter carries `auth-ip`, tuned by `RateLimiting:AuthIpPermitLimit`). Store's Identity service binds the
same section through the same composed host, declares none, and so runs the framework default
(`MMCA.Store.Identity.Service/Program.cs:38`), and its `RegisterAsync` override re-declares the attribute
too (`MMCA.Store.Identity.API/Controllers/AuthController.cs:55`, the override at `:60`), with a doc
comment saying exactly what that line is for (`:42-52`): the attribute is inherited by an override, so
re-applying it is convention parity with ADC plus a regression pin, not a live hole being closed.

That an override keeps the policy anyway is asserted rather than taken on faith about framework
internals. `AuthControllerBaseRateLimitTests` pins both halves of it directly.
`EnableRateLimitingAttribute_IsDeclaredInherited`
(`MMCA.Common.API.Tests/Controllers/Auth/AuthControllerBaseRateLimitTests.cs:55-59`) reads
`AttributeUsage.Inherited` off the attribute type by reflection and requires it to be `true`, because
ADR-019 cites attribute inheritance as the reason a derived override keeps the per-IP policy.
`DerivedOverride_WithoutTheAttribute_StillCarriesTheAuthIpPolicy` (`:65-83`) then builds a derived
controller that overrides `RegisterAsync` without the attribute and asserts the policy still resolves
through `GetCustomAttributes(inherit: true)`. The test's own comment is careful about what that buys
(`:61-64`): it pins the mechanism, it does not bless a bare override. Applying the attribute on every
override stays the convention precisely because a dropped security attribute is invisible.

### The UI origin is its own edge, and the framework ships its kit

Every control above bounds traffic at an API host. The server-rendered Blazor UI host is the case none of
them reaches: it is a separate externally reachable origin on its own Container Apps FQDN, so the gateway's
edge limiter guards the gateway's own hostname and never sees a single request to the front door a browser
actually loads (ADR-124, `Website/docs-src/adr/124-blazor-circuit-ceiling-ui-edge.md:34-38`).

So that origin carries its own limiter. `AddUiRateLimiting`
(`Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs:196`) and
`UseUiRateLimiting` (`:250`) put a per-client-IP fixed window, chained with a replica-wide concurrency
ceiling, in front of the host, both rejecting with `429` (`:15-18`), and a fixed-window refusal carries
the same `Retry-After` header as the API hosts, through the same `RetryAfterRejection.WithRetryAfterHeader`
(`UiRateLimitingExtensions.cs:215`); the concurrency half defaults to 200
permits (`GlobalConcurrencyLimit`, `UiRateLimitingSettings.cs:77`). The Blazor circuit transport,
`/_blazor`, stays inside the per-IP window but out of the concurrency ceiling, because a circuit WebSocket
would hold its lease for the circuit's whole lifetime (`UiRateLimitingExtensions.cs:38-44`).

A page load there is also not a cheap request. Under the Interactive Auto render strategy the first render
is always a Server circuit, so every page load opens one, and each open circuit holds live render state
for as long as the connection lives, inside a container of 0.25 vCPU and 0.5 GiB
(`Source/Presentation/MMCA.Common.UI.Web/Hardening/BoundedCircuitHandler.cs:15-21`,
`BlazorCircuitLimitSettings.cs:27-28`). A rate limiter does not bound that: it bounds how fast requests
arrive, while a caller who opens circuits slowly enough to stay inside the window still accumulates them
(`BlazorCircuitLimitSettings.cs:10-13`). Neither do the `CircuitOptions` knobs
`DisconnectedCircuitMaxRetained` and `DisconnectedCircuitRetentionPeriod`, which bound only circuits that
have already dropped their connection and are being held for reconnect (`BlazorCircuitLimitSettings.cs:13-15`).
The settings type still tightens both, as defence in depth: 25 retained circuits (`:46`) for 60 seconds
(`:57`).

So the ceiling is on concurrency, and it is held by a `CircuitHandler`. `BoundedCircuitHandler`
(`BoundedCircuitHandler.cs:43-45`) counts opens and closes and refuses anything past `MaxActiveCircuits`,
default 200 per replica (`BlazorCircuitLimitSettings.cs:38`, derived from that container's memory and vCPU
at `:27-35`). It is registered as a singleton by `AddBoundedBlazorCircuits()` so one count spans the
replica: circuit handlers are resolved from each circuit's own scope, so a scoped registration would count
to one and cap nothing (`BoundedCircuitHandler.cs:32-34`). It runs last among the registered handlers,
`Order => int.MaxValue` (`:57-61`), so a refusal lands after cheaper handlers have done their work. The
count is race-safe by construction in both directions. The open path increments first and rolls back on
refusal (`:70-76`), because reading and then incrementing would let two simultaneous opens both take the
last free slot. The close path releases a permit only for a circuit the open path admitted, tracked in a
set keyed by reference (`:47`, added at `:83`, checked at `:92-98`), because the framework tears a refused
circuit down through the same close callback and that close would otherwise release a permit another
circuit holds (`:37-38`). Flooring the count at zero stays behind that as the last line of defence
(`:100-106`).

```csharp
// The real open path (MMCA.Common.UI.Web/Hardening/BoundedCircuitHandler.cs:64-85), logging elided.
public override Task OnCircuitOpenedAsync(Circuit circuit, CancellationToken cancellationToken)
{
    ArgumentNullException.ThrowIfNull(circuit);

    var ceiling = settings.Value.MaxActiveCircuits;

    // Increment first and roll back on refusal: reading then incrementing would let two
    // simultaneous opens both observe the last free slot and both take it.
    var active = Interlocked.Increment(ref _activeCircuits);
    if (active > ceiling)
    {
        Interlocked.Decrement(ref _activeCircuits);

        return Task.FromException(new InvalidOperationException(/* ...the ceiling, to the user... */));
    }

    _admitted[circuit] = 0;   // only an admitted circuit releases a permit on close
    return Task.CompletedTask;
}
```

The refusal is a thrown exception, and the type says in place that this is the one spot where the `Result`
pattern does not apply (`:24-29`): `CircuitHandler.OnCircuitOpenedAsync` returns `Task` and has no
"refuse" return value, so a faulted task is the only way to stop a circuit from starting (`:78-80`), and
the contract belongs to the framework. Refusal is observable rather than silent, one Warning per refusal
naming the ceiling (`:111-114`).

Both halves are one framework kit in `MMCA.Common.UI.Web`, and both apps consume the same copy through the
composed UI host builder: each UI host calls `AddMmcaBlazorWebHost`
(`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:27`,
`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:30`) and `UseMmcaBlazorWebPipeline` (ADC `:120`,
`:122`, Store `:86`), which register `AddBoundedBlazorCircuits()` and `AddUiRateLimiting`
(`Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:95`, `:96`) and place
`UseUiRateLimiting()` in the pipeline (`:187`). ADR-124 records the decision as three layers from one
framework kit (`124-blazor-circuit-ceiling-ui-edge.md:61-62`). A limiter and a ceiling bound different
resources, so the kit keeps them as two settings types bound from two sections rather than folding the
concurrency bound into the limiter (`BlazorCircuitLimitSettings.cs:10-13`).

## Trade-offs, honestly

None of the three is a complete edge defence on its own, and the §11 review is explicit about the
boundaries.

- **Address keying for anonymous traffic is only as good as the address.** The global limiter can key a
  principal only when there is one, so anonymous traffic falls back to the client address, and that
  address is wrong in two common topologies. Behind a gateway every request arrives from the gateway, so
  the window must be off at the service (`RateLimitingSettings.cs:116-119`) and the gateway's per-visitor
  window carries anonymous metering instead, which is how both apps run. Behind a server-rendered UI host
  every visitor arrives from the UI host, so the window counts them as one client unless the host shares
  `TrustedCallerSecret` (`:130-141`, `WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:103-121`).
  Neither mistake fails loudly; one throttles real visitors together, the other meters nothing.
- **The limiter's placement is load-bearing.** Per-user partitioning depends on the authenticated
  principal already being populated when the limiter runs
  (`WebApplicationBuilderExtensions.RateLimiting.cs:134`, `:139-140`). Move the limiter relative to
  authentication in the pipeline and the partition sees a different or empty principal, which drops an
  authenticated caller into the anonymous partition. The gRPC exemption has the same property in the other
  direction: it reads the routed endpoint, so it depends on running after `UseRouting` (`:65-66`). This is
  a config-order trap, not a code bug.
- **Attribute-shaped protection fails silently when it goes missing.** The per-IP throttle is applied by
  an attribute, so dropping it breaks nothing loudly: the endpoint simply stops being throttled and the
  app keeps serving traffic. A host missing the attribute has no spray protection beyond the browsing
  window while every build and analyzer stays green, which is why
  `AuthControllerBaseRateLimitTests` asserts the attribute's presence on login and register and its
  deliberate absence on refresh and session end, directly
  (`MMCA.Common.API.Tests/Controllers/Auth/AuthControllerBaseRateLimitTests.cs:15-21` for the reasoning,
  `:24-34` and `:42-49` for the assertions), and sibling tests pin it on eight of the other eleven
  anonymous credential actions (`PasswordResetAuthControllerBaseTests.cs:132`,
  `EmailConfirmationControllerBaseTests.cs:132`, `OAuthControllerBaseOidcTests.cs:188` and `:202`,
  `MMCA.Common.Passkeys.Tests/PasskeysControllerBaseTests.cs:389-390`). The machine-client token and the
  two sign-in-link actions carry the attribute with no test asserting it, so for those three the gap this
  bullet describes is open. A security control that is invisible when
  it is missing needs a test whose only job is to notice.
- **The per-IP auth throttle is coarse and deliberately loose.** Shared NAT, proxies and Blazor Server
  circuits put many users behind one IP, which is exactly why the default is 30 a minute rather than 10
  (`WebApplicationBuilderExtensions.RateLimiting.cs:390-397`), and an IP it cannot read is not limited at
  all (`:331-332`). It covers the thirteen anonymous credential actions the seven framework bases carry,
  and deliberately not refresh. Keying IPv6 by its /64 closes the cheapest rotation, but it raises the cost
  of spray from one source; it does not stop an attacker rotating across many networks.
- **Account lockout is still a denial-of-service lever, narrowed.** A lockout tripped from one network
  never refuses another (`LoginProtectionService.Lockout.cs:14-18`), so an attacker who knows an address
  cannot lock its owner out from elsewhere by failing five logins. The account-wide ceiling still can: 50
  failures from any mix of networks lock the account everywhere (`LoginProtectionSettings.cs:22-30`). That
  is why the control is exponential backoff with a short cap (default 300s, `LoginProtectionSettings.cs:36`)
  plus a `429` whose `Retry-After` header names the time left
  (`LoginProtectionService.Lockout.cs:70-74`, `ApiControllerBase.cs:89-111`), not a hard permanent block.
  It bounds the harm to a brief self-healing lockout, an accepted availability-for-security trade.
- **Shared state weakens under scale-out unless it is shared, and for the limiter that is opt-in.** In
  memory mode the login-protection counters are per replica and evaporate on restart, so a multi-replica
  deployment that did not wire Redis does not aggregate an attacker hitting different replicas; the
  answer there is to wire it once scaled out, which both apps do. The limiter's in-process counters have
  the same shape: across N replicas the effective ceiling is roughly N times the configured limit. The
  framework ships a way out for every partition, the shared Redis counter behind `Distributed = true`
  (`RateLimitingSettings.cs:60-69`), but it defaults to `false`. ADC turns it on for its four services in
  production (`MMCA.ADC/infra/main.bicep:2762`); Store does not, so there the ceiling is N times the limit.
  ADR-019 calls the trade-off narrowed rather than removed (`Website/docs-src/adr/019-rate-limiting.md:377`).
- **Login protection degrades through an outage rather than failing open, until both stores fail.** A
  lockout is recorded in the counter store as well as the cache, and the check honors either, so a cache
  outage does not lift a lockout (`LoginProtectionService.cs:26-34`, `LoginProtectionService.Lockout.cs:159-163`).
  On a Redis fault the counter store counts in this process, so the limits keep applying per replica.
  Only when the counter store fails as well does a lockout check answer success, with a Warning log
  (`Lockout.cs:166-180`, `LoginProtectionService.cs:165-167`), and a registration check fails open on a
  counter-store fault (`LoginProtectionService.cs:90-94`). Refusing every sign-in for an outage's length is
  the worse failure. ADR-029 records the decision (Revised 2026-12-06,
  `029-authentication-brute-force-protection.md:44-48`).
- **Turning the shared counter on can silently do nothing.** Setting `Distributed = true` in a host with
  no `IConnectionMultiplexer` registered degrades to the in-memory limiter rather than failing startup
  (`WebApplicationBuilderExtensions.RateLimiting.cs:275-277`, documented at `RateLimitingSettings.cs:60-69`),
  and the Redis limiter itself fails open on a Redis fault for every capacity window, granting the lease
  and warning at most once per window, with an outage circuit so later requests take that answer at once
  (`RedisFixedWindowRateLimiter.cs:41-46`). Both are the right posture for a backstop that must never
  become an outage, and both mean a misconfiguration here looks exactly like success. `auth-ip` and `mcp`
  are the exception: they keep counting per replica through the fault
  (`WebApplicationBuilderExtensions.RateLimiting.cs:234-239`).
- **The shared counter can overshoot slightly, by decision.** The Redis limiter increments and then
  compares, so it is not transactional with the permit decision, and a burst arriving in the same instant
  can pass a few requests over the limit; one round trip per request is the accepted price
  (`RedisFixedWindowRateLimiter.cs:37-39`).
- **The per-IP registration throttle is coarse and fail-open.** Shared NAT or proxy IPs throttle innocents
  together, per-attacker IP rotation across networks evades it, and a missing IP is a deliberate no-op
  (`LoginProtectionService.cs:79-82`). Its `Retry-After` is the full window rather than the time left,
  because the counter store exposes no remaining lifetime (`:96-98`). It raises the cost of bulk signup; it
  does not stop a determined distributed attacker.
- **The defaults are deployment-agnostic.** 300 requests per minute per user, and per anonymous address,
  is a coarse backstop, not a tuned SLO. A service with heavier legitimate per-user traffic must raise
  `GlobalPermitLimit`, a service behind a gateway must set `AnonymousPermitLimit` to 0, a host with real
  client IPs can tighten `AuthIpPermitLimit` (every ADC and Store service binds the whole `RateLimiting`
  section to configuration), and a stricter endpoint must opt into a named policy. Those knobs have a
  `"RateLimiting"` section to live in (`RateLimitingSettings.cs:21-147`), which makes tuning a deployment
  concern rather than a recompile, but reaching the section at all takes the `IConfiguration` overload
  (`WebApplicationBuilderExtensions.RateLimiting.cs:413-425`), which the composed service host calls
  for every ADC and Store service.

None of these argue against the layering. They are the edges of what each control is for: a request cap
protects throughput it can attribute, a per-source window protects anonymous credential submission, a
pre-auth service protects the account being guessed, and together they cover what none of them covers
alone.

## Apply this even without MMCA

The shape ports to any ASP.NET Core service, with or without this framework:

1. **Pick the partition key before you pick the limit.** "300 a minute" is meaningless until you answer
   "per what." Key a signed-in caller on a claim that is unique per account (a display name is not), and
   an anonymous one on the client address, masking IPv6 to its /64 so rotating the low bits buys nothing.
   Then check the address is really the client's: behind a gateway or a server-rendered UI host it is
   not, and the window must move to the edge or trust a forwarded visitor only from a caller that proves
   who it is.
2. **Exempt infrastructure traffic explicitly, on something the caller cannot set.** Health and liveness
   probes, JWKS and OIDC discovery, and inter-service RPC are legitimately high-frequency, and a limiter
   that throttles a probe causes the outage it was meant to prevent. Key the exemption on the routed
   endpoint rather than on a request header: a header is caller-supplied, so an exemption keyed on one is
   an exemption anybody can claim. Exempt from the general cap does not mean unbounded: give a public
   document its own generous per-IP window.
3. **Do not pretend one window fits the whole anonymous surface.** A window sized for browsing is far
   too loose for credentials, and one sized for credentials would throttle browsing. Name the gap and
   cover the credential endpoints with controls shaped to the threats that live there. Where an anonymous
   route is expensive and nothing upstream counts it, a real-time hub negotiate being the usual case,
   meter it in a window of its own.
4. **Key brute-force protection on the submitted identity and the network, not the principal.** At login
   there is no principal. Lock the account on the network the failures came from, so knowing someone's
   address is not enough to lock them out, and keep a much higher account-wide ceiling for guessing spread
   across many networks.
5. **Count the attempts a per-account counter cannot see.** One password against a thousand addresses
   reads as one failure per account and trips nothing. A tight per-source window over the credential
   endpoints is the control for that, and it belongs on the shared base class so an endpoint
   has to opt *out* rather than opt in. Then test that the attribute is still there: a dropped
   security attribute breaks no behaviour a human would notice.
6. **Prefer backoff to a hard block, and TTL to a table.** Exponential backoff frustrates automated
   guessing while a legitimate user's brief lockout self-heals, and state with a lifetime means a lockout's
   natural end is its expiry, not a row you have to clean up. Count atomically, and record the lockout
   somewhere that survives the cache going away.
7. **Bound concurrency separately from arrival rate.** A rate limiter caps how fast requests come in; it
   says nothing about how much state stays resident. Where a request opens something that lives on (a
   server-rendered circuit, a long-lived connection, a session), cap the number held at once, in the host
   that holds them.

The takeaway: **a request cap, a per-source credential throttle and a brute-force guard are not three
flavors of the same control. The cap protects throughput, per principal or per address, at limits sized
for ordinary use; the throttle protects the credential endpoints at a rate sized for credentials; the
guard protects the individual account neither of them counts. Draw the lines where each key and each
limit runs out, put the right control on each side, and the whole edge is covered with no single
mechanism pretending to do a job it structurally cannot.**

---

**What we covered:** why "turn on rate limiting" is not one decision but three (who, by what key, what is
exempt), how MMCA.Common's global limiter (`AddCommonRateLimiting`) caps authenticated traffic per
principal subject-first and anonymous traffic per client address at a browsing-sized 300 a minute, with
infrastructure exempt, the hub paths on their own window, a trusted UI host counted per visitor and the
window switched off behind a gateway, why a browsing-sized window leaves the credential endpoints
under-protected, how `ILoginProtectionService` closes part of that gap with an exponential-backoff lockout
counted per account and network with an account-wide ceiling, plus a per-IP registration throttle, keyed
on the submitted identity rather than a principal, how the `"auth-ip"` per-source window closes the rest
by catching password spray that no per-account counter can see and is attached by default to thirteen
anonymous credential actions on seven framework controller bases rather than left to each app to
remember, what the settings layer adds on top (a bound `"RateLimiting"` section, the anonymous and
hub-path controls, a `wellknown` window for discovery documents, a selectable sliding window, and an
opt-in shared Redis counter for every partition, which ADC's services turn on in production), why the UI
origin is its own edge with a framework kit of its own (a per-IP window chained with a concurrency
ceiling, plus a circuit ceiling), and the honest boundaries in all three: address-dependence, config
order, silently-droppable attributes, shared-IP coarseness, the narrowed DoS-on-the-user lever, state
under scale-out, and how login protection degrades through a cache or Redis outage.

**Next in the series:** Aspire, the one command that brings up the whole distributed stack locally.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the ADRs behind this pattern, or
`dotnet add package MMCA.Common.API` and try it.*
- ⭐ Repo: `https://github.com/ivanball/MMCA.Common`
- 📄 ADR-019 (rate limiting), ADR-029 (brute-force protection) and ADR-124 (the UI-origin circuit
  ceiling): `Website/docs-src/adr/` in the docs site.

*Tags: .NET, C Sharp, Security, Web API, Software Architecture*

*Notes: re-verified 2026-12-11 against MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:14`; ADC, Store and
Helpdesk pin 1.344.0). Every anchor below was read from source in this run unless marked "carried".
Structural change this run: the global limiter meters anonymous traffic per client address at
`AnonymousPermitLimit` (default 300, null or 0 off; STRIDE-D-001), so the "authenticated-only, anonymous
exempt" premise was replaced in the subtitle, cold open, Why it matters, layer one, the snippet, layer
three, Where the three controls meet, the trade-offs, Apply this and the recap; the title still holds and
is unchanged. Layer one: `WebApplicationBuilderExtensions.RateLimiting.cs` (490 lines) `RateLimitPolicyAuthIp`
`:30` (docs `:22-29`), `RateLimitPolicyMcp` `:39` (docs `:32-37`), `RateLimitPolicyWellKnown` `:53` (docs
`:41-52`), bypass remark `:58-72` (SEC-Common-44 `:61`, after `UseRouting` `:65-66`), `IsRateLimitBypassed`
`:73-77`, `GrpcServerMetadataNamespace` `:84`, `IsGrpcEndpoint` `:92-111`, subject-first doc `:113-116`,
`GlobalRateLimitPartition` `:127-152` (`__infra` `:131`, `IsAuthenticated` `:134`, `AnonymousPartition` `:136`,
key chain `:139-142` with `ClientAddressKey.For` at `:141`, factory `:144-151`, `"global"` `:147`),
`McpRateLimitPartition` `:164-172` (`"mcp"` `:168`, counts locally `:172`, rationale `:160-161`),
`CreateLimitedPartition` `:192-213` and `:241-301` (`countLocallyOnRedisFault` doc `:234-239`, Redis branch
`:252-278`, no-multiplexer comment `:275-277`, sliding `:280-290`, `RemainingWindowFixedWindowRateLimiter`
`:292-300`), `AuthIpRateLimitPartition` remarks `:307-312`, settings overload `:326-341` (`ClientAddressKey`
`:329`, `__unknown-ip` `:331-332`, factory `:333-340`, `"auth-ip"` `:336`, counts locally `:340`),
`WellKnownRateLimitPartition` `:349-363` (`"wellknown"` `:358`), `authIpPermitLimit` doc `:390-397` (43K
`:394-396`), permit-count overload `:398-403`, `IConfiguration` overload `:413-425` (`ValidateOnStart`
`:420`), settings overload `:436-479` (`AddRateLimiter` `:444`, 429 `:446`, Retry-After comment `:448-451`,
wired `:452`, `GlobalLimiter` `:454-455`, `mcp` `:459`, forwarded-headers comment `:461-468`, `auth-ip`
`:469-471`, `wellknown` `:473-477`). `WebApplicationBuilderExtensions.AnonymousRateLimiting.cs`: prefix doc
`:18-22`, remarks `:33-52` (forged header `:39-40`, unattributable `:49-51`), `AnonymousPartition` `:53-83`
(`"anonymous-hub"` `:59`, `"hub"` `:60`, off `:67-70`, `__unknown-ip` `:73-74`, `"anonymous"` `:78`),
`AnonymousClientAddress` `:103-121`, `IsTrustedAnonymousCaller` `:133-148`, `IsAnonymousHubRequest`
`:158-168`. `RateLimitingSettings.cs` `:21`, `:24`, `:28`, `:43`, `:49`, `:58`, `Distributed` doc `:60-69`
(property `:69`), hub rationale `:71-88` (gateway-off note `:78-79`, authenticated `:86`), `HubPathPrefixes`
`:89`, `AnonymousHubPermitLimit` `:97`, `WellKnownPermitLimit` `:99-107`, `AnonymousPermitLimit` `:109-128`
(gateway note `:116-119`), `TrustedCallerSecret` `:130-141`, header name `:147`. `Source/Build/RateLimiting/`:
`ClientAddressKey.cs` rationale `:13-18`, `For` `:42-65`; `RetryAfterRejection.cs` `Format` `:45-48`,
`WithRetryAfterHeader` `:60` (it also redirects a refused top-level OAuth navigation, `:69-74`, not covered).
`RedisFixedWindowRateLimiter.cs` scopes doc `:13-17`, Lua `:34-37`, overshoot `:37-39`, fail-open and outage
circuit `:41-46`, class `:55`. Carried (not re-read): `RateLimitAlgorithm.cs:15,22`. Layer two:
`ILoginProtectionService.cs:23`; `DependencyInjection.cs` `:60`, `:183`; `LoginProtectionService.cs` two
stores `:14-16`, outage doc `:26-34`, retry doc `:35-42`, class `:44`, `CheckRegistrationRateLimitAsync`
`:77` (no-IP `:79-82`, outage `:90-94`, 429 with full-window `RetryAfter` `:96-107`),
`IncrementRegistrationCountAsync` `:111` (no-IP `:113-116`, fixed window `:118-124`), key doc `:132-144`,
`RegistrationKey` `:145`, `IpKeySegment` `:147-148`, outage log `:165-167`; `LoginProtectionService.Lockout.cs`
scopes doc `:11-30`, class `:31`, `[Obsolete]` overloads `:39-41`, `:79-81`, `:105-107`, `CheckLockoutAsync`
`:45` (order `:47-58`, error `:70-74`), `IncrementFailedAttemptsAsync` `:85` (`:87-88`),
`ResetFailedAttemptsAsync` `:111`, shared-store read `:142-145`, marker fallback `:159-163`,
`IsMarkedLockedOutAsync` `:166-180`, `RemainingLockout` `:187-196`, `RecordFailureAsync` `:206-228` (atomic
fixed window `:208-215`), `LockAsync` `:230-261` (clamp comment `:234-237`, backoff `:238`, marker
`:241-245`, flag `:246`, until `:247-251`, Warning and metric `:253-260`), `ResetScopeAsync` `:264-278`,
`NetworkScope` doc `:280-284` and body `:285-297`, `AccountScope` `:300-310`, `NetworkKeySegment` doc
`:312-317`, body `:318-344`; `LoginProtectionSettings.cs` `:12`, `:20`, `:22-30` (per-account `:30`), `:36`,
`:43`, `:49`, `:55`; `EmailIdentity.cs` `:16-22`, `:25-26`, `:36-45` (carried from the audit);
`ErrorHttpMapping.cs:33`; `ApiControllerBase.cs:89-111`. Call sites: `AuthenticationServiceBase.Login.cs`
`:46`, `:73`, `:83`, `:144`; `AuthenticationServiceBase.SignInGates.cs:79`;
`AuthenticationServiceBase.Registration.cs` `:41`, `:104`; `AccountClaimService.cs` `:39`, `:50`, `:89`;
`ResetPasswordHandlerBase.cs` `:46` (carried), `:122`; `ChangePasswordHandlerBase.cs` `:104`, `:112`, `:117`
(`:60`, key `:146-147`, doc `:48-53` carried from the audit); two-factor handlers Confirm `:78-93`, Disable
`:57-84`, Regenerate `:60-85` and `TwoFactorAttemptKey.cs` `:10-14`, `:20-21` (carried from the audit); ADC
`AuthenticationService.cs` `:57`, `:66`; Store `:30`, `:37`. Layer three: `AuthControllerBase.cs` docs
`:27-35`, `:36-42`, `:43-48`, login `:79` (action `:83`), register `:104` (action `:110`), refresh `:165`
(block `:165-170`, action `:171`); `PasswordResetAuthControllerBase.cs` `:83`, `:107`;
`EmailConfirmationControllerBase.cs` `:88`, `:116`; `MachineTokenControllerBase.cs:48`;
`OAuthControllerBase.cs` `:178`, `:316`; `PasskeysControllerBase.cs` `:240`, `:265`;
`SignInLinkControllerBase.cs` `:89`, `:117`; ADC `AuthController.cs` `:55`/`:60`, `:123`/`:127`; Store
`AuthController.cs` `:55`/`:60`, doc `:42-52` (carried); `AuthControllerBaseRateLimitTests.cs` `:15-21`,
`:24-34`, `:42-49`, `:55-59`, `:61-64`, `:65-83`; sibling pins `PasswordResetAuthControllerBaseTests.cs:132`,
`EmailConfirmationControllerBaseTests.cs:132`, `OAuthControllerBaseOidcTests.cs:188`, `:202`,
`PasskeysControllerBaseTests.cs:389-390`; machine token and the two sign-in-link actions unpinned; ADC and
Store `EmailConfirmationController.cs:32`/`:33` carried. Hosts: `AddMmcaServiceHost` ADC Identity `:76`,
Conference `:88`, Engagement `:59`, Notification `:58`, Store Catalog `:33`, Identity `:38`, Sales `:52`;
`ServiceHostBuilderExtensions.cs` `:110`, `:91` (carried); ADC Identity `Program.cs:110-113`; Notification
`appsettings.json:54-56` (rationale `:45-53`); Store Sales `appsettings.json:100-102` (rationale `:93-99`),
`Program.cs:98` (comment `:96-97`); ADC `main.bicep` Distributed `:2762`, `:3050`, `:3208`, `:3387`,
`AnonymousPermitLimit=0` `:2769`, `:3052`, `:3210`, `:3389`, apps `:2658`, `:2967`, `:3134`, `:3300` (carried
from the audit), AuthIp 1200 `:2913` (rationale `:2902-2910`), registrations 500 `:2914`; Store `main.bicep`
`AnonymousPermitLimit=0` `:2194`, Gateway keys `:2989`, `:2995`, `:3118`. UI edge: `UiRateLimitingExtensions.cs`
summary `:15-18`, `/_blazor` `:38-44`, `AddUiRateLimiting` `:196`, Retry-After `:215`, `UseUiRateLimiting`
`:250`; `UiRateLimitingSettings.cs:77`; ADC UI `Program.cs` `:27`, `:120`, `:122`, Store UI `:30`, `:86` and
`BlazorWebHostExtensions.cs` `:95`, `:96`, `:187` (carried from the audit); `BoundedCircuitHandler.cs` and
`BlazorCircuitLimitSettings.cs` anchors carried (ADR-124 `:45-58` cites the same lines). ADRs: ADR-019
Status through 2026-12-08 (`:53-62`; `auth-ip` distributed `:56-59`), quote-ip `:46-52`, Decision item 3
`:111-161` (deliberate difference `:155-161`), Revision 2026-08-18 from `:324` (narrowed `:377`), Revision
2026-10-01 from `:458`, Revision 2026-12-06 from `:839`. ADR-029 Status through 2026-12-08 (`:39-50`;
reset-password `:17-19`, 2026-12-06 counters and sixth call site `:44-48`), two-factor principal key `:566`,
Revision 2026-12-06 from `:645`. ADR-124 Status through 2026-12-08 (`:22-29`), separate origin `:34-38`,
Decision `:61-62`. Source and ADR drift noted, not edited (the article follows the code):
`AuthControllerBase.cs:33` still says the global limiter no-ops for anonymous traffic; the forwarded-headers
comment `WebApplicationBuilderExtensions.RateLimiting.cs:465-466` still says the `auth-ip` no-IP rule
mirrors the global limiter's fail-open posture; `RedisFixedWindowRateLimiter.cs:13-17` omits the
`"anonymous"` scope and `:49` says counting locally is `auth-ip` only, while `mcp` also counts locally
(`RateLimiting.cs:172`); ADR-019's Decision (`:96`) still says the global limiter exempts anonymous
traffic, and no ADR records `AnonymousPermitLimit` (STRIDE-D-001) or the two-scope lockout (STRIDE-D-002).
Earlier ledgers (2026-10-02 through 2026-11-25) are superseded by this re-verification.*

- Full series index: https://ivanball.github.io/writing.html
