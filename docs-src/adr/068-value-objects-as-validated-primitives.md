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
objects (Helpdesk does use a smart enumeration and a wrapper identifier; superseded 2027-01-01:
Helpdesk's `User.Email` is an `Email`); anchors refreshed after the
v1.342.0 through v1.346.0 releases.
Revised 2026-12-25 (v1.356.0): `Address.Create` also refuses a field over its maximum length and reports every
violated rule; see Revision (2026-12-25) below.
Revised 2027-01-01: MMCA.Helpdesk is recorded as a consumer of `Email` (its Identity module's `User.Email`), and the
removal of `Money`'s internal `CreateUnsafe` in v1.357.0 is noted; see Revision (2027-01-01) below.

## Context
A domain model has two kinds of small type: the **identity** of a thing, and a **value** the thing
carries. ADR-048 recorded the identity half: identifiers stay primitives named through a global-using
alias, and the strongly-typed wrapper struct was considered and rejected because an identifier crosses
EF keys, JSON payloads, OpenAPI schemas, proto messages and URLs constantly, where a wrapper buys
converters at every hop and no invariant in return. ADR-115 later added the wrapper struct as an
opt-in framework capability (its JSON converter factory is registered in `AddAPI` at
`Source/Presentation/MMCA.Common.API/DependencyInjection.cs`) while keeping the aliases the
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
  memberless `public abstract record` (`Source/Core/MMCA.Common.Shared/ValueObjects/ValueObject.cs`):
  no `GetEqualityComponents()` override, no hand-written `Equals`/`GetHashCode`, because the record
  compiler generates equality over the declared properties. Four sealed types derive from it:
  `Address` (`Address.cs`), `Currency` (`Currency.cs`), `Email` (`Email.cs`) and `Money`
  (`Money.cs`).
- **The constructor is private; the factory returns `Result<T>`.** `Email.Create` (`Email.cs`),
  `Address.Create` (`Address.cs`) and `Money.Create` (`Money.cs`) are the **validating
  entrance**, and for `Email` and `Address` they are also the only public entrance at all; `Currency` is a closed
  set resolved by `Currency.FromCode` (`Currency.cs`). This is ADR-013 applied below the aggregate: an
  invalid value handed to a factory is a failed `Result`, never an exception and never a
  constructed-but-wrong instance. That guarantee covers the factories, not every construction path.
  The private `[JsonConstructor]` of `Email` (`Email.cs`) and of `Address` (`Address.cs`)
  assigns its arguments unchecked, so a deserialized instance is only as valid as its payload.
  `Money` goes further, deliberately: it also exposes public construction sugar that composes
  already-valid parts and so skips `Create` entirely, `Money.Zero()` (`Money.cs`), `Money.Zero(Currency)`, `operator *` and `Multiply`. The fitness rule below governs the `Create` name
  only and says so in its own contract (`ArchitectureRules.Entities.cs`), so nothing stops a value
  object from shipping such a path. The sugar itself takes no raw string, and the `None` sentinel is
  `internal` (`Currency.cs`), but that does not make `Currency` sealed against unchecked values:
  `Currency.Code` (`Currency.cs`) and `Money.Amount`/`Money.Currency` (`Money.cs`) are public
  `init` accessors, shipped in the public API with the two record clone methods
  (`Source/Core/MMCA.Common.Shared/PublicAPI.Shipped.txt`), so an external
  `with` expression (`Currency.Usd with { Code = "XYZ" }`, `Money.Zero() with { Amount = 5m }`)
  produces a currency `FromCode` never checked or a non-zero `None`-currency `Money` without going
  through `Create`. The JSON guard described under serialization below does not close this path,
  because it runs only when a payload is deserialized.
- **`Money.Create` also enforces the currency's minor units.** Each `Currency` carries
  `MinorUnits` (`Currency.cs`, 2 for USD and EUR, set through the private constructor),
  a get-only property with no `init`, so a `with` expression cannot change it. `Create` refuses an
  amount whose value needs more decimal places than that with `Money.ExcessScale` (declared and enforced in
  `Money.cs`; trailing zeros do not count, so 10.500 USD is accepted and
  10.005 USD is refused), which keeps the in-memory value equal to what the `decimal(18,2)` column
  stores. The rule shipped as a breaking change in v1.330.0 (`MMCA.Common/CHANGELOG.md`), whose
  entry also states that request DTOs carrying `Money` need the same rule in their validators; the
  check is public as `Money.FitsScale(decimal, int)` (`Money.cs`) and
  `Money.FitsCurrencyScale()`, added in v1.336.0 (`MMCA.Common/CHANGELOG.md`). Store
  already runs it: its request-DTO price rules
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/Validation/ProductVariantValidationRules.cs`),
  `ProductInvariants` (`.../Catalog.Domain/Products/ProductInvariants.cs`), the discount's special
  price (`.../Catalog.Shared/Products/VariantDiscount.cs`) and the shipping settings
  (`.../Sales.Application/Orders/Charges/ShippingSettings.cs`, through `Money.FitsScale`). The sugar
  cannot produce excess scale from inputs that already fit (an `int` multiplier, a sum of two fitting
  amounts), so three paths stay unchecked: the `[JsonConstructor]` (its scale gap is documented at
  `Money.cs`), EF materialization, and a `with { Amount = ... }` expression through the
  public `init`.
- **That factory shape is fitness-enforced, not conventional.** `ArchitectureRules.DomainFactoriesReturnResult`
  (`Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Entities.cs`) walks every
  concrete class in the Domain and Shared layers and fails the build when a public static `Create`
  exists with no overload returning `Result<TSelf>`, generalizing the aggregate-root rule to value
  objects, following the ADR-015 fitness-function approach.
- **Shared constraints live in a static `*Invariants` class beside the type.**
  `EmailInvariants.EnsureEmailIsValid` (`EmailInvariants.cs`) and
  `AddressInvariants.EnsureAddressIsValid` (`AddressInvariants.cs`; `Address.Create` runs the same rules
  through `EnsureFieldsAreValid`, where `Result.Combine` collects the required first line and the six
  length limits, so every violated rule is reported) hold the checks, and the same classes own the length
  constants that EF configurations and FluentValidation validators reuse instead of restating:
  `EmailInvariants.MaxLength` (`EmailInvariants.cs`) and the six address field lengths
  (`AddressInvariants.cs`). The split is applied **where the constraint is shared**, not
  universally: `Money` and `Currency` keep their checks inline in the factory (`Money.cs`, `Currency.cs`).
- **Two EF mapping shapes, chosen by whether adoption is a schema change.** A multi-field value maps as
  an **owned type**: the shipped `OwnsMoney` helper
  (`Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeBuilderExtensions.cs`)
  flattens `Money` into a `decimal(18,2)` amount column (precision pinned) plus a
  three-character non-unicode ISO 4217 code column and sets the navigation's requiredness
  from one parameter. Its sibling
  `OwnsAddress` (shipped in v1.192.0, `MMCA.Common/CHANGELOG.md`) flattens `Address` into
  six columns whose lengths come from `AddressInvariants` and of which only `AddressLine1` is required; they keep the provider's Unicode default (`nvarchar` on SQL Server), because `Address`
  accepts free text in any script (contract; the forced non-unicode facet was removed
  as a breaking change in v1.247.0, `MMCA.Common/CHANGELOG.md`). It names the columns from an
  optional prefix (`AddressLine1`, `AddressCity`, and so on by default)
  and defaults the navigation to optional. A single-string value
  maps through `HasConversion` instead, so the backing column stays a plain string column and adopting
  the value object on a property that used to be a `string` is not a migration: `EmailValueConverter`
  and `NullableEmailValueConverter`
  (`Source/Core/MMCA.Common.Infrastructure/Persistence/Conversions/EmailValueConverter.cs`).
  Column facets stay at the call site.
- **`Currency.None` is a sentinel, and materialization never yields null.** The sentinel is
  `internal static readonly Currency None = new(string.Empty, minorUnits: 2)` (`Currency.cs`); `Money.Zero()`
  carries it (`Money.cs`), `Money.Create` rejects it so an external caller must always name a real
  currency (`Money.cs`), and addition treats it as the identity element so a zero seed can
  accumulate into any currency (`Money.cs`). Because the write leg can therefore persist an
  empty code, `OwnsMoney`'s read leg maps an EMPTY code back to the sentinel rather than through a
  null-forgiving `.Value!` (`EntityTypeBuilderExtensions.cs`). A NON-EMPTY code outside
  `Currency.All` throws `InvalidOperationException` naming the code through `UnknownStoredValue.Throw` instead of turning a foreign-currency amount into a currency-less one (contract documented). The contract calls such a code one the write leg cannot produce, but the write leg
  persists `currency.Code` as-is, so a `Currency.Usd with { Code = "XYZ" }` value saved
  through EF is written and then refused on the next read (shipped as a breaking change in v1.330.0, `MMCA.Common/CHANGELOG.md`). Both legs are regression-covered
  (`Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Configuration/OwnsMoneyTests.cs`).
- **Every serialization boundary is declared explicitly.** `Money`, `Email` and `Address` are
  `[DataContract]` with ordered `[DataMember]` members (`Money.cs`, `Email.cs`, `Address.cs`) and each carries a private `[JsonConstructor]` round-trip constructor
  (`Money.cs`, `Email.cs`, `Address.cs`) so a materializer rebuilds the value without reopening the factory; `AddAPI`
  registers the XML `DataContractSerializer` formatters
  (`Source/Presentation/MMCA.Common.API/DependencyInjection.cs`) and no JSON converter for these
  value objects: its `AddJsonOptions` block adds only the enumeration and strongly-typed
  identifier factories. `Currency` instead serializes as its bare code through the one
  converter attached to the type itself (`Currency.cs`), which serves MVC model binding and the
  non-MVC paths (cache, outbox, integration events, typed clients) alike, so they all fail the same
  way (`Currency.cs`). That converter reads an empty code back as the `None` sentinel
  (`Currency.cs`), so a serialized `Money.Zero()` round-trips. Because the
  `[JsonConstructor]` bypasses `Create`, `Money` implements `IJsonOnDeserialized` (`Money.cs`)
  and throws `JsonException` when a non-zero amount arrives with the sentinel (shipped in v1.232.0, `MMCA.Common/CHANGELOG.md`), and the `[JsonConstructor]` itself throws `JsonException` when the
  currency is missing or `null` (`Money.cs`, shipped in v1.261.0, `MMCA.Common/CHANGELOG.md`),
  so a malformed payload is a 400 rather than a 500 from an `ArgumentNullException`. Neither JSON
  guard checks the minor-unit scale, so a deserialized `Money` may carry an amount `Create` would
  refuse; `FitsCurrencyScale()` is the check a caller runs (`Money.cs`).
- **gRPC is mapped by hand, not inferred.** `Money` crosses a service boundary as a purpose-built
  `MoneyV1` message with a **string** amount (proto has no decimal) and a currency code
  (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Contracts/Protos/product_variants.proto`),
  translated by `MoneyFromWire`
  (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Contracts/ProductVariantServiceGrpcAdapter.cs`)
  and `MoneyToWire`.
  `MoneyFromWire` honors the empty-code sentinel only when the amount is also zero,
  builds every other value through `Money.Create`, so an amount with excess scale is refused and
  never rounded, and returns null for a malformed amount. A
  null effective price makes the calling loop skip that entry rather than fail the whole batch; a null list price keeps the entry and falls back to the effective price.
- **Adoption is real but partial.** Store maps `ProductVariant.Price`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/ProductVariant.cs`) with
  `OwnsMoney` (`.../Catalog.Infrastructure/Persistence/EntityConfiguration/ProductVariantConfiguration.cs`),
  and `Order.Total` (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs`)
  with its `Subtotal`, `ShippingCost` and `TaxAmount` siblings are all seeded with
  `Money.Zero()` in the private constructor. `Order` is a partial
  class (`Order.cs`) whose creation and checkout paths live in sibling files. Once the lines are
  added, `CreateCore` (`Order.Lifecycle.cs`) re-seeds three of them: `Subtotal` becomes a copy of
  `Total` (`with { }`), and `ShippingCost` and
  `TaxAmount` become zeros in the order's own currency (`Money.Zero(order.Total.Currency)`, not the
  `Currency.None` sentinel). `Total` accumulates through
  `Money.Add` as lines are added (assigned back) and is recomposed by `ApplyCharges`
  (`Order.Checkout.cs`) as subtotal plus shipping plus tax, again through `Money.Add`. All four map `required:
  false`
  (`OrderConfiguration.cs`) alongside
  `OrderLine.UnitPrice` (`OrderLineConfiguration.cs`) and `OrderLine.ListPrice`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/OrderLine.cs`, mapped at
  `OrderLineConfiguration.cs`). Store Sales also types `Order.ShippingAddress` and
  `Order.BillingAddress` as the framework `Address` (`Address?`, `Order.cs`) and maps them through
  `OwnsAddress` with the `Shipping` and `Billing` column prefixes (`OrderConfiguration.cs`; the
  `ShippingLine1`, `BillingCity` and sibling columns arrive in migration
  `Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/Migrations/20261025021650_AddGuestOrdersAndShippingLabels.cs`).
  Store Identity types `Customer.Address` as the
  framework `Address`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Customers/Customer.cs`) and maps
  `Customer.Email` through `EmailValueConverter` (`CustomerConfiguration.cs`) with `Customer.Address`
  through the shipped `OwnsAddress` helper under its default prefix (`CustomerConfiguration.cs`),
  as the customer's only `Address` mapping, and
  `User.Email` the same way as `Customer.Email` (`UserConfiguration.cs`). Store keeps one primitive
  email: the guest order's `Order.ContactEmail` is a `string?` (`Order.cs`) stored as a plain string
  column (`OrderConfiguration.cs`) and checked by `OrderInvariants.EnsureContactEmailIsValid`
  (`.../Sales.Domain/Orders/OrderInvariants.cs`), which calls `Email.Create` but keeps
  the string.
  ADC types `User.Email` as `Email`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`), and every factory
  that builds a `User` validates through `Email.Create` before the constructor: `Create` (`Email.Create`, constructor), the social-login path `CreateExternal`, `CreateFromInvitation` and `CreateServiceAccount`. It maps with
  the same converter (`.../Identity.Infrastructure/.../UserConfiguration.cs`), and ADC maps two
  optional Conference emails through `NullableEmailValueConverter`: a speaker's
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs`, mapped at
  `.../Conference.Infrastructure/Persistence/EntityConfiguration/Speakers/SpeakerConfiguration.cs`)
  and an event's organizer contact
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs`, validated
  through `Email.Create` on both the create and update paths and assigned, mapped at
  `.../Conference.Infrastructure/Persistence/EntityConfiguration/Events/EventConfiguration.cs`).
  ADC still keeps one primitive email, the same shape as Store's guest-order `ContactEmail` named
  above: Engagement's `Ticket.OrderEmail` is a `string?`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Tickets/Ticket.cs`), validated
  through `Email.Create` (`Tickets/TicketInvariants.cs`, `Ticket.cs` inside `NormalizeEmail`) but stored and carried
  as a string. A Conference question answer of email type is likewise accepted or refused through
  `Email.Create` and stored as submitted
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Questions/QuestionInvariants.cs`),
  but it is a generic answer value, not an email property. For the organizer contact itself, two
  details are worth recording because they look like leftovers and are not: the column is unchanged
  (`nvarchar(255)`, still nullable) so the conversion needed no migration, and
  `EventOrganizerContactEmailRules`
  (`.../Conference.Application/Events/Validation/EventValidationRules.cs`, included) plus
  `EventInvariants.OrganizerContactEmailMaxLength`
  (`.../Conference.Domain/Events/EventInvariants.cs`) were both kept, exactly as the Speaker
  precedent kept its own: the request-side validator still guards the wire string before it reaches
  `Email.Create`, and the length invariant still drives the column width. The DTO maps back out
  through `EventDTOMapper.NullableEmailToString`
  (`.../Conference.Application/Events/DTOs/EventDTOMapper.cs`), the twin of the speaker mapper's
  (`.../Speakers/DTOs/SpeakerDTOMapper.cs`). `Money`, `Email` and `Address` are
  adopted, with `Currency` riding along inside `Money`, so every value object the framework ships has
  a production consumer. The reference app MMCA.Helpdesk adopts `Email` only: its Identity module types
  `User.Email` as `Email`
  (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Domain/Users/User.cs`), validates it
  through `Email.Create` inside `UserInvariants.EnsureEmailIsValid` (`Users/UserInvariants.cs`) and maps
  it with `EmailValueConverter`
  (`.../Identity.Infrastructure/Persistence/EntityConfiguration/UserConfiguration.cs`). The column width
  and the length check come from the module's own `UserInvariants.EmailMaxLength` (254), which is
  tighter than `EmailInvariants.MaxLength` (256).
  **Documented exception (ADC, user decision 2026-10-06).** ADC's `Event.VenueAddress` and
  `Activity.VenueAddress`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs`, `Activities/Activity.cs`) stay one free-text string on purpose: a display line that carries the
  venue name, with no invariant beyond its length
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Events/EventConfiguration.cs`),
  so the structured `Address` would impose a shape the data does not have. ADC's Start/End pairs stay
  primitive too (`Events/Event.cs`, `Activities/Activity.cs`, `Sessions/Session.cs`):
  their only rule is order, enforced for Event and Activity by
  `CommonInvariants.EnsureEndIsNotBeforeStart` (`Events/EventInvariants.cs`, `Activities/ActivityInvariants.cs`) and for Session by the strict-after
  `SessionInvariants.EnsureEndsAtIsAfterStartsAt` (`Sessions/SessionInvariants.cs`, called at
  `Sessions/Session.cs`), which delegates to the framework's
  `CommonInvariants.EnsureEndIsAfterStart` (added in v1.336.0, `MMCA.Common/CHANGELOG.md`),
  and the framework ships no range value object to map them with. The
  same holds in Store, so the Start/End half of this exception is not ADC-only: Store's
  `VariantDiscount` keeps its activation window as two primitive `DateTimeOffset?` properties
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/VariantDiscount.cs`), ordered by the private `EnsureWindowIsOrdered`, a thin wrapper over the
  framework's `CommonInvariants.IsEndAfterStart`.

## Rationale
- **The invariant belongs to the type, not to every caller.** A `string` email can be validated in one
  handler and not the next; for an `Email` the only public entrance is a factory that returns a failure
  instead (`Email.cs`), so code that builds one cannot skip the check. That factory-only
  public entrance is the same invariant-over-discipline posture the framework takes elsewhere
  (ADR-015), applied one level below the aggregate. The private `[JsonConstructor]`
  (`Email.cs`) is the gap in it: the JSON round-trip path assigns the string without
  re-validating, so a deserialized `Email` is only as valid as its payload.
- **Amount and currency are one value, so they are one type.** Two loose columns can drift; `Money`
  makes a currency mismatch a `Result` failure at the point of arithmetic (`Money.cs`) rather
  than a silently wrong total, and the currency also fixes how many decimal places the amount may
  carry, so `Create` refuses a sub-cent amount the column would silently round (`Money.cs`).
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
  `OwnsMoney`'s fallback exists to prevent (`EntityTypeBuilderExtensions.cs`). The sentinel is
  reserved for the empty code: an unknown non-empty code is a foreign value, not an absent one, so
  the read leg refuses it rather than mapping it to `None`.
- **Ship the mapping, do not repeat it.** `OwnsMoney`, `OwnsAddress` and the two email converters put the
  round-trip contract in one reviewed place, so a new entity configuration is one call rather than a
  copied lambda pair that may or may not carry the sentinel fallback, or a copied six-property block
  whose lengths may or may not match `AddressInvariants`. The helpers extend `EntityTypeBuilder` only,
  so a value nested inside another owned type still needs the block by hand: Store's
  `VariantDiscount.SpecialPrice` repeats the `Money` mapping with its own sentinel fallback and the
  same unknown-code throw
  (`.../Catalog.Infrastructure/Persistence/EntityConfiguration/ProductVariantConfiguration.cs`, the throw called, reason stated).

## Trade-offs
- **The pattern is not uniformly applied.** Only two of the four types (`Email`, `Address`) have a
  companion `*Invariants` class; `Money` and `Currency` inline their checks. The two multi-field
  values each have a shipped owned-type helper (`OwnsMoney`, `OwnsAddress`), the single-string
  `Email` maps through its converters, and `Currency` is persisted only inside `Money`. All four
  carry a serialization attribute, and not the same one: three are `[DataContract]`/`[DataMember]`
  (`Money`, `Email`, `Address`) while `Currency` carries
  `[JsonConverter(typeof(CurrencyJsonConverter))]` (`Currency.cs`).
- **Nothing gates that a domain value uses a value object.** The `Create`-returns-`Result` rule is
  fitness-enforced, but no rule says a new email field must be `Email` rather than `string`. Store's
  `Order.ContactEmail` (`Order.cs`) and ADC's `Ticket.OrderEmail` (`Ticket.cs`) are the visible
  consequence: each is validated through `Email.Create` (`OrderInvariants.cs`, `TicketInvariants.cs`) yet stored and carried as a `string`.
  MMCA.Helpdesk shows no such gap: its one domain email, `User.Email` in the Identity module, is an
  `Email`. Its Tickets module holds no email or money field that would call for a value object, and it
  is not all primitives:
  `Ticket.Status` is the smart enumeration `TicketLifecycle`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/Ticket.cs`, `TicketLifecycle.cs`) and its comments are keyed by the ADR-115 wrapper `TicketCommentId`
  (`.../MMCA.Helpdesk.Tickets.Shared/Tickets/TicketCommentId.cs`).
- **Read legs trust the column.** The non-nullable converters materialize through `.Value!`
  (`EmailValueConverter.cs`), which is sound for anything EF wrote and unsound for a value inserted
  by a manual script or data fix; the contract is documented rather than defended
  (`EmailValueConverter.cs`).
- **The currency set is closed in code.** `Currency.All` is `USD` and `EUR` (`Currency.cs`), so
  supporting a third currency is a framework change and a release, not configuration.
- **`Money` keeps a throwing operator.** `operator +` throws `InvalidOperationException` on a currency
  mismatch (`Money.cs`), which is the one place the value objects step outside the ADR-013
  posture; `Money.Add` is the `Result`-returning path callers are steered to (`Money.cs`).
- **gRPC costs a hand-written mapping per value.** There is no automatic proto projection, so every
  value object that has to cross a service boundary needs its own wire message and translation pair,
  the same class of friction ADR-048 declined to pay for identifiers.

## Revision (2026-10-01)
No decision changed; four statements were corrected. (1) The `Money` sugar paragraph claimed an external
caller cannot assemble a `Money` whose currency was never checked. `Currency.Code` (`Currency.cs`) and
`Money.Amount`/`Money.Currency` (`Money.cs`) are public `init` accessors in the shipped API
(`PublicAPI.Shipped.txt`), so a `with` expression bypasses `FromCode` and `Create`; the Decision now says so.
(2) Store's `Customer.Address` maps through `OwnsAddress` (`CustomerConfiguration.cs`) and then a second
`OwnsOne` block sets all six columns `IsUnicode()`, so the Status no longer says no consumer hand-writes an
`Address` block. (3) `OwnsMoney` extends `EntityTypeBuilder` only, so Store hand-maps the nested
`VariantDiscount.SpecialPrice` (`ProductVariantConfiguration.cs`); the Rationale records it. (4) `DateRange`
and `DateTimeRange` have no `*Invariants` class and no converter, so the Trade-offs no longer say they ship
with both, and "the two multi-field values" became two of four. Context and Related now cite ADR-115 (wrapper
structs opt-in, aliases default; `DependencyInjection.cs`). Not yet recorded above and flagged here: a
`Money.Zero()` serializes its currency as `""` (`Currency.cs`) and `CurrencyJsonConverter.Read` throws on it
because `FromCode` rejects an empty code (`Currency.cs`), so a `None`-currency `Money` does not JSON
round-trip.

## Revision (2026-10-06)
No decision changed. (1) The 2026-10-01 round-trip flag no longer holds: both currency converters read the
empty code back as the sentinel (`Currency.cs`, `CurrencyJsonConverter.cs`), and `Money`'s JSON read throws
`JsonException` for a non-zero amount carrying it (`Money.cs`, v1.232.0, `CHANGELOG.md`); the serialization
bullet now says so, and the Decision notes that this guard does not cover the `with`-expression path. (2)
`OwnsMoney` pins the amount to `decimal(18,2)` (`EntityTypeBuilderExtensions.cs`); the EF mapping bullet
records it. (3) The ADC documented exception paragraph sat under the Rationale heading while the Trade-offs
pointed to "Adoption is real but partial"; it now closes that Decision bullet. (4) The ADC social-login path
is named (`CreateExternal`, `User.cs`).

## Revision (2026-10-07)
Re-verified against current source. No decision changed and no behavior, default, count or adoption site
moved.

## Revision (2026-10-19)
No decision changed; the classification of every repo holds. Two statements in the documented
exception were narrower or broader than the code: (1) the primitive Start/End half is not ADC-only, since
Stores `VariantDiscount` keeps `StartsOn`/`EndsOn` as primitives
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/VariantDiscount.cs`),
so the exception and the Trade-offs candidate list now name it; (2) `CommonInvariants.EnsureEndIsNotBeforeStart`
guards Event and Activity only, while Session uses the strict-after
`SessionInvariants.EnsureEndsAtIsAfterStartsAt`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionInvariants.cs`).

## Revision (2026-10-21)
Re-verified against current source. No decision changed; the value-object set, the factory shape, the
`OwnsMoney` mapping and every adoption site hold. One mapping fact moved. (1) `OwnsAddress` no longer forces
`IsUnicode(false)`: its six columns take the provider's Unicode default
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeBuilderExtensions.cs`,
v1.247.0, `MMCA.Common/CHANGELOG.md`), and the EF mapping bullet now says so. `OwnsMoney`'s code column stays
non-unicode (`EntityTypeBuilderExtensions.cs`). (2) Store's `Customer.Address` maps through `OwnsAddress`
alone
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Infrastructure/Persistence/EntityConfiguration/CustomerConfiguration.cs`);
the second `OwnsOne` block with its `IsUnicode()` override is gone, so the Decision no longer describes it and
the 2026-10-01 Status note about it no longer holds. (3) The ADR-015 reference is worded as the
fitness-function approach the rule follows
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Entities.cs`),
since ADR-015 records the mechanism in general rather than this rule.

## Revision (2026-10-26)
Re-verified against current source. No decision changed; the value-object set, the factory shape, the `Money`
sugar and `with`-expression paths, the `Currency.None` sentinel handling, the JSON-read refusal, the shipped
mapping helpers and every adoption site hold.

## Revision (2026-10-28)
Re-verified against current source. No decision changed; the value-object set, the factory shape, the `Money`
sugar and `with`-expression paths, the `Currency.None` sentinel handling, the shipped mapping helpers and
every ADC adoption site hold. Store's adoption grew and one serialization guard was missing from the record.
(1) Store's `Order` now carries four mapped `Money` values, not one: `Total`, `Subtotal`, `ShippingCost` and
`TaxAmount` (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs`), all seeded with
`Money.Zero()` in the private constructor, with `CreateCore` then setting `Subtotal` to a copy of `Total` and
`ShippingCost` and `TaxAmount` to currency-bearing zeros, and mapped through `OwnsMoney` with
`required: false` (`.../Sales.Infrastructure/Persistence/EntityConfiguration/OrderConfiguration.cs`); `Total`
is recomposed at checkout through `Money.Add` (`Order.cs`). The adoption bullet now names all four. (2)
`Order.ShippingAddress` and `Order.BillingAddress` are a second Store `Address` site (`Order.cs`), mapped
through `OwnsAddress` with the `Shipping` and `Billing` prefixes (`OrderConfiguration.cs`, migration
`20261025021650_AddGuestOrdersAndShippingLabels`). The "only `Address` mapping" wording now applies to
`Customer` alone. (3) Store no longer matches ADC on primitive emails: the guest order's `Order.ContactEmail`
is a `string?` (`Order.cs`, plain column at `OrderConfiguration.cs`), validated through `Email.Create` inside
`OrderInvariants.EnsureContactEmailIsValid` (`.../Sales.Domain/Orders/OrderInvariants.cs`). The adoption
bullet and the "Nothing gates" trade-off now name it. (4) Since v1.261.0 the `Money` `[JsonConstructor]`
throws `JsonException` for a missing or `null` currency
(`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Money.cs`, `MMCA.Common/CHANGELOG.md`);
the serialization bullet now records it beside the `IJsonOnDeserialized` guard.

## Revision (2026-11-23)
Re-verified against current source. No decision changed; the value-object set, the factory shape, the `Money`
sugar and `with`-expression paths, the `Currency.None` sentinel handling, the JSON-read refusals, the shipped
mapping helpers and the Store adoption sites hold. The JSON converter count, the `AddAPI` registrations and
the ADC adoption record moved. (1) `Currency` has one JSON converter, not two: the API-layer
`CurrencyJsonConverter` was removed as a breaking change in v1.304.0 (`MMCA.Common/CHANGELOG.md`, inside
`[1.304.0]`), and the converter attached to the type
(`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Currency.cs`) serves MVC and the non-MVC
paths alike and reads the empty code as the sentinel. The serialization bullet now says so, and the earlier
Status sentence for 2026-10-06 carries a superseded marker on its two-converter phrase. (2) `AddAPI` registers
no JSON converter for these value objects: `AddJsonOptions`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`) adds only
`EnumerationJsonConverterFactory` and `StronglyTypedIdJsonConverterFactory`, alongside the XML formatters, and
its doc comment states that `Currency` carries its own converter in Shared. The serialization bullet no longer
says `AddAPI` registers the JSON converter. (3) ADC's Domain does carry a primitive email: Engagement's
`Ticket.OrderEmail` is a `string?`
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Tickets/Ticket.cs`) validated through
`Email.Create` (`TicketInvariants.cs`, `Ticket.cs`) and kept as a string, the same shape as Store's
`Order.ContactEmail`. The adoption bullet and the "Nothing gates" trade-off now name it, the 2026-09-03 Status
sentence carries a superseded marker, and the adoption bullet notes that a Conference email-type question
answer is validated through `Email.Create` and stored as submitted (`Questions/QuestionInvariants.cs`), a
generic answer value rather than an email property. (4) ADC's `User` reaches `Email.Create` from four
factories, not two: `Create`, `CreateExternal`, `CreateFromInvitation` and `CreateServiceAccount`
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`); the adoption bullet now names all
four.

## Revision (2026-11-30)
Re-verified against current source. No decision changed; the factory shape and its fitness rule, the `Money`
sugar and `with`-expression paths, the `Currency.None` sentinel handling, the JSON-read refusals, the shipped
mapping helpers and every adoption site hold. The value-object set shrank. (1) MMCA.Common v1.323.0 removed
the three value objects that had no production consumer: `DateRange` and `DateTimeRange` (the whole
`MMCA.Common.Shared.ValueObjects.Time` namespace), `PhoneNumber` and `PhoneNumberInvariants`, the
`PhoneNumberValueConverter` and `NullablePhoneNumberValueConverter` EF converters, and the error translations
only they emitted (`MMCA.Common/CHANGELOG.md`, inside `[1.323.0]`).
`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/` now holds `Address`, `Currency`, `Email` and
`Money` (with `AddressInvariants`, `EmailInvariants` and `UsPostalRegions`) beside the `ValueObject` and
`Enumeration` bases, and `EmailValueConverter.cs` is the only value-object converter file under
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Conversions/`. (2) Corrected in place: the
type count and list (four, not seven); the factory and `*Invariants` bullets; the converter list in the EF
mapping bullet; the `[DataContract]` list and the closing sentence about annotation-free range types in the
serialization bullet; the adoption bullet's closing sentence (every shipped value object now has a consumer);
the documented exception's converter remark; the Rationale's converter count (the two email converters); the
"not uniformly applied" trade-off; and the "Three of the seven have no consumer" trade-off, removed because no
type is left without one. The earlier dated Revision sections keep their wording as historical records.

## Revision (2026-11-30, v1.324.0)
MMCA.Common v1.324.0 (`MMCA.Common/CHANGELOG.md`). The four value objects, their factories and
their mappings are unchanged. What changed is the request-side validation that guards the wire string
before it reaches a factory: it now runs the value object's own invariant instead of a look-alike.

1. **Email validation delegates to the value object's invariant.** `EmailRules<T>` checks the format
   through `EmailInvariants.EnsureEmailIsValid`, the check `Email.Create` runs, trimming first exactly as
   the factory does
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs`, `BeAWellFormedEmail`; the invariant at
   `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/EmailInvariants.cs`, its format
   check). The UI's `OptionalEmailAttribute` runs the same check
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Validation/OptionalEmailAttribute.cs`).
   Before this release `EmailRules<T>` used FluentValidation's `EmailAddress()` and the attribute
   mirrored its one-`@` check, so a request validator could accept an address the factory then refused; now they are one rule, and the rule is stricter than
   FluentValidation's `EmailAddress()` (`a@b` is rejected). With no code supplied, a malformed address
   fails under the factory's own code, `Email.InvalidFormat`, read from the invariant at type
   initialization so the two cannot drift (`CommonValidationRules.cs`; `EmailInvariants.cs`). This follows the precedent `AbsoluteUrlRules<T>` already set with
   `CommonInvariants.EnsureUrlIsWellFormed` (`CommonValidationRules.cs`).
2. **Rule sets answer under per-rule codes.** `RequiredStringRules<T>`, `EmailRules<T>`,
   `AbsoluteUrlRules<T>`, `StrongPasswordRules<T>` and the US address rule sets take an optional trailing
   `codePrefix`, under which each rule answers as `{codePrefix}.Required`, `.MinLength`, `.MaxLength`,
   `.Invalid` and so on (`CommonValidationRules.cs`; constructors); passing both `errorCode` and `codePrefix` throws. The weaker `PasswordRules<T>` and
   `UsAddressValidator` are removed.
3. **FluentValidation's default codes never reach the wire.** `ToErrors` replaces a code that ends in
   `Validator` (the validator class name a rule with no code of its own carries) with
   `{PropertyPath}.{Rule}`, for example `Email.Required` or `Name.MaxLength`, and passes an explicit code
   through unchanged
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Extensions/ValidationFailureExtensions.cs`). `ValidationErrorCodeTestsBase` (MMCA.Common.Testing.Architecture) fails a literal
   code ending in `Validator` and any read of `ValidationFailure.ErrorCode` outside `ToErrors`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/Contracts/ValidationErrorCodeTestsBase.cs`; rule at `.../Rules/Contracts/ArchitectureRules.ValidationCodes.cs`). Items 2 and 3 are recorded
   here because item 1's code depends on them; the error taxonomy itself is ADR-013's.

## Revision (2026-12-06)
Re-verified against current source. No decision changed; the value-object set, the private
constructors and `Result` factories, the `Money` sugar and `with`-expression paths, the JSON-read
refusals, the shipped mapping helpers and every Store and ADC adoption site hold. Two `Money` rules
were added by MMCA.Common v1.330.0 and were missing from the record.

1. **Minor-unit scale.** `Currency` carries a get-only `MinorUnits` (2 for USD and EUR; `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Currency.cs`), and
   `Money.Create` refuses an amount that needs more decimal places with `Money.ExcessScale`
   (`.../Financial/Money.cs`; Breaking in v1.330.0, `MMCA.Common/CHANGELOG.md`).
   `Money.FitsScale` and `Money.FitsCurrencyScale()` expose the check (`Money.cs`; v1.336.0, `MMCA.Common/CHANGELOG.md`; shipped at `PublicAPI.Shipped.txt`, beside the
   v1.330.0 `Currency.MinorUnits` and `Money.ExcessScale`). Store already adopts
   the public check in its request-DTO validators and invariants (`ProductVariantValidationRules.cs`, `ProductInvariants.cs`, `VariantDiscount.cs`, `ShippingSettings.cs`), the validator
   rule the v1.330.0 entry asks consumers to add.
   The sugar cannot create excess scale from fitting inputs, so the unchecked paths are the
   `[JsonConstructor]` (`Money.cs`), EF materialization and a `with { Amount = ... }`
   expression. A new Decision bullet records the rule, the serialization bullet notes that the JSON
   guards do not check it, and the Rationale's amount-and-currency bullet names it.
2. **Unknown stored currency code.** `OwnsMoney`'s read leg maps only an EMPTY code to the sentinel
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeBuilderExtensions.cs`);
   a non-empty code outside `Currency.All` throws `InvalidOperationException` through
   `UnknownStoredValue.Throw` (contract; Breaking in v1.330.0, `MMCA.Common/CHANGELOG.md`; tested at
   `Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Configuration/OwnsMoneyTests.cs`).
   Store's hand-mapped `VariantDiscount.SpecialPrice` follows the same contract
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Infrastructure/Persistence/EntityConfiguration/ProductVariantConfiguration.cs`). The contract comment says the write leg cannot produce such a code, but the write leg
   persists `currency.Code` as-is (`EntityTypeBuilderExtensions.cs`), so a `with`-built currency
   saved through EF reaches the throw. The sentinel bullet and the Rationale now say so.
3. **gRPC scale skip.** Store's `MoneyFromWire` builds every non-sentinel value through
   `Money.Create`, so an excess-scale amount yields null and is never rounded
   (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Contracts/ProductVariantServiceGrpcAdapter.cs`). An excess-scale effective price skips the entry; an excess-scale list
   price keeps the entry and falls back to the effective price. The gRPC bullet now
   records it.
4. `Money` also holds an `internal` `CreateUnsafe` (`Money.cs`) with no `InternalsVisibleTo`,
   so it opens no path outside MMCA.Common.Shared.
5. **Start/End order checks delegate to the framework.** Session's
   `SessionInvariants.EnsureEndsAtIsAfterStartsAt` calls `CommonInvariants.EnsureEndIsAfterStart`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionInvariants.cs`)
   and Store's `VariantDiscount.EnsureWindowIsOrdered` wraps `CommonInvariants.IsEndAfterStart`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Products/VariantDiscount.cs`),
   both added in v1.336.0 (`MMCA.Common/CHANGELOG.md`). The documented exception no longer calls
   them rules of their own; the framework still ships no range value object.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. No decision changed: the value-object set, the factories, the
`Money` scale rule, the mapping helpers and every Store and ADC adoption site hold, and the latest
release, MMCA.Common v1.341.0 (`MMCA.Common/CHANGELOG.md`), is a dependency refresh with no API
change. Two later changes to the v1.324.0 request-side validation (v1.330.0 and
v1.336.0) were missing from the record, and Store's `Order` moved into partial-class files with its behavior unchanged.

1. **`EmailRules<T>` caps its length rule at the value object's limit.** The constructor
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs`)
   clamps the caller's `maxLength` to `EmailInvariants.MaxLength` (256, `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/EmailInvariants.cs`) and applies it, so a caller passing a larger limit can no longer validate an
   address `Email.Create` refuses (v1.336.0, `MMCA.Common/CHANGELOG.md`). `BeAWellFormedEmail` passes any address whose trimmed length exceeds `EmailInvariants.MaxLength`, leaving it to the length rule. The two limits differ in two cases: with a caller
   `maxLength` below 256, a malformed address longer than that limit but at most 256 characters
   fails both the format rule and the length rule, and so does a malformed address padded with
   whitespace past 256 characters, since the length rule reads the untrimmed value.
2. **How `ToErrors` builds a wire code.** `ToErrors`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Extensions/ValidationFailureExtensions.cs`)
   delegates to the internal `ToGateErrors`, and the code itself comes from
   `SynthesizeWireCode`. An explicit code passes through unchanged. A code
   ending in `Validator` becomes `{PropertyPath}.{Rule}`, where the rule word
   comes from the `RuleWords` table (for example `NotEmptyValidator` -> `Required`) and
   otherwise falls back to the class name without the `Validator` suffix. A failure
   with no code answers `{PropertyPath}.Invalid`, and a failure with no property answers
   the bare rule word. `ToErrors` itself never strips a path: it passes
   `requestWrapped: false`. The validation gate
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/ValidationGate.cs`)
   calls `ToGateErrors` directly, which hands the flag to `SynthesizeWireCode`, and for a
   command that wraps its request `SynthesizeWireCode` drops the leading `Request.` segment from a
   synthesized code only (an explicit code has already returned), while
   `Error.Target` keeps the full property path. The `.Invalid` fallback and the `Request.`
   strip shipped as a breaking change in v1.330.0 (`MMCA.Common/CHANGELOG.md`). The fitness rule
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.ValidationCodes.cs`)
   exempts the whole `ValidationFailureExtensions` type from its raw-code read check,
   and that read sits in `SynthesizeWireCode`, not in `ToErrors`.
3. **Store `Order` is a partial class.** `Order` is declared `sealed partial`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs`); `CreateCore` now
   lives in `Order.Lifecycle.cs` and `ApplyCharges` in `Order.Checkout.cs`, which also copies
   the charges into `ShippingCost` and `TaxAmount` with `with { }`. The adoption bullet
   now cites those files.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. No decision changed: the value-object set, the factories, the
`Money` scale rule, the mapping helpers and every Store and ADC adoption site hold. The latest
release is MMCA.Common v1.346.0 (`MMCA.Common/CHANGELOG.md`), and no release since v1.341.0 touched
the value objects. Two statements were broader than the code and are narrowed.

1. **The JSON constructors of `Email` and `Address` do not re-validate.** The Rationale said an `Email`
   cannot exist unvalidated, the Decision said an invalid value is never a constructed-but-wrong
   instance with `Money` as the only exception, and the Context called the invariant unforgeable.
   The factory is the only public entrance
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Email.cs`, `.../Contact/Address.cs`), but the private `[JsonConstructor]` of each (`Email.cs`, `Address.cs`) assigns with no check, and neither type (`Email.cs`, `Address.cs`) has an
   `IJsonOnDeserialized` guard like the one on `Money`. All three sections are narrowed to match.
2. **Helpdesk is not all primitives.** The "Nothing gates" trade-off said the reference app models
   everything on primitives. It uses none of the four value objects, but `Ticket.Status` is a smart
   enumeration
   (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain/Tickets/Ticket.cs`, `TicketLifecycle.cs`) and `TicketCommentId` is a wrapper identifier
   (`.../MMCA.Helpdesk.Tickets.Shared/Tickets/TicketCommentId.cs`, registered at
   `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`). Its Tickets module has no email or
   money field, so the trade-off now rests on Store's `Order.ContactEmail` and ADC's
   `Ticket.OrderEmail`.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-25)
Re-verified against MMCA.Common v1.356.0. The decision is unchanged; the `Address` factory checks more.

1. **`Address.Create` enforces the six lengths.** It refused only an empty first line, so an over-long field
   passed the factory. `AddressInvariants.EnsureFieldsAreValid`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/AddressInvariants.cs`) now also refuses a field
   over its maximum (200, 200, 100, 100, 20 and 100 characters) with codes such as `Address.City.MaxLength`, and
   `EnsureAddressIsValid` applies the same rules to an existing address. The limits are the constants the EF
   mapping already used.

## Revision (2027-01-01)
Re-verified against current source. No decision changed: the value-object set, the factory shape and the
Store and ADC adoption sites stand as recorded. The Helpdesk adoption record moved, and one internal
member named in an earlier revision is gone.

1. **Helpdesk adopts `Email`.** Its Identity module types `User.Email` as the framework `Email`
   (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Domain/Users/User.cs`), validates it
   through `Email.Create` in `UserInvariants.EnsureEmailIsValid` (`Users/UserInvariants.cs`) and maps it
   with `EmailValueConverter`
   (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Infrastructure/Persistence/EntityConfiguration/UserConfiguration.cs`).
   Helpdesk uses no `Money`, `Currency` or `Address`. The adoption bullet and the "Nothing gates"
   trade-off now say so, which supersedes the "uses none of the four value objects" statement in
   Revision (2026-12-18). The Tickets facts recorded there still hold.
2. **`Money.CreateUnsafe` is removed.** The `internal` factory named in Revision (2026-12-06) no longer
   exists in `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Money.cs` (removed in
   v1.357.0). It was never reachable from outside MMCA.Common.Shared, so no consumer path changes.

## Related
ADR-048 (the deliberate opposite call for identifiers: primitives behind aliases, wrapper structs
rejected, because identifiers cross process boundaries constantly and carry no invariant), ADR-115
(the wrapper struct shipped as an opt-in capability, with aliases still the default), ADR-013
(the `Result` pattern these factories implement below the aggregate level), ADR-015 (the
architecture fitness-function approach that `DomainFactoriesReturnResult` follows to enforce the
`Create`-returns-`Result` shape on value objects too).
