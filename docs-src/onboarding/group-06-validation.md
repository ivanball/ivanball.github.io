# 6. Validation

**What this group covers.** This is the framework-level **validation kit** that
`MMCA.Common.Application` ships so every module validates input the same way. It has four parts:
(1) a set of composable **FluentValidation rule sets**, ten general-purpose ones in
`CommonValidationRules.cs` ([`RequiredStringRules<T>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest),
[`OptionalStringRules<T>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest), [`EmailRules<T>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest),
[`AbsoluteUrlRules<T>`](#absoluteurlrulest), [`PositiveIntRules<T>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest),
[`PositiveDecimalRules<T>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest), [`NonNegativeIntRules<T>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest),
[`RequiredIdRules<T, TId>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest),
[`OptionalPositiveIdRules<T, TId>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest),
[`StrongPasswordRules<T>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest)) plus the
six address-field rules ([`AddressLine1Rules<T>`](#addressline1rulest-addressline2rulest-cityrulest-countryrulest),
[`AddressLine2Rules<T>`](#addressline1rulest-addressline2rulest-cityrulest-countryrulest), [`CityRules<T>`](#addressline1rulest-addressline2rulest-cityrulest-countryrulest),
[`StateRules<T>`](#staterulest), [`ZipCodeRules<T>`](#zipcoderulest),
[`CountryRules<T>`](#addressline1rulest-addressline2rulest-cityrulest-countryrulest)) and the [`AddressValidator`](#addressvalidator) that assembles
them, plus two opt-in United States rules ([`UsStateRules<T>`](#usstaterulest),
[`UsZipCodeRules<T>`](#uszipcoderulest)) that an app composes on
top under its own country condition; (2) the shared helper that gives every one of those rules an
optional machine-readable code, or one code per rule,
[`OptionalErrorCodeExtensions`](#optionalerrorcodeextensions); (3) one **convention validator**,
[`CommandRequestValidator<TCommand, TRequest>`](#commandrequestvalidatortcommand-trequest), that
bridges a command to its request's validators; and (4) one **failure-mapping extension**,
[`ValidationFailureExtensions`](#validationfailureextensions), that turns FluentValidation output
into domain [`Error`](group-01-result-error-handling.md#error) values with a stable wire code. Riding
along in the same namespace family is [`CurrentUserServiceExtensions`](#currentuserserviceextensions),
the caller guard that answers the other pre-execution question a handler asks ("is there an
authenticated user at all?"). The per-feature validators that consume all of this (ADC's
`SessionEventIdRules<T>`, Store's `ProductCategoryIdRules<T>` and `CheckoutAddressRequestValidator`)
live in their module chapters, and four of the framework's own auth request validators
(`RegisterRequestValidator` and its change-password, reset-password and confirm-email peers, under
`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Validation/`) are composed from these rule sets
too. The external library underneath is **FluentValidation 12**
([primer §3](00-primer.md#3-the-external-stack-bcl--nuget-external-level-0)); nothing here hand-rolls
validation.

**Where validation sits in the request lifecycle.** Validation is not invoked by handlers.
(Login, registration and token refresh run through the authentication service instead of a handler, and
that service calls its three validators itself.) It is a
cross-cutting stage of the CQRS pipeline
([primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to)), governed by
[ADR-014](https://ivanball.github.io/docs/adr/014-cqrs-decorator-pipeline.html). The shipped command
chain runs ViewAs -> FeatureGate -> Authorization -> Logging -> Caching -> **Validating** -> Timeout ->
Transactional -> handler, and the query chain is the same minus the ViewAs stage and the transaction;
the Caching stage is present only in a host that opts into query caching
(`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`). Two decorators feed
on this chapter's types: [`ValidatingCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#validatingcommanddecoratortcommand-tresult)
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/ValidatingCommandDecorator.cs`)
and [`ValidatingQueryDecorator<TQuery, TResult>`](group-05-cqrs-pipeline.md#validatingquerydecoratortquery-tresult)
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/ValidatingQueryDecorator.cs`),
the second added by the ADR's 2026-08-26 revision so that a query carrying paging or filter input is
gated the same way a command is. Placement is the point: the Validating stage sits *before* the
Timeout stage and
[`TransactionalCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#transactionalcommanddecoratortcommand-tresult),
so an invalid command short-circuits before its execution budget starts and
before a database transaction is ever opened. `[Rubric §6, CQRS & Event-Driven]` assesses whether reads
and writes are separated and whether cross-cutting behavior lives in the pipeline rather than inside
use cases: validation here is one decorator, not an `if (!valid) return` prologue copied into every
handler. `[Rubric §12, Performance & Scalability]` and `[Rubric §24, Forms, Validation & UX Safety]`
apply for the same reason: one gate for every caller of a handler, whether a controller, the
internal-command dispatcher or ADC's MCP reader.

**Every registered validator runs, and they run sequentially.** Both decorators materialize their
injected `IEnumerable<IValidator<T>>` into an array once and, when that array is empty, call the inner
handler untouched, so a use case with no validator pays only a length check. When validators exist,
both decorators hand the array to the shared internal `ValidationGate.ValidateAsync`
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/ValidationGate.cs`), which loops
over **all** of them and unions their failures rather than honoring only the first registration. That
semantic is deliberate and is recorded as the 2026-08-31 correction on ADR-014: a use case can
carry a module-authored validator beside a framework-supplied one, and stopping at the first
registration would turn the others into silently unenforced dead code. The loop is sequential on
purpose, not a `Task.WhenAll`: a validator is free to reach the database through a scoped repository
and a `DbContext` is not thread-safe. The gate returns `null` when every validator passes; only when at
least one failure is collected does the decorator build a typed failure and return it without calling
the handler.

**The failure-mapping boundary.** FluentValidation speaks `ValidationResult` and `ValidationFailure`;
the rest of the codebase speaks the [Result pattern](group-01-result-error-handling.md#result)
([ADR-013](https://ivanball.github.io/docs/adr/013-result-pattern.html)).
[`ValidationFailureExtensions`](#validationfailureextensions)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Extensions/ValidationFailureExtensions.cs`) is
the bridge: a C# `extension(ValidationResult)` block
([primer §4](00-primer.md#c-extensiont-types-read-this-once)) whose public `ToErrors(source)`
delegates to the internal `ToGateErrors`, which projects each
failure into `Error.Validation(WireCode(f), f.ErrorMessage, source, f.PropertyName)`. The wire code keeps a code the rule set supplied, but rewrites
a FluentValidation default code (the validator class name, such as `NotEmptyValidator`) into
`{PropertyPath}.{Rule}` (`Email.Required`), and gives a failure that carries no code at all
`{PropertyPath}.Invalid`, so neither an implementation class name nor an empty code reaches the wire
(`SynthesizeWireCode`, which reads its rule words from the `RuleWords` table).
The gate calls `ToGateErrors` directly with a flag saying whether the validated type wraps a request
through [`ICommandWithRequest<out TRequest>`](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest);
for such a command the leading `Request.` segment is dropped from a synthesized code only, so a
default-coded rule answers under the same code whether its validator ran over the bare request or over
the command that embeds it, while the error's target keeps the full path. The flag is computed once
per type, in the gate's private `RequestShape<T>`.
`Error.Validation` stamps
[`ErrorType.Validation`](group-01-result-error-handling.md#errortype)
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Error.cs`). The shared gate passes the
use-case type name as the `source`, so a downstream consumer can see which command or query produced
the failures, and the failing property name travels as the error's `target`. `ErrorType.Validation`
is what the edge maps to HTTP 400: the client-side reader carries the inverse mapping explicitly
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Http/ProblemDetailsResultReader.cs`), and the
severity table ranks `Validation` at the caller-can-fix-it end so a multi-error failure is never
downgraded from a 403 or 500 to a 400
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/ErrorTypeSeverity.cs`). Nothing in the
domain references FluentValidation, and FluentValidation never sees an `Error`: neither library knows
the other exists, which is `[Rubric §3, Clean Architecture]` (dependencies point inward, the external
library stays at the Application boundary) and `[Rubric §9, API and Contract Design]` (one uniform
failure contract for every validator the gate runs).

**The rule sets: composition over copy-paste.** Each rule class in
`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs` is a tiny
`AbstractValidator<T>` generic over the *parent* type, taking an `Expression<Func<T, ...>>` selector
in its constructor and declaring one field's rules there. Because they are
generic-plus-selector, the same [`EmailRules<T>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest)
validates a value object, a request DTO, or a command; a module
composes it with FluentValidation's `Include(...)` instead of rewriting "non-empty, valid format, max
length" each time. A string rule's length bound is a parameter, never a literal in the rule: the framework's own
registration validator passes its `EmailMaxLength` constant into `EmailRules<RegisterRequest>` and pairs it with
[`StrongPasswordRules<T>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest) and two
[`RequiredStringRules<T>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Validation/RegisterRequestValidator.cs`).
[`StrongPasswordRules<T>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest)
takes its bounds from `PasswordComplexity` rather than from the caller: `MinimumLength` (8) and
`MaximumLength` (128) (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/PasswordComplexity.cs`),
plus four complexity `Matches` rules for uppercase, lowercase, digit, and special character. With a
`codePrefix` each rule answers under its own code (`.Required`, `.MinLength`, `.MaxLength`,
`.Uppercase`, and so on).
That rule is `[Rubric §11, Security]` territory: the complexity policy is defined once, in
`PasswordComplexity`, which the client form attribute also evaluates, so the server rule and the
form give the same complexity verdict.
`[Rubric §1, SOLID]` (one rule set, one responsibility; the composite assembles rather than
duplicates) and `[Rubric §15, Best Practices and Code Quality]` (no copy-pasted limits or messages)
are what the whole file is optimizing for.

**One field, one error code.** Every rule class in `CommonValidationRules.cs` takes an optional
`errorCode`, and
[`OptionalErrorCodeExtensions.WithOptionalErrorCode`](#optionalerrorcodeextensions)
is the internal helper that applies it:
it returns the rule unchanged when the code is `null`, so a call site that omits it keeps
FluentValidation's default code, and calls FluentValidation's `WithErrorCode` when one is supplied.
(The one exception is the format rule of `EmailRules<T>`, which with no code supplied answers under
the `Email` factory's own code.) The
code is applied to **every** rule the class declares for that field, so one field answers under one
code. A rule class that declares more than one rule also takes an
optional `codePrefix` instead, and each rule then answers under `{codePrefix}.{Rule}`
(`Register.Password.MinLength`), so a field whose separate bounds must answer under distinct codes
composes the same rule class rather than re-declaring its rules (`WithRuleCode`); a class given both an
`errorCode` and a `codePrefix` throws an
`ArgumentException` (`EnsureOneCodeShape`). This is what lets modules subclass a framework rule instead of
bypassing it: ADC's `SessionEventIdRules<T>` derives from
[`RequiredIdRules<T, TId>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest) and passes `"Session.EventId.Required"`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/Validation/SessionValidationRules.cs`),
and Store's `ProductCategoryIdRules<T>` derives from
[`OptionalPositiveIdRules<T, TId>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest) with
`"Product.CategoryId.Invalid"`
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/Validation/ProductValidationRules.cs`).
The two id rules also encode a deliberate difference in what "missing" means:
[`RequiredIdRules<T, TId>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest) uses `NotEmpty`, which rejects both `0` for an
integer key and `Guid.Empty` for a GUID key, while [`OptionalPositiveIdRules<T, TId>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest) uses
`GreaterThan(default(TId))` on a nullable and relies on FluentValidation skipping a comparison rule
when the property is `null`, so "positive when provided" needs no `When` clause and no per-pass
recompiled selector.

**Two rules that share their check with the domain.** Most rule sets are self-contained; two
delegate. `EmailRules<T>` runs its format check through
[`EmailInvariants.EnsureEmailIsValid`](group-02-domain-building-blocks.md#emailinvariants), the check
the `Email` value object's factory runs. [`AbsoluteUrlRules<T>`](#absoluteurlrulest), besides the
length bound, calls `Must(BeAnAbsoluteHttpUrl)`, and that predicate
delegates to [`CommonInvariants.EnsureUrlIsWellFormed`](group-02-domain-building-blocks.md#commoninvariants)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs`) and keeps only
its `IsSuccess`. On format, the validator and the domain check therefore answer identically, by
construction rather than by convention. What the URL rule buys is concrete: a plain bounded-string treatment accepts
`javascript:` and `data:` values that become executable the moment a link or an image renders them,
and the invariant's own suppression note says the check must run on the untrusted *string*, before
anything constructs a `Uri` from it. Null or empty passes, since the
fields are optional. ADC's Conference module applies the rule to its optional links:
sponsor logo, website and LinkedIn URLs
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sponsors/Validation/SponsorValidationRules.cs`), speaker LinkedIn, GitHub and website URLs
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Speakers/Validation/SpeakerValidationRules.cs`), event venue-map, sponsorship-packet and ticketing URLs
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/Validation/EventValidationRules.cs`), session live and recording URLs, the activity venue URL, and the partner URLs. Two
links are checked differently: a session asset's URL calls the same invariant through
[`SessionAssetUrl`](group-18-conference-application.md#sessionasseturl), which also refuses an empty
value, and a new speaker's profile picture must pass `SpeakerInvariants.IsAcceptableProfilePicture`.
`[Rubric §11, Security]` assesses whether untrusted input is constrained at the boundary
before it reaches a rendering surface; this rule is where that happens for URLs.

**The address family, a worked example of composition.** The six rules in
`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/AddressValidationRules.cs` follow the
same generic-plus-selector shape, and their length bounds come from
[`AddressInvariants`](group-02-domain-building-blocks.md#addressinvariants) constants rather than
literals, so the database column widths, the domain checks in `Address.Create` and
the validator share one set of limits. Only the first address line is required (`NotEmpty`);
the other five are max-length only. Unlike the general-purpose rule sets, the address rules take no
`errorCode`: each constructor's only optional argument is a `codePrefix`, and with one every rule
answers under
`{codePrefix}.Required` or `{codePrefix}.MaxLength` through the shared `WithRuleCode` helper;
without one they
keep FluentValidation's default codes. [`AddressValidator`](#addressvalidator)
then `Include`s all six against the
[`Address`](group-02-domain-building-blocks.md#address) value object, passing each field its own
`Address.{Field}` prefix, so every failure answers under a code
such as `Address.AddressLine1.Required` or `Address.City.MaxLength` whatever property the address sits
under, and a host localizes each message by code. Consumers pick
whichever half they need: the framework's own
registration validator and Store's customer create and change-address validators attach the whole
composite with `SetValidator(new AddressValidator())`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Validation/RegisterRequestValidator.cs`, `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Customers/UseCases/Create/CustomerCreateRequestValidator.cs`, `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Customers/UseCases/ChangeAddress/CustomerChangeAddressRequestValidator.cs`),
while a DTO that flattens address fields without an `Address` wrapper can include the individual
rule sets instead.

**The US address variant: stricter rules an app opts into.**
The two US rule classes in
`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/UsAddressValidationRules.cs` are composed
by an app that takes United States addresses, on top of length rules (those of the
plain [`AddressValidator`](#addressvalidator), or the app's own) and under whatever country condition the app applies.
There is no US city rule: a required city is a plain
[`RequiredStringRules<T>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest),
which also bounds the length. [`UsStateRules<T>`](#usstaterulest)
requires the state and then checks it with
`Must(UsPostalRegions.IsKnownCode)`, and
[`UsZipCodeRules<T>`](#uszipcoderulest) requires the ZIP code and
then checks `Must(UsPostalRegions.IsValidZipCode)`. With a
`codePrefix` they answer under `.Required` plus `.Unknown` for the state and `.Invalid` for the ZIP
code. Both run
under `Cascade(CascadeMode.Stop)`, so an empty value reports only "You must enter a ..." and never a
second format message. The two predicates live on
[`UsPostalRegions`](group-02-domain-building-blocks.md#uspostalregions) in `MMCA.Common.Shared`
(`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/UsPostalRegions.cs`), deliberately,
so a UI's state picker and the server validator accept exactly the same codes: the 50 states, DC,
five territories and three military regions, matched
case-insensitively with surrounding spaces ignored, and a ZIP of
5 digits or ZIP+4 through a generated, culture-invariant regex with a 100 ms match timeout.
The rules do not check the country: the caller decides which addresses
are US ones, and the plain [`AddressValidator`](#addressvalidator) keeps state and ZIP code optional.
Store's `CheckoutAddressRequestValidator` is the one consumer: it `Include`s `UsStateRules<T>` and `UsZipCodeRules<T>` inside a `When` on a United States
country
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Checkout/CheckoutDeliveryRequestValidator.cs`);
ADC and Helpdesk compose neither.

**Convention over configuration: the request-to-command bridge.** Many commands wrap a request record
and implement [`ICommandWithRequest<out TRequest>`](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest)
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Contracts/ICommandWithRequest.cs`). Rather than
make module authors write a validator for both the request and the command,
[`CommandRequestValidator<TCommand, TRequest>`](#commandrequestvalidatortcommand-trequest)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommandRequestValidator.cs`) takes
the whole `IEnumerable<IValidator<TRequest>>` from the container, de-duplicates it by runtime type so
an assembly scanned twice does not report each failure twice, and attaches each one with
`RuleFor(c => c.Request).SetValidator(validator)`. The wiring is
reflective and lives in the module scan: `ScanModuleApplicationServices`
(`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.ModuleScanning.cs`) first calls
FluentValidation's `AddValidatorsFromAssembly` to pick up every public hand-written validator by
convention, then walks the assembly for types implementing
`ICommandWithRequest<>`, constructs the closed `CommandRequestValidator<TCommand, TRequest>`, and
registers it as `IValidator<TCommand>` with **`TryAddTransient`**, so a command
validator that is already registered wins and the bridge is not added beside it. Common's own validators are registered
separately in `AddApplication` via `AddValidatorsFromAssemblyContaining<ClassReference>()`, because
the per-module scan only sees the module's own assembly (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`); that call
is what puts [`AddressValidator`](#addressvalidator) in the container. For a command the reflective
scan cannot see, for example a closed generic constructed at registration time,
`AddCommandRequestValidator<TCommand, TRequest>()` (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Crud.cs`) is the explicit
form of the same registration, with the same `TryAdd` precedence; `AddEntityCrud`,
`AddEntityUpdateVerb` and `AddEntityUpdate` call it for the update command they register.
`[Rubric §2, Design Patterns]`
(convention over configuration, plus the Decorator pattern the gate itself rides on) and
`[Rubric §15, Best Practices & Code Quality]` (a new command inherits validation without a registration line) both
land here.

**The caller guard that travels with this group.**
[`CurrentUserServiceExtensions`](#currentuserserviceextensions)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Extensions/CurrentUserServiceExtensions.cs`) is
not FluentValidation, but it answers the other question asked before a handler does work: it collapses
the read-then-null-check-then-fail block into
`RequireUserId(code, message, errorType, source)` on
[`ICurrentUserService`](group-08-auth.md#icurrentuserservice), returning
`Result<UserIdentifierType>` and defaulting to `ErrorType.Forbidden` with the shared
`"Access denied."` message. The error *code* stays a
parameter because it names the module, which the framework cannot know. ADC's Engagement module uses
it as the opening guard of its per-user operations (`"CheckIns.Forbidden"` in the seven check-in and
badge handlers, for example
`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/CheckIns/UseCases/CheckInAttendee/CheckInAttendeeHandler.cs`, `"Points.Forbidden"` in the two points handlers, for example
`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Points/UseCases/GetMyPoints/GetMyPointsHandler.cs`, `"Ticket.Forbidden"` in the two ticket handlers, `"LivePolls.Forbidden"` and `"SessionQuestions.Forbidden"` in two controllers,
and the code its caller names in `VerifiedParticipantGate`, which the room check-in handler goes through).
The Conference module calls it once, in
[`RefreshFromSessionizeHandler`](group-18-conference-application.md#refreshfromsessionizehandler) with
`"Event.Sessionize.Forbidden"`, before it stamps the event with the caller's id.
Passing a code as a framework argument, instead of to an `Error` factory in the module, is visible in
governance: ADC's error-catalog fitness test records lowering its scanned-code floor from 66 to 57
when eight codes, `"CheckIns.Forbidden"` and `"Points.Forbidden"` among them, moved into framework
arguments the scanner could not read, and raising it again as later MMCA.Common scans learned to read
more code sites, `RequireUserId` arguments included, to the current floor of 271 (`MinimumErrorCodes` in
`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Contracts/ErrorCatalogTests.cs`). That is
`[Rubric §34, Architecture Governance and Documentation]` at work: the test that measures the
codebase is updated along with the abstraction it measures.

**End to end, concretely.** A request arrives at a controller or endpoint, is mapped to a command, and
is dispatched. The pipeline reaches the Validating stage, which resolves every `IValidator<TCommand>`
the container holds: a hand-written one found by the assembly scan or, for a request-wrapping command
that has none, the auto-registered `CommandRequestValidator` that forwards to the request's validators. Those validators run the composed
rule sets: ADC's session rules, for instance, derive `SessionTitleRules<T>` from
[`RequiredStringRules<T>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest) and `SessionEventIdRules<T>` from
[`RequiredIdRules<T, TId>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/Validation/SessionValidationRules.cs`). If every validator passes, the call moves on through the Timeout and
Transactional decorators to the handler, which runs under a time budget only if the command implements
`IHasTimeout` and inside a transaction only if it implements `ITransactional`. If any fails, the gate's
`ToGateErrors` call converts the union of failures into `ErrorType.Validation` errors, the decorator logs a debug line naming the
command and the error count and returns a failed `Result`
**without running the handler or opening a transaction**; the edge maps it to a 400 that carries every
error. The rule sets and the gate
live in `MMCA.Common.Application` so ADC, Store, and Helpdesk inherit the same email, password,
address, id, and URL rules and the same auto-validation convention. Module validators add their
domain-specific rules on top. There is no ADR dedicated to validation: it is governed by
[ADR-014](https://ivanball.github.io/docs/adr/014-cqrs-decorator-pipeline.html) for the gate, its
placement and where each kind of validation lives, [ADR-013](https://ivanball.github.io/docs/adr/013-result-pattern.html) for the failure
contract the gate emits, and by architecture fitness tests, among them the packaged
[`CommandValidatorCoverageTestsBase`](group-29-testing-infrastructure.md#commandvalidatorcoveragetestsbase), which fails when a data-carrying command that is
neither allow-listed nor the generic delete command has neither its own
validator nor one reached through the `CommandRequestValidator` bridge.

### OptionalErrorCodeExtensions

> MMCA.Common.Application · `MMCA.Common.Application.Validation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs` · Level 0 · class (internal static)

- **What it is**: a three-member internal helper that lets every reusable rule fragment in
  `CommonValidationRules.cs`, `AddressValidationRules.cs` and `UsAddressValidationRules.cs` accept an *optional* machine-readable
  error code without any of them branching on it. It supports two code shapes: one `errorCode` for
  every rule of a field, or a `codePrefix` that gives each rule its own `{codePrefix}.{Rule}` code.
  Given neither, it hands the rule straight back untouched.

- **Depends on**: FluentValidation's `IRuleBuilderOptions<T, TProperty>` (NuGet). No first-party
  dependencies: this is the lowest primitive in the
  validation kit. Every rule class in the same assembly's three rule files calls it, and its output feeds
  [`ValidationFailureExtensions`](#validationfailureextensions), which passes a code set this way
  unchanged onto the domain [`Error`](group-01-result-error-handling.md#error).

- **Concept introduced, the machine-readable error code alongside the human message.**
  A FluentValidation failure carries two independent strings: an `ErrorMessage` meant for a person and
  an `ErrorCode` meant for a program. Left alone, FluentValidation fills the code with the *validator's*
  name (`"NotEmptyValidator"`, `"MaximumLengthValidator"`), which is useless to a caller that wants to
  branch on "the question text was missing" rather than "some non-empty rule failed somewhere". (The
  gate replaces such a default with `{PropertyPath}.{Rule}`, see
  [`ValidationFailureExtensions`](#validationfailureextensions), but that code follows the property
  name, not a name the module chose.) The class remarks give the reason for the helper: a module
  validator that needs its own machine-readable code composes the shared bases instead of re-writing
  the rule by hand. `[Rubric §9, API & Contract Design]` assesses whether the contract a client codes
  against is stable and uniform; a caller-supplied code such as `"Sponsor.EventId.Required"` is part of
  that contract, where the FluentValidation default is an implementation detail that would change if
  the rule were re-expressed. `[Rubric §15, Best Practices & Code Quality]`: because the code rides in as one optional
  constructor argument, adding a coded rule never forks the shared fragment into a bespoke copy.
  The remarks spell out the two shapes: an `errorCode` is applied
  to **every** rule the fragment declares for that field, so one field answers under one code, while
  a fragment that declares more than one rule also accepts a `codePrefix` under which each rule
  answers separately (`Register.Password.MinLength`), so a field whose bounds must answer under
  *distinct* codes composes the same fragment rather than re-declaring its rules.

- **Walkthrough**: the class is `internal static`, so it is invisible outside
  `MMCA.Common.Application`; consumers reach the behavior only through the `errorCode` and
  `codePrefix` parameters on the rule classes. It has three members:
  - `WithRuleCode<T, TProperty>(rule, errorCode, codePrefix, ruleName)` is the one the
    prefix-capable fragments call per rule (the format rule of `EmailRules<T>` is the exception: it
    resolves its code inline, because it has a default of its own). With no prefix it falls back to `WithOptionalErrorCode`; with
    one it stamps `WithErrorCode($"{codePrefix}.{ruleName}")`, so `RequiredStringRules<T>` given
    `"Register.FirstName"` answers under `Register.FirstName.Required` and
    `Register.FirstName.MaxLength`.
  - `EnsureOneCodeShape(errorCode, codePrefix)` throws an `ArgumentException` naming
    `codePrefix` when a caller supplies both, because the two describe different code shapes and
    accepting both would silently drop one. Every fragment that takes a prefix and an
    `errorCode` calls it first.
  - `WithOptionalErrorCode<T, TProperty>(rule, errorCode)` is an expression body that reads
    `errorCode is null ? rule : rule.WithErrorCode(errorCode)`. Returning the *same*
    `IRuleBuilderOptions` in the null case is what makes it chainable in the middle of a fluent rule
    chain, and is what leaves a caller that omits the code with FluentValidation's default, the intent
    the method's doc comment states.

- **Why it's built this way**: the alternative (an `if` inside each rule constructor) would have
  repeated the null check and the prefix formatting in every fragment. Making the resolution an
  extension keeps every rule chain a single fluent expression while giving all three rule files a uniform code
  behavior, and the guard makes the invalid combination fail at construction rather than at the first
  failed validation.

- **Where it's used**: only inside `MMCA.Common.Application`. `WithOptionalErrorCode` directly in the
  single-code fragments;
  `WithRuleCode` in the prefix-capable ones and in
  the address and US address fragments, which pass `null` for the single code; `EnsureOneCodeShape`
  at the top of the four
  constructors that take both parameters.

### RequiredStringRules<T>, OptionalStringRules<T>, EmailRules<T>, PositiveIntRules<T>, PositiveDecimalRules<T>, NonNegativeIntRules<T>, RequiredIdRules<T, TId>, OptionalPositiveIdRules<T, TId>, StrongPasswordRules<T>

> MMCA.Common.Application · `MMCA.Common.Application.Validation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs` · Levels 0 to 4 · classes (`AbstractValidator<T>` subclasses)

- **What it is**: nine reusable FluentValidation rule fragments, each enforcing exactly one field
  contract (a required string with a length ceiling, a positive integer, a supplied identifier, a
  strong password). A request or command validator composes them with FluentValidation's `Include()`
  instead of restating the same `RuleFor` chain. Each member, with the rule chain
  its constructor builds:

  | Type | Rule chain (every one takes an `errorCode`; three also take a `codePrefix`) |
  |------|-------------------------------------------------------------------|
  | `RequiredStringRules<T>` | `NotEmpty()` + `MaximumLength(maxLength)`; `errorCode` or `codePrefix` |
  | `OptionalStringRules<T>` | `MaximumLength(maxLength)` only (nullable selector, null passes) |
  | `EmailRules<T>` | `NotEmpty()` + `Must(BeAWellFormedEmail)` (the `Email` factory's check) + `MaximumLength` of `maxLength` clamped to `EmailInvariants.MaxLength`; `errorCode` or `codePrefix` |
  | `PositiveIntRules<T>` | `GreaterThan(0)` over `int` |
  | `PositiveDecimalRules<T>` | `GreaterThan(0)` over `decimal` |
  | `NonNegativeIntRules<T>` | `GreaterThanOrEqualTo(0)` over `int` |
  | `RequiredIdRules<T, TId>` | `NotEmpty()` over `TId : notnull` (rejects `0` and `Guid.Empty`) |
  | `OptionalPositiveIdRules<T, TId>` | `GreaterThan(default(TId))` over `TId?` (null passes) |
  | `StrongPasswordRules<T>` | `NotEmpty()` + the 8 to 128 band read from `PasswordComplexity` + four `Matches(...)` over its generated regexes; `errorCode` or `codePrefix` |

  The tenth class in the file, [`AbsoluteUrlRules<T>`](#absoluteurlrulest), is a Level 6 sibling
  (it reaches into a domain invariant) and is covered separately.

- **Depends on**: FluentValidation's `AbstractValidator<T>` (NuGet, primer §3),
  `System.Linq.Expressions.Expression<Func<T, ...>>` and `System.Globalization.CultureInfo` (BCL), and the file-local
  [`OptionalErrorCodeExtensions`](#optionalerrorcodeextensions). Two members reach further.
  `StrongPasswordRules<T>` uses
  [`PasswordComplexity`](group-08-auth.md#passwordcomplexity) from `MMCA.Common.Shared.Auth`,
  and `EmailRules<T>` delegates its format check to
  [`EmailInvariants`](group-02-domain-building-blocks.md#emailinvariants), the check the
  [`Email`](group-02-domain-building-blocks.md#email) value object's factory runs,
  which is what lifts it to Level 4. The rest sit at the very bottom of the Application layer, which
  is why they carry no invariant constants and the string ones take `maxLength` as an argument. A request
  validator composed from them is bridged onto its command by
  [`CommandRequestValidator<TCommand, TRequest>`](#commandrequestvalidatortcommand-trequest).

- **Concept introduced, reusable FluentValidation rule fragments via `Include()`.**
  This is the first place the guide meets FluentValidation's *fragment composition* idiom. Rather than
  each validator owning a long `RuleFor(...)` chain, a fragment is a tiny `AbstractValidator<T>` whose
  constructor declares **one** field's rules, and a real validator pulls it in with
  `Include(new RequiredStringRules<RegisterRequest>(x => x.FirstName, "First name", NameMaxLength, codePrefix: "Register.FirstName"))`
  (a live example at
  `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Validation/RegisterRequestValidator.cs`).
  Two design choices make a fragment reusable across unrelated types: it is **generic over `T`** (the
  parent that holds the field), and it takes a **selector expression** rather than inheriting from that
  parent, so the same `EmailRules<T>` validates a `RegisterRequest`, a bare value object, or a command
  with no inheritance coupling. `[Rubric §24, Forms, Validation & UX Safety]` assesses whether
  validation is defined once and reused rather than copy-pasted across create and update paths; these
  fragments are the framework's answer. `[Rubric §1, SOLID]`: each fragment has one responsibility (one
  field contract), so the minimum password length is one constant, `PasswordComplexity.MinimumLength`,
  rather than a number repeated in every module's validator (the localized messages in the framework's
  resource files spell the number out, so they change with it). `[Rubric §11, Security]` applies narrowly to the
  password fragment: the complexity policy is expressed once, in framework code that both apps consume,
  so a module that composes the fragment cannot ship a weaker one.

- **Walkthrough**: the single-rule fragments are one expression body (`=>` returning the configured
  `RuleFor` chain); the multi-rule ones (`RequiredStringRules<T>`, `EmailRules<T>`,
  `StrongPasswordRules<T>`) use a block body because they first call
  `OptionalErrorCodeExtensions.EnsureOneCodeShape`. Every constructor takes `string? errorCode = null`;
  those three add `string? codePrefix = null` after it.
  - `RequiredStringRules<T>` takes `(selector, fieldName, maxLength, errorCode, codePrefix)`,
    guards the code shape and chains
    `NotEmpty().WithMessage($"You must enter a {fieldName}")` then `MaximumLength(maxLength)`, coded
    `Required` and `MaxLength` under a prefix. The
    `fieldName` is interpolated into the human message, so one fragment yields "You must enter a Title"
    or "You must enter a First name". The length message is built with
    `string.Create(CultureInfo.InvariantCulture, $"...")` so the numeric limit formats
    identically whatever the ambient culture is.
  - `OptionalStringRules<T>` drops the `NotEmpty`; its selector is `Func<T, string?>` and
    only the ceiling is enforced.
  - `EmailRules<T>` puts a format rule between `NotEmpty` and `MaximumLength`, with the
    message "You must enter a valid {fieldName}". The rule is not FluentValidation's
    `EmailAddress()` but `Must(BeAWellFormedEmail)`, which trims the value and calls
    `EmailInvariants.EnsureEmailIsValid`, so an address the validator accepts is one the domain accepts
    too. It passes an empty value (left to the required rule) and one longer than
    `EmailInvariants.MaxLength` (left to the length rule), so each failure is reported once. Because
    the format check hands every over-long value to the length rule, that rule does not use the
    caller's `maxLength` as given: it uses `Math.Min(maxLength, EmailInvariants.MaxLength)`,
    and the length message interpolates that effective limit, so a caller limit above the
    domain's cannot admit an address the `Email` factory then refuses. With no
    code supplied, the format failure answers under the `Email` factory's own code, read from
    the invariant into the static `InvalidFormatCode` so the two cannot drift; a prefix
    yields `{codePrefix}.Required`, `.Invalid` and `.MaxLength`.
  - `PositiveIntRules<T>`, `PositiveDecimalRules<T>` and `NonNegativeIntRules<T>` take only `(selector, fieldName, errorCode)`, no length, and emit one
    comparison rule each. The first two share the message "{fieldName} must be a positive value"; the
    third reads "{fieldName} must be greater than or equal to 0".
  - `RequiredIdRules<T, TId>` is constrained `where TId : notnull` and uses
    `NotEmpty()`. The remarks explain why that operator and not `GreaterThan(0)`:
    `NotEmpty` rejects `0` for an integer key **and** `Guid.Empty` for a `Guid` key, which is exactly
    what "no id was supplied" looks like on the wire for both shapes. Its message interpolates the
    field phrase verbatim into "You must specify {fieldName}", so the caller supplies the article and
    any qualifier, for example `"an Event for the Sponsor"`
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sponsors/Validation/SponsorValidationRules.cs`).
  - `OptionalPositiveIdRules<T, TId>` is constrained
    `where TId : struct, IComparable<TId>, IComparable`, takes a nullable
    `Expression<Func<T, TId?>>` selector and applies `GreaterThan(default(TId))`. The remarks record the mechanism that keeps it cheap: FluentValidation skips a comparison rule
    when the nullable property holds `null`, so "must be positive *when provided*" needs no `When`
    clause and no selector recompiled per validation pass.
  - `StrongPasswordRules<T>` takes `(selector, errorCode, codePrefix)`: its messages are
    fixed strings, not parameterized by a field name. Nothing is inline: the band comes from
    `PasswordComplexity.MinimumLength` (8) and `MaximumLength` (128)
    (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/PasswordComplexity.cs`), interpolated
    into the length messages under the invariant culture, and its four `Matches(...)`
    calls pass the `Uppercase`, `Lowercase`, `Digit` and `SpecialCharacter` regex properties. Those are `[GeneratedRegex]` members over the Unicode classes `\p{Lu}`,
    `\p{Ll}`, `\p{Nd}` and `[^\p{L}\p{Nd}]`, each with a 1000 ms match timeout
    (`PasswordComplexity.cs`), so an accented or CJK letter counts as a letter, never as the
    special character. Under a prefix the seven rules answer as `{codePrefix}.Required`, `.MinLength`,
    `.MaxLength`, `.Uppercase`, `.Lowercase`, `.Digit` and `.SpecialCharacter`. The doc
    comment states why the policy is read rather than restated: `PasswordComplexity` is
    the one definition the client form attribute
    [`PasswordComplexityAttribute`](group-15-common-ui-framework.md#passwordcomplexityattribute) also
    evaluates, so server and client agree on complexity, and `PasswordRuleParityTests`
    (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Ui/PasswordRuleParityTests.cs`)
    compares the two verdicts over twelve sample passwords. The attribute leaves an empty value and the
    128-character ceiling to `[Required]` and `[StringLength]` on the form model.

- **Why it's built this way**: these fragments are the DRY core of the validation story. Because they
  live in `MMCA.Common.Application` and are generic, both ADC and Store inherit identical, tested field
  rules. `[Rubric §33, Developer Experience]`: a new request validator in any module reads as a short
  list of `Include(...)` calls, and a framework-level tightening propagates to every consumer on the
  next package bump instead of being missed in some forgotten validator. There is no dedicated ADR for
  validation; [ADR-014](https://ivanball.github.io/docs/adr/014-cqrs-decorator-pipeline.html) states
  where each kind of validation lives, and the architecture fitness tests enforce the layering rules.

- **Where it's used**: modules consume them two ways. **By subclassing**, to bind a domain's invariant
  constant and error code once: `SpeakerFirstNameRules<T> : RequiredStringRules<T>`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Speakers/Validation/SpeakerValidationRules.cs`),
  `SponsorEventIdRules<T> : RequiredIdRules<T, EventIdentifierType>`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sponsors/Validation/SponsorValidationRules.cs`),
  `ProductCategoryIdRules<T> : OptionalPositiveIdRules<T, CategoryIdentifierType>`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/Validation/ProductValidationRules.cs`),
  and `CustomerEmailRules<T> : EmailRules<T>`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Customers/Validation/CustomerValidationRules.cs`).
  **By direct inclusion**, with the limit passed at the call site: ADC's `SpeakerEmailRules<T>` includes
  `EmailRules<T>` inside a `When` guard because the field is optional, and Store's
  `CheckoutAddressRequestValidator` includes `RequiredStringRules<T>` with the `AddressInvariants`
  limits. The framework's own auth validators use them this way too: [`RegisterRequestValidator`](group-08-auth.md#registerrequestvalidator)
  includes `EmailRules`, `StrongPasswordRules` and two `RequiredStringRules`, each under its own
  `Register.*` prefix
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Validation/RegisterRequestValidator.cs`),
  [`ChangePasswordRequestValidator`](group-08-auth.md#changepasswordrequestvalidator) includes
  `StrongPasswordRules` for the new password under `ChangePassword.NewPassword`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Validation/ChangePasswordRequestValidator.cs`),
  [`ResetPasswordRequestValidator`](group-08-auth.md#resetpasswordrequestvalidator) includes it
  under `ResetPassword.NewPassword`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Validation/ResetPasswordRequestValidator.cs`),
  and [`ConfirmEmailRequestValidator`](group-08-auth.md#confirmemailrequestvalidator) includes it
  under `ConfirmEmail.NewPassword` when the request carries a new password
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Validation/EmailConfirmationRequestValidators.cs`).
  A validator registered for a command or query is invoked by the validating decorators
  ([`ValidatingCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#validatingcommanddecoratortcommand-tresult)
  on the write side) before the handler runs; the registration validator is run by
  [`AuthenticationServiceBase<TUser>`](group-08-auth.md#authenticationservicebasetuser) directly, and
  Helpdesk's `FirstAdministratorSeeder` runs `StrongPasswordRules<T>` itself on the configured password.
  Behavior is pinned by `CommonValidationRulesTests` in
  [group-29](group-29-testing-infrastructure.md#per-project-test-rollup), which exercises the
  verdicts, the optional-code path and the per-rule prefix codes
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Validation/CommonValidationRulesTests.cs`).

### CommandRequestValidator<TCommand, TRequest>

> MMCA.Common.Application · `MMCA.Common.Application.Validation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommandRequestValidator.cs` · Level 1 · class (sealed)

- **What it is**: an auto-registered `AbstractValidator<TCommand>` for any command implementing
  [`ICommandWithRequest<out TRequest>`](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest). It
  validates the command by delegating to the `IValidator<TRequest>` registrations for the embedded
  request payload, so a module author writes rules for the request only and the command is validated
  for free.

- **Depends on**: [`ICommandWithRequest<out TRequest>`](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest)
  (Level 0; its `Request` property is the bridge, declared at
  `MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Contracts/ICommandWithRequest.cs`) and
  FluentValidation's `AbstractValidator<T>` / `IValidator<T>` / `SetValidator`. Registered by the
  Application-layer [`DependencyInjection`](group-14-module-system-composition.md#dependencyinjection)
  scan.

- **Concept introduced, convention-over-configuration validation.** `[Rubric §2, Design Patterns]`
  assesses whether recurring structure is handled by a named, reusable mechanism instead of repeated by
  hand; `[Rubric §9, API & Contract Design]` assesses whether input validation is applied uniformly at
  the edge. Many write-side commands are thin wrappers carrying a request DTO, for example ADC's
  [`UpdateSessionCommand`](group-18-conference-application.md#updatesessioncommand), which holds a
  `SessionUpdateRequest` beside the session id and the row version. Without this type a module would have to
  register a validator for both the request *and* the command. Instead the framework closes
  `CommandRequestValidator<TCommand, TRequest>` over the pair and routes command validation into the
  request's registered validators.

- **Walkthrough**: the class is sealed and constrained `where TCommand : ICommandWithRequest<TRequest>`, which is what makes the `c.Request` selector compile. The constructor receives
  `IEnumerable<IValidator<TRequest>>` by DI, null-guards it with `ArgumentNullException.ThrowIfNull`, then iterates `requestValidators.DistinctBy(v => v.GetType())` and calls
  `RuleFor(c => c.Request).SetValidator(validator)` once per surviving validator. Three
  behaviors follow, the first two documented on the class:
  - **Every** registered validator for the request runs, not just the first. That matches the
    policy the command and query decorators already apply to `IValidator<TCommand>`: a module that
    authors a validator beside a framework-supplied one expects both rule sets enforced, and honoring
    only the first registration would turn the rest into dead code. FluentValidation unions the
    failures of rules placed on one property.
  - Registrations are **de-duplicated by runtime type**, so a validator class registered
    twice (a module assembly scanned twice, say) reports each failure once rather than in duplicate.
  - An **empty** collection is not an error: the loop simply adds no rule, and the bridge is a no-op for
    a request with no validator (the remarks on `AddCommandRequestValidator` in
    `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Crud.cs` say so).

- **Why it's built this way**: it removes the most common piece of validation boilerplate (restating
  request rules at the command level) while staying overridable. Registration is by `TryAdd`, so the
  convention never blocks a bespoke case. Two registration paths exist, both using `TryAddTransient`:
  the reflection scan in `ScanModuleApplicationServices` walks the module assembly for commands
  implementing `ICommandWithRequest<>`, builds the closed generic and registers it
  (`DependencyInjection.ModuleScanning.cs`) after
  `services.AddValidatorsFromAssembly(moduleAssembly)` has already picked up every public hand-written
  validator; and the explicit helper `AddCommandRequestValidator<TCommand, TRequest>()`
  (`DependencyInjection.Crud.cs`) does the same thing for one pair, which is how `AddEntityCrud`,
  `AddEntityUpdateVerb` and `AddEntityUpdate` wire their update commands. An explicit
  `IValidator<TCommand>` registered first always wins.

- **Where it's used**: the closed generic is registered per command, by the module scan or by the
  generic update registrations above. At runtime
  [`ValidatingCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#validatingcommanddecoratortcommand-tresult)
  injects `IEnumerable<IValidator<TCommand>>` and materializes it into an array
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/ValidatingCommandDecorator.cs`), skips validation entirely when the array is empty, and otherwise hands the array to
  the shared `ValidationGate.ValidateAsync`, which runs every validator in turn and accumulates
  the failures through the internal `ToGateErrors` of
  [`ValidationFailureExtensions`](#validationfailureextensions)
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/ValidationGate.cs`). Covered by
  `CommandRequestValidatorTests` in
  [group-29](group-29-testing-infrastructure.md#per-project-test-rollup).

### UsStateRules<T>

> MMCA.Common.Application · `MMCA.Common.Application.Validation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Validation/UsAddressValidationRules.cs` · Level 2 · class (sealed, `AbstractValidator<T>` subclass)

- **What it is**: a FluentValidation fragment that requires a US address's state and accepts only a
  USPS region code: the 50 states, DC, the five inhabited territories and the three military regions.
  A sibling of [`UsZipCodeRules<T>`](#uszipcoderulest); a required US city has no fragment of its
  own, since it is a plain `RequiredStringRules<T>`.

- **Depends on**: [`UsPostalRegions`](group-02-domain-building-blocks.md#uspostalregions) from
  `MMCA.Common.Shared.ValueObjects.Contact`, whose
  `IsKnownCode` is the predicate; that Shared dependency is what lifts it to Level 2. Plus
  FluentValidation's `AbstractValidator<T>`, `CascadeMode` and `Must`.

- **Concept introduced**: none new. The US rule classes are opt-in fragments an app composes with its
  own length rules, under its own country condition, because they do not check
  the country. `[Rubric §24, Forms, Validation & UX Safety]`: the accepted code list is one Shared
  definition, and the `UsPostalRegions` doc comment
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/UsPostalRegions.cs`) states it
  lives in Shared so a UI's state picker and the server's validation accept exactly the same codes.

- **Walkthrough**: the constructor is one expression body over a nullable string selector
  and an optional `codePrefix`. `Cascade(CascadeMode.Stop)` stops the chain at the first
  failure, so an empty state reports only "You must enter a State" rather than also failing
  the code check. The second rule is `Must(UsPostalRegions.IsKnownCode)` with the message
  "State must be a two-letter US state, territory or military region code". `IsKnownCode` trims the
  value and matches it case-insensitively against a `FrozenSet<string>` of the codes,
  so `" ga "` passes while the full name `"Georgia"` does not.
  Like `UsZipCodeRules<T>`, and unlike the general rule classes, it takes no single `errorCode`;
  with a prefix the two rules answer under
  `{codePrefix}.Required` and `{codePrefix}.Unknown` through
  [`OptionalErrorCodeExtensions`](#optionalerrorcodeextensions).

- **Why it's built this way**: the accepted codes are derived from `UsPostalRegions.All`, the list a
  picker renders from, so a picker cannot offer a value the server then rejects, and the code list
  changes in one file. Store's checkout and profile pages render their state pickers from it.

- **Where it's used**: no production type in `MMCA.Common/Source` includes it; the `UsPostalRegions`
  doc comment names it as the server side of the shared code list. Its one production consumer is Store's
  `CheckoutAddressRequestValidator`, which includes it when the country is the United States
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Checkout/CheckoutDeliveryRequestValidator.cs`).
  The framework's tests compose it in a test-local validator as
  `Include(new UsStateRules<Address>(p => p.State, codePrefix is null ? null : $"{codePrefix}.State"))`
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Validation/UsAddressValidationRulesTests.cs`).

### UsZipCodeRules<T>

> MMCA.Common.Application · `MMCA.Common.Application.Validation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Validation/UsAddressValidationRules.cs` · Level 2 · class (sealed, `AbstractValidator<T>` subclass)

- **What it is**: a FluentValidation fragment that requires a US address's ZIP code and accepts only
  five digits or ZIP+4 (`12345` or `12345-6789`). A sibling of
  [`UsStateRules<T>`](#usstaterulest).

- **Depends on**: [`UsPostalRegions`](group-02-domain-building-blocks.md#uspostalregions), whose
  `IsValidZipCode` is the predicate (hence Level 2), plus FluentValidation's `AbstractValidator<T>`,
  `CascadeMode` and `Must`.

- **Concept introduced**: none new; see [`UsStateRules<T>`](#usstaterulest) for the opt-in US
  fragment pattern.

- **Walkthrough**: the constructor mirrors `UsStateRules<T>`, including the optional
  `codePrefix`: `Cascade(CascadeMode.Stop)`, then `NotEmpty()` with "You must enter a Zip
  Code", then `Must(UsPostalRegions.IsValidZipCode)` with "Zip Code must be 5 digits or ZIP+4
  (12345-6789)". `IsValidZipCode` trims the value and matches it against a `[GeneratedRegex]`
  `^[0-9]{5}(-[0-9]{4})?$` declared `CultureInvariant | ExplicitCapture` with a 100 ms match timeout;
  the class is `[0-9]` rather than `\d` on purpose, because .NET's `\d`
  matches every Unicode decimal digit. No single `errorCode`; with a prefix the rules answer under
  `{codePrefix}.Required` and `{codePrefix}.Invalid`.

- **Why it's built this way**: the pattern lives beside the region codes in Shared rather than inline
  in the rule, so the format check is one definition any layer can call.

- **Where it's used**: no production type in `MMCA.Common/Source` includes it; the `UsPostalRegions`
  doc comment names it beside `UsStateRules<T>`. Store's `CheckoutAddressRequestValidator` includes it
  beside that rule, under the same United States condition. The framework's tests compose it in the
  same test-local validator as
  `Include(new UsZipCodeRules<Address>(p => p.ZipCode, codePrefix is null ? null : $"{codePrefix}.ZipCode"))`
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Validation/UsAddressValidationRulesTests.cs`).

### StateRules<T>
> MMCA.Common.Application · `MMCA.Common.Application.Validation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Validation/AddressValidationRules.cs` · Level 4 · class (sealed)

- **What it is**: a one-rule FluentValidation fragment for the optional `State` field of a postal
  address. It is generic over the parent type `T` and takes a selector expression, so it can be
  included by any validator whose model carries a state / province / region string, not only by a
  validator for the [`Address`](group-02-domain-building-blocks.md#address) value object.
- **Depends on**: FluentValidation's `AbstractValidator<T>` (NuGet, [primer §3](00-primer.md#3-the-external-stack-bcl--nuget-external-level-0)),
  `System.Linq.Expressions.Expression<Func<T, string?>>` (BCL),
  [`AddressInvariants`](group-02-domain-building-blocks.md#addressinvariants) for the length ceiling
  (from `MMCA.Common.Shared.ValueObjects.Contact`), and the internal
  [`OptionalErrorCodeExtensions`](#optionalerrorcodeextensions) helper. It sits at
  Level 4 purely because of the `AddressInvariants` reference: structurally it is the same fragment shape as the
  Level-0 [`OptionalStringRules<T>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest).
- **Concept**: the reusable rule-fragment idiom introduced by
  [`RequiredStringRules<T>`](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest) and the other
  `MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs` fragments,
  specialised to one address field. `[Rubric §1, SOLID]` assesses whether each unit has one reason to
  change; this class has exactly one, the state field's contract, and the number that expresses that
  contract lives in a single shared constant rather than being retyped at each call site.
  `[Rubric §24, Forms, Validation & UX Safety]` assesses whether validation is defined once and reused
  across create and update paths instead of copy-pasted; including this fragment is how a request
  validator gets the state rule without restating it.
- **Walkthrough**: the whole class is a constructor with an expression body. It takes `Expression<Func<T, string?>> selector` plus an
  optional `string? codePrefix = null` and calls
  `RuleFor(selector).MaximumLength(AddressInvariants.StateMaxLength)`. The selector is **nullable**
  (`string?`), which encodes the fact that state is optional on
  [`Address`](group-02-domain-building-blocks.md#address)
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Address.cs` declares `State` as
  `string?`): there is no `NotEmpty()` in the chain, so `null` and `""` both pass and only an
  over-length value fails. The message is built with
  `string.Create(CultureInfo.InvariantCulture, $"State cannot be longer than {AddressInvariants.StateMaxLength} characters")`, so the number a user sees is the same constant the rule enforces, and the interpolation is
  culture-invariant rather than dependent on the ambient culture of the validating thread. The current
  value of that constant is `100`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/AddressInvariants.cs`). The
  chain ends in `.WithRuleCode(null, codePrefix, "MaxLength")`, the internal helper in
  `MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs`: with a
  prefix such as `Address.State` the failure answers under `Address.State.MaxLength`; without one the
  helper applies no code, so the failure keeps FluentValidation's default `MaximumLengthValidator`
  code, which [`ValidationFailureExtensions`](#validationfailureextensions) replaces with
  `{PropertyPath}.MaxLength` when it maps the failure to a domain error.
- **Why it's built this way**: the doc comment on `AddressInvariants` calls its max-length constants
  "the one home of these limits": the domain checks, the EF entity configurations, the FluentValidation
  validators and the form fields all read them. Binding the fragment to
  the constant rather than to a literal is what keeps the request-level rule, the domain rule and the
  column width from drifting apart. `Address.Create` checks the same length and fails with the same
  code, `Address.State.MaxLength`.
- **Where it's used**: composed into [`AddressValidator`](#addressvalidator) with
  `codePrefix: "Address.State"`, its only production consumer. It is public, so any module request
  validator whose DTO carries loose address fields can `Include(...)` it directly. It is
  exercised directly by
  [`AddressValidationRulesTests`](group-29-testing-infrastructure.md#per-project-test-rollup)
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Validation/AddressValidationRulesTests.cs`),
  which builds `new StateRules<TestAddressModel>(p => p.State)` against a model type unrelated to
  `Address` and is therefore a live demonstration that the fragment is genuinely parent-agnostic.
- **Caveats / not-in-source**: the rule is length-only. There is no format, enumeration, or
  country-aware check on the state value anywhere in this class; the US-specific code check is a
  separate fragment, [`UsStateRules<T>`](#usstaterulest)
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/UsAddressValidationRules.cs`).

### ZipCodeRules<T>
> MMCA.Common.Application · `MMCA.Common.Application.Validation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Validation/AddressValidationRules.cs` · Level 4 · class (sealed)

- **What it is**: the same one-rule fragment shape as [`StateRules<T>`](#staterulest), bound to the
  optional `ZipCode` field and its own length constant.
- **Depends on**: FluentValidation's `AbstractValidator<T>`, a nullable selector expression,
  [`AddressInvariants`](group-02-domain-building-blocks.md#addressinvariants), and the internal
  [`OptionalErrorCodeExtensions`](#optionalerrorcodeextensions) helper.
- **Concept**: no new concept. See [`StateRules<T>`](#staterulest) for the fragment idiom and the
  `[Rubric §24, Forms, Validation & UX Safety]` treatment; this section records only what differs.
- **Walkthrough**: the constructor takes the selector and the same
  optional `codePrefix`, and its body is
  `RuleFor(selector).MaximumLength(AddressInvariants.ZipCodeMaxLength)` with the message
  "Zip Code cannot be longer than {n} characters", again built through
  `string.Create(CultureInfo.InvariantCulture, ...)`, then `.WithRuleCode(null, codePrefix, "MaxLength")`, so a prefixed failure answers under `{codePrefix}.MaxLength`. `ZipCodeMaxLength` is `20`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/AddressInvariants.cs`), the tightest of
  the six address constants, and the field is nullable on the value object
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Address.cs`), so an absent postal code
  is valid.
- **Why it's built this way**: postal-code formats differ by country, so the framework-level rule
  deliberately bounds length only and leaves any national format rule to a separate fragment that a
  module includes when it knows the country context, such as
  [`UsZipCodeRules<T>`](#uszipcoderulest)
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Validation/UsAddressValidationRules.cs`). Twenty characters is wide enough for the punctuated formats used outside the United
  States while still bounding the string for storage and for the EF column width that shares the
  constant.
- **Where it's used**: included by [`AddressValidator`](#addressvalidator) with
  `codePrefix: "Address.ZipCode"`, its only production consumer, and covered in isolation by
  [`AddressValidationRulesTests`](group-29-testing-infrastructure.md#per-project-test-rollup)
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Validation/AddressValidationRulesTests.cs`),
  which asserts a failure at `ZipCodeMaxLength + 1` characters rather than at a hard-coded 21, so the
  test moves with the constant.

### AddressLine1Rules<T>, AddressLine2Rules<T>, CityRules<T>, CountryRules<T>

> MMCA.Common.Application · `MMCA.Common.Application.Validation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Validation/AddressValidationRules.cs` · Level 4 · classes (sealed, `AbstractValidator<T>`)

- **What it is**: four of the six per-field address rule fragments, each generic over the parent type
  `T` and configured with a selector expression, each pinning its length ceiling to an
  [`AddressInvariants`](group-02-domain-building-blocks.md#addressinvariants) constant rather than a
  literal. The remaining two of the six, [`StateRules<T>`](#staterulest) and
  [`ZipCodeRules<T>`](#zipcoderulest), have the identical shape and their own entries above; the
  composite that assembles all six is [`AddressValidator`](#addressvalidator).

  | Type | Rule chain | Effective limit |
  |------|------------|-----------------|
  | `AddressLine1Rules<T>` | `NotEmpty()` + `MaximumLength(AddressInvariants.AddressLine1MaxLength)` | 200 |
  | `AddressLine2Rules<T>` | `MaximumLength(AddressInvariants.AddressLine2MaxLength)` only | 200 |
  | `CityRules<T>` | `MaximumLength(AddressInvariants.CityMaxLength)` only | 100 |
  | `CountryRules<T>` | `MaximumLength(AddressInvariants.CountryMaxLength)` only | 100 |

  The limits are `public static readonly int` fields on `AddressInvariants`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/AddressInvariants.cs`). The
  framework's EF mapping for an address, `OwnsAddress` in
  [`EntityTypeBuilderExtensions`](group-07-persistence-ef-core.md#entitytypebuilderextensions), sets
  its column lengths from the same fields, so the EF model and the validator read one number (a changed
  limit still needs a migration in each consumer).

- **Depends on**: [`AddressInvariants`](group-02-domain-building-blocks.md#addressinvariants) from
  `MMCA.Common.Shared.ValueObjects.Contact`, the internal
  [`OptionalErrorCodeExtensions`](#optionalerrorcodeextensions) helper, FluentValidation, and
  `System.Globalization` / `System.Linq.Expressions` from the BCL. They share the *shape* of
  the Level 0 fragments in
  [CommonValidationRules](#requiredstringrulest-optionalstringrulest-emailrulest-positiveintrulest-positivedecimalrulest-nonnegativeintrulest-requiredidrulest-tid-optionalpositiveidrulest-tid-strongpasswordrulest)
  but not an inheritance chain, and they sit at Level 4 precisely because they reference the invariant
  constants instead of taking `maxLength` as an argument.

- **Concept introduced, a validation fragment bound to a domain invariant.** The Level 0 fragments are
  policy-free: the caller supplies the number. These four bake in the canonical number by reading it
  from the shared invariant class, which is the right trade when the field has exactly one meaning
  across the whole solution (an address line is an address line in every module).
  `[Rubric §4, DDD]` assesses whether domain rules live in one authoritative place rather than being
  restated per use case; here the length policy lives with the
  [`Address`](group-02-domain-building-blocks.md#address) value object's invariants and the validator
  merely reads it. `[Rubric §24, Forms, Validation & UX Safety]`: because each fragment is generic over
  `T` and selector-driven, the same `CityRules<T>` validates a bare `Address` value object *and* a
  request DTO that carries loose address fields with no `Address` wrapper, a reuse the
  `AddressValidator` doc comment calls out explicitly. `[Rubric §1, SOLID]` (SRP): one fragment per
  field.

- **Walkthrough**: all four are `sealed` and each constructor is a single `=>` expression body.
  `AddressLine1Rules<T>` is the only one of the six with `NotEmpty()`, matching the domain
  invariant `AddressInvariants.EnsureAddressLine1IsValid`, which is likewise the only required-field
  check `EnsureAddressIsValid` performs (its other checks are the six lengths)
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/AddressInvariants.cs`). Its selector
  is a non-nullable `Expression<Func<T, string>>`. The other three take a nullable
  `Expression<Func<T, string?>>` and enforce `MaximumLength` only, matching the
  fact that the second address line, city and country are optional on the value object. The required message is the
  fixed text "You must enter an Address Line 1"; every length message interpolates
  the actual numeric limit through `string.Create(CultureInfo.InvariantCulture, $"...")`, so the message a user sees quotes the same number the constant holds and formats
  culture-independently. Every constructor also takes an optional `string? codePrefix = null`, and each
  rule ends in `.WithRuleCode(null, codePrefix, ruleName)`, the internal helper in
  `MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs`: with a
  prefix each rule answers under `{codePrefix}.{ruleName}` (`AddressLine1Rules<T>` uses `"Required"` and `"MaxLength"`; the other three use `"MaxLength"`).
  Without a prefix the helper applies no code, so the failures keep FluentValidation's default codes
  (`"NotEmptyValidator"`, `"MaximumLengthValidator"`), which
  [`ValidationFailureExtensions`](#validationfailureextensions) replaces with
  `{PropertyPath}.Required` and `{PropertyPath}.MaxLength` when it maps them to domain errors. Unlike
  the Level 0 fragments there is no single
  `errorCode` parameter: these constructors always pass `null` for it, so the per-rule prefix is the
  only code shape they offer.

- **Why it's built this way**: a request validator can include one of these for a loose address field
  without copy-pasting a limit, and a change to the canonical limit flows from `AddressInvariants`
  into every validator and every EF mapping that reads it. Splitting one address validator into six
  per-field fragments is what allows a DTO with only *some* address fields to reuse the relevant
  subset.

- **Where it's used**: within the current source their only production consumer is
  [`AddressValidator`](#addressvalidator), which includes each of them bound to the corresponding
  `Address` property with an `Address.{Field}` prefix. They
  are covered directly by `AddressValidationRulesTests` in
  [group-29](group-29-testing-infrastructure.md#per-project-test-rollup)
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Validation/AddressValidationRulesTests.cs`),
  which asserts the prefixed `Address.AddressLine1.Required` and `Address.AddressLine1.MaxLength`
  codes, the unprefixed default `NotEmptyValidator` code, and, in one theory over the five optional
  fields, that a value one character over the limit fails.

- **Caveats / not-in-source**: each fragment extends `AbstractValidator<T>` directly, not
  `RequiredStringRules<T>` or `OptionalStringRules<T>`. No ADC, Store or Helpdesk validator includes
  them directly, so the reuse-outside-`Address` scenario the `AddressValidator` doc comment describes
  is supported by the design but has no consumer in source. Store's `CheckoutAddressRequestValidator`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Checkout/CheckoutDeliveryRequestValidator.cs`)
  does validate loose address fields, but it requires city and country as well, so it composes
  `RequiredStringRules<T>` with the same `AddressInvariants` constants.

### AddressValidator
> MMCA.Common.Application · `MMCA.Common.Application.Validation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Validation/AddressValidationRules.cs` · Level 5 · class (sealed)

- **What it is**: the composite `AbstractValidator<Address>` for the whole
  [`Address`](group-02-domain-building-blocks.md#address) value object. It declares no rules of its
  own: its entire body is six `Include(...)` calls that bind the six per-field fragments to the six
  `Address` properties.
- **Depends on**: [`Address`](group-02-domain-building-blocks.md#address) (the validated type),
  FluentValidation, and the six Level-4 fragments
  [`AddressLine1Rules<T>`](#addressline1rulest-addressline2rulest-cityrulest-countryrulest), [`AddressLine2Rules<T>`](#addressline1rulest-addressline2rulest-cityrulest-countryrulest),
  [`CityRules<T>`](#addressline1rulest-addressline2rulest-cityrulest-countryrulest), [`StateRules<T>`](#staterulest), [`ZipCodeRules<T>`](#zipcoderulest),
  and [`CountryRules<T>`](#addressline1rulest-addressline2rulest-cityrulest-countryrulest). Through those it depends transitively on
  [`AddressInvariants`](group-02-domain-building-blocks.md#addressinvariants).
- **Concept introduced, composing a value-object validator out of field fragments.**
  `[Rubric §2, Design Patterns]` assesses whether recognised patterns are applied where they earn their
  keep; this is composition rather than inheritance, and FluentValidation's `Include()` is the
  mechanism: a validator of the *same* generic argument runs as part of the including
  validator, against the same instance, so a failure surfaces with the field's own property name and
  message exactly as it would if the fragment ran standalone. `[Rubric §24, Forms, Validation & UX Safety]` assesses reuse
  of validation across paths: because the composite lives in `MMCA.Common.Application` rather than in a
  module, ADC and Store validate an address identically, and the six fragments stay independently
  includable for request DTOs that carry loose address fields without an `Address` wrapper (a case
  the class doc calls out explicitly).
  `[Rubric §14, Testability]`: because each field's rule is a separate type, a test can construct one
  fragment over a throwaway model, which is what
  [`AddressValidationRulesTests`](group-29-testing-infrastructure.md#per-project-test-rollup) does
  before also running the assembled composite over an address with all six fields valid
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Validation/AddressValidationRulesTests.cs`).
- **Walkthrough**: the constructor runs six statements in property
  order:
  `Include(new AddressLine1Rules<Address>(p => p.AddressLine1, codePrefix: "Address.AddressLine1"))`, then `AddressLine2Rules`, `CityRules`, `StateRules`, `ZipCodeRules`, and `CountryRules`, each with the matching `Address.{Field}` prefix. Each fragment is
  closed over `Address` as its `T`, and each selector picks the matching property. The prefixes are
  literals rather than derived from the property path, so, as the class doc states, every failure answers under its own `Address.{Field}.{Rule}` code
  (`Address.AddressLine1.Required`, `Address.City.MaxLength`) whatever property the address sits under
  on the outer request, which is what lets a host localize each message by code.
  `AddressLine1Rules<Address>` is the only fragment in the set that contributes a
  `NotEmpty()`, which is what makes address line 1 the single required
  field of the value object; every other `Include` contributes a max-length bound only. The class is
  `sealed` and holds no state beyond the rules its constructor registers, so a call site can safely
  construct one per use.
- **Why it's built this way**: the domain enforces the same rules as this validator. `Address.Create`
  and `AddressInvariants.EnsureAddressIsValid`, which Store's `Customer` calls in `Create` and
  `ChangeAddress`, both check that address line 1 is not blank
  and that no field is over its maximum
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/AddressInvariants.cs`). The length
  codes are the same on both sides; only a blank line 1 answers differently, `Address.Line1.Empty`
  from the domain and `Address.AddressLine1.Required` from this validator. An `Address` in a request body is built by the private
  `[JsonConstructor]` constructor, which runs no check at all. So for a request that carries an `Address`, this validator is
  what refuses a blank line 1 or an over-long field before the use case runs, with a message tied to
  that field.
- **Where it's used**: module request validators attach it with `SetValidator`, not `Include`, because
  the address is a nested object rather than a set of sibling fields on the request. The framework's
  [`RegisterRequestValidator`](group-08-auth.md#registerrequestvalidator), registered by
  `AddApplication()`, does
  `RuleFor(x => x.Address).SetValidator(new AddressValidator()!).When(x => x.Address is not null)`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Validation/RegisterRequestValidator.cs`).
  Store attaches it the same way for customer creation
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Customers/UseCases/Create/CustomerCreateRequestValidator.cs`),
  while `CustomerChangeAddressRequestValidator`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Customers/UseCases/ChangeAddress/CustomerChangeAddressRequestValidator.cs`)
  attaches it with no `When` clause at all: its doc comment explains that the request's `Address` member
  is `required` and non-nullable, so FluentValidation's child-validator adapter already skips a null
  instance. The two routes to the runtime differ. The Store validators run in the command pipeline:
  [`ValidatingCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#validatingcommanddecoratortcommand-tresult)
  runs the resolved `IValidator<TCommand>` set before the handler executes. `CustomerCreateRequest` is
  itself the command, while the address change is an `UpdateEntityCommand` whose request validators are
  reached through the
  [`CommandRequestValidator<TCommand, TRequest>`](#commandrequestvalidatortcommand-trequest) bridge.
  Registration is not a command: `RegisterAsync` on
  [`AuthenticationServiceBase<TUser>`](group-08-auth.md#authenticationservicebasetuser) runs
  `RegisterRequestValidator` itself, through the
  [`AuthenticationValidators`](group-08-auth.md#authenticationvalidators) bundle. On both routes
  [`ValidationFailureExtensions`](#validationfailureextensions) maps the failures to domain errors.
- **Caveats / not-in-source**: the `!` in the Common and Store registration call sites
  (`RegisterRequestValidator.cs`, `CustomerCreateRequestValidator.cs`) suppresses a
  nullability warning on `SetValidator` for a nullable child property; it does not change the runtime
  behaviour of this validator.

### AbsoluteUrlRules<T>
> MMCA.Common.Application · `MMCA.Common.Application.Validation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs` · Level 6 · class

- **What it is**: a reusable fragment for an **optional URL** field. It applies two rules: a maximum
  length, and a check that any supplied value is an absolute `http` or `https` URI. A `null` or empty
  value passes both; a whitespace-only value fails the second.
- **Depends on**: FluentValidation's `AbstractValidator<T>`, a nullable selector expression, the
  internal [`OptionalErrorCodeExtensions`](#optionalerrorcodeextensions) helper in the same file, and
  [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) from
  `MMCA.Common.Domain.Invariants`, which is
  what puts this fragment at Level 6 while its file-mates sit at Levels 0 to 4.
- **Concept introduced, delegating a validator predicate to the domain invariant.**
  `[Rubric §11, Security]` assesses whether untrusted input is constrained before it reaches a sink.
  The rule's own doc comment states the threat plainly: a
  length-only bound accepts `javascript:` and `data:` values, and those become executable the moment a
  link `href` or an image `src` renders them. The scheme check is therefore not cosmetic URL hygiene,
  it is the boundary control for stored script injection through a user-supplied link.
  `[Rubric §9, API & Contract Design]` assesses uniform, machine-readable error contracts: the fragment
  offers two code shapes through [`OptionalErrorCodeExtensions`](#optionalerrorcodeextensions). An
  `errorCode` such as `Sponsor.LogoUrl.Invalid` is applied to both rules so one field answers under one
  code; a `codePrefix` such as `Sponsor.LogoUrl` instead gives each rule its own code,
  `Sponsor.LogoUrl.MaxLength` and `Sponsor.LogoUrl.Invalid` (the class summary). Either way a module validator composes the shared fragment
  rather than re-declaring its rules to get a code. `[Rubric §15, Best Practices & Code Quality]`: the
  predicate is not a second implementation of the scheme test, it calls the domain invariant, so where
  an entity checks the scheme too, the request-level answer and the entity-level answer cannot diverge.
- **Walkthrough**:
  - The constructor takes
    `(Expression<Func<T, string?>> selector, string fieldName, int maxLength, string? errorCode = null, string? codePrefix = null)`.
    Its first statement, `OptionalErrorCodeExtensions.EnsureOneCodeShape(errorCode, codePrefix)`, throws an `ArgumentException` when both are supplied, because the two describe different
    code shapes and accepting both would silently drop one.
  - It then builds a single chain: `MaximumLength(maxLength)` with the interpolated
    "{fieldName} cannot be longer than {maxLength} characters" message, then `.Must(BeAnAbsoluteHttpUrl)`
    with "{fieldName} must be an absolute http or https URL". Each rule ends in
    `.WithRuleCode(errorCode, codePrefix, ruleName)` with `"MaxLength"` and `"Invalid"`. `WithRuleCode` applies `{codePrefix}.{ruleName}` when a
    prefix is given and otherwise falls through to `WithOptionalErrorCode`, which returns the rule
    untouched when the code is `null`, so a caller that supplies
    neither keeps FluentValidation's default per-rule code, which
    [`ValidationFailureExtensions`](#validationfailureextensions) turns into
    `{PropertyPath}.MaxLength` or `{PropertyPath}.Invalid` when it maps the failure to a domain error.
  - The length message uses `string.Create(CultureInfo.InvariantCulture, ...)` while the scheme message
    is a plain interpolation: the first embeds a number and so pins the culture, the second embeds only
    the field name.
  - `BeAnAbsoluteHttpUrl` is a `private static` predicate that calls
    `CommonInvariants.EnsureUrlIsWellFormed(url, "Url.Invalid", "Url.Invalid", nameof(AbsoluteUrlRules<>), "url")`
    and returns `.IsSuccess`. Two details are worth reading twice. First, the invariant returns a
    [`Result`](group-01-result-error-handling.md#result) and this call site discards everything except
    the boolean: the code, message, source, and target passed in are the invariant's own error shape,
    **not** what the user sees. The message the field actually reports is the FluentValidation
    `WithMessage` text, and the code comes from the `errorCode` or `codePrefix` the caller
    supplied, or from the default when there is neither. Second,
    `nameof(AbsoluteUrlRules<>)` uses the unbound generic form and evaluates to the plain string
    `"AbsoluteUrlRules"`.
  - The invariant itself
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs`) passes when
    the string is null, empty or blank, otherwise defers to the private `IsAbsoluteHttpUrl`,
    which requires `Uri.TryCreate(url, UriKind.Absolute, out var uri)`
    to succeed **and** `uri.Scheme` to equal `Uri.UriSchemeHttp` or `Uri.UriSchemeHttps` under
    `StringComparison.Ordinal`. That is an allow-list, not a deny-list: `mailto:`, `ftp:`, `file:`, and
    any relative value are refused along with `javascript:` and `data:`.
  - Because the empty case passes, the fragment is genuinely optional-field-shaped; a caller that needs
    the URL to be present pairs it with a required rule. The ADC wrappers go the other way: their
    `When(...)` guard skips the fragment for a whitespace-only value too.
- **Why it's built this way**: the doc comment on `EnsureUrlIsWellFormed` explains that length is a
  separate concern to be composed via `Result.Combine`, and this
  fragment is the application-layer counterpart of that composition: one `MaximumLength` rule plus one
  scheme rule, both reporting per field. `[Rubric §26, Front-End Security]` extends the same reasoning
  to the browser: [`AbsoluteUrlAttribute`](group-15-common-ui-framework.md#absoluteurlattribute)
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Validation/AbsoluteUrlAttribute.cs`) applies the
  identical `Uri.TryCreate` plus ordinal scheme comparison as a
  DataAnnotations rule and names this class in its doc comment as the server rule it mirrors, so a form
  gives the verdict the API would give rather than sending the user on a round trip to find out. The
  one difference is whitespace: the attribute passes it, as the guarded ADC wrappers do, while this
  fragment on its own refuses it. The two are separate implementations (the UI package's only project
  reference is `MMCA.Common.Shared`, so it sees neither this class nor `CommonInvariants`), and the
  parity is held by tests on both sides rather than by a shared call.
- **Where it's used**: only the ADC Conference module includes it (no Store, Helpdesk or framework
  validator does). It wraps the fragment in a named rule class for each of these optional URL fields, always
  inside a
  `When(x => !string.IsNullOrWhiteSpace(accessor(x)), ...)` guard so a blank optional field reports
  nothing: [`SponsorLogoUrlRules<T>`](group-18-conference-application.md#sponsorlogourlrulest)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sponsors/Validation/SponsorValidationRules.cs`),
  [`SponsorWebsiteUrlRules<T>`](group-18-conference-application.md#sponsorwebsiteurlrulest),
  [`SponsorLinkedInUrlRules<T>`](group-18-conference-application.md#sponsorlinkedinurlrulest),
  [`SpeakerLinkedInUrlRules<T>`](group-18-conference-application.md#speakerlinkedinurlrulest)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Speakers/Validation/SpeakerValidationRules.cs`),
  [`SpeakerGitHubUrlRules<T>`](group-18-conference-application.md#speakergithuburlrulest),
  [`SpeakerWebsiteUrlRules<T>`](group-18-conference-application.md#speakerwebsiteurlrulest),
  [`ActivityVenueUrlRules<T>`](group-18-conference-application.md#activityvenueurlrulest)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Activities/Validation/ActivityValidationRules.cs`),
  [`EventVenueMapUrlRules<T>`](group-18-conference-application.md#eventvenuemapurlrulest)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/Validation/EventValidationRules.cs`),
  [`EventSponsorshipPacketUrlRules<T>`](group-18-conference-application.md#eventsponsorshippacketurlrulest),
  [`EventTicketingUrlRules<T>`](group-18-conference-application.md#eventticketingurlrulest),
  [`SessionLiveUrlRules<T>`](group-18-conference-application.md#sessionliveurlrulest) and
  [`SessionRecordingUrlRules<T>`](group-18-conference-application.md#sessionrecordingurlrulest)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/Validation/SessionValidationRules.cs`), and
  [`PartnerOptionalUrlRules<T>`](group-18-conference-application.md#partneroptionalurlrulest)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Partners/Validation/PartnerValidationRules.cs`),
  which serves both the partner logo and website fields and so takes the display name and limit from
  its caller. The limits are the module's own max-length constants, and none of the wrappers passes an
  `errorCode` or a `codePrefix`. Direct coverage lives in
  [`CommonValidationRulesTests`](group-29-testing-infrastructure.md#per-project-test-rollup)
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Validation/CommonValidationRulesTests.cs`):
  the passing shapes, the rejected values, the length bound, a supplied error code, and the prefixed
  `Sponsor.LogoUrl.MaxLength` and `Sponsor.LogoUrl.Invalid` codes. The refusal of both code shapes at
  once is asserted against a sibling fragment, `StrongPasswordRules<T>`.
- **Caveats / not-in-source**: the rule constrains the scheme only. It does not check that the host
  resolves, that the URL is reachable, or that the target is safe to embed, and it places no
  restriction on host, port, or path. For two ADC fields it is also the only scheme check the
  server runs on a create or update request: the domain invariants for the session live and
  recording URLs bound the length and nothing else, while every other link field that uses this rule has
  the scheme check repeated in its aggregate.

### ValidationFailureExtensions

> MMCA.Common.Application · `MMCA.Common.Application.Extensions` · `MMCA.Common/Source/Core/MMCA.Common.Application/Extensions/ValidationFailureExtensions.cs` · Level 2 · class (static)

- **What it is**: a static class wrapping a single C# `extension(ValidationResult)` block that adds one
  method, `ToErrors(string source)`, which converts FluentValidation's `ValidationFailure` entries into
  domain [`Error`](group-01-result-error-handling.md#error) instances; an `internal static`
  `ToGateErrors(...)` that does the same conversion for the validation gate and knows whether the
  validated type wraps a request DTO; and two private helpers, `SynthesizeWireCode` and `RuleWord`,
  that replace a FluentValidation default (or missing) error code with a synthesized
  `{PropertyPath}.{Rule}` code. It is the one adapter that lets FluentValidation output flow into the
  codebase's Result pattern.

- **Depends on**: [`Error`](group-01-result-error-handling.md#error) and its
  [`ErrorType.Validation`](group-01-result-error-handling.md#errortype) classification (imported from
  `MMCA.Common.Shared.Abstractions`); `FluentValidation.Results`
  (`ValidationResult`, `ValidationFailure`, NuGet);
  `System.Collections.Frozen` for the rule-word table; LINQ `Select`.

- **Concept introduced, bridging FluentValidation to the Result pattern.**
  `[Rubric §15, Best Practices & Code Quality]` (assesses consistent, idiomatic conventions over one-off
  code; the convention here is *validators produce domain `Error`s, never raw strings and never thrown
  exceptions*). A FluentValidation `AbstractValidator<T>` produces a `ValidationResult` whose `Errors`
  are framework-specific `ValidationFailure` objects; everything downstream speaks in
  [`Result`](group-01-result-error-handling.md#result) failures carrying domain
  [`Error`](group-01-result-error-handling.md#error)s. This class is the only place that translation
  happens, so no pipeline stage or handler is coupled to FluentValidation's failure shape. (The API's
  [`ValidationExceptionHandler`](group-12-api-hosting-mapping.md#validationexceptionhandler) does read
  failures, but only from a thrown `ValidationException`, and it writes a 400 problem details response
  without building an `Error`.)
  It also touches `[Rubric §9, API & Contract Design]` (assesses uniform, standardized error responses):
  every failure becomes an [`ErrorType.Validation`](group-01-result-error-handling.md#errortype) error,
  the classification the API layer maps to HTTP 400, so a validation failure has the same shape at the
  boundary no matter which validator raised it. The same category covers the error code itself: the
  code is a client contract, so a rule with no explicit code answers under a stable
  `{PropertyPath}.{Rule}` code (`Email.Required`, `Address.City.MaxLength`) rather than under
  FluentValidation's validator class name, which the method's own remarks call an implementation
  detail, and a failure that carries no code at all answers under `{PropertyPath}.Invalid`, never under
  an empty code.

- **Walkthrough**: the file is a static class with four private
  members ahead of the extension block. `DefaultCodeSuffix` is the constant `"Validator"`, the
  suffix every FluentValidation default code carries. `InvalidRule` is the constant `"Invalid"`,
  the rule word for a failure with no more specific word or no code at all. `RequestSegment` is
  the constant `"Request."`, the property-path prefix a request-wrapping command's validator puts in
  front of every request property. `RuleWords` is an ordinal
  `FrozenDictionary<string, string>` of 13 entries mapping a default code whose class name does not read
  as a rule to its rule word: `NotEmptyValidator` and `NotNullValidator` to `Required`,
  `MaximumLengthValidator` to `MaxLength`, `MinimumLengthValidator` to `MinLength`, `LengthValidator`
  and `ExactLengthValidator` to `Length`, `EmailValidator` to `Email`, `RegularExpressionValidator` to
  `Format`, `PredicateValidator` and `AsyncPredicateValidator` to `Invalid`, the two between-validators
  to `Range`, and `StringEnumValidator` to `Enum`. The single `extension(ValidationResult result)` block holds `ToErrors(string source)`, which delegates to
  `ToGateErrors(result, source, requestWrapped: false)`. `ToGateErrors` is
  `internal static`, so only the gate inside `MMCA.Common.Application` can pass `requestWrapped: true`.
  It declares a local function `WireCode(ValidationFailure)` that forwards to
  `SynthesizeWireCode(failure, requestWrapped)`, kept as one call shape so the error-resource scan
  recognises the code argument as a pass-through, then projects `result.Errors` with a LINQ
  `Select` into one [`Error.Validation(...)`](group-01-result-error-handling.md#error) call per
  failure, passing four arguments in order: `WireCode(f)` becomes the error `code`, the
  failure's `ErrorMessage` becomes the `message`, the caller-supplied `source` becomes the `source`, and
  its `PropertyName` becomes the `target`. `Error.Validation` is declared
  `Validation(string code, string message, string? source = null, string? target = null)` in
  `MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Error.cs`, so `PropertyName` lands in the
  `target` slot, identifying *which* field failed while `source` identifies *what operation* was being
  validated. `SynthesizeWireCode(ValidationFailure, bool)` decides the code in three
  branches: a null, empty or whitespace code takes the rule `InvalidRule`; a code that ends
  in `"Validator"` (ordinal) takes the rule from `RuleWord`; any other code is returned
  unchanged, so a code set with `.WithErrorCode(...)` passes through. `RuleWord(string)` returns the `RuleWords` entry if there is one, else the code with the suffix sliced off
  (`defaultCode[..^DefaultCodeSuffix.Length]`), so an unlisted `GreaterThanValidator`
  yields `GreaterThan`; a rule left empty by the slice becomes `InvalidRule`. For a synthesized
  code the path is the failure's `PropertyName`, except that when `requestWrapped` is true and the path
  is longer than and starts with `"Request."` (ordinal), that leading segment is dropped.
  The result is `{path}.{rule}`, or the bare rule when the path is empty. The prefix strip
  touches the synthesized code only: the error's `target` still receives the full `PropertyName`, as the
  `requestWrapped` parameter documentation states. Both methods return `IEnumerable<Error>`
  lazily; the caller materializes it.

- **Why it's built this way**: the C# `extension(T)` syntax (see [primer §4](00-primer.md)) lets the
  conversion read as a natural method on `ValidationResult` (`result.ToErrors("X")`) without subclassing
  FluentValidation and without a static helper every consumer must remember to reach for. It keeps the
  cross-cutting mapping co-located with its purpose and out of both FluentValidation and
  [`Error`](group-01-result-error-handling.md#error): neither library knows the other exists. Returning a
  lazy `IEnumerable<Error>` defers the projection until the caller enumerates, which the call sites do
  immediately (`AddRange` in the validation gate, the `Result.Failure` factory in the auth base). The
  code synthesis sits here, in the single translation point, so every validator in every module gets a
  stable wire code without each rule having to call `.WithErrorCode(...)`, and a validator that does set
  one keeps it. The `Request.` strip exists for the same stability: a default-coded rule answers under
  one code (`Email.Required`) whether its validator ran over the bare request DTO or over the
  `ICommandWithRequest<TRequest>` command that embeds it.
  Keeping `ToGateErrors` internal leaves the public surface at the single `ToErrors(source)` member,
  which never strips.

- **Where it's used**: four call sites in `MMCA.Common.Application`, and one in Helpdesk. The internal static
  `ValidationGate.ValidateAsync<TRequest>` runs every registered validator sequentially and, for each
  result that is not valid, calls `ToGateErrors` directly rather than the public extension,
  `errors.AddRange(ValidationFailureExtensions.ToGateErrors(validationResult, typeof(TRequest).Name, RequestShape<TRequest>.WrapsRequest))`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/ValidationGate.cs`),
  accumulating into a `List<Error>?` that is allocated only on the first failure. The flag comes
  from the private nested `RequestShape<T>`, which checks once per type whether `T` implements
  `ICommandWithRequest<>`. Both
  [`ValidatingCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#validatingcommanddecoratortcommand-tresult)
  and
  [`ValidatingQueryDecorator<TQuery, TResult>`](group-05-cqrs-pipeline.md#validatingquerydecoratortquery-tresult)
  call that gate, which its doc comment says exists so the two cannot
  drift, so `source` is the command or query type name. The
  accumulate-across-all-validators shape is deliberate: the command decorator's doc comment
  records that running only the first registered validator would
  turn the rest into silently unenforced dead code, and that collecting all of them lets the caller see
  every broken rule in one response instead of one per round trip. The other three framework call sites use the
  public `ToErrors` and are in
  [`AuthenticationServiceBase<TUser>`](group-08-auth.md#authenticationservicebasetuser), which validates
  its request before touching the user store and passes the method name as `source`:
  `nameof(LoginAsync)` (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs`),
  `nameof(RegisterAsync)` (`AuthenticationServiceBase.Registration.cs`), and `nameof(RefreshTokenAsync)`
  (`AuthenticationServiceBase.Sessions.cs`), each wrapping the result in
  `Result.Failure<AuthenticationResponse>(...)`. Helpdesk's `FirstAdministratorSeeder`
  (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Infrastructure/Persistence/Seeding/FirstAdministratorSeeder.cs`)
  calls `ToErrors` on its password check and logs only the resulting codes. Two checks pin the contract. The packaged architecture
  rule `ArchitectureRules.ValidationErrorCodesAreNotValidatorNames`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.ValidationCodes.cs`)
  fails on a literal code ending in `Validator` (passed to `WithErrorCode`, assigned to a failure's
  `ErrorCode`, or passed to an `Error` factory) and on any read of `ValidationFailure.ErrorCode` outside
  this class, which it names as the one sanctioned reader.
  `ErrorResourceCoverageTests` lists `"ValidationFailureExtensions.cs: WireCode(f)"` as a pass-through
  factory site whose code the localization scan cannot resolve statically
  (`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Localization/ErrorResourceCoverageTests.cs`).
  Covered by
  [`ValidationFailureExtensionsTests`](group-29-testing-infrastructure.md#per-project-test-rollup) for
  the public method and `ValidationGateWireCodeTests` for the `Request.` strip and the missing-code
  cases through the gate.

- **Caveats / not-in-source**: the default-code test is a suffix match, so an explicit
  `.WithErrorCode(...)` value that happens to end in `"Validator"` is rewritten like a default one; the
  architecture rule above rejects such a literal, which keeps the case out of the scanned assemblies.
  The table covers 13 FluentValidation defaults; any other default falls back to its class name without
  the suffix rather than to a curated word. Separately, the name `ToErrors` is reused by an unrelated
  extension in the gRPC layer:
  [`ResultGrpcExtensions`](group-13-grpc-contracts.md#resultgrpcextensions) declares an
  `extension(Metadata? trailers)` block with its own `ToErrors()`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/ResultGrpcExtensions.cs`) that decodes
  errors out of gRPC trailers. Different receiver, different assembly, no relationship to this one.

### CurrentUserServiceExtensions

> MMCA.Common.Application · `MMCA.Common.Application.Extensions` · `MMCA.Common/Source/Core/MMCA.Common.Application/Extensions/CurrentUserServiceExtensions.cs` · Level 9 · class (static)

- **What it is**: a static class holding one public constant and one `extension(ICurrentUserService)`
  member, `RequireUserId(...)`, which turns "who is calling, and fail if nobody is" into a single
  expression returning a [`Result`](group-01-result-error-handling.md#result)`<UserIdentifierType>`. It is
  a validation-shaped caller guard: the same short-circuit-before-you-work move the validating decorators
  make, applied to identity rather than to command fields.

- **Depends on**: [`ICurrentUserService`](group-08-auth.md#icurrentuserservice) (the extended type), [`Result`](group-01-result-error-handling.md#result),
  [`Error`](group-01-result-error-handling.md#error) and
  [`ErrorType`](group-01-result-error-handling.md#errortype), and the `UserIdentifierType`
  identifier alias (`global using UserIdentifierType = int;` in
  `MMCA.Common/Source/Core/MMCA.Common.Domain/GlobalUsings.IdentifierType.cs`, see primer). The only BCL
  dependency is `ArgumentNullException.ThrowIfNull`.

- **Concept: pushing a repeated guard into the framework rather than a base class.**
  `[Rubric §15, Best Practices & Code Quality]` (assesses whether duplicated logic is consolidated where it can only be
  written once): the guard being replaced is the
  read-`UserId`, null-check, build-a-forbidden-`Error`, return-a-failure block that every handler and
  controller protecting a per-user operation would otherwise repeat, as the member's own doc comment
  states. `[Rubric §11, Security]` (assesses that
  authentication and authorization decisions are made server-side and consistently): because the failure
  is manufactured in one place, a caller of the guard cannot carry on with a default identifier for an
  unauthenticated caller unless it ignores the result, and modules that take the default message cannot
  drift on it. `[Rubric §1, SOLID]`: the guard is
  added by extension rather than by a handler base class, so it composes onto *any*
  `ICurrentUserService` implementation (production service, hand-written test double, or mock) without an
  inheritance constraint on the consumer.

- **Walkthrough**: `AccessDeniedMessage` is a `public const string` fixed to `"Access denied."`,
  documented as the message every app-side copy of this guard reports; making it a named constant is what
  lets a test assert the framework and the modules agree on one string. The
  `extension(ICurrentUserService currentUserService)` block contributes the single instance method
  `RequireUserId`, whose four parameters are: `code`, required, the module's error code for a
  denied caller (for example `"CheckIns.Forbidden"`), kept a parameter because the code names the module
  and the framework cannot know that; `message`, defaulting to `AccessDeniedMessage`;
  `errorType`, defaulting to `ErrorType.Forbidden`, which is what the handler-side copies of the
  guard report, with `ErrorType.Unauthorized` documented as the value to pass where the edge answers 401
  instead; and an optional `source` for the calling handler's name. The body is two
  statements: `ArgumentNullException.ThrowIfNull(currentUserService)`, which matters because an
  extension member on an interface is callable on a null reference without an NRE at the call site, then a
  single expression that pattern-matches `currentUserService.UserId is { } userId` and returns
  either `Result.Success(userId)` or
  `Result.Failure<UserIdentifierType>(new Error(code, message, errorType, source))`. The `is { }` property
  pattern is the null test and the unwrap in one step: `UserId` is declared `UserIdentifierType?` on
  [`ICurrentUserService`](group-08-auth.md#icurrentuserservice)
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/ICurrentUserService.cs`),
  and `userId` is the non-nullable `int` behind it. Note the failure path constructs the
  [`Error`](group-01-result-error-handling.md#error) record directly rather than through a factory, because
  the classification is a caller-supplied parameter here and the factories
  (`Error.Forbidden`, `Error.Unauthorized`) each hard-code one
  `ErrorType`. `Result.Failure<T>(Error)` wraps the single error into the result's error list.

- **Why it's built this way**: the parameter set is the minimum that could not be inferred. Everything the
  framework can know (the message, the classification, the null handling, the `Result` shape) has a
  default; the one thing it cannot know, the module-scoped error code, stays required. That choice has a
  measurable side effect recorded in ADC's architecture fitness suite: moving `"CheckIns.Forbidden"` and
  `"Points.Forbidden"` out of module-side `Error` factory calls and into arguments of this framework
  member made them invisible to the IL literal scan that counts ADC's error codes, one of the causes the
  doc comment gives for lowering `ErrorCatalogTests.MinimumErrorCodes` from 66 to 57
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Contracts/ErrorCatalogTests.cs`). The floor
  sits at 271. MMCA.Common v1.328.0 taught the scan to read back the code argument of
  the `CommonInvariants.Ensure*` members and to step over computed message arguments,
  v1.335.0 taught it to read the API-layer codes, and v1.336.0 taught it to read the code
  argument of `RequireUserId` itself, so the caller refusals that moved here are counted again. The
  codes themselves shipped unchanged throughout; only the scanner's visibility of them differed.

- **Where it's used**: 19 call sites, all in ADC: 18 in the Engagement module and one in Conference.
  The Engagement ones resolve the caller before
  the operation does any work. Twelve are in the Application layer: eleven handlers, each of which
  branches on `caller.IsFailure` and propagates `caller.Errors`, and one gate. Seven check-in and badge handlers pass
  `"CheckIns.Forbidden"`:
  [`RecordSponsorVisitHandler`](group-22-engagement-module.md#recordsponsorvisithandler)
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/CheckIns/UseCases/RecordSponsorVisit/RecordSponsorVisitHandler.cs`),
  [`ManualCheckInHandler`](group-22-engagement-module.md#manualcheckinhandler)
  (`.../CheckIns/UseCases/ManualCheckIn/ManualCheckInHandler.cs`),
  [`CheckInAttendeeHandler`](group-22-engagement-module.md#checkinattendeehandler)
  (`.../CheckIns/UseCases/CheckInAttendee/CheckInAttendeeHandler.cs`),
  [`GetMyBadgeHandler`](group-22-engagement-module.md#getmybadgehandler)
  (`.../CheckIns/UseCases/GetMyBadge/GetMyBadgeHandler.cs`),
  [`GetOrCreateMyBadgeHandler`](group-22-engagement-module.md#getorcreatemybadgehandler)
  (`.../CheckIns/UseCases/GetOrCreateMyBadge/GetOrCreateMyBadgeHandler.cs`),
  [`RegenerateAttendeeBadgeHandler`](group-22-engagement-module.md#regenerateattendeebadgehandler)
  (`.../CheckIns/UseCases/RegenerateBadge/RegenerateAttendeeBadgeHandler.cs`) and
  [`RegenerateMyBadgeHandler`](group-22-engagement-module.md#regeneratemybadgehandler)
  (`.../CheckIns/UseCases/RegenerateBadge/RegenerateMyBadgeHandler.cs`).
  [`SetLeaderboardParticipationHandler`](group-22-engagement-module.md#setleaderboardparticipationhandler)
  (`.../Points/UseCases/SetLeaderboardParticipation/SetLeaderboardParticipationHandler.cs`) and
  [`GetMyPointsHandler`](group-22-engagement-module.md#getmypointshandler)
  (`.../Points/UseCases/GetMyPoints/GetMyPointsHandler.cs`) pass `"Points.Forbidden"`;
  [`ClaimTicketHandler`](group-22-engagement-module.md#claimtickethandler)
  (`.../Tickets/UseCases/ClaimTicket/ClaimTicketHandler.cs`) and
  [`GetMyTicketsHandler`](group-22-engagement-module.md#getmyticketshandler)
  (`.../Tickets/UseCases/GetMyTickets/GetMyTicketsHandler.cs`) pass `"Ticket.Forbidden"`; and
  [`VerifiedParticipantGate`](group-22-engagement-module.md#verifiedparticipantgate)
  (`.../Participants/VerifiedParticipantGate.cs`) returns the guard's result from its `RequireCaller`,
  forwarding the code its own caller names, which is
  how [`RecordRoomCheckInHandler`](group-22-engagement-module.md#recordroomcheckinhandler) reaches the
  guard with `"CheckIns.Forbidden"`
  (`.../CheckIns/UseCases/RecordRoomCheckIn/RecordRoomCheckInHandler.cs`). The other six Engagement sites are
  in two API controllers, which read the result with `caller.TryGetValue(out var userId)`:
  [`LivePollVotingController`](group-22-engagement-module.md#livepollvotingcontroller)
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs`) with `"LivePolls.Forbidden"`, and
  [`SessionQuestionsController`](group-23-engagement-live-layer.md#sessionquestionscontroller)
  (`.../Controllers/SessionQuestionsController.cs`) with
  `"SessionQuestions.Forbidden"`. The Conference call is in
  [`RefreshFromSessionizeHandler`](group-18-conference-application.md#refreshfromsessionizehandler)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/RefreshFromSessionize/RefreshFromSessionizeHandler.cs`),
  which passes `"Event.Sessionize.Forbidden"` and its own name as `source`, after the refresh throttle and
  before it stamps the event with the caller's id. All of them
  take the default message and type, so every one reports `"Access denied."` with `ErrorType.Forbidden`. Behavior is pinned
  by [`CurrentUserServiceExtensionsTests`](group-29-testing-infrastructure.md#per-project-test-rollup),
  which asserts the success value, the default forbidden failure, the fully-overridden failure, the
  `ArgumentNullException` on a null service, and that `AccessDeniedMessage` still equals `"Access denied."`
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Extensions/CurrentUserServiceExtensionsTests.cs`).

- **Caveats / not-in-source**: the name `CurrentUserServiceExtensions` is used twice in the workspace for
  two unrelated static classes. This one is the framework guard in `MMCA.Common.Application.Extensions`;
  ADC's Conference API ships its own
  [`CurrentUserServiceExtensions`](group-20-conference-api-grpc.md#currentuserserviceextensions) in
  `MMCA.ADC.Conference.API.Authorization` whose single member is `IsPrivilegedConferenceReader()`, a read
  visibility check over role names.
  They share a name and an extended type and nothing else. Also note `RequireUserId` answers only "is there
  an authenticated user", it makes no permission decision; capability checks stay with the
  `[HasPermission(...)]` attributes on the endpoints.


---
[⬅ CQRS: Commands, Queries & the Decorator Pipeline](group-05-cqrs-pipeline.md)  •  [Index](00-index.md)  •  [Persistence & EF Core ➡](group-07-persistence-ef-core.md)
