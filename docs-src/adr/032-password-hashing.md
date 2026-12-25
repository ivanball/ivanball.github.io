# ADR-032: Password Hashing (PBKDF2-HMAC-SHA512) with Legacy-Hash Backward Compatibility

## Status
**Superseded by [ADR-102](102-pbkdf2-only-password-hashing.md) (2026-08-31).** Originally Accepted
(2026-06-29, adoption note revised 2026-07-06, registration note revised 2026-08-01, call-site hoist
recorded 2026-08-23). Revised 2026-10-26: ADR-102 is itself superseded by
[ADR-133](133-versioned-password-hash-work-factor.md), which now carries the current decision
(032 -> 102 -> 133), and the live sections below are rewritten to describe current source rather than
the migration-era design (the migration-era text survives only in the dated revisions): the HMAC branch
is gone, the load-bearing legacy branch is now the header-less 64-byte PBKDF2 hash read at 600,000
iterations, new hashes are versioned at 210,000 iterations, and a successful sign-in rehashes a stale
record through `NeedsRehash` for users that opt in. Revised 2026-10-28: the stale opening sentences saying
ADR-102 carries the current decision and the body is retained unchanged are removed, the 2026-10-26
sentence drops its clause about that earlier note, and the rehash anchors are refreshed. Revised
2026-11-23: the timing burn is now the hasher's own `BurnVerificationCost` default interface member,
which `PasswordHasher` runs at the 600,000-iteration legacy work factor and which also covers service
accounts, the rehash applies through the aggregate and skips the save when it is refused, and the
anchors are refreshed against v1.315.0. Revised 2026-12-06: since v1.330.0 the timing burn runs at the
current 210,000-iteration work factor, not the 600,000-iteration legacy one, so an unknown address
costs what a current-format account costs and a legacy record is the slower branch; anchors refreshed.
Revised 2026-12-08: `AuthenticationServiceBase` is now a partial class split by concern, so the
login, burn and rehash call sites are cited in `AuthenticationServiceBase.Login.cs` and registration in
`AuthenticationServiceBase.Registration.cs`; behavior is unchanged and the remaining anchors are
refreshed. Revised 2026-12-18: the adoption bullet now lists the email-confirmation account claim
(`AccountClaimService`), a framework service rather than a shared base, among the hasher call sites, and
the change-password anchors are refreshed.

## Context
Identity stores a credential as a (salt, hash) pair, never plaintext. The framework needs one
canonical hasher that every consuming Identity flow shares, so the key-derivation algorithm, work
factor, and comparison are decided once and not re-implemented per app. Two forces shape the choice:

- **A modern, deliberately slow KDF.** A fast hash (or a raw HMAC) makes offline brute force cheap if a
  credential table leaks, so the format must use a stretched, salted derivation tuned to current
  guidance, with a timing-safe comparison.
- **An existing corpus of already-stored passwords.** Earlier records were written as a bare 64-byte
  PBKDF2-HMAC-SHA512 digest at a fixed 600,000 iterations, with no header recording the work factor.
  Those rows cannot be force-reset, and they cannot be re-hashed in place: the plaintext needed to
  recompute a hash only exists transiently at the user's next sign-in. Verification therefore has to
  accept the old shape *and* the current one from the same stored bytes, with no schema flag
  distinguishing them. (The still older HMAC-SHA512 format with a 128-byte salt is no longer accepted;
  ADR-102 records its removal.)

## Decision
Provide a single `IPasswordHasher` (`MMCA.Common.Application.Interfaces.Infrastructure.Auth`, `IPasswordHasher.cs`) with one implementation `PasswordHasher`
(`Source/Core/MMCA.Common.Infrastructure/Auth/PasswordHasher.cs`), registered as a singleton via
`TryAddSingleton` (`Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`, in the public
`AddServices` extension member at `DependencyInjection.cs` that `AddInfrastructure`
(`DependencyInjection.cs`) calls at `DependencyInjection.cs`). The call site always runs, but
`TryAdd` semantics mean a host that has already registered its own `IPasswordHasher` keeps it: the
framework supplies the default hasher rather than forcing it. The type is stateless (only `const`
parameters), so the singleton lifetime is safe.

- **New passwords use versioned PBKDF2-HMAC-SHA512.** `HashPassword` (`PasswordHasher.cs`) draws a
  fresh 32-byte salt from `RandomNumberGenerator.GetBytes` (`PasswordHasher.cs`) and derives a
  64-byte key via `Rfc2898DeriveBytes.Pbkdf2` with `HashAlgorithmName.SHA512` (`ComputePbkdf2Hash`, `PasswordHasher.cs`). It writes a 69-byte hash: the version byte `0x01`, a 4-byte big-endian
  iteration count, then the 64-byte digest (`PasswordHasher.cs`). The constants are
  `SaltSize = 32` (`PasswordHasher.cs`), `HashSize = 64` (`PasswordHasher.cs`) and
  `Iterations = 210_000` (`PasswordHasher.cs`), the OWASP figure for PBKDF2-HMAC-SHA512. The
  versioned format and the work factor are owned by ADR-133.
- **Verification reads the work factor from the stored bytes, not from a flag.** `VerifyPassword`
  (`PasswordHasher.cs`) returns false unless the salt is `SaltSize` bytes and `TryReadIterations`
  accepts the hash (`PasswordHasher.cs`). `TryReadIterations` (`PasswordHasher.cs`) accepts
  exactly two shapes: a header-less 64-byte hash, read at `LegacyIterations = 600_000`
  (`PasswordHasher.cs`), or a 69-byte hash whose version byte is `0x01` and whose stored count lies
  between `MinIterations = 100_000` (`PasswordHasher.cs`) and `MaxIterations = 2_000_000`
  (`PasswordHasher.cs`). Any other material verifies nothing, so the same call site verifies both
  shapes transparently. The bounds cap a tampered row rather than freeze it: such a row can still move
  the work factor anywhere from 100,000 to 2,000,000, or to 600,000 by taking the header-less shape,
  but cannot drop below the floor or force an unbounded verification (`PasswordHasher.cs`).
- **The legacy branch is load-bearing, not dead code.** The 64-byte branch of `TryReadIterations`
  (`PasswordHasher.cs`) is the only path by which a record written before versioning still
  verifies. A refactor that "simplifies" it away would compile cleanly, pass the current-format tests,
  deploy without error, and then silently reject every record not yet upgraded. There is no exception
  and no startup failure to catch it; the only symptom is that those users cannot sign in.
- **A successful sign-in upgrades a stale record.** `IPasswordHasher` declares
  `NeedsRehash(byte[] hash)` as a default interface member returning false (`IPasswordHasher.cs`),
  so a host-supplied hasher need not implement it. `PasswordHasher.NeedsRehash`
  (`PasswordHasher.cs`) returns true for a legacy 64-byte hash and for a versioned hash whose
  stored count differs from `Iterations`, and false for the current shape and for unrecognized
  material. After tokens are issued, `AuthenticationServiceBase` calls `RehashPasswordIfNeededAsync`
  (`AuthenticationServiceBase.Login.cs`), which runs only when issuance
  succeeded and the user implements `IPasswordRehashableUser`, checks `NeedsRehash`,
  hashes the verified plaintext, applies it through the aggregate's own `RehashPassword` and saves through the unit of work, all inside `BestEffort.ExecuteAsync`.
  An aggregate that refuses the new material is logged as `PasswordRehashRejected` and the save is
  skipped; any other failure is logged and the record is upgraded on a later sign-in,
  never failing a sign-in that already succeeded. Both apps opt in (ADC `User.cs`, Store
  `User.cs`).
- **A sign-in with no password to check still pays a verification's cost.** `IPasswordHasher` declares
  a third default interface member, `BurnVerificationCost(string password)`, which by default derives
  one `HashPassword` and discards it (`IPasswordHasher.cs`). `PasswordHasher` implements it
  explicitly (`PasswordHasher.cs`), deriving over a fresh salt (`PasswordHasher.cs`) at
  `BurnIterations` (`PasswordHasher.cs`), which equals `Iterations` (210,000), so the burn costs
  what verifying a current-format record costs. Every new, changed, reset and rehashed record verifies
  at that factor; burning at the 600,000-iteration legacy factor would make an unknown address about
  three times slower than every current account (`PasswordHasher.cs`). A record still on the
  legacy shape therefore answers slower than an unknown address until its first sign-in re-derives it.
- **Comparison is constant time.** The single PBKDF2 path compares the recomputed digest to the trailing
  `HashSize` bytes of the stored hash (`PasswordHasher.cs`) with
  `CryptographicOperations.FixedTimeEquals` (`PasswordHasher.cs`), which always reads the full
  length so the verify time does not leak how many leading bytes matched.
- **Adopted by both apps' Identity flow, through shared bases.** Each app's `AuthenticationService` is a
  sealed subclass of `AuthenticationServiceBase<TUser>`, a partial class whose primary constructor is declared
  in `Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs` (`IPasswordHasher` parameter) and
  whose sign-in logic is split across `AuthenticationServiceBase.*.cs` partial files by concern. Each app
  subclass passes the hasher into the base constructor rather than calling it. The base owns every sign-in
  call site: the login-time `VerifyPassword` (`AuthenticationServiceBase.Login.cs`), the registration-time
  `HashPassword` (`AuthenticationServiceBase.Registration.cs`), the timing burn for an unknown account, one
  with no stored credential such as an external-OAuth account, or a machine client's service account (ADR-140)
  (`BurnPasswordVerificationCost` at `AuthenticationServiceBase.Login.cs`, calling `BurnVerificationCost`,
  reached when `CanSignInWithPassword` is false) and the rehash above. ADC's subclass declares the parameter
  and forwards it
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs`, passed to
  the base constructor call); Store's does the same
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs`). The
  remaining hasher call sites are framework code too: change-password, reset-password and seeding are each
  hoisted into their own shared base, and the email-confirmation account claim is a sealed framework service.
  Change-password lives in `ChangePasswordHandlerBase<TUser, TCommand>` (`ChangePasswordHandlerBase.cs`,
  `IPasswordHasher`), which verifies the current password (`ChangePasswordHandlerBase.cs`) before hashing the
  new one (`ChangePasswordHandlerBase.cs`) and applying the aggregate's `ChangePassword`
  (`ChangePasswordHandlerBase.cs`). Reset-password lives in `ResetPasswordHandlerBase<TUser, TCommand>`
  (`MMCA.Common.Application.Users.UseCases.ResetPassword`, `ResetPasswordHandlerBase.cs`, `IPasswordHasher`),
  which hashes the new password (`ResetPasswordHandlerBase.cs`). Each app's `ChangePasswordHandler` and
  `ResetPasswordHandler` only declares the `IPasswordHasher` parameter and forwards it
  (`ChangePasswordHandler.cs` and `ResetPasswordHandler.cs` in both ADC and Store). Seeding lives in
  `IdentityModuleDbSeederBase<TUser>` (`MMCA.Common.Infrastructure.Persistence.DbContexts.Seeding`,
  `IdentityModuleDbSeederBase.cs`, `IPasswordHasher` through the primary constructor and the secondary
  constructor, held in the `PasswordHasher` property), which hashes each seeded account's password through
  that property (`IdentityModuleDbSeederBase.cs`); each app's `IdentityModuleDbSeeder` supplies only the
  account list, an `EmailExistsAsync` existence check (abstract at `IdentityModuleDbSeederBase.cs`; ADC and
  Store `IdentityModuleDbSeeder.cs`) and a `CreateUser` factory (abstract at `IdentityModuleDbSeederBase.cs`)
  and forwards the hasher (`IdentityModuleDbSeeder.cs` in both ADC and Store). The account claim lives in
  `AccountClaimService` (`Source/Core/MMCA.Common.Application/Auth/EmailConfirmation/AccountClaimService.cs`,
  `IPasswordHasher`), which verifies the account's current password or hashes a new one and applies the
  aggregate's `ChangePassword`. It is registered through `TryAddScoped`
  (`Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`) and reached through
  `ConfirmEmailHandlerBase` (`ConfirmEmailHandlerBase.cs`); each app's `ConfirmEmailHandler` declares and
  forwards `IAccountClaimService`, never the hasher (`ConfirmEmailHandler.cs` in both ADC and Store).
  [ADR-116](116-identity-completions-opt-in.md) owns the claim flow. Every hasher invocation both apps depend
  on therefore sits in framework code; no file under either app's `Source/` calls `HashPassword`,
  `VerifyPassword` or `NeedsRehash`. The one app-side lookup is each app's `IdentityModuleSeeder`, which
  resolves `IPasswordHasher` through `GetRequiredService` (ADC `IdentityModuleSeeder.cs`, Store
  `IdentityModuleSeeder.cs`) to construct the seeder rather than injecting it.

## Rationale
- **One framework-owned primitive, not per-app crypto.** Putting the algorithm, work factor, salt size,
  and comparison in a single shared type means a future hardening (raising iterations, changing the KDF)
  is one edit that every consumer inherits, rather than a hunt across Identity modules.
- **Migrate on the user's own sign-in, with no flag day.** Because the stored bytes themselves carry the
  work factor, legacy records keep working untouched, and there is no bulk migration job, no reset email
  blast, and no `IsLegacy` column to maintain. A record moves to the current format the next time its
  owner signs in (the opt-in rehash) or sets or changes a password (which always writes the versioned
  shape).
- **Slow-by-design KDF over a fast hash.** PBKDF2-HMAC-SHA512 at a high iteration count makes offline
  cracking of a leaked table expensive, which a single-pass HMAC does not, and storing the count per
  hash lets that count move without breaking a single stored credential.

## Trade-offs
- **The legacy branch is a correctness dependency that looks deletable.** Its load-bearing role is
  invisible from the method body alone, so it is the most refactor-fragile line in the hasher. The
  mitigation is this record plus focused regression tests:
  `Tests/Core/MMCA.Common.Infrastructure.Tests/Auth/PasswordHasherSecurityTests.cs` verifies a
  legacy 64-byte digest computed at 600,000 iterations, `PasswordHasherSecurityTests.cs` pins
  `LegacyIterations`, and `Auth/PasswordHasherTests.cs` asserts `NeedsRehash` is true for a legacy
  hash, alongside the current-format coverage at `PasswordHasherTests.cs` (69-byte versioned hash),
  `PasswordHasherSecurityTests.cs` (a hash it produced verifies) and `PasswordHasherTests.cs`
  (a wrong password does not). The removed HMAC format is pinned the other way:
  `PasswordHasherSecurityTests.cs` asserts a 128-byte-salt HMAC-SHA512 digest is rejected. The burn
  is pinned too: `PasswordHasherSecurityTests.cs` holds `BurnIterations` equal to `Iterations`
  (210,000) and below the legacy 600,000 checks the burn runs a real
  derivation (at least a quarter of a current-format verification, with no upper bound).
- **An unknown address matches a current account, not a legacy one.** The burn runs at the current
  work factor (`PasswordHasher.cs`), so a record not yet re-derived from the legacy 64-byte shape
  verifies at 600,000 iterations and answers slower than an unknown address until its owner's next
  sign-in rehashes it. The design accepts that shrinking tail over making every unknown address about
  three times slower than every current account.
- **Format selection is keyed on hash length and a version byte.** It relies on the legacy (64 bytes)
  and versioned (69 bytes) shapes being distinct. They are, and corrupt or hostile material at worst
  fails to verify rather than misauthenticates (`PasswordHasherSecurityTests.cs`), but a future
  format has to claim a new version byte rather than reuse `0x01`.
- **The upgrade is opt-in and best effort.** A user whose app type does not implement
  `IPasswordRehashableUser`, or who never signs in, stays on the old shape indefinitely, and a failed
  rehash save is only retried on a later sign-in. The design accepts that tail rather than run a bulk
  job that would need plaintext it does not have.
- **The work factor is a fixed compile-time constant.** `Iterations = 210_000` is not configurable per
  host, so raising it is a framework change and a release, not an appsetting. Because each hash stores
  its own count (accepted only between `MinIterations` and `MaxIterations`), raising it re-derives
  records on their next sign-in rather than breaking them. That keeps the security floor uniform across
  consumers at the cost of per-deployment tuning.

## Related
ADR-004 (cross-service JWT / JWKS authentication: the hasher gates credential verification that issues the
tokens that ADR-004 then validates across services),
ADR-005 (soft-delete vs erasure: the same Infrastructure layer's `EncryptedStringConverter` protects other
sensitive columns, the at-rest counterpart to hashing credentials),
ADR-029 (authentication brute-force protection: lockout and throttling wrap the same login path whose
final credential check is this hasher),
[ADR-102](102-pbkdf2-only-password-hashing.md) (PBKDF2-only hashing: removed the HMAC-SHA512 branch),
[ADR-133](133-versioned-password-hash-work-factor.md) (versioned password hash work factor: owns the
69-byte format, the 210,000-iteration constant, the stored-count bounds and the rehash on sign-in).
The reader-facing summary is the "Password hashing" entry in MMCA.Common's `SECURITY.md`, which
describes the same current design.

## Revision (2026-08-23)
**The decision is unchanged: one framework-owned `IPasswordHasher`, PBKDF2-HMAC-SHA512 for new passwords,
salt-length dispatch on verification.** What changed is where the last two call sites live. The two use cases
this record used to list as exceptions to the base-hoisting pattern (`ChangePasswordHandler` and
`IdentityModuleDbSeeder`) have since been hoisted the same way `AuthenticationService` was, into their own
shared Common bases.

1. **Change-password.** The verify-then-hash workflow lives once in `ChangePasswordHandlerBase<TUser, TCommand>`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ChangePassword/ChangePasswordHandlerBase.cs`):
   `VerifyPassword` against the stored hash and salt, `HashPassword` for the new credential,
   and the aggregate's own `ChangePassword` invariant. The per-app classes remain as sealed subclasses
   with no body of their own (ADC `ChangePasswordHandler.cs`, Store `ChangePasswordHandler.cs`),
   deliberately keeping their names: `HandlerName` defaults to the runtime type name
   (`ChangePasswordHandlerBase.cs`), so the `source` reported on every error stays the
   `ChangePasswordHandler` string clients already match on.
2. **Seeding.** The seed hash call lives once in `IdentityModuleDbSeederBase<TUser>`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/IdentityModuleDbSeederBase.cs`, hashing). The per-app seeders now supply data rather than behavior: an `Accounts` list plus a
   `CreateUser` factory (abstract at `IdentityModuleDbSeederBase.cs`), forwarding `IPasswordHasher` to the base
   constructor (ADC `IdentityModuleDbSeeder.cs`, Store `IdentityModuleDbSeeder.cs`).

The effect on this ADR's guarantees: the "one framework-owned primitive" rationale now holds for the whole
Identity credential surface, not just login and registration. No file under either app's `Source/` invokes
`IPasswordHasher` at all; both apps only inject it and pass it to a Common base, so a future hardening (a
higher work factor, a third format) reaches every credential path in both apps through the framework alone.

## Revision (2026-10-26)
Re-verified against current source. The core decision is unchanged: one framework-owned `IPasswordHasher`,
PBKDF2-HMAC-SHA512, constant-time comparison, `TryAdd` registration and every call site hoisted into a
Common base. What moved is the compatibility story and the work factor, so the live sections now describe
current source and point at [ADR-133](133-versioned-password-hash-work-factor.md), which supersedes
ADR-102 and carries the current decision.

1. **The HMAC legacy branch is gone.** There is no `LegacyHmacSaltSize`, `ComputeLegacyHash` or
   `HMACSHA512` in `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordHasher.cs`, and
   `PasswordHasherSecurityTests.cs` asserts a 128-byte-salt HMAC digest is rejected. The legacy
   shape still accepted is a header-less 64-byte PBKDF2 hash read at `LegacyIterations = 600_000`
   (`PasswordHasher.cs`, `TryReadIterations`).
2. **New hashes are versioned at 210,000 iterations.** `Iterations = 210_000` (`PasswordHasher.cs`);
   `HashPassword` writes `0x01`, a 4-byte big-endian count and the digest, 69 bytes in all
   (`PasswordHasher.cs`). A stored count is accepted only between `MinIterations = 100_000` and `MaxIterations = 2_000_000`.
3. **Rehash on sign-in replaces "no automatic rehash".** `IPasswordHasher.NeedsRehash` is a default
   interface member returning false (`IPasswordHasher.cs`); `PasswordHasher.NeedsRehash`
   (`PasswordHasher.cs`) reports the legacy shape and a stale count.
   `AuthenticationServiceBase.RehashPasswordIfNeededAsync` (`AuthenticationServiceBase.cs`) runs
   best effort after tokens are issued, only for users implementing `IPasswordRehashableUser`,
   checking `NeedsRehash` and hashing. Both apps opt in (ADC `User.cs`, Store
   `User.cs`).
4. **A fourth hoisted call site.** `ResetPasswordHandlerBase` (`ResetPasswordHandlerBase.cs`) hashes; the app `ResetPasswordHandler`s only forward the hasher (ADC, Store). Each
   app's `IdentityModuleSeeder` resolves `IPasswordHasher` through `GetRequiredService` (ADC, Store) to construct the seeder; no app file calls a hasher method.
5. **MMCA.Common's `SECURITY.md` is a multi-line entry** describing the same current design, so Related
   now points at it as the reader-facing summary rather than as a note this ADR supersedes.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision is unchanged, and the live sections still describe current
source; what moved is the Status block.

1. **The Status no longer contradicts itself.** Its opening sentences reported the HMAC-SHA512 branch
   deleted, said ADR-102 carries the current decision and said the body is retained unchanged. ADR-102
   is itself superseded (`102-pbkdf2-only-password-hashing.md`, `133-versioned-password-hash-work-factor.md`)
   and the 2026-10-26 sentence after them rewrote the body, so they are removed. That 2026-10-26 sentence
   also drops its clause "so the earlier note that the body is retained unchanged no longer holds",
   whose referent went with them; the rest of it is unchanged and still names
   [ADR-133](133-versioned-password-hash-work-factor.md) as carrying the current decision.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision is unchanged: one framework-owned `IPasswordHasher`,
PBKDF2-HMAC-SHA512 at 210,000 iterations for new hashes, the load-bearing header-less 64-byte branch,
constant-time comparison, opt-in rehash on sign-in and every call site hoisted into a Common base. What moved
is the timing burn and a detail of the rehash.

1. **The timing burn belongs to the hasher.** `IPasswordHasher` has a third default interface member,
   `BurnVerificationCost(string password)`, defaulting to a discarded `HashPassword` (`IPasswordHasher.cs`).
   `PasswordHasher` implements it explicitly (`PasswordHasher.cs`) at `BurnIterations` (`PasswordHasher.cs`),
   the larger of `Iterations` and `LegacyIterations`, so the burn costs 600,000 iterations, not the 210,000 a
   `HashPassword` costs. `AuthenticationServiceBase` reaches it through `BurnPasswordVerificationCost`
   (`AuthenticationServiceBase.cs`) when `CanSignInWithPassword` is false, which also covers a machine
   client's service account (ADR-140). The Decision gains a bullet for it and the adoption bullet's burn
   clause is corrected.
2. **The rehash applies through the aggregate.** `RehashPasswordIfNeededAsync` passes the new hash to
   the aggregate's `RehashPassword` (`AuthenticationServiceBase.cs`); a refused invariant is
   logged as `PasswordRehashRejected` and returns before the unit-of-work save.
3. **Test references corrected.** `PasswordHasherTests.cs` holds both the wrong-password test and the
   `[Theory]` of the null-or-empty-password throw test, so the "verify true and false" pair now cites
   `PasswordHasherSecurityTests.cs` (a produced hash verifies) and `PasswordHasherTests.cs`. The burn tests in
   `PasswordHasherSecurityTests.cs` are added to the Trade-offs list.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision is unchanged: one framework-owned `IPasswordHasher`,
PBKDF2-HMAC-SHA512 at 210,000 iterations for new hashes, the load-bearing header-less 64-byte branch,
constant-time comparison, opt-in rehash on sign-in, the hasher-owned timing burn and every call site hoisted
into a Common base. What moved is the burn's work factor (v1.330.0).

1. **The timing burn runs at the current work factor.** `BurnIterations` is now `Iterations`
   (`PasswordHasher.cs`, 210,000), not the larger of `Iterations` and `LegacyIterations`; its doc
   comment (`PasswordHasher.cs`) and the interface contract (`IPasswordHasher.cs`) say the
   burn costs a current-parameter verification, because burning at 600,000 made an unknown address
   about three times slower than every current account. The Status, the Decision burn bullet and the
   Trade-offs test list are corrected, and a Trade-offs bullet records that a not-yet-rehashed legacy
   record is now the slower branch.
2. **Burn tests re-described.** `PasswordHasherSecurityTests.cs`
   (`BurnIterations_EqualsTheCurrentWorkFactor`) asserts `BurnIterations` equals `Iterations` and the
   pinned 210,000 and is below the legacy 600,000;
   (`BurnVerificationCost_RunsARealDerivation`) checks the burn runs a real derivation, at least a quarter of a
   current-format verification (a lower bound only; pins the factor).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision is unchanged: one framework-owned `IPasswordHasher`,
PBKDF2-HMAC-SHA512 at 210,000 iterations for new hashes, the load-bearing header-less 64-byte branch,
constant-time comparison, opt-in rehash on sign-in, the hasher-owned timing burn at the current work factor
and every call site hoisted into a Common base. What moved is where the base's call sites live.

1. **`AuthenticationServiceBase` is a partial class split by concern.** The primary constructor is
   declared in `AuthenticationServiceBase.cs` (`IPasswordHasher` parameter); the login path,
   the timing burn and the rehash live in `AuthenticationServiceBase.Login.cs`, and registration in
   `AuthenticationServiceBase.Registration.cs`. The adoption bullet now cites those files.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision is unchanged: one framework-owned `IPasswordHasher`,
PBKDF2-HMAC-SHA512 at 210,000 iterations for new hashes, the load-bearing header-less 64-byte branch,
constant-time comparison, opt-in rehash on sign-in, the hasher-owned timing burn at the current work factor
and every hasher invocation in framework code. What moved is the list of call sites, which omitted one.

1. **The email-confirmation account claim is a hasher call site.** `AccountClaimService`
   (`Source/Core/MMCA.Common.Application/Auth/EmailConfirmation/AccountClaimService.cs`) calls
   `VerifyPassword` and `HashPassword`. It is a sealed framework service registered
   at `DependencyInjection.Auth.cs` and injected into `ConfirmEmailHandlerBase`
   (`ConfirmEmailHandlerBase.cs`), not a shared base the apps subclass, so the adoption bullet no
   longer says that every remaining call site is hoisted into its own base.
2. The code references in this ADR were re-checked against the source.
