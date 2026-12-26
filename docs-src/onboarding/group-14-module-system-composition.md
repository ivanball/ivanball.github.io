# 14. Module System, Composition & Configuration

**What this chapter covers.** This is the wiring layer, the code that turns a pile of layered
assemblies into a running host. It answers three questions a new host author asks: *how does the
process discover and assemble its modules?*, *in what order does DI get built so the decorators wrap
the right handlers?*, and *where do the dozens of `appsettings.json` knobs land as typed objects?*
The cast is small but load-bearing: the [`IModule`](#imodule) contract and its
[`IModuleSeeder`](#imoduleseeder) sidekick; the [`ModuleLoader`](#moduleloader) that discovers and
Kahn-sorts them; the two `extension(IServiceCollection)`
[`DependencyInjection`](#dependencyinjection) composition roots (Application and Infrastructure)
plus the [`MmcaApplicationPipelineBuilder`](#mmcaapplicationpipelinebuilder) and the
[`DecoratorPipelineSeal`](#decoratorpipelineseal) marker that together make the ordering rule
enforceable instead of merely documented, the [`QueryCachingOptIn`](#querycachingoptin) marker that
splices the caching pair in, and the framework's own scan-and-decorate helper
[`ServiceCollectionDecoration`](#servicecollectiondecoration) with its
[`ScanRegistration`](#scanregistration) mode and private [`DecorationKey`](#decorationkey); the
[`AssemblyReference`](#assemblyreference) / [`ClassReference`](#classreference) assembly anchors
that the module scans and the architecture tests pin to; the two data-source attributes
([`UseDataSourceAttribute`](#usedatasourceattribute),
[`UseDatabaseAttribute`](#usedatabaseattribute)); the settings types this chapter owns,
[`ApplicationSettings`](#applicationsettings) / [`ModulesSettings`](#modulessettings) /
[`ModuleSettings`](#modulesettings) / [`QueryCachePipelineSettings`](#querycachepipelinesettings) in
Application plus the Infrastructure sections [`MessageBusSettings`](#messagebussettings),
[`SmtpSettings`](#smtpsettings), [`SchedulerSettings`](#schedulersettings) and
[`PushNotificationSettings`](#pushnotificationsettings) (the persistence, auth, caching and outbox
sections the same root binds are documented in [group 07](group-07-persistence-ef-core.md),
[group 08](group-08-auth.md), [group 09](group-09-caching.md) and
[group 04](group-04-events-outbox.md)); the cloud-neutral null-object defaults a vendor adapter
package replaces ([`NullNativePushSender`](#nullnativepushsender),
[`NullPushDeviceRegistrar`](#nullpushdeviceregistrar),
[`NullFileStorageService`](#nullfilestorageservice)) with the vendor-free
[`NativePushPayloads`](#nativepushpayloads) builder the Notification Hubs and SNS adapters share;
the startup posture pair, the one-line summary
[`StartupConfigurationSummaryService`](#startupconfigurationsummaryservice) and the fail-fast
[`CloudAdapterTripwire`](#cloudadaptertripwire) with its carrier
[`CloudAdapterTripwireOptions`](#cloudadaptertripwireoptions), the key-ring persistence notice
([`KeyRingPersistenceNoticeExtensions`](#keyringpersistencenoticeextensions) recording each
[`KeyRingDependentFeature`](#keyringdependentfeature) for
[`KeyRingPersistenceNoticeService`](#keyringpersistencenoticeservice)), plus the
[`ChannelJoinAuthorizerMissingWarningService`](#channeljoinauthorizermissingwarningservice) that
names a fail-closed push-channel posture once (the hub tracks each connection's channel memberships
and join budget in a private [`ConnectionChannels`](#connectionchannels),
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`), the
[`TransportFailure`](#transportfailure) helper
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Diagnostics/TransportFailure.cs`) that the
AWS, Azure and Google Cloud adapter packages share to tell a transient connect, DNS,
dropped-connection or timeout failure from the caller's own cancellation, and the
[`RabbitMqConnectionSecurityNoticeService`](#rabbitmqconnectionsecuritynoticeservice) that names a
default-credential or cleartext broker connection; the broker transport boundary
([`IBrokerTransport`](#ibrokertransport), [`MessageBusProviders`](#messagebusproviders),
[`BrokerTransportContext`](#brokertransportcontext),
[`BrokerTransportPolicies`](#brokertransportpolicies)), the transport-neutral broker model it is
written against ([`BrokerTopology`](#brokertopology), [`BrokerSubscription`](#brokersubscription),
[`BrokerConsumerKind`](#brokerconsumerkind), [`BrokerNaming`](#brokernaming),
[`BrokerHeaders`](#brokerheaders), [`BrokerWire`](#brokerwire),
[`OutgoingBrokerMessage`](#outgoingbrokermessage),
[`IncomingBrokerMessage`](#incomingbrokermessage), [`IBrokerPublisher`](#ibrokerpublisher),
[`IBrokerReceivePipeline`](#ibrokerreceivepipeline) and the
[`BrokerDisposition`](#brokerdisposition) family [`Completed`](#completed) /
[`Redeliver`](#redeliver) / [`DeadLetter`](#deadletter)), and the two built-in transports
[`RabbitMqBrokerTransport`](#rabbitmqbrokertransport) and
[`PostgreSqlBrokerTransport`](#postgresqlbrokertransport) with their internals; the cross-replica
locking pair ([`RedisDistributedLock`](#redisdistributedlock),
[`InProcessDistributedLock`](#inprocessdistributedlock)); the host-scoped job runner
([`ScheduledJobRunner`](#scheduledjobrunner)) with the
[`ScheduledJobModelContributor`](#scheduledjobmodelcontributor) that maps its table, the
[`ExceptionChain`](#exceptionchain) renderer background work records its failures with, and the
[`PeriodicBackgroundService`](#periodicbackgroundservice) base (with its private
[`CycleTurn`](#cycleturn) lock holder) the other fixed-interval sweeps derive from (among them
[`NotificationCleanupService`](#notificationcleanupservice) and the PostgreSQL transport's
[`PostgreSqlDeadLetterCleanupService`](#postgresqldeadlettercleanupservice)); the broker-side
consumer machinery a host composes ([`IBrokerConsumerBuilder`](#ibrokerconsumerbuilder) and its
[`BrokerConsumerBuilder`](#brokerconsumerbuilder), the
[`BrokerReceivePipeline`](#brokerreceivepipeline) that dispatches each delivered event through
[`IBrokerMessageConsumer`](#ibrokermessageconsumer), the per-handler
[`InboxHandlerLoop`](#inboxhandlerloop) both broker consumers run their handlers through, and
[`UpcastingIntegrationEventConsumer<TEvent>`](#upcastingintegrationeventconsumertevent) with its
[`UpcastDispatch`](#upcastdispatch) cache) with the boot-time
[`EventUpcasterStartupValidator`](#eventupcasterstartupvalidator); the scoped
[`TenantContext`](#tenantcontext) and the ambient-context carriers that let a hop off the request
call stack act as the identity that queued the work ([`AmbientOrigin`](#ambientorigin) with its
published [`OriginSnapshot`](#originsnapshot) and [`RestoreHandle`](#restorehandle),
[`ScopedUserOverride`](#scopeduseroverride),
[`ImpersonatingCurrentUserService`](#impersonatingcurrentuserservice),
[`ConsumerOriginRestore`](#consumeroriginrestore), and [`OriginClaims`](#originclaims) with its
[`Captured`](#captured) read-back for the permission and view-as claims) and the origin signing that
makes a restored identity tamper-evident ([`OriginSigner`](#originsigner) over an
[`OriginEnvelope`](#originenvelope) per [`OriginHop`](#originhop), its
[`OriginVerdict`](#originverdict) and [`OriginSigningMetrics`](#originsigningmetrics), the
[`OriginSigningSettings`](#originsigningsettings) with their
[`OriginSigningMode`](#originsigningmode) and
[`OriginSigningSettingsValidator`](#originsigningsettingsvalidator), and
[`OriginSigningRegistration`](#originsigningregistration) with
[`OriginSigningNoticeService`](#originsigningnoticeservice)); the internal-command queue a host
composes for deferred work ([`IInternalCommand`](#iinternalcommand),
[`IInternalCommandScheduler`](#iinternalcommandscheduler),
[`IInternalCommandAdministration`](#iinternalcommandadministration) with its
[`InternalCommandDeadLetter`](#internalcommanddeadletter) projection, the
[`IInternalCommandDeadLetterHandler<in TCommand>`](#iinternalcommanddeadletterhandlerin-tcommand)
callback with its [`InternalCommandDeadLetterNotice`](#internalcommanddeadletternotice), the
[`InternalCommandNameAttribute`](#internalcommandnameattribute) that keeps a rename from orphaning
rows and the [`InternalCommandExecution`](#internalcommandexecution) marker (with its
[`Scope`](#scope) handle) that tells a handler it is running on the durable path, plus the
blob-delete contract a host implements with its own record,
[`IDeleteBlobInternalCommand`](#ideleteblobinternalcommand), handled by a subclass of
[`DeleteBlobInternalCommandHandlerBase<TCommand>`](#deleteblobinternalcommandhandlerbasetcommand),
and the ready-made
[`DeleteUserPushInstallationsInternalCommand`](#deleteuserpushinstallationsinternalcommand) handled
by
[`DeleteUserPushInstallationsInternalCommandHandler`](#deleteuserpushinstallationsinternalcommandhandler));
the two resolvers that answer a composition question a plain settings property answered badly,
[`ApplicationNamespace`](#applicationnamespace) and
[`SmtpTransportSecurity`](#smtptransportsecurity); and the shared **Users** use-case bases that two
apps compose into their own Identity modules. The detailed per-type sections follow; this overview
shows how the pieces fit together at runtime.

`[Rubric §7, Microservices Readiness]` (assesses whether modules can be enabled, disabled, and
deployed independently with minimal coupling) is the lens this whole chapter is built around: the
module system is *the* boundary that lets MMCA.ADC run as four separate service processes, each
booting one module from the **same module code**, picked by the host. `[Rubric §12,
Performance & Scalability]` and `[Rubric §3, Clean Architecture]` also run throughout: composition is
where the inward-pointing dependency rule gets physically realized (Infrastructure references
Application references Domain references Shared), and where cross-cutting concerns are registered once
for every module rather than per-feature. The ADRs that explain *why* this shape exists are
[ADR-059](https://ivanball.github.io/docs/adr/059-module-contract-and-composition.html) (the module
contract itself), [ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)
(service-extraction topology), [ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)
(database-per-service) and [ADR-014](https://ivanball.github.io/docs/adr/014-cqrs-decorator-pipeline.html)
(the decorator pipeline whose ordering rule this chapter enforces).

## The module contract and the boundary it creates

A **module** is the unit of cohesion above a feature slice: Conference, Engagement, Identity,
Notification. Each one implements [`IModule`](#imodule)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/IModule.cs`): a display `Name`, an
optional `Dependencies` list of other module names, a `RequiresDependencies` flag, and one
`Register(services, configuration, applicationSettings)` method that wires that module's own
services. Two of those four members are default-implemented on the interface (`Dependencies => []`
and `RequiresDependencies => false`), so a leaf module is just `Name` plus `Register`. ADC's modules
are deliberately thin: `ConferenceModule`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/ConferenceModule.cs`) is about twenty
lines, just `Name` plus a `Register` that forwards to a parameterless `AddConferenceModule()`
extension method. The contract has no disabled-module hook: the loader only logs and records a
disabled module (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`), and the
`RequiresDependencies` doc puts the burden where it lands, on the host, which must register any
contract of a disabled dependency that an enabled module resolves (for example a remote client).

The crux of the extraction boundary is that one module assembly can boot in two topologies. When
Conference runs in its own service, that host names only the Conference module's assembly, so
Engagement does not run there, yet Conference's `GetSessionBookmarkCountsHandler` still needs
Engagement's `IBookmarkCountService`. The host's pipeline therefore registers a typed gRPC client
pointed at the real Engagement process with a `Replace` registration; since nothing else in that host
registers the contract, the call simply adds the scoped gRPC adapter
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`). Application code
never learns which path it got; the transport choice lives entirely at the composition edge
([ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)). `[Rubric §2,
Design Patterns]` applies here: this is a clean strategy pairing (in-process service or remote
client, chosen at composition) rather than scattered `if (moduleEnabled)` checks.

## Discovery and Kahn-ordered registration

[`ModuleLoader`](#moduleloader)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`) is the engine. Its one
`DiscoverAndRegister` overload takes the assemblies to scan as a required parameter: there is no
AppDomain-scan convenience, and the parameter doc says why, because an AppDomain scan only sees
assemblies already loaded, so a module assembly that is referenced but not yet touched by any code
path would be silently absent from discovery. The scan guards each `GetTypes()` call so one bad
reference never aborts the whole pass: a `ReflectionTypeLoadException` keeps every type that did
load, so one unloadable type does not make the assembly's modules vanish, and any other failure
drops just that assembly; both shapes log at Error, because a module that silently fails to register
is an outage that looks like a configuration choice. It then instantiates every concrete
[`IModule`](#imodule) via `Activator.CreateInstance` and every concrete
[`IModuleSeeder`](#imoduleseeder) into a case-insensitive dictionary keyed by `ModuleName`. Two
modules, or two seeders, that share a name throw with both types named.

Ordering is **Kahn's topological sort** over the modules' declared `Dependencies`. Kahn's algorithm
is BFS over a dependency graph: compute each module's in-degree (count of unprocessed dependencies),
build the reverse adjacency list of dependents, seed a queue with the zero-in-degree modules, and as
each is emitted decrement its dependents' in-degrees, enqueuing any that reach zero. A dependency
name that was never discovered is skipped rather than treated as an edge. Validation does not check
discovery, only configuration: an undiscovered name that configuration enables passes silently, and
one absent from configuration counts as disabled. If fewer modules come out than went in, the
remainder form a cycle or depend on one, and the loader throws with their names. The payoff is an ordering
where a module's DI registrations always exist *before* any dependent registers. The CQRS decorator
pipeline (below) is a separate guarantee: discovery runs inside the application pipeline callback,
so every module handler is in the container before the decorators close it
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/ModuleHostContext.cs`).

For each sorted module the loader checks [`ModulesSettings.IsModuleEnabled`](#modulessettings). A
disabled module is logged, listed in `DisabledModuleNames` and skipped; an enabled one runs
`ValidateModuleDependencies` then `RegisterEnabledModule` and contributes its seeder if one was
found. The loader adds no configuration source of its own: `module.Register(...)` receives the
host's configuration builder unchanged, so a module reads the host's configuration. Dependency
validation is microservice-aware: a dependency that is disabled in-process but listed in that
consumer's [`ModuleSettings`](#modulesettings) `RemoteDependencies` is treated as *satisfied
remotely*, and only a `RequiresDependencies = true` module with a genuinely unsatisfied dependency
throws, with an error message that spells out the three ways to fix it. Each disabled module and
the start and end of each registration emit a `[LoggerMessage]`-generated structured log, so given a
logger (the default is `NullLogger`) the startup log tells you exactly which modules loaded, in what order, and how long each took.

The loader offers no post-build gate for remote dependencies: a remote-declared dependency is
trusted from configuration and logged, and wiring the cross-process replacement (for example a typed
gRPC client) after `DiscoverAndRegister` returns is the host's job. `[Rubric §13, Observability &
Operability]` is the category at play in the log messages above.

The loader is **not** called from inside `AddApplication()`, and a host need not construct it by
hand either. `AddModuleHost` in the API layer
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/ModuleHostExtensions.cs`) binds
[`ApplicationSettings`](#applicationsettings) (validated on start) and
[`ModulesSettings`](#modulessettings), constructs the [`ModuleLoader`](#moduleloader) with the
host's optional bootstrap logger, registers it as a singleton, and hands back a
[`ModuleHostContext`](group-12-api-hosting-mapping.md#modulehostcontext) whose `RegisterModules`
method is the discovery step, and fails start-up when every discovered module is disabled
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/ModuleHostContext.cs`). Discovery
deliberately does *not* run inside `AddModuleHost`: it has to land inside the application pipeline
described next, and its position relative to a host's other steps is a per-host decision. After
discovery the loader also drives startup data through `SeedAllAsync`, which invokes each collected
[`IModuleSeeder.SeedAsync`](#imoduleseeder) in registration order. [`IModuleSeeder`](#imoduleseeder)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/IModuleSeeder.cs`) is a two-member
interface, `ModuleName` (matched case-insensitively against an [`IModule`](#imodule) `Name`) and
`SeedAsync(serviceProvider, cancellationToken)`, deliberately separate from `IModule` so seeding
runs *after* the whole container is built and a real `IServiceProvider` exists.

## The two composition roots, and the pipeline that seals them

Service registration itself lives in two static [`DependencyInjection`](#dependencyinjection)
classes, each using a C# `extension(IServiceCollection services)` block (see
[primer §4](00-primer.md#4-c-build-and-code-style-conventions) for the `extension(T)` syntax, and
[ADR-106](https://ivanball.github.io/docs/adr/106-extension-members-as-public-di-surface.html) for
why the public DI surface is written that way). The **Application** root
(`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`) exposes
`AddApplication()`, which registers four core singletons
([`IDomainEventDispatcher`](group-04-events-outbox.md#idomaineventdispatcher),
[`IEventUpcasterRegistry`](group-05-cqrs-pipeline.md#ieventupcasterregistry),
[`INavigationMetadataProvider`](group-11-navigation-populators.md#inavigationmetadataprovider),
[`IEntityQueryPipeline`](group-03-querying-specifications.md#ientityquerypipeline)) and pulls in the
framework's own FluentValidation validators by assembly. Each of those four singletons is registered
with `TryAddSingleton`, so a host that registered its own first keeps it. Beside them it registers
scoped helpers the same way, among them the
[`AuthenticationValidators`](group-08-auth.md#authenticationvalidators) bundle, the
[`IEntityCacheInvalidator`](group-05-cqrs-pipeline.md#ientitycacheinvalidator) and the do-nothing
[`NullNavigationPopulator<TEntity>`](group-11-navigation-populators.md#nullnavigationpopulatortentity)
every entity falls back to. The upcaster registry is registered unconditionally on purpose: with no
upcasters it is an empty registry whose operations are the identity, so both delivery paths can
depend on it without a null check
([ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html)), and
individual upcasters accumulate through `AddEventUpcaster<TSource, TTarget, TUpcaster>()`
(`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Extensibility.cs`).

The Application root also owns `ScanModuleApplicationServices<TAssemblyMarker>()`
(`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.ModuleScanning.cs`) and its
`Assembly`-typed overload, the convention scan a module's application registration method makes (in
ADC, `AddModule{X}Application`, for example
`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/DependencyInjection.cs`; ADC's
Notification module calls `AddNotificationApplicationServices` instead). Its handler, mapper,
projector, applier and row-scope-provider steps run on the framework's own scanner, not a third-party container
extension: each is one `AddAssignableTypes` call
(`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`) naming a target
type, a lifetime and a [`ScanRegistration`](#scanregistration) mode. Domain-event and
integration-event handlers register as singletons under their interfaces; DTO mappers, the opt-in
[`IEntityDTOProjector<TEntity, TEntityDTO, TIdentifierType>`](group-05-cqrs-pipeline.md#ientitydtoprojectortentity-tentitydto-tidentifiertype)
projectors, request mappers and both update-applier shapes register scoped in `SelfWithInterfaces`
mode, so the class and every interface it implements resolve the same instance within the scope;
command handlers, query handlers and row scope providers
([`IEntityScopeProvider<TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#ientityscopeprovidertentity-tidentifiertype))
register scoped under their interfaces; validators come from FluentValidation's
`AddValidatorsFromAssembly` over the module assembly, and finally a reflection pass `TryAdd`s a
`CommandRequestValidator<,>` for every command implementing `ICommandWithRequest<T>` so an explicit
validator still wins. A scan takes every public, non-abstract, non-compiler-generated class
assignable to the target (an open generic target matches any closed implementation on the class or
its base types) and appends, never de-duplicates.

The **order** of these calls is a hard contract in exactly one respect, and it is the reason
`AddApplicationDecorators()` must come *last*. Decoration goes through the same internal helper,
[`ServiceCollectionDecoration`](#servicecollectiondecoration)
(`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`), one source file
linked into each framework project that scans or decorates. Its `TryDecorateWith` wraps *existing*
registrations only: for each matching non-keyed descriptor it moves the original to a keyed copy
under a fresh private [`DecorationKey`](#decorationkey) (same lifetime, so the container still owns
creation and disposal) and replaces the descriptor in place with a factory that activates the
decorator over that copy. The position is unchanged, so last-registration-wins and `IEnumerable<T>`
order survive, and decorating again wraps the previous decorator, so the one applied last is
outermost. `DecorationKey` compares by reference, not by value, which is what lets stacked
decorators each reach exactly the registration they wrapped. An open generic service type decorates
every *closed* registration of it, closing the decorator over that registration's type arguments,
while an open generic registration cannot be wrapped at all and is left for
`VerifyDecoratorPipeline` to report; the strict `DecorateWith<TService, TDecorator>` variant throws
when nothing is registered yet. So every module's concrete handlers must already be in the container
or there is nothing to wrap, and a handler registered afterwards runs completely unwrapped with
nothing failing at startup to say so. Rather than leaving that as a comment, the framework enforces
it. `AddApplicationDecorators()` finishes by calling `SealPipeline`, which `TryAdd`s a singleton
instance of the private marker [`DecoratorPipelineSeal`](#decoratorpipelineseal), and nine
registration entry points (`ScanModuleApplicationServices`, `AddEntityCrud`, `AddEntityRestore`,
`AddEntityUpdateVerb`, `AddEntityUpdate`, `AddNotificationApplicationServices`, `AddQueryCaching`,
`AddApplicationDecorators` and `AddMmcaApplicationPipeline`) open with `ThrowIfPipelineSealed`,
which scans the collection for that marker and throws a message naming the offending call. Two
handler registrations carry no such guard: `AddApplication()`, which adds the erasure's
push-cleanup handler, and `AddWebhookDelivery()`, which adds the webhook delivery handler but
extends the pipeline builder below rather than the collection. The whole sequence is available as one call,
`AddMmcaApplicationPipeline(configure)`: it runs `AddApplication()`, invokes the callback with a
[`MmcaApplicationPipelineBuilder`](#mmcaapplicationpipelinebuilder)
(`MMCA.Common/Source/Core/MMCA.Common.Application/MmcaApplicationPipelineBuilder.cs`) whose
`ScanModule<TAssemblyMarker>`, `ScanModules(params Assembly[])` and
`Register(Action<IServiceCollection>)` steps are where module discovery, gRPC clients and broker
messaging go, and then closes with `AddApplicationDecorators()`. The builder's constructor is
`internal` precisely so it cannot be created outside that call, because outside it nothing keeps the
decorators last. A third guard, `VerifyDecoratorPipeline()`, is never called automatically: it is
the hook an architecture fitness test calls after replaying a host's own registration sequence. It
throws when the pipeline was never sealed, then takes the effective (last non-keyed) descriptor per
`ICommandHandler<,>` / `IQueryHandler<,>` service type and reports every one that has no
implementation factory, which after decoration is proof that nothing wrapped it.
`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`
and `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/ApplicationPipelineCompositionTests.cs`
are among its callers, as is the ADC twin
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`).

`AddApplicationDecorators` also encodes the **execution order**. Each pipeline is written as a list
outermost first and `DecorateInExecutionOrder` applies it innermost first, because the decoration
applied last is the outermost at runtime, so the command pipeline ends up
`ViewAs -> FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout -> Transactional -> handler`
and the query pipeline
`FeatureGate -> Authorization -> Logging -> Caching -> Validating -> Timeout -> handler`
([ADR-014](https://ivanball.github.io/docs/adr/014-cqrs-decorator-pipeline.html)); the command-only
ViewAs layer refuses every command from a read-only view-as caller (ADR-137). The Caching pair is in
neither list unless the host opted in: `AddQueryCaching()` `TryAdd`s a singleton of the private
[`QueryCachingOptIn`](#querycachingoptin) marker, and `AddApplicationDecorators()` scans for it and
splices the caching decorators in at their ADR-014 position, leaving every other position unchanged.
Because it is a flag read at decoration time, `AddQueryCaching()` itself refuses to run once the
pipeline is sealed, so it belongs before `AddMmcaApplicationPipeline(...)` or inside its callback.
The rationale for each position is written out in the method's own doc comment: authorization sits
outside caching so a denied request neither reads nor populates the cache, validation sits outside
the transaction so an invalid command never opens one, and the timeout budget sits inside validation
and outside the transaction so it covers the database work and cancels it rather than leaving it
open. The decorator types themselves (for example
[`FeatureGateCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#featuregatecommanddecoratortcommand-tresult),
[`AuthorizationCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#authorizationcommanddecoratortcommand-tresult)
and
[`TimeoutCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#timeoutcommanddecoratortcommand-tresult))
are documented in the CQRS-pipeline chapter; this chapter owns only the *wiring* of them. An
optional MiniProfiler pair is registered separately by an opt-in `AddApplicationProfiling()` (in
`DependencyInjection.Profiling.cs`, wrapping through `TryDecorateWith`), never by
`AddApplicationDecorators()`; the composed service host makes that call after the sealed pipeline
when `ApplicationSettings:UseMiniProfiler` is true
(`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`). `[Rubric §6,
CQRS & Event-Driven]` and `[Rubric §1, SOLID]` (open/closed) live here: cross-cutting behavior is
added by wrapping, not by editing handlers.

The **Infrastructure** root
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`) exposes
`AddInfrastructure(configuration)`, which binds the settings sections every host needs (the
scheduler, push-notification, audit-trail and tenancy sections are bound by their own opt-in calls),
registers the audit, domain-event and tenant save interceptors as singletons (the origin-signing one
comes with the internal-command queue below), the persistence stack (data-source service and
resolver, entity registry, the scoped and singleton context factories, repository factory, unit of
work),
scans the framework's own EF entity configurations through the same `AddAssignableTypes` helper,
adds caching, registers the refresh session store and, behind the same flag that maps the table, its
retention sweep, and enrolls four startup checks and a one-line startup summary through
`TryAddEnumerable`, so a host whose modules each call `AddInfrastructure` still runs each once: a
validator that fails a host that declares no database at all, a validator that fails the host on a
bad upcaster graph, a validator that fails it on a navigation its data source cannot include and no
populator loads, the one-line
[`StartupConfigurationSummaryService`](#startupconfigurationsummaryservice), and the
[`CloudAdapterTripwire`](#cloudadaptertripwire) carried through `ValidateOnStart` by
[`CloudAdapterTripwireOptions`](#cloudadaptertripwireoptions), both described in the settings
section below. Two calls it makes enroll one more check each the same way: `AddCaching` the cache
key-prefix validator, and `AddInternalCommands` the origin-signing settings validator. The outbox
hosted services are **conditional**: the method reads [`MessageBusSettings`](#messagebussettings), calls `EnsureOutboxAvailableForProvider`, and adds
[`OutboxProcessor`](group-04-events-outbox.md#outboxprocessor) plus `OutboxCleanupService` only when
`IsOutboxEnabled`, otherwise registering
[`OutboxDisabledNoticeService`](group-04-events-outbox.md#outboxdisablednoticeservice) so the choice
is visible in the log
([ADR-100](https://ivanball.github.io/docs/adr/100-outbox-opt-in-resolved-from-messaging-mode.html)).
The `OutboxMessages` table stays mapped either way, so flipping the flag is never a migration. It
closes by composing the internal-command queue (`AddInternalCommands`), running `AddServices()` and
then layering the impersonation decorator over whatever `ICurrentUserService` that left registered,
through `TryDecorateWith`, both described two sections below. Optional add-ons sit alongside the
root: the class is `partial`, split by concern across sibling files, so
`DependencyInjection.Caching.cs` holds `AddCommonHybridCache`,
`AddCommonHybridCacheWhenRedisConfigured` and `AddRedisConfigurationOptionsConfigurator`;
`DependencyInjection.FeatureFlags.cs` holds `AddReloadableFeatureFlags`;
`DependencyInjection.Jobs.cs` holds `AddScheduledJobs` and `AddAuditTrail`;
`DependencyInjection.Auth.cs` holds `AddTwoFactorAuthentication`, `AddEmailConfirmation`,
`AddSignInLinks`, `AddLegalAcceptance` and `AddStoredPermissionGrants`;
`DependencyInjection.MachineClients.cs` holds `AddMachineClients`;
`DependencyInjection.Persistence.cs` holds `AddNpgsqlDataSourceConfigurator`;
`DependencyInjection.Notifications.cs` holds `AddNotificationInfrastructure` and
`AddPushNotifications`; and `DependencyInjection.Messaging.cs` holds the broker pair,
`AddBrokerMessaging` and `AddBrokerTransport`, the registration call an adapter package's transport
goes through. `AddMultiTenancy`, `AddEntityConfigurationAssembly` and `AddStronglyTypedIds` stay in
the root file. Native push and file storage get only inert defaults: each real implementation
arrives from a vendor adapter package that replaces that default, while a non-built-in broker's
transport registers through `AddBrokerTransport` and is picked by name from `MessageBus:Provider`
(see [group 28](group-28-common-cloud-provider-adapters.md)).

`AddCaching` (`MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`) also registers two
cross-replica primitives. One is an `ICounterStore` of atomic fixed-window counters, Redis-backed
when a multiplexer is registered and process-local otherwise. The other, the one this section
follows, is an [`IDistributedLock`](group-05-cqrs-pipeline.md#idistributedlock) that resolves to
[`RedisDistributedLock`](#redisdistributedlock) when the host has an `IConnectionMultiplexer`
registered, and to the warn-once [`InProcessDistributedLock`](#inprocessdistributedlock) otherwise
(`MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`). The Redis implementation is the
standard `SET key token NX PX ttl` acquire
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Concurrency/RedisDistributedLock.cs`) with a
compare-and-delete release script, handing back a [`RedisLockHandle`](#redislockhandle) that
releases exactly its own acquisition, once. Every command goes through a
[`RedisOutageGuard`](#redisoutageguard), so an attempt over a lost connection fails at once instead
of waiting out the client timeout again. The release runs after the guarded work has already
committed, so a Redis fault there is logged rather than thrown and the key falls back to expiring on
its TTL, and a release that finds the key already gone logs that the section was not exclusive; the
fallback is exclusive only inside one process, which is exactly what its warning says out loud
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Concurrency/InProcessDistributedLock.cs`), and
its [`InProcessLockHandle`](#inprocesslockhandle) simply removes the key from a
`ConcurrentDictionary`. A multi-replica host that registers no Redis client therefore gets one
execution of the guarded section per replica. `[Rubric §29, Resilience]` and `[Rubric §12,
Performance & Scalability]` both touch this pair: the degradation is deliberate, announced, and
never silent.

## Opt-in platform features are composed the same way

Four capabilities are registered beside the roots rather than inside them, and the first three,
each with an `Enabled` switch that defaults to off, share one discipline: **registering a feature is not the same as turning it on.**
`AddScheduledJobs(configuration)` (`MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`) binds
[`SchedulerSettings`](#schedulersettings) and enrolls [`ScheduledJobRunner`](#scheduledjobrunner)
through `TryAddEnumerable` (what `AddHostedService` also does) rather than a plain `Add`, precisely
so two modules calling it cannot start two runners racing for the same rows; individual
[`IScheduledJob`](group-05-cqrs-pipeline.md#ischeduledjob) implementations arrive through
`AddScheduledJob<TJob>()`, each registered scoped so the runner can resolve it in a fresh scope per
execution. `AddAuditTrail(configuration)` binds
[`AuditTrailSettings`](group-07-persistence-ef-core.md#audittrailsettings), adds the
[`AuditTrailSaveChangesInterceptor`](group-07-persistence-ef-core.md#audittrailsavechangesinterceptor)
and the [`AuditTrailReader`](group-07-persistence-ef-core.md#audittrailreader) that projects the
trail's rows, and contributes its own retention job,
[`AuditTrailCleanupJob`](group-07-persistence-ef-core.md#audittrailcleanupjob), which only actually
runs when the host also enabled the scheduler. The same job deletes view-as grants past
`ViewAs:RetentionDays`, with the trail on or off. `AddMultiTenancy(configuration)` binds
[`TenancySettings`](group-07-persistence-ef-core.md#tenancysettings) and registers
[`TenancySettingsValidator`](group-07-persistence-ef-core.md#tenancysettingsvalidator) as an
`IValidateOptions<TenancySettings>` through `TryAddEnumerable`; note what it does *not* do, because
that is the design:
[`TenantSaveChangesInterceptor`](group-07-persistence-ef-core.md#tenantsavechangesinterceptor) and
[`ITenantContext`](group-05-cqrs-pipeline.md#itenantcontext), whose scoped implementation
[`TenantContext`](#tenantcontext) reports `IsResolved = false` until a request calls `SetTenant`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/TenantContext.cs`) unless it was
constructed inside a background hop or an in-process event dispatch, in which case it starts with
the tenant that hop restored or the saving scope had (see the deferred-work section below), are
registered unconditionally by `AddInfrastructure` and `AddServices`. They do nothing to an entity
that is not an [`ITenantEntity`](group-02-domain-building-blocks.md#itenantentity) and fail closed
for one that is: until a tenant is resolved, or the scope is declared all-tenants, its rows are
neither read nor written. So the framework can never sit in the half-wired state where entities
carry the marker but the write-side guard is off
([ADR-073](https://ivanball.github.io/docs/adr/073-multi-tenancy-model.html)). Finally
`AddUserDataExportSection<TSection>()`
(`MMCA.Common.Application/DependencyInjection.Extensibility.cs`) accumulates
[`IUserDataExportSection`](#iuserdataexportsection) contributors into the one `IEnumerable` the
export handler fans out over; `AddInfrastructure` itself calls it once, for the sign-in sessions
section. The governing ADRs are
[ADR-074](https://ivanball.github.io/docs/adr/074-recurring-job-scheduler.html),
[ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html), ADR-073 and
[ADR-076](https://ivanball.github.io/docs/adr/076-data-subject-export.html); `[Rubric §30,
Compliance & Data Governance]` is the category the trail and the export both serve.

[`ScheduledJobRunner`](#scheduledjobrunner)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobRunner.cs`) is the one
of these with real runtime machinery, and it reuses the outbox's idioms wholesale. It is a
`BackgroundService` that returns immediately (after one log line) when `Scheduler:Enabled` is false,
waits out a 15-second startup delay so migrations finish first, then loops: run one cycle that
reconciles the `ScheduledJobs` rows against the registered jobs, claims due rows with a lease,
executes and stamps the outcome, and smart-waits until the earliest upcoming occurrence capped at
`Scheduler:PollingIntervalSeconds`. A claim attempt is a single filtered `ExecuteUpdateAsync`
against the still-unleased predicate, so two racing replicas both issue it and exactly one matches;
it returns a [`JobClaim`](#jobclaim) carrying either this replica's lock token or `null` when
another replica won the row, so only one replica holds an occurrence at a time, and the holder keeps
renewing the lease while the job runs. Execution is still at-least-once: a run that dies before its
outcome is stamped is claimed again once the lease expires, so a job must be idempotent. The
persisted row is [`ScheduledJobEntry`](#scheduledjobentry)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobEntry.cs`), deliberately
not an auditable entity: it is framework bookkeeping with an explicit claim lease instead of a
concurrency token, and it is host-scoped, living in the `Default` data source only, on whichever
relational engine `Scheduler:DataSource` names (SQL Server unless set, replaced by the engine the
host does configure when it has no connection for the named one, and never Cosmos because the
table is relational), which each cycle resolves before touching the table.
[`SchedulerMetrics`](#schedulermetrics)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/SchedulerMetrics.cs`) publishes the
`MMCA.Common.Scheduler` meter with a run counter tagged by job and outcome, a duration histogram and
a schedule-lag histogram, the same shape [`BrokerMetrics`](#brokermetrics)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMetrics.cs`) uses for the
`MMCA.Common.Broker` meter's fault, settle-failure and circuit-open counters and its dead-letter
depth gauge. So `[Rubric §13, Observability & Operability]` is covered by instruments rather than by
log scraping.

Two more composition-time shapes sit beside those registrations. The first is the base class the
*other* periodic sweeps derive from: [`PeriodicBackgroundService`](#periodicbackgroundservice)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/PeriodicBackgroundService.cs`)
factors the fixed-interval pattern into one place, an `IsEnabled` gate evaluated once at startup, a
`StartupDelay` defaulting to 15 seconds, then `ExecuteCycleAsync` on an `Interval` loop whose
failing cycle is logged and never kills the loop (through an overridable `LogCycleFailure`, so a
derived sweep can keep its own message and the event id its dashboards and tests key on), with every
wait going through an injected `TimeProvider` so a test can drive it on a fake clock; its own doc
comment records that the outbox processor deliberately does *not* use it, because a signal-driven
smart wait is not a fixed interval. A derived sweep that must run once per interval across replicas
overrides `CycleLock` (taken on `CycleLockKey`), and the private [`CycleTurn`](#cycleturn) is that
replica's hold on it: released and re-taken at the start of each cycle with a time to live of one
`Interval`, so every other replica that wakes inside that window skips, and once it lapses the turn
may pass to another replica, so a replica that dies hands it over within one interval. A lock store
that cannot be reached fails open and runs the cycle anyway, so the lock suits idempotent work only.
The second is the broker side of `AddBrokerMessaging`. There is no per-consumer fault consumer: a
message whose handlers exhaust every retry and redelivery is dead-lettered by the framework's
receive pipeline, which logs it and counts `broker.fault.count` at that point
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/IBrokerConsumerBuilder.cs`;
the pipeline is described in the broker section below). A *retired* contract is bound instead to
[`UpcastingIntegrationEventConsumer<TEvent>`](#upcastingintegrationeventconsumertevent)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/UpcastingIntegrationEventConsumer.cs`)
through `RegisterUpcastedIntegrationEventConsumer<TEvent>`, which upcasts each message to its
terminal contract through
[`IEventUpcasterRegistry`](group-05-cqrs-pipeline.md#ieventupcasterregistry) and dispatches the
handlers registered for *that* contract, so handlers are written once against the newest event type
while producers still publishing the old one keep being delivered, with deduplication still keyed on
the original message id
([ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html)). Registering
both kinds for one type is refused at registration rather than left to run the handlers twice
(enforced in
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerConsumerBuilder.cs`).
Because the terminal type is known only at runtime, handler resolution goes through
[`UpcastDispatch`](#upcastdispatch)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/UpcastDispatch.cs`), which
caches the closed handler interface and a compiled invoker per terminal type, so calling a handler
uses no reflection per message. The upcaster graph those hops depend on is checked at boot by
[`EventUpcasterStartupValidator`](#eventupcasterstartupvalidator)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/EventUpcasterStartupValidator.cs`),
an `IHostedService` that `AddInfrastructure` enrolls through `TryAddEnumerable`: resolving the
registry *is* the check, because its constructor rejects a duplicate source, a self-mapping and a
cycle, so a misconfigured host fails to start instead of dead-lettering events hours later.

An opt-in feature that keeps data under the DataProtection key ring declares that dependency the
same composable way. `AddKeyRingPersistenceNotice(protectedData)` on
[`KeyRingPersistenceNoticeExtensions`](#keyringpersistencenoticeextensions)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DataProtection/KeyRingPersistenceNotice.cs`)
adds one [`KeyRingDependentFeature`](#keyringdependentfeature) record per caller and enrolls the
notice service through `TryAddEnumerable`, so any number of callers yield one hosted service; the
framework calls it for two-factor secrets, webhook signing secrets and session cookies, and a host
can call it for its own protected data.
[`KeyRingPersistenceNoticeService`](#keyringpersistencenoticeservice)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DataProtection/KeyRingPersistenceNoticeService.cs`)
then logs one startup Warning naming every recorded feature when the host runs outside Development
with no `XmlRepository` configured, because a process-default ring changes on restart, redeploy or a
second replica and everything protected under the old one becomes unreadable; it warns rather than
refuses because only the host knows whether it runs one long-lived instance on a persistent disk,
and it skips Azure App Service, which persists a shared ring itself.

## Deferred work, and the context that travels with it

Near the end, `AddInfrastructure` composes a queue for work a request wants done later and, after
`AddServices()`, the machinery that lets whatever drains a queue act as the identity that filled it.
`AddInternalCommands` (`MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`) binds
`InternalCommandsSettings`, registers the origin capture, the scheduler and the operator surface
scoped, and then takes the outbox's posture deliberately: the table is mapped either way, and
`InternalCommands:Enabled` decides only whether the processor and its retention sweep run or a
disabled-notice hosted service says so once in the log.

[`IInternalCommand`](#iinternalcommand)
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommand.cs`) is the
whole application-side contract, a marker over `ICommand<Result>` with **no second handler
interface**: a deferred command is executed by the same `ICommandHandler<TCommand, TResult>` a
synchronous one is, so every decorator (view-as guard, feature gate, authorization, logging, cache
invalidation, validation, timeout, transaction) applies to the deferred execution exactly as it does
inline. The two rules that follow from a row in a table are stated on the interface itself: the
payload must round-trip through `System.Text.Json`, and execution is at-least-once because a host
that dies between the handler's commit and the row's stamp re-runs the row once the lease expires,
so handlers must be idempotent. [`IInternalCommandScheduler`](#iinternalcommandscheduler) writes the
row on the **caller's own unit of work**: scheduling from inside an `ITransactional` command commits
with the aggregate change or rolls back with it, which is the outbox's atomicity guarantee applied
to work the host wants to do rather than to a message it wants to publish. With a transaction active
the row is only enrolled, and when no later save follows the transactional pipeline saves it just
before the commit; with none active the row is saved at once, flushing whatever else is pending on
that context. Its `ScheduleAsync` overloads write to the one configured data source. In a host with
a database per module, `ScheduleForAsync<TOwner>` writes the row to the data source that owns
`TOwner` instead, so the row commits with that entity's change; an owner no data source is
registered for is a failure. Every overload returns `Result<Guid>`, the handle the administration
surface takes. A row stores the command's assembly-qualified CLR name unless
[`InternalCommandNameAttribute`](#internalcommandnameattribute) declares a stable identity, the
internal-command twin of `EventNameAttribute` on the outbox side, with the same drain-then-rename
caveat because the attribute changes only what *new* rows store.
[`IInternalCommandAdministration`](#iinternalcommandadministration) is the operator half: count the
pending backlog, page the dead letters as [`InternalCommandDeadLetter`](#internalcommanddeadletter)
rows whose command payload is deliberately *not* projected because it can carry personal data,
requeue them (attempts reset, the lease and dead-letter stamp cleared, `LastError` kept on purpose),
and purge completed rows on demand. Every method returns a `Result`, because an unknown source name
or a database that cannot be reached is an expected failure an admin screen renders rather than an
exception. A command that must leave a
trace when it is abandoned registers an
[`IInternalCommandDeadLetterHandler<in TCommand>`](#iinternalcommanddeadletterhandlerin-tcommand)
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandDeadLetterHandler.cs`):
its `HandleAsync` runs once after the dead-letter stamp is written, in a fresh scope with the
scheduling user, tenant and correlation id restored but outside the command pipeline, and receives
an [`InternalCommandDeadLetterNotice`](#internalcommanddeadletternotice) naming the row, the
`attempts_exhausted` or `handler_missing` reason, the recorded error and the attempt count. The
callback is best-effort (an exception is logged and swallowed, never retried) and a requeue does not
undo what it recorded. `[Rubric §13, Observability & Operability]` and `[Rubric §29, Resilience]`
are the categories: without this surface, a command that exhausted its attempts has no way back into
execution except hand-edited production SQL.

The framework ships one ready-made use of the queue, for the case an inline call handles worst:
deleting a blob that a committed change left orphaned.
[`IDeleteBlobInternalCommand`](#ideleteblobinternalcommand)
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IDeleteBlobInternalCommand.cs`)
adds a single `BlobName` to [`IInternalCommand`](#iinternalcommand), because a delete run in the
post-commit tail is best effort (a storage outage, a deploy or a crash leaks the blob with nothing
left that knows about it) while a row scheduled on the same unit of work survives all three. An
implementation is a small record carrying only the name, with an
[`InternalCommandNameAttribute`](#internalcommandnameattribute) so a later rename cannot strand rows
in flight.
[`DeleteBlobInternalCommandHandlerBase<TCommand>`](#deleteblobinternalcommandhandlerbasetcommand)
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/DeleteBlobInternalCommandHandlerBase.cs`)
is the idempotent handler the at-least-once rule asks for: a successful delete completes the row, a
`NotFound` answer is already the state the command asks for and so also returns `Result.Success()`
instead of retrying forever, and any other failure is returned unchanged so the processor's backoff
retries it. A consumer derives one sealed subclass per command, so the handler scan registers a
closed `ICommandHandler<TCommand, Result>` that the decorators wrap, and overrides only `BlobKind`
(default `"Blob"`) to label its log lines. ADC does this twice, for avatars
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/DeleteAvatarBlob/DeleteAvatarBlobInternalCommandHandler.cs`)
and for session assets
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/SessionAssets/UseCases/DeleteSessionAssetBlob/DeleteSessionAssetBlobInternalCommandHandler.cs`);
Store has no subclass. The storage side is
[ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html).

Context propagation is the other half, and it is one helper rather than one per mechanism.
[`AmbientOrigin`](#ambientorigin)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`) is the single place
the framework captures and restores the five values a hop off the call stack needs (user id, roles,
permission claims, tenant, correlation id), so a deferred command, an outbox row and a broker
message all carry the same set the same way. Roles travel as one comma-separated value bounded by
the column width, `MaxRolesLength = 512`, keeping only the whole leading roles that fit, because
cutting a name mid-word would restore a role nobody holds; the flattener is null-tolerant on
purpose, because `ICurrentUserService.Roles` is a default interface member that hand written test
doubles routinely leave unstubbed and a null there must read as "no roles", never as a capture that
throws inside a save. Permission claims are the opposite trade: `FlattenPermissions` delegates to
[`OriginClaims`](#originclaims)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/OriginClaims.cs`), which keeps every
permission (distinct, in claim order, nothing dropped, because a missing permission would deny a
deferred command the inline request was allowed to run) and writes an ordinary caller as a JSON
array but a view-as caller as an object that also carries the `act_sub` and `vag` claims, so the
restored principal still reads as view-as and `ViewAsCommandDecorator` refuses the deferred command
exactly as it refuses the inline one (ADR-137). The restore reads the value back with
`OriginClaims.Parse` into a [`Captured`](#captured) record holding the permissions, the view-as pair
and any row signature, and a malformed value yields no permissions rather than failing the hop. The
`mfa` claim is deliberately not carried: a step-up proves a live interaction, so work that needs a
second factor cannot run deferred. The capture sites are the internal-command origin capture
([`InternalCommandOriginCapture`](group-07-persistence-ef-core.md#internalcommandorigincapture),
`.../Persistence/InternalCommands/InternalCommandOriginCapture.cs`), the outbox writer
(`.../Persistence/DbContexts/Factory/DbContextFactory.cs`) and the broker publisher
(`.../Messaging/BrokerMessageBus.cs`); the restore sites are the internal-command processor
(`.../Persistence/InternalCommands/Processing/InternalCommandProcessor.cs`), the
[`OutboxProcessor`](group-04-events-outbox.md#outboxprocessor)
(`.../Persistence/Outbox/Processing/OutboxProcessor.Dispatch.cs`) and the consumers.

`Restore` does two things. It writes the captured values onto the scope it was given, tenant first
because the tenant routes the scoped context factory, then the principal, then the correlation id;
the principal is always overwritten or cleared so a reused scope cannot let one message's user
answer for the next, while the tenant is the one value that cannot be overwritten: a scope that
already resolved the same tenant is left as is, and one that resolved a different tenant makes the
restore throw before any principal is installed (the enclosing origin is put back first), so the hop
fails the row or message into retry and dead-letter rather than running the captured user's work
under another tenant's filter. And it **publishes** what the scope ended up with as an
[`OriginSnapshot`](#originsnapshot)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/OriginSnapshot.cs`) on an `AsyncLocal`
read through `Current`, returning a [`RestoreHandle`](#restorehandle) whose `Dispose` puts back
whatever origin was published before. Outbox and internal-command rows restore through `RestoreRow`,
which first verifies the row's origin signature with [`OriginSigner`](#originsigner) and, on a
`Rejected` verdict, restores the row's correlation id but no user and none of the row's tenant (a
scope opened for a tenant's own database keeps that tenant). The publication exists because
integration event handlers are singletons that open their own scope from the root factory, a scope
the direct restore never reaches; so [`TenantContext`](#tenantcontext),
[`ScopedUserOverride`](#scopeduseroverride) and
[`CorrelationContext`](group-12-api-hosting-mapping.md#correlationcontext) seed themselves from
`Current` once, when constructed, and a handler's own scope still runs as the original interaction.
The snapshot is a seven-value record (user id, roles, permission claims, tenant, correlation id,
authentication type and the `IsOutsideAHop` flag described next) whose `BuildPrincipal` rebuilds the
claims principal through the same `AmbientOrigin.BuildPrincipal` the direct restore uses: the user
id as `sub`, each role as a role claim, each permission as a permission claim and, for a view-as
capture, its view-as claims through `Captured.ToClaims`, so deferred work is checked against the
captured roles and permissions and a view-as capture stays read-only. An event handled in the process that
raised it crosses no hop, so [`InProcessDispatch`](group-04-events-outbox.md#inprocessdispatch)
publishes a different origin through `PublishSaver`: the tenant and correlation id of the scope that
saved, for as long as the handlers run. The user is published only when a background hop encloses
the dispatch. Outside one, for example in a web request, the snapshot carries no user and sets
`IsOutsideAHop`, so a handler's scope reads through to the HTTP principal with every claim it holds,
`mfa` included. `Suppress` withdraws the published origin behind the same handle type where
something else must win over it: in
[`TenantDataSourceTargets`](group-07-persistence-ef-core.md#tenantdatasourcetargets)
`CreateTenantScope` (`.../Persistence/DataSources/TenantDataSourceTargets.cs`), where only the
tenant is the target's, and around the load of two process-wide caches,
[`FeatureFlagOverrideSnapshot`](group-12-api-hosting-mapping.md#featureflagoverridesnapshot) and
[`PermissionGrantCache`](group-07-persistence-ef-core.md#permissiongrantcache). Every restore site
holds the handle for the whole row or message (`using var origin`), so the next one cannot inherit
it.

A restore lands in [`ScopedUserOverride`](#scopeduseroverride)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/ScopedUserOverride.cs`), a per-scope
carrier holding the principal that did not arrive over HTTP. The principal itself is never a live
ambient value: a scope created during a hop copies the published origin once, at construction, and
owns that copy from then on, so nothing is shared or mutated across scopes, and an HTTP request
resolves an empty carrier and reads straight through to the HTTP principal. It exposes `Clear()`,
which a restore calls when the origin carries no user, so a carrier that already holds a principal
(one built earlier in the scope, or a scope reused across messages) cannot let a row raised by the
system act as that principal. The carrier is read by
[`ImpersonatingCurrentUserService`](#impersonatingcurrentuserservice)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/ImpersonatingCurrentUserService.cs`),
which **decorates** rather than replaces whatever
[`ICurrentUserService`](group-08-auth.md#icurrentuserservice) the host registered: with no override
`User`, `UserId`, `Role` and `GetClaimValue<T>` read straight through to the inner service (`Roles`
and `IsInRole` are interface defaults computed from them), so an HTTP request answers as the inner
service does unless that service overrides `Roles` or `IsInRole`, and claim values are parsed in the
invariant culture, as `CurrentUserService` reads them. `AddInfrastructure` applies it with the
framework's own `TryDecorateWith` *after* `AddServices()` has run its own `TryAddScoped`, guarded on
the presence of the `ScopedUserOverride` registration so a host whose modules each call
`AddInfrastructure` does not stack one wrapper per call. The broker side of the same restore is
[`ConsumerOriginRestore`](#consumeroriginrestore)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/ConsumerOriginRestore.cs`),
the one step of the restore that knows about a transport: its `Apply` reads the headers
`BrokerMessageBus` stamped (user id, roles, permissions, tenant, correlation id) from the delivered
message's string dictionary, hands them to `AmbientOrigin.Restore`, and returns the restore handle
the consumer holds for the whole consume. It is shared by every consumer the receive pipeline
dispatches to, both
[`IntegrationEventConsumer<TEvent>`](group-04-events-outbox.md#integrationeventconsumertevent)
(`.../Messaging/Consumers/IntegrationEventConsumer.cs`) and
[`UpcastingIntegrationEventConsumer<TEvent>`](#upcastingintegrationeventconsumertevent), each
calling it before the inbox is touched because under database-per-tenant the restored tenant routes
the inbox store, so a message reaching a retired contract is restored exactly as one reaching the
current contract. The user id is transported as text and parsed back, and a malformed value is
treated as a publisher bug that yields no identity rather than a reason to fail the consume; every
broker header is a string in the first place, so a broker that widens or retypes application
properties cannot change what the receiver reads
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerHeaders.cs`).

Captured values written to a broker or a table are only as trustworthy as whoever can write there,
so the restored origin is signed (STRIDE-S-001/T-001). [`OriginSigner`](#originsigner)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs`)
computes an HMAC-SHA256 under a configured key over an [`OriginEnvelope`](#originenvelope), written
as `v1.{keyId}.{mac}`. The envelope binds the [`OriginHop`](#originhop) (`Broker`, `Outbox` or
`InternalCommand`), the subject (message or row id, event or command type, a SHA-256 of the body or
payload) and the restored values, so a valid signature cannot be lifted onto another message, row or
hop (its `ForBroker` and `ForRow` factories build one); the fields are length-prefixed and the
permissions are signed as `OriginClaims.Parse` reads them, so the JSON layout is not part of the
input. `BrokerMessageBus` signs on publish (`.../Messaging/BrokerMessageBus.cs`) and the receive
pipeline verifies before any consumer runs, dead-lettering a rejected message under enforcement
(`.../Messaging/Consumers/BrokerReceivePipeline.cs`); a row carries its signature as a `sig` member
of the permissions object (written by `OriginClaims.WithSignature`). `Verify` returns an
[`OriginVerdict`](#originverdict) (`NotChecked`, `Verified`, `Tolerated`, `Rejected`); every checked
origin (all but `NotChecked`) counts once on the `MMCA.Common.OriginSigning` meter of
[`OriginSigningMetrics`](#originsigningmetrics), tagged by hop, outcome and action: `Verified` and
`Tolerated` as `accepted`, `Rejected` as `rejected`. The signer is inactive under `Off` or with no
key, and an origin that carries nothing is neither signed nor checked.
[`OriginSigningSettings`](#originsigningsettings) binds `MessageBus:OriginSigning`: an
[`OriginSigningMode`](#originsigningmode) `Mode` defaulting to `Permissive`, an optional
`EnforceAfterUtc`, the signing `CurrentKeyId` and a `Keys` dictionary whose every entry verifies,
each at least `MinimumKeyLength = 32` characters. A key rotates by adding the new one, moving
`CurrentKeyId` to it and removing the old one once nothing it signed is in flight, and a rollout
ships `Enforce` with an `EnforceAfterUtc` 24 to 48 hours out, so unsigned traffic from the previous
version is accepted with a Warning until the cutoff and refused after it.
[`OriginSigningSettingsValidator`](#originsigningsettingsvalidator) fails startup on a configuration
that would sign with nothing, sign with a key nobody can find, or enforce with no key at all.
[`OriginSigningRegistration`](#originsigningregistration) registers the settings, the signer and the
row-signing interceptor once, whichever of `AddInternalCommands` and `AddBrokerMessaging` runs
first, and [`OriginSigningNoticeService`](#originsigningnoticeservice) logs one startup Warning
outside Development when a broker or internal-command host restores origins without signing.
`[Rubric §11, Security]` is the lens: the identity a background execution acts as is captured from
the request that queued it, never assumed or elevated.

## The broker transport boundary

`AddBrokerMessaging`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`) owns
everything that is the same on every broker and hands only the byte-moving part to one
[`IBrokerTransport`](#ibrokertransport)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/IBrokerTransport.cs`). The
transports are framework code written directly on each broker's client library, with no third-party
messaging framework underneath
([ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html)), and the
contract states the division itself: the framework owns the topology, the wire format, the receive
pipeline (origin restore, inbox, retry, redelivery and dead-letter decisions), the outbox-only
publish path and the tracing, while a transport publishes an outgoing message to a topic, delivers
each message on the host's queue to the receive pipeline, and carries out the disposition the
pipeline returns, the one exception being the PostgreSQL receiver's delivery limit. RabbitMQ and
PostgreSQL are built in and every other transport ships in an adapter package, so the core packages never
reference a cloud broker's SDK. The contract is three members: a `Name` compared case-insensitively
against `MessageBus:Provider`, a `MaxRedeliveryDelay` that is `null` when the broker has no delay
cap (Amazon SQS caps a message delay at 15 minutes), and `Register(services, context)`, which adds a
singleton [`IBrokerPublisher`](#ibrokerpublisher) and a hosted receiver for the host's queue, and
which runs while `AddBrokerMessaging` runs so a missing namespace or connection string throws at
startup rather than at the first publish. [`IBrokerPublisher`](#ibrokerpublisher)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/IBrokerPublisher.cs`) is
called only by `BrokerMessageBus`, which the outbox processor drains through, so a publish the
broker did not accept must throw and surface to the outbox's retry and circuit breaker.
[`MessageBusProviders`](#messagebusproviders)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/MessageBusProviders.cs`)
names the three values the core handles itself, `InProcess` (the default when the setting is
absent), `RabbitMq` and `PostgreSql`, and keeps a small map from the adapter-supplied names
(`AzureServiceBus`, `AmazonSqs`) to the package and call that provide them, used only to make the
registration error actionable. `ResolveBrokerTransport` constructs a built-in transport directly,
otherwise takes the last registered `IBrokerTransport` whose name matches, otherwise throws naming
the package to reference (or the `AddBrokerTransport` call to make) and the available providers
(`MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`); an adapter therefore calls
`AddBrokerTransport` (a `TryAddEnumerable` singleton that rejects an empty name) before the host
calls `AddBrokerMessaging`.

The registration order inside `AddBrokerMessaging` is a sequence of startup guards. It returns at
once for `InProcess`, fails a broker paired with an explicitly disabled outbox because the outbox is
a broker host's only publish path, resolves the transport, and then requires
`Application:Namespace`: every topic is prefixed with it, so services that fell back to their own
application names would publish and subscribe on different topics and lose every cross-service event
with no error anywhere. Consumers are declared next. The `configureConsumers` callback receives an
[`IBrokerConsumerBuilder`](#ibrokerconsumerbuilder)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/IBrokerConsumerBuilder.cs`)
with two calls, `RegisterIntegrationEventConsumer<TEvent>` and, for a retired contract,
`RegisterUpcastedIntegrationEventConsumer<TEvent>`. There is one queue per host, so two services
consuming the same event never compete for one queue and there is no per-consumer endpoint
configuration to get wrong. The internal [`BrokerConsumerBuilder`](#brokerconsumerbuilder)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerConsumerBuilder.cs`)
records one [`BrokerSubscription`](#brokersubscription)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerSubscription.cs`) per
event, tagged with its [`BrokerConsumerKind`](#brokerconsumerkind) and named through
[`BrokerNaming`](#brokernaming), throws on a second registration of the same event in either kind,
and maps each subscription to the closed `IntegrationEventConsumer<TEvent>` or
`UpcastingIntegrationEventConsumer<TEvent>`, which `AddBrokerMessaging` registers scoped. The
collected subscriptions become the host's [`BrokerTopology`](#brokertopology)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerTopology.cs`): the
application namespace, the one queue (`MessageBus:QueueName` or the application name) and the
subscriptions in registration order, with a constructor that rejects a duplicate event name a second
time. A host that consumes nothing still has a topology: it publishes, and its transport creates no
queue. The method then registers the receive pipeline, `Replace`s the bus interfaces, registers the
inbox store, and calls `transport.Register` last, so the transport sees every framework registration
above it.

The transport receives a [`BrokerTransportContext`](#brokertransportcontext)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/BrokerTransportContext.cs`):
the topology, also registered as a singleton so a hosted receiver can take it from DI, the bound
[`MessageBusSettings`](#messagebussettings), the connection string resolved from
`MessageBus:ConnectionString`, then `ConnectionStrings:rabbitmq`, then
`ConnectionStrings:messaging`, or `null`, which RabbitMQ answers with its client default and
PostgreSQL with a registration failure, and the configuration for transport-specific keys.

Every delivered message goes through one [`IBrokerReceivePipeline`](#ibrokerreceivepipeline)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/IBrokerReceivePipeline.cs`),
whose single `ProcessAsync` takes an [`IncomingBrokerMessage`](#incomingbrokermessage) and returns a
[`BrokerDisposition`](#brokerdisposition). Its implementation,
[`BrokerReceivePipeline`](#brokerreceivepipeline)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`),
restores the publisher's trace context as the parent of a Consumer span, resolves the subscription
from the event-name header, deserializes the body, and runs the subscription's consumer (origin
restore, then inbox, then handlers) through the non-generic
[`IBrokerMessageConsumer`](#ibrokermessageconsumer)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/IBrokerMessageConsumer.cs`)
with in-process exponential retry, each attempt in a fresh DI scope. The disposition is an abstract
record with three nested sealed cases
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerDisposition.cs`):
[`Completed`](#completed) (shared as `Complete`), [`Redeliver`](#redeliver) carrying a delay and the
next redelivery count, and [`DeadLetter`](#deadletter) carrying a reason and a detail; a transport
applies it and decides nothing itself, because retry counts, intervals and dead-letter policy live
once, in the pipeline, except that the PostgreSQL receiver dead-letters a row claimed too often
without a decision as `delivery-limit`. An unknown event name or a body that does not deserialize is
dead-lettered at once as `unknown-event` or `poison`, as is, before any handler runs, a message
whose origin does not verify while origin signing is enforced (`origin-unverified`) or an event
older than the inbox horizon (`past-inbox-horizon`); a message whose retries all fail is redelivered
while intervals remain and is dead-lettered as `handler-failed` after that, with one Error log. Each
of these dead letters, whatever its reason, increments `broker.fault.count` once, tagged with the
reason. It never throws for a handler or payload failure: only the host's own cancellation escapes,
and the transport then leaves the message unacknowledged so the broker delivers it again. On the
wire, [`OutgoingBrokerMessage`](#outgoingbrokermessage) is what a publisher sends,
[`BrokerHeaders`](#brokerheaders) names the transport-level headers (event name, a copy of the event's
message id, the redelivery count, W3C trace context; the inbox dedupes on the id in the event body), and [`BrokerWire`](#brokerwire)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerWire.cs`) holds the two pieces
both hops must agree on: the `MMCA.Common.Messaging` trace source and body JSON options identical to
the outbox payload's, so an event that round-trips through the outbox round-trips through the broker
in the same shape.

[`BrokerTransportPolicies`](#brokertransportpolicies)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/BrokerTransportPolicies.cs`)
holds the receive-side policies as pure functions of `MessageBusSettings`, so the pipeline and every
transport read one definition. `RetryDelay` doubles `RetryMinIntervalSeconds` per retry up to
`RetryMaxIntervalSeconds`, so the defaults wait 1, 2, 4, 8 and 16 seconds.
`BuildRedeliveryIntervals` maps the second-level intervals (one minute, ten minutes, one hour by
default), drops non-positive entries because a zero interval would turn the second level into a hot
loop, and clamps each to the transport's `MaxRedeliveryDelay`; the pipeline reads the clamped set
once, at construction. In-process retry absorbs a blip measured in seconds, redelivery an outage
measured in minutes or hours, and every in-process retry is exhausted before a redelivery is asked
for. The backpressure knobs need no policy there: each transport reads `PrefetchCount` and
`ConcurrentMessageLimit` directly, `null` leaves the transport's own default in place, and a value
below 1 fails the host at start through `[Range(1, int.MaxValue)]`, which `AddInfrastructure`
validates on start.

Two transports are built in, written against the same contract an adapter implements.
[`RabbitMqBrokerTransport`](#rabbitmqbrokertransport)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqBrokerTransport.cs`)
runs on RabbitMQ.Client. Its topology, named by [`RabbitMqNames`](#rabbitmqnames), is a durable
fanout exchange per topic, one durable queue per host bound to the exchange of every event it
consumes, `{queue}-error` for dead letters, and a `{queue}-delay-{seconds}s` queue per redelivery
interval whose message time to live returns each message to the host queue, so delayed redelivery
needs no broker plugin; publishes are persistent and confirmed, and connections recover
automatically. `Register` adds a [`RabbitMqPublisher`](#rabbitmqpublisher) over a
[`RabbitMqChannelOperations`](#rabbitmqchanneloperations) and a
[`RabbitMqConnectionSource`](#rabbitmqconnectionsource) with a
[`RabbitMqProvisioner`](#rabbitmqprovisioner), returns early when the topology has no subscriptions,
and otherwise adds a hosted [`RabbitMqReceiver`](#rabbitmqreceiver) whose concurrency is
`ConcurrentMessageLimit` or else the processor count and whose prefetch is `PrefetchCount` or else
twice the concurrency. The connection string must be an `amqp://` or `amqps://` URI or registration
throws; with none the client's `localhost:5672` default applies. Default `guest`/`guest` credentials
(a missing connection string included) or a cleartext `amqp://` URI add a hosted
[`RabbitMqConnectionSecurityNoticeService`](#rabbitmqconnectionsecuritynoticeservice) that logs one
startup Warning outside Development and still connects as configured.
[`RabbitMqDispositionApplier`](#rabbitmqdispositionapplier), [`RabbitMqHeaders`](#rabbitmqheaders)
and [`IRabbitMqOperations`](#irabbitmqoperations) complete the internal set.
[`PostgreSqlBrokerTransport`](#postgresqlbrokertransport)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`)
keeps topic-to-queue subscriptions, queued messages (a delayed redelivery is a hidden row) and dead
letters in three tables of one PostgreSQL database, defined by
[`PostgreSqlTransportSql`](#postgresqltransportsql), and is core rather than an adapter because any
PostgreSQL is the broker. A publish inserts one row per subscribed queue in one statement and wakes
the receivers with `pg_notify`; a receiver claims rows with `FOR UPDATE SKIP LOCKED` under a renewed
lease and falls back to polling; a redelivery pushes the row's `visible_after` out, so there is no
delay cap; and a dead letter moves the row to `{schema}.dead_letters`. `Register` adds the
[`PostgreSqlMessageStore`](#postgresqlmessagestore) singleton and the
[`PostgreSqlPublisher`](#postgresqlpublisher), then the
[`PostgreSqlSchemaMigrator`](#postgresqlschemamigrator) when `MigrateOnStartup` is on, ahead of the
receiver because hosted services start in registration order, and, for a host that consumes
something, the [`PostgreSqlReceiver`](#postgresqlreceiver) with its
[`PostgreSqlReceiverOptions`](#postgresqlreceiveroptions);
[`IPostgreSqlMessageStore`](#ipostgresqlmessagestore),
[`PostgreSqlClaimedMessage`](#postgresqlclaimedmessage) and
[`PostgreSqlDispositionApplier`](#postgresqldispositionapplier) complete the set. Unlike RabbitMQ
there is no default host, so a missing connection string fails registration. By default dead letters
do not pile up unbounded: on a consuming host, a hosted
[`PostgreSqlDeadLetterCleanupService`](#postgresqldeadlettercleanupservice) is a
[`PeriodicBackgroundService`](#periodicbackgroundservice) that, hourly and on one replica when the
registered `IDistributedLock` is the Redis one (on every replica with the in-process fallback or no
lock), deletes the host queue's `dead_letters` rows older than
`DeadLetterRetentionDays` (30 by default; zero or less keeps every row) in batches and records the remaining depth on the
`BrokerMetrics` dead-letter depth gauge. Its own keys bind from `MessageBus:PostgreSql` into
[`PostgreSqlTransportSettings`](#postgresqltransportsettings)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlTransportSettings.cs`):
a `Schema` and `Role` that both default to `transport` and `MigrateOnStartup`, on by default, which
a host whose database user cannot create a role and a schema turns off, creating the schema out of
band with the same idempotent DDL. When an `INpgsqlDataSourceConfigurator` is registered (an RDS,
Cloud SQL or Entra token provider), the transport runs on the same shared `NpgsqlDataSource` the
PostgreSQL contexts use for that connection string, the startup migration included. `[Rubric §7,
Microservices Readiness]` and `[Rubric §2, Design Patterns]` are the lenses: the broker is a
strategy chosen by configuration, behind one contract, with the vendor code outside the core
([ADR-066](https://ivanball.github.io/docs/adr/066-broker-transport-selection.html),
[ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html)).

## Assembly anchors

Several pieces of machinery need a `Type` whose `Assembly` identifies a layer: the framework's own
`AddAssignableTypes` assembly scans
(`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`), FluentValidation's
`AddValidatorsFromAssemblyContaining<T>()`, and, in a consumer's own modules, the architecture
tests' per-module anchor (for example
`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Domain/DeleteBehaviorConventionTests.cs`).
That is what the [`AssemblyReference`](#assemblyreference) / [`ClassReference`](#classreference)
pairs are, one per layer (Application, Infrastructure, API), each a trivial
`static class AssemblyReference` holding `Assembly` / `AssemblyName` statics
(`MMCA.Common/Source/Core/MMCA.Common.Application/AssemblyReference.cs`) beside a non-static
`class ClassReference` for the places that need a type argument, which a static class can never be. `AddApplication`
uses the Application pair for the common validators and `AddInfrastructure` uses the Infrastructure
pair to scan entity configurations. They are deliberately behavior-free; their whole job is to *name
an assembly* for the scanning and governance tooling. A related, test-only assembly anchor lives in
[`CreateMigrationProofTable`](#createmigrationprooftable)
(`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests.MigrationsFixture/CreateMigrationProofTable.cs`):
a real EF migration for the framework's one SQLite context kept in its own tiny library, because EF
selects migrations by the `[DbContext]` they carry and a migration compiled into the test assembly
would make every test that names that assembly see a pending migration.

## Configuration binding, the Settings family

Most of what a host operator tunes arrives as a strongly-typed settings object bound from an
`appsettings.json` section, most carrying a `SectionName` (`static readonly string` on some, `const`
on others, such as `LoginProtectionSettings`) so the section name lives next to the shape it binds.
The pattern in `AddInfrastructure` is uniform:
`services.AddOptions<T>().Bind(configuration.GetSection(T.SectionName)).ValidateDataAnnotations().ValidateOnStart()`
(for example
[`ConnectionStringSettings`](group-07-persistence-ef-core.md#connectionstringsettings)), so
misconfiguration **fails fast at startup** rather than lazily on first use
([ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html)). There
are no `ISettings` facade interfaces over these types: consumers take `IOptions<T>` directly
(the MCP tool governance takes `IOptionsMonitor<McpSettings>`), or, for the two dictionary-shaped ones, the concrete instance (`DataSourcesSettings` is a registered
singleton, while `ModulesSettings` is bound eagerly by `AddModuleHost` and handed to the loader).
`[Rubric §13, Observability & Operability]` and `[Rubric §15, Best Practices]` apply:
`ValidateOnStart` plus DataAnnotations ranges (for example
[`OutboxSettings`](group-04-events-outbox.md#outboxsettings) `BatchSize` is `[Range(1, 1000)]` with
a default of 50) turn an out-of-range value into an immediate, descriptive boot failure (a misspelled
key binds nothing and leaves the default).

The Application-layer settings drive composition itself.
[`ApplicationSettings`](#applicationsettings)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ApplicationSettings.cs`) carries
`UseMiniProfiler`, `MaxPageSize` (default 500), `MaxExportRows` (`[Range(1, 10_000_000)]`, default
100,000) and `DatabaseInitStrategy` (default `"Migrate"`), and is passed as the bound instance into every
`IModule.Register`. [`ModulesSettings`](#modulessettings) *is* a
`Dictionary<string, ModuleSettings>` bound from the `"Modules"` section
(`MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ModulesSettings.cs`) whose
`IsModuleEnabled` and `IsDependencyRemote` helpers the loader queries; note that a module absent
from configuration is treated as **disabled**. [`ModuleSettings`](#modulesettings) carries the
per-module `Enabled` flag (default `true`,
`MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ModuleSettings.cs`) and the
`RemoteDependencies` list that flips a dependency from "in-process" to "satisfied by an extracted
service", with a worked monolith-after-extraction config example on the property itself. One more
Application-layer settings class exists for a layering reason rather than a composition one:
[`QueryCachePipelineSettings`](#querycachepipelinesettings)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Settings/QueryCachePipelineSettings.cs`) exposes
the single `Cache:PopulateLockTimeout` knob the caching query decorator needs, because that
decorator lives in Application and Application cannot reference Infrastructure where
[`CacheSettings`](group-09-caching.md#cachesettings) binds the rest of the same section
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheSettings.cs`); `AddCaching` binds
both from the same section, so both read the same key, and the two properties share one default
(`MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`).

The Infrastructure settings cover the rest of the platform. `AddInfrastructure` binds most of them (the
opt-in calls and `AddCommonAuthentication` bind their own) even though several belong to other chapters by subject (persistence in
[group 07](group-07-persistence-ef-core.md), auth in [group 08](group-08-auth.md), caching in
[group 09](group-09-caching.md), the outbox in [group 04](group-04-events-outbox.md)): the binding
discipline is this chapter's, the types are theirs. Starting with the database ones,
[`ConnectionStringSettings`](group-07-persistence-ef-core.md#connectionstringsettings)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/ConnectionStringSettings.cs`)
has **no required property at all**: SQL Server is the default engine, but a host may run entirely
on PostgreSQL, SQLite or Cosmos, and may declare its databases through the `DataSources` section
instead. What *is* required is that the host can reach some database, and that rule spans two
sections, so it cannot be a data annotation:
[`ConnectionStringSettingsValidator`](group-07-persistence-ef-core.md#connectionstringsettingsvalidator)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/ConnectionStringSettingsValidator.cs`)
is registered as an `IValidateOptions<ConnectionStringSettings>` via `TryAddEnumerable` and passes
only when the top-level section names a database on any engine or one `DataSources` entry does,
failing with a message that lists both shapes because which one is missing depends on whether the
host is a single-database monolith or a database-per-module one.
[`DataSourcesSettings`](group-07-persistence-ef-core.md#datasourcessettings) with its per-entry
[`DataSourceEntrySettings`](group-07-persistence-ef-core.md#datasourceentrysettings)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/DataSourceEntrySettings.cs`)
is the logical-to-physical source map for database-per-service, built *directly* from
`Get<Dictionary<...>>` rather than through the options pipeline because the
section's keys are the entry names, which bind to a dictionary and not to this wrapper type, with a constructor that rejects an empty or reserved `"Default"` key
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/DataSourcesSettings.cs`).

The rest of the platform sections follow the same discipline:
[`MessageBusSettings`](#messagebussettings)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`), whose
`Provider` is a plain string defaulting to [`MessageBusProviders`](#messagebusproviders)`.InProcess`
rather than an enum, because any value beyond the three built-in names selects a transport an
adapter package registers (the boundary is described in its own section above). The same `Provider`
resolves the inbox and outbox postures, both on for any broker by default: the inbox is always off
for `InProcess`, whatever `EnableInbox` says, while the outbox is off for `InProcess` unless
`EnableOutbox` turns it on, and an explicit `EnableOutbox=false` under a broker fails registration.
`AddBrokerMessaging` short-circuits entirely for `InProcess`
(`MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`) and otherwise `Replace`s both
[`IMessageBus`](group-04-events-outbox.md#imessagebus) and
[`IEventBus`](group-04-events-outbox.md#ieventbus) with their broker-backed counterparts
([ADR-066](https://ivanball.github.io/docs/adr/066-broker-transport-selection.html));
[`OutboxSettings`](group-04-events-outbox.md#outboxsettings) (batch size, retries, polling
interval, processing delay and lease) consumed by the
[`OutboxProcessor`](group-04-events-outbox.md#outboxprocessor), with its retention windows read by
the outbox cleanup service;
[`PersistenceSettings`](group-07-persistence-ef-core.md#persistencesettings), whose
`CommandTimeoutSeconds` defaults to 30 seconds (the ADO.NET default, `[Range(1, 600)]`) and whose
`EnableSensitiveDataLogging` is honored only in Development
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/PersistenceSettings.cs`); the
JWT/JWKS group ([`JwtSettings`](group-08-auth.md#jwtsettings), the
[`JwtSigningAlgorithm`](group-08-auth.md#jwtsigningalgorithm) enum
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSigningAlgorithm.cs`), and
[`JwksSettings`](group-08-auth.md#jwkssettings), whose `Enabled` defaults to `false` so an HMAC-only
deployment does not start advertising an RSA key set by accident); and the delivery channels,
[`SmtpSettings`](#smtpsettings), bound by `AddInfrastructure`, and
[`PushNotificationSettings`](#pushnotificationsettings)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs`,
section `PushNotifications`, with the hub path defaulting to `/hubs/notifications` and a
`MaxConnectionsPerUser` of 20), bound with `ValidateOnStart` by `AddPushNotifications`
(`MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`). OS-level push
([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)) and managed file
storage ([ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html))
have no settings type and no implementation in the core packages at all, because the core is
cloud-neutral: `AddServices` registers a null-object default behind each contract,
[`NullNativePushSender`](#nullnativepushsender),
[`NullPushDeviceRegistrar`](#nullpushdeviceregistrar) and
[`NullFileStorageService`](#nullfilestorageservice), each through `TryAdd`, and a vendor adapter
package (`MMCA.Common.Azure`, `MMCA.Common.Aws` or `MMCA.Common.Gcp`) replaces it when its own
section is complete and, for push, `NativePush:Enabled` is true (the adapters are in
[group 28](group-28-common-cloud-provider-adapters.md)). Image normalization is deliberately not a
framework service: decoding needs a native image library every consumer of the package would
otherwise carry. Application code therefore always resolves something. What the core does keep is
the vendor-free half of push, [`NativePushPayloads`](#nativepushpayloads)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/NativePushPayloads.cs`),
pure `System.Text.Json` builders for the FCM v1 message and the APNs alert that the Notification
Hubs and SNS adapters send, while the FCM adapter maps the same fields onto FirebaseAdmin's typed
message, so one notification looks the same whichever cloud delivered it. `[Rubric §2, Design
Patterns]` again: a null object, not a nullable dependency. `AddPushNotifications` does not share
that adapter shape: it always adds SignalR, adds the Redis backplane when a `redis` connection
string is present, replaces the in-app notification sender and live-channel publisher with their
SignalR-backed implementations, and `Replace`s SignalR's default user-id provider with the
claim-based one, because `AddSignalR` has already registered its own and a `TryAdd` would never take
effect. It also enrolls the
[`ChannelJoinAuthorizerMissingWarningService`](#channeljoinauthorizermissingwarningservice).

A null-object default is right for a host that never switched a channel on and wrong for one that
did, so `AddInfrastructure` closes the gap with a startup tripwire.
[`CloudAdapterTripwire`](#cloudadaptertripwire)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`) is an
`IValidateOptions` over the empty [`CloudAdapterTripwireOptions`](#cloudadaptertripwireoptions)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwireOptions.cs`),
a type whose only job is to ride `ValidateOnStart` so the check runs with the other startup
validators before any hosted service starts. When `NativePush:Enabled` is true and
`INativePushSender` still resolves, in a scope, to `NullNativePushSender`, the host fails with a
message naming each adapter package, its registration call and the keys it needs; otherwise a
deployment that lost the adapter call would start, pass its health checks and silently drop every
push. The same validator fails the boot when `Passkeys:Enabled`, `MachineClients:Enabled` or
`AuditTrail:Enabled` is true without its registration call. File storage is deliberately not
checked, because a `FileStorage` section is routinely shared configuration and so does not declare
intent, and a host that does store files without an adapter is not silent anyway:
`NullFileStorageService` fails every upload with `FileStorage.NotConfigured`. Beside it,
[`StartupConfigurationSummaryService`](#startupconfigurationsummaryservice)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/StartupConfigurationSummaryService.cs`)
is an `IHostedService` that writes one Information line at start naming the posture the host
actually resolved: the MMCA.Common version stamped on the assembly at build time (the release version or
`0.0.0-dev`, followed by the commit hash), the configured database engines, the bus provider with its `ProvisionTopology` value,
the cache mode and the tenancy mode. It logs names and flags only, deriving the engines from whether
a connection string is set and never from its text, and it names the cache tier without resolving
`ICacheService`, so a Redis-backed host does not open its connection at startup. `[Rubric §13,
Observability & Operability]` covers both: "which version, which bus, which cache?" is answered by
one line of the startup log. The JWT binding is deliberately elsewhere: `JwtSettings` is bound by the
API layer's `AddCommonAuthentication`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`),
so a host that skips authentication never pays for a JWT section it does not have.

The three opt-in feature sections follow the same shape with one extra rule worth reading closely.
[`SchedulerSettings`](#schedulersettings)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/SchedulerSettings.cs`) and
[`AuditTrailSettings`](group-07-persistence-ef-core.md#audittrailsettings)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSettings.cs`)
each make `Enabled` (default `false`) the *single* gate over both the behavior and whether the
backing table is mapped into the model at all, so a host that never opts in keeps exactly the
migrations it had. Their tunables are ranged the same way (`PollingIntervalSeconds` default 30 and
`LeaseSeconds` default 300 for the scheduler, `RetentionDays` default 90 for the trail), and per-job
retiming lives in [`ScheduledJobOverrideSettings`](#scheduledjoboverridesettings) bound from
`Scheduler:Jobs:{Name}`. [`TenancySettings`](group-07-persistence-ef-core.md#tenancysettings)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Tenancy/TenancySettings.cs`) adds
the collection-binding subtlety: `ResolutionOrder` and `ExcludedPathPrefixes` bind as *empty* lists
and the framework reads `EffectiveResolutionOrder` / `EffectiveExcludedPathPrefixes` instead,
because the configuration binder ADDS to a pre-populated collection rather than replacing it, so a
non-empty default would leave a host running the framework's entries as well. Its per-tenant
database routing is pure configuration:
[`TenantEntrySettings`](group-07-persistence-ef-core.md#tenantentrysettings) keys
[`TenantDataSourceOverrideSettings`](group-07-persistence-ef-core.md#tenantdatasourceoverridesettings)
by **physical** data source name, and
[`TenancySettingsValidator`](group-07-persistence-ef-core.md#tenancysettingsvalidator)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Tenancy/TenancySettingsValidator.cs`)
fails the boot when an override names a source that does not exist, when it declares no connection
string at all, or when the resolution order names
[`TenantResolutionStrategy`](group-07-persistence-ef-core.md#tenantresolutionstrategy) `Header`
without `TrustTenantHeader` set, or names a strategy that is not defined. Each of those
mistakes would otherwise go unnoticed at start: an override that routes nothing, so the tenant stays
on the shared source, a `Header` strategy the middleware ignores, or a strategy that resolves no tenant. That is
worth a failed boot. `[Rubric §11,
Security]` is the category there.

Two composition questions are answered by a small **resolver** rather than by a settings property,
because the right default depends on the host (its application name, its environment) rather than on
a value a bound property can hold. [`ApplicationNamespace`](#applicationnamespace)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/ApplicationNamespace.cs`) is the
name *shared* infrastructure is namespaced by: the SignalR Redis backplane channel prefix and the
broker's topic prefix, and, when no `Cache:KeyPrefix` is configured, Redis cache keys (except the
cross-service keys), distributed-lock keys, distributed rate-limit counter keys and the Redis
output-cache `InstanceName` (the rate-limit keys are built in
`MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`). It resolves the explicit
`Application:Namespace` key when set, otherwise the host's application name, otherwise the `"app"`
fallback, and sanitizes the result to characters that are safe in a Redis key, a channel name and a
queue name. Composition reads it where the shared resource is wired: `AddPushNotifications` for the
backplane channel prefix (`MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`),
`AddBrokerMessaging` for the topic prefix, where a broker transport refuses to start unless
`Application:Namespace` is set explicitly, because the per-host fallback would put each service of
one application on different topics, and the cache-key builder
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs`). The default is
per-host rather than empty because two applications pointed at one Redis would otherwise
share every keyspace. `NotificationHub` ships *in the framework*, so without the prefix its backplane
channel name would be identical in every consumer, and a user-targeted push in one application would
reach the other application's clients holding the same numeric user id.
[`SmtpTransportSecurity`](#smtptransportsecurity)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Mail/SmtpTransportSecurity.cs`) has the same
resolver shape for TLS, in two steps: the explicit `Smtp:EnableSsl` key when set, otherwise secure
unless the host says it is Development. `SmtpEmailSender` resolves it in its constructor
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Mail/SmtpEmailSender.cs`) through the overload
that also logs a warning when a non-Development host turned TLS off for a configured relay, so that
decision is visible in the logs of the deployment that made it; the sender is registered transient,
so it guards the warning with a static flag and only the first sender of a process writes it. Development
keeps the permissive default because local development targets MailDev, which offers no TLS.
`[Rubric §11, Security]` covers both: the secure value is the one you get by configuring nothing.

## The two routing attributes

Two attributes, both in `MMCA.Common.Infrastructure`, both `Inherited = true` so they ride down a
configuration class hierarchy, encode *where an entity is stored* declaratively: the per-entity half
of the database-per-service strategy
([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)).
[`UseDataSourceAttribute`](#usedatasourceattribute)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/UseDataSourceAttribute.cs`) names the
**engine** ([`DataSource`](group-07-persistence-ef-core.md#datasource): SQL Server, PostgreSQL,
Cosmos or SQLite) and is carried by the provider-specific configuration base classes, so choosing a
base class chooses the engine with no change to the entity (see
[primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to)).
[`UseDatabaseAttribute`](#usedatabaseattribute)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/UseDatabaseAttribute.cs`) names the **logical
database** *on* that engine; its documented resolution order is the attribute value, then the module
name derived from the entity's namespace (the segment before `Domain`), then `"Default"`. In the
persistence runtime
[`EntityDataSourceRegistry`](group-07-persistence-ef-core.md#entitydatasourceregistry) reads both
attributes in its lazily built map and
[`DataSourceResolver`](group-07-persistence-ef-core.md#datasourceresolver) and
[`DbContextFactory`](group-07-persistence-ef-core.md#dbcontextfactory) route on the key it produces,
mapping each entity to a physical source; those types are documented in the persistence chapter, but
the *markers* that feed them live here because they are part of how a module declares its
composition.

## Shared user use-case bases: composition in the other direction

The chapter's last family is composition at the *handler* level rather than the container level. ADC
and Store each own an Identity module, and fifteen account use cases are shared as abstract bases an
app subclasses (ADC subclasses eleven, every one but the four two-factor bases, under
`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/`):
[`ChangePasswordHandlerBase<TUser, TCommand>`](#changepasswordhandlerbasetuser-tcommand)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ChangePassword/ChangePasswordHandlerBase.cs`,
[ADR-133](https://ivanball.github.io/docs/adr/133-versioned-password-hash-work-factor.html)),
[`ChangePreferencesHandlerBase<TUser, TCommand>`](#changepreferenceshandlerbasetuser-tcommand)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ChangePreferences/ChangePreferencesHandlerBase.cs`),
[`GetUserPreferencesHandlerBase<TUser>`](#getuserpreferenceshandlerbasetuser)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/GetPreferences/GetUserPreferencesHandlerBase.cs`),
[`DeleteUserHandlerBase<TUser, TCommand>`](#deleteuserhandlerbasetuser-tcommand)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`),
the erasure workflow behind
[ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html),
[`ExportUserDataHandlerBase<TUser, TQuery>`](#exportuserdatahandlerbasetuser-tquery)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ExportUserData/ExportUserDataHandlerBase.cs`),
the data-subject access workflow, and the password-recovery pair
[`ForgotPasswordHandlerBase<TUser, TCommand>`](#forgotpasswordhandlerbasetuser-tcommand)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs`)
and [`ResetPasswordHandlerBase<TUser, TCommand>`](#resetpasswordhandlerbasetuser-tcommand)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs`),
which run the token issue-and-redeem flow described in
[ADR-091](https://ivanball.github.io/docs/adr/091-cache-backed-password-reset.html). The request
half gives the same answer for every address, and the reset half collapses every token rejection to
one `Auth.InvalidResetToken` error, so neither endpoint reveals which addresses hold accounts.
The change and reset bases also revoke every live refresh session on the account, so a stolen refresh chain cannot outlive the remediation the user just performed, and both
persist that revocation **before** the explicit password save. The reset base saves the revoke
before the new password is even applied, so a revoke failure leaves the old password in place (the
token is spent by then, so the user asks for a new link), and the revoke stands even when the
aggregate then rejects the new password. In the change base the aggregate already holds the new
password when the sessions are revoked, so when the users and the refresh sessions share one data
source a single save carries both; in different sources the two commits are separate, and the
password can commit while the session save fails
([ADR-097](https://ivanball.github.io/docs/adr/097-multi-device-refresh-sessions.html)). The
change-password base also throttles a wrong current password through its own
`password-change:{userId}` failed-attempt counter, keyed apart from sign-in so that lockout never
locks the owner out of signing in. The three email-sending bases compose their messages through
[`UserEmailResources`](#useremailresources)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/Emails/UserEmailResources.cs`), which reads
its `.resx` siblings through a plain `ResourceManager` because the Application layer references no
`Microsoft.Extensions.Localization`
([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)). `InRecipientCulture`
runs the composition under the recipient's stored `PreferredCulture`, resolved to the closest
supported culture, and puts the previous culture back afterwards; `Get` throws on a missing key
rather than sending a blank line, and `Plural` picks the `.One` / `.Other` form the UI resources
use. In all three the subject stays a `protected virtual` hook an app can override.

Eight more bases cover the account-security workflows a host opts into with
`AddTwoFactorAuthentication` (`MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`),
`AddEmailConfirmation` and `AddSignInLinks`. The two-factor four are a deliberate two-step
enrollment:
[`BeginTwoFactorEnrollmentHandlerBase<TCommand>`](#begintwofactorenrollmenthandlerbasetcommand)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/TwoFactor/BeginTwoFactorEnrollmentHandlerBase.cs`)
mints a secret and stores it **without** activating the factor, so an authenticator that was never
really keyed cannot lock the owner out, and re-running it on an enrolled account fails rather than
silently re-keying a live secret;
[`ConfirmTwoFactorEnrollmentHandlerBase<TCommand>`](#confirmtwofactorenrollmenthandlerbasetcommand)
verifies a time-based code (a recovery code cannot confirm an enrollment, because the step exists to
prove the app holds the secret) and generates the first recovery-code set in the same call that
activates the factor, so an account is never in the state "second factor on, no way back in";
[`DisableTwoFactorHandlerBase<TCommand>`](#disabletwofactorhandlerbasetcommand) demands a live
factor to turn the factor **off**, because otherwise whoever holds a stolen access token can strip
the control that would have stopped them, and here a recovery code *is* accepted since a user who
lost the device is exactly who needs it; and
[`RegenerateRecoveryCodesHandlerBase<TCommand>`](#regeneraterecoverycodeshandlerbasetcommand)
replaces the whole set rather than appending to it, so a list the user believes is copied stops
working. The three bases that check a code after sign-in (confirm, disable, regenerate) share one
per-account failed-attempt budget, keyed by [`TwoFactorAttemptKey`](#twofactorattemptkey)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/TwoFactor/TwoFactorAttemptKey.cs`)
as `two-factor:{userId}`, so a wrong code on any of them counts against the same lockout, while
staying separate from the email-keyed sign-in counter and the change-password one so a lockout here
cannot lock the owner out of signing in. The email-confirmation pair mirrors the password-recovery
pair's privacy rule:
[`SendEmailConfirmationHandlerBase<TUser, TCommand>`](#sendemailconfirmationhandlerbasetuser-tcommand)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/EmailConfirmation/SendEmailConfirmationHandlerBase.cs`)
gives the inline dispatch the same answer for every address (success, unless the command cannot be
scheduled), because that dispatch only writes one queue row and never looks the address up, so
neither the response nor its timing carries a signal about which addresses hold accounts, and
[`ConfirmEmailHandlerBase<TUser, TCommand>`](#confirmemailhandlerbasetuser-tcommand) collapses every
token rejection to one `Authentication.InvalidConfirmationToken` error. It checks the token without
spending it, so a request that still owes proof of the account leaves the link usable, and then
consumes it **before** the save, matching `ResetPasswordHandlerBase`, because leaving it live until
the write succeeds opens a replay window. Like most of the other bases these take the app's command record
as a type parameter, reading it through `ICommandWithRequest<TRequest>` (the send base also requires
`IInternalCommand`, because it schedules the command), and the aggregate constraint is the
capability the workflow needs rather than a concrete type (`IEmailConfirmableUser` on
`ConfirmEmailHandlerBase`). Inside it a private [`AccountProof`](#accountproof) enum records how the
caller proved the account on a completing request: no password credential exists so the token is the
whole proof, the caller is signed in as the account, the caller supplied the current password, or
the caller claimed the account with a new password. The sign-in-link pair keeps the same privacy
rule: [`SendSignInLinkHandlerBase<TUser, TCommand>`](#sendsigninlinkhandlerbasetuser-tcommand)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/SignInLinks/SendSignInLinkHandlerBase.cs`)
also gives the inline dispatch one answer for every address and only schedules the command, and it
never creates an account, while
[`RedeemSignInLinkHandlerBase<TUser, TCommand>`](#redeemsigninlinkhandlerbasetuser-tcommand)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/SignInLinks/RedeemSignInLinkHandlerBase.cs`)
spends the token before it looks the account up, collapses every rejection up to and including that
spend to one `Authentication.InvalidSignInLink` error, confirms the address the link proves
(removing the password of an account that was still unconfirmed, because the link proves the mailbox
and not that password), and creates an account only for an invitation the app provisions by
overriding `ProvisionUser`.

Most bases are generic in the app's `User` aggregate and in the app's own command or query record
(the two-factor four take only the command, `GetUserPreferencesHandlerBase<TUser>` only the
aggregate, over the shared query), and the account-scoped ones read that record only through the
small contracts in this group: [`IUserScopedRequest`](#iuserscopedrequest) (`UserId`,
`MMCA.Common/Source/Core/MMCA.Common.Application/Users/IUserScopedRequest.cs`),
[`IUserScopedCommand<out TRequest>`](#iuserscopedcommandout-trequest) (adds the embedded payload),
and [`IUserOwnedRequest`](#iuserownedrequest) (adds `CurrentUserId` and `CurrentUserRole`). The
commands stay app-side precisely because each app sets its own pipeline attributes: ADC's
password-change command carries its own `[AuthorizationNotRequired]` reason and does not mark itself
`ICacheInvalidating`
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ChangePassword/ChangePasswordCommand.cs`),
and Store's does not either. Note that
[`IUserScopedCommand<out TRequest>`](#iuserscopedcommandout-trequest) is deliberately *not*
`ICommandWithRequest<TRequest>`: implementing the latter also opts a command into automatic
`CommandRequestValidator` registration, which is a per-app decision, so implementing this one alone
changes no pipeline behavior. That choice has a consequence the framework answers with a shared
validator:
[`ChangePreferencesCommandValidatorBase<TCommand>`](#changepreferencescommandvalidatorbasetcommand)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ChangePreferences/ChangePreferencesCommandValidatorBase.cs`)
is a *command* validator, because a validator over the request record would never run for a command
that carries its payload through `IUserScopedCommand`, and it is abstract because module scanning
registers validators from the app assemblies only, so each app declares a one-line sealed subclass.
It requires the request and rejects an unsupported culture or a theme other than light or dark,
while a `null` field passes as "leave unchanged", and it reads the accepted values from the same
definitions the aggregate enforces, so the rejection moves in front of the handler without a second
definition of what is valid.

The export base is the most instructive of the fifteen, because it is where the container-level and
handler-level composition meet. It authorizes through
[`UserOwnershipRule.CheckOwnership`](#userownershiprule), reads the account through
`GetReadRepository`, asks the subclass for the app-specific subject snapshot, and then fans out
**sequentially** over every injected [`IUserDataExportSection`](#iuserdataexportsection), sequential
on purpose because the sections share one scoped `DbContext` and because registration order is the
published order of the document. A section that throws degrades to an envelope reporting
`Available = false` rather than failing the export, which is the contract
[`UserDataExportSectionResult`](#userdataexportsectionresult) encodes with its `Complete` /
`Unavailable` factories
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ExportUserData/IUserDataExportSection.cs`),
with the caller-safe default text in
[`UserDataExportSectionDefaults`](#userdataexportsectiondefaults). In a host whose audit trail is
on, the base writes one row to it before the package is returned, through
[`IAuditTrailWriter`](group-05-cqrs-pipeline.md#iaudittrailwriter), naming the account and the
caller, never the content, and a failure to write that row fails the export. The result is a
[`UserDataExportDTO`](group-08-auth.md#userdataexportdto) that is PII by design and is therefore
never logged or cached.

Around those bases sit the small shared pieces: [`UserOwnershipRule`](#userownershiprule)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UserOwnershipRule.cs`), the
owner-or-privileged-role decision returning a `Forbidden`
[`Error`](group-01-result-error-handling.md#error) or `null` with the privileged-role test passed in
already evaluated because each app owns its own role vocabulary, while each logging base is itself a
`partial` class that declares its own `[LoggerMessage]` audit lines (for example
`ChangePasswordHandlerBase`); [`SoftDeletedUserValidator<TUser>`](#softdeleteduservalidatortuser)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/SoftDeletedUserValidator.cs`), which answers
[`ISoftDeletedUserValidator`](group-08-auth.md#isoftdeleteduservalidator) with one
query-filter-bypassing existence check; and [`GetUserPreferencesQuery`](#getuserpreferencesquery)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/GetPreferences/GetUserPreferencesQuery.cs`),
the one app-facing command or query record of this family that is shared rather than declared per app. `[Rubric
§34, Architecture Governance & Documentation]` and `[Rubric §1, SOLID]` are the categories here: the
variation points are explicit generic parameters and `protected` abstract or virtual hooks, so an app extends
behavior without forking the workflow.

## End-to-end: one host's boot

Reading `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs` top to bottom shows the
whole chapter cooperating, though most of it runs inside one composed call. The host hands
`builder.AddMmcaServiceHost` its options, and that method
(`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`) runs the
start-up sequence every extracted service shares: it calls `AddModuleHost` with the host's
`ModuleAssemblies`, here the single assembly that declares `ConferenceModule`, and a
[`ModuleLoader`](#moduleloader) logger from a Serilog bootstrap logger factory, then calls
`AddInfrastructure(configuration)` and passes the resulting [`ModulesSettings`](#modulessettings)
and the configuration to `AddAPI`. The host's `ConfigureServices` callback runs next and opts into
the scheduler and the audit trail; its `RegisterBrokerTransports` callback adds the Azure Service
Bus transport before the pipeline. The whole handler-contributing sequence then goes inside one
`AddMmcaApplicationPipeline` call whose body is the host's `ConfigurePipeline` callback: step one is
`moduleHost.RegisterModules` (module discovery), steps two and three register gRPC clients for the
Engagement service, which runs in its own process (`AddEngagementBookmarkCountClient()`,
`AddEngagementVerifiedParticipantClient()`), and step four is `AddBrokerMessaging` with its
integration-event consumers, so [`MessageBusSettings`](#messagebussettings) `Provider` decides
whether [`IMessageBus`](group-04-events-outbox.md#imessagebus) stays the default
[`InProcessMessageBus`](group-04-events-outbox.md#inprocessmessagebus)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`) or is replaced by the
framework's own [`BrokerMessageBus`](group-04-events-outbox.md#brokermessagebus) over the
[`IBrokerTransport`](#ibrokertransport) resolved for that provider name
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). Because
this is the *Conference* service, discovery sees only the Conference assembly and the configuration
enables only that module (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json`);
a discovered module that is not `Enabled` is logged as disabled and skipped, and a host whose
discovered modules are all disabled fails at startup. The pipeline call runs `AddApplication()`
first and closes with `AddApplicationDecorators()`, which seals the collection, so the decorators
wrap the Conference handlers registered by then, and any later registration through the framework's
guarded registration helpers throws rather than running bare. Afterwards the composed host adds the
gRPC service defaults and module health checks from the loader, and after `builder.Build()` the
host's `app.UseMmcaServiceHostAsync(host)` runs `InitializeDatabaseUnlessDesignTimeAsync`
(`MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs`), which passes
`moduleHost.ApplicationSettings` and `moduleHost.ModuleLoader` to `InitializeDatabaseAsync`; that
applies migrations under the `Migrate` strategy and runs the module seeders the loader collected
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs`). The
exact same module assemblies, dropped into a monolith host with every module `Enabled`, would
Kahn-sort into one in-process graph with no gRPC clients, which is precisely the reversibility
[ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html) is after.

### AssemblyReference
> MMCA.Common.Application · `MMCA.Common.Application` · `MMCA.Common/Source/Core/MMCA.Common.Application/AssemblyReference.cs` · Level 0 · class (static)

- **What it is**: a tiny static class exposing the assembly that contains it plus that assembly's simple name, for use as a stable anchor when something needs to say *"scan the assembly this type lives in."* This section covers the **Application-layer** copy; the framework ships near-identical copies in the Infrastructure and API packages, and the copies that belong to other groups get their own sections there.

- **Depends on**: `System.Reflection.Assembly` (BCL) only. No first-party dependencies, and that purity is why it sits at Level 0.

- **Concept introduced, assembly-marker types for convention scanning.** `[Rubric §2, Design Patterns]` assesses whether recurring problems are solved with recognised patterns; the marker (or anchor) type is the idiomatic way to hand an `Assembly` to a scanner without coupling to an incidental concrete class. `[Rubric §1, SOLID]` (DIP): registration code depends on a deliberate, meaningless token rather than on `typeof(SomeRandomHandler).Assembly`, so renaming or moving any real type never breaks the scan. Repeating the identical `AssemblyReference` plus [`ClassReference`](#classreference) pair in each package that ships it (Application, Infrastructure, API) keeps each of those assemblies self-describing with no cross-layer reference at all.

- **Walkthrough**: two `public static readonly` fields resolved once at type initialization. `Assembly` is `typeof(AssemblyReference).Assembly`; `AssemblyName` is `Assembly.GetName().Name` with a `?? string.Empty` null-coalescing fallback, so the field is never null even if the runtime reports no simple name. The Application copy carries no XML doc, and neither does the one other Core copy, in Infrastructure, which is identical apart from its namespace.

- **Why it's built this way**: a purpose-built anchor decouples scanning from any business type, and one per package means an assembly can be named without referencing anything inside it. The convention-scanned per-module Application assemblies follow the same convention (see the module copies in [group-22](group-22-engagement-module.md#assemblyreference) and [group-24](group-24-identity-module.md#assemblyreference-classreference)).

- **Where it's used**: as an assembly anchor, in practice through its non-static companion (next section) because the helpers that take one are generic. In Common the Application `ClassReference` feeds FluentValidation discovery (`AddValidatorsFromAssemblyContaining<ClassReference>()` in `AddApplication()`), the Infrastructure copy feeds the framework's own `AddAssignableTypes` scan of EF configurations (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), and the static Application `AssemblyReference` itself has no caller.

- **Caveats / not-in-source**: the architecture-fitness map does **not** route through `AssemblyReference` for this layer. `CommonArchitectureMap` pins one anchor type per package, and for six of the seven mapped layers that anchor is a real type (`Result`, `BaseEntity<>`, `DomainEventDispatcher`, `ApplicationDbContext`, `ApiControllerBase`, `ResultGrpcExtensions`); only the UI layer uses a dedicated marker, `UISharedAssemblyReference` (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/CommonArchitectureMap.cs`).

---

### ClassReference
> MMCA.Common.Application · `MMCA.Common.Application` · `MMCA.Common/Source/Core/MMCA.Common.Application/AssemblyReference.cs` · Level 0 · class

- **What it is**: the non-static companion to [`AssemblyReference`](#assemblyreference): an empty, instantiable class used wherever a *generic type parameter* needs an assembly anchor, because a static class can never be a type argument.

- **Depends on**: nothing first-party; nothing from the BCL beyond `object`.

- **Concept**: the companion half of the marker pattern introduced under [`AssemblyReference`](#assemblyreference). C# **static classes cannot be used as generic type arguments**, and the framework's own registration helpers that take a marker are generic over it, constrained to a reference type: `ScanModuleApplicationServices<TAssemblyMarker>()` declares `where TAssemblyMarker : class` (`DependencyInjection.ModuleScanning.cs`) and so does [`MmcaApplicationPipelineBuilder.ScanModule<TAssemblyMarker>()`](#mmcaapplicationpipelinebuilder). `ClassReference` fills that slot without weakening `AssemblyReference`'s static-ness. `[Rubric §33, Developer Experience]` assesses how conventional the inner loop is: one call (`ScanModuleApplicationServices<ClassReference>()`) registers everything the scan covers in a module, its handlers, mappers and validators included, and the module adds its other services by hand.

- **Walkthrough**: a single body-less type declaration, `public class ClassReference;`. No members. Its only meaningful property is the assembly it belongs to, read by the scanner through `typeof(TAssemblyMarker).Assembly` before it hands that `Assembly` to the assembly-typed overload. The Infrastructure copy declares the same undocumented, body-less type.

- **Why it's built this way**: keeping a separate non-static anchor sidesteps the static-class generic-argument restriction while leaving `AssemblyReference` static (and therefore impossible to instantiate accidentally). Each convention-scanned module Application assembly defines its own `ClassReference`, so each such module scans itself by passing its local copy; ADC's Notification module defines none and registers its handlers through the framework's `AddNotificationApplicationServices()` instead (`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/DependencyInjection.cs`).

- **Where it's used**: as the `TAssemblyMarker` argument in [`ScanModuleApplicationServices<TAssemblyMarker>()`](#dependencyinjection). Three of ADC's four module composition roots (Identity, Conference, Engagement; Notification does not scan) call `services.ScanModuleApplicationServices<ClassReference>()` with their own local copy (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/DependencyInjection.cs`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/DependencyInjection.cs`, `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/DependencyInjection.cs`), as do Store's three (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/DependencyInjection.cs`, `.../Identity/MMCA.Store.Identity.Application/DependencyInjection.cs`, `.../Sales/MMCA.Store.Sales.Application/DependencyInjection.cs`) and Helpdesk's Tickets module (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/DependencyInjection.cs`); Helpdesk's Identity module declares no `ClassReference` and does not scan. The framework root [`AddApplication()`](#dependencyinjection) passes the Application-layer copy to `AddValidatorsFromAssemblyContaining<ClassReference>()`.

---

### DecoratorPipelineSeal
> MMCA.Common.Application · `MMCA.Common.Application` · `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs` · Level 0 · class (private, sealed)

- **What it is**: a private, empty marker class that [`DependencyInjection`](#dependencyinjection) registers into the service collection as a singleton **instance** the moment `AddApplicationDecorators()` finishes. Its presence in the descriptor list is the record that the CQRS decorator pipeline has been closed on that collection. It is never resolved and never depended on: its only job is to be there.

- **Depends on**: nothing. It has no members and no base type beyond `object`.

- **Concept introduced, an ordering invariant enforced by a marker registration.** The framework's one hard composition rule is that `AddApplicationDecorators()` must run **after** every handler registration, because the framework's own `TryDecorateWith` can only wrap registrations that already exist (see [`DependencyInjection`](#dependencyinjection) for the full pipeline). A handler registered afterwards resolves completely unwrapped: no feature gate, no authorization, no validation, no timeout, no transaction, and nothing fails at startup to say so. `[Rubric §15, Best Practices & Code Quality]` assesses whether a rule that has to be obeyed is *enforceable* rather than merely documented: instead of leaving the ordering as a comment, the framework leaves a token in the container and has the scanning, CRUD and pipeline entry points check for it first. `[Rubric §15, Best Practices and Code Quality]`: making the marker `private` means no consumer can register, resolve, or fake it, so the signal cannot be forged from outside. `[Rubric §14, Testability]`: the same marker is what `VerifyDecoratorPipeline()` reads to tell "no handler is wrapped" apart from "some handler is not wrapped", which are two different failures with two different messages.

- **Walkthrough**
  - **Declaration**: `private sealed class DecoratorPipelineSeal;`, sitting outside the `extension(IServiceCollection)` block beside the two private helpers that name it (`IsPipelineSealed`, `SealPipeline`), with its role written into the XML doc.
  - **`SealPipeline`**: a one-line `services.TryAddSingleton(new DecoratorPipelineSeal())`. Registering an **instance** rather than a type means nothing is ever constructed lazily, and `TryAdd` means a second call is a no-op at the descriptor level. It is called at the very end of `AddApplicationDecorators()`, after both `DecorateInExecutionOrder` calls.
  - **`IsPipelineSealed`**: a linear scan of the collection comparing `descriptor.ServiceType` to `typeof(DecoratorPipelineSeal)`. No provider is built, so the check is safe to run mid-composition and costs one pass over the descriptor list.
  - **`ThrowIfPipelineSealed`**: the guard itself. When the marker is present it throws an `InvalidOperationException` naming the offending call and spelling out both remedies, move the call ahead of `AddApplicationDecorators()` or compose the whole sequence with `AddMmcaApplicationPipeline(...)`. The scanning, CRUD and pipeline entry points open with it: `AddApplicationDecorators` itself (which is what makes a second call throw), `ScanModuleApplicationServices` (`DependencyInjection.ModuleScanning.cs`), `AddEntityCrud` (`DependencyInjection.Crud.cs`), `AddEntityRestore`, `AddEntityUpdateVerb`, `AddEntityUpdate` and `AddMmcaApplicationPipeline`; `AddQueryCaching` opens with it too, because its flag would otherwise be read too late. The method is `internal` rather than `private` because the feature registration `AddNotificationApplicationServices()`, a separate `DependencyInjection` class in `MMCA.Common.Application.Notifications`, opens with it as well: it registers command and query handlers (`Notifications/DependencyInjection.cs`).
  - **The two deliberate non-guards**: `AddCommandRequestValidator<TCommand, TRequest>()` (`DependencyInjection.Crud.cs`) and `AddApplicationProfiling()` (`DependencyInjection.Profiling.cs`) do not check the marker (nor does any registration that adds no command or query handler, such as `AddProcessManagers()`, `DependencyInjection.ProcessManagers.cs`). A validator is not a handler, and the profiling pair is an outer decoration that is *supposed* to be applied on top of the closed pipeline; `ApplicationPipelineCompositionTests` pins that second case as allowed behavior. Two registrations do add a command handler with no guard. One is `AddApplication()` itself, which registers the push-installation cleanup handler: the pipeline call runs it first, so inside `AddMmcaApplicationPipeline` the handler is always wrapped. The other is `AddWebhookDelivery()` (`DependencyInjection.Webhooks.cs`), an extension on the pipeline builder, which is handed out only inside that same call.
  - **Read by `VerifyDecoratorPipeline()`**: before inspecting any handler descriptor it asks `IsPipelineSealed`, and when the answer is no it throws the distinct "the pipeline was never closed" message rather than listing every handler as undecorated.

- **Why it's built this way**: a marker in the collection is the only piece of state that travels with an `IServiceCollection`, which is what the guard needs, because the ordering rule is a property of *that collection* and not of the process. Registering it as an instance keeps the check allocation-free at resolution time (nothing ever resolves it) and keeps it invisible to consumers, which is why it is `private` rather than `internal`.

- **Where it's used**: the type is named only inside `DependencyInjection.cs`: `IsPipelineSealed` and `SealPipeline` name it, and `ThrowIfPipelineSealed` and `VerifyDecoratorPipeline()` reach it through `IsPipelineSealed`. Its observable effects are the exception messages tested in `ApplicationPipelineCompositionTests` (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/ApplicationPipelineCompositionTests.cs`).

- **Caveats / not-in-source**: the seal records that the decorators ran, not that they ran *correctly*. A host that registers a handler after `AddApplicationDecorators()` through a path with no guard, for example a bare `services.AddScoped<ICommandHandler<...>, ...>()`, still slips through; catching that is exactly what `VerifyDecoratorPipeline()` exists for, and it has to be called explicitly by a fitness test.

---

### MmcaApplicationPipelineBuilder
> MMCA.Common.Application · `MMCA.Common.Application` · `MMCA.Common/Source/Core/MMCA.Common.Application/MmcaApplicationPipelineBuilder.cs` · Level 0 · class (sealed)

- **What it is**: the small builder handed to the callback of `AddMmcaApplicationPipeline(...)`. It collects every registration that has to happen *between* `AddApplication()` and `AddApplicationDecorators()`, which is to say everything that puts a command or query handler into the container: module assembly scans, a [`ModuleLoader`](#moduleloader) run, cross-service gRPC clients, broker messaging.

- **Depends on**: [`DependencyInjection`](#dependencyinjection) (it calls `ScanModuleApplicationServices` on the collection it holds). Externals: `Microsoft.Extensions.DependencyInjection.IServiceCollection` and `System.Reflection.Assembly`.

- **Concept introduced, a builder whose constructor is the guard.** `[Rubric §33, Developer Experience]` assesses how hard the framework makes it to do the right thing by default. The ordering rule this builder exists to protect is invisible at the call site: a handler registered after the decorators is silently unwrapped. Rather than documenting the order and hoping, the framework makes the *only* way to obtain a builder be inside the call that also runs the decorators afterwards. The constructor is `internal`, and the XML doc states the reason plainly: "not constructible on its own, because outside that call there is nothing keeping the decorators last". `[Rubric §2, Design Patterns]`: this is the Builder shape used for scoping rather than for object construction, the same idea as ASP.NET Core's own `IEndpointRouteBuilder` style callbacks. `[Rubric §15, Best Practices & Code Quality]`: a host's composition root reads as one call whose body is a list of steps, so a reviewer can see at a glance whether a registration belongs inside the pipeline.

- **Walkthrough**: four members, all trivially thin.
  - `Services`, the collection under construction, exposed for a step that needs it directly.
  - `ScanModule<TAssemblyMarker>()` (constrained `where TAssemblyMarker : class`), which forwards to `Services.ScanModuleApplicationServices<TAssemblyMarker>()` and returns `this` for chaining. The marker is typically the module's own [`ClassReference`](#classreference).
  - `ScanModules(params Assembly[] moduleAssemblies)`, the assembly-typed form for hosts that resolve their module set at runtime rather than naming a marker type per module; it null-guards the array and loops the assembly overload of the scanner.
  - `Register(Action<IServiceCollection> register)`, the escape hatch for an arbitrary step, null-guarded. The doc names exactly what belongs here: a `ModuleLoader.DiscoverAndRegister(...)` call, cross-service gRPC clients, broker messaging, per-host handler overrides.

- **Why it's built this way**: the callback shape is what makes the ordering rule structural instead of advisory. `AddMmcaApplicationPipeline` runs `AddApplication()`, invokes the callback with a freshly constructed builder, and then returns `AddApplicationDecorators()` (`MMCA.Common.Application/DependencyInjection.cs`), so the decorators are last by construction. Everything that is not a handler registration (infrastructure, API, telemetry, options) can stay *outside* the call, because its order relative to the decorators does not matter.

- **Where it's used**: constructed in exactly one place, `AddMmcaApplicationPipeline`. Every ADC and Store service host composes through it, by way of the `ConfigurePipeline` callback it hands to `AddMmcaServiceHost`: ADC Conference (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`), Identity (`.../MMCA.ADC.Identity.Service/Program.cs`), Engagement (`.../MMCA.ADC.Engagement.Service/Program.cs`), Notification (`.../MMCA.ADC.Notification.Service/Program.cs`), Store Catalog (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`), Sales (`.../MMCA.Store.Sales.Service/Program.cs`) and Identity (`.../MMCA.Store.Identity.Service/Program.cs`). The tests replay the same shape: the architecture fitness tests of ADC, Store and Helpdesk (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`, `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/DecoratorPipelineOrderTests.cs`) and Common's own `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/ApplicationPipelineCompositionTests.cs`.

- **Caveats / not-in-source**: the MMCA.Helpdesk host does not go through `AddMmcaServiceHost`, but it still uses the builder: it calls `AddMmcaApplicationPipeline` directly with two `Register` steps and `AddWebhookDelivery()` (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`), with the ordering rule stated as a comment above it, so its composition is the guarded one too.

---

### QueryCachingOptIn
> MMCA.Common.Application · `MMCA.Common.Application` · `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs` · Level 0 · class (private, sealed)

- **What it is**: a private, empty marker class that `AddQueryCaching()` registers into the service collection as a singleton **instance**. Its presence records that this host opted into the CQRS query cache, and `AddApplicationDecorators()` reads it to decide whether the caching decorator pair joins the pipeline. It is the sibling of [`DecoratorPipelineSeal`](#decoratorpipelineseal), declared directly below it in [`DependencyInjection`](#dependencyinjection).

- **Depends on**: nothing. It has no members and no base type beyond `object`.

- **Concept introduced, an opt-in carried as a descriptor rather than an options value.** `[Rubric §12, Performance & Scalability]` assesses whether a host pays only for the caching it uses: the caching pair is off by default, and without the opt-in `IQueryCacheable` and `ICacheInvalidating` are inert markers, so a host that never caches query results does not pay a prefix-generation bump and a delayed re-eviction on every `ICacheInvalidating` command against keys nothing populates. The flag has to be readable *during* composition, before any provider exists, because `AddApplicationDecorators()` builds the decorator lists from it. A marker descriptor is the one piece of state an `IServiceCollection` carries that a registration method can inspect without building a provider, which is the same reasoning as the seal. `[Rubric §15, Best Practices & Code Quality]`: making it `private` means only `AddQueryCaching()` can set it ("Private for the same reason as the seal").

- **Walkthrough**
  - **Declaration**: `private sealed class QueryCachingOptIn;`, outside the `extension(IServiceCollection)` block beside `DecoratorPipelineSeal`.
  - **Set by `AddQueryCaching()`**: guarded by `ThrowIfPipelineSealed`, so calling it after the decorators ran throws instead of silently doing nothing, then `services.TryAddSingleton(new QueryCachingOptIn())`. An instance plus `TryAdd` makes a second call a no-op.
  - **Read by `IsQueryCachingEnabled`**: a linear scan comparing `descriptor.ServiceType` to `typeof(QueryCachingOptIn)`, called once by `AddApplicationDecorators()`. When true, `CachingCommandDecorator<,>` is spliced between Logging and Validating in the command list and `CachingQueryDecorator<,>` between Logging and Validating in the query list; when false both slots spread `Type.EmptyTypes` and every other position is unchanged.

- **Why it's built this way**: because the opt-in is a flag the decorator step reads, it must be registered before that step: before `AddMmcaApplicationPipeline(...)` or inside its callback as `pipeline.Register(s => s.AddQueryCaching())`. The cache store itself (`ICacheService`) is a separate registration made by Infrastructure's `AddCaching`, so the marker switches only the pipeline position, not the cache.

- **Where it's used**: only inside `DependencyInjection.cs`, by `AddQueryCaching()` and `IsQueryCachingEnabled`. Its effect is pinned by `QueryCachingOptInTests` (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Decorators/QueryCachingOptInTests.cs`) and the differential replica test (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/DependencyInjection/ApplicationPipelineDifferentialTests.cs`), and the conformance base exposes the matching switch `UsesQueryCaching` (default `false`, `MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/DecoratorPipelineOrderTestsBase.cs`) that a host's pipeline-order test must set to match. [ADR-026](https://ivanball.github.io/docs/adr/026-caching-strategy.html) is the decision record for the caching strategy.

- **Caveats / not-in-source**: no ADC or Store host calls `AddQueryCaching()`, so the caching pair is absent from their pipelines; the `DecoratorPipelineOrderTests` of both repos say so in their doc comments and keep `UsesQueryCaching` at its default. The one consumer host that opts in is MMCA.Helpdesk, before `AddMmcaApplicationPipeline` (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`).

---

### DependencyInjection
> MMCA.Common.Application · `MMCA.Common.Application` · `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Crud.cs` · Level 11 · class (static, C# `extension(IServiceCollection)`)

- **What it is**: the composition-root extension class that assembles the framework's entire Application layer into the DI container. The class is `partial` and its public members are split across seven files, each with its own `extension(...)` block: `DependencyInjection.cs` (`AddApplication()`, `AddApplicationDecorators()`, `AddQueryCaching()`, `AddMmcaApplicationPipeline(configure)`, `VerifyDecoratorPipeline()`), `DependencyInjection.Profiling.cs` (`AddApplicationProfiling()`), `DependencyInjection.ModuleScanning.cs` (`ScanModuleApplicationServices<TAssemblyMarker>()` and its `Assembly` overload), `DependencyInjection.Crud.cs` (`AddEntityCrud<...>()`, `AddEntityRestore<...>()`, `AddEntityUpdateVerb<...>()`, `AddEntityUpdate<...>()`, `AddCommandRequestValidator<TCommand, TRequest>()`), `DependencyInjection.Extensibility.cs` (`AddUserDataExportSection<TSection>()`, `AddEventUpcaster<TSource, TTarget, TUpcaster>()`), `DependencyInjection.ProcessManagers.cs` (`AddProcessManagers()`) and `DependencyInjection.Webhooks.cs` (`AddWebhookEvent<TEvent>(eventType)`, plus a second block over `MmcaApplicationPipelineBuilder` carrying `AddWebhookDelivery()`). The non-public members behind the pipeline sit in `DependencyInjection.cs` below the extension block: the two private markers `DecoratorPipelineSeal` and `QueryCachingOptIn`, the private helpers `IsQueryCachingEnabled`, `IsPipelineSealed`, `DecorateInExecutionOrder`, `SealPipeline` and `FormatUndecorated`, and the `internal` guard `ThrowIfPipelineSealed`.

- **Depends on**: principally (the partial files register further implementation types not listed here) the framework's own registration helpers [`ServiceCollectionDecoration`](#servicecollectiondecoration) (`TryDecorateWith`, `AddAssignableTypes`) and [`ScanRegistration`](#scanregistration), a linked internal source (`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`); the core singletons `IDomainEventDispatcher` / [`DomainEventDispatcher`](group-03-querying-specifications.md#domaineventdispatcher), [`IEventUpcasterRegistry`](group-05-cqrs-pipeline.md#ieventupcasterregistry) / [`EventUpcasterRegistry`](group-03-querying-specifications.md#eventupcasterregistry), [`INavigationMetadataProvider`](group-11-navigation-populators.md#inavigationmetadataprovider), [`IEntityQueryPipeline`](group-03-querying-specifications.md#ientityquerypipeline); the open-generic default [`INavigationPopulator<in TEntity>`](group-11-navigation-populators.md#inavigationpopulatorin-tentity) / [`NullNavigationPopulator<TEntity>`](group-11-navigation-populators.md#nullnavigationpopulatortentity); the scoped [`ISoftDeletedUserMarkerWriter`](group-08-auth.md#isoftdeletedusermarkerwriter), [`UserAdministrationRules`](group-08-auth.md#useradministrationrules), [`AuthenticationValidators`](group-08-auth.md#authenticationvalidators) and [`IEntityCacheInvalidator`](group-05-cqrs-pipeline.md#ientitycacheinvalidator) / [`EntityCacheInvalidator`](group-05-cqrs-pipeline.md#entitycacheinvalidator); the erasure's [`DeleteUserPushInstallationsInternalCommand`](#deleteuserpushinstallationsinternalcommand) / [`DeleteUserPushInstallationsInternalCommandHandler`](#deleteuserpushinstallationsinternalcommandhandler); the marker [`ClassReference`](#classreference); the permission registry [`IPermissionRegistry`](group-08-auth.md#ipermissionregistry) / [`UnconfiguredPermissionRegistry`](group-08-auth.md#unconfiguredpermissionregistry) and the parallel permission catalog fallback [`IPermissionCatalog`](group-08-auth.md#ipermissioncatalog) (also defaulted to `UnconfiguredPermissionRegistry`); the open-generic handler contracts [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult) and [`IQueryHandler<in TQuery, TResult>`](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult); the eight command decorators [`TransactionalCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#transactionalcommanddecoratortcommand-tresult), [`TimeoutCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#timeoutcommanddecoratortcommand-tresult), [`ValidatingCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#validatingcommanddecoratortcommand-tresult), [`CachingCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#cachingcommanddecoratortcommand-tresult), [`LoggingCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#loggingcommanddecoratortcommand-tresult), [`AuthorizationCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#authorizationcommanddecoratortcommand-tresult), [`FeatureGateCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#featuregatecommanddecoratortcommand-tresult), [`ViewAsCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#viewascommanddecoratortcommand-tresult); the six query decorators [`TimeoutQueryDecorator<TQuery, TResult>`](group-05-cqrs-pipeline.md#timeoutquerydecoratortquery-tresult), [`ValidatingQueryDecorator<TQuery, TResult>`](group-05-cqrs-pipeline.md#validatingquerydecoratortquery-tresult), [`CachingQueryDecorator<TQuery, TResult>`](group-05-cqrs-pipeline.md#cachingquerydecoratortquery-tresult), [`LoggingQueryDecorator<TQuery, TResult>`](group-05-cqrs-pipeline.md#loggingquerydecoratortquery-tresult), [`AuthorizationQueryDecorator<TQuery, TResult>`](group-05-cqrs-pipeline.md#authorizationquerydecoratortquery-tresult), [`FeatureGateQueryDecorator<TQuery, TResult>`](group-05-cqrs-pipeline.md#featuregatequerydecoratortquery-tresult); the optional [`ProfilingCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#profilingcommanddecoratortcommand-tresult) and [`ProfilingQueryDecorator<TQuery, TResult>`](group-05-cqrs-pipeline.md#profilingquerydecoratortquery-tresult); the scanned contract families [`IDomainEventHandler<in TDomainEvent>`](group-04-events-outbox.md#idomaineventhandlerin-tdomainevent), [`IIntegrationEventHandler<in TIntegrationEvent>`](group-04-events-outbox.md#iintegrationeventhandlerin-tintegrationevent), [`IEntityDTOMapper<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#ientitydtomappertentity-tentitydto-tidentifiertype), [`IEntityDTOProjector<TEntity, TEntityDTO, TIdentifierType>`](group-05-cqrs-pipeline.md#ientitydtoprojectortentity-tentitydto-tidentifiertype), [`IEntityRequestMapper<TEntity, TCreateRequest, TIdentifierType>`](group-12-api-hosting-mapping.md#ientityrequestmappertentity-tcreaterequest-tidentifiertype), [`IEntityUpdateApplier<TEntity, TUpdateRequest, TIdentifierType>`](group-05-cqrs-pipeline.md#ientityupdateappliertentity-tupdaterequest-tidentifiertype), [`IEntityUpdateCommandApplier<TEntity, TUpdateRequest, TIdentifierType, in TCommand>`](group-05-cqrs-pipeline.md#ientityupdatecommandappliertentity-tupdaterequest-tidentifiertype-in-tcommand), [`IEntityScopeProvider<TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#ientityscopeprovidertentity-tidentifiertype); the generic write-side handlers [`CreateEntityHandler<TCreateRequest, TEntity, TIdentifierType, TEntityDTO>`](group-05-cqrs-pipeline.md#createentityhandlertcreaterequest-tentity-tidentifiertype-tentitydto), [`UpdateEntityHandler<TEntity, TEntityDTO, TIdentifierType, TUpdateRequest>`](group-05-cqrs-pipeline.md#updateentityhandlertentity-tentitydto-tidentifiertype-tupdaterequest), [`UpdateEntityCommandHandler<TCommand, TEntity, TEntityDTO, TIdentifierType, TUpdateRequest>`](group-05-cqrs-pipeline.md#updateentitycommandhandlertcommand-tentity-tentitydto-tidentifiertype-tupdaterequest) and [`DeleteEntityHandler<TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#deleteentityhandlertentity-tidentifiertype) over [`UpdateEntityCommand<TEntity, TUpdateRequest, TIdentifierType>`](group-05-cqrs-pipeline.md#updateentitycommandtentity-tupdaterequest-tidentifiertype); the request-validator bridge [`CommandRequestValidator<TCommand, TRequest>`](group-06-validation.md#commandrequestvalidatortcommand-trequest) over [`ICommandWithRequest<out TRequest>`](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest); the upcaster contract [`IEventUpcaster`](group-05-cqrs-pipeline.md#ieventupcaster); the export contributor contract [`IUserDataExportSection`](#iuserdataexportsection); the process-manager scheduler [`IProcessTimeoutScheduler`](group-04-events-outbox.md#iprocesstimeoutscheduler); the webhook fan-out [`WebhookFanOutHandler<TEvent>`](group-04-events-outbox.md#webhookfanouthandlertevent); the builder [`MmcaApplicationPipelineBuilder`](#mmcaapplicationpipelinebuilder); and the private markers [`DecoratorPipelineSeal`](#decoratorpipelineseal) and [`QueryCachingOptIn`](#querycachingoptin). Externals: **FluentValidation** (`AddValidatorsFromAssemblyContaining`, `AddValidatorsFromAssembly`, `IValidator<>`), `Microsoft.Extensions.DependencyInjection.Extensions` (`TryAdd*`, `TryAddEnumerable`), `Microsoft.Extensions.Options` (`IValidateOptions<>`, `ValidateOnStart`), `System.Reflection`.

- **Concept introduced, the CQRS decorator pipeline wiring order.** `[Rubric §6, CQRS and Event-Driven]` assesses whether cross-cutting handler concerns are applied uniformly; `[Rubric §2, Design Patterns]` covers the Decorator pattern itself (the individual decorators are taught in [group-05](group-05-cqrs-pipeline.md)). Decoration uses the framework's own `TryDecorateWith` helper, not a third-party container extension, and each decoration wraps the registration as it stands, so the *last* one applied is the *outermost* at runtime. `AddApplicationDecorators` (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`) hides that inversion: it writes each pipeline as a list **in execution order, outermost first**, and the private `DecorateInExecutionOrder` walks the list backwards, applying the innermost decorator first. The command list is ViewAs, FeatureGate, Authorization, Logging, Caching (opt-in), Validating, Timeout, Transactional, which is the nesting its own XML doc draws:

  ```
  ViewAsCommandDecorator                   (outermost, short-circuits with Forbidden for a view-as caller)
    -> FeatureGateCommandDecorator         (short-circuits if the feature flag is off)
      -> AuthorizationCommandDecorator     (short-circuits with Forbidden if IRequiresPermission)
        -> LoggingCommandDecorator         (captures the duration of everything inside it)
          -> CachingCommandDecorator       (invalidates cache after the transaction ends, never on a failure result)
            -> ValidatingCommandDecorator  (short-circuits with Result.Failure on validation errors)
              -> TimeoutCommandDecorator   (applies the command's own budget if IHasTimeout)
                -> TransactionalCommandDecorator (DB transaction if ITransactional)
                  -> ConcreteHandler       (the actual business logic)
  ```

  The Caching layer is present only when the host called `AddQueryCaching()` (see [`QueryCachingOptIn`](#querycachingoptin)): `AddApplicationDecorators` reads the opt-in once and otherwise spreads `Type.EmptyTypes` into that slot, leaving every other position unchanged. Queries get a chain of up to six with no view-as guard, FeatureGate, Authorization, Logging, Caching (opt-in), Validating, Timeout, handler. The ordering is not arbitrary, and the doc's design rationale gives a reason per position: the view-as guard is outermost on commands so a caller holding a read-only view-as token is refused every command before any other work ([ADR-137](https://ivanball.github.io/docs/adr/137-read-only-view-as-support-access.html)); feature gating is outermost on queries and directly inside the view-as guard on commands, so a disabled feature costs nothing *and* answers identically for every caller rather than leaking which permission guards it; authorization sits directly inside it and outside caching, so a denied request neither reads nor populates the cache; logging measures only enabled executions; validation sits outside the transaction on the command side so a malformed command never opens one, but *inside* caching on the query side, because a cached entry can only exist because that query already passed validation once; cache invalidation sits outside validation so a failure result (a validation rejection included) leaves the cache intact, while an exception still evicts before it is rethrown, because the write may have committed before the throw (implemented at `MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/CachingCommandDecorator.cs`); and the timeout budget sits inside validation and outside the transaction so it covers the database work that actually hangs and cancels the transaction rather than leaving it open, while on the query side it is innermost so a cache hit never starts a budget. `[Rubric §11, Security]` is why the two authorization decorators are registered unconditionally with a `TryAddSingleton<IPermissionRegistry, UnconfiguredPermissionRegistry>()` fallback paired with the identical `TryAddSingleton<IPermissionCatalog, UnconfiguredPermissionRegistry>()` fallback added immediately after it so an administration surface mounted on a host with no permission model renders an empty catalog list rather than failing to activate: the pipeline cannot activate without a registry at all, so a host with no permission model still resolves every handler while a host that declared its grants (`AddAuthorizationPolicies` / `AddPermissions`) keeps its own registry and its own catalog. The order itself is the decision recorded in [ADR-014](https://ivanball.github.io/docs/adr/014-cqrs-decorator-pipeline.html).

- **Concept introduced, the ordering rule as an enforced invariant.** This file is the one place where register-order versus execute-order inversion has to be held in mind, and it is also where the framework stops relying on a reader holding it. `AddApplicationDecorators()` ends by sealing the collection with [`DecoratorPipelineSeal`](#decoratorpipelineseal), the scanning, CRUD and pipeline entry points on the collection open with `ThrowIfPipelineSealed` (so does `AddQueryCaching`, whose flag would otherwise be read too late), and `AddMmcaApplicationPipeline(configure)` packages the whole sequence so the decorators are last by construction. The webhook delivery handler takes the other route to the same guarantee: `AddWebhookDelivery()` is an extension on `MmcaApplicationPipelineBuilder` rather than on the collection (`DependencyInjection.Webhooks.cs`), so it can only run inside the pipeline callback, ahead of the decorators, and its `DeliverWebhookInternalCommandHandler` registration is wrapped like any other. `[Rubric §15, Best Practices & Code Quality]` and `[Rubric §14, Testability]`: `VerifyDecoratorPipeline()` is the fitness hook that proves the result, and it works on descriptor **shape** alone, never building a provider, so a test does not have to register a double for every decorator dependency.

- **Concept introduced, `ScanModuleApplicationServices`, the convention scanner.** `[Rubric §5, Vertical Slice]` (one call wires a whole module's slice types) and `[Rubric §14, Testability]` (handler registration is reproducible in a test host with the same one call). Both overloads live in `DependencyInjection.ModuleScanning.cs`. The marker overload (constrained `where TAssemblyMarker : class`) just resolves `typeof(TAssemblyMarker).Assembly` and forwards to the `Assembly` overload (null-guarded), which runs **ten `AddAssignableTypes` passes** (the framework's own scanner in `ServiceCollectionDecoration`, `MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`) over that single assembly, each with a deliberate lifetime and [`ScanRegistration`](#scanregistration) shape: domain event handlers (`IDomainEventHandler<>`, **singleton**, `ImplementedInterfaces`, because they create their own scopes), integration event handlers (`IIntegrationEventHandler<>`, **singleton**), DTO mappers (`IEntityDTOMapper<,,>`, **scoped**, `SelfWithInterfaces`), the opt-in DTO projectors (`IEntityDTOProjector<,,>`, **scoped**, so an entity that has one gets server-side projection on its list reads and one that has none keeps materialize-then-map), request mappers (`IEntityRequestMapper<,,>`, **scoped**), update appliers (`IEntityUpdateApplier<,,>`, **scoped**), command-aware appliers (`IEntityUpdateCommandApplier<,,,>`, **scoped**), command handlers (`ICommandHandler<,>`, **scoped**), query handlers (`IQueryHandler<,>`, **scoped**) and row scope providers (`IEntityScopeProvider<,>`, **scoped**, because a provider that is declared and never registered would scope nothing, silently), followed by `AddValidatorsFromAssembly`. After the passes, a reflection loop finds every type in the assembly implementing `ICommandWithRequest<TRequest>`, constructs `CommandRequestValidator<TCommand, TRequest>` and `IValidator<TCommand>` with `MakeGenericType`, and `TryAddTransient`s the pair, so a command that embeds its own request DTO gets a bridging validator for free. `TryAdd` is load-bearing here: an explicit `IValidator<TCommand>` picked up by the earlier `AddValidatorsFromAssembly` pass always wins.

- **Concept introduced, generic write-side registration.** `[Rubric §15, Best Practices & Code Quality]`: all four write-side members live in `DependencyInjection.Crud.cs`, beside the opt-in restore registration `AddEntityRestore<TEntity, TEntityDTO, TIdentifierType>()`. `AddEntityCrud<TEntity, TEntityDTO, TIdentifierType, TCreateRequest, TUpdateRequest>()` replaces the three hand-written handler classes a straightforward CRUD aggregate would otherwise need, registering `CreateEntityHandler`, `UpdateEntityHandler` and `DeleteEntityHandler` closed over the aggregate's own types plus the update command's validator bridge. Two details in its doc are the teaching points. First, the registrations are **closed generics, not open**, because decoration wraps closed service types: an open `ICommandHandler<,>` registration would resolve completely undecorated, which `VerifyDecoratorPipeline()` reports as a failure. Second, everything is `TryAdd`, so an aggregate that outgrows one verb registers its own handler for that verb before this call and keeps the generic pair for the other two. `AddEntityUpdateVerb<..., TApplier>()` registers one verb of the update path discriminated by its applier type, and `AddEntityUpdate<TCommand, ...>()` does the same for a derived command that carries state beside the request. All three route their validator wiring through `AddCommandRequestValidator<TCommand, TRequest>()` (the single `TryAddTransient`), the explicit form of what the scan's reflection bridge does for commands it can see. [ADR-099](https://ivanball.github.io/docs/adr/099-generic-write-side-entity-commands.html) is the decision record.

- **Concept introduced, the accumulating contributor registration.** `[Rubric §30, Compliance, Privacy and Data Governance]` assesses whether data-subject obligations are met by design: both members live in `DependencyInjection.Extensibility.cs`. `AddUserDataExportSection<TSection>()` is how each module contributes the slice of a person's data it owns to one export document ([ADR-076](https://ivanball.github.io/docs/adr/076-data-subject-export.html)). The mechanism is two lines, `TryAddScoped<TSection>()` then `TryAddEnumerable(ServiceDescriptor.Scoped<IUserDataExportSection, TSection>())`, and both halves matter. `TryAddEnumerable` de-duplicates by *implementation type*, so registering the same section twice adds it once while two different sections both survive, which a plain `AddScoped` would not guarantee. **Scoped**, not singleton, so a section runs inside the request's unit of work and may take scoped dependencies such as `IUnitOfWork` or a gRPC client. Registration order is the order the sections appear in the export document. `AddEventUpcaster<TSource, TTarget, TUpcaster>()` uses the identical idiom one lifetime up: `TryAddEnumerable(ServiceDescriptor.Singleton<IEventUpcaster, TUpcaster>())`, singleton because upcasters are pure functions over an event instance, with `TSource` and `TTarget` named explicitly so the compiler checks the shape at the registration site ([ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html)). `AddWebhookEvent<TEvent>(eventType)` (`DependencyInjection.Webhooks.cs`) applies the same `TryAddEnumerable` idiom to the singleton `WebhookFanOutHandler<TEvent>`, after validating the type name and refusing a name already used for another type or a type already published under another name; registering the same pair twice returns early. [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html) is the decision record for webhooks.

- **Walkthrough**
  - `AddApplication()`: four `TryAddSingleton` calls, `IDomainEventDispatcher`, `IEventUpcasterRegistry` (registered unconditionally because with no upcasters it is an empty registry whose operations are the identity, so both delivery paths can depend on it without a null check), `INavigationMetadataProvider` and `IEntityQueryPipeline`; an open-generic scoped `INavigationPopulator<>` defaulting to the no-op `NullNavigationPopulator<>`, so a module registers a closed populator only for an entity with a cross-data-source navigation and the container prefers that closed registration, while the host-start check [`NavigationPopulatorStartupValidator`](group-07-persistence-ef-core.md#navigationpopulatorstartupvalidator) fails when a cross-source navigation is left on this default; a scoped `ISoftDeletedUserMarkerWriter` registered through a factory, because a Development host validates type registrations at build and only a factory defers the writer's dependencies, so a host that issues no tokens still starts; a scoped `UserAdministrationRules`; `AddValidatorsFromAssemblyContaining<ClassReference>()` to register the framework's own validators, which a module-level scan would never reach because it only scans the module's own assembly; the scoped `AuthenticationValidators` bundle every `AuthenticationServiceBase` subclass takes, a type registration rather than a factory so the container keeps choosing between the bundle's two constructors (the longer one only when `AddTwoFactorAuthentication` registered an `ITwoFactorAuthenticator`); a scoped `IEntityCacheInvalidator` for tenant-scoped cache eviction from code outside the command pipeline, such as consumers and jobs; and the handler for the erasure's durable push-installation cleanup, `DeleteUserPushInstallationsInternalCommand`, registered here, ahead of the decorators, so a host that schedules it needs no registration of its own and the processor finds a decorated handler for the row.
  - `AddApplicationDecorators()`: guard, permission-registry fallback plus the parallel permission-catalog fallback, the query-caching opt-in read, two `DecorateInExecutionOrder` calls (seven or eight command decorators, five or six query decorators, depending on the opt-in), seal.
  - `AddQueryCaching()`: guarded, registers the [`QueryCachingOptIn`](#querycachingoptin) instance. Off by default; must run before the decorators, either before `AddMmcaApplicationPipeline(...)` or inside its callback.
  - `ScanModuleApplicationServices<TAssemblyMarker>()` (`DependencyInjection.ModuleScanning.cs`, constrained `where TAssemblyMarker : class`) and `ScanModuleApplicationServices(Assembly)` (null-guarded): the ten-pass scanner plus the validator pass and the request-validator loop.
  - `AddEntityCrud` / `AddEntityUpdateVerb` / `AddEntityUpdate` / `AddCommandRequestValidator`: the generic write side; `AddEntityRestore` is its opt-in restore companion, guarded the same way.
  - `AddUserDataExportSection<TSection>()` (`DependencyInjection.Extensibility.cs`, constrained `where TSection : class, IUserDataExportSection`) and `AddEventUpcaster<TSource, TTarget, TUpcaster>()`: the two accumulating registrations. The export handler itself needs no registration here: apps subclass [`ExportUserDataHandlerBase<TUser, TQuery>`](#exportuserdatahandlerbasetuser-tquery) in their own Application assembly and the scanner picks the subclass up as an `IQueryHandler` like any other.
  - `AddProcessManagers()` (`DependencyInjection.ProcessManagers.cs`): `TryAddScoped<IProcessTimeoutScheduler, ProcessTimeoutScheduler>()` plus `TryAddSingleton(TimeProvider.System)` for a host that registered no clock. It registers no handler, so it carries no seal guard and may be called inside or outside the pipeline; `AddApplication()` registers none of it.
  - `AddWebhookEvent<TEvent>(eventType)` (`DependencyInjection.Webhooks.cs`): one catalog entry, the singleton fan-out handler and the `WebhookEventCatalog`. `AddWebhookDelivery()` (on the builder): the scoped delivery handler, `WebhookSettings` options with `ValidateOnStart` and an `IValidateOptions<WebhookSettings>` startup check that fails, naming `AddWebhooks(configuration)`, when the host registered no subscription store, plus its own `TryAddSingleton<WebhookEventCatalog>()`.
  - `AddApplicationProfiling()` (`DependencyInjection.Profiling.cs`): optional, applies `ProfilingCommandDecorator<,>` and `ProfilingQueryDecorator<,>` on top with `TryDecorateWith`, for use with `ApplicationSettings.UseMiniProfiler`. It deliberately carries no seal guard, so it can be applied after the pipeline is closed.
  - `AddMmcaApplicationPipeline(configure)`: guard, `AddApplication()`, invoke the callback with a new [`MmcaApplicationPipelineBuilder`](#mmcaapplicationpipelinebuilder), return `AddApplicationDecorators()`. The `configure` callback may be null for a host with no modules.
  - `VerifyDecoratorPipeline()`: checks the seal first, then walks the collection keeping the **last** non-keyed generic descriptor per `ICommandHandler<,>` / `IQueryHandler<,>` service type (last-registration-wins is the container's own rule), and reports every surviving entry whose `ImplementationFactory` is null. The doc explains why that test is sound: decoration rewrites a decorated registration into a factory over a private keyed copy of the original, so an implementation type (or instance) still sitting on the effective registration is proof nothing wrapped it; an open-generic handler registration can never be wrapped, because the container has no open-generic factories, so it is reported too.

- **Why it's built this way**: `[Rubric §3, Clean Architecture]`: registration lives in a static, `partial` `DependencyInjection` class at the composition root, so domain and Application types never reference the container. The `TryAdd*` registrations let a consuming app replace a framework service simply by registering its own implementation first; the assembly scans append instead of checking, so for a type a scan finds the last registration wins. Each file carries its own `extension(...)` block, the C# extension-member syntax the framework uses for its public DI surface ([ADR-106](https://ivanball.github.io/docs/adr/106-extension-members-as-public-di-surface.html), and [primer §4](00-primer.md#4-c-build-and-code-style-conventions) for the syntax itself); the webhook file uses the same syntax to extend the builder rather than the collection.

- **Where it's used**: by every consuming host. ADC and Store services compose through `AddMmcaServiceHost` (for example `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`, `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`), which calls `AddMmcaApplicationPipeline` with the host's pipeline callback (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`) and adds `AddApplicationProfiling()` only when `ApplicationSettings.UseMiniProfiler` is true. MMCA.Helpdesk calls `AddMmcaApplicationPipeline` directly, with module discovery in a `Register` step (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`). `ScanModuleApplicationServices<ClassReference>()` is called from the composition root of each module that scans (see [`ClassReference`](#classreference) for the call sites and the two modules that do not). Store's Sales module calls `AddProcessManagers()` (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/DependencyInjection.cs`), and MMCA.Helpdesk is the host that uses the webhook pair: its Tickets module calls `AddWebhookEvent` and its pipeline calls `AddWebhookDelivery()`. `AddUserDataExportSection<TSection>()` is called by the framework's own Infrastructure root for [`RefreshSessionUserDataExportSection`](#refreshsessionuserdataexportsection) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), by ADC's Identity module for its three cross-module sections (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/DependencyInjection.cs`) and by Store's `IdentityModule` for its two (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/IdentityModule.cs`). `VerifyDecoratorPipeline()` is called by the architecture and composition tests (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`, `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/DecoratorPipelineOrderTests.cs`, `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/ApplicationPipelineCompositionTests.cs`, `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Webhooks/AddWebhookDeliveryTests.cs`, `MMCA.Common/Tests/Hosting/MMCA.Common.ServiceHost.Tests/ServiceHostBuilderExtensionsTests.cs`).

- **Caveats / not-in-source**: several other classes named `DependencyInjection` exist across the framework and the apps (Infrastructure, API, Grpc, UI, Notifications, and one per layer in most modules) with the same name but different namespaces and methods. This section covers only the **MMCA.Common.Application root** and its seven partial files; the others are documented in their own groups.

### IModuleSeeder
> MMCA.Common.Application · `MMCA.Common.Application.Modules` · `MMCA.Common/Source/Core/MMCA.Common.Application/Modules/IModuleSeeder.cs` · Level 0 · interface

- **What it is**: the Application-layer contract for seeding a module's initial data at startup. `ModuleName` declares ownership and `SeedAsync` receives an `IServiceProvider` so the seeder can resolve whatever it needs. Implementations are auto-discovered by [`ModuleLoader`](#moduleloader) and run, in module-dependency order, after every module has registered.

- **Depends on**: BCL only (`Task`, `IServiceProvider`, `CancellationToken`).

- **Concept introduced, seeding at the right layer.** `[Rubric §3, Clean Architecture]` assesses whether each concern lives in the layer that owns it. The contract names no persistence type, so it can sit in the Application layer. Its implementations live in each module's API project, and the code that writes the rows lives in a subclass of the Infrastructure-layer abstract [`DbSeeder`](group-07-persistence-ef-core.md#dbseeder) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/DbSeeder.cs`), which the module's `IModuleSeeder` calls; both ADC seeders construct theirs over `IUnitOfWork` (`ConferenceModuleSeeder.cs`, `IdentityModuleSeeder.cs`). The `IServiceProvider` parameter is needed because the loader creates the seeder through its parameterless constructor before the container exists and then keeps it: passing the provider at call time (rather than injecting a concrete scoped dependency) is what lets the caller control scoping. `[Rubric §7, Microservices Readiness]`: seeding is a **separate** contract from [`IModule`](#imodule), so a module that needs no reference data implements nothing extra, and an extracted service seeds only its own module.

- **Walkthrough**: `string ModuleName { get; }` must match the corresponding [`IModule.Name`](#imodule) so the loader can correlate a seeder to its module and keep it in topological position; `Task SeedAsync(IServiceProvider serviceProvider, CancellationToken cancellationToken)` is the single work method, and the XML doc states it is called only for enabled modules.

- **Where it's used**: discovered by [`ModuleLoader`](#moduleloader) into a case-insensitive dictionary keyed by `ModuleName` and kept only when the matching module is enabled. The actual invocation happens at host startup: [`DatabaseInitializationExtensions`](group-12-api-hosting-mapping.md#databaseinitializationextensions) calls `moduleLoader.SeedAllAsync(scope.ServiceProvider, cancellationToken)` after schema initialization and tenant-database initialization (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs`). Seeding deliberately runs on the default scope only, not once per tenant, and the comment above the call gives the reason: no module declares which seeders apply per tenant, and running one twice against a shared database is worse than not running it per tenant at all. The implementations are one per seeded module (ADC's Engagement and Notification modules ship no seeder, nor does Helpdesk's Tickets module): `ConferenceModuleSeeder` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/ConferenceModuleSeeder.cs`) and `IdentityModuleSeeder` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/IdentityModuleSeeder.cs`) in ADC; `CatalogModuleSeeder` (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/CatalogModuleSeeder.cs`), `SalesModuleSeeder` (`.../Sales/MMCA.Store.Sales.API/SalesModuleSeeder.cs`) and `IdentityModuleSeeder` (`.../Identity/MMCA.Store.Identity.API/IdentityModuleSeeder.cs`) in Store; and one `IdentityModuleSeeder` in Helpdesk, which creates the first administrator (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.API/Seeding/IdentityModuleSeeder.cs`).

---

### InternalCommandDeadLetter
> MMCA.Common.Application · `MMCA.Common.Application.InternalCommands` · `MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandAdministration.cs` · Level 0 · record (sealed)

- **What it is**: the read-model row [`IInternalCommandAdministration`](#iinternalcommandadministration)`.ListDeadLettersAsync` hands back for one dead-lettered internal-command row (attempts exhausted, or a type, payload or handler the processor could not resolve) that will never run again without an explicit requeue.

- **Depends on**: BCL types only (`Guid`, `string`, `DateTime`, the nullable `string?` and `DateTime?`). Nothing first-party, which is why it sits at Level 0 despite being the return shape of a Level 3 interface.

- **Concept introduced, a narrow read projection over an operational queue.** `[Rubric §13, Observability and Operability]` assesses whether an operator gets exactly what a triage screen needs: `DataSource` names which relational source the row lives in, `CommandType` and `ScheduledOn`/`CreatedOn` say what was supposed to run and when, `Attempts` and `LastError` say why it stopped, and `DeadLetteredOn` says when it was abandoned. `[Rubric §3, Clean Architecture]`: declaring the record in Application, the same layer as [`IInternalCommandAdministration`](#iinternalcommandadministration), keeps the administration contract free of an Infrastructure/EF dependency.

- **Walkthrough**: eight positional parameters on a `sealed record`: `Id` (`Guid`), `DataSource` (`string`), `CommandType` (`string`), `ScheduledOn` (`DateTime`), `CreatedOn` (`DateTime`), `Attempts` (`int`), `LastError` (`string?`, nullable like its column, though the processor's one dead-letter path, `InternalCommandProcessor.DeadLetterAsync`, always writes it), `DeadLetteredOn` (`DateTime?`, never null on a listed row, since the listing filters on it).

- **Why it's built this way**: the row is flattened for an operator view, and the command payload is deliberately left out: the record's doc says it can carry personal data ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)) and that nothing an operator decides about a requeue depends on reading it.

- **Where it's used**: the element type of `Task<Result<IReadOnlyList<InternalCommandDeadLetter>>>` returned by [`IInternalCommandAdministration.ListDeadLettersAsync`](#iinternalcommandadministration), implemented by `InternalCommandAdministration` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Administration/InternalCommandAdministration.cs`).

- **Caveats / not-in-source**: no shipped UI or API endpoint renders this type in this workspace; it is consumed only by the administration implementation and by tests (Common's own and the cross-service `CrossServiceTestBase` of both ADC and Store, which asserts that no command was dead-lettered).

---

### InternalCommandDeadLetterNotice
> MMCA.Common.Application · `MMCA.Common.Application.InternalCommands` · `MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/InternalCommandDeadLetterNotice.cs` · Level 0 · record (sealed)

- **What it is**: the small message an [`IInternalCommandDeadLetterHandler<in TCommand>`](#iinternalcommanddeadletterhandlerin-tcommand) receives alongside the abandoned command: which row was dead-lettered, why, with what error, and after how many attempts.

- **Depends on**: BCL only (`Guid`, `string`, `int`), which is why it sits at Level 0.

- **Concept introduced, a callback payload that mirrors the operator signal.** `[Rubric §13, Observability and Operability]` assesses whether the code that reacts to a failure sees the same facts the operator sees. `Reason` carries the machine-readable value the dead-letter counter is tagged with, and the processor passes the very `reason` string it adds to `InternalCommandMetrics.DeadLetterCounter` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs`), so a callback's log line and the metric agree. `[Rubric §3, Clean Architecture]`: declaring it in Application, beside the handler contract, keeps a feature's callback free of any reference to the Infrastructure row type `InternalCommandMessage`.

- **Walkthrough**: four positional parameters on a `sealed record`: `CommandId` (`Guid`, the dead-lettered row's id); `Reason` (`string`, `attempts_exhausted` or `handler_missing` per the doc); `Error` (`string`, the failure recorded on the row, truncated to the column width); `Attempts` (`int`, the attempts made including the final one). The processor builds it as `new InternalCommandDeadLetterNotice(row.Id, reason, truncated ?? message, attempts)`, where `attempts` is the row's count plus the failing attempt.

- **Why it's built this way**: the two reasons the doc names are exactly the dead-letter paths that still hold a typed command: the processor hands its command over on the `handler_missing` and `attempts_exhausted` paths, while a row dead-lettered as `payload_invalid` or `type_unresolvable` yields no command even when `TryDeserialize` tries again, so no callback and no notice is produced for it.

- **Where it's used**: constructed only in `InternalCommandProcessor.DeadLetterAsync` and passed through [`InternalCommandDispatcher`](group-07-persistence-ef-core.md#internalcommanddispatcher)`.NotifyDeadLetterAsync` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandDispatcher.cs`) to each registered handler. The one shipped consumer is [`DeliverPushNotificationPageDeadLetterHandler`](group-10-notifications.md#deliverpushnotificationpagedeadletterhandler), which logs `notice.Reason` and `notice.Attempts` when it marks a notification failed (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageDeadLetterHandler.cs`). Covered by `InternalCommandDeadLetterCallbackTests` (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/InternalCommands/Processing/InternalCommandDeadLetterCallbackTests.cs`).

- **Caveats / not-in-source**: `Reason` is a plain `string`, not an enum, so the two documented values are a convention a callback compares against by literal; nothing in the type rejects another value.

---

### InternalCommandNameAttribute
> MMCA.Common.Application · `MMCA.Common.Application.InternalCommands` · `MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/InternalCommandNameAttribute.cs` · Level 0 · class (sealed)

- **What it is**: an attribute that gives an [`IInternalCommand`](#iinternalcommand) implementation a stable, explicit serialization identity, stored in place of its CLR type name so the command can be renamed or moved without breaking rows already persisted.

- **Depends on**: `System.Attribute` only.

- **Concept introduced, a stable wire identity decoupled from the CLR type name.** `[Rubric §29, Reliability and Resilience]`: a durable job queue persists a command's type identity alongside its serialized payload, and a CLR type name is not a safe long-term identity, a rename or a namespace move changes it and orphans every already-scheduled row. `InternalCommandNameAttribute` breaks that coupling: the constructor validates and stores an explicit `Name` (`Validated` helper) that a resolver looks up independently of the type's runtime name.

- **Walkthrough**: `public sealed class InternalCommandNameAttribute(string name) : Attribute`, a primary-constructor attribute with one member, `public string Name { get; } = Validated(name);`. `Validated` calls `ArgumentException.ThrowIfNullOrWhiteSpace(name)` before returning it, so a blank identity throws when the attribute is first constructed, which is when reflection reads it (`InternalCommandNameResolver.GetDeclaredName`, reached when the command is first scheduled), rather than silently landing in storage where it could never be resolved back to a type.

- **Why it's built this way**: rejecting an empty name at construction, rather than storing it and failing later at lookup, stops the bad name before any row carries it (the compiler does not check it) and keeps `InternalCommandNameResolver` free of a blank-name branch.

- **Where it's used**: read by `InternalCommandNameResolver` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandNameResolver.cs`) to translate between a command's declared name and its CLR type, and reached through that resolver by `InternalCommandMessage` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandMessage.cs`) both when persisting a scheduled row and when resolving a stored one. The [`IInternalCommand`](#iinternalcommand) doc asks for it on any command whose type name may move; the interface itself does not enforce that at compile time. One opt-in fitness base enforces it for a subset: in a repo that subclasses it (Store does), every concrete process timeout command must declare the attribute (`ProcessTimeoutConventionTestsBase`, `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/ProcessManagers/ProcessTimeoutConventionTestsBase.cs`).

- **Caveats / not-in-source**: nothing in the `IInternalCommand` interface contract requires this attribute; a command with no `InternalCommandNameAttribute` is stored under its assembly-qualified CLR name, the fallback the attribute's own doc states.

---

### Scope
> MMCA.Common.Application · `MMCA.Common.Application.InternalCommands` · `MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/InternalCommandExecution.cs` · Level 0 · class (private, sealed, nested)

- **What it is**: the disposable handle [`InternalCommandExecution`](#internalcommandexecution)`.Begin()` returns. Disposing it puts the ambient "running a scheduled internal command" flag back to the value it held before the scope opened.

- **Depends on**: `System.IDisposable` and the enclosing class's private `AsyncLocal<bool> Active` field. Nothing else, which is why it sits at Level 0.

- **Concept**: the restore-on-dispose scope, taught under [`InternalCommandExecution`](#internalcommandexecution). This type is only the "restore" half.

- **Walkthrough**: a primary-constructor class, `private sealed class Scope(bool previous) : IDisposable`, whose single member `Dispose()` assigns the captured `previous` back to `Active.Value`. It holds no other state, so exactly two instances are ever needed, and the enclosing class creates both once as static fields: `OutermostScope = new Scope(previous: false)` and `NestedScope = new Scope(previous: true)`.

- **Why it's built this way**: because the only thing a handle has to remember is one boolean, the two possible handles are preallocated and shared, so opening a scope around every internal-command dispatch allocates no handle. Disposing a shared instance is safe because `Dispose()` writes a constant rather than releasing a resource, and a second `Dispose()` writes the same value again.

- **Where it's used**: only as the return value of `InternalCommandExecution.Begin()`. It is `private`, so no caller can name or construct it. The production caller of `Begin()` is `InternalCommandProcessor`, around each dispatch (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs`).

---

### IModule
> MMCA.Common.Application · `MMCA.Common.Application.Modules` · `MMCA.Common/Source/Core/MMCA.Common.Application/Modules/IModule.cs` · Level 1 · interface

- **What it is**: the contract every pluggable module implements: a `Name`, an optional `Dependencies` list, a `RequiresDependencies` flag, and a `Register` method that wires the module's services. A module switched off registers nothing at all; the contract carries no member for that case.

- **Depends on**: [`ApplicationSettings`](#applicationsettings) (Level 0, passed into `Register`); externally `Microsoft.Extensions.DependencyInjection` (`IServiceCollection`) and `Microsoft.Extensions.Configuration` (`IConfigurationBuilder`).

- **Concept introduced, the module system as a single composition contract.** `[Rubric §5, Vertical Slice]` assesses whether features cluster into cohesive, self-contained boundaries: a module (Conference, Engagement, Identity, Notification, Catalog, Sales, Tickets) is the top-level cohesion unit, and it registers its own services (handlers, mappers, validators, query services, module infrastructure and, in ADC and Store, permission grants) through one `Register` call. Two things it normally does not register: its EF configurations, which the framework finds through [`IEntityConfigurationAssemblyProvider`](group-07-persistence-ef-core.md#ientityconfigurationassemblyprovider) (the Notification module is the exception: its configurations live in the framework's own Infrastructure assembly, which the scan skips, so it adds that assembly itself), and its repositories, which handlers obtain from [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork). `[Rubric §7, Microservices Readiness]` assesses independent deployability: modules declare dependencies by *name* (string), so [`ModuleLoader`](#moduleloader) can compute a safe startup order with no compile-time reference between modules. When a dependency is disabled and `RequiresDependencies` is left at its `false` default, the module still starts, and any contract of the disabled dependency that it resolves must be registered by the host, for example a remote client; with `RequiresDependencies` true, registration throws unless the dependency is declared remote in the module's `RemoteDependencies` setting. [`EngagementModule`](group-22-engagement-module.md#engagementmodule) is the strict case: it declares `Conference` as a dependency with `RequiresDependencies` true, and its extracted service lists `Conference` under `RemoteDependencies` in `appsettings.json`. The Conference service shows a host registration on its own: `ConferenceModule` declares no dependency, and the host names only that module and satisfies Engagement's [`IBookmarkCountService`](group-22-engagement-module.md#ibookmarkcountservice) with a gRPC adapter registered by `AddEngagementBookmarkCountClient` (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`).

- **Walkthrough**: four members, two of them with **default interface implementations**, so a minimal module supplies only `Name` and `Register`. `string Name { get; }` (required); `IReadOnlyList<string> Dependencies => []` (default empty); `bool RequiresDependencies => false` (default tolerant); `void Register(IServiceCollection, IConfigurationBuilder, ApplicationSettings)` (required). Note that `Register` takes an `IConfigurationBuilder`, not a built `IConfiguration`, so a module can add its own configuration sources before its services bind them. The loader itself adds none: it hands the host's configuration builder to each `Register` unchanged.

- **Why it's built this way**: [ADR-059](https://ivanball.github.io/docs/adr/059-module-contract-and-composition.html) is the decision record for this contract, and [ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html) is the topology it enables ("each service is the monolith with one module enabled"). Making `IModule` the single composition boundary means extraction is a deployment concern rather than a rewrite, and default interface members keep the common case ceremony-free while leaving the extraction hooks available.

- **Where it's used**: implemented by every module's API project, for example [`ConferenceModule`](group-20-conference-api-grpc.md#conferencemodule) (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/ConferenceModule.cs`), [`EngagementModule`](group-22-engagement-module.md#engagementmodule) (`.../Engagement/MMCA.ADC.Engagement.API/EngagementModule.cs`), [`IdentityModule`](group-24-identity-module.md#identitymodule) (`.../Identity/MMCA.ADC.Identity.API/IdentityModule.cs`), [`NotificationModule`](group-10-notifications.md#notificationmodule) (`.../Notification/MMCA.ADC.Notification.API/NotificationModule.cs`), Store's `CatalogModule` / `SalesModule` / `IdentityModule`, and Helpdesk's `TicketsModule` (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.API/TicketsModule.cs`) and `IdentityModule` (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.API/IdentityModule.cs`). Discovered, sorted, and invoked by [`ModuleLoader`](#moduleloader); the name is additionally pinned as a fitness rule by `ModuleConformanceTestsBase`, because renaming it silently disables the module's configuration and drops it from other modules' dependency graphs (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/ModuleConformanceTestsBase.cs`).

---

### InternalCommandExecution
> MMCA.Common.Application · `MMCA.Common.Application.InternalCommands` · `MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/InternalCommandExecution.cs` · Level 1 · class (static)

- **What it is**: an ambient marker that answers one question for code deep inside a handler: "is this flow executing a scheduled internal command right now?" The internal-command processor turns it on around each dispatch, and a handler that one command type serves on two paths reads it to tell the durable path from an inline one.

- **Depends on**: its nested handle [`Scope`](#scope) and `System.Threading.AsyncLocal<bool>` (BCL). The marker exists for [`IInternalCommand`](#iinternalcommand) work scheduled through [`IInternalCommandScheduler`](#iinternalcommandscheduler), but it references neither.

- **Concept introduced, an ambient execution-path flag over `AsyncLocal<T>`.** `AsyncLocal<T>` stores a value in the `ExecutionContext`, so it flows into every `await` continuation and child task started from the flow that set it, and a change made inside an async method does not leak back out to the caller's context. The class doc names this as the same mechanism `QueryTagScope` uses. `[Rubric §29, Reliability and Resilience]` assesses whether failures are surfaced to the mechanism that can recover from them: the case this exists for is an anonymous HTTP endpoint that must answer the same whatever the address (anti-enumeration), while the same command, run from the durable queue, must report a transient failure so the row is retried instead of acknowledged. `[Rubric §2, Design Patterns]`: the alternative would be a second command type or a payload flag; an ambient context keeps one command and one handler and lets only the execution path differ. The doc also states the inheritance rule on purpose: a command dispatched inline from inside a running internal command inherits the marker, which is correct, because its failure fails the row that is running.

- **Walkthrough**
  - `Active`: the private `static readonly AsyncLocal<bool>`, `false` by default.
  - `IsActive`: reads `Active.Value`. It is `false` for a request, a background service, or a test that dispatches a handler directly.
  - `Begin()`: captures the current value, sets `Active.Value = true`, and returns the preallocated [`Scope`](#scope) that restores what it captured: `NestedScope` when the flag was already on, `OutermostScope` otherwise. Restoring the previous value rather than writing `false` is what lets nested scopes unwind correctly.

- **Why it's built this way**: the doc says the processor opens the scope and "nothing else should", so the flag means exactly one thing. Two shared handle instances mean a dispatch allocates no handle, though setting an `AsyncLocal` value can itself allocate a new execution context. [ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html) is the decision record for the durable queue the marker belongs to.

- **Where it's used**: opened by [`InternalCommandProcessor`](group-07-persistence-ef-core.md#internalcommandprocessor) with `using var execution = InternalCommandExecution.Begin();` immediately before it dispatches a row (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs`). Read by [`SendEmailConfirmationHandlerBase<TUser, TCommand>`](#sendemailconfirmationhandlerbasetuser-tcommand) to choose its path: with the flag set it runs the send, otherwise it only schedules the command and answers success unless the scheduling itself fails (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/EmailConfirmation/SendEmailConfirmationHandlerBase.cs`); [`ForgotPasswordHandlerBase<TUser, TCommand>`](#forgotpasswordhandlerbasetuser-tcommand) and [`SendSignInLinkHandlerBase<TUser, TCommand>`](#sendsigninlinkhandlerbasetuser-tcommand) read it the same way. On `SendEmailConfirmationHandlerBase`'s durable path a throttle refusal returns its failure and a send failure propagates with no catch, so the row is retried. Covered by `InternalCommandProcessorTests` and `EmailConfirmationHandlerBaseTests` (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/InternalCommands/Processing/InternalCommandProcessorTests.cs`, `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/EmailConfirmationHandlerBaseTests.cs`).

- **Caveats / not-in-source**: nothing enforces "only the processor calls `Begin()`": the method is `public`, and the restriction is a documented convention.

---

### ModuleLoader
> MMCA.Common.Application · `MMCA.Common.Application.Modules` · `MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs` · Level 2 · class (sealed, partial)

- **What it is**: the engine of the module system. It reflects over the assemblies the host names to find every [`IModule`](#imodule) and [`IModuleSeeder`](#imoduleseeder) implementation, sorts the modules into dependency order with **Kahn's topological sort**, registers each enabled module into the DI container, and skips each disabled module, recording only its name. A disabled module registers nothing: any contract of it that an enabled module resolves is the host's to register, for example a remote client.

- **Depends on**: [`IModule`](#imodule) (Level 1), [`IModuleSeeder`](#imoduleseeder) (Level 0), [`ApplicationSettings`](#applicationsettings) (Level 0), [`ModulesSettings`](#modulessettings) (Level 1). Externals: `IServiceCollection` / `IConfigurationBuilder`, `Microsoft.Extensions.Logging` (source-generated `[LoggerMessage]` methods, `NullLogger<T>`), `System.Diagnostics.Stopwatch`, `System.Reflection`.

- **Concept introduced, Kahn's topological sort for DI registration ordering.** `[Rubric §2, Design Patterns]` assesses use of the right algorithm for the problem: ordering items so each appears after everything it depends on is textbook topological sort, and `TopologicalSort` implements the BFS-based Kahn variant. `[Rubric §7, Microservices Readiness]`: the loader is what makes partial enablement (one module per service host) work at all. `[Rubric §15, Best Practices & Code Quality]`: modules name their dependencies as strings and the loader resolves and sorts them at startup, so adding a module means adding its assembly to the host's scan list, with no registration order to maintain. `[Rubric §13, Observability and Operability]`: eight `[LoggerMessage]` partial methods give structured diagnostics of which modules loaded, in what order, with which satisfied or unsatisfied dependencies, how long each `Register` took, which seeder names no discovered module (at `Warning`), and which assemblies failed to scan or loaded only partially (those two at `Error`).

- **Walkthrough**
  - **State**: three private lists, `_enabledModules`, `_seeders`, `_disabledModuleNames`, the first and third surfaced as the read-only `EnabledModules` and `DisabledModuleNames` properties. The loader holds no other state: a disabled module leaves only its name behind, and the loader keeps no copy of the settings it was given. `Logger` is an `init`-only `ILogger<ModuleLoader>` defaulting to `NullLogger<ModuleLoader>.Instance`, so the loader runs silently unless a host supplies one.
  - **`DiscoverAndRegister`** is the single entry point, and it takes the assemblies to scan as a **required** parameter. There is no ambient-scan overload, and the XML doc gives the reason: an AppDomain scan only sees assemblies already loaded, so a module assembly that is referenced but not yet touched by any code path would be silently absent from discovery. Its `configurationBuilder` parameter is the host's configuration, handed unchanged to each enabled module's `Register`: the loader adds no configuration source of its own, so a module reads the host's configuration. The documented exceptions are a required dependency that is disabled and not declared remote, two modules (or two seeders) sharing a name, compared case-insensitively, and a cycle in the modules' declared dependencies.
  - **Discovery**: flattens `moduleAssemblies` through `GetTypes()` inside a `try` with two catches, and neither aborts the whole scan. A `ReflectionTypeLoadException` (the shape a missing transitive reference produces) is caught first: it joins the non-null `LoaderExceptions` messages, logs `LogAssemblyPartiallyLoaded` at `Error`, and **keeps** every type that did load (`ex.Types.OfType<Type>()`), so one unloadable type does not make the assembly's other modules vanish. Any other exception logs `LogAssemblyScanFailed`, also at `Error` and with the exception attached, and skips that assembly; that deliberately broad catch carries a scoped `CA1031` suppression whose comment states the rule, one unloadable assembly must not stop module discovery. The code comment gives the reason for `Error` rather than `Warning`: a module that silently fails to register is an outage that looks like a configuration choice. It then instantiates every concrete, non-abstract, non-interface `IModule` via `Activator.CreateInstance` and indexes every `IModuleSeeder` by `ModuleName` through `IndexByName`.
  - **Name indexing**: the modules are indexed by `Name` the same way, because names match case-insensitively everywhere (settings, dependencies, seeders), so two modules whose names differ only by case are the same module to the loader. `IndexByName` builds an `OrdinalIgnoreCase` dictionary and, on a second item with a name already present, throws `InvalidOperationException` naming both types and their assemblies; its doc gives the reason: otherwise the loader would register one silently or fail with a bare duplicate-key error that names neither type. `WarnOnUnmatchedSeeders` then logs `LogSeederUnmatched` at `Warning` once per seeder whose `ModuleName` names no discovered module, since such a seeder can never run and after a module rename would silently drop that module's seeding; a seeder of a discovered but disabled module is skipped by design and not reported.
  - **Per-module loop**: for a module disabled per [`ModulesSettings.IsModuleEnabled`](#modulessettings), it logs `LogModuleDisabled`, records the name in `_disabledModuleNames`, and continues without touching the service collection. An enabled module runs `ValidateModuleDependencies` then `RegisterEnabledModule`, and if a seeder with a matching name exists it is appended to `_seeders`.
  - **`ValidateModuleDependencies`**: computes the module's disabled dependencies, subtracts those declared remote via [`ModulesSettings.IsDependencyRemote`](#modulessettings), and throws `InvalidOperationException` only if a genuinely unsatisfied dependency remains *and* `RequiresDependencies` is true; the message spells out the three remediations, enable the module, disable this one, or add the name to `Modules:{Name}:RemoteDependencies`. Otherwise it logs a warning per unsatisfied-but-tolerated dependency, whose message states that the host must register any of that dependency's contracts the module resolves, and an information line per remote-satisfied one. The code comment places the cross-process replacement (for example a typed gRPC client) on the host, after `DiscoverAndRegister` returns.
  - **`RegisterEnabledModule`**: logs the module and its dependency count, times the `module.Register` call with a `Stopwatch` and logs the elapsed milliseconds, then appends the module to `_enabledModules`.
  - **`SeedAllAsync`**: awaits each collected seeder's `SeedAsync` in registration (that is, topological) order, with `ConfigureAwait(false)`.
  - **`TopologicalSort`**: builds `modulesByName`, `inDegree`, and a reverse-adjacency `dependents` map, all `OrdinalIgnoreCase`; while building the graph it **ignores dependencies on modules that were not discovered**, leaving those to `ValidateModuleDependencies`. That check reads only the `Modules` settings, so a dependency that configuration enables but whose assembly the host did not name passes it without a message. It seeds a `Queue<string>` with the zero-in-degree modules and drains it, decrementing each dependent's in-degree and enqueuing at zero. If fewer modules were emitted than exist, the remainder form a cycle or depend on one, and it throws `InvalidOperationException` naming them.

- **Why it's built this way**: convention over configuration. Discovery plus sort means no manual ordering, and the host's only list is the assemblies to scan, which is the decision recorded in [ADR-059](https://ivanball.github.io/docs/adr/059-module-contract-and-composition.html). A disabled module is represented by **absence**: the loader registers nothing on its behalf, so whatever an enabled module still needs from it is an explicit host registration (typically a remote client) rather than a silent in-process stand-in. Making the assembly list an explicit parameter rather than an ambient scan trades one line at the host for deterministic discovery.

- **Where it's used**: constructed by [`ModuleHostExtensions.AddModuleHost`](group-12-api-hosting-mapping.md#modulehostextensions), which attaches a logger when the host supplies one and registers the loader as a singleton (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/ModuleHostExtensions.cs`), then hands it back on a [`ModuleHostContext`](group-12-api-hosting-mapping.md#modulehostcontext) whose `RegisterModules` step is the actual `DiscoverAndRegister` call; that step then fails start-up when modules were discovered and every one of them is disabled, reading the loader's `EnabledModules` and `DisabledModuleNames` (`ModuleHostContext.cs`). Every ADC and Store service registers that step inside its application pipeline, for example ADC Conference (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`) and Store Catalog (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`, inside the `ConfigurePipeline` callback). The MMCA.Helpdesk monolith takes the same path: it calls `AddModuleHost` with a console logger, naming `typeof(TicketsModule).Assembly` and `typeof(IdentityModule).Assembly` as the assemblies to scan (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`), and registers `moduleHost.RegisterModules` in its pipeline. Seeding runs later, from [`DatabaseInitializationExtensions`](group-12-api-hosting-mapping.md#databaseinitializationextensions).

- **Caveats / not-in-source**: nothing in the loader checks, after the container is built, that a dependency declared in `RemoteDependencies` was actually re-wired by the host. `ValidateModuleDependencies` trusts the declaration, so a forgotten typed gRPC client surfaces as a DI resolution failure, since the loader registered nothing in its place. In Development the default host validates type registrations when the container is built, so the failure stops startup; in any other environment it waits for the first request that resolves the dependency.

---

### IInternalCommand
> MMCA.Common.Application · `MMCA.Common.Application.InternalCommands` · `MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommand.cs` · Level 3 · interface

- **What it is**: the marker contract for a unit of deferred work in the internal-command durable job queue: a command that can be scheduled to run later, in-process, by [`IInternalCommandScheduler`](#iinternalcommandscheduler) instead of executing immediately on the caller's own request.

- **Depends on**: `ICommand<Result>` ([group-05](group-05-cqrs-pipeline.md#icommandtresult)), so an `IInternalCommand` is, by construction, also an ordinary CQRS command that resolves an `ICommandHandler<TCommand, Result>` and runs through the same decorator pipeline as any other command.

- **Concept introduced, deferred execution without leaving the CQRS pipeline.** `[Rubric §29, Reliability and Resilience]` assesses whether background work survives a process restart: an `IInternalCommand` scheduled through `IInternalCommandScheduler.ScheduleAsync` is durable, a row in the `InternalCommands` table, not an in-memory timer, so a host crash between scheduling and execution loses nothing. `[Rubric §6, CQRS and Event-Driven]`: because the interface only narrows `ICommand<Result>`, the framework does not need a second handler abstraction or a second decorator pipeline for deferred work; `InternalCommandDispatcher`, called by the processor, resolves `ICommandHandler<TCommand, Result>` from the container and invokes it exactly as the synchronous path does, so the view-as guard, feature gating, authorization, validation, timeout and transaction all still apply.

- **Walkthrough**: a single-line marker, `public interface IInternalCommand : ICommand<Result>;`, with no members of its own. The result type is fixed to plain `Result` (no payload): a deferred command runs with nobody waiting synchronously for a return value, so there is nothing to hand a caller. What the type's own doc does call deliberate is the absence of a second handler contract, so every decorator applies to a deferred execution exactly as it does to an inline one.

- **Why it's built this way**: narrowing rather than introducing a parallel handler contract keeps a command implementer's mental model single: "is this command run now or later" is a scheduling decision, not a different kind of command.

- **Where it's used**: the type of the `command` parameter on every [`IInternalCommandScheduler`](#iinternalcommandscheduler) method, and the constraint on `InternalCommandDispatcher`'s resolution of `ICommandHandler<TCommand, Result>` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandDispatcher.cs`). Implemented across both ADC and Store wherever a command is meant to run deferred, for example `SendEmailConfirmationCommand` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/SendEmailConfirmation/SendEmailConfirmationCommand.cs`).

- **Caveats / not-in-source**: the interface itself does not require an [`InternalCommandNameAttribute`](#internalcommandnameattribute); whether an implementation needs one is a detail of `InternalCommandNameResolver`, not of this contract.

---

### IInternalCommandAdministration
> MMCA.Common.Application · `MMCA.Common.Application.InternalCommands` · `MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandAdministration.cs` · Level 3 · interface

- **What it is**: the operator-facing contract over the internal-command queue: count what is pending, list what has dead-lettered, requeue dead letters, and purge completed rows on demand rather than waiting for the retention sweep.

- **Depends on**: [`InternalCommandDeadLetter`](#internalcommanddeadletter) (Level 0, the element type of `ListDeadLettersAsync`'s result); BCL (`Guid`, `TimeSpan`, `IReadOnlyCollection<Guid>`); the framework's `Result<T>` return convention.

- **Concept introduced, an administration surface as its own contract, separate from the scheduler.** `[Rubric §13, Observability and Operability]` assesses whether an operational queue is inspectable and correctable without a direct database console: every method here answers a question an on-call engineer actually asks ("how much is backed up", "what died and why", "put it back", "clean up what finished"). `[Rubric §1, SOLID]` (ISP): this is a **separate** interface from [`IInternalCommandScheduler`](#iinternalcommandscheduler) rather than a wider one, so a host that only ever schedules work never has to satisfy or fake the administration methods, and an administration UI depends on exactly the surface it needs.

- **Walkthrough**: four methods, all `Task<Result<T>>` and all taking an optional `dataSource` filter (`null` means every source this host owns). An unknown source name is a failure, and so is a database that cannot be reached (`InternalCommands.DataSourceUnavailable`, naming the source). Sources are visited in order and the call stops at the first unreachable one; rows already requeued or purged on an earlier source stay so.
  - `CountPendingAsync(string? dataSource, CancellationToken)`: counts rows not yet processed and not dead-lettered, including rows whose scheduled instant is still in the future, because that is backlog the host has already accepted.
  - `ListDeadLettersAsync(string? dataSource, int skip, int take, CancellationToken)`: a paged, oldest-first list of [`InternalCommandDeadLetter`](#internalcommanddeadletter) rows. A row is dead-lettered either because its attempts were exhausted or because the processor could not resolve its type, payload or handler; either way it never completed. `skip` is bounded to 0 through 10,000 and a larger offset is a validation failure, because each source returns up to `skip + take` rows for the in-memory merge; the implementation enforces it with `MaxSkip = 10_000` and an `InternalCommands.InvalidSkip` validation error (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Administration/InternalCommandAdministration.cs`). The implementation also refuses a `take` outside 1 to 500.
  - `RequeueAsync(string? dataSource, IReadOnlyCollection<Guid>? ids, CancellationToken)`: resets attempts to zero and clears the dead-letter stamp and claim lease so the next poll cycle picks the row back up, deliberately **keeping** `LastError` (the doc's own reasoning: the failure reason is the first thing anyone asks after a requeue) and leaving the scheduled instant untouched so a requeued row is immediately due. `ids` null or empty requeues every dead letter in the selected scope.
  - `PurgeProcessedAsync(string? dataSource, TimeSpan olderThan, CancellationToken)`: deletes completed rows older than the threshold; pending and dead-lettered rows are never touched by this call, only rows carrying a completion stamp. `TimeSpan.Zero` purges every completed row.

- **Why it's built this way**: every method takes an explicit `dataSource` filter rather than assuming one database, consistent with the framework's database-per-module model, so an administration surface mounted on a multi-source host can scope an operation to one source or run it across all of them with the same call.

- **Where it's used**: implemented by [`InternalCommandAdministration`](group-07-persistence-ef-core.md#internalcommandadministration) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Administration/InternalCommandAdministration.cs`) and registered with `TryAddScoped` in `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`. Its `RequeueAsync` is the operation [`IInternalCommandDeadLetterHandler<in TCommand>`](#iinternalcommanddeadletterhandlerin-tcommand) documents as not undoing what a dead-letter callback recorded. ADC's and Store's integration tests resolve it to inspect the queue (`MMCA.ADC/Tests/Integration/MMCA.ADC.CrossService.IntegrationTests/Infrastructure/CrossServiceTestBase.cs`, `MMCA.ADC/Tests/Integration/MMCA.ADC.Identity.IntegrationTests/Auth/EmailConfirmationFlowTests.cs`, `MMCA.Store/Tests/Integration/MMCA.Store.CrossService.IntegrationTests/Infrastructure/CrossServiceTestBase.cs`).

- **Caveats / not-in-source**: no shipped ADC or Store admin page in this workspace calls this interface; outside the Infrastructure implementation its only callers are tests (Common's own and the ADC and Store integration tests above).

---

### IDeleteBlobInternalCommand
> MMCA.Common.Application · `MMCA.Common.Application.InternalCommands` · `MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IDeleteBlobInternalCommand.cs` · Level 4 · interface

- **What it is**: a narrow marker interface for the one recurring shape of deferred blob cleanup: an [`IInternalCommand`](#iinternalcommand) whose only payload is the name of the blob to delete.

- **Depends on**: [`IInternalCommand`](#iinternalcommand) (Level 3), so any implementation is also schedulable through [`IInternalCommandScheduler`](#iinternalcommandscheduler) and runs through the ordinary CQRS decorator pipeline like any other internal command.

- **Concept introduced, a shared contract for a recurring deferred-cleanup shape.** `[Rubric §1, SOLID]` (ISP): rather than each caller inventing its own "delete this blob later" command shape, the interface pins the one property every such command needs, `string BlobName { get; }`, and leaves the storage container to the [`IFileStorageService`](group-07-persistence-ef-core.md#ifilestorageservice) the handler holds and the retry policy to the queue's own settings. `[Rubric §29, Reliability and Resilience]`: naming the shape lets [`DeleteBlobInternalCommandHandlerBase<TCommand>`](#deleteblobinternalcommandhandlerbasetcommand) be written once and reused by every blob-owning feature instead of duplicating the delete-then-tolerate-not-found logic per caller.

- **Walkthrough**: a single-member interface, `public interface IDeleteBlobInternalCommand : IInternalCommand`, narrowing `IInternalCommand` with one `string BlobName { get; }` property that names the blob to delete.

- **Why it's built this way**: keeping the interface to one property is what lets the generic handler base below be written against `TCommand : IDeleteBlobInternalCommand` with nothing else to assume about the concrete command.

- **Where it's used**: implemented by `DeleteSessionAssetBlobInternalCommand` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/SessionAssets/UseCases/DeleteSessionAssetBlob/DeleteSessionAssetBlobInternalCommand.cs`) and `DeleteAvatarBlobInternalCommand` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/DeleteAvatarBlob/DeleteAvatarBlobInternalCommand.cs`), each paired with a handler that derives from [`DeleteBlobInternalCommandHandlerBase<TCommand>`](#deleteblobinternalcommandhandlerbasetcommand).

- **Caveats / not-in-source**: the interface makes no statement about which storage container or account the blob lives in; that is resolved entirely inside whichever [`IFileStorageService`](group-07-persistence-ef-core.md#ifilestorageservice) implementation the handler was constructed with.

---

### IInternalCommandDeadLetterHandler<in TCommand>
> MMCA.Common.Application · `MMCA.Common.Application.InternalCommands` · `MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandDeadLetterHandler.cs` · Level 4 · interface (generic, contravariant)

- **What it is**: an optional callback the internal-command processor runs after it dead-letters a command of type `TCommand`, so the feature that scheduled the command can record that its work was abandoned (for example, mark the aggregate it was driving as failed) instead of leaving that aggregate waiting forever.

- **Depends on**: [`IInternalCommand`](#iinternalcommand) (Level 3, the `TCommand` constraint) and [`InternalCommandDeadLetterNotice`](#internalcommanddeadletternotice) (Level 0, the second `HandleAsync` argument). BCL `Task` and `CancellationToken`.

- **Concept introduced, a compensating callback on terminal failure.** `[Rubric §29, Reliability and Resilience]` assesses whether a retrying queue leaves the system in a known state once it gives up: without a hook, an aggregate whose follow-up work dead-letters stays in its in-flight state with nobody told. The callback closes that gap, and the doc pins its semantics: it runs **once**, after the dead-letter stamp is written under this replica's claim, only for a row whose payload still deserializes as `TCommand`; it runs in a fresh DI scope with the scheduling user, tenant and correlation id restored, but **not** through the command pipeline and **not** in the dead-letter stamp's transaction. It is **best-effort**: an exception is logged and swallowed and never retried, so a callback must be idempotent and cheap and must not schedule more internal commands to make up for the abandoned one. `[Rubric §1, SOLID]` (OCP): a feature adds its compensation by registering one more implementation, and the processor needs no change.

- **Walkthrough**: one member, `Task HandleAsync(TCommand command, InternalCommandDeadLetterNotice notice, CancellationToken cancellationToken = default)`, where `command` is the abandoned command deserialized from its row and `notice` says why and after how many attempts; the token is cancelled on host shutdown. `TCommand` is declared `in` (contravariant), but the dispatcher resolves the handler service closed over the command's exact runtime type, so a handler is registered per concrete command type. Registration is `AddScoped<IInternalCommandDeadLetterHandler<MyCommand>, MyHandler>()`, and every registration for the command type runs; one that throws does not stop the others. Requeuing the row through [`IInternalCommandAdministration`](#iinternalcommandadministration)`.RequeueAsync` runs the command again and does **not** undo what the callback recorded: a command whose handler can finish the work after a requeue decides itself whether to restore the earlier state.

- **Why it's built this way**: the processor side matches the contract. `DeadLetterAsync` notifies only when the stamp succeeded and a typed command exists (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs`); `NotifyDeadLetterAsync` opens a new scope, restores the row's origin through [`AmbientOrigin`](#ambientorigin), and catches and logs any non-cancellation failure as `LogDeadLetterCallbackFailed` under a scoped `CA1031` suppression. [`InternalCommandDispatcher`](group-07-persistence-ef-core.md#internalcommanddispatcher) resolves `GetServices<IInternalCommandDeadLetterHandler<TCommand>>()` through a per-type cached generic delegate, runs each handler even when an earlier one throws, and rethrows the collected failures together as one `AggregateException` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandDispatcher.cs`), which the processor then logs. [ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html) is the decision record for the queue.

- **Where it's used**: the one shipped implementation is [`DeliverPushNotificationPageDeadLetterHandler`](group-10-notifications.md#deliverpushnotificationpagedeadletterhandler) (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageDeadLetterHandler.cs`), which marks a [`PushNotification`](group-10-notifications.md#pushnotification) failed when one of its delivery pages is dead-lettered, skipping a deleted or already failed notification so it stays idempotent. It is registered with `TryAddEnumerable` for [`DeliverPushNotificationPageInternalCommand`](group-10-notifications.md#deliverpushnotificationpageinternalcommand) (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`). Covered by `InternalCommandDeadLetterCallbackTests` (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/InternalCommands/Processing/InternalCommandDeadLetterCallbackTests.cs`) and `NotificationDependencyInjectionTests`.

- **Caveats / not-in-source**: a row dead-lettered because its type or payload cannot be read gets no callback at all, so a feature cannot rely on this hook alone to observe every abandoned command of its type; the dead-letter metric and [`IInternalCommandAdministration`](#iinternalcommandadministration)`.ListDeadLettersAsync` still see those rows.

---

### IInternalCommandScheduler
> MMCA.Common.Application · `MMCA.Common.Application.InternalCommands` · `MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandScheduler.cs` · Level 4 · interface

- **What it is**: the write side of the internal-command queue: schedule an [`IInternalCommand`](#iinternalcommand) to run at a future instant or after a delay, instead of running it inline on the current request. A caller may also name the entity the command belongs with, so the row lands in that entity's database.

- **Depends on**: [`IInternalCommand`](#iinternalcommand) (Level 3, the type every scheduled payload must implement) and, through its return doc, [`IInternalCommandAdministration`](#iinternalcommandadministration) (the scheduled id is the handle the administration surface operates on). BCL (`DateTimeOffset?`, `TimeSpan`).

- **Concept introduced, transaction-aware durable scheduling.** `[Rubric §29, Reliability and Resilience]`: scheduling a command is not fire-and-forget the way an in-memory `Task.Delay` would be, it is a database write that must be atomic with whatever aggregate change triggered it. The XML remarks on `ScheduleAsync` state the rule explicitly: with a transaction active on the target data source the row is only enrolled, and the caller's next save writes it; when no save follows (a command scheduled after the handler's last save), the transactional pipeline saves it just before the commit, so it still commits with the aggregate change. That pipeline refuses to commit any *other* change left unsaved, so a handler cannot lean on it to save its own work (both rules live in `FlushEnrolledCommandsBeforeCommitAsync` of [`TransactionRunner`](group-07-persistence-ef-core.md#transactionrunner), which the transactional decorator reaches through the unit of work). With no transaction active the row is saved immediately, which flushes anything else pending on that context exactly as the unit of work's own save would. `[Rubric §6, CQRS and Event-Driven]`: scheduling inside an `ITransactional` command, or right after the caller's own save, is how a scheduled command and the state change that caused it commit or roll back together.

- **Concept introduced, owner-routed scheduling.** `[Rubric §8, Data Architecture]` assesses whether a write lands in the store that owns it. `ScheduleAsync` writes to the one source the `InternalCommands` settings name. In a host that keeps a database per module in one process, that source is not always the database the caller's change commits to, so the row would need a second commit, and a stop between the two keeps the change without its deferred command. `ScheduleForAsync<TOwner>` removes that gap: [`InternalCommandScheduler`](group-07-persistence-ef-core.md#internalcommandscheduler) asks [`FrameworkTableTargets`](group-07-persistence-ef-core.md#frameworktabletargets) for the source that owns `TOwner` and enrolls the row there. An owner no data source registers is a failure (`InternalCommands.UnknownOwner`), never a fallback to the configured source. [ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html) records the decision.

- **Walkthrough**: four methods, two owner-less and two owner-routed, all returning `Task<Result<Guid>>` where the `Guid` is the scheduled row's id, the same id `IInternalCommandAdministration` later operates on.
  - `ScheduleAsync(IInternalCommand command, DateTimeOffset? runAt = null, CancellationToken cancellationToken = default)`: `runAt` is the earliest instant the command may run, converted to UTC; `null` or already-past means "as soon as the processor next polls". The processor never runs a row before this instant but makes no promise about how quickly after it a busy queue gets there.
  - `ScheduleAsync(IInternalCommand command, TimeSpan delay, CancellationToken cancellationToken = default)`: schedules after `delay` has elapsed; a delay of zero or less also means "as soon as possible". It delegates to the `runAt` overload, so its failures and throws are the same.
  - The `runAt` overload's return doc draws the line between a failure and a throw: it returns a failure only when the command is null or System.Text.Json rejects the payload type as unsupported. A reference cycle in the payload and a save that fails to write the row both **throw** rather than returning a failure.
  - `ScheduleForAsync<TOwner>(IInternalCommand command, DateTimeOffset? runAt, CancellationToken cancellationToken)` and `ScheduleForAsync<TOwner>(IInternalCommand command, TimeSpan delay, CancellationToken cancellationToken)` (constrained `where TOwner : class`): the same two timings with an owner. No parameter is optional. Both are default interface methods that ignore the owner and call the matching owner-less overload, so an existing implementation such as a hand-written test double keeps compiling; the framework's scheduler overrides both.
  - The `command` parameter docs of both `ScheduleAsync` overloads require a payload that round-trips through JSON **and holds no reference cycle**. A cycle, in practice an entity graph placed on the payload, throws a `JsonException` instead of returning a failure, because the doc classes it as a modelling error rather than a runtime condition. The instruction is to carry identifiers, not entities.
  - Both `ScheduleAsync` overloads carry a `SuppressMessage` for analyzer rule `RS0026` (multiple public overloads with optional parameters), justified as a grandfathered public overload released after the v1.152 public-API baseline: changing either signature now would be a breaking change.

- **Why it's built this way**: two timings rather than one nullable-`DateTimeOffset` parameter give the common "run in N minutes" case a `TimeSpan` call site without the caller doing `DateTimeOffset.UtcNow.Add(...)` arithmetic itself, while the absolute-instant overload covers "run at this specific time". The owner is a type argument rather than a source name, so the caller states which entity the work belongs with and never which database holds it.

- **Where it's used**: called wherever a host wants to defer a command, for example ADC's `AuthController` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/AuthController.cs`), `DeleteUserHandler`, `RemoveUserAvatarHandler`, `SetUserAvatarHandler`, `SendSignInLinkHandler`, `SendEmailConfirmationHandler`, `ForgotPasswordHandler` (all under `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/`), Identity's `AuthenticationService` and `TicketHolderInvitedHandler` (under `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/`), Engagement's `StartTicketRosterImportHandler` and `ExpireTicketRosterImportHandler` (under `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Tickets/UseCases/`), and Conference's `DeleteEventHandler`, `DeleteSessionAssetHandler`, `UploadSessionAssetHandler`, `DeleteSessionHandler` (under `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/`). ADC's `SessionSelectionController` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs`) also takes it. Store uses it for its order emails and shipping labels (for example `OrderPaidHandler` and `PlacedOrderFinalizer` under `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/`), for the variant-changed publish of Catalog's `AddVariantHandler` and for its account emails, and the framework itself for the three account-email handler bases, push delivery pages, push-installation cleanup, process timeouts and webhook deliveries. No application calls `ScheduleForAsync<TOwner>` directly: ADC and Store run one host per service. Store reaches it for the order payment deadline through [`IProcessTimeoutScheduler`](group-04-events-outbox.md#iprocesstimeoutscheduler)`.ArmForAsync`. The opt-in fitness base `OwnerRoutedMessagingTestsBase` requires module code to name an owner (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Messaging/OwnerRoutedMessagingTestsBase.cs`); MMCA.Helpdesk, which keeps a database per module in one host, subclasses it. Implemented by `InternalCommandScheduler` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandScheduler.cs`) and registered with `TryAddScoped` in `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`. Referenced by several ADRs, among them [ADR-024](https://ivanball.github.io/docs/adr/024-push-notifications.html), [ADR-054](https://ivanball.github.io/docs/adr/054-saga-compensation-and-reconciliation.html), [ADR-086](https://ivanball.github.io/docs/adr/086-process-manager-deferred.html), [ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html) (the decision record for the internal-command queue itself) and [ADR-121](https://ivanball.github.io/docs/adr/121-ephemeral-in-process-work-queue.html).

- **Caveats / not-in-source**: in a host with a database per module, the owner-less overload compiles and runs but writes to the configured source, so the guarantee holds only when the caller names the owner. The doc's transaction-aware persistence rule is likewise stated in the interface's own XML remarks, not enforced by a compile-time type; a caller that intends transactional enrollment but is not actually inside an `ITransactional` command silently gets the immediate-save behavior instead.

---

### DeleteBlobInternalCommandHandlerBase<TCommand>
> MMCA.Common.Application · `MMCA.Common.Application.InternalCommands` · `MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/DeleteBlobInternalCommandHandlerBase.cs` · Level 5 · class (abstract, partial)

- **What it is**: the reusable handler body for any [`IDeleteBlobInternalCommand`](#ideleteblobinternalcommand): delete the named blob, treat "already gone" as success rather than failure, and log every outcome distinctly.

- **Depends on**: [`IDeleteBlobInternalCommand`](#ideleteblobinternalcommand) (Level 4, the `TCommand` constraint), [`ICommandHandler<TCommand, Result>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult) (the contract it implements), [`IFileStorageService`](group-07-persistence-ef-core.md#ifilestorageservice) (constructor dependency, `DeleteAsync`) and [`ErrorType`](group-01-result-error-handling.md#errortype) (`NotFound`, tested against the failure result). Externally, `Microsoft.Extensions.Logging` for its three source-generated `[LoggerMessage]` methods.

- **Concept introduced, a base class that turns "not found" into a non-failure.** `[Rubric §29, Reliability and Resilience]` assesses whether a retryable job queue treats an already-completed side effect as success rather than as a reason to retry forever: a blob deleted by an earlier, since-crashed attempt (or removed out of band) must not keep the internal command retrying until it dead-letters. `HandleAsync` checks `result.Errors.Any(e => e.Type == ErrorType.NotFound)` and returns `Result.Success()` in that case instead of propagating the storage failure. `[Rubric §15, Best Practices & Code Quality]`: the class is `abstract partial`, generic over `TCommand`, and provides one override point, `protected virtual string BlobKind => "Blob";`, so a concrete handler needs only a class declaration and, optionally, a friendlier log label; `DeleteSessionAssetBlobInternalCommandHandler` and `DeleteAvatarBlobInternalCommandHandler` both derive from it with no logic of their own beyond a `BlobKind` override.

- **Walkthrough**: a primary-constructor class taking `IFileStorageService fileStorage` and `ILogger logger`, constrained `where TCommand : IDeleteBlobInternalCommand`. `HandleAsync(TCommand command, CancellationToken cancellationToken = default)` null-guards the command, calls `fileStorage.DeleteAsync(command.BlobName, cancellationToken)`, and branches three ways: success logs `LogBlobDeleted` and returns the successful `result`; a `NotFound` error logs `LogBlobAlreadyGone` and returns `Result.Success()`; any other error logs `LogBlobDeleteFailed` with the first error's message (or `"Unknown error"` if the error list is empty) and returns the original failed `result`. The three `[LoggerMessage]` partial methods are `Information`, `Information`, and `Warning` respectively, each interpolating `BlobKind` and `BlobName` so the log line reads naturally for whichever concrete command is running.

- **Why it's built this way**: factoring the delete-then-tolerate-not-found logic into a shared abstract base means every blob-owning feature gets the same retry-safety guarantee without re-deriving it, and the single `BlobKind` override point is enough for each concrete handler to produce its own readable log lines without overriding `HandleAsync` itself.

- **Where it's used**: `DeleteSessionAssetBlobInternalCommandHandler` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/SessionAssets/UseCases/DeleteSessionAssetBlob/DeleteSessionAssetBlobInternalCommandHandler.cs`) and `DeleteAvatarBlobInternalCommandHandler` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/DeleteAvatarBlob/DeleteAvatarBlobInternalCommandHandler.cs`) both derive from `DeleteBlobInternalCommandHandlerBase<TCommand>` closed over their own command type.

- **Caveats / not-in-source**: the class does not itself register as an `ICommandHandler`; registration happens through the ordinary [`ScanModuleApplicationServices`](#dependencyinjection) scan picking up each concrete derived handler, not through anything specific to this base class.

---

### AccountProof
> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.EmailConfirmation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/EmailConfirmation/ConfirmEmailHandlerBase.cs` · Level 0 · enum (private, nested)

- **What it is**: the private enum nested inside [`ConfirmEmailHandlerBase<TUser, TCommand>`](#confirmemailhandlerbasetuser-tcommand) that records how the caller proved the account on a confirmation request that will complete. Four members: `NoPassword`, the account holds no password credential so the token is the whole proof; `SignedInAsAccount`; `CurrentPassword`; and `NewPassword`, the caller claimed the account with a new password.

- **Depends on**: nothing. It is declared inside its handler and is visible to nothing else.

- **Concept introduced**: none of its own; the "link proves the mailbox, not the account" rule it encodes is taught in [`ConfirmEmailHandlerBase<TUser, TCommand>`](#confirmemailhandlerbasetuser-tcommand). The enum is the hand-off between deciding and acting: the private `ProveAccountAsync` returns a `Result<AccountProof>` and changes nothing but the lockout counter, and `CompleteAsync` takes the proof as a parameter and branches on it twice.

- **Walkthrough**: each member maps to one branch of `ProveAccountAsync`: `NoPassword` when `TUser` is not an `IAuthUser` or `PasswordCredential.IsStored` is false; `SignedInAsAccount` when the request principal's user id equals the account's; `CurrentPassword` when the supplied current password verifies; `NewPassword` when a new password is supplied and `TUser` implements `IPasswordChangeableUser`. In `CompleteAsync`, `NewPassword` routes to the account claim instead of a plain `user.ConfirmEmail()`, and `CurrentPassword` or `NewPassword` clears the failed-attempt counter after the save. The value is also the `{Proof}` placeholder of the `EmailConfirmedWithProof` success log, so the audit line names which proof completed the confirmation.

- **Why it's built this way**: every method that produces or branches on it is `private` (the public `HandleAsync` only passes it from `ProveAccountAsync` to `CompleteAsync`), so the proof decision is not part of the base class's extension surface: a subclass can neither see the enum nor override how an account is proved.

- **Where it's used**: only inside `ConfirmEmailHandlerBase.cs`. Each member is exercised by `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/UseCases/EmailConfirmation/ConfirmEmailAccountProofTests.cs`.

---

### IUserScopedRequest
> MMCA.Common.Application · `MMCA.Common.Application.Users` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/IUserScopedRequest.cs` · Level 0 · interface

- **What it is**: a one-member shape interface saying "this command or query targets a single user account". It exposes exactly `UserIdentifierType UserId { get; }` and nothing else.

- **Depends on**: the solution-wide identifier alias `UserIdentifierType` (the convention recorded in [ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html)). Nothing else, first-party or external; the file has no `using` directives at all.

- **Concept introduced, shape interfaces instead of shared request records.** `[Rubric §1, SOLID]` assesses interface segregation and dependency inversion together, and this is the smallest possible instance of both: the shared Users use-case bases need one fact about the incoming message (which account it addresses), so that fact, and only that fact, becomes the contract. The XML doc states the motivation directly: each app keeps its own command or query record, with its own [`ICacheInvalidating`](group-05-cqrs-pipeline.md#icacheinvalidating) choice and its own docs, and simply adds this interface. `[Rubric §15, Best Practices & Code Quality]`: hoisting the *behavior* into a base class while leaving the *record* app-side is what let ADC and Store share the handlers without either app losing a per-app pipeline decision.

- **Walkthrough**: a single interface with a single get-only property. There is no base interface and no default member, so implementing it is free for a `record` that already has a `UserId` positional parameter.

- **Where it's used**: extended by [`IUserOwnedRequest`](#iuserownedrequest) and [`IUserScopedCommand<out TRequest>`](#iuserscopedcommandout-trequest), both Level 1 in this chapter. Implemented directly by the one shared query record in the framework, [`GetUserPreferencesQuery`](#getuserpreferencesquery) (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/GetPreferences/GetUserPreferencesQuery.cs`), which is the only class or record in MMCA.Common's source that implements it, and app-side by Store's `BeginTwoFactorEnrollmentCommand` (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/TwoFactor/BeginTwoFactorEnrollmentCommand.cs`). It is also the constraint on `BeginTwoFactorEnrollmentHandlerBase` (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/TwoFactor/BeginTwoFactorEnrollmentHandlerBase.cs`) and on the begin-enrollment command of `TwoFactorControllerBase` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/TwoFactor/TwoFactorControllerBase.cs`), and the query cache keys a query implementing it per target user unless the query also implements `ISharedQueryCache` (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/UserCacheKey.cs`).

---

### ApplicationSettings
> MMCA.Common.Application · `MMCA.Common.Application.Settings` · `MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ApplicationSettings.cs` · Level 0 · class (sealed)

- **What it is**: the framework's global settings object, bound from the `"ApplicationSettings"` configuration section, with four knobs: `UseMiniProfiler` (MiniProfiler tracing), `MaxPageSize` (the ceiling the API applies to a paged list query), `MaxExportRows` (the ceiling on a single CSV export) and `DatabaseInitStrategy` (`"Migrate"` or `"None"`).

- **Depends on**: nothing first-party. `System.ComponentModel.DataAnnotations` for one `[Range]` attribute, and the options binder at the composition root. That purity is why it sits at Level 0 despite being reachable from nearly every layer.

- **Concept introduced, options-pattern settings classes.** `[Rubric §17, DevOps & Deployment]` assesses whether configuration is centralised and typed rather than read as magic-string keys scattered through the codebase. The framework's settings classes follow one three-part shape, and this is the simplest exemplar of it: a static `SectionName` naming the configuration section (here a `public static readonly string`; many others declare a `public const string`, for example `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/EmailConfirmation/EmailConfirmationSettings.cs`) so no registration site spells the section out, `init`-only properties so the object is immutable once the binder has filled it, and defaults declared inline beside the property. Consumers take `IOptions<ApplicationSettings>` from the container or receive the bound instance as an argument; nothing injects `IConfiguration` to read these values. `[Rubric §8, Data Architecture]` shows up in the last knob: `"Migrate"`, the default, applies pending EF Core migrations at startup in every environment, production included, and is multi-replica safe because replicas serialize on EF's migrations lock under a raised command timeout; `"None"` is the posture for a deployment that applies migrations out of band, and it validates and **fails startup** when the schema is behind rather than migrating it. `[Rubric §12, Performance and Scalability]` is why the two ceiling knobs exist at all: both bound how many rows one caller can make a single request return.

- **Walkthrough**: `SectionName = "ApplicationSettings"`. `UseMiniProfiler` takes the implicit `false` default. `MaxPageSize = 500`. `MaxExportRows = 100_000` is the one property carrying a validation attribute, `[Range(1, 10_000_000)]`, and its remarks explain both the number and the attribute's limits: 100,000 rows is roughly a 10 to 25 MB file for a typical grid DTO, large enough that no real operational export hits the cap and small enough that one caller cannot pin a request thread to a full-table scan; the `[Range]` is honored only by hosts that opt into `ValidateDataAnnotations` on the options binding, so the export endpoint independently falls back to its own default when a host configures a non-positive value. The two ceilings compose rather than duplicate: the export endpoint page-loops the query service at `MaxPageSize` per page, so `MaxExportRows` bounds the whole file and not one page. `DatabaseInitStrategy = "Migrate"`.

- **Why it's built this way**: `static SectionName` keeps registration DRY, and `init` immutability makes one bound instance safe to share across the process as a singleton `IOptions<T>` value and safe to hand to every module. Validating a bound value with an attribute rather than a hand-written guard keeps the ceiling declarative, while the endpoint-side fallback means a host that never opts into validation still cannot produce an unbounded export.

- **Where it's used**: bound and validated by [`ModuleHostExtensions.AddModuleHost`](group-12-api-hosting-mapping.md#modulehostextensions), which calls `AddOptions<ApplicationSettings>().Bind(...).ValidateDataAnnotations().ValidateOnStart()` and then reads the section a second time to get a plain instance, throwing when the section is absent (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/ModuleHostExtensions.cs`). That instance is carried on [`ModuleHostContext.ApplicationSettings`](group-12-api-hosting-mapping.md#modulehostcontext) and passed directly into every [`IModule.Register(services, configuration, applicationSettings)`](#imodule) call, so a module reads global settings without resolving anything. Each knob then has a distinct consumer: `MaxPageSize` is resolved per request by [`EntityControllerBase<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#entitycontrollerbasetentity-tentitydto-tidentifiertype) through `IOptions<ApplicationSettings>` with a `500` fallback when nothing is registered, then clamped to between 1 and `EntityQueryPipeline.MaxUnboundedResultLimit` (1,000), so a configured value above 1,000 acts as 1,000 (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`); `MaxExportRows` the same way, with `DefaultMaxExportRows = 100_000` used both when no settings exist and when a host configures a non-positive value ([ADR-078](https://ivanball.github.io/docs/adr/078-csv-export-endpoint.html)); `UseMiniProfiler` gates [`MiniProfilerExtensions`](group-12-api-hosting-mapping.md#miniprofilerextensions) (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/MiniProfilerExtensions.cs`) and the profiling repository wrappers in [`RepositoryFactory`](group-07-persistence-ef-core.md#repositoryfactory) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/Factory/RepositoryFactory.cs`), and the composed service host also reads it to add `AddApplicationProfiling()` (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`) and the profiling middleware step (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs`); `DatabaseInitStrategy` drives the startup switch in [`DatabaseInitializationExtensions`](group-12-api-hosting-mapping.md#databaseinitializationextensions) (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs`), where `"Migrate"` calls `MigrateAsync` and `"None"` throws when any source has pending migrations; an unknown value is refused up front by `EnsureKnownStrategy` with an exception naming the two valid ones.

---

### ModuleSettings
> MMCA.Common.Application · `MMCA.Common.Application.Settings` · `MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ModuleSettings.cs` · Level 0 · class (sealed)

- **What it is**: the per-module configuration entry bound from `Modules:{Name}` in `appsettings.json`. `Enabled` (default `true`) controls whether the module's service tree is registered; `RemoteDependencies` lists dependency module names that are satisfied by an *extracted remote service* rather than an in-process module.

- **Depends on**: BCL only (`List<string>` plus the options binder).

- **Concept introduced, the module-extraction boundary expressed as configuration.** `[Rubric §7, Microservices Readiness]` assesses whether a module can be lifted into its own service without rewriting application code. [ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html) is the *why*: when Catalog is extracted, the host sets `"Catalog": { "Enabled": false }`, and any module that still depends on it adds `"RemoteDependencies": [ "Catalog" ]`. [`ModuleLoader`](#moduleloader) then treats that dependency as satisfied: its dependency check filters the disabled dependencies down to those not declared remote and throws only for those, and only when the module sets `RequiresDependencies` (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`). A disabled module registers nothing (the loader logs it, records the name, and skips it), so the host wires the cross-process replacement itself after `ModuleLoader.DiscoverAndRegister` returns (for example a gRPC client adapter), and that adapter is the only registration of the contract type. The XML doc walks exactly this Catalog/Sales example, including the sample JSON. Extraction therefore becomes a configuration plus wiring change, not a code change.

- **Walkthrough**: `bool Enabled { get; init; } = true`, `init`-only so it cannot be mutated after binding. `List<string> RemoteDependencies { get; set; } = []`, and note this one is `set`, not `init`. No inline suppression is needed for the settable collection: `CA2227` ("collection properties should be read only") is switched off repo-wide in `MMCA.Common/.editorconfig`, whose comment gives the related reason that DTOs need setters.

- **Why it's built this way**: a plain POCO bound by the options pattern keeps the configuration model decoupled from the module infrastructure, and the `Enabled` flag lets a deployment switch off a whole module without deleting code.

- **Where it's used**: as the value type of [`ModulesSettings`](#modulessettings) (the `"Modules"` dictionary), read for every discovered [`IModule`](#imodule) by [`ModuleLoader`](#moduleloader) during composition, and enumerated directly by [`ModuleControllerFeatureProvider`](group-12-api-hosting-mapping.md#modulecontrollerfeatureprovider) when it filters out the controllers of disabled modules (`MMCA.Common/Source/Presentation/MMCA.Common.API/ModuleControllerFeatureProvider.cs`).

---

### QueryCachePipelineSettings
> MMCA.Common.Application · `MMCA.Common.Application.Settings` · `MMCA.Common/Source/Core/MMCA.Common.Application/Settings/QueryCachePipelineSettings.cs` · Level 0 · class (sealed)

- **What it is**: the Application layer's narrow view of the `Cache` configuration section, carrying exactly one knob: how long a request that missed the cache waits for the per-key populate lock before giving up and running the handler uncached.

- **Depends on**: BCL only (`TimeSpan`). Bound by Infrastructure, read by [`CachingQueryDecorator<TQuery, TResult>`](group-05-cqrs-pipeline.md#cachingquerydecoratortquery-tresult).

- **Concept introduced, splitting one configuration section across two layers without a layer violation.** `[Rubric §3, Clean Architecture]` assesses whether the dependency rule survives contact with real configuration. The rest of the `Cache` section (TTL policy, key prefix) is bound in Infrastructure beside `CacheSettings`, but the caching **decorator** lives in the Application layer, and Application cannot reference Infrastructure. Rather than duplicating a settings class or pushing the decorator down a layer, the framework declares this one-property class *in* Application and lets Infrastructure bind it: both types bind the same `Cache:PopulateLockTimeout` key and share one default, so configuration cannot make them differ, and only this view is read when a query runs (`CacheSettings` carries the reciprocal note, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheSettings.cs`). It has the same `SectionName` plus `init` shape as [`ApplicationSettings`](#applicationsettings), which introduces it. `[Rubric §12, Performance & Scalability]`: the knob exists for cache-stampede control, and the five-second default keeps that protection for a normal populate while a wedged populate degrades its waiters to uncached reads instead of queueing them indefinitely. `[Rubric §29, Resilience and Business Continuity]`: the remarks call the behavior fail-open outright, "the value bounds how long a request waits, never whether it succeeds", which is the same posture the decorator takes when a cache read or write fails.

- **Walkthrough**: `SectionName = "Cache"`, the same section Infrastructure's own cache settings bind to. `DefaultPopulateLockTimeout = TimeSpan.FromSeconds(5)`, a `static readonly` so the settings object, a hand-constructed decorator and Infrastructure's `CacheSettings` default all reach the same fallback. `TimeSpan PopulateLockTimeout { get; init; } = DefaultPopulateLockTimeout`. The remarks spell out the trade: within the wait exactly one request per key populates the entry and the rest are served from it; once the wait elapses the waiter proceeds uncached, so a pathologically slow populate cannot hold a queue behind it, at the cost of several requests running the same query at once. The lock is held in process memory (`QueryCacheKeyLocks`), so the one-populate rule holds per replica, not across replicas. Zero or a negative value means no bound: waiters block until the populate finishes.

- **Why it's built this way**: keeping the knob in Application is what lets `CachingQueryDecorator` take it as a constructor dependency at all, and making the fallback a `static readonly` on the settings type is what lets the decorator's optional `IOptions<>` parameter degrade cleanly to framework behavior in a unit test or in a host that never called `AddCaching`.

- **Where it's used**: bound by Infrastructure's `AddCaching` path when a configuration is supplied, with `ValidateDataAnnotations` and `ValidateOnStart` although the type carries no annotation to check (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`) and as a bare `AddOptions<T>()` when it is not, so `IOptions<QueryCachePipelineSettings>` always resolves to the framework defaults rather than failing the host. Read by [`CachingQueryDecorator<TQuery, TResult>`](group-05-cqrs-pipeline.md#cachingquerydecoratortquery-tresult), which takes it as an **optional** constructor parameter (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/CachingQueryDecorator.cs`), falls back to `DefaultPopulateLockTimeout` when it is absent, and on a lock timeout logs, records a cache miss and runs the inner handler without caching the result. Pinned by `CacheSettingsTests`, which asserts that the Infrastructure and Application views share one finite default (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Settings/CacheSettingsTests.cs`) and that the bound and unbound registrations resolve.

---

### IUserOwnedRequest
> MMCA.Common.Application · `MMCA.Common.Application.Users` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/IUserOwnedRequest.cs` · Level 1 · interface

- **What it is**: [`IUserScopedRequest`](#iuserscopedrequest) plus the authenticated caller. It adds `CurrentUserId` and the caller's (nullable) role claim, which is exactly the input the shared owner-or-privileged-role check needs.

- **Depends on**: [`IUserScopedRequest`](#iuserscopedrequest) (Level 0, its base interface) and the `UserIdentifierType` alias.

- **Concept introduced, carrying the caller inside the message.** `[Rubric §11, Security]` assesses whether authorization decisions are made deliberately and consistently rather than ad hoc. In this codebase resource-ownership authorization takes several forms: at the API level an action filter plus a specification, in the framework read endpoints and CRUD write handlers a registered row scope (all in [ADR-033](https://ivanball.github.io/docs/adr/033-resource-ownership-authorization.html)), and in the shared account handlers this interface plus [`UserOwnershipRule`](#userownershiprule). The controller projects the caller's claims into the command or query, and the handler decides. Putting the caller *in the message* rather than injecting a current-user service into the handler keeps the handler a pure function of its input, which is what makes the shared bases unit-testable with no HTTP context (`[Rubric §14, Testability]`).

- **Walkthrough**: two added members. `UserIdentifierType CurrentUserId { get; }` is the authenticated caller. `string? CurrentUserRole { get; }` is the role claim, explicitly nullable because a token may carry no role at all. Its XML doc fixes which claim a caller passes: the first role claim, which is the only one on the single-role tokens the framework mints, while a host that issues multi-role tokens passes its privileged role whenever the caller holds it. `UserId` is inherited, so an implementing record must expose both the target and the caller.

- **Why it's built this way**: the XML doc names the goal, a single uniformly applied owner-or-privileged-role check across the account-deletion and data-export use cases in both apps. The role itself is deliberately *not* interpreted here: each app owns its own role vocabulary, so the interface carries the raw claim string and the rule takes an already-evaluated boolean.

- **Where it's used**: the type constraint on both consumers of the ownership rule, [`DeleteUserHandlerBase<TUser, TCommand>`](#deleteuserhandlerbasetuser-tcommand) (`.../DeleteUser/DeleteUserHandlerBase.cs`) and [`ExportUserDataHandlerBase<TUser, TQuery>`](#exportuserdatahandlerbasetuser-tquery) (`.../ExportUserData/ExportUserDataHandlerBase.cs`), and on the API-layer [`DataExportControllerBase<TQuery>`](group-12-api-hosting-mapping.md#dataexportcontrollerbasetquery) (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Privacy/DataExportControllerBase.cs`). It is also the parameter type of [`UserOwnershipRule.CheckOwnership`](#userownershiprule). Implemented app-side by each export query (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ExportUserData/ExportUserDataQuery.cs`, `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ExportUserData/ExportUserDataQuery.cs`) and by each delete command, which both apps pair with `ITransactional` so the whole erasure commits together (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/DeleteUser/DeleteUserCommand.cs`, `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserCommand.cs`).

---

### IUserScopedCommand<out TRequest>
> MMCA.Common.Application · `MMCA.Common.Application.Users` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/IUserScopedCommand.cs` · Level 1 · interface

- **What it is**: [`IUserScopedRequest`](#iuserscopedrequest) plus an embedded request payload. A command implementing it says "I target this user, and here is the DTO the caller sent".

- **Depends on**: [`IUserScopedRequest`](#iuserscopedrequest) (Level 0, its base interface). Nothing external.

- **Concept, covariant shape interfaces and the deliberate non-overlap with `ICommandWithRequest<TRequest>`.** The type parameter is declared `out TRequest`, so `IUserScopedCommand<DerivedRequest>` is usable where `IUserScopedCommand<BaseRequest>` is expected. The more instructive part is the XML doc's warning: this interface is **deliberately separate** from [`ICommandWithRequest<out TRequest>`](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest), even though both expose a `Request` property, because `ICommandWithRequest` *also* opts the command into automatic [`CommandRequestValidator<TCommand, TRequest>`](group-06-validation.md#commandrequestvalidatortcommand-trequest) registration (see `ScanModuleApplicationServices` in [`DependencyInjection`](#dependencyinjection), `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.ModuleScanning.cs`). That is a per-app decision: a password-change command implements both interfaces in ADC and in Store, and a preferences command this one alone, as the interface doc prescribes; its validator is a subclass of `ChangePreferencesCommandValidatorBase<TCommand>` instead. A command may implement both; implementing this one alone changes no pipeline behavior. `[Rubric §1, SOLID]`: two interfaces because there are two responsibilities, shape versus pipeline opt-in, even though they would collapse neatly into one.

- **Walkthrough**: one added member, `TRequest Request { get; }`, on top of the inherited `UserId`.

- **Why it's built this way**: the split is what lets one shared handler base read any app's command uniformly while each app keeps its own validation and cache-invalidation posture. Store's change-password command implements both interfaces (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ChangePassword/ChangePasswordCommand.cs`) while its preferences command implements only this one (`.../ChangePreferences/ChangePreferencesCommand.cs`); ADC's equivalents have the same shape, and none of the four carries `ICacheInvalidating` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ChangePassword/ChangePasswordCommand.cs`, `.../ChangePreferences/ChangePreferencesCommand.cs`).

- **Where it's used**: the constraint on [`ChangePasswordHandlerBase<TUser, TCommand>`](#changepasswordhandlerbasetuser-tcommand) (`.../ChangePassword/ChangePasswordHandlerBase.cs`) and [`ChangePreferencesHandlerBase<TUser, TCommand>`](#changepreferenceshandlerbasetuser-tcommand) (`.../ChangePreferences/ChangePreferencesHandlerBase.cs`), and the two constraints on [`UserAccountAuthControllerBase<TChangePasswordCommand, TChangePreferencesCommand>`](group-12-api-hosting-mapping.md#useraccountauthcontrollerbasetchangepasswordcommand-tchangepreferencescommand) (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/UserAccountAuthControllerBase.cs`), where the base reads the app-supplied command back only through this interface and its own doc records that the preferences *query* has no per-app detail, so the base shares it and constructs it itself. It is also the constraint on the three two-factor code handler bases (for example `.../TwoFactor/ConfirmTwoFactorEnrollmentHandlerBase.cs`), on `ChangePreferencesCommandValidatorBase<TCommand>` (`.../ChangePreferences/ChangePreferencesCommandValidatorBase.cs`), and on three of the four command type parameters of `TwoFactorControllerBase` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/TwoFactor/TwoFactorControllerBase.cs`).

---

### ModulesSettings
> MMCA.Common.Application · `MMCA.Common.Application.Settings` · `MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ModulesSettings.cs` · Level 1 · class (sealed)

- **What it is**: a `Dictionary<string, ModuleSettings>` subclass bound from the `"Modules"` configuration section, with two helper methods over the map: `IsModuleEnabled(moduleName)` and `IsDependencyRemote(consumerModule, dependencyModule)`.

- **Depends on**: [`ModuleSettings`](#modulesettings) (Level 0, the entry/value type).

- **Concept**: the same [options-pattern](#applicationsettings) shape, but realised by *subclassing the dictionary* so `appsettings.json` can express an arbitrary map of module name to settings without a hand-written model class per module. `[Rubric §7, Microservices Readiness]`: `IsDependencyRemote` is the extracted-service hook, and when a module's dependency is met by a remote service rather than an in-process module, it returns true and [`ModuleLoader`](#moduleloader) treats the dependency as satisfied.

- **Walkthrough**: `SectionName = "Modules"`. The parameterless constructor passes `StringComparer.OrdinalIgnoreCase` to the base dictionary, so `Modules:catalog` and a module named `Catalog` are the same entry; configuration binding creates the instance through that constructor and keeps the comparer, which makes key lookup match module names the same case-insensitive way [`ModuleLoader`](#moduleloader) does. `IsModuleEnabled` is `TryGetValue` followed by `settings.Enabled`, so a module *absent* from configuration is treated as **disabled**, not enabled, which the XML doc states explicitly. `IsDependencyRemote` does `TryGetValue` for the consumer, then `settings.RemoteDependencies.Contains(dependencyModule, StringComparer.OrdinalIgnoreCase)`, case-insensitive so deployment configuration need not match casing exactly.

- **Why it's built this way**: subclassing `Dictionary<,>` rather than wrapping one keeps the binder's job trivial (the section is literally a map) while still giving the two questions the loader asks a named, testable home instead of leaving `TryGetValue` chains scattered through composition code.

- **Where it's used**: bound beside [`ApplicationSettings`](#applicationsettings) by [`ModuleHostExtensions.AddModuleHost`](group-12-api-hosting-mapping.md#modulehostextensions), eagerly and never registered as `IOptions<ModulesSettings>` (nothing resolves it and the type carries no annotations, so it is not validated), falling back to an empty map when the section is absent (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/ModuleHostExtensions.cs`); the host carries it on [`ModuleHostContext`](group-12-api-hosting-mapping.md#modulehostcontext). Consumed by [`ModuleLoader`](#moduleloader) for both the enable check and the remote-dependency bypass, and by [`ModuleControllerFeatureProvider`](group-12-api-hosting-mapping.md#modulecontrollerfeatureprovider) to keep MVC from mapping a disabled module's controllers (`MMCA.Common/Source/Presentation/MMCA.Common.API/ModuleControllerFeatureProvider.cs`); it is also the optional first parameter of `AddAPI` (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`).

---

### UserOwnershipRule
> MMCA.Common.Application · `MMCA.Common.Application.Users` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UserOwnershipRule.cs` · Level 2 · class (static)

- **What it is**: a single static method encoding the self-service authorization rule shared by every use case that acts on one account on behalf of its owner: the caller must be the account owner, or hold the app's privileged role. It returns `null` when allowed and a ready-made [`Error`](group-01-result-error-handling.md#error) when not.

- **Depends on**: [`IUserOwnedRequest`](#iuserownedrequest) (Level 1, the parameter type), plus [`Error`](group-01-result-error-handling.md#error) and [`ErrorType`](group-01-result-error-handling.md#errortype) from `MMCA.Common.Shared.Abstractions`.

- **Concept introduced, the "return the error, do not throw" authorization helper.** `[Rubric §11, Security]` assesses whether authorization is uniform and auditable. The idiom (caller is not the owner and has no bypass role, therefore forbidden) is held once, and the XML doc names its two callers, the account-deletion and data-export base handlers, so both apply the identical decision and the identical error shape. `[Rubric §2, Design Patterns]`: it is a **plain static helper**, not a base class or a decorator, so each base calls it with its own error code, message and source. `[Rubric §1, SOLID]`: the role test arrives **already evaluated** as a `bool`, so the helper never learns either app's role vocabulary (`UserRole.IsAdmin`, or whatever the app's privileged role is), and every such test is case-insensitive on the app side because a role claim may carry any casing. This is the Application-layer counterpart to the API-layer ownership axis of [ADR-033](https://ivanball.github.io/docs/adr/033-resource-ownership-authorization.html); that ADR records the filter, specification and registered row-scope forms and does not name this helper.

- **Walkthrough**: one method, `static Error? CheckOwnership(IUserOwnedRequest request, bool callerHasPrivilegedRole, string code, string message, string source)`. It guards with `ArgumentNullException.ThrowIfNull(request)`, then evaluates one conditional expression: if `request.CurrentUserId == request.UserId || callerHasPrivilegedRole`, return `null` (allowed); otherwise return `Error.Forbidden(...)` with the caller-supplied `code`, `message`, and `source`, and with `target` fixed to `nameof(IUserOwnedRequest.UserId)`. Fixing the target while parameterising code, message, and source is what keeps the error shape identical across both callers while each reports its own handler name as the source.

- **Why it's built this way**: returning `Error?` rather than throwing keeps the caller on the framework's [Result pattern](group-01-result-error-handling.md#result) ([ADR-013](https://ivanball.github.io/docs/adr/013-result-pattern.html)): the handler wraps it as `Result.Failure(forbidden)` and the API layer maps it to 403 through the usual error mapping, with no exception unwinding on an expected authorization outcome.

- **Where it's used**: both shared account-scoped bases call it first thing in `HandleAsync`. [`DeleteUserHandlerBase<TUser, TCommand>`](#deleteuserhandlerbasetuser-tcommand) passes `HasDeletePrivilege(command.CurrentUserRole)` and the code `"User.DeleteForbidden"` with the message "You can only delete your own account." (`.../DeleteUser/DeleteUserHandlerBase.cs`); [`ExportUserDataHandlerBase<TUser, TQuery>`](#exportuserdatahandlerbasetuser-tquery) passes `HasExportPrivilege(query.CurrentUserRole)` and the code `"User.ExportForbidden"` with the message "You can only export your own account data." (`.../ExportUserData/ExportUserDataHandlerBase.cs`). Both pass their own `HandlerName` as the source, so the error still names the concrete app handler.

---

### UserEmailLookup
> MMCA.Common.Application · `MMCA.Common.Application.Users` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UserEmailLookup.cs` · Level 6 · class (static)

- **What it is**: the one find-the-account-by-address read the shared identity workflows use: password sign-in in [`AuthenticationServiceBase<TUser>`](group-08-auth.md#authenticationservicebasetuser), forgot password, the email-confirmation send and both sign-in-link workflows. It has two members: a public translatable predicate, `HasEmail<TUser>`, and an internal extension method, `FindUntrackedByEmailAsync<TUser>`, that runs that predicate through a repository.

- **Depends on**: [`IEmailIdentifiedUser`](group-08-auth.md#iemailidentifieduser) (the constraint that gives the account type its address), the [`Email`](group-02-domain-building-blocks.md#email) value object, [`IEntityQuerier<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#ientityqueriertentity-tidentifiertype) (the receiver of the extension) and [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype) (the second constraint on that method); externally `System.Linq.Expressions`.

- **Concept introduced, one predicate written against an interface member that EF still translates.** `[Rubric §15, Best Practices & Code Quality]`: five workflows need the same "which account holds this address" read, so the predicate is written once, against `IEmailIdentifiedUser.Email` on a generic account type rather than against each app's concrete `User`, and the account type supplies only its address. `[Rubric §8, Data Architecture]`: an expression over an interface member is only useful if EF binds it to the aggregate's own mapped column; the doc on `HasEmail` states that it does, so the predicate translates to SQL and an app's own existence check can reuse it. `[Rubric §11, Security]`: the read keeps the soft-delete filter, so an erased or deleted account is never found by its old address.

- **Walkthrough**: `HasEmail<TUser>(Email? email)` is constrained `where TUser : class, IEmailIdentifiedUser` and returns `user => user.Email == email` as an `Expression<Func<TUser, bool>>`; a `null` address matches no account. `FindUntrackedByEmailAsync<TUser>` is `internal`, so only the framework's own workflows call it: it extends an `IEntityQuerier<TUser, UserIdentifierType>`, constrains `TUser` to `AuditableBaseEntity<UserIdentifierType>, IEmailIdentifiedUser`, and returns `users.FirstOrDefaultAsync(HasEmail<TUser>(email), asTracking: false, ...)` directly. The read is untracked because the workflows re-fetch the account tracked by id before changing it.

- **Why it's built this way**: a static helper over an interface constraint keeps the framework free of any reference to an app's `User` aggregate while still producing an equality on the stored column, and keeping the repository method `internal` leaves `HasEmail` as the only public surface an app can reuse.

- **Where it's used**: `GetReadRepository<TUser, UserIdentifierType>().FindUntrackedByEmailAsync(...)` is the lookup step in `AuthenticationServiceBase` (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs`), [`ForgotPasswordHandlerBase<TUser, TCommand>`](#forgotpasswordhandlerbasetuser-tcommand) (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs`), [`SendEmailConfirmationHandlerBase<TUser, TCommand>`](#sendemailconfirmationhandlerbasetuser-tcommand) (`.../EmailConfirmation/SendEmailConfirmationHandlerBase.cs`), [`SendSignInLinkHandlerBase<TUser, TCommand>`](#sendsigninlinkhandlerbasetuser-tcommand) (`.../SignInLinks/SendSignInLinkHandlerBase.cs`) and [`RedeemSignInLinkHandlerBase<TUser, TCommand>`](#redeemsigninlinkhandlerbasetuser-tcommand) (`.../SignInLinks/RedeemSignInLinkHandlerBase.cs`). Pinned in two halves: `UserEmailLookupTests` compiles the predicate, checks the normalized-address and `null` cases in memory and asserts that the repository read is untracked with the soft-delete filter on (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/Lookup/UserEmailLookupTests.cs`), and `UserEmailLookupTranslationTests` runs it on a real SQLite database (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Conversions/UserEmailLookupTranslationTests.cs`) and asserts the SQL Server query is an equality on the stored `Email` column.

---

### SoftDeletedUserValidator<TUser>
> MMCA.Common.Application · `MMCA.Common.Application.Users` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/SoftDeletedUserValidator.cs` · Level 8 · class (sealed, generic)

- **What it is**: the one shared implementation of [`ISoftDeletedUserValidator`](group-08-auth.md#isoftdeleteduservalidator). It answers a single question, "does a row for this user exist **and** is it soft-deleted", in one query that deliberately bypasses the global soft-delete query filter.

- **Depends on**: [`ISoftDeletedUserValidator`](group-08-auth.md#isoftdeleteduservalidator) (the interface it implements, from `MMCA.Common.Application.Interfaces.Infrastructure.Auth`), [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) (injected via primary constructor), [`IRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#irepositorytentity-tidentifiertype) (obtained from the unit of work), and [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype) as the `TUser` constraint. Its Level 8 position is inherited from that repository and unit-of-work chain, not from any complexity of its own.

- **Concept introduced, closing a generic over the app's aggregate instead of subclassing.** `[Rubric §11, Security]` assesses whether a revoked principal actually loses access: stateless JWT means a token stays valid until it expires, so [ADR-047](https://ivanball.github.io/docs/adr/047-soft-deleted-user-session-revocation.html) (BR-133, named in the class doc) adds a middleware that rejects an authenticated caller whose account has since been soft-deleted, and this class is the lookup behind it. `[Rubric §8, Data Architecture]`: the check must see rows the rest of the application cannot, so it passes `ignoreQueryFilters: true` to punch through the soft-delete global filter for this one predicate. `[Rubric §15, Best Practices & Code Quality]`: because the type is generic over `TUser` rather than abstract, an app supplies only a type argument at registration and needs **no** per-app subclass.

- **Walkthrough**: a primary-constructor class taking `IUnitOfWork unitOfWork`, constrained `where TUser : AuditableAggregateRootEntity<UserIdentifierType>`. The single method `Task<bool> IsUserSoftDeletedAsync(UserIdentifierType userId, CancellationToken cancellationToken = default)` (not `async`) resolves the repository through `unitOfWork.GetRepository<TUser, UserIdentifierType>()`, then returns the repository task directly, `repository.ExistsAsync(u => u.Id == userId && u.IsDeleted, ignoreQueryFilters: true, cancellationToken: cancellationToken)`, with no `await` and so no extra state machine. Note it is `GetRepository` off the unit of work rather than a constructor-injected `IRepository<,>`, which is the framework-wide rule for repository access, and the predicate is written against the open type parameter but closes over the concrete entity at run time, so EF translates it exactly as a hand-written app query would.

- **Why it's built this way**: one query answers both halves of the question (exists and is deleted), so the middleware pays a single round trip and cannot mistake "unknown user" for "deleted user". Expressing the predicate against `TUser` keeps the framework free of any reference to an app's `User` aggregate while still producing a fully translated EF query.

- **Where it's used**: registered per app, closed over that app's `User` aggregate: `services.TryAddScoped<ISoftDeletedUserValidator, SoftDeletedUserValidator<User>>()` in `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/DependencyInjection.cs` and `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/DependencyInjection.cs`. The consumer is [`SoftDeletedUserMiddleware`](group-12-api-hosting-mapping.md#softdeletedusermiddleware), which resolves the interface **lazily** per request via `context.RequestServices.GetService<ISoftDeletedUserValidator>()` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/SoftDeletedUserMiddleware.cs`), so a host that registers no validator still applies the shared deleted-user marker check and otherwise lets the request through instead of failing. ADC and Store each keep one test over their own `User`: a single `ExistsAsync` call with the filters ignored and the caller's cancellation token passed through (`MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.Application.Tests/Users/SoftDeletedUserValidatorTests.cs`, `MMCA.Store/Tests/Modules/Identity/MMCA.Store.Identity.Application.Tests/Users/SoftDeletedUserValidatorTests.cs`); the single filter-ignoring query, the no-row case and the deleted-target predicate are pinned upstream (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/SoftDeletedUserValidatorTests.cs`).

---

### SendEmailConfirmationHandlerBase<TUser, TCommand>

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.EmailConfirmation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/EmailConfirmation/SendEmailConfirmationHandlerBase.cs` · Level 8 · class (abstract)

- **What it is**: the shared send-a-confirmation-link workflow, split across two executions of the
  same command. The inline dispatch only schedules the command as an internal command and answers
  `Result.Success()`; the scheduled execution (whether the inline dispatch or the app's registration
  flow scheduled it) parses the address, resolves the account, skips an already-confirmed address,
  mints a single-use token and emails it. It is the same two-path shape as
  [`ForgotPasswordHandlerBase<TUser, TCommand>`](#forgotpasswordhandlerbasetuser-tcommand).

- **Depends on**: [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork),
  `IEmailConfirmationTokenService`, [`IEmailSender`](group-10-notifications.md#iemailsender),
  [`IInternalCommandScheduler`](#iinternalcommandscheduler), `IOptions<EmailConfirmationSettings>` and
  an `ILogger`; implements
  [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  over [`Result`](group-01-result-error-handling.md#result). `TUser` is an
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  keyed by `UserIdentifierType` that implements `IEmailIdentifiedUser`, the address the
  framework's `UserEmailLookup` finds the account by
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UserEmailLookup.cs`); the constraint
  requires no confirmation capability. `TCommand` is an
  [`ICommandWithRequest<out TRequest>`](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest)
  carrying a `SendEmailConfirmationRequest` and also an [`IInternalCommand`](#iinternalcommand), named with an
  [`InternalCommandNameAttribute`](#internalcommandnameattribute).
  Also uses the [`Email`](group-02-domain-building-blocks.md#email) value object, reads
  [`InternalCommandExecution`](#internalcommandexecution)`.IsActive` to pick the path, and logs
  through four private source-generated `[LoggerMessage]` methods, hence the `partial`
  declaration.

- **Concept introduced: an optional capability check with a safe default.** Unlike
  [`ConfirmEmailHandlerBase<TUser, TCommand>`](#confirmemailhandlerbasetuser-tcommand), which constrains
  `TUser` to `IEmailConfirmableUser`, this base does not: its `IsAlreadyConfirmed` hook pattern-matches
  the aggregate against the interface at runtime and answers `false` when it is not implemented
  (`user is Domain.Auth.IEmailConfirmableUser { IsEmailConfirmed: true }`), so an app that
  has not adopted the confirmation contract still gets a working send workflow rather than a generic
  constraint it cannot satisfy.

  `[Rubric §11, Security]` assesses account-enumeration resistance, the same concern
  [`ForgotPasswordHandlerBase<TUser, TCommand>`](#forgotpasswordhandlerbasetuser-tcommand) closes for
  password resets, and closes it the same way: the inline dispatch never looks the address up. It
  writes one queue row and answers success, so neither the response nor its timing depends
  on whether the address holds an account (class remarks). Only the request validator can
  produce a 400, and a failure to write the queue row, which does not depend on the address, is
  returned after an Error-level `EmailConfirmationScheduleFailed` line. The
  rejection log, `EmailConfirmationRejected`, carries a reason and never an address or account id; only `EmailConfirmationRequested` and the Warning-level
  `EmailConfirmationDeferred`, both reached after an account resolved, log a user id.

  **Concept introduced: success-always applies to callers, not to the durable queue.** The scheduled
  execution ([ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html))
  has no anonymous caller to leak to, and acknowledging a transient fault would lose the mail the queue
  exists to guarantee. A throttle refusal logs `EmailConfirmationDeferred` and returns
  `Result.Failure(tokenResult.Errors)`, because earlier attempts that failed to send still
  count against the per-address window, so a registration's row must not drop the mail on a refusal. A send failure propagates rather than being caught, so the processor logs it
  with the stack and retries the row with backoff, dead-lettering it visibly if it never clears. The
  processor does not wait for the throttle window: with the defaults, `MaxRequestsPerEmail` 3 per
  `RequestWindowMinutes` 60 against `MaxAttempts` 5 and a backoff that starts at 10 seconds and doubles,
  a row whose send keeps failing is refused by the throttle on its last two attempts and is
  dead-lettered within minutes. The
  permanent outcomes (malformed address, no account, already confirmed) still succeed, which keeps the at-least-once execution idempotent, and a retry issues a
  fresh token that replaces the undelivered one; the token is never issued inline, so a queue row never
  carries the raw credential.

- **Walkthrough**: two protected properties, the handler method, two private paths, and four hooks
  (mirroring [`ForgotPasswordHandlerBase<TUser, TCommand>`](#forgotpasswordhandlerbasetuser-tcommand)
  member for member, plus the already-confirmed check).
  - `UnitOfWork` and `Settings`.
  - `HandleAsync(TCommand, CancellationToken)`: null-guard, then
    `InternalCommandExecution.IsActive` picks `SendAsync` or `ScheduleAsync`.
  - `ScheduleAsync`: private; schedules the command, logging and returning a scheduling
    failure.
  - `SendAsync`: private. `Email.Create` on the raw string, unwrapped with `TryGetValue`; the untracked lookup through the framework's `UserEmailLookup`
    `FindUntrackedByEmailAsync` extension, so the base declares no abstract lookup; the
    already-confirmed short-circuit, a no-op rather than a re-send because a live token for a confirmed
    address is one more redeemable secret in flight; `tokenService.IssueAsync`, its token
    read through `TryGetValue`, with the throttle deferral; one
    `UserEmailResources.InRecipientCulture(user, ...)` call that runs `ComposeSubject()` and
    `ComposeBody(ComposeConfirmationLink(...), token)` under the account's stored culture, followed by `SendAsync` with no surrounding `try`; and the
    `EmailConfirmationRequested` log and success.
  - `IsAlreadyConfirmed(TUser)`: `protected virtual`, the pattern-match default described
    above.
  - `ComposeSubject()`: `protected virtual`,
    `UserEmailResources.Get("EmailConfirmation.Subject")`, resolved in the recipient's culture (the
    account's stored preference, or the culture already in force when it has none), so an override is only
    needed to rebrand.
  - `ComposeBody(string?, string)` and `ComposeConfirmationLink(string, string)`: `protected virtual`, carrying both the link and the raw token, because a client
    the link does not open in needs the token typed into the page by hand. With no
    `EmailConfirmationSettings.ConfirmationUrl` configured the link is `null` and the body carries the
    token alone. The body's visible strings
    (link text, intro, the code-with-expiry line via `UserEmailResources.Plural`, the ignore notice)
    are `UserEmailResources` lookups, with the link and the token `WebUtility.HtmlEncode`d. Like
    [`ForgotPasswordHandlerBase<TUser, TCommand>.ComposeResetLink`](#forgotpasswordhandlerbasetuser-tcommand),
    the link rides the address and token in the URL **fragment** rather than the query string for the
    same ingress-log and `Referer` reasons.

- **Why it's built this way**: it is the send half of the same email-verification vertical whose
  confirm side is
  [`ConfirmEmailHandlerBase<TUser, TCommand>`](#confirmemailhandlerbasetuser-tcommand), and it repeats
  the schedule-inline, send-deferred shape of
  [`ForgotPasswordHandlerBase<TUser, TCommand>`](#forgotpasswordhandlerbasetuser-tcommand) because both
  are anonymous-reachable endpoints where a differing response would be an enumeration oracle. Besides
  the already-confirmed check, the two differ on purpose in one place: a password-reset row completes on a throttle refusal, while a
  confirmation row fails and retries, because a registration flow also schedules this command and its
  mail must not be dropped.

- **Where it's used**: subclassed by ADC
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/SendEmailConfirmation/SendEmailConfirmationHandler.cs`)
  and by Store
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/EmailConfirmation/SendEmailConfirmationHandler.cs`).
  Covered by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/EmailConfirmationHandlerBaseTests.cs`.

- **Caveats**: the base never calls `SaveChangesAsync` itself; the queue row is written by
  `IInternalCommandScheduler`, and the unit of work is used only for the untracked account read and exposed as the protected `UnitOfWork` for app-level extensions, the
  same caveat
  [`ForgotPasswordHandlerBase<TUser, TCommand>`](#forgotpasswordhandlerbasetuser-tcommand) carries.

---

### ConfirmEmailHandlerBase<TUser, TCommand>

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.EmailConfirmation` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/EmailConfirmation/ConfirmEmailHandlerBase.cs` · Level 9 · class (abstract)

- **What it is**: the shared complete-an-email-confirmation workflow: check the single-use token
  without spending it, resolve the account it was issued to, require a proof of the account when that
  account holds a password, then spend the token, let the aggregate mark itself confirmed, and persist. An already-confirmed address is a success
  that changes nothing on the aggregate.

- **Depends on**: [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork),
  [`IEmailConfirmationTokenService`](group-08-auth.md#iemailconfirmationtokenservice), an `ILogger`,
  [`ICurrentUserService`](group-08-auth.md#icurrentuserservice) and
  [`IAccountClaimService`](group-08-auth.md#iaccountclaimservice); implements
  [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  over [`Result`](group-01-result-error-handling.md#result). Constraints: `TUser` is an
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  keyed by `UserIdentifierType` and implementing
  [`IEmailConfirmableUser`](group-08-auth.md#iemailconfirmableuser), and `TCommand` is an
  [`ICommandWithRequest<out TRequest>`](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest)
  carrying a [`ConfirmEmailRequest`](group-08-auth.md#confirmemailrequest). Also uses
  [`EmailConfirmationErrors`](group-08-auth.md#emailconfirmationerrors),
  [`PasswordCredential`](group-08-auth.md#passwordcredential) with
  [`IAuthUser`](group-08-auth.md#iauthuser), and
  [`IPasswordChangeableUser`](group-08-auth.md#ipasswordchangeableuser); nests the
  private [`AccountProof`](#accountproof) enum; and logs through six private
  source-generated `[LoggerMessage]` methods, hence the `partial` declaration.

- **Concept introduced: the link proves the mailbox, not the account.** Anyone can open an account
  under an address they do not read, so when the unconfirmed account holds a password credential the
  token alone confirms nothing (class remarks). The confirmation completes only when the caller
  ALSO is signed in as that account (the request principal's user id equals `user.Id`),
  supplies its current password and it verifies under the sign-in lockout service, or supplies a new
  password that claims the account: every refresh
  session is revoked, any enrolled or pending second factor is removed and the new password replaces the old one. Otherwise (no password supplied, or a new password the
  `TUser` cannot take) the answer is `EmailConfirmationErrors.PasswordRequired(HandlerName)` and nothing
  changes; a supplied current password gets the lockout refusal when the account is locked,
  or `Auth.InvalidCredentials` when wrong, which counts as a failed sign-in attempt. An account
  with no stored password credential, or a `TUser` that is not an `IAuthUser`, is confirmed by the token
  alone. The ADR-116 revision records the rule
  ([ADR-116](https://ivanball.github.io/docs/adr/116-identity-completions-opt-in.html)).

  **Concept introduced: check, then spend.** The token is first checked with `ValidateAsync`, not
  spent, so a request that ends in `PasswordRequired`, a wrong password or a lockout leaves the token
  redeemable and the page can ask for a password and post again; a wrong token still counts against the
  attempt cap. It is spent through `SpendTokenAsync` only once the request will complete,
  BEFORE anything is saved, matching
  [`ResetPasswordHandlerBase<TUser, TCommand>`](#resetpasswordhandlerbasetuser-tcommand): a token left
  live until the write succeeds would open a replay window. `SpendTokenAsync` calls
  `ValidateAndConsumeAsync` and additionally requires the spent token to resolve to the same account the
  check resolved, so a token replaced or spent in between gets the generic invalid-token error. The aggregate's `ConfirmEmail` transition, and whatever it raises, runs only on a
  completing request.

  An already-confirmed account is still a success that writes nothing to the aggregate, but the token
  is spent first and the spend's result is returned, with `EmailConfirmed` logged only on a successful
  spend. The comment above it is precise about which duplicate reaches this
  branch: a second, different token for an address already confirmed, or two concurrent redemptions of
  one link (redemption takes no lock, so both can pass the check). In the concurrent case the branch
  answers the invalid-token error, not a success: the first redemption spent the token before it saved
  the confirmation this one has read. A sequential re-open of a link that
  already succeeded does not reach it: the first redemption spent the token, so the repeat is refused as
  an invalid token.

  `[Rubric §11, Security]` assesses whether a rejected request leaks account state or lets the
  wrong party act. Every token rejection, an invalid or expired token, an account that no
  longer resolves and a token that fails the spend, returns the identical
  `EmailConfirmationErrors.InvalidToken(HandlerName)`, differing only in a log reason string, and that
  rejection log carries no address and no account id. The distinct `PasswordRequired`
  answer and the account-id log lines `PasswordProofRequired` and `PasswordNotChangeable` are reachable
  only after the token checked out, so the id reveals nothing the caller did not prove. The
  password proof goes through `ILoginProtectionService` like a sign-in, so a confirmation page is not a
  side door for password guessing. No client address reaches the command, so `AccountClaimService`
  passes `clientIpAddress: null`: a wrong password counts in the account's shared "unknown network"
  bucket and in the per-account scope that sign-ins from every network also count in, and a lockout
  held by one known network does not refuse the proof.

- **Walkthrough**: the nested enum, two protected members, the handler method and five private steps.
  - [`AccountProof`](#accountproof): how the caller proved the account.
  - `UnitOfWork`: exposed for app-level extensions, same shape as the other Users bases.
  - `HandlerName`: `protected virtual`, defaulting to `GetType().Name`.
  - `HandleAsync(TCommand, CancellationToken)`: null-guard; check the token via
    `ValidateAsync(request.Email, request.Token, ...)`, failing generically on rejection; load the resolved account through the write repository, failing
    generically again if it is gone; the already-confirmed branch; otherwise
    `ProveAccountAsync` and either `CompleteAsync` or `Result.Failure(proof.Errors)`.
  - `ProveAccountAsync`: no password credential, then signed in as the
    account, then a current password, then a new password, accepted only when
    `TUser` implements `IPasswordChangeableUser` and otherwise logged at Warning as
    `PasswordNotChangeable`; anything else logs `PasswordProofRequired` and fails with
    `PasswordRequired`.
  - `VerifyCurrentPasswordAsync`: delegates to
    `accountClaims.VerifyCurrentPasswordAsync(authUser, request.Email, request.CurrentPassword!, ...)`, mapping success to `AccountProof.CurrentPassword` and passing the lockout refusal or
    `Auth.InvalidCredentials` through.
  - `CompleteAsync`: spend the token; `ClaimWithNewPasswordAsync` for a
    `NewPassword` proof, `user.ConfirmEmail()` otherwise, returning a failure untouched; save; clear the failed attempts and any lockout in those same two scopes for a `CurrentPassword` or
    `NewPassword` proof; log `EmailConfirmedWithProof` and return.
  - `ClaimWithNewPasswordAsync`: `accountClaims.ClaimWithNewPasswordAsync(user.Id,
    (IPasswordChangeableUser)user, request.NewPassword!, ...)`, which revokes the
    sessions and removes the second factor with their own saves before the account changes; on success `user.ConfirmEmail()` and the Warning-level `AccountClaimed` log.
  - `SpendTokenAsync`: described above.

- **Why it's built this way**: it is the confirmation half of the same email-verification vertical whose
  send side is [`SendEmailConfirmationHandlerBase<TUser, TCommand>`](#sendemailconfirmationhandlerbasetuser-tcommand);
  the two are separate handlers, not one, because sending is anonymous and its inline dispatch only
  schedules an internal command and answers success whatever the address
  (`SendEmailConfirmationHandlerBase.cs`), while confirming is the one call in the vertical that
  actually mutates the aggregate. Deciding the proof
  (`ProveAccountAsync`, which changes nothing but the lockout counter) is kept apart from
  acting on it (`CompleteAsync`), so a refused request never spends the token and never runs the
  aggregate transition.

- **Where it's used**: subclassed by ADC and Store, whose `ConfirmEmailHandler` classes pass all five
  dependencies through (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ConfirmEmail/ConfirmEmailHandler.cs`,
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/EmailConfirmation/ConfirmEmailHandler.cs`).
  The `IAccountClaimService` it needs is registered by `AddEmailConfirmation` as
  `services.TryAddScoped<IAccountClaimService, AccountClaimService>()`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`). Covered by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/EmailConfirmationHandlerBaseTests.cs` and
  by `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/UseCases/EmailConfirmation/ConfirmEmailAccountProofTests.cs`,
  which pins each of the four proofs and the token-only, wrong-password, other-account, locked-out and
  bad-token refusals, including that none of those refusals raises the verified event. No test covers a
  `TUser` that cannot take a new password.

- **Caveats**: the request validator, not this handler, is the only place a malformed request shape can
  produce a 400. A `TUser` that holds a password but does not implement `IPasswordChangeableUser`
  cannot be claimed with a new password: the request falls through to `PasswordRequired` with a
  Warning log, so such an app can confirm only by sign-in or current password.

---

### TwoFactorAttemptKey
> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.TwoFactor` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/TwoFactor/TwoFactorAttemptKey.cs` · Level 0 · class (internal, static)

- **What it is**: a one-method static helper that builds the failed-attempt counter key for an account's second-factor code (`For`).

- **Depends on**: the `UserIdentifierType` alias and `CultureInfo` (BCL). No first-party types, which is why it sits at Level 0.

- **Concept introduced, a separate counter namespace per credential.** `[Rubric §11, Security]` assesses whether brute-force budgets are scoped to what they protect. `For(userId)` returns `two-factor:{id}` with the id formatted by `CultureInfo.InvariantCulture`, so the second-factor budget is a different counter from the password-login one that [`ILoginProtectionService`](group-08-auth.md#iloginprotectionservice) keeps for the same account ([ADR-029](https://ivanball.github.io/docs/adr/029-authentication-brute-force-protection.html)), and a culture-dependent id format cannot split one account across two keys.

- **Walkthrough**: `internal static string For(UserIdentifierType userId)` is an expression-bodied interpolation. Nothing else.

- **Why it's built this way**: three handlers need the identical key and a typo in one would give that endpoint its own silent, unshared budget, so the format lives once.

- **Where it's used**: [`ConfirmTwoFactorEnrollmentHandlerBase<TCommand>`](#confirmtwofactorenrollmenthandlerbasetcommand), [`DisableTwoFactorHandlerBase<TCommand>`](#disabletwofactorhandlerbasetcommand) and [`RegenerateRecoveryCodesHandlerBase<TCommand>`](#regeneraterecoverycodeshandlerbasetcommand), each passing it to `CheckLockoutAsync`, `IncrementFailedAttemptsAsync` and `ResetFailedAttemptsAsync`. The Begin handler does not use it.

---

### UserDataExportSectionDefaults
> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.ExportUserData` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ExportUserData/IUserDataExportSection.cs` · Level 0 · class (static)

- **What it is**: a static holder for one string constant: the sentence a data subject reads when a section of their export could not be produced and the app supplied no reason of its own.

- **Depends on**: nothing. It is a single `const string`, which is why it is Level 0 even though the export pipeline around it is not.

- **Concept introduced, the caller-safe failure message.** `[Rubric §30, Compliance, Privacy and Data Governance]` assesses whether privacy obligations are met in the product rather than in a policy document: a data-subject access request has a legal deadline, so a partially unavailable package that says so plainly is a better answer than a failed request ([ADR-076](https://ivanball.github.io/docs/adr/076-data-subject-export.html)). `[Rubric §11, Security]` assesses what leaves the trust boundary: this text reaches an end user, so it is deliberately generic and carries no exception message, stack trace, peer address, or connection string; the detail goes to the log instead, through the handler-local `ExportSectionUnavailable` source-generated log message on [`ExportUserDataHandlerBase<TUser, TQuery>`](#exportuserdatahandlerbasetuser-tquery). `[Rubric §13, Observability and Operability]`: splitting the audience in two (generic sentence out, full exception in) is the pattern, not an oversight.

- **Walkthrough**: one member, `public const string UnavailableReason`, whose value is "This section could not be retrieved. The data is unchanged; the export can be requested again later." The XML doc records the intent: the subject learns the section is incomplete and retryable, and learns nothing about the internal failure. `const` rather than `static readonly` because the value is compile-time; its two callers use it as a null-coalescing fallback and in an object initializer.

- **Why it's built this way**: two call sites need the identical wording, and having them share a constant is what keeps a degraded section indistinguishable whether the section itself reported unavailability or the handler caught an exception on its behalf.

- **Where it's used**: as the fallback in [`UserDataExportSectionResult.Unavailable`](#userdataexportsectionresult) when the caller passes no reason, and directly in [`ExportUserDataHandlerBase<TUser, TQuery>`](#exportuserdatahandlerbasetuser-tquery)'s catch block when a section throws.

---

### ResolvedAccount
> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.SignInLinks` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/SignInLinks/RedeemSignInLinkHandlerBase.cs` · Level 0 · record struct (private, readonly, nested)

- **What it is**: the private result of the account-resolution step inside [`RedeemSignInLinkHandlerBase<TUser, TCommand>`](#redeemsigninlinkhandlerbasetuser-tcommand): the account a redemption resolved, plus whether this redemption confirmed its address.

- **Depends on**: only the enclosing class's `TUser` type parameter and `bool`. No first-party types of its own, which is why it sits at Level 0.

- **Concept introduced, carry the fact forward instead of re-deriving it.** Whether the aggregate's confirm transition ran is known only while the account is being resolved: once the save is done, an account confirmed by this redemption and one that was already confirmed read the same. Returning the flag beside the account lets the handler pass it to the `OnEmailOwnershipProvedAsync` extension point, whose doc states the purpose: it lets an app announce the proof exactly once. `[Rubric §15, Best Practices & Code Quality]` assesses whether shared behavior has one owner: the flag is set by the framework at the one place the transition runs, not inferred by each app.

- **Walkthrough**: a positional `readonly record struct` with two members, `User` (the tracked or just-saved account) and `ConfirmedByThisRedemption`. It is built in three places: `false` for an existing account that is already confirmed or whose type does not track confirmation, `true` once `ConfirmExistingAccountAsync` succeeds, and, for a newly provisioned account, whether it was unconfirmed before `ConfirmIfNeeded` ran.

- **Why it's built this way**: private and nested because nothing outside the redeem workflow needs it; it travels inside `Result<ResolvedAccount>` and `HandleAsync` unpacks it at once, using `User` for the session and passing the flag to `OnEmailOwnershipProvedAsync`.

- **Where it's used**: only inside [`RedeemSignInLinkHandlerBase<TUser, TCommand>`](#redeemsigninlinkhandlerbasetuser-tcommand): returned by the private `ResolveAccountAsync` and `ProvisionAccountAsync`, consumed by `HandleAsync`.

---

### UserDataExportSectionResult
> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.ExportUserData` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ExportUserData/IUserDataExportSection.cs` · Level 1 · record (sealed)

- **What it is**: what one [`IUserDataExportSection`](#iuserdataexportsection) hands back: either its payload, or the fact that the payload could not be produced plus a caller-safe reason.

- **Depends on**: [`UserDataExportSectionDefaults`](#userdataexportsectiondefaults) (Level 0, for the fallback reason string). BCL only otherwise (`object`, `ArgumentException`). It is the application-layer twin of the wire DTO [`UserDataExportSectionDTO`](group-08-auth.md#userdataexportsectiondto) that the handler copies it into.

- **Concept introduced, "unavailable" as a first-class value rather than an exception.** `[Rubric §29, Resilience, Reliability and Business Continuity]` assesses how a system behaves when a dependency is down. In a fan-out over N contributors, an exception is the wrong currency: it either aborts the whole package or gets swallowed. Modelling the negative outcome as a *value* (`Available = false` plus a reason) means the degraded case is visible in the document the data subject receives, and the caller cannot forget to handle it. `[Rubric §2, Design Patterns]`: the two named static factories are the intended construction paths, each producing one of the two legal shapes; the record declares no private constructor, so an object initializer over its `required` and `init` members can still build an instance directly.

- **Walkthrough**
  - Four `init` members: `required string SectionName`, `required bool Available`, `object? Data`, and `string? UnavailableReason`. The two `required` members are the ones a result is meaningless without; the two nullable ones are mutually exclusive in practice.
  - `Data` is typed `object?` on purpose: every contributor publishes its own DTO shape and the export is serialized as one JSON document, so the payload type cannot be known here. Its doc marks it **PII by design**: never log it, never cache it.
  - `UnavailableReason` is documented as reaching the data subject, so it must never carry internal exception detail.
  - `Complete(sectionName, data)` guards with `ArgumentException.ThrowIfNullOrWhiteSpace(sectionName)` and returns `Available = true`. Note that a `null` payload is legal here: a section that provably holds nothing for this user returns a complete result with an empty body, which is a truthful answer rather than an unknown one.
  - `Unavailable(sectionName, reason = null)` applies the same name guard and falls back to `UserDataExportSectionDefaults.UnavailableReason` when the caller supplies none.

- **Why it's built this way**: a `sealed record` with `init` members gives structural equality and immutability for free, which matters because these instances flow straight into a document that must not be mutated after assembly ([ADR-076](https://ivanball.github.io/docs/adr/076-data-subject-export.html)).

- **Where it's used**: the return type of `IUserDataExportSection.ExportAsync`, consumed by [`ExportUserDataHandlerBase<TUser, TQuery>`](#exportuserdatahandlerbasetuser-tquery)'s `RunSectionAsync`, which copies its four fields into a [`UserDataExportSectionDTO`](group-08-auth.md#userdataexportsectiondto). Produced by every concrete section, for example Store's `SalesUserDataExportSection` returning `Complete` with an empty payload for an account with no linked customer (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ExportUserData/SalesUserDataExportSection.cs`) and with the mapped payload otherwise.

---

### IRedeemSignInLinkCommand

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.SignInLinks` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/SignInLinks/IRedeemSignInLinkCommand.cs` · Level 1 · interface

- **What it is**: the contract an app's redeem-sign-in-link command record satisfies so the shared
  handler and controller bases can work with it: the
  [`RedeemSignInLinkRequest`](group-08-auth.md#redeemsigninlinkrequest) plus the caller's IP and
  user-agent.

- **Depends on**: [`ICommandWithRequest<out TRequest>`](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest)
  closed over [`RedeemSignInLinkRequest`](group-08-auth.md#redeemsigninlinkrequest). No externals.

- **Concept introduced**: the same reason the other Users command records stay app-side (see
  [`GetUserPreferencesQuery`](#getuserpreferencesquery)): each app's record carries its own pipeline
  markers, ADC's for instance adds `ITransactional`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/RedeemSignInLink/RedeemSignInLinkCommand.cs`).
  An interface lets the framework name the members it needs without owning the record.
  `[Rubric §9, API & Contract Design]`: the two extra members are request metadata the controller
  reads from the HTTP request (the connection's remote address and the `User-Agent` header), not
  fields of the request body.

- **Walkthrough**: `IpAddress` and `UserAgent`, both
  `string?`, recorded on the new refresh session. `Request` is inherited from
  `ICommandWithRequest<RedeemSignInLinkRequest>`.

- **Where it's used**: the `TCommand` constraint of
  [`RedeemSignInLinkHandlerBase<TUser, TCommand>`](#redeemsigninlinkhandlerbasetuser-tcommand),
  which passes both members to
  `IAuthenticationService.SignInVerifiedEmailOwnerAsync`; the `TRedeemCommand` constraint
  of [`SignInLinkControllerBase<TSendCommand, TRedeemCommand>`](group-12-api-hosting-mapping.md#signinlinkcontrollerbasetsendcommand-tredeemcommand)
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/SignInLinks/SignInLinkControllerBase.cs`),
  which fills them from `ClientIpAddress` and `ClientUserAgent`. Implemented by
  ADC's [`RedeemSignInLinkCommand`](group-24-identity-module.md#redeemsigninlinkcommand).

---

### IUserDataExportSection
> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.ExportUserData` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ExportUserData/IUserDataExportSection.cs` · Level 2 · interface

- **What it is**: the contributor contract for a data-subject export. One implementation is one module (or one cross-service peer client) that holds personal data keyed by user and can hand it over on request.

- **Depends on**: [`UserDataExportSectionResult`](#userdataexportsectionresult) (Level 1, its return type) and the `UserIdentifierType` alias. Nothing external beyond `Task` and `CancellationToken`.

- **Concept introduced, the accumulating-registration extension point.** `[Rubric §5, Vertical Slice]` assesses whether a feature's pieces cluster inside the boundary that owns them: the export document is assembled centrally, but each contribution is its own class behind one contract, so adding a source of personal data means adding and registering one section, not editing a central projection. The sections ADC and Store write themselves are classes of the Identity module, each calling the owning module's export service (for example `IUserEngagementExportService`), which gathers that module's data. `[Rubric §7, Microservices Readiness]`: a section may be backed by an in-process repository read or by a gRPC client to an extracted peer, and the export handler cannot tell the difference. `[Rubric §30, Compliance, Privacy and Data Governance]`: this is the mechanism by which "all personal data we hold about you" stays complete as modules are added, which is the obligation [ADR-076](https://ivanball.github.io/docs/adr/076-data-subject-export.html) exists to discharge. `[Rubric §29, Resilience]`: sections are explicitly **best-effort**, and the contract says so in its own remarks: a throwing section degrades to `Available = false` and the export still succeeds, because one unreachable peer must never deny a data subject the rest of their data.

- **Walkthrough**: two members.
  - `string SectionName { get; }`, the stable name the section is published under in the document ("Engagement", "Sales"). The doc calls it part of the contract rather than a label to reword, because it appears verbatim in the package a data subject reads.
  - `Task<UserDataExportSectionResult> ExportAsync(UserIdentifierType userId, CancellationToken cancellationToken = default)`. Its doc states the tolerance explicitly: throwing is permitted, and the handler degrades the section, but returning `UserDataExportSectionResult.Unavailable` is preferred where the reason is known.
  - Registration is a separate one-liner: `AddUserDataExportSection<TSection>()` does `TryAddScoped<TSection>()` plus `TryAddEnumerable(ServiceDescriptor.Scoped<IUserDataExportSection, TSection>())` (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Extensibility.cs`). `TryAddEnumerable` is the load-bearing call: registrations **accumulate** across modules while the same type registered twice is added once, and registration order becomes document order. The lifetime is **scoped**, so a section runs inside the request's unit of work and may take scoped dependencies.

- **Why it's built this way**: the alternative, a central export handler that reads every module's data, would couple the handler to every module's internals and would break the moment one of them was extracted into its own service. Fan-out over an injected `IEnumerable<IUserDataExportSection>` keeps the handler free of that knowledge: for another module's data a section depends only on that module's export contract, so extraction changes the implementation behind that contract (in-process or a gRPC adapter), not who contributes.

- **Where it's used**: injected as `IEnumerable<IUserDataExportSection>` into [`ExportUserDataHandlerBase<TUser, TQuery>`](#exportuserdatahandlerbasetuser-tquery). Implemented by Common's own [`RefreshSessionUserDataExportSection`](#refreshsessionuserdataexportsection), registered by `AddInfrastructure` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`); by ADC's [`EngagementUserDataExportSection`](group-24-identity-module.md#engagementuserdataexportsection), [`NotificationUserDataExportSection`](group-24-identity-module.md#notificationuserdataexportsection) and [`ConferenceUserDataExportSection`](group-24-identity-module.md#conferenceuserdataexportsection), registered in that order (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/DependencyInjection.cs`); and by Store's `SalesUserDataExportSection` and `CatalogUserDataExportSection`, registered in that order by its Identity module (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/IdentityModule.cs`). Three more implementations exist only as test doubles, `RecordingSection`, `ThrowingSection` and `CancellingSection` (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/ExportUserDataHandlerBaseTests.cs`); the last two pin the degradation contract.

- **Caveats / not-in-source**: whether a given section's peer is reachable in a given environment is a deployment fact, not a source fact. The source settles only that an unreachable peer degrades one section.

---

### BeginTwoFactorEnrollmentHandlerBase<TCommand>

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.TwoFactor` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/TwoFactor/BeginTwoFactorEnrollmentHandlerBase.cs` · Level 4 · class (abstract)

- **What it is**: the shared start-two-factor-enrollment workflow: load the account's two-factor state,
  refuse if already enabled, resolve the account's display name, mint a fresh TOTP secret, and start the
  enrollment in the store in protected form.

- **Depends on**: [`ITwoFactorService`](group-08-auth.md#itwofactorservice),
  [`ITwoFactorStore`](group-08-auth.md#itwofactorstore),
  [`ITwoFactorSecretProtector`](group-08-auth.md#itwofactorsecretprotector) and an `ILogger` as
  primary-constructor parameters; implements
  [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  closed over `Result<`[`TwoFactorSetupResponse`](group-08-auth.md#twofactorsetupresponse)`>`.
  `TCommand` is constrained to [`IUserScopedRequest`](#iuserscopedrequest), the narrowest of this
  family's command constraints: this workflow reads only the caller's id and carries no request payload.
  Its one audit line is a private source-generated `[LoggerMessage]` method, `TwoFactorEnrollmentStarted`, which is why the class is declared `partial`. Externals:
  `Microsoft.Extensions.Logging`.

- **Concept introduced: a fresh secret on every call, never a reuse.** An interrupted enrollment must not
  leave a secret live that somebody who saw the first QR code could still key an authenticator with, so
  `HandleAsync` never resumes a prior attempt: once its checks pass, it always calls
  `twoFactorService.GenerateSecret()`.

  `[Rubric §11: Security]` assesses secret-material handling. The account is checked for an
  already-enabled factor before a new secret is even generated; the store never receives the
  plaintext secret, only `secretProtector.Protect(secret)`; and the response carries the
  plaintext secret plus a provisioning URI built by the service, never anything the handler constructs
  itself. The class remarks state the rule: only the account owner gets the plaintext key,
  once, in the response.

- **Walkthrough**: one virtual member, one method and one abstract hook.
  - `HandlerName`: `protected virtual`, defaulting to `GetType().Name`, the same source-stamping
    pattern used by every other handler base in this family.
  - `HandleAsync(TCommand, CancellationToken)`: null-guards the command; loads the
    two-factor state, returning `Error.NotFound` when absent; returns a `Conflict`
    (`Authentication.TwoFactorAlreadyEnabled`) when already enabled; resolves the account
    label through the one abstract hook, failing `NotFound` when it comes back blank; generates the secret; starts the enrollment in the store with the protected
    secret, propagating its failure untouched; logs `TwoFactorEnrollmentStarted`; and returns the plaintext secret and provisioning URI.
  - `ResolveAccountNameAsync(UserIdentifierType, CancellationToken)`: `protected abstract`.
    The one app-specific step, because each app's `User` exposes its authenticator label (normally the
    email) differently.

- **Why it's built this way**: enrollment, confirmation, disablement and recovery-code regeneration are
  four small, independently-testable steps rather than one wide handler, so each app subclass only ever
  forwards the app-specific lookups its use case actually needs. Each step owns its log message as a
  private `[LoggerMessage]` method, so the message text lives beside the only code that emits it.
  Protecting the secret in the base rather than in each app's store means no app store can persist it
  in plaintext by omission; the default protector is the data-protection one registered by
  `AddTwoFactorAuthentication` (see [`DependencyInjection`](#dependencyinjection-1)).

- **Where it's used**: subclassed by Store's `BeginTwoFactorEnrollmentHandler`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/TwoFactor/BeginTwoFactorEnrollmentHandler.cs`);
  ADC and Helpdesk do not subclass it. Covered by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/TwoFactorHandlerBaseTests.cs` through a
  test subclass, and end to end with the real protector by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Auth/TwoFactor/TwoFactorSecretProtectionEndToEndTests.cs`.

- **Caveats**: the plaintext secret is returned to the caller in the response; it is up to the transport
  (HTTPS) and the client to keep it confidential in transit, nothing in this handler encrypts the
  response further.

---

### ConfirmTwoFactorEnrollmentHandlerBase<TCommand>

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.TwoFactor` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/TwoFactor/ConfirmTwoFactorEnrollmentHandlerBase.cs` · Level 4 · class (abstract)

- **What it is**: the shared confirm-enrollment workflow: refuse an account whose factor is already
  active, verify the caller's first TOTP code against the pending secret under a failed-attempt budget,
  generate a batch of recovery codes, and persist the completed enrollment.

- **Depends on**: `ITwoFactorService`, [`ITwoFactorAuthenticator`](group-08-auth.md#itwofactorauthenticator),
  [`ITwoFactorStore`](group-08-auth.md#itwofactorstore),
  [`ILoginProtectionService`](group-08-auth.md#iloginprotectionservice) and an `ILogger`;
  implements
  [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  over `Result<TwoFactorRecoveryCodesResponse>`. `TCommand` is an
  [`IUserScopedCommand<out TRequest>`](#iuserscopedcommandout-trequest) carrying a `TwoFactorCodeRequest`. Also uses [`TwoFactorErrors`](group-08-auth.md#twofactorerrors) and
  [`TwoFactorAttemptKey`](#twofactorattemptkey), and logs through a private source-generated
  `[LoggerMessage]` method, `TwoFactorEnabled`, hence the `partial` declaration.

- **Concept introduced: the pending secret has to still be there to confirm against, and a wrong code
  costs budget.** The handler reads the state the Begin step wrote and fails with
  `TwoFactorErrors.TwoFactorEnrollmentMissing` when there is no secret, treating an empty or zero-length
  secret the same as a missing one (`TwoFactorSecret is not { Length: > 0 } secret`), so a
  confirm call that races an unstarted enrollment cannot verify against a blank value. A secret that is
  still stored on an already-active account is refused with an `Authentication.TwoFactorAlreadyEnabled`
  conflict, because the secret stays stored after enrollment and a time-based code alone would
  otherwise mint a fresh recovery set (SECURITY M228, in the type's remarks). The code is checked through
  `ITwoFactorAuthenticator.VerifyEnrollmentCodeAsync`, so its time step is accepted once;
  a wrong code increments the per-account counter, the lockout is checked before verifying, and success resets the counter, the same way a wrong current password counts in the
  change-password workflow ([ADR-029](https://ivanball.github.io/docs/adr/029-authentication-brute-force-protection.html)).
  All three counter calls use the client-address overloads with `clientIpAddress: null`: the key is the signed-in user's id, not an address anyone can name, so the failures count in
  the account's shared "unknown network" bucket (described in the remarks of
  `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/ILoginProtectionService.cs`) and in the
  per-account scope every failure also counts in.

  `[Rubric §11: Security]` assesses brute-force resistance on secondary credentials. A stolen-token
  holder cannot enumerate six-digit codes through this endpoint without hitting the exponential lockout.
  `[Rubric §1: SOLID]` assesses open/closed. Verification and persistence (`CompleteEnrollmentAsync`)
  are delegated to collaborators, so the handler itself contains no cryptographic logic.

- **Walkthrough**: one virtual member and one method.
  - `HandlerName`.
  - `HandleAsync(TCommand, CancellationToken)`: null-guard; load state and fail on a
    missing/empty secret; refuse an already-enabled account; derive the counter key and fail with the lockout errors if locked out; verify the submitted code, on failure increment the counter and return `TwoFactorErrors.TwoFactorInvalid`; reset the counter; generate recovery codes; complete the enrollment with
    their hashes; log `TwoFactorEnabled`; return the plaintext codes to the caller
    once, in the response.

- **Why it's built this way**: the first set of recovery codes is generated and stored in the same call
  that activates the factor, so an account is never left with the second factor on and no way back in.
  The plaintext is returned only in this response, because the store receives only the hashes; an owner
  who loses the codes gets a new set through
  [`RegenerateRecoveryCodesHandlerBase<TCommand>`](#regeneraterecoverycodeshandlerbasetcommand).

- **Where it's used**: subclassed by Store's `ConfirmTwoFactorEnrollmentHandler`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/TwoFactor/ConfirmTwoFactorEnrollmentHandler.cs`);
  ADC and Helpdesk do not subclass it. Tested together with
  [`BeginTwoFactorEnrollmentHandlerBase<TCommand>`](#begintwofactorenrollmenthandlerbasetcommand) by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/TwoFactorHandlerBaseTests.cs`, each
  through its own test subclass over a shared test command, and end to end with the real protector by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Auth/TwoFactor/TwoFactorSecretProtectionEndToEndTests.cs`.

- **Caveats**: a failed `VerifyEnrollmentCodeAsync` does not clear the pending secret, so the caller
  can retry with a fresh code from the same authenticator entry without restarting enrollment.

---

### DisableTwoFactorHandlerBase<TCommand>

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.TwoFactor` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/TwoFactor/DisableTwoFactorHandlerBase.cs` · Level 4 · class (abstract)

- **What it is**: the shared turn-off-two-factor workflow: check the per-account lockout, challenge the
  submitted code against the active factor, and disable it in the store only when the challenge succeeds.

- **Depends on**: [`ITwoFactorAuthenticator`](group-08-auth.md#itwofactorauthenticator),
  [`ITwoFactorStore`](group-08-auth.md#itwofactorstore),
  [`ILoginProtectionService`](group-08-auth.md#iloginprotectionservice) and an `ILogger`;
  implements
  [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  over [`Result`](group-01-result-error-handling.md#result). `TCommand` is an
  [`IUserScopedCommand<out TRequest>`](#iuserscopedcommandout-trequest) carrying a `TwoFactorCodeRequest`. Also uses [`TwoFactorErrors`](group-08-auth.md#twofactorerrors) and
  [`TwoFactorAttemptKey`](#twofactorattemptkey), and logs through a private source-generated
  `[LoggerMessage]` method, `TwoFactorDisabled`, hence the `partial` declaration.

- **Concept introduced: a distinguishable not-enrolled outcome, behind a lockout.** `ChallengeAsync`
  returns a `Result<TwoFactorOutcome>`, and the handler treats `NotEnrolled` as a distinct failure
  (`TwoFactorErrors.TwoFactorNotEnrolled`) rather than an idempotent
  success: the caller just presented a code, and the code was never actually checked against anything,
  so the response says so rather than silently agreeing. Ahead of the challenge the handler consults the
  lockout for the account's counter key; a challenge failure whose error code is
  `TwoFactorErrors.TwoFactorInvalidCode` increments the counter, and a good challenge resets it. That is the M228 hardening: a wrong code counts against the per-account second-factor
  budget, on its own counter, the same way a wrong current password counts in the change-password
  workflow
  ([ADR-029](https://ivanball.github.io/docs/adr/029-authentication-brute-force-protection.html)).
  Each counter call passes `clientIpAddress: null` because the key is the
  signed-in user's id rather than an address anyone can name, so the failures land in the account's
  shared "unknown network" bucket and in the per-account scope every failure also counts in.

  `[Rubric §11: Security]` assesses whether the disable path itself is gated. This handler
  cannot disable two-factor without a successful code challenge, and a stolen-token holder cannot guess codes here without
  hitting the lockout, so an attacker who only has the session cookie (and neither the authenticator nor
  an unused recovery code, which the challenge also accepts and spends) cannot turn protection off.

- **Walkthrough**: one virtual member and one method.
  - `HandlerName`.
  - `HandleAsync(TCommand, CancellationToken)`: null-guard; derive the counter key
    and return the lockout failure when locked out; challenge the code, counting a
    wrong-code failure and returning the challenge errors; the `NotEnrolled` outcome fails
    distinctly; reset the counter; `DisableAsync`, returning its failure
    unchanged; log `TwoFactorDisabled`; return success.

- **Why it's built this way**: the challenge/store split mirrors the enrollment pair:
  `ITwoFactorAuthenticator` owns the live code check, `ITwoFactorStore` owns the persisted state, and
  this handler only sequences the two.

- **Where it's used**: subclassed by Store's `DisableTwoFactorHandler`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/TwoFactor/DisableTwoFactorHandler.cs`);
  ADC and Helpdesk do not subclass it. Covered by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/TwoFactorHandlerBaseTests.cs`.

- **Caveats**: the handler does not clear previously issued recovery codes itself; clearing the secret
  and the recovery codes is `ITwoFactorStore.DisableAsync`'s documented contract
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/TwoFactor/ITwoFactorStore.cs`), carried
  out by the app's store and not visible from this handler.

---

### RegenerateRecoveryCodesHandlerBase<TCommand>

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.TwoFactor` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/TwoFactor/RegenerateRecoveryCodesHandlerBase.cs` · Level 4 · class (abstract)

- **What it is**: the shared regenerate-recovery-codes workflow: check the per-account lockout, challenge
  the submitted code, then replace the account's whole recovery-code set.

- **Depends on**: [`ITwoFactorAuthenticator`](group-08-auth.md#itwofactorauthenticator),
  [`ITwoFactorService`](group-08-auth.md#itwofactorservice),
  [`ITwoFactorStore`](group-08-auth.md#itwofactorstore),
  [`ILoginProtectionService`](group-08-auth.md#iloginprotectionservice) and an `ILogger`, the widest primary constructor of the four TwoFactor bases (tied with the
  confirm-enrollment base); implements
  [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  over `Result<TwoFactorRecoveryCodesResponse>`. `TCommand` is an
  [`IUserScopedCommand<out TRequest>`](#iuserscopedcommandout-trequest) carrying a `TwoFactorCodeRequest`. Uses [`TwoFactorAttemptKey`](#twofactorattemptkey) and logs through a private
  source-generated `[LoggerMessage]` method, `TwoFactorRecoveryCodesRegenerated`, hence the
  `partial` declaration.

- **Concept introduced: regeneration replaces, it does not append, and it is not a code oracle.**
  `ReplaceRecoveryCodesAsync` takes the freshly generated hash set and is expected to overwrite whatever
  codes existed before, so a code from a batch the caller regenerated away is no longer valid,
  closing off an old code that may have leaked. A wrong code counts against the per-account budget
  (M228, [ADR-029](https://ivanball.github.io/docs/adr/029-authentication-brute-force-protection.html)),
  so the endpoint is not an unthrottled code oracle for a stolen-token holder. As in the disable path,
  every counter call passes `clientIpAddress: null`: the key is the signed-in
  user's id, so the failures count in the account's shared "unknown network" bucket and in the
  per-account scope.

  `[Rubric §11: Security]` assesses whether the regenerate path is itself gated the same way disable is:
  the lockout check and a live code challenge, with the same `NotEnrolled` distinct failure,
  have to succeed first.

- **Walkthrough**: one virtual member and one method.
  - `HandlerName`.
  - `HandleAsync(TCommand, CancellationToken)`: null-guard; derive the counter key and
    return the lockout failure when locked out; challenge, counting a wrong-code
    failure; the `NotEnrolled` outcome fails distinctly; reset the counter;
    generate a new code batch; replace them in the store, propagating a failure
    untouched; log `TwoFactorRecoveryCodesRegenerated`; return the new plaintext codes.

- **Why it's built this way**: it shares the challenge-then-store shape with
  [`DisableTwoFactorHandlerBase<TCommand>`](#disabletwofactorhandlerbasetcommand) and the
  generate-then-persist shape with
  [`ConfirmTwoFactorEnrollmentHandlerBase<TCommand>`](#confirmtwofactorenrollmenthandlerbasetcommand),
  because regeneration is genuinely the union of the two operations.

- **Where it's used**: subclassed by Store's `RegenerateRecoveryCodesHandler`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/TwoFactor/RegenerateRecoveryCodesHandler.cs`);
  ADC and Helpdesk do not subclass it. Covered by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/TwoFactorHandlerBaseTests.cs`.

- **Caveats**: as with
  [`ConfirmTwoFactorEnrollmentHandlerBase<TCommand>`](#confirmtwofactorenrollmenthandlerbasetcommand), the
  plaintext codes are returned exactly once, in this response; the store keeps only their hashes.

---

### UserSessionExportDTO
> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.ExportUserData` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ExportUserData/RefreshSessionUserDataExportSection.cs` · Level 5 · record (sealed)

- **What it is**: one sign-in session as the data subject receives it in the export: when it was issued, when it expires or was revoked and why, and the client and device details recorded for it, with no token hash.

- **Depends on**: [`RefreshSession`](group-08-auth.md#refreshsession) (the stored row it projects), [`PiiAttribute`](group-02-domain-building-blocks.md#piiattribute) (applied as `[property: Pii]`) and [`UtcDateTimeExtensions`](group-08-auth.md#utcdatetimeextensions) (`AsUtc`, imported).

- **Concept**: the export-side projection that keeps credentials material out of a portability document. It applies the `[Pii]` marking taught in the primer (ADR-005) the same way [`RefreshSession`](group-08-auth.md#refreshsession) does, so a log redactor masks the client and device members. `[Rubric §30, Compliance, Privacy and Data Governance]` assesses whether personal data is identified and handled deliberately: every member here is either a timestamp, the revocation reason, or a `[Pii]`-marked client or device field, and the token hash and the successor's token hash are simply not members.

- **Walkthrough**: a positional sealed record of thirteen members: `CreatedAt`, `ExpiresAt`, nullable `RevokedAt` and `RevocationReason`, then nine nullable `[Pii]` strings (`IpAddress`, `UserAgent`, `DeviceId`, `DeviceName`, `DeviceModel`, `DeviceManufacturer`, `DevicePlatform`, `DeviceFormFactor`, `DeviceType`). The one member is the static factory `From(RefreshSession)`, which null-guards its argument, passes the three instants through `AsUtc()`, and copies the remaining fields one for one, mapping the row's `ReasonRevoked` onto `RevocationReason`. `AsUtc` keeps a UTC value, converts a local one, and stamps an unspecified one as UTC rather than converting it (`MMCA.Common/Source/Core/MMCA.Common.Shared/Time/UtcDateTimeExtensions.cs`); the nullable overload carries `RevokedAt` through as null while the session is live.

- **Why it's built this way**: a dedicated export shape, rather than serializing the stored row, makes "never a secret" structural: a field added to [`RefreshSession`](group-08-auth.md#refreshsession) does not reach the data subject until someone adds it here. The instants are stamped UTC per field because a value read back from SQL Server or SQLite arrives with an unspecified kind and would serialize with no zone marker, leaving the subject unable to tell which clock it is on; it is deliberately not a global converter, since an app's own export sections may hold wall-clock times.

- **Where it's used**: produced only by [`RefreshSessionUserDataExportSection`](#refreshsessionuserdataexportsection); pinned by `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/UseCases/ExportUserData/RefreshSessionUserDataExportSectionTests.cs`.

---

### RefreshSessionUserDataExportSection
> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.ExportUserData` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ExportUserData/RefreshSessionUserDataExportSection.cs` · Level 7 · class (sealed)

- **What it is**: the framework's own data-subject export section: the account's sign-in sessions, published as the `SignInSessions` section of the export document, so the access and portability export covers the session metadata the framework itself stores.

- **Depends on**: [`IRefreshSessionStore`](group-08-auth.md#irefreshsessionstore) (primary-constructor parameter), [`IUserDataExportSection`](#iuserdataexportsection) (the contract it implements), [`UserDataExportSectionResult`](#userdataexportsectionresult) and [`UserSessionExportDTO`](#usersessionexportdto).

- **Concept**: a contributor to the best-effort fan-out taught under [`ExportUserDataHandlerBase<TUser, TQuery>`](#exportuserdatahandlerbasetuser-tquery), shipped by the framework rather than an app. `[Rubric §30, Compliance, Privacy and Data Governance]`: it exports every row, revoked and expired included, because a revoked row still carries the IP address, user agent and device fields captured at issue time, so leaving it out would export less than the store holds; and it never exports a token hash.

- **Walkthrough**:
  - `Name`: `public const string` `"SignInSessions"`, returned by `SectionName`.
  - `ExportAsync(UserIdentifierType, CancellationToken)`: reads every session for the account through `IRefreshSessionStore.GetAllByUserAsync` (the store contract returns them oldest first, `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/IRefreshSessionStore.cs`), projects each through `UserSessionExportDTO.From`, and returns `UserDataExportSectionResult.Complete`. It does no error handling of its own: a store failure propagates and the handler's `RunSectionAsync` degrades the section.

- **Why it's built this way**: the refresh-session rows are framework data, so the framework contributes their export rather than asking every app to write the same section ([ADR-076](https://ivanball.github.io/docs/adr/076-data-subject-export.html), [ADR-097](https://ivanball.github.io/docs/adr/097-multi-device-refresh-sessions.html)).

- **Where it's used**: registered by `AddInfrastructure` through `AddUserDataExportSection<RefreshSessionUserDataExportSection>()` beside the refresh-session store (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), so every host that issues sessions exports them with no app code; the comment notes it is inert on a host with no export handler, because nothing resolves the section there. Tested by `RefreshSessionUserDataExportSectionTests` and the registration check in `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/DependencyInjectionInfrastructureTests.cs`.

---

### ExportUserDataHandlerBase<TUser, TQuery>
> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.ExportUserData` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ExportUserData/ExportUserDataHandlerBase.cs` · Level 8 · class (abstract partial, generic)

- **What it is**: the shared data-subject export workflow (GDPR/CCPA access and portability). It authorizes the caller, loads the account read-only, asks the subclass for the app's own snapshot of that account, fans out best-effort over every registered [`IUserDataExportSection`](#iuserdataexportsection), and assembles one JSON-ready package the data subject can be handed.

- **Depends on**: [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) and, through it, [`IReadRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#ireadrepositorytentity-tidentifiertype); [`IUserDataExportSection`](#iuserdataexportsection) (injected as an `IEnumerable`); [`IUserOwnedRequest`](#iuserownedrequest) (the `TQuery` constraint) and [`UserOwnershipRule`](#userownershiprule); [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype) (the `TUser` constraint); [`IQueryHandler<in TQuery, TResult>`](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult) (the contract it implements); [`Result`](group-01-result-error-handling.md#result) / [`Error`](group-01-result-error-handling.md#error); the Shared-layer DTOs [`UserDataExportDTO`](group-08-auth.md#userdataexportdto) and [`UserDataExportSectionDTO`](group-08-auth.md#userdataexportsectiondto) (`MMCA.Common/Source/Core/MMCA.Common.Shared/Privacy/UserDataExportDTO.cs`); and [`UserDataExportSectionDefaults`](#userdataexportsectiondefaults). [`IAuditTrailWriter`](group-05-cqrs-pipeline.md#iaudittrailwriter) is injected through the primary constructor too and records each completed export. Externals: `TimeProvider` and `ILogger` (both injected through the primary constructor), plus the `[LoggerMessage]` source generator from `Microsoft.Extensions.Logging` for its one private log method.

- **Concept introduced, the template-method handler that owns the workflow and delegates only what is genuinely app-specific.** `[Rubric §2, Design Patterns]` assesses deliberate pattern use: this is Template Method applied to a use case, with three workflow extension points (one abstract role check, one abstract projection, one virtual tail), plus the overridable `HandlerName`, and everything else fixed. `[Rubric §15, Best Practices & Code Quality]`: the workflow, the access record included, lives once in the base, leaving each subclass with the two decisions that actually differ. `[Rubric §30, Compliance, Privacy and Data Governance]`: the assembled document is **PII by design**, so its class doc states it must never be logged or cached, and notes that the caching query decorator is not applicable because the query implements no [`IQueryCacheable`](group-05-cqrs-pipeline.md#iquerycacheable); and every completed export leaves an access record on the audit trail that carries identifiers only, never the exported content. `[Rubric §29, Resilience]`: the fan-out degrades per section rather than failing, since a data-subject request carries a legal deadline ([ADR-076](https://ivanball.github.io/docs/adr/076-data-subject-export.html)). `[Rubric §14, Testability]`: because authorization arrives inside the query and time arrives as `TimeProvider`, the whole workflow is exercised with mocks and no host (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/ExportUserDataHandlerBaseTests.cs`).

- **Walkthrough**
  - **Shape and constraints**: a primary-constructor `abstract partial` class (partial so the logging source generator can supply the body of its private log method) taking `IUnitOfWork`, `IEnumerable<IUserDataExportSection>`, `IAuditTrailWriter`, `TimeProvider`, and `ILogger`, implementing `IQueryHandler<TQuery, Result<UserDataExportDTO>>`, with `TUser : AuditableAggregateRootEntity<UserIdentifierType>` and `TQuery : IUserOwnedRequest`.
  - **`CurrentFormatVersion = "1.0"`** is stamped into the envelope. Its doc is precise about scope: it versions the *envelope only*, so an app changing its own subject or section payloads does not move it.
  - **`ExportedAuditOperation = "Exported"`** is the operation name written to the audit trail for every completed export, against the exported account's type and id with the caller as the actor.
  - **`UnitOfWork`** is exposed `protected` purely so a subject-snapshot override can read further aggregates. **`HandlerName`** is `virtual` and defaults to `GetType().Name`, so an app subclass named `ExportUserDataHandler` reports that name in the error payload.
  - **`HandleAsync`**. It null-guards the query, then runs the ownership gate through [`UserOwnershipRule.CheckOwnership`](#userownershiprule) with `HasExportPrivilege(query.CurrentUserRole)` and the code `"User.ExportForbidden"`, failing fast on rejection.
  - **The read**: `unitOfWork.GetReadRepository<TUser, UserIdentifierType>()` then `GetByIdAsync`. This is a query handler that never calls the unit of work's `SaveChangesAsync`, so it takes the read repository. The class doc calls the load a no-tracking read, but the single-argument `GetByIdAsync` it calls queries the tracked set (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs`); the untracked by-id read is the overload with includes and `asTracking: false`. A missing account returns `Error.NotFound.WithSource(HandlerName).WithTarget(typeof(TUser).Name)`.
  - **The subject snapshot**: one `await` on the abstract `BuildSubjectSnapshotAsync`.
  - **The fan-out**: a plain `foreach` over the injected sections, awaited one at a time. The comment states both reasons: sections share the scoped unit of work and its `DbContext`, which is not thread-safe, and registration order is the published order of the document. This is the one place where the obvious "parallelize the I/O" instinct is wrong.
  - **The envelope**: `FormatVersion`, `GeneratedOn = timeProvider.GetUtcNow()`, `UserId`, the subject, and the section envelopes.
  - **The access record**: `auditTrailWriter.RecordAsync` with the account type's full name, the account id formatted invariantly, `ExportedAuditOperation`, and `query.CurrentUserId` as the actor, so an export of someone else's account reads as such. It runs before the package is handed back, and a failure to write it fails the export: the class remarks state that personal data is not released without its access record, that the write is inert in a host whose trail is off, and that a refused or not-found request records nothing. The trail writer's save is its own, of its own row, so the handler still never saves through the unit of work.
  - **The tail**: `OnExportCompletedAsync`, then `Result.Success(export)`.
  - **`RunSectionAsync`** is the degradation boundary. It calls the section, copies the four result fields into a [`UserDataExportSectionDTO`](group-08-auth.md#userdataexportsectiondto), and catches with the filter `when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)`, so **only the caller's cancellation is not degradation**: an `OperationCanceledException` while the caller's token is cancelled propagates as cancellation. A section's own timeout (an `HttpClient.Timeout`, or a linked token, surfacing as an `OperationCanceledException` while the caller's token is still live) is a contributor failure like any other and degrades just that section. On any caught exception it logs the full exception through its own private source-generated `ExportSectionUnavailable` (`LogLevel.Warning`, with the template "Data-subject export section {Section} unavailable for user {UserId}; export continues with Available=false") and returns an envelope with `Available = false` and the generic [`UserDataExportSectionDefaults.UnavailableReason`](#userdataexportsectiondefaults): detail to the log, nothing internal to the subject.
  - **The three extension points**: `HasExportPrivilege(string?)` (abstract), the role that bypasses ownership; `BuildSubjectSnapshotAsync(TUser, TQuery, CancellationToken)` (abstract), which fields of the account are portable personal data, asynchronous and given the query because an app may need to read a second owned aggregate; and `OnExportCompletedAsync(...)` (virtual, defaulting to `Task.CompletedTask`), the app's tail for extras such as a metric or a notification, run after the access record is written, documented as not mutating the export and as owning its own failures because the export has already succeeded.

- **Why it's built this way**: [ADR-076](https://ivanball.github.io/docs/adr/076-data-subject-export.html) records the decision, and the shape deliberately mirrors [`DeleteUserHandlerBase<TUser, TCommand>`](#deleteuserhandlerbasetuser-tcommand): the same ownership gate through the same helper, the same privileged-role hook. The credential fields are excluded from the snapshot by contract: a password hash and salt and an external-provider key are secrets, not portable personal data. Refresh-token material is not the subject snapshot's concern at all: sign-in sessions reach the export through the framework's own [`RefreshSessionUserDataExportSection`](#refreshsessionuserdataexportsection), which projects every session without its token hash. The degraded-section log is `Warning`, not `Error`, on purpose: a degraded section is an expected, handled outcome of a best-effort fan-out and the request itself still succeeds. Declaring that log method on the class itself keeps it next to the only call site, while the log category is whatever `ILogger` the app subclass passes to the primary constructor.

- **Where it's used**: subclassed in the Identity Application assembly of each app that ships the export (Helpdesk has none), where the convention scanner picks the concrete subclass up as an ordinary `IQueryHandler` with no extra registration (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.ModuleScanning.cs`, and the point is spelled out in the export-section registration doc at `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Extensibility.cs`). ADC's `ExportUserDataHandler` closes it over `User` and `ExportUserDataQuery` and overrides only the two abstract members, with `UserRole.IsOrganizer` as the privilege check (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ExportUserData/ExportUserDataHandler.cs`), passing the base all five constructor arguments, `IAuditTrailWriter` included. Store's overrides the same two members with `UserRole.IsAdmin`, and its snapshot also reads the linked `Customer` profile through the inherited `UnitOfWork` (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ExportUserData/ExportUserDataHandler.cs`). Behaviour is pinned by `ExportUserDataHandlerBaseTests`, including a section that throws, the caller cancelling during a section, which propagates, a section timing out on its own while the caller's token is live, which degrades only that section, the access record written with the caller as actor, and an export that fails when the record cannot be written.

- **Caveats / not-in-source**: the framework also ships an abstract `[FeatureGate]`-d endpoint, [`DataExportControllerBase<TQuery>`](group-12-api-hosting-mapping.md#dataexportcontrollerbasetquery) (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Privacy/DataExportControllerBase.cs`), which ADC's [`UsersDataExportController`](group-24-identity-module.md#usersdataexportcontroller) and Store's controller of the same name (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/UsersDataExportController.cs`) subclass over this handler, each supplying only the route and its own query type through the `CreateQuery` override.

---

### RedeemSignInLinkHandlerBase<TUser, TCommand>

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.SignInLinks` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/SignInLinks/RedeemSignInLinkHandlerBase.cs` · Level 8 · class (abstract, partial)

- **What it is**: the shared redeem-a-sign-in-link workflow (ADR-116). It spends the single-use
  token, resolves the account behind the address (creating it when an invitation allows), marks the
  address confirmed, and opens a session through
  [`IAuthenticationService`](group-08-auth.md#iauthenticationservice).

- **Depends on**: five primary-constructor parameters:
  [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork),
  [`ISignInLinkTokenService`](group-08-auth.md#isigninlinktokenservice),
  [`IAuthenticationService`](group-08-auth.md#iauthenticationservice),
  `IOptions<`[`SignInLinkSettings`](group-08-auth.md#signinlinksettings)`>` and a plain `ILogger`.
  Implements [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  closed over `TCommand` and `Result<`[`AuthenticationResponse`](group-08-auth.md#authenticationresponse)`>`. Constraints: `TUser` is an
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  over `UserIdentifierType` that is also an
  [`IEmailIdentifiedUser`](group-08-auth.md#iemailidentifieduser), which is what lets the
  workflow find the account by address itself through
  [`UserEmailLookup`](#useremaillookup) (typeparam doc), and `TCommand` is an
  [`IRedeemSignInLinkCommand`](#iredeemsigninlinkcommand). Also uses
  [`Email`](group-02-domain-building-blocks.md#email),
  [`SignInLinkGrant`](group-08-auth.md#signinlinkgrant),
  [`SignInLinkProfile`](group-08-auth.md#signinlinkprofile),
  [`SignInLinkErrors`](group-08-auth.md#signinlinkerrors),
  [`Error`](group-01-result-error-handling.md#error) and
  [`AuthErrorCodes`](group-08-auth.md#autherrorcodes) (the concurrent-insert conflict),
  [`IEmailConfirmableUser`](group-08-auth.md#iemailconfirmableuser),
  [`IAuthUser`](group-08-auth.md#iauthuser),
  [`PasswordCredential`](group-08-auth.md#passwordcredential) and
  [`IPasswordClearableUser`](group-08-auth.md#ipasswordclearableuser). Externals:
  `Microsoft.Extensions.Options` and `Microsoft.Extensions.Logging` (source-generated
  `[LoggerMessage]`).

- **Concept introduced: spend the proof before you look anything up.** The token is validated and
  consumed before the account is resolved, so a caller with no valid token
  learns nothing about whether an address holds an account; every rejection up to and including the
  spend collapses to one invalid-link error through `Rejected` (class remarks).
  `[Rubric §11: Security]` assesses account-enumeration and credential-handling exposure. Beyond
  the token-first order, the audit lines carry no address, and an unconfirmed account
  that holds password material has its refresh sessions revoked and its password removed when a
  link confirms it, because the link proves the mailbox, not the password set on that account.
  `[Rubric §15: Best Practices & Code Quality]` assesses whether shared behavior has one owner.
  The app supplies only the optional extension points (the address lookup is the framework's own);
  the order of spend, resolve, confirm and sign-in lives once here.

- **Walkthrough**: three protected members, three extension points, one public method.
  - `UnitOfWork`, `Settings` and `HandlerName` (the `GetType().Name`
    default reported as the error `source`).
  - `HandleAsync(TCommand, CancellationToken)`: null-guards the command; rejects when
    `Settings.Enabled` is false or the address is malformed; calls
    `ValidateAndConsumeAsync` and rejects a refused token; resolves the account; runs `OnEmailOwnershipProvedAsync` with the resolved account's
    `ConfirmedByThisRedemption` flag; then opens the session with
    `SignInVerifiedEmailOwnerAsync(user.Id, command.IpAddress, command.UserAgent, ...)`
    and logs the purpose on success.
  - `ProvisionUser` (virtual): default returns the invalid-link failure, so account
    creation through a link is opt-in per app.
  - `OnUserProvisionedAsync` and `OnEmailOwnershipProvedAsync(TUser, SignInLinkGrant,
    bool confirmedByThisRedemption, CancellationToken)`: virtual no-op post-save
    extension points. The flag is `true` only when this redemption moved an `IEmailConfirmableUser`
    from unconfirmed to confirmed, so an app can announce the proof exactly once.
  - `ResolveAccountAsync` (private): looks the address up untracked through the read
    repository's `FindUntrackedByEmailAsync` and hands a miss to `ProvisionAccountAsync`; with an account, reloads it tracked through `GetRepository`,
    refuses if it is no longer resolvable, returns it unconfirmed-by-this-redemption when
    it is already confirmed or not confirmable, and otherwise confirms it through
    `ConfirmExistingAccountAsync`.
  - `ProvisionAccountAsync` (private): refuses unless the grant carries a profile; calls `ProvisionUser` and returns its failure as is; records whether
    the new account was unconfirmed and confirms it; adds the account and saves
    inside a `try`, then calls `OnUserProvisionedAsync` and logs
    `AccountProvisioned`. The lookup in `ResolveAccountAsync` is a check-then-act, so two
    redemptions of one invitation (a double tap, a retry), or an invitation racing a registration,
    can both find no account, and the loser fails only at the save on the unique email index. The catch is a general `catch (Exception)` under a `CA1031` suppression,
    because the persistence exception type is not visible from the Application layer.
    It re-checks the address through `AddressNowHasAccountAsync` (an untracked
    `FindUntrackedByEmailAsync` with `CancellationToken.None`, so a cancelled save can still be
    classified) and, when an account now exists, logs the rejection and returns
    `Error.Conflict(AuthErrorCodes.EmailAlreadyExists, ...)`; anything else rethrows. It returns the conflict rather than continuing on this unit of work, because the failed
    insert stays tracked and the session save that follows would re-issue it.
  - `ConfirmExistingAccountAsync` (private): an account with no stored password is just
    confirmed and saved; a password account whose type is not `IPasswordClearableUser`
    is refused before any mutation; otherwise sessions are revoked first,
    then `ClearPassword` and the confirming save.
  - `ConfirmAndSaveAsync`, `IsUnconfirmed` and `ConfirmIfNeeded`:
    confirm then save, the unconfirmed test, or a no-op success for a type that is not confirmable.

- **Why it's built this way**: the redeem path is the one that turns a mailbox proof into a session,
  so the ordering decisions (spend first, revoke before mutate, refuse before mutate) are the part
  worth not re-deriving per app; the comments state why each step precedes
  the next. The concurrent-insert recovery is the same one registration uses, so a
  lost race answers with the email conflict instead of an unhandled persistence error. Sign-in links are part of the opt-in identity completions
  ([ADR-116](https://ivanball.github.io/docs/adr/116-identity-completions-opt-in.html)), and the
  `Enabled` gate keeps a host that has not turned them on answering the generic refusal.

- **Where it's used**: subclassed by ADC's `RedeemSignInLinkHandler`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/RedeemSignInLink/RedeemSignInLinkHandler.cs`),
  which passes the base its five constructor arguments and overrides the three extension
  points: `ProvisionUser`, `OnUserProvisionedAsync` and the four-parameter
  `OnEmailOwnershipProvedAsync` with the confirmation flag; the address lookup is the
  base's own. Consumed through the
  closed `ICommandHandler<TRedeemCommand, Result<AuthenticationResponse>>` by
  [`SignInLinkControllerBase<TSendCommand, TRedeemCommand>`](group-12-api-hosting-mapping.md#signinlinkcontrollerbasetsendcommand-tredeemcommand)
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/SignInLinks/SignInLinkControllerBase.cs`).
  Pinned by `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/SignInLinkHandlerBaseTests.cs`,
  including an invitation whose insert loses a race and returns the email conflict,
  and through test subclasses such as `PasswordAccountRedeemHandler<TUser>`.

- **Caveats**: the token is spent before the account is resolved, so a redemption that fails later
  (no account and no invitation profile, a refused password account, an invitation that loses the
  concurrent-insert race) still consumes the link. After a lost race the caller signs in to the account
  that now exists; a new link does not help a refused password account, which the same check refuses
  again, and does help after a transient fault such as a failed save. An app that overrides `ProvisionUser` returns an unsaved account: the
  workflow adds and saves it.

---

### SendSignInLinkHandlerBase<TUser, TCommand>

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.SignInLinks` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/SignInLinks/SendSignInLinkHandlerBase.cs` · Level 8 · class (abstract, partial)

- **What it is**: the shared email-me-a-sign-in-link workflow (ADR-116): resolve the account behind
  the address, mint a short-lived single-use token, and email the link. With the feature enabled the
  handler runs on two paths for one request: the inline dispatch only schedules the command as an internal
  command (ADR-114) and answers `Result.Success()`, and the scheduled execution does the work; disabled, it answers success and schedules
  nothing.

- **Depends on**: six primary-constructor parameters:
  [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork),
  [`ISignInLinkTokenService`](group-08-auth.md#isigninlinktokenservice),
  [`IEmailSender`](group-10-notifications.md#iemailsender),
  [`IInternalCommandScheduler`](#iinternalcommandscheduler),
  `IOptions<`[`SignInLinkSettings`](group-08-auth.md#signinlinksettings)`>` and a plain `ILogger`.
  Implements [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  closed over `TCommand` and `Result`. Constraints: `TUser` is an
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  over `UserIdentifierType` that is also an `IEmailIdentifiedUser`, so the workflow finds
  the account by address itself through `UserEmailLookup` (typeparam doc); `TCommand` is an
  [`ICommandWithRequest<out TRequest>`](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest)
  closed over [`SendSignInLinkRequest`](group-08-auth.md#sendsigninlinkrequest) AND an
  [`IInternalCommand`](#iinternalcommand), because the inline dispatch schedules it; the
  typeparam doc asks the app to give the record an
  [`InternalCommandNameAttribute`](#internalcommandnameattribute). Reads
  [`InternalCommandExecution`](#internalcommandexecution)`.IsActive` to tell the two paths apart. Also uses [`Email`](group-02-domain-building-blocks.md#email),
  [`SignInLinkPurpose`](group-08-auth.md#signinlinkpurpose) and
  [`UserEmailResources`](#useremailresources). Externals: `Microsoft.Extensions.Options`,
  `Microsoft.Extensions.Logging` (`[LoggerMessage]`) and `System.Net.WebUtility`.

- **Concept introduced: success-always as anti-enumeration, with the work moved off the request.**
  The inline dispatch never looks the address up: with the feature enabled it writes one queue row and
  answers success, and with it disabled it answers success and schedules nothing (class remarks, the same rule `ForgotPasswordHandlerBase` follows). The one failure it can return is a
  failure to write the row, which does not depend on the address.
  `[Rubric §11: Security]` assesses account-enumeration exposure. Because the lookup, the token and
  the send all happen in the scheduled execution, neither the answer nor its timing carries a signal
  about which addresses hold accounts. On that path a malformed address, an address with
  no account and a throttled token request complete the row without an
  email; the no-account extension point runs inside `NotifyNoAccountAsync`, which
  swallows and logs anything it throws other than a cancellation; and the audit lines carry no address. The token is issued on the scheduled path because nothing needs it before the
  response and a queue row must not carry the raw credential.
  `[Rubric §29: Resilience and Business Continuity]` assesses whether a failed side effect is retried
  and surfaced. A failed send is not swallowed: it propagates, so the internal-command processor logs
  it with the stack and retries the row with backoff. Each retry calls
  `IssueAsync` again, which counts against the per-address throttle before checking it
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/SignInLinks/SignInLinkTokenService.cs`),
  and a throttled issue completes the row with no email.
  With the defaults, `MaxRequestsPerEmail` 3 per `RequestWindowMinutes` 60
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/SignInLinks/SignInLinkSettings.cs`)
  against `MaxAttempts` 5
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Administration/InternalCommandsSettings.cs`),
  the throttle runs out first, so a row whose send keeps failing completes as throttled rather than
  being dead-lettered; it is dead-lettered only when the attempts run out before the throttle does.
  `[Rubric §27: i18n]` assesses whether user-facing text follows the user's culture. Subject and
  body are composed inside `UserEmailResources.InRecipientCulture(user, ...)`, so the
  email reads in the supported culture closest to the account's stored preference when it has one (an
  `IUserPreferences` with a non-blank `PreferredCulture`), and in the culture already in force otherwise.

- **Walkthrough**: two protected members, three extension points, one public method and two private
  paths.
  - `UnitOfWork` (exposed for app-level extensions) and
    `Settings`.
  - `HandleAsync(TCommand, CancellationToken)`: null-guards; answers success when
    `Settings.Enabled` is false or `SignInUrl` is blank; then branches on
    `InternalCommandExecution.IsActive` to `SendAsync` (the scheduled execution) or `ScheduleAsync`
    (the inline dispatch).
  - `ScheduleAsync` (private): `scheduler.ScheduleAsync(command, ...)`; on failure logs
    `SignInLinkScheduleFailed` at `Error` and returns the scheduler's errors.
  - `SendAsync` (private): parses the address; looks the account up untracked, calling `NotifyNoAccountAsync` when there is none; issues a token with
    `SignInLinkPurpose.SignIn` and no profile; composes the link with
    `Settings.ComposeLink`; sends the localized HTML email; and logs the request.
  - The lookup is the framework's own: the read repository's `FindUntrackedByEmailAsync` extension
    from `UserEmailLookup`, so an app writes no lookup.
  - `OnNoAccountAsync` (virtual no-op): lets an app re-issue a pending invitation for an
    address that holds none.
  - `ComposeSubject` and `ComposeBody(string)`: virtual, resource-backed; the
    body HTML-encodes the link and states the lifetime from `SignInLifetimeMinutes`.
  - `NotifyNoAccountAsync` (private): the exception-swallowing wrapper above.

- **Why it's built this way**: this path never creates an account. Creating one is what an
  invitation does, and the app issues an invitation with `SignInLinkPurpose.Invite` through
  `ISignInLinkTokenService` directly. Scheduling the work as an internal command
  gives the send durability and retries without a caller to leak the outcome to: the comment states that there is no caller on the scheduled path, so a send failure can propagate.

- **Where it's used**: subclassed by ADC's `SendSignInLinkHandler`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/SendSignInLink/SendSignInLinkHandler.cs`),
  which takes the scheduler as a constructor parameter and overrides only
  `OnNoAccountAsync`; the address lookup is the base's own. Consumed through the closed
  `ICommandHandler<TSendCommand, Result>` by
  [`SignInLinkControllerBase<TSendCommand, TRedeemCommand>`](group-12-api-hosting-mapping.md#signinlinkcontrollerbasetsendcommand-tredeemcommand)
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/SignInLinks/SignInLinkControllerBase.cs`),
  and again by the internal-command processor when the scheduled row is drained. Pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/SignInLinkHandlerBaseTests.cs`
  through `TestSendSignInLinkHandler` and `NoAccountSendSignInLinkHandler`.

- **Caveats**: unlike the redeem base it declares no `HandlerName`. Because the inline answer is
  success for every address, the HTTP response cannot be used to diagnose a missing email; read the
  `Sign-in link request not actioned ({Reason})` audit line and, for a failed send, the
  internal command's retry record (and its dead-letter record, when the attempts run out before
  the throttle) instead. A host that does not drain internal
  commands accepts the request and never sends the email.

---

### InProcessLockHandle
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Concurrency` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Concurrency/InProcessDistributedLock.cs` · Level 0 · class (private nested, sealed)

- **What it is**: the disposable release token that [`InProcessDistributedLock`](#inprocessdistributedlock) hands back on a successful acquire. Disposing it removes exactly the key that acquisition added, exactly once.

- **Depends on**: nothing first-party. BCL only: the owner's `ConcurrentDictionary<string, byte>` and the key are passed into its primary constructor; `Interlocked` provides the once-only latch, `IAsyncDisposable`/`ValueTask` the shape.

- **Concept introduced, the acquisition handle as a scope token.** `[Rubric §2, Design Patterns]` assesses whether recurring problems use recognised patterns deliberately; returning a disposable instead of exposing a `Release(key)` method is the scope-bound-resource shape the [`IDistributedLock`](group-05-cqrs-pipeline.md#idistributedlock) contract mandates, and it is what lets `await using` release the lock even when the guarded work throws. The token is also what makes release **owner-scoped**: the handle closes over the key it added, so it cannot free anybody else's acquisition.

- **Walkthrough**: the primary constructor takes the owner's `held` dictionary and the `key`; a single `int _released` field is the latch. `DisposeAsync` runs `Interlocked.Exchange(ref _released, 1) == 0` and only then calls `held.TryRemove(key, out _)`, so a second disposal is a no-op and the contract's "disposal is idempotent" clause holds. It returns `ValueTask.CompletedTask` because removing a key from a `ConcurrentDictionary` is synchronous, so there is no state machine to allocate.

- **Why it's built this way**: an interlocked latch rather than a plain bool because a handle can be disposed from more than one thread (an `await using` unwind plus an explicit dispose), and the removal has to happen exactly once, or a late second dispose would evict a key a different caller has since acquired.

- **Where it's used**: constructed by `InProcessDistributedLock.TryAcquireAsync` and returned as the contract's `IAsyncDisposable?`; the API [`IdempotencyFilter`](group-12-api-hosting-mapping.md#idempotencyfilter) is one of the callers that dispose it.

---

### AssemblyReference
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/AssemblyReference.cs` · Level 0 · class (static)

- **What it is**: a tiny static class that exposes the assembly it lives in plus that assembly's simple name. It is the Infrastructure layer's assembly-marker anchor, a deliberate, business-free type whose only job is to name "this assembly" for convention-based scanning.

- **Depends on**: `System.Reflection.Assembly` (BCL) only. No first-party dependencies, which is why it sits at Level 0.

- **Concept introduced, assembly-marker types for convention scanning.** `[Rubric §2, Design Patterns]` assesses whether recurring problems use recognised patterns; when a registration or test needs "every type in this assembly", handing the scanner a purpose-built anchor (`typeof(AssemblyReference).Assembly`) is the idiomatic form, far more stable than `typeof(SomeRandomHandler).Assembly` pointing at a real class that might move or be renamed. `[Rubric §1, SOLID]` (DIP): registration code depends on a stable, business-free token rather than a concrete business type, so moving or renaming a real Infrastructure type never breaks the scan's anchor. The same shape (`AssemblyReference` + [`ClassReference`](#classreference-1)) repeats in the Application, API and Infrastructure packages so each of those assemblies is self-describing without any cross-layer reference.

- **Walkthrough**: two `public static readonly` fields resolved once at type initialization: `Assembly` via `typeof(AssemblyReference).Assembly`, and `AssemblyName` via `Assembly.GetName().Name` with a `?? string.Empty` fallback so the field is never null even when the runtime reports no simple name.

- **Why it's built this way**: a purpose-built anchor decouples scanning from any business type, and repeating the same shape in each package that carries it keeps each of those assemblies self-describing without cross-layer references.

- **Where it's used**: nothing in MMCA.Common reads `AssemblyReference.Assembly` or `AssemblyReference.AssemblyName` for this assembly. The entity-configuration scan inside [`DependencyInjection`](#dependencyinjection-1)`.AddInfrastructure` anchors on the non-static companion instead, passing `typeof(ClassReference).Assembly` to `AddAssignableTypes` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), and the architecture map pins the Infrastructure assembly through `typeof(ApplicationDbContext).Assembly` (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/CommonArchitectureMap.cs`).

---

### ClassReference
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/AssemblyReference.cs` · Level 0 · class

- **What it is**: the non-static companion to [`AssemblyReference`](#assemblyreference-1) in the Infrastructure layer, an empty, instantiable class that can also serve where a *generic type parameter* needs an assembly anchor, which a static class cannot do.

- **Depends on**: nothing first-party; nothing from the BCL beyond `object`.

- **Concept**: the companion half of the marker pattern taught under [`AssemblyReference`](#assemblyreference-1). C# static classes cannot be used as generic type arguments, so any registration helper that takes the anchor as a type parameter (for example FluentValidation's `AddValidatorsFromAssemblyContaining<ClassReference>()`, which the Application layer runs with its own `ClassReference` at `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`) is handed `ClassReference` instead of `AssemblyReference`; the Infrastructure scan uses `typeof(ClassReference).Assembly`. `[Rubric §33, Developer Experience]` assesses how conventional the inner loop is: one token stands in for "this assembly" in each package that carries the pair, so a developer wiring a new scan there does not have to hunt for a suitable real type.

- **Walkthrough**: a single-line body-less type declaration (`public class ClassReference;`) in the same file as `AssemblyReference`. No members.

- **Where it's used**: [`DependencyInjection`](#dependencyinjection-1)`.AddInfrastructure` calls `services.AddAssignableTypes(typeof(ClassReference).Assembly, ...)` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`) to discover every [`IEntityTypeConfigurationBase<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#ientitytypeconfigurationbasetentity-tidentifiertype) in the Infrastructure assembly and register it as its implemented interfaces with a scoped lifetime.

---

### UseDatabaseAttribute
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/UseDatabaseAttribute.cs` · Level 0 · class (sealed attribute)

- **What it is**: a declarative attribute placed on an entity type configuration class to name the **logical data source (database)** that entity targets. It is the "which database" half of the database-per-microservice routing story; the sibling [`UseDataSourceAttribute`](#usedatasourceattribute) is the "which engine" half.

- **Depends on**: `System.Attribute` (BCL) only. Its resolved logical name is consumed downstream by the data-source machinery ([`DataSourceResolver`](group-07-persistence-ef-core.md#datasourceresolver), [`EntityDataSourceRegistry`](group-07-persistence-ef-core.md#entitydatasourceregistry)) and mapped to a connection string through the `DataSources` configuration entries modelled by [`DataSourceEntrySettings`](group-07-persistence-ef-core.md#datasourceentrysettings) / [`DataSourcesSettings`](group-07-persistence-ef-core.md#datasourcessettings).

- **Concept introduced, declarative database-per-service routing.** `[Rubric §8, Data Architecture]` assesses how the model maps to physical stores; `[Rubric §7, Microservices Readiness]` assesses whether a module can be lifted out with its own database ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)). The attribute's XML doc spells out the three-step resolution order for an entity's logical name: (1) this attribute on the concrete configuration class (inherited); (2) the module name derived from the entity namespace, the segment before `Domain`; (3) the literal `"Default"`, the top-level `ConnectionStrings` section. A logical name with no `DataSources` entry (or whose connection string equals the top-level one) collapses onto the `Default` physical source, so a host that configures nothing behaves exactly like a single-database monolith. This "convention with an explicit override" shape is the load-bearing idea: most modules never apply the attribute and ride the namespace convention.

- **Walkthrough**:
  - `[AttributeUsage(AttributeTargets.Class, Inherited = true, AllowMultiple = false)]`. `Inherited = true` is deliberate: annotating a per-module configuration base class propagates the database assignment to every derived configuration, so a module can pin all its entities to one database in a single place. `AllowMultiple = false` forbids an ambiguous second assignment.
  - Primary-constructor parameter `name`, the logical name (for example `"Conference"`, the example the doc itself uses).
  - `Name` get-only property initialized from that parameter, the value the resolver reads.

- **Why it's built this way**: an attribute keeps the database choice declarative and co-located with the entity configuration rather than buried in a registration method, and `Inherited = true` turns per-module assignment into one annotation instead of one per entity ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html), database per microservice).

- **Where it's used**: applied by two framework configurations, both as `[UseDatabase("Notification")]` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeConfiguration/Notifications/PushNotificationConfiguration.cs`, `UserNotificationConfiguration.cs`); no MMCA.ADC, MMCA.Store or MMCA.Helpdesk configuration class applies it, so their entities resolve by the namespace convention. Read by the [`EntityDataSourceRegistry`](group-07-persistence-ef-core.md#entitydatasourceregistry), which builds its entity-to-data-source map from the configuration classes lazily on first access (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/EntityDataSourceRegistry.cs`, the attribute read), so routing does not depend on a model having been built.

---

### DecorationKey
> MMCA.Common.Application, MMCA.Common.Infrastructure, MMCA.Common.UI (linked source) · `MMCA.Common.DependencyInjection` · `MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs` · Level 0 · record (private, sealed, nested)

- **What it is**: the service key under which a decorated registration's original is parked. It is a private record nested inside [`ServiceCollectionDecoration`](#servicecollectiondecoration), carrying the decorated closed service type for diagnostics only.

- **Depends on**: BCL only (`Type`, `RuntimeHelpers`).

- **Concept**: identity, not value, as the key. A record normally compares by value, so two keys for the same service type would be equal. This one overrides `Equals(DecorationKey?)` with `ReferenceEquals` and `GetHashCode` with `RuntimeHelpers.GetHashCode(this)`, so every decoration mints a key that only it holds. The doc states why: when a service is decorated twice, each decorator's factory reaches exactly the registration it wrapped, never the other decorator's original. The keyed-service mechanics are taught under [`ServiceCollectionDecoration`](#servicecollectiondecoration).

- **Walkthrough**: one positional member, `Type ServiceType`, plus the two identity overrides.

- **Where it's used**: created once per matched registration in `DecorateEach`, passed to `AsKeyed` to register the original under it, and resolved through `GetRequiredKeyedService` by the replacement factory. Nothing outside the file can name it.

---

### ScanRegistration
> MMCA.Common.Application, MMCA.Common.Infrastructure, MMCA.Common.UI (linked source) · `MMCA.Common.DependencyInjection` · `MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs` · Level 0 · enum (internal)

- **What it is**: the two shapes in which an assembly scan registers each class it finds.

- **Depends on**: nothing.

- **Concept**: covered under [`ServiceCollectionDecoration`](#servicecollectiondecoration), whose `AddAssignableTypes` takes it as a parameter.

- **Walkthrough**: two members.
  - `ImplementedInterfaces`: one registration per implemented interface, each mapping to the class. Each interface resolution activates its own instance.
  - `SelfWithInterfaces`: the class registered as itself, plus one registration per interface that forwards to that self registration, so every interface resolves the same instance within its lifetime. An open generic class gets only its self registration in this mode, because a forwarding factory cannot be open.

- **Where it's used**: `ScanModuleApplicationServices` picks `ImplementedInterfaces` (singleton) for domain and integration event handlers and (scoped) for command handlers, query handlers and [`IEntityScopeProvider<TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#ientityscopeprovidertentity-tidentifiertype) implementations, and `SelfWithInterfaces` (scoped) for the mapper, projector, request-mapper and update-applier families (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.ModuleScanning.cs`); the Infrastructure composition root runs one `ImplementedInterfaces` scan for entity configurations, and the UI's `AddUIModule<TModule>` runs one per UI module for entity services (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`, `MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`). Both modes are exercised for every target under the scoped and singleton lifetimes in `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/DependencyInjection/ServiceCollectionDecorationDifferentialTests.cs`.

---

### ApplicationNamespace
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Configuration` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/ApplicationNamespace.cs` · Level 0 · class (static, partial)

- **What it is**: the shared value that namespaces shared infrastructure. The SignalR Redis backplane channel prefix and the message
  broker's topic prefix always take it; Redis cache keys (except the cross-service keys, which take
  `Cache:CrossServiceKeyPrefix` or, by default, the token audience), distributed-lock keys,
  distributed rate-limit counter keys and the Redis output-cache `InstanceName` (unless the host sets
  that option itself) take it only when no `Cache:KeyPrefix` is configured. Never empty, so isolation is
  automatic rather than a setting a host has to remember to set.
  A broker host is the one exception to "never has to set it": there the value must be configured
  explicitly.

- **Depends on**: `IConfiguration` and `IHostEnvironment` (both nullable parameters), and its own
  `[GeneratedRegex]` source-generated partial property. No first-party dependency.

- **Concept**: resolution with a fallback chain rather than a required setting. `[Rubric §11,
  Security]` and `[Rubric §7, Microservices Readiness]`: without a namespace, two applications
  sharing one broker or one Redis instance would share every keyspace, so a user-targeted push
  published in one application would reach the other application's clients holding the same
  numeric user id (SEC-Common-53). This type gives every
  consumer one namespace they can all agree on without each of them inventing its own
  default. The broker is where the
  fallback stops being safe: the host's application name differs per service, and every service
  of one application must publish and consume on the SAME topics, so a broker host has to state
  the value rather than inherit it.

- **Walkthrough**: two public constants, one private constant, one generated regex, and two static
  methods.
  - `ConfigurationKey = "Application:Namespace"`: the explicit override.
  - `Fallback = "app"`: used only when neither configuration nor the host environment names
    the application.
  - `HostApplicationNameKey = "applicationName"`: the key the generic host writes the
    application name to (`HostDefaults.ApplicationKey`), read directly when no
    `IHostEnvironment` is at hand.
  - `Resolve(configuration, environment)`: prefers the explicit `ConfigurationKey`
    (sanitized); otherwise falls back to `environment.ApplicationName`, then to the
    `applicationName` configuration key (either one sanitized); otherwise returns
    `Fallback`. Never returns empty.
  - `Sanitize(name)`: replaces every run of characters the `UnsafeCharacters` regex flags
    (`[^a-zA-Z0-9_-]+`) with `-`, trims leading/trailing `-`, and returns `Fallback` when
    nothing survives, because a Redis key tolerates almost anything while a broker queue or topic
    name and a SignalR channel prefix do not, and the whole point is one value every one of its
    consumers accepts.

- **Why it's built this way**: a value that is never empty means every consumer (cache key prefix,
  push channel prefix, rate-limit key) gets isolation whether or not a host ever sets
  `Application:Namespace`, without asking every consumer to invent its own default. Without a
  broker, override it only when two hosts of the SAME application must share a keyspace, such as a
  web head and a worker draining one backplane; a broker host must always set it.

- **Where it's used**: read by [CacheKeyPrefixOptions](group-09-caching.md#cachekeyprefixoptions)'s
  `CacheKeyNamespace.From(IServiceProvider)` for the per-application default Redis key namespace
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs`; the
  cross-service namespace applies `Sanitize` to the token audience), by the notifications registration for the SignalR channel prefix
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`),
  and by the distributed rate limiter's key namespace
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`).
  The AI response cache reads the same `Application:Namespace` key without this type, because its
  package references no MMCA project; its fallback is the same `app`, but it does not sanitize the value
  (`MMCA.Common/Source/Core/MMCA.Common.AI/Chat/NamespacedDistributedCache.cs`).
  On the broker path `AddBrokerMessaging` calls `EnsureApplicationNamespaceConfigured`, which
  throws when `ConfigurationKey` is blank for a broker provider and names the setting to add
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`), then resolves the value and hands it to the
  [BrokerConsumerBuilder](#brokerconsumerbuilder) and the [BrokerTopology](#brokertopology) that
  prefix every topic. The keyspace isolation decision is
  [ADR-135](https://ivanball.github.io/docs/adr/135-application-namespace-keyspace-isolation.html).
  Covered by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Configuration/ApplicationNamespaceTests.cs`
  and `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/DependencyInjectionBrokerMessagingTests.cs`.

---

### CloudAdapterTripwireOptions

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Configuration` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwireOptions.cs` · Level 0 · class (internal sealed, empty)

- **What it is**: an options type with no members. Its only job is to carry
  [CloudAdapterTripwire](#cloudadaptertripwire) through `ValidateOnStart`, so that check runs with
  the other startup validators, before any hosted service starts.

- **Depends on**: nothing. It is declared as `internal sealed class CloudAdapterTripwireOptions;`, a body-less class declaration.

- **Concept**: a marker options type used as a hook into the options validation pipeline.
  `ValidateOnStart` only runs `IValidateOptions<T>` validators for an options type somebody
  registered, so a check that validates the composed container rather than a configuration section
  still needs a `T` to hang on. An empty class is the cheapest such `T`. `[Rubric §15, Best
  Practices & Code Quality]` scores moving failures to the earliest point: this is what places the
  cloud-adapter check at boot rather than at the first dropped push.

- **Walkthrough**: there is nothing to walk; the type has no members. The behavior lives in the
  two registration lines that use it:
  `services.AddOptions<Configuration.CloudAdapterTripwireOptions>().ValidateOnStart();` and a
  `TryAddEnumerable` of `IValidateOptions<CloudAdapterTripwireOptions>` mapped to
  [CloudAdapterTripwire](#cloudadaptertripwire)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`).

- **Why it's built this way**: binding the tripwire to its own options type, rather than to an
  existing settings class, keeps the check independent of whether any particular section is
  present, and `TryAddEnumerable` keeps it to one validator even when several modules call
  `AddInfrastructure`. The fail-fast posture is
  [ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html).

- **Where it's used**: `AddInfrastructure` and the generic argument of the validator,
  [CloudAdapterTripwire](#cloudadaptertripwire).
  Exercised by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Configuration/CloudAdapterTripwireTests.cs`.

---

### InProcessDistributedLock
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Concurrency` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Concurrency/InProcessDistributedLock.cs` · Level 1 · class (internal, sealed, partial)

- **What it is**: the fallback [`IDistributedLock`](group-05-cqrs-pipeline.md#idistributedlock) for a host with no Redis connection registered. It serializes callers inside this one process, and it says so in the log the first time anybody uses it.

- **Depends on**: [`IDistributedLock`](group-05-cqrs-pipeline.md#idistributedlock) (the contract it implements, from `MMCA.Common.Application.Interfaces`), `ILogger<InProcessDistributedLock>` injected through the primary constructor, and its own nested [`InProcessLockHandle`](#inprocesslockhandle). BCL: `ConcurrentDictionary`, `Interlocked`, `Stopwatch`, `Task.Delay`.

- **Concept introduced, the degraded implementation that announces itself.** `[Rubric §12, Performance & Scalability]` assesses whether the design survives horizontal scale-out: each replica gets its own instance of this class and therefore its own held-key table, so with more than one replica a section guarded by this lock **still runs once per replica**. That is correct for a single-replica deployment, for local development, and for tests, and wrong for anything else, which is why the fallback is not silent. `[Rubric §13, Observability & Operability]` assesses whether an operator can see a degraded mode: the first acquisition emits a `[LoggerMessage]`-generated warning that names both the cause and the fix ("no `IConnectionMultiplexer` is registered ... Register a Redis client (`AddRedisClient`) to make it exclusive across replicas").

- **Walkthrough**:
  - **State.** `PollInterval` is 25 ms, the gap between acquisition attempts while waiting for a holder. `_held` is a `ConcurrentDictionary<string, byte>` with `StringComparer.Ordinal`, used as a set: the value byte is a placeholder and only key presence matters. `_degradationWarned` is the warn-once flag.
  - **Guards and the warning.** `TryAcquireAsync` rejects a blank key, a non-positive `ttl`, and a negative `wait`, then flips the flag with `Interlocked.Exchange(ref _degradationWarned, 1) == 0` so a steady state warns once rather than per request.
  - **The acquire loop**. `_held.TryAdd(key, 0)` is the atomic test-and-set: it succeeds only for the caller that inserts the key, and that caller gets an [`InProcessLockHandle`](#inprocesslockhandle). Otherwise, if `Stopwatch.GetElapsedTime(startedAt) >= wait` the method returns `null`, which is what makes `wait: TimeSpan.Zero` a single non-blocking attempt exactly as the contract promises. Otherwise it awaits `Task.Delay(PollInterval, cancellationToken)` and retries.
  - **Exact keys, not stripes.** The remarks explain the one design choice that differs from [`KeyedSemaphoreStripe`](group-08-auth.md#keyedsemaphorestripe): stripes let two unrelated keys share a semaphore, which is harmless for a caller that waits indefinitely but not for a *bounded* wait, where the false sharing turns into a spurious "held elsewhere" answer for a key nobody holds. The table stays bounded by the number of locks held right now, not by every key the process has ever seen, because the handle removes the entry on release.
  - **`ttl` is accepted and ignored**. It is validated but never used: the TTL exists to bound a holder that died without releasing, and here the holder is a task in this process, so if the process dies the table dies with it.

- **Why it's built this way**: `AddCaching` always registers an `IDistributedLock` ([ADR-017](https://ivanball.github.io/docs/adr/017-request-idempotency.html)), so every `AddInfrastructure` host resolves *something*; this type is the honest floor of that guarantee. Logging the degradation once, instead of silently behaving like a lock, is what keeps "we have a distributed lock" from becoming a false belief in a multi-replica deployment.

- **Where it's used**: registered by `AddCaching` in the Infrastructure composition root when no `IConnectionMultiplexer` is resolvable (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`, inside the `IDistributedLock` factory; see [`DependencyInjection`](#dependencyinjection-1)), which covers MMCA.Helpdesk, local single-process runs, and tests. Behavior is pinned by `InProcessDistributedLockTests` (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Concurrency/InProcessDistributedLockTests.cs`).

---

### UseDataSourceAttribute
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/UseDataSourceAttribute.cs` · Level 1 · class (sealed attribute)

- **What it is**: the companion attribute to [`UseDatabaseAttribute`](#usedatabaseattribute). Where that one names the logical database, this one declares the **database engine** ([`DataSource`](group-07-persistence-ef-core.md#datasource): `CosmosDB`, `Sqlite`, `SQLServer`, or `PostgreSQL`) an entity type configuration targets. It is Level 1 rather than Level 0 because, unlike the pure-BCL `UseDatabaseAttribute`, it references the first-party `DataSource` enum.

- **Depends on**: the [`DataSource`](group-07-persistence-ef-core.md#datasource) enum (from `MMCA.Common.Application.Interfaces.Infrastructure.Persistence`) and `System.Attribute` (BCL).

- **Concept**: engine selection for the multi-engine persistence layer, the sibling of the logical-name routing introduced under [`UseDatabaseAttribute`](#usedatabaseattribute). `[Rubric §8, Data Architecture]` again: the framework supports SQL Server, PostgreSQL, Cosmos, and SQLite simultaneously, and this attribute is how a configuration announces which engine's rules apply. In practice it is carried on the provider-specific configuration base classes (`EntityTypeConfigurationSQLServer/PostgreSQL/Cosmos/Sqlite`), so a concrete configuration inherits its engine, while `UseDatabaseAttribute` selects which database on that engine.

- **Walkthrough**:
  - `[AttributeUsage(AttributeTargets.Class, Inherited = true, AllowMultiple = false)]`, same inheritance and single-use semantics as `UseDatabaseAttribute` so a provider base class propagates the engine to derived configurations.
  - Primary-constructor parameter `dataSource` of type [`DataSource`](group-07-persistence-ef-core.md#datasource).
  - `DataSource` get-only property exposing the chosen engine. The XML doc records that it is read by [`EntityDataSourceRegistry`](group-07-persistence-ef-core.md#entitydatasourceregistry) (behind [`DataSourceService`](group-07-persistence-ef-core.md#datasourceservice)) when it builds the entity-to-data-source map on first access, the map that [`UnitOfWork`](group-07-persistence-ef-core.md#unitofwork) uses to route each entity to the correct [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext).

- **Why it's built this way**: keeping the engine on an attribute (inherited from a provider base class) means an entity's engine and database are both declarative metadata the registry can scan up front, which is what lets routing happen without first building an EF model ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)).

- **Where it's used**: on the per-engine `EntityTypeConfiguration*` base classes and, through inheritance, every concrete configuration under them. Read in two places: [`EntityDataSourceRegistry`](group-07-persistence-ef-core.md#entitydatasourceregistry) (behind [`DataSourceService`](group-07-persistence-ef-core.md#datasourceservice)) for routing, which skips a configuration that carries none, and the shared `EntityTypeConfiguration<TEntity, TIdentifierType>.Configure`, which applies the declared engine's table and key mapping and throws when the attribute is missing (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeConfiguration/EntityTypeConfiguration.cs`).

---

### ServiceCollectionDecoration
> MMCA.Common.Application, MMCA.Common.Infrastructure, MMCA.Common.UI (linked source) · `MMCA.Common.DependencyInjection` · `MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs` · Level 1 · class (internal, static)

- **What it is**: the framework's own assembly scanning and decoration over `IServiceCollection`, with no third-party dependency. It is one internal source file compiled into each project that scans or decorates, through a linked `<Compile Include>` (`MMCA.Common/Source/Core/MMCA.Common.Application/MMCA.Common.Application.csproj`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/MMCA.Common.Infrastructure.csproj`, `MMCA.Common/Source/Presentation/MMCA.Common.UI/MMCA.Common.UI.csproj`), so each of those assemblies carries a private copy and none of it is public API.

- **Depends on**: [`ScanRegistration`](#scanregistration) and [`DecorationKey`](#decorationkey) (both Level 0, same file). Externals: `Microsoft.Extensions.DependencyInjection` (`ServiceDescriptor`, keyed services, `ActivatorUtilities`) and `System.Reflection`.

- **Concept introduced, decoration by keyed relocation.** A decorator wraps a registered service in another implementation of the same interface; the CQRS pipeline in the primer is built this way ([ADR-014](https://ivanball.github.io/docs/adr/014-cqrs-decorator-pipeline.html)). The container has no native "wrap" operation, so this class moves the original registration to a private keyed copy with the same lifetime (the container still owns its creation and disposal) and replaces it in place with a factory that activates the decorator over that copy. Because the replacement sits at the original's index, "last registration wins" and `IEnumerable<T>` order are unchanged. Decorating again wraps the previous decorator, so the decorator applied last is the outermost at runtime, which is why `AddApplicationDecorators` walks its outermost-first list backwards (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`). `[Rubric §2, Design Patterns]` assesses whether patterns are applied deliberately: here Decorator is realized at the composition root, so handlers never know they are wrapped. `[Rubric §32, Dependency & Supply-Chain]` assesses how much third-party code the product trusts: the class replaces a container-extension package with about 300 lines of owned code, and that package survives only as a test oracle (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/DependencyInjection/ServiceCollectionDecorationDifferentialTests.cs`).

- **Walkthrough**
  - **`AddAssignableTypes(services, assembly, assignableTo, registration, lifetime)`**: null-guards its inputs, then keeps every defined type that passes `IsScannableClass` (public or nested-public, a non-abstract class, not special-name, not compiler-generated) and `IsAssignableTo`, where an open generic target matches a closed implementation on the class's interfaces or anywhere up its base-type chain. In `SelfWithInterfaces` mode it runs two passes, every self registration before any interface, with interface registrations built as forwarding factories through `ForwardTo`; open generic classes skip the interface pass. In `ImplementedInterfaces` mode each interface maps straight to the class. For an open generic class, `ServiceInterfaces` keeps only the generic interfaces that are closed or have the same arity as the class (`HasMatchingGenericArity`) and registers them by their open definition (`RegistrationType`). Registrations are appended, never de-duplicated.
  - **`TryDecorateWith(services, serviceType, decoratorType)`**: the type-based overload. An open generic decorator is closed over each matched registration's type arguments and activated with `ActivatorUtilities.CreateInstance`, passing the wrapped instance as a constructor argument. Returns `true` when at least one registration was decorated.
  - **`TryDecorateWith<TService, TDecorator>()`** forwards to the type-based overload; **`TryDecorateWith<TService>(Func<TService, IServiceProvider, TService>)`** decorates with a factory instead of a type.
  - **`DecorateWith<TService, TDecorator>()`**: the strict form, throwing `InvalidOperationException` with "Register the service before decorating it." when nothing matched.
  - **`DecorateEach`**, the private core. It first collects matching indices, then for each one mints a fresh [`DecorationKey`](#decorationkey), adds the original back as a keyed registration and overwrites the index with an unkeyed factory of the original lifetime that resolves the keyed copy and activates the decorator over it. `Matches` skips keyed registrations, matches a closed service type exactly, and matches an open generic service type against every closed registration of it. `AsKeyed` preserves the original's shape: implementation type, instance, or factory.

- **Why it's built this way**: an open generic registration such as `AddScoped(typeof(IHandler<,>), typeof(Handler<,>))` cannot be wrapped, because the container has no open generic factories; it is left untouched and the pipeline's `VerifyDecoratorPipeline` reports it rather than letting it run undecorated. Linking one internal source file instead of shipping a public helper keeps the mechanism out of every package's public surface.

- **Where it's used**: the CQRS pipeline (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`) and the profiling pair (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Profiling.cs`, see [`ProfilingCommandDecorator<TCommand, TResult>`](group-05-cqrs-pipeline.md#profilingcommanddecoratortcommand-tresult)); module scanning (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.ModuleScanning.cs`); the Infrastructure entity-configuration scan (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`) and the UI's `AddUIModule<TModule>` scan (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`); Infrastructure decorations of [`LayeredPermissionRegistry`](group-08-auth.md#layeredpermissionregistry) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`), the feature-definition provider (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.FeatureFlags.cs`) and [`ImpersonatingCurrentUserService`](#impersonatingcurrentuserservice) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`); and the UI's [`TranslationOverlayStringLocalizerFactory`](group-15-common-ui-framework.md#translationoverlaystringlocalizerfactory) and [`PseudoStringLocalizerFactory`](group-15-common-ui-framework.md#pseudostringlocalizerfactory) via the strict `DecorateWith` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`). [`RegistrationGraphSnapshot`](group-29-testing-infrastructure.md#registrationgraphsnapshot) recognizes its factories by type name, since a linked internal source cannot be matched by assembly (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Registrations/RegistrationGraphSnapshot.cs`). Its behavior is pinned against the third-party oracle by `ServiceCollectionDecorationDifferentialTests` (scan graphs, open generic, closed and factory decoration, and the unregistered case).

- **Caveats / not-in-source**: because the file is compiled into three assemblies, each has its own `ServiceCollectionDecoration` type; they are identical by construction, not by a shared reference.

---

### RedisLockHandle
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Concurrency` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Concurrency/RedisDistributedLock.cs` · Level 2 · class (private nested, sealed)

- **What it is**: the release token for a [`RedisDistributedLock`](#redisdistributedlock) acquisition. Disposing it runs a compare-and-delete Lua script that removes the Redis key only while it still carries this acquisition's token.

- **Depends on**: [`RedisOutageGuard`](#redisoutageguard), the guard the lock hands it, through which it reaches the database. Externals: StackExchange.Redis (`RedisKey`, `RedisValue`, `RedisResult`) and `Microsoft.Extensions.Logging`; `Interlocked` for the latch. Same handle shape as [`InProcessLockHandle`](#inprocesslockhandle), with real asynchronous work in the release.

- **Concept**: the owner-token release, the half of the `SET NX PX` lock that keeps it honest (the acquire half is taught under [`RedisDistributedLock`](#redisdistributedlock)). `[Rubric §13, Observability & Operability]` assesses whether a system reports its own degradation: a release that finds nothing to delete normally means the guarded section outran its time-to-live and stopped being exclusive, so the handle logs a warning naming the key rather than swallowing it. The same applies when the release itself fails: it is best-effort by the `IDistributedLock` contract, so the fault is logged as a warning and the holder's already-completed work is not turned into a failure.

- **Walkthrough**: the primary constructor captures the lock's `RedisOutageGuard`, the already-qualified `RedisKey`, this acquisition's `RedisValue` token, and a logger, with the same `int _released` latch. `DisposeAsync` returns immediately when the latch was already set; otherwise it evaluates `ReleaseScript` with that key and token through `guard.SendAsync`, inside a `try`. The script is `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`, one round trip that compares and deletes atomically on the server. A `0` result means the key was already gone or is owned by someone else now, so there is nothing to release and `LogLockAlreadyExpired` warns. Any exception from the release (a Redis fault, a timeout, or the `RedisConnectionException` the guard throws when it holds the command back during an outage) is caught by a deliberate broad `catch (Exception)` under a justified `CA1031` suppression and logged through `LogLockReleaseFailed` instead of propagating, because the release runs after the guarded work has already committed and the lock expires on its own time-to-live. The code comment notes `RedisTimeoutException` is not a `RedisException`, hence the broad catch.

- **Why it's built this way**: a plain `DEL` would let a caller whose lock had already expired free the *next* holder's lock, which is precisely the double execution the lock exists to prevent. Doing the comparison inside a Lua script makes compare-and-delete atomic server-side instead of a racy get-then-delete from the client ([ADR-017](https://ivanball.github.io/docs/adr/017-request-idempotency.html)).

- **Where it's used**: constructed by `RedisDistributedLock.TryAcquireAsync`. `RedisDistributedLockTests` (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Concurrency/RedisDistributedLockTests.cs`) asserts the acquire/release pairing against a mocked `IDatabase`, including the qualified key the handle deletes.

---

### RedisDistributedLock
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Concurrency` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Concurrency/RedisDistributedLock.cs` · Level 3 · class (internal, sealed, partial)

- **What it is**: the cross-replica [`IDistributedLock`](group-05-cqrs-pipeline.md#idistributedlock), implemented as the standard `SET key token NX PX ttl` Redis lock against a single Redis instance.

- **Depends on**: `IConnectionMultiplexer` and the rest of StackExchange.Redis (`RedisKey`, `RedisValue`, `RedisResult`), `ILogger<RedisDistributedLock>`, an optional [`CacheKeyNamespace`](group-09-caching.md#cachekeynamespace), an optional `TimeProvider` (the system clock when omitted), and [`RedisOutageGuard`](#redisoutageguard), which it builds over the connection. It returns its nested [`RedisLockHandle`](#redislockhandle) (Level 2), which is what puts this type at Level 3.

- **Concept**: the acquire half of the lock taught in two pieces with [`RedisLockHandle`](#redislockhandle). `[Rubric §12, Performance & Scalability]` assesses scale-out correctness: moving the lock into Redis is what makes "only one of these runs at a time" true across replicas instead of true per process, which is the whole reason the abstraction exists (see [`InProcessDistributedLock`](#inprocessdistributedlock) for the degraded alternative). `[Rubric §29, Resilience & Business Continuity]` assesses failure behavior: the expiry carried on the `SET` is the crash guard (a holder that dies releases by expiry rather than wedging the key forever), and the class documents that it is deliberately **single-instance, not Redlock**, inheriting Redis's failover behavior, which is exactly why the contract is documented as best-effort. During an outage, every command goes through the connection's [`RedisOutageGuard`](#redisoutageguard): while its circuit is open and the client is disconnected, an attempt fails at once with a `RedisConnectionException`, the exception an unreachable server raises, instead of waiting out the client timeout again. The acquire does not catch it, so the caller sees the fault. The release side honors the same posture: a fault while releasing is caught and logged by the handle (see [`RedisLockHandle`](#redislockhandle)) rather than failing the already-committed guarded work.

- **Walkthrough**:
  - **State.** `KeyPrefix` is `"lock:"` so lock entries cannot collide with cache entries in a shared instance. `ReleaseScript` is the compare-and-delete Lua taught under [`RedisLockHandle`](#redislockhandle). `PollInterval` is 50 ms; unlike the in-process poll, each retry here is a network round trip. `_keys` is the injected namespace, or `CacheKeyNamespace.None` when none was given; the one `AddCaching` passes makes the `Cache:KeyPrefix` option, or by default the application namespace, qualify lock keys the same way it qualifies cache keys. `_guard` and `_timeProvider` hold the outage guard and the clock.
  - **Argument guards.** `TryAcquireAsync` applies the same three checks as the in-process implementation: non-blank key, `ttl` greater than zero, non-negative `wait`.
  - **Key and token.** The physical key is `_keys.Qualify(string.Concat(KeyPrefix, key))`. The token is a fresh `Guid.NewGuid().ToString("N", CultureInfo.InvariantCulture)` minted **per acquisition**; the release script matches on it, and that is what makes a release owner-scoped instead of "delete whatever is there now".
  - **The acquire loop**. `StringSetAsync(redisKey, token, ttl, keepTtl: false, When.NotExists, CommandFlags.None)` is a single atomic conditional set carrying the expiry, sent through `_guard.SendAsync`, so exactly one replica can win a key. On success it returns a [`RedisLockHandle`](#redislockhandle) closing over the guard, key, token, and logger; once `_timeProvider.GetElapsedTime(startedAt) >= wait` it returns `null`; otherwise it delays one `PollInterval` on the same clock and retries.

- **Why it's built this way**: [ADR-017](https://ivanball.github.io/docs/adr/017-request-idempotency.html) replaced the process-local guard around the idempotency filter's execute-then-store window with this, because a striped semaphore serializes callers inside one process only, so two replicas can still run the same section at once. Choosing the one-instance `SET NX PX` lock over Redlock is a stated trade: simpler, dependent on a single Redis, and paired with a contract that tells callers never to lean on it for an invariant persistence can enforce.

- **Where it's used**: selected by `AddCaching` whenever an `IConnectionMultiplexer` is resolvable (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`, see [`DependencyInjection`](#dependencyinjection-1)), passing the same [`CacheKeyNamespace`](group-09-caching.md#cachekeynamespace) the two-level cache gets (`CacheKeyNamespace.From(sp)`) and the registered `TimeProvider`. The in-framework callers are the API [`IdempotencyFilter`](group-12-api-hosting-mapping.md#idempotencyfilter), [`OAuthControllerBase`](group-12-api-hosting-mapping.md#oauthcontrollerbase), [`PasswordResetTokenService`](group-08-auth.md#passwordresettokenservice), [`TwoFactorAuthenticator`](group-08-auth.md#twofactorauthenticator), [`PasskeyChallenges`](group-08-auth.md#passkeychallenges), [`PermissionRoleEditUnit`](group-08-auth.md#permissionroleeditunit) and [`PeriodicBackgroundService`](#periodicbackgroundservice) (the cleanup services' cycle lock). Applications inject the contract too, for example ADC's `SubmitQuestionHandler` (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`). `RedisDistributedLockTests` covers the acquire and release commands against a mocked `IDatabase`.

- **Caveats / not-in-source**: whether a given deployed environment actually supplies the `redis` connection string is an infrastructure/config fact, not a source fact, so "which implementation is live in environment X" is Not determinable from source here; the source only settles that the presence of a registered `IConnectionMultiplexer` decides it.

---

### CloudAdapterTripwire

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Configuration` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs` · Level 10 · class (internal sealed)

- **What it is**: a startup validator that fails the host when configuration switches on a
  capability whose implementation lives in a package or registration call that never ran, so the
  inert core default (or no implementation at all) is still in place.
  It checks four switches: passkeys, machine clients, the audit trail and native push.

- **Depends on**: `IValidateOptions<CloudAdapterTripwireOptions>`,
  with [CloudAdapterTripwireOptions](#cloudadaptertripwireoptions) as the empty carrier type; the
  root `IServiceProvider` as its single primary-constructor parameter; `IConfiguration` (resolved
  from that provider); [IPasskeyCeremony](group-08-auth.md#ipasskeyceremony),
  [IMachineClientService](group-08-auth.md#imachineclientservice),
  [INativePushSender](group-07-persistence-ef-core.md#inativepushsender) and its core no-op
  [NullNativePushSender](#nullnativepushsender), and
  [AuditTrailSaveChangesInterceptor](group-07-persistence-ef-core.md#audittrailsavechangesinterceptor)
  as the registration that proves the audit trail was wired.

- **Concept introduced: a tripwire on a quiet default.** The core packages are cloud-neutral, so
  native push resolves to `NullNativePushSender` until an adapter swaps it, and that default is
  deliberately quiet: a push is dropped. Quiet is right for a host
  that never switched push on and wrong for one that did, because a deployment that sets
  `NativePush:Enabled` but lost the adapter call would start, pass its health checks and silently
  stop delivering pushes. The opt-in passkeys and machine-client features fail the same
  quiet way: an enabled section without its registration call leaves every one of their routes
  answering 404. The audit trail is quieter still: `ApplicationDbContext`
  resolves its interceptor with `GetService`, so an enabled `AuditTrail` section without
  `AddAuditTrail` produces no table, no rows and no error. `[Rubric §13, Observability & Operability]` and `[Rubric §15,
  Best Practices & Code Quality]`: the tripwire turns each silent loss into a boot failure whose
  message names the missing call. The cloud-neutral core is
  [ADR-134](https://ivanball.github.io/docs/adr/134-cloud-neutral-core-vendor-adapters.html),
  native push is [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html),
  passkeys are ADR-139, machine clients are ADR-140 and the audit trail is
  [ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html).

- **Walkthrough**:
  - Four internal constants hold the switch keys: `NativePushEnabledKey =
    "NativePush:Enabled"`, `PasskeysEnabledKey = "Passkeys:Enabled"`, `MachineClientsEnabledKey = "MachineClients:Enabled"` and
    `AuditTrailEnabledKey = "AuditTrail:Enabled"`.
  - `Validate(name, options)` resolves `IConfiguration` and returns
    `ValidateOptionsResult.Skip` when there is none, then collects failures inside a
    created scope, so it sees each service the way a request would.
  - Passkeys: fails when the switch is on and no `IPasskeyCeremony` resolves, naming
    `services.AddPasskeys(configuration)` from `MMCA.Common.Passkeys` with
    `Passkeys:RelyingPartyId`, `Passkeys:RelyingPartyName` and `Passkeys:Origins`.
  - Machine clients: fails when the switch is on and `IMachineClientService` is not
    registered, naming `services.AddMachineClients(configuration)` and the app's
    `IServiceAccountProvisioner`. A missing provisioner is left to the settings validator that call
    registers.
  - Audit trail (through the private `AddAuditTrailFailure`): fails when the
    switch is on and `AuditTrailSaveChangesInterceptor` is not registered (that interceptor is the
    registration the save pipeline looks for), naming `services.AddAuditTrail(configuration)` and,
    for retention, `AddScheduledJobs` with `Scheduler:Enabled`.
  - Native push: fails when the switch is on and the resolved `INativePushSender` is
    absent or still `NullNativePushSender`, which also happens when an adapter call found its section
    incomplete and left the default in place. The message lists the three adapter paths with their
    registration calls and required keys: `AddAzureNotificationHubsPush` from `MMCA.Common.Azure`,
    `AddAmazonSnsPush` from `MMCA.Common.Aws`, and `AddFirebaseCloudMessagingPush` from
    `MMCA.Common.Gcp`.
  - It returns `Success` when no failure was collected, otherwise `Fail(failures)`, so one
    boot reports every missing call at once.
  - Two private helpers: `IsSwitchedOn` is true only when the key parses as `true`, and
    `IsRegistered<TService>` asks `IServiceProviderIsService` without constructing the
    service (treating an unanswerable provider as registered).

- **Why it's built this way**: a tripwire must fire on a key that declares intent, so file storage
  deliberately has no check. A `FileStorage` section is routinely shared configuration (one
  user-secrets id across every service of a solution), so a host that never stores files sees it
  too, and a host that does store files and lost its adapter call is not silent anyway:
  [NullFileStorageService](#nullfilestorageservice) fails every upload with
  `FileStorage.NotConfigured`. Running as an options validator
  under `ValidateOnStart` places the check with the other startup validators, before any hosted
  service starts, the fail-fast contract of
  [ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html).

- **Where it's used**: registered once in `AddInfrastructure` through `TryAddEnumerable`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`). Covered by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Configuration/CloudAdapterTripwireTests.cs`,
  and the machine-client branch also by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Auth/MachineClients/AddMachineClientsTests.cs`.

---

### StartupConfigurationSummaryService

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Configuration` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/StartupConfigurationSummaryService.cs` · Level 12 · class (internal sealed partial, `IHostedService`)

- **What it is**: a hosted service that writes one Information line at host start naming the posture the host actually resolved: the MMCA.Common version, the database engines it configures, the message bus transport with its `ProvisionTopology` value, the cache mode and the tenancy mode. A support question ("which version, which bus, which cache?") is then answered by one line of the startup log rather than by reading the deployed configuration.

- **Depends on**: six primary-constructor parameters: `IOptions<ConnectionStringSettings>` ([ConnectionStringSettings](group-07-persistence-ef-core.md#connectionstringsettings)), [DataSourcesSettings](group-07-persistence-ef-core.md#datasourcessettings), `IOptions<MessageBusSettings>` ([MessageBusSettings](#messagebussettings)), `IOptions<TenancySettings>` ([TenancySettings](group-07-persistence-ef-core.md#tenancysettings)), the root `IServiceProvider`, and `ILogger<T>`. It calls [DataSourceResolver](group-07-persistence-ef-core.md#datasourceresolver)`.ResolveConfiguredEngines`, and checks for `HybridCache`, `IDistributedCache` and `MemoryDistributedCache` from the Microsoft caching packages.

- **Concept introduced: log the resolved posture, never the configuration text.** `[Rubric §13, Observability & Operability]` scores whether a running system can be understood from outside. Several of the settings it reports resolve from more than one source (a transport name that may be an adapter's, a cache tier picked by registrations, a tenancy mode implied by per-tenant data sources), so the configured values alone do not say what the host is doing; this line does. `[Rubric §11, Security]`: only names, enum values and flags are logged. Connection strings, keys and every other secret stay out, and the engines are derived from WHETHER a connection string is set, never from its text.

- **Walkthrough**:
  - `FrameworkVersion`: the `AssemblyInformationalVersionAttribute` stamped on the assembly (the release version on a release build, the `0.0.0-dev` placeholder otherwise, followed by the commit hash), or `unknown` when it is absent, computed once in a static property.
  - `StartAsync` builds the summary only when Information is enabled, so a host that filters Information pays nothing for the engine and cache probes. It names the engines (`none` when there are none), the cache mode and the tenancy mode, and writes them with the bus `Provider` and `ProvisionTopology` through the source-generated `LogConfigurationSummary`. It writes nothing else.
  - `StopAsync` is a completed task.
  - `CacheMode(services)` returns `hybrid` when `HybridCache` is registered, `misconfigured` when the resolved `IDistributedCache` is not the in-memory `MemoryDistributedCache` (the host wired Redis but not the cache over it, which the `AddCaching` factory refuses on first use), and `memory` otherwise. It deliberately repeats the decision the `ICacheService` registrations make instead of resolving [ICacheService](group-09-caching.md#icacheservice), because the two-level cache resolves `IConnectionMultiplexer` and constructing it here would open a Redis-backed host's connection at startup instead of on first use; `HybridCache` is checked by registration through `IServiceProviderIsService`, and resolving `IDistributedCache` does not connect.
  - `TenancyMode(settings)` returns `off` when tenancy is disabled, `database-per-tenant` when at least one tenant routes a data source to its own database, and `shared-database` otherwise.

- **Why it's built this way**: the summary is one line so it sits at the top of every log. Naming a `misconfigured` cache up front surfaces at boot a state that would otherwise fail only on the first cache use. Registration through `TryAddEnumerable` means a host whose modules each call `AddInfrastructure` still writes the summary exactly once.

- **Where it's used**: registered in `AddInfrastructure` with `TryAddEnumerable(ServiceDescriptor.Singleton<IHostedService, Configuration.StartupConfigurationSummaryService>())` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`). `CacheMode` and `TenancyMode` are `internal static` so the tests can call them directly. Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Configuration/StartupConfigurationSummaryServiceTests.cs`.

- **Caveats / not-in-source**: no ADR records this service. The line is written once at start, so a setting changed at runtime through a reloadable provider is not reflected in it.

---

### DependencyInjection
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs` · Level 17 · class (static, extension, partial)

- **What it is**: the single composition root for the entire Infrastructure layer. A `static partial class` split across nine files by concern (`DependencyInjection.cs`, `.Auth.cs`, `.Caching.cs`, `.FeatureFlags.cs`, `.Jobs.cs`, `.MachineClients.cs`, `.Messaging.cs`, `.Notifications.cs`, `.Persistence.cs`), each carrying its own C# 14 `extension(IServiceCollection services)` block, so the registration surface reads as one type while the methods live next to the settings and services they wire. `DependencyInjection.cs` carries `AddInfrastructure(IConfiguration)`, `AddMultiTenancy(IConfiguration)`, `AddServices()`, `AddEntityConfigurationAssembly(Assembly)` and `AddStronglyTypedIds(params Assembly[])`, plus the internal `AddRawSqlQueryExecutor` helper below its extension block; `.Caching.cs` carries `AddCaching(IConfiguration?)`, `AddCommonHybridCache(Action<HybridCacheOptions>?)`, `AddCommonHybridCacheWhenRedisConfigured(IConfiguration, string)` and `AddRedisConfigurationOptionsConfigurator(IRedisConfigurationOptionsConfigurator)`, plus the private `EnsureSharedDistributedCacheRegistered` helper; `.FeatureFlags.cs` carries `AddReloadableFeatureFlags(IConfiguration, params Assembly[])`; `.Jobs.cs` carries `AddScheduledJobs(IConfiguration)`, `AddScheduledJob<TJob>()` and `AddAuditTrail(IConfiguration)`, plus the private `AddInternalCommands` helper; `.MachineClients.cs` carries `AddMachineClients(IConfiguration)`; `.Notifications.cs` carries `AddNotificationInfrastructure(IConfiguration)` and `AddPushNotifications(IConfiguration)`; `.Messaging.cs` carries `AddBrokerMessaging(IConfiguration, Action<IBrokerConsumerBuilder>?)` and `AddBrokerTransport(IBrokerTransport)`, plus four private static helpers below its extension block; `.Persistence.cs` carries `AddNpgsqlDataSourceConfigurator(INpgsqlDataSourceConfigurator)`; and `.Auth.cs` carries the five opt-in identity completions. Native push and blob storage are registered here only as inert defaults: the vendor implementations are registered by the adapter packages ([ADR-134](https://ivanball.github.io/docs/adr/134-cloud-neutral-core-vendor-adapters.html)).

- **Depends on**: nearly every Infrastructure type below it, wired by interface. Persistence: [`DbContextFactory`](group-07-persistence-ef-core.md#dbcontextfactory), [`PhysicalDbContextFactory`](group-07-persistence-ef-core.md#physicaldbcontextfactory), [`DataSourceService`](group-07-persistence-ef-core.md#datasourceservice), [`DataSourceResolver`](group-07-persistence-ef-core.md#datasourceresolver), [`EntityDataSourceRegistry`](group-07-persistence-ef-core.md#entitydatasourceregistry), [`FrameworkTableTargets`](group-07-persistence-ef-core.md#frameworktabletargets), [`DefaultEntityConfigurationAssemblyProvider`](group-07-persistence-ef-core.md#defaultentityconfigurationassemblyprovider), [`EFQueryableExecutor`](group-07-persistence-ef-core.md#efqueryableexecutor), [`SqlServerUniqueConstraintViolationDetector`](group-07-persistence-ef-core.md#sqlserveruniqueconstraintviolationdetector), [`RepositoryFactory`](group-07-persistence-ef-core.md#repositoryfactory), [`UnitOfWork`](group-07-persistence-ef-core.md#unitofwork), [`AuditSaveChangesInterceptor`](group-07-persistence-ef-core.md#auditsavechangesinterceptor), [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor), [`TenantSaveChangesInterceptor`](group-07-persistence-ef-core.md#tenantsavechangesinterceptor), [`INpgsqlDataSourceConfigurator`](group-07-persistence-ef-core.md#inpgsqldatasourceconfigurator), [`InternalCommandProcessor`](group-07-persistence-ef-core.md#internalcommandprocessor). Messaging/outbox: [`IMessageBus`](group-04-events-outbox.md#imessagebus)/[`InProcessMessageBus`](group-04-events-outbox.md#inprocessmessagebus)/[`BrokerMessageBus`](group-04-events-outbox.md#brokermessagebus), [`IEventBus`](group-04-events-outbox.md#ieventbus)/[`InProcessEventBus`](group-04-events-outbox.md#inprocesseventbus)/[`BrokerEventBus`](group-04-events-outbox.md#brokereventbus), [`OutboxSignal`](group-04-events-outbox.md#outboxsignal), [`OutboxProcessor`](group-04-events-outbox.md#outboxprocessor), [`OutboxCleanupService`](group-04-events-outbox.md#outboxcleanupservice), [`OutboxDisabledNoticeService`](group-04-events-outbox.md#outboxdisablednoticeservice), [`OutboxAdministration`](group-04-events-outbox.md#outboxadministration), [`EfInboxStore`](group-04-events-outbox.md#efinboxstore)/[`NoOpInboxStore`](group-04-events-outbox.md#noopinboxstore)/[`InboxDisabledWarningService`](group-04-events-outbox.md#inboxdisabledwarningservice), [`IBrokerTransport`](#ibrokertransport) with [`RabbitMqBrokerTransport`](#rabbitmqbrokertransport)/[`PostgreSqlBrokerTransport`](#postgresqlbrokertransport), [`BrokerTransportContext`](#brokertransportcontext), [`MessageBusProviders`](#messagebusproviders). Cross-cutting: [`ICacheService`](group-09-caching.md#icacheservice) with [`MemoryCacheService`](group-09-caching.md#memorycacheservice)/[`HybridCacheService`](group-09-caching.md#hybridcacheservice), [`CacheKeyNamespace`](group-09-caching.md#cachekeynamespace), [`IDistributedLock`](group-05-cqrs-pipeline.md#idistributedlock) with [`RedisDistributedLock`](#redisdistributedlock)/[`InProcessDistributedLock`](#inprocessdistributedlock), [`OutageAwareDistributedCache`](#outageawaredistributedcache) with [`RedisOutageGuard`](#redisoutageguard), [`IJwksProvider`](group-08-auth.md#ijwksprovider)/[`RsaJwksProvider`](group-08-auth.md#rsajwksprovider), [`TokenService`](group-08-auth.md#tokenservice), [`LoginProtectionService`](group-08-auth.md#loginprotectionservice), [`PasswordResetTokenService`](group-08-auth.md#passwordresettokenservice), [`AuthSessionIssuer`](group-08-auth.md#authsessionissuer) with [`TenantStampingTokenService`](group-07-persistence-ef-core.md#tenantstampingtokenservice), [`UserSessionsAdministrationService`](group-08-auth.md#usersessionsadministrationservice), [`EFRefreshSessionStore`](group-07-persistence-ef-core.md#efrefreshsessionstore) with [`RefreshSessionCleanupService`](group-07-persistence-ef-core.md#refreshsessioncleanupservice), [`TotpTwoFactorService`](group-08-auth.md#totptwofactorservice), [`TwoFactorAuthenticator`](group-08-auth.md#twofactorauthenticator), [`EmailConfirmationTokenService`](group-08-auth.md#emailconfirmationtokenservice), [`IModelContributor`](group-07-persistence-ef-core.md#imodelcontributor)/[`PermissionGrantModelContributor`](group-07-persistence-ef-core.md#permissiongrantmodelcontributor), [`EFPermissionGrantStore`](group-07-persistence-ef-core.md#efpermissiongrantstore), [`PermissionGrantCache`](group-07-persistence-ef-core.md#permissiongrantcache), [`PermissionGrantRefreshService`](group-07-persistence-ef-core.md#permissiongrantrefreshservice), [`StoredPermissionRoleAdministrationService`](group-08-auth.md#storedpermissionroleadministrationservice), [`LayeredPermissionRegistry`](group-08-auth.md#layeredpermissionregistry), [`ClaimBasedUserIdProvider`](group-08-auth.md#claimbaseduseridprovider), [`EventUpcasterStartupValidator`](#eventupcasterstartupvalidator), [`StartupConfigurationSummaryService`](#startupconfigurationsummaryservice), [`CloudAdapterTripwire`](#cloudadaptertripwire) with [`CloudAdapterTripwireOptions`](#cloudadaptertripwireoptions), [`ScheduledJobRunner`](#scheduledjobrunner), [`IAuditTrailReader`](group-05-cqrs-pipeline.md#iaudittrailreader)/[`AuditTrailReader`](group-07-persistence-ef-core.md#audittrailreader), [`AuditTrailCleanupJob`](group-07-persistence-ef-core.md#audittrailcleanupjob), [`TenantContext`](#tenantcontext), [`CorrelationContext`](group-12-api-hosting-mapping.md#correlationcontext), [`NullPushNotificationSender`](group-10-notifications.md#nullpushnotificationsender)/[`NullLiveChannelPublisher`](group-10-notifications.md#nulllivechannelpublisher), [`NullNativePushSender`](#nullnativepushsender), [`NullPushDeviceRegistrar`](#nullpushdeviceregistrar), [`NullFileStorageService`](#nullfilestorageservice). Settings: [`ConnectionStringSettings`](group-07-persistence-ef-core.md#connectionstringsettings) with [`ConnectionStringSettingsValidator`](group-07-persistence-ef-core.md#connectionstringsettingsvalidator), [`DataSourcesSettings`](group-07-persistence-ef-core.md#datasourcessettings)/[`DataSourceEntrySettings`](group-07-persistence-ef-core.md#datasourceentrysettings), [`MessageBusSettings`](#messagebussettings), [`OutboxSettings`](group-04-events-outbox.md#outboxsettings), [`PersistenceSettings`](group-07-persistence-ef-core.md#persistencesettings), [`SmtpSettings`](#smtpsettings), [`JwksSettings`](group-08-auth.md#jwkssettings), [`CacheSettings`](group-09-caching.md#cachesettings), [`QueryCachePipelineSettings`](#querycachepipelinesettings), [`LoginProtectionSettings`](group-08-auth.md#loginprotectionsettings), [`PasswordResetSettings`](group-08-auth.md#passwordresetsettings), [`RefreshSessionSettings`](group-08-auth.md#refreshsessionsettings), [`LegalAcceptanceOptions`](group-08-auth.md#legalacceptanceoptions), [`SchedulerSettings`](#schedulersettings), [`AuditTrailSettings`](group-07-persistence-ef-core.md#audittrailsettings), [`TenancySettings`](group-07-persistence-ef-core.md#tenancysettings) with [`TenancySettingsValidator`](group-07-persistence-ef-core.md#tenancysettingsvalidator), [`PushNotificationSettings`](#pushnotificationsettings). Externals: `RabbitMQ.Client` for the built-in RabbitMQ transport (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/MMCA.Common.Infrastructure.csproj`; there is no messaging library between the framework and the broker SDKs, [ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html)), StackExchange.Redis, `Microsoft.Extensions.Caching.Hybrid`, `Microsoft.AspNetCore.SignalR.StackExchangeRedis` (SignalR itself comes from the `Microsoft.AspNetCore.App` framework reference), `Npgsql.EntityFrameworkCore.PostgreSQL`. Assembly scanning and decoration use the framework's own linked [`ServiceCollectionDecoration`](#servicecollectiondecoration) rather than a container-extension package. No cloud vendor SDK apart from the exempt `Microsoft.EntityFrameworkCore.Cosmos` database-engine reference: the vendor SDKs live in the adapter packages ([ADR-134](https://ivanball.github.io/docs/adr/134-cloud-neutral-core-vendor-adapters.html)).

- **Concept introduced, the mega-composition-root plus the swap-at-the-edge extraction pattern.** `[Rubric §3, Clean Architecture]` assesses whether wiring lives at the edge rather than in the core: every concrete Infrastructure choice is registered here, not in Application or Domain. `[Rubric §12, Performance & Scalability]` and `[Rubric §7, Microservices Readiness]`: the method bodies are the framework's default posture, and each optional capability (broker, scheduler, audit trail, tenancy, hybrid cache, push, the identity completions) is a separate opt-in method a host layers on, so the same package runs as a monolith or as an extracted service without recompiling the core. The default everywhere is `TryAdd*`, meaning a host can pre-register its own implementation and the framework will not clobber it; the main places that deliberately break that rule are the broker swap (`Replace`), `AddCommonHybridCache` (`RemoveAll`), and `AddPushNotifications`, which appends the SignalR senders over their null defaults and `Replace`s SignalR's own `IUserIdProvider`, and each says so in a comment. `[Rubric §17, DevOps]`: registering a capability is consistently NOT the same as enabling it: the scheduler and the audit trail both stay inert until their `Enabled` flag is true, so a host ships the registration and an environment turns it on, and the internal-command processor runs only while `InternalCommands:Enabled` holds (on by default). `[Rubric §15, Best Practices & Code Quality]`: the places where a misconfiguration would be silent instead throw or warn at startup, which is the running theme of this file.

- **Walkthrough** (`AddInfrastructure` first, then the methods it calls and the opt-in ones):
  - **`AddInfrastructure`** is the entry point. It first hands the configured supported-culture list (ADR-027) to the static `SupportedCultures` source, which the domain's preferred-culture invariant reads without dependency injection. It registers the model-facing singletons and three EF save interceptors as singletons (a fourth, `OriginSigningSaveChangesInterceptor`, comes with its internal `AddOriginSigning` call) because none keeps per-save state in its own fields (only `DomainEventSaveChangesInterceptor` has any, held in `ConditionalWeakTable`s keyed by context), including [`TenantSaveChangesInterceptor`](group-07-persistence-ef-core.md#tenantsavechangesinterceptor), which is registered unconditionally so a host can never leave the write-side tenancy guard half-wired. It registers [`FrameworkTableTargets`](group-07-persistence-ef-core.md#frameworktabletargets) once, the set of databases the framework table sweeps (outbox, internal commands, audit trail) visit, and binds [`SmtpSettings`](#smtpsettings) with validation. The raw-SQL executor goes through the internal `AddRawSqlQueryExecutor` helper, which registers `IRawSqlQueryExecutor` only when the default source is on a relational engine, so a Cosmos-default host fails at resolution rather than on its first statement; it is scoped because it reaches the scope's own context through `IDbContextFactory`, sharing the caller's connection and any open transaction. `IConcurrencyConflictDetector`/`EfCoreConcurrencyConflictDetector` is `TryAddSingleton`, the sibling classifier to the unique-constraint detector for a save rejected by a moved concurrency token. The explicit audit-trail writer `IAuditTrailWriter` is always registered scoped, inert until `AddAuditTrail` and `AuditTrail:Enabled` put the trail table in the model. Near the end it calls the private `AddInternalCommands` helper ([ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html)), then `AddServices()`, then decorates `ICurrentUserService` with [`ImpersonatingCurrentUserService`](#impersonatingcurrentuserservice) via `TryDecorateWith`, guarded on whether [`ScopedUserOverride`](#scopeduseroverride) is already registered so a host whose modules each call `AddInfrastructure` does not stack one decorator per call.
  - **Settings binding, and the one rule annotations cannot express.** [`ConnectionStringSettings`](group-07-persistence-ef-core.md#connectionstringsettings) binds through `AddOptions(...).ValidateDataAnnotations().ValidateOnStart()`, then [`ConnectionStringSettingsValidator`](group-07-persistence-ef-core.md#connectionstringsettingsvalidator) is added through `TryAddEnumerable` with the reason inline: "a host must reach some database" spans the `ConnectionStrings` section AND the `DataSources` one, so a SQLite-only host declaring its databases as named sources is legitimate while a host declaring none anywhere is not. The same `TryAddEnumerable` idiom recurs for every `IValidateOptions` validator class and startup check in the file (inline `Validate` and `ValidateDataAnnotations` calls go through the options builder instead), so two modules calling `AddInfrastructure` never run one validation twice.
  - **The named-data-sources note** is load-bearing: [`DataSourcesSettings`](group-07-persistence-ef-core.md#datasourcessettings) is built directly from `configuration.GetSection(...).Get<Dictionary<string, DataSourceEntrySettings>>()` rather than through `AddOptions`, because a root-level dictionary section does not bind through the options pipeline. The resolver and the eager entity registry follow immediately.
  - **The physical-factory warning**: [`DbContextFactory`](group-07-persistence-ef-core.md#dbcontextfactory) is scoped (one per request) and [`PhysicalDbContextFactory`](group-07-persistence-ef-core.md#physicaldbcontextfactory) is a singleton that must **never** be converted to EF context pooling, because each raw context carries per-source constructor state that pooling would silently reuse across databases. Beside them sit the stateless query executor and the unique-constraint classifier, the latter `TryAdd`ed so a host on another engine can register its own first and keep it. [`RepositoryFactory`](group-07-persistence-ef-core.md#repositoryfactory) and [`UnitOfWork`](group-07-persistence-ef-core.md#unitofwork) are scoped, and no `IRepository<,>` is registered: only the unit of work knows the data source of an entity, so a handler asks it for the repository.
  - **The assembly scan** discovers every [`IEntityTypeConfigurationBase<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#ientitytypeconfigurationbasetentity-tidentifiertype) in the Infrastructure assembly through the framework's own `AddAssignableTypes` ([`ServiceCollectionDecoration`](#servicecollectiondecoration)) over `typeof(ClassReference).Assembly` and registers each as its implemented interfaces ([`ScanRegistration`](#scanregistration)`.ImplementedInterfaces`), scoped to match the DbContext lifetime, closing the loop back to [`ClassReference`](#classreference-1). `AddCaching(configuration)` is called immediately after, followed by the `PersistenceSettings` and `OutboxSettings` bindings, the consumer inbox's own `InboxSettings` retention binding, and one [`InboxPosture`](group-04-events-outbox.md#inboxposture) singleton resolved from the message-bus and inbox settings so the cleanup sweep and the republish guard read the same rule.
  - **The auth block** binds [`LoginProtectionSettings`](group-08-auth.md#loginprotectionsettings), [`PasswordResetSettings`](group-08-auth.md#passwordresetsettings) and [`RefreshSessionSettings`](group-08-auth.md#refreshsessionsettings) with their scoped services, registers [`AuthSessionIssuer`](group-08-auth.md#authsessionissuer) scoped (it issues, rotates and revokes the token pair) through the factory `TenantStampingTokenService.CreateIssuer`, so every access token it mints carries the tenant claim while a tenant is resolved ([`TenantStampingTokenService`](group-07-persistence-ef-core.md#tenantstampingtokenservice)), and the administrator's read-only [`UserSessionsAdministrationService`](group-08-auth.md#usersessionsadministrationservice) scoped, and gates one hosted service: [`RefreshSessionCleanupService`](group-07-persistence-ef-core.md#refreshsessioncleanupservice) is registered only when `RefreshSessions:Enabled` is true, on the same flag that maps the table. The comment names the failure it avoids: an unconditional registration would start a periodic sweep (every `CleanupIntervalHours`, default 6) in every service of a modular host, all but one of which has no table to sweep. The same block registers three optional-table model contributors through `TryAddEnumerable` ([ADR-148](https://ivanball.github.io/docs/adr/148-model-contributors-for-optional-framework-tables.html)): the refresh-session one, the view-as grant one beside the always-bound `ViewAsSettings` and the scoped view-as store and service ([ADR-137](https://ivanball.github.io/docs/adr/137-read-only-view-as-support-access.html)), and the passkey credential one beside the scoped passkey store ([ADR-139](https://ivanball.github.io/docs/adr/139-passkeys-webauthn-opt-in-sign-in.html)), each inert until its own settings enable the table; it also adds the refresh-session section of the data-subject export. [`MessageBusSettings`](#messagebussettings) and [`JwksSettings`](group-08-auth.md#jwkssettings) with [`RsaJwksProvider`](group-08-auth.md#rsajwksprovider) follow.
  - **Startup checks and one summary line**, each added through `TryAddEnumerable`. The option validators for the connection strings, the cache key prefix and origin signing are enrolled the same way; the three checks and the summary line below sit beside them. [`EventUpcasterStartupValidator`](#eventupcasterstartupvalidator) fails the host at start on a duplicate source, a self-map or a cycle rather than dead-lettering the first retired-contract message ([ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html)). [`NavigationPopulatorStartupValidator`](group-07-persistence-ef-core.md#navigationpopulatorstartupvalidator) fails the host at start on a navigation the data source cannot include (cross-database, non-relational, or an unmapped target) that no `INavigationPopulator` loads, instead of every read with includes returning it empty; a host whose navigations all share one relational database resolves nothing. [`StartupConfigurationSummaryService`](#startupconfigurationsummaryservice) writes one Information line per host start naming the resolved posture (version, engines, bus with its `ProvisionTopology` value, cache, tenancy). [`CloudAdapterTripwire`](#cloudadaptertripwire) validates [`CloudAdapterTripwireOptions`](#cloudadaptertripwireoptions) on start: an enabled `NativePush` section whose sender still resolves to the inert core default means the vendor adapter call is missing, so the host fails naming the call instead of running with pushes dropped, and an enabled `Passkeys`, `MachineClients` or `AuditTrail` section without its registration call fails the same way.
  - **The outbox is a transport decision.** [`OutboxSignal`](group-04-events-outbox.md#outboxsignal) is always registered. Then the message-bus section is read eagerly, passed to the private `EnsureOutboxAvailableForProvider` guard, and [`MessageBusSettings`](#messagebussettings)`.IsOutboxEnabled` decides between the two hosted outbox services ([`OutboxProcessor`](group-04-events-outbox.md#outboxprocessor) plus [`OutboxCleanupService`](group-04-events-outbox.md#outboxcleanupservice)) and a single [`OutboxDisabledNoticeService`](group-04-events-outbox.md#outboxdisablednoticeservice). The comment states the trade in full: a broker deployment cannot deliver without the outbox, while a single-process host would pay two hosted services, a table and a poll loop for a hop it never takes, and the `OutboxMessages` table stays mapped either way so flipping the flag is never a migration ([ADR-100](https://ivanball.github.io/docs/adr/100-outbox-opt-in-resolved-from-messaging-mode.html)). The operator surface [`OutboxAdministration`](group-04-events-outbox.md#outboxadministration) is scoped, because it creates one child scope per data source it visits.
  - **`AddInternalCommands`** mirrors the outbox posture. It first registers origin signing through [`OriginSigningRegistration`](#originsigningregistration), here because every `AddInfrastructure` host runs it, so the outbox and internal-command rows a save adds are signed and verified before restore. It then binds `InternalCommandsSettings`, registers the signal as a singleton, and the origin capture and [`IInternalCommandScheduler`](#iinternalcommandscheduler) scoped on the caller's own context factory so scheduling is atomic with the aggregate change, and the operator surface [`IInternalCommandAdministration`](#iinternalcommandadministration). With `InternalCommands:Enabled` it adds the origin-signing notice (which `AddBrokerMessaging` also adds), [`InternalCommandProcessor`](group-07-persistence-ef-core.md#internalcommandprocessor) and its cleanup service; otherwise a disabled-notice service. The table is mapped unconditionally, so the flag never implies a migration.
  - **`AddCaching`** does two probes in one method, and its `IConfiguration` parameter is optional. With configuration it binds the key-prefix options (with a validator requiring a non-empty prefix to end in `:`) plus [`CacheSettings`](group-09-caching.md#cachesettings) and the Application layer's [`QueryCachePipelineSettings`](#querycachepipelinesettings); without it, the last two are registered bare so `IOptions<T>` still resolves to framework defaults instead of failing a host that called the parameterless overload. It post-configures `RedisOutputCacheOptions.InstanceName` to the same key namespace (`CacheKeyNamespace.From(sp)`) when the host left it empty, so two applications on one Redis do not share output-cache entries or tag sets ([ADR-135](https://ivanball.github.io/docs/adr/135-application-namespace-keyspace-isolation.html)). The cache: `AddCaching` registers only the in-process [`MemoryCacheService`](group-09-caching.md#memorycacheservice), built through `MemoryCacheService.CreateOwned` over a size-limited cache instance of its own (`Cache:MemoryEntryLimit`) rather than the shared `IMemoryCache`; the keyspace is private to the process, so no prefix is needed. A shared distributed cache is served only by [`HybridCacheService`](group-09-caching.md#hybridcacheservice), which `AddCommonHybridCache` registers in place of this one, so if an `IDistributedCache` is registered and is not the in-memory `MemoryDistributedCache` when this factory runs, it throws an `InvalidOperationException` naming `AddCommonHybridCache` rather than silently falling back to a per-replica cache. The lock: [`RedisDistributedLock`](#redisdistributedlock) when a multiplexer resolves, with its keys qualified by the [`CacheKeyNamespace`](group-09-caching.md#cachekeynamespace), [`InProcessDistributedLock`](#inprocessdistributedlock) otherwise. The comment explains why the lock is registered next to the cache at all: five in-framework callers pair the two (the API idempotency filter, password-reset token redemption, the two-factor authenticator's last-accepted time step, `OAuthControllerBase`'s read-and-burn of a single-use exchange code, and `PasskeyChallenges`' challenge redemption and passkey deletes), while `PermissionRoleEditUnit` and the periodic cleanup services' cycle lock take it without the cache. The same Redis-or-process choice registers `ICounterStore`, the atomic fixed-window counters behind the brute-force throttles.
  - **`AddCommonHybridCache`** is the opt-in two-level cache ([ADR-077](https://ivanball.github.io/docs/adr/077-hybridcache-substrate.html)). It first calls the private `EnsureSharedDistributedCacheRegistered`, which throws when no shared distributed cache is registered yet, or only the in-memory `MemoryDistributedCache`, because without a real L2 the shared-store path would always miss. It calls `AddHybridCache`, then registers a keyed `IDistributedCache` that wraps the registered one in [`OutageAwareDistributedCache`](#outageawaredistributedcache) when an `IConnectionMultiplexer` resolves, and points `HybridCacheOptions.DistributedCacheServiceKey` at it, so a Redis outage costs one client timeout per window rather than one per read, while every other consumer of `IDistributedCache` keeps the store as the host registered it. It configures `HybridCacheOptions` **through the options pipeline** rather than the `AddHybridCache` callback, because the TTL policy comes from the bound `Cache` section and the callback has no service provider to read it from; the host's own hook runs last so it can override anything the framework set. It then deliberately does `RemoveAll<ICacheService>()` before `AddSingleton` so the call wins whether it runs before or after `AddInfrastructure`. The remarks are honest about the cost of that choice: `RemoveAll` does not distinguish the framework's registration from a host's own custom `ICacheService`, so calling this is a statement that the two-level cache IS the cache. `AddCommonHybridCacheWhenRedisConfigured` is the guarded form: it calls `AddCommonHybridCache` only when the named Redis connection string (default `redis`) is set, so a host where Redis is optional keeps the `MemoryCacheService` fallback instead of hitting the throw.
  - **`AddScheduledJobs` and `AddScheduledJob<TJob>`** wire the recurring-job feature ([ADR-074](https://ivanball.github.io/docs/adr/074-recurring-job-scheduler.html)). The first binds [`SchedulerSettings`](#schedulersettings) with validation and registers [`ScheduledJobRunner`](#scheduledjobrunner) via `TryAddEnumerable`, so a host or two modules calling it twice cannot run two runners racing for the same rows, plus the job table's [`ScheduledJobModelContributor`](#scheduledjobmodelcontributor), inert until `Scheduler:Enabled` and then only on the Default source ([ADR-148](https://ivanball.github.io/docs/adr/148-model-contributors-for-optional-framework-tables.html)). The second registers one job scoped, both as the concrete type and into the accumulating `IEnumerable<IScheduledJob>`; the doc spells out that the job is scoped because the runner resolves it in a fresh scope per execution and it must hold no state between runs.
  - **`AddAuditTrail`** binds [`AuditTrailSettings`](group-07-persistence-ef-core.md#audittrailsettings), registers the trail interceptor as a singleton for the same statelessness reason as the other save interceptors, the trail table's model contributor (inert until `AuditTrail:Enabled`, then on every relational source), the scoped reader, and, notably, `AddScheduledJob<`[`AuditTrailCleanupJob`](group-07-persistence-ef-core.md#audittrailcleanupjob)`>()`. Registering the retention job here rather than in `AddScheduledJobs` keeps the two features independent, and the remarks state the operational consequence plainly: without the scheduler the trail still records every change and nothing is ever purged, so `AuditTrail:RetentionDays` is inert. The call also registers [`ViewAsGrantRetention`](group-07-persistence-ef-core.md#viewasgrantretention) scoped, through which the same job deletes view-as grants past `ViewAs:RetentionDays`, with the trail on or off. The same remarks note that setting `AuditTrail:Enabled` without this call fails startup through the [`CloudAdapterTripwire`](#cloudadaptertripwire).
  - **`AddMultiTenancy`** binds [`TenancySettings`](group-07-persistence-ef-core.md#tenancysettings), with an extra `Validate` over the raw section that fails the boot on a resolution-strategy name the enum does not define, since the binder would silently drop it, and adds [`TenancySettingsValidator`](group-07-persistence-ef-core.md#tenancysettingsvalidator) through `TryAddEnumerable`. What it switches on is *resolution*, not isolation: the filter, the interceptor and `ITenantContext` are always present, with or without this call. They do nothing to an entity that is not an `ITenantEntity` and fail closed for one that is: until a tenant is resolved, or the scope is declared all-tenants, its rows are neither read nor written. A `Tenancy:Tenants:{id}:DataSources:{sourceName}` override naming a source that does not exist fails startup rather than silently falling back to the shared database.
  - **The five opt-in identity completions ([ADR-116](https://ivanball.github.io/docs/adr/116-identity-completions-opt-in.html)), in `DependencyInjection.Auth.cs`.** `AddTwoFactorAuthentication(configuration)` binds `TwoFactorSettings` and registers `ITwoFactorService`/[`TotpTwoFactorService`](group-08-auth.md#totptwofactorservice) singleton, holding only the bound settings and the clock it judges a code's time step against, with `TimeProvider.System` added through `TryAddSingleton` beside it so a host's own clock is never displaced, [`ITwoFactorSecretProtector`](group-08-auth.md#itwofactorsecretprotector)/[`DataProtectionTwoFactorSecretProtector`](group-08-auth.md#dataprotectiontwofactorsecretprotector) singleton plus `AddDataProtection()`, so the shared secret reaches the app's store only in protected form and a multi-replica host needs the shared key ring, then `AddKeyRingPersistenceNotice("two-factor secrets")` ([`KeyRingPersistenceNoticeExtensions`](#keyringpersistencenoticeextensions)), which records the feature and registers, once however many callers ask, a startup Warning for a host running outside Development with no key-ring persistence configured, and `ITwoFactorAuthenticator`/[`TwoFactorAuthenticator`](group-08-auth.md#twofactorauthenticator) scoped (shares the request's unit of work). It registers no `ITwoFactorStore` deliberately, because the account's secret and recovery hashes belong to the consumer's own `User` aggregate. Calling it together with registering the app's store arms the sign-in challenge: `AddApplication()` registers [`AuthenticationValidators`](group-08-auth.md#authenticationvalidators) by type, so the container builds it with the registered authenticator, and `AuthenticationServiceBase` uses it whenever its own `twoFactor` argument is null, with no change to the app's `AuthenticationService` constructor; once called, the store is required, and a host that wants enrollment without the challenge overrides `ChallengeSecondFactorAsync`. `AddEmailConfirmation(configuration)` binds `EmailConfirmationSettings` and registers `IEmailConfirmationTokenService`/[`EmailConfirmationTokenService`](group-08-auth.md#emailconfirmationtokenservice) scoped, [`IAccountClaimService`](group-08-auth.md#iaccountclaimservice)/[`AccountClaimService`](group-08-auth.md#accountclaimservice) scoped, the account-proof steps `ConfirmEmailHandlerBase` runs for an account that holds a password, scoped like the refresh-session and two-factor stores it writes through, with the app's `ITwoFactorStore` optional, plus `TimeProvider.System` through `TryAddSingleton`, because the token service stamps expiries from the injected clock: `AddServices` registers the same clock, and the `TryAdd` keeps this call self-sufficient without displacing a host's own `TimeProvider`; an unconfirmed account is refused only once `RequireConfirmedEmail` is set AND the app's `User` implements `IEmailConfirmableUser`. `AddSignInLinks(configuration)` binds [`SignInLinkSettings`](group-08-auth.md#signinlinksettings) with validation and registers [`ISignInLinkTokenService`](group-08-auth.md#isigninlinktokenservice)/[`SignInLinkTokenService`](group-08-auth.md#signinlinktokenservice) scoped plus `TimeProvider.System` through `TryAddSingleton`; it issues nothing on its own, since links are sent and redeemed only once the app wires the handler bases and a controller AND `Authentication:SignInLinks:Enabled` is set. `AddLegalAcceptance(configuration)` binds [`LegalAcceptanceOptions`](group-08-auth.md#legalacceptanceoptions) from the `Legal` section and nothing else: it registers no `ILegalAcceptanceService`, because the accepted version and instant belong to the app's own `User` aggregate, so the consumer supplies that implementation plus a controller deriving from `LegalAcceptanceControllerBase`. It deliberately omits `ValidateOnStart`, unlike its siblings, since the single `Legal:CurrentTermsVersion` setting has no invalid value. The options reach registration through `AuthenticationValidators` as an optional constructor argument, so with the setting unset the call changes nothing. `AddStoredPermissionGrants(configuration)` binds `PermissionGrantSettings`; registers [`PermissionGrantModelContributor`](group-07-persistence-ef-core.md#permissiongrantmodelcontributor) as a singleton [`IModelContributor`](group-07-persistence-ef-core.md#imodelcontributor) through `TryAddEnumerable`, and that registration IS the opt-in: the contributor applies `ApplyPermissionGrantConfiguration` to the model of the one context whose physical source is named by `Authentication:PermissionGrants:DataSourceName`, so no consumer calls that extension by hand and a host that never opts in keeps a byte-identical model ([ADR-148](https://ivanball.github.io/docs/adr/148-model-contributors-for-optional-framework-tables.html)); the scoped [`EFPermissionGrantStore`](group-07-persistence-ef-core.md#efpermissiongrantstore); one [`PermissionGrantCache`](group-07-persistence-ef-core.md#permissiongrantcache) singleton that answers as both `IPermissionGrantCache` and `IPermissionGrantCacheInvalidator`, so an edit and the reads that follow it cannot see two different snapshots; [`PermissionRoleEditUnit`](group-08-auth.md#permissionroleeditunit) scoped, matching the context factory it runs each edit's transaction on, then `IRoleAdministrationService`/[`StoredPermissionRoleAdministrationService`](group-08-auth.md#storedpermissionroleadministrationservice); and the [`PermissionGrantRefreshService`](group-07-persistence-ef-core.md#permissiongrantrefreshservice) hosted service through `TryAddEnumerable` (what `AddHostedService` also does), so two modules calling it never start two refresh loops. It then decorates whatever `IPermissionRegistry` is registered with [`LayeredPermissionRegistry`](group-08-auth.md#layeredpermissionregistry) via the framework's own `TryDecorateWith` ([`ServiceCollectionDecoration`](#servicecollectiondecoration)), so it belongs AFTER `AddAuthorizationPolicies()`; when `TryDecorateWith` finds nothing it registers a layered registry over an empty compiled one and offers that same empty instance as `IPermissionCatalog`, so the stored layer and the administration surface still work standalone.
  - **`AddServices`** registers the small services and encodes a subtle lifetime lesson: [`TokenService`](group-08-auth.md#tokenservice) is a **singleton** with a comment explaining why: it owns RSA or ECDsa handles disposed in `Dispose`, and a scoped lifetime would dispose the key at end-of-request while IdentityModel's static `CryptoProviderCache` still holds the cached asymmetric signature provider wrapping it, throwing `ObjectDisposedException` on the next asymmetric sign. `[Rubric §11, Security]` (correct signing-key lifecycle). It registers `IPasswordHasher` as a singleton beside it, sets the default [`IEventBus`](group-04-events-outbox.md#ieventbus) to [`InProcessEventBus`](group-04-events-outbox.md#inprocesseventbus) and the default [`IMessageBus`](group-04-events-outbox.md#imessagebus) to [`InProcessMessageBus`](group-04-events-outbox.md#inprocessmessagebus), registers [`ITenantContext`](group-05-cqrs-pipeline.md#itenantcontext) unconditionally with the reasoning inline, registers `TimeProvider.System` and `SmtpEmailSender`, and wires the unconfigured defaults, no-ops except that the file-storage one fails every upload with `FileStorage.NotConfigured`, for push and the live channel, native push ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html), [`NullNativePushSender`](#nullnativepushsender) and [`NullPushDeviceRegistrar`](#nullpushdeviceregistrar)) and file storage ([ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html), [`NullFileStorageService`](#nullfilestorageservice)). The comments name the vendor adapter calls that swap those defaults (Azure, AWS and GCP packages) and state that image normalization is the application's own concern, because decoding needs a native image library every consumer would otherwise carry.
  - **`AddPushNotifications`** binds the settings, adds SignalR, adds the Redis backplane only when a `redis` connection string exists with `ChannelPrefix` set to the resolved [`ApplicationNamespace`](#applicationnamespace), because the channel derives from a hub type every consumer shares, so without it one application's pushes would reach another's clients (SEC-Common-53). It applies the framework's Redis command timeouts ([`RedisTimeoutDefaults`](group-12-api-hosting-mapping.md#redistimeoutdefaults)) to the backplane's options, then runs every registered `IRedisConfigurationOptionsConfigurator` on them before the backplane connects. It appends the SignalR senders over the null defaults and `Replace`s SignalR's `DefaultUserIdProvider` with [`ClaimBasedUserIdProvider`](group-08-auth.md#claimbaseduseridprovider), since `AddSignalR` already registered SignalR's own provider, so a `TryAdd` there would never take effect and a principal carrying only the raw `sub` claim would get a null `UserIdentifier`. Last, it adds [`ChannelJoinAuthorizerMissingWarningService`](#channeljoinauthorizermissingwarningservice), one startup Warning naming `IChannelJoinAuthorizer` when none is registered, since channel joins are refused without one.
  - **`AddBrokerMessaging`** is the extraction pivot. It reads [`MessageBusSettings`](#messagebussettings), falling back to `new MessageBusSettings()` when the section is absent; on `InProcess` it returns immediately, leaving the in-process bus in place; otherwise it re-runs the outbox guard (a service host that wires the broker without the full infrastructure registration must still fail loudly) and resolves the [`IBrokerTransport`](#ibrokertransport) before anything is registered, so an unregistered provider fails without leaving a half-registered broker behind. It then requires `Application:Namespace` (SEC-Common-53): every topic is prefixed with the resolved [`ApplicationNamespace`](#applicationnamespace), so two applications on one broker never publish onto each other's topics, and the value must be explicit because the fallback (the host's own application name) differs per service, which would put publishers and consumers on different topics. The host's consumer callback runs against a [`BrokerConsumerBuilder`](#brokerconsumerbuilder), where each service calls `RegisterIntegrationEventConsumer<TEvent>()` (or `RegisterUpcastedIntegrationEventConsumer<TEvent>()` for a retired contract) per event it handles, and the result becomes one [`BrokerTopology`](#brokertopology) singleton: one queue (`MessageBus:QueueName` or the application name) with one subscription per consumed event. It registers origin signing and its startup notice through [`OriginSigningRegistration`](#originsigningregistration), so the bus signs, the pipeline verifies, and a host without a key gets one startup Warning outside Development. It registers one scoped consumer per subscription, resolved by the receive pipeline from a fresh scope per attempt, and the singleton [`IBrokerReceivePipeline`](#ibrokerreceivepipeline) as [`BrokerReceivePipeline`](#brokerreceivepipeline), handed the transport's `MaxRedeliveryDelay`, the resolved `OriginSigner`, and the inbox's dedup horizon from [`InboxPosture`](group-04-events-outbox.md#inboxposture), read from configuration like the `MessageBus` section so a host that wires the broker without `AddInfrastructure` still honours it, with no horizon when the inbox is off. It then **`Replace`s** the scoped [`IMessageBus`](group-04-events-outbox.md#imessagebus) with [`BrokerMessageBus`](group-04-events-outbox.md#brokermessagebus) and [`IEventBus`](group-04-events-outbox.md#ieventbus) with [`BrokerEventBus`](group-04-events-outbox.md#brokereventbus), the deliberate exception to the `TryAdd` rule, because the in-process bus must not run alongside the broker ([ADR-066](https://ivanball.github.io/docs/adr/066-broker-transport-selection.html), [ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html)). Last, after the inbox branch below, it calls `transport.Register` with a [`BrokerTransportContext`](#brokertransportcontext) carrying the settings, the resolved connection string, the configuration and the topology, so the transport sees every framework registration and adds its [`IBrokerPublisher`](#ibrokerpublisher), its hosted receiver (skipped by the two built-in transports when the host consumes nothing) and whatever support services it needs, and a transport configuration error throws at startup. [`PostgreSqlBrokerTransport`](#postgresqlbrokertransport) registers its schema migrator (under `MessageBus:PostgreSql:MigrateOnStartup`, on by default) inside that `Register` call, ahead of its receiver, because hosted services start in registration order.
  - **The inbox branch** chooses the consumer-side dedup store from `settings.IsInboxEnabled`, the resolved posture rather than the raw flag (unset means ON for a broker): [`EfInboxStore`](group-04-events-outbox.md#efinboxstore) scoped when on, beside the scoped [`IInboxRecorder`](group-05-cqrs-pipeline.md#iinboxrecorder)/[`EfInboxRecorder`](group-04-events-outbox.md#efinboxrecorder), the atomic half of the per-handler inbox that `ScopedIntegrationEventHandlerBase` resolves per delivery so the handler's own save commits its row, left unregistered when the inbox is off so the base stages nothing ([ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)), with `TimeProvider.System` `TryAdd`ed for the store's `ProcessedOn` stamp; and when off the singleton [`NoOpInboxStore`](group-04-events-outbox.md#noopinboxstore) **plus** an [`InboxDisabledWarningService`](group-04-events-outbox.md#inboxdisabledwarningservice) hosted service. That second registration is the whole point of the branch: a disabled dedup store looks exactly like an enabled one until a duplicate side effect reaches a customer, so the posture costs one startup Warning to make visible.
  - **`AddBrokerTransport`** is how an adapter package (or a host with a transport of its own) makes a provider name selectable: it rejects an empty `Name` and adds the instance through `TryAddEnumerable`, so registering the same adapter twice is harmless, and when two transports share a name the last one registered wins. It must run BEFORE `AddBrokerMessaging`, which picks the transport while registering the broker services.
  - **The four private helpers** sit outside the extension block. `ResolveBrokerTransport` returns the built-in [`RabbitMqBrokerTransport`](#rabbitmqbrokertransport) or [`PostgreSqlBrokerTransport`](#postgresqlbrokertransport) for those names, else the LAST adapter transport registered under the name, read straight off the collection because no provider exists yet; with no match it throws naming the adapter package and its registration call when [`MessageBusProviders`](#messagebusproviders) knows one, and the available providers. `EnsureOutboxAvailableForProvider` throws when a broker transport is paired with an explicitly disabled outbox, and the message says why in operational terms: the outbox is the only publish path a broker deployment has, so the alternative is every cross-service event vanishing while the service looks healthy. `EnsureApplicationNamespaceConfigured` throws when `Application:Namespace` is missing or blank, and its message carries the fix (the same value on every service, with an `appsettings.json` and an environment-variable example). `ResolveBrokerConnectionString` applies an explicit precedence: `MessageBus:ConnectionString`, then `ConnectionStrings:rabbitmq` (what Aspire injects), then `ConnectionStrings:messaging`; without that fallback a transport would keep its own default host (RabbitMQ's `localhost:5672`) and never reach the Aspire-allocated container port.
  - **Retry, redelivery and dead-lettering live in one receive pipeline; the transports only apply its verdict.** `[Rubric §29, Resilience & Business Continuity]`: [`BrokerReceivePipeline`](#brokerreceivepipeline)`.ProcessAsync` dead-letters without a retry a message it has no subscription for, one that cannot be read as its event type, one whose origin fails verification while origin signing is enforced, and one older than the inbox's dedup horizon. For any other message it runs the consumer up to `RetryLimit` + 1 times, each attempt in a fresh scope, waiting [`BrokerTransportPolicies`](#brokertransportpolicies)`.RetryDelay` between attempts. When every attempt fails it returns a `Redeliver` disposition on the next second-level interval, the intervals coming from `BuildRedeliveryIntervals` clamped to the transport's `MaxRedeliveryDelay`, and a `DeadLetter` once they are spent. Framework code makes one dead-letter decision outside the pipeline: the PostgreSQL receiver dead-letters a row claimed too often without a decision. Azure Service Bus also dead-letters on its own a message that expires or passes the queue's maximum delivery count. Backpressure is the one policy each transport applies itself, reading `MessageBusSettings.PrefetchCount` and `ConcurrentMessageLimit` directly, with no shared policy in `BrokerTransportPolicies`; RabbitMQ defaults the concurrency to the processor count and the prefetch to twice the concurrency (`Messaging/Transports/RabbitMq/RabbitMqBrokerTransport.cs`). The Azure Service Bus transport lives in the `MMCA.Common.Azure` adapter package (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs`) and Amazon SQS in `MMCA.Common.Aws` (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTransport.cs`), the one transport with a redelivery cap (15 minutes).
  - **`AddNpgsqlDataSourceConfigurator`** registers an [`INpgsqlDataSourceConfigurator`](group-07-persistence-ef-core.md#inpgsqldatasourceconfigurator) through `TryAddEnumerable` and a keyed `NpgsqlDataSource` singleton per distinct connection string, so the PostgreSQL contexts and the readiness check share one data source; adapter packages call it from their own registration method (for example `AddAwsRdsIamAuthentication`), and it is order-independent relative to `AddInfrastructure`.
  - **The remaining opt-in methods.** `AddNotificationInfrastructure` registers the notification entity configurations, binds the `Notifications` section and starts the retention sweep unless `Notifications:RetentionEnabled` is false. `AddMachineClients` binds and validates `MachineClients` and registers its table contributor, client store and service, inert until `MachineClients:Enabled` ([ADR-140](https://ivanball.github.io/docs/adr/140-machine-clients-oauth-client-credentials.html)). `AddReloadableFeatureFlags` layers stored overrides over the registered `IFeatureDefinitionProvider` and throws when there is none yet, so it runs after `AddAPI()`. `AddStronglyTypedIds` registers one `StronglyTypedIdRegistry` and a type converter per identifier. `AddEntityConfigurationAssembly` adds an assembly to entity-configuration discovery, and `AddRedisConfigurationOptionsConfigurator` registers a hook that every Redis connection the framework opens runs on its options.

- **Why it's built this way**: the `extension(IServiceCollection)` syntax keeps every Infrastructure registration on one type without a proliferation of static helper classes ([ADR-106](https://ivanball.github.io/docs/adr/106-extension-members-as-public-di-surface.html)), and pushing all concrete choices into one composition root at the layer edge is what keeps Application and Domain free of EF Core, Redis and broker references ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html) for the database-per-service wiring, [ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)/[ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html) for the broker/extraction path). Vendor-specific transports, push senders and storage are registered by the adapter packages against the extension points here (`AddBrokerTransport`, `AddNpgsqlDataSourceConfigurator`, the `Null*` defaults), which keeps the core free of any cloud SDK other than the Cosmos database engine ([ADR-134](https://ivanball.github.io/docs/adr/134-cloud-neutral-core-vendor-adapters.html)). See the DI-sequence note in `MMCA.Common/AGENTS.md`: `AddApplicationDecorators()` runs last (`AddMmcaApplicationPipeline` runs it for the host) so the decorators (applied through [`ServiceCollectionDecoration`](#servicecollectiondecoration)) wrap handlers already registered, but the relative position of `AddInfrastructure` is not otherwise ordering-sensitive, and `AddCommonHybridCache` is explicitly documented as order-independent with it in both directions.

- **Where it's used**: `AddInfrastructure` is called by the composed service host's `AddMmcaServiceHost` (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`), before `AddAPI` and before `AddMmcaApplicationPipeline`, which runs `AddApplication()`, so the extracted `MMCA.ADC.*` service hosts reach it through that call rather than from their own `Program.cs`; the Helpdesk reference app calls it directly in the same position (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`). The optional methods (`AddScheduledJobs`, `AddAuditTrail`, `AddMultiTenancy`, `AddBrokerMessaging`, `AddPushNotifications`, the identity completions) are added by the specific hosts or modules that need those capabilities; `AddCommonHybridCacheWhenRedisConfigured` is called by `AddMmcaServiceHost` itself, so every composed service host with a `redis` connection string runs the two-level cache. `AddScheduledJobsTests` (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Scheduling/AddScheduledJobsTests.cs`) pins the double-registration behavior of the scheduler pair.

- **Caveats / not-in-source**: the exact set of consuming `Program.cs` files is in the downstream apps (MMCA.ADC / MMCA.Store / MMCA.Helpdesk), not in this repository. The four ADC service hosts call `AddMmcaServiceHost` (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`, `MMCA.ADC.Engagement.Service/Program.cs`, `MMCA.ADC.Identity.Service/Program.cs`, `MMCA.ADC.Notification.Service/Program.cs`), and the Helpdesk call is cited above.

### BrokerMetrics
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMetrics.cs` · Level 0 · class (internal, static)

- **What it is**: the OpenTelemetry instrument set for the broker transport. One meter carrying four instruments: every message the framework dead-letters, settles that failed after the pipeline had decided, the dead-letter depth of a queue, and outbox publishes the circuit breaker refused to even attempt.

- **Depends on**: `System.Diagnostics.Metrics` (BCL) only. Nothing first-party. It has the same shape as [`SchedulerMetrics`](#schedulermetrics), for a different feature, plus one recording method.

- **Concept**: the one-meter-per-feature instrument holder, taught under [`SchedulerMetrics`](#schedulermetrics). What is worth teaching here is *which numbers* were chosen. `[Rubric §13, Observability & Operability]` assesses whether a running system can be understood from outside: broker delivery is asynchronous and out of band, so a consumer that keeps failing produces no failed HTTP response anywhere, and the only evidence is a message quietly landing in the dead-letter location. `broker.fault.count` is therefore the natural alert target for consumer health, and its `reason` tag separates a handler that keeps failing from a message refused before any handler ran. The other choice worth noticing is what is kept *out* of a tag: the event name a message carries is a header the publisher controls, so using it as a tag value would make the number of metric series unbounded, and `event_type` is the subscribed CLR type name or the constant `unknown` instead. `broker.settle.failure.count` covers the step after the decision: an ack, delete, redelivery or dead-letter write that did not go through is offered again after `BrokerTransportPolicies.SettleFailureBackoff`, so a steady rate means the transport cannot settle at all (a permission or dead-letter location problem) and the same messages keep coming back. `broker.dead_letter.depth` turns the fault count into a backlog: a depth that keeps rising is events nobody has triaged. The circuit counter exists because the counter's own doc insists on a distinction an operator would otherwise have to infer: a publish rejected by an open circuit **never reached the broker at all**, which is different from a publish that reached it and failed. `[Rubric §29, Resilience & Business Continuity]`: those rejected rows stay leased and are retried on a later cycle, so the counter measures fail-fast behavior working as designed rather than data loss.

- **Walkthrough**:
  - `MeterName = "MMCA.Common.Broker"` and the single static `Meter` built from it. The doc carries the same never-create-a-second-meter warning as the scheduler, with the failure mode spelled out: a duplicate instance publishes a parallel set of instruments under one name, and a listener enabling one silently misses the measurements recorded on the other.
  - `UnknownEventType = "unknown"`, the `event_type` value of a dead letter whose event this host does not consume.
  - `FaultCounter`, `broker.fault.count`, unit `messages`, tagged by `event_type`, `queue` and `reason`. It counts every dead letter the framework writes, by three routes: handlers that failed every retry and redelivery, a message refused before any handler ran (unknown event, undeserializable body, past the inbox horizon, unverified origin), and (PostgreSQL only) a message claimed too many times without any decision. It is the only `private` instrument of the four, so no recording site can add to it without all three tags.
  - `SettleFailureCounter`, `broker.settle.failure.count`, unit `messages`, tagged by `transport` and `queue`. Only the built-in RabbitMQ and PostgreSQL receivers record it; the Azure Service Bus and Amazon SQS adapters do not.
  - `DeadLetterDepthGauge`, `broker.dead_letter.depth`, a `Gauge<long>` rather than a counter, unit `messages`, tagged by `transport` and `queue`. It is recorded once per retention sweep, and only by a transport that keeps its own dead-letter store (the PostgreSQL transport's `dead_letters` table).
  - `CircuitOpenCounter`, `broker.circuit.open.count`, same unit, tagged by `event_type` only.
  - `CountDeadLetter(eventType, queue, reason)`, the one way to record a fault: it adds 1 with the three tags and substitutes `UnknownEventType` when `eventType` is null.

- **Why it's built this way**: `static readonly` instruments created once at type initialization means the recording sites resolve nothing from DI. The meter name is duplicated as a **literal** in MMCA.Common.Aspire (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`) because that package has no reference to Infrastructure, and the doc records that duplication rather than letting the next reader discover it. The fault, settle-failure and dead-letter-depth instruments only move in a host that runs a broker transport, since the in-process bus has no receive pipeline. `CircuitOpenCounter` can move on a monolith too: the breaker wraps the `IMessageBus` publish, and the default in-process bus runs the integration-event handlers inside it, so failing handlers can open it (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Dispatch.cs`).

- **Where it's used**: [`BrokerReceivePipeline`](#brokerreceivepipeline) calls `CountDeadLetter` from its private `DeadLetter` helper, the one place the pipeline creates a dead-letter disposition, so no reason can be added there without being counted (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`). The reasons it passes are `unknown-event`, `poison`, `handler-failed`, `past-inbox-horizon` and `origin-unverified`. [`PostgreSqlReceiver`](#postgresqlreceiver) calls it with `delivery-limit` when a row reaches its delivery limit before any consumer decided on it, resolving the event type through the topology so an unsubscribed name is counted as `unknown` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlReceiver.cs`), and adds to `SettleFailureCounter` when a settle throws, before backing the message off; [`RabbitMqReceiver`](#rabbitmqreceiver) does the same with the `transport` tag `rabbitmq` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqReceiver.cs`). [`PostgreSqlDeadLetterCleanupService`](#postgresqldeadlettercleanupservice) records `DeadLetterDepthGauge` with the queue's remaining count on every hourly cycle, after the purge when retention is on and also when it is off (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlDeadLetterCleanupService.cs`). [`OutboxProcessor`](group-04-events-outbox.md#outboxprocessor) adds to `CircuitOpenCounter` when a publish is short-circuited (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Retry.cs`), and its dispatch path carries the comment that the per-row signal stays on the metric while the log line is written once per batch (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Dispatch.cs`).

---

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### KeyRingDependentFeature
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.DataProtection` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DataProtection/KeyRingPersistenceNotice.cs` · Level 0 · record (internal, sealed)

- **What it is**: one feature that needs the DataProtection key ring to outlive the process, carried as a single `Name` phrased for the log line, for example "two-factor secrets".

- **Depends on**: nothing (a positional record over one `string`).

- **Concept**: a registration-as-data marker. Each feature that stores protected data adds one instance to the container, and the startup check later resolves them all as `IEnumerable<KeyRingDependentFeature>`, so the warning names exactly the features this host actually wired rather than a fixed list. `[Rubric §13, Observability & Operability]`: the operator reads which data is at risk straight from the log line.

- **Walkthrough**: `Name` is the only member; the record is `internal sealed`, so a host never constructs one directly and goes through [KeyRingPersistenceNoticeExtensions](#keyringpersistencenoticeextensions) instead.

- **Why it's built this way**: a marker per feature, rather than a flag, lets any number of independent registrations (framework or host) add themselves without knowing about each other, while the hosted service that reads them is registered once.

- **Where it's used**: added as a singleton by `AddKeyRingPersistenceNotice` and injected as a collection into [KeyRingPersistenceNoticeService](#keyringpersistencenoticeservice) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DataProtection/KeyRingPersistenceNoticeService.cs`), which de-duplicates and orders the names. Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/DataProtection/KeyRingPersistenceNoticeServiceTests.cs`.

---

### SmtpSettings

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Mail` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Mail/SmtpSettings.cs` · Level 0 · class (sealed)

- **What it is**: the `Smtp` section: host, port, credentials, TLS toggle, and the default sender and recipient addresses, and the send timeout. Validated by data annotations at startup.

- **Depends on**: `System.ComponentModel.DataAnnotations` for `[Range]`. Consumed by [SmtpEmailSender](group-10-notifications.md#smtpemailsender), the [IEmailSender](group-10-notifications.md#iemailsender) implementation.

- **Concept**: the validate-on-start gate taught under [ConnectionStringSettings](group-07-persistence-ef-core.md#connectionstringsettings), here guarding a numeric range rather than a cross-section rule. `[Rubric §15, Best Practices & Code Quality]` assesses whether avoidable failures are moved earlier: `[Range(1, 65535)]` on `Port` means a configuration typo such as `0` or `70000` fails the host at boot with a named error instead of surfacing as a socket exception the first time the application sends mail. Note also the named constant instead of a magic number: `DefaultSmtpPort = 25` is a `public static readonly` field used as the property's own default, so the value is discoverable and testable rather than inlined. `[Rubric §11, Security]`: `Password` is a plain `string`, so it is only ever as safe as the configuration provider that supplies it (user-secrets or Key Vault, never a committed `appsettings.json`).

- **Walkthrough**: two static fields then eight `{ get; init; }` members.
  - `SectionName = "Smtp"` and `DefaultSmtpPort = 25`.
  - `Host`, `Port`, `Username`, `Password`, `EnableSsl` (a plain `bool`, so `false` when unbound), `From`, `To`, `TimeoutSeconds` (`[Range(1, 600)]`, default `30`). Every string defaults to `string.Empty`, so an absent section binds cleanly; only `Port` and `TimeoutSeconds` are range-checked. `To` is documented as the default recipient used by the `SendAsync` overload that takes no recipient.
  - `EnableSsl` is only the bound value, and the framework does not decide TLS from it: an unset key and an explicit `false` bind to the same value here, so [SmtpTransportSecurity](#smtptransportsecurity) reads the `Smtp:EnableSsl` key itself and turns TLS on outside Development when the key is unset (SEC-Common-54). Setting the key to `false` is meant only for a relay that offers no TLS, and, in a host outside Development with `Smtp:Host` set, costs one warning per process naming the key, written when the first sender is constructed.
  - `TimeoutSeconds` exists because the .NET default of 100 seconds outlives most callers' own budget: a relay that accepts the TCP connection and then stops answering (a hung or throttling provider) holds the request for the full 100s, and a notification burst holds one per message; 30 seconds keeps a stalled relay inside the caller's timeout instead of outliving it, and the startup range check makes a zero or a typo a boot failure rather than an instant abort or an unbounded wait.
  - The consumer is deliberately plain: [SmtpEmailSender](group-10-notifications.md#smtpemailsender) takes `IOptions<SmtpSettings>` in its constructor, snapshots `.Value` into a readonly field and resolves the TLS decision once per sender instance (the sender is transient) through `SmtpTransportSecurity` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Mail/SmtpEmailSender.cs`), builds each `MailMessage` from `From`, and creates the `SmtpClient` from `Host`/`Port`, a `NetworkCredential` over `Username`/`Password`, the resolved TLS decision and `TimeoutSeconds`.

- **Why it's built this way**: annotations plus `ValidateOnStart` cost one line at registration and move an entire class of misconfiguration from run time to boot, the contract [ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html) describes. Resolving TLS through [SmtpTransportSecurity](#smtptransportsecurity) instead of a hard-coded default keeps the failure mode fail-closed outside Development ([ADR-122](https://ivanball.github.io/docs/adr/122-dev-only-relaxations-fail-closed.html)).

- **Where it's used**: bound with `.ValidateDataAnnotations().ValidateOnStart()` in `AddInfrastructure` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`); read by [SmtpEmailSender](group-10-notifications.md#smtpemailsender).

---

### ExceptionChain
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Diagnostics` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Diagnostics/ExceptionChain.cs` · Level 0 · class (internal, static)

- **What it is**: a one-line renderer for an exception and its causes, used for a background job's `LastError` column, its log text and its span status.

- **Depends on**: BCL only (`StringBuilder` from `System.Text`, `Stack<T>`, `AggregateException`).

- **Concept introduced: record the cause, not the wrapper.** `[Rubric §13, Observability & Operability]` assesses whether a failure can be diagnosed from what the system recorded. Wrapper exceptions hide the cause: `SmtpException` says only "Failure sending mail." while the server's reply sits on `InnerException`, and recording the outer message alone left 21 dead-lettered attempts in Store production (2026-11-01) with nothing to diagnose. The answer is to walk the chain, not to store stack traces: the column and the span status are read by people, and the processors that need a stack log the exception object itself.

- **Walkthrough**:
  - `MaxLevels = 8`: the most levels, the outer exception included, one description renders. `Separator` is `" ---> "`.
  - `Describe(exception)` starts with the outer message, then walks the causes depth first through an explicit stack until it is empty or `MaxLevels` is reached. Each cause is appended as `" ---> {Type}: {Message}"`, except one repeating the previous message, which adds nothing and is skipped. An exception with no cause renders as its bare message.
  - `PushCauses` pushes every inner exception of an `AggregateException` in reverse, so the first one is rendered first, and otherwise the single `InnerException`.

- **Why it's built this way**: an explicit stack rather than recursion keeps the walk ordered for aggregates nested inside aggregates, and the level cap keeps one pathological chain from flooding a column; callers still fit the result to their column width.

- **Where it's used**: [`OutboxProcessor`](group-04-events-outbox.md#outboxprocessor) for a failed row's error (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Retry.cs`), [`InternalCommandProcessor`](group-07-persistence-ef-core.md#internalcommandprocessor) for a command that threw (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs`), and [`ScheduledJobRunner`](#scheduledjobrunner) for a failed job run (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobRunner.cs`). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Diagnostics/ExceptionChainTests.cs`.

---

### TransportFailure
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Diagnostics` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Diagnostics/TransportFailure.cs` · Level 0 · class (internal, static)

- **What it is**: the one classification of a cloud SDK call that failed before the service answered, shared by the cloud adapter packages (MMCA.Common.Aws, MMCA.Common.Azure, MMCA.Common.Gcp) so their storage adapters and the SNS and FCM device registrars map the same transport exception to the same outcome. The Azure Notification Hubs registrar does not call it (its REST client translates a transport failure or a timeout into a `NotificationHubException`), and the push senders keep their own exception filters.

- **Depends on**: BCL only: `HttpRequestException`, `IOException`, `TimeoutException`, `OperationCanceledException` and `CancellationToken`. Nothing first-party.

- **Concept introduced: a transport failure is not the caller's cancellation.** `[Rubric §29, Resilience & Business Continuity]` assesses whether a dependency outage degrades into a handled failure instead of an unhandled exception. A connect or DNS failure, a dropped connection, or a timeout after the client's own retries escapes the cloud SDKs unwrapped, so an adapter that only caught the vendor's service exception would let a network blip crash the request; this type tells the adapter to handle those like a service failure (a failed `Result`). The other half of the rule is what keeps it honest: once the caller's token is cancelled, `TransportFailure` classifies nothing as transient, whatever the aborted call threw, so a cancelled transport failure propagates on every adapter that uses it; a vendor service exception is still reported by each adapter's own arm. The subtle case is `OperationCanceledException`: one the caller did not request (an SDK client timeout surfaces this way) is transient, one the caller did request is not, and only the token can tell them apart. `[Rubric §15, Best Practices & Code Quality]`: one predicate in the package every adapter already references, rather than three hand-copied exception lists that drift one type at a time.

- **Walkthrough**:
  - `IsTransient(exception, cancellationToken)`: `false` as soon as `cancellationToken.IsCancellationRequested`; otherwise `true` when the exception is an `HttpRequestException`, `IOException`, `TimeoutException` or `OperationCanceledException`. The `is ... or ...` type pattern matches derived types too, so any subclass of those four (for example `TaskCanceledException`, an `OperationCanceledException`) also counts.

- **Why it's built this way**: the type is `internal` and reaches the adapters through `InternalsVisibleTo` for `MMCA.Common.Aws`, `MMCA.Common.Azure` and `MMCA.Common.Gcp` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/MMCA.Common.Infrastructure.csproj`), so the shared rule is not public API a consumer could start depending on. Returning a `bool` for use in an exception filter (`catch ... when`) means a non-matching exception is never caught at all, so its stack and the caller's cancellation flow through untouched.

- **Where it's used**: as one arm of the exception filter on the storage adapters, which log the exception and return a failed `Result` built from `Error.Unavailable`: [`AzureBlobFileStorageService`](group-28-common-cloud-provider-adapters.md#azureblobfilestorageservice) ORs it with `RequestFailedException` and a credential failure inside its private `IsReported` predicate (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Storage/AzureBlobFileStorageService.cs`), which filters both calls, and [`GcsFileStorageService`](group-28-common-cloud-provider-adapters.md#gcsfilestorageservice) ORs it with `GoogleApiException` inline (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Storage/GcsFileStorageService.cs`). The GCP push adapter `FcmPushDeviceRegistrar` uses the same filter shape with `RpcException` (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Notifications/FcmPushDeviceRegistrar.cs`). The AWS adapter folds it into one shared predicate, `AwsCallFailure.IsReported`, beside `AmazonServiceException` and `AmazonClientException` (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsCallFailure.cs`), so a service error and a transport error take the same failed-`Result` path in [`S3FileStorageService`](group-28-common-cloud-provider-adapters.md#s3filestorageservice) (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Storage/S3FileStorageService.cs`) and [`SnsPushDeviceRegistrar`](group-28-common-cloud-provider-adapters.md#snspushdeviceregistrar) (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Notifications/SnsPushDeviceRegistrar.cs`); the registrar's best-effort removal of an orphaned endpoint uses the same predicate but only logs a Warning. Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Diagnostics/TransportFailureTests.cs`, whose theory data runs an HTTP, IO, timeout, client-timeout and unrequested-cancellation failure both before and after the caller cancels, plus any other exception.

---

### KeyRingPersistenceNoticeService
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.DataProtection` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DataProtection/KeyRingPersistenceNoticeService.cs` · Level 1 · class (internal, sealed, partial)

- **What it is**: a hosted service that emits one startup Warning when a framework feature storing data under the DataProtection key ring (two-factor secrets, webhook signing secrets, session cookies) runs outside Development with no key-ring persistence configured.

- **Depends on**: the registered [KeyRingDependentFeature](#keyringdependentfeature) instances, `IOptions<KeyManagementOptions>` from ASP.NET Core DataProtection, `ILogger`, and an optional `IHostEnvironment`. Implements `IHostedService`; `[LoggerMessage]` source generation for the warning.

- **Concept**: warn, do not refuse, on a deployment hazard only the host can judge. `[Rubric §29, Resilience & Business Continuity]`: without persistence the ring is the process default (the local file system, or memory where that is not writable), so a container restart, a redeploy or a second replica works under a different ring and everything protected under the old one becomes unreadable: enrolled users cannot complete a two-factor sign-in, webhook deliveries cannot be signed, and a session cookie written by one replica reads as absent on another. The service warns rather than throwing because only the host knows whether it runs one long-lived instance on a persistent disk. `[Rubric §13, Observability & Operability]`: the warning names the affected data, the environment and the calls that fix it.

- **Walkthrough**:
  - `AppServiceInstanceVariable = "WEBSITE_INSTANCE_ID"`: the variable Azure App Service sets on every instance; the platform shares a persisted ring across a site's instances, so its presence skips the warning.
  - `GetEnvironmentVariable`: an `init` property defaulting to `Environment.GetEnvironmentVariable`, replaced in tests.
  - `StartAsync` returns without logging when the environment is Development, when `KeyManagementOptions.XmlRepository` is set (what every persistence call sets), or when the App Service variable is present. Otherwise it joins the feature names, de-duplicated and ordered ordinally, and logs once with the environment name, or `"(none registered)"` when no `IHostEnvironment` exists, so a missing environment reads as production.
  - `StopAsync` does nothing.
  - `LogUnpersistedKeyRing`: a Warning naming the protected data and the environment, and listing `AddAzureDataProtection`, `AddAwsDataProtection`, `AddGoogleCloudDataProtection` or `PersistKeysTo...` as the fix.

- **Why it's built this way**: checking `XmlRepository` rather than any one vendor call keeps the core cloud-neutral: the vendor adapters and the host's own `PersistKeysTo...` all set that option, so the check needs no reference to any of them. One registration however many features ask means one Warning line listing them all rather than one per feature.

- **Where it's used**: registered once through `TryAddEnumerable` by [KeyRingPersistenceNoticeExtensions](#keyringpersistencenoticeextensions)`.AddKeyRingPersistenceNotice` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DataProtection/KeyRingPersistenceNotice.cs`). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/DataProtection/KeyRingPersistenceNoticeServiceTests.cs` and `MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/SessionCookies/SessionCookieKeyRingNoticeTests.cs`.

---

### MessageBusSettings

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs` · Level 1 · class (sealed)

- **What it is**: the `MessageBus` section. It selects the transport, says how to reach the broker,
  which queue this host receives on and whether the transport may create its own broker entities,
  how hard to retry a failing consumer, how much work to take on at once, and whether the two
  store-and-forward guards (the transactional outbox and the consumer-side idempotency inbox) are
  on. Despite the name it is the single switch for the whole event
  delivery posture, not just for the wire protocol.

- **Depends on**: [MessageBusProviders](#messagebusproviders), the string constants and
  case-insensitive predicates for the built-in transport names, and, in
  its XML doc only, [IBrokerTransport](#ibrokertransport) (whose `MaxRedeliveryDelay` it names). Externals: `System.ComponentModel.DataAnnotations` for the `[StringLength]` and
  `[Range]` guards.

- **Concept introduced: a tri-state flag that resolves from the transport.** Two of the properties
  here are `bool?`, not `bool`, and each has a computed companion. `EnableInbox` is the raw
  configured value and `IsInboxEnabled` is what every framework component actually reads:
  `!MessageBusProviders.IsInProcess(Provider) && (EnableInbox ?? true)`. `EnableOutbox`
  and `IsOutboxEnabled` resolve as `EnableOutbox ?? !MessageBusProviders.IsInProcess(Provider)`.
  The point of the third state is that "the host said nothing" and "the host said false" are
  different facts. Unset means "let the transport decide", which turns both features ON for a
  broker and OFF in-process. An explicit value is honored only where it can mean something, and
  the two flags differ on which side that is. The inbox override counts only on a broker transport:
  in-process no inbox is ever wired (the store and recorder are registered only by
  `AddBrokerMessaging`), so even an explicit `true` resolves to off rather than letting a reader
  believe a dedup store exists. The outbox override counts in-process in
  both directions, while turning it off under a broker is refused (described under `EnableOutbox`).
  That is why a settings class that could have been a bag of booleans carries derived properties:
  the resolution rule lives once, next to the data, so the republish guard, the inbox purge, the
  receive pipeline's horizon check and the broker registration all agree on whether an inbox exists.

  `[Rubric §6, CQRS and Event-Driven]` assesses how reliably a state change turns into a delivered
  event. Both resolved flags default ON for a broker deliberately, and the XML doc argues the case
  rather than just stating it: broker delivery is at-least-once by contract, so an ack after a
  network blip, a redelivery after a lease expiry, or an outbox row republished after a crash all
  hand the same event to the same handlers twice, and with the inbox off every one of those becomes
  a duplicate side effect ([ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)).
  Symmetrically, a single-process host dispatches every event inside the process that raised it, so
  the store-and-forward hop buys it two background services, a table and a poll loop for nothing
  ([ADR-100](https://ivanball.github.io/docs/adr/100-outbox-opt-in-resolved-from-messaging-mode.html)).

  `[Rubric §29, Resilience and Business Continuity]` assesses whether transient failures are absorbed
  before they become lost messages. This class configures two independent retry tiers, both run by
  the framework's own receive pipeline rather than by a broker library, so every transport behaves
  the same. `RetryLimit` / `RetryMinIntervalSeconds` / `RetryMaxIntervalSeconds` drive the
  in-process tier: [BrokerReceivePipeline](#brokerreceivepipeline) runs the consumer up to
  `RetryLimit + 1` times, each attempt in a fresh DI scope
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`),
  waiting the exponential delay [BrokerTransportPolicies](#brokertransportpolicies)`.RetryDelay`
  computes from the floor and the cap
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/BrokerTransportPolicies.cs`).
  `RedeliveryIntervalsSeconds` drives the second tier: once the in-process attempts are spent, the
  pipeline tells the transport to redeliver on the host's queue after the next interval while one is
  left, and to dead-letter only after the last.

  `[Rubric §7, Microservices Readiness]` assesses whether several services can share infrastructure
  without colliding. Each host receives on ONE queue of its own, derived from its application name,
  and every event it consumes is bound to that queue, so two services consuming the same event each
  get their own copy instead of competing for one. Topic names are separately prefixed
  with [ApplicationNamespace](#applicationnamespace), which a broker host must set.

- **Walkthrough**: two static members, thirteen `init` properties, and two computed properties.
  - `SectionName = "MessageBus"`, the bind key.
  - `Provider`: a `string`, not an enum, compared case-insensitively, defaulting to
    `MessageBusProviders.InProcess`, so the modular monolith is the zero-configuration case.
    `InProcess`, `RabbitMq` and `PostgreSql` are built in; any other value names an
    [IBrokerTransport](#ibrokertransport) an adapter package registers before
    `AddBrokerMessaging` (for example `AzureServiceBus` from `MMCA.Common.Azure` through
    `AddAzureServiceBusTransport()`). When nothing is registered under the name,
    `AddBrokerMessaging` fails naming the fix: the adapter package and its registration call for
    a known adapter name, otherwise `AddBrokerTransport(...)`
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`).
    The transport-selection decision is
    [ADR-066](https://ivanball.github.io/docs/adr/066-broker-transport-selection.html), and the
    move of vendor brokers into adapter packages is
    [ADR-134](https://ivanball.github.io/docs/adr/134-cloud-neutral-core-vendor-adapters.html).
  - `ConnectionString`: nullable, and only the first of three sources.
    `ResolveBrokerConnectionString` prefers it, then falls back to `ConnectionStrings:rabbitmq` and
    `ConnectionStrings:messaging`, which is what Aspire injects via `WithReference(broker)`.
  - `EmulatorAdminEndpoint` with `[StringLength(2048)]`: the base address of the
    Azure Service Bus emulator's HTTP management plane. The emulator serves the data plane (AMQP)
    and the management plane (HTTP) on two different ports, so the administration client that
    provisions topics, subscriptions and queues cannot be derived from `ConnectionString` alone. It is read only when the connection string carries `UseDevelopmentEmulator=true`,
    and then a missing or malformed value fails at registration. The reader is the Azure
    adapter, not this assembly: [AzureServiceBusTransport](group-28-common-cloud-provider-adapters.md#azureservicebustransport)
    hands it to
    [ServiceBusEmulatorSupport](group-28-common-cloud-provider-adapters.md#servicebusemulatorsupport).
  - `QueueName` with `[StringLength(50)]`: the ONE queue this host receives on, or
    `null` (the default) to derive it from the host application name in lower kebab case with a
    trailing `-service` removed, so `MMCA.ADC.Engagement.Service` receives on
    `mmca-adc-engagement`. `AddBrokerMessaging` hands it with the host's
    `applicationName` to [BrokerNaming](#brokernaming)`.Queue`. Set it explicitly only to pin a name that must survive
    a host rename, or when two hosts of the same service must share one queue as competing
    consumers; replicas share the queue anyway, because they run under the same application name. A configured value is converted to kebab case but
    never trimmed; a transport whose broker limits name length shortens it deterministically.
  - `ProvisionTopology`, default `true`: whether the transport creates the topic per event,
    this host's queue and the topic-to-queue bindings, idempotently, when the receiver starts and,
    on a broker with topic entities, on the first publish to a missing topic. Set it `false` where the entities are
    provisioned out of band (infrastructure as code, or an identity that may send and receive but
    not manage), and the transport then assumes every entity exists.
  - `RetryLimit` with `[Range(0, 20)]`, default `5`: a message is attempted up to
    `RetryLimit + 1` times per delivery, and `0` disables in-process retries.
  - `RetryMinIntervalSeconds` with `[Range(0, 300)]`, default `1`, and
    `RetryMaxIntervalSeconds` with `[Range(0, 3600)]`, default `30`: the floor and the cap
    of the doubling backoff.
  - `EnableInbox` and `IsInboxEnabled`. On a broker transport an explicit value
    wins in both directions; on `InProcess` the setting is ignored and the resolved value is always
    `false`. `AddBrokerMessaging` registers
    [EfInboxStore](group-04-events-outbox.md#efinboxstore) when the resolved value is true and
    [NoOpInboxStore](group-04-events-outbox.md#noopinboxstore) plus a startup
    [InboxDisabledWarningService](group-04-events-outbox.md#inboxdisabledwarningservice) when it is
    false, so an opt-out is recorded in the log rather than passing silently. That branch only runs for a broker
    transport, because the in-process provider has already returned. The `InboxMessages` table is part of
    the shared relational model created by the standard migrations (Cosmos hosts skip it), so
    turning it on for a migrated relational host needs no schema work.
  - `EnableOutbox` and `IsOutboxEnabled`. `AddInfrastructure` reads the resolved
    value to decide whether to run [OutboxProcessor](group-04-events-outbox.md#outboxprocessor) and
    [OutboxCleanupService](group-04-events-outbox.md#outboxcleanupservice) or the single
    [OutboxDisabledNoticeService](group-04-events-outbox.md#outboxdisablednoticeservice)
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`). Turning
    it off under a broker is not honored: `EnsureOutboxAvailableForProvider` throws at
    registration, because a broker with no outbox has no delivery channel at all
    (the setting's own XML doc argues the case), and
    `AddBrokerMessaging` runs that check itself so a service
    host that wires only the broker still fails loudly. The `OutboxMessages` table stays part of the
    EF model either way, so flipping the flag is never a migration. With the outbox off, a handler
    failure is logged at Error and nothing retries it; each event dispatches on its own, so one
    failing handler does not stop the later events of the save.
  - `DefaultRedeliveryIntervalsSeconds`, a static `[60, 600, 3600]`: one minute, ten
    minutes and one hour, a spread wide enough to ride out a dependency restart, a failover and a
    short incident without an operator replaying the dead-letter queue by hand.
  - `RedeliveryIntervalsSeconds`: nullable with no initializer, and that is on purpose:
    the configuration binder appends a configured list to an existing collection instead of
    replacing it, so a non-null default would make the defaults impossible to shorten by
    configuration. A configured list REPLACES the default and is never merged with it;
    non-positive entries are dropped, so `[0]` turns second-level redelivery off (an empty array
    cannot be expressed in configuration); an interval longer than the transport's
    `MaxRedeliveryDelay` is shortened to it, which matters on Amazon SQS with its 15 minute cap. `BuildRedeliveryIntervals` applies all three rules, and `AddBrokerMessaging` passes the transport's
    `MaxRedeliveryDelay` into the pipeline that calls it. Every transport honors the result: RabbitMQ through per-interval delay queues (no
    broker plugin), PostgreSQL through the row's visibility time, Azure Service Bus and Amazon SQS
    through their native scheduling.
  - `PrefetchCount` and `ConcurrentMessageLimit`: both nullable `int`, both
    unset by default (the transport's own default then applies), and both carry
    `[Range(1, int.MaxValue)]`, so a value below `1` fails the host at start
    through the `ValidateOnStart` binding in `AddInfrastructure`. No policy
    function sits between them and the transport: each transport reads the two values directly,
    because an invalid one has already failed startup
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/BrokerTransportPolicies.cs`).
    RabbitMQ falls back to the processor count for concurrency and to twice the resolved
    concurrency for the prefetch window (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqBrokerTransport.cs`);
    PostgreSQL clamps its claim batch to the concurrency
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlReceiverOptions.cs`).
    `PrefetchCount` caps how many messages the transport holds locally ahead of the consumer; a
    window larger than the work a consumer can finish inside its lock or lease is what turns a
    slow consumer into redeliveries, while a window of one serializes the queue.
    `ConcurrentMessageLimit` caps how many messages are consumed at once from the host's queue,
    the backpressure knob for how many database connections and downstream calls a burst of events
    can open.

- **Why it's built this way**: resolving both guards from the transport rather than shipping fixed
  defaults is what lets one settings class serve the monolith and the extracted-service topology at
  the same time ([ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)),
  while keeping the at-least-once contract intact where it matters
  ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html),
  [ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)). Refusing an
  outbox-less broker at registration rather than honoring it follows the fail-fast configuration
  contract ([ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html)):
  the misconfiguration becomes a startup exception instead of silently dropped events. Keeping the
  retry and redelivery knobs here, applied once by the framework pipeline, is what
  lets a new transport inherit the whole failure policy instead of re-implementing it; only the two
  backpressure knobs are left for each transport to apply.

- **Where it's used**: bound with `.ValidateDataAnnotations().ValidateOnStart()` in
  `AddInfrastructure` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`),
  then read eagerly in the same method to run `EnsureOutboxAvailableForProvider` and gate the
  outbox hosted services. The same method resolves the bound instance into the
  [InboxPosture](group-04-events-outbox.md#inboxposture) singleton, so the cleanup sweep and the
  republish guard read one inbox rule.
  `AddBrokerMessaging` reads it again, falling back to `new MessageBusSettings()` when the section
  is absent (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`),
  short-circuits on the in-process provider, and otherwise builds the
  [BrokerTopology](#brokertopology), registers the receive pipeline with these settings
  and the inbox horizon an `InboxPosture` derives from them, and replaces
  [IMessageBus](group-04-events-outbox.md#imessagebus) with
  [BrokerMessageBus](group-04-events-outbox.md#brokermessagebus) and
  [IEventBus](group-04-events-outbox.md#ieventbus) with
  [BrokerEventBus](group-04-events-outbox.md#brokereventbus), so
  [OutboxProcessor](group-04-events-outbox.md#outboxprocessor) becomes the only delivery channel.
  [InProcessEventBus](group-04-events-outbox.md#inprocesseventbus) reads the resolved outbox flag
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessEventBus.cs`), and
  [OutboxCleanupService](group-04-events-outbox.md#outboxcleanupservice) purges inbox rows only
  when `IsInboxEnabled` is true, reading it through the injected `InboxPosture`,
  whose `RetentionDays` is `0` when the inbox is off
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/InboxPosture.cs`). The vendor receivers
  ([AzureServiceBusTransport](group-28-common-cloud-provider-adapters.md#azureservicebustransport),
  [AmazonSqsTransport](group-28-common-cloud-provider-adapters.md#amazonsqstransport)) read the same
  instance (for example `MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsReceiver.cs`). [StartupConfigurationSummaryService](#startupconfigurationsummaryservice)
  logs the resolved `Provider` and `ProvisionTopology` at start. Covered by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Settings/MessageBusSettingsTests.cs`,
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/MessageBusSettingsTests.cs`
  (the `[Range]` checks on the two backpressure knobs) and
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/BrokerTransportPoliciesTests.cs`.

- **Caveats**: no broker library sits underneath any of these settings: MassTransit is banned from
  the framework ([ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html), enforced by `MassTransit_MustNotBeReferenced` in
  `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/DependencyVersionTestsBase.cs`; the `TransportDependencies` list in
  `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Layering/ArchitectureRules.Transport.cs`
  also keeps it, with the broker clients, out of Domain, Application and Shared)
  and the transports are framework code, so every knob here is honored by
  MMCA.Common's own receive pipeline and transports rather than translated into a library's API.

---

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### SmtpTransportSecurity
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Mail` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Mail/SmtpTransportSecurity.cs` · Level 1 · class (static, partial)

- **What it is**: the resolver behind [SmtpSettings](#smtpsettings)`.EnableSsl`. It answers whether
  an SMTP session must negotiate TLS, treating an unset `Smtp:EnableSsl` key as "secure unless the
  host is Development" rather than as "off" (SEC-Common-54).

- **Depends on**: `IConfiguration`, `IHostEnvironment`, `ILogger`, and [SmtpSettings](#smtpsettings)
  (the second overload's parameter). `[LoggerMessage]` source generation for the warning.

- **Concept**: fail-closed configuration for a security-relevant default. `[Rubric §11, Security]`
  and `[Rubric §30, Compliance, Privacy & Data Governance]`: `SmtpSettings.EnableSsl` is a plain `bool` defaulting
  to `false`, so reading it alone would give an adopter who configured a hosted relay and simply
  omitted `EnableSsl` a cleartext, authenticated SMTP session, exposing the relay credentials and
  every message body, password-reset tokens included. This type
  reads the raw configuration key rather than the bound settings object, because the settings
  object cannot distinguish "configured false" from "never configured" once binding has happened; only the presence of the key in configuration can. It follows
  the way `AddForwardedJwtBearer` resolves `RequireHttpsMetadata`, minus its explicit-argument step. Development is the one carved-out exception, because local development targets MailDev,
  which offers no TLS, consistent with the workspace's dev-only-relaxations-fail-closed
  policy ([ADR-122](https://ivanball.github.io/docs/adr/122-dev-only-relaxations-fail-closed.html)).

- **Walkthrough**: two overloads of `Resolve`, one internal predicate and one generated log method.
  - `Resolve(configuration, environment)`: step 1 reads `Smtp:EnableSsl` (`EnableSslConfigKey =
    "Smtp:EnableSsl"`); if it parses as a bool, that value wins; step 2 otherwise returns
    `environment?.IsDevelopment() != true`, so a null environment is also treated as non-Development
    (secure by default).
  - `Resolve(settings, configuration, environment, logger)`: when a logger was supplied and
    `IsCleartextOutsideDevelopment` is true, emits one `LogCleartextSmtp` warning naming the config
    key and the SMTP host, on every call, then returns what the first overload resolves.
  - `IsCleartextOutsideDevelopment(settings, configuration, environment)` (`internal`): true when the
    resolved value is `false`, the host is not Development and `settings.Host` is set.
  - `LogCleartextSmtp`: `[LoggerMessage(EventId = 5401, Level = Warning)]`, message text
    states plainly that credentials and message bodies, "password-reset tokens included," travel in
    cleartext to the named host.

- **Why it's built this way**: a security-relevant default that only reveals itself the first time
  someone inspects network traffic is exactly the failure mode ADR-122 exists to close off; resolving
  from the raw configuration key rather than the bound `bool` is what lets "unset" and "explicitly
  false" resolve differently at all.

- **Where it's used**: [SmtpSettings](#smtpsettings)`.EnableSsl`'s XML doc references it as the
  resolver of record; called from the
  [SmtpEmailSender](group-10-notifications.md#smtpemailsender) constructor to decide the `SmtpClient`'s TLS
  posture, which asks `IsCleartextOutsideDevelopment` first and passes its logger to `Resolve` only for
  the first such sender of the process; `SensitiveDataLoggingGate` does not call it, its XML doc only names it as the precedent for treating an unknown environment as production.
  Covered by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Mail/SmtpTransportSecurityTests.cs`, and the
  once-per-process warning by `.../Mail/SmtpEmailSenderTests.cs`.

---

### KeyRingPersistenceNoticeExtensions
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.DataProtection` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DataProtection/KeyRingPersistenceNotice.cs` · Level 2 · class (static)

- **What it is**: the registration entry point for the unpersisted-key-ring startup notice, one `extension(IServiceCollection)` block exposing `AddKeyRingPersistenceNotice`.

- **Depends on**: [KeyRingDependentFeature](#keyringdependentfeature) and [KeyRingPersistenceNoticeService](#keyringpersistencenoticeservice); externals `Microsoft.Extensions.DependencyInjection` (with its `Extensions` namespace for `TryAddEnumerable`) and `Microsoft.Extensions.Hosting`.

- **Concept**: record a dependency, register the check once. `[Rubric §29, Resilience & Business Continuity]`: each caller states what it protects under the key ring, and the one hosted service that reads those records warns a non-Development host with no key-ring persistence (Azure App Service excepted, because the platform persists the ring) that a restart, a redeploy or a second replica will leave that data unreadable. `[Rubric §15, Best Practices & Code Quality]`: `TryAddEnumerable` makes the hosted-service registration idempotent, so independent features can each call it without coordinating.

- **Walkthrough**:
  - `AddKeyRingPersistenceNotice(protectedData)`: guards `services` and a null-or-whitespace `protectedData`, adds a `KeyRingDependentFeature` singleton carrying the text, and adds `KeyRingPersistenceNoticeService` as an `IHostedService` through `TryAddEnumerable`, once however many callers ask. Returns the collection for chaining.
  - The XML doc names the framework callers and invites a host to call it for its own feature that keeps protected data beyond one request, such as a protected token stored in a database.
  - The class carries a `CA1708` suppression: a false positive on the compiler-generated grouping members of `extension(T)` blocks.

- **Why it's built this way**: placing the call inside each feature's own registration means a host that never calls `AddTwoFactorAuthentication` or `AddWebhooks` never sees a warning about them, and the warning text lists exactly the features the host wired.

- **Where it's used**: `AddTwoFactorAuthentication` records "two-factor secrets" (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`), `AddWebhooks` records "webhook signing secrets" (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs`), and the API layer records "session cookies" (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`).

---

### BrokerWire
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerWire.cs` · Level 3 · class (internal, static)

- **What it is**: the handful of wire-format facts the publish side ([`BrokerMessageBus`](group-04-events-outbox.md#brokermessagebus)) and the receive side ([`BrokerReceivePipeline`](#brokerreceivepipeline)) must agree on: the JSON options the message body is written and read with, and the trace source both hops report on.

- **Depends on**: [`OutboxMessage`](group-04-events-outbox.md#outboxmessage), whose internal `SerializerOptions` instance it reuses. Externals: `System.Diagnostics.ActivitySource` and `System.Text.Json`.

- **Concept introduced: one definition of a contract both ends of a hop share.** `[Rubric §10, Messaging & Integration Architecture]` assesses whether a message survives the trip between processes unchanged. A publisher and a consumer that each build their own serializer options can drift apart one setting at a time and only disagree in production, so both ends read the one static instance here. `[Rubric §13, Observability & Operability]`: the broker hop is where a distributed trace most often breaks, so publish and delivery report on one named source and are parented across the broker through the W3C `traceparent` header.

- **Walkthrough**:
  - `ActivitySourceName = "MMCA.Common.Messaging"`: one Producer span per publish and one Consumer span per delivery.
  - `MessagingSystem = "mmca"`: the `messaging.system` tag value stamped on both spans.
  - `ActivitySource`: the single shared source built from the name.
  - `JsonOptions`: the very instance `OutboxMessage.SerializerOptions` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`), a plain `new()`, so the System.Text.Json defaults apply and a reference cycle throws rather than being silently cut. An event that round-trips through the outbox therefore round-trips through the broker in exactly the same shape.

- **Why it's built this way**: the options are a shared reference rather than a copy, so a change to one hop's options cannot leave the other behind; `OutboxMessage` keeps its instance `internal` precisely so the broker wire can serialize with it. The source name is a literal that MMCA.Common.Aspire subscribes by name, because that package has no reference to Infrastructure (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`).

- **Where it's used**: `BrokerMessageBus` starts the Producer span, stamps `messaging.system` and serializes the body with `JsonOptions` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMessageBus.cs`); `BrokerReceivePipeline` deserializes with the same options and starts the Consumer span named after the host's queue, stamping `messaging.system` on it too (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`).

---

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### BrokerConsumerKind
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Broker` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerConsumerKind.cs` · Level 0 · enum

- **What it is**: says how a host consumes one subscribed integration event: `Current = 0` delivers it to the handlers of its own type, `Upcasted = 1` treats it as a retired contract that is upcast to its terminal successor first.
- **Depends on**: nothing first-party.
- **Concept**: a two-value switch carried on every [`BrokerSubscription`](#brokersubscription); the upcasting idea itself belongs to [ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html) and is taught at [`UpcastingIntegrationEventConsumer<TEvent>`](#upcastingintegrationeventconsumertevent).
- **Walkthrough**: explicit numeric values, with `Current` as the default.
- **Why it's built this way**: one subscription list serves both kinds, so the receive pipeline needs only this flag to pick the consumer type: [`BrokerConsumerBuilder`](#brokerconsumerbuilder) maps `Upcasted` to `UpcastingIntegrationEventConsumer<>` and anything else to `IntegrationEventConsumer<>` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerConsumerBuilder.cs`).
- **Where it's used**: set by `RegisterIntegrationEventConsumer` and `RegisterUpcastedIntegrationEventConsumer`, and named in the duplicate-registration error.

### BrokerDisposition
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Broker` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerDisposition.cs` · Level 0 · record (abstract)

- **What it is**: the closed set of outcomes the framework receive pipeline hands back to a transport for one delivered message: complete it, redeliver it later, or dead-letter it.
- **Depends on**: [`BrokerHeaders`](#brokerheaders) (the redelivery-count header the `Redeliver` case documents).
- **Concept introduced, the disposition as a value.** `[Rubric §10, Messaging & Integration]` assesses whether delivery, retry and poison handling are explicit and consistent across transports; here the decision about a message is made once, in transport-neutral code, and returned as data, so every transport (RabbitMQ, PostgreSQL, Azure Service Bus, Amazon SQS) only has to *apply* a verdict it did not compute. The type's summary names the one exception: the PostgreSQL receiver's delivery limit, where a row claimed too often without a decision is dead-lettered by the receiver itself, as `delivery-limit` after more than `MaxUnexplainedClaims` claims (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlReceiver.cs`). `[Rubric §2, Design Patterns]`: an abstract record with nested sealed records is the C# shape of a discriminated union; consumers `switch` on the three cases.
- **Walkthrough**: `Complete` is a shared singleton [`Completed`](#completed) instance; the three nested cases are [`Completed`](#completed), [`Redeliver`](#redeliver) and [`DeadLetter`](#deadletter). The doc comments define the contract each transport implements: `Redeliver` enqueues a delayed copy with every other header and the body unchanged, then acknowledges the original, except on PostgreSQL, whose applier keeps the original row on the queue, hidden until the delay passes, with the redelivery-count header set (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlDispositionApplier.cs`); `DeadLetter` covers a poison message, an unknown event, an origin that does not verify while origin signing is enforced, an event past the host's inbox horizon, exhausted retries and redeliveries, and (on PostgreSQL only) a row claimed too many times without a decision, and moves the message to the dead-letter location with reason and detail "where the broker allows", then acknowledges it.
- **Why it's built this way**: retry, redelivery and dead-lettering live once in the framework pipeline and `BrokerTransportPolicies`, shared by every transport (`MMCA.Common/AGENTS.md`, Microservices Extraction Boundaries); the poison and redelivery policy is [ADR-087](https://ivanball.github.io/docs/adr/087-broker-poison-message-handling.html), and the native-transport extension point is [ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html).
- **Where it's used**: produced by [`BrokerReceivePipeline`](#brokerreceivepipeline) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`) and, for the delivery limit only, by [`PostgreSqlReceiver`](#postgresqlreceiver); applied by [`RabbitMqDispositionApplier`](#rabbitmqdispositionapplier), [`PostgreSqlDispositionApplier`](#postgresqldispositionapplier) and the cloud adapters' delivery handlers (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusDeliveryHandler.cs`, `MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsDeliveryHandler.cs`).

### BrokerHeaders
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Broker` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerHeaders.cs` · Level 0 · class (static)

- **What it is**: the header-name constants that make up the framework's wire contract on every broker.
- **Depends on**: nothing first-party.
- **Concept**: a shared wire vocabulary. `[Rubric §9, API & Contract Design]` assesses whether a contract is explicit and stable; here the message envelope is a fixed set of named headers independent of any broker SDK, so a publisher on one transport and the receive pipeline agree on names by construction.
- **Walkthrough**: `EventName = "mmca-event-name"` (the receiver resolves the subscription and CLR type from it); `MessageId = "mmca-message-id"` (a copy of the event's own `MessageId`, the value the inbox dedupes on; the consumer reads that value from the deserialized event, not from this header); `RedeliveryCount = "mmca-redelivery-count"` (absent means none); `ContentType = "content-type"` with `JsonContentType = "application/json"` (the only body type the framework writes); `TraceParent = "traceparent"` and `TraceState = "tracestate"` for W3C trace context.
- **Why it's built this way**: the event name, the message id and the redelivery counter must survive any broker, so they travel as string-valued headers whose names and values each transport carries unchanged (as application properties, one packed message attribute on SNS/SQS, or a column), and a broker that widens or retypes properties cannot change what the receiver reads (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/OutgoingBrokerMessage.cs`); inbox dedupe is [ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html).
- **Where it's used**: [`BrokerMessageBus`](group-04-events-outbox.md#brokermessagebus) writes `EventName`, `MessageId`, `ContentType` and the trace headers (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMessageBus.cs`); [`IncomingBrokerMessage`](#incomingbrokermessage) reads `EventName` and `RedeliveryCount`; [`BrokerReceivePipeline`](#brokerreceivepipeline) reads the trace headers and `MessageId` for its Consumer span and names the `EventName` header in its unknown-event detail; [`OriginEnvelope`](#originenvelope) signs over `MessageId` and `EventName`. `RedeliveryCount` is written by each transport when it applies a [`Redeliver`](#redeliver) disposition.
- **Caveats / not-in-source**: the `MMCA-*` ambient-origin headers restored by the consumer are not declared here: their names are `MessageHeaders` constants (`MMCA.Common/Source/Core/MMCA.Common.Shared/Messaging/MessageHeaders.cs`), as the type's summary notes, and restoring them belongs to [`AmbientOrigin`](#ambientorigin).

### Completed
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Broker` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerDisposition.cs` · Level 0 · record (sealed, nested in `BrokerDisposition`)

- **What it is**: the [`BrokerDisposition`](#brokerdisposition) case meaning "handled, or deliberately skipped as a duplicate: acknowledge and remove it".
- **Depends on**: [`BrokerDisposition`](#brokerdisposition).
- **Concept**: see [`BrokerDisposition`](#brokerdisposition).
- **Walkthrough**: no members; callers use the shared `BrokerDisposition.Complete` instance rather than allocating one.
- **Where it's used**: returned when the consumer succeeds (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`). The built-in appliers handle it as their fallback: PostgreSQL deletes the row in its default branch (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlDispositionApplier.cs`) and RabbitMQ publishes nothing (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqDispositionApplier.cs`), after which its receiver acknowledges the message; the vendor delivery handlers match it explicitly (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusDeliveryHandler.cs`, `MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsDeliveryHandler.cs`).
- **Caveats / not-in-source**: a search for the name `Completed` also finds unrelated identifiers, for example a private helper of `UsersAdminControllerBase` and the `OfflineWriteOutcome.Completed` enum value; neither is this record.

### OutgoingBrokerMessage
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Broker` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/OutgoingBrokerMessage.cs` · Level 0 · record (sealed)

- **What it is**: a serialized integration event ready to publish: `Topic`, `EventName`, `MessageId`, `Body` and `Headers`.
- **Depends on**: BCL only (`ReadOnlyMemory<byte>`, `IReadOnlyDictionary<string, string>`).
- **Concept**: the transport-neutral publish envelope; its receive-side twin is [`IncomingBrokerMessage`](#incomingbrokermessage).
- **Walkthrough**: a positional record; `Body` is already-serialized bytes and `Headers` carries the [`BrokerHeaders`](#brokerheaders) entries. `EventName` and `MessageId` duplicate header values as typed fields so a transport need not parse them back.
- **Why it's built this way**: the serializer and header stamping run once in [`BrokerMessageBus`](group-04-events-outbox.md#brokermessagebus) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMessageBus.cs`), so each publisher only maps an envelope onto its SDK.
- **Where it's used**: the message argument of [`IBrokerPublisher`](#ibrokerpublisher)`.PublishAsync`, and of the PostgreSQL message store's `PublishAsync` ([`IPostgreSqlMessageStore`](#ipostgresqlmessagestore), `IPostgreSqlMessageStore.cs`), each beside a `CancellationToken`.

### BrokerSubscription
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Broker` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerSubscription.cs` · Level 1 · record (sealed)

- **What it is**: one integration event a host consumes: its wire `EventName`, CLR `EventType`, the `Topic` it is published on, and its [`BrokerConsumerKind`](#brokerconsumerkind).
- **Depends on**: [`BrokerConsumerKind`](#brokerconsumerkind).
- **Concept**: the unit of [`BrokerTopology`](#brokertopology); a transport binds one topic per subscription to the host's queue.
- **Walkthrough**: a one-line positional record.
- **Why it's built this way**: name and topic are computed once at registration with [`BrokerNaming`](#brokernaming) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerConsumerBuilder.cs`), so the receiver never recomputes them per message.
- **Where it's used**: built by [`BrokerConsumerBuilder`](#brokerconsumerbuilder), held by [`BrokerTopology`](#brokertopology), and looked up by [`BrokerReceivePipeline`](#brokerreceivepipeline) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`).

### DeadLetter
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Broker` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerDisposition.cs` · Level 1 · record (sealed, nested in `BrokerDisposition`)

- **What it is**: the [`BrokerDisposition`](#brokerdisposition) case for a message that cannot be handled: move it to the dead-letter location with `Reason` and `Detail`, then acknowledge it.
- **Depends on**: [`BrokerDisposition`](#brokerdisposition).
- **Concept**: see [`BrokerDisposition`](#brokerdisposition); poison handling is [ADR-087](https://ivanball.github.io/docs/adr/087-broker-poison-message-handling.html).
- **Walkthrough**: `Reason` is a short machine-friendly string and `Detail` a nullable human-readable description. The pipeline uses five reasons: `unknown-event`, `poison`, `handler-failed`, `past-inbox-horizon` and `origin-unverified` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`). An unknown event or an undeserializable body is dead-lettered immediately, since no retry can fix it; so is a message whose origin does not verify while origin signing is enforced and an event older than the host's inbox horizon, both before any handler runs. A handler failure is dead-lettered only after every redelivery is spent.
- **Where it's used**: produced by [`BrokerReceivePipeline`](#brokerreceivepipeline), and by [`PostgreSqlReceiver`](#postgresqlreceiver) with the sixth reason, `delivery-limit`, for a row claimed too often without a decision; applied by each transport's disposition applier or delivery handler.

### IBrokerPublisher
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Broker` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/IBrokerPublisher.cs` · Level 1 · interface

- **What it is**: the publish half of a broker transport: one method, `PublishAsync(OutgoingBrokerMessage, CancellationToken)`.
- **Depends on**: [`OutgoingBrokerMessage`](#outgoingbrokermessage).
- **Concept**: a narrow port per transport. `[Rubric §1, SOLID]` (interface segregation, dependency inversion): the framework's bus depends on this one-method abstraction, and each transport supplies only an implementation, so adding a broker never touches the publish path.
- **Walkthrough**: the contract carries the body and every header unchanged. When `MessageBus:ProvisionTopology` is set, a transport whose topics are broker entities creates a missing topic first; on PostgreSQL a topic is only a name in `subscriptions`, so there is nothing to create. The returned task completes when the broker has accepted the message.
- **Why it's built this way**: a transport supplies its `IBrokerPublisher`, its hosted receiver and what those two need on that broker (connections, a topology provisioner or migrator, a cleanup service); the publish and consume logic around them is shared framework code (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`; `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/IBrokerTransport.cs`). See [ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html) and [ADR-134](https://ivanball.github.io/docs/adr/134-cloud-neutral-core-vendor-adapters.html).
- **Where it's used**: consumed by [`BrokerMessageBus`](group-04-events-outbox.md#brokermessagebus); implemented by [`RabbitMqPublisher`](#rabbitmqpublisher), [`PostgreSqlPublisher`](#postgresqlpublisher), and the Azure Service Bus and Amazon SQS publishers in the vendor adapters.

### IncomingBrokerMessage
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Broker` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/IncomingBrokerMessage.cs` · Level 1 · record (sealed)

- **What it is**: a delivered message as the receive pipeline sees it: `Body`, `Headers`, and the broker's own `BrokerMessageId`.
- **Depends on**: [`BrokerHeaders`](#brokerheaders).
- **Concept**: the receive-side envelope, the twin of [`OutgoingBrokerMessage`](#outgoingbrokermessage).
- **Walkthrough**: `EventName` reads the `mmca-event-name` header or returns `null`. `RedeliveryCount` parses the `mmca-redelivery-count` header with `NumberStyles.None` and the invariant culture, so an absent or malformed value (including a sign) reads as zero.
- **Why it's built this way**: tolerant parsing means a tampered or foreign header degrades to "first attempt" rather than throwing inside the receive loop. `BrokerMessageId` is kept separate from the event's own `MessageId` header because it is only used for logging the broker-side delivery (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`).
- **Where it's used**: built by each transport receiver (for example [`RabbitMqReceiver`](#rabbitmqreceiver), [`PostgreSqlReceiver`](#postgresqlreceiver)) and the vendor message mappings, then passed to [`IBrokerReceivePipeline`](#ibrokerreceivepipeline).

### Redeliver
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Broker` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerDisposition.cs` · Level 1 · record (sealed, nested in `BrokerDisposition`)

- **What it is**: the [`BrokerDisposition`](#brokerdisposition) case for a second-level redelivery: enqueue a copy visible after `Delay` with the redelivery-count header set to `RedeliveryCount`, then acknowledge the original.
- **Depends on**: [`BrokerDisposition`](#brokerdisposition), [`BrokerHeaders`](#brokerheaders).
- **Concept**: second-level redelivery per [ADR-087](https://ivanball.github.io/docs/adr/087-broker-poison-message-handling.html): after in-process retries fail, the message leaves the consumer and comes back later, instead of holding the delivery.
- **Walkthrough**: [`BrokerReceivePipeline`](#brokerreceivepipeline) returns it while `redeliveryCount < _redeliveryIntervals.Length`, taking the delay from the interval at the current count and incrementing the count (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`); the count read comes from [`IncomingBrokerMessage`](#incomingbrokermessage)`.RedeliveryCount`.
- **Where it's used**: applied by the transport appliers and vendor delivery handlers, each with its own delay mechanism. PostgreSQL makes no copy: its applier hides the original row until the delay passes ([`PostgreSqlDispositionApplier`](#postgresqldispositionapplier)).
- **Caveats / not-in-source**: the redelivery intervals are built once, in the pipeline's constructor, by `BrokerTransportPolicies.BuildRedeliveryIntervals` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/BrokerTransportPolicies.cs`): `MessageBus:RedeliveryIntervalsSeconds`, or the default `[60, 600, 3600]` seconds (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`), each clamped to the transport's `MaxRedeliveryDelay`, which `AddBrokerMessaging` passes in (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`).

### BrokerNaming
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Broker` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerNaming.cs` · Level 2 · class (static)

- **What it is**: the deterministic naming rules for broker entities: event wire names, topics, the host queue name, length fitting, and kebab casing.
- **Depends on**: [`EventNameResolver`](group-04-events-outbox.md#eventnameresolver) (for an [`EventNameAttribute`](group-02-domain-building-blocks.md#eventnameattribute) declared name); BCL `SHA256`, `StringBuilder`.
- **Concept**: naming as a pure function. `[Rubric §7, Microservices Readiness]` assesses whether services can be split and redeployed independently; because every host derives the same names from the same inputs, a publisher and a separately deployed consumer agree on topics with one shared setting, `Application:Namespace`, which `AddBrokerMessaging` requires on every broker host.
- **Walkthrough**:
  - `EventName(Type)`: kebab-case of the declared `[EventName]` when present, otherwise the CLR full name, so equal short names in different modules never share a topic.
  - `Topic(applicationNamespace, eventName)`: `{kebab(namespace)}-{eventName}`.
  - `Queue(configured, applicationName)`: the configured `MessageBus:QueueName` (kebab-cased) when set, else the kebab application name with a trailing `-service` trimmed (only when derived, and only if something remains); throws `InvalidOperationException` when neither yields a name.
  - `Fit(name, maxLength)`: returns a name within the limit unchanged; otherwise keeps the leading characters (trailing `-` trimmed) and appends `-` plus the first 8 lowercase hex digits of its SHA-256. `maxLength` must be at least 16.
  - `Kebab(value)`: lowercases ASCII letters and digits, collapses every other run to one `-`, and also breaks at a lower-to-upper boundary (`UserRegistered` becomes `user-registered`).
- **Why it's built this way**: topics are prefixed with the application namespace so two applications sharing a broker never publish onto each other's topics (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). The hash suffix in `Fit` keeps two long names distinct and identical on every host.
- **Where it's used**: [`BrokerConsumerBuilder`](#brokerconsumerbuilder), [`BrokerTopology`](#brokertopology)`.TopicFor`, `AddBrokerMessaging` for the queue, [`BrokerMessageBus`](group-04-events-outbox.md#brokermessagebus) for the published event's wire name, [`RabbitMqNames`](#rabbitmqnames), [`PostgreSqlTransportSql`](#postgresqltransportsql) for the notification channel, and the Azure and AWS entity-name helpers; the `BrokerTopologyBicepTests` of ADC and Store check infrastructure names against it.

### IBrokerConsumerBuilder
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Broker` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/IBrokerConsumerBuilder.cs` · Level 2 · interface

- **What it is**: the fluent registration surface a host uses to declare which integration events it consumes from the broker.
- **Depends on**: [`IIntegrationEvent`](group-04-events-outbox.md#iintegrationevent) (the generic constraint).
- **Concept**: declarative subscription. `[Rubric §10, Messaging & Integration]`: a host lists its consumed events once, and the topology, the per-subscription consumer registration and the broker bindings are all derived from that list.
- **Walkthrough**: `RegisterIntegrationEventConsumer<TEvent>()` delivers each message to every `IIntegrationEventHandler<TEvent>` in the host through the inbox. `RegisterUpcastedIntegrationEventConsumer<TEvent>()` drains a retired contract, upcasting it to its terminal successor and delivering to that contract's handlers; pair it with `AddEventUpcaster<TEvent, TNew, TUpcaster>()` and a plain registration for the current contract, never register both kinds for the same type, and with no upcaster registered it degrades to ordinary dispatch. Both throw `InvalidOperationException` when the type is already registered.
- **Why it's built this way**: registering the same event both ways would bind two consumers to one wire name; the builder rejects it by type or by wire name (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerConsumerBuilder.cs`). Upcasting is [ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html).
- **Where it's used**: implemented by [`BrokerConsumerBuilder`](#brokerconsumerbuilder), passed to the `configureConsumers` callback of `AddBrokerMessaging`; ADC's per-service registrations (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/ConferenceBrokerConsumers.cs`, `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/EngagementBrokerConsumers.cs`, `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/IdentityBrokerConsumers.cs`) call it, and so do Store's Catalog and Sales services (`CatalogBrokerConsumers.cs`, `SalesBrokerConsumers.cs`) and the Helpdesk API host (`BrokerConsumers.cs`).

### IBrokerReceivePipeline
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Broker` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/IBrokerReceivePipeline.cs` · Level 2 · interface

- **What it is**: the transport-neutral handling of one delivered message: `ProcessAsync(IncomingBrokerMessage, CancellationToken)` returning a [`BrokerDisposition`](#brokerdisposition).
- **Depends on**: [`IncomingBrokerMessage`](#incomingbrokermessage), [`BrokerDisposition`](#brokerdisposition).
- **Concept**: the split between "decide" and "apply". `[Rubric §14, Testability]` assesses whether behavior can be verified without infrastructure; because the decision is returned as a value, the pipeline is unit-tested without a broker, and a transport's tests can check how it applies each of the three dispositions.
- **Walkthrough**: one method; the cancellation token fires when the host is stopping.
- **Why it's built this way**: the framework pipeline owns trace context, origin restore, inbox, retry and dead-lettering, and a transport only receives and applies, with one exception: the PostgreSQL receiver dead-letters a row claimed too often without a decision, without calling the pipeline (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`; `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/IBrokerTransport.cs`).
- **Where it's used**: registered as a singleton [`BrokerReceivePipeline`](#brokerreceivepipeline); called by [`RabbitMqReceiver`](#rabbitmqreceiver), [`PostgreSqlReceiver`](#postgresqlreceiver), and the Azure and AWS delivery handlers.

### BrokerTopology
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Broker` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerTopology.cs` · Level 3 · class (sealed)

- **What it is**: a host's complete broker shape: the application namespace topics are prefixed with, the host's queue name, and the subscriptions bound to that queue, with lookup by wire name.
- **Depends on**: [`BrokerSubscription`](#brokersubscription), [`BrokerNaming`](#brokernaming), [`BrokerHeaders`](#brokerheaders) (doc reference).
- **Concept**: one immutable description that every transport provisions from and the receive pipeline routes by. `[Rubric §13, Observability & Operability]` (as configuration safety): a duplicate subscription fails at startup, not as a silently misrouted message.
- **Walkthrough**: the constructor guards its arguments, rejects two subscriptions with the same event name with an `InvalidOperationException` naming both registration methods, and indexes the rest in an ordinal dictionary. `ApplicationNamespace`, `QueueName` and `Subscriptions` (registration order) are read-only properties. `TopicFor(Type)` composes [`BrokerNaming`](#brokernaming)`.Topic` and `.EventName`. `TryGetSubscription(eventName, out subscription)` is the per-message lookup.
- **Why it's built this way**: [`BrokerConsumerBuilder`](#brokerconsumerbuilder) already rejects duplicates; the constructor repeats the check because the topology is public and can be built directly (as tests do).
- **Where it's used**: built once and registered as a singleton by `AddBrokerMessaging` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`), which also registers one scoped consumer per subscription. Read by [`BrokerReceivePipeline`](#brokerreceivepipeline), [`BrokerMessageBus`](group-04-events-outbox.md#brokermessagebus), [`BrokerTransportContext`](#brokertransportcontext), and every receiver and provisioner.

### MessageBusProviders

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/MessageBusProviders.cs` · Level 0 · class (public static)

- **What it is**: the vocabulary of `MessageBus:Provider`. Three public string constants name the transports the core package ships (`InProcess`, `RabbitMq`, `PostgreSql`), three internal predicates compare a configured value against them case-insensitively, and an internal lookup table names the adapter package and registration call for the two cloud transports the framework knows about.

- **Depends on**: nothing first-party. BCL only (`StringComparer.OrdinalIgnoreCase`, `string.Equals`).

- **Concept introduced, transport selection as a configuration string.** `[Rubric §7, Microservices Readiness]` assesses whether the move from one process to many is a deployment change rather than a code change, and this class is where that move is spelled. The same host binary runs as a modular monolith with `InProcess` (the default when the setting is blank), as a development microservice deployment on `RabbitMq`, or on the built-in PostgreSQL transport against any PostgreSQL database with `PostgreSql`. `[Rubric §33, Developer Experience]` assesses whether a misconfiguration tells the developer how to fix it: `KnownAdapterTransports` exists only to make the "unknown provider" error actionable, and its doc says it registers nothing. The provider switch itself is [ADR-066](https://ivanball.github.io/docs/adr/066-broker-transport-selection.html); the cloud-neutral split behind the adapter table is [ADR-134](https://ivanball.github.io/docs/adr/134-cloud-neutral-core-vendor-adapters.html).

- **Walkthrough**
  - `InProcess = "InProcess"`, `RabbitMq = "RabbitMq"`, `PostgreSql = "PostgreSql"`. The `PostgreSql` doc lists what lives in the database's tables (topic-to-queue subscriptions, queued messages, where a delayed redelivery is a row hidden until its `visible_after`, and dead letters) and stresses that the broker is a database, not a cloud service, so any managed or self-hosted PostgreSQL serves.
  - `KnownAdapterTransports` is an `OrdinalIgnoreCase` dictionary of `(Package, Registration)` pairs: `AzureServiceBus` maps to `MMCA.Common.Azure` and `services.AddAzureServiceBusTransport()`, `AmazonSqs` to `MMCA.Common.Aws` and `services.AddAmazonSqsTransport()`.
  - `IsInProcess(provider)` is true for a null, empty or whitespace value as well as for `InProcess`, which is what makes in-process dispatch the zero-configuration default. `IsRabbitMq` and `IsPostgreSql` are plain case-insensitive equality checks.

- **Why it's built this way**: keeping the names as constants in one place means the selection logic and the inbox and outbox defaults compare against the same strings. Keeping the adapter table internal and descriptive (a package name plus a call, never a type reference) is what lets the core package name a cloud transport in an error message without referencing its SDK, which [ADR-134](https://ivanball.github.io/docs/adr/134-cloud-neutral-core-vendor-adapters.html) forbids.

- **Where it's used**: `AddBrokerMessaging` returns before registering any broker service when `IsInProcess` holds (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`), and `EnsureOutboxAvailableForProvider` tests `IsInProcess` before it refuses a disabled outbox. `ResolveBrokerTransport` returns [RabbitMqBrokerTransport](#rabbitmqbrokertransport) or [PostgreSqlBrokerTransport](#postgresqlbrokertransport) for the built-in names, and otherwise builds its failure from these members: the available list starts with the three constants and the remedy quotes the `KnownAdapterTransports` entry when one matches. [MessageBusSettings](#messagebussettings) defaults `Provider` to `InProcess` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`) and resolves `IsInboxEnabled` and the `IsOutboxEnabled` default from `IsInProcess`, and each built-in transport returns its constant as its `Name`. [StartupConfigurationSummaryService](#startupconfigurationsummaryservice) logs the bound `MessageBusSettings.Provider` (`InProcess` when unset) and does not reference the type (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/StartupConfigurationSummaryService.cs`).

- **Caveats / not-in-source**: `KnownAdapterTransports` carries only the Azure and AWS entries; a provider name for any other adapter falls through to the generic "register an `IBrokerTransport` named ..." remedy.

---

### OriginHop

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.OriginSigning` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginHop.cs` · Level 0 · enum (internal)

- **What it is**: the background hop an origin (the user, roles, permissions, tenant and correlation id a handler is restored to) travels on, and so where its signature is carried: a broker message, an outbox row or an internal-command row.

- **Depends on**: nothing.

- **Concept**: origin signing is taught at [OriginSigner](#originsigner). The hop matters to it because the signer writes the hop's wire name into the MAC input (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs`), so a signature computed for one hop does not verify on another.

- **Walkthrough**
  - `Broker = 0`: the signature rides in the `MMCA-Origin-Signature` header.
  - `Outbox = 1` and `InternalCommand = 2`: the signature rides inside the row's `UserPermissions` object.

- **Where it's used**: [OriginEnvelope](#originenvelope)`.ForBroker` fixes `Broker` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginEnvelope.cs`), and `ForRow` takes the hop from its caller. [OriginSigningSaveChangesInterceptor](group-07-persistence-ef-core.md#originsigningsavechangesinterceptor) signs new rows as `Outbox` and `InternalCommand` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/OriginSigningSaveChangesInterceptor.cs`); [OutboxProcessor](group-04-events-outbox.md#outboxprocessor) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Dispatch.cs`) and [InternalCommandProcessor](group-07-persistence-ef-core.md#internalcommandprocessor) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs`) pass it to [AmbientOrigin](#ambientorigin)`.RestoreRow` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`). [OriginSigningMetrics](#originsigningmetrics) maps it to the `hop` tag.

---

### OriginSigningMode

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.OriginSigning` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningMode.cs` · Level 0 · enum (public)

- **What it is**: the posture of origin signing, bound from `MessageBus:OriginSigning:Mode`: off, permissive (verify but restore anyway) or enforcing.

- **Depends on**: [OriginSigningSettings](#originsigningsettings) (its `Enforce` doc refers to `EnforceAfterUtc`).

- **Concept**: `[Rubric §11, Security]` assesses whether a control can be rolled out without an outage and still ends up enforced. The three values are that rollout spelled out: `Permissive` is the grace posture in which old, unsigned messages and rows still run (with a Warning and a count), and `Enforce` refuses them, from the `EnforceAfterUtc` cutoff when one is set and at once otherwise, so one deployment can both ship the keys and schedule enforcement. The mechanism is taught at [OriginSigner](#originsigner).

- **Walkthrough**
  - `Off = 0`: neither signs nor verifies; every origin is restored as it arrives.
  - `Permissive = 1`: signs when a key is configured and verifies, but restores an unsigned or failed origin anyway with a Warning and a `mmca.origin.verifications` count. The default.
  - `Enforce = 2`: treats an unsigned or failed origin as no user: a broker message is dead-lettered, an outbox or internal-command row runs with no user and none of the row's tenant, and either way the signer logs an Error. Until `EnforceAfterUtc` it behaves as `Permissive`.

- **Where it's used**: [OriginSigningSettings](#originsigningsettings)`.Mode` defaults to `Permissive` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningSettings.cs`). [OriginSigner](#originsigner) reads it in `IsActive`, `IsGraceOpen` and the private `IsEnforcing` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs`). [OriginSigningSettingsValidator](#originsigningsettingsvalidator) fails `Enforce` with no key (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningSettingsValidator.cs`), and [OriginSigningNoticeService](#originsigningnoticeservice) prints it in its Warning.

- **Caveats / not-in-source**: `Permissive` with no key configured does nothing at all: the signer is active only when the mode is not `Off` and a current key exists, so `Verify` returns `NotChecked` without counting.

---

### OriginVerdict

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.OriginSigning` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginVerdict.cs` · Level 0 · enum (internal)

- **What it is**: what [OriginSigner](#originsigner)`.Verify` decided about one origin, and so what the hop restores.

- **Depends on**: nothing.

- **Concept**: cross-reference [OriginSigner](#originsigner). The verdict folds the outcome (verified, unsigned, mismatch and so on) and the posture into the one decision a caller acts on.

- **Walkthrough**
  - `NotChecked = 0`: signing is off or unconfigured, or the origin carries nothing to protect; restore it as it is.
  - `Verified = 1`: the signature verified.
  - `Tolerated = 2`: unsigned or failed, restored anyway because signing is not enforcing yet (logged as a Warning).
  - `Rejected = 3`: unsigned or failed under enforcement; restore no user and none of the row's tenant (logged as an Error).

- **Why it's built this way**: the signer logs and counts inside `Verify` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs`), so every caller compares against `Rejected` only and cannot log a tolerated origin differently from another hop.

- **Where it's used**: [BrokerReceivePipeline](#brokerreceivepipeline)`.IsOriginRejected` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`) and [AmbientOrigin](#ambientorigin)`.RestoreRow`, which on `Rejected` restores only the correlation id, so the row runs with no user and without the tenant it claims; a scope opened for a tenant's own database keeps that database's tenant (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/OriginSigning/OriginSignerTests.cs`.

---

### OriginSigningMetrics

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.OriginSigning` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningMetrics.cs` · Level 1 · class (internal static)

- **What it is**: the meter and the one counter origin signing emits, plus the wire name of an [OriginHop](#originhop).

- **Depends on**: [OriginHop](#originhop); BCL `System.Diagnostics.Metrics.Meter` and `Counter<long>`.

- **Concept**: `[Rubric §13, Observability and Operability]` assesses whether an operator can see a control working before it starts refusing traffic. During a rollout's grace window nothing fails, so this counter and the Warning [OriginSigner](#originsigner) logs per tolerated origin are the signals that a publisher still sends unsigned origins; its doc names "a non-zero unsigned or mismatch rate after a rollout's cutoff" as the thing to look at.

- **Walkthrough**
  - `MeterName = "MMCA.Common.OriginSigning"` and the static `Meter`.
  - `Verifications`: counter `mmca.origin.verifications`, unit `{origin}`, tagged `hop`, `outcome` (`verified`, `unsigned`, `malformed`, `unknown-key`, `mismatch`) and `action` (`accepted`, `rejected`).
  - `WireName(this OriginHop)`: `broker`, `outbox`, `internal-command`, and `unknown` for any other value.

- **Where it's used**: [OriginSigner](#originsigner) adds one count per checked origin (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs`) and writes `WireName` into the MAC input. The Aspire service defaults subscribe the meter by its literal name (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`).

- **Caveats / not-in-source**: an origin that is `NotChecked` (signing inactive, or nothing to protect) is not counted, so a zero rate can also mean signing is off.

---

### OriginSigningSettings

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.OriginSigning` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningSettings.cs` · Level 1 · class (public sealed)

- **What it is**: the `MessageBus:OriginSigning` options: the [OriginSigningMode](#originsigningmode), the enforcement cutoff, and the HMAC keys by id with the one that signs.

- **Depends on**: [OriginSigningMode](#originsigningmode).

- **Concept**: `[Rubric §11, Security]` assesses key management as well as the primitive. The class doc lays out both: keys are opaque host secrets (a Key Vault secret, never a value in source) of at least `MinimumKeyLength` characters, every key verifies and only `CurrentKeyId` signs, so rotation is add, switch, then remove once nothing signed with the old key is in flight; and never reuse a token signing key here. The rollout is one deployment: ship the keys with `Mode = Enforce` and a fixed `EnforceAfterUtc` 24 to 48 hours later, in every service at once, because a publisher without keys sends unsigned messages the others refuse after the cutoff.

- **Walkthrough**
  - `SectionName = "MessageBus:OriginSigning"`, `MinimumKeyLength = 32`.
  - `Mode` defaults to `OriginSigningMode.Permissive`.
  - `EnforceAfterUtc`: before it, `Enforce` behaves as `Permissive`; null enforces at once. Its doc warns against a value computed at deploy time, which would reopen the grace window on every deployment.
  - `CurrentKeyId`: required when `Keys` holds any key.
  - `Keys`: get-only, an ordinal dictionary of key id to secret.

- **Where it's used**: bound and validated on start by [OriginSigningRegistration](#originsigningregistration), checked by [OriginSigningSettingsValidator](#originsigningsettingsvalidator), and read by [OriginSigner](#originsigner) and [OriginSigningNoticeService](#originsigningnoticeservice). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/OriginSigning/OriginSigningSettingsTests.cs`.

---

### BrokerTransportPolicies

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/BrokerTransportPolicies.cs` · Level 2 · class (public static)

- **What it is**: the receive-side policies every broker transport shares, as pure functions of [MessageBusSettings](#messagebussettings): the exponential in-process retry delay, the second-level redelivery intervals (clamped to a transport's delay cap), and the back-off before a message whose settle failed is offered again. The two backpressure knobs are deliberately not here: each transport reads `PrefetchCount` and `ConcurrentMessageLimit` directly, and on an `AddInfrastructure` host a value below 1 has already failed the host at start.

- **Depends on**: [MessageBusSettings](#messagebussettings) only. No transport library.

- **Concept introduced, one failure policy across interchangeable transports.** `[Rubric §10, Messaging and Integration]` assesses whether poison and transient failures are handled deliberately rather than by each transport's defaults, and `[Rubric §29, Resilience and Business Continuity]` assesses whether a transient fault is absorbed before it becomes a dead letter. Because [IBrokerTransport](#ibrokertransport) lets an adapter package supply the transport, the retry and redelivery numbers would otherwise be re-derived (and drift) per broker. This class is the single definition: the framework receive pipeline reads the retry delay and redelivery intervals from it. In-process retry absorbs a blip measured in seconds; second-level redelivery re-enqueues the message over one minute, ten minutes and one hour by default (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`), so an outage measured in minutes or hours does not dead-letter the event, and every in-process retry is exhausted before a redelivery is asked for. Poison-message handling is [ADR-087](https://ivanball.github.io/docs/adr/087-broker-poison-message-handling.html); the library policy that keeps the transports as framework code is [ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html).

- **Walkthrough**
  - `SettleFailureBackoff` is an internal 30-second wait before a message whose settle failed (the pipeline decided, but the ack, delete, redelivery or dead-letter write did not go through) is offered again. Without it a settle that fails every time (a missing permission, a broken dead-letter location) would re-deliver the message at once in a hot loop.
  - `RetryDelay(settings, retryNumber)` rejects a retry number below 1, doubles `RetryMinIntervalSeconds` per retry and caps the result at `RetryMaxIntervalSeconds`, with the exponent capped at 30. With the defaults (1 and 30 seconds) the five retries wait 1, 2, 4, 8 and 16 seconds; `RetryLimit` defaults to `5` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`).
  - `BuildRedeliveryIntervals(settings)` delegates to the two-argument overload with no cap.
  - `BuildRedeliveryIntervals(settings, maxRedeliveryDelay)` falls back to `MessageBusSettings.DefaultRedeliveryIntervalsSeconds` when nothing is configured, drops non-positive entries, and shortens every interval longer than the cap to the cap. A null or non-positive cap means no cap. A zero interval is dropped because it would redeliver immediately, which is what the in-process retry already does, and an empty result turns second-level redelivery off.
  - The backpressure knobs have no function here. `PrefetchCount` and `ConcurrentMessageLimit` carry `[Range(1, int.MaxValue)]` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`), which `AddInfrastructure` validates when the host starts (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`); `AddBrokerMessaging` binds the section without validation, and the built-in transports clamp both knobs to at least 1 themselves. Each transport applies its own default to a null value.

- **Why it's built this way**: as pure functions with no transport type in their signatures, the policies can be shared by transports that have nothing else in common (an AMQP channel, a PostgreSQL table, a cloud SDK receiver), and they are trivially unit-tested. Backpressure needs no shared policy once startup validation rejects a non-positive value: what is left is each broker's own default for an unset knob, which differs per transport and so belongs to the transport.

- **Where it's used**: [BrokerReceivePipeline](#brokerreceivepipeline) builds its intervals with the transport's `MaxRedeliveryDelay` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`) and waits `RetryDelay` between attempts. [PostgreSqlReceiver](#postgresqlreceiver) hides a row whose settle failed for `SettleFailureBackoff` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlReceiver.cs`) and [RabbitMqReceiver](#rabbitmqreceiver) waits it out before the message is offered again (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqReceiver.cs`); both count the failure on [BrokerMetrics](#brokermetrics)' `SettleFailureCounter` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMetrics.cs`). No transport calls it for backpressure: [PostgreSqlReceiverOptions](#postgresqlreceiveroptions) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlReceiverOptions.cs`), [RabbitMqBrokerTransport](#rabbitmqbrokertransport) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqBrokerTransport.cs`), `AmazonSqsReceiver` (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsReceiver.cs`) and `AzureServiceBusReceiver` (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusReceiver.cs`) each read the two settings directly. Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/BrokerTransportPoliciesTests.cs`.

- **Caveats / not-in-source**: the cap clamps rather than rejects, so a configured interval longer than a broker allows (Amazon SQS caps a delay at 15 minutes) runs at the cap without an error. `SettleFailureBackoff` is a fixed constant, not a configuration key.

---

### OriginSigningSettingsValidator

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.OriginSigning` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningSettingsValidator.cs` · Level 2 · class (internal sealed)

- **What it is**: the `IValidateOptions<OriginSigningSettings>` that fails the host at start on a key configuration that would sign nothing, sign with a missing key, or refuse every origin.

- **Depends on**: [OriginSigningSettings](#originsigningsettings), [OriginSigningMode](#originsigningmode); `Microsoft.Extensions.Options.IValidateOptions<T>`.

- **Concept**: `[Rubric §33, Developer Experience]` assesses whether a misconfiguration fails early with a message that names the fix. Every failure string quotes the configuration path to change, and the `Enforce`-without-keys message says why it is fatal ("every origin would be refused") and what to configure.

- **Walkthrough**
  - `Validate` collects every failure rather than stopping at the first.
  - Per key: the id must pass `IsValidKeyId` and the secret must be at least `MinimumKeyLength` characters.
  - With any key configured, `CurrentKeyId` must be non-empty and name one of them.
  - `Mode == Enforce` with no key fails.
  - `IsValidKeyId`: 1 to 64 characters, ASCII letters, digits, `-` and `_` only. The id travels inside the signature string (`v1.{keyId}.{mac}`), which the signer splits on `.` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs`).

- **Where it's used**: registered with `TryAddEnumerable` by [OriginSigningRegistration](#originsigningregistration) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningRegistration.cs`), which binds the options with `ValidateOnStart`. Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/OriginSigning/OriginSigningSettingsTests.cs`.

- **Caveats / not-in-source**: `Permissive` or `Off` with no keys passes validation by design; that posture is surfaced at runtime by [OriginSigningNoticeService](#originsigningnoticeservice) instead.

---

### BrokerTransportContext

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/BrokerTransportContext.cs` · Level 4 · class (public sealed)

- **What it is**: the parameter object every [IBrokerTransport](#ibrokertransport) receives: the bound `MessageBus` section, the resolved broker connection string (or null), the application configuration for any transport-specific keys, and the [BrokerTopology](#brokertopology) this host consumes.

- **Depends on**: [MessageBusSettings](#messagebussettings), [BrokerTopology](#brokertopology) and `Microsoft.Extensions.Configuration.IConfiguration`.

- **Concept**: `[Rubric §1, SOLID]` assesses whether a contract can grow without breaking its implementers. Bundling the inputs into one class keeps `IBrokerTransport.Register` at two parameters, so the framework can hand transports more context without changing a signature that adapter packages implement. The transport abstraction itself is taught at [IBrokerTransport](#ibrokertransport).

- **Walkthrough**
  - The constructor null-guards `settings`, `configuration` and `topology` but deliberately not `connectionString`, which is nullable.
  - `Topology` is the queue this host receives on and the topics bound to it; its doc notes it is also registered as a singleton so a hosted receiver can take it from DI.
  - `Settings` and `Configuration` are get-only.
  - `ConnectionString` is resolved, per its doc, from `MessageBus:ConnectionString`, then `ConnectionStrings:rabbitmq`, then `ConnectionStrings:messaging`; null means "none is set", in which case RabbitMQ uses its client default and PostgreSQL fails at registration.

- **Why it's built this way**: the null connection string is a meaningful value, not an error: [RabbitMqBrokerTransport](#rabbitmqbrokertransport) falls back to its client default, while [PostgreSqlBrokerTransport](#postgresqlbrokertransport) rejects it at registration because a PostgreSQL broker has no default host. The context carries the value and leaves that policy to each transport.

- **Where it's used**: built once at the end of `AddBrokerMessaging`, after the topology and the receive pipeline are registered, with the connection string from `ResolveBrokerConnectionString`, and passed to the selected transport's `Register` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). Read by both built-in transports and by the adapter transports [AzureServiceBusTransport](group-28-common-cloud-provider-adapters.md#azureservicebustransport) and [AmazonSqsTransport](group-28-common-cloud-provider-adapters.md#amazonsqstransport); constructed directly in `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/BrokerTransportRegistrationTests.cs`.

---

### IBrokerTransport

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/IBrokerTransport.cs` · Level 5 · interface

- **What it is**: the extension point a broker transport implements: a provider `Name` that `MessageBus:Provider` selects it by, the longest redelivery delay its broker can schedule, and one `Register` call that adds its publisher and hosted receiver.

- **Depends on**: [BrokerTransportContext](#brokertransportcontext) and `Microsoft.Extensions.DependencyInjection.IServiceCollection`.

- **Concept introduced, a pluggable transport behind a name.** `[Rubric §2, Design Patterns]` assesses whether a variation point is expressed as a strategy rather than a switch statement, and `[Rubric §32, Dependency and Supply-Chain]` assesses whether optional vendor dependencies stay out of the core. The boundary is narrow by design: `AddBrokerMessaging` owns everything that is the same on every broker (topology, wire format, the receive pipeline with origin restore, inbox, retry, redelivery and dead-letter decisions, the outbox-only publish path, tracing), and a transport only moves bytes: it publishes an [OutgoingBrokerMessage](#outgoingbrokermessage) to a topic, delivers each message on the host's queue to [IBrokerReceivePipeline](#ibrokerreceivepipeline), and carries out the [BrokerDisposition](#brokerdisposition) the pipeline returns. The one stated exception is the PostgreSQL receiver's delivery limit, a row claimed too often without a decision. The core ships RabbitMQ and PostgreSQL; a cloud broker is an adapter package with one registration method, so the core packages never reference a cloud broker's SDK. Application code never sees which transport won: it publishes through [IEventBus](group-04-events-outbox.md#ieventbus), which writes the outbox row, and [OutboxProcessor](group-04-events-outbox.md#outboxprocessor) sends the row through [IMessageBus](group-04-events-outbox.md#imessagebus) ([ADR-066](https://ivanball.github.io/docs/adr/066-broker-transport-selection.html), [ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html), [ADR-134](https://ivanball.github.io/docs/adr/134-cloud-neutral-core-vendor-adapters.html)).

- **Walkthrough**
  - `Name` is compared case-insensitively against `MessageBus:Provider` and is meant to be stable and vendor-shaped, for example `AzureServiceBus`.
  - `MaxRedeliveryDelay` is the broker's delay cap, or null for none; the receive pipeline clamps every redelivery interval to it (Amazon SQS caps a delay at 15 minutes).
  - `Register(services, context)` adds a singleton [IBrokerPublisher](#ibrokerpublisher) and a hosted receiver for `context.Topology`'s queue (a host with no subscriptions receives nothing: the built-in transports register no receiver, and the adapter receivers return at once); with `ProvisionTopology` set, the receiver creates topics, queue and bindings idempotently before receiving, and a publisher whose broker has topic entities creates a missing topic on first publish (PostgreSQL has none to create). It runs while `AddBrokerMessaging` runs, so a missing namespace or connection string throws at startup rather than at the first publish.

- **Why it's built this way**: making the transport an instance with a name, rather than an enum the core switches on, is what lets a new broker ship without a core release, and what keeps the core free of every cloud SDK. Keeping retry and dead-letter decisions in the shared pipeline means a new transport applies them instead of re-implementing them.

- **Where it's used**: `AddBrokerTransport` rejects a blank `Name` and registers the instance with `TryAddEnumerable` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). `ResolveBrokerTransport` returns a built-in for `RabbitMq` or `PostgreSql`, otherwise the last registered instance whose name matches, read off the service collection because the choice is made before any provider exists; with no match it throws an `InvalidOperationException` naming the available providers and the remedy. `AddBrokerMessaging` resolves the transport before registering anything, passes its `MaxRedeliveryDelay` to [BrokerReceivePipeline](#brokerreceivepipeline), and calls `Register` last. Implemented by [RabbitMqBrokerTransport](#rabbitmqbrokertransport), [PostgreSqlBrokerTransport](#postgresqlbrokertransport), [AzureServiceBusTransport](group-28-common-cloud-provider-adapters.md#azureservicebustransport) and [AmazonSqsTransport](group-28-common-cloud-provider-adapters.md#amazonsqstransport); registration behavior covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/BrokerTransportRegistrationTests.cs`.

- **Caveats / not-in-source**: only `ImplementationInstance` registrations are seen, so a transport registered by type or factory rather than through `AddBrokerTransport` is not found.

---

### OriginEnvelope

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.OriginSigning` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginEnvelope.cs` · Level 6 · record struct (internal readonly)

- **What it is**: the exact set of values an origin signature covers (hop, subject, payload hash, user, roles, permissions, tenant, correlation id), built the same way on the side that signs and the side that verifies.

- **Depends on**: [OriginHop](#originhop), [OriginClaims](#originclaims), [BrokerHeaders](#brokerheaders), [MessageHeaders](group-08-auth.md#messageheaders); BCL `SHA256`.

- **Concept**: cross-reference [OriginSigner](#originsigner). The envelope is what makes a signature non-transferable: binding the subject and a hash of the payload means a valid identity cannot be lifted off one message and attached to another.

- **Walkthrough**
  - Positional members: `Hop`, `SubjectId`, `SubjectType`, `PayloadHash`, `UserId`, `Roles`, `Permissions`, `TenantId`, `CorrelationId`.
  - `CarriesNothing` is true when there is no user, roles or tenant and the parsed permissions value holds no permission and no view-as actor: such an origin restores the same anonymous context whatever the signature says, so the signer skips it.
  - `ForBroker(headers, body)` takes the subject from the message-id and event-name headers, hashes the body with SHA-256 and reads the identity headers; its doc stresses that both sides read the same headers.
  - `ForRow(hop, rowId, ...)` formats the row id as `"D"`, hashes the UTF-8 payload or an empty string and formats the user id with the invariant culture.

- **Why it's built this way**: one factory per hop shape, used by both signer and verifier, means the two sides cannot disagree about which fields are covered.

- **Where it's used**: signed by [BrokerMessageBus](group-04-events-outbox.md#brokermessagebus) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMessageBus.cs`) and [OriginSigningSaveChangesInterceptor](group-07-persistence-ef-core.md#originsigningsavechangesinterceptor) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/OriginSigningSaveChangesInterceptor.cs`); verified by [BrokerReceivePipeline](#brokerreceivepipeline) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`) and [AmbientOrigin](#ambientorigin) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`); also built by `InternalCommandProcessor.OriginSigning.cs`.

---

### OriginSigner

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.OriginSigning` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs` · Level 7 · class (internal sealed partial)

- **What it is**: the HMAC-SHA256 signer and verifier of an [OriginEnvelope](#originenvelope). It signs on the write side, verifies before a background hop restores an identity, counts every checked origin, logs a tolerated or rejected one, and returns the [OriginVerdict](#originverdict) the hop acts on.

- **Depends on**: [OriginSigningSettings](#originsigningsettings), [OriginEnvelope](#originenvelope), [OriginVerdict](#originverdict), [OriginSigningMetrics](#originsigningmetrics), [OriginClaims](#originclaims); BCL `HMACSHA256`, `CryptographicOperations.FixedTimeEquals`, `Base64Url`, `TimeProvider`, `ILogger<T>`.

- **Concept introduced, origin signing.** A broker message, an outbox row and an internal-command row each carry the identity of the request that produced them, and the hop that later runs the handler restores that identity onto a fresh scope. Without protection, anyone who can publish to the broker or write the table chooses the user, permissions and tenant the handler runs as. Signing closes that: the writer adds a MAC keyed by a secret every service of the application shares, and the reader restores the identity only if the MAC checks out. `[Rubric §11, Security]` assesses spoofing and tampering controls on internal channels, not only at the edge; the registration comments tag this as STRIDE-S-001/T-001 (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). `[Rubric §10, Messaging and Integration]` assesses whether a rejected message is handled deliberately: under enforcement a broker message is dead-lettered and a row runs with no user and none of its own tenant (see [OriginSigningMode](#originsigningmode)).

- **Walkthrough**
  - Constants: format `Version = "v1"`, a 32-byte MAC, and the domain-separation prefix `"mmca-origin"`.
  - Constructor keeps only non-empty keys, as UTF-8 bytes of the configured string, and accepts `CurrentKeyId` only if that key survived.
  - `IsActive`: mode is not `Off` and a current key exists. `IsGraceOpen`: active, `Enforce`, and `EnforceAfterUtc` still in the future. The private `IsEnforcing`: `Enforce` with no cutoff or a reached one, read from the injected `TimeProvider`, which is how the cutoff takes effect with no restart.
  - `Sign(envelope)` returns null when inactive or the envelope carries nothing, else `v1.{keyId}.{base64url MAC}`.
  - `Verify(envelope, signature)` returns `NotChecked` for the same two cases, `Verified` on a match, `Rejected` with an Error when enforcing, and otherwise `Tolerated` with a Warning. Each checked origin adds one count.
  - `Check` yields the outcome tag: `unsigned`, `malformed` for a wrong shape or version, `unknown-key`, `malformed` again for a MAC that is not valid base64url of 32 bytes, checked with `IsValid` first because the decoder throws on a foreign character and the signature is attacker-supplied, then a constant-time comparison giving `verified` or `mismatch`.
  - `ComputeMac` writes the domain, version, hop wire name, subject id and type, payload hash, user, roles, the permission count and each permission, the view-as actor and grant, tenant and correlation id, then takes `HMACSHA256`. Each present string and byte field is prefixed with its length as a little-endian `int`, and the permission count is a bare `int`; an empty or missing string is written as `-1` with no bytes, so an empty value signs like a missing one because transports drop empty headers.
  - `LogTolerated` and `LogRejected` are source-generated log messages; the Error text tells the operator to check every service's key configuration first. It contains "and origin signing is enforced", the text a host alerts on, and avoids the word "dead-lettered", so an alert on dead letters does not match it.

- **Why it's built this way**: length-prefixed framing makes the MAC input unambiguous (no two field lists serialize to the same bytes), and the domain and hop in the input keep a signature from one context from verifying in another. Accepting a signature from any configured key, picked by the key id it carries, while signing with one is what makes rotation possible without a flag day.

- **Where it's used**: registered as a singleton by [OriginSigningRegistration](#originsigningregistration) and handed to the broker side as an optional property (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). [BrokerMessageBus](group-04-events-outbox.md#brokermessagebus) signs outgoing messages (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMessageBus.cs`) and [BrokerReceivePipeline](#brokerreceivepipeline) verifies them (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`); [OriginSigningSaveChangesInterceptor](group-07-persistence-ef-core.md#originsigningsavechangesinterceptor) signs new rows and [AmbientOrigin](#ambientorigin) verifies them before restore (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`). [InternalCommandProcessor](group-07-persistence-ef-core.md#internalcommandprocessor) signs pending rows that carry no signature yet (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.OriginSigning.cs`). [OriginSigningNoticeService](#originsigningnoticeservice) reads `IsActive`. Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/OriginSigning/OriginSignerTests.cs` and `BrokerOriginSigningTests.cs`, with the row hops in `OutboxOriginSigningTests.cs` and `InternalCommandOriginSigningTests.cs`.

- **Caveats / not-in-source**: keys are used as the UTF-8 bytes of the configured string, not decoded from base64, so their strength is that of the string. The legacy-row signing in `InternalCommandProcessor` is described by its log message as running inside the enforcement grace window; it runs once per processor and only while `IsGraceOpen` holds, and signs only pending rows scheduled at or after the cutoff.

---

### OriginSigningNoticeService

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.OriginSigning` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningNoticeService.cs` · Level 8 · class (internal sealed partial)

- **What it is**: an `IHostedService` that logs one startup Warning when origin signing is inactive on a non-Development host that registers broker messaging or drains internal commands.

- **Depends on**: [OriginSigner](#originsigner), [OriginSigningSettings](#originsigningsettings); `IHostedService`, `ILogger<T>`, optional `IHostEnvironment`.

- **Concept**: `[Rubric §11, Security]` and `[Rubric §13, Observability and Operability]`: the default (`Permissive`, no key) is safe to start but not protected, and this service makes that posture visible in the logs instead of silent. It follows the same startup-notice shape as [KeyRingPersistenceNoticeService](#keyringpersistencenoticeservice) and [RabbitMqConnectionSecurityNoticeService](#rabbitmqconnectionsecuritynoticeservice).

- **Walkthrough**
  - `StartAsync` returns at once when the signer is active or the environment is Development; otherwise it logs the mode and the environment name, or `(none registered)`.
  - `StopAsync` does nothing.
  - The Warning states the risk (anyone able to publish to the broker or write those rows can run handlers as any user and tenant) and the fix: keys and `CurrentKeyId` from a secret store in every service, `Mode` `Enforce` and an `EnforceAfterUtc` after the deployment.

- **Where it's used**: registered by `AddOriginSigningNotice` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningRegistration.cs`), which `AddBrokerMessaging` calls (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`) and `AddInternalCommands` calls only when internal commands are enabled (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/OriginSigning/OriginSigningSettingsTests.cs`.

- **Caveats / not-in-source**: with no `IHostEnvironment` registered the Development exemption cannot apply, so the Warning is logged.

---

### OriginSigningRegistration

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.OriginSigning` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningRegistration.cs` · Level 9 · class (internal static)

- **What it is**: the two internal DI extensions that wire origin signing: `AddOriginSigning` (settings, validator, signer, row interceptor) and `AddOriginSigningNotice` (the startup Warning).

- **Depends on**: [OriginSigningSettings](#originsigningsettings), [OriginSigningSettingsValidator](#originsigningsettingsvalidator), [OriginSigner](#originsigner), [OriginSigningNoticeService](#originsigningnoticeservice), [OriginSigningSaveChangesInterceptor](group-07-persistence-ef-core.md#originsigningsavechangesinterceptor).

- **Concept**: plain `this IServiceCollection` extension methods (not an `extension(T)` block, see [C# `extension(T)` types, read this once](00-primer.md#c-extensiont-types--read-this-once)) that stay internal, so a host turns signing on through configuration rather than a call of its own; the mechanism is at [OriginSigner](#originsigner).

- **Walkthrough**
  - `AddOriginSigning(services, configuration)` returns early when an `OriginSigner` is already registered, binds `MessageBus:OriginSigning` with `ValidateOnStart`, adds the validator with `TryAddEnumerable`, and `TryAdd`s `TimeProvider.System`, the `OriginSigner` singleton and the `OriginSigningSaveChangesInterceptor` singleton.
  - `AddOriginSigningNotice(services)` adds the hosted notice with `TryAddEnumerable`, so it is idempotent.

- **Why it's built this way**: two composition roots need signing, and either may run alone. `AddInternalCommands` registers it on every `AddInfrastructure` host so outbox and internal-command rows are signed (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`), and `AddBrokerMessaging` registers it again for the broker hop (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`); the early return makes the second call a no-op. The notice is split out so only a host that registers broker messaging (consuming or not) or drains internal commands warns; a host that drains only an in-process outbox restores row origins (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Dispatch.cs`) without it.

- **Where it's used**: `DependencyInjection.Jobs.cs` and `DependencyInjection.Messaging.cs`.

---

### PostgreSqlClaimedMessage

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.PostgreSql` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlClaimedMessage.cs` · Level 0 · record (internal sealed)

- **What it is**: one row of the PostgreSQL transport's `messages` table as a receiver holds it after a claim: the row `Id`, the `LockToken` that proves the claim, the application `MessageId`, the headers, the body bytes and the `DeliveryCount`.

- **Depends on**: nothing first-party. BCL types only.

- **Concept**: the claim-under-a-lease model is taught at [IPostgreSqlMessageStore](#ipostgresqlmessagestore). What matters about this record is that `Id` and `LockToken` travel together: every settle statement matches on both, so a receiver whose lease passed to another claim changes nothing.

- **Walkthrough**
  - Six positional members. `Headers` is an `IReadOnlyDictionary<string, string>` and `Body` a `byte[]`.
  - [PostgreSqlMessageStore](#postgresqlmessagestore) builds one per row the claim statement returns, stamping the one lock token it generated for the whole batch (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlMessageStore.cs`).

- **Why it's built this way**: a positional record keeps the claim result immutable, so the receiver can build the pipeline's [IncomingBrokerMessage](#incomingbrokermessage) from it and hand the same instance to the lease renewer and the settle call without one of them changing what the others see.

- **Where it's used**: returned by `IPostgreSqlMessageStore.ClaimAsync` and passed back to every settle and renew method (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/IPostgreSqlMessageStore.cs`). [PostgreSqlReceiver](#postgresqlreceiver) tracks the in-flight ones by `Id` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlReceiver.cs`), and [PostgreSqlDispositionApplier](#postgresqldispositionapplier) settles them. The test double `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/PostgreSql/FakePostgreSqlMessageStore.cs` builds them directly.

---

### PostgreSqlTransportSettings

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.PostgreSql` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlTransportSettings.cs` · Level 0 · class (internal sealed)

- **What it is**: the `MessageBus:PostgreSql` sub-section that tunes the built-in PostgreSQL transport: the schema the broker's tables live in, the role the migration creates and makes their owner, whether this host runs that migration at startup, and how long dead letters are kept. Everything else (connection string, retry, redelivery, backpressure, topology provisioning) comes from the shared `MessageBus` section.

- **Depends on**: nothing first-party. Plain `init` properties read through `IConfiguration`'s `Get<T>()`.

- **Concept**: the parent section and its options shape are taught at [MessageBusSettings](#messagebussettings). `[Rubric §8, Data Architecture]` applies to the default schema: the broker can share a database with the application's own tables because its tables sit in their own `transport` schema. `[Rubric §17, DevOps]` applies to `MigrateOnStartup`: the migration needs rights to create a role and a schema, so a host whose database user has neither turns the switch off and creates the schema out of band, which is safe because the DDL is idempotent.

- **Walkthrough**
  - `SectionPath = "MessageBus:PostgreSql"` and `DefaultName = "transport"`, the default for both the schema and the role.
  - `Schema` and `Role` are nullable; their docs state the identifier rule (a letter or underscore, then letters, digits or underscores, at most 63 characters). `EffectiveSchema` and `EffectiveRole` fall back to `DefaultName` when the configured value is null or whitespace.
  - `Role` is the role the migration creates when missing, grants to the connecting user, and makes the owner of the schema and its tables, so every service that connects as a member of it can use the transport.
  - `MigrateOnStartup` defaults to `true`.
  - `DeadLetterRetentionDays` defaults to `DefaultDeadLetterRetentionDays`, 30: how many days a dead letter stays in `dead_letters`, counted from when it was dead-lettered, before the hourly sweep deletes it. Zero or less keeps dead letters forever, and the sweep still records the depth gauge; the sweep runs on the consuming hosts, over each host's own queue, on one replica per hour when the registered `IDistributedLock` is the Redis one, and on every replica otherwise.

- **Why it's built this way**: the doc on `MigrateOnStartup` names the constraint directly: creating a role and a schema is a privilege an application user often lacks, so a deployment needs a way to run the migration once from a host that has it. The type is `internal` because only the transport reads it.

- **Where it's used**: [PostgreSqlBrokerTransport](#postgresqlbrokertransport) reads it through `ReadSettings`, which falls back to a default instance when the section is absent (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`). `Register` feeds `EffectiveSchema` and `EffectiveRole` into [PostgreSqlTransportSql](#postgresqltransportsql), uses `MigrateOnStartup` to decide whether to register [PostgreSqlSchemaMigrator](#postgresqlschemamigrator) and whether the publisher and receiver ensure the schema first, and passes `DeadLetterRetentionDays` to [PostgreSqlDeadLetterCleanupService](#postgresqldeadlettercleanupservice). Also exercised by the PostgreSQL transport tests: `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.PostgreSQL.Tests/PostgreSqlBrokerTransportTests.cs` and `PostgreSqlLeaseRenewalTests.cs` in the same project, and `PostgreSqlBrokerTransportTests.cs` and `PostgreSqlDeadLetterCleanupServiceTests.cs` under `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/PostgreSql/`.

- **Caveats / not-in-source**: the section carries no validation attributes and is read with `Get<T>()`; the identifier rule is enforced when [PostgreSqlTransportSql](#postgresqltransportsql) is constructed (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlTransportSql.cs`), on the statement right after `Register` binds the section, so a bad name throws while `AddBrokerMessaging` registers services, before the host is built (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`).

---

### IPostgreSqlMessageStore

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.PostgreSql` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/IPostgreSqlMessageStore.cs` · Level 1 · interface (internal)

- **What it is**: every database operation the PostgreSQL transport performs, as thirteen async methods: create the schema, bind topics to a queue, publish, claim, the four settle outcomes (complete, redeliver, dead-letter, release), renew leases, ask when the next row is due, purge and count dead letters, and listen for publish notifications.

- **Depends on**: [OutgoingBrokerMessage](#outgoingbrokermessage) and [PostgreSqlClaimedMessage](#postgresqlclaimedmessage).

- **Concept introduced, a database table as a queue under leased claims.** `[Rubric §10, Messaging and Integration]` assesses whether delivery semantics are explicit rather than inherited from a vendor. Here they are spelled out in the method contracts: a claim takes up to `limit` due rows "under a lease", and every settle method returns `false` "when the lease was lost (another claim holds the row)". A crashed receiver therefore loses nothing: its lease expires and the row becomes claimable again, which is at-least-once delivery that the inbox then dedupes ([ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)). `[Rubric §29, Resilience and Business Continuity]` applies to `ListenAsync`: it throws when the connection fails, and the receiver falls back to polling rather than stalling.

- **Walkthrough**
  - `EnsureSchemaAsync` runs the migration once per process; a failed attempt is retried on the next call.
  - `SubscribeAsync(queue, topics)` and `PublishAsync(message)`: publish inserts one row per queue subscribed to the message's topic and signals those queues.
  - `ClaimAsync(queue, limit, lease)` returns the claimed rows, possibly none.
  - `CompleteAsync` deletes a handled row; `RedeliverAsync(message, delay, headers)` hides it for `delay` with new headers and releases the claim; `DeadLetterAsync(message, reason, detail)` moves it to `dead_letters`; `ReleaseAsync` frees the claim without settling, so the row is claimable at once.
  - `RenewAsync(messages, lease)` extends the lease of every row still held; `NextDueAsync(queue)` returns the wait until the next claimable row, or null for an empty queue.
  - `PurgeDeadLettersAsync(queue, retention, limit)` deletes up to `limit` of the queue's dead letters older than `retention`, oldest first, and returns how many it deleted; `CountDeadLettersAsync(queue)` returns the queue's dead-letter count.
  - `ListenAsync(queue, notified)` calls `notified` per notification and once when listening starts.

- **Why it's built this way**: putting the SQL behind an interface separates the receiver's concurrency logic from the database, so [PostgreSqlReceiver](#postgresqlreceiver) and [PostgreSqlDispositionApplier](#postgresqldispositionapplier) are unit-tested against `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/PostgreSql/FakePostgreSqlMessageStore.cs` without a server.

- **Where it's used**: implemented by [PostgreSqlMessageStore](#postgresqlmessagestore). Consumed by [PostgreSqlReceiver](#postgresqlreceiver), [PostgreSqlPublisher](#postgresqlpublisher), [PostgreSqlSchemaMigrator](#postgresqlschemamigrator), [PostgreSqlDispositionApplier](#postgresqldispositionapplier) and [PostgreSqlDeadLetterCleanupService](#postgresqldeadlettercleanupservice).

---

### PostgreSqlDeadLetterCleanupService

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.PostgreSql` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlDeadLetterCleanupService.cs` · Level 2 · class (internal sealed partial)

- **What it is**: the PostgreSQL transport's dead-letter retention sweep: every hour (on one replica of the host when the registered `IDistributedLock` is the Redis one) it deletes the host queue's `dead_letters` rows older than the configured retention in batches, oldest first, and records the queue's remaining dead-letter depth on a gauge. Without it the table only grows, and nothing reports how many events are waiting for triage.

- **Depends on**: [PeriodicBackgroundService](#periodicbackgroundservice) (its base), [IPostgreSqlMessageStore](#ipostgresqlmessagestore), [IDistributedLock](group-05-cqrs-pipeline.md#idistributedlock) (optional), [BrokerMetrics](#brokermetrics), [PostgreSqlTransportSettings](#postgresqltransportsettings) (the source of the retention); BCL `TimeProvider`.

- **Concept**: the receive-side failure policy that produces dead letters is taught at [BrokerTransportPolicies](#brokertransportpolicies), and the leased-claim store at [IPostgreSqlMessageStore](#ipostgresqlmessagestore). `[Rubric §8, Data Architecture]` applies to retention: the sweep runs against the broker database over the host's own queue only, so each consuming service owns its dead letters. `[Rubric §10, Messaging and Integration]` applies to the depth gauge: it is recorded even when retention is off, so a growing backlog of failed events stays visible.

- **Walkthrough**
  - `BatchSize` is 1000, the most rows one delete statement removes.
  - The constructor takes the store, the queue (null or whitespace throws), the retention in days, an optional cycle lock, a `TimeProvider` and a logger, and hands the clock and logger to the base.
  - `Interval` is one hour; `CycleLock` returns the injected lock, which runs the cycle on one replica per interval when that lock is the Redis one.
  - `ExecuteCycleAsync` purges only when the retention is positive, logs a Warning with the count when it deleted anything, then counts the queue's dead letters and records the count on `BrokerMetrics.DeadLetterDepthGauge` tagged `transport=postgresql` and the queue name (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMetrics.cs`).
  - `PurgeAsync` calls `PurgeDeadLettersAsync` in `BatchSize` batches until a batch comes back short or the host stops.
  - `LogPurged` is a Warning, because the deletion destroys the only record that those events failed.

- **Why it's built this way**: batching keeps each delete statement bounded (the purge statement walks the `(queue, dead_lettered_at)` index, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlTransportSql.cs`), so a first sweep over a large backlog does not hold one long transaction. Scoping each sweep to the host's own queue keeps one service's retention from deleting another service's evidence.

- **Where it's used**: registered as a hosted service by [PostgreSqlBrokerTransport](#postgresqlbrokertransport) on every consuming host, after the receiver, with `DeadLetterRetentionDays`, a resolved (not required) `IDistributedLock` and `TimeProvider.System` as the fallback clock (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/PostgreSql/PostgreSqlDeadLetterCleanupServiceTests.cs`.

- **Caveats / not-in-source**: because the lock is resolved rather than required, a broker host that skipped `AddInfrastructure` still sweeps, but on every replica, as does a host whose lock is the process-local fallback used without Redis (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`). A publish-only host registers no sweep, so dead letters of a queue no host consumes are never purged.

---

### PostgreSqlDispositionApplier

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.PostgreSql` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlDispositionApplier.cs` · Level 2 · class (internal static)

- **What it is**: the one function that turns a [BrokerDisposition](#brokerdisposition) returned by the receive pipeline into the matching [IPostgreSqlMessageStore](#ipostgresqlmessagestore) settle call.

- **Depends on**: [IPostgreSqlMessageStore](#ipostgresqlmessagestore), [PostgreSqlClaimedMessage](#postgresqlclaimedmessage), [BrokerDisposition](#brokerdisposition) and its [Redeliver](#redeliver) and [DeadLetter](#deadletter) cases, [BrokerHeaders](#brokerheaders).

- **Concept**: the pipeline-decides, transport-acts split is taught at [IBrokerTransport](#ibrokertransport); this is the PostgreSQL transport's half of it.

- **Walkthrough**
  - `ApplyAsync(store, message, disposition, cancellationToken)` null-guards its three references and switches on the disposition.
  - `Redeliver` calls `RedeliverAsync` with the redelivery delay and a copy of the row's headers in which `BrokerHeaders.RedeliveryCount` is set to the new count.
  - `DeadLetter` calls `DeadLetterAsync` with the reason and detail; anything else completes the row.
  - The result is the store's: `false` means the lease had already been lost and another claim owns the row.

- **Why it's built this way**: carrying the redelivery count in the row's headers is what lets the next delivery's pipeline know which redelivery interval comes next, since the row itself is re-used rather than re-published. Keeping the mapping in a static function makes every branch testable without a receiver.

- **Where it's used**: [PostgreSqlReceiver](#postgresqlreceiver) calls it for each claimed row once the pipeline, or its own delivery limit, has produced a disposition (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlReceiver.cs`). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/PostgreSql/PostgreSqlDispositionApplierTests.cs`.

---

### PostgreSqlPublisher

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.PostgreSql` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlPublisher.cs` · Level 2 · class (internal sealed)

- **What it is**: the PostgreSQL transport's [IBrokerPublisher](#ibrokerpublisher): it ensures the schema exists when this host migrates at startup, then hands the message to the store's fan-out insert.

- **Depends on**: [IPostgreSqlMessageStore](#ipostgresqlmessagestore), [IBrokerPublisher](#ibrokerpublisher), [OutgoingBrokerMessage](#outgoingbrokermessage).

- **Concept**: the publisher contract is taught at [IBrokerPublisher](#ibrokerpublisher).

- **Walkthrough**
  - Primary constructor over the store and a `migrateOnStartup` flag.
  - `PublishAsync` null-guards the message, awaits `EnsureSchemaAsync` when `migrateOnStartup` is set, then `store.PublishAsync`.

- **Why it's built this way**: the outbox processor can publish before the hosted [PostgreSqlSchemaMigrator](#postgresqlschemamigrator) has finished, and the store's `EnsureSchemaAsync` runs the migration only once per process (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlMessageStore.cs`), so awaiting it here costs nothing after the first call and closes that startup race.

- **Where it's used**: registered as the singleton `IBrokerPublisher` by [PostgreSqlBrokerTransport](#postgresqlbrokertransport) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransportTests.cs` and `BrokerTransportRegistrationTests.cs` in the same test project.

---

### PostgreSqlSchemaMigrator

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.PostgreSql` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlSchemaMigrator.cs` · Level 2 · class (internal sealed)

- **What it is**: an `IHostedService` whose `StartAsync` is the store's `EnsureSchemaAsync` and whose `StopAsync` does nothing.

- **Depends on**: [IPostgreSqlMessageStore](#ipostgresqlmessagestore); `Microsoft.Extensions.Hosting.IHostedService`.

- **Concept**: `[Rubric §17, DevOps]`: the schema is created by the application at startup, with an opt-out at [PostgreSqlTransportSettings](#postgresqltransportsettings) for a host without the rights.

- **Walkthrough**
  - `StartAsync` returns `store.EnsureSchemaAsync(cancellationToken)`; `StopAsync` returns a completed task.

- **Why it's built this way**: hosted services start in registration order, and [PostgreSqlBrokerTransport](#postgresqlbrokertransport) registers this one before the receiver, so the migration finishes before the receiver starts claiming (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`).

- **Where it's used**: registered only when `MigrateOnStartup` is true. Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransportTests.cs`.

---

### PostgreSqlReceiverOptions

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.PostgreSql` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlReceiverOptions.cs` · Level 2 · record (internal sealed)

- **What it is**: the seven values [PostgreSqlReceiver](#postgresqlreceiver) runs with: concurrency, claim batch size, whether to migrate and whether to provision topology first, and the lease, renewal and poll intervals.

- **Depends on**: [MessageBusSettings](#messagebussettings) only.

- **Concept**: the shared receive-side policies (and why backpressure is not among them) are taught at [BrokerTransportPolicies](#brokertransportpolicies); the lease model at [IPostgreSqlMessageStore](#ipostgresqlmessagestore).

- **Walkthrough**
  - Positional members.
  - `MaxUnexplainedClaims` is 10: the most claims of one row that no redelivery explains before the receiver dead-letters it with `PostgreSqlReceiver.DeliveryLimitReason`. A claim is explained when the pipeline asked for a second-level redelivery (counted in `mmca-redelivery-count`); any other re-claim means the previous claim ended without a decision (the process died or hung on the message, the host stopped mid-message, or a settle failed), and ten leaves room for a run of deploys and settle blips a healthy message also sees.
  - `DefaultLease` is 60 seconds, "long enough to ride out a renewal missed to a database blip"; `DefaultRenewInterval` is 20 seconds, a third of the lease, so one missed renewal does not lose the claim; `DefaultPollInterval` is 5 seconds, the fallback when no notification arrives.
  - `From(settings, migrateOnStartup)`: concurrency is `MessageBus:ConcurrentMessageLimit` read directly from the settings, else `Environment.ProcessorCount`, at least 1; the claim batch is `MessageBus:PrefetchCount`, else the concurrency, clamped to `[1, concurrency]`. Neither value can come out below 1, because `Math.Max` and `Math.Clamp` floor both at 1, and a host that called `AddInfrastructure` also fails at start on a configured value below 1 (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`, validated through `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`); `ProvisionTopology` comes from the shared settings, which default it to `true` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`).

- **Why it's built this way**: a batch larger than the concurrency would claim rows no worker can start, and their leases would tick while they wait, so the clamp keeps every claimed row immediately runnable. The three timings are not configuration keys; only tests change them, by building the record directly or through the internal constructor of [PostgreSqlBrokerTransport](#postgresqlbrokertransport).

- **Where it's used**: built in `PostgreSqlBrokerTransport.Register` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`) and passed to [PostgreSqlReceiver](#postgresqlreceiver). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/PostgreSql/PostgreSqlReceiverTests.cs`.

---

### PostgreSqlTransportSql

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.PostgreSql` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlTransportSql.cs` · Level 3 · class (internal sealed partial)

- **What it is**: every SQL statement the PostgreSQL transport runs, built once per schema and role: the idempotent migration, subscribe, the fan-out publish, claim, the four settle statements, renew, next-due, the dead-letter purge and count, and `LISTEN`, plus the identifier validation that makes writing the schema and role names into SQL safe.

- **Depends on**: [BrokerNaming](#brokernaming) (to fit the notification channel name). BCL `GeneratedRegex`, `SHA256`, `BinaryPrimitives`.

- **Concept**: `[Rubric §8, Data Architecture]` applies to the three-table design: `subscriptions` binds topics to queues, `messages` holds one row per queue per publish with `visible_after` and the lease columns, and `dead_letters` keeps settled failures with a reason and a `dead_lettered_at` timestamp indexed with the queue. The claim uses `FOR UPDATE SKIP LOCKED`, so competing receivers on several replicas take disjoint rows without blocking each other.

- **Walkthrough**
  - The constructor validates the schema and role against `MessageBus:PostgreSql:Schema` and `:Role`, derives `NotifyChannel` as `{schema}_messages` fitted to `MaxIdentifierLength` 63, and builds each statement.
  - `Publish` inserts one `messages` row per subscribed queue in one statement and calls `pg_notify` once per distinct queue with the queue name as payload.
  - `Claim` selects due rows (`visible_after <= now()` and no live lock), oldest first, `LIMIT @limit FOR UPDATE SKIP LOCKED`, then stamps `lock_token`, `locked_until = now() + @lease` and increments `delivery_count`.
  - `Complete`, `Redeliver`, `DeadLetter` and `Release` all match `WHERE id = @id AND lock_token = @lock_token`, which is what makes a lost lease a no-op. `Redeliver` pushes `visible_after` out by `@delay` and replaces the headers; `DeadLetter` moves the row in one `DELETE ... RETURNING` into `INSERT`.
  - `Renew` extends every `(id, lock_token)` pair passed as arrays; `NextDue` returns seconds until the earliest claimable row.
  - `PurgeDeadLetters` deletes, by id, up to `@limit` of one queue's dead letters with `dead_lettered_at < now() - @retention`, ordered by `dead_lettered_at`, over the `(queue, dead_lettered_at)` index; `CountDeadLetters` counts one queue's dead letters.
  - `ValidateIdentifier` throws `InvalidOperationException` naming the configuration key passed as `settingName` unless the value matches `^[A-Za-z_][A-Za-z0-9_]{0,62}$`; `Quote` double-quotes it.
  - `BuildMigrate` takes a transaction-scoped advisory lock keyed by `MigrationLockKey` (the first eight bytes of a SHA-256 of `mmca-broker-transport:` plus the schema), creates the role if missing and grants it to the current user, creates the schema owned by the role, then `SET LOCAL ROLE` so the tables and indexes are created as, and owned by, the role.

- **Why it's built this way**: the schema and role are identifiers, which cannot be passed as parameters, so they are validated to a plain-identifier pattern and quoted, and every value is a parameter; that is the justification the store records on its CA2100 suppressions (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlMessageStore.cs`). The advisory lock serializes replicas migrating the same schema at once, and owning the tables through a shared role lets each service's own database user use them once it is a member.

- **Where it's used**: constructed by `PostgreSqlBrokerTransport.Register` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`) and handed to [PostgreSqlMessageStore](#postgresqlmessagestore). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/PostgreSql/PostgreSqlTransportSqlTests.cs`.

- **Caveats / not-in-source**: the migration only creates; nothing in source drops or alters the transport tables, so a later column change would need its own migration step.

---

### PostgreSqlMessageStore

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.PostgreSql` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlMessageStore.cs` · Level 4 · class (internal sealed)

- **What it is**: the Npgsql implementation of [IPostgreSqlMessageStore](#ipostgresqlmessagestore): it runs the [PostgreSqlTransportSql](#postgresqltransportsql) statements on an `NpgsqlDataSource`, serializes headers as `jsonb`, and owns the once-per-process migration.

- **Depends on**: [IPostgreSqlMessageStore](#ipostgresqlmessagestore), [PostgreSqlTransportSql](#postgresqltransportsql), [PostgreSqlClaimedMessage](#postgresqlclaimedmessage), [OutgoingBrokerMessage](#outgoingbrokermessage); Npgsql (`NpgsqlDataSource`, `NpgsqlDbType.Jsonb`), `System.Text.Json`.

- **Concept**: the leased-claim contract is taught at [IPostgreSqlMessageStore](#ipostgresqlmessagestore); this is its only production implementation.

- **Walkthrough**
  - The constructor takes the data source, whether it owns it, and the statements. `DisposeAsync` and `Dispose` dispose the data source only when owned.
  - `SerializeHeaders` and `DeserializeHeaders` map headers to and from a JSON object, read back with an ordinal comparer.
  - `EnsureSchemaAsync` starts `MigrateAsync` under a lock when no attempt exists or the last one faulted or was canceled, and returns `WaitAsync(cancellationToken)`, so a caller that gives up does not cancel the migration another caller awaits. `MigrateAsync` runs the migration in one transaction.
  - `PublishAsync` binds topic, message id, `jsonb` headers, body and the notify channel.
  - `ClaimAsync` generates one lock token for the batch, reads each returned row into a [PostgreSqlClaimedMessage](#postgresqlclaimedmessage), and sorts by `Id` because `RETURNING` order is unspecified.
  - `CompleteAsync`, `RedeliverAsync`, `DeadLetterAsync` and `ReleaseAsync` share `SettleAsync`, which binds `id` and `lock_token` and reports success as "more than zero rows affected".
  - `RenewAsync` returns early for an empty set and otherwise renews all rows in one statement.
  - `PurgeDeadLettersAsync` binds queue, retention and limit and returns the rows affected; `CountDeadLettersAsync` returns the scalar count, or 0 when the result is not a `long`.
  - `ListenAsync` opens a dedicated connection, forwards notifications whose payload equals the queue, issues `LISTEN`, calls `notified` once because anything published before `LISTEN` took effect raised no notification, then waits on the connection until canceled.

- **Why it's built this way**: borrowing a shared data source (`ownsDataSource: false`) lets a host's PostgreSQL authentication customization reach the broker connection, the migration included, while a store that created its own data source still cleans it up.

- **Where it's used**: registered as a singleton by [PostgreSqlBrokerTransport](#postgresqlbrokertransport) through `CreateStore` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`) and resolved by the publisher, migrator, receiver and dead-letter sweep. Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/PostgreSql/PostgreSqlMessageStoreTests.cs` and, against a real server, `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.PostgreSQL.Tests/PostgreSqlLeaseRenewalTests.cs` and `PostgreSqlBrokerTransportTests.cs` in the same project.

---

### PostgreSqlReceiver

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.PostgreSql` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlReceiver.cs` · Level 4 · class (internal sealed partial)

- **What it is**: the PostgreSQL transport's hosted receiver: a `BackgroundService` that claims due rows of this host's queue up to a concurrency limit, runs each through the framework [IBrokerReceivePipeline](#ibrokerreceivepipeline), applies the returned disposition, renews leases of in-flight rows, and wakes on `LISTEN` notifications with polling as the fallback.

- **Depends on**: [BrokerTopology](#brokertopology), [IBrokerReceivePipeline](#ibrokerreceivepipeline), [IPostgreSqlMessageStore](#ipostgresqlmessagestore), [PostgreSqlReceiverOptions](#postgresqlreceiveroptions), [PostgreSqlDispositionApplier](#postgresqldispositionapplier), [IncomingBrokerMessage](#incomingbrokermessage).

- **Concept**: `[Rubric §29, Resilience and Business Continuity]`: every step that touches the database is wrapped so a failure is logged rather than ending the service (a failed startup, claim or listen step is retried after `RetryDelay`, 5 seconds; a failed renewal waits for the next `RenewInterval` tick), and a row that cannot be settled is hidden for a back-off, released, or left for its lease to expire, never lost. `[Rubric §10, Messaging and Integration]` applies to the delivery limit: a message that crashes or hangs its consumer never reaches a pipeline decision, so without a count it would be re-claimed forever; the receiver dead-letters it instead.

- **Walkthrough**
  - Constants: `DeliveryLimitReason = "delivery-limit"`, `RetryDelay` 5 seconds, `MinimumWait` 100 ms, `DrainTimeout` 10 seconds.
  - State: a `SemaphoreSlim` sized to `Concurrency`, an in-flight map by row id, and a one-slot wake channel that drops extra writes.
  - `ExecuteAsync` runs `PrepareAsync`, starts the listen and renew loops, runs the receive loop, and on stop drains in-flight rows for up to `DrainTimeout`.
  - `PrepareAsync` ensures the schema when `MigrateOnStartup` and subscribes the queue to the distinct topics of the topology when `ProvisionTopology`, retrying on failure.
  - `ReceiveLoopAsync` waits for one free slot, then takes more without waiting until it holds `ClaimBatchSize` slots or none is free, claims that many rows, returns unused slots, starts one task per row, and waits for work when nothing was claimed.
  - `UnexplainedClaims(message)` is every claim before the current one minus the second-level redeliveries recorded in the redelivery-count header, never below zero.
  - `ProcessAsync` builds an [IncomingBrokerMessage](#incomingbrokermessage) with the row id as its transport id. When `UnexplainedClaims` has reached `PostgreSqlReceiverOptions.MaxUnexplainedClaims` it skips the pipeline and takes the `DeliveryLimitReached` dead-letter disposition; otherwise it runs the pipeline. It applies the disposition with `CancellationToken.None` so a decided outcome is written even while the host stops. A lost lease is logged; a cancellation releases the claim; a settle failure is logged with the back-off, counted on `BrokerMetrics.SettleFailureCounter` tagged `transport=postgresql`, and handed to `BackOffQuietlyAsync`.
  - `DeliveryLimitReached` logs an Error carrying the event name from the message header, counts the dead letter through [BrokerMetrics](#brokermetrics)`.CountDeadLetter`, and returns a `DeadLetter` disposition with `DeliveryLimitReason` and a detail naming the claim count and the limit. `CountDeadLetter` adds one to `broker.fault.count` tagged `event_type`, `queue` and `reason` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMetrics.cs`). The `event_type` passed is the subscribed event's CLR type name, or null (recorded as `unknown`) when this host has no subscription for the header's name: the publisher controls that header, so using it as a tag value would leave the number of metric series unbounded.
  - `BackOffQuietlyAsync` redelivers the row with its headers unchanged after `BrokerTransportPolicies.SettleFailureBackoff`, so it spends no redelivery budget and a settle that fails every time cannot re-claim the row in a hot loop; if that write also fails the lease expires on its own. `ReleaseQuietlyAsync` releases the claim on the same terms.
  - `WaitForWorkAsync` sleeps until the sooner of `PollInterval` and the queue's next due row, never less than `MinimumWait`, and wakes early on a notification.
  - `ListenLoopAsync` keeps a `LISTEN` open and restarts it after a failure; polling keeps the queue moving meanwhile. `RenewLoopAsync` renews every in-flight lease each `RenewInterval`.

- **Why it's built this way**: claiming only as many rows as there are free workers keeps every lease running against work that is actually executing, and notification plus polling bounds the latency of a publish to near zero while surviving a dropped listener. Settling outside the host's token avoids reprocessing a message whose handler already succeeded. Counting claims the pipeline did not explain catches the poison message that kills its host, which no handler-level retry can see.

- **Where it's used**: registered as a hosted service by [PostgreSqlBrokerTransport](#postgresqlbrokertransport) only when the topology has subscriptions (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/PostgreSql/PostgreSqlReceiverTests.cs`.

- **Caveats / not-in-source**: the drain waits at most 10 seconds; a handler still running after that settles after the receiver is disposed, and its slot release is swallowed. A settle-failure back-off is itself a re-claim the pipeline did not explain, so a row whose settle keeps failing eventually gets the `delivery-limit` disposition instead of another pipeline run (and moves to `dead_letters` once that settle succeeds).

---

### PostgreSqlBrokerTransport

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.PostgreSql` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs` · Level 6 · class (internal sealed)

- **What it is**: the built-in [IBrokerTransport](#ibrokertransport) for `MessageBus:Provider = PostgreSql`: topic-to-queue subscriptions, queued messages (a delayed redelivery is a row hidden until its `visible_after`) and dead letters kept in three tables of one PostgreSQL database, written on Npgsql, so any PostgreSQL (Cloud SQL, Amazon RDS, Azure Database for PostgreSQL, a container) is the broker.

- **Depends on**: [IBrokerTransport](#ibrokertransport), [BrokerTransportContext](#brokertransportcontext), [PostgreSqlTransportSettings](#postgresqltransportsettings), [PostgreSqlTransportSql](#postgresqltransportsql), [PostgreSqlMessageStore](#postgresqlmessagestore), [PostgreSqlPublisher](#postgresqlpublisher), [PostgreSqlSchemaMigrator](#postgresqlschemamigrator), [PostgreSqlReceiver](#postgresqlreceiver), [PostgreSqlReceiverOptions](#postgresqlreceiveroptions), [PostgreSqlDeadLetterCleanupService](#postgresqldeadlettercleanupservice), [IDistributedLock](group-05-cqrs-pipeline.md#idistributedlock) (optional), [MessageBusProviders](#messagebusproviders), [NpgsqlDataSources](group-07-persistence-ef-core.md#npgsqldatasources); Npgsql.

- **Concept**: the transport strategy is taught at [IBrokerTransport](#ibrokertransport). What is particular here is `[Rubric §7, Microservices Readiness]` without a broker service: a database is the broker, which is why this transport is core rather than an adapter ([ADR-113](https://ivanball.github.io/docs/adr/113-postgresql-as-a-first-class-engine.html), [ADR-134](https://ivanball.github.io/docs/adr/134-cloud-neutral-core-vendor-adapters.html)). A publish inserts one row per subscribed queue and wakes receivers with `pg_notify`; a receiver claims with `FOR UPDATE SKIP LOCKED` under a renewed lease; a redelivery pushes `visible_after` out, so there is no delay cap; a dead letter moves the row to `{schema}.dead_letters`. `[Rubric §17, DevOps]` applies to the hosted-service ordering below.

- **Walkthrough**
  - `Name` returns `MessageBusProviders.PostgreSql`; `MaxRedeliveryDelay` is null.
  - A public parameterless constructor and an internal one taking a function that adjusts the resolved [PostgreSqlReceiverOptions](#postgresqlreceiveroptions), which exists only so a test can shorten the lease, renewal and poll interval.
  - `Register(services, context)` fails a missing connection string first, reads [PostgreSqlTransportSettings](#postgresqltransportsettings), builds [PostgreSqlTransportSql](#postgresqltransportsql) from the effective schema and role, and registers the store singleton and the [PostgreSqlPublisher](#postgresqlpublisher) as `IBrokerPublisher`. When `MigrateOnStartup` holds it adds [PostgreSqlSchemaMigrator](#postgresqlschemamigrator). With no subscriptions it stops there, a publish-only host; otherwise it resolves the receiver options, adds the [PostgreSqlReceiver](#postgresqlreceiver) hosted service, and then the [PostgreSqlDeadLetterCleanupService](#postgresqldeadlettercleanupservice) over the host's queue with `DeadLetterRetentionDays`, a resolved (not required) `IDistributedLock` and the registered `TimeProvider` or `TimeProvider.System`.
  - `ReadSettings` binds `MessageBus:PostgreSql`, defaulting when the section is absent.
  - `CreateStore` asks `NpgsqlDataSources.Resolve` for a shared data source for the connection string; with one the store borrows it, without one it creates and owns its own.
  - `RequireConnectionString` throws an `InvalidOperationException` telling the operator to set `MessageBus:ConnectionString` (or `ConnectionStrings:messaging`), because unlike RabbitMQ there is no default host.

- **Why it's built this way**: hosted services start in registration order, so registering the migrator before the receiver guarantees the schema exists before the first claim. The dead-letter sweep is registered only on a consuming host, so each service purges and gauges its own queue's dead letters. Resolving a shared data source means a host that registers an `INpgsqlDataSourceConfigurator` (an RDS, Cloud SQL or Entra token provider) runs the transport, migration included, on the authenticated `NpgsqlDataSource` the container keeps for that connection string, which is the one its PostgreSQL contexts use when they connect with the same string.

- **Where it's used**: instantiated by `ResolveBrokerTransport` when the provider is `PostgreSql` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransportTests.cs` and, against a real server, `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.PostgreSQL.Tests/PostgreSqlBrokerTransportTests.cs`.

- **Caveats / not-in-source**: the startup migration needs rights to create a role and a schema; a host without them sets `MigrateOnStartup` to false and relies on another host or a deployment step to run the idempotent DDL (see [PostgreSqlTransportSettings](#postgresqltransportsettings)). Because `MaxRedeliveryDelay` is null, every configured redelivery interval runs unclamped.

---

### IRabbitMqOperations

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.RabbitMq` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/IRabbitMqOperations.cs` · Level 0 · interface (internal)

- **What it is**: the five broker calls the RabbitMQ transport makes outside its consume loop: declare a fanout exchange, declare a queue, check a queue exists, bind a queue to an exchange, and publish a confirmed message. The interface doc names [RabbitMqChannelOperations](#rabbitmqchanneloperations) as its one real implementation.

- **Depends on**: nothing first-party. The signatures use BCL types only (`IDictionary<string, object?>` for declaration arguments, `ReadOnlyMemory<byte>` for the body, `IReadOnlyDictionary<string, string>` for headers), so the RabbitMQ.Client types stay behind the implementation.

- **Concept introduced, a test boundary around a broker client.** `[Rubric §14, Testability]` assesses whether the logic worth testing can run without its infrastructure. The naming, provisioning and disposition rules of this transport are pure decisions about which entity to declare and which queue a copy goes to; the interface doc says it exists so those rules are "testable without a broker". [RabbitMqProvisioner](#rabbitmqprovisioner), [RabbitMqDispositionApplier](#rabbitmqdispositionapplier) and [RabbitMqPublisher](#rabbitmqpublisher) take this interface rather than a channel, and the test project supplies a recording fake (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/RabbitMq/RecordingRabbitMqOperations.cs`). The consume loop itself is not behind it: [RabbitMqReceiver](#rabbitmqreceiver) talks to its consume channel directly.

- **Walkthrough**
  - `DeclareFanoutExchangeAsync(exchange)`: durable fanout exchange, idempotent.
  - `DeclareQueueAsync(queue, arguments)`: durable queue, idempotent for identical arguments.
  - `EnsureQueueExistsAsync(queue)`: a passive declaration that throws when the queue is missing.
  - `BindQueueAsync(queue, exchange)`: binds a queue to a fanout exchange.
  - `PublishAsync(exchange, routingKey, mandatory, body, headers)`: a persistent publish that completes only on the broker's confirm, throwing on a nack or, with `mandatory`, on an unroutable message. `""` is the default exchange, where the routing key is a queue name.

- **Why it's built this way**: every operation the transport needs before acknowledging a delivery is a confirmed, awaited call, so a fake that records the calls is enough to prove the ordering and the arguments.

- **Where it's used**: implemented by [RabbitMqChannelOperations](#rabbitmqchanneloperations); consumed by [RabbitMqProvisioner](#rabbitmqprovisioner), [RabbitMqPublisher](#rabbitmqpublisher) and [RabbitMqDispositionApplier](#rabbitmqdispositionapplier).

---

### NativePushPayloads

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Notifications.Push` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/NativePushPayloads.cs` · Level 0 · class (public static)

- **What it is**: the pure helper that builds the two platform-native JSON payloads for OS-level push: the FCM v1 message for Android and the APNs alert for iOS. It holds no state and references no vendor SDK, which is why the payload shapes can be asserted in a unit test and shared by the Notification Hubs and SNS adapters (the FCM adapter maps the same fields itself).

- **Depends on**: `System.Text.Json` for serialization. No first-party service types at all.

- **Concept introduced, the third notification channel's wire contract.** `[Rubric §9, API and Contract Design]` assesses whether the shape of a message crossing a boundary is defined in one place rather than assembled ad hoc at each call site, and `[Rubric §14, Testability]` assesses whether the parts worth testing can be tested without their infrastructure. The framework already carries a durable per-user notification inbox and a transient SignalR push; native OS-level delivery ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)) is the third, and it is the only one whose payload is dictated by an external vendor. FCM v1 wants a `message` envelope with a `notification` block; APNs wants a reserved `aps` block with an `alert` inside it and any application data as sibling top-level keys. The class doc records how the adapters share that contract: Azure Notification Hubs forwards these payloads verbatim, SNS mobile push wraps them in its per-platform message structure, and the FCM adapter maps the same fields onto FirebaseAdmin's typed message with a test pinning the equivalence, so one notification looks the same on a device whichever cloud delivered it. `[Rubric §32, Dependency and Supply-Chain]` applies through the same doc: the helper is pure `System.Text.Json`, so the core package stays free of any push vendor SDK ([ADR-134](https://ivanball.github.io/docs/adr/134-cloud-neutral-core-vendor-adapters.html)).

- **Walkthrough**
  - `BuildFcmV1Payload(title, body, metadata)` guards `title` and `body` against null, builds `notification` from them, attaches `data` only when the metadata dictionary is non-empty, and serializes the whole thing under a `message` root.
  - `BuildApnsPayload(title, body, metadata)` applies the same null guards, builds the `aps.alert` block, then lifts each metadata pair to a **top-level** custom key, which is where APNs expects application data. The guard is the interesting line: a metadata key literally named `aps` is skipped, because writing it would clobber the alert block and produce a notification the device shows as nothing.
  - User tags and audience chunking are not here. Those are Azure Notification Hubs concepts and live in the Azure adapter's [NativePushUserTags](group-28-common-cloud-provider-adapters.md#nativepushusertags).

- **Why it's built this way**: keeping this pure and public means the vendor payload shapes are covered by fast tests that need no notification hub, no credentials and no network, and the adapters that send raw payloads compose against one definition instead of carrying their own copy.

- **Where it's used**: [AzureNotificationHubNativePushSender](group-28-common-cloud-provider-adapters.md#azurenotificationhubnativepushsender) calls both builders once per user-targeted send (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Notifications/AzureNotificationHubNativePushSender.cs`) and sends the two payloads to each user-tag chunk; [SnsPushMessage](group-28-common-cloud-provider-adapters.md#snspushmessage) calls both to fill its per-platform structure (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Notifications/SnsPushMessage.cs`). [FcmPushMessage](group-28-common-cloud-provider-adapters.md#fcmpushmessage) references the type without calling it, as the class doc describes. Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Notifications/Push/NativePushPayloadsTests.cs`, with the FCM equivalence in `MMCA.Common/Tests/Hosting/MMCA.Common.Gcp.Tests/Notifications/FcmNativePushSenderTests.cs`.

- **Caveats / not-in-source**: the helper takes no options, so a host wanting a different payload shape replaces [INativePushSender](group-07-persistence-ef-core.md#inativepushsender) rather than configuring this.

---

### RabbitMqConnectionSecurityNoticeService

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.RabbitMq` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqConnectionSecurityNoticeService.cs` · Level 0 · class (internal sealed partial)

- **What it is**: a hosted service that writes one startup Warning when the RabbitMQ transport connects with the broker's default `guest`/`guest` credentials or over cleartext `amqp://`, in a host that is not Development. It warns and does not refuse: the connection is still made as configured.

- **Depends on**: `IHostedService`, an optional `IHostEnvironment` and an `ILogger`; source-generated `[LoggerMessage]` logging. No first-party types: the findings string is computed by its own static `Describe` and passed in.

- **Concept introduced, a startup notice for an insecure broker connection.** `[Rubric §11, Security]` assesses whether insecure defaults are visible before they reach production. A RabbitMQ transport with no connection string falls back to the client default `amqp://guest:guest@localhost:5672`, which suits a broker on the developer's own machine and nothing else. Rather than fail startup, the transport registers this service only when `Describe` finds something weak, and the service logs once per start when the environment is not Development. A host with no registered `IHostEnvironment` reads as production, so the notice fires. `[Rubric §13, Observability & Operability]` applies to the shape of the signal: one Warning naming the setting to change (`ConnectionStringSetting = "MessageBus:ConnectionString"`), the findings and the environment name, with the fix in the message text.

- **Walkthrough**
  - Constructor: a primary constructor taking the pre-phrased `findings`, the nullable `IHostEnvironment` and the logger.
  - `StartAsync`: when `environment?.IsDevelopment()` is not `true`, calls `LogInsecureConnection` with the setting name, the findings and the environment name, or `"(none registered)"` when there is no environment. `StopAsync` does nothing.
  - `Describe(uri)`: a null URI counts as both default credentials and cleartext, since it connects to `amqp://localhost:5672` with `guest`/`guest`. Otherwise default credentials come from `UsesDefaultCredentials(uri.UserInfo)` and cleartext from a case-insensitive `amqp` scheme. The tuple switch returns one of three phrases ("uses the default guest/guest credentials over cleartext amqp://", "uses the default guest/guest credentials", "uses cleartext amqp://") or `null` when there is nothing to report.
  - `UsesDefaultCredentials(userInfo)`: empty user info means the client default, so `true`. Otherwise it splits on the first `:` and URI-unescapes user and password, and matches only user `guest` with an empty password or password `guest`, both ordinal.
  - `LogInsecureConnection`: a `LogLevel.Warning` message stating that `MessageBus:Provider` is RabbitMq, naming the setting and the findings, the environment, and the remedy (an `amqps://` URI with credentials of its own).

- **Why it's built this way**: the decision is split in two on purpose. Whether the connection is weak is known at registration from the parsed URI, so the transport registers nothing when an `amqps://` URI with its own credentials is configured; whether the host is Development is known only once the container is built, so the environment check runs at start. A Warning rather than an exception keeps development and test hosts working while making the production case loud.

- **Where it's used**: registered by [RabbitMqBrokerTransport](#rabbitmqbrokertransport) `Register` as a hosted service only when `Describe` returns findings. Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/RabbitMq/RabbitMqConnectionSecurityNoticeTests.cs`.

- **Caveats / not-in-source**: the check reads only the configured URI and never probes the broker, so an `amqps://` URI with non-default credentials passes regardless of what the broker itself enforces.

---

### RabbitMqConnectionSource

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.RabbitMq` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqConnectionSource.cs` · Level 0 · class (internal sealed)

- **What it is**: one lazily opened RabbitMQ connection with automatic recovery. The publisher and the receiver each own one, so a publisher held up by broker flow control never stalls the consumer's acknowledgements.

- **Depends on**: RabbitMQ.Client's `ConnectionFactory` and `IConnection`; a `SemaphoreSlim`.

- **Concept introduced, deferred connection opening.** `[Rubric §29, Resilience, Reliability & Business Continuity]` assesses how a service behaves when a dependency is down. Opening is deferred to the first use, so a host whose broker is unreachable still starts and the outbox keeps what it cannot publish; a failed open is not cached, so the next call tries again. Recovery after the connection exists is delegated to the client.

- **Walkthrough**
  - The constructor only builds the factory; nothing touches the network.
  - `CreateFactory` turns on `AutomaticRecoveryEnabled` and `TopologyRecoveryEnabled` with a 5-second `NetworkRecoveryInterval`, sets the `ClientProvidedName` shown in the management UI, and applies the URI only when one is given; with none the client's default `amqp://guest:guest@localhost:5672` applies.
  - `GetConnectionAsync` returns the cached connection without locking, otherwise takes the gate and opens with `??=`, so concurrent first callers share one open. An exception escapes before assignment, which is why a failed open is retried.
  - `DisposeAsync` closes with a handshake and swallows a close failure on a connection the broker already dropped; the synchronous `Dispose` drops the connection without the handshake. Both are idempotent through `_disposed`.

- **Why it's built this way**: one connection per role isolates publishing from consuming, and automatic topology recovery means a broker restart re-opens the connection, its channels and the consumer without transport code.

- **Where it's used**: [RabbitMqBrokerTransport](#rabbitmqbrokertransport) creates one named `{queue} (publish)` for the publisher and one named `{queue} (receive)` for the receiver; [RabbitMqChannelOperations](#rabbitmqchanneloperations) and [RabbitMqReceiver](#rabbitmqreceiver) open channels on it.

---

### RabbitMqHeaders

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.RabbitMq` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqHeaders.cs` · Level 0 · class (internal static)

- **What it is**: the converter between the framework's string-to-string headers and AMQP header tables.

- **Depends on**: BCL only (`Encoding.UTF8`, `CultureInfo.InvariantCulture`). The keys it carries are defined by [BrokerHeaders](#brokerheaders).

- **Concept**: the transport-neutral header contract is taught at [BrokerHeaders](#brokerheaders); this is the RabbitMQ encoding of it.

- **Walkthrough**
  - `Encode` copies every pair into an ordinal dictionary as a string value. Every value goes over the wire as an AMQP long string.
  - `Decode` is the reverse, and is wider because the client hands a long string back as UTF-8 bytes. Byte arrays decode as UTF-8, strings pass through, booleans become `"true"`/`"false"`, other `IFormattable` values format invariantly, and anything else is dropped. A key with the `x-` prefix (`BrokerHeaderPrefix`) is skipped, case-insensitively. That covers two families: the headers RabbitMQ stamps itself, such as the `x-death` table a delay queue adds, and the framework's own `x-mmca-dead-letter-reason` and `x-mmca-dead-letter-detail` headers, so a message moved back from the error queue arrives without them and a redelivered copy never accumulates either.

- **Why it's built this way**: dropping `x-` headers on read matters because [RabbitMqDispositionApplier](#rabbitmqdispositionapplier) republishes a copy built from the decoded headers; without the filter each trip through a delay queue would carry a growing `x-death` history, and a message replayed from the error queue would still carry the dead-letter reason of its earlier failure.

- **Where it's used**: `Encode` by [RabbitMqChannelOperations](#rabbitmqchanneloperations); `Decode` by [RabbitMqReceiver](#rabbitmqreceiver). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/RabbitMq/RabbitMqHeadersTests.cs`.

---

### PushNotificationSettings

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Notifications.Push` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs` · Level 1 · class (sealed)

- **What it is**: the `PushNotifications` section: the on switch, the SignalR hub path, the
  regular expression a channel key must match before a client may join or leave a channel, the
  per-user cap on simultaneous hub connections, the per-connection bounds on channel memberships and
  join attempts, and the token-expiry cut-off.

- **Depends on**: `NotificationScopeKey` from `MMCA.Common.Shared.Notifications`, for the
  `Pattern` constant that supplies the default. See
  [NotificationScopeKey](group-10-notifications.md#notificationscopekey). No externals beyond four
  `[Range]` data annotations, on `MaxConnectionsPerUser`,
  `MaxChannelsPerConnection`, `ChannelJoinsPerMinute` and `ChannelJoinBurst`,
  which are what `ValidateDataAnnotations()` checks at startup. The `ChannelJoinsPerMinute` remarks
  name [IChannelJoinAuthorizer](group-07-persistence-ef-core.md#ichanneljoinauthorizer) as
  the cost the limit protects.

- **Concept introduced: allow-listing client-supplied group names.** `[Rubric §11, Security]` and
  `[Rubric §26, Front-End Security]` both apply. A hub method that takes a channel key and calls
  `Groups.AddToGroupAsync` is joining a SignalR group named by the CLIENT. With no constraint, a
  caller could join any group the server publishes to and receive another event's or another
  session's traffic. `ChannelKeyPattern` constrains the SHAPE of the name only: it keeps a client out of
  groups that are not channels, but any well-formed key passes it. Who may join a given channel is
  decided by the host's [IChannelJoinAuthorizer](group-07-persistence-ef-core.md#ichanneljoinauthorizer),
  and with none registered the hub refuses every join.

  `[Rubric §15, Best Practices & Code Quality]` shows up in where the default comes from. The property does not
  hard-code a regex: it defaults to `NotificationScopeKey.Pattern`
  (the constant `"^(event|session):[0-9]+\z"` in
  `MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/NotificationScopeKey.cs`), declared in the SAME class as the producers
  `NotificationScopeKey.ForEvent` and `ForSession`. The
  producers build keys from `EventPrefix` and `SessionPrefix`
  while `Pattern` repeats those literals, so producer and guard stay aligned because they sit side
  by side in one class, not because they share one constant; a host that overrides the pattern from
  configuration takes that alignment on itself, which the doc says outright.

  `[Rubric §11, Security]` also covers `MaxConnectionsPerUser`: an `[Authorize]` hub without a
  connection cap lets one authenticated user open unbounded WebSockets and exhaust the replica,
  denying live notifications to everyone else. `0` opts a
  host back out of the cap entirely. The same reasoning bounds what one connection may do once open:
  `MaxChannelsPerConnection` caps the SignalR group memberships it holds on the replica and the
  backplane, and `ChannelJoinsPerMinute` with `ChannelJoinBurst` rate-limits its join
  attempts, refused ones included, because each join that passes the shape check and the channel cap
  consults the host's entitlement check, which may call another service.

- **Walkthrough**: one static field and eight `init` properties.
  - `SectionName = "PushNotifications"`.
  - `Enabled`: plain `bool`, default `false`.
  - `HubPath`: defaults to `"/hubs/notifications"`. Its doc comment carries two
    couplings. The JWT bearer handlers accept the query-string `access_token` on this path (and
    under `/hubs`), and a host that moves the hub elsewhere must also set
    `RateLimiting:HubPathPrefixes`, which the rate limiter reads separately. And the shipped client,
    `NotificationHubService` in MMCA.Common.UI, connects at the default `/hubs/notifications` with no
    setting to follow a move, so changing this path also means changing the client, the gateway
    route, `RateLimiting:HubPathPrefixes` and the same-origin proxy exemption.
  - `ChannelKeyPattern`. Enforcement lives in
    [NotificationHub](group-10-notifications.md#notificationhub): `EnsureValidChannelKey`
    pulls a `Regex` out of a static `ConcurrentDictionary` cache keyed on the pattern string and
    throws `HubException("Invalid channel key.")` on an empty or non-matching key, and on any key
    that starts with the reserved tenant-group prefix `mmca.tenant:` whatever the pattern allows
    ([TenantDeliveryAddress](#tenantdeliveryaddress)); both
    `JoinChannelAsync` and `LeaveChannelAsync` call it before touching `Groups`.
    The cached regex carries a one-second match timeout, so a
    pathological configured pattern cannot hang the connection, and the cache means join and leave
    do not recompile per call.
  - `MaxConnectionsPerUser`: `[Range(0, 10_000)]`, default `20`, counted per replica; `0` disables the cap. Tagged SEC-ADC-25 in the remarks: `[Authorize]` alone
    does not bound connections, so without this cap (enforced in the hub's `OnConnectedAsync`) a
    single valid user token could open unbounded WebSockets and exhaust the replica, stopping live
    notifications for everyone.
  - `MaxChannelsPerConnection`: `[Range(0, 1_000)]`, default `32`; `0` disables the
    cap. It counts joins minus leaves, and a repeated join of a channel already held does not take a
    second slot. The default sits well above what a client shows at once, an event and
    the sessions on screen.
  - `ChannelJoinsPerMinute`: `[Range(0, 10_000)]`, default `60`; `0` disables the
    limit. A token bucket per connection, refilled continuously at this rate up to `ChannelJoinBurst`,
    with refused joins counted.
  - `ChannelJoinBurst`: `[Range(1, 1_000)]`, default `32`, the attempts a
    connection may make at once before `ChannelJoinsPerMinute` applies. A reconnect opens a new
    connection with a full burst, so the default matches `MaxChannelsPerConnection` and a client can
    re-join every channel it held without being throttled.
  - `CloseConnectionsOnTokenExpiry`: plain `bool`, default `false`. A hub
    connection is authenticated once, when it opens, so without this a user who is locked, loses a
    role or signs out everywhere keeps receiving pushes until the connection drops. With it on, the
    connection ends with its access token; the shipped client reconnects with a fresh token, so a
    signed-in user sees one reconnect per token lifetime and a revoked user is refused. The cut-off is
    bounded by `Jwt:AccessTokenExpirationMinutes`, not immediate, and it needs no sticky ingress
    because each replica enforces it on the connections it holds. `[Rubric §11, Security]`
    applies: this is the setting that bounds how long a revoked identity keeps a live channel.

- **Why it's built this way**: a configurable pattern rather than a hard-coded one lets each
  application define its own channel taxonomy without forking the hub, while the shipped default is
  restrictive rather than permissive. Sourcing that default from the producer's own constant is the
  cheaper half of the same idea: the safe configuration is also the zero-configuration one.

- **Where it's used**: bound with `.ValidateDataAnnotations().ValidateOnStart()` in
  `AddPushNotifications` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`), which then registers SignalR,
  adds the Redis backplane when a `redis` connection string is present, and replaces
  the null implementations with
  [SignalRPushNotificationSender](group-10-notifications.md#signalrpushnotificationsender) and
  [SignalRLiveChannelPublisher](group-10-notifications.md#signalrlivechannelpublisher). The settings object itself is injected as `IOptions<PushNotificationSettings>`
  and read by [NotificationHub](group-10-notifications.md#notificationhub). `EnsureValidChannelKey` reads `ChannelKeyPattern`. `OnConnectedAsync` reads `MaxConnectionsPerUser` into `cap`, tracks a static `ConnectionsPerUser`
  count keyed by `Context.UserIdentifier` (which
  [ClaimBasedUserIdProvider](group-08-auth.md#claimbaseduseridprovider) qualifies with the tenant under
  multi-tenancy, so the cap then counts per tenant and user), and throws `HubException("Too many concurrent
  connections for this account.")` when a new connection would push the count over `cap`; the rejected connection's slot is given back immediately so an aborted connection
  cannot lock the user out once it drains. An admitted connection is marked in
  `Context.Items`, and only a marked connection gives a slot back on disconnect, because
  SignalR also runs `OnDisconnectedAsync` for a connection whose `OnConnectedAsync` threw. The cap is skipped when `cap <= 0` or the identifier is empty.
  `JoinChannelAsync` spends a join from the per-connection
  [ConnectionChannels](#connectionchannels) token bucket before the shape check, refusing with
  "Too many channel joins; try again shortly.", then reserves a membership slot against
  `MaxChannelsPerConnection` before the entitlement check, refusing with "Too many channels joined on
  this connection." and releasing the slot if the join does not complete.
  The bucket starts full at `ChannelJoinBurst` and refills at `ChannelJoinsPerMinute`. `MapNotificationHub` reads the settings to map the hub at
  `HubPath` only when `Enabled` is true, and passes `CloseConnectionsOnTokenExpiry` to SignalR's
  `CloseOnAuthenticationExpiration`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/SignalRExtensions.cs`). The
  JWT bearer registration reads `HubPath` straight from configuration to accept the query-string token
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`). The
  default pattern is pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Settings/PushNotificationSettingsTests.cs` and an
  override by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Hubs/NotificationHubTests.cs`; the connection cap itself is covered by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Hubs/NotificationHubConnectionCapTests.cs`,
  and the channel bounds, including the defaults letting a reconnect re-join every held channel, by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Hubs/NotificationHubChannelBoundsTests.cs`.

- **Caveats**: this class stands alone. There is no `IPushNotificationSettings` abstraction in the
  current source, so a consumer that wants the values takes the concrete options type.

---

### RabbitMqChannelOperations

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.RabbitMq` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqChannelOperations.cs` · Level 1 · class (internal sealed)

- **What it is**: the real [IRabbitMqOperations](#irabbitmqoperations): one channel with publisher confirms on a [RabbitMqConnectionSource](#rabbitmqconnectionsource), with every call serialized on that channel.

- **Depends on**: [IRabbitMqOperations](#irabbitmqoperations), [RabbitMqConnectionSource](#rabbitmqconnectionsource), [RabbitMqHeaders](#rabbitmqheaders), [BrokerHeaders](#brokerheaders); RabbitMQ.Client's `IChannel`, `BasicProperties` and `CreateChannelOptions`.

- **Concept introduced, publisher confirms.** `[Rubric §10, Messaging & Integration]` assesses whether a message is known to be durable before the sender forgets it. A plain AMQP publish returns as soon as the bytes leave the client; a confirmed publish completes only when the broker has taken responsibility for the message. The channel is created with both `publisherConfirmationsEnabled` and `publisherConfirmationTrackingEnabled`, which makes `BasicPublishAsync` await the broker's ack and throw on a nack or a mandatory return. That is what lets the outbox stamp a row's `ProcessedOn`, and the receiver acknowledge an original, only after the published message or copy is safe.

- **Walkthrough**
  - Fields: the connection source, whether this instance owns it, a `SemaphoreSlim(1, 1)` gate and the current channel. The constructor takes `ownsConnections`, which decides whether disposal cascades to the connection.
  - The four declaration methods map one-to-one onto the client: a durable, non-auto-delete fanout exchange, a durable, non-exclusive queue with the caller's arguments, `QueueDeclarePassiveAsync` for the existence check and a binding with an empty routing key.
  - `PublishAsync` builds `BasicProperties` with `Persistent = true`, the encoded header table, and `ContentType` and `MessageId` lifted from the framework headers when present.
  - `RunAsync` takes the gate, gets a channel and runs the operation, so calls never interleave on one channel. `GetChannelAsync` reuses an open channel; a channel that exists but is closed was closed by the broker (a failed passive declaration or conflicting arguments does that), which automatic recovery does not repair, so it is discarded and replaced.
  - `DisposeAsync` closes the channel quietly (`CloseQuietlyAsync`) and disposes the connection only when owned; `Dispose` is the synchronous twin.

- **Why it's built this way**: serializing calls on one confirmed channel keeps the confirm bookkeeping simple and the ordering of declarations deterministic; replacing a broker-closed channel on the next call turns a channel-level error into one failed operation rather than a dead publisher.

- **Where it's used**: [RabbitMqBrokerTransport](#rabbitmqbrokertransport) wraps the publisher's connection in one that owns it; [RabbitMqReceiver](#rabbitmqreceiver) creates one that does not own its connection, for declarations and disposition copies.

---

### NullNativePushSender

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Notifications.Push` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/NullNativePushSender.cs` · Level 3 · class (public sealed)

- **What it is**: the inert default for [INativePushSender](group-07-persistence-ef-core.md#inativepushsender). Its one member, `SendToUsersAsync`, returns [NativePushOutcome](group-07-persistence-ef-core.md#nativepushoutcome)`.None` and does nothing else.

- **Depends on**: [INativePushSender](group-07-persistence-ef-core.md#inativepushsender) and [NativePushOutcome](group-07-persistence-ef-core.md#nativepushoutcome).

- **Concept introduced, the null-object default for an optional channel.** `[Rubric §1, SOLID]` assesses whether callers depend on abstractions rather than on the presence of a configured backend, and `[Rubric §15, Best Practices & Code Quality]` assesses whether the "not configured" case costs conditional code at every call site. The alternative to this class is an `INativePushSender?` that every handler null-checks, or a host that throws at resolution time when no hub is configured. Both push a deployment concern into application code. Registering a do-nothing implementation as the default means the third channel **always resolves**, the delivery page handler that calls the sender is written once with no branch, and in a host that calls a push adapter, enabling native push in an environment is a configuration change. The same posture appears in [NullPushDeviceRegistrar](#nullpushdeviceregistrar) and, outside this group, [NullPushNotificationSender](group-10-notifications.md#nullpushnotificationsender); [NullFileStorageService](#nullfilestorageservice) also always resolves, but fails every upload instead of dropping it quietly.

- **Walkthrough**: `SendToUsersAsync` is an expression-bodied `Task.FromResult(NativePushOutcome.None)`, the outcome of a call that attempted nothing (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/NativePushOutcome.cs`). Returning an outcome rather than `Task.CompletedTask` keeps the caller's bookkeeping uniform: [SendPushNotificationHandler](group-10-notifications.md#sendpushnotificationhandler) schedules the first delivery page (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationHandler.cs`), and the page handler adds the per-platform outcome to the notification row only when it carries counts or a failure, so `None` leaves the row as it is (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommandHandler.cs`); a null pair there means that platform was not attempted (`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`), or that the provider cannot attribute sends to a platform, as with the FCM adapter. It logs nothing, so a host that never enables the channel gets no "push was skipped" line per notification.

- **Why it's built this way**: [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html) records that the framework pipeline ships inert by default and each consumer switches it on through a vendor adapter. This class is that decision expressed in code, and the DI comment above its registration names the three adapters that replace it (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`).

- **Where it's used**: registered through `TryAddTransient` in `AddServices` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), which `AddInfrastructure` calls, immediately alongside [NullPushDeviceRegistrar](#nullpushdeviceregistrar). Each adapter uses plain `AddTransient` for its pair, so the later registration wins: `AddAzureNotificationHubsPush` (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs`), `AddAmazonSnsPush` (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs`) and `AddFirebaseCloudMessagingPush` (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs`). [CloudAdapterTripwire](#cloudadaptertripwire) also tests for this type: with `NativePush:Enabled` true, a resolved `NullNativePushSender` fails startup, because no push adapter is registered or its section is incomplete (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`).

- **Caveats / not-in-source**: because the swap is "last registration wins" rather than a removal, both descriptors remain in the collection when the adapter call runs after `AddInfrastructure` (when it runs first, `TryAddTransient` adds no no-op at all, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`). Anything resolving `IEnumerable<INativePushSender>` would see the no-op as well as the real sender; no first-party code does.

---

### RabbitMqNames

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.RabbitMq` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqNames.cs` · Level 3 · class (internal static)

- **What it is**: the RabbitMQ entity names and declaration arguments derived from the topic and queue-name strings of the [BrokerTopology](#brokertopology): one durable fanout exchange per topic, the host's durable queue, `{queue}-error` for dead letters and `{queue}-delay-{seconds}s` per redelivery interval.

- **Depends on**: [BrokerNaming](#brokernaming) (`Fit`); [BrokerTopology](#brokertopology) only by name in a doc reference, since every member takes plain strings; BCL only otherwise.

- **Concept introduced, delayed redelivery without a plugin.** `[Rubric §10, Messaging & Integration]` assesses whether retry and poison handling are designed rather than left to the broker's defaults. RabbitMQ has no native delayed delivery; the usual answer is the `rabbitmq_delayed_message_exchange` plugin. This transport instead declares one queue per delay interval whose `x-message-ttl` expires every message after the interval and dead-letters it through the default exchange (`""`) back to the host queue. Because every message in one delay queue has the same time to live, expiry at the head keeps them in order, and because the arguments are a pure function of the name, every host declares the queue identically and a repeated declaration is a no-op.

- **Walkthrough**
  - `MaxNameLength = 255`, RabbitMQ's short-string limit; every name passes through `BrokerNaming.Fit` with it, so a publisher and a consumer in different hosts compute the same entity.
  - `DeadLetterReasonHeader` and `DeadLetterDetailHeader`: `x-mmca-dead-letter-reason` and `x-mmca-dead-letter-detail`.
  - `Exchange(topic)`, `Queue(queueName)` and `ErrorQueue(queueName)`.
  - `DelaySeconds(delay)` rounds up to whole seconds with a floor of one, so a sub-second delay still goes through a delay queue rather than straight back to the host queue.
  - `DelayQueue(queueName, delaySeconds)` and `DelayQueueArguments`: TTL `delaySeconds * 1000`, dead-letter exchange `""`, dead-letter routing key the fitted host queue name.

- **Caveats / not-in-source**: the dead-letter headers start with `x-`, the prefix [RabbitMqHeaders](#rabbitmqheaders) drops on read, so a dead-lettered copy read back by a receiver would not surface them as framework headers; they are meant for an operator inspecting the error queue.

- **Where it's used**: [RabbitMqProvisioner](#rabbitmqprovisioner), [RabbitMqDispositionApplier](#rabbitmqdispositionapplier), [RabbitMqPublisher](#rabbitmqpublisher) and [RabbitMqReceiver](#rabbitmqreceiver). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/RabbitMq/RabbitMqNamesTests.cs`.

---

### NullPushDeviceRegistrar

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Notifications.Push` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/NullPushDeviceRegistrar.cs` · Level 4 · class (public sealed)

- **What it is**: the inert default for [IPushDeviceRegistrar](group-07-persistence-ef-core.md#ipushdeviceregistrar). It accepts and discards registrations so a client can call the Devices endpoints whether or not native push is enabled (the controller still sits behind the `NotificationFeatures.PushNotifications` feature gate, and [NotificationControllerFeatureProvider](group-10-notifications.md#notificationcontrollerfeatureprovider) leaves it out of a host that registered no `IPushDeviceRegistrar` at all, which this default prevents wherever `AddInfrastructure` ran); nothing is stored until a host enables native push.

- **Depends on**: [IPushDeviceRegistrar](group-07-persistence-ef-core.md#ipushdeviceregistrar), [DeviceInstallationRequest](group-10-notifications.md#deviceinstallationrequest), and [Result](group-01-result-error-handling.md#result).

- **Concept**: the null-object default introduced at [NullNativePushSender](#nullnativepushsender). Here all three operations return success, which is the right choice for this contract specifically: a mobile client registers its device after login and on token rotation as a matter of course, and failing that call in a host without a hub would surface as an error in an app whose user did nothing wrong. `[Rubric §9, API and Contract Design]` applies: the Devices endpoints keep the same response shape whether or not the channel is enabled, so no client needs a native-push capability check (the push-notifications feature flag still gates the controller).

- **Walkthrough**: `UpsertAsync`, `DeleteAsync` and `DeleteAllForUserAsync` are all expression-bodied `Task.FromResult(Result.Success())`. `DeleteAllForUserAsync` is the account-deletion path: [DeleteUserPushInstallationsInternalCommandHandler](#deleteuserpushinstallationsinternalcommandhandler) calls it (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserPushInstallationsInternalCommandHandler.cs`), and with no adapter there is nothing stored to remove, so success is the truthful answer. There is no check of the platform value here, unlike the adapter registrars (Azure, SNS, FCM; for example [AzureNotificationHubDeviceRegistrar](group-28-common-cloud-provider-adapters.md#azurenotificationhubdeviceregistrar)), so a request that an adapter registrar would reject as an unsupported platform is accepted by this one.

- **Why it's built this way**: [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html) ships the pipeline inert, and both halves of the channel (the sender and the registrar) have to be inert together, which is why they are registered as a pair (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`) and replaced as a pair by each vendor adapter (for example `MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs`).

- **Where it's used**: registered in `AddServices`, which `AddInfrastructure` calls (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), and resolved by [DevicesController](group-10-notifications.md#devicescontroller) (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/DevicesController.cs`) in any host that has not registered a push adapter (`AddAzureNotificationHubsPush`, `AddAmazonSnsPush` or `AddFirebaseCloudMessagingPush`) with an enabled section.

- **Caveats / not-in-source**: the divergence in validation strictness between this and the real registrar means a test running against the default registration cannot catch an invalid `Platform` value. That behavior is only exercised through the adapter registrars: [AzureNotificationHubDeviceRegistrar](group-28-common-cloud-provider-adapters.md#azurenotificationhubdeviceregistrar) (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Notifications/AzureNotificationHubDeviceRegistrar.cs`), `SnsPushDeviceRegistrar` (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Notifications/SnsPushDeviceRegistrar.cs`) and `FcmPushDeviceRegistrar` (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Notifications/FcmPushDeviceRegistrar.cs`).

---

### RabbitMqProvisioner

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.RabbitMq` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqProvisioner.cs` · Level 4 · class (internal sealed)

- **What it is**: the part of the transport that creates RabbitMQ entities idempotently, honoring `MessageBusSettings.ProvisionTopology`, and remembers per instance which exchanges and queues it has declared.

- **Depends on**: [IRabbitMqOperations](#irabbitmqoperations), [RabbitMqNames](#rabbitmqnames), [BrokerTopology](#brokertopology), [MessageBusSettings](#messagebussettings) (only its `ProvisionTopology` flag, which the transport passes in as a `bool`); `ConcurrentDictionary`.

- **Concept introduced, provisioning on or off.** `[Rubric §17, DevOps]` assesses whether infrastructure ownership is explicit. With provisioning on, every entity is declared, and a repeated declaration with the same arguments is a no-op on the broker. With it off, nothing is declared: the host queue, its error queue and every delay queue must already exist, and the receive side checks the queue it is about to publish a copy to passively, so a missing one fails the disposition (and the message is redelivered) instead of the copy being silently dropped as unroutable.

- **Walkthrough**
  - Two ordinal `ConcurrentDictionary` sets remember declared exchanges and queues; `ProvisionTopology` comes from the primary constructor.
  - `ProvisionReceiveAsync` returns at once when provisioning is off, otherwise declares the host queue, its error queue, and for each subscription the topic's fanout exchange plus the binding to the queue.
  - `EnsureExchangeAsync` declares a topic's exchange before its first publish, skipping it when provisioning is off or already declared; `ForgetExchange` drops it from the set after a failed publish, so the next publish declares it again in case it was deleted out of band.
  - `EnsureErrorQueueAsync` and `EnsureDelayQueueAsync` funnel into `EnsureQueueAsync`, which declares with arguments when provisioning and otherwise calls the passive `EnsureQueueExistsAsync`, then caches the name. Delay queues are therefore declared lazily, the first time an interval is used.

- **Why it's built this way**: a host that runs with least-privilege broker credentials cannot declare entities, so provisioning has to be switchable; the passive check is what keeps that mode from losing messages.

- **Where it's used**: [RabbitMqBrokerTransport](#rabbitmqbrokertransport) creates one for the publisher and one for the receiver; consumed by [RabbitMqPublisher](#rabbitmqpublisher), [RabbitMqReceiver](#rabbitmqreceiver) and [RabbitMqDispositionApplier](#rabbitmqdispositionapplier). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/RabbitMq/RabbitMqProvisionerTests.cs`.

---

### RabbitMqDispositionApplier

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.RabbitMq` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqDispositionApplier.cs` · Level 5 · class (internal static)

- **What it is**: the step that carries out a [BrokerDisposition](#brokerdisposition) for a delivered message, up to but not including the acknowledgement of the original, which the receiver sends once this returns.

- **Depends on**: [IRabbitMqOperations](#irabbitmqoperations), [RabbitMqProvisioner](#rabbitmqprovisioner), [RabbitMqNames](#rabbitmqnames), [IncomingBrokerMessage](#incomingbrokermessage), [BrokerDisposition](#brokerdisposition) with [Redeliver](#redeliver), [DeadLetter](#deadletter) and [Completed](#completed), [BrokerHeaders](#brokerheaders).

- **Concept**: the disposition model is taught at [BrokerDisposition](#brokerdisposition); this is how RabbitMQ realizes it. `[Rubric §10, Messaging & Integration]` applies to the ordering: both copies are published mandatory and confirmed, so the original is acknowledged only once its copy is safely in a queue, and a failure here throws so the receiver returns the original to the queue.

- **Walkthrough**: `ApplyAsync`.
  - `Redeliver`: ensure the delay queue for `RabbitMqNames.DelaySeconds(redeliver.Delay)`, copy the headers with the new `BrokerHeaders.RedeliveryCount`, and publish to the delay queue through the default exchange, mandatory.
  - `DeadLetter`: ensure the error queue, add the reason header and, when present, the detail header, and publish to `{queue}-error`, mandatory.
  - `Completed`: nothing to publish; the acknowledgement is all there is.

- **Where it's used**: called by [RabbitMqReceiver](#rabbitmqreceiver) for every processed delivery. Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/RabbitMq/RabbitMqDispositionApplierTests.cs`.

---

### RabbitMqPublisher

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.RabbitMq` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqPublisher.cs` · Level 5 · class (internal sealed)

- **What it is**: the RabbitMQ [IBrokerPublisher](#ibrokerpublisher): it publishes each message, persistent and confirmed, to its topic's fanout exchange, declaring the exchange first when provisioning. A publish the broker did not confirm throws, so the outbox keeps the row and retries it.

- **Depends on**: [IBrokerPublisher](#ibrokerpublisher), [OutgoingBrokerMessage](#outgoingbrokermessage), [IRabbitMqOperations](#irabbitmqoperations), [RabbitMqProvisioner](#rabbitmqprovisioner), [RabbitMqNames](#rabbitmqnames).

- **Concept**: the publisher contract is taught at [IBrokerPublisher](#ibrokerpublisher).

- **Walkthrough**
  - The constructor takes the operations and the provisioner.
  - `PublishAsync` maps the topic to its exchange, ensures the exchange, and publishes with `mandatory: false` and an empty routing key: a fanout exchange with no queue bound yet means no host consumes the event, which is not an error for the publisher. Any failure makes the provisioner forget the exchange before rethrowing.
  - `DisposeAsync` and `Dispose` forward to the operations when they are disposable.

- **Where it's used**: registered as the singleton `IBrokerPublisher` by [RabbitMqBrokerTransport](#rabbitmqbrokertransport). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/RabbitMq/RabbitMqPublisherTests.cs`.

---

### RabbitMqReceiver

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.RabbitMq` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqReceiver.cs` · Level 6 · class (internal sealed partial)

- **What it is**: the hosted service that consumes the host queue with manual acknowledgements, hands every delivery to [IBrokerReceivePipeline](#ibrokerreceivepipeline) and applies the resulting disposition before acknowledging.

- **Depends on**: `BackgroundService`, [BrokerTopology](#brokertopology), [IBrokerReceivePipeline](#ibrokerreceivepipeline), [RabbitMqConnectionSource](#rabbitmqconnectionsource), [RabbitMqChannelOperations](#rabbitmqchanneloperations), [RabbitMqProvisioner](#rabbitmqprovisioner), [RabbitMqDispositionApplier](#rabbitmqdispositionapplier), [RabbitMqHeaders](#rabbitmqheaders), [RabbitMqNames](#rabbitmqnames), [IncomingBrokerMessage](#incomingbrokermessage), [BrokerTransportPolicies](#brokertransportpolicies) (`SettleFailureBackoff`), [BrokerMetrics](#brokermetrics) (`SettleFailureCounter`); RabbitMQ.Client's `AsyncEventingBasicConsumer`; source-generated `[LoggerMessage]` logging.

- **Concept introduced, a receiver that never stops the host.** `[Rubric §29, Resilience, Reliability & Business Continuity]` assesses whether a service degrades and recovers rather than crashes. When the broker is unreachable at startup, or a channel is lost and not recovered, the receiver logs a Warning and tries again every `ReconnectDelay`; the client's automatic recovery repairs an ordinary connection loss on its own. `[Rubric §10, Messaging & Integration]` covers the delivery guarantee: a delivery is acknowledged only after its disposition copy is confirmed, and anything that fails is negatively acknowledged with requeue; a delivery whose settle failed is first held for `BrokerTransportPolicies.SettleFailureBackoff`.

- **Walkthrough**
  - Timings: `ReconnectDelay` 5 seconds, `ChannelCheckInterval` 10 seconds, `DrainTimeout` 10 seconds. An `_inFlight` counter tracks deliveries being processed.
  - The constructor creates its own [RabbitMqChannelOperations](#rabbitmqchanneloperations) over the receiver's connection without owning it and fixes the fitted queue name.
  - `ExecuteAsync` loops `RunSessionAsync`, returns on cancellation, logs any other failure and waits `ReconnectDelay` before the next session.
  - `RunSessionAsync` opens the connection, provisions the receive topology, and when provisioning is off checks the queue passively. It opens a consume channel with confirms off and `consumerDispatchConcurrency` set to the configured concurrency, applies the prefetch window with `BasicQosAsync`, and starts a consumer with `autoAck: false`. It then polls every `ChannelCheckInterval`: a channel closed while the connection is open was closed by the broker, which recovery never repairs, so the session ends and a new one starts. The `finally` drains and closes the channel.
  - `DrainAsync` waits in 50 ms steps, up to `DrainTimeout`, for in-flight deliveries to settle.
  - `HandleAsync` builds an [IncomingBrokerMessage](#incomingbrokermessage) from the body, the decoded headers and the AMQP `MessageId`, falling back to the delivery tag; runs the pipeline; applies the disposition; then acknowledges. A cancellation during shutdown requeues at once. Any other failure is a failed settle: it is logged at Error with the backoff, counted on `BrokerMetrics.SettleFailureCounter` tagged `transport=rabbitmq` and the queue, held for `BrokerTransportPolicies.SettleFailureBackoff` (30 seconds, `BrokerTransportPolicies.cs`) by `BackOffAsync`, then requeued. Without the hold, a settle that fails every time (a least-privilege user that may not publish through the default exchange to the delay or error queue, say) would be redelivered at once in a hot loop; holding the delivery also holds its prefetch slot, which slows the consumer while the cause lasts.
  - `BackOffAsync` delays for the backoff and swallows the cancellation when the host is stopping, so a stopping host requeues at once. `RequeueQuietlyAsync` tolerates a closed channel, which returns unacknowledged deliveries to the queue by itself.
  - `StopAsync` and `Dispose` dispose the operations and the connection; the second disposal is a no-op.
  - Five `[LoggerMessage]` methods cover consuming, session failure, channel loss, disposition failure (whose message carries the `{Backoff}`) and requeue failure.

- **Why it's built this way**: separate connections for publishing and consuming keep acknowledgements flowing while the publisher is throttled, and prefetch equal to twice the concurrency by default refills a finished delivery's slot without a broker round trip; acknowledging after the confirmed copy makes a crash between the two produce a duplicate, never a loss, which the inbox absorbs.

- **Where it's used**: registered as a hosted service by [RabbitMqBrokerTransport](#rabbitmqbrokertransport) only when the topology has subscriptions.

- **Caveats / not-in-source**: the drain waits at most 10 seconds and then closes the channel anyway; deliveries still in flight at that point are returned to the queue by the broker and processed again. On shutdown a delivery held in its 30-second settle-failure backoff does not wait it out: the stopping token ends the backoff and the delivery is requeued at once.

---

### RabbitMqBrokerTransport

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Transports.RabbitMq` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqBrokerTransport.cs` · Level 7 · class (internal sealed)

- **What it is**: the built-in [IBrokerTransport](#ibrokertransport) for `MessageBus:Provider=RabbitMq`, the broker the Aspire development stack and the cross-service test tier run, written directly on RabbitMQ.Client against the same contract an adapter package implements.

- **Depends on**: [IBrokerTransport](#ibrokertransport), [BrokerTransportContext](#brokertransportcontext), [MessageBusProviders](#messagebusproviders), [MessageBusSettings](#messagebussettings), [IBrokerPublisher](#ibrokerpublisher), [IBrokerReceivePipeline](#ibrokerreceivepipeline), and the RabbitMQ types of this part: [RabbitMqPublisher](#rabbitmqpublisher), [RabbitMqChannelOperations](#rabbitmqchanneloperations), [RabbitMqConnectionSource](#rabbitmqconnectionsource), [RabbitMqProvisioner](#rabbitmqprovisioner), [RabbitMqReceiver](#rabbitmqreceiver), [RabbitMqNames](#rabbitmqnames) (named in the class doc only, not used in code), [RabbitMqConnectionSecurityNoticeService](#rabbitmqconnectionsecuritynoticeservice); `IHostEnvironment` and `ILogger` resolved for the notice.

- **Concept**: the transport strategy is taught at [IBrokerTransport](#ibrokertransport); this is its composition root for RabbitMQ. The topology it produces (fanout exchange per topic, one queue per host, `{queue}-error`, TTL delay queues so delayed redelivery needs no plugin, persistent confirmed publishes, automatic recovery) is summarized in the class doc and taught at [RabbitMqNames](#rabbitmqnames). See [ADR-066](https://ivanball.github.io/docs/adr/066-broker-transport-selection.html) and [ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html).

- **Walkthrough**
  - `Name` returns `MessageBusProviders.RabbitMq`; `MaxRedeliveryDelay` is `null`, meaning the transport declares no cap; each interval becomes a delay queue's message time to live.
  - `Register` parses the URI and reads the topology and `ProvisionTopology`. It then asks [RabbitMqConnectionSecurityNoticeService](#rabbitmqconnectionsecuritynoticeservice) `Describe` whether the URI uses default credentials or cleartext `amqp://`, and only when it does registers that notice as a hosted service, resolving `IHostEnvironment` optionally so the Development check runs at host start; a host with an `amqps://` URI and its own credentials registers nothing there. Next it registers a singleton `IBrokerPublisher`: a [RabbitMqPublisher](#rabbitmqpublisher) over owning [RabbitMqChannelOperations](#rabbitmqchanneloperations) on a connection named `{queue} (publish)`. A host with no subscriptions stops there. Otherwise it resolves concurrency and prefetch and adds a [RabbitMqReceiver](#rabbitmqreceiver) hosted service on its own `{queue} (receive)` connection with its own provisioner.
  - `ParseConnectionUri` returns `null` for a blank string, so the client default `localhost:5672` applies, accepts an absolute `amqp` or `amqps` URI, and otherwise throws an `InvalidOperationException` naming `MessageBus:ConnectionString` and `ConnectionStrings:rabbitmq`. The connection string resolution order is in the class doc.
  - `ResolveConcurrency`: reads [MessageBusSettings](#messagebussettings) `ConcurrentMessageLimit` directly (`MessageBus:ConcurrentMessageLimit`), else `Environment.ProcessorCount`, clamped to 1..65535.
  - `ResolvePrefetchCount`: `MessageBusSettings.PrefetchCount` (`MessageBus:PrefetchCount`), else twice the concurrency, so a finished delivery's slot is refilled without a broker round trip.

- **Why it's built this way**: a bad connection string fails at registration with an actionable message rather than as a runtime connection error, a weak but valid one is accepted with a startup Warning outside Development rather than refused, and separate publish and receive connections keep a throttled publisher from stalling consumer acknowledgements.

- **Where it's used**: instantiated by `ResolveBrokerTransport` when the provider is `RabbitMq` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Transports/RabbitMq/RabbitMqBrokerTransportTests.cs` and, against a live broker, `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.RabbitMq.Tests/RabbitMqBrokerTransportTests.cs`.

---

### JobClaim
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Scheduling` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobRunner.cs` · Level 0 · record (private nested, sealed)

- **What it is**: the result of one attempt to claim a due job row: which row was due, the occurrence it was due at, the cron expression to compute the next occurrence from, and the claim token, which is null when a different replica won the row.

- **Depends on**: nothing first-party. BCL only (`string`, `DateTime`, `Guid?`). It exists as the return shape of [`ScheduledJobRunner`](#scheduledjobrunner)`.TryClaimNextDueAsync` and the parameter of `ExecuteClaimedJobGuardedAsync`.

- **Concept introduced, three answers in one return value.** A claim attempt has three outcomes, not two: nothing was due, something was due and this replica took it, or something was due and another replica took it first. `[Rubric §15, Best Practices & Code Quality]` assesses whether the code makes illegal states hard to express: the method returns `JobClaim?`, so `null` is "nothing due" and a non-null instance with a null `LockToken` is "lost the race". Collapsing those two into one `null` would have cost the caller the ability to mark that name as attempted for this cycle and move on, which is exactly what stops the loop spinning on a row this replica will never own. A positional record gets that shape in one line with value equality and no mutable state.

- **Walkthrough**: four positional members, each documented: `JobName`, `DueOn` (the occurrence the row was due at, used for the lag metric), `CronExpression` (what the next occurrence is computed from, captured from the row at claim time and used for the post-run `NextRunOn` stamp), and `Guid? LockToken`. It is constructed once, at the end of `TryClaimNextDueAsync`, where the token is passed as `claimed == 0 ? null : lockToken`: the count of rows the claiming `ExecuteUpdateAsync` actually matched IS the race result.

- **Why it's built this way**: `private sealed record` keeps a purely internal carrier invisible to the package's public surface, so it costs nothing in API compatibility terms while still giving the claim path a named, immutable shape ([ADR-074](https://ivanball.github.io/docs/adr/074-recurring-job-scheduler.html)).

- **Where it's used**: returned by `TryClaimNextDueAsync` and consumed by `RunDueJobsAsync` and `ExecuteClaimedJobGuardedAsync`.

---

### ScheduledJobEntry
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Scheduling` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobEntry.cs` · Level 0 · class (sealed)

- **What it is**: the persisted schedule and last-run record for one registered [`IScheduledJob`](group-05-cqrs-pipeline.md#ischeduledjob): one row per job name. [`ScheduledJobRunner`](#scheduledjobrunner) inserts it the first time it sees the job, rewrites its schedule when the job's expression changes, leases it while a run is claimed (renewing the lease as the run goes on), and stamps it after each run. It carries both the schedule (expression, next occurrence) and the claim lease that makes a multi-replica host safe.

- **Depends on**: nothing first-party and nothing beyond `string`, `DateTime` and `Guid` from the BCL, which is why it is Level 0.

- **Concept introduced, the framework bookkeeping entity.** `[Rubric §4, DDD]` assesses whether the domain model stays a model of the business: this class is deliberately **not** an `IAuditableEntity` and not an aggregate root, exactly like [`OutboxMessage`](group-04-events-outbox.md#outboxmessage), because it is framework bookkeeping rather than domain state. The consequences are concrete: no soft-delete flag, so no global query filter applies to it; no audit stamps, so the save interceptors have nothing to write (which is why the runner can call a plain `SaveChangesAsync` with no user id); and no concurrency token, because its concurrency control is the explicit claim lease instead. `[Rubric §8, Data Architecture]`: the table is **host-scoped** and lives in the `Default` data source only, unlike the outbox, which exists once per physical source. Jobs belong to a host, not to a database. `[Rubric §11, Security]` by omission: it also carries no user data, and as framework bookkeeping it sits in the audit trail's framework-entity exclusion set, which excludes by CLR type, alongside the trail's own rows and the outbox and inbox rows (`FrameworkEntityTypes` in `Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs`).

- **Walkthrough**, in the order the runner touches them:
  - `JobName`, `required` and `init`-only: the primary key, matching `IScheduledJob.Name`, so a job has exactly one schedule row per host.
  - `CronExpression`, `required` with a setter: the five-field UTC expression currently in force, which is either the job's code default or the `Scheduler:Jobs:{Name}:Cron` override. The runner compares it against the resolved expression every cycle and, in that reconciliation, recomputes the next occurrence only when it changed; each completed run also stamps a fresh next occurrence.
  - `NextRunOn`: the UTC instant the job next becomes due. A row whose expression cannot be parsed is parked at `DateTime.MaxValue` so it is never claimed, which is how one bad cron string in configuration fails just that job.
  - `LastRunOn` (when the most recent execution started), `LastOutcome` (one of `Succeeded`, `Failed`, `Skipped`), `LastError` (truncated to the column width and cleared on success so the column always describes the LAST outcome rather than the last failure ever seen), and `LastDurationMs`: the operator-facing run record.
  - `LockedUntil` and `LockToken`: the claim lease. Other replicas skip a row with an unexpired lease, so only one replica holds an occurrence at a time; a lapsed lease (a crash or a failed stamp) lets another replica run it again, which is the at-least-once guarantee ADR-074 records. The claiming replica stamps its outcome only on a row still carrying its own token, so a replica whose lease expired mid-execution cannot overwrite the record of the replica that took over.

- **Why it's built this way**: [ADR-074](https://ivanball.github.io/docs/adr/074-recurring-job-scheduler.html) chose to apply the outbox's proven claim-lease idiom to cron rather than adopt Hangfire or Quartz.NET, so the row shape is deliberately the minimum that idiom needs: a due time, a lease, and a token.

- **Where it's used**: mapped by [`ScheduledJobModelContributor`](#scheduledjobmodelcontributor)`.Configure`, which is **gated**: `AppliesTo` admits the table only when the host set `Scheduler:Enabled` and the physical source is the `Default` one, so a host that never opted in has no `ScheduledJobs` table in its model and its migrations never see it. The mapping sets `ToTable("ScheduledJobs", "dbo")`, the `JobName` key, the column widths (the 2048 characters of `LastError` match the runner's `MaxErrorLength` truncation), and one index on `NextRunOn` with the two lease columns as included columns through the engine's `IncludeColumns`, deliberately NOT filtered to unlocked rows, because the poll must also find rows whose lease has expired (that is how a dead replica's work is reclaimed). Every read and write of the row lives in [`ScheduledJobRunner`](#scheduledjobrunner).

---

### ScheduledJobOverrideSettings

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Scheduling` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/SchedulerSettings.cs` · Level 0 · class (sealed)

- **What it is**: one entry under `Scheduler:Jobs:{Name}`, the per-job override that lets a deployment retime a recurring job without touching code. Today it carries exactly one member, the cron expression.

- **Depends on**: nothing. It is the value type of [SchedulerSettings](#schedulersettings)`.Jobs` and is read by [ScheduledJobRunner](#scheduledjobrunner).

- **Concept introduced, code default plus configuration override.** An [IScheduledJob](group-05-cqrs-pipeline.md#ischeduledjob) ships with a `CronExpression` compiled into it, which is the right default because the job's author knows what cadence the work needs. An operator who has to change that cadence for one environment should not need a release. `[Rubric §17, DevOps]` assesses whether operational behavior can be changed without a code change; this pair is the minimal answer: an absent entry leaves the compiled-in schedule in force, and a present, non-blank `Cron` replaces it. The change needs a configuration edit and a host restart, not a release. `[Rubric §15, Best Practices & Code Quality]`: the override is keyed by `IScheduledJob.Name`, the job's own stable identity, so configuration and code agree on one name rather than on a class name that refactoring would break.

- **Walkthrough**: a single `string? Cron { get; init; }`. The whole mechanism lives in the reader, not in this type: `ScheduledJobRunner.ResolveCronExpression` looks the job up by name and takes the override only when it is present AND non-blank, otherwise the job's own expression. Blank-means-absent matters, because a JSON key set to `""` is a common way to try to clear a value and would otherwise produce an unparseable schedule.

- **Why it's built this way**: the runner treats a changed expression as a schedule rewrite. On each cycle it reads the stored expressions, leaves a row untouched when the resolved expression matches (recomputing every cycle would push the next occurrence forward forever and nothing would ever fire), and otherwise recomputes the next occurrence from the current instant and either updates the row with a schedule-changed log or inserts a new one. The settings themselves are read once: the runner snapshots `IOptions<SchedulerSettings>.Value` at construction, so an operator edit applies when the host restarts, and the first cycle after that restart performs the rewrite ([ADR-074](https://ivanball.github.io/docs/adr/074-recurring-job-scheduler.html)).

- **Where it's used**: [ScheduledJobRunner](#scheduledjobrunner) only, through `SchedulerSettings.Jobs`.

- **Caveats**: an override that does not parse is not rejected at startup, unlike the range-checked scalar settings in this namespace. The runner logs the parse failure at `Error` (`LogInvalidCronExpression`) and records the job with the `Skipped` outcome and a `DateTime.MaxValue` next run, whether it inserts the row or updates it, so a bad cron string is an observable non-run rather than a failed boot. Editing the value on a running host changes nothing until the restart.

---

### SchedulerMetrics
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Scheduling` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/SchedulerMetrics.cs` · Level 0 · class (internal, static)

- **What it is**: the OpenTelemetry instrument set for the recurring job scheduler: one meter carrying a run counter, an execution-duration histogram, and a schedule-lag histogram, all emitted by [`ScheduledJobRunner`](#scheduledjobrunner).

- **Depends on**: `System.Diagnostics.Metrics` (BCL) only. Nothing first-party.

- **Concept introduced, the one-meter-per-feature instrument holder.** `[Rubric §13, Observability & Operability]` assesses whether a running system can be understood from outside: a background loop is invisible by construction (no request, no response code), so the only evidence that a schedule is healthy is telemetry. The three instruments here are chosen to answer the three operator questions: is it running, how long does it take, and is it on time. `[Rubric §31, Cost/FinOps]` shows up in the same design: the per-occurrence start and finish lines are logged at `Debug` rather than `Information` precisely because a busy schedule would otherwise double the runner's steady-state log volume, and the numbers an operator alerts on come from these metrics instead. A host exports them by registering the `MeterName` meter; the Aspire service defaults (`ConfigureOpenTelemetry`) already do (through the `FrameworkMeterNames` list in `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`), and the doc records that the name is duplicated as a literal there because that package has no reference to Infrastructure.

- **Walkthrough**:
  - `MeterName = "MMCA.Common.Scheduler"` and the single static `Meter` built from it. The class doc is explicit that one meter serves every scheduler instrument and that a second `Meter` with this name must never be created. [`BrokerMetrics`](#brokermetrics) repeats the same shape for the broker transport, and its doc gives the reason: a duplicate publishes a parallel set of instruments under the same name, and a listener enabled on one misses what is recorded on the other.
  - `RunCounter`, `scheduler.job.runs`, unit `runs`, tagged by `job` and `outcome`: the failure rate of a schedule is this counter split by outcome.
  - `DurationHistogram`, `scheduler.job.duration` in **seconds**, tagged by `job`, timed from just before the lease renewal starts to after it stops, so it excludes the claim and the outcome stamp but includes the job's scope creation and resolution and the renewal stop. The claim lease is renewed while a job runs, so a long duration alone does not cost the claim; the doc says to watch it against the job's schedule interval instead.
  - `LagHistogram`, `scheduler.job.lag` in seconds, the interval between an occurrence becoming due and actually starting. It is floored at zero, and normal lag is about a second because the runner wakes at the earliest due occurrence; sustained lag means a long job held the cycle or cycles are failing.

- **Why it's built this way**: `internal static readonly` instruments created once at type initialization means the runner records without resolving anything from DI, and keeping the meter name a constant on the same type is what lets a test assert against it. `SchedulerMetricsTests` (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Scheduling/SchedulerMetricsTests.cs`) pins the instrument surface.

- **Where it's used**: [`ScheduledJobRunner`](#scheduledjobrunner)`.ExecuteClaimedJobAsync` records the lag before invoking the job, and the duration plus the outcome-tagged count after it returns. A run cancelled because its lease was lost records neither of the last two.

---

### PeriodicBackgroundService

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Hosting.Background` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/PeriodicBackgroundService.cs` · Level 1 · class (public abstract partial)

- **What it is**: the base class for fixed-interval background sweeps. It contributes the things a hand-written `BackgroundService` loop usually gets wrong: an enablement gate evaluated once at startup, a startup delay so the host finishes initializing first, a loop whose cycle failures are logged (through an overridable hook) without killing the loop, and every wait routed through an injected `TimeProvider` so a test can drive it with a fake clock. On top of that it offers an opt-in cross-replica guard: a subclass that returns a `CycleLock` the replicas share (the Redis one) runs each cycle on one replica per interval.

- **Depends on**: `Microsoft.Extensions.Hosting.BackgroundService` as the base, `TimeProvider` and `ILogger` as its two primary-constructor parameters, [`IDistributedLock`](group-05-cqrs-pipeline.md#idistributedlock) as the type of the optional `CycleLock`, its private nested [`CycleTurn`](#cycleturn) for the hold on that lock, and the `LoggerMessage` source generator for its four log methods, which is what makes the class `partial`.

- **Concept introduced, the template method with an injected clock.** `[Rubric §2, Design Patterns]` assesses whether a pattern is used where it carries its weight, and this is a textbook template method: the base owns the invariant algorithm (gate, delay, take the turn, run, catch, wait) and the subclass supplies only the variable parts through `Interval`, `IsEnabled`, `StartupDelay`, `CycleLock`, `CycleLockKey`, `LogCycleFailure`, and `ExecuteCycleAsync`. `[Rubric §29, Resilience and Business Continuity]` assesses whether a background component survives its own failures: the broad `catch`, under a `CA1031` suppression whose justification reads "One failed cycle must not stop the background service for the life of the process", is the whole answer: the failure is logged through `LogCycleFailure` and the loop goes on to wait out the interval and run again, because a reconciliation sweep that stops running is a failure nobody notices until the data is wrong. The same section applies to the lock: an unreachable lock store runs the cycle anyway (fail open), which the class doc limits to idempotent work, "where a duplicate sweep costs time, never correctness". `[Rubric §13, Observability & Operability]` assesses whether an override can keep its own event id: `LogCycleFailure` is virtual precisely so a subclass can log its own message and event id (for a dashboard that keys on it) while still relying on the base loop to call it. `[Rubric §14, Testability]` assesses whether time-dependent code can be tested without waiting: `Task.Delay(..., timeProvider, ...)` means a `FakeTimeProvider` advances the loop instantly, which is what `PeriodicBackgroundServiceTests` relies on through its own `AdvanceUntilAsync` and `AdvanceUntilCyclesAsync` helpers (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Scheduling/PeriodicBackgroundServiceTests.cs`), and what the outbox, refresh-session and PostgreSQL dead-letter sweep tests rely on through the shared `FakeClockLoop` helper (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Scheduling/FakeClockLoop.cs`).

- **Walkthrough**
  - `Interval` is abstract: every subclass must state its own cadence, and nothing defaults it. It is also the lock's time-to-live when a `CycleLock` is set.
  - `StartupDelay` is virtual with a 15 second default. The doc says why it exists: let the application finish initializing before background work competes with it, and a test can override it to shorten the wait. Most framework sweeps override it too: the outbox, internal-command, refresh-session and notification sweeps wait one `Interval`, `PermissionGrantRefreshService` waits nothing, and only `PostgreSqlDeadLetterCleanupService` keeps the default.
  - `IsEnabled` is virtual and defaults to `true`. It is read **once**, at the top of `ExecuteAsync`, and a `false` logs and returns, so the service occupies no thread and no timer for the rest of the process. Flipping the toggle at runtime does not restart it.
  - `CycleLock` is virtual and defaults to `null`, which runs the sweep on every replica. `CycleLockKey` defaults to `periodic-sweep:{entry assembly name}:{type full name}`, with the host name falling back to the app domain's friendly name, so replicas of one service share the key while two services sharing one lock store never take each other's turn.
  - `LogCycleFailure(exception)` is virtual: the default writes one generic Error naming the service through the generated `LogCycleError`. The doc comment spells out why it is overridable: a subclass can keep its own message and its own event id, which dashboards and tests key on.
  - `ExecuteCycleAsync(stoppingToken)` is the abstract single sweep, and its contract is stated in the doc comment: exceptions are logged and do not stop the loop.
  - `ExecuteAsync` is the entry point. The startup delay is wrapped in its own `try` whose `catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)` returns cleanly, so a host stopped during the delay does not log a shutdown as an error. It then creates one [`CycleTurn`](#cycleturn) and runs `RunLoopAsync` inside a `try`/`finally` that releases the turn on the way out, handing it over at once on shutdown rather than leaving it to the lock's expiry.
  - `RunLoopAsync` is the loop. It runs until cancellation, asks the turn whether this replica runs the cycle and only then awaits `ExecuteCycleAsync`, breaks on a shutdown cancellation, routes any other exception through `LogCycleFailure`, and waits the interval under the same cancellation-aware guard.
  - The four `[LoggerMessage]` methods are source-generated: `LogCycleSkipped` at Debug, `LogCycleLockUnavailable` at Warning with the exception, `LogDisabled` at Information, and `LogCycleError` at Error with the exception attached and a message that states the recovery ("it will retry on the next interval"). All four stamp `GetType().Name`, so the log line names the concrete sweep, not the base class; `LogCycleError` is called through `LogCycleFailure` rather than directly from the loop, and the two lock messages are written by [`CycleTurn`](#cycleturn) through the private `Logger` accessor.

- **Why it's built this way**: the class doc draws the boundary explicitly: this is for periodic reconciliation and cleanup work, and it is deliberately **not** what the outbox processor uses, because the outbox's signal-driven smart wait does not fit a fixed interval. The background-work posture is [ADR-052](https://ivanball.github.io/docs/adr/052-background-job-execution.html), and a fixed-interval sweep is a different thing again from the cron-style recurring scheduler of [ADR-074](https://ivanball.github.io/docs/adr/074-recurring-job-scheduler.html), which is why this base stays as small as it is. The replica guard is opt-in with a `null` default so a sweep that is not idempotent, or a host with no lock, keeps the plain every-replica behavior.

- **Where it's used**: six framework sweeps derive from it: [PermissionGrantRefreshService](group-07-persistence-ef-core.md#permissiongrantrefreshservice) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/PermissionGrantRefreshService.cs`), [RefreshSessionCleanupService](group-07-persistence-ef-core.md#refreshsessioncleanupservice) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/RefreshSessionCleanupService.cs`), [InternalCommandCleanupService](group-07-persistence-ef-core.md#internalcommandcleanupservice) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Administration/InternalCommandCleanupService.cs`), [OutboxCleanupService](group-04-events-outbox.md#outboxcleanupservice) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxCleanupService.cs`), [NotificationCleanupService](#notificationcleanupservice) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationCleanupService.cs`) and [PostgreSqlDeadLetterCleanupService](#postgresqldeadlettercleanupservice) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlDeadLetterCleanupService.cs`). All of them except `PermissionGrantRefreshService` override `CycleLock`. [ScheduledJobRunner](#scheduledjobrunner) is the closest relative and deliberately is **not** a subclass: it derives `BackgroundService` directly and only names this class in a comment.

- **Caveats / not-in-source**: cross-replica coordination exists only when a subclass returns a `CycleLock` and that lock is the Redis one; the default, and the process-local lock registered without Redis, run the sweep on every replica. The lock is taken with a time-to-live of one `Interval` and no wait, and it fails open, so it reduces duplicate sweeps rather than forbidding them. The `CycleTurn` doc states the window plainly: every other replica that wakes inside that one `Interval` skips, and once the time-to-live lapses the turn may pass to another replica, so a cycle that runs longer than its `Interval` can overlap another replica's. That is acceptable only because the guarded sweeps are idempotent. Contrast [ScheduledJobRunner](#scheduledjobrunner), which coordinates replicas with a database claim lease.

---

### CycleTurn

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Hosting.Background` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/PeriodicBackgroundService.cs` · Level 1 · class (private sealed, nested in PeriodicBackgroundService)

- **What it is**: one replica's hold on a [`PeriodicBackgroundService`](#periodicbackgroundservice)'s `CycleLock`. It is released and re-taken at the start of each cycle with a time-to-live of one `Interval`, so every other replica that wakes inside that window skips; once the time-to-live lapses the turn may pass to another replica, and a replica that dies hands it over within one interval.

- **Depends on**: its owning service, passed as the one primary-constructor parameter, for `CycleLock`, `CycleLockKey`, `Interval` and the private `Logger`; [`IDistributedLock`](group-05-cqrs-pipeline.md#idistributedlock)`.TryAcquireAsync` for the take; `IAsyncDisposable` as the held handle; `Interlocked` for the release.

- **Concept introduced, a turn that lapses, not one that is held.** `[Rubric §29, Resilience and Business Continuity]` assesses whether coordination degrades safely. The holder releases its own hold immediately before re-taking it, so it never blocks on its own earlier hold; another replica that wakes inside the interval finds the key held and skips, and once the time-to-live lapses whichever replica asks first takes the turn. A replica that dies stops taking the key, and the time-to-live of one `Interval` frees it for the others. Both failure paths fail open: a lock store that throws runs the cycle anyway, and a release that throws is only logged, because the lock expires on its own. `[Rubric §13, Observability & Operability]`: a skip is a Debug line and an unreachable lock a Warning, both naming the concrete service.

- **Walkthrough**
  - `_held`: the current hold, or null.
  - `TryTakeAsync(stoppingToken)`: with no `CycleLock` it returns `true` at once, so the no-lock default costs nothing. Otherwise it releases any previous hold and calls `TryAcquireAsync(CycleLockKey, Interval, TimeSpan.Zero, stoppingToken)`: a time-to-live of one interval and no wait. A shutdown cancellation propagates; any other exception logs `LogCycleLockUnavailable` and returns `true`. A null handle means another replica holds the turn: it logs `LogCycleSkipped` and returns `false`.
  - `ReleaseAsync()`: swaps `_held` to null with `Interlocked.Exchange` and returns when there was nothing held, so a double release is harmless; it disposes the handle and logs, never throws, on a failure.

- **Why it's built this way**: keeping the hold in a small object owned by `ExecuteAsync` lets the base release it in one `finally` on shutdown, while the loop itself only asks one question per cycle, `TryTakeAsync`.

- **Where it's used**: created once per run by `PeriodicBackgroundService.ExecuteAsync` and consulted by `RunLoopAsync`; it has no use outside the defining file.

- **Caveats / not-in-source**: the turn is only as exclusive as the registered `IDistributedLock` implementation; which implementation a host runs is decided by registration, not here.

---

### ChannelJoinAuthorizerMissingWarningService

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Notifications` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/ChannelJoinAuthorizerMissingWarningService.cs` · Level 1 · class (internal, sealed, partial, IHostedService)

- **What it is**: a one-shot startup check. When push notifications are registered and no
  [`IChannelJoinAuthorizer`](group-07-persistence-ef-core.md#ichanneljoinauthorizer) is, it logs one
  Warning saying that the notification hub then refuses every channel join, failing closed. It changes no join behavior; it only makes
  the refusal visible at startup rather than on the first refused join.

- **Depends on**: `IServiceProviderIsService` and `ILogger<ChannelJoinAuthorizerMissingWarningService>`
  as primary-constructor parameters, implementing `IHostedService`. The check names
  [`IChannelJoinAuthorizer`](group-07-persistence-ef-core.md#ichanneljoinauthorizer), and the refusal
  it describes is enforced by [`NotificationHub`](group-10-notifications.md#notificationhub). Externals: `Microsoft.Extensions.DependencyInjection`, `.Hosting`, `.Logging`.

- **Concept introduced: fail closed, and say so at startup.** `[Rubric §11, Security]` assesses
  whether the default posture is the safe one and whether it is explicit. Without an authorizer the hub
  refuses every channel join, so a host that forgot to register one leaks nothing; the framework still
  does not refuse to boot, because a host that uses no live channels needs no authorizer. It states the
  consequence once, at startup, in a message that names the interface to register and tells the
  operator to register one if the host uses live channels.
  `[Rubric §13, Observability & Operability]`: the warning lands in the startup log where an operator
  reviewing a new deployment sees it, rather than surfacing only as a client's first refused join.

- **Walkthrough**:
  - `StartAsync`: asks `IServiceProviderIsService.IsService(typeof(IChannelJoinAuthorizer))`, which answers without resolving an instance, and logs `LogNoChannelJoinAuthorizer` when the
    answer is no. The check runs at start, not at registration, because a host may register its
    authorizer after calling `AddPushNotifications`.
  - `StopAsync`: a no-op.
  - `LogNoChannelJoinAuthorizer`: a source-generated `[LoggerMessage]` at `Warning`.

- **Why it's built this way**: a hosted service starts after the whole container is
  built, so it sees every registration regardless of call order. Push notifications and their channel
  model are described in [ADR-024](https://ivanball.github.io/docs/adr/024-push-notifications.html).

- **Where it's used**: registered by `AddPushNotifications` with `AddHostedService`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`); the
  comment there notes that `AddHostedService` is a `TryAddEnumerable`, so a second call adds no second
  warning.

---

### SchedulerSettings

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Scheduling` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/SchedulerSettings.cs` · Level 1 · class (sealed)

- **What it is**: the `Scheduler` section for the recurring-job runner: the on switch, the fallback
  poll interval, the row-claim lease, which engine holds the `ScheduledJobs` table, and a per-job
  cron override map. Every property has a default, so a host that opts in needs only
  `Scheduler:Enabled`.

- **Depends on**: [DataSource](group-07-persistence-ef-core.md#datasource), the engine enum, imported
  from `MMCA.Common.Application.Interfaces.Infrastructure.Persistence`, and
  [ScheduledJobOverrideSettings](#scheduledjoboverridesettings), the one-property class declared at
  the bottom of the same file. Externals:
  `System.ComponentModel.DataAnnotations` for `[Range]`.

- **Concept introduced: one setting that gates both the behavior and the schema.** Most feature flags
  gate behavior. `Enabled` also decides whether the `ScheduledJobs` table is mapped into the EF model
  at all: [ScheduledJobModelContributor](#scheduledjobmodelcontributor), the model contributor
  `AddScheduledJobs` registers at runtime, admits the table in
  `AppliesTo` only when `Enabled` is true AND the physical source is the default one. A host that never
  called `AddScheduledJobs` has no contributor and no table either. The consequence is the one worth
  learning: a host that leaves the flag false has no `ScheduledJobs` table in its model, so its
  migrations never see the table.

  `[Rubric §15, Best Practices & Code Quality]` assesses whether adopting a framework feature is additive. Because
  registration and activation are separate (`AddScheduledJobs` binds and registers the runner, but
  the runner returns immediately unless `Enabled` is true), a host can
  ship the registration and turn the scheduler on per environment
  (`MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`).

  `[Rubric §29, Resilience and Business Continuity]` assesses safe behavior under replication.
  `LeaseSeconds` is what makes multiple replicas safe: a replica claims a job row for that many
  seconds and other replicas skip claimed rows, so only one replica holds an occurrence at a time; if
  the claiming replica dies mid-execution or fails to stamp its outcome, the row becomes claimable
  again once the lease expires and runs again, which makes delivery at-least-once
  (`ScheduledJobRunner.TryClaimNextDueAsync` applies it). While a job runs, the
  holder renews its lease every half of this value (`RenewLeaseWhileRunningAsync`), so the
  lease does not have to outlast the longest job; the trade-off is that a shorter lease frees a dead
  replica's row sooner at the cost of more writes and less time to retry a failed renewal before
  another replica can claim a job that is still running.

  `[Rubric §31, Cost and FinOps]` assesses idle-cost defaults. `PollingIntervalSeconds` is a BOUND on
  the smart wait, not a hot loop: the runner normally sleeps until the earliest due job and uses this
  value to cap that sleep, and as the whole wait when no job is registered or a cycle threw
  (`ScheduledJobRunner.ComputeWaitTime`). It is
  not how a configuration-driven schedule change is picked up: the doc says such a change applies when
  the host restarts, because the runner reads these settings once at
  construction.

- **Walkthrough**: one static field, four `init` properties and one get-only dictionary.
  - `SectionName = "Scheduler"`.
  - `Enabled`: default `false`, documented as the deliberate posture that adopting the
    framework must never add a table or a background loop to a host that did not ask for one.
  - `PollingIntervalSeconds`: `[Range(1, 3600)]`, default `30`.
  - `LeaseSeconds`: `[Range(10, 3600)]`, default `300`. The holder renews it every
    half lease while its job runs, so it does not need to exceed the longest job.
  - `DataSource`: default `DataSource.SQLServer`. Jobs are host-scoped, so there is exactly
    one `ScheduledJobs` table per host rather than one per source, and this only names the relational
    engine that table lives on; Cosmos DB is not a valid value. The runner resolves it
    against `DataSourceKey.DefaultName` in `RunCycleAsync`, and the resolver substitutes an engine the host does configure when it does
    not configure the named one. The mapping gate does not read this setting: `AppliesTo` checks
    only `Enabled` and the source name.
  - `Jobs`: a get-only `Dictionary<string, ScheduledJobOverrideSettings>`
    keyed by [IScheduledJob](group-05-cqrs-pipeline.md#ischeduledjob)`.Name` and bound from
    `Scheduler:Jobs:{Name}`. `ResolveCronExpression` takes the override only when the entry exists
    AND its `Cron` is non-blank, otherwise the job's compiled-in expression stands.
    A changed expression applies after a host restart (the runner
    snapshots the settings at construction): the first cycle compares the
    resolved expression against the stored one, leaves an unchanged row alone (recomputing it every
    cycle would push every schedule forward and nothing would ever fire), and otherwise rewrites the
    stored value and recomputes the next occurrence from the current instant
    (`SyncRegistrationsAsync`).

- **Why it's built this way**: a persistent, database-backed cron scheduler with per-row leases is the
  decision recorded in
  [ADR-074](https://ivanball.github.io/docs/adr/074-recurring-job-scheduler.html); everything in this
  class is the operator-facing surface of it. Defaulting every property makes the section optional,
  which is the same fail-soft-on-absence, fail-fast-on-bad-value posture
  [ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html) describes:
  the `[Range]` guards run under `ValidateOnStart`, so a bad value fails the boot rather than the
  first cycle.

- **Where it's used**: bound with validation in `AddScheduledJobs`
  (`MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`), which registers the runner through
  `TryAddEnumerable(ServiceDescriptor.Singleton<IHostedService, ScheduledJobRunner>())` (what
  `AddHostedService` also does) rather than a plain `Add`, which would append a descriptor per call,
  precisely so two calls cannot start two runners racing for the same rows.
  Read by [ScheduledJobRunner](#scheduledjobrunner) and by
  [ScheduledJobModelContributor](#scheduledjobmodelcontributor) for the table gate; the design-time helper supplies an enabled instance
  when the design-time options enable the scheduler, so `dotnet ef` can build a model without a host
  ([DesignTimeDbContextHelper](group-07-persistence-ef-core.md#designtimedbcontexthelper)).

---

### GetUserPreferencesQuery

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.GetPreferences` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/GetPreferences/GetUserPreferencesQuery.cs` · Level 1 · record (sealed)

- **What it is**: the one-line query that asks for a single account's stored UI preferences. It is a
  positional record with exactly one member, `UserId`, and it implements
  [`IUserScopedRequest`](#iuserscopedrequest).

- **Depends on**: [`IUserScopedRequest`](#iuserscopedrequest), and the
  `UserIdentifierType` alias, which resolves to `int` through the solution-wide global using
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/GlobalUsings.IdentifierType.cs`; see
  [primer §4](00-primer.md#4-c-build-and-code-style-conventions) for the alias convention). No
  externals.

- **Concept introduced: the one account request record the apps share.** The other account requests
  keep their command record app-side, because each app declares its own policy on the record. The two
  `DeleteUserCommand` records show it: both implement `ITransactional` and `IUserOwnedRequest` and carry
  their own `[AuthorizationNotRequired]` justification, and the Store one also implements
  `ICommand<Result>`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/DeleteUser/DeleteUserCommand.cs`,
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserCommand.cs`).
  The doc on [`IUserScopedRequest`](#iuserscopedrequest) names the other choice a record leaves to its
  app, whether it is `ICacheInvalidating`. This query carries **no** pipeline markers at all:
  it is not [`ICacheInvalidating`](group-05-cqrs-pipeline.md#icacheinvalidating), not
  `IQueryCacheable`, not
  [`ICommandWithRequest<out TRequest>`](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest).
  That absence is what lets one record serve every app, and it is the rule worth taking away: a type
  can live in the framework when it has no app-specific policy attached to it.

  `[Rubric §9: API & Contract Design]` assesses whether the contract between layers is explicit and
  minimal. The query is the entire input contract for the read: one identifier, supplied by the
  controller from the authenticated principal rather than by the caller, so there is no way to ask for
  another account's preferences through this shape
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/UserAccountAuthControllerBase.cs`).

  `[Rubric §6: CQRS & Event-Driven]` assesses the separation of reads from writes. This is the read
  half of the culture/theme pair; its write counterpart is the app-side `ChangePreferencesCommand`
  handled by [`ChangePreferencesHandlerBase<TUser, TCommand>`](#changepreferenceshandlerbasetuser-tcommand).
  Because it is a query, it flows through the shorter query pipeline (FeatureGate, Authorization,
  Logging, Caching when the host opts in, Validating, Timeout, handler) with no ViewAs and no
  Transactional decorator
  (`AddApplicationDecorators` in
  `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`), plus an
  opt-in outermost Profiling layer when the host calls `AddApplicationProfiling`
  (`DependencyInjection.Profiling.cs`), per
  [ADR-014](https://ivanball.github.io/docs/adr/014-cqrs-decorator-pipeline.html).

- **Walkthrough**: one positional parameter.
  - `UserId`: the account to read. Implementing
    [`IUserScopedRequest`](#iuserscopedrequest) is satisfied by the record's generated property.
    The handler base is closed over the concrete record and reads
    `query.UserId` from it directly; the framework
    reads the target through the interface when it scopes a cached query's key to the caller
    (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/UserCacheKey.cs`).

- **Why it's built this way**: the query and its
  [`UserPreferencesResponse`](group-08-auth.md#userpreferencesresponse) reply are shared types, so
  the handler base is generic in the `User` aggregate alone rather than also in the query type. Preferences
  themselves are the persistence side of
  [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) (culture) and
  [ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html) (theme).

- **Where it's used**: constructed by
  [`UserAccountAuthControllerBase<TChangePasswordCommand, TChangePreferencesCommand>`](group-12-api-hosting-mapping.md#useraccountauthcontrollerbasetchangepasswordcommand-tchangepreferencescommand)
  in its `GET preferences` action and handled by
  [`GetUserPreferencesHandlerBase<TUser>`](#getuserpreferenceshandlerbasetuser). Both apps' `AuthController` take the closed handler
  interface as a constructor dependency
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/AuthController.cs`, `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/AuthController.cs`), and
  both architecture suites use it as the *query* specimen when asserting decorator ordering
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`).

---

### ConnectionChannels

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Notifications` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs` · Level 2 · class (private sealed, nested in NotificationHub)

- **What it is**: one SignalR connection's channel memberships and channel-join budget inside [`NotificationHub`](group-10-notifications.md#notificationhub). It is locked, because a host may allow a client parallel hub invocations, and it lives in the connection's `Context.Items` bag, so it ends with the connection.

- **Depends on**: [`PushNotificationSettings`](#pushnotificationsettings) for `ChannelJoinsPerMinute` and `ChannelJoinBurst`; `System.Threading.Lock` as the gate and an ordinal `HashSet<string>` of joined channel keys.

- **Concept introduced, bounding a connection on two axes.** `[Rubric §11, Security]` assesses whether an authenticated caller can exhaust a shared resource. The hub's remarks name the two bounds, `MaxChannelsPerConnection` and `ChannelJoinsPerMinute` with `ChannelJoinBurst`, and state why the join budget is spent before any other check: a refused join then costs the same as an accepted one, so a loop of refused joins cannot drive the entitlement check without bound. `[Rubric §12, Performance & Scalability]`: the budget is a token bucket refilled lazily on each call, so there is no timer per connection.

- **Walkthrough**
  - State: the `_gate` lock, the `_joined` set, `_tokens` starting at `-1` (meaning "not yet filled") and `_refilledAt`.
  - `TrySpendJoin(settings, now)`: always succeeds when `ChannelJoinsPerMinute <= 0`, the limit being off. Under the lock the first call fills the bucket to `ChannelJoinBurst`; later calls add the elapsed minutes times the per-minute rate, capped at the burst. It stamps `_refilledAt`, refuses below one token, and otherwise spends one.
  - `TryReserve(channelKey, cap, out reserved)`: a channel already joined succeeds with `reserved = false`, so a failed re-join does not give back a slot it did not take; a positive `cap` that is already reached refuses; otherwise it adds the key and reports `reserved = true`.
  - `Release(channelKey)`: removes the key under the lock.

- **Why it's built this way**: `JoinChannelAsync` spends the budget first, validates the key (its shape, and that it does not start with the reserved tenant group prefix of [`TenantDeliveryAddress`](#tenantdeliveryaddress)), then reserves the slot **before** the entitlement check so two concurrent joins on one connection cannot both take the last slot, and gives the slot back only when this call reserved it and the join did not complete. Keeping that state per connection, behind one lock, is what makes the reserve-then-check order safe.

- **Where it's used**: only inside `NotificationHub`: `ChannelsOfConnection()` creates it on a connection's first join or leave and stores it under the `mmca.hub.channels` item key; `JoinChannelAsync` spends, reserves and releases; `LeaveChannelAsync` releases after removing the group membership.

- **Caveats / not-in-source**: the budget and the cap are per connection, so a user with several connections gets one budget each; the per-user connection cap is a separate static count in the hub, kept per replica and, under multi-tenancy, per tenant and user. The default values of the three settings live on `PushNotificationSettings`, not here.

---

### TenantDeliveryAddress

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Notifications` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/TenantDeliveryAddress.cs` · Level 3 · class (internal, static)

- **What it is**: the one place that turns a tenant and a user into a live delivery address. It builds
  the SignalR user identifier a connection is known by, and the name of the group a tenant broadcast
  targets.

- **Depends on**: [`TenancySettings`](group-07-persistence-ef-core.md#tenancysettings) for `Enabled` and
  `ClaimType`, [`ITenantContext`](group-05-cqrs-pipeline.md#itenantcontext) for the sender's tenant, and
  `System.Security.Claims.ClaimsPrincipal` for the connection's.

- **Concept introduced: an address both sides build with the same code.** `[Rubric §11, Security]`
  assesses whether one tenant can reach another tenant's data. With a database per tenant the user ids
  repeat, so an address made of the user id alone reaches user N of every tenant. Qualifying it with the
  tenant keeps a message, and a broadcast, inside the tenant it was sent in. The connection side and the
  sending side live in different classes, so both call this helper and cannot drift apart: it does for
  live delivery what [`TenantCacheKey`](group-05-cqrs-pipeline.md#tenantcachekey) does for cache keys. The
  two sides read the tenant from different sources on purpose. A connection has only its signed
  principal, because SignalR opens a fresh scope per invocation; a sender has only the tenant resolved in
  the scope it runs in.

- **Walkthrough**:
  - `TenantGroupPrefix = "mmca.tenant:"`: the prefix of every tenant group name. It is reserved:
    [`NotificationHub`](group-10-notifications.md#notificationhub) refuses a channel join or leave whose key
    starts with it, whatever `ChannelKeyPattern` the host configured, so a client can never place itself in
    another tenant's broadcast group.
  - `TenantOf(ClaimsPrincipal?, TenancySettings?)`: the connection's tenant, read from the claim named by
    `TenancySettings.ClaimType`; null when tenancy is off or the claim is absent.
  - `TenantOf(ITenantContext?, TenancySettings?)`: the sender's tenant; null when tenancy is off or no
    tenant is resolved in the scope.
  - `User(tenantId, userId)`: the bare user id with no tenant, otherwise `t:{tenant}:{user}`.
  - `Group(tenantId)`: the prefix followed by the tenant id.
  - `Normalize` (private): blank becomes null and the rest is trimmed, the same trim the tenant gate
    applies to a claim, so a claim with stray whitespace still addresses the tenant the request was
    resolved to.

- **Why it's built this way**: with no tenant the address is the bare user id, so a single-tenant host
  behaves exactly as if this class did not exist. On a multi-tenant host the same rule fails closed for a
  message to one user: a sender with no resolved tenant addresses a bare id that no tenant's connection
  carries. The addressing rules are recorded in
  [ADR-073](https://ivanball.github.io/docs/adr/073-multi-tenancy-model.html), the hub's side of them in
  [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html).

- **Where it's used**: [`ClaimBasedUserIdProvider`](group-08-auth.md#claimbaseduseridprovider) builds the
  connection's identifier with it; [`NotificationHub`](group-10-notifications.md#notificationhub) adds the
  connection to its tenant's group on connect and guards the prefix; and
  [`SignalRPushNotificationSender`](group-10-notifications.md#signalrpushnotificationsender) addresses
  users and broadcasts with it. Pinned by `UserIdProviderTenantTests`, `PushSenderTenantTests`,
  `NotificationHubTenantTests` and `NotificationHubReservedChannelTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Notifications/TenantDelivery/`), and end to end
  with two real SignalR clients by `LiveDeliveryTenantHostTests`
  (`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Startup/TenantDelivery/LiveDeliveryTenantHostTests.cs`).

- **Caveats**: a broadcast from a scope with no resolved tenant goes to every connection, on a
  multi-tenant host too. Channel groups are not qualified: two tenants that use the same channel key share
  the group, so a multi-tenant app puts the tenant in its channel keys and checks it in its
  [`IChannelJoinAuthorizer`](group-07-persistence-ef-core.md#ichanneljoinauthorizer).

---

### GetUserPreferencesHandlerBase<TUser>

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.GetPreferences` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/GetPreferences/GetUserPreferencesHandlerBase.cs` · Level 8 · class (abstract)

- **What it is**: the shared preference-read workflow, and one of the two query handlers among the
  Users bases (the other is `ExportUserDataHandlerBase<TUser, TQuery>`). Load the account through the read repository and project its two preference fields into a
  [`UserPreferencesResponse`](group-08-auth.md#userpreferencesresponse).

- **Depends on**: [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) as its single
  primary-constructor parameter; implements
  [`IQueryHandler<in TQuery, TResult>`](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)
  closed over [`GetUserPreferencesQuery`](#getuserpreferencesquery) and
  `Result<UserPreferencesResponse>`. One constraint: `TUser` is an
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)
  implementing [`IUserPreferences`](group-08-auth.md#iuserpreferences). Also uses
  [`Error`](group-01-result-error-handling.md#error). No logger, and no externals beyond the BCL.

- **Concept introduced: one generic parameter is enough when nothing app-specific rides on the
  request.** This is the contrast case for the command bases above. Because
  [`GetUserPreferencesQuery`](#getuserpreferencesquery) carries no pipeline markers, it could be
  shared outright, so the base is generic in the `User` aggregate **only**. Note also the
  weaker entity constraint: `AuditableBaseEntity<UserIdentifierType>` rather than
  `AuditableAggregateRootEntity<...>`, because a read needs no domain events and no aggregate
  behavior. Constraining to the least the workflow actually uses is the pattern worth copying.

  `[Rubric §6: CQRS & Event-Driven]` assesses read/write separation. The handler takes the **read**
  repository via `GetReadRepository` rather than `GetRepository`, and never calls
  `SaveChangesAsync`. The class remarks state that the read repository is the correct choice for a
  query handler, which never saves.

  `[Rubric §12: Performance & Scalability]` assesses avoidable work. The class remarks call the read
  no-tracking, but the single-argument `GetByIdAsync` this handler calls reads the
  repository's tracked `Table`, because `EFRepository` inherits that member and write handlers load, mutate and
  save through it
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs`),
  so this preference lookup does create a change-tracker entry, discarded with the request scope.
  Mutation handlers such as
  [`ChangePreferencesHandlerBase<TUser, TCommand>`](#changepreferenceshandlerbasetuser-tcommand) use
  `GetRepository` instead, because they save.

  `[Rubric §15: Best Practices & Code Quality]` assesses consistency of error shape. The not-found
  path produces the identical `Error.NotFound.WithSource(HandlerName).WithTarget(typeof(TUser).Name)`
  construction the change-password, change-preferences, delete and export bases use, so those five use
  cases report a missing user the same way.

- **Walkthrough**: one protected member and one method.
  - Primary constructor: `unitOfWork` only.
  - `HandlerName`: the same `GetType().Name` default, so an app subclass named
    `GetUserPreferencesHandler` reports that name as the error `source`.
  - `HandleAsync(GetUserPreferencesQuery, CancellationToken)`: null-guards the query; resolves `GetReadRepository<TUser, UserIdentifierType>()`; loads by
    `query.UserId`; and returns either the stamped `Error.NotFound` failure or a
    success wrapping `new UserPreferencesResponse(user.PreferredCulture, user.PreferredTheme)`. A ternary, not a branch chain: the whole method is a load and a projection.

- **Why it's built this way**: the query and the response are shared types, so the only decision the
  base has to make is which repository is correct for a read, and it uses the read repository.
  Preferences are read at login to reapply a returning user's culture and theme across devices
  ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html),
  [ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)), which is why the read path
  is worth keeping cheap.

- **Where it's used**: subclassed as an empty, name-preserving class in both apps
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/GetPreferences/GetUserPreferencesHandler.cs`, `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/GetPreferences/GetUserPreferencesHandler.cs`).
  Consumed through the closed
  `IQueryHandler<GetUserPreferencesQuery, Result<UserPreferencesResponse>>` interface by
  [`UserAccountAuthControllerBase<TChangePasswordCommand, TChangePreferencesCommand>`](group-12-api-hosting-mapping.md#useraccountauthcontrollerbasetchangepasswordcommand-tchangepreferencescommand).
  Pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/GetUserPreferencesHandlerBaseTests.cs`
  through a test subclass, and by each app's own handler tests.

- **Caveats**: the soft-delete global query filter applies to this read like any other, so a
  soft-deleted account resolves to `null` and returns `NotFound` rather than its stored preferences.
  That behavior comes from the persistence layer, not from anything in this class.

---

### ScheduledJobModelContributor

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Scheduling` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobModelContributor.cs` · Level 10 · class (internal, sealed)

- **What it is**: the model contributor that maps the [`ScheduledJobEntry`](#scheduledjobentry) table
  (the recurring job store) into the EF model, registered by `AddScheduledJobs` (ADR-148). It maps the
  table only when two conditions both hold: `Scheduler:Enabled` is true and the physical source is the
  `Default` one.

- **Depends on**: `IOptions<`[`SchedulerSettings`](#schedulersettings)`>` as its single
  primary-constructor parameter, implementing
  [`IModelContributor`](group-07-persistence-ef-core.md#imodelcontributor). Also uses
  [`ModelContributorPhase`](group-07-persistence-ef-core.md#modelcontributorphase),
  [`PhysicalDataSource`](group-07-persistence-ef-core.md#physicaldatasource),
  [`DataSourceKey`](group-07-persistence-ef-core.md#datasourcekey),
  [`DataSource`](group-07-persistence-ef-core.md#datasource) and
  [`DataSourceEngines`](group-07-persistence-ef-core.md#datasourceengines). Externals:
  `Microsoft.EntityFrameworkCore` and `Microsoft.Extensions.Options`.

- **Concept introduced: an optional framework table is contributed, not hard-coded.**
  `[Rubric §8, Data Architecture]` assesses whether schema follows ownership. The scheduler table is
  host-scoped, so `AppliesTo` admits only the source named `DataSourceKey.DefaultName`:
  the table lives in exactly one database, unlike the outbox, which exists once per physical source. `[Rubric §15, Best Practices & Code Quality]` assesses whether adopting a framework
  feature is additive. The same `AppliesTo` also reads `settings.Value.Enabled`, so a host
  that never opted in keeps the table out of its model, and its
  migrations never see the table.

- **Walkthrough**:
  - `Phase`: `ModelContributorPhase.AfterEntityPasses`.
  - `AppliesTo(PhysicalDataSource)`: `Enabled` AND an ordinal match of the source name
    against `DataSourceKey.DefaultName`.
  - `Configure(ModelBuilder, DataSource)`: `ToTable("ScheduledJobs", "dbo")`;
    `JobName` as the key; `JobName` and `CronExpression` at 128 non-Unicode characters,
    `CronExpression` required, `LastOutcome` at 32 non-Unicode, `LastError` at 2048; and
    one index on `NextRunOn` named `IX_ScheduledJobs_NextRunOn` that carries `LockedUntil` and
    `LockToken` as included columns through the engine's own `IncludeColumns`
    (`DataSourceEngines.For(engine)`).

- **Why it's built this way**: the index is deliberately NOT filtered to unlocked rows. The claim poll
  in [`ScheduledJobRunner`](#scheduledjobrunner) must also find rows whose lease has expired (that is
  how a dead replica's work is reclaimed), and a `LockedUntil IS NULL` filter would hide exactly those;
  including the lease columns instead answers the predicate from the index without a key lookup per
  candidate row. Moving optional framework tables into contributors is the decision in
  [ADR-148](https://ivanball.github.io/docs/adr/148-model-contributors-for-optional-framework-tables.html);
  the scheduler itself is
  [ADR-074](https://ivanball.github.io/docs/adr/074-recurring-job-scheduler.html).

- **Where it's used**: registered by `AddScheduledJobs` with
  `TryAddEnumerable(ServiceDescriptor.Singleton<IModelContributor, ScheduledJobModelContributor>())`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`), beside its sibling
  [`AuditTrailModelContributor`](group-07-persistence-ef-core.md#audittrailmodelcontributor).
  [`DesignTimeDbContextHelper`](group-07-persistence-ef-core.md#designtimedbcontexthelper) adds it
  when the design-time options enable the scheduler
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Design/DesignTimeDbContextHelper.cs`).
  Pinned by `SchedulerModelGateTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Scheduling/SchedulerModelGateTests.cs`)
  and `DependencyInjectionModelContributorTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/DependencyInjectionModelContributorTests.cs`).

---

### ScheduledJobRunner
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Scheduling` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobRunner.cs` · Level 11 · class (sealed, partial, BackgroundService)

- **What it is**: the framework's recurring job scheduler. A `BackgroundService` that runs the host's registered [`IScheduledJob`](group-05-cqrs-pipeline.md#ischeduledjob) implementations on their cron schedules, using a persistent job store ([`ScheduledJobEntry`](#scheduledjobentry)) and the outbox processor's claim-lease idiom so only one replica holds an occurrence at a time. The guarantee is at-least-once, not exactly-once: an unstamped run is re-claimed after its lease (ADR-074).

- **Depends on**: `IServiceScopeFactory`, `ILogger<ScheduledJobRunner>`, `IOptions<SchedulerSettings>` ([`SchedulerSettings`](#schedulersettings)), [`IDataSourceResolver`](group-07-persistence-ef-core.md#idatasourceresolver), and an optional `TimeProvider`. At run time it resolves [`IDbContextFactory`](group-07-persistence-ef-core.md#idbcontextfactory) per cycle and works against [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext); it emits through [`SchedulerMetrics`](#schedulermetrics) and returns its claim results as [`JobClaim`](#jobclaim). Externals: EF Core (`ExecuteUpdateAsync`), `Microsoft.Extensions.Hosting`, and **Cronos**, aliased as `CronSchedule`.

- **Concept introduced, the claim-lease scheduler.** `[Rubric §29, Resilience & Business Continuity]` assesses whether work survives failure: a schedule that lives in a timer dies with the process, so the schedule lives in a table and the loop only reads it. `[Rubric §12, Performance & Scalability]` assesses scale-out: an interval-driven hosted service with no shared lock runs on **every** replica, so scaling a service to three instances silently triples a purge. The fix is the outbox's claim: a single `ExecuteUpdateAsync` that stamps `LockedUntil` and `LockToken` over a `Where` admitting only unleased-or-expired rows, where the count of matched rows IS the race result. Two replicas both issue that update and exactly one matches. `[Rubric §13, Observability & Operability]`: every branch that a human would need to explain later has a `[LoggerMessage]` line, including the ones that do nothing (disabled scheduler, duplicate job name, lease lost, a stamp that needed its retry). `[Rubric §14, Testability]`: the injected `TimeProvider` plus an `internal` `RunCycleAsync` mean a test drives one whole cycle deterministically without waiting on wall-clock timers.

- **Walkthrough**:
  - **State and constants.** `_settings` snapshots `IOptions<SchedulerSettings>.Value` once, and `_timeProvider` falls back to `TimeProvider.System`. The three outcome strings `Succeeded`, `Failed` and `Skipped` are named constants, `MaxErrorLength` is 2048 and matches the `LastError` column width, `StartupDelay` is 15 seconds so the host finishes module registration and migration before the first cycle touches the table, and `MinimumWait` is one second, the floor that stops an overdue row hot-looping the runner. `StampTimeout` is five seconds, the budget for each attempt at recording an outcome after a job has returned, and `StampRetryDelay` is two seconds, the wait before the one retry of a failed stamp: long enough for a connection blip or a failover to clear, short against the lease the row still holds. See `ExecuteClaimedJobAsync` below for both.
  - **`ExecuteAsync`, the loop.** It returns immediately when `Scheduler:Enabled` is false, after one log line, so a disabled scheduler is visible in the logs of a host that expected it without costing a line per cycle. Then the startup delay, then forever: run a cycle, and swallow exceptions in two distinct ways. `OperationCanceledException` during shutdown breaks the loop; any other exception is logged and the loop waits out the interval, because one bad cycle (an unreachable database, a model mismatch) must not take the scheduler down for the life of the process.
  - **The smart wait.** `ComputeWaitTime` is a pure static function: the polling interval when nothing is registered, otherwise the time until the earliest upcoming occurrence, floored at `MinimumWait` and capped at the configured interval. This is the same "sleep until there is something to do" shape [`OutboxProcessor`](group-04-events-outbox.md#outboxprocessor) uses, and it is what lets the runner start an occurrence that falls due before the next poll on time. An idle scheduler, with nothing due inside the interval, still polls once per interval.
  - **`RunCycleAsync`.** One DI scope per cycle. It resolves the registered jobs, returns early when there are none, takes the context for the `Default` logical source on the configured engine through [`IDataSourceResolver`](group-07-persistence-ef-core.md#idatasourceresolver), reconciles registrations, runs due jobs, and finally reads back the earliest `NextRunOn` across the registered names which becomes the next wait.
  - **`ResolveRegisteredJobs`** groups `GetServices<IScheduledJob>()` by `Name` (ordinal) and keeps the first of each group, logging a collision rather than throwing. Two jobs sharing a name would share one schedule row, and the design choice is that one mis-registered module must not stop every other job.
  - **`SyncRegistrationsAsync`** reconciles the table against the registered jobs. It reads the stored expressions once, and for each job compares the resolved expression against the stored one: **unchanged means leave the row alone**, with the comment naming the bug that would otherwise appear, recomputing `NextRunOn` every cycle would push every schedule forward forever and nothing would ever fire. A changed expression goes through the set-based `UpdateScheduleAsync` so a row another replica is currently executing is not disturbed by the change tracker; a new job is inserted. An unparsable expression parks the row at `DateTime.MaxValue` and records `Skipped` instead of throwing, whether the row is inserted or updated.
  - **`ResolveCronExpression`** is the configuration override point: `Scheduler:Jobs:{Name}:Cron` when present and non-blank, otherwise the job's compiled-in default. `TryGetNextOccurrence` wraps Cronos and catches exactly `CronFormatException` and `ArgumentException`, converting a malformed expression into a parked row plus an error message rather than a crashed runner.
  - **`RunDueJobsAsync`** claims and runs one row at a time, tracking an `attempted` set so each name is tried at most once per cycle. A [`JobClaim`](#jobclaim) with a null `LockToken` means another replica won that row, so it is skipped rather than retried. A won claim runs through `ExecuteClaimedJobGuardedAsync`, so a failure around one job (the job's own exception is already caught inside) costs only that job: a shutdown cancellation is rethrown, anything else is logged at `Error` through `LogJobCycleStepFailed` and the cycle moves on to the next due job. That job's row keeps its lease and is re-claimed once the lease runs out, the at-least-once behavior ADR-074 records.
  - **`TryClaimNextDueAsync`** reads the earliest due, unleased row, mints a `Guid` token and a lease of `Scheduler:LeaseSeconds` from now, then issues the conditional claim update described above.
  - **`ExecuteClaimedJobAsync`** records the lag (floored at zero so a clock adjustment cannot publish a negative duration), starts the lease renewal for the run, invokes the job on a token linked to the stopping token, and stops and awaits the renewal before the stamp reuses the cycle context, so the two never overlap. A run cancelled because the renewal found the lease lost is swallowed and nothing is stamped or counted, since the occurrence belongs to the replica that took the row. Otherwise it records duration and the outcome-tagged counter, then computes the next occurrence **from the instant execution finished, not from the occurrence that just ran**. That is the missed-run policy: a host down for a day runs each job once on startup and returns to cadence instead of replaying a backlog. The final stamp is guarded by the claim token: a replica whose row was re-claimed by another replica mid-execution matches nothing, logs `LogLeaseLost` and drops its stale outcome rather than overwriting the current holder's record.
  - **The outcome stamp, retried once.** `StampWithRetryAsync` runs the stamp through `TryStampAsync`, which gives each attempt its own `CancellationTokenSource(StampTimeout, _timeProvider)` rather than the host stopping token, the same way the outbox processor bounds its shutdown stamps (`OutboxProcessor.ShutdownStampTimeout`, named in the doc on `StampTimeout`). That doc explains why: a completed occurrence must always advance its schedule and release its lease, or a graceful stop landing between the job and the stamp would leave the row leased and re-run work that already finished once the lease expires. A failed attempt is returned rather than thrown; the first failure is logged at `Warning` (`LogStampRetrying`), the runner waits `StampRetryDelay` on a wait that does honor shutdown, and tries once more. A second failure, or a stop during the wait, is logged at `Error` (`LogStampFailed`) and swallowed, returning null so `ExecuteClaimedJobAsync` simply returns; the row then stays leased and the job runs again once the lease expires, at-least-once per ADR-074. Building every timer from the injected `TimeProvider` keeps both budgets testable on a fake clock.
  - **`RenewLeaseWhileRunningAsync`** keeps the claim alive while the job runs: every half lease it pushes `LockedUntil` out by a full lease, guarded by the claim token. A renewal that matches no row means another replica owns the row, so it logs `LogLeaseLostWhileRunning` and cancels the job; a failed renewal is logged and retried after a quarter of that interval, well before the lease runs out. A replica that dies stops renewing and its lease expires.
  - **`InvokeJobAsync`** resolves the job in a **fresh** DI scope, exactly like a request, so a job body gets scoped services (a unit of work, repositories, handlers) and the long-lived runner never captures a scoped dependency. A missing job returns `Skipped` with a message; a cancellation (host shutdown or a lost lease, since the token is linked to both) is rethrown, so on shutdown the row stays leased and the occurrence is retried when the lease expires rather than being recorded as a failure it never was; any other exception is logged and recorded as `Failed` with the message from [`ExceptionChain`](#exceptionchain)`.Describe`, so the schedule still advances and a permanently failing job cannot hot-loop. The two shutdown paths are deliberately different: a job interrupted mid-run is retried, while a job that ran to completion gets its stamp under `StampTimeout` regardless of the stopping token.
  - **Log levels are a cost decision.** The per-occurrence start and completion lines are `Debug` with the reason stated inline (a busy schedule would otherwise double this runner's steady-state log volume, `[Rubric §31, Cost/FinOps]`), while every failure line stays `Error` or `Warning`.

- **Why it's built this way**: [ADR-074](https://ivanball.github.io/docs/adr/074-recurring-job-scheduler.html) records the decision to extend the durable polling loop already in production instead of adopting Hangfire or Quartz.NET, on the grounds that the missing piece was a cron expression, not a product, and that every extracted service host ([ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)) would otherwise have to reason about a new dependency. Cron parsing is the one thing bought rather than built (Cronos, MIT, zero-dependency).

- **Where it's used**: registered by `AddScheduledJobs` through `TryAddEnumerable(ServiceDescriptor.Singleton<IHostedService, ScheduledJobRunner>())` (`MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`), deliberately not a plain `Add`, which appends a descriptor per call so two modules calling it would run two runners racing for the same rows. The framework's own scheduled job is [`AuditTrailCleanupJob`](group-07-persistence-ef-core.md#audittrailcleanupjob), registered by `AddAuditTrail`. `ScheduledJobRunnerTests` (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Scheduling/ScheduledJobRunnerTests.cs`) drives whole cycles through the internal entry point via a shared `SchedulerTestHarness` (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Scheduling/SchedulerTestHarness.cs`), `ScheduledJobRunnerStampRetryTests` (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Scheduling/ScheduledJobRunnerStampRetryTests.cs`) covers the stamp retry, `ScheduledJobRunnerLeaseRenewalTests` (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Scheduling/ScheduledJobRunnerLeaseRenewalTests.cs`) covers the lease renewal, and `SchedulerModelGateTests` (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Scheduling/SchedulerModelGateTests.cs`) pins the model gate.

- **Caveats / not-in-source**: which hosts call `AddScheduledJobs` and set `Scheduler:Enabled` is decided in the downstream apps. In ADC the Conference, Engagement and Identity service hosts call it (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`, `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`, `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`) and each sets `Scheduler:Enabled` to true in its own `appsettings.json` (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json`, `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/appsettings.json`, `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json`); the Notification service host does not call it. The ADC production Bicep sets no `Scheduler__Enabled`; for the scheduler it sets only `Scheduler__PollingIntervalSeconds` to 300 on the identity, conference and engagement apps (`MMCA.ADC/infra/main.bicep`). An out-of-band override outside the Bicep is Not determinable from source.

---

### NotificationCleanupService

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Notifications` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationCleanupService.cs` · Level 13 · class (internal, sealed, partial, PeriodicBackgroundService)

- **What it is**: the retention sweep for notifications. On each interval it soft-deletes every inbox
  row ([`UserNotification`](group-10-notifications.md#usernotification)) created before
  `NotificationSettings.RetentionDays` ago, then every sent notification
  ([`PushNotification`](group-10-notifications.md#pushnotification)) created before that cutoff that
  no live inbox row still points at.

- **Depends on**: five primary-constructor parameters, `IServiceScopeFactory`,
  `ILogger<NotificationCleanupService>`, `IOptions<`[`NotificationSettings`](group-10-notifications.md#notificationsettings)`>`,
  `TimeProvider` and an optional [`IDistributedLock`](group-05-cqrs-pipeline.md#idistributedlock)
  (`cycleLock`, default `null`), and derives from
  [`PeriodicBackgroundService`](#periodicbackgroundservice). Per sweep it resolves
  [`IEntityDataSourceRegistry`](group-07-persistence-ef-core.md#ientitydatasourceregistry) from a fresh
  scope, expands the source through
  [`TenantDataSourceTargets`](group-07-persistence-ef-core.md#tenantdatasourcetargets), and then resolves
  [`IDbContextFactory`](group-07-persistence-ef-core.md#idbcontextfactory) from one new scope per
  [`TenantDataSourceTarget`](group-07-persistence-ef-core.md#tenantdatasourcetarget). Externals: EF Core (`ExecuteUpdateAsync`), `Microsoft.Extensions.*` and
  `System.Linq.Expressions`.

- **Concept introduced: retention by soft delete, batched.** `[Rubric §8, Data Architecture]` assesses
  whether data has a lifecycle. The sibling sweeps (outbox, internal commands, refresh sessions, audit
  trail) hard-delete framework bookkeeping rows, but both notification tables are auditable aggregates,
  so this sweep sets `IsDeleted` and `DeletedOn` instead: the rows leave every inbox, unread count and
  history read without being erased from audit and erasure accounting.
  `[Rubric §12, Performance & Scalability]` assesses whether background work stays bounded.
  `SoftDeleteAsync` reads at most `BatchSize` (1000) ids in key order and retires them by id in
  one `ExecuteUpdateAsync`, looping until a short batch, so a first sweep over a long-neglected table is
  many short statements rather than one long one. The inbox rows go first, so a
  notification is retired only once nothing visible refers to it. The same section covers
  the replicas: the purge is idempotent, so with a lock the replicas share it runs on one replica per interval rather than
  once per replica. `AddInfrastructure` always registers a lock, but without Redis it is process-local and every replica sweeps.
  `[Rubric §29, Resilience and Business Continuity]` assesses whether one failure stays contained: each
  database is swept inside its own `try`, so one that cannot be reached is logged and the others are
  still swept.
  `[Rubric §13, Observability & Operability]`: the purge counts are logged for every database swept, zero
  included and with the database named, because the line is the operator's evidence that retention runs.

- **Walkthrough**:
  - `BatchSize`, `_settings` and `_timeProvider` (captured separately because
    the base constructor already receives the parameter, CS9107).
  - `CycleLock`: returns the injected `cycleLock`, so the base's one-replica-per-interval guard
    is on when DI supplies the Redis lock and off (every replica sweeps) with the process-local one or none.
  - `Interval`: `CleanupIntervalHours` from settings; `StartupDelay`: one full
    interval, so the first sweep never competes with startup or migration work.
  - `IsEnabled`: false, with an Information line, when `RetentionEnabled` is off. A second
    check behind the registration gate, so a host that registers the service by hand stays honest.
  - `ExecuteCycleAsync` runs `PurgeAsync`; `LogCycleFailure` logs at `Error`.
  - `PurgeAsync` (internal for tests): computes the cutoff, then calls `PurgeTargetAsync` for each target.
    A shutdown cancellation propagates; any other failure is logged at `Error` with the database's name
    (`LogSourcePurgeError`) and the loop goes on to the next target.
  - `GetTargets` (private): resolves the `UserNotification` source key from the registry and returns
    `TenantDataSourceTargets.ExpandHome` over it: the shared database first, then each tenant that keeps
    its own copy of that source. An unknown key logs a Warning and returns no target.
  - `PurgeTargetAsync` (private): opens a scope with `CreateTenantScope`, which sets the tenant before the
    context is asked for, and returns with a Warning when either entity is missing from that context's
    model; otherwise it calls `RetireAsync` and logs the counts.
  - `RetireAsync` (internal static): inbox rows older than the cutoff, then
    notifications older than the cutoff with no live inbox row
    (`!liveInbox.Any(u => u.PushNotificationId == p.Id)`).
  - `SoftDeleteAsync<TEntity>` (private): constrained to `AuditableBaseEntity<int>`; observes cancellation between batches; the soft-delete query filter keeps
    already-retired rows out of every batch.

- **Why it's built this way**: both tables live in the `Notification` logical database, so one sweep
  resolves one physical source through the entity registry and visits the shared database and each
  tenant's own copy of it, the same way the refresh-session sweep
  does ([ADR-073](https://ivanball.github.io/docs/adr/073-multi-tenancy-model.html)). Deriving from `PeriodicBackgroundService` keeps the loop, the delay, the failure
  handling and the replica guard in one shared base, leaving this class only the sweep and the choice
  to opt into the lock.

- **Where it's used**: registered by `AddNotificationInfrastructure` with `AddHostedService` unless
  `Notifications:RetentionEnabled` is false, and the setting defaults to true
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/NotificationSettings.cs`). Pinned by `NotificationCleanupServiceTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Notifications/NotificationCleanupServiceTests.cs`),
  which drive `PurgeAsync` and `RetireAsync` directly and check the registration, and by
  `TenantOwnedDatabaseSweepTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Tenancy/TenantOwnedDatabaseSweepTests.cs`),
  which runs one sweep over a shared and a tenant-owned database.

- **Caveats**: the default values of `RetentionDays` and `CleanupIntervalHours` live on
  `NotificationSettings`, not here; read them there. A host whose entity registry does not know
  `UserNotification` gets one Warning per sweep; one whose context model misses either notification table
  gets a Warning per database swept. Nothing is retired in either case.

---

### RedisOutageGuard

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Redis` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Redis/RedisOutageGuard.cs` · Level 1 · class (internal sealed)

- **What it is**: the wrapper the two-level cache and the distributed lock send their Redis commands through. During an outage it fails a command at once instead of letting every command wait out the client timeout again.
- **Depends on**: [`RedisOutageCircuit`](group-12-api-hosting-mapping.md#redisoutagecircuit), taken per connection with `RedisOutageCircuit.For(connection)`; `IConnectionMultiplexer` and an optional `TimeProvider` (the system clock when omitted). Externals: `StackExchange.Redis`.
- **Concept introduced, a circuit that needs two signals.** `[Rubric §29, Resilience & Business Continuity]` assesses whether a dependency outage degrades the system without producing wrong answers. An open circuit alone is only a suspicion, left by one slow command, and these callers have more to lose than time: a deleted-user, ended-view or lockout marker that is not read counts as absent, and a revocation that is not written is lost. So a command is held back only while the circuit is open AND the client reports that it is not connected. As soon as the connection is back, every command is sent again. [`RedisCounterStore`](group-09-caching.md#rediscounterstore) uses the same circuit object, so a fault met by the counters, the cache or the lock spares the others. `[Rubric §12, Performance & Scalability]`: an outage costs one client timeout per open window (10 seconds, `RedisOutageCircuit.OpenDuration`), not one per command.
- **Walkthrough**
  - `Database`: `connection.GetDatabase()`, the database the guarded commands run on.
  - `MaySend()`: true while the client is connected or the circuit is closed. While the client is disconnected, the first caller to ask after the open window is the one that probes, so it is asked only by a caller that goes on to send.
  - `SendAsync(command, cancellationToken)`: checks the token first, so a caller that already gave up never takes the probe, then sends when `MaySend()` allows it. A held-back command throws `RedisConnectionException`, the exception an unreachable server raises, so a caller degrades the same way whether the command was tried or not.
  - `SendAlwaysAsync(command)`: sends whatever the circuit says and reports the outcome. An answer closes the circuit, and an error reply (`RedisServerException`) counts as an answer; a `RedisConnectionException` or a `TimeoutException` opens it; any other failure, such as an entry over the read limit or a cancelled caller, says nothing about Redis and leaves it alone.
- **Why it's built this way**: the trade-off is recorded in [ADR-026](https://ivanball.github.io/docs/adr/026-caching-strategy.html). A network path that hangs while the client still reports a connection costs each command the client timeout until the client notices, which was accepted over skipping a security marker.
- **Where it's used**: [`OutageAwareDistributedCache`](#outageawaredistributedcache) for the shared level of the cache, [`CachePrefixGenerations`](group-09-caching.md#cacheprefixgenerations) for the prefix-invalidation tokens (built by [`HybridCacheService`](group-09-caching.md#hybridcacheservice)), and [`RedisDistributedLock`](#redisdistributedlock) for both acquire and release. Pinned by `RedisOutageReadTests`, `RedisOutageWriteTests` and `RedisOutageRecoveryTests` (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Caching/RedisOutage/`), which compose the services through `AddCaching` and `AddCommonHybridCache` over a mocked connection.

---

### OutageAwareDistributedCache

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Redis` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Redis/OutageAwareDistributedCache.cs` · Level 2 · class (internal)

- **What it is**: the `IDistributedCache` behind the two-level cache of a host with Redis. It is the registered distributed cache with each asynchronous command sent through the connection's [`RedisOutageGuard`](#redisoutageguard).
- **Depends on**: `IDistributedCache` (the wrapped store) and [`RedisOutageGuard`](#redisoutageguard) as its two primary-constructor parameters, and its private nested [`Buffered`](#buffered) for a store that also exchanges buffers. Externals: `Microsoft.Extensions.Caching.Distributed`.
- **Concept introduced, guarding below the library.** `[Rubric §2, Design Patterns]` assesses whether a pattern is used where it earns its place. This is a decorator, and its position is the point: `HybridCache` catches a failing distributed cache itself, so nothing above it can tell an outage from a miss. The guard therefore sits under the library. `[Rubric §29, Resilience & Business Continuity]`: a read that is held back is answered as a miss, which is what the library makes of a failing read anyway, without one error entry per read. A write or a removal that is held back throws, as it does when the server is unreachable, so a lost removal is never reported as done.
- **Walkthrough**
  - `ServiceKey` (`"MMCA.Common.HybridCache.L2"`): the key the cache is registered under and that `HybridCacheOptions.DistributedCacheServiceKey` points at.
  - `LibraryKeyPrefix` (`"__MSFT_HCT__"`): the library's own bookkeeping keys. The library reads "everything was invalidated at" once, when the cache is first used, and takes a failed read as "now", which would disable every older entry for the life of the process, deleted-user markers included. These reads are therefore always sent.
  - `Wrap(inner, guard)`: returns a [`Buffered`](#buffered) when the store implements `IBufferDistributedCache`, and the plain wrapper otherwise.
  - `GetAsync` and `RefreshAsync`: `MayRead` checks cancellation first and then lets a bookkeeping key through or asks `guard.MaySend()`. An allowed read goes out through `SendAlwaysAsync`, so its outcome still moves the circuit; a held-back one returns null (`RefreshAsync` does nothing).
  - `SetAsync` and `RemoveAsync`: `guard.SendAsync`, which throws when the command is held back.
  - `Get`, `Set`, `Refresh` and `Remove`: straight pass-throughs, because the library calls the asynchronous members only.
- **Why it's built this way**: the wrapper is registered as a **keyed** service, so every other consumer of `IDistributedCache` keeps the store as the host registered it. The decision is in [ADR-026](https://ivanball.github.io/docs/adr/026-caching-strategy.html).
- **Where it's used**: registered by `AddCommonHybridCache` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`), which wraps the registered cache when an `IConnectionMultiplexer` is present and otherwise hands the registered cache back unwrapped. Pinned by `RedisOutageReadTests`, `RedisOutageWriteTests` and `RedisOutageRecoveryTests` (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Caching/RedisOutage/`).

---

### Buffered

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Redis` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Redis/OutageAwareDistributedCache.cs` · Level 2 · class (private sealed, nested in OutageAwareDistributedCache)

- **What it is**: the same guard over a distributed cache that also implements `IBufferDistributedCache`, so wrapping the store does not hide its buffer interface.
- **Depends on**: [`OutageAwareDistributedCache`](#outageawaredistributedcache) as its base, [`RedisOutageGuard`](#redisoutageguard), and `IBufferDistributedCache` from `Microsoft.Extensions.Caching.Distributed`.
- **Concept**: `[Rubric §12, Performance & Scalability]` assesses avoidable work on a hot path. A decorator that exposed only `IDistributedCache` would silently turn the buffer path off; the class doc gives the cost, one extra copy per call in the library.
- **Walkthrough**
  - `TryGetAsync`: the same rule as `GetAsync` on the base. A held-back read returns `false` and leaves the destination buffer untouched.
  - `SetAsync` over a `ReadOnlySequence<byte>`: goes through `guard.SendAsync`, so a held-back write throws.
  - `TryGet` and the synchronous `Set`: pass-throughs, like the base's synchronous members.
- **Where it's used**: created only by `OutageAwareDistributedCache.Wrap`. Pinned by the `BufferedStore` cases of `RedisOutageReadTests` and `RedisOutageWriteTests`.

---

### IBrokerMessageConsumer

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Consumers` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/IBrokerMessageConsumer.cs` · Level 2 · interface (internal)

- **What it is**: the non-generic entry point the receive pipeline dispatches a deserialized event through. Its one member, `ConsumeAsync(IIntegrationEvent, IReadOnlyDictionary<string, string> headers, CancellationToken)`, lets [`BrokerReceivePipeline`](#brokerreceivepipeline) call the closed consumer for a subscription's runtime type without reflection per message.
- **Depends on**: [`IIntegrationEvent`](group-04-events-outbox.md#iintegrationevent) and the BCL only. The headers arrive as a plain string dictionary, so nothing broker-specific crosses this boundary.
- **Concept introduced, a typed consumer behind a non-generic door.** `[Rubric §10, Messaging & Integration Architecture]` assesses whether the consume path is independent of the transport. The pipeline only learns the event's CLR type at run time (from the event-name header), so it cannot call a generic `ConsumeAsync<TEvent>` directly. Both consumers implement this interface **explicitly** and forward to their own typed method with one cast, so the typed API stays the public face and the pipeline resolves the consumer once per attempt as `(IBrokerMessageConsumer)scope.ServiceProvider.GetRequiredService(consumerType)` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`).
- **Walkthrough**
  - `ConsumeAsync(integrationEvent, headers, cancellationToken)`: the task completes when every handler has run and faults when one failed; that fault is what drives the pipeline's retry.
- **Where it's used**: implemented by [`IntegrationEventConsumer<TEvent>`](group-04-events-outbox.md#integrationeventconsumertevent) (explicit forward) and [`UpcastingIntegrationEventConsumer<TEvent>`](#upcastingintegrationeventconsumertevent) (explicit forward); called by [`BrokerReceivePipeline`](#brokerreceivepipeline).

---

### EventUpcasterStartupValidator

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Consumers` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/EventUpcasterStartupValidator.cs` · Level 3 · class (internal sealed)

- **What it is**: a small `IHostedService` whose entire job is to resolve [`IEventUpcasterRegistry`](group-05-cqrs-pipeline.md#ieventupcasterregistry) at host start, so a bad upcaster registration graph fails the host instead of dead-lettering the first retired-contract message hours later.
- **Depends on**: [`IEventUpcasterRegistry`](group-05-cqrs-pipeline.md#ieventupcasterregistry) as its single primary-constructor parameter, `Microsoft.Extensions.Hosting.IHostedService`, and [`IIntegrationEvent`](group-04-events-outbox.md#iintegrationevent) as the type it probes with.
- **Concept introduced, validation by construction, forced by resolution.** `[Rubric §15, Best Practices and Code Quality]` assesses whether invariants are checked at the earliest possible moment, and `[Rubric §13, Observability and Operability]` assesses whether a misconfiguration is discoverable. The validation itself does not live here: [`EventUpcasterRegistry`](group-03-querying-specifications.md#eventupcasterregistry) validates its whole registration graph in its constructor, rejecting a duplicate source, a type mapped onto itself, and a cycle, with a message naming the offenders. Since DI is lazy, that constructor might not run until the first broker message arrives. This class exists purely to make it run at start. That is the fail-fast configuration posture of [ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html) applied to a graph that options validation cannot express.
- **Walkthrough**
  - `StartAsync` discards the result of `upcasters.ResolveTerminalType(typeof(IIntegrationEvent))` and returns a completed task. The comment explains why the call exists at all: the real work happened in the injected registry's constructor, and reading one member is what makes the dependency impossible to elide.
  - `StopAsync` is a completed task. There is nothing to unwind.
- **Why it's built this way**: the registration is the other half of the design, and its comment is explicit (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`): `TryAddEnumerable(ServiceDescriptor.Singleton<IHostedService, EventUpcasterStartupValidator>())` (the registration `AddHostedService` also performs), because two modules calling `AddInfrastructure` must not run the same validation twice. `TryAddEnumerable` de-duplicates on the implementation type. The class doc adds the cost note: a host with no upcasters resolves an empty registry, and the whole mechanism costs one no-op call at start ([ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html)).
- **Where it's used**: registered once inside `AddInfrastructure` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), so every host that calls it gets the check. Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Consumers/EventUpcasterStartupValidatorTests.cs`.

---

### UpcastDispatch

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Consumers` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/UpcastDispatch.cs` · Level 3 · class (internal static)

- **What it is**: the dispatch cache behind [`UpcastingIntegrationEventConsumer<TEvent>`](#upcastingintegrationeventconsumertevent). Per terminal event type it memoizes the closed [`IIntegrationEventHandler<in TIntegrationEvent>`](group-04-events-outbox.md#iintegrationeventhandlerin-tintegrationevent) interface and a compiled invoker for its `HandleAsync`.
- **Depends on**: [`IIntegrationEventHandler<in TIntegrationEvent>`](group-04-events-outbox.md#iintegrationeventhandlerin-tintegrationevent); externals `System.Collections.Concurrent` and `System.Linq.Expressions`.
- **Concept**: the compiled-invoker technique [`DomainEventDispatcher`](group-03-querying-specifications.md#domaineventdispatcher) uses for the in-process path, applied to the broker path. `[Rubric §12, Performance & Scalability]` assesses whether per-message cost stays flat. The terminal type is only known at run time, because it depends on which upcasters the host registered, so handler resolution is non-generic; compiling an expression once per type keeps reflection off the per-message path. The class is non-generic **on purpose**, so every closed consumer type shares one cache instead of each `UpcastingIntegrationEventConsumer<TEvent>` closure holding its own. `[Rubric §10, Messaging & Integration Architecture]` applies too: the class sits on the consume path of a retired contract.
- **Walkthrough**
  - `Cache`: a `ConcurrentDictionary<Type, (Type ClosedHandlerType, Func<object, object, CancellationToken, Task> Invoker)>`.
  - `For(Type terminalType)`: `GetOrAdd` with a `static` factory that closes `IIntegrationEventHandler<>` over the type and calls `BuildInvoker`.
  - `BuildInvoker(Type eventType)`: looks up `HandleAsync` on the closed interface, throwing `InvalidOperationException` if it is missing, then builds `(object handler, object integrationEvent, CancellationToken ct) => ((IIntegrationEventHandler<T>)handler).HandleAsync((T)integrationEvent, ct)` as an expression tree and compiles it.
- **Why it's built this way**: a static field on the generic consumer would be one field per closed type; a separate non-generic class is what lets the cache be shared across every closed consumer type, as the class doc states.
- **Where it's used**: one call, `UpcastDispatch.For(terminalType)` in `UpcastingIntegrationEventConsumer<TEvent>.ConsumeAsync` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/UpcastingIntegrationEventConsumer.cs`).

---

### DeleteUserPushInstallationsInternalCommand

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.DeleteUser` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserPushInstallationsInternalCommand.cs` · Level 4 · record (public sealed)

- **What it is**: the durable instruction to delete every native-push installation an erased account owns, so a device still signed in elsewhere stops receiving pushes addressed to it. Its whole payload is `UserId`.
- **Depends on**: [`IInternalCommand`](#iinternalcommand) as its contract and [`InternalCommandNameAttribute`](#internalcommandnameattribute), which pins the stable queue name `"MMCA.Users.DeletePushInstallations.v1"`; `[AuthorizationNotRequired(...)]`, whose reason is that the command is scheduled only inside an account erasure, which its own command authorizes, and the cleanup must run even when the erased user was the caller; the `UserIdentifierType` alias.
- **Concept**: the internal command introduced at [`IInternalCommand`](#iinternalcommand) ([ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html)), used here for the part of an erasure that lives outside the database. `[Rubric §30, Compliance, Privacy & Data Governance]` assesses whether erasure reaches every copy of personal data. A push installation is held by the push provider ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)), outside the unit of work, so it cannot be anonymized in the same save; scheduling this command inside the erasure's transaction (the ADC and Store delete commands are both `ITransactional`) makes the instruction commit with the anonymized account or roll back with it, and the processor retries a failed run with backoff, up to `InternalCommands:MaxAttempts` attempts (default 5), then dead-letters the row.
- **Walkthrough**: a positional record with one property; the remarks note that the user id alone round-trips through JSON, as the queue requires.
- **Where it's used**: scheduled by [`DeleteUserHandlerBase<TUser, TCommand>`](#deleteuserhandlerbasetuser-tcommand) on every erasure, through its required [`IInternalCommandScheduler`](#iinternalcommandscheduler) (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`); run by [`DeleteUserPushInstallationsInternalCommandHandler`](#deleteuserpushinstallationsinternalcommandhandler).

---

### UserEmailResources

> MMCA.Common.Application · `MMCA.Common.Application.Users.Emails` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/Emails/UserEmailResources.cs` · Level 4 · class (internal static)

- **What it is**: the localization helper behind the default account emails (forgot-password, email-confirmation and sign-in link). It looks up subject and body text from a `.resx` set by key, formats the one/other plural form of the code- or link-lifetime sentence, and can run the composition of an email under the recipient's stored culture.
- **Depends on**: `System.Resources.ResourceManager` bound to the class's own resource set, [`IUserPreferences`](group-08-auth.md#iuserpreferences)`.PreferredCulture` to read the recipient's stored language, and [`SupportedCultures`](group-12-api-hosting-mapping.md#supportedcultures)`.ResolveClosest` to map it to the nearest supported culture.
- **Concept introduced, the email is written in the recipient's language, not the requester's.** Text that leaves the request (an email sent to someone else's address) should honor that person's locale. `InRecipientCulture<T>(recipient, compose)` saves `CultureInfo.CurrentUICulture`, switches it to the recipient's resolved preference when `recipient` is an `IUserPreferences` with a non-blank `PreferredCulture`, runs `compose`, and restores the previous culture in a `finally`. Without a stored preference the culture already in force stays. Because it sets the current UI culture, both the default `.resx` text and any app override that reads the current UI culture speak the recipient's language.
- **Walkthrough**
  - `InRecipientCulture<T>(object recipient, Func<T> compose)`: the culture scope described above.
  - `Get(key)`: `ResourceManager.GetString` in the current UI culture, falling back to the neutral English text when a translation is missing, and throwing `InvalidOperationException` naming the key when the key itself is absent.
  - `Plural(key, count, params args)`: picks `{key}.One` when `count == 1` and `{key}.Other` otherwise, then formats with the invariant culture. It applies the same one/other split `StringLocalizerPluralExtensions` applies to the UI resources ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)).
- **Why it's built this way**: the account email handlers are framework base classes, so their default copy has to be translatable without each app shipping its own resources; keeping the helper `internal static` keeps the key vocabulary private to the three handler bases while apps override `ComposeSubject` and the body builders when they want their own text.
- **Where it's used**: `ForgotPasswordHandlerBase` (see [ADR-091](https://ivanball.github.io/docs/adr/091-cache-backed-password-reset.html)), `SendEmailConfirmationHandlerBase` and `SendSignInLinkHandlerBase`, all three under `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases`.
- **Caveats**: the framework ships two resource files, `UserEmailResources.resx` (the neutral English text) and `UserEmailResources.es.resx`, with the same keys. They cover the framework's default cultures, `en-US` and `es`; a host that adds another culture through `Localization:SupportedCultures` gets the English text for it unless it overrides the composition hooks.

---

### DeleteUserPushInstallationsInternalCommandHandler

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.DeleteUser` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserPushInstallationsInternalCommandHandler.cs` · Level 5 · class (internal sealed partial)

- **What it is**: the handler that runs [`DeleteUserPushInstallationsInternalCommand`](#deleteuserpushinstallationsinternalcommand) by deleting the erased account's installations through the host's [`IPushDeviceRegistrar`](group-07-persistence-ef-core.md#ipushdeviceregistrar).
- **Depends on**: [`IPushDeviceRegistrar`](group-07-persistence-ef-core.md#ipushdeviceregistrar) and `ILogger<T>` as primary-constructor parameters; implements [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult) over [`Result`](group-01-result-error-handling.md#result).
- **Concept**: at-least-once execution demands idempotency. The remarks spell out the contract: installations already deleted are simply no longer found, so a rerun is harmless; a failure is returned unchanged so the row stays on the processor's backoff, because a push provider outage is exactly what the durable queue exists to survive.
- **Walkthrough**
  - `HandleAsync(command, cancellationToken)`: guards the command, calls `registrar.DeleteAllForUserAsync(command.UserId, ...)`, logs one line per outcome, and returns the registrar's result as-is.
  - `LogInstallationsDeleted` at Information and `LogInstallationsDeleteFailed` at Warning, source-generated `[LoggerMessage]` methods (hence `partial`), each carrying the user id only.
- **Where it's used**: registered by `AddApplication()` with `TryAddScoped` (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`), so a host needs no registration of its own; the internal-command processor resolves it like any other command handler, so the decorator pipeline applies. Covered by `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/UseCases/DeleteUser/DeleteUserPushInstallationsInternalCommandHandlerTests.cs`.
- **Caveats / not-in-source**: the command runs on the host that wrote the row. On a host with no push adapter the registrar is the inert [`NullPushDeviceRegistrar`](#nullpushdeviceregistrar) and the command completes having deleted nothing, so the host that schedules it must be the one that registers the adapter.

---

### DeleteUserHandlerBase<TUser, TCommand>

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.DeleteUser` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs` · Level 8 · class (abstract)

- **What it is**: the shared account-erasure workflow: authorize owner-or-privileged-role, soft-delete
  the account, run the app's tail hook, irreversibly anonymize the personal data in place, revoke and
  anonymize the account's refresh-session rows, blank its email on the support access log, schedule
  the deletion of its native-push installations, save, write the shared soft-deleted marker that
  revokes the account's already-issued access tokens, then drain a post-save queue. It exposes one abstract member, one virtual hook and an overridable `HandlerName`.

- **Depends on**: six required parameters and one optional one:
  [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork), an
  [`ISoftDeletedUserMarkerWriter`](group-08-auth.md#isoftdeletedusermarkerwriter), an `ILogger`, an
  [`IRefreshSessionStore`](group-08-auth.md#irefreshsessionstore), an
  [`IViewAsGrantStore`](group-08-auth.md#iviewasgrantstore) and an
  [`IInternalCommandScheduler`](#iinternalcommandscheduler), then a `TimeProvider` that defaults to
  null (the system clock). The three erasure-step dependencies are required on purpose: the session
  and grant stores are registered by `AddInfrastructure` on every host and are inert when their
  feature is off, and the parameter doc gives the reason: "a subclass cannot skip it by forgetting to
  forward the store". Implements
  [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  over [`Result`](group-01-result-error-handling.md#result). The session helper is the shared
  [`RefreshSessionRevocation`](group-08-auth.md#refreshsessionrevocation). Constraints: `TUser` is an
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  implementing [`IErasableUser`](group-08-auth.md#ierasableuser), and `TCommand` is an
  [`IUserOwnedRequest`](#iuserownedrequest), not an
  [`IUserScopedCommand<out TRequest>`](#iuserscopedcommandout-trequest): this workflow needs the
  *caller* as well as the target, and carries no request payload. It also uses
  [`UserOwnershipRule`](#userownershiprule), [`Error`](group-01-result-error-handling.md#error) and
  [`DeleteUserPushInstallationsInternalCommand`](#deleteuserpushinstallationsinternalcommand), and logs
  through two private source-generated `[LoggerMessage]` methods, `UserErased` at Information and `SoftDeletedMarkerFailed` at Warning, hence the `partial` declaration. Externals: `Microsoft.Extensions.Logging`.

- **Concept introduced: anonymize-in-place erasure, and why the row survives.** Soft-delete
  (`IsDeleted = true`) hides a row but keeps its personal data, so it does not by itself satisfy a
  GDPR/CCPA erasure request; hard-deleting the row would break cross-context scalar references and
  destroy the audit trail. The framework's answer is the pair
  [`IAnonymizable`](group-02-domain-building-blocks.md#ianonymizable) plus
  [`IErasableUser`](group-08-auth.md#ierasableuser): keep the row, overwrite the personal fields with
  non-identifying placeholders, and require `Anonymize()` to be idempotent
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAnonymizable.cs`). This handler is
  where that policy becomes a sequence
  ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)).

  **Concept introduced: interface dispatch as a correctness device.** The comment in `HandleAsync`
  states the rule: the base calls `Delete()` through an `IErasableUser` local, so interface dispatch runs
  the `Delete()` the app type maps onto `IErasableUser`, and a `User` that forgets the interface fails the
  `TUser` constraint at compile time. The base entity's `Delete()` is `virtual`, so an app that needs
  account-specific behavior overrides it, and virtual dispatch would find that override either way. The
  interface also covers a `User` that *hides* the base method with `public new Result Delete()`: a hidden
  method is not an override, so a bare `user.Delete()` on the generic parameter would bind to
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)`.Delete()`
  and silently skip the app's version. Neither the ADC nor the Store `User` declares a `Delete()` of its
  own; both inherit the base one. The interface's remarks record the override case, and why the base
  entity deliberately does not implement the interface: a consumer that forgets it fails to compile
  rather than losing behavior at run time.

  **Concept introduced: the post-save queue.** `OnAfterSoftDeleteAsync` receives an
  `ICollection<Func<CancellationToken, Task>> afterCommit`. Work that must not happen
  unless the erasure is actually saved (deleting a blob, notifying another system) is *enqueued* rather
  than run inline, and the base drains the queue in order after the save and the marker write. The override can hand values it captured before anonymization to a post-save closure
  without parking them in mutable handler state, which matters because a scoped handler's
  field would be shared mutable state for the whole request. The class summary is precise about what
  "after" means: under an `ITransactional` command the save is not the commit, so the marker and every
  `afterCommit` action run *before* the transaction commits, and only idempotent, retry-safe work
  belongs there; anything that must survive with the erasure should be scheduled as an internal command
  inside the unit instead. The `afterCommit` parameter doc repeats the rule.

  **Concept introduced: token revocation as part of the shared workflow, best effort and first.**
  Between the save and the queued actions the base writes the shared soft-deleted marker through
  `markerWriter.MarkDeletedAsync`, which is what stops an erased account's already-issued
  access token from working before the next database lookup would notice; the API middleware reads
  [`SoftDeletedUserCache`](group-08-auth.md#softdeletedusercache) on every host, and on a host without
  the soft-deleted-user validator query the marker is the only thing that rejects such a token
  ([ADR-047](https://ivanball.github.io/docs/adr/047-soft-deleted-user-session-revocation.html)).
  The writer sizes the marker to outlive every access token issued before the erasure, and
  `AddApplication` registers it. Two decisions are documented on the class and are worth
  reading as a pair. It is **best effort**: the erasure is already saved, so a cache fault
  must not turn a successful, irreversible deletion into a failure the caller would retry, and the
  write is wrapped in a `try`/`catch` (excluding `OperationCanceledException`) that logs
  `SoftDeletedMarkerFailed` and continues. The warning text states the consequence: the
  Identity host still rejects the deleted user's access token, but a host without the account-status
  query accepts it until it expires. And it runs **before** the queued actions,
  because that tail is unbounded app work and every second it takes is a second the deleted account's
  token still works. Owning the marker here rather than in each app's tail gives both apps the
  identical revocation window; the hook's own docs tell an override not to queue a marker write.

  **Concept introduced: personal data held beside the account is erased in the same unit.** Three
  unconditional steps run after the user's own `Anonymize()` and before the save. The base
  null-checks none of them, because every store and the scheduler is a required constructor
  parameter and only the clock is optional; on a host where refresh sessions or view-as are switched off, the registered store is
  inert rather than absent:
  - Refresh sessions: a session stores the IP address and user agent captured at
    sign-in, on revoked rows as much as live ones. `RefreshSessionRevocation.RevokeAndAnonymizeAllAsync`
    revokes every un-revoked session and anonymizes every row; the store hands back tracked rows on the
    same context factory, so the changes commit or roll back with the erasure in the one save.
  - The support access log: `viewAsGrants.ForgetUserAsync` blanks the account's email
    snapshot on every view-as grant naming it, as staff or as the viewed account; the grant rows
    themselves stay until `ViewAs:RetentionDays` sweeps them
    ([ADR-137](https://ivanball.github.io/docs/adr/137-read-only-view-as-support-access.html)).
  - Native-push installations: these live with the push provider, outside the unit of
    work, so the base schedules a
    [`DeleteUserPushInstallationsInternalCommand`](#deleteuserpushinstallationsinternalcommand) through
    the scheduler instead of calling the provider inline. The row commits with the erasure and the
    processor retries a failed run with backoff, up to `InternalCommands:MaxAttempts` attempts, before it
    dead-letters the row
    ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html),
    [ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html)). A
    scheduling failure fails the erasure, because a partial erasure reported as a success
    is worse than a retryable failure. The command runs on the host that wrote the row,
    so that host must register the push adapter; with the inert default registrar it completes having
    deleted nothing.

  `[Rubric §30: Compliance, Privacy & Data Governance]` assesses whether a data-subject erasure
  request is actually satisfiable. The sequence here is the mechanism behind both apps' published
  erasure promise: soft-delete, then irreversible anonymization of the account and the rows beside it,
  persisted in one save.

  `[Rubric §11: Security]` assesses authorization placement. After its argument null guard, the first thing the method does, before it touches the
  repository, is the ownership check, so an unauthorized caller
  cannot even confirm that an account id exists. The privileged-role test is passed in already
  evaluated because each app owns its own role vocabulary.

  `[Rubric §1: SOLID]` assesses whether behavior is extended through new types rather than by editing existing code. The invariant order (authorize, load,
  delete, tail, anonymize, session revoke-and-anonymize, view-as forget, push-deletion schedule, save,
  token revoke, queued actions) is fixed by the base; only the two hooks (and the reported `HandlerName`) vary, and no subclass can drop
  an erasure step by leaving out a constructor argument.

- **Walkthrough**: two protected members, the handler method, two hooks and two log methods.
  - Primary constructor: the required `unitOfWork`, `markerWriter`, `logger`,
    `refreshSessions`, `viewAsGrants` and `internalCommandScheduler`, then the optional
    `timeProvider` last. `UnitOfWork` is protected specifically so a tail hook can
    enlist further aggregates.
  - `HandlerName`: `GetType().Name` by default, so an app subclass named
    `DeleteUserHandler` reports that name as the error `source`.
  - `HandleAsync(TCommand, CancellationToken)`:
    - Authorization, the first step after the argument null guard, through
      [`UserOwnershipRule.CheckOwnership`](#userownershiprule), with the
      code `"User.DeleteForbidden"` and a message the caller sees; a non-null return is the failure.
    - Load through the write repository; `Error.NotFound` when absent.
    - `IErasableUser erasable = user; erasable.Delete()` with the dispatch rationale
      above; a failure returns immediately. The comment there points forward to the
      session handling: refresh sessions are revoked and anonymized further down, not left to the app.
    - Allocate the `afterCommit` list and call `OnAfterSoftDeleteAsync`; a failed tail
      aborts before anything is persisted.
    - `erasable.Anonymize()`, also short-circuiting on failure.
    - `RefreshSessionRevocation.RevokeAndAnonymizeAllAsync(refreshSessions, timeProvider, ...)`, then `viewAsGrants.ForgetUserAsync`, then the push-deletion schedule, all three unconditional.
    - `SaveChangesAsync`, then the best-effort marker write, then the queued
      actions drained in order, then the `UserErased` log and
      `Result.Success()`.
  - `HasDeletePrivilege(string? currentUserRole)`: `protected abstract`. Deliberately
    abstract rather than virtual-defaulting-to-false, so adopting the base forces an explicit answer
    about which role bypasses ownership; its XML doc names `UserRole.IsAdmin(...)` only as an example
    of "whatever the app's privileged role is".
  - `OnAfterSoftDeleteAsync(user, command, afterCommit, cancellationToken)`: `protected
    virtual`, defaulting to `Task.FromResult(Result.Success())`; returning a failure aborts the erasure
    before anything is persisted. Its position is load-bearing and documented: it runs
    **after** `Delete()` and **before** `Anonymize()`, which is the only point where an
    override can both read personal data that anonymization is about to erase and enlist further
    aggregates in the same unit of work. Running it after `Delete()` rather than before means an
    already-deleted account fails with its own `AlreadyDeleted` error rather than one raised by a
    cascaded aggregate.

- **Why it's built this way**: the two apps' overrides show what the hook contract has to cover. ADC's
  override
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`)
  captures the avatar blob name *before* anonymization clears the URL and raises the cross-service
  `UserDeleted` event on the aggregate, so its outbox row is written by the very save that commits the
  erasure. When a blob name was captured, it also schedules the avatar blob deletion as a durable
  internal command through [`IInternalCommandScheduler`](#iinternalcommandscheduler) inside the erasure
  transaction rather than queueing it on `afterCommit`, so an erasure that persists can never lose the
  instruction to delete the photo. With no blob name the hook returns success without scheduling, and a
  scheduling failure fails the erasure.
  Store's override
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`)
  first refuses to erase the last active Admin account (`User.LastAdmin`, a conflict), then cascades in
  the same unit of work: it erases the linked `Customer` that holds the name, email and address, reading
  it past the soft-delete filter so a customer that was already soft-deleted is still anonymized, and
  returns the Customer's own failure untouched so nothing is persisted.
  One hook covers both because it can do work inline *and* schedule work for after the save.

- **Where it's used**: subclassed once in ADC and once in Store (MMCA.Helpdesk does not adopt it), each supplying its own privileged role to
  `HasDeletePrivilege` and forwarding every required dependency. ADC
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`)
  forwards the marker writer, the refresh-session
  store, the view-as grant store and its scheduler, and does not pass a clock to the base (it injects
  its own `TimeProvider` to stamp the `UserDeleted` event), with `HasDeletePrivilege`
  returning `UserRole.IsOrganizer(...)`; its remarks state that the two stores are required
  because the base requires them. Store
  (its `DeleteUserHandler`) forwards the same four, the view-as grant
  store included, with `UserRole.IsAdmin(...)`; its own doc notes Store registers no push
  adapter, so the push command completes having deleted nothing there. `AddApplication()` registers the push command's handler
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`). Covered directly by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/DeleteUserHandlerBaseTests.cs`, whose
  fixture user type is `TestHidingDeleteUser`
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/UserUseCaseTestDoubles.cs`) precisely so
  the hidden-`Delete()` dispatch rule above is a regression test rather than a comment.

- **Caveats**: queued `afterCommit` actions run after the erasure has been saved, so each one owns its
  own failure handling; the base does not wrap them, and the parameter doc says so. The marker write the
  base performs itself is the exception: it is wrapped. Under an `ITransactional` command the marker and
  the queued actions run before the commit. The class summary, the parameter docs and the code agree that
  the session, grant and push steps always run, because their dependencies are required. The "one save"
  depends on the command being `ITransactional`: outside a transaction the scheduler saves its row at
  once, and that save flushes whatever the handler has tracked so far. Both apps' `DeleteUserCommand`
  records are `ITransactional` for that reason
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/DeleteUser/DeleteUserCommand.cs`,
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserCommand.cs`).
  Neither is [`ICacheInvalidating`](group-05-cqrs-pipeline.md#icacheinvalidating), so no cache prefix is
  invalidated after an erasure in either app.

---

### ConsumerOriginRestore

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Consumers` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/ConsumerOriginRestore.cs` · Level 9 · class (internal static)

- **What it is**: the consumer-side half of context propagation. It reads the five origin headers off a delivered message and restores them onto the per-message scope through [`AmbientOrigin.Restore`](#ambientorigin), so a broker-delivered handler sees the identity, tenant and correlation id an in-process dispatch would have seen; a message carrying no headers (an older publisher, or an event raised with no user) leaves the scope's defaults untouched.
- **Depends on**: [`AmbientOrigin`](#ambientorigin) for the actual restore, [`MessageHeaders`](group-08-auth.md#messageheaders) for the five header names, `IServiceProvider`, and the `UserIdentifierType` alias with its `TryParse`. The headers arrive as an `IReadOnlyDictionary<string, string>`, the transport-neutral shape every transport hands the receive pipeline.
- **Concept introduced, parsing rather than trusting a typed header.** `[Rubric §10, Messaging & Integration Architecture]` assesses whether the pipeline handles transport differences correctly rather than assuming one broker's behavior. The user id is transported as text and parsed back with `UserIdentifierType.TryParse` under the invariant culture. A malformed value is treated as a publisher bug, not a reason to fail the consume, so it simply yields no identity rather than throwing.
- **Walkthrough**
  - `Apply(headers, services, authenticationType)` throws on null `headers`, parses `MessageHeaders.UserId`, defaulting to null on failure, and returns an `IDisposable`: the handle that withdraws the published origin, which the caller holds for the whole consume.
  - It returns `AmbientOrigin.Restore` with that id and the remaining four headers, `UserRoles`, `UserPermissions`, `TenantId`, and `CorrelationId`, read straight through as strings, so the handle is [`AmbientOrigin`](#ambientorigin)'s own restore handle passed through unchanged. The sixth framework header, `MessageHeaders.OriginSignature`, is not read here: [`BrokerReceivePipeline`](#brokerreceivepipeline) verifies it before any consumer runs.
  - `Get(headers, name)`: `TryGetValue`, null when the header is absent.
- **Why it's built this way**: keeping the header-reading and the id-parsing in this one adapter, separate from [`AmbientOrigin`](#ambientorigin) itself, means the restore logic stays transport-agnostic while this class is the one step of the restore that knows about a transport.
- **Where it's used**: called by [`IntegrationEventConsumer<TEvent>`](group-04-events-outbox.md#integrationeventconsumertevent) and [`UpcastingIntegrationEventConsumer<TEvent>`](#upcastingintegrationeventconsumertevent), the two consumers [`BrokerReceivePipeline`](#brokerreceivepipeline) dispatches to, both before touching the inbox, so a retired contract is restored under the same identity and tenant its plain-consumer sibling would have used. Also referenced by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/BrokerMessageBusTests.cs`.

---

### InboxHandlerLoop

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Consumers` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/InboxHandlerLoop.cs` · Level 12 · class (internal static partial)

- **What it is**: the per-handler consume loop both broker consumers share, [`IntegrationEventConsumer<TEvent>`](group-04-events-outbox.md#integrationeventconsumertevent) and [`UpcastingIntegrationEventConsumer<TEvent>`](#upcastingintegrationeventconsumertevent), so the inbox rule lives in one place.
- **Depends on**: [`IInboxStore`](group-04-events-outbox.md#iinboxstore) (`GetProcessedConsumersAsync` and `RecordAsync`), [`EfInboxStore`](group-04-events-outbox.md#efinboxstore) for its `LegacyConsumer` marker (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/EfInboxStore.cs`), [`InboxConsumer`](group-04-events-outbox.md#inboxconsumer) for the per-handler consumer name, [`InboxConsumeScope`](group-04-events-outbox.md#inboxconsumescope) for the ambient marker a handler runs inside, and `Microsoft.Extensions.Logging` for its two source-generated log methods.
- **Concept introduced, the inbox keyed per handler, not per message.** `[Rubric §10, Messaging & Integration Architecture]` assesses whether at-least-once delivery is made safe at the consumer, and [ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html) is the decision. A message fans out to every registered handler, and they can fail independently. The class doc states what a message-wide key would do instead: a redelivery would either re-run the handlers that had already succeeded or, once an earlier handler's save had committed the message-wide row, skip the failed handler forever. Keying the row on (message id, handler) means a retry runs only the failed handler and the ones after it, while the handlers before it stay recorded. `[Rubric §12, Performance & Scalability]`: the recorded handlers are read once per message rather than once per handler.
- **Walkthrough**
  - `RunAsync<THandler>(inbox, messageId, eventTypeName, handlers, invoke, logger, cancellationToken)` is the one entry point. `messageId` is the integration event's own `MessageId`, the ORIGINAL id on the upcast path. `THandler` is constrained to `class`, and the handler is invoked through the caller-supplied `invoke` delegate, which is what lets the typed consumer and the reflection-free upcast path (an `object` handler plus a compiled invoker from [`UpcastDispatch`](#upcastdispatch)) share the same loop.
  - The `processed` set starts null. For each handler, in registration order, it counts the handler and computes its inbox consumer name with `InboxConsumer.NameOf(handler.GetType())`; the first handler fills the set with one `inbox.GetProcessedConsumersAsync(messageId, ...)` read under ordinal comparison, so a message with no handler touches no inbox.
  - A handler whose name is in the set, or any handler when the set holds `EfInboxStore.LegacyConsumer` (a legacy message-wide row), logs at Debug and is skipped. The comment notes the set is empty when the inbox is disabled, so every handler runs.
  - Otherwise `InboxConsumeScope.Enter(messageId, consumer)` opens the marker that lets a [`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](group-04-events-outbox.md#scopedintegrationeventhandlerbasetintegrationevent) handler stage its own row atomically with its writes. The marker spans the record too, because the store reads it to learn whether the handler staged its own row or the row must simply be inserted.
  - Inside the marker, `InvokeAsync` runs the delegate; a throw other than `OperationCanceledException` is logged at Error with the handler's full type name and rethrown. Nothing is recorded for that handler, so the receive pipeline's retry in a fresh scope ([`BrokerReceivePipeline`](#brokerreceivepipeline), bounded by [`MessageBusSettings`](#messagebussettings)`.RetryLimit`, default `5`) runs it again.
  - On success, `inbox.RecordAsync(messageId, eventTypeName, consumer, ...)` writes the row, still inside the marker. It absorbs the row a scoped handler already committed with its own save and writes it for every other handler; the store contract makes that idempotent (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/IInboxStore.cs`).
  - The consumer name is then added to the local set, so a handler type registered twice still runs once per message.
  - It returns the number of registered handlers, run or skipped, so the caller can log the zero-handler case itself.
- **Why it's built this way**: two consumers that each carried their own copy of the skip, run, record and rethrow sequence would let the inbox rule drift between the current-contract and retired-contract paths. Extracting it into an internal static helper that takes the handler set and an invoke delegate keeps one implementation of the rule while each consumer keeps its own handler resolution.
- **Where it's used**: called once from each consumer, `IntegrationEventConsumer<TEvent>.ConsumeAsync` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumer.cs`) and `UpcastingIntegrationEventConsumer<TEvent>.ConsumeAsync` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/UpcastingIntegrationEventConsumer.cs`). It has no test class of its own; the per-handler skip and record behavior is asserted through the consumers in `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Consumers/IntegrationEventConsumerTests.cs`, `UpcastingIntegrationEventConsumerTests.cs` and `IntegrationEventConsumerInboxTests.cs`, the last over a real `EfInboxStore`.
- **Caveats / not-in-source**: a crash after a handler returns but before `RecordAsync` completes redelivers the message to that handler, which is why handlers must still be idempotent.

---

### UpcastingIntegrationEventConsumer<TEvent>

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Consumers` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/UpcastingIntegrationEventConsumer.cs` · Level 14 · class (public sealed partial, generic)

- **What it is**: the draining consumer for a **retired** integration-event contract. It receives the old type from the host's queue, upcasts each message to its terminal contract, and invokes the handlers registered for that terminal contract, so handlers are written once against the newest event type while producers still publishing the old one (and messages already queued at the upgrade) keep being delivered.
- **Depends on**: [`IEventUpcasterRegistry`](group-05-cqrs-pipeline.md#ieventupcasterregistry), `IServiceProvider`, [`IInboxStore`](group-04-events-outbox.md#iinboxstore), and `ILogger<T>` as its four primary-constructor parameters; implements [`IBrokerMessageConsumer`](#ibrokermessageconsumer); [`EventNameResolver`](group-04-events-outbox.md#eventnameresolver) for the event name recorded on each inbox row; [`ConsumerOriginRestore`](#consumeroriginrestore) to restore the publisher's identity, tenant, and correlation id before the inbox is touched; [`UpcastDispatch`](#upcastdispatch) for the per-terminal-type handler invoker; [`InboxHandlerLoop`](#inboxhandlerloop) for the per-handler inbox loop.
- **Concept introduced, contract retirement without a coordinated deploy.** `[Rubric §6, CQRS and Event-Driven]` assesses whether the event pipeline can evolve its contracts, and `[Rubric §7, Microservices Readiness]` assesses whether two services can be deployed independently. Renaming or reshaping an integration event across a distributed system normally forces a lockstep deploy, because in-flight messages of the old shape have no handler on the other side. [ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html) resolves that with a registered [`IEventUpcaster`](group-05-cqrs-pipeline.md#ieventupcaster) chain plus this consumer: the old subscription stays bound and drains, each message walks the upcaster chain to the terminal type, and the handler code only ever knows the newest contract. The current contract keeps using the plain [`IntegrationEventConsumer<TEvent>`](group-04-events-outbox.md#integrationeventconsumertevent), and the builder refuses to register both kinds for the same type (the check itself is [`BrokerConsumerBuilder`](#brokerconsumerbuilder)'s duplicate guard). `[Rubric §10, Messaging & Integration Architecture]` applies too: this consumer sits on the path a message takes from the broker to its handlers.
- **Concept, dedup keyed on the original message id.** `[Rubric §10, Messaging & Integration Architecture]` assesses whether each consumer states its delivery semantics, at-least-once with an idempotent consumer here. Idempotent consumption ([ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)) keys on the message id carried in the envelope. The doc records that the registry preserves the envelope across every upcast hop, so the id this consumer records is the same id a plain consumer would have recorded, and a redelivery is recognised whatever contract the handlers ultimately see. Like the plain consumer, the key is per handler, through the same [`InboxHandlerLoop`](#inboxhandlerloop).
- **Concept, restoring the publisher's origin before the inbox is touched.** `[Rubric §11, Security]` and `[Rubric §8, Data Architecture]` both apply here: under database-per-tenant, the inbox store's own routing depends on the tenant this restore sets. `PrincipalAuthenticationType` is declared as the same constant [`IntegrationEventConsumer<TEvent>`](group-04-events-outbox.md#integrationeventconsumertevent) uses, because an upcast changes the contract, never the hop the identity came back from. `ConsumeAsync` calls [`ConsumerOriginRestore.Apply`](#consumeroriginrestore) before the dedup check for exactly the reason the sibling consumer does it in the same order: a retired contract is delivered with the same headers as a current one, so a consumer that skipped this would run its handlers anonymous while its sibling did not. The returned handle is bound with `using var origin` and so held for the whole consume, which lets a handler's own scope inherit the origin too.
- **Walkthrough**
  - `ConsumeAsync(integrationEvent, headers, cancellationToken)` guards both arguments, restores the publisher's origin first via [`ConsumerOriginRestore.Apply`](#consumeroriginrestore), then takes `integrationEvent.MessageId` **before** any upcasting, which is the point of the earlier concept paragraph on dedup.
  - The event name recorded on every inbox row is `EventNameResolver.GetInboxName(typeof(TEvent))`, the retired contract's `[EventName]` identity when it declares one and its short type name otherwise. The comment marks it as diagnostics only: the dedup key is the message id plus the handler, not the event name.
  - With no upcaster registered for the type, the consumer logs at Information and continues. This is the documented degrade path: the registry returns the instance untouched, and handlers for the original type run as usual.
  - `UpcastToTerminal` produces the terminal instance, and a type change is logged at Debug with both contract names.
  - Handler dispatch is non-generic because the terminal type is only known at runtime: `UpcastDispatch.For(terminalType)` returns the closed `IIntegrationEventHandler<>` interface and a compiled invoker, memoized per terminal type in [`UpcastDispatch`](#upcastdispatch), so reflection is paid once per contract instead of once per message. This mirrors what [`DomainEventDispatcher`](group-03-querying-specifications.md#domaineventdispatcher) does for the in-process path.
  - The handlers resolved for the closed interface are handed to [`InboxHandlerLoop.RunAsync`](#inboxhandlerloop) as `object`s, with a lambda that forwards each one to the compiled invoker on the terminal event. The loop owns the per-handler skip, the run inside the inbox consume scope, the record on success, and the log-and-rethrow on failure that hands retry, redelivery or dead-lettering to [`BrokerReceivePipeline`](#brokerreceivepipeline). This consumer carries no dispatch loop, staged message-wide row, or handler-failure log of its own.
  - Zero handlers is an Information log, not an error: returning normally completes the message, and the comment states plainly that the broker will not retry.
  - The explicit `IBrokerMessageConsumer.ConsumeAsync` casts the event to `TEvent` and forwards, which is how the non-generic pipeline reaches the typed method.
- **Why it's built this way**: the alternative to a per-retired-type consumer is version-tolerant handlers, each branching on a schema version, which spreads the migration across every handler and never gets cleaned up. Concentrating it in one registered consumer per retired contract means the retirement is visible in one place in a host's broker registration and can be deleted when the old subscription is drained ([ADR-010](https://ivanball.github.io/docs/adr/010-integration-event-schema-versioning.html) sets the versioning policy, [ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html) ships the mechanism, [ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html) makes the transports framework code).
- **Where it's used**: registered per retired type through `RegisterUpcastedIntegrationEventConsumer<TEvent>` on the [`IBrokerConsumerBuilder`](#ibrokerconsumerbuilder) that `AddBrokerMessaging` hands its callback ([`BrokerConsumerBuilder`](#brokerconsumerbuilder), `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerConsumerBuilder.cs`), which maps the subscription to this closed type and has it registered scoped (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Consumers/UpcastingIntegrationEventConsumerTests.cs`.
- **Caveats / not-in-source**: no host in MMCA.ADC, MMCA.Store or MMCA.Helpdesk calls `RegisterUpcastedIntegrationEventConsumer`; the extension point is documented on [`BaseIntegrationEvent`](group-04-events-outbox.md#baseintegrationevent) and on [`OutputCacheEvictionRequested`](group-04-events-outbox.md#outputcacheevictionrequested) as the path to take when a contract is retired. Its behavior is therefore established by the test suite rather than by production traffic.

---

### BrokerConsumerBuilder

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Consumers` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerConsumerBuilder.cs` · Level 15 · class (internal sealed)

- **What it is**: the [`IBrokerConsumerBuilder`](#ibrokerconsumerbuilder) that `AddBrokerMessaging` hands its `configureConsumers` callback. It collects one [`BrokerSubscription`](#brokersubscription) per registered event, in registration order, for the host's [`BrokerTopology`](#brokertopology).
- **Depends on**: [`IBrokerConsumerBuilder`](#ibrokerconsumerbuilder), [`BrokerSubscription`](#brokersubscription), [`BrokerConsumerKind`](#brokerconsumerkind), [`BrokerNaming`](#brokernaming) for the event name and topic, [`IIntegrationEvent`](group-04-events-outbox.md#iintegrationevent) as the constraint, and the two consumer types it maps onto. Its one constructor argument is the resolved application namespace topics are prefixed with.
- **Concept**: registration as data. `[Rubric §10, Messaging & Integration Architecture]` assesses whether the topology a host consumes is explicit and checkable. Instead of each registration wiring a transport directly, the builder only records `(EventName, EventType, Topic, Kind)` rows; the topology, the scoped consumer registrations and the receive pipeline's dispatch table are all derived from that one list, so every transport sees the same subscriptions.
- **Walkthrough**
  - `_subscriptions` and the `Subscriptions` view, in registration order.
  - `RegisterIntegrationEventConsumer<TEvent>()` and `RegisterUpcastedIntegrationEventConsumer<TEvent>()` both call `Add` with `BrokerConsumerKind.Current` or `BrokerConsumerKind.Upcasted`, and return the builder for chaining.
  - `ConsumerTypeFor(subscription)`: closes [`UpcastingIntegrationEventConsumer<TEvent>`](#upcastingintegrationeventconsumertevent) for an upcasted subscription and [`IntegrationEventConsumer<TEvent>`](group-04-events-outbox.md#integrationeventconsumertevent) otherwise over the subscription's event type.
  - `Add(eventType, kind)`: resolves the event name, then refuses a second registration whose event type **or** event name matches an existing one, throwing `InvalidOperationException` that names both and says to register each event once, current or retired, never both. Otherwise it appends the subscription with its topic, `BrokerNaming.Topic(applicationNamespace, eventName)`.
- **Why it's built this way**: the duplicate guard turns the pairing trap (a current and a retired consumer for one event would both run its handlers) into a start-up failure. Matching on the name as well as the type also catches two CLR types that declare the same `[EventName]`.
- **Where it's used**: constructed and invoked by `AddBrokerMessaging` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`), which then registers `ConsumerTypeFor(subscription)` scoped for every subscription; [`BrokerReceivePipeline`](#brokerreceivepipeline) builds its dispatch table with `ConsumerTypeFor` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Broker/BrokerTopologyTests.cs`.

---

### BrokerReceivePipeline

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging.Consumers` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs` · Level 16 · class (internal sealed partial)

- **What it is**: the framework's one [`IBrokerReceivePipeline`](#ibrokerreceivepipeline), shared by every transport. Per delivered message it starts a Consumer span parented on the publisher's trace context, resolves the subscription from the event-name header, deserializes the body, and runs the subscription's consumer with in-process retry, each attempt in a fresh DI scope; when every retry fails it asks the transport for a second-level redelivery, and once those are spent it dead-letters the message with one Error log. A message it refuses before any handler runs (an event this host does not consume, a body that does not deserialize, an event older than the inbox horizon of `Inbox:RetentionDays`) is dead-lettered with one Warning. Every dead letter it produces, whatever the reason, counts once on `broker.fault.count`, tagged with that reason. When an [`OriginSigner`](#originsigner) is set, a message whose origin the signer rejects is dead-lettered as `origin-unverified`, also before any handler and before any retry.
- **Depends on**: [`BrokerTopology`](#brokertopology), `IServiceScopeFactory`, [`MessageBusSettings`](#messagebussettings), an optional transport redelivery-delay cap, `TimeProvider`, `ILogger<T>` and an optional inbox horizon; the optional init-only [`OriginSigner`](#originsigner) property with [`OriginEnvelope`](#originenvelope), [`OriginVerdict`](#originverdict) and [`MessageHeaders`](group-08-auth.md#messageheaders)`.OriginSignature` for the origin check; [`BrokerTransportPolicies`](#brokertransportpolicies) for the retry and redelivery schedule; [`BrokerConsumerBuilder`](#brokerconsumerbuilder) for the consumer types; [`IBrokerMessageConsumer`](#ibrokermessageconsumer) to call them; [`IncomingBrokerMessage`](#incomingbrokermessage) in, [`BrokerDisposition`](#brokerdisposition) out ([`DeadLetter`](#deadletter), [`Redeliver`](#redeliver)); [`BrokerHeaders`](#brokerheaders), [`BrokerWire`](#brokerwire) (JSON options, `ActivitySource`) and [`BrokerMetrics`](#brokermetrics). Externals: `System.Text.Json`, `System.Diagnostics`.
- **Concept introduced, the transport decides how, the pipeline decides what.** `[Rubric §10, Messaging & Integration Architecture]` assesses whether retry, redelivery and dead-lettering are applied uniformly. Each transport only receives a message and applies the disposition this class returns; the policy (how many attempts, which delays, when to give up, what to log and count) lives here once ([ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html)). `[Rubric §29, Resilience & Business Continuity]` assesses whether failures are classified: a delivery no retry can fix (unknown event, undeserializable body, an origin the signer rejects, an event past the inbox horizon) is dead-lettered at once, while a handler failure is retried, then redelivered, then dead-lettered. The pipeline never throws for a handler or payload failure; the only exception it lets out is the `OperationCanceledException` of the host's own token, and the transport then leaves the message unacknowledged so the broker redelivers it after the restart. `[Rubric §13, Observability & Operability]` assesses whether a failure in production can be seen and explained: each message gets a Consumer span whose status carries the failure, a message dead-lettered after its handlers fail every retry and redelivery leaves one pipeline Error row, next to the Error the handler loop logs for each failed handler attempt ([`InboxHandlerLoop`](#inboxhandlerloop)), and the `reason` tag on the fault counter separates, for example, a forged origin from a failing handler.
- **Concept, the inbox horizon.** `[Rubric §8, Data Architecture]` assesses whether retention and correctness agree. The inbox purge deletes a row once its `ProcessedOn` passes the horizon, and a row is never processed before its event occurred, so an event still inside the horizon always finds the rows of any earlier delivery; one outside it may not, and running its handlers could repeat work the inbox can no longer prove was done. Dead-lettering it keeps [ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)'s dedup guarantee honest at the edge of retention.
- **Walkthrough**
  - Constants: the dead-letter reasons `"unknown-event"`, `"poison"`, `"handler-failed"`, `"past-inbox-horizon"` and `"origin-unverified"`, and `MaxDetailLength = 1024`, because brokers cap the description they store.
  - `OriginSigner`: an `init`-only property rather than a constructor argument; `AddBrokerMessaging` sets it, and a pipeline constructed without it verifies nothing.
  - Constructor: guards its reference arguments, builds the redelivery intervals with `BrokerTransportPolicies.BuildRedeliveryIntervals(settings, maxRedeliveryDelay)`, keeps the inbox horizon, and precomputes the dispatch table, event name to closed consumer type, with `BrokerConsumerBuilder.ConsumerTypeFor` under ordinal comparison.
  - `ProcessAsync(message, cancellationToken)`: starts the span, rejects through `TryResolve`, tags `mmca.event.name`, dead-letters a message whose origin is rejected as `origin-unverified` with a detail naming the `MessageBus:OriginSigning` keys, dead-letters an event past the inbox horizon with a Warning and a detail naming the age and the horizon, runs `ConsumeWithRetryAsync`, returns `BrokerDisposition.Complete` on success, otherwise `AfterRetriesExhausted`.
  - `IsOriginRejected`: true only when a signer is set and its `Verify` of `OriginEnvelope.ForBroker(headers, body)` against the `MessageHeaders.OriginSignature` header (null when the header is absent) returns `OriginVerdict.Rejected`. The pipeline writes no log of its own for this rejection: the signer logs it and keeps its own count, while the resulting dead letter still counts on `broker.fault.count` like any other.
  - `TryResolve`: a missing event name or one with no subscription is dead-lettered as `unknown-event` with a Warning; a `JsonException` or `NotSupportedException` from deserializing with `BrokerWire.JsonOptions` is dead-lettered as `poison` with a Warning and the truncated message, as is a body that deserializes to null.
  - `IsPastInboxHorizon`: false when the host has no horizon or the event carries no `DateOccurred` stamp, since such an event has no provable age; otherwise the age is the clock's UTC now minus `DateOccurred`, and it is past the horizon when strictly greater.
  - `ConsumeWithRetryAsync`: up to `RetryLimit + 1` attempts, waiting `BrokerTransportPolicies.RetryDelay(settings, attempt)` on the injected clock before each retry. The catch filter lets a cancellation of the host's own token propagate and retries anything else, a handler's own timeout included; each failed non-final attempt logs a Warning. It returns null on success or the last exception.
  - `ConsumeOnceAsync`: creates a fresh async scope, resolves the consumer as `IBrokerMessageConsumer` and calls it, so the inbox, origin restore and handlers of one attempt never see another attempt's tracked state.
  - `AfterRetriesExhausted`: while redeliveries remain it logs a Warning and returns `Redeliver(delay, redeliveryCount + 1)`; otherwise it logs one Error with every exception message in the chain (`Describe`) and returns a `handler-failed` dead letter.
  - `DeadLetter(subscription, reason, detail)`: the one place this class creates a dead-letter disposition, so no reason can be added without being counted. It calls `BrokerMetrics.CountDeadLetter`, which adds one to `broker.fault.count` tagged with `event_type`, `queue` and `reason`, then returns the [`DeadLetter`](#deadletter). The subscription is null only for `unknown-event`, and the event type is then tagged `unknown` rather than with the name from the message: a publisher controls that header, so using it as a tag value would make the number of metric series unbounded.
  - `StartConsumerActivity`: parses `traceparent`/`tracestate` from the headers into a remote parent, so the publisher's sampling decision travels with the message, and starts a `"{queue} process"` Consumer span with the OpenTelemetry messaging tags.
  - Six source-generated log methods.
- **Why it's built this way**: each attempt runs in a fresh scope so a failed attempt's tracked state (a staged inbox row, a dirty unit of work) cannot leak into the next one, and the second-level wait is a transport redelivery rather than an in-process delay, so a long backoff does not hold the receive call open. The origin check and the horizon check both run before the first attempt: no retry can make a forged origin genuine, and an over-age event never reaches a handler at all. Counting inside the single `DeadLetter` helper, rather than at each rejection, is what keeps the metric complete: a message refused before its handlers is as lost to this host as one whose handlers failed.
- **Where it's used**: called by the RabbitMQ and PostgreSQL receivers in this package and by the delivery handlers of the Amazon SQS (`MMCA.Common.Aws`) and Azure Service Bus (`MMCA.Common.Azure`) adapters. Registered as the singleton `IBrokerReceivePipeline` by `AddBrokerMessaging` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`), with the selected transport's `MaxRedeliveryDelay`, `TimeProvider.System` when no clock is registered, the horizon computed by [`InboxPosture`](group-04-events-outbox.md#inboxposture) from the bound [`InboxSettings`](group-04-events-outbox.md#inboxsettings), read from configuration so a host that wires the broker without `AddInfrastructure` still honours it, and `OriginSigner` set from `sp.GetService<OriginSigner>()`, so it stays null when no signer is registered. Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Consumers/BrokerReceivePipelineTests.cs`, `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/OriginSigning/BrokerOriginSigningTests.cs` and `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/DependencyInjectionBrokerMessagingTests.cs`.
- **Caveats / not-in-source**: the default `RetryLimit`, the delay curve and the redelivery intervals are defined in `MessageBusSettings` and `BrokerTransportPolicies`, and the horizon's value in `InboxPosture`, not read here; when `OriginSigner.Verify` returns `Rejected` rather than a non-enforcing verdict is decided inside `OriginSigner`, not in this class.

---

### NullFileStorageService

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Storage` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Storage/NullFileStorageService.cs` · Level 4 · class (public sealed)

- **What it is**: the unconfigured default for [`IFileStorageService`](group-07-persistence-ef-core.md#ifilestorageservice). Uploads fail with a clear, stable error; deletes succeed, because there is nothing stored to delete.
- **Depends on**: [`IFileStorageService`](group-07-persistence-ef-core.md#ifilestorageservice) as the contract and [`Result`](group-01-result-error-handling.md#result) / [`Error`](group-01-result-error-handling.md#error) for its returns.
- **Concept**: the null-object default introduced at [`NullNativePushSender`](#nullnativepushsender), with one instructive difference. `[Rubric §29, Resilience and Business Continuity]` assesses whether a missing capability degrades predictably. This null object is **not** uniformly silent: the two operations are treated asymmetrically because their meanings differ. A caller that wanted to store something and got nothing must be told (an upload that silently succeeded while storing nothing would leave a dangling URL in the database), whereas a caller that wanted something gone already has what it asked for.
- **Walkthrough**
  - `IsConfigured` returns `false`, the flag the interface offers so a handler can gate a feature (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Storage/IFileStorageService.cs`).
  - `UploadAsync(blobName, content, contentType, ct)` and the `FileUploadOptions` overload `UploadAsync(blobName, content, contentType, options, ct)` both simply return `NotConfigured()`: the extra options parameter changes nothing about a store that never stores anything. The options overload carries the same grandfathered `RS0026` suppression as its Azure sibling, since changing a shipped public signature would be a breaking change.
  - `DeleteAsync` returns success.
  - `NotConfigured()` is the private helper both upload overloads share: a failed [`Result`](group-01-result-error-handling.md#result) carrying `Error.Unexpected` with code `FileStorage.NotConfigured`, a message naming the actual condition ("No file storage is configured for this host"), and `source` set to the type name. `Error.Unexpected` is the factory reserved for a genuine server-side fault the caller cannot fix and a retry will not cure, a misconfigured host among them (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Error.cs`), which is exactly what a missing storage adapter is. Factoring it out keeps the `FileUploadOptions` overload's implementation a one-line forward.
- **Why it's built this way**: the class doc says it directly, feature endpoints degrade cleanly. Because the failure is a [`Result`](group-01-result-error-handling.md#result) and not an exception ([ADR-013](https://ivanball.github.io/docs/adr/013-result-pattern.html)), an avatar upload in a host with no storage configured returns a structured error with the stable `FileStorage.NotConfigured` code rather than an unhandled exception, and the same code path works whether or not the deployment has provisioned a storage account ([ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html)). Over HTTP that error surfaces as a 500, since [`ErrorHttpMapping`](group-12-api-hosting-mapping.md#errorhttpmapping) maps `ErrorType.Unexpected` to `Status500InternalServerError` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ErrorHttpMapping.cs`): the operator is meant to see a host fault, not a client mistake.
- **Where it's used**: registered through `TryAddTransient` in `AddServices` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), which `AddInfrastructure` calls, replaced by [`AzureBlobFileStorageService`](group-28-common-cloud-provider-adapters.md#azureblobfilestorageservice) when `AddAzureBlobFileStorage` finds a complete `FileStorage` section (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs`); the class doc names the other two adapters that swap it out, `AddS3FileStorage` ([`S3FileStorageService`](group-28-common-cloud-provider-adapters.md#s3filestorageservice)) and `AddGoogleCloudStorage` ([`GcsFileStorageService`](group-28-common-cloud-provider-adapters.md#gcsfilestorageservice)). [`CloudAdapterTripwire`](#cloudadaptertripwire) deliberately has no file-storage check and relies on this class instead: a host that lost its adapter call fails every upload with `FileStorage.NotConfigured` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`). It is also the storage the ADC profile E2E suite runs against (`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/Identity/ProfileManagementTests.cs`), and both upload overloads are exercised by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Storage/FileUploadOptionsOverloadTests.cs`.
- **Caveats / not-in-source**: no production code inside MMCA.Common reads `IsConfigured` (its tests assert it); the interface declares it, implemented by this class and the three adapters (`AzureBlobFileStorageService.cs`, `S3FileStorageService.cs`, `GcsFileStorageService.cs`). The flag is exercised downstream: MMCA.ADC's [`UploadSessionAssetHandler`](group-18-conference-application.md#uploadsessionassethandler) checks it before touching storage and returns its own `SessionAsset.StorageNotConfigured` failure, whose message steers the user to add a link instead (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/SessionAssets/UseCases/UploadFile/UploadSessionAssetHandler.cs`). The avatar path still discovers the unconfigured state from the failed upload result.

---

### Captured

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Context` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/OriginClaims.cs` · Level 4 · record (internal sealed, nested in `OriginClaims`)

- **What it is**: the typed value [`OriginClaims`](#originclaims)`.Parse` reads back from a stored `UserPermissions` value: the permission names, the view-as actor and grant (both null for an ordinary caller), and the origin signature a signed row carries.
- **Depends on**: [`AuthClaimTypes`](group-08-auth.md#authclaimtypes) for the `Permission`, `ViewAsActor` and `ViewAsGrant` claim types it emits, and `System.Security.Claims.Claim`.
- **Concept introduced, the parsed form owns the claim rebuild.** `[Rubric §11, Security]` assesses whether a restored identity carries exactly what was captured, no more and no less. `ToClaims()` yields one `AuthClaimTypes.Permission` claim per name, then, only when `ViewAsActor` is present, the `ViewAsActor` claim and the `ViewAsGrant` claim when one was captured. The `ViewAsActor` claim is what keeps a restored view-as principal read-only (`IsViewAs` tests its presence alone), and the grant claim names the grant behind it; the signature is deliberately not emitted, since it is verification material, not identity.
- **Walkthrough**
  - Positional members: `Permissions` (`IReadOnlyList<string>`), `ViewAsActor`, `ViewAsGrant` and `Signature`, the last three nullable.
  - `None`: the empty value `Parse` returns for an absent input and for one it cannot read (invalid JSON, a root that is neither an array nor an object, or a non-string permission name).
  - `ToClaims()`: the iterator described above.
- **Why it's built this way**: returning one record rather than separate parse methods means the signature check and the principal rebuild, which each call `Parse`, read the same value through the same parser, so they agree about what was stored.
- **Where it's used**: produced only by `OriginClaims.Parse`. [`AmbientOrigin`](#ambientorigin) reads its `Permissions` in `ParsePermissions`, calls `ToClaims()` in `BuildPrincipal` and reads its `Signature` in `RestoreRow`. The signing side calls the same `Parse`: [`OriginEnvelope`](#originenvelope), [`OriginSigner`](#originsigner), and the `Signature` checks in [`OriginSigningSaveChangesInterceptor`](group-07-persistence-ef-core.md#originsigningsavechangesinterceptor) and the `InternalCommandProcessor.OriginSigning.cs` partial.
- **Caveats / not-in-source**: none beyond the above.

---

### OriginClaims

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Context` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/OriginClaims.cs` · Level 5 · class (internal static)

- **What it is**: the writer and reader for the one value a background hop carries beside the user id and roles, in the `UserPermissions` columns and the `MMCA-User-Permissions` header: the principal's permission claims and, for a view-as caller ([ADR-137](https://ivanball.github.io/docs/adr/137-read-only-view-as-support-access.html)), its view-as claims.
- **Depends on**: [`AuthClaimTypes`](group-08-auth.md#authclaimtypes) for the claim types and the JSON member names `act_sub`/`vag`; `System.Text.Json` (`JsonSerializer`, `Utf8JsonWriter`, `JsonDocument`); `System.Security.Claims`; and its nested [`Captured`](#captured) as the parse result.
- **Concept introduced, two wire forms in one column.** `[Rubric §11, Security]` assesses whether a deferred command is authorized exactly as the inline request was. An ordinary caller is written as a plain JSON array of permission names; a view-as caller is written as an object, `{"permissions":[...],"act_sub":"...","vag":"..."}`, so the restored principal still reads as view-as and `ViewAsCommandDecorator` refuses the deferred command exactly as it refuses the inline one. A reader on an earlier version cannot parse the object and restores no permissions from it, so mixed versions lose permissions on view-as rows and never gain any. `Flatten` keeps every distinct, non-empty permission in claim order and drops nothing, because a missing permission denies a deferred command the inline request was allowed to run; presence of the `ViewAsActor` claim, not its value, is what selects the object form, so an empty actor value is still carried.
- **Concept, the signature rides inside the value but is not part of what it signs.** `[Rubric §11, Security]` also assesses tamper evidence on stored identity. A signed outbox or internal-command row is always written as the object form with a `sig` member (`WithSignature`); the signature covers the permissions and view-as claims as `Parse` reads them, never the JSON layout, and a broker message carries its signature in its own header instead. See [`OriginSigner`](#originsigner) and [`OriginEnvelope`](#originenvelope) for what is signed.
- **Walkthrough**
  - `PermissionsProperty` (`"permissions"`) and `SignatureProperty` (`"sig"`).
  - `Flatten(principal)`: null for a null principal; the array form (or null when there are no permissions) for an ordinary caller; the object form via `WriteObject` for a view-as caller.
  - `WithSignature(captured, signature)`: parses what `Flatten` wrote and rewrites it as the object form with the signature, keeping the claims exactly as `Parse` reads them so the signature still verifies.
  - `WriteObject(...)`: the `Utf8JsonWriter` that emits `permissions`, the view-as members only when an actor is present, and `sig` only when a signature is given.
  - `Parse(captured)`: `Captured.None` for null or empty; an array reads as permissions only; an object reads all four members; anything else, a `JsonException`, or an `InvalidOperationException` from a non-string element yields `Captured.None`, because a malformed value is a writer bug, not a reason to fail the hop.
  - `Names` and `StringOrNull`: element readers. `Names` yields nothing for a non-array and skips null and empty names, while a non-string element throws the `InvalidOperationException` that `Parse` turns into `Captured.None`; `StringOrNull` returns a member only when it is a string.
- **Why it's built this way**: one class owns both forms, so [`AmbientOrigin`](#ambientorigin), the signer and the interceptor that signs rows all read the value through the same `Parse`; a second reader would be a second chance to restore a view-as row with full write rights.
- **Where it's used**: [`AmbientOrigin`](#ambientorigin) (`FlattenPermissions`, `ParsePermissions`, `BuildPrincipal`, `RestoreRow`), [`OriginSigner`](#originsigner), [`OriginEnvelope`](#originenvelope), [`OriginSigningSaveChangesInterceptor`](group-07-persistence-ef-core.md#originsigningsavechangesinterceptor) and the `InternalCommandProcessor.OriginSigning.cs` partial of [`InternalCommandProcessor`](group-07-persistence-ef-core.md#internalcommandprocessor), all under `MMCA.Common/Source/Core/MMCA.Common.Infrastructure`. Exercised by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/InternalCommands/Processing/InternalCommandOriginSigningTests.cs`, `Messaging/OriginSigning/OriginSignerTests.cs` and `Persistence/Outbox/Processing/OutboxOriginSigningTests.cs` under the same test project.
- **Caveats / not-in-source**: the rollout loss on view-as rows is stated in the remarks; whether any deployment ran mixed versions is not determinable from source.

---

### ChangePreferencesCommandValidatorBase<TCommand>

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.ChangePreferences` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ChangePreferences/ChangePreferencesCommandValidatorBase.cs` · Level 6 · class (abstract)

- **What it is**: the shared FluentValidation rules for a change-preferences command: the request must
  be present, a supplied culture must be on the host's supported list (`SupportedCultures.All`), and a supplied theme must be light
  or dark. A `null` field passes, because `null` is the documented "leave this preference unchanged"
  value.

- **Depends on**: FluentValidation's `AbstractValidator<TCommand>`; `TCommand` is
  constrained to [`IUserScopedCommand<out TRequest>`](#iuserscopedcommandout-trequest) carrying a
  [`ChangePreferencesRequest`](group-08-auth.md#changepreferencesrequest). The accepted values
  come from [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) alone:
  `EnsurePreferredCultureIsValid` (which itself defers to
  [`SupportedCultures`](group-12-api-hosting-mapping.md#supportedcultures)`.IsSupported`), and
  `LightTheme`/`DarkTheme` in the message plus `EnsurePreferredThemeIsValid`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs`).

- **Concept introduced: a command validator that borrows the aggregate's own definition of valid.**
  `[Rubric §24: Forms, Validation & UX Safety]` assesses whether bad input is rejected early, with a
  stable, client-readable reason. Each rule carries a fixed message and error code
  (`User.Preferences.Required`, `User.PreferredCulture.Invalid`, `User.PreferredTheme.Invalid`), so a bad culture or theme is turned away
  before the handler runs instead of surfacing as an
  aggregate failure after a load. `[Rubric §4: DDD]` assesses whether invariants have one home. The
  validator restates neither rule: `BeASupportedCulture` calls
  `CommonInvariants.EnsurePreferredCultureIsValid` and `BeAKnownTheme` calls
  `CommonInvariants.EnsurePreferredThemeIsValid`, each keeping only the `IsSuccess`, so
  moving the rejection forward adds no second definition of what is valid.
  Culture and theme are the ADR-027 and ADR-028 preferences
  ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html), [ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)).

- **Walkthrough**: three private error-code constants, a protected constructor, two private helpers.
  - `PreferencesRequiredCode`, `CultureInvalidCode`, `ThemeInvalidCode`.
  - Constructor: `RuleFor(c => c.Request).NotNull()`; then, only when the
    request is present (`When`), a culture rule gated on `Culture is not null` and a
    theme rule gated on `Theme is not null`. The outer `When` is what keeps a missing request
    down to the single "required" failure rather than a cascade of null dereferences.
  - `BeASupportedCulture(string?)` and `BeAKnownTheme(string?)`: each delegates
    to its domain invariant with an empty message and reads only the outcome.

- **Why it's built this way**: it is a COMMAND validator rather than a request validator on purpose.
  The command carries its payload through
  [`IUserScopedCommand<out TRequest>`](#iuserscopedcommandout-trequest), which does not opt it into the
  automatic
  [`CommandRequestValidator<TCommand, TRequest>`](group-06-validation.md#commandrequestvalidatortcommand-trequest)
  bridge, so an `IValidator<ChangePreferencesRequest>` would never run. It is abstract
  because module scanning registers validators from the app assemblies only: each app declares a
  one-line sealed subclass for its own command record, the same split as
  [`ChangePreferencesHandlerBase<TUser, TCommand>`](#changepreferenceshandlerbasetuser-tcommand), which answers a missing request under the same `User.Preferences.Required` code when a
  host has not declared that subclass.

- **Where it's used**: each app declares the one-line sealed subclass over its own command. ADC's is
  `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ChangePreferences/ChangePreferencesCommandValidator.cs`,
  over [`ChangePreferencesCommand`](group-24-identity-module.md#changepreferencescommand); Store's is
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ChangePreferences/ChangePreferencesCommandValidator.cs`. Pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/UseCases/ChangePreferences/ChangePreferencesCommandValidatorBaseTests.cs`
  through an empty test subclass: a null request yields only the required failure,
  null fields pass, every culture in `SupportedCultures.All` passes, and two parity
  theories assert the validator agrees with `CommonInvariants.EnsurePreferredThemeIsValid` and
  `EnsurePreferredCultureIsValid` on edge inputs such as `"DARK"`, `" light"`, `"es-MX"` and `""`.

---

### ScopedUserOverride

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Context` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/ScopedUserOverride.cs` · Level 8 · class (internal sealed)

- **What it is**: the scoped slot that lets a background scope act as a captured user. `Principal` starts as the published origin's principal, or null when no origin is published or the published one carries no user, and null means "read through to HTTP"; a background hop sets it before any handler is resolved, and clears it when a restored origin carries no user.
- **Depends on**: `System.Security.Claims.ClaimsPrincipal` (BCL), and [`AmbientOrigin`](#ambientorigin) for the seed value its `Principal` initializer reads. It is a three-member holder (`Principal`, `Set`, `Clear`) with no other collaborators.
- **Concept introduced, the override slot behind a decorator.** `[Rubric §11, Security]` assesses whether identity flows correctly across an async or process boundary rather than defaulting to anonymous or leaking across scopes. HTTP requests already have an ambient identity from the authentication middleware, but background work (the internal command processor, the outbox processor, a broker consumer) runs on a scope with no HTTP context at all. This class is the extension point DI resolves per scope: when nothing has called `Set` and no origin with a user was published when the scope built it, `Principal` stays null and [`ImpersonatingCurrentUserService`](#impersonatingcurrentuserservice) reads through to whatever the inner `ICurrentUserService` would have returned anyway.
- **Walkthrough**
  - `Principal` has a private setter, so `Set` and `Clear` are the only ways to change it after construction. Its initializer is `AmbientOrigin.Current?.BuildPrincipal()`: the scope reads the published origin once, at construction, and owns its copy from then on. A scope a handler opens for itself from the root factory inside a delivery therefore starts as the original interaction. An event dispatched in-process inside a hop publishes the user of the scope that saved, so its handlers' scopes start as that user. One dispatched during an HTTP request publishes no user, so its handlers' scopes start null and read the HTTP principal with every claim, as the request's own scope does. Nothing is shared or mutated across scopes, which is the leak a live ambient override would have caused.
  - `Set(principal)` null-guards the argument and assigns it.
  - `Clear()` sets `Principal` back to null. It is reached through [`AmbientOrigin`](#ambientorigin) when a restored origin carries no user (a row or message raised by the system, or a row whose origin signature is rejected), via its private `RestorePrincipal`. `Restore` withdraws the enclosing origin before `RestorePrincipal` first resolves this carrier, so a carrier first built during the restore (the outbox processor's fresh per-row scope) already starts null; the clear matters for a carrier built earlier in the scope, such as a scope reused across several messages, where one message's user must not answer for the next. The outbox rationale in the doc comment on `Clear` does not match that order.
- **Why it's built this way**: [ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html) needs internal command handlers to see the identity that originally scheduled the work, through the same `ICurrentUserService` interface every other handler already depends on, rather than a parallel API only background code would use.
- **Where it's used**: written by [`AmbientOrigin.Restore`](#ambientorigin) (set or cleared on every restore) and read by [`ImpersonatingCurrentUserService`](#impersonatingcurrentuserservice). Registered as scoped in `AddInfrastructure` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`). Exercised directly by, among others, `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Consumers/IntegrationEventConsumerContextTests.cs`, `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Outbox/Processing/OutboxProcessorContextRestoreTests.cs`, and `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/InternalCommands/InternalCommandTestHarness.cs`. Who a handler's own scope acts as, in a request and inside a hop, is pinned by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Context/HandlerScopes/HandlerScopeUserTests.cs`.
- **Caveats / not-in-source**: like [`TenantContext`](#tenantcontext), it is not thread-safe, but as a scoped service on a single logical unit of work (one HTTP request, one dequeued message, one internal command) that is not a property it needs.

---

### AmbientOrigin

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Context` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs` · Level 8 · class (internal static)

- **What it is**: the shared helper that flattens a capturing principal's roles and permission (and view-as) claims for storage, rebuilds a `ClaimsPrincipal` from what was stored, restores a captured user, tenant, and correlation id onto a fresh scope (after verifying a signed row's origin), and publishes that restored origin on the async flow so scopes opened inside the hop inherit it. It also publishes the saving scope's origin around an in-process event dispatch, which crosses no hop. It is the one place this logic exists; everything that later replays a captured origin, an internal command row, an outbox row, a broker message, calls into it.
- **Depends on**: [`ScopedUserOverride`](#scopeduseroverride) and `ITenantContext` (from [`TenantContext`](#tenantcontext)) as the scope services it restores onto; [`OriginSnapshot`](#originsnapshot) as the published value and [`RestoreHandle`](#restorehandle) as the disposable it returns; [`OutboxOrigin`](group-04-events-outbox.md#outboxorigin) as what a saving scope hands to `PublishSaver`; [`OriginClaims`](#originclaims) (and its [`Captured`](#captured)) for the permissions value; [`OriginSigner`](#originsigner), [`OriginEnvelope`](#originenvelope), [`OriginHop`](#originhop) and [`OriginVerdict`](#originverdict) for the row signature check; `ICorrelationContext` for the correlation id; the `UserIdentifierType` alias; `System.Security.Claims` for `Claim`/`ClaimsIdentity`/`ClaimsPrincipal`; [`AuthClaimTypes`](group-08-auth.md#authclaimtypes) for the subject claim type.
- **Concept introduced, one flatten/rebuild pair reused across every async boundary.** `[Rubric §11, Security]` assesses whether identity propagation is centralized rather than reimplemented per call site, and `[Rubric §8, Data Architecture]` assesses whether the tenancy invariant holds even off the request path. `MaxRolesLength` (value 512) is the column width shared by `InternalCommands.UserRoles` and `OutboxMessages.UserRoles`; `FlattenRoles` fits the column rather than throw, by keeping only the whole leading roles that fit and dropping the trailing ones: cutting a name mid-word would restore a role nobody holds and lose the real one. It is also explicitly null-tolerant even though `ICurrentUserService.Roles` is declared non-nullable, because `Roles` is a default interface member that runs against hand-written doubles and mocks that stub only the properties a caller touches. A null there must read as "no roles", never as a capture that throws inside a save.
- **Concept, permissions and the view-as marker travel in one value.** Roles alone do not describe what a principal may do, so `FlattenPermissions` captures the principal's permission claims and, for a view-as caller, its view-as claims; it is a one-line forward to [`OriginClaims`](#originclaims)`.Flatten`, which owns the format (a JSON array for an ordinary caller, an object for a view-as one) and drops nothing. `ParsePermissions` reads back only the permission names through `OriginClaims.Parse`, and a malformed value yields none, so deferred work is authorized by its roles alone, never by more than was captured. `BuildPrincipal` adds back the view-as claims as well, so a deferred command written during a view-as request is refused by `ViewAsCommandDecorator` exactly as the inline one was ([ADR-137](https://ivanball.github.io/docs/adr/137-read-only-view-as-support-access.html)).
- **Concept, the tenant is the one value `Restore` will not overwrite.** `Restore` documents an explicit asymmetry: the principal is set or cleared on every call, because a scope reused across several messages cannot let one message's user answer for the next, and the correlation id is overwritten whenever one is carried, but `ITenantContext` is single-valued for the life of a scope by contract, since a scope whose tenant changed mid-flight has already read rows under the previous one. `RestoreTenant` therefore leaves the scope untouched when no tenant was captured, sets the captured tenant on a scope that has not resolved one, leaves a scope that already resolved the same tenant (a database-per-tenant target) as it is, and throws `InvalidOperationException` when the scope already resolved a different tenant, because running the captured user's work under another tenant's query filter is never right; `TenantContext.SetTenant` also throws it on a scope already declared all-tenants. Either throw comes before any principal is installed, and `Restore` catches it only to put the enclosing origin back before rethrowing, so the flow is left as it was found; the hop then fails the row or message, which is retried and finally dead-lettered where an operator sees it.
- **Concept, the restored origin is also published on the async flow.** Integration event handlers are singletons that open their own scope from the root factory, a scope that never sees the `Restore` call. `Restore` therefore also writes an [`OriginSnapshot`](#originsnapshot) into a private `AsyncLocal`, exposed read-only as `Current`. `TenantContext`, `ScopedUserOverride` and `CorrelationContext` read `Current` once, at construction, and seed themselves from it, so a handler's own scope runs as the original interaction (the "Scopes opened inside the hop inherit it" remark). The snapshot carries the tenant and correlation id the restored scope ended up with, not the raw captured ones, so a database-per-tenant scope whose tenant was already fixed hands that tenant down.
- **Concept, an in-process dispatch publishes the saver.** An event handled in the process that raised it crosses no hop and restores nothing, yet its handlers may open their own scopes too. `PublishSaver` therefore publishes the tenant and correlation id of the scope that saved for as long as the handlers run. A saver with no tenant publishes none, whatever encloses the dispatch. The user follows a different rule. Inside a background hop the saver's user, roles and permissions are published, so a handler acts as the scope that saved, which is not always the hop. Outside a hop no user is published, so a handler's scope reads through to the HTTP principal: a rebuilt copy would lose `mfa` and the app's own claims. The snapshot's `IsOutsideAHop` flag records which case it was, so a dispatch nested in a request's dispatch still counts as outside a hop.
- **Concept, a stored row's origin is verified before it is restored.** `[Rubric §11, Security]` assesses tamper resistance on identity at rest. `RestoreRow` is the entry point for an outbox or internal-command row (STRIDE-S-001/T-001): when the scope has an [`OriginSigner`](#originsigner), it verifies an [`OriginEnvelope`](#originenvelope) built from the row's hop, id, type, payload and captured values against the signature carried inside the permissions value. A `Rejected` verdict restores with no user, roles or permissions and sets no captured tenant, keeping the correlation id, though a scope that already resolved a tenant keeps it and publishes it; every other verdict, and a scope with no signer registered, restores exactly as `Restore` does.
- **Walkthrough**
  - `FlattenRoles(roles)` joins the roles with a comma, keeps only the whole leading roles that fit `MaxRolesLength`, and returns null for a null or empty source (or when not even the first role fits).
  - `FlattenPermissions(principal)` forwards to `OriginClaims.Flatten`; `ParsePermissions(userPermissions)` returns `OriginClaims.Parse(...).Permissions`.
  - `BuildPrincipal(userId, userRoles, userPermissions, authenticationType)` returns null when `userId` is null, meaning no user was captured, and the execution stays anonymous rather than inventing an identity. Otherwise it builds a `sub` claim from the id, one role claim per comma-separated entry, and the claims `OriginClaims.Parse(userPermissions).ToClaims()` yields: one `AuthClaimTypes.Permission` claim per stored permission plus a view-as caller's actor and grant claims, then wraps them in a `ClaimsIdentity` stamped with `authenticationType`, which is what makes `IsAuthenticated` true. The `mfa` claim is deliberately not propagated: a step-up proves a live interaction, deferred work runs later without that person present, so work that needs a second factor cannot run deferred and must run inline in the request that carried the step-up.
  - `Restore(services, userId, userRoles, userPermissions, tenantId, correlationId, authenticationType)` returns an `IDisposable`. It first saves the enclosing origin and withdraws it, so a carrier constructed during this restore belongs to this hop and does not seed itself from the previous one. It resolves each of the three scope services with `GetService` rather than a required resolve, so a bare provider (a directly constructed test fixture) simply restores nothing rather than failing the hop. It sets the tenant first via `RestoreTenant`, because it routes the scoped context factory to the right database and every repository resolved afterward reads its query filter from it; a tenant mismatch throws here, after the enclosing origin is put back and before anything else is touched. Then it sets or clears [`ScopedUserOverride`](#scopeduseroverride) via `RestorePrincipal`; then sets the correlation id when one was carried; then publishes the new [`OriginSnapshot`](#originsnapshot), including the permissions value, and returns a [`RestoreHandle`](#restorehandle) that puts the previous origin back. Callers dispose the handle when the message or row is done, so the next one cannot inherit it.
  - `RestoreRow(services, hop, rowId, rowType, payload, userId, userRoles, userPermissions, tenantId, correlationId, authenticationType)` null-guards `services`, runs the signature check above, and returns the handle `Restore` returns.
  - `PublishSaver(saver)` takes the [`OutboxOrigin`](group-04-events-outbox.md#outboxorigin) the saving context captured and publishes a snapshot built from it, as described above. Inside a hop it keeps the hop's authentication type; outside one it stamps `InProcessDispatch` and sets `IsOutsideAHop`. The returned handle puts the previous origin back.
  - `Suppress()` withdraws the published origin until the returned handle is disposed, so a carrier first resolved meanwhile does not inherit it. It has two uses. In `TenantDataSourceTargets.CreateTenantScope` an explicit target must win over the published tenant; only the tenant is withdrawn there, because the scope's user and correlation id are resolved later. Around the load of a process-wide cache it keeps one tenant's rows from being served to every tenant.
- **Why it's built this way**: centralizing flatten, rebuild, and restore in one internal static class means every caller, the internal command processor, the outbox processor, the broker consumers, restores context identically; a divergence in any one of them would have been a silent identity or tenant leak rather than a compile error.
- **Where it's used**: all callers are under `MMCA.Common/Source/Core/MMCA.Common.Infrastructure`.
  - Capture (`FlattenRoles`, `FlattenPermissions`): [`InternalCommandOriginCapture`](group-07-persistence-ef-core.md#internalcommandorigincapture), [`BrokerMessageBus`](group-04-events-outbox.md#brokermessagebus) and [`DbContextFactory`](group-07-persistence-ef-core.md#dbcontextfactory). [`InternalCommandScheduler`](group-07-persistence-ef-core.md#internalcommandscheduler) takes only `MaxRolesLength`.
  - Restore: [`ConsumerOriginRestore`](#consumeroriginrestore) calls `Restore`; [`OutboxProcessor`](group-04-events-outbox.md#outboxprocessor) and [`InternalCommandProcessor`](group-07-persistence-ef-core.md#internalcommandprocessor) call `RestoreRow`, the latter both to execute a command and to run its dead-letter callbacks.
  - `PublishSaver`: [`InProcessDispatch`](group-04-events-outbox.md#inprocessdispatch), for outbox-backed and unbacked events alike.
  - `Suppress`: [`TenantDataSourceTargets`](group-07-persistence-ef-core.md#tenantdatasourcetargets), [`FeatureFlagOverrideSnapshot`](group-12-api-hosting-mapping.md#featureflagoverridesnapshot) and [`PermissionGrantCache`](group-07-persistence-ef-core.md#permissiongrantcache).

  The seeding readers are [`ScopedUserOverride`](#scopeduseroverride), [`TenantContext`](#tenantcontext) and `CorrelationContext`. Exercised by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Context/TenantScopeInsideARestoredHopTests.cs`, which pins both tenant outcomes: a restore onto a scope resolved to another tenant throws without installing the principal and one onto the same tenant succeeds; by `AmbientOriginViewAsTests.cs`, which pins a view-as capture restoring as a view-as principal, a command restored from one being refused by the view-as decorator and an ordinary capture staying the bare array; and by `AmbientOriginFlattenRolesTests.cs`, which covers the roles fit and the permissions round trip, all in the same folder. The `HandlerScopes` folder beside them covers the in-process side: a handler scope's tenant and correlation id, its user, the lifetime of the published origin, explicit tenant scopes, and the two process-wide caches loading from the shared database. The list is not exhaustive: `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/InternalCommands/InternalCommandOriginWithheldRoleTests.cs`, for one, calls `BuildPrincipal` directly. The row signature path is exercised by the origin-signing tests listed under [`OriginClaims`](#originclaims).
- **Caveats / not-in-source**: a host can set the tenant and the correlation id on a scope itself, because `ITenantContext` and `ICorrelationContext` are public, but not the acting principal, because `ScopedUserOverride` is internal. Every background hop in the framework goes through this helper. The `AsyncLocal` is the one ambient value in this design, so a caller that drops the returned handle leaves the origin published for the rest of that async flow.

---

### OriginSnapshot

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Context` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/OriginSnapshot.cs` · Level 8 · record (internal sealed)

- **What it is**: the immutable value [`AmbientOrigin`](#ambientorigin) publishes on the async flow while a background hop is running, or while an in-process dispatch runs an event's handlers: the user id, roles, permissions, tenant, correlation id and authentication type of the hop or of the scope that saved, plus a flag saying which kind of origin it is.
- **Depends on**: the `UserIdentifierType` alias and `System.Security.Claims.ClaimsPrincipal`; its one method calls back into `AmbientOrigin.BuildPrincipal`.
- **Concept introduced, a snapshot instead of a shared carrier.** `[Rubric §11, Security]` assesses whether identity propagation avoids leaking across scopes. Publishing an immutable record rather than the live `ScopedUserOverride` or `TenantContext` means a scope that seeds from it copies values and then owns them; no mutable state is shared between the hop's or saver's scope and a scope a handler opens later.
- **Walkthrough**
  - Positional members: `UserId` (nullable, null for system-raised work and for a dispatch in a request), `UserRoles` (the comma-separated list), `UserPermissions` (the captured value unchanged: a JSON array of permission names, or the object form for a view-as or signed capture, or null), `TenantId`, `CorrelationId` (both the values the restored or saving scope has) and a non-null `AuthenticationType`.
  - `IsOutsideAHop` (default `false`): true when an in-process dispatch with no background hop around it published the origin, for example during a web request. Such an origin carries no user, and neither does a dispatch nested in it, so a handler's scope reads the HTTP principal at any depth.
  - `BuildPrincipal()` rebuilds the principal from the stored id, roles and permissions, or returns null when no user was captured. [`ScopedUserOverride`](#scopeduseroverride) calls it from its initializer.
- **Why it's built this way**: the roles and permissions stay in their flattened string forms so the snapshot carries exactly what the stored row or message header carried, and rebuilding stays in the one helper that already owns that logic.
- **Where it's used**: only inside `AmbientOrigin` (built by `Restore` and `PublishSaver`, exposed by `Current`, saved in `RestoreHandle`) and by the three seeding carriers through `Current`; no other source file names the type.
- **Caveats / not-in-source**: none beyond the above.

---

### RestoreHandle

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Context` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs` · Level 8 · class (private sealed, nested in `AmbientOrigin`)

- **What it is**: the `IDisposable` that `Restore`, `PublishSaver` and `Suppress` hand back; disposing it puts the previously published origin back.
- **Depends on**: [`OriginSnapshot`](#originsnapshot) (the saved previous value) and the private `CurrentOrigin` `AsyncLocal` of its enclosing [`AmbientOrigin`](#ambientorigin).
- **Concept introduced, scoped publication through a disposable.** `[Rubric §15, Best Practices & Code Quality]` assesses whether a lifetime is expressed by the type system rather than by a convention. The handle makes "publish for the duration of this message, row or dispatch" a `using`-shaped contract: `Dispose` is the single line `CurrentOrigin.Value = previous`, so nesting restores correctly and the next message in a reused scope cannot inherit the last one's origin.
- **Walkthrough**: a primary constructor capturing `previous`, and `Dispose` assigning it back. `Restore` and `PublishSaver` pass the origin they displaced and `Suppress` passes the one it withdrew.
- **Why it's built this way**: a private nested class keeps the `AsyncLocal` writable only from `AmbientOrigin`, while callers see only `IDisposable`.
- **Where it's used**: constructed in `Restore`, `PublishSaver` and `Suppress`; callers hold it as `IDisposable`.
- **Caveats / not-in-source**: disposing is each caller's responsibility, and every caller in the framework holds the handle in a `using` (`ConsumerOriginRestore` hands it on to the two consumers, which do the same), so it is released on every path.

---

### ForgotPasswordHandlerBase<TUser, TCommand>

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.ForgotPassword` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs` · Level 8 · class (abstract)

- **What it is**: the shared start-a-password-reset workflow, split across two executions of the same
  command. The inline dispatch (the anonymous endpoint) only schedules the command as an internal
  command and answers `Result.Success()`; the scheduled execution parses the address, resolves the
  account behind it, mints a single-use token and emails it. The email is composed in the recipient's stored culture when the account has one.

- **Depends on**: [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork),
  [`IPasswordResetTokenService`](group-08-auth.md#ipasswordresettokenservice),
  [`IEmailSender`](group-10-notifications.md#iemailsender),
  [`IInternalCommandScheduler`](#iinternalcommandscheduler),
  `IOptions<`[`PasswordResetSettings`](group-08-auth.md#passwordresetsettings)`>` and an `ILogger`; implements
  [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  over [`Result`](group-01-result-error-handling.md#result). Constraints: `TUser` is an
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  keyed by `UserIdentifierType` that also implements `IEmailIdentifiedUser`, the one capability
  the workflow needs: that interface exposes the account's `Email`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/Credentials/IEmailIdentifiedUser.cs`), and the
  framework's internal `UserEmailLookup.FindUntrackedByEmailAsync` extension finds the account through
  it (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UserEmailLookup.cs`). Beyond that the
  workflow reads only `Id` and hands the account to `UserEmailResources.InRecipientCulture` to
  pick the email culture; `TCommand` is an
  [`ICommandWithRequest<out TRequest>`](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest)
  carrying a [`ForgotPasswordRequest`](group-08-auth.md#forgotpasswordrequest) and also an
  [`IInternalCommand`](#iinternalcommand), so the app gives it an
  [`InternalCommandNameAttribute`](#internalcommandnameattribute). It also uses the
  [`Email`](group-02-domain-building-blocks.md#email) value object, reads
  [`InternalCommandExecution`](#internalcommandexecution)`.IsActive` to pick the path, and logs
  through three private source-generated `[LoggerMessage]` methods, hence the `partial`
  declaration. Externals: `System.Globalization`, `System.Net.WebUtility`,
  `Microsoft.Extensions.Logging` and `Microsoft.Extensions.Options`.

- **Concept introduced: anti-enumeration by never looking the address up inline.** A response that
  differs between "we sent you a reset link" and "no such account" is an account-enumeration oracle:
  anyone can walk an address list and learn which addresses are registered. The inline dispatch
  therefore does no lookup at all. It writes one queue row and answers success, so neither
  the response nor its timing depends on whether the address is registered.
  Only two things make it answer anything else: the request validator, which inspects the shape of the
  address alone
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Validation/ForgotPasswordRequestValidator.cs`),
  and a failure to queue the command, which does not depend on the address either. The scheduler
  returns a failure on this path only for a null command or a payload it cannot serialize
  (`InternalCommandScheduler.cs`), and the base returns that as
  `Result.Failure(scheduled.Errors)` after an Error-level `PasswordResetScheduleFailed` line; a database fault during the write throws out of
  the scheduler's `SaveChangesAsync` past both the log line and the `Result` path.

  `[Rubric §11: Security]` assesses whether a public endpoint leaks facts about who holds an account.
  On the scheduled execution, the three ways to send nothing all complete the row with
  `Result.Success()` and differ only in a log reason: a malformed address, an address with
  no account and a request the token service throttled. Each `Result` check
  reads its value through `TryGetValue(out ...)` rather than an `IsFailure` test followed by a
  null-forgiving `.Value!`. The controller turns the inline success into a `202 Accepted`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/PasswordResetAuthControllerBase.cs`).
  The rejection log, `PasswordResetRejected`, carries a reason string but no address and no account id,
  so the log does not become the oracle the response is not (the comment above it says
  so). Only `PasswordResetRequested`, reached after an account resolved and the mail went
  out, logs a user id; `PasswordResetScheduleFailed` logs nothing about the request.

  `[Rubric §29: Resilience & Business Continuity]` assesses what happens when a dependency fails
  mid-workflow. On the scheduled execution a send failure propagates rather than being caught: there is no caller to leak it to, so the processor logs it with the stack and retries
  the row with backoff (`InternalCommandProcessor.cs`), and a retry issues a fresh
  token that replaces the undelivered one. Every execution that finds an account spends one slot of the per-address request
  throttle (`PasswordResetTokenService.cs`), retries included, and a throttled issue completes
  the row with `Result.Success()`. A row whose send fails is therefore dead-lettered only when its attempts run out
  before the throttle refuses one. Under the defaults (`MaxRequestsPerEmail` 3 per
  `RequestWindowMinutes` 60, `PasswordResetSettings.cs`, against `MaxAttempts` 5 with each
  backoff capped at `MaxRetryBackoffSeconds` 600, `InternalCommandsSettings.cs`), a row whose
  send keeps failing completes as throttled, with no email, by its fourth execution, so a failing send
  does not reach the dead-letter path. The refusal completes the row by design: every row comes from an
  anonymous request, so the refusal is the per-address limit doing its job, not work to retry. The token is issued in the scheduled execution rather than inline because
  nothing needs it before the response, and carrying it in the queue row would store the raw credential
  the token service keeps out of the database.

  `[Rubric §3: Clean Architecture]` assesses dependency direction. The workflow lives in the
  Application layer and reaches the SMTP relay, the token cache, the queue and the database only
  through interfaces. Even the address-to-account lookup over an app-owned `User` aggregate is
  framework code: an EF-translated predicate on `IEmailIdentifiedUser.Email`
  (`UserEmailLookup.cs`), so the base declares no abstract member and the app supplies only the
  command record and, optionally, the email wording.

- **Walkthrough**: two protected properties, the handler method, two private paths, three hooks and
  three log methods.
  - Primary constructor: `unitOfWork`, `tokenService`, `emailSender`, `scheduler`,
    `settings`, `logger`.
  - `UnitOfWork`: exposed for app-level extensions.
  - `Settings`: `settings.Value`, unwrapped once so the body reads
    `Settings.TokenLifetimeMinutes` rather than `settings.Value...`.
  - `HandleAsync(TCommand, CancellationToken)`: null-guard, then
    `InternalCommandExecution.IsActive` picks `SendAsync` on the scheduled execution and
    `ScheduleAsync` on the inline dispatch.
  - `ScheduleAsync`: private. `scheduler.ScheduleAsync(command, ...)`; a failure
    logs `PasswordResetScheduleFailed` and returns the failure, otherwise success.
  - `SendAsync`: private. `Email.Create` on the raw string, unwrapped with `TryGetValue`,
    so a malformed address never reaches the lookup; the untracked lookup through
    `GetReadRepository<TUser, UserIdentifierType>().FindUntrackedByEmailAsync(...)`, the
    `UserEmailLookup` extension; `tokenService.IssueAsync(email.Value, user.Id, ...)`, whose failure (a `TryGetValue` miss) means the per-email throttle fired; then one
    `UserEmailResources.InRecipientCulture(user, ...)` call that runs `ComposeSubject()` and
    `ComposeBody(ComposeResetLink(...), token)` under the account's stored culture (when it has one) and returns the
    `(subject, body)` pair, sent as HTML with no surrounding `try`; and finally
    the `PasswordResetRequested` log and success.
  - `ComposeSubject()`: `protected virtual`, `UserEmailResources.Get("ForgotPassword.Subject")`.
    It runs with the current UI culture set to the account's stored preference when the account is an
    `IUserPreferences` with a non-blank `PreferredCulture` (`UserEmailResources.cs`), and in the
    culture already in force otherwise. On the scheduled execution that is the host process's culture,
    not the request's: the processor restores only the tenant, the principal and the correlation id
    (`InternalCommandProcessor.cs`). So the default is localized for an account with a stored
    preference, and an override is only needed to rebrand.
  - `ComposeBody(string? resetLink, string token)`: `protected virtual`. It carries the
    link **and** the raw token, because a client the link does not open in (a MAUI head without
    working app links) needs the token typed into the reset page by hand. Every visible string (link text, intro, the
    code-with-expiry line, the ignore notice) is a `UserEmailResources` lookup, the code line through
    `UserEmailResources.Plural` keyed on `Settings.TokenLifetimeMinutes`. Both the link
    and the token go through `WebUtility.HtmlEncode` before interpolation into the HTML, and the expiry is rendered with `CultureInfo.InvariantCulture`.
  - `ComposeResetLink(string email, string token)`: `protected virtual`. Returns `null`
    when `PasswordResetSettings.ResetUrl` is blank, so an unconfigured host degrades to a token-only
    email rather than emailing a broken link; otherwise it appends `#email=...&token=...` with both
    values `Uri.EscapeDataString`-encoded, as a URL **fragment** rather than a query string.
  - `PasswordResetRequested` (Information), `PasswordResetScheduleFailed` (Error) and
    `PasswordResetRejected` (Information): `private static partial`, the three
    source-generated audit lines described under Security.

  **Concept introduced: the live token rides in the URL fragment, not the query string.** A fragment is
  never sent to a server, so putting the address and the single-use token there keeps them out of
  ingress access logs, out of request telemetry (`url.query` is exported unredacted), and out of any
  `Referer` header the reset page emits; the page itself reads the values from `location.hash` and
  scrubs them from the address bar (remarks on `ComposeResetLink`).

- **Why it's built this way**: the reset token is deliberately not a database row. Its record lives in the
  cache behind `ICacheService`, hashed at rest, with the per-email request throttle and the per-token attempt cap
  enforced by the token service rather than by this handler
  ([ADR-091](https://ivanball.github.io/docs/adr/091-cache-backed-password-reset.html); `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordResetTokenService.cs`). That split is why the scheduled execution's only reaction to a throttled request is a log
  line: `IssueAsync` refuses in one way only, the per-email throttle, returned as an
  `Auth.ResetThrottled` error the handler does not inspect (`PasswordResetTokenService.cs`),
  while the attempt cap applies when a token is redeemed, not when one is issued. Running the
  lookup and send as an internal command
  ([ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html)) means a
  mail outage defers the email instead of failing the request
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ForgotPassword/ForgotPasswordCommand.cs`),
  but only while the per-address throttle allows a retry: under the defaults described under
  Resilience, which ADC does not override (its `PasswordReset` section sets only `ResetUrl`, `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json`), an outage that
  outlasts three executions completes the row with no email.
  The command record stays app-side, matching the ChangePassword hoist, and the base reads it only
  through `ICommandWithRequest<ForgotPasswordRequest>`.

- **Where it's used**: subclassed once per app
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandler.cs`; `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandler.cs`).
  Neither app subclass has a body: each only binds the base to its own `User` aggregate and
  command through a primary constructor, so the untracked account-by-address lookup runs in the base
  for both apps. ADC's command carries `[InternalCommandName("Identity.ForgotPassword.v1")]`, Store's
  `[InternalCommandName("Identity.ForgotPassword")]`.
  Reached over HTTP through
  [`PasswordResetAuthControllerBase<TForgotPasswordCommand, TResetPasswordCommand>`](group-12-api-hosting-mapping.md#passwordresetauthcontrollerbasetforgotpasswordcommand-tresetpasswordcommand),
  whose `POST forgot-password` action is `[AllowAnonymous]`, rate-limited by the auth-IP policy and
  `[Idempotent]` (`PasswordResetAuthControllerBase.cs`). Pinned by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/ForgotPasswordHandlerBaseTests.cs`
  through a test subclass: the scheduled-path rejections, send, fragment and
  unconfigured-`ResetUrl` cases, a throwing send that
  propagates so the row retries, the inline dispatch scheduling without lookup, issue or email
  whether or not the account exists, a schedule failure returned, the recipient's
  stored culture winning over the ambient one, and the fallback to the ambient UI culture,
  set by hand in the test, when no culture is stored.

- **Caveats**: the anonymous command carries no user identifier, which is why it implements
  [`ICommandWithRequest<out TRequest>`](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest)
  rather than [`IUserScopedCommand<out TRequest>`](#iuserscopedcommandout-trequest).
  The base never calls `SaveChangesAsync` itself: the queue row is
  written by `IInternalCommandScheduler`, and the unit of work is present only for the untracked
  account read.

---

### ResetPasswordHandlerBase<TUser, TCommand>

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.ResetPassword` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs` · Level 8 · class (abstract)

- **What it is**: the shared complete-a-password-reset workflow: redeem the single-use token, revoke
  every live refresh session on the account, hash the new password, let the aggregate apply its
  invariants, persist, then clear the sign-in lockouts the command can reach, for a user who reset the
  password because of one.

- **Depends on**: [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork),
  [`IPasswordHasher`](group-08-auth.md#ipasswordhasher),
  [`IPasswordResetTokenService`](group-08-auth.md#ipasswordresettokenservice),
  [`ILoginProtectionService`](group-08-auth.md#iloginprotectionservice) and an `ILogger`, plus a
  required [`IRefreshSessionStore`](group-08-auth.md#irefreshsessionstore) and an optional
  `TimeProvider`;
  implements
  [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  over [`Result`](group-01-result-error-handling.md#result). Constraints: `TUser` is an
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  implementing [`IPasswordChangeableUser`](group-08-auth.md#ipasswordchangeableuser), the same
  capability [`ChangePasswordHandlerBase<TUser, TCommand>`](#changepasswordhandlerbasetuser-tcommand)
  requires, and `TCommand` is an
  [`ICommandWithRequest<out TRequest>`](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest)
  carrying a [`ResetPasswordRequest`](group-08-auth.md#resetpasswordrequest). Also uses
  [`Error`](group-01-result-error-handling.md#error), and logs through two private source-generated
  `[LoggerMessage]` methods, `PasswordResetCompleted` and `PasswordResetRejected`, hence the `partial` declaration. Externals: `Microsoft.Extensions.Logging`.

- **Concept introduced: burn the token before the write, not after.** The token is consumed at the top
  of the method, before anything is saved, and the comment explains the trade: leaving it
  live until the write succeeds opens a replay window in which the same token redeems twice, while
  burning it early costs a user whose aggregate then rejects the change one extra reset request. Choosing the second cost is the security-over-convenience call, and it is pinned by its
  own test, `HandleAsync_ConsumesTheTokenBeforeSaving`
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/ResetPasswordHandlerBaseTests.cs`).

  **Concept introduced: one error for every rejection.** Unlike the authenticated change-password
  path, which can afford a specific `Auth.InvalidCurrentPassword`, this anonymous endpoint collapses
  an unknown token, an expired token, a mismatched token, an attempt-capped token and a vanished
  account into a single `Auth.InvalidResetToken`. The private
  `InvalidToken()` factory exists so there is exactly one construction site and no way for a future
  edit to make two branches distinguishable by accident.

  `[Rubric §11: Security]` assesses whether an anonymous endpoint leaks account state. Two mechanisms
  do the work here: the uniform error above, and a rejection log that names only a reason string,
  never an address or an account id. The matching controller action passes every failure through `HandleFailure`, so each of those rejections answers the same `401`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/PasswordResetAuthControllerBase.cs`).

  `[Rubric §29: Resilience & Business Continuity]` assesses whether a user can recover unaided. The
  final `ResetFailedAttemptsAsync` call is there for a user who reset the password *because* the
  brute-force lockout locked them out. It lifts only the lockouts this command can reach. The command
  carries no client address, so the call passes `clientIpAddress: null`: it clears the per-account
  ceiling and the unknown-network bucket. A lockout on a known network is not lifted, so that user
  still waits for it to expire, `MaxLockoutSeconds` at most
  ([ADR-029](https://ivanball.github.io/docs/adr/029-authentication-brute-force-protection.html); `ILoginProtectionService.cs`).

  **Concept introduced: a reset is the remediation for a suspected intruder, so the intruder's session
  has to die with the old password.** Once the token is redeemed and the account loaded, and before the
  new password is even hashed, the handler revokes every live refresh session on the account through
  the required [`IRefreshSessionStore`](group-08-auth.md#irefreshsessionstore), using the shared
  [`RefreshSessionRevocation`](group-08-auth.md#refreshsessionrevocation) helper, the same helper
  [`ChangePasswordHandlerBase<TUser, TCommand>`](#changepasswordhandlerbasetuser-tcommand)
  uses ([ADR-097](https://ivanball.github.io/docs/adr/097-multi-device-refresh-sessions.html)). The
  order is deliberate (the comment tags it M240): the session store saves through the shared context
  factory, which saves every cached context, so a user already mutated by `ChangePassword` would ride
  along in the revoke's save. With the user still unmodified the revoke save carries only the
  sessions, and a failure between the two saves can never leave a new password with the old sessions
  alive. Revoking is always desirable on a reset, so it also stands when the aggregate then rejects
  the new password. A revoke failure throws before anything else changes, leaving the password and the
  lockout as they were, with the token already spent (the user requests a new link). Only the
  `timeProvider` parameter defaults to `null`; the base caches it in a private `_timeProvider`
  field, falling back to `TimeProvider.System`, and a caller must supply the refresh-session
  store explicitly.

  `[Rubric §4: DDD]` assesses whether the rules live in the domain. As with the change-password base,
  the handler hashes and then calls `user.ChangePassword(newHash, newSalt)`, returning the
  aggregate's own result on failure without saving or clearing the lockout; the session
  revocation has already happened by then.

- **Walkthrough**: two protected members, the handler method, one private helper and two log methods.
  - Primary constructor: `unitOfWork`, `passwordHasher`, `tokenService`, `loginProtection`,
    `logger`, the required `refreshSessions`, and the optional `timeProvider`. Seven collaborators, one
    more than [`ChangePasswordHandlerBase<TUser, TCommand>`](#changepasswordhandlerbasetuser-tcommand),
    because a reset touches the token store, the hasher, the database, the refresh session store and
    the lockout store in one pass.
  - `UnitOfWork` and `HandlerName`: the same two protected members that
    `ChangePasswordHandlerBase`, `ChangePreferencesHandlerBase`, `DeleteUserHandlerBase`,
    `ConfirmEmailHandlerBase`, `ExportUserDataHandlerBase` and `RedeemSignInLinkHandlerBase` declare,
    with the same rationale (an app subclass named `ResetPasswordHandler` reports that name as the
    error `source`).
  - `HandleAsync(TCommand, CancellationToken)`: null-guard; redeem the token via
    `ValidateAndConsumeAsync(request.Email, request.Token, ...)` and fail generically on
    rejection; take the account id the token resolved to and load it through the
    **write** repository, failing with the same generic error if it is gone;
    revoke every refresh session; hash the new password and call the aggregate; `SaveChangesAsync`; clear the lockout with no client address; log
    `PasswordResetCompleted` and return the aggregate's success result.
  - `InvalidToken()`: the single `Error.Unauthorized("Auth.InvalidResetToken", ...)`
    construction, stamped with `HandlerName`.
  - `PasswordResetCompleted` and `PasswordResetRejected`: `private static partial`, the
    source-generated audit lines.

- **Why it's built this way**: the reset half of the recovery vertical had to share the
  change-password hoist's shape (generic in the aggregate, generic in the command, one virtual
  `HandlerName`) so that both name the app's handler as the source of the errors they create and neither app has to
  restate the workflow
  ([ADR-091](https://ivanball.github.io/docs/adr/091-cache-backed-password-reset.html)). The two
  ordering decisions it owns, consuming the token before saving and revoking the sessions before
  applying the password, are documented in the code rather than left to be rediscovered. New-password strength is not re-checked here because
  [`ResetPasswordRequestValidator`](group-08-auth.md#resetpasswordrequestvalidator) includes the same
  `StrongPasswordRules<T>` set the registration and change-password requests use, so a reset cannot be
  a way around the complexity policy
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Validation/ResetPasswordRequestValidator.cs`).

- **Where it's used**: subclassed once per app as an empty, name-preserving class
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ResetPassword/ResetPasswordHandler.cs`; `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ResetPassword/ResetPasswordHandler.cs`). Reached over HTTP through the `POST reset-password` action on
  [`PasswordResetAuthControllerBase<TForgotPasswordCommand, TResetPasswordCommand>`](group-12-api-hosting-mapping.md#passwordresetauthcontrollerbasetforgotpasswordcommand-tresetpasswordcommand)
  (`PasswordResetAuthControllerBase.cs`), which answers `204 No Content` on success. Pinned by
  nine tests in
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/ResetPasswordHandlerBaseTests.cs`
  through a test subclass, covering both generic-error paths, the happy path, the
  aggregate rejection and the consume-before-save ordering, and
  the session revocation: on success, before the password changes, despite an aggregate rejection,
  and a revoke failure that leaves the password and lockout untouched.

- **Caveats**: the command record stays app-side, and the two apps declare it with nearly the same shape:
  ADC's `ResetPasswordCommand` is a plain `ICommandWithRequest<ResetPasswordRequest>`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ResetPassword/ResetPasswordCommand.cs`)
  and Store's adds only the `ICommand<Result>` marker
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ResetPassword/ResetPasswordCommand.cs`);
  neither implements [`ICacheInvalidating`](group-05-cqrs-pipeline.md#icacheinvalidating). The lockout clear
  runs last, after the revocation and the save, and is not part of either save: if
  it throws, the password has already changed. It clears the counter keyed by the request's email
  address (`request.Email`), which is the sign-in counter; the separate
  `password-change:{userId}` counter that
  [`ChangePasswordHandlerBase<TUser, TCommand>`](#changepasswordhandlerbasetuser-tcommand) keeps is not
  touched here. The contract returns a bare `Task` with no result (`ILoginProtectionService.cs`).
  ADC registers no implementation of its own, so it runs the framework's `LoginProtectionService`
  (`MMCA.Common.Infrastructure/DependencyInjection.cs`, a `TryAddScoped`), which treats every
  exception while clearing a scope as a cache outage and logs it once (`LoginProtectionService.Lockout.cs`): only the caller's own cancellation reaches the handler.

---

### ChangePasswordHandlerBase<TUser, TCommand>

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.ChangePassword` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ChangePassword/ChangePasswordHandlerBase.cs` · Level 8 · class (abstract)

- **What it is**: the shared password-rotation workflow for an authenticated user. Load the account,
  reject a credential-less account, check the per-account change-password lockout, verify the current
  password against the stored hash (counting a miss against the lockout), hash the new one, let the
  aggregate apply its own invariants, and persist only if the aggregate accepted the change.

- **Depends on**: [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork),
  [`IPasswordHasher`](group-08-auth.md#ipasswordhasher) and an `ILogger` as primary-constructor
  parameters, plus a required
  [`IRefreshSessionStore`](group-08-auth.md#irefreshsessionstore), a required
  [`ILoginProtectionService`](group-08-auth.md#iloginprotectionservice) and an optional `TimeProvider`; it implements
  [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  closed over [`Result`](group-01-result-error-handling.md#result). Its two constraints are
  the interesting part: `TUser` must be an
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  keyed by `UserIdentifierType` **and** implement
  [`IPasswordChangeableUser`](group-08-auth.md#ipasswordchangeableuser), and `TCommand` must
  be an [`IUserScopedCommand<out TRequest>`](#iuserscopedcommandout-trequest) carrying a
  [`ChangePasswordRequest`](group-08-auth.md#changepasswordrequest). It also uses
  [`Error`](group-01-result-error-handling.md#error), and its audit line is a private
  source-generated `[LoggerMessage]` method, `PasswordChanged`, which is why the class is
  declared `partial`. Externals: `System.Globalization` and `Microsoft.Extensions.Logging`.

- **Concept introduced: the generic template-method handler, and the two axes it is generic over.**
  One workflow serves both app Identity modules, which needs
  two variation points, and each is a separate generic parameter for a separate reason. `TUser` varies because each app owns its own
  `User` aggregate and the framework must never reference either; the *capability* it needs is named
  by an interface constraint instead, so the base can call `ChangePassword` without knowing the type
  (`IPasswordChangeableUser.cs`). `TCommand` varies because each app declares its own command record in its
  own Identity.Application namespace: ADC's `ChangePasswordCommand`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ChangePassword/ChangePasswordCommand.cs`)
  and Store's
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ChangePassword/ChangePasswordCommand.cs`)
  have the same shape apart from Store's extra `ICommand<Result>` marker, and neither implements
  [`ICacheInvalidating`](group-05-cqrs-pipeline.md#icacheinvalidating). The base reads the command only
  through [`IUserScopedCommand<out TRequest>`](#iuserscopedcommandout-trequest), which is deliberately
  *not*
  [`ICommandWithRequest<out TRequest>`](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest):
  that marker also opts the command into automatic
  [`CommandRequestValidator<TCommand, TRequest>`](group-06-validation.md#commandrequestvalidatortcommand-trequest)
  registration, which is a per-app decision (`IUserScopedCommand.cs`), and the class remarks
  record the handler's side of it: the command record is app-side and the base reads it only through
  `IUserScopedCommand<TRequest>`.

  `[Rubric §1: SOLID]` assesses open/closed and dependency inversion. The workflow is closed for
  modification and open for extension along exactly two declared axes plus the `HandlerName` hook, and
  every collaborator is an abstraction: unit of work, hasher, lockout service, refresh-session store,
  logger, and the aggregate's own capability interface.

  **Concept introduced: a credential-less account has no current password to prove, so it has no
  change-password path either.** An external-OAuth account carries an empty `PasswordHash` and
  `PasswordSalt` ([ADR-036](https://ivanball.github.io/docs/adr/036-external-oauth-login.html)), and the
  handler rejects that case explicitly, before the lockout check and the verify, rather than letting a
  zero-length hash compare against anything.

  **Concept introduced: a wrong current password counts against a lockout, just as a failed sign-in
  does.** Without it, anyone holding a live session could use this endpoint as an unthrottled
  password oracle. The handler therefore runs the current-password check through the same
  failed-attempt counter and exponential lockout the sign-in path uses
  ([ADR-029](https://ivanball.github.io/docs/adr/029-authentication-brute-force-protection.html)):
  `CheckLockoutAsync` before the verify, returning its failure as-is when the key is locked; `IncrementFailedAttemptsAsync` on a mismatch; and `ResetFailedAttemptsAsync` once
  the password verifies. All three pass `clientIpAddress: null`: the key is the signed-in
  user's id, not an address anyone can name, so no client address is needed. A miss counts in that
  key's unknown-network bucket, which locks at `MaxFailedAttempts`, and in its account-wide scope,
  which has a much higher limit. The counter key is
  `password-change:{userId}`, built by the private `ProtectionKey` helper with the id rendered under
  `CultureInfo.InvariantCulture`. The constructor documentation gives the two reasons it
  is not keyed by email: `IAuthUser` exposes no address, and a separate key keeps a change-password
  lockout from locking the owner out of sign-in.

  `[Rubric §11: Security]` assesses credential handling. Four properties are visible in the code.
  Repeated guesses are throttled by the lockout above before the hasher is even called. The
  current password is verified **before** anything is written, and the failure is an
  `Unauthorized` error under one stable code, `Auth.InvalidCurrentPassword`, whether the account holds
  no credential or the password is wrong, so the error does not tell those two cases apart; a missing account is a separate `Error.NotFound`. Nothing in the handler ever logs the
  plaintext, the hash or the salt: the success log carries only the user id. Hashing
  itself is delegated to [`IPasswordHasher`](group-08-auth.md#ipasswordhasher), whose contract returns
  a hash and a fresh salt as a tuple (`IPasswordHasher.cs`), the shape
  [ADR-133](https://ivanball.github.io/docs/adr/133-versioned-password-hash-work-factor.html) keeps. A successful change
  also revokes every live refresh session on the account through the required
  [`IRefreshSessionStore`](group-08-auth.md#irefreshsessionstore), via the shared
  [`RefreshSessionRevocation`](group-08-auth.md#refreshsessionrevocation) helper, so a stolen refresh chain cannot outlive the rotation that was meant to remediate it
  ([ADR-097](https://ivanball.github.io/docs/adr/097-multi-device-refresh-sessions.html)). The
  revocation is persisted **before** the explicit password save (the M240 comment): a revoke failure throws ahead of the save, so the user can simply retry. When the user
  holds at least one un-revoked session, the revocation's own save already carries the mutated user,
  because the helper saves through the session store and the EF session store saves through the
  shared context factory (`RefreshSessionRevocation.cs`, `EFRefreshSessionStore.cs`);
  with no un-revoked session the helper returns before saving, and the handler's own `SaveChangesAsync`
  is the save that carries the password. The pair is atomic only when the
  users and the refresh sessions share a data source; across two sources the password can commit while
  the session save fails (class remarks). Only the
  `timeProvider` parameter defaults to `null`; the base caches it in a private `_timeProvider` field,
  falling back to `TimeProvider.System`, and a caller must supply the refresh-session store and
  the lockout service explicitly.

  `[Rubric §4: DDD]` assesses whether business rules live in the domain. The handler never mutates
  the user's fields: it calls `user.ChangePassword(newHash, newSalt)` and returns whatever
  [`Result`](group-01-result-error-handling.md#result) the aggregate produced, so an aggregate
  invariant (ADC's `User.ChangePassword` rejects an invalid hash or salt, `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`) short-circuits the
  save without the handler knowing the rule exists.

- **Walkthrough**: two protected members, the handler method, and two private helpers.
  - Primary constructor: `unitOfWork`, `passwordHasher`, `logger`, the required
    `refreshSessions` and `loginProtection`, and the optional `timeProvider`. The logger is typed as
    the non-generic `ILogger` so a subclass can pass its own `ILogger<TAppHandler>` and keep the log
    *category* app-specific while the message text stays in the base's own `[LoggerMessage]`
    declaration (ADC passes `ILogger<ChangePasswordHandler>` in
    `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ChangePassword/ChangePasswordHandler.cs`).
  - `UnitOfWork`: a `protected` pass-through over the captured parameter, exposed so an app
    subclass can enlist further aggregates in the same unit of work.
  - `HandlerName`: `protected virtual`, defaulting to `GetType().Name`. Because each app
    keeps a subclass named `ChangePasswordHandler`, that name is what the `source` field of every
    error this handler creates reports. A lockout failure and an aggregate failure pass through with
    the source they were created with.
  - `HandleAsync(TCommand, CancellationToken)`: null-guards the command; takes the
    **write** repository via `GetRepository` because this path saves; loads by
    `command.UserId` and returns `Error.NotFound` stamped with the handler name and the
    aggregate type name when the account is missing; rejects a credential-less account; builds the counter key and checks the lockout; verifies the current password,
    incrementing the counter and returning
    `Error.Unauthorized("Auth.InvalidCurrentPassword", ...)` on mismatch; resets the
    counter; hashes the new password into a `(newHash, newSalt)` tuple; calls the
    aggregate; and only on success revokes refresh sessions, then saves
    and logs `PasswordChanged`. The aggregate's result is returned either way, so a
    domain failure propagates unchanged.
  - `ProtectionKey(UserIdentifierType)`: `private static`, the `password-change:` counter
    key described above.
  - `PasswordChanged(ILogger, UserIdentifierType)`: the source-generated Information-level
    audit line, "User {UserId} password changed".

- **Why it's built this way**: one copy of the workflow, with app variation expressed as generic
  parameters and one virtual hook, keeps the two apps from diverging silently, and it is the standing
  preference for reusable infrastructure in this workspace. Keeping the command record app-side is not
  a compromise but the correct boundary: the record is where CQRS *pipeline* policy is declared (ADC's
  record carries its `[AuthorizationNotRequired]` attribute and its `ICommandWithRequest` validation
  opt-in itself, `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ChangePassword/ChangePasswordCommand.cs`),
  and validator registration is documented as a per-app decision (`IUserScopedCommand.cs`).

- **Where it's used**: subclassed once per app, each subclass empty apart from the constructor
  forwarding, and both forward the lockout service
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ChangePassword/ChangePasswordHandler.cs`; `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ChangePassword/ChangePasswordHandler.cs`). Both subclasses are picked up as scoped command handlers by
  `ScanModuleApplicationServices<TAssemblyMarker>()` (see [`DependencyInjection`](#dependencyinjection))
  and are then wrapped by the decorator pipeline. The workflow is pinned directly by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/ChangePasswordHandlerBaseTests.cs`,
  which drives it through a test double subclass that also takes an `ILoginProtectionService`.

- **Caveats**: new-password strength is **not** checked here. Both apps' commands additionally
  implement `ICommandWithRequest<ChangePasswordRequest>`, which routes the payload through the Validating decorator before the handler runs, so
  the base can assume a syntactically valid request. The lockout counter is reset as soon as the
  current password verifies, before the aggregate is asked to accept the new one, so
  an aggregate rejection after a correct password still clears the count. Neither app's command
  implements `ITransactional`, so no transaction spans the two saves: when the user holds an un-revoked
  session, the revocation's save already persists the mutated user through the same
  context factory, and the handler's `SaveChangesAsync` commits whatever is left
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/UnitOfWork.cs`); the lockout
  counter is written through `ILoginProtectionService`, outside both.

---

### ChangePreferencesHandlerBase<TUser, TCommand>

> MMCA.Common.Application · `MMCA.Common.Application.Users.UseCases.ChangePreferences` · `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ChangePreferences/ChangePreferencesHandlerBase.cs` · Level 8 · class (abstract)

- **What it is**: the shared preference-write workflow. Load the account, merge the partial request
  over the stored values, let the aggregate apply its invariants, and persist on success.

- **Depends on**: [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) and an `ILogger`; implements
  [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  over [`Result`](group-01-result-error-handling.md#result). Constraints: `TUser` is an
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  implementing [`IUserPreferences`](group-08-auth.md#iuserpreferences), and `TCommand` is an
  [`IUserScopedCommand<out TRequest>`](#iuserscopedcommandout-trequest) carrying a
  [`ChangePreferencesRequest`](group-08-auth.md#changepreferencesrequest). Also uses
  [`Error`](group-01-result-error-handling.md#error), and logs through a private source-generated
  `[LoggerMessage]` method, `PreferencesChanged`, hence the `partial` declaration.
  Externals: `Microsoft.Extensions.Logging`.

- **Concept introduced: null means "leave alone", and where that rule is enforced.** The request record
  is nullable in both fields on purpose: the app-bar culture switcher sends only a culture and the
  theme toggle sends only a theme
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Requests/ChangePreferencesRequest.cs`). A naive handler
  that passed both fields straight to the aggregate would clear whichever one the caller omitted. The
  merge therefore happens in exactly one place, at the call into the aggregate:
  `command.Request.Culture ?? user.PreferredCulture` and the matching line for the theme.
  The domain interface documents the same contract from its side, so an aggregate author knows that
  `UpdatePreferences` always receives both values fully resolved (`IUserPreferences.cs`).

  `[Rubric §15: Best Practices & Code Quality]` assesses whether a rule has one home. This merge has
  exactly one, with one test suite, so a change to it (say, adding a third preference) is made once
  for both apps rather than in two repositories in lockstep.

  `[Rubric §24: Forms, Validation & UX Safety]` assesses whether a partial update can destroy data the
  user did not touch. The null-coalescing merge is the guarantee that it cannot: switching the theme
  never wipes a stored culture, which is exactly the failure the UI's two independent controls would
  otherwise produce ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) culture,
  [ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html) theme).

- **Walkthrough**: same shape as the password base, with fewer collaborators.
  - Primary constructor: `unitOfWork` and `logger`; no hasher, lockout or session store,
    since nothing here is credential material.
  - `PreferencesRequiredCode`: the private `User.Preferences.Required` constant, the same code
    [`ChangePreferencesCommandValidatorBase<TCommand>`](#changepreferencescommandvalidatorbasetcommand)
    answers a missing request under.
  - `UnitOfWork` and `HandlerName`: the same two protected members, with the same
    rationale (an app subclass named `ChangePreferencesHandler` reports that name as the error
    `source`).
  - `HandleAsync(TCommand, CancellationToken)`: null-guard; a missing
    `command.Request` returns `Error.Validation` under `PreferencesRequiredCode`, stamped with the
    handler name and targeting `Request`, so a host that never declared its validator
    subclass gets the validator's failure rather than a null reference; write
    repository via `GetRepository`; load by `command.UserId`; `Error.NotFound` stamped
    with handler and aggregate names when missing; the merged call to
    `user.UpdatePreferences(...)`; and, only when the aggregate succeeded,
    `SaveChangesAsync` plus the `PreferencesChanged` log. The aggregate's result is
    returned unchanged.

- **Why it's built this way**: identical to the rationale for
  [`ChangePasswordHandlerBase<TUser, TCommand>`](#changepasswordhandlerbasetuser-tcommand): ADC's
  `ChangePreferencesCommand` is a plain `IUserScopedCommand<ChangePreferencesRequest>`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ChangePreferences/ChangePreferencesCommand.cs`)
  and Store's adds only the `ICommand<Result>` marker
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ChangePreferences/ChangePreferencesCommand.cs`),
  neither implements [`ICacheInvalidating`](group-05-cqrs-pipeline.md#icacheinvalidating), and
  the record stays app-side while only the payload record
  ([`ChangePreferencesRequest`](group-08-auth.md#changepreferencesrequest)) is shared, the same type parameter flowing through the app's auth
  controller base and command validator.

- **Where it's used**: subclassed by
  `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ChangePreferences/ChangePreferencesHandler.cs` and
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ChangePreferences/ChangePreferencesHandler.cs`, both empty subclasses that exist only to fix the generic arguments and carry the class
  name. Invoked from
  [`UserAccountAuthControllerBase<TChangePasswordCommand, TChangePreferencesCommand>`](group-12-api-hosting-mapping.md#useraccountauthcontrollerbasetchangepasswordcommand-tchangepreferencescommand),
  which builds the app's command through a factory hook and returns `204 No Content` on success
  (`UserAccountAuthControllerBase.cs`). Covered by
  `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/UseCases/ChangePreferences/ChangePreferencesHandlerBaseTests.cs`
  through a test subclass.

---

### TenantContext

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Context` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/TenantContext.cs` · Level 9 · class (public sealed)

- **What it is**: the scoped holder of "which tenant is this scope running as". It starts unresolved (unless it is created inside a background hop or an in-process event dispatch, below), is set at most once per scope, and refuses to be changed to a different value afterwards. An unresolved scope reads no tenant-owned rows; a system operation that must see every tenant can declare so with `SetAllTenants` (a capability that no code under `MMCA.Common/Source` or `MMCA.ADC/Source` calls), and that declaration is just as final, enforced by `SetTenant` throwing once the flag is set. A scope created while an outbox row, broker message or internal command is being delivered starts with the tenant that hop restored, and one created while an event is handled in the process that raised it starts with the tenant of the scope that saved, so a handler that opens its own scope runs under the original tenant.
- **Depends on**: [`ITenantContext`](group-05-cqrs-pipeline.md#itenantcontext) as the contract, `System.Globalization` for the exception message, and [`AmbientOrigin`](#ambientorigin) for the seed read in the constructor. Otherwise it is a three-property object with two guarded setters.
- **Concept introduced, the ambient scope value with a write-once discipline.** `[Rubric §11, Security]` assesses whether an isolation boundary can be crossed by accident, and `[Rubric §8, Data Architecture]` assesses whether the tenancy model is enforced by the infrastructure rather than by convention. Multi-tenancy here ([ADR-073](https://ivanball.github.io/docs/adr/073-multi-tenancy-model.html)) is a shared-schema query filter plus database-per-tenant routing, which means the tenant value silently participates in every filtered read of a tenant-owned entity (the named `Tenant` query filter), every tracked save of one (the save interceptor), every tenant-scoped cache key, and the choice of physical database. Reassigning it mid-scope would therefore mix two tenants in one unit of work: rows already read or tracked were fetched under the old tenant, while the next save would stamp new rows with the new one and refuse changes to the old tenant's rows. The exception message says that anything already read or tracked belongs to the first tenant, and it ends with the remedy rather than just the complaint: start a new scope.
- **Walkthrough**
  - The public parameterless constructor assigns `TenantId = AmbientOrigin.Current?.TenantId`, so the value is read once at construction. It is null when no origin is published, which is how an HTTP request's own scope starts, and when the published origin carries no tenant.
  - `TenantId` has a private setter, so the only way to write it after construction is through `SetTenant`.
  - `IsResolved` is `TenantId is not null`. Unresolved fails closed: the interface contract says an unresolved tenant reads no tenant-owned rows at all, so "see everything" is always a decision in code and never the accident of a request that carried no tenant (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/ITenantContext.cs`).
  - `IsAllTenants` (private setter) is that decision, available to a caller but not made anywhere in framework or ADC code. `SetAllTenants()` throws `InvalidOperationException` when a single tenant is already set, because a scope cannot be widened after it has read one tenant's rows, and otherwise sets the flag; calling it again is a no-op. [`DbContextFactory`](group-07-persistence-ef-core.md#dbcontextfactory) wires the flag into the context (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/DbContextFactory.cs`), where the named `Tenant` filter reads `IsAllTenantsScope || TenantId == CurrentTenantId` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs`).
  - `SetTenant(tenantId)` has four branches. It null- and whitespace-guards the argument; throws when the scope was declared all-tenants, since anything already read saw every tenant; assigns and returns when nothing is set yet; returns silently when the same value is re-asserted; and throws `InvalidOperationException` on a genuine change.
  - The idempotent same-value branch is the load-bearing one, and the comment names the scenario: the resolution middleware and a background worker that re-asserts the tenant on the same scope must not fight each other. Same value is a no-op, different value is a hard failure.
  - The seed makes those guards matter inside an event handler. When the saver or hop had a tenant, a plain scope the handler opens already has it, so `SetAllTenants` and a different `SetTenant` throw on it. Work for another tenant, or for all of them, needs a scope opened with `TenantDataSourceTargets.CreateTenantScope`, which starts without that tenant (the class remarks).
- **Why it's built this way**: the registration comment in `AddServices` (which `AddInfrastructure` calls, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`) explains why the class is always registered rather than opted into: every reader (the query filter's accessor, the save interceptor, the caching decorators) can always resolve it, and an always-on registration costs one object per scope and removes a whole class of "works until someone forgets the opt-in" bug. The same comment states that an unresolved tenant is not "no tenancy" but fails closed, matching the contract on `ITenantContext` and the class doc. Resolution at the API edge needs both `AddMultiTenancy(configuration)` (`MMCA.Common.Infrastructure/DependencyInjection.cs`), which binds and validates the `Tenancy` section, and `Tenancy:Enabled` set to true: it defaults to false (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Tenancy/TenancySettings.cs`), and the middleware passes every request through untouched while it is off (`TenantResolutionMiddleware.cs`).
- **Where it's used**: written by [`TenantResolutionMiddleware`](group-12-api-hosting-mapping.md#tenantresolutionmiddleware) on the request path (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/TenantResolutionMiddleware.cs`), by `AmbientOrigin` when a background hop restores its captured tenant onto a scope (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`), and by the per-tenant background paths that create their own scope through `TenantDataSourceTargets.CreateTenantScope` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/TenantDataSourceTargets.cs`, the `SetTenant` call): database initialization (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs`), [`OutboxProcessor`](group-04-events-outbox.md#outboxprocessor), [`OutboxCleanupService`](group-04-events-outbox.md#outboxcleanupservice), `OutboxAdministration`, the internal command processor, lane processor, cleanup service and administration, [`AuditTrailCleanupJob`](group-07-persistence-ef-core.md#audittrailcleanupjob) with its [`ViewAsGrantRetention`](group-07-persistence-ef-core.md#viewasgrantretention) step, [`RefreshSessionCleanupService`](group-07-persistence-ef-core.md#refreshsessioncleanupservice) and [`NotificationCleanupService`](#notificationcleanupservice). Its readers include [`DbContextFactory`](group-07-persistence-ef-core.md#dbcontextfactory) for routing, [`TenantSaveChangesInterceptor`](group-07-persistence-ef-core.md#tenantsavechangesinterceptor) through the context's `CurrentTenantId`, and the caching decorators through [`TenantCacheKey`](group-05-cqrs-pipeline.md#tenantcachekey). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Context/TenantContextTests.cs`, and exercised inside event handlers, routing to a tenant's own database included, by `DomainEventHandlerScopeTests.cs` and `HandlerExplicitTenantTests.cs` in `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Context/HandlerScopes/`. The routing tests in `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Tenancy/DbContextFactoryTenantTests.cs` drive a movable `ITenantContext` double instead, because this class refuses to change its tenant.
- **Caveats / not-in-source**: the class is not thread-safe, and does not need to be as a scoped service on a request path, but two threads sharing one scope and racing on `SetTenant` with different values is not guarded against.

---

### ImpersonatingCurrentUserService

> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Context` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/ImpersonatingCurrentUserService.cs` · Level 9 · class (internal sealed)

- **What it is**: the `ICurrentUserService` decorator that lets background work answer identity questions as the user who originally triggered it. Every member it declares checks [`ScopedUserOverride.Principal`](#scopeduseroverride) first and falls through to the inner `ICurrentUserService` only when no principal is set.
- **Depends on**: `ICurrentUserService inner` and [`ScopedUserOverride`](#scopeduseroverride) as its two primary-constructor parameters, and implements `ICurrentUserService` itself, so it is a drop-in replacement wherever the interface is consumed.
- **Concept introduced, a decorator that changes the answer, not the pipeline stage.** `[Rubric §11, Security]` assesses whether a component's identity claims are consistent with where the code is actually running. Unlike the CQRS pipeline decorators, which wrap a handler call, this decorator wraps the identity *service* itself: any code that resolves `ICurrentUserService`, whether a handler, the authorization decorators (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/AuthorizationCommandDecorator.cs`), or [`UnitOfWorkSaver`](group-07-persistence-ef-core.md#unitofworksaver), which hands `UserId` to every save for the audit stamps, gets the captured identity automatically once [`AmbientOrigin.Restore`](#ambientorigin) has set the override (or a published origin has seeded it), with no code path needing to know it is running outside an HTTP request.
- **Walkthrough**
  - `User` returns `userOverride.Principal ?? inner.User`.
  - `UserId` reads `GetUserId()` off the override principal when set, else delegates to `inner.UserId`.
  - `Role` reads the first `ClaimTypes.Role` claim off the override principal when set, else delegates to `inner.Role`.
  - `GetClaimValue<T>(claimType)` delegates outright to `inner.GetClaimValue<T>` when there is no override principal; otherwise it reads the claim and parses it itself under `CultureInfo.InvariantCulture`. The comment records a real trap: claims are machine-written in the invariant culture exactly as the inner `CurrentUserService` reads them, so parsing under the ambient culture would misread decimal and `DateTime` separators.
  - `Roles` and `IsInRole` are not declared here: they are the interface's default members, computed from the members above. An inner service that overrides either one is therefore not consulted for it, even on an HTTP request.
- **Why it's built this way**: [ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html) needs internal command handlers, and anything else running on a restored scope, to see the originally scheduling user through the exact same `ICurrentUserService` contract handlers already depend on. A decorator over the interface, rather than a branch inside every consumer of `ICurrentUserService`, keeps that substitution invisible to callers.
- **Where it's used**: registered in `AddInfrastructure` as the decorator over the host's real `ICurrentUserService`, through `TryDecorateWith` after `AddServices()` has registered the inner service, together with the scoped `ScopedUserOverride` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`). Covered by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Context/ImpersonatingCurrentUserServiceTests.cs`, and exercised by `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/InternalCommands/InternalCommandTestHarness.cs`, `InternalCommandLaneDatabaseHarness.cs` beside it, `OutboxOriginSigningTests.cs` and `BrokerMessageBusTests.cs`, which construct it directly.
- **Caveats / not-in-source**: the registration is not limited to hosts that process internal commands or outbox messages: every `AddInfrastructure` call wires it, guarded only by whether a `ScopedUserOverride` is already registered, so a host whose modules each call `AddInfrastructure` gets one wrapper rather than one per call.

---

### CreateMigrationProofTable

> MMCA.Common.Infrastructure.Tests.MigrationsFixture · `MMCA.Common.Infrastructure.Tests.MigrationsFixture` · `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests.MigrationsFixture/CreateMigrationProofTable.cs` · Level 10 · class (sealed)

- **What it is**: a real, committed EF Core migration against the framework's single SQLite context.
  It creates one table, `MigrationProof`, and exists so the framework's migration-apply path can be
  proved against the kind of artifact a consumer would actually commit rather than against a mock.

- **Depends on**: [`SqliteDbContext`](group-07-persistence-ef-core.md#sqlitedbcontext), named in the
  `[DbContext]` attribute. Externals: EF Core's `Migration` base class, `MigrationBuilder`,
  and the `DbContextAttribute` / `MigrationAttribute` pair from
  `Microsoft.EntityFrameworkCore.Migrations` and `.Infrastructure`. Its project takes a
  single `ProjectReference` on `MMCA.Common.Infrastructure` and is marked `IsPackable=false`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests.MigrationsFixture/MMCA.Common.Infrastructure.Tests.MigrationsFixture.csproj`).

- **Concept introduced: a test fixture that has to live in its own assembly.** EF Core does not
  discover migrations by convention over the whole app: it scans one nominated *migrations assembly*
  and matches the migrations in it to a context by the `[DbContext]` attribute each one carries. The framework declares exactly one SQLite context class
  ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)), so any migration
  compiled into `MMCA.Common.Infrastructure.Tests` would immediately be "pending" for every other test
  in that assembly that names it as the migrations assembly. One of those tests,
  `DbContextFactoryMigrationTargetTests`, rests its whole argument on the test assembly declaring
  **none**. The two facts cannot coexist in one assembly, so the migration was given its own tiny
  library and only the tests that opt in by naming it ever see it. The class remarks state
  that reasoning in the code itself.

  There is a second, smaller lesson in what the file does **not** contain. No `.Designer.cs` and no
  model snapshot accompany it: neither is needed to apply a migration at run time, and both exist only
  so `dotnet ef migrations add` can diff the next one. In `Up` the column types are written out by
  hand, so the table does not depend on the types EF would otherwise infer from the CLR types.

  `[Rubric §14: Testability]` assesses whether the hard parts of the system can be exercised for real
  rather than asserted about. Migration application is exactly such a part: it is startup behavior
  against a live provider, and mocking it proves nothing. This fixture makes it testable by supplying
  the one input the production path needs (a committed migration in a nominated assembly) while
  isolating it from every other test through an assembly boundary.

  `[Rubric §8: Data Architecture]` assesses schema-change discipline. The two public constants are
  the contract this fixture offers its tests: the migration id recorded in `__EFMigrationsHistory` and the table name that proves the schema, not just the history row, was touched.
  Asserting on both is what separates "EF wrote a history row" from "the schema actually changed".

  `[Rubric §17: DevOps]` assesses whether deployment behavior is verified rather than assumed. The
  `"None"` initialization strategy, the posture for a deployment that applies migrations out of band
  (the default, `"Migrate"`, applies them at startup in every environment, `MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ApplicationSettings.cs`), has to refuse to start when
  the schema is behind the code and has to name the pending migration in the failure so an operator
  knows what to apply. That guard can only be exercised against a genuinely pending, genuinely named
  migration, which is what this type provides
  (`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Startup/DatabaseInitializationExtensionsTests.cs`).

- **Walkthrough**: two attributes, two constants, and the migration pair.
  - `[DbContext(typeof(SqliteDbContext))]`: the binding EF uses to decide which context this
    migration belongs to.
  - `[Migration(MigrationId)]`: the id EF records and reports. Passing the constant rather
    than a literal is what lets the tests assert on `CreateMigrationProofTable.MigrationId` instead of
    repeating the string.
  - `MigrationId`: `"20260831000001_CreateMigrationProofTable"`, the timestamp-prefixed form
    EF expects and the value written into `__EFMigrationsHistory`.
  - `TableName`: `"MigrationProof"`, the table `Up` creates and the evidence a test queries
    for.
  - `Up(MigrationBuilder)`: null-guards the builder, then a single `CreateTable`
    with an autoincrementing `long` `Id` carrying the `Sqlite:Autoincrement` annotation, a
    non-null `string Name`, and a primary key named `PK_MigrationProof` built from the same
    constant. Every column type is stated explicitly.
  - `Down(MigrationBuilder)`: drops the table, so the migration is reversible. No test runs it.

- **Why it's built this way**: the framework's migration story is a production concern, not a unit
  test. `MigrateAsync()` on [`DbContextFactory`](group-07-persistence-ef-core.md#dbcontextfactory) is
  the same call a host makes for the `"Migrate"` strategy
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/MigrationApplyProofTests.cs`),
  and a proof of it needs a real migration, a real SQLite file, and a real history table. Nominating
  the assembly is configuration, not code: a data source points at it through
  `DataSourceEntrySettings.SqliteMigrationsAssembly`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/DataSourceEntrySettings.cs`), which
  is exactly how the tests wire this fixture in (`MigrationApplyProofTests.cs`).

- **Where it's used**: by two test classes, in two different assemblies, for two different halves of
  the same behavior.
  [`MigrationApplyProofTests`](group-29-testing-infrastructure.md#per-project-test-rollup) applies it
  through [`DbContextFactory`](group-07-persistence-ef-core.md#dbcontextfactory) and asserts the
  history row, the created table, and that nothing stays pending
  (`MigrationApplyProofTests.cs`); that asking what is pending applies nothing;
  and that a second `MigrateAsync` over an up-to-date database is a no-op rather than a re-apply whose
  `CREATE TABLE` would collide.
  [`DatabaseInitializationExtensionsTests`](group-29-testing-infrastructure.md#per-project-test-rollup)
  uses it for the production guard in
  [`DatabaseInitializationExtensions`](group-12-api-hosting-mapping.md#databaseinitializationextensions):
  the `"None"` strategy must throw naming the pending migration and must apply nothing on the way out
  (`DatabaseInitializationExtensionsTests.cs`).
  Its deliberate non-consumer is
  [`DbContextFactoryMigrationTargetTests`](group-29-testing-infrastructure.md#per-project-test-rollup),
  which needs a migrations assembly that declares nothing.

- **Caveats**: the assembly is a test fixture, never shipped: `IsPackable=false`
  (`MMCA.Common.Infrastructure.Tests.MigrationsFixture.csproj`) and it is listed in
  `MMCA.Common.slnx` under `Tests/` (`MMCA.Common/MMCA.Common.slnx`), so nothing in the published
  packages carries this migration. Because there is no model snapshot, `dotnet ef migrations add`
  cannot meaningfully extend this assembly: a second migration here would have to be hand-written the
  same way.


---
[⬅ gRPC & Inter-Service Contracts](group-13-grpc-contracts.md)  •  [Index](00-index.md)  •  [Common UI Framework (MudBlazor components, theme, base pages) ➡](group-15-common-ui-framework.md)
