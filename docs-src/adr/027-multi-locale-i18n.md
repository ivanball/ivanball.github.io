# ADR-027: Multi-Locale Internationalization (Supersedes ADR-011)

## Status
Accepted (2026-06-27, amended 2026-07-02, 2026-07-03, 2026-07-09, 2026-07-29, and 2026-09-15: the MudBlazor localization interceptor is replaced so no dependency assigns the current culture on a hybrid head; corrected 2026-08-01: the pseudo-locale CI gate is required on all three browser engines, and the hybrid applier sets only the thread defaults; revised 2026-10-01: four statements corrected to match the code; revised 2026-10-06: displayed times follow the viewer's clock except a conference schedule, which follows the event's own time zone (Decision 11), and client-synthesized HTTP failures localize by error code; revised 2026-10-07: when the caller supplies a localizer, a code-keyed client failure resolves from the framework's own `SharedResource` pair before the English fallback, and the stale "only coverage collection is chromium-only" note on the pseudo-locale gate is removed). Revised 2026-10-21: Decision 10 names the server-side account-email caller of `SupportedCultures.ResolveClosest`, the `Http.{status}` key count is corrected to eleven, and anchors are refreshed. Revised 2026-10-26: the pseudo-locale sentinel check is no longer retried (the test sets the culture cookie and waits for network idle), Decision 11 states that formatted times render empty rather than in UTC until the viewer's zone resolves, and anchors are refreshed. Revised 2026-10-28: anchors refreshed after the `ci.yml` and `Directory.Packages.props` line shifts. Revised 2026-11-23: Decision 8 states that the `ui-e2e` run step is skipped on a docs-only change, the MudBlazor key-mirror gap is recorded against the 9.14.0 pin, and anchors are refreshed. Revised 2026-11-28: Decision 5 states that the WASM bootstrap falls back to the browser languages when no culture cookie is set, matching the server render, and that the culture cookie is Secure on HTTPS. Revised 2026-12-06: Decision 9 names the malformed-response and file-too-large client failures among the code-keyed ones, Decision 8 states the `ui-e2e` floor of 145 expected tests per engine, and anchors are refreshed. Revised 2026-12-08: Decisions 1 and 8 state that a host widens the supported cultures through `Localization:SupportedCultures`, that Common's coverage gate covers the framework's own cultures, and that a culture a host adds is gated only once the host subclasses `AddedCultureTranslationTestsBase` (no consumer does yet), Decision 10 names the `sensitiveFileStagingFolderName` argument of `UseMauiDeviceCapabilities`, and anchors are refreshed. Revised 2026-12-18: Decision 6 states that the stored culture is applied only by sign-ins that finish on the login page (external and emailed-link sign-in do not apply it), Decision 8 names Helpdesk among the consumers that run the completeness gate, Decision 9 records the 21 MudBlazor keys the translation pair does not mirror, and the Related notes on ADR-015 and ADR-028 are corrected. **Supersedes [ADR-011](011-single-locale-i18n.md)** (single-locale by design).
Revised 2026-12-22 (MMCA.Common v1.350.0): every completed sign-in applies the stored culture, external and emailed-link sign-in included; see Revision (2026-12-22).

## Context
ADR-011 recorded single-locale (en-US) as a deliberate, *revisitable* non-goal and sketched what
re-introducing i18n would entail. That revisit has now happened: the framework adds first-class
internationalization so consumers can serve en-US and Spanish (`es`), with the structure to add more
locales later. ADR-011's own "if multi-locale is ever required" scope is the blueprint this ADR
implements; ADR-011 is now superseded, not deleted (the history matters).

The hard part is not translation files: it is making one culture decision flow consistently through a
Blazor `InteractiveAuto` app (SSR prerender → InteractiveServer circuit → InteractiveWebAssembly client)
*and* through the cross-origin REST services behind the Gateway, without a flash of the wrong language or
a prerender/hydration mismatch. The Result pattern (ADR-013) already gives every `Error` a stable
machine `Code`, which makes server-side error localization a keyed lookup rather than a rewrite.

## Decision

1. **Supported cultures are an explicit allowlist, `en-US` (default) + `es` unless the host widens
   it.** The framework translates `SupportedCultures.FrameworkCultures` (`en-US`, `es`); a host
   lists its own cultures under the `Localization:SupportedCultures` configuration key, which
   `SupportedCultures.Configure` applies at startup and validates (default required, no pseudo
   locale, no duplicates). Adding a locale is a configuration entry plus its translations, not new
   infrastructure.

2. **Strings are externalized to `.resx`, co-located with the type that uses them, looked up by
   `IStringLocalizer<T>`.** `AddLocalization()` is registered with **no `ResourcesPath`** so a type's
   resource base name is its full type name and the `.resx` lives next to it (`ChangePasswordCard.razor` ->
   `ChangePasswordCard.resx` / `ChangePasswordCard.es.resx` under
   `MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Auth/`; a `*.Resources.SharedResource`
   marker for cross-cutting chrome, which pages such as `Login.razor` inject instead of owning a pair). Keys
   are dotted and stable (`Nav.Home`, `Common.Button.Cancel`). Parameterized text uses **composite format
   keys** (`"Error loading {0}."`) consumed as `L["Common.Error.Load", entity]`: never string
   concatenation. The `.resx` compile to **satellite assemblies** that pack into the NuGet packages
   automatically (no `.csproj` change) and flow identically via `local.props` source mode.

3. **Backend user-facing error text is localized server-side at the HTTP edge, keyed by `Error.Code`.**
   `IErrorLocalizer` (`MMCA.Common.API/Localization`) maps an error's stable `Code` to a localized string
   against `CurrentUICulture`, falling back to the error's existing English `Message` when no resource key
   exists. It is applied at the single Result→ProblemDetails projection point
   (`ErrorHttpMapping.BuildErrorsExtension`, used by `ApiControllerBase.HandleFailure` and
   `UnhandledResultFailureFilter`). **Domain, handler, and `Result` signatures do not change**: they stay
   culture-agnostic; only the edge speaks a culture. Modules register their own resource sources
   (`ErrorResourceSource`) additively; Common registers its own in `AddAPI`. FluentValidation rules carry
   stable `.WithErrorCode("<Area>.<Field>.<Rule>")` codes so validation errors localize through the same
   mechanism.

4. **Only the human-facing `message` is localized; every machine field crosses the wire verbatim.**
   `ErrorHttpMapping.BuildErrorsExtension` localizes `Message` by the stable `Code` and leaves
   `Code`, `Type`, `Source` and `Target` untranslated
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ErrorHttpMapping.cs:65-74`,
   localization at `:69`), and `ProblemDetailsResultReader` reads those machine fields back on the
   client (`MMCA.Common/Source/Core/MMCA.Common.Shared/Http/ProblemDetailsResultReader.cs:373-385`).
   Updated 2026-08-27: the client no longer branches on the ProblemDetails `title` at all. The
   removed `ServiceExceptionHelper` matched three fixed English title strings, which coupled the
   client to wording that could never be translated without breaking it; the reader matches the
   structured `errors` array instead, so the only reason `title` stayed English is gone
   ([ADR-013](013-result-pattern.md)).

5. **One culture cookie is the single source of truth across SSR + Server + WASM.** UI hosts run
   `UseRequestLocalization([en-US, es])` with a `CookieRequestCultureProvider` so SSR prerender renders in
   the right culture; a `/culture/set` endpoint writes the standard ASP.NET culture cookie and forces a
   full reload; the WASM client reads the same cookie on startup (`MmcaCultureBootstrap.SetBrowserCultureAsync`) and,
   when no cookie is set, the browser languages (`navigator.languages`, matched to the supported list by the
   server rules: the culture itself or a parent culture, at most three), then sets
   `CultureInfo.DefaultThreadCurrent[UI]Culture` before `RunAsync()`, so prerender and hydration agree even
   for a first visit that the server rendered from `Accept-Language`. The cookie is `Secure` outside
   Development and on any HTTPS request.
   The UI forwards the active culture to the API as `Accept-Language` (`CultureDelegatingHandler` on the
   `"APIClient"`), because the cross-origin Gateway does not carry the cookie to the services: that header
   is what makes backend errors come back localized. **This decision covers Blazor Web heads only**; a MAUI
   Blazor Hybrid head has no request pipeline for any of it to run in, which is Decision 10.

6. **A user's chosen culture is persisted to the Identity profile (`User.PreferredCulture`).** The DB value
   is the cross-device source of truth; the cookie is the runtime channel. Every completed sign-in
   (password, passkey, external provider or emailed link) leaves its page through one internal service,
   `PostSignInNavigator`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/Completion/PostSignInNavigator.cs:20`),
   which applies the stored culture before it lands the user on the page's own destination: on a web
   head it sets the cookie when the stored culture differs from the current one. A preference read that
   fails counts as no preference, because the tokens are already stored by then. An authenticated switch
   persists to both DB and cookie; anonymous users get the cookie only.

7. **Display formatting is culture-aware; machine boundaries stay invariant.** UI rendering of dates /
   numbers uses `CurrentCulture`. `InvariantCulture` is retained where the string is a machine contract
   (JWT timestamps, EF/grid filter parsing, URL/query state, claims, value-object canonical strings).
   Hygiene against accidental culture-less formatting is **enforced as a build gate** (since 2026-06-29):
   the Meziantou analyzer `MA0076` (implicit culture-sensitive `ToString` in interpolation) is set to
   `error` severity in `.editorconfig`, so a culture-less interpolation fails the build and must declare an
   explicit `IFormatProvider` (`CultureInfo.InvariantCulture` at machine boundaries, `CurrentCulture` for
   UI display). This closes the prior "advisory only" follow-up.

8. **Translation completeness is a fitness gate (ADR-015).** `ResourceTranslationsAreComplete`
   (`MMCA.Common.Testing.Architecture`) fails the build if any base `.resx` under `Source/` lacks a
   complete, non-empty sibling for a required culture, so a new English string cannot ship without its
   translation. Common runs it as `LocalizationResourceTests` against
   `SupportedCultures.FrameworkCultures` minus the default, with a floor of three base resources so a
   wrong scan root cannot pass having checked nothing. Coverage is **verified, not assumed**, closing the
   prior "no missing-key/translation-coverage gate" follow-up. The rule is opt-in and repo-agnostic (it
   takes the required-culture list), and ADC, Store and Helpdesk each run the same gate over their own
   `.resx`.

   **Locale-addition governance.** Adding a locale is a bounded, gated process, owned by the host:
   (a) add the culture to the host's `Localization:SupportedCultures` list; (b) supply its translations,
   the framework's error codes through `AddErrorResources<TResource>` and the framework UI strings
   through `AddUiResourceTranslations<TFrameworkResource, TTranslations>`, plus a `.<culture>.resx`
   sibling for every base `.resx` of the host's own; (c) subclass `AddedCultureTranslationTestsBase`
   in the host's architecture tests, listing in `FrameworkResourceTranslations` each framework
   resource anchor the host renders against the host types that translate it; that subclass then
   fails the build until every listed framework resource and every host resource is translated for
   each culture whose language the framework does not ship. The framework check covers only the
   anchors the subclass lists: nothing discovers which framework resources a host renders. The base
   is opt-in and no consumer subclasses it today; the existing completeness gates
   of ADC, Store and Helpdesk hard-code `RequiredCultures => ["es"]` and do not read `Localization:SupportedCultures`, so a host
   that widens its list without writing the subclass gets no build gate for the added culture.
   English is the runtime fallback. No other infrastructure change is needed: `UseRequestLocalization`, the culture
   switcher, and the Identity `User.PreferredCulture` guard all read `SupportedCultures.All`, so they
   cannot drift from the allowlist.

   **Development-only pseudo-localization.** A Windows-standard pseudo-locale, `qps-Ploc`
   (`SupportedCultures.PseudoLocale`), is available as a developer diagnostic and is deliberately kept out of
   `SupportedCultures.All`: `Validate` rejects it in a configured culture list, so it never becomes a
   supported culture that a translation gate could demand a `.qps-Ploc.resx` sibling for. It is offered only
   when the host runs in Development: `UseCommonRequestLocalization` adds it to the request-localization
   allowlist under `IsDevelopment()`, and `MapCultureEndpoint` honors it from the culture switcher only under
   the same guard. When it is the active UI culture, a `PseudoStringLocalizerFactory` decorator (registered
   unconditionally, inert under every other culture) runtime-transforms every resolved resource string
   (accents, padding, and a bracket sentinel) so that hard-coded strings, truncation, and string
   concatenation become visible without translating anything. Outside Development it is never offered and the
   decorator stays inert, so it is a build-and-test aid, not a production culture.

   **The pseudo pass is also a required CI gate (since 2026-07-03).** The backend-less gallery host
   (test-only, never packaged) enables `qps-Ploc` unconditionally, and `PseudoLocalizationE2ETests`
   renders `/login`, `/register`, `/forgot-password`, `/reset-password`, and `/components` under it
   (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.E2E.Tests/PseudoLocalizationE2ETests.cs:33`),
   asserting (a) the bracket sentinel appears (every displayed string made the resource round-trip)
   and (b) the page does not overflow horizontally under the ~40% expansion (the layout-tolerance
   criterion). The sentinel check runs once, not in a retry loop: the test sets the ASP.NET culture
   cookie to `qps-Ploc` so the interactive Server circuit renders under it as well as the prerender,
   then waits for network idle before reading the page (`:49-63`), because a reload-and-retry only
   repeats the race between the two renders (`:36-43`). The gate is **required on
   all three browser engines**, not just one: `ui-e2e` is a `chromium, firefox, webkit` matrix whose
   legs are each a required merge check (`MMCA.Common/.github/workflows/ci.yml:368`, the matrix at
   `:377`, the required-gate comment at `:378-380`), and the run step executes the whole E2E
   project on every leg with no per-class or per-browser filter (`:523-531`, the `dotnet test`
   command at `:531`). That command passes `--minimum-expected-tests 145`, a floor about 5 percent
   under the measured per-engine total, so a discovery fault that runs a fraction of the gallery
   fails the leg instead of passing on one test (`:528-531`). The run step is gated on a
   code change (`:524`), so a docs-only PR skips it while each leg's check still reports. A leak-guard
   test asserts the sentinel is absent under `en-US` (`PseudoLocalizationE2ETests.cs:71-72`).
   Production hosts are unchanged: they keep
   `qps-Ploc` Development-only.

9. **User-visible literals are kept out of markup and code-behind by a second fitness gate, and
   composed sentences are banned.** `LocalizedTextConventionTestsBase`
   (`MMCA.Common.Testing.Architecture`, subclassed by every repo) scans `Source/**/*.razor{,.cs}` and
   fails the build on hard-coded snackbar messages, page `Title` properties, literal `<PageTitle>`
   markup, literal breadcrumb labels, and `NavItem` rows that carry no `TitleResource`; deliberate
   literals (brand names) are exempted per line with an `i18n: allow` marker. Snackbar text uses
   **whole-sentence keys in the page's own resource pair** (`Snackbar.Created` = "Event created
   successfully." / "Evento creado correctamente."). The framework deliberately offers no
   `Success(entity, action)` helper that composes a sentence from an entity noun and a verb:
   fragment composition cannot translate, because Spanish agreement makes the verb depend on the
   noun ("Evento creado" against "Sesion creada"), so one shared template cannot serve both nouns.
   The shared `Common.Error.Load/Save/Delete` templates take the entity noun alone and never append
   raw `ex.Message`, which is neither localizable nor safe to surface
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/ErrorMessages.cs:49-65`).

   **Carve-out (2026-07-09, narrowed 2026-08-27): a server message is shown verbatim, and the
   channel that carries it is now the `Result`.** The rule the carve-out exists for is unchanged:
   text the API produced is curated domain wording already localized server-side to the request
   culture (Decision 3, carried by the Decision 5 `Accept-Language` forwarding), so showing it
   verbatim gives the user the actual business rule ("This action is only available while the event
   is live.") instead of a generic failure toast, while raw exception text stays suppressed.

   What changed is where that text arrives. UI HTTP services no longer throw for a server answer,
   so the wording reaches the page inside a failed `Result` and is rendered by
   `ResultUiExtensions.LocalizedErrorMessage` / `NotifyOnFailure` / `OnFailureSetError`, or by the
   shared `ErrorSummary` component, each resolving every message as a resource key **with
   pass-through** so an already-translated server message renders as-is and a client-side message
   that happens to be a key gets translated
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/ResultUiExtensions.cs:23-34`, the
   pass-through lookup at `:423-432`). The one exception is a failure the client synthesized itself,
   with no server-phrased message to pass through (a bodiless HTTP status, a transport failure, a
   client timeout, a 2xx body that could not be deserialized, a downloaded file over the caller's
   size cap):
   `LocalizeError` looks that up by its error **code** instead (`Http.{status}`, then the generic
   `Http.Status` format, `Http.TransportFailure`, `Http.Timeout`, `Http.MalformedResponse`,
   `Http.FileTooLarge`). When the caller
   supplies a localizer, each code lookup tries that localizer, then the framework's own
   `SharedResource` pair for the current UI culture (`:389-408`, the `ResourceManager` at `:85`), and
   falls back to the English message only when neither holds the key (`:362-385`, the code branches
   at `:372-382`). The localizer parameter is optional and defaults to `null`, and with no localizer
   `LocalizeError` returns the error's English `Message` at once, without consulting `SharedResource`
   (`:364-367`). A transport, timeout or file-too-large failure
   is re-keyed only when its message is the client's own English sentence, so a caller that reuses
   one of those codes with a message of its own keeps that message; a malformed 2xx body is re-keyed
   whatever its message, because that message is raw serializer text (`:410-421`).
   `ErrorMessages.LoadError` / `SaveError` / `DeleteError` cover the narrow
   remainder, and the type says so: they are for the exceptions a page can still raise on its own
   behalf (a JS-interop failure, a mapping bug, a callback the page supplied), never for a server
   answer (`.../MMCA.Common.UI/Pages/Common/ErrorMessages.cs:14-22`). Every one of them renders the
   localized template for its entity noun; the exception's own `Message` reaches the resource as a
   second format argument that the shipped templates deliberately ignore, because raw exception text
   is neither localizable nor safe to surface (`:49-65`).

   `NavItem` carries a required `TitleResource` type in positional slot 4
   (`.../MMCA.Common.UI/Common/NavItem.cs:20`): the shared `NavMenu` treats `Title` and `Group` as
   resource keys resolved against it per circuit at render time, so module nav menus follow the
   active culture, and a key the resource type does not declare renders as the raw string rather
   than as a blank entry (`:13-18`). MudBlazor's own component chrome localizes through
   `ResxMudLocalizer` over the `MudTranslations` resource pair (MudBlazor's own `LanguageResource`
   keys as of v9.6.0, en + es, `.../MMCA.Common.UI/Resources/MudTranslations.cs:7-8`), registered in `AddUIShared` and covered by the same completeness gate.
   The pinned MudBlazor 9.15.0 (`MMCA.Common/Directory.Packages.props:275`) declares 21 keys the pair
   does not mirror, and those render MudBlazor's built-in English under `es`; the gate compares the
   pair's own siblings, so it does not report them.

10. **Applying a culture is host-specific, behind `ICultureApplier`; a hybrid head switches in process
    (amended 2026-07-29).** Decisions 5 and 6 are written around a request pipeline: a cookie, request
    localization, an SSR re-render. A MAUI Blazor Hybrid head has none of them. Its `BlazorWebView`
    serves the app off a local scheme and every path is resolved by the Blazor `Router`, so the shared
    culture switcher's navigation to `/culture/set` matched no page and rendered the **not-found page**:
    the switcher was inert on Android, and the login path (which routes through the same endpoint to
    apply a stored `User.PreferredCulture`) dropped the user on that page right after a successful
    sign-in. Nothing on a hybrid head reads a culture cookie, so writing one could not have helped.

    The mechanism is therefore an extension point, not a hard-coded URL. `ICultureApplier`
    (`MMCA.Common.UI`) is what the switcher and the login page call; `AddUIShared` `TryAdd`s the web
    implementation (`EndpointCultureApplier`, the Decision 5 endpoint round trip, unchanged), and
    `MMCA.Common.UI.Maui` registers `MauiCultureApplier` after it. The hybrid applier persists the
    choice to device preferences, sets `CultureInfo.DefaultThreadCurrent[UI]Culture` and
    **deliberately nothing else** (never the calling thread's `CurrentCulture`/`CurrentUICulture`:
    those setters write to an `AsyncLocal` that flows with the `ExecutionContext` and is restored
    ahead of the thread defaults every time that context is re-entered, so assigning one at startup
    would pin the app to its launch language and a later switch would never take), then force-loads
    the return path: resource strings resolve from `CurrentUICulture` at render time and Blazor has
    no API to re-render a whole tree in place, so re-booting the Blazor app inside the WebView (the
    .NET process, and the culture, survive) is what makes the switch visible. `MauiCultureInitializer`
    (an `IMauiInitializeService`, so it runs inside `MauiAppBuilder.Build()` before any window exists)
    restores the persisted culture at startup through that same thread-defaults-only path, the hybrid
    counterpart to the WASM `MmcaCultureBootstrap`. Both are wired by
    `UseMauiDeviceCapabilities(sensitiveFileStagingFolderName)` so no head can be left half-configured, with `UseMauiCulture()`
    separately callable.

    **The thread-defaults-only rule binds the dependencies too (amended 2026-09-15).** The rule
    above only holds if NO code on the render path assigns `CurrentCulture`/`CurrentUICulture`, and
    MudBlazor 9.7+ does: its `DefaultLocalizationInterceptor` reads the built-in English strings by
    assigning `CurrentUICulture` to the invariant culture and then assigning the previous value back
    (so it never probes for a `MudBlazor.resources` satellite under a non-English culture). The
    restore is itself an `AsyncLocal` write, so the calling thread leaves that read carrying an
    explicit culture. On a hybrid head the renderer dispatches on the process's main thread, which
    nothing ever resets, and the first MudBlazor chrome string a page rendered (a pager label, the
    notification badge, a dialog close button) pinned the app to its launch language: the applier set
    the defaults to `es`, the WebView reloaded, and every render still resolved `en-US`. Anonymous
    landing pages render almost no MudBlazor chrome while signed-in pages do, which is why it surfaced
    as "switching works signed out but not signed in"; a web head never sees it because request
    localization sets the culture per request and a browser reload discards the WASM runtime.
    `AddUIShared` therefore replaces the interceptor with `InvariantMudLocalizationInterceptor`
    (`MudBlazor.Services.AddLocalizationInterceptor`, replace semantics, so registration order against
    `AddMudServices` does not matter): the same resolution order as the default (an English UI culture
    or no `MudLocalizer` reads the built-ins; any other culture asks `ResxMudLocalizer` and falls back
    to the built-in string), with the built-ins read through a `ResourceManager` under an explicit
    invariant culture, which is what the swap was for, without any culture assignment. A canary test
    (`InvariantMudLocalizationInterceptorTests`) asserts that MudBlazor's default still writes the
    `AsyncLocal`, so the replacement is retired the day upstream stops. The general rule for the
    hybrid head: audit every dependency on the render path for `set_CurrentUICulture` /
    `set_CurrentCulture` (the shipped assemblies name the setter in their string heap, so a grep of
    the trimmed output finds callers) before trusting a culture switch to land.

    Precedence mirrors the web deliberately: the persisted choice (the cookie's analogue), then the
    device locale (`Accept-Language`'s analogue), then `SupportedCultures.Default`. Matching a device
    locale needs the same language fallback request localization does, so
    `SupportedCultures.ResolveClosest` supplies it for the hybrid head (`es-MX` resolves to `es`), and it
    never returns the pseudo locale
    (`MMCA.Common/Source/Core/MMCA.Common.Shared/Globalization/SupportedCultures.cs:149`, called from
    `.../MMCA.Common.UI.Maui/Globalization/MauiCultureStore.cs:43`); web heads keep the parent-culture
    matching of ASP.NET request localization (`UseCommonRequestLocalization`,
    `.../MMCA.Common.API/Startup/WebApplicationExtensions.cs:53-73`). The other callers are
    server-side. The account emails resolve a recipient's stored preference through it and run the
    composition under that `CurrentUICulture`, restoring the previous culture afterwards
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/Emails/UserEmailResources.cs:34`,
    restored at `:43`). Registration stores the request's UI culture, resolved through it, as a new
    account's preference when the user implements `IUserPreferences` and has none, skipping the
    pseudo-locale and storing nothing for the default
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Registration.cs:61`,
    the seeding at `:126-134`, resolved at `:151`), so the confirmation email, composed later outside the request, speaks the
    language the account registered in. The active culture still reaches the services as `Accept-Language`: the
    hybrid head already shares `CultureDelegatingHandler` through `AddUIShared`, so once
    `CurrentUICulture` is right, localized backend errors follow with no extra wiring.

11. **Displayed times follow the viewer's clock, except a schedule, which follows the event's own
    zone (added 2026-10-06).** Instants are stored and serialized in UTC. `MMCA.Common.UI` renders
    them on the viewer's clock through `ViewerTimeZone`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Culture/ViewerTimeZone.cs:23`, registered
    by `AddUIShared` at `.../MMCA.Common.UI/DependencyInjection.cs:256`): it reads the browser's IANA
    zone once per scope through JS interop and resolves it with `TimeZoneInfo` (`:55-91`, `:122-125`).
    Until the zone resolves (SSR prerender, the first interactive render, a host without JS),
    `ToViewerTime` converts to UTC (`:37`, `:101`) but `Format` renders an empty placeholder rather
    than a UTC time, so a prerendered UTC time never paints only to jump after hydration
    (`:112-113`). A UTC time is displayed only when resolution completes without a usable zone (the
    browser answers with a `JSException`, or a missing id or one the runtime does not know,
    `:82-86`, `:122-125`). The server's own zone is never used, because on Blazor Server and during
    prerender `DateTime.ToLocalTime` is the server's clock (`:16-17`). Formatting uses
    `CurrentCulture` (`:112-113`), so Decision 7 still governs the shape of the string. Common's own
    pages use it (notifications, sessions), and so do Store's (`ReviewList`, `ProductReviewsPanel`,
    `OrderSummaryPanel`, for example
    `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Orders/OrderSummaryPanel.razor.cs:26`)
    and ADC's non-schedule pages (points, check-ins, user administration). Helpdesk source references
    no `ViewerTimeZone` of its own; the Common pages it hosts carry the rule.

    A conference schedule is the one place-bound fact: a session starts at 10:00 in the venue's zone
    for everyone, wherever they read it. MMCA.ADC therefore shows schedule times in the event's own
    IANA zone. Session times are wall-clock local to that zone in the DTOs, never UTC
    (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Services/HappeningNow/SessionReminderPlanner.cs:32-39`,
    which converts them to instants only to schedule reminders); the live window is computed from the
    event's zone (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/CurrentEventSelector.cs:67-87`,
    zone lookup at `:85`), and the UI carries that zone in `LiveEventContext`
    (`.../MMCA.ADC.Engagement.UI/Services/SessionLive/LiveEventContext.cs:13-31`), whose
    `ToEventLocal` puts the current instant on the event's clock to compare with the schedule. The rule:
    a schedule is shown in the event zone; everything else is viewer-relative.

## Rationale
- **Keying error localization on the existing `Error.Code` is the cheapest correct extension point.** The codes are
  already stable and already cross the wire; localizing at the edge keeps the Result pattern pure and means
  an untranslated code degrades gracefully to its English message instead of throwing.
- **A single cookie avoids the InteractiveAuto split-brain.** SSR and WASM run in different runtimes; the
  only state both can read before first paint is a non-HttpOnly cookie, so it is the source of truth.
- **Co-located `.resx` with no `ResourcesPath`** makes the resource base name predictable (the full type
  name) and packs cleanly through the lockstep NuGet pipeline (ADR-016) without per-project MSBuild tweaks.
- **A shared component may not assume a shared host.** The switcher looked correct and worked in every
  web head, which is exactly why the hybrid gap survived: the mechanism was a string literal in a
  component, so nothing in the type system or the tests could notice that one head does not serve that
  URL. Putting the mechanism behind an interface the head supplies makes the difference explicit, the
  same argument ADR-042 makes for device capabilities.

## Trade-offs
- **Every view and every user-facing message is touched**: a large, mostly mechanical sweep, accepted as
  the cost ADR-011 always named.
- **WASM Spanish formatting needs ICU globalization data** (not `InvariantGlobalization`), a payload cost
  on the client bundle.
- **Mixed-language responses are possible during rollout**: an untranslated code falls back to English by
  design, so coverage is incremental rather than all-or-nothing within a release.
- **A hybrid culture switch costs a WebView reload** (Decision 10), where a web head costs an HTTP round
  trip. It re-boots the Blazor app rather than re-rendering in place, so client-side page state is lost,
  accepted because switching language is rare and deliberate. The reload cannot be exercised by the
  bUnit or E2E tiers (neither runs a `BlazorWebView`), so the coverage here is the delegation and the
  resolution order; the reload itself is verified on a device.
- **MudBlazor's own built-in component text** may need a `MudLocalizer` for full coverage; tracked as a
  follow-up rather than blocking. **Closed 2026-07-03:** `ResxMudLocalizer` + the `MudTranslations`
  resource pair now localize the MudBlazor chrome (Decision 9); unknown keys still fall back to
  MudBlazor's built-in English, and `en-US` deliberately keeps the built-ins.

## Revision (2026-10-01)
No decision or rationale changed; four statements were corrected to match the code and several
citations were refreshed. Decision 2: the composite-key example now matches the shipped
`Common.Error.Load` value `"Error loading {0}."` (`.../MMCA.Common.UI/Resources/SharedResource.resx:82-83`),
which takes the entity noun alone as Decision 9 states, and the example key is `Common.Button.Cancel`
(`:268`) because no `Common.Button.Save` key exists. Decision 8: the pseudo-locale gate scans five pages,
not three (`PseudoLocalizationE2ETests.cs:31`), and retries the sentinel check (`:40`). Decision 9: the
`MudTranslations` pair mirrors MudBlazor `LanguageResource` keys as of v9.6.0 (`MudTranslations.cs:7-8`)
while the pin is 9.11.0 (`MMCA.Common/Directory.Packages.props:180`), so it is no longer described as
covering every key of the pinned version. Decision 10: `SupportedCultures.ResolveClosest` is called only by
the hybrid head (`MauiCultureStore.cs:43`); web heads use request localization's own parent-culture
fallback (`WebApplicationExtensions.cs:73-93`). Refreshed anchors: `ProblemDetailsResultReader.cs:344-356`
(was 342-354), `ResultUiExtensions.cs:329-338` (was 325-334), `NavItem.cs:20` and `:13-18` (were 16 and 9-14).

## Revision (2026-10-06)
- Decision 11 added: displayed instants follow the viewer's clock (`ViewerTimeZone`, UTC fallback
  during prerender, the server zone never used), while an ADC conference schedule follows the event's
  own IANA zone; Store and ADC non-schedule pages use the viewer clock, Helpdesk inherits it from the
  Common pages.
- Decision 9: client-synthesized failures (a bodiless HTTP status, a transport failure, a timeout)
  localize by error code (`Http.{status}`, `Http.Status`, `Http.TransportFailure`, `Http.Timeout`)
  before the message pass-through; the earlier text described pass-through only.
- Decision 2: the co-location example is now `ChangePasswordCard.razor` with its `.resx` pair; no
  `Login.resx` exists (`Login.razor:22` injects `IStringLocalizer<SharedResource>`).
- A stray closing code fence at the end of the file was removed.
- Anchors re-verified against current source: `ErrorHttpMapping.cs:62-70` / `:66` (were 61-69 / 65),
  `ProblemDetailsResultReader.cs:373-385` (the 2026-10-01 `:344-356` is stale), `ResultUiExtensions.cs:19-29`
  and `:376-385` (the 2026-10-01 `:329-338` is stale); the MudBlazor 9.11.0 pin recorded above now sits
  at `MMCA.Common/Directory.Packages.props:176`.

## Revision (2026-10-07)
Re-verified against current source. No decision or rationale changed; Decision 9 now states the
shared-resource fallback for code-keyed failures, and one Decision 8 parenthetical is removed.

1. Decision 9: when the caller supplies a localizer, a client-synthesized failure's code is looked
   up in that localizer, then in the framework `SharedResource` pair for the current UI culture, and
   only then falls back to the English message
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/ResultUiExtensions.cs:377-396`, the
   `ResourceManager` at `:84`); with no localizer (the parameter defaults to `null`) the English
   message is returned at once and `SharedResource` is not consulted (`:352-355`). The keys ship in
   both cultures: `Http.Status` (`.../MMCA.Common.UI/Resources/SharedResource.resx:799`), the twelve
   `Http.{status}` keys (`:802-832`), `Http.TransportFailure` (`:835`) and `Http.Timeout` (`:838`),
   at the same lines in `SharedResource.es.resx`. A transport or timeout failure is re-keyed only when its message is the
   executor's own English sentence (`ResultUiExtensions.cs:400-405`).
2. Decision 8: the `ui-e2e` job has no coverage step on any leg, and its run step is identical on
   every leg apart from `E2E_BROWSER` (`MMCA.Common/.github/workflows/ci.yml:287-292`), so the
   "only coverage collection is chromium-only" parenthetical is removed.
3. Anchors re-verified against current source: `ResultUiExtensions.cs:23-33` (the Localization
   remarks) and `:407-416` (the pass-through `Localize` helper), replacing the 2026-10-06 `:19-29`
   and `:376-385`; `LocalizeError` at `:350-373` with its code branches at `:360-370` (were
   `:339-365` and `:346-362`).

## Revision (2026-10-21)
Re-verified against current source. No decision or rationale changed; Decision 10 now names the
second caller of `SupportedCultures.ResolveClosest`, and one count recorded on 2026-10-07 is corrected.

1. Decision 10: besides the hybrid head (`MauiCultureStore.cs:43`), the account emails call
   `SupportedCultures.ResolveClosest` on the server to run their composition in the recipient's
   stored culture
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/Emails/UserEmailResources.cs:34`, previous
   culture restored at `:43`), so the 2026-10-01 statement that only the hybrid head calls it no
   longer holds. No caller exists in ADC, Store or Helpdesk source.
2. Decision 9: the framework `SharedResource` pair carries eleven `Http.{status}` keys (400, 401,
   403, 404, 408, 409, 429, 500, 502, 503, 504), not the twelve recorded on 2026-10-07.
3. Anchors re-verified against current source: `ViewerTimeZone` registration at
   `.../MMCA.Common.UI/DependencyInjection.cs:198` (was `:190`); `Http.Status`
   (`.../MMCA.Common.UI/Resources/SharedResource.resx:796`), the `Http.{status}` keys (`:799-829`),
   `Http.TransportFailure` (`:832`) and `Http.Timeout` (`:835`), at the same lines in
   `SharedResource.es.resx` (the 2026-10-07 `:799`, `:802-832`, `:835`, `:838` are stale);
   `Common.Error.Load` at `SharedResource.resx:79-80` and `Common.Button.Cancel` at `:265-266` (the
   2026-10-01 `:82-83` and `:268` are stale); the MudBlazor 9.11.0 pin at
   `MMCA.Common/Directory.Packages.props:183` (the 2026-10-01 `:180` and 2026-10-06 `:176` are
   stale).

## Revision (2026-10-26)
Re-verified against current source. No decision or rationale changed; Decision 8 no longer
describes a sentinel retry, and Decision 11 now states what a viewer sees before the zone resolves.

1. Decision 8: the pseudo-locale sentinel check is not retried. The test sets the ASP.NET culture
   cookie to `qps-Ploc` and waits for network idle before one assertion
   (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.E2E.Tests/PseudoLocalizationE2ETests.cs:49-63`),
   because the circuit opened on `/_blazor` carries no query string and a reload only repeats the
   race (`:36-43`). The retry recorded in Decision 8 and in the 2026-10-01 revision no longer exists.
2. Decision 11: before the zone resolves, `ViewerTimeZone.Format` returns an empty placeholder, not
   a UTC time (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Culture/ViewerTimeZone.cs:118-119`);
   `ToViewerTime` still converts to UTC then (`:36`, `:106`). UTC is displayed only when resolution
   completes without a usable zone (`:81-88`, `:128-131`).
3. Anchors re-verified against current source: `PseudoLocalizationE2ETests.cs:33` (the five scanned
   paths) and `:71-72` (the leak guard), replacing `:31`; the `ui-e2e` matrix at
   `MMCA.Common/.github/workflows/ci.yml:232` and its run step at `:344-345` (the 2026-10-07
   `:287-292` is stale); `ResultUiExtensions.cs` `LocalizeError` at `:316-339`, its code branches at
   `:326-336`, the null-localizer return at `:318-321`, the code lookups at `:343-362`, the re-key
   rule at `:364-371` and the pass-through `Localize` at `:373-382` (the 2026-10-07 `:350-373`,
   `:360-370`, `:352-355`, `:377-396`, `:400-405` and `:407-416` are stale; `:23-33` and `:84` still
   hold); `UseCommonRequestLocalization` at `WebApplicationExtensions.cs:74-94` (pseudo locale under
   `IsDevelopment()` at `:81-84`); `ViewerTimeZone.cs:22` (class), `:54-90` (`EnsureResolvedAsync`),
   `:128-131` (`ResolveZone`), `:36` (UTC default), `:15-16` (server-zone remark) and `:118-119`
   (`Format`), replacing `:18`, `:49-87`, `:122-125`, `:32`, `:13-16` and `:112-113`.

## Revision (2026-10-28)
Re-verified against current source. No decision or rationale changed; the Decision 8 statement that
the `ui-e2e` run step executes the whole E2E project on every leg with no per-class or per-browser
filter still holds, and only its anchors moved.

1. Anchors re-verified against current source: the `ui-e2e` matrix still at
   `MMCA.Common/.github/workflows/ci.yml:232`; its run step at `:372-377`, with `E2E_BROWSER` taken
   from the matrix at `:376` and the `dotnet test` command at `:377` passing only
   `--minimum-expected-tests 1` (the 2026-10-26 `:344-345` is stale); the MudBlazor 9.11.0 pin at
   `MMCA.Common/Directory.Packages.props:239` (the 2026-10-21 `:183` is stale).

## Revision (2026-10-31)
Decision 10 gains a third caller of `SupportedCultures.ResolveClosest`; no decision or rationale
changed.

1. Decision 10: registration now seeds a new account's `PreferredCulture` from the request's UI
   culture (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs:286`,
   resolved at `:535`). Store had done this in its own `CreateUser` override while ADC did not, so
   an ADC account registered from the Spanish UI received its confirmation email in English (drift
   analysis 2026-10-31, D1). The 2026-10-21 statement that no caller exists in ADC, Store or
   Helpdesk source was true on that date and is left as written.

## Revision (2026-11-23)
Re-verified against current source. No decision or rationale changed; Decision 8 now states that
the `ui-e2e` run step is skipped on a docs-only change, and the anchors moved.

1. Decision 8: the `ui-e2e` run step carries `if: needs.changes.outputs.code == 'true'`
   (`MMCA.Common/.github/workflows/ci.yml:485`), so a change with no code skips the E2E run on
   every leg while the leg itself still reports. When it runs, it still executes the whole E2E
   project with no per-class or per-browser filter, passing only `--minimum-expected-tests 1`
   (`:489`).
2. Decision 9: the `MudTranslations` pair still mirrors MudBlazor `LanguageResource` keys as of
   v9.6.0 (`.../MMCA.Common.UI/Resources/MudTranslations.cs:7-8`), while the MudBlazor pin is now
   9.14.0 (`MMCA.Common/Directory.Packages.props:313`), so the gap between the mirrored keys and the
   pinned version is wider than the 9.11.0 recorded on 2026-10-28.
3. Anchors re-verified against current source: `ErrorHttpMapping.cs:65-74` with the localizer
   call at `:69` (`Code` at `:68`, `Type`, `Source` and `Target` at `:70-72`), replacing the
   2026-10-06 `:62-70` and `:66`; the `ui-e2e` job at `ci.yml:331`, its matrix at `:340`, the
   required-gate comment at `:341-343`, the run step at `:484-489` with `E2E_BROWSER` at `:488` and
   `dotnet test` at `:489` (the 2026-10-28 `:232`, `:372-377`, `:376` and `:377` are stale);
   `Http.Status` at `.../MMCA.Common.UI/Resources/SharedResource.resx:844`, the eleven
   `Http.{status}` keys at `:847-877`, `Http.TransportFailure` at `:880` and `Http.Timeout` at
   `:883`, at the same lines in `SharedResource.es.resx` (the 2026-10-21 `:796`, `:799-829`, `:832`
   and `:835` are stale); `Common.Error.Load` at `SharedResource.resx:82-83` and
   `Common.Button.Cancel` at `:271-272` (the 2026-10-21 `:79-80` and `:265-266` are stale);
   registration's culture seeding called at `AuthenticationServiceBase.cs:342`, the
   `SeedRegistrationCulture` method at `:768-776`, and `RequestCulture` at `:785-795` skipping the
   pseudo-locale at `:788`, calling `SupportedCultures.ResolveClosest` at `:793` and storing
   nothing for the default at `:794` (the 2026-10-31 `:286` and `:535` are stale);
   `ViewerTimeZone` registered by `AddUIShared` at `.../MMCA.Common.UI/DependencyInjection.cs:229`
   (the 2026-10-21 `:198` is stale; every `ViewerTimeZone.cs` anchor still holds); Store's
   `OrderSummaryPanel.razor.cs:26` (was `:24`).

## Revision (2026-12-06)
Re-verified against current source. No decision or rationale changed; Decision 9 now names two more
code-keyed client failures, Decision 8 states the `ui-e2e` test-count floor, and the anchors moved.

1. Decision 9: the code-keyed client failures also cover a 2xx body that could not be deserialized
   (`Http.MalformedResponse`,
   `MMCA.Common/Source/Core/MMCA.Common.Shared/Http/ProblemDetailsResultReader.cs:329-331`) and a
   downloaded file over the caller's size cap (`Http.FileTooLarge`,
   `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/ApiFileFetcher.cs:39-41`, raised at
   `:188`), keyed in `MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/ResultUiExtensions.cs:418-419`.
   A 2xx with an empty body, or one that deserializes to null (`Http.EmptyResponse`,
   `ProblemDetailsResultReader.cs:309-326`), is not code-keyed: it falls through to the pass-through
   lookup (`ResultUiExtensions.cs:384`) and renders its English message. A
   file-too-large failure is re-keyed only when its message is the client's own English sentence,
   like a transport or timeout failure, while a malformed body is re-keyed whatever its message,
   because the reader puts raw serializer text there (`:410-421`). Both keys ship in both cultures
   (`.../MMCA.Common.UI/Resources/SharedResource.resx:898` and `:901`, at the same lines in
   `SharedResource.es.resx`).
2. Decision 8: the `ui-e2e` run step passes `--minimum-expected-tests 145`, about 5 percent under
   the measured per-engine total, not the `--minimum-expected-tests 1` recorded on 2026-10-28 and
   2026-11-23 (`MMCA.Common/.github/workflows/ci.yml:516-519`).
3. Anchors re-verified against current source: the `ui-e2e` job at `ci.yml:356`, its matrix at
   `:364-365`, the required-gate comment at `:366-368`, the run step at `:511-519` with its `if` at
   `:512`, `E2E_BROWSER` at `:515` and `dotnet test` at `:519` (the 2026-11-23 `:331`, `:340`,
   `:341-343`, `:484-489`, `:485`, `:488` and `:489` are stale); `ResultUiExtensions.cs` remarks at
   `:23-34`, the `ResourceManager` at `:85`, `LocalizeError` at `:362-385` with its null-localizer
   return at `:364-367` and code branches at `:372-382`, the code lookups at `:389-408`, the re-key
   rule at `:410-421` and the pass-through `Localize` at `:423-432` (the 2026-10-26 `:23-33`,
   `:84`, `:316-339`, `:318-321`, `:326-336`, `:343-362`, `:364-371` and `:373-382` are stale);
   `Http.Status` at `SharedResource.resx:856`, the eleven `Http.{status}` keys at `:859-889`,
   `Http.TransportFailure` at `:892` and `Http.Timeout` at `:895`, at the same lines in
   `SharedResource.es.resx` (the 2026-11-23 `:844`, `:847-877`, `:880` and `:883` are stale;
   `Common.Error.Load` at `:82-83` and `Common.Button.Cancel` at `:271-272` still hold); the
   MudBlazor 9.14.0 pin at `MMCA.Common/Directory.Packages.props:267` (the 2026-11-23 `:313` is
   stale; `MudTranslations.cs:7-8` still holds); `UseCommonRequestLocalization` at
   `.../MMCA.Common.API/Startup/WebApplicationExtensions.cs:53-73` with the pseudo locale under
   `IsDevelopment()` at `:60-63` (the 2026-10-26 `:74-94` and `:81-84` are stale); registration's
   culture seeding called at `AuthenticationServiceBase.cs:340`, `SeedRegistrationCulture` at
   `:776-784`, and `RequestCulture` at `:793-803` skipping the pseudo-locale at `:796`, calling
   `SupportedCultures.ResolveClosest` at `:801` and storing nothing for the default at `:802` (the
   2026-11-23 `:342`, `:768-776`, `:785-795`, `:788`, `:793` and `:794` are stale); `ViewerTimeZone`
   registered by `AddUIShared` at `.../MMCA.Common.UI/DependencyInjection.cs:245` (the 2026-11-23
   `:229` is stale); `ViewerTimeZone.cs:23` (class), `:37` (UTC default), `:55-91`
   (`EnsureResolvedAsync`), `:82-86` (the `JSException` catch), `:101` (`ToViewerTime`),
   `:112-113` (`Format`), `:122-125` (`ResolveZone`) and `:16-17` (server-zone remark), replacing
   the 2026-10-26 `:22`, `:36`, `:54-90`, `:81-88`, `:106`, `:118-119`, `:128-131` and `:15-16`;
   ADC's `CurrentEventSelector.cs:67-87` (`GetLiveWindowUtc`) with the zone lookup at `:85` (were
   `:66-76` and `:74`).

## Revision (2026-12-08)
Re-verified against current source. The cultures, the gates and the hybrid path are unchanged in
behavior; Decisions 1 and 8 now state that the supported list is host-configurable and how a host
can gate the cultures it adds, Decision 10 names the argument `UseMauiDeviceCapabilities` takes, and
the anchors moved.

1. Decision 1: `SupportedCultures.All` is no longer a fixed list. The framework ships
   `FrameworkCultures` = `en-US`, `es`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Globalization/SupportedCultures.cs:42`), and a host
   widens it through the `Localization:SupportedCultures` key (`:26`), applied by `Configure`
   (`:64-92`, called from `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:64`
   and `MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs:50`) and checked by
   `Validate` (`SupportedCultures.cs:101-126`: well-formed names, the default required, the pseudo
   locale and duplicates rejected). `All` returns the configured list, default first (`:52`).
2. Decision 8: Common's `LocalizationResourceTests` runs `ResourceTranslationsAreComplete` against
   `FrameworkCultures` minus the default, not `All`, with `MinimumBaseResources` 3
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Ui/LocalizationResourceTests.cs:14-21`;
   the rule's `minimumBaseResources` parameter at
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Ui/ArchitectureRules.Localization.cs:22`).
   A culture a host adds is gated only by a host subclass of the opt-in
   `AddedCultureTranslationTestsBase`
   (`.../MMCA.Common.Testing.Architecture/Bases/Ui/AddedCultureTranslationTestsBase.cs:10`), which
   reads the host settings files and requires the framework resource anchors the subclass lists in
   `FrameworkResourceTranslations` (`:27`, checked at `:42-43`) and every host resource (`:46-47`) to
   translate each configured culture whose language the framework does not ship (`:50-62`). No
   consumer subclasses it today: ADC's and Store's completeness gates hard-code
   `RequiredCultures => ["es"]`
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/TranslationCompletenessTests.cs:15`,
   `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Ui/TranslationCompletenessTests.cs:15`),
   so step (c) of the locale-addition process is writing that subclass. The pseudo locale stays out of
   any configured list because `Validate` rejects it (`SupportedCultures.cs:111-113`). The host supplies those translations through
   `AddErrorResources<TResource>` (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:146`)
   and `AddUiResourceTranslations<TFrameworkResource, TTranslations>`
   (`.../MMCA.Common.UI/DependencyInjection.cs:386`). The locale-addition steps are rewritten to match.
3. Decision 10: `UseMauiDeviceCapabilities` takes a `sensitiveFileStagingFolderName` argument and has
   no parameterless overload
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/HostingDependencyInjection.cs:40`); it calls
   `UseMauiCulture()` at `:51`.
4. Anchors re-verified against current source: the `ui-e2e` job at `ci.yml:368`, its matrix at
   `:377` (`fail-fast: false` at `:375`), the required-gate comment at `:378-380`, the run step at
   `:523-531` with its `if` at `:524`, `E2E_BROWSER` at `:527`, the floor comment at `:528-530` and
   `dotnet test` at `:531` (the 2026-12-06 `:356`, `:364-365`, `:366-368`, `:511-519`, `:512`,
   `:515`, `:516-519` and `:519` are stale); `Http.Status` at `SharedResource.resx:859`, the eleven
   `Http.{status}` keys at `:862-892`, `Http.TransportFailure` at `:895`, `Http.Timeout` at `:898`,
   `Http.MalformedResponse` at `:901` and `Http.FileTooLarge` at `:904`, at the same lines in
   `SharedResource.es.resx` (the 2026-12-06 `:856`, `:859-889`, `:892`, `:895`, `:898` and `:901`
   are stale; `Common.Error.Load` at `:82` and `Common.Button.Cancel` at `:271` still hold); the
   MudBlazor 9.14.0 pin at `MMCA.Common/Directory.Packages.props:269` (the 2026-12-06 `:267` is
   stale; `MudTranslations.cs:7-8` still holds, so the gap between the v9.6.0 keys and the pin
   remains); `SupportedCultures.ResolveClosest` at `SupportedCultures.cs:149` (was `:51`);
   registration's culture seeding, now in the partial
   `.../MMCA.Common.Application/Auth/AuthenticationServiceBase.Registration.cs`, called at `:61`,
   `SeedRegistrationCulture` at `:126-134`, and `RequestCulture` at `:143-153` skipping the
   pseudo-locale at `:146`, calling `ResolveClosest` at `:151` and storing nothing for the default at
   `:152` (the 2026-12-06 `AuthenticationServiceBase.cs:340`, `:776-784`, `:793-803`, `:796`, `:801`
   and `:802` are stale); `ViewerTimeZone` registered by `AddUIShared` at
   `.../MMCA.Common.UI/DependencyInjection.cs:256` (the 2026-12-06 `:245` is stale).

## Revision (2026-12-18)
Re-verified against current source. The supported cultures, the gates and the culture-switch paths are
unchanged; Decision 6 now states which sign-ins apply the stored culture, Decisions 8 and 9 complete
two statements, and two Related notes are corrected.

1. Decision 6: only a sign-in that finishes on the login page applies the stored culture. Password
   sign-in (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/Login.razor:368`) and passkey
   sign-in (`.../MMCA.Common.UI/Pages/Auth/Login.razor.cs:208-209`) both call
   `ApplyStoredPreferencesAndNavigateAsync` (`Login.razor:387-407`), which calls the culture applier
   only when a stored culture exists and differs from the current one (`:396-404`). External sign-in completes at
   `.../MMCA.Common.UI/Pages/Auth/OAuthComplete.razor:104-113` and emailed-link sign-in at
   `.../MMCA.Common.UI/Pages/Auth/SignInLinks/SignInLink.razor.cs:251-256`; neither reads the stored
   preference. This is recorded as a current limitation.
2. Decision 8: Helpdesk runs the completeness gate too, with the same hard-coded
   `RequiredCultures => ["es"]`
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:147-149`),
   so all three consumers have it. No consumer subclasses `AddedCultureTranslationTestsBase`.
3. Decision 9: the MudBlazor pin is 9.15.0 (`MMCA.Common/Directory.Packages.props:275`), whose embedded
   `LanguageResource` declares 166 keys against the 145 in `MudTranslations.resx`, which still mirrors
   v9.6.0 (`MudTranslations.cs:7-8`). The 21 unmirrored keys fall back to built-in English under
   `es`. Three of them are new since 9.14.0: `MudBaseDatePicker_Year`, `MudSplitButton_ToggleMenu`
   and `MudSplitButton_ToggleMenuFor`.
4. Related: `MA0076` is an analyzer severity (`MMCA.Common/.editorconfig:573`, the same line in the
   three consumers), not a fitness function of ADR-015. The theme toggle of ADR-028 does have a hybrid
   counterpart: `MauiThemeStore` reads and writes device preferences
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Theme/MauiThemeStore.cs:28`, `:37`),
   `MauiInitialThemeModeSource` is registered at `.../MMCA.Common.UI.Maui/DependencyInjection.cs:97`,
   and a known native value is adopted and reseeded into the WebView storage
   (`.../MMCA.Common.UI/Theme/ThemeService.cs:72-92`).
5. Anchors re-verified against current source: `AddErrorResources<TResource>` at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:147` (the 2026-12-08 `:146`
   is stale); the MudBlazor pin at `MMCA.Common/Directory.Packages.props:275` (the 2026-12-08 `:269`
   is stale).

## Revision (2026-12-22)
MMCA.Common v1.350.0 removes the limitation Decision 6 recorded: external sign-in
(`OAuthComplete.razor:114`) and emailed-link sign-in (`SignInLink.razor.cs:257`) now apply the stored
culture and theme too, through the same `PostSignInNavigator` the login page uses (`Login.razor:369`,
`Login.razor.cs:209`), so a new device picks them up whichever way the user signs in.

## Related
[ADR-011](011-single-locale-i18n.md) (superseded), [ADR-013](013-result-pattern.md) (the `Error.Code`
this localizes on), [ADR-015](015-architecture-fitness-functions.md) (the fitness-function layer
that holds the translation-coverage and no-hard-coded-literal rules of Decisions 8 and 9; the `MA0076`
formatting gate of Decision 7 is an analyzer severity in each repo's `.editorconfig`, not a fitness function),
[ADR-016](016-lockstep-versioning-masstransit-pin.md) (satellite assemblies ship in the lockstep release),
[ADR-022](022-browser-session-cookie-auth.md) (the SSR cookie pattern this mirrors),
[ADR-028](028-dark-theme-mode.md) (the theme toggle that shares this cookie/profile/bootstrap machinery,
and which has a hybrid counterpart of its own: `MauiThemeStore` keeps the mode in device preferences, and a
stored native value decides the startup mode ahead of the WebView's own storage),
[ADR-042](042-device-capability-abstraction.md) (the head-supplies-the-implementation pattern Decision 10
follows).
