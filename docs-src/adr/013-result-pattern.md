# ADR-013: Result Pattern over Exceptions for Flow Control

## Status
Accepted. Revised 2026-07-21 (exception-handler chain / ProblemDetails edge contract documented).
Revised 2026-08-26 (`ErrorType.Unexpected`, severity-ranked status selection for aggregated
failures, and the full combinator surface).
Revised 2026-08-27 (v1.164.0): the **UI layer deviation is retired**. `MMCA.Common.UI` services
return `Result` end to end instead of throwing, the severity ranking is hoisted into
`MMCA.Common.Shared` so the HTTP and gRPC edges classify one aggregate identically, and the round
trip back into `Result` is a shipped reader rather than a per-service convention.
Revised 2026-08-31: the catch-all exception handler now maps `CrossTenantWriteException` to HTTP 400
ahead of its 500 fallback, so a write refused at the tenant boundary reads as a caller fault.
Revised 2026-09-03: the error `Code` is gated as a per-repo public vocabulary (one literal code, one
owning type) by an IL-reading architecture rule.
Revised 2026-10-01: citations re-anchored after line shifts; no decision changed.
Revised 2026-10-06: `ErrorType.TooManyRequests` (HTTP 429, gRPC `ResourceExhausted`, severity rank
45) joins the category set, the catch-all exception handler also answers `BadHttpRequestException`
with the status it carries (413 for an oversize body), and the UI executor counts Polly's `ExecutionRejectedException` as a
transport fault.
Revised 2026-10-07: a client-synthesized failure is localized by its code through the caller's
localizer and, when the caller passes one, then the framework's own `SharedResource` pair before
falling back to English, and the error-catalog rule's own summary now states that it does not read
`Error.TooManyRequests`; anchors refreshed after the v1.232.1 release.
Revised 2026-10-21: the error-catalog rule now recognizes `Error.TooManyRequests` (v1.247.0), so
codes built through it are held to the uniqueness and prefix gates; the 499 handler also answers a
`DbException` raised after the client disconnects (v1.241.0); anchors refreshed.
Revised 2026-10-26: `TryGetValue` is an instance member of `Result<T>` (v1.252.0) and the page-side
extension keeps only the overload that hands the errors back, which decides on a non-null success
value; the 409 handler's concurrency metric is recorded; anchors refreshed.
Revised 2026-10-28: the code-based localization lookup is scoped to the three code kinds it covers
(`Http.EmptyResponse` and `Http.MalformedResponse` render in English), the reader's own handling of
an unreadable body ahead of the executor is recorded, and the Result channel is no longer said to
carry `requestId`.
Revised 2026-11-23: an `Error` carries an optional `RetryAfter` and `HandleFailure` answers a 429
with a `Retry-After` header from the longest hint (v1.295.0), a value that is not projected into the
`errors` array; anchors refreshed.
Revised 2026-11-24: the error-catalog IL scan reads method bodies through the testing package's own
metadata reader rather than Mono.Cecil (MMCA.Common 1.318.0, [ADR-015](015-architecture-fitness-functions.md)
Amendment (2026-11-24)); the Decision's wording is corrected in place.
Revised 2026-11-30 (v1.323.0): `ErrorType.Failure` is removed and `ErrorType.Unavailable` (HTTP 503)
names a dependency that failed or did not answer in time, the member values are pinned, the unused
railway helpers are removed, `Result` cannot be constructed outside its assembly, and the never-thrown
domain exceptions and their handler are deleted; the Decision is corrected in place (see Revision below).
Revised 2026-12-05 (v1.335.0): the error catalog reads every module layer except UI (Domain,
Application, Shared, API and Infrastructure), and Helpdesk runs it; corrected in place in the catalog
section.
Revised 2026-12-06: the catch-all handler answers an unknown commit outcome with a coded 500
carrying the error array, the 499 handler also claims a client abort inside `SaveChanges`, the 409
handler logs expected conflicts at warning, the UI code lookup covers `Http.MalformedResponse` and
`Http.FileTooLarge`, `NotifyOnFailure` takes an optional fallback that `ActionErrorMessage` also
exposes, the error catalog reads the `RequireUserId` caller guard, the registration rate limit is
recorded as a second `RetryAfter` producer, and the gRPC trailers carry `-source` / `-target` with
a per-type decoder that reads an unknown type as `Unexpected`; anchors refreshed after v1.338.0.
Revised 2026-12-08: anchors refreshed after v1.339.0 (the `SharedResource.resx` `Http.*` keys and
the CHANGELOG entries the catalog section cites).
Revised 2026-12-18: anchors refreshed after v1.346.0 (the exception-handler registrations, the
sign-in lockout's move into its own partial file, and the CHANGELOG entries the catalog section
cites).
Revised 2027-01-01: the HTTP answer of a failed `Result` is built in `ErrorHttpMapping.BuildFailure`,
the `UnhandledResultFailureFilter` safety net and the gRPC edge's handling of a fault without trailers
are recorded, and the UI client services that do not return `Result` are named.

## Context
Operations at every layer fail in *expected* ways: input is invalid, a domain invariant is broken, a
requested entity is missing, a uniqueness conflict occurs, the caller lacks permission. There are two
common ways to signal those: throw an exception and translate it near the edge, or return an explicit
value that the caller must inspect. Using exceptions for *expected* business outcomes has real costs:
the failure is invisible in the method signature, it is easy to forget to catch, it is comparatively
expensive on the throw path, and it conflates "the user asked for something we will not do" with "the
process is broken."

## Decision
Model expected failures as values using `Result` / `Result<T>` (`MMCA.Common.Shared.Abstractions`),
not exceptions.

- A `Result` is either success or failure; a failure carries one or more `Error` records (`Code`, `Message`, `Type` of type `ErrorType`, optional `Source` / `Target`, and an init-only
  `TimeSpan? RetryAfter` a `TooManyRequests` or `Unavailable` producer sets when it knows how long
  the refusal lasts, `MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Error.cs`; the
  sign-in lockout sets it from the time left on the lockout, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.Lockout.cs`, and the registration rate limit sets it to the configured window, `LoginProtectionService.cs`).
- `ErrorType` is a **transport-agnostic** category: `Validation`, `Invariant`, `NotFound`, `Conflict`,
  `Unauthorized`, `Forbidden`, `UnprocessableEntity`, `Unexpected`, `TooManyRequests`, `Unavailable`.
  The domain never names an HTTP status, and there is no unclassified member: every error names a
  meaning, `Validation`, `Invariant` or `UnprocessableEntity` when the caller can fix the request,
  `Unavailable` when retrying later can succeed, and `Unexpected` when neither holds
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/ErrorType.cs`). `Unexpected` is
  the genuine server-side fault (the request was well formed and permitted, the server could not
  complete it, and retrying will not cure it, `ErrorType.cs`): it maps to HTTP 500
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ErrorHttpMapping.cs`) and to gRPC
  `Internal` (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/ResultGrpcExtensions.cs`), and it
  is explicitly not for business-rule violations (`ErrorType.cs`, factory at
  `.../Shared/Abstractions/Error.cs`, whose summary sends a failed or timed-out dependency to
  `Unavailable`).
  `TooManyRequests` is the temporary refusal (a login or password-change lockout): it maps to HTTP
  429 (`ErrorHttpMapping.cs`) and gRPC `ResourceExhausted` (`ResultGrpcExtensions.cs`), and
  the caller fixes it by retrying later rather than by changing the request (`ErrorType.cs`, factory at `Error.cs`). `Unavailable` is a dependency that failed or did not answer in
  time (a storage or push provider, a remote service, an expired request budget): the request was
  fine and retrying later can succeed, so it maps to HTTP 503 (`ErrorHttpMapping.cs`) and gRPC
  `Unavailable` (`ResultGrpcExtensions.cs`) (`ErrorType.cs`, factory at `Error.cs`).
  The numeric values are pinned explicitly (`Unexpected = 8`, `TooManyRequests = 9`, `Unavailable = 10`, `ErrorType.cs`) and 7 is retired, so no
  in-process or persisted value moves; both wire forms carry the member name
  (`ErrorHttpMapping.cs`, `ResultGrpcExtensions.cs`).
- Domain factory methods and mutators return `Result<T>`; application command/query handlers thread
  results through the combinators or an early return instead of `try`/`catch`. The surface is:
  - **Lifting without naming a factory.** An `Error` converts implicitly to a failed `Result`
    (`.../Shared/Abstractions/Result.cs`) or `Result<T>`, and a value converts
    implicitly to a successful `Result<T>`, so a guard clause writes `return someError;` and
    a happy path writes `return theValue;`. `Result.FromError` is the named alternate for the
    non-generic conversion; the inherited `Result.Failure<T>` / `Result.Success<T>`
    factories are the named alternates on the generic type.
  - **On `Result<T>`:** `Match`, exactly one branch running; `Map`,
    `Bind` and `BindAsync`. `TryGetValue` unwraps
    the value inside a conditional the way `Dictionary.TryGetValue` does, deciding on `IsFailure`
    rather than on the value so a value-type default is not mistaken for success; a multi-step handler unwraps each step this way and returns early on failure.
  - **On the non-generic `Result`:** `Match` and `Bind`, so a valueless
    step composes the same way instead of forcing an `IsFailure` check, and `Combine` aggregates
    several results into one.
  - There are no combinators over a pending `Task<Result<T>>` and no side-effect or predicate
    combinators: an asynchronous step is awaited, then unwrapped or bound.
  - Every combinator short-circuits: a failed result never invokes the delegate it was handed
    (`Result.cs`).
- The transport mapping lives only at the edge. `ApiControllerBase.HandleFailure()`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/ApiControllerBase.cs`) maps an `ErrorType` to
  an HTTP status through a `FrozenDictionary` and returns an RFC 9457 ProblemDetails body carrying **all**
  errors, both in `ErrorHttpMapping.BuildFailure`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ErrorHttpMapping.cs`), which
  `OAuthControllerBase` also calls directly when a waiting external sign-in fails. A 429
  whose `TooManyRequests` errors, or a 503 whose `Unavailable` errors, carry a `RetryAfter` also gets a
  `Retry-After` header, the longest hint winning, in the whole rounded-up seconds the rate limiters send
  (`ErrorHttpMapping.cs`, `SetRetryAfter`, the hinted type chosen by status, the header written only for a
  positive hint); any other status, or a 429 or 503 with no positive hint, sends none. `RetryAfter` is not
  projected into the `errors` array (`ErrorHttpMapping.cs`), so it travels only as that header and does not
  round-trip through `ProblemDetailsResultReader`. An action that hands a failed `Result` to MVC unmapped
  (`return Ok(result)`) does not leak it as a 200: `UnhandledResultFailureFilter`, a global filter that
  `AddAPI` registers, logs a warning and replaces the response with a ProblemDetails body titled
  "Unhandled result failure", with the most severe error's status (500 for an empty error list) and the
  same `errors` array, but no `Retry-After` header
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/UnhandledResultFailureFilter.cs`).
  gRPC does the equivalent over the wire
  (`GrpcResultExceptionInterceptor`, ADR-007) from a mirrored table (`Validation`/`Invariant` to
  `InvalidArgument`, `NotFound` to `NotFound`, `Conflict` to `Aborted`, `Unauthorized` to `Unauthenticated`,
  `Forbidden` to `PermissionDenied`, `UnprocessableEntity` to `FailedPrecondition`, `Unexpected` to
  `Internal`, `TooManyRequests` to `ResourceExhausted`, `Unavailable` to `Unavailable`:
  `ResultGrpcExtensions.cs`), so callers keep programming against `Result<T>` across a process boundary.
  A gRPC fault that carries no error trailers did not come from the peer's own `Result`, so
  `RpcException.ToResult` synthesizes one error coded `Grpc.{StatusCode}` with a fixed message, never the
  RPC detail: `Unexpected` for `Unauthenticated`, `PermissionDenied` and `Unimplemented` (a fault in the
  calling service's credentials or contract, which waiting does not cure), `Unavailable` for every other
  status. The caller's own cancellation is not a failure: a `Cancelled` call whose token is cancelled
  rethrows as an `OperationCanceledException` (`DecodeFailure`, `TransportError`).
- **A failure carrying several errors takes the status of the most severe one, never of the first,
  and both edges rank it the same way.** `Result.Combine` aggregates errors in evaluation order
  (`Result.cs`), so a positional rule let an incidental validation failure downgrade a real
  403 or 500 to a 400. The ranking is one table in the Shared layer,
  `ErrorTypeSeverity` (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/ErrorTypeSeverity.cs`),
  most to least severe: `Unexpected` (70) > `Unavailable` (65) > `Unauthorized` (60) >
  `Forbidden` (50) > `TooManyRequests` (45) > `Conflict` (40) > `NotFound` (30) >
  `UnprocessableEntity` (20) > `Invariant` / `Validation` (one shared rank of 10), with
  the reasoning for each rank written onto the type itself (a lockout outranks a conflict
  because the caller is refused whatever the request says). `MostSevere` keeps the earliest
  error on a tie (strict `>`) and an unmapped category ranks lowest, so a
  category added to `ErrorType` without a rank can never silently outrank a real 403 or 500. The scan is index-based rather than a LINQ `MaxBy` because it runs on every
  failure response.

  **It lives in Shared rather than in one presentation package because two edges consume it.** HTTP
  resolves the status from `ErrorTypeSeverity.MostSevere`
  (`.../MMCA.Common.API/Middleware/ErrorHttpMapping.cs`, called from
  `BuildFailure`, which `ApiControllerBase.HandleFailure` returns) and gRPC's `ToRpcException` does
  the same (`.../MMCA.Common.Grpc/ResultGrpcExtensions.cs`, in `ToRpcException`, argued in its summary). Only the
  *status* is ranked: every error still travels in the ProblemDetails `errors` array
  (`ErrorHttpMapping.cs`) and in the gRPC trailers as `error-{i}-code` / `-message` / `-type`
  (`ResultGrpcExtensions.cs`), plus `-source` and `-target` when the error carries them; the decoder rebuilds each error through a per-type factory table
  and reads an unknown type name as `Unexpected`. Because gRPC text metadata is printable ASCII, the encoder
  percent-encodes as UTF-8 every other character, and `%` itself, in the code, message, source and target,
  and the decoder reverses it; the type is written as is (`EscapeTrailerValue`).
  Ranking in one place is what makes the two transports agree; the previous arrangement, with the table inside `MMCA.Common.API`, left gRPC classifying an
  aggregate by its first error while HTTP classified it by its worst.
- Exceptions are reserved for the genuinely exceptional: programming errors (null-argument guards) and
  infrastructure faults (DB / transaction failures) that should abort the request rather than be
  modeled as a business outcome.
- When an exception does escape to the HTTP edge, the API layer converges it onto the same RFC 9457
  ProblemDetails shape via an ordered `IExceptionHandler` chain, so both channels (Result and
  exception) return one wire contract. `AddCommonExceptionHandlers()` first registers `AddProblemDetails`
  (which stamps a `requestId` extension from the request's trace identifier), then registers the handlers
  in a load-bearing order; ASP.NET Core runs them in registration order and stops at the first handler
  that reports the exception handled, so most-specific-first placement is the mechanism, not a comment
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`, registrations):
  - `OperationCanceledExceptionHandler` (registered first) maps a client-disconnect
    `OperationCanceledException` to the non-standard HTTP 499 Client Closed Request, so monitoring can
    tell an abandoned request apart from a server fault
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/OperationCanceledExceptionHandler.cs`, the warning, status set). It answers two more cancellation shapes the same way,
    under the same aborted-request guard (`IsCancellationShaped`): a `DbException` raised
    after the client has gone, because a data provider may report the cancelled command as its own
    exception (SqlClient raises a `SqlException`), and a `DbUpdateException` whose inner
    exception is a `DbException` or an `OperationCanceledException`, because EF Core wraps the
    provider's report during `SaveChanges`, so a client abort inside a save answers 499 rather than
    reaching the 409 handler. Each is still logged with its stack at warning; any other
    exception type, or any of these shapes while the client is connected, falls through to the next
    handler.
  - `DbUpdateExceptionHandler` maps an EF Core `DbUpdateException` (concurrency, unique-constraint, or
    foreign-key failure) to HTTP 409 Conflict, returning a generic detail so no database schema detail
    leaks to the client
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs`, the
    detail). The log level follows whether the conflict is an expected outcome of concurrent
    use: a concurrency conflict, or a unique-key violation recognized by a registered
    `IUniqueConstraintViolationDetector`, is logged at warning (`IsExpectedConflict`, the
    warning), and everything else (a foreign-key failure, truncation, an unclassified
    provider error) at error. A concurrency conflict (only that kind) is also counted in a
    metric.
  - `ValidationExceptionHandler` maps a FluentValidation `ValidationException` to HTTP 400, grouping the
    failures by property name into an `errors` extension that matches ASP.NET Core's model-validation
    shape
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ValidationExceptionHandler.cs`).
  - `GlobalExceptionHandler` (registered last) is the catch-all that turns any remaining unhandled
    exception into HTTP 500
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/GlobalExceptionHandler.cs`, status set). It maps three exceptions by type before that fallback. Two are caller
    faults rather than server faults, both logged at warning rather than error. A
    `CrossTenantWriteException` (the save-time tenant-boundary rejection, `.../MMCA.Common.Infrastructure/Persistence/Interceptors/CrossTenantWriteException.cs`) is
    answered with HTTP 400, because a tenant-scoped API refusing an untenanted write is routine
    (the warning, the 400). The special case sits inside the catch-all
    rather than in its own handler because the exception derives from `InvalidOperationException`,
    so no handler ahead of this one claims it, and every other save-time invariant failure of that
    family still ends at the 500. The response body names no tenant id and no entity
    type: echoing either would tell an unauthorized caller which tenant owns the row it just tried
    to write, so the detail is a fixed string and the full failure stays in the log. A
    `BadHttpRequestException` (a body over the endpoint's request size limit, or an unreadable
    request) is answered with the status the exception itself carries, passed through unchanged: a 413 gets a "Payload Too Large" title and detail, and any other status (400 for
    an unreadable request, or another client status Kestrel assigns) gets the fixed "Bad Request"
    pair (the title and detail). The third, a
    `TransactionCommitAmbiguousException` (a commit that failed with an unknown outcome), stays a
    server fault: a 500 logged at error, but a coded one (answered by
    `WriteCommitOutcomeUnknownAsync`, the error log). The response carries
    the `CommitOutcomeUnknown.HeaderName` header and an MMCA `errors` array built by
    `ErrorHttpMapping.BuildErrorsExtension`, so a client can tell it from an ordinary
    server fault and must not resend the write automatically (the class summary).

### The client half: the UI layer returns `Result` too (2026-08-27)

Until v1.164.0 this record held everywhere except the one layer a user actually sees. A UI service
called the API, pulled the domain wording out of the ProblemDetails body, and **rethrew it** as a
`DomainInvariantViolationException` for the page to catch: the pattern was inverted at the last hop,
and every page paid for it with a `try`/`catch` around a call whose failure was entirely expected.
That deviation is retired. The HTTP-typed client services in `MMCA.Common.UI` return
`Result` / `Result<T>`, and `ServiceExceptionHelper` is deleted rather than deprecated. The services that
do not are few, and most of them have no failure for a page to render:

- **Best-effort calls** swallow their failure: `ApiUserPreferenceReader.GetAsync` answers empty preferences,
  `ApiUserPreferenceWriter.SaveAsync` returns a plain `Task`, and `AuthUIService.LogoutAsync` signs out
  locally whatever the server-side revoke answered.
- **Token plumbing** has its own result type: `DirectApiTokenRefresher` returns a `TokenAcquisition` (or the
  bare token) to the session layer, not to a page.
- **OIDC discovery still throws.** `OidcDiscoveryUIService.DiscoverAsync` returns null for a 404 (no provider
  claims the domain) and raises an `HttpRequestException` for any other failure status, which the `Login` page
  catches (`.../MMCA.Common.UI/Services/Auth/OAuth/OidcDiscoveryUIService.cs`).

Two halves make a service method honestly typed, and they are deliberately separate types:

- **`ProblemDetailsResultReader` converts a response.**
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Http/ProblemDetailsResultReader.cs`.) It is the
  exact reverse of `ApiControllerBase.HandleFailure`: `ReadAsync(response, ct)` answers a valueless
  `Result` and `ReadAsync<T>(response, options, ct)` deserializes a 2xx body or parses the
  failure, with the pure `ParseProblemDetails(status, body)` core testable against captured
  payloads. It understands four payload shapes: the **MMCA error array**, where
  `code`, `message`, `type`, `source` and `target` all round-trip and `type` parses straight back
  into `ErrorType` (`ReadErrorArray`, `ReadErrorObject`); the ASP.NET Core **validation dictionary**, which yields one error
  per message coded `Validation.{property}` (or `Validation` for an empty key) with the category
  taken from the status (`ReadValidationDictionary`);
  **plain ProblemDetails** with no `errors` extension (which is what `GlobalExceptionHandler` sends, except its commit-outcome-unknown 500, which carries the error array); and a
  **non-JSON or empty body**. Each of the last two synthesizes one error coded `Http.{status}`
  (built by `SynthesizeError`, the code by `StatusErrorCode`).
  Property lookup is case-insensitive on purpose, because a hand-built PascalCase payload would
  otherwise silently lose every field. It lives in
  `MMCA.Common.Shared` and uses nothing beyond the BCL, because the consumer is `MMCA.Common.UI`,
  which references Shared only.
- **`HttpResultExecutor` converts the absence of one.**
  (`.../MMCA.Common.UI/Services/Api/HttpResultExecutor.cs`.) It does not make the request: it takes
  the caller's whole send-and-read operation as a `Func<Task<Result>>` / `Func<Task<Result<T>>>` and
  wraps it, so the two halves compose without either knowing the other's shape. A
  refused connection, a DNS failure, a dropped socket, an unreadable body (`HttpRequestException`,
  `IOException`, `JsonException`), or a call the client's resilience pipeline refused to run or
  finish (Polly's `ExecutionRejectedException`, the base of `TimeoutRejectedException` and
  `BrokenCircuitException`) becomes a failed `Result` coded `Http.TransportFailure`. An `HttpClient` timeout,
  which surfaces as an `OperationCanceledException` with the caller's token not cancelled, becomes
  `Http.Timeout`; a timeout raised by a Polly strategy instead arrives as
  a `TimeoutRejectedException` and is classed with the transport faults. Both are built as
  `Error.Unexpected`. Anything else is a genuine programming fault and keeps
  travelling as an exception. The exception's own text goes on `Error.Source`, never on
  `Message`, because it is diagnostic detail that is neither localizable nor safe to render. The executor only sees the faults the wrapped operation lets escape: when that
  operation reads through `ProblemDetailsResultReader`, the reader catches a body-read
  `HttpRequestException` itself and falls back to the status-only result
  (`ProblemDetailsResultReader.cs`, in `ReadBodyAsync`), which for the typed
  `ReadAsync<T>` on a 2xx is a failure coded `Http.EmptyResponse` (the same code a body
  that deserializes to null gets; the valueless `ReadAsync` returns success on a 2xx
  without reading the body), and it catches a `JsonException` on a 2xx body as
  `Http.MalformedResponse`. That last failure carries the `JsonException` text on
  `Message`, not on `Source`, so the reader does not follow the executor's rule; the
  page-side lookup below replaces that text by its code whenever the page passes a localizer, and
  renders it as the message only when none is passed.

**For a call wrapped in `HttpResultExecutor`, caller cancellation is the one expected condition that still
crosses the boundary as an exception, and that is the decision, not an omission.** When the
caller's own token is why the operation stopped, the cancellation is rethrown (`HttpResultExecutor.cs`, argued): a disposed
component or a superseded grid fetch owns its own cancellation and must not have it handed back as
an error to render. A client timeout raises the same exception type with the token *not* cancelled,
and that one does become a failure. The token is also checked before the
call, so an already-abandoned request never reaches the network.

**Pages branch on a returned `Result`; they do not catch its failure.** OIDC discovery returns no `Result`, so
`Login.SignInWithOrganizationAsync` (`.../MMCA.Common.UI/Pages/Auth/Login.razor.cs`) catches its
`HttpRequestException` and shows a generic error.
`ResultUiExtensions` (`.../MMCA.Common.UI/Common/ResultUiExtensions.cs`) is the page-side idiom,
written once so no page hand-rolls it. A page unwraps with the instance
`Result<T>.TryGetValue` (`Result.cs`); the one `TryGetValue` left here is the overload that also hands the
errors back on the failing branch (`ResultUiExtensions.cs`). That overload decides on `IsSuccess` and a
non-null value, so a success carrying a null value takes its failing branch with an empty error list, where
the instance method returns true because it decides on `IsFailure` alone (`Result.cs`). Back in
`ResultUiExtensions.cs`, `OnFailureSetError` pushes the composed message into a page field and
`NotifyOnFailure` raises it as exactly one snackbar, never one per error. `NotifyOnFailure` also takes an
optional `fallback`: an `Unexpected` failure then shows the page's own wording for the failed action instead
of diagnostic text, while a refusal the API stated still shows its localized message, and `ActionErrorMessage`
returns the same message as a string. `HasErrorType` with `IsNotFound` / `IsUnauthorized` lets a page turn a
404 into an empty state and a 401 into a redirect instead of an alert. Messages are localized as resource keys
**with pass-through**, so one call site handles both an API error the server already translated and a
client-side error whose `Message` is a key (`Localize`, ADR-027). The client-synthesized failures have no
server-phrased message to pass through, so they are looked up by their error code instead: a bodiless
`Http.{status}` (recognized through `ProblemDetailsResultReader.TryGetSynthesizedStatus`), then the generic
`Http.Status` format, plus `Http.TransportFailure`, `Http.Timeout`, the reader's `Http.MalformedResponse` and
the file fetcher's `Http.FileTooLarge` (`.../MMCA.Common.UI/Services/Api/ApiFileFetcher.cs`) (`LocalizeError`,
`IsSynthesizedClientFailure`). The reader's remaining synthesized code, `Http.EmptyResponse`
(`ProblemDetailsResultReader.cs`), is not in that lookup: it falls through to the message pass-through
(`ResultUiExtensions.cs`), and `SharedResource.resx` holds no key for it (it carries `Http.Status`, the
`Http.{status}` sentences, `Http.TransportFailure`, `Http.Timeout`, `Http.MalformedResponse` and
`Http.FileTooLarge`, `.../MMCA.Common.UI/Resources/SharedResource.resx`), so it renders its English message.
Each code resolves through the localizer the page passed and then, when that localizer has no such key,
through the framework's own `SharedResource` pair for the current UI culture, so a page passing its own
`IStringLocalizer<PageType>` still shows the translated sentence; the English message is the last resort. The
lookup runs only when a localizer is passed: `OnFailureSetError` and `NotifyOnFailure` default it to null, and
with none `LocalizeError` returns the raw message without consulting `SharedResource`, which for
`Http.MalformedResponse` is the serializer's own text. A transport, timeout or file-too-large code is replaced
only while it still carries the framework's own English sentence, so a caller that reused the code with a
message of its own keeps that message; `Http.MalformedResponse` is replaced whatever its message, because the
reader puts the raw serializer text there. The messages are deduplicated and ordered by the same
`ErrorTypeSeverity` rank the edges use, so a real 403 leads and an incidental validation message never buries
it. The shared `ErrorSummary` component renders the same list as one deduplicating `MudAlert`, taking a failed
`Result` and the `MudForm.Errors` shape together and rendering nothing at all when there is nothing to say
(`.../MMCA.Common.UI/Components/Forms/ErrorSummary.razor`, both shapes merged, one message inline and several
as a list so a screen reader announces them as several items).

**A component that shows a retry needs the failure, not an exception.**
`MobileInfiniteScrollList` takes one page fetcher, `FetchPageResult`, a required delegate returning
`Task<Result<(IReadOnlyList<TItem> Items, int TotalItems)>>`
(`.../MMCA.Common.UI/Components/Lists/MobileInfiniteScrollList.razor.cs`), and renders the failure's
localized message beside its inline retry affordance (into `SetLoadFailed`, the
message read from the failed `Result`). A tuple-returning delegate is not offered beside it: a tuple has no way to carry
a failure at all, so the component would be left showing a Retry button that cannot name what it is
retrying. The delegate is checked at initialization, so a call site that omits it throws instead of
rendering as a load failure that can never succeed (the guard, the throw).

### The error `Code` is a public vocabulary, gated for uniqueness (2026-09-03)

`Code` is the half of a failure that crosses the wire verbatim (`ErrorHttpMapping.cs`) and the key ADR-027
localizes the message by, so a client switches on `Order.NotFound` and a support ticket quotes it. Two modules
that both ship `Item.Invalid` make that vocabulary ambiguous, and the ambiguity only surfaces in production
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.ErrorCatalog.cs`).
The catalog is therefore frozen the way ADR-010 froze integration-event schemas and ADR-015 Section B froze
the `.proto` contracts. An IL scan (the testing package's own metadata reader) reads the `Error` factory call
sites it recognizes (`CollectErrorCodesIn`, `IsErrorFactory`) across every module layer of the map except UI:
the per-module Domain, Application, Shared, API and Infrastructure assemblies, because a shared value type, a
controller, an MCP reader or an infrastructure adapter hands its code to a client exactly as a handler does
(since MMCA.Common v1.335.0, `MMCA.Common/CHANGELOG.md`). The recognized set covers every code-first factory,
`Error.TooManyRequests` included (`ArchitectureRules.ErrorCatalog.cs`, the factory at `Error.cs`), plus the
primary constructor (`ArchitectureRules.ErrorCatalog.cs`). Two other code sites are read from the caller's IL
as well: a `CommonInvariants.Ensure*` helper, which receives the module's code and builds the
`Error.Invariant` inside the framework, and the `RequireUserId` caller guard. A code passed to `RequireUserId`
is the module's one "no caller" refusal, reused by every handler that guards a per-user operation, so it is
exempt from uniqueness but still counts and still meets the prefix rule (since MMCA.Common v1.336.0,
`MMCA.Common/CHANGELOG.md`). `ErrorCodesAreUnique` fails the build when one literal code is constructed by
more than one declaring type, and `ErrorCodesUseAnAllowedPrefix` requires the owning prefix. A code built at
run time is reported as UNVERIFIABLE rather than passed or failed. Consumers subclass `ErrorCatalogTestsBase`
(`.../Bases/Contracts/ErrorCatalogTestsBase.cs`, the three facts) and allowlist a deliberately shared code
rather than rename a shipped one: Store
(`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Contracts/ErrorCatalogTests.cs`), ADC
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Contracts/ErrorCatalogTests.cs`) and Helpdesk
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Governance/ErrorCatalogTests.cs`) do;
MMCA.Common ships no module catalog and self-tests the rules against fixtures instead
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Contracts/ErrorCatalogFitnessTests.cs`).

## Rationale
- **Failures are in the signature.** A method that can fail returns `Result<T>`, so the caller cannot
  silently ignore the failure path the way an uncaught exception allows.
- **Category, not status code, at the core.** `ErrorType` keeps Domain and Application transport-
  agnostic; only the API (or gRPC interceptor) translates it, so the same handler serves REST and gRPC.
- **Composable.** The railway-oriented combinators chain steps without an `IsFailure` check at every
  line, and short-circuit on the first failure. The implicit conversions are what keep the ceremony
  proportional: a guard clause returns the `Error` itself (`Result.cs`), so the cheapest thing
  to write is also the correct one.
- **An aggregate answers with its worst problem.** Ranking the categories makes the status independent
  of the order invariants happen to be evaluated in, which is the one thing a caller cannot see and
  the one thing `Result.Combine` makes arbitrary (`ErrorHttpMapping.cs`, restated on the enum
  itself at `ErrorType.cs`).
- **Cheap and predictable.** No throw/catch on the common "won't do it" path.
- **One wire contract for both channels.** Whether a request ends in a `Result.Failure` mapped by
  `HandleFailure()` or an escaped exception caught by the handler chain, the client receives an
  RFC 9457 ProblemDetails body, so consumers parse one error shape regardless of which channel
  produced it. The shared `requestId` extension is stamped by the `AddProblemDetails`
  customization (`DependencyInjection.cs`); on a non-empty error list `HandleFailure` returns
  the `ObjectResult` that `ErrorHttpMapping.BuildFailure` constructs directly (`ErrorHttpMapping.cs`),
  and the shared conformance base accepts either an `errors` list or a correlation id on that body
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/ProblemDetailsContractTestsBase.cs`),
  so no test pins `requestId` on the Result channel.
- **The layer with the most expected failures had the least Result.** A UI service call fails for
  every reason this record was written about: the input was rejected, the record is gone, the caller
  signed out. Converting the response back into an exception at the last hop meant the one layer
  whose whole job is rendering failure was the one layer that had to catch, and it made a
  business-rule violation and a dropped socket arrive the same way. Returning `Result` there closes
  the round trip: the category the domain produced is the category the page branches on.
- **Ranking in Shared rather than at each edge is what makes "the same aggregate" mean something.**
  A ranking table copied into two presentation packages is two tables, and the gRPC edge proved it
  by classifying by position while HTTP classified by severity. One table in the layer both edges
  already reference removes the possibility rather than the habit.

## Trade-offs
- More ceremony at call sites than letting an exception bubble; the combinators absorb most of it.
- Two error channels coexist (Result for expected, exceptions for exceptional). The boundary is a
  judgment call: "could a well-behaved caller reasonably trigger this?" then return a `Result`,
  otherwise throw.
- One status still has to stand for a whole list. Severity ranking removes the ordering dependency
  but not the collapse: a failure carrying a 403 and a 400 answers 403, and the 400 is visible only
  to a client that reads the `errors` array (`ErrorHttpMapping.cs`). The two 400-mapped
  categories share one rank (`ErrorTypeSeverity.cs`), so among them the earliest error still
  wins.
- **The reverse mapping is lossy on 400, and only between `Validation` and `Invariant`.** A client
  reading an MMCA error array gets the original `ErrorType` verbatim, because the edge writes `Type`
  as a field (`ErrorHttpMapping.cs`) and the reader parses it back (`ProblemDetailsResultReader.cs`). Every
  other payload shape (a validation dictionary, a plain ProblemDetails, a non-JSON body) has to derive the
  category from the status code, and the forward map sends `Validation` and `Invariant` both to 400, so the
  reverse can only pick one: it picks `Validation` (which also maps 503 back to `Unavailable` and 429 to
  `TooManyRequests`, and reads any other 4xx as `Validation` and any other status as `Unexpected`; admitted
  twice and pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Shared.Tests/Http/ProblemDetailsResultReaderTests.cs`). A client that
  needs `Invariant` distinguished from `Validation` must call an endpoint that emits the error array, which
  every `ApiControllerBase` failure does, as does the handler chain's commit-outcome-unknown 500
  (`GlobalExceptionHandler.cs`), but any other escaped exception handled by the handler chain does not.
- **The UI's Result surface is a breaking change for every consumer page.** Retiring the deviation
  moved `MMCA.Common.UI`'s public API by 41 removals and 98 additions in one release, so every page
  that wrapped a service call in `try`/`catch` had to be rewritten to branch. That is the cost of
  having deferred the conversion: the deviation was cheap to keep and expensive to remove, and it
  grew with every page added while it stood.
- **An exception reaching a page still costs it the reason.** Where a failed `Result` carries a
  localized message the page can render, an exception that escapes a consumer-supplied fetcher falls
  back to a generic resource string, because its own text is neither translatable nor safe to render
  (`MobileInfiniteScrollList.razor.cs`, `SetLoadFailed(failure: null)`, the
  fallback stated, `SetLoadFailed` itself). Returning `Result` is what
  makes the specific message available at all; nothing forces a call site to produce one.
- The exception-handler registration order is load-bearing. Because ASP.NET Core stops at the first
  handler that reports the exception handled, a mis-ordered registration (for example the catch-all
  `GlobalExceptionHandler` ahead of a specific handler) would swallow the more precise status;
  `GlobalExceptionHandler` must stay registered last
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`).

## Revision (2026-10-01)
No decision or rationale changed. The `MobileInfiniteScrollList` failure path now runs through `SetLoadFailed`
(`MobileInfiniteScrollList.razor.cs`).

## Revision (2026-10-06)
The decision is unchanged; additive behavior that had shipped without being recorded is now
described:
- `ErrorType` has ten categories: `TooManyRequests` (a lockout) maps to HTTP 429
  (`ErrorHttpMapping.cs`), gRPC `ResourceExhausted` (`ResultGrpcExtensions.cs`), severity rank
  45 between `Forbidden` and `Conflict` (`ErrorTypeSeverity.cs`), and back from 429 in the reader
  (`ProblemDetailsResultReader.cs`).
- `GlobalExceptionHandler` maps two exceptions by type, not one: `BadHttpRequestException` is
  answered with the status it carries, at warning level, titled "Payload Too Large" for a 413 and
  "Bad Request" for any other status (`GlobalExceptionHandler.cs`, the status).
- `HttpResultExecutor` also treats Polly's `ExecutionRejectedException` as a transport fault
  (`HttpResultExecutor.cs`), so a resilience-pipeline timeout reads as
  `Http.TransportFailure`; only an `HttpClient` timeout reads as `Http.Timeout`.
- Corrected: the validation dictionary yields `Validation.{property}` codes, one per message.
  `Http.{status}` is the fallback code wherever no code is supplied: a plain ProblemDetails, a
  non-JSON or non-object body, an `errors` extension that parses to nothing (`ProblemDetailsResultReader.cs`),
  and an MMCA array entry that is a bare string or an object with no `code`.
- Added: client-synthesized failures are localized by error code (`ResultUiExtensions.cs`).
- Corrected: `TapAsync` and `MatchAsync` do not delegate to the instance combinator of the same
  name, though they short-circuit identically (`ResultExtensions.cs`).
- Noted: the error-catalog IL scan does not recognize `Error.TooManyRequests`
  (`ArchitectureRules.ErrorCatalog.cs`).
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The decision, the combinator surface, the ten categories, the severity
ranking, the exception-handler chain and the executor's fault classification are unchanged; one behavior was
added and one description moved.
1. Added: a client-synthesized failure (`Http.{status}`, `Http.Status`, `Http.TransportFailure`,
   `Http.Timeout`) resolves through the page's localizer and then through the framework's own
   `SharedResource` pair for the current UI culture, with the English message only as the last resort,
   and a transport or timeout code is replaced only while it still carries the executor's own English
   sentence (`ResultUiExtensions.cs`). The lookup runs
   only when a localizer is passed; with none, `LocalizeError` returns the English message unchanged
   (the null defaults).
2. Corrected: the error-catalog rule's summary states that its recognized list omits
   `Error.TooManyRequests` (`ArchitectureRules.ErrorCatalog.cs`); the gap itself is unchanged
   (`Error.cs`).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The decision, the combinator surface, the ten categories, the severity
ranking, the exception-handler order, and the `MobileInfiniteScrollList` failure behavior are unchanged; one
gap recorded by the earlier revisions is closed and the 499 handler claims one more exception type.
1. Changed: the error-catalog IL scan now recognizes `Error.TooManyRequests`
   (`ArchitectureRules.ErrorCatalog.cs`, in the recognized list), so a code built through
   that factory is checked for uniqueness and prefix like any other, and the list's summary no longer
   states a gap. Shipped in v1.247.0 (`MMCA.Common/CHANGELOG.md`). The 2026-10-06
   "Noted" item and 2026-10-07 item 2 above describe the earlier state.
2. Moved: `SetLoadFailed` in `MobileInfiniteScrollList.razor.cs` has moved since the 2026-10-07 spot check ran
   (v1.234.1); the lines it occupied then are now `ResetAsync` code.
3. Changed: `OperationCanceledExceptionHandler` also answers 499 for a `DbException` raised after the
   client disconnects, since a data provider may report the cancelled command as its own exception;
   it is logged at warning with its stack, and a `DbException` while the client is connected still
   falls through to the 500 (`OperationCanceledExceptionHandler.cs`, the type and disconnect
   guard, the 499). Shipped in v1.241.0 (`MMCA.Common/CHANGELOG.md`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision, the ten categories, the severity ranking, the
exception-handler order and the localization behavior are unchanged; v1.252.0 moved the unwrap idiom onto
`Result<T>` itself.
1. Changed: `TryGetValue` is now the instance method `Result<T>.TryGetValue`, deciding on
   `IsFailure` (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Result.cs`, the
   check); the one-argument `ResultUiExtensions.TryGetValue` is removed
   (`MMCA.Common/CHANGELOG.md`). The remaining `ResultUiExtensions.TryGetValue` overload hands
   the errors back and decides on `IsSuccess` with a non-null value, so a success carrying a null
   value takes its failing branch there (`ResultUiExtensions.cs`, the check, documented). The live text no longer attributes the `IsFailure` decision to the UI
   extension.
2. Added: `DbUpdateExceptionHandler` counts a `DbUpdateConcurrencyException` (and only that kind)
   through `ConcurrencyConflictMetrics.RecordConflict` before answering 409
   (`DbUpdateExceptionHandler.cs`); the client detail stays the fixed generic string.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision, the ten categories, the severity ranking, the
exception-handler order, the executor's fault set and the code-based localization lookup are
unchanged; three live descriptions were broader than the code, and are narrowed.
1. Corrected: the code-based lookup covers only a bodiless `Http.{status}` and the executor's
   `Http.TransportFailure` / `Http.Timeout` (`ResultUiExtensions.cs`). The
   reader's `Http.EmptyResponse` and `Http.MalformedResponse` (`ProblemDetailsResultReader.cs`) fall through to the message pass-through (`ResultUiExtensions.cs`) and have no
   `SharedResource.resx` key (`SharedResource.resx`), so they render in English.
2. Added: when the wrapped operation reads through `ProblemDetailsResultReader`, the reader handles
   a body-read `HttpRequestException` (`ProblemDetailsResultReader.cs`, an
   `Http.EmptyResponse` on a 2xx for the typed `ReadAsync<T>`; the valueless
   `ReadAsync` does not read a 2xx body) and a 2xx `JsonException` (`Http.MalformedResponse`) before the executor sees them, and that malformed-response failure carries the
   exception text on `Message`, unlike the executor, which puts it on `Source`
   (`HttpResultExecutor.cs`).
3. Corrected: the Rationale no longer states that the Result channel carries `requestId`. The
   extension is stamped by the `AddProblemDetails` customization (`DependencyInjection.cs`),
   `HandleFailure` builds and returns its body directly on a non-empty error list
   (`ApiControllerBase.cs`; the empty-list branch returns `Problem(...)`), and the
   conformance base accepts `errors` or a correlation id (`ProblemDetailsContractTestsBase.cs`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision, the ten categories and their HTTP and gRPC mappings, the
severity ranking, the all-errors ProblemDetails body, the exception-handler order and the
`MobileInfiniteScrollList` failure behavior are unchanged; one field and one header were added without being
recorded.
1. Added: `Error` carries an init-only `TimeSpan? RetryAfter`, null by default, set with
   `with { RetryAfter = ... }` on a `TooManyRequests` error
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Error.cs`); the sign-in lockout
   sets it (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs`).
2. Added: `HandleFailure` answers a 429 with a `Retry-After` header taken from the longest
   `RetryAfter` among its `TooManyRequests` errors, formatted by `RetryAfterHeader.Format`; any other
   status, or a 429 carrying no positive hint (a null, zero or negative `RetryAfter`), sends no header (`ApiControllerBase.cs`, `SetRetryAfter`, the header). Shipped in v1.295.0. The value is not part of the `errors`
   projection (`ErrorHttpMapping.cs`), and neither `ProblemDetailsResultReader` nor the gRPC
   edge reads or writes it, so it does not round-trip.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-11-30)
Re-verified against current source (MMCA.Common v1.323.0, `MMCA.Common/CHANGELOG.md`). The
Result-over-exceptions decision, the edge-only transport mapping, the all-errors ProblemDetails
body, severity-ranked status selection, the UI layer's `Result` surface and the error-catalog gate
are unchanged; the category set, the combinator surface, the construction rules and the
exception-handler chain moved.

**Context.** `ErrorType.Failure` ("general/unclassified", HTTP 400, severity 10) had become the
default for dependency outages, timeouts and host misconfiguration, so a caller was told to fix a
request that was well formed, 5xx alerting never saw the outage, and the timeout decorators
documented that the taxonomy had no member for them.

**Decision.**
1. `ErrorType.Unavailable` is the category for a dependency that failed or did not answer in time
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/ErrorType.cs`, factory at `Error.cs`): HTTP 503
   (`ErrorHttpMapping.cs`), gRPC `Unavailable` in both directions (`ResultGrpcExtensions.cs`, rebuilt from a
   trailer), severity 65 between `Unexpected` and `Unauthorized` (`ErrorTypeSeverity.cs`), a `RetryAfter` on
   it answered as the 503's `Retry-After` header (`ApiControllerBase.cs`), and 503 read back as `Unavailable`
   (`ProblemDetailsResultReader.cs`). `Failure` and `Error.Failure` are removed, so every error names a
   meaning: `Validation`, `Invariant` or `UnprocessableEntity` when the caller can fix the request,
   `Unavailable` when retrying later can succeed, `Unexpected` when neither holds (`ErrorType.cs`). Member
   values are pinned explicitly and 7 is retired. The reader reads any other unmapped 4xx as `Validation`
   (`ProblemDetailsResultReader.cs`), the gRPC trailer decoder rebuilds an unknown type as `Unexpected`
   (`ResultGrpcExtensions.cs`), the timeout decorators return `Request.TimedOut` as `Unavailable` (ADR-014,
   Revision 2026-11-30), and the error-catalog rule recognizes the `Unavailable` factory
   (`ArchitectureRules.ErrorCatalog.cs`). Every framework site that returned `Failure` was reclassified
   (`MMCA.Common/CHANGELOG.md`).
2. The unused railway helpers are removed: `ResultExtensions` (`BindAsync`, `MapAsync`,
   `MatchAsync`, `TapAsync` over `Task<Result<T>>`), `Result<T>.Ensure`, `Result<T>.Tap`,
   `Result<T>.MatchAsync` and `Result.OnFailure` (`MMCA.Common/CHANGELOG.md`). `Match`, `Map`,
   `Bind`, `BindAsync`, `Combine`, `TryGetValue` and the implicit conversions remain, with early
   return through `TryGetValue` as the idiom for a multi-step handler.
3. The `Result()` constructor and `AddErrors` are `private protected` (`Result.cs`) and
   `Result<T>` is sealed, so a `Result` is built only through its factories and
   conversions and cannot be subclassed outside MMCA.Common.Shared.
4. `DomainException`, `DomainInvariantViolationException` and `DomainExceptionHandler` are deleted,
   since nothing threw them (`MMCA.Common/CHANGELOG.md`); `AddCommonExceptionHandlers()`
   registers four handlers, OperationCanceled, DbUpdate, Validation and Global
   (`DependencyInjection.cs`).

**Consequences.** Outages surface as 503 or 500 and reach 5xx alerting. The reverse mapping is
lossy only between `Validation` and `Invariant` (`ProblemDetailsResultReader.cs`). A reader
that does not recognize a type name falls back to the status-derived type,
and a reader with no 503 entry derives a 5xx as `Unexpected`, the rule this reader still applies to
every other 5xx. `HttpResultExecutor` transport and timeout errors stay `Unexpected`
(`MMCA.Common/CHANGELOG.md`). Breaking for external consumers, mapped in
`MMCA.Common/UPGRADING.md`.

**Alternatives rejected.** Keeping `Failure` and only moving sites (leaves the unclassified bucket
that caused the drift); mapping outages to `Unexpected` alone (loses the retry-later signal and
`Retry-After`); adopting the railway combinators codebase-wide (the early-return sites already read
well and debug more easily).

**Corrected in place.** The Status line; the Decision's category list, the `Unexpected`,
`TooManyRequests` and `Unavailable` descriptions and the pinned-values sentence (it said
`TooManyRequests` was appended last so earlier values would not move); the `RetryAfter` producer
sentence; the combinator surface (the `MatchAsync`, `Tap`, `Ensure`, `OnFailure` and
`ResultExtensions` entries removed); the HTTP `Retry-After` sentence, which now covers a 503; the
gRPC table; the severity ranking; the `DomainExceptionHandler` step of the exception-handler chain;
and the two 400 trade-offs (two categories share the 400 rank, not three). The earlier dated
sections keep their wording as historical records, including the 2026-08-27 subsection's account
of the retired rethrow.

*The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source (MMCA.Common v1.338.0, `MMCA.Common/CHANGELOG.md`). The
Result-over-exceptions decision, the ten categories and their HTTP and gRPC mappings, the combinator surface,
severity-ranked status selection, the exception-handler order and the `MobileInfiniteScrollList` failure
behavior are unchanged; the behaviors in items 1, 2 and 4-6 shipped or stood in source without being recorded,
item 3 corrects the scope of the UI code lookup.
1. Added: `GlobalExceptionHandler` maps a third exception by type. A
   `TransactionCommitAmbiguousException` stays a 500 logged at error, but carries the
   `CommitOutcomeUnknown.HeaderName` header and an MMCA `errors` array, so a client can tell an
   unknown commit outcome from an ordinary server fault and must not resend the write
   (`GlobalExceptionHandler.cs`; v1.330.0, `MMCA.Common/CHANGELOG.md`). The 400-lossiness trade-off now names that 500 as the one
   escaped-exception response that carries the error array.
2. Added: `OperationCanceledExceptionHandler` also claims a `DbUpdateException` wrapping a
   `DbException` or `OperationCanceledException` under the aborted-request guard, so a client abort
   inside `SaveChanges` answers 499 rather than 409 (`OperationCanceledExceptionHandler.cs`); and `DbUpdateExceptionHandler` logs a concurrency conflict or a recognized
   unique-key violation at warning and everything else at error (`DbUpdateExceptionHandler.cs`). Both shipped in v1.331.0 (`MMCA.Common/CHANGELOG.md`).
3. Corrected: the code-based UI lookup also covers `Http.MalformedResponse`, replaced whatever its
   message (v1.331.0), and `Http.FileTooLarge` from `ApiFileFetcher` (v1.338.0, `MMCA.Common/CHANGELOG.md`), and `SharedResource.resx` holds a key for each
   (`ResultUiExtensions.cs`, `ApiFileFetcher.cs`, `SharedResource.resx`);
   only `Http.EmptyResponse` still falls through to English. With no localizer the malformed
   response still renders the serializer's text (`ResultUiExtensions.cs`).
4. Added: `NotifyOnFailure` takes an optional `fallback` and `ActionErrorMessage` exposes the same
   message (`ResultUiExtensions.cs`; v1.327.0, `MMCA.Common/CHANGELOG.md`).
5. Added: the error-catalog scan reads the code passed to the `RequireUserId` caller guard and
   exempts it from uniqueness (`ArchitectureRules.ErrorCatalog.cs`; v1.336.0, `MMCA.Common/CHANGELOG.md`). A second `RetryAfter` producer is recorded: the registration rate
   limit (`LoginProtectionService.cs`).
6. Added: the gRPC encoder also writes `error-{i}-source` and `error-{i}-target` trailers when the
   error carries them (`ResultGrpcExtensions.cs`), and the decoder rebuilds each error
   through a per-type factory table, reading an unknown type name as `Unexpected`.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source (MMCA.Common v1.341.0, `MMCA.Common/CHANGELOG.md`). No decision, behavior
or count changed.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source (MMCA.Common v1.346.0, `MMCA.Common/CHANGELOG.md`). No decision, behavior
or count changed: the exception handlers register in the same order, and the lockout and the registration rate
limit set `RetryAfter` as described. The lockout code sits in its own partial file of
`LoginProtectionService`.
1. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source (MMCA.Common v1.364.0, `MMCA.Common/CHANGELOG.md`). The
Result-over-exceptions decision, the ten categories and their HTTP and gRPC mappings, severity-ranked status
selection and the `Retry-After` rule are unchanged; one piece of the HTTP edge moved, and four behaviors the
text omitted or overstated are now described.
1. Moved: the HTTP answer of a failed `Result` (status, ProblemDetails body, `errors` array and
   `Retry-After`) is built by `ErrorHttpMapping.BuildFailure` and its `SetRetryAfter`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ErrorHttpMapping.cs`).
   `ApiControllerBase.HandleFailure` keeps only the empty-list 500 and otherwise returns it, and
   `OAuthControllerBase` calls it directly. Earlier sections that place `SetRetryAfter` in
   `ApiControllerBase.cs` describe the earlier state.
2. Added: `UnhandledResultFailureFilter`, registered globally by `AddAPI`, turns a failed `Result` returned
   unmapped by an action into a ProblemDetails response without a `Retry-After` header
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/UnhandledResultFailureFilter.cs`).
3. Added: a gRPC fault without error trailers decodes to one `Grpc.{StatusCode}` error, `Unexpected` or
   `Unavailable` by status, and the caller's own cancellation rethrows
   (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/ResultGrpcExtensions.cs`, `DecodeFailure`,
   `TransportError`).
4. Added: trailer characters outside printable ASCII, and `%` itself, are percent-encoded as UTF-8 (`ResultGrpcExtensions.cs`,
   `EscapeTrailerValue`).
5. Corrected: not every HTTP-typed client service in `MMCA.Common.UI` returns `Result`. The best-effort
   preference and sign-out calls, the token refresher and `OidcDiscoveryUIService.DiscoverAsync` do not, and
   the last one throws on a failure status other than 404.

## Related
[ADR-007](007-grpc-extraction.md) (Result over the wire via gRPC, the second edge the shared severity
ranking now serves),
[ADR-014](014-cqrs-decorator-pipeline.md) (the decorator pipeline returns `Result.Failure` to
short-circuit a command before it reaches the handler),
[ADR-094](094-client-entity-data-access.md) (the client base hierarchy whose dispatch method now ends
in a `Result` instead of a rethrow, and which owns the retry and idempotency behavior around it),
[ADR-027](027-multi-locale-i18n.md) (the localization contract the page-side helpers honor: an API
message arrives already translated, a client-side one is a resource key, and pass-through lookup
serves both from one call site).
