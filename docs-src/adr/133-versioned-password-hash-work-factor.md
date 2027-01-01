# ADR-133: Versioned Password Hash Work Factor

## Status
Accepted (2026-10-23). Supersedes [ADR-102](102-pbkdf2-only-password-hashing.md). The change is the
MMCA.Common v1.252.0 entry of the framework changelog (`MMCA.Common/CHANGELOG.md`). ADR-102's single-path
decision (one interface, one implementation, PBKDF2 only, constant-time compare, canonical-material guard)
carries forward unchanged; what this record replaces is its fixed, unstored work factor and its header-less
format. Revised 2026-10-26: code references re-checked after ADR-102 gained its Superseded banner. Revised
2026-10-28: the shared password strength rule is recorded beside the work factor, and the Context's reading of
ADR-102 is narrowed to raising the constant. Revised 2026-11-23: the unknown-account burn now costs a
legacy-record verification (600,000 iterations) through `IPasswordHasher.BurnVerificationCost`, so the timing
trade-off inverts (a wrong password on a current-format account is now the cheaper branch), and Store's server
validators now apply the four character classes. Revised 2026-12-06: the unknown-account burn runs at the
current work factor again (210,000, MMCA.Common v1.330.0), so an unknown address costs what a current-format
account costs and only still-legacy records answer slower; the strength rule is applied by the framework's own
register, change-password, reset and email-confirmation validators rather than per consumer; and ADC's
conference-mode auth limit is 1200 per minute. Revised 2026-12-08: Store's `ChangePassword` no longer raises a
password-changed event, so neither consumer does and the rehash-is-not-a-change rationale now rests on the
interface contract; `AuthenticationServiceBase` was split into partial files. Revised 2026-12-18: the CPU
evidence in Context and Rationale is attributed to the 2026-10-03 rehearsal that recorded it instead of to the
venue, the note that the burn method's remarks were out of date is removed because they now match the code.
Revised 2027-01-01: MMCA.Helpdesk now stores passwords in its own Identity module and does not implement
`IPasswordRehashableUser`, so two of the three consuming apps opt in to the sign-in upgrade.

## Context
ADR-102 recorded PBKDF2-HMAC-SHA512 with a 32-byte salt, a 64-byte digest and a compile-time
`Iterations = 600_000`, described as tracking OWASP guidance for that primitive
(`102-pbkdf2-only-password-hashing.md`). Its own Trade-offs named the cost of that shape:
verification recomputed with the same constant the write path used and no per-record count was
stored, so raising the constant would stop every stored credential from verifying
(`102-pbkdf2-only-password-hashing.md`; any other change to it breaks verification the same
way), and the format carried no version marker.

Two facts made the constant worth changing. First, the figure was wrong for the primitive: 600,000
is the OWASP Password Storage Cheat Sheet figure for PBKDF2-HMAC-**SHA256**, while its figure for
PBKDF2-HMAC-SHA512 is 210,000. The comment on the old constant presented 600,000 as the SHA-512
recommendation, so every hash cost roughly 2.9 times what the guidance asks for this primitive.

Second, the cost landed on availability. ADC's 2026-10-03 rehearsal, run when every hash took 600,000
iterations, pinned all four Identity replicas at their 0.5 vCPU limit at about five sign-ins a second
(`MMCA.ADC/infra/main.bicep`, `MMCA.ADC/infra/OPERATIONS.md`). Anonymous callers pay that cost too: an unknown
address, or one with no stored credential, still burns one full derivation
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs`), and a known
address with a wrong password runs the real verification. Behind the venue NAT many attendees share one
address, so ADC's per-IP auth limit is raised from its default of 30 per minute to 1200 per minute in
conference mode, one distributed window per IP shared by every Identity replica (`RateLimiting__Distributed`
is `true` in the Identity app's environment, `MMCA.ADC/infra/main.bicep`, explained there; the conference-mode
block there sets `RateLimiting__AuthIpPermitLimit` to 1200), which raises in step how much hashing one
anonymous source can demand.

Under ADR-102's format the constant could not move at all without breaking every stored password,
so the fix needed the hash to carry its own work factor first.

## Decision
New hashes are written in a **versioned format that records their own iteration count**, at the
SHA-512 figure; every existing hash still verifies and is upgraded on its owner's next successful
sign-in.

- **A 69-byte versioned format.** A hash is `[0x01 version][4-byte big-endian iterations][64-byte
  PBKDF2 output]`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordHasher.cs`), built from the
  constants `FormatVersion = 0x01`, `HeaderSize = 5`, `HashSize = 64` and
  `VersionedHashSize = HeaderSize + HashSize`. `HashPassword` draws a 32-byte salt
  (`SaltSize = 32`), derives the digest, writes the version byte and the
  big-endian count through `BinaryPrimitives.WriteInt32BigEndian`, and copies the digest after
  the header.
- **New hashes use 210,000 iterations.** `Iterations = 210_000` (`PasswordHasher.cs`), documented
  as the OWASP figure for PBKDF2-HMAC-SHA512 with 600,000 named as its SHA-256 figure. The primitive is unchanged: `Rfc2898DeriveBytes.Pbkdf2` with `HashAlgorithmName.SHA512`
  and a `HashSize` output.
- **Legacy hashes still verify at 600,000.** A bare 64-byte hash is the earlier format and is read as
  `LegacyIterations = 600_000` (`PasswordHasher.cs`, read), so every
  account written under ADR-102 signs in unchanged.
- **The stored count is bounded, and anything else verifies nothing.** `TryReadIterations`
  (`PasswordHasher.cs`) accepts exactly the two shapes the hasher writes: the legacy length, or
  the versioned length with a `0x01` version byte and a count between
  `MinIterations = 100_000` and `MaxIterations = 2_000_000` inclusive. The
  lower bound stops a tampered row from lowering the cost of guessing its password; the
  upper bound caps the work one verification can be made to do, so a tampered row cannot turn a
  sign-in into a CPU denial of service. Any other shape returns `false`.
- **Verification derives at the stored count, then compares in constant time.** `VerifyPassword`
  (`PasswordHasher.cs`) keeps ADR-102's canonical-material guard, now admitting two shapes: the salt
  must be `SaltSize` bytes and the hash must pass `TryReadIterations`, on the same stated ground
  that an empty hash-and-salt pair would otherwise verify any password. It recomputes at
  the stored count and compares against the trailing `HashSize` bytes with
  `CryptographicOperations.FixedTimeEquals`.
- **`NeedsRehash` reports an outdated record.** `IPasswordHasher` gains `NeedsRehash(byte[] hash)` as a
  default interface member answering `false`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/IPasswordHasher.cs`),
  so a custom hasher compiles unchanged and never triggers a rehash. `PasswordHasher`
  overrides it (`PasswordHasher.cs`): true for a legacy 64-byte hash and for a versioned hash
  whose count differs from the current one, false for the current shape and for unrecognized material,
  which never verifies and so never reaches a rehash.
- **The aggregate opts in through its own surface.** `IPasswordRehashableUser`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IPasswordRehashableUser.cs`) adds
  `RehashPassword(byte[], byte[])`, kept separate from `ChangePassword` on purpose: a rehash
  keeps the same password, so it must not raise the password-changed event or anything a real change
  triggers, such as revoking sessions or notifying the owner. A `User` that does not
  implement it keeps its stored hash as it is.
- **The upgrade runs after a successful sign-in, best effort, on its own save.** `LoginAsync` calls
  `RehashPasswordIfNeededAsync` (`AuthenticationServiceBase.Login.cs`) after the tokens are
  issued; a wrong password returns and never reaches it. The method
  returns unless issuance succeeded and the user implements `IPasswordRehashableUser`,
  then runs inside `BestEffort.ExecuteAsync` under the operation name `password-rehash`
  (`PasswordRehashOperation`, `AuthenticationServiceBase.cs`; passed at
  `AuthenticationServiceBase.Login.cs`) with `CancellationToken.None`. It checks
  `NeedsRehash`, hashes the verified plaintext, applies it through
  `RehashPassword`, logs and skips the save when the aggregate refuses it, and
  otherwise saves through the unit of work on its own. A failure there cannot fail a
  sign-in that already succeeded; it is logged and counted through `BestEffort`, and the record is
  upgraded on a later sign-in. It logs through `AuthenticationValidators.Logger`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationValidators.cs`).
- **The unknown-account burn costs a current-record verification.** `BurnPasswordVerificationCost`
  (`AuthenticationServiceBase.Login.cs`) calls the hasher's `BurnVerificationCost`, a second
  default interface member that discards one `HashPassword` (`IPasswordHasher.cs`) and is
  documented as costing what verifying a record at the current parameters costs, since burning at an
  older, higher work factor would make the unknown address the slow one. `PasswordHasher`
  implements it as one derivation over a fresh salt at `BurnIterations`
  (`PasswordHasher.cs`, derivation), which is `Iterations`, so 210,000;
  its comment states that burning at the legacy factor would make an unknown address about three
  times slower than every current account. An unknown address, an account with no stored
  credential and a service account all take that branch (`AuthenticationServiceBase.Login.cs`, `CanSignInWithPassword`), so each costs the same as a wrong password against a
  current-format record. The burn method's own remarks say the same
  (`AuthenticationServiceBase.Login.cs`).
- **ADC and Store opt in, without a domain event; Helpdesk does not opt in.** ADC's `User` implements
  `IPasswordRehashableUser`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`); its `RehashPassword` validates the new hash and salt with the same `UserInvariants` checks and
  raises no event; ADC's `ChangePassword` raises none either, and MMCA.ADC
  declares no `UserPasswordChanged` event.
  Store's `User` does the same
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Users/User.cs`, `RehashPassword`, invariants); its `ChangePassword` raises no domain event either, and MMCA.Store declares no `UserPasswordChanged` event.
  MMCA.Helpdesk's `User`
  (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Domain/Users/User.cs`) stores a
  `PasswordHash` and `PasswordSalt` and implements `IPasswordChangeableUser` but not
  `IPasswordRehashableUser`. Its `IdentityAuthenticationService`
  (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Application/Users/Authentication/IdentityAuthenticationService.cs`)
  derives from `AuthenticationServiceBase<User>`, so its sign-ins verify through the same path and
  `RehashPasswordIfNeededAsync` returns without rehashing. The app's hashes are written by the
  current hasher, in the versioned format at 210,000, so the missing opt-in matters only when the
  work factor next changes. Its `ChangePassword` raises no domain event.
- **No schema migration.** All three consumers map `PasswordHash` without a maximum length, as
  `varbinary(max)`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Infrastructure/Persistence/EntityConfiguration/UserConfiguration.cs`, `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Infrastructure/Persistence/EntityConfiguration/UserConfiguration.cs`,
  `MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Infrastructure/Persistence/EntityConfiguration/UserConfiguration.cs`),
  so a 69-byte value lands in the same column as a 64-byte one.
- **One shared password strength definition, applied by the framework's validators.** `PasswordComplexity`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/PasswordComplexity.cs`) defines the bounds as 8
  to 128 UTF-16 code units (`MinimumLength`; `MaximumLength`) and requires at least one
  uppercase letter, one lowercase letter, one decimal digit and one character that is neither a
  letter nor a digit, all Unicode-aware. Its `Evaluate` checks the minimum length and the
  four classes only; the upper bound is a separate rule. On the server,
  `StrongPasswordRules`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs`, rules) applies it, and Common's own request validators include it: register
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Validation/RegisterRequestValidator.cs`),
  change password (`ChangePasswordRequestValidator.cs`), reset (`ResetPasswordRequestValidator.cs`)
  and email confirmation when a new password is supplied (`EmailConfirmationRequestValidators.cs`).
  Neither ADC nor Store declares a register or change-password validator of its own, and no `.cs`
  file under either repo's `Source/` references `StrongPasswordRules` or `PasswordComplexity`, so both
  apps take the framework's rules. On the UI, `PasswordComplexityAttribute`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/PasswordComplexityAttribute.cs`)
  calls `Evaluate`, and the 128 limit is a separate `[StringLength]`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/RegisterModel.cs`, `ResetPasswordModel.cs`). Store's form and API therefore accept the same passwords: Store
  declares no register page of its own and serves Common.UI's
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/Register.razor`, model), and
  its profile page hosts the shared `ChangePasswordCard`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.UI/Pages/Users/Profile/Profile.razor`),
  which checks `Evaluate`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Auth/ChangePasswordCard.razor.cs`). The
  rule is still not a gate every hash passes: the sign-in rehash hashes the already-verified
  plaintext with no strength check (`AuthenticationServiceBase.Login.cs`), and the framework's seeder base
  hashes seed passwords unvalidated
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/IdentityModuleDbSeederBase.cs`).
  Helpdesk's own `FirstAdministratorSeeder`
  (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Infrastructure/Persistence/Seeding/FirstAdministratorSeeder.cs`)
  does run `StrongPasswordRules` on the configured password before hashing it.
- **The format, the counts and the upgrade are pinned by tests.**
  `PasswordHasherSecurityTests` pins `210_000`, `600_000`, 32, 64, 69 and `0x01`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Auth/PasswordHasherSecurityTests.cs`);
  accepts a legacy 64-byte digest computed at 600,000 and a versioned one; checks
  `HashPassword` against an independent known answer; proves a stored count of 300,000 is
  honored and reported by `NeedsRehash`; rejects out-of-range counts and unknown version
  bytes and a digest at 100,000; reads the private constants by reflection; keeps ADR-102's legacy-HMAC rejection; walks non-canonical length
  pairs across both shapes; rejects a valid header over an odd salt; round-trips its
  own output; pins `BurnIterations` to `Iterations`, 210,000 and below 600,000; and
  times the burn against a current-format verification to prove it runs a real derivation.
  `PasswordHasherTests` asserts the 69-byte hash and 32-byte salt
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Auth/PasswordHasherTests.cs`) and the
  `NeedsRehash` cases. `AuthenticationServicePasswordRehashTests` covers
  the sign-in path: a legacy hash on an opted-in user is rehashed and saved
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Auth/AuthenticationServicePasswordRehashTests.cs`),
  not rehashed a second time, left untouched for a user that does not opt in, and the
  sign-in still succeeds when the save throws, when the hasher throws and when the
  aggregate refuses; a wrong password never rehashes. The IL-shape rules from
  ADR-102 still hold the type to `Rfc2898DeriveBytes` and `CryptographicOperations`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/PasswordHashingFitnessTests.cs`, non-vacuity).

## Rationale
- **The hash is the right place for its own parameters.** The count travels with the digest it
  produced, so a future change in either direction re-derives records on their next sign-in instead
  of locking every account out, which is the failure ADR-102's Trade-offs called out.
- **The work factor should match the guidance for the primitive in use.** 210,000 is the published
  figure for PBKDF2-HMAC-SHA512; spending about 2.9 times that per sign-in bought no protection the
  guidance asks for and cost the CPU that the 2026-10-03 rehearsal ran out of.
- **An explicit version marker, not another data convention.** ADR-102 rejected selecting an algorithm
  from a data property such as salt length and said a future format change was better served by an
  explicit version marker (`102-pbkdf2-only-password-hashing.md`). The `0x01` byte is that
  marker, and the iteration bounds stop the data from choosing a weaker or abusive cost.
- **Sign-in is the only moment the upgrade is possible.** The plaintext exists only transiently at
  login, so the rehash runs there, after verification has proven it. Making it best effort keeps a
  failed write from turning a successful sign-in into an error.
- **A rehash is not a password change.** The interface contract keeps a re-derivation of the same
  password apart from a real change, so it raises no password-changed event and triggers nothing a
  change would, such as revoking sessions or notifying the owner (`IPasswordRehashableUser.cs`).
  No consuming app's `ChangePassword` raises such an event today, so the separate opt-in method
  is what keeps a future handler on a real change from firing on a rehash.

## Trade-offs
- **Legacy accounts are distinguishable by timing.** An unknown address burns a derivation at
  210,000 iterations (`PasswordHasher.cs`), the same as a wrong password against a
  current-format account (`AuthenticationServiceBase.Login.cs`, `PasswordHasher.cs`), while a wrong
  password against a legacy account verifies at 600,000 (`PasswordHasher.cs`). A caller
  timing failed logins can therefore tell a still-legacy account from a missing or current one until
  its first sign-in rehashes it. That slow set only shrinks: `HashPassword` always writes
  the versioned format at `Iterations` (`PasswordHasher.cs`) and registration hashes through it
  (`AuthenticationServiceBase.Registration.cs`). Registration already reveals whether an address
  exists: `RegisterAsync` returns `AuthErrorCodes.EmailAlreadyExists` for a taken address
  (`AuthenticationServiceBase.Registration.cs`).
- **The upgrade is opt-in.** An app whose `User` does not implement `IPasswordRehashableUser` keeps
  its legacy hashes indefinitely (`IPasswordRehashableUser.cs`), as does any custom hasher that
  does not override `NeedsRehash` (`IPasswordHasher.cs`). Helpdesk is in that position: it has no
  600,000-iteration records, but it also has no change-password or reset flow (its `ChangePassword` is
  called only at registration and by `FirstAdministratorSeeder`), so a later work-factor change would
  leave its stored hashes at 210,000 indefinitely unless the app adds the opt-in or such a flow.
- **The first sign-in after the change costs two derivations.** A legacy account verifies at 600,000
  (`AuthenticationServiceBase.Login.cs`) and is then hashed at 210,000, plus one extra
  save. Every later sign-in costs one derivation at 210,000.
- **New hashes resist offline guessing less than the old ones did.** A leaked table of current-format
  hashes costs an attacker 210,000 iterations per guess instead of 600,000. Accepted because that is
  the published figure for this primitive.
- **The work factor is still a compile-time constant** (`PasswordHasher.cs`), so changing it is a
  framework release rather than configuration; what changed is that the release no longer breaks
  stored credentials.
- **The format is now closed to unknown versions.** A version byte other than `0x01` verifies nothing
  (`PasswordHasher.cs`), so a future format needs code that reads its marker before
  any hash carrying it is written.

## Alternatives rejected
Weighed and rejected on 2026-10-23.
- **A separate iterations column.** It would carry the same information as the header at the price of
  a schema migration in every consumer. Revisit if a per-record parameter ever has to be queryable in
  the database rather than read at verification time.
- **Changing the constant without a stored count.** Under ADR-102's format every stored password would
  stop verifying (`102-pbkdf2-only-password-hashing.md`), leaving a reset for every account as
  the only remedy.
- **Argon2id.** It is not in the .NET base class library, so adopting it would add a native or
  third-party dependency to a framework that ships PBKDF2 only and pins that dependency in an IL-shape
  rule (`PasswordHashingFitnessTests.cs`). Revisit if the base class library ships it; the version
  byte is where such a change would be recorded.

## Consequences
- Signing in is cheaper for every account on the current format, and so is a failed attempt against
  one. An anonymous failed attempt that burns a derivation costs 210,000 iterations as well
  (`PasswordHasher.cs`), so the per-IP limits a conference venue needs cost less CPU on that
  branch too.
- The legacy population shrinks as accounts sign in; while the hasher still accepts legacy records,
  the 600,000 read path and the timing difference above both stay.
- A future work-factor change is a constant edit plus a release, with the upgrade riding the same
  sign-in path.

## Revision (2026-10-26)
Re-verified against current source. The decision, the format, the counts and the upgrade path are unchanged;
ADR-102 gained its Superseded banner.

1. The code references in this ADR were re-checked against the source. The ADC conference-mode value of 300 is
   set as `RateLimiting__AuthIpPermitLimit` in `MMCA.ADC/infra/main.bicep`.

## Revision (2026-10-28)
Re-verified against current source. The format, the counts, the bounds and the upgrade path are unchanged; the
record now names the shared password strength definition and where it is applied, and the Context's reading of
ADR-102 is narrowed.

1. Decision gains a bullet for the shared strength definition: `PasswordComplexity`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/PasswordComplexity.cs`) sets 8 to 128 code
   units and the four Unicode-aware character classes, and both
   `StrongPasswordRules` (`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs`) and `PasswordComplexityAttribute`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/PasswordComplexityAttribute.cs`) use it. The server rule is opt-in: it runs on Common's reset path and on ADC's register
   and change-password requests, not on Store's server validators, the sign-in rehash or the
   seeder, so Store's form and API can disagree on the same input.
2. Context no longer says ADR-102's Trade-offs covered a change "in either direction": ADR-102 names
   only raising the constant (`102-pbkdf2-only-password-hashing.md`), so the record now says
   that and adds, as its own observation, that any other change breaks verification the same way.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The format, the counts, the bounds and the sign-in upgrade are unchanged;
the unknown-account burn now runs at the legacy work factor, which inverts the timing trade-off, and Store's
server validators now check the character classes.

1. Decision's burn bullet is rewritten: `BurnPasswordVerificationCost`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`) no
   longer discards a `HashPassword` but calls the new default interface member
   `IPasswordHasher.BurnVerificationCost` (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/IPasswordHasher.cs`),
   which `PasswordHasher` implements at `BurnIterations`, the larger of the current and legacy counts
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordHasher.cs`). The
   change is recorded in the v1.313.0 changelog entry (`MMCA.Common/CHANGELOG.md`). The branch now
   also covers service accounts (`AuthenticationServiceBase.cs`).
2. Trade-offs: "Legacy accounts are distinguishable by timing" is replaced by its inverse. An unknown
   address and a legacy account both cost 600,000 iterations, while a current-format account's wrong
   password costs 210,000, so upgraded accounts are the distinguishable ones and their number grows.
3. Consequences no longer say every anonymous failed attempt is cheaper: the burn branch costs
   600,000 iterations while legacy records are accepted.
4. Decision's strength bullet: Store's server validators now apply `PasswordComplexity`'s bounds and
   four classes rule by rule
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/Validation/RegisterRequestValidator.cs`, `ChangePasswordRequestValidator.cs`), so the earlier note that Store's form and API disagree
   on `aaaaaaaa` is removed. Store still does not include `StrongPasswordRules`.
5. Decision's tests bullet adds the two burn tests
   (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Auth/PasswordHasherSecurityTests.cs`).
6. The code references in this ADR were re-checked against the source. The ADC Identity host no longer calls
   `AddCommonRateLimiting` itself; the composed host registers the limiter, and `MMCA.ADC/infra/main.bicep`
   sets `RateLimiting__AuthIpPermitLimit = 300`.

## Revision (2026-12-06)
Re-verified against current source. The format, the counts, the bounds and the sign-in upgrade are unchanged;
the unknown-account burn runs at the current work factor again, which reverses the timing trade-off once more,
the strength rule now runs through the framework's own validators, and ADC's conference-mode limit is
restated.

1. Decision's burn bullet is rewritten: `BurnIterations` is `Iterations`, 210,000
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordHasher.cs`), and
   `IPasswordHasher.BurnVerificationCost` is documented as costing a current-parameters verification
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/IPasswordHasher.cs`). The
   change is the v1.330.0 Breaking entry ("The unknown-account password burn runs at the current work factor",
   `MMCA.Common/CHANGELOG.md`), reversing the v1.313.0 highest-factor burn. The remarks on
   `BurnPasswordVerificationCost`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`) still describe the
   highest-factor burn, so the record notes that.
2. Trade-offs: "Upgraded accounts are distinguishable by timing" is replaced by "Legacy accounts are
   distinguishable by timing": an unknown address and a current-format account both cost 210,000
   iterations, a legacy record 600,000 until its first sign-in rehashes it.
3. Consequences: the anonymous burn branch is cheaper too, and only the legacy read path and the
   timing difference remain while legacy records are accepted.
4. Decision's strength bullet: the register, change-password, reset and email-confirmation
   validators in Common include `StrongPasswordRules`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Validation/RegisterRequestValidator.cs`, `ChangePasswordRequestValidator.cs`, `ResetPasswordRequestValidator.cs`, `EmailConfirmationRequestValidators.cs`); the ADC and Store validators the record cited no
   longer exist and neither repo references the rule or `PasswordComplexity`, so the "where a
   consumer opts in" framing and the Store rule-by-rule paragraph are removed.
5. Decision's tests bullet: the burn tests now pin `BurnIterations` to the current factor
   (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Auth/PasswordHasherSecurityTests.cs`)
   and time the burn against a current-format verification.
6. Context: ADC's conference-mode per-IP auth limit is 1200 per minute, one Redis window per IP
   shared by every Identity replica (`RateLimiting__Distributed` = `true` at
   `MMCA.ADC/infra/main.bicep`, explained); the
   `Program.cs` citation is dropped because its comment still names 300.
7. Decision's rehash bullet: the logger is `AuthenticationValidators.Logger`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationValidators.cs`, used at
   `AuthenticationServiceBase.cs`); the virtual `NullLogger` property it named is gone.
8. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The format, the counts, the bounds, the sign-in upgrade, the
current-factor burn and ADC's conference-mode limit are unchanged; Store's `ChangePassword` no longer raises a
password-changed event, and `AuthenticationServiceBase` was split into partial files (`.Login.cs`,
`.Registration.cs`, `.Sessions.cs`, `.SignInGates.cs` and `.AlternateSignIn.cs`).

1. Decision's consumer bullet: Store's `ChangePassword`
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Users/User.cs`) raises no
   domain event and no `.cs` file under `MMCA.Store/Source` declares `UserPasswordChanged`,
   so the bullet no longer says it does; ADC's `ChangePassword` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`)
   likewise raises none, as the bullet already recorded.
2. Rationale's "A rehash is not a password change" bullet no longer cites Store's event: it rests on
   the interface contract (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IPasswordRehashableUser.cs`),
   which keeps a future handler on a real change from firing on a rehash.
3. The code references in this ADR were re-checked against the source. The conference-mode block in
   `MMCA.ADC/infra/main.bicep` carries the value 1200.

## Revision (2026-12-18)
Re-verified against current source. The decision, the format, the counts, the bounds, the sign-in upgrade, the
current-factor burn and ADC's conference-mode limit are unchanged; the CPU evidence in Context and Rationale
is restated from what the repository records, and one note about an out-of-date source comment is removed.

1. Context: the sentence placing the hashing bottleneck at the ADC 2026 venue had no evidence in the
   repository for that attribution, and its per-hash cost of 0.3 to 0.5 core-seconds was not a recorded
   figure (the rehearsal numbers below imply about 0.4 per sign-in). It now states the recorded
   measurement: the 2026-10-03 rehearsal, run when every hash took 600,000 iterations, pinned all
   four Identity replicas at their 0.5 vCPU limit at about five sign-ins a second
   (`MMCA.ADC/infra/main.bicep`, `MMCA.ADC/infra/OPERATIONS.md`). Rationale's
   work-factor bullet names that rehearsal instead of a conference.
2. Decision's burn bullet: the remarks on `BurnPasswordVerificationCost`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs`)
   describe a burn at the hasher's current parameters, matching `BurnIterations`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordHasher.cs`) and the
   interface documentation
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/IPasswordHasher.cs`),
   so the bullet no longer says they describe the larger factor. The comment fix is recorded at
   `MMCA.Common/CHANGELOG.md`.
3. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The format, the counts, the bounds, the sign-in upgrade and the
current-factor burn are unchanged; MMCA.Helpdesk now stores passwords, and it does not opt in to the upgrade.

1. Decision's consumer bullet no longer says MMCA.Helpdesk holds no password material. Its `User`
   (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Domain/Users/User.cs`) stores
   `PasswordHash` and `PasswordSalt` and implements `IPasswordChangeableUser` but not
   `IPasswordRehashableUser`, so `RehashPasswordIfNeededAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs`) returns
   early for it. The bullet now names ADC and Store as the apps that opt in, and Trade-offs' opt-in
   bullet records what that means for Helpdesk at the next work-factor change: with no change-password
   or reset flow in the app, its stored hashes would keep their old count.
2. Decision's schema bullet covers three consumers: Helpdesk's `UserConfiguration`
   (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Infrastructure/Persistence/EntityConfiguration/UserConfiguration.cs`)
   also maps `PasswordHash` without a maximum length. Rationale's rehash bullet says no consuming
   app's `ChangePassword` raises a password-changed event, which now includes Helpdesk's.
3. Decision's strength bullet separates the framework's unvalidated seeder base from Helpdesk's
   `FirstAdministratorSeeder`
   (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Infrastructure/Persistence/Seeding/FirstAdministratorSeeder.cs`),
   which applies `StrongPasswordRules` before it hashes.

## Related
[ADR-102](102-pbkdf2-only-password-hashing.md) (the superseded record: the single PBKDF2 path, the
canonical-material guard and the tests this record keeps),
[ADR-032](032-password-hashing.md) (the original hasher and its call sites),
ADR-029 (authentication brute-force protection: lockout and rate limiting wrap the same login path
whose cost this record lowers),
[ADR-036](036-external-oauth-login.md) (external OAuth login: the credential-free account shape the
guard still rejects on the password path).
