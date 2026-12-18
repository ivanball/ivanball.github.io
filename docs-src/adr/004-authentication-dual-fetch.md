# ADR-004: Cross-Service Token Validation via JWKS / OIDC Discovery

## Status
Accepted. Updated 2026-09-03 (`JwtSettings` / `JwtSigningAlgorithm` cited at their real `Auth/`
paths, and the validator registration described with its current signature and secure-by-default
`RequireHttpsMetadata` resolution). Revised 2026-10-07: gateway-routed discovery is scoped to the
local Aspire wiring (production ACA validators in ADC and Store use the direct internal-ingress
Identity authority), and the resilience claim now says the Polly pipeline covers the warmup prefetch
but not the JwtBearer middleware's own discovery fetch. Revised 2026-10-21: anchors refreshed after
the ADC and Store service, AppHost and Bicep edits and the Common warmup-task change moved them; no
decision or behavior changed. Revised 2026-10-26: anchors refreshed after the ADC and Store
service, AppHost and Bicep edits and the Common hosting and warmup-task edits moved them; no decision
or behavior changed. Revised 2026-10-28: the validator bullet now records that the JWT authority is
resolved fail-closed through `GetRequiredJwtAuthority()`, alongside the audience, and the ADC and
Store Bicep anchors are refreshed. Revised 2026-11-04: the JWKS document can publish more than one
public key (`JwksSettings.AdditionalKeys`, MMCA.Common 1.277.0), every local validator accepts the
published set, and the Rationale and Trade-offs now describe the staged signing-key rotation that
makes possible (see Revision below). Revised 2026-11-23: the validator bullet now records that the
five validating services register `AddForwardedJwtBearer` through the composed
`AddMmcaServiceHost` start-up rather than calling it directly, and that the two Identity services
take its `TokenIssuer` branch to `AddCommonAuthentication`; the remaining anchors are refreshed.
Revised 2026-12-06: the asymmetric path is no longer RS256-only (RS256 stays the default; PS256 and
ES384 arrived with ADR-149), so the pinned-algorithm bullet now names the shared asymmetric list,
published and additional keys can be RSA or EC with a per-key algorithm, and the anchors are
refreshed. Revised 2026-12-08: anchors refreshed after the ADC Bicep and Common
`AddServiceDefaults()` edits moved them; no decision or behavior changed. Revised 2026-12-18: the
Azure validators fetch only the discovery document from Identity's internal URL, while its
`jwks_uri` points at the public gateway, so the signing-key fetch still goes through the gateway;
the SignalR query-string token is also accepted on the configured hub path; anchors are refreshed.

## Context
When the modular monolith is extracted into per-module service hosts behind a gateway (ADR-008),
every service must authenticate the same end-user JWT, but only one service (Identity) issues tokens.
In the monolith, issuer and validator are the same process, so a single symmetric secret
(HMAC-SHA256) suffices: the secret that signs a token also validates it. Once Identity is a separate
process, sharing that symmetric secret with every other service means every service can also *mint*
tokens, and rotating the secret becomes a coordinated multi-service change. We needed a way for
extracted services to validate Identity's tokens without holding any signing key material, and
without pinning configuration that breaks when the internal service-discovery hostname differs from
the public issuer URL.

## Decision
Validate cross-service tokens with **asymmetric signatures (RS256 by default; PS256 and ES384 per
ADR-149) plus JWKS / OIDC discovery**, keeping the symmetric (HS256) shared-secret path as the
in-process monolith option. The signing mode is a single configuration switch
(`JwtSettings.SigningAlgorithm`, values HS256, RS256, PS256 and ES384 at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSigningAlgorithm.cs:23-35`), and it
defaults to `RS256` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs:37`,
reasoning at `:31-36`): a host that never sets the key gets an algorithm that survives extraction.
A single-process monolith opts into HS256 explicitly, alongside the `Jwt:SecretForKey` that choice
requires (`.../Auth/JwtSigningAlgorithm.cs:16-21`).

**Issuer side (Identity service).**
- Identity signs access tokens with its private key (RSA for RS256 and PS256, P-384 ECDSA for
  ES384, per ADR-149) and publishes only the matching public key (ADC's Identity service sets
  `"SigningAlgorithm": "RS256"`).
- `IJwksProvider` / `RsaJwksProvider` materialize a `JsonWebKeySet` from PEM public keys: the
  current key first (`JwksSettings`: `Enabled` defaults to `false`, `KeyId` defaults to `"default"`,
  key supplied inline via `RsaPublicKeyPem` or by `RsaPublicKeyPath`, or via `EcPublicKeyPem` when
  the signing algorithm is ES384; `RsaJwksProvider.cs:51-52`, `:59`), then every
  `JwksSettings.AdditionalKeys` entry in order (`:63-66`). Each additional key
  (`.../Auth/JwksSettings.cs:204`) carries a `kid`, its own asymmetric `Algorithm` (default RS256,
  `:219`) and an RSA PEM or path, or an EC PEM (`:228`), and every JWK is published with its own
  `alg`, RSA or EC (`RsaJwksProvider.cs:71-89`), so a rotation can also change the signing
  algorithm (`JwksSettings.cs:24-27`, `:81`). An additional key is never used to sign: it is the
  next key staged for a rotation or the previous key while its tokens are still live
  (`JwksSettings.cs:24-27`, `:69-70`). When publishing is disabled or no current key is configured,
  the provider returns an empty key set, so the endpoint stays queryable
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/RsaJwksProvider.cs:44-47`, `:53-56`).
- Two well-known endpoints are mapped centrally for every host (`MapJwksEndpoint`,
  `MapOidcDiscoveryEndpoint`), both anonymous: `/.well-known/jwks.json` and
  `/.well-known/openid-configuration`. The discovery document advertises the validation-relevant
  `issuer` + `jwks_uri` (plus minimal OIDC metadata: `response_types_supported`,
  `subject_types_supported`, `id_token_signing_alg_values_supported`) and returns `404` when
  `Jwt:Issuer` is unset, so a non-Identity host serving the same route exposes nothing.

**Validator side (every other service).**
- `AddForwardedJwtBearer(authority, audience, configuration, environment, requireHttpsMetadata: null)`
  points the JWT bearer middleware at an `Authority`, so it fetches
  `{authority}/.well-known/openid-configuration`, follows `jwks_uri`, and validates the token
  signature against the published key
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs:52-57`).
  No service except Identity holds key material. ADC's Conference, Engagement, and Notification
  services and Store's Catalog and Sales services all use this path through the composed Common
  service host: each calls `builder.AddMmcaServiceHost(new() ...)`
  (`.../MMCA.ADC.Conference.Service/Program.cs:88`, `.../MMCA.ADC.Engagement.Service/Program.cs:59`,
  `.../MMCA.ADC.Notification.Service/Program.cs:58`; `.../MMCA.Store.Catalog.Service/Program.cs:33`,
  `.../MMCA.Store.Sales.Service/Program.cs:54`), whose default `ForwardedJwtBearer` authentication
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MmcaServiceHostOptions.cs:52`) calls
  `AddForwardedJwtBearer` with the host's `IConfiguration` and `IHostEnvironment`, leaving
  `requireHttpsMetadata` at its default
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:136-143`,
  the call at `:138-142`).
  The two Identity services set `ServiceHostAuthentication.TokenIssuer` instead
  (`.../MMCA.ADC.Identity.Service/Program.cs:114`, `.../MMCA.Store.Identity.Service/Program.cs:68`),
  which routes to the in-process `AddCommonAuthentication` (`ServiceHostBuilderExtensions.cs:132-135`,
  the call at `:134`).
  The composed host resolves the authority fail-closed through the Common
  `configuration.GetRequiredJwtAuthority()` (`ServiceHostBuilderExtensions.cs:139`;
  `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Auth/JwtAuthorityExtensions.cs:36`, key
  `Authentication:JwtBearer:Authority` at `:21`, throw at `:41-43`), and the audience fail-closed
  through the Common `JwtAudience.RequireConfigured(configuration[JwtAudience.ConfigKey])`
  (`ServiceHostBuilderExtensions.cs:140`;
  `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Auth/JwtAudience.cs:17`, key `Jwt:Audience`
  at `:20`, guard at `:28`), so a host with no configured authority or audience fails at startup
  instead of booting against a hard-coded default. `GetRequiredJwtAuthority()` throws only on a
  missing value; a blank authority is rejected by `AddForwardedJwtBearer` itself
  (`ArgumentException.ThrowIfNullOrWhiteSpace(authority)` at
  `.../WebApplicationBuilderExtensions.Authentication.cs:59`).
- The metadata fetch is HTTPS-only by default, and the caller supplies configuration and environment
  so the framework can resolve that: the explicit `requireHttpsMetadata` argument when it is not
  null, then the `Authentication:JwtBearer:RequireHttpsMetadata` configuration key, then `true`
  everywhere except Development (`.../WebApplicationBuilderExtensions.Authentication.cs:64-66`, key
  declared at `:25`). Resolving to `false` outside Development stays legal, because an internal-ingress h2c
  authority is a real deployment shape, but it registers `InsecureJwtMetadataWarningStartupFilter`
  so the host logs one startup warning naming the key
  (`.../WebApplicationBuilderExtensions.Authentication.cs:68-72`).
- `ValidIssuer` is deliberately **not** pinned: the middleware takes the issuer from the discovery
  document, because the `authority` need not be the token's `iss` origin. Locally the authority is
  the gateway's HTTPS endpoint (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:393-396`);
  in ADC's production deployment it is Identity's internal-ingress URL `http://${identityApp.name}`
  (`MMCA.ADC/infra/main.bicep:3061`) while Identity issues tokens with `iss` set to the public
  gateway origin (`MMCA.ADC/infra/main.bicep:2779`; Store: `MMCA.Store/infra/main.bicep:2468`).
- Both validators pin `TokenValidationParameters.ValidAlgorithms` so an attacker cannot force an
  algorithm swap (for example, signing an HS256 token using an RSA public key as the HMAC secret).
  The lists live once in `JwtAlgorithms`: `Asymmetric` is RS256, PS256 and ES384, `Symmetric` is
  HS256 only, and no validator ever accepts both
  (`MMCA.Common/Source/Build/Auth/JwtAlgorithms.cs:12-14`, `:25-30`, `:33`). The **forwarded JWKS**
  validator (`AddForwardedJwtBearer`) pins `JwtAlgorithms.Asymmetric` (the JWKS path only ever
  validates Identity's asymmetric tokens, and each published key carries its own `alg`)
  (`.../WebApplicationBuilderExtensions.Authentication.cs:110`), and the **in-process** validator
  (`AddCommonAuthentication` -> `BuildValidationParameters`) pins `JwtAlgorithms.Asymmetric` for the
  asymmetric path (`:247`) or `JwtAlgorithms.Symmetric` for the HS256 one (`:261`).
- `AddCommonAuthentication(configuration)` remains the in-process path: HS256 with the shared Base64
  secret (the monolith option), or an asymmetric algorithm validating against a locally configured
  public-key PEM (no JWKS fetch). It requires `RsaPublicKeyPem` for RS256 and PS256 or
  `EcPublicKeyPem` for ES384, and its error directs extracted services to `AddForwardedJwtBearer`
  instead (`.../WebApplicationBuilderExtensions.Authentication.cs:229-235`, inside
  `BuildValidationParameters` at `:224-264`). In asymmetric mode it also accepts every
  `Jwks:AdditionalKeys` entry, the same set the JWKS document publishes (settings read at `:163` and
  passed at `:165`, applied as `IssuerSigningKeys` at `:246`), and so does `TokenService`'s
  refresh-flow validation of the expired access token it signed
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs:104`, `:223`, with
  `ValidAlgorithms` from `JwtAlgorithms.AcceptedFor` at `:93`, `:224`).

**Discovery routing and fallback.**
- Discovery is wired by the AppHost helper `WithJwksDiscovery(identity, gateway?)`. Because the
  extracted REST services listen HTTP/2-only on cleartext for h2c gRPC (ADR-012), the default
  HTTP/1.1 JwtBearer backchannel cannot reach Identity directly, so the authority is set to the
  **gateway** HTTPS origin; the gateway terminates TLS, speaks HTTP/1.1 and HTTP/2 via ALPN, and
  forwards `/.well-known/*` on to Identity. When no gateway is passed, it **falls back** to Identity's
  HTTPS endpoint directly (HTTP/2-only, so the gateway form is preferred). ADC's AppHost uses the
  two-argument gateway form for all three validating services
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:376-378`).
- Pointing the authority at the gateway is the local Aspire wiring only; Store's AppHost uses the same
  gateway form for Catalog and Sales (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:338-339`). In
  the Azure Container Apps deployments the validators set `Authentication__JwtBearer__Authority`
  to Identity's internal-ingress URL `http://${identityApp.name}` directly (ADC:
  `MMCA.ADC/infra/main.bicep:3061`, `:3218`, `:3397`; Store: `MMCA.Store/infra/main.bicep:2682`,
  `:2831`), where TLS terminates at the platform edge, and pair it with
  `Authentication__JwtBearer__RequireHttpsMetadata=false` (ADC: `:3065`, `:3222`, `:3401`; Store:
  `:2687`, `:2836`), which is the shape the startup warning above exists for.
- The direct authority covers the discovery document, not the keys. Identity builds the document's
  `jwks_uri` from `Jwt:Issuer`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Endpoints/OidcDiscoveryEndpointExtensions.cs:124`),
  which in both deployments is the public gateway origin, so a production validator reads the
  discovery document from Identity and then fetches the key set from
  `https://<gateway>/.well-known/jwks.json`, which the gateway forwards to Identity
  (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:174-179`;
  `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:138-143`).
- `OpenIdConnectMetadataWarmupTask` (MMCA.Common.Aspire) pre-fetches the discovery document at
  startup through an `IHttpClientFactory` client
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Warmup/OpenIdConnectMetadataWarmupTask.cs:49`),
  aimed at the classic "first request fails, second succeeds" pattern on a cold, CPU-throttled
  Azure Container Apps Consumption replica. It warms the issuer and the discovery path, but it does
  not populate the JwtBearer middleware's `ConfigurationManager`, which caches discovery state
  separately and still performs its own fetch on the first authenticated request
  (`.../Warmup/OpenIdConnectMetadataWarmupTask.cs:18-23`).
- SignalR cannot send an `Authorization` header on the WebSocket upgrade, so both registration paths
  read the token from the `access_token` query string
  (`.../WebApplicationBuilderExtensions.Authentication.cs:115`, `:169`) for requests under the
  configured `PushNotifications:HubPath` (default `/hubs/notifications`, resolved at `:182-184`) or
  under the literal `/hubs` (`:198-200`).

## Rationale
- **No shared signing key.** Only Identity can mint tokens; every other service holds only the public
  key it fetched, so a compromised non-Identity service cannot forge tokens, and key rotation is
  configured at the issuer alone.
- **Rotation without a 401 wave.** Because the key set can hold more than one key, the issuer stages
  the next public key in `AdditionalKeys` before switching to it (so a validator that caches the JWKS
  document already knows it), switches signing, then keeps the previous public key published until
  every token it signed has expired (`JwksSettings.cs:192-194`). Because each key carries its own
  algorithm, the same sequence can move signing to a different asymmetric algorithm (ADR-149). No
  live token is rejected at the switch.
- **Discovery over hard-coded keys.** Fetching the key set via OIDC discovery means consumers need no
  per-service key configuration, and rotation does not require redeploying every validator.
- **Origin-aligned issuer.** Deriving the issuer from the discovery document rather than pinning it
  keeps validation working when the internal hostname and the public issuer differ, which is the
  normal case behind a gateway.
- **RS256 is the default, HS256 the monolith option.** A single-process deployment whose issuer and
  validators live in one host can share the symmetric key and skip asymmetric key-pair management
  entirely, so the algorithm switch lets the same code run either way. The default is the asymmetric one because it is
  the choice whose token format does not change when that host is later extracted, and because a host
  that never thought about the setting should not be the one holding a key that mints tokens.

## Trade-offs
- **More moving parts than a shared secret.** An asymmetric algorithm (RS256 by default) needs
  key-pair generation, distribution of the public half, a JWKS endpoint, and discovery wiring,
  versus one symmetric string.
- **Discovery is a startup dependency.** A validator cannot verify tokens until it has fetched the key
  set. The warmup task reduces the cold-start cost without removing it: the middleware's own fetch
  uses its own `HttpClient` (no `Backchannel` is set, see below), so it does not reuse the warmup
  client's connection pool, and only issuer-side and process-wide state is shared. The middleware
  caches the key set after its first fetch. The Polly pipeline only partly covers this: `AddServiceDefaults()` attaches
  `AddStandardResilienceHandler` through `ConfigureHttpClientDefaults`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:72`, `:83`), which reaches only
  `IHttpClientFactory` clients, so the warmup prefetch is covered
  (`.../Warmup/OpenIdConnectMetadataWarmupTask.cs:26`, `:49`). The JwtBearer middleware's own
  `ConfigurationManager` fetch is separate (`OpenIdConnectMetadataWarmupTask.cs:18-23`), and
  `AddForwardedJwtBearerCore` sets no `Backchannel` or `BackchannelHttpHandler`
  (`.../WebApplicationBuilderExtensions.Authentication.cs:83-116`), so that fetch does not run
  through a Common-registered resilience pipeline; what retry, if any, applies to it is left to
  the framework's default backchannel. ADR-009 itself does not address discovery.
- **Transport coupling.** Locally, the HTTP/2-only cleartext endpoints (ADR-012) force discovery
  through the gateway; the direct-Identity fallback exists but is HTTP/2-only, so the AppHost prefers
  the gateway form. In production the internal-ingress authority takes only the discovery document
  off that path, at the cost of a cleartext metadata fetch inside the environment. The key set is
  still fetched from the gateway origin that `jwks_uri` names, so a production validator that has no
  cached keys, or is refreshing them, depends on the gateway as well as on Identity.
- **Endpoint hygiene is on the issuer.** JWKS and discovery are anonymous by definition; the discovery
  doc returns `404` on non-issuer hosts and the JWKS provider returns an empty set when unconfigured,
  so only the real issuer advertises a key.
- **Retiring a key runs on two clocks.** In-process validators (`AddCommonAuthentication`, the
  `TokenService` refresh flow) build their key list once, so removing an additional key takes effect
  when the process restarts; forwarded validators drop it when they next refresh the JWKS document,
  on the JWT bearer handler's metadata refresh interval (`JwksSettings.cs:74-80`). A rotation is
  therefore a sequence of configuration deploys, not one change.

## Revision (2026-10-01)
Anchor-only refresh; no decision or rationale changed. The `AddForwardedJwtBearer` registration
lives in the partial file
`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`,
so its citations are re-anchored there: the signature at `:51-56`, the `RequireHttpsMetadata`
resolution at `:63-65`, the config key at `:24`, and the `InsecureJwtMetadataWarningStartupFilter`
registration at `:67-71`.

## Revision (2026-10-06)
Anchor-only refresh; no decision, rationale or behavior changed.
- The `AddForwardedJwtBearer` citations in the Decision section moved down one line in
  `WebApplicationBuilderExtensions.Authentication.cs`: the signature is now at `:52-57`, the
  `RequireHttpsMetadata` resolution at `:64-66`, the config key at `:25`, and the
  `InsecureJwtMetadataWarningStartupFilter` registration at `:68-72` (the filter class itself is
  declared at `Startup/Auth/InsecureJwtMetadataWarningStartupFilter.cs:15`).
- The ADC Conference service call is cited at `Program.cs:329`, where `services.AddForwardedJwtBearer(` starts.
- All other anchors in the live sections were re-verified against current source and are unchanged.

## Revision (2026-10-07)
Re-verified against current source. The signing model, the validator registration, the
`RequireHttpsMetadata` resolution and the decision not to pin `ValidIssuer` are unchanged; three
statements about discovery routing, the warmup task and discovery resilience were overstated and
are now scoped to what source shows.
1. Gateway-routed discovery is the local Aspire wiring
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:368-370`,
   `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:357-358`). The production validators use
   Identity's internal-ingress authority directly (ADC: `MMCA.ADC/infra/main.bicep:2003`, `:2139`,
   `:2293`; Store: `MMCA.Store/infra/main.bicep:1684`, `:1819`) with `RequireHttpsMetadata=false`
   (ADC: `:2007`, `:2143`, `:2297`; Store: `:1689`, `:1824`). The Decision bullet, the
   `ValidIssuer` bullet (whose example authority was the Aspire service-discovery URL; it now names
   the gateway endpoint locally and the internal-ingress URL in production, against the public
   `Jwt__Issuer` at `MMCA.ADC/infra/main.bicep:1769`), the Transport coupling trade-off and the
   ADR-012 entry under Related now say so.
2. The warmup bullet no longer says the first authenticated request skips the discovery round trip:
   the middleware's `ConfigurationManager` still performs its own fetch
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Warmup/OpenIdConnectMetadataWarmupTask.cs:16-19`),
   and the Discovery trade-off now says the warmup reduces rather than absorbs the cold-start cost.
3. The Discovery trade-off no longer credits ADR-009 with covering the discovery fetch. The
   standard resilience handler is attached through `ConfigureHttpClientDefaults`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:39-49`) and so reaches the
   `IHttpClientFactory` client the warmup task uses (`.../Warmup/OpenIdConnectMetadataWarmupTask.cs:45`);
   `AddForwardedJwtBearerCore` sets no backchannel
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs:83-114`),
   so the middleware's own `ConfigurationManager` fetch is outside that pipeline. The ADR-009 entry
   under Related now says so.
4. Anchors re-verified against current source: the ADC Conference service call moved to
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:331`; the
   `AddForwardedJwtBearer` signature (`:52-57`), `RequireHttpsMetadata` resolution (`:64-66`) and
   warning-filter registration (`:68-72`) in `WebApplicationBuilderExtensions.Authentication.cs`
   are unchanged.

## Revision (2026-10-21)
Re-verified against current source. The signing model, the validator registration, the
`RequireHttpsMetadata` resolution, the local gateway-routed discovery, the production
internal-ingress authority and the warmup task's scope are unchanged; only anchors in the live
sections moved. The 2026-10-07 revision above keeps the anchors that were true on that date.
1. Anchors re-verified against current source:
   - `services.AddForwardedJwtBearer(` starts at
     `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:333`,
     `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:179`,
     `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs:169` and
     `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:180`; Store Catalog stays at
     `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:205`.
   - `WithJwksDiscovery` selects the gateway (or Identity) `https` endpoint and sets
     `Authentication__JwtBearer__Authority` at
     `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:344-347`.
   - The two-argument gateway form is called at
     `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:373-375` and
     `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:377-378`.
   - ADC Bicep: Identity's `Jwt__Issuer` at `MMCA.ADC/infra/main.bicep:1919`; the validators'
     `Authentication__JwtBearer__Authority` at `:2159`, `:2295`, `:2449` and
     `RequireHttpsMetadata=false` at `:2163`, `:2299`, `:2453`. Store Bicep: Authority at
     `MMCA.Store/infra/main.bicep:1775`, `:1911` and `RequireHttpsMetadata=false` at `:1780`,
     `:1916`.
   - `OpenIdConnectMetadataWarmupTask` takes its `IHttpClientFactory` at
     `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Warmup/OpenIdConnectMetadataWarmupTask.cs:23-24`,
     creates the client at `:47`, and its remarks on the middleware's separate `ConfigurationManager`
     fetch run `:16-21`.

## Revision (2026-10-26)
Re-verified against current source. The signing model, the validator registration (all five services
still pass `JwtAudience.RequireConfigured(builder.Configuration[JwtAudience.ConfigKey])`, the host
configuration and environment, and leave `requireHttpsMetadata` at its default), the
`RequireHttpsMetadata` resolution, the local gateway-routed discovery, the production
internal-ingress authority, the public `Jwt__Issuer` and the warmup task's scope are unchanged; only
anchors in the live sections moved. The 2026-10-21 revision above keeps the anchors that were true
on that date.
1. Anchors re-verified against current source:
   - `services.AddForwardedJwtBearer(` starts at
     `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:339`,
     `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:185`,
     `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs:175`,
     `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:211` and
     `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:186`.
   - `WithJwksDiscovery` (declared at
     `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:322`) selects the gateway
     (or Identity) `https` endpoint at `:345-347` and sets `Authentication__JwtBearer__Authority` at
     `:348`.
   - The two-argument gateway form is called at
     `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:374-376` and
     `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:379-380`.
   - ADC Bicep: Identity's `Jwt__Issuer` at `MMCA.ADC/infra/main.bicep:1955`; the validators'
     `Authentication__JwtBearer__Authority` at `:2195`, `:2331`, `:2485` and
     `RequireHttpsMetadata=false` at `:2199`, `:2335`, `:2489`. Store Bicep: Authority at
     `MMCA.Store/infra/main.bicep:1781`, `:1917` and `RequireHttpsMetadata=false` at `:1786`,
     `:1922`.
   - `AddServiceDefaults()` calls `ConfigureHttpClientDefaults` at
     `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:50` and attaches
     `AddStandardResilienceHandler` at `:60`.
   - `OpenIdConnectMetadataWarmupTask` takes its `IHttpClientFactory` at
     `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Warmup/OpenIdConnectMetadataWarmupTask.cs:26`,
     creates the client at `:49`, and its remarks on the middleware's separate `ConfigurationManager`
     fetch run `:18-23`.

## Revision (2026-10-28)
Re-verified against current source. The signing model, the validator registration, the
`RequireHttpsMetadata` resolution, the local gateway-routed discovery, the production
internal-ingress authority, the public `Jwt__Issuer` and the warmup task's scope are unchanged; the
Decision section now records that the authority, like the audience, is resolved fail-closed, and the
Bicep anchors moved. The 2026-10-26 revision above keeps the anchors that were true on that date.
1. The validator bullet now names the authority guard. All five services resolve the
   authority through `builder.Configuration.GetRequiredJwtAuthority()` (the ADC services pass it
   inline as the `authority:` argument; the Store services first assign it to a local
   `jwtAuthority`)
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:340`,
   `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:186`,
   `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs:176`,
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:210`,
   `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:185`), and that method throws
   `InvalidOperationException` when `Authentication:JwtBearer:Authority` is absent
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Auth/JwtAuthorityExtensions.cs:35`,
   key at `:21`, throw at `:39-42`); a blank value passes that method and is rejected by
   `AddForwardedJwtBearer` at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs:59`.
2. Anchors re-verified against current source:
   - ADC Bicep: Identity's `Jwt__Issuer` at `MMCA.ADC/infra/main.bicep:1952`; the validators'
     `Authentication__JwtBearer__Authority` at `:2192`, `:2328`, `:2482` and
     `RequireHttpsMetadata=false` at `:2196`, `:2332`, `:2486`. Store Bicep: Authority at
     `MMCA.Store/infra/main.bicep:1782`, `:1918` and `RequireHttpsMetadata=false` at `:1787`,
     `:1923`.
   - `services.AddForwardedJwtBearer(` still starts at the five `Program.cs` lines the Decision
     section cites; `WithJwksDiscovery` is still declared at
     `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:322` and sets the authority
     at `:348`; the AppHost calls stay at `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:374-376`
     and `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:379-380`; the `AddForwardedJwtBearer`
     signature (`:52-57`), `RequireHttpsMetadata` resolution (`:64-66`) and warning-filter
     registration (`:68-72`) in `WebApplicationBuilderExtensions.Authentication.cs` are unchanged.

## Revision (2026-11-04)
MMCA.Common 1.277.0 lets the JWKS document publish more than one key. The signing model, the
validator registration, discovery and the pinned algorithms are unchanged.
1. `JwksSettings.AdditionalKeys` lists further public keys, each a `JwksAdditionalKey` with a `kid`
   and an inline PEM or a path
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwksSettings.cs:70`, `:162`).
   `RsaJwksProvider` publishes the current key first and the additional keys after it, in order
   (`.../Auth/RsaJwksProvider.cs:43`, `:47-50`); signing stays on the current key
   (`.../Auth/TokenService.cs:268`).
2. Every local validator accepts the published set: the RS256 in-process validator
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs:151`,
   `:248`) and `TokenService`'s refresh-flow validation (`TokenService.cs:98`, `:194`). Forwarded
   validators see the extra keys through the JWKS document they already fetch.
3. `JwksSettings` implements `IValidatableObject` (`JwksSettings.cs:25`): an additional key with a
   missing or over-64-character `kid`, a `kid` that repeats another entry or the current `KeyId`, or
   key material that is absent or does not load fails options validation at startup
   (`JwksSettings.cs:79-116`).
4. The HS256 service-token path has no published key set and is unchanged
   (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs:141`,
   `:144`).
5. ADC's operational rotation procedure is its runbook (`MMCA.ADC/infra/OPERATIONS.md:618`).
6. The other anchors in this ADR were not re-verified in this revision; the changes to
   `WebApplicationBuilderExtensions.Authentication.cs` sit after line 146, so the `:52-72` and
   `:83-114` ranges cited above are unaffected.

## Revision (2026-11-23)
Re-verified against current source. The signing model, the pinned algorithms, the fail-closed
authority and audience guards, the `RequireHttpsMetadata` resolution, the local gateway-routed
discovery, the production internal-ingress authority and the published key set are unchanged; the
place the validating services register the JWT bearer moved, and the anchors moved with it. The
earlier revisions above keep the anchors that were true on their dates.
1. The five validating services no longer call `AddForwardedJwtBearer` from their own `Program.cs`.
   Each calls `builder.AddMmcaServiceHost(new() ...)`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:82`,
   `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:58`,
   `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs:58`,
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:32`,
   `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:51`), and the composed host calls
   `AddForwardedJwtBearer` with `GetRequiredJwtAuthority()`, `JwtAudience.RequireConfigured(...)`,
   the configuration and the environment, leaving `requireHttpsMetadata` at its default
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:136-140`).
   That branch is the default (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MmcaServiceHostOptions.cs:52`).
   The 2026-10-28 statement that the call still starts at the five `Program.cs` lines no longer holds.
2. The Identity services take the other branch: they set `ServiceHostAuthentication.TokenIssuer`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:120`,
   `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:67`), which registers
   `AddCommonAuthentication` (`ServiceHostBuilderExtensions.cs:130-132`). The validator bullet in
   the Decision section now says so.
3. Anchors re-verified against current source:
   - `GetRequiredJwtAuthority` is declared at
     `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Auth/JwtAuthorityExtensions.cs:36`, key
     at `:21`, throw at `:41-43`; `JwtAudience` stays at `:17`, `:20`, `:28`.
   - `TokenService` builds the additional validation keys at
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs:98` and applies them as
     `IssuerSigningKeys` in `GetPrincipalFromExpiredToken` at `:217` (declared `:204`); signing stays
     on the current key, built by `BuildRsaCredentials` (`:273`, `SigningCredentials` at `:293`).
   - `WithJwksDiscovery` is declared at
     `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:369-371`, picks the
     gateway (or Identity) `https` endpoint at `:392-394` and sets
     `Authentication__JwtBearer__Authority` at `:395`.
   - The two-argument gateway form is called at
     `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:370-372` and
     `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:337-338`.
   - ADC Bicep: Identity's `Jwt__Issuer` at `MMCA.ADC/infra/main.bicep:2229`; the validators'
     `Authentication__JwtBearer__Authority` at `:2484`, `:2623`, `:2789` and
     `RequireHttpsMetadata=false` at `:2488`, `:2627`, `:2793`. Store Bicep: Authority at
     `MMCA.Store/infra/main.bicep:2113`, `:2249` and `RequireHttpsMetadata=false` at `:2118`,
     `:2254`.
   - `AddServiceDefaults()` calls `ConfigureHttpClientDefaults` at
     `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:57` and attaches
     `AddStandardResilienceHandler` at `:68`.
   - The HS256 service-token validator sets its `SymmetricSecurityKey` at
     `MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs:148`
     and pins `ValidAlgorithms = [HmacSha256]` at `:151`, inside `ConfigureServiceTokenBearer`
     (`:138`); there is still no published key set.
   - ADC's rotation runbook is the `## JWKS signing-key rotation` section at
     `MMCA.ADC/infra/OPERATIONS.md:746`.

## Revision (2026-12-06)
Re-verified against current source. The decision (Identity alone holds signing key material,
validators fetch the public keys through JWKS / OIDC discovery, HS256 stays the in-process monolith
option, `ValidIssuer` is not pinned), the fail-closed authority and audience guards, the
`RequireHttpsMetadata` resolution, the local gateway-routed discovery, the production
internal-ingress authority and the staged rotation are unchanged. What moved is the asymmetric
algorithm set, which ADR-149 widened beyond RS256, and the anchors. The earlier revisions above keep
the anchors that were true on their dates.
1. The asymmetric path is no longer RS256-only. `JwtSigningAlgorithm` holds HS256, RS256 (the
   default), PS256 and ES384
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSigningAlgorithm.cs:23-35`;
   default at `.../Auth/JwtSettings.cs:37`). The Decision lead and the issuer bullet now say so and
   link ADR-149.
2. The pinned algorithms are the shared lists in
   `MMCA.Common/Source/Build/Auth/JwtAlgorithms.cs`: `Asymmetric` (RS256, PS256, ES384, `:25-30`) and
   `Symmetric` (HS256 only, `:33`), and no validator accepts both (`:12-14`). The forwarded validator
   pins `Asymmetric`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs:110`)
   and the in-process validator pins `Asymmetric` (`:247`) or `Symmetric` (`:261`), so the
   anti-swap rationale holds; the ValidAlgorithms bullet no longer says `[RS256]`.
3. Published and additional keys can be RSA or EC. The current key's PEM resolves by algorithm,
   with `EcPublicKeyPem` for ES384
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/RsaJwksProvider.cs:51-52`), each JWK is
   published with its own `alg` (`:71-89`), and `JwksAdditionalKey` (`.../Auth/JwksSettings.cs:204`)
   carries `Algorithm` (default RS256, `:219`) and `EcPublicKeyPem` (`:228`). `JwksSettings.Validate`
   (`:91-126`) now also rejects an additional key whose algorithm is not asymmetric (`:137-140`) or
   that lacks the key material its algorithm reads (`:142-151`), alongside the `kid` length (`:100`)
   and duplicate checks seeded with the current `KeyId` (`:93`, `:106`).
4. The in-process validator requires `RsaPublicKeyPem` for RS256 and PS256 or `EcPublicKeyPem` for
   ES384 (`WebApplicationBuilderExtensions.Authentication.cs:229-235`); the bullet no longer names
   the RSA key alone.
5. Anchors re-verified against current source:
   - `AddMmcaServiceHost(new() ...)` at
     `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:88`,
     `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:59`,
     `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs:58`,
     `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:33` and
     `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:52`; `TokenIssuer` at
     `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:114` and
     `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:68`.
   - In `MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs` the
     `TokenIssuer` branch is `:132-135` (`AddCommonAuthentication` at `:134`), the forwarded branch
     `:136-143` (call at `:138-142`), `GetRequiredJwtAuthority()` at `:139` and
     `JwtAudience.RequireConfigured` at `:140`; the default stays at `MmcaServiceHostOptions.cs:52`.
   - `JwtSettings` reasoning `:31-36`; the HS256 monolith paragraph at `JwtSigningAlgorithm.cs:16-21`.
   - `RsaJwksProvider`: empty set when disabled `:44-47` or with no PEM `:53-56`, current key `:59`,
     additional keys `:63-66`. `JwksSettings`: class `:30`, `Enabled` `:39`, `KeyId` `:47`,
     `AdditionalKeys` `:81`, never-signs text `:24-27` and `:69-70`, restart versus refresh interval
     `:74-80`, stage/switch/keep sequence `:192-194`.
   - In-process validator: `JwksSettings` read at `:163` and passed to `BuildValidationParameters`
     at `:165` (declared `:224`), `IssuerSigningKeys` at `:246`; `:151` is now the
     `JwksKeyStrengthValidator` registration. `AddForwardedJwtBearerCore` sets no `Backchannel`
     (`:77-120`, the options block at `:83-116`).
   - `TokenService` builds the additional keys at
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs:104` and applies them
     at `:223` with `ValidAlgorithms` at `:224` (`AcceptedFor` at `:93`) in
     `GetPrincipalFromExpiredToken` (`:210`); signing stays on the current key, built by
     `BuildAsymmetricCredentials` (`:274`, `SigningCredentials` at `:297`).
   - `AddServiceDefaults()` calls `ConfigureHttpClientDefaults` at
     `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:58` and attaches
     `AddStandardResilienceHandler` at `:69`; the warmup task's `IHttpClientFactory` (`:26`),
     `CreateClient` (`:49`) and separate-fetch remarks (`:18-23`) are unchanged.
   - `WithJwksDiscovery` is declared at
     `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:370`, selects the gateway
     (or Identity) `https` endpoint at `:393-395` and sets the authority at `:396`; ADC's AppHost
     calls it at `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:376-378`, Store's at
     `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:337-338` (unchanged).
   - ADC Bicep: Identity's `Jwt__Issuer` at `MMCA.ADC/infra/main.bicep:2695`; the validators'
     `Authentication__JwtBearer__Authority` at `:2973`, `:3126`, `:3301` and
     `RequireHttpsMetadata=false` at `:2977`, `:3130`, `:3305`. Store Bicep: `Jwt__Issuer` at
     `MMCA.Store/infra/main.bicep:2428`, Authority at `:2637`, `:2783` and
     `RequireHttpsMetadata=false` at `:2642`, `:2788`.
   - The HS256 service-token validator sets its `SymmetricSecurityKey` at
     `MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs:156`
     and pins `ValidAlgorithms = [HmacSha256]` at `:159`, inside `ConfigureServiceTokenBearer`
     (`:141`).
   - ADC's rotation runbook is the `## JWKS signing-key rotation` section at
     `MMCA.ADC/infra/OPERATIONS.md:949`.

## Revision (2026-12-08)
Re-verified against current source. The decision, the validator wiring, the production
internal-ingress authority (`http://${identityApp.name}` with `RequireHttpsMetadata=false`), the
public-gateway `Jwt__Issuer` and the Polly coverage (factory-registered `HttpClient`s only) are
unchanged; only anchors moved. The 2026-12-06 revision above keeps the anchors that were true on
its date.
1. Anchors re-verified against current source:
   - ADC Bicep: Identity's `Jwt__Issuer` at `MMCA.ADC/infra/main.bicep:2714`; the validators'
     `Authentication__JwtBearer__Authority` at `:2992`, `:3145`, `:3320` and
     `RequireHttpsMetadata=false` at `:2996`, `:3149`, `:3324`. Store Bicep is unchanged:
     `Jwt__Issuer` at `MMCA.Store/infra/main.bicep:2428`, Authority at `:2637`, `:2783` and
     `RequireHttpsMetadata=false` at `:2642`, `:2788`.
   - `AddServiceDefaults()` (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:45`)
     calls `ConfigureHttpClientDefaults` at `:72` and attaches `AddStandardResilienceHandler` at
     `:83`.

## Revision (2026-12-18)
Re-verified against current source. The signing model, the pinned algorithms, the validator wiring,
the fail-closed authority and audience guards, the `RequireHttpsMetadata` resolution, the production
internal-ingress authority and the staged rotation are unchanged. Two statements are corrected: what
the production authority removes from the gateway path, and which request paths accept a query-string
token. The earlier revisions above keep the anchors that were true on their dates.
1. The internal-ingress authority does not take key retrieval off the gateway. The validators read the
   discovery document from `http://${identityApp.name}`, but its `jwks_uri` is `Jwt:Issuer` plus
   `/.well-known/jwks.json`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Endpoints/OidcDiscoveryEndpointExtensions.cs:124`),
   and `Jwt__Issuer` is the public gateway origin (`MMCA.ADC/infra/main.bicep:2779`,
   `MMCA.Store/infra/main.bicep:2468`). Both gateways route that path to Identity
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:174-179`,
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:138-143`). The Decision section has a
   bullet for this, and the Transport coupling trade-off no longer says the coupling is removed. This
   is read from source and Bicep, not observed on live traffic.
2. The SignalR bullet now says the `access_token` query parameter is accepted under the configured
   `PushNotifications:HubPath` (default `/hubs/notifications`,
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs:25`)
   or under the literal `/hubs`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs:182-184`,
   `:198-200`), on both registration paths (`:115`, `:169`).
3. Anchors re-verified against current source:
   - Store Sales calls `AddMmcaServiceHost(new() ...)` at
     `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:54`; the other four validating
     services and the two `TokenIssuer` lines are unchanged.
   - Store's AppHost calls the two-argument gateway form at
     `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:338-339`; ADC's stays at
     `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:376-378`.
   - ADC Bicep: Identity's `Jwt__Issuer` at `MMCA.ADC/infra/main.bicep:2779`; the validators'
     `Authentication__JwtBearer__Authority` at `:3061`, `:3218`, `:3397` and
     `RequireHttpsMetadata=false` at `:3065`, `:3222`, `:3401`. Store Bicep: `Jwt__Issuer` at
     `MMCA.Store/infra/main.bicep:2468`, Authority at `:2682`, `:2831` and
     `RequireHttpsMetadata=false` at `:2687`, `:2836`.
   - ADC's rotation runbook is the `## JWKS signing-key rotation` section at
     `MMCA.ADC/infra/OPERATIONS.md:1056`.

## Related
ADR-007 (gRPC calls forward the validated JWT downstream via `JwtForwardingClientInterceptor`),
ADR-008 (the extraction that split issuer and validator into separate processes), ADR-012 (the
HTTP/2-only transport that forces gateway-routed discovery in the local Aspire wiring), ADR-009
(resilience; its Polly pipeline covers the warmup prefetch, not the middleware's own discovery
fetch), ADR-149 (crypto agility: builds on this ADR with the PS256 and ES384 algorithms, EC keys,
per-key algorithms and algorithm-changing rotation).
