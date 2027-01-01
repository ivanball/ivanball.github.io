# ADR-149: Crypto Agility for Token Signing (a Key-Size Floor, kid Rotation, Derived Discovery)

## Status
Accepted (2026-12-04). Released in MMCA.Common v1.332.0 (`MMCA.Common/CHANGELOG.md`, the tokens-and-keys
entry, the algorithm entry, the discovery entry) and deployed to MMCA.ADC and MMCA.Store production on
2026-12-04. Builds on [ADR-004](004-authentication-dual-fetch.md) (services validate Identity's tokens through
JWKS and OIDC discovery) and [ADR-050](050-jwt-refresh-token-rotation.md) (the refresh-token lifetime that
bounds a rotation's overlap). Revised 2026-12-18: the predecessor 2048-bit key is retired in both apps
(2026-12-06), and the deploy-time JWKS rotation guard and the boundary with
[ADR-150](150-authenticated-origin-on-background-hops.md) are recorded. Revised 2026-12-25 (MMCA.Common
v1.356.0): the start-up check also refuses a key it cannot read, and an EC key that is not on P-384 fails in every
environment. Revised 2027-01-01: the start-up check's scope is stated per key: only the `Jwt` keys the signing algorithm
reads are measured, the current JWKS key only while publishing is enabled, and an unset signing key or an
additional key that is missing its material or does not load fails in every environment.

## Context
The NSA advisory of 2026-12-02 set a 3072-bit interim floor for classical RSA. Both production Identity
hosts signed RS256 with a 2048-bit key at the time (measured 2026-12-03). Three forces shaped the answer:

- **A key change must not sign everyone out.** Every service validates through JWKS
  ([ADR-004](004-authentication-dual-fetch.md)), and a token signed by the outgoing key stays live until it
  expires. Replacing the key in one step rejects every live token, which is the right move after a leak
  (`MMCA.ADC/infra/OPERATIONS.md`, `MMCA.Store/infra/OPERATIONS.md`: hard cut, no overlap) and the
  wrong one for a planned change.
- **A floor that lives only in a runbook drifts.** Nothing in the framework stopped a host from starting
  with a 2048-bit key, or from generating one for a new environment.
- **The next algorithm is not known yet.** A later move to PS256, an elliptic-curve key or a
  post-quantum signature should not need a framework change in every place that names the algorithm.
  Before v1.332.0 discovery advertised a fixed RS256.

## Decision
1. **A key-strength check at start-up, with the RSA size floor enforced outside Development.** `JwtSettings.MinimumRsaKeySizeBits`
   (`Jwt:MinimumRsaKeySizeBits`) defaults to 3072 and cannot be configured below 2048
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs`, `[Range(2048, int.MaxValue)]`). `JwtKeyStrengthValidator` measures the signing and validation keys
   that `Jwt:SigningAlgorithm` reads (the RSA pair for RS256 and PS256, the EC pair for ES384, none for HS256)
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Auth/JwtKeyStrengthValidator.cs`) and
   `JwksKeyStrengthValidator` the current JWKS key while `Jwks:Enabled` is true, and every additional key
   whether or not publishing is enabled, against the same floor
   (`.../Startup/Auth/JwksKeyStrengthValidator.cs`). The measure is `JwtKeyMaterial.StrengthShortfall`:
   an RSA modulus below the floor, or an EC key not on P-384
   (`MMCA.Common/Source/Build/Auth/JwtKeyMaterial.cs`). A measured key that cannot be parsed (a placeholder, a
   damaged PEM or a key of the other type) is a finding too. In Development an RSA shortfall on any key, or an
   unparsable `Jwt` key or current JWKS key, logs a warning; elsewhere it fails options validation and the host
   does not start. An EC key that is not on P-384 fails in every environment, because ES384 cannot use it
   (`JwtKeyStrengthValidator.cs`). Two more failures apply in every environment: a signing key left unset for
   its algorithm (`JwtSettings.Validate`), and a `Jwks:AdditionalKeys` entry with no key material for its
   algorithm, or whose key does not load (`JwksSettings.Validate`,
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwksSettings.cs`).
   Start-up does not catch an unset `Jwt` validation key, which fails when the bearer options are first built
   (`BuildValidationParameters`,
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`).
   Nor does it catch a current JWKS key with no material: an unset key or an empty file at
   `Jwks:RsaPublicKeyPath` publishes an empty key set, and a file there that cannot be read fails at the first
   use of the key set (`RsaJwksProvider.BuildKeySet`, `JwksKeyStrengthValidator.ReadIfPresent`).
   The floor may drop to 2048 only as a temporary override while an older public key is still configured
   for a rotation (step 2 below), and it returns to 3072 when that key is removed.
2. **Rotation by `kid`, with the outgoing public key published beside the new one.** Identity signs with
   the current key under `Jwks:KeyId` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs`).
   `Jwks:AdditionalKeys` publishes further public keys that are never used to sign
   (`.../Auth/JwksSettings.cs`); each entry has its own `KeyId`, an `Algorithm` defaulting to RS256 and its key material, and options validation refuses a repeated or missing kid. `RsaJwksProvider` publishes the current key first and each additional key after it
   (`.../Auth/RsaJwksProvider.cs`), so a validator that ignores `kid` still gets the signing key,
   and every local validator accepts the additional keys (`JwksSettings.cs`). Both apps wire this
   in Bicep: `jwksKeyId` names the current kid (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`),
   `previousJwksKeyId` the outgoing one (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`),
   and when a previous public key is supplied (`hasPreviousRsaKey`, `MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`) the Identity app gets `Jwks__AdditionalKeys__0__KeyId`,
   `__Algorithm` (`RS256`), `__RsaPublicKeyPem` and `Jwt__MinimumRsaKeySizeBits` = `2048`
   (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). Before
   `arm-deploy`, a "JWKS rotation guard" step in each `deploy.yml` checks the pair
   (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`):
   when a previous key is passed and the deploy changes the signing kid, `previousJwksKeyId` must equal
   the kid the live JWKS publishes first, or the deploy fails. Start-up validation cannot catch that
   mistake, because two distinct kids load fine. The guard has nothing to check when no previous key is
   passed, and skips with a warning when the live JWKS cannot be read.
3. **Discovery advertises what the JWKS publishes.** `id_token_signing_alg_values_supported` is the distinct
   `alg` values of the published keys, current key first, and RS256 only when no provider or no key is
   configured
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Endpoints/OidcDiscoveryEndpointExtensions.cs`).
   The JWKS carries `alg` per key (`RsaJwksProvider.cs`, passed for the current key and each additional key).
   A rotation to another algorithm therefore changes configuration only: the new key's algorithm appears in
   discovery the moment it is published. `Jwt:SigningAlgorithm` accepts RS256 (default), PS256, ES384 (P-384
   only) and HS256 (`MMCA.Common/CHANGELOG.md`), and asymmetric validators accept exactly RS256, PS256 and
   ES384 (`MMCA.Common/Source/Build/Auth/JwtAlgorithms.cs`). Both well-known documents are served with
   `Cache-Control: public, max-age=300` (`.../Startup/Endpoints/JwksEndpointExtensions.cs`).
4. **Post-quantum items are watched, not adopted.** ML-DSA token signing is deliberately not adopted. The
   Azure Container Apps edge in front of both apps does not negotiate the hybrid `X25519MLKEM768` key
   exchange and still accepts TLS 1.2 (measured 2026-12-03/04); that is a platform limit, not fixable in
   application code, and is watched.

## Rationale
- **The floor in code survives every environment.** A host that signs with an RSA key starts outside
  Development only when that key meets the configured floor, so a new environment cannot be provisioned
  with a 2048-bit signing key by accident. Development tolerates a short RSA key or a placeholder `Jwt` key
  with a warning, so a fresh clone starts, and the framework's own test keys are 3072-bit
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Support/JwtTokenGenerator.cs`, `.../MMCA.Common.Testing.Aspire/Preconditions/EphemeralRsaKeyPair.cs`).
- **The override is bound to the reason for it.** The 2048 floor is set in the same Bicep condition that
  publishes the previous key, so it cannot outlive the rotation that needs it.
- **`kid` rotation keeps live tokens valid.** Tokens signed before the switch validate against the
  additional key until they expire; tokens signed after it carry the new kid, and a peer refreshes a cached
  JWKS on the first unknown kid (`MMCA.Store/infra/OPERATIONS.md`, `MMCA.ADC/infra/OPERATIONS.md`).
- **Derived discovery removes a place to forget.** An algorithm list hard-coded in discovery would have to
  change in step with every key; derived from the JWKS, it cannot disagree with it.

## Trade-offs
- **Two keys are trusted for a window.** During the overlap a token signed by the outgoing key is still
  accepted; the runbooks set that window at one refresh-token lifetime (7 days, `MMCA.Store/infra/OPERATIONS.md`, `MMCA.ADC/infra/OPERATIONS.md`; `RefreshTokenExpirationDays` defaults to 7 at
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs`).
- **A manual removal step.** The overlap ends only when an operator deletes the previous key and redeploys;
  nothing expires it automatically.
- **Breaking for consumers.** A non-Development host with a key below 3072 bits fails to start after the
  upgrade until it rotates or sets the override (`MMCA.Common/UPGRADING.md`). The JWT validators' clock
  skew also drops to 30 seconds (`MMCA.Common/Source/Build/Auth/JwtAlgorithms.cs`).

## Alternatives rejected
- **Immediate switch to a 3072-bit key with no overlap** (2026-12-03). Simplest, but every live access and
  refresh token stops validating at once, which signs every user of both apps out. It stays the procedure
  for a leaked key, where that is the point. Revisit only for a leak.
- **ES256** (2026-12-03). A P-256 key changes the algorithm every validator and client must accept and
  gives a smaller margin than the advisory family asks for; the framework's elliptic-curve option is
  ES384 on P-384 only (`JwtKeyMaterial.cs`). RS256 at 3072 bits is a drop-in change. Revisit if
  token size or signing cost becomes a measured problem, and then as ES384.
- **ML-DSA signing now** (2026-12-03). No validator in the framework accepts an ML-DSA algorithm
  (`JwtAlgorithms.cs`), so adopting it means every service and client validating a new algorithm at
  once, for a threat (forged tokens from a quantum adversary) that does not outlive a token's lifetime.
  Revisit when the token libraries the validators use support an ML-DSA JWS algorithm; the derived
  discovery and per-key `Algorithm` above mean that move is a rotation, not a redesign.

## Consequences
- **Production state** (measured 2026-12-18): each production JWKS publishes exactly one key, RS256 at
  3072 bits, under the new kid (`mmca-adc-2026-12`, `MMCA.ADC/infra/main.bicep`; `mmca-store-2026-12`, `MMCA.Store/infra/main.bicep`).
- **The predecessor key is retired in both apps.** The first production deploys without the previous
  2048-bit key ran on 2026-12-06 (Store deploy run 47675092374, ADC deploy run 47677327172), two days
  after the switch and so earlier than the 7-day window the runbooks prescribe. With no previous key
  passed, `hasPreviousRsaKey` is false, so neither the additional key nor the 2048 override is set and
  the 3072-bit floor applies. The Bicep wiring stays in place for the next rotation, and the removal
  step is in the runbooks (`MMCA.Store/infra/OPERATIONS.md`, `MMCA.ADC/infra/OPERATIONS.md`): "JWKS signing-key rotation" in
  `MMCA.ADC/infra/OPERATIONS.md` and "JWKS signing-key rotation (planned)" in
  `MMCA.Store/infra/OPERATIONS.md`.
- **Token keys are not the only signing keys.** The origin carried on background hops is signed with a
  separate symmetric key
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs`), so
  it is outside the JWKS, the discovery document and the RSA floor described here;
  [ADR-150](150-authenticated-origin-on-background-hops.md) owns it.
- **Consumer adoption**: generate 3072-bit pairs, and rotate with the previous public key as a
  `Jwks:AdditionalKeys` entry and the 2048 override only while it is configured (`MMCA.Common/UPGRADING.md`).
- **Watch**: the Container Apps edge for hybrid post-quantum key exchange and a TLS 1.3 minimum; the token
  libraries for ML-DSA support.

## Revision (2026-12-06)
Re-verified against current source. The decision, the key-size floor, the `kid` rotation wiring and the
derived discovery are unchanged. Production state (the 2026-12-04 deploy, the served 3072-bit key, the edge
TLS measurements) is live state and is not re-measured here.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision, the key-size floor, the `kid` rotation wiring and the
derived discovery are unchanged. Production state (the 2026-12-04 deploy, the served 3072-bit key, the edge
TLS measurements, the pending 2026-12-11 removal step) is live state and is not re-measured here; source
confirms only the kid names.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision, the key-size floor, the `kid` rotation wiring and
the derived discovery are unchanged. What moved is the rotation itself: the predecessor key is retired
in both apps, which the 2026-12-08 revision still called pending. The live sections also gain the
deploy-time rotation guard and the boundary with ADR-150. The edge TLS measurements are live state and
are not re-measured here.

1. **The predecessor key is retired, since 2026-12-06.** The last deploys that passed the previous key
   (Store run 47664110063, ADC run 47606482317) and the first that did not (Store run 47675092374, ADC
   run 47677327172) all ran that day. That ADC run ended in failure on the SQL audit diagnostic
   settings, but the key removal applied: the MMCA.ADC PR #403 description records that the JWKS served
   only the 3072-bit key after it. Run 47681957264 (PR #403) is the first successful ADC deploy without
   the previous key. The overlap was therefore two days, not the 7 days the runbooks
   prescribe; the reason is not recorded in source. The audit read of the live JWKS on 2026-12-18 found
   one key per app, the 3072-bit RS256 one. Consequences states the result.
2. **Decision 2 now describes the JWKS rotation guard** that both deploy pipelines run before
   `arm-deploy` (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`; runbook text
   `MMCA.ADC/infra/OPERATIONS.md`, `MMCA.Store/infra/OPERATIONS.md`).
3. **Consequences now names the boundary with
   [ADR-150](150-authenticated-origin-on-background-hops.md)**: background-hop origin signing uses its own
   symmetric key (`OriginSigner.cs`), not the token keys.
4. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The decision, the key-size floor, the `kid` rotation wiring and the
derived discovery are unchanged. Decision 1 now states which keys the start-up check covers, what it does not
catch, and where Development is not permissive; the first Rationale item is narrowed to match. Production state
(the served keys, the edge TLS measurements) is live state and is not re-measured here.

1. **An additional key that does not load fails in Development too.** `JwksSettings.Validate`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwksSettings.cs`) refuses an entry with no key
   material, or whose key cannot be loaded, without looking at the environment. The Development warning
   covers an unparsable `Jwt` key or current JWKS key, and an RSA key below the floor.
2. **The current JWKS key is checked only while publishing is enabled.** `JwksKeyStrengthValidator.Validate`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Auth/JwksKeyStrengthValidator.cs`) skips it when
   `Jwks:Enabled` is false and always checks the additional keys. An unreadable file at the current key's
   `Jwks:RsaPublicKeyPath` is left to the loader, which fails at first use; an empty one publishes an empty
   key set (`RsaJwksProvider.BuildKeySet`).
3. **Only the `Jwt` keys the algorithm reads are measured.** `JwtKeyStrengthValidator.Validate` checks the RSA
   pair under RS256 and PS256, the EC pair under ES384 and nothing under HS256, so a placeholder RSA key on
   an HS256 host does not stop it.
4. **An unset signing key and an unset validation key fail at different times.** `JwtSettings.Validate`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs`) refuses an unset signing key at
   start-up in every environment. It does not ask for the validation key, which `BuildValidationParameters`
   refuses when the bearer options are first built.

## Related
[ADR-004](004-authentication-dual-fetch.md) (JWKS and discovery validation),
[ADR-050](050-jwt-refresh-token-rotation.md) (refresh-token rotation and lifetime),
[ADR-140](140-machine-clients-oauth-client-credentials.md) (machine tokens are signed by the same key),
[ADR-150](150-authenticated-origin-on-background-hops.md) (origin signing on background hops, with its own
key).
