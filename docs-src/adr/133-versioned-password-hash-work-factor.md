# ADR-133: Versioned Password Hash Work Factor

## Status
Accepted (2026-10-23). Supersedes [ADR-102](102-pbkdf2-only-password-hashing.md).
The change is the MMCA.Common v1.252.0 entry of the framework changelog
(`MMCA.Common/CHANGELOG.md:1940`, `:1950-1952`, `:1956`). ADR-102's single-path decision (one interface, one
implementation, PBKDF2 only, constant-time compare, canonical-material guard) carries forward
unchanged; what this record replaces is its fixed, unstored work factor and its header-less format.
Revised 2026-10-26: anchors refreshed after the v1.252.0 changelog moved below later releases and
ADR-102 gained its Superseded banner. Revised 2026-10-28: the shared password strength rule is
recorded beside the work factor, the Context's reading of ADR-102 is narrowed to raising the
constant, and anchors refreshed after later releases moved them. Revised 2026-11-23: the
unknown-account burn now costs a legacy-record verification (600,000 iterations) through
`IPasswordHasher.BurnVerificationCost`, so the timing trade-off inverts (a wrong password on a
current-format account is now the cheaper branch), Store's server validators now apply the four
character classes, and anchors refreshed after later releases moved them. Revised 2026-12-06: the
unknown-account burn runs at the current work factor again (210,000, MMCA.Common v1.330.0), so an
unknown address costs what a current-format account costs and only still-legacy records answer
slower; the strength rule is applied by the framework's own register, change-password, reset and
email-confirmation validators rather than per consumer; ADC's conference-mode auth limit is 1200
per minute; and anchors refreshed after later releases moved them. Revised 2026-12-08: Store's
`ChangePassword` no longer raises a password-changed event, so neither consumer does and the
rehash-is-not-a-change rationale now rests on the interface contract; anchors refreshed after
`AuthenticationServiceBase` was split into partial files. Revised 2026-12-18: the CPU evidence in
Context and Rationale is attributed to the 2026-10-03 rehearsal that recorded it instead of to the
venue, the note that the burn method's remarks were out of date is removed because they now match
the code, and anchors refreshed after later releases moved them.

## Context
ADR-102 recorded PBKDF2-HMAC-SHA512 with a 32-byte salt, a 64-byte digest and a compile-time
`Iterations = 600_000`, described as tracking OWASP guidance for that primitive
(`102-pbkdf2-only-password-hashing.md:56-57`). Its own Trade-offs named the cost of that shape:
verification recomputed with the same constant the write path used and no per-record count was
stored, so raising the constant would stop every stored credential from verifying
(`102-pbkdf2-only-password-hashing.md:155-163`; any other change to it breaks verification the same
way), and the format carried no version marker
(`:164-166`).

Two facts made the constant worth changing. First, the figure was wrong for the primitive: 600,000
is the OWASP Password Storage Cheat Sheet figure for PBKDF2-HMAC-**SHA256**, while its figure for
PBKDF2-HMAC-SHA512 is 210,000. The comment on the old constant presented 600,000 as the SHA-512
recommendation, so every hash cost roughly 2.9 times what the guidance asks for this primitive.

Second, the cost landed on availability. ADC's 2026-10-03 rehearsal, run when every hash took
600,000 iterations, pinned all four Identity replicas at their 0.5 vCPU limit at about five sign-ins
a second (`MMCA.ADC/infra/main.bicep:235-238`, `MMCA.ADC/infra/OPERATIONS.md:825-826`). Anonymous
callers pay that cost too: an
unknown address, or one with no stored credential, still burns one full derivation
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs:70-79`,
`:197-205`), and a known address with a wrong password runs the real verification (`:81`). Behind
the venue NAT many attendees share one address, so ADC's per-IP auth limit is raised from its
default of 30 per minute to 1200 per minute in conference mode, one distributed window per IP shared
by every Identity replica (`RateLimiting__Distributed` is `true` in the Identity app's environment,
`MMCA.ADC/infra/main.bicep:2769`, explained at `:2761-2768`; the conference-mode block is
`:2909-2923`, with `RateLimiting__AuthIpPermitLimit` set to 1200 at `:2920`), which raises in step how much hashing one anonymous source can demand.

Under ADR-102's format the constant could not move at all without breaking every stored password,
so the fix needed the hash to carry its own work factor first.

## Decision
New hashes are written in a **versioned format that records their own iteration count**, at the
SHA-512 figure; every existing hash still verifies and is upgraded on its owner's next successful
sign-in.

- **A 69-byte versioned format.** A hash is `[0x01 version][4-byte big-endian iterations][64-byte
  PBKDF2 output]`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordHasher.cs:14-15`), built from the
  constants `FormatVersion = 0x01` (`:40`), `HeaderSize = 5` (`:43`), `HashSize = 64` (`:28`) and
  `VersionedHashSize = HeaderSize + HashSize` (`:46`). `HashPassword` (`:70`) draws a 32-byte salt
  (`SaltSize = 32`, `:25`; `:74`), derives the digest (`:75`), writes the version byte (`:78`) and the
  big-endian count through `BinaryPrimitives.WriteInt32BigEndian` (`:79`), and copies the digest after
  the header (`:80`).
- **New hashes use 210,000 iterations.** `Iterations = 210_000` (`PasswordHasher.cs:34`), documented
  as the OWASP figure for PBKDF2-HMAC-SHA512 with 600,000 named as its SHA-256 figure (`:9-11`,
  `:31-32`). The primitive is unchanged: `Rfc2898DeriveBytes.Pbkdf2` with `HashAlgorithmName.SHA512`
  and a `HashSize` output (`:162-168`).
- **Legacy hashes still verify at 600,000.** A bare 64-byte hash is the earlier format and is read as
  `LegacyIterations = 600_000` (`PasswordHasher.cs:37`, `:16-17`, read at `:145-149`), so every
  account written under ADR-102 signs in unchanged.
- **The stored count is bounded, and anything else verifies nothing.** `TryReadIterations`
  (`PasswordHasher.cs:143`) accepts exactly the two shapes the hasher writes: the legacy length, or
  the versioned length with a `0x01` version byte (`:151`) and a count between
  `MinIterations = 100_000` (`:52`) and `MaxIterations = 2_000_000` (`:58`) inclusive (`:154`). The
  lower bound stops a tampered row from lowering the cost of guessing its password (`:48-51`); the
  upper bound caps the work one verification can be made to do, so a tampered row cannot turn a
  sign-in into a CPU denial of service (`:54-57`). Any other shape returns `false` (`:157-158`).
- **Verification derives at the stored count, then compares in constant time.** `VerifyPassword`
  (`PasswordHasher.cs:86`) keeps ADR-102's canonical-material guard, now admitting two shapes: the salt
  must be `SaltSize` bytes and the hash must pass `TryReadIterations` (`:99`), on the same stated ground
  that an empty hash-and-salt pair would otherwise verify any password (`:92-98`). It recomputes at
  the stored count (`:105`) and compares against the trailing `HashSize` bytes (`:104`) with
  `CryptographicOperations.FixedTimeEquals` (`:109`).
- **`NeedsRehash` reports an outdated record.** `IPasswordHasher` gains `NeedsRehash(byte[] hash)` as a
  default interface member answering `false`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/IPasswordHasher.cs:28`),
  so a custom hasher compiles unchanged and never triggers a rehash (`:20-25`). `PasswordHasher`
  overrides it (`PasswordHasher.cs:130-136`): true for a legacy 64-byte hash and for a versioned hash
  whose count differs from the current one, false for the current shape and for unrecognized material,
  which never verifies and so never reaches a rehash (`:125-129`).
- **The aggregate opts in through its own surface.** `IPasswordRehashableUser`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IPasswordRehashableUser.cs:16`) adds
  `RehashPassword(byte[], byte[])` (`:25`), kept separate from `ChangePassword` on purpose: a rehash
  keeps the same password, so it must not raise the password-changed event or anything a real change
  triggers, such as revoking sessions or notifying the owner (`:10-14`). A `User` that does not
  implement it keeps its stored hash as it is (`:8-9`).
- **The upgrade runs after a successful sign-in, best effort, on its own save.** `LoginAsync` calls
  `RehashPasswordIfNeededAsync` (`AuthenticationServiceBase.Login.cs:165`) after the tokens are
  issued (`:151`); a wrong password returns at `:81-89` and never reaches it. The method (`:243`)
  returns unless issuance succeeded and the user implements `IPasswordRehashableUser` (`:245-248`),
  then runs inside `BestEffort.ExecuteAsync` (`:250`) under the operation name `password-rehash`
  (`PasswordRehashOperation`, `AuthenticationServiceBase.cs:81`; passed at
  `AuthenticationServiceBase.Login.cs:251`) with `CancellationToken.None` (`:273`). It checks
  `NeedsRehash` (`:255`), hashes the verified plaintext (`:260`), applies it through
  `RehashPassword` (`:261`), logs and skips the save when the aggregate refuses it (`:262-269`), and
  otherwise saves through the unit of work on its own (`:271`). A failure there cannot fail a
  sign-in that already succeeded; it is logged and counted through `BestEffort`, and the record is
  upgraded on a later sign-in (`:231-239`). It logs through `AuthenticationValidators.Logger`
  (`:252`; `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationValidators.cs:74-78`).
- **The unknown-account burn costs a current-record verification.** `BurnPasswordVerificationCost`
  (`AuthenticationServiceBase.Login.cs:197`) calls the hasher's `BurnVerificationCost` (`:204`), a second
  default interface member that discards one `HashPassword` (`IPasswordHasher.cs:40`) and is
  documented as costing what verifying a record at the current parameters costs, since burning at an
  older, higher work factor would make the unknown address the slow one (`:30-38`). `PasswordHasher`
  implements it as one derivation over a fresh salt at `BurnIterations`
  (`PasswordHasher.cs:112-122`, derivation at `:121`), which is `Iterations`, so 210,000 (`:67`);
  its comment states that burning at the legacy factor would make an unknown address about three
  times slower than every current account (`:60-66`). An unknown address, an account with no stored
  credential and a service account all take that branch (`AuthenticationServiceBase.Login.cs:70-79`,
  `CanSignInWithPassword` at `:180-181`), so each costs the same as a wrong password against a
  current-format record. The burn method's own remarks say the same
  (`AuthenticationServiceBase.Login.cs:188-196`).
- **Both consuming apps opt in, without a domain event.** ADC's `User` implements
  `IPasswordRehashableUser`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs:40`); its `RehashPassword`
  (`:592`) validates the new hash and salt with the same `UserInvariants` checks (`:595-596`) and
  raises no event; ADC's `ChangePassword` (`:567`) raises none either (`:561`), and MMCA.ADC
  declares no `UserPasswordChanged` event.
  Store's `User` does the same
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Users/User.cs:31`, `RehashPassword`
  at `:234`, invariants at `:237-238`); its `ChangePassword` (`:209`) raises no domain event either
  (`:203`), and MMCA.Store declares no `UserPasswordChanged` event. MMCA.Helpdesk holds no password material: no `.cs` file under its `Source/` references
  `PasswordHash` or `IPasswordHasher`.
- **No schema migration.** Both consumers map `PasswordHash` without a maximum length, as
  `varbinary(max)`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Infrastructure/Persistence/EntityConfiguration/UserConfiguration.cs:36-39`,
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Infrastructure/Persistence/EntityConfiguration/UserConfiguration.cs:40-43`),
  so a 69-byte value lands in the same column as a 64-byte one.
- **One shared password strength definition, applied by the framework's validators.** `PasswordComplexity`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/PasswordComplexity.cs:18`) defines the bounds as 8
  to 128 UTF-16 code units (`MinimumLength`, `:21`; `MaximumLength`, `:24`) and requires at least one
  uppercase letter, one lowercase letter, one decimal digit and one character that is neither a
  letter nor a digit, all Unicode-aware (`:27-43`). Its `Evaluate` checks the minimum length and the
  four classes only (`:52-57`); the upper bound is a separate rule (`:46-48`). On the server,
  `StrongPasswordRules`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs:256`, rules
  at `:261-268`) applies it, and Common's own request validators include it: register
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Validation/RegisterRequestValidator.cs:32`),
  change password (`ChangePasswordRequestValidator.cs:23`), reset (`ResetPasswordRequestValidator.cs:23`)
  and email confirmation when a new password is supplied (`EmailConfirmationRequestValidators.cs:54`).
  Neither ADC nor Store declares a register or change-password validator of its own, and no `.cs`
  file under either repo's `Source/` references `StrongPasswordRules` or `PasswordComplexity`, so both
  apps take the framework's rules. On the UI, `PasswordComplexityAttribute`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/PasswordComplexityAttribute.cs:15`)
  calls `Evaluate` (`:25`), and the 128 limit is a separate `[StringLength]`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/RegisterModel.cs:29-30`,
  `ResetPasswordModel.cs:27-28`). Store's form and API therefore accept the same passwords: Store
  declares no register page of its own and serves Common.UI's
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/Register.razor:1`, model at `:195`), and
  its profile page hosts the shared `ChangePasswordCard`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.UI/Pages/Users/Profile/Profile.razor:107`),
  which checks `Evaluate`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Auth/ChangePasswordCard.razor.cs:120`). The
  rule is still not a gate every hash passes: the sign-in rehash hashes the already-verified
  plaintext with no strength check (`AuthenticationServiceBase.Login.cs:260`), and the seeder hashes seed
  passwords unvalidated
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/IdentityModuleDbSeederBase.cs:121`).
- **The format, the counts and the upgrade are pinned by tests.**
  `PasswordHasherSecurityTests` pins `210_000`, `600_000`, 32, 64, 69 and `0x01`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Auth/PasswordHasherSecurityTests.cs:25-30`);
  accepts a legacy 64-byte digest computed at 600,000 (`:36`) and a versioned one (`:55`); checks
  `HashPassword` against an independent known answer (`:69`); proves a stored count of 300,000 is
  honored and reported by `NeedsRehash` (`:88`); rejects out-of-range counts and unknown version
  bytes (`:107`) and a digest at 100,000 (`:124`); reads the private constants by reflection (`:143`,
  `:149`, `:155`, `:161`); keeps ADR-102's legacy-HMAC rejection (`:166`); walks non-canonical length
  pairs across both shapes (`:197`); rejects a valid header over an odd salt (`:211`); round-trips its
  own output (`:222`); pins `BurnIterations` to `Iterations`, 210,000 and below 600,000 (`:237`); and
  times the burn against a current-format verification to prove it runs a real derivation (`:246`,
  `:260`).
  `PasswordHasherTests` asserts the 69-byte hash and 32-byte salt
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Auth/PasswordHasherTests.cs:21-26`) and the
  `NeedsRehash` cases (`:31`, `:39`, `:43`, `:50`). `AuthenticationServicePasswordRehashTests` covers
  the sign-in path: a legacy hash on an opted-in user is rehashed and saved
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Auth/AuthenticationServicePasswordRehashTests.cs:42`),
  not rehashed a second time (`:61`), left untouched for a user that does not opt in (`:76`), and the
  sign-in still succeeds when the save throws (`:92`), when the hasher throws (`:115`) and when the
  aggregate refuses (`:131`); a wrong password never rehashes (`:159`). The IL-shape rules from
  ADR-102 still hold the type to `Rfc2898DeriveBytes` and `CryptographicOperations`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/PasswordHashingFitnessTests.cs:30`,
  `:42`, non-vacuity at `:24`).

## Rationale
- **The hash is the right place for its own parameters.** The count travels with the digest it
  produced, so a future change in either direction re-derives records on their next sign-in instead
  of locking every account out, which is the failure ADR-102's Trade-offs called out.
- **The work factor should match the guidance for the primitive in use.** 210,000 is the published
  figure for PBKDF2-HMAC-SHA512; spending about 2.9 times that per sign-in bought no protection the
  guidance asks for and cost the CPU that the 2026-10-03 rehearsal ran out of.
- **An explicit version marker, not another data convention.** ADR-102 rejected selecting an algorithm
  from a data property such as salt length and said a future format change was better served by an
  explicit version marker (`102-pbkdf2-only-password-hashing.md:138-141`). The `0x01` byte is that
  marker, and the iteration bounds stop the data from choosing a weaker or abusive cost.
- **Sign-in is the only moment the upgrade is possible.** The plaintext exists only transiently at
  login, so the rehash runs there, after verification has proven it. Making it best effort keeps a
  failed write from turning a successful sign-in into an error.
- **A rehash is not a password change.** The interface contract keeps a re-derivation of the same
  password apart from a real change, so it raises no password-changed event and triggers nothing a
  change would, such as revoking sessions or notifying the owner (`IPasswordRehashableUser.cs:10-14`).
  Neither consuming app's `ChangePassword` raises such an event today, so the separate opt-in method
  is what keeps a future handler on a real change from firing on a rehash.

## Trade-offs
- **Legacy accounts are distinguishable by timing.** An unknown address burns a derivation at
  210,000 iterations (`PasswordHasher.cs:67`, `:121`), the same as a wrong password against a
  current-format account (`AuthenticationServiceBase.Login.cs:81`, `PasswordHasher.cs:34`), while a wrong
  password against a legacy account verifies at 600,000 (`PasswordHasher.cs:147`, `:105`). A caller
  timing failed logins can therefore tell a still-legacy account from a missing or current one until
  its first sign-in rehashes it (`:63-65`). That slow set only shrinks: `HashPassword` always writes
  the versioned format at `Iterations` (`PasswordHasher.cs:75-79`) and registration hashes through it
  (`AuthenticationServiceBase.Registration.cs:54`). Registration already reveals whether an address
  exists: `RegisterAsync` returns `AuthErrorCodes.EmailAlreadyExists` for a taken address
  (`AuthenticationServiceBase.Registration.cs:51`, `:93`, `:160-162`).
- **The upgrade is opt-in.** An app whose `User` does not implement `IPasswordRehashableUser` keeps
  its legacy hashes indefinitely (`IPasswordRehashableUser.cs:8-9`), as does any custom hasher that
  does not override `NeedsRehash` (`IPasswordHasher.cs:28`).
- **The first sign-in after the change costs two derivations.** A legacy account verifies at 600,000
  (`AuthenticationServiceBase.Login.cs:81`) and is then hashed at 210,000 (`:260`), plus one extra
  save (`:271`). Every later sign-in costs one derivation at 210,000.
- **New hashes resist offline guessing less than the old ones did.** A leaked table of current-format
  hashes costs an attacker 210,000 iterations per guess instead of 600,000. Accepted because that is
  the published figure for this primitive.
- **The work factor is still a compile-time constant** (`PasswordHasher.cs:34`), so changing it is a
  framework release rather than configuration; what changed is that the release no longer breaks
  stored credentials.
- **The format is now closed to unknown versions.** A version byte other than `0x01` verifies nothing
  (`PasswordHasher.cs:151`, `:157-158`), so a future format needs code that reads its marker before
  any hash carrying it is written.

## Alternatives rejected
Weighed and rejected on 2026-10-23.
- **A separate iterations column.** It would carry the same information as the header at the price of
  a schema migration in every consumer. Revisit if a per-record parameter ever has to be queryable in
  the database rather than read at verification time.
- **Changing the constant without a stored count.** Under ADR-102's format every stored password would
  stop verifying (`102-pbkdf2-only-password-hashing.md:159-163`), leaving a reset for every account as
  the only remedy.
- **Argon2id.** It is not in the .NET base class library, so adopting it would add a native or
  third-party dependency to a framework that ships PBKDF2 only and pins that dependency in an IL-shape
  rule (`PasswordHashingFitnessTests.cs:30`). Revisit if the base class library ships it; the version
  byte is where such a change would be recorded.

## Consequences
- Signing in is cheaper for every account on the current format, and so is a failed attempt against
  one. An anonymous failed attempt that burns a derivation costs 210,000 iterations as well
  (`PasswordHasher.cs:67`), so the per-IP limits a conference venue needs cost less CPU on that
  branch too.
- The legacy population shrinks as accounts sign in; while the hasher still accepts legacy records,
  the 600,000 read path and the timing difference above both stay.
- A future work-factor change is a constant edit plus a release, with the upgrade riding the same
  sign-in path.

## Revision (2026-10-26)
Re-verified against current source. The decision, the format, the counts and the upgrade path are
unchanged; only anchors moved, as later releases pushed the v1.252.0 changelog entry down and ADR-102
gained its Superseded banner.

1. Anchors re-verified against current source: the v1.252.0 entry is now
   `MMCA.Common/CHANGELOG.md:171` (heading), `:181-183` (`NeedsRehash`, `IPasswordRehashableUser`, the
   sign-in rehash) and `:187` (the versioned 69-byte format, 210,000 iterations, "Supersedes
   ADR-102"); the ADC per-IP auth limit explanation is
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:162-171` with the
   `AddCommonRateLimiting` call at `:172`, and the conference-mode value of 300 is set as
   `RateLimiting__AuthIpPermitLimit` at `MMCA.ADC/infra/main.bicep:2060`; ADR-102's constants and
   OWASP note are at `102-pbkdf2-only-password-hashing.md:56-57`, its explicit-version-marker advice
   at `:138-141`, the fixed-constant and invalidation Trade-offs at `:155-163` (invalidation alone at
   `:159-163`), and the no-version-marker Trade-off at `:164-166`.

## Revision (2026-10-28)
Re-verified against current source. The format, the counts, the bounds and the upgrade path are
unchanged; the record now names the shared password strength definition and where it is applied,
the Context's reading of ADR-102 is narrowed, and anchors moved.

1. Decision gains a bullet for the shared strength definition: `PasswordComplexity`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/PasswordComplexity.cs:18`) sets 8 to 128 code
   units (`:21`, `:24`) and the four Unicode-aware character classes (`:27-43`, `:52-57`), and both
   `StrongPasswordRules` (`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs:191`,
   `:196-201`) and `PasswordComplexityAttribute`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/PasswordComplexityAttribute.cs:15`,
   `:24`) use it. The server rule is opt-in: it runs on Common's reset path and on ADC's register
   and change-password requests, not on Store's server validators, the sign-in rehash or the
   seeder, so Store's form and API can disagree on the same input.
2. Context no longer says ADR-102's Trade-offs covered a change "in either direction": ADR-102 names
   only raising the constant (`102-pbkdf2-only-password-hashing.md:159-163`), so the record now says
   that and adds, as its own observation, that any other change breaks verification the same way.
3. Anchors re-verified against current source: the v1.252.0 entry is now
   `MMCA.Common/CHANGELOG.md:214` (heading), `:224-226` (`NeedsRehash`, `IPasswordRehashableUser`, the
   sign-in rehash) and `:230` (the versioned 69-byte format, 210,000 iterations, "Supersedes
   ADR-102"); the ADC per-IP auth limit explanation is
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:163-172` with the
   `AddCommonRateLimiting` call at `:173`; the conference-day reason for 30 -> 300/min is
   `MMCA.ADC/infra/main.bicep:2049-2051` and `RateLimiting__AuthIpPermitLimit = 300` is set at
   `:2057`; in `AuthenticationServiceBase.cs` the rehash guard is `:678-681`, `BestEffort.ExecuteAsync`
   `:683-684`, `NeedsRehash` `:688`, `HashPassword` `:693`, `RehashPassword` `:694`, the refusal path
   `:695-702`, the save `:704` and `CancellationToken.None` `:706`, and `EmailAlreadyExistsFailure` is
   `:714-716`.

## Revision (2026-11-23)
Re-verified against current source. The format, the counts, the bounds and the sign-in upgrade are
unchanged; the unknown-account burn now runs at the legacy work factor, which inverts the timing
trade-off, Store's server validators now check the character classes, and anchors moved.

1. Decision's burn bullet is rewritten: `BurnPasswordVerificationCost`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs:955`) no
   longer discards a `HashPassword` but calls the new default interface member
   `IPasswordHasher.BurnVerificationCost` (`:962`;
   `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/IPasswordHasher.cs:39`),
   which `PasswordHasher` implements at `BurnIterations`, the larger of the current and legacy counts
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordHasher.cs:64`, `:114-119`). The
   change is recorded in the v1.313.0 changelog entry (`MMCA.Common/CHANGELOG.md:78`). The branch now
   also covers service accounts (`AuthenticationServiceBase.cs:938-939`).
2. Trade-offs: "Legacy accounts are distinguishable by timing" is replaced by its inverse. An unknown
   address and a legacy account both cost 600,000 iterations, while a current-format account's wrong
   password costs 210,000, so upgraded accounts are the distinguishable ones and their number grows.
3. Consequences no longer say every anonymous failed attempt is cheaper: the burn branch costs
   600,000 iterations while legacy records are accepted.
4. Decision's strength bullet: Store's server validators now apply `PasswordComplexity`'s bounds and
   four classes rule by rule
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/Validation/RegisterRequestValidator.cs:30-35`,
   `ChangePasswordRequestValidator.cs:22-27`), so the earlier note that Store's form and API disagree
   on `aaaaaaaa` is removed. Store still does not include `StrongPasswordRules`.
5. Decision's tests bullet adds the two burn tests
   (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Auth/PasswordHasherSecurityTests.cs:235`,
   `:244`).
6. Anchors re-verified against current source: in `PasswordHasher.cs`, `HashPassword` `:67` (salt
   `:71`, derive `:72`, header writes `:75-77`), `VerifyPassword` `:83` (guard `:96`, slice `:101`,
   recompute `:102`, `FixedTimeEquals` `:106`), `NeedsRehash` `:127-133`, `TryReadIterations` `:140`
   (legacy read `:142-146`, version check `:148`, range `:151`, fallthrough `:154-155`) and the PBKDF2
   call `:159-165`; in `AuthenticationServiceBase.cs`, the no-credential branch `:201-210`, the real
   verification `:212`, issuance `:281`, the rehash call `:295`, `PasswordRehashOperation` `:85`, the
   logger `:153` (meter note `:150-151`), the rehash method `:1001` (guard `:1003-1006`,
   `BestEffort.ExecuteAsync` `:1008`, `NeedsRehash` `:1013`, `HashPassword` `:1018`, `RehashPassword`
   `:1019`, refusal `:1020-1027`, save `:1029`, `CancellationToken.None` `:1031`) and
   `EmailAlreadyExistsFailure` at `:332`, `:374` and `:1039-1041`; ADC `User.cs:39` (`RehashPassword`
   `:583`, invariants `:586-587`, `ChangePassword` `:556`, event `:570`); Store `User.cs:30`
   (`RehashPassword` `:231`, invariants `:234-235`, `ChangePassword` `:204`, event `:218`); the ADC
   per-IP explanation `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:116-119` (the
   host no longer calls `AddCommonRateLimiting` itself; the composed host registers the limiter) and
   `MMCA.ADC/infra/main.bicep:2340-2342` with `RateLimiting__AuthIpPermitLimit = 300` at `:2348`; the
   v1.252.0 entry `MMCA.Common/CHANGELOG.md:1151` (heading), `:1161` (`NeedsRehash`) and `:1167` (the
   versioned 69-byte format, 210,000 iterations, "Supersedes ADR-102"); `StrongPasswordRules`
   `CommonValidationRules.cs:190` (rules `:193-200`); the seeder `IdentityModuleDbSeederBase.cs:121`;
   the `PasswordComplexityAttribute` call to `Evaluate` `:25`; Store's form side, Common.UI's
   `Register.razor:1` (model `:195`) and Store `Profile.razor:107` hosting `ChangePasswordCard`
   (`Evaluate` at `ChangePasswordCard.razor.cs:120`); the timing trade-off's write path
   `PasswordHasher.cs:72-76` and registration hash `AuthenticationServiceBase.cs:335`; and the
   `PasswordHasherSecurityTests` pins `:25-30` with the test methods re-pointed in the Decision.

## Revision (2026-12-06)
Re-verified against current source. The format, the counts, the bounds and the sign-in upgrade are
unchanged; the unknown-account burn runs at the current work factor again, which reverses the
timing trade-off once more, the strength rule now runs through the framework's own validators, ADC's
conference-mode limit is restated, and anchors moved.

1. Decision's burn bullet is rewritten: `BurnIterations` is `Iterations`, 210,000
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordHasher.cs:67`, rationale
   `:60-66`, derivation `:121`), and `IPasswordHasher.BurnVerificationCost` is documented as costing a
   current-parameters verification
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/IPasswordHasher.cs:30-38`,
   member `:40`). The change is the v1.330.0 Breaking entry ("The unknown-account password burn runs
   at the current work factor", `MMCA.Common/CHANGELOG.md:217`, heading `:201`), reversing the
   v1.313.0 highest-factor burn (`:690`, heading `:658`). The remarks on `BurnPasswordVerificationCost`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs:954-961`) still
   describe the highest-factor burn, so the record notes that and cites the method from `:963`.
2. Trade-offs: "Upgraded accounts are distinguishable by timing" is replaced by "Legacy accounts are
   distinguishable by timing": an unknown address and a current-format account both cost 210,000
   iterations, a legacy record 600,000 until its first sign-in rehashes it.
3. Consequences: the anonymous burn branch is cheaper too, and only the legacy read path and the
   timing difference remain while legacy records are accepted.
4. Decision's strength bullet: the register, change-password, reset and email-confirmation
   validators in Common include `StrongPasswordRules`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Validation/RegisterRequestValidator.cs:32`,
   `ChangePasswordRequestValidator.cs:23`, `ResetPasswordRequestValidator.cs:23`,
   `EmailConfirmationRequestValidators.cs:54`); the ADC and Store validators the record cited no
   longer exist and neither repo references the rule or `PasswordComplexity`, so the "where a
   consumer opts in" framing and the Store rule-by-rule paragraph are removed.
5. Decision's tests bullet: the burn tests now pin `BurnIterations` to the current factor
   (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Auth/PasswordHasherSecurityTests.cs:237`)
   and time the burn against a current-format verification (`:246`, `:260`).
6. Context: ADC's conference-mode per-IP auth limit is 1200 per minute, one Redis window per IP
   shared by every Identity replica (`RateLimiting__Distributed` = `true` at
   `MMCA.ADC/infra/main.bicep:2692`, explained at `:2684-2691`; `:2825-2829`, `:2834-2836`); the
   `Program.cs` citation is dropped because its comment still names 300.
7. Decision's rehash bullet: the logger is `AuthenticationValidators.Logger`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationValidators.cs:74-78`, used at
   `AuthenticationServiceBase.cs:1018`); the virtual `NullLogger` property it named is gone.
8. Anchors re-verified against current source: in `PasswordHasher.cs`, `HashPassword` `:70` (salt
   `:74`, derive `:75`, header writes `:78-80`), `VerifyPassword` `:86` (guard comment `:92-98`,
   guard `:99`, slice `:104`, recompute `:105`, `FixedTimeEquals` `:109`), `NeedsRehash` `:130-136`
   (remarks `:125-129`), `TryReadIterations` `:143` (legacy read `:145-149`, version check `:151`,
   range `:154`, fallthrough `:157-158`) and the PBKDF2 call `:162-168`; in
   `AuthenticationServiceBase.cs`, the no-credential branch `:198-207`, the real verification `:209`
   (wrong-password return `:209-217`), issuance `:279`, the rehash call `:293`,
   `PasswordRehashOperation` `:89`, `CanSignInWithPassword` `:946-947`, the burn `:963-971` (call
   `:970`), the rehash method `:1009` (remarks `:997-1004`, guard `:1011-1014`,
   `BestEffort.ExecuteAsync` `:1016`, `NeedsRehash` `:1021`, `HashPassword` `:1026`,
   `RehashPassword` `:1027`, refusal `:1028-1035`, save `:1037`, `CancellationToken.None` `:1039`),
   the registration hash `:333` and `EmailAlreadyExistsFailure` at `:330`, `:372` and `:1047-1049`;
   `StrongPasswordRules` `CommonValidationRules.cs:256` (rules `:261-268`); `PasswordComplexity.cs:18`
   with bounds `:21` and `:24` unchanged; the v1.252.0 entry `MMCA.Common/CHANGELOG.md:1763`
   (heading), `:1773` (`NeedsRehash`) and `:1779` (the versioned 69-byte format, 210,000 iterations,
   "Supersedes ADR-102"); and the `PasswordHasherSecurityTests` pins `:25-30` unchanged.

## Revision (2026-12-08)
Re-verified against current source. The format, the counts, the bounds, the sign-in upgrade, the
current-factor burn and ADC's conference-mode limit are unchanged; Store's `ChangePassword` no longer
raises a password-changed event, and anchors moved after `AuthenticationServiceBase` was split into
partial files (`.Login.cs`, `.Registration.cs`, `.Sessions.cs`, `.SignInGates.cs` and
`.AlternateSignIn.cs`; the anchors below sit in the first two).

1. Decision's consumer bullet: Store's `ChangePassword`
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Users/User.cs:209`) raises no
   domain event (`:203`) and no `.cs` file under `MMCA.Store/Source` declares `UserPasswordChanged`,
   so the bullet no longer says it does; ADC's `ChangePassword` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs:567`)
   likewise raises none (`:561`), as the bullet already recorded.
2. Rationale's "A rehash is not a password change" bullet no longer cites Store's event: it rests on
   the interface contract (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IPasswordRehashableUser.cs:10-14`),
   which keeps a future handler on a real change from firing on a rehash.
3. Anchors re-verified against current source: in
   `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs`, the
   no-credential branch `:70-79` (burn call `:72`), the real verification and wrong-password return
   `:81-89`, issuance `:151`, the rehash call `:165`, `CanSignInWithPassword` `:180-181`, the burn
   `:197-205` (remarks `:188-196`, call `:204`), the rehash method `:243` (remarks `:231-239`, guard
   `:245-248`, `BestEffort.ExecuteAsync` `:250`, operation passed `:251`, logger `:252`,
   `NeedsRehash` `:255`, `HashPassword` `:260`, `RehashPassword` `:261`, refusal `:262-269`, save
   `:271`, `CancellationToken.None` `:273`); `PasswordRehashOperation` at
   `AuthenticationServiceBase.cs:81`; in `AuthenticationServiceBase.Registration.cs`, the registration
   hash `:54` and `EmailAlreadyExistsFailure` returns `:51`, `:93` with the helper at `:160-162`; ADC
   `User.cs:40` (`RehashPassword` `:592`, invariants `:595-596`); Store `User.cs:31` (`RehashPassword`
   `:234`, invariants `:237-238`); Store `UserConfiguration.cs:40-43` (ADC `:36-39` unchanged);
   `MMCA.ADC/infra/main.bicep:2711` (`RateLimiting__Distributed`, explained `:2703-2710`) and the
   conference-mode block `:2844-2858` (1200 at `:2855`); the v1.252.0 entry
   `MMCA.Common/CHANGELOG.md:1832` (heading), `:1842-1844` (`NeedsRehash`, `IPasswordRehashableUser`,
   the sign-in rehash) and `:1848` (the versioned 69-byte format, "Supersedes ADR-102"); the v1.330.0
   current-factor burn `:286` (heading `:270`) and the v1.313.0 `BurnVerificationCost` entry `:759`
   (heading `:727`); `AuthenticationServicePasswordRehashTests.cs` methods `:42`, `:61`, `:76`, `:92`,
   `:115`, `:131`, `:159`; `PasswordHasherTests.cs:21-26`; and `PasswordHashingFitnessTests.cs:42`.

## Revision (2026-12-18)
Re-verified against current source. The decision, the format, the counts, the bounds, the sign-in
upgrade, the current-factor burn and ADC's conference-mode limit are unchanged; the CPU
evidence in Context and Rationale is restated from what the repository records, one note about an
out-of-date source comment is removed, and anchors moved.

1. Context: the sentence placing the hashing bottleneck at the ADC 2026 venue had no evidence in the
   repository for that attribution, and its per-hash cost of 0.3 to 0.5 core-seconds was not a recorded
   figure (the rehearsal numbers below imply about 0.4 per sign-in). It now states the recorded
   measurement: the 2026-10-03 rehearsal, run when every hash took 600,000 iterations, pinned all
   four Identity replicas at their 0.5 vCPU limit at about five sign-ins a second
   (`MMCA.ADC/infra/main.bicep:235-238`, `MMCA.ADC/infra/OPERATIONS.md:825-826`). Rationale's
   work-factor bullet names that rehearsal instead of a conference.
2. Decision's burn bullet: the remarks on `BurnPasswordVerificationCost`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs:188-196`)
   describe a burn at the hasher's current parameters, matching `BurnIterations`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordHasher.cs:60-67`) and the
   interface documentation
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/IPasswordHasher.cs:30-38`),
   so the bullet no longer says they describe the larger factor. The comment fix is recorded at
   `MMCA.Common/CHANGELOG.md:27`.
3. Anchors re-verified against current source: `MMCA.ADC/infra/main.bicep:2769`
   (`RateLimiting__Distributed`, explained `:2761-2768`) and the conference-mode block `:2909-2923`
   (1200 at `:2920`); and the v1.252.0 entry `MMCA.Common/CHANGELOG.md:1940` (heading),
   `:1950-1952` (`NeedsRehash`, `IPasswordRehashableUser`, the sign-in rehash) and `:1956` (the
   versioned 69-byte format, "Supersedes ADR-102").

## Related
[ADR-102](102-pbkdf2-only-password-hashing.md) (the superseded record: the single PBKDF2 path, the
canonical-material guard and the tests this record keeps),
[ADR-032](032-password-hashing.md) (the original hasher and its call sites),
ADR-029 (authentication brute-force protection: lockout and rate limiting wrap the same login path
whose cost this record lowers),
[ADR-036](036-external-oauth-login.md) (external OAuth login: the credential-free account shape the
guard still rejects on the password path).
