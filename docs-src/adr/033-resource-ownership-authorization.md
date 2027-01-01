# ADR-033: Resource-Ownership Authorization (Row-Level + Action Filter)

## Status
Accepted (2026-07-02, revised 2026-07-25, 2026-08-01, 2026-08-31, 2026-09-10). Revised 2026-10-01 (the fail-closed owner gate and the per-record ownership check are now framework code in `OwnershipHelper`; see Revision below). Revised 2026-10-06: the CSV export's fail-closed `AllowUnscopedExport` opt-in, which lets only the bypass role export an unscoped table, is now recorded in Adoption. Revised 2026-10-07: anchors refreshed after the v1.233.0 release. Revised 2026-10-21: the bypass check is `ICurrentUserService.IsInRole` over every role claim (v1.234.0), not a compare against the first role claim, and the bypass role is a required host-named argument with no `Admin` default. Revised 2026-10-26: anchors refreshed after the v1.261.0 release (changelog, `OwnershipHelper` overload and Store `ReviewsController` anchors cited in earlier revisions). Revised 2026-10-28: Store's `ReviewsController` calls `OwnershipHelper.IsAdmin` directly again (correcting Revision 2026-10-01), and anchors refreshed after the Store Sales controllers and ADR-020 moved. Revised 2026-11-23: the ADC Bookmarks delete is recorded as a call to the shared `OwnershipHelper.ValidateOwnershipAsync` (404 for a non-owner, 403 for an unresolvable claim), the filter guards three Bookmarks actions rather than two, ADC Conference's Q&A row-level adoption moves into Adoption, and anchors are refreshed. Revised 2026-12-06: the CSV export's per-request `AuthorizeExport` caller gate (a 403 that runs before any read) is recorded in Decision and Adoption, Store's Sales exports and ADC's Q&A exports are described through their `AuthorizeExport` overrides rather than an in-action gate call or an `ExportAsync` override, and anchors are refreshed. Revised 2026-12-18: the registered row scope (`IEntityScopeProvider`, v1.343.0), which scopes the default reads and the framework CRUD write handlers from one declaration, is recorded in Decision; Store's Sales controllers are described through their scope providers rather than `GetOwnershipSpecification`, the opt-in trade-off names the `EntityReadScopeDeclarationTestsBase` fitness rule, and anchors are refreshed. Revised 2026-12-24: `GetReadSpecificationAsync` is the only read hook (v1.353.0), an override replaces a registered provider on the reads, and the module scan registers every provider. Revised 2027-01-01: the opt-in restore path (`AddEntityRestore`) is recorded in Decision as a third place a registered scope applies, with its 403 when no provider is registered; the ADC Bookmarks create is recorded as an ownership-checked write; and Store's `OrdersController` is described as running only its unpaged list read itself.

## Context
ADR-020 added a permission (capability) layer over RBAC: it answers "what may this **role** do",
resolving a role to a permission so an endpoint can require a capability instead of a role name. It
explicitly scoped out the orthogonal question, "is this **my** order", recording that "Per-resource
ownership ("a customer may read only their own data") stays a separate concern (`OwnerOrAdminFilter`),
and a route needing both composes the two" (`020-permission-based-authorization.md`).

That carve-out names a mechanism that already ships in framework code but had no decision record of
its own. RBAC and permissions are principal-scoped: a customer with the Customer role may read orders,
but that role says nothing about *which* orders. Two endpoint shapes need a different, resource-scoped
check that the role/permission model cannot express:

- **Single-resource routes** (`GET /orders/{id}`, `GET /customers/{id}`): the id in the URL identifies
  one resource, and a non-admin caller must be denied if that resource is not theirs.
- **Collection/list routes** (`GET /orders`, `GET /shoppingcarts`): there is no id to check; the result
  set itself must be narrowed to the caller's own rows rather than returning everyone's data.

These are different problems (reject-one vs filter-many) and cannot be one mechanism. This ADR records
the shipped resource-ownership axis that sits beside ADR-020, not inside it.

## Decision
Provide a row/resource-level ownership axis in `MMCA.Common.API` (the `Authorization` folder), with two
enforcement points keyed on the caller's owner claim (`customer_id` by default) and a bypass role the
host always names (the framework declares no default role). A row scope can also be registered once per
entity in `MMCA.Common.Application`, which carries the collection half to the writes as well.

- **Single-resource action filter.** `OwnerOrAdminFilter`
  (`Source/Presentation/MMCA.Common.API/Authorization/OwnerOrAdminFilter.cs`) is a sealed
  `IAsyncActionFilter` whose primary constructor takes `ICurrentUserService` and
  `IOptions<OwnerOrAdminFilterOptions>`. Its ownership vocabulary comes from
  `OwnerOrAdminFilterOptions`
  (`Source/Presentation/MMCA.Common.API/Authorization/OwnerOrAdminFilterOptions.cs`). The two
  parameter names keep the framework's conventional defaults: `OwnerClaimType` `"customer_id"`
  (`OwnerOrAdminFilterOptions.cs`) and `OwnerParameterName` `"id"`
  (`OwnerOrAdminFilterOptions.cs`). `BypassRole` has no default and is `[Required]`
  (`OwnerOrAdminFilterOptions.cs`), validated by data annotations on first resolve, because the
  framework knows no role names: a host that applies the filter without naming a role from its own
  role constants fails loudly instead of silently bypassing for nobody. It short-circuits to the
  action for the bypass role
  (`OwnershipHelper.IsAdmin(currentUserService, settings.BypassRole)`, `OwnerOrAdminFilter.cs`);
  otherwise it reads the caller's owner claim via `GetClaimValue<int>(settings.OwnerClaimType)`
  (`OwnerOrAdminFilter.cs`) and returns `ForbidResult` (HTTP 403) if the claim is missing
  (`OwnerOrAdminFilter.cs`) or if the requested owner parameter resolves
  to an int that does not equal the claim (`OwnerOrAdminFilter.cs`).
  `TryGetOwnerParameter` reads that parameter from a **route value**
  (`/customers/{id}`) or, when the route lacks it, from a **model-bound query/body argument**
  (`?userId=42`), so the guard also covers list/query routes that carry the owner as a bound
  argument, not only route ids. It is registered scoped by `AddAPI`
  (`Source/Presentation/MMCA.Common.API/DependencyInjection.cs`) and applied as
  `[ServiceFilter(typeof(OwnerOrAdminFilter))]`, at class level (Store) or per action (ADC's
  `BookmarksController.cs`).
- **Collection ownership specification.** `OwnershipHelper`
  (`Source/Presentation/MMCA.Common.API/Authorization/OwnershipHelper.cs`) is a static helper.
  `GetOwnershipSpecification<TSpec, TId>` (`OwnershipHelper.cs`) returns `null` for the bypass
  role (`OwnershipHelper.cs`), and otherwise reads the caller's id claim
  (`GetClaimValue<TId>(claimType)`, `OwnershipHelper.cs`) and builds a `Specification` via the
  supplied factory, or returns `null` when the claim does not resolve (`OwnershipHelper.cs`); a
  convenience overload defaults the claim to `"customer_id"` (`OwnershipHelper.cs`). Both overloads take the bypass role as a required argument. The
  returned spec is a `Specification<TEntity, TId>` (`Source/Core/MMCA.Common.Domain/Specifications/Specification.cs`)
  whose `Criteria` expression (`Specification.cs`) the existing query pipeline (`IEntityQueryService`)
  translates to SQL, so a non-admin list query returns only the caller's rows. A `null` spec (bypass
  role) applies no filter.
- **Registered row scope, for reads and writes.** `IEntityScopeProvider<TEntity, TIdentifierType>`
  (`Source/Core/MMCA.Common.Application/UseCases/Crud/Scoping/IEntityScopeProvider.cs`) declares an
  entity's row scope once, as a scoped DI service returning a `Specification` or `null` for an unscoped
  caller (`IEntityScopeProvider.cs`). `ScanModuleApplicationServices` registers every provider in a
  module's Application assembly
  (`Source/Core/MMCA.Common.Application/DependencyInjection.ModuleScanning.cs`), so a provider is in
  force as soon as it is written. Where one is registered:
  - The default `EntityControllerBase.GetReadSpecificationAsync` returns its scope
    (`Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`, through
    `Source/Presentation/MMCA.Common.API/Scoping/EntityReadScope.cs`). It is the only read hook: a
    controller that overrides it replaces the provider's scope on the reads, while the writes keep it.
  - The framework CRUD write handlers (update, delete, child entity) filter the row they load by it in
    the same query (`DeleteEntityHandler.cs`, `MutateEntityHandlerBase.cs`, `ChildEntityHandlerBase.cs`, all through `EntityScope.LoadAsync`, which resolves the provider
    from the unit of work, `UnitOfWork.cs`), so an out-of-scope id answers not found whichever
    path sent the command. A hand-written handler, or one that overrides the load, keeps the scope by
    calling `EntityScope.LoadAsync` itself. The process-manager bases do not apply it: they load the
    process aggregate by id alone (`ProcessTimeoutHandlerBase.cs`, `ProcessDomainEventHandlerBase.cs`).
  - The opt-in restore path applies it too. `AddEntityRestore`
    (`Source/Core/MMCA.Common.Application/DependencyInjection.Crud.cs`) registers
    `GetRemovedEntitiesHandler` and `RestoreEntityHandler`, and both narrow the soft-deleted rows they
    read by the provider's scope, so restoring an out-of-scope row answers not found.
    `RemovedEntityControllerBase`
    (`Source/Presentation/MMCA.Common.API/Controllers/Restore/RemovedEntityControllerBase.cs`) is a
    separate controller, so it cannot see a scope declared by overriding `GetReadSpecificationAsync`. With
    no provider registered, both of its actions answer 403 (`Restore.RowScopeRequired`) unless the
    derived controller overrides `AllowUnscopedRestore`. Store, ADC and Helpdesk do not use this path.

  Without a provider, the built-in update and delete endpoints look the target up through the read
  specification first and answer the same 404 a read would (`RefuseOutOfScopeWriteAsync`, declared in
  `AggregateRootEntityControllerBase.cs` and called by its delete action and by the update action in
  `CrudEntityControllerBase.cs`), unless the controller turns `ScopeWritesToReadSpecification`
  off (`AggregateRootEntityControllerBase.cs`). That pre-check protects the endpoint only, not
  another sender of the same command.
- **Framework gates for the ambiguous `null` and for one record.** The same helper ships
  `RequireResolvableOwner<TId>` (`OwnershipHelper.cs`), which succeeds for the bypass role or a
  parsable owner claim and otherwise returns `Error.Forbidden` (a 403, `OwnershipHelper.cs`, built by the private `AccessDenied` at `OwnershipHelper.cs`), and
  `ValidateOwnershipAsync<TId>` (`OwnershipHelper.cs`), the per-mutation check: the bypass
  role passes without a lookup (`OwnershipHelper.cs`), a missing owner claim is refused with
  `Error.Forbidden` before any lookup (`OwnershipHelper.cs`), and a caller who does not own the
  record gets `Error.NotFound`, a 404, from the private `CheckOwnershipAsync`
  (`OwnershipHelper.cs`, the `NotFound`), supplied by a caller-provided
  existence predicate.
- **The bypass role is the single override on both.** `OwnershipHelper.IsAdmin`
  (`Source/Presentation/MMCA.Common.API/Authorization/OwnershipHelper.cs`) returns
  `ICurrentUserService.IsInRole(bypassRole)` (`OwnershipHelper.cs`), which checks every role claim
  the caller holds case-insensitively
  (`Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/ICurrentUserService.cs`),
  not only `ICurrentUserService.Role`, the first role claim (`ICurrentUserService.cs`). The
  `bypassRole` argument is required and has no default: the host names its own role. Both
  enforcement points consult it, so a caller holding the bypass role among any of its roles sees and
  touches any resource through either path. A registered scope provider decides its own bypass; Store's
  call `IsInRole` directly, the same check.
- **The filter denies by default.** When the owner parameter cannot be resolved (absent, non-int, or
  carried inside a bound model whose `ToString()` does not parse), the request is rejected. The
  filter originally fell through to the action in that case, which meant it silently stopped
  guarding any action whose parameter was optional or not an int: "nothing to compare" was being
  read as "nothing to enforce". An action that legitimately has no owner parameter opts out with
  `[AllowMissingOwner]`
  (`Source/Presentation/MMCA.Common.API/Authorization/AllowMissingOwnerAttribute.cs`), honored on the
  action or its controller through the endpoint metadata. The attribute is an assertion that the
  action is guarded some other way, so each application site must name that guard: an ownership
  specification that already narrows the rows, or its own authorization policy. The opt-out excuses
  only a *missing* parameter; an action carrying a foreign owner id is still denied, and a missing
  owner claim is still denied regardless.
- **Three failure shapes, by design.** The single-resource filter denies with 403 (`ForbidResult`),
  and so does a create that compares the owner named in its request body with the caller, because there is
  no stored row whose existence a 403 could reveal (ADC's Bookmarks create). A by-id read or a write that applies the row scope answers 404 for a row outside it, the same as for a
  row that does not exist (`AggregateRootEntityControllerBase.cs`, `DeleteEntityHandler.cs`). The collection path narrows rather than rejects, returning a
  filtered (possibly empty) result set to any caller it can scope. It answers 403 only when it cannot
  scope: the `RequireResolvableOwner` gate refuses a caller whose owner claim does not resolve
  (`OwnershipHelper.cs`), the CSV export refuses an unscoped read the controller has not
  opted in to (`EntityControllerBase.cs`), and the removed-rows read refuses, as the restore action beside
  it does, when no scope provider is registered and the controller has not opted in
  (`RemovedEntityControllerBase.cs`, described above). The export also runs a separate caller gate first,
  the controller's `AuthorizeExport` (`EntityControllerBase.cs`), which decides who may export
  at all rather than whether the rows can be scoped (`EntityControllerBase.cs`), so it may
  refuse a caller the collection path could scope. Adoption records the owner gate and both export
  refusals in use. Every shape
  flows through the caller's normal `Result`/HTTP edge (ADR-013), not exceptions.

**Applying the filter at controller level covers every action on that controller**, including ones
inherited from `EntityControllerBase` / `AggregateRootEntityControllerBase`. Adding it is therefore an
audit of the whole controller, not just of the routes that motivated it.

**Adoption.** MMCA.Store wires both in production. The filter guards
`MMCA.Store/.../Sales.API/Controllers/ShoppingCartsController.cs` and
`MMCA.Store/.../Identity.API/Controllers/CustomersController.cs` as a `[ServiceFilter]`. The
ownership specification scopes list/get queries, and both customer-owned Sales aggregates declare it
through a registered scope provider rather than in the controller:

- `ShoppingCartScopeProvider`
  (`MMCA.Store/.../Sales.Application/ShoppingCarts/Scoping/ShoppingCartScopeProvider.cs`) builds a
  `ShoppingCartByCustomerSpecification` (`ShoppingCartScopeProvider.cs`, `MMCA.Store/.../Sales.Application/ShoppingCarts/Specifications/ShoppingCartByCustomerSpecification.cs`, which filters by `Id` because a cart is keyed by customer, `ShoppingCartByCustomerSpecification.cs`).
- `OrderScopeProvider`
  (`MMCA.Store/.../Sales.Application/Orders/Scoping/OrderScopeProvider.cs`) builds an
  `OrdersByCustomerSpecification` (`OrderScopeProvider.cs`, `MMCA.Store/.../Sales.Application/Orders/Specifications/OrdersByCustomerSpecification.cs`, filtering
  by `CustomerId`, `OrdersByCustomerSpecification.cs`).

Both are registered by the module scan (`MMCA.Store/.../Sales.Application/DependencyInjection.cs`) and
share one decision, `CustomerScope.OwnCustomerId`
(`MMCA.Store/.../Sales.Application/Orders/Scoping/CustomerScope.cs`): `null` for an admin
(`IsInRole(RoleNames.Admin)`), otherwise the caller's `customer_id` claim, which is also
`null` when the claim does not resolve.

Neither controller overrides `GetReadSpecificationAsync`. The inherited hook
returns the provider's scope to the list, the paged list, the by-id read and every page the CSV export
streams (`EntityControllerBase.cs`). Where a controller runs the query itself it passes the same hook:
`ShoppingCartsController.GetByIdAsync` (`ShoppingCartsController.cs`) and the unpaged
`OrdersController.GetAllAsync` (`OrdersController.cs`). The paged list and the by-id read on
`OrdersController` call the base action, which applies the hook. The same providers scope the customer-facing writes: the
customer and admin order handlers on `MutateEntityHandlerBase` and the cart's `RemoveItemHandler`
(`RemoveItemHandler.cs`, on `RemoveChildEntityHandlerBase`) take the scope from the framework, while
`VerifyPaymentHandler` (`VerifyPaymentHandler.cs`) and the cart's add, change-quantity, clear and
check-out handlers (through `ShoppingCartLoad.cs`) call `EntityScope.LoadAsync` themselves.

Other Sales handlers load an order without the scope. Among them are three that serve guest orders, which
carry no customer id, so a signed-in customer's scope would refuse them:

- `GuestCancelOrderHandler` overrides the load and keeps the order only when its access token matches
  (`GuestCancelOrderHandler.cs`).
- `ClaimGuestOrderHandler` checks the access token and the account's email before it moves the order into
  the caller's account (`ClaimGuestOrderHandler.cs`).
- `CreateCheckoutSessionHandler` (`CreateCheckoutSessionHandler.cs`) checks neither itself: the guest
  endpoint proves the token, and `OrdersController` validates ownership, before either sends the command
  (`CreateCheckoutSessionHandler.cs`).

Handlers that act for the system rather than a customer load unscoped too, such as
`ProcessPaymentWebhookHandler`, which finds the order by its Stripe identifiers
(`ProcessPaymentWebhookHandler.cs`), and `ExpireUnpaidOrderInternalCommandHandler`, on the
process-timeout base (`ExpireUnpaidOrderInternalCommandHandler.cs`).
Store's `ScopedEntityLoadTests`
(`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Security/ScopedEntityLoadTests.cs`)
lists every such hand-written load with the reason it may see every row, and fails on one it does not list.

The export runs two refusals before it reads a row. First, `EntityControllerBase.ExportAsync` calls
the per-request caller gate `AuthorizeExport()`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`), ahead
of field validation and any query. The base gate returns success (`EntityControllerBase.cs`); a
controller overrides it to name its export audience, refusing everyone else in one of two styles
(`EntityControllerBase.cs`): with `ExportNotPermitted()`, a 403 `Error.Forbidden` carrying
`ExportNotPermittedErrorCode` (`Export.NotPermitted`, `EntityControllerBase.cs`), as ADC's Q&A exports do, or by returning an existing gate's own `Result` so its error code
survives, as both Store Sales exports do through their ownership gate (below). Second, the export fails
closed on a `null` scope: it refuses with `Error.Forbidden` when the read specification is `null`
and the controller has not opted in through `AllowUnscopedExport` (`EntityControllerBase.cs`, the refusal built by `UnscopedExportRefused`), which defaults to `false`
(`EntityControllerBase.cs`). Both Sales controllers opt in
only for the bypass role, `AllowUnscopedExport => OwnershipHelper.IsAdmin(currentUserService,
RoleNames.Admin)` (`ShoppingCartsController.cs`, `OrdersController.cs`), so an admin exports
the whole table and a non-admin with an unresolvable claim still gets a 403. `CustomersController`
opts in unconditionally (`CustomersController.cs`), because its export is already gated by
`[HasPermission(IdentityPermissions.CustomersManage)]` and its holders list every customer unscoped.
`OrdersController` does not use the class-level filter for its
mutating routes; it runs an explicit per-mutation ownership check, a private `ValidateOwnershipAsync`
(`OrdersController.cs`) that delegates to `OwnershipHelper.ValidateOwnershipAsync`
(`OrdersController.cs`), which lets the bypass role through via `IsAdmin`
(`OwnershipHelper.cs`). The only ownership logic the controller supplies is the existence predicate
(`OrdersController.cs`). Its two denial branches return different statuses on purpose:

- **Missing owner claim** (the caller carries no `customer_id`, checked at `OwnershipHelper.cs`):
  `Error.Forbidden`, a 403 (`OwnershipHelper.cs`). Nothing was looked up, so there is no
  resource whose existence a 403 could leak; this matches the filter's own missing-claim `ForbidResult`.
- **Owner mismatch** (the claim is present but the order is someone else's, the existence check at
  `OrdersController.cs`): `Error.NotFound`, a 404 rather than a 403
  (`OwnershipHelper.cs`), so the response does not reveal that another customer's order exists.

**A `null` specification means two different things, so the collection reads gate on it.** Store's two
row-scoped controllers each carry a private `RequireResolvableOwner()` wrapper
(`MMCA.Store/.../Sales.API/Controllers/ShoppingCartsController.cs`, `OrdersController.cs`)
that maps a failure through `HandleFailure`. The check itself is a private `ResolvableOwnerGate()`
(`ShoppingCartsController.cs`, `OrdersController.cs`) that calls the shared
`OwnershipHelper.RequireResolvableOwner` (`OwnershipHelper.cs`), and the same method backs
each controller's `AuthorizeExport` override (`ShoppingCartsController.cs`, `OrdersController.cs`), so the collection reads and the export refuse the same caller with the
same error.
Store's scope providers, like `OwnershipHelper.GetOwnershipSpecification`, return `null` both for an
admin (scoping deliberately skipped) and for a non-admin whose `customer_id` claim cannot be
resolved, and only the first may query unscoped. The gate lets the bypass role and any caller with a
resolvable claim through, and answers everyone else with `Error.Forbidden`, a 403 through the same
`Result`/HTTP edge as the rest (`OwnershipHelper.cs`). It runs on every list and
paged-list read (`ShoppingCartsController.cs`; `OrdersController.cs`), on the
order by-id read (`OrdersController.cs`), and on the CSV export through `AuthorizeExport`, which
the inherited `ExportAsync` runs first (`EntityControllerBase.cs`). This is the concrete
mitigation for the "claim-based ownership trusts the token" trade-off below: claim-less Customer
tokens are issuable in practice, because customer linking on registration can fail without failing
the registration itself, so "no claim" is treated as deny rather than as no scoping.

Every host that applies the filter configures its vocabulary, because the bypass role is required
configuration rather than a framework default. MMCA.ADC's Engagement module is the worked example.
`AddModuleEngagementAPI`
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/DependencyInjection.cs`) calls
`services.Configure<OwnerOrAdminFilterOptions>(...)` (`DependencyInjection.cs`) to point the shared
filter at ADC's own ownership terms: `ClaimTypes.NameIdentifier` as the owner claim
(`DependencyInjection.cs`), its own `Organizer` role constant as the bypass role
(`DependencyInjection.cs`), and the `userId`
query argument its Bookmarks list endpoints bind (`DependencyInjection.cs`). ADC's token carries the
user id in `sub` alone; the JWT bearer handler maps inbound `sub` onto `ClaimTypes.NameIdentifier`, so
that is the type the principal the filter inspects actually carries (`DependencyInjection.cs`).
The filter type is unchanged; only the options differ, which is exactly what the options object exists
for. The Bookmarks
**delete** runs the per-mutation check instead: `DeleteAsync`
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/BookmarksController.cs`)
calls the shared `OwnershipHelper.ValidateOwnershipAsync<UserIdentifierType>` with the same
`NameIdentifier` claim and `Organizer` bypass role (`BookmarksController.cs`), supplying only
the existence predicate, so a non-owner gets 404 and an unresolvable claim gets 403 (the
same existence-hiding pattern Store's `OrdersController` uses). The **create** has no stored row to look
up, so `CreateAsync` compares the `UserId` in the request body with the caller's own
(`ICurrentUserService.UserId`): unless the caller holds `Organizer`, a body id that differs from the
caller's, or a caller whose own id does not resolve, is refused with a 403 `Bookmarks.Forbidden`. ADC's Conference module carries the
row-level half too. `EventQuestionAnswersController` and `SessionQuestionAnswersController` share a base that
overrides `GetReadSpecificationAsync` through the two-generic `GetOwnershipSpecification`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Questions/QuestionAnswersControllerBase.cs`),
which scopes the inherited reads on both, and gates the four inherited reads (the list, the paged list, the
lookup and the by-id read) on a private `RequireResolvableOwner()` wrapper over the shared helper. A fifth
read, `GetMineAsync` (`[HttpGet("mine")]` in each controller), takes neither: it runs the base's
`ReadMineAsync` (`QuestionAnswersControllerBase.cs`), which refuses an unresolvable `NameIdentifier` claim
with its own inline `Error.Forbidden` and applies `OwnedByUserSpecification` for every role, `Organizer`
included, so an Organizer filling in their own feedback sees only their own answers. The export is
`Organizer`-only outright: both controllers override `AuthorizeExport()` with the base's
`OrganizerOnlyExport()` (`QuestionAnswersControllerBase.cs`), which returns success for the `Organizer` role
and `ExportNotPermitted()` (a 403 `Export.NotPermitted`) for everyone else, and the inherited `ExportAsync`
runs it before any row is read (`EntityControllerBase.cs`). So unlike Store a non-bypass caller gets no scoped
export at all, and the `AllowUnscopedExport` opt-in for `Organizer` (`QuestionAnswersControllerBase.cs`) is
what lets that export then run unscoped.

**The deny-by-default audit.** Both Store controllers apply the filter at class level, so every action
on them was reviewed and the ones with no owner parameter now carry `[AllowMissingOwner]` with the
guard that replaces the check named at each site:

| Action | Guard that replaces the parameter check |
| --- | --- |
| `ShoppingCartsController.GetAllAsync` (both overloads) | `ShoppingCartByCustomerSpecification` from `ShoppingCartScopeProvider`, through `GetReadSpecificationAsync`, already narrows the rows to the caller, plus the `RequireResolvableOwner()` gate |
| `ShoppingCartsController.GetAllForLookupAsync` | `[HasPermission(SalesPermissions.ShoppingCartsManage)]` |
| `ShoppingCartsController.ExportAsync` (an override that exists only to carry `[AllowMissingOwner]`) | the same `GetReadSpecificationAsync` scoping the list endpoints read, plus the `AuthorizeExport()` override over the same `ResolvableOwnerGate()` |
| `CustomersController.GetAllAsync` (both overloads), `GetAllForLookupAsync` | `[HasPermission(IdentityPermissions.CustomersManage)]` |
| `CustomersController.ExportAsync` | `[HasPermission(IdentityPermissions.CustomersManage)]` |
| `CustomersController.DeleteAsync` | `[HasPermission(IdentityPermissions.CustomersManage)]` (`[AllowMissingOwner]`), so an owner cannot plain soft-delete their Customer row and skip the anonymizing erasure (ADR-005) |

Store states each of those guards as a capability, never as a role name: an endpoint requires what it
does and the module's grant table decides who holds it (ADR-020).

`CustomersController.CreateAsync` was inherited without its own policy and had been relying on the
filter failing open. Deny-by-default closes that, but only incidentally, because the action happens to
carry no owner parameter; it now states its own guard,
`[HasPermission(IdentityPermissions.CustomersManage)]` (`CustomersController.cs`) beside the
`[AllowMissingOwner]` opt-out (`CustomersController.cs`), matching the admin-gated create page that
is its only caller (`CustomersController.cs`). ADC's `BookmarksController` needs no annotation:
all three filtered actions bind a `[FromQuery, Required]` non-nullable `userId`
(`BookmarksController.cs`), so model validation rejects a missing
value before the filter runs.

## Rationale
- **Reject-one and filter-many are genuinely two mechanisms.** A single-resource route has an id to
  compare, so a short action filter that 403s on a mismatch is the cheapest correct guard. A collection
  route has no id; narrowing it means pushing a predicate into the query, which a filter cannot do
  without re-running the query itself. Forcing both through one abstraction would either over-fetch then
  post-filter (leaky, and breaks paging counts) or fail to scope lists at all.
- **Ownership lives beside RBAC, not inside it.** Role/permission resolution (ADR-020) is a property of
  the principal; ownership is a relation between the principal and a specific row. Keeping them separate
  lets a route compose both (require a capability *and* own the resource) without either model growing a
  resource-condition concept it was not designed for.
- **A `Specification` composes with the existing pipeline.** The row-scope is expressed as a
  `Specification<TEntity, TId>` whose `Criteria` is an EF-translatable expression
  (`Specification.cs`), so it slots into `IEntityQueryService` alongside
  filtering, sorting, paging, and projection (and can be `And`-composed with other specs, `SpecificationExtensions.cs`, building an `AndSpecification`, `Specification.cs`) rather than
  introducing a parallel query path.

## Trade-offs
- **Opt-in, with the read-scope declaration enforced by a fitness rule.** The `[ServiceFilter]` is never
  automatic: a controller that forgets it leaves its id routes unguarded by the filter, the same
  audit-the-inventory caveat as ADR-019 / ADR-020 / ADR-021. The row scope is also declared per entity or
  controller, but a missing declaration fails a build-time test: `EntityReadScopeDeclarationTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Api/EntityReadScopeDeclarationTestsBase.cs`)
  rejects any concrete `EntityControllerBase` controller with no `GetReadSpecificationAsync` override that
  reads the caller, no scope provider for its entity, no `[PublicCachedReads]` and no reviewed entry, and
  any declared provider that is not registered. Store
  (`Tests/Architecture/MMCA.Store.Architecture.Tests/Api/EntityReadScopeDeclarationTests.cs`), ADC
  (`Tests/Architecture/MMCA.ADC.Architecture.Tests/Api/ReadScope/EntityReadScopeDeclarationTests.cs`)
  and Helpdesk
  (`Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Security/EntityReadScopeDeclarationTests.cs`)
  subclass it. That rule does not see how a load is written. The opt-in `ScopedEntityLoadTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Security/ScopedEntityLoadTestsBase.cs`)
  does: a type that reads, or bulk-changes, an entity with a scope provider must go through `EntityScope` or
  be listed with a reason. It judges the type and not each load in it, and it sees neither a load through a
  generic type parameter nor one through `IEntityQueryService`, so a hand-written controller read that does
  not pass `GetReadSpecificationAsync` still leaks.
- **Claim-based ownership trusts the token.** Both points key on the configured owner claim
  (`customer_id` by default) being present and correct, so their correctness depends entirely on the
  upstream token validation (ADR-004); a missing claim 403s (filter) or yields a `null` spec (helper,
  which for a non-admin returns `null` and therefore no scoping, so callers must not treat a missing
  claim as "admin"). Store's two row-scoped controllers close that with the `RequireResolvableOwner()`
  gate recorded in Adoption, but a `null` from the helper (`OwnershipHelper.cs`) or from a
  scope provider (`CustomerScope.cs`) is still ambiguous by itself, so every new collection
  read still opts in to the gate rather than inheriting it; the opt-in is one call to the shared
  `OwnershipHelper.RequireResolvableOwner`, not a copy kept per controller.
- **The filter assumes the owner parameter equals the owning id.** `OwnerOrAdminFilter` compares its
  configured owner parameter, resolved from either a route value or a model-bound argument, against the
  configured owner claim (`OwnerOrAdminFilter.cs`). That holds where the resource is keyed by the
  owner (the cart, the customer profile, a user's own bookmarks) but not where a resource has a separate
  id and a foreign-key owner; those (orders) need the spec or an explicit per-id check instead.
- **This is ownership, not ABAC.** It answers "is this row mine" against a single id claim with an admin
  override; it does not evaluate arbitrary resource attributes, hierarchies, or delegated access. A
  richer policy would be a different mechanism, not a parameter on this one.

## Related
ADR-020 (the role/permission RBAC layer this complements, and whose explicit
`020-permission-based-authorization.md` scope-out this fills), ADR-034 (the generic entity query
pipeline / `IEntityQueryService` the collection-scoping `Specification` slots into), ADR-013 (failures
surface as `Result`/HTTP at the edge, the filter as a 403 `ForbidResult`), ADR-004 (the validated
principal and owner claim both enforcement points trust), ADR-078 (the CSV export endpoint, whose
per-controller scoping hook is what lets an export inherit the same ownership specification as the list
it mirrors).

## Revision (2026-07-25)
An audit against the code. No behavior changed; the ADR text did.

1. **The per-mutation check's failure shape was described as one branch, and it is two.**
   `ValidateOwnershipAsync` was recorded as deliberately returning 404 rather than 403. That is true
   only of the owner-mismatch branch. The missing-claim branch returns `Error.Forbidden` (403), which
   leaks nothing because no lookup has happened yet. Adoption now states each branch separately.
2. The `OwnerOrAdminFilter` class doc comment grew and the deny-by-default `[AllowMissingOwner]` fallback was
   inserted between the claim check and the owner comparison.

## Revision (2026-08-01)
No behavior changed; `OrdersController` was refactored (a constructor parameter added,
`GetOwnershipSpecification()` and the `IsAdmin` property extracted, `ValidateOwnershipAsync` moved) since the
2026-07-25 pass.

## Revision (2026-08-31)
Behavior changed on both adopters since the 2026-08-01 pass.

1. **The ambiguous `null` specification is now gated.** `OwnershipHelper.GetOwnershipSpecification`
   returns `null` for an admin and for a non-admin whose owner claim cannot be resolved, and Store's
   collection reads used to run unscoped in both cases. Both row-scoped controllers now carry a
   `RequireResolvableOwner()` gate that 403s the second caller (`ShoppingCartsController.cs`, `OrdersController.cs`). Recorded in Adoption and referenced from the claim-based-ownership
   trade-off it answers.
2. **The Store guards are capabilities, not a role policy.** The deny-by-default table named a
   `RequireAdmin` policy; that identifier no longer exists anywhere in MMCA.Store source. The
   annotated actions state `[HasPermission(SalesPermissions.ShoppingCartsManage)]` and
   `[HasPermission(IdentityPermissions.CustomersManage)]` instead (ADR-020), including
   `CustomersController.CreateAsync` (`CustomersController.cs`).
3. **The table was two rows short.** Both CSV exports carry `[AllowMissingOwner]` and were missing:
   `ShoppingCartsController.ExportAsync`, guarded by the `GetReadSpecificationAsync` row
   scoping plus the fail-closed gate, and `CustomersController.ExportAsync`, guarded by the
   customer-management capability. Sales exports read the caller's own ownership specification through
   `GetReadSpecificationAsync` (`ShoppingCartsController.cs`) and `GetExportSpecification`
   (`OrdersController.cs`), so an export matches the list endpoint it mirrors (the ADR-078
   follow-up); the Customers export stays capability-gated, because its list endpoints are not row
   scoped and there is no ownership specification to reproduce.
4. **ADC's owner claim is `ClaimTypes.NameIdentifier`, not `user_id`.** The token carries the user id
   in `sub` alone and the JWT bearer handler maps it onto `ClaimTypes.NameIdentifier`, which is what
   the Engagement module configures (`DependencyInjection.cs`). The `user_id` wording was wrong,
   not merely mis-anchored.
5. The ADR-020 carve-out quote is cited from `020-permission-based-authorization.md`, and the stale `ADRs/`
   path prefix is dropped, since the ADRs are canonical under `Website/docs-src/adr/`.

## Revision (2026-09-10)

**ADC adopts both enforcement points, so the "Engagement Bookmarks only" framing above is no longer
the whole inventory.** The Adoption text describes ADC through the action-filter half alone; its
Conference module carries the row-level half as well, on the canonical shape rather than an inline
variant of it.

1. **Two Conference controllers resolve the specification through the shared helper.**
   `EventQuestionAnswersController` overrides `GetExportSpecification()` and resolves it through
   `OwnershipHelper.GetOwnershipSpecification`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/EventQuestionAnswersController.cs`, the call), and `SessionQuestionAnswersController` does the same
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionQuestionAnswersController.cs`, the call). Both take the two-generic overload in
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/OwnershipHelper.cs`, yielding an
   `OwnedByUserSpecification` for an attendee and `null` for an Organizer. Because
   `EntityControllerBase.GetReadSpecificationAsync` defaults to `GetExportSpecification`, the override
   scopes every read on those controllers, not only the export.
2. **Both fail closed on an unresolvable owner.** Each controller carries the same private
   `RequireResolvableOwner()` gate Store's row-scoped controllers use
   (`EventQuestionAnswersController.cs`, called; `SessionQuestionAnswersController.cs`, called). That
   is the answer to the ambiguous `null` recorded in the 2026-08-31 revision: the helper returns
   `null` for an Organizer bypass and for a claim-less non-Organizer, and only the first may read
   unscoped, so the second gets 403 instead of an unscoped read.
3. **The gate is a per-controller method, not framework code.** `RequireResolvableOwner` exists four
   times, once per row-scoped controller: `MMCA.Store/.../OrdersController.cs`,
   `MMCA.Store/.../ShoppingCartsController.cs`, and ADC's two above. Nothing in MMCA.Common
   declares it. Four identical copies of a fail-closed authorization gate is the kind of duplication
   that eventually diverges in one copy, so it is named here as a candidate for extraction rather
   than as the settled shape.
4. **One Store site is adjacent, not a fifth adopter.** Catalog's `ReviewsController` uses
   `OwnershipHelper.IsAdmin` (`MMCA.Store/.../ReviewsController.cs`) and scopes through its own
   `ResolveOwner()` rather than through `GetOwnershipSpecification`, so it belongs to the
   helper's audience without being an instance of the row-level pattern this record describes.

## Revision (2026-10-01)
The fail-closed gate this record named as a candidate for extraction (Revision 2026-09-10, item 3) is
now framework code. MMCA.Common v1.216.0 (`MMCA.Common/CHANGELOG.md`) adds two members to
`OwnershipHelper`: `RequireResolvableOwner<TId>` (`OwnershipHelper.cs`), the "bypass role or
resolvable owner claim" gate that answers the ambiguous `null` with a 403, and
`ValidateOwnershipAsync<TId>` (`OwnershipHelper.cs`), the per-record check (bypass role passes, missing claim 403, non-owner 404). The four row-scoped controllers keep a
private `RequireResolvableOwner()` only as a thin wrapper that delegates to the helper
(`ShoppingCartsController.cs`, `OrdersController.cs`, and ADC's `EventQuestionAnswersController.cs` and
`SessionQuestionAnswersController.cs`), and Store's `OrdersController.ValidateOwnershipAsync` and Catalog's
`ReviewsController` (`ReviewsController.cs`) delegate to the helper's per-record check, so the `IsAdmin`
property on `OrdersController` no longer exists. This supersedes Revision 2026-09-10, item 4:
`ReviewsController` no longer calls `OwnershipHelper.IsAdmin` directly (its only helper use is
`ReviewsController.cs`). The statuses (403 for a missing claim, 404 for a non-owner) are unchanged. Decision,
Adoption and the claim-based-ownership trade-off now describe the helper. The deny-by-default table gains
`CustomersController.DeleteAsync` (`CustomersController.cs`), which carries
`[HasPermission(IdentityPermissions.CustomersManage)]` and `[AllowMissingOwner]` so an owner cannot
soft-delete their Customer row without the anonymizing erasure (ADR-005).

## Revision (2026-10-06)
An audit against the code. Enforcement behavior is unchanged; one gate the record omitted is now in it.

1. **The export's unscoped opt-in is recorded.** `EntityControllerBase.ExportAsync` refuses a `null`
   read specification with `Error.Forbidden` unless the controller overrides `AllowUnscopedExport`
   (`EntityControllerBase.cs`, default `false`). Store's two row-scoped controllers
   opt in for the bypass role only (`ShoppingCartsController.cs`, `OrdersController.cs`) and
   `CustomersController` opts in unconditionally behind its capability gate (`CustomersController.cs`).
   ADC's two Q&A controllers do the same with their `Organizer` bypass role
   (`EventQuestionAnswersController.cs`, `SessionQuestionAnswersController.cs`). Adoption now
   states it.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. Enforcement behavior is unchanged: the filter, the ownership
specification, the fail-closed `RequireResolvableOwner<TId>` gate and the per-record
`ValidateOwnershipAsync<TId>` check read as recorded.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The filter, the ownership specification, the fail-closed
`RequireResolvableOwner<TId>` gate, the per-record `ValidateOwnershipAsync<TId>` check and their 403/404 split
read as recorded. Who counts as the bypass role moved, and Revision 2026-10-07's "enforcement behavior is
unchanged" no longer holds for `IsAdmin`.

1. **`IsAdmin` checks every role claim.** `OwnershipHelper.IsAdmin` (`OwnershipHelper.cs`) returns
   `currentUserService.IsInRole(bypassRole)` (`OwnershipHelper.cs`), which matches any role claim
   case-insensitively (`ICurrentUserService.cs`). It no longer compares `ICurrentUserService.Role`,
   the first role claim only (`ICurrentUserService.cs`), so a caller holding the bypass role as a
   second role is now privileged on both enforcement points, agreeing with an inline `IsInRole` check.
   Shipped in MMCA.Common v1.234.0 (`MMCA.Common/CHANGELOG.md`, under the header).
2. **The bypass role has no `Admin` default.** `IsAdmin` and both `GetOwnershipSpecification`
   overloads take `bypassRole` as a required argument (`OwnershipHelper.cs`); the
   `= "Admin"` default was removed in v1.201.0 (`MMCA.Common/CHANGELOG.md`, under the header). Decision now says the host always names the role.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The filter, the ownership specification, the bypass check over
every role claim, the fail-closed `RequireResolvableOwner<TId>` gate and the per-record
`ValidateOwnershipAsync<TId>` check read as recorded.

1. The two-generic `GetOwnershipSpecification<TSpec, TId>` overload is declared at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/OwnershipHelper.cs`, with the convenience
   overload delegating. Store Catalog's `ReviewsController`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ReviewsController.cs`) declares
   `ResolveOwner()` and its private `ValidateOwnershipAsync`, which delegates to
   `OwnershipHelper.ValidateOwnershipAsync`.

## Revision (2026-10-28)
Re-verified against current source. The filter, the ownership specification, the bypass check over
every role claim, the fail-closed `RequireResolvableOwner<TId>` gate, the per-record
`ValidateOwnershipAsync<TId>` check and their 403/404 split read as recorded. One statement in an earlier
revision no longer holds.

1. **`ReviewsController` calls `OwnershipHelper.IsAdmin` directly.** Revision 2026-10-01 records that
   Store Catalog's `ReviewsController` no longer calls `IsAdmin` and that its only helper use is the
   per-record check. Both hold no longer: its remove action computes
   `byOwner = !OwnershipHelper.IsAdmin(currentUserService, RoleNames.Admin)`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ReviewsController.cs`)
   after its private `ValidateOwnershipAsync` (delegating to
   `OwnershipHelper.ValidateOwnershipAsync`) admits the caller, so the handler knows whether
   an administrator or the owner is withdrawing the review. It remains adjacent to the row-level
   pattern rather than an instance of it (Revision 2026-09-10, item 4): no read in the controller is
   narrowed by owner. Its own `ResolveOwner()` only resolves the author's customer id for
   a new review in `SubmitAsync` (answering 403 when there is none), and the public list
   filters by `ReviewsByProductSpecification` and `PublishedReviewsSpecification`, not
   through `GetOwnershipSpecification`.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The filter, the ownership specification, the bypass check over
every role claim, the fail-closed `RequireResolvableOwner<TId>` gate, the per-record
`ValidateOwnershipAsync<TId>` check, their 403/404 split and the export's fail-closed `AllowUnscopedExport`
opt-in read as recorded. Three statements about ADC in the live sections no longer held.

1. **The Bookmarks delete uses the shared helper.** Adoption described a separate DB-backed inline
   check returning 404-not-403. `DeleteAsync`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/BookmarksController.cs`)
   calls `OwnershipHelper.ValidateOwnershipAsync<UserIdentifierType>` with
   `ClaimTypes.NameIdentifier` and `RoleNames.Organizer`, supplying only the existence predicate: a non-owner gets 404 and an unresolvable claim gets 403 before any lookup.
2. **The filter guards three Bookmarks actions, not two.** `[ServiceFilter(typeof(OwnerOrAdminFilter))]`
   sits on `GetUserBookmarksAsync` (`BookmarksController.cs`), `GetChangesAsync` and
   `GetBookmarkedSessionIdsAsync`, and each binds `[FromQuery, Required] UserIdentifierType
   userId`, so the "needs no annotation" conclusion holds for all three.
3. **ADC Conference's row-level adoption is now in Adoption.** It was recorded only in Revisions
   2026-09-10, 2026-10-01 and 2026-10-06. `EventQuestionAnswersController` and
   `SessionQuestionAnswersController` override `GetExportSpecification()` through the two-generic
   `GetOwnershipSpecification`, gate the four inherited reads on the `RequireResolvableOwner()` wrapper, serve
   the caller's own answers through `GetMineAsync` (its own inline `Error.Forbidden` and
   `OwnedByUserSpecification(callerId)` for every role), and override `ExportAsync` to `Forbid()` any
   non-`Organizer` before the base export, whose `AllowUnscopedExport` opt-in then lets the `Organizer` export
   unscoped.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The filter, the ownership specification, the bypass check over
every role claim, the fail-closed `RequireResolvableOwner<TId>` gate, the per-record
`ValidateOwnershipAsync<TId>` check, their 403/404 split and the export's fail-closed
`AllowUnscopedExport` opt-in read as recorded. The export gained a caller gate the record omitted, and the
Store Sales and ADC Q&A exports now refuse through it.

1. **The export runs a per-request caller gate first.** `EntityControllerBase.ExportAsync` calls
   `protected virtual Result AuthorizeExport()`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`, default
   success) before field validation or any read, and `ExportNotPermitted()`
   builds the standard 403 `Error.Forbidden` carrying `ExportNotPermittedErrorCode`
   (`Export.NotPermitted`). Decision's "Two failure shapes" and Adoption now record it.
2. **Store's Sales exports gate through `AuthorizeExport`, not an in-action call.** Both controllers
   route the fail-closed check through a private `ResolvableOwnerGate()`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/ShoppingCartsController.cs` and `OrdersController.cs`, the helper call) shared by the `RequireResolvableOwner()`
   wrapper and the `AuthorizeExport()` override (`ShoppingCartsController.cs`, `OrdersController.cs`). `OrdersController` no longer overrides `ExportAsync`;
   `ShoppingCartsController` keeps an override only to carry `[AllowMissingOwner]`.
3. **ADC's Q&A export is Organizer-only through `AuthorizeExport`, not a `Forbid()` override.**
   Neither `EventQuestionAnswersController` nor `SessionQuestionAnswersController` overrides
   `ExportAsync`; each overrides `AuthorizeExport()` to return success for `Organizer` and
   `ExportNotPermitted()` otherwise. The behavior is unchanged: a non-Organizer still gets no scoped
   export, now as a 403 `Export.NotPermitted` instead of a bare `Forbid()`.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The filter, `OwnershipHelper` and its live anchors, the bypass check
over every role claim, the fail-closed `RequireResolvableOwner<TId>` gate, the per-record
`ValidateOwnershipAsync<TId>` check, their 403/404 split, both export refusals and the ADC adoption read
as recorded. The framework gained a registered row scope that also covers writes, and Store's Sales module
declares its ownership through it.

1. **A row scope is registered once and applies to reads and writes.** MMCA.Common v1.343.0
   (`MMCA.Common/CHANGELOG.md`, under the header) adds
   `IEntityScopeProvider<TEntity, TIdentifierType>`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/Scoping/IEntityScopeProvider.cs`).
   The default `GetReadSpecificationAsync` returns its scope
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`), and
   the framework CRUD write handlers (update, delete, child entity) filter their load by it. Decision
   now records it, with the 404 an out-of-scope row answers, together with the
   `RefuseOutOfScopeWriteAsync` pre-check that covers the built-in write endpoints without a provider
   (`AggregateRootEntityControllerBase.cs`). The failure-shapes bullet cited in Revision
   2026-12-06 is now "Three failure shapes".
2. **Store's Sales controllers no longer build a specification.** `GetOwnershipSpecification()` and the
   `GetReadSpecificationAsync` and `GetExportSpecification` overrides are gone from
   `ShoppingCartsController` and `OrdersController`; `ShoppingCartScopeProvider` and `OrderScopeProvider`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/DependencyInjection.cs`) supply the
   scope. Store calls `OwnershipHelper` for `RequireResolvableOwner`, `ValidateOwnershipAsync` and
   `IsAdmin` only; the remaining callers of `GetOwnershipSpecification` are ADC's two Q&A controllers
   (`EventQuestionAnswersController.cs`, `SessionQuestionAnswersController.cs`).
3. **An undeclared read scope fails a test.** The opt-in trade-off now names
   `EntityReadScopeDeclarationTestsBase`, subclassed in Store, ADC and Helpdesk, and what it does not
   check.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)
MMCA.Common v1.353.0 leaves one place to declare a read scope and closes two gaps in how a
scope is enforced. The ownership filter, `OwnershipHelper`, the write scoping and the 403/404 split are unchanged.

1. **One read hook.** `GetExportSpecification` is removed. `GetReadSpecificationAsync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`) scopes
   every read, the export included, so a reader looks in one place and its name says what it does. A
   controller that overrode the old hook overrides this one, and wraps the result in a `ValueTask` when it
   has nothing to await, as ADC's `EventsController` and `QuestionAnswersControllerBase` do.
2. **An override wins over a provider on the reads.** The old hook yielded to a registered provider; the
   remaining one replaces it. An entity with a provider therefore needs no override, or an override that
   combines both.
3. **A provider that is written is in force.** `ScanModuleApplicationServices` registers it. An
   unregistered provider scoped nothing, and nothing reported it. Store dropped its two manual
   registrations.
4. **Two checks.** `EntityReadScopeDeclarationTestsBase` gains `DeclaredScopeProviders_AreRegistered`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Api/EntityReadScopeDeclarationTestsBase.cs`),
   which fails while a declared provider is missing from `RegisteredServiceTypes`; Store reads that list
   from its module's own registration code
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Api/EntityReadScopeDeclarationTests.cs`).
   The opt-in `ScopedEntityLoadTestsBase` covers the loads a handler writes itself, and Store subclasses it.
   ADC and Helpdesk declare no provider, so neither has a load for it to judge.

`AuthorizeExport` (who may download) and `AllowUnscopedExport` (whether the whole table may leave) stay
separate from the row scope, because they answer different questions.

## Revision (2027-01-01)
Re-verified against current source. The ownership filter, `OwnershipHelper`, the bypass check over every
role claim, the single read hook, the write scoping of the update, delete and child-entity handlers, the
403/404 split and both export refusals read as recorded. Two places where ownership is enforced were
missing, and one description of Store was too broad.

1. **The restore path applies a registered scope.** `AddEntityRestore`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Crud.cs`, added in v1.348.0)
   registers `RestoreEntityHandler` and `GetRemovedEntitiesHandler`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/Restore/`), and both read through
   the provider's scope. `RemovedEntityControllerBase` refuses with a 403 when no provider is registered
   and `AllowUnscopedRestore` is not overridden. Decision now records it, and its failure-shapes bullet
   lists that refusal.
2. **The ADC Bookmarks create checks the owner.** `CreateAsync`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/BookmarksController.cs`)
   answers 403 to a caller without the `Organizer` role whose request names another user, or whose own id
   does not resolve. Adoption now records it beside the delete, and the failure-shapes bullet names it.
3. **Only the unpaged `OrdersController` list read runs the query itself.** Only the unpaged `GetAllAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/OrdersController.cs`) passes
   `GetReadSpecificationAsync` explicitly. The paged list and the by-id read call the base action, so the
   rows are scoped the same way.
