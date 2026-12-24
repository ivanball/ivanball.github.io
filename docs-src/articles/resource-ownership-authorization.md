# Resource-ownership authorization: which rows you may touch, not just which actions

> Series: MMCA.Common · Article #29 (deep-dive) · Pillar P2/P4 · Group G08 · Rubric §11 · ADR-033 ·
> Status: grounded in `Website/docs-src/adr/033-resource-ownership-authorization.md`, the
> `MMCA.Common.API/Authorization` source (`OwnerOrAdminFilter`, `AllowMissingOwnerAttribute`,
> `OwnershipHelper` including `RequireResolvableOwner` and `ValidateOwnershipAsync`), the
> `EntityControllerBase.GetReadSpecificationAsync` and `AuthorizeExport` hooks
> with the fail-closed `AllowUnscopedExport` export rule, the `IEntityScopeProvider` row-scope registration
> (`MMCA.Common.Application` `UseCases/Crud/Scoping`, read side `MMCA.Common.API/Scoping/EntityReadScope`),
> the `MMCA.Common.Domain` `Specification` base, and the MMCA.Store (Sales `OrderScopeProvider`,
> `ShoppingCartScopeProvider`, `CustomerScope`) and MMCA.ADC adoptions. No em dashes.

**Subtitle:** Article 24 covered what a role or permission lets you *do*. It said, explicitly, that
"a customer may read only their own order" is a different concern. This is that concern. RBAC answers
which action; ownership answers which rows, and the two are not the same check.

---

Picture the role check passing. A request arrives with a valid token, the principal carries the
`Customer` role, and your policy says a customer may call `GET /orders/{id}`. Authorization succeeds.
Nothing is wrong with the role check. It answered the question it was built to answer: is this caller
allowed to read orders. It is allowed.

Now substitute the id. Customer A, fully authenticated, requests `GET /orders/9817`, an order that
belongs to customer B. The role check passes again, because the role check never looked at the id. It
cannot. A role is a property of the principal: "this person may read orders." It says nothing about
*which* orders, because "which" is not a fact about the principal at all. It is a relation between the
principal and a specific row.

That is the axis RBAC structurally cannot express, and Article 24 said so out loud. Its trade-offs
section named the gap directly: "A customer may read only their own order is a different concern (an
`OwnerOrAdminFilter`), and a route that needs both composes the two." The permission layer decoupled
endpoints from role names and then stopped, on purpose. This article is the mechanism it pointed at.

## Why it matters

The failure mode here has a name, and it is not obscure. The OWASP API Security Top 10 lists Broken
Object Level Authorization (the modern label for the classic Insecure Direct Object Reference, IDOR) as
API1, the number-one risk to web APIs. The shape is always the same: the endpoint authenticates the
caller, authorizes the *action*, and then trusts an id from the URL without checking that the row behind
that id belongs to the caller. Increment the integer, read someone else's invoice.

What makes it so common is that it hides behind a green light. Every role check passes. Every test that
asserts "a customer can read an order" passes. The hole only appears when the order in the URL is not the
caller's, and that is exactly the case a who-can-do-what test rarely sets up. You do not get a stack
trace. You get a 200 with the wrong customer's data in it.

So the missing axis is not a nicety layered on top of RBAC. It is the half of authorization that the
role model was never designed to carry, and leaving it implicit is how a perfectly "authorized" endpoint
leaks across tenants.

## The MMCA answer: two enforcement points, one bypass

The first instinct is to look for a single ownership abstraction. There is not one, and ADR-033 is
explicit about why: there are two genuinely different problems wearing one name.

A single-resource route (`GET /orders/{id}`, `GET /customers/{id}`) has an id in the URL. The job is to
reject one request when that id is not the caller's. A collection route (`GET /orders`,
`GET /shoppingcarts`) has no id to check. The job is to narrow the result set to the caller's own rows
before it is ever returned. Reject-one and filter-many cannot be the same mechanism: a filter cannot
narrow a list without re-running the query, and a query predicate cannot 403 a single bad id. MMCA.Common
ships one piece for each, keyed on the same claim, sharing the same bypass role, and a third piece that
exists only because the filter refuses to guess: an attribute an action uses to declare that it has no
owner parameter to compare. The collection piece is a specification with two delivery routes: a
controller hook built through a static helper, or a scope provider registered once in DI that the read
endpoints and the framework's write handlers both apply. Beside the helper sit two fail-closed checks, so
a controller that scopes by ownership does not hand-write its own gate either.

**Single-resource routes get an action filter.** `OwnerOrAdminFilter`
(`Source/Presentation/MMCA.Common.API/Authorization/OwnerOrAdminFilter.cs:31`) is a sealed
`IAsyncActionFilter` whose primary constructor takes `ICurrentUserService` and an
`IOptions<OwnerOrAdminFilterOptions>` (`OwnerOrAdminFilter.cs:32-33`), so the vocabulary it enforces is
host-configurable. It short-circuits to the action for a caller in the bypass role
(`OwnerOrAdminFilter.cs:43`, passing the configured `settings.BypassRole`); otherwise it reads the
caller's owner claim via `GetClaimValue<int>(settings.OwnerClaimType)` (`OwnerOrAdminFilter.cs:49`;
`OwnerClaimType` defaults to `customer_id`, `OwnerOrAdminFilterOptions.cs:16`) and returns a
`ForbidResult` (HTTP 403) if that claim is missing (`OwnerOrAdminFilter.cs:51`,
`OwnerOrAdminFilter.cs:53`) or if the requested owner parameter resolves to an int that does not equal
the claim (`OwnerOrAdminFilter.cs:73`, `OwnerOrAdminFilter.cs:75`). That parameter
(`OwnerParameterName`, default `id`, `OwnerOrAdminFilterOptions.cs:31`) is read from either a route
value (`OwnerOrAdminFilter.cs:95-97`) or, when absent from the route, a model-bound query or body
argument (`OwnerOrAdminFilter.cs:102-104`), by `TryGetOwnerParameter` (`OwnerOrAdminFilter.cs:93`,
called at `OwnerOrAdminFilter.cs:57`), both parses invariant-culture. Only a matching owner value falls
through to the action (`OwnerOrAdminFilter.cs:79`). It is registered as a scoped service by `AddAPI`
(`Source/Presentation/MMCA.Common.API/DependencyInjection.cs:91`, `AddAPI` declared at `:48`) and
applied per controller as `[ServiceFilter(typeof(OwnerOrAdminFilter))]`.

**The framework names no roles, so the host must.** `BypassRole` is `[Required]` with no default
(`OwnerOrAdminFilterOptions.cs:23-24`), and `AddAPI` registers the options with
`ValidateDataAnnotations()` and deliberately not `ValidateOnStart()` (`DependencyInjection.cs:97-98`,
the rationale at `:93-96`): validating at startup would fail every host that never applies the filter,
so the data-annotation message lands on first resolve, in front of the host that actually uses it. A
host that applies the filter without naming a role gets that failure rather than a silent bypass for
nobody.

**And when there is nothing to compare, the filter denies.** That is the interesting default, because the
obvious one is wrong. If `TryGetOwnerParameter` cannot resolve the parameter (absent, not an int, or
carried inside a bound model), the request gets a `ForbidResult` (`OwnerOrAdminFilter.cs:57`,
`OwnerOrAdminFilter.cs:63`). Falling through to the action instead would read "nothing to compare" as
"nothing to enforce", which silently stops guarding any action whose parameter is optional or not an
integer: the guard disappears with no error, no exception and nothing for a who-can-do-what test to
catch. ADR-033 records deny-by-default as the deliberate choice
(`033-resource-ownership-authorization.md:112-123`). An action that genuinely has no owner parameter says
so out loud with `[AllowMissingOwner]`
(`Source/Presentation/MMCA.Common.API/Authorization/AllowMissingOwnerAttribute.cs:21`, an
`AttributeTargets.Class | AttributeTargets.Method` attribute with `Inherited = true`,
`AllowMissingOwnerAttribute.cs:20`), which the filter honors on the action or its declaring controller
through the endpoint metadata (`HasAllowMissingOwner`, `OwnerOrAdminFilter.cs:61`,
`OwnerOrAdminFilter.cs:84`). The opt-out excuses a *missing* parameter only: an action carrying a foreign
owner id is still denied, and a missing owner claim is still denied regardless.

**Collection routes get an ownership Specification.** `OwnershipHelper`
(`Source/Presentation/MMCA.Common.API/Authorization/OwnershipHelper.cs:11`) is a static helper. Its
`GetOwnershipSpecification<TSpec, TId>` (`OwnershipHelper.cs:41`) takes the bypass role as a required
argument (`OwnershipHelper.cs:45`) and returns `null` for a caller who holds it
(`OwnershipHelper.cs:52`, `OwnershipHelper.cs:54`), and otherwise reads the caller's id claim
(`GetClaimValue<TId>(claimType)`, `OwnershipHelper.cs:57`) and builds a specification through a supplied
factory (`OwnershipHelper.cs:58`); a convenience overload defaults the claim name to `"customer_id"`
(`OwnershipHelper.cs:71-76`, the literal at `:76`) and still requires the role (`:74`). The object it
hands back is a `Specification<TEntity, TIdentifierType>`
(`Source/Core/MMCA.Common.Domain/Specifications/Specification.cs:15`) whose `Criteria` is an
EF-translatable expression tree (`Specification.cs:23`). That is the same specification type from Article
6: it slots straight into the existing query pipeline, which translates the predicate to SQL, so a scoped
list query returns only the caller's rows. A `null` specification (the bypass case) applies no filter,
and because these are real specifications they compose, an `AndSpecification` (`Specification.cs:80`)
ties the ownership scope to any other criteria a query already carries.

**Or register the scope once, for reads and writes alike.** A controller hook scopes that controller's
reads, and nothing else. `IEntityScopeProvider<TEntity, TIdentifierType>`
(`Source/Core/MMCA.Common.Application/UseCases/Crud/Scoping/IEntityScopeProvider.cs:29`) moves the same
specification out of the controller: one `GetScopeAsync` method (`IEntityScopeProvider.cs:36`) returns
the caller's row scope, or `null` for a caller who is not scoped. You write one per scoped entity type in
the module's Application assembly, and `ScanModuleApplicationServices` registers it with a scoped lifetime
so it can read the current user (`IEntityScopeProvider.cs:9-10`,
`Source/Core/MMCA.Common.Application/DependencyInjection.ModuleScanning.cs:87`). The
default `EntityControllerBase.GetReadSpecificationAsync` asks the request's services for that provider
and returns its scope, or `null` when none is registered (`EntityControllerBase.cs:684-686`, through
`Source/Presentation/MMCA.Common.API/Scoping/EntityReadScope.cs:38-45`). The framework's update, delete
and child-entity handlers apply the same provider in the query that loads their target
(`MutateEntityHandlerBase.cs:141`, `DeleteEntityHandler.cs:113`, `ChildEntityHandlerBase.cs:133`, all
through `EntityScope.LoadAsync`), so an out-of-scope id answers "not found" exactly like a missing one,
whether the command came from the built-in endpoint, a gRPC service, an internal command or a custom
action (`IEntityScopeProvider.cs:16-21`). One provider scopes every read action and every
framework write load for that entity.

**One bypass role, on both.** Both points call `OwnershipHelper.IsAdmin` (`OwnershipHelper.cs:24`), which
returns `ICurrentUserService.IsInRole` for the `bypassRole` its caller supplies (`OwnershipHelper.cs:27`):
a case-insensitive match against every role claim the caller holds
(`Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/ICurrentUserService.cs:83-84`), not
only `ICurrentUserService.Role`, which is the first role claim (`ICurrentUserService.cs:23`). A caller
holding the bypass role alongside other roles is therefore bypassed at both points, the same answer an
inline `IsInRole` check gives (the helper's remarks, `OwnershipHelper.cs:18-23`). That parameter has no
default value, and the XML doc says why: the framework declares no role names
(`OwnershipHelper.cs:13-17`, the sentence at `:16`). MMCA.Store names its own `RoleNames.Admin` at both
points: as the filter's `BypassRole` in each module that applies it
(`MMCA.Store/.../Sales.API/DependencyInjection.cs:48`, `MMCA.Store/.../Identity.API/DependencyInjection.cs:64`)
and in the one ownership decision its Sales scope providers share, `CustomerScope.OwnCustomerId`, which
makes the same `IsInRole(RoleNames.Admin)` test
(`MMCA.Store/.../Sales.Application/Orders/Scoping/CustomerScope.cs:20`). One predicate, consulted by the
filter and by the row scope, so a privileged caller sees and touches any resource through either path
and you do not maintain two definitions of "may see everything."

**The helper also owns the two fail-closed checks.** A `null` from `GetOwnershipSpecification`, or from
a scope provider built the same way, means two different things: the caller holds the bypass role, or the
caller's owner claim cannot be resolved, and only the first may read unscoped. `RequireResolvableOwner<TId>` (`OwnershipHelper.cs:97-110`) tells them
apart: it succeeds for the bypass role or a parsable owner claim and otherwise fails with
`Error.Forbidden`, a 403 (`OwnershipHelper.cs:107-109`, the error built at `:180-181`).
`ValidateOwnershipAsync<TId>` (`OwnershipHelper.cs:139-163`) is the per-record check for a mutation: the
bypass role passes without a lookup (`:152-155`), a missing owner claim fails with the same 403 before any
lookup (`:157-160`), and a caller who does not own the record gets `Error.NotFound`, a 404
(`:175-177`), so the existence of someone else's record cannot be probed. Both take the claim type and
the bypass role from the caller, exactly as the rest of the helper does, so a host's vocabulary flows
through unchanged.

Notice the deliberately different failure shapes. The single-resource filter denies with a 403
`ForbidResult`. The ownership specification never 403s: it returns a filtered, possibly empty, result
set, and the only 403 on a collection read comes from the separate resolvable-owner gate, never from the
query. A write whose target falls outside a registered scope answers "not found", like a scoped read of
someone else's row. All of them flow through the caller's normal `Result`/HTTP edge, not exceptions.

```csharp
// Illustrative of shape: the enforcement points, assembled from the real members.

// (1) Single-resource: the filter's core check (OwnerOrAdminFilter.cs:43-79), options-driven.
var settings = options.Value;   // OwnerOrAdminFilterOptions: OwnerClaimType, BypassRole, OwnerParameterName

if (OwnershipHelper.IsAdmin(currentUserService, settings.BypassRole))
{
    await next().ConfigureAwait(false);   // bypass-role short-circuit, both points share this predicate
    return;
}

var ownerId = currentUserService.GetClaimValue<int>(settings.OwnerClaimType);   // default claim: customer_id
if (ownerId is null) { context.Result = new ForbidResult(); return; }   // 403: no claim

// OwnerParameterName (default "id") is read from a route value OR a model-bound query/body argument.
if (!TryGetOwnerParameter(context, settings.OwnerParameterName, out var requestedId))
{
    // Deny by default: nothing to compare is not nothing to enforce. An action with no owner
    // parameter opts out explicitly with [AllowMissingOwner] and names the guard that replaces this.
    if (!HasAllowMissingOwner(context))
    {
        context.Result = new ForbidResult();   // 403: unresolvable owner parameter
    }
    else
    {
        await next().ConfigureAwait(false);
    }

    return;
}

if (requestedId != ownerId.Value)
{
    context.Result = new ForbidResult();   // 403: requested owner is not the caller's
    return;
}

await next().ConfigureAwait(false);   // only a matching owner value gets here

// (2) Collection: the row scope, registered once (Store's Sales Application layer). The default
//     GetReadSpecificationAsync returns it to every read, and the framework write handlers filter
//     the row they load by it. The bypass role gets null (no filter); everyone else gets a spec the
//     query translates to SQL. The framework names no role, so the host does (Store: RoleNames.Admin).
services.ScanModuleApplicationServices<ClassReference>();   // registers every IEntityScopeProvider in the assembly

// OrderScopeProvider : IEntityScopeProvider<Order, OrderIdentifierType>
public ValueTask<Specification<Order, OrderIdentifierType>?> GetScopeAsync(CancellationToken cancellationToken) =>
    ValueTask.FromResult<Specification<Order, OrderIdentifierType>?>(
        CustomerScope.OwnCustomerId(currentUserService) is { } customerId   // null: Admin, or no claim
            ? new OrdersByCustomerSpecification(customerId)
            : null);

// (3) The fail-closed gate every collection read and the export run first: null means "bypass role"
//     OR "unresolvable claim", and only the first may read unscoped. The helper answers the second with 403.
private Result ResolvableOwnerGate() =>
    OwnershipHelper.RequireResolvableOwner<CustomerIdentifierType>(
        currentUserService, StoreClaimTypes.CustomerId, RoleNames.Admin, nameof(OrdersController), nameof(Order));

private ObjectResult? RequireResolvableOwner() =>          // the query endpoints call this first
    ResolvableOwnerGate() is { IsFailure: true } gate
        ? HandleFailure(gate.Errors)
        : null;

protected override Result AuthorizeExport() => ResolvableOwnerGate();   // the inherited export runs this first
```

## How MMCA.Store wires it

This is not framework-only theory. MMCA.Store turns both points on in production. The filter guards the
shopping-cart and customer-profile controllers as a class-level
`[ServiceFilter(typeof(OwnerOrAdminFilter))]`
(`MMCA.Store/.../Sales.API/Controllers/ShoppingCartsController.cs:50`,
`MMCA.Store/.../Identity.API/Controllers/CustomersController.cs:35`). The row scope does not live in a
controller at all. Sales declares two scope providers in its Application layer, registered by the module
scan (`MMCA.Store/.../Sales.Application/DependencyInjection.cs:93`): `OrderScopeProvider`
(`Sales.Application/Orders/Scoping/OrderScopeProvider.cs:36-44`) returns an
`OrdersByCustomerSpecification` that filters by `CustomerId`
(`OrdersByCustomerSpecification.cs:18`, `order => order.CustomerId.Equals(customerId)`), and
`ShoppingCartScopeProvider` (`Sales.Application/ShoppingCarts/Scoping/ShoppingCartScopeProvider.cs:22-30`)
returns a `ShoppingCartByCustomerSpecification` that filters by `Id`, because a cart is keyed by its
customer (`ShoppingCartByCustomerSpecification.cs:24`, `cart => cart.Id.Equals(customerId)`). Both ask
`CustomerScope.OwnCustomerId` (`CustomerScope.cs:16-23`) whom to confine: nobody for an administrator,
the customer in the `customer_id` claim for anyone else, and nobody for a caller with no claim, which
covers system contexts such as the payment webhook and an anonymous guest (`OrderScopeProvider.cs:10-12`).
Neither controller overrides a read hook. `OrdersController` passes
`await GetReadSpecificationAsync(cancellationToken)`, the registered order scope, into each of its three
query call sites (`OrdersController.cs:108`, `:148`, `:184`), and the cart list overloads delegate to
the inherited actions, which read the same hook (`ShoppingCartsController.cs:106`, `:126`). The same
registration confines every order write a framework handler loads (cancel, pay, ship, deliver, update
shipment), from whatever path the command arrives, so an out-of-scope order id answers "not found"
(`OrderScopeProvider.cs:16-20`). Two guest-link handlers stay unscoped on purpose, because the order's
access token is their credential and a guest order has no customer id (`OrderScopeProvider.cs:23-28`).

Because both filtered controllers apply the filter at class level, deny-by-default forced an audit of
every action on them. The actions with no owner parameter carry `[AllowMissingOwner]`, and so does one
that has one: ten application sites across the two, each next to the guard that replaces or backs up
the parameter check. Four are on `ShoppingCartsController` (`ShoppingCartsController.cs:96`, `:111`,
`:140`, `:174`): the two cart list overloads are narrowed to the caller by the inherited
`GetReadSpecificationAsync`, which returns the registered cart scope, so ownership is enforced in the
query rather than on a route value, the lookup endpoint is gated by
`[HasPermission(SalesPermissions.ShoppingCartsManage)]` (`:142`), and the
CSV export is row-scoped the same way the lists are (more on that below). Six are on `CustomersController`
(`CustomersController.cs:53`, `:65`, `:82`, `:114`, `:135`, `:150`), all of them gated by
`[HasPermission(IdentityPermissions.CustomersManage)]` (`:55`, `:67`, `:84`, `:116`, `:134`, `:149`), a
capability rather than a role name (ADR-020). `CreateAsync` is the telling one: its remarks say that a
guard which holds by accident is one a later signature change can remove without anyone noticing
(`CustomersController.cs:127-132`). `DeleteAsync` is the odd one out, because it does take a route `id`:
without the override the owner would reach the inherited delete through the filter, and a plain
soft-delete of the Customer row skips the anonymizing erasure (ADR-005), so the override puts the action
behind the management capability and the owner erases through the user-deletion path instead
(`CustomersController.cs:142-147`).

`OrdersController` is the instructive one. It does *not* wear the class-level filter, because an order has
its own id and a separate foreign-key owner, so comparing the route `id` directly to `customer_id` would
be wrong. Instead its owner-facing mutating endpoints (checkout, verify-payment and cancel, call sites at
`OrdersController.cs:241`, `:298`, `:332`) run a per-record ownership check, while the admin-only
mark-paid action is gated by `[HasPermission(SalesPermissions.OrdersManage)]` instead (`:270`): a private
`ValidateOwnershipAsync` (`OrdersController.cs:345-361`) that delegates to
`OwnershipHelper.ValidateOwnershipAsync` (`OrdersController.cs:349`) with Store's `customer_id` claim and
`RoleNames.Admin` (`:351-352`). The only ownership logic the controller supplies is the existence
predicate, an order with this id whose `CustomerId` is the caller's (`OrdersController.cs:353-355`). The
helper then splits into two denial shapes on purpose. A caller carrying no `customer_id` claim at all gets
`Error.Forbidden`, a 403 (`OwnershipHelper.cs:157-160`): nothing was looked up, so there is no resource
whose existence a 403 could leak, and this matches the filter's own missing-claim `ForbidResult`. Only an
owner *mismatch*, where the claim is present but the order is someone else's, returns `Error.NotFound`, a
**404 rather than a 403** (`OwnershipHelper.cs:175-177`), so the response does not reveal that another
customer's order exists (the rationale is in the helper's remarks, `OwnershipHelper.cs:116-121`, and in
the wrapper's own summary, `OrdersController.cs:339-344`). That is the same axis, fitted to a resource
whose owning id is not its route id by a single predicate.

The query endpoints carry a third guard the mutating check does not need, and both row-scoped controllers
carry it. It matters more here, not less, because the scope provider deliberately reads a claim-less
caller as unscoped (`OrderScopeProvider.cs:31-32`): the payment webhook and a guest need that, but a
Customer-role token issued without a `customer_id` claim must not get it. Each controller declares a
private `ResolvableOwnerGate()` (`OrdersController.cs:87-89`, `ShoppingCartsController.cs:86-88`) that
calls `OwnershipHelper.RequireResolvableOwner`, and a `RequireResolvableOwner()` wrapper
(`OrdersController.cs:76-79`, `ShoppingCartsController.cs:75-78`) that maps the gate's failure through
`HandleFailure`. In `OrdersController` it runs before the query on both `GetAllAsync` overloads and
`GetByIdAsync` (call sites at `OrdersController.cs:99`, `:135`, `:174`), so a claim-less non-admin gets
the 403 before the query ever runs, mirroring the missing-claim branch of the per-record check for reads
and lists too. `ShoppingCartsController` runs the same gate on its collection reads
(`ShoppingCartsController.cs:104`, `:124`), even though its class-level filter already refuses a
claim-less caller through the missing-claim branch: a guard that holds by accident is one a later change
can remove without anyone noticing, so the collection reads state it themselves. Both controllers' CSV
exports run the same gate through the framework's export hook, below. Both controllers' class-level doc
comments explain the fail-closed rule (`OrdersController.cs:40-47`, `ShoppingCartsController.cs:35-44`).

The CSV export is where the mechanisms meet, and the hook that joins them scopes every read.
`EntityControllerBase.GetReadSpecificationAsync(CancellationToken)`
(`Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs:684-686`) is virtual, returns a
`ValueTask`, and supplies the specification for every read action: both `GetAllAsync` overloads,
`GetAllForLookupAsync`, `GetByIdAsync`, `ExportAsync`, the cursor-paged `GetCursorPageAsync`
(`[HttpGet("cursor")]`, `EntityControllerBase.cs:417`) and the change feed `GetChangesAsync`
(`[HttpGet("changes")]`, `:469`), seven in all (summary at `EntityControllerBase.cs:644-650`). By default
it returns the registered scope provider's scope, else `null`. An override replaces the provider's scope
on the reads, while the writes keep it (remarks at `:675-677`), so an entity declares its scope in one
place or the other. A controller with neither a provider nor an override serves its JSON reads
unscoped, but its export does not follow. `ExportAsync` first runs a per-request caller gate,
`AuthorizeExport()` (declared at `EntityControllerBase.cs:569`, called at `:279-281`), which defaults to
success and which a controller overrides to narrow who may download at all, typically returning
`ExportNotPermitted()`, a 403 carrying `Export.NotPermitted` (`:576-581`, the code at `:547`). Then it
resolves the read hook, and when that resolves to `null` the export refuses with a 403 carrying
`Export.RowScopeRequired` and queries nothing (`EntityControllerBase.cs:291-292`, the code at `:541`, the
error at `:693-698`), unless the controller opts in to whole-table exports through `AllowUnscopedExport`
(`EntityControllerBase.cs:602`, `false` by default). A forgotten scope therefore serves no rows rather
than every row. The export resolves the hook once per request, so the same instance filters every page
it streams (`EntityControllerBase.cs:288`, the remarks at `:680-681`), and a scoped `GetByIdAsync` that
filters a row out answers 404 rather than 403, because a "forbidden" would confirm the id exists
(`EntityControllerBase.cs:670-672`). Neither Sales controller overrides the scoping hook: both exports
read through the default hook, which returns the registered `OrderScopeProvider` or
`ShoppingCartScopeProvider` scope their list endpoints use, so it is the query and not the role that
keeps one customer out of another's rows. Because that scope is `null` for an admin, both set
`AllowUnscopedExport` to the same `OwnershipHelper.IsAdmin` test (`OrdersController.cs:220`,
`ShoppingCartsController.cs:197`), so only the bypass role exports the whole table, and both override
`AuthorizeExport() => ResolvableOwnerGate()` (`OrdersController.cs:213`, `ShoppingCartsController.cs:190`)
so the export rejects the other caller a `null` can stand for before anything is queried.
`CustomersController` deliberately does not follow. Its
collection reads are not row-scoped, they are gated by the customer-management capability, so there is
no ownership specification to reproduce, and relaxing the export would make it more permissive than the
list it mirrors (`CustomersController.cs:90-105`, the gate at `:116`). It declares
`AllowUnscopedExport => true` instead (`CustomersController.cs:48`), because every caller who passes that
gate already lists every customer unscoped. The hook exists to make an export match its list endpoints:
where the list is scoped by a query, so is the export, and where the list is gated by a capability, so is
the export.

The options are what make the filter portable, and MMCA.ADC proves it on both halves. ADC applies the same
`OwnerOrAdminFilter` to its three bookmarks GET endpoints as a `[ServiceFilter(typeof(OwnerOrAdminFilter))]`
(`MMCA.ADC/.../Engagement.API/Controllers/BookmarksController.cs:91` for the `[HttpGet]` at `:90`,
`BookmarksController.cs:121` for the `[HttpGet("changes")]` change feed at `:120`, and
`BookmarksController.cs:147` for the `[HttpGet("session-ids")]` at `:146`), and configures
`OwnerOrAdminFilterOptions` with its own vocabulary in `AddModuleEngagementAPI`
(`Engagement.API/DependencyInjection.cs:42`, the `Configure` call at `:44`): the
`ClaimTypes.NameIdentifier` claim that the JWT bearer handler maps the token's `sub` onto (`:52`, with
the reasoning at `:46-51`), an `Organizer` bypass role (`:53`), and a `userId` query argument instead of a
route `id` (`:54`). The row-level half travels too, through the controller-hook route: ADC registers no
scope provider, and a controller overrides `GetReadSpecificationAsync` itself.
The two Conference question-answer controllers share one base,
`MMCA.ADC/.../Conference.API/Controllers/Questions/QuestionAnswersControllerBase.cs`, whose override goes
through the same `OwnershipHelper.GetOwnershipSpecification`,
yielding an `OwnedByUserSpecification` for an attendee and `null` for an Organizer
(`QuestionAnswersControllerBase.cs:63-69`). That one
hook scopes the four inherited reads, each of which first runs the framework's
resolvable-owner gate through a private `RequireResolvableOwner()` wrapper (`:91-99`, called at
`:107`, `:124`, `:134` and `:147`). A separate `GetMineAsync` (`[HttpGet("mine")]` in each controller,
`EventQuestionAnswersController.cs:122`, over the base's `ReadMineAsync`, `QuestionAnswersControllerBase.cs:175`)
scopes by the caller for every role, Organizer included (`:190`), and answers a
claim-less caller with `Error.Forbidden` (`:184`), so an Organizer filling in their own feedback sees
only their own answers. The export is stricter than the reads: each controller overrides
`AuthorizeExport()` (`EventQuestionAnswersController.cs:132`) to return success for an Organizer and
`ExportNotPermitted()` for everyone else (`QuestionAnswersControllerBase.cs:165`), so a non-Organizer gets
a 403 `Export.NotPermitted` before any row is read, and
`AllowUnscopedExport` set to the Organizer check (`:76`) is what then lets the Organizer's export
run unscoped. Same filter, same helper, different words, because the words are options rather than
literals.

## Trade-offs, honestly

The §11 review is blunt about the edges of this, and they are real.

- **It is claim-trusting, not ABAC.** Both points key entirely on the configured owner claim
  (`customer_id` by default, `ClaimTypes.NameIdentifier` in ADC) being present and correct. They do not
  evaluate arbitrary resource attributes, ownership hierarchies, or delegated access. The question they
  answer is the narrow "is this row mine," with one bypass role, and nothing richer. If your rules need
  resource attributes or shared ownership, this is not that mechanism, and a parameter would not make it
  that mechanism.
- **Its correctness rests on the token.** Because the check trusts the owner claim, it is exactly as
  trustworthy as the upstream token validation that put the claim there (ADR-004). A missing claim 403s in
  the filter and yields a `null` specification in the helper and in Store's scope providers, and that
  `null` means "no scoping," so a caller must never read a missing claim as the bypass role: that is what
  `RequireResolvableOwner` exists to check, and a controller still has to call it, on its reads and in
  its `AuthorizeExport`. The validated principal is load-bearing.
- **It is opt-in, so the risk moved rather than vanished.** Neither point is automatic. A controller that
  omits the `[ServiceFilter]`, or an entity with neither a registered scope provider nor a scoping hook
  override, leaks across customers silently on its JSON reads. A registered provider narrows the gap
  without closing it: one registration covers every inherited read and every framework write load, but a
  hand-written query or handler that loads without the hook or `EntityScope.LoadAsync` is outside it, and
  the provider still answers a claim-less caller with "unscoped". The two-point split sharpens the risk:
  one route can guard its mutations and forget to scope its list, or the reverse. The CSV export is the
  one read the framework closes by default (no row scope means a 403, not the whole table), but
  `AllowUnscopedExport` is itself an opt-in nothing verifies. Inside a controller that *does* wear the
  filter, deny-by-default makes a forgotten guard fail closed and visible: an unresolvable owner parameter 403s rather than slipping
  through, so every exemption is a declared `[AllowMissingOwner]` you have to justify in review. That is a
  better failure mode, not a solved problem, because the attribute is an assertion the compiler cannot
  check. This is the same audit-the-inventory caveat the permission layer and the idempotency filter
  carry, and it is honest to name it.
- **The filter compares an owner parameter, not the resource's own key.** It checks its configured
  `OwnerParameterName` (default `id`), resolved from a route value or a model-bound query or body argument,
  against the configured owner claim. That works when the parameter *is* the owning id, as for a cart or a
  customer profile keyed by the customer. It does not hold for an order, whose own id differs from its
  foreign-key owner, which is why Store's `OrdersController` reaches for the registered row scope and an
  explicit check instead of the class filter. The comparison is still claim-trusting and not ABAC: it matches an id
  against a claim, it does not evaluate resource attributes. Pick the tool that matches how the resource is
  keyed.

None of these argue for leaving ownership implicit. They are the boundary of what a claim-trusting
ownership axis is for, and the boundary is the point.

## Apply this even without MMCA

The pattern carries to any web API, framework or not:

1. **Treat ownership as a second axis, not a corollary of the role check.** "May read orders" and "may
   read *this* order" are different questions. Answer both, explicitly, at every route that takes an id.
2. **Split reject-one from filter-many.** Single-resource routes 403 on a mismatch. Collection routes
   push an ownership predicate into the query so the list comes back already scoped. Do not try to make
   one mechanism do both: post-filtering a fetched list leaks and breaks paging counts.
3. **Express the row-scope as a composable predicate.** A specification (or any reusable, query-translatable
   predicate) lets the ownership filter ride the same query path as sorting and paging, and `And`-compose
   with whatever else the query already filters on. Register it once where both the read endpoints and
   the write paths' loads pick it up, so a write that arrives by another route is confined too.
4. **Give the two points one shared bypass, and let the host name it.** Define "may see everything" once,
   have both the filter and the query-scoper consult it, and keep the role name in configuration so the
   library never ships a role your application did not declare.
5. **Trust the claim only as far as you trust the token.** Ownership keyed on a claim is only as sound as
   the validation that issued it, and a missing claim must fail closed, never default to the bypass role.

The takeaway: **a passing role check is half an answer. RBAC tells you the caller may perform the action;
ownership tells you which rows the action may touch, and a route that handles user data needs both, kept
as separate, composable checks.**

---

**What we covered:** why a role check that passes can still leak another customer's data (the Broken
Object Level Authorization / IDOR risk RBAC structurally cannot see), the axis Article 24 explicitly
scoped out, how MMCA.Common fills it with two enforcement points (`OwnerOrAdminFilter` that 403s a
single-resource route whose `id` mismatches the caller's owner claim, and an ownership `Specification`
that row-scopes collection queries, built through `OwnershipHelper` in a controller hook or returned by
an `IEntityScopeProvider` registered once for reads and framework write loads alike) sharing one bypass
role the host names, plus the helper's two fail-closed checks (a resolvable-owner gate and a
per-record check), why the
filter denies when it cannot resolve an owner parameter and how `[AllowMissingOwner]` makes each exemption
explicit, how MMCA.Store wires all of it (Application-layer scope providers for orders and carts, why
`OrdersController` splits its denials through the helper, 403 for a missing claim and 404 for someone
else's order, instead of using the class filter, and how both Sales controllers row-scope their CSV
export through the default `GetReadSpecificationAsync` behind an `AuthorizeExport` gate rather than
gating it to a role, while the framework refuses an unscoped export by default), and the honest limits: it is
claim-trusting not ABAC, it trusts the token (ADR-004), and it is opt-in so a controller that never
applies it still leaks.

**Next in the series:** defending the API edge, rate limiting for authenticated callers and brute-force
protection for the anonymous auth surface.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the 2-minute ADR-033 behind this
pattern, or `dotnet add package MMCA.Common.API` and try it.*
- ⭐ Repo: `https://github.com/ivanball/MMCA.Common`
- 📄 ADR-033 (resource-ownership authorization): `Website/docs-src/adr/033-resource-ownership-authorization.md` in the docs site.

*Tags: .NET, C Sharp, Security, Software Architecture, Web API*

*Notes: 2026-12-11 structural refresh (run wf_8bed0277-173), re-verified against MMCA.Common v1.344.0
(`MMCA.Common/FACTS.md:14`; Store pins `MMCA.Common.*` 1.344.0 from `MMCA.Store/Directory.Packages.props:28`,
`MMCA.Common.API` at `:32`; ADC pins 1.344.0 at `MMCA.ADC/Directory.Packages.props:159`). Content change
this run: Store's Sales row scope left the controllers. The controller-private `GetOwnershipSpecification()`
methods, the `ShoppingCartsController` `GetReadSpecificationAsync` override, the `OrdersController`
`GetExportSpecification` and `ExportAsync` overrides, and the in-action export gate calls are gone; the
scope is `OrderScopeProvider` (`GetScopeAsync` `Sales.Application/Orders/Scoping/OrderScopeProvider.cs:40-44`)
and `ShoppingCartScopeProvider` (`Sales.Application/ShoppingCarts/Scoping/ShoppingCartScopeProvider.cs:26-30`),
sharing `CustomerScope.OwnCustomerId` (`CustomerScope.cs:16-23`, `IsInRole(RoleNames.Admin)` `:20`),
registered at `Sales.Application/DependencyInjection.cs:80-81` and returned by the default
`GetReadSpecificationAsync` (`EntityControllerBase.cs:683`, `EntityReadScope.ForAsync`
`MMCA.Common.API/Scoping/EntityReadScope.cs:40-48`). The framework mechanism is new to the article:
`IEntityScopeProvider<TEntity, TIdentifierType>` (`MMCA.Common.Application/UseCases/Crud/Scoping/IEntityScopeProvider.cs:29`,
`GetScopeAsync` `:36`, registration guidance `:9-10`, every-path remarks `:16-21`), applied on write loads
at `MutateEntityHandlerBase.cs:159`, `DeleteEntityHandler.cs:113`, `ChildEntityHandlerBase.cs:133`
(`EntityScope.LoadAsync`, `EntityScope.cs:73`), shipped in v1.343.0 (`MMCA.Common/CHANGELOG.md:34`). Also
new: the export caller gate `AuthorizeExport()` (`EntityControllerBase.cs:570`, called `:275-278`,
`ExportNotPermitted()` `:577-582`, `Export.NotPermitted` `:548`), recorded in ADR-033 Revision 2026-12-06
(`033-resource-ownership-authorization.md:635`). The ADC Q&A controllers override `AuthorizeExport()`
(`:293` in both) instead of `ExportAsync` with `Forbid()`, so a non-Organizer gets a 403 `Export.NotPermitted`
Problem Details. The code block's sections (2) and (3) were rebuilt from `Sales.Application/DependencyInjection.cs:80`,
`OrderScopeProvider.cs:40-44` and `OrdersController.cs:76-79`, `:87-89`, `:207`; the filter excerpt (1)
still mirrors `OwnerOrAdminFilter.cs:43-79`. Anchors this run, Common: `AddAPI` `DependencyInjection.cs:48`,
scoped filter `:91`, options validated by data annotations `:97-98`, no-`ValidateOnStart` rationale
`:93-96`; `ICurrentUserService.IsInRole` `:83-84`, `Role` `:23`; `EntityControllerBase` cursor
`[HttpGet("cursor")]` `:417`, changes `[HttpGet("changes")]` `:470`, export resolve `:285`, null-spec
refusal `:288-289`, `ExportRowScopeRequiredErrorCode` `:542`, `AllowUnscopedExport` `:603` (default false),
read-hook summary `:645-652`, 404-not-403 remarks `:672-674`, once-per-request remarks `:677-678`, hook
`:681-683`, "all seven read actions" `:695`, `GetExportSpecification` `:711`, `UnscopedExportRefused`
`:718-723`. Store: filter `BypassRole` at `Sales.API/DependencyInjection.cs:48` and
`Identity.API/DependencyInjection.cs:64`; `OrderScopeProvider` class `:36-44`, admin and claim-less callers
unscoped `:10-12`, one scope for every path `:16-20`, guest-link exceptions `:23-28`, the controller still
refuses a claim-less non-admin `:31-32`; `ShoppingCartScopeProvider` class `:22-30`. `OrdersController`:
class summary naming `OrderScopeProvider` `:30-35`, fail-closed paragraph `:40-47`, `RequireResolvableOwner()`
`:76-79` (summary `:66-75`), `ResolvableOwnerGate()` `:87-89`, gate calls `:99`, `:133`, `:170`, read hook
passed `:106`, `:144`, `:178`, `AuthorizeExport` `:207`, `AllowUnscopedExport` `:214`, owner-facing
`ValidateOwnershipAsync` calls `:235`, `:292`, `:326`, mark-paid `[HttpPut("{id}/pay")]` `:262` with
`[HasPermission(SalesPermissions.OrdersManage)]` `:264`, wrapper `:339-355` (summary `:333-338`, helper call
`:343`, claim and role `:345-346`, existence predicate `:347-349`). `ShoppingCartsController`: class doc
fail-closed paragraph `:35-44`, filter `:50`, `RequireResolvableOwner()` `:75-78`, `ResolvableOwnerGate()`
`:86-88`, gate calls `:104`, `:124`, base delegation `:106`, `:126`, `[AllowMissingOwner]` `:96`, `:111`,
`:140`, `:174`, lookup `[HasPermission]` `:142`, export doc `:152-155`, `AuthorizeExport` `:190`,
`AllowUnscopedExport` `:197`. `CustomersController` (unflagged, carried): filter `:35`;
`AllowUnscopedExport => true` `:48`; `[AllowMissingOwner]` `:53`, `:65`, `:82`, `:114`, `:135`, `:150`
(ten Store sites in all with the four cart sites); `[HasPermission(IdentityPermissions.CustomersManage)]`
`:55`, `:67`, `:84`, `:116`, `:134`, `:149`; `CreateAsync` remarks `:127-132`; `DeleteAsync` remarks
`:142-147`; export rationale `:90-105`. ADC: `Engagement.API/DependencyInjection.cs` `AddModuleEngagementAPI`
`:42`, `Configure` `:44`, reasoning `:46-51`, owner claim `:52`, `Organizer` bypass `:53`, `userId` `:54`;
Bookmarks filter `:91`, `:121`, `:147` over `[HttpGet]` `:90`, `[HttpGet("changes")]` `:120`,
`[HttpGet("session-ids")]` `:146`; both Q&A controllers, same lines (Grep of
`SessionQuestionAnswersController.cs` this run): `GetExportSpecification` override `:96-101`,
`AllowUnscopedExport` `:108`, `RequireResolvableOwner()` `:123-131`, called `:140`, `:158`, `:169`, `:183`,
`[HttpGet("mine")]` `:200`, `GetMineAsync` `:203-225`, `Error.Forbidden` `:209`,
`OwnedByUserSpecification(callerId)` `:213`, `AuthorizeExport` `:235`; ADC registers no
`IEntityScopeProvider` (Grep over `MMCA.ADC/Source`: no match), so its default read hook falls back to the
override. Notes-only: Store's Catalog `ReviewsController` calls `OwnershipHelper.IsAdmin` directly at `:212`
beside its delegating per-record check (wrapper `:274`, helper call `:278`), which the body does not cite;
ADC's Bookmarks POST `CreateAsync` keeps an inline non-Organizer check, not the filter (carried from the
2026-11-25 run, not re-opened: `BookmarksController.cs:56`, `:70`, `:72`, `:73`, `:75`). Carried on the
2026-11-25 confirmation and unflagged by this run's audit: `OwnerOrAdminFilter.cs` anchors (`:31`,
parameters `:32`-`:33`, bypass `:43`, claim `:49`, missing-claim 403 `:51`,`:53`, `TryGetOwnerParameter` call
`:57`, deny `:63`, `HasAllowMissingOwner` `:61`/`:84`, mismatch `:73`,`:75`, fall-through `:79`, resolver
`:93`, route `:95`-`:97`, bound argument `:102`-`:104`); `OwnerOrAdminFilterOptions.cs:16`, `:23`-`:24`,
`:31`; `AllowMissingOwnerAttribute.cs:20`-`:21`; `OwnershipHelper` (static class `:11`, doc `:13`-`:17`,
remarks `:18`-`:23`, `IsAdmin` `:24`, `IsInRole` call `:27`, `GetOwnershipSpecification<TSpec,TId>` `:41`,
`bypassRole` `:45`, `:52`-`:58`, `customer_id` overload `:71`-`:76`, `RequireResolvableOwner<TId>`
`:97`-`:110`, remarks `:116`-`:121`, `ValidateOwnershipAsync<TId>` `:139`-`:163`, `:152`-`:160`,
`:175`-`:177`, `AccessDenied` `:180`-`:181`); `Specification.cs:15`, `Criteria` `:23`, `AndSpecification`
`:80`; `ShoppingCartByCustomerSpecification.cs:24`; `OrdersByCustomerSpecification.cs:18`; the Article 24
quotation at `permission-based-authorization.md:184`-`:185`. Earlier refreshes (2026-10-02 through
2026-11-25) made the content corrections ADR-033 Revisions 2026-10-01 through 2026-11-23 record: the helper
owns the two fail-closed checks, the framework export fails closed without `AllowUnscopedExport`, `IsAdmin`
matches every role claim through `IsInRole` with no `Admin` default, `[AllowMissingOwner]` covers ten Store
sites, `OrdersController` runs the per-record check on its owner-facing mutations only, ADC's filter guards
three Bookmarks GET endpoints, and `GetReadSpecificationAsync` is an asynchronous hook over seven read
actions. The single code block is illustrative-of-shape, assembled from the real members. Broken Object
Level Authorization / IDOR as OWASP API1 is industry framing, not a code claim. Open follow-up outside this
article: ADR-033 does not yet describe `IEntityScopeProvider`, and its Revision 2026-12-06 Store anchors
(a `ShoppingCartsController` `GetReadSpecificationAsync` override, an `OrdersController`
`GetExportSpecification` override) no longer match source. ADR:
`Website/docs-src/adr/033-resource-ownership-authorization.md` (bypass bullet `:78`-`:86`;
deny-by-default bullet `:87`-`:98`; two failure shapes `:99`-`:105`; controller-level coverage
`:107`-`:109`; Store Adoption and the per-record split `:111`-`:152`; the "a null specification means
two different things" block `:154`-`:168`; ADC vocabulary, Bookmarks delete and the Conference row-level
half `:170`-`:203`; the deny-by-default audit `:205`-`:229`, table `:209`-`:216`; Revisions 2026-09-10
`:352`, 2026-10-01 `:388`, 2026-10-06 `:414`, 2026-10-07 `:435`, 2026-10-21 `:449`, 2026-10-26 `:475`,
2026-10-28 `:492`, 2026-11-23 `:525`, 2026-12-06 `:567`).*

- Full series index: https://ivanball.github.io/writing.html
