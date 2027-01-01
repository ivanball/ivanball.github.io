# ADR-076: Data-Subject Export (DSAR) as a Framework Contract

## Status
Accepted (2026-08-13). Revised 2026-08-14 (the API-surface section corrected to the shipped mechanism, an
abstract `DataExportControllerBase` a subclass mounts, not an application-part registration; the consumer
adoption picture corrected; the export/delete generic-constraint difference stated). Revised 2026-09-01 (both
consumers now adopt the controller base: ADC and Store each ship a `UsersDataExportController` deriving from
`DataExportControllerBase<ExportUserDataQuery>`, both Identity services enable `Privacy.DataExport`, and
neither `UsersController` holds an export action any more, so the shipped-but-unadopted trade-off is retired).
Revised 2026-10-01 (Store's second export section, Catalog, recorded; the rate-limit trade-off narrowed to "no
export-specific limit"). Revised 2026-10-06: the export base's role hook is named as shipped,
`HasExportPrivilege`. Revised 2026-10-21: ADC's third export section, Conference, recorded and the ADC section
rationale completed. Revised 2026-11-23: the Context no longer quotes `UserOwnershipRule` remarks that source
has since rewritten (they now record the helper as shared by both base handlers). Revised 2026-12-06: the
export base now records every completed export as one `Exported` audit-trail row (and fails the export when
that write fails), both Identity hosts turn the trail on, so the "no export audit" trade-off is retired.
Revised 2026-12-08: MMCA.Common added the refresh-session model contributor registration (ADR-148) beside the
store. Revised 2026-12-18: the rate-limit trade-off names the service-side global limiter as the only per-user
bound, with each gateway's per-client-IP edge limiter in front of it. Revised 2026-12-24 (MMCA.Common
v1.353.0): the framework ships the profile's download and delete buttons, and both apps place them; see
Revision (2026-12-24). Revised 2027-01-01: Store places a delete button of its own beside the framework's
download button, over the same framework account client, and the framework button keeps the device off the push list when it cannot tell
whether the account was erased; the adoption, section-contract and controller-base rationale text is corrected
(the exported document and its tests changed with the adoption, Store's peer contracts are keyed by customer
id, and Helpdesk has an Identity module but no export endpoint).
The implementation shipped in the MMCA.Common "enterprise capability wave" release. It
is opt-in: an app subclasses `ExportUserDataHandlerBase` and registers its own `IUserDataExportSection`
implementations, and the shipped controller base is subclassed and routed by the app. Nothing changes for a
host that does not. One section ships with the framework: `AddInfrastructure` registers
`RefreshSessionUserDataExportSection` (section name `SignInSessions`,
`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ExportUserData/RefreshSessionUserDataExportSection.cs`)
beside the refresh-session store
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), so every app with an export
handler includes every session row, revoked and expired included, with its IP address, user agent and device
fields, and never the token hashes (`RefreshSessionUserDataExportSection.cs`).

## Context
A data-subject access request is a legal obligation with a clock on it: the person asks for a copy of the
personal data held about them, and the operator has a deadline to hand one over.
[ADR-005](005-soft-delete-vs-erasure.md) decided the other half of that obligation (erasure, via
`IAnonymizable` and anonymize-in-place) and scoped export out: the framework supplies the extension
points, while "the consumer must still wire the erasure handler, the data-subject request flow, and
access/export".

Both consumers then wrote that flow, separately.
`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ExportUserData/ExportUserDataHandler.cs`
and its Store twin
`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ExportUserData/ExportUserDataHandler.cs`
made the same decisions in the same order: check owner-or-privileged role, load the user aggregate
read-only, fan out to the peer modules holding the rest of the person's data, catch each peer call on its
own, assemble one document. They differed only in which fields they copy and which peers they call.
Both files still carry those names, and each app still owns its `ExportUserDataHandlerTests`, but each
handler is now a thin subclass of the base this record decided on, overriding a role test and a subject
projection and nothing else (ADC `ExportUserDataHandler.cs`; Store
`ExportUserDataHandler.cs`).

The duplication was on the record before this decision. `UserOwnershipRule`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UserOwnershipRule.cs`) was hoisted because
the owner-or-privileged-role idiom had been written out four times across the two apps (account
deletion and data export, in each), and its remarks at the time recorded why it was hoisted as a plain
helper instead of a base class: the two data-export handlers were to stay app-level because their
projections are entirely app-specific. Those remarks now record the outcome instead: the idiom is held
once as a plain helper called by both `DeleteUserHandlerBase` and `ExportUserDataHandlerBase`, so the
two apply the identical decision and the identical error shape (`UserOwnershipRule.cs`).
Deletion got its base class first, `DeleteUserHandlerBase`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`),
which calls that helper at `DeleteUserHandlerBase.cs`.

**This record supersedes that reasoning for the export half.** It treated a handler as one indivisible
thing, either app-specific or not. It is two: an orchestration (authorize, load, fan out, degrade,
envelope) identical in both apps, and projections app-specific in both. The projections being
app-specific is the argument for making them an extension point, not for leaving the orchestration
written twice.

Three questions had no recorded answer in either app or the framework: what an export does when one
contributing source is unavailable, what file the subject receives, and where the endpoint lives once
the orchestration no longer sits in the app.

## Decision
The framework takes the part that is the same in both apps; the app keeps the part that is not. A
consumer's export handler becomes a subclass that supplies a role test and a set of sections.

### `IUserDataExportSection` is the extension point
`IUserDataExportSection` (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ExportUserData/IUserDataExportSection.cs`)
declares a `SectionName` and `ExportAsync(UserIdentifierType userId, CancellationToken)` returning a
section DTO carrying an `Available` flag. Every store of personal data that is not the user aggregate
itself contributes one implementation: an in-process module service, a gRPC adapter to an extracted
peer, or anything else the app registers. This generalizes ADC's `IUserEngagementExportService`
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/Exports/IUserEngagementExportService.cs`),
the same contract with one module's name baked into it. Sections are collected from DI, so adding a
store of personal data to an app is a registration, not an edit to the export handler.

### `ExportUserDataHandlerBase<TUser, TQuery>` mirrors `DeleteUserHandlerBase`
The base class (`.../Users/UseCases/ExportUserData/ExportUserDataHandlerBase.cs`) takes generic
constraints similar to `DeleteUserHandlerBase` but not identical: both constrain `TUser` to
`AuditableAggregateRootEntity<UserIdentifierType>` and `TQuery`/`TCommand` to `IUserOwnedRequest`
(`ExportUserDataHandlerBase.cs`), and deletion additionally requires `TUser : IErasableUser`
(`DeleteUserHandlerBase.cs`) because it calls `Anonymize()`. Export never does, so it does not ask
for that interface: a user aggregate can be exportable without being erasable. The base runs the same
`UserOwnershipRule.CheckOwnership` gate with the export error code `User.ExportForbidden`
(`ExportUserDataHandlerBase.cs`), and exposes an abstract
`HasExportPrivilege(string? currentUserRole)` hook (the export twin of deletion's
`HasDeletePrivilege`, `DeleteUserHandlerBase.cs`) so the app supplies its own role
vocabulary (ADC evaluates `UserRole.IsOrganizer`, Store evaluates `UserRole.IsAdmin`). It then loads the
owned aggregate, fans out to every registered `IUserDataExportSection`, and assembles a
`UserDataExportDTO`. The subclass keeps the role test, the subject snapshot projection, and the sections.

Every completed export is recorded. The base takes an `IAuditTrailWriter` and, once the package
is assembled and before it is returned, writes one audit-trail row with the operation `Exported` against the account's type and id, with the caller as the actor and none of the exported
content. A failure to write that row fails the export, so personal data is not released
without its access record. The writer is inert in a host whose `AuditTrail:Enabled` is false
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/IAuditTrailWriter.cs`); both Identity
hosts call `AddAuditTrail` and turn the trail on
(`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, `appsettings.json`; `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`). The
virtual `OnExportCompletedAsync` tail (`ExportUserDataHandlerBase.cs`) runs after the record is
written and is left for app extras such as a metric or a notification; neither app
overrides it.

### Best-effort per-section degradation is the contract, not an implementation detail
Each section call is caught individually, and a section that throws is returned with `Available = false`
rather than failing the export. Both apps already do this; this record promotes it from a shared habit to
the framework's stated behavior. A data-subject request is a legal obligation with a deadline, and a
package containing eight of nine sections that says which one is missing lets the operator answer the
request and follow up on the remainder, where a 500 returns nothing and informs nobody. The cost is real
and is named in the trade-offs: an export that looks successful can be incomplete. The `Available` flag
is the mitigation, and it lives in the document rather than in a log entry so the subject sees it too.

### The envelope is a versioned data contract
`UserDataExportDTO` and its section envelope are `[DataContract]`-annotated, the same treatment
`PagedCollectionResult<T>` gets
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/PaginationMetadata.cs`). The envelope
carries the subject snapshot, the sections, a generated-on timestamp, and a **format version**, which is
what makes the shape evolvable: a reader can tell which contract it has without inferring it from which
fields happen to be present.

### The package is JSON, delivered as a download
The response is `application/json` with a `Content-Disposition` attachment header, not a zip of CSVs and
not a PDF. A zip of CSVs would flatten a nested graph of heterogeneous sections into a tabular shape it
does not have, and the flattening is lossy exactly where the data is most specific (nested order lines,
per-activity ledger entries). A PDF is a rendering, not a copy: the subject's likely next step is machine
processing or handing the file to another controller, which a PDF turns into a scraping exercise. JSON is
what the sections already are, and the format version makes it evolvable as a rendered document is not.

### The API surface is a shipped controller base the app subclasses
The endpoint ships from the framework assembly as the abstract
`DataExportControllerBase<TQuery>`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Privacy/DataExportControllerBase.cs`),
**not** as a concrete controller registered into the MVC application parts. That is a deliberate
departure from the `AddNotificationControllers` precedent for package-assembly controllers
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Notifications/DependencyInjection.cs`), and the
base's own remarks record why: the query type is app-owned, so "this ships as an abstract base with a
`CreateQuery` factory rather than as a concrete controller added through an application part: a
concrete controller could not construct a type it cannot see" (`DataExportControllerBase.cs`).
There is no `AddDsarControllers()` registration; the unit of opt-in is the subclass itself. An app
declares a controller carrying its own `[Route]`, passes its query type, and implements the abstract
`CreateQuery(userId, currentUserId, currentUserRole)` factory; the action template
`{userId}/export` is fixed on the base, so a subclass routed at `Users` serves the same
`/Users/{userId}/export` path the apps published before the hoist.

The base carries a bare `[Authorize]` and `[FeatureGate(PrivacyFeatures.DataExport)]`,
so a host that has not turned the feature on answers 404 rather than 403
([ADR-031](031-feature-flag-management.md)), and the endpoint does not exist for an app that never
subclasses. An authenticated caller is all the attribute asks for, and that is the right ask: the
caller this endpoint exists for is the data subject, who holds no capability beyond owning the account
([ADR-020](020-permission-based-authorization.md)). Authorization at the edge is defence in depth
rather than the real gate: the handler independently enforces owner-or-privileged-role. The action
serializes the package itself and returns `File(payload, ExportContentType, BuildFileName(...))` rather than an `ObjectResult`, because content negotiation would render the document inline
and the point of the endpoint is a saved file.

**Both consumers have adopted the base, and the subclass is the whole app-side controller.** ADC ships
`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/UsersDataExportController.cs` and
Store ships
`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/UsersDataExportController.cs`,
each a sealed `[Route("Users")]` controller deriving from `DataExportControllerBase<ExportUserDataQuery>`
(ADC, Store) whose only member is the `CreateQuery` override (ADC, Store).
Neither app's `UsersController` holds an export action any more: Store's own remarks point at the
subclass instead (`MMCA.Store/.../UsersController.cs`), and ADC's carries the list, delete and
avatar actions under its class-level `[Authorize]` (`MMCA.ADC/.../UsersController.cs`) with no export
of its own. Both Identity service hosts turn the gate on
(`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json`, `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/appsettings.json`), so the file download,
the `Content-Disposition` name and the 404-when-disabled posture are the behavior both deployed
endpoints exhibit. Each app's integration tier pins that from the outside: ADC asserts the `attachment`
disposition and the `user-data-{userId}-` name
(`MMCA.ADC/Tests/Integration/MMCA.ADC.Identity.IntegrationTests/Attendee/UserExportTests.cs`),
and Store asserts the exact `user-data-{userId}-{yyyyMMdd}.json` file name
(`MMCA.Store/Tests/Integration/MMCA.Store.Identity.IntegrationTests/Users/UserExportTests.cs`).

### The completeness fitness rule is deferred, deliberately
A `PiiEntitiesAreExportable` rule as a sibling to `EntitiesWithPiiImplementAnonymizable` (ADR-005) is the
obvious guard: every entity carrying `[Pii]` should be reachable by some registered section. It is
**not** shipped. Written today it would fail every consumer on the release that introduces it, before any
of them could register a section, which is the opposite of how a fitness function should enter a codebase
([ADR-015](015-architecture-fitness-functions.md)). It is recorded as a follow-up so the gap stays
visible rather than being forgotten.

### Adoption in the lockstep sweep
ADC and Store rebased their existing handlers onto the base as thin subclasses that keep the route and
the `User.ExportForbidden` ownership error. The document did not stay the same: in the framework
envelope the account fields sit under `subject` instead of at the root, the named per-module section
properties are entries in the `sections` array, and a format version is added. Each app's handler and
integration tests were rewritten for the new shape. Each then replaced its hand-written
action with a `UsersDataExportController` subclass on the same URL space, so the published path did not move. ADC's Engagement section already carries the check-in and points data added
by [ADR-072](072-qr-badge-check-in-and-points.md)
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/Exports/UserEngagementExportDTO.cs`), so it re-registers that projection as an `IUserDataExportSection` rather than adding data. ADC
implements three sections, Engagement, Notifications and Conference
(`MMCA.ADC/.../Identity.Application/Users/UseCases/ExportUserData/EngagementUserDataExportSection.cs`, `NotificationUserDataExportSection.cs`, `ConferenceUserDataExportSection.cs`), registered in that
order, which is the order they appear in the document
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/DependencyInjection.cs`), and
Store two, Sales and Catalog
(`MMCA.Store/.../Identity.Application/Users/UseCases/ExportUserData/SalesUserDataExportSection.cs`, `CatalogUserDataExportSection.cs`), both registered in
`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/IdentityModule.cs`.
MMCA.Helpdesk has an Identity module
(`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.API/IdentityModule.cs`) but does not adopt:
it has no export handler, controller or section of its own. `AddInfrastructure` still registers the
framework's `SignInSessions` section there, and nothing reads it.

## Rationale
- **The two halves of a handler have different owners.** The ownership gate, the aggregate load, the
  fan-out, the per-section catch and the envelope are the same decisions in both apps, in the same order,
  for the same regulatory reason. The field-by-field projection of a `User` cannot be: it names app types.
  `UserOwnershipRule` is the evidence for the split; it stays a plain helper rather than a base class
  because both base handlers, `DeleteUserHandlerBase` and `ExportUserDataHandlerBase`, call it
  (`UserOwnershipRule.cs`).
- **A degraded package beats no package when the clock is legal.** Failing the whole document because
  one peer is down converts a partial answer into no answer plus a retry loop, and the retry loop does
  not make the peer come back. Best-effort with no signal would be silent data loss, which is why the
  per-section boolean is part of the contract rather than a logging convention.
- **Sections generalize a contract both apps already wrote.** ADC's `IUserEngagementExportService`,
  `IUserNotificationExportService` and `IUserConferenceExportService` and Store's
  `IUserSalesExportService` and `IUserCatalogExportService` are the same shape with different nouns:
  one read for one person, returning that module's slice of the document (four return a
  single per-module export DTO; `IUserNotificationExportService` returns a list of
  `UserNotificationExportItemDTO` rows, `MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Shared/UserNotifications/IUserNotificationExportService.cs`).
  The peer's key is its own. ADC's three take the user id. Store's two take the customer id, because Sales
  and Catalog key their data by it, and the Sales one also takes an optional guest contact email. The user
  id belongs to `IUserDataExportSection`, and each Store section resolves the linked customer from it: an
  account with no customer gets a complete, empty section without a call to the peer, and the email is
  passed only when the account has confirmed it (`SalesUserDataExportSection.cs`,
  `CatalogUserDataExportSection.cs`).
  Naming the shape once means a new store of personal data is registered rather than wired into a handler, and a peer that gets
  extracted into a service changes only which implementation is registered.
- **A format version costs one field and buys the ability to change the envelope.** The envelope now
  belongs to the framework and will move on a framework release, so a reader that can name the contract
  it received is the difference between an evolvable document and a frozen one.
- **An abstract base is what a NuGet-delivered endpoint can be when the query type is app-owned.** Discovery
  is not the obstacle: a host that references `MMCA.Common.API` usually finds its concrete controllers
  already, and `AddNotificationControllers` only makes that dependency explicit
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Notifications/DependencyInjection.cs`). The obstacle is
  the type: a concrete controller in the framework assembly cannot name (or construct) each app's
  `ExportUserDataQuery`. Shipping the action, the attributes and the file delivery on a base whose one
  abstract member is the query factory keeps the endpoint absent for a host that did not subclass, and
  costs the adopter a class declaration and one expression.
- **A fitness rule that fails everything on arrival does not get adopted, it gets suppressed.** ADR-015's
  value comes from rules that hold on the day they land. Recording the deferral keeps the gap in the
  record instead of hiding it behind a suppression.

## Trade-offs
- **Best-effort degradation can return a quietly incomplete package.** `Available = false` is the only
  signal, and nothing forces a caller, a UI, or the subject to read it. A section that fails on every
  attempt produces an export that looks successful every time.
- **A legally required endpoint now depends on two things a host can get wrong quietly.** The gate means
  an Identity host that leaves `Privacy.DataExport` off answers 404 and the app has no other DSAR
  surface, which ADC records in the settings file itself
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json`); and the route lives on
  the subclass, so the tokenized `[Route("[controller]")]` would resolve to `UsersDataExport` and move
  the published path, which is why both apps spell the literal `Users`
  (`MMCA.Store/.../UsersDataExportController.cs`). Neither mistake fails a build.
- **Nothing proves a section exists for every store of personal data.** The completeness of an export is
  exactly the set of sections a consumer chose to register; a module holding personal data that registers
  none is invisible to the export, and the fitness rule that would catch it is deferred.
- **The export reads live data with no snapshot and no transaction across sections.** Sections are read
  sequentially from their own stores, so a package assembled while the subject is mutating their own
  account can be internally inconsistent (an order visible in one section and absent from another).
- **There is no asynchronous or large-export path in v1.** The request is synchronous and holds a
  response open while every section runs, so the slowest section paces the whole export and a subject
  with a large history pays for it in wall-clock time on an HTTP request.
- **The access record is a hard dependency of the export.** Because a failed audit-trail write fails
  the export
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ExportUserData/ExportUserDataHandlerBase.cs`), a trail outage in a host that has the trail on turns into a failed data-subject request,
  even when every section succeeded. That is the opposite posture to the per-section degradation above,
  chosen because releasing personal data without a record of who took it is the worse failure.
- **No export-specific rate limit.** The only per-user bound on how often a privileged caller may
  produce an export is the framework's global limiter, which both Identity hosts register and which
  partitions every authenticated request by user id
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`, wired as the `GlobalLimiter`). In front of it, a request that
  arrives through either app's gateway also passes the edge limiter
  ([ADR-088](088-gateway-edge-responsibilities.md)): a fixed window keyed by client IP, not by user,
  chained with one replica-wide ceiling on in-flight requests from any source
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs`).
  It gives an export no special treatment, and it has exemptions: where the matching secret is
  configured, proven synthetic traffic skips both limiters, and a proven trusted
  internal caller, such as a UI host's server-side calls, skips the ceiling and, unless it is counted
  under the visitor address it forwards, the window too. Nothing limits the
  export endpoint on its own.
- **The envelope now moves on the framework's schedule.** A consumer's export document shape is no longer
  the consumer's to version: a change to `UserDataExportDTO` reaches every app on the next lockstep bump
  ([ADR-016](016-lockstep-versioning-masstransit-pin.md)), the cost of not writing the orchestration
  three times.
- **The ownership gate trusts the caller's claims.** `UserOwnershipRule` compares `CurrentUserId` and the
  role against the target, both taken from the validated token
  ([ADR-004](004-authentication-dual-fetch.md)), so an export is only as strong as the token that asked
  for it, and the privileged-role bypass is a full read of anyone's personal data by design.

## Revision (2026-10-01)
No decision or rationale changed. Store now registers a second export section: alongside Sales it
contributes `CatalogUserDataExportSection` (`SectionName` "Catalog", `MMCA.Store/.../Identity.Application/Users/UseCases/ExportUserData/CatalogUserDataExportSection.cs`), backed by `IUserCatalogExportService`
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Exports/IUserCatalogExportService.cs`) and
registered at `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/IdentityModule.cs`, so the
adoption paragraph and the sections rationale now name it. This is the extension point working as
decided: a new store of personal data arrived as a registration. The rate-limit trade-off is narrowed to
"no export-specific limit", since the global per-user limiter applies to the endpoint, and it now names the
unused `OnExportCompletedAsync` hook (`ExportUserDataHandlerBase.cs`). Citations refreshed:
`DeleteUserHandlerBase.cs`, `DataExportControllerBase.cs`, and the ADC section classes.

## Revision (2026-10-06)
- The export base's role hook is named as shipped: `HasExportPrivilege(string? currentUserRole)`
  (`ExportUserDataHandlerBase.cs`, passed to `UserOwnershipRule.CheckOwnership`), not a
  `HasDeletePrivilege`-style hook; `HasDeletePrivilege` exists only on `DeleteUserHandlerBase.cs`.
- The code references in this ADR were re-checked against the source.
- Remaining anchors re-verified against current source.

## Revision (2026-10-21)
Re-verified against current source. No decision, rationale or trade-off changed; the export base, the
controller base and Store's adoption are as described. ADC's adoption moved: it now contributes a third
section.
1. ADC registers three export sections, not two: Engagement, Notifications, then Conference
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/DependencyInjection.cs`),
   alongside the framework's own `SignInSessions` section, so an ADC export carries four
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`).
   The new one is `ConferenceUserDataExportSection` (`SectionName` "Conference", `MMCA.ADC/.../Identity.Application/Users/UseCases/ExportUserData/ConferenceUserDataExportSection.cs`), backed by `IUserConferenceExportService`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Exports/IUserConferenceExportService.cs`).
   The adoption paragraph now names it, and the sections rationale names ADC's
   `IUserNotificationExportService`
   (`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Shared/UserNotifications/IUserNotificationExportService.cs`)
   and `IUserConferenceExportService` alongside `IUserEngagementExportService`. As in the 2026-10-01
   revision, the store of personal data arrived as a registration.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. No decision, rationale or trade-off changed: the export base, the
controller base, the per-user global limiter and both consumers' adoption are as described. Only
anchors in the live sections had drifted; the dated revisions above keep their anchors as written.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. No decision, rationale or trade-off changed: the export base, the
controller base, the per-user global limiter and both consumers' adoption are as described. One Context
paragraph presented superseded source remarks as current, and anchors in the live sections had drifted;
the dated revisions above keep their anchors as written.
1. The Context paragraph on `UserOwnershipRule` quoted remarks ("was written out four times across the
   two apps" and "because the two data-export handlers stay app-level") that no longer exist in
   source. It now states that reasoning as the history behind the hoist, and records what the remarks
   say today: the idiom is held once as a plain helper called by both `DeleteUserHandlerBase` and
   `ExportUserDataHandlerBase`, with the identical decision and error shape
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UserOwnershipRule.cs`). The
   Rationale bullet on the split no longer says the rule is a helper because the split had not been
   made; it now says the rule stays a plain helper because both base handlers call it.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision, the section extension point, the degradation contract, the
controller base and both consumers' adoption are unchanged. The export base moved: it now records every
completed export on the audit trail, which retires one trade-off and adds another.
1. The base takes an `IAuditTrailWriter`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ExportUserData/ExportUserDataHandlerBase.cs`)
   and writes one `Exported` row through `RecordAsync` after assembling the
   package and before `OnExportCompletedAsync`; a failed write fails the export.
   Both Identity hosts turn the trail on (ADC `Program.cs` and `appsettings.json`; Store
   `Program.cs`), so both apps record exports. The Decision now states
   this, and both consumer handlers pass the writer to the base (ADC `ExportUserDataHandler.cs`, Store).
2. The trade-off "no export audit beyond the ownership gate" is retired: it said nothing records that
   an export was produced. `OnExportCompletedAsync` is now documented for app extras (a metric, a
   notification) rather than an access-log row, and neither app overrides it. A new
   trade-off names the cost: a trail write failure fails the export. The rate-limit half of the old
   bullet still holds and stands on its own.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision, the framework `SignInSessions` section, its registration in
`AddInfrastructure` beside the refresh-session store and its contents (every row, never a token hash) are
unchanged. `AddInfrastructure` now registers the refresh-session table's model contributor (ADR-148) between
the store and the section.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision, the rationale and the conclusion of the rate-limit
trade-off (no export-specific limit) are unchanged. That trade-off called the service-side global
limiter the only bound on export frequency, which left out the gateway edge limiter, and its anchors
had drifted. The dated revisions above keep their anchors as written.
1. The trade-off now says the global limiter is the only per-user bound and names the edge limiter in front of
   it: a per-client-IP fixed window chained with a replica-wide concurrency ceiling
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs`), registered and
   used by both gateways (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs`;
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`). The committed settings of both are 120 requests
   per 60 seconds and a concurrency limit of 200 (`appsettings.json` in each); ADC's production template
   raises the window to 3000 requests when `conferenceMode` is on, which it is not by default
   (`MMCA.ADC/infra/main.bicep`), and leaves the concurrency limit alone. Both proxy `/Users/{**catch-all}`
   with no route rate-limit policy and no bypass entry. The trade-off also names the two exemptions, each off
   until its secret is configured: proven synthetic traffic skips both limiters
   (`GatewayRateLimitingExtensions.cs`), and a proven trusted internal caller skips the concurrency ceiling,
   and the window unless it is counted under the visitor address it forwards.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)
The endpoint, the handler base and the sections are unchanged. What is new is the client half: each app
had its own download code and its own delete-account steps, and the two had drifted (Store's delete left
the device registered for push).
1. **Download.** `DownloadMyDataButton`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Account/DownloadMyDataButton.razor`)
   calls `users/{id}/export` as the signed-in user and saves the file under the name the server sends,
   or `user-data-{id}.json` when it sends none (`DownloadMyDataButton.razor.cs`).
2. **Delete.** `DeleteMyAccountButton`, the erasure half ([ADR-005](005-soft-delete-vs-erasure.md)),
   asks for confirmation, takes the device off the push list while the token still works, deletes the
   account through `IAccountUIService`, then signs out and lands on the home page. When the delete is
   refused, the device is registered again and the user stays on the page
   (`DeleteMyAccountButton.razor.cs`). A push failure never decides the deletion.
3. **What an app does.** It places the two buttons in its own card and keeps its own text around them:
   ADC in `LegalAndDataCard.razor` and `Profile.razor`, Store in `YourDataCard.razor`.
   `AddUIShared` registers the client
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`), so the apps no longer
   ship an export or delete-account client of their own.

## Revision (2027-01-01)
Re-verified against current source. The decision, the handler base, the section extension point, the
degradation contract and the controller base are unchanged. The delete half of the client moved after the
2026-12-24 revision, and four statements in the live sections did not match source.
1. **Store has its own delete button.** `YourDataCard.razor` places the framework's `DownloadMyDataButton`
   and Store's `DeleteAccountButton`
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.UI/Pages/Users/Profile/DeleteAccountButton.razor.cs`).
   It follows the framework button's steps, uses its texts and deletes through the same
   `IAccountUIService`. The difference is that it shows the server's own message when an order stops the
   deletion: `AccountDeletionErrorCodes.OpenOrder` (a paid order has not
   shipped, or a payment is in progress) or `OrdersNotChecked` (the
   orders could not be checked). ADC places both framework buttons, the download in
   `LegalAndDataCard.razor` and the delete in `Profile.razor`.
2. **A failed delete is not always a refusal.** `DeleteMyAccountButton`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Account/DeleteMyAccountButton.razor.cs`)
   registers the device again only when the failure shows that the account survives. When the error type is
   `Unexpected`, `Unavailable`, `Unauthorized` or `NotFound` (`IsOutcomeUnknown`), the account may already
   be erased, so the button shows a warning and leaves the device off the push list. A cancelled call
   leaves it off too. An account that survived registers again at the next start. Store's button
   applies the same rule after it checks the two order codes, which always mean that nothing was erased.
3. **Adoption.** The sweep did not leave the consumers' surface and tests untouched: the exported document
   moved to the framework envelope in both apps and the tests moved with it. The route and the
   `User.ExportForbidden` error stayed. MMCA.Helpdesk now has an Identity module and still has no export
   endpoint.
4. **Rationale.** The per-module contracts are not all keyed by the user id: Store's `IUserSalesExportService`
   and `IUserCatalogExportService` take the customer id. The controller base is abstract because the query
   type is app-owned, not because MVC fails to find controllers in a package.

## Related
[ADR-005](005-soft-delete-vs-erasure.md) (the erasure half of the same privacy obligation, whose
`IAnonymizable` opt-in and `[Pii]` guard are this contract's mirror: one erases what the other copies),
[ADR-033](033-resource-ownership-authorization.md) (the resource-ownership axis this gate belongs to,
expressed as `UserOwnershipRule` rather than the action filter because the check happens in the
Application layer), [ADR-031](031-feature-flag-management.md) (the `[FeatureGate]` on the shipped
controller and the 404-not-403 posture a disabled export takes),
[ADR-015](015-architecture-fitness-functions.md) (the deferred `PiiEntitiesAreExportable` rule that would
make section coverage an invariant rather than a discipline),
[ADR-016](016-lockstep-versioning-masstransit-pin.md) (why hoisting a shared envelope is a release
obligation across every consumer at once), [ADR-013](013-result-pattern.md) (the `Result` the handler
returns on a denied ownership check, surfaced at the HTTP edge rather than thrown),
[ADR-004](004-authentication-dual-fetch.md) (the validated principal the ownership gate trusts),
[ADR-075](075-audit-trail.md) (the audit trail every completed export now writes its `Exported` row
to, which makes the trail a hard dependency: a failed write fails the export).
