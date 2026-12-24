# ADR-112: Catalog Owns Effective Pricing; Sales Snapshots It at Checkout

## Status
Accepted (2026-09-07).

Revised 2026-09-07: an order line freezes the list price and the promotion label beside the charged
unit price, so an order answers what it saved without asking Catalog again. The two cross-service
reply contracts grow additive fields for them; the integration events are untouched.

Revised 2026-09-19: the receipt email is rendered by a durable internal command rather than inside the
`OrderPaid` domain event handler (ADR-114), and it re-reads the order's frozen pricing columns instead
of consuming the event's carried copies. The columns, the invariants and the contracts are unchanged.

Revised 2026-10-01: the products output-cache policy expires after 60 seconds, and checkout refuses an
order total the payment provider cannot charge rather than a non-positive line price.

Revised 2026-10-06: the database-per-service citation points at ADR-008 rather than ADR-005, and the
body row-version token is scoped to the two variant discount endpoints.

Revised 2026-10-21: a list-price change on a variant whose discount window has already ended is no
longer blocked by that discount; anchors refreshed after the Catalog and Sales export moves.

Revised 2026-10-26: anchors refreshed after the Catalog domain, checkout and Catalog service host
edits moved them.

Revised 2026-10-28: the payment total is the frozen merchandise subtotal plus the shipping and tax
quoted at checkout, the promotion label shows whenever a line carries one, the guest checkout and the
order quote share the same price fetch, and the chargeable-total refusal also runs on the guest and
checkout-session paths.

Revised 2026-11-23: anchors refreshed after the Catalog domain, checkout, order, receipt email,
export, Catalog controller and Catalog service host edits moved them.

Revised 2026-12-06: the effective-price rule is recorded as one C# rule plus its SQL restatement for
storefront sorting (the on-sale filter restates only the discount window), and the cart lookup joins
its in-memory callers; anchors refreshed
after the Catalog domain, checkout, order, export, Catalog controller, Catalog persistence and Catalog
service host edits moved them.

Revised 2026-12-08: anchors refreshed after the `Order` aggregate split into partial files moved
`ApplyCharges` into `Order.Checkout.cs` and shifted the order total and savings properties.

Revised 2026-12-18: anchors refreshed after the `ProductVariant`, products controller, checkout and
checkout-session edits moved them.

Revised 2026-12-24 (MMCA.Common v1.353.0): `OrderPlacement` applies the quoted charges and refuses a
total the payment provider cannot charge, once for the customer and the guest checkout; see
Revision (2026-12-24).

## Context
MMCA.Store sells product variants, and a variant's price is one `Money` on the variant row
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/ProductVariant.cs:38`).
Merchandising wants to run a sale: a percentage off, or a fixed special price, on one variant or
across a whole product, optionally bounded by a start and an end.

Two things constrain the answer. First, Catalog and Sales are separate services with separate
databases (ADR-006, ADR-008), talking over a `[ServiceContract]` interface whose purity is
build-enforced (ADR-007,
`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/IProductVariantService.cs:34`).
Any pricing model that needs Sales to understand promotions grows that wire surface and makes the
extraction harder to reverse. Second, checkout already freezes a price: `CheckOutHandler` fetches
unit prices from Catalog through its `CheckOutPreflight` collaborator and `CheckOutDomainService`
copies them onto order lines
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/ShoppingCarts/UseCases/CheckOut/CheckOutHandler.cs:80-82`,
`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/ShoppingCarts/UseCases/CheckOut/CheckOutPreflight.cs:86-92`,
`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/CheckOutDomainService.cs:56,162-182`).
The guest checkout and the order quote use the same price fetch
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/GuestCheckout/GuestCheckOutHandler.cs:42`,
`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Quote/GetOrderQuoteHandler.cs:46`),
and a guest order is built through the same pricing step (`CheckOutDomainService.cs:92,96`).
The cart stores quantities, not money.

The tempting shape is a Promotion aggregate with its own lifecycle, targets and precedence rules.
That is a pricing engine, and it puts the question "what does this cost" in a third place that both
Catalog and Sales would have to consult.

## Decision
**Promotional pricing is a variant-level owned value object, not an aggregate.** `VariantDiscount`
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/VariantDiscount.cs:27`) is a
sealed record deriving from `ValueObject`: a `Kind` (percentage or special price), the figure, an
optional inclusive-start / exclusive-end window, and an optional label capped at 50 characters. It
has no identity, it is replaced wholesale, and it is flattened onto the variant's row as nullable
columns
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Infrastructure/Persistence/EntityConfiguration/ProductVariantConfiguration.cs:59-114`,
migration `20260907185422_AddProductVariantDiscounts`, add-only per ADR-057). Product-level
discounting is fan-out over the same value object, all or
nothing: `Product.SetDiscountOnAllVariants` refuses a product that has no active variant to discount
(`Product.NoActiveVariants`, an invariant error surfaced as 400) and otherwise validates the discount
against every active variant's list price before it touches any of them
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/Product.cs:602-630`,
`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/ProductInvariants.cs:114`).

**The list price is preserved and the effective price is one rule.**
`ProductVariant.Price` stays the list price whatever the discount says, so clearing a discount
restores the original price with no bookkeeping. `ProductVariant.GetEffectivePrice(now)` and its
static twin `ResolveEffectivePrice` are the rule written as C#
(`ProductVariant.cs:199-200,211-219`): they return the list price when there is no discount, when the window
does not cover `now`, and when the stored pairing no longer resolves. Every in-memory caller goes
through it: the DTO mapper for the read model
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/DTOs/ProductVariantDTOMapper.cs:48-49`)
and the cross-module pricing service over its projection
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/ProductVariantService.cs:19,77-90,101`),
both against an injected `TimeProvider`, and the cart lookup over its rows
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/UseCases/VariantCartLookup/GetVariantCartInfoHandler.cs:69`).
The storefront product query is the one place the rule is stated a second time:
`StorefrontPriceExpressions` restates `ResolveEffectivePrice` branch for branch as an expression
tree the database provider translates
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/UseCases/Storefront/StorefrontPriceExpressions.cs:15-16,30`,
`EffectivePriceAt` at `:76`), so the storefront can ORDER BY a product's cheapest effective price
inside SQL (`MinEffectivePriceAt` at `:106`, used at `StorefrontProductsSpecification.cs:109`). Its
percentage branch rounds to cents (`StorefrontPriceExpressions.cs:43`) where the C# rule rounds to the
list currency's minor units (`VariantDiscount.cs:229-232`); the two agree because every supported
currency has two (`VariantDiscount.cs:205`). The same file also restates the discount window,
`VariantDiscount.IsActiveAt` (`VariantDiscount.cs:197-199`), as `DiscountActiveAt`
(`StorefrontPriceExpressions.cs:68-71`), and the "on sale" filter tests only that window: a product
is on sale when any variant has a discount in force (`OnSaleAt` at `:122-127`, used at
`StorefrontProductsSpecification.cs:84-85`). A change to either rule is a change to both copies.

**Sales re-fetches at checkout, stores no cart price, and freezes the whole answer.**
`IProductVariantService.GetUnitPricesAsync` replies with a `VariantUnitPrice` triple: the effective
price to charge, the list price it was struck from, and the active promotion's label
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/VariantUnitPrice.cs:32`,
`IProductVariantService.cs:104`). The label is resolved only while its discount is in force at the
instant asked, so an expired or not-yet-open window names nothing (`ProductVariantService.cs:103`).
`CheckOutPreflight` translates the triple into Sales' own `OrderLinePricing` record at the module
boundary (`CheckOutPreflight.cs:98-100`, `OrderLinePricing.cs:22`), which is what keeps `Sales.Domain` free
of any reference to `Catalog.Shared`. The three values land on `OrderLine.UnitPrice`,
`OrderLine.ListPrice` and `OrderLine.PromotionLabel` (`OrderLine.cs:30,42,49`), guarded by
`OrderInvariants.EnsureListPriceIsValid` (non-negative, same currency, never below the unit price)
and `EnsurePromotionLabelIsValid` (50 characters) (`OrderInvariants.cs:76,98-116,125-129`). Only
`UnitPrice` is money owed for the merchandise: the line total and the order `Subtotal` follow from it
alone. The payment total is `Order.Total`, which adds the shipping and tax quoted at checkout to the
subtotal (`Order.cs:138-147`, `ApplyCharges` at `Order.Checkout.cs:55-90`; quoted at `CheckOutHandler.cs:91-93` and
applied at `OrderPlacement.cs:115`), so the amount charged follows from the frozen unit prices plus that quote.

**What the order saved is derived, not stored.** `OrderLine.Savings` and `Order.TotalSavings` are
computed on read from the frozen pair and excluded from the EF mapping (`OrderLine.cs:68`,
`Order.cs:168`; ignored at `OrderLineConfiguration.cs:47` and `OrderConfiguration.cs:119`): a stored total could only ever disagree with the two numbers it restates. Both places
that show a saving read the frozen columns back off the order rather than off an event payload. The
receipt email is scheduled by the `OrderPaid` handler, not written by it: `OrderPaidHandler` writes a
`SendOrderPaidEmailInternalCommand` carrying the order id alone (ADR-114,
`Orders/DomainEventHandlers/OrderPaidHandler.cs:35-37`), and
`SendOrderPaidEmailInternalCommandHandler` re-reads the order with its lines
(`Orders/InternalCommands/SendOrderPaidEmailInternalCommandHandler.cs:44-47`) before rendering the
struck "Was" amount, the HTML-encoded label and the "You saved" total
(`SendOrderPaidEmailInternalCommandHandler.cs:119-122,126-130,142-145`). The order detail page renders the same
three from the order's own read model, plus an accessible "Was X, now Y" sentence
(`Sales.UI/Pages/Orders/OrderLinesPanel.razor:57,59,66-73,113-117`). The struck price and the
"You saved" total appear only when there is a saving (`OrderLinesPanel.razor:47,113`; the email's
"Was" line at `SendOrderPaidEmailInternalCommandHandler.cs:119`). The label appears whenever the line
carries one (`OrderLinesPanel.razor:66`, `SendOrderPaidEmailInternalCommandHandler.cs:126`), and
Catalog names a label only while its discount is in force (`ProductVariantService.cs:103-105`).
`OrderPaid` still carries the order's `TotalSavings` and each line's `ListPrice` and
`PromotionLabel` (`Orders/DomainEvents/OrderPaid.cs:26,47-48`), but its one subscriber now reads only
the order id and the customer id from it.

**The wire contracts grow additive fields; the event contracts do not.** `UnitPriceEntry` gains
`list_price = 3` and `promotion_label = 4`
(`MMCA.Store/Source/Services/MMCA.Store.Catalog.Contracts/Protos/product_variants.proto:106,109`) and
the data-subject export line gains `list_price_amount = 6` and `promotion_label = 7`
(`MMCA.Store/Source/Services/MMCA.Store.Sales.Contracts/Protos/user_sales_export.proto:123,126`,
`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Exports/UserSalesExportService.cs:97-98`): new numbers on existing messages, which a peer built against the
previous generation ignores. The `ProductVariantChanged` integration event keeps carrying the list
price and nothing else (`Product.cs:560-561,580-581,625-626`), so ADR-010's schema-version rule is not engaged and
ADR-083's one-lifecycle-event-per-entity taxonomy is unchanged. The two list-price columns land NOT NULL
with defaults (`MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/Migrations/20260907232734_AddOrderLineListPrice.cs:28-44`)
plus a guarded backfill from the unit price (`:60-63`), and `PromotionLabel` lands nullable
(`:46-52`), add-only under ADR-057.

**The effective price must stay above zero.** Sales allows a zero line price
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/OrderInvariants.cs:42-44`) but refuses
an order whose total the payment provider cannot charge, a zero total included, before anything is
written. `OrderPlacement`, which writes the order for both the customer and the guest checkout, runs the
check before `AddAsync`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Checkout/OrderPlacement.cs:122`,
`AddAsync` at `:126`), and the checkout-session creation runs it again
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/CreateCheckoutSession/CreateCheckoutSessionHandler.cs:141`), so a discount that resolves to zero would produce a variant
that can be added to a cart and fails checkout whenever it leaves the order unchargeable. Catalog refuses that pairing at the write instead: `VariantDiscount.ApplyTo` fails with
`EffectivePriceNotPositive` (`VariantDiscount.cs:70-71`, `ApplyTo` at `:215`, returned at
`:235,256`), which in practice means a
zero-priced variant cannot carry an active or scheduled discount. A discount whose window has ended
is not re-checked when the list price changes (`ProductVariant.cs:139-140`) and stays on the row
(`:147`), so a variant repriced to zero can still hold an ended one, which prices nothing.

The three write endpoints are gated on `catalog:pricing:manage`
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Authorization/CatalogPermissions.cs:29`,
`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ProductVariantsController.cs:132-133,149-150`,
`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ProductsController.cs:161-162`), a narrower
permission than variant management. All three take the product ETag in `If-Match` (ADR-035,
`ProductVariantsController.cs:133,150`, `ProductsController.cs:162`); the two variant endpoints also carry the variant row version in the
body for ADR-035's `IRowVersioned` child overload (`ProductVariantSetDiscountRequest.cs:19`,
`ProductVariantClearDiscountRequest.cs:18`), while the product-wide request carries none
(`ProductSetDiscountRequest.cs:14-33`).

## Rationale
A discount that belongs to exactly one variant, is replaced rather than edited, and has no life of
its own once the variant is gone is a value object by every test we apply elsewhere
([ADR-068](068-value-objects-as-validated-primitives.md)). Making
it an aggregate would buy independent identity nobody asked for and an extra join on the hot read
path.

Keeping the list price is what makes "clear the discount" a one-line operation and what lets the
storefront show a struck-through original. A model that overwrote the price would have to store the
old one somewhere anyway, which is the same field with worse naming.

Putting the computation in the domain, and having the cross-service method return its result, keeps
the pricing decision inside the service that owns pricing. Sales asks what a variant costs and gets
the number to charge; it never learns what a window or a percentage is, and the two members it gets
alongside are an amount and a string for display, not rules to evaluate. That is what keeps the
change additive across the module boundary: new proto field numbers, unchanged event contracts, and a
Sales domain that still knows nothing about promotions, which is the property ADR-007 protects.

Checkout re-fetching rather than trusting a cart price is not new here, it is the existing rule
(prices lock at checkout, not at cart-add) and it happens to be exactly what a timed promotion needs:
a sale that ends between cart-add and checkout charges the list price, with no reconciliation job.

## Trade-offs
- **Cached reads lag a window boundary by up to 60 seconds.** The three write commands implement
  `ICacheInvalidating` and their controllers evict the `catalog:products` output-cache tag, so an
  admin edit is visible at once. A window that opens or closes on the clock evicts nothing, so a
  cached storefront read can show the pre-boundary price until the products cache policy's 60-second TTL expires
  (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:65-66`, comment at `:63-64`).
  Checkout is never stale because it is a live cross-service call.
- **An order line records the two prices and the promotion's name, not the promotion itself.** A line
  answers "struck from 24.99, charged at 19.99, Summer Sale", which is what the receipt, the order
  page and the data-subject export render. It does not record the discount's kind, figure or window,
  so "was that 20% off or a special price" is still unanswerable from an order after the fact: the
  label is a string frozen for display, not a reference into a promotion nobody models.
- **No coupon codes, no category-wide or basket-level promotions, no stacking.** One discount per
  variant, replaced wholesale. A future Promotion aggregate is not foreclosed: it would resolve into
  the same `ResolveEffectivePrice` rule, which with its SQL restatement in
  `StorefrontPriceExpressions` is where a price is decided.
- **A discount cannot be applied to a free variant, and the list price of a variant with an active or
  scheduled discount cannot be changed to an inconsistent value.** `ChangePrice(price, now)` fails
  rather than silently dropping the discount (`ProductVariant.cs:133-150`, the re-check at `:142` and
  the failure at `:143-144`), so an admin repricing such a variant to a value the discount no longer
  resolves against has to clear the discount first; a reprice the discount still resolves against
  succeeds and keeps it (`:147`). A
  discount whose window has already ended prices nothing and is skipped (`ProductVariant.cs:139-140`,
  documented at `:125-128`),
  so an expired promotion never blocks a list-price change. Failing loudly beats repricing a
  storefront nobody asked to reprice.
- **Two clocks answer the same question.** The DTO's `IsActive` flag and the checkout price are both
  resolved server-side against `TimeProvider`, but at different instants, so a shopper can see a sale
  price on a page and be charged list price seconds later at a window boundary. Accepted as the cost
  of not pinning a promotion into the cart.

## Revision (2026-10-01)
Two statements no longer matched the code and are corrected in place; the decision itself is
unchanged. The products output-cache policy now expires after 60 seconds rather than five minutes,
because a product payload carries a clock-dependent effective price
(`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:153-158`), so a window boundary
shows within a minute. The Sales order-line validator that rejected a non-positive unit price no
longer exists: the Sales domain allows a zero line price (`OrderInvariants.cs:24-30`) and checkout
instead refuses an order total the payment provider cannot charge (`CheckOutHandler.cs:155-160`).
Catalog's refusal of a discount that resolves to zero is unchanged (`VariantDiscount.cs:61-62`).
Citations were also refreshed: the Catalog price fetch and the `OrderLinePricing` translation now
live in `CheckOutPreflight` (`CheckOutPreflight.cs:50-52,58-60`), and the anchors into
`ProductVariant.cs`, `ProductVariantDTOMapper.cs`, `Product.cs`, `ProductsController.cs` and
`OrderLinesPanel.razor` were re-pointed.

## Revision (2026-10-06)
- Context and Related cited ADR-005 (soft-delete vs. right-to-erasure) for database per service; the
  citation now points at ADR-008, whose topology gives each service its own database
  (`008-service-extraction-topology.md:85`).
- The discount write endpoints no longer claim a uniform two-token rule. All three take the product
  ETag in `If-Match`; only the two variant endpoints carry `VariantRowVersion` in the body
  (`ProductVariantSetDiscountRequest.cs:20`, `ProductVariantClearDiscountRequest.cs:18`), and the
  product-wide request has none (`ProductSetDiscountRequest.cs:15-27`).
- The 60-second products cache policy recorded in the 2026-10-01 revision is now at
  `Program.cs:159` (comment at `:154-158`).
- Every `path:line` anchor in the live sections was re-verified against current source and re-pointed
  where it had moved (`ProductVariant.cs`, `ProductVariantService.cs`, `Product.cs`,
  `ProductsController.cs`, `Program.cs`, `SendOrderPaidEmailInternalCommandHandler.cs`).

## Revision (2026-10-21)
Re-verified against current source. The decision, the invariants and the wire and event contracts are
unchanged; one trade-off gained a nuance and the anchors into the Catalog domain, the Catalog
controllers and the Sales export moved.

1. `ChangePrice` now takes the current instant and skips a discount whose window has already ended
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/ProductVariant.cs:124,130-131`,
   documented at `:116-118`), so the trade-off that a repricing admin must clear the discount first
   now applies only to repricing to an inconsistent value under an active or scheduled discount. The
   re-check against the new price is at `:133`, the failure at `:134-135`, and a consistent reprice
   keeps the discount (`:138`). The Decision's zero-price sentence is qualified the same way.
2. The migration sentence names its columns precisely: the two list-price columns are NOT NULL with
   defaults
   (`MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/Migrations/20260907232734_AddOrderLineListPrice.cs:28-44`,
   rationale at `:12-18`), while `PromotionLabel` is nullable (`:46-52`).
3. Anchors re-verified against current source: `ProductVariant.cs:190-191,202-210`
   (`GetEffectivePrice`, `ResolveEffectivePrice`), `Product.cs:592-607` (`SetDiscountOnAllVariants`)
   and `:549-550,570-571,615-616` (`ProductVariantChanged` with the list price),
   `user_sales_export.proto:93,96`, `UserSalesExportService.cs:71-72`,
   `ProductVariantsController.cs:157-158,184-185`, `ProductsController.cs:164-165,177`, and
   `ProductSetDiscountRequest.cs:15-34` (still no row-version member).

## Revision (2026-10-26)
Re-verified against current source. The decision, the invariants, the 60-second products cache
policy, the chargeable-total refusal and the wire and event contracts are unchanged; only anchors in
the live sections moved. Anchors inside the earlier dated revisions stay as written.

1. Anchors re-verified against current source:
   `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/Product.cs:584-612`
   (`SetDiscountOnAllVariants`: empty-set guard `:590-593`, every active variant validated
   `:595-599`, apply loop `:601-609`) and `:542-543,562-563,607-608` (`ProductVariantChanged` with
   the list price only);
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/CheckOutDomainService.cs:116-136`
   (`BuildOrderItems`, frozen pricing added at `:132`) and `:59` (`Order.Create`);
   `CheckOutHandler.cs:156-158` (`EnsureChargeable` before `AddAsync`, comment `:153-155`); and
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:165` (`ProductsCache`,
   `TimeSpan.FromSeconds(60)`, tags `catalog` and `catalog:products`, comment `:160-164`).

## Revision (2026-10-28)
Re-verified against current source. The decision, the variant-level value object, the effective-price
computation, the frozen pricing columns, the invariants and the wire and event contracts are unchanged.
Two Decision statements no longer described the code and are corrected in place, the checkout
coverage now names the guest and quote paths, and anchors in the live sections moved. Anchors inside
the earlier dated revisions stay as written.

1. The payment total no longer follows from `UnitPrice` alone. `Order.Total` is `Subtotal` plus
   `ShippingCost` plus `TaxAmount` and is the amount the payment session asks for
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs:107-120`, `ApplyCharges`
   at `:485-519`); checkout quotes shipping and tax through `CheckOutPreflight.QuoteChargesAsync`
   (`CheckOutHandler.cs:98-99`) and applies the quote with `OrderQuoteApplier` (`:181`). The Decision
   now says `UnitPrice` is money owed for the merchandise and the line total and `Subtotal` follow
   from it.
2. The display rule is stated per element. The struck price and the "You saved" total on the order
   page are gated on a saving (`OrderLinesPanel.razor:47,113`), as is the email's "Was" line
   (`SendOrderPaidEmailInternalCommandHandler.cs:120`), but the promotion label is shown whenever the
   line carries one (`OrderLinesPanel.razor:66`, `SendOrderPaidEmailInternalCommandHandler.cs:127`).
   Catalog names a label only while its discount is in force (`ProductVariantService.cs:103-105`).
3. The price fetch is shared beyond the signed-in checkout: `CheckOutPreflight.ResolvePricesAsync`
   (`CheckOutPreflight.cs:85`) is also called by `GuestCheckOutHandler.cs:51` and
   `GetOrderQuoteHandler.cs:46`, and a guest order goes through the same `ValidateAndPrice` step
   (`CheckOutDomainService.cs:92,106-124`) into `Order.CreateForGuest` (`:96`). The chargeable-total
   refusal also runs in `GuestCheckOutHandler.cs:107` and `CreateCheckoutSessionHandler.cs:95`
   (contract `IPaymentService.cs:144`, implementation `StripePaymentService.cs:287`).
4. Anchors re-verified against current source: `CheckOutHandler.cs:88-89` (`ResolveAsync`) and
   `:188-190` (`EnsureChargeable`, comment `:185-187`, before `AddAsync` at `:193`);
   `CheckOutPreflight.cs:85-91` (`ResolvePricesAsync`, `GetUnitPricesAsync`) and `:97-99`
   (`OrderLinePricing` translation, boundary comment `:93-96`); `CheckOutDomainService.cs:56`
   (`Order.Create`) and `:161-181` (`BuildOrderItems`, pricing added at `:177`); `Order.cs:140`
   (`TotalSavings`); `OrderInvariants.cs:25-31` (`EnsurePriceIsValid`, zero allowed), `:63`
   (`PromotionLabelMaxLength`), `:85-103` (`EnsureListPriceIsValid`) and `:112-116`
   (`EnsurePromotionLabelIsValid`); `OrderLinesPanel.razor:57,59,66-73,113-117`;
   `ProductsController.cs:204-205` (`PricingManage`, `SupportsIfMatch`, token read at `:217`) and
   `ProductVariantsController.cs:157-158,184-185` (tokens read at `:172,199`), with
   `CatalogPermissions.cs:29` and `ProductVariantSetDiscountRequest.cs:20`,
   `ProductVariantClearDiscountRequest.cs:18` unchanged.

## Revision (2026-11-23)
Re-verified against current source. The decision, the variant-level value object, the frozen pricing
columns, the invariants, the 60-second products cache policy, the chargeable-total refusal and the
wire and event contracts are unchanged; only anchors in the live sections moved. Anchors inside the
earlier dated revisions stay as written.

1. Anchors re-verified against current source:
   `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/Product.cs:601-629`
   (`SetDiscountOnAllVariants`: empty-set guard `:607-610`, every active variant validated
   `:612-616`, apply loop `:618-626`) and `:559-560,579-580,624-625` (`ProductVariantChanged` with
   the list price only), with `ProductInvariants.cs:114` unchanged;
   `CheckOutHandler.cs:89-91` (`ResolveAsync`), `:100-102` (`QuoteChargesAsync`), `:183`
   (`OrderQuoteApplier.Apply`) and `:190` (`EnsureChargeable`, comment `:187-189`, before `AddAsync`
   at `:195`); `CheckOutDomainService.cs:162-182` (`BuildOrderItems`, pricing added at `:178`) and
   `:107-125` (`ValidateAndPrice`), with `:56`, `:92` and `:96` unchanged;
   `CreateCheckoutSessionHandler.cs:111` (`EnsureChargeable`), contract
   `Orders/Interfaces/IPaymentService.cs:155`, implementation
   `Sales.Infrastructure/Payments/Stripe/StripePaymentService.cs:248`, with
   `GuestCheckOutHandler.cs:107` unchanged; `Order.cs:135-149` (`Total`, `Subtotal`, `ShippingCost`,
   `TaxAmount`), `:524-559` (`ApplyCharges`) and `:169` (`TotalSavings`); `OrderInvariants.cs:42-44`
   (`EnsurePriceIsValid`, zero allowed), `:76` (`PromotionLabelMaxLength`), `:98-116`
   (`EnsureListPriceIsValid`) and `:125-129` (`EnsurePromotionLabelIsValid`);
   `Orders/DomainEvents/OrderPaid.cs:26,47-48` (`TotalSavings`, `ListPrice`, `PromotionLabel`);
   `OrderPaidHandler.cs:35-37` (schedules the command with the order id alone, sole
   `IDomainEventHandler<OrderPaid>` at `:25`); `SendOrderPaidEmailInternalCommandHandler.cs:44-47`
   (re-read with `OrderLines`), `:119-122` ("Was" gate and markup), `:126-130` (encoded label) and
   `:142-145` ("You saved"); `user_sales_export.proto:118,121` and `UserSalesExportService.cs:79-80`,
   with `product_variants.proto:106,109` unchanged; `ProductVariantsController.cs:132-133,149-150`
   and `ProductsController.cs:156-157` (`PricingManage`, `SupportsIfMatch`; the ETag now reaches the
   command through `HandleConditionalCommandAsync`); and
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:64-65` (`ProductsCache`,
   `TimeSpan.FromSeconds(60)`, tags `catalog` and `catalog:products`, comment `:62-63`).

## Revision (2026-12-06)
Re-verified against current source. The decision, the variant-level value object, the frozen pricing
columns, the invariants, the 60-second products cache policy, the chargeable-total refusal and the
wire and event contracts are unchanged. One Decision statement no longer described the code and is
corrected in place, and anchors in the live sections moved. Anchors inside the earlier dated
revisions stay as written.

1. The effective price is no longer computed in one method only. `ResolveEffectivePrice` is the rule
   in C#, and `StorefrontPriceExpressions` restates it branch for branch as a provider-translatable
   expression tree
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/UseCases/Storefront/StorefrontPriceExpressions.cs:15-16,30`,
   `EffectivePriceAt` at `:76`, `MinEffectivePriceAt` at `:106`) so the storefront query sorts on
   the effective price in SQL (`StorefrontProductsSpecification.cs:109`). Its on-sale filter
   (`StorefrontProductsSpecification.cs:84-85`, `OnSaleAt` at `StorefrontPriceExpressions.cs:122-127`)
   tests only whether a discount is in force, through `DiscountActiveAt` (`:68-71`), the SQL
   restatement of `VariantDiscount.IsActiveAt` (`VariantDiscount.cs:197-199`). The percentage branch
   rounds to cents (`StorefrontPriceExpressions.cs:43`), matching the C# rule's minor-unit rounding
   (`VariantDiscount.cs:229-232`) only because every supported currency has two minor units
   (`VariantDiscount.cs:205`). The Decision now calls the C# method the rule and names both
   restatements, and the Trade-offs entry on a future Promotion aggregate says the same.
2. The in-memory callers include the cart lookup
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/UseCases/VariantCartLookup/GetVariantCartInfoHandler.cs:69`)
   beside the DTO mapper (`ProductVariantDTOMapper.cs:49`) and the pricing service
   (`ProductVariantService.cs:101`).
3. Anchors re-verified against current source:
   `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/ProductVariant.cs:125-142`
   (`ChangePrice`: ended-window check `:131`, guard `:132`, re-check `:134`, failure `:135-136`,
   assignment that keeps the discount `:139`, documented at `:116-120`) and `:191-192,203-211`
   (`GetEffectivePrice`, `ResolveEffectivePrice`); `VariantDiscount.cs:27` (the sealed record),
   `:70-71` (`EffectivePriceNotPositive`), `:215` (`ApplyTo`) and `:235,256` (the failures);
   `ProductVariantConfiguration.cs:59-114` (`OwnsOne(Discount)` at `:63-112`, the window and label
   columns at `:100-111`, optional navigation at `:114`); `Product.cs:602-630`
   (`SetDiscountOnAllVariants`: empty-set guard `:608-611`, every active variant validated
   `:613-617`, apply loop `:619-627`) and `:560-561,580-581,625-626` (`ProductVariantChanged` with
   the list price only), with `ProductInvariants.cs:114` unchanged; `CheckOutPreflight.cs:86-92`
   (`ResolvePricesAsync`, `GetUnitPricesAsync`) and `:98-100` (`OrderLinePricing` translation,
   boundary comment `:94-97`), with `OrderLinePricing.cs:22` unchanged;
   `CreateCheckoutSessionHandler.cs:129` (`EnsureChargeable`), with `GuestCheckOutHandler.cs:107`
   and `CheckOutHandler.cs:190` (before `AddAsync` at `:195`) unchanged; `OrderLine.cs:68`
   (`Savings`) with `:30,42,49` unchanged, ignored at `OrderLineConfiguration.cs:47`; `Order.cs:145-154`
   (`Total`, `Subtotal`, `ShippingCost`, `TaxAmount`), `:535-570` (`ApplyCharges`) and `:175`
   (`TotalSavings`, ignored at `OrderConfiguration.cs:119`); `user_sales_export.proto:123,126` and
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Exports/UserSalesExportService.cs:96-97`,
   with `product_variants.proto:106,109` unchanged; `ProductsController.cs:157-158`
   (`PricingManage`, `SupportsIfMatch`), with `ProductVariantsController.cs:132-133,149-150` and
   `CatalogPermissions.cs:29` unchanged; and
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:65-66` (`ProductsPolicy`,
   `TimeSpan.FromSeconds(60)`, comment `:63-64`).

## Revision (2026-12-08)
Re-verified against current source. The decision, the frozen pricing columns, the payment total rule
and the derived savings are unchanged. `Order` is now split across partial files, so `ApplyCharges`
lives in `Order.Checkout.cs` rather than `Order.cs`, and the order anchors in the live Decision moved.
Anchors inside the earlier dated revisions stay as written.

1. Anchors re-verified against current source:
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs:138-147` (`Total` `:138`,
   `Subtotal` `:141`, `ShippingCost` `:144`, `TaxAmount` `:147`) and `:168` (`TotalSavings`);
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.Checkout.cs:55-90`
   (`ApplyCharges`, which sets `ShippingCost`, `TaxAmount` and `Total` at `:84-87`).

## Revision (2026-12-18)
Re-verified against current source. The decision, the effective-price rule, the ended-discount
exemption, the pricing permission, the chargeable-total refusal and its position before the order is
added are unchanged; only anchors in the live sections moved. Anchors inside the earlier dated
revisions stay as written.

1. Anchors re-verified against current source:
   `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/ProductVariant.cs:38`
   (`Price`, the list price), `:133-150` (`ChangePrice`: ended-window check `:139`, guard `:140`,
   re-check `:142`, failure `:143-144`, assignment that keeps the discount `:147`, documented at
   `:125-128`) and `:199-200,211-219` (`GetEffectivePrice`, `ResolveEffectivePrice`);
   `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ProductsController.cs:160-161`
   (`PricingManage`, `SupportsIfMatch`), with `ProductVariantsController.cs:132-133,149-150`
   unchanged; `CheckOutHandler.cs:179` (`OrderQuoteApplier.Apply`) and `:186` (`EnsureChargeable`,
   comment `:183-185`, before `AddAsync` at `:191`), with `:89-91` (`ResolveAsync`) and `:100-102`
   (`QuoteChargesAsync`) unchanged; and `CreateCheckoutSessionHandler.cs:139` (`EnsureChargeable`),
   with `GuestCheckOutHandler.cs:107` unchanged.

## Revision (2026-12-24)
The pricing decision, the frozen columns and the wire contracts are unchanged. What moved is who writes
the order. The customer and the guest checkout each applied the quote, ran the chargeable-total refusal
and wrote the order in their own copy of the transaction. `OrderPlacement`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Checkout/OrderPlacement.cs:36`)
does it once for both: it applies the quote (`:115`), refuses a total the provider cannot charge
(`:122`), then adds the order (`:126`). Each checkout still fetches the prices and the quote itself, and
passes only the function that builds its order (`CheckOutHandler.cs:97-100`,
`GuestCheckOutHandler.cs:56`). The Decision is corrected in place.

## Related
- [ADR-006](006-database-per-service.md), [ADR-008](008-service-extraction-topology.md): each service
  owns its database, and cross-service copies are denormalized rather than joined.
- [ADR-007](007-grpc-extraction.md): `[ServiceContract]` purity, the rule that keeps the pricing
  method a contract and not a leak of Catalog's internals.
- [ADR-010](010-integration-event-schema-versioning.md): the event contract is unchanged, so no
  version bump and no upcaster.
- [ADR-035](035-optimistic-concurrency.md): the `If-Match` product ETag every discount endpoint takes,
  plus the `IRowVersioned` child overload the two variant endpoints use.
- [ADR-057](057-expand-contract-schema-evolution-gate.md): the discount columns are add-only.
- [ADR-083](083-crud-lifecycle-event-taxonomy.md): discount changes reuse `ProductVariantChanged` with
  the `Updated` state rather than minting a new event type.
- [ADR-114](114-internal-commands-durable-job-queue.md): the receipt that renders the struck price is
  a durable internal command, which is why it re-reads the order instead of trusting the event.
