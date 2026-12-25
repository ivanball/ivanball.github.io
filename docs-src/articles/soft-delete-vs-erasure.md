# Soft-delete vs the right to erasure: the GDPR conflict and the erasure pathway

> Series: MMCA.Common · Article #36 · Pillar P3/P4 · Groups G07, G23 · Rubric §30 · ADR-005 + ADR-047 + ADR-076 + ADR-095 + ADR-119 ·
> Status: grounded in `Website/docs-src/adr/005-soft-delete-vs-erasure.md`,
> `Website/docs-src/adr/047-soft-deleted-user-session-revocation.md`,
> `Website/docs-src/adr/095-soft-delete-unique-indexes.md`,
> `Website/docs-src/adr/119-restrict-delete-by-default.md`, `Website/docs-src/governance/common-ArchitectureScorecard.md`
> (§30, Maturity 3 / Implementation 8), `Website/docs-src/onboarding/00-primer.md`, and
> `Website/docs-src/onboarding/group-24-identity-module.md`.
> No em dashes.

**Subtitle:** Soft-delete is the right default for lifecycle and audit. It is also, by itself, illegal
for personal data under GDPR. This is the story of scoring that conflict 1 out of 4 in public, then
fixing it.

---

Here is a deletion model almost every serious .NET app converges on, and it is correct:

```csharp
public void Delete() => IsDeleted = true;   // never actually remove the row
```

Nothing is hard-deleted. A global query filter excludes `IsDeleted = true` rows from normal queries, so
deleted records vanish from the app, but the data stays in the table. This is exactly what you want for
audit (you can prove what existed and when), referential integrity (a deleted parent does not orphan
its children), and undelete (a fat-fingered delete is recoverable). MMCA.Common does the same, with one
refinement: `AuditableBaseEntity.Delete()` flips `IsDeleted` and returns a `Result` (guarded, so a
double delete fails cleanly with an `AlreadyDeleted` error instead of silently succeeding), EF Core
global query filters exclude the row, and a fitness test fails any hard delete outside a reviewed list.

Now read that same model through a privacy lawyer's eyes. A user invokes their **right to erasure**
(GDPR Article 17, the right to be forgotten; CCPA deletion). They want their personal data *gone*. You
run your delete. The row, including their name, their email, every personal field, stays in the
database indefinitely, merely hidden from the application. You have not erased anything. You have hidden
it.

**Soft-delete and right-to-erasure are in direct conflict.** The mechanism that makes lifecycle correct
is the same mechanism that makes privacy non-compliant. And if your published privacy policy promises
"we delete your data within 30 days," soft-delete cannot honor it.

## Why it matters, and why I am telling on myself

When I first graded MMCA.Common against an architecture rubric and committed the scorecard to the
repo, **the original single-axis snapshot scored Compliance, Privacy & Data Governance at the bottom:
a 1 out of 4, the lowest category on that early scorecard.** The evidence was blunt: soft-delete
everywhere with no erasure or anonymization mechanism, processed outbox payloads retained forever, no PII
classification or data-subject-request scaffolding. The exact GDPR/CCPA conflict the rubric names,
sitting unaddressed in the framework's defaults.

I could have quietly designed around it before publishing. I did the opposite: I scored it low, wrote
the gap down with its evidence, and shipped the scorecard with the red flag intact. The reason is the
whole thesis of scoring yourself in public. **The gaps are the roadmap.** A category that scores 1 with
honest evidence is worth more than a category that scores 3 because nobody looked hard. This article is
the "then I fixed it" half of that story, and the fix is ADR-005. On today's two-axis rubric, with
ADR-005 shipped, the same category now scores Maturity 3 / Implementation 8.

## The MMCA answer: separate the two concerns, give each a mechanism

The wrong fix is to overload `Delete()` so it hard-deletes personal data. That would break audit,
undelete, and referential integrity all at once, trading one defect for three. ADR-005 instead
separates the two concerns, because they answer different questions:

- **Soft-delete answers "is this record active?"** It stays the default for lifecycle and state
  management: hide, retain, undelete. It is explicitly *not* a privacy mechanism.
- **Erasure answers "has this person's data been removed?"** It is an explicit, additive capability,
  built on a new extension point rather than bolted onto delete.

That erasure pathway is the `IAnonymizable` interface (in `MMCA.Common.Domain.Interfaces`). An aggregate
that holds personal data implements it. An application-layer erasure handler loads the aggregate, calls
`Anonymize()`, and saves. `Anonymize()` overwrites the personal fields **in place**, so the row, its
foreign keys, and its audit trail all survive. The record still exists for integrity and accountability;
the person is no longer in it. The operation is idempotent and returns a `Result`, matching the
framework's domain conventions, so a retried erasure request is a safe no-op success.

```csharp
// The hook: aggregates that store personal data implement this.
public interface IAnonymizable
{
    Result Anonymize();   // idempotent: a second call is a no-op success
}

// ADC's User aggregate (an IAnonymizable AuditableAggregateRootEntity) implements it.
// Anonymize() overwrites every [Pii] field in place, including a crafted
// deleted-{Id}@anonymized.invalid email that KEEPS the unique-email invariant
// holding across many erased accounts. Audit fields and foreign keys survive.
```

This is the entity-level half of the split. In a consumer app (ADC's `User`), `Delete()` flips
`IsDeleted` for lifecycle *and* `Anonymize()` scrubs the data for a right-to-be-forgotten request, and
they are deliberately separate operations. The delete handler calls both in one transaction to honor
the "erase within 30 days" promise. `Delete()` is the inherited soft-delete and raises nothing; ADC's
delete handler calls `user.AnnounceErasure(...)`, and the aggregate raises the cross-service
`UserDeleted` integration event inside the erasure transaction, so its outbox row commits with the erasure and the services holding copies of the
account's data learn about it. The same save revokes the account's live refresh sessions and anonymizes every
session row, revoked or not, because the IP address and user agent captured at sign-in are personal
data too. It also blanks the email snapshot the support access log keeps on every view-as grant naming
the account, and enrolls a durable internal command that deletes the account's native-push
installations, so the erasure and the instruction to finish it commit together. The revocation records why a session ended rather than being the lock itself: the refresh
flow re-fetches the account through the same soft-delete query filter, so the moment the erasure
commits there is no account left to mint a fresh access token for. (The access token the user is
already holding is cut off separately, at runtime, which is its own section below.) For the fields a service chooses to keep retrievable after
anonymization rather than overwrite, ADR-005 offers an AES-256-GCM `EncryptedStringConverter`, so
"keep this usable" and "protect it at rest" need not be in tension. ADC's `User` takes the simpler
route: `Anonymize()` overwrites every stored `[Pii]` field (`Email`, `FirstName`, `LastName`, the
`LinkedSpeakerId` that points the account at a public speaker profile, the external-login
`LoginProvider` and `ProviderKey`, and `AvatarUrl`; the computed `FullName` follows the two names) in place and keeps none, so it does not wire the converter
at all. The converter is a framework capability for the
service that needs it, not a default.

There is one more piece that turns this from a convention into a guarantee: an **architecture fitness
test** asserts that any entity declaring a `[Pii]` property also implements `IAnonymizable`. You cannot
tag a field as personal data and then forget to give it an erasure path, because the build fails if you
do. The classification (`[Pii]`) and the obligation (an anonymize path) are wired together and enforced
by an executable rule, not left to a code review to remember. That is the §34 "executable governance"
idea applied to privacy: the rule that protects data subjects is a test, not a paragraph in a wiki.

The `[Pii]` marker carries a second duty: log redaction. `[Pii]` is a .NET
`DataClassificationAttribute`, and `AddServiceDefaults` enables classified log redaction on every host that
calls it, with an erasing fallback redactor that writes nothing at all in place of a classified value, before
any provider (console, Serilog, OpenTelemetry) sees it. A `PiiErasureContractFitnessTests` build gate
forces a `[Pii]`-bearing sample through the framework's own machinery: `PiiRedactor.HasPii` must
recognise it as personal data, and `Anonymize()` must erase it, idempotently. The audit trail is the
other place the marker is enforced: the opt-in field-level audit trail, whose save-changes interceptor
asks `PiiRedactor` whether a type carries personal data and, for the properties that do, writes the
`[REDACTED]` token in place of both the old and the new value of the recorded change (its own
interceptor tests prove that masking). One honest caveat for logging: the redaction covers
source-generated logging only, a `[LoggerMessage]` method that takes the object with
`[LogProperties]`, and the project declaring that method has to reference the extended logging
generator directly. A `[Pii]` value passed to an ad-hoc `logger.Log*` call, destructured by a logging
library, interpolated into a message or serialized by hand carries no classification and is written as
it is. The protection covers the logging a consumer routes through the generator, not every log line by
default.

## The delete that really removes rows: restrict by default

Soft-delete keeps the row. Anonymization keeps the row and destroys the person inside it. Physical
erasure, a real `DELETE` that takes rows out of the table, is a third thing, and the database will do
it on your behalf unless you say otherwise. EF Core picks a delete behavior for any relationship
nobody configured: a required one cascades, so removing a parent removes its children in the
database, below the aggregate's invariants, below the soft-delete filter, and below the domain events
the rest of the system reacts to. That is a destructive default nobody wrote down, and it sits
underneath every privacy story above.

ADR-119 inverts it. `RestrictDeleteByDefaultConvention`
(`Source/Core/MMCA.Common.Infrastructure/Persistence/Conventions/RestrictDeleteByDefaultConvention.cs`)
is an `IModelFinalizingConvention` that makes `DeleteBehavior.Restrict` the default for every
relationship nobody configured, registered per engine by the shared `ApplicationDbContext` at model
finalization (`Persistence/DbContexts/ApplicationDbContext.Model.cs`). A delete that would orphan rows
fails loudly instead of quietly taking the children with it, and a genuine cascade becomes a decision
somebody recorded with `.OnDelete(DeleteBehavior.Cascade)` in an entity configuration. Two things are
deliberately left alone: an ownership foreign key keeps the cascade EF requires, and any behavior a
configuration already chose is kept exactly as chosen.

```csharp
// Registered per engine, applied when the model is finalized.
configurationBuilder.Conventions.Add(_ => new RestrictDeleteByDefaultConvention(DataSourceKey.Engine));

// Every foreign key leaves the finalized model stamped with where its behavior came from:
//   "Explicit"  = an entity configuration chose it
//   "Convention" = this convention restricted it
//   "Ownership"  = an owned type's cascade, which EF owns
```

That stamp is the point as much as the restrict is. Each foreign key carries a
`MMCA:DeleteBehaviorSource` annotation holding `Explicit`, `Convention` or
`Ownership`, and `DeleteBehaviorConventionTestsBase`
(`Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/DeleteBehaviorConventionTestsBase.cs`)
reads exactly that annotation to assert every cascading relationship was opted into on purpose. The
convention is a no-op on Cosmos, which has no foreign key constraints to restrict.

For a privacy story the payoff is direct: with restrict as the default, physically removing personal
data is always an explicit decision with a name attached, never something that happens as a side
effect of a required foreign key. Erasure stays a deliberate operation (`Anonymize()`), lifecycle
stays a deliberate operation (`Delete()`), and row removal is the third deliberate operation rather
than the one the ORM chose for you.

## The row that still holds its slot: filtered unique indexes

Soft-delete has one more leak, and it is the database disagreeing with the application. The global
query filter says a deleted row does not exist; a unique index still counts it. Delete a speaker and
the email's unique index keeps refusing a new speaker with that email, with an error the user cannot
act on, because the conflicting row is invisible to them.

ADR-095 makes the fix a convention rather than a per-index habit. `SoftDeleteUniqueIndexConvention`
(`Source/Core/MMCA.Common.Infrastructure/Persistence/Conventions/SoftDeleteUniqueIndexConvention.cs`)
is a model-finalizing convention registered once by the shared `ApplicationDbContext`
(`Persistence/DbContexts/ApplicationDbContext.Model.cs`), so it reaches every module, every database and
every consumer with nothing to opt into. At finalization it walks every non-owned `IAuditableEntity`
type and filters every unique index on it on that engine's soft-delete
predicate (`= false` on PostgreSQL, `= 0` on the other relational engines), built by the same
`SoftDeleteFilterSql.Build` that the opt-in `HasSoftDeleteFilter` uses, so the automatic
and the manual path cannot disagree about quoting or column name. An index that already declares its
own filter keeps it and gains the soft-delete clause with `AND`; a filter that already
constrains the soft-delete column is left exactly as it is, so a second model build never
appends the clause twice. SQL Server, PostgreSQL and SQLite are covered, and Cosmos is a no-op.

Privacy and uniqueness meet here. An erased `User` already frees its real address, because
`Anonymize()` rewrites the email to a per-row `deleted-{Id}@anonymized.invalid` placeholder; for every
other soft-deleted record that keeps its values, it is the filter that frees the slot. ADR-095 states
the cost plainly: any number of deleted rows may share a "unique" value, so an undelete path has to
handle a collision with the live row that took the slot, and the filter is invisible where the index
is declared (it first appears in a generated migration).

## The second hiding place: the outbox

There is a second source of retained personal data, and it is the kind of thing you only find when you
go looking honestly. Where it is on (by default, whenever a message broker is configured), the
**transactional outbox** (ADR-003) writes an event row in the same transaction
as the state change, and those serialized event payloads can contain personal data. Marking a row
processed does not remove it, and ADR-003 records the consequence: the outbox table grows until
processed entries are cleaned up. So without a purge, even after you anonymized a user's aggregate,
their personal data could still be sitting in old, processed outbox payloads forever.

ADR-005 closes that too: `OutboxCleanupService` purges processed outbox rows older than
`Outbox:RetentionDays` (default 7, set 0 to disable) across every relational data source. A row whose
retries are exhausted, or whose event type cannot be resolved, is never marked processed, so the same
service sweeps those dead-lettered rows on their own window, `Outbox:DeadLetterRetentionDays`, which
falls back to `RetentionDays` when left at 0 and runs from the moment the row was dead-lettered (a
replay clears that stamp, so a replayed row gets a full window again); a payload that never delivered
is not retained forever either. Bounded retention without
changing delivery semantics. It is worth flagging as a deliberate **behavior change**:
consumers upgrading the framework start purging processed outbox rows older than seven days unless they
opt out, which is the kind of thing that belongs in a CHANGELOG and an ADR rather than a surprise in
production.

## The live session: cutting off a token mid-flight

Anonymizing the aggregate and committing the soft-delete shuts two doors: no future logins, and no
silent re-mint of a fresh access token, because the refresh flow re-fetches the account through the
same soft-delete query filter, and the erasure's own save revokes every live refresh session besides
(`Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`).
There is a third door, though, and stateless auth
holds it open by design. Authentication is stateless JWT (ADR-004): every service validates an access
token by signature and expiry, with no per-request lookup against the account store. That is exactly
what makes it scale, and it is also why soft-deleting a user does not, on its own, stop a token that was
already issued. A bearer credential keeps passing validation until it expires on its own clock, which
can be minutes after the account was deactivated.

ADR-047 closes that door. `SoftDeletedUserMiddleware`
(`Source/Presentation/MMCA.Common.API/Middleware/SoftDeletedUserMiddleware.cs`, business rule
BR-133 named in its class doc) runs in the shared pipeline **after authentication and before authorization**.
That ordering is a declarative step list (ADR-079):
`Startup/Pipeline/MiddlewarePipelineBuilder.cs` registers `UseAuthentication()`, the
`SoftDeletedUserFilter` step that adds the middleware, and `UseAuthorization()`
(with the read-only view-as guard of ADR-137 between them).
So `HttpContext.User` is already populated and the check
gates every downstream endpoint. For an authenticated caller whose account has been soft-deleted, it
returns HTTP 401 mid-flight, before the endpoint runs.

The check reads a shared deleted-user marker first. The erasure handler writes that marker itself,
right after the erasure is saved, through an injected `ISoftDeletedUserMarkerWriter`,
and the marker lasts at least 20 minutes
(`SoftDeletedUserCache.MarkerDuration`, `Source/Core/MMCA.Common.Application/Auth/SoftDeletedUserCache.cs`):
the default 15-minute access-token lifetime plus the 5-minute default JWT clock skew, because it has to
outlive every token issued before the delete, and a token is accepted until its expiry plus that skew.
A host that raises the token lifetime writes a correspondingly longer marker
(`SoftDeletedUserCache.MarkerDurationFor`, called by
`Source/Core/MMCA.Common.Application/Auth/SoftDeletedUsers/SoftDeletedUserMarkerWriter.cs`).
Every host honors it, so on any host that shares that cache
the deleted user's token is refused on its next request, not at its own expiry. On a cache miss, a
host that runs Identity falls back to `ISoftDeletedUserValidator`
(`Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/ISoftDeletedUserValidator.cs`,
one `IsUserSoftDeletedAsync` method), which the framework implements once as
`SoftDeletedUserValidator<TUser>` (`Source/Core/MMCA.Common.Application/Users/SoftDeletedUserValidator.cs`),
a single filter-bypassing existence query that an Identity module closes over its own `User` at
registration. Only a "deleted" answer is ever cached, written back as a marker with the same lifetime rule.
A "not deleted" answer is never cached: every replica keeps its own local copy of a cached value, so a cached live answer would
outlive a delete made on another replica. The price is paid on the Identity host: one shared-store
read plus one validator query per authenticated request.

Two residual windows remain, both bounded by the life of the token already issued. The first is a failed
marker write: the write is best effort, so a failure is logged and the erasure still succeeds. The
second is a cache outage at read time: the middleware logs it and carries on rather than refusing every
signed-in user. In both cases an Identity host queries the validator and rejects the deleted account
there, and passes the request only if that query fails too. A host with no validator has nothing to fall
back to, so the existing access token stays usable there until it expires (or, in an outage, until the
cache answers again).

Two honest edges. Anonymous requests pass straight through with no lookup, so unauthenticated traffic pays nothing. And the validator is
resolved lazily rather than injected as a parameter, so a host that
does not register one (a non-Identity extracted service, or Helpdesk's single host, whose Identity
module registers no validator) still
honors the marker and passes a cache miss, or an unreachable cache, through: Identity is the source of truth,
and the marker carries what it decided. Lazy
resolution is what keeps one pipeline correct in both Identity-hosting and non-Identity hosts without a
per-host variant.

## The other right: portability, and why it degrades instead of failing

Erasure has a sibling that lands in the same regulation and is usually built badly. The right to data
portability means a user can ask for everything you hold about them, and once your modules own
separate databases, that request is a fan-out across services rather than one query.

The shape MMCA.ADC uses starts where you would expect, with the fan-out itself living in the
framework. `ExportUserDataHandlerBase` assembles a shared `UserDataExportDTO` envelope; the
app fills in the two genuinely app-specific parts. ADC projects its own account fields into a
`UserDataExportSubjectDTO`, deliberately excluding credentials (password hash and salt, and the opaque
external-provider key; refresh tokens are not on the account aggregate at all), since a data export
that ships a password hash has turned a privacy feature into a breach. The cross-service personal data
arrives beside it as sections: ADC registers one `IUserDataExportSection` per peer, in the order they
appear in the export (Engagement, Notification, then Conference, which carries the session and event
feedback answers the user wrote and the speaker profile linked to the account), and over a
process boundary those contracts are the same gRPC adapters everything else uses.

The interesting decision is what happens when a peer is down:

```csharp
catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
{
    // Best-effort: the contributor failed after whatever resilience pipeline it uses. Only the
    // CALLER's cancellation propagates; a section's own timeout (an HttpClient.Timeout or a
    // linked token surfacing as an OperationCanceledException while this token is still live)
    // is a contributor failure like any other and degrades just that section.
    // Degrade the section instead of failing the whole export. The reason handed back is
    // deliberately generic; the exception detail goes to the log, never to the subject.
    ExportSectionUnavailable(logger, ex, sectionName, userId);

    return new UserDataExportSectionDTO
    {
        SectionName = sectionName,
        Available = false,
        UnavailableReason = UserDataExportSectionDefaults.UnavailableReason,
    };
}
```

A section degrades to `Available = false` and the export completes. One peer outage never fails the
whole export. That catch lives once, in the base, wrapping every registered section, so a section a
consumer adds tomorrow inherits the behavior instead of re-implementing it (and the section
contributors deliberately catch nothing themselves).

That is worth sitting with, because the instinct runs the other way. A partial export feels wrong,
and the tidy engineering answer is to fail the request so the user retries and gets everything. In
practice that is the worse outcome: a user exercising a legal right against a four-service system
would be blocked by any one service having a bad afternoon, and you have converted a routine
availability blip into a compliance failure. Marking the section explicitly unavailable is more
honest than both alternatives, because it neither pretends the data is absent nor blocks the parts
that are ready.

Two details keep it honest rather than sloppy. Cancellation is split deliberately: only the caller's
own cancellation propagates, so an abandoned request stops instead of being silently recorded as a
missing section, while a section's own timeout (an `OperationCanceledException` raised while the
caller's token is still live) is a contributor failure like any other and degrades just that section.
And the degradation is logged at warning with the section name and user id, so "this export
was incomplete" is an operational event someone can find later, not a silent gap in a file the user
already downloaded.

The transferable rule: in a distributed system, "all or nothing" is a choice with a cost, and for a
read-only aggregation the cost is usually higher than partial success. Make the partiality explicit
in the payload and loud in the logs, and it stops being a lie.

## Trade-offs, honestly

The framework provides the **mechanisms** (`IAnonymizable`, `OutboxCleanupService`); the consumer owns the
**policy**. That division is the most important caveat, and ADR-005 states it plainly.

- **Erasure is opt-in per entity.** An aggregate that holds personal data but does not implement
  `IAnonymizable` will not be erased. Consumers must audit their own personal-data inventory and
  implement the interface where it applies. The framework cannot find your PII for you.
- **The framework cannot make you compliant on its own.** It ships the mechanism, not the obligation.
  The consumer is the data controller: it still has to wire the erasure handler, the data-subject
  request flow, and the access/export endpoint, because the personal-data model lives in the consumer
  (ADC's `User`, with `[Pii]`-tagged fields, and its own `UserDataExportSubjectDTO` inside the shared
  export envelope, deliberately omitting secrets). This ADR provides the mechanisms, not the policy.
- **Anonymization is irreversible by design, and it is not undelete.** Soft-delete is recoverable;
  erasure is not. Conflating them would be a bug. They are separate operations precisely because they
  must behave differently.
- **The default 7-day outbox retention is a behavior change** on upgrade, as noted above.

None of these are reasons to skip the mechanism. They are the boundary between what a framework can give you
(a correct, audit-preserving mechanism) and what only you can decide (which data is personal, and what
your privacy policy promised).

## Apply this even without MMCA

The pattern is independent of the framework:

1. **Keep soft-delete for lifecycle.** It is the right tool for "is this active?", and audit / undelete
   / referential integrity all depend on it. Do not throw it out.
2. **Do not overload delete to satisfy erasure.** Hard-deleting personal data inside your soft-delete
   path breaks audit and integrity. Add a *separate* erasure operation.
3. **Anonymize in place.** Overwrite personal fields with placeholders, keeping the row and its foreign
   keys. Craft replacement values that preserve invariants (a unique-email constraint needs a unique
   anonymized email per record). Make it idempotent so retried requests are safe.
4. **Hunt the second hiding place.** Personal data leaks into event logs, outbox tables, message
   payloads, and caches. Give every store that can hold PII a bounded retention policy.
5. **Write down where the framework stops and your obligation starts.** A library gives you the
   mechanism; classifying your PII and honoring your privacy policy is your job as the data controller.

The takeaway: **soft-delete and erasure answer different questions, so give them different mechanisms.**
And if you are going to grade your own architecture, grade it honestly. The category I scored a 1 became
the most useful entry on the scorecard, because it turned straight into ADR-005 and a real erasure pathway.

---

**What we covered:** why soft-delete (the right default for lifecycle and audit) directly conflicts
with the GDPR/CCPA right to erasure, why the original single-axis snapshot scored it at the bottom (1
out of 4, now Maturity 3 / Implementation 8 on the two-axis rubric), and how ADR-005 resolves it by
separating the concerns: an `IAnonymizable` anonymize-in-place hook
that preserves the audit trail, plus an `OutboxCleanupService` that bounds retention of PII-bearing
outbox payloads, with the consumer owning the policy. And how ADR-047's `SoftDeletedUserMiddleware`
closes the third door, cutting off an already-issued access token mid-flight through a shared
deleted-user marker the erasure writes as it saves, instead of letting the token live to its own expiry.

**Next in the series:** the reusable Blazor UI framework that brings the same backend discipline to
the front end, a server-paged list page in a few lines.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the 2-minute ADR-005 behind this
decision, or read the §30 scorecard entry, the most honest one on the board.*
- ⭐ Repo: `https://github.com/ivanball/MMCA.Common`
- 📄 ADR-005 (soft-delete vs right-to-erasure): `Website/docs-src/adr/005-soft-delete-vs-erasure.md` in the docs site.

*Tags: .NET, C Sharp, Software Architecture, GDPR, Data Privacy*

*Notes (2026-12-24: the hard-delete rule is the fitness test
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/SoftDeleteEnforcementTestsBase.cs:25-67`);
the aggregate raises `UserDeleted` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.Announcements.cs:32-33`,
called at `.../Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs:73`); a cache outage at read time is the
second residual window (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/SoftDeletedUserMiddleware.cs:99-107`,
`:119-126`, `:138-145`); Helpdesk loads an Identity module and registers no validator
(`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:46-53`); the outbox is on by default only with a broker
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:187`). Earlier: verified 2026-07-28, corrected 2026-08-07, re-verified 2026-09-19, refreshed 2026-10-02,
2026-10-08, 2026-10-22, 2026-10-29 and 2026-11-25; refreshed 2026-12-11 against MMCA.Common v1.344.0
(`MMCA.Common/FACTS.md:14`), audit run wf_8bed0277-173). Anchors with no marker were reopened in source
by the editor on 2026-12-11; anchors marked (earlier) were last read by a run before 2026-12-11.
2026-12-11 REFRESH (Common v1.344.0):
FIX (log redaction): `PiiRedactor` holds only `RedactedToken = "[REDACTED]"`
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Privacy/PiiRedactor.cs:22`) and `HasPii(Type)` (`:32`); it
masks nothing at a log site. Log redaction comes from `PiiAttribute` being a `DataClassificationAttribute`
(`Source/Core/MMCA.Common.Domain/Attributes/PiiAttribute.cs:37`, log duty `:19-22`), wired by
`AddServiceDefaults` (`Source/Hosting/MMCA.Common.Aspire/Extensions.cs:52`) through
`AddClassifiedLogRedaction` (`Source/Hosting/MMCA.Common.Aspire/Logging/LogRedactionExtensions.cs:39-43`:
`EnableRedaction` `:41`, fallback `ErasingRedactor` `:42`, which writes nothing; rationale `:16-21`, provider
list `:9-12`). Coverage is source-generated logging only (`PiiAttribute.cs:28-34`,
`LogRedactionExtensions.cs:23-28`). The body drops "PiiRedactor masks every member before a structured
log" and the "opt-in utility, consumer's job" caveat in favour of the source-generated-only caveat.
FIX (fitness test): `PiiErasureContractFitnessTests`
(`Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/PiiErasureContractFitnessTests.cs:18`)
asserts `PiiRedactor.HasPii` on the sample (`:21-23`) and idempotent `Anonymize()` erasure (`:25-41`);
audit-trail masking is proven by the interceptor tests (class doc `:14-15`). The body drops "through both
the redactor and Anonymize() end to end".
FIX (ADC User [Pii]): eight `[Pii]` members, attribute lines in
`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`: `Email` `:57`, `FirstName` `:61`,
`LastName` `:65`, `LinkedSpeakerId` `:88` (personal-data rationale `:84-86`), `LoginProvider` `:100`,
`ProviderKey` `:104`, `AvatarUrl` `:118`, computed `FullName` `:181`. The body adds `LinkedSpeakerId`;
`Anonymize()` clears it at `:701` (rationale `:697-700`), so "keeps none" holds.
FIX (outbox dead letters): the window keys on `DeadLetteredOn` (`OutboxCleanupService.cs:168-174`,
predicate `:189-191`; `OutboxSettings.cs:125-127`), which a replay clears and the next dead-lettering
re-stamps; dead letters also include an unresolvable event type (`OutboxCleanupService.cs:25-26`,
`:171-172`). The body drops "from the row's last failed attempt".
FIX (export catch): the quoted block is verbatim `ExportUserDataHandlerBase.cs:215-230` (filter
`when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)` at `:215`,
comment `:217-222`, `ExportSectionUnavailable` call `:223`, declared `:234-235`). Only the caller's
cancellation propagates; a section's own timeout degrades that section (class doc `:46-48`). The body's
"Two details" paragraph says so.
FIX (export subject): ADC `UserDataExportSubjectDTO.cs:16`, credential exclusion `:6-7` names password
hash/salt and the opaque external-provider key; refresh tokens are not on `User` (`User.cs:15-18`, they
live in the framework's `RefreshSessions` table). The body drops "refresh token" from the exclusion list.
FIX (Conference section): it carries the feedback answers AND the speaker profile linked to the account
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ExportUserData/ConferenceUserDataExportSection.cs:8-9`);
registration order Engagement, Notification, Conference at
`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/DependencyInjection.cs:66-68`.
RE-ANCHORED (behavior unchanged): scorecard section 30 row `:95` to `:94`; both convention registrations
live in the partial `ApplicationDbContext.Model.cs` (`SoftDeleteUniqueIndexConvention` `:134`,
`RestrictDeleteByDefaultConvention` `:141`), not `ApplicationDbContext.cs`; `DeleteUserHandlerBase.cs`
session revoke `:172-179` to `:171-178`, marker write `:214` to `:207`, catch `:216-219` to `:209-212`,
warning `:265-266` to `:258-259`; `SoftDeletedUserCache.cs` `MarkerDuration` `:41` to `:44`,
`MarkerDurationFor` `:51-55` to `:54-58` (it takes an optional `clockSkew` parameter);
`ISoftDeletedUserValidator.cs` `:7`/`:15` to `:8`/`:16`; middleware and pipeline anchors per LIVE SESSION.
DOMAIN: `public virtual Result Delete()` at `MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs:67`,
guard `:69-75` returning `Error.AlreadyDeleted` (`:72`), `IsDeleted = true` at `:77` (earlier). The body
calls `Delete()` "guarded", not idempotent, because a second call fails. The "entities are never
hard-deleted" invariant is documented at `Website/docs-src/onboarding/00-primer.md:193` and
`group-02-domain-building-blocks.md:642` (earlier). `IAnonymizable` is `Domain/Interfaces/IAnonymizable.cs:22-31`,
`Result Anonymize()` at `:30`, idempotency contract `:26-28`, `EncryptedStringConverter` mention
`:17-18` (earlier). ADC `User`: `User.cs:39-41` declares nine interfaces (`IPasswordChangeableUser`,
`IPasswordRehashableUser`, `IPasswordClearableUser`, `IUserPreferences`, `IErasableUser`,
`IEmailConfirmableUser`, `ILegalAcceptingUser`, `IEmailIdentifiedUser`, `IAuditedEntity`); the inherited
soft-delete raises no domain event (class remarks `:28-30`); `IErasableUser` extends `IAnonymizable`
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IErasableUser.cs:30`, earlier). `Anonymize()`
`:671-711`, placeholder email `deleted-{Id}@anonymized.invalid` `:676`, idempotent early return
`:683-686`, overwrites `:688-695` (email, names, hash, salt, both provider fields, `AvatarUrl = null`
`:695`), `LinkedSpeakerId = null` `:701`, `IsEmailConfirmed = false` `:705`, consent evidence
(`AcceptedTermsVersion`, `TermsAcceptedOn`) deliberately kept `:707-709`.
ERASURE WORKFLOW: `DeleteUserHandlerBase.cs` session revoke-and-anonymize call `:176-178` (comment
`:171-175`, which also states the soft-delete filter already stops an erased account's refresh), view-as
grants blanked `:180-184` (ADR-137), push installations scheduled `:186-197` (a scheduling failure fails
the erasure, `:194-197`), ONE `SaveChangesAsync` `:199`, marker write `:207` (comment `:201-204`, try
`:205-208`) with its best-effort catch `:209-212`, then the `afterCommit` loop from `:214`; the
`SoftDeletedMarkerFailed` warning `:258-259` still says a host without the account-status query accepts
the token until it expires. The `afterCommit` doc `:238-245` says the marker is written after the save
and, under an `ITransactional` command, before the commit, so the body says "as it saves" rather than
"after commit". Not reopened this run (earlier): the ownership gate, aggregate lookup,
`erasable.Delete()`, `OnAfterSoftDeleteAsync` and `erasable.Anonymize()` calls above `:168`;
`RefreshSessionRevocation.RevokeAndAnonymizeAllAsync` at
`Source/Core/MMCA.Common.Application/Auth/RefreshSessionRevocation.cs:69`; ADC
`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`
(base call `:44`, `OnAfterSoftDeleteAsync` `:54`, `UserDeleted` `:70`, rationale `:64-69`, avatar-blob
scheduling `:79-82`, class remarks `:21-35`); `DeleteUserCommand.cs:22` implements `ITransactional`.
UNIQUE INDEXES (ADR-095): `Source/Core/MMCA.Common.Infrastructure/Persistence/Conventions/SoftDeleteUniqueIndexConvention.cs:34`
declares the convention; non-owned `IAuditableEntity` scope `:46-47`; unique-only `:61-64`; shared
`SoftDeleteFilterSql.Build` `:55-57`; hand-authored filter extended with `AND` `:80`; existing
soft-delete clause left alone `:73-76`; engine coverage `:29-30`; relational check `:43-44` (earlier).
Registered once at `Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs:134`.
Per-engine predicate documented at `Persistence/SoftDeleteFilterSql.cs:31-32`; trade-offs in ADR-095
from `:139` (earlier).
RESTRICT BY DEFAULT (ADR-119): `RestrictDeleteByDefaultConvention.cs:42`, annotation
`MMCA:DeleteBehaviorSource` `:48`, `Explicit` `:51`, `Convention` `:54`, `Ownership` `:57` (earlier);
registered at `ApplicationDbContext.Model.cs:141`, the code block's first line verbatim.
`Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/DeleteBehaviorConventionTestsBase.cs:21`
(earlier).
OUTBOX: `OutboxCleanupService` class at
`Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxCleanupService.cs:50`,
three independent sweeps (class doc `:18-33`), service enabled when any window is above 0 (`:101-108`),
processed purge only when `RetentionDays > 0` (`:133-136`), dead-letter window falling back to
`RetentionDays` (`:69-71`), dead-letter sweep `:138-141` keyed on `DeadLetteredOn` (`:189-191`).
`Outbox:RetentionDays` default 7 at `OutboxSettings.cs:77`, `DeadLetterRetentionDays` `:130` (doc
`:125-127`). The body paraphrases `Website/docs-src/adr/003-outbox-dual-dispatch.md:71` without quotation
marks (earlier).
PII: `PiiConventionTestsBase.cs:34` `EntitiesWithPiiProperties_ShouldImplement_IAnonymizable` (earlier);
`PiiRedactor.cs:22`, `:32`; `PiiAttribute.cs:37`; `LogRedactionExtensions.cs:39-43`; `Extensions.cs:52`;
`PiiErasureContractFitnessTests.cs:18`; the audit-trail call site `AuditTrailSaveChangesInterceptor.cs:323`
(`PiiRedactor.HasPii`), token into `OldValue`/`NewValue` `:347-348`, opt-in via `AuditTrailSettings.Enabled`
`:26` (earlier). `EncryptedStringConverter`: AES-256-GCM
`Infrastructure/Persistence/Encryption/EncryptedStringConverter.cs:10-11`, zero references in
`MMCA.ADC/Source` or `MMCA.Store/Source` (earlier).
SCORECARD: section 30 row `Website/docs-src/governance/common-ArchitectureScorecard.md:94`,
`| 30 | Compliance, Privacy & Governance | 2 | 3 | 8 | 6/16 |`, values unchanged. Indices: Maturity
`:9` 319/328 = 97.3%, Implementation `:10` 698/820 = 85.1% (the owned current figures). The N/A bullet
and the section 16 row (M4/I8) were not reopened (earlier). The original single-axis 1-out-of-4 snapshot
(earlier): MMCA.Common git history at commit f5180991, `ArchitectureScorecard.md:42` and `:74`.
LIVE SESSION: `Source/Presentation/MMCA.Common.API/Middleware/SoftDeletedUserMiddleware.cs` class `:41`,
BR-133 `:11`, marker means "deleted or locked" `:13-14` (the body speaks only of deletion, this
article's scope), class doc on every-host honoring and never caching "not deleted" `:15-22` (never-cache
sentence `:20-22`), fail-open rationale `:25-40` (its remark that deletion already revoked the refresh
token, `:36`, agrees with the handler `:171-178`), lazy-resolution rationale `:52-62`, anonymous
pass-through `:76-84`, shared-store read `:95-97`, cache-read catch `:99-107`, marker 401 `:109-116`,
lazy `GetService<ISoftDeletedUserValidator>()` `:118`, no-validator pass-through `:119-126`, never-cache
comment `:128-130`, validator query `:134-136`, validator catch `:138-145`, deleted write-back `:147-168`
(`SetAsync` with `MarkerDurationFor` `:154-155`), 401 `:166`, helper `MarkerDurationFor` `:178-181`;
the Identity fallback as a whole `:128-168`. No cached-false pass-through branch remains. Pipeline steps in
`Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs`: `UseAuthentication()`
`:95-97`, `TenantResolution` `:99-105`, `UseRateLimiter()` `:107-113`, `SoftDeletedUserFilter`
`:115-117`, `ViewAsGuard` `:119-126`, `UseAuthorization()` `:128-130`. `ISoftDeletedUserValidator.cs:8`,
`IsUserSoftDeletedAsync` `:16`; `SoftDeletedUserValidator.cs:20` (earlier); closed over ADC's `User` at
`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/DependencyInjection.cs:37`.
`SoftDeletedUserCache.cs`: `DefaultClockSkew` `:25`, rationale `:31-43` (15-minute default lifetime plus
the 5-minute library-default skew), `MarkerDuration` `:44`, `MarkerDurationFor` `:54-58`;
`SoftDeletedUserMarkerWriter.cs:16-21`, `AccessTokenExpirationMinutes = 15` at `JwtSettings.cs:66`, and
ADR-047's 20 minutes at `Website/docs-src/adr/047-soft-deleted-user-session-revocation.md:21-22`, `:110`
(all earlier).
EXPORT: `MMCA.Common/Source/Core/MMCA.Common.Shared/Privacy/UserDataExportDTO.cs:15` (earlier); ADC
`UserDataExportSubjectDTO.cs:16`, credential exclusion `:6-7`; the quoted block is
`ExportUserDataHandlerBase.cs:215-230`; sections registered at `DependencyInjection.cs:66-68`.
HEADER: ADR cell and Status unchanged; scorecard anchor moved to `:94`; `00-primer.md:193` (earlier).
Group G23 is the ADC Identity module, published as `group-24-identity-module.md` (earlier).*

- Full series index: https://ivanball.github.io/writing.html
