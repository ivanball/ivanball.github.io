# MMCA Concept & Pattern Maps

Mermaid diagrams distilled from the [Onboarding guide](00-index.md) (primer, group taxonomy,
dependency manifest, and the 29 group chapters). Each diagram captures a *relationship* between the
concepts the guide teaches: the layering, the 29 functional groups, the cross-cutting patterns, and
the ADRs (see `Website/docs-src/adr/README.md` for the canonical range) / rubric categories that explain the "why".

Diagrams are grounded in:
[`00-primer.md`](00-primer.md) · [`00-group-taxonomy.md`](00-group-taxonomy.md) ·
[`00-dependency-manifest.md`](00-dependency-manifest.md) · the `group-NN-*.md` chapters.

---

## 1. System context, two codebases + the 30 packages

`MMCA.Common` is a framework published as thirty NuGet packages in lockstep, to nuget.org **and**
GitHub Packages from one tag ([ADR-053](https://ivanball.github.io/docs/adr/053-dual-registry-package-publishing.html));
`MMCA.ADC`, `MMCA.Store` and `MMCA.Helpdesk` consume them. `MMCA.Common/FACTS.md` owns the count and
the list (link there, do not recount). The framework depends on none of its consumers (that one-way
arrow is why the Common groups come first in the guide). Two packages are not layers: `MMCA.Common` itself is a
**metapackage** that ships no assembly and bundles the six a standard host always takes (Shared,
Domain, Application, Infrastructure, API, Aspire)
([ADR-101](https://ivanball.github.io/docs/adr/101-common-metapackage.html)), and
`MMCA.Common.Gateway` is the YARP edge kit that sits beside the Aspire host kit and takes no
first-party project reference at all
([ADR-088](https://ivanball.github.io/docs/adr/088-gateway-edge-responsibilities.html)). `UI.Maui`
is the one MAUI-TFM package: it lives outside `MMCA.Common.slnx` and is built and packed by
dedicated windows CI jobs
([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). Three
opt-in packages sit on the layer chain without being layers of their own: `MMCA.Common.Passkeys`
(WebAuthn sign-in over `Application`,
[ADR-139](https://ivanball.github.io/docs/adr/139-passkeys-webauthn-opt-in-sign-in.html)),
`MMCA.Common.Mcp` (the MCP endpoint over `API`) and `MMCA.Common.ServiceHost` (the composed
service-host start-up over `API`, `Grpc` and `Aspire`). Three more families stand apart from the
layer chain. The three cloud adapter packages, `MMCA.Common.Aws`, `MMCA.Common.Azure` and
`MMCA.Common.Gcp`, carry the vendor SDKs so the core packages stay cloud-neutral (the two exemptions
are both for the Cosmos database engine: the EF Core provider in `Infrastructure` and the emulator
resource in `Aspire.Hosting`); each references `MMCA.Common.Infrastructure` and `MMCA.Common.Aspire`.
`MMCA.Common.Azure.Startup` is the Azure adapter's start-up slice (Key Vault, the Azure Monitor
exporter and the DataProtection key ring): it references only `Aspire`, and `MMCA.Common.Azure`
references it. `MMCA.Common.Testing.Azure` is the test-side companion of the Azure adapter
([ADR-134](https://ivanball.github.io/docs/adr/134-cloud-neutral-core-vendor-adapters.html)). The three
adapters are taught as their own chapter group (G28), this companion in the testing chapter (G29). The four AI packages form the governed language-model
boundary ([ADR-120](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html), taught
as its own chapter group): `MMCA.Common.AI` is the governed client, `MMCA.Common.AI.Anthropic` and
`MMCA.Common.AI.OpenAI` are provider adapters (one `IAiProviderFactory` each), and
`MMCA.Common.AI.Testing` is the prompt-contract and golden-replay harness. The other three reference
`MMCA.Common.AI`, and none of the four references a layer package. `MMCA.Common.Testing.Aspire` ships
the AppHost integration-test base
([ADR-117](https://ivanball.github.io/docs/adr/117-apphost-integration-test-base.html)).

```mermaid
flowchart TD
    subgraph COMMON["MMCA.Common: framework, 30 NuGet packages (lockstep versioned)"]
        direction TB
        subgraph CORE["Core (5)"]
            SH["Shared"]
            DOM["Domain"]
            APP["Application"]
            INF["Infrastructure"]
            PK["Passkeys<br/>(opt-in WebAuthn, ADR-139)"]
        end
        subgraph PRES["Presentation / transport (6)"]
            API["API"]
            GRPC["Grpc"]
            MCP["Mcp<br/>(opt-in MCP endpoint)"]
            UI["UI"]
            UIW["UI.Web"]
            UIM["UI.Maui<br/>(outside the slnx)"]
        end
        subgraph HOSTPK["Hosting / edge (4)"]
            ASPIRE["Aspire"]
            ASPH["Aspire.Hosting"]
            GWPK["Gateway<br/>(YARP edge kit, ADR-088)"]
            SHOST["ServiceHost<br/>(composed service-host start-up)"]
        end
        subgraph TEST["Testing (6)"]
            T1["Testing"]
            T2["Testing.E2E"]
            T3["Testing.UI"]
            T4["Testing.Architecture"]
            T5["Testing.Aspire<br/>(AppHost test base, ADR-117)"]
            T6["Testing.Azure<br/>(Azure test fixtures, ADR-134)"]
        end
        subgraph CLOUD["Cloud adapters (3) + Azure start-up slice, ADR-134"]
            AWS["Aws"]
            AZ["Azure"]
            AZS["Azure.Startup<br/>(Key Vault, exporter, key ring)"]
            GCP["Gcp"]
        end
        subgraph AIFAM["AI boundary (4), ADR-120"]
            AIPK["AI<br/>(governed chat client)"]
            AIA["AI.Anthropic<br/>(provider adapter)"]
            AIO["AI.OpenAI<br/>(provider adapter)"]
            AIT["AI.Testing<br/>(replay + contract pins)"]
        end
        META["MMCA.Common<br/>(metapackage, no assembly:<br/>the Core 6, ADR-101)"]
    end

    ADC["MMCA.ADC: Atlanta Developers Conference app<br/>(Conference · Engagement · Identity · Notification)"]
    STORE["MMCA.Store: e-commerce app<br/>(out of scope in the guide)"]

    HELP["MMCA.Helpdesk: reference app<br/>(out of scope in the guide)"]

    COMMON -->|"consumed by"| ADC
    COMMON -->|"consumed by"| STORE
    COMMON -->|"consumed by"| HELP

    classDef fw fill:#e8f0fe,stroke:#4285f4,color:#111
    classDef con fill:#e6f4ea,stroke:#34a853,color:#111
    class SH,DOM,APP,INF,PK,API,GRPC,MCP,UI,UIW,UIM,ASPIRE,ASPH,GWPK,SHOST,T1,T2,T3,T4,T5,T6,AWS,AZ,AZS,GCP,AIPK,AIA,AIO,AIT,META fw
    class ADC,STORE,HELP con
```

---

## 2. Clean Architecture, the layered dependency rule

Source dependencies point **inward** toward the Domain; each layer references only layers below it.
Deliberate exceptions: `UI` and `Grpc` depend on `Shared` **only** (UI for Blazor WASM compatibility,
Grpc because it is pure transport, and `Aspire` in fact references only `Shared` too); `UI.Maui`
references `UI` (and `Shared` through it) only; and `UI.Web`, the Blazor Web host bridge, sits above
`UI`, `API` and `Aspire`, with transitive project references disabled so the guard can tell a
deliberate direct reference from an inherited one. `ServiceHost` sits above `API`, `Grpc` and
`Aspire`; it leaves transitive references on, and its guard judges only the references it declares. `Gateway` sits outside the layer flow: it has no first-party project reference
at all (YARP only), and only the two guards that reach across all the layers (cloud vendor and
passkeys) apply to it. The cloud adapter packages (`Aws`, `Azure`, `Gcp`) sit above `Infrastructure` and
`Aspire`. They, `Azure.Startup` and `Testing.Azure` are the only projects that may reference a cloud
vendor SDK, apart from the two Cosmos engine exemptions named in section 1
([ADR-134](https://ivanball.github.io/docs/adr/134-cloud-neutral-core-vendor-adapters.html)). Enforced twice: the
compile-time MSBuild layer guard in
`Source/Build/MMCA.Common.LayerEnforcement.targets`, which carries a target per guarded project
(Shared, Domain, Application, Infrastructure, the AI packages, UI, UI.Maui, UI.Web, Testing.Aspire,
ServiceHost, Azure.Startup) plus three cross-cutting ones (message transport out of the core, cloud
vendor SDKs, passkeys) and fails the build on a forbidden reference, **and** architecture fitness
tests (the framework's own metadata-based rule engine) that check the layer flow again on compiled
assemblies. `Grpc` has no layer target of its own: the fitness tests are what keep it off Domain,
Application and Infrastructure ([ADR-015](https://ivanball.github.io/docs/adr/015-architecture-fitness-functions.html)).
`UI.Web` and `UI.Maui` are the reverse case: they have the compile-time guard only.

```mermaid
flowchart TD
    APIL["API<br/><i>controllers, middleware, filters, startup</i>"]
    INFL["Infrastructure<br/><i>EF Core, caching, JWT/JWKS, outbox, message bus, SignalR</i>"]
    APPL["Application<br/><i>CQRS handlers, decorators, module system, IMessageBus (ports)</i>"]
    DOML["Domain<br/><i>entities, aggregates, domain events, specifications</i>"]
    SHRL["Shared<br/><i>Result pattern, errors, DTOs, value objects</i>"]
    UIL["UI (Blazor / MudBlazor)"]
    GRPCL["Grpc (pure transport)"]
    ASPL["Aspire (service defaults)"]
    UIMA["UI.Maui (MAUI heads, ADR-042)"]
    UIWB["UI.Web (Blazor Web host bridge)"]
    GWL["Gateway (YARP edge kit:<br/>no first-party reference, ADR-088)"]
    SHL["ServiceHost (composed service-host start-up)"]
    PKL["Passkeys (opt-in WebAuthn, ADR-139)"]
    MCPL["Mcp (opt-in MCP endpoint)"]
    CLDL["Cloud adapters: Aws / Azure / Gcp<br/>(where vendor SDKs live, ADR-134)"]

    APIL --> INFL --> APPL --> DOML --> SHRL
    UIL -.->|"Shared only"| SHRL
    GRPCL -.->|"Shared only"| SHRL
    ASPL -.->|"Shared only"| SHRL
    UIMA -->|"UI + Shared only"| UIL
    UIWB --> SHRL
    UIWB --> UIL
    UIWB --> APIL
    UIWB --> ASPL
    SHL --> APIL
    SHL --> GRPCL
    SHL --> ASPL
    PKL --> APPL
    MCPL --> APIL
    CLDL --> INFL
    CLDL --> ASPL

    ENF["Enforced 2x: compile-time layer guard + architecture fitness tests (ADR-015)"]
    ENF -.-> DOML

    classDef layer fill:#fef7e0,stroke:#f9ab00,color:#111
    classDef exc fill:#fce8e6,stroke:#ea4335,color:#111
    classDef note fill:#f1f3f4,stroke:#9aa0a6,color:#333
    class APIL,INFL,APPL,DOML,SHRL layer
    class UIL,GRPCL,ASPL,UIMA,UIWB,GWL,SHL,PKL,MCPL,CLDL exc
    class ENF note
```

---

## 3. The 29 functional groups, dependency / build order

The primary axis of the guide: every type lives in exactly one of 29 chapter groups, ordered roughly
**topologically**. Foundational, widely-depended-on concerns first (Result → domain blocks →
querying → events → CQRS → …), then the ASP.NET/UI/Aspire edges, then the ADC business modules, then
the late-added Common device-capability layer, the Common AI integration, the Common cloud provider
adapters and the test infrastructure.
An arrow points from a group to one that builds on it; only a selection of the dependencies is
drawn (most groups also use G01 directly, and the ADC application code uses G07), and some one-way
pairs also have uses in the other direction. A two-headed arrow marks a pair where
each group uses types of the other.

```mermaid
flowchart TD
    G01["G01 Result &amp; Error"]
    G02["G02 Domain Building Blocks"]
    G03["G03 Querying / Specifications"]
    G04["G04 Events + Outbox"]
    G05["G05 CQRS Pipeline"]
    G06["G06 Validation"]
    G07["G07 Persistence / EF Core"]
    G08["G08 Auth &amp; Authorization"]
    G09["G09 Caching"]
    G10["G10 Notifications"]
    G11["G11 Navigation Populators"]
    G12["G12 API Hosting / Mapping"]
    G13["G13 gRPC Contracts"]
    G14["G14 Module System / Composition"]
    G15["G15 Common UI Framework"]
    G16["G16 Aspire Orchestration"]

    subgraph ADCMOD["MMCA.ADC business modules (bounded contexts)"]
        direction TB
        G17["G17 Conference · Domain"]
        G18["G18 Conference · Application"]
        G19["G19 Conference · Infrastructure"]
        G20["G20 Conference · API / gRPC"]
        G21["G21 Conference · UI"]
        G22["G22 Engagement · bookmarks, check-in, points, tickets"]
        G23["G23 Engagement · live layer (polls, Q&amp;A)"]
        G24["G24 Identity module"]
        G25["G25 ADC Host / Shell / Composition<br/>(its types are the MAUI head)"]
    end

    G26["G26 Device Capability Layer<br/>(MMCA.Common, appended after the modules)"]
    G27["G27 Common AI Integration<br/>(MMCA.Common: AI packages with no layer dependency,<br/>plus the MCP endpoint over the API layer)"]
    G28["G28 Common Cloud Provider Adapters<br/>(MMCA.Common.Aws / .Azure / .Gcp, ADR-134)"]
    G29["G29 Testing &amp; Quality Infrastructure"]

    %% framework backbone
    G01 --> G02 --> G03
    G01 --> G06
    G02 --> G04
    G01 --> G05
    G04 <--> G05
    G06 <--> G05
    G09 <--> G05
    G03 --> G07
    G04 <--> G07
    G02 --> G08
    G05 --> G12
    G08 --> G12
    G03 <--> G11
    G07 --> G11
    G07 --> G10
    G14 --> G10
    G01 --> G13
    G07 <--> G14
    G12 --> G15
    G08 --> G15
    G15 <--> G26
    G08 --> G27
    G12 --> G27

    %% edges into composition + orchestration
    G05 --> G14
    G08 --> G14
    G12 --> G16
    G16 --> G13

    %% ADC builds on the framework
    G02 --> G17
    G17 --> G18
    G05 --> G18
    G18 --> G19
    G07 --> G19
    G27 --> G19
    G18 --> G20
    G13 --> G20
    G17 --> G21
    G15 --> G21
    G05 --> G22
    G17 --> G22
    G15 --> G22
    G13 --> G22
    G22 <--> G23
    G10 --> G23
    G08 --> G24
    G15 --> G25
    G21 --> G25
    G22 --> G25
    G24 --> G25
    G26 --> G25

    %% vendor adapters implement the provider-neutral Common abstractions
    G07 --> G28
    G10 --> G28
    G14 --> G28
    G16 --> G28

    %% everything is tested
    ADCMOD --> G29
    G16 --> G29
    G26 --> G29
    G27 --> G29
    G28 --> G29

    classDef fw fill:#e8f0fe,stroke:#4285f4,color:#111
    classDef adc fill:#e6f4ea,stroke:#34a853,color:#111
    classDef test fill:#f3e8fd,stroke:#a142f4,color:#111
    class G01,G02,G03,G04,G05,G06,G07,G08,G09,G10,G11,G12,G13,G14,G15,G16,G26,G27,G28 fw
    class G17,G18,G19,G20,G21,G22,G23,G24,G25 adc
    class G29 test
```

---

## 4. Core framework patterns, how the building blocks compose

The pattern-level view of the same backbone: the ideas the primer commits to and how they feed each
other. `Result` is the pervasive currency; DDD blocks produce domain events; events feed the outbox where
one is enabled; commands and queries flow through the decorator pipeline; persistence writes the
entity and its outbox rows in one transaction.

```mermaid
flowchart LR
    RESULT["Result / Error<br/>(railway, ADR-013)"]

    subgraph DDD["Domain-Driven Design (G02, G17)"]
        AGG["Aggregate root + child entities"]
        VO["Value objects + invariants (ADR-068)"]
        FACT["Factory methods → Result&lt;T&gt;"]
        DE["Domain events"]
    end

    SPEC["Specifications +<br/>dynamic query pipeline (G03)"]
    VALID["FluentValidation<br/>contracts (G06)"]

    subgraph CQRS["CQRS (G05, ADR-014)"]
        CMD["Commands (mutate)"]
        QRY["Queries (read)"]
        PIPE["Decorator pipeline"]
    end

    subgraph EVT["Events + Outbox (G04, ADR-003/100)"]
        OUTBOX["Transactional outbox<br/>(by default on unless the transport is in-process)"]
        BUS["IMessageBus<br/>(in-process / broker)"]
        INBOX["Consumer inbox (ADR-021)<br/>(broker transports)"]
    end

    PERSIST["Persistence / EF Core<br/>one context class per engine (G07)"]
    CACHE["ICacheService (G09, ADR-026)"]

    FACT --> RESULT
    AGG --> DE
    VO --> AGG
    CMD --> RESULT
    QRY --> RESULT
    VALID --> CMD
    VALID --> QRY
    CACHE -->|"opt-in query caching"| QRY
    CMD --> PIPE
    QRY --> PIPE
    PIPE --> PERSIST
    SPEC --> QRY
    SPEC --> PERSIST
    DE --> OUTBOX
    PERSIST -->|"same transaction"| OUTBOX
    OUTBOX --> BUS
    BUS --> INBOX

    classDef core fill:#e8f0fe,stroke:#4285f4,color:#111
    class RESULT,SPEC,VALID,PERSIST,CACHE core
```

---

## 5. Request lifecycle, the CQRS decorator pipeline ([ADR-014](https://ivanball.github.io/docs/adr/014-cqrs-decorator-pipeline.html))

Handlers are thin (one method); the concerns listed here are decorators, each wrapping the next. The
framework wraps each registered handler itself, and the two lists in `AddApplicationDecorators()` are
written outermost first, so they read in **execution order, which is load-bearing**: ViewAs →
FeatureGate → Authorization → Logging → Caching → Validating → Timeout → Transactional → Handler for
commands, and the same chain minus ViewAs and Transactional for queries (FeatureGate →
Authorization → Logging → Caching → Validating → Timeout → Handler). ViewAs refuses every command from
a read-only view-as caller ([ADR-137](https://ivanball.github.io/docs/adr/137-read-only-view-as-support-access.html)).
The Caching pair is in the chain only when the host calls `AddQueryCaching()`. A query is validated too, and
deliberately **inside** caching: a cached entry can only exist because the same query already passed
validation when that entry was produced. Authorization (keyed on
`IRequiresPermission`, resolved through `IPermissionRegistry`) sits outside caching deliberately, so
a denied request neither reads nor populates the cache; Timeout (keyed on `IHasTimeout`) links a
per-request budget token to the caller's. Marker interfaces on the command or query switch most
concerns on (`IFeatureGated`, `IRequiresPermission`, `IQueryCacheable`, `ICacheInvalidating`,
`IHasTimeout`, `ITransactional`), and the shipped `DecoratorPipelineOrderTestsBase`, subclassed by
ADC, Store and Helpdesk, pins the order rather than comments alone. A gRPC call does not pass the
controller or the idempotency filter below: it enters through its service class, and gets the pipeline
when that code calls a command or query handler.

```mermaid
flowchart TD
    HTTP["HTTP request"]
    BIND["Routing + model binding (G12)"]
    IDEMP["Idempotent action filter: dedup client retries<br/>(ADR-017, 24h replay by default, IDistributedLock guard)"]
    EDGE["Controller action<br/>maps request → command/query (G12)"]

    subgraph PIPELINE["Decorator pipeline (execution order, outermost→innermost)"]
        direction TB
        VAG["ViewAs: a read-only view-as caller is Forbidden<br/>(commands only, ADR-137)"]
        FG["FeatureGate: not found (404) if flag off (ADR-031)"]
        AZ["Authorization: IRequiresPermission via IPermissionRegistry,<br/>outside the cache, denied = Forbidden (ADR-020)"]
        LOG["Logging + RED metrics"]
        CA["Caching: opt-in per host, query results in,<br/>command invalidation after the handler (ADR-026)"]
        VA["Validating: FluentValidation (G06, commands and queries)"]
        TO["Timeout: IHasTimeout execution budget"]
        TX["Transactional: one DB transaction around the handler<br/>(ITransactional commands only)"]
        H["Concrete handler (one job)"]
    end

    DOMAIN["Domain: aggregate factory / behavior → Result&lt;T&gt;"]
    RESP["Result&lt;T&gt; → edge maps to HTTP/gRPC status (ADR-013)"]
    EXC["Exceptional path: ordered IExceptionHandler chain<br/>OperationCanceled, DbUpdate, Validation, Global<br/>(a host that calls the gRPC defaults adds one ahead of Global:<br/>an unreachable peer is a 503)<br/>→ RFC 9457 ProblemDetails (ADR-013)"]

    HTTP --> BIND --> IDEMP --> EDGE --> VAG --> FG --> AZ --> LOG --> CA --> VA --> TO --> TX --> H --> DOMAIN
    DOMAIN --> RESP
    H -.->|"thrown, not returned"| EXC

    classDef dec fill:#fef7e0,stroke:#f9ab00,color:#111
    class VAG,FG,AZ,LOG,CA,VA,TO,TX,H dec
```

---

## 6. Event-driven integration, outbox dual-dispatch ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html) / 010 / 021 / 100)

With the outbox on, an event an aggregate raises is captured into an `OutboxMessage` row **in the same
transaction** as the data (no dual-write bug). A local domain event that no handler in the host listens
to gets no row and no dispatch. The two event kinds then part ways: **local domain events** are
dispatched in-process by the interceptor right after the save (deferred until after the commit when a
transaction is open) and their outbox rows marked processed, while **integration events** an aggregate
raises are not dispatched by the interceptor: their rows stay unprocessed until the background
`OutboxProcessor` publishes them through `IMessageBus`, so the registered transport (in-process for a monolith, or
`BrokerMessageBus` over a framework-owned `IBrokerTransport` for extracted services: RabbitMQ and
PostgreSQL built in, Azure Service Bus and Amazon SQS from the cloud adapters, selected by
`MessageBus:Provider`,
[ADR-066](https://ivanball.github.io/docs/adr/066-broker-transport-selection.html) /
[118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html)) decides
delivery. The processor is also the safety net
for a local dispatch that failed. A handler that publishes an integration event itself calls
`IEventBus`: `BrokerEventBus` writes outbox rows and wakes the processor, and `InProcessEventBus`
dispatches in the same process, writing rows first only when the outbox is on. Every integration event
carries a `SchemaVersion`; consumers dedup by `MessageId` and consumer through the inbox, which is on by
default for a broker transport (`MessageBus:EnableInbox=false` turns it off) and never used in-process.
The outbox itself is not unconditional: `MessageBus:EnableOutbox` is a `bool?` that resolves an unset
value as "the provider is not in-process", so by default a single-process host dispatches every event
inside the process that raised it and runs neither `OutboxProcessor` nor `OutboxCleanupService`, while a broker
transport with the outbox explicitly disabled throws at registration
([ADR-100](https://ivanball.github.io/docs/adr/100-outbox-opt-in-resolved-from-messaging-mode.html)).
The EF model is the same either way, so flipping the flag is a restart and never a migration.

```mermaid
flowchart TD
    AGG["Aggregate raises IDomainEvent / IIntegrationEvent"]
    SAVE["SaveChangesAsync: DomainEventSaveChangesInterceptor"]
    EBUS["Second entry point: IEventBus from a handler<br/>InProcessEventBus dispatches, after writing rows if the outbox is on;<br/>BrokerEventBus writes the outbox and only signals the processor"]
    subgraph TXN["One DB transaction (per-service DB, ADR-006)"]
        ENTITY[("Entity rows")]
        OBX[("OutboxMessage rows<br/>(when the outbox is on)")]
    end
    DISP["IDomainEventDispatcher: in-process handlers<br/>(deferred until after commit in a transaction)"]
    PROC["OutboxProcessor: background, smart-wait poll,<br/>leased rows for replica scale-out,<br/>opt-in per-key ordered delivery via IHasOrderingKey,<br/>broker publish behind a circuit breaker (ADR-087),<br/>dead-letter on retry exhaustion, with list/replay<br/>through IOutboxAdministration"]
    BUS["IMessageBus: InProcessMessageBus or BrokerMessageBus<br/>over a native IBrokerTransport: RabbitMQ / PostgreSQL built in,<br/>Azure Service Bus / Amazon SQS from the cloud adapters (ADR-066/118)"]
    CONSUMER["IntegrationEventConsumer in the consuming service<br/>(UpcastingIntegrationEventConsumer for a retired contract)"]
    INBOX[("Inbox, on by default for a broker:<br/>dedup by MessageId + consumer (ADR-021)")]
    HANDLER["IIntegrationEventHandler"]

    AGG --> SAVE
    SAVE --> ENTITY
    SAVE -->|"same commit"| OBX
    SAVE -->|"local domain events<br/>(every event when the outbox is off)"| DISP
    EBUS --> OBX
    EBUS -->|"in-process transport"| DISP
    OBX -->|"unprocessed rows"| PROC
    PROC -->|"integration events"| BUS
    PROC -.->|"safety net for a failed local dispatch"| DISP
    BUS -->|"broker"| CONSUMER --> INBOX --> HANDLER
    BUS -.->|"in-process transport"| DISP
    SCHEMA["SchemaVersion + registered upcasters,<br/>applied on the consuming side (ADR-010/090)"] -.-> CONSUMER & DISP

    classDef evt fill:#e6f4ea,stroke:#34a853,color:#111
    class AGG,SAVE,EBUS,PROC,DISP,BUS,CONSUMER,HANDLER evt
```

---

## 7. Modular monolith → extractable services ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html) / 007 / 008 / 012)

Modules implement `IModule` and are discovered + Kahn-ordered by `ModuleLoader`
([ADR-059](https://ivanball.github.io/docs/adr/059-module-contract-and-composition.html)). The
**same module code** runs as a single monolith host or as N service processes behind a YARP gateway,
because application code talks to abstractions (`IEventBus`, and the service interfaces of a module's
Shared project, which a gRPC adapter can implement) and transport lives at the edges. MMCA.ADC has taken the second path all the way: its four modules each run as
their own service host under `Source/Services/` behind the Gateway, and no single all-modules host
exists. The Gateway's route-to-service map is YARP `ReverseProxy`
configuration, not `MapForwarder` code ([ADR-089](https://ivanball.github.io/docs/adr/089-gateway-topology-owned-by-configuration.html)),
and the Gateway also owns a small set of cross-cutting edge behaviors. Correlation, the edge rate
limiter and the downstream health checks come from `MMCA.Common.Aspire`; cluster defaults, trace
headers and per-route limits come from the dedicated `MMCA.Common.Gateway` package, whose
`AddMmcaGateway` registers services and maps nothing, so
`LoadFromConfig` and `MapReverseProxy` (and therefore the route table) stay with the host
([ADR-088](https://ivanball.github.io/docs/adr/088-gateway-edge-responsibilities.html)). Deploy A is
not hypothetical: it is what MMCA.Helpdesk (its Tickets and Identity modules in one API host) runs.

```mermaid
flowchart TD
    subgraph SRC["Same module code (IModule implementations)"]
        MC["ConferenceModule"]
        ME["EngagementModule"]
        MI["IdentityModule"]
        MN["NotificationModule"]
    end
    LOADER["ModuleLoader: discover + Kahn topological order (G14)"]

    MONO["Deploy A: single monolith host<br/>(all modules in one process)"]

    subgraph SERVICES["Deploy B: extracted services (what ADC runs)"]
        direction TB
        GW["YARP Gateway: edge kit from MMCA.Common.Aspire<br/>and MMCA.Common.Gateway (ADR-088),<br/>route map owned by config (ADR-089)"]
        SVC1["Conference service host"]
        SVC2["Engagement service host"]
        SVC3["Identity service host"]
        SVC4["Notification service host<br/>(SignalR hub + gRPC live-channel ingress)"]
        GW --> SVC1
        GW --> SVC2
        GW --> SVC3
        GW --> SVC4
    end

    SYNC["Sync calls: typed gRPC clients + .Contracts<br/>Result-over-the-wire (ADR-007)"]
    ASYNC["Async: outbox + IMessageBus over the broker (ADR-003/006)"]

    SRC --> LOADER
    LOADER --> MONO
    LOADER --> SERVICES
    SERVICES <-->|"gRPC"| SYNC
    SERVICES <-->|"events"| ASYNC
    NOTE["Transport is chosen in the host, not a rewrite (ADR-008/012)"]
    NOTE -.-> LOADER

    classDef mod fill:#e8f0fe,stroke:#4285f4,color:#111
    classDef dep fill:#e6f4ea,stroke:#34a853,color:#111
    class MC,ME,MI,MN mod
    class MONO,GW,SVC1,SVC2,SVC3,SVC4 dep
```

---

## 8. Persistence, database-per-service + polyglot engines ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html) / 018 / 030)

One sealed context class per engine (`SQLServerDbContext`, `PostgreSQLDbContext`, `SqliteDbContext`,
`CosmosDbContext`) over the abstract `ApplicationDbContext`, **one instance per database**. Each
entity is engine-agnostic; one `[UseDataSource(engine)]` attribute, on its config class or inherited
from an engine shim base such as `EntityTypeConfigurationSQLServer`, picks SQL Server, PostgreSQL ([ADR-113](https://ivanball.github.io/docs/adr/113-postgresql-as-a-first-class-engine.html)), Cosmos, or SQLite. Cross-source relationships degrade automatically (no
foreign key, no EF navigation); integration events through the outbox keep the sources consistent. Engine facts (relational or not, migrations, row-version
strategy, explicit-key inserts) come from one internal `IDataSourceEngine` per engine, looked up
through the static `DataSourceEngines.For(DataSource)` registry, so call sites read capabilities
instead of branching on the engine
([ADR-130](https://ivanball.github.io/docs/adr/130-per-engine-data-source-strategy.html)). Each
service self-applies its EF migrations at boot
([ADR-030](https://ivanball.github.io/docs/adr/030-startup-sole-migrator.html)).

```mermaid
flowchart TD
    ENTITY["Domain entity (plain class, no persistence choice)"]
    CFG["Per-entity configuration class, over EntityTypeConfiguration&lt;TEntity,TId&gt;"]
    ATTR["UseDataSource(engine) attribute, inherited from the shim"]
    REG["EntityDataSourceRegistry: maps each entity to its<br/>physical source, built on first access"]

    subgraph SHIMS["Engine shim base classes (one token = one engine)"]
        SQL["…SQLServer&lt;T,Id&gt;<br/>(every ADC, Store and Helpdesk config)"]
        PG["...PostgreSQL&lt;T,Id&gt;<br/>(first-class engine, ADR-113, no app config uses it)"]
        COS["…Cosmos&lt;T,Id&gt;<br/>(shipped, engine tested, no app config uses it)"]
        LITE["…Sqlite&lt;T,Id&gt;<br/>(shipped + tested, no app config uses it)"]
    end

    ENG["DataSourceEngines.For: one internal IDataSourceEngine<br/>per engine, capabilities not branches (ADR-130)"]

    subgraph DBS["Database-per-service (ADR-006)"]
        CTX1["SQLServerDbContext instance: Conference DB + outbox"]
        CTX2["SQLServerDbContext instance: Engagement DB + outbox"]
        CTX3["SQLServerDbContext instance: Identity DB + outbox"]
        CTX4["SQLServerDbContext instance: Notification DB + outbox"]
    end

    LOAD["INavigationPopulator: batch loading across sources (ADR-002)"]
    XSPEC["CrossSourceSpecification: resolves the principal keys first,<br/>then filters by foreign key"]
    MIG["Startup sole-migrator: DatabaseInitStrategy=Migrate (ADR-030)"]

    ENTITY --> CFG --> SQL & PG & COS & LITE
    SQL & PG & COS & LITE --> ATTR --> REG
    REG -->|"ADC: SQL Server"| DBS
    DBS -->|"FK dropped across sources: navigations"| LOAD
    DBS -->|"FK dropped across sources: filters"| XSPEC
    MIG -.-> DBS
    ENG -.->|"creates the contexts"| DBS
    ENG -.->|"migration policy"| MIG

    classDef p fill:#fef7e0,stroke:#f9ab00,color:#111
    class ENTITY,CFG,ATTR,REG,LOAD,XSPEC,MIG,ENG p
```

---

## 9. Authentication & Authorization stack

The auth concern (G08) spans token validation, session cookies, federated sign-in, password hashing,
brute-force protection, per-device refresh-session rotation and revocation, a cache-backed forgot/reset-password
vertical, and a layered authorization model: RBAC roles → opt-in permissions → resource ownership.

```mermaid
flowchart TD
    subgraph AUTHN["Authentication"]
        JWT["JWT bearer validation"]
        JWKS["JWKS / OIDC discovery: services that do not<br/>issue tokens fetch the public keys (ADR-004)"]
        COOKIE["HttpOnly session cookie + non-validating SSR scheme (ADR-022);<br/>ISessionCookieStore writes them server-side for the proxy (ADR-131)"]
        HASH["PBKDF2-HMAC-SHA512, versioned hash carrying its own<br/>work factor: 210k iters for new hashes, outdated<br/>records rehashed after sign-in (ADR-133)"]
        LOGIN["ILoginProtectionService: lockout per account and network,<br/>registration cap per IP (ADR-029)"]
        EXT["External sign-in: Google / GitHub / Apple or an<br/>OpenID Connect provider, behind a short-lived<br/>ExternalLogin cookie + single-use code (ADR-036/043)"]
        ROT["AuthenticationServiceBase decides who is signed in;<br/>IAuthSessionIssuer: 15-min access token +<br/>one refresh session per device, SHA-256 at rest,<br/>rotated with reuse detection (ADR-097);<br/>ITokenRefresher per head (ADR-051)"]
        RESET["Forgot/reset password: cache-backed single-use<br/>hashed token + email leg (ADR-091)"]
    end

    CU["ICurrentUserService / claims principal"]
    REV["SoftDeletedUserMiddleware: 401 for a soft-deleted caller,<br/>shared-cache marker first, then the database<br/>on the host that has Identity (ADR-047)"]

    subgraph AUTHZ["Authorization (layered)"]
        RBAC["RBAC roles (RoleValue base)"]
        PERM["HasPermission(x) attribute → permission policy:<br/>a role IPermissionRegistry maps to x,<br/>or a permission claim (ADR-020)"]
        OWN["OwnerOrAdminFilter / OwnershipHelper<br/>row-scope a single resource (ADR-033)"]
    end

    RL["Global rate limiter: per user, or per client address<br/>for anonymous callers; health and well-known<br/>paths and gRPC endpoints exempt (ADR-019, taught in G12)"]

    JWT --> CU
    JWKS --> JWT
    COOKIE --> CU
    LOGIN --> HASH
    RESET --> HASH
    HASH --> ROT
    EXT --> ROT
    ROT --> JWT
    CU --> RL --> REV
    REV --> RBAC --> PERM --> OWN

    classDef a fill:#fce8e6,stroke:#ea4335,color:#111
    class JWT,JWKS,COOKIE,HASH,LOGIN,EXT,ROT,RESET,REV,RBAC,PERM,OWN,RL a
```

---

## 10. Notifications, three channels behind one send pipeline ([ADR-024](https://ivanball.github.io/docs/adr/024-push-notifications.html) / [044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html))

One use case starts a send: `SendPushNotificationHandler` counts the recipients, saves one
`PushNotification` audit row (optionally scoped to an event via `ScopeKey`) and schedules delivery as an
internal command. `DeliverPushNotificationPageInternalCommandHandler` then works through the recipients
page by page: it writes a durable per-user inbox row, fires a transient SignalR push, and then an
OS-level native push that reaches a backgrounded or killed app. The inbox
is the source of truth, so both push legs are non-fatal: a failed SignalR send marks the audit row
failed; a failed native send is logged, and per-platform counts are recorded on the row when the sender
reports them. A recipient provider resolves who gets notified; the ADC Notification service maps the hub. Email is a **separate** framework leg
(`IEmailSender` / `SmtpEmailSender`) driven by its own handlers (Store order mail, and the framework's
password-reset, email-confirmation and sign-in-link mail), not something the push sender fans out to, and the same hub also carries [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)'s
deliberately non-durable live-channel events.

```mermaid
flowchart TD
    SRC["POST /Notifications by a holder of the<br/>notification-management permission"]
    UC["SendPushNotificationHandler: saves the audit row,<br/>schedules the first delivery page"]
    PAGE["DeliverPushNotificationPageInternalCommandHandler:<br/>one recipient page, three legs, then the next page"]
    RP["INotificationRecipientProvider: count and page the target users"]
    MAILSRC["Other use cases: order mail, password reset,<br/>email confirmation, sign-in link"]
    DURABLE[("UserNotification inbox: durable, persisted,<br/>source of truth, event-scoped via ScopeKey")]
    PUSH["IPushNotificationSender → SignalR<br/>transient, optional Redis backplane for scale-out"]
    NATIVE["INativePushSender → Azure Notification Hubs,<br/>Amazon SNS or Firebase adapter,<br/>best-effort, no-op by default (ADR-044)"]
    LIVE["ILiveChannelPublisher: ephemeral channel events,<br/>same hub, never persisted (ADR-039)"]
    EMAIL["IEmailSender / SmtpEmailSender: separate leg"]
    UIBELL["UI: notification bell / in-app inbox (G15)"]

    SRC --> UC --> PAGE
    RP -.-> UC
    RP -.-> PAGE
    PAGE --> DURABLE
    PAGE --> PUSH
    PAGE --> NATIVE
    MAILSRC -.->|"own handlers"| EMAIL
    LIVE -.->|"same NotificationHub"| PUSH
    DURABLE --> UIBELL
    PUSH --> UIBELL

    classDef n fill:#e6f4ea,stroke:#34a853,color:#111
    class SRC,RP,UC,PAGE,MAILSRC,DURABLE,PUSH,NATIVE,LIVE,EMAIL,UIBELL n
```

---

## 11. UI, write-once render everywhere + i18n + theming

In ADC and Store a page is authored **once** as a Razor component in a per-module UI library
(Helpdesk has a web head only and keeps its pages in it); both the Blazor web host
(Server + WASM) and the .NET MAUI host reference the same libraries, so it renders across Web,
Android, iOS, macOS, Windows. The ADC and Store web heads declare `InteractiveAuto` once, on the root router, with
prerendering left on ([ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html)),
so no page carries its own `@rendermode`; Helpdesk's web head uses `InteractiveServer` the same way. Each device capability is its own contract
in `MMCA.Common.UI` with a safe default implementation, most with a MAUI-native adapter and some with
a browser-JS one, chosen at DI composition time ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html), taught in
G26). Culture cookie + `IStringLocalizer` drive i18n ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)); `ThemeService`
drives day/dark ([ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)). Each ADC and Store
module's UI plugs into one shared shell by contributing navigation and routes through `IUIModule`
([ADR-067](https://ivanball.github.io/docs/adr/067-ui-module-shell-composition.html)). Every
Blazor Web host built with `AddMmcaBlazorWebHost` (ADC and Store) also runs the same-origin API proxy of
`MMCA.Common.UI.Web`, which serves `/api/**` (the default prefix) on the UI host's own origin and forwards to the gateway through YARP with the bearer read from the
HttpOnly session cookie
([ADR-131](https://ivanball.github.io/docs/adr/131-same-origin-api-proxy.html)).

```mermaid
flowchart TD
    PAGE["Razor component authored once<br/>(per-module .UI library, e.g. EventList.razor)"]
    COMMONUI["MMCA.Common.UI: MudBlazor building blocks,<br/>DataGridListPageBase + EntityServiceBase client<br/>data access, common pages/services (G15, ADR-094)"]
    SHELL["Shared shell + MainLayout: modules contribute<br/>nav + routes via IUIModule (ADR-067)"]

    subgraph HOSTS["Same UI libraries referenced by both hosts (ADC, Store)"]
        WEB["Web host: Blazor Server + WebAssembly"]
        MAUI["MAUI host: BlazorWebView"]
    end

    subgraph TARGETS["Renders on"]
        BROWSER["Web browser"]
        AND["Android"]
        IOS["iOS"]
        MAC["macOS"]
        WIN["Windows"]
    end

    I18N["i18n: culture cookie, then the browser languages<br/>(stored choice, then device language on MAUI) →<br/>IStringLocalizer + .resx; edge errors localized by Error.Code (ADR-027)"]
    THEME["ThemeService drives MudThemeProvider IsDarkMode;<br/>cookie, localStorage, native store on MAUI,<br/>PreferredTheme on the profile (ADR-028)"]
    CSP["Security headers + pluggable CSP (ADR-023)"]
    RM["Render mode: InteractiveAuto on the root router,<br/>prerender on (ADR-056)"]
    CAP["Device capability contracts in MMCA.Common.UI:<br/>browser-JS, inert fallback and MAUI-native adapters<br/>chosen per host at DI time (ADR-042, G26)"]
    BFF["Same-origin API proxy, MMCA.Common.UI.Web:<br/>/api/** forwarded to the gateway via YARP,<br/>bearer from the HttpOnly cookie (ADR-131, G15)"]

    PAGE --> COMMONUI
    COMMONUI --> WEB
    COMMONUI --> MAUI
    WEB --> BROWSER
    MAUI --> AND & IOS & MAC & WIN
    SHELL -.-> COMMONUI
    I18N -.-> COMMONUI
    THEME -.-> COMMONUI
    CSP -.-> WEB
    RM -.-> WEB
    COMMONUI --> CAP
    CAP -.->|"browser + fallback adapters"| WEB
    CAP -.->|"MMCA.Common.UI.Maui adapters"| MAUI
    WEB -.->|"browser API calls"| BFF

    classDef u fill:#f3e8fd,stroke:#a142f4,color:#111
    class PAGE,COMMONUI,SHELL,WEB,MAUI,CAP,BFF u
```

---

## 12. ADC business modules, bounded contexts end-to-end

Conference, Engagement and Identity are vertical slices through all layers. Conference is large enough to split across
five chapters (G17-G21); Engagement takes two (G22 the bookmark, ticket, QR badge
check-in and points slices, [ADR-072](https://ivanball.github.io/docs/adr/072-qr-badge-check-in-and-points.html); G23 the
conference-day live layer); Identity is one (G24); Notification has no Domain,
Infrastructure or UI project of its own: it is a thin host over the Common notifications capability,
taught in G10. Dotted
arrows are run-time calls: an integration event points at its consumer, a REST or gRPC arrow at the
service called.

```mermaid
flowchart LR
    subgraph CONF["Conference (G17-G21)"]
        direction TB
        C_D["Domain: Event/Session/Speaker/Category/Question/<br/>Sponsor/Activity/Partner aggregates,<br/>SessionAsset and SessionAiScore"]
        C_A["Application: CQRS handlers, validators, DTOs, Sessionize import, analytics"]
        C_I["Infrastructure: EF configs, seeding,<br/>Sessionize client, AI session scoring"]
        C_P["API + .Contracts gRPC + extractable service host"]
        C_U["UI: Blazor pages + services"]
        C_D --> C_A --> C_I --> C_P
        C_U -.->|"REST through the Gateway"| C_P
    end

    subgraph ENG["Engagement (G22-G23)"]
        direction TB
        E["G22: UserSessionBookmark, Ticket, CheckIn/AttendeeBadge<br/>and PointsEntry/LeaderboardOptIn aggregates → use cases →<br/>persistence → API/contracts/service → feedback, ticket,<br/>check-in and leaderboard UI"]
        EL["G23 live layer: LivePoll + SessionQuestion aggregates,<br/>voting, moderated Q&amp;A, Happening Now / presenter UI"]
        E --> EL
    end

    subgraph IDN["Identity (G24)"]
        direction TB
        I["User aggregate → sign-in, password, delete, export →<br/>persistence → API/contracts/service →<br/>profile and administration UI"]
    end

    subgraph NOT["Notification (G10 host)"]
        direction TB
        N["Thin module host over the Common notifications capability"]
    end

    HOST["ADC Host / Shell / Cross-module composition (G25)"]

    CONF --> HOST
    ENG --> HOST
    IDN --> HOST
    NOT --> HOST

    IDN -.->|"events: UserRegistered, UserDeleted"| CONF
    IDN -.->|"events: UserRegistered, UserEmailVerified, UserDeleted"| ENG
    CONF -.->|"events: SpeakerLinkedToUser, SpeakerUnlinkedFromUser"| IDN
    CONF -.->|"events: SessionFeedbackSubmitted, EventFeedbackSubmitted"| ENG
    ENG -.->|"event: TicketHolderInvited"| IDN
    ENG -.->|"event: OutputCacheEvictionRequested"| CONF
    ENG -.->|"gRPC: bookmark + event-live validation"| CONF
    CONF -.->|"gRPC: bookmark counts, verified participants"| ENG
    ENG -.->|"gRPC: live-channel push"| NOT
    ENG -.->|"gRPC: verified user lookup"| IDN
    NOT -.->|"gRPC: attendee recipients"| IDN
    NOT -.->|"gRPC: event-live validation"| CONF
    IDN -.->|"gRPC: data export"| CONF
    IDN -.->|"gRPC: data export, ticket invitations"| ENG
    IDN -.->|"gRPC: data export"| NOT

    classDef adc fill:#e6f4ea,stroke:#34a853,color:#111
    class C_D,C_A,C_I,C_P,C_U,E,EL,I,N,HOST adc
```

---

## 13. The ADRs, grouped by theme

Every ADR in `Website/docs-src/adr/`, clustered by the concern it governs. That directory's
[`README.md`](https://ivanball.github.io/docs/adr/) is the canonical index and owns the count and
range; this map only regroups it. (Five are struck through there: 011 superseded by 027, 032 by
102, 050 by 097, 052 by 121, and 102 by 133. They stay on this map because they still explain how the
record that replaced each of them came about.)

```mermaid
mindmap
  root(("ADRs by theme"))
    Domain and errors
      013 Result pattern
      005 Soft-delete vs erasure
      001 Manual DTO mapping
      048 Primitive identifier aliases
      085 Identifier aliases revisited
      068 Value objects as validated primitives
      104 Plain enums by default, smart enum opt-in
      115 Strongly typed identifiers opt-in
      128 Time as an input
      129 Tactical aggregate contract
    CQRS and events
      014 CQRS decorator pipeline
      003 Outbox dual-dispatch
      100 Outbox resolved from the messaging mode
      010 Integration event schema versioning
      090 Event upcaster registration
      021 Consumer inbox idempotency
      066 Broker transport selection
      087 Broker poison-message handling
      083 CRUD lifecycle event taxonomy
      054 Saga compensation and reconciliation
      086 Orchestrated process manager deferred, 143 covers one-aggregate flows
      052 Background job execution superseded by 121
      074 Recurring job scheduler
      107 Transaction execution contract
      114 Internal commands as a durable job queue
      118 Message transport library policy
      121 Ephemeral in-process work queue
      126 Event sourcing not adopted
      127 Actor model not adopted
      142 Outbound webhooks
      143 Process-manager primitive
    Notifications and real time
      024 Two-channel notifications
      039 Live channel push
      044 Native push delivery
    Data and persistence
      006 Database-per-service
      018 Polyglot persistence
      030 Startup sole-migrator
      002 Navigation populators
      035 Optimistic concurrency via RowVersion
      055 Repository and specification contract
      095 Uniqueness under soft delete
      037 Field-level encryption at rest
      045 Managed file storage and avatars
      057 Expand and contract schema gate
      073 Multi-tenancy model
      075 Audit trail
      076 Data-subject export
      113 PostgreSQL as a first-class engine
      119 Restrict delete by default
      125 Parameterized SQL only
      130 Per-engine data source strategy
      148 Model contributors for optional tables
    Services and transport
      007 gRPC extraction
      008 Service-extraction topology
      089 Gateway topology as configuration
      088 Gateway edge responsibilities
      012 gRPC host transport
      009 Resilience and RTO/RPO
      059 IModule contract and composition
      134 Cloud-neutral core with vendor adapters
      135 Application namespace for shared keyspaces
    Security and auth
      004 JWKS token validation
      020 Permission-based authz
      022 Session-cookie auth
      029 Brute-force protection
      133 Versioned password hash work factor
      102 PBKDF2-only password hashing superseded by 133
      032 Password hashing superseded by 102
      033 Resource-ownership authz
      019 Rate limiting
      023 Security headers and CSP
      036 External OAuth login
      047 Soft-deleted-user session revocation
      097 Multi-device refresh sessions
      050 JWT and rotating refresh token superseded by 097
      051 Client auth token lifecycle
      091 Cache-backed password reset
      069 Shared data-protection key ring
      082 Two-tier CORS posture
      061 Runtime secret management
      116 Identity completions as opt-in bases
      122 Dev-only relaxations fail closed
      137 Read-only view-as support access
      139 Passkeys opt-in sign-in
      140 Machine clients via client credentials
      149 Crypto agility for token signing
      150 Authenticated origin on background hops
    API edge
      017 Request idempotency
      031 Feature-flag management
      034 Generic entity controllers
      099 Generic write-side entity commands
      079 Shared HTTP middleware pipeline
      040 Authenticated output caching
      046 HTTP API versioning
      078 CSV export endpoint
      084 Stripe webhook ingress
      145 Opt-in cursor paging
    AI and model clients
      111 AI session scoring governance
      120 Governed chat client boundary
      138 MCP endpoint over module queries
    App features
      112 Catalog-owned effective pricing
      123 Speaker session materials
    Runtime and operations
      025 Startup warm-up and readiness
      070 Fail-fast configuration contract
      026 Two-tier caching
      077 HybridCache substrate
      041 Observability and telemetry
      098 Aspire for orchestration, not testing or dashboards
      062 SLO alerting as code
      064 Deploy recency gates
      080 Rollout and revision rollback
      081 Cost baseline deploy gate
      093 Container image posture
      096 Best-effort side-effect contract
      108 Distributed lock primitive
    Front-end
      027 Multi-locale i18n
      028 Day and Dark theme
      056 Blazor render-mode strategy
      067 UI module shell composition
      094 Client entity data access
      063 Accessibility conformance gate
      092 Web vitals budget gate
      011 en-US-only i18n superseded by 027
      124 Server-rendered UI host as a hardened edge
      131 Same-origin API proxy
      136 Installable web app and service worker
      144 Offline writes and delta reads
      146 UI page bases and list shell
    Mobile and device
      042 Device capability abstraction
      043 Mobile deep links and native OAuth callback
      071 Barcode scanning and QR display
      072 QR badge check-in and points
    Governance
      015 Architecture fitness functions
      016 Lockstep package versioning
      038 Supply-chain provenance
      049 Library ConfigureAwait policy
      053 Dual-registry package publishing
      101 MMCA.Common metapackage for the Core 6
      058 Runtime conformance suites as a package
      103 bUnit component-test tier as a package
      065 Scaffolding templates
      060 Performance-regression gate
      105 Data residency as a build gate
      106 Extension members as the public DI surface
      109 Feature-by-folder layout
      110 Rubric v2 at 34 categories
      117 AppHost integration-test base
      132 Build strictness and analyzer policy
      141 Two framework lines from one tree
      147 Risk ratchets and traceability gates
```

---

## 14. The 34-category evaluation rubric

The lens the guide tags code against (`[Rubric §N]`). Scored on two axes: **Maturity** (0-4, process)
and **Implementation** (0-10, substance). Three parts.

```mermaid
mindmap
  root(("34-category rubric"))
    Part A App and Backend 1-17
      1 SOLID
      2 Design Patterns
      3 Clean Architecture
      4 Domain-Driven Design
      5 Vertical Slice
      6 CQRS and Event-Driven
      7 Microservices Readiness
      8 Data Architecture
      9 API and Contract Design
      10 Messaging and Integration
      11 Security
      12 Performance and Scalability
      13 Observability
      14 Testability
      15 Code Quality
      16 AI-Native Architecture
      17 DevOps and Deployment
    Part B Front-End and UI 18-28
      18 UI Architecture
      19 State Management
      20 Design System and Theming
      21 Accessibility
      22 Responsive and Cross-Device
      23 Front-End Performance
      24 Forms and UX Safety
      25 Navigation and IA
      26 Front-End Security
      27 Internationalization
      28 Front-End Testing
    Part C Ops and Governance 29-34
      29 Resilience and Continuity
      30 Compliance and Privacy
      31 Cost Efficiency and FinOps
      32 Dependency and Supply-Chain
      33 Developer Experience
      34 Architecture Governance
```

---

## 15. How the axes fit together (reading map)

The guide is organized on **two axes at once**. This ties the diagrams above back to the guide's
navigation.

```mermaid
flowchart TD
    PRIMER["Primer: cross-cutting concepts, stack, conventions, rubric (taught once)"]

    subgraph AXIS1["Primary axis: functional groups (G01-G29)"]
        FW["Framework groups G01-G16 (MMCA.Common)"]
        ADCG["ADC module groups G17-G25"]
        CAPG["Device capability layer G26 (MMCA.Common, appended late)"]
        AIG["Common AI integration G27 (MMCA.Common, appended late)"]
        CLDG["Common cloud provider adapters G28 (MMCA.Common, appended late)"]
        TESTG["Testing G29"]
        FW --> ADCG --> CAPG --> AIG --> CLDG --> TESTG
    end

    AXIS2["Secondary axis: dependency Level within each group<br/>(lower levels first, so most first-party deps come<br/>before the types that use them)"]

    LENS["Rubric §1-§34 tags woven inline + ADR-NNN cross-refs"]
    DEVOPS["DevOps chapters: CI/CD · IaC · Aspire · runbooks · testing"]

    PRIMER --> AXIS1
    PRIMER --> LENS
    AXIS1 --> AXIS2
    AXIS1 --> DEVOPS

    classDef m fill:#e8f0fe,stroke:#4285f4,color:#111
    class PRIMER,FW,ADCG,CAPG,AIG,CLDG,TESTG,AXIS2,LENS,DEVOPS m
```

---

### Notes on fidelity

- Group-to-group arrows in §3 show the **dominant** "builds on" direction from the charters and Level
  ranges in [`00-group-taxonomy.md`](00-group-taxonomy.md); the guide allows forward references where
  functional cohesion outranks strict layering, so a few minor edges are omitted for readability.
- **GNN here is the chapter number** (`group-NN-*.md`), the numbering the index and the reading paths
  use. [`00-group-taxonomy.md`](00-group-taxonomy.md) still carries the original classification ids
  for the chapters inserted later (its G26 is the live layer, chapter 23; its G23 and G24 are
  Identity and the ADC host, chapters 24 and 25; its G27 is the device capability layer, chapter 26;
  its G28 is Common AI integration, chapter 27; its G29 is the Common cloud provider adapters,
  chapter 28; its G25 is testing, chapter 29), so match that table by chapter filename rather than by
  its id.
- Pattern diagrams (§4-§12) reflect the mechanisms as taught in the corresponding `group-NN-*.md`
  chapters and the ADRs named in [`00-primer.md`](00-primer.md).
- The manifest lists 91 dependency cycles (SCCs). The largest, the 24-member cycle around
  `ApplicationDbContext`, its interceptors and conventions and the data-source engines, has 22 members
  in G07 and two, `InProcessDispatch` and `OutboxFinalizer`, in G04. Many others sit inside a single
  group (e.g. the `Event` aggregate cycle in G17, the `LivePoll` ↔ `LivePollOption` cycle in the live-layer
  chapter); they are not drawn as separate nodes here.
