# Cross-service auth without a shared secret: JWKS discovery

> Series: MMCA.Common · Article #16 · Pillar P3 · Group G08 · Rubric §11 · ADR-004 · ADR-007 · ADR-122 · ADR-149 ·
> Status: grounded in `Website/docs-src/adr/004-authentication-dual-fetch.md`,
> `Website/docs-src/adr/007-grpc-extraction.md` (the typed-client and federated-auth bullets),
> `Website/docs-src/adr/122-dev-only-relaxations-fail-closed.md`,
> `Website/docs-src/adr/149-crypto-agility-for-token-signing.md`, `MMCA.Common/AGENTS.md` (the
> microservices extraction section), and `Website/docs-src/onboarding/group-08-auth.md`. No em dashes.

**Subtitle:** When you split a monolith into services, the easy answer is to copy the JWT signing
secret into every validator. That is also the answer that turns one leaked key into a system-wide
breach. Here is the asymmetric boundary that fixes it.

---

You have a monolith that mints its own JWTs. One process signs the token, the same process validates
it, and the signing key is a symmetric secret (HS256). This is fine. The signer and the validator are
the same code, so the shared secret is not really shared with anyone.

Then you extract a module into its own service. Now the Orders service needs to validate a token that
the Identity service minted. The obvious move is to copy the HS256 secret into the Orders service
config so it can validate. Then into the Catalog service. Then into the gateway. Then into the
notification worker.

Stop and look at what just happened. With a symmetric secret, **the key that validates a token is the
same key that mints one.** Every service that can check a token can also forge one. You have taken a
single high-value secret and replicated it across every deployment unit, log scrape, and environment
variable in the fleet. The blast radius of one leak is now "the entire system can be impersonated."

## Why it matters

Symmetric signing couples trust to secret distribution. The more services you have, the more copies of
the forge-anything key exist, and the more places it can leak: a misconfigured config map, a debug log
that dumped the environment, a developer laptop, a third-party APM that captured an env var. You cannot
rotate it without a coordinated flag day across every service at once, because they all share it.

The correct model for distributed token validation is **asymmetric**: the issuer signs with a private
key it never shares, and every other service validates with the matching public key. A public key is
public. It cannot mint tokens. Leaking it is a non-event. That is the property you want for a boundary that
many services depend on.

The problem is that "just switch to RS256" is not the whole story. The validators still need to *get*
the public key, keep getting it as it rotates, and refuse to be tricked into validating the wrong way.
That is what MMCA.Common's JWKS layer is built to handle.

## The MMCA answer: publish the public half as a JWKS document

The framework's token service signs with one of four algorithms, selected by the concrete
`JwtSettings.SigningAlgorithm`, which defaults to `RS256`:

- **Monolith mode: HS256** (symmetric HMAC-SHA256). One process signs and validates with a shared
  Base64 secret. A shared secret inside one process is not actually shared, so this is correct here.
- **Microservice mode: RS256, PS256 or ES384** (asymmetric). RS256 (the default) and PS256 (RSA-PSS)
  read an RSA key pair; ES384 reads an ECDSA key on P-384. The issuer signs with its private key;
  other services validate with the matching public key and hold no secret at all. Every asymmetric
  validator accepts all three, because the algorithm belongs to the key, not to the validator.

The join point that makes asymmetric signing work across services is **JWKS** (JSON Web Key Set). In
MMCA.Common, `IJwksProvider` (in `MMCA.Common.Infrastructure`, implemented by `RsaJwksProvider`)
materializes a `JsonWebKeySet` from PEM-encoded **public** keys: the current key first (RSA, or the
P-384 EC key when the signing algorithm is ES384), then every `Jwks:AdditionalKeys` entry, each JWK
carrying its own `alg`. Critically, it exports only the public parameters: the private key never
leaves the issuer. The set is built lazily on the first request, and
only a successful result is cached: the `Lazy<JsonWebKeySet>` is created with
`LazyThreadSafetyMode.PublicationOnly`, so one transient failure reading the PEM is retried on the next
call rather than cached for the life of the process.

The API layer's `JwksEndpointExtensions` serves that key set at the standard discovery path,
`/.well-known/jwks.json`. A downstream service points its `JwtBearer` handler at that URL and the
ASP.NET Core JWKS machinery fetches the issuer's public keys, validates incoming tokens against
them, and refreshes the key set on its own schedule. The Identity service holds the one private key;
every validator holds nothing.

```csharp
// Issuer side (Identity API): RsaJwksProvider exposes ONLY the public key.
// Served at GET /.well-known/jwks.json by JwksEndpointExtensions.
JsonWebKeySet GetJsonWebKeySet();   // public parameters only; private key never leaves

// Validator side (any extracted service): JwtBearer fetches the issuer's JWKS URL
// (through the gateway under the local AppHost, Identity's internal ingress when deployed)
// and validates RS256, PS256 or ES384 tokens against the public keys.
// The validator holds NO secret. A leaked public key cannot mint tokens.
```

(Source: `RsaJwksProvider.cs`, `IJwksProvider.cs`, and the JWKS notes in `MMCA.Common/AGENTS.md`'s
microservices extraction section.)

## Discovery, and the graceful empty set

Discovery has two halves, and ADR-004 names both. On the issuer, when JWKS publishing is disabled (the
default for a monolith) or no key is configured, `RsaJwksProvider` returns an **empty key set** rather
than throwing. The well-known endpoints are mapped centrally for every host, so the endpoint stays a
valid, pollable URL instead of erroring. A monolith that never turns JWKS on still answers
`/.well-known/jwks.json` with an empty document, so flipping a service into extracted mode does not
require standing up new endpoints, and only the real issuer advertises a key.

On the validator, the question is which URL to fetch from, and the answer depends on where the host
runs. Under the local Aspire AppHost, `WithJwksDiscovery(identity, gateway)` sets each validator's
authority to the **gateway**'s HTTPS origin: the extracted REST services listen HTTP/2-only on
cleartext for h2c gRPC (ADR-012), so the default HTTP/1.1 `JwtBearer` backchannel cannot reach Identity
directly, while the gateway terminates TLS, speaks both protocols, and forwards `/.well-known/*` on to
Identity. When no gateway is passed, the helper falls back to Identity's own HTTPS endpoint. In the
deployed ADC and Store environments, the bicep templates point the authority straight at Identity's
internal-ingress URL, with no gateway hop. Either way the validator carries one authority value owned
by the host wiring and no key material, and `ValidIssuer` is deliberately left unpinned: the authority
need not be the token's `iss` origin (locally it is the gateway's HTTPS endpoint; when deployed it is
Identity's internal-ingress URL while the token's `iss` is the public gateway origin), so the issuer is
taken from the discovery document.

ADR-004's file name says "dual-fetch", but the framework's own doc comments give that name to a
different flow, so it is worth naming plainly: the shared login flow,
`AuthenticationServiceBase<TUser>.LoginAsync` in `MMCA.Common.Application`, does an **untracked**
read to validate credentials (so the adversarial majority of login traffic, the failed attempts, never
pays EF Core change-tracking cost), then a **tracked** re-fetch only on success. Refresh tokens live in
their own session rows, so the re-fetch is not about persisting them: it loads the instance the app's
`CreateAccessToken` hook mints from (apps reach linked aggregates and navigations through it), and the
second lookup turns a race that deleted the account between the two steps into a clean 404. The base's
own doc comment names it the "untracked-then-tracked dual-fetch", and the sign-in lookup itself is
the framework's (`UserEmailLookup`, over the app's `IEmailIdentifiedUser.Email`). The ADC and Store
Identity modules are thin sealed subclasses that supply the app-specific hooks (the claim set in
`CreateAccessToken`, the user factory, extra login gates, the post-registration side effect) and
re-label it "dual-fetch pattern" in the class doc comments of their `AuthenticationService`. It is shared framework login code, not a
per-app copy, but it is not part of ADR-004's cross-service validation design.

## JWT algorithm pinning: the attack you would otherwise ship

Switching to asymmetric keys opens a specific, classic attack, and the framework closes it explicitly.

Once the RSA **public** key is published (which is the entire point of JWKS), an attacker has it. If a
validator naively trusts the token's own `alg` header, the attacker can craft a token that claims
`alg: HS256` and sign it using the *public RSA key bytes as the HMAC secret*. A validator that reads
`alg` from the attacker-controlled header would happily verify it. This is the well-known algorithm-
confusion / key-substitution attack.

MMCA.Common's `TokenService` pins the algorithm. On the refresh path, `GetPrincipalFromExpiredToken`
deliberately skips lifetime validation (its job is to read claims out of an already-expired token, with
the relevant analyzer warning suppressed inline and justified) but it restricts `ValidAlgorithms`,
and re-checks the token's `alg` header, against the one list the issuer's key type accepts: RS256,
PS256 and ES384 for an asymmetric issuer, HS256 alone for an HMAC issuer, never both. An attacker
cannot substitute an HS256-signed token in place of a real asymmetric one. The same pin guards the
cross-service path: the JWKS-forwarded bearer handler (`AddForwardedJwtBearer`, used by extracted
services validating against the issuer's published keys) restricts `ValidAlgorithms` to the
asymmetric list `[RsaSha256, RsaSsaPssSha256, EcdsaSha384]`, so a token whose header claims `HS256`
is rejected on the discovery path too, not only in-process. The token service is also `IDisposable`
and owns its key material (RSA or ECDSA), releasing the native key handles on disposal.

The rule of thumb: never let the token tell you how to verify it. The validator decides the algorithm;
the token only supplies the signature.

## Key strength and rotation: a floor at start-up, two keys during a switch

Publishing a public key solves distribution. It does not by itself stop a host from starting with a
weak key, or let you change the key without signing everyone out. The framework handles both
(ADR-149).

**A key-size floor that fails start-up.** `JwtSettings.MinimumRsaKeySizeBits`
(`Jwt:MinimumRsaKeySizeBits`) defaults to 3072 and cannot be configured below 2048.
`JwtKeyStrengthValidator` measures the signing and validation keys against it, and an EC key must be
on P-384; `JwksKeyStrengthValidator` holds every published JWKS key, the additional ones included, to
the same floor. Outside Development a shortfall fails options validation and the host does not start;
in Development it logs one warning. An absent environment counts as not Development, so the floor is
enforced (an instance of the ADR-122 rule below).

**Rotation by `kid`.** Identity signs with the current key under `Jwks:KeyId`. `Jwks:AdditionalKeys`
publishes further public keys that are never used to sign, each with its own `KeyId`, an `Algorithm`
(RS256 by default) and its key material; options validation refuses a missing or repeated kid. The
provider publishes the current key first, so a validator that ignores `kid` still gets the signing
key, and the in-process validators and the refresh path accept the additional keys too. A token
signed by the outgoing key keeps validating until it expires, and a token signed after the switch
carries the new kid.

**Discovery follows the JWKS.** The OIDC discovery document's `id_token_signing_alg_values_supported`
is the distinct `alg` values of the published keys, current key first, falling back to RS256 only
when no provider or no key is configured. Because each JWK carries its own `alg`, a move to PS256 or
ES384 is a configuration change: stage the new key, keep the old one as an additional key, and the
new algorithm appears in discovery the moment it is published. Both well-known documents are served
with `Cache-Control: public, max-age=300`.

Both apps carry the wiring in their Bicep templates: a `jwksKeyId` parameter names the current kid
(`mmca-adc-2026-12` in ADC, `mmca-store-2026-12` in Store), and when a previous public key is
supplied the Identity app gets `Jwks__AdditionalKeys__0__*` under the previous kid together with
`Jwt__MinimumRsaKeySizeBits = 2048`, in the same condition, so the lowered floor cannot outlive the
older key it exists for. The cost is a window in which two keys are trusted (at most one
refresh-token lifetime, 7 days by default) and a manual step to end it: the overlap closes only when
an operator removes the previous key and redeploys.

## When there is no user: the opt-in service token

Everything above covers calls that carry a user. A typed gRPC client registered with
`AddTypedGrpcClient<TClient>` forwards the inbound user's bearer token through
`JwtForwardingClientInterceptor`, and the downstream service validates it against the issuer's
published keys like any other request. Some calls have no user to forward: a background processor, a
webhook, an anonymous request that fans out internally. For those, `MMCA.Common.Grpc` ships a service
token, and it is opt-in per client.

The calling host registers `AddServiceTokenClient(configuration)`, which binds and validates the
`Grpc:ServiceToken` section on start and registers `ServiceTokenProvider` as a singleton. That sends
nothing by itself: a client carries the token only after `.WithServiceToken()` is chained onto its
registration, which adds `ServiceTokenClientInterceptor` to that client alone. The interceptor attaches
`Bearer {serviceToken}` only when the ambient request has no user token, and never overwrites an
`Authorization` entry already on the call, so the user's token always wins.

The provider mints an HS256 token whose `sub` and `svc` claims name the calling service, with `iss`
and `aud` from settings, a fresh `jti`, and a five-minute default lifetime (validated to 2 through 60).
One token serves every outgoing call until its last 60 seconds:

```csharp
// Abridged from ServiceTokenProvider.GetToken (MMCA.Common.Grpc).
var cached = Volatile.Read(ref _cached);
if (IsFresh(cached, now)) { return cached.Value; }       // more than 60 s of lifetime left

lock (_gate)
{
    cached = _cached;                                     // another caller may have minted
    if (IsFresh(cached, now)) { return cached.Value; }
    var minted = Mint(now);                               // HS256, sub and svc = ServiceName
    Volatile.Write(ref _cached, minted);
    return minted.Value;
}
```

The receiving service opts in separately with `AddServiceTokenAuthentication`: a second JwtBearer
scheme that pins `ValidAlgorithms` to HS256, refuses a token without the `svc` claim, and is never the
default scheme. It registers two policies, and only an endpoint under one of them accepts the token.
`InternalCaller` takes an authenticated caller from either scheme, so a user token on the same call is
validated by the user scheme against the issuer's JWKS exactly as described above, and an edge that
admits both kinds of caller tells them apart with `IsServiceCaller()`. `ServiceCaller` evaluates the
service scheme alone, so an end-user token is refused there.

Both apps adopt it. In Store, the Sales service sends the token on its Customers client, and Identity
validates it on the Customers edge under `InternalCaller`. ADC runs four such edges: Engagement sends
its token to Identity's VerifiedUserLookup edge (`InternalCaller`, reached by the roster import, which
has no user) and to Notification's LiveChannelPush edge (`ServiceCaller`, reached only by the
live-channel publish drain), Identity sends its own to Engagement's TicketInvitation edge
(`ServiceCaller`, for the anonymous sign-in link request), and Notification sends its own to
Identity's Attendees edge (`InternalCaller`, because push delivery looks up recipients from an
internal command with no user).

## Trade-offs, honestly

The JWKS layer is the right model, but it is not free, and the rough edges are worth naming.

- **Two round trips on successful login.** The Identity service's login flow (the shared login
  dual-fetch above, not the JWKS layer itself) pays a tracked re-fetch, a second query on the success
  path. Failed logins (the adversarial majority) never reach that second query, though an unknown
  email still pays one real password-verification cost on purpose, so its timing matches a known
  account's.
  It is a deliberate trade, not an oversight.
- **A small race window between the two fetches.** A user could be deleted between the untracked
  validation and the tracked re-fetch. The re-fetch then returns NotFound, which is the correct
  outcome, so the window is acceptable rather than hidden.
- **Plain-HTTP metadata discovery is an explicit, auditable opt-out.** `AddForwardedJwtBearer`
  resolves `RequireHttpsMetadata` in three steps: explicit argument, then the
  `Authentication:JwtBearer:RequireHttpsMetadata` config key, then `true` everywhere except
  Development, and a resolved `false` outside Development logs one startup warning naming the key. The
  honest residual is that an operator can still set that key to `false`, and both production
  deployments do: ADC and Store validate against Identity's cleartext internal-ingress URL, so their
  bicep sets it explicitly with the justification written beside it. That is a reviewable line in a
  deployment template rather than a default nobody chose.
- **Every dev-only relaxation fails closed on an unknown environment.** The three-step resolution
  above is one instance of a framework-wide rule (ADR-122): a relaxation applies only when the host
  positively identifies itself as Development, and an unknown, absent, or unparseable environment
  gets the production posture. The case that rule exists for is easy to miss: design-time tooling, a
  directly-constructed test context, and a service collection assembled outside a host builder
  register no `IHostEnvironment` at all, so every gate has to decide what "unknown" means.

  Six gates take a nullable environment and answer "not Development" for null: EF sensitive-data
  logging, SMTP transport security, AI prompt and completion telemetry, the AI endpoint scheme (https
  only outside Development), webhook insecure targets, and the JWT and JWKS key-strength floor above.
  Three of them show the shape. `SensitiveDataLoggingGate.IsEnabled` lets EF Core render parameter values into logs only when the
  setting asks for it AND the environment reports Development, so a configuration file copied into a
  deployed host cannot put tokens and password hashes into the log sink on its own. SMTP transport
  security reads the `Smtp:EnableSsl` key first and otherwise enables TLS unless the environment is
  positively Development, and a deployed host that turns TLS off logs a startup warning. The AI
  package scans the service collection for a registered `IHostEnvironment` and keeps prompt and
  completion text out of telemetry when it finds none.

  The residuals are named in the ADR itself. `ASPNETCORE_ENVIRONMENT` is the trust root, so a host
  that misreports itself as Development gets every relaxation at once: the rule concentrates the risk
  on one value instead of removing it. The other Development-gated relaxations (the permissive dev
  CORS policy, the cookie `Secure` flag, HSTS and the CSP built from the same flag, the pseudo-locale,
  the design-time database skip, gRPC reflection, the Blazor exception-handler branch, the
  MiniProfiler results routes, the OpenAPI document) are plain `IsDevelopment()` checks, not
  fail-closed gates: most read an environment the host always supplies, and three (the view-as
  overlay cookie, the culture switcher offering the pseudo-locale, and the MiniProfiler results
  routes) read a nullable environment and treat null as not Development. One mapping carries a
  configuration escape: the OpenAPI document maps only in Development or when
  `OpenApi:ExposeOutsideDevelopment` is true (default false, `OpenApiEndpointExtensions.cs`), so
  Staging and Production answer 404 unless a host opts in, and that opt-in is a bare boolean that
  logs no startup warning (it exposes API description, not data). And the inventory is manual:
  nothing fails a build when a new environment-conditional branch skips the rule.
- **The invariants in this article fail the build.** Executable tests run the real registration code
  and read the produced options back: the forwarded bearer handler's `ValidAlgorithms` must stay
  the asymmetric list `[RsaSha256, RsaSsaPssSha256, EcdsaSha384]`, the `RequireHttpsMetadata` resolution above is asserted step by step (including the
  fail-fast on a cleartext authority with no opt-out), the permissive CORS policy must never support
  credentials while the credentialed one must never widen to any origin, and `RsaJwksProvider` must
  export only the public RSA parameters even when handed a private-key PEM. Beside them, a shared
  `AnonymousEndpointTestsBase` scans controllers and routable components by reflection and ships five
  facts: it fails on any `[AllowAnonymous]` outside an explicit allow-list, on a stale allow-list entry,
  on an empty scan, on an endpoint that declares neither `[Authorize]` nor `[AllowAnonymous]` (a
  stricter gate that is on by default, which a repo not yet ready opts out of explicitly; Common, ADC,
  Store and Helpdesk all keep it on), and on a stale entry in that second, undecorated allow-list. The
  framework's own allow-list holds 30 entries: twenty credential-exchange actions that cannot
  require a token because issuing one is what they do, or because the caller has no session yet
  (login, register, refresh, the token-only sign-out whose refresh token is the proof, the OAuth
  exchange, the four provider challenges for Google, GitHub,
  Apple and OIDC and the provider callback, OIDC home-realm discovery, forgot-password and
  reset-password, sending and confirming an email-confirmation link, sending and redeeming a sign-in
  link, beginning and completing a passkey sign-in, and the machine-client token endpoint), seven
  credential pages (the email-confirmation and sign-in-link landings among them), and three landing
  and outcome pages that render nothing depending on the caller. The scan matches `ControllerBase`, `RouteAttribute`
  and `AllowAnonymousAttribute` by full-name reflection, which keeps the shared test package free of
  ASP.NET references, and the bearer and CORS invariants run the real registration code and read the
  options back. Two residuals stay
  honest. Minimal-API endpoints opt out through an `.AllowAnonymous()` builder call, which is endpoint
  metadata rather than an attribute, so the JWKS and OIDC discovery endpoints themselves sit outside
  the scan's reach. And the anonymous-endpoint scan is only as complete as the suites that subclass it:
  each consuming repo owns its own allow-list. The framework's thesis is that a rule that matters
  should fail the build, and these rules do.
- **The service token is one shared secret, scoped to the edges that opt in.** It is HS256 over a
  single key that the callers and the receivers both hold, so any holder can mint a token naming any
  service, and the receiving scheme checks that the `svc` claim is present, not which service it
  names. What bounds it is the opt-in on both sides: the scheme is never the default, a plain
  `[Authorize]` endpoint still authenticates the user scheme alone, and only endpoints under
  `InternalCaller` or `ServiceCaller` accept it. Per-service keys
  or transport-level service identity are a deliberate non-goal for traffic that stays inside the
  Container Apps environment; the governance backlog names a service reachable from outside it, or a
  second team owning a service, as the condition to revisit that.

None of these are reasons to share a symmetric secret for user tokens across services. They are the
reasons to wire the asymmetric boundary deliberately, and to keep the one shared key opt-in and narrow.

## Apply this even without MMCA

The pattern ports to any stack with a JWT story:

1. **In a single process, symmetric (HS256) is fine.** Do not add asymmetric complexity you do not
   need. The signer and validator are the same code.
2. **The moment a second service validates tokens it did not mint, go asymmetric (RS256/ES256).** The
   issuer keeps the private key; everyone else gets the public key. A validator should never hold a key
   that can also forge.
3. **Publish the public key as a JWKS document at `/.well-known/jwks.json`** and let the standard
   `JwtBearer` discovery fetch and refresh it. Give each validator one authority value owned by the
   deployment wiring (a gateway origin or the issuer's internal address), so a topology change is a
   config edit rather than a key redistribution.
4. **Pin the algorithm on the validator.** Set the allowed algorithms explicitly and re-check the
   token's `alg` against your expectation. Never let the token's own header choose the verification
   method, or you have shipped the algorithm-confusion attack.
5. **Fall back gracefully.** Serve an empty key set rather than erroring when JWKS is off, so the same
   code path works in monolith and extracted modes.
6. **Rotate by `kid`, and enforce the key size at start-up.** Publish the outgoing public key beside
   the new one under its own kid until the last token it signed expires, give each JWK its own `alg`,
   derive the discovery algorithm list from the published keys, and refuse to start outside
   development with a key below your floor.

The takeaway: **the key that validates a token should never be the key that mints one.** Asymmetric
signing plus JWKS discovery is how you keep that true across a fleet, and it is the extraction point that makes
pulling a module out into its own service a config change rather than an auth rewrite.

---

**What we covered:** why a shared symmetric secret turns one leak into a system-wide forgery, how
asymmetric signing (RS256 by default, PS256 or ES384 by configuration) + a published JWKS document
lets extracted services validate against the issuer's public keys with no secret of their own, how
discovery (gateway-routed under the local AppHost, direct to Identity's internal ingress when
deployed) and the empty-key-set fallback keep the boundary stable, why algorithm pinning closes the
key-substitution attack that publishing a public key would otherwise open, how a start-up key-size
floor and `kid` rotation let the key change without signing anyone out, how the opt-in service token covers calls with no user while keeping its one shared key narrow,
and how ADR-122 makes every dev-only relaxation fail closed when the environment is unknown.

**Next in the series:** password hashing done right: PBKDF2-SHA512, 210,000 iterations, and timing-safe
comparison, the credential-at-rest half of the same security story.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the 2-minute ADR-004 behind this
pattern, or `dotnet add package MMCA.Common.API` and try it.*
- ⭐ Repo: `https://github.com/ivanball/MMCA.Common`
- 📄 ADR-004 (cross-service token validation via JWKS / OIDC discovery): `Website/docs-src/adr/004-authentication-dual-fetch.md` in the docs site.

*Tags: .NET, C Sharp, Software Architecture, Microservices, Authentication*

*Notes (2026-12-24: the two "dual-fetch pattern" citations dropped from the body; the lines are
`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs:22` and
`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs:21`.
Evidence audit, re-verified 2026-12-11 against MMCA.Common v1.344.0, `MMCA.Common/FACTS.md:14`;
run wf_8bed0277-173, user-approved): header gains ADR-149; one new section ("Key strength and rotation:
a floor at start-up, two keys during a switch") and an "Apply this" item 6; body claims corrected as
below. Common paths are under `MMCA.Common/Source/`.
(1) Algorithms: four values HS256 = 0, RS256 = 1 (default), PS256 = 2, ES384 = 3
`Core/MMCA.Common.Infrastructure/Auth/JwtSigningAlgorithm.cs:23-35` (every asymmetric validator accepts
all three `:12-14`); default `JwtSettings.cs:37`; EC key fields `:65`, `:72`. Asymmetric list
`Build/Auth/JwtAlgorithms.cs:25-30`, symmetric `:33`, clock skew `:22`.
(2) JWKS: `RsaJwksProvider.cs` class `:24`, `PublicationOnly` `:32`, current key then additional keys
`:59-66`, per-key `alg` `:88`, EC or RSA export `:71-89`. `JwksSettings.cs` `KeyId` `:47`,
`AdditionalKeys` `:81`, kid validation `:93-110`.
(3) Pins: `Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`
forwarded bearer `ValidAlgorithms = JwtAlgorithms.Asymmetric` `:110` (rationale `:104-109`), in-process
asymmetric `:247` (additional keys `:246`), HMAC `:261`. `TokenService.cs` `IDisposable` `:29`, owned
RSA or ECDsa keys `:40-43`, `Dispose` `:259-262`, per-key-type list `:90-93`,
`GetPrincipalFromExpiredToken` `:210`, CA5404 `:217-219`, additional keys `:223`, pin `:224`, alg
re-check `:233-234`, current kid `:98`. Test
`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Startup/Auth/ForwardedJwtBearerSecurityTests.cs:25`
(asserted list `:30`).
(4) New section (ADR-149): floor `JwtSettings.cs:74-81` (`[Range(2048, int.MaxValue)]` `:80`, 3072
`:81`); `Startup/Auth/JwtKeyStrengthValidator.cs` keys measured `:43-49`, P-384 message `:79`,
Development warning and failure `:102-108`; `JwksKeyStrengthValidator.cs` floor `:31`, current key
`:34-42`, additional keys `:44`, absent environment enforced `:19`. Discovery
`Startup/Endpoints/OidcDiscoveryEndpointExtensions.cs:132`, derivation `:142-150`; `max-age=300`
`Startup/Endpoints/JwksEndpointExtensions.cs:28`. Refresh-token default 7 days `JwtSettings.cs:104`.
Bicep: ADC `MMCA.ADC/infra/main.bicep` `jwksKeyId` `:70`, `hasPreviousRsaKey` `:207`,
`previousJwksKeyId` `:210`, conditional env block with the 2048 override `:2872-2877`; Store
`MMCA.Store/infra/main.bicep` `:78`, `:164`, `:167`, `:2530-2533`. Whether production currently
supplies a previous key (ADR-149's removal step falls on or after 2026-12-11) is live state, not
determinable from source, so the article states only what the templates carry.
(5) Login hooks: `Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs` wording `:23`, lookup
`:27-29`, `:50-51`, class `:70`. Subclass doc comments ADC
`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs:23`,
Store `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs:21`.
(6) Service token: `Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenSettings.cs` minimum 2
`:30`, maximum 60 `:33`, `LifetimeMinutes = 5` `:57`, check `:93`.
`ServiceTokenServiceCollectionExtensions.cs` `AddServiceTokenClient` `:38`,
`AddServiceTokenAuthentication` `:69`, policies `:91-94`, `[HmacSha256]` `:159`, `svc` check `:168`.
ADC four edges: `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`
`AddServiceTokenAuthentication` `:137`, `AddServiceTokenClient` `:143`, Attendees `:314`,
VerifiedUserLookup `:326`; `MMCA.ADC.Engagement.Service/Program.cs` `:239`, `:245`, TicketInvitation
`:286`; `MMCA.ADC.Notification.Service/Program.cs` `:139`, `:144`, LiveChannel `:167`;
`.WithServiceToken()` at `MMCA.ADC.Engagement.Contracts/DependencyInjection.cs:103`,
`MMCA.ADC.Identity.Contracts/DependencyInjection.cs:43`, `:72`,
`MMCA.ADC.Notification.Contracts/DependencyInjection.cs:51`. Store
`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs` `:86`, Customers `:150`;
`MMCA.Store.Sales.Service/Program.cs:148`; `MMCA.Store.Identity.Contracts/DependencyInjection.cs:45`.
(7) ADR-122: six gates `Website/docs-src/adr/122-dev-only-relaxations-fail-closed.md:22-73`; three
nullable plain checks `:80-84`; inventory incl. gRPC reflection, OpenAPI, Blazor error handling,
MiniProfiler `:126-150`. OpenAPI gate
`Presentation/MMCA.Common.API/Startup/Endpoints/OpenApiEndpointExtensions.cs:71-72` (per ADR-122
`:130-139`; the source file was not re-read this run).
(8) Allow-list 30 entries
`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Api/AnonymousEndpointTests.cs:22-89`:
twenty actions `:28-71` (token-only sign-out `:31-35`), seven pages `:77-84`, three landing pages
`:86-88`; strict gate `:94`; `MinimumScannedTypes => 41` `:98` counts scanned types, not entries.
(9) Teaser: `Core/MMCA.Common.Infrastructure/Auth/PasswordHasher.cs` `Iterations = 210_000` `:34`,
`LegacyIterations = 600_000` `:37`.
Carried from 2026-11-25, not re-read this run: `ServiceTokenDefaults.cs` `:22`/`:29`/`:35`,
`IsServiceCaller` `:21`, `ServiceTokenProvider.cs` anchors (the code block is abridged from
`GetToken`), `ServiceTokenClientInterceptor` location, the ADR-004 and ADR-007 anchors,
`WithJwksDiscovery`, the bicep Authority and `RequireHttpsMetadata` anchors,
`AnonymousEndpointTestsBase` five facts, and the governance backlog's service-token re-open condition
(`Website/docs-src/governance/common-RemediationBacklog.md`).
History: 2026-12-11 added the ADR-149 section and moved the algorithm content from a fixed RS256 to
four algorithms with rotation; the 2026-11-25 entry re-anchored against v1.319.0; the 2026-10-22 entry
added the service-token section (user-approved); the 2026-10-08 entry settled the undecorated-endpoint
gate, the login re-fetch and the unpinned-`ValidIssuer` reason; the 2026-10-02 entry replaced the
"dual-fetch" framing with what ADR-004 says and folded in ADR-122 (user-approved). Not changed by
design: the CTA's "2-minute ADR-004" (CTA block out of scope).*

- Full series index: https://ivanball.github.io/writing.html
