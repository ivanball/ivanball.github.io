# Finishing Identity: Second Factor, Email Confirmation and Stored Permission Grants

> Series: MMCA.Common · Article #52 (deep-dive) · Pillar P2/P4 · Group G08 · Rubric §11 · ADR-116 · ADR-091 · ADR-139 · ADR-148 ·
> Status: grounded in `Website/docs-src/adr/116-identity-completions-opt-in.md`,
> `Website/docs-src/adr/091-cache-backed-password-reset.md`,
> `Website/docs-src/adr/139-passkeys-webauthn-opt-in-sign-in.md`,
> `Website/docs-src/adr/148-model-contributors-for-optional-framework-tables.md`,
> `MMCA.Common/.../Application/Auth/AuthenticationServiceBase.cs` and its five partials
> (`.Login.cs`, `.Registration.cs`, `.Sessions.cs`, `.SignInGates.cs`, `.AlternateSignIn.cs`),
> `.../Application/Auth/AuthenticationValidators.cs`,
> `.../Application/Auth/ILoginProtectionService.cs`,
> `.../Application/Auth/TwoFactor/TwoFactorSettings.cs`,
> `.../Application/Auth/EmailConfirmation/EmailConfirmationSettings.cs`,
> `.../Application/Auth/Permissions/PermissionGrantSettings.cs`,
> `.../Application/Auth/Legal/LegalAcceptancePolicy.cs`,
> `.../Application/Auth/Legal/LegalAcceptanceOptions.cs`,
> `.../Application/Auth/Passkeys/PasskeyStepUp.cs`,
> `.../Domain/Auth/ILegalAcceptingUser.cs`,
> `.../Shared/Auth/AuthClaimTypes.cs`,
> `.../Infrastructure/DependencyInjection.Auth.cs`,
> `.../Infrastructure/Auth/Administration/StoredPermissionRoleAdministrationService.cs`,
> `.../Infrastructure/Auth/Administration/PermissionRoleEditUnit.cs`,
> `.../Infrastructure/Persistence/Auth/PermissionGrantModelBuilderExtensions.cs`,
> `.../Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs`,
> `.../Passkeys/PasskeysServiceCollectionExtensions.cs`,
> `.../API/Controllers/Administration/RolesAdminControllerBase.cs`,
> `.../API/Controllers/Administration/UsersAdminControllerBase.cs`,
> `.../API/Controllers/Legal/LegalAcceptanceControllerBase.cs`,
> `.../API/Controllers/Passkeys/PasskeysControllerBase.cs`,
> `.../UI/Pages/Auth/ConfirmEmail.razor`, `.../UI/Pages/Auth/TwoFactor/TwoFactorAccount.razor`,
> `.../UI/Components/Legal/TermsAcceptanceGate.razor.cs`,
> `.../Infrastructure/Auth/PasswordResetTokenService.cs`,
> `.../Infrastructure/Auth/EmailConfirmationTokenService.cs`,
> `.../Application/Auth/PasswordResetSettings.cs`,
> `.../Application/Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs`,
> `.../API/Controllers/PasswordResetAuthControllerBase.cs`,
> the two consumers' Identity service hosts, and the §11 row of
> `Website/docs-src/governance/common-ArchitectureScorecard.md`.
> No em dashes.

**Subtitle:** A framework that owns sign-in for two deployed apps cannot add a second factor by
adding a step. Here is how a TOTP challenge, an email-confirmation gate, operator-editable permission
grants and versioned Terms of Service acceptance arrive as optional constructor arguments, a model
contributor, a decorator and an unset setting, so a consumer that adopts none of them observes nothing
at all.

---

There is a moment in every shared authentication library where the interesting work is done and the
awkward work is left. The framework already owns sign-in: password verification, brute-force
protection, refresh-token rotation with reuse detection, the claims the token carries. Two
production apps run their login through that one base class. Then somebody asks for a second factor.

The natural move is to add a step. Query the user's two-factor state, branch, challenge, continue.
It is ten lines, and every one of them executes in both deployed apps the moment the package is
restored, including the app that never asked for two-factor and has no column to answer the query
from.

That is the actual problem this article is about, and it is not a cryptography problem. Five
capabilities were missing from the framework's identity story: a second authentication factor, email
confirmation, permission grants an operator can change without a deploy, a user and role
administration API, and a record of which version of the Terms of Service each user accepted. Each
of them is easy to write and dangerous to insert. **ADR-116** is the record of inserting them anyway,
without changing the behavior of anything already deployed. The same ADR records a sixth completion
of the same shape, emailed sign-in links (item 14, `ADR-116:370`), which this article leaves to the
ADR; passkeys (**ADR-139**) are a further opt-in of the shape and get their own section below.

The series has already covered the pieces these plug into: Article 16 for cross-service token
validation, Article 24 for permission-based authorization and its compiled registry, Article 27 for
the rotating refresh token and the sign-in pipeline the new claim rides on. This article is about
what it costs to extend those without breaking them.

## Why it matters

Rubric §11 (Security) is a weight-3 category asking that authentication be centralized and identity
flows documented, that authorization be enforced at the right layer rather than in the UI, and that
permissions follow least privilege, with "over-broad permissions (admin everywhere), no least
privilege" as a named red flag (`ArchitectureEvaluationCriteria.md:353-376`). MMCA.Common's §11 row
sits at Maturity 4 and Implementation 8 (`common-ArchitectureScorecard.md:75`), and the two
capabilities most often missing from the band above it are exactly a step-up factor and an
authorization model that can be adjusted without a release.

But there is a second thing at stake, and it is the one that decides the design. A shared framework
is a system with users who cannot review your diff. Adding a mandatory query to a sign-in path is
not a feature in a library, it is a behavior change in somebody else's production, delivered by a
version bump. The framework's own history is the argument: the 1.188.0 release needed an
`UPGRADING.md` section with eight items, one of which (a fallback authorization policy) broke
unannotated endpoints (`ADR-116:80-84`).

So the question is not "how do I implement TOTP." It is "how do I ship TOTP so that the app which
does not want it cannot possibly be affected by it."

## The MMCA answer: the unadopted path is unreachable, not merely disabled

`AuthenticationServiceBase<TUser>`, a partial class whose sign-in flow is split across five partial
files beside the main one, takes the two new collaborators as constructor parameters, both
optional and both defaulted to null: `ITwoFactorAuthenticator? twoFactor = null` and
`IOptions<EmailConfirmationSettings>? emailConfirmationSettings = null`
(`AuthenticationServiceBase.cs:76-77`). Every existing subclass keeps compiling, because it simply
passes fewer arguments. A host that adopts two-factor does not have to pass the authenticator either:
`AuthenticationValidators`, the parameter object every subclass already passes, has a second
constructor taking an `ITwoFactorAuthenticator`, which the container picks only when one is
registered (`AuthenticationValidators.cs:42-63`), and exposes it as `TwoFactor`, null otherwise
(`:86-91`). The documentation on the base parameter says what that leaves: "While it is null the
challenge comes from `AuthenticationValidators.TwoFactor` ... with neither, the sign-in flow has no
second-factor step at all. An explicit argument wins" (`AuthenticationServiceBase.cs:58-64`).

That is not the same as a configuration flag, and the difference is the whole point.
`ChallengeSecondFactorAsync` is a single expression: it takes the constructor argument, else the
one the validators carry, and with neither returns `TwoFactorOutcome.NotEnrolled` outright, only
otherwise delegating to the authenticator's `ChallengeAsync`
(`AuthenticationServiceBase.SignInGates.cs:50-56`). An unadopted consumer
pays no query and no allocation. A disabled feature has a code path that runs and decides to do
nothing; an absent collaborator has no code path at all. Only the second one is safe to ship to a
system you cannot test.

The email gate is built the same way. `CheckEmailConfirmed` returns success immediately unless the
host supplied settings with `RequireConfirmedEmail` set, and even then refuses only a user whose type
implements `IEmailConfirmableUser` and reports `IsEmailConfirmed: false`
(`AuthenticationServiceBase.SignInGates.cs:24-34`). Two independent conditions, both off by default,
one of them a type test the app controls. The same virtual gate decides registration: when it would
refuse the new account, `RegisterAsync` answers `RegistrationOutcome.ConfirmationPending` and opens no
session (`AuthenticationServiceBase.Registration.cs:106-112`), so an override moves both together.

**Where the two gates sit in the login sequence is a decision, not an accident.** Both run after the
password has been proved: `CheckEmailConfirmed` at `AuthenticationServiceBase.Login.cs:108`, the
second-factor challenge at `:117`, under a comment that gives the reason (`:104-107`). They return
distinct, actionable errors ("confirm your address", "send a code"), and an actionable error is an
information leak if an anonymous caller can trigger it. Reaching either gate proves the caller owns
the account, so neither is readable by somebody sweeping addresses.

Login reaches the challenge through a private wrapper, `ChallengeSecondFactorCountingFailuresAsync`
(`AuthenticationServiceBase.SignInGates.cs:69-83`), which counts a wrong code exactly like a wrong
password, so the same lockout that throttles password guessing throttles code guessing. The wrapper
passes the client's address along with the account (`:66`, `:79`), and the counter it feeds is scoped
to the account on that network, with a per-account ceiling behind it: whichever reaches its limit
locks (`ILoginProtectionService.cs:63-70`). A missing code is the ordinary first leg of the challenge
and is not counted (`AuthenticationServiceBase.SignInGates.cs:58-63`). For an app with no
authenticator the wrapper costs nothing either: the inner call answers `NotEnrolled`, which is not a
failure, and no counter is touched.

The sign-ins that prove no factor of their own honor an enrolled one. A sign-in link and an app's
external login both run the same challenge with no code, and an account with a factor enrolled is
refused rather than let through (`AuthenticationServiceBase.AlternateSignIn.cs:62-66`,
`AuthenticationServiceBase.Sessions.cs:198-207`).

## The step-up assertion is a claim, and presence is the whole test

A challenge that is satisfied has to be recorded somewhere the rest of the system can read. The
framework stamps an `amr`-style claim: `AuthClaimTypes.MultiFactor` is the literal `mfa`
(`AuthClaimTypes.cs:64`), and its value names the method that satisfied the challenge, `otp` for a
time-based code (`:67`), `recovery` for a single-use recovery code (`:70`) or `passkey` for a WebAuthn
sign-in (`:77`, covered below).

Three details make this cheap to adopt.

**The claim is stamped without the app naming it.** `LoginAsync` passes the outcome's method to the
issuance (`AuthenticationServiceBase.Login.cs:147`), which puts it in an `AccessTokenContext` beside
the session id and the sign-in instant and hands that to the app's `CreateAccessToken` hook
(`AuthenticationServiceBase.Sessions.cs:234-239`). The hook passes the context to `MintAccessToken`,
which appends `mfa` (and `auth_time`) to whatever claims the app adds (`:252-267`,
`AccessTokenContext.cs:30-50`). No app code mentions `mfa` in order to emit it.

**A rotation does not silently drop it.** `RefreshTokenAsync` reads the method back off the presented
token (`AuthenticationServiceBase.Sessions.cs:69`) and carries it into the new one through the same
context (`:82`). Without that, a step-up would quietly expire at the next refresh, a user who did
present a second factor would look like one who never had, and every role that requires a second
factor would become unreachable without a fresh sign-in (`:64-68`).

**Presence is the assertion, and absence denies.** A token for an account with no second factor
carries no `mfa` claim at all, so a role that requires a second factor denies that caller rather than
degrading to a plain role check (`AuthClaimTypes.cs:49-63`). The requirement is enforced where the
request enters: the API's multi-factor role handler and its role withholding
(`MultiFactorRoleAuthorizationHandler.cs:33`, `MultiFactorRoleWithholding.cs:30`) act on the roles
listed under `Authorization:MultiFactor:RequiredForRoles`, and each role withheld from a session with
no `mfa` claim is recorded on the principal, so a reader can tell "role withheld until a second
factor" apart from "no such role" (`AuthClaimTypes.cs:79-90`). There is no "this account has no second
factor, so let it through" branch anywhere, which is the branch that turns a step-up requirement into
a suggestion.

One more small thing worth stealing. The map from outcome to claim value has a default case that
returns null with a comment explaining it: an outcome the map has not been taught about means the
enum grew and this method did not, and it must not silently mint an `mfa` claim
(`AuthenticationServiceBase.SignInGates.cs:91-100`, the unknown arm at `:97-99`). A switch over an enum whose
unknown arm asserts an identity fact is a vulnerability waiting for its next contributor.

```csharp
// Illustrative of the documented shape: the two gates and the optional collaborator,
// spliced from the partial files into one class body.
public abstract partial class AuthenticationServiceBase<TUser>(
    // ... the five collaborators every consumer already passes, AuthenticationValidators validators among them ...
    ITwoFactorAuthenticator? twoFactor = null,
    IOptions<EmailConfirmationSettings>? emailConfirmationSettings = null) : IAuthenticationService
{
    // Both gates run AFTER the password check: they return actionable errors, and reaching
    // them proves the caller owns the account, so neither is readable by an address sweep.
    var confirmationResult = CheckEmailConfirmed(untracked);
    if (confirmationResult.IsFailure)
        return SignInFailed(
            AuthSignInMetrics.EmailNotConfirmed,
            request.Email,
            Result.Failure<AuthenticationResponse>(confirmationResult.Errors));

    var secondFactor = await ChallengeSecondFactorCountingFailuresAsync(
        untracked.Id, request, ipAddress, cancellationToken);
    if (secondFactor.IsFailure)
        return SignInFailed(
            AuthSignInMetrics.ForSecondFactorFailure(secondFactor.Errors),
            request.Email,
            Result.Failure<AuthenticationResponse>(secondFactor.Errors));

    // The constructor argument wins, else the validators' one. With neither there is no
    // challenge and no extra query.
    protected virtual Task<Result<TwoFactorOutcome>> ChallengeSecondFactorAsync(
        UserIdentifierType userId, string? code, CancellationToken cancellationToken) =>
        (twoFactor ?? validators.TwoFactor) is not { } authenticator
            ? Task.FromResult(Result.Success(TwoFactorOutcome.NotEnrolled))
            : authenticator.ChallengeAsync(userId, code, cancellationToken);

    // A wrong code counts toward lockout like a wrong password, on the client's network and
    // against the account's ceiling; a missing code does not.
    private async Task<Result<TwoFactorOutcome>> ChallengeSecondFactorCountingFailuresAsync(
        UserIdentifierType userId, LoginRequest request, string? ipAddress, CancellationToken cancellationToken)
    {
        var secondFactor = await ChallengeSecondFactorAsync(userId, request.TwoFactorCode, cancellationToken);
        if (secondFactor.IsFailure && secondFactor.Errors.Any(e => e.Code == TwoFactorErrors.TwoFactorInvalidCode))
            await loginProtection.IncrementFailedAttemptsAsync(request.Email, ipAddress, cancellationToken);

        return secondFactor;
    }

    // Off unless the host set RequireConfirmedEmail AND the app's User implements the contract.
    protected virtual Result CheckEmailConfirmed(TUser untrackedUser)
    {
        if (emailConfirmationSettings?.Value.RequireConfirmedEmail != true)
            return Result.Success();

        return untrackedUser is IEmailConfirmableUser { IsEmailConfirmed: false }
            ? Result.Failure(EmailConfirmationErrors.EmailNotConfirmed(nameof(LoginAsync)))
            : Result.Success();
    }
}
```

## The framework ships no user table, on purpose

`ITwoFactorService` is stateless cryptography: secrets, provisioning URIs, verification inside a skew
window, recovery codes. `ITwoFactorStore` is the persistence, and the consumer writes it, over its
own `User` aggregate. The DI call is explicit about the split: it "deliberately registers no
`ITwoFactorStore`", because the account's secret and recovery hashes belong to the app's own
aggregate (`Infrastructure/DependencyInjection.Auth.cs:33-36`).

This is the same trade the framework already made for password material and for user lookups, and
ADR-116 states the reason plainly: the two deployed apps model users differently, and a
framework-owned user table would either be too thin to use or force columns an app has no place for
(`ADR-116:73-78`). Every consumer that wants two-factor writes one class. That is deliberate
duplication, bought on purpose.

The settings carry the RFC 6238 defaults every authenticator app assumes: six digits, a thirty-second
step (`TwoFactorSettings.cs:34`), one step of tolerated skew on each side, which widens the accepted
window to roughly ninety seconds (`:46`), ten single-use recovery codes (`:50`), and a twenty-byte
shared secret, the RFC 4226 recommendation (`:61`). They are configurable because a host may have to
match an existing enrollment base, not because moving them is a good idea: an authenticator app keyed
against one period cannot read codes minted with another (`:9-14`).

Email confirmation reuses the password-reset design rather than inventing one, down to the record
shape, the hashing, the attempt cap and the throttle, under its own key prefix so issuing a
confirmation link cannot invalidate an outstanding reset link (`ADR-116:146-159`). And
`RequireConfirmedEmail` defaults to false, with the reason written next to it: turning it on locks
out every existing account whose address was never confirmed, so a host backfills its rows as
confirmed first and flips the flag afterwards (`EmailConfirmationSettings.cs:47-55`). With it off the
whole capability is additive: tokens are issued and redeemed, and nothing about who can sign in
changes.

Above both sit handler bases the apps derive from rather than reimplement:
`ConfirmTwoFactorEnrollmentHandlerBase<TCommand>` (`:39`), `DisableTwoFactorHandlerBase<TCommand>`
(`:36`), `RegenerateRecoveryCodesHandlerBase<TCommand>` (`:36`),
`SendEmailConfirmationHandlerBase<TUser, TCommand>` (`:64`) and
`ConfirmEmailHandlerBase<TUser, TCommand>` (`:63`). The last one treats the link as proof of the
mailbox, not of the account: when the unconfirmed account holds a password, the token alone confirms
nothing, and the caller must also be signed in as that account, supply its current password, or
supply a new one that claims it (`ConfirmEmailHandlerBase.cs:27-42`, `ADR-116:786-796`).

## Stored grants: operator-editable, and structurally unable to deny

Article 24 covered the compiled permission registry: a frozen role-to-permission map, consulted by
the CQRS authorization decorators and the `[HasPermission]` policy. It has one operational weakness.
Changing who can do what is a deploy.

Stored grants layer over it. `LayeredPermissionRegistry` decorates whatever `IPermissionRegistry` the
host already registered and **unions** the stored set with the compiled one
(`Infrastructure/DependencyInjection.Auth.cs:185-232`, the `TryDecorateWith` call at `:218` and its
order-tolerant fallback at `:215-229`). The union is the security property: **there is no deny row.**
A stored edit can only widen a role, so the effective permission set never depends on evaluation
order, and a data change can never disable an endpoint the code guarantees. Removing a compiled
capability stays a code change (`ADR-116:471-473`).

Two more decisions hold this up.

**The opt-in is a registration, and it is what maps the table.** `AddStoredPermissionGrants`
registers an internal `PermissionGrantModelContributor` as an `IModelContributor`
(`DependencyInjection.Auth.cs:192-194`, **ADR-148**), and that registration is the whole opt-in: there
is no second configuration flag saying the same thing (`PermissionGrantModelBuilderExtensions.cs:74-84`).
Each relational context collects the contributors that apply to its own physical source
(`ApplicationDbContext.Model.cs:64-67`). This one applies only where the source's name matches the
configured `DataSourceName` (`PermissionGrantModelBuilderExtensions.cs:90-91`, default `"Default"` at
`PermissionGrantSettings.cs:42`), and there it applies `ApplyPermissionGrantConfiguration` (`:94-95`,
run from `ApplicationDbContext.Model.cs:191`). A host that never calls `AddStoredPermissionGrants`
registers no contributor and keeps a byte-identical model, and an opted-in host gets the table in
exactly one of its databases (`DependencyInjection.Auth.cs:177-182`).

**The authorization read stays synchronous, so the cache is part of the contract.**
`IPermissionRegistry.HasPermission` sits on the hot path of every gated request. Loading grants per
role on demand inside it means blocking I/O on every such request, so the grants are held as a
per-role in-memory snapshot, rebuilt on a timer and immediately after an edit by an invalidator that
is the same instance as the cache, "so an edit and the reads that follow it cannot end up looking at
two different snapshots" (`Infrastructure/DependencyInjection.Auth.cs:198-204`). `CacheSeconds`
defaults to 30 (`PermissionGrantSettings.cs:34`, bounded 5 to 3600 at `:33`), documented as exactly
what it is: the bound on how stale another replica may be after an edit, because invalidation is per
process (`:19-20`). The default is short because the token-minting service reads these grants, and
the permission claims it mints are trusted for the token's whole lifetime, so any lag here is added
on top of that before a revoke reaches every service (`:20-25`).

A cold cache grants nothing, which is the safe direction, and the compiled layer answers from the
first request either way.

## Three refusals that are worth more than the feature

`StoredPermissionRoleAdministrationService` (`:62`) is the shipped `IRoleAdministrationService`: it
reports each role's compiled and stored permissions and replaces the stored half. The framework can
ship this one complete, unlike the user half, because every input is framework-owned: the registry
answers what the code grants, the catalog enumerates what the code *can* grant, and the store holds
what data grants (`:17-22`).

Its write method, `SetStoredPermissionsAsync` (`:133`), refuses three things, and all three are the
kind you only think of after an incident.

**It refuses `AdministrationPermissions.ManageRoles`, outright** (`:256-263`). That is the permission
guarding this very surface. Granting it from a row would make access to role administration a matter
of data, and deleting that row would lock every operator out of the one screen that could restore it.
The check runs *before* the catalog test and regardless of whether the host compiled the permission
in, because the error message has to name the real reason rather than "unknown" (`:254-255`). A host
that wants a role to administer roles compiles that grant in.

**It refuses any permission outside the compiled catalog** (`:265-277`). A stored row that no endpoint
checks is not a grant, it is a typo, and the difference between "refused at the API" and "written and
silently inert" is the difference between a user error and a support ticket six months later.

**It refuses to add a permission the caller does not hold** (`:279-289`). The method takes a predicate
for what the caller holds (`:136`), which `RolesAdminControllerBase` supplies
(`RolesAdminControllerBase.cs:59-65`), and every permission the set ADDS must pass it, or the set is
refused with 403 `UserAdministration.PrivilegeCeiling`, the code the user-administration ceiling
answers with (`StoredPermissionRoleAdministrationService.cs:33-39`). Additions only: the request
replaces the whole stored list, so checking the full set would stop an operator from keeping or
removing a permission they do not hold. The ceiling binds wherever a `ManageRoles` holder does not
already hold every catalog permission, and it makes the two administration surfaces answer the same
question the same way (`ADR-116:778-779`).

Everything else about the write is deliberately boring, which is the compliment: a set is a diff
rather than a truncate-and-insert, so only changed permissions are written, an unchanged submission
writes nothing, and the `GrantedAt` stamps of untouched rows survive (`:41-45`, writes at `:212-231`).
Every read, write, lock and invalidation uses the role's one canonical spelling, so a route value cased
differently from the stored rows cannot write a second casing beside them or take a second lock
beside the first (`:147-150`). Because the diff is computed from a read, a set runs through
`PermissionRoleEditUnit` under a per-role lock, with the read and every write inside one transaction,
so two administrators editing one role cannot each diff against rows the other is replacing, and a
refusal or a failure part-way through leaves no row written (`:47-52`, `:210`). A set that cannot take
the lock within its five-second wait answers `PermissionGrant.RoleBusy`, a 409
(`PermissionRoleEditUnit.cs:25`, `:31`, `:54-60`). The snapshot is invalidated once, in a `finally`
that runs after the unit has committed or rolled back, and only when the set reached its writes: a
refused or busy set wrote nothing and invalidates nothing
(`StoredPermissionRoleAdministrationService.cs:152-155`, `:166-171`).

```csharp
// Illustrative of the documented shape: one set, under the role's lock and in one transaction.
public async Task<Result<RolePermissionsResponse>> SetStoredPermissionsAsync(
    string role, IReadOnlyList<string> permissions,
    Func<string, bool>? callerHoldsPermission = null, string? changedBy = null,
    CancellationToken cancellationToken = default)
{
    // Every read, write, lock and invalidation below uses the role's one canonical spelling.
    var canonicalRole = CanonicalRole(role);

    // Invalidate only once the writes began: a refused or busy set wrote nothing.
    var reachedWrites = new StrongBox<bool>();
    try
    {
        // A held lock answers PermissionGrant.RoleBusy (409); a failure result rolls the unit back.
        return await editUnit.RunAsync(
            canonicalRole, role,
            ct => ApplySetAsync(new SetRequest(role, canonicalRole, permissions, callerHoldsPermission, changedBy), reachedWrites, ct),
            cancellationToken);
    }
    finally
    {
        if (reachedWrites.Value)
            await invalidator.InvalidateAsync(canonicalRole, cancellationToken);
    }
}

// ApplySetAsync reads the stored rows under the lock, then asks this before any write.
private Error? RefuseSet(
    string role, HashSet<string> desired, HashSet<string> existing, Func<string, bool>? callerHoldsPermission)
{
    // Checked BEFORE the catalog test, and regardless of whether the host compiled this
    // permission in: the message has to name the real reason rather than "unknown".
    if (desired.Contains(AdministrationPermissions.ManageRoles))
        return Error.Validation(
            "PermissionGrant.ManageRolesMustBeCompiled",
            "It is the permission that guards this surface, so granting it from here would make "
            + "access to role administration a matter of data.",
            nameof(IRoleAdministrationService), role);

    var unknown = desired.Except(catalog.Permissions, StringComparer.Ordinal).Order(StringComparer.Ordinal).ToList();
    if (unknown.Count > 0)
        return Error.Validation(
            "PermissionGrant.UnknownPermission",
            "A stored grant may only name a permission the code already declares.",
            nameof(IRoleAdministrationService), role);

    // Additions only: keeping or removing a permission the caller does not hold stays allowed.
    var beyondCeiling = callerHoldsPermission is not null
        && desired.Except(existing, StringComparer.Ordinal).Any(permission => !callerHoldsPermission(permission));

    return beyondCeiling
        ? Error.Forbidden(
            "UserAdministration.PrivilegeCeiling",
            "You cannot grant this role a permission you do not hold.",
            nameof(IRoleAdministrationService), role)
        : null;
}
```

## The administration API is two bases, gated on capabilities

`RolesAdminControllerBase` (`:70`) needs no app-supplied service, because
`AddStoredPermissionGrants()` registers a complete one; an app implements the interface only to
change that behavior (`:32-35`). `UsersAdminControllerBase<TUserDto>` (`:59`) takes a
consumer-implemented `IUserAdministrationService<TUserDto>`, because only the app knows its user
table, and serves one account, its live sessions and its sign-in history, lock, unlock and role
replacement (`:71`, `:92`, `:116`, `:215`, `:237`, `:260`), plus a view-as action that also
requires `AdministrationPermissions.ViewAsUsers` (`:151-152`). The roster itself is the app's generic
paged entity endpoint, not an action on the base (`:20-21`). The role, lock and unlock actions hand
the service the acting administrator (`:226`, `:247`, `:274`), and the service decides what that
caller may do to the account. `UserAdministrationServiceBase<TUser, TUserDto>`, the base an app
derives its service from, applies three refusals from `UserAdministrationRules`: nobody acts on their
own account (`UserAdministration.Self`, `UserAdministrationRules.cs:32-38`), nobody grants or
administers more than they hold (`UserAdministration.PrivilegeCeiling`, `:47-53`), and a role listed
under `Authorization:MultiFactor:RequiredForRoles` goes only to an account that has turned on
two-factor (`UserAdministration.SecondFactorNotEnrolled`, `:63-81`). An app that implements the
interface by hand must call the rules itself (`:14-15`).

Both are gated on capabilities, never on role names:
`[HasPermission(AdministrationPermissions.ManageRoles)]` at `RolesAdminControllerBase.cs:69` and
`[HasPermission(AdministrationPermissions.ManageUsers)]` at `UsersAdminControllerBase.cs:58`. That
matters more here than anywhere else in an app: an administration surface gated on the string
`"Admin"` is the one place where a role rename becomes a privilege escalation.

The roles base serves three reads and one write, and the third read is the one an editor cannot work
without: `GetCatalogAsync`, routed on the literal `catalog` (`:107`), which takes precedence over the
`{role}` template below it, so no role named "catalog" can shadow the endpoint (`:101-104`). A consumer routing
its subclass at `Admin/Roles` therefore gets `GET Admin/Roles/catalog`, and the editor draws from a
closed list rather than a free-text box. The closed list is why the "unknown permission" refusal
above is a safety net rather than the primary defense.

## Terms of Service acceptance: the server owns the version

The fifth completion records which version of the Terms of Service each user agreed to, and asks
again when that version moves. It has the same shape as the other four, plus one rule of its own:
the version a user consents to is never the client's to name.

`AddLegalAcceptance(configuration)` (`Infrastructure/DependencyInjection.Auth.cs:150`) binds
`LegalAcceptanceOptions` from the `Legal` section and nothing else (`:155-156`). It deliberately
registers no `ILegalAcceptanceService`, because the accepted version and instant belong to the app's
own `User` aggregate (`:139-141`), and it skips `ValidateOnStart` because its one setting has no
invalid value (`:152-154`). Unset is the off switch: with no `CurrentTermsVersion` the registration
flow asks for nothing, the read endpoint reports every user as current, and the accept endpoint has
nothing to accept (`LegalAcceptanceOptions.cs:8-10`, section `"Legal"` at `:15`, the setting at
`:21`).

**It reaches sign-up without an eighth constructor parameter.** The options travel through
`AuthenticationValidators`, the registration parameter object, as an optional constructor argument
(`AuthenticationValidators.cs:38`), and `AuthenticationServiceBase` reads the version from there
(`AuthenticationServiceBase.cs:124-139`), so the app's `AuthenticationService` needs no change
(`DependencyInjection.Auth.cs:144-147`). With a version configured, `RegisterAsync` refuses a request
whose `AcceptedTerms` flag is false with `LegalAcceptanceErrors.TermsNotAccepted`
(`AuthenticationServiceBase.Registration.cs:35-38`). The flag is all the client sends, because the
anonymous register page cannot read the version; the app's `CreateUser` override stamps the server's
own `CurrentTermsVersion` on a user that implements `ILegalAcceptingUser`
(`AuthenticationServiceBase.cs:131-134`).

**The rules live in one static class, so a consumer cannot forget one.** `ILegalAcceptingUser`
(`Domain/Auth/ILegalAcceptingUser.cs:21`) is three members: the accepted version (`:24`), the instant
(`:27`), and `AcceptTerms`, which returns a `Result` so the aggregate keeps the last word, and which
treats accepting the version already on record as an ordinary repeat (`:31-37`). The rest is
`LegalAcceptancePolicy` (`Application/Auth/Legal/LegalAcceptancePolicy.cs:10`, remark `:6-8`).
`EnsureAcceptsCurrentVersion` fails when no version is configured and when the supplied version
differs ordinally, so a client that showed stale terms cannot record consent to the new ones
(`:24-36`, failing with `LegalAcceptanceErrors.VersionNotCurrent`). `Normalize` rebuilds the standing
from the accepted version and instant alone, so the answer never depends on a consumer filling
`IsCurrent` correctly (`:38-52`).

`LegalAcceptanceControllerBase` (`API/Controllers/Legal/LegalAcceptanceControllerBase.cs:45`,
`[Authorize]` at `:44`) applies both. A derived controller supplies the route and nothing else
(`:19-21`). `GET` answers `IsCurrent = true` without calling the app's service when no version is
configured, so a client never blocks a user on a host that has not opted in (`:65-69`), and every
other answer passes through `Normalize` (`:83`). `POST` is `[Idempotent]` (`:94`) and runs the
version check before anything is recorded (`:109-111`).

**The re-acceptance dialog cannot be dismissed.** `TermsAcceptanceGate`
(`UI/Components/Legal/TermsAcceptanceGate.razor.cs:29`) is a layout component the host adds itself.
Its dialog turns off backdrop click, Escape, close-on-navigation and the close button (`:37-45`), so
accepting or signing out are the only exits, and the comment above those options says why navigation
is on the list: a list page rewrites its own URL right after it loads, and the dialog provider
otherwise closes every open dialog on a location change (`:32-35`). The gate reads the standing from
`OnAfterRenderAsync`, never during prerender, because the bearer token is only readable once the
renderer is interactive (`:25-26`).

The capability shipped in MMCA.Common 1.223.0 (`MMCA.Common/CHANGELOG.md:2491`, entry `:2495`). One consumer runs it,
covered in the trade-offs below.

## Password reset: the single-use token the confirmation copies

The email-confirmation token earlier is a copy, and **ADR-091** records the original. A
forgot-password credential is a cache record rather than a schema change: `PasswordResetTokenService`
(`Infrastructure/Auth/PasswordResetTokenService.cs:34`) writes one `pwdreset:token:{email}` record
through `ICacheService` and counts requests under one `pwdreset:req:{email}` key in an
`ICounterStore`, both keyed by the normalized address (`:35-36`, `:55-57`, the count at `:69-72`, the
record at `:95`). Expiry is the cache TTL, so there is no sweeper and no row to reap (`:13-14`).

The token is 32 random bytes, Base64Url-encoded (`:41`, `:86`), and only its SHA-256 is stored, with
the token's lifetime as the record's TTL (`:87-95`). Issuing overwrites, so an address holds at most
one live link (`:16-17`). Redemption compares in fixed time (`:151`); a wrong guess rewrites the
record with its remaining lifetime rather than a fresh one, and the record is dropped at the attempt
cap (`:170-185`). A match removes the token and resets the request counter together (`:157-160`). The
defaults are a 30-minute lifetime, five attempts and three requests per address per hour
(`PasswordResetSettings.cs:29-44`).

Single use is why the credential is stored at all: a signed token that has not expired stays valid
however many times it is presented (`ADR-091:40-42`, `:192`). So the read, compare and remove run as
one critical section under an `IDistributedLock` on `lock:{key}` (`:115-120`), and a redemption that
cannot take the lock within five seconds is answered as an invalid token (`:45`, `:121-124`).

That lock is the one structural difference from the confirmation token.
`EmailConfirmationTokenService` (`EmailConfirmationTokenService.cs:42`) takes no lock (`:33-35`) and
relies on the shared-store read alone (`:123`); its record lives a day rather than half an hour
(`EmailConfirmationSettings.cs:29`), under its own `emailconfirm:` prefix so neither link can
invalidate the other (`EmailConfirmationTokenService.cs:28-31`).

The callers keep the contract. `ResetPasswordHandlerBase<TUser, TCommand>`
(`Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs:42`) consumes the token before the save on
purpose, folds every rejection into one `Auth.InvalidResetToken` (`:20-22`, `:74-79`), and revokes
every refresh session before it applies the new password (`:106-111`).
`PasswordResetAuthControllerBase` (`API/Controllers/PasswordResetAuthControllerBase.cs:45`) exposes
both endpoints anonymous, idempotent and behind the per-IP auth limiter (`:80-83`, `:104-107`). The
cost is the cache's: an eviction or a restart silently kills live links, and the user requests
another (`ADR-091:197`).

## Passkeys: a second factor in one gesture, kept in its own package

**ADR-139** adds passkey (WebAuthn) sign-in as one more opt-in of the same shape, with one twist: the
verification library never reaches a host that does not ask for it. WebAuthn verification is CBOR,
COSE keys, signature formats and origin binding, and the maintained .NET library for it pulls a native
dependency (`ADR-139:44-46`), so it lives in its own package, `MMCA.Common.Passkeys`. The core
contract is `IPasskeyCeremony` (`Application/Auth/Passkeys/IPasskeyCeremony.cs:19`).
`AddPasskeys(configuration)` (`Passkeys/PasskeysServiceCollectionExtensions.cs:37`) binds the
`Passkeys` section with startup validation (`:41-44`), registers the Fido2-backed
`Fido2PasskeyCeremony` behind `IPasskeyCeremony` (`:47`) and the scoped `IPasskeyService` that runs
the ceremonies (`:51-52`).

Calling it turns nothing on. `PasskeySettings.Enabled` defaults to false (`PasskeySettings.cs:25`),
and while it is false every passkey endpoint answers 404 and no context maps the `PasskeyCredentials`
table (`PasskeysServiceCollectionExtensions.cs:23-26`); the controller base returns `NotFound()`
unless the registered service reports itself enabled (`PasskeysControllerBase.cs:53-54`, `:71-73`).
A host that never references the package carries no WebAuthn library at all.

**A passkey sign-in is an ordinary sign-in with `mfa=passkey`.** `SignInWithPasskeyAsync`
(`AuthenticationServiceBase.AlternateSignIn.cs:88`) refuses a service account (`:94-100`), runs the
app's own login-candidate gate (`:102-106`), and mints through the same `IssueTokensCoreAsync` the
password sign-in uses, with `AuthClaimTypes.MultiFactorMethodPasskey` as the method (`:108`). It is the third
value the `mfa` claim can carry (`AuthClaimTypes.cs:77`): possession of the device plus the
authenticator's own user verification is multi-factor by itself, and a refresh carries it over like
the other two (`:72-76`). A role that requires a second factor therefore admits a passkey session
with no new branch, and the refresh session, the sign-in history and revocation are the ones every
other sign-in produces.

**Adding or removing a way into the account needs a recent sign-in, judged by `auth_time`.** Planting
its own passkey is the most valuable thing a stolen session could do, so both registration actions
and passkey deletion ask `PasskeyStepUp.IsSatisfiedBy` first (`PasskeysControllerBase.cs:81`, `:132`,
`:225`; `ADR-139:134-148`), and the same rule gates starting and confirming two-factor enrollment
(`PasskeyStepUp.cs:6-9`). It admits a caller whose `auth_time` claim (`AuthClaimTypes.cs:112`, the
sign-in instant) is at most `MaxSignInAge` old, ten minutes (`PasskeyStepUp.cs:23`, `:32-36`); a
token with no `auth_time` never qualifies. The claim is the right test because a refresh carries it
over unchanged (`AuthenticationServiceBase.Sessions.cs:70-73`): a token's age and the presence of
`mfa` both ride every refresh, so either would let a stolen refresh token stay fresh enough to
register a passkey indefinitely (`ADR-139:220-222`). The signature counter must also advance, or the
assertion reads as a cloned key (`ADR-139:118-123`).

**It ships off in ADC production.** MMCA.ADC is the one consumer that carries the code path: its
Identity service calls `AddPasskeys` (`MMCA.ADC/.../MMCA.ADC.Identity.Service/Program.cs:174`), and
its base `appsettings.json` sets `Passkeys:Enabled` to false (`appsettings.json:130-131`). Only the
Development settings and the AppHost turn it on, and nothing under ADC's infrastructure sets it, so
in production every passkey route answers 404 (`ADR-139:237-248`). Turning it on waits on a decision
about ADC's production domain, because a passkey is bound to its relying-party id
(`ADR-139:265-268`). MMCA.Store and MMCA.Helpdesk leave it off (`:268`).

## Trade-offs, honestly

- **Two-factor has one adopter, and it is opt-in per account there.** MMCA.Store's Identity service
  calls `AddTwoFactorAuthentication` (`Store Program.cs:97`), its Identity module registers
  `AuthenticationValidators` by type and its own `UserTwoFactorStore` (`DependencyInjection.cs:42`,
  `:55`; the store at `UserTwoFactorStore.cs:26`), its `User` implements `ITwoFactorUserState`
  (`Store User.cs:30`), and its web head calls `AddTwoFactorUI` (`MMCA.Store.UI.Web/Program.cs:65`).
  An account that never enrolls signs in exactly as before, and no role requires the factor, because
  `Authorization:MultiFactor:RequiredForRoles` stays empty (`Store Program.cs:94-96`). A search of
  MMCA.ADC's `Source/` tree this run finds no `AddTwoFactorAuthentication` call and no
  `ITwoFactorStore` implementation. Email confirmation and stored grants are live in both: ADC's
  Identity service calls `AddEmailConfirmation` (`Program.cs:161`) and `AddStoredPermissionGrants`
  (`:233`), Store's calls the same two (`Program.cs:90`, `:112`), both apps' `User` implements
  `IEmailConfirmableUser` (`ADC User.cs:39`, `Store User.cs:30`), and both route the two controller
  bases (`ADC AdminRolesController.cs:36`, `UsersAdminController.cs:27`;
  `Store AdminRolesController.cs:35`, `AdminUsersController.cs:37`).
- **Terms acceptance has one adopter, and its gate fails open.** ADC's Identity service calls
  `AddLegalAcceptance` (`Program.cs:195`), its `User` implements `ILegalAcceptingUser`
  (`ADC User.cs:39`), it routes a `LegalAcceptanceController` (`LegalAcceptanceController.cs:24`), and
  its Identity UI module contributes the gate (`IdentityUIModule.cs:49`); the same search finds none
  of the four in MMCA.Store or MMCA.Helpdesk. Every non-success outcome of the gate's read renders
  nothing, because the gate exists to ask for consent and never to take the app down with the API
  (`TermsAcceptanceGate.razor.cs:26-27`), so while the read endpoint is failing nobody is asked. A
  user created by an external-login path outside `RegisterAsync` starts unstamped and is asked on
  first sign-in (`AuthenticationServiceBase.cs:135-136`).
- **Passkeys ship off in production, and the relying-party id is why.** ADC carries the whole code
  path and the table, with the switch off, because a passkey registered against one domain cannot be
  moved to another (`ADR-139:265-268`). The feature is real, tested framework code, and in production
  it answers 404.
- **Registering a service is not the same as changing behavior, and that is a documentation burden.**
  Adopting two-factor takes the DI call and the app's `ITwoFactorStore`, and it arms the challenge
  only if the app registers `AuthenticationValidators` by type, because the framework does not
  register that bundle itself; the app's `AuthenticationService` constructor does not change
  (`Infrastructure/DependencyInjection.Auth.cs:39-47`). Adopting confirmation takes three: the DI
  call, `RequireConfirmedEmail`, and the `User` implementing the contract. Adopting Terms acceptance
  takes four: the DI call, a configured `Legal:CurrentTermsVersion`, the `User` contract with a
  `CreateUser` override that stamps it, and an app-written `ILegalAcceptanceService` behind a routed
  controller subclass. Adopting passkeys takes the most: the package reference, the DI call,
  `Passkeys:Enabled`, a migration and a routed controller subclass
  (`PasskeysServiceCollectionExtensions.cs:29-34`). Every one of those gaps is a place where somebody
  believes a feature is on and it is not. The safety is real and the confusion is real, and they are
  the same property.
- **Optional constructor parameters are a one-way widening.** The pattern that makes this
  source-compatible also means the base constructor's parameter list grows with every optional
  collaborator. It stands at seven: five required collaborators (`AuthenticationServiceBase.cs:71-75`)
  plus the two optional ones (`:76-77`). Terms acceptance and the registered two-factor authenticator
  both take the other route, through the `AuthenticationValidators` parameter object
  (`AuthenticationValidators.cs:38`, `:42-63`), which is why the count stays at seven. This scales to
  a few more and not to a dozen; at some point the honest refactor is an options object, and that one
  will not be source-compatible.
- **Stored grants are per-process cached, so a replica can be stale.** An edit is live immediately on
  the replica that served it and reaches the others within `CacheSeconds`, 30 by default
  (`PermissionGrantSettings.cs:19-20`, `:34`). A cross-replica push would put a broker on the
  authorization path. The window it would close is at most one interval, and a snapshot that cannot
  reload stops answering after three intervals, so stored grants fail closed rather than linger
  (`:28-30`).
- **A stored grant reaches another service only through a token claim.** Where modules run as separate
  services, the host that mints tokens is the one that holds the grants, so a permission granted by a
  row lands on the holder's next sign-in rather than within `CacheSeconds` (`ADR-116:519-522`). That
  is the same latency a role change has always had, and it is the price of keeping the grant table in
  one host instead of replicating it.
- **Adopting the table is a migration in the consumer, and it joins the hard-delete allowlist.** The
  grant store hard-deletes a revoked grant, which makes it an exception to the framework's
  soft-delete default, and consumers running the same fitness rule have to add the type to their own
  allowlist when they upgrade (`ADR-116:506-509`).
- **Three pages ship; the rest stays with the consumers.** `MMCA.Common.UI` ships three pages of
  ADR-116: the anonymous email confirmation landing page at `/confirm-email`
  (`ConfirmEmail.razor:1-3`), the sign-in link page, and the two-factor account page at
  `/profile/two-factor` (`TwoFactor/TwoFactorAccount.razor:1`), which covers set-up with a QR code,
  recovery codes shown once and turning it off, and is routable only in a host that calls
  `AddTwoFactorUI()`; MMCA.Store is the one consumer that does (`ADR-116:246-258`). The Terms gate
  ships as a layout component the host adds, and the administration surface ships as routeless
  components the app routes, authorizes and links for itself (`ADR-116:264-282`), promoted under the
  framework's rule for shared components: two consumers wanting the same one (`:268-269`).

## Apply this even without MMCA

The identity mechanics here are standard. What is worth copying is the shape of the extension.

1. **Make the unadopted path unreachable rather than disabled.** An optional collaborator defaulted
   to null, with a method that short-circuits when it is absent, costs a consumer nothing and cannot
   misfire. A configuration flag still executes a code path and still has a wrong setting.
2. **Never put a new mandatory step into a sign-in chain you do not operate.** If the framework owns
   login for apps you cannot test, every added step is a change to somebody's production delivered by
   a version bump. Default the gate off, require two independent conditions to turn it on, and make
   one of them something the app declares in its own type system.
3. **Run new sign-in gates after the password check.** Actionable errors are the point of the
   feature and an information leak before authentication. Order them so that reaching them proves
   ownership of the account.
4. **Make the step-up an assertion where presence is the test.** Stamp the claim only when a factor
   was actually presented, carry it through token rotation, and let absence deny. Any "the user has no
   second factor, so allow" branch converts a requirement into a preference.
5. **Let data widen authority, never remove it.** A stored permission layer that can only union with
   the compiled one has no evaluation-order semantics to get wrong, and no row whose deletion disables
   an endpoint. Keep revocation of a compiled capability in code.
6. **Refuse the permission that guards the surface, from inside the surface.** Any screen that can
   edit its own access control needs one hard-coded refusal, or its worst outage is a single
   `DELETE` with nobody left who can undo it. And let no editor add a permission they do not hold
   themselves, or the editor becomes a way to acquire it.
7. **Draw the editor from a closed catalog and refuse anything outside it.** A grant no endpoint
   checks is a typo that looks like a grant, and it will be discovered by the person who assumed it
   worked.
8. **If the read is synchronous, make the cache part of the contract.** Say out loud what the
   staleness bound is and which direction a cold cache fails in. "Grants nothing on a cold cache" is a
   design statement; discovering it in production is not.
9. **Let the server own the version of anything a user consents to.** The client sends a yes, the
   server stamps the version it enforces, a request naming any other version is refused, and every
   answer is re-derived from what was recorded rather than from a consumer's own `IsCurrent`.
10. **Judge "recently authenticated" by when the user signed in, not by the token.** A refresh resets
    a token's age and carries every assertion it held, so recency has to be a claim a refresh copies
    unchanged and never renews.

The rule of thumb: **in a shared framework, the cost of a feature is paid by the consumers who do not
want it. Design so that bill is exactly zero, and adoption becomes a decision instead of an upgrade
risk.**

---

**What we covered:** why a second factor cannot be added to a shared sign-in chain as a step, how
`AuthenticationServiceBase` takes the authenticator (directly or through the validators bundle) and
the confirmation settings as optional collaborators so the unadopted path is unreachable, where both
gates sit relative to the password check and why, how the `mfa` claim is stamped from the token context
and carried through rotation with presence as the whole test, why the framework ships no user table
for two-factor material, how stored permission grants union with the compiled registry behind a
model contributor whose registration maps the table, the three refusals `SetStoredPermissionsAsync`
makes and the per-role lock and single transaction a set runs under, how the two
administration controller bases gate on capabilities rather than role names, and how versioned Terms
of Service acceptance keeps the version on the server and holds a non-dismissable dialog open until
the user accepts or signs out, how the cache-backed password-reset token stays single-use under a
lock the email-confirmation token does not take, and how passkeys sign in with `mfa=passkey` from
their own package, register only after a recent sign-in judged by `auth_time`, and ship off in ADC
production.

**Next in the series:** Article 53, a cloud-neutral core with one Azure, AWS or Google adapter
package per cloud and one call per capability.

*MMCA.Common is open source. Star the repo, read the 2-minute ADR-116 behind this pattern, or
`dotnet add package MMCA.Common.API` and build the monolith you can extract later.*
- Repo: `https://github.com/ivanball/MMCA.Common`
- This pattern's decision record: `Website/docs-src/adr/116-identity-completions-opt-in.md`
- The full 34-category scorecard, §11 included, lives in
  `Website/docs-src/governance/common-ArchitectureScorecard.md` in the docs site.

*Previous: Article 51, "Four ways to do work later: channels, cron, the outbox and durable internal commands."
Next: Article 53, "One framework, three clouds: a cloud-neutral core with vendor adapter packages."*

*Tags: .NET, C Sharp, Authentication, Security, Software Architecture*

*Notes: re-verified 2026-12-11 against MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:14`, 30 published
packages at `:20`); every changed claim below re-read with path:line this run. Changes this run
(2026-12-11, Needs-structural-change): `AuthenticationServiceBase` is a partial class across six files
(`.cs`, `.Login.cs`, `.Registration.cs`, `.Sessions.cs`, `.SignInGates.cs`, `.AlternateSignIn.cs`), so
every sign-in anchor was re-pointed to its partial; `IRequiresMfa` and the `AuthorizationGate` step-up
branch were removed in v1.324.0 (`MMCA.Common/CHANGELOG.md:568`, `ADR-116:746-765`; no
`interface IRequiresMfa` under `MMCA.Common/Source`), so the presence-denies paragraph and the passkey
paragraph now name a role that requires a second factor (`AuthClaimTypes.cs:49-63`, withheld-role
marker `:79-90`, `MultiFactorRoleAuthorizationHandler.cs:33`, `MultiFactorRoleWithholding.cs:30`);
`PermissionGrantModelGate` no longer exists, replaced by the `PermissionGrantModelContributor`
`IModelContributor` (ADR-148, added to the header) in the subtitle, the stored-grants section and the
closing summary; `SetStoredPermissionsAsync` refusals two to three (privilege ceiling added, v1.331.0,
`CHANGELOG.md:298`, `ADR-116:767-780`) with the section heading renamed and the second code block
rewritten; the set's per-role lock and single transaction replace "each write commits on its own";
the failed-attempt counter is scoped to account plus network with a per-account ceiling
(`ILoginProtectionService.cs:63-70`; the email-only overload is `[Obsolete]` at `:58-61`); the first
code block's wrapper takes `ipAddress`; the password-reset request counter lives in `ICounterStore`,
not `ICacheService`; `PasskeyStepUp` also gates passkey deletion and two-factor enrollment; new
sentences on the sign-in link and external-login paths refusing an enrolled account and on
`ConfirmEmailHandlerBase` requiring account proof; apply-this item 6 gained the ceiling. Header
source list: the dead `PermissionGrantModelGate.cs` and `ApplicationDbContext.cs` replaced with
`PermissionGrantModelBuilderExtensions.cs`, `ApplicationDbContext.Model.cs` and
`PermissionRoleEditUnit.cs`; the five partials and `ILoginProtectionService.cs` added. Earlier runs
(2026-11-25, 2026-10-29, 2026-10-22, 2026-10-08 and 2026-10-02) added the passkey, password-reset and
Terms sections, the two-factor adoption by MMCA.Store and the constructor recount; their detail lives
in git history. Both code blocks are illustrative of the documented shape rather than compilable
extracts: the first splices `AuthenticationServiceBase`'s constructor header
(`AuthenticationServiceBase.cs:70-77`), the two login-gate call sites
(`AuthenticationServiceBase.Login.cs:108-125`) and three methods
(`AuthenticationServiceBase.SignInGates.cs:24-34`, `:50-56`, `:69-83`) into one class body, with
`ConfigureAwait` calls dropped; the second condenses
`StoredPermissionRoleAdministrationService.SetStoredPermissionsAsync` (`:133-173`) and `RefuseSet`
(`:248-290`) with the null and whitespace guards and `ConfigureAwait` calls dropped, the two
validation messages shortened from the source strings at `:260` and `:274`, and the
`PrivilegeCeilingCode` constant (`:349`) inlined as its literal. Control flow, member names and
refusal codes are faithful. The password-reset and passkey sections carry no code block.*
- *ADR-116 (`Website/docs-src/adr/116-identity-completions-opt-in.md`), Status `:3-44`: the app-owned
  user row (`:70-75`); the 1.188.0 `UPGRADING.md` precedent with eight items (`:77-81`); item 4,
  email confirmation mirroring the password-reset design (`:143-154`); item 10, three pages shipping,
  `/profile/two-factor` routable after `AddTwoFactorUI()` and adopted by MMCA.Store alone
  (`:232-244`), and the routeless administration components (`:250-268`, promotion rule `:254-255`);
  item 13, Terms acceptance as the fifth completion (`:329-355`); item 14, sign-in links as the sixth
  (`:356`); the rejected "let a stored grant deny" (`:453-455`); the hard-delete allowlist
  (`:483-486`); next-sign-in latency (`:494-497`); Revision 2026-11-30 removing `IRequiresMfa`
  (`:721-741`); Revision 2026-12-03 adding the privilege ceiling (`:742-755`, binding rule `:753-754`);
  Revision 2026-12-04, the confirmation link proves the mailbox, not the account (`:757-774`).*
- *ADR-148 (`Website/docs-src/adr/148-model-contributors-for-optional-framework-tables.md`): the
  model-contributor mechanism stored grants register through.*
- *`AuthenticationServiceBase<TUser>` (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/`),
  294-line main file plus five partials. Main file: `twoFactor` parameter documentation with the
  validators fallback `:58-64`, confirmation-parameter documentation `:65-69`; primary constructor
  `:70-77` (five required `:71-75`, optional `twoFactor` and `emailConfirmationSettings` `:76-77`);
  `CurrentTermsVersion` with remarks `:124-139` (stamping `:131-134`, external login `:135-136`).
  `.Login.cs`: after-the-password-check comment `:104-107`, `CheckEmailConfirmed` call `:108`
  (failure `:109-115`), `ChallengeSecondFactorCountingFailuresAsync` call with `ipAddress` `:117`
  (failure `:119-125`), arming `:147`, issuance `:151`, `finally` clear `:153-156`.
  `.Registration.cs`: Terms refusal `:35-38`, `RegistrationOutcome.ConfirmationPending` `:106-112`.
  `.Sessions.cs`: `RefreshTokenAsync` carrying `mfa` `:68` (comment `:63-67`) and `auth_time`
  `:70-73`, cleared in the `finally` `:86-90`; `IssueTokensAsync` refusing an enrolled account
  `:174-182`, `:198-207`; `CreateAccessTokenForSession` `:261-262` with the `MintForSession` remark
  `:247-257`. `.SignInGates.cs`: `CheckEmailConfirmed` `:24-34`; `ChallengeSecondFactorAsync` `:50-56`
  (remark `:39-45`); `ChallengeSecondFactorCountingFailuresAsync` `:69-83` (missing-code remark
  `:58-63`, network-scope param `:66`, counts only `TwoFactorInvalidCode` `:77`, increment with
  `ipAddress` `:79`); `MultiFactorMethodFor` `:91-100` (unknown arm `:97-99`). `.AlternateSignIn.cs`:
  `SignInVerifiedEmailOwnerAsync` refusing an enrolled account `:62-66`; `SignInWithPasskeyAsync`
  `:88` (email gate skipped remark `:84-85`, service-account refusal `:94-100`, candidate check
  `:102-106`, `MultiFactorMethodPasskey` `:108`, `IssueTokensCoreAsync` `:111`, `finally` `:113-116`).*
- *`ILoginProtectionService` (`.../Application/Auth/ILoginProtectionService.cs`): email-only
  `IncrementFailedAttemptsAsync` `[Obsolete]` `:58-61`; the overload taking `clientIpAddress`, counting
  against the account on the client's network and the per-account ceiling, `:63-70`.*
- *`AuthenticationValidators` (`.../Application/Auth/AuthenticationValidators.cs`): primary
  constructor `:33-38` (with `ILoggerFactory`, `legalAcceptance` optional at `:38`); the second
  constructor taking `ITwoFactorAuthenticator`, picked only when one is registered, doc and body
  `:42-63`; `CurrentTermsVersion` `:84`; `TwoFactor` `:86-91`.*
- *`AuthClaimTypes` (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/AuthClaimTypes.cs`):
  presence-is-the-assertion documentation, a role that requires a second factor denies, `:49-63`;
  `MultiFactor = "mfa"` `:64`; `otp` `:67`; `recovery` `:70`; `passkey` `:77` (remark `:72-76`);
  `MultiFactorWithheldRole` `:79-90`; `AuthTime = "auth_time"` `:112` (remark from `:99`). Readers of
  the role requirement: `MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/MultiFactor/`
  `MultiFactorRoleAuthorizationHandler.cs:33`, `MultiFactorRoleWithholding.cs:30`.*
- *Settings (paths rooted at `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/`), confirmed by
  this run's audit: `TwoFactor/TwoFactorSettings.cs` (`:9-14`, `:34`, `:46`, `:50`, `:61`);
  `EmailConfirmation/EmailConfirmationSettings.cs` (`RequireConfirmedEmail` remark `:47-55`,
  `TokenLifetimeMinutes` 1440 `:29`); `Permissions/PermissionGrantSettings.cs` section `:12`,
  staleness-bound remark `:19-25`, three-intervals fail-closed `:28-30`, `[Range(5, 3600)]` `:33`,
  `CacheSeconds = 30` `:34`, `DataSourceName = "Default"` `:42`.*
- *Handler bases (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/`):
  `TwoFactor/ConfirmTwoFactorEnrollmentHandlerBase.cs:39`, `TwoFactor/DisableTwoFactorHandlerBase.cs:36`,
  `TwoFactor/RegenerateRecoveryCodesHandlerBase.cs:36`,
  `EmailConfirmation/SendEmailConfirmationHandlerBase.cs:64`,
  `EmailConfirmation/ConfirmEmailHandlerBase.cs:63` (mailbox-not-account remark `:27-42`).*
- *DI (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`): no
  `ITwoFactorStore` remark `:33-36`; arms-the-challenge-through-`AuthenticationValidators` remark
  `:39-47`; `AddTwoFactorAuthentication` `:49`; `AddLegalAcceptance` `:150` (no-service remark
  `:139-141`, validators remark `:144-147`, no `ValidateOnStart` `:152-154`, `Legal` bind `:155-156`);
  `AddStoredPermissionGrants` `:185-232` (call-after remark `:171-174`, maps-the-table remark
  `:177-182`, model contributor `TryAddEnumerable` `:192-194`, one-instance cache `:198-204`,
  `PermissionRoleEditUnit` `:207`, `IRoleAdministrationService` `:208`, refresh service `:212-213`,
  `TryDecorateWith` `:218`, fallback `:215-229`).*
- *Model contributor: `PermissionGrantModelContributor`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/PermissionGrantModelBuilderExtensions.cs:84`,
  registration-is-the-opt-in remark `:74-82`, `AppliesTo` on `DataSourceName` `:90-91`, `Configure`
  applying `ApplyPermissionGrantConfiguration` `:94-95`); `ApplicationDbContext`
  (`.../Persistence/DbContexts/ApplicationDbContext.Model.cs`): relational-only contributor filter
  `:61-68` (`:64-67`), `ApplyModelContributors` `:189-195` (loop `:191`).*
- *`StoredPermissionRoleAdministrationService`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/Administration/StoredPermissionRoleAdministrationService.cs`):
  framework-owned remark `:17-22`, two-of-three refusals remark `:25-32`, privilege-ceiling remark
  `:33-39`, diff remark `:41-45`, one-edit-per-role remark `:47-52`, class `:62`;
  `SetStoredPermissionsAsync` `:133` (`callerHoldsPermission` `:136`, canonical role `:147-150`,
  `reachedWrites` remark `:152-155`, edit unit `:158-164`, conditional invalidation `:166-171`);
  `ApplySetAsync` `:183` (existence check `:193-197`, shared-transaction comment `:210`, writes
  `:212-231`); `RefuseSet` `:248` (ManageRoles `:256-263`, comment `:254-255`; unknown `:265-277`;
  ceiling `:279-289`); `PrivilegeCeilingCode` `:349`. `PermissionRoleEditUnit`
  (`.../Auth/Administration/PermissionRoleEditUnit.cs`): one-transaction remark `:10-13`, class `:22`,
  `RoleBusyCode` `:25`, five-second `LockWait` `:31`, 409 conflict `:54-60`.*
- *`RolesAdminControllerBase`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/RolesAdminControllerBase.cs`):
  implement-only-to-change remark `:32-35`, privilege-ceiling remark `:59-65`,
  `[HasPermission(AdministrationPermissions.ManageRoles)]` `:69`, declaration `:70`; reads `:85`,
  `catalog` `:107` (literal-precedence remark `:101-104`), `{role}` `:125`; write `:146`.*
- *`UsersAdminControllerBase`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/UsersAdminControllerBase.cs`):
  summary with the roster sentence `:21-23`, privilege-ceiling remark `:48-56`, enrolled-role remark
  `:57-63`, `[HasPermission(AdministrationPermissions.ManageUsers)]` `:67`, declaration `:68`;
  `GET {userId}` `:80`, `GET {userId}/sessions` `:101`, `GET {userId}/sign-ins` `:125`,
  `POST {userId}/view-as` `:160` with `[HasPermission(AdministrationPermissions.ViewAsUsers)]` `:161`,
  `POST {userId}/lock` `:224`, `POST {userId}/unlock` `:257`, `PUT {userId}/roles` `:291`.*
- *Terms of Service acceptance (MMCA.Common 1.223.0, `MMCA.Common/CHANGELOG.md:2491`, entry `:2495`):
  `LegalAcceptanceOptions`, `ILegalAcceptingUser`, `LegalAcceptancePolicy`,
  `LegalAcceptanceControllerBase` and `TermsAcceptanceGate` anchors as cited in the body, confirmed by
  this run's audit, unchanged.*
- *Password reset: ADR-091 (`Website/docs-src/adr/091-cache-backed-password-reset.md`), the
  signed-payload option `:37-39`, single use ruling it out `:174`, cache eviction `:179`;
  `PasswordResetTokenService` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordResetTokenService.cs`):
  summary `:12-27`, class `:34`, `ICacheService` `:35`, `ICounterStore` `:36`, `TokenByteLength` `:41`,
  `RedeemLockWait` 5 s `:45`, keys `:55-57`, request count `:69-72`, encode `:86`, hash and TTL
  `:87-95`, lock `:108-113`, lock-fail `:114-117`, `FixedTimeEquals` `:151`, consume and counter reset
  `:157-160`, attempt cap `:170-185`; `EmailConfirmationTokenService`
  (`.../Infrastructure/Auth/EmailConfirmationTokenService.cs`): prefix remark `:28-31`, no-lock remark
  `:33-35`, class `:42`, shared-store read `:123`; `PasswordResetAuthControllerBase`
  (`.../API/Controllers/PasswordResetAuthControllerBase.cs`) class `:45`, `forgot-password` `:80-83`,
  `reset-password` `:104-107`; `PasswordResetSettings` and `ResetPasswordHandlerBase` anchors as cited
  in the body, confirmed by this run's audit, unchanged.*
- *Passkeys: ADR-139 (`Website/docs-src/adr/139-passkeys-webauthn-opt-in-sign-in.md`), the
  native-dependency force `:42-44`, signature counter `:111-116`, registration step-up `:127-137`, why
  not token age or `mfa` `:209-211`, ADC production off `:224-235`, relying-party-id wait and Store and
  Helpdesk off `:252-255`; `PasskeysServiceCollectionExtensions.AddPasskeys`
  (`MMCA.Common/Source/Core/MMCA.Common.Passkeys/PasskeysServiceCollectionExtensions.cs:37`, nothing-on
  remark `:23-26`, turning-on remark `:29-34`, settings bind and validation `:41-44`,
  `IPasskeyCeremony` to `Fido2PasskeyCeremony` `:47`, `IPasskeyService` `:51-52`), confirmed by this
  run's audit; `IPasskeyCeremony`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Passkeys/IPasskeyCeremony.cs:19`);
  `PasskeySettings.Enabled` (`.../Auth/Passkeys/PasskeySettings.cs:25`); `PasskeyStepUp`
  (`.../Auth/Passkeys/PasskeyStepUp.cs`, scope remark naming passkey deletion and two-factor
  enrollment `:6-9`, `MaxSignInAge` 10 minutes `:23`, `IsSatisfiedBy` `:32-36`);
  `PasskeysControllerBase`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Passkeys/PasskeysControllerBase.cs`,
  enabled check `:53-54`, `NotFound()` `:71-73`, step-up checks `:81`, `:132`, `:225`); ADC
  `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:174` (`AddPasskeys`) and
  `appsettings.json:130-131` (`Passkeys:Enabled` false).*
- *Pages: `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/ConfirmEmail.razor:1-3`;
  `.../Pages/Auth/TwoFactor/TwoFactorAccount.razor:1` (`@page "/profile/two-factor"`).*
- *Consumer adoption, re-read this run. ADC
  `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:161` (`AddEmailConfirmation`),
  `:168` (`AddSignInLinks`), `:174` (`AddPasskeys`), `:195` (`AddLegalAcceptance`), `:233`
  (`AddStoredPermissionGrants`); a Grep of `MMCA.ADC/Source` (`*.cs`) for
  `AddTwoFactorAuthentication|: ITwoFactorStore|AddTwoFactorUI` returned no match. Store
  `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:90` (`AddEmailConfirmation`),
  `:94-96` (opt-in-per-account comment, `RequiredForRoles` empty), `:97`
  (`AddTwoFactorAuthentication`), `:112` (`AddStoredPermissionGrants`); Store
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/DependencyInjection.cs:42`
  (`AuthenticationValidators`) and `:55` (`ITwoFactorStore`), `.../Users/UserTwoFactorStore.cs:26`;
  `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:65` (`AddTwoFactorUI`); ADC
  `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs:38` (interfaces `:39`,
  `IEmailConfirmableUser` and `ILegalAcceptingUser`); Store
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Users/User.cs:30` (`IEmailConfirmableUser`,
  `ITwoFactorUserState`); controller subclasses ADC `UsersAdminController.cs:27`, Store
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/AdminUsersController.cs:37`,
  and (audit-confirmed) ADC `AdminRolesController.cs:36`, `LegalAcceptanceController.cs:24`, Store
  `AdminRolesController.cs:35`; ADC
  `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/IdentityUIModule.cs:49`
  (`LayoutComponentTypes = [typeof(TermsAcceptanceGate)]`).*
- *Rubric: section 11 Security criteria (`Website/docs-src/governance/ArchitectureEvaluationCriteria.md:353-376`);
  MMCA.Common's section 11 row at Weight 3 / Maturity 4 / Implementation 8
  (`Website/docs-src/governance/common-ArchitectureScorecard.md:75`, column header `:63`). Group G08
  (`Website/docs-src/onboarding/00-group-taxonomy.md:63`, section from `:644`), inventorying
  `IEmailConfirmationTokenService` (`:834`), `ILegalAcceptingUser` (`:836`), `IPasskeyCeremony`
  (`:840`), `IPasswordResetTokenService` (`:845`), `ITwoFactorAuthenticator` (`:849`),
  `LegalAcceptancePolicy` (`:857`), `PasswordResetTokenService` (`:910`), `Fido2PasskeyCeremony`
  (`:925`), `PasskeysServiceCollectionExtensions` (`:931`), `StoredPermissionRoleAdministrationService`
  (`:935`), `PasskeysControllerBase` (`:1196`), `LegalAcceptanceControllerBase` (`:1208`),
  `PasswordResetAuthControllerBase` (`:1211`), `ResetPasswordHandlerBase` (`:1404`) and
  `TermsAcceptanceGate` (`:1758`); `PermissionGrantModelContributor` is inventoried at `:606`, ahead of
  the G08 section.*

- Full series index: https://ivanball.github.io/writing.html
