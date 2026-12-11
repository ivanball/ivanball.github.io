# Field-Level Encryption in EF Core: AES-GCM for PII Columns

> Series: MMCA.Common · Article #46 (deep-dive) · Pillar P3 · Group G07 · Rubric §11,§30 · ADR-037 ·
> Status: grounded in `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Encryption/EncryptedStringConverter.cs`,
> `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Encryption/EncryptedStringConverterTests.cs`,
> `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Encryption/EncryptedStringConverterReEncryptionTests.cs`,
> `Website/docs-src/adr/037-field-level-encryption-at-rest.md`, and the rubric
> (`Website/docs-src/governance/ArchitectureEvaluationCriteria.md`, §11 and §30). Revised 2026-08-15 for
> MMCA.Common PR #247 (versioned ciphertext envelope plus key ring); revised 2026-10-22 for ADR-037's
> 2026-10-21 revision (`MarkForReEncryption` rotation step and audit-trail redaction, v1.247.0). No em dashes.

**Subtitle:** Transparent database encryption protects the file, then decrypts for anyone who can query
it. When a column holds data sensitive enough that a database reader should still see ciphertext, you
need a second layer: an AES-256-GCM EF Core value converter that encrypts a PII column per property,
formalized in ADR-037.

---

You turned on Transparent Data Encryption (TDE) and closed the "data at rest" line item. The database
files are encrypted, the backups are encrypted, the audit checkbox is green. Then a backup gets restored
onto a host it should never have touched, or an over-privileged reporting connection runs a `SELECT`, and
every email address, every phone number, every national ID comes back in plaintext.

That is not a TDE bug. That is TDE working exactly as designed. TDE encrypts the pages on disk and
decrypts them transparently for any principal that can open the database. Its threat model is a stolen
disk, not a stolen query. The moment a reader is inside the database boundary, the whole point of the
control has already been served, and the data is clear.

Some columns are sensitive enough to deserve a second, tighter boundary: the value should be ciphertext
the instant it leaves the application, so that only a holder of the application key, not merely a database
reader, can turn it back into text. In MMCA.Common that boundary is one EF Core value converter.

## Why it matters

The gap between "the database is encrypted" and "this column is protected" is where compliance findings
live. A PII inventory (rubric §30 asks for exactly this: what is collected, where it is stored, who can
access it) will list columns whose readership you cannot actually constrain to your application. A DBA, a
replicated read model, a support tool with a broad connection, a restored backup on a laptop: each is a
legitimate database reader, and under TDE alone each sees plaintext.

Rubric §11 makes the same demand from the attacker's side: data-at-rest protection and PII handling as a
correctness property, not a deployment afterthought. The two categories meet on one column. §11 defends
against whoever should not have the data; §30 answers to the regulator who asks where the data is and who
can read it. Field-level encryption is a single control that speaks to both, because it moves the trust
boundary from "can reach the database" to "holds the application key."

This is a distinct control from the two sensitive-data mechanisms the framework already records.
Password hashing (ADR-032) is deliberately one-way: a credential is stored so it can be verified, never
recovered. Erasure (ADR-005) removes or anonymizes personal data on a data-subject request. Neither
covers the case of a field that must stay retrievable in plaintext to the application yet be unreadable
in the database itself. That is the case ADR-037 answers: an at-rest, reversible, column-level
confidentiality control.

## The MMCA answer: one value converter, applied per property

The mechanism is `EncryptedStringConverter`, a sealed `ValueConverter<string, string>` in the
`MMCA.Common.Infrastructure.Persistence.Encryption` namespace. You attach it to a single property in an
EF entity configuration, and from that point on the property encrypts on write and decrypts on read.
Application code, domain code, DTOs, handlers: all of them keep working with an ordinary `string` and
never see ciphertext.

```csharp
// Wire the converter onto the sensitive column in the entity configuration.
// (Illustrative: the first HasConversion call is the converter's own documented usage,
//  the second paraphrases the key-ring constructor, the layout comment
//  describes what Encrypt actually writes, and the last two lines sketch rotation step 3.)
builder.Property(e => e.SocialSecurityNumber)
    .HasConversion(new EncryptedStringConverter(encryptionKey)); // encryptionKey: 32 bytes

// The same converter over a ring of versioned keys, writing under version 2.
builder.Property(e => e.SocialSecurityNumber)
    .HasConversion(new EncryptedStringConverter(
        new Dictionary<byte, byte[]> { [1] = retiringKey, [2] = currentKey },
        currentKeyVersion: 2));

// On write, the stored value is Base64 of:
//   [key version (1)] [nonce (12)] [ciphertext (N)] [tag (16)]
// On read, the version byte picks the key, and the tag (which covers that byte) is verified.

// Re-encrypting a loaded row under the current version: mark, then save.
EncryptedStringConverter.MarkForReEncryption(dbContext.Entry(entity));
await dbContext.SaveChangesAsync(cancellationToken);
```

Four properties of that converter are worth naming precisely, because they are the whole design.

**It is authenticated, not merely confidential.** Both directions use `AesGcm`, AES-256 in Galois/Counter
Mode, which binds a 128-bit authentication tag to the ciphertext. Encryption gives you confidentiality;
the tag gives you integrity for free. A value that has been tampered with or corrupted, but still decodes
as Base64 and names a registered key version, fails the tag check inside `AesGcm.Decrypt` and throws
rather than silently returning garbage plaintext. The converter also rejects, up front, any stored value
too short to even hold a key version, a nonce and a tag, and any value whose version byte has no
registered key, throwing a `CryptographicException` before it ever calls into the primitive (a value that
is not Base64 at all fails earlier still, at decoding).

**Every key is exactly 256 bits, and the converter refuses anything else.** There are two constructors.
The single-key one takes a raw `byte[]`, null-checks it with `ArgumentNullException.ThrowIfNull`, and
throws `ArgumentException` unless the key is exactly 32 bytes (256 bits); it is sugar for a one-entry
key ring registered at version 1. The other takes an `IReadOnlyDictionary<byte, byte[]>` key ring plus
the version to write with, and validates the whole thing once at construction: the ring must be non-null
and non-empty, no entry may be null, every key must be exactly 32 bytes, and the nominated current
version must actually be present. The validated ring is then copied into a `FrozenDictionary`, so
mutating the dictionary you passed in cannot change which keys the converter uses afterwards. There is a
`GenerateKey()` helper that produces a cryptographically random 32-byte key via
`RandomNumberGenerator.GetBytes(KeySize)` (with `KeySize = 32`) for initial setup. The envelope sizes are fixed constants: a 1-byte
key version, a 12-byte nonce (96 bits, the size NIST recommends for GCM) and a 16-byte tag (128 bits).

**The storage envelope is versioned and self-describing, and the ciphertext is non-deterministic.** On
write, `Encrypt` resolves the current key from the ring, takes the UTF-8 bytes of the plaintext, draws a
fresh random 12-byte nonce, runs `AesGcm.Encrypt`, then lays out
`[key version] [nonce] [ciphertext] [tag]` in one buffer and Base64-encodes it into the string column. On
read, `Decrypt` Base64-decodes, reads the version byte at position 0 to select the key, slices the three
remaining regions back out by their fixed offsets using spans, and calls `AesGcm.Decrypt`, which validates
the tag while decrypting. Because the nonce is fresh on every write, the same plaintext encrypts to
different ciphertext every single time. That is the correct confidentiality default: a deterministic
scheme would leak equality and frequency over the column, and this one does not.

**The version byte is authenticated, and that makes rotation a supported operation.** The version is not
merely stored next to the ciphertext, it is passed to AES-GCM as associated data on both encrypt and
decrypt, so the authentication tag covers it. Rewriting the version byte of a stored value therefore fails
the tag check instead of quietly redirecting decryption to a different key, and it fails even when the
substituted version happens to map to the same key: a test registers one key under two versions, flips the
byte, and still gets a `CryptographicException`. Because writes always stamp the current version while
reads take their key from the data, rotation is a four-step operation with no maintenance window: add the
new key to the ring and make it current while keeping the old version registered, deploy (new writes carry
the new version, existing rows keep decrypting under theirs), re-encrypt the old rows in the background at
whatever pace the table allows (load each entity, call `EncryptedStringConverter.MarkForReEncryption` on
its entry, then save), then drop the retired version from the ring. The explicit mark in step 3 is not
optional. Change tracking compares the decrypted plaintext against its snapshot, so after a plain
load-and-save the property looks unchanged, the UPDATE leaves its column out, and the row keeps its old
version byte. `MarkForReEncryption` sets `IsModified` on every property of the entry mapped through the
converter and returns how many it marked; an owned type is tracked as an entry of its own and has to be
passed separately. A value whose version is no longer registered throws a `CryptographicException` naming
only the version number, never key material, which is the loud failure rather than the silent one.

There is one deliberate passthrough: both directions short-circuit on a null-or-empty string, so a NULL
or empty column stays as-is rather than becoming a block of ciphertext for the empty string.

Where do the keys come from? Not from the framework. The converter takes raw key material as a
constructor argument, one `byte[]` or a whole ring, and stops there: no DI registration, no options type,
no key provider for this converter, and no automatic refresh, since the ring is frozen at construction and
adding a version means constructing a new converter. The framework's other key material does not reach it
either: the JWKS signing-key provider and the Data Protection key ring (which a cloud adapter can protect
with a Key Vault or KMS key, see [cloud-neutral vendor adapters](cloud-neutral-vendor-adapters.md)) supply
none of its keys. The adopting entity configuration
supplies the keys, and the converter's own XML documentation is explicit that they belong in Azure Key
Vault, user-secrets, or an environment variable, and never hardcoded. That lines up with rubric §11's
secrets criterion (in a vault or managed identity, never in source or plain config), and it keeps the
crypto primitive free of any opinion about your secret store.

One other Infrastructure type does recognize the converter, and it matters for a PII column: the
audit-trail interceptor. The change tracker hands that interceptor the model-side value of a property,
which for an encrypted column is the decrypted plaintext, so recording it would write in clear text exactly
what the column encrypts. The interceptor therefore records its redaction token, never the value, for any
property whose value converter is an `EncryptedStringConverter`, with no attribute or marker needed on
the property.

It is also stateless and context-free on purpose. Version resolution is data-driven from the stored
envelope and never consults the `DbContext`, because a value converter is a pair of compiled expressions
running inside the provider's materialization path: it cannot reach the context, the current user, or any
ambient request scope. Per-tenant and per-request key selection are therefore deliberately out of scope
here; that shape wants a `SaveChanges` interceptor or application-layer encryption above EF Core, where
the request context is still reachable.

## The honest part: shipped, tested, latent

Here is what separates this from a "look what we built" post. This converter is not in production. Zero
columns across the four repositories are encrypted with it today. The plumbing is complete and the
encrypt/decrypt round-trip, the 32-byte key guard on both construction paths, four of the five
ring-validation guards (every one except the null-entry check), the defensive copy of the caller's
dictionary, the version byte each write stamps, a full rotation round-trip, an unregistered version, a
rewritten version byte, the empty-string passthrough, and the too-short-ciphertext rejection are all
exercised by `EncryptedStringConverterTests` (21 cases). Two further suites wire the converter into a real
EF model: `EncryptedStringConverterReEncryptionTests` saves a row under version 1 in an SQLite table, then
rewrites it under version 2 through `MarkForReEncryption`, and the audit-trail test harness maps an
encrypted property to prove the redaction. All three are tests; no `*Configuration.cs` in any repo calls
`.HasConversion(new EncryptedStringConverter(...))`. ADR-037 records that posture in the open: the
capability is proven by tests, not by any deployed column. It records the coverage limit just as
openly: the only tag failure a test provokes is the rewritten version byte, and no test flips a bit inside
the ciphertext body or decrypts under a wrong key at the same version, so integrity over the ciphertext
itself rests on the AES-GCM primitive rather than on a test.

That is deliberate. The framework's job is to decide the algorithm, the key size, the nonce size, and the
storage envelope once, in a single shared type, so that the first team to adopt it inherits a reviewed
primitive instead of hand-rolling AES-GCM in a module. ADR-005 already names this converter as the
mechanism for erasure fields "that must remain retrievable," so the pairing is designed and available. It
is not yet wired. Telling you that is the point: a security control you claim but have not adopted is
worse than one you have honestly labeled latent.

The zero-adoption posture is also what paid for the versioned envelope. A layout of nonce, ciphertext and
tag with no key identifier leaves the obvious question unanswered: what happens when the key has to
change. That answer belongs in the storage format rather than in a paragraph explaining the gap, which is
why the envelope leads with a key-version byte and the converter reads its key from the data. There is no
legacy-decode path and there will not be one: a value in an un-versioned form does not read back under
this converter, because its first byte is a nonce byte rather than a version. That break is free
precisely because no column stores one. The window in which a storage format is free to change closes at
the first adopted column, which is exactly why the format is settled now rather than after adoption.

## Column-level crypto vs TDE: the trade you are actually making

TDE and field-level encryption are not competitors; they are different threat models, and the honest
framing is when each earns its cost.

TDE is cheap, global, and transparent to queries. It encrypts everything at rest with no application
changes and no queryability loss, and it protects against exactly one thing: someone walking off with the
storage. If your risk is a stolen disk or an unencrypted backup, TDE is the whole answer.

Field-level encryption is targeted, and you pay for the targeting. It moves the trust boundary inside the
database, so a database reader without the application key sees ciphertext, but that same non-determinism
that makes it strong also makes the column unqueryable. You cannot equality-filter, index-seek, sort, or
join on an encrypted column, because the same plaintext never produces the same bytes twice. A field that
must be both encrypted and looked up needs a separate deterministic scheme or a blind index, and this
converter provides neither. It is the right control for a genuinely sensitive column the application
reads by primary key, not by the encrypted value itself. That is why the converter's own shipped usage
example targets a stored-only field rather than a login lookup: the XML documentation spells out that a
`Where` against an encrypted column compares to a ciphertext that will never match and returns no rows
silently, so encrypting an address the authentication flow queries by value would have broken sign-in
quietly instead of loudly.

## Trade-offs, honestly

- **Encrypted columns are not queryable.** The random nonce makes ciphertext non-deterministic, so there
  is no equality filter, index seek, sort, or join on an encrypted column. Encrypt the columns you read by
  key, not the ones you search by value.
- **Key management is still entirely yours; the ring is a mechanism, not a service.** The converter holds
  whatever key material you hand it, frozen at construction. There is no key provider for it, no Key
  Vault integration for its keys (the Azure adapter's Key Vault step protects the Data Protection key
  ring, not this ring), no automatic refresh, and no envelope encryption over a key-encryption key. Losing a
  key still makes every row written under that version permanently unrecoverable; the ring makes that
  failure mode more granular, not less likely.
- **Rotation is enabled, not automated.** The versioned envelope makes a zero-downtime rotation possible,
  but the re-encryption pass is yours to write and to run. The framework supplies only the per-entry
  primitive, `MarkForReEncryption`, whose return value counts the properties it marked on that entry, not
  the rows left; nothing in the framework reports how many rows still carry an old version. A pass written
  as a plain load-and-save rewrites nothing and leaves every row on the old version. Retire a version early and every unconverted row throws on read: loud,
  but still an outage for that column. The version prefix is one `byte`, so a ring caps at 256 live
  versions, which is ample for annual or quarterly rotation and a real ceiling for anything faster.
- **Per-property wiring, not a global switch.** Encryption is one `HasConversion` call at a time in each
  entity configuration. A column that should be encrypted but is never wired stays silently plaintext, so
  the control is only as good as the audit of your PII inventory (which is why §30 wants that inventory in
  the first place).
- **Storage and CPU overhead.** Every value grows by 29 bytes (a 1-byte key version, a 12-byte nonce, and a
  16-byte tag) before Base64 inflation, and every read and write performs an AES-GCM operation.
- **Latent until adopted.** Proven by tests (`EncryptedStringConverterTests`, the SQLite rotation test and
  the audit-trail harness), not by production. The round-trip
  works; the decision to encrypt a specific column is still yours to make and to audit.

None of these are reasons to skip encrypting genuinely sensitive columns. They are the reasons to encrypt
deliberately: the columns you read by key, with a key lifecycle you have designed, tracked against a PII
inventory you actually keep.

## Apply this even without MMCA

The pattern ports to any EF Core codebase, and to most ORMs with a value-conversion or type-handler hook:

1. Use an **EF Core `ValueConverter<string, string>`** (or your ORM's equivalent) so encryption lives on
   the property mapping and the rest of the code keeps a plain `string`.
2. Choose an **authenticated cipher (AES-GCM)**, not a bare block mode, so integrity comes with
   confidentiality and tampering fails loudly instead of decrypting to garbage.
3. **Store the nonce with the ciphertext** in a self-describing envelope
   (`[key version][nonce][ciphertext][tag]`, Base64 into a string column) and draw a **fresh random nonce
   per write** so the same plaintext never repeats its ciphertext.
4. **Put a key version in the envelope on day one, and authenticate it.** Pass the version as associated
   data so the tag covers it: a self-describing envelope whose description can be rewritten is an
   invitation to rewrite it. One byte buys you both a rotation path and tamper detection on the version
   itself.
5. **Keep the keys out of the code.** Take them from a vault, managed identity, user-secrets, or an
   environment variable, and design the rotation drill (add the new version as current, deploy, re-encrypt
   in the background, retire the old version) before you encrypt the first column, because the format
   stops being free to change the moment a row uses it. In the re-encrypt step, force the encrypted
   property modified before saving: an ORM that diffs the decrypted value against its snapshot sees no
   change and skips the column.
6. **Encrypt by threat model.** Column-level crypto is a second boundary above TDE for the few columns a
   database reader should never see in the clear, and you trade away queryability to get it.

The takeaway: **TDE protects the file from whoever steals the disk; field-level encryption protects the
column from whoever can run a query. Pick the columns you read by key, encrypt them with an authenticated
cipher, a fresh nonce per write, and an authenticated key version in the envelope, keep the keys in a
vault, and know going in that you are trading queryability for a trust boundary the database itself
cannot cross.**

---

**What we covered:** why TDE leaves a plaintext gap for any principal who can query the database, how
`EncryptedStringConverter` closes it per column with AES-256-GCM authenticated encryption, its
self-describing `[key version][nonce][ciphertext][tag]` envelope and non-deterministic ciphertext, the
key ring that makes a zero-downtime rotation possible and the authenticated version byte that keeps it
honest, the 32-byte key guard and vault-only key handling, the honest "shipped, tested, not yet adopted"
posture from ADR-037, and the trade of queryability for a trust boundary the database cannot cross.

**Previously:** Article 45, "Feature Flags in the CQRS Pipeline: Gate Commands, Not Code."

**Next in the series:** Article 47, "Security Headers and CSP for Blazor: One Middleware, Every Host,"
where the data-protection story moves from the column to the response.

*Full reading order: the MMCA.Common series index (Article 57).*

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the persistence chapter of the
onboarding guide, or `dotnet add package MMCA.Common.Infrastructure` and try it.*
- Repo: `https://github.com/ivanball/MMCA.Common`

*Tags: .NET, C Sharp, Encryption, Data Security, EF Core*

*Notes: re-verified 2026-12-11 against MMCA.Common v1.344.0 (see the 2026-12-11 entry); first verified
against source read on 2026-08-15, after MMCA.Common PR #247 (versioned ciphertext envelope plus key ring)
merged to `main`.
2026-12-11 entry (MMCA.Common v1.344.0): no body claim changed; the ledger anchors below were re-derived.
(1) Zero adoption re-confirmed: a Grep of `*.cs` for `EncryptedStringConverter` in MMCA.ADC, MMCA.Store
and MMCA.Helpdesk finds no file, and inside MMCA.Common (`*.cs` and `*.txt`) the type appears in nine
files: its own file, the audit-trail interceptor, `AuditTrailEntry.cs` (`:65`, `:76`), the
`IAnonymizable.cs` doc comment (`:18`), `PublicAPI.Shipped.txt`, and four test files. Three are the suites
below; the fourth is the architecture fitness test
`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Cryptography/CryptographyUsageTests.cs:35`,
which lists the converter's full name as a string in its allowlist of key-holding types and constructs
nothing. The body's "All three are tests" (the three suites that wire the converter into a model) and "no
`*Configuration.cs` in any repo calls `.HasConversion(new EncryptedStringConverter(...))`" therefore hold.
(2) Re-anchors in source: `PublicAPI.Shipped.txt` lists the type at `:735`, the ring and single-key
constructors at `:736-737`, `GenerateKey` at `:1270` and `MarkForReEncryption` at `:1271`; the audit-trail
class remark sits at `:60-62` (paragraph `:59-63`), the XML summary at `:769-775`, `IsRedacted` at
`:776-779` with the converter clause at `:779`; the audit harness maps the encrypted property at
`AuditTrailTestHarness.cs:291` inside the `EncryptedThing` block at `:286`; the redaction test sits at
`AuditTrailSaveChangesInterceptorTests.cs:416`; the re-encryption suite's `[Fact]` is at `:25` with the
method at `:26`; ADR-005's "that must remain retrievable" is at `:33`. (3) ADR-037 gained two revisions:
2026-12-06 (Status `:14-15`, section `:457-476`), anchor-only, and 2026-12-08 (Status `:16-18`, section
`:478-498`), which changes no decision but extends Decision item 10's inventory of in-repo references that
construct nothing to include the cryptography-usage fitness test. Every ADR-037 anchor below is re-derived.
Decision item 10 (`:172`) and the 2026-12-08 revision (`:491`) cite `CryptographyUsageTests.cs:32` for the
converter entry, which source does not bear out (`:32` is `OriginSigner`, the converter is `:35`); this
ledger cites source, not the ADR's anchor. (4) The onboarding chapter grew to 10,393 lines; its anchors are
re-derived below. The converter anchors (`:7` through `:268`, `GenerateKey` `:129`), the
`EncryptedStringConverterTests` `[Fact]` anchors, the rubric anchors, `SECURITY.md:40`, the cloud-adapter
anchors and `IJwksProvider.cs:11` were confirmed by this run's audit and are unchanged.
Earlier entries, condensed (their anchors are point-in-time and superseded by the block below): 2026-11-25
(v1.319.0) set the footer's series index to Article 57, re-anchored the Key Vault step to the
`MMCA.Common.Azure.Startup` package (`ProtectKeysWithAzureKeyVault` at
`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureDataProtectionExtensions.cs:93`) and the GCP
adapter's `ProtectKeysWithGoogleCloudKms` at
`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleCloudDataProtectionExtensions.cs:114`, confirmed that a
Grep of `MMCA.Common/Source/Hosting/**/*.cs` finds no reference to `EncryptedStringConverter` (so the
body's "Key Vault step protects the Data Protection key ring" claim holds), and folded in ADR-037's
anchor-only 2026-11-23 revision; 2026-08-19
re-verified the ADR-037 status citation against its 2026-08-18 revision; 2026-09-19 (v1.205.0) corrected
the test-file folder, the `SECURITY.md` pointer and the rubric anchors; 2026-10-08 (v1.233.0) corrected the
`GenerateKey()` quote to `GetBytes(KeySize)` and the coverage paragraph (four of the five ring guards are
tested, and the only provoked tag failure is the rewritten version byte); 2026-10-22 (v1.250.0) folded in
ADR-037's 2026-10-21 revision (rotation step 3 names `MarkForReEncryption`, the audit-trail redaction
paragraph, the two further EF-model suites); 2026-10-29 scoped "no key provider" to this converter (the
JWKS provider exists, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/IJwksProvider.cs:11`),
settled that no cloud adapter supplies the converter's keys, and scoped the tag-check sentence to a value
that decodes as Base64 and names a registered version (`Convert.FromBase64String` throws first at
`EncryptedStringConverter.cs:248`, the length guard next at `:250-251`, an unregistered version byte before
the tag check at `:254-255`).
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Encryption/EncryptedStringConverter.cs`:
sealed `EncryptedStringConverter : ValueConverter<string, string>` (`:76`); namespace
`MMCA.Common.Infrastructure.Persistence.Encryption` (`:7`); envelope constants `VersionSize = 1` (`:79`),
`NonceSize = 12`, 96-bit NIST-recommended nonce (`:82`), `TagSize = 16`, 128-bit tag (`:85`), `KeySize = 32`
(`:88`), `DefaultKeyVersion = 1` (`:91`). Two public constructors: the single-key `byte[]` one (`:98`),
which delegates to a one-entry ring at version 1 (`:99`, `CreateSingleKeyRing` at `:157-168`, ring built at
`:167`) with `ArgumentNullException.ThrowIfNull` (`:159`) and the exactly-32-bytes `ArgumentException`
(`:160-165`); and the key-ring one, `EncryptedStringConverter(IReadOnlyDictionary<byte, byte[]> keyRing, byte currentKeyVersion)`
(`:113`), which routes through `ValidateAndFreeze` (`:114`, `:176`): null ring (`:180`), empty ring
(`:182-185`), null entry (`:189-194`), every key exactly 32 bytes (`:196-201`), current version present in
the ring (`:204-209`), then `ToFrozenDictionary()` as the defensive copy (`:211`). The private constructor
captures the frozen ring in the two compiled expressions handed to the base converter (`:118-123`, encrypt
at `:120`, decrypt at `:121`). `GenerateKey() => RandomNumberGenerator.GetBytes(KeySize)` (`:129`).
`public static int MarkForReEncryption(EntityEntry entry)` (`:143-155`; shipped API at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/PublicAPI.Shipped.txt:1271`): null guard (`:145`),
every property whose metadata converter is an `EncryptedStringConverter` (`:148`) set `IsModified = true`
(`:150`), the count of marked properties returned (`:154`), and the owned-type remark that an owned entry
has to be passed on its own (`:137-140`). `Encrypt` short-circuits null-or-empty (`:216-217`), resolves the
current key from the ring (`:220`), `Encoding.UTF8.GetBytes` (`:222`), fresh random nonce (`:223`), passes
the version byte as associated data (`:228`), `new AesGcm(key, TagSize)` +
`aes.Encrypt(nonce, plaintextBytes, ciphertext, tag, associatedData)` (`:230-231`), lays out
`[key version (1)][nonce (12)][ciphertext (N)][tag (16)]` (`:233-238`, version written at `:235`),
`Convert.ToBase64String` (`:240`). `Decrypt` short-circuits null-or-empty (`:245-246`),
`Convert.FromBase64String` (`:248`), length guard throws `CryptographicException` when shorter than version
plus nonce plus tag (`:250-251`), reads the version byte at position 0 (`:253`), throws
`CryptographicException` naming only the version when no key is registered for it (`:254-255`), slices
nonce/ciphertext/tag spans (`:257-260`), re-derives the associated data from the stored version byte
(`:261`), `new AesGcm(key, TagSize)` + `aes.Decrypt(..., associatedData)` (`:265-266`),
`Encoding.UTF8.GetString` (`:268`). XML doc: the `HasConversion` usage example on `SocialSecurityNumber`
(`:14-18`, property at `:16`, conversion at `:17`); the non-determinism constraint, no equality or range
predicate, no unique index, no server-side sort or group, "Only apply it to properties that are read back
as part of an entity and never queried by value" (`:20-33`, quote at `:30`); keys in Azure Key Vault,
user-secrets, or environment variables, never hardcoded, every key exactly 32 bytes (`:34-38`); the Base64
version+nonce+ciphertext+tag storage format and the version byte as associated data covered by the tag
(`:39-45`); the key ring and the four-step zero-downtime rotation, with step 3 as load, mark, save and the
plain load-and-save trap (`:46-65`, step 3 at `:56-60`), and an unregistered version failing as
`CryptographicException` rather than decrypting to garbage (`:63-64`); stateless and context-free by design,
no `DbContext`, per-tenant or per-request key selection deliberately out of scope (`:66-74`). The code block
in the article is illustrative and abridged: the first `HasConversion` line is the converter's own documented
usage example (`:16-17`), the second paraphrases the key-ring constructor signature at `:113`, the layout
comment paraphrases `Encrypt` (`:233`), and the closing two lines sketch the rotation step 3 the XML doc
describes (`:56-58`), not a verbatim source block.
`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Encryption/EncryptedStringConverterTests.cs`: 21
`[Fact]` cases (`:6` class). Pre-existing eleven: round trip (`:10`), distinct plaintexts differ (`:24`),
same plaintext differs on re-encrypt (`:38`), `GenerateKey` returns 32 bytes (`:52`) and differs each call
(`:61`), invalid key length (`:71`), empty-string passthrough on encrypt (`:82`) and decrypt (`:95`),
too-short ciphertext (`:108`), null key (`:123`), Unicode round trip (`:129`). Ten added by PR #247: the
single-key constructor stamps version 1 (`:145`), key-ring round trip (`:157`), rotation round trip where
pre-rotation ciphertext stays readable and new writes carry version 2 (`:175`), unregistered version throws
(`:205`), tampered version byte throws even with the same key registered under both versions (`:226`), and
the ring guards: null ring (`:244`), empty ring (`:250`), current version missing (`:259`), wrong key length
in an entry (`:268`), plus the defensive copy against caller mutation (`:281`); no test covers the
null-entry guard.
`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Encryption/EncryptedStringConverterReEncryptionTests.cs`:
one `[Fact]` (`:25`, test method `:26`) over an SQLite table, asserting `MarkForReEncryption` marks one
property (`:43`), with a version-1 converter (`:90`) and a two-key ring writing version 2 (`:96`). The
audit-trail test harness maps an encrypted property
(`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/AuditTrail/AuditTrailTestHarness.cs:291`,
inside the `EncryptedThing` block at `:286`) that `SaveChanges_EncryptedProperty_RecordsTheRedactionToken`
exercises
(`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/AuditTrail/AuditTrailSaveChangesInterceptorTests.cs:416`).
The redaction itself: `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs`,
class remarks "Encrypted columns are redacted too" (`:60-62`, paragraph `:59-63`), the decrypted-value
rationale in the XML summary (`:769-775`), and `IsRedacted` (`:776-779`) with the
`GetValueConverter() is EncryptedStringConverter` clause (`:779`). The cryptography-usage fitness test
names the converter only as an allowlist string (`CryptographyUsageTests.cs:35`).
`Website/docs-src/adr/037-field-level-encryption-at-rest.md` (re-anchored 2026-12-11): status "Accepted
(2026-07-06; revised 2026-07-24, 2026-07-25, 2026-08-15, 2026-08-18)" (`:4`, the 2026-08-18 note at
`:4-5`), with the 2026-10-07 anchor line (`:6`), the 2026-10-21 line recording `MarkForReEncryption`, the
audit-trail redaction and the extra test suites in v1.247.0 with production adoption still zero (`:7-9`),
the anchor-only 2026-10-26 (`:10`), 2026-10-28 (`:11`), 2026-11-23 (`:12-13`) and 2026-12-06 (`:14-15`)
lines, and the 2026-12-08 line extending Decision item 10's inventory of references that construct nothing
(`:16-18`); TDE-vs-column framing (Context `:20-26`, TDE at `:21-26`); distinction from ADR-032 password
hashing and ADR-005 erasure (`:28-32`); sealed converter applied per property via `HasConversion`
(Decision 1, `:48-55`); AES-256-GCM and the fixed envelope sizes (`:57-66`); the versioned
self-describing envelope (`:68-81`); the key ring with one version current, its validation and its
defensive freeze (`:83-96`); the version byte as authenticated associated data (`:98-104`);
non-deterministic ciphertext, not queryable (`:106-110`, `:224-227`); empty and null passthrough
(`:112-114`); key management as the consumer's, no DI, options type, or key provider for this converter
(the JWKS provider and the Data Protection key ring do not supply its keys), plus the audit-trail
interceptor as the one other Infrastructure type that recognizes the converter (item 8, `:116-128`, audit
trail at `:123-128`); stateless and context-free, per-tenant selection out of scope (item 9, `:130-138`);
unit-tested, two further suites, but zero adopted columns, with the in-repo references that construct
nothing (`:37-42`, item 10 at `:140-175`, `:216-223`); rotation as four steps with step 3 as load,
`MarkForReEncryption`, save (Rationale, `:189-199`); the format break being free only while adoption is
zero (`:200-203`); rotation enabled but not automated, the per-entry primitive and no row-count reporting
(`:235-244`), and the 256-version cap of a one-byte prefix (`:245-249`); 29-byte overhead = 1-byte version
plus 12-byte nonce plus 16-byte tag (`:253-255`); malformed-input coverage stopping short of a ciphertext
bit-flip (`:256-261`); the 2026-08-15 revision itself, including "There is no legacy decode path"
(`:294-338`, no-legacy-path paragraph `:309-315`, test count 11 to 21 at `:329-332`, PR #247 and v1.153.0
with adoption unchanged at zero at `:334-338`). The anchor-only revisions dated 2026-10-01 (`:340-346`),
2026-10-06 (`:348-361`, which also corrects the `GetBytes(KeySize)` quote), 2026-10-07 (`:363-369`),
2026-10-26 (`:410-421`), 2026-10-28 (`:423-437`), 2026-11-23 (`:439-455`) and 2026-12-06 (`:457-476`)
change no decision; the 2026-10-21 revision (`:371-408`) records the rotation-step change, the audit-trail
redaction and the extra suites; the 2026-12-08 revision (`:478-498`) adds the cryptography-usage fitness
test to Decision item 10's list of references that construct nothing. Each keeps production adoption at
zero.
Rubric `Website/docs-src/governance/ArchitectureEvaluationCriteria.md`: section 11, Security, heading at
`:353`, with "Secrets in a vault/managed identity, never in source or plain config" at `:360` and
"Transport security (TLS), data-at-rest protection, PII handling, and least-privilege access" at `:362`,
default weight 3 at `:376`; section 30, Compliance, Privacy & Data Governance, heading at `:799`, whose
intent line draws the same split this article does ("section 11 defends against attackers; this answers to
regulators", `:801`) and whose first criterion is the "PII/sensitive-data inventory: what's collected,
where it's stored, who can access it" at `:804`. `MMCA.Common/SECURITY.md:40` lists "Field encryption:
AES-256-GCM via `EncryptedStringConverter` for sensitive columns" as the reader-facing pointer this ADR
backs. ADR-005 names the converter for erasure fields "that must remain retrievable" at
`Website/docs-src/adr/005-soft-delete-vs-erasure.md:33`.
Corroborating chapter, re-derived 2026-12-11 against
`Website/docs-src/onboarding/group-07-persistence-ef-core.md` (10,393 lines), which describes the same
versioned envelope as this article. Its "Encryption, seeding, design time, and the shared helpers" section
(`:1320`) carries a prose pointer to the converter (`:1322-1323`), naming the versioned Base64 envelope of
one-byte key version, random 12-byte nonce, ciphertext and 16-byte tag (`:1324-1328`); the full walkthrough
lives in the `### EncryptedStringConverter` catalog entry, which starts at `:7518`. The entry gives the
self-describing envelope, the 29 bytes of overhead before Base64 inflation, the key ring with one version
current, the four-step rotation naming `MarkForReEncryption`, and the version byte as authenticated
associated data (`:7545-7559`); the fixed sizes and `DefaultKeyVersion` (`:7561-7564`); both public
constructors over the one private one (`:7565-7572`) and `ValidateAndFreeze` with its guards and its
defensive freeze (`:7573-7578`); the `MarkForReEncryption` walkthrough (`:7581-7587`, which names the
re-encryption suite at `:7587`); the 21 unit tests together with the zero-adoption statement that no
entity configuration calls `HasConversion(new EncryptedStringConverter(...))` in any of the repos and no
DI registration supplies a key or a ring (`:7613-7628`); and the "no legacy decode path" caveat naming
v1.153.0 (`:7632-7635`), followed by the ciphertext bit-flip coverage gap (`:7638-7641`). It corroborates
the versioned-envelope behavior and the unchanged parts (AES-256-GCM, the 12-byte nonce and 16-byte tag,
the non-determinism constraint, the unadopted posture), with three chapter defects this article does not
inherit: it quotes `GenerateKey()` as `GetBytes(32)` (`:7579`) where source reads `GetBytes(KeySize)`
(`EncryptedStringConverter.cs:129`); its "where it's used" search (`:7613-7628`) omits the audit-trail
check (`AuditTrailSaveChangesInterceptor.cs:779`), the audit harness (`AuditTrailTestHarness.cs:291`), the
re-encryption suite's converters (`EncryptedStringConverterReEncryptionTests.cs:90`, `:96`) and the
cryptography-usage allowlist entry (`CryptographyUsageTests.cs:35`); and its section pointer cites stale
converter anchors (`:204-210` for the envelope and `:94-97` for the single-key constructor, at
`:1328-1329`, where source has `:233-238` and `:98`).
Not determinable from source: any live production adoption (there is none as of ADR-037's 2026-12-08
revision, and no `*.cs` file in MMCA.ADC, MMCA.Store or MMCA.Helpdesk names `EncryptedStringConverter`),
any envelope encryption over a key-encryption key, any key-provider or Key Vault integration for this
converter, and any framework-side re-encryption loop or version-inventory tooling (out of scope per ADR-037
`:235-240`; the framework ships only the per-entry `MarkForReEncryption` primitive).*

- Full series index: https://ivanball.github.io/writing.html
