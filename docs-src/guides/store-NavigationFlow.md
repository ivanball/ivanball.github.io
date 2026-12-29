# Navigation Flow

_As of: 2026-12-28 (MMCA.Store on MMCA.Common v1.359.0)._

This document maps the site navigation flow for each actor in the MMCA.Store application. Each mermaid diagram shows the pages accessible to that actor and the directional navigation links between them. (Companion to MMCA.ADC's `NavigationFlow.md`; same per-actor format.)

## Actors

| Actor | Access Level | Identification |
|---|---|---|
| **Anonymous** | Public storefront: catalog and its search, browser cart, guest checkout, the guest order page and find my order, store information pages, auth pages | Not authenticated |
| **Customer** | Anonymous + profile, two-factor settings, server cart, own orders | Authenticated, default `Customer` role (`customer_id` claim) |
| **Admin** | Full access: Catalog/Sales/Identity admin CRUD | Authenticated, `Admin` role |

> **Roles and enforcement:** `Admin` is the only elevated role (registration creates a `Customer`). The 21 admin pages are gated by capability, not by role name: each carries page-level `[HasPagePermission(...)]` naming the same permission its API requires, read from the token's `permission` claims, and the Admin role holds all of them. The three per-module `*RouteAuthorizationTests` (`MMCA.Store.CI.slnf`), subclasses of `PagePermissionRouteAuthorizationTestsBase`, regression-gate all 21 in CI and pin which permission each page states; the Identity test governs `.Pages.Customers`, `.Pages.Roles` and the two user-administration namespaces `.Pages.Users.UserList` and `.Pages.Users.UserDetail` (`IdentityRouteAuthorizationTests.cs`). Customer-facing data is additionally row-scoped server-side (see **Authorization Model** at the end), so the page gate is defense-in-depth, never the boundary.

---

## 1. Anonymous User

Pages accessible without authentication: home, login, register, the two password-reset pages, the email-confirmation page, the public catalog, checkout, the payment return page, the guest order page, find my order, and the store information pages.

```mermaid
flowchart TD
    subgraph Auth["Authentication"]
        Login["/login<br/>Login"]
        Register["/register<br/>Register"]
        ForgotPassword["/forgot-password<br/>Request Reset Link"]
        ResetPassword["/reset-password<br/>Set New Password"]
        ConfirmEmail["/confirm-email<br/>Confirm Email"]
    end

    subgraph Catalog["Public Catalog"]
        Browse["/catalog<br/>Catalog Browse"]
        ProductDetail["/catalog/:Id<br/>Product Detail"]
    end

    subgraph Shop["Cart and Guest Checkout"]
        Cart["Cart Drawer<br/>(layout component, browser cart)"]
        Checkout["/checkout<br/>Checkout"]
        PaymentReturn["/checkout/return<br/>Payment Return, orders placed in the app"]
        GuestOrder["/orders/guest/:Id<br/>Guest Order"]
        FindOrder["/orders/find<br/>Find My Order"]
        OrderDetail["/orders/:Id<br/>Order Detail, after sign-up"]
    end

    subgraph Info["Store Information"]
        InfoPages["/shipping, /returns, /contact,<br/>/privacy, /terms<br/>Store Info"]
        About["/about<br/>About, URL only"]
    end

    Home["/  Store Home"]

    Home -->|hero, category tiles, banners, nav menu Shop| Browse
    Home -->|app bar search, q| Browse
    Home -->|Special Offers banner, sale=true| Browse
    Home -->|best seller card| ProductDetail
    Home -->|app bar, nav menu below 1024px| Login
    Home -->|app bar, nav menu below 1024px| Register
    Home -->|footer links| InfoPages
    Home -->|footer link Find my order| FindOrder

    Login -->|on success| Home
    Register -->|on success| Home
    Login -->|Create Account button| Register
    Register -->|Sign In link| Login
    Register -.->|confirmation link in the email| ConfirmEmail
    ConfirmEmail -->|on success| Login

    Login -->|Forgot password link| ForgotPassword
    ForgotPassword -->|back to sign in| Login
    ForgotPassword -.->|reset link in the email| ResetPassword
    ResetPassword -->|on success| Login

    Browse -->|card click| ProductDetail
    Browse -->|best seller card, empty result| ProductDetail
    ProductDetail -->|back to shop| Browse
    Browse -->|quick add| Cart
    ProductDetail -->|add to cart| Cart
    ProductDetail -->|buy now| Checkout
    Cart -->|checkout and pay| Checkout

    Checkout -->|sign in link, returnUrl| Login
    Login -->|returnUrl| Checkout
    Checkout -->|find my order link| FindOrder
    Checkout -.->|Stripe payment, website| GuestOrder
    Checkout -.->|Stripe payment, app| PaymentReturn
    PaymentReturn -->|open in the app, or continue on the website| GuestOrder
    GuestOrder -->|cancel order, unpaid only| GuestOrder
    GuestOrder -->|create account, then claim| OrderDetail
    GuestOrder -->|sign in instead, returnUrl| Login
    GuestOrder -->|link did not open| FindOrder
    FindOrder -.->|new private link by email| GuestOrder
```

> Add-to-cart works signed out. An anonymous shopper's cart lives on the device in the `GuestCartStore` (variant ids and quantities only; `GuestCartStore.cs`), and `AddItemAsync` writes there for an anonymous shopper (`CartStateService.cs`). `CartButton` is a public app bar component (`SalesUIModule.cs`), which the framework renders for every visitor, signed in or not, in the app bar and in the mobile quick-actions row (MMCA.Common v1.354.0 `MainLayout.razor`, `NavMenu.razor`), so a signed-out shopper and a customer open the same drawer from the same button. The drawer's "Checkout & Pay" and the product page's "Buy now" both open `/checkout` (`CartDrawer.razor.cs`, `CatalogProductDetail.razor.cs`).

> The shop search is a public app bar component too (`CatalogUIModule.cs`): on every page it sends the term to `/catalog?q=`, and below 1024px it is an icon button that opens the field (`StoreSearchBox.razor`). The home page's Special Offers banner opens `/catalog?sale=true` and renders only while at least one product is on sale (`StoreHome.razor`, `StoreHome.razor.cs`). A filtered browse that comes back empty offers Clear filters and up to four best sellers, whose cards open the product page (`CatalogBrowse.razor`, `CatalogBrowse.Filters.razor.cs`). Every shop page shows products that are on sale only: `/catalog/{Id}` of a draft or withdrawn product finds nothing, for an admin too, because the public reads answer 404 for it (`OnSaleProductsSpecification.cs`). A sold-out product keeps its page and its card, marked "Out of stock", with adding to the bag and "Buy now" disabled for the variants that have none left.

> The drawer and `/checkout` read the stock from the bag's quote (`POST Orders/quote`). A line that asks for more than there is says "Out of stock" or "Only N left", and a line the store no longer sells says "No longer available"; while any line is in one of those states, "Checkout & Pay" and the place-order button are disabled (`QuoteStockExtensions.cs`, `CartDrawer.razor`, `Checkout.razor`). On `/checkout` a line nobody can buy has its own Remove button, and "Change your bag" opens the drawer (`Checkout.razor`, `Checkout.Stock.cs`). A line the store no longer sells is taken out of a signed-out shopper's bag, with a message naming it; a signed-in customer's line is marked instead (`CartStateService.Quote.cs`, `CartDrawer.razor.cs`).

> `/checkout` is `[AllowAnonymous]` (`Checkout.razor`): a signed-out shopper either follows the sign-in link to `/login?returnUrl=/checkout` (`Checkout.razor.cs`) or continues as a guest with a name and an email, and no account is created (`Checkout.razor.cs`). A guest order is placed through the API, its private access token is remembered on the device, and the browser cart is kept, with the order and the lines it was placed with remembered beside it, so a shopper who abandons the Stripe page still has the bag (`Checkout.razor.cs`). The success and cancel URLs point at `/orders/guest/{Id}?payment=...` and carry no token, because Stripe stores both; the page reads the token this device remembers (`Checkout.razor.cs`, `WebCheckoutReturnLinks.cs`). If the payment session cannot be opened, the guest lands on the guest order page instead, with the token in the URL fragment, which the browser never sends to a server (`Checkout.razor.cs`). A repeated submit that the API answers from its replay cache comes back without a token, so the page tells the guest to open the order from the email (`Checkout.razor.cs`).

> An order placed in the mobile app returns from Stripe to `/checkout/return` on the public website, which is `[AllowAnonymous]` (`CheckoutReturn.razor`, `PublicSiteCheckoutReturnLinks.cs`). The app claims that address as an app link and forwards to the order page (`CheckoutReturn.razor.cs`). In a browser the page states the outcome and offers "Open in the app" and "Continue on the website" (`CheckoutReturn.razor`). An address with no valid order or outcome shows a warning and "Continue shopping", which opens `/` (`CheckoutReturn.razor`). The page serves guest and account orders alike: the `guest` query value picks `/orders/guest/{Id}` or `/orders/{Id}` (`CheckoutReturn.razor.cs`).

> `/orders/guest/{Id:int}` is `[AllowAnonymous]` (`GuestOrderDetail.razor`). It reads the token from the fragment, or from the device when there is no fragment (`GuestOrderDetail.razor.cs`, `GuestOrderDetail.Lifecycle.razor.cs`), and the API answers any other caller with NotFound (`GuestOrdersController.cs`). Once the order is paid (or the Stripe success return lands on an order that is neither Cancelled nor PaymentFailed), the page takes exactly the remembered lines back out of the bag, so items added since survive (`GuestOrderDetail.Lifecycle.razor.cs`, `GuestCartStore.cs`). An unpaid order can be cancelled from the page after a confirmation (`GuestOrderDetail.razor`, `GuestOrderDetail.Lifecycle.razor.cs`); the token-gated `POST Orders/guest/{id}/cancel` answers every refusal the action makes with NotFound, and a request with no `If-Match` header with 428 or a malformed one with 400 (`GuestOrdersController.cs`). A signed-out guest can create an account from the order's own details; the page registers, claims the order into the new account, and full-loads `/orders/{Id}` (`GuestOrderDetail.razor.cs`). The claim endpoint itself is `[Authorize]` (`GuestOrdersController.cs`) and accepts only an account whose email is the order's contact email. A guest with an existing account can sign in instead and return to the same page (`GuestOrderAccountPanel.razor`, `GuestOrderDetail.razor.cs`), which then offers add to my account (`GuestOrderAccountPanel.razor`). A link that does not open the order offers a new link through find my order, and the catalog (`GuestOrderDetail.razor`). A paid return on a device that has no token says the payment was received and offers a new link (`GuestOrderDetail.razor`), and a load that failed for another reason offers a retry.

> `/orders/find` is `[AllowAnonymous]` (`FindGuestOrder.razor`), linked from the Store footer on every page (`StoreFooterLinks.razor`), from the guest section of `/checkout` (`Checkout.razor`) and from a guest order link that did not open. The guest gives the order number and the checkout email, and the page shows the same confirmation whatever the API found (`FindGuestOrder.razor.cs`), because `POST Orders/guest/lookup` answers 202 whether or not anything matched (400 for malformed input) and is rate limited per IP (`GuestOrdersController.cs`). On a match, within the hourly mail limit of the address, an internal command mints a new token, emails the new private link to the address on the order, and only then saves the token's hash, so every earlier link stops working (`RequestGuestOrderLinkHandler.cs`, `SendGuestOrderLinkInternalCommandHandler.cs`). The dashed edge is that email.

> The store information pages are one component with five routes, `[AllowAnonymous]` (`StoreInfo.razor`), linked from the Store footer that renders inside the framework footer on every page (`StoreFooterLinks.razor`, contributed at `CatalogUIModule.cs`). `/about` is `[AllowAnonymous]` too (`About.razor`), but no Store page, menu or footer links to it, so it is reachable by URL only.

> The product detail page carries a reviews section at the anchor `#reviews`, and the browse cards show a star rating. Both are readable anonymously: the published-reviews endpoint is `AllowAnonymous` and output-cached (`ReviewsController.cs`). The review editor inside that section appears only for a signed-in viewer: the panel skips the eligibility read for an anonymous one (`ProductReviewsPanel.razor.cs`).

> `/forgot-password` and `/reset-password` are shipped by the framework UI package and carry `[AllowAnonymous]` (`ForgotPassword.razor`, `ResetPassword.razor`). The dashed edge is the reset email: the link carries the email and the token in the URL fragment, which the browser never sends to a server, and the page reads and scrubs it from JS (`ResetPassword.razor`; the query-string form still works for older links). Both fields stay editable so a recipient can paste the token by hand.

---

## 2. Customer (Authenticated User)

Inherits all anonymous pages, including the cart drawer and `/checkout`, where a signed-in customer's server cart becomes the order and the saved profile address pre-fills the form (`Checkout.razor.cs`). A browser cart from before sign-in moves into the server cart on the first cart load after sign-in, and again before a checkout (`CartStateService.cs`); a guest order the bag was placed as is settled first, so its lines are subtracted when that order is paid or was claimed (or its link replaced), the bag is kept whole when it was cancelled, and both stay while it is still unpaid (`CartStateService.cs`). Gains the profile page, the signed-in devices page, the two-factor settings page, and their own orders. Unauthenticated visitors deep-linking to `/profile` or `/orders` are redirected to login (SSR session-cookie auth keeps `[Authorize]` enforced on fresh GETs and F5, ADR-022). `/orders/{Id:int}` is the deliberate exception: the page is `[AllowAnonymous]` (`OrderDetail.razor`) because the Stripe `?payment=success` return is a full-page load that server-side rendering cannot authenticate, so a page gate would bounce a paying customer to `/login` mid-payment. The protection is API-side: an anonymous read of the order is refused and the page renders only an alert (`OrderDetail.razor`).

```mermaid
flowchart TD
    subgraph Auth["Authentication"]
        Login["/login<br/>Login"]
    end

    subgraph Catalog["Public Catalog"]
        Browse["/catalog<br/>Catalog Browse"]
        ProductDetail["/catalog/:Id<br/>Product Detail"]
        Reviews["Reviews section<br/>(anchor on the product page)"]
    end

    subgraph Sales["Cart and Orders"]
        Cart["Cart Drawer<br/>(layout component)"]
        Checkout["/checkout<br/>Checkout"]
        Orders["/orders<br/>My Orders"]
        OrderDetail["/orders/:Id<br/>Order Detail"]
        GuestOrder["/orders/guest/:Id<br/>Guest Order"]
    end

    subgraph Identity["Profile"]
        Profile["/profile<br/>My Profile"]
        Sessions["/profile/sessions<br/>Signed-in Devices, framework page"]
        TwoFactor["/profile/two-factor<br/>Two-Factor Authentication, framework page"]
    end

    Home["/  Store Home"]

    Home -->|nav menu| Browse
    Home -->|nav menu| Orders
    Home -->|nav menu| Profile
    Home -->|nav menu, below 1024px| Sessions
    Home -->|nav menu| TwoFactor

    Browse -->|card click| ProductDetail
    ProductDetail -->|add to cart| Cart
    ProductDetail -->|buy now| Checkout
    Cart -->|checkout and pay| Checkout
    Checkout -->|Stripe payment| OrderDetail
    Checkout -->|order created, id unknown| Orders

    Orders -->|order card| OrderDetail
    OrderDetail -->|back| Orders
    OrderDetail -->|continue shopping, after payment| Browse
    Profile -->|My orders link| Orders
    Profile -->|Manage devices link| Sessions
    TwoFactor -->|sign out and sign in again| Login
    GuestOrder -->|add to my account| OrderDetail

    ProductDetail -->|reviews section| Reviews
    OrderDetail -->|Rate this product, delivered orders| Reviews
```

> A signed-in checkout sends the customer to Stripe with `/orders/{Id}?payment=success` as the return (`CartStateService.cs`); from the mobile app the return goes through `/checkout/return` first. Once that return confirms the payment, the order page shows a thank-you block above the summary: the order number, the date placed, where the receipt went and what happens next (`OrderDetail.razor`, `OrderConfirmation.razor`). When the Stripe session fails after the order exists, the page lands on the order instead, which offers payment; when the order id is unknown, it lands on `/orders` (`Checkout.razor.cs`).

> A delivered order's lines carry a "Rate this product" link to that product's reviews anchor, which is the shortest path from "my parcel arrived" to writing the review the delivery entitled the customer to. The link renders on the viewer's own order only, never for an admin reading someone else's (`OrderDetail.razor.cs`, `OrderLinesPanel.razor`). The editor inside the section still checks eligibility server-side (`GET /Reviews/by-product/{productId}/mine`, `ReviewEligibilityController.cs`), so the link is a shortcut, never the authorization. A line whose product is no longer on sale keeps its name and gets no link, because the shop has no page for it (`OrderLinesPanel.razor.cs`).

> `/orders` lists only the caller's own orders (ownership `Specification` row-scoping); an admin on the same route sees all orders. A customer gets them as a list of order cards (order number, status, date placed, item count and total, each opening the order) while an admin keeps the data grid; the page picks by role (`OrderList.razor`, `OrderList.razor.cs`, `CustomerOrderList.razor`). The profile page links to the same list (`Profile.razor`). Its "Your data" card deletes the account and signs the user out, unless a paid order still has to ship or a payment is in progress: the API refuses with 409 and the page stays where it is and shows the reason (`DeleteAccountButton.razor.cs`, `DeleteUserHandler.cs`). The order detail data is ownership-checked server-side with 404-not-403 semantics so foreign order ids do not leak existence. The summary panel shows the date placed (`OrderSummaryPanel.razor`), and a cancel asks for confirmation first (`OrderSummaryPanel.razor.cs`). Abandoned Stripe payments are recovered by `OrphanOrderRecovery`, a banner above the page content (`SalesUIModule.cs`) whose "Resume" button opens the order page and whose "Cancel order" button cancels the order (`OrphanOrderRecovery.razor`).

> `/profile/two-factor` is a framework page that Store turns on in all three UI heads (`MauiProgram.cs`). It turns a second factor on or off, shows the recovery codes and generates new ones, and its nav item sits in the My Account section (`TwoFactorUIModule.cs`). An account that turned it on gets a code step on `/login` after its password (`Login.razor`). No Store role is required to hold a second factor (`Authorization:MultiFactor:RequiredForRoles` is empty, `Identity.Service/appsettings.json`); if one were, a refused call would send the session to this page (`MultiFactorRequiredListener.cs`).

---

## 3. Admin

Inherits all customer pages, plus the admin CRUD surfaces for all three modules and the user and role administration pages. Every page below except the shared `/orders` pair (see the customer section) carries `[HasPagePermission(...)]` for the permission its API states (the Route Contract lists each one); a customer deep-linking to any of them gets Forbidden on both fresh GET and F5, unless the customer's role has been granted that permission.

```mermaid
flowchart TD
    subgraph CatalogAdmin["Catalog Admin"]
        Categories["/categories<br/>Category List"]
        CategoryCreate["/categories/create<br/>Create Category"]
        CategoryDetail["/categories/:Id<br/>Category Detail"]
        Products["/products<br/>Product List"]
        ProductCreate["/products/create<br/>Create Product"]
        ProductDetailAdm["/products/:Id<br/>Product Detail"]
        ReviewsAdm["/reviews<br/>Review Moderation"]
    end

    subgraph SalesAdmin["Sales Admin"]
        Inventory["/inventory<br/>Inventory List"]
        InventoryCreate["/inventory/create<br/>Create Inventory Item"]
        InventoryDetail["/inventory/:Id<br/>Inventory Detail"]
        Carts["/shoppingcarts<br/>Shopping Cart List"]
        CartDetail["/shoppingcarts/:Id<br/>Shopping Cart Detail"]
        OrdersAll["/orders<br/>All Orders"]
        OrdersToPack["/orders/to-pack<br/>Orders to Pack"]
        OrderDetailAdm["/orders/:Id<br/>Order Detail"]
        SalesFigures["/sales-figures<br/>Sales Figures"]
    end

    subgraph IdentityAdmin["Identity Admin"]
        Customers["/customers<br/>Customer List"]
        CustomerCreate["/customers/create<br/>Create Customer"]
        CustomerDetail["/customers/:Id<br/>Customer Detail"]
        Users["/users<br/>User Management"]
        UserDetail["/users/:Id<br/>User Detail"]
        Roles["/roles<br/>Role Administration"]
        RoleEdit["/roles/:Role<br/>Role Permission Editor"]
    end

    Home["/  Store Home"]

    Home -->|nav menu| Categories
    Home -->|nav menu| Products
    Home -->|nav menu| ReviewsAdm
    Home -->|nav menu| Inventory
    Home -->|nav menu| Carts
    Home -->|nav menu| OrdersAll
    Home -->|nav menu| OrdersToPack
    Home -->|nav menu| SalesFigures
    Home -->|nav menu| Customers
    Home -->|nav menu| Users
    Home -->|nav menu| Roles

    Categories -->|row link| CategoryDetail
    Categories -->|create| CategoryCreate
    Products -->|row link| ProductDetailAdm
    Products -->|create| ProductCreate
    Inventory -->|row link| InventoryDetail
    Inventory -->|create| InventoryCreate
    Carts -->|row link| CartDetail
    InventoryDetail -->|order link in the stock history| OrderDetailAdm
    OrdersAll -->|row link| OrderDetailAdm
    OrdersToPack -->|row link| OrderDetailAdm
    Customers -->|row link| CustomerDetail
    Customers -->|create| CustomerCreate
    ReviewsAdm -->|reviewed product| ProductDetailAdm
    ProductDetailAdm -->|category link| CategoryDetail
    CategoryDetail -->|product link| ProductDetailAdm
    Users -->|email link| UserDetail
    Users -->|customer column| CustomerDetail
    UserDetail -->|view customer| CustomerDetail
    Roles -->|edit role| RoleEdit
    RoleEdit -->|back| Roles
```

> The admin order detail page opens `ShipOrderDialog` for both shipment actions: "Ship order" on a Paid order and "Edit tracking" on a Shipped one. One dialog instance serves both, and the summary panel picks the endpoint (`OrderSummaryPanel.razor`, `OrderSummaryPanel.razor.cs`). "Ship order" and "Mark as Delivered" are disabled, with the reason beside them, while the payment is disputed or fully refunded (`OrderSummaryPanel.razor`). It is a dialog rather than a route, so it does not appear as a node above. A Paid order whose payment was refunded in full also offers "Cancel refunded order", which asks for confirmation, closes the order and returns its stock (`OrderSummaryPanel.razor`, `OrderSummaryPanel.razor.cs`). The same page shows the order's shipping label to an admin only (`OrderDetail.razor`), and the order's change history to a holder of the `audit:view` permission (`OrderDetail.razor`), as the product detail page does for the product (`ProductDetail.razor`).

> `/orders/to-pack` is the packing list: the paid orders that can ship, the oldest payment first, each with what goes in the box and where it goes (`OrdersToPack.razor`). It has no action of its own: a row opens the order page, where the order is shipped. `/sales-figures` shows what sold between two days, by product and by day, opens on the last 30 days and offers the same figures as a CSV file (`SalesFigures.razor`). Its permission, `sales:reports:view`, is separate from the order permission, so a role can be given one without the other (`SalesPermissions.cs`).

> On `/orders` an admin gets four filters beside the search box: status, customer name, and the first and last day the order was placed, counted in the store's time zone. They are kept in the page address (`OrderListFilters.razor`, `OrderListFilter.cs`). A customer has no filters, and one left in the address is ignored (`OrderList.razor.cs`).

> `/products` lists drafts and withdrawn products beside the ones on sale, with a status column and a status filter (`ProductList.razor`). A created product is a draft, and its page (`/products/{Id:int}`) carries "Put on sale" and "Withdraw from sale". `/inventory/{Id:int}` shows the item's stock history, newest first, and holds its low-stock level; a line written by an order links to that order (`StockHistory.razor`), and `/inventory` can show the low-stock items only (`InventoryItemList.razor`).

> The admin shopping cart detail page carries a "Checkout" action that checks the customer's cart out on their behalf and stays on the page, reporting the created order in a toast (`ShoppingCartDetail.razor`, `ShoppingCartDetail.razor.cs`). It is an action, not a navigation, so it adds no edge above.

> `/reviews` is the moderation grid: every review whatever its status, with hide, show and delete (`ReviewList.razor`). The page carries the same `catalog:reviews:moderate` permission (`ReviewList.razor`) as the endpoints behind it (`ReviewModerationController.cs`), and by default only the Admin role holds it (`CatalogPermissionGrants.cs`).

> `/users`, `/users/{Id:int}`, `/roles` and `/roles/{Role}` are Store pages in the Identity UI module whose roster, operator actions and permission editor come from the framework's shared administration components (`UserAdminList` at `UserList.razor`, `RoleAdminList` at `RoleList.razor`, `RoleAdminEdit` at `RoleEdit.razor`; ADR-116). The role pages carry `[HasPagePermission(IdentityPermissions.RolesManage)]` and the user pages `[HasPagePermission(AdministrationPermissions.ManageUsers)]`. The Users and Roles nav items require the same permissions (`IdentityUIModule.cs`), so the menu never shows a link the page would answer with Forbidden (`IdentityUIModule.cs`). The endpoints behind the role pages are gated on the `roles:manage` capability by the framework's `RolesAdminControllerBase` (`RoleList.razor.cs`), which is the check that decides. Store types the detail route as `/users/{Id:int}`, with the `:int` constraint like its other numeric detail routes (`UserDetail.razor`).

---

## Route Contract

This table lists every routable page Store itself ships, one row per route, with the access it requires. Store's `NavigationContractTests` (architecture tests, a subclass of the shared `NavigationContractTestsBase` in `MMCA.Common.Testing.UI`) reads this table and fails the build when a routable page has no row, a row has no page, or a row's Access differs from the page's guard; CI fetches this file at a pinned Website commit (`NAVIGATION_DOC_SHA` in `.github/workflows/deploy.yml`), so a route or guard change needs its row merged here first and the pin moved in the Store pull request. `NavItemGuardContractTests` checks that every menu item is no looser than the guard of the page it opens, and the guards themselves are also regression-gated by `CatalogRouteAuthorizationTests`, `SalesRouteAuthorizationTests` and `IdentityRouteAuthorizationTests`. Every Store page lives in a module UI project (Catalog, Sales, Identity) except the MAUI head's device-settings page (`/settings/device`, `Source/Hosts/UI/MMCA.Store.UI/Pages/DeviceSettings.razor`), which only the mobile app routes; the web head declares no `@page` of its own. Framework-owned routes are listed under **Framework-owned routes** in the Authorization Model section instead. The Access column uses three forms, each mapped from the page's `@attribute` line: **Anonymous** is `[AllowAnonymous]` (short or fully qualified), **Authenticated** is a bare `[Microsoft.AspNetCore.Authorization.Authorize]`, and **Permission: value** is `[HasPagePermission(XPermissions.Y)]`, where the value is the constant's string and the constant comes from `CatalogPermissions`, `IdentityPermissions`, `SalesPermissions` or the framework's `AdministrationPermissions` (the four classes `NavigationContractTests` lists). No Store page uses a role gate or another policy-based guard or places its guard on the partial class in the `.razor.cs`. `StoreInfo` declares five `@page` routes under one attribute, so it has five rows. Route parameters are written exactly as the `@page` directive declares them; Store's nine numeric detail routes are typed `{Id:int}` and `{Role}` stays an untyped role name, so the table carries the `:int` constraint wherever the directive does.

| Route | Page | Access |
|---|---|---|
| `/about` | About | Anonymous |
| `/catalog` | CatalogBrowse | Anonymous |
| `/catalog/{Id:int}` | CatalogProductDetail | Anonymous |
| `/categories` | CategoryList | Permission: catalog:categories:manage |
| `/categories/create` | CategoryCreate | Permission: catalog:categories:manage |
| `/categories/{Id:int}` | CategoryDetail | Permission: catalog:categories:manage |
| `/checkout` | Checkout | Anonymous |
| `/checkout/return` | CheckoutReturn | Anonymous |
| `/contact` | StoreInfo | Anonymous |
| `/customers` | CustomerList | Permission: identity:customers:manage |
| `/customers/create` | CustomerCreate | Permission: identity:customers:manage |
| `/customers/{Id:int}` | CustomerDetail | Permission: identity:customers:manage |
| `/inventory` | InventoryItemList | Permission: sales:inventory:manage |
| `/inventory/create` | InventoryItemCreate | Permission: sales:inventory:manage |
| `/inventory/{Id:int}` | InventoryItemDetail | Permission: sales:inventory:manage |
| `/orders` | OrderList | Authenticated |
| `/orders/find` | FindGuestOrder | Anonymous |
| `/orders/guest/{Id:int}` | GuestOrderDetail | Anonymous |
| `/orders/to-pack` | OrdersToPack | Permission: sales:orders:manage |
| `/orders/{Id:int}` | OrderDetail | Anonymous |
| `/privacy` | StoreInfo | Anonymous |
| `/products` | ProductList | Permission: catalog:products:manage |
| `/products/create` | ProductCreate | Permission: catalog:products:manage |
| `/products/{Id:int}` | ProductDetail | Permission: catalog:products:manage |
| `/profile` | Profile | Authenticated |
| `/returns` | StoreInfo | Anonymous |
| `/reviews` | ReviewList | Permission: catalog:reviews:moderate |
| `/roles` | RoleList | Permission: roles:manage |
| `/roles/{Role}` | RoleEdit | Permission: roles:manage |
| `/sales-figures` | SalesFigures | Permission: sales:reports:view |
| `/settings/device` | DeviceSettings | Anonymous |
| `/shipping` | StoreInfo | Anonymous |
| `/shoppingcarts` | ShoppingCartList | Permission: sales:shopping-carts:manage |
| `/shoppingcarts/{Id:int}` | ShoppingCartDetail | Permission: sales:shopping-carts:manage |
| `/terms` | StoreInfo | Anonymous |
| `/users` | UserList | Permission: users:manage |
| `/users/{Id:int}` | UserDetail | Permission: users:manage |

---

## Authorization Model

Three cooperating layers; the API is always the boundary:

1. **Page-level route guards.** The 21 admin pages carry `[HasPagePermission(...)]` for the permission their API states, `/profile` and `/orders` carry `[Authorize]`, and the thirteen storefront routes (`/catalog` and its detail page, `/checkout`, `/checkout/return`, `/orders/guest/{Id:int}`, `/orders/find`, `/about`, the five store information routes, and `/orders/{Id:int}`) are `[AllowAnonymous]`, as is the MAUI head's `/settings/device`. `/orders/{Id:int}` is anonymous deliberately (see the customer section; the order API is its gate), and the guest order page likewise defers to the API, where the order's access token is the credential. SSR session-cookie auth (ADR-022, `mmca_auth_access` HttpOnly cookie) lets these attributes pass on fresh GETs, F5, and new tabs, so deep links never render a protected shell to the wrong actor. Regression-gated by `Catalog/Sales/IdentityRouteAuthorizationTests` in CI for all 21 admin pages, the `/users` pair included (`IdentityRouteAuthorizationTests.cs`); `SharedOrderPages_AreNotAdminGated` keeps the shared order pages off any role gate and any page permission (`SalesRouteAuthorizationTests.cs`). The full route-by-route list is the **Route Contract** section above.
2. **API resource ownership (ADR-033).** `OwnerOrAdminFilter` 403s requests whose `customer_id` claim mismatches the owner parameter, and `OwnershipHelper.GetOwnershipSpecification()` row-scopes collection queries so customers only ever receive their own carts/orders. Per-mutation checks on orders return 404-not-403 to avoid leaking existence. Guest orders have no customer: the anonymous guest-order actions (read, pay, cancel) take the order's access token in a request header and answer any refusal with NotFound, so they cannot be used to learn which order numbers exist (`GuestOrdersController.cs`); the anonymous link request answers 202 whatever it matched and sends the new link only to the address already on the order; only the claim into an account requires a signed-in caller.
3. **In-page conditionals.** `AuthorizeView` and role checks shape the page per actor: the framework app bar renders a module's `AppBarComponentTypes` for a signed-in principal only and its `PublicAppBarComponentTypes` for every visitor (MMCA.Common v1.354.0 `MainLayout.razor`), and Store puts both of its app bar components, `CartButton` and `StoreSearchBox`, in the public slot (`SalesUIModule.cs`, `CatalogUIModule.cs`); `/orders` renders the order cards for a customer and the grid for an admin (`OrderList.razor`); the guest order page offers "add to my account" or "create an account" by sign-in state (`GuestOrderAccountPanel.razor`); and admin-only affordances (shipment actions, the shipping label, review moderation inside the product page) render only for the Admin role (`OrderDetail.razor.cs`, `ProductReviewsPanel.razor.cs`), while the change-history panels follow the `audit:view` permission (`OrderDetail.razor.cs`). These are UX sugar on top of layers 1-2, never the enforcement.

Menu items are filtered per caller, so each actor's nav menu contains only the routes shown in their diagram above, plus the framework-owned routes below, which the shared `MMCA.Common.UI` shell contributes to every host. The framework `NavMenu` always renders Home, and filters every module item by its required role, claim or permission (`NavMenu.razor`, `NavMenu.razor.cs`). The two `/orders` items ("My Orders" and "Orders") require a role and every other admin item requires its page's permission. The "Shop" item requires nothing, so anonymous visitors see it (`CatalogUIModule.cs`), while the "My Account" and "Administration" sections render only for a signed-in user (`NavMenu.razor`). Login, Register, Logout and the "Signed-in devices" link are in the menu below 1024px only (`NavMenu.razor`, `NavMenu.razor.css`); at wider sizes Login and Register are app bar buttons (`MainLayout.razor`). The mobile app adds a "Device Settings" item for every visitor (`MauiUIModule.cs`). The Store footer links (shop, find my order and the five store information pages) render on every page for every actor (`StoreFooterLinks.razor`).

**Framework-owned routes.** These routes come from the `MMCA.Common.UI` and `MMCA.Common.UI.Web` packages rather than from a Store module; the UI host routes those assemblies alongside its own (`UI.Web/Program.cs`). None of them has a row in the Route Contract table:

- `/` (home) is the framework page (`MMCA.Common.UI/Pages/Home.razor`, `[AllowAnonymous]`), filled with Store's own content through `IHomePageContent`; no Store page declares `@page "/"`. `/login`, `/register`, `/forgot-password` and `/reset-password` are framework pages too, each `[AllowAnonymous]` (`Pages/Auth/Login.razor`, `Register.razor`, `ForgotPassword.razor`, `ResetPassword.razor`), as are the shell's `/not-found` and `/forbidden` pages (`NotFound.razor`, `Forbidden.razor`), `/auth/oauth-complete` (`OAuthComplete.razor`), which Store never links to because it configures no external sign-in provider, and `/auth/sign-in-link` (`SignInLink.razor`), which Store never links to because it leaves `SignIn:OfferSignInLink` off (`SignInSettings.cs`). The not-found page shows Store's own content through `IUIModule.NotFoundContentType` (`CatalogUIModule.cs`). `/Error` is the shared server-rendered error page from `MMCA.Common.UI.Web` (`Components/Pages/Error.razor`, `[AllowAnonymous]`).
- `/profile/sessions` (signed-in devices, `[Authorize]` at `Sessions.razor`) is rendered in the below-1024px nav for every signed-in user, Customer and Admin alike, by the framework `NavMenu` (`MMCA.Common.UI/Layout/NavMenu.razor`), and the profile page links to it at every width (`Profile.razor`); a host can restrict the menu link to one role with `Layout:SessionsNavRequiredRole` (read at `NavMenu.razor.cs`), which Store leaves unset so customers can review and revoke their own sessions.
- `/profile/two-factor` (`MMCA.Common.UI/Pages/Auth/TwoFactor/TwoFactorAccount.razor`) carries an `[Authorize]` policy that admits any signed-in user while the host registers the two-factor UI, as every Store head does (`UI.Web/Program.cs`). Its nav item, "Two-factor authentication", is in the My Account section for Customer and Admin alike (`TwoFactorUIModule.cs`).
- `/confirm-email` is the anonymous email-confirmation landing page (`MMCA.Common.UI/Pages/Auth/ConfirmEmail.razor`, `[AllowAnonymous]`). Store serves the framework page rather than a copy of its own, and the Identity service points the confirmation link at it (`ConfirmationUrl`, `Identity.Service/appsettings.json`). It has no nav item: a visitor reaches it only from the link in the confirmation email.
- `/notifications`, `/notifications/inbox` (with `/notifications/inbox/{Id:int}`) and `/notifications/send` ship in the same package behind the framework's notification-page policies (`NotificationList.razor`, `NotificationInbox.razor`, `NotificationSend.razor`). Store registers no notification services (no `NotificationUIModule`) and sets no `Layout` flag for them: the framework router answers all four routes with the not-found page on every head that registers no `NotificationUIModule`, the MAUI head included (`MMCA.Common.UI/Routes.razor`, `Notifications/NotificationPageGate.cs`), with a 404 status on a server render (`Routes.razor`). They have no nav item and are not a Store surface.
- The installable web app adds no page: `/service-worker.js` is an endpoint the shared web pipeline maps with `MapCommonServiceWorker()` (`BlazorWebHostExtensions.cs`, called from `UI.Web/Program.cs`, ADR-136), its offline fallback is the static `_content/MMCA.Common.UI.Web/offline.html` (`service-worker.js`), and the web head's `manifest.webmanifest` starts the installed app at `/`.
