# ADR-137: Read-Only View-As Support Access (Reasoned, 15 Minutes, Visible to the User)

## Status
Accepted (2026-11-07). Ships in the MMCA.Common release after v1.277.0. Off by default (`ViewAs:Enabled`,
`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/ViewAs/ViewAsSettings.cs`); a consumer opts in per host.
Revised 2026-11-23: the refusal list now names the service-account and locked-account refusals and the table
gate names its `ViewAs:DataSourceName` condition. Revised 2026-12-06: the erasure handler now requires the
grant store rather than taking it optionally, the table gate is named as the `ViewAsGrantModelContributor`
rather than `ApplicationDbContext`. Revised 2026-12-08: v1.340.0 split `ApplicationDbContext` into partial
files. Revised 2026-12-18: the overlay cookie's value is recorded as DataProtection-protected, the read-only
marker as carried onto deferred work, the grant-ended marker as a cross-service key, and the short-lived mint
as a member every `ITokenService` must implement. Revised 2026-12-22: point 3 no longer says the framework has
no audit-event API (`IAuditTrailWriter` exists; a grant does not use it). Revised 2026-12-23 (MMCA.Common
v1.352.0): old grants are also deleted by the scheduled change-history cleanup, because a sweep that rides on
the next grant never runs when nobody starts one. Revised 2027-01-01: the standard-claims trade-off names the
tenant claim, which a view-as token does not carry, so a host that resolves its tenant from the claim alone
refuses view-as requests by default.

## Context
A support or operations user who is asked "why does my screen look like this" cannot see what one
user sees without that user's password, and MMCA had no staff access path at all. Writing one raises
four forces:

- **The account holder must be able to tell.** Access that only an operator can see is access the user
  has to take on trust. The record of it has to be somewhere the user already looks.
- **Nothing may be written in the user's name.** Several writes never pass through a command handler
  (sign-in, refresh, password and preference changes, device registration), so a check in the CQRS
  pipeline alone ([ADR-014](014-cqrs-decorator-pipeline.md)) would leave them open.
- **"Impersonating" is taken.** `ImpersonatingCurrentUserService` and `ScopedUserOverride` restore a
  background identity onto an outbox or job scope
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/ImpersonatingCurrentUserService.cs`),
  which is a different thing. This feature is called view-as everywhere: permission `users:view-as`,
  claim `act_sub`, settings section `ViewAs`.
- **The staff user's own web session must survive.** On a web host behind the same-origin proxy
  ([ADR-131](131-same-origin-api-proxy.md)) the browser holds one session in HttpOnly cookies; replacing
  it would sign the staff user out of their own account.

## Decision
**A permission-gated, reasoned, at most 15-minute, never-renewed token carrying `act_sub`; reads
only, enforced at the HTTP method and at the command; each grant is a row the viewed user sees in
their sign-in history; off by default.**

1. **Permission and reason.** `POST {userId}/view-as` on `UsersAdminControllerBase`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/UsersAdminControllerBase.cs`)
   requires `users:view-as` (`AdministrationPermissions.ViewAsUsers`, `MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Permissions/AdministrationPermissions.cs`) on
   top of the class-level `users:manage` (`UsersAdminControllerBase.cs`; `AdministrationPermissions.cs`). The body is `StartViewAsRequest(Reason)`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Requests/AdministrationRequests.cs`), and a
   reason of 10 to 500 characters after trimming is required
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/ViewAsGrant.cs`). The action
   is `[NonIdempotent]` (`UsersAdminControllerBase.cs`): every call is a new grant row.
2. **Refusals.** The caller's own account (`ViewAs.Self`, `ViewAsGrant.cs`); an account the
   consumer's resolver does not find (`ViewAs.TargetNotFound`) or reports soft-deleted
   (`ViewAs.TargetDeleted`); a machine client's service account (`ViewAs.TargetIsServiceAccount`,
   Forbidden, [ADR-140](140-machine-clients-oauth-client-credentials.md)); a locked account (`ViewAs.TargetLocked`, refused unconditionally, `ViewAsService.cs`; the lock also writes the soft-deleted-user
   marker, which refuses the account's tokens only while it lives, max(access-token lifetime plus
   clock skew, 20 minutes), `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/SoftDeletedUserCache.cs`); and an account whose
   role itself holds `users:view-as` (`ViewAs.TargetIsStaff`), so staff cannot view each other
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/ViewAs/ViewAsService.cs`). A host
   that enabled view-as but registered no `IViewAsSubjectResolver` refuses every grant
   (`ViewAs.NotConfigured`).
3. **The `ViewAsGrant` row is the audit record.** The field audit trail
   ([ADR-075](075-audit-trail.md)) records entity changes on its own, and its explicit-event writer
   (`IAuditTrailWriter`) is never called for a grant, so the row
   (`Id`, `StaffUserId`, `TargetUserId`, `Reason`, `GrantedAt`, `ExpiresAt`, `EndedAt`; `ViewAsGrant.cs`; plus the `StaffDisplay` and `TargetDisplay` email snapshots, see the support access log revision) is it. It is written before the token is minted, so no token exists without
   its row (`ViewAsService.cs`). It is a flat bookkeeping record like `RefreshSession`,
   with no soft-delete flag, so no query filter hides it from the per-request check
   (`ViewAsGrant.cs`).
   Rows are kept `ViewAs:RetentionDays` (default 90, `[Range(1, 3650)]`, `ViewAsSettings.cs`),
   matching the audit trail's default
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSettings.cs`),
   and swept on each new grant (`ViewAsService.cs`) and, since v1.352.0, by the scheduled change-history
   cleanup (Revision 2026-12-23).
4. **The token: no `sid`, no `mfa`, at most 15 minutes.** `ViewAsService` mints through
   `ITokenService` directly, without the `AccessTokenContext` that gives a sign-in token its session
   claims ([ADR-097](097-multi-device-refresh-sessions.md)), so the token carries
   no `sid` and no `mfa` claim and opens no refresh session (`ViewAsService.cs`). It carries the
   viewed account's standard claims plus `act_sub` (the staff user, `MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/AuthClaimTypes.cs`) and `vag` (the grant id) (`ViewAsService.cs`). Its lifetime is min(15 minutes, the configured access-token
   lifetime) (`ViewAsGrant.MaxLifetime`, `ViewAsGrant.cs`, and the clamp),
   minted by `ITokenService.GenerateShortLivedAccessToken`, which the framework's `TokenService`
   honors exactly
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs`).
5. **Never renewed, never chained.** Nothing mints a refresh token for it, the proxy never refreshes or
   replays it (point 9), and a grant request made under a view-as token is a non-safe method the guard
   refuses (point 6), so a view cannot start another view.
6. **The guard is always in the pipeline and fails closed.** `ViewAsGuardMiddleware` is the
   `ViewAsGuard` step, after `SoftDeletedUserFilter` and before `Authorization`, added whether or not
   view-as is enabled
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs`; `MiddlewarePipelineStepNames.cs`). A request without `act_sub` passes after one claim lookup
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ViewAsGuardMiddleware.cs`). For a
   view-as request:
   - while `ViewAs:Enabled` is false, 401, so a token minted before the switch was turned off reaches
     nothing;
   - any method other than GET, HEAD or OPTIONS, 403, except a POST to the
     action marked `[ViewAsEndEndpoint]` or to an endpoint marked
     `ViewAsReadOnlyEndpointAttribute` (see the 2026-11-08 revision);
   - the grant must exist, name this staff user and this account, and be neither ended nor expired
     (`ViewAsService.cs`; `ViewAsGrant.IsActiveAt`, `ViewAsGrant.cs`), else 401
     (`ViewAsGuardMiddleware.cs`). On a host with `ViewAs:HostsGrantStore` true the check is one
     uncached primary-key read per view-as request, because a cached "live" answer on one replica
     would outlive an End handled on another; on a service without the store it is the token's own
     expiry plus the shared-cache grant-ended marker (see the multi-service
     revision). A store or cache error, a missing `IViewAsService` or a missing cache answers 401,
     unlike
     `SoftDeletedUserMiddleware`, which fails open ([ADR-047](047-soft-deleted-user-session-revocation.md)).
7. **The outermost command decorator.** `ViewAsCommandDecorator` refuses every command with
   `Auth.ViewAsReadOnly` (Forbidden) while the caller carries `act_sub`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/ViewAsCommandDecorator.cs`),
   and heads the outermost-first command list, which `DecorateInExecutionOrder` applies innermost
   first, so it is decorated last and runs first
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`). That covers a command
   sent from a GET handler or a hub method, and a refused command does no flag, permission, logging,
   validation or transaction work. Work deferred from a view-as request (an internal command, an outbox
   row, a broker message) stays read-only too: the captured origin carries `act_sub` and `vag` with
   the permissions and restores them on the principal, so the decorator refuses a deferred command as
   it refuses the inline one
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`; `OriginClaims.cs`). Queries carry no view-as decorator.
8. **Ending a view.** `POST auth/view-as/end` on `AuthControllerBase`, `[ViewAsEndEndpoint]` and
   `[NonIdempotent]`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs`), marks
   the grant ended, so the same token is refused on its next request rather than at expiry. It answers
   404 while disabled or on a service without the grant store and 400 `ViewAs.NotViewing`
   for a token that is not a view-as token.
9. **Web only, through a separate overlay cookie in the same-origin proxy.** The token never reaches
   script and the staff user's session cookies are never touched:
   - The cookie is `mmca_view_as`, HttpOnly, Secure by the session cookies' rule, the proxy's
     `SessionCookieSameSite`, `Path=/`, and a `Max-Age` equal to the token's remaining life
     (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/ViewAsOverlayCookie.cs`). Its value is protected with ASP.NET Core DataProtection under its own
     purpose, `ViewAsOverlayCookie.ProtectionPurpose`, because no reader
     validates the token's signature. A value that does not unprotect reads as no overlay, so a cookie planted by the browser is ignored.
   - **When it is written.** The proxy treats a POST whose last path segment is `view-as` as a grant
     (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyEndpoint.cs`)
     and writes the cookie only from a 2xx answer (`SameOriginProxyTransformer.cs`) whose token
     parses as a JWT carrying both `act_sub` and `vag`; the browser gets the same JSON with
     the token replaced by its claims-only form. Any other answer passes through and no
     cookie is written.
   - **While it is live** its token replaces the session bearer for every forwarded call except sign-in
     and sign-out (`SameOriginApiProxyEndpoint.cs`), and it also answers server rendering,
     `POST /auth/session/token` and the Blazor Server handoff (`ViewAsOverlayCookie.cs`; `MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieEndpoints.cs`; `SessionHandoffEndpoints.cs`), and the proxy's local `POST {prefix}/auth/refresh`
     answers with the overlay's claims and expiry, rotating nothing
     (`SameOriginApiProxyEndpoint.cs`).
   - **When it is deleted.** On end (whatever the upstream answered), on sign-out, on a successful
     sign-in, when it has already expired or does not unprotect
     (`SameOriginApiProxyEndpoint.cs`), and when the upstream answers 401 to its bearer
     (`SameOriginProxyTransformer.cs`). Outside the proxy's forwarded calls the web host also
     deletes it on `DELETE /auth/session-cookie` (`SessionCookieEndpoints.cs`) and when the cookie
     handoff opens a new session (`SessionHandoffEndpoints.cs`). The end path is
     `SameOriginApiProxy:ViewAsEndPath` (default `auth/view-as/end`, `SameOriginApiProxySettings.cs`).
10. **Banner and button.** `ViewAsBanner` ("Viewing as {name}, read-only, ends in mm:ss" with End, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Auth/ViewAsBanner.razor.cs`; `SharedResource.resx`) renders nothing for an ordinary principal and sits in `MainLayout`
    above every page (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Layout/MainLayout.razor`).
    End posts through the proxy and reloads the app on the staff user's own session, as does the
    countdown reaching zero. `ViewAsButton` asks for the reason and posts the grant from the browser; it
    shows only to a principal holding `users:view-as` that is not itself viewing
    (`ViewAsButton.razor.cs`). A consumer places it on its own admin user page.
11. **The viewed user sees it.** The sign-in history merges each grant on the account as a
    `SignInHistoryEntryKind.ViewAs` row
    (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Responses/SignInHistoryEntryKind.cs`; `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/SignInHistory.cs`)
    in the same newest-first list capped at 50, with no device or address, never current, and ended
    either `ViewAsEnded` (`SignInEndReasons.cs`) or `Expired`.
    `SignInHistoryTable` labels it "Viewed by support"
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Auth/SignInHistoryTable.razor.cs`; `SharedResource.resx`). See the sign-in history amendment of
    [ADR-097](097-multi-device-refresh-sessions.md).
12. **Off by default.** `ViewAsSettings` binds the `ViewAs` section with `ValidateOnStart`
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`). While
    `Enabled` is false the grant and end actions answer 404 (`UsersAdminControllerBase.cs`; `AuthControllerBase.cs`), the `ViewAsGrants` table is in no model, the store answers as if
    no grant existed (`EFViewAsGrantStore.cs`), and the guard refuses every
    view-as token (point 6). The table is mapped only on a context where `Enabled` and
    `HostsGrantStore` hold and whose physical source is the one `ViewAs:DataSourceName` names (default
    `Default`, `[Required]`, `ViewAsSettings.cs`). That gate is
    `ViewAsGrantModelContributor.AppliesTo`, an `IModelContributor` the Infrastructure registration adds
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/ViewAsGrantModelBuilderExtensions.cs`; `DependencyInjection.cs`); `ApplicationDbContext` only runs the registered
    contributors and names no view-as type
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs`; `ApplicationDbContext.Model.cs`).

## Rationale
- **Two layers because the writes live in two places.** The HTTP method check covers every endpoint,
  including the auth writes that never become commands; the decorator covers a command reached by any
  other path. Either alone leaves a gap.
- **The grant row doubles as the user-visible record.** One write serves the operator's audit and the
  account holder's history, so the two cannot disagree.
- **Fail closed is cheap here.** The exposure is one staff user's support session, not every user's
  every request, so an outage costs a support view, never a write in someone else's name.
- **A short, unrenewable token bounds the damage of a leak** to at most 15 minutes of reads, and End
  shortens it to the next request.

## Trade-offs
- **One primary-key read per view-as request.** Only view-as requests pay it; an ordinary request pays
  one claim lookup in the middleware and one in the decorator.
- **A read path that writes as a side effect answers 403 under view-as.** That is the intended failure,
  but it means a page that writes on GET does not render for a staff viewer.
- **Standard claims only.** The token is minted from `ViewAsSubject` (`sub`, email, role, display name, and the role's permissions; `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/ViewAs/ViewAsSubject.cs`); claims an app
  adds through its own sign-in path are not reproduced, so a page that depends on one can render
  differently for the viewer. The tenant claim is missing too: with tenancy enabled
  ([ADR-073](073-multi-tenancy-model.md)) and a tenant resolved on the request, the framework's
  sign-in path stamps it
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Tenancy/TenantStampingTokenService.cs`),
  and a view-as mint does not go through that path. Tenant resolution runs before the view-as guard, so
  on a host that resolves the tenant from the claim alone (the default order) every view-as request
  outside the excluded path prefixes is refused with 400 while `Tenancy:RequireTenant` is true (the
  default), and reads no tenant-owned rows when it is false. A host that also resolves the tenant from
  a trusted header is not affected when the request carries that header.
- **A hand-written `ITokenService` must honor the 15-minute lifetime itself.**
  `GenerateShortLivedAccessToken` has no default body, so every implementation supplies it, and its
  contract requires the requested lifetime
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/ITokenService.cs`). Nothing at compile time checks that it does. On the host with `ViewAs:HostsGrantStore`
  true the guard still refuses an over-long token once its grant expires, because it reads the grant
  row. A service without the store never reads the grant's expiry: it checks the token's own expiry
  and the grant-ended marker, which only End writes (`ViewAsGuardMiddleware.cs`; `AuthControllerBase.cs`), so it accepts such a token for reads until the token itself expires
  or the view is ended.

## Alternatives rejected
- **Full impersonation with writes** (2026-11-07). It falsifies the audit trail (every row would name
  the user, not the staff member). The outbox and the broker hop do carry the actor (point 7), but only
  so that deferred work stays read-only. Support needs to see, not to act.
- **Reusing the `Impersonating*` types** (2026-11-07). They mean background identity restore onto a
  non-request scope; overloading the name would make both harder to reason about.
- **Logging grants only** (2026-11-07). Logs are not user-visible, so the account holder could not
  tell that support looked.

## Consequences
- **One migration per consumer that enables it.** The `ViewAsGrants` table with indexes
  `IX_ViewAsGrants_TargetUserId_GrantedAt` and `IX_ViewAsGrants_GrantedAt`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/ViewAsGrantModelBuilderExtensions.cs`), scaffolded with `DesignTimeDbContextOptions.EnableViewAsGrants = true`
  (`MMCA.Common/UPGRADING.md`). A consumer that leaves it off adds nothing.
- **A privacy disclosure for any consumer that enables it**, stating that staff can view an account
  read-only and that the account holder sees each view (`ViewAsSettings.cs`).
- **Consumer wiring.** Register an `IViewAsSubjectResolver` over the app's users, grant `users:view-as`
  to the staff role that also holds `users:manage`, and place `ViewAsButton` on the admin user page
  (`MMCA.Common/UPGRADING.md`).
- **Binary-breaking constructors.** `AuthSessionIssuer` and `UserSessionsAdministrationService` gain an
  optional trailing `IViewAsGrantStore` (`AuthSessionIssuer.cs`; `UserSessionsAdministrationService.cs`). Source that constructs them by hand still compiles, but
  the old constructors are removed from the public API, which lists only the new signatures
  (`MMCA.Common/Source/Core/MMCA.Common.Application/PublicAPI.Shipped.txt`), so an assembly
  compiled against them must be rebuilt.
- **App-specific claims and the tenant claim are not reproduced** in the view-as token (see Trade-offs).
- **MAUI is excluded.** The overlay lives in the web proxy; MAUI heads do not offer view-as
  (`MMCA.Common/UPGRADING.md`).

## Revision (2026-11-07): multi-service hosts

**Context.** Adopting v1.278.0 in MMCA.ADC, which runs Identity, Conference, Engagement and
Notification services behind a gateway, showed the decision above assumed one host. The guard
checked the grant against the local database, and only Identity's database holds `ViewAsGrants`.
The first call to any other service returned 401, the proxy dropped the overlay cookie on that 401,
and the view ended on the first page load. It failed closed (nothing leaked, nothing was written),
but view-as was unusable in a multi-service host, which the framework exists to support.

**Decision.** A new setting, `ViewAs:HostsGrantStore` (default true, so a single host is unchanged),
says whether a host holds the grant store. Only a host with `Enabled` and the store maps the
`ViewAsGrants` table and serves the grant and end actions; on a host without it they answer 404.
Ending a grant also writes a `viewas:ended:{grantId}` marker to the shared `ICacheService`, with a
time to live of the token's remaining life plus the host's JWT clock skew, the same pattern
`SoftDeletedUserCache` uses for deleted accounts ([ADR-047](047-soft-deleted-user-session-revocation.md)).
A host without the store keeps the read-only method rule, refuses an expired or malformed token,
reads the marker from the shared store, and refuses once it exists. When the shared cache cannot
be read it refuses too: unlike the soft-deleted check it fails closed, because the request it would
admit acts with another user's identity.

**Consequences.**
- A multi-service consumer enables view-as in every service, sets `HostsGrantStore=false` in every
  service except the one holding the Identity database, and adds the migration there only.
- Every service must share one distributed cache. With a cache per service, a view ended on Identity
  keeps working on the others until the token expires (at most 15 minutes, still read-only).
- A failed marker write is logged at Error and the end still succeeds: the grant row is ended and
  the proxy drops the overlay cookie, so the browser no longer carries the token.
- Rejected: a cross-service call from each service to Identity per view-as request (a new runtime
  dependency on the hot path of every service for a rare request), and mapping the grants table in
  every service's database (four copies of one record, and a migration in every service).

## Revision (2026-11-07): support access log

**Context.** Point 11 lets the viewed user see each grant on their own account, but an organizer
reviewing support access had to open one account's sign-in history at a time: `IViewAsGrantStore`
had no list member and no endpoint listed grants. Common also has no id-to-name service, so a list of
grants would show bare user ids. MMCA.Common v1.280.0 (`MMCA.Common/CHANGELOG.md`) adds
one place that answers who viewed whom, why, when and how it ended.

**Decision.**
- **A paged read on the store.** `IViewAsGrantStore.ListAsync(request, now)` returns one page, newest
  first, with the total the filters match
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/ViewAs/IViewAsGrantStore.cs`). The
  filters are `ViewAsGrantListRequest`: `Staff` and `Viewed` email text, `From` inclusive and `To`
  exclusive on the grant instant, `Status`, `PageNumber`, and `PageSize`, default 20 and clamped to
  100 (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Requests/AdministrationRequests.cs`).
  `ViewAsGrantStatus` is `Live`, `Ended` or `Expired`, serialized by name
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Responses/ViewAsGrantStatus.cs`), and is
  derived at the read rather than stored (`ViewAsGrant.StatusAt`, `MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/ViewAsGrant.cs`). The EF store and the
  in-memory test store share one filter, `ViewAsGrantLogQuery.Filter`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/ViewAs/ViewAsGrantLogQuery.cs`, status
  predicates); the EF store orders by `GrantedAt` descending on the existing
  `IX_ViewAsGrants_GrantedAt` index and is inert where the table is not mapped
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/EFViewAsGrantStore.cs`; `ViewAsGrantModelBuilderExtensions.cs`).
- **A controller base the app subclasses.** `ViewAsGrantsAdminControllerBase` is abstract, carries no
  route, and is gated on `users:manage` (`AdministrationPermissions.ManageUsers`), the permission the
  per-account sign-in history already requires
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/ViewAsGrantsAdminControllerBase.cs`).
  Its one `GET` answers `PagedCollectionResult<ViewAsGrantSummaryResponse>` (rows built) and answers 404 while `ViewAs:Enabled` is false or on a service without the grant store
  (`ViewAs:HostsGrantStore` false), as the grant and end actions do. The app supplies the
  route, for example `Admin/ViewAsGrants` (`MMCA.Common/UPGRADING.md`).
- **A component, not a page.** `SupportAccessLog` shows both parties, the reason in full, the start,
  the end (or the expiry) and a status chip whose text carries the status, with staff, viewed, date
  and status filters and a server pager
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Administration/SupportAccessLog.razor`). It declares no route: the app supplies the page and its authorization.
  `services.AddSupportAccessLogUI()` registers its client, `IViewAsGrantsUIService`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`).
- **An email snapshot on the grant row.** `ViewAsGrant.StaffDisplay` and `TargetDisplay` keep the
  staff user's email and the viewed account's email as they were at grant time
  (`ViewAsGrant.cs`), folded to lower case and cut to `DisplayMaxLength` (256) by
  `NormalizeDisplay`, so the log needs no user lookup and stays readable after an
  account is deleted. `ViewAsService` takes the viewed account's email from the `ViewAsSubject` it
  already resolved to mint the token, and the staff email from the caller's email claim through a new
  optional `ICurrentUserService`, read only when the caller is the staff user
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/ViewAs/ViewAsService.cs`). Both columns are nullable, at most 256 characters
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/ViewAsGrantModelBuilderExtensions.cs`).
- **Erasure blanks the snapshot.** `IViewAsGrantStore.ForgetUserAsync` blanks the erased account's
  email on every grant naming it, as staff or as the viewed account, and saves nothing itself
  (`IViewAsGrantStore.cs`; `ViewAsGrant.ForgetDisplayOf`, `ViewAsGrant.cs`).
  `DeleteUserHandlerBase` takes an optional trailing `IViewAsGrantStore` and calls it right after the
  refresh-session revocation, so the blanking commits in the erasure's one save
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`). The ids, reason and times stay on the row.
- **Retention is unchanged.** (Superseded in part by the Revision of 2026-12-23.) Rows still age out after `ViewAs:RetentionDays` (default 90, `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/ViewAs/ViewAsSettings.cs`), swept on each
  new grant (`ViewAsService.cs`), so the log never shows an older grant and the snapshot lives only
  as long as its row.

**Consequences.**
- One more migration on the grant-store database only: two nullable `nvarchar(256)` columns on
  `ViewAsGrants` (`MMCA.Common/UPGRADING.md`). Rows written before it have no snapshot and show
  "Email not on record" until they age out.
- A consumer subclasses the controller on the service that holds the grant store, forwards the store
  from its `DeleteUserHandlerBase` subclass (one that forwards nothing leaves the snapshots in place
  until the retention sweep), and adds a page that renders `<SupportAccessLog />` behind its
  `users:manage` gate (`MMCA.Common/UPGRADING.md`).
- The snapshot is personal data held on the audit row; the privacy disclosure this ADR already asks
  for covers it, and erasure removes it.
- Binary-breaking constructors again: `ViewAsService` and `DeleteUserHandlerBase` gain an optional
  trailing parameter (source compatible), and a class of a consumer's own that implements
  `IViewAsGrantStore` adds `ListAsync` and `ForgetUserAsync` (`MMCA.Common/CHANGELOG.md`).
- The log is view only. It does not export, and it cannot end another staff user's live view.
- Rejected: resolving names through a user lookup at read time. Common has no id-to-name service,
  and a lookup would read blank for a deleted account at once, where the snapshot keeps the record
  readable until erasure blanks it.

## Revision (2026-11-08): read-only gRPC endpoints

**Context.** The method rule refuses every method other than GET, HEAD and OPTIONS, and gRPC is always
POST. A view-as read that fans out to a peer over gRPC was therefore refused on the peer with 403,
although the call writes nothing.

**Decision.** A host marks a read-only gRPC service or method with `ViewAsReadOnlyEndpointAttribute`
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ViewAsReadOnlyEndpointAttribute.cs`, a class or
method attribute that lives in Shared so a gRPC project applies it without referencing the API
package). `ViewAsGuardMiddleware` reads it from the routed endpoint's metadata and treats a POST to a
marked endpoint as safe for the METHOD rule only (`ViewAsGuardMiddleware.cs`); any other
non-safe method is still refused. `ViewAs:Enabled` and the grant-liveness check still run on the request,
so an ended or expired grant is refused on the peer exactly as on the web host. Only POST qualifies, and
there is no exemption by content type or for gRPC in general. `ViewAsCommandDecorator` is unchanged, so a
command still refuses under a view-as token however it was reached.

**Consequences.**
- The mark is an assertion the host makes that the marked code performs no write; nothing verifies it
  (`ViewAsReadOnlyEndpointAttribute.cs`). Apply it per service or per method to reads only.
- A per-user export service is deliberately not marked, so personal data export stays unavailable under
  a view-as token.
- Without the mark the behaviour is as before: the read is refused on the peer.

## Revision (2026-11-23)

Re-verified against current source. The decision is unchanged: the permission and reason gate, the 15-minute
unrenewed token, the always-present fail-closed guard, the outermost command decorator, the overlay cookie and
the user-visible grant row all hold as written. Two points of the Decision now say more than they did.

1. **Two more refusals.** `ViewAsService.Refuse` also refuses a machine client's service account
   (`ViewAs.TargetIsServiceAccount`, Forbidden, ADR-140) and a locked account (`ViewAs.TargetLocked`,
   Validation), the second unconditionally
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/ViewAs/ViewAsService.cs`). The
   source comment's reason (the lock's soft-deleted-user marker means the token could never be used)
   holds only while the marker lives, max(access-token lifetime plus clock skew, 20 minutes)
   (`SoftDeletedUserCache.cs`), so the refusal, not the marker, is what keeps a locked
   account out. Point 2 now lists them.
2. **The table gate names its data source.** The `ViewAsGrants` table is mapped only on a context
   where `Enabled` and `HostsGrantStore` hold AND whose physical source is the one
   `ViewAs:DataSourceName` names (default `Default`, `[Required]`, `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/ViewAs/ViewAsSettings.cs`; `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs`).
   Point 12 now states it.
3. **The erasure parameter is no longer trailing.** The 2026-11-07 support access log revision says
   `DeleteUserHandlerBase` takes an optional trailing `IViewAsGrantStore`; it is still optional, but an
   optional `IInternalCommandScheduler` now follows it
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`).
   The blanking still runs right after the refresh-session revocation, in the erasure's one save
   (`DeleteUserHandlerBase.cs`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)

Re-verified against current source. The decision is unchanged: the permission and reason gate, the refusals,
the 15-minute unrenewed token, the always-present fail-closed guard and its place between
`SoftDeletedUserFilter` and `Authorization`, the outermost command decorator, the overlay cookie and the
user-visible grant row all hold as written. Two statements moved.

1. **The erasure handler requires the grant store.** The 2026-11-07 support access log revision and
   point 3 of the 2026-11-23 revision say `DeleteUserHandlerBase` takes an optional
   `IViewAsGrantStore`, and that a subclass forwarding nothing leaves the snapshots in place. Both are
   superseded: the constructor now takes `IViewAsGrantStore viewAsGrants` and
   `IInternalCommandScheduler` as required, non-nullable parameters, the store before the scheduler,
   with `TimeProvider? timeProvider = null` the only optional, trailing one
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`). Every erasure therefore blanks the snapshots, still right after the refresh-session
   revocation and in the erasure's one save (`DeleteUserHandlerBase.cs`). The upgrade
   note records it as Breaking (`MMCA.Common/UPGRADING.md`); the older support access log note
   (`UPGRADING.md`) still describes the optional argument and is superseded by it.
2. **The table gate lives in a model contributor.** Point 12 named `ApplicationDbContext` as the place
   the `ViewAsGrants` mapping is gated. The context now only runs registered `IModelContributor`
   instances (`ApplicationDbContext.cs`); the condition, unchanged (`Enabled` AND
   `HostsGrantStore` AND the source name equals `ViewAs:DataSourceName`, ordinal), is
   `ViewAsGrantModelContributor.AppliesTo`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/ViewAsGrantModelBuilderExtensions.cs`), registered beside the store and the service
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`). Point 12
   now states it.
3. **The decorator's place is set by list order.** `ViewAsCommandDecorator` is the first entry of the
   outermost-first command list that `DecorateInExecutionOrder` applies innermost first, so it is
   decorated last and runs first (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`). Point 7 now says so; the behavior is unchanged.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)

Re-verified against current source. The decision is unchanged: the permission and reason gate, the refusals,
the 15-minute unrenewed token, the fail-closed guard, the outermost command decorator, the overlay cookie, the
user-visible grant row and the model-contributor table gate all hold as written. v1.340.0 split
`ApplicationDbContext` into partial files (`MMCA.Common/CHANGELOG.md`).

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)

Re-verified against current source. The decision is unchanged: the permission and reason gate, the refusals,
the 15-minute unrenewed token, the fail-closed guard, the outermost command decorator, the overlay cookie, the
user-visible grant row and the model-contributor table gate all hold. Four statements were incomplete or
superseded.

1. **The overlay cookie's value is protected.** Since v1.326.0 (`MMCA.Common/CHANGELOG.md`, Breaking) `mmca_view_as` holds the token protected with ASP.NET Core DataProtection under
   `ViewAsOverlayCookie.ProtectionPurpose`, a purpose distinct from the session access cookie's
   (`ViewAsOverlayCookie.cs`). A value that does not unprotect reads as no overlay and the proxy deletes it (`SameOriginApiProxyEndpoint.cs`). Point 9 now says so,
   and its deletion list also names the two web-host deletions outside the proxy's forwarded calls,
   `DELETE /auth/session-cookie` (`SessionCookieEndpoints.cs`) and the cookie handoff of a new
   session (`SessionHandoffEndpoints.cs`).
2. **Deferred work stays read-only.** Since v1.343.0 (`MMCA.Common/CHANGELOG.md`) the origin captured
   for an internal command, an outbox row or a broker message carries `act_sub` and `vag` with the
   permissions and restores them (`AmbientOrigin.cs`; `OriginClaims.cs`), so
   `ViewAsCommandDecorator` refuses a deferred command as it refuses the inline one. Point 7 now says so,
   and the rejected full-impersonation alternative no longer lists carrying the actor as a cost.
3. **The grant-ended marker is a cross-service key.** The multi-service hosts revision names the key
   `viewas:ended:{grantId}`. It is `xsvc:viewas:ended:{grantId}`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ViewAsEndedMarker.cs`; `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/CrossServiceCacheKeys.cs`) since
   v1.312.0 (`MMCA.Common/CHANGELOG.md`), so a service with its own cache namespace or key prefix
   reads the marker the grant-store host wrote.
4. **The short-lived mint has no default body.** Since v1.330.0 (`MMCA.Common/CHANGELOG.md`)
   `ITokenService.GenerateShortLivedAccessToken` is a member every implementation supplies, and its
   contract requires the requested lifetime (`ITokenService.cs`). The trade-off that
   described an interface default minting with the configured lifetime is reworded, and says that only
   the grant-store host checks the grant's own expiry.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-22)

Re-verified against MMCA.Common v1.349.0. The decision is unchanged: the `ViewAsGrant` row is still the one
record of a view-as access. One statement was false.

1. **The framework has an audit-event API; a grant does not use it.** Point 3 said there is no
   separate audit-event API. `IAuditTrailWriter`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/IAuditTrailWriter.cs`) records an
   event that changed no data on the field audit trail, and has since v1.327.0; the
   personal-data export writes its `Exported` row through it
   ([ADR-076](076-data-subject-export.md)). Nothing under
   `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/ViewAs/` calls it, so the grant row remains
   the record, and point 3 now gives that as the reason. The remark on the entity that repeats the
   old claim (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/ViewAsGrant.cs`) is stale source
   text, not a different decision.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-23)
Point 3 tied the sweep to each new grant, on the ground that grants are rare. That rarity is what broke it:
after the last grant nothing deleted the rows, so a record promised for 90 days stayed for good.
`AuditTrailCleanupJob` now deletes grants past `ViewAs:RetentionDays` on its own schedule, with the change
history on or off (ADR-075, Revision 2026-12-23). The sweep on each grant stays, and is all the pruning a
host without `AddAuditTrail`, `AddScheduledJobs` and `Scheduler:Enabled` gets. The token, the per-request
check and the user-visible record are unchanged.

## Revision (2026-12-26)
The rule in point 6 is unchanged: on a service without the grant store, a cache error refuses the view-as
request. Until Common v1.357.0 the guard could not see that error. Every read of `ICacheService` answers a
failing store as a miss, so "cannot read the grant-ended marker" looked like "not ended".

The guard now asks `ICrossServiceKeyProbe.ExistsAsync`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/ICrossServiceKeyProbe.cs`), which reads the
shared store directly and throws when it cannot be read, and it answers 401 until the store can be read
again (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ViewAsGuardMiddleware.cs`). The staff
member's own session is not affected.

Starting and ending a view also drops the list pages' saved search and filters from the browser tab, so they
do not cross between the staff member and the viewed account. The staff member's own saved filters are lost
with them.

## Revision (2027-01-01)

Re-verified against MMCA.Common v1.364.0. The decision is unchanged: the permission and reason gate, the
refusals, the 15-minute unrenewed token, the fail-closed guard, the outermost command decorator, the overlay
cookie and the user-visible grant row all hold. One trade-off was incomplete, and two remarks in earlier
revisions about source comments no longer describe the source.

1. **A view-as token carries no tenant claim.** `TenantStampingTokenService`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Tenancy/TenantStampingTokenService.cs`)
   adds the claim only to tokens the session issuer mints. `ViewAsService` mints through the raw
   `ITokenService` and passes only `act_sub` and `vag` as extra claims
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/ViewAs/ViewAsService.cs`). The
   `TenantResolution` step runs right after `Authentication`, ahead of `ViewAsGuard`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs`), so
   with tenancy enabled and its default settings `TenantResolutionMiddleware`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/TenantResolutionMiddleware.cs`) answers
   400 before the guard runs. The standard-claims trade-off and the matching consequence now say so. A
   host without tenancy is unaffected.
2. **The remark on `ViewAsGrant` is corrected.** Point 1 of the 2026-12-22 revision calls it stale. Since
   v1.350.0 it says that a grant does not use the audit-event API, `IAuditTrailWriter`
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/ViewAsGrant.cs`), which matches point 3.
3. **The comment inside the locked-account refusal is corrected; two XML docs are not.** Point 1 of the
   2026-11-23 revision says the comment's reason holds only while the marker lives. The comment in
   `ViewAsService.Refuse` now states that the marker expires and that the account is refused however old
   the lock. The class remarks on `ViewAsService` and the summary of `ViewAsSubject.IsLocked`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/ViewAs/ViewAsSubject.cs`) still say that every
   host refuses a locked account's token, without that limit, and are stale source text. The behavior is
   unchanged: the refusal, not the marker, keeps a locked account out.

## Related
[ADR-014](014-cqrs-decorator-pipeline.md) (the decorator pipeline the view-as decorator now heads),
[ADR-020](020-permission-based-authorization.md) (the `users:view-as` permission),
[ADR-047](047-soft-deleted-user-session-revocation.md) (the fail-open middleware this guard deliberately does not copy),
[ADR-073](073-multi-tenancy-model.md) (the tenant claim a view-as token does not carry),
[ADR-075](075-audit-trail.md) (the field audit trail the grant row complements),
[ADR-079](079-shared-http-middleware-pipeline.md) (the named middleware steps `ViewAsGuard` joins),
[ADR-097](097-multi-device-refresh-sessions.md) (the sign-in history the grants appear in),
[ADR-116](116-identity-completions-opt-in.md) (the user administration controller the grant action lives on),
[ADR-131](131-same-origin-api-proxy.md) (the proxy that carries the overlay cookie).
