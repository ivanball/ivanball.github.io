# ADR-122: Dev-Only Relaxations Are Environment-Gated and Fail Closed

## Status
Accepted (2026-09-11). Revised 2026-10-01: citations re-anchored. Revised 2026-10-06: the plain-check inventory adds the Development-only design-time database skip. Revised 2026-10-07: the inventory names the `!IsProduction()` OpenAPI and Scalar mappings as outside the rule, the UI-side null-aware pseudo-locale check, and the Serilog file sink as out of scope. Revised 2026-10-26: the session cookies now also set `Secure` on a Development HTTPS request, so only a plain-http Development run omits it, and the cookie bullet describes the session and culture cookies separately; CORS and pseudo-locale anchors refreshed. Revised 2026-11-17: `MapCommonScalarUi` and the Scalar dependency are removed (no host called it), so `MapCommonOpenApi` is the one `!IsProduction()` mapping the inventory names outside the rule (MMCA.Common v1.300.0). Revised 2026-11-23: the fail-closed gates grow from three to five (the webhook insecure-targets gate and the AI endpoint https rule), the cookie bullet adds the view-as overlay cookie, which reads a nullable environment, the plain-check inventory adds the Development-only anonymous gRPC reflection mapping and the Blazor exception-handler branch, and anchors are refreshed. Revised 2026-12-06: `MapCommonOpenApi` now maps the document only in Development unless `OpenApi:ExposeOutsideDevelopment` is true (MMCA.Common v1.332.0), so it joins the plain checks, its configuration opt-in named as the one exception to the rule, and no `!IsProduction()` mapping remains; the culture cookie takes the session cookies' `Secure` shape (MMCA.Common v1.321.0); anchors refreshed. Revised 2026-12-08: the fail-closed gates grow from five to six (the JWT key-strength floor on the signing, validation and JWKS keys, which only Development downgrades to a warning), the plain-check inventory adds the Development-only MiniProfiler results routes, so three plain checks read a nullable environment rather than two, and the RabbitMQ connection notice is named out of scope. Revised 2026-12-18: the out-of-scope paragraph adds the key-ring persistence and origin-signing startup notices, which read a nullable environment and only warn, and the Blazor response compression that Development skips; the AI telemetry gate now also decides whether the chat client's logging layer is added, so prompt and response logging is Development only (MMCA.Common v1.343.0); AI gate, webhook connect callback and Blazor pipeline anchors refreshed. Revised 2026-12-25 (MMCA.Common v1.356.0): the JWT key check also refuses a key it cannot read, and an EC key that is not on P-384 fails in every environment, Development included.

## Context
Several capabilities are useful locally and dangerous in a deployed environment: EF Core rendering
parameter values into logs and exception messages, an SMTP session that skips TLS, prompt and
completion text in telemetry, an allow-any-origin CORS policy, a cookie without `Secure`, JWT
metadata fetched over plain HTTP. Each needs a switch, and a switch is exactly what travels: a
copied `appsettings` file, a promoted container image, an environment variable set once and
forgotten. A relaxation controlled by a bare boolean is one careless copy away from a production
data leak.

There is a second hazard that is easy to miss. Not every host presents an environment. Design-time
tooling, a directly-constructed test context, and a service collection assembled outside a host
builder register no `IHostEnvironment` at all, so any gate that reads one has to decide what
"unknown" means. ADR-070 governs binding and validating settings at startup; it does not say when a
validated setting may be honored.

## Decision
**A relaxation applies only when the environment is positively identified as Development. An
unknown, absent, or unparseable environment yields the production posture.** Six gates implement
the rule against a nullable environment. The AI telemetry and webhook gates cite the EF gate or
this record in their own documentation; the SMTP resolver cites the `AddForwardedJwtBearer`
resolution it mirrors (`.../Infrastructure/Mail/SmtpTransportSecurity.cs`), and the AI
endpoint rule and the JWT key-strength floor state only that they fail closed
(`MMCA.Common/Source/Core/MMCA.Common.AI/AiSettings.cs`, `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Auth/JwtKeyStrengthValidator.cs`):

- **EF sensitive-data logging.** `SensitiveDataLoggingGate.IsEnabled` is an AND of the setting and
  the environment, written so that a null environment is not Development
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/SensitiveDataLoggingGate.cs`, rule stated). The setting's own documentation calls itself "a request, not a switch"
  and repeats the null rule (`.../Persistence/PersistenceSettings.cs`).
- **SMTP transport security.** `SmtpTransportSecurity.Resolve` reads the `Smtp:EnableSsl` key first and
  otherwise returns `environment?.IsDevelopment() != true`, so no environment means TLS
  (`.../Infrastructure/Mail/SmtpTransportSecurity.cs`). A deployed host that turns TLS off for a configured
  relay is not silent: it logs one startup warning naming the key and the host.
- **AI prompt and completion telemetry and logging.** `IsDevelopmentHost` scans the service collection for a
  registered `IHostEnvironment` instance and returns false when it finds none
  (`MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`, called), documented as "Fails
  CLOSED ... Mirrors the gate on `Persistence:EnableSensitiveDataLogging`". The one
  answer controls two relaxations: message content in the OpenTelemetry traces, and
  whether the Microsoft.Extensions.AI logging client, which writes whole prompts and responses at
  Trace, is in the pipeline at all, so lowering the log level on a deployed host does
  not record user content through it.
- **AI endpoint scheme.** When `Ai:Enabled` is true (validation returns early otherwise, `MMCA.Common/Source/Core/MMCA.Common.AI/AiSettings.cs`), a non-https `Ai:Endpoint` fails
  validation outside Development, because every call carries the API key in its headers. The Development check reads the
  validation context's `IHostEnvironment` and otherwise falls back to the stamped
  `IsDevelopmentHost` (property, stamped at `DependencyInjection.cs` as
  `GetService<IHostEnvironment>()?.IsDevelopment() == true`), so no environment means https only.
- **Webhook insecure targets.** `WebhookInsecureTargets.AreAllowed` is
  `settings.AllowInsecureTargetsInDevelopment && environment is not null && environment.IsDevelopment()`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookInsecureTargets.cs`, its
  documentation citing this record), and every consumer of the flag goes through it: the
  target validator (`.../Webhooks/DnsWebhookTargetValidator.cs`), the sender
  (`.../Webhooks/HttpWebhookSender.cs`) and the HTTP client's connect callback
  (`.../Webhooks/WebhookServiceCollectionExtensions.cs`, the gate). A host that sets the flag outside
  Development logs one startup warning that it is ignored
  (`.../Webhooks/InsecureWebhookTargetsNoticeService.cs`, message text).
- **JWT key strength.** `JwtKeyStrengthValidator` holds an asymmetric signing or validation key to
  the strength floor (RSA at `Jwt:MinimumRsaKeySizeBits`), and outside Development a shortfall, or a
  configured key that cannot be read, fails options validation, so the host does not start
  (`.../Startup/Auth/JwtKeyStrengthValidator.cs`, failure). An EC key that is not on P-384 fails in every
  environment, because ES384 cannot use it, so it is no part of this relaxation. Only when
  `environment?.IsDevelopment() == true` does it log one warning and pass (message text). The environment is an optional constructor argument defaulting to null, and a missing
  environment is documented as never Development, so no environment means the floor is
  enforced. `JwksKeyStrengthValidator` applies the same floor to the JWKS keys (the current key
  while publishing is enabled and every `Jwks:AdditionalKeys` entry), takes the same optional
  environment, documented "when absent the floor is enforced"
  (`.../Startup/Auth/JwksKeyStrengthValidator.cs`), and decides through the same static
  `JwtKeyStrengthValidator.Outcome` (`JwtKeyStrengthValidator.cs`). Both are
  registered together (`.../Startup/WebApplicationBuilderExtensions.Authentication.cs`).

`RequireHttpsMetadata` on forwarded JWT bearer is the hybrid the SMTP gate was modelled on: explicit
argument, then configuration, then `!environment.IsDevelopment()`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`),
with a startup-warning filter registered when a non-Development host opts out.

**The remaining environment-conditional relaxations are plain `IsDevelopment()` checks, not
fail-closed gates**, and this record names them as such: most read a non-nullable environment the
host always supplies, so there is no unknown case for them to close against (three read a nullable
environment and treat null as not Development: the view-as overlay cookie, noted under the cookie
flag, the UI-side check noted under the pseudo-locale, and the MiniProfiler results routes). They
are listed here so the
Development-gated inventory is complete, not to claim a guarantee their code does not make. One of
them, the OpenAPI document, also maps under a configuration switch and is named there as the
exception to the rule.

- CORS: the pipeline selects `CorsPolicyAllowAll` in Development and `CorsPolicyAllowSpecificOrigins`
  otherwise (`.../Startup/Pipeline/MiddlewarePipelineBuilder.cs`); the allow-any policy is
  registered at `.../Startup/WebApplicationBuilderExtensions.cs` behind an analyzer
  suppression that states the scope. The Aspire gateway takes the same shape on its default
  policy (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/GatewayCorsExtensions.cs`). See
  ADR-082.
- Cookie `Secure` flag: the session cookies use `Secure = !environment.IsDevelopment() ||
  context.Request.IsHttps` (`.../MMCA.Common.API/SessionCookies/SessionCookieJar.cs`), so every
  non-Development host sets the flag whatever the request scheme, and in Development an HTTPS request also
  gets it; only a plain-http request in Development goes without it, whatever the host name. The culture
  cookie takes the same shape, `Secure = !app.Environment.IsDevelopment() || context.Request.IsHttps`
  (`.../Startup/WebApplicationExtensions.cs`, its suppression naming the `SessionCookieJar` rule). The view-as
  overlay cookie takes the session cookies' shape, `Secure = !development || context.Request.IsHttps`, but
  reads the environment as `services?.GetService<IWebHostEnvironment>()?.IsDevelopment() == true`
  (`.../MMCA.Common.API/SessionCookies/ViewAsOverlayCookie.cs`), so a context with no request services reads
  as not Development and gets the flag.
- HSTS: `_enableHsts = options.Value.EnableHsts && !environment.IsDevelopment()`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs`), so Development
  is the only way to suppress it once a host enables it. CSP is built from the same flag
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Security/BlazorCspPolicyProvider.cs`). See
  ADR-023.
- Pseudo-locale: added to the supported cultures and accepted by `/culture/set` only in Development
  (`.../Startup/WebApplicationExtensions.cs`, applied). The culture switcher offers it in the menu only when
  `Services.GetService<IHostEnvironment>()?.IsDevelopment() == true`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Globalization/CultureSwitcher.razor`), so a WASM render,
  which registers no `IHostEnvironment`, does not offer it; the WASM bootstrap takes the decision as an
  explicit `allowPseudoLocale` argument from the host
  (`.../MMCA.Common.UI/Services/Culture/MmcaCultureBootstrap.cs`; the argument-less overload passes `false`).
- Design-time database skip: database initialization returns early only when the host is
  Development and the `OpenApiDesignTimeKey` setting is true
  (`.../Startup/DatabaseInitializationExtensions.cs`, key), so a build-time OpenAPI run does not
  touch a database.
- gRPC reflection: the shared service host maps the reflection service, declared `AllowAnonymous()`
  for the fallback authorization policy, only in Development
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs`),
  so a deployed host exposes no anonymous descriptor endpoint.
- OpenAPI document: `MapCommonOpenApi` maps the document with `AllowAnonymous()` only when the host is
  Development or `OpenApi:ExposeOutsideDevelopment` is true
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Endpoints/OpenApiEndpointExtensions.cs`, key,
  default false), so Staging and Production answer 404 unless a host opts in by configuration. The ADC and
  Store service hosts call it through the shared service-host start-up
  (`.../ServiceHostApplicationExtensions.cs`). The opt-in is the one named exception to the rule: it is a bare
  boolean outside the environment check, so a copied setting maps the anonymous document in any environment,
  Production included, and unlike the SMTP, `RequireHttpsMetadata` and webhook opt-outs it logs no startup
  warning. The exposure is the API's description, not its data. ADR-046 documents its posture.
- Blazor error handling: `UseMmcaBlazorWebPipeline` runs the host's `DevelopmentPipeline` callback
  in Development and only outside it installs
  `UseExceptionHandler("/Error", createScopeForErrors: true)`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`).
- MiniProfiler results: when `ApplicationSettings:UseMiniProfiler` is true, the `/profiler` result
  and result-list routes authorize a request only when
  `RequestServices.GetService<IHostEnvironment>()?.IsDevelopment() == true`
  (`.../Startup/MiniProfilerExtensions.cs`, predicate), so a deployed host, or
  one with no registered environment, answers 401 and shows no SQL text or timings (documented, which also names the host's own `MiniProfilerOptions` override as the way to expose them
  elsewhere).

The Serilog minimum level (`Debug` in Development, `Information` otherwise,
`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Logging/SerilogHostExtensions.cs`, applied) and the rolling
file sink (written outside Production, `ShouldWriteFileSink`, see ADR-041) are also environment-conditional
but relax no security control, so they are not part of this inventory. The same holds for the error page's
Development guidance block, which adds static text only
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Components/Pages/Error.razor`), and for the
key-ring-at-rest startup warning, which the Azure and Google Cloud data protection registrations skip in
Development when no key-encryption key is configured
(`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureDataProtectionExtensions.cs`,
`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleCloudDataProtectionExtensions.cs`): it suppresses a warning,
not a control. The RabbitMQ connection notice is the same kind: it logs a startup warning about default
credentials or a cleartext URI unless the environment is Development, reading null as not Development, and
refuses nothing
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqConnectionSecurityNoticeService.cs`,
documented). Two more startup notices take that shape, warning outside Development and when no environment is
registered, and refusing nothing: the key-ring persistence notice, for a host that stores protected data under
a DataProtection key ring it does not persist, except on Azure App Service, which persists the ring itself
(detected by `WEBSITE_INSTANCE_ID`)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DataProtection/KeyRingPersistenceNoticeService.cs`,
documented), and the origin-signing notice, for a host that restores origins from a broker or internal-command
rows while signing is inactive
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningNoticeService.cs`,
documented). Development silences that second warning and nothing else: whether an origin is signed or
verified does not depend on the environment ([ADR-150](150-authenticated-origin-on-background-hops.md)).
Response compression in the Blazor web pipeline is also environment-conditional, skipped in Development so
that hot reload can inject its script into the HTML
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`), and it relaxes no
control.

Three fail-closed gates that are pure functions are tested on exactly the closing case: the
EF gate with no environment registered is false
(`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/SensitiveDataLoggingGateTests.cs`, outside-Development), SMTP with no environment enables TLS
(`.../Mail/SmtpTransportSecurityTests.cs`), as does an unparseable configured value, and the webhook gate, exercised through the target validator with the flag set and no
environment, refuses both a localhost and a private-address target
(`.../Webhooks/DnsWebhookTargetValidatorTests.cs`, assertion citing this record).
The JWT key-strength gate also decides through a static function that takes the nullable
environment (`JwtKeyStrengthValidator.Outcome`, `JwtKeyStrengthValidator.cs`), so its null
case is assertable the same way, but it is tested only through host startup: the signing-key floor
in Production and Development
(`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Startup/Auth/JwtKeyStrengthStartupTests.cs`) and the JWKS-key floor in Production, not on its null-environment case.

## Rationale
- **Unknown is not safe.** The failure this prevents is not a developer flipping a flag on purpose,
  it is a flag arriving somewhere nobody looked. Treating an absent environment as production means
  the accident costs a missing debug aid instead of a log full of tokens.
- **A pure function is testable; an inline `if` is not.** Extracting the EF, SMTP, webhook and JWT
  key-strength decisions into static resolvers is what makes the null-environment case assertable
  at all.
- **Opting out of the secure default is loud.** SMTP TLS and `RequireHttpsMetadata` both emit a
  startup warning when a deployed host disables them, and the webhook flag warns when a deployed
  host sets it, so the posture appears in the logs of the deployment that chose it rather than only
  in a configuration file. The OpenAPI opt-in is the silent exception.
- **Plain checks stay plain.** CORS, the session and culture cookies, HSTS, CSP and the server-side
  pseudo-locale checks run where the host guarantees an environment, so adding a null dance there
  would be ceremony without a case. The three plain checks that can see no environment (the
  view-as overlay cookie, the UI culture switcher and the MiniProfiler results routes) read null as
  not Development.

## Trade-offs
- **`ASPNETCORE_ENVIRONMENT` is the trust root.** A host that misreports itself as Development gets
  every relaxation at once. The rule concentrates the risk on one value instead of many, it does not
  remove it.
- **Design-time and test hosts lose the aid.** A directly-constructed test context cannot turn
  sensitive-data logging on, because it registers no environment; it has to supply one to get it.
- **Two shapes, one rule.** A reader has to check which subsystem is a gate and which is a plain
  check; this record is the inventory, and apart from the three nullable reads it names, the plain
  checks carry no null guarantee.
- **The inventory is manual.** Nothing fails a build when a new environment-conditional branch is
  added without following the rule.

## Revision (2026-10-01)
No decision or rationale changed. The `RequireHttpsMetadata` resolution and warning filter are now in the
partial file `WebApplicationBuilderExtensions.Authentication.cs`.

## Revision (2026-10-06)
- The plain-check inventory gained the design-time database skip
  (`DatabaseInitializationExtensions.cs`), a Development-only branch it previously omitted, and
  now names the Serilog minimum level (`SerilogHostExtensions.cs`) as environment-conditional but
  out of scope.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The rule, the three fail-closed gates and the Development-gated
plain checks are unchanged; the inventory now states where the rule does not apply and covers two
branches it omitted.

1. The two endpoint mappings gated on `!IsProduction()` rather than Development are named as
   outside the rule: `MapCommonOpenApi` maps the document anonymously
   (`OpenApiEndpointExtensions.cs`), cross-referenced to ADR-046, and the opt-in
   `MapCommonScalarUi` maps the Scalar UI, which no consumer host calls.
2. The pseudo-locale bullet adds the UI-side check: `CultureSwitcher.razor` reads a nullable
   `IHostEnvironment` and offers the pseudo-locale only when it is Development, and the WASM
   bootstrap takes an explicit `allowPseudoLocale` argument (`MmcaCultureBootstrap.cs`). The
   "non-nullable environment" sentence is now scoped to the server-side checks.
3. The out-of-scope sentence adds the Serilog file sink (`SerilogHostExtensions.cs`) beside
   the minimum level, and the error page's static Development guidance (`Error.razor`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The rule, the three fail-closed gates and the rest of the
Development-gated inventory are unchanged; the session cookie's `Secure` expression moved, so the
cookie bullet now describes the session and culture cookies separately.

1. The session cookies are `Secure` outside Development whatever the request scheme and, in
   Development, whenever the request arrived over HTTPS (`SessionCookieJar.cs`, `Secure =
   !environment.IsDevelopment() || context.Request.IsHttps`); only a plain-http request in Development omits
   the flag. The culture cookie keeps `Secure = !app.Environment.IsDevelopment()`
   (`WebApplicationExtensions.cs`).
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-17)
Re-verified against current source. The rule, the three fail-closed gates and the Development-gated
inventory are unchanged; one of the two `!IsProduction()` mappings the inventory named is gone.

1. `MapCommonScalarUi` and the `Scalar.AspNetCore` dependency are removed from `MMCA.Common.API`
   because no host called it; they were removed in the API-projects drift review (MMCA.Common
   v1.300.0). `MapCommonOpenApi` is now the only mapping the inventory names outside the rule, and
   the paragraph describes it alone. The `MapCommonScalarUi` statement and its anchor in the
   Revision (2026-10-07) are history and are superseded by this revision.
2. Anchors re-verified against current source: the `!IsProduction()` check and the anonymous `MapOpenApi()`
   call are in `OpenApiEndpointExtensions.cs`, and the paragraph now cites the shared service-host call
   (`ServiceHostApplicationExtensions.cs`) through which the ADC and Store service hosts map the document.

## Revision (2026-11-23)
Re-verified against current source. The rule, the three gates the record named and the existing
plain checks are unchanged in behavior; the inventory missed two fail-closed gates, one nullable server-side
check and and two Development-gated branches.

1. Two more fail-closed gates are named in the Decision. The webhook insecure-targets gate
   (`WebhookInsecureTargets.cs`, documentation citing this record) is the one
   decision the validator (`DnsWebhookTargetValidator.cs`), the sender
   (`HttpWebhookSender.cs`) and the connect callback (`WebhookServiceCollectionExtensions.cs`)
   consult, with a startup warning when a deployed host sets the flag
   (`InsecureWebhookTargetsNoticeService.cs`). The AI endpoint https rule
   (`AiSettings.cs`) falls back to the stamped `IsDevelopmentHost` (stamped at `DependencyInjection.cs`). The Rationale now counts the webhook gate among the
   static resolvers and the loud opt-outs.
2. The cookie bullet adds the view-as overlay cookie, which reads a nullable environment
   (`ViewAsOverlayCookie.cs`) and sets `Secure = !development || context.Request.IsHttps`; the "non-nullable environment" sentence now names it beside the UI-side check.
3. The plain-check inventory adds the Development-only anonymous gRPC reflection mapping
   (`ServiceHostApplicationExtensions.cs`) and the Blazor pipeline's Development branch, which
   installs `UseExceptionHandler("/Error", createScopeForErrors: true)` only outside Development
   (`BlazorWebHostExtensions.cs`). The out-of-scope paragraph adds the key-ring-at-rest
   startup warning that the Azure and Google Cloud data protection registrations skip in
   Development (`AzureDataProtectionExtensions.cs`, `GoogleCloudDataProtectionExtensions.cs`). The Decision now states which gates' own
   documentation cites the EF gate or this record, and that the AI endpoint rule applies only when
   `Ai:Enabled` is true (`AiSettings.cs`); the Rationale and Trade-offs name the two
   nullable plain checks.
4. The closing-case test paragraph adds the webhook gate's null-environment test
   (`DnsWebhookTargetValidatorTests.cs`, assertion).
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The rule, the five fail-closed gates and the other plain checks are
unchanged; two plain checks changed in behavior.

1. `MapCommonOpenApi` is no longer gated on `!IsProduction()`: it maps the document only when the host is
   Development or `OpenApi:ExposeOutsideDevelopment` is true (default false; `OpenApiEndpointExtensions.cs`,
   `MapOpenApi().AllowAnonymous()`), shipped in MMCA.Common v1.332.0. The paragraph naming it as the one
   mapping outside the rule is replaced by a plain-check bullet that names the configuration opt-in as the one
   exception to the rule (a bare boolean that maps the anonymous document in any environment and logs no
   startup warning), and the ADR-046 gloss under Related is updated. No `!IsProduction()` mapping remains in
   the inventory.
2. The culture cookie now sets `Secure = !app.Environment.IsDevelopment() || context.Request.IsHttps`
   (`WebApplicationExtensions.cs`, suppression naming the `SessionCookieJar` rule),
   shipped in MMCA.Common v1.321.0, so the cookie bullet describes it as taking the session cookies'
   shape rather than as a separate rule.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The rule, the five gates the record named and the existing
plain checks are unchanged in behavior; the inventory missed one fail-closed gate, one nullable
plain check and one out-of-scope notice, and the count of nullable plain checks was wrong.

1. The Decision adds a sixth fail-closed gate: `JwtKeyStrengthValidator` fails options validation on a key
   below the strength floor outside Development and only logs a warning and passes when
   `environment?.IsDevelopment() == true` (`JwtKeyStrengthValidator.cs`), its environment an optional
   constructor argument documented as never Development when absent. The same gate covers the JWKS keys (the
   current key while publishing and every `Jwks:AdditionalKeys` entry) through `JwksKeyStrengthValidator`,
   which takes the same optional environment and decides through the shared static `Outcome`
   (`JwksKeyStrengthValidator.cs`). The closing-case test paragraph notes that its tests run through host
   startup, the signing-key floor in Production and Development (`JwtKeyStrengthStartupTests.cs`) and the
   JWKS-key floor in Production, and do not cover the null case, although `Outcome` is a static function whose
   null case is assertable; the Rationale counts it among the static resolvers.
2. The plain-check inventory adds the MiniProfiler results routes, authorized only when
   `GetService<IHostEnvironment>()?.IsDevelopment() == true` (`MiniProfilerExtensions.cs`). With it, three plain checks read a nullable environment (the view-as overlay cookie,
   the UI culture switcher and the MiniProfiler routes), not two; the Decision, Rationale and
   Trade-offs say three.
3. The out-of-scope paragraph adds the RabbitMQ connection notice, a startup warning that reads null
   as not Development and refuses nothing (`RabbitMqConnectionSecurityNoticeService.cs`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The rule, the count of six fail-closed gates and the plain
checks are unchanged; the AI telemetry gate now controls a second relaxation, the out-of-scope paragraph
missed two startup notices and one environment-conditional pipeline step.

1. The AI gate's expression is unchanged but its scope is wider: the Microsoft.Extensions.AI logging
   client, which writes whole prompts and responses at Trace and which `AddMmcaChatClient` previously
   added in every environment, is added only when `IsDevelopmentHost` is true
   (`DependencyInjection.cs`), shipped in MMCA.Common v1.343.0. The Decision bullet names
   both relaxations.
2. The out-of-scope paragraph adds two warn-only notices that read a nullable environment and treat null as
   not Development: the key-ring persistence notice (`KeyRingPersistenceNoticeService.cs`) and the
   origin-signing notice (`OriginSigningNoticeService.cs`). For the second, the environment decides only
   whether the warning is logged; the first is also skipped on Azure App Service
   (`KeyRingPersistenceNoticeService.cs`). ADR-150 owns origin signing and is added to Related.
3. The same paragraph adds the Blazor pipeline's response compression, skipped in Development for hot reload
   (`BlazorWebHostExtensions.cs`). 4. The code references in this ADR were re-checked against the source.

## Related
[ADR-070](070-fail-fast-configuration-contract.md) (binds and validates settings at startup; this
record governs when a validated setting may be honored),
[ADR-023](023-security-response-headers.md) (the HSTS and CSP posture relaxed here),
[ADR-082](082-two-tier-cors-posture.md) (the two CORS policies this selects between),
[ADR-120](120-governed-chat-client-boundary.md) (the chat client whose prompt and completion
telemetry and logging the AI gate restricts), [ADR-024](024-push-notifications.md) (the notification use case
whose email channel rides the SMTP transport gated here),
[ADR-027](027-multi-locale-i18n.md) (the pseudo-locale that is Development-only),
[ADR-046](046-http-api-versioning.md) (the OpenAPI document mapped in Development or by explicit opt-in),
[ADR-041](041-observability-and-telemetry.md) (the Serilog level and file sink named out of scope),
[ADR-150](150-authenticated-origin-on-background-hops.md) (origin signing, whose inactive-signing
notice is named out of scope).
