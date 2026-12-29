# MMCA Business Specification Document

_As of: 2026-12-28 (MMCA.Common v1.359.0)._

## 1. System Overview

MMCA is an **e-commerce platform** built with .NET 10.0 using DDD and Clean Architecture. The business logic is organized as modules (Catalog, Sales, Identity), each running as its own service host behind a YARP Gateway. The storefront is branded **C.A.S.A Boutique**. It enables shoppers to browse a product catalog, fill a bag, check out with or without an account, and pay; customers additionally keep a server-side cart, an order history and a profile. Administrators manage the product catalog, inventory, order fulfillment, user accounts and role permissions.

The system operates in the **online retail / e-commerce** domain, supporting the full purchase lifecycle from product browsing through payment and delivery.

**Major Business Areas:**
- **Product Catalog Management**: categories, products (draft, on sale, withdrawn), and product variants with pricing and promotions
- **Shopping & Ordering**: cart management, customer checkout, guest checkout (no account), order placement
- **Shipping & Tax**: a flat shipping rate with a free-shipping threshold, optional Stripe Tax sales tax, a shipping label per order
- **Payment Processing**: Stripe-integrated checkout with webhook confirmation, a per-order payment deadline, a reconciliation sweep, and the recording of refunds and disputes made at Stripe
- **Order Fulfilment**: a list of the orders to pack, and carrier shipment tracking from payment through delivery
- **Inventory Management**: stock tracking per product variant, with a permanent history, a low-stock level and an in-stock answer for the shop
- **Staff Alerts and Reports**: hourly emails about orders waiting to ship and low stock, an alert for payments that need a person, and sales figures with a CSV export
- **Product Reviews**: verified-purchase star ratings and reviews, with moderation
- **Customer Identity & Authentication**: registration, login, multi-device refresh sessions, password reset, email confirmation, optional two-factor authentication
- **Administration**: user accounts (lock, unlock, change role) and role-to-permission grants

**Technical Stack:**
- .NET 10.0 (LangVersion: 15.0), Blazor Server + WebAssembly hybrid (InteractiveAuto), MudBlazor UI, installable web app (manifest plus service worker)
- SQL Server, one database per service (`Store_Catalog`, `Store_Identity`, `Store_Sales`)
- Stripe payment gateway and Stripe Tax, PBKDF2-HMAC-SHA512 password hashing, JWT authentication
- .NET Aspire orchestration (SQL Server container, Redis, a message broker, MailDev, the Stripe CLI, Gateway :6001, 3 service hosts, UI :6002)

---

## 2. Core Business Entities

### 2.1 Category
**Description:** A classification grouping for products. Supports hierarchical (parent-child) structures for nested categorization (e.g., "Jewelry" > "Rings").

**Key Properties:**
| Property | Description |
|----------|-------------|
| Name | Display name (max 255 chars, required, unique among non-deleted categories) |
| ParentCategoryId | Optional reference to a parent category |

**Relationships:**
- A Category may have one parent Category (self-referencing hierarchy)
- A Category contains zero or more Products

**Source:** `Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Categories/Category.cs`

---

### 2.2 Product
**Description:** A saleable item in the catalog. Products have descriptive attributes and belong to a category. A product is sold through its purchasable variants; creating a product does not require one.

**Key Properties:**
| Property | Description |
|----------|-------------|
| Name | Product name (max 100 chars, required) |
| Description | Detailed description (max 4,000 chars, optional) |
| Brand | Manufacturer or brand name (max 100 chars, optional, no whitespace-only) |
| CategoryId | Category this product belongs to (optional) |
| RatingSummary | Derived average star rating and review count over the product's published reviews (Section 2.11); zero until the first review |
| Status | `Draft` (how every product starts), `OnSale` or `Withdrawn`. Shoppers see and buy only what is on sale (Section 3.22) |

**Relationships:**
- A Product belongs to zero or one Category
- A Product contains zero or more Product Variants
- A Product has zero or more Product Images (at most 10, Section 3.10)

**Source:** `Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/Product.cs` and `Product.Lifecycle.cs`

---

### 2.3 Product Variant
**Description:** A specific purchasable configuration of a product (e.g., "Gold Ring - Size 7"). Variants carry the actual price and SKU used for inventory and order processing.

**Key Properties:**
| Property | Description |
|----------|-------------|
| SKU | Stock-keeping unit identifier (max 50 chars, unique among non-deleted variants, optional; a blank SKU is stored as null) |
| Price | LIST unit price as Money (amount + currency, must be non-negative and fit the currency's decimal places, `Product.Price.ExcessScale`). A discount never rewrites it, so clearing the discount restores the original price with no bookkeeping |
| Discount | Optional promotional pricing as an owned `VariantDiscount` value object: either a percentage off (above 0 and below 100) or a fixed special price (above zero, in the list price's currency and below it), with an optional activation window (inclusive start, exclusive end, either bound open) and an optional storefront label (max 50 chars) |
| Effective price | Derived, never stored: `GetEffectivePrice(now)` returns the list price with the discount applied when the window covers that instant, and the list price otherwise |
| IsInStock | Whether the variant can be bought, as Sales last reported it; null until Sales reports, which the shop shows as available. Never a quantity (Section 3.23) |
| StockVersion | The version of that report. An older or repeated report is ignored |

**Relationships:**
- A Product Variant belongs to exactly one Product
- A Product Variant has zero or one Inventory Item
- A Product Variant can appear in Shopping Cart Items and Order Lines

**Source:** `Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/ProductVariant.cs`,
`Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/VariantDiscount.cs`

---

### 2.4 Shopping Cart
**Description:** A temporary collection of items a customer intends to purchase. Each customer has exactly one shopping cart (the cart ID equals the customer ID).

**Key Properties:**
| Property | Description |
|----------|-------------|
| Status | Active or CheckedOut |
| ShoppingCartItems | Collection of items in the cart |

**Relationships:**
- A Shopping Cart belongs to exactly one Customer (1:1 relationship, ID = CustomerId)
- A Shopping Cart contains zero or more Shopping Cart Items

A shopper who has not signed in has no Shopping Cart aggregate: their bag lives on the device (variant ids and quantities only) and is merged into the server cart when they sign in (Section 11.2).

**Source:** `Source/Modules/Sales/MMCA.Store.Sales.Domain/ShoppingCarts/ShoppingCart.cs`

---

### 2.5 Shopping Cart Item
**Description:** A line item in a shopping cart, representing a desired quantity of a specific product variant.

**Key Properties:**
| Property | Description |
|----------|-------------|
| ProductVariantId | The product variant being added |
| Quantity | Number of units desired (must be positive, and at most `Sales:MaxQuantityPerLine`, 10 by default, `CustomerOrderLimitsSettings.cs`) |

**Relationships:**
- Belongs to exactly one Shopping Cart
- References one Product Variant (cross-module)

**Source:** `Source/Modules/Sales/MMCA.Store.Sales.Domain/ShoppingCarts/ShoppingCartItem.cs`

---

### 2.6 Order
**Description:** A confirmed purchase transaction created when a customer checks out their shopping cart, or when a shopper with no account places a guest order. Orders track payment status and progress through a defined lifecycle.

**Key Properties:**
| Property | Description |
|----------|-------------|
| CustomerId | The customer who placed the order, or null for a guest order (`Order.cs`) |
| IsGuest | Computed: true when CustomerId is null (`Order.cs`) |
| CustomerName | The customer's full name frozen at checkout (the guest's name on a guest order), max 201 characters. Marked `[Pii]` |
| ContactEmail | The guest's email, where a guest order's mail goes; null on a customer's order, whose address Identity owns. Max 100 characters. Marked `[Pii]` (`Order.cs`) |
| ContactPhone | Optional contact phone given at checkout for the carrier, max 30 characters. Marked `[Pii]` |
| ShippingAddress / BillingAddress | Frozen at checkout exactly as entered (Address value objects); billing equals shipping when the shopper says so. Marked `[Pii]` |
| ShippingLabel | The label generated when the order was placed, attached only when the order has a shipping address (value object) |
| GuestAccessTokenHash | Hex SHA-256 of a guest order's private access token; null on a customer's order and once a guest order is claimed into an account (`Order.cs`) |
| Subtotal | The sum of all line totals: what the merchandise costs before shipping and tax |
| ShippingCost / TaxAmount | The shipping and sales tax charged, zero when free or when none applies |
| TaxCalculationId | The tax provider's id for the calculation behind TaxAmount (max 255 characters), or null when none was made |
| Total | What the order charges: Subtotal + ShippingCost + TaxAmount. The amount the payment session asks for and a payment has to match (`Order.cs`) |
| TotalSavings | Computed: the sum of every line's Savings, in the order's currency. Zero when nothing on the order was discounted. Derived on read, never persisted |
| Status | Current lifecycle stage (see state machine below) |
| LineCount / UnitCount | The number of lines and the number of units the order was created with, denormalized for list views (`Order.cs`) |
| PaymentWindowStartedOn | When the current unpaid window opened: at checkout, and again at each failed payment. The payment deadline is measured from it (`Order.cs`, Section 3.17) |
| StripeSessionId | Payment gateway session reference |
| StripePaymentIntentId | Payment confirmation reference (`"manual-admin-override"` for a manual payment) |
| PaidOn | When the order was paid (UTC), by Stripe or by hand; null before that, and kept afterwards. The sales figures and the shipping alert count from it (Sections 3.24, 3.25) |
| OverdueAlertSentOn | When staff were told that the paid order waits too long to ship; null while they were not. One alert per order |
| InventoryRestored | The idempotency marker for the compensation that returns stock after a cancellation |
| Shipment | The parcel the order left with (carrier, tracking number, dates), or null before it ships (value object) |
| FulfilledPublishedOn | When the order was delivered (UTC), stamped on every delivered order, guest orders included. Claiming a delivered guest order raises `OrderFulfilled` with this date (`Order.cs`, `Order.GuestAccess.cs`) |
| RefundedAmount / IsFullyRefunded | The total Stripe reports refunded in the order's currency (null when nothing was), and whether the payment was refunded in full (`Order.cs`, Section 3.19) |
| DisputeStatus | The card dispute on the payment: `None`, `Open`, `Won` or `Lost` (`Order.cs`) |

**Relationships:**
- An Order belongs to one Customer, or to no account (a guest order) until it is claimed
- An Order contains one or more Order Lines

**Erasure:** the aggregate is `IAnonymizable`: anonymizing clears CustomerName, ContactEmail, ContactPhone and both addresses (`Order.Lifecycle.cs`).

**Source:** `Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs` and its partial files
(`Order.Lifecycle.cs`, `Order.Checkout.cs`, `Order.Payment.cs`, `Order.Cancellation.cs`,
`Order.Fulfilment.cs`, `Order.GuestAccess.cs`),
`Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/OrderCharges.cs`,
`Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/OrderDelivery.cs`

---

### 2.7 Order Line
**Description:** A single item within an order, capturing the product variant, quantity, and price at time of purchase.

**Key Properties:**
| Property | Description |
|----------|-------------|
| ProductVariantId | The product variant ordered |
| Quantity | Units ordered (must be positive) |
| UnitPrice | Price per unit actually charged at time of order (Money) |
| ListPrice | The undiscounted price the charge was struck from (Money), frozen alongside UnitPrice and never below it. Equal to UnitPrice when no promotion was in force |
| PromotionLabel | The storefront name of the promotion that moved the price (max 50 characters), or null when none was in force or the one in force carried no label |
| LineTotal | Computed: UnitPrice x Quantity |
| Savings | Computed: (ListPrice - UnitPrice) x Quantity, in the line's currency. Zero when the line was not discounted. Derived on read, never persisted |

**Relationships:**
- Belongs to exactly one Order

**Source:** `Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/OrderLine.cs`,
`Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/OrderLinePricing.cs`

---

### 2.8 Inventory Item
**Description:** Tracks available stock for a specific product variant. One inventory record per product variant (the inventory item ID equals the product variant ID).

**Key Properties:**
| Property | Description |
|----------|-------------|
| AvailableQuantity | Units currently in stock (must be >= 0) |
| IsOutOfStock | Computed: true when AvailableQuantity equals 0 |
| LowStockLevel | The quantity at which staff are alerted (zero or more), or null for no alert |
| IsLowStock | Computed: true when AvailableQuantity is at or below LowStockLevel |
| LowStockAlertSentOn | When staff were told about the current shortage; cleared when the quantity goes above the level or the level changes, so the next shortage is reported again |
| Sku / ProductId / ProductName | Catalog labels copied across the database boundary (SKU max 50, product name max 100), so the inventory grid can sort and filter on them. Written from the `ProductVariantChanged` and `ProductInfoChanged` integration events and the create, set and bulk-set paths (`InventoryItem.cs`) |

**Relationships:**
- One Inventory Item per Product Variant (1:1 relationship, ID = ProductVariantId)
- An Inventory Item has one or more Stock Movements (Section 2.14)

**Source:** `Source/Modules/Sales/MMCA.Store.Sales.Domain/Inventory/InventoryItem.cs`

---

### 2.9 Customer
**Description:** A registered buyer with personal information and optional mailing address.

**Key Properties:**
| Property | Description |
|----------|-------------|
| FirstName | First name (max 100 chars, required) |
| LastName | Last name (max 100 chars, required) |
| Email | Email address (Email value object, max 100 chars, unique, required) |
| Address | Optional mailing address (value object) |

Every field is marked `[Pii]`.

**Relationships:**
- A Customer is linked 1:1 with a User account
- A Customer has one Shopping Cart
- A Customer has zero or more Orders

**Erasure:** the aggregate is `IAnonymizable`: `Anonymize()` sets the name to "Deleted Account", replaces the email with a `deleted-{id}@anonymized.invalid` placeholder, clears the address and raises `CustomerErased`, which carries the erasure into Sales and Catalog.

**Source:** `Source/Modules/Identity/MMCA.Store.Identity.Domain/Customers/Customer.cs`

---

### 2.10 User
**Description:** An authentication account with credentials and role-based access. Users are either administrators or customers, and each account holds exactly one role.

**Key Properties:**
| Property | Description |
|----------|-------------|
| Email | Login email (Email value object, unique, required). Marked `[Pii]` |
| PasswordHash / PasswordSalt | Securely stored credentials: PBKDF2-HMAC-SHA512 at 210,000 iterations for new hashes, with the work factor stored in each hash; the earlier 600,000-iteration format still verifies and is upgraded at the next sign-in (`PasswordHasher.cs`) |
| Role | "Admin" or "Customer" |
| IsActive | Account active status; "locked" in the administration surface maps onto this flag |
| IsEmailConfirmed | Whether the account redeemed an email-confirmation token (`User.cs`). Recorded, not enforced: sign-in does not require it |
| IsTwoFactorEnabled / TwoFactorSecret / TwoFactorRecoveryCodeHashes | The optional second factor: whether it is on, the protected authenticator secret, and the hashes of the unused recovery codes (`User.cs`, Section 3.20) |
| CustomerId | Link to Customer profile (for Customer role) |
| PreferredCulture / PreferredTheme | UI preferences that follow the account across devices |

Refresh tokens are not part of this aggregate: each signed-in device holds its own row in the framework's `RefreshSessions` table, hashed at rest, with at most 10 active sessions per account (`RefreshSessions:MaxActiveSessionsPerUser`) ([ADR-097](../adr/097-multi-device-refresh-sessions.md)).

**Relationships:**
- A User with "Customer" role is linked 1:1 to a Customer entity
- Admin users have no Customer record

**Erasure:** `Anonymize()` replaces the email with a `deleted-{id}@anonymized.invalid` placeholder, clears the credentials and the second factor, and deactivates the account.

**Source:** `Source/Modules/Identity/MMCA.Store.Identity.Domain/Users/User.cs`

---

### 2.11 Value Objects

| Value Object | Properties | Validation | Source |
|-------------|-----------|-----------|--------|
| **Money** | Amount (decimal), Currency (Currency) | A currency is required (`Money.NoCurrency`); adding two amounts in different currencies fails (`Money.CurrencyMismatch`); an amount with more decimal places than its currency carries is refused (`Money.ExcessScale`). Non-negativity is enforced by the owning entity's invariants (prices and charges), not by Money itself | `MMCA.Common.Shared/ValueObjects/Financial/Money.cs` |
| **Currency** | Code (string) | Must be "USD" or "EUR" | `MMCA.Common.Shared/ValueObjects/Financial/Currency.cs` |
| **Address** | AddressLine1 (required, max 200), AddressLine2 (max 200), City (max 100), State (max 100), ZipCode (max 20), Country (max 100) | The value object requires AddressLine1 only. The lengths are enforced by the request validators and the database columns, and checkout also requires the city, state, ZIP code and country (Section 3.4) | `MMCA.Common.Shared/ValueObjects/Contact/Address.cs`, `AddressInvariants.cs` |
| **Email** | Value (string) | Trimmed, lower-cased and validated as an email address at creation, max 256 characters | `MMCA.Common.Shared/ValueObjects/Contact/Email.cs` |
| **VariantDiscount** | Kind of discount (percentage or special price) with its value, an optional start, an optional end and an optional Label | Percentage above 0 and below 100; a special price above zero, in the list price's currency and below it; the label at most 50 characters | `Catalog.Shared/Products/VariantDiscount.cs` |
| **ShippingLabel** | LabelNumber, TrackingNumber, CarrierName, ServiceLevel, CreatedOn | Every field present and at most 100 characters; the ship-to is the order's own frozen ShippingAddress | `Sales.Shared/Orders/ShippingLabel.cs` |
| **Shipment** | Carrier, TrackingNumber, ShippedOn, EstimatedDeliveryOn, TrackingUrl, plus the computed TrackingLink | Tracking number required, max 100; estimated delivery cannot precede the ship date; a caller-supplied tracking URL is accepted only for carrier `Other` and must be absolute https, max 500 | `Sales.Shared/Orders/Shipment.cs` |
| **RatingSummary** | AverageRating (decimal, 0 to 5), ReviewCount | Derived, never edited by hand: recomputed as AVG/COUNT over the product's published, non-deleted reviews. Stored as `decimal(3,2)` | `Catalog.Shared/Products/RatingSummary.cs` |

---

### 2.12 Product Review

**Description:** A shopper's review of a product: a star rating plus optional headline and text, written by a customer who received the product. Every review is a verified purchase by construction, so the aggregate carries no "verified" flag of its own.

**Key Properties:**
| Property | Description |
|----------|-------------|
| ProductId | The reviewed product |
| CustomerId | The customer who wrote it |
| OrderId | The delivered order that entitled them to write it |
| Rating | Star rating, 1 through 5 |
| Title / Body | Optional headline and text. Marked `[Pii]` |
| ReviewerName | Display name frozen at submission from the caller's token, so a later profile rename does not rewrite published content. Marked `[Pii]` |
| Status | `Published` (the state every review is created in) or `Hidden` (moderator action) |

**Relationships:**
- One non-deleted review per (customer, product); the entitling order is recorded on the row
- Counted into the product's `RatingSummary` while published and not deleted

**Erasure:** the aggregate is `IAnonymizable` ([ADR-005](../adr/005-soft-delete-vs-erasure.md)). Anonymizing clears the reviewer name, title and body and **keeps the rating**, because a bare star with no name and no words identifies nobody while removing it would silently rewrite every product average an erasure touched.

**Source:** `Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Reviews/ProductReview.cs`

---

### 2.13 Verified Purchase

**Description:** Catalog's own record that a customer received a product: one row per (order, product). It is the entitlement behind a review, so "verified purchase" is answerable without a query into Sales.

**Key Properties:**
| Property | Description |
|----------|-------------|
| ProductId | The product the customer received |
| CustomerId | The customer who received it |
| OrderId | The delivered order the entitlement came from |
| DeliveredOn | When the order was marked delivered (UTC) |

**Relationships:**
- Written only by the consumer of Sales' `OrderFulfilled` integration event (raised when a customer's order is delivered, or when a delivered guest order is claimed into an account); nothing else creates one and nothing revokes one (delivery is terminal, so an entitlement earned stays earned)
- Unique on (OrderId, ProductId), which is the database-level backstop for an at-least-once redelivery

Carries no personal data (three identifiers and a date), so it is deliberately neither audited nor anonymizable, and it is deliberately not repeated in the data-subject export: it is a derived copy of order facts Sales already owns and already exports.

**Source:** `Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Reviews/VerifiedPurchase.cs`

---

### 2.14 Stock Movement

**Description:** One change of an inventory item's quantity. The movements of an item are its stock history, and they are permanent: one is never edited, and deleting one is always refused (`StockMovement.Permanent`).

**Key Properties:**
| Property | Description |
|----------|-------------|
| ProductVariantId | The inventory item it belongs to |
| Kind | `Opening`, `GoodsReceived`, `Correction`, `Sale` or `OrderCancelled` |
| QuantityChange / QuantityAfter | The change, signed, and the quantity it left |
| Reason | Why, in the words of the person who made the change (max 200 characters): required on a correction, optional on goods received |
| OrderId | The order behind a `Sale` or an `OrderCancelled` movement, as a plain number |

Who made the change and when are the row's own audit fields.

**Source:** `Source/Modules/Sales/MMCA.Store.Sales.Domain/Inventory/StockMovement.cs`, `StockMovementInvariants.cs`

---

## 3. Business Workflows

### 3.1 Customer Registration

**Trigger:** A new user submits registration with first name, last name, email, and password.

**Steps:**
1. Validate registration request (email format, password requirements) and apply the registration rate limit (10 per IP address per hour)
2. Verify email is not already registered (uniqueness check)
3. Hash the password using PBKDF2-HMAC-SHA512 (210,000 iterations) with a per-user salt
4. Create a User entity with "Customer" role
5. **Domain event `UserRegistered` is published**, which drives two independent handlers:
   - `UserRegisteredHandler` (skipped for an Admin account) creates a Customer with the same name, email, and address and links the User to it via `CustomerId`, both in one transaction. When a Customer with that email already exists (typically created by an administrator) the account is deliberately left unlinked, because registration does not prove ownership of the address; an administrator links it by hand (Section 3.15)
   - `UserRegisteredEmailConfirmationHandler` schedules the confirmation email as the `Identity.SendEmailConfirmation` internal command (Section 3.14)
6. Re-read the user untracked so the first token already carries the `customer_id` claim
7. Issue a JWT access token (15 min; claims `sub`, `jti`, `iat`, name, email, role, `customer_id` when linked, `sid`, `auth_time`, and one `permission` claim per capability the role holds) and a refresh token (7 days) stored as its own refresh-session row
8. Return authentication tokens to the caller (HTTP 201)

**Implemented in:**
- `Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs` (over the framework's `AuthenticationServiceBase<User>`)
- `Source/Modules/Identity/MMCA.Store.Identity.Application/Users/DomainEventHandlers/UserRegisteredHandler.cs`
- `Source/Modules/Identity/MMCA.Store.Identity.Application/Users/DomainEventHandlers/UserRegisteredEmailConfirmationHandler.cs`

---

### 3.2 Customer Login

**Trigger:** A registered user submits email and password.

**Steps:**
1. Validate login request and check the lockout state for the address ([ADR-029](../adr/029-authentication-brute-force-protection.md))
2. Look up user by email (untracked)
3. Verify password using PBKDF2-HMAC-SHA512 with constant-time comparison; a miss counts as a failed attempt
4. Verify user is active (`Auth.UserDeactivated`, checked after the password so only the account owner learns it, `AuthenticationService.cs`), then, on an account with a second factor, require its code: a missing or wrong code refuses the sign-in, and a wrong one counts as a failed attempt (Section 3.20)
5. Reset the failed-attempt counter and issue a new access token plus a new refresh-session row (one per signed-in device)
6. Upgrade the stored hash when it is in the earlier format or at another iteration count; a rehash failure never fails a sign-in that already succeeded
7. Return authentication response with both tokens

**Token refresh** (`POST /Auth/refresh`) rotates the presented refresh token and treats a token that was already rotated, outside a 10-second grace, as reuse ([ADR-050](../adr/050-jwt-refresh-token-rotation.md)); a client that never received the rotated pair can recover for 120 minutes (`RefreshSessions:LostResponseRecoveryMinutes`); the deactivated-account gate runs on refresh too, so a locked account stops refreshing immediately. A signed-in user can list their sessions (`GET /Auth/my-sessions`) and recent sign-ins (`GET /Auth/my-sign-ins`), and sign out one device (`POST /Auth/revoke/{sessionId}`), the current one (`POST /Auth/revoke/current`) or every device (`POST /Auth/revoke`).

**Implemented in:**
- `Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs` (over the framework's `AuthenticationServiceBase<User>`)
- `Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/AuthController.cs`

---

### 3.3 Add Item to Shopping Cart

**Trigger:** An authenticated customer adds a product variant to their cart.

**Steps:**
1. Validate the request (quantity must be positive, and at most 10 of a variant counting what the cart already holds, `ShoppingCartItem.Quantity.TooMany`)
2. Verify the product variant is on sale in the Catalog (cross-module check via `IProductVariantService.GetUnitPricesAsync`, which answers only for variants of products on sale)
3. Fetch or create the customer's shopping cart
4. If the cart was previously checked out, reactivate it (clears all old items, sets status back to Active)
5. If the same product variant already exists in the cart, increase its quantity
6. Otherwise, add a new cart item
7. Persist changes; a save lost to a concurrent change of the same cart is run again, up to three
   attempts in all

**Business Rules Applied:**
- Cart must be in Active status to accept items (or will be reactivated)
- Product variant must exist in the catalog and its product must be on sale
- Quantity must be greater than zero, and a line holds at most `Sales:MaxQuantityPerLine` units (10)
- Duplicate variants merge (quantities are combined)
- Reactivation clears all previous items

**Implemented in:**
- `Source/Modules/Sales/MMCA.Store.Sales.Application/ShoppingCarts/UseCases/AddItem/AddItemHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Domain/ShoppingCarts/ShoppingCart.cs` (AddShoppingCartItem)

---

### 3.4 Checkout (Cart to Order)

**Trigger:** A customer (or an admin on the customer's behalf) checks out an active shopping cart
with `PUT /ShoppingCarts/{id}/checkout`. The optional body carries the shipping address, the billing
address and a phone; an empty body checks out with no addresses and therefore no shipping label, which
is how the admin cart page checks a cart out on a customer's behalf.

**Steps:**
1. Fetch the customer's shopping cart with all items, and validate the delivery addresses (a missing
   billing address takes the shipping address) before any cross-service call. The same validation
   refuses a cart line over 10 units (`ShoppingCartItem.Quantity.TooMany`) and a customer who already
   has 3 unpaid orders waiting (`Checkout.OpenOrders.TooMany`)
2. Retrieve current pricing for all product variants from the Catalog module (cross-module call): the
   effective price, the list price it was struck from, and the active promotion's label. Reject the
   checkout if any variant is missing from the price map (it was deleted, or its product taken off sale,
   between cart-add and checkout), naming the offending variant. Resolve the customer's display name from Identity (best
   effort)
3. Quote the charges: a flat shipping rate waived at the free-shipping threshold, and sales tax when tax
   is enabled and a ship-to address is known (Section 3.16)
4. Inside one retriable transaction, fetch inventory items for all product variants and execute the
   checkout domain service, which:
   a. Validates the cart is not empty
   b. Validates inventory exists for every item in the cart
   c. Runs a **fail-fast sufficiency check** per item against the loaded snapshot
   d. Creates Order Lines with the current pricing triple (price snapshot at time of purchase)
   e. Creates the Order with status `PendingPayment`, the frozen customer name, addresses and phone
   f. Transitions the cart to `CheckedOut` status
5. Apply the quoted shipping and tax to the order (`Order.ApplyCharges`), refuse the checkout when the
   bag changed between the quote and the order (`Order.Charges.BagChanged`, `OrderQuoteApplier.cs`),
   and refuse a total below what the payment provider can charge (`OrderPlacement.cs`)
6. In the same transaction: the order insert with its payment window started and the cart transition,
   then the **atomic conditional inventory decrements**, each with a `Sale` line in the stock history that
   names the order (`OrderPlacement.cs`, `InventoryAllocationService.cs`), then the scheduled retry of the shipping label (only when the order has a shipping
   address) and the order's payment deadline (Section 3.17)
7. After the commit, request the shipping label; a failure is logged, never fatal, and the retry
   scheduled for 5 minutes later issues it (`OrderPlacement.cs`, `PlacedOrderFinalizer.cs`)
8. Return the Order details

**Business Rules Applied:**
- Cart must contain at least one item, at most 10 units per line
- A customer holds at most 3 unpaid orders at a time (`Sales:MaxOpenUnpaidOrdersPerCustomer`, `CustomerOrderLimitsSettings.cs`)
- A delivery address needs a street, city, state, ZIP code and country; a United States address needs a
  valid state and ZIP code (`CheckoutDeliveryRequestValidator.cs`)
- Every product variant must still exist in the Catalog module, and its product must be on sale
- All product variants must have corresponding inventory records
- Sufficient inventory must be available for each item
- Prices are locked at checkout time (not at cart-add time)
- The order total is Subtotal + ShippingCost + TaxAmount, and it must be chargeable by the payment provider
- The price locked is the **effective** price: Catalog resolves each variant's list price against any
  active discount at the instant of the call, so the order line, the receipt and the Stripe total all
  carry the discounted amount and Sales never reasons about promotions
  ([ADR-112](../adr/112-catalog-owned-effective-pricing.md))
- The list price and the promotion label are frozen beside the effective price on the same line, so
  the order can say what it saved later without asking Catalog again. Only the effective price is
  money owed: the line total, the order total and the Stripe amount all follow from it alone
- The write phase is atomic, but the command is **deliberately not `ITransactional`**: the handler
  opens the transaction itself so the cross-module price fetch stays outside it and cross-service
  latency never extends lock hold time

**Concurrency:** the domain service's sufficiency check reads a point-in-time snapshot and is only a
fail-fast. The real oversell guard is `IInventoryAllocationService.DecrementAsync`, which issues one
atomic conditional `UPDATE` per variant: a row that no longer has enough stock matches zero rows, the
Result fails, and the whole transaction rolls back, the order included. Because that path uses `ExecuteUpdateAsync` it
bypasses the save pipeline, so **no inventory domain event is raised on checkout**; the allocation service
writes the stock history itself, and schedules the availability announcement for a variant that sold out
(Section 3.23).

**Implemented in:**
- `Source/Modules/Sales/MMCA.Store.Sales.Application/ShoppingCarts/UseCases/CheckOut/CheckOutHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Checkout/OrderPlacement.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/ShoppingCarts/UseCases/CheckOut/CheckOutPreflight.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/ShoppingCarts/UseCases/CheckOut/PlacedOrderFinalizer.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/CheckOutDomainService.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Inventory/InventoryAllocationService.cs`

---

### 3.5 Payment Processing (Stripe)

**Trigger:** After checkout, the customer initiates payment for a pending order
(`POST /Orders/{id}/checkout`); a guest pays through `POST /Orders/guest/{id}/checkout` with the
order's access token, which runs the same use case (Section 3.18).

**Steps:**
1. Fetch the order with its order lines and check it is payable before Stripe is called: a
   `PendingPayment` order, or a `PaymentFailed` order on retry, gets a new session; a
   `PaymentInitiated` order resumes the session it is waiting on rather than opening a second one (a
   session Stripe already reports paid, with an amount and currency `PaymentProof` accepts as this
   order's total, marks the order `Paid` with no webhook, while a paid session with a mismatched amount
   is logged for an operator and leaves the order unchanged; an expired session is retired through
   `PaymentFailed` first); every other status is refused. No new session opens once the order is older
   than the 240-minute hold (`Order.PaymentHold.Expired`, `Order.Checkout.cs`)
2. Call Stripe API to create a checkout session (converts Money to smallest currency unit: cents). The
   session carries the subtotal, shipping and tax, which must add up to the order total
   (`Payment.Stripe.ChargesDoNotAddUp`, `StripePaymentService.cs`), and it expires one unpaid window
   (`UnpaidOrderExpiry:Minutes`, 30) after it opens, clamped to 31 to 1440 minutes to fit what Stripe
   accepts (`StripePaymentService.cs`)
3. Transition order status to `PaymentInitiated`
4. Store the Stripe session ID on the order
5. Return the checkout URL for the customer to complete payment

The UI chooses where Stripe sends the shopper back (`ICheckoutReturnLinks`). The web heads return to
the order page on their own origin. The MAUI app opens Stripe in the system browser, where its WebView
origin does not exist, so it returns to the `/checkout/return` page on the public web host instead
(Section 11.3). The guest access token never rides in a Stripe URL; the app reads it from the device.
The service refuses a return URL whose origin is not listed in `Checkout:AllowedRedirectOrigins`, or
that carries a fragment (`CreateCheckoutSessionCommandValidator.cs`).

**Webhook Confirmation (asynchronous):**
1. Stripe sends a webhook notification to `POST /Payments/webhook`
2. System verifies the webhook signature with Stripe's `EventUtility.ValidateSignature()` against
   either trusted signing secret (the runtime one and the configured `Stripe:WebhookSecret`), then
   parses the body as a separate step with `EventUtility.ParseEvent()`
   (`StripePaymentService.cs`)
3. Based on event type:
   - `checkout.session.completed` -> Mark order as `Paid`, store payment intent ID, but only when the
     session is paid and the amount and currency it collected match the order total (`PaymentProof`),
     and only after the session, read again from Stripe, says the same
     (`ProcessPaymentWebhookHandler.cs`)
   - `checkout.session.expired` -> Mark order as `PaymentFailed`
   - `payment_intent.payment_failed` -> a declined card on a session that is still open: logged only,
     the order status does not move, so the customer can retry on the same session
   - `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed` -> record the refund or the
     dispute on the order without moving its status (Section 3.19)
   - Any other event type is acknowledged and ignored
   - A completed session, a refund or a dispute that no order carries is answered 503 while the event is
     less than an hour old, so Stripe sends it again, and is acknowledged after that
4. Idempotent: skips processing if order is already in the appropriate terminal state. A payment
   reported for a `Cancelled` or `PaymentFailed` order, or for an order another payment intent already
   paid, changes nothing and is logged for payment review (`OrderPaymentRecorder.cs`)
5. After the commit, `OrderPaidHandler` schedules the `Sales.SendOrderPaidEmail` internal command, and
   `OrderPaymentFailedSagaHandler` schedules `Sales.SendOrderPaymentFailedEmail` (and re-arms the
   payment deadline, Section 3.17); both emails go to the order's recipient. `OrderPaymentFailed` is
   raised only by `Order.MarkAsPaymentFailed`, from `PaymentInitiated`, on three paths: the
   `checkout.session.expired` webhook, the payment reconciliation sweep finding the session expired,
   and a resumed checkout finding it expired (which sends the retry email just before the replacement
   session opens). A declined card (`payment_intent.payment_failed`) never raises it

In production `StripeWebhookRegistrationService` verifies (or creates) the Stripe webhook endpoint at
startup, subscribed to the six event types above; locally the Stripe CLI started by the Aspire AppHost forwards events to the Gateway.

**Payment review:** all sales are final and no code issues a refund, so money the store cannot match to its
order needs a person. Each such case logs a line that opens with "Payment needs review"
(`PaymentReview.cs`): a payment for a cancelled or failed order, a second charge on a paid one, an amount
or currency that is not the order's, a completed session no order carries, and a signed event that
Stripe's own session contradicts. The `store-alert-payment-review` rule in `infra/main.bicep` looks for the
phrase every 15 minutes and alerts on the first line. A completed session that matches its order but took
no payment is logged without the phrase.

**Implemented in:**
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/CreateCheckoutSession/CreateCheckoutSessionHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Interfaces/PaymentProof.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Payments/OrderPaymentRecorder.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripePaymentService.cs`

---

### 3.6 Order Cancellation

**Trigger:** A customer or admin cancels an order (`PUT /Orders/{id}/cancel`, mandatory `If-Match`),
or a guest cancels from the private link (`POST /Orders/guest/{id}/cancel`, Section 3.18), which runs
the same use case. The order's payment deadline (Section 3.17) and the reconciliation sweep reach the
same `Cancelled` state, the same compensation and the same notice.

**Steps:**
1. Fetch the order with its order lines
2. Validate the order is in a cancellable state (PendingPayment, PaymentInitiated, or PaymentFailed)
3. For a `PaymentInitiated` order, retire the Stripe checkout session first, so the hosted page can no
   longer take money; a session Stripe reports already paid refuses the cancellation (the order needs a
   refund, not a cancel)
4. Transition order status to `Cancelled` and persist. The cancellation commits on its own; no
   inventory work happens inside this transaction.
5. **After the commit**, the `OrderCancelled` domain event drives `OrderCancelledSagaHandler`, which
   runs in its own DI scope and restores inventory for each order line
6. Independently of the saga, `OrderCancelledHandler` schedules the `Sales.SendOrderCancelledEmail`
   internal command with the event's `OrderCancellationReason` (`OrderCancelledHandler.cs`). The
   email goes to the order's recipient (the customer, or a guest's contact email): `Requested` reads as
   "Order Cancelled", `PaymentExpired` (the deadline and the sweep) as "Your unpaid order
   expired" with its items released, and `Refunded` (below) as "Order Refunded and Cancelled"
   (`SendOrderCancelledEmailInternalCommandHandler.cs`)

**Closing a refunded order (`PUT /Orders/{id}/cancel-refunded`, `sales:orders:manage`, `[Idempotent]`,
mandatory `If-Match`):** once staff refunded a `Paid` order in full at Stripe and the webhook recorded it,
an administrator closes the order. `Order.CancelRefunded()` refuses an order that is not `Paid`
(`Order.CancelRefunded.NotPaid`) or was not refunded in full (`Order.CancelRefunded.NotFullyRefunded`),
then raises `OrderCancelled` with the reason `Refunded`, so steps 5 and 6 return the stock and tell the
customer. It makes no Stripe call. A dispute does not block it, and a shipped or delivered order does not
qualify.

**Business Rules Applied:**
- Orders in PendingPayment, PaymentInitiated, or PaymentFailed can be cancelled
- A customer or guest cannot cancel a paid, shipped or delivered order. The store starts no refund itself:
  an operator refunds at Stripe, the refund is recorded on the order (Section 3.19), and a paid order
  refunded in full can then be closed by an administrator
- The customer page and the guest page both ask for confirmation before cancelling
  (`OrderSummaryPanel.razor.cs`, `GuestOrderDetail.Lifecycle.razor.cs`)
- The reason is not stored: it rides the event and the email command row only
  (`OrderCancellationReason.cs`)
- Inventory is restored by a compensating handler, not inline ([ADR-054](../adr/054-saga-compensation-and-reconciliation.md))
- Restoration is idempotent under at-least-once redelivery: `Order.InventoryRestored` is the marker,
  and it is committed in the same transaction as the inventory increases
  (`OrderCancelledSagaHandler.cs`). The order's rowversion
  token makes two concurrent deliveries mutually exclusive; the loser fails and the outbox retry then
  sees the committed marker.

**Implemented in:**
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Cancel/CancelOrderHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Cancel/OrderCancellation.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/CancelRefunded/CancelRefundedOrderHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Saga/OrderCancelledSagaHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/DomainEventHandlers/OrderCancelledHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/InternalCommands/LifecycleEmails/SendOrderCancelledEmailInternalCommandHandler.cs`

---

### 3.7 Manual Payment Override

**Trigger:** An administrator manually marks an order as paid (e.g., for cash payments or payment system issues): `PUT /Orders/{id}/pay`, `sales:orders:manage` permission, mandatory `If-Match`.

**Steps:**
1. Fetch the order
2. Validate order status allows manual payment (PendingPayment, PaymentInitiated, or PaymentFailed)
3. For a `PaymentInitiated` order, retire the Stripe checkout session first; when Stripe reports that
   session already paid, the order is marked paid with the real payment intent instead of the override;
   when the expire call fails and a re-read does not show the session paid or expired (including a
   re-read that shows it still open), the override is refused with HTTP 400
   (`Order.Pay.SessionStillPayable`), because proceeding risks a double charge
4. Set payment intent ID to `"manual-admin-override"`
5. Transition status to `Paid` and stamp `PaidOn`
6. Persist changes

**Implemented in:**
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Pay/PayOrderHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.Payment.cs` (MarkAsPaidManually)

---

### 3.8 Order Shipping and Delivery

**Trigger:** An administrator records that a paid order left with a carrier, corrects what was
recorded, or confirms the order arrived.

**Ship (`PUT /Orders/{id}/ship`, `OrdersManage` permission, mandatory `If-Match`):**
1. Fetch the order
2. Validate status is `Paid` (the only state that may ship) and that nothing holds the order: an open or
   lost dispute (`Order.Fulfilment.Disputed`) or a full refund (`Order.Fulfilment.Refunded`) refuses it
   (`Order.Fulfilment.cs`)
3. Build the `Shipment` value object: carrier, tracking number, ship date (the server's clock, not the request), optional estimated delivery
4. Transition status to `Shipped` and raise `OrderShipped`
5. Persist changes; `OrderShippedHandler` schedules the `Sales.SendOrderShippedEmail` internal command, which emails the order's recipient (the customer, or a guest's contact email) the carrier, the tracking number and the tracking link

**Correct the shipment (`PUT /Orders/{id}/shipment`, `OrdersManage` permission, mandatory `If-Match`):**
Same request body, because the shipment is a value object and a correction replaces it whole rather
than patching a field; the recorded ship date is kept. Allowed from `Shipped` only, and the status does not move. `OrderShipped` is
raised again on purpose, so a customer who was told the wrong tracking number gets the right one. The
two verbs stay separate endpoints deliberately: `ship` must refuse an already-shipped order, the
correction must refuse an order that never shipped, and folding them together would make "silently
re-ship" indistinguishable from "fix the tracking number".

**Deliver (`PUT /Orders/{id}/deliver`, `OrdersManage` permission, mandatory `If-Match`):**
1. Fetch the order
2. Validate status is `Paid` or `Shipped` (the carrier leg is optional; see the state machine). From
   `Paid` the dispute and refund holds of Ship apply too; a `Shipped` order is not held
3. Transition status to `Delivered`, stamp `FulfilledPublishedOn`, and raise the in-process
   `OrderDelivered` domain event; on a customer's order also raise the `OrderFulfilled` integration
   event carrying the delivered line snapshot. A guest order has no account to hold a verified
   purchase, so delivery raises no `OrderFulfilled` for it (`Order.Fulfilment.cs`); claiming the
   delivered order later raises it (Section 3.18)
4. Persist changes; `OrderFulfilled` leaves through the outbox and Catalog turns it into the
   verified-purchase entitlements behind product reviews (Section 3.13)
5. After the commit, `OrderDeliveredHandler` schedules the `Sales.SendOrderDeliveredEmail` internal
   command (`OrderDeliveredHandler.cs`), which tells the order's recipient (the customer, or a
   guest's contact email) that the order was delivered
   (`SendOrderDeliveredEmailInternalCommandHandler.cs`)

**Tracking links:** for UPS, FedEx, USPS and DHL the public link is computed from the carrier's own
template plus the tracking number, so the URL is written down in exactly one place; only the `Other`
carrier accepts a caller-supplied absolute https URL, and supplying one for a known carrier is
refused rather than stored as a second copy that could contradict the template.

**Implemented in:**
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Ship/ShipOrderHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/UpdateShipment/UpdateShipmentHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Deliver/DeliverOrderHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/OrderFulfillmentController.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/DomainEventHandlers/OrderShippedHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/InternalCommands/SendOrderShippedEmailInternalCommandHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/DomainEventHandlers/OrderDeliveredHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/InternalCommands/LifecycleEmails/SendOrderDeliveredEmailInternalCommandHandler.cs`

---

### 3.9 Payment Verification (webhook backstop)

**Trigger:** The customer (or an admin) asks the system to re-check a payment whose webhook never
arrived, typically from a "Retry / check payment" affordance on the order.

**Steps:**
1. Validate ownership (owner or admin) for `PUT /Orders/{id}/verify-payment`, behind the
   `Sales.PaymentVerification` feature gate
2. Query Stripe directly for the order's checkout session
3. If Stripe reports the session paid and its amount and currency match the order total
   (`PaymentProof`), mark the order `Paid` exactly as the webhook path would
4. If the order is already `Paid`, or is not in a verifiable state, succeed without changes

**Business Rules Applied:**
- Webhooks are the fast path but are not guaranteed; this is the reconciliation backstop that keeps a
  paid customer from sitting in `PaymentInitiated` indefinitely ([ADR-054](../adr/054-saga-compensation-and-reconciliation.md))
- The operation is idempotent by construction: it converges the order onto whatever Stripe says
- `PaymentReconciliationService` is the scheduled backstop behind it: every `PollIntervalMinutes`
  (10) it reconciles up to `BatchSize` (50) `PaymentInitiated` orders older than `StuckAgeMinutes` (30)
  against Stripe (paid -> `MarkAsPaid`, expired -> `MarkAsPaymentFailed`) and cancels stranded
  `PendingPayment` and `PaymentFailed` orders past the same window, with the `PaymentExpired` reason
  (`PaymentReconciliationService.cs`)
- An order still unpaid `UnpaidOrderExpiry:MaxHoldMinutes` (240) after its creation is cancelled by the
  same sweep, a `PaymentInitiated` order included once its open session is retired
  (`PaymentReconciliationService.cs`)

**Implemented in:**
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/VerifyPayment/VerifyPaymentHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Reconciliation/PaymentReconciliationService.cs`

---

### 3.10 Product Images

**Trigger:** An administrator manages the image collection on a product; any visitor views one.

Behind the `CatalogFeatures.ProductImages` feature gate. Image binaries are stored as rows in the
Catalog database (`ProductImageData`, written through `ProductImageStorageService`), NOT in managed
blob storage: [ADR-045](../adr/045-managed-file-storage-and-avatars.md) records the BR-116 amendment
for MMCA.ADC avatars and MMCA.Store does not adopt it here. `IProductImageStorageService` is
deliberately storage-agnostic, so moving to blob storage later is an infrastructure swap rather than
a handler change. Uploads are capped at 6 MB of request body
(the 5 MB domain constraint plus multipart overhead). Reads are anonymous and output-cached for 300
seconds; every mutation evicts the products and categories caches. The routes form one collection set under
`/Products/{productId}/images`: `GET .../{imageId}` (anonymous), `POST` (upload, `[Idempotent]`),
`DELETE .../{imageId}` and `PUT .../order` (reorder, mandatory `If-Match`), all mutations under
`catalog:product-images:manage`. A product holds at most 10 images
(`ProductImageInvariants.cs`), each a JPEG, PNG, GIF or WebP file. Reordering reassigns display order from the supplied id list, and
the first id becomes the primary image.

In the MAUI app the admin product page also offers "Take photo": the device camera feeds the same
upload. The page re-encodes a JPEG, picked or taken, on the device before the upload. A picked
file over the 5 MB limit is refused, while a camera photo of another type over it is scaled down to a
JPEG (`ProductDetail.Images.razor.cs`).

**Implemented in:**
- `Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ProductImagesController.cs`

---

### 3.11 Data Subject Rights (GDPR/CCPA)

**Trigger:** A user exports or erases their own account data; an administrator does it on their behalf.

Export returns the personal data held for the user as a portable JSON file, behind the
`Privacy.DataExport` feature gate, and records the export in the audit trail. Erasure deletes the
account and irreversibly anonymizes its personal data, which is distinct from the soft-delete used for
ordinary lifecycle ([ADR-005](../adr/005-soft-delete-vs-erasure.md)). The two `/Users` endpoints
authorize the owner or an Admin, enforced in the handlers rather than by a controller-wide policy.

| Endpoint | Purpose |
|----------|---------|
| `GET /Users/{userId}/export` | Portable JSON of the personal data held for the user, aggregating the Sales section (orders, cart) and the Catalog section (reviews) over gRPC, best effort. Guest orders placed with the account's email are included only when that email is confirmed |
| `DELETE /Users/{userId}` | Erase the account: soft-delete and anonymize the User and its linked Customer in one unit of work, revoke and anonymize every refresh session; the `CustomerErased` integration event carries the erasure into Sales and Catalog. Access tokens already issued are refused, and the last active administrator cannot be erased (`User.LastAdmin`, 409). Refused while the customer has an open order (below) |
| `POST /Orders/guest/anonymize` | `users:manage`. Clears the name, contact email, phone and addresses on every unclaimed guest order placed with a given email, and answers how many it cleared. The orders and their totals stay. Refused with nothing changed while one of those orders is open (`Order.GuestErasure.OpenOrder`, 409) |

**Open orders:** what was paid for cannot ship without the delivery details, so erasure waits for it. An
order is open while a payment is in progress (`PaymentInitiated`), or while it is `Paid`, not refunded in
full and without a lost dispute (`DeliveryDetailsNeededSpecification.cs`). Before anything is erased,
Identity asks Sales through `ICustomerOpenOrderService`: an open order answers 409 `User.OpenOrder`, and no
answer from Sales is a 503 `User.OrdersNotChecked`. Either way nothing is erased, and the rule is the same for
the owner and an Admin. The profile page shows the reason.

**Implemented in:**
- `Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/UsersDataExportController.cs`
- `Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/UsersController.cs`
- `Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ExportUserData/ExportUserDataHandler.cs`
- `Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Erasure/CustomerOpenOrderService.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/GuestOrderErasureController.cs`

---

### 3.12 Password Reset

**Trigger:** A customer who cannot sign in asks for a reset link from `/forgot-password`, then sets a new password on `/reset-password`.

**Steps (request):**
1. `POST /Auth/forgot-password` with `{ "email": "..." }`. The request validator checks the shape of the address only, then the handler schedules the `Identity.ForgotPassword` internal command and returns **HTTP 202 Accepted**
2. The command looks up the account behind the address without tracking it
3. Increment the per-address request counter and check it against the rolling-hour throttle
4. Mint a 256-bit single-use token, store only its SHA-256 hash under the address with the configured TTL, and hand the raw token back
5. Email the reset link (`{PasswordReset:ResetUrl}#email=...&token=...`) plus the raw token, so a client that cannot follow a deep link can have the token entered by hand. The address and token ride in the URL fragment, which a browser never sends to a server, so the live token stays out of access logs, telemetry and `Referer` headers (`ForgotPasswordHandlerBase.cs`). A failed send is retried with the command
6. The 202 is given before the lookup, so an unknown address, a throttled address and a failed email send are answered alike: the response never discloses whether an address holds an account. Only a failure to schedule the command is reported as an error

**Steps (reset):**
1. `POST /Auth/reset-password` with `{ "email": "...", "token": "...", "newPassword": "..." }`. The new password goes through the same strength rules registration uses
2. Validate the presented token against the stored hash in constant time and **consume** it before any write, so it cannot be redeemed twice
3. Revoke every live refresh session on the account (persisted before the password is applied), because a reset is the remediation for a suspected intruder
4. Load the account, hash the new password (PBKDF2-HMAC-SHA512), and apply it through the aggregate (`User.ChangePassword`)
5. Persist, then clear the account's login brute-force counters so a customer who was locked out can sign in immediately
6. Return **HTTP 204 No Content**. Every rejection (unknown, expired, replayed, mismatched or attempt-capped token, or an unresolvable account) collapses to one generic `Auth.InvalidResetToken` **HTTP 401**

Both endpoints are anonymous by necessity (the caller has lost the credential), carry the `auth-ip` per-IP rate limit that login and register carry, and are `[Idempotent]`. They come from the framework's `PasswordResetAuthControllerBase`, bound to Store's commands by a controller routed to the same `Auth` prefix, which the Gateway's `/Auth/{**catch-all}` route already forwards.

**No schema change:** the token lifecycle lives entirely in the cache, so expired tokens are reaped by cache TTL rather than by a sweeper and the feature ships without a migration. A cache eviction invalidates outstanding tokens, which costs the user one more request. See [ADR-091](../adr/091-cache-backed-password-reset.md).

**Implemented in:**
- `Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/PasswordResetController.cs`
- `Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandler.cs`
- `Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ResetPassword/ResetPasswordHandler.cs`

---

### 3.13 Product Reviews

**Trigger:** A customer who received a product rates it; anyone reads the ratings; a moderator hides
a review that should not be public.

**Aggregates:** `ProductReview` (Section 2.12) and `VerifiedPurchase` (Section 2.13), both in the
Catalog module, with the derived `RatingSummary` on `Product`.

**Entitlement (the verified-purchase rule):** a review can only be written by a customer who holds a
`VerifiedPurchase` for the product. Those rows are minted by Catalog's consumer of Sales'
`OrderFulfilled` integration event, one per (order, product): the event names variants, because that
is all Sales knows, and Catalog resolves them to products and de-duplicates, so the entitlement is
"you received this product", not "you received this variant". A variant Catalog cannot resolve is
logged and skipped rather than failing the whole order's entitlements, and so is a product that has
been deleted from the catalog. Delivered, not Paid, is the
trigger on purpose: it is terminal and never reversed, so an entitlement never needs revoking.

**Submission rules:** the submit handler enforces the two checks the aggregate cannot make for
itself, because both read rows outside it: no entitlement fails with `Review.NotVerifiedPurchase`,
and a second review of the same product by the same customer fails with `Review.AlreadyReviewed`
rather than landing as a unique-index violation. The entitling row also supplies the order the review
is filed against (the lowest order id, the earliest entitlement). The reviewing customer and the
frozen display name both come from the caller's validated token, never from the body.

**Rating summary:** every review transition (submitted, revised, hidden, unhidden, anonymized,
removed) raises the `ProductReviewChanged` domain event, and the handler **recomputes** the product's
average and count from its published, non-deleted reviews rather than adjusting them incrementally,
so a lost or redelivered event still converges on the right numbers.

**Moderation:** reviews publish immediately (there is no approval queue). A moderator holding the
`catalog:reviews:moderate` permission can hide a review and restore it; hidden reviews leave the
storefront and drop out of the rating summary. Hide and unhide are conditional writes on the same
terms as every other review write ([ADR-035](../adr/035-optimistic-concurrency.md)), so
two moderators acting on the same stale list cannot silently overwrite each other.

**Erasure:** Catalog consumes Identity's `CustomerErased` and anonymizes every review that customer
wrote, soft-deleted and hidden rows included. The name, title and body are cleared and the rating is
kept ([ADR-005](../adr/005-soft-delete-vs-erasure.md), PRIVACY.md section 5). Because the rating does
not move, erasure disturbs no product average.

**Export:** the reviews a customer wrote are a section of the data-subject export document, served by
Catalog through the `IUserCatalogExportService` cross-module contract and aggregated by Identity's
`GET /Users/{userId}/export` (Section 3.11). Hidden reviews are included: a moderator's decision does
not stop the text from being the subject's own data. The verified-purchase rows are deliberately not
exported, because they duplicate order facts Sales already exports.

**Endpoints:**

| Endpoint | Auth | Notes |
|----------|------|-------|
| `GET /Reviews/by-product/{productId}/paged` | Anonymous | Published reviews of one product, newest first, page size capped server-side; an empty page for a product that is not on sale. Returns `PublicProductReviewDTO`, which declares no `CustomerId`, no `OrderId` and no reviewer name: a pseudonymous key kept through anonymization would re-attach every anonymized review to one subject (ADR-005). The caller's `sortColumn` is validated against that same type. Output-cached under the shared `ProductsCache` policy |
| `GET /Reviews/by-product/{productId}/mine` | Authenticated customer | The caller's eligibility: `HasPurchased`, `CanReview` (the entitlement minus an existing review), and their own review when there is one |
| `POST /Reviews/by-product/{productId}` | Authenticated customer | Submit. `[Idempotent]` (`Idempotency-Key` header) |
| `PUT /Reviews/{id}` | Owner or Admin | Revise the rating and text. Mandatory `If-Match` |
| `DELETE /Reviews/{id}` | Owner or Admin | Withdraw (soft delete). Unconditional: a delete has no field to lose to a concurrent edit. The owner cannot withdraw a review a moderator has hidden (`Review.HiddenByModerator`) |
| `PUT /Reviews/{id}/hide`, `PUT /Reviews/{id}/unhide` | `catalog:reviews:moderate` | Moderation. Mandatory `If-Match` |
| `GET /Reviews/paged` | `catalog:reviews:moderate` | The moderation list: every review whatever its status, filterable and sortable. Never cached |

A caller who is not the owner is answered 404 rather than 403, so the existence of another customer's
review id cannot be probed for. Every mutation evicts the `catalog:products` and `catalog:categories`
output-cache tags, because a review moves the stars the product reads carry and a category read can
embed its products. The Gateway forwards `/Reviews/**` to the
Catalog cluster (`catalog-reviews` route).

**Field rules:** rating 1 to 5, title at most 120 characters, body at most 2,000, frozen reviewer
name at most 201; title and body are both optional and a review with neither is a bare star rating.

**Implemented in:**
- `Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ReviewsController.cs`
- `Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ReviewEligibilityController.cs`
- `Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ReviewModerationController.cs`
- `Source/Modules/Catalog/MMCA.Store.Catalog.Application/Reviews/UseCases/`
- `Source/Modules/Catalog/MMCA.Store.Catalog.Application/Reviews/IntegrationEventHandlers/OrderFulfilledHandler.cs`
- `Source/Modules/Catalog/MMCA.Store.Catalog.Application/Reviews/IntegrationEventHandlers/CustomerErasedHandler.cs`
- `Source/Modules/Catalog/MMCA.Store.Catalog.Application/Reviews/DomainEventHandlers/ProductReviewChangedHandler.cs`

---

### 3.14 Email Confirmation

**Trigger:** A new account registers (the confirmation email is scheduled automatically), or a user
asks for a fresh link and then redeems it.

**Steps:**
1. `UserRegisteredEmailConfirmationHandler` schedules the `Identity.SendEmailConfirmation` internal
   command, so the mail survives a host that dies between the 201 and the SMTP call; a scheduling
   failure is logged, never thrown ([ADR-114](../adr/114-internal-commands-durable-job-queue.md))
2. `POST /Auth/send-email-confirmation` schedules the same command to re-send the link. Every outcome
   of the command (unknown address, already confirmed, throttled, failed send) is hidden behind the
   **HTTP 202**, so the response never discloses which addresses hold accounts
3. The link is `{Authentication:EmailConfirmation:ConfirmationUrl}#email=...&token=...`, the token
   single-use and carried in the URL fragment
4. `POST /Auth/confirm-email` redeems the token. On an account that has a password the token alone is
   not enough: the caller is signed in as that account, or sends its current password, or sends a new
   password, which claims the account (every session revoked, the second factor removed, the password
   replaced); otherwise **HTTP 401** (`ConfirmEmailHandlerBase.cs`). It then calls `User.ConfirmEmail()` (idempotent: an already
   confirmed account succeeds unchanged) and raises `UserEmailConfirmed` the first time; **HTTP 204**

**Business Rules Applied:**
- Confirmation is recorded, not enforced: `Authentication:EmailConfirmation:RequireConfirmedEmail` is
  `false` in the Identity service settings, so an unconfirmed account still signs in
  ([ADR-116](../adr/116-identity-completions-opt-in.md))
- Both endpoints are anonymous, `[Idempotent]` and throttled by the `auth-ip` rate limit
- A link lives 1440 minutes and allows 5 redemption attempts, and an address gets at most 3 emails per
  hour

**Implemented in:**
- `Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/EmailConfirmationController.cs`
- `Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/EmailConfirmation/SendEmailConfirmationHandler.cs`
- `Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/EmailConfirmation/ConfirmEmailHandler.cs`

---

### 3.15 User and Role Administration

**Trigger:** An operator locks, unlocks or re-roles an account, edits which permissions a role holds,
or repairs the link between an account and a customer profile.

| Endpoint | Permission | Behavior |
|----------|------------|----------|
| `GET /Admin/Users/paged` | `users:manage` | The user roster through the generic paged entity contract over `UserDTO`, page size capped at 100 (`AdminUsersController.cs`) |
| `GET /Admin/Users/{userId}` | `users:manage` | One account |
| `GET /Admin/Users/{userId}/sessions` | `users:manage` | The account's refresh sessions |
| `GET /Admin/Users/{userId}/sign-ins` | `users:manage` | The account's recent sign-ins |
| `POST /Admin/Users/{userId}/lock` | `users:manage` | `User.Deactivate()` (raises `UserDeactivated`), then revoke every live refresh session and mark the account so access tokens already issued are refused (`UserAdministrationService.cs`, `UserAdministrationServiceBase.cs`). If the mark cannot be written the answer is `UserAdministration.LockMarkerNotWritten` |
| `POST /Admin/Users/{userId}/unlock` | `users:manage` | `User.Reactivate()` (raises `UserReactivated`) |
| `PUT /Admin/Users/{userId}/roles` | `users:manage` | Exactly one role (`User.Role.ExactlyOne` otherwise); `User.ChangeRole()` raises `UserRoleChanged`. The live sessions stay, and the next token refresh carries the new role. Assigning the role the account already holds is a no-op success (`UserAdministrationServiceBase.cs`) |
| `POST /Admin/Users/{userId}/two-factor/remove` | `users:manage` | For a person who lost the phone and the recovery codes: removes the account's second factor after the caller writes down how the person was identified (10 to 500 characters), records it on the audit trail, ends every session and emails the person (`TwoFactorRemovalService.cs` over the framework's `TwoFactorRemovalServiceBase<User>`) |
| `GET /Admin/Roles`, `GET /Admin/Roles/catalog`, `GET /Admin/Roles/{role}` | `roles:manage` | The roles with their compiled and stored grants, and the catalog of every permission an endpoint checks |
| `PUT /Admin/Roles/{role}/permissions` | `roles:manage` | Replaces the role's STORED grants only. A grant the caller does not hold is refused (`UserAdministration.PrivilegeCeiling`), and so is a permission the catalog does not list (`PermissionGrant.UnknownPermission`) |
| `PUT /Users/{userId}/customer-link` | `identity:users:manage` | Manual counterpart to the registration link: both records must carry the same address, neither may be linked already, and both must still exist |
| `GET /Admin/{Catalog,Identity,Sales}/AuditHistory/{entity}/{key}` | `audit:view` | The recorded field-level change history of an audited record, served by each module for its own entities |

**Business Rules Applied:**
- "Locked" maps onto `User.IsActive`, so a lock takes effect through the login and refresh gates
  (`Auth.UserDeactivated`), and the session revocation makes it bite immediately rather than at the
  next refresh
- An administrator cannot lock, unlock or re-role their own account (`UserAdministration.Self`), nor act
  on an account, or assign a role, whose permissions exceed their own
  (`UserAdministration.PrivilegeCeiling`)
- Lock and unlock are `[NonIdempotent]` state setters: a replay re-evaluates the account. Locking a
  locked account succeeds and revokes its sessions again; unlocking an active one answers
  `User.AlreadyActive` (409)
- `roles:manage` is granted in compiled code and never from a stored row, because it protects the very
  screen that edits stored rows ([ADR-020](../adr/020-permission-based-authorization.md))

**Implemented in:**
- `Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/AdminUsersController.cs` (over the framework's `UsersAdminControllerBase`)
- `Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/AdminRolesController.cs` (over the framework's `RolesAdminControllerBase`)
- `Source/Modules/Identity/MMCA.Store.Identity.Application/Users/Administration/UserAdministrationService.cs`
- `Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/LinkCustomer/LinkUserCustomerHandler.cs`

---

### 3.16 Shipping, Tax and Quotes

**Trigger:** The cart drawer or checkout page asks what a bag costs (`POST /Orders/quote`), and every
checkout prices the bag the same way before it places the order.

**Rules:**
- **Shipping** is a flat `Shipping:FlatRate` (5.99) waived once the merchandise subtotal reaches
  `Shipping:FreeShippingThreshold` (50) (`ShippingSettings.cs`)
- **Sales tax** comes from Stripe Tax on the merchandise and the shipping, tax-exclusive, and only when
  `Tax:Enabled` is on (off by default) and a ship-to address is known; otherwise tax is zero. The address is sent to
  Stripe as a United States address (`StripeTaxCalculator.cs`). Once on, a
  failed calculation fails the quote, so checkout never charges a guessed tax (`TaxSettings.cs`)
- A quote takes at most 50 different items, and shares a limit of 120 requests per minute per client address as the service sees it
  with the best sellers read (`QuoteRateLimiting.cs`)
- A quote is anonymous and `[NonIdempotent]`: it writes nothing and reserves nothing, and checkout prices
  the bag again when the order is placed. The response carries the subtotal, shipping, tax (null when
  not calculated), total, the free-shipping threshold and the amount still needed for free shipping
- A line checkout would refuse does not fail the quote. `UnavailableVariantIds` names the variants the
  store does not sell, which are left out of the figures; `Shortages` names each variant the bag asks for
  more of than there is, with the quantity available (zero when it has no stock record), and its line
  still counts in full in the figures (`GetOrderQuoteHandler.cs`)
- **Shipping label:** every order with a shipping address gets a label at placement from
  `IShippingLabelProvider`. The registered provider is a mock carrier that issues an invented label
  number (`CASA-{order}-{random}`) and a tracking number starting with `MOCK`, with no network call

**Best sellers:** `GET /Orders/best-sellers?count=8` (anonymous, `count` 1 to 24) ranks variants by units
sold on orders that were actually paid for (Paid, Shipped or Delivered) in the last 90 days, returning
variant ids and unit counts only (`GetBestSellingVariantsHandler.cs`), output-cached for 5 minutes. The storefront home page
resolves them to products through the catalog.

**Implemented in:**
- `Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/OrderQuotesController.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Quote/GetOrderQuoteHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Charges/OrderChargesCalculator.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeTaxCalculator.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Shipping/MockShippingLabelProvider.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/BestSellersController.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/BestSellers/GetBestSellingVariantsHandler.cs`

---

### 3.17 Payment Deadline (Expire Unpaid Order)

**Trigger:** Every placed order (customer or guest) is given a payment deadline: checkout schedules the
`Sales.ExpireUnpaidOrder` internal command in the same transaction that places the order, and
`OrderPaymentFailedSagaHandler` re-arms it from the moment of every failed payment, so a failed payment
hands the shopper the whole retry window again.

**Steps (when the command runs):**
1. Load the order; an order that is gone, or is no longer `PendingPayment` or `PaymentFailed`, is a
   no-op success (`Order.Cancellation.cs`)
2. Derive the due instant from the order's own `PaymentWindowStartedOn` (its last transition when that
   is empty) rather than the schedule time, so an older deadline left behind by a re-arm runs as a
   no-op (`Order.Cancellation.cs`)
3. Still unpaid and past the window: `Order.MarkAsCancelled(OrderCancellationReason.PaymentExpired)`
   (`Order.Cancellation.cs`), which raises `OrderCancelled`;
   `OrderCancelledSagaHandler` returns the stock checkout committed, and the shopper is emailed that the
   unpaid order expired (Section 3.6)
4. A concurrency conflict (a webhook moved the order first) completes successfully: the concurrent writer wins

**Business Rules Applied:**
- The window is `UnpaidOrderExpiry:Minutes` (30, `Enabled: true`) (`UnpaidOrderExpirySettings.cs`)
- An open Stripe checkout session has its own window of the same length, at least 31 minutes, counted
  from when it opened (Section 3.5). While it is open the order is `PaymentInitiated`, which the deadline
  leaves alone; when it expires unpaid the order becomes `PaymentFailed` and a new window starts
- `UnpaidOrderExpiry:MaxHoldMinutes` (240) caps the whole wait from the order's creation: past it no new
  session opens, and the reconciliation sweep cancels the order (`UnpaidOrderExpirySettings.cs`)
- `PaymentReconciliationService` keeps the same window and is the backstop for a deadline that was
  never written (Section 3.9)

**Implemented in:**
- `Source/Modules/Sales/MMCA.Store.Sales.Application/ShoppingCarts/UseCases/CheckOut/CheckOutDeadlineScheduler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/InternalCommands/ExpireUnpaidOrderInternalCommandHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.Cancellation.cs` (DecideTimeout)
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Saga/OrderPaymentFailedSagaHandler.cs`

---

### 3.18 Guest Checkout

**Trigger:** A shopper who has not signed in buys without an account, from the bag kept on their device.

**Endpoints:** every action but the claim is anonymous; the order's private access token travels in a
request header, and a wrong token, a customer's order, an already claimed order and an order
that does not exist all answer the same 404, so the endpoints cannot be used to learn which order numbers
exist.

| Endpoint | Auth | Behavior |
|----------|------|----------|
| `POST /Orders/guest` | Anonymous, `[Idempotent]`, `auth-ip` rate limit | Place the order; 201 with the order and its access token |
| `GET /Orders/guest/{id}` | Anonymous + access token | Read the order |
| `POST /Orders/guest/{id}/checkout` | Anonymous + access token, `[Idempotent]` | Open or resume the Stripe session (the same use case as Section 3.5) |
| `POST /Orders/guest/{id}/claim` | Authenticated + access token, `[NonIdempotent]` | Move the order into the signed-in customer's account |
| `POST /Orders/guest/{id}/cancel` | Anonymous + access token, mandatory `If-Match`, `[NonIdempotent]` | Cancel an unpaid order (the same use case as Section 3.6); a wrong token or a stale `If-Match` answers 404, a missing one 428 |
| `POST /Orders/guest/lookup` | Anonymous, `[Idempotent]`, `auth-ip` rate limit | Ask for a new private link by order number and checkout email; always 202 |

**Steps (place order):**
1. Map and validate the delivery details (a shipping address is required for a guest) and the bag: at
   most 50 different items, 10 units of each, and an email with fewer than 3 unpaid guest orders waiting
   (`CheckoutRedirectSettings.cs`)
2. Price the lines from the catalog and quote shipping and tax, outside the transaction, exactly as the
   customer checkout does (Section 3.4)
3. Mint the access token: 32 random bytes, base64url (`GuestCheckOutHandler.cs`, `GuestOrderLinks.cs`)
4. In one retriable transaction: inventory snapshot and fail-fast sufficiency check,
   `Order.CreateForGuest()` (guest name required, contact email validated, only the token's SHA-256
   hash kept), apply the charges, refuse an unchargeable total, start the payment window, insert and
   save, take the atomic inventory decrements, count the email's unpaid orders again
   (`Order.GuestOpenOrders.TooMany` rolls everything back), then schedule the shipping label's retry and
   arm the payment deadline (Section 3.17)
5. After the commit, request the shipping label as the customer checkout does (Section 3.4), then email the "order received" message carrying the private link (the token in the
   URL fragment). It is sent inline rather than as an internal command, because a command row would put
   the plaintext token back at rest; a send failure is logged and does not fail the checkout. One address
   gets at most 3 guest order link emails per hour, and past that the checkout succeeds without the email
   (`GuestOrderPlacedNotifier.cs`)
6. Return the order and the token

**Claim:** the token is checked against the stored hash in constant time and the signed-in account's
email must equal the order's contact email (`ClaimGuestOrderHandler.cs`), then
`Order.ClaimForCustomer()` sets `CustomerId`, clears `GuestAccessTokenHash` (the account, not the link, is the credential from
then on) and raises `OrderChanged` with the `Updated` state (`Order.GuestAccess.cs`). On an order
that is already delivered it also raises `OrderFulfilled`, so the buyer can review what they received.

**Cancel:** the guest order page offers Cancel while the order is `PendingPayment`, `PaymentInitiated`
or `PaymentFailed`, after a confirmation (`GuestOrderDetail.razor.cs`). The endpoint reads the
order through the token, then runs `GuestCancelOrderCommand`, which cancels exactly as a customer's
cancel does (Section 3.6), and answers any failure, a status that can no longer be cancelled included,
with 404 (`GuestOrdersController.cs`).

**Find my order (a lost link):**
1. The guest gives the order number and the checkout email on `/orders/find`
2. The request matches only an unclaimed guest order whose contact email equals the given one,
   trimmed and compared case-insensitively (`Order.GuestAccess.cs`)
3. On a match, schedule the `Sales.SendGuestOrderLink` internal command, which carries the order id
   only (`RequestGuestOrderLinkHandler.cs`), unless the address has used its 3
   order-received and link emails for the hour
4. Every well-formed request within the per-IP limit answers the same 202, a spent email limit or a
   failure to schedule included, so the
   endpoint reveals neither which orders exist nor who placed them
   (`RequestGuestOrderLinkHandler.cs`)
5. The command mints a new token, replaces the stored hash through `Order.ReplaceGuestAccessToken()`,
   emails the new link to the order's own contact email, and saves only after the send succeeded; a
   missing order, a claimed order or an unconfigured storefront origin changes nothing
   (`SendGuestOrderLinkInternalCommandHandler.cs`). The saved hash retires every earlier link
   (`Order.GuestAccess.cs`)

**The device bag:** placing a guest order keeps the browser bag and remembers the order id with the
lines it was placed with (`GuestCartStore.cs`). Once the guest order page sees the
order paid, or the Stripe success return on an order that is neither `Cancelled` nor `PaymentFailed`,
exactly those quantities are subtracted, so items added since survive
(`GuestOrderDetail.Lifecycle.razor.cs`). At sign-in the bag is settled the same way before it
merges into the account cart: subtracted when that order is paid, shipped, delivered, claimed or its
link replaced, kept whole when it was cancelled, left alone while it is unpaid
(`CartStateService.cs`).

**Downstream differences for a guest order:** the payment, shipping, payment-failed, delivered and
cancelled emails go to the order's `ContactEmail` (`OrderRecipient.cs`), and delivery raises no `OrderFulfilled`, so a guest purchase
earns no review entitlement until the order is claimed, before or after delivery.

**Implemented in:**
- `Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/GuestOrdersController.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/GuestCheckout/GuestCheckOutHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/GuestCheckout/GuestOrderPlacedNotifier.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/GuestOrders/ClaimGuestOrderHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/GuestOrders/GetGuestOrderHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/RecoverGuestOrder/RequestGuestOrderLinkHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/InternalCommands/SendGuestOrderLinkInternalCommandHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/GuestOrders/GuestCancelOrderHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.UI/Services/ShoppingCarts/GuestCartStore.cs`

---

### 3.19 Refunds and Disputes

**Trigger:** An operator refunds a payment at Stripe, or a cardholder opens a dispute with their bank.
The store starts neither: it records what Stripe reports through `POST /Payments/webhook` (Section 3.5).

**Steps:**
1. Find the order by the event's payment intent id
2. `charge.refunded` -> `Order.RecordRefund()` keeps the highest refunded total reported so far and
   whether the payment is fully refunded. An amount that is not in the order's currency is logged for an
   operator and not recorded (`ProcessPaymentWebhookHandler.cs`)
3. `charge.dispute.created` -> `Order.RecordDisputeOpened()` sets `DisputeStatus` to `Open`;
   `charge.dispute.closed` -> `Order.RecordDisputeClosed()` sets it to `Lost` or `Won`
   (`ProcessPaymentWebhookHandler.cs`)
4. An event that matches no order is answered 503 while it is less than an hour old, so Stripe sends it
   again, and is acknowledged and logged after that (`ProcessPaymentWebhookHandler.cs`)

**Business Rules Applied:**
- Recording never moves the order status: a refunded or disputed order stays `Paid`, `Shipped` or
  `Delivered` until an administrator closes a paid one that was refunded in full (Section 3.6)
- An open or lost dispute, or a full refund, holds a `Paid` order: it can be neither shipped nor marked
  delivered. A won dispute releases the hold, and a partial refund holds nothing (`OrderRules.cs`)
- Recording is idempotent: a repeated event changes nothing, and a late `charge.dispute.created` does not
  reopen a closed dispute (`Order.Payment.cs`)
- Recording returns no stock and sends no email; closing the refunded order does both

**Implemented in:**
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.Payment.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Shared/Orders/Rules/OrderRules.cs`

---

### 3.20 Two-Factor Authentication

**Trigger:** A signed-in user turns a second sign-in factor on or off for their own account. It is
optional: no role is required to enroll ([ADR-116](../adr/116-identity-completions-opt-in.md)).

| Endpoint | Behavior |
|----------|----------|
| `GET /Auth/two-factor` | Whether the second factor is on for the account |
| `POST /Auth/two-factor/enrollment` | Generate a secret, store it protected, and return it with the `otpauth://` link an authenticator app scans. Refused when the factor is already on |
| `POST /Auth/two-factor/enrollment/confirm` | Verify a code from the app, turn the factor on, and return 10 single-use recovery codes, shown once and stored as SHA-256 hashes |
| `POST /Auth/two-factor/recovery-codes` | Verify a code and replace the whole set of recovery codes |
| `POST /Auth/two-factor/disable` | Verify a code, then remove the factor |

**Business Rules Applied:**
- Every endpoint is `[Authorize]`, acts on the caller's own account only, and every write is
  `[NonIdempotent]`
- Codes are time-based: 6 digits, a 30-second period, one period of clock drift accepted either way, and
  each code accepted once. A recovery code works in place of one and is spent by it
- Wrong codes count toward a lockout per account
- At sign-in an enrolled account must present a code (Section 3.2), and the access token then carries an
  `mfa` claim naming the method used

**Implemented in:**
- `Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/TwoFactorController.cs` (over the framework's `TwoFactorControllerBase`)
- `Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/TwoFactor/`

---

### 3.21 Password Change and Preferences

**Trigger:** A signed-in user changes their password, or picks a language or theme.

**Change password (`PUT /Auth/password`):**
1. Check the lockout for password changes on this account
2. Verify the current password; a wrong one counts as a failed attempt and answers **HTTP 401**
   (`Auth.InvalidCurrentPassword`)
3. Hash the new password (PBKDF2-HMAC-SHA512) and apply it through `User.ChangePassword`
4. Revoke every live refresh session on the account, the current one included, then persist

**Preferences (`GET` and `PUT /Auth/preferences`):** the culture and the theme are stored on the account,
so they follow it across devices. The culture must be a supported one and the theme `light` or `dark`; a
value the request leaves out keeps its stored setting.

**Implemented in:**
- `Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/AuthController.cs` (over the framework's `UserAccountAuthControllerBase`)
- `Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ChangePassword/ChangePasswordHandler.cs`
- `Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ChangePreferences/ChangePreferencesHandler.cs`
- `Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/GetPreferences/GetUserPreferencesHandler.cs`

---

### 3.22 Product Status

**Trigger:** An administrator decides whether the shop shows and sells a product.

| Status | Meaning |
|--------|---------|
| `Draft` | Being prepared. Every product starts here, so its variants, photos, prices and stock can be entered before a shopper sees it |
| `OnSale` | In the shop |
| `Withdrawn` | Taken out of the shop. Its variants, stock record, reviews and past orders stay, and it can go back on sale |

**Put on sale (`PUT /Products/{id}/put-on-sale`):** from `Draft` or `Withdrawn`; the product needs at least
one active variant (`Product.Status.NoVariants`), and one already on sale is refused
(`Product.Status.AlreadyOnSale`).

**Withdraw (`PUT /Products/{id}/withdraw`):** from `OnSale` only (`Product.Status.NotOnSale`). It raises the
`ProductWithdrawn` integration event with the product's active variants, and Sales takes them out of every
active cart (`ProductWithdrawnHandler.cs`). Deleting a product that is on sale raises it too, and removing
one variant takes that variant out of the carts (`RemovedVariantCartHandler.cs`).

Both need `catalog:products:manage` and `If-Match`, are `[Idempotent]`, and answer 204.

**What a shopper sees:** every anonymous product and category read returns, embeds and counts products on
sale only (`OnSaleProductsSpecification.cs`, `ShopCategoryQueryService.cs`), and any other product is a
404. The rule does not depend on the caller, because those answers are output-cached and shared. The
variant lookup still names a withdrawn product's variants, marked as not on sale, so an old order can show
what was bought; it leaves drafts out.

**What staff read:** `/Products/manage` (`catalog:products:manage`) and `/Categories/manage`
(`catalog:categories:manage`) offer the same list, page, lookup and by-id reads over every product, and are
never output-cached. The two CSV exports are complete too.

**What can be bought:** Catalog prices only variants of products on sale, and the add to cart, the quote and
both checkouts all ask it for the price, so none of them accepts anything else.

**Implemented in:**
- `Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/Product.Lifecycle.cs`
- `Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ProductAttributesController.cs`
- `Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/Management/ProductManagementController.cs`
- `Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/Management/CategoryManagementController.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/ShoppingCarts/IntegrationEventHandlers/UnsellableCartLines.cs`

---

### 3.23 Stock History, Low Stock and Availability

**Trigger:** Stock moves: an administrator changes a quantity, an order is placed, or a cancelled order
returns its items.

**History:** each change writes one permanent Stock Movement (Section 2.14).

| Change | Kind | Reason |
|--------|------|--------|
| A stock record is created or restored | `Opening` | None |
| Increase (`PUT /InventoryItems/{id}/increaseinventory`) | `GoodsReceived` | Optional |
| Decrease, set, bulk set | `Correction` | Required; a bulk set gives one reason for the batch |
| Checkout, guest checkout | `Sale` | None; it names the order |
| A cancelled order | `OrderCancelled` | None; it names the order |

Setting a quantity to what it already is records nothing. `GET /InventoryItems/{id}/movements` returns the
history, newest first, 20 a page by default and 100 at most.

**Low stock:** `PUT /InventoryItems/{id}/lowstocklevel` (`[Idempotent]`, mandatory `If-Match`) sets or clears
the level. An item at or below its level shows as low, can be filtered on, and is reported to staff once
(Section 3.24).

**Availability in the shop:** Sales tells Catalog whether a variant can be bought, never how many are left.
1. When a change crosses zero in either direction, or a record is created or restored,
   `StockAvailabilityAnnouncer` schedules the `Sales.PublishStockAvailability` internal command together
   with the change. A failure to schedule is logged and does not fail the change
2. The command publishes `StockAvailabilityChanged` with the current state and a version per variant
3. Catalog's `StockAvailabilityChangedHandler` stores the answer on the variant when the version is newer
   than the one it holds, and evicts the product and category caches when something visible changed
4. The daily `stock-availability-publish` job (07:00 UTC) publishes every variant, 200 to an event, which
   repairs anything missed

The flag only guides the shopper. The atomic decrement at checkout decides (Section 3.4).

**Implemented in:**
- `Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/StockMovementsController.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Inventory/UseCases/LowStock/SetLowStockLevelApplier.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Inventory/Availability/StockAvailabilityPublisher.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Inventory/InventoryAllocationService.cs`
- `Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/IntegrationEventHandlers/StockAvailabilityChangedHandler.cs`

---

### 3.24 Staff Alerts

**Trigger:** The `staff-alerts` scheduled job, every hour on the hour.

- **Orders waiting to ship:** paid orders that have waited `StaffAlerts:UnshippedWorkingDays` (2, from 1 to
  60) working days since they were paid. An order held by a dispute or a full refund is left out until the
  hold ends. Each order is reported once
- **Low stock:** items at or below their low-stock level. Each shortage is reported once: the item is
  reported again after its stock went above the level, or after the level changed

**Business Rules Applied:**
- A working day is Monday to Friday in the store's time zone (`Store:TimeZoneId`, `America/New_York`). There
  is no holiday calendar, so a public holiday counts as a working day (`WorkingTime.cs`)
- Each kind sends at most one plain-text email per run, listing everything found with a link to each staff
  page. It names order numbers and products, never a customer
- The email goes out first and the rows are marked after it, so a failure in between can repeat an email
  but never lose one
- `StaffAlerts:Enabled` is off by default; `infra/main.bicep` turns it on in production and names the
  recipient, the same address the operations alerts use. Enabled with no recipient, the job logs a warning
  and sends nothing

**Implemented in:**
- `Source/Modules/Sales/MMCA.Store.Sales.Application/StaffAlerts/StaffAlertsJob.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/StaffAlerts/OverdueOrderAlert.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/StaffAlerts/LowStockAlert.cs`

---

### 3.25 Orders to Pack, Order Filters and Sales Figures

**Orders to pack (`GET /Orders/to-pack`, `sales:orders:manage`):** the orders that can ship (`Paid`, not
refunded in full, no open or lost dispute), the oldest payment first, 25 a page by default and 100 at most.
Each carries the order number, when it was paid, the customer name, the unit count, the shipping address and
the lines with product name, SKU and quantity.

**Order filters:** the staff order list filters by status, by customer name (the name frozen on the order)
and by the first and last day the order was placed. The days are `yyyy-MM-dd` days in the store's time zone
(`Order.PlacedDate.Invalid` otherwise, `OrderPlacedDayFilters.cs`), and the CSV export accepts the same
filters.

**Sales figures (`GET /Orders/sales-figures`, and `/export` for CSV, `sales:reports:view`):**
- The period is two days in the store's time zone, both included: the last 30 days when none is given, 366
  days at most
- An order counts on the day it was paid, while it is `Paid`, `Shipped` or `Delivered` and was not refunded
  in full
- By day: orders and money taken, which is the order total (shipping and tax included) less what was
  refunded, taken off the day the order was paid. Every day of the period is listed
- By product variant: units and money at the price charged, before shipping, tax and partial refunds, so
  these amounts do not add up to the money taken
- Sales in more than one currency are refused (`Order.SalesFigures.MixedCurrencies`, 409)
- The figures carry product names and amounts, never a customer

**Implemented in:**
- `Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/Reports/OrdersToPackController.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/Reports/SalesFiguresController.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/OrdersToPack/GetOrdersToPackHandler.cs`
- `Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/SalesFigures/GetSalesFiguresHandler.cs`

---

## 4. Order Status State Machine

```
                  InitiatePayment                     MarkAsPaid
 PendingPayment ------------------> PaymentInitiated -------------> Paid -----Ship-----> Shipped
       |                              |          ^                   |                     |
       |         MarkAsPaymentFailed  |          | InitiatePayment   | MarkAsDelivered     | MarkAsDelivered
       |                              v          | (retry)           | (no carrier leg)    |
       |                          PaymentFailed -+                   v                     |
       |                              |                          Delivered <---------------+
       |  MarkAsCancelled             |  MarkAsCancelled
       +-----------------> Cancelled <+  (PaymentInitiated cancels the same way)
                               ^
                               +--- CancelRefunded (admin), from Paid, once refunded in full

 MarkAsPaidManually (admin) reaches Paid from PendingPayment, PaymentInitiated or PaymentFailed.
 MarkAsPaid (webhook, verify-payment, reconciliation sweep, a resumed checkout or a manual override
 that finds the session paid) reaches Paid from PaymentInitiated only.
 UpdateShipment is a self-transition on Shipped: it replaces the recorded shipment and
 re-raises OrderShipped without moving the status.
```

**Cancellable States:** PendingPayment, PaymentInitiated, PaymentFailed. `Shipped` is deliberately NOT
cancellable: the goods and the money have both already moved. A `Paid` order can be closed by an
administrator only after a full refund (`Order.CancelRefunded`, Section 3.6).
**Shippable States:** Paid (only), unless a dispute or a full refund holds the order (Section 3.19)
**Shipment-correctable States:** Shipped (only)
**Deliverable States:** Paid, Shipped. The carrier leg is optional: a fulfilment with no tracking to
record still goes Paid -> Delivered directly, which is why Paid keeps both of those edges. The dispute
and refund hold applies to that direct edge, not to Shipped -> Delivered.
**Manual Payment States:** PendingPayment, PaymentInitiated, PaymentFailed
**Payment-initiating States:** PendingPayment, PaymentFailed (a `PaymentInitiated` order resumes its existing session instead)
**Payment-failure States:** PaymentInitiated (only)
**Terminal States:** Cancelled, Delivered

The Cancelled edges are taken by a customer or admin cancel (Section 3.6), by the order's own payment
deadline (Section 3.17, from `PendingPayment` or `PaymentFailed`), by the reconciliation sweep
(Section 3.9, from those two states, and from `PaymentInitiated` past the 240-minute hold) and by an
administrator closing a refunded order; all four land in the same `OrderCancelled` compensation. Each state is its own
`IOrderState` class under `Sales.Domain/Orders/States/`, selected from the order's `Status`.

The `OrderStatus` numeric values are persisted and travel on the `user_sales_export` gRPC contract, so
members are only ever appended: `Shipped` is last in the enum even though it sits mid-lifecycle.

---

## 5. Business Rules

### 5.1 Product & Catalog Rules

| Rule | Description | Location |
|------|-------------|----------|
| Category name required | Category names cannot be empty or whitespace | `CategoryInvariants.cs` |
| Category name max length | Max 255 characters | `CategoryInvariants.cs` |
| Category name uniqueness | Category names must be unique among categories that are not deleted (database-enforced) | `CategoryConfiguration.cs` |
| Category delete guards | A category with products assigned (`Category.HasProducts`) or with child categories (`Category.HasChildCategories`) cannot be deleted; the operator decides where a subtree goes rather than it being reparented | `Category.cs`, `CategoryInvariants.cs` |
| No parent cycles | Assigning a category to itself or to one of its descendants is refused (`Category.CircularReference`): the handler walks the ancestor chain of the proposed parent, and refuses a chain of 32 or more the same way; an unknown parent is a 404 | `CategoryInvariants.cs`, `CategoryAssignParentUpdateHandler.cs` |
| Image limit | A product holds at most 10 images, each a JPEG, PNG, GIF or WebP file of at most 5 MB | `ProductImageInvariants.cs` |
| Image reorder is complete | A reorder lists every active image exactly once: a missing or extra one is `ProductImage.Reorder.CountMismatch`, a repeated one `ProductImage.Reorder.Duplicate`, an unknown one a 404 | `ReorderProductImagesCommandValidator.cs`, `Product.cs` |
| Product name required | Product names cannot be empty or whitespace | `ProductInvariants.cs` |
| Product name max length | Max 100 characters | `ProductInvariants.cs` |
| Description max length | Max 4,000 characters | `ProductInvariants.cs` |
| Brand not whitespace | If a brand is provided, it cannot be only whitespace | `ProductInvariants.cs` |
| Brand max length | Max 100 characters | `ProductInvariants.cs` |
| Price must be non-negative | Product variant prices must have Amount >= 0 | `ProductInvariants.cs` |
| Price fits its currency | A price cannot carry more decimals than its currency has (`Product.Price.ExcessScale`) | `ProductInvariants.cs` |
| SKU max length | Max 50 characters | `ProductInvariants.cs` |
| SKU global uniqueness | SKUs must be globally unique across all product variants that are not deleted (`Product.Sku.NotUnique`), checked when a variant is added and when its SKU changes; a SKU is trimmed and a blank one is stored as null, which any number of variants may carry | `AddVariantHandler.cs`, `ChangeVariantSkuHandler.cs`, `ProductVariantConfiguration.cs` |
| Review rating range | A review rating must be between 1 and 5 stars | `ProductReviewInvariants.cs` |
| Review title max length | Max 120 characters (optional field) | `ProductReviewInvariants.cs` |
| Review body max length | Max 2,000 characters (optional field) | `ProductReviewInvariants.cs` |
| Reviewer name max length | Max 201 characters; frozen at submission from the caller's token and never revisable | `ProductReviewInvariants.cs`, `ProductReview.cs` |
| Verified purchase required | Only a customer holding a `VerifiedPurchase` for the product may review it (`Review.NotVerifiedPurchase`) | `SubmitReviewHandler.cs` |
| One review per customer and product | A second review of the same product by the same customer is refused (`Review.AlreadyReviewed`) rather than hitting the unique index | `SubmitReviewHandler.cs`, `ProductReviewConfiguration.cs` |
| Entitlement is per product, not per variant | Delivered lines naming several variants of one product mint a single entitlement row; a product deleted by then mints none | `OrderFulfilledHandler.cs` |
| Rating summary is derived | `Product.RatingSummary` is recomputed (AVG/COUNT) over published, non-deleted reviews on every review change, never adjusted incrementally | `ProductReviewChangedHandler.cs` |
| Hidden reviews do not count | A hidden review leaves the storefront and drops out of the product's rating summary | `PublishedReviewsSpecification.cs` |
| Review erasure keeps the rating | Anonymizing a review clears the name, title and body and retains the star rating | `ProductReview.Anonymize()` |
| Discount percentage range | A percentage discount must be greater than 0 and less than 100 | `VariantDiscount.cs` |
| Special price is positive | A special price amount must be greater than 0 | `VariantDiscount.cs` |
| Special price currency matches | A special price must be quoted in the same currency as the list price, with no more decimals than that currency has (`VariantDiscount.SpecialPriceExcessScale`) | `VariantDiscount.cs` |
| Special price below list price | A special price must sit strictly below the variant's list price | `VariantDiscount.cs`, `ProductVariant.SetDiscount()` |
| Discount window ordered | When both bounds are given, the end must be after the start; the start is inclusive and the end exclusive, and a null bound leaves that side open | `VariantDiscount.cs` |
| Discount label max length | Max 50 characters (optional, trimmed at construction) | `VariantDiscount.cs` |
| Effective price stays positive | Applying a discount must leave an amount greater than zero, so a zero-priced variant cannot carry one | `VariantDiscount.cs` |
| Percentage rounding | A percentage result is rounded to the currency's minor units (two decimals for USD), away from zero | `VariantDiscount.ApplyTo()` |
| Price change re-validates the discount | Changing a discounted variant's list price fails when a stored discount that has not ended no longer resolves against the new price; the admin clears the discount first | `ProductVariant.cs` |
| Product-wide discount is all or nothing | A discount applied across a product is validated against every active variant before any variant is touched | `Product.SetDiscountOnAllVariants()` |
| Product-wide discount needs a variant | A product with no active variant to discount is refused (`Product.NoActiveVariants`, a 400) rather than silently succeeding on an empty set | `ProductInvariants.cs`, `Product.SetDiscountOnAllVariants()` |
| Only products on sale are sold | The shop lists and prices only products whose status is `OnSale`; a draft or withdrawn product is a 404 to a shopper | `OnSaleProductsSpecification.cs`, `ProductStatus.cs` |
| Putting on sale needs a variant | A product with no active variant cannot go on sale (`Product.Status.NoVariants`), and only a product on sale can be withdrawn (`Product.Status.NotOnSale`) | `ProductInvariants.cs`, `Product.Lifecycle.cs` |
| Availability never goes back | A stock report not newer than the one a variant holds is ignored | `StockAvailabilityChangedHandler.cs` |
| Discounting is a separate permission | Setting or clearing a discount requires `catalog:pricing:manage`, not the broader variant-management permission | `CatalogPermissions.cs`, `ProductVariantsController.cs` |

### 5.2 Shopping Cart Rules

| Rule | Description | Location |
|------|-------------|----------|
| Cart must be active | Items can only be added/removed/changed when cart is Active | `ShoppingCartInvariants.cs` |
| Positive quantity | Item quantities must be greater than zero | `ShoppingCartInvariants.cs` |
| Non-empty for checkout | Cart must contain at least one item to check out | `ShoppingCartInvariants.cs` |
| Maximum quantity per line | A cart line holds at most 10 units (`Sales:MaxQuantityPerLine`, `ShoppingCartItem.Quantity.TooMany`), checked on add, on a quantity change and at checkout | `CustomerOrderLimitsSettings.cs`, `AddItemCommandValidator.cs`, `ChangeItemQuantityCommandValidator.cs`, `CheckOutCommandValidator.cs` |
| Open order limit | A customer with 3 open unpaid orders cannot check out another one (`Checkout.OpenOrders.TooMany`) | `CustomerOrderLimitsSettings.cs`, `CheckOutCommandValidator.cs` |
| Variant must be on sale | Product variant must exist in the catalog, and its product must be on sale, before adding to cart (`ShoppingCart.InvalidProductVariant`) | `AddItemHandler.cs` |
| Unsellable lines leave the cart | A withdrawn or deleted product's variants, and a removed variant, are taken out of every active cart | `ProductWithdrawnHandler.cs`, `RemovedVariantCartHandler.cs` |
| Duplicate merging | Adding a variant already in cart increases its quantity | `ShoppingCart.cs` |
| Checkout empties the cart | Checking out soft-deletes the cart's lines, because they have become the order | `ShoppingCart.cs` |
| Reactivation on add | Adding items to a checked-out cart reactivates it, clearing any line still there | `AddItemHandler.cs`, `ShoppingCart.cs` |

### 5.3 Order Rules

| Rule | Description | Location |
|------|-------------|----------|
| Orders via checkout only | Orders can only be created through the shopping cart checkout or the guest checkout | `CheckOutHandler.cs`, `GuestCheckOutHandler.cs` |
| Guest order identity | A guest order needs the guest's name (`Order.GuestName.Required`) and a valid contact email of at most 100 characters (`Order.ContactEmail.Invalid`); the access token is exactly 43 characters (32 bytes, base64url) and only its 64-character hex SHA-256 hash is stored | `OrderInvariants.cs` |
| Contact phone length | The optional checkout phone is at most 30 characters | `OrderInvariants.cs` |
| Guest access by token only | Outside the administration pages, reading, paying for, cancelling or claiming a guest order requires its access token, compared in constant time; a wrong token answers the same 404 as an order that does not exist (a malformed claim is a 400, a claim by an account with no customer profile a 403, a cancel without `If-Match` a 428) | `Order.GuestAccess.cs`, `GetGuestOrderHandler.cs`, `ClaimGuestOrderHandler.cs`, `GuestOrdersController.cs` |
| Claim only a guest order | Only a guest order can be claimed into an account (`Order.Claim.NotAGuestOrder`), and only by an account whose email is the order's contact email; claiming clears the token hash | `Order.GuestAccess.cs`, `ClaimGuestOrderHandler.cs` |
| A link request reveals nothing | Asking for a new guest order link answers the same success whether or not the number and email matched and even when the address has used up its emails for the hour, and the link goes only to the address already on the order | `RequestGuestOrderLinkHandler.cs`, `SendGuestOrderLinkInternalCommandHandler.cs` |
| A new link retires the old | Replacing a guest order's token keeps only the new hash, so every earlier link stops opening the order; only an unclaimed guest order has a token to replace (`Order.GuestAccessToken.NotAGuestOrder`) | `Order.GuestAccess.cs` |
| Guest order limits | A guest order line holds at most 10 units (`Checkout:GuestMaxQuantityPerLine`), one contact email has at most 3 open unpaid orders (`Checkout:GuestMaxOpenUnpaidOrdersPerEmail`, `Order.GuestOpenOrders.TooMany`, counted again inside the placing transaction), and one recipient gets at most 3 order-received and link emails an hour, counted together (`Checkout:GuestOrderMailsPerRecipientPerHour`) | `CheckoutRedirectSettings.cs`, `PlacedOrderFinalizer.cs` |
| Charges before payment | Shipping and tax can only be applied while the order is `PendingPayment` with no payment session (`Order.Charges.PaymentStarted`); neither charge can be negative | `Order.Checkout.cs`, `OrderInvariants.cs` |
| Total is the sum of its parts | `Total = Subtotal + ShippingCost + TaxAmount`, and a payment session whose subtotal, shipping and tax do not add up to the total is refused (`Payment.Stripe.ChargesDoNotAddUp`) | `Order.Checkout.cs`, `StripePaymentService.cs` |
| Bag unchanged since the quote | Checkout refuses an order whose subtotal differs from the quote it was charged from (`Order.Charges.BagChanged`, 409) | `OrderQuoteApplier.cs` |
| Chargeable total | A total below the payment provider's minimum (`Stripe:MinimumChargeAmount`, 0.50) is refused before anything is written (`Order.Total.BelowMinimumCharge`) | `OrderPlacement.cs`, `StripeSettings.cs` |
| Payment matches the order | An order is marked paid from provider data only when the session is paid and its amount and currency match the order total | `PaymentProof.cs` |
| Shipping label needs an address | A label attaches once, and only to an order with a shipping address | `Order.Checkout.cs` |
| Non-empty order | Orders must contain at least one order line | `OrderInvariants.cs` |
| Positive line quantity | Order line quantities must be greater than zero | `OrderInvariants.cs` |
| Non-negative line price | Order line unit prices cannot be negative | `OrderInvariants.cs` |
| List price not below unit price | An order line's frozen list price cannot be negative and cannot sit below the price actually charged | `OrderInvariants.cs` |
| List price currency matches | The frozen list price must be quoted in the same currency as the unit price | `OrderInvariants.cs` |
| Promotion label max length | Max 50 characters, the same bound the Catalog discount label carries; null means no promotion was in force | `OrderInvariants.cs` |
| Cancellation restriction | Only PendingPayment, PaymentInitiated, or PaymentFailed orders can be cancelled by a customer, a guest, an administrator or the payment deadline | `States/*State.cs` (`CanMarkAsCancelled`) |
| Closing a refunded order | An administrator can cancel a Paid order only once its payment was refunded in full (`Order.CancelRefunded.NotPaid`, `Order.CancelRefunded.NotFullyRefunded`) | `Order.Cancellation.cs` |
| Open orders keep their delivery details | Erasing an account or a guest's orders is refused while a payment is in progress or a paid order still has to ship | `DeliveryDetailsNeededSpecification.cs`, `CustomerOpenOrderService.cs`, `AnonymizeGuestOrdersHandler.cs` |
| Payment initiation restriction | Payment can only be initiated from PendingPayment or PaymentFailed states | `PendingPaymentState.cs`, `PaymentFailedState.cs` |
| Payment confirmation restriction | Only PaymentInitiated orders can be marked as paid from provider data (webhook, verify-payment, reconciliation) | `PaymentInitiatedState.cs` |
| Manual payment restriction | Manual payment allowed from PendingPayment, PaymentInitiated, or PaymentFailed | `States/*State.cs` (`CanMarkAsPaidManually`) |
| Delivery restriction | Only Paid or Shipped orders can be marked as delivered | `PaidState.cs`, `ShippedState.cs` |
| Shipping restriction | Only Paid orders can ship; a Shipped order re-shipping would silently replace a tracking number the customer was already told | `PaidState.cs`, `ShippedState.cs` |
| Shipment correction restriction | Only a Shipped order's shipment can be corrected: there is nothing to correct before it ships, and after delivery the record is history | `IOrderState.cs`, `DeliveredState.cs` |
| Shipped is not cancellable | Every cancellation is refused from Shipped, a full refund included | `ShippedState.cs` |
| Shipment replaces whole | A correction replaces the entire `Shipment` value object rather than patching a field, and re-raises `OrderShipped` so the customer is re-notified | `Order.UpdateShipment()` |
| Tracking number required | A shipment must carry a tracking number, max 100 characters | `Shipment.cs` (`ShipmentInvariants`) |
| Estimated delivery not before shipping | The estimated delivery date cannot fall before the day the parcel shipped (same-day is allowed) | `Shipment.cs` (`ShipmentInvariants`) |
| Tracking URL only for `Other` | A caller-supplied absolute https tracking URL (max 500) is accepted only for carrier `Other`; every known carrier's link is computed from its template | `Shipment.cs` (`ShipmentInvariants`), `Carrier.cs` (`CarrierTrackingUrls`) |
| A refund or dispute holds fulfilment | A `Paid` order with an open or lost card dispute (`Order.Fulfilment.Disputed`) or a full refund (`Order.Fulfilment.Refunded`) can be neither shipped nor marked delivered; a `Shipped` order can still be marked delivered | `Order.Fulfilment.cs`, `OrderRules.cs` |
| Refunds and disputes are recorded, not acted on | The refunded total reported by the payment provider never decreases and must be in the order's currency (`Order.Refund.Invalid`); neither a refund nor a dispute changes the order status by itself | `Order.Payment.cs` |
| Delivery date recorded | `Order.FulfilledPublishedOn` is stamped with the delivery date on every delivered order, guest orders included | `Order.Fulfilment.cs` |
| Inventory restoration | Cancelling an order restores all order line quantities to inventory, once, after the cancellation commits | `OrderCancelledSagaHandler.cs`, `InventoryAllocationService.cs` |
| Unpaid orders expire | An order still `PendingPayment` or `PaymentFailed` when its window (30 minutes from `PaymentWindowStartedOn`) closes is cancelled and its stock returned | `Order.Cancellation.cs`, `UnpaidOrderExpirySettings.cs` |
| Stock hold has a ceiling | Paying can hold an order's stock for at most 240 minutes in all; after that no new payment session opens (`Order.PaymentHold.Expired`) | `Order.Checkout.cs`, `UnpaidOrderExpirySettings.cs` |
| Fulfilment notice for accounts only | `OrderFulfilled` is raised only for an order that belongs to a customer: at delivery, or when an already delivered guest order is claimed | `Order.Fulfilment.cs`, `Order.GuestAccess.cs` |
| Price snapshot | Order lines capture the effective price, the list price it was struck from and the promotion label at checkout time, not the current catalog price | `CheckOutDomainService.cs`, `OrderLinePricing.cs` |
| Savings are derived | `OrderLine.Savings` and `Order.TotalSavings` are computed from the frozen pair on every read and never stored, so no column can disagree with the prices it restates | `OrderLine.cs`, `Order.cs` |

### 5.4 Inventory Rules

| Rule | Description | Location |
|------|-------------|----------|
| Non-negative stock | Available quantity can never go below zero | `InventoryItemInvariants.cs` |
| Positive adjustment | Increase/decrease amounts must be positive | `InventoryItemInvariants.cs` |
| Sufficient stock | Decreasing inventory requires sufficient available quantity | `InventoryItemInvariants.cs` |
| Variant must exist | Inventory can only be created or adjusted for existing product variants (`Inventory.InvalidProductVariant`), checked across the module boundary | `InventoryProductVariantGuard.cs`, `BulkSetInventoryHandler.cs` |
| Bulk set bounds | A bulk set carries 1 to 500 items with no duplicate variant and no negative quantity | `BulkSetInventoryRequestValidator.cs` |
| Bulk set updates existing rows | Each item carries the row version it was read with (`Inventory.BulkSet.Items.RowVersionRequired`), and a variant with no inventory row is a 404 | `BulkSetInventoryRequestValidator.cs`, `BulkSetInventoryHandler.cs` |
| Every change is recorded | A change of quantity writes one permanent stock movement; it cannot be deleted (`StockMovement.Permanent`) | `StockMovement.cs`, `InventoryItem.cs`, `InventoryAllocationService.cs` |
| A correction needs a reason | A decrease, a set and a bulk set carry a reason of at most 200 characters (`StockMovement.Reason.Required`, `StockMovement.Reason.TooLong`) | `StockMovementInvariants.cs` |
| Low-stock level | Zero or more (`Inventory.LowStockLevel.Negative`), or none | `InventoryItemInvariants.cs` |
| Seed never resets live stock | Startup seeding lifts only a row still at zero; any other count is live stock, and a deleted row is left alone | `SalesModuleDbSeeder.cs` |

### 5.5 Identity & Authentication Rules

| Rule | Description | Location |
|------|-------------|----------|
| Unique email (User) | User emails must be unique among accounts that are not deleted | `UserConfiguration.cs` |
| Unique email (Customer) | Customer emails must be unique among customers that are not deleted | `CustomerConfiguration.cs` |
| Valid role | User roles must be either "Admin" or "Customer" (case-insensitive, `User.Role.Invalid`) | `UserInvariants.cs`, `UserRole.cs` |
| Exactly one role | An administrator role change names exactly one role (`User.Role.ExactlyOne`) | `UserAdministrationService.cs` |
| Deactivated accounts refused | Login and token refresh refuse an inactive account (`Auth.UserDeactivated`) | `AuthenticationService.cs` |
| Locks and credential changes end sessions | Locking an account, changing the password and resetting it revoke every live refresh session; a lock also refuses the access tokens already issued. A role change ends no session | `UserAdministrationServiceBase.cs`, `ResetPasswordHandlerBase.cs` |
| Administrators cannot act on themselves | An administrator cannot lock or change the role of their own account, nor act on or grant a role that carries a permission they do not hold | `UserAdministrationServiceBase.cs`, `UserAdministrationRules.cs` |
| Last administrator stays | The last active Admin account cannot be erased (`User.LastAdmin`) | `DeleteUserHandler.cs` |
| Open orders block erasure | An account with a payment in progress or a paid order still to ship cannot be erased (`User.OpenOrder`), nor can one whose orders could not be checked (`User.OrdersNotChecked`) | `DeleteUserHandler.cs` |
| Sign-in throttling | 5 failed attempts from one network (50 for the account overall) lock sign-in for a time that grows to at most 300 seconds, and one IP address can register 10 accounts an hour | `LoginProtectionSettings.cs` |
| Two-factor codes | An account with two-factor authentication on needs a current code or an unused recovery code to sign in, and each code works once (Section 3.20) | `TwoFactorAuthenticator.cs`, `UserInvariants.cs` |
| Lock and unlock are state setters | Locking a locked account succeeds, saves nothing, and repeats the marker and the session revocation; unlocking an active one (`User.AlreadyActive`) is a 409 | `UserAdministrationServiceBase.cs`, `User.cs` |
| Email confirmation is recorded, not enforced | `RequireConfirmedEmail` is false, so an unconfirmed account signs in | `User.cs`, `EmailConfirmationSettings.cs` |
| Registration never auto-links an existing profile | A Customer that already holds the registering address is left unlinked until an administrator links it | `UserRegisteredHandler.cs`, `LinkUserCustomerHandler.cs` |
| Access token expiry | Access tokens expire after 15 minutes (configurable) | `JwtSettings.cs` |
| Refresh token expiry | Refresh tokens expire after 7 days (configurable); each device holds its own rotating session, at most 10 per account | `JwtSettings.cs` |
| Auto customer creation | Registering as a Customer automatically creates a linked Customer entity | `UserRegisteredHandler.cs` |
| Admin no customer | Admin users do not get an associated Customer record | `UserRegisteredHandler.cs` |
| Name required | Customer first name and last name cannot be empty or whitespace | `CustomerInvariants.cs` |
| Email required | Customer email cannot be empty or whitespace | `CustomerInvariants.cs` |
| Address line 1 required | If address is provided, AddressLine1 is required | `AddressInvariants.cs` |
| Reset request anti-enumeration | `POST /Auth/forgot-password` only schedules the `Identity.ForgotPassword` internal command and answers 202: whether the address is unknown or throttled, or the email could not be sent, is found out later by the command and logged server-side. A malformed address returns 400 | `ForgotPasswordHandlerBase.cs`, `ForgotPasswordRequestValidator` |
| Reset token strength | 256-bit Base64Url token, single-use, SHA-256 hashed at rest, compared in constant time, one active token per address (a new request overwrites the old) | `PasswordResetTokenService` |
| Reset token expiry | Tokens expire after `PasswordReset:TokenLifetimeMinutes` (default 30) | `PasswordResetSettings` |
| Reset attempt cap | The token record is discarded after `PasswordReset:MaxValidationAttempts` wrong guesses (default 5); a wrong guess is rewritten with the remaining lifetime, never a fresh one | `PasswordResetTokenService` |
| Reset request throttle | Maximum `PasswordReset:MaxRequestsPerEmail` requests per address per `RequestWindowMinutes` (default 3 per hour); over-limit still answers 202 and sends nothing | `PasswordResetTokenService` |
| Reset clears lockout | A successful reset clears the account-wide failed sign-in counters and the reset-request counter; a lockout of one network expires by itself | `ResetPasswordHandlerBase.cs`, `PasswordResetTokenService.cs` |
| Reset password strength | The new password goes through the same strength rules as registration, so a reset cannot bypass the complexity policy | `ResetPasswordRequestValidator` |

---

## 6. Use Cases

### Customer-Facing

| Use Case | Actor | Description |
|----------|-------|-------------|
| Register | Anonymous | Create a new customer account with email and password |
| Login | Anonymous | Authenticate with email and password to receive JWT tokens |
| Refresh session | Any authenticated | Obtain new tokens using a valid refresh token (rotated on every use) |
| Sign out | Any authenticated | End the current session (`POST /Auth/revoke/current`), or every session of the account (`POST /Auth/revoke`) |
| Manage devices | Any authenticated | List the signed-in devices (refresh sessions) and sign one out |
| Manage two-factor authentication | Any authenticated | Set up an authenticator app, get recovery codes, replace them, or turn the second factor off |
| Confirm email | Anonymous | Redeem the confirmation link sent at registration, or ask for a fresh one |
| Request password reset | Anonymous | Ask for a reset link by email; always accepted for a well-formed address |
| Reset password | Anonymous | Set a new password by redeeming the single-use token from the reset email |
| Visit the storefront home | Anonymous | Hero, category tiles, a Best Sellers row and the store information pages |
| Browse catalog | Anonymous | View categories, products, and product variants with pricing; search name and description, filter by category or to what is on sale now, sort by name, newest, price or rating |
| View product detail | Anonymous | See product details, variants, pricing, and add to cart |
| Add item to cart | Anonymous or Customer | Add a product variant with quantity to the bag: a signed-out shopper's bag lives on the device, a customer's in the server cart |
| See what the bag costs | Anonymous or Customer | Subtotal, shipping, the amount still needed for free shipping and, once an address is entered, sales tax (`POST /Orders/quote`) |
| See what can be bought | Anonymous or Customer | Which products and sizes are out of stock in the shop, and which bag lines are short or no longer sold, before paying |
| Change cart item quantity | Customer | Update the quantity of an item already in cart (+/- controls) |
| Remove item from cart | Customer | Remove a product variant from shopping cart, with an Undo that puts it back |
| Clear cart | Customer | Remove all items from shopping cart, after a confirmation |
| Checkout | Customer | Confirm the shipping address on `/checkout` and convert the shopping cart into an order (reserves inventory); the order bills to where it ships |
| Guest checkout | Anonymous | Place an order from the device bag with a name, an email and the shipping address; receive a private order link |
| View guest order | Anonymous (access token) | Open the order from its private link: items, addresses, status, tracking and totals; pay for it |
| Claim guest order | Customer | Create an account from the guest order page, or sign in to one with the same email, and move the order into it |
| Cancel guest order | Anonymous (access token) | Cancel an unpaid guest order from its private link, after a confirmation (restores inventory) |
| Find my order | Anonymous | Ask for a new private link to a guest order by order number and checkout email; the link is emailed to the order's own address and replaces the old one |
| Initiate payment | Customer or guest | Start (or resume) the Stripe checkout session for a pending order |
| Resume an abandoned payment | Customer | Pick an order left in `PendingPayment` or `PaymentInitiated` back up after backing out of Stripe Checkout |
| View my orders | Customer | List all orders belonging to the authenticated customer as order cards (order number, status, date placed, item count, total); reached from the nav menu or the profile page's "My orders" link |
| View order detail | Customer | See order status, lines, payment information, and the carrier/tracking details once the order ships. A discounted line shows the struck list price and the promotion label, and the order shows a "you saved" total |
| Read product reviews | Anonymous | See a product's star rating and the published reviews of it |
| Write a product review | Customer | Rate and review a product from a delivered order (one review per product) |
| Revise a review | Customer | Change the rating or wording of their own review |
| Withdraw a review | Customer | Remove their own review |
| Cancel order | Customer | Cancel a pending/initiated/failed order after a confirmation (restores inventory, emails a cancellation notice) |
| Update profile | Customer | Change name, address (the state picked from the US postal regions), or password via profile page (email change is not offered in the UI) |
| Change password | Any signed-in user | Update account password via profile page, also when the account has no customer profile |
| Change preferences | Any authenticated | Persist the UI culture and theme to the account |
| Export my data | Account owner | Download the personal data held for the account as JSON |
| Erase my account | Account owner | Delete the account and anonymize its personal data, once no paid order waits to ship and no payment is in progress |

### Administrator-Facing

| Use Case | Actor | Description |
|----------|-------|-------------|
| Manage categories | Admin | Create, rename, assign parent, delete categories |
| Manage products | Admin | Create (as a draft), rename, update description/brand/category of products |
| Put a product on sale, withdraw it | Admin | Decide when shoppers see and can buy a product (Section 3.22) |
| Manage product variants | Admin | Add/remove variants, change SKU and list price (the list price is what the variant editor edits; promotional pricing is a separate use case) |
| Manage discounts | Pricing manager (`catalog:pricing:manage`) | Set or clear promotional pricing on one variant (a percentage off or a special price, with an optional window and label), or apply one discount across every active variant of a product in a single all-or-nothing write |
| Manage inventory | Admin | Increase, decrease, or set stock levels per variant, with the reason for each correction |
| Read the stock history | Admin | See every change of an item's stock: what, why, when, by whom, and the order behind it |
| Watch low stock | Admin | Set a low-stock level per item, list the low items, and get an email when an item reaches its level |
| Get told about late orders | Staff | Receive an email about paid orders that have waited too many working days to ship |
| Pack orders | Admin | Work through the paid orders that can ship, oldest payment first, with their lines and address |
| See the sales figures | Holder of `sales:reports:view` | Orders, units and money for a period, by day and by product, on the page or as CSV |
| Close a refunded order | Admin | Cancel a paid order that was refunded in full at Stripe: the stock returns and the customer is emailed |
| Settle a payment that needs review | Admin | Act on the alert for a payment the store could not match to its order, at Stripe |
| Mark order as paid | Admin | Manually override payment for an order |
| See refunds and disputes | Admin | See on the order that its payment was refunded in part or in full, or is disputed, and why shipping is held (Section 3.19) |
| Ship order | Admin | Record the carrier, tracking number and estimated delivery on a paid order; the customer is emailed the tracking link |
| Correct tracking details | Admin | Replace the shipment recorded on a shipped order and re-notify the customer |
| Mark order as delivered | Admin | Confirm order has been delivered (from Paid or Shipped) |
| Moderate reviews | Moderator (`catalog:reviews:moderate`) | Browse every review whatever its status, hide one, restore a hidden one |
| View all orders | Admin | View orders across all customers, filtered by status, customer name and the days they were placed, with pagination |
| Cancel order | Admin | Cancel any cancellable order |
| View all shopping carts | Admin | Browse customer shopping carts with status |
| View cart details | Admin | See cart contents, manage items, check out on the customer's behalf (no addresses, no shipping label) |
| Manage customers | Admin | Create, view, edit, delete and export customer profiles |
| Manage users | Admin (`users:manage`) | Browse accounts, lock (deactivate) and unlock (reactivate) one, change its role, list its sessions |
| Manage roles | Admin (`roles:manage`) | View each role's permissions and edit its stored grants |
| Link user to customer | Admin (`identity:users:manage`) | Attach an existing customer profile to an account that registration left unlinked |
| Bulk set inventory | Admin | Set the stock of up to 500 variants in one request, under one reason |
| Export data | Admin | CSV export of products, customers, orders and carts |
| Act for an account owner | Admin | Export or erase another account's personal data |
| Erase guest orders | Admin (`users:manage`) | Clear the personal data on every unclaimed guest order placed with an email address (`POST /Orders/guest/anonymize`) |
| Read the change history | Admin (`audit:view`) | See who changed what and when on a product or an order, or read the history of one record of a module (`GET /Admin/{module}/AuditHistory/{entity}/{key}` in Catalog, Sales and Identity) |

---

## 7. Domain Events and State Changes

Most mutations raise a single `{Entity}Changed` lifecycle event carrying a `DomainEntityState`
discriminator (`Added`, `Updated`, `Deleted`) rather than one event per verb
([ADR-083](../adr/083-crud-lifecycle-event-taxonomy.md)). Those events derive from
`EntityChangedEvent<TId>`; the remaining ones are business events that name a specific transition and
derive from `BaseDomainEvent`. The **Kind / State** column below says which is which, and the states
a given event actually reaches. Every event listed is a real record type under the module's
`Domain/{Aggregate}/DomainEvents/` folder.

### Catalog Events

| Event | Kind / State | Trigger | Business Meaning |
|-------|--------------|---------|-----------------|
| `CategoryChanged` | Lifecycle: `Added`, `Updated`, `Deleted` | `Category.Create`; `Category.Rename` (only if the name differs by more than letter case); `Category.Delete` (soft delete) | A product classification becomes available, is relabelled, or is withdrawn |
| `ProductChanged` | Lifecycle: `Added`, `Updated`, `Deleted` | `Product.Create`; `Product.Rename` (only if the name actually differs); `Product.Delete` (soft delete) | An item is entered in the catalog (as a draft), is relabelled, or is deleted. Description, brand and category reassignment raise no event, nor does putting a product on sale; withdrawing one raises only the `ProductWithdrawn` integration event. Deleting a product raises none for its variants |
| `ProductImageChanged` | State-carrying business event: `Added`, `Updated`, `Deleted` (carries the file name on an add, the image id on a removal, neither on a reorder) | `Product.AddProductImage`; `Product.ReorderProductImages` (`Updated`); `Product.RemoveProductImage` | The product's image gallery changed |
| `ProductReviewChanged` | Lifecycle: `Added`, `Updated`, `Deleted` | `ProductReview.Create`; `Revise`, `Hide`, `Unhide` and `Anonymize` (all `Updated`); `ProductReview.Delete` | `ProductReviewChangedHandler` recomputes the product's rating summary from the published, non-deleted reviews |

Variant-level changes raise no Catalog domain event at all: adding, removing, re-pricing and
re-SKU-ing a variant (the last two only when the value differs) all signal through the
`ProductVariantChanged` **integration** event described below. Setting a variant discount, clearing one, and applying one across a whole product do the same,
each raising `ProductVariantChanged` with the `Updated` state and the variant's **list** price. The
event contract does not grow a discount field: its consumers denormalize catalog labels and stock rows
and none of them price anything, so a consumer that ever needs what a shopper pays asks
`IProductVariantService.GetUnitPricesAsync`, which answers with the effective price, the list price it
was struck from and the active promotion's label
([ADR-112](../adr/112-catalog-owned-effective-pricing.md)).

### Sales Events

| Event | Kind / State | Trigger | Business Meaning |
|-------|--------------|---------|-----------------|
| `ShoppingCartChanged` | Lifecycle: `Added`, `Updated`, `Deleted` | `ShoppingCart.Create`; `ShoppingCart.Clear` (`Updated`); `ShoppingCart.Delete` (soft delete) | The customer's cart is opened, emptied, or removed |
| `ShoppingCartItemChanged` | State-carrying business event: `Added`, `Updated`, `Deleted` (carries the old and new quantity) | `AddShoppingCartItem` (`Added` for a new variant, `Updated` when a duplicate add raises the quantity); `ChangeShoppingCartItemQuantity` (`Updated`); `RemoveShoppingCartItem` (soft delete) | Line-level movement in the cart |
| `ShoppingCartCheckedOut` | Business event | `ShoppingCart.MarkAsCheckedOut` | Customer committed to purchase |
| `OrderChanged` | Lifecycle: `Added`, `Updated`, `Deleted` | `Order.Create` and `Order.CreateForGuest` at checkout (`Added`); `Order.ClaimForCustomer` when a guest order moves into an account and `Order.ReplaceGuestAccessToken` when a guest asks for a new link (`Updated`); `Order.RecordRefund`, `Order.RecordDisputeOpened` and `Order.RecordDisputeClosed` when Stripe reports one (`Updated`); `Order.Delete` (soft delete) | A purchase order is recorded, claimed into an account, given a new guest link, marked refunded or disputed, or its record is withdrawn |
| `OrderPaymentInitiated` | Business event (carries the Stripe session id) | `Order.InitiatePayment` | Customer directed to payment |
| `OrderPaid` | Business event (carries the total, the order's total savings, and a snapshot of every order line including its list price and promotion label) | `Order.MarkAsPaid` (webhook, verify-payment, reconciliation, a resumed checkout or a manual override that finds the session already paid) and `Order.MarkAsPaidManually` | Revenue collected; `OrderPaidHandler` schedules the payment confirmation email (`Sales.SendOrderPaidEmail` internal command) |
| `OrderPaymentFailed` | Business event | `Order.MarkAsPaymentFailed` | `OrderPaymentFailedSagaHandler` schedules the "you can retry" email (`Sales.SendOrderPaymentFailedEmail`) and re-arms the order's payment deadline from now |
| `OrderShipped` | Business event (carries carrier, tracking number, tracking link, ship date and estimated delivery date) | `Order.Ship`, and again on `Order.UpdateShipment` for every correction to the recorded shipment | `OrderShippedHandler` schedules the shipping email (`Sales.SendOrderShippedEmail`) with the carrier, tracking number and tracking link, re-sending on a correction |
| `OrderDelivered` | Business event | `Order.MarkAsDelivered` | Fulfillment completed; raised alongside the `OrderFulfilled` integration event on a customer's order. `OrderDeliveredHandler` schedules the delivery email (`Sales.SendOrderDeliveredEmail`) |
| `OrderCancelled` | Business event (carries the `OrderCancellationReason`: `Requested`, `PaymentExpired` or `Refunded`) | `Order.MarkAsCancelled` and `Order.CancelRefunded` | `OrderCancelledSagaHandler` restores the inventory taken at checkout; `OrderCancelledHandler` schedules the cancellation email (`Sales.SendOrderCancelledEmail`), worded by the reason |
| `InventoryItemChanged` | Lifecycle: `Added`, `Deleted` (no `Updated` is raised; a quantity change raises no event) | `InventoryItem.Create` and `InventoryItem.Restore` (`Added`); `InventoryItem.Delete` (soft delete) | A variant becomes trackable, or stops being tracked |

### Identity Events

| Event | Kind / State | Trigger | Business Meaning |
|-------|--------------|---------|-----------------|
| `UserRegistered` | Business event (carries the email, name, role and address) | `User.Create` | `UserRegisteredHandler` creates the linked `Customer` profile for non-admin accounts; `UserRegisteredEmailConfirmationHandler` schedules the confirmation email |
| `UserDeactivated` | Business event | `User.Deactivate`, reached by `POST /Admin/Users/{userId}/lock` | User can no longer sign in or refresh. No handler |
| `UserReactivated` | Business event | `User.Reactivate`, reached by `POST /Admin/Users/{userId}/unlock` | A deactivated account is back in service. No handler |
| `UserRoleChanged` | Business event (carries the previous and the new role) | `User.ChangeRole`, only when the role actually differs | Privilege change announced rather than only stamped on the audited row. No handler |
| `UserEmailConfirmed` | Business event | `User.ConfirmEmail`, the first time only | The account proved it receives mail at its address. No handler |
| `CustomerChanged` | Lifecycle: `Added`, `Updated`, `Deleted` | `Customer.Create`; `ChangeName`, `ChangeEmail` and `ChangeAddress` (all `Updated`, and only when the value actually differs; names are compared ignoring case); `Customer.Delete` (soft delete) | The customer profile is established, corrected, or withdrawn |

### Integration Events (cross-service)

The events above are in-process domain events. These six cross the service boundary through the
outbox and the message broker, and each one is a signal for the consumer to create or refresh a
denormalized copy IT owns, never a prompt to query back into the publisher ([ADR-006](../adr/006-database-per-service.md)).
Contracts live in the publisher's Shared layer, so a consumer never references the publisher's Domain.
Their payloads are frozen by `IntegrationEventContractTests` in the architecture test project, which
fails on any member added, removed or retyped without a new contract version.

| Event | Contract name | Payload (frozen) | Publisher -> Consumer | Business meaning |
|-------|---------------|------------------|-----------------------|------------------|
| `ProductVariantChanged` | `Catalog.ProductVariantChanged.v1` | `State`, `ProductId`, `ProductVariantId`, `Sku`, `Price`, `ProductName` | Catalog -> Sales: raised by `Product` for `Updated` and `Deleted`; for `Added`, `AddVariantHandler` schedules the `Catalog.PublishProductVariantChanged` internal command after the save, so the publish is durable. Consumers `ProductVariantChangedHandler` and `RemovedVariantCartHandler` | Variant lifecycle; Sales auto-creates the zero-stock inventory record and refreshes its denormalized SKU/product sort labels, and leaves a deleted inventory row alone. On `Deleted` the inventory record stays as it is and the variant leaves every active cart. `Price` is always the **list** price |
| `ProductInfoChanged` | `Catalog.ProductInfoChanged.v1` | `State`, `ProductId`, `Name` | Catalog -> Sales: raised by `Product.Rename` and `Product.Delete`. Consumer `ProductInfoChangedHandler` | A product rename or delete fans out to those same labels on every inventory row of the product |
| `ProductWithdrawn` | `Catalog.ProductWithdrawn.v1` | `ProductId`, `ProductVariantIds` | Catalog -> Sales: raised by `Product.Withdraw`, and by `Product.Delete` for a product on sale. Consumer `ProductWithdrawnHandler` | A product left the shop; Sales takes its variants out of every active cart |
| `StockAvailabilityChanged` | `Sales.StockAvailabilityChanged.v1` | `Variants` (variant id, whether it is in stock, version) | Sales -> Catalog: published by the `Sales.PublishStockAvailability` internal command and the daily `stock-availability-publish` job. Consumer `StockAvailabilityChangedHandler` | Whether each variant can be bought, never a quantity; Catalog keeps the newest answer on the variant for the shop pages |
| `OrderFulfilled` | `Sales.OrderFulfilled.v1` | `OrderId`, `CustomerId`, `DeliveredOn`, `Lines` (variant id and quantity) | Sales -> Catalog: raised by `Order.MarkAsDelivered` for a customer's order, and by `Order.ClaimForCustomer` when a guest order is claimed after delivery (a guest order has no account to entitle until then). Consumer `OrderFulfilledHandler` | A delivered order, with its line snapshot; Catalog turns it into the verified-purchase entitlements behind product reviews |
| `CustomerErased` | `Identity.CustomerErased.v1` | `CustomerId` | Identity -> Sales **and** Catalog: raised by `Customer.Anonymize`. Consumers: a `CustomerErasedHandler` in each of Sales and Catalog | Sales clears the customer name, contact email, phone and both addresses on retained orders; Catalog anonymizes the customer's reviews, keeping the ratings ([ADR-005](../adr/005-soft-delete-vs-erasure.md)) |

---

## 8. External Integrations

### 8.1 Stripe Payment Gateway

**Purpose:** Processes online customer payments for orders.

**Business Impact:** Enables the system to collect payments from customers and confirm payment success or failure asynchronously via webhooks.

**Integration Points:**
- **Checkout Session Creation**: Creates hosted payment pages with order details, converting internal Money values to Stripe's smallest currency unit (cents). Sends the merchandise as one line item ("Order #n", with the number of items), plus a "Shipping" and a "Sales tax" line when they are above zero, takes cards only, and pre-fills the payer's email. The session stays open for the length of the unpaid window counted from its own creation, never less than 31 minutes or more than 24 hours.
- **Session status and expiry**: Reads a session's status (verify-payment, reconciliation, resume) and expires a session when an order leaves `PaymentInitiated` by cancellation or manual payment.
- **Webhook Processing**: Receives payment status notifications, verifies the signature (`EventUtility.ValidateSignature()`) against either trusted secret, then parses the event (`EventUtility.ParseEvent()`). Handles `checkout.session.completed` (after reading the session again from Stripe), `checkout.session.expired`, `charge.refunded`, `charge.dispute.created` and `charge.dispute.closed` events; `payment_intent.payment_failed` is only logged. It answers 503, so that Stripe sends the event again, when the session cannot be confirmed or a recent completed session, refund or dispute matches no order yet. `StripeWebhookRegistrationService` verifies or creates the webhook endpoint at startup when `WebhookBaseUrl` is set, adds missing event types, and removes endpoints it registered for an earlier address.
- **Stripe Tax**: `StripeTaxCalculator` calculates sales tax on the merchandise and the shipping from the ship-to address, only while `Tax:Enabled` is on (Section 3.16).
- **Resilience**: every payment and tax call to Stripe runs under a retry (up to 3 retries after the first call) and a circuit breaker (`Payment.Stripe.CircuitOpen` while open).
- **Error Handling**: Stripe API errors return `Result.Failure` with codes `"Payment.Stripe.SessionCreationFailed"`, `"Payment.Stripe.SessionRetrievalFailed"`, `"Payment.Stripe.SessionExpirationFailed"`, `"Payment.Stripe.UnsupportedCurrency"` and `"Payment.Stripe.ChargesDoNotAddUp"`. Webhook failures return `"Payment.SignatureVerification.Failed"`, `"Payment.Webhook.SecretMissing"` or `"Payment.Webhook.ParseFailed"`.
- **Configuration**: Stripe API key (`SecretKey`), webhook secret (`WebhookSecret`), `WebhookBaseUrl`, `MinimumChargeAmount` (0.50), `RequestTimeoutSeconds` (30) and the retry and breaker values configured per environment via `StripeSettings` (user secrets recommended). The Sales service refuses to start with a live key and neither a usable webhook secret nor a `WebhookBaseUrl` to register one.

**Source:** `Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripePaymentService.cs`,
`Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeTaxCalculator.cs`,
`Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs`

### 8.2 SMTP Email Service

**Purpose:** Infrastructure for sending email notifications.

**Business Impact:** Provides the capability for system-to-user communication.

**Configuration:**
- Host, Port (default 25), Username, Password, EnableSsl, From, To (the `Smtp` section)
- The service hosts point at `localhost:1025` (MailDev, started by the Aspire AppHost) in their default settings

**Source:** `MMCA.Common.Infrastructure/Mail/SmtpEmailSender.cs`, `MMCA.Common.Infrastructure/Mail/SmtpSettings.cs`

**Consumers:** every email goes through `IEmailSender`:

| Email | Sent by | Delivery |
|-------|---------|----------|
| Password reset (Section 3.12) | `ForgotPasswordHandler` | The `Identity.ForgotPassword` internal command scheduled by `POST /Auth/forgot-password`; a failed send is retried by the processor |
| Email confirmation (Section 3.14) | `SendEmailConfirmationHandler` | The `Identity.SendEmailConfirmation` internal command, at registration and on a re-send request |
| Order received, guest only (Section 3.18) | `GuestOrderPlacedNotifier` | Inline after the commit, because only the token's hash is stored; best effort, at most 3 an hour per recipient |
| Payment confirmation | `SendOrderPaidEmailInternalCommandHandler` | The `Sales.SendOrderPaidEmail` internal command scheduled by `OrderPaidHandler` |
| Shipping and tracking (re-sent on every correction) | `SendOrderShippedEmailInternalCommandHandler` | The `Sales.SendOrderShippedEmail` internal command scheduled by `OrderShippedHandler` |
| Payment failed, you can retry | `SendOrderPaymentFailedEmailInternalCommandHandler` | The `Sales.SendOrderPaymentFailedEmail` internal command scheduled by `OrderPaymentFailedSagaHandler` |
| Delivered (Section 3.8) | `SendOrderDeliveredEmailInternalCommandHandler` | The `Sales.SendOrderDeliveredEmail` internal command scheduled by `OrderDeliveredHandler` |
| Cancelled, or unpaid order expired (Section 3.6) | `SendOrderCancelledEmailInternalCommandHandler` | The `Sales.SendOrderCancelledEmail` internal command scheduled by `OrderCancelledHandler`, carrying the cancellation reason |
| Your order link, guest only (Section 3.18) | `SendGuestOrderLinkInternalCommandHandler` | The `Sales.SendGuestOrderLink` internal command scheduled by `RequestGuestOrderLinkHandler`; the token is minted in the handler, so the row holds the order id only |
| Orders waiting to ship, and low stock, to staff (Section 3.24) | `OverdueOrderAlert` and `LowStockAlert`, through `StaffAlertMailer` | The hourly `staff-alerts` job, to the configured recipients; sent before the rows are marked, so a failure can repeat it |

No email goes out when a signed-in customer places an order: the payment confirmation is the customer's receipt (Section 14.1).

The five order lifecycle emails (payment, shipping, payment failed, delivered, cancelled) resolve their recipient through `OrderRecipient`: a customer's address is looked up in Identity through `ICustomerService` (so mail follows a later address change), a guest order uses its own frozen `ContactEmail`. Scheduling them as durable internal commands keeps the mail alive across a host that dies after the order transition committed ([ADR-114](../adr/114-internal-commands-durable-job-queue.md)).

### 8.3 Shipping Label Provider

**Purpose:** Issues the shipping label every order with a ship-to address gets at placement.

**Integration Points:** `IShippingLabelProvider`. The registered implementation is `MockShippingLabelProvider`: it issues a label as soon as the checkout commits (a failed attempt is retried by the `Sales.CreateShippingLabel` internal command 5 minutes later), with an invented label number (`CASA-{order}-{random}`) and a 20-character tracking number that starts with `MOCK`, and makes no network call. A real carrier integration replaces the provider, not the `ShippingLabel` shape.

**Source:** `Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Shipping/MockShippingLabelProvider.cs`

---

## 9. Authorization Model

Authorization is capability-based ([ADR-020](../adr/020-permission-based-authorization.md)): an endpoint
is anonymous, requires any signed-in user (`[Authorize]`), or names the capability it needs with
`[HasPermission(...)]`; ownership of a record is a separate check layered on top. There are no
role-named policies.

| Gate | Access Level | Where it applies |
|------|-------------|-------------|
| Anonymous | No auth required | Catalog browsing, products on sale only (GET categories, products, the storefront product page, the variant lookup, product images), published product reviews (`GET /Reviews/by-product/{productId}/paged`), login, registration, token refresh, password reset, email confirmation, the order quote, best sellers, guest checkout and the guest order endpoints (read, pay and cancel require the order's access token instead), the guest link request (202 whether or not the order matched), payment webhooks |
| Authenticated | Any logged-in user | Shopping cart operations, order viewing and paying (own), cancelling an own order, profile management, preferences, session and two-factor management, writing, revising and withdrawing own reviews, claiming a guest order |
| Permission | A role granted the capability | Catalog, inventory and fulfilment management, manual payment, review moderation, customer, user and role administration, sales figures (table below) |

**Permissions:** each module declares its capabilities in `{Module}Permissions` and grants them to roles
in `{Module}PermissionGrants` (Shared layer), applied both by the module's own API registration and by
the token-minting host. Admin holds every one in the table below; Customer holds none. The token carries one `permission`
claim per capability its role holds, so a client gates its own surface on a capability rather than a
role name.

| Module | Permission | Guards |
|--------|-----------|--------|
| Catalog | `catalog:categories:manage` | Category create, rename, re-parent, delete, the staff reads (`/Categories/manage`), CSV export |
| Catalog | `catalog:products:manage` | Product create, delete, attribute edits, put on sale, withdraw, the staff reads (`/Products/manage`), CSV export |
| Catalog | `catalog:product-variants:manage` | Variant add, remove, SKU and list price |
| Catalog | `catalog:product-images:manage` | Image upload, delete, reorder |
| Catalog | `catalog:pricing:manage` | Variant and product-wide discounts |
| Catalog | `catalog:reviews:moderate` | `GET /Reviews/paged`, `PUT /Reviews/{id}/hide`, `PUT /Reviews/{id}/unhide` |
| Sales | `sales:orders:manage` | `pay`, `ship`, `shipment`, `deliver`, `cancel-refunded`, the orders to pack, the order lookup |
| Sales | `sales:reports:view` | `GET /Orders/sales-figures` and its CSV export |
| Sales | `sales:inventory:manage` | Every `/InventoryItems` endpoint, the stock history included |
| Sales | `sales:shopping-carts:manage` | The shopping cart lookup |
| Identity | `identity:customers:manage` | Customer list, lookup, export, create, delete |
| Identity | `identity:users:manage` | `PUT /Users/{userId}/customer-link` |
| Identity (framework) | `users:manage` | `/Admin/Users`, `POST /Orders/guest/anonymize` |
| All three (framework) | `audit:view` | `GET /Admin/{module}/AuditHistory/{entity}/{key}`, for Catalog, Sales and Identity |
| Identity (framework) | `roles:manage` | `/Admin/Roles`; granted in compiled code only, never from a stored row |

Beyond the compiled grants, an operator can attach further STORED grants to a role through
`PUT /Admin/Roles/{role}/permissions` (Section 3.15).

**Writing a review needs a customer profile, not a role.** The reviews controller resolves the caller
through the `customer_id` claim and fails closed when the token carries none; admins are deliberately
not exempted, because writing a review is an act by a customer and an admin account with no customer
profile has nothing to write one as.

**Ownership Enforcement** ([ADR-033](../adr/033-resource-ownership-authorization.md)):
- `OwnerOrAdminFilter` guards the shopping cart and customer controllers: the route parameter `id` must
  match the caller's `customer_id` claim, or the caller holds the Admin role. It denies by default when
  the owner cannot be resolved and returns 403 Forbidden.
- Orders scope every query to the caller through `OrdersByCustomerSpecification` and check ownership on
  every mutation; a resolvable caller who does not own the order is answered 404, not 403, so another
  customer's order ids cannot be probed. A caller with no resolvable `customer_id` is refused outright.
- Data-subject export and erasure authorize the owner or an Admin inside the handlers.

**JWT Claims:** Access tokens contain: `sub`, `jti`, `iat`, name (the linked customer's display name, never the email), `email`, `role`, `customer_id` (when applicable), `sid` (the refresh session), `auth_time` (the sign-in instant), `mfa` (the second factor, when one was used) and one `permission` claim per capability (`TokenService.cs`, `AccessTokenContext.cs`).

**Service-to-service calls:** the Identity customer gRPC service requires either an end user's JWT or a
service token minted with the shared `Grpc:ServiceToken` signing key, because the order emails run
from the anonymous Stripe webhook with no user token to forward.

---

## 10. Cross-Module Communication

The system enforces strict module boundaries. Modules communicate only through shared interface contracts:

| Interface | Provider Module | Consumer Module | Purpose |
|-----------|----------------|-----------------|---------|
| `IProductVariantService` | Catalog | Sales | Verify variant existence (one or a batch, whatever the product's status), check SKU uniqueness, fetch unit pricing (effective price, list price and promotion label) of variants on sale, get ID by SKU, and fetch the denormalizable catalog labels (product id and name, SKU) for a batch of variants |
| `ICustomerService` | Identity | Sales | Resolve customer contact details for the order notification emails and the display name frozen on an order at checkout |
| `IUserSalesExportService` | Sales | Identity | The orders section of the data-subject export document |
| `IUserCatalogExportService` | Catalog | Identity | The product-reviews section of the same document |
| `ICustomerOpenOrderService` | Sales | Identity | Whether a customer has an order that still needs its delivery details, asked before an account is erased (Section 3.11) |

Across process boundaries these interfaces are satisfied by gRPC clients, resolved through service
discovery ([ADR-007](../adr/007-grpc-extraction.md)). The contracts are five `.proto` files:
`product_variants.proto` (`Exists`, `SkuExists`, `GetIdBySku`, `GetUnitPrices`, `GetExistingIds`,
`GetCatalogInfo`), `user_catalog_export.proto`, `customer_service.proto` (`GetContactInfoById`),
`user_sales_export.proto` and `customer_open_orders.proto` (`HasOpenOrder`), in the `MMCA.Store.{Module}.Contracts` projects. Both export edges out of Identity are
**best-effort**: an unreachable peer degrades that one section of the export rather than failing the
export, so neither carries a startup wait. The open-order question fails closed instead: no answer refuses
the erasure. Sales answers it only for the caller's own customer or for a holder of `sales:orders:manage`.

**Confirmed behaviors:**
- Sales module cannot directly access Catalog domain entities
- A service host enables its own module only and names the providers it calls over gRPC in `Modules:{name}:RemoteDependencies` (Sales names Catalog and Identity); a required provider that is neither enabled nor named there stops the host at startup (`ModuleLoader.cs`)
- Sales module declares hard dependencies on Catalog and Identity (`RequiresDependencies = true`): it will not start without them (`SalesModule.cs`)
- Asynchronous edges travel as the six integration events of Section 7 through the outbox and the message broker (RabbitMQ locally by default, the Azure Service Bus emulator with `STORE_BROKER=servicebus`, Azure Service Bus in production)
- Module discovery uses reflection; registration follows topological dependency order (Kahn's algorithm)

---

## 11. User Interface

### 11.1 Technology

The UI is a **Blazor Server + WebAssembly hybrid** (`InteractiveAuto` render mode) using **MudBlazor** component library, branded **C.A.S.A Boutique**. It supports multiple hosting targets:
- **Web** (Server + WASM): `Source/Hosts/UI/MMCA.Store.UI.Web`
- **WebAssembly Client**: `Source/Hosts/UI/MMCA.Store.UI.Web.Client`
- **MAUI** (iOS, Android, macOS, Windows): `Source/Hosts/UI/MMCA.Store.UI`

The web head is an **installable web app**: it serves `manifest.webmanifest` and maps the framework
service worker, which supplies an offline page (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`, [ADR-136](../adr/136-installable-web-app-service-worker.md)).

The MAUI app (application id `com.ivanball.casaboutiquestore`) adds the native capabilities from
MMCA.Common.UI.Maui ([ADR-042](../adr/042-device-capability-abstraction.md)):
- **Links into the app**: Android App Links on the public web host for `/checkout/return`, `/orders/`,
  `/catalog/`, `/confirm-email` and `/reset-password`, plus the `casaboutique://app/...` scheme on
  Android and iOS. The URL fragment is kept, because the guest and confirm-email tokens ride in it.
  The web head serves `assetlinks.json` and `apple-app-site-association` from the `AppAssociation`
  settings.
- **Shared links** point at the public website (`AddCommonMauiPublicLinkBuilder`, `PublicSite:BaseUrl`),
  never at the WebView origin.
- **App lock**: an opt-in fingerprint or face lock, switched on from the Device Settings page
  (`/settings/device`); turning it on asks for the biometric first.
- **Diagnostics log**: the same page shows the app's recent log entries, kept in memory on the device,
  to copy, share or clear.
- **Haptics** on adding to the bag and on a confirmed payment, and screen-reader announcements for bag
  quantity changes and Undo.

### 11.2 Shopping Cart UX

The shopping cart is exclusively accessible through a **380px right-side drawer** (CartDrawer), opened via the bag icon in the top app bar. There is no dedicated cart page.

**Features:**
- Photo, name, variant, unit price and line total per item
- Quantity +/- controls per item when cart is Active
- Remove individual items at once, with an Undo in the toast that restores the variant at its quantity
- Clear all items, after a confirmation
- Subtotal plus a free-shipping line ("X away from free shipping" or "You get free shipping") from the server quote (`POST /Orders/quote`)
- Stock beside each line from the same quote: "Out of stock", "Only N left" or "No longer available". While any line is in one of those states the checkout button is disabled and the drawer says why (`QuoteStockExtensions.cs`)
- A line the store no longer sells is taken out of a signed-out shopper's bag, and a toast names it
- "Checkout & Pay" button navigates to the checkout page (`/checkout`)
- "Checked Out" chip and read-only mode for checked-out carts
- Empty state with a "Shop" button to the catalog
- "Continue Shopping" link to catalog

**State Management:** The `ICartStateService` manages cart state centrally. It enriches cart items with product names, SKUs, prices and photos from the Catalog API (the batch `/Products/variant-lookup` endpoint) after each refresh. A shopper who has not signed in shops against `GuestCartStore`: variant ids and quantities only, kept on the device, with nothing priced or personal stored. When the shopper signs in, the device cart moves into the server cart (`MergeGuestCartAsync`), after the lines of a guest order the bag was placed as are settled (Section 3.18). One `CartButton` serves every shopper: it is a public app bar component (`SalesUIModule.cs`), which the framework renders for every visitor, and it reads the device cart for a signed-out shopper and the server cart for a customer.

### 11.3 Checkout and Guest Orders

The checkout page (`/checkout`) provides:
- A shipping address in the United States (the state picked from the US postal regions) plus an optional phone; the page asks for no billing address, so the order bills to where it ships and the card's billing details are taken on the Stripe page; the summary shows the quote, with sales tax once the address is complete
- Stock on each summary line, as in the drawer. The order cannot be placed while a line is short or no longer sold: a line nobody can buy has a Remove button, "Change your bag" opens the drawer, and a refused order prices the bag again so the shopper sees what changed (`Checkout.Stock.cs`)
- For a signed-in customer: the saved profile address pre-fills the form, the cart becomes the order (`PUT /ShoppingCarts/{id}/checkout`), then the Stripe session opens
- For a signed-out shopper: sign in or register and return to `/checkout`, or continue as a guest with a name and an email; the device cart becomes a guest order (`POST /Orders/guest`), the private token is remembered on the device, the device cart is kept with the order and its lines remembered, and the guest goes on to pay

The guest order page (`/orders/guest/{id}`) opens from the private link (the token in the URL fragment): the items, addresses, status, date placed, tracking and totals, a pay action, a thank-you block once paid, Cancel order while unpaid (after a confirmation), and an offer to create an account from the order's own details, which signs in and claims that order (a signed-in shopper is offered to add the order to the account instead). Once the order is paid, its lines leave the device bag. A link that does not open the order points to find my order (`/orders/find`), where the order number and the checkout email ask for a new link by email; the page shows the same confirmation whether or not an order matched.

The customer's order page (`/orders/{id}`) shows the date placed in its summary and, once the Stripe return confirms payment, the same thank-you block (order number, date, where the receipt went, what happens next). For an administrator it shows the shipping label with its Print action, a chip for a refunded or disputed payment, the reason shipping is held, "Cancel refunded order" on a paid order refunded in full, and the order's change history. `/orders` lists a customer's orders as cards (order number, status, date placed, item count, total) and keeps the data grid for an administrator, with filters for the status, the customer name and the days the order was placed.

`OrphanOrderRecovery` (a content-header component) detects an order left in `PendingPayment` or `PaymentInitiated` after the shopper backed out of Stripe Checkout and offers to resume or cancel it. It re-reads the order when the app returns to the foreground (`IAppLifecycleNotifier.Resumed`, MAUI only), so an order paid in the system browser drops the banner.

The checkout return page (`/checkout/return?order=&payment=success|cancelled[&guest=true]`, anonymous) is where the MAUI app's Stripe session comes back. Inside the app it goes straight to the order page. In a browser it offers "Open in the app" (the `casaboutique://` link) and "Continue on the website".

### 11.4 Storefront and Catalog Browse

The home page (`/`, `StoreHome`) shows the hero, category tiles, a Special Offers banner to `/catalog?sale=true` while something is on sale, a Best Sellers row fed by `GET /Orders/best-sellers`, and the store perks. The information pages are `/shipping`, `/returns`, `/contact`, `/privacy`, `/terms` (one `StoreInfo` page) and `/about`; the contact page's support email line is left out while the setting is empty. The footer on every page links the shop, find my order and the five information pages.

The catalog browse page (`/catalog`) runs on the anonymous `GET /Products/storefront` endpoint (`ProductsController.cs`) and provides:
- Product grid with a search over the product name or description (`?q=`), also reached from the search box in the app bar on every page
- Category filter dropdown (`?category=`)
- An On sale toggle (`?sale=true`) keeping products with a discount in force now
- Sort by name (ascending or descending), newest, price (low to high or high to low, by the lowest effective price any variant sells at now) or top rated (`?sort=`, `StorefrontProductSort.cs`)
- Clear filters, and up to four best sellers, when a filtered search finds nothing
- Star rating and review count on each card, read straight off the product's denormalized `RatingSummary` so a grid of cards costs no per-card aggregate query
- Effective-price range per card, with a sale badge and the struck-through list price when any variant on the card carries an active discount
- Products on sale only, a sold-out one included: its card carries an "Out of stock" chip
- Quick "Add to Cart" per variant, shown to signed-out shoppers too and disabled for a sold-out variant
- "View Details" navigation to product detail page

The product detail page (`/catalog/{id}`) shows:
- Breadcrumbs (Home > Shop > the product's category > the product's name, `CatalogProductDetail.razor.cs`)
- A share button carrying the product's public website link (the native share sheet in the app, the browser's share or copy on the web)
- Product photos, description and category (the brand is shown on the administration pages only)
- Variant choice, price, quantity selector, and "Add to Cart". A discounted variant shows the effective price beside the struck-through list price and a sale badge, and carries an accessible "Was X, now Y" label so a screen reader hears both numbers rather than the visual strike alone
- "Buy Now" (adds the variant and opens `/checkout`)
- An "Out of stock" chip when nothing is left; the page opens on the first variant in stock, marks a sold-out one, and disables "Add to Cart" and "Buy Now" for it
- Information sections (materials, care, shipping, returns)
- A reviews section (anchor `#reviews`) listing the published reviews, plus the review editor for a signed-in customer who is eligible to write or revise one

### 11.5 Navigation Structure

**Sidebar** (role-based, dynamically populated from `IUIModule` registrations; Home comes from the framework navigation):
- Customer: Home, Shop, My Orders, My Profile, Two-factor authentication
- Admin: Home, Shop, Categories, Products, Reviews, Inventory, Shopping Carts, Orders, Orders to Pack, Sales Figures, Customers, Users, Roles, My Profile, Two-factor authentication
- MAUI app only: Device Settings, for every visitor

**Top App Bar**: the shop search and the bag icon with badge count for every visitor (each module's `PublicAppBarComponentTypes`, also in the mobile quick-actions row), then user email and Logout button (authenticated) or Login/Register buttons (anonymous)

**Administration pages:** `/users` and `/users/{id}` (lock, unlock, change role), `/roles` and `/roles/{role}` (edit stored grants), alongside the catalog, inventory, cart, order and customer pages, the packing list (`/orders/to-pack`) and the sales figures (`/sales-figures`). The product list shows and filters by status, and the product page puts a product on sale or withdraws it. The inventory page sets the quantity with a reason and the low-stock level, and shows the stock history; the inventory list can show the low items only. The product and order pages show the record's change history to a holder of `audit:view`. Every signed-in user has the two-factor page (`/profile/two-factor`). The profile page (`/profile`) edits the name, address and password, links to the customer's orders ("My orders") and the device list ("Manage devices"), picks the state from the US postal regions, and carries the "Your data" card for export and erasure, which shows the reason when an open order stands in the way.

### 11.6 Module Registration

UI modules implement `IUIModule` (providing `NavItems` and `Assembly` for route discovery, plus optional component slots: Store's Catalog module contributes the shop search to `PublicAppBarComponentTypes`, the footer links and the not-found content; its Sales module contributes the cart button to `PublicAppBarComponentTypes`, the cart drawer as a layout component and the orphan-order banner as a content header; [ADR-067](../adr/067-ui-module-shell-composition.md)). `UIModuleConfiguration.IsModuleEnabled(configuration, moduleName)` decides whether a head enables a UI module, with the rule the service hosts apply to their own modules (ADR-059): the module needs a `Modules:{name}` entry whose `Enabled` is not false, so a module missing from `Modules` (or a missing section) is off (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Settings/UIModuleConfiguration.cs`). The WebAssembly client receives the server head's resolved flag for each module through `/client-config` (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/ClientConfig/ClientConfigEndpointExtensions.cs`), so both halves of the web head register the same modules.

---

## 12. Cross-Cutting Infrastructure

### 12.1 Command/Query Pipeline Decorators

Every command and query handler runs inside the framework's decorator pipeline, listed here from the
outermost wrapper inward (`MMCA.Common.Application/DependencyInjection.cs`).

| Decorator | Marker | Behavior |
|-----------|--------|----------|
| `ProfilingCommandDecorator` / `ProfilingQueryDecorator` | (all) | Records MiniProfiler step (when `UseMiniProfiler=true`; registered after the pipeline, so outermost) |
| `ViewAsCommandDecorator` | (all commands) | Refuses every command from an administrator viewing as another user, which makes that session read-only |
| `FeatureGateCommandDecorator` / `FeatureGateQueryDecorator` | `IFeatureGated` | Refuses the request while its feature flag is off |
| `AuthorizationCommandDecorator` / `AuthorizationQueryDecorator` | `IRequiresPermission` | Refuses the request when none of the caller's roles grants the permission |
| `LoggingCommandDecorator` / `LoggingQueryDecorator` | (all) | Structured logging around the handler |
| `CachingCommandDecorator` | `ICacheInvalidating` | Invalidates cache entries by prefix on successful command execution; registered only by a host that calls `AddQueryCaching()`, which no Store host does |
| `CachingQueryDecorator` | `IQueryCacheable` | Caches query results; same opt-in, so Store caches at the HTTP output cache instead |
| `ValidatingCommandDecorator` / `ValidatingQueryDecorator` | (all with a validator) | Runs the FluentValidation rules before the handler |
| `TimeoutCommandDecorator` / `TimeoutQueryDecorator` | `IHasTimeout` | Applies a per-request execution budget |
| `TransactionalCommandDecorator` | `ITransactional` | Wraps command in database transaction (begin/commit/rollback); innermost |

### 12.2 Idempotency

The `IdempotencyFilter` (applied via `[Idempotent]` on the create, checkout, image upload, review and guest order link endpoints) caches the first successful response for a given `Idempotency-Key` header value for 24 hours (`IdempotencyFilter.cs`). Duplicate requests receive the cached response with an `X-Idempotent-Replay: true` header. The cache key binds the caller's identity, the HTTP method and the route template, and a key reused with a different request body or a different target is answered 422 rather than replayed. A duplicate that arrives while the first request is still running waits up to 5 seconds and is then answered 409. Concurrent duplicates are serialized by a distributed lock when the host registers one (each deployed service scales from one to two replicas) and by a per-process keyed lock otherwise; a cache or lock fault degrades to executing without the guarantee rather than failing the request. Endpoints that must re-evaluate state on every call are marked `[NonIdempotent]` with a reason.

### 12.3 Exception Handling

Five exception handlers (registered as middleware in priority order):
1. **OperationCanceledExceptionHandler** -> HTTP 499
2. **DbUpdateExceptionHandler** -> HTTP 409 Conflict (a concurrency conflict is counted on its own metric)
3. **ValidationExceptionHandler** (FluentValidation) -> HTTP 400 with grouped errors
4. **UnavailableDependencyExceptionHandler** (from `MMCA.Common.Grpc`, in the hosts that register gRPC) -> HTTP 503 when a service this one calls cannot be reached
5. **GlobalExceptionHandler** -> HTTP 500 (catch-all)

### 12.4 Data Storage

Each service owns its database and outbox ([ADR-006](../adr/006-database-per-service.md)): Catalog,
Identity and Sales each read the `DataSources:{Module}` connection (`Store_Catalog`, `Store_Identity`,
`Store_Sales`) and migrate through their own `MMCA.Store.Migrations.SqlServer.{Module}` assembly. Every
Store data source is SQL Server; the framework's `IDbContextFactory` strategy also supports PostgreSQL,
SQLite and Cosmos DB engines, which no Store data source selects. Entity types are routed to data sources via the
`[UseDataSource]` attribute, and the `IDataSourceService` caches entity-to-datasource mappings.

### 12.5 Optimistic Concurrency

Conditional writes carry `[SupportsIfMatch]`: the response to a read carries an ETag, the `If-Match`
header is mandatory on the guarded mutation, a stale tag is answered **412 Precondition Failed** and a
missing one **428 Precondition Required** (`SupportsIfMatchAttribute.cs`, [ADR-035](../adr/035-optimistic-concurrency.md)). It guards the rename, re-parent, attribute, SKU, price
and discount edits, putting a product on sale and withdrawing it, image reordering, inventory increase,
decrease, set and low-stock level, the order transitions (pay,
ship, shipment, deliver, cancel, the cancel of a refunded order, and the guest cancel), review revision and moderation, and the customer
profile edits. A malformed tag is a 400, and the bulk inventory set carries a row version per item in its
body instead.

### 12.6 Internal Commands and the Outbox

Work that must survive a host restart after the triggering transaction committed is scheduled as a
durable internal command row and run by the framework's processor
([ADR-114](../adr/114-internal-commands-durable-job-queue.md)). Store defines twelve:
`Catalog.PublishProductVariantChanged`, `Identity.SendEmailConfirmation`, `Identity.ForgotPassword`,
`Sales.ExpireUnpaidOrder`, `Sales.CreateShippingLabel`, `Sales.SendOrderPaidEmail`, `Sales.SendOrderShippedEmail`, `Sales.SendOrderPaymentFailedEmail`,
`Sales.SendOrderDeliveredEmail`, `Sales.SendOrderCancelledEmail`, `Sales.SendGuestOrderLink` and
`Sales.PublishStockAvailability`. Each
handler is idempotent and treats "nothing left to do" as success. Integration events leave through each
service's transactional outbox.

Recurring work runs as scheduled jobs (`IScheduledJob`) in the Sales service: `staff-alerts`, every hour
(Section 3.24), and `stock-availability-publish`, daily at 07:00 UTC (Section 3.23).

---

## 13. Testing

### 13.1 Test Structure

All test projects run on Microsoft Testing Platform with xUnit v3. Counts from
`git ls-files 'Tests/*.csproj'` (28 projects).

| Type | Projects | Description |
|------|----------|-------------|
| **Unit** | 18 module projects (Domain, Application, Infrastructure, API, Shared and UI for each of Catalog, Sales and Identity) plus 2 host projects (Gateway, UI.Web) and 1 service project (Services) | Entity creation, invariants, domain events, handlers, mappers, validators, controllers, bUnit component tests, the gRPC services and adapters, and a snapshot of each service host's registrations |
| **Architecture** | 1 project (99 `*Tests.cs` files) | Fitness rules from `MMCA.Common.Testing.Architecture`: layer dependencies, module isolation, domain purity, naming conventions, folder width, and `IntegrationEventContractTests`, which freezes every integration event payload |
| **Integration** | 3 per-service projects (Catalog, Sales, Identity) | Each boots one service host via `WebApplicationFactory` against a throwaway SQL Server database (LocalDB by default, the server named by `STORE_TEST_SQL_BASE` in CI) with Respawn resetting data between tests, JWT token generation, full HTTP endpoint testing, OpenAPI baseline checks. Runs via `MMCA.Store.Integration.slnf` in the pull-request-only `integration-tests` job, a required PR check that is not in the deploy job's `needs` |
| **Cross-service / broker** | 2 projects (CrossService, ServiceBusEmulator) | Testcontainers-backed tiers run by the weeknight `cross-service-tests.yml`, never inside the deploy chain: the integration-event round trips (`ProductVariantChanged`, `OrderFulfilled`) between real service hosts, and the Azure Service Bus emulator transport. Their recency gates the deploy: the `cross-service-freshness` step needs a run within 5 days in which both the `cross-service` and `servicebus-emulator-smoke` jobs succeeded |
| **E2E** | 1 project (48 `*Tests.cs` files) | Playwright, page objects, Blazor wait helpers: full user journeys including checkout, guest checkout, Buy Now, Stripe payment, orphaned-order recovery, password reset, role administration, accessibility, phone viewport, the installable web app and web vitals |

### 13.2 Key Test Scenarios

- Full customer journey: Register -> Browse -> Add to Cart -> Checkout -> Admin Pay -> Deliver
- Order lifecycle: all state transitions including cancellation with inventory restoration
- Cart operations: add, change quantity, remove, clear, checkout
- Authorization: anonymous, customer, admin role enforcement
- Cross-module: Catalog -> Sales pricing, inventory validation, and the integration-event round trips

---

## 14. Missing or Unclear Business Logic

### 14.1 No Email When a Signed-In Customer Places an Order
**Observation:** Email goes out for the password reset and the email confirmation (Sections 3.12, 3.14), the guest's order-received message and a guest's replacement order link (Section 3.18), the payment confirmation (which prints a struck "Was" amount and the promotion label on a discounted line and a "You saved" total when the order saved anything), the shipping notice (re-sent on every shipment correction), the payment-failed notice, the delivery notice (`OrderDeliveredHandler`) and the cancellation notice (`OrderCancelledHandler`). The cancellation notice covers every cancellation path, worded by the event's `OrderCancellationReason`: a customer, guest or administrator cancel reads as a cancellation, the payment deadline (`Sales.ExpireUnpaidOrder`) or the payment reconciliation sweep reads as an unpaid order that expired, and closing a refunded order reads as refunded and cancelled (`SendOrderCancelledEmailInternalCommandHandler.cs`). The delivery and cancellation notices go to customers and guests alike (`OrderRecipient`). A signed-in customer gets no email when the order is placed (`OrderChanged` with the `Added` state); that absence is deliberate: the payment confirmation is the customer's receipt.
**Recommendation:** None; the signed-in order-placed email is deliberately absent, and this entry records the decision so the absence is not mistaken for a gap.

### 14.2 No Return/Refund Workflow
**Observation:** A customer or guest can cancel only from `PendingPayment`, `PaymentInitiated` and `PaymentFailed`. A `Paid` order moves to `Shipped` or straight to `Delivered`, then from `Shipped` to `Delivered`, with shipment corrections allowed while `Shipped`; an administrator can also close a `Paid` order once it was refunded in full. `Delivered` and `Cancelled` are terminal. No return or exchange workflow exists, and the payment service has no refund operation: a refund is made at Stripe. The store then records it, and any card dispute, from the webhook and holds the order from shipping while it is fully refunded or in an open or lost dispute (Section 3.19). Closing the refunded order returns its stock and emails the customer (Section 3.6); a shipped or delivered order that is refunded keeps its status and returns no stock. A cancel that finds the Stripe session already paid is refused with a message saying the order must be refunded instead. All sales are final, so the absence of a refund operation is a decision.
**Recommendation:** Clarify whether returns are in scope; goods that come back are entered as received stock by hand.

### 14.3 No Inventory Check at Cart-Add Time
**Observation:** When a customer adds an item to the cart, the system verifies the product variant is on sale but does **not** check if inventory is available. The shop disables the add for a sold-out variant, and the bag and the checkout page name each short line from the quote and hold checkout until it is changed (Sections 3.16, 11.2). Those are readings, not reservations: stock is reserved only at checkout (an atomic conditional decrement), so an item can still sell out between the last quote and the order, which is then refused.
**Recommendation:** None, unless an add beyond the stock should be refused by the API as well.

### 14.4 A Customer's Failed or Cancelled Order Does Not Restore the Bag
**Observation:** A guest's device bag is not affected: guest checkout keeps it and takes the ordered lines out only once the order is paid (Section 3.18), so an abandoned, failed, expired or cancelled guest order leaves the bag as it was. A signed-in customer's server cart behaves differently. The cart turns `CheckedOut` and its lines are soft-deleted when checkout creates the order, before payment (`ShoppingCart.cs`), which is correct for an order that goes on to be paid, because those lines have become the order. The next add reactivates the empty cart. When the order's payment fails, its payment deadline expires or it is cancelled, the lines are not returned to the bag: the shopper rebuilds it by hand. A `PaymentFailed` order can still be paid again from the order itself, but a cancelled or expired one cannot.
**Recommendation:** Decide whether a cancellation (and possibly a payment failure) should restore the order's lines to a customer's bag, which would be a handler on `OrderCancelled` or `OrderPaymentFailed`, or whether starting over is the intended recovery.

### 14.5 Prices Can Change Between Bag and Checkout Without Notice
**Observation:** Product variant prices can be changed at any time by administrators, and a cart line stores no price: every line is priced at checkout, not at cart-add time. The cart drawer and the checkout page show a server quote at the prices current when it was drawn, but checkout does not compare against that displayed quote. It builds a fresh quote from the prices it fetches in the same request, and `Order.Charges.BagChanged` compares the order against that fresh quote, so it fires only when the bag's contents change during the checkout request itself (an item added in another tab), never on a price change. A price that moved after the shopper last saw the drawer is charged at the new amount with nothing flagged; the Stripe payment page is the only place the final amount appears before payment.
**Recommendation:** Decide whether checkout should carry the displayed quote (or its subtotal) and refuse or re-confirm when the charge differs, and whether the bag should mark lines whose price moved since they were added, which needs the add-time price stored on the cart line.

### 14.6 One Parcel Per Order
**Observation:** Delivery tracking exists (Section 3.8): an order carries a single `Shipment` value object with a carrier, a tracking number and the two dates. An order that physically leaves in two parcels can therefore only record one of them, and correcting the recorded shipment replaces it rather than adding to it.
**Recommendation:** A second parcel needs the shipment to become a collection on the order, which is the same modelling change 14.7 asks for; clarify whether split shipments are a real business case before making it.

### 14.7 No Partial Order Fulfillment
**Observation:** Orders are delivered as a whole: there is no concept of partial shipments or split deliveries, and `Shipped` applies to the order rather than to individual lines.
**Recommendation:** Clarify if partial fulfillment is a future requirement.

### 14.8 Shipping Labels Come From a Mock Carrier
**Observation:** Every order with a ship-to address gets a `ShippingLabel` at placement, but the only registered `IShippingLabelProvider` is `MockShippingLabelProvider`, which invents a `CASA-` label number and a `MOCK` tracking number with no carrier call. The label and the shipment the admin records when shipping (Section 3.8) are separate records: nothing carries the label's tracking number into the shipment, which the admin types into the ship dialog. The dialog pre-fills only from an already-recorded shipment, when correcting one, never from the label.
**Recommendation:** Decide on a carrier integration and whether the label's tracking number should seed the recorded shipment.

### 14.9 Sales Tax Is Off by Default
**Observation:** `Tax:Enabled` defaults to false (`TaxSettings.cs`) and no appsettings or infrastructure file sets the `Tax` section, so every quote and every order carries zero tax until Stripe Tax and the store's registrations are activated on the account. The calculation sends every address to Stripe as a United States one (`StripeTaxCalculator.cs`), while the checkout API also accepts addresses in other countries; the checkout page offers only US ones.
**Recommendation:** Confirm the tax registrations and the go-live date for collecting sales tax, and refuse non-US addresses at the API or pass the real country before then.

### 14.10 Email Confirmation Is Not Enforced
**Observation:** Accounts are sent a confirmation link and `IsEmailConfirmed` is recorded, but `RequireConfirmedEmail` is false, so an unconfirmed account signs in and checks out exactly like a confirmed one. Registration also deliberately leaves an account unlinked from an existing Customer with the same address, which an administrator must link by hand (`PUT /Users/{userId}/customer-link`).
**Recommendation:** Decide whether confirmation should gate sign-in (or the automatic link to an existing profile) before turning the setting on.

### 14.11 Guest Purchases Earn No Review Entitlement Unless Claimed
**Observation:** A guest order raises no `OrderFulfilled` at delivery, because it has no account to entitle, so a guest who never creates an account cannot review what they bought. Claiming the order earns the entitlement either way: before delivery, because delivery reads the order's customer at that moment, and after it, because the claim itself raises `OrderFulfilled` for an order already delivered (`Order.GuestAccess.cs`).
**Recommendation:** None, unless reviews from guests without an account are wanted.

---

## 15. Seed Data (Initial System State)

The system seeds the following data at startup, each module only when it is enabled and only when its
configuration flag is on:

**Users** (when `Seeding:IncludeSampleUsers` is true, `IdentityModuleSeeder.cs`):
- Admin: one seeded administrator account (Admin role, no Customer record; credentials are environment-specific and not published)
- Customer: one seeded demo customer account (Customer role)

**Catalog** (when `Seeding:IncludeSampleCatalog` is true, `CatalogModuleSeeder.cs`):
- Categories: "Jewelry" (id=1), "Watches" (id=2)
- Product: "Gold Ring" (id=11, description "18K Gold Ring", brand: "WhatNot", category: Jewelry)
- Variants: "Gold Ring - Size 6" ($15.00), "Gold Ring - Size 7" ($15.50), "Gold Ring - Size 8" ($16.00): all USD, the SKU doubling as the variant name (`CatalogModuleDbSeeder.cs`). The product is put on sale

**Inventory** (Sales, under the same `Seeding:IncludeSampleCatalog` flag): 100 units per variant for all 3 Gold Ring sizes (`SalesModuleDbSeeder.cs`). Sales resolves each SKU to its variant id through Catalog's gRPC service and skips a SKU when Catalog is unreachable; the `ProductVariantChanged` event creates the row later.

**Seeding is idempotent**: the Identity and Catalog seeders check for existing data via `ExistsAsync()` before inserting. The inventory seeder creates a missing row and lifts an existing row only while it still holds zero, because any other count is live stock; a deleted row is left alone (`SalesModuleDbSeeder.cs`).

---

*This specification is derived entirely from the source code. All business rules, workflows, and behaviors described above are confirmed implementations traceable to the referenced source files. Last updated: 2026-12-28.*
