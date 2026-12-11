# Permission-based authorization: capabilities over role checks

> Series: MMCA.Common · Article #24 (deep-dive) · Pillar P2/P4 · Group G08 · Rubric §11 · ADR-020 ·
> Status: grounded in `Website/docs-src/adr/020-permission-based-authorization.md`, the
> `MMCA.Common.Shared/Auth/Permissions` + `MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs` +
> `MMCA.Common.API/Authorization` + `MMCA.Common.UI/Authorization` source, the framework `TokenService` permission claims, the `NamedPermissionsAreGranted` fitness rule,
> and the ADC and Store adoption. No em dashes.

**Subtitle:** `[Authorize(Roles = "Organizer")]` couples every endpoint to a role name. The day you need
a role that can do *most* of what an organizer does but not all of it, you are editing attributes across
the codebase. Here is the capability layer that turns that into a one-line grant.

---

You start with roles, because roles are what the framework hands you. An endpoint that only organizers
may call gets `[Authorize(Policy = "RequireOrganizer")]`, and that policy calls `RequireRole("Organizer")`.
Clean enough. You add `RequireAttendee`, `RequireAdmin`, `RequireAuthenticated`, and for a while the
mapping from "who is allowed" to "which attribute" is obvious.

Then the requirement arrives that role checks cannot express cleanly. You need a *content editor*: someone
who may curate the session catalog but must not manage events, rooms, feedback questions, or the organizer
session-selection workflow. An organizer can do all of those. The new role can do exactly one slice of them.

Now look at your options with role-name checks. You can add `ContentEditor` to every
`[Authorize(Roles = "Organizer")]` on the endpoints they *should* reach, and remember to leave it off the
ones they should not, across every controller. Or you can grant `ContentEditor` the `Organizer` role and
quietly over-permit them. Both are wrong. The first is an edit-everywhere sweep that drifts the moment
someone forgets one attribute; the second hands out capabilities you specifically decided to withhold.

The deeper problem is that the endpoint says the wrong thing. `[Authorize(Roles = "Organizer")]` declares
*who*, not *what*. It never states which capability the route actually exercises, so the same capability
guarded in five places drifts into five slightly different role lists.

## Why it matters

Authorization that is coupled to role names has a fixed failure mode: reshaping who-can-do-what means
touching endpoints. Every time the org chart of your application changes (a new role, a narrower role, a
capability that moves from one role to another), you are not changing a policy in one place, you are
sweeping attributes across controllers and hoping the test suite catches the one you missed.

What you want instead is for an endpoint to declare the **capability** it requires (a fine-grained,
named permission like `conference:sessions:manage`) and for the question of *which roles confer that
capability* to live in exactly one place. Then adding a content editor with a strict subset of the
organizer's powers is a single grant edit, not an endpoint hunt, at every layer that checks capabilities. The route keeps saying what it does;
only the grant table changes.

That is RBAC with one level of indirection: roles still exist, but endpoints depend on permissions, and
a registry maps the two. Permissions are the one authorization model MMCA.Common ships: an endpoint states
the capability it needs, the registry maps roles to capabilities, and no policy name has to be
pre-registered per role.

## The MMCA answer: a registry, a builder, an attribute, and the gates that read them

The capability layer is a small set of parts, and the design goal running through all of them is that the
mechanism grants nothing until a host opts in.

**The registry is the single source of truth.** `IPermissionRegistry` (in
`MMCA.Common.Shared.Auth.Permissions`) answers one question:
`HasPermission(IEnumerable<string> roles, string permission)`, does any of these roles grant this
capability? The implementation, `PermissionRegistry`, holds an immutable
`FrozenDictionary<string, FrozenSet<string>>` from role name to its granted permissions. Role keys are
compared case-insensitively (`OrdinalIgnoreCase`); permission values are compared ordinally. The same
class is also the host's `IPermissionCatalog`, exposing the closed set of roles and permissions the code
compiled in, so an administration screen enumerates the compiled map itself rather than a hand-kept second
list. It is the one place that knows the role-to-capability mapping, so no API endpoint's authorization
attribute names a role: no controller in either app carries `[Authorize(Roles = ...)]`. ADC's 28
conference management pages and all 19 of Store's admin pages state a capability as well: they carry
`[HasPagePermission(...)]` from `MMCA.Common.UI` (`ConferencePermissions.X` in ADC; the Catalog, Identity
and Sales permissions in Store), a claim-only check of the same capability their API enforces. The
remaining routable pages are a separate layer that the registry does not govern: ADC's 14 other organizer
pages (feature flags, the two feedback pages, check-in, attendance, points, tickets, and the user, role,
support-access and machine-client administration) carry `[Authorize(Roles = RoleNames.Organizer)]`.
(Endpoint code may still read a role for a business rule rather than a gate: ADC reads
`IsInRole(RoleNames.Organizer)` in a few places, among them the speaker-sessions controller, the two
question-answer export checks and the bookmark ownership check. The live-poll and session-question
controllers instead pass their handlers a capability flag evaluated through the `perm:` policy for
`engagement:live:manage`, so any role granted that capability gets the organizer bypass.)

**Modules declare grants additively.** `AddPermissions(...)` accumulates into a shared
`PermissionRegistryBuilder`. Each `Grant(string role, params string[] permissions)` unions the new
permissions into that role's set (`HashSet.UnionWith`), so grants from different modules combine and each
module declares only the permissions it owns. The registry is built lazily on first resolve, after every
module has contributed. A module hands the call a named `Apply` method rather than an inline lambda, which
puts the whole map for that module in one readable, testable place.

```csharp
// ADC Conference module registration: one line, pointing at the module's own grant map.
services.AddPermissions(ConferencePermissionGrants.Apply);

// ConferencePermissionGrants.Apply: the entire role-to-capability map for the module.
public static void Apply(PermissionRegistryBuilder permissions)
{
    // Organizer holds every Conference capability, plus the framework's feature-flag capability.
    permissions.Grant(RoleNames.Organizer, [.. ConferencePermissions.All, AdministrationPermissions.ManageFeatures]);

    // Content editors get ONLY the catalog-curation subset: no event structure, rooms,
    // questions, session selection, or speaker-account linking. The distinction role checks
    // cannot express lives in this one grant, not scattered across per-endpoint
    // [Authorize(Roles = ...)] lists.
    permissions.Grant(RoleNames.ContentEditor, [.. ConferencePermissions.ContentManagement]);
}
```

**Endpoints require a capability, not a role.** `[HasPermission("conference:sessions:manage")]` (a
`HasPermissionAttribute : AuthorizeAttribute`) names the capability. It maps to an on-demand policy named
`perm:{permission}` (`PermissionPolicy.NameFor`). `PermissionPolicyProvider` materializes that policy the
first time it is asked for (a `RequireAuthenticatedUser()` plus a `PermissionRequirement`), so there is no
per-permission policy registration. Every policy name that does not start with `perm:` falls through to
the `DefaultAuthorizationPolicyProvider`, so a host that hand-registers a named policy still gets it.

**The handler accepts two grant sources.** `PermissionAuthorizationHandler` succeeds when the principal
either carries the permission directly as a claim, or holds a role the registry grants it. It does not
spell those two legs itself: it calls `HoldsPermission`, the framework's one registry-or-claim rule, a
public extension in `MMCA.Common.Shared`.

```csharp
// ClaimsPrincipalExtensions.HoldsPermission: one evaluation, two ways to satisfy a capability.
public static bool HoldsPermission(
    this ClaimsPrincipal? principal,
    IPermissionRegistry? permissionRegistry,
    string permission) =>
    principal?.Identity?.IsAuthenticated == true
    && (principal.HasPermissionClaim(permission)
        || permissionRegistry?.HasPermission(principal.GetRoleValues(), permission) == true);

// PermissionAuthorizationHandler.HandleRequirementAsync
if (context.User.HoldsPermission(permissionRegistry, requirement.Permission))
{
    context.Succeed(requirement);
}
```

Every read in that rule is a framework-wide definition rather than a local helper. `GetRoleValues()`
gathers roles from `ClaimTypes.Role`, `"role"`, and `"roles"`, so it works whether or not inbound-claim
mapping is on; the CQRS gate reads the same three claim types because it evaluates the same
`HoldsPermission` against `ICurrentUserService.User`. `HasPermissionClaim(...)` is the single definition
of "the token itself grants this": `HoldsPermission` calls it beside the registry check, and the Blazor
page policy and navigation filter call it alone, because a UI head holds no registry. The framework's
`TokenService` writes that claim at sign-in: every access token carries one `permission` claim for each
permission the minting host's registry grants the account's role. Both apps' Identity hosts apply every
module's grant map before minting (`AddTokenPermissionGrants()`), so a service that does not own a
module's grant map and the CQRS gate in that service both read the capability from the token rather than
from a registry they do not hold. The Blazor navigation reads it on both sides of a menu click: ADC's ten
conference management entries carry `RequiredPermission` with the same capability their pages require,
the framework's push-notifications link is gated on `notifications:manage`, and the feature-flag,
support-access and machine-client entries state a capability beside their role. ADC's remaining organizer
entries (check-in, attendance, points, tickets, users, roles) gate on the `Organizer` role. Store's admin
navigation states a capability too: eight of its nine entries carry `RequiredPermission`, and only the
orders entry gates on the `Admin` role.

**The same registry gates use cases, not just routes.** A command or query that implements
`IRequiresPermission` is checked by `AuthorizationGate.Evaluate` inside the CQRS decorator pipeline,
through that same `HoldsPermission` rule, returning a `Forbidden` error rather than throwing. So a
capability holds at the HTTP boundary and at the application boundary from one declaration, which matters
for a handler reachable from more than one entry point. Those are the two primary gates, not the only
callers: the multi-factor role policy, the output-cache bypass, the administration controllers' privilege
ceilings and ADC controllers that widen a read for a privileged caller evaluate the same rule, so a grant
honored at one boundary cannot be denied at another.

## Inert until adopted

The piece that makes this safe to add to a framework everyone consumes is that wiring it confers nothing
until a host grants something. `AddAuthorizationPolicies()` always registers the handler (via
`TryAddEnumerable`), the policy provider (via `Replace`), and an empty registry, with `IPermissionRegistry`
and `IPermissionCatalog` both forwarding to that one built instance.
The same call also installs a fail-closed fallback policy, so an endpoint that declares no authorization
metadata at all requires an authenticated caller and a deliberate anonymous route says so with
`[AllowAnonymous]`. The capability mechanism itself still confers nothing beyond explicit claims until a
host calls `AddPermissions(...)`, and any policy name that is not a `perm:` name is delegated untouched.

Adoption is a per-module decision, and every module in both real apps has made it. ADC's Conference module
defines twelve capabilities, including the seven-member `ContentManagement` subset granted to its own
`ContentEditor` role (`conference:speakers:link` stays Organizer-only, because linking a speaker to a
user account confers a speaker identity); its Engagement module defines four (among them `engagement:live:manage`, granted to
`Organizer`, gating the organizer's event-wide live-poll list, while poll authoring is checked in the
handlers so a session's assigned speakers can run their own polls); its Notification module grants the
framework's own `notifications:manage` to `Organizer`; and its Identity module defines five, four of which
alias framework-owned capabilities from `AdministrationPermissions` (`ManageUsers`, `ManageRoles`,
`ViewAsUsers` and `ManageClients`) so the shared administration controller bases can carry their own
`[HasPermission]`. MMCA.Store defines eleven of its own
across Catalog, Sales and Identity, each module granting its whole set to its own `Admin` role from its own
`AddPermissions(...)` call. Both apps' Identity hosts also call `AddStoredPermissionGrants(...)`, which
decorates `IPermissionRegistry` with a `LayeredPermissionRegistry` (the compiled grants plus stored ones,
union only) while `IPermissionCatalog` keeps enumerating the compiled set. The role vocabulary stays the
application's throughout: MMCA.Common declares no role names at all. The registry, the catalog, the handler and the policy provider carry twenty-one unit tests
between them (`PermissionRegistryTests`, `PermissionCatalogTests`, `PermissionAuthorizationHandlerTests`,
`PermissionPolicyProviderTests`), and the ADC grant maps carry dedicated grant tests of their own.

## Trade-offs, honestly

The capability indirection earns its keep on exactly the content-editor case, but it is still RBAC, and
the §11 review is explicit about the edges.

- **It is RBAC, not ABAC.** The model resolves role to permission; it does not evaluate resource or
  attribute conditions. "A customer may read only their own order" is a different concern (an
  `OwnerOrAdminFilter`), and a route that needs both composes the two. If most of your rules are
  per-resource ownership, a capability registry is not the tool you are missing.
- **A grant is only as good as the person who wrote it.** A missing or wrong `Grant(...)` denies or
  over-permits. Half of that is a build failure: the framework fitness rule behind
  `PermissionCoverageTestsBase`, which both apps subclass, fails the build when any permission a
  controller, page, MCP tool or menu entry names is granted to no role, so a gate nobody can pass never
  ships. The other half is not: the rule checks only that direction, so an over-permitting grant, or a
  grant to the wrong role, still compiles. The framework unit tests plus each app's own grant tests are
  the mitigation there.
- **Opt-in per endpoint.** A route that carries a plain `[Authorize]` states no capability and gets none
  of the benefit. This is the same audit-the-inventory caveat that soft-delete erasure and the
  `[Idempotent]` attribute carry: the mechanism is only as complete as your coverage of it.
- **Pages read the claim, not the registry.** In ADC the content-editor grant holds at both layers: a
  `ContentEditor` may call the session, speaker, category, sponsor, partner and activity endpoints, and
  the matching management pages and navigation entries gate on the same capabilities, so it sees and opens
  exactly the catalog screens its grant covers. The page check is claim-only, though, so it suits a host
  whose token issuer stamps permission claims; a role-only token never passes it. And the pages still
  gated on a role (ADC's conference-day, feedback and user and role administration pages) take a
  page-attribute and nav-entry edit to open to a new narrow role, which is exactly the sweep the API layer
  avoids.
- **Compiled grants are fixed at startup.** The registry is built once on first resolve, and building it
  seals the builder: a `Grant(...)` that arrives after that throws `InvalidOperationException` instead of
  being silently dropped, which is the price of the immutable frozen map. Grants an operator can edit without a deploy are a separate layer on top of this one, and
  they are the subject of Article 52, "Finishing identity: second factor, email confirmation and stored
  permission grants". Permission strings are also stringly typed, mitigated by exposing them as constants
  (`ConferencePermissions`) rather than scattering literals.

None of these argue for going back to `[Authorize(Roles = ...)]` everywhere. They are the boundaries of
what a capability layer is for: it decouples endpoints from role names, and it stops there.

## Apply this even without MMCA

The pattern is portable to any policy-based authorization stack:

1. **Name capabilities, not roles, on the endpoint.** `sessions:manage` says what the route does;
   `Roles = "Organizer"` says who, and who changes more often than what.
2. **Put the role-to-capability map in one place.** A registry, a config table, a database, whatever you
   can read and change in a single edit. The whole value is that reshaping access is a grant change, not a
   controller sweep.
3. **Materialize the policy on demand.** A custom `IAuthorizationPolicyProvider` that builds a
   `perm:{name}` policy lazily means you never hand-register one policy per permission, and it can fall
   through to the default provider so any policy you do register by hand survives.
4. **Accept two grant sources.** Honor an explicit permission claim if the token carries one, and fall
   back to role-derived resolution if it does not. Whether you emit permission claims at sign-in is then a
   minting decision, not an endpoint change, and emitting them lets a service that holds no grant table
   still answer the question.
5. **Make it inert until used.** Register the mechanism with an empty registry so the feature is free to
   ship and confers nothing until a module actually grants a capability.

The takeaway: **an endpoint should declare the capability it needs, and the mapping from roles to
capabilities should live in exactly one editable place. Then, wherever the gate checks a capability, the
role you did not foresee is a one-line grant, not a sweep across every `[Authorize]` you ever wrote.**

---

**What we covered:** why role-name checks couple every endpoint to the org chart and cannot express a
narrow role like a content editor, how MMCA.Common's permission layer (an `IPermissionRegistry` of
role-to-permission grants that doubles as the `IPermissionCatalog`, an additive `AddPermissions` builder
fed by per-module grant maps, a `[HasPermission]` attribute that resolves to an on-demand `perm:` policy,
and one shared rule accepting an explicit claim or a role-derived grant, evaluated by two primary gates:
the HTTP handler and the CQRS `AuthorizationGate`) decouples endpoints from roles, why it confers nothing until a host grants something,
and the honest limit that it is still RBAC, not resource-based authorization.

**Next in the series:** browser session-cookie auth for Blazor SSR, the join point that lets an `[Authorize]`
page survive an F5 without a non-validating scheme becoming your security boundary.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the 2-minute ADR-020 behind this
pattern, or `dotnet add package MMCA.Common.API` and try it.*
- ⭐ Repo: `https://github.com/ivanball/MMCA.Common`
- 📄 ADR-020 (permission-based authorization): `Website/docs-src/adr/020-permission-based-authorization.md` in the docs site.

*Tags: .NET, C Sharp, Software Architecture, Security, Authorization*

*Notes: re-verified 2026-12-11 against MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:14`; findings from the
2026-12-11 `/update-medium` audit, run wf_8bed0277-173, each re-read at source in this pass). Changes in
this pass: (a) Store's page layer: all 19 Store admin pages carry `[HasPagePermission(...)]` and no Store
`.razor` carries `[Authorize(Roles = ...)]` (Grep of `MMCA.Store/Source` `*.razor`: 19 files with
`HasPagePermission`, 0 with `Authorize(Roles`; e.g.
`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/Pages/Products/ProductList.razor:4`); the
"every Store admin page" clause left the role-gated trade-off bullet. (b) Store navigation: eight of nine
admin entries set `RequiredPermission` (`MMCA.Store.Catalog.UI/CatalogUIModule.cs:24-26`,
`MMCA.Store.Identity.UI/IdentityUIModule.cs:26-28`, `MMCA.Store.Sales.UI/SalesUIModule.cs:27-28`), only
`Nav.Orders` gates on `RoleNames.Admin` (`SalesUIModule.cs:30`). (c) The handler code block shows the
shared rule: `PermissionAuthorizationHandler` has no `Holds` method and calls
`context.User.HoldsPermission(...)`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/PermissionAuthorizationHandler.cs:24`,
non-nullable registry ctor `:13`); the rule is the public extension
`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs:154-160` ("ONE
registry-OR-claim rule", `:141`), semantics unchanged. (d) The CQRS gate calls
`currentUser.User.HoldsPermission(...)`
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/AuthorizationGate.cs:48`), so it
reads roles through `GetRoleValues()` (`ClaimsPrincipalExtensions.cs:160`), not `ICurrentUserService.Roles`;
`HasPermissionClaim` (`ClaimsPrincipalExtensions.cs:129`) is called beside the registry check at `:159`,
and alone by `MMCA.Common.UI/Authorization/PagePermissionAuthorizationHandler.cs:22` and
`MMCA.Common.UI/Layout/NavMenu.razor.cs:125`. (e) "Two gates" reworded to one shared rule with two primary
gates; other `HoldsPermission` callers: `MultiFactorRoleAuthorizationHandler.cs:56`,
`PublicEndpointOutputCachePolicy.cs:256`, `RolesAdminControllerBase.cs:189`,
`MachineClientsControllerBase.cs:189`, `UsersAdminControllerBase.cs:433` (all under
`MMCA.Common/Source/Presentation/MMCA.Common.API`), ADC `SpeakersController.cs:371` and
`SessionAssetsController.cs:84` (plus ADC's Identity gRPC services `AttendeesGrpcService.cs:82`,
`VerifiedUserLookupGrpcService.cs:46`). (f) Organizer bypass: the live-poll and session-question
controllers pass a capability flag from `LiveCallerRights.CanManageLiveAsync`
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Authorization/LiveCallerRights.cs:37`, the
`perm:` policy for `EngagementPermissions.LiveManage` at `:41`; callers `LivePollsController.cs:187,199`,
`SessionQuestionsController.cs:117,227,258`); `IsInRole(RoleNames.Organizer)` remains at
`BookmarksController.cs:70` (inline ownership check), `SpeakerSessionsController.cs:50`,
`EventQuestionAnswersController.cs:235` and `SessionQuestionAnswersController.cs:235` (also in four
Conference question-answer handlers and `SpeakerDTOMapper.cs:41`, hence "among them"). (g) Late grants:
`PermissionRegistryBuilder.Build()` seals the builder
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Permissions/PermissionRegistryBuilder.cs:64`) and a later
`Grant` throws `InvalidOperationException` (`:37-41`), pinned by
`Grant_AfterBuild_Throws_AndLeavesTheBuiltRegistryUnchanged`
(`MMCA.Common/Tests/Core/MMCA.Common.Shared.Tests/Auth/Permissions/PermissionRegistryTests.cs:18`).
(h) Framework unit tests: 21, all `[Fact]` (Grep count: `PermissionRegistryTests` 8,
`PermissionCatalogTests` 6, `PermissionAuthorizationHandlerTests` 4, `PermissionPolicyProviderTests` 3).
Anchors re-read this pass: Conference registration
`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/DependencyInjection.cs:43`; ADC
`MMCA.ADC.Identity.Service/Program.cs` `AddTokenPermissionGrants` `:225`, `AddStoredPermissionGrants`
`:233`; Store `MMCA.Store.Identity.Service/Program.cs` `:108` and `:112`. Prior pass (2026-11-25, v1.319.0;
its anchors superseded by the ones above where they moved): (1) the
page layer: 28 ADC conference management pages carry `[HasPagePermission(...)]` (Grep of ADC `*.razor`,
28 files under `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/`), the attribute at
`MMCA.Common/Source/Presentation/MMCA.Common.UI/Authorization/HasPagePermissionAttribute.cs:19`, claim-only
per `:8-15`, policy handler `MMCA.Common.UI/Authorization/PagePermissionAuthorizationHandler.cs:22`; ADR-020
revision 2026-11-04 at `Website/docs-src/adr/020-permission-based-authorization.md:317-333`. The "37
Organizer pages" count became 14 (Grep: `FeatureFlagList.razor:2`, `OrganizerEventFeedback.razor:2`,
`OrganizerSessionFeedback.razor:2`, `CheckInScan.razor:2`, `OrganizerAttendance.razor:2`,
`OrganizerPointsOverview.razor:2`, `TicketInsights.razor:2`, `TicketRoster.razor:2`, Identity
`RoleEdit.razor:2`, `RoleList.razor:2`, `MachineClients.razor:2`, `SupportAccess.razor:2`,
`UserDetail.razor:2`, `UserList.razor:2`); the Store page statement of that pass is superseded by (a)
above. (2) Navigation:
ADC's ten management entries gate on `RequiredPermission: ConferencePermissions.X`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/ConferenceUIModule.cs:79-88`, rationale
`:26-28`); feature flags carry role plus `ManageFeatures` (`:92`), support access and machine clients
role plus permission (`MMCA.ADC.Identity.UI/IdentityUIModule.cs:39,44`); Engagement entries and Users /
Roles stay role-only (`EngagementUIModule.cs:39-42`, `IdentityUIModule.cs:28,34`); the nav filter calls
`HasPermissionClaim` (current anchor in (d) above). (3) "both gates call `HasPermissionClaim`" widened to
the page and nav checks (current anchors in (c) and (d) above). (4) The "not enforced by a
fitness rule" trade-off is closed: `ArchitectureRules.NamedPermissionsAreGranted`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Api/ArchitectureRules.PermissionCoverage.cs:49`,
forward direction only per `:39-40`), subclassed by
`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Api/PermissionCoverageTests.cs:35` and
`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Api/PermissionCoverageTests.cs:34`; the bullet
now states the unchecked reverse direction. (5) The "governs the API, not the pages" trade-off became
"pages read the claim, not the registry": ContentEditor reaches the catalog pages (the page code-behinds
name `ContentEditor`, Grep of `MMCA.ADC.Conference.UI`, e.g. `Pages/Speakers/SpeakerList.razor.cs`). (6) The
grant code block's Organizer line matches
`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Authorization/ConferencePermissionGrants.cs:53`
(ContentEditor `:54`, the block still omits `ArgumentNullException.ThrowIfNull` at `:51`), registered at
`DependencyInjection.cs` (current anchor above). (7) The handler code block (superseded by (c) above).
(8) Engagement defines four
permissions, not three (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/Authorization/EngagementPermissions.cs:17,24,31,38`,
`All` `:41-47`). (9) Identity defines five, four of them framework aliases
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Authorization/IdentityPermissions.cs:13,26,41,52,64`,
`All` `:73-76`). Carried from earlier audits' confirmed sets without a fresh read in the 2026-12-11
pass: the Engagement Organizer
grant (`EngagementPermissionGrants.cs:42`) and the live-poll gate (`LivePollsController.cs:152`, plain
`[Authorize]` at `:40`), the Notification grant, Store's eleven permissions, and the registry, builder,
policy-provider, `TokenService`, `LayeredPermissionRegistry` and fallback-policy statements. Earlier
passes (2026-10-02, 2026-10-08, 2026-10-22, 2026-10-29) established the token-claim paragraph, the
twelve Conference capabilities with the Organizer-only `SpeakersLink`, the single-endpoint scope of
`engagement:live:manage`, the `IsInRole` organizer-bypass reads in ADC controllers, and the
`AddStoredPermissionGrants` layering; their anchors are superseded by the ones above where they moved.
RBAC-not-ABAC framing per `Website/docs-src/governance/common-ArchitectureScorecard.md` section 11.*

- Full series index: https://ivanball.github.io/writing.html
