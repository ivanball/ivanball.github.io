# Compose validators, don't copy them: a reusable FluentValidation kit

> Series: MMCA.Common · Article #8 (deep-dive) · Pillar P2 · Group G06 · Rubric §24,§33 ·
> Status: grounded in `Website/docs-src/onboarding/group-06-validation.md`, `MMCA.Common.Application/Validation/` and `MMCA.Common.Application/Auth/Validation/`. No em dashes.

**Subtitle:** "Email must be valid, password must be strong, name is required." Every command re-declares
those rules, and then they drift. Here is a validation kit where the rules are written once, composed with
`Include(...)`, and bridged into the `Result` railway so a bad request is a 400, not a 500.

---

Open any codebase with more than a dozen commands and grep for `EmailAddress()`. You will find it five
times. `NotEmpty().MaximumLength(...)` for a name field, fifteen times. A password regex chain, copied into
the register validator, the set-password validator, and the admin-reset validator, each subtly different
because someone tightened one and forgot the others. That is the anemic-validation smell: validation is
treated as boilerplate you retype per command instead of a building block you compose.

The pipeline question (where does validation *run*) is settled elsewhere: a `ValidatingCommandDecorator`
sits in the CQRS chain and gates every command before the handler, covered in the decorator-pipeline
deep-dive. This article is about the *other* half that no one writes well: the reusable building blocks
that make each validator a short list of includes rather than a copy-pasted `RuleFor` wall. MMCA.Common
ships that kit in `MMCA.Common.Application`, so a module that composes from it gets the framework's email,
password, and address rules without restating a single chain.

## Reusable rule fragments, composed with Include

The core idea is a *rule fragment*: a tiny `AbstractValidator<T>` that owns exactly one field's contract,
generic over the parent type `T` and configured with a selector expression. `CommonValidationRules.cs`
declares ten of them: `RequiredStringRules<T>`, `OptionalStringRules<T>`, `EmailRules<T>`,
`AbsoluteUrlRules<T>`, `PositiveIntRules<T>`, `PositiveDecimalRules<T>`, `NonNegativeIntRules<T>`,
`RequiredIdRules<T, TId>`, `OptionalPositiveIdRules<T, TId>`, and `StrongPasswordRules<T>`. A
single-rule fragment is one expression-bodied constructor with an optional `errorCode`. The four that
declare more than one rule (`RequiredStringRules<T>`, `EmailRules<T>`, `AbsoluteUrlRules<T>`,
`StrongPasswordRules<T>`) also take an optional `codePrefix`, so each rule answers under its own
`{codePrefix}.{Rule}` code, and their constructors open with a guard that refuses both arguments at once.
`EmailRules<T>`, for example, chains `NotEmpty()` + `Must(...)` + `MaximumLength(...)`: the format check
delegates to `EmailInvariants.EnsureEmailIsValid`, the same check the `Email` value object's factory runs,
and the length cap is the smaller of the caller's limit and `EmailInvariants.MaxLength`, so the validator
cannot admit an address the domain refuses. `StrongPasswordRules<T>` declares non-empty, an 8-to-128
length, and four `Matches(...)` regexes for an uppercase letter, a lowercase letter, a digit, and a
special character. Its lengths and character classes come from `PasswordComplexity` in
`MMCA.Common.Shared`, the one Unicode-aware definition the client form attribute evaluates too, so the
server rule and the form cannot disagree.

Two design choices make a fragment reusable across unrelated types. First, it is **generic over `T`**, the
type that contains the field. Second, it takes a **selector expression** (`Expression<Func<T, string>>`)
rather than inheriting from the parent. So the same `EmailRules<T>` validates the framework's
`RegisterRequest`, an ADC speaker's email, an ADC event's organizer contact email, and (as the base class
of Store's `CustomerEmailRules<T>`) a Store customer's email, with zero coupling between those types. A
concrete validator pulls fragments in with FluentValidation's `Include(...)`. This is the framework's own
registration validator, which `AddApplication()` registers for every host:

```csharp
public sealed class RegisterRequestValidator : AbstractValidator<RegisterRequest>
{
    public const int EmailMaxLength = 100;

    public const int NameMaxLength = 100;

    public RegisterRequestValidator()
    {
        Include(new EmailRules<RegisterRequest>(x => x.Email, "Email", EmailMaxLength, codePrefix: "Register.Email"));
        Include(new StrongPasswordRules<RegisterRequest>(x => x.Password, codePrefix: "Register.Password"));
        Include(new RequiredStringRules<RegisterRequest>(x => x.FirstName, "First name", NameMaxLength, codePrefix: "Register.FirstName"));
        Include(new RequiredStringRules<RegisterRequest>(x => x.LastName, "Last name", NameMaxLength, codePrefix: "Register.LastName"));

        RuleFor(x => x.Address)
            .SetValidator(new AddressValidator()!)
            .When(x => x.Address is not null);
    }
}
```

Read that and the contract is obvious at a glance: a required, well-formed email, a strong password, and
required first and last names, each capped by one of the validator's own constants, plus an optional
address handed to the shared `AddressValidator`. Every rule answers under its own `Register.{Field}.{Rule}`
code (`Register.Email.Invalid`, `Register.Password.Uppercase`), so a host can localize each message by
code. The only `RuleFor` left is the one that wires the nested validator. The "non-empty plus valid format plus max length" logic
lives in one place, and a security tweak (tighten a password character class, raise an email length cap)
is a one-line edit that reaches every validator that includes the fragment on the next package bump
instead of being missed in some forgotten validator.

The address family is the worked example of composition all the way up. `AddressValidationRules.cs` ships
six field fragments (`AddressLine1Rules<T>` through `CountryRules<T>`), and `AddressValidator` is a
composite `AbstractValidator<Address>` whose entire body is six `Include(...)` calls. It owns **no**
`RuleFor` chains of its own. The address fragments also pull their length limits from the
`AddressInvariants` fields in `MMCA.Common.Shared` rather than baking numeric literals into the rule, and
the EF mapping for the owned `Address` reads the same fields for its column widths, so the validator and
the database column agree by construction. The max length for a city lives in exactly one place across the
entire solution, and both the validator and the column reference it. (The `Address.Create` factory itself
checks only that the first address line is non-empty; the length caps are enforced at the edge, not
re-checked in the domain.)

## One validator for the request, free for the command

Some commands carry a request DTO rather than being one. The generic update command,
`UpdateEntityCommand<TEntity, TUpdateRequest, TIdentifierType>(Id, Request, RowVersion)`, wraps the request
body together with the route id and the concurrency token, and implements `ICommandWithRequest<TUpdateRequest>`
(its `Request` property is the bridge). The naive approach forces you to register a validator for *both*
the request and the command, which means restating the request's rules at the command level for every
wrapping command. That is boilerplate begging to drift. (A create path often needs no wrapper at all: ADC's
`CreateSessionHandler` handles `SessionCreateRequest` itself as the command, so the request's own
validator applies directly.)

`CommandRequestValidator<TCommand, TRequest>` removes it by convention. It is an auto-registered
`AbstractValidator<TCommand>` whose constructor takes `IEnumerable<IValidator<TRequest>>` by DI and loops
over the whole collection, de-duplicated by runtime type with `DistinctBy(v => v.GetType())`, applying
`RuleFor(c => c.Request).SetValidator(validator)` for each one. Every registered validator for the request
type runs, not just the first, so a module that authors a validator beside a framework-supplied one gets
both sets of rules enforced instead of silently losing one. The generic constraint
`where TCommand : ICommandWithRequest<TRequest>` is what guarantees the `c.Request` selector compiles.
Write one validator for the request, and the command that wraps it is validated for free.

The wiring lives in the Application layer's module scan,
`ScanModuleApplicationServices<TAssemblyMarker>()`, which forwards to an `Assembly`-typed overload. That
overload calls `AddValidatorsFromAssembly(moduleAssembly)` to discover every hand-written validator by
convention, then reflects over the assembly for commands implementing `ICommandWithRequest<>`, builds the
closed `CommandRequestValidator<TCommand, TRequest>` type per command, and registers it with
**`TryAddTransient`**. That `TryAdd` is the load-bearing detail: it is a fallback, not an override. If a
module ships an explicit hand-written `IValidator<TCommand>`, that wins, and the generic bridge stays out
of the way. An empty validator collection is not an error either: it just means the request has no rules
and the generic validator is a no-op. A command the scan cannot see (a closed generic constructed at
registration time rather than declared in the module assembly) gets the same bridge explicitly:
`AddEntityCrud<...>()` and `AddEntityUpdateVerb<...>()` close `UpdateEntityCommand` at registration and
call `AddCommandRequestValidator<TCommand, TRequest>()`, which registers the same `CommandRequestValidator`
with the same `TryAdd` semantics. `AddEntityUpdate<...>()`, for a derived command, calls it too, so that
registration is complete whether or not the command lives in a scanned assembly. Convention over
configuration, with an escape hatch that never blocks a bespoke case.

## A validation failure is a Result, and the edge maps it to 400

A validator that runs is useless unless its output flows into the rest of the system cleanly.
FluentValidation speaks in `ValidationResult` and `ValidationFailure`. The rest of the codebase speaks in
the `Result` railway (covered in the Result-pattern article). One static class bridges them:
`ValidationFailureExtensions`, whose public surface is a C# `extension(ValidationResult)` block with a
single method, `ToErrors(string source)`, beside an internal `ToGateErrors` the command and query
pipelines call.

Both project each `ValidationFailure` into an `Error.Validation(code, message, source, target)`, tagged
with the `ErrorType.Validation` kind. The failure's `ErrorMessage` becomes the message, the
caller-supplied `source` the source, and its `PropertyName` the `target`, so the client learns *which*
field failed. The code follows one rule: a code the rule set explicitly passes through unchanged, while
FluentValidation's default (the validator's class name, such as `NotEmptyValidator`) or a missing code is
replaced by a synthesized `{PropertyPath}.{Rule}`, such as `Email.Required`, so an implementation class
name never reaches the wire. The `ValidatingCommandDecorator` hands its validators to a shared
`ValidationGate`, which calls `ToGateErrors` with `typeof(TCommand).Name` as the source, so each error
carries the name of the command that produced it. For a command that wraps a request
(`ICommandWithRequest<TRequest>`), the gate drops the leading `Request.` segment from a synthesized code,
so a rule answers under the same code whether its validator ran over the bare request or over the
command; the `target` keeps the full path. On failure the decorator never calls the inner handler: it
returns a `Result` failure carrying those errors immediately. The registration validator shown earlier takes the other
route into the same bridge: registration is an authentication-service call, not a command, so
`AuthenticationServiceBase.RegisterAsync` runs the validator itself and calls `ToErrors(nameof(RegisterAsync))`.
The source names the method instead of a command, and the errors are the same `ErrorType.Validation` kind.
ADC's `AuthenticationService` wraps that base call in `UnitOfWork.ExecuteInTransactionAsync`, so on this
path the validator runs inside the transaction scope, as the first statement and before any write.

Two properties of that flow matter to a caller:

- **A command's validation runs before the transaction opens.** The `ValidatingCommandDecorator` sits
  *before* the transactional decorator in the command pipeline. An invalid command short-circuits before
  any database transaction is opened, so you never pay for a transaction on input that was never going to
  be persisted. (The registration call above is not a command and does not get this ordering.)
- **A validation failure is a 400, not a 500.** The `ErrorType.Validation` tag is what the API edge's
  failure mapper turns into `400 Bad Request` with per-property messages, identical at the boundary
  regardless of which validator raised it. A bad request is a client error, and the status code says so.
  Nothing in the domain or the handler ever references FluentValidation: the entire kit is an
  application-layer concern, consistent with the inward dependency rule of Clean Architecture.

That decoupling cuts both ways. FluentValidation never sees a domain `Error`, and the domain `Error` never
sees a `ValidationFailure`. `ValidationFailureExtensions` is the only join point where the two meet, so
neither library knows the other exists.

## The two-altitude rule: validator versus domain factory

A reasonable objection: if the validator checks the input, why does the domain factory also return a
`Result<T>` and re-check things? Because they check at two different altitudes, and they complement rather
than duplicate.

The validator does **cheap structural checks**: is the string non-empty, is it under the max length, does
it look like an email, does the password match the complexity regex. These are properties of the request
shape alone. The kit's fragments need no database, no other entity, no business context, and they are
exactly what you want to reject at the edge with a 400 before opening a transaction.

The domain enforces **business invariants**: rules that depend on state the validator cannot see. In Store,
a cart accepts changes only while it is active, an order with no lines cannot start a payment, and an
inventory item cannot be decreased by more than is available. Those need the aggregate's own data, so they
belong in the domain where that data lives, returned as a `Result` failure from the factory or the method
that makes the change. A rule that needs other rows lives one layer up: whether an email is already
registered is checked by the authentication service before the user factory runs, and a uniqueness check on
a create can run in its request mapper.

Put the structural check in the validator and the business invariant in the domain, and each has one
obvious home. The anti-pattern is smearing one altitude across both layers: re-doing a regex check
inside the factory, or pulling a business invariant out of the domain into a validator. The pipeline does
not forbid the second (the validating decorator runs validators one at a time precisely because a validator
may reach the database through a scoped repository), but a rule over aggregate state already has a home
in the domain, next to that state. The kit's job is to make the cheap structural layer composable
and consistent, so the domain is free to focus on the rules only it can enforce.

## Trade-offs, honestly

- **It is a FluentValidation dependency.** The kit is a thin composition layer over FluentValidation 12,
  not a hand-rolled engine. That is a deliberate trade (a mature, well-known library over reinventing
  validation), but it is a dependency in the Application layer all the same, and your team has to know
  FluentValidation's `Include`, `RuleFor`, and `SetValidator` idioms to read a validator fluently.
- **The generic-plus-selector indirection has a learning curve.** A fragment like
  `RequiredStringRules<T>(selector, fieldName, maxLength)` is more abstract than a literal
  `RuleFor(x => x.Title).NotEmpty().MaximumLength(200)`. The payoff is reuse, but a newcomer meets a small
  generic puzzle (what is `T`, what does the selector bind) before the first `Include` reads naturally.
- **Composition is opt-in, so adoption is uneven.** Nothing forces a validator to include a fragment.
  Common's own login, forgot-password and reset-password validators hand-write their
  `RuleFor(x => x.Email)` chain instead of including `EmailRules<T>`. Where a module does adopt the kit
  the result is short: Store's customer name and email rules are one-line subclasses of
  `RequiredStringRules<T>` and `EmailRules<T>` over its `CustomerInvariants` constants. The kit removes
  the reason to copy; it does not detect a copy.
- **This layer is structural only.** A fragment validates shape, never cross-entity or stateful rules.
  That is correct (those belong in the domain or the application service), but it means the validator is not the whole
  story, and a reviewer must check both altitudes to know a command is fully guarded.
- **It overlaps the domain factory at the edges.** "Required" and "max length" can be expressed both as a
  validator fragment and as a domain invariant. Where a shared constant exists the two agree by
  construction: address limits come from the `AddressInvariants` fields the EF column mapping also
  reads (the `Address` factory checks only the first line). Where a field has no shared constant,
  keeping the two in sync is a discipline, not a compiler guarantee: the framework's registration
  validator caps email and names at its own 100, and ADC's `UserInvariants` caps the same `User` fields
  at 100 too, equal because someone kept them equal.

None of these argue for copy-pasting `RuleFor` chains. They argue for knowing which altitude a rule lives
at and composing the structural ones deliberately.

## Apply this even without MMCA

The pattern ports to any stack with a validation library that supports composition:

1. Write each field contract once as a **fragment**: a small validator generic over the parent type, taking
   a selector, owning one field's rules (required, email, strong password).
2. **Compose, never copy.** A real validator is a short list of includes, not a wall of inline rules.
3. Source length limits and similar constants from **the same place the domain uses**, so the validator and
   the invariant cannot drift apart.
4. **Bridge validation output into your error type** at one join point, tag it as a validation-class error,
   and map that class to HTTP 400 at the edge. Run it before you open a transaction.
5. Keep **structural checks in the validator and business invariants in the domain**. Two altitudes, no
   smearing.

The takeaway: **validation is a cross-cutting concern, so it deserves the same composition discipline as the
rest of your architecture. A copy-pasted RuleFor chain is the anemic-validation smell. Write the rule once,
include it everywhere, and let the edge turn a failure into a 400.**

---

**What we covered:** why every command re-declaring "email valid, password strong, name required" drifts,
how MMCA.Common's reusable rule fragments (`RequiredStringRules<T>`, `EmailRules<T>`,
`StrongPasswordRules<T>`, the address fragments and `AddressValidator`) compose via `Include(...)` instead
of copy-paste, how `CommandRequestValidator<TCommand, TRequest>` plus `ICommandWithRequest` validate a
command for free from its request validator, and how `ValidationFailureExtensions.ToErrors` turns a
failure into an `ErrorType.Validation` `Result` that the API edge maps to 400, with a command's validation
running before any transaction opens.

**Next in the series:** the transactional outbox, the reliability backbone that persists a domain
event in the same transaction as the data it describes and publishes it afterwards, at least once, so a
crash between the two never loses it.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the validation chapter of the onboarding
guide, or `dotnet add package MMCA.Common.Application` and try it.*
- Repo: `https://github.com/ivanball/MMCA.Common`

*Tags: .NET, C Sharp, Validation, Software Architecture, FluentValidation*

*Notes: 2026-12-24: the business-invariant examples are rules the code enforces: active cart
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/ShoppingCarts/ShoppingCartInvariants.cs:24`, called at
`ShoppingCart.cs:106,131,165,206,232`), non-empty order before payment (`Orders/Order.Payment.cs:45`), sufficient inventory
(`Inventory/InventoryItem.cs:183`); email uniqueness sits in the authentication service
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Registration.cs:47-52`). The "outside its
parent event's window" example is gone: ADC creates the session and answers with an `X-Warning` header
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionsController.cs:263-268`).
Re-verified 2026-12-11 against MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:14`), paths
relative to `MMCA.Common/Source/Core/MMCA.Common.Application/` unless prefixed. Rule fragments, all
ten, in `Validation/CommonValidationRules.cs`: `RequiredStringRules<T>` (:77), `OptionalStringRules<T>`
(:92), `EmailRules<T>` (:115), `AbsoluteUrlRules<T>` (:159), `PositiveIntRules<T>` (:177),
`PositiveDecimalRules<T>` (:188), `NonNegativeIntRules<T>` (:199), `RequiredIdRules<T, TId>` (:219),
`OptionalPositiveIdRules<T, TId>` (:238), `StrongPasswordRules<T>` (:256); internal
`OptionalErrorCodeExtensions` helper at :22 (`WithRuleCode` :35-37, `EnsureOneCodeShape` :46-54,
`WithOptionalErrorCode` :65-67). Single-rule fragments are expression-bodied with an optional
`string? errorCode = null` (for example `OptionalStringRules<T>` :94-96, `PositiveIntRules<T>` :179-181);
the four multi-rule fragments take `string? errorCode = null, string? codePrefix = null` and have block
bodies opening with `EnsureOneCodeShape`: `RequiredStringRules<T>` ctor :79-85, `EmailRules<T>` :124-136,
`AbsoluteUrlRules<T>` :161-167, `StrongPasswordRules<T>` :258-269. `EmailRules<T>` chain: `NotEmpty()`
:133, `Must(BeAWellFormedEmail)` :134 (delegating to `EmailInvariants.EnsureEmailIsValid`, :139-142, the
`Email` factory's check per the remarks at :105-112), `MaximumLength(effectiveMaxLength)` :135 with
`effectiveMaxLength = Math.Min(maxLength, EmailInvariants.MaxLength)` at :131. `StrongPasswordRules<T>`
chains `NotEmpty()`, `MinimumLength(PasswordComplexity.MinimumLength)`,
`MaximumLength(PasswordComplexity.MaximumLength)` and four `Matches(PasswordComplexity.Uppercase/
Lowercase/Digit/SpecialCharacter)` (:261-268), with the shared-with-the-client-form-attribute statement in
its class doc (:249-250); `MMCA.Common.Shared/Auth/PasswordComplexity.cs` declares `MinimumLength = 8`
(:21), `MaximumLength = 128` (:24) and the four Unicode-category regexes (:28, :32, :36, :43). The code
block is `Auth/Validation/RegisterRequestValidator.cs:20-40` with the XML doc comments elided: consts
`EmailMaxLength = 100` (:23) and `NameMaxLength = 100` (:26), includes :31-34, address rule :36-38,
registered by `AddApplication()` per its remarks (:16), `Register.{Field}.{Rule}` codes per its summary
(:11-13). ADC's `MMCA.ADC.Identity.Domain/Users/UserInvariants.cs:12,15,18` also declares 100 for
first name, last name and email (`const`), used by `User.Create` at `User.cs:239-241`
(`EnsureEmailFitsColumn` :45, `EnsureFirstNameIsValid` :48, `EnsureLastNameIsValid` :53); no ADC or
Store `RegisterRequestValidator` exists, so the two 100s agree by discipline only. Other `EmailRules`
users: ADC `Conference.Application/Speakers/Validation/SpeakerValidationRules.cs:61` (inside
`SpeakerEmailRules<T>`, :53), `Events/Validation/EventValidationRules.cs:123` (inside
`EventOrganizerContactEmailRules<T>`, :115); Store
`MMCA.Store.Identity.Application/Customers/Validation/CustomerValidationRules.cs`: `CustomerFirstNameRules<T>
: RequiredStringRules<T>` (:11-16), `CustomerLastNameRules<T>` (:22-27), `CustomerEmailRules<T> :
EmailRules<T>` (:33-38), reading `CustomerInvariants` consts at
`MMCA.Store.Identity.Domain/Customers/CustomerInvariants.cs:15,18,25`. `StrongPasswordRules` users, all
in Common `Auth/Validation/`: `RegisterRequestValidator.cs:32`, `ChangePasswordRequestValidator.cs:23`,
`ResetPasswordRequestValidator.cs:23`, `EmailConfirmationRequestValidators.cs:54`; none in ADC or Store.
Uneven adoption: Common `Auth/Validation/LoginRequestValidator.cs:34`,
`ForgotPasswordRequestValidator.cs:14` and `ResetPasswordRequestValidator.cs:16` hand-write
`RuleFor(x => x.Email)`. Address family: `Validation/AddressValidationRules.cs`, `AddressValidator` :13
with six `Include` calls :17-22, fragments :31-88 reading `AddressInvariants`
(`MMCA.Common.Shared/ValueObjects/Contact/AddressInvariants.cs:9`, the six limits declared
`public static readonly int` at :12-27, not `const`), the same six fields setting the owned `Address`
column widths in `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/
EntityTypeBuilderExtensions.cs:146-167`; `Address.Create` (`MMCA.Common.Shared/ValueObjects/Contact/
Address.cs:69-89`) combines only `EnsureAddressLine1IsValid` (:78; non-empty check at
`AddressInvariants.cs:50-55`), so no domain code reads the six limits. Command bridge:
`UpdateEntityCommand<TEntity, TUpdateRequest, TIdentifierType>(Id, Request, RowVersion)` implements
`ICommandWithRequest<TUpdateRequest>` (`UseCases/Crud/UpdateEntityCommand.cs:48-52`);
`ICommandWithRequest<TRequest>.Request` (`UseCases/Contracts/ICommandWithRequest.cs:14-17`); create path:
ADC `Sessions/UseCases/Create/CreateSessionHandler.cs:29` derives `CreateEntityHandlerBase<SessionCreateRequest, ...>`,
which is `ICommandHandler<TCreateRequest, Result<TEntityDTO>>` (`UseCases/Crud/CreateEntityHandlerBase.cs:42-46`).
`CommandRequestValidator<TCommand, TRequest>` (`Validation/CommandRequestValidator.cs:30-31`, ctor :33,
`DistinctBy` loop :37-40, every-validator doc :12-16). `ScanModuleApplicationServices<TAssemblyMarker>()`
(`DependencyInjection.ModuleScanning.cs:28-30`) forwards to the `Assembly` overload (:46), which calls
`AddValidatorsFromAssembly(moduleAssembly)` (:117) and reflects over `ICommandWithRequest<>` (:121-135),
registering via `TryAddTransient(serviceType, validatorType)` (:134). Explicit form:
`AddCommandRequestValidator<TCommand, TRequest>()` (`DependencyInjection.Crud.cs:220-226`, `TryAddTransient`
:223, closed-generic doc :204-211), called from `AddEntityCrud` (:94-96, closing
`UpdateEntityCommand<TEntity, TUpdateRequest, TIdentifierType>`), `AddEntityUpdateVerb` (:150-152) and
`AddEntityUpdate` (:199; derived command, "complete whether or not the command lives in a scanned
assembly" doc at :177-179). `ValidationFailureExtensions` (`Extensions/ValidationFailureExtensions.cs:10`):
public `extension(ValidationResult)` block :45-64 whose only member is `ToErrors(string source)` (:62-63,
forwarding to `ToGateErrors(result, source, requestWrapped: false)`); internal `ToGateErrors` :80-88 builds
`Error.Validation(WireCode(f), f.ErrorMessage, source, f.PropertyName)` (:86-87;
`MMCA.Common.Shared/Abstractions/Error.cs:46-47`); `SynthesizeWireCode` :94-121 passes an explicit code
through (:106-108) and synthesizes `{PropertyPath}.{Rule}` for a default (`*Validator`, :102) or blank
(:98) code, with rule words at :28-43 and the `Request.` strip at :112-118. `ValidatingCommandDecorator`
(`UseCases/Decorators/ValidatingCommandDecorator.cs`) calls `ValidationGate.ValidateAsync` at :48 and
returns `ResultFailure<TResult>.From(errors)` without calling the inner handler (:49-55);
`ValidationGate.cs:40-43` calls `ToGateErrors(validationResult, typeof(TRequest).Name,
RequestShape<TRequest>.WrapsRequest)`, `WrapsRequest` tests for `ICommandWithRequest<>` at :59-61, and
the comment that a validator may reach the database through a scoped repository (hence sequential) is at
:27-29. Registration path: ADC `MMCA.ADC.Identity.API/Controllers/AuthController.cs:67` (method :60)
calls `AuthenticationService.RegisterAsync` (`MMCA.ADC.Identity.Application/Users/AuthenticationService.cs:85`,
delegating to the base at :91 inside `UnitOfWork.ExecuteInTransactionAsync` at :90,
`MMCA.Common.Infrastructure/Persistence/UnitOfWork.cs:91-94`), and
`Auth/AuthenticationServiceBase.Registration.cs` `RegisterAsync` (:20) validates via
`validators.Register` at :26 as its first statement, then calls `ToErrors(nameof(RegisterAsync))` at
:29, outside the command decorator and inside that transaction scope. Decorator order (listed outermost
first): `DependencyInjection.cs:179` Validating, :180 Timeout, :181 Transactional (innermost).
`ErrorType.Validation` -> 400 at
`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ErrorHttpMapping.cs:25`. FluentValidation 12:
`MMCA.Common/Directory.Packages.props:88` (`FluentValidation.DependencyInjectionExtensions` 12.2.0). Next-in-series
outbox wording: at-least-once delivery documented on `MMCA.Common.Infrastructure/Persistence/Outbox/
Processing/OutboxProcessor.cs:38` (class :61). There
is no dedicated ADR for validation; it is governed by the CQRS-decorator ADRs (ADR-014) and the layering
fitness tests. Change history (2026-12-11, v1.344.0): stamp refreshed; fragment count eleven to ten
(`PasswordRules<T>` no longer exists) and every `CommonValidationRules.cs` anchor re-based; "each
constructor is a single expression body" narrowed to the single-rule fragments, with the `codePrefix`
parameter and `EnsureOneCodeShape` guard on the four multi-rule ones; `EmailRules<T>` chain corrected from
`EmailAddress()` to `Must(...)` over `EmailInvariants.EnsureEmailIsValid` with the clamped length; the
code block replaced (ADC's `RegisterRequestValidator` no longer exists) with Common's framework
`RegisterRequestValidator`, its own 100 consts and `codePrefix` arguments, and the "caps from
`UserInvariants`, agreeing by construction" claim moved to the discipline case in the trade-offs; the
`EmailRules` user list re-based (`SpeakerValidationRules.cs` :39/:47 to :53/:61) and extended with
Store's `CustomerEmailRules<T>`; `StrongPasswordRules` users re-sourced to Common (no ADC user);
uneven-adoption bullet rewritten, since Store has no registration validator and its customer rules
subclass the fragments; `ToErrors` description corrected (code synthesis for default or blank codes, the
internal `ToGateErrors`, `ValidationGate`, the `Request.` strip), anchors re-based (`Error.cs` :45-46 to
:46-47; `ValidatingCommandDecorator.cs:83` to `ValidationGate.cs:40-43`; sequential-validator comment
from the decorator :70-72 to `ValidationGate.cs:27-29`); registration path re-based
(`AuthenticationService.cs` :84/:89/:90 to :85/:90/:91; `AuthenticationServiceBase.cs` :301/:307/:310 to
`AuthenticationServiceBase.Registration.cs` :20/:26/:29); decorator order :152-154 to :179-181 (now listed
outermost first); FluentValidation pin line :86 to :88. Change history (2026-11-25, v1.319.0): stamp refreshed; Store's registration email and name caps re-described from literal 100s to the `CustomerInvariants` constants (Store `RegisterRequestValidator.cs:26,39,43`), and its anchors re-based (:21-24 to :23-26, :26-33 to :28-35, :35-41 to :37-43, :43-45 to :45-47); every `CommonValidationRules.cs` anchor shifted up one line; the `UserInvariants` email check is `EnsureEmailFitsColumn` (:45, was cited as `EnsureEmailIsValid` :38) and the name checks re-based (:63/:68 to :51/:56); `SpeakerValidationRules.cs` :46 to :47; `Error.cs` :37-38 to :45-46; ADC registration path re-based (`AuthController.cs` :66 to :67, `AuthenticationService.cs` :81/:86/:87 to :84/:89/:90); `AuthenticationServiceBase` :243/:249/:252 to :301/:307/:310; decorator order :134-136 to :152-154; `ErrorHttpMapping.cs` :22 to :25; FluentValidation pin line :30 to :86 (still 12.2.0); `OutboxProcessor.cs` :35/:58 to :38/:61. Change history (2026-10-29): stamp refreshed; Store's registration password
chain re-described (it reads `PasswordComplexity` lengths and the four regexes, Store `RegisterRequestValidator.cs:26-33`)
and its anchors re-based (:17-20 to :21-24, :22-25 to :26-33, :35-37 to :43-45); `AuthenticationServiceBase`
anchors re-based (:227 to :249, :230 to :252); "validation runs before the transaction opens" scoped to
the command pipeline, since ADC's registration runs its validator inside `ExecuteInTransactionAsync`
(`AuthenticationService.cs:86-87`). Change history (2026-10-22, v1.250.0): every anchor re-verified and holding except as
noted; stamp refreshed; FluentValidation pin 12.1.1 to 12.2.0; the escape-hatch example corrected from
`AddEntityUpdate` alone to the closed-generic callers `AddEntityCrud` and `AddEntityUpdateVerb` (three
callers, not one); "address limits the domain uses" reworded to validator plus EF column width, since
`Address.Create` reads none of the six limits; noted that the shown `RegisterRequestValidator` reaches
`ToErrors` through `AuthenticationServiceBase`, not the decorator; next-in-series outbox wording
corrected (persist in the data transaction, publish afterwards at least once). Change history (2026-10-08, v1.233.0): every Common anchor re-checked and holding;
stamp refreshed; ADC anchors re-based (`EventValidationRules.cs:67` to :123, the `UserInvariants`
email-check cite :29 to :38/:44); "`AddressInvariants` constants" reworded to "fields" in the body and
trade-offs, since the six limits are `static readonly`, not `const`. Change history (2026-10-02): re-anchored every Common cite after the `DependencyInjection`
partial split (scan moved to `DependencyInjection.ModuleScanning.cs`) and a one-to-three-line shift in
`CommonValidationRules.cs`; replaced the illustrative `CreateSessionRequestValidator` block (no such type)
with ADC's real `RegisterRequestValidator`; replaced the nonexistent `CreateSessionCommand` example with
`UpdateEntityCommand` and "most commands" with "some"; narrowed "ADC and Store both inherit identical
rules" (Store hand-writes them) and "the same EmailRules validates a LoginRequest" (Common's login
validator does not use it) and added the uneven-adoption trade-off; reconciled the validator-database
stance with the decorator comment; added `PasswordComplexity` and `AddCommandRequestValidator`. Earlier
runs corrected the fragment count from eight to eleven, the `CommandRequestValidator` description to apply
every registered validator, and the discovery call to `AddValidatorsFromAssembly(moduleAssembly)`.*

- Full series index: https://ivanball.github.io/writing.html
