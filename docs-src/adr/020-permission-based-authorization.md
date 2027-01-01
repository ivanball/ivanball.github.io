# ADR-020: Permission-Based Authorization Layered over Roles

## Status
Accepted (2026-06-25, amended 2026-07-10 and 2026-08-23).
Revised 2026-09-07 (a fallback policy requiring an authenticated caller is on by default, so
anonymity has to be declared explicitly, and a fitness base enumerates endpoints that declare
nothing at all).
Revised 2026-09-09: [ADR-116](116-identity-completions-opt-in.md) layers OPTIONAL stored grants over the compiled
registry, through a decorator that unions a `(Role, Permission)` table into it with no deny row and a
cached per-role snapshot behind the synchronous read, so the compiled map stays the floor and a data
edit can only widen a role.
Revised 2026-09-19: capability counts re-enumerated from source. ADC's Conference module now defines
eleven permissions (`ActivitiesManage` and `SessionAssetsManage` added) and its `ContentManagement`
curation subset now carries seven members; MMCA.Store now defines eleven across its three modules,
Catalog having grown to six with `PricingManage` and `ReviewsModerate`.
Revised 2026-09-25: ADC's `IdentityPermissions.All` holds only the capability ADC defines
(`identity:users:read`) and its grant map names the framework's `ManageUsers` and `ManageRoles` beside
it, the declaration shape Store already used; the effective grants are unchanged. Grant-site citations
refreshed (both apps now declare grants in a Shared-project `*PermissionGrants` map).
Revised 2026-10-01: the role-vocabulary paragraph records where a host-supplied role string reaches
framework code beyond `AddPermissions(...)`.
Revised 2026-10-06: ADC's Conference module defines twelve permissions (`SpeakersLink` added,
Organizer-only), and the explicit-authorization-decision fitness gate is on by default with all four
repos held to it.
Revised 2026-10-26: the Decision paragraph names Store's `RolesManage` alias (outside `All`) and
records that both Identity grant maps name the framework administration capabilities by value,
partly through aliases; the ADC Notification registration anchor refreshed.
Revised 2026-10-28: anchors refreshed after edits to `NavMenu.razor` and
`ClaimsPrincipalExtensions.cs` moved the navigation-filter and `HasPermissionClaim` lines.
Revised 2026-11-04: Blazor pages gate on a capability with `[HasPagePermission(p)]`, the page-side
twin of `NavItem.RequiredPermission`; ADC's conference management pages adopt it.
Revised 2026-11-23: grant counts re-enumerated (ADC Engagement defines four permissions, ADC
Identity aliases four framework administration capabilities, and both apps' grant maps add framework
`ManageFeatures` or `ViewAuditTrail`), and the role-level second-factor setting is recorded as a
host-supplied role string that withholds a listed role, and the permission claims it alone carried,
from a validated bearer principal without MFA.
Revised 2026-12-06: anchors refreshed after source edits moved the token-issuance, claim-type,
navigation-filter, grant-registration, role-change and device-controller lines.
Revised 2026-12-08: the trade-offs record the fitness rules that now catch a named permission
missing from the declared set (forward direction only, action-level attributes only where
declared) and a governed Blazor page that loses its capability gate (pages a subclass maps only;
ADC pins its management pages with a local test), note that existing controller gates are pinned
per controller while no generic rule flags a new one, and the Decision names ADC Engagement's
grant registration and Store's three-map token composition.
Revised 2026-12-23 (MMCA.Common v1.352.0): a changed role also reaches the menu and the page gates of an open
app at its next token refresh (ADR-051, Revision 2026-12-23).
Revised 2027-01-01: Store defines twelve permissions (`ReportsView` added in Sales), and the Decision
names the non-`perm:` policies the framework registers itself.

## Context
The default answer in ASP.NET Core is pure role-based access control (RBAC): an endpoint declares
`[Authorize(Policy = "RequireOrganizer")]` against a named policy that calls `RequireRole(...)`, and a
framework offering that model ships one such policy per role name it expects its hosts to use. That
couples every guarded endpoint to a role *name*, and it has two concrete failure modes:

- **Reshaping who-can-do-what means editing endpoints.** Splitting a coarse role into a narrower one
  (for example, a content editor who may curate the session catalog but not manage events, rooms, or
  the organizer session-selection workflow) forces either touching every affected `[Authorize]`
  attribute or granting the new role more than it should have.
- **The capability a route needs is implicit.** "Requires Organizer" does not say *which* capability
  the route exercises, so the same capability guarded in several places drifts.

Endpoints should depend on **capabilities** (fine-grained permissions) rather than role names, with
the role-to-capability mapping declared in one place, and a host should be free to invent whatever
roles its domain needs without the framework having an opinion on their names.
Amended 2026-12-05: the HTTP policy handler and the CQRS gate evaluate one rule, `ClaimsPrincipal.HoldsPermission` (authenticated AND (permission claim OR a registry-granted role)). See the Revision (2026-12-05) at the end.

## Decision
Authorize on **capabilities resolved from roles**: a permission layer over RBAC, and the framework's
one authorization model. Nothing is pre-registered per role name.

- **A central registry maps roles to permissions.** `IPermissionRegistry` / `PermissionRegistry`
  (`MMCA.Common.Shared.Auth.Permissions`) answer "does any of these roles grant this permission?" from an
  immutable `FrozenDictionary` snapshot. It is the single place that knows which roles confer which
  capabilities, so endpoints stay decoupled from role names (role keys compared case-insensitively,
  permission values ordinally).
- **Modules declare grants additively.** `AddPermissions(builder => builder.Grant(role, ...))`
  (`MMCA.Common.API`) accumulates grants into one shared `PermissionRegistryBuilder`; grants from
  different modules union, so each module declares only the permissions it owns. The registry is
  built lazily on first resolve, after every module has contributed.
- **Endpoints require a capability, not a role.** `[HasPermission("conference:sessions:manage")]`
  (a `HasPermissionAttribute : AuthorizeAttribute`) names the capability. It maps to an on-demand
  authorization policy named `perm:{permission}`: `PermissionPolicyProvider` materializes that policy
  (`RequireAuthenticatedUser()` + a `PermissionRequirement`) the first time it is requested, so there
  is no per-permission named-policy registration. Every non-`perm:` policy name falls through to
  `DefaultAuthorizationPolicyProvider` (`PermissionPolicyProvider.cs`), so a policy a host
  registers itself still resolves the usual way. The framework's own named policies resolve through the
  same path, and none is keyed to a role name: `AddUIShared` registers the notification and two-factor
  page policies and one `page-perm:{permission}` policy per permission a page declares
  (`MMCA.Common.UI/DependencyInjection.cs`, `PagePermissionPolicyConfigurator`), and the opt-in
  `AddServiceTokenAuthentication` registers `InternalCallerPolicy` and `ServiceCallerPolicy`
  (`MMCA.Common.Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs`).
- **Two grant sources.** `PermissionAuthorizationHandler` succeeds when the principal carries the
  permission directly (an explicit `AuthClaimTypes.Permission` claim, `"permission"`) **or** holds a
  role the registry grants it (roles gathered from `ClaimTypes.Role`, `"role"`, or `"roles"` so it
  works whether or not inbound-claim mapping is on). Baking permissions into the token is therefore
  optional: role-derived resolution is the default.
- **Grants are the host's to declare.** `AddAuthorizationPolicies()`
  (`MMCA.Common.API/Authorization/AuthorizationExtensions.cs`) wires the handler, the policy
  provider, an empty shared registry and the role-level second-factor requirement (inert
  while its role list is empty), so any host that configures authentication gets the mechanism for
  free; it grants nothing beyond explicit claims until a host calls `AddPermissions(...)`.
- **Framework-owned endpoints state a capability too.** The notification endpoints that ship in
  `MMCA.Common.API` carry `[HasPermission(NotificationPermissions.Manage)]`
  (`Controllers/Notifications/NotificationsController.cs`, the `notifications:manage` constant in
  `MMCA.Common.Shared/Notifications/NotificationPermissions.cs`), so which of a host's roles may broadcast is
  a grant that host makes rather than a role name the framework picked. ADC grants it to `Organizer` alone
  (`MMCA.ADC.Notification.Shared/Authorization/NotificationPermissionGrants.cs`, applied from
  `MMCA.ADC.Notification.API/DependencyInjection.cs`).

Adoption is asymmetric and that is intentional: a module declares as many capabilities as its own surface
needs. ADC's Conference module defines twelve (`ConferencePermissions.cs`, enumerated in `All`; the twelfth,
`SpeakersLink`, is Organizer-only and deliberately kept out of the curation subset), including a curation
subset (`ContentManagement`: sessions, speakers, categories, sponsors, partners, activities, session assets)
granted to the app's own `ContentEditor` role constant
(`MMCA.ADC.Conference.Shared/Authorization/ConferencePermissionGrants.cs`), while `Organizer` holds the whole
set plus the framework's `AdministrationPermissions.ManageFeatures` (applied from
`MMCA.ADC.Conference.API/DependencyInjection.cs`); its Engagement module defines four
(`engagement:live:manage` gating the conference-day live-poll management endpoints,
`engagement:checkin:manage` gating QR badge check-in and the attendance rollup,
`engagement:points:view-overview` gating the organizer points rollup, `engagement:tickets:manage` for the
ticket roster, in `EngagementPermissions.cs`, all four in `All`), granted to `Organizer` together with
`ManageFeatures` (`EngagementPermissionGrants.cs`, applied from
`MMCA.ADC.Engagement.API/DependencyInjection.cs`); and its Identity module defines `identity:users:read`, the
only member of its `IdentityPermissions.All`
(`MMCA.ADC.Identity.Shared/Authorization/IdentityPermissions.cs`). Four framework administration capabilities
are aliased there (`UsersManage`, `RolesManage`, `UsersViewAs`, `ClientsManage`) but stay out of `All`,
because `All` lists only the capabilities ADC itself defines; the module's grant map hands `Organizer` the
module set plus those four by name and the framework's `AdministrationPermissions.ViewAuditTrail`
(`IdentityPermissionGrants.cs`, applied from `MMCA.ADC.Identity.API/DependencyInjection.cs`). MMCA.Store
defines twelve of its own across three modules: six in Catalog (`CatalogPermissions.cs`), four in Sales
(`SalesPermissions.cs`) and two in Identity (`IdentityPermissions.cs`, listed in `All`; a third constant,
`RolesManage`, aliases the framework's `ManageRoles` and stays out of `All`), each module granting its whole
set plus the framework's `AdministrationPermissions.ViewAuditTrail` to its own `Admin` role constant from a
grant map in its Shared project (`CatalogPermissionGrants.cs`, `SalesPermissionGrants.cs`,
`IdentityPermissionGrants.cs`) that its API registration passes to `AddPermissions(...)`
(`MMCA.Store.Catalog.API/DependencyInjection.cs`, `MMCA.Store.Sales.API/DependencyInjection.cs`,
`MMCA.Store.Identity.API/DependencyInjection.cs`). Both Identity grant maps name the framework administration
capabilities beside the module's own `All` explicitly, by value rather than always by the framework constant:
ADC names its four through its aliases next to `AdministrationPermissions.ViewAuditTrail`
(`IdentityPermissionGrants.cs`), and Store names `AdministrationPermissions.ManageUsers` and `ViewAuditTrail`
directly and `ManageRoles` through its `RolesManage` alias (`IdentityPermissionGrants.cs`). The registry,
handler and policy provider are covered by framework tests, and the ADC grant tables (Conference, Engagement
and Identity) by dedicated grant tests
(`MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.Shared.Tests/Authorization/IdentityPermissionGrantsTests.cs`).

**Role vocabulary is the app's, not the framework's.** MMCA.Common declares no role names at all: a
role string reaches framework code only when a host supplies it, as the key it hands to
`AddPermissions(...)` or as a role-valued setting on a framework gate. The framework's own
navigation entries gate on `NavItem.RequiredPermission`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/NavItem.cs`, matched against the
`permission` claim at `.../UI/Layout/NavMenu.razor.cs`), the notification entry on
`NotificationPermissions.Manage`
(`.../UI/Notifications/NotificationUIModule.cs`). The role-valued settings are all host-supplied
and empty by default: the signed-in-devices entry narrows to `LayoutSettings.SessionsNavRequiredRole`
when one is configured (`.../UI/Common/Settings/LayoutSettings.cs`, checked with `IsInRole` at
`.../UI/Layout/NavMenu.razor.cs`), a host's own `NavItem.RequiredRole` is honoured,
the roles that must present a second factor are a host-supplied list
(`Authorization:MultiFactor:RequiredForRoles`, `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/TwoFactor/MultiFactorAuthorizationSettings.cs`), the
owner-or-admin bypass role is required configuration a host supplies
(`OwnerOrAdminFilterOptions.BypassRole`, `.../API/Authorization/OwnerOrAdminFilterOptions.cs`; [ADR-033](033-resource-ownership-authorization.md)), the public output-cache policy takes its bypass
roles as an argument (`.../API/Caching/OutputCacheOptionsExtensions.cs`), and the UI test
helper takes the role as an argument
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/TestPrincipal.cs`). So each app
owns its `RoleNames` constants in its Identity module's Shared project and each module's grants map
those constants to that module's permissions.

**Access tokens carry the capabilities, and both gates honour them.** `TokenService` resolves the
host's `IPermissionRegistry`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs`) and writes one
`permission` claim (`AuthClaimTypes.Permission`, `MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/AuthClaimTypes.cs`) per permission granted to the
token's role, ordinally ordered and never duplicating a claim the caller already supplied
(`TokenService.cs`); stored grants ([ADR-116](116-identity-completions-opt-in.md)) ride along
because the registry it resolves is the layered one. The HTTP policy handler and the CQRS `AuthorizationGate`
evaluate one rule, `ClaimsPrincipalExtensions.HoldsPermission` (amended 2026-12-05): the principal is
authenticated AND either carries the permission as a claim or holds, in its own role claims, a role
the registry grants it (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`, the gate at `MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/AuthorizationGate.cs`).
One qualification: when a host lists a role under `Authorization:MultiFactor:RequiredForRoles` and
the session carries no `mfa` claim, the API withholds that role, and the permission claims it alone
carried, from the validated bearer principal, marking each with `MultiFactorWithheldRole` /
`MultiFactorWithheldPermission` (`.../Shared/Auth/AuthClaimTypes.cs`); the token still carries
them, but the request's principal goes without them until a second factor is presented.

That claim is what makes the model work when the modules run as separate services. The host that mints
tokens (the Identity service) has to register every module's compiled grants, so a token carries the
full permission set rather than only the Identity module's; stored grants live in that one host and
reach the other services through the claims alone. A module therefore declares its role-to-permission
grants in its own Shared project and registers them twice: in its own host, and in the Identity host
(ADC's Identity service composes the Identity, Conference, Engagement and Notification maps in
`ApplyAll`, `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Authorization/TokenPermissionGrants.cs`, registered; Store's Identity service composes its Identity, Catalog and Sales maps in
`ApplyAll`, `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Authorization/TokenPermissionGrants.cs`, registered).
A permission change is visible after the next sign-in. A role change is visible at the next refresh, in the open app too since v1.352.0 (ADR-051):
`SetRolesAsync` saves the role and leaves the refresh sessions live, and the refresh path mints from the
stored role
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Administration/UserAdministrationServiceBase.cs`, `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/RefreshSessionRevocation.cs`). An access
token already issued keeps its claims until it expires.

## Rationale
- **Capabilities decouple endpoints from roles.** A route says what it *does*
  (`conference:sessions:manage`), and who may do it is a registry decision, so adding `ContentEditor`
  with a strict subset of the organizer's capabilities is a grant change, not an endpoint sweep. That
  subset is exactly the distinction role checks cannot express cleanly and is what makes the
  indirection earn its keep.
- **One place to read and change policy.** Grants live in module registration, not scattered across
  controllers; the registry is immutable and thread-safe once built.
- **Grants compose per module.** The per-module union means no module needs to know another's
  permissions, and a module that declares none contributes nothing, so a host takes the model on
  module by module rather than in one sweep.

## Trade-offs
- **It is still RBAC, not ABAC.** The model resolves role to permission; it does not evaluate
  resource or attribute conditions. Per-resource ownership ("a customer may read only their own
  data") stays a separate concern (`OwnerOrAdminFilter`), and a route needing both composes the two.
- **Another indirection to keep honest.** A capability check is only as good as its grant; a missing
  or wrong `Grant(...)` silently denies or over-permits. A fitness rule catches most missing grants:
  `PermissionCoverageTestsBase.NamedPermissions_ShouldBe_GrantedToARole`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Api/PermissionCoverageTestsBase.cs`)
  fails when a permission a controller, page, MCP tool or menu entry names is missing from the
  subclass's declared set. MMCA.ADC and MMCA.Store subclass it against their granted permissions
  (each repo's `Api/PermissionCoverageTests.cs`); MMCA.Common subclasses it against the framework's
  own permission constants, since it grants no role anything
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Api/PermissionCoverageTests.cs`, set); MMCA.Helpdesk opts out because its seed grants no role anything. Method-level
  attributes are read only where they are declared
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Api/ArchitectureRules.PermissionCoverage.cs`),
  so an action-level permission an app controller inherits from a framework base controller is not
  checked against the app's grants. The rule checks the forward direction only
  (`PermissionCoverageTestsBase.cs`), so a wrong or over-broad grant is still caught only by
  the registry and grant tests.
- **Opt-in per endpoint.** A route that should state a capability but carries a bare `[Authorize]` is
  authenticated-only. For Blazor pages a subclass can pin the gate:
  `PagePermissionRouteAuthorizationTestsBase.GovernedPages_RequireDeclaredPermission`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Api/PagePermissionRouteAuthorizationTestsBase.cs`)
  fails when a page the subclass maps to a permission lacks `[HasPagePermission]` for it or carries
  `[AllowAnonymous]`. It governs only the pages a subclass maps explicitly (MMCA.Store's Catalog, Identity and Sales UI test projects subclass it, for example
  `MMCA.Store/Tests/Modules/Catalog/MMCA.Store.Catalog.UI.Tests/CatalogRouteAuthorizationTests.cs`).
  MMCA.ADC pins its Conference management pages with an ADC-local test instead,
  `ManagementRouteAuthorizationTests.ManagementPages_RequireTheirConferencePermission`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/ManagementRouteAuthorizationTests.cs`, a floor of 28 pages), which sits on `RouteAuthorizationTestsBase` and does not
  check `[AllowAnonymous]`. On the API side, ADC and Store pin `[HasPermission]` on specific
  controller actions with per-controller unit tests (for example
  `MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.API.Tests/Controllers/CheckInsControllerTests.cs`, `MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.API.Tests/Controllers/OrdersControllerTests.cs`),
  so an existing gate that regresses is caught, but no generic rule flags a new controller that
  carries a bare `[Authorize]` where it should state a capability: the same
  audit-the-inventory caveat as ADR-005 (`IAnonymizable`) and ADR-017 (`[Idempotent]`). Some routes
  are deliberately in that category (a signed-in user managing their own device installations, `DevicesController.cs`), which is what makes the endpoint inventory a judgement call rather
  than a rule a test could assert.
- **Grants must be registered before the host is built.** The registry is built once on first
  resolve; an `AddPermissions(...)` call after it has been materialized is not seen. Permission
  strings are also stringly-typed, mitigated by exposing them as constants (for example
  `ConferencePermissions`).

## Revision (2026-09-07)
Permission-based authorization is unchanged. What changed is the **default for an endpoint that
declares nothing** (SEC-Common-16 / SEC-ADC-03).

1. **An undecorated endpoint now requires an authenticated caller.** `AddAuthorizationPolicies`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/AuthorizationExtensions.cs`, and the configurable overload) registers `FallbackAuthorizationHandler`
   (class at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/Fallback/FallbackAuthorizationHandler.cs`)
   and sets `AuthorizationOptions.FallbackPolicy` from the bound options.
   `FallbackAuthorizationOptions.Enabled` defaults to `true`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/Fallback/FallbackAuthorizationOptions.cs`).
   Framework and static surfaces are exempt by path prefix rather than by attribute:
   `DefaultExemptPathPrefixes` covers the Blazor framework files and circuit, static asset
   roots, health probes and well-known documents, and a host can extend the list through
   `ExemptPathPrefixes`. The documented opt-out is
   `AddAuthorizationPolicies(options => options.Enabled = false)` (`AuthorizationExtensions.cs`).
2. **The rule this makes explicit: declare anonymity.** Public means `[AllowAnonymous]` or
   `.AllowAnonymous()` on the endpoint, not the absence of an attribute. The framework's own public
   surface says so (the `OAuthControllerBase` challenge and completion actions, the credential and
   landing pages in `MMCA.Common.UI`, the Aspire health endpoints). A YARP gateway is the one host
   that cannot express it as an attribute: a proxied route carries no endpoint metadata of its own,
   so a public route declares `"AuthorizationPolicy": "anonymous"` in its route config. A Blazor page
   is unaffected at the component level, because `AuthorizeRouteView` reads attributes and ignores
   the fallback policy.
3. **A fitness gate that can see the undecorated case.** `AnonymousEndpointTestsBase` already
   allow-listed endpoints marked `[AllowAnonymous]`; it now also enumerates every concrete controller
   and routable page carrying **no** authorization attribute at all and asserts that set against a
   second allow-list: `Endpoints_DeclareAnAuthorizationDecision`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Api/AnonymousEndpointTestsBase.cs`),
   opted into per repo through `RequireExplicitAuthorizationDecision` (default `false`), with
   the allow-list and a staleness check. MMCA.Common holds itself to it. The
   opt-in is deliberate: a consumer adopting the fallback policy fixes its endpoints first and turns
   the gate on last, and until then the runtime behaviour is already the safe one.

## Revision (2026-10-01)
No decision or rationale changed: the framework still declares no role names and still gates its own
endpoints and navigation on capabilities. The role-vocabulary paragraph now records accurately where a
host-supplied role string reaches framework code beyond `AddPermissions(...)`: the optional
`LayoutSettings.SessionsNavRequiredRole`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Settings/LayoutSettings.cs`, read at
`MMCA.Common/Source/Presentation/MMCA.Common.UI/Layout/NavMenu.razor`), a host's
`NavItem.RequiredRole` (`NavMenu.razor`), `OwnerOrAdminFilterOptions.BypassRole`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/OwnerOrAdminFilterOptions.cs`) and
the output-cache bypass roles
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheOptionsExtensions.cs`).
Citations refreshed: the registry namespace (`MMCA.Common.Shared.Auth.Permissions`, `MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Permissions/PermissionRegistry.cs`),
`AuthorizationExtensions.cs`, `NavMenu.razor`, and `TokenService.cs`.

## Revision (2026-10-06)
- ADC's Conference module now defines twelve permissions, not eleven: `SpeakersLink`
  (`conference:speakers:link`, `ConferencePermissions.cs`) is granted to `Organizer` through `All`
  (`ConferencePermissionGrants.cs`) and kept out of `ContentManagement` (still
  seven members). The Decision paragraph is updated.
- The explicit-authorization-decision gate recorded in the 2026-09-07 revision is on by default, not
  opt-in: `RequireExplicitAuthorizationDecision` defaults to `true`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Api/AnonymousEndpointTestsBase.cs`)
  and a repo opts out by overriding it to `false` (early return). All four repos hold
  themselves to it, each overriding it to `true` explicitly: MMCA.Common
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Api/AnonymousEndpointTests.cs`),
  MMCA.ADC (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Api/AnonymousEndpointTests.cs`),
  MMCA.Store (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Api/AnonymousEndpointTests.cs`)
  and MMCA.Helpdesk (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/AnonymousEndpointTests.cs`).
  Current locations in that base: `Endpoints_DeclareAnAuthorizationDecision`, the
  `EndpointsWithoutAuthorizationAttribute` allow-list, the staleness check
  `UndecoratedAllowList_HasNoStaleEntries`.
- Current locations for the fallback-policy facts recorded in the 2026-09-07 revision:
  `AuthorizationExtensions.cs` holds the configurable overload, the `FallbackAuthorizationHandler`
  registration, the `FallbackPolicy` assignment and the `Enabled = false` opt-out documentation; the handler
  class is at `Fallback/FallbackAuthorizationHandler.cs`, and `ExemptPathPrefixes` is at
  `Fallback/FallbackAuthorizationOptions.cs`.
- Current `NavMenu.razor` locations for the role-vocabulary facts recorded on 2026-10-01: the permission
  filter, `SessionsNavRequiredRole` read and checked with `IsInRole`, the
  `NavItem.RequiredRole` filter.
- Anchors in the live sections were re-verified against current source.

## Revision (2026-10-26)
Re-verified against current source. The decision, the grant model and every permission count are unchanged;
the Decision paragraph now names a Store alias it omitted.

1. Store's Identity module carries a third constant beside its two permissions: `RolesManage`
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Shared/Authorization/IdentityPermissions.cs`)
   aliases `AdministrationPermissions.ManageRoles` and stays out of `All`. Store's grant
   map names that alias rather than the framework constant, beside
   `AdministrationPermissions.ManageUsers`
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Shared/Authorization/IdentityPermissionGrants.cs`),
   while ADC names both of its aliases
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Authorization/IdentityPermissionGrants.cs`).
   The effective grants are the same framework values; the Decision paragraph now says so literally.
2. Anchors re-verified against current source: the ADC Notification grant is applied from
   `MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.API/DependencyInjection.cs`.

## Revision (2026-10-28)
Re-verified against current source. The decision, the grant model, every permission count and the navigation
filtering behaviour are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-04)
A Blazor page gates on a capability with `[HasPagePermission(p)]` from `MMCA.Common.UI`, usable in
every UI head. `AddUIShared` registers one `page-perm:<p>` policy per permission declared on a
component in `MMCA.Common.UI` or a registered UI module's assembly, discovered when the
authorization options are first built, so a host adds a guarded page with no registration call. The
policy requires an authenticated caller and checks `HasPermissionClaim`, the same check
`NavItem.RequiredPermission` makes, so a menu entry and the page it opens agree. It reads the claim
only, because a UI head has no permission registry; it suits a host whose token issuer stamps
permission claims, as ADC's Identity host does. ADC's conference management pages carry
`[HasPagePermission(ConferencePermissions.X)]` with the capability their API enforces, so a
ContentEditor opens exactly the catalog pages its grant covers.

Rejected: reusing the API's `[HasPermission]`, because MMCA.Common.UI may not reference the API
package and the MAUI head never loads it; and a UI policy provider for the `perm:` prefix, because
`AddAuthorizationPolicies` installs the API provider with `Replace` and the two would compete in a
web host that wires both. The distinct `page-perm:` prefix falls through the API provider to the
default one, which reads the registered policy.

## Revision (2026-11-23)
Re-verified against current source. The decision, the grant model, the fallback policy and the
explicit-authorization-decision gate are unchanged; several grant tables grew and one host-supplied
role setting was missing from the Decision. The earlier dated revisions keep their anchors as written.

1. ADC's Engagement module defines four permissions, not three: `TicketsManage`
   (`engagement:tickets:manage`, `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/Authorization/EngagementPermissions.cs`)
   joins the other three in `All`.
2. ADC's Identity module aliases four framework administration capabilities, all outside `All`
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Authorization/IdentityPermissions.cs`; `All`), and its grant map hands `Organizer` all four plus
   `AdministrationPermissions.ViewAuditTrail`
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Authorization/IdentityPermissionGrants.cs`).
3. Grants now add framework capabilities beside a module's own set: ADC's Conference and Engagement
   maps grant `Organizer` `AdministrationPermissions.ManageFeatures`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Authorization/ConferencePermissionGrants.cs`, `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/Authorization/EngagementPermissionGrants.cs`),
   and every Store grant map grants `Admin` `AdministrationPermissions.ViewAuditTrail`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Authorization/CatalogPermissionGrants.cs`, `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/Authorization/SalesPermissionGrants.cs`, `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Shared/Authorization/IdentityPermissionGrants.cs`).
   The Decision paragraph no longer says the two Identity grant maps have the same shape.
4. `AddAuthorizationPolicies` also wires the role-level second-factor requirement
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/AuthorizationExtensions.cs`),
   driven by the host-supplied, empty-by-default `Authorization:MultiFactor:RequiredForRoles`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/MultiFactor/MultiFactorAuthorizationSettings.cs`).
   A listed role, and the permission claims it alone carried, are withheld from a bearer principal
   without the `mfa` claim
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/MultiFactor/MultiFactorRoleWithholding.cs`), which records them under the markers
   `MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/AuthClaimTypes.cs`
   (`MultiFactorRoleWithholding.cs`). The
   role-vocabulary and access-token paragraphs now record it.
5. The code references in this ADR were re-checked against the source. The navigation filters moved to the
   code-behind, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Layout/NavMenu.razor.cs`.
   `RequireExplicitAuthorizationDecision` in `AnonymousEndpointTestsBase.cs` defaults to `true`, and each repo
   still overrides the gate to `true` explicitly (MMCA.Common
   `Tests/Architecture/MMCA.Common.Architecture.Tests/Api/AnonymousEndpointTests.cs`, MMCA.ADC
   `Tests/Architecture/MMCA.ADC.Architecture.Tests/Api/AnonymousEndpointTests.cs`, MMCA.Store
   `Tests/Architecture/MMCA.Store.Architecture.Tests/Api/AnonymousEndpointTests.cs`, MMCA.Helpdesk
   `Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/AnonymousEndpointTests.cs`).

## Revision (2026-12-05)
One registry-OR-claim rule. `ClaimsPrincipalExtensions.HoldsPermission(registry, permission)` answers
true only for an authenticated principal that carries the permission as a claim or holds a role the
registry grants it, roles read from its own role claims
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`). Its contract names the HTTP
policy handler, the CQRS gate, the admin privilege ceilings and the output-cache bypass as its
callers, and an app that gates in code calls it rather than re-spelling the two legs.
The CQRS gate now evaluates it (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/AuthorizationGate.cs`),
so an unauthenticated principal is denied there even with a permission claim or a granting role, and
`ICurrentUserService.Roles` is no longer consulted. The Decision paragraph is corrected in place.

## Revision (2026-12-06)
Re-verified against current source. The decision, the grant model, every permission count, the fallback
policy, the explicit-authorization-decision gate and the role-change refresh behaviour are unchanged.

1. The code references in this ADR were re-checked against the source. `DevicesController.cs` carries its bare
   `[Authorize]`. `SetRolesAsync` in `UserAdministrationServiceBase.cs` saves without revoking, and
   `RefreshSessionRevocation.cs` states that a role change needs no revocation because the refresh path mints
   from the stored role.

## Revision (2026-12-08)
Re-verified against current source. The decision, the grant model, every permission count, the
fallback policy and the explicit-authorization-decision gate are unchanged. Two trade-offs were
stated more broadly than current reality: fitness rules now catch a permission nobody is granted and
a governed Blazor page that loses its capability gate. The earlier dated revisions keep their anchors
as written.

1. A missing grant is caught by a fitness rule:
   `PermissionCoverageTestsBase.NamedPermissions_ShouldBe_GrantedToARole`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Api/PermissionCoverageTestsBase.cs`)
   fails when a permission named by a controller, page, MCP tool or menu entry is missing from the
   subclass's declared set (an app's granted permissions; for MMCA.Common, which grants no role
   anything, the framework's own permission constants, `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Api/PermissionCoverageTests.cs`). Method-level attributes are read only where declared
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Api/ArchitectureRules.PermissionCoverage.cs`),
   so an action-level permission inherited from a framework base controller is not checked against
   an app's grants. It checks the forward direction only (`PermissionCoverageTestsBase.cs`),
   so a wrong or over-broad grant still is not caught by it. Subclasses: MMCA.Common
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Api/PermissionCoverageTests.cs`),
   MMCA.ADC (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Api/PermissionCoverageTests.cs`)
   and MMCA.Store (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Api/PermissionCoverageTests.cs`);
   MMCA.Helpdesk opts out
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`).
   The Trade-offs bullet is narrowed accordingly.
2. A governed Blazor page cannot regress to a bare `[Authorize]`:
   `PagePermissionRouteAuthorizationTestsBase.GovernedPages_RequireDeclaredPermission`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Api/PagePermissionRouteAuthorizationTestsBase.cs`)
   requires `[HasPagePermission]` for the permission a subclass maps to each page. MMCA.Store
   subclasses it in its Catalog, Identity and Sales UI test projects
   (`MMCA.Store/Tests/Modules/Catalog/MMCA.Store.Catalog.UI.Tests/CatalogRouteAuthorizationTests.cs`, `MMCA.Store/Tests/Modules/Identity/MMCA.Store.Identity.UI.Tests/IdentityRouteAuthorizationTests.cs`, `MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.UI.Tests/SalesRouteAuthorizationTests.cs`);
   MMCA.ADC has no subclass and pins its Conference management pages with an ADC-local test
   instead (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/ManagementRouteAuthorizationTests.cs`, floor of 28, on `RouteAuthorizationTestsBase`, with no `[AllowAnonymous]`
   check). ADC and Store pin `[HasPermission]` on existing controller actions with per-controller
   tests (for example
   `MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.API.Tests/Controllers/CheckInsControllerTests.cs`, `MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.API.Tests/Controllers/OrdersControllerTests.cs`),
   but no generic rule flags a new controller, so the "Opt-in per endpoint" bullet keeps its
   judgement-call framing for the endpoint inventory.
3. The Decision paragraph now names ADC Engagement's registration,
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/DependencyInjection.cs`, and the access-token
   paragraph anchors the Identity-host composition it describes
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Authorization/TokenPermissionGrants.cs`, `ApplyAll`;
   `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Authorization/TokenPermissionGrants.cs`, whose
   `ApplyAll` composes three maps: Identity, Catalog and Sales).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-23)
No authorization rule changed. The statement that a role change is visible at the next refresh was true for
the API only; the user interface kept the old role until a restart. It now holds for both.

## Revision (2027-01-01)
Re-verified against current source. The decision, the grant model and the two grant sources are
unchanged. Store's permission count grew by one, and the Decision no longer says the framework registers
no named policy. The earlier dated revisions keep their text as written.

1. MMCA.Store defines twelve permissions, not eleven: `ReportsView` (`sales:reports:view`,
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/Authorization/SalesPermissions.cs`) joins the
   other three Sales permissions in `All`, so `SalesPermissionGrants.Apply` grants it to `Admin` with no
   change to the grant map. It gates both layers: `[HasPermission]` on the actions of
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/Reports/SalesFiguresController.cs`, the
   `Permission` of `GetSalesFiguresQuery`, `[HasPagePermission]` on the `SalesFigures.razor` page, and that
   page's menu entry in `SalesUIModule`.
2. The fall-through in `PermissionPolicyProvider.GetPolicyAsync` is unchanged, and
   `AddAuthorizationPolicies` still registers no named policy, but other framework registrations do:
   `AddUIShared` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`) registers two
   `NotificationPageRequirement` policies and the `TwoFactorPageRequirement` policy, and its
   `PagePermissionPolicyConfigurator` adds the `page-perm:` policies recorded on 2026-11-04;
   `AddServiceTokenAuthentication`
   (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs`)
   registers `InternalCallerPolicy` and `ServiceCallerPolicy`.
3. `MultiFactorAuthorizationSettings`, which item 4 of the 2026-11-23 revision places in
   `MMCA.Common.API`, is at
   `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/TwoFactor/MultiFactorAuthorizationSettings.cs`, the
   path the role-vocabulary paragraph cites.

## Related
ADR-004 (the authenticated principal and claims this keys on, including the optional `permission`
claim), ADR-008 (each extracted service authorizes independently, so the registry is wired per
service host), ADR-013 / ADR-014 (capability checks at the edge keep the handlers thin).
