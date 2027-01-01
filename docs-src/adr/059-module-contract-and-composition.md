# ADR-059: The IModule Contract and Reflection-Based Module Composition

## Status
Accepted (2026-07-28; revised 2026-08-14). Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-19: ADC Conference and Engagement gain module conformance tests, so seven of the eight modules are checked (only Helpdesk Tickets is not).
Revised 2026-10-21: ADC `ConferenceModule` registers three stubs (adding the `IUserConferenceExportService` export stub), `DisabledEventLiveValidationService` fails open across five members, the empty-export stub list names the Conference and Store Catalog export stubs, and host anchors are refreshed.
Revised 2026-10-26: service-host anchors refreshed after the host Program.cs files moved (no behavior change).
Revised 2026-10-28: the Trade-offs list of undeclared cross-module gRPC edges grows from two to five consuming modules (ADC Engagement, Notification and Identity join ADC Conference and Store Identity), the ADR-008 reading is corrected (only `ModuleLoader` is its Context; the `Disabled*` stubs belong to its Strangler Fig step), and anchors are refreshed.
Amended 2026-11-12: the composed service-host call (`AddMmcaServiceHost` / `UseMmcaServiceHostAsync`, package `MMCA.Common.ServiceHost`) owns the host registration order around `AddMmcaApplicationPipeline`, every Store and ADC service host calls it, and the host anchors are re-pointed into its options.
Amended 2026-11-17: the UI heads read the same `Modules` switch with the same rule (a module missing from configuration is off), and the Blazor server head forwards its enabled flags to the WebAssembly client through `/client-config`, so one switch decides a module's UI on every head (MMCA.Common v1.301.0). See the Revision (2026-11-17) at the end.
Revised 2026-11-23: ADC `EngagementModule` registers three stubs (adding `IPendingTicketInvitationService`) and ADC `IdentityModule` two (adding `IVerifiedUserLookupService`), the Trade-offs list of silently degrading stubs names both, the undeclared gRPC edges add Engagement's verified-user lookup client into Identity and Identity's ticket-invitation client into Engagement (still five consuming modules), and anchors are refreshed.
Amended 2026-12-01: the loader adds no per-module `modules.{name}.json` configuration source and `DiscoverAndRegister` takes no environment name, `ValidateRemoteDependencies` is removed (an extracted host never discovers its peers, so it could never fire), `ModulesSettings` matches module names case-insensitively like the loader, and `AddModuleHost` no longer registers `IOptions<ModulesSettings>` (MMCA.Common v1.326.0). See the Revision (2026-12-01) at the end.
Amended 2026-12-05: `IModule.RegisterDisabledStubs` is removed, so a disabled module registers nothing and a contract an enabled module still resolves is the host's to register (a remote client); the conformance base drops its stub assertion and the consumers delete their `Disabled*` stubs (owner decision Q1 A). See the Revision (2026-12-05) at the end.
Revised 2026-12-06: the loader fails startup on two modules or two seeders sharing a name and warns on a seeder that names no module, the module host fails startup when every discovered module is disabled (so a module rename in a single-module host fails startup rather than warning), all eight modules subclass the conformance base, the remaining stub language in the Context, Decision, Rationale and Trade-offs is corrected, and anchors are refreshed.
Revised 2026-12-18: the superseded stub Trade-off names the four deleted Store stub classes instead of citing files that no longer exist, and anchors are refreshed.
Revised 2027-01-01: MMCA.Helpdesk runs two modules (`Identity` and `Tickets`) in its one host, which validates the tokens it issues itself, so the inventory, the seeder and conformance lists and the rename trade-off are corrected; Store Sales publishes a second contract, `ICustomerOpenOrderService`, which Store Identity consumes over an undeclared gRPC edge whose failure refuses an account deletion.

## Context
The framework's headline claim is that an application is built as a modular monolith and later
extracted into services without rewriting business logic. ADR-008 states the extracted shape in one
sentence, "Each service is the monolith with one module enabled"
(`Website/docs-src/adr/008-service-extraction-topology.md`). Its Context names `ModuleLoader` as
how the monolith loaded every module in-process, and its Strangler Fig extraction step
keeps the combined host running with the extracted module turned off while that host registers the
module's contracts as typed gRPC clients, because a disabled module registers nothing.
ADR-006 decides the database axis
of the same split. Neither records the composition model itself: how a module declares itself, how a
host finds it, in what order registrations run, what "disabled" does to the container, and what a
dependent resolves when its peer is not in the process. That mechanism is what makes the ADR-008
sentence true, and it had no decision record of its own. This ADR is that record.

Composition has to answer for the monolith case as well as the extracted one. MMCA.Helpdesk runs
two modules, `Identity` and `Tickets`, in a single host; Store and ADC run one module per service host today, and the same
module code ran in a combined host before extraction. One contract has to cover all three without
the module code knowing which shape it is running in.

## Decision
Make `IModule` the single composition contract, discover implementations by reflection, register
them in topological dependency order, and represent a disabled module by
absence (amended 2026-12-05: stub registrations are removed).

- **`IModule` is four members, two of which have defaults.** `Name` and
  `Register(IServiceCollection, IConfigurationBuilder, ApplicationSettings)` are the only members a
  module must supply; `Dependencies` defaults to an empty list and `RequiresDependencies` to `false`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/IModule.cs`). A leaf
  module is therefore two members: `TicketsModule` implements exactly `Name` and `Register`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.API/TicketsModule.cs`).
- **Discovery is a reflection scan over the assemblies the host names.** `moduleAssemblies` is a
  required parameter of `DiscoverAndRegister`, whose five parameters are the service collection, the
  host's configuration builder, the application settings, the module settings and that list, with no
  environment name
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`), with the reason
  written onto the parameter itself: an ambient scan sees only assemblies already loaded,
  so a module assembly that is referenced but not yet touched by any code path would be silently
  absent from discovery. `ModuleLoader` scans what it is given (`ModuleLoader.cs`), keeps every
  concrete non-abstract, non-interface `IModule` type and instantiates each through
  `Activator.CreateInstance` (`ModuleLoader.cs`), and does the same for `IModuleSeeder`,
  keyed case-insensitively by `ModuleName` (`ModuleLoader.cs`, `MMCA.Common/Source/Core/MMCA.Common.Application/Modules/IModuleSeeder.cs`). Two modules, or
  two seeders, whose names match case-insensitively fail startup with an `InvalidOperationException`
  naming both types (`IndexByName`, `ModuleLoader.cs`), and
  a seeder whose `ModuleName` names no discovered module logs a Warning, because it can never run
  (`ModuleLoader.cs`); `ModuleLoaderTests.cs` pin
  those paths. A scan failure is
  not fatal but logs at Error: a `ReflectionTypeLoadException` from `GetTypes()` keeps the types that
  did load, so the assembly's loadable modules still register (`ModuleLoader.cs`), and
  any other exception drops that assembly (`ModuleLoader.cs`); both paths are pinned by
  `ModuleLoaderTests.cs`.
- **A host names one marker assembly per module it runs.** `AddModuleHost` takes that list as its
  first parameter and hands it to the loader it builds
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/ModuleHostExtensions.cs`).
  It binds `ModulesSettings` once, eagerly, and hands that copy to the loader and `AddAPI` without
  registering `IOptions<ModulesSettings>`, because nothing resolves it; only
  `ApplicationSettings` is an options registration, validated on start. Its
  `RegisterModules` step runs `DiscoverAndRegister` over exactly that list
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/ModuleHostContext.cs`), then fails startup when discovery found modules and every one of them is disabled
  (`ThrowWhenNoModuleIsEnabled`, defined), because such a host would start
  healthy and serve nothing. The service
  hosts pass the list as `MmcaServiceHostOptions.ModuleAssemblies`, which the composed call hands to
  `AddModuleHost` and refuses when empty
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`):
  Store (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`, `MMCA.Store.Identity.Service/Program.cs`, `MMCA.Store.Sales.Service/Program.cs`) and
  ADC (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, `MMCA.ADC.Conference.Service/Program.cs`, `MMCA.ADC.Engagement.Service/Program.cs`, `MMCA.ADC.Notification.Service/Program.cs`) each name the single assembly of the one module
  that host enables, so an extracted service's scan surface equals its own module. Helpdesk names its
  two module assemblies, `TicketsModule`'s and `IdentityModule`'s, to `AddModuleHost`
  (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`) and runs
  `moduleHost.RegisterModules` inside a `Register` step of its `AddMmcaApplicationPipeline` call,
  and the
  unit tests name their own assembly the same way
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Modules/ModuleLoaderTests.cs`).
- **A composed service-host call owns the host registration order.** `AddMmcaServiceHost`
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`) runs, in
  this order: the `ConfigureConfigurationSources` callback first, so every eager bind sees a vault
  value; the Kestrel endpoints with the health-probe listener; Serilog, then the
  service defaults, then the `AfterServiceDefaults` callback; Redis caching, the optional
  Redis output cache and the two-level cache; the module host, whose loader logs through
  a bootstrap logger factory; the infrastructure health checks with a database required; CORS, API versioning and rate limiting; the output cache with a no-cache base
  policy, then the `ConfigureOutputCache` callback; response compression, the OpenAPI
  3.1 pin on the `v1` document and `AddCommonOpenApi()`; forwarded JWT validation, or
  in-process validation when the host selects `ServiceHostAuthentication.TokenIssuer`;
  the exception handlers, `AddInfrastructure` and `AddAPI`; MiniProfiler, which
  registers nothing unless `ApplicationSettings:UseMiniProfiler` is true; the
  `ConfigureServices` callback; the `RegisterBrokerTransports` callback, because
  `AddBrokerMessaging` picks its transport while it registers;
  `AddMmcaApplicationPipeline`; the profiling decorators over the closed pipeline when the
  same flag is true; and last the gRPC
  service defaults and the per-module health checks, which can only see the modules discovery found. The pipeline BODY stays the host's: the call passes the required `ConfigurePipeline`
  callback, with the module host, into `AddMmcaApplicationPipeline` (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MmcaServiceHostOptions.cs`), so the
  module scans, `moduleHost.RegisterModules` (and through it `ModuleLoader.DiscoverAndRegister`), the
  typed gRPC clients and the broker registration run inside the pipeline in the order the host writes
  (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`). The decorators-last
  rule is therefore unchanged: the pipeline still runs the decorators after that body and seals, and
  the composed call documents that nothing registered after it may add a command or query handler
  (`ServiceHostBuilderExtensions.cs`). `UseMmcaServiceHostAsync`
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs`)
  applies the matching middleware and endpoint order: the OpenAPI registration check,
  database migration and seeding before anything is mapped, the health endpoints, the
  shared middleware pipeline, with the MiniProfiler step inserted when
  `ApplicationSettings:UseMiniProfiler` is true, the OpenAPI document, the gRPC
  reflection service in Development only, and disposal of the bootstrap logger factory on
  `ApplicationStopped`; the host maps its own gRPC services, hubs and MCP endpoint after it.
- **The composed call deliberately leaves two things to the host.** It does not register the OpenAPI
  document: the host keeps its own `builder.Services.AddOpenApi();` line, because the XML-comment
  generator attaches a project's controller summaries only at an `AddOpenApi` call site compiled in
  that project (`ServiceHostBuilderExtensions.cs`), and `UseMmcaServiceHostAsync` fails
  startup with `InvalidOperationException` when no `v1` document is registered
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostOpenApi.cs`); every adopter
  keeps the line (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`). And it makes
  no vendor call: Key Vault, the Azure Monitor exporter and a cloud broker transport enter only
  through the callbacks (`ServiceHostBuilderExtensions.cs`, `MmcaServiceHostOptions.cs`),
  under the boundary ADR-134 records.
- **The composed call is opt-in.** It is one package over the same registrations, and a host that
  keeps calling `AddModuleHost`, the individual registrations and `AddMmcaApplicationPipeline` in
  that order is still correct. Helpdesk composes by hand without `AddMmcaServiceHost`: it calls
  `AddModuleHost` itself (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`), makes its
  own `AddForwardedJwtBearer` call when `Authentication:JwtBearer:Authority` is set,
  otherwise calling `AddCommonAuthentication` (the default branch: the host's own `Identity`
  module signs people in, so the host validates the tokens it issues), and runs `moduleHost.RegisterModules` inside its own
  `AddMmcaApplicationPipeline` call. Every
  Store and ADC service host calls it on that branch, one citation each: Store
  Catalog (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`), Identity
  (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`) and Sales
  (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`); ADC Identity
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`), Conference
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`), Engagement
  (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`) and Notification
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`). `IModule` and
  `ModuleLoader` are untouched by it. The forwarded-JWT audience rule
  counts a composed host that does not select `ServiceHostAuthentication.TokenIssuer` as a
  forwarded-JWT host, since the composed call makes the guarded `AddForwardedJwtBearer` call itself
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Api/ArchitectureRules.ForwardedJwt.cs`, `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Api/ForwardedJwtAudienceTestsBase.cs`);
  the two token issuers select it (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`, `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`).
- **Registration order is a Kahn topological sort over the declared names.** The loader sorts before
  it registers anything (`ModuleLoader.cs`); the sort builds an in-degree map plus a reverse
  adjacency list, seeds a queue with the zero-in-degree modules, and drains it
  (`ModuleLoader.cs`), so a dependency's DI registrations are always in the container before
  a dependent's `Register` runs. A declared name that no discovered module supplies is skipped while
  building the graph and never blocks the sort (`ModuleLoader.cs`).
- **A cycle is a startup failure that names the cycle.** If fewer modules come out of the sort than
  went in, the remainder is circular and the loader throws `InvalidOperationException` listing them
  (`ModuleLoader.cs`); `ModuleLoaderTests.cs` asserts both the message and the member
  names.
- **Enablement is configuration, and absence means off.** `ModulesSettings` binds the `Modules`
  section as a name-to-`ModuleSettings` dictionary keyed case-insensitively, so `Modules:catalog`
  and a module named `Catalog` are the same entry
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ModulesSettings.cs`), and
  `IsModuleEnabled` returns true only when the key exists **and** `Enabled` is true
  (`ModulesSettings.cs`). A module missing from configuration is therefore treated as disabled,
  even though `ModuleSettings.Enabled` itself defaults to `true`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ModuleSettings.cs`); `ModuleLoaderTests.cs`
  pins that behavior.
- **The UI heads read the same switch with the same rule.** A UI head registers a module's UI only
  when `UIModuleConfiguration.IsModuleEnabled(configuration, name)` says so
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Settings/UIModuleConfiguration.cs`), which
  applies the service hosts' rule: the `Modules:{name}` key must exist and its `Enabled` must not be
  false. The Blazor server head forwards the resolved flags (and nothing else from the section)
  to the WebAssembly client as the `modules` section of `/client-config`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/ClientConfig/ClientConfigEndpointExtensions.cs`, built by `BuildModulesSection`), which the client loads into configuration before it registers modules, so the
  interactive client registers exactly the modules its server head rendered. `Modules` is a reserved
  client-config section name (`ClientConfigBuilder.cs`). A MAUI head has no server head and reads its
  own `Modules` section. Both sides match names the same way: the UI rule reads `IConfiguration`,
  whose keys are case-insensitive, and `ModulesSettings` keys its dictionary with
  `StringComparer.OrdinalIgnoreCase` (`ModulesSettings.cs`).
- **Disabled means absence.** For a disabled module the loader never calls `Register`: it logs the
  skip, records the name and registers nothing (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`, pinned by `ModuleLoaderTests.cs`).
  A contract of the disabled module that an enabled module still resolves must be registered by the
  host (a remote client such as a typed gRPC client), and when the dependent sets
  `RequiresDependencies` the consumer also lists the module under `RemoteDependencies`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/IModule.cs`). The framework has no stub path: `IModule`
  has no member for one, so the dependent resolves either the real implementation or the host's
  remote client, and a contract nobody registered fails at resolution rather than answering a
  degraded default.
- **`Dependencies` declares the graph; `RequiresDependencies` decides whether a gap is fatal.** The
  loader computes the module's disabled dependencies, then narrows them to "unsatisfied" by removing
  any name the consumer listed under `Modules:{Module}:RemoteDependencies`
  (`ModuleLoader.cs`, `ModulesSettings.cs`, `ModuleSettings.cs`). With `RequiresDependencies = true` an unsatisfied dependency throws at
  startup with remediation text naming the three options (`ModuleLoader.cs`); with the
  default `false` the loader logs a warning that the host must register any of the dependency's
  contracts the module resolves, and the module starts (`ModuleLoader.cs`). A
  disabled dependency declared remote logs at Information instead. Only the
  strict branch is under test:
  `ModuleLoaderTests.cs` asserts that a `RequiresDependencies = true` module with an
  unsatisfied disabled dependency throws, and `ModuleLoaderTests.cs` asserts that the same
  strictness passes once that dependency is declared under `RemoteDependencies`. The default `false`
  warn-and-continue path has no test of its own.
- **A module reads the host's configuration; the loader adds no source of its own.** The loader
  hands the host's configuration builder unchanged to each enabled module's `Register`
  (`ModuleLoader.cs`), and `ModuleLoaderTests.cs` pins that it adds no
  configuration source. A module's settings therefore live in the host's `appsettings*.json` and its
  other configuration sources, so no file a module carries can override Key Vault or environment
  variables (`MMCA.Common/CHANGELOG.md`).
- **Composition also shapes the HTTP surface, seeding and health.** `AddAPI(modulesSettings)`
  installs `ModuleControllerFeatureProvider`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`), which removes
  from MVC discovery any controller whose assembly name or namespace contains a `.{ModuleName}.`
  token for a disabled module, so those endpoints are never mapped instead of mapping and then
  failing with a 500
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/ModuleControllerFeatureProvider.cs`).
  Seeders run only for enabled modules and in registration order (`ModuleLoader.cs`),
  invoked from startup database initialization
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs`).
  `AddModuleHealthChecks` publishes one `module-{Name}` check per module, Healthy when enabled and
  Degraded when disabled (`DependencyInjection.cs`, the loops).

The module inventory is small and explicit. **MMCA.Store has three:** `CatalogModule` (leaf, `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/CatalogModule.cs`), `IdentityModule`
(leaf, `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/IdentityModule.cs`) and `SalesModule`, which declares `["Catalog", "Identity"]` with
`RequiresDependencies = true`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/SalesModule.cs`) and publishes two
cross-module contracts of its own, both consumed by Identity: `IUserSalesExportService` for the
data-subject export and `ICustomerOpenOrderService`, which account deletion asks whether the customer
still has an order that needs its delivery details
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/DependencyInjection.cs`).
Store has two data-subject export edges into Identity, Sales and Catalog, which is why Store's
`IdentityModule.Register` adds both `AddUserDataExportSection<SalesUserDataExportSection>()` and
`AddUserDataExportSection<CatalogUserDataExportSection>()`
(`MMCA.Store.Identity.API/IdentityModule.cs`). **MMCA.ADC has four:**
`IdentityModule` (leaf, `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/IdentityModule.cs`), `ConferenceModule`
(no declared dependencies, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/ConferenceModule.cs`),
`EngagementModule` (`["Conference"]`, strict, `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/EngagementModule.cs`) and
`NotificationModule` (`["Identity"]`, strict, `MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.API/NotificationModule.cs`).
No module in either app registers a stub: `IModule` has no member for one
(`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/IModule.cs`).
**MMCA.Helpdesk has two:** `TicketsModule`
(`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.API/TicketsModule.cs`) and
`IdentityModule`
(`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.API/IdentityModule.cs`), both leaves
that override neither defaulted member, and both enabled in the one host's `Modules` section
(`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json`). Seeders exist for Store Catalog,
Identity and Sales, ADC Identity and Conference, and Helpdesk Identity, whose `IdentityModuleSeeder`
creates the first administrator
(`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.API/Seeding/IdentityModuleSeeder.cs`);
ADC Engagement, ADC Notification and Helpdesk Tickets ship none.

The per-service configuration is where "the monolith with one module enabled" becomes literal. Store
Catalog enables `Catalog` and disables both peers with no remote declarations
(`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/appsettings.json`); Store Sales enables
`Sales` and declares `["Catalog", "Identity"]` as `RemoteDependencies`
(`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json`), then registers typed
gRPC clients for the two contracts in the pipeline steps after `moduleHost.RegisterModules`
(`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`); because the host names
only its own module assembly, the peer modules are never discovered there and register nothing.
Each ADC host's `Modules` section lists only its own module, pinning no peer to `false`. ADC
Engagement declares
`["Conference"]` remote (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/appsettings.json`, the list) and ADC Notification declares `["Identity"]` remote
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/appsettings.json`, the list),
while ADC Conference and ADC Identity each enable one module and declare nothing remote
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json`, `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json`). Those declarations
cover only the peers a module lists in `Dependencies`. Every ADC host also wires at least one peer
gRPC client it declares nowhere: Conference wires Engagement's `IBookmarkCountService` and
verified-participant clients
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`), Engagement wires
Notification's live-channel client and Identity's verified-user lookup client
(`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`), Notification wires
Conference's event-live validation client
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`), and Identity wires the
Engagement, Notification and Conference export clients and Engagement's ticket-invitation client
(`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`). The Trade-offs record
those undeclared edges.

## Rationale
- **Reflection discovery keeps hosts out of the module registration business.** A host names the
  assemblies and gets whatever `IModule` types they contain: no per-module registration call, no
  ordering to get right, and no hand-maintained handler list to keep in step with the module
  (`ModuleLoader.cs`). Naming the assemblies is what makes the set discovery sees a property of
  the composition root rather than of whatever the runtime happened to load (`ModuleLoader.cs`).
- **Topological order replaces registration luck.** Cross-module registration depends on ordering,
  and declaring `Dependencies` makes that ordering explicit and machine-checked instead of implicit
  in the order the host happens to call things (`ModuleLoader.cs`).
- **Absence plus a host-registered client is what makes extraction a hosting change.** A disabled
  module registers nothing (`ModuleLoader.cs`), and the dependent module's Application and
  Domain code resolves the same contract interface whether the real implementation is in process or
  the host registered a cross-process adapter for it, which is why a module's non-hosting layers are
  identical in-process and extracted. An extracted host, which never discovers its peers, registers
  that adapter itself (`Sales.Service/Program.cs`).
- **Two strictness levels, chosen per module.** A module that genuinely cannot function without a
  peer opts into `RequiresDependencies = true` and fails fast (`SalesModule.cs`, `EngagementModule.cs`, `NotificationModule.cs`); everything else starts with a warning when
  a declared peer is disabled, and any contract of that peer it resolves must be registered by the
  host or it fails at resolution.
- **`RemoteDependencies` keeps strictness usable after extraction.** Without it, every strict module
  would have to be relaxed to run in its own service, losing the check in the very topology that
  needs it most; instead the operator states the dependency is satisfied out of process
  (`ModuleSettings.cs`, `ModuleLoader.cs`).
- **Composition lives in configuration, so one build serves N deployments.** The same assemblies run
  as a combined host or as a set of single-module services with no code change; the only difference
  is the `Modules` section each host reads (`ModulesSettings.cs`, plus the per-service
  `appsettings.json` blocks cited above).

## Trade-offs
- **The composition root has to name every module assembly.** Discovery scans exactly the list it is
  handed (`ModuleLoader.cs`), so adding a module to a host is a third edit beside the project
  reference and the `Modules` configuration entry: the assembly list in that host's `Program.cs`
  (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`). An assembly left out
  of the list contributes nothing: the module is never discovered, so it is neither registered nor
  recorded as disabled and gets no `module-{Name}` health check (`ModuleLoader.cs`, `DependencyInjection.cs`). It is invisible rather than an error. The trade is deliberate: an ambient scan would make
  the same omission depend on whether some code path happened to load the assembly first
  (`ModuleLoader.cs`).
- **Stubs degraded silently by design (superseded 2026-12-05: stubs are removed, so a contract no
  host registered fails at resolution instead).** A stub answered success-shaped defaults: no product variant
  (`DisabledProductVariantService`), no customer (`DisabledCustomerService`) and empty exports
  (`DisabledUserSalesExportService`, `DisabledUserCatalogExportService`), four Store classes deleted
  on 2026-12-05. The export stubs were the sharpest case: because the stub answered successfully, the
  consuming section reported itself `Complete` with nothing in it rather than unavailable (the section
  still reports `Complete` for any answer its peer returns, `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ExportUserData/SalesUserDataExportSection.cs`),
  so a data-subject export assembled while a module was disabled read as a complete document.
  A wrongly disabled module therefore produced plausible wrong answers rather than an error, with
  a Degraded `module-{Name}` health check and a log line as the only startup signal. Today a disabled
  module registers nothing, so a contract no host registered fails at resolution
  (`ModuleLoader.cs`), and a single-module host whose one module is disabled fails startup
  (`ModuleHostContext.cs`).
- **The dependency graph is a hand-written declaration, not a derived fact.** Five modules consume a
  peer over gRPC without listing it in `Dependencies`. ADC Conference consumes Engagement's
  `IBookmarkCountService` and verified-participant contracts (`ConferenceModule.cs` versus
  `Conference.Service/Program.cs`).
  ADC Engagement declares only `["Conference"]`, and lists only Conference under `RemoteDependencies`,
  yet its host wires Notification's live-channel client and Identity's verified-user lookup client
  (`EngagementModule.cs` versus
  `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`, `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/appsettings.json`). ADC Notification declares
  only `["Identity"]`, and lists only Identity under `RemoteDependencies`, yet its host wires
  Conference's event-live validation client (`NotificationModule.cs` versus
  `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`, `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/appsettings.json`). ADC
  `IdentityModule` declares no `Dependencies` yet its host wires the Engagement, Notification and
  Conference export clients and Engagement's ticket-invitation client
  (`MMCA.ADC.Identity.API/IdentityModule.cs` versus
  `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`). Store Identity consumes
  the Sales and Catalog export services and Sales' open-order check while its `IdentityModule`
  declares no `Dependencies` at all (`MMCA.Store.Identity.API/IdentityModule.cs` versus
  `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`). The open-order edge is the
  one of the three that is not best effort: when Sales gives no answer, `DeleteUserHandler` refuses to
  delete an account linked to a customer
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`). Neither the
  topological sort nor the `RequiresDependencies` check knows about those edges. Nothing derives
  `Dependencies` from the interfaces a module actually resolves. What is pinned is the declaration
  against a written expectation: `ModuleConformanceTestsBase<TModule>` asserts `Name`, `Dependencies` and
  `RequiresDependencies` (read through the `IModule` interface, so a leaf module is checked against
  the framework defaults too)
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/ModuleConformanceTestsBase.cs`, facts).
  That turns a silent edit of a declaration into a red test. It is opt-in per module, and every
  module in the three applications subclasses it: Store Catalog, Identity and Sales
  (`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.API.Tests/SalesModuleTests.cs`, the other two), the four ADC modules (each, for example
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.API.Tests/ConferenceModuleTests.cs`) and
  Helpdesk Tickets and Identity
  (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Tickets/TicketsModuleTests.cs`,
  `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Identity/IdentityModuleTests.cs`).
- **Nothing at startup proves a declared remote dependency is wired.** `RemoteDependencies` only
  relaxes the strictness check (`ModuleLoader.cs`); it does not look for the typed gRPC
  client the host is expected to register after discovery. The loader carries no
  validator for that, because an extracted host names only its own module assembly and never
  discovers its peers, so there is no peer registration for such a check to re-resolve
  (`MMCA.Common/CHANGELOG.md`). A forgotten or mistyped client registration therefore leaves the
  contract with no registration at all, which surfaces as a resolution failure rather than as a
  silent default answer.
- **Names are strings, matched case-insensitively throughout.** The loader's own maps key on `Name`
  case-insensitively: the module and seeder indexes and the sort graph (`ModuleLoader.cs`). The
  configuration lookup matches the same way: `ModulesSettings` is a dictionary built on
  `StringComparer.OrdinalIgnoreCase`, which configuration binding keeps (`ModulesSettings.cs`),
  and `IsDependencyRemote` compares `RemoteDependencies` entries ignoring case too. Casing
  is therefore not a silent failure mode (two modules or two seeders whose names differ only by case
  fail startup naming both types, `ModuleLoader.cs`), but a rename is: renaming a module
  without updating every dependent's `Dependencies` list and every host's `Modules` section yields a
  module treated as disabled. In a single-module host, which is every Store and ADC service host
  today, that fails startup because no discovered module is enabled
  (`ModuleHostContext.cs`); in a host with another enabled module, such as Helpdesk's, that
  check passes and the signals are a Degraded health check and log lines, while the renamed module's
  controllers stay mapped without its services (the next bullet). A seeder left on the old name logs
  a Warning that it will never run (`ModuleLoader.cs`).
- **Controller filtering does not read "disabled" the way the loader does.** The provider builds its
  disabled set from the entries **present** in the `Modules` section whose `Enabled` is false
  (`ModuleControllerFeatureProvider.cs`), while the loader treats a module missing from that
  section as disabled (`ModulesSettings.cs`). A module simply left out of configuration
  therefore gets no `Register` call and none of its services, yet keeps its controllers mapped: the
  map-then-500-on-request case this provider exists to prevent
  (`ModuleControllerFeatureProvider.cs`). Store's hosts enumerate their whole module set and
  pin each disabled peer to `"Enabled": false`
  (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/appsettings.json`), and the Helpdesk
  seed lists both of its modules
  (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json`). Each ADC host lists only its
  own module and pins no peer
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json`), so it leans on the
  absence rule for its peers; the divergence stays latent while such a host carries no peer module's
  controllers, because MVC finds controllers through the host's referenced assemblies and each ADC
  service project references only its own module's `.API` project, reaching its peers through their
  `.Contracts` (and `.Shared`) projects
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/MMCA.ADC.Conference.Service.csproj`; the Engagement, Identity and Notification service projects follow the same
  pattern). The accepted position is
  that a host enumerates its modules rather than leaning on the absence rule, which Store follows and
  ADC does not.
- **Controller filtering is coupled to assembly and namespace naming.** A disabled module's
  controllers are found by a `.{ModuleName}.` substring test on the assembly name or namespace
  (`ModuleControllerFeatureProvider.cs`), so a project that does not follow the
  `MMCA.{Repo}.{Module}.{Layer}` convention keeps its endpoints mapped while its services are absent.
- **Every module is constructed by `Activator.CreateInstance`** (`ModuleLoader.cs`), so a module
  type needs a public parameterless constructor and cannot take injected dependencies; anything a
  module needs at registration time has to arrive through the `Register` parameters.

## Revision (2026-10-01)
The decision is unchanged; four statements are corrected against the code. A `GetTypes()` failure is no longer
a skip: a `ReflectionTypeLoadException` keeps the types that did load and logs at Error, and only any other
exception drops the assembly (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`,
`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Modules/ModuleLoaderTests.cs`). Module names are not
matched case-insensitively everywhere: the `Modules` configuration lookup is an ordinal `TryGetValue`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ModulesSettings.cs`). An extracted host never
discovers its peers, so it registers gRPC clients rather than replacing peer stubs
(`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`). Store's inventory grew a Catalog export
contract: `CatalogModule` stubs `IUserCatalogExportService`
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/CatalogModule.cs`) and Identity adds a Catalog
export section (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/IdentityModule.cs`), an undeclared
edge now named beside the ADC one. `DisabledAttendeeQueryService` is listed as an empty attendee list rather
than an export, and the ADR-015 isolation base is cited at its new `Bases/Layering/` path.

## Revision (2026-10-06)
- No content change: the decision, the module inventory and every behavioral statement still match
  the code.
- The code references in this ADR were re-checked against the source. `ModuleIsolationTestsBase` now holds
  seven facts.

## Revision (2026-10-07)
Re-verified against current source. The decision, the module inventory and every behavioral
statement are unchanged: `AddModuleHealthChecks` still publishes one Healthy `module-{Name}` check per
enabled module and one Degraded check per disabled module, startup database initialization still runs
the module seeders, and ADC Conference still wires Engagement's `IBookmarkCountService` client without
declaring Engagement in `Dependencies`.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-19)
No decision changed. The Trade-offs count of declaration-checked modules moves from five of eight to
seven of eight: ADC adds `ConferenceModuleTests`, which pins `Conference` with no dependencies and
`RequiresDependencies` false
(`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.API.Tests/ConferenceModuleTests.cs`), and `EngagementModuleTests`, which pins `Engagement` depending on `Conference` with
`RequiresDependencies` true
(`MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.API.Tests/EngagementModuleTests.cs`). Helpdesk Tickets is the one module still unchecked. The undeclared Conference-to-Engagement
gRPC edge recorded in the 2026-10-07 revision is unchanged, and the new test pins that declaration as it
stands rather than resolving it.

Same date, separately: the Helpdesk host no longer calls `DiscoverAndRegister` as a bare statement.
It runs inside a `Register` step of `services.AddMmcaApplicationPipeline(...)`
(`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`, step), so discovery sits
between `AddApplication()` and `AddApplicationDecorators()` by construction. The scan input is
unchanged (one named assembly, `typeof(TicketsModule).Assembly`).

## Revision (2026-10-21)
Re-verified against current source. The decision, the strictness rules and the undeclared
Conference-to-Engagement gRPC edge are unchanged (`ConferenceModule` still declares no
`Dependencies`); the Conference module's stub set and the live-validation stub grew.

1. `ConferenceModule` registers three stubs, not two: `ISessionBookmarkValidationService`,
   `IEventLiveValidationService` and the data-subject export contract `IUserConferenceExportService`
   backed by `DisabledUserConferenceExportService`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/ConferenceModule.cs`, class; `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Exports/DisabledUserConferenceExportService.cs`).
   `ConferenceModuleTests.AssertDisabledStubs` asserts all three
   (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.API.Tests/ConferenceModuleTests.cs`, the export stub).
2. `DisabledEventLiveValidationService` has five fail-open members: the fifth,
   `GetOverlappingSessionIdsAsync`, answers an empty overlapping-session set
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/Live/DisabledEventLiveValidationService.cs`).
3. The Trade-offs list of empty-export stubs now names the two it omitted:
   `DisabledUserConferenceExportService` (above) and Store's `DisabledUserCatalogExportService`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Exports/DisabledUserCatalogExportService.cs`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision, the module inventory, the strictness rules and both
undeclared gRPC edges are unchanged: `ConferenceModule` and Store's `IdentityModule` still declare no
`Dependencies`, each extracted host still names only its own module assembly in a three-line
`AddModuleHost` call, and the Store Sales gRPC clients are still registered after the loader.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision, the module inventory, the strictness rules, the
health-check behavior and the stub behavior are unchanged: `AddModuleHealthChecks` still publishes
one Healthy `module-{Name}` check per enabled module and one Degraded check per disabled module,
`SalesModule` still declares `["Catalog", "Identity"]` with `RequiresDependencies = true`, and the ADC
Identity host still names only the `IdentityModule` assembly. The record of undeclared gRPC edges
was incomplete, and the ADR-008 reading was half right.

1. The Trade-offs list of undeclared cross-module gRPC edges names three more consumers beside ADC
   Conference and Store Identity. ADC Engagement declares only `["Conference"]`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/EngagementModule.cs`) yet its host
   wires `AddNotificationLiveChannelClient`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`). ADC Notification declares
   only `["Identity"]`
   (`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.API/NotificationModule.cs`) and
   lists only Identity under `RemoteDependencies`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/appsettings.json`) yet its host
   wires `AddConferenceEventLiveValidationClient`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`). ADC `IdentityModule`
   declares no `Dependencies`
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/IdentityModule.cs`) yet its host
   wires the Engagement, Notification and Conference export clients
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`). The 2026-10-26
   revision's "both undeclared gRPC edges" is left as written and is superseded by this item. The
   Decision's per-service configuration paragraph no longer presents ADC Conference as the only host
   wiring an undeclared peer client: it names all four ADC hosts and the ADC Identity `Modules` block
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json`).
2. ADR-008 treats only `ModuleLoader` as Context
   (`Website/docs-src/adr/008-service-extraction-topology.md`); the `Disabled*` stubs appear in its
   Decision, in the Strangler Fig extraction step, as does its "one module enabled" sentence. The Context paragraph and the Related entry now say so.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-11-17)
The UI half of module enablement now follows this ADR's rule (MMCA.Common #758, the UI drift wave,
v1.301.0; plan in the workspace `Docs/Planning/Drift/UiProjects-plan.md`, item A10).

1. **The rule was inverted on the UI side.** Before this change `UIModuleConfiguration.IsModuleEnabled`
   treated a module missing from configuration as enabled, the opposite of `ModulesSettings`, so the
   same `Modules` section could mean two things depending on which host read it.
2. **The WebAssembly client never saw the server head's switch.** It read its own static
   `wwwroot/appsettings.json` (ADC's had no `Modules` section at all), and `/client-config` did not
   forward the section, so a module disabled on the server head was rendered on prerender and came back
   once the page went interactive. `/client-config` now carries the head's resolved flags, so the
   client registers the same set.
3. **Consumers.** ADC and Store list every module in each server and MAUI head; Store's redundant
   WebAssembly `Modules` section is deleted. A UI head that gates registration on the switch must list
   every module it registers, because a missing key is now off.
4. **Decision** gains the bullet "The UI heads read the same switch with the same rule".

## Revision (2026-11-23)
Re-verified against current source. The decision, the strictness rules, discovery, the sort, the
health-check and seeding behavior and the five fail-open members of
`DisabledEventLiveValidationService` are unchanged, and five modules still consume a peer over gRPC
without declaring it. Two ADC modules grew a stub, and two undeclared gRPC edges were missing from the record.

1. ADC `EngagementModule` registers three stubs, not two: `IBookmarkCountService`,
   `IUserEngagementExportService` and `IPendingTicketInvitationService` backed by
   `DisabledPendingTicketInvitationService`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/EngagementModule.cs`), which answers that no invitation stands
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/Tickets/Invitations/DisabledPendingTicketInvitationService.cs`).
2. ADC `IdentityModule` is still a leaf with no `Dependencies` but registers two stubs:
   `IAttendeeQueryService` and `IVerifiedUserLookupService` backed by
   `DisabledVerifiedUserLookupService`
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/IdentityModule.cs`), which returns an empty list
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Users/DisabledVerifiedUserLookupService.cs`).
   The Trade-offs list of silently degrading stubs now names both new stubs.
3. The record of undeclared gRPC edges gains two entries. The ADC Engagement host also wires
   `AddIdentityVerifiedUserLookupClient`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`) while `EngagementModule`
   declares only `["Conference"]` (`EngagementModule.cs`) and the host lists only Conference
   under `RemoteDependencies`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/appsettings.json`). The ADC Identity
   host also wires `AddEngagementTicketInvitationClient`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`). Both consuming modules
   were already on the list, so the count of five stands.

## Revision (2026-12-01)
The module loader lost three pieces of surface and `ModulesSettings` changed comparer in MMCA.Common
v1.326.0 (PR #833, `MMCA.Common/CHANGELOG.md`). `IModule`, discovery, the sort, the strictness
rules, the stubs and the controller filter's missing-entry semantics are unchanged.

1. **No per-module configuration files.** The loader no longer adds `modules.{name}.json` or
   `modules.{name}.{environment}.json` before `Register`; it hands the host's configuration builder
   to each enabled module unchanged
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`), so a file a
   module carries can no longer override Key Vault or environment variables. `DiscoverAndRegister`
   drops its `environmentName` parameter. The Decision bullet "Per-module configuration
   arrives by naming convention" is replaced by "A module reads the host's configuration".
2. **`ValidateRemoteDependencies` is removed.** It re-resolved the services a disabled dependency's
   stub registered, but an extracted host names only its own module assembly, never discovers its
   peers and so never registers their stubs, which left it nothing to check. The disabled branch no
   longer snapshots stub descriptors (`ModuleLoader.cs`). The Decision bullet that recorded
   the validator as unwired is deleted, and the Trade-off that called it unadopted is replaced by
   "Nothing at startup proves a declared remote dependency is wired".
3. **`ModulesSettings` matches module names case-insensitively**
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ModulesSettings.cs`), as the
   loader already did, so the Decision's UI-heads bullet no longer names a casing difference and the
   Trade-off on unevenly matched names is rewritten. The ordinal lookup recorded in the 2026-10-01
   revision is superseded. The controller filter still builds its disabled set from entries present
   in the section, and that divergence remains an accepted trade-off.
4. **`AddModuleHost` no longer registers `IOptions<ModulesSettings>`.** It binds the section once and
   hands that copy to the loader and `AddAPI`, because nothing resolved the options registration
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/ModuleHostExtensions.cs`).
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-01)
Re-verified against current source. The decision, the loader's `RegisterDisabledStubs` call
(`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`) and the `IModule`
default no-op (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/IModule.cs`) are unchanged,
and Store's three modules still register stubs
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/CatalogModule.cs`, `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/IdentityModule.cs`, `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/SalesModule.cs`).

1. MMCA.ADC deleted its nine stub classes (`DisabledBookmarkCountService`,
   `DisabledEventLiveValidationService`, `DisabledSessionBookmarkValidationService`,
   `DisabledUserEngagementExportService`, `DisabledUserNotificationExportService`,
   `DisabledUserConferenceExportService`, `DisabledAttendeeQueryService`,
   `DisabledVerifiedUserLookupService`, `DisabledPendingTicketInvitationService`) and every
   `RegisterDisabledStubs` override: no `.cs` file under `MMCA.ADC/Source/` declares a `Disabled*` class
   or overrides `RegisterDisabledStubs`, so every ADC module takes the `IModule` default no-op.
2. Marked in place: the Decision bullet "Disabled means stubs, not absence" now names only Store's
   stubs and says ADC ships none, and the Trade-offs bullet "Stubs degrade silently by design" lists
   only Store's. The dated Revisions keep their wording, so the ADC stubs they name are historical.

## Revision (2026-12-05)
MMCA.Common removes the disabled-module stub hook (owner decision Q1 A). Discovery, the sort, the
strictness rules and the controller filter are unchanged.

1. **`IModule` loses `RegisterDisabledStubs`.** The contract is `Name`, `Dependencies`,
   `RequiresDependencies` and `Register` (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/IModule.cs`). The
   loader's disabled branch logs the skip, records the name in `DisabledModuleNames` and continues
   without registering anything (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`). A
   contract of a disabled module that an enabled module still resolves is the host's to register (a
   remote client), with the module listed under `Modules:{Module}:RemoteDependencies` when the
   dependent sets `RequiresDependencies` (`IModule.cs`; the dependency check at
   `ModuleLoader.cs`).
2. **`ModuleConformanceTestsBase` drops its stub assertion** (`Module_ShouldRegister_ExpectedDisabledStubs`
   and the `AssertDisabledStubs` hook). It asserts `Name`, `Dependencies` and `RequiresDependencies`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/ModuleConformanceTestsBase.cs`).
3. **The consumers delete their stubs.** Store's four (`DisabledProductVariantService`,
   `DisabledCustomerService`, `DisabledUserSalesExportService`, `DisabledUserCatalogExportService`),
   the three module overrides that registered them and their tests go; ADC, which shipped no stubs
   since the 2026-12-01 revision, drops its four empty `AssertDisabledStubs` overrides.
4. Marked in place: the Decision summary, the `IModule` bullet (four members, two defaults), the
   bullet "Disabled means stubs, not absence" (now "Disabled means absence"), the module
   inventory paragraph (Store and ADC), the conformance sentence in the Trade-offs, the Trade-offs bullet
   "Stubs degrade silently by design" (superseded) and Related. The dated Revisions keep their wording, so the
   stubs, the loader's `RegisterDisabledStubs` call and the anchors they name (the 2026-12-01 revision
   included) are historical.

## Revision (2026-12-06)
Re-verified against current source. `IModule`, discovery over the host-named assemblies, the Kahn
sort, the strictness rules, `RemoteDependencies`, the controller filter and the health checks are
unchanged. The loader gained startup checks the ADR did not record, the module host gained one, and the stub
language that survived the 2026-12-05 revision is corrected.

1. **Duplicate names fail startup and an orphan seeder warns.** `IndexByName` throws
   `InvalidOperationException` naming both types when two modules, or two seeders, share a name
   compared case-insensitively
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`), and `WarnOnUnmatchedSeeders` logs a Warning for a seeder that names no
   discovered module; both are tested
   (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Modules/ModuleLoaderTests.cs`). A disabled dependency declared remote logs at Information, long-standing
   behavior the ADR had not recorded (`ModuleLoader.cs`).
   The Decision's discovery and dependency bullets record them.
2. **A host whose discovered modules are all disabled fails startup.** `RegisterModules` calls
   `ThrowWhenNoModuleIsEnabled`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/ModuleHostContext.cs`, defined). The Trade-off on names no longer says a rename yields "at worst, a warning": in a
   single-module host it fails startup.
3. **The non-strict path no longer "runs against the stub".** With `RequiresDependencies` false the
   loader warns that the host must register any of the dependency's contracts the module resolves
   (`ModuleLoader.cs`). The Rationale bullet "Null-object stubs are what make
   extraction a hosting change" is rewritten as "Absence plus a host-registered client", the
   strictness bullet no longer says other modules degrade, the opt-in bullet no longer names
   `Disabled*` stubs, and the per-service paragraph no longer says peer stubs are never registered.
4. **The Context reads ADR-008 as it stands**: the "one module enabled" sentence at
   `Website/docs-src/adr/008-service-extraction-topology.md`, `ModuleLoader` in its Context, and a Strangler Fig step in which the combined host registers the extracted module's
   contracts as gRPC clients. Related is corrected to match.
5. **Helpdesk calls `AddModuleHost`** (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`)
   and runs `moduleHost.RegisterModules` as a pipeline step; it does not build its own
   `ModuleLoader`. It still makes no `AddMmcaServiceHost` call.
6. **All eight modules are declaration-checked.** Helpdesk adds `TicketsModuleTests`
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Tickets/TicketsModuleTests.cs`).
7. **The composed host gained MiniProfiler steps**: `AddMiniProfilerIfEnabled` before the services
   callback and `AddApplicationProfiling` after the pipeline
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`),
   and the middleware step inserts the profiler when `ApplicationSettings:UseMiniProfiler` is true
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs`).
8. **ADC Conference wires a second undeclared Engagement client**, `AddEngagementVerifiedParticipantClient`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`); still five consuming
   modules. Each ADC host's `Modules` section lists only its own module, so the controller-filter
   Trade-off no longer says every host pins its peers to `false`.
9. **An assembly left out of the host's list is invisible, not "disabled"**: it is never discovered,
   so it is not recorded in `DisabledModuleNames` and gets no health check (`ModuleLoader.cs`, `MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`).
10. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision, the module inventory, the loader, the strictness
rules, the composed service-host call, the controller filter, the health checks and the five modules
with undeclared gRPC edges are unchanged. One superseded Trade-off cited deleted files.

1. **The superseded stub Trade-off no longer cites deleted files.** The bullet "Stubs degraded
   silently by design" names the four Store stub classes the 2026-12-05 revision records as deleted
   (`DisabledProductVariantService`, `DisabledCustomerService`, `DisabledUserSalesExportService`,
   `DisabledUserCatalogExportService`) without file anchors, and describes their effect in the past
   tense. No `Disabled*` class remains under `MMCA.Store/Source/`. The consuming section is at
   `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ExportUserData/SalesUserDataExportSection.cs`.
2. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. `IModule`, the loader, the strictness rules, the composed
service-host call and the controller filter are unchanged, and five modules still consume a peer over
gRPC without declaring it. Helpdesk has a second module, and Store Sales publishes a second contract.

1. **Helpdesk runs two modules in one host.** `IdentityModule`
   (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.API/IdentityModule.cs`) joins
   `TicketsModule`, also as a leaf with only `Name` and `Register`. The host names both assemblies to
   `AddModuleHost` (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`) and enables both in its
   `Modules` section (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json`). The Context,
   the Decision and the controller-filter Trade-off say so.
2. **The Helpdesk host is its own token issuer by default.** With no
   `Authentication:JwtBearer:Authority` it calls `AddCommonAuthentication`, no longer bare
   `AddAuthentication` plus `AddAuthorizationPolicies`
   (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`).
3. **A rename does not fail startup in Helpdesk.** `ThrowWhenNoModuleIsEnabled` throws only when every
   discovered module is disabled
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/ModuleHostContext.cs`), so the Trade-off
   on names limits that outcome to the Store and ADC service hosts.
4. **Helpdesk Identity has a seeder and a conformance test**: `IdentityModuleSeeder`
   (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.API/Seeding/IdentityModuleSeeder.cs`)
   and `IdentityModuleTests`
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Identity/IdentityModuleTests.cs`).
   The live text lists the modules by name instead of counting them.
5. **Store Sales publishes `ICustomerOpenOrderService`** beside `IUserSalesExportService`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/DependencyInjection.cs`), and the Store
   Identity host wires `AddSalesOpenOrderClient`
   (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`), a third undeclared edge of
   `IdentityModule`. `DeleteUserHandler` fails closed on it
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`).

## Related
ADR-008 (the extraction topology that consumes this model: "Each service is the monolith with one
module enabled" is a statement about `ModuleLoader`, which its Context names as how the monolith
loaded every module, and its Strangler Fig step has the combined host register the extracted
module's contracts as gRPC clients now that the `Disabled*` stubs are removed, 2026-12-05), ADR-006 (the database axis of the same split;
a module's data source is orthogonal to its composition), ADR-007 (the typed gRPC clients a host registers for a disabled module's contracts), ADR-014 (`AddApplicationDecorators()` must run after every module's handler scan, which is why
module registration is a distinct, ordered startup step, and the step the composed
`AddMmcaServiceHost` call keeps as a host callback), ADR-134 (the cloud vendor boundary that keeps
vendor registrations out of the composed service-host call and in its callbacks), ADR-015 (the module-isolation fitness
functions that keep cross-module traffic on the `*.Shared` contracts this model registers, `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/ModuleIsolationTestsBase.cs`).
