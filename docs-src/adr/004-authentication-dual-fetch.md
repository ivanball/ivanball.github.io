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
Revised 2027-01-01: the key-isolation statements are scoped to the key that signs user access tokens
(three non-Identity services hold a shared service-token key, and every service holds the
origin-signing key, and the Rationale says what a compromised holder of each can forge), that isolation is tied to per-app identities in Azure, and the gateway-routed
discovery rationale names Identity's HTTP/2-only endpoint instead of every extracted service.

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
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSigningAlgorithm.cs`), and it
defaults to `RS256` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs`, `SigningAlgorithm`): a host that never sets the key gets an algorithm that survives extraction.
A single-process monolith opts into HS256 explicitly, alongside the `Jwt:SecretForKey` that choice
requires (`.../Auth/JwtSigningAlgorithm.cs`).

**Issuer side (Identity service).**
- Identity signs access tokens with its private key (RSA for RS256 and PS256, P-384 ECDSA for
  ES384, per ADR-149) and publishes only the matching public key (ADC's Identity service sets
  `"SigningAlgorithm": "RS256"`).
- `IJwksProvider` / `RsaJwksProvider` materialize a `JsonWebKeySet` from PEM public keys: the
  current key first (`JwksSettings`: `Enabled` defaults to `false`, `KeyId` defaults to `"default"`, key supplied inline via `RsaPublicKeyPem` or by `RsaPublicKeyPath`, or via `EcPublicKeyPem` when
  the signing algorithm is ES384; `RsaJwksProvider.cs`), then every
  `JwksSettings.AdditionalKeys` entry in order. Each additional key
  (`.../Auth/JwksSettings.cs`) carries a `kid`, its own asymmetric `Algorithm` (default RS256) and an RSA PEM or path, or an EC PEM, and every JWK is published with its own
  `alg`, RSA or EC (`RsaJwksProvider.cs`), so a rotation can also change the signing
  algorithm (`JwksSettings.cs`). An additional key is never used to sign: it is the
  next key staged for a rotation or the previous key while its tokens are still live
  (`JwksSettings.cs`). When publishing is disabled or no current key is configured,
  the provider returns an empty key set, so the endpoint stays queryable
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/RsaJwksProvider.cs`).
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
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`).
  No service except Identity is given a key that can sign a user access token; the symmetric keys
  that authenticate a caller or a carried identity between services are listed below. ADC's Conference, Engagement, and Notification services
  and Store's Catalog and Sales services all use this path through the composed Common
  service host: each calls `builder.AddMmcaServiceHost(new() ...)`
  (`.../MMCA.ADC.Conference.Service/Program.cs`, `.../MMCA.ADC.Engagement.Service/Program.cs`, `.../MMCA.ADC.Notification.Service/Program.cs`; `.../MMCA.Store.Catalog.Service/Program.cs`, `.../MMCA.Store.Sales.Service/Program.cs`), whose default `ForwardedJwtBearer` authentication
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MmcaServiceHostOptions.cs`) calls
  `AddForwardedJwtBearer` with the host's `IConfiguration` and `IHostEnvironment`, leaving
  `requireHttpsMetadata` at its default
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`, the call).
  The two Identity services set `ServiceHostAuthentication.TokenIssuer` instead
  (`.../MMCA.ADC.Identity.Service/Program.cs`, `.../MMCA.Store.Identity.Service/Program.cs`),
  which routes to the in-process `AddCommonAuthentication` (`ServiceHostBuilderExtensions.cs`, the call).
  The composed host resolves the authority fail-closed through the Common
  `configuration.GetRequiredJwtAuthority()` (`ServiceHostBuilderExtensions.cs`; `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Auth/JwtAuthorityExtensions.cs`, key
  `Authentication:JwtBearer:Authority`), and the audience fail-closed
  through the Common `JwtAudience.RequireConfigured(configuration[JwtAudience.ConfigKey])`
  (`ServiceHostBuilderExtensions.cs`; `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Auth/JwtAudience.cs`, key `Jwt:Audience`), so a host with no configured authority or audience fails at startup
  instead of booting against a hard-coded default. `GetRequiredJwtAuthority()` throws only on a
  missing value; a blank authority is rejected by `AddForwardedJwtBearer` itself
  (`ArgumentException.ThrowIfNullOrWhiteSpace(authority)` at
  `.../WebApplicationBuilderExtensions.Authentication.cs`).
- Two symmetric keys that authenticate a caller or a carried identity between services are held
  outside Identity as well, and neither can produce a user access token:
  - The service-token key (`Grpc:ServiceToken:SigningKey`, HS256) is shared by Identity with ADC's
    Engagement and Notification services and with Store's Sales service (`MMCA.ADC/infra/main.bicep`,
    `MMCA.Store/infra/main.bicep`). ADC's Conference and Store's Catalog services do not receive it. A
    holder can mint service tokens, which are validated by the separate, non-default scheme that
    `AddServiceTokenAuthentication` registers and satisfy only endpoints that name the
    `InternalCaller` or `ServiceCaller` policy, or that scheme itself; a plain `[Authorize]` endpoint never accepts one
    (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs`,
    ADR-007).
  - The origin-signing key (`MessageBus:OriginSigning`, ADR-150) is held by every ADC and Store
    service. It is an HMAC over the identity carried on a background hop and signs no JWT.
- The metadata fetch is HTTPS-only by default, and the caller supplies configuration and environment
  so the framework can resolve that: the explicit `requireHttpsMetadata` argument when it is not
  null, then the `Authentication:JwtBearer:RequireHttpsMetadata` configuration key, then `true`
  everywhere except Development (`.../WebApplicationBuilderExtensions.Authentication.cs`).
  Resolving to `false` outside Development stays legal, because an internal-ingress h2c
  authority is a real deployment shape, but it registers `InsecureJwtMetadataWarningStartupFilter`
  so the host logs one startup warning naming the key
  (`.../WebApplicationBuilderExtensions.Authentication.cs`).
- `ValidIssuer` is deliberately **not** pinned: the middleware takes the issuer from the discovery
  document, because the `authority` need not be the token's `iss` origin. Locally the authority is
  the gateway's HTTPS endpoint (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs`);
  in ADC's production deployment it is Identity's internal-ingress URL `http://${identityApp.name}`
  (`MMCA.ADC/infra/main.bicep`) while Identity issues tokens with `iss` set to the public
  gateway origin (`MMCA.ADC/infra/main.bicep`; Store: `MMCA.Store/infra/main.bicep`).
- Both validators pin `TokenValidationParameters.ValidAlgorithms` so an attacker cannot force an
  algorithm swap (for example, signing an HS256 token using an RSA public key as the HMAC secret).
  The lists live once in `JwtAlgorithms`: `Asymmetric` is RS256, PS256 and ES384, `Symmetric` is
  HS256 only, and no validator ever accepts both
  (`MMCA.Common/Source/Build/Auth/JwtAlgorithms.cs`). The **forwarded JWKS**
  validator (`AddForwardedJwtBearer`) pins `JwtAlgorithms.Asymmetric` (the JWKS path only ever
  validates Identity's asymmetric tokens, and each published key carries its own `alg`)
  (`.../WebApplicationBuilderExtensions.Authentication.cs`), and the **in-process** validator
  (`AddCommonAuthentication` -> `BuildValidationParameters`) pins `JwtAlgorithms.Asymmetric` for the
  asymmetric path or `JwtAlgorithms.Symmetric` for the HS256 one.
- `AddCommonAuthentication(configuration)` remains the in-process path: HS256 with the shared Base64
  secret (the monolith option), or an asymmetric algorithm validating against a locally configured
  public-key PEM (no JWKS fetch). It requires `RsaPublicKeyPem` for RS256 and PS256 or
  `EcPublicKeyPem` for ES384, and its error directs extracted services to `AddForwardedJwtBearer`
  instead (`.../WebApplicationBuilderExtensions.Authentication.cs`, inside
  `BuildValidationParameters`). In asymmetric mode it also accepts every
  `Jwks:AdditionalKeys` entry, the same set the JWKS document publishes (the settings are read and passed in,
  then applied as `IssuerSigningKeys`), and so does `TokenService`'s refresh-flow validation of the expired
  access token it signed (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs`, with
  `ValidAlgorithms` from `JwtAlgorithms.AcceptedFor`).

**Discovery routing and fallback.**
- Discovery is wired by the AppHost helper `WithJwksDiscovery(identity, gateway?)`. Because
  Identity listens HTTP/2-only on cleartext for h2c gRPC (ADR-012), the default HTTP/1.1 JwtBearer
  backchannel cannot reach it directly, so the authority is set to the **gateway** HTTPS origin; the gateway terminates TLS, speaks HTTP/1.1 and HTTP/2 via ALPN, and
  forwards `/.well-known/*` on to Identity. When no gateway is passed, it **falls back** to Identity's
  HTTPS endpoint directly (HTTP/2-only, so the gateway form is preferred). ADC's AppHost uses the
  two-argument gateway form for all three validating services
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`).
- Pointing the authority at the gateway is the local Aspire wiring only; Store's AppHost uses the same
  gateway form for Catalog and Sales (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`). In
  the Azure Container Apps deployments the validators set `Authentication__JwtBearer__Authority`
  to Identity's internal-ingress URL `http://${identityApp.name}` directly (ADC:
  `MMCA.ADC/infra/main.bicep`; Store: `MMCA.Store/infra/main.bicep`), where TLS terminates at the platform edge, and pair it with
  `Authentication__JwtBearer__RequireHttpsMetadata=false` in both templates, which is the shape the startup warning above exists for.
- The direct authority covers the discovery document, not the keys. Identity builds the document's
  `jwks_uri` from `Jwt:Issuer`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Endpoints/OidcDiscoveryEndpointExtensions.cs`),
  which in both deployments is the public gateway origin, so a production validator reads the
  discovery document from Identity and then fetches the key set from
  `https://<gateway>/.well-known/jwks.json`, which the gateway forwards to Identity
  (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`; `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`).
- `OpenIdConnectMetadataWarmupTask` (MMCA.Common.Aspire) pre-fetches the discovery document at
  startup through an `IHttpClientFactory` client
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Warmup/OpenIdConnectMetadataWarmupTask.cs`),
  aimed at the classic "first request fails, second succeeds" pattern on a cold, CPU-throttled
  Azure Container Apps Consumption replica. It warms the issuer and the discovery path, but it does
  not populate the JwtBearer middleware's `ConfigurationManager`, which caches discovery state
  separately and still performs its own fetch on the first authenticated request
  (`.../Warmup/OpenIdConnectMetadataWarmupTask.cs`).
- SignalR cannot send an `Authorization` header on the WebSocket upgrade, so both registration paths
  read the token from the `access_token` query string
  (`.../WebApplicationBuilderExtensions.Authentication.cs`) for requests under the
  configured `PushNotifications:HubPath` (default `/hubs/notifications`) or
  under the literal `/hubs`.

## Rationale
- **No shared user-token signing key.** Only Identity can mint user access tokens; for those tokens
  every other service holds only the public key it fetched, so a compromised non-Identity service
  cannot forge a user access token, and key rotation is configured at the issuer alone.
- **The two shared keys carry their own risk.** A compromised holder of the service-token key can forge
  a service caller, which reaches only the endpoints that admit one. A compromised holder of the
  origin-signing key, which is any service in the app, can sign an origin with any user id, roles and
  permissions on a broker message, an outbox row or an internal command, and the receiver runs that
  work as the user it names (`AmbientOrigin.BuildPrincipal` in
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`, ADR-150).
- **In Azure the isolation rests on per-app identities.** Both Bicep templates hand the private key
  only to the Identity app, but the private key is a secret in the vault all the apps use. With
  `usePerAppIdentities` at its default of `false`, every app runs as one shared identity and also loads
  that vault as a configuration source (`KeyVault__Uri`). With it `true`, each app runs as its own
  identity, meant to be granted only its own secrets, and `KeyVault__Uri` is empty
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`, ADR-061). As of 2027-01-01 the ADC and
  Store deployments both set it to `true`.
- **Rotation without a 401 wave.** Because the key set can hold more than one key, the issuer stages
  the next public key in `AdditionalKeys` before switching to it (so a validator that caches the JWKS
  document already knows it), switches signing, then keeps the previous public key published until
  every token it signed has expired (`JwksSettings.cs`). Because each key carries its own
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
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`), which reaches only
  `IHttpClientFactory` clients, so the warmup prefetch is covered
  (`.../Warmup/OpenIdConnectMetadataWarmupTask.cs`). The JwtBearer middleware's own
  `ConfigurationManager` fetch is separate (`OpenIdConnectMetadataWarmupTask.cs`), and
  `AddForwardedJwtBearerCore` sets no `Backchannel` or `BackchannelHttpHandler`
  (`.../WebApplicationBuilderExtensions.Authentication.cs`), so that fetch does not run
  through a Common-registered resilience pipeline; what retry, if any, applies to it is left to
  the framework's default backchannel. ADR-009 itself does not address discovery.
- **Transport coupling.** Locally, Identity's HTTP/2-only cleartext endpoint (ADR-012) forces discovery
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
  on the JWT bearer handler's metadata refresh interval (`JwksSettings.cs`). A rotation is
  therefore a sequence of configuration deploys, not one change.

## Revision (2026-10-01)
No decision or rationale changed. The `AddForwardedJwtBearer` registration lives in the partial file
`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`.

## Revision (2026-10-06)
Anchor-only refresh; no decision, rationale or behavior changed.
- The code references in this ADR were re-checked against the source.
- The ADC Conference service call is cited at `Program.cs`, where `services.AddForwardedJwtBearer(` starts.
- All other anchors in the live sections were re-verified against current source and are unchanged.

## Revision (2026-10-07)
Re-verified against current source. The signing model, the validator registration, the
`RequireHttpsMetadata` resolution and the decision not to pin `ValidIssuer` are unchanged; three
statements about discovery routing, the warmup task and discovery resilience were overstated and
are now scoped to what source shows.
1. Gateway-routed discovery is the local Aspire wiring
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`). The production validators use
   Identity's internal-ingress authority directly (ADC: `MMCA.ADC/infra/main.bicep`; Store: `MMCA.Store/infra/main.bicep`) with `RequireHttpsMetadata=false`
   (ADC:; Store:). The Decision bullet, the
   `ValidIssuer` bullet (whose example authority was the Aspire service-discovery URL; it now names
   the gateway endpoint locally and the internal-ingress URL in production, against the public
   `Jwt__Issuer` at `MMCA.ADC/infra/main.bicep`), the Transport coupling trade-off and the
   ADR-012 entry under Related now say so.
2. The warmup bullet no longer says the first authenticated request skips the discovery round trip:
   the middleware's `ConfigurationManager` still performs its own fetch
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Warmup/OpenIdConnectMetadataWarmupTask.cs`),
   and the Discovery trade-off now says the warmup reduces rather than absorbs the cold-start cost.
3. The Discovery trade-off no longer credits ADR-009 with covering the discovery fetch. The
   standard resilience handler is attached through `ConfigureHttpClientDefaults`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`) and so reaches the
   `IHttpClientFactory` client the warmup task uses (`.../Warmup/OpenIdConnectMetadataWarmupTask.cs`);
   `AddForwardedJwtBearerCore` sets no backchannel
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`),
   so the middleware's own `ConfigurationManager` fetch is outside that pipeline. The ADR-009 entry
   under Related now says so.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The signing model, the validator registration, the `RequireHttpsMetadata`
resolution, the local gateway-routed discovery, the production internal-ingress authority and the warmup
task's scope are unchanged.
1. The code references in this ADR were re-checked against the source. `WithJwksDiscovery` selects the gateway
   (or Identity) `https` endpoint and sets `Authentication__JwtBearer__Authority`. In both Bicep files the
   validators get `Authentication__JwtBearer__Authority` with `RequireHttpsMetadata=false`.
   `OpenIdConnectMetadataWarmupTask` takes its `IHttpClientFactory`, creates the client, and remarks on the
   middleware's separate `ConfigurationManager` fetch.

## Revision (2026-10-26)
Re-verified against current source. The signing model, the validator registration (all five services still
pass `JwtAudience.RequireConfigured(builder.Configuration[JwtAudience.ConfigKey])`, the host configuration and
environment, and leave `requireHttpsMetadata` at its default), the `RequireHttpsMetadata` resolution, the
local gateway-routed discovery, the production internal-ingress authority, the public `Jwt__Issuer` and the
warmup task's scope are unchanged.
1. The code references in this ADR were re-checked against the source. `WithJwksDiscovery` selects the gateway
   (or Identity) `https` endpoint and sets `Authentication__JwtBearer__Authority`. In both Bicep files the
   validators get `Authentication__JwtBearer__Authority` with `RequireHttpsMetadata=false`.
   `AddServiceDefaults()` calls `ConfigureHttpClientDefaults` and attaches `AddStandardResilienceHandler`.
   `OpenIdConnectMetadataWarmupTask` takes its `IHttpClientFactory`, creates the client, and remarks on the
   middleware's separate `ConfigurationManager` fetch.

## Revision (2026-10-28)
Re-verified against current source. The signing model, the validator registration, the `RequireHttpsMetadata`
resolution, the local gateway-routed discovery, the production internal-ingress authority, the public
`Jwt__Issuer` and the warmup task's scope are unchanged; the Decision section now records that the authority,
like the audience, is resolved fail-closed.
1. The validator bullet now names the authority guard. All five services resolve the
   authority through `builder.Configuration.GetRequiredJwtAuthority()` (the ADC services pass it
   inline as the `authority:` argument; the Store services first assign it to a local
   `jwtAuthority`)
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`, `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`, `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`, `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`, `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`), and that method throws
   `InvalidOperationException` when `Authentication:JwtBearer:Authority` is absent
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Auth/JwtAuthorityExtensions.cs`); a blank value passes that method and is rejected by
   `AddForwardedJwtBearer` at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`.
2. The code references in this ADR were re-checked against the source. In both Bicep files the validators get
   `Authentication__JwtBearer__Authority` with `RequireHttpsMetadata=false`. `services.AddForwardedJwtBearer(`
   still starts at the five `Program.cs` lines the Decision section cites; `WithJwksDiscovery` still sets the
   authority; the `AddForwardedJwtBearer` signature, `RequireHttpsMetadata` resolution and warning-filter
   registration in `WebApplicationBuilderExtensions.Authentication.cs` are unchanged.

## Revision (2026-11-04)
MMCA.Common 1.277.0 lets the JWKS document publish more than one key. The signing model, the
validator registration, discovery and the pinned algorithms are unchanged.
1. `JwksSettings.AdditionalKeys` lists further public keys, each a `JwksAdditionalKey` with a `kid`
   and an inline PEM or a path
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwksSettings.cs`).
   `RsaJwksProvider` publishes the current key first and the additional keys after it, in order
   (`.../Auth/RsaJwksProvider.cs`); signing stays on the current key
   (`.../Auth/TokenService.cs`).
2. Every local validator accepts the published set: the RS256 in-process validator
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`) and `TokenService`'s refresh-flow validation (`TokenService.cs`). Forwarded
   validators see the extra keys through the JWKS document they already fetch.
3. `JwksSettings` implements `IValidatableObject` (`JwksSettings.cs`): an additional key with a
   missing or over-64-character `kid`, a `kid` that repeats another entry or the current `KeyId`, or
   key material that is absent or does not load fails options validation at startup
   (`JwksSettings.cs`).
4. The HS256 service-token path has no published key set and is unchanged
   (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs`).
5. ADC's operational rotation procedure is its runbook (`MMCA.ADC/infra/OPERATIONS.md`).

## Revision (2026-11-23)
Re-verified against current source. The signing model, the pinned algorithms, the fail-closed authority and
audience guards, the `RequireHttpsMetadata` resolution, the local gateway-routed discovery, the production
internal-ingress authority and the published key set are unchanged; the place the validating services register
the JWT bearer moved.
1. The five validating services no longer call `AddForwardedJwtBearer` from their own `Program.cs`.
   Each calls `builder.AddMmcaServiceHost(new() ...)`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`, `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`, `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`, `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`, `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`), and the composed host calls
   `AddForwardedJwtBearer` with `GetRequiredJwtAuthority()`, `JwtAudience.RequireConfigured(...)`,
   the configuration and the environment, leaving `requireHttpsMetadata` at its default
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`).
   That branch is the default (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MmcaServiceHostOptions.cs`).
   The 2026-10-28 statement that the call still starts at the five `Program.cs` lines no longer holds.
2. The Identity services take the other branch: they set `ServiceHostAuthentication.TokenIssuer`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`), which registers
   `AddCommonAuthentication` (`ServiceHostBuilderExtensions.cs`). The validator bullet in
   the Decision section now says so.
3. The code references in this ADR were re-checked against the source. `TokenService`
   applies the additional validation keys as `IssuerSigningKeys` in `GetPrincipalFromExpiredToken`; signing
   stays on the current key, built by `BuildRsaCredentials`. `WithJwksDiscovery` selects the gateway (or
   Identity) `https` endpoint and sets `Authentication__JwtBearer__Authority`. In both Bicep files the
   validators get `Authentication__JwtBearer__Authority` with `RequireHttpsMetadata=false`.
   `AddServiceDefaults()` calls `ConfigureHttpClientDefaults` and attaches `AddStandardResilienceHandler`. The
   HS256 service-token validator pins `ValidAlgorithms = [HmacSha256]`, inside `ConfigureServiceTokenBearer`;
   there is still no published key set. ADC's rotation runbook is the `## JWKS signing-key rotation` section
   at `MMCA.ADC/infra/OPERATIONS.md`.

## Revision (2026-12-06)
Re-verified against current source. The decision (Identity alone holds signing key material, validators fetch
the public keys through JWKS / OIDC discovery, HS256 stays the in-process monolith option, `ValidIssuer` is
not pinned), the fail-closed authority and audience guards, the `RequireHttpsMetadata` resolution, the local
gateway-routed discovery, the production internal-ingress authority and the staged rotation are unchanged.
What moved is the asymmetric algorithm set, which ADR-149 widened beyond RS256.
1. The asymmetric path is no longer RS256-only. `JwtSigningAlgorithm` holds HS256, RS256 (the
   default), PS256 and ES384
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSigningAlgorithm.cs`; default at `.../Auth/JwtSettings.cs`). The Decision lead and the issuer bullet now say so and
   link ADR-149.
2. The pinned algorithms are the shared lists in
   `MMCA.Common/Source/Build/Auth/JwtAlgorithms.cs`: `Asymmetric` (RS256, PS256, ES384) and
   `Symmetric` (HS256 only), and no validator accepts both. The forwarded validator
   pins `Asymmetric`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`)
   and the in-process validator pins `Asymmetric` or `Symmetric`, so the
   anti-swap rationale holds; the ValidAlgorithms bullet no longer says `[RS256]`.
3. Published and additional keys can be RSA or EC. The current key's PEM resolves by algorithm,
   with `EcPublicKeyPem` for ES384
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/RsaJwksProvider.cs`), each JWK is
   published with its own `alg`, and `JwksAdditionalKey` (`.../Auth/JwksSettings.cs`)
   carries `Algorithm` (default RS256) and `EcPublicKeyPem`. `JwksSettings.Validate` now also rejects an additional key whose algorithm is not asymmetric or
   that lacks the key material its algorithm reads, alongside the `kid` length
   and duplicate checks seeded with the current `KeyId`.
4. The in-process validator requires `RsaPublicKeyPem` for RS256 and PS256 or `EcPublicKeyPem` for
   ES384 (`WebApplicationBuilderExtensions.Authentication.cs`); the bullet no longer names
   the RSA key alone.
5. The code references in this ADR were re-checked against the source. `RsaJwksProvider` returns an empty set
   when disabled or with no PEM, and otherwise the current key and the additional keys.
   `AddForwardedJwtBearerCore` sets no `Backchannel`. `TokenService` applies the additional keys with
   `ValidAlgorithms` (`AcceptedFor`) in `GetPrincipalFromExpiredToken`; signing stays on the current key,
   built by `BuildAsymmetricCredentials`. `AddServiceDefaults()` calls `ConfigureHttpClientDefaults` and
   attaches `AddStandardResilienceHandler`; the warmup task's `IHttpClientFactory`, `CreateClient` and
   separate-fetch remarks are unchanged. `WithJwksDiscovery` selects the gateway (or Identity) `https`
   endpoint and sets `Authentication__JwtBearer__Authority`. In both Bicep files the validators get
   `Authentication__JwtBearer__Authority` with `RequireHttpsMetadata=false`. The HS256 service-token validator
   pins `ValidAlgorithms = [HmacSha256]`, inside `ConfigureServiceTokenBearer`. ADC's rotation runbook is the
   `## JWKS signing-key rotation` section at `MMCA.ADC/infra/OPERATIONS.md`.

## Revision (2026-12-08)
Re-verified against current source. The decision, the validator wiring, the production internal-ingress
authority (`http://${identityApp.name}` with `RequireHttpsMetadata=false`), the public-gateway `Jwt__Issuer`
and the Polly coverage (factory-registered `HttpClient`s only) are unchanged.
1. The code references in this ADR were re-checked against the source. In both Bicep files the validators get
   `Authentication__JwtBearer__Authority` with `RequireHttpsMetadata=false`. `AddServiceDefaults()` calls
   `ConfigureHttpClientDefaults` and attaches `AddStandardResilienceHandler`.

## Revision (2026-12-18)
Re-verified against current source. The signing model, the pinned algorithms, the validator wiring,
the fail-closed authority and audience guards, the `RequireHttpsMetadata` resolution, the production
internal-ingress authority and the staged rotation are unchanged. Two statements are corrected: what
the production authority removes from the gateway path, and which request paths accept a query-string
token. The earlier revisions above keep the anchors that were true on their dates.
1. The internal-ingress authority does not take key retrieval off the gateway. The validators read the
   discovery document from `http://${identityApp.name}`, but its `jwks_uri` is `Jwt:Issuer` plus
   `/.well-known/jwks.json`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Endpoints/OidcDiscoveryEndpointExtensions.cs`),
   and `Jwt__Issuer` is the public gateway origin (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). Both gateways route that path to Identity
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`, `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`). The Decision section has a
   bullet for this, and the Transport coupling trade-off no longer says the coupling is removed. This
   is read from source and Bicep, not observed on live traffic.
2. The SignalR bullet now says the `access_token` query parameter is accepted under the configured
   `PushNotifications:HubPath` (default `/hubs/notifications`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs`)
   or under the literal `/hubs`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`), on both registration paths.
3. The code references in this ADR were re-checked against the source. In both Bicep files the validators get
   `Authentication__JwtBearer__Authority` with `RequireHttpsMetadata=false`. ADC's rotation runbook is the
   `## JWKS signing-key rotation` section at `MMCA.ADC/infra/OPERATIONS.md`.

## Revision (2027-01-01)
Re-verified against current source. The signing model, the pinned algorithms, the validator wiring, the
fail-closed authority and audience guards, the production internal-ingress authority and the staged
rotation are unchanged. Two statements were too broad and are now scoped to what source shows: which
keys live outside Identity, and which service's transport forces gateway-routed discovery.
1. Only the key that signs user access tokens is exclusive to Identity. ADC's Engagement and
   Notification services and Store's Sales service also receive the shared HS256 service-token key,
   `Grpc__ServiceToken__SigningKey` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`).
   Tokens signed with it satisfy only an endpoint that names the `InternalCaller` or
   `ServiceCaller` policy that `AddServiceTokenAuthentication` registers, or the service scheme itself
   (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs`).
   Every service in both apps also receives the origin-signing key, which signs no JWT. The Decision
   section names both keys, and the Rationale now limits its claim to user access tokens and says
   what a compromised holder of each key can forge.
2. The Rationale now states that in Azure the isolation depends on `usePerAppIdentities`, which
   defaults to `false` in both Bicep files and is set to `true` for both deployments as of this date.
   That records the deployment setting; the live role assignments were not inspected.
3. Gateway-routed discovery is attributed to Identity's HTTP/2-only cleartext endpoint
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json`,
   `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/appsettings.json`), not to every extracted
   service: ADC's Notification and Store's Sales services use `Http1AndHttp2` on their default
   endpoint and keep a second HTTP/2-only `grpc` endpoint (`appsettings.json` in
   `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service` and
   `MMCA.Store/Source/Services/MMCA.Store.Sales.Service`).

## Related
ADR-007 (gRPC calls forward the validated JWT downstream via `JwtForwardingClientInterceptor`),
ADR-008 (the extraction that split issuer and validator into separate processes), ADR-012 (the
HTTP/2-only transport on Identity's endpoint that forces gateway-routed discovery in the local Aspire wiring), ADR-009
(resilience; its Polly pipeline covers the warmup prefetch, not the middleware's own discovery
fetch), ADR-149 (crypto agility: builds on this ADR with the PS256 and ES384 algorithms, EC keys,
per-key algorithms and algorithm-changing rotation), ADR-061 (the Key Vault secrets and per-app
identities that keep the private key with Identity), ADR-150 (the origin-signing key).
