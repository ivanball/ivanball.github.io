# ADR-068: Value Objects as Validated Domain Primitives

## Status
Accepted (2026-08-07). Revised 2026-08-31 (`Money`'s non-validating construction paths named, `Currency`'s
converter counted among the serialization annotations, `Address` added to the adopted set, and the Store/ADC
anchors refreshed). Revised 2026-09-03: `Event.OrganizerContactEmail` became `Email?`, the third ADC
adoption site, so ADC's Domain now holds no primitive email property and matches Store on that count (superseded 2026-11-23: Engagement's `Ticket.OrderEmail`
is a primitive email, see Revision below);
the record also notes why the validator, the length invariant and the column shape were all left
alone, following the Speaker precedent.
Revised 2026-09-25 (the shipped `OwnsAddress` helper named beside `OwnsMoney`: Store's `Customer.Address`
maps through it; the Store, ADC and `EntityTypeBuilderExtensions` anchors refreshed). As of
2026-10-01 Store follows that call with a second `OwnsOne` block that overrides the helper's unicode
facet (superseded 2026-10-21: that block is gone), and the `with`-expression path around the `Money` sugar is named (see Revision below).
Revised 2026-10-06: a serialized `Money.Zero()` now JSON round-trips, because both currency converters (superseded 2026-11-23: only the converter on the type remains) read the empty code back as the sentinel and `Money`'s JSON read refuses that sentinel beside a non-zero amount, so the 2026-10-01 round-trip flag is resolved; anchors refreshed. Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-19: the primitive Start/End exception names Store's discount window beside ADC's pairs, and the order rule is named per entity (Session uses its own strict-after rule; superseded 2026-12-06: Session and Store's window now delegate to the v1.336.0 `CommonInvariants` strict checks).
Revised 2026-10-21: `OwnsAddress` keeps the provider's Unicode default on its six columns (v1.247.0) and Store's `Customer.Address` maps through it alone, with no second `OwnsOne` override block; anchors refreshed.
Revised 2026-10-26: anchors refreshed after the v1.248.0 through v1.261.0 releases.
Revised 2026-10-28: Store's adoption now names `Order`'s four mapped `Money` values, the `Order` shipping and billing `Address` mappings and the primitive guest `Order.ContactEmail`, and the `Money` JSON constructor's missing-currency refusal (v1.261.0) is recorded; anchors refreshed.
Revised 2026-11-23: `Currency` has a single JSON converter since v1.304.0 removed the API-layer one, `AddAPI` registers no value-object JSON converter, ADC's `Ticket.OrderEmail` is recorded as a primitive email beside Store's `Order.ContactEmail`, and ADC's four `User` factories are named; anchors refreshed.
Revised 2026-11-30: `DateRange`, `DateTimeRange` and `PhoneNumber` (with `PhoneNumberInvariants` and both phone converters) are removed in MMCA.Common v1.323.0, leaving four value objects, each with a production consumer; see Revision below.
Revised 2026-11-30 (v1.324.0): `EmailRules<T>` and the UI's `OptionalEmailAttribute` check the format
through `EmailInvariants.EnsureEmailIsValid`, the `Email` factory's own check, and fail under its code
`Email.InvalidFormat`; rule sets take a `codePrefix` for per-rule codes, and FluentValidation's default
codes never reach the wire; see Revision (2026-11-30, v1.324.0) below.
Revised 2026-12-06: `Money.Create` refuses an amount with more decimal places than the currency's
`MinorUnits` (v1.330.0, public check v1.336.0), `OwnsMoney` and Store's nested `SpecialPrice` mapping
throw on a non-empty unknown currency code instead of falling back to the sentinel (v1.330.0), and
Store's gRPC `MoneyFromWire` refuses an excess-scale amount; Store adopts the public scale check,
and Session's and Store's Start/End order checks delegate to the v1.336.0 `CommonInvariants` ones;
anchors refreshed.
Revised 2026-12-08: `EmailRules<T>` caps its length rule at `EmailInvariants.MaxLength` (v1.336.0),
the validation wire-code synthesis is recorded in full (rule-word table, the `.Invalid` fallback,
and the validation gate's `Request.` strip, v1.330.0), and Store's `Order` adoption is re-pointed into its partial-class
files; anchors refreshed.
Revised 2026-12-18: the Decision and Rationale limit the validation guarantee to the factories, since the
JSON round-trip constructors of `Email` and `Address` do not re-validate, and the Helpdesk trade-off is narrowed to the four value
objects (Helpdesk does use a smart enumeration and a wrapper identifier); anchors refreshed after the
v1.342.0 through v1.346.0 releases.

## Context
A domain model has two kinds of small type: the **identity** of a thing, and a **value** the thing
carries. ADR-048 recorded the identity half: identifiers stay primitives named through a global-using
alias, and the strongly-typed wrapper struct was considered and rejected because an identifier crosses
EF keys, JSON payloads, OpenAPI schemas, proto messages and URLs constantly, where a wrapper buys
converters at every hop and no invariant in return. ADR-115 later added the wrapper struct as an
opt-in framework capability (its JSON converter factory is registered in `AddAPI` at
`Source/Presentation/MMCA.Common.API/DependencyInjection.cs:69`) while keeping the aliases the
default, so ADR-048's verdict still governs identifiers unless a team opts in.

The value half was never recorded, even though the framework ships a full set of them in
`Source/Core/MMCA.Common.Shared/ValueObjects/` and both production apps consume them. Left as bare
primitives, an email is a `string` that every caller re-validates, a price is a `decimal` whose
currency lives in a second column that nothing keeps in step, and a range is two dates with the
ordering rule restated per aggregate. These are exactly the cases a wrapper earns its cost: the type
exists to check the invariant in one place, not to rename a primitive.

So the workspace makes the **opposite** call for values that it makes for identifiers, and the
asymmetry is the decision worth recording.

## Decision
Model a domain value that carries an invariant as an **immutable record value object with a
`Result`-returning factory**; keep identifiers primitive (ADR-048).

- **One abstract record base, and structural equality is the whole of it.** `ValueObject` is a
  memberless `public abstract record` (`Source/Core/MMCA.Common.Shared/ValueObjects/ValueObject.cs:8`):
  no `GetEqualityComponents()` override, no hand-written `Equals`/`GetHashCode`, because the record
  compiler generates equality over the declared properties. Four sealed types derive from it:
  `Address` (`Address.cs:16`), `Currency` (`Currency.cs:16`), `Email` (`Email.cs:16`) and `Money`
  (`Money.cs:22`).
- **The constructor is private; the factory returns `Result<T>`.** `Email.Create` (`Email.cs:33`),
  `Address.Create` (`Address.cs:69`) and `Money.Create` (`Money.cs:104`) are the **validating
  entrance**, and for `Email` and `Address` they are also the only public entrance at all; `Currency` is a closed
  set resolved by `Currency.FromCode` (`Currency.cs:53`). This is ADR-013 applied below the aggregate: an
  invalid value handed to a factory is a failed `Result`, never an exception and never a
  constructed-but-wrong instance. That guarantee covers the factories, not every construction path.
  The private `[JsonConstructor]` of `Email` (`Email.cs:22-23`) and of `Address` (`Address.cs:42-57`)
  assigns its arguments unchecked, so a deserialized instance is only as valid as its payload.
  `Money` goes further, deliberately: it also exposes public construction sugar that composes
  already-valid parts and so skips `Create` entirely, `Money.Zero()` (`Money.cs:210`), `Money.Zero(Currency)`
  (`:215`), `operator *` (`:164-165`) and `Multiply` (`:192`). The fitness rule below governs the `Create` name
  only and says so in its own contract (`ArchitectureRules.Entities.cs:49-51`), so nothing stops a value
  object from shipping such a path. The sugar itself takes no raw string, and the `None` sentinel is
  `internal` (`Currency.cs:25`), but that does not make `Currency` sealed against unchecked values:
  `Currency.Code` (`Currency.cs:40`) and `Money.Amount`/`Money.Currency` (`Money.cs:38,42`) are public
  `init` accessors, shipped in the public API with the two record clone methods
  (`Source/Core/MMCA.Common.Shared/PublicAPI.Shipped.txt:988,995,997,1345,1351`), so an external
  `with` expression (`Currency.Usd with { Code = "XYZ" }`, `Money.Zero() with { Amount = 5m }`)
  produces a currency `FromCode` never checked or a non-zero `None`-currency `Money` without going
  through `Create`. The JSON guard described under serialization below does not close this path,
  because it runs only when a payload is deserialized.
- **`Money.Create` also enforces the currency's minor units.** Each `Currency` carries
  `MinorUnits` (`Currency.cs:46`, 2 for USD and EUR, set through the private constructor at `:33`),
  a get-only property with no `init`, so a `with` expression cannot change it. `Create` refuses an
  amount whose value needs more decimal places than that with `Money.ExcessScale` (declared at
  `Money.cs:34`, enforced at `:111-116`; trailing zeros do not count, so 10.500 USD is accepted and
  10.005 USD is refused), which keeps the in-memory value equal to what the `decimal(18,2)` column
  stores. The rule shipped as a breaking change in v1.330.0 (`MMCA.Common/CHANGELOG.md:382`), whose
  entry also states that request DTOs carrying `Money` need the same rule in their validators; the
  check is public as `Money.FitsScale(decimal, int)` (`Money.cs:132`) and
  `Money.FitsCurrencyScale()` (`:143`), added in v1.336.0 (`MMCA.Common/CHANGELOG.md:224`). Store
  already runs it: its request-DTO price rules
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/Validation/ProductVariantValidationRules.cs:57,104`),
  `ProductInvariants` (`.../Catalog.Domain/Products/ProductInvariants.cs:139`), the discount's special
  price (`.../Catalog.Shared/Products/VariantDiscount.cs:172`) and the shipping settings
  (`.../Sales.Application/Orders/Charges/ShippingSettings.cs:36,39`, through `Money.FitsScale`). The sugar
  cannot produce excess scale from inputs that already fit (an `int` multiplier, a sum of two fitting
  amounts), so three paths stay unchecked: the `[JsonConstructor]` (its scale gap is documented at
  `Money.cs:138-139`), EF materialization, and a `with { Amount = ... }` expression through the
  public `init`.
- **That factory shape is fitness-enforced, not conventional.** `ArchitectureRules.DomainFactoriesReturnResult`
  (`Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Entities.cs:53-79`) walks every
  concrete class in the Domain and Shared layers and fails the build when a public static `Create`
  exists with no overload returning `Result<TSelf>`, generalizing the aggregate-root rule to value
  objects, following the ADR-015 fitness-function approach.
- **Shared constraints live in a static `*Invariants` class beside the type.**
  `EmailInvariants.EnsureEmailIsValid` (`EmailInvariants.cs:23`) and
  `AddressInvariants.EnsureAddressLine1IsValid` (`AddressInvariants.cs:52`, composed through
  `Result.Combine` at `Address.cs:77-78`) hold the checks, and the same classes own the length
  constants that EF configurations and FluentValidation validators reuse instead of restating:
  `EmailInvariants.MaxLength` (`EmailInvariants.cs:14`) and the six address field lengths
  (`AddressInvariants.cs:12-27`). The split is applied **where the constraint is shared**, not
  universally: `Money` and `Currency` keep their checks inline in the factory (`Money.cs:108-116`,
  `Currency.cs:55-60`).
- **Two EF mapping shapes, chosen by whether adoption is a schema change.** A multi-field value maps as
  an **owned type**: the shipped `OwnsMoney` helper
  (`Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeBuilderExtensions.cs:66`)
  flattens `Money` into a `decimal(18,2)` amount column (precision pinned at `:81`) plus a
  three-character non-unicode ISO 4217 code column (`:84-93`) and sets the navigation's requiredness
  from one parameter (`:96`). Its sibling
  `OwnsAddress` (`:138`, shipped in v1.192.0, `MMCA.Common/CHANGELOG.md:3767`) flattens `Address` into
  six columns whose lengths come from `AddressInvariants` and of which only `AddressLine1` is required
  (`:149-172`); they keep the provider's Unicode default (`nvarchar` on SQL Server), because `Address`
  accepts free text in any script (contract at `:118-126`; the forced non-unicode facet was removed
  as a breaking change in v1.247.0, `MMCA.Common/CHANGELOG.md:2054`). It names the columns from an
  optional prefix (`AddressLine1`, `AddressCity`, and so on by default, `:140`, joined at `:192-195`)
  and defaults the navigation to optional (`:141`, applied at `:175`). A single-string value
  maps through `HasConversion` instead, so the backing column stays a plain string column and adopting
  the value object on a property that used to be a `string` is not a migration: `EmailValueConverter`
  and `NullableEmailValueConverter`
  (`Source/Core/MMCA.Common.Infrastructure/Persistence/Conversions/EmailValueConverter.cs:33,60`).
  Column facets stay at the call site.
- **`Currency.None` is a sentinel, and materialization never yields null.** The sentinel is
  `internal static readonly Currency None = new(string.Empty, minorUnits: 2)` (`Currency.cs:25`); `Money.Zero()`
  carries it (`Money.cs:210`), `Money.Create` rejects it so an external caller must always name a real
  currency (`Money.cs:108-109`), and addition treats it as the identity element so a zero seed can
  accumulate into any currency (`Money.cs:199-206`). Because the write leg can therefore persist an
  empty code, `OwnsMoney`'s read leg maps an EMPTY code back to the sentinel rather than through a
  null-forgiving `.Value!` (`EntityTypeBuilderExtensions.cs:27,87-88`). A NON-EMPTY code outside
  `Currency.All` throws `InvalidOperationException` naming the code through `UnknownStoredValue.Throw`
  (`:89`) instead of turning a foreign-currency amount into a currency-less one (contract documented
  at `:39-48`). The contract calls such a code one the write leg cannot produce, but the write leg
  persists `currency.Code` as-is (`:86`), so a `Currency.Usd with { Code = "XYZ" }` value saved
  through EF is written and then refused on the next read (shipped as a breaking change in v1.330.0,
  `MMCA.Common/CHANGELOG.md:390`). Both legs are regression-covered
  (`Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Configuration/OwnsMoneyTests.cs:120`, `:141`).
- **Every serialization boundary is declared explicitly.** `Money`, `Email` and `Address` are
  `[DataContract]` with ordered `[DataMember]` members (`Money.cs:21,37,41`, `Email.cs:15,19`,
  `Address.cs:15,19-40`) and each carries a private `[JsonConstructor]` round-trip constructor
  (`Money.cs:61`, `Email.cs:22`, `Address.cs:42`) so a materializer rebuilds the value without reopening the factory; `AddAPI`
  registers the XML `DataContractSerializer` formatters
  (`Source/Presentation/MMCA.Common.API/DependencyInjection.cs:71`) and no JSON converter for these
  value objects: its `AddJsonOptions` block (`:58-70`) adds only the enumeration and strongly-typed
  identifier factories (`:63`, `:69`). `Currency` instead serializes as its bare code through the one
  converter attached to the type itself (`Currency.cs:15,85`), which serves MVC model binding and the
  non-MVC paths (cache, outbox, integration events, typed clients) alike, so they all fail the same
  way (`Currency.cs:77-78`). That converter reads an empty code back as the `None` sentinel
  (`Currency.cs:98-99`), so a serialized `Money.Zero()` round-trips. Because the
  `[JsonConstructor]` bypasses `Create`, `Money` implements `IJsonOnDeserialized` (`Money.cs:22,82-88`)
  and throws `JsonException` when a non-zero amount arrives with the sentinel (shipped in v1.232.0,
  `MMCA.Common/CHANGELOG.md:2358`), and the `[JsonConstructor]` itself throws `JsonException` when the
  currency is missing or `null` (`Money.cs:62-71`, shipped in v1.261.0, `MMCA.Common/CHANGELOG.md:1786`),
  so a malformed payload is a 400 rather than a 500 from an `ArgumentNullException`. Neither JSON
  guard checks the minor-unit scale, so a deserialized `Money` may carry an amount `Create` would
  refuse; `FitsCurrencyScale()` is the check a caller runs (`Money.cs:138-143`).
- **gRPC is mapped by hand, not inferred.** `Money` crosses a service boundary as a purpose-built
  `MoneyV1` message with a **string** amount (proto has no decimal) and a currency code
  (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Contracts/Protos/product_variants.proto:115,117,120`),
  translated by `MoneyFromWire`
  (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Contracts/ProductVariantServiceGrpcAdapter.cs:194`)
  and `MoneyToWire` (`:225`).
  `MoneyFromWire` honors the empty-code sentinel only when the amount is also zero (`:203-208`),
  builds every other value through `Money.Create`, so an amount with excess scale is refused and
  never rounded (`:216-217`, documented at `:187-190`), and returns null for a malformed amount. A
  null effective price makes the calling loop skip that entry rather than fail the whole batch
  (`:121-125`); a null list price keeps the entry and falls back to the effective price (`:132`,
  `:136`).
- **Adoption is real but partial.** Store maps `ProductVariant.Price`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/ProductVariant.cs:38`) with
  `OwnsMoney` (`.../Catalog.Infrastructure/Persistence/EntityConfiguration/ProductVariantConfiguration.cs:57`),
  and `Order.Total` (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs:138`)
  with its `Subtotal`, `ShippingCost` and `TaxAmount` siblings (`:141,144,147`) are all seeded with
  `Money.Zero()` in the private constructor (`:298`, seeds at `:301-304`). `Order` is a partial
  class (`Order.cs:42`) whose creation and checkout paths live in sibling files. Once the lines are
  added, `CreateCore` (`Order.Lifecycle.cs:80`) re-seeds three of them: `Subtotal` becomes a copy of
  `Total` (`with { }`, `:135`), and `ShippingCost` and
  `TaxAmount` become zeros in the order's own currency (`Money.Zero(order.Total.Currency)`, not the
  `Currency.None` sentinel; `:136-137`). `Total` accumulates through
  `Money.Add` as lines are added (`:124`, assigned back at `:128`) and is recomposed by `ApplyCharges`
  (`Order.Checkout.cs:55`) as subtotal plus shipping plus tax, again through `Money.Add` (`:75`,
  `:79`, assigned at `:87`). All four map `required: false`
  (`OrderConfiguration.cs:104,109-111`) alongside
  `OrderLine.UnitPrice` (`OrderLineConfiguration.cs:28`) and `OrderLine.ListPrice`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/OrderLine.cs:42`, mapped at
  `OrderLineConfiguration.cs:33`). Store Sales also types `Order.ShippingAddress` and
  `Order.BillingAddress` as the framework `Address` (`Address?`, `Order.cs:94,98`) and maps them through
  `OwnsAddress` with the `Shipping` and `Billing` column prefixes (`OrderConfiguration.cs:39-40`; the
  `ShippingLine1`, `BillingCity` and sibling columns arrive in migration
  `Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/Migrations/20261025021650_AddGuestOrdersAndShippingLabels.cs`).
  Store Identity types `Customer.Address` as the
  framework `Address`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Customers/Customer.cs:40`) and maps
  `Customer.Email` through `EmailValueConverter` (`CustomerConfiguration.cs:34`) with `Customer.Address`
  through the shipped `OwnsAddress` helper under its default prefix (`CustomerConfiguration.cs:41`),
  as the customer's only `Address` mapping, and
  `User.Email` the same way as `Customer.Email` (`UserConfiguration.cs:35-36`). Store keeps one primitive
  email: the guest order's `Order.ContactEmail` is a `string?` (`Order.cs:82`) stored as a plain string
  column (`OrderConfiguration.cs:28-30`) and checked by `OrderInvariants.EnsureContactEmailIsValid`
  (`.../Sales.Domain/Orders/OrderInvariants.cs:175-186`), which calls `Email.Create` (`:180`) but keeps
  the string.
  ADC types `User.Email` as `Email`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs:58`), and every factory
  that builds a `User` validates through `Email.Create` before the constructor: `Create` (`:228`,
  `Email.Create` at `:236`, constructor at `:253`), the social-login path `CreateExternal` (`:279`,
  `:287`, `:299`), `CreateFromInvitation` (`:328`, `:330`) and `CreateServiceAccount` (`:366`,
  `:369`). It maps with
  the same converter (`.../Identity.Infrastructure/.../UserConfiguration.cs:22`), and ADC maps two
  optional Conference emails through `NullableEmailValueConverter`: a speaker's
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs:43`, mapped at
  `.../Conference.Infrastructure/Persistence/EntityConfiguration/Speakers/SpeakerConfiguration.cs:43`)
  and an event's organizer contact
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs:63`, validated
  through `Email.Create` on both the create and update paths (`:194`, `:274`) and assigned at
  `:148,299`, mapped at
  `.../Conference.Infrastructure/Persistence/EntityConfiguration/Events/EventConfiguration.cs:68-70`).
  ADC still keeps one primitive email, the same shape as Store's guest-order `ContactEmail` named
  above: Engagement's `Ticket.OrderEmail` is a `string?`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Tickets/Ticket.cs:73`), validated
  through `Email.Create` (`Tickets/TicketInvariants.cs:130`, `Ticket.cs:440` inside `NormalizeEmail`
  at `:435`) but stored and carried
  as a string. A Conference question answer of email type is likewise accepted or refused through
  `Email.Create` and stored as submitted
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Questions/QuestionInvariants.cs:209-215`),
  but it is a generic answer value, not an email property. For the organizer contact itself, two
  details are worth recording because they look like leftovers and are not: the column is unchanged
  (`nvarchar(255)`, still nullable) so the conversion needed no migration, and
  `EventOrganizerContactEmailRules`
  (`.../Conference.Application/Events/Validation/EventValidationRules.cs:115`, included at `:243`) plus
  `EventInvariants.OrganizerContactEmailMaxLength`
  (`.../Conference.Domain/Events/EventInvariants.cs:40`) were both kept, exactly as the Speaker
  precedent kept its own: the request-side validator still guards the wire string before it reaches
  `Email.Create`, and the length invariant still drives the column width. The DTO maps back out
  through `EventDTOMapper.NullableEmailToString`
  (`.../Conference.Application/Events/DTOs/EventDTOMapper.cs:55`), the twin of the speaker mapper's
  (`.../Speakers/DTOs/SpeakerDTOMapper.cs:65`). `Money`, `Email` and `Address` are
  adopted, with `Currency` riding along inside `Money`, so every value object the framework ships has
  a production consumer; MMCA.Helpdesk adopts none of them at all.
  **Documented exception (ADC, user decision 2026-10-06).** ADC's `Event.VenueAddress` and
  `Activity.VenueAddress`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs:49`,
  `Activities/Activity.cs:45`) stay one free-text string on purpose: a display line that carries the
  venue name, with no invariant beyond its length
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Events/EventConfiguration.cs:53-54`),
  so the structured `Address` would impose a shape the data does not have. ADC's Start/End pairs stay
  primitive too (`Events/Event.cs:33-36`, `Activities/Activity.cs:33-36`, `Sessions/Session.cs:31-34`):
  their only rule is order, enforced for Event and Activity by
  `CommonInvariants.EnsureEndIsNotBeforeStart` (`Events/EventInvariants.cs:158`,
  `Activities/ActivityInvariants.cs:96`) and for Session by the strict-after
  `SessionInvariants.EnsureEndsAtIsAfterStartsAt` (`Sessions/SessionInvariants.cs:150`, called at
  `Sessions/Session.cs:215` and `:284`), which delegates to the framework's
  `CommonInvariants.EnsureEndIsAfterStart` (`:151`, added in v1.336.0, `MMCA.Common/CHANGELOG.md:225`),
  and the framework ships no range value object to map them with. The
  same holds in Store, so the Start/End half of this exception is not ADC-only: Store's
  `VariantDiscount` keeps its activation window as two primitive `DateTimeOffset?` properties
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/VariantDiscount.cs:93`,
  `:96`), ordered by the private `EnsureWindowIsOrdered` (`:266`), a thin wrapper over the
  framework's `CommonInvariants.IsEndAfterStart` (`:267`).

## Rationale
- **The invariant belongs to the type, not to every caller.** A `string` email can be validated in one
  handler and not the next; for an `Email` the only public entrance is a factory that returns a failure
  instead (`Email.cs:33-44`), so code that builds one cannot skip the check. That factory-only
  public entrance is the same invariant-over-discipline posture the framework takes elsewhere
  (ADR-015), applied one level below the aggregate. The private `[JsonConstructor]`
  (`Email.cs:22-23`) is the gap in it: the JSON round-trip path assigns the string without
  re-validating, so a deserialized `Email` is only as valid as its payload.
- **Amount and currency are one value, so they are one type.** Two loose columns can drift; `Money`
  makes a currency mismatch a `Result` failure at the point of arithmetic (`Money.cs:175-186`) rather
  than a silently wrong total, and the currency also fixes how many decimal places the amount may
  carry, so `Create` refuses a sub-cent amount the column would silently round (`Money.cs:111-116`).
- **Records give equality for free.** Value semantics ("two addresses with the same fields are the same
  address") is exactly what a positional-free `record` already generates, so the base type can be empty
  and no per-type equality code has to be reviewed for a missed field.
- **The asymmetry with ADR-048 is the point.** An identifier's only rule is uniqueness, and it crosses
  a serialization, schema or key boundary at nearly every hop, so wrapping it is pure friction. A
  domain value's rule is the reason the type exists, and it crosses those same boundaries rarely and
  through mappings worth writing once. Same mechanism, opposite verdict, because the cost/benefit
  genuinely inverts.
- **A sentinel beats null for an absent currency.** `Currency.None` keeps `Money.Zero()` usable as an
  accumulator seed and keeps every read path non-nullable; a null currency inside a materialized
  `Money` is a `NullReferenceException` waiting for the first read, which is precisely the failure
  `OwnsMoney`'s fallback exists to prevent (`EntityTypeBuilderExtensions.cs:39-48`). The sentinel is
  reserved for the empty code: an unknown non-empty code is a foreign value, not an absent one, so
  the read leg refuses it rather than mapping it to `None`.
- **Ship the mapping, do not repeat it.** `OwnsMoney`, `OwnsAddress` and the two email converters put the
  round-trip contract in one reviewed place, so a new entity configuration is one call rather than a
  copied lambda pair that may or may not carry the sentinel fallback, or a copied six-property block
  whose lengths may or may not match `AddressInvariants`. The helpers extend `EntityTypeBuilder` only,
  so a value nested inside another owned type still needs the block by hand: Store's
  `VariantDiscount.SpecialPrice` repeats the `Money` mapping with its own sentinel fallback and the
  same unknown-code throw
  (`.../Catalog.Infrastructure/Persistence/EntityConfiguration/ProductVariantConfiguration.cs:24,37-41,79-96`,
  the throw called at `:91`, reason stated at `:74-78`).

## Trade-offs
- **The pattern is not uniformly applied.** Only two of the four types (`Email`, `Address`) have a
  companion `*Invariants` class; `Money` and `Currency` inline their checks. The two multi-field
  values each have a shipped owned-type helper (`OwnsMoney`, `OwnsAddress`), the single-string
  `Email` maps through its converters, and `Currency` is persisted only inside `Money`. All four
  carry a serialization attribute, and not the same one: three are `[DataContract]`/`[DataMember]`
  (`Money`, `Email`, `Address`) while `Currency` carries
  `[JsonConverter(typeof(CurrencyJsonConverter))]` (`Currency.cs:15`).
- **Nothing gates that a domain value uses a value object.** The `Create`-returns-`Result` rule is
  fitness-enforced, but no rule says a new email field must be `Email` rather than `string`. Store's
  `Order.ContactEmail` (`Order.cs:82`) and ADC's `Ticket.OrderEmail` (`Ticket.cs:73`) are the visible
  consequence: each is validated through `Email.Create` (`OrderInvariants.cs:180`,
  `TicketInvariants.cs:130`) yet stored and carried as a `string`.
  MMCA.Helpdesk is not evidence either way. It uses none of the four value objects, but its Tickets
  module holds no email or money field that would call for one, and it is not all primitives:
  `Ticket.Status` is the smart enumeration `TicketLifecycle`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/Ticket.cs:37`,
  `TicketLifecycle.cs:21`) and its comments are keyed by the ADR-115 wrapper `TicketCommentId`
  (`.../MMCA.Helpdesk.Tickets.Shared/Tickets/TicketCommentId.cs:19`).
- **Read legs trust the column.** The non-nullable converters materialize through `.Value!`
  (`EmailValueConverter.cs:41`), which is sound for anything EF wrote and unsound for a value inserted
  by a manual script or data fix; the contract is documented rather than defended
  (`EmailValueConverter.cs:24-31`).
- **The currency set is closed in code.** `Currency.All` is `USD` and `EUR` (`Currency.cs:66-70`), so
  supporting a third currency is a framework change and a release, not configuration.
- **`Money` keeps a throwing operator.** `operator +` throws `InvalidOperationException` on a currency
  mismatch (`Money.cs:152-158`), which is the one place the value objects step outside the ADR-013
  posture; `Money.Add` is the `Result`-returning path callers are steered to (`Money.cs:175`).
- **gRPC costs a hand-written mapping per value.** There is no automatic proto projection, so every
  value object that has to cross a service boundary needs its own wire message and translation pair,
  the same class of friction ADR-048 declined to pay for identifiers.

## Revision (2026-10-01)
No decision changed; four statements were corrected and anchors refreshed. (1) The `Money` sugar
paragraph claimed an external caller cannot assemble a `Money` whose currency was never checked.
`Currency.Code` (`Currency.cs:34`) and `Money.Amount`/`Money.Currency` (`Money.cs:31,35`) are public
`init` accessors in the shipped API (`PublicAPI.Shipped.txt:550,556,558,732,738`), so a `with`
expression bypasses `FromCode` and `Create`; the Decision now says so. (2) Store's `Customer.Address`
maps through `OwnsAddress` (`CustomerConfiguration.cs:42`) and then a second `OwnsOne` block
(`:47-55`) sets all six columns `IsUnicode()`, so the Status no longer says no consumer hand-writes an
`Address` block. (3) `OwnsMoney` extends `EntityTypeBuilder` only, so Store hand-maps the nested
`VariantDiscount.SpecialPrice` (`ProductVariantConfiguration.cs:56-75`); the Rationale records it. (4)
`DateRange` and `DateTimeRange` have no `*Invariants` class and no converter, so the Trade-offs no
longer say they ship with both, and "the two multi-field values" became two of four. Context and
Related now cite ADR-115 (wrapper structs opt-in, aliases default; `DependencyInjection.cs:65`). Not
yet recorded above and flagged here: a `Money.Zero()` serializes its currency as `""`
(`Currency.cs:92`) and `CurrencyJsonConverter.Read` throws on it because `FromCode` rejects an empty
code (`Currency.cs:43-44,83-85`), so a `None`-currency `Money` does not JSON round-trip. Anchors
refreshed: `CHANGELOG.md:1098`, `DependencyInjection.cs:54,67`, `CustomerConfiguration.cs:33`,
`EventValidationRules.cs:59,182`, `product_variants.proto:115,117,120` and adapter `:190,221,199-204,121-125`.

## Revision (2026-10-06)
No decision changed. (1) The 2026-10-01 round-trip flag no longer holds: both currency converters
read the empty code back as the sentinel (`Currency.cs:88-89`, `CurrencyJsonConverter.cs:26-27`), and
`Money`'s JSON read throws `JsonException` for a non-zero amount carrying it (`Money.cs:70-76`,
v1.232.0, `CHANGELOG.md:30`); the serialization bullet now says so, and the Decision notes that this
guard does not cover the `with`-expression path. (2) `OwnsMoney` pins the amount to `decimal(18,2)`
(`EntityTypeBuilderExtensions.cs:78`); the EF mapping bullet records it. (3) The ADC documented
exception paragraph sat under the Rationale heading while the Trade-offs pointed to "Adoption is real
but partial"; it now closes that Decision bullet. (4) The ADC social-login path is named
(`CreateExternal`, `User.cs:264`). Anchors were re-verified against current source across Common,
Store and ADC, including the `Currency.cs`, `Money.cs`, `PublicAPI.Shipped.txt`,
`EntityTypeBuilderExtensions.cs`, `OwnsMoneyTests.cs:120` and `CHANGELOG.md:1439` anchors.

## Revision (2026-10-07)
Re-verified against current source. No decision changed and no behavior, default, count or adoption
site moved; only line anchors drifted. (1) Anchors re-verified against current source: the `Money`
JSON-read refusal bullet sits at `MMCA.Common/CHANGELOG.md:55` (inside `[1.232.0]`), the
`OwnsAddress` bullet at `MMCA.Common/CHANGELOG.md:1464` (inside `[1.192.0]`), the ADC
`OrganizerContactEmail` conversion at `EventConfiguration.cs:64-66` and the ADC `VenueAddress`
length at `EventConfiguration.cs:49-50`.

## Revision (2026-10-19)
No decision changed; the classification of every repo holds. Two statements in the documented
exception were narrower or broader than the code: (1) the primitive Start/End half is not ADC-only, since
Stores `VariantDiscount` keeps `StartsOn`/`EndsOn` as primitives
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/VariantDiscount.cs:84`, `:87`),
so the exception and the Trade-offs candidate list now name it; (2) `CommonInvariants.EnsureEndIsNotBeforeStart`
guards Event and Activity only, while Session uses the strict-after
`SessionInvariants.EnsureEndsAtIsAfterStartsAt`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionInvariants.cs:149`).

## Revision (2026-10-21)
Re-verified against current source. No decision changed; the value-object set, the factory shape, the
`OwnsMoney` mapping and every adoption site hold. One mapping fact moved and anchors drifted.
(1) `OwnsAddress` no longer forces `IsUnicode(false)`: its six columns take the provider's Unicode
default (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeBuilderExtensions.cs:114-118`,
v1.247.0, `MMCA.Common/CHANGELOG.md:70`), and the EF mapping bullet now says so. `OwnsMoney`'s code
column stays non-unicode (`EntityTypeBuilderExtensions.cs:86`). (2) Store's `Customer.Address` maps
through `OwnsAddress` alone
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Infrastructure/Persistence/EntityConfiguration/CustomerConfiguration.cs:42`);
the second `OwnsOne` block with its `IsUnicode()` override is gone, so the Decision no longer
describes it and the 2026-10-01 Status note about it no longer holds. (3) The ADR-015 reference is
worded as the fitness-function approach the rule follows
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Entities.cs:53`),
since ADR-015 records the mechanism in general rather than this rule. (4) Anchors re-verified against
current source: `PublicAPI.Shipped.txt:575,581,583,771,777`; `EntityTypeBuilderExtensions.cs:133`
(`OwnsAddress`), `:135-136`, `:142-168`, `:170`, `:187-190`; `MMCA.Common/CHANGELOG.md:374` (inside
`[1.232.0]`) and `:1783` (inside `[1.192.0]`); ADC `User.cs:234,250` and `CreateExternal` at
`:276`, `:284,295`; `Speaker.cs:41`.

## Revision (2026-10-26)
Re-verified against current source. No decision changed; the value-object set, the factory shape,
the `Money` sugar and `with`-expression paths, the `Currency.None` sentinel handling, the JSON-read
refusal, the shipped mapping helpers and every adoption site hold. Only line anchors drifted.
(1) Anchors re-verified against current source:
`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Money.cs` `[JsonConstructor]` at
`:55`, `OnDeserialized` at `:76-82`, `Create` at `:91` with the `None` rejection at `:95-96`,
`operator +` at `:108-114`, `operator *` at `:120-121`, `Add` at `:131` with the mismatch failure
through `:139`, `Multiply` at `:148`, `AddUnchecked` at `:155-162`, `Zero()` at `:166` and
`Zero(Currency)` at `:171` (`:21`, `:22`, `:31-36` unchanged);
`MMCA.Common/Source/Core/MMCA.Common.Shared/PublicAPI.Shipped.txt:576,582,584,772,778`;
`MMCA.Common/CHANGELOG.md:1998` (inside `[1.192.0]`), `:285` (inside `[1.247.0]`) and `:589`
(inside `[1.232.0]`); ADC
`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs:53`, `Email.Create` at
`:235` and `:285`, `new User(...)` at `:251` and `:296`, `CreateExternal` at `:277`.

## Revision (2026-10-28)
Re-verified against current source. No decision changed; the value-object set, the factory shape,
the `Money` sugar and `with`-expression paths, the `Currency.None` sentinel handling, the shipped
mapping helpers and every ADC adoption site hold. Store's adoption grew and one serialization guard
was missing from the record.
(1) Store's `Order` now carries four mapped `Money` values, not one: `Total`, `Subtotal`, `ShippingCost` and
`TaxAmount`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs:111,114,117,120`), all
seeded with `Money.Zero()` in the private constructor (`:239-242`), with `CreateCore` then setting
`Subtotal` to a copy of `Total` and `ShippingCost` and `TaxAmount` to currency-bearing zeros
(`:362-364`), and mapped through `OwnsMoney` with `required: false`
(`.../Sales.Infrastructure/Persistence/EntityConfiguration/OrderConfiguration.cs:103,108-110`);
`Total` is recomposed at checkout through `Money.Add` (`Order.cs:505-517`). The adoption bullet now
names all four.
(2) `Order.ShippingAddress` and `Order.BillingAddress` are a second Store `Address` site
(`Order.cs:70,74`), mapped through `OwnsAddress` with the `Shipping` and `Billing` prefixes
(`OrderConfiguration.cs:38-39`, migration `20261025021650_AddGuestOrdersAndShippingLabels`). The
"only `Address` mapping" wording now applies to `Customer` alone.
(3) Store no longer matches ADC on primitive emails: the guest order's `Order.ContactEmail` is a
`string?` (`Order.cs:59`, plain column at `OrderConfiguration.cs:28-30`), validated through
`Email.Create` inside `OrderInvariants.EnsureContactEmailIsValid`
(`.../Sales.Domain/Orders/OrderInvariants.cs:168-179`, `:173`). The adoption bullet and the
"Nothing gates" trade-off now name it.
(4) Since v1.261.0 the `Money` `[JsonConstructor]` throws `JsonException` for a missing or `null`
currency (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Money.cs:55-61`,
`MMCA.Common/CHANGELOG.md:60`); the serialization bullet now records it beside the
`IJsonOnDeserialized` guard.
(5) Anchors re-verified against current source:
`MMCA.Common/Source/Core/MMCA.Common.Shared/PublicAPI.Shipped.txt:586,592,594,785,791`;
`MMCA.Common/CHANGELOG.md:2041` (inside `[1.192.0]`), `:328` (inside `[1.247.0]`) and `:632`
(inside `[1.232.0]`); `Order.cs:236` (private constructor), `:351,355`;
`.../Conference.Application/Speakers/DTOs/SpeakerDTOMapper.cs:65`.

## Revision (2026-11-23)
Re-verified against current source. No decision changed; the value-object set, the factory shape,
the `Money` sugar and `with`-expression paths, the `Currency.None` sentinel handling, the JSON-read
refusals, the shipped mapping helpers and the Store adoption sites hold. The JSON converter count, the
`AddAPI` registrations and the ADC adoption record moved.
(1) `Currency` has one JSON converter, not two: the API-layer `CurrencyJsonConverter` was removed as a
breaking change in v1.304.0 (`MMCA.Common/CHANGELOG.md:245`, inside `[1.304.0]`), and the converter attached to the type
(`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Currency.cs:15,75`) serves MVC
and the non-MVC paths alike (`:67-68`) and reads the empty code as the sentinel (`:88-89`). The
serialization bullet now says so, and the earlier Status sentence for 2026-10-06 carries a
superseded marker on its two-converter phrase.
(2) `AddAPI` registers no JSON converter for these value objects: `AddJsonOptions`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:55-67`) adds only
`EnumerationJsonConverterFactory` (`:60`) and `StronglyTypedIdJsonConverterFactory` (`:66`), with the
XML formatters at `:68` and the doc comment stating that `Currency` carries its own converter in
Shared (`:31-32`). The serialization bullet no longer says `AddAPI` registers the JSON converter.
(3) ADC's Domain does carry a primitive email: Engagement's `Ticket.OrderEmail` is a `string?`
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Tickets/Ticket.cs:73`) validated
through `Email.Create` (`TicketInvariants.cs:130`, `Ticket.cs:372`) and kept as a string, the same
shape as Store's `Order.ContactEmail`. The adoption bullet and the "Nothing gates" trade-off now name
it, the 2026-09-03 Status sentence carries a superseded marker, and the adoption bullet notes that a
Conference email-type question answer is validated through `Email.Create` and stored as submitted
(`Questions/QuestionInvariants.cs:182-187`), a generic answer value rather than an email property.
(4) ADC's `User` reaches `Email.Create` from four factories, not two: `Create`, `CreateExternal`,
`CreateFromInvitation` and `CreateServiceAccount`
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs:218,269,318,356`); the
adoption bullet now names all four.
(5) Anchors re-verified against current source:
`MMCA.Common/Source/Core/MMCA.Common.Shared/PublicAPI.Shipped.txt:994,1000,1002,1356,1362` (three
`init` accessors and the `Currency` and `Money` clone methods); `MMCA.Common/CHANGELOG.md:2978`
(inside `[1.192.0]`), `:1265` (inside `[1.247.0]`), `:1569` (inside `[1.232.0]`) and `:997` (inside
`[1.261.0]`); `DependencyInjection.cs:66` (ADR-115 factory); Store
`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs:140,143,146,149`, private
constructor `:297` with seeds `:300-303`, `CreateCore` `:369`, `Money.Add` `:412` assigned at `:416`,
re-seed `:423-425`, checkout recompose in `ApplyCharges` `:524` (`Money.Add` at `:544`, `:548`,
`Total` at `:556`), `ContactEmail` `:87`, `ShippingAddress`/`BillingAddress` `:99,103`;
`.../Sales.Domain/Orders/OrderInvariants.cs:175-186` with `Email.Create` at `:180`;
`.../Identity.Infrastructure/Persistence/EntityConfiguration/UserConfiguration.cs:35-36`; ADC
`User.cs:56`, `Email.Create` at `:226`, `:277`, `:320`, `:359`, `new User(...)` at `:243`, `:289`;
`.../Conference.Domain/Events/EventInvariants.cs:39` (constant) and `:133`;
`.../Conference.Domain/Sessions/SessionInvariants.cs:150`, called at `Session.cs:215` and `:283`.

## Revision (2026-11-30)
Re-verified against current source. No decision changed; the factory shape and its fitness rule,
the `Money` sugar and `with`-expression paths, the `Currency.None` sentinel handling, the JSON-read
refusals, the shipped mapping helpers and every adoption site hold. The value-object set shrank.
(1) MMCA.Common v1.323.0 removed the three value objects that had no production consumer:
`DateRange` and `DateTimeRange` (the whole `MMCA.Common.Shared.ValueObjects.Time` namespace),
`PhoneNumber` and `PhoneNumberInvariants`, the `PhoneNumberValueConverter` and
`NullablePhoneNumberValueConverter` EF converters, and the error translations only they emitted
(`MMCA.Common/CHANGELOG.md:17`, inside `[1.323.0]`).
`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/` now holds `Address`, `Currency`, `Email`
and `Money` (with `AddressInvariants`, `EmailInvariants` and `UsPostalRegions`) beside the
`ValueObject` and `Enumeration` bases, and `EmailValueConverter.cs` is the only value-object
converter file under `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Conversions/`.
(2) Corrected in place: the type count and list (four, not seven); the factory and `*Invariants`
bullets; the converter list in the EF mapping bullet; the `[DataContract]` list and the closing
sentence about annotation-free range types in the serialization bullet; the adoption bullet's
closing sentence (every shipped value object now has a consumer); the documented exception's
converter remark; the Rationale's converter count (the two email converters); the "not uniformly
applied" trade-off; and the "Three of the seven have no consumer" trade-off, removed because no
type is left without one. The earlier dated Revision sections keep their wording as historical
records.
(3) Anchors re-verified against current source:
`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Address.cs:15`, `:16`, `:19-40`,
`:42`, `:69`, `:77`; `Contact/Email.cs:15`, `:16`, `:19`, `:22`, `:30`; `Financial/Currency.cs:15`,
`:16`, `:43`; `Financial/Money.cs:21`, `:22`, `:31`, `:35`, `:55`, `:91`;
`Contact/EmailInvariants.cs:23`; `Contact/AddressInvariants.cs:50`.

## Revision (2026-11-30, v1.324.0)
MMCA.Common v1.324.0 (`MMCA.Common/CHANGELOG.md:21`, `:34`). The four value objects, their factories and
their mappings are unchanged. What changed is the request-side validation that guards the wire string
before it reaches a factory: it now runs the value object's own invariant instead of a look-alike.

1. **Email validation delegates to the value object's invariant.** `EmailRules<T>` checks the format
   through `EmailInvariants.EnsureEmailIsValid`, the check `Email.Create` runs, trimming first exactly as
   the factory does
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs:112`,
   `BeAWellFormedEmail` at `:131-134`; the invariant at
   `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/EmailInvariants.cs:23`, its format
   check at `:43`). The UI's `OptionalEmailAttribute` runs the same check
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Validation/OptionalEmailAttribute.cs:26`, `:66`).
   Before this release `EmailRules<T>` used FluentValidation's `EmailAddress()` and the attribute
   mirrored its one-`@` check, so a request validator could accept an address the factory then refused; now they are one rule, and the rule is stricter than
   FluentValidation's `EmailAddress()` (`a@b` is rejected). With no code supplied, a malformed address
   fails under the factory's own code, `Email.InvalidFormat`, read from the invariant at type
   initialization so the two cannot drift (`CommonValidationRules.cs:118-119`, `:126`;
   `EmailInvariants.cs:46`). This follows the precedent `AbsoluteUrlRules<T>` already set with
   `CommonInvariants.EnsureUrlIsWellFormed` (`CommonValidationRules.cs:147`, `:162`).
2. **Rule sets answer under per-rule codes.** `RequiredStringRules<T>`, `EmailRules<T>`,
   `AbsoluteUrlRules<T>`, `StrongPasswordRules<T>` and the US address rule sets take an optional trailing
   `codePrefix`, under which each rule answers as `{codePrefix}.Required`, `.MinLength`, `.MaxLength`,
   `.Invalid` and so on (`CommonValidationRules.cs:36-37`; constructors at `:79`, `:121`, `:153`,
   `:250`); passing both `errorCode` and `codePrefix` throws (`:46-52`). The weaker `PasswordRules<T>` and
   `UsAddressValidator` are removed.
3. **FluentValidation's default codes never reach the wire.** `ToErrors` replaces a code that ends in
   `Validator` (the validator class name a rule with no code of its own carries) with
   `{PropertyPath}.{Rule}`, for example `Email.Required` or `Name.MaxLength`, and passes an explicit code
   through unchanged
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Extensions/ValidationFailureExtensions.cs:19-34`,
   `:51-53`, `:60-66`). `ValidationErrorCodeTestsBase` (MMCA.Common.Testing.Architecture) fails a literal
   code ending in `Validator` and any read of `ValidationFailure.ErrorCode` outside `ToErrors`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/Contracts/ValidationErrorCodeTestsBase.cs:16`;
   rule at `.../Rules/Contracts/ArchitectureRules.ValidationCodes.cs:32`). Items 2 and 3 are recorded
   here because item 1's code depends on them; the error taxonomy itself is ADR-013's.

## Revision (2026-12-06)
Re-verified against current source. No decision changed; the value-object set, the private
constructors and `Result` factories, the `Money` sugar and `with`-expression paths, the JSON-read
refusals, the shipped mapping helpers and every Store and ADC adoption site hold. Two `Money` rules
were added by MMCA.Common v1.330.0 and were missing from the record.

1. **Minor-unit scale.** `Currency` carries a get-only `MinorUnits` (2 for USD and EUR;
   `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Currency.cs:28,31,33,46`), and
   `Money.Create` refuses an amount that needs more decimal places with `Money.ExcessScale`
   (`.../Financial/Money.cs:34`, `:111-116`; Breaking in v1.330.0, `MMCA.Common/CHANGELOG.md:205`).
   `Money.FitsScale` and `Money.FitsCurrencyScale()` expose the check (`Money.cs:132`, `:143`;
   v1.336.0, `MMCA.Common/CHANGELOG.md:47`; shipped at `PublicAPI.Shipped.txt:999,1660`, beside the
   v1.330.0 `Currency.MinorUnits` and `Money.ExcessScale` at `:990`, `:1694`). Store already adopts
   the public check in its request-DTO validators and invariants (`ProductVariantValidationRules.cs:57,104`,
   `ProductInvariants.cs:139`, `VariantDiscount.cs:172`, `ShippingSettings.cs:36,39`), the validator
   rule the v1.330.0 entry asks consumers to add.
   The sugar cannot create excess scale from fitting inputs, so the unchecked paths are the
   `[JsonConstructor]` (`Money.cs:138-139`), EF materialization and a `with { Amount = ... }`
   expression. A new Decision bullet records the rule, the serialization bullet notes that the JSON
   guards do not check it, and the Rationale's amount-and-currency bullet names it.
2. **Unknown stored currency code.** `OwnsMoney`'s read leg maps only an EMPTY code to the sentinel
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeBuilderExtensions.cs:87-88`);
   a non-empty code outside `Currency.All` throws `InvalidOperationException` through
   `UnknownStoredValue.Throw` (`:89`, contract `:39-48`; Breaking in v1.330.0,
   `MMCA.Common/CHANGELOG.md:213`; tested at
   `Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Configuration/OwnsMoneyTests.cs:141`).
   Store's hand-mapped `VariantDiscount.SpecialPrice` follows the same contract
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Infrastructure/Persistence/EntityConfiguration/ProductVariantConfiguration.cs:37-41`,
   `:91`). The contract comment says the write leg cannot produce such a code, but the write leg
   persists `currency.Code` as-is (`EntityTypeBuilderExtensions.cs:86`), so a `with`-built currency
   saved through EF reaches the throw. The sentinel bullet and the Rationale now say so.
3. **gRPC scale skip.** Store's `MoneyFromWire` builds every non-sentinel value through
   `Money.Create`, so an excess-scale amount yields null and is never rounded
   (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Contracts/ProductVariantServiceGrpcAdapter.cs:187-190`,
   `:216-217`). An excess-scale effective price skips the entry (`:121-125`); an excess-scale list
   price keeps the entry and falls back to the effective price (`:132`, `:136`). The gRPC bullet now
   records it.
4. `Money` also holds an `internal` `CreateUnsafe` (`Money.cs:221`) with no `InternalsVisibleTo`,
   so it opens no path outside MMCA.Common.Shared.
5. **Start/End order checks delegate to the framework.** Session's
   `SessionInvariants.EnsureEndsAtIsAfterStartsAt` calls `CommonInvariants.EnsureEndIsAfterStart`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionInvariants.cs:150-151`)
   and Store's `VariantDiscount.EnsureWindowIsOrdered` wraps `CommonInvariants.IsEndAfterStart`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/VariantDiscount.cs:266-267`),
   both added in v1.336.0 (`MMCA.Common/CHANGELOG.md:48`). The documented exception no longer calls
   them rules of their own; the framework still ships no range value object.
6. Anchors re-verified against current source: `Money.cs:21`, `:22`, `:37`, `:41`, `:38`, `:42`,
   `:61` (`[JsonConstructor]`, body `:62-71`), `:82-88`, `:104` (`Create`, `None` rejected at
   `:108-109`), `:152-158`, `:164-165`, `:175-186`, `:192`, `:199-206`, `:210`, `:215`;
   `Currency.cs:15`, `:40`, `:53` with checks `:55-60`, `:66-70`, converter `:85`, `:77-78`, `:98-99`;
   `Contact/Email.cs:33-44`; `Contact/AddressInvariants.cs:52`; `EntityTypeBuilderExtensions.cs:27`,
   `:66`, `:81`, `:84-93`, `:96`, `:118-126`, `:138`, `:140`, `:141`, `:149-172`, `:175`, `:192-195`;
   `MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:57-69`, `:62`, `:68`,
   `:70`; `PublicAPI.Shipped.txt:988,995,997,1343,1349`; `MMCA.Common/CHANGELOG.md:3590` (inside
   `[1.192.0]`), `:1877` (`[1.247.0]`), `:2181` (`[1.232.0]`), `:1609` (`[1.261.0]`); Store
   `Order.cs:89`, `:101`, `:105`, `:145`, `:148`, `:151`, `:154`, `:305` with seeds `:308-311`,
   `:377`, `:421`, `:425`, `:432-434`, `:535`, `:555`, `:559`, `:567`;
   `OrderConfiguration.cs:39-40`, `:104`, `:109-111`; `ProductVariantConfiguration.cs:57`, `:74-78`,
   `:79-96`; `CustomerConfiguration.cs:41`; `VariantDiscount.cs:93`, `:96`, `:266`; adapter `:194`,
   `:203-208`, `:225`; ADC `User.cs:58`, `:228`, `:236`, `:253`, `:279`, `:287`, `:299`, `:328`,
   `:330`, `:366`, `:369`; Identity `UserConfiguration.cs:22`; `Speaker.cs:43`; `Event.cs:49`,
   `:63`, `:148`, `:194`, `:274`, `:299`; `EventConfiguration.cs:53-54`, `:68-70`;
   `Ticket.cs:435`, `:440`; `QuestionInvariants.cs:209-215`; `EventValidationRules.cs:243`;
   `EventInvariants.cs:40`, `:158`; `ActivityInvariants.cs:96`; `Session.cs:284`.

## Revision (2026-12-08)
Re-verified against current source. No decision changed: the value-object set, the factories, the
`Money` scale rule, the mapping helpers and every Store and ADC adoption site hold, and the latest
release, MMCA.Common v1.341.0 (`MMCA.Common/CHANGELOG.md:7`), is a dependency refresh with no API
change (`:11-12`). Two later changes to the v1.324.0 request-side validation (v1.330.0 and
v1.336.0) were missing from the record, and Store's `Order` moved into partial-class files with its behavior unchanged.

1. **`EmailRules<T>` caps its length rule at the value object's limit.** The constructor
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs:124`)
   clamps the caller's `maxLength` to `EmailInvariants.MaxLength` (256,
   `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/EmailInvariants.cs:14`) at
   `:131` and applies it at `:135`, so a caller passing a larger limit can no longer validate an
   address `Email.Create` refuses (v1.336.0, `MMCA.Common/CHANGELOG.md:130`). `BeAWellFormedEmail`
   (`:139-142`) passes any address whose trimmed length exceeds `EmailInvariants.MaxLength`
   (`:141`), leaving it to the length rule. The two limits differ in two cases: with a caller
   `maxLength` below 256, a malformed address longer than that limit but at most 256 characters
   fails both the format rule and the length rule, and so does a malformed address padded with
   whitespace past 256 characters, since the length rule reads the untrimmed value (`:135`).
2. **How `ToErrors` builds a wire code.** `ToErrors`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Extensions/ValidationFailureExtensions.cs:62-63`)
   delegates to the internal `ToGateErrors` (`:80`), and the code itself comes from
   `SynthesizeWireCode` (`:94-121`). An explicit code passes through unchanged (`:106-108`). A code
   ending in `Validator` becomes `{PropertyPath}.{Rule}` (`:102-105`, `:120`), where the rule word
   comes from the `RuleWords` table (`:28-43`, for example `NotEmptyValidator` -> `Required`) and
   otherwise falls back to the class name without the `Validator` suffix (`:124-130`). A failure
   with no code answers `{PropertyPath}.Invalid` (`:98-101`), and a failure with no property answers
   the bare rule word (`:120`). `ToErrors` itself never strips a path: it passes
   `requestWrapped: false` (`:63`). The validation gate
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/ValidationGate.cs:40`)
   calls `ToGateErrors` directly, which hands the flag to `SynthesizeWireCode` (`:84`), and for a
   command that wraps its request `SynthesizeWireCode` drops the leading `Request.` segment from a
   synthesized code only (`:111-118`; an explicit code has already returned at `:106-108`), while
   `Error.Target` keeps the full property path (`:87`). The `.Invalid` fallback and the `Request.`
   strip shipped as a breaking change in v1.330.0 (`MMCA.Common/CHANGELOG.md:284`). The fitness rule
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.ValidationCodes.cs:32`)
   exempts the whole `ValidationFailureExtensions` type from its raw-code read check (`:18`, `:80`),
   and that read sits in `SynthesizeWireCode` (`:96`), not in `ToErrors`.
3. **Store `Order` is a partial class.** `Order` is declared `sealed partial`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs:42`); `CreateCore` now
   lives in `Order.Lifecycle.cs:80` and `ApplyCharges` in `Order.Checkout.cs:55`, which also copies
   the charges into `ShippingCost` and `TaxAmount` with `with { }` (`:84-85`). The adoption bullet
   now cites those files.
4. Anchors re-verified against current source: `PublicAPI.Shipped.txt:988`, `:990`, `:995`, `:997`,
   `:999`, `:1344`, `:1350`, `:1664` (`FitsScale`), `:1698` (`ExcessScale`);
   `MMCA.Common/CHANGELOG.md:274` and `:282` (inside `[1.330.0]`), `:116` and `:117` (`[1.336.0]`),
   `:3659` (`[1.192.0]`), `:1946` (`[1.247.0]`), `:2250` (`[1.232.0]`), `:1678` (`[1.261.0]`);
   v1.324.0 now starts at `CHANGELOG.md:496`; `CommonValidationRules.cs:36-37`, `:46-52`, `:79`,
   `EmailRules<T>` at `:115` with `InvalidFormatCode` at `:121-122` used at `:134`,
   `AbsoluteUrlRules<T>` at `:159` with its constructor at `:161` and the
   `EnsureUrlIsWellFormed` call at `:170`, `StrongPasswordRules<T>` constructor `:258`;
   `EmailInvariants.cs:23`, `:43`, `:46`; `ValidationErrorCodeTestsBase.cs:16`; Store `Order.cs:82`,
   `:94`, `:98`, `:138`, `:141`, `:144`, `:147`, `:298` with seeds `:301-304`;
   `Order.Lifecycle.cs:124`, `:128`, `:135-137`; `Order.Checkout.cs:75`, `:79`, `:87`;
   `OrderInvariants.cs:175`, `:180`.

## Revision (2026-12-18)
Re-verified against current source. No decision changed: the value-object set, the factories, the
`Money` scale rule, the mapping helpers and every Store and ADC adoption site hold. The latest
release is MMCA.Common v1.346.0 (`MMCA.Common/CHANGELOG.md:7`), and no release since v1.341.0 touched
the value objects. Two statements were broader than the code and are narrowed.

1. **The JSON constructors of `Email` and `Address` do not re-validate.** The Rationale said an `Email`
   cannot exist unvalidated, the Decision said an invalid value is never a constructed-but-wrong
   instance with `Money` as the only exception, and the Context called the invariant unforgeable.
   The factory is the only public entrance
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Email.cs:33-44`,
   `.../Contact/Address.cs:69-89`), but the private `[JsonConstructor]` of each (`Email.cs:22-23`,
   `Address.cs:42-57`) assigns with no check, and neither type (`Email.cs:16`, `Address.cs:16`) has an
   `IJsonOnDeserialized` guard like the one on `Money`. All three sections are narrowed to match.
2. **Helpdesk is not all primitives.** The "Nothing gates" trade-off said the reference app models
   everything on primitives. It uses none of the four value objects, but `Ticket.Status` is a smart
   enumeration
   (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/Ticket.cs:37`,
   `TicketLifecycle.cs:21`) and `TicketCommentId` is a wrapper identifier
   (`.../MMCA.Helpdesk.Tickets.Shared/Tickets/TicketCommentId.cs:19`, registered at
   `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:97`). Its Tickets module has no email or
   money field, so the trade-off now rests on Store's `Order.ContactEmail` and ADC's
   `Ticket.OrderEmail`.
3. Anchors re-verified against current source:
   `MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:58-70` (`AddJsonOptions`),
   `:63`, `:69`, `:71`; `PublicAPI.Shipped.txt:988`, `:990`, `:995`, `:997`, `:999`, `:1345`, `:1351`,
   `:1665` (`FitsScale`), `:1699` (`ExcessScale`); `MMCA.Common/CHANGELOG.md:382` and `:390` (inside
   `[1.330.0]`), `:224` and `:225` (`[1.336.0]`), `:3767` (`[1.192.0]`), `:2054` (`[1.247.0]`),
   `:2358` (`[1.232.0]`), `:1786` (`[1.261.0]`); the entries the 2026-12-08 revision cites now sit at
   `CHANGELOG.md:238` (`EmailRules` cap), `:392` (`.Invalid` fallback and `Request.` strip), `:604`
   (v1.324.0) and `:115` (v1.341.0); Store `ProductVariant.cs:38` (`Price`), mapped at
   `ProductVariantConfiguration.cs:57`.

## Related
ADR-048 (the deliberate opposite call for identifiers: primitives behind aliases, wrapper structs
rejected, because identifiers cross process boundaries constantly and carry no invariant), ADR-115
(the wrapper struct shipped as an opt-in capability, with aliases still the default), ADR-013
(the `Result` pattern these factories implement below the aggregate level), ADR-015 (the
architecture fitness-function approach that `DomainFactoriesReturnResult` follows to enforce the
`Create`-returns-`Result` shape on value objects too).
