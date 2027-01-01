# ADR-140: Machine Clients Through OAuth Client Credentials Backed by Service Accounts

## Status
Accepted (2026-11-08). Ships in MMCA.Common v1.281.0. Off unless the host calls `AddMachineClients`, registers
its own `IServiceAccountProvisioner` and sets `MachineClients:Enabled`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/MachineClients/MachineClientSettings.cs`, default
false). Amended 2026-11-12: MMCA.ADC is the first consumer to carry machine clients, switched off in its
production configuration as passkeys are ([ADR-139](139-passkeys-webauthn-opt-in-sign-in.md)); MMCA.Common's
`[RefuseMachineClients]` keeps machine clients off the endpoints where a person takes part, and ADC declares
it on eight controllers (see Consequences). Revised 2026-11-23: the service-account refusal behind every
interactive path now sits in the private `IssueTokensCoreAsync`, and the revocation marker is written for the
longer of the machine token and the host's access-token lifetime plus the bearer clock skew (20 minutes at
least). Revised 2026-12-04: the skew wording now separates the framework validators' 30 seconds from the
5-minute library default the marker covers. Revised 2026-12-06: create and rotate also hold the operator to a
privilege ceiling, the `MachineClients` table is mapped by a model contributor (ADR-148) on the source
`MachineClients:DataSourceName` names. Revised 2026-12-08: v1.340.0 split `AuthenticationServiceBase` into
partial files. Revised 2027-01-01: point 5 drops the removed `IRequiresMfa` marker and states that the
role-level second-factor rule exempts machine tokens, point 10 names `AddApplicationDecorators` as the
source of the fallback permission registry, and the Consequences limit the machine-client refusal to
conference participation and record webhooks as shipped. Since MMCA.Common v1.365.0 the token carries the tenant
claim.

## Context
Only a person could obtain a token: every token-issuing path in the framework is an interactive
sign-in. A program (a nightly sync, a partner's server, a server-side MCP client) had no way to call a
host's APIs or its permissioned MCP tools, and access tokens last 15 minutes
([ADR-138](138-mcp-endpoint-over-module-queries.md), point 7), so pasting a person's token into a
program works for minutes.

Four forces shaped the decision:

- **Every service already validates the same tokens.** Identity signs RS256 and every service validates
  through JWKS ([ADR-004](004-authentication-dual-fetch.md)). A credential that ended in an ordinary
  access token would need no new validation path in any service or the gateway.
- **Audit, ownership and rate limiting key on an integer user id.** Audit stamps and ownership rules
  read the token's `sub`, and the per-user rate-limit partition is the caller's user id
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`).
  A caller that is not a user id breaks all three.
- **Common has no user entity.** The user row is the app's
  ([ADR-116](116-identity-completions-opt-in.md)); `IAuthUser` is a narrow contract
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IAuthUser.cs`), so creating an account is the
  app's job.
- **Revocation already has a cross-service mechanism.** Deleting an account writes a soft-deleted
  marker every service reads, so `SoftDeletedUserMiddleware` rejects that user's outstanding tokens
  ([ADR-047](047-soft-deleted-user-session-revocation.md); `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/SoftDeletedUserCache.cs`).

## Decision
**A program authenticates with the OAuth 2.0 client credentials grant and receives a short-lived
access token for its own service-account user. Permissions come from that user's role, revocation
writes the soft-deleted marker, and a role that could escalate can never back a client.**

1. **Each client is backed one to one by its own service-account user.** The consumer implements
   `IServiceAccountProvisioner` over its own user aggregate: `CreateAsync(name, role)` creates a user
   with that role and no password and returns its id, and `FindAsync(userId)` returns a
   `ServiceAccount` or null when the account is gone, locked or not a service account
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/MachineClients/IServiceAccountProvisioner.cs`),
   the ADR-116 consumer-supplied-store shape. `IAuthUser.IsServiceAccount` is a defaulted member
   (false), so an app that never adopts machine clients implements nothing (`IAuthUser.cs`).
2. **A service account never signs in interactively.** Password login
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs`, through `CanSignInWithPassword`), sign-in links
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.AlternateSignIn.cs`)
   and passkeys (`AuthenticationServiceBase.AlternateSignIn.cs`) refuse it, and the private
   `IssueTokensCoreAsync` refuses it as the backstop behind every interactive path
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Sessions.cs`, refusal): the framework's own sign-in paths mint through it directly, and the
   protected `IssueTokensAsync` that app-level flows such as external login call skips the
   second-factor challenge for a service account and delegates to it
   (`AuthenticationServiceBase.Sessions.cs`, skip, delegation).
   View-as refuses it as a target through `ViewAsSubject.IsServiceAccount`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/ViewAs/ViewAsService.cs`).
3. **One call registers it, and two checks catch a half-configuration.**
   `services.AddMachineClients(configuration)` binds the `MachineClients` section with
   `ValidateOnStart`, registers the table's model contributor (point 11), the EF client store and
   `IMachineClientService`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.MachineClients.cs`, contributor).
   The settings validator fails an enabled host that has no `IServiceAccountProvisioner`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/MachineClients/MachineClientSettingsValidator.cs`),
   and the startup tripwire fails `MachineClients:Enabled` true without the call
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`).
4. **The token endpoint is its own controller base.** `MachineTokenControllerBase` (the app's sealed
   subclass routes it at `auth/token`) serves one anonymous `POST` on the `auth-ip` policy, form
   encoded with `grant_type=client_credentials`, the client authenticating with HTTP Basic or with
   `client_id` and `client_secret` form fields, and answers RFC 6749 JSON (`access_token`,
   `token_type`, `expires_in`) or `invalid_client` (401) / `unsupported_grant_type` /
   `invalid_request` (400), both with `Cache-Control: no-store`; it answers 404 while machine clients
   are off
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/MachineClients/MachineTokenControllerBase.cs`). It is a base of its own rather than an action on `AuthControllerBase`, which every
   consumer already inherits, so a consumer that does not adopt machine clients gets no new route and
   no change to its committed OpenAPI documents.
5. **The token is a person-shaped token for the service account.** `MachineClientService.IssueTokenAsync`
   checks the secret, reads the account through the provisioner on every mint, and mints through
   `ITokenService.GenerateShortLivedAccessToken`, the view-as precedent, with `client_id` and
   `token_use=machine` added, and with the tenant claim when the scope has a tenant
   ([ADR-073](073-multi-tenancy-model.md))
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/MachineClients/MachineClientService.cs`; `MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/AuthClaimTypes.cs`). The
   token's `sub` is the service account and its permission claims are the role's, baked in exactly
   as for a person
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs`). It
   carries no refresh token, no session (`sid`), no `auth_time` and no `mfa`
   (`MachineClientService.cs`). The role-level second-factor rule
   (`Authorization:MultiFactor:RequiredForRoles`) exempts it explicitly: a `token_use=machine`
   principal keeps a listed role and its permissions although it carries no `mfa`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/MultiFactor/MultiFactorRoleWithholding.cs`,
   `IsSubjectToTheRule`; `MultiFactorRoleAuthorizationHandler.cs`,
   `HoldsThroughAnUnwithheldListedRole`), so a client backed by such a role works without a second
   factor.
6. **The lifetime is capped below the revocation marker.** `MachineClients:AccessTokenMinutes`
   defaults to 15 and is validated from 1 to 15
   (`MachineClientSettings.cs`; `MachineClientSettingsValidator.cs`). The
   soft-deleted marker lives at least 20 minutes (`SoftDeletedUserCache.cs`), and revoke writes it
   through `MarkerDurationFor`, which covers the longer of the machine token's lifetime and the host's
   access-token lifetime plus the bearer clock skew and never drops below those 20 minutes
   (`SoftDeletedUserCache.cs`; `MachineClientService.cs`). The framework's own
   validators allow 30 seconds of skew (`JwtAlgorithms.cs`); the marker still covers the library
   default of 5 minutes when no skew is passed, because a host may configure its own bearer validator
   (`SoftDeletedUserCache.cs`). A 15-minute token therefore
   always lapses while the marker still exists; a longer token would outlive the revocation that is
   meant to stop it (`MachineClientSettings.cs`).
7. **Secrets are random, hashed and rotatable.** A secret is 32 random bytes shown once, stored as
   SHA-256 and compared in constant time
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/MachineClients/MachineClientSecret.cs`).
   Rotate issues a secondary secret beside the primary, promote retires the old primary, and both
   honor an optional expiry (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/MachineClients/MachineClient.cs`).
8. **Revocation reuses the soft-deleted marker.** `RevokeAsync` saves `RevokedOn` first, so no new
   token is minted, then writes the soft-deleted marker for the service account, so every service's
   `SoftDeletedUserMiddleware` answers 401 to the tokens the client already holds, for the marker
   lifetime point 6 gives (`MachineClientService.cs`).
9. **Four permissions can never back a client.** A role granting any of them is refused at create,
   before the service account is provisioned, and at every mint, because a role can gain a permission
   after the client exists (`MachineClientService.cs`):
   - `users:view-as` (`AdministrationPermissions.ViewAsUsers`): a program holding it could read as any
     user, which [ADR-137](137-read-only-view-as-support-access.md) reserves for a named staff member
     giving a reason;
   - `users:manage` (`ManageUsers`): it could lock, re-role or administer people's accounts;
   - `roles:manage` (`ManageRoles`): it could grant its own role anything, the three above included;
   - `clients:manage` (`ManageClients`): it could mint further clients, and fresh secrets, for itself
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Permissions/AdministrationPermissions.cs`).
10. **Administration is a separate, permissioned base.** `MachineClientsControllerBase` (abstract, no
    route, `[HasPermission(clients:manage)]`) lists, creates (the secret returned once), rotates,
    promotes and revokes
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/MachineClients/MachineClientsControllerBase.cs`), and a routeless Common.UI page sits over it
    (`AddMachineClientAdministrationUI`, `MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`). Create and rotate
    also run under the operator's privilege ceiling: a client whose role grants a permission the
    caller does not hold is refused with `UserAdministration.PrivilegeCeiling` (403), the rule user
    and role administration already apply
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/MachineClients/MachineClientService.cs`; `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/MachineClients/MachineClientErrors.cs`).
    The base passes the ceiling to both calls (`MachineClientsControllerBase.cs`). Its no-ceiling branch needs a container with no permission registry, which the
    framework's own service never runs in: `AddApplicationDecorators` registers a fallback that denies
    every permission when the host declared no grants of its own
    (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`) and
    `MachineClientService` requires it (`MachineClientService.cs`), so the branch applies only to
    a host that replaces `IMachineClientService` and removes the registry.
11. **The table is gated.** `MachineClients` is mapped by a model contributor
    ([ADR-148](148-model-contributors-for-optional-framework-tables.md)) that applies only while
    `MachineClients:Enabled` is true and only to the source `MachineClients:DataSourceName` names
    (default `Default`, validated non-blank)
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/MachineClients/MachineClientModelBuilderExtensions.cs`; `MachineClientSettings.cs`; `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/MachineClients/MachineClientSettingsValidator.cs`),
    and `DesignTimeDbContextOptions.EnableMachineClients` opens the gate for `dotnet ef`, the helper
    adding the contributor for the source the context resolved to
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Design/DesignTimeDbContextOptions.cs`; `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Design/DesignTimeDbContextHelper.cs`).
12. **MCP needs no change.** A permissioned MCP tool checks the same `perm:` policy as `[HasPermission]`
    through the host's bearer handler (ADR-138, point 4), and a machine token is such a bearer token
    with the role's permission claims, so server-to-server MCP callers are admitted with no MCP code.

## Rationale
- **A service account keeps one id space.** Audit stamps, ownership and the rate-limit partition all
  key on an integer user id; a client principal of its own would need a second id space in each, and
  a client id and a user id would collide.
- **Client credentials is the standard grant for this caller,** and an RFC 6749 response is what every
  OAuth library a program already uses expects.
- **No new validation path.** The result is an ordinary RS256 access token, validated by every service
  and the gateway exactly as today.
- **Revocation reuses a marker every service already reads,** instead of a per-request lookup against
  Identity's store.
- **The refused permissions are the escalation paths.** A program's blast radius is its role; denying
  the four permissions that widen a role, mint clients or act as a person keeps it there.

## Trade-offs
- **Turning it on needs consumer code:** the provisioner, the `IsServiceAccount` answer on the app's
  user type and the view-as resolver flag (`MMCA.Common/UPGRADING.md`). MMCA.ADC is the first
  consumer to carry that code (see Consequences).
- **A machine identity is a user row.** It shows up wherever the app lists users unless the app
  filters on `IsServiceAccount`.
- **Revocation takes effect through the marker's cache.** Outstanding tokens are refused within the
  soft-deleted check's window, not instantly, and the check fails open on a cache or validator error
  ([ADR-047](047-soft-deleted-user-session-revocation.md)).
- **No refresh token.** A program asks for a new token when one expires; at 15 minutes this is one
  request per quarter hour per program.
- **One more migration** on the Identity database where enabled.

## Alternatives rejected
- **API keys** (2026-11-08). Every service would need a lookup against Identity's store on each
  request, a second validation path beside JWKS.
- **A separate client principal type** (2026-11-08). Audit and ownership key on an integer user id,
  and a second id space would collide with it.
- **Putting the token action on `AuthControllerBase`** (2026-11-08). Every consumer inherits that base,
  so every consumer's OpenAPI documents would change for a feature none of them has turned on.
- **Refresh tokens for clients** (2026-11-08). A program holds its secret already; a refresh token
  adds a second long-lived credential and a session row for nothing.
- **An OAuth 2.1 authorization server with consent screens and dynamic client registration**
  (2026-11-08). Still deferred, as ADR-138 records. **Revisit:** a third-party MCP client that needs
  delegated user consent.

## Consequences
- A consumer that opts in implements the provisioner, calls `AddMachineClients`, adds the
  `MachineClients` migration on its Identity database, routes the two controller subclasses, and grants
  `clients:manage` to an operator role that no client can hold (`MMCA.Common/UPGRADING.md`).
  It also points `MachineClients:DataSourceName` at the source its Identity database resolves to
  whenever that is not `Default`, because the contributor matches the source name exactly and maps
  the table nowhere else
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/MachineClients/MachineClientModelBuilderExtensions.cs`; `MachineClientSettings.cs`); ADC sets it explicitly to `Default`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json`).
- MMCA.ADC is the first consumer to carry machine clients. Its Identity service calls
  `AddMachineClients`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`), and it carries the
  feature switched off in production configuration, exactly as it carries passkeys
  ([ADR-139](139-passkeys-webauthn-opt-in-sign-in.md)): the service's base `appsettings.json` sets
  `MachineClients:Enabled` false with `AccessTokenMinutes` 15
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json`, `Enabled`), so `auth/token` and every `Admin/MachineClients` route answer 404 there. Only local
  development turns it on: `appsettings.Development.json`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.Development.json`) and the
  AppHost's `MachineClients__Enabled`
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`). Nothing under `MMCA.ADC/infra/` or
  `MMCA.ADC/.github/` names the feature (no match for "machine client" in either). The Identity
  design-time factory still sets `EnableMachineClients`, so the schema carries the `MachineClients`
  table either way
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Identity/DesignTimeSQLServerDbContextFactory.cs`).
  `ServiceAccountProvisioner` implements the provisioner over ADC's
  own `User`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/Administration/ServiceAccountProvisioner.cs`),
  creating the account through `User.CreateServiceAccount`, which raises no registration event,
  accepts any valid ADC role and sets `IsServiceAccount`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`). The
  cross-module attendee-id query does not count a service account: it admits an Attendee-role user only when
  it is not a service account and not locked
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/Specifications/AttendeeKeysetSpecification.cs`, used at `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AttendeeQueryService.cs`).
- In ADC the token endpoint is a sealed `MachineTokenControllerBase` subclass routed at `auth/token`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/MachineClients/MachineTokenController.cs`),
  and the gateway routes `/Auth/token` on the `auth-tight` policy, as it does login and register
  (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`). Administration is a sealed
  `MachineClientsControllerBase` subclass routed at `Admin/MachineClients`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/MachineClients/AdminMachineClientsController.cs`),
  and ADC grants `clients:manage` to Organizer and no other role
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Authorization/IdentityPermissionGrants.cs`), which `IdentityPermissionGrantsTests` pins
  (`MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.Shared.Tests/Authorization/IdentityPermissionGrantsTests.cs`). The Organizer-only page at `/users/machine-clients` renders the framework's
  `MachineClientAdmin`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/Pages/Users/MachineClients.razor`), reached from an Organizer-only Admin menu entry that also requires `clients:manage`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/IdentityUIModule.cs`). The entry and the
  page stay with the feature off: the framework's `MachineClientAdmin` then renders one "not enabled"
  notice in place of the create form and the list, because its list load answers not found
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Administration/MachineClientAdmin.razor.cs`; `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Administration/MachineClientAdmin.razor`; `MMCA.Common/CHANGELOG.md`). The
  `AddMachineClients` migration adds `Identity.User.IsServiceAccount` (default false), creates the
  `MachineClients` table and a unique index on `ServiceAccountUserId` filtered to undeleted rows
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Identity/Migrations/20261112192549_AddMachineClients.cs`).
- **Conference-participation endpoints refuse machine clients.** A machine client holds what its backing role
  holds, so an endpoint that asks only for a signed-in caller (casting a vote, saving a bookmark, checking in)
  is open to every machine client whatever role backs it. Choosing the backing role cannot close that, and the
  framework refuses only the four permissions of point 9 while ADC's factory takes any valid role (`User.cs`),
  so the endpoint itself has to say its caller is a person. MMCA.Common's `[RefuseMachineClients]` is that
  statement: an authorization filter for a controller or an action that answers 403 with the error code
  `MachineClients.EndpointRefused` to a request whose token carries `token_use` = `machine` and lets every
  other caller through; declared on a controller it covers every action, the permission-gated ones included,
  and it adds nothing to the API description
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/RefuseMachineClientsAttribute.cs`;
  `MMCA.Common/CHANGELOG.md`). ADC declares it at class level on eight controllers: Engagement's
  `BookmarksController`, `CheckInsController`, `LivePollVotingController`, `PointsController`,
  `SessionQuestionsController` and `TicketsController`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/BookmarksController.cs`,
  `CheckInsController.cs`, `LivePollVotingController.cs`, `PointsController.cs`,
  `SessionQuestionsController.cs`, `TicketsController.cs`), and Conference's
  `SessionQuestionAnswersController` and `EventQuestionAnswersController`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionQuestionAnswersController.cs`,
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/EventQuestionAnswersController.cs`).
  `MachineClientParticipationTests` pins the classification: every concrete Engagement controller is either
  one of the six participation controllers carrying the attribute or on an allow-list with a reason, and the
  two Conference controllers carry it
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Api/MachineClientParticipationTests.cs`). This
  settles whether an Attendee-backed machine client may earn points or check in: it may not.
  The rule covers conference participation only. The test classifies no Identity or Notification
  controller, and account self-service actions, such as the avatar upload on `UsersController`, do not
  declare the attribute
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/UsersController.cs`).
- **Accepted limit: the attribute is declared at class level,** so it also refuses a machine client
  on the organizer actions inside those eight controllers
  (`RefuseMachineClientsAttribute.cs`).
- **Precondition for turning machine clients on in a production environment:** creating a machine
  client does not require a recent interactive sign-in (no step-up, as passkey registration requires
  through `auth_time`).
- Machine activity is audited under a named service account.
- The *Enterprise-scale register* of [the Common backlog](../governance/common-RemediationBacklog.md)
  no longer holds client credentials. Webhooks have shipped as well, opt-in
  ([ADR-142](142-outbound-webhooks-and-delivery-lane.md)); versioned OpenAPI with Sunset stays there.

## Revision (2026-11-23)
Re-verified against current source. The decision is unchanged: client credentials over a service-account user,
the four refused permissions, the 15-minute cap, the gated table and ADC's eight `[RefuseMachineClients]`
controllers all hold. Two descriptions moved with the code.

1. **The interactive-path backstop is the issuance core.** The service-account refusal sits in the
   private `IssueTokensCoreAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`),
   which the framework's own sign-in paths call directly; the protected `IssueTokensAsync` that
   app-level flows call skips the second-factor challenge for a service account and delegates to it. Point 2 now says so.
2. **The revocation marker can outlast 20 minutes.** `RevokeAsync` writes the marker through
   `SoftDeletedUserCache.MarkerDurationFor`, sized to the longer of the machine token's lifetime and
   the host's access-token lifetime plus the bearer clock skew, with 20 minutes as the floor
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/MachineClients/MachineClientService.cs`; `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/SoftDeletedUserCache.cs`).
   Points 6 and 8 now say so.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision is unchanged: client credentials over a service-account user,
the four refused permissions, the 15-minute cap, revocation through the soft-deleted marker and ADC's eight
class-level `[RefuseMachineClients]` controllers all hold. Two mechanisms the ADR did not describe are now
recorded.

1. **Create and rotate run under a privilege ceiling.** Beside the four refused permissions, an
   operator cannot create or rotate a client whose role grants a permission the operator does not
   hold: both refuse with `UserAdministration.PrivilegeCeiling` (403)
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/MachineClients/MachineClientService.cs`; `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/MachineClients/MachineClientErrors.cs`),
   and the administration base supplies the ceiling from the permission registry `AddApplication`
   always registers
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/MachineClients/MachineClientsControllerBase.cs`; `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`).
   Point 10 now says so.
2. **The table is a model contributor.** `ApplicationDbContext` no longer names the table: the
   internal `MachineClientModelContributor` that `AddMachineClients` registers maps it only while
   `MachineClients:Enabled` is true and only on the source `MachineClients:DataSourceName` names, so
   that setting (default `Default`, validated non-blank) now decides which source carries the table
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/MachineClients/MachineClientModelBuilderExtensions.cs`; `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.MachineClients.cs`; `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/MachineClients/MachineClientSettings.cs`; `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/MachineClients/MachineClientSettingsValidator.cs`),
   the mechanism of [ADR-148](148-model-contributors-for-optional-framework-tables.md). The
   design-time helper adds it when `EnableMachineClients` is set
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Design/DesignTimeDbContextHelper.cs`).
   Points 3 and 11 now say so.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision and every behavior are unchanged: password login, sign-in
links and passkeys still refuse a service account, the private `IssueTokensCoreAsync` is still the backstop,
and the protected `IssueTokensAsync` still skips the second-factor challenge for a service account and
delegates to it. v1.340.0 split `AuthenticationServiceBase` into partial files, so the refusals no longer live
in `AuthenticationServiceBase.cs`.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision and every behavior are unchanged: the per-user rate-limit
partition is still keyed on the caller's user id, the consumer opt-in steps are the same, and ADC still
declares `[RefuseMachineClients]` at class level on eight controllers.

1. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The decision is unchanged: client credentials over a service-account user,
the four refused permissions, the 15-minute cap, revocation through the soft-deleted marker and ADC's eight
class-level `[RefuseMachineClients]` controllers all hold. Four descriptions are corrected, and point 5 is new.

1. **A machine token is exempt from the second-factor rule.** The `IRequiresMfa` marker no longer exists
   (removed in v1.324.0, `MMCA.Common/CHANGELOG.md`), and `AuthorizationGate.Evaluate` checks only
   `IRequiresPermission`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/AuthorizationGate.cs`). The
   role-level rule, `Authorization:MultiFactor:RequiredForRoles`, skips a `token_use=machine` principal
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/MultiFactor/MultiFactorRoleWithholding.cs`,
   `IsSubjectToTheRule`). Point 5 now says so.
2. **The fallback permission registry comes from `AddApplicationDecorators`.** `AddApplication` registers
   none, so item 1 of the 2026-12-06 revision names the wrong method. The fallback,
   `UnconfiguredPermissionRegistry`, yields to the registry a host declares through
   `AddAuthorizationPolicies` or `AddPermissions`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`;
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/AuthorizationExtensions.cs`). The
   conclusion of point 10 holds: the no-ceiling branch of `MachineClientsControllerBase`
   (`CallerHoldsPermission` returning null) is never reached while the framework's own
   `MachineClientService` is the registered service.
3. **The refusal is scoped to conference participation.** `MachineClientParticipationTests` classifies the
   Engagement controllers and two Conference controllers, not account self-service. The Consequences now
   say so.
4. **Webhooks left the register.** They ship opt-in
   ([ADR-142](142-outbound-webhooks-and-delivery-lane.md)), so of the two items the Consequences named
   only versioned OpenAPI with Sunset is still deferred.
5. **The token carries the tenant claim since MMCA.Common v1.365.0.** `AddMachineClients` builds
   `MachineClientService` over the tenant-stamping token service
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.MachineClients.cs`), so a machine token
   resolves to its tenant from the claim alone. Revocation writes the marker through
   `ISoftDeletedUserMarkerWriter`, which names the tenant where the tenant has its own accounts database
   ([ADR-047](047-soft-deleted-user-session-revocation.md)). Decision point 5 is corrected.

## Related
[ADR-004](004-authentication-dual-fetch.md) (the JWKS validation every service already does),
[ADR-020](020-permission-based-authorization.md) (the role-to-permission registry the token carries),
[ADR-047](047-soft-deleted-user-session-revocation.md) (the marker revocation reuses),
[ADR-116](116-identity-completions-opt-in.md) (the consumer-supplied-store shape),
[ADR-137](137-read-only-view-as-support-access.md) (the view-as permission a client can never hold),
[ADR-138](138-mcp-endpoint-over-module-queries.md) (the permissioned tools a machine token now reaches),
[ADR-139](139-passkeys-webauthn-opt-in-sign-in.md) (the other identity opt-in of this release),
[ADR-148](148-model-contributors-for-optional-framework-tables.md) (the model contributor that maps
the `MachineClients` table).
