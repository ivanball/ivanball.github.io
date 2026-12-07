# ADR-046: HTTP API Versioning Strategy

## Status
Accepted (2026-07-15). Revised 2026-08-01 (anonymity is granted by each per-service subclass, not by
`ServiceInfoControllerBase`; corrected the ADR-034 cross-reference, which puts the class-level
attributes on its own generic base rather than noting a non-inheritance caveat; refreshed the
`AddCommonApiVersioning` call-site lines in the ADC Conference/Identity and Store Catalog hosts).
Amended 2026-08-12 (v1.146.0): the registration also guards OpenAPI generation against an unbound route
token, which a URL-segment-versioned host would otherwise trip on.
Revised 2026-08-14 (the registration never sets `DefaultApiVersion`: `1.0` comes from the
`Asp.Versioning` library default and the omission is deliberate).
Revised 2026-09-11 (re-anchored the registration, explorer, OpenAPI and host call-site citations,
which have since moved; corrected the OpenAPI trade-off: `AddCommonOpenApi` plus
`MapCommonOpenApi().WithDocumentPerVersion()` resolve one document per discovered API version rather
than a single `v1` document).
Revised 2026-09-22 (MMCA.ADC commits a build-time OpenAPI document per service host, gated in CI; see the Revision below).
Revised 2026-09-25 (MMCA.Store adopts the same committed-document gate, so both consumers carry it;
re-anchored the host call-site citations; see the Revision (2026-09-25) below).
Revised 2026-10-01 for v1.217.0 (the host registers the single `v1` OpenAPI document itself and
`AddCommonOpenApi` only configures it; per-version documents are gone; see the Revision (2026-10-01,
v1.217.0) below).
Revised 2026-10-06: the registration also adds `ApiVersionReportingResultFilter` as a global MVC filter so output-cached responses keep the version headers; re-anchored the citations.
Revised 2026-10-07: anchors re-verified against current source after the v1.233.0 release, no decision change.
Revised 2026-10-21: anchors refreshed after host `Program.cs` edits moved four `AddCommonApiVersioning` call sites and the OpenAPI contract-test anchor, no decision change.
Revised 2026-10-26: anchors refreshed after host `Program.cs` edits moved all seven extracted-host `AddCommonApiVersioning` call sites, no decision change.
Revised 2026-10-28: anchors refreshed after ADC #298 moved the ADC Identity host `AddCommonApiVersioning` call site, no decision change.
Revised 2026-11-23: the extracted service hosts now get `AddCommonApiVersioning`, `AddCommonOpenApi`, `MapCommonOpenApi` and the design-time skip from `MMCA.Common.ServiceHost` (which also pins the `v1` document to OpenAPI 3.1), keeping only their own `AddOpenApi()` call; Helpdesk still calls the versioning registration directly; anchors refreshed.
Revised 2026-12-06: `MapCommonOpenApi` maps the document in Development only unless `OpenApi:ExposeOutsideDevelopment` is set, not everywhere outside Production as the Decision said; anchors refreshed.

## Context
The framework's REST surface is served by controllers hosted in extracted service processes behind a
YARP gateway. As those services evolve, a response shape has to be able to change without breaking a
client still coded against the old shape. HTTP APIs need a versioning axis of their own: one that a
caller selects per request and that the service can advertise and deprecate over time. This is a
different concern from how asynchronous integration events evolve on the wire (ADR-010): that axis is
resolved by consumers from a `SchemaVersion` carried in the serialized event, never chosen by a
caller. The HTTP axis is request-time, client-selected, and reported back in response headers.

Without a shared decision, each host would wire `Asp.Versioning` differently (URL-segment vs. query
vs. header, different default-version behavior, inconsistent deprecation reporting), and there would
be no proof that the machinery actually works past a single version. A "we support versioning"
claim that only ever ships `v1.0` is untestable and erodes silently.

## Decision
Standardize one header-based API-versioning setup in `MMCA.Common.API`, adopt it in every service
host through a single registration call, and keep it exercised by a shared fitness contract that
proves two live versions coexist.

- **One registration wires the whole policy.** `AddCommonApiVersioning`
  (`Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.cs:39`) deliberately
  does **not** set `DefaultApiVersion`: `1.0` is already the `Asp.Versioning` library default, and the
  API explorer inherits both it and `AssumeDefaultVersionWhenUnspecified` from the versioning options,
  so restating either one trips AV0011/AV0024. The code comment recording that omission is at
  `WebApplicationBuilderExtensions.cs:41`-`WebApplicationBuilderExtensions.cs:43`. What the registration does set: it assumes the default
  version when a caller sends no header
  (`AssumeDefaultVersionWhenUnspecified = true`, `WebApplicationBuilderExtensions.cs:46`), reports
  the supported/deprecated versions on every response (`ReportApiVersions = true`,
  `WebApplicationBuilderExtensions.cs:47`), and selects the version from an `api-version` request
  header (`new HeaderApiVersionReader("api-version")`, `WebApplicationBuilderExtensions.cs:48`). The
  reader is header-based deliberately: routes and query strings stay version-free, so a caller opts
  into a newer shape by adding one header rather than changing the URL. The same call also adds
  `ApiVersionReportingResultFilter` as a global MVC filter (`WebApplicationBuilderExtensions.cs:60`,
  class at `Source/Presentation/MMCA.Common.API/Caching/ApiVersionReportingResultFilter.cs:21`), which
  reports the version headers ahead of the response body so an output-cache entry stores them and a
  cache hit still carries `api-supported-versions` (comment at `WebApplicationBuilderExtensions.cs:58`-`:59`).
- **The API explorer is wired for versioned OpenAPI.** The same call chains `.AddMvc()` then
  `.AddApiExplorer` (`WebApplicationBuilderExtensions.cs:49`,
  `WebApplicationBuilderExtensions.cs:50`), formatting version groups as `'v'VVV`
  (`WebApplicationBuilderExtensions.cs:52`) and substituting the version into the URL where a host
  routes one (`SubstituteApiVersionInUrl = true`, `WebApplicationBuilderExtensions.cs:53`). The
  explorer's default-version behavior is inherited rather than configured, exactly as the comment
  above it records (`WebApplicationBuilderExtensions.cs:41`-`WebApplicationBuilderExtensions.cs:43`). The
  explorer feeds the controllers' API descriptions to the OpenAPI generator; it does not name the
  documents. Since v1.217.0 each extracted service host registers the single `v1` document itself with ASP.NET Core's
  `services.AddOpenApi()`, and `AddCommonOpenApi`
  (`WebApplicationBuilderExtensions.cs:109`, contract in the doc comment at `:94`-`:108`) registers no
  document: it configures every document the host registered (`ConfigureAll`, `:116`-`:120`). `MapCommonOpenApi` serves it at
  `/openapi/v1.json` in Development only, unless the `OpenApi:ExposeOutsideDevelopment` switch
  (default false, key at `OpenApiEndpointExtensions.cs:36`) opts another environment in
  (`Source/Presentation/MMCA.Common.API/Startup/Endpoints/OpenApiEndpointExtensions.cs:69`, guarded at
  `OpenApiEndpointExtensions.cs:71`-`:72`, mapped `.AllowAnonymous()` at `OpenApiEndpointExtensions.cs:84`),
  and, wherever it maps the document, fails at startup when the host registered no `v1` document
  (`OpenApiEndpointExtensions.cs:74`-`:81`).
  Why the host must keep the call: see the Revision (2026-10-01, v1.217.0). For the extracted service
  hosts the framework pair is made by `MMCA.Common.ServiceHost`: `AddMmcaServiceHost` calls
  `AddCommonOpenApi` (`Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:130`) and
  pins the `v1` document to OpenAPI 3.1 through named options (`ServiceHostBuilderExtensions.cs:127`-`:129`,
  reasoning in the comment at `:120`-`:126`), and `UseMmcaServiceHostAsync` refuses to start when the
  host skipped its own `AddOpenApi()` (`ServiceHostApplicationExtensions.cs:51`) before mapping
  `MapCommonOpenApi` (`ServiceHostApplicationExtensions.cs:66`). The host keeps only its
  `builder.Services.AddOpenApi()` line.
- **A shipped exemplar proves two versions coexist.** `ServiceInfoControllerBase`
  (`Source/Presentation/MMCA.Common.API/Controllers/ServiceInfoControllerBase.cs:30`) serves the same
  `/ServiceInfo` route under two versions selected by the header: `GetV1` is mapped to `1.0`
  (`[MapToApiVersion("1.0")]`, `ServiceInfoControllerBase.cs:40`) and returns the minimal
  `ServiceInfoResponse` shape (`ServiceInfoControllerBase.cs:51`); `GetV2` is mapped to `2.0`
  (`[MapToApiVersion("2.0")]`, `ServiceInfoControllerBase.cs:46`) and returns the evolved
  `ServiceInfoV2Response`, a superset that also advertises the supported and deprecated version lists
  (`ServiceInfoControllerBase.cs:54`). The base is read-only: both actions are `[HttpGet]`
  (`ServiceInfoControllerBase.cs:39`, `ServiceInfoControllerBase.cs:45`) and it declares no write verb.
  Anonymity is not carried by the base; each sealed subclass grants it with `[AllowAnonymous]`
  (ADC's `ServiceInfoController.cs:17`, Store's `ServiceInfoController.cs:17`).
- **The class-level version attributes live on the per-service subclass.** Class-level
  routing/versioning attributes are not reliably inherited, so each host supplies a sealed subclass
  carrying them. ADC's `ServiceInfoController` declares `[ApiVersion("1.0", Deprecated = true)]` and
  `[ApiVersion("2.0")]` and sets the service name to `"Conference"`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/ServiceInfoController.cs:18`,
  `ServiceInfoController.cs:19`, `ServiceInfoController.cs:23`); Store's mirror sets `"Catalog"`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ServiceInfoController.cs:18`,
  `ServiceInfoController.cs:23`). `1.0` is declared deprecated so the deprecation-reporting path is
  live rather than theoretical.
- **A shared fitness contract keeps the machinery exercised.**
  `ServiceInfoVersioningContractTestsBase<TFixture>`
  (`Source/Hosting/MMCA.Common.Testing/Conformance/ServiceInfoVersioningContractTestsBase.cs:20`) sends
  `api-version: 1.0` and `2.0` over the real host and asserts the v1.0 minimal shape carries an
  `api-deprecated-versions` header (`ServiceInfoVersioningContractTestsBase.cs:39`) while the v2.0
  evolved shape carries `api-supported-versions` (`ServiceInfoVersioningContractTestsBase.cs:55`).
  Because the controller ships in `MMCA.Common.API`, the whole test body is identical across repos:
  each consumer's subclass supplies only its fixture (for example ADC's `ApiVersioningTests`,
  `MMCA.ADC/Tests/Integration/MMCA.ADC.Conference.IntegrationTests/Contract/ApiVersioningTests.cs:14`,
  and Store's equivalent at
  `MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Contract/ApiVersioningTests.cs`).
  This is the rubric SS9 fitness check: without a second working version, everything above would be
  asserted rather than proven.
- **The registration also backfills missing API-parameter descriptors** (added in v1.146.0). MVC leaves
  `ApiParameterDescription.ParameterDescriptor` null for a route token with no matching action
  parameter, and `Asp.Versioning.OpenApi` dereferences it without a null check, so a host that routes
  `api/v{version:apiVersion}/...` returned a 500 from `GET /openapi/{documentName}.json`. Both
  `AddCommonApiVersioning` and `AddCommonOpenApi` now register `ApiParameterDescriptorBackfillProvider`
  (`Source/Presentation/MMCA.Common.API/OpenApi/ApiParameterDescriptorBackfillProvider.cs`), an
  `IApiDescriptionProvider` that runs last and fills a placeholder wherever one is missing, never
  replacing an existing descriptor. The guard is deliberately general, because it is the token being
  unbound rather than the versioning that produces the null: an unbound `{tenant}` or `{region}` fails
  identically. It goes inert once the upstream null check lands. The header-based reader above means no
  current host was affected either way, which is precisely why the failure could ship unnoticed.
  Since v1.217.0 MMCA.Common no longer references `Asp.Versioning.OpenApi`; the guard stays because it
  costs nothing and still protects any other consumer of the API descriptions from the same null.
- **REST hosts adopt it through `MMCA.Common.ServiceHost` or by one direct call.** The extracted services do not call
  `AddCommonApiVersioning` themselves: each composes its start-up with `builder.AddMmcaServiceHost(...)`,
  and `MMCA.Common.ServiceHost` makes the call
  (`Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:109`). The seven call sites
  are ADC's Conference (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:88`),
  Engagement (`Program.cs:59`), Identity (`Program.cs:76`) and Notification (`Program.cs:58`) hosts and
  Store's Catalog (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:33`), Identity
  (`Program.cs:38`) and Sales (`Program.cs:52`) hosts. The monolith reference host, which does not use
  `MMCA.Common.ServiceHost`, calls the registration directly
  (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:41`) and registers no OpenAPI document.

Application controllers beyond `ServiceInfo` declare `[ApiVersion("1.0")]` today: the second version
exists on the discovery endpoint to keep the versioning path honest, not because any business
resource has yet needed to evolve its shape.

## Rationale
- **Header selection keeps URLs stable.** Routing stays version-free, so gateway route maps, client
  URL builders, and OpenAPI paths do not fork per version; a caller opts into a newer shape with one
  header.
- **Assume-default keeps existing callers working.** `AssumeDefaultVersionWhenUnspecified` means a
  client that never sends the header keeps getting `1.0`, so introducing versioning was not a
  breaking change for any existing caller.
- **Report-and-deprecate makes evolution visible.** `ReportApiVersions` plus a deprecated `1.0`
  means a client can see, from response headers alone, which versions a service still supports and
  which are on the way out, without reading a changelog.
- **A living exemplar beats a claim.** A single-version API cannot demonstrate that its versioning
  works. Shipping `ServiceInfo` with a real, deprecated `1.0` alongside `2.0` gives the fitness
  contract something concrete to assert, the same invariant-over-discipline posture the framework
  prefers (ADR-015).
- **Define once, adopt everywhere.** Putting the whole policy behind `AddCommonApiVersioning` and the
  exemplar behind `ServiceInfoControllerBase` means every host is versioned identically by one call
  and one subclass, so the reader/default/reporting choices cannot drift apart between services.

## Trade-offs
- **The class-level version attributes are not inherited.** Each per-service subclass must repeat the
  `[ApiVersion(...)]` and routing attributes (the same inheritance caveat ADR-036 records for ADC's
  sealed `OAuthController`); the shared behavior lives in the base, but the attributes do not.
- **Adoption is per host outside `MMCA.Common.ServiceHost`.** A host composed with
  `AddMmcaServiceHost` gets the registration with no call of its own, but a REST host that composes
  its start-up by hand (as Helpdesk does) and forgets `AddCommonApiVersioning` gets no versioning and
  no reported versions, the same audit-the-inventory caveat other opt-in framework registrations
  carry; the shared fitness contract only guards a host once its subclass is added.
- **Header versioning is less discoverable than a URL segment.** A version chosen by header does not
  show up in a copied URL or a browser address bar, so the version in play is only visible to a
  caller that reads request/response headers.
- **The OpenAPI document is dev/CI only, and there is one: `v1`.** `MapCommonOpenApi` is a no-op
  outside Development unless `OpenApi:ExposeOutsideDevelopment` is set, which it is not by default
  (`OpenApiEndpointExtensions.cs:71`-`:72`), so the machine-readable contract is an internal
  dev/CI artifact rather than a public production surface. Since v1.217.0 each extracted service host registers
  only the `v1` document (Helpdesk registers none), so a version a controller adds beyond `1.0` (today only the `2.0` `ServiceInfo`
  action) is served and exercised by the fitness contract above but appears in no generated document.
  The framework baseline and each consumer's contract test fetch `/openapi/v1.json`
  (`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/OpenApi/OpenApiBaselineTests.cs`,
  `Source/Hosting/MMCA.Common.Testing/Conformance/OpenApiContractTestsBase.cs:51`). A host that later
  needs a second documented version registers a second document itself; the framework no longer
  generates one per version.

## Revision (2026-09-22): the consumer contract is a committed artifact

The trade-off above described the OpenAPI document as a dev/CI artifact that nothing outside a
running host could diff. MMCA.ADC now writes it to disk at build time. `MMCA.ADC/Directory.Build.props`
gives every `*.Service` host the `MmcaGenerateOpenApiDocument` target, which runs the ASP.NET Core
document generator (`Microsoft.Extensions.ApiDescription.Server`) against the built assembly under a
design-time environment: the Development configuration plus a placeholder JWT authority, so the host
builds without a database or an Identity peer and is never started to serve a request. The output is
`Source/Services/<host>/openapi/<host>.json`, and the four documents are committed. The `OpenAPI
documents are current` step in `MMCA.ADC/.github/workflows/deploy.yml` runs after the build and fails
the PR when a document changed without being committed, so a route, parameter, status code or
response-shape change is a reviewable diff in the PR that caused it. Generation was verified
byte-identical across runs before the files were committed. The package's own build hook stays off
because it cannot carry the design-time environment, and `dotnet publish` skips the target, so the
container builds do not run it.

The framework side is unchanged: `OpenApiContractTestsBase` still asserts the live document, and the
committed file is the consumer's artifact, produced by the consumer's build. The gate is not a
framework primitive: each consumer carries its own copy of the target and the CI step, and both
consumers now do (see the 2026-09-25 revision).

## Revision (2026-09-25): both consumers commit and gate their OpenAPI documents

MMCA.Store now carries the same gate, so the committed contract is a property of both consumers
rather than of MMCA.ADC alone. Each repo's `Directory.Build.props` references
`Microsoft.Extensions.ApiDescription.Server` (`MMCA.ADC/Directory.Build.props:172`,
`MMCA.Store/Directory.Build.props:176`), switches the package's own build hook off
(`MMCA.Store/Directory.Build.props:186`), and defines the `MmcaGenerateOpenApiDocument` target
(`MMCA.ADC/Directory.Build.props:200`, `MMCA.Store/Directory.Build.props:207`), which writes
`Source/Services/<host>/openapi/<host>.json` after each `*.Service` build under the design-time
environment. Store's design-time environment also switches off the background work its hosts start
(payment reconciliation and the two backfills, `MMCA.Store/Directory.Build.props:221`), because
document generation starts the host. Every service `Program.cs` skips the schema initializer when
`MmcaOpenApiDesignTime` is set in Development: ADC Conference `:438`, Engagement `:315`, Identity
`:343`, Notification `:262`; Store Catalog `:313`, Sales `:297`, Identity `:297`.

ADC commits four documents and Store commits three
(`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/openapi/MMCA.Store.Catalog.Service.json`,
`MMCA.Store.Sales.Service/openapi/MMCA.Store.Sales.Service.json`,
`MMCA.Store.Identity.Service/openapi/MMCA.Store.Identity.Service.json`). Each repo's `deploy.yml`
runs an `OpenAPI documents are current` step in `build-and-test` after the Release build
(`MMCA.ADC/.github/workflows/deploy.yml:297`, `MMCA.Store/.github/workflows/deploy.yml:232`): it fails
when the committed count differs from the host count (Store `:241-243`) or when
`git diff --exit-code` finds a regenerated document (ADC `:309`, Store `:245`), and uploads the
regenerated set on a mismatch (ADC `:314`, Store `:250`).

## Revision (2026-10-01)

No decision or rationale changed. Re-anchored the citations in Decision, Trade-offs and Related, which
had moved: `AddCommonApiVersioning` and its options (`WebApplicationBuilderExtensions.cs:37`-`:51`),
`AddCommonOpenApi` (`WebApplicationBuilderExtensions.cs:91`, `:93`, doc comment `:82`-`:84`),
`MapCommonOpenApi` (`OpenApiEndpointExtensions.cs:42`, `:44`, `:46`), the host call sites (ADC
Conference `:218`, Identity `:149`, Engagement `:146`, Notification `:138`; Store Catalog `:139`, Sales
`:146`, Identity `:133`) and `EntityControllerBase.cs:31-33`. The Decision now records that the
document endpoint is mapped `.AllowAnonymous()` (`OpenApiEndpointExtensions.cs:46`). Two details in the
2026-09-25 revision are left as recorded: the design-time schema-initializer skip now runs through the
framework helper `InitializeDatabaseUnlessDesignTimeAsync`
(`Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs:144`, check at
`:151`), which each service `Program.cs` calls, and ADC's `OpenAPI documents are current` step
(`MMCA.ADC/.github/workflows/deploy.yml:305`) also checks the committed count (`:314`).

## Revision (2026-10-01, v1.217.0): the host registers the OpenAPI document

**What changed.** `AddCommonOpenApi` used to register the documents itself through the versioning
builder (`AddApiVersioning().AddOpenApi()`, one document per discovered API version), and
`MapCommonOpenApi` mapped them with `.WithDocumentPerVersion()`. Both ADC and Store therefore kept
their own `services.AddOpenApi()` plus a hand-written `MapOpenApi().AllowAnonymous()` instead of the
framework pair. Switching a host to the framework pair changed its committed document: across ADC's four
hosts 134 operation summaries disappeared, `info.title` became `GetDocument.Insider | v1`, `info.version` went
from `1.0.0` to `1.0`, every `api-version` header gained `enum: ["1.0"]`, and an extra `v2` document
appeared.

**Why.** The .NET 10 OpenAPI XML-comment source generator attaches a project's controller summaries by
intercepting the `AddOpenApi` call sites of the project being compiled. A registration made inside the
framework assembly is never intercepted, so the host's summaries were lost. The versioning
registration's own transformers produced the title, version, enum and extra-document differences.

**Decision now (MMCA.Common #465).** The host keeps the `services.AddOpenApi()` call in its own
project; `AddCommonOpenApi` (`WebApplicationBuilderExtensions.cs:95`) only configures the registered
documents (the ADR-115 strongly-typed-identifier transformers, `:102`-`:106`, and the parameter
backfill guard); `MapCommonOpenApi` maps the plain `v1` document and throws when none was registered.
`Asp.Versioning.OpenApi` is no longer a dependency. Its analyzer rule AV0030 still fires on the plain
mapping (the rule ships with the versioning packages Common keeps) and is suppressed at that one
declaration as a false positive (`OpenApiEndpointExtensions.cs:56`-`:59`). Every ADC and Store service
host now registers as `services.AddOpenApi(); services.AddCommonOpenApi();` and maps with
`app.MapCommonOpenApi()` (ADC Conference `Program.cs:317`, `:318`, `:451`; Engagement `:165`, `:166`,
`:327`; Identity `:177`, `:178`, `:352`; Notification `:148`, `:149`, `:269`; Store Catalog `:193`,
`:194`, `:322`; Sales `:167`, `:168`, `:306`; Identity `:154`, `:155`, `:306`; adopted in ADC #234 and
Store #179). The swap left all seven committed documents byte-identical in content, which is the
acceptance test the change was held to. `AddCommonOpenApiHostRegistrationTests` pins the contract in
the framework.

## Revision (2026-10-06)

- The Decision now records that `AddCommonApiVersioning` also registers `ApiVersionReportingResultFilter`
  as a global MVC filter (`WebApplicationBuilderExtensions.cs:60`; class at
  `Caching/ApiVersionReportingResultFilter.cs:21`), so version headers are written before the body and
  an output-cache hit still carries them. No decision or rationale changed.
- Current locations of facts recorded in earlier revisions: `AddCommonOpenApi` is at
  `WebApplicationBuilderExtensions.cs:101` with its transformers at `:105`-`:112`; the host
  registrations (`AddOpenApi`, `AddCommonOpenApi`, `MapCommonOpenApi`) are ADC Conference `:319`,
  `:320`, `:453`; Engagement `:168`, `:169`, `:331`; Identity `:182`, `:183`, `:363`; Notification
  `:155`, `:156`, `:276`; Store Catalog `:193`, `:194`, `:327`; Sales `:167`, `:168`, `:306`; Identity
  `:154`, `:155`, `:306`. The design-time skip helper `InitializeDatabaseUnlessDesignTimeAsync` is
  declared at `DatabaseInitializationExtensions.cs:146` with its check at `:153`, called from ADC
  Conference `Program.cs:443`, Engagement `:321`, Identity `:353`, Notification `:266`; Store Catalog
  `:317`, Sales `:296`, Identity `:296`. The `OpenAPI documents are current` step is at
  `MMCA.ADC/.github/workflows/deploy.yml:305` (count check `:313`-`:315`, diff `:317`, upload `:322`)
  and `MMCA.Store/.github/workflows/deploy.yml:290` (count check `:299`-`:301`, diff `:303`, upload
  `:308`).
- Anchors in Decision, Trade-offs and Related were re-verified against current source.

## Revision (2026-10-07)

Re-verified against current source. No decision, rationale or trade-off changed, and every anchor in
Decision, Trade-offs and Related still resolves. Line numbers cited inside the earlier dated
revisions (host registrations, the design-time skip helper, both `deploy.yml` gates and both
`Directory.Build.props` blocks) have since moved and are left as recorded.

1. Anchors re-verified against current source: `AddCommonApiVersioning`
   (`WebApplicationBuilderExtensions.cs:39`, comment `:41`-`:43`, options `:46`-`:48`, explorer
   `:49`-`:53`, result filter `:58`-`:60`), `AddCommonOpenApi` (`WebApplicationBuilderExtensions.cs:101`,
   doc comment `:87`-`:100`), `MapCommonOpenApi` (`OpenApiEndpointExtensions.cs:60`, guard `:62`, throw
   `:64`-`:72`, `.AllowAnonymous()` `:74`), `ApiVersionReportingResultFilter.cs:21`,
   `ServiceInfoControllerBase.cs:30`, `:39`, `:40`, `:45`, `:46`, `:51`, `:54`, both subclasses
   (`ServiceInfoController.cs:17`, `:18`, `:19`, `:23` in ADC Conference and Store Catalog),
   `ServiceInfoVersioningContractTestsBase.cs:20`, `:39`, `:55`, `ApiVersioningTests.cs:14`,
   `OpenApiContractTestsBase.cs:31`, `EntityControllerBase.cs:31-33`, and the `AddCommonApiVersioning`
   host call sites (ADC Conference `Program.cs:219`, Identity `:154`, Engagement `:150`, Notification
   `:139`; Store Catalog `:140`, Sales `:147`, Identity `:134`; Helpdesk Web `Program.cs:35`).

## Revision (2026-10-21)

Re-verified against current source. No decision, rationale or trade-off changed. Four
`AddCommonApiVersioning` host call sites and the OpenAPI contract-test anchor in Trade-offs had moved,
so the 2026-10-07 statement that every Decision and Trade-offs anchor resolves no longer held; those
anchors are re-pointed in place below. Line numbers cited inside the earlier dated revisions (host
OpenAPI registrations, the design-time skip helper, both `deploy.yml` gates and both
`Directory.Build.props` blocks) are left as recorded.

1. The Trade-offs citation for the contract test's `/openapi/v1.json` fetch now points at the
   `OpenApiDocumentPath` default (`OpenApiContractTestsBase.cs:51`) rather than the class declaration
   line; the class itself is declared at `OpenApiContractTestsBase.cs:32`.
2. Anchors re-verified against current source: the `AddCommonApiVersioning` host call sites (ADC
   Conference `Program.cs:220`, Identity `:155`, Engagement `:150`, Notification `:139`; Store Catalog
   `:140`, Sales `:148`, Identity `:135`; Helpdesk Web `Program.cs:35`), `AddCommonApiVersioning`
   (`WebApplicationBuilderExtensions.cs:39`, options `:46`-`:48`, explorer `:49`-`:53`, result filter
   `:60`), `AddCommonOpenApi` (`WebApplicationBuilderExtensions.cs:101`), `MapCommonOpenApi`
   (`OpenApiEndpointExtensions.cs:60`, guard `:62`, throw `:67`, `.AllowAnonymous()` `:74`),
   `ApiVersionReportingResultFilter.cs:21`, `ServiceInfoControllerBase.cs:30`, `:39`, `:40`, `:45`,
   `:46`, `:51`, `:54`, both subclasses (`ServiceInfoController.cs:17`, `:18`, `:19`, `:23` in ADC
   Conference and Store Catalog), `ServiceInfoVersioningContractTestsBase.cs:20`, `:39`, `:55`,
   `ApiVersioningTests.cs:14`, `OpenApiBaselineTests.cs` (present), `OpenApiContractTestsBase.cs:51`
   and `EntityControllerBase.cs:31-33`.

## Revision (2026-10-26)

Re-verified against current source. No decision, rationale or trade-off changed: all seven extracted
service hosts still call `AddCommonApiVersioning`, and each still registers `services.AddOpenApi()`
plus `services.AddCommonOpenApi()` and maps `app.MapCommonOpenApi()`. Host `Program.cs` edits moved
every extracted-host `AddCommonApiVersioning` call site by six lines, so those Decision anchors are
re-pointed in place below. Line numbers cited inside the earlier dated revisions (the 2026-10-21 call
sites, host OpenAPI registrations, the design-time skip helper, both `deploy.yml` gates and both
`Directory.Build.props` blocks) are left as recorded.

1. Anchors re-verified against current source: the `AddCommonApiVersioning` host call sites (ADC
   Conference `Program.cs:226`, Identity `:161`, Engagement `:156`, Notification `:145`; Store Catalog
   `:146`, Sales `:154`, Identity `:141`; Helpdesk Web `Program.cs:35`, unchanged).

## Revision (2026-10-28)

Re-verified against current source. No decision, rationale or trade-off changed: all seven extracted
service hosts and the Helpdesk monolith host still call `AddCommonApiVersioning`. One host edit (ADC
#298) moved the ADC Identity call site by one line, so the 2026-10-26 statement that every
extracted-host call site moved by six lines no longer holds for Identity; that Decision anchor is
re-pointed in place below. Line numbers cited inside the earlier dated revisions (the earlier call
sites, host OpenAPI registrations, the design-time skip helper, both `deploy.yml` gates and both
`Directory.Build.props` blocks) are left as recorded.

1. Anchors re-verified against current source: the `AddCommonApiVersioning` host call sites (ADC
   Conference `Program.cs:226`, Identity `:162`, Engagement `:156`, Notification `:145`; Store Catalog
   `:146`, Sales `:154`, Identity `:141`; Helpdesk Web `Program.cs:35`), the registration options
   (`WebApplicationBuilderExtensions.cs:46`-`:48`), explorer (`:50`-`:53`), result filter (`:60`),
   `AddCommonOpenApi` (`WebApplicationBuilderExtensions.cs:101`) and `MapCommonOpenApi`
   (`OpenApiEndpointExtensions.cs:60`, guard `:62`, throw `:67`, `.AllowAnonymous()` `:74`).

## Revision (2026-11-23)

Re-verified against current source. The versioning policy, the `ServiceInfo` exemplar, the fitness
contract and the committed-document gate are unchanged. What moved is where the registrations are
made: the seven extracted service hosts now compose their start-up through `MMCA.Common.ServiceHost`,
which makes the `AddCommonApiVersioning`, `AddCommonOpenApi` and `MapCommonOpenApi` calls the
earlier revisions credit to each host's `Program.cs`. Line numbers cited inside the earlier dated
revisions (host call sites, host OpenAPI registrations, the design-time skip helper, both
`deploy.yml` gates and both `Directory.Build.props` blocks) are left as recorded.

1. No ADC or Store host calls `AddCommonApiVersioning`. Each calls `builder.AddMmcaServiceHost(...)`
   (ADC Conference `Program.cs:82`, Engagement `:58`, Identity `:82`, Notification `:58`; Store
   Catalog `:32`, Identity `:37`, Sales `:51`), which calls `services.AddCommonApiVersioning()`
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:107`). Helpdesk
   Web is the one host that still calls it directly (`Program.cs:36`), and it registers no OpenAPI
   document. The Decision bullet and the per-host adoption trade-off are reworded to match.
2. The hosts keep only `builder.Services.AddOpenApi()` (ADC Conference `Program.cs:80`, Engagement
   `:56`, Identity `:80`, Notification `:56`; Store Catalog `:30`, Identity `:35`, Sales `:49`), so the
   XML-comment generator still sees the call in the host project. `AddCommonOpenApi` is called by
   `ServiceHostBuilderExtensions.cs:128` and `MapCommonOpenApi` by `UseMmcaServiceHostAsync`
   (`ServiceHostApplicationExtensions.cs:57`), which first throws when the host skipped
   `AddOpenApi()` (`ServiceHostApplicationExtensions.cs:50`, check in
   `ServiceHostOpenApi.cs:24`). ServiceHost also pins the `v1` document to OpenAPI 3.1 through named
   options (`ServiceHostBuilderExtensions.cs:125`-`:127`, comment `:118`-`:124`) so a committed
   document is one contract whichever framework line built the host. The Decision now records this.
3. The design-time schema-initializer skip is no longer called from any host `Program.cs`: its one
   call site is `UseMmcaServiceHostAsync` (`ServiceHostApplicationExtensions.cs:53`). The helper is
   declared at `Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs:167`,
   with the Development plus `MmcaOpenApiDesignTime` check at `:174` and the key constant at `:31`.
4. Both consumers now switch the package's own build hook off (`OpenApiGenerateDocumentsOnBuild`
   false: `MMCA.ADC/Directory.Build.props:213`, `MMCA.Store/Directory.Build.props:210`), not Store
   alone. The shared design-time environment in both repos also sets `InternalCommands__Enabled=false`
   and `Scheduler__Enabled=false` (`MMCA.ADC/Directory.Build.props:251`,
   `MMCA.Store/Directory.Build.props:248`). Store's extra environment adds only
   `PaymentReconciliation__Enabled=false` beside a placeholder service-token key
   (`MMCA.Store/Directory.Build.props:295`); no backfill switch exists there, so the 2026-09-25
   mention of "the two backfills" no longer describes the file.
5. Anchors re-verified against current source: `AddCommonApiVersioning`
   (`WebApplicationBuilderExtensions.cs:39`, comment `:41`-`:43`, options `:46`-`:48`, explorer
   `:50`-`:54`, backfill `:56`, result filter `:60`), `AddCommonOpenApi`
   (`WebApplicationBuilderExtensions.cs:108`, doc comment `:94`-`:107`, backfill `:110`, transformers
   `:115`-`:119`), `MapCommonOpenApi` (`OpenApiEndpointExtensions.cs:59`, guard `:61`, keyed `v1`
   check `:63`-`:64`, throw `:66`-`:70`, `.AllowAnonymous()` `:73`, AV0030 suppression `:55`-`:58`),
   the `Directory.Build.props` blocks (ADC `PackageReference` `:203`, target `:237`; Store
   `PackageReference` `:200`, target `:234`), the `OpenAPI documents are current` steps
   (`MMCA.ADC/.github/workflows/deploy.yml:387`, count check `:396`-`:397`, diff `:399`, upload
   `:409`; `MMCA.Store/.github/workflows/deploy.yml:316`, count check `:326`-`:327`, diff `:329`,
   upload `:339`; four and three documents) and `EntityControllerBase.cs:30-32`.

## Revision (2026-12-06)

Re-verified against current source. The versioning policy, the `ServiceInfo` exemplar, the fitness
contract, the `MMCA.Common.ServiceHost` composition and the committed-document gate are unchanged.
One statement about where the document is served was wrong and is corrected in the Decision and
Trade-offs; every other change is an anchor that moved. Line numbers cited inside the earlier dated
revisions are left as recorded.

1. `MapCommonOpenApi` maps `/openapi/v1.json` only when the environment is Development or the
   `OpenApi:ExposeOutsideDevelopment` configuration switch is true
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Endpoints/OpenApiEndpointExtensions.cs:71`-`:72`,
   key constant at `:36`, default false). The Decision said "outside Production only", which would
   include Staging and Testing; by default the document is mapped in Development alone and is a
   no-op in every other environment, Production included. A test or tooling host that reads the live
   document under another environment name sets the switch. `MapCommonOpenApi`'s own missing-`v1`
   check applies only where it maps (`:74`-`:81`); an `MMCA.Common.ServiceHost` host still fails
   startup on a missing `v1` in every environment, Production included, because
   `UseMmcaServiceHostAsync` calls `EnsureHostRegisteredDocument` unconditionally
   (`ServiceHostApplicationExtensions.cs:51`, throw at `ServiceHostOpenApi.cs:32`). The Decision
   bullet and the dev/CI-only trade-off are reworded to match.
2. Anchors re-verified against current source: `AddCommonOpenApi`
   (`WebApplicationBuilderExtensions.cs:109`, doc comment `:94`-`:108`, backfill `:111`,
   `ConfigureAll` `:116`-`:120`, transformers `:118`-`:119`), `MapCommonOpenApi`
   (`OpenApiEndpointExtensions.cs:69`, AV0030 suppression `:65`-`:68`, guard `:71`-`:72`, keyed `v1`
   check `:74`-`:75`, throw `:77`-`:81`, `MapOpenApi().AllowAnonymous()` `:84`), ServiceHost
   (`ServiceHostBuilderExtensions.cs:109` for `AddCommonApiVersioning`, comment `:120`-`:126`, 3.1 pin
   `:127`-`:129`, `AddCommonOpenApi` `:130`; `ServiceHostApplicationExtensions.cs:51` for
   `EnsureHostRegisteredDocument`, `:54` for `InitializeDatabaseUnlessDesignTimeAsync`, `:66` for
   `MapCommonOpenApi`; check body `ServiceHostOpenApi.cs:24`, throw `:32`), the design-time skip
   helper (`DatabaseInitializationExtensions.cs:168`, check `:175`, key constant `:31`), the
   `AddMmcaServiceHost` call sites (ADC Conference `Program.cs:88`, Engagement `:59`, Identity `:76`,
   Notification `:58`; Store Catalog `:33`, Identity `:38`, Sales `:52`) and the hosts' own
   `AddOpenApi()` lines (ADC `:86`, `:57`, `:74`, `:56`; Store `:31`, `:36`, `:50`), Helpdesk Web
   `Program.cs:41` (still no OpenAPI registration), `EntityControllerBase.cs:31-33`, the
   `Directory.Build.props` blocks (ADC `PackageReference` `:204`, `OpenApiGenerateDocumentsOnBuild`
   false `:214`, target `:238`, design-time environment `:252`; Store `:201`, `:211`, `:235`, `:249`,
   extra environment with `PaymentReconciliation__Enabled=false` `:296`) and the `OpenAPI documents
   are current` steps inside `build-and-test` (`MMCA.ADC/.github/workflows/deploy.yml:437`, count
   check `:446`, diff `:449`, upload `:459`, four documents;
   `MMCA.Store/.github/workflows/deploy.yml:360`, count check `:370`, diff `:373`, upload `:383`,
   three documents).

## Related
ADR-010 (integration-event schema versioning: the asynchronous, `SchemaVersion`-carried,
consumer-resolved axis this deliberately contrasts with; HTTP versioning here is request-time and
client-selected), ADR-015 (the fitness-function approach that
`ServiceInfoVersioningContractTestsBase` embodies, keeping the versioning machinery exercised rather
than asserted), ADR-036 (the other controller-convention decision that records the same class-level
`[ApiVersion]` non-inheritance, handled there by ADC's sealed `OAuthController` subclass), ADR-034
(the generic entity controller bases, which take the opposite shape: `[ApiController]` /
`[Route("[controller]")]` / `[ApiVersion("1.0")]` sit on the generic base itself,
`EntityControllerBase.cs:31-33`).
