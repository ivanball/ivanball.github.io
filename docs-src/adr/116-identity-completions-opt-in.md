# ADR-116: Identity Completions Ship as Opt-In Base Classes, Not as Framework Features

## Status
Accepted (2026-09-09; revised 2026-09-19: item 10 now scopes the "no `@page` directive" claim to what
this decision ships, because `MMCA.Common.UI` itself ships 14 of them across 13 components in the
credential, notification and shell pages, and it now names `UserAdminList<TUser>` as the third
routeless administration component). Revised 2026-10-01 (item 10 now records that `MMCA.Common.UI`
ships the email confirmation page; see Revision below). Revised 2026-10-06: item 13 records versioned
Terms of Service acceptance as a fifth opt-in completion of the same shape (see Revision below).
Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: anchors refreshed after the v1.250.0 release.
Revised 2026-10-26: anchors refreshed after the v1.261.0 release.
Revised 2026-10-28: anchors refreshed after the v1.265.1 release.
Revised 2026-11-02: item 14 records sign-in links as a sixth opt-in completion of the same shape
(see Revision below).
Revised 2026-11-04: the stored-grant cache interval defaults to 30 seconds as of MMCA.Common 1.277.0
(see Revision below).
Revised 2026-11-08: passkeys ([ADR-139](139-passkeys-webauthn-opt-in-sign-in.md)) and machine clients
([ADR-140](140-machine-clients-oauth-client-credentials.md)) are further identity opt-ins of this
shape (see Revision below).
Revised 2026-11-23: `MMCA.Common.UI` now ships an opt-in two-factor account page at
`/profile/two-factor` (adopted by MMCA.Store only), a registered two-factor authenticator reaches
sign-in without a constructor argument, and anchors are refreshed (see Revision below).
Amended (2026-11-24): `Otp.NET` is replaced by an internal RFC 6238 TOTP and RFC 4648 Base32 in
`MMCA.Common.Infrastructure` (MMCA.Common 1.318.0), with identical codes and window, so Decision 9
no longer adds a package. See Amendment (2026-11-24) at the end.
Revised 2026-11-30 (v1.324.0): `IRequiresMfa` and the step-up branch of `AuthorizationGate` are
removed, since nothing adopted them; the `mfa` claim and `HasMultiFactor()` stay, read by the API and UI
(see Revision below).
Revised 2026-12-03 (v1.331.0): a stored role edit runs under a privilege ceiling on the permissions it
ADDS, refused with 403 `UserAdministration.PrivilegeCeiling`, the users-admin code; see item 11 and the
Revision (2026-12-03).
Revised 2026-12-04 (v1.332.0): confirming an unconfirmed account that holds a password needs proof of
the account as well as the mailbox, and an external sign-in confirms or links an account only on a
provider-verified email; see item 10 and the Revision (2026-12-04).
Revised 2026-12-06: the stored-grant table is now mapped through a model contributor (ADR-148) rather
than a marker the context resolves, a sign-in link send now queues an internal command and sends from
the processor, and anchors are refreshed (see Revision below).
Revised 2026-12-08: anchors refreshed after `AuthenticationServiceBase` was split into partial class
files (see Revision below).
Revised 2026-12-18: consumers no longer allowlist `EFPermissionGrantStore` for the soft-delete rule, the
confirmation token contract adds `ValidateAsync`, the two-factor call requires the app's store, item 9
is marked superseded, and anchors are refreshed (see Revision below).
Revised 2026-12-24 (MMCA.Common v1.353.0): the rules on who may lock or re-role an account run in the
user-administration service instead of the controller, and the `mfa` claim reaches the token through an
`AccessTokenContext`; see Revision (2026-12-24).
Revised 2026-12-24 (MMCA.Common v1.354.0): the challenge also covers an outside sign-in, which asks for the code
instead of refusing the account; see Revision (2026-12-24): outside sign-ins.
Revised 2026-12-28 (MMCA.Common v1.359.0): item 15 records that staff can remove the second factor of a person who
lost it, through a service the app registers.
Revised 2027-01-01: `AddApplication` registers the `AuthenticationValidators` bundle, redeeming a sign-in
link removes the password of an unconfirmed account, a role edit records each permission it removes and
refuses a blank name, MMCA.ADC re-issues an invitation whose email never went out, and the no-change
promise to a consumer that adopts nothing is scoped to run-time behaviour (see Revision below).
Layers stored permission grants over
[ADR-020](020-permission-based-authorization.md)'s compiled registry and extends the shared sign-in
workflow of [ADR-050](050-jwt-refresh-token-rotation.md) with optional collaborators.

## Context
The framework already owns the hard, uniform parts of identity. `AuthenticationServiceBase<TUser>`
carries login, registration, refresh-token rotation with reuse detection and revocation
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`, a partial
class whose workflows sit in its `.Login.cs`, `.Registration.cs`, `.Sessions.cs`, `.SignInGates.cs` and `.AlternateSignIn.cs` files), the apps
subclass it and supply hooks for the pieces that are genuinely theirs (their `User` factory, their
claim set, their lookups). Password reset ships the same way: a cache-backed, hashed-at-rest,
single-use token service
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordResetTokenService.cs`, [ADR-091](091-cache-backed-password-reset.md)) plus two handler bases the apps derive from.
Authorization is a compiled role-to-permission map behind `IPermissionRegistry`
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Permissions/IPermissionRegistry.cs`, [ADR-020](020-permission-based-authorization.md)), consulted by the CQRS authorization decorators and
by the `[HasPermission]` policy handler.

Four things that a production identity module needs were still missing, and every consumer either
lived without them or would have written its own: a second authentication factor, email
confirmation, permission grants an operator can edit without a deploy, and a user and role
administration API.

The obvious way to add them is as framework features: a concrete `TwoFactorService` with its own
tables, a confirmation flow with its own pages, an admin area. That shape is wrong for this
framework for three reasons the existing code already demonstrates.

**The user row is the app's, not the framework's.** Store's `User`
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Users/User.cs`) and ADC's differ in
their role model, their profile fields, their linked aggregates and their invariants. Every existing
identity hoist reaches the app's aggregate through a narrow contract (`IAuthUser`,
`IPasswordChangeableUser`, `IErasableUser`) precisely because a framework-owned user table would
either be too thin to use or force fields an app has no column for.

**Sign-in is a chain no consumer can afford to have changed under it.** ADC and Store both run their
production sign-in through the shared base. A new mandatory step in that chain is a behaviour change
in a deployed system, and the framework's own history says so: the 1.188.0 release needed an
`UPGRADING.md` section with eight items (`MMCA.Common/UPGRADING.md`), one of which (the fallback
authorization policy, item 1) broke unannotated endpoints.

**Pages are where apps diverge most.** The framework ships credential pages in `MMCA.Common.UI`, and
their existence is already the exception rather than the rule. A two-factor enrollment page has to
render a QR code, present recovery codes once, and fit an app's layout and copy, so a shared page
cannot be imposed on every host: the one shared two-factor page (item 10) is opt-in and routes only
in a host that registers it.

## Decision
**The four identity completions ship as opt-in extension points: contracts and abstract bases in
Application, implementations in Infrastructure behind their own `Add*` calls, and OPTIONAL
collaborators (an optional constructor argument, or the `AuthenticationValidators` parameter object)
where the shared sign-in workflow has to learn a new step. A consumer that adopts none of them
observes no change in behaviour at run time. Pages stay in the consumers by default; the shared ones are opt-in, and
the two-factor page, adopted by one consumer so far, routes only behind its own registration
(item 10).**

1. **Two-factor is a contract plus a challenge, not a feature.** `ITwoFactorService`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/TwoFactor/ITwoFactorService.cs`) is
   stateless cryptography: secrets, provisioning URIs, code verification inside a configured skew
   window, and recovery codes returned as a `RecoveryCodeSet` of plaintext plus hashes.
   `ITwoFactorStore` (`.../Auth/TwoFactor/ITwoFactorStore.cs`) is the persistence the consumer
   implements over its own `User`, which exposes `ITwoFactorUserState`
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/ITwoFactorUserState.cs`). The framework ships
   no user table and no migration for this.

2. **The sign-in hook is optional, and a host that registers no authenticator is unchanged.**
   `AuthenticationServiceBase` gained `ITwoFactorAuthenticator? twoFactor = null` and
   `IOptions<EmailConfirmationSettings>? emailConfirmationSettings = null`
   (`.../Auth/AuthenticationServiceBase.cs`), the optional trailing-parameter shape
   `ChangePasswordHandlerBase` uses for its `TimeProvider? timeProvider = null`
   (`.../Users/UseCases/ChangePassword/ChangePasswordHandlerBase.cs`). While that argument is null,
   `ChallengeSecondFactorAsync` (`.../Auth/AuthenticationServiceBase.SignInGates.cs`) takes the
   authenticator from `AuthenticationValidators.TwoFactor`. `AddApplication` registers `AuthenticationValidators` by
   type with `TryAddScoped`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`), so a consumer needs no
   registration of its own, and the container fills `TwoFactor` only when an `ITwoFactorAuthenticator`
   is registered (`.../Auth/AuthenticationValidators.cs`). A host that registers a bundle it builds
   itself before `AddApplication` keeps that one, and its `TwoFactor` is null unless the host passes the
   authenticator. With neither it answers `NotEnrolled`
   outright (`AuthenticationServiceBase.SignInGates.cs`), so an unadopted consumer pays not even a query. Because both
   constructor arguments are optional, a subclass that passes neither compiles; the abstract members of
   the base are a separate matter (see the Trade-offs).

   The challenge covers both ways in that can carry a code. A password sign-in runs it in `LoginAsync`, an outside
   sign-in ([ADR-036](036-external-oauth-login.md)) in `IssueTokensAsync`
   (`.../Auth/AuthenticationServiceBase.Sessions.cs`), and both check the same lockout first and count a
   wrong code against the account (`AuthenticationServiceBase.SignInGates.cs`). An app's
   `ExternalLoginAsync` passes the code it receives to `IssueTokensAsync` and never answers the factor itself.

3. **The step-up assertion is a claim, and presence is the whole test.** A verified challenge stamps
   the `amr`-style `mfa` claim (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/AuthClaimTypes.cs`)
   with the method that satisfied it (the passkey method belongs to
   [ADR-139](139-passkeys-webauthn-opt-in-sign-in.md)), the way `sid` gets there: the base passes the
   method to the app's `CreateAccessToken` hook in an `AccessTokenContext`
   (`.../Auth/Sessions/AccessTokenContext.cs`), and `MintAccessToken`
   (`.../Auth/AuthenticationServiceBase.Sessions.cs`), which the hook returns, adds `sid`
   (`AccessTokenContext.cs`), `mfa` and the `auth_time` claim of ADR-139 to the
   app's own claims ([ADR-097](097-multi-device-refresh-sessions.md)). `IRequiresMfa`
   (`.../UseCases/Markers/IRequiresMfa.cs`) is checked by the decorators through the shared
   `AuthorizationGate` (`.../UseCases/Decorators/AuthorizationGate.cs`), which reads the claim via
   `ClaimsPrincipalExtensions.HasMultiFactor`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`) rather than
   widening `ICurrentUserService`. Absence denies; there is no "this account has no second factor so
   let it through" branch. (**Superseded in part by the Revision (2026-11-30)**: `IRequiresMfa` and the
   decorator step-up branch are removed; the claim is stamped as described and read through
   `HasMultiFactor()` by the API and UI.)

4. **Email confirmation reuses the password-reset design and gates nothing by default.**
   `IEmailConfirmationTokenService`
   (`.../Auth/EmailConfirmation/IEmailConfirmationTokenService.cs`) mirrors
   `IPasswordResetTokenService` (`IssueAsync` and `ValidateAndConsumeAsync`) and adds `ValidateAsync`, which checks a token without consuming it so the account-proof flow of the Revision
   (2026-12-04) can ask for a password and post again. The implementation
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/EmailConfirmationTokenService.cs`)
   mirrors its record shape, hashing, attempt cap and throttle, under its own `emailconfirm:` key
   prefix so issuing a confirmation link cannot invalidate an outstanding reset link.
   `RequireConfirmedEmail` defaults to false
   (`.../Auth/EmailConfirmation/EmailConfirmationSettings.cs`, under the
   `Authentication:EmailConfirmation` section), because turning it on locks out every
   existing account whose address was never confirmed. The existing `IEmailSender` is reused; no
   mail abstraction ships with this.

5. **Stored grants union with the compiled registry and can never deny.** `PermissionGrant`
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/PermissionGrant.cs`) is a flat `(Role, Permission)` row
   with no soft-delete flag (`PermissionGrant.cs`). The DI call is the whole opt-in:
   `AddStoredPermissionGrants(configuration)` registers the internal `PermissionGrantModelContributor`, an
   `IModelContributor` in the sense of [ADR-148](148-model-contributors-for-optional-framework-tables.md)
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`, type at
   `.../Infrastructure/Persistence/Auth/PermissionGrantModelBuilderExtensions.cs`), whose `AppliesTo` matches
   the physical source named by `Authentication:PermissionGrants:DataSourceName` ordinally
   (`PermissionGrantModelBuilderExtensions.cs`). `ApplicationDbContext` resolves the registered contributors,
   keeps the ones that apply to this context instance's source, and maps their tables
   (`.../Persistence/DbContexts/ApplicationDbContext.Model.cs`, the field is documented at
   `ApplicationDbContext.cs`). That happens on relational engines only (`ApplicationDbContext.Model.cs`), and
   the applying contributor types join the model cache key (`ApplicationDbContext.cs`). No consumer calls the
   model-builder extension by hand, a host that never opts in keeps a byte-identical model, and the other
   databases in an opted-in host stay unchanged because one database owns the rows (the refresh-session
   precedent). `LayeredPermissionRegistry` (`.../Auth/Permissions/LayeredPermissionRegistry.cs`) decorates
   whatever `IPermissionRegistry` the host already registered and adds the stored set to the compiled one.
   There is no deny row: a stored edit can only widen a role, so the effective permission set never depends on
   evaluation order and a data change can never disable an endpoint the code guarantees.

6. **The authorization read stays synchronous, so the cache is part of the contract.**
   `IPermissionRegistry.HasPermission` is synchronous and sits on the hot path of every gated request.
   Rather than block on I/O there, the grants are held as a per-role `IMemoryCache` snapshot behind
   `IPermissionGrantCache` (`.../Auth/Permissions/IPermissionGrantCache.cs`), rebuilt by a hosted
   service on `Authentication:PermissionGrants:CacheSeconds`
   (`.../Auth/Permissions/PermissionGrantSettings.cs`, default 30 seconds) and immediately by
   `IPermissionGrantCacheInvalidator` (`.../Auth/Permissions/IPermissionGrantCache.cs`) after an
   edit. A cold cache grants nothing, which is the safe direction, and the compiled layer answers
   from the first request either way.

7. **The administration API is two controller bases over two services, one of which ships filled in.**
   `UsersAdminControllerBase<TUserDto>`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/UsersAdminControllerBase.cs`)
   takes a consumer-implemented `IUserAdministrationService<TUserDto>`
   (`.../Auth/Administration/IUserAdministrationService.cs`), because only the app knows its user
   table. Who may act on whom is decided in that service, not in the controller: `SetLockedAsync` and
   `SetRolesAsync` take the acting principal first, and the shared
   `UserAdministrationServiceBase` applies `UserAdministrationRules`
   (`.../Auth/Administration/UserAdministrationRules.cs`). Nobody acts on their own account, nobody gives a role that carries a permission they do not hold, or touches an account with
   such a role, and a role that needs a second factor goes only to an enrolled account. The
   controller hands the caller over and maps the refusals. A service written without that base calls
   the rules itself. `RolesAdminControllerBase` takes `IRoleAdministrationService`
   (`.../Auth/Administration/IRoleAdministrationService.cs`), which the framework CAN implement in
   full because both halves are framework-owned, so `AddStoredPermissionGrants` registers a default.
   Both bases are gated on capabilities, not role names
   (`.../Controllers/Administration/UsersAdminControllerBase.cs`, `.../Controllers/Administration/RolesAdminControllerBase.cs`), against
   `AdministrationPermissions.ManageUsers` / `ManageRoles`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Permissions/AdministrationPermissions.cs`). The roles base serves three reads and one write, the third read being the catalog an editor
   draws from: `GetCatalogAsync` on the literal route `catalog`, which takes precedence over the
   `{role}` template so no role named "catalog" can shadow it
   (`.../Controllers/Administration/RolesAdminControllerBase.cs`), returning
   `PermissionCatalogResponse`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Responses/PermissionCatalogResponse.cs`) over
   `IRoleAdministrationService.GetCatalogAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Administration/IRoleAdministrationService.cs`).
   A consumer routes its subclass at `Admin/Roles`, so the catalog read is `GET Admin/Roles/catalog`.

8. **Three separate DI calls, none of them in `AddInfrastructure`.**
   `AddTwoFactorAuthentication(config)`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`),
   `AddEmailConfirmation(config)` and `AddStoredPermissionGrants(config)` are opted
   into one at a time. The two-factor call comes with a requirement: once it is made, the host must
   register its own `ITwoFactorStore`, because the `ITwoFactorAuthenticator` the call registers
   cannot be built without it (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TwoFactor/TwoFactorAuthenticator.cs`).
   The base picks the authenticator up through a container-built `AuthenticationValidators` with no
   change to the app's constructor (`DependencyInjection.Auth.cs`; item 2). Registering email
   confirmation is still not the same as changing behaviour: email confirmation only
   gates sign-in once `RequireConfirmedEmail` is set AND the app's `User` implements
   `IEmailConfirmableUser`
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IEmailConfirmableUser.cs`).

9. **One new package, in Infrastructure only.** (**Superseded by the Amendment (2026-11-24)**: no
   MMCA.Common project references `Otp.NET`; `TotpTwoFactorService`, at
   `.../Auth/TwoFactor/TotpTwoFactorService.cs`, runs on the internal `Totp` and `Base32` types.
   MMCA.Store keeps the package in two test projects only, as an independent code generator
   (`MMCA.Store/Directory.Packages.props`). The original decision follows.)
   `Otp.NET` (MIT, netstandard2.0, no transitive graph)
   supplies the RFC 6238 grammar and the Base32 alphabet, which the BCL has no primitive for. It is
   referenced by `MMCA.Common.Infrastructure` alone
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/MMCA.Common.Infrastructure.csproj`, used by
   `.../Auth/TwoFactor/TotpTwoFactorService.cs`); Application, Domain and Shared stay
   dependency-free, matching the `Cronos` precedent.

10. **Pages stay with the consumers apart from three; the administration surface ships as routeless
    components.** Three pages of this decision ship in `MMCA.Common.UI`. The email confirmation
    landing page is anonymous at `/confirm-email`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/ConfirmEmail.razor`). The
    sign-in link page of item 14 is at `/auth/sign-in-link`
    (`.../Pages/Auth/SignInLinks/SignInLink.razor`). The two-factor account page is at
    `/profile/two-factor` (`.../Pages/Auth/TwoFactor/TwoFactorAccount.razor`): the status, set-up
    with a QR code and a text key, recovery codes shown once, new recovery codes, and turning it off
    (`TwoFactorAccount.razor.cs`). It is routable only in a host that calls `AddTwoFactorUI()`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/TwoFactor/DependencyInjection.cs`), and
    MMCA.Store is the one consumer that does
    (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`, `.../MMCA.Store.UI.Web.Client/Program.cs`, `.../MMCA.Store.UI/MauiProgram.cs`); MMCA.ADC and
    MMCA.Helpdesk do not. (The package also ships routable pages outside this decision: the
    credential and notification screens of the Context above and the `Home`, `Forbidden` and `NotFound` shell pages. With the three above that is 16 `@page` directives across 15 components, from `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/Login.razor` to
    `.../Pages/Notifications/NotificationInbox.razor`.)
    `RoleAdminList`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Administration/RoleAdminList.razor.cs`),
    `RoleAdminEdit` (`.../Pages/Administration/RoleAdminEdit.razor.cs`) and `UserAdminList<TUser>`
    (`.../Pages/Administration/UserAdminList.razor.cs`) are components the app routes, authorizes
    and links for itself (`RoleAdminList.razor.cs`). They were promoted under the rule the
    framework already applies to shared components, two consumers wanting the same one. The two role
    components are non-generic because roles and permissions are strings the framework already owns,
    so there is no app DTO to name
    (`.../Presentation/MMCA.Common.UI/DependencyInjection.cs`); the roster is generic instead,
    over an app-owned DTO that only has to implement `IUserAdminDTO`
    (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Administration/IUserAdminDTO.cs`), which is
    the one place a routeless component still names app shape. The role pair talks to the controller
    base through `IRoleAdminUIService`
    (`.../UI/Services/Administration/IRoleAdminUIService.cs`) and its typed-client implementation
    `RoleAdminService` (`.../UI/Services/Administration/RoleAdminService.cs`), registered by
    `AddRoleAdministrationUI()` (`.../UI/DependencyInjection.cs`); the roster registers through
    `AddUserAdministrationUI<TUserDto>()` (`.../UI/DependencyInjection.cs`). An app that serves no
    role-administration endpoints registers nothing and renders neither role component, and an app
    that serves no `Admin/Users` endpoints never renders the roster.

11. **The editor draws a closed catalog, and the surface cannot be locked out from inside it.**
    `IPermissionCatalog`
    (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Permissions/IPermissionCatalog.cs`) is the
    compiled universe an administration screen may offer: every role the registry grants something to
    and every permission its code can grant, both sorted ordinally. It is implemented explicitly by
    `PermissionRegistry`
    (`.../Shared/Auth/Permissions/PermissionRegistry.cs`), so the same frozen map
    answers both questions while the hot authorization path keeps a registry that deliberately cannot
    enumerate; `AddPermissions` registers the one instance under both contracts
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/AuthorizationExtensions.cs`),
    and an unconfigured host falls back to `UnconfiguredPermissionRegistry`
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/UnconfiguredPermissionRegistry.cs`, registered at `.../Application/DependencyInjection.cs`). `SetStoredPermissionsAsync` refuses
    two things against that list
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/Administration/StoredPermissionRoleAdministrationService.cs`): `AdministrationPermissions.ManageRoles`, outright, because granting the key to this
    surface from a row would make access to role administration a matter of data and deleting the row
    would lock every operator out of the screen that could restore it; and any permission outside the
    catalog, because a stored row no endpoint checks is a typo rather than a silently inert grant.
    Before either check, a blank permission name is refused with
    `SetRolePermissions.PermissionName.Required`.
    It also applies a privilege ceiling, the rule the users-admin surface already follows: no operator
    grants more than they hold. `SetStoredPermissionsAsync(role, permissions, callerHoldsPermission,
    changedBy, ct)` takes the ceiling as a predicate
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Administration/IRoleAdministrationService.cs`, contract), and every permission the set ADDS, the submitted set minus the stored one
    read under the role's edit lock inside the same transaction, must pass it, or the set is refused
    with 403 `UserAdministration.PrivilegeCeiling` and the refusal names no permission
    (`StoredPermissionRoleAdministrationService.cs`, code, rule). The check
    covers additions only, because the request replaces the whole stored list: a full-set check would
    stop an operator from keeping or removing a permission they do not hold. `RolesAdminControllerBase`
    supplies the predicate from the caller's principal, evaluated exactly as
    `PermissionAuthorizationHandler.Holds` evaluates a permission check, and supplies none only on a
    host with no `IPermissionRegistry`
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/RolesAdminControllerBase.cs`, documented). A `null` predicate applies no ceiling, which is for a trusted
    caller with no principal such as a seeder.
    A removed row takes its own grant stamps with it, so each permission the edit REMOVES is logged, and
    on a host with the audit trail on ([ADR-075](075-audit-trail.md)) it is also recorded there, with the
    signed-in operator, in the transaction of the edit (`PermissionRoleEditUnit.RecordRemovalAsync`,
    `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/Administration/PermissionRoleEditUnit.cs`).

12. **The token carries the permissions, so a service that never sees the grants still honours them.**
    `TokenService` takes the host's `IPermissionRegistry`
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs`) and emits one
    `AuthClaimTypes.Permission` claim (`permission`, `MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/AuthClaimTypes.cs`) per permission granted to
    the token's role, ordinally ordered and de-duplicated against claims the caller already supplied
    (`TokenService.cs`); because the registry it resolves is the layered one, stored grants are
    baked in alongside the compiled ones. Both authorization paths accept that claim: the CQRS
    `AuthorizationGate` passes a request whose permission the registry grants to the caller's roles OR
    that the principal carries as a claim
    (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/AuthorizationGate.cs`, through `ClaimsPrincipalExtensions.HoldsPermission`, which composes the registry check with
    `HasPermissionClaim`, `.../Shared/Auth/ClaimsPrincipalExtensions.cs`), and the
    UI gates a navigation entry on `NavItem.RequiredPermission`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/NavItem.cs`, `.../UI/Layout/NavMenu.razor.cs`). The deployment consequence is a design rule, not framework
    code: where modules run as separate services, the host that mints tokens (the Identity service)
    registers every module's compiled grants so a token carries the full permission set, and the
    stored grants live only in that host, reaching the other services through the claims alone.
    Consumers therefore declare each module's role-to-permission grants in that module's Shared
    project and register them in both the module's own host and the Identity host. A permission change
    takes effect on the next sign-in, exactly like a role change.

13. **Versioned Terms of Service acceptance is a fifth completion of the same shape.**
    `AddLegalAcceptance(configuration)`
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`) is a fourth
    separate DI call, like the three of item 8 called by nothing in the framework: it binds only
    `LegalAcceptanceOptions` (section `Legal`, `CurrentTermsVersion`), deliberately registers no
    `ILegalAcceptanceService`, and with no version configured changes nothing. The app's
    `User` implements `ILegalAcceptingUser`
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/ILegalAcceptingUser.cs`), the app supplies the
    service, and it routes a subclass of `LegalAcceptanceControllerBase`
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Legal/LegalAcceptanceControllerBase.cs`).
    The version is the server's: at registration the client sends only an `AcceptedTerms` flag and the
    server stamps its own configured version (`MMCA.Common/CHANGELOG.md`), a `POST` naming any
    other version is refused with `Legal.VersionNotCurrent`
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Legal/LegalAcceptancePolicy.cs`), and
    both controller answers pass through `LegalAcceptancePolicy.Normalize`, which re-derives
    the standing against the configured version so a consumer's own `IsCurrent` is never trusted. In
    the UI, `TermsAcceptanceGate`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Legal/TermsAcceptanceGate.razor.cs`)
    is a layout component the host adds itself; its dialog cannot be dismissed (no backdrop click, Escape, close on navigation or close button), so a user whose accepted version is no
    longer current re-accepts or signs out. It shipped in 1.223.0 (`MMCA.Common/CHANGELOG.md`).
    MMCA.ADC adopts it
    (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`, `.../Identity.API/Controllers/LegalAcceptanceController.cs`, `.../Identity.UI/IdentityUIModule.cs`); MMCA.Store and MMCA.Helpdesk do not.

14. **Sign-in links are a sixth completion of the same shape.** `AddSignInLinks(configuration)`
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`) is another
    separate DI call that nothing in the framework makes. It binds `SignInLinkSettings` (section
    `Authentication:SignInLinks`, `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/SignInLinks/SignInLinkSettings.cs`) and
    registers `SignInLinkTokenService` behind `ISignInLinkTokenService`
    (`.../Auth/SignInLinks/ISignInLinkTokenService.cs`). `Enabled` defaults to false, and
    registering the call issues nothing on its own: a link is sent or redeemed only once the app wires
    the handler bases and a controller AND turns `Enabled` on (`DependencyInjection.Auth.cs`).
    - **The token follows the email-confirmation design.** The service
      (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/SignInLinks/SignInLinkTokenService.cs`)
      lives over `ICacheService` under its own `signinlink:` key prefix. It keeps only the SHA-256 of
      the token, so the token is hashed at rest, and redeeming consumes it, so it is single use. It
      enforces a per-address request throttle and a validation-attempt cap.
    - **One active token per address AND purpose.** A token is keyed by address, not by account
      (`ISignInLinkTokenService.cs`), because an invitation goes to an address that may have no
      account yet. `SignInLinkPurpose` has two values, `SignIn` and `Invite`, each with its
      own lifetime: 15 minutes and 14 days (`SignInLinkSettings.cs`). Asking for a sign-in
      link therefore never voids an outstanding invitation. `HasOutstandingAsync`
      (`ISignInLinkTokenService.cs`) tells a caller whether a token of a purpose is still
      redeemable, so it can avoid superseding a live link. MMCA.ADC checks it before re-issuing an
      invitation, and leaves the outstanding one alone only when the shared cache also marks its email
      as delivered: an invitation whose email never went out is issued again, since nobody holds that
      link (`TicketInvitationReissuer.ReissueAsync`,
      `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/SendSignInLink/TicketInvitationReissuer.cs`).
    - **The token rides in the URL fragment.** `SignInLinkSettings.ComposeLink` puts the
      address and the token after the `#`, for the reason `ForgotPasswordHandlerBase.ComposeResetLink`
      documents (`SignInLinkSettings.cs`). A fragment never reaches a server, so the token
      stays out of logs and `Referer` headers, and a mail scanner that prefetches the link with a GET
      never sees it.
    - **Redemption waits for an explicit tap.** The `/auth/sign-in-link` page
      (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/SignInLinks/SignInLink.razor`)
      reads the fragment and redeems only on a tap of Continue
      (`.../Pages/Auth/SignInLinks/SignInLink.razor.cs`), so a scanner that renders the page with
      script enabled still cannot spend the token. It shows a Terms and Privacy consent line when the
      host publishes a Terms URL. After a redeem it lands on
      `SignInSettings.SignInLinkLandingPath`
      (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Settings/SignInSettings.cs`).
      `SignInSettings.OfferSignInLink` (default false) adds "Email me a sign-in link" to the
      sign-in page.
    - **Send answers the same for every address and never creates an account.** `SendSignInLinkHandlerBase`
      (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/SignInLinks/SendSignInLinkHandlerBase.cs`)
      answers the same for every address. A disabled feature answers success; otherwise the inline call only
      writes one internal-command queue row and answers success, failing only when the row cannot be queued,
      which does not depend on the address. The scheduled execution resolves, issues and sends: a malformed
      address, an address with no account and a throttled request each end in success, and a send failure
      propagates to the processor, which logs and retries the row. By default an address with no account gets
      no email: that branch calls the overridable `OnNoAccountAsync` hook, a no-op unless the app overrides it
      to re-issue a pending invitation, and anything the hook throws other than a cancellation is logged and
      swallowed. The endpoint on `SignInLinkControllerBase`
      (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/SignInLinks/SignInLinkControllerBase.cs`),
      `POST sign-in-link`, therefore answers 202 to a well-formed request whether or not the address holds an
      account; besides the per-IP rate limit (429) and the `[Idempotent]` filter's 409/422, only a malformed
      payload (400) or a failure to queue the row, which goes to `HandleFailure`, answers otherwise. That
      keeps the anti-enumeration posture `ForgotPasswordHandlerBase` already has. The endpoint and its `POST
      sign-in-link/redeem` peer are anonymous and sit under the `auth-ip` limiter.
    - **Redeem spends the token first, and provisions only through a hook.** `RedeemSignInLinkHandlerBase`
      (`.../Users/UseCases/SignInLinks/RedeemSignInLinkHandlerBase.cs`) consumes the token
      (`ValidateAndConsumeAsync`) before it looks up the account, so a caller with no token learns nothing
      from how the request fails. When the address has no account, the handler creates one only if the grant
      carries a `SignInLinkProfile`, and only through the overridable `ProvisionUser` hook. The default hook
      refuses, and a plain sign-in link never carries a profile. Redeeming confirms an unconfirmed address.
      When that existing account holds a password, its refresh sessions are revoked first, then one save
      removes the password and confirms the address (`ConfirmExistingAccountAsync`), because whoever set
      the password never proved the mailbox. A `User` that does not implement `IPasswordClearableUser`
      gets the invalid-link refusal instead, and the account is left unchanged.
      `OnUserProvisionedAsync` and `OnEmailOwnershipProvedAsync` are the app's post-save hooks.
    - **A link never bypasses a second factor.** `IAuthenticationService.SignInVerifiedEmailOwnerAsync`
      (`.../Auth/IAuthenticationService.cs`) is a default member that rejects, so existing
      implementations keep compiling. `AuthenticationServiceBase` implements it
      (`.../Auth/AuthenticationServiceBase.AlternateSignIn.cs`): it refuses a service account, runs the app's sign-in gate and refuses any account whose challenge answers
      anything but `NotEnrolled`, because owning the
      mailbox does not prove the second factor.

    The same release (1.273.0, `MMCA.Common/CHANGELOG.md`) also changed the shared credential pages. A
    registration refused with `EmailAlreadyExists`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/Register.razor`) now goes
    straight to `/login`, with the address prefilled. `AuthEmailPrefill`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Navigation/AuthEmailPrefill.cs`)
    carries the address in navigation history state, never the URL, and the sign-in page passes it on
    to Forgot password the same way (`.../Pages/Auth/Login.razor.cs`). The 409 already says the
    account exists, so the hand-off reveals nothing new.

15. **Staff can remove a second factor, when the app registers the service.** A person who has lost the phone and the
    recovery codes cannot turn the factor off alone. `UsersAdminControllerBase<TUserDto>` serves
    `POST {userId}/two-factor/remove` (`RemoveTwoFactorAsync`,
    `MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/UsersAdminControllerBase.cs`), gated on
    `users:manage` like the lock, and answers 404 until the app registers an `ITwoFactorRemovalService`. The base is
    `TwoFactorRemovalServiceBase<TUser>`
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Administration/TwoFactorRemovalServiceBase.cs`).
    - **The caller says how they made sure who is asking**, in a note of 10 to 500 characters. It goes into the audit
      trail with the acting user ([ADR-075](075-audit-trail.md)). A host that keeps no trail removes nothing.
    - **The rules of the lock apply:** not one's own account, and no account that can do more than the caller
      (`UserAdministrationRules`). An account with no enrolled factor answers 409.
    - **Record, removal and sign-out are one transaction.** The email that tells the person goes out afterwards. When it
      does not, the answer says so (`TwoFactorRemovalResponse.PersonNotified`) and nothing is undone.
    - **The screen is one button**, `RemoveTwoFactorButton`
      (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Auth/RemoveTwoFactorButton.razor`).
    - **What stays:** an access token already issued works until it expires, and the note is kept as long as the audit
      trail (`AuditTrail:RetentionDays`, 90 days by default) and no longer.

    MMCA.Store registers it; in MMCA.ADC the endpoint answers 404.

## Rationale
Six shapes were considered for these four capabilities, and each rejection is what produced the
opt-in posture above:

- **Ship a framework `User` entity with two-factor and confirmation columns.** Rejected for the reason
  [ADR-032](032-password-hashing.md) rejected it for password material: the two deployed apps model
  users differently, and a framework table would either be ignored or force a migration nobody wants.
  The narrow-contract approach (`IAuthUser` and friends) is already proven across both apps.
- **Make the second factor a mandatory step in `AuthenticationServiceBase`, off by configuration.**
  Rejected: a mandatory step means the query and the code path run for every consumer, and a
  misconfiguration becomes a sign-in outage. An optional collaborator that is null makes the
  unadopted case unreachable rather than merely disabled.
- **Add a `HasMultiFactor` member to `ICurrentUserService`.** Rejected: the claim is already readable
  through the principal the interface exposes, and every implementation of that interface, including
  the hand-written test doubles, would have had to grow a member.
- **Let a stored grant deny a permission.** Rejected: a deny row makes the effective permission set
  depend on evaluation order and lets a data edit silently disable an endpoint the code guarantees.
  Removing a compiled-in capability stays a code change.
- **Load stored grants per role, on demand, inside `HasPermission`.** Rejected: the contract is
  synchronous, so this means blocking I/O on the hot path of every permission-gated request. A
  snapshot with explicit invalidation trades a bounded staleness window for no I/O at all.
- **Ship concrete administration controllers rather than bases.** Rejected for the reason
  `DataExportControllerBase` is a base: a concrete controller cannot construct the app's DTO or route
  itself into the app's URL space.

## Trade-offs
- A consumer that adopts nothing sees no behaviour change and no new configuration, but it does not
  escape every source change. The widened `AuthenticationServiceBase` constructor is source-compatible
  (the new parameters are optional). The abstract members are not: every subclass implements
  `EmailExistsAsync`, `CreateUser`, `GetDisplayNameAsync` and `CreateAccessToken`
  (`.../Auth/AuthenticationServiceBase.cs`) and `ExternalLoginAsync`
  (`.../Auth/AuthenticationServiceBase.AlternateSignIn.cs`), which MMCA.Store and MMCA.Helpdesk
  implement as a refusal. A new abstract member, or a change to the signature of one, is a compile error
  in every subclass with a mechanical fix (`MMCA.Common/UPGRADING.md`, 1.332.0 and 1.354.0 for
  `ExternalLoginAsync`, 1.353.0 for `CreateAccessToken` and `GetDisplayNameAsync`). A change to
  `IssueTokensAsync`, which is not abstract, is one only for a subclass that calls it, as MMCA.ADC's does.
- Each piece is adopted separately, and adopting one does not drag in another. Two-factor works
  without stored grants, stored grants work without the administration API, and the API works with
  the compiled registry alone.
- Every consumer that wants two-factor writes one persistence class, `ITwoFactorStore` over its own
  `User`, plus the columns behind `ITwoFactorUserState`. Serving enrollment as well takes thin
  subclasses of the shared bases: MMCA.Store, the one adopter, has a `TwoFactorControllerBase`
  subclass
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/TwoFactorController.cs`)
  and four handler subclasses (begin, confirm, disable, regenerate recovery codes). The store class
  is deliberate duplication, and it is the same trade
  the framework already made for `FindUntrackedByEmailAsync`: a framework-owned user table would cost
  more than the class it saves.
- Stored grants are per-process cached, so an edit made on one replica is live there immediately and
  reaches the others within `CacheSeconds` (default 30). Only the token-minting Identity service reads
  the stored grants; every other service trusts the permission claims in an access token for its
  whole lifetime (`AccessTokenExpirationMinutes`, default 15), so this lag adds on top of that
  lifetime before a revoke reaches every service. At 30 seconds the cost is one small query per
  Identity replica per interval. A cross-replica push would put a broker on the authorization path;
  the window it would close is a grant taking effect a few seconds late, never a revoked grant
  outliving the interval.
- `EFPermissionGrantStore` hard-deletes a revoked grant, so it joins the framework's short
  soft-delete allowlist ([ADR-005](005-soft-delete-vs-erasure.md)). The shared fitness rule carries
  that allowlist itself
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/SoftDeleteEnforcementTestsBase.cs`, merged with the repo's own list), so a consumer running it lists nothing for this type;
  `AllowedHardDeleteTypes` is for the consumer's own erasure types.
- Adopting the `PermissionGrants` table is a migration in the consumer's Identity database, as
  `RefreshSessions` was. `AddStoredPermissionGrants(configuration)` is what maps it, and only in the
  context whose physical source `Authentication:PermissionGrants:DataSourceName` names
  (through `PermissionGrantModelContributor.AppliesTo`, `.../Persistence/Auth/PermissionGrantModelBuilderExtensions.cs`, resolved at
  `.../Persistence/DbContexts/ApplicationDbContext.Model.cs`), so a host that never opts in gets no
  table in any of its databases and an opted-in host gets it in exactly one.
- A permission granted by a stored row reaches another service only through a token claim, so it lands
  on the holder's next sign-in rather than within `CacheSeconds`. That is the same latency a role
  change has always had, and it is the price of keeping the grant table in one host instead of
  replicating it.

## Revision (2026-10-01)
Item 10 said no confirmation page ships in `MMCA.Common.UI`. One now does: `ConfirmEmail.razor` carries `@page
"/confirm-email"` and `[AllowAnonymous]`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/ConfirmEmail.razor`), added by MMCA.Common #443
(1.211.0), so the package carries 14 `@page` directives across 13 components, and item 10 and Status now say
so. No two-factor enrollment page ships, and the opt-in posture of the four completions is unchanged. Item 2
named `IRefreshSessionStore` on `ChangePasswordHandlerBase` as the optional-argument precedent; that parameter
is now required (`.../Users/UseCases/ChangePassword/ChangePasswordHandlerBase.cs`), so item 2 now cites the
optional `TimeProvider`. The three `Add*` calls and the grant-model gate registration now live in
`DependencyInjection.Auth.cs`.

## Revision (2026-10-06)
- Item 13 is new: versioned Terms of Service acceptance (MMCA.Common 1.223.0) is recorded as a fifth
  opt-in completion of the same shape, with its own `AddLegalAcceptance` call, an app-implemented
  `ILegalAcceptingUser` and service, a server-owned version, and a non-dismissable re-acceptance
  dialog. MMCA.ADC adopts it; MMCA.Store and MMCA.Helpdesk do not.
- Status said `MMCA.Common.UI` ships 13 `@page` directives in the credential and notification pages,
  although the 2026-10-01 Revision above says Status had been updated. It now says 14 across 13
  components, the shell pages included, which is what item 10 already said.
- The code references in this ADR were re-checked against the source.
- Line anchors in the Context, items 2, 3, 5, 8, 9, 10, 11 and 12, and the Trade-offs were
  re-verified against current source and refreshed.

## Revision (2026-10-07)
Re-verified against current source. The decision, the five opt-in completions and their behaviour are
unchanged: `AddStoredPermissionGrants` still registers the `PermissionGrantModelGate` marker, and
`ApplicationDbContext` still maps the grant table only when that marker resolves AND the context targets the
source named by `Authentication:PermissionGrants:DataSourceName`.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The decision, the five opt-in completions and their behaviour are
unchanged: `ChangePasswordHandlerBase` still takes `TimeProvider? timeProvider = null` as its optional
trailing parameter, `ApplicationDbContext` still maps the grant table only when the `PermissionGrantModelGate`
marker resolves AND the context targets the source named by `Authentication:PermissionGrants:DataSourceName`,
and MMCA.ADC still adopts Terms of Service acceptance while MMCA.Store and MMCA.Helpdesk still do not.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision, the five opt-in completions and their behaviour are
unchanged: the two optional sign-in collaborators still default to null and an absent authenticator still
answers `NotEnrolled` without a query, `Otp.NET` is still referenced by `MMCA.Common.Infrastructure` alone,
`SetStoredPermissionsAsync` still refuses `ManageRoles` and any permission outside the catalog, and MMCA.ADC
still adopts Terms of Service acceptance.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision, the five opt-in completions and their behaviour are
unchanged: `Otp.NET` is still referenced by `MMCA.Common.Infrastructure` alone, the navigation filter still
admits an entry whose `RequiredPermission` is null or carried as a claim,
`LegalAcceptancePolicy.EnsureAcceptsCurrentVersion` still refuses a non-current version with
`Legal.VersionNotCurrent`, and MMCA.ADC still adopts Terms of Service acceptance.

1. The Status line records a 2026-09-19 revision that has no `## Revision (2026-09-19)` section
   below. The file history shows none was ever written, not that one was dropped: the 2026-09-19
   change (Website #197) edited item 10 in place and recorded the change only in the Status
   parenthetical. The Status sentence is accurate as a record of that change; its "13 of them" figure
   was later corrected to 14 across 13 components (see the 2026-10-01 and 2026-10-06 Revisions).
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-02)
- Item 14 is new: sign-in links (MMCA.Common 1.273.0) are recorded as a sixth opt-in completion of the
  same shape. They come with their own `AddSignInLinks` call and `Enabled` defaults to false. The
  token is single use, hashed at rest, and has one active instance per address and purpose (`SignIn`
  15 minutes, `Invite` 14 days). It rides in the URL fragment and is redeemed only on an explicit
  tap. The send endpoint always answers 202 and never creates an account. An account is provisioned
  only through the app's `ProvisionUser` override, when the invitation carries a profile, and an
  account with an enrolled second factor is refused.
- Item 14 also records the duplicate-email hand-off from registration to sign-in, which carries the
  address in navigation history state rather than the URL.
- The anchors in items 1 to 13 were not re-verified in this revision.

## Revision (2026-11-04)
- `PermissionGrantSettings.CacheSeconds` defaults to 30 seconds (MMCA.Common 1.277.0), within its
  `[Range(5, 3600)]` bound
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Permissions/PermissionGrantSettings.cs`).
  Item 6 now cites the property and the Trade-offs bullet on per-process caching states the
  new default and why it is cheap enough: the stored grants are read only by the token-minting
  Identity service, the permission claims it writes are trusted for the access token's lifetime
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs`, 15 minutes), so the
  cross-replica lag is added on top of that lifetime, and the interval costs one small query per
  Identity replica with no broker on the authorization path (`PermissionGrantSettings.cs`).
- Each cached entry lives three intervals, so the snapshot survives up to two failed reloads before
  stored grants fail closed (`PermissionGrantSettings.cs`).
- The other anchors in items 1 to 14 were not re-verified in this revision.

## Revision (2026-11-08)
- MMCA.Common v1.281.0 adds two further identity opt-ins of this shape, each recorded in its own ADR
  because each brings a decision of its own: passkeys
  ([ADR-139](139-passkeys-webauthn-opt-in-sign-in.md), a separate package, a gated table and the
  `auth_time` step-up) and machine clients
  ([ADR-140](140-machine-clients-oauth-client-credentials.md), service-account users through a
  consumer-supplied `IServiceAccountProvisioner`, the store shape this record set for `ITwoFactorStore`).
- The anchors in items 1 to 14 were not re-verified in this revision.

## Revision (2026-11-23)
Re-verified against current source. The opt-in posture is unchanged: every completion is still its own `Add*`
call, the sign-in collaborators are still optional, stored grants still only widen a role, and MMCA.ADC still
adopts Terms of Service acceptance while MMCA.Store and MMCA.Helpdesk do not. Two decision-level behaviours
moved (items 1 and 2 below), and item 3 records smaller behaviour additions.

1. Item 10 said no two-factor enrollment page ships in `MMCA.Common.UI` and that only the email
   confirmation page belongs to this decision. The package now ships a two-factor account page at
   `/profile/two-factor`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/TwoFactor/TwoFactorAccount.razor`),
   routable only after `AddTwoFactorUI()`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/TwoFactor/DependencyInjection.cs`) and called
   by MMCA.Store alone (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`), and the
   sign-in link page of item 14 (`.../Pages/Auth/SignInLinks/SignInLink.razor`) also belongs to
   this decision. Item 10, the Context and the Decision summary now say so, and the package count is
   16 `@page` directives across 15 components. The 2026-09-19 Status parenthetical keeps its
   historical figure.
2. Items 2 and 8 said two-factor reaches sign-in only once the app passes the authenticator to its
   base constructor. While that argument is null the base now takes the authenticator from
   `AuthenticationValidators.TwoFactor`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`), which
   the container fills once `AddTwoFactorAuthentication` registers an `ITwoFactorAuthenticator`,
   provided the consumer registers `AuthenticationValidators` by type, as MMCA.Store does
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationValidators.cs`; `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/DependencyInjection.cs`),
   so the call plus the app's `ITwoFactorStore` arms the challenge. A host with neither still answers
   `NotEnrolled` without a query (`AuthenticationServiceBase.cs`).
3. Item 3 now records that `MintForSession` also stamps `auth_time` (`AuthSessionIssuer.cs`, ADR-139). Item 14 now records that `SignInVerifiedEmailOwnerAsync` refuses a service account
   (`AuthenticationServiceBase.cs`) and that the send handler's no-account branch runs the
   overridable `OnNoAccountAsync` hook
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/SignInLinks/SendSignInLinkHandlerBase.cs`).
4. The code references in this ADR were re-checked against the source.

## Amendment (2026-11-24): no third-party TOTP package
**Decision.** Decision 9 is superseded: the two-factor path adds no package. `Otp.NET` is replaced by
two internal types in `MMCA.Common.Infrastructure`, an RFC 6238 TOTP
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TwoFactor/Totp.cs`) and an RFC 4648
Base32 codec (`.../Auth/TwoFactor/Base32.cs`), which `TotpTwoFactorService` calls to mint secrets
and recovery codes and to verify a code (`.../Auth/TwoFactor/TotpTwoFactorService.cs`). Codes and the accepted window are identical; one behavior changes: a stored secret that
decodes to no key now verifies false instead of throwing (`MMCA.Common/CHANGELOG.md`, 1.318.0).
Application, Domain and Shared remain dependency-free, as Decision 9 intended. The revisions above keep
their `Otp.NET` citations as recorded.

## Revision (2026-11-30)
MMCA.Common v1.324.0 (`MMCA.Common/CHANGELOG.md`). The step-up assertion of item 3 stays a claim;
only its decorator-level consumer is removed.

1. **`IRequiresMfa` is removed**, with the step-up branch it drove in the shared `AuthorizationGate`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/AuthorizationGate.cs`, which
   now evaluates permissions only). The marker shipped in v1.323.0 and earlier
   (`.../UseCases/Markers/IRequiresMfa.cs`) and no command or query in MMCA.ADC, MMCA.Store or
   MMCA.Helpdesk ever implemented it, so the removal changes no consumer's behavior. A host that needs a
   step-up checks the principal where the request enters: in the API or the UI, as the upgrade notes say
   (`MMCA.Common/UPGRADING.md`, [1.324.0] section).
2. **What stays.** A verified second factor still stamps the `mfa` claim
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/AuthClaimTypes.cs`, appended at
   `.../Application/Auth/Sessions/AuthSessionIssuer.cs`), and `ClaimsPrincipalExtensions.HasMultiFactor`
   still tests its presence (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`).
   Its readers are the API's multi-factor role requirement
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/MultiFactor/MultiFactorRoleAuthorizationHandler.cs`, `MultiFactorRoleWithholding.cs`) and the UI's two-factor account page
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/TwoFactor/TwoFactorAccount.razor.cs`).
3. Marked in place: the `IRequiresMfa` sentences of item 3. The dated Revisions keep their wording.

## Revision (2026-12-03)
MMCA.Common v1.331.0. Stored grants, the catalog and the two existing refusals are unchanged. One rule is
added to item 11: a role edit cannot ADD a permission the caller does not hold.
`IRoleAdministrationService.SetStoredPermissionsAsync` takes a `callerHoldsPermission` predicate as its third
parameter
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Administration/IRoleAdministrationService.cs`), the
default service checks the added permissions against it under the role's edit lock and refuses with 403
`UserAdministration.PrivilegeCeiling`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/Administration/StoredPermissionRoleAdministrationService.cs`),
and `RolesAdminControllerBase` passes the caller's predicate
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/RolesAdminControllerBase.cs`).
The ceiling binds wherever a `ManageRoles` holder does not already hold every catalog permission, and it makes
the two administration surfaces answer the same question the same way. A caller that passed `changedBy`
positionally passes `null` for the new parameter or names its arguments.

## Revision (2026-12-04)
MMCA.Common v1.332.0 (`MMCA.Common/CHANGELOG.md`). Two rules are added to item 10 (email
confirmation) and to the external sign-in path the shared workflow serves.

1. **The confirmation link proves the mailbox, not the account.** When the unconfirmed account holds a
   password credential, the token alone confirms nothing
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/EmailConfirmation/ConfirmEmailHandlerBase.cs`).
   `ProveAccountAsync` completes the confirmation only when the caller is signed in as that
   account, supplies its current password, verified under the same lockout accounting as a
   password sign-in, or supplies a new password that claims the account: `IAccountClaimService.ClaimWithNewPasswordAsync` revokes every refresh
   session, removes any enrolled second factor and replaces the password. Otherwise the answer is
   `EmailConfirmation.PasswordRequired` and nothing changes: the token is checked without being
   spent, so the page can ask for a password and post again. An account with no password credential is
   confirmed by the token alone. `ConfirmEmailHandlerBase` now takes `ICurrentUserService`
   and `IAccountClaimService` after the logger, and the shipped confirmation page asks for one of
   the two passwords on that error (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/ConfirmEmail.razor.cs`, request built).
2. **An unverified provider email never confirms an account or links an existing one.**
   `IAuthenticationService.ExternalLoginAsync` takes `bool emailVerified`, the only proof of the address the
   call receives: an implementation marks a NEW account's address confirmed, and links the login to an
   EXISTING account found by address, only when it is true
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/IAuthenticationService.cs`, parameter). `AuthenticationServiceBase` declares it abstract (`.../Auth/AuthenticationServiceBase.cs`), so
   an app that drifts fails to compile. `OAuthControllerBase` reads the normalized `email_verified` claim and
   fails closed: an absent or unparseable assertion reads as unverified
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`). Google and
   Apple map their `email_verified` assertion onto that claim and GitHub asserts nothing
   (`.../MMCA.Common.API/Authentication/ExternalAuthExtensions.cs`).
3. Item 10's earlier wording and the dated Revisions keep their values; the upgrade steps are
   `MMCA.Common/UPGRADING.md`.

## Revision (2026-12-06)
Re-verified against current source. The opt-in posture is unchanged: every completion is still its own `Add*`
call, the sign-in collaborators are still optional, stored grants still only widen a role, MMCA.Store alone
calls `AddTwoFactorUI()`, MMCA.Store and MMCA.ADC both register `AuthenticationValidators`, and MMCA.ADC alone
adopts Terms of Service acceptance. Two mechanisms moved (items 1 and 2 below), and one name changed (item 3).

1. Item 5 and the Trade-offs said `AddStoredPermissionGrants` registers a marker,
   `PermissionGrantModelGate`, that `ApplicationDbContext` resolves with `GetService`. That type no
   longer exists. The call registers the internal `PermissionGrantModelContributor` as an
   `IModelContributor`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`, type at `.../Persistence/Auth/PermissionGrantModelBuilderExtensions.cs`, source match), the extension point of
   [ADR-148](148-model-contributors-for-optional-framework-tables.md). The context keeps the
   contributors that apply to its source, on relational engines only
   (`.../Persistence/DbContexts/ApplicationDbContext.cs`), applies them, and adds
   their types to the model cache key. The behaviour holds: a host that never opts in
   keeps a byte-identical model and one database owns the rows.
2. Item 14 said the send handler returns success for every case, a failed send included. The inline
   call now queues one internal command and answers success, failing only when the row cannot be
   queued; the scheduled execution resolves, issues and sends, and a send failure propagates to the
   processor, which logs and retries the row
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/SignInLinks/SendSignInLinkHandlerBase.cs`). The endpoint still answers 202 whether or not the address holds an account
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/SignInLinks/SignInLinkControllerBase.cs`).
   An exception from `OnNoAccountAsync` other than a cancellation is logged and swallowed
   (`SendSignInLinkHandlerBase.cs`).
3. Item 12 named `HasPermissionClaim` as what `AuthorizationGate` calls. The gate calls
   `ClaimsPrincipalExtensions.HoldsPermission`, which composes the registry check with
   `HasPermissionClaim`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/AuthorizationGate.cs`; `MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`). The
   registry-OR-claim rule is unchanged.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision and every behaviour are unchanged: the two sign-in
collaborators are still optional and default to null, a null authenticator still falls back to
`AuthenticationValidators.TwoFactor` and, with neither, answers `NotEnrolled` without a query, and
`SignInVerifiedEmailOwnerAsync` still refuses a service account and any account whose challenge answers
anything but `NotEnrolled`. Only the file layout moved: `AuthenticationServiceBase<TUser>` is now a partial
class whose workflows sit in separate files.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The opt-in posture is unchanged: every completion is still its own `Add*`
call, the sign-in collaborators are still optional, and stored grants still only widen a role. Five statements
are corrected or completed (items 1 to 5), one member is added to item 14 (item 6), and `ApplicationDbContext`
is split into partial class files.

1. The Trade-offs said a consumer running the soft-delete fitness rule has to add
   `EFPermissionGrantStore` to its own `AllowedHardDeleteTypes`. The shared base allows MMCA.Common's
   own erasure types itself since 1.298.0 (`MMCA.Common/CHANGELOG.md`), this one included
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/SoftDeleteEnforcementTestsBase.cs`), so a consumer lists nothing for it. MMCA.Store's list names only a Store type
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Domain/SoftDeleteEnforcementTests.cs`);
   MMCA.ADC and MMCA.Helpdesk override nothing.
2. Item 4 said `IEmailConfirmationTokenService` mirrors `IPasswordResetTokenService` member for member.
   It has a third member, `ValidateAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/EmailConfirmation/IEmailConfirmationTokenService.cs`),
   which checks a token without consuming it and which `ConfirmEmailHandlerBase` calls first
   (`.../Users/UseCases/EmailConfirmation/ConfirmEmailHandlerBase.cs`). The reset contract has only
   `IssueAsync` and `ValidateAndConsumeAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/IPasswordResetTokenService.cs`).
3. Item 8 read as if `AddTwoFactorAuthentication` were inert until the host registers an
   `ITwoFactorStore`. The store is required once the call is made: the authenticator takes it as a
   non-optional constructor argument
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TwoFactor/TwoFactorAuthenticator.cs`)
   and the registration documents the requirement
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`).
4. Item 9 now carries an in-place marker that the Amendment (2026-11-24) supersedes it.
5. The Trade-offs said two-factor costs a consumer one class. That holds for persistence; MMCA.Store
   also writes a controller subclass and four handler subclasses for enrollment
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/TwoFactorController.cs`).
6. Item 14 now records `ISignInLinkTokenService.HasOutstandingAsync` (1.345.0, `MMCA.Common/CHANGELOG.md`; `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/SignInLinks/ISignInLinkTokenService.cs`),
   which MMCA.ADC checks before re-issuing an invitation.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)
1. **The user-administration rules run in the service.** The refusal of one's own account, the privilege
   ceiling and the second-factor check were private methods of `UsersAdminControllerBase`, so only an
   HTTP request met them: a console, a job or a second controller over the same service did not. They
   are now `UserAdministrationRules`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Administration/UserAdministrationRules.cs`),
   registered by `AddApplication` and applied by `UserAdministrationServiceBase`. For that the mutating
   members take the acting `ClaimsPrincipal` first, and `GetRoleAsync`, which existed only so that the
   controller could check the ceiling, is gone. The error codes and statuses are the same, except on a
   host that lists a role under `Authorization:MultiFactor:RequiredForRoles`, where a request that names
   several roles, or a missing account, no longer gets the second-factor 409 first
   (`MMCA.Common/UPGRADING.md`, 1.353.0).
2. **The second-factor setting moved with the rule that reads it.** `MultiFactorAuthorizationSettings` is
   in `MMCA.Common.Application.Auth.TwoFactor`; the section and its binding did not change
   ([ADR-020](020-permission-based-authorization.md)).
3. **The `mfa` claim is passed, not armed.** Item 3 now describes the `AccessTokenContext` of
   [ADR-097](097-multi-device-refresh-sessions.md), Revision (2026-12-24).

A service derived from the base takes `UserAdministrationRules` in its constructor and passes it on, as
ADC's and Store's do. A hand-written `IUserAdministrationService` must call the rules itself.

## Revision (2026-12-24): outside sign-ins (MMCA.Common v1.354.0)
Turning a second factor on used to lock an account out of its Google, Apple, GitHub or OpenID Connect sign-in:
`IssueTokensAsync` ran the challenge without a code and nothing could supply one. The completion now keeps the
identity on the server and asks for the code, for 5 minutes and up to 5 wrong codes
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/WaitingExternalSignIns.cs`). Item 2
states the rule. An emailed sign-in link still refuses such an account (item 14). An app that registers no authenticator sees no
change beyond the three new arguments.

## Revision (2027-01-01)
Re-verified against current source. The opt-in posture is unchanged: every completion is still its own `Add*`
call, the sign-in collaborators are still optional, and stored grants still only widen a role. Five statements
are corrected or completed.

1. Item 2 said MMCA.Common registers no `AuthenticationValidators` and the consumer does.
   `AddApplication` registers it by type with `TryAddScoped`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`). The same `TryAddScoped`
   calls in MMCA.ADC, MMCA.Store and MMCA.Helpdesk are redundant and harmless.
2. Item 11 now records two behaviours of `SetStoredPermissionsAsync`: a blank permission name is refused
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/Administration/StoredPermissionRoleAdministrationService.cs`),
   and each removed permission is logged and, where the audit trail is on, recorded with the operator
   (`.../Auth/Administration/PermissionRoleEditUnit.cs`, `MMCA.Common/CHANGELOG.md`, 1.362.0).
3. Item 14 said only that redeeming a sign-in link confirms an unconfirmed address. It now also says that
   the sessions and the password of such an account are removed, and that an account type that cannot
   remove its password is refused
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/SignInLinks/RedeemSignInLinkHandlerBase.cs`).
4. Item 14 named the wrong file for MMCA.ADC's check before it re-issues an invitation, and the check has a
   second condition: the outstanding invitation must also have been emailed
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/SendSignInLink/TicketInvitationReissuer.cs`).
5. The Decision summary, item 2 and the Trade-offs said that nothing but a source-compatible constructor
   reaches a consumer that adopts nothing. That holds for run-time behaviour. At compile time the five
   abstract members of `AuthenticationServiceBase` reach every subclass, and the signature of
   `IssueTokensAsync` reaches a subclass that calls it. The Trade-offs name them.

## Related
[ADR-020](020-permission-based-authorization.md) (the compiled role-to-permission registry stored
grants layer over),
[ADR-091](091-cache-backed-password-reset.md) (the token-service design email confirmation mirrors),
[ADR-032](032-password-hashing.md) (the narrow-contract precedent for keeping credential material in
the app's own user row),
[ADR-050](050-jwt-refresh-token-rotation.md) (the sign-in and token-rotation pipeline the `mfa` claim
rides),
[ADR-005](005-soft-delete-vs-erasure.md) (the soft-delete allowlist the grant store joins),
[ADR-148](148-model-contributors-for-optional-framework-tables.md) (the model-contributor extension
point that maps the grant table).
