# ADR-149: Crypto Agility for Token Signing (a Key-Size Floor, kid Rotation, Derived Discovery)

## Status
Accepted (2026-12-04). Released in MMCA.Common v1.332.0 (`MMCA.Common/CHANGELOG.md:297`, the tokens-and-keys
entry at `:303`, the algorithm entry at `:313`, the discovery entry at `:322`) and deployed to MMCA.ADC and
MMCA.Store production on 2026-12-04. Builds on [ADR-004](004-authentication-dual-fetch.md) (services
validate Identity's tokens through JWKS and OIDC discovery) and [ADR-050](050-jwt-refresh-token-rotation.md)
(the refresh-token lifetime that bounds a rotation's overlap). Revised 2026-12-06: anchors refreshed after
the v1.335.0 to v1.338.0 releases and the infra and runbook edits that moved them. Revised 2026-12-08:
anchors refreshed after the v1.339.0 release and the ADC infra edits that moved them. Revised 2026-12-18:
the predecessor 2048-bit key is retired in both apps (2026-12-06), and the deploy-time JWKS rotation
guard and the boundary with [ADR-150](150-authenticated-origin-on-background-hops.md) are recorded.

## Context
The NSA advisory of 2026-12-02 set a 3072-bit interim floor for classical RSA. Both production Identity
hosts signed RS256 with a 2048-bit key at the time (measured 2026-12-03). Three forces shaped the answer:

- **A key change must not sign everyone out.** Every service validates through JWKS
  ([ADR-004](004-authentication-dual-fetch.md)), and a token signed by the outgoing key stays live until it
  expires. Replacing the key in one step rejects every live token, which is the right move after a leak
  (`MMCA.ADC/infra/OPERATIONS.md:956`, `MMCA.Store/infra/OPERATIONS.md:646`: hard cut, no overlap) and the
  wrong one for a planned change.
- **A floor that lives only in a runbook drifts.** Nothing in the framework stopped a host from starting
  with a 2048-bit key, or from generating one for a new environment.
- **The next algorithm is not known yet.** A later move to PS256, an elliptic-curve key or a
  post-quantum signature should not need a framework change in every place that names the algorithm.
  Before v1.332.0 discovery advertised a fixed RS256.

## Decision
1. **A key-strength floor enforced at start-up, outside Development.** `JwtSettings.MinimumRsaKeySizeBits`
   (`Jwt:MinimumRsaKeySizeBits`) defaults to 3072 and cannot be configured below 2048
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs:74-81`, `[Range(2048, int.MaxValue)]`
   at `:80`). `JwtKeyStrengthValidator` measures the signing and validation keys
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Auth/JwtKeyStrengthValidator.cs:43-49`) and
   `JwksKeyStrengthValidator` every JWKS key, the additional ones included, against the same floor
   (`.../Startup/Auth/JwksKeyStrengthValidator.cs:31`). The measure is `JwtKeyMaterial.StrengthShortfall`:
   an RSA modulus below the floor, or an EC key not on P-384
   (`MMCA.Common/Source/Build/Auth/JwtKeyMaterial.cs:98-124`). In Development a shortfall logs one warning;
   elsewhere it fails options validation and the host does not start (`JwtKeyStrengthValidator.cs:102-108`).
   The floor may drop to 2048 only as a temporary override while an older public key is still configured
   for a rotation (step 2 below), and it returns to 3072 when that key is removed.
2. **Rotation by `kid`, with the outgoing public key published beside the new one.** Identity signs with
   the current key under `Jwks:KeyId` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs:98`).
   `Jwks:AdditionalKeys` publishes further public keys that are never used to sign
   (`.../Auth/JwksSettings.cs:81`); each entry has its own `KeyId`, an `Algorithm` defaulting to RS256
   (`:219`) and its key material, and options validation refuses a repeated or missing kid
   (`:93-110`). `RsaJwksProvider` publishes the current key first and each additional key after it
   (`.../Auth/RsaJwksProvider.cs:59-66`), so a validator that ignores `kid` still gets the signing key,
   and every local validator accepts the additional keys (`JwksSettings.cs:179-184`). Both apps wire this
   in Bicep: `jwksKeyId` names the current kid (`MMCA.ADC/infra/main.bicep:70`, `MMCA.Store/infra/main.bicep:78`),
   `previousJwksKeyId` the outgoing one (`MMCA.ADC/infra/main.bicep:210`, `MMCA.Store/infra/main.bicep:167`),
   and when a previous public key is supplied (`hasPreviousRsaKey`, `MMCA.ADC/infra/main.bicep:207`,
   `MMCA.Store/infra/main.bicep:164`) the Identity app gets `Jwks__AdditionalKeys__0__KeyId`,
   `__Algorithm` (`RS256`), `__RsaPublicKeyPem` and `Jwt__MinimumRsaKeySizeBits` = `2048`
   (`MMCA.ADC/infra/main.bicep:2879-2884`, `MMCA.Store/infra/main.bicep:2529-2534`). Before
   `arm-deploy`, a "JWKS rotation guard" step in each `deploy.yml` checks the pair
   (`MMCA.ADC/.github/workflows/deploy.yml:2229-2267`, `MMCA.Store/.github/workflows/deploy.yml:1938-1981`):
   when a previous key is passed and the deploy changes the signing kid, `previousJwksKeyId` must equal
   the kid the live JWKS publishes first, or the deploy fails. Start-up validation cannot catch that
   mistake, because two distinct kids load fine. The guard has nothing to check when no previous key is
   passed, and skips with a warning when the live JWKS cannot be read.
3. **Discovery advertises what the JWKS publishes.** `id_token_signing_alg_values_supported` is the distinct
   `alg` values of the published keys, current key first, and RS256 only when no provider or no key is
   configured (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Endpoints/OidcDiscoveryEndpointExtensions.cs:33`,
   `:132`, `:142-150`). The JWKS carries `alg` per key (`RsaJwksProvider.cs:88`, passed for the current
   key at `:59` and each additional key at `:65`). A rotation to another algorithm therefore changes
   configuration only: the new key's algorithm appears in discovery the moment it is published. `Jwt:SigningAlgorithm` accepts RS256 (default), PS256, ES384 (P-384 only) and HS256
   (`MMCA.Common/CHANGELOG.md:313`), and asymmetric validators accept exactly RS256, PS256 and ES384
   (`MMCA.Common/Source/Build/Auth/JwtAlgorithms.cs:24-25`). Both well-known documents are served with
   `Cache-Control: public, max-age=300` (`.../Startup/Endpoints/JwksEndpointExtensions.cs:28`).
4. **Post-quantum items are watched, not adopted.** ML-DSA token signing is deliberately not adopted. The
   Azure Container Apps edge in front of both apps does not negotiate the hybrid `X25519MLKEM768` key
   exchange and still accepts TLS 1.2 (measured 2026-12-03/04); that is a platform limit, not fixable in
   application code, and is watched.

## Rationale
- **The floor in code survives every environment.** A host that starts proves its keys meet the floor, so a
  new environment cannot be provisioned with a 2048-bit key by accident. Development stays permissive so a
  local key or test fixture never blocks a developer, and the framework's own test keys are 3072-bit
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Support/JwtTokenGenerator.cs:46`, `:65`,
  `.../MMCA.Common.Testing.Aspire/Preconditions/EphemeralRsaKeyPair.cs:39`).
- **The override is bound to the reason for it.** The 2048 floor is set in the same Bicep condition that
  publishes the previous key, so it cannot outlive the rotation that needs it.
- **`kid` rotation keeps live tokens valid.** Tokens signed before the switch validate against the
  additional key until they expire; tokens signed after it carry the new kid, and a peer refreshes a cached
  JWKS on the first unknown kid (`MMCA.Store/infra/OPERATIONS.md:731-733`,
  `MMCA.ADC/infra/OPERATIONS.md:1084-1086`).
- **Derived discovery removes a place to forget.** An algorithm list hard-coded in discovery would have to
  change in step with every key; derived from the JWKS, it cannot disagree with it.

## Trade-offs
- **Two keys are trusted for a window.** During the overlap a token signed by the outgoing key is still
  accepted; the runbooks set that window at one refresh-token lifetime (7 days,
  `MMCA.Store/infra/OPERATIONS.md:734-735`, `MMCA.ADC/infra/OPERATIONS.md:1087-1088`;
  `RefreshTokenExpirationDays` defaults to 7 at
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs:104`).
- **A manual removal step.** The overlap ends only when an operator deletes the previous key and redeploys;
  nothing expires it automatically.
- **Breaking for consumers.** A non-Development host with a key below 3072 bits fails to start after the
  upgrade until it rotates or sets the override (`MMCA.Common/UPGRADING.md:331`). The JWT validators' clock
  skew also drops to 30 seconds (`MMCA.Common/Source/Build/Auth/JwtAlgorithms.cs:22`).

## Alternatives rejected
- **Immediate switch to a 3072-bit key with no overlap** (2026-12-03). Simplest, but every live access and
  refresh token stops validating at once, which signs every user of both apps out. It stays the procedure
  for a leaked key, where that is the point. Revisit only for a leak.
- **ES256** (2026-12-03). A P-256 key changes the algorithm every validator and client must accept and
  gives a smaller margin than the advisory family asks for; the framework's elliptic-curve option is
  ES384 on P-384 only (`JwtKeyMaterial.cs:98-124`). RS256 at 3072 bits is a drop-in change. Revisit if
  token size or signing cost becomes a measured problem, and then as ES384.
- **ML-DSA signing now** (2026-12-03). No validator in the framework accepts an ML-DSA algorithm
  (`JwtAlgorithms.cs:24-25`), so adopting it means every service and client validating a new algorithm at
  once, for a threat (forged tokens from a quantum adversary) that does not outlive a token's lifetime.
  Revisit when the token libraries the validators use support an ML-DSA JWS algorithm; the derived
  discovery and per-key `Algorithm` above mean that move is a rotation, not a redesign.

## Consequences
- **Production state** (measured 2026-12-18): each production JWKS publishes exactly one key, RS256 at
  3072 bits, under the new kid (`mmca-adc-2026-12`, `MMCA.ADC/infra/main.bicep:70`;
  `mmca-store-2026-12`, `MMCA.Store/infra/main.bicep:78`).
- **The predecessor key is retired in both apps.** The first production deploys without the previous
  2048-bit key ran on 2026-12-06 (Store deploy run 47675092374, ADC deploy run 47677327172), two days
  after the switch and so earlier than the 7-day window the runbooks prescribe. With no previous key
  passed, `hasPreviousRsaKey` is false, so neither the additional key nor the 2048 override is set and
  the 3072-bit floor applies. The Bicep wiring stays in place for the next rotation, and the removal
  step is in the runbooks (`MMCA.Store/infra/OPERATIONS.md:734-738`,
  `MMCA.ADC/infra/OPERATIONS.md:1087-1091`): "JWKS signing-key rotation" in
  `MMCA.ADC/infra/OPERATIONS.md:1056` and "JWKS signing-key rotation (planned)" in
  `MMCA.Store/infra/OPERATIONS.md:697`.
- **Token keys are not the only signing keys.** The origin carried on background hops is signed with a
  separate symmetric key
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs:188`), so
  it is outside the JWKS, the discovery document and the RSA floor described here;
  [ADR-150](150-authenticated-origin-on-background-hops.md) owns it.
- **Consumer adoption**: generate 3072-bit pairs, and rotate with the previous public key as a
  `Jwks:AdditionalKeys` entry and the 2048 override only while it is configured (`MMCA.Common/UPGRADING.md:342`).
- **Watch**: the Container Apps edge for hybrid post-quantum key exchange and a TLS 1.3 minimum; the token
  libraries for ML-DSA support.

## Revision (2026-12-06)
Re-verified against current source. The decision, the key-size floor, the `kid` rotation wiring and
the derived discovery are unchanged; only anchors moved, after the v1.335.0 to v1.338.0 releases grew
`MMCA.Common/CHANGELOG.md` and `MMCA.Common/UPGRADING.md` and the infra files and runbooks gained text.
Production state (the 2026-12-04 deploy, the served 3072-bit key, the edge TLS measurements) is live
state and is not re-measured here.

1. Anchors re-verified against current source: v1.332.0 release `MMCA.Common/CHANGELOG.md:120`,
   tokens-and-keys `:126`, signing algorithms `:136`, JWKS and discovery `:145`; breaking start-up note
   `MMCA.Common/UPGRADING.md:72`, key and rotation guidance `:83`; additional-key `Algorithm` default
   `JwksSettings.cs:219`; JWKS `alg` set in `RsaJwksProvider.cs:88`; `hasPreviousRsaKey` and
   `previousJwksKeyId` at `MMCA.ADC/infra/main.bicep:201`, `:204` and `MMCA.Store/infra/main.bicep:164`,
   `:167`; the previous-key env block at `MMCA.ADC/infra/main.bicep:2795-2800` and
   `MMCA.Store/infra/main.bicep:2489-2494`; leak hard cut `MMCA.ADC/infra/OPERATIONS.md:924`,
   `MMCA.Store/infra/OPERATIONS.md:644`; runbook headings `MMCA.ADC/infra/OPERATIONS.md:949`,
   `MMCA.Store/infra/OPERATIONS.md:663`; unknown-kid refresh `MMCA.Store/infra/OPERATIONS.md:697-699`
   (ADC `:977-979`); retire step `MMCA.Store/infra/OPERATIONS.md:700-704` (ADC `:980-984`); test key
   size `EphemeralRsaKeyPair.cs:39` and `JwtTokenGenerator.cs:46`, `:65`.

## Revision (2026-12-08)
Re-verified against current source. The decision, the key-size floor, the `kid` rotation wiring and
the derived discovery are unchanged; only anchors moved, after the v1.339.0 release grew
`MMCA.Common/CHANGELOG.md` and `MMCA.Common/UPGRADING.md` and `MMCA.ADC/infra/main.bicep` gained text.
The anchors listed in the 2026-12-06 revision for those three files are stale; the live sections above
now carry the current ones. The Store Bicep anchors, the runbook anchors and the Common source anchors
are unchanged. Production state (the 2026-12-04 deploy, the served 3072-bit key, the edge TLS
measurements, the pending 2026-12-11 removal step) is live state and is not re-measured here; source
confirms only the kid names.

1. Anchors re-verified against current source: v1.332.0 release `MMCA.Common/CHANGELOG.md:189`,
   tokens-and-keys `:195`, signing algorithms `:205`, JWKS and discovery `:214`; breaking start-up note
   `MMCA.Common/UPGRADING.md:151` (under the v1.332.0 heading at `:147`), key and rotation guidance
   `:162`; `hasPreviousRsaKey` and `previousJwksKeyId` at `MMCA.ADC/infra/main.bicep:207`, `:210`
   (Store unchanged at `MMCA.Store/infra/main.bicep:164`, `:167`); the previous-key env block at
   `MMCA.ADC/infra/main.bicep:2814-2819` (Store unchanged at `MMCA.Store/infra/main.bicep:2489-2494`);
   current kid `MMCA.ADC/infra/main.bicep:70` and `MMCA.Store/infra/main.bicep:78`; additional-key
   `Algorithm` default `JwksSettings.cs:219`; JWKS `alg` set in `RsaJwksProvider.cs:88`.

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
   `arm-deploy` (`MMCA.ADC/.github/workflows/deploy.yml:2229-2267`,
   `MMCA.Store/.github/workflows/deploy.yml:1938-1981`; runbook text
   `MMCA.ADC/infra/OPERATIONS.md:1073-1077`, `MMCA.Store/infra/OPERATIONS.md:725-730`).
3. **Consequences now names the boundary with
   [ADR-150](150-authenticated-origin-on-background-hops.md)**: background-hop origin signing uses its own
   symmetric key (`OriginSigner.cs:188`), not the token keys.
4. Anchors re-verified against current source: v1.332.0 release `MMCA.Common/CHANGELOG.md:297`,
   tokens-and-keys `:303`, signing algorithms `:313`, JWKS and discovery `:322`; breaking start-up note
   `MMCA.Common/UPGRADING.md:331` (under the v1.332.0 heading at `:327`), key and rotation guidance
   `:342`; the previous-key env block at `MMCA.ADC/infra/main.bicep:2879-2884` and
   `MMCA.Store/infra/main.bicep:2529-2534`; leak hard cut `MMCA.ADC/infra/OPERATIONS.md:956`,
   `MMCA.Store/infra/OPERATIONS.md:646`; runbook headings `MMCA.ADC/infra/OPERATIONS.md:1056`,
   `MMCA.Store/infra/OPERATIONS.md:697`; unknown-kid refresh `MMCA.Store/infra/OPERATIONS.md:731-733`
   (ADC `:1084-1086`); retire step `MMCA.Store/infra/OPERATIONS.md:734-738` (ADC `:1087-1091`). The kid,
   `hasPreviousRsaKey` and `previousJwksKeyId` anchors and the Common source anchors are unchanged.

## Related
[ADR-004](004-authentication-dual-fetch.md) (JWKS and discovery validation),
[ADR-050](050-jwt-refresh-token-rotation.md) (refresh-token rotation and lifetime),
[ADR-140](140-machine-clients-oauth-client-credentials.md) (machine tokens are signed by the same key),
[ADR-150](150-authenticated-origin-on-background-hops.md) (origin signing on background hops, with its own
key).
