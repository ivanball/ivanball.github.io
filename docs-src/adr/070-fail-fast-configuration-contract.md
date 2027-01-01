# ADR-070: Fail-Fast Configuration Contract

## Status
Accepted (2026-08-07). Revised 2026-08-14 (source citations re-anchored). Revised 2026-08-23
(inventory re-counted after the password-reset vertical and the opt-in feature waves: twelve validated
chains in the Infrastructure package and sixteen framework registrations in all, six framework
bindings deliberately off the chain, and a custom `IValidateOptions<T>` in use). Revised 2026-08-31
(the two host-owned sections now bind through the shared `AddModuleHost` call in seven of the eight
hosts instead of an inline chain per host; source citations re-anchored). Revised 2026-09-01
(inventory re-counted: fifteen validated chains in the Infrastructure package and twenty framework
registrations in all, eight framework bindings deliberately off the chain, and two custom
`IValidateOptions<T>` in use; source citations re-anchored). Revised 2026-09-03 (the two cache sections
are reached through the `AddCaching` call `AddInfrastructure` makes rather than an opt-in method, so
eleven of the fifteen Infrastructure chains ship to every host and four are opt-in; the exception count
in the consumer-host paragraph corrected to eight; source citations re-anchored). Revised 2026-09-19
(inventory re-counted after the internal-commands, two-factor, email-confirmation, stored-permission-grant,
AI, CSP and health-report-cache waves: nineteen validated chains in the Infrastructure package, twelve of
them reaching every host and seven opt-in, and twenty-seven framework registrations in all; nine framework
bindings deliberately off the chain; two settings types implementing `IValidatableObject` and three custom
`IValidateOptions<T>` in use). Revised 2026-09-25 (both Identity `AuthenticationService` classes take
their two `IOptions<T>` injections directly; neither app has a settings carrier class any longer).
Revised 2026-10-01 (inventory re-counted: thirty-one framework registrations; three `IValidatableObject`
types and four custom validators; source citations re-anchored). Revised 2026-10-06 (inventory re-counted:
thirty-three framework registrations with `SecurityHeadersSettings` and `SameOriginApiProxySettings` now on
the chain, eleven framework bindings deliberately off it, five custom `IValidateOptions<T>`, and each
Identity `AuthenticationService` now takes a single `IOptions<T>`; source citations re-anchored).
Revised 2026-10-07: `LegalAcceptanceOptions` now states its off-chain reason in a comment at the call
site rather than only in XML remarks, and anchors were refreshed after the v1.233.0 release.
Revised 2026-10-21: inventory re-counted to thirty-five framework registrations (`ServiceTokenSettings`
and the `DefaultSchemeGuard` marker added), four `IValidatableObject` types and six custom validators
(`GatewaySettingsValidator` added), seven ADC Application injections, and get-only collections noted
on `SameOriginApiProxySettings`; source citations re-anchored.
Revised 2026-10-26: inventory re-counted to thirty-seven framework registrations (the
`CloudAdapterTripwireOptions` and `HostIntegrationTripwireOptions` startup-tripwire markers added),
eight custom validators, and fifteen framework exceptions now that the cloud adapter packages bind six
vendor sections off the chain in place of `NativePushSettings` and `FileStorageSettings`; source
citations re-anchored; the `NativePush:Enabled` tripwire also fails an incomplete push section, the SNS
and FCM push settings bind only once push is enabled and complete, and registration-time `Get<T>()`
reads never placed in the container are stated as outside the exception inventory.
Revised 2026-10-28: Store's Sales module now binds eight validated sections, its Application layer names
thirteen `IOptions` injections, and its Sales Infrastructure readers include `StripeTaxCalculator` and
`PaymentReconciliationSettingsValidator`; source citations re-anchored.
Revised 2026-11-04: `JwksSettings` now implements `IValidatableObject` (MMCA.Common 1.277.0), so five
settings types use it, and the `TokenService` constructor anchors moved; see Revision below.
Revised 2026-11-23: inventory re-counted to forty-five framework registrations (twenty-five in the
Infrastructure package with `ViewAsSettings` and four opt-in chains added, plus `PasskeySettings`,
`McpSettings` and the Application `WebhookSettings` outside it) and eleven custom validators; the
`CloudAdapterTripwire` also fails `Passkeys:Enabled` and `MachineClients:Enabled` without their
registration calls; `SignInSettings` takes the retired `UiReadCacheOptions` place among the framework
exceptions and `MultiFactorAuthorizationSettings` makes them sixteen; consumer hosts take the escape five
times and ADC's Conference module once; Store's Sales module binds six
sections; the service hosts reach `AddModuleHost` through `AddMmcaServiceHost`; fourteen framework
Application classes read `IOptions`; source citations re-anchored.
Revised 2026-12-06: inventory re-counted to fifty framework registrations (twenty-eight in the
Infrastructure package with `InboxSettings`, `NotificationSettings` and `CacheKeyPrefixOptions` added,
twenty-two outside it with the Application `NotificationSettings` registration and the
`GcsFileStorageSettings` client check added) and seventeen custom validators; `AddModuleHost` puts only
`ApplicationSettings` on the chain and all eight hosts, Helpdesk included, reach it; the framework
exceptions are fifteen (`CacheKeyPrefixOptions` and `GcsFileStorageSettings` left, `InAppDiagnosticsOptions`
joined, `MultiFactorAuthorizationSettings` now states its reason); Store's Sales module binds seven
sections and its Application layer names twenty `IOptions` injections; source citations re-anchored.
Revised 2026-12-08: the `CloudAdapterTripwire` also fails `AuditTrail:Enabled` without `AddAuditTrail`;
consumer hosts take the escape seven times and no consumer module does (`SessionizeSettings` is now on
the chain); ADC's Application layer names eighteen `IOptions` injections across sixteen classes;
`SmtpEmailSender` has one constructor; ADC's web host reaches `/client-config` through
`UseMmcaBlazorWebPipeline`; source citations re-anchored.
Revised 2026-12-18: inventory re-counted to fifty-one framework registrations and eighteen custom
validators (`OriginSigningSettings` added, reaching every host; ADR-150 owns it); `McpSettings` is read
through `IOptionsMonitor<T>`, so its per-tool entries (not `Mcp:Enabled`) take effect on a reload; more
setter-bearing types are named, as are the overloads that take settings built in code; source citations
re-anchored.
Revised 2026-12-24 (MMCA.Common v1.353.0): `MultiFactorAuthorizationSettings` lives in the Application
package and has a reader there, so sixteen framework Application classes name `IOptions`; see Revision
(2026-12-24).
Revised 2027-01-01: inventory re-counted to fifty-three framework registrations and nineteen custom
validators (`BackgroundWorkSettings` and `BrowserHostTenantSettings` added); `BackgroundWorkSettings` is the
second section read through `IOptionsMonitor<T>`; one consumer module (Helpdesk's Identity) takes the escape,
with no reason at the binding; Store's Sales module binds nine sections and its Application layer reads more
of them; an unknown store time zone fails at startup in Store's Catalog module only.

## Context
Every host in the workspace reads a dozen or more configuration sections: connection strings, SMTP,
JWT key material, outbox tuning, message-bus provider, module enablement, page-size limits. A settings
value can go wrong in two places. It can be discovered at **first use**, where a missing SMTP host
becomes a 500 on the first password-reset mail and an unparseable outbox interval becomes a background
loop that never drains, both on a replica that already passed its readiness probe and is taking live
traffic. Or it can be discovered at **boot**, where the host refuses to start and the platform never
routes to it.

Nothing in the record decided which. ADR-025 gates a replica out of rotation until warm-up has had its
chance, but warm-up runs only on a host that started. ADR-031 decides that feature flags are read from
configuration without saying what happens when the section is absent. ADR-061 decides where a secret
*value* comes from at runtime, not what a host does when the value never arrives.

A second, related question had no recorded answer: how code below the host reaches a bound setting. The
options pipeline is a Microsoft.Extensions.Options concern, and a layer that is supposed to be free of
hosting concerns taking an `IOptions<T>` constructor parameter drags that pipeline into it.

## Decision
**Bind every settings section through a validating chain that runs at startup, and read the bound
value through `IOptions<T>` of the concrete settings class** (two sections, `McpSettings` and
`BackgroundWorkSettings`, are read through `IOptionsMonitor<T>` instead; see below).

- **One binding shape, used everywhere.**
  `AddOptions<T>().Bind(configuration.GetSection(T.SectionName)).ValidateDataAnnotations().ValidateOnStart()`
  is the required form (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`).
  `.BindConfiguration(T.SectionName)` is the accepted shorthand for the `Bind(GetSection(...))` step and
  is what Store's Sales module uses for all nine of the sections it binds
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/SalesModule.cs`).
  `ValidateOnStart()` is the load-bearing link: without it the annotations are evaluated lazily on first
  resolution, which is exactly the first-use failure the contract exists to prevent.
- **The framework owns the base set.** Twenty-nine sections are bound on this chain in the Infrastructure
  package (four drop `ValidateDataAnnotations()`: `MachineClientSettings`, `CacheKeyPrefixOptions` and
  `OriginSigningSettings` rely on a validator class, `BackgroundWorkSettings` on a strict bind and an inline
  delegate; see Rationale). Twenty-seven sit in its
  `DependencyInjection` partial class, which spans nine files: `DependencyInjection.cs` and its `.Caching`,
  `.Auth`, `.Jobs`, `.Notifications`, `.FeatureFlags`, `.MachineClients`, `.Persistence` and `.Messaging`
  parts (the last holds `AddBrokerMessaging`, `DependencyInjection.Messaging.cs`, which reads the `MessageBus`
  section back with a plain `Get<MessageBusSettings>()` to pick the transport; the validated chain for that
  section is the one in `AddInfrastructure`). The other two sit in the package's webhook registration and its
  origin signing registration (both below). Eleven sit directly inside `AddInfrastructure` (the method
  starting at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`;
  `ConnectionStringSettings`, `SmtpSettings`, `PersistenceSettings`, `OutboxSettings`, `InboxSettings`,
  `LoginProtectionSettings`, `PasswordResetSettings`, `RefreshSessionSettings`, `ViewAsSettings`,
  `MessageBusSettings`, `JwksSettings`), a twelfth arrives through the private `AddInternalCommands` helper
  that `AddInfrastructure` calls: `InternalCommandsSettings` (`DependencyInjection.Jobs.cs`), a thirteenth,
  `OriginSigningSettings` (`Messaging/OriginSigning/OriginSigningRegistration.cs`), arrives through the
  `AddOriginSigning` call that the same helper makes first (`DependencyInjection.Jobs.cs`), and three more
  arrive through the `services.AddCaching(configuration)` call that `AddInfrastructure` itself makes:
  `CacheKeyPrefixOptions` (`DependencyInjection.Caching.cs`, with its validator), `CacheSettings` and
  `QueryCachePipelineSettings`. `AddBrokerMessaging` makes the same `AddOriginSigning` call on a broker
  provider (`DependencyInjection.Messaging.cs`), and the helper returns early when the signer is already
  registered (`OriginSigningRegistration.cs`), so the chain is registered once.
  [ADR-150](150-authenticated-origin-on-background-hops.md) owns origin signing; the consequence here is that
  an unusable signing configuration stops the host at startup instead of surfacing on the first background
  hop. A seventeenth, `BackgroundWorkSettings`, arrives through the private `AddBackgroundWorkHold` helper
  (`DependencyInjection.Jobs.cs`), which `AddInternalCommands` and `AddBrokerMessaging` both call and which
  likewise registers its chain once. It binds with `ErrorOnUnknownConfiguration`, so a misspelled key fails the
  start as an unknown kind of work does, instead of reading as "nothing is held";
  [ADR-151](151-holding-background-work-back-after-a-restore.md) owns the section. Those seventeen reach every
  host that registers the package, and so does a thirtieth Infrastructure registration that binds no section: `AddInfrastructure` puts a `CloudAdapterTripwireOptions` marker on the
  chain (`DependencyInjection.cs`, with its validator and the reason there, and the passkey, machine-client
  and audit-trail reasons at `Configuration/CloudAdapterTripwire.cs`) so that a host fails at startup when its
  configuration switches on a capability whose registration call is missing: `NativePush:Enabled` while the
  push sender is still the inert core default (no adapter call was made, or the call was made but its push
  section is incomplete, so it returned early), `Passkeys:Enabled` with no passkey ceremony registered,
  `MachineClients:Enabled` with machine clients not registered, or `AuditTrail:Enabled` with no
  `AddAuditTrail` call, so the `AuditTrailSaveChangesInterceptor` is not registered
  (`CloudAdapterTripwire.cs`). The remaining twelve sit in opt-in registration methods a host calls only when
  it wants the feature: `SchedulerSettings` in `AddScheduledJobs` (`DependencyInjection.Jobs.cs`),
  `TwoFactorSettings` in `AddTwoFactorAuthentication` (`DependencyInjection.Auth.cs`),
  `EmailConfirmationSettings` in `AddEmailConfirmation` (`DependencyInjection.Auth.cs`), `SignInLinkSettings`
  in `AddSignInLinks` (`DependencyInjection.Auth.cs`), `PermissionGrantSettings` in
  `AddStoredPermissionGrants` (`DependencyInjection.Auth.cs`), `AuditTrailSettings` in `AddAuditTrail`
  (`DependencyInjection.Jobs.cs`), `TenancySettings` in `AddMultiTenancy` (`DependencyInjection.cs`),
  `NotificationSettings` in `AddNotificationInfrastructure` (`DependencyInjection.Notifications.cs`),
  `PushNotificationSettings` in `AddPushNotifications` (`DependencyInjection.Notifications.cs`),
  `FeatureFlagOverrideSettings` in `AddReloadableFeatureFlags` (`DependencyInjection.FeatureFlags.cs`),
  `MachineClientSettings` in `AddMachineClients` (`DependencyInjection.MachineClients.cs`), and
  `WebhookSettings` in `AddWebhooks`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs`). The
  three cache sections take the chain only when the caller passes configuration: `AddCaching` takes an
  optional `IConfiguration` (`DependencyInjection.Caching.cs`) and, called without one, registers
  `CacheSettings` and `QueryCachePipelineSettings` unbound and no `CacheKeyPrefixOptions` at all, so
  `IOptions<T>` resolves to the compiled-in defaults instead of failing a caller that configures no cache
  section at all. Twenty-three more registrations sit outside the Infrastructure package, nineteen of them on a
  bound section: `IdempotencySettings`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`), `JwtSettings`, bound inside
  `AddCommonAuthentication`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`),
  `RateLimitingSettings`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`),
  `ApiSettings` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`),
  `SecurityHeadersSettings`, bound by the Aspire hosting package's `AddCommonSecurityHeaders`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs`),
  `GatewayRateLimitingSettings`, bound by the Aspire hosting package's `AddGatewayRateLimiting`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs`),
  `GatewaySettings`, bound by the Gateway package's `AddMmcaGateway`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewayReverseProxyExtensions.cs`), `AiSettings`
  (`MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`), `PasskeySettings`, bound by the opt-in
  Passkeys package's `AddPasskeys`
  (`MMCA.Common/Source/Core/MMCA.Common.Passkeys/PasskeysServiceCollectionExtensions.cs`), `McpSettings`,
  bound by the Mcp package (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs`),
  `ContentPolicySettings`
  (`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/GuardrailServiceCollectionExtensions.cs`),
  `BlazorCspSettings` (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs`),
  `BrowserHostTenantSettings`, bound once per host in the same file by the `AddTenantFromBrowserHost` client
  builder extension that Helpdesk's web host chains onto its server-side API clients
  ([ADR-073](073-multi-tenancy-model.md) owns the mapping from browser host to tenant),
  `SameOriginApiProxySettings`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyServiceExtensions.cs`),
  `BlazorCircuitLimitSettings`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/BlazorCircuitLimitExtensions.cs`),
  `UiRateLimitingSettings`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hardening/UiRateLimitingExtensions.cs`),
  `HealthReportCacheOptions`, bound by the Aspire hosting package
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs`), `ServiceTokenSettings`, bound once
  by a private helper that both of the gRPC package's `AddServiceTokenClient` and
  `AddServiceTokenAuthentication` call
  (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs`),
  and `GcsFileStorageSettings`, which the Gcp package's `AddGoogleCloudStorage` binds without validation
  (below) and then, once the section names a bucket, puts on the chain with a `.Validate<StorageClient>(...)`
  delegate, so a Cloud Storage client that cannot be built fails the boot rather than every upload
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs`, which also gives the
  reason). Four more bind no section. The Application package's `AddWebhookDelivery()` puts `WebhookSettings`
  on the chain a second time as a bare `AddOptions<WebhookSettings>().ValidateOnStart()` beside its
  `WebhookRegistrationValidator`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Webhooks.cs`). It is the same options
  type and section that the Infrastructure `AddWebhooks` binds with the full chain, and the validator fails
  the host unless a subscription store is registered, which in practice means `AddWebhooks` ran
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/WebhookRegistrationValidator.cs`), so in a
  working host the annotations check that section too. The Application package's notification registration
  does the same for `NotificationSettings`: a bare `AddOptions<NotificationSettings>().ValidateOnStart()`
  beside its `NotificationRecipientProviderValidator`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`), which fails the
  host, naming the registration, when no recipient provider is registered, while the annotations come from the
  Infrastructure `AddNotificationInfrastructure` chain on the same type. The gRPC file's
  `AddServiceTokenAuthentication` puts a `DefaultSchemeGuard` marker type on the chain so that a service-token
  scheme which became the default authentication scheme fails the host at startup, and the Aspire hosting
  package's `AddServiceDefaults` puts a `HostIntegrationTripwireOptions` marker on it
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`, with its validator and the reason there) so
  that configuration asking for a vendor integration whose adapter call was never made (for example an
  Application Insights connection string with no exporter, a vault URI with no configuration source, a
  key-ring blob with no DataProtection sink) fails the host at startup
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`, with its thirteen
  integration checks). Fifty-three framework registrations in all (the two `WebhookSettings` registrations name
  one options type and one section, and so do the two `NotificationSettings` registrations).
- **Each service host adds one of its own**, `ApplicationSettings`, and all eight hosts across the three
  application repos reach it through one shared framework call rather than an inline copy:
  `AddModuleHost` binds and validates the section before it builds the host's `ModuleLoader`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/ModuleHostExtensions.cs`, the method
  starting). `ModulesSettings` is not on the chain: `AddModuleHost` reads it eagerly with
  `Get<ModulesSettings>()` and returns it in the `ModuleHostContext`, from which the
  caller hands it to `AddAPI`
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`, `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`); the `ModuleLoader` it builds takes no settings. It never registers
  `IOptions<ModulesSettings>`, since nothing resolves it and the type carries no annotations, so like the
  other registration-time reads below it sits outside the exception inventory.
  ADC's four services and Store's three reach `AddModuleHost` through the
  composed service-host start-up of the `MMCA.Common.ServiceHost` package: each calls
  `builder.AddMmcaServiceHost` (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`, `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`), which calls `AddModuleHost`
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`, the method
  starting). The Helpdesk monolith seed calls `builder.AddModuleHost` itself
  (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`), so no host writes the chain out.
  Modules may add their own sections on the same chain, as Store's Sales module does for
  Stripe.
- **Validation is data annotations, extended by `IValidatableObject` where a rule spans fields.**
  `JwtSettings` marks `Issuer` and `Audience` `[Required]`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs`) and implements
  `IValidatableObject` so key material is checked conditionally on the selected algorithm:
  RS256 (the default) and PS256 demand `RsaPrivateKeyPem`, ES384 demands `EcPrivateKeyPem`, and HS256
  demands a `SecretForKey` that is Base64 decoding to at least 32 bytes.
  `ValidateDataAnnotations()` invokes that method, so a host configured for
  RS256 with no private key fails to boot rather than failing to sign its first token.
- **`IOptions<T>` of the concrete settings class is the resolution surface, with two exceptions.** Code
  that needs a bound section takes it at the point of use: `TokenService` takes `IOptions<JwtSettings>`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs`) beside an optional
  `IOptions<JwksSettings>` that names the signing key in the token's `kid` header,
  `SmtpEmailSender`'s single constructor (`.../Mail/SmtpEmailSender.cs`) takes `IOptions<SmtpSettings>`, `RepositoryFactory` takes
  `IOptions<ApplicationSettings>`
  (`.../Persistence/Repositories/Factory/RepositoryFactory.cs`), and `EntityControllerBase` resolves
  the same options per request in its `MaxPageSize` and `MaxExportRows` accessors
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`).
  The first exception is `McpSettings`: the MCP tool filters read
  `IOptionsMonitor<McpSettings>.CurrentValue` on every `tools/list` and `tools/call`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolGovernance.cs`), so a configuration
  reload that disables a tool or changes its permit count takes effect without a restart. Only the `Tools`
  entries reload: `Mcp:Enabled` is read once, at registration (`McpHostingExtensions.cs`), and
  decides whether the endpoint is mapped, so a reload cannot turn the endpoint on or off.
  The second is `BackgroundWorkSettings`: `ConfiguredBackgroundWorkHold` reads
  `IOptionsMonitor<BackgroundWorkSettings>.CurrentValue` on every call
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/ConfiguredBackgroundWorkHold.cs`), so
  a reload lifts the hold without a restart. A reload can also set it, for the services that ask before every
  cycle; one that brings an invalid value makes the read throw, which counts as every kind held until the
  value is corrected. Neither stops a message receiver that already runs: it asks once, before its first
  message, and goes on until the next start
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/IBackgroundWorkHold.cs`).
  Most settings classes declare `get`/`init` members
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Mail/SmtpSettings.cs`), so the value a
  consumer reads is one it cannot rebind, and there is no second type per section to keep in step with
  the class the chain binds and validates. Eight bound framework types keep a public setter:
  `ModuleSettings.RemoteDependencies`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ModuleSettings.cs`, with no analyzer
  suppression in the file because CA2227 is off repo-wide, `MMCA.Common/.editorconfig`), every scalar member of
  `SameOriginApiProxySettings`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxySettings.cs`; its two collections, `AdditionalTokenIssuingPaths` and `MaxRequestBodySizeByPath`, are get-only; `GatewayAddress` is filled in by a `PostConfigure` at
  `SameOriginApiProxyServiceExtensions.cs`), `RegistrationSettings.CollectAddress`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Settings/RegistrationSettings.cs`),
  `SignInSettings` (`.../Common/Settings/SignInSettings.cs`), `SecurityHeadersSettings`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs`), `McpSettings.Enabled`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpSettings.cs`, with both members of its nested
  `McpToolSettings`, `McpToolSettings.cs`), `BrowserHostTenantSettings.HeaderName`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/BrowserHostTenantSettings.cs`, with both members
  of its nested `BrowserHostTenantEntry`, `BrowserHostTenantEntry.cs`; its `Hosts` list is get-only), and the
  three scalar members of
  `OriginSigningSettings`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningSettings.cs`). Six
  options types that are registered with `AddOptions` but bind no section, because a host sets them in
  code, also carry setters: `SessionCookieSettings`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/SessionCookies/SessionCookieSettings.cs`), the three members of `OwnerOrAdminFilterOptions`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/OwnerOrAdminFilterOptions.cs`), which a host sets with `services.Configure` in code, `FallbackAuthorizationOptions.Enabled`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/Fallback/FallbackAuthorizationOptions.cs`),
  `InAppDiagnosticsOptions`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Diagnostics/InAppDiagnosticsOptions.cs`), `OfflineWriteQueueOptions` (`.../Services/Offline/OfflineWriteQueueOptions.cs`)
  and `FeatureFlagAdminUIOptions.Sources` (`.../Services/Administration/FeatureFlagAdminUIOptions.cs`).
  Consumer settings follow the same split: ADC's `SpeakerPhotoSettings` binds `SpeakerPhotoAllowedHosts`
  as `init`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/SpeakerPhotoSettings.cs`)
  but keeps a public setter on `StorageServiceUri`, which the Conference service host fills in
  with a `Configure` from `FileStorage:ServiceUri`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`).
- **Fifteen exceptions in the framework, eleven of them on one shared reason: an absent section is a working
  default, not a misconfiguration.** `LayoutSettings` binds with `AddOptions().Bind()` and nothing after it
  for that reason: it is optional footer copy
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`, where the reason is given), and
  four sections registered beside it bind exactly the same way, each with its reason in a comment beside the
  binding: `LegalSettings` (an absent section leaves every legal link empty), `RegistrationSettings` (an
  absent section keeps every register-page block), `SignInSettings` (an absent section offers no new sign-in
  action and keeps the link to the password reset), and `NotificationBellOptions` (an absent section leaves the compiled-in defaults).
  `LegalAcceptanceOptions` binds the same way inside the opt-in `AddLegalAcceptance`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`), because its one setting
  has no invalid value (any version string turns the feature on, null or whitespace turns it off); the reason
  sits in a comment at the call, and the method's XML remarks add that registration asks for acceptance only
  while `Legal:CurrentTermsVersion` is set. The cloud adapter packages bind their six vendor sections with a
  bare `AddOptions<T>().Bind(...)` and no validation, in one of two orders. The four file-storage and hub
  methods bind first and then read the section back: `AzureBlobFileStorageSettings`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs`, read back),
  `AzureNotificationHubSettings` (the same file, read back), `S3FileStorageSettings`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs`, read back) and
  `GcsFileStorageSettings` (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs`,
  read back). The SNS and FCM push methods reverse the order: they read the section first, return early unless
  `NativePush:Enabled` is true and the section is complete, and only then bind `SnsNativePushSettings`
  (`AwsServiceCollectionExtensions.cs`) and `FcmNativePushSettings` (`GcpServiceCollectionExtensions.cs`), so
  with push off those two register no options at all. Either way each method turns itself into a no-op when
  its section is absent or incomplete, so a host registers it unconditionally and switches the feature on by
  configuration alone. Five of the six stay off the chain entirely and count here; `GcsFileStorageSettings`
  takes the client check listed above once its section names a bucket, so it counts among the registrations
  instead. For the five, the one guard is the `CloudAdapterTripwireOptions` marker above: a host that sets
  `NativePush:Enabled` while `INativePushSender` is still `NullNativePushSender` fails at startup, whether it
  made no adapter call or made one whose push section is incomplete (the check at
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`, whose message
  names both causes; the same validator collects the passkey, machine-client and audit-trail failures and
  reports every failure together), so an incomplete push section with push switched on fails the host rather
  than becoming a silent no-op, while file storage is deliberately unchecked because a `FileStorage` section
  is routinely shared configuration and the core default fails every upload loudly instead.
  `DataSourcesSettings` is the one exception with a mechanical rather than a policy reason: it is constructed
  directly from the section rather than through `AddOptions`, because a root-level dictionary section does not
  bind through the options pipeline
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), and it still counts because
  the result is registered for runtime resolution. A plain `Get<T>()` that a registration method uses only to
  decide what to register, and never puts in the container, is not an exception. Like the
  `Get<MessageBusSettings>()` above, such reads run while the host registers its services, among them those of
  `RdsIamAuthenticationSettings`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs`),
  `CloudSqlIamAuthenticationSettings`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs`),
  `AzurePostgreSqlEntraAuthenticationSettings` and `AzureRedisEntraAuthenticationSettings`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs`), and the broker
  transport settings `AmazonSqsTransportSettings`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTransport.cs`),
  `AzureServiceBusTransportSettings`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs`) and
  `PostgreSqlTransportSettings`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`).
  What the registration method itself checks (a half-set key pair, a Service Bus transport with no namespace,
  a PostgreSQL connection string that would send a token in clear, `AzureServiceCollectionExtensions.cs`)
  therefore fails registration rather than first use. The Redis method checks no connection string: one that
  carries a password or sets `ssl=false` fails later, when its connection is configured
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Redis/AzureRedisEntraAuthenticationConfigurator.cs`).
  `OwnerOrAdminFilterOptions` is the thirteenth and keeps more of the chain than the rest: it binds no section
  (hosts set it in code), is registered with `ValidateDataAnnotations()` and drops only `ValidateOnStart`,
  because its required `BypassRole` has no framework default (the framework knows no role names), so
  validating at startup would fail every host that never applies the filter, while validating on first resolve
  puts the annotation message in front of the host that actually uses it
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`). `InAppDiagnosticsOptions` is the
  fourteenth and takes a similar posture: it binds no section (`AddInAppDiagnostics` takes an optional
  configure callback), and its source-generated `InAppDiagnosticsOptionsValidator` checks the `[Range]` on
  `Capacity` when the options are first read, with no `ValidateOnStart`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Diagnostics/DependencyInjection.cs`); its comment
  says when the check runs but not why it skips startup. `MultiFactorAuthorizationSettings` is the fifteenth:
  it is bound inside a `Configure<IServiceProvider>` delegate with no `ValidateDataAnnotations()` and no
  `ValidateOnStart()`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/AuthorizationExtensions.cs`, in the private
  `AddMultiFactorRoleRequirement`), and its comment states the reason: the settings carry one role list and no
  annotations, and every value, the empty default included, is valid (empty means the rule is off).
- **Consumer hosts take the same escape seven times, and write the reason at the call site.** ADC's Engagement
  service binds `PointsSettings` (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`),
  `CheckInSettings`, `TicketSettings` and `VerifiedParticipantSettings` (a missing section keeps the
  verified-participant rule on, the safe value) without `ValidateOnStart`: the defaults are working values
  and, for points, an explicit zero is the documented per-rule kill switch, so no value an organizer could set
  should stop that host from booting mid-conference. ADC's Conference service binds `RoomCheckInSettings` the
  same way (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`) and `SpeakerPhotoSettings` with
  a `Bind` and a `Configure` that adds the service's own blob host (a missing section is the safe default),
  and its Identity service binds `InviteEmailSettings`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`; an unset app-store link is left out of the
  invitation email). ADC's Conference module does not take it: it puts `SessionizeSettings` on
  the chain with an inline `.Validate(...)` that fails a non-positive response ceiling at startup
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs`). All seven
  host bindings follow the rule the framework's own exceptions follow: an exception is legitimate when the section has no
  invalid value, and the reason belongs in a comment beside the binding rather than left to be inferred from
  its absence. One consumer module takes the escape without meeting that rule: Helpdesk's Identity module binds
  `FirstAdministratorSettings` with `BindConfiguration` alone and no comment
  (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Infrastructure/DependencyInjection.cs`). An
  absent email or password there means no account is made, and a value the account rules refuse is logged by
  `FirstAdministratorSeeder` while the host keeps running
  (`.../Persistence/Seeding/FirstAdministratorSeeder.cs`).

**Every layer reads a bound section the same way**, the two monitor readers above aside.
Inside Infrastructure and API that is a constructor or per-request `IOptions<T>`: `OutboxProcessor`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`),
`BrokerEventBus` (`.../Messaging/BrokerEventBus.cs`), `LoginProtectionService`
(`.../Auth/LoginProtectionService.cs`), `RsaJwksProvider` (`.../Auth/RsaJwksProvider.cs`),
`SQLServerDbContext` (`.../Persistence/DbContexts/SQLServerDbContext.cs`), and `IdempotencyFilter`,
which resolves `IOptions<IdempotencySettings>` per request
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyFilter.cs`), and so does the
framework's `/client-config` minimal-API handler, which reads `IOptions<ApiSettings>`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/ClientConfig/ClientConfigEndpointExtensions.cs`)
and which the shared Blazor web pipeline maps
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`) when ADC's
web host calls `app.UseMmcaBlazorWebPipeline`
(`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`). Consumer code reads its own sections the
same way: Store's Sales Infrastructure in `StripeClientFactory.cs`, `StripePaymentService.cs`, `StripeResiliencePipeline.cs`, `StripeWebhookRegistrationService.cs`,
`StripeTaxCalculator.cs`, `PaymentReconciliationService.cs` and
`PaymentReconciliationSettingsValidator.cs`.

The Application layer names the options pipeline too, and the framework names it in sixteen of its
own classes, fifteen by constructor injection and one by resolving it from a scope: `AuthenticationServiceBase<TUser>` takes an optional
`IOptions<EmailConfirmationSettings>`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`),
`UserAdministrationRules` takes an optional `IOptions<MultiFactorAuthorizationSettings>`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Administration/UserAdministrationRules.cs`),
`AuthSessionIssuer` takes `IOptions<RefreshSessionSettings>`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs`),
`ViewAsService` takes `IOptions<ViewAsSettings>` (`.../Auth/ViewAs/ViewAsService.cs`),
`MachineClientService` takes `IOptions<MachineClientSettings>`
(`.../Auth/MachineClients/MachineClientService.cs`), `PasskeyService` takes
`IOptions<PasskeySettings>` (`.../Auth/Passkeys/PasskeyService.cs`),
`AuthenticationValidators` takes an optional `IOptions<LegalAcceptanceOptions>`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationValidators.cs`), the two
sign-in-link bases take `IOptions<SignInLinkSettings>`, `SendSignInLinkHandlerBase`
(`.../Users/UseCases/SignInLinks/SendSignInLinkHandlerBase.cs`) and `RedeemSignInLinkHandlerBase`
(`.../Users/UseCases/SignInLinks/RedeemSignInLinkHandlerBase.cs`), three webhook classes read
`IOptions<WebhookSettings>`, `DeliverWebhookInternalCommandHandler`
(`.../Webhooks/Delivery/DeliverWebhookInternalCommandHandler.cs`) and `WebhookSubscriptionService`
(`.../Webhooks/Subscriptions/WebhookSubscriptionService.cs`) in the constructor and
`WebhookFanOutHandler` by resolving it from a scope (`.../Webhooks/Delivery/WebhookFanOutHandler.cs`), the shared
`ForgotPasswordHandlerBase` takes `IOptions<PasswordResetSettings>`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs`),
`SendEmailConfirmationHandlerBase` takes `IOptions<EmailConfirmationSettings>`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/EmailConfirmation/SendEmailConfirmationHandlerBase.cs`),
`DeliverPushNotificationPageInternalCommandHandler` takes `IOptions<NotificationSettings>`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommandHandler.cs`),
and `CachingQueryDecorator` takes an optional `IOptions<QueryCachePipelineSettings>`
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/CachingQueryDecorator.cs`).
ADC adds eighteen injections across sixteen classes, one each in all but two: its Identity
`AuthenticationService` takes the `IOptions<EmailConfirmationSettings>` it forwards to the base
constructor
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs`),
and the rest of Identity adds `ForgotPasswordHandler`
(`.../Users/UseCases/ForgotPassword/ForgotPasswordHandler.cs`), `SendEmailConfirmationHandler`
(`.../Users/UseCases/SendEmailConfirmation/SendEmailConfirmationHandler.cs`), `SendSignInLinkHandler`
(`.../Users/UseCases/SendSignInLink/SendSignInLinkHandler.cs`), and two classes that take two each,
`RedeemSignInLinkHandler` (`IOptions<SignInLinkSettings>` and `IOptions<LegalAcceptanceOptions>`, `.../Users/UseCases/RedeemSignInLink/RedeemSignInLinkHandler.cs`) and
`SendSignInLinkInternalCommandHandler` (`IOptions<SignInLinkSettings>` and `IOptions<InviteEmailSettings>`, `.../Users/UseCases/SendSignInLink/SendSignInLinkInternalCommandHandler.cs`).
Engagement adds `PointsSwitch`, which reads `IOptions<PointsSettings>` on behalf of the point awards
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Points/Services/PointsSwitch.cs`),
`GetLeaderboardHandler` (`.../Points/UseCases/GetLeaderboard/GetLeaderboardHandler.cs`),
`RecordRoomCheckInHandler`, which takes `IOptions<CheckInSettings>`
(`.../CheckIns/UseCases/RecordRoomCheckIn/RecordRoomCheckInHandler.cs`), `VerifiedParticipantGate`
(`.../Participants/VerifiedParticipantGate.cs`), and the two ticket handlers that take
`IOptions<TicketSettings>`, `ClaimTicketHandler` (`.../Tickets/UseCases/ClaimTicket/ClaimTicketHandler.cs`)
and `SendTicketInvitesHandler` (`.../Tickets/UseCases/SendTicketInvites/SendTicketInvitesHandler.cs`).
Conference adds four: three classes that take `IOptions<RoomCheckInSettings>`,
`EventLiveValidationService`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/EventLiveValidationService.cs`),
`GetRoomCheckInCodeHandler` (`.../Events/UseCases/GetRoomCheckInCode/GetRoomCheckInCodeHandler.cs`)
and `RotateRoomCheckInCodeHandler`
(`.../Events/UseCases/RotateRoomCheckInCode/RotateRoomCheckInCodeHandler.cs`), and
`SpeakerPhotoHostPolicy`, which takes `IOptions<SpeakerPhotoSettings>`
(`.../Speakers/Validation/SpeakerPhotoHostPolicy.cs`).
Store adds its own with the same shape, one each in all but two classes: its Identity `AuthenticationService` takes the same single
injection
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs`),
plus
`ForgotPasswordHandler` (`.../Users/UseCases/ForgotPassword/ForgotPasswordHandler.cs`),
`SendEmailConfirmationHandler`
(`.../Users/UseCases/EmailConfirmation/SendEmailConfirmationHandler.cs`),
four Sales classes that take `IOptions<CheckoutRedirectSettings>` alone,
`CreateCheckoutSessionCommandValidator`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/CreateCheckoutSession/CreateCheckoutSessionCommandValidator.cs`),
`GuestCheckOutCommandValidator` (`.../Orders/UseCases/GuestCheckout/GuestCheckOutCommandValidator.cs`),
`GuestCheckoutThrottle` (`.../Orders/GuestCheckoutThrottle.cs`) and `PlacedOrderFinalizer`
(`.../ShoppingCarts/UseCases/CheckOut/PlacedOrderFinalizer.cs`),
`CreateCheckoutSessionHandler`, which takes `IOptions<UnpaidOrderExpirySettings>`
(`.../Orders/UseCases/CreateCheckoutSession/CreateCheckoutSessionHandler.cs`),
the three cart validators that take `IOptions<CustomerOrderLimitsSettings>`, `AddItemCommandValidator`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/ShoppingCarts/UseCases/AddItem/AddItemCommandValidator.cs`),
`ChangeItemQuantityCommandValidator`
(`.../ShoppingCarts/UseCases/ChangeItemQuantity/ChangeItemQuantityCommandValidator.cs`) and
`CheckOutCommandValidator` (`.../ShoppingCarts/UseCases/CheckOut/CheckOutCommandValidator.cs`),
`CheckOutDeadlineScheduler` (`.../ShoppingCarts/UseCases/CheckOut/CheckOutDeadlineScheduler.cs`),
`ExpireUnpaidOrderInternalCommandHandler`
(`.../Orders/InternalCommands/ExpireUnpaidOrderInternalCommandHandler.cs`),
`OrderChargesCalculator`, which takes `IOptions<ShippingSettings>`
(`.../Orders/Charges/OrderChargesCalculator.cs`), the two guest-order senders that take
`IOptions<CheckoutRedirectSettings>`, `SendGuestOrderLinkInternalCommandHandler`
(`.../Orders/InternalCommands/SendGuestOrderLinkInternalCommandHandler.cs`) and
`GuestOrderPlacedNotifier` (`.../Orders/UseCases/GuestCheckout/GuestOrderPlacedNotifier.cs`),
`OrderPaymentFailedSagaHandler`, which is the one site that resolves its
`IOptions<UnpaidOrderExpirySettings>` from a scope rather than taking it in the constructor
(`.../Orders/Saga/OrderPaymentFailedSagaHandler.cs`), two Sales classes that take `IOptions` of the module's
own `StoreTimeZoneSettings`, `OrderEntityQueryService` (`.../Orders/OrderEntityQueryService.cs`) and
`GetSalesFiguresHandler` (`.../Orders/UseCases/SalesFigures/GetSalesFiguresHandler.cs`), the three staff-alert
classes that take `IOptions<StaffAlertsSettings>`, `StaffAlertsJob` (`.../StaffAlerts/StaffAlertsJob.cs`),
`OverdueOrderAlert` (with `IOptions<StoreTimeZoneSettings>` as its second, `.../StaffAlerts/OverdueOrderAlert.cs`)
and `StaffAlertMailer` (with `IOptions<CheckoutRedirectSettings>` as its second,
`.../StaffAlerts/StaffAlertMailer.cs`), and in Catalog three classes that take `IOptions` of Catalog's
`StoreTimeZoneSettings`: `ProductVariantDTOMapper`, optionally
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/DTOs/ProductVariantDTOMapper.cs`),
`SetProductDiscountHandler` (`.../Products/UseCases/SetProductDiscount/SetProductDiscountHandler.cs`)
and `SetVariantDiscountHandler` (`.../Products/UseCases/SetVariantDiscount/SetVariantDiscountHandler.cs`).
Only Helpdesk's Application layer names no `IOptions` at all.

The contract is therefore one rule rather than two: the **fail-fast chain is mandatory for every
section** other than the exceptions recorded above, and **`IOptions<T>` at the point of consumption is
how every layer reads the result** (`McpSettings` and `BackgroundWorkSettings` excepted), Application included. The
injections listed above are conformant, not debt. `PasswordResetSettings` shows what reading
the bound class directly buys: the framework's own base class
takes it and both consumer handlers forward their `IOptions<PasswordResetSettings>` straight into that
base constructor (ADC at
`.../MMCA.ADC.Identity.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandler.cs`, Store at
`.../MMCA.Store.Identity.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandler.cs`), so
what the handler reads is the one instance the host bound and validated at boot, with nothing in
between to fall out of step with it.

## Rationale
- **A boot failure is cheaper than a first-use failure.** A host that will not start is caught by the
  deployment, by a local `dotnet run`, or by CI. A host that starts and fails on the first mail send is
  caught by a user, on a replica the platform already considers healthy.
- **`ValidateOnStart` is the whole point of the chain.** `ValidateDataAnnotations()` alone defers
  evaluation to first resolution, which for a section only a background service reads can be minutes
  after the replica takes traffic. Pairing the two is what converts "configured wrong" into "did not
  start".
- **Validation belongs on the settings type.** Annotations plus `IValidatableObject` keep the rule next
  to the property it constrains, so `JwtSettings` can express "RS256 requires a private key" once instead
  of every host re-checking it.
- **One options type per section, validated at boot.** A read-only alias interface per settings class would be a
  second type to keep in step with the class the chain binds, and a second way for a reader to ask the
  same question. `IOptions<T>` of the concrete class is the surface a consumer sees (only `McpSettings` and
  `BackgroundWorkSettings` are read through `IOptionsMonitor<T>`), the `init`-only
  members (everywhere but the setter-bearing types named above) are what make the value unwritable
  at the point of use, and the validation that ran at boot
  covers every `IOptions<T>` reader because they all read one bound instance. The two
  monitor-read sections are the exception there too: after a reload the monitor builds a new instance and
  validates it then, so the boot validation covers only the first one. The overloads that take settings built in code stay off the chain.
  `AddMmcaGateway(GatewaySettings)` registers the instance with `Options.Create`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewayReverseProxyExtensions.cs`) and checks its
  nested objects while services are registered, and `AddGatewayRoutePolicies(GatewaySettings)`,
  which it calls, checks each named policy there as well
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/RateLimiting/GatewayRoutePolicyExtensions.cs`).
  `AddGatewayRateLimiting(GatewayRateLimitingSettings)` validates the annotations at registration
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs`).
  `AddCommonRateLimiting(RateLimitingSettings)` checks only for null
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`),
  and the permit-count overload forwards to it, so an out-of-range value passed in code is not
  caught at startup. The consumer hosts call the configuration overloads, which are on the chain.
- **One shape makes the contract auditable.** Because every chain ends in `ValidateOnStart()`,
  even where it varies (`BlazorCspSettings` drops `ValidateDataAnnotations()`, `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs`, and so does
  `SameOriginApiProxySettings`, which inserts a `PostConfigure`, `SameOriginApiProxyServiceExtensions.cs`; `ApiSettings` drops it for the source-generated
  `ApiSettingsValidator`, which needs no reflection on a WebAssembly client, `MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`; `CacheKeyPrefixOptions` drops it and relies on its validator, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`, and so does
  `OriginSigningSettings`, `OriginSigningRegistration.cs`, and `BrowserHostTenantSettings`, `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs`; `BackgroundWorkSettings` drops it too, binds with
  `ErrorOnUnknownConfiguration` (the bind itself fails an unknown key or kind name) and carries an inline
  `.Validate(...)` delegate that fails a number naming no kind, `DependencyInjection.Jobs.cs`; `SecurityHeadersSettings` calls `.Bind` only when
  configuration was supplied, `SecurityHeaders.cs`; `RateLimitingSettings`
  writes the chain on one line, `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`; `AiSettings` inserts a `PostConfigure`, `MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`; `McpSettings` carries an inline `.Validate(...)` delegate in place of `ValidateDataAnnotations()`, `MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs`; `TenancySettings` adds an inline `.Validate(...)` delegate after the annotations that fails an unknown
  `ResolutionOrder` strategy the binder would otherwise drop silently, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`; `MachineClientSettings` and `PasskeySettings` drop `ValidateDataAnnotations()` and rely on a validator, `DependencyInjection.MachineClients.cs` and `MMCA.Common/Source/Core/MMCA.Common.Passkeys/PasskeysServiceCollectionExtensions.cs`; the `StoreTimeZoneSettings` of Store's Catalog module inserts a delegate `.Validate(...)`, `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/CatalogModule.cs`, and ADC's
  `SessionizeSettings` carries an inline `.Validate(...)` delegate in place of `ValidateDataAnnotations()`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs`; the gRPC
  package's `DefaultSchemeGuard` binds no section at all and validates through a
  `.Validate<IOptions<AuthenticationOptions>>(...)` delegate, `ServiceTokenServiceCollectionExtensions.cs`, and the Gcp package's `GcsFileStorageSettings`
  check validates through a `.Validate<StorageClient>(...)` delegate, `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs`; the two startup
  tripwires, `CloudAdapterTripwireOptions` and `HostIntegrationTripwireOptions`, and the Application
  package's `WebhookSettings` and `NotificationSettings` are a bare
  `AddOptions<T>().ValidateOnStart()` with no `Bind` and no annotations, checked only by an
  `IValidateOptions<T>`, `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`, `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Webhooks.cs` and `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`), a grep for
  `ValidateOnStart` is a complete inventory of what a host validates at boot: the
  fifty-three framework registrations, plus whatever the host and its modules add. Moving the host-owned
  `ApplicationSettings` chain into `AddModuleHost` shortens that inventory rather than hiding it, since
  the section is now bound once in the framework instead of eight times across the repos.

## Trade-offs
- **Nothing enforces it.** There is no architecture fitness test asserting that a new `AddOptions<T>` call
  carries `ValidateDataAnnotations().ValidateOnStart()`. The uniformity above is convention held by review,
  not a gate, which is weaker than the invariant-over-discipline posture ADR-015 applies elsewhere. A
  section added without the chain fails silently, which is to say it fails later. Fifteen framework bindings,
  seven consumer-host bindings and one consumer-module binding sit off the chain, and nothing in the build
  distinguishes those from a section whose author simply forgot: only a source comment near each one does.
  Helpdesk's `FirstAdministratorSettings` binding has none, and
  `InAppDiagnosticsOptions`'s comment says only when its check runs (for
  the five
  cloud adapter sections the reason sits only in
  the XML summary of each registration method, for example
  `MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs` and `MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs` and `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs`).
  Nor does the chain check more than its rules say. Store has two types named `StoreTimeZoneSettings`, both bound
  from the `Store` section: Catalog's chain fails an unknown time zone id at startup
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/CatalogModule.cs`), while Sales' chain checks only
  that the id is present (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/SalesModule.cs`), so there an
  unknown id fails when `Resolve` first runs.
- **Bad configuration becomes a crash loop, not a degraded start.** A deployed replica with a missing
  required value never reaches the warm-up and readiness machinery of ADR-025: it terminates at host build.
  That is the intended trade (no half-configured replica serves traffic), but it means a configuration
  mistake takes the whole rollout rather than one code path.
- **The options pipeline reaches every layer.** With `IOptions<T>` (and, for
  `McpSettings` and `BackgroundWorkSettings`, `IOptionsMonitor<T>`) read directly at the point of use,
  `Microsoft.Extensions.Options` appears in Application-layer constructor signatures as readily as in
  Infrastructure ones. The alternative buys that purity with an alias type per settings class, and this
  record takes the pipeline over the second type.
- **Data annotations are the vocabulary.** Anything richer needs `IValidatableObject` or a custom
  `IValidateOptions<T>`, and both escape hatches are in use in the framework: the former five times, the
  latter nineteen times. `JwtSettings` implements `IValidatableObject`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs`), and so do `AiSettings`
  (`MMCA.Common/Source/Core/MMCA.Common.AI/AiSettings.cs`), whose section is bound with the full chain
  (`MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`), `ContentPolicySettings`
  (`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/ContentPolicySettings.cs`) and `ServiceTokenSettings`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenSettings.cs`), and
  `JwksSettings` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwksSettings.cs`), whose section is
  bound with the full chain (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`) and
  which fails startup on an additional key with a missing, over-long or repeated `kid` (the current `KeyId`
  included), with an algorithm that is not asymmetric, or with key material that is absent or does not load
  (in its `Validate`). Nineteen validator
  classes are registered with `TryAddEnumerable`, so two modules calling the same registration method cannot
  run the validation twice; eighteen of them sit beside a chain, and the nineteenth,
  `InAppDiagnosticsOptionsValidator`, guards options that have no chain and are validated only on first read
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Diagnostics/DependencyInjection.cs`, one of the
  exceptions above). `AiProviderValidator`
  (`MMCA.Common/Source/Core/MMCA.Common.AI/Providers/AiProviderValidator.cs`, registered at
  `MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`) exists because whether the configured
  provider names a registered `IAiProviderFactory` depends on what the host registered, which no annotation on
  `AiSettings` can see. `TenancySettingsValidator`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Tenancy/TenancySettingsValidator.cs`,
  registered at `DependencyInjection.cs`) exists because confirming that a tenant's data-source override names
  a real physical source needs `IDataSourceResolver`, which no annotation can reach.
  `ConnectionStringSettingsValidator` (`.../Persistence/DataSources/ConnectionStringSettingsValidator.cs`,
  registered at `DependencyInjection.cs`) exists because the "a host must reach some database" rule spans two
  sections at once, `ConnectionStrings` and `DataSources`, so a SQLite-only host that declares its databases
  as named sources is legitimate while a host declaring none anywhere is not. `BlazorCspSettingsValidator`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Security/BlazorCspSettingsValidator.cs`, registered at
  `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs` beside the `BlazorCspSettings`
  chain) exists because a configured CSP source has to be screened for the characters that would break out of
  a source expression or widen a directive, which is a rule about the shape of each entry in a collection
  rather than about a single property. `BrowserHostTenantSettingsValidator`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Services/BrowserHostTenantSettingsValidator.cs`,
  registered in the same `DependencyInjection.cs`) exists for the same kind of reason: it fails an empty host
  list, a blank header name, and an entry whose host or tenant is blank, whose host is not a bare host name, or
  whose host repeats another entry's. `SameOriginApiProxySettingsValidator`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxySettingsValidator.cs`,
  registered at `SameOriginApiProxyServiceExtensions.cs`) validates the proxy section, whose chain carries no
  `ValidateDataAnnotations()`. `GatewaySettingsValidator`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewaySettingsValidator.cs`, registered at
  `GatewayReverseProxyExtensions.cs`) exists because `ValidateDataAnnotations()` does not recurse into the
  nested trace-header and health-check objects, so their `[Required]` values would otherwise never be checked
  at startup. `CloudAdapterTripwire`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`, registered at
  `DependencyInjection.cs`) and `HostIntegrationTripwire`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`, registered at
  `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`) validate marker types that carry no data at
  all, because what they check is whether a vendor adapter or opt-in registration call was made, which only
  the registered services can show. `MachineClientSettingsValidator`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/MachineClients/MachineClientSettingsValidator.cs`,
  registered at `DependencyInjection.MachineClients.cs`) and `PasskeySettingsValidator`
  (`MMCA.Common/Source/Core/MMCA.Common.Passkeys/PasskeySettingsValidator.cs`, registered at
  `PasskeysServiceCollectionExtensions.cs`) validate sections whose chains carry no
  `ValidateDataAnnotations()`, and `WebhookRegistrationValidator`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/WebhookRegistrationValidator.cs`, registered at
  `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Webhooks.cs`) is the only check that
  bare `WebhookSettings` registration adds (the annotations come from the Infrastructure `AddWebhooks` chain
  on the same type), and `NotificationRecipientProviderValidator`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/NotificationRecipientProviderValidator.cs`,
  registered at `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`) plays
  the same part for the bare `NotificationSettings` registration, failing the host when no recipient provider
  is registered. `CacheKeyPrefixOptionsValidator`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs`, registered at
  `DependencyInjection.Caching.cs`) checks that a non-empty prefix ends in `:`, since the prefix is
  concatenated verbatim. `OriginSigningSettingsValidator`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningSettingsValidator.cs`,
  registered at `OriginSigningRegistration.cs`) checks rules that span the section's entries, which ADR-150
  describes. `JwtKeyStrengthValidator`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Auth/JwtKeyStrengthValidator.cs`) and
  `JwksKeyStrengthValidator` (`.../Startup/Auth/JwksKeyStrengthValidator.cs`) are registered beside the
  `JwtSettings` chain (`WebApplicationBuilderExtensions.Authentication.cs`) for settings types that already
  implement `IValidatableObject`. `ApiSettingsValidator`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Settings/ApiSettingsValidator.cs`, registered at
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`) and
  `InAppDiagnosticsOptionsValidator`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Diagnostics/InAppDiagnosticsOptionsValidator.cs`,
  registered at `.../Services/Diagnostics/DependencyInjection.cs`) are source-generated, so they check data
  annotations without reflection on a WebAssembly client. The cost of the second form is that the rule leaves
  the settings type and has to be registered separately, so a host that binds the section without also
  registering the validator validates less than it appears to. Store uses both forms on its own sections: two
  separate validators registered with `TryAddEnumerable` beside their chains, `StripeSettingsValidator`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/SalesModule.cs`) and
  `PaymentReconciliationSettingsValidator`, each with its reason in a comment, and an inline `.Validate(...)`
  delegate on the Catalog module's `StoreTimeZoneSettings` chain
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/CatalogModule.cs`).
- **A bound value is a snapshot.** `IOptions<T>` captures the instance built at binding time and never
  observes a configuration reload. A section that genuinely needs reload moves to `IOptionsMonitor<T>`, and
  two do today: `McpSettings`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolGovernance.cs`) and `BackgroundWorkSettings`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/ConfiguredBackgroundWorkHold.cs`).

## Revision (2026-10-01)
No decision or rationale changed; the inventory and several descriptions were brought back in line with
source. The framework now has thirty-one registrations on the chain rather than twenty-seven: a grep finds 33
`ValidateOnStart()` calls under `MMCA.Common/Source`, two of them the host-owned pair in
`ModuleHostExtensions.cs`, and the four new ones are `RateLimitingSettings`
(`WebApplicationBuilderExtensions.RateLimiting.cs`), `ContentPolicySettings`
(`GuardrailServiceCollectionExtensions.cs`), `BlazorCircuitLimitSettings` (`BlazorCircuitLimitExtensions.cs`)
and `UiRateLimitingSettings` (`UiRateLimitingExtensions.cs`), so twelve sections now bind outside the
Infrastructure package. The Infrastructure `DependencyInjection` class is a partial split across five files,
and `AddCaching` is one method with an optional `IConfiguration` (`DependencyInjection.Caching.cs`) rather
than two overloads. The "`get`/`init` members only" statement now names its two exceptions
(`ModuleSettings.cs`, `OwnerOrAdminFilterOptions.cs`). The Rationale no longer calls the chain textually
identical, since three variants exist. The escape-hatch counts are now three `IValidatableObject` types and
four framework validators (`AiProviderValidator.cs` is new), plus Store's validator and inline delegate. The
`/client-config` read moved from ADC's host into the framework (`ClientConfigEndpointExtensions.cs`), Store's
`CheckOutHandler` no longer takes `IOptions` (its injection is in `CheckOutDeadlineScheduler.cs`), and Store's
Application layer now names ten classes.

## Revision (2026-10-06)
No decision or rationale changed; the inventory was re-counted against source.
- A grep now finds 35 `ValidateOnStart()` calls under `MMCA.Common/Source`; less the host-owned pair that
  is thirty-three framework registrations (nineteen in Infrastructure, fourteen outside). The two new ones
  outside are `SecurityHeadersSettings` (`SecurityHeaders.cs`), which is no longer an exception,
  and `SameOriginApiProxySettings` (`SameOriginApiProxyServiceExtensions.cs`).
- The off-chain exceptions are now eleven: the eight still recorded plus `LegalSettings`,
  `RegistrationSettings` (UI `DependencyInjection.cs`) and `LegalAcceptanceOptions`
  (`DependencyInjection.Auth.cs`), whose reason sits only in XML remarks.
- Custom `IValidateOptions<T>` validators are now five (`SameOriginApiProxySettingsValidator.cs`).
- The setter list now names `SameOriginApiProxySettings` and `RegistrationSettings.CollectAddress`, and
  moves `OwnerOrAdminFilterOptions` to the code-configured group, since it binds no section
  (API `DependencyInjection.cs`): three bound types and three code-configured types.
- `IOptions<RefreshSessionSettings>` moved from `AuthenticationServiceBase` to `AuthSessionIssuer.cs`,
  `AuthenticationValidators.cs` takes an optional `IOptions<LegalAcceptanceOptions>`, and each app's Identity
  `AuthenticationService` now takes one injection (in both ADC and Store).
- The Infrastructure `DependencyInjection` partial now spans six files (`.Messaging` registers no options
  chain; it only reads the `MessageBus` section back at `DependencyInjection.Messaging.cs`).
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The decision, the rationale and every count are unchanged
(thirty-three framework registrations, eleven framework exceptions, five custom validators); one
exception's description moved.

1. `LegalAcceptanceOptions` now carries its reason in a comment at the call
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`, the
   binding): the one setting has no invalid value. The XML remarks remain,
   so the Decision no longer says the reason sits only there. The Trade-offs caveat now names
   `NativePushSettings` and `FileStorageSettings` instead: they bind with no comment at the call
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`), their reason only in the XML summary of each registration method.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The decision, the rationale, the nineteen Infrastructure chains, the
eleven framework exceptions and the two consumer-host exceptions are unchanged; the inventory outside
Infrastructure grew, two escape-hatch counts moved, and two descriptions were corrected.

1. A grep now finds 37 `ValidateOnStart()` calls in 21 files under `MMCA.Common/Source`; less the
   host-owned pair in `ModuleHostExtensions.cs` that is thirty-five framework
   registrations (nineteen in Infrastructure, sixteen outside). The two new ones are `ServiceTokenSettings`
   (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs`)
   and the `DefaultSchemeGuard` marker chain in the same file, which binds no section and
   validates through a `.Validate<IOptions<AuthenticationOptions>>(...)` delegate; the Rationale's list of
   chain variants now names it.
2. `IValidatableObject` is implemented four times (`ServiceTokenSettings.cs` is new) and custom
   `IValidateOptions<T>` validators are six: `GatewaySettingsValidator`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewaySettingsValidator.cs`) is registered with
   `TryAddEnumerable` at `GatewayReverseProxyExtensions.cs` because `ValidateDataAnnotations()`
   does not recurse into nested objects.
3. ADC's Application layer names seven injections across the same six classes: `RecordRoomCheckInHandler`
   takes both `IOptions<CheckInSettings>` and `IOptions<PointsSettings>`
   (`.../CheckIns/UseCases/RecordRoomCheckIn/RecordRoomCheckInHandler.cs`).
4. Only the scalar members of `SameOriginApiProxySettings` keep a setter (`SameOriginApiProxySettings.cs`); its collections `AdditionalTokenIssuingPaths` and
   `MaxRequestBodySizeByPath` are get-only.
5. `JwtSettings.Validate` now spans `JwtSettings.cs` (HS256 check, RS256 check).
6. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision, the rationale, the nineteen Infrastructure sections
(twelve reaching every host, seven opt-in), the two consumer-host exceptions and the six framework
Application injections are unchanged; the cloud-neutral adapter split moved two exceptions into vendor
packages and added two startup tripwires.

1. A grep now finds 39 `ValidateOnStart()` calls in 22 files under `MMCA.Common/Source`; less the
   host-owned pair in `ModuleHostExtensions.cs` that is thirty-seven framework
   registrations (twenty in Infrastructure, seventeen outside). The two new ones bind no section:
   `CloudAdapterTripwireOptions`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), inside
   `AddInfrastructure` and so reaching every host, and `HostIntegrationTripwireOptions`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`), inside `AddServiceDefaults`. Both
   are a bare `AddOptions<T>().ValidateOnStart()`, and the Rationale's list of chain variants now names
   that shape.
2. Custom `IValidateOptions<T>` validators are eight: `CloudAdapterTripwire`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`, registered with `TryAddEnumerable` at `DependencyInjection.cs`) and `HostIntegrationTripwire`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`, registered at `Extensions.cs`) are new.
3. `NativePushSettings` and `FileStorageSettings` no longer exist, and
   `DependencyInjection.Notifications.cs` holds only the `PushNotificationSettings` chain. The
   cloud adapter packages bind six vendor sections off the chain instead: `AzureBlobFileStorageSettings`
   and `AzureNotificationHubSettings` (`AzureServiceCollectionExtensions.cs`),
   `S3FileStorageSettings` and `SnsNativePushSettings` (`AwsServiceCollectionExtensions.cs`), and `GcsFileStorageSettings` and `FcmNativePushSettings`
   (`GcpServiceCollectionExtensions.cs`). The framework exceptions are therefore fifteen,
   thirteen on the shared "absent section is a working default" reason; the Trade-offs now cite the
   adapter XML summaries for that reason, and the Decision notes that `NativePush:Enabled` with the push
   sender still `NullNativePushSender` fails startup through `CloudAdapterTripwire`.
4. The tripwire covers more than a missing adapter call: it fails whenever `INativePushSender` is still
   `NullNativePushSender` (`CloudAdapterTripwire.cs`, message), which includes an adapter
   call whose push section is incomplete, because each push method returns early then
   (`AzureServiceCollectionExtensions.cs`, `AwsServiceCollectionExtensions.cs`, `GcpServiceCollectionExtensions.cs`). The two non-Azure push methods also bind in the other
   order from the four storage and hub methods: the section is read first and
   `AddOptions<T>().Bind(...)` runs only past the enabled-and-complete gate (Aws, Gcp), so with push off they register no options. The Decision now says both.
5. The fifteen exceptions are unchanged in count. The Decision now states that a registration-time
   `Get<T>()` never placed in the container is outside the inventory, naming the three adapter reads that
   fall there: `RdsIamAuthenticationSettings` (`AwsServiceCollectionExtensions.cs`),
   `CloudSqlIamAuthenticationSettings` (`GcpServiceCollectionExtensions.cs`) and
   `AmazonSqsTransportSettings` (`AmazonSqsTransport.cs`); `DataSourcesSettings` counts because it is
   registered (`DependencyInjection.cs`).
6. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision, the rationale, the thirty-seven framework
registrations (a grep still finds 39 `ValidateOnStart()` calls in 22 files under `MMCA.Common/Source`,
the host-owned pair included), the fifteen framework exceptions, the eight custom validators and ADC's
seven Application injections are unchanged; Store's Sales module grew two sections and its Application
layer three injections.

1. Store's Sales module now binds eight sections with `BindConfiguration`, each with
   `ValidateDataAnnotations().ValidateOnStart()`: `StripeSettings`, `CheckoutRedirectSettings`,
   `UnpaidOrderExpirySettings`, `ShippingSettings`, `TaxSettings`, `PaymentReconciliationSettings`,
   `DenormalizationBackfillSettings` and `OrderFulfilledBackfillSettings`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/SalesModule.cs`).
2. Store's Application layer names thirteen `IOptions` injections rather than ten. The three added are
   `OrderChargesCalculator` (`IOptions<ShippingSettings>`, `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Charges/OrderChargesCalculator.cs`),
   `SendGuestOrderLinkInternalCommandHandler` (`IOptions<CheckoutRedirectSettings>`, `.../Orders/InternalCommands/SendGuestOrderLinkInternalCommandHandler.cs`) and
   `GuestOrderPlacedNotifier` (`IOptions<CheckoutRedirectSettings>`, `.../Orders/UseCases/GuestCheckout/GuestOrderPlacedNotifier.cs`).
3. Store's Sales Infrastructure list of `IOptions` readers now also names `StripeTaxCalculator`
   (`IOptions<TaxSettings>`, `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeTaxCalculator.cs`)
   and `PaymentReconciliationSettingsValidator`, which reads `IOptions<UnpaidOrderExpirySettings>`
   (`.../Payments/Reconciliation/PaymentReconciliationSettingsValidator.cs`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-11-04)
MMCA.Common 1.277.0 adds `JwksSettings.AdditionalKeys` (see
[ADR-004](004-authentication-dual-fetch.md)). The decision, the rationale and the framework
registration count are unchanged: `JwksSettings` keeps its existing chain.
1. `JwksSettings` now implements `IValidatableObject`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwksSettings.cs`, `Validate`),
   because the annotations on `JwksAdditionalKey` are not reached by `ValidateDataAnnotations()` on the
   parent list. Every additional key needs a `kid` of at most 64 characters, distinct from every other
   entry and from the current `KeyId`, and key material that loads, so
   a duplicate `kid` or a malformed PEM fails the host at startup. The Trade-offs count of
   `IValidatableObject` types is now five.
2. `TokenService` gained a field, and the `IOptions<JwtSettings>` and `IOptions<JwksSettings>` parameters are
   in `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs`.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision, the rationale, the five `IValidatableObject` types and the `AddModuleHost` pair are unchanged; the inventory
grew. A grep now finds 47 `ValidateOnStart()` calls in 28 files under `MMCA.Common/Source`, which is
forty-five framework registrations once the host-owned pair is set aside.
1. The Infrastructure package holds twenty-five registrations rather than twenty. `ViewAsSettings`
   joins the chains inside `AddInfrastructure`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), so thirteen
   reach every host, and four opt-in chains join the seven: `SignInLinkSettings`
   (`DependencyInjection.Auth.cs`), `FeatureFlagOverrideSettings`
   (`DependencyInjection.FeatureFlags.cs`), `MachineClientSettings`
   (`DependencyInjection.MachineClients.cs`) and `WebhookSettings`
   (`Webhooks/WebhookServiceCollectionExtensions.cs`). The partial class now spans nine files.
2. Outside the Infrastructure package there are twenty registrations rather than seventeen:
   `PasskeySettings`
   (`MMCA.Common/Source/Core/MMCA.Common.Passkeys/PasskeysServiceCollectionExtensions.cs`),
   `McpSettings` (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs`) and
   the bare Application `WebhookSettings` registration
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Webhooks.cs`). The Rationale
   lists their chain variants, and `AiSettings` now inserts a `PostConfigure`
   (`MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`).
3. `CloudAdapterTripwire` also fails `Passkeys:Enabled` with no passkey ceremony registered and
   `MachineClients:Enabled` with machine clients not registered, and it reports every failure together
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`, the reasons). The `HostIntegrationTripwireOptions` reason now also names a key-ring blob with no
   DataProtection sink (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`).
4. Eleven custom validators rather than eight: `MachineClientSettingsValidator`
   (`.../Auth/MachineClients/MachineClientSettingsValidator.cs`), `PasskeySettingsValidator`
   (`MMCA.Common/Source/Core/MMCA.Common.Passkeys/PasskeySettingsValidator.cs`) and
   `WebhookRegistrationValidator`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/WebhookRegistrationValidator.cs`).
5. `UiReadCacheOptions` no longer exists in `MMCA.Common/Source`. `SignInSettings` binds off the chain in
   its place (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`, which gives the reason), `MultiFactorAuthorizationSettings` binds off the chain with no stated reason
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/AuthorizationExtensions.cs`), so
   the framework exceptions number sixteen, and `NotificationBellOptions` now
   carries its own reason comment.
6. Consumer hosts take the escape five times rather than twice: ADC Engagement adds `TicketSettings`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`), ADC Conference binds
   `RoomCheckInSettings` (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`) and
   ADC Identity binds `InviteEmailSettings`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`), each with its reason
   beside the binding. ADC's Conference module also binds `SessionizeSettings` off the chain
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs`, which gives
the reason).
7. ADC's four and Store's three service hosts call `builder.AddMmcaServiceHost`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`, `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`), and the
   `MMCA.Common.ServiceHost` package calls `AddModuleHost`
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`).
8. Store's Sales module binds six sections rather than eight: the two backfill settings and their
   services no longer exist in `MMCA.Store/Source`, so their reader citations are removed. A
   `StripeSettingsValidator` now sits beside the `StripeSettings` chain
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/SalesModule.cs`).
9. The framework's Application layer names `IOptions` in fourteen classes rather than six; the eight
   added are `ViewAsService`, `MachineClientService`, `PasskeyService`, `SendSignInLinkHandlerBase`,
   `RedeemSignInLinkHandlerBase`, `DeliverWebhookInternalCommandHandler`, `WebhookSubscriptionService`
   and `WebhookFanOutHandler` (the last resolving it from a scope).
10. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision, the rationale and the five `IValidatableObject` types
are unchanged; the inventory grew, the host-owned pair became one chain, and the exception list moved.
A grep now finds 51 `ValidateOnStart()` calls in 30 files under `MMCA.Common/Source`, and
`ModuleHostExtensions.cs` holds one of them, so the framework registrations are fifty.
1. `AddModuleHost` puts only `ApplicationSettings` on the chain
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/ModuleHostExtensions.cs`).
   `ModulesSettings` is read eagerly with `Get<ModulesSettings>()` and never registered as
   `IOptions<ModulesSettings>`, so it is a registration-time read
   outside the inventory. The Helpdesk monolith seed no longer writes chains inline: it calls
   `builder.AddModuleHost` (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`), so all eight
   hosts reach the shared call.
2. The Infrastructure package holds twenty-eight registrations rather than twenty-five: `InboxSettings`
   joins the chains inside `AddInfrastructure`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`),
   `CacheKeyPrefixOptions` is now bound and validated at startup by `AddCaching`
   (`DependencyInjection.Caching.cs`), so fifteen sections reach every host, and
   `NotificationSettings` joins the opt-in chains in `AddNotificationInfrastructure`
   (`DependencyInjection.Notifications.cs`), making twelve.
3. Outside the Infrastructure package there are twenty-two registrations rather than twenty: the
   Application package's bare `NotificationSettings` registration beside
   `NotificationRecipientProviderValidator`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`), and the
   `GcsFileStorageSettings` client check
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs`). The Rationale's
   list of chain variants now also names `ApiSettings` (source-generated validator in place of
   `ValidateDataAnnotations()`, UI `DependencyInjection.cs`), `CacheKeyPrefixOptions`, the inline
   `.Validate(...)` on `TenancySettings` (`DependencyInjection.cs`) and the Gcs delegate.
4. Seventeen custom validators rather than eleven: `NotificationRecipientProviderValidator`
   (`NotificationRecipientProviderValidator.cs`), `CacheKeyPrefixOptionsValidator`
   (`Caching/CacheKeyPrefix.cs`), `JwtKeyStrengthValidator` (`JwtKeyStrengthValidator.cs`),
   `JwksKeyStrengthValidator` (`JwksKeyStrengthValidator.cs`), `ApiSettingsValidator`
   (`ApiSettingsValidator.cs`) and `InAppDiagnosticsOptionsValidator`
   (`InAppDiagnosticsOptionsValidator.cs`).
5. The framework exceptions number fifteen rather than sixteen. `CacheKeyPrefixOptions` and
   `GcsFileStorageSettings` left the list (item 2 and item 3); `InAppDiagnosticsOptions` joined it,
   code-configured and validated only on first read
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Diagnostics/DependencyInjection.cs`).
   `MultiFactorAuthorizationSettings` now states its reason at the call
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/AuthorizationExtensions.cs`), so
   the Decision and the Trade-offs no longer call it the one exception without one.
6. `JwtSettings` now covers four algorithms: RS256 and PS256 demand `RsaPrivateKeyPem`, ES384 demands
   `EcPrivateKeyPem`, and HS256 demands a `SecretForKey` that is Base64 decoding to at least 32 bytes
   rather than 32 characters (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs`).
7. Store's Sales module binds seven sections rather than six, with `CustomerOrderLimitsSettings` added
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/SalesModule.cs`), and Store's Application
   layer names twenty `IOptions` injections rather than thirteen: `AddItemCommandValidator.cs`,
   `ChangeItemQuantityCommandValidator.cs` and `CheckOutCommandValidator.cs` take
   `IOptions<CustomerOrderLimitsSettings>`, `GuestCheckOutCommandValidator.cs`,
   `GuestCheckoutThrottle.cs` and `PlacedOrderFinalizer.cs` take `IOptions<CheckoutRedirectSettings>`,
   and `CreateCheckoutSessionHandler.cs` takes `IOptions<UnpaidOrderExpirySettings>`. The framework's
   own Application count is fifteen classes, with `DeliverPushNotificationPageInternalCommandHandler.cs`
   taking `IOptions<NotificationSettings>`.
8. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The fifty framework registrations, the fifteen framework exceptions and
the seventeen custom validators are unchanged. The tripwire gained a check (now listed in the Decision), the
consumer escapes moved (the Rationale gained a chain variant), and ADC's Application inventory grew.
1. `CloudAdapterTripwire` checks four capabilities, not three: `AuditTrail:Enabled` while
   `AuditTrailSaveChangesInterceptor` is not registered (no `AddAuditTrail` call) fails startup
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`, called, the key). The class summary and the registration comment
   (`DependencyInjection.cs`) both name it. The Decision lists it with the other three.
2. Consumer hosts take the escape seven times rather than five: ADC's Engagement service adds
   `VerifiedParticipantSettings`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`, which gives
   the reason) and its Conference service adds `SpeakerPhotoSettings`, bound with a `Configure` and no
   `ValidateOnStart` (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`, which
   gives the reason). No consumer module takes it any longer: ADC's `SessionizeSettings` is on the
   chain with an inline `.Validate(...)` on `MaxResponseBytes`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs`),
   which the Rationale now lists among the chain variants. The Trade-offs count reads seven
   consumer-host bindings.
3. ADC's Application layer names eighteen `IOptions` injections across sixteen classes rather than seven
   across six. `PointsAwarder` takes no `IOptions` any more: it takes `PointsSwitch`
   (`.../Points/Services/PointsAwarder.cs`), which reads `IOptions<PointsSettings>`
   (`.../Points/Services/PointsSwitch.cs`). `RecordRoomCheckInHandler` takes only
   `IOptions<CheckInSettings>`. The added classes are `SendSignInLinkHandler`,
   `RedeemSignInLinkHandler` (two), `SendSignInLinkInternalCommandHandler` (two), `VerifiedParticipantGate`,
   `ClaimTicketHandler`, `SendTicketInvitesHandler`, `EventLiveValidationService`,
   `GetRoomCheckInCodeHandler`, `RotateRoomCheckInCodeHandler` and `SpeakerPhotoHostPolicy`.
4. `SmtpEmailSender` has a single constructor
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Mail/SmtpEmailSender.cs`), taking
   `IOptions<SmtpSettings>`.
5. ADC's web host no longer calls `MapClientConfigEndpoint` itself: it calls
   `app.UseMmcaBlazorWebPipeline` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`), and the
   framework maps the endpoint
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`).
6. `ModuleSettings.RemoteDependencies` keeps its setter (`ModuleSettings.cs`), but the file carries
   no CA2227 suppression any longer: the rule is off repo-wide (`MMCA.Common/.editorconfig`), so
   the Decision cites that instead. The Decision also names ADC's `SpeakerPhotoSettings.StorageServiceUri`
   setter (`SpeakerPhotoSettings.cs`) as the consumer counterpart to the framework setters. Store's Sales Infrastructure
   readers now also name `StripeResiliencePipeline.cs`, which reads `IOptions<StripeSettings>`.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision, the fifteen framework exceptions, the seven
consumer-host escapes, the five `IValidatableObject` types and ADC's eighteen Application injections are
unchanged. The inventory gained one section, one section is recorded as read through the monitor, and the
lists of setter-bearing types were incomplete. A grep now finds 52 `ValidateOnStart()` calls in 31 files
under `MMCA.Common/Source`; less the one in `ModuleHostExtensions.cs` that is fifty-one framework
registrations (twenty-nine in Infrastructure, twenty-two outside).
1. `OriginSigningSettings` joins the chain
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningRegistration.cs`),
   without `ValidateDataAnnotations()`. `AddInternalCommands` registers it
   (`DependencyInjection.Jobs.cs`), so sixteen sections reach every host and twelve stay opt-in.
   `AddBrokerMessaging` makes the same idempotent call (`DependencyInjection.Messaging.cs`), so the
   Decision no longer says that method registers no options chain.
   [ADR-150](150-authenticated-origin-on-background-hops.md) owns origin signing.
2. Custom validators are eighteen: `OriginSigningSettingsValidator`
   (`.../Messaging/OriginSigning/OriginSigningSettingsValidator.cs`, registered at
   `OriginSigningRegistration.cs`) is new.
3. `McpSettings` is read through `IOptionsMonitor<McpSettings>.CurrentValue`
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolGovernance.cs`), so the Decision, the
   Rationale and the Trade-offs no longer say that `IOptions<T>` is the only surface, that the boot
   validation covers every reader, or that no section uses the monitor. Only the `Tools` entries reload:
   `Mcp:Enabled` is read once at registration (`McpHostingExtensions.cs`).
4. Seven bound framework types keep a public setter rather than three: `SignInSettings`,
   `SecurityHeadersSettings`, `McpSettings` and `OriginSigningSettings` are added. Six types registered
   with `AddOptions` and set in code do rather than three: `InAppDiagnosticsOptions`, `OfflineWriteQueueOptions` and
   `FeatureFlagAdminUIOptions` are added. `SameOriginApiProxySettings` has seven scalar setters.
5. Three descriptions were extended. The registration-time reads also name the two Azure Entra settings
   (`AzureServiceCollectionExtensions.cs`) and the Azure Service Bus and PostgreSQL
   transport settings (`AzureServiceBusTransport.cs`, `PostgreSqlBrokerTransport.cs`), and say that
   the Redis connection-string checks run when the connection is configured, not at registration. The
   `HostIntegrationTripwire` cases are marked as examples of its thirteen checks
   (`HostIntegrationTripwire.cs`). The Rationale names the overloads that take settings built in code
   and stay off the chain: the gateway ones validate at registration
   (`GatewayReverseProxyExtensions.cs`; `GatewayRoutePolicyExtensions.cs`; `GatewayRateLimitingExtensions.cs`), while `AddCommonRateLimiting(RateLimitingSettings)` checks only
   for null (`WebApplicationBuilderExtensions.RateLimiting.cs`).
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)
The registrations, their count and the fifteen exceptions are unchanged. `MultiFactorAuthorizationSettings`
moved from the API package to
`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/TwoFactor/MultiFactorAuthorizationSettings.cs`,
because the rule that reads it moved to `UserAdministrationRules`
([ADR-116](116-identity-completions-opt-in.md), Revision 2026-12-24). The binding stays in the API
package, in `AddAuthorizationPolicies`, so a host without that call reads the compiled-in default: an
empty list, the rule off. That adds one framework Application class that names `IOptions`, sixteen in
all, fifteen of them by constructor injection. A consumer changes only a `using`.

## Revision (2027-01-01)
Re-verified against current source. The decision, the fifteen framework exceptions, the seven consumer-host
escapes, the five `IValidatableObject` types and ADC's Application injections are unchanged. The inventory
gained two sections, a second section is read through the monitor, and one consumer-module escape is recorded.
A grep now finds 54 `ValidateOnStart()` calls in 31 files under `MMCA.Common/Source`; less the one in
`ModuleHostExtensions.cs` that is fifty-three framework registrations (thirty in Infrastructure, twenty-three
outside).
1. `BackgroundWorkSettings` joins the chain in `AddBackgroundWorkHold`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`), called from
   `AddInternalCommands` and `AddBrokerMessaging`, so seventeen sections reach every host and twelve stay
   opt-in. It has no annotations and no validator class: the bind rejects unknown keys and unknown kind
   names, and an inline delegate rejects a number that names no kind.
   [ADR-151](151-holding-background-work-back-after-a-restore.md) owns the section.
2. `ConfiguredBackgroundWorkHold` reads that section through `IOptionsMonitor<BackgroundWorkSettings>`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/ConfiguredBackgroundWorkHold.cs`), so
   the Decision, the Rationale and the Trade-offs no longer name `McpSettings` as the only monitor-read section.
3. `BrowserHostTenantSettings` is on the chain in `AddTenantFromBrowserHost`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs`) with
   `BrowserHostTenantSettingsValidator`, which makes nineteen custom validators, and its public setters make
   eight bound types that keep one. The registration was already present in MMCA.Common v1.353.0, so the
   statement in Revision (2026-12-24) that the count was unchanged missed it.
   [ADR-073](073-multi-tenancy-model.md) owns the feature.
4. Helpdesk's Identity module binds `FirstAdministratorSettings` off the chain with no reason at the call
   (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Infrastructure/DependencyInjection.cs`), so
   the Decision no longer says that no consumer module takes the escape.
5. Store's Sales module binds nine sections rather than seven: its own `StoreTimeZoneSettings` and
   `StaffAlertsSettings` are added (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/SalesModule.cs`).
   Their readers, `OrderEntityQueryService`, `GetSalesFiguresHandler`, `OverdueOrderAlert`,
   `StaffAlertMailer` and `StaffAlertsJob`, join the Application list, which no longer carries a total. The ADR
   now says which of the two `StoreTimeZoneSettings` types checks the time zone id at startup (Catalog's).
6. The `JwksSettings` description adds that an additional key with an algorithm that is not asymmetric fails
   startup (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwksSettings.cs`, `ConfigurationFailure`).

## Related
ADR-025 (startup warm-up and readiness gating: this contract decides what happens *before* a host reaches
that machinery), ADR-031 (feature flags read from configuration, whose section this contract governs the
binding of), ADR-061 (where a secret value comes from at runtime; this decides what the host does when it
does not arrive), ADR-015 (architecture fitness functions, the enforcement mechanism this contract
currently lacks),
[ADR-150](150-authenticated-origin-on-background-hops.md) (authenticated origin on background hops, whose
settings section this contract validates at startup),
[ADR-151](151-holding-background-work-back-after-a-restore.md) (holding background work back after a restore,
whose settings section this contract validates at startup and reads through the monitor),
[ADR-073](073-multi-tenancy-model.md) (the multi-tenancy model, whose `Tenancy` and `BrowserHostTenants`
sections this contract validates at startup).
