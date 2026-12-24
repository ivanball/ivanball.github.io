# Observability by Default: OpenTelemetry and Azure Monitor in MMCA

> Series: MMCA.Common · Article #48 (deep-dive) · Pillar P2/P3 · Group G16 · Rubric §13 · ADR-041, ADR-062 ·
> Status: grounded in `Website/docs-src/adr/041-observability-and-telemetry.md`,
> `Website/docs-src/adr/062-slo-alerting-as-code.md`,
> `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs` (`AddServiceDefaults`),
> `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs` (`ConfigureOpenTelemetry`,
> `ConfigureMetrics`, `ConfigureAspNetCoreMetrics`, `AddOpenTelemetryExporters`, `TryGetTraceSampleRatio`,
> `IsInstrumentationDisabled`, `IsInstrumentationEnabled`, `IsProbeTelemetryFilterEnabled`),
> `MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs` (`AddAzureMonitorExporter`),
> `MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs` (`AddMmcaServiceHost`),
> `MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`,
> `MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`, `MMCA.Common.Infrastructure/Messaging/BrokerWire.cs`,
> `MMCA.Common.Aspire/Telemetry/OutboxPollFilterProcessor.cs`,
> `MMCA.Common.Application/UseCases/Decorators/CqrsMetrics.cs`,
> `MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxMetrics.cs`,
> `MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandMetrics.cs`,
> `MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs`,
> `MMCA.Common.Infrastructure/Scheduling/SchedulerMetrics.cs`,
> `MMCA.Common.Infrastructure/Messaging/BrokerMetrics.cs`, `MMCA.Common.API/Caching/OutputCacheMetrics.cs`,
> `MMCA.Common.API/Concurrency/ConcurrencyConflictMetrics.cs`,
> `MMCA.Common.Application/Services/BestEffort.cs`, `MMCA.Common.Mcp/McpToolAudit.cs`,
> `MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningMetrics.cs`,
> `MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs` (and its `.Fetch`, `.Retry`,
> `.Dispatch` partials), the `Governance/Telemetry` fitness tests in `MMCA.Common.Architecture.Tests`,
> `MMCA.ADC/infra/main.bicep`,
> `MMCA.Store/infra/main.bicep`,
> `Website/docs-src/onboarding/group-16-aspire-orchestration.md`, and the §13 row of
> `Website/docs-src/governance/ArchitectureEvaluationCriteria.md`. No em dashes.

**Subtitle:** Auto-instrumentation gives you HTTP and runtime signals for free, but it is blind to the
two paths that carry almost all of your framework's own work: the CQRS pipeline and the outbox. Here is
how one shared hosting call wires OpenTelemetry logs, metrics, and traces, ships to the Aspire dashboard
locally over OTLP and to Azure Monitor in the cloud through one explicit adapter call, and filters idle
poll and probe spans so telemetry does not quietly become your biggest cloud line item.

---

You split the monolith into a handful of services, wire up OpenTelemetry because that is what you are
supposed to do, deploy, and open the dashboard. HTTP spans are there. Runtime counters are there. Then
someone asks the two questions that actually matter in an incident: "how long is this command taking and
how often is it failing" and "is the outbox dead-lettering." And you realize the traces cannot answer
either one.

That is not a gap in your setup. It is the ceiling of auto-instrumentation. The ASP.NET Core, `HttpClient`,
and .NET-runtime instrumentations give you generic transport and process signals, but they are structurally
blind to the two paths that carry almost all of a CQRS-and-outbox framework's real work: the use-case
pipeline and the background message drain. Nobody instruments those unless the framework does it for them.

And then the first Application Insights bill arrives. A deployed fleet polls every relational outbox table
around the clock, and if every idle poll ships a span (plus the SqlClient child the Azure Monitor distro
attaches to it), steady-state nothing becomes the loudest thing in your telemetry. Full-fidelity tracing
is already the single largest observability line item; idle polling piles on top of it.

MMCA.Common treats observability as a hosting-layer default: one call on the host builder, and every
service in the model gets the same logs, metrics, and traces, the same framework-specific instrumentation
where auto-instrumentation is blind, and the same cost knobs, each with a deliberate default that a typo
cannot flip.

## Why it matters

Observability is the category you do not miss until production, and by then retrofitting it is expensive.
The rubric names the bar directly: structured logging with correlation IDs across boundaries, distributed
tracing and RED metrics wired to a backend, health checks for orchestrators, and (the part most teams
skip) deliberate noise control so high-volume low-value telemetry does not run up the bill
(`ArchitectureEvaluationCriteria.md:408-413`). It is a weight-2 category (`:421`).

Two forces pull against each other here. You want enough signal to operate the system, and you do not want
the signal to cost more than the system. Most teams pick one end: they either instrument everything at full
fidelity and get a telemetry invoice that rivals compute, or they trim so hard that an incident becomes a
guessing game. The interesting engineering is in wiring the useful signal by default while making the
expensive fidelity a knob you turn per host, not a rewrite.

The other reason it matters: in a modular monolith that extracts into services (ADR-008), the same
telemetry has to make sense whether a request stays in one process or crosses a gateway and three service
hosts. If observability is bolted on per app, it drifts. If it lives in the shared hosting defaults, every
host, in-process or extracted, tells the same story the same way.

## The MMCA answer: one call, one baseline, on every host

Every framework-consuming host reaches `AddServiceDefaults()` before anything module-specific, and that
method calls `ConfigureOpenTelemetry()` (`Extensions.cs:45`, the call at `:47`). The service hosts get there
through one composed start-up call, `AddMmcaServiceHost` (for example `MMCA.ADC.Conference.Service/Program.cs:88`
and `MMCA.Store.Catalog.Service/Program.cs:33`), which runs `AddCommonSerilog` and then `AddServiceDefaults`
(`ServiceHostBuilderExtensions.cs:84-85`): Serilog has to come first so the OpenTelemetry logging provider
registered by `AddServiceDefaults` joins the same logging factory (`:83`). The web UIs reach it through
`AddMmcaBlazorWebHost` (`BlazorWebHostExtensions.cs:85`), and the two gateways call `AddServiceDefaults()`
directly (`MMCA.ADC.Gateway/Program.cs:77`, `MMCA.Store.Gateway/Program.cs:69`). So a host opts in once and
every project in the Aspire model inherits the identical telemetry pipeline. There is no per-app
ServiceDefaults copy: all four ADC services, all three Store services, both gateways and both web UIs
consume this one implementation.

`ConfigureOpenTelemetry` (`Extensions.Telemetry.cs:120`, in the partial `Extensions` file that holds all of
the telemetry wiring) does four things.

**It wires logging, metrics, and tracing.** Logs go through the OpenTelemetry logger with
`IncludeFormattedMessage` and `IncludeScopes` on (`Extensions.Telemetry.cs:122-126`) so a scope carries its
structured state. The metrics half is a separate private method, `ConfigureMetrics`
(`Extensions.Telemetry.cs:293`, called through a one-line lambda at `:129`), and it starts with the ASP.NET
Core instrumentation through `ConfigureAspNetCoreMetrics` (called at `:295`, declared at `:390`), which is
on unless a cost knob below drops it. Tracing adds five activity sources in two calls: the host's own
application name and the four framework sources of the public `FrameworkActivitySourceNames` list
(`:132-133`, the list at `:87-93`, among them `MMCA.Common.Messaging`, the broker transport's source,
`BrokerWire.cs:19`), and then ASP.NET Core and `HttpClient` instrumentation (`:153-156` or `:160-161`,
depending on a knob below). That is the free auto-instrumentation floor plus the framework's own sources.

**It instruments only where auto-instrumentation is blind.** Thirteen framework-owned meters carry custom
signals, named by literal string in one public list, `FrameworkMeterNames` (`Extensions.Telemetry.cs:59-74`),
because the Aspire package deliberately has no project reference to the assemblies that define them:

- The CQRS pipeline publishes RED metrics through a single meter `MMCA.Common.Cqrs`
  (`CqrsMetrics.cs:33`): two duration histograms, `cqrs.command.duration` (`CqrsMetrics.cs:38-41`) and
  `cqrs.query.duration` (`:44-47`), both in milliseconds, recorded by the logging decorators and tagged by
  the operation name and an `outcome` tag. A generic entity read that no handler asked for lands in the query
  histogram too, named `read:{Entity}.{Operation}` (`EntityQueryService.Telemetry.cs:37`). Count gives rate, the tag gives errors, the histogram gives
  duration. RED falls out of a pipeline layer that already exists (the logging decorator), so there is no
  per-handler discipline to keep up. The same meter carries `cqrs.query.cache.hit` and
  `cqrs.query.cache.miss` counters (`:46-55`), recorded by the caching query decorator, so a hit ratio per
  query is chartable off the same subscription, plus two short-circuit counters recorded by the
  authorization and timeout decorators: `cqrs.authorization.denied.count` (`:58-61`) and `cqrs.timeout.count`
  (`:64-67`), both tagged `request_type`, so a permission denying more traffic than expected or a handler
  that keeps exhausting its execution budget is visible as a metric rather than only as a client-side error
  rate.
- The outbox owns a meter `MMCA.Common.Outbox`, declared with all of its instruments in a dedicated
  `OutboxMetrics` class rather than in the processor (`OutboxMetrics.cs:16`, meter name at `:19`, meter at `:21`), and it carries
  five: a dead-letter counter `outbox.dead_letter.count` (`:41-44`), a success counter
  `outbox.processed.count` (`:47-50`), an end-to-end dispatch-lag histogram in seconds (`:57-60`), an
  `ObservableGauge` for pending depth (`:75-79`) published each cycle from the depth the processor observed
  (`OutboxProcessor.cs:177`), and a second gauge, `outbox.oldest_pending.age` in seconds tagged
  `data_source` (`:98-102`, fed by `SetOldestPendingAge` at `:115`). The two say different things: the
  histogram reports how late the messages that did get delivered were, the age gauge reports how late a
  backlog already is while it is still stuck, which is the number an alert on a wedged outbox fires on
  (`:81-86`). The dead-letter counter has two increment sites, tagged `event_type` and `reason`: an
  unresolvable event type (`OutboxProcessor.Retry.cs:130-134`, reason `type_unresolvable`; a row on its first
  attempt is retried once as transient before that unless the host set `MaxRetries` to 1, `:118-125`)
  and an exhausted retry budget (`:80-84`, reason `retries_exhausted`). The same activity source emits outbox spans
  (`OutboxProcessor.cs:109`).
- The durable internal-command queue owns `MMCA.Common.InternalCommands`
  (`InternalCommandMetrics.cs:21`, meter at `:23`) with the same shape one drain over a table needs:
  processed, failed and dead-letter counters (`:39`, `:49`, `:59`), a duration histogram (`:68`), a
  schedule-lag histogram (`:77`), a pending-depth gauge (`:94`) and an oldest-due-age gauge (`:106`), plus
  five per-lane instruments: short-circuited, released and receiver-cooldown counters (`:130`, `:139`,
  `:145`) and a lane pending-depth and a lane oldest-due-age gauge (`:154`, `:161`). It is Article 51's
  subject; here it matters because it is the second background drain the trace filter has to know about.
- The API idempotency filter owns a meter `MMCA.Common.Idempotency` (`IdempotencyMetrics.cs:19`) with
  three counters: `idempotency.replayed` (`:41-44`), `idempotency.conflict` tagged by kind (`:46-49`, the
  tag at `:37`), and `idempotency.degraded` (`:51-54`) for a request that ran without the guarantee because the cache or lock
  faulted.
- The API's optimistic-concurrency handling owns `MMCA.Common.Persistence` (`ConcurrencyConflictMetrics.cs:27`)
  with one counter, `persistence.concurrency.conflict` tagged `entity_type` (`:37-40`, the tag at `:33`),
  recorded at the two places a request turns a `DbUpdateConcurrencyException` into a response (a 412 under
  an explicit `If-Match`, a 409 everywhere else), so each conflict is counted once (`:14-17`). No alert
  ships on it: a sustained rate on one entity type points at contended rows, which is a design question,
  not an incident (`:20-21`).
- The authentication service owns `MMCA.Common.Auth` (`AuthenticationServiceBase.cs:224`, meter at `:253`),
  whose `mmca.auth.signin` counter (`:256-258`) carries the password sign-in outcomes
  (`Extensions.Telemetry.cs:51`), beside a `mmca.auth.refresh_reuse` counter (`:287-288`). Two more
  classes create instruments under the same meter name: `LoginProtectionService.cs:59` (`mmca.auth.lockout`,
  `:68`) and `AdminActionMetrics.cs:20` (`mmca.auth.admin_action`, `:46`).
- The recurring job scheduler (ADR-074) owns a meter `MMCA.Common.Scheduler`
  (`SchedulerMetrics.cs:19`, meter at `:21`) with three instruments: a `scheduler.job.runs` counter tagged
  by job name and by outcome, Succeeded, Failed or Skipped (`:28-31`), a `scheduler.job.duration`
  histogram in seconds measured around the job's own execution (`:39-42`), and a `scheduler.job.lag`
  histogram in seconds between an occurrence becoming due and actually starting (`:51-54`), which is the
  number that answers "is the scheduler keeping up." A host that never enables the scheduler simply
  publishes nothing on that meter, so the subscription costs it nothing.
- Background hops that check a message's origin signature count each check on
  `MMCA.Common.OriginSigning` (`OriginSigningMetrics.cs:12`) with one counter, `mmca.origin.verifications`
  (`:22-25`), tagged `hop` (broker, outbox, internal-command), `outcome` (verified, unsigned, malformed,
  unknown-key, mismatch) and `action` (accepted, rejected) (`:17-19`); a non-zero unsigned or mismatch rate
  after a rollout's cutoff is the signal to look at (`:19-20`).
- Five more meters cover paths a host opts into. The
  framework's native broker transport owns `MMCA.Common.Broker` (`BrokerMetrics.cs:23`, ADR-118) with four
  instruments: `broker.fault.count` (`:32-35`), tagged `event_type` and `queue`, for messages that exhausted
  their in-process retries and second-level redeliveries and were dead-lettered (`:27-31`), which is the
  natural alert target for consumer health; `broker.settle.failure.count` (`:44-47`), tagged `transport` and
  `queue`, for messages whose ack, delete, redelivery or dead-letter write did not go through after the
  pipeline decided (`:37-43`); a `broker.dead_letter.depth` gauge (`:54-57`), recorded on each retention
  sweep by a transport that keeps its own dead-letter store (`:49-53`); and `broker.circuit.open.count`
  (`:66-69`), tagged `event_type`, for outbox publishes the open circuit breaker rejected before they ever
  reached the broker. The opt-in MCP endpoint owns `MMCA.Common.Mcp` (`McpToolAudit.cs:31`) with one
  counter, `mmca.mcp.tool.calls` (`:50-53`), tagged `tool` and `outcome` (completed, tool error, exception,
  or the refusal code). The output-cache eviction consumer owns `MMCA.Common.OutputCache`
  (`OutputCacheMetrics.cs:19`) with one counter, `cache.eviction.failed` (`:29-32`) tagged `cache_tag`: a
  non-zero rate means this host is still serving cached responses it was told to drop, so it is the alert
  target for cross-service cache coherence. Best-effort side effects own `MMCA.Common.BestEffort`
  (`BestEffort.cs:104`) with `besteffort.dispatch.failed` (`:109-112`) tagged `operation`, the count of
  failures that were deliberately swallowed. That last one is a meter of its own rather than a counter
  folded into `MMCA.Common.Cqrs` precisely because best-effort dispatch is not part of the CQRS pipeline
  (hosts call it from handlers, hosted services and consumers alike), so an operator can drop or keep it
  independently of the RED metrics (`BestEffort.cs:95-98`). And the optional language-model package
  publishes its token spend and call duration under one name, `MMCA.Common.AI`, used as both meter and
  trace source (`Extensions.Telemetry.cs:43`, listed as a meter at `:73` and as a source at `:92`),
  inert in a host that never adds that package.
  All five publish nothing in a host that stays on the in-process bus, serves no MCP endpoint, takes no
  output cache, dispatches no best-effort work, and calls no model.

The Aspire defaults subscribe all thirteen in one call that spreads the list
(`metrics.AddMeter([.. FrameworkMeterNames])`, `Extensions.Telemetry.cs:353`), with the list's own doc
comment enumerating what each family carries (`:46-53`), and then subscribe a fourteenth meter that
nobody in this repo defines: Polly's own (`:360`). The standard resilience handler sits on every
`HttpClient` and every gRPC typed client, so it is the component that decides whether an inter-service
call is retried, timed out, or refused by an open circuit, and `resilience.polly.strategy.events` is what
makes a brownout look like a brownout rather than like latency (`:355-359`).

**It exposes cost knobs with deliberate defaults.** There are six, and the first three are about volume
for its own sake. ASP.NET Core metrics (`http.server.*`, `kestrel.*`, `aspnetcore.*`,
`signalr.server.*`) are on unless `Telemetry:DisableAspNetCoreMetrics` is set
(`Extensions.Telemetry.cs:392`). The source records why that knob exists: the family was 73% of both
production workspaces' ingestion over 2026-09-22..28, mostly gauges re-emitted on replicas serving no
traffic, and no alert reads any of it (`:382-386`), so both production templates set it
(`MMCA.ADC/infra/main.bicep:384-385`, `MMCA.Store/infra/main.bicep:315-316`). `HttpClient` connection and
request metrics are on unless `Telemetry:DisableHttpClientMetrics` is set (`Extensions.Telemetry.cs:304`),
and .NET runtime metrics (`dotnet.gc.*`, `jit.*`, `thread_pool.*`, published by the runtime itself on its
`System.Runtime` meter and subscribed with `AddMeter`, `:346`) unless `Telemetry:DisableRuntimeMetrics`
is set (`:332`). All three keys are read by `IsInstrumentationDisabled` (`Extensions.Telemetry.cs:258`, its
doc naming the three at `:251-253`), which drops the family only when the value parses as boolean `true`;
absent, blank, or unparseable keeps the instrumentation, so a typo cannot silently blind a whole metric
family. Skipping the `Add` call is not enough on its own, and the source says why (`:306-316`): a deployed
host may also register a vendor exporter distro (`AddAzureMonitorExporter()`, from the
`MMCA.Common.Azure.Startup` adapter, calls `UseAzureMonitor()`), and the Azure Monitor distro adds the
`System.Net.Http` meter itself, so a skipped `Add` alone leaves the toggle advisory. Each disabled branch
therefore installs a drop `View`, over every meter under the `Microsoft.AspNetCore.` prefix (`:397-400`),
over `System.Net.Http` plus `System.Net.NameResolution` (`:317-321`) and over `System.Runtime`
(`:337-340`); a `View` applies to the whole `MeterProvider` regardless of which component added the meter,
which is what makes the knob authoritative. The fourth knob is the mirror image: Polly's two duration
histograms are dropped by a `View` unless a host opts in with `Telemetry:EnablePollyDurationMetrics`
(`:24`, read by `IsInstrumentationEnabled` at `:271`, the `View` at `:370-378`), because they re-measure
what `http.client.request.duration` and the dependency traces already report (`:362-366`); absent, blank or
unparseable all mean "stay off" (`:262-266`), while the strategy-events counter is never dropped
(`:367-369`). Head-based trace sampling is the fifth: `Telemetry:TracesSampleRatio` (read at
`Extensions.Telemetry.cs:238`), parsed by `TryGetTraceSampleRatio` (`Extensions.Telemetry.cs:235`, called
at `:193`), is unset by default so a host samples everything, and both production templates set it to
`0.25` (`MMCA.ADC/infra/main.bicep:337-338`, `MMCA.Store/infra/main.bicep:269-270`). Set a ratio in the
open interval (0,1) and `ConfigureOpenTelemetry` installs a `TraceIdRatioBasedSampler` wrapped in a
`ParentBasedSampler` (`Extensions.Telemetry.cs:194`) so a sampled-in request keeps its whole trace intact
across service boundaries. That sampler governs a host exporting over OTLP. Under the Azure Monitor
adapter, which every deployed host calls, the distro installs its own trace sampler and it replaces the
`ParentBased` one, so the adapter hands the same ratio to the distro as `AzureMonitorOptions.SamplingRatio`
and clears the distro's rate-limited `TracesPerSecond` default (`AzureMonitorExporterExtensions.cs:78-81`,
`:92-96`): the knob keeps its meaning in production, but there the distro's sampler, not
`ParentBasedSampler`, applies it. The same adapter switches off the distro's trace-based log sampler
(`:91`), so logs written inside a sampled-out trace are still exported (`:42-46`). A value that is absent,
unparseable, or outside (0,1) falls back to sample-all (`Extensions.Telemetry.cs:239-244`), so a typo can
never silently drop all telemetry.

**It filters idle poll and probe spans out of export.** That is the sixth knob and the sharpest decision in
the file. More on it below.

Then `AddOpenTelemetryExporters` (`Extensions.Telemetry.cs:217`, called at `:197`) enables the one
built-in, vendor-neutral exporter: OTLP when `OTEL_EXPORTER_OTLP_ENDPOINT` is present
(`Extensions.Telemetry.cs:219-225`), which the Aspire dashboard sets locally. The core package references no
cloud SDK, so Azure Monitor is an explicit adapter call: `AddAzureMonitorExporter()` from the
`MMCA.Common.Azure.Startup` adapter package, which `MMCA.Common.Azure` includes
(`AzureMonitorExporterExtensions.cs:55`), and every deployed host makes it right after
`AddServiceDefaults()` (all six ADC hosts and all five Store hosts). The service hosts and web UIs pass it as
the `AfterServiceDefaults` delegate (for example `MMCA.ADC.Conference.Service/Program.cs:124` and
`MMCA.Store.Catalog.Service/Program.cs:47`), which `AddMmcaServiceHost` invokes immediately after
`AddServiceDefaults` (`ServiceHostBuilderExtensions.cs:86`), and the gateways call it directly
(`MMCA.ADC.Gateway/Program.cs:82`, `MMCA.Store.Gateway/Program.cs:74`). It does nothing when
`APPLICATIONINSIGHTS_CONNECTION_STRING` is absent or blank (`AzureMonitorExporterExtensions.cs:69-72`),
so local development and tests take no Azure dependency, and calls `UseAzureMonitor()` when the cloud
deployment sets it (`:86`). Its ordering is enforced, not just documented: `ConfigureOpenTelemetry`
registers a `HostIntegrationMarker` after the filter processors (`Extensions.Telemetry.cs:199-201`), and
the adapter throws when that marker is missing (`AzureMonitorExporterExtensions.cs:57-65`), whether or not
the connection string is set, so a misordered host fails on a developer machine. The opposite mistake fails
too: a host that has the connection string but never makes the call fails startup through
`HostIntegrationTripwire`, naming the missing call and its package (`HostIntegrationTripwire.cs:91-95`),
rather than running with no export. Both exporters can be active at once (`Extensions.Telemetry.cs:214`). Local development
ships to the Aspire dashboard; production ships to workspace-based Application Insights. The one-call-per-vendor-capability
pattern behind that adapter has its own article:
[Cloud-neutral vendor adapters](cloud-neutral-vendor-adapters.md).

Here is the shape of the pipeline (condensed from `Extensions.Telemetry.cs:120-204` and `:293-406`,
comments paraphrased, control flow, predicates and API calls as in source):

```csharp
public TBuilder ConfigureOpenTelemetry()
{
    builder.Logging.AddOpenTelemetry(logging =>
    {
        logging.IncludeFormattedMessage = true;
        logging.IncludeScopes = true;
    });

    builder.Services.AddOpenTelemetry()
        .WithMetrics(metrics => ConfigureMetrics(metrics, builder.Configuration))
        .WithTracing(tracing =>
        {
            // FrameworkActivitySourceNames: Outbox, Messaging, InternalCommands and the AI name.
            tracing.AddSource(builder.Environment.ApplicationName)
                .AddSource([.. FrameworkActivitySourceNames]);

            // On by default: health-probe requests and their dependency children stay out of traces.
            var filterProbeTelemetry = IsProbeTelemetryFilterEnabled(builder.Configuration);
            if (filterProbeTelemetry)
            {
                tracing.AddAspNetCoreInstrumentation(options =>
                        options.Filter = Telemetry.ProbeTelemetryFilter.ShouldCollectRequest)
                    .AddHttpClientInstrumentation(options =>
                        options.FilterHttpRequestMessage = Telemetry.ProbeTelemetryFilter.ShouldCollectOutgoing);
            }
            else
            {
                tracing.AddAspNetCoreInstrumentation()
                    .AddHttpClientInstrumentation();
            }

            // All three processors run before any exporter, so each OnEnd acts first:
            tracing.AddProcessor(new Telemetry.OutboxPollFilterProcessor());
            tracing.AddProcessor(new Telemetry.AccessTokenQueryRedactionProcessor()); // always on
            if (filterProbeTelemetry)
                tracing.AddProcessor(new Telemetry.ProbeTelemetryFilterProcessor());

            // Off by default; a deployed host opts into head-based sampling:
            if (TryGetTraceSampleRatio(builder.Configuration, out var traceSampleRatio))
                tracing.SetSampler(new ParentBasedSampler(new TraceIdRatioBasedSampler(traceSampleRatio)));
        });

    builder.AddOpenTelemetryExporters(); // OTLP only, when OTEL_EXPORTER_OTLP_ENDPOINT is set

    // The receipt AddAzureMonitorExporter() checks for, registered after the filter processors:
    builder.Services.AddSingleton(new Integrations.HostIntegrationMarker(Integrations.HostIntegrationNames.ServiceDefaultsTelemetry));
    return builder;
}

private static void ConfigureMetrics(MeterProviderBuilder metrics, IConfiguration configuration)
{
    ConfigureAspNetCoreMetrics(metrics, configuration);

    // HttpClient and runtime families, on by default. Disabling drops the whole meter with a View,
    // because a vendor distro such as Azure Monitor adds these meters itself:
    if (IsInstrumentationDisabled(configuration, "Telemetry:DisableHttpClientMetrics"))
        metrics.AddView(instrument =>
            string.Equals(instrument.Meter.Name, "System.Net.Http", StringComparison.Ordinal)
            || string.Equals(instrument.Meter.Name, "System.Net.NameResolution", StringComparison.Ordinal)
                ? MetricStreamConfiguration.Drop
                : null);
    else
        metrics.AddHttpClientInstrumentation();

    if (IsInstrumentationDisabled(configuration, "Telemetry:DisableRuntimeMetrics"))
        metrics.AddView(instrument =>
            string.Equals(instrument.Meter.Name, "System.Runtime", StringComparison.Ordinal)
                ? MetricStreamConfiguration.Drop
                : null);
    else
        metrics.AddMeter("System.Runtime"); // the runtime's own meter, same dotnet.* names

    // Every framework meter, from the one literal-name list (FrameworkMeterNames, thirteen entries):
    metrics.AddMeter([.. FrameworkMeterNames]);

    // Polly's meter, minus its two duration histograms unless a host opts in:
    metrics.AddMeter(PollyMeterName);
    if (!IsInstrumentationEnabled(configuration, EnablePollyDurationMetricsConfigKey))
        metrics.AddView(instrument =>
            string.Equals(instrument.Meter.Name, PollyMeterName, StringComparison.Ordinal)
            && (string.Equals(instrument.Name, PollyAttemptDurationInstrument, StringComparison.Ordinal)
                || string.Equals(instrument.Name, PollyPipelineDurationInstrument, StringComparison.Ordinal))
                ? MetricStreamConfiguration.Drop
                : null);
}

private static void ConfigureAspNetCoreMetrics(MeterProviderBuilder metrics, IConfiguration configuration)
{
    // On by default; both production deployments drop the whole Microsoft.AspNetCore.* family:
    if (IsInstrumentationDisabled(configuration, "Telemetry:DisableAspNetCoreMetrics"))
        metrics.AddView(instrument =>
            instrument.Meter.Name.StartsWith("Microsoft.AspNetCore.", StringComparison.Ordinal)
                ? MetricStreamConfiguration.Drop
                : null);
    else
        metrics.AddAspNetCoreInstrumentation();
}
```

## The one that pays for itself: filtering idle poll spans

The `OutboxProcessor` polls every relational outbox table on a recurring cycle (both deployment templates
push the interval to 300 seconds precisely so idle polls cost less: `Outbox__PollingIntervalSeconds` is set
to `300` on every service container app, four in `MMCA.ADC/infra/main.bicep` (`:2738`, `:3036`, `:3194`,
`:3380`) and three in `MMCA.Store/infra/main.bicep` (`:2440`, `:2663`, `:2812`), against the 2-second default in
`OutboxSettings.cs:36`). Each poll runs inside an `OutboxPoll`
activity (`OutboxProcessor.Fetch.cs:85`, inside `FetchCandidatesAsync` at `:79`, named at
`OutboxProcessor.cs:71`), and under the Azure Monitor distro that span gets a child SqlClient dependency
span for the poll query. Two more `OutboxPoll` activities reuse the same name so the same filter
suppresses them: the key-aware fetch that runs only when the plain fetch returned a keyed row
(`OutboxProcessor.Fetch.cs:105`, inside `FetchUnblockedCandidatesAsync` at `:99`), and the backlog-depth
count that feeds the pending-depth gauge (`:59`, inside `CountPendingAsync` at `:47`, which only queries
when the fetched batch came back full, `:54-57`). The
internal-command queue drains the same way, under its own `InternalCommandPoll` name
(`InternalCommandProcessor.cs:58`, opened at `:232` and `:273`). At fleet scale, that steady stream of
idle-poll spans would dominate Application Insights ingestion and spam the local dashboard, telemetry about
nothing happening, priced like something happening.

`OutboxPollFilterProcessor` (`OutboxPollFilterProcessor.cs:17`) is a `BaseProcessor<Activity>` that drops
exactly those spans. Its `OnEnd` (`:34`) walks the ending span's in-process parent chain
(`:44`) and clears the `Recorded` flag (`:51`) as soon as one ancestor matches `IsSuppressedPoll` (`:62-66`),
which is true for two pairs of literals: `OutboxPoll` on source `MMCA.Common.Outbox`, or
`InternalCommandPoll` on source `MMCA.Common.InternalCommands` (`:28-31`). Matching operation name and
source together is what stops an unrelated span that happens to be named "OutboxPoll" from being
suppressed. Clearing `Recorded` makes the batch exporters skip the activity, which is why the processor is
registered before the exporters (`Extensions.Telemetry.cs:171`, ahead of `AddOpenTelemetryExporters()` at
`:197` and of any vendor exporter, which `AddAzureMonitorExporter()` guarantees by refusing to run before
`AddServiceDefaults()`, `AzureMonitorExporterExtensions.cs:57-65`): its `OnEnd` runs first, and the
exporters never see the span. Two more processors are registered behind it under the same ordering
requirement. `AccessTokenQueryRedactionProcessor` (`Extensions.Telemetry.cs:177`) is always on: a SignalR WebSocket client sends
its bearer as `?access_token=`, which the ASP.NET Core and `HttpClient` instrumentation would record in the
URL tags, so the processor rewrites those tags before any exporter reads them (`:173-176`).
`ProbeTelemetryFilterProcessor` (`:184`) runs when the probe filter is on, because the inbound filter
refuses the probe request span itself while its dependency children are sampled independently and need
un-recording before the exporters look (`:181-183`).

Real work survives untouched. Each per-message `OutboxProcess` span is started under an explicit parent
context rebuilt from the message's stored trace and span ids and passed straight into `StartActivity`
(`OutboxProcessor.Dispatch.cs:224`, the start call at `:237`), so it is never a child of the poll span and never
matched by the parent-chain walk. Per-command `InternalCommandExecute` spans work the same way
(`OutboxPollFilterProcessor.cs:13-15`). The outbox counters, the lag histogram, and the two gauges are
metrics, not spans, so they are unaffected too. You lose the noise and keep the signal.

The poll-span and source literals live on both sides of the package boundary: the filter
(`OutboxPollFilterProcessor.cs:28-31`) and the two processors that emit them, where the outbox declares its
pair across three sites, `PollActivityName` (`OutboxProcessor.cs:71`), the activity source (`:109`), and the
meter name (`OutboxMetrics.cs:19`). They are duplicated on purpose, with a sync comment on both sides
(`OutboxPollFilterProcessor.cs:19-27`, `OutboxProcessor.cs:65-70`, and for the meter name
`OutboxMetrics.cs:9-10`), because the Aspire package must not take a
project reference on Infrastructure: its one `ProjectReference` is `MMCA.Common.Shared`, which is what keeps
`AddServiceDefaults` usable from a host that takes no persistence stack. The duplication is guarded rather
than trusted: `FrameworkActivitySourceExportTests` pins the filter's four constants to the constants on
`OutboxProcessor` and `InternalCommandProcessor` (`FrameworkActivitySourceExportTests.cs:52-66`), so a
rename on either side fails a test (`OutboxPollFilterProcessor.cs:25-27`). That is the honest price of a
decoupled package graph, and it is a trade-off, not an accident.

## The other half: which signal wakes a human

Everything above is emission. Which of those signals pages somebody, at what threshold, at what severity,
is a separate decision. ADR-062 (`Website/docs-src/adr/062-slo-alerting-as-code.md:4`, accepted
2026-08-01) records which signal pages, at what threshold and at what severity.

Each consuming app declares its SLO alerts as **data in its Bicep template**. `sloAlertSpecs` is one array
of records carrying `key`, `description`, `query`, `timeAggregation`, `metricMeasureColumn`, `threshold`,
and `severity` (`MMCA.ADC/infra/main.bicep:467`, `MMCA.Store/infra/main.bicep:388`), materialized
one-for-one into Log Analytics `scheduledQueryRules` named `${prefix}-alert-${spec.key}-v2`
(`MMCA.ADC/infra/main.bicep:568-572`) and evaluated every 15 minutes over a 15-minute window, a frequency
the template's own comment ties to the bill: a scheduled-query rule is billed per evaluation, and the
5-minute tier costs $1.47 per month per rule against about $0.50 at 15 minutes (`:588-592`; Store's rules
carry the same cadence and reasoning at `MMCA.Store/infra/main.bicep:453-459`). Both apps declare the same
five core SLOs at the same severities: `failed-requests` at severity 2
(`MMCA.ADC/infra/main.bicep:468-476`), `request-rejections` at severity 3 (`:477-485`),
`server-response-time` at severity 3 (`:486-494`), `dependency-failures` at severity 2 (`:495-503`), and
`resilience-circuit-open` at severity 2 with a threshold of 0 (`:507-515`, Store's at
`MMCA.Store/infra/main.bicep:428-436`), which queries the `resilience.polly.strategy.events` instrument for
an `OnCircuitOpened` event and so fires on the first breaker opening rather than on a rate
(`MMCA.ADC/infra/main.bicep:504-506`). ADC carries a sixth entry, `ai-scoring-token-ceiling` at severity 3
(`:553-565`), the one rule that overrides the cadence: it sums AI input and output tokens over a two-day
window evaluated every 12 hours (`:561-562`; the override rationale at `:594-597`, the 15-minute defaults at
`:599` and `:601`), and it is enabled only when an AI key is deployed. An alert
clicked together in the portal is invisible to review, absent from the next environment, and impossible
to diff; an array in the template that provisions the workloads is all three.

**Why log-search rules and not metric alerts.** This is the decision worth stealing. A metric alert on
`requests/failed`, `requests/duration`, or `dependencies/failed` has no status-code or URL predicate, so at
this traffic level it pages on completely routine traffic. A 401 (expired or absent auth) and a 499 (client
disconnected mid-request) both count as failed requests, a long-lived SignalR hub connection reports its
**connection lifetime** as request duration, a crawler's first contact with a host is a `GET
/robots.txt` followed by a `GET /sitemap.xml`, and a scanner on a public host produces a 404 or 429 burst
with no fault behind it. ADC's own template records the pages that made the case
(`MMCA.ADC/infra/main.bicep:431-466`): one window held eight 401s plus two 499s plus a single readiness 503
and zero other failures, all from one browser session retrying with an expired token; five hub connections
averaging 11.3 seconds dragged the fleet-wide average to 5539ms against a 3000ms threshold with every real
request fast; twelve robots and sitemap 404s arrived from a single Azure-hosted crawler inside one
15-minute window (`:436-445`); three further pages were 11, 30 and 14 rows of scanner and crawler 404 and
429 traffic (`:446-450`); and a dependency call cancelled because its caller disconnected logs `ResultCode`
0, never 499 (`:451-453`). A metric alert has no way to say "exclude 401 and 499", "exclude `/hubs/` before
averaging", or "exclude a 404 on `/sitemap.xml`"; a KQL query says exactly that (`:471`, `:480`, `:489`).
Both apps' `failed-requests` excludes 401, 404, 429 and 499 and nothing else, with no path predicate
(`MMCA.ADC/infra/main.bicep:471`, `MMCA.Store/infra/main.bicep:392`), so a genuine 400, 409 or 5xx burst
still pages at the same threshold of 10 (`MMCA.ADC/infra/main.bicep:454-458`,
`MMCA.Store/infra/main.bicep:378-382`). The 404 and 429 volume is watched separately by
`request-rejections`, which pages at severity 3 on more than 50 such rows in a window and carries the
crawler etiquette exclusion for `/robots.txt` and `/sitemap.xml` (`MMCA.ADC/infra/main.bicep:480`,
`MMCA.Store/infra/main.bicep:401`), so a 404 burst below that volume pages nobody. `dependency-failures`
excludes 401 and 499 and also, through a `leftanti` join, every dependency row in an operation whose
request answered 499, which is what catches those `ResultCode` 0 cancellations
(`MMCA.ADC/infra/main.bicep:498`, `MMCA.Store/infra/main.bicep:419`). The response-time rule goes further:
beyond the `/hubs/` filter it drops `ResultCode` 101 (a hub or Blazor circuit connection, whose duration is
its lifetime) and rows with no `Url` (the background `InternalCommandExecute` and `OutboxProcess` spans),
it only evaluates a window holding at least five requests, so a single cold request cannot page, and it
skips any window in which `ContainerAppSystemLogs_CL` records a `RevisionCreation` or `RevisionUpdate`,
because during a deploy the window can hold only post-deploy probes, one of them a cold first request
(`MMCA.ADC/infra/main.bicep:489`, rationale `:462-466`; Store's at `MMCA.Store/infra/main.bicep:410`,
rationale `:383-387`). ADC applies the same deploy skip to its `dependency-failures` rule, because a
rollout's own transient peer failures are not a dependency incident (`MMCA.ADC/infra/main.bicep:498`,
rationale `:459-462`); Store's `dependency-failures` carries no such skip
(`MMCA.Store/infra/main.bicep:419`), so on that one rule the two apps differ. The exclusions are a
precision fix; the five-request floor and the deploy skip are a deliberate trade of sensitivity in quiet
and rollout windows (a slow release pages in the next window, `MMCA.ADC/infra/main.bicep:466`).

**The operational trap: a rule name is an identity.** An incremental ARM deployment never removes a
resource just because it left the template, and a name is how Azure decides whether a deployment updates a
resource or creates a second one. That cuts both ways when a metric alert is superseded by a query rule
covering the same signal: the old resource has to be deleted deliberately, and the replacement cannot
reuse its name, because the superseded metric alert still holds that name in the resource group and a
query rule under it would collide with a resource of a different type (`MMCA.Store/infra/main.bicep:441-443`;
ADR-062 at `Website/docs-src/adr/062-slo-alerting-as-code.md:192-197`). So every
generated query rule carries the `-v2` suffix, and the template says in place that the suffix is part of
the rule's identity in Azure and must stay stable (`MMCA.ADC/infra/main.bicep:570-572`). Cheap to respect,
expensive to discover.

Two smaller properties matter as much. Every active rule routes to **one unconditional action group**:
`alertEmailAddress` is a required parameter with no default (`MMCA.ADC/infra/main.bicep:154`, Store's at
`MMCA.Store/infra/main.bicep:139`), so the email receiver is never conditional
(`MMCA.ADC/infra/main.bicep:415`, receivers at `:421`), every SLO rule points at it (`:625`), and the
gateway metric alert reaches the same group through its own `actions` block (`:1313-1317`). An alert wired
to no channel is worse than no alert, because it looks like coverage and pages nobody. And a saved
workbook renders the same signals off the same workspace, embedded at compile time from a JSON file in the
repo (`:1332`, `:1341`), so the dashboard cannot drift from the alerts by being maintained somewhere else.

The other half of ADR-062 is a build gate that fails when an alert has no severity-matching runbook
section, or when a runbook section outlives its alert. That belongs with the rest of the fitness tier, so
it is Article 34's subject rather than this one's.

Two honest limits. The gate covers only what sits inside the parsed spec window, and both apps provision
alerts outside it, more of them every time an incident teaches something. ADC has sixteen always on, and
three more that deploy only when `enableSecuritySignalAlerts` is set (`MMCA.ADC/infra/main.bicep:178`,
default false): `sqlAuthFailureAlert` (`:1112`), `keyVaultSecretReadAlert` (`:1171`) and
`registryPushAlert` (`:1211`). Of the sixteen, ten are severity 2 scheduled query rules generated from one
`scheduledQueryAlertSpecs` array (`:698`, materialized at `:764-765`, severity at `:771`, rationale
`:637-697`): `outbox-dead-letter` (`:700`), `sql-dependency-failures` (`:709`),
`revision-activation-failed` (`:715`), `signalr-backplane-errors` (`:721`), which fires on any warning or
error the Notification service's SignalR Redis backplane logs, because while Redis is unreachable a push
issued on one replica never reaches a client connected to another (`:658-660`), `outbox-backlog-age`
(`:727`), which fires when the `outbox.oldest_pending.age` gauge passes 900 seconds, because nothing
dead-letters until every retry is spent (`:729`, rationale `:669-675`), `outbox-broker-circuit-open`
(`:733`), which reads `broker.circuit.open.count` because the outbox's own broker breaker is built without
Polly telemetry and so is invisible to `resilience-circuit-open` (`:735`, rationale `:676-679`),
`live-broadcast-dropped` (`:739`), the only signal that Engagement shed a live broadcast under
backpressure (`:680-682`), `native-push-failed` (`:745`), which fires when an OS-level push send failed for
at least one recipient (`:683-686`), `internal-command-backlog-age` (`:751`), the internal-command twin of
the outbox age rule on the `internal_commands.oldest_due.age` gauge (`:687-690`, query `:753`), and
`mcp-tool-refusals` (`:757`), which fires on more than 10 Warning lines in 15 minutes under the
`MMCA.Common.Mcp.ToolCalls` log category, a client probing tools it may not call or a tool that keeps
failing (`:759-760`, rationale `:691-697`).
The consumer-side twin of the outbox dead-letter rule is a severity 2 metric alert, `brokerDeadLetterAlert`
(`:819`, severity at `:825`), on the Service Bus `DeadletteredMessages` metric of the three host queues, so
it catches every reason a consumer gave up on an event, not only the one the receive pipeline logs at
Error (`:801-818`).
Then come a severity 2 `logIngestionCapAlert` that fires when the workspace approaches or hits its daily
ingestion cap, evaluated every 15 minutes over a one-hour window (`:883`, severity at `:890`, cadence at
`:893-894`, the `OverQuota` or `ApproachingQuota` match at `:899`); two security signals that stand alone
because the generated loop pins severity 2 (`:922-923`): a severity 2 `authFailureSpikeAlert` (`:966`,
severity at `:973`) and a severity 3 `forbiddenBurstAlert` (`:1007`, severity at `:1014`); a severity 2
`keyRingAccessAlert` on authenticated access to the key-ring storage recorded in `StorageBlobLogs`
(`:1067`, severity at `:1074`); and a severity 1 gateway-availability alert
(`:1290`, severity at `:1296`) over a three-location web test against `/health` (`:1257`, locations at
`:1273`, the URL at `:1279`). Store has eight always on, each its own resource:
`outboxDeadLetterAlert` (`MMCA.Store/infra/main.bicep:517`, severity 2 at `:524`), the same
`brokerDeadLetterAlert` metric alert (`:577`, severity 2 at `:583`), `revisionActivationAlert` (`:638`),
`internalCommandBacklogAgeAlert` (`:687`, severity 2 at `:694`), `authFailureSpikeAlert` (`:755`),
`forbiddenBurstAlert` (`:795`), `logIngestionQuotaAlert` (`:841`), and
its own severity 1 `gatewayAvailabilityAlert` (`:1216`, severity at `:1222`) over the same kind of
three-location `/health` web test (`:1183`, locations at `:1199`, the URL at `:1205`). Six more Store
security signals, `sqlAuthFailureAlert` (`:891`), `signInFailureAlert` (`:932`),
`stripeWebhookSignatureAlert` (`:980`), `keyVaultSecretReadAlert` (`:1052`), `registryPushAlert`
(`:1092`) and `keyRingAccessAlert` (`:1135`), deploy only when `enableSecuritySignalAlerts` is set (`:50`,
default false). All of them can be added, renamed, or re-tiered with no runbook consequence. And MMCA.Helpdesk has no `infra/` template at all, so it
has neither the alerts nor anything for a pairing gate to check.

## Trade-offs, honestly

- **The literal names are duplicated, and a test holds them together.** The meter, activity-source, and
  poll-span names live as string literals in the Aspire package (`OutboxPollFilterProcessor.cs:28-31`, the
  `FrameworkActivitySourceNames` list at `Extensions.Telemetry.cs:87-93` and the `FrameworkMeterNames` list at
  `:59-74`) and again in the defining assemblies (`CqrsMetrics.cs`, `OutboxMetrics.cs`,
  `InternalCommandMetrics.cs`, `IdempotencyMetrics.cs`, `ConcurrencyConflictMetrics.cs`,
  `AuthenticationServiceBase.cs` for `MMCA.Common.Auth` (`:224`), `SchedulerMetrics.cs`, `BrokerMetrics.cs`,
  `McpToolAudit.cs`, `OriginSigningMetrics.cs`, `BrokerWire.cs` for the `MMCA.Common.Messaging` source
  (`:19`), `OutputCacheMetrics.cs`, `BestEffort.cs`, `OutboxProcessor.cs`, `InternalCommandProcessor.cs` for
  `InternalCommandPoll` (`:58`) and `AiUsageMeter.cs` in `MMCA.Common.AI` for `MMCA.Common.AI` (`:26`)).
  Architecture fitness tests fail the build on a mismatch in either direction: every meter a Common package
  creates must be in `FrameworkMeterNames` and the list may name no other (`FrameworkMeterExportTests.cs:17-32`),
  the same holds for activity sources, and the poll filter's four constants are pinned to their owners
  (`FrameworkActivitySourceExportTests.cs:28-66`). What stays unguarded is one name, `Polly`, that no assembly
  here owns at all (`Extensions.Telemetry.cs:30`). The duplicated-literal note sits in a doc comment on one
  side or both (`OutboxMetrics.cs:9-10`, `ConcurrencyConflictMetrics.cs:9-10`); for the AI family it is on the
  Aspire side only (`Extensions.Telemetry.cs:37-40`). The decoupled package graph is worth it; every new meter
  family is one more list entry the tests will demand.
- **Sampling trades trace completeness for cost.** A sampled-out trace is gone, so deep debugging of one
  specific request can miss it. Metrics and logs are unaffected (sampling is trace-only, and the Azure
  Monitor adapter switches off the distro's trace-based log sampler, `AzureMonitorExporterExtensions.cs:91`),
  so RED rates and
  error counts stay whole even at a low ratio. Size the ratio to your debugging horizon, not to zero.
- **Poll-span and probe-span filtering hide steady-state activity by design.** "Is the poller alive and
  looping" and "are the probes passing" are not questions traces answer once both filters are on. The
  poller's signals live in metrics on purpose: `outbox.processed.count` (`OutboxMetrics.cs:47`), the
  dispatch-lag histogram (`:57`), the pending-depth gauge (`:75`), the oldest-pending-age gauge (`:98`) and
  the dead-letter counter (`:41-44`). Probe traffic is a sharper case. The probe filter itself leaves
  metrics alone, so `http.server.request.duration` and the Kestrel instruments keep it visible
  (`Extensions.Telemetry.cs:145-146`), but only while `Telemetry:DisableAspNetCoreMetrics` is off, and both
  production templates turn it on (`MMCA.ADC/infra/main.bicep:384-385`,
  `MMCA.Store/infra/main.bicep:315-316`), so in production probe traffic appears on neither the trace nor
  the metric dashboards. If you rely on poll or probe spans for a liveness check, chart the outbox metrics
  instead, and decide deliberately what answers the probe question.
- **Exporters are opt-in per host.** A host that sets no `OTEL_EXPORTER_OTLP_ENDPOINT` and makes no vendor
  adapter call emits to nothing, and a host that sets `APPLICATIONINSIGHTS_CONNECTION_STRING` without
  calling `AddAzureMonitorExporter()` does not start at all (`HostIntegrationTripwire.cs:91-95`). And four
  of the six cost knobs (the three `Disable*` metric knobs and the sample ratio) fail toward keeping data
  (higher cost), not toward silence, so a misconfigured value is a possible cost surprise, never a silent
  data gap. The two exceptions are deliberate and documented, and both fail toward a smaller bill: the
  Polly duration histograms stay off unless a host opts in, so a typo never adds a high-volume stream
  (`Extensions.Telemetry.cs:262-266`), and the probe-telemetry filter defaults to on, because probe chatter
  is ingestion nobody wants billed (`Extensions.Telemetry.cs:275-279`, read at `:283-284`). That is the intended bias, but it
  is a bias worth naming.

## Apply this even without MMCA

The pattern ports to any OpenTelemetry stack, with or without Aspire:

1. **Put the telemetry baseline in one shared bootstrap** every host calls, not in each app. One place to
   change the meter list, tighten a timeout, or add a processor means every service moves in lockstep.
2. **Instrument only where auto-instrumentation is blind.** Let ASP.NET Core, `HttpClient`, and the runtime
   ride the free instrumentation. Add your own meters and activity sources for the paths that carry your
   real work (a use-case pipeline, a background drain), and emit RED from a layer you already have (a
   logging decorator) rather than sprinkling it through every handler.
3. **Make expensive fidelity a knob, not a rewrite, and pick each knob's failure direction on purpose.**
   Gate the highest-volume metric families and head-based trace sampling behind configuration. A knob that
   removes a family should drop it only on an explicit boolean, a knob that adds a redundant stream should
   stay off unless explicitly enabled, and an out-of-range sample ratio should mean sample-all, so a typo
   can neither blind you nor silently grow the bill.
4. **Check that a metrics toggle is actually authoritative.** If a vendor distro adds a meter behind your
   back, skipping your own `Add` call changes nothing; a drop `View` on the meter applies to the whole
   provider and does.
5. **Filter high-volume low-value spans before export.** A recurring poll, a health-check ping, an idle
   heartbeat: drop them with a processor that clears the `Recorded` flag, registered before your exporters,
   and match on both operation name and source so you never suppress an unrelated span by name alone.
6. **Keep the vendor exporter out of the shared core, and make its ordering checkable.** Ship OTLP from the
   bootstrap whenever its endpoint variable is set, and add a cloud backend through one explicit adapter call
   that does nothing without its connection string, refuses to run before your filter processors are
   registered, and is backed by a startup check that fails a host holding the connection string but missing
   the call. The same binary then runs from laptop to production, with both exporters active at once if you
   like.

The takeaway: **observability is a hosting-layer default, not a per-app afterthought. Wire the useful signal
once for every host, instrument the paths auto-instrumentation cannot see, and make the expensive fidelity a
knob whose typo can never blind you or silently grow the bill, because the two ways this goes wrong in
production are a telemetry bill you did not expect and a trace that cannot answer the question you actually
have.**

---

**What we covered:** why auto-instrumentation is structurally blind to the CQRS pipeline and the outbox, how
one `ConfigureOpenTelemetry` call in the shared Aspire defaults wires logs, metrics, and traces plus thirteen
framework meters (`MMCA.Common.Cqrs` RED histograms plus its cache and short-circuit counters, the
`MMCA.Common.Outbox` counters, histogram and two gauges, the `MMCA.Common.InternalCommands` drain and lane
instruments, the `MMCA.Common.Idempotency` counters, the `MMCA.Common.Persistence`
`persistence.concurrency.conflict` counter, the `MMCA.Common.Auth` sign-in counter, the
`MMCA.Common.Scheduler` run, duration and lag instruments, the `MMCA.Common.OriginSigning` verification
counter, and the `MMCA.Common.Broker`, `MMCA.Common.Mcp`, `MMCA.Common.OutputCache`,
`MMCA.Common.BestEffort` and `MMCA.Common.AI` streams) plus Polly's resilience
meter on
every host, how six
cost knobs (`Telemetry:DisableAspNetCoreMetrics`, `Telemetry:DisableHttpClientMetrics`,
`Telemetry:DisableRuntimeMetrics`, `Telemetry:EnablePollyDurationMetrics`, `Telemetry:TracesSampleRatio`
and `Telemetry:FilterProbeTelemetry`)
trim spend without going dark, why a drop `View` is what makes a metrics toggle authoritative over the
Azure Monitor distro, how the sample ratio reaches the Azure Monitor distro's own sampler, how
`OutboxPollFilterProcessor` drops idle poll spans from two drains before export
while real work survives, how the exporters are wired (OTLP from its environment variable in the core,
Azure Monitor through the explicit `AddAzureMonitorExporter()` adapter call every deployed host makes
after `AddServiceDefaults()`, with both misorderings failing loudly), and how the SLO alerts that actually page
a human are declared as data in each app's deployment template, as Log Analytics query rules rather than
metric alerts, under names whose `-v2` suffix is part of their identity in Azure.

**Next in the series:** Article 49, "Undo Is a Feature: Saga Compensation and the Reconciliation Backstop,"
the deep-dive on undoing a cross-boundary workflow when there is no two-phase commit to roll it back for you.

*MMCA.Common is open source. Star the repo, read the 2-minute ADR-041 behind this pattern, or
`dotnet add package MMCA.Common.Aspire` and call `AddServiceDefaults()`.*
- Repo: `https://github.com/ivanball/MMCA.Common`
- This pattern's decision record: `Website/docs-src/adr/041-observability-and-telemetry.md`
- The full 34-category scorecard, §13 included, lives in `Website/docs-src/governance/common-ArchitectureScorecard.md` in the docs site.

*Previous: Article 47, "Security Headers and CSP for Blazor: One Middleware, Every Host." Next: Article 49,
"Undo Is a Feature: Saga Compensation and the Reconciliation Backstop."*

*Tags: .NET, C Sharp, OpenTelemetry, Observability, Distributed Systems*

*Notes: 2026-12-11 refresh against MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:14`), driven by the 2026-12-11 audit
(run wf_8bed0277-173, Needs-edit, 41 drifted claims). Every anchor below was re-read in this run unless marked carried or
"from the audit". Changed this run: the framework meters are thirteen, held in the public `FrameworkMeterNames` list
(`Extensions.Telemetry.cs:59-74`, family doc `:46-53`) and subscribed by one spread call (`:353`); the two new ones are
`MMCA.Common.Mcp` (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolAudit.cs:31`, counter `mmca.mcp.tool.calls`
`:50-53`) and `MMCA.Common.OriginSigning`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningMetrics.cs:12`, counter
`mmca.origin.verifications` `:22-25`, tags `:17-20`), so Polly is the fourteenth subscription (`:360`); the five trace
sources are two calls (`:132-133`) over the `FrameworkActivitySourceNames` list (`:87-93`); three trace processors, not
two: `AccessTokenQueryRedactionProcessor` (`:177`, comment `:173-176`) sits between the poll and probe filters;
`MMCA.Common.Broker` carries four instruments, not two (`broker.settle.failure.count` and the `broker.dead_letter.depth`
gauge added); a third `OutboxPoll` site (`FetchUnblockedCandidatesAsync`) after `OutboxProcessor` split into partial files;
the Azure Monitor adapter replaces the `ParentBased` sampler with the distro's own, passing the ratio as
`AzureMonitorOptions.SamplingRatio` and switching off trace-based log sampling (now described in the body); the
literal-drift trade-off now credits the fitness tests that fail on a mismatch; `MMCA.Common.Auth` also carries
`mmca.auth.refresh_reuse`, `mmca.auth.lockout` and `mmca.auth.admin_action`; ADC has sixteen always-on alerts outside the
gated window (the new `mcp-tool-refusals` spec makes ten generated rules) plus three gated on `enableSecuritySignalAlerts`;
Store has eight always on (`internalCommandBacklogAgeAlert` added) and six gated (`keyVaultSecretReadAlert`,
`registryPushAlert`, `keyRingAccessAlert` added); every moved anchor re-anchored. Earlier history: 2026-11-25 (the
`MMCA.Common.Auth` meter, the `MMCA.Common.Messaging` source, the broker dead-letter wording after MassTransit left in
v1.316.0, ADR-118), 2026-10-29 structural refresh (OTLP-only core, the Azure Monitor adapter call, the
`MMCA.Common.Persistence` meter), 2026-10-22, 2026-10-08 and 2026-10-02 (the move into the partial `Extensions.Telemetry.cs`,
ADR-041 Revised 2026-10-01). The code block is condensed from `Extensions.Telemetry.cs:120-204` and `:293-406` (comments
paraphrased, control flow, predicates and API calls as in source, not byte-for-byte). Header: rubric cell trimmed to
section 13 (section 31, FinOps, is a recorded scope-out of the series; the cost content in the body stays, grounded in source).*
- *Entry: `AddServiceDefaults` (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:45`, `ConfigureOpenTelemetry()`
  call `:47`). `AddMmcaServiceHost`: Serilog-first comment `ServiceHostBuilderExtensions.cs:83`, `AddCommonSerilog` `:84`,
  `AddServiceDefaults` `:85`, `AfterServiceDefaults` invoked `:86` (carried, confirmed by the audit). ADC Conference
  `AddMmcaServiceHost` `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:88` (exporter delegate `:124`); Store
  Catalog `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:33` (`:47`). Other host call sites (ADC
  Engagement, Identity, Notification, Gateway `:77`/`:82`, UI.Web; Store Identity, Sales, Gateway `:69`/`:74`, UI.Web) carried
  from 2026-11-25; the body cites only the two gateway lines, confirmed by the audit. Six ADC and five Store hosts make the
  exporter call.*
- *`ConfigureOpenTelemetry` (`Extensions.Telemetry.cs:120-204`): logging `:122-126`; `.WithMetrics` `:129`; trace sources
  `:132-133` over `FrameworkActivitySourceNames` `:87-93` (AI entry `:92`); metrics untouched by the probe filter `:145-146`;
  probe-knob read `:147`; filtered instrumentation pair `:153-156`, plain pair `:160-161`; `OutboxPollFilterProcessor` `:171`
  (order comment `:164-170`); `AccessTokenQueryRedactionProcessor` `:177` (comment `:173-176`); `ProbeTelemetryFilterProcessor`
  `:184` (comment `:181-183`); sampler comment `:187-192`, guard `:193`, `SetSampler` `:194`; `AddOpenTelemetryExporters()`
  `:197`; `HostIntegrationMarker(ServiceDefaultsTelemetry)` `:201` (comment `:199-200`).*
- *Metrics: `ConfigureMetrics` `:293`; `ConfigureAspNetCoreMetrics` called `:295`, declared `:390`, knob read `:392`, prefix
  drop `View` `:397-400`, rationale doc `:382-386` (the 73% figure at `:384`); HttpClient knob `:304`, why-a-View comment
  `:306-316`, `View` `:317-321`; runtime knob `:332`, `View` `:337-340`, `AddMeter("System.Runtime")` `:346`;
  `FrameworkMeterNames` `:59-74` (family doc `:46-53`, sign-in outcomes `:51`, `Auth` `:70`, `Mcp` `:71`, `OriginSigning`
  `:72`, AI `:73`), spread `AddMeter` `:353` (opt-in comment `:349-352`); Polly rationale `:355-359`,
  `AddMeter(PollyMeterName)` `:360`, duration-histogram reasoning `:362-366`, never-dropped counter `:367-369`, Polly `View`
  `:370-378`. Constants: `EnablePollyDurationMetricsConfigKey` `:24`, `PollyMeterName` `:30`, `AiTelemetryName` `:43`
  (literal note `:37-40`), Polly instrument names `:104`/`:107`.*
- *Cost knobs, six: `TryGetTraceSampleRatio` `:235` (ratio 1.0 `:237`, key read `:238`, fallback `:239-244`);
  `IsInstrumentationDisabled` `:258` (keys named `:251-253`); `IsInstrumentationEnabled` `:271` (opt-in doc `:262-266`);
  `IsProbeTelemetryFilterEnabled` `:283-284` (default-true doc `:275-279`). Deployed: `Telemetry__TracesSampleRatio` 0.25
  (`MMCA.ADC/infra/main.bicep:337-338`, `MMCA.Store/infra/main.bicep:269-270`); `Telemetry__DisableAspNetCoreMetrics` true
  (ADC `:384-385`, Store `:315-316`).*
- *Exporters: `AddOpenTelemetryExporters` `Extensions.Telemetry.cs:217`, OTLP `:219-225`, both-active doc `:214`.
  `AddAzureMonitorExporter` (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs:55`):
  ordering guard and throw `:57-65`, no-op without the connection string `:69-72`, receipt `:76`, sampler-replacement comment
  `:78-81`, `UseAzureMonitor()` `:86`, `EnableTraceBasedLogsSampler = false` `:91`, `SamplingRatio` and `TracesPerSecond = null`
  `:92-96`, log-sampler doc `:42-46`. Tripwire: `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs:91-95`
  (its message names `MMCA.Common.Azure.Startup` or `MMCA.Common.Azure`, which includes it, `:94`).*
- *`OutboxPollFilterProcessor`: doc `:13-15`, class `:17`, sync comment `:19-27` (fitness-test sentence `:25-27`), literals
  `:28-31`, `OnEnd` `:34`, parent walk `:44`, clear `Recorded` `:51`, `IsSuppressedPoll` `:62-66`. The single
  `ProjectReference` (`MMCA.Common.Aspire.csproj:81`) carried. Fitness tests in
  `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Telemetry/`: `FrameworkMeterExportTests.cs:17-32`
  (both directions, facts `:18`, `:29`), `FrameworkActivitySourceExportTests.cs:28-66` (sources `:28`, `:39`; poll-filter
  constants `:52-66`).*
- *Outbox processor partials (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/`):
  `OutboxProcessor.cs` `PollActivityName` `:71` (sync comment `:65-70`), `OutboxActivitySource` `:109`, `SetPendingDepth`
  `:177`; `OutboxProcessor.Fetch.cs` `CountPendingAsync` `:47` (saturated-batch guard `:54-57`, `StartActivity` `:59`),
  `FetchCandidatesAsync` `:79` (`StartActivity` `:85`), `FetchUnblockedCandidatesAsync` `:99` (`StartActivity` `:105`);
  `OutboxProcessor.Retry.cs` `retries_exhausted` `:80-84`, first-attempt retry `:118-125` (guard `:118` requires
  `MaxRetries > 1`), `type_unresolvable` `:130-134`; `OutboxProcessor.Dispatch.cs` `StartOutboxActivity` `:224`,
  `StartActivity` `:237`. `InternalCommandProcessor.cs`: `PollActivityName` `:58`, poll `StartActivity` `:232` and `:273`,
  `InternalCommandExecute` activity name `:795`.*
- *Meter classes: `CqrsMetrics.cs` name `:29`, meter `:31`, command `:34-37`, query `:40-43`, cache `:46-55`, denied
  `:58-61`, timeout `:64-67`; `BrokerMetrics.cs` name `:23`, fault `:32-35` (doc `:27-31`), settle failure `:44-47` (doc
  `:37-43`), dead-letter depth gauge `:54-57` (doc `:49-53`), circuit open `:66-69`; `InternalCommandMetrics.cs` `:21`/`:23`,
  instruments `:39`/`:49`/`:59`/`:68`/`:77`/`:94`/`:106`, lanes `:130`/`:139`/`:145`/`:154`/`:161` (from the audit beyond
  `:21`/`:23`); `IdempotencyMetrics.cs` `:19`, `:41-44`, `:46-49` (kind tag `:37`, from the audit), `:51-54`;
  `SchedulerMetrics.cs` meter `:21`, lag `:51-54`; `AuthenticationServiceBase.cs` `MeterName` `:224`, meter `:253`,
  `mmca.auth.signin` `:256-258`, `mmca.auth.refresh_reuse` `:287-288`; `LoginProtectionService.cs:59` (`mmca.auth.lockout`
  `:68`); `AdminActionMetrics.cs:20` (`mmca.auth.admin_action` `:46`); `McpToolAudit.cs` `:31`, counter `:50-53`, log category
  `:34`; `OriginSigningMetrics.cs` `:12`, counter `:22-25`. Carried and confirmed by the audit: `OutboxMetrics.cs`,
  `OutputCacheMetrics.cs`, `ConcurrencyConflictMetrics.cs`, `BestEffort.cs` (`:95-98`, `:104`, `:109-112`),
  `BrokerWire.cs:19`, `MMCA.Common/Source/Core/MMCA.Common.AI/Observability/AiUsageMeter.cs:26`.*
- *Deployment interval: `Outbox__PollingIntervalSeconds` 300 at `MMCA.ADC/infra/main.bicep:2738`, `:3036`, `:3194`, `:3380`
  and `MMCA.Store/infra/main.bicep:2440`, `:2663`, `:2812`; default 2 at
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxSettings.cs:36`.*
- *SLO alerting, ADC (`MMCA.ADC/infra/main.bicep`), content confirmed by the audit, anchors re-read where marked: incidents
  comment `:431-466` (the original pages `:436-445`, scanner pages `:446-450`, `ResultCode` 0 cancellations `:451-453`, scope
  summary `:454-458`, deploy-skip rationale `:459-466`, both rules `:459-462`; from the audit); `sloAlertSpecs` `:467`:
  `failed-requests` `:468-476` (query `:471`, severity 2 `:475`), `request-rejections` `:477-485` (`:480`, severity 3 `:484`),
  `server-response-time` `:486-494` (`:489`, severity 3 `:493`), `dependency-failures` `:495-503` (`:498`, `leftanti` join
  plus `deploying == 0`, severity 2 `:502`), `resilience-circuit-open` `:507-515` (rationale `:504-506`, severity 2 `:514`),
  `ai-scoring-token-ceiling` `:553-565` (severity 3 `:560`, `P2D`/`PT12H` `:561-562`); `sloAlerts` loop `:568`, identity note
  and `-v2` name `:570-572` (name `:572`); cost rationale `:588-592`, override rationale `:594-597`, defaults `:599`/`:601`,
  `actionGroups` `:625` (from the audit); `actionGroup` `:415`, `emailReceivers` `:421` (from the audit), `alertEmailAddress`
  `:154`; gateway `actions` `:1313-1317` (from the audit); `sloWorkbook` `:1332`, `loadTextContent` `:1341`. Store
  (`MMCA.Store/infra/main.bicep`): `alertEmailAddress` `:139`; `sloAlertSpecs` `:388` (queries `:392`/`:401`/`:410`/`:419`;
  only `:410` carries `deploying == 0`, from the audit), `resilience-circuit-open` `:428-436`, scope summary `:378-382`,
  deploy-skip rationale `:383-387`, `-v2` note `:441-443`, cadence `:453-459` (from the audit).*
- *Extras outside the gated window: ADC SIXTEEN always on plus three gated on `enableSecuritySignalAlerts` (`:178`, default
  false): `sqlAuthFailureAlert` `:1112`, `keyVaultSecretReadAlert` `:1171`, `registryPushAlert` `:1211`. Always on:
  `scheduledQueryAlertSpecs` `:698` with ten keys (`outbox-dead-letter` `:700`, `sql-dependency-failures` `:709`,
  `revision-activation-failed` `:715`, `signalr-backplane-errors` `:721`, `outbox-backlog-age` `:727` (query `:729`),
  `outbox-broker-circuit-open` `:733` (query `:735`), `live-broadcast-dropped` `:739`, `native-push-failed` `:745`,
  `internal-command-backlog-age` `:751` (query `:753`), `mcp-tool-refusals` `:757` (query `:759`, threshold 10 `:760`);
  rationale `:637-697`, per rule `:642-647`/`:648-651`/`:652-657`/`:658-668`/`:669-675`/`:676-679`/`:680-682`/`:683-686`/
  `:687-690`/`:691-697`), loop `:764-765`, severity 2 `:771`; `brokerDeadLetterAlert` `:819` (metric alert, severity 2 `:825`,
  rationale `:801-818` from the audit); `logIngestionCapAlert` `:883` (severity 2 `:890`, PT15M over PT1H `:893-894`, quota
  query `:899`); `authFailureSpikeAlert` `:966` (severity 2 `:973`) and `forbiddenBurstAlert` `:1007` (severity 3 `:1014`),
  standalone because the loop pins severity 2 (`:922-923`); `keyRingAccessAlert` `:1067` (severity 2 `:1074`);
  `gatewayAvailabilityAlert` `:1290` (severity 1 `:1296`) over `gatewayHealthWebTest` `:1257` (`Locations` `:1273`,
  `RequestUrl` `/health` `:1279`). Store: EIGHT always on, `outboxDeadLetterAlert` `:517` (severity 2 `:524`),
  `brokerDeadLetterAlert` `:577` (severity 2 `:583`), `revisionActivationAlert` `:638`, `internalCommandBacklogAgeAlert` `:687`
  (severity 2 `:694`), `authFailureSpikeAlert` `:755`, `forbiddenBurstAlert` `:795`, `logIngestionQuotaAlert` `:841`,
  `gatewayAvailabilityAlert` `:1216` (severity 1 `:1222`) over `gatewayHealthWebTest` `:1183` (`Locations` `:1199`,
  `RequestUrl` `:1205`); SIX gated on `enableSecuritySignalAlerts` (`:50`, default false): `sqlAuthFailureAlert` `:891`,
  `signInFailureAlert` `:932`, `stripeWebhookSignatureAlert` `:980`, `keyVaultSecretReadAlert` `:1052`, `registryPushAlert`
  `:1092`, `keyRingAccessAlert` `:1135`. MMCA.Helpdesk has no `infra/` directory (carried). The alert-to-runbook build gate
  is left to Article 34.*
- *Records: ADR-062 (`Website/docs-src/adr/062-slo-alerting-as-code.md:4`, accepted 2026-08-01, carried; the `-v2` name
  collision and identity text `:192-197`, re-read). ADR-041 revisions (`Website/docs-src/adr/041-observability-and-telemetry.md`)
  carried from 2026-10-29. Rubric section 13 at `Website/docs-src/governance/ArchitectureEvaluationCriteria.md:403`, criteria
  `:408-413`, weight 2 `:421` (carried). Group G16: `### OutboxPollFilterProcessor` in
  `Website/docs-src/onboarding/group-16-aspire-orchestration.md` (carried). Anchor facts this run: MMCA.Common v1.344.0
  (`MMCA.Common/FACTS.md:14`), 30 packages, 149 ADRs, range 001-149 (`Website/docs-src/adr/README.md`); the article body
  states none of these numbers.*

- Full series index: https://ivanball.github.io/writing.html
