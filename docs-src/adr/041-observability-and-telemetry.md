# ADR-041: Observability and Telemetry Strategy

## Status
Accepted (2026-07-10). Amended (2026-07-23) to document the `Telemetry:DisableHttpClientMetrics` and
`Telemetry:DisableRuntimeMetrics` cost knobs and to correct the meter/activity-source literal
citations. Amended (2026-07-25) to describe how the CQRS logging decorators actually record duration
(a per-path `RecordDuration` helper, not a `finally`) and to rebase the decorator outcome-tag, outbox
poll-span, and `OutboxProcess` parent-context citations onto their current lines. Amended
(2026-07-28) to rebase the Aspire service-defaults citations (the sampling and cost-knob helpers, the
two exporter reads) and the outbox dead-letter increment onto their current lines. Amended
(2026-08-01) to rebase the ASP.NET Core/`HttpClient` tracing citation, the CQRS duration-literal
citations, the outbox poll-span-filter clear statement, the outbox meter/counter/activity-source
declarations, the dead-letter increment call site, the poll-span open site, the `OutboxProcess`
span-start site, and the correlation-id response-header citation onto their current lines. Amended
(2026-08-07) to record that the outbox meter and dead-letter counter now live in a dedicated
`OutboxMetrics` type rather than in `OutboxProcessor`, to document the second dead-letter increment
on the retries-exhausted path and the `reason` tag that separates the two, and to rebase the Aspire
service-defaults, CQRS metric-literal, and outbox span citations onto their current lines. Amended
(2026-08-18) to record two new meter families (`MMCA.Common.OutputCache`, `MMCA.Common.BestEffort`), to
correct the meter inventory this record has been under-reporting, and to note that the correlation id
now starts one hop earlier, at the Gateway; see the Revision (2026-08-18) at the end. Amended
(2026-08-31) to record the application logging pipeline (Serilog as one additional provider beside the
OpenTelemetry one, never a replacement `ILoggerFactory`), its level and file-sink policy, the pre-DI
bootstrap logger, and which hosts adopt it; see the Amended (2026-08-31) section at the end. Amended
(2026-09-03): `MMCA.Store.UI.Web` now calls `AddCommonSerilog` instead of hand-rolling the same
configuration inline, so the "defaults exist in two shapes" cost that amendment recorded is gone and
eight hosts share one helper; its `Program.cs` citations and the per-host `AddCommonSerilog` /
bootstrap-factory line anchors are rebased onto their current lines. Amended again (2026-09-03) to
record the probe-telemetry cost knob (`Telemetry:FilterProbeTelemetry`, the one knob that is on by
default) and the metric-drop views that make the two metrics knobs authoritative over the Azure
Monitor distro, and to rebase the Aspire service-defaults, CQRS decorator and outbox citations (the
outbox processor and its metrics now live under `Persistence/Outbox/Processing/`) onto their current
lines; see the "Amended (2026-09-03): probe telemetry" section at the end.
Revised 2026-09-07 (the Log Analytics daily cap gained a cap-reached alert in both apps, SQL
auditing and resource diagnostics are deployed in ADC and Store, Store alerts on a security signal,
and Store scrubbed email addresses out of stored reviewer names).
Revised 2026-09-11 (the meter subscription block carries eight meters now, the eighth being
`MMCA.Common.InternalCommands`, which also adds a second trace source and a second poll span the
poll filter drops; the `MMCA.Common.AI` meter is defined but not subscribed there; and every
`Extensions.cs` and CQRS-decorator citation is rebased onto its current line. See the Revision
(2026-09-11) at the end).
Amended again (2026-09-11) to record a ninth subscribed meter, `Polly`, with the
`Telemetry:EnablePollyDurationMetrics` cost knob that keeps its two duration histograms off by
default, and to record that the CQRS logging decorators now log a thrown exception at Warning without
the exception object while their duration histograms and outcome tags stay exactly as this record
describes them. The eight-meter count in the entry above is superseded, and the metrics configuration
moved into its own `ConfigureMetrics` method, so the subscription block no longer sits at the lines
the earlier entries cite. See the "Amended (2026-09-11): the Polly meter" section at the end.
Revised 2026-09-19 (`MMCA.Common.AI` is now subscribed in the meter chain and added as a trace
source, so the block carries ten subscribed meters: nine `MMCA.Common.*` plus `Polly`. Both
2026-09-11 entries above are superseded on those two points, the one that records the AI meter as
defined but not subscribed and the one that counts nine. See the Revision (2026-09-19) at the end).
Revised 2026-09-25 (`MMCA.ADC.UI.Web` now calls `AddCommonSerilog` as well, so nine hosts share the
helper and the two Gateways are the only hosts without Serilog; the per-host `AddCommonSerilog`,
bootstrap-factory and call-order citations in the Amended (2026-08-31) section are rebased onto their
current lines. The "eight hosts" count in the first 2026-09-03 entry above is superseded).
Revised 2026-10-01 (ASP.NET Core metrics are now behind a third cost knob,
`Telemetry:DisableAspNetCoreMetrics`, which both production deployments turn on; see Revision below).
Revised 2026-10-06: the correlation middleware also discards a non-printable-ASCII id, Store's auth alert counts 401 and 429, the bootstrap logger factory lives until the host exits, and `GlobalExceptionHandler` writes its Error row only on its 500 path (cross-tenant and bad-request rejections log Warning).
Revised 2026-10-07: Context and the rejected-alternative now separate unsampled tracing (the largest line item) from sampled traces (metrics measured larger in every recorded window), an outbox message with no stored trace context gets no `OutboxProcess` span, and the outbox, ADC bicep, ADC Conference `Program.cs` and `GlobalExceptionHandler` anchors are rebased after the v1.232.1 and v1.233.0 releases.
Revised 2026-10-21: `StartOutboxActivity` runs once per dispatched message (a message a lease renewal found re-claimed (lost) is skipped before it), and the `Extensions.Telemetry.cs`, outbox, Store bicep and host `Program.cs` anchors are refreshed.
Revised 2026-10-24: OTLP is the only built-in exporter; Azure Monitor moved to the `AddAzureMonitorExporter()` call in MMCA.Common.Azure ([ADR-134](134-cloud-neutral-core-vendor-adapters.md)), and the Decision's exporter bullet is corrected in place. See Revision (2026-10-24) at the end.
Revised 2026-10-25: a second vendor exporter, `AddGoogleCloudTelemetryExporter()` in MMCA.Common.Gcp, sends traces and logs to the Google Cloud Telemetry API; metrics go through the Google-built Collector, and the collector-free metrics path is recorded as a rejected alternative. See Revision (2026-10-25) at the end.
Revised 2026-10-26: the meter chain carries eleven subscriptions (ten `MMCA.Common.*` plus `Polly`) now that `MMCA.Common.Persistence` and its `persistence.concurrency.conflict` counter are subscribed, superseding the ten-meter count of the 2026-09-19 entry, and the `Extensions.Telemetry.cs`, `OutboxProcessor.cs` and bicep anchors in the live sections are refreshed. See Revision (2026-10-26) at the end.
Revised 2026-10-28: records alerting the earlier re-verifications omitted (ADC has carried the same 401/429 auth-failure alert as Store since 2026-10-19, and both apps carry a 403 forbidden-burst alert at severity 3, Store since 2026-09-07 and ADC since 2026-10-19), and the bicep, host `Program.cs` and `DbUpdateExceptionHandler` anchors the dated sections keep are given their current locations. See Revision (2026-10-28) at the end.
Revised 2026-11-12: `AddAzureMonitorExporter()` lives in the new `MMCA.Common.Azure.Startup` package (call name unchanged), a third vendor exporter, `AddAwsTelemetryExporter()` in MMCA.Common.Aws, sends traces and logs (never metrics) to AWS, and the `MMCA.Common.InternalCommands` meter carries five `internal_commands.lane.*` instruments for the webhook delivery lane ([ADR-142](142-outbound-webhooks-and-delivery-lane.md)); the Decision's exporter bullet is corrected in place. See Revision (2026-11-12) at the end.
Revised 2026-11-23: the meter chain carries twelve subscriptions (eleven `MMCA.Common.*` plus `Polly`) now that `MMCA.Common.Auth` and its `mmca.auth.signin` counter are subscribed, the service and Blazor hosts reach `AddCommonSerilog` through the composed `AddMmcaServiceHost` and `AddMmcaBlazorWebHost` calls rather than from their own `Program.cs`, ADC's auth-failure alert no longer matches Store's (it adds the sign-in counter, threshold 25), and the live-section anchors are refreshed. See Revision (2026-11-23) at the end.
Revised 2026-12-02 (MMCA.Common v1.329.0, `MMCA.Common/CHANGELOG.md:13`): `MMCA.Common.Azure` no longer type-forwards `AzureMonitorExporterExtensions`; the class lives only in `MMCA.Common.Azure.Startup`, which `MMCA.Common.Azure` references (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/MMCA.Common.Azure.csproj:39`), so the call a host writes is unchanged and only a binary compiled against an older `MMCA.Common.Azure` is rebuilt (`MMCA.Common/UPGRADING.md:39`). The Decision's exporter bullet is corrected in place; the Revision (2026-11-12) item citing `TypeForwards.cs` stays as recorded.

Revised 2026-12-03 (MMCA.Common v1.331.0): `AddAzureMonitorExporter()` hands `Telemetry:TracesSampleRatio` to the Azure Monitor distro, whose own sampler otherwise replaces the host's, and the framework trace sources are one exported list, `Extensions.FrameworkActivitySourceNames`, held equal to the sources Common creates by a fitness test. The Decision's sampling and exporter bullets are corrected in place and a trace-sources bullet is added. See Revision (2026-12-03) at the end.

Revised 2026-12-06: the CQRS `outcome` tag gains a fourth value, `cancelled`, the `MMCA.Common.Cqrs` and `MMCA.Common.Outbox` meters' further instruments are recorded, the framework meters are one exported list (`FrameworkMeterNames`) pinned by a fitness test so a drift in an `MMCA.Common.*` meter name fails a test rather than silently stopping export, `AddAzureMonitorExporter()` makes one `UseAzureMonitor()` call and switches off the distro's trace-based log sampler, the always-on SignalR access-token redaction processor is recorded, the outbox has a third `OutboxPoll` span and its `OutboxProcess` parent carries the stored trace flags and is marked remote, the runtime knob subscribes the `System.Runtime` meter, and the live-section anchors are refreshed. See Revision (2026-12-06) at the end.
Amended 2026-12-07 (MMCA.Common 1.339.0): `AddServiceDefaults()` also turns on log redaction with an erasing fallback, so a `[Pii]` member logged through a source-generated logger reaches every provider erased (source-generated logging only). The decision and its limits are recorded where the `[Pii]` marker is owned, in [ADR-005](005-soft-delete-vs-erasure.md) Amendment (2026-12-07, MMCA.Common 1.339.0).
Revised 2026-12-08: the Google Cloud exporter's token service bounds the host start's wait for its first token at 10 seconds before the fetch carries on in the background, and the live-section anchors are refreshed after `OutboxProcessor` and `AuthenticationServiceBase` were split into partial files and `Extensions.cs` and `MMCA.ADC/infra/main.bicep` moved. See Revision (2026-12-08) at the end.
Revised 2026-12-18: the meter chain carries fourteen subscriptions (thirteen `MMCA.Common.*` plus `Polly`) now that `MMCA.Common.Mcp` and `MMCA.Common.OriginSigning` are subscribed, `MMCA.Common.Auth` carries four counters, `DbUpdateExceptionHandler` logs an expected conflict at Warning, `AddCommonSerilog` removes the default console provider, Store has a sign-in-counter alert behind a switch, and the live-section anchors are refreshed. See Revision (2026-12-18) at the end.
Revised 2026-12-24 (MMCA.Common v1.353.0): a generic read that no handler runs is named and timed too, in the SQL comment, in `cqrs.query.duration` and in the profiler, and the CQRS bullet of the Decision is corrected in place; see Revision (2026-12-24).

## Context
The framework is a modular monolith whose modules extract into standalone services (ADR-008), so
the same telemetry has to make sense whether a request stays in one process or crosses a gateway and
several service hosts. OpenTelemetry auto-instrumentation (ASP.NET Core, `HttpClient`, the .NET
runtime) gives generic HTTP and runtime signals for free, but it is blind to the two paths that carry
almost all of the framework's own work: the CQRS use-case pipeline (ADR-014) and the outbox
(ADR-003). "How long is this command taking and how often does it fail" and "is the outbox
dead-lettering" are not questions auto-instrumentation can answer.

Two cost forces pull the other way. A deployed fleet polls every relational outbox around the clock,
so idle poll spans would dominate Application Insights ingestion if exported, and full-fidelity
tracing is the largest observability line item (`MMCA.ADC/infra/main.bicep:338`-`:341`,
`MMCA.Store/infra/main.bicep:264`-`:267`), which is why both deployments sample traces at 25%
(`MMCA.ADC/infra/main.bicep:343`-`:344`, `MMCA.Store/infra/main.bicep:269`-`:270`). With sampling
on, metrics are the line every recorded measurement puts on top: the `http.client.*` gauges plus the
runtime instruments were about 65% of AppMetrics over 2026-08-03..09
(`MMCA.ADC/infra/main.bicep:369`-`:375`, behind the HttpClient and runtime knobs), AppMetrics stayed
about 63% of workspace ingestion in ADC (67% in Store) over 2026-08-01..22 after those two groups
were dropped (`MMCA.ADC/infra/main.bicep:404`-`:409`, `MMCA.Store/infra/main.bicep:329`-`:334`,
behind the 300s export interval), and the ASP.NET Core meter family alone was 73% over
2026-09-22..28 (`MMCA.ADC/infra/main.bicep:385`-`:388`, behind the ASP.NET Core knob). The framework needs custom instrumentation
where auto-instrumentation is blind, plus knobs that cut telemetry cost without going dark. This
cross-cutting observability decision was implemented but named by no existing ADR; this record
captures it.

## Decision
Standardize telemetry in the shared Aspire service defaults, add framework-specific instrumentation
for the CQRS and outbox paths, and expose cost knobs with fail-safe defaults.

- **One shared telemetry baseline on every host.** `ConfigureOpenTelemetry`
  (`Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:120`) wires OpenTelemetry logging with
  formatted messages and scopes (`Extensions.Telemetry.cs:122`, the two flags at `:124`-`:125`),
  metrics through `ConfigureMetrics` (called at `:129`, declared at `:293`) from ASP.NET Core,
  `HttpClient` and the runtime (each gated behind a cost knob, see below), and
  tracing from ASP.NET Core and `HttpClient`, added either with the probe-telemetry filters attached
  (`Extensions.Telemetry.cs:153`-`:156`) or plain (`Extensions.Telemetry.cs:160`-`:161`) depending on
  the knob the Amended (2026-09-03) section records. It is called from `AddServiceDefaults`
  (`Source/Hosting/MMCA.Common.Aspire/Extensions.cs:47`, declared at `:45`), so a host opts in once and
  every project in the Aspire model inherits the same pipeline.

- **Custom RED metrics from the CQRS pipeline.** A single meter `MMCA.Common.Cqrs`
  (`Source/Core/MMCA.Common.Application/UseCases/Decorators/CqrsMetrics.cs:33`, created at `:35`)
  publishes two duration histograms: `cqrs.command.duration` (`CqrsMetrics.cs:38`-`:39`) and
  `cqrs.query.duration` (`CqrsMetrics.cs:44`-`:45`), both in milliseconds. Every path is measured
  without a `finally`: each logging decorator records one duration on each of its four exits. The
  command decorator does it through a private helper that calls
  `CqrsMetrics.CommandDuration.Record(...)` tagged by `command` and `outcome`
  (`Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingCommandDecorator.cs:110`, in the
  `RecordDuration` helper declared at `:109`), and the query decorator calls
  `CqrsMetrics.RecordQueryDuration`, which tags `query` and `outcome` (`CqrsMetrics.cs:77`-`:81`).
  A generic read that no handler runs is recorded in the query histogram as
  `read:{Entity}.{Operation}` (Revision (2026-12-24)).
  The `outcome` tag takes `completed`, `failed` (a `Result` failure), `cancelled` (the caller's own
  token was cancelled, caught as an `OperationCanceledException` while that token reports
  cancellation, so a client disconnect or host shutdown is not counted as an exception) or
  `exception`, one call site per path (`LoggingCommandDecorator.cs:55`, `:50`, `:68`, `:88`, the
  cancellation catch at `:60`; the query equivalents at `LoggingQueryDecorator.cs:51`, `:46`, `:64`,
  `:80`, catch at `:56`; the four values documented at `CqrsMetrics.cs:12`-`:14`), so count gives
  rate, the tag gives errors, and the histogram gives duration. The same meter also carries four
  counters the other CQRS decorators increment: `cqrs.query.cache.hit` and `cqrs.query.cache.miss`
  (`CqrsMetrics.cs:50`-`:51`, `:56`-`:57`), `cqrs.authorization.denied.count` (`:62`-`:63`) and
  `cqrs.timeout.count` (`:68`-`:69`). The Aspire host subscribes the meter by name through the
  `FrameworkMeterNames` list (`Extensions.Telemetry.cs:62`, see the meter-list bullet below).

- **Outbox metrics, led by a dead-letter counter.** The outbox instruments live in their own static type
  (`Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxMetrics.cs:16`), which
  owns the meter `MMCA.Common.Outbox` (`OutboxMetrics.cs:19`) and the counter `outbox.dead_letter.count`
  (`OutboxMetrics.cs:41`-`OutboxMetrics.cs:42`). `OutboxProcessor`, a partial class split by concern
  across `OutboxProcessor.cs`, `OutboxProcessor.Retry.cs`, `OutboxProcessor.Dispatch.cs` and
  `OutboxProcessor.Fetch.cs` (among others) under
  `Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/`, increments
  it on both dead-letter paths, tagged by `event_type` and by a `reason` that tells them apart:
  `type_unresolvable` when a message's event type cannot be resolved and the row has been attempted before
  (`OutboxProcessor.Retry.cs:131`-`:134`, in `HandleUnresolvableType` at `:112`; on the
  row's first attempt, `RetryCount` 0, it is retried once as transient at
  `OutboxProcessor.Retry.cs:118`-`:125`, unless `MaxRetries` is 1 or less), and
  `retries_exhausted` when a failing message reaches `MaxRetries` and drops out of the poll
  (guard at `OutboxProcessor.Retry.cs:74`, increment at `:81`-`:84`; the two reason constants,
  `RetriesExhaustedReason` and `TypeUnresolvableReason`, at `OutboxProcessor.cs:92` and `:98`). The same meter also carries
  `outbox.processed.count` (`OutboxMetrics.cs:47`), the `outbox.dispatch.lag` histogram (`:57`) and
  two observable gauges, `outbox.pending.depth` (`:75`) and `outbox.oldest_pending.age` (`:98`).
  The processor's activity source publishes outbox spans under the same name
  (`OutboxProcessor.cs:109`); both the meter and the trace source are registered by name in the
  Aspire defaults (`Extensions.Telemetry.cs:61` in `FrameworkMeterNames`, `Extensions.Telemetry.cs:89`
  in `FrameworkActivitySourceNames`).

- **Framework meters are one exported list.** `Extensions.FrameworkMeterNames`
  (`Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:59`-`:74`) names the thirteen
  `MMCA.Common.*` meters (the AI one through its shared name constant at `:73`), and
  `ConfigureMetrics` subscribes it (`Extensions.Telemetry.cs:353`) beside Polly's meter (`:360`),
  fourteen framework and Polly subscriptions (the runtime's `System.Runtime` meter at `:346` and the
  ASP.NET Core and `HttpClient` instrumentation at `:404` and `:325` are added separately, each
  behind its cost knob). The names are literals because the Aspire package references none of
  the defining assemblies, so `FrameworkMeterExportTests`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Telemetry/FrameworkMeterExportTests.cs:18`,
  `:29`) holds the list equal to the meters it finds in the `MMCA.Common.*` assemblies beside the
  test assembly (`FrameworkMeterExportTests.cs:66`-`:70`). Those are the packages the Architecture
  test project references (`MMCA.Common.Architecture.Tests.csproj:101`-`:124`) and their
  dependencies, which today hold every meter Common creates; a new meter in a package outside that
  set (the cloud adapters, `Passkeys`, `UI.Web`, `Gateway`, the AI provider packages) would not fail
  the test. The two newest entries are `MMCA.Common.Mcp` (`:71`), whose one counter
  `mmca.mcp.tool.calls` counts MCP tool calls by `tool` and `outcome`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolAudit.cs:31`, `:50`-`:53`, the endpoint of
  [ADR-138](138-mcp-endpoint-over-module-queries.md)), and `MMCA.Common.OriginSigning` (`:72`), whose
  one counter `mmca.origin.verifications` counts the origins a background hop verified by `hop`,
  `outcome` and `action`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningMetrics.cs:12`,
  `:22`-`:25`); [ADR-150](150-authenticated-origin-on-background-hops.md) owns the signing itself.

- **Correlation-ID middleware ties the request together.** `CorrelationIdMiddleware`
  (`Source/Presentation/MMCA.Common.API/Middleware/CorrelationIdMiddleware.cs:21`) uses the
  `X-Correlation-ID` header (`CorrelationIdMiddleware.cs:24`), reading it from the request
  (`CorrelationIdMiddleware.cs:50`; a blank header counts as absent, a supplied id is cut to 64
  characters, `CorrelationIdMiddleware.cs:27`, `:73`, and a cut id holding any character outside
  printable ASCII is discarded, `:78`, because Kestrel refuses to echo it in a response header) or
  falling back to the current W3C trace id and then to `HttpContext.TraceIdentifier`
  (`CorrelationIdMiddleware.cs:51`-`:53`), sets it on the scoped `ICorrelationContext`
  (`CorrelationIdMiddleware.cs:55`), and echoes it on the response
  (`CorrelationIdMiddleware.cs:58`, inside the `OnStarting` callback registered at
  `CorrelationIdMiddleware.cs:56`). The CQRS logging decorators stamp that same id into every log
  scope (read at `LoggingCommandDecorator.cs:27`, stamped by `BeginCommandScope` at `:33`), so logs,
  the correlation id, and the trace id line up for one request.

- **Three high-volume metric families gated behind cost knobs, on by default.** ASP.NET Core metrics
  (`http.server.*`, `kestrel.*`, `aspnetcore.*`, `signalr.server.*`) are added only when
  `Telemetry:DisableAspNetCoreMetrics` is unset or false (`ConfigureAspNetCoreMetrics`,
  `Extensions.Telemetry.cs:390`, knob read at `:392`, adding instrumentation at `:404`), `HttpClient`
  connection and request metrics only when `Telemetry:DisableHttpClientMetrics` is unset or false
  (`Extensions.Telemetry.cs:304`, adding instrumentation at `:325`), and .NET runtime metrics
  (`dotnet.gc.*`, `jit.*`, `thread_pool.*`) only when `Telemetry:DisableRuntimeMetrics` is unset or
  false (`Extensions.Telemetry.cs:332`; the enabled branch subscribes the runtime's own
  `System.Runtime` meter at `:346` rather than adding an instrumentation package). Skipping the
  instrumentation is not enough on its own, so each disabled branch also drops the whole meter
  family with a `View`
  (`Extensions.Telemetry.cs:397`-`:400` for every meter under the `Microsoft.AspNetCore.` prefix,
  `:317`-`:321` for `System.Net.Http` plus `System.Net.NameResolution`, `:337`-`:340` for
  `System.Runtime`): the Azure Monitor distro adds those meters itself, and a `View` applies to the
  whole `MeterProvider` regardless of which component added them, which is what makes each knob
  authoritative rather than advisory. All three keys are read by `IsInstrumentationDisabled`
  (`Extensions.Telemetry.cs:258`-`:259`), which drops the family only when the value parses as boolean `true`; absent,
  blank, or unparseable falls back to keeping the instrumentation, so a typo cannot silently blind a
  whole metric family. A deployed host sets any of them to `true` to cut ingestion cost; outbound
  dependency latency is still captured as traces when `HttpClient` metrics are dropped, and request
  latency and failures still come from the request traces when ASP.NET Core metrics are dropped. Both
  production deployments set `Telemetry__DisableAspNetCoreMetrics` to `true`
  (`MMCA.ADC/infra/main.bicep:390`-`:391`, `MMCA.Store/infra/main.bicep:315`-`:316`), so neither
  exports the ASP.NET Core meter family, and both set the `HttpClient` and runtime knobs to `true`
  as well (`MMCA.ADC/infra/main.bicep:377`-`:378`, `:381`-`:382`;
  `MMCA.Store/infra/main.bicep:302`-`:303`, `:306`-`:307`).

- **Head-based sampling as a cost knob, off by default.** `Telemetry:TracesSampleRatio`
  (`Extensions.Telemetry.cs:193`, parsed by `TryGetTraceSampleRatio` at `Extensions.Telemetry.cs:235`,
  which reads the key at `Extensions.Telemetry.cs:238`) is unset by default, so a host samples everything and behavior does not
  change. A deployed host sets a ratio in
  the open interval (0,1) to keep that fraction of traces; the value wraps a `TraceIdRatioBasedSampler`
  in a `ParentBasedSampler` (`Extensions.Telemetry.cs:194`) so a sampled-in request keeps its whole
  trace across service boundaries. A key that is absent, unparseable, or outside (0,1) falls back to
  sample-all (`Extensions.Telemetry.cs:239`-`:244`), so a typo can never silently drop all telemetry.
  Under Azure Monitor the same ratio governs: the distro installs its own trace sampler, which
  replaces the host's, so `AddAzureMonitorExporter()` makes one parameterless `UseAzureMonitor()`
  call (the overload that binds the distro's own `AzureMonitor` configuration section,
  `MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs:82`-`:86`)
  and applies its own settings afterwards with `PostConfigure<AzureMonitorOptions>` (`:87`-`:97`):
  when a ratio parsed (`:85`) it sets `SamplingRatio` and clears `TracesPerSecond` (`:94`-`:95`), a
  fixed-percentage sampler in place of the distro's rate-limited default; with no ratio configured
  the distro's default stands (documented at `:36`-`:39`, pinned by
  `MMCA.Common/Tests/Hosting/MMCA.Common.Azure.Startup.Tests/Telemetry/AzureMonitorSamplerPrecedenceTests.cs`).
  The same `PostConfigure` switches off the distro's trace-based log sampler
  (`EnableTraceBasedLogsSampler = false`, `:91`, documented at `:41`-`:47`), so a log record is
  exported whether or not the trace it was written in was sampled: sampling stays trace-only and
  log volume is governed by the log-level floor.

- **Framework trace sources are one exported list.** `Extensions.FrameworkActivitySourceNames`
  (`Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:87`-`:93`) names every trace source the
  Common packages publish (`MMCA.Common.Outbox`, `MMCA.Common.Messaging`,
  `MMCA.Common.InternalCommands` and the AI package's source), and `ConfigureOpenTelemetry` subscribes
  it beside the host's application-name source (`Extensions.Telemetry.cs:132`-`:133`). The names are
  literals because the Aspire package references none of the defining assemblies, so
  `FrameworkActivitySourceExportTests`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Telemetry/FrameworkActivitySourceExportTests.cs:28`,
  `:39`, `:52`) holds the list equal to the activity sources Common actually creates, and holds
  `OutboxPollFilterProcessor`'s source and operation names to it, so a new source cannot ship
  unexported.

- **Outbox poll spans are filtered out of export.** `OutboxPollFilterProcessor`
  (`Source/Hosting/MMCA.Common.Aspire/Telemetry/OutboxPollFilterProcessor.cs:17`), registered before
  the exporters (`Extensions.Telemetry.cs:171`), clears the `Recorded` flag on the recurring `OutboxPoll` span
  and its children (`OutboxPollFilterProcessor.cs:51`), and on the internal-command queue's
  `InternalCommandPoll` span the same way (`OutboxPollFilterProcessor.cs:65`-`:66`). Each poll
  query runs inside a span of that name (named at `OutboxProcessor.cs:71`): `FetchCandidatesAsync`
  (`OutboxProcessor.Fetch.cs:79`, span started at `:85`), `FetchUnblockedCandidatesAsync` (`:99`, span
  at `:105`) and the backlog count in `CountPendingAsync` (`:47`, span at `:59`), so
  steady-state polling does not flood Application Insights. Real
  outbox work is untouched: each per-message `OutboxProcess` span is started by `StartOutboxActivity`
  (called once per dispatched message at `OutboxProcessor.Dispatch.cs:113`, declared at
  `OutboxProcessor.Dispatch.cs:224`; a message a lease renewal found re-claimed (lost) is skipped before that call,
  `OutboxProcessor.Dispatch.cs:107`-`:111`) under an
  explicit parent context restored from the message's stored trace id, span id and trace flags and
  marked remote (`OutboxProcessor.Dispatch.cs:231`-`:235`), so the parent-based sampler
  follows the producer's sampling decision; span started at
  `OutboxProcessor.Dispatch.cs:237`-`:240`, so it is never a child of the poll span. A
  message that stored no trace or span id gets no `OutboxProcess` span at all
  (`OutboxProcessor.Dispatch.cs:226`-`:229`).

- **SignalR access tokens are redacted from trace URLs.** `AccessTokenQueryRedactionProcessor`,
  registered after the poll filter and ahead of the exporters (`Extensions.Telemetry.cs:177`), always
  on, rewrites the `?access_token=` query value a SignalR WebSocket client sends out of the URL tags
  the ASP.NET Core and `HttpClient` instrumentation record (reason at `Extensions.Telemetry.cs:173`-`:176`);
  the hub's query-string authentication is unaffected. The probe filter processor follows it when
  its knob is on (`Extensions.Telemetry.cs:184`).

- **OTLP built in, vendor exporters by adapter.** `AddOpenTelemetryExporters` (`Extensions.Telemetry.cs:217`)
  enables OTLP when `OTEL_EXPORTER_OTLP_ENDPOINT` is present (read at `:219`-`:220`, the Aspire dashboard
  sets it, exporter wired at `:224`), and OTLP is the only exporter the framework wires. A vendor
  backend is one adapter call made after `AddServiceDefaults()`, and each adapter refuses to run before
  it, because the poll-span and probe filter processors must sit ahead of the vendor exporter (the core
  leaves its `ServiceDefaultsTelemetry` marker at `Extensions.Telemetry.cs:201`). Three adapters exist.
  Azure Monitor is `AddAzureMonitorExporter()`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs:55`,
  one `UseAzureMonitor()` call at `:86`, see the sampling bullet above), in the `MMCA.Common.Azure.Startup` package that `MMCA.Common.Azure`
  references (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/MMCA.Common.Azure.csproj:39`), for a
  host whose cloud deployment sets `APPLICATIONINSIGHTS_CONNECTION_STRING`. AWS is
  `AddAwsTelemetryExporter()`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsTelemetryExporterExtensions.cs:89`, order check at
  `:91`-`:99`), gated on `AwsTelemetry:Region` (`:47`, a no-op when blank at `:105`-`:108`), which sends
  traces to X-Ray and, only when a log group and stream are both set, logs to CloudWatch Logs
  (`:148`-`:161`), and no metrics (`:66`-`:69`); the Revision (2026-11-12) at the end records it. Google
  Cloud is `AddGoogleCloudTelemetryExporter()`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleCloudTelemetryExporterExtensions.cs:101`, order
  check at `:103`-`:111`), gated on `GoogleCloudTelemetry:ProjectId` (`:23`, read at `:113`, a no-op
  when blank at `:117`-`:120`) with an optional `GoogleCloudTelemetry:Endpoint` (`:26`) that defaults to
  `https://telemetry.googleapis.com/` (`:29`, validated by `ResolveEndpoint` at `:157`-`:168`). It
  exports traces and logs only, each through its own batch processor over OTLP http/protobuf to
  `v1/traces` and `v1/logs` (`:139`-`:144`, protocol at `:199`). Each request carries an Application
  Default Credentials bearer token and the `x-goog-user-project` quota-project header
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Telemetry/GoogleCloudTelemetryAuthHandler.cs:18`,
  stamped at `:54`-`:56`). The token is held by a hosted service that fetches the first one while the
  host starts and refreshes it every minute, retrying a failure after 30 seconds
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Telemetry/GoogleCloudTelemetryAccessToken.cs:35`, `:38`,
  first fetch in `StartAsync` at `:51`-`:68`; registered at
  `GoogleCloudTelemetryExporterExtensions.cs:129`-`:131`), because the OTLP HTTP exporter sends through the synchronous `HttpClient.Send` while Google credentials hand out
  tokens asynchronously only (`GoogleCloudTelemetryAccessToken.cs:12`-`:15`). The host start waits
  for that first token at most `StartupFetchTimeout`, 10 seconds (`:45`), and then carries on while
  the fetch finishes in the background (`:57`-`:62`), so an unresponsive metadata server or token
  endpoint cannot hold the host's start. Until a token arrives the
  handler refuses each export locally rather than send it unauthenticated
  (`GoogleCloudTelemetryAuthHandler.cs:46`-`:51`). The exporter options clear their headers, so an
  `OTEL_EXPORTER_OTLP_HEADERS` value meant for the vendor-neutral exporter never reaches Google
  (`GoogleCloudTelemetryExporterExtensions.cs:200`, reason at `:188`-`:191`). The call stamps
  `gcp.project_id` on the shared OpenTelemetry resource (`:38`, `:138`), which every exporter on the
  host then also carries (`:74`-`:75`). Metrics are not exported by this call: the Telemetry API takes
  at most 200 data points per metric request and OpenTelemetry .NET has no supported way to split one
  `Metric` across requests, so a Google host ships metrics by pointing `OTEL_EXPORTER_OTLP_ENDPOINT` at
  the Google-built OpenTelemetry Collector, its batch processor configured to cap each request at 200 points
  (`:78`-`:86`). Any of these can be active at once, so local development ships to the Aspire
  dashboard and a deployed host ships to its cloud backend with one adapter call (corrected in place
  2026-10-24 and extended 2026-10-25; see the Revisions (2026-10-24) and (2026-10-25) at the end).

## Rationale
- **Instrument only where auto-instrumentation is blind.** The CQRS RED histograms and the outbox
  dead-letter counter cover the two framework-owned hot paths; everything else (HTTP, runtime) rides
  the free auto-instrumentation, so the custom surface stays small.
- **RED at the decorator, not in every handler.** The CQRS pipeline already wraps every handler in a
  logging decorator (ADR-014), so recording duration and outcome there makes metrics a byproduct of a
  pipeline layer that exists, with no per-handler discipline (the invariant-over-discipline posture, ADR-015).
- **A single correlation id with a W3C fallback.** Whether or not a client supplies
  `X-Correlation-ID`, one id stitches the logs of a request together and matches the trace, which is
  what an operator needs first when a distributed call goes wrong.
- **Cost knobs default to safe.** Sampling, poll-span filtering, and the ASP.NET Core, `HttpClient` and runtime
  metric toggles are the levers a FinOps owner reaches for (COST.md), and all fail toward keeping data:
  sampling is off unless configured, an out-of-range ratio is ignored, only idle poll spans are
  dropped, and a metric family drops only on an explicit boolean `true` (a typo keeps it on).
- **`ParentBased` keeps distributed traces coherent.** An extracted-service deployment (ADR-008) needs
  a sampled-in request to stay sampled end to end; a per-hop random sampler would shred cross-service
  traces.

## Trade-offs
- **Custom instrumentation carries a maintenance cost.** The Aspire package has no reference to
  Application or Infrastructure by design, so the meter and activity-source names are duplicated as
  literals (the fourteen meter subscriptions, thirteen `MMCA.Common.*` in `FrameworkMeterNames` at
  `Extensions.Telemetry.cs:59`-`:74` plus Polly at `Extensions.Telemetry.cs:360`, the trace sources
  in `FrameworkActivitySourceNames` at `Extensions.Telemetry.cs:87`-`:93`,
  and the sync notes at `CqrsMetrics.cs:9`-`:10`,
  `OutboxMetrics.cs:9`-`:10`, `ConcurrencyConflictMetrics.cs:9`-`:10`,
  `AuthenticationServiceBase.cs:199`-`:201` (on `AuthSignInMetrics` at `:204`) and
  `OutboxPollFilterProcessor.cs:19`-`:27`). For the thirteen `MMCA.Common.*` meter names, the trace
  sources and the poll filter's constants (`OutboxPollFilterProcessor.cs:28`-`:31`), a rename on
  one side does not silently stop export: `FrameworkMeterExportTests` and
  `FrameworkActivitySourceExportTests` hold them equal to what Common creates, so the drift fails a
  test. The Polly literal has no such check: its test creates its own meter from the constant
  (`MMCA.Common/Tests/Hosting/MMCA.Common.Aspire.Tests/Telemetry/PollyResilienceMetricsTests.cs:128`),
  so a rename of Polly's meter would still go unnoticed. Keeping the
  literals in step is the price of the decoupled package graph.
- **Sampling trades trace completeness for cost.** A sampled-out trace is simply gone; deep debugging
  of a specific request can miss it. Metrics and logs are unaffected (sampling is trace-only), so RED
  rates and error counts stay whole even at a low ratio.
- **Poll-span filtering hides steady-state outbox activity.** The dead-letter counter and per-message
  `OutboxProcess` spans remain, but "is the poller alive and looping" cannot be answered from traces
  alone, by design (that signal is metrics and the dead-letter counter, not spans).
- **Cross-service trace continuity depends on stored ids and the parent decision.** A linked
  `OutboxProcess` trace only reconnects when the producer captured the trace and span ids on the
  message; `ParentBased` sampling that dropped the originating trace also drops the linked span.
- **Exporters and sampling are opt-in per host.** A host that sets neither exporter variable emits to
  nothing, and a misconfigured ratio fails toward sample-all (higher cost) rather than toward silence:
  the intended bias, but it means a cost surprise is possible where a data gap is not.

## Revision (2026-08-18)
Two meters and one hop.

**Two new failure counters, each on its own meter.** `cache.eviction.failed`, tagged `cache_tag`, on
`MMCA.Common.OutputCache`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheMetrics.cs:19`, instrument at
`:29-37`) counts a cross-service output-cache eviction that failed for one tag
([ADR-026](026-caching-strategy.md)'s Revision (2026-08-18)); and `besteffort.dispatch.failed`, tagged
`operation`, on `MMCA.Common.BestEffort`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Services/BestEffort.cs:102`, instrument at `:107-115`)
counts a swallowed fire-and-forget side effect, the helper's whole purpose being that the caller does
not see the failure. Both are subscribed in the Aspire defaults
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:206-207`).

**The meter inventory in the Decision above is wrong and has been for a while.** This record names two
meters, and [ADR-087](087-broker-poison-message-handling.md) called `MMCA.Common.Broker` "a third",
which was already an undercount. The authoritative list is the subscription block itself
(`Extensions.cs:201`-`Extensions.cs:208`), which carried **seven** at that point:
`MMCA.Common.Outbox`, `MMCA.Common.Cqrs`, `MMCA.Common.Idempotency`, `MMCA.Common.Scheduler`,
`MMCA.Common.Broker`, `MMCA.Common.OutputCache`, `MMCA.Common.BestEffort`. Two of them
(`Idempotency`, `Scheduler`) were never recorded here at all. Read that block, not this prose, when
the question is what the framework exports (it carries ten today; see the Revision (2026-09-19)).

**Correlation now starts at the edge.** [ADR-088](088-gateway-edge-responsibilities.md) adds a
context-free `GatewayCorrelationMiddleware` that ensures `X-Correlation-ID` on the way in and echoes it
on the way out, writing it onto the forwarded request so the service-tier `CorrelationIdMiddleware`
adopts it rather than minting its own. The Decision's claim that one id stitches a request together
becomes true across the gateway hop, where it previously began at the first service and left the
Gateway's own logs unlinked. No meter, no span, one header, one hop earlier.

Two costs come with it. **Both new counters are failure-only**, so a healthy system emits nothing on
them and a zero is indistinguishable from a host that never wired the feature, which is exactly the
shape of signal that goes unnoticed until an incident. And neither is wired to an alert or a runbook
section, joining ADR-087's two counters in the gap [ADR-062](062-slo-alerting-as-code.md) describes.
The duplicated-literal cost this record already records in Trade-offs applied to seven names rather
than two from that point on.

## Amended (2026-08-31)
The log side of this record. Until now it named only the OpenTelemetry logging call inside
`ConfigureOpenTelemetry` (`Extensions.cs:132`); what a host actually WRITES its application log lines
through was undocumented.

**Serilog is registered as ONE additional provider, never through `UseSerilog()`.** `AddCommonSerilog`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Logging/SerilogHostExtensions.cs:48`) builds the
framework's logger configuration, publishes it as the global `Log.Logger`
(`SerilogHostExtensions.cs:54`), and adds it to the host's existing factory with
`builder.Logging.AddSerilog(Log.Logger, dispose: true)` (`:55`). The alternative is a silent-failure
trap no code reading surfaces, which is why the rationale lives on the type itself (`:16`-`:20`):
`UseSerilog()` replaces the whole `ILoggerFactory` and with it every other provider, including the
OpenTelemetry to Azure Monitor provider `AddServiceDefaults` wires (`Extensions.cs:48`,
`Extensions.cs:130`). A host that calls it publishes no application log line to Application Insights at
all, while its metrics, traces and health endpoints stay green, so the gap reads as a quiet service
rather than as a misconfiguration. Ordering carries the same weight in the other direction: the helper
runs BEFORE `AddServiceDefaults()` in every host that uses it (for example
`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:104`-`:105`), so the OpenTelemetry
provider joins the factory Serilog is already in. One fitness test pins the invariant: the built
container must contain exactly one `SerilogLoggerProvider`
(`MMCA.Common/Tests/Hosting/MMCA.Common.Aspire.Tests/Logging/SerilogHostExtensionsTests.cs:156`-`:158`).

**Level policy and sinks.** The minimum level is `Debug` in Development and `Information` everywhere
else (`ResolveMinimumLevel`, `SerilogHostExtensions.cs:76`-`:77`, applied at `:107`), with
`Microsoft.EntityFrameworkCore` and `Microsoft.AspNetCore` held at `Warning` (`:108`-`:109`) and a
console sink always (`:110`). The rolling daily file sink is environment-conditional: added everywhere
except Production (`ShouldWriteFileSink`, `:87`-`:88`, applied at `:112`-`:118`), because a production
container writes it to ephemeral disk nothing reads while stdout and the OpenTelemetry provider already
carry the same events, whereas outside Production (local runs and the CI E2E stack) that file is what a
failure gets diagnosed from. A host needing one extra sink or enricher passes the optional `configure`
hook (`:50`, invoked at `:120`) instead of forking the helper.

**A bootstrap logger for the pre-DI window.** Module discovery runs before the DI container exists, so
there is no `ILogger<T>` to resolve yet. `CreateBootstrapLoggerFactory()` (`:67`-`:68`) returns a
factory writing to the same global `Log.Logger`, which each host disposes once startup wiring is done
(`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:126`).

**Adoption is asymmetric, but there is only one shape of it.** Nine hosts call `AddCommonSerilog`,
each in its own `Program.cs` and each ahead of its `AddServiceDefaults()` call: the seven ADC/Store
service hosts, ADC Conference (`:104`), Engagement (`:83`), Identity (`:98`), Notification (`:89`), and
Store Catalog (`:71`), Identity (`:75`), Sales (`:86`), plus both Blazor UI hosts,
`MMCA.ADC.UI.Web` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:49`, `AddServiceDefaults` at
`:51`) and `MMCA.Store.UI.Web` (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:60`,
`AddServiceDefaults` at `:62`). Each of the seven service hosts pairs it with
`CreateBootstrapLoggerFactory()` in the same file (ADC `:366`, `:209`, `:254`, `:190`; Store `:126`,
`:120`, `:133`); the two UI hosts do not, because they discover no modules and so have no pre-DI
window to cover. The asymmetry that remains is the two Gateways, the only hosts with no Serilog at all:
neither references it in its `Program.cs`, and both take the plain OpenTelemetry logging
`AddServiceDefaults` gives them (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:58`,
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:65`).

Two costs come with it. **The invariant is guarded in the framework, not at the consumer**: the one
test above runs in MMCA.Common, and nothing in a host's own build stops a new service from reaching for
`UseSerilog()`, whose failure mode is silence in a place nobody watches for absence. And
**`Information` is not the level that reaches
the queryable store**: [ADR-098](098-aspire-orchestration-not-testing-or-dashboards.md) records the
production thinning that floors the OpenTelemetry logging provider at `Warning` while Serilog keeps
`Information` on container stdout, so the two providers this record puts side by side deliberately
carry different volumes.

## Amended (2026-09-03): probe telemetry
Health probes were the trace bill. Container Apps liveness and readiness probes, the gateway's
downstream aggregate probes, YARP active health checks and the availability web test accounted for
every AppRequests row in both production workspaces, and their children (the health check's SQL
`SELECT 1`, the Redis PING, the gateway's `HttpClient` calls to each backend's `/alive`) for most of
the AppDependencies rows. None of it carries end-user signal, and none of it is touched by
`Telemetry:TracesSampleRatio`, because probe spans are exactly what a ratio sampler is asked to keep
proportionally.

**A third cost knob, and the only one that defaults to on.** `Telemetry:FilterProbeTelemetry`
(`Extensions.cs:37`) is read by `IsProbeTelemetryFilterEnabled`
(`Extensions.cs:540`-`Extensions.cs:541`) at `Extensions.cs:228`. It inverts the fail-safe direction
of the other knobs on purpose: absent, blank or unparseable all mean "filter", and only an explicit
boolean `false` turns filtering off, for a host debugging its own probes. What a probe path is comes
from one place, `HealthEndpointPaths.IsProbePath`
(`Source/Hosting/MMCA.Common.Aspire/HealthEndpointPaths.cs:29`-`:33`): `/alive`, `/health`, and
anything below `/health/`, case-insensitively.

**Two instrumentation predicates plus one processor, because probe spans arrive by three routes.**
With the knob on, the tracing setup attaches both filters to the default-named instrumentation
options (`Extensions.cs:234`-`Extensions.cs:237`; the unfiltered branch at
`Extensions.cs:241`-`Extensions.cs:242` is plain `AddAspNetCoreInstrumentation` and
`AddHttpClientInstrumentation`). `ProbeTelemetryFilter.ShouldCollectRequest`
(`Source/Hosting/MMCA.Common.Aspire/Telemetry/ProbeTelemetryFilter.cs:40`) refuses the inbound probe
request span and stamps an `mmca.probe` marker tag on it (`ProbeTelemetryFilter.cs:33`, set at
`:51`), because a refused request never gets its `url.path` written and its descendants would
otherwise have no way to recognize their own ancestor.
`ProbeTelemetryFilter.ShouldCollectOutgoing` (`:62`-`:63`) refuses outbound probe calls that are not
descendants of any inbound request, the gateway's `DownstreamServiceHealthCheck` calls and YARP's
active checks, both driven by background timers. The descendants are handled by
`ProbeTelemetryFilterProcessor`
(`Source/Hosting/MMCA.Common.Aspire/Telemetry/ProbeTelemetryFilterProcessor.cs:20`), registered only
when the knob is on and, like the outbox poll filter, before the exporters
(`Extensions.cs:257`): it walks the in-process parent chain (`ProbeTelemetryFilterProcessor.cs:52`),
matches the marker or a server span whose path, route or display name is a probe (`:66`-`:79`), and
clears `Recorded` plus `IsAllDataRequested` (`:59`-`:60`) at both `OnStart` (`:29`) and `OnEnd`
(`:40`), since a client span carries no identifying tag yet when it starts. Unlike the two metrics
knobs, these filters need no view: configuring the default-named options also covers the
instrumentation the Azure Monitor distro adds.

Metrics are deliberately untouched (`Extensions.cs:226`-`Extensions.cs:227`):
`http.server.request.duration`, Kestrel and routing instruments keep flowing, so probe traffic stays
on dashboards.

Two costs come with it. **"Did the probe pass" is no longer answerable from traces**, the same
blindness poll-span filtering already accepts for the outbox, so that question belongs to metrics
and the health endpoints ([ADR-025](025-startup-warmup-readiness.md)) instead. And **this knob fails
toward dropping data** while sampling and the two metrics toggles fail toward keeping it: a host that
adds a real route below `/health/` has its traces filtered by `IsProbePath`'s prefix match with no
error and no log line.

## Revision (2026-09-07)
Telemetry gained the properties that make it usable as evidence, from the 2026-09-07 security review.

1. **The daily ingestion cap is alerted on** (SEC-ADC-47 / SEC-Store-55). A workspace daily cap
   (`MMCA.ADC/infra/foundation.bicep:15`, applied at `:54`; `MMCA.Store/infra/foundation.bicep:57`)
   stops ingestion for every table until the next UTC midnight when it is hit, which silently blinds
   every log-based alert rule in the deployment. Both templates now carry a scheduled query rule that
   fires on the ingestion status event: ADC at `MMCA.ADC/infra/main.bicep:500` (query at `:510`),
   Store at `MMCA.Store/infra/main.bicep:571` (query at `:587`, matching both `ApproachingQuota` and
   `OverQuota` so the warning arrives before the outage). This is a detection outage, not a cost
   event, which is why it is alerted rather than left to the cost report.
2. **Control-plane and data-plane access is logged** (SEC-ADC-46 / SEC-Store-21). ADC deploys SQL
   auditing to the workspace (`MMCA.ADC/infra/main.bicep:790`, with the master-database diagnostic
   setting that carries the audit category at `:815`) and diagnostic settings on Service Bus
   (`:1034`), the avatar and key-ring storage account (`:1141`) and Key Vault (`:1330`). Store
   deploys the same pair (`MMCA.Store/infra/main.bicep:833` and `:819`, rationale at `:798-802`) plus
   diagnostics on the key-ring blob account (`:1173`) and Key Vault (`:1317`), and Defender for SQL
   threat protection behind a parameter (`:863`).
3. **Store alerts on an authentication signal** (SEC-Store-54 / SEC-ADC-51). The failed-request and
   failed-dependency SLO rules deliberately exclude 401 and 499
   (`MMCA.Store/infra/main.bicep:276`, `:294`), which meant a credential-stuffing run produced
   nothing but filtered-out rows. A dedicated rule now watches sustained 401s on the `/Auth` route
   (`:491`, query at `:501`), with the reasoning for keeping the two separate written above it
   (`:460-475`).
4. **Reviewer names no longer carry email addresses.** Store shipped a data migration that scrubs
   them out of the stored review rows
   (`MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Catalog/Migrations/20260907112935_ScrubEmailAddressesFromProductReviewerNames.cs`),
   because the reviewer name is rendered on an anonymous surface and the access token had been
   putting the address into the name claim it was captured from.

## Revision (2026-09-11)
An eighth meter, a second trace source, a second poll loop kept off the bill, and one meter this
pipeline does not carry.

**The durable internal-command queue exports through this record's pipeline.**
`InternalCommandMetrics`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandMetrics.cs:20`)
owns the meter `MMCA.Common.InternalCommands` and five instruments: processed, failed and
dead-letter counters (`:38`, `:48`, `:57`) plus a duration and a schedule-lag histogram (`:66`,
`:75`), the same RED-plus-dead-letter shape the outbox and CQRS paths already publish
([ADR-114](114-internal-commands-durable-job-queue.md)). The Aspire defaults subscribe it as the
eighth entry in the meter chain (`Extensions.cs:208`) and add its activity source beside the outbox
one (`Extensions.cs:214`). The authoritative list stays the block itself
(`Extensions.cs:201`-`Extensions.cs:208`), which now carries **eight**: the seven the Revision
(2026-08-18) names plus `MMCA.Common.InternalCommands`.

**The queue's poll loop is filtered like the outbox one.** `OutboxPollFilterProcessor` clears
`Recorded` on an `InternalCommandPoll` span from the internal-command activity source with the same
pass it applies to `OutboxPoll` (`OutboxPollFilterProcessor.cs:60`-`:64`), so a second always-on
poller does not restore the ingestion cost the outbox filter removes. The cost is the same one the
Trade-offs already accept: whether that poller is alive and looping is a metrics question, not a
trace one.

**One meter is defined and not subscribed here.** `MMCA.Common.AI`
(`MMCA.Common/Source/Core/MMCA.Common.AI/Observability/AiUsageMeter.cs:26`) carries the token-usage
instruments of the governed chat-client boundary
([ADR-120](120-governed-chat-client-boundary.md)) and is absent from the `AddMeter` chain, so a host
that takes the AI package exports nothing from it through `AddServiceDefaults` until it subscribes
the name itself. That is the duplicated-literal cost of the decoupled package graph in its other
direction, where the miss reads as an absence rather than as a rename.

## Alternatives rejected
- **An `ActivitySource` span per command and query in the CQRS pipeline, tagged by module.**
  Evaluated 2026-09-16 against a modular-monolith template that ships one, and declined. The pitch
  assumes production runs as a single process, and it does not: ADC and Store deploy one module per
  container app, so cross-module calls are already gRPC or HTTP spans and the module is implied by
  the cloud role name. The ASP.NET Core request span already names the route, which maps to one
  command or query; `LoggingCommandDecorator` already carries a CommandName plus ModuleName log
  scope, a query tag on the SQL, and a `CqrsMetrics` duration histogram tagged by command. Traces
  sample at 25% and trace ingestion is a real cost line (with sampling on, metrics measured larger in
  every recorded window, see Context), so an extra dependency row per command or query buys duplication at a
  measurable price. Revisit only on a
  concrete diagnostic gap (orphan SQL spans from scheduled jobs would be one), and scope any fix to
  that path rather than to the pipeline.
- **A collector-free metrics path: `AddGoogleCloudTelemetryExporter()` exporting metrics straight to
  the Telemetry API beside traces and logs.** Weighed 2026-10-25 and declined. The API takes at most 200
  data points per metric request, and OpenTelemetry .NET offers no supported way to split one metric's
  points across requests (a `Metric` cannot be constructed outside the SDK), so a host whose instruments
  carry more than 200 time series would have whole batches rejected
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleCloudTelemetryExporterExtensions.cs:78`-`:81`), and
  the rejection lands at export time, after the host has started. The
  Google-built Collector can be configured to cap each request at 200 points (`send_batch_max_size: 200`,
  `:82`-`:86`), so metrics take that path and the
  adapter ships traces and logs only. Revisit when OpenTelemetry .NET exposes a supported way to split
  one metric's points across export requests, or when the Telemetry API lifts the 200-point cap.

## Related
ADR-003 (the outbox whose dead-letter counter and poll-span filtering this defines), ADR-014 (the
CQRS decorator pipeline that emits the RED histograms as a byproduct of its logging decorators),
ADR-009 (resilience and recovery objectives, configured alongside telemetry in the same
`AddServiceDefaults`; observability is the diagnostic layer under that posture), ADR-025 (startup
warm-up and readiness gating, whose health-check endpoints are the operational-signal sibling of these
telemetry signals in the same Aspire defaults), ADR-114 (the durable internal-command queue whose
meter, activity source and poll-span filtering this pipeline carries), ADR-120 (the governed chat
client whose `MMCA.Common.AI` meter these defaults now subscribe),
[ADR-150](150-authenticated-origin-on-background-hops.md) (origin signing on background hops, whose
verification counter these defaults export), and COST.md (the FinOps companion that records
span-filtering and sampling as cost levers).

## Amended (2026-09-11): the Polly meter
A ninth meter, one cost knob, and one log level.

**Polly's meter is subscribed.** `AddServiceDefaults` puts the standard resilience handler on every
`HttpClient` and every gRPC typed client
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:83`, `:93`-`:98`,
[ADR-009](009-resilience-and-recovery-objectives.md)), so Polly is the component that decides whether
an inter-service call is retried, timed out, or refused by an open circuit. None of that left the
process: the subscription block carried the eight `MMCA.Common.*` meters and never the one named
`Polly`, so a backend brownout looked, from a dashboard, exactly like latency.
`metrics.AddMeter(PollyMeterName)` (`Extensions.cs:596`, the literal at `:49`) makes it the ninth.

**`resilience.polly.strategy.events` is always exported** (`Extensions.cs:57`). It is a counter tagged
with the pipeline name, the strategy name, the event name (`OnRetry`, `OnCircuitOpened`,
`OnCircuitClosed`, `OnTimeout`), the event severity and the exception type, and it is the only
production signal that a client is retrying or that a circuit opened. It is low volume and low
cardinality, so it sits behind no knob.

**The two duration histograms are dropped unless a host asks for them.**
`resilience.polly.strategy.attempt.duration` (`Extensions.cs:60`) and
`resilience.polly.pipeline.duration` (`:63`) are removed by a metrics `View` unless
`Telemetry:EnablePollyDurationMetrics` parses as boolean `true` (`:598`-`:610`, the key at `:43`, read
through `IsInstrumentationEnabled` at `:490`). They are per-bucket streams on a pipeline that runs on
every outbound call and they re-measure what `http.client.request.duration` already reports, so they
stay off until someone is actually debugging a retry storm (rubric section 31). This knob is the
mirror image of `Telemetry:DisableHttpClientMetrics`: it is off by default and must be turned on, and
anything other than a parseable `true` leaves the histograms dropped.

**Where the block lives now.** The metrics configuration moved out of the `WithMetrics` lambda into a
dedicated `ConfigureMetrics` method (`Extensions.cs:534`, called at `:179`). The `MMCA.Common.*` meter
chain is at `Extensions.cs:598`-`:606`, the Polly subscription at `:613`, and the trace sources at
`:182`-`:185`. The earlier entries in this record cite the pre-move lines; the Trade-offs bullet above
is corrected to the current ones. The authoritative list is still the block itself, and it now carries
**nine**.

**The CQRS decorators log a thrown exception once.** `LoggingCommandDecorator` and
`LoggingQueryDecorator` still record the duration of a failed execution and still tag it
`outcome=exception`
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingCommandDecorator.cs:97`-`:101`,
`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingQueryDecorator.cs:91`-`:95`),
so the RED signal this record defines is unchanged in shape and in volume. What changed is the level
and the payload of the decorator's own log line: Warning, without the exception object
(`LoggingCommandDecorator.cs:117`-`:118`, `LoggingQueryDecorator.cs:106`), because the single Error row
with the full stack belongs to the boundary that handles the exception
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/GlobalExceptionHandler.cs:67`,
`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs:31`). Both
lines carry the same correlation id, so they still join; an alert built on the decorator's Error level
moves to the boundary's ([ADR-014](014-cqrs-decorator-pipeline.md)).

## Revision (2026-09-19): the AI meter is subscribed
A tenth meter, and a fourth trace source.

**`MMCA.Common.AI` is in the chain now.** The subscription block ends with
`.AddMeter(AiTelemetryName)`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:606`, the literal at `:62`), and the
same name is added as a trace source beside the application name, the outbox one and the
internal-command one (`Extensions.cs:185`). The meter carries the token-usage instruments of the
governed chat-client boundary ([ADR-120](120-governed-chat-client-boundary.md)): two token counters
and a call-duration histogram, created by `AiUsageMeter` from an `IMeterFactory`
(`MMCA.Common/Source/Core/MMCA.Common.AI/Observability/AiUsageMeter.cs:77`, `:81`, `:85`) on the
meter name it declares at `AiUsageMeter.cs:26`. A host that takes the AI package therefore exports
token spend and call duration through `AddServiceDefaults` with no per-host subscription, which is
what the Revision (2026-09-11) said it had to do for itself. That entry and the Related line that
restated it are superseded.

**The count is ten.** Reading the block itself, which stays the authoritative list: nine
`MMCA.Common.*` meters (`Outbox`, `Cqrs`, `Idempotency`, `Scheduler`, `Broker`, `OutputCache`,
`BestEffort`, `InternalCommands`, `AI`, at `Extensions.cs:598`-`:606`) plus `Polly`
(`Extensions.cs:613`). The **nine** in the Amended (2026-09-11) section counted eight
`MMCA.Common.*` names plus `Polly` and is superseded by this one.

**Subscribing a package this assembly cannot reference is still deliberate, and still free.** The
Aspire package has no project reference to `MMCA.Common.AI`, which is what keeps the optional
language-model dependency out of every host that never adopts it, so the name is a literal here and
the subscription is inert in a host that never takes the package (`Extensions.cs:55`-`:62`). The
cost is the one this record's Trade-offs already name, now spread over ten meter literals rather
than nine: a rename on the publishing side stops export silently until the literal follows.

## Revision (2026-10-01)
A third metrics cost knob, and the citations follow the telemetry code into its own file.

**ASP.NET Core metrics are no longer unconditional.** `ConfigureMetrics` now starts by calling
`ConfigureAspNetCoreMetrics`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:245`, declared at `:352`),
which reads `Telemetry:DisableAspNetCoreMetrics` through the same `IsInstrumentationDisabled` helper
as the other two metrics knobs (`:354`). When it parses as `true`, a `View` drops every meter named
under the `Microsoft.AspNetCore.` prefix (`:359`-`:362`); otherwise `AddAspNetCoreInstrumentation`
runs (`:366`). The reason is recorded on the method (`:343`-`:349`): that family was 73% of both
production workspaces' ingestion over 2026-09-22..28, mostly gauges re-emitted on idle replicas, and
no alert reads it, because request latency and failure alerts run off the request traces. Both
deployments turn it on (`MMCA.ADC/infra/main.bicep:298`-`:299`, `MMCA.Store/infra/main.bicep:253`-`:254`).
The Decision's cost-knob bullet now names three families, and two statements in the Amended
(2026-09-03) section are superseded on that point: the probe knob itself still leaves metrics alone
(`Extensions.Telemetry.cs:98`-`:99`), but with this knob on, `http.server.request.duration` and the
Kestrel and routing instruments are dropped in production, so probe traffic is not on production
dashboards; and there are three metrics toggles, not two, all failing toward keeping data.

**Two smaller behavior details the Decision now records.** The outbox dead-letters an unresolvable
event type at once only when the row has been attempted before: on the row's first attempt
(`RetryCount` 0) it is retried as transient
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs:667`-`:674`)
unless `MaxRetries` is 1 or less, and a second `OutboxPoll` span wraps the backlog count in
`CountPendingAsync` (`OutboxProcessor.cs:276`, `:288`). `CorrelationIdMiddleware` treats a blank header
as absent and cuts a supplied id to 64 characters
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/CorrelationIdMiddleware.cs:24`, `:39`-`:41`,
`:56`).

**Citations refreshed.** The OpenTelemetry configuration, exporters, knob helpers and meter chain now
live in `Extensions.Telemetry.cs`, so every Decision and Trade-offs citation into it is rebased, as are
the CQRS decorator, outbox processor and correlation middleware citations. The dated amendment and
revision sections keep the anchors they were written against.

## Revision (2026-10-06)
Four statements in earlier sections no longer match the code, and the anchors moved again.

- **The correlation id has a printable-ASCII filter.** After the 64-character cut, `Sanitize`
  discards any supplied id holding a character outside `' '`..`'~'`, so the middleware falls back to
  the trace id and then `TraceIdentifier`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/CorrelationIdMiddleware.cs:61`-`:65`, the
  filter at `:64`), because Kestrel refuses to echo such a value in a response header. The Gateway's
  `GatewayCorrelationMiddleware` applies the same cut and filter
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayCorrelationMiddleware.cs:89`-`:90`). The
  Decision bullet now says so.
- **Store's auth alert counts 401 or 429, not only 401.** The Revision (2026-09-07) item 3 describes a
  rule on sustained 401s; `authFailureSpikeAlert` (`MMCA.Store/infra/main.bicep:537`) queries
  `ResultCode in ("401", "429")` on the `/Auth` path (`:553`), because ADR-029 account lockout and the
  gateway's auth-tight limiter answer 429, so the rule also sees lockout storms (reasoning at
  `:525`-`:529`).
- **The bootstrap logger factory is not disposed once startup wiring is done.** Every service host
  declares it as a top-level `using var` (for example
  `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:124`), so it is disposed only when
  the program ends, after `await app.RunAsync()` (`:366`). The Amended (2026-08-31) wording is
  superseded on that point.
- **`GlobalExceptionHandler` writes its Error row only on its 500 path.** The Amended (2026-09-11)
  section says the single Error row with the stack belongs to the handling boundary;
  `GlobalExceptionHandler` logs it at
  `MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/GlobalExceptionHandler.cs:97` before
  answering 500 (`:99`), while a cross-tenant write (`:56`) and a `BadHttpRequestException` (`:77`)
  are logged at Warning. `DbUpdateExceptionHandler` still writes an Error row with the stack
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs:31`) and
  answers 409 Conflict (`:33`).
- **Current locations for facts the dated sections still carry.** Serilog adoption (nine hosts, each
  calling `AddCommonSerilog` before `AddServiceDefaults`, the Gateways without Serilog) is unchanged;
  the calls are now ADC Conference `Program.cs:102`, Engagement `:84`, Identity `:99`, Notification
  `:87`, `MMCA.ADC.UI.Web` `:50`, Store Catalog `:72`, Identity `:76`, Sales `:87`, `MMCA.Store.UI.Web`
  `:61`; bootstrap factories at ADC `:368`, `:212`, `:264`, `:194` and Store `:124`, `:118`, `:131`; the
  ADC Gateway's `AddServiceDefaults` at `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:69`. The
  telemetry code the Amended (2026-09-03) and (2026-09-11) sections cite in `Extensions.cs` now lives
  in `Extensions.Telemetry.cs`: `FilterProbeTelemetryConfigKey` `:19`, `IsProbeTelemetryFilterEnabled`
  `:233`, `ProbeTelemetryFilterProcessor` registered at `:129`, `ConfigureMetrics` `:243` (called at
  `:80`), the `MMCA.Common.*` meter chain `:307`-`:315`, the Polly subscription `:322`, the trace
  sources `:83`-`:86`. The Revision (2026-09-07) resources: ADC `logIngestionCapAlert`
  `MMCA.ADC/infra/main.bicep:638` (query `:654`), `sqlServerAuditing` `:872`, `sqlAuditDiagnostics`
  `:897`, `serviceBusDiagnostics` `:1166`, `avatarBlobDiagnostics` `:1270`, `keyVaultDiagnostics`
  `:1505`; Store `logIngestionQuotaAlert` `MMCA.Store/infra/main.bicep:623` (query `:639`),
  `sqlAuditDiagnostics` `:871`, `sqlAuditingSettings` `:885`, `sqlThreatProtection` `:915`,
  `dataProtectionBlobDiagnostics` `:1203`, `keyVaultDiagnostics` `:1376`, the SLO 401/499 exclusions
  `:316`, `:334`.
- Every anchor in the Status, Decision, Rationale, Trade-offs and Related sections was re-verified
  against current source; the outbox, correlation-middleware and ADC bicep anchors in the Decision were
  rebased.

## Revision (2026-10-07)
Re-verified against current source. The telemetry baseline, the CQRS and outbox instruments, the
correlation middleware, the metrics knobs, sampling, poll-span filtering and the exporters
behave as the Decision describes, and every `Extensions.Telemetry.cs` line anchor still holds. What
moved is one cost statement, one outbox detail, and the outbox, ADC bicep, ADC Conference
`Program.cs` and `GlobalExceptionHandler` line anchors (the outbox processor's lines moved in the
v1.233.0 release, the `GlobalExceptionHandler` lines in v1.232.1).

1. **Sampled traces are not the largest measured ingestion line.** The Context said full-fidelity
   tracing is the single largest observability line item, which still matches the deployments'
   own comments on unsampled export (`MMCA.ADC/infra/main.bicep:275`-`:277`,
   `MMCA.Store/infra/main.bicep:202`-`:204`); the rejected per-command span alternative went further
   and called sampled trace ingestion the largest cost line. Both deployments have sampled at 25%
   since before any recorded measurement (`MMCA.ADC/infra/main.bicep:280`-`:281`), and every recorded
   window puts metrics on top: `http.client.*` plus runtime about 65% of AppMetrics over
   2026-08-03..09 (`MMCA.ADC/infra/main.bicep:305`-`:307`), AppMetrics about 63% of workspace
   ingestion in ADC and 67% in Store over 2026-08-01..22 after those two groups were dropped
   (`MMCA.ADC/infra/main.bicep:341`-`:342`, `MMCA.Store/infra/main.bicep:268`), and the ASP.NET Core
   meter family alone 73% over 2026-09-22..28 (`MMCA.ADC/infra/main.bicep:321`-`:322`,
   `MMCA.Store/infra/main.bicep:249`), the figure the Revision (2026-10-01) records. The Context
   now separates the two claims and the alternative names sampled traces. The framework comment at
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:134`-`:135` still calls
   trace ingestion the largest observability line item without qualifying it as unsampled. No more
   recent ingestion breakdown is recorded in source, so which line is largest after the ASP.NET
   Core family was dropped is not stated here.
2. **Not every outbox message gets an `OutboxProcess` span.** `StartOutboxActivity` returns null when
   the message stored no trace or span id
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs:888`-`:891`),
   so such a message is processed with no span. The Decision bullet now says so.
3. Anchors re-verified against current source: in `OutboxProcessor.cs`, the `type_unresolvable`
   increment `:845`-`:848` inside `HandleUnresolvableType` `:828`, the first-attempt retry guard
   `:834`-`:841`, the `retries_exhausted` guard `:568` and increment `:573`-`:576`, the activity
   source `:91`, `PollActivityName` `:73`, `FetchCandidatesAsync` `:287` (span `:293`),
   `CountPendingAsync` `:255` (span `:267`), `StartOutboxActivity` called `:490` and declared `:886`,
   its parent context `:893`-`:896` and span start `:898`-`:901`; the ADC
   `Telemetry__DisableAspNetCoreMetrics` setting `MMCA.ADC/infra/main.bicep:326`-`:327` (Store
   `MMCA.Store/infra/main.bicep:253`-`:254` unchanged). Current locations for anchors the dated
   sections keep as written: the ADC Conference bootstrap factory
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:370` (`RunAsync` `:475`; the
   other six service hosts unchanged); `GlobalExceptionHandler` Error row
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/GlobalExceptionHandler.cs:100` and its
   500 at `:102`, the cross-tenant Warning `:58` (400 at `:60`) and the bad-request Warning `:80`
   (`DbUpdateExceptionHandler.cs:31` and `:33` unchanged); the ADC Revision (2026-09-07) resources
   `logIngestionCapAlert` `MMCA.ADC/infra/main.bicep:654` (query `:670`), `sqlServerAuditing`
   `:888`, `sqlAuditDiagnostics` `:913`, `serviceBusDiagnostics` `:1186`, `avatarBlobDiagnostics`
   `:1290`, `keyVaultDiagnostics` `:1529` (the Store resources the Revision (2026-10-06) lists are
   unchanged). The Revision (2026-10-06) closing statement that every live anchor was re-verified
   held for that date; this item supersedes it for the outbox and ADC bicep anchors.

## Revision (2026-10-21)
Re-verified against current source. The telemetry baseline, the CQRS and outbox instruments, the
three metrics knobs, sampling, poll-span filtering, the exporters, the ten meter subscriptions and
the nine `AddCommonSerilog` hosts behave as the Decision and the dated sections describe. What
moved is every `Extensions.Telemetry.cs` anchor from the sampling comment onward (the comment grew
one line), every `OutboxProcessor.cs` anchor, the Store bicep anchors and most host `Program.cs`
anchors; one outbox detail is narrowed.

1. **`StartOutboxActivity` runs once per dispatched message, not once per fetched message.** The
   dispatch loop renews the lease when due and skips a message a renewal found re-claimed (lost) before it reaches
   `StartOutboxActivity`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs:542`-`:546`,
   the call at `:548`), so such a message gets no `OutboxProcess` span in that pass. The Decision
   bullet now says so.
2. **The framework sampling comment now agrees with the Context.**
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:134`-`:136` calls trace
   ingestion the largest observability line item "when unsampled" and notes that once sampled,
   metrics can outweigh traces, so the residual the Revision (2026-10-07) item 1 flags is closed.
3. Anchors re-verified against current source: in `Extensions.Telemetry.cs`, the sampling call
   `:138`, the `ParentBasedSampler` `:139`, `TryGetTraceSampleRatio` `:186` (key `:189`, fallback
   `:190`-`:195`), `AddOpenTelemetryExporters` `:160` (summary `:158`, OTLP `:162`-`:163` and `:167`,
   connection string `:170`-`:171`, check `:173`, `UseAzureMonitor` `:175`),
   `IsInstrumentationDisabled` `:209`-`:210`, `ConfigureAspNetCoreMetrics` `:353` (called at `:246`,
   reason `:344`-`:350`, knob `:355`, `View` `:360`-`:363`, add `:367`), the `HttpClient` knob `:255`
   (`View` `:267`-`:271`, add `:275`), the runtime knob `:282` (`View` `:287`-`:290`, add `:294`),
   the `MMCA.Common.*` meter chain `:308`-`:316` (Outbox `:308`, Cqrs `:309`) and Polly `:323`; in
   `OutboxProcessor.cs`, the activity source `:99`, `PollActivityName` `:75`, `CountPendingAsync`
   `:268` (span `:280`), `FetchCandidatesAsync` `:300` (span `:306`), the `retries_exhausted` guard
   `:627` and increment `:632`-`:635`, `HandleUnresolvableType` `:1032` (first-attempt retry
   `:1038`-`:1045`, increment `:1049`-`:1052`), `StartOutboxActivity` declared `:1090` (null return
   `:1092`-`:1095`, parent context `:1097`-`:1100`, span start `:1102`-`:1105`); in
   `MMCA.Store/infra/main.bicep`, the sampling comment `:206`-`:209`, the
   `Telemetry__DisableAspNetCoreMetrics` setting `:257`-`:258` (its 73% comment `:252`-`:253`) and the
   67% export-interval comment `:271`-`:273`. The ADC bicep anchors in the Context and Decision hold.
   Current locations for anchors the dated sections keep as written: `IsProbeTelemetryFilterEnabled`
   `Extensions.Telemetry.cs:234` and `ConfigureMetrics` `:244` (`FilterProbeTelemetryConfigKey` `:19`,
   `ProbeTelemetryFilterProcessor` `:129`, the call at `:80` and the trace sources `:83`-`:86`
   unchanged); `AddCommonSerilog` in ADC Conference `Program.cs:102`, Engagement `:84`, Identity
   `:100`, Notification `:87`, `MMCA.ADC.UI.Web` `:50`, Store Catalog `:72`, Identity `:77`, Sales
   `:88`, `MMCA.Store.UI.Web` `:61`, each before its `AddServiceDefaults()`; bootstrap factories at ADC
   `:372`, `:213`, `:265`, `:195` and Store `:124`, `:119`, `:132`; `RunAsync` in ADC Conference
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:478` and Store Catalog
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:365`; the Gateways'
   `AddServiceDefaults` at `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:69` and
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:65`, with no Serilog call in either. The
   Revision (2026-10-07) statements that every `Extensions.Telemetry.cs` anchor held and that the
   other six service hosts' bootstrap anchors were unchanged held for that date; this item supersedes
   them.

## Revision (2026-10-24)
[ADR-134](134-cloud-neutral-core-vendor-adapters.md) moves every Azure dependency out of the core
packages. For this record that changes one thing, the exporter: `AddServiceDefaults()` no longer wires
Azure Monitor when `APPLICATIONINSIGHTS_CONNECTION_STRING` is set (`MMCA.Common/CHANGELOG.md:27`).
Instrumentation, meters, sampling and the cost knobs are unchanged.

1. **OTLP is the only built-in exporter.** `AddOpenTelemetryExporters`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:163`) reads
   `OTEL_EXPORTER_OTLP_ENDPOINT` (`:165`-`:166`) and calls `UseOtlpExporter()` (`:170`), nothing else.
2. **Azure Monitor is an adapter call.** `AddAzureMonitorExporter()`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureMonitorExporterExtensions.cs:12`, `:42`) calls
   `UseAzureMonitor()` (`:63`). It throws when called before `AddServiceDefaults()` (`:45`-`:50`),
   because the outbox and probe filter processors must be registered ahead of the exporter
   (`Extensions.Telemetry.cs:146`).
3. **A missing call fails startup.** A host that receives `APPLICATIONINSIGHTS_CONNECTION_STRING`
   without the call fails `ValidateOnStart`, naming it
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs:20`, `:31`;
   the call's marker at `AzureMonitorExporterExtensions.cs:56`).
4. **Corrected in place:** the Decision bullet "Dual exporters, either or both", which placed
   `UseAzureMonitor` inside `AddServiceDefaults` at `Extensions.Telemetry.cs:175` with the
   connection-string read at `:170`-`:171`. Anchors inside the earlier revisions are left as recorded.

## Revision (2026-10-25)
MMCA.Common v1.257.0 adds the Google Cloud adapter, and with it a second vendor exporter
(`MMCA.Common/CHANGELOG.md:7`, `:22`). Instrumentation, meters, sampling, the cost knobs and the
built-in OTLP exporter are unchanged.

1. **`AddGoogleCloudTelemetryExporter()` ships traces and logs to Google Cloud.** It is gated on
   `GoogleCloudTelemetry:ProjectId` with an optional `Endpoint`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleCloudTelemetryExporterExtensions.cs:23`, `:26`,
   `:101`), sends OTLP http/protobuf to `telemetry.googleapis.com` (`:29`, `:199`) with an Application
   Default Credentials bearer token and the `x-goog-user-project` header
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Telemetry/GoogleCloudTelemetryAuthHandler.cs:18`,
   `:54`-`:56`; the credential at
   `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Telemetry/ApplicationDefaultTelemetryTokenSource.cs:31`-`:32`),
   and holds the token in a hosted service that refreshes it every minute
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Telemetry/GoogleCloudTelemetryAccessToken.cs:33`). It
   must follow `AddServiceDefaults()` and throws otherwise (`GoogleCloudTelemetryExporterExtensions.cs:103`-`:111`),
   the same rule as the Azure Monitor adapter, and it clears the exporter headers so the vendor-neutral
   exporter's `OTEL_EXPORTER_OTLP_HEADERS` never reach Google (`:200`). The Decision's exporter bullet
   now records both adapters.
2. **Metrics go through the Google-built Collector.** The Telemetry API caps a metric request at 200
   data points and OpenTelemetry .NET has no supported way to split one `Metric`, so the adapter exports
   no metrics (`GoogleCloudTelemetryExporterExtensions.cs:78`-`:86`). The direct path is recorded under
   Alternatives rejected with its revisit condition.
3. **`gcp.project_id` is set on the shared resource** (`:38`, `:138`), so every exporter on a Google
   host, the vendor-neutral one included, carries the project id Google maps the data to (`:32`-`:38`,
   `:74`-`:75`).
4. **A lost call fails startup.** `GoogleCloudTelemetry:ProjectId` set without the call fails
   `ValidateOnStart`, naming it
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs:46`,
   `:98`-`:102`; the call's marker at `GoogleCloudTelemetryExporterExtensions.cs:127`).

Two costs come with it. **A Google host has two export paths to keep healthy**: the adapter for traces
and logs, and a Collector sidecar for metrics, configured outside this framework. And **a host without
credentials still starts and exports nothing** until a token refresh succeeds; the failure is a Warning
log line (`GoogleCloudTelemetryAccessToken.cs:108`-`:109`) and refused exports
(`GoogleCloudTelemetryAuthHandler.cs:46`-`:51`), not a startup failure.

## Revision (2026-10-26)
Re-verified against current source. The telemetry baseline, the CQRS and outbox instruments, the
three metrics knobs and their drop views, sampling, poll-span filtering and the exporters behave as
the Decision describes. What moved is the meter count (one new framework meter), most
`Extensions.Telemetry.cs` and `OutboxProcessor.cs` anchors in the live sections, and the ADC and Store
bicep anchors after the 2026-10-24 bicep edits. The exporter anchors (`Extensions.Telemetry.cs:147`,
`:163`, `:165`-`:166`, `:170`) and `PollActivityName` (`OutboxProcessor.cs:75`) held.

1. **The meter chain carries eleven subscriptions: ten `MMCA.Common.*` plus `Polly`.** The new one
   is `MMCA.Common.Persistence`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:313`, the chain at
   `:305`-`:314`, Polly at `:321`), owned by `ConcurrencyConflictMetrics`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Concurrency/ConcurrencyConflictMetrics.cs:27`)
   with one counter, `persistence.concurrency.conflict` (`:37`-`:38`), tagged by entity type. It counts
   a save rejected by an optimistic-concurrency check and answered as a conflict, recorded once per
   conflict at the 409 path in `DbUpdateExceptionHandler`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs:38`) or
   at the 412 path under an explicit `If-Match`. Like the other framework meters its name is
   duplicated as a literal in the Aspire package, so the Trade-offs maintenance cost now spans eleven
   literals. The Trade-offs bullet is corrected in place, and its sync-note list now includes the
   new meter's note (`ConcurrencyConflictMetrics.cs:9`-`:10`). The meter shipped on 2026-10-24 (in
   MMCA.Common v1.254.0), so the "meters ... are unchanged" lines of the Revisions (2026-10-24) and
   (2026-10-25) were already inaccurate on their own dates; they, and the "ten" in the Status entry
   of 2026-09-19, are left as written and superseded by this item.
2. Anchors re-verified against current source: in `Extensions.Telemetry.cs`, `ConfigureOpenTelemetry`
   `:70` (OTel logging `:72`, flags `:74`-`:75`), filtered tracing `:105`-`:108`, plain tracing
   `:112`-`:113`, trace sources `:83`-`:85` (`:82` is the application name, not a literal),
   `OutboxPollFilterProcessor` registration `:123`, the sampling call `:139`, `ParentBasedSampler`
   `:140`, `TryGetTraceSampleRatio` `:181` (key `:184`, fallback `:185`-`:190`),
   `IsInstrumentationDisabled` `:204`-`:205`, `ConfigureAspNetCoreMetrics` `:351` (knob `:353`, `View`
   `:358`-`:361`, add `:365`), the `HttpClient` knob `:250` (`View` `:263`-`:267`, add `:271`), the
   runtime knob `:278` (`View` `:283`-`:286`, add `:290`), Outbox meter `:305`, Cqrs meter `:306`;
   `AddServiceDefaults` at `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:33`, calling
   `ConfigureOpenTelemetry` at `:35`; in `OutboxProcessor.cs`, the activity source `:101`,
   `PollActivityName` `:75` (unchanged), `CountPendingAsync` `:270` (span `:282`),
   `FetchCandidatesAsync` `:302` (span `:308`), the lease-lost skip `:544`-`:548`, the
   `StartOutboxActivity` call `:550`, the `retries_exhausted` guard `:629` and increment
   `:634`-`:637`, `HandleUnresolvableType` `:1034` (first-attempt retry `:1040`-`:1047`, increment
   `:1054`-`:1057`), `StartOutboxActivity` declared `:1095` (null return `:1097`-`:1100`, parent
   context `:1102`-`:1105`, span start `:1107`-`:1110`); in `MMCA.ADC/infra/main.bicep`, the sampling
   comment `:276`-`:279`, the 0.25 setting `:280`-`:282`, the 65% comment `:306`-`:308`, the 73%
   comment `:322`-`:323` (the `:326`-`:327` setting and the 63% comment `:341`-`:342` hold); in
   `MMCA.Store/infra/main.bicep`, the sampling comment `:207`-`:210` and the 67% comment `:272`-`:273`
   (the `:257`-`:258` setting holds). Current locations for anchors the dated sections keep as
   written: the probe comment that leaves metrics untouched `Extensions.Telemetry.cs:97`-`:98`,
   `IsProbeTelemetryFilterEnabled` `:229`-`:230`, `ConfigureMetrics` `:239` (called at `:79`),
   `FilterProbeTelemetryConfigKey` `:18`, `ProbeTelemetryFilterProcessor` `:130`; the
   `DbUpdateExceptionHandler` `LogError` `:32` and its 409 `:41`; the Application Insights tripwire
   check `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs:63`-`:67`
   (its key constant `:20` holds).

## Revision (2026-10-28)
Re-verified against current source. The telemetry baseline, the CQRS and outbox instruments, the
three metrics knobs, sampling, poll-span filtering, the exporters and the eleven meter subscriptions
behave as the Decision and the Revision (2026-10-26) describe, and the bicep anchors in the Context
and Decision hold. Nothing in the security alerting changed since those re-verifications: this
revision records rules they omitted (Store's 403 rule, shipped 2026-09-07 with Store #133, and ADC's
auth-failure and 403 rules, shipped 2026-10-19 with ADC #281), and gives current locations for the
anchors the dated sections keep as written.

1. **Both apps alert on authentication and authorization signals.** ADC carries the same
   auth-failure rule as Store: `authFailureSpikeAlert`
   (`MMCA.ADC/infra/main.bicep:797`, query `:813`, threshold 50 per 15 minutes `:807`-`:816`,
   severity 2 `:804`) counts 401 or 429 on the `/Auth` route, matching Store's rule
   (`MMCA.Store/infra/main.bicep:616`, query `:632`). Both apps also carry a `forbiddenBurstAlert`
   (`MMCA.ADC/infra/main.bicep:836`, query `:852`; `MMCA.Store/infra/main.bicep:656`, query `:672`)
   that counts 403 responses with no route predicate, threshold 20 per 15 minutes (ADC `:855`, Store
   `:675`) at severity 3 (ADC `:843`, Store `:663`): an investigate signal for a replayed token or a
   permission regression, not a page. The Revision (2026-09-07) statement that Store alerts on a
   security signal stays as written; this item adds the ADC rules and the 403 rule it did not record.
2. Anchors re-verified against current source. Current locations for anchors the dated sections
   keep as written: in `MMCA.ADC/infra/main.bicep`, `logIngestionCapAlert` `:729` (query `:745`),
   `sqlServerAuditing` `:1070`, `sqlAuditDiagnostics` `:1095`, `serviceBusDiagnostics` `:1370`,
   `avatarBlobDiagnostics` `:1474`, `keyVaultDiagnostics` `:1712`, and the `DisableAspNetCoreMetrics`
   setting `:326`-`:327` (the Revision (2026-10-01) `:298`-`:299` is now another comment); in
   `MMCA.Store/infra/main.bicep`, `logIngestionQuotaAlert` `:702` (query `:718`),
   `authFailureSpikeAlert` `:616` (query `:632`), the SLO 401/499 exclusions `:335` (failed requests)
   and `:362` (failed dependencies), `sqlAuditDiagnostics` `:954`, `sqlAuditingSettings` `:968`,
   `sqlThreatProtection` `:999`, `dataProtectionBlobDiagnostics` `:1287`, `keyVaultDiagnostics`
   `:1469`, the 73% ASP.NET Core comment `:253`-`:256` (the Revision (2026-10-07) `:249` is now the
   `Telemetry__DisableRuntimeMetrics` setting), the `DisableAspNetCoreMetrics` setting `:257`-`:258`
   (the Revision (2026-10-01) `:253`-`:254` is now that comment), the security-signal rationale
   block `:583`-`:615` (the Revision (2026-09-07) `:460`-`:475`), within it the 401-or-429
   reasoning `:604`-`:608` (the Revision (2026-10-06) `:525`-`:529`), and the SQL auditing
   rationale block from `:918` (the Revision (2026-09-07) `:798`-`:802`);
   `AddCommonSerilog` in ADC Conference `Program.cs:103`, Engagement `:85`, Identity `:101`,
   Notification `:88`, `MMCA.ADC.UI.Web` `:52`, Store Catalog `:73`, Identity `:78`, Sales `:89`,
   `MMCA.Store.UI.Web` `:63`, each still before its `AddServiceDefaults()`; bootstrap factories at ADC
   `:378`, `:219`, `:272`, `:201` and Store `:130`, `:125`, `:138`; `RunAsync` in ADC Conference
   `Program.cs:489` and Store Catalog `:376`; the Gateways' `AddServiceDefaults` at ADC `:70` and
   Store `:69`, still with no Serilog call; `DbUpdateExceptionHandler` `LogError` `:32`,
   `RecordConflict` `:38`, 409 `:41`; the framework sampling comment
   `Extensions.Telemetry.cs:133`-`:138` (the "when unsampled" text `:136`-`:137`), the
   `ParentBasedSampler` `:140`, `ConfigureAspNetCoreMetrics` `:351` (called at `:241`).

## Revision (2026-11-12)
One exporter moves package, one exporter is new, and one meter gains a family of instruments. The
instrumentation, sampling, cost knobs, poll-span filtering and built-in OTLP exporter the Decision
describes are unchanged.

1. **The Azure Monitor exporter moved package, not name.** `AddAzureMonitorExporter()` now lives in
   `MMCA.Common.Azure.Startup`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs:12`, `:42`;
   the order check at `:44`-`:52`, the tripwire marker at `:56`, `UseAzureMonitor` at `:63`), a package
   whose only project reference is MMCA.Common.Aspire
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/MMCA.Common.Azure.Startup.csproj:36`).
   `MMCA.Common.Azure` references it
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/MMCA.Common.Azure.csproj:44`) and forwards the type
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/TypeForwards.cs:7`), and the namespace stays
   `MMCA.Common.Azure` (`AzureMonitorExporterExtensions.cs:6`), so the call a host writes is unchanged.
   [ADR-134](134-cloud-neutral-core-vendor-adapters.md) records the package split. The Decision's
   exporter bullet is corrected in place; the `MMCA.Common.Azure/AzureMonitorExporterExtensions.cs`
   anchors in the Revision (2026-10-24) are left as recorded.
2. **A third vendor exporter, `AddAwsTelemetryExporter()`.** It is the AWS twin of the Azure and Google
   calls (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsTelemetryExporterExtensions.cs:17`-`:20`) and
   follows the same rule: it runs after `AddServiceDefaults()` and throws otherwise (`:77`-`:81`, check at
   `:91`-`:99`). Gated on `AwsTelemetry:Region` (`:47`, a no-op when blank at `:105`-`:108`), it exports
   traces to X-Ray through its own batch processor (`:148`-`:150`) and logs to CloudWatch Logs only when
   `AwsTelemetry:LogGroup` and `AwsTelemetry:LogStream` are both set (`:50`-`:51`, `:152`-`:161`), over
   OTLP http/protobuf with every request signed by `AwsSigV4ExportHandler` (`:244`-`:258`). The exporter
   options clear their headers, so an `OTEL_EXPORTER_OTLP_HEADERS` value meant for the vendor-neutral
   exporter never reaches AWS (`:248`, reason at `:230`-`:232`). The call stamps `cloud.provider` and
   `cloud.region` on the shared resource (`:143`-`:147`). Without static keys the default credential
   chain is resolved by a hosted service while the host starts, and a failure there is one Warning, not
   a failed start (`:57`-`:62`, `:128`-`:136`). **It exports traces and logs only, never metrics**: one
   request is capped at 1,000 data points and the OpenTelemetry .NET SDK has no supported way to split
   one metric's points across requests, so metrics reach AWS through an ADOT collector named by
   `OTEL_EXPORTER_OTLP_ENDPOINT` (`:66`-`:69`), the same shape the Google adapter takes. Its tests run
   against the SDK signer and a loopback receiver; it has not been exercised against live X-Ray or
   CloudWatch Logs endpoints (`:72`-`:74`). `AwsTelemetry:Region` set without the call fails startup,
   as for the other two adapters (`:120`-`:122`; [ADR-134](134-cloud-neutral-core-vendor-adapters.md)).
3. **The internal-command meter carries the webhook delivery lane.** Five instruments on the same
   `MMCA.Common.InternalCommands` meter
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandMetrics.cs:20`,
   `:22`) report the dedicated lane [ADR-142](142-outbound-webhooks-and-delivery-lane.md) runs:

   | Instrument | Kind | Unit | Tags | Declared |
   | --- | --- | --- | --- | --- |
   | `internal_commands.lane.short_circuited.count` | counter | commands | `lane` | `:128`-`:131` |
   | `internal_commands.lane.released.count` | counter | commands | `lane` | `:137`-`:140` |
   | `internal_commands.lane.receiver_cooldowns.count` | counter | receivers | `lane` | `:143`-`:146` |
   | `internal_commands.lane.pending.depth` | observable gauge | commands | `lane` | `:152`-`:156` (tag `:191`) |
   | `internal_commands.lane.oldest_due.age` | observable gauge | s | `lane`, `data_source` | `:159`-`:163` (tags `:201`-`:202`) |

   A short-circuited row is a due row charged a failed attempt without being sent because its receiver
   was cooling down (`:123`-`:127`), and a released row is a claimed row returned uncharged because it
   never started before the batch start budget elapsed (`:133`-`:136`). Both gauges report what one lane
   instance last observed. Because the meter name is the one the Aspire defaults already subscribe
   (`InternalCommandMetrics.cs:9`-`:11`), no new literal is needed to export them. The same type also
   declares two non-lane gauges the Revision (2026-09-11) did not list, `internal_commands.pending.depth`
   (`:92`-`:96`) and `internal_commands.oldest_due.age`, tagged `data_source` (`:104`-`:108`).

## Revision (2026-11-23)
Re-verified against current source. The telemetry baseline, the CQRS and outbox instruments, the
three metrics knobs and their drop views, sampling, poll-span filtering and the exporters behave as
the Decision describes. What moved is the meter count (one new framework meter), where the hosts
make their Serilog call, ADC's auth-failure alert rule, and most `Extensions.Telemetry.cs`,
`Extensions.cs`, CQRS decorator, `OutboxProcessor.cs` and bicep anchors in the live sections.

1. **The meter chain carries twelve subscriptions: eleven `MMCA.Common.*` plus `Polly`.** The new one
   is `MMCA.Common.Auth`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:316`, the chain at
   `:307`-`:317`, Polly at `:324`, its const at `:30`), owned by `AuthSignInMetrics`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs:1096`, meter
   name `:1099`, meter `:1122`) with one counter, `mmca.auth.signin` (`:1125`-`:1128`), counted once
   per password sign-in attempt and tagged only by a low-cardinality `outcome` (`:1090`-`:1094`,
   `:157`). Its name is duplicated as a literal in the Aspire package like the other framework meters
   (sync note `:1092`-`:1093`), so the Trade-offs maintenance cost now spans twelve literals; the
   Trade-offs bullet is corrected in place and its sync-note list now includes this one. The
   eleven-subscription count of the Status entry and Revision of 2026-10-26 is left as written and
   superseded by this item.
2. **Hosts reach the Serilog pipeline through a composed host call.** No `Program.cs` in MMCA.ADC or
   MMCA.Store calls `AddCommonSerilog` or `CreateBootstrapLoggerFactory` itself any more. The seven
   service hosts (ADC Conference, Engagement, Identity and Notification; Store Catalog, Identity and
   Sales) call `AddMmcaServiceHost`
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:63`; for
   example `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:32`,
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:82`), which calls
   `AddCommonSerilog` at `:82` ahead of `AddServiceDefaults` at `:83` and creates the bootstrap
   logger factory at `:99`. The factory rides on the returned host and is disposed on
   `ApplicationStopped` by `UseMmcaServiceHostAsync`
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs:43`,
   `:68`; called at Store Catalog `Program.cs:118` and ADC Conference `Program.cs:375`). The two
   Blazor hosts call `AddMmcaBlazorWebHost`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs:75`;
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:26`,
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:30`), which makes the same two calls in
   the same order (`:84`-`:85`). The nine hosts, the call order and the policy the Amended
   (2026-08-31) section records are unchanged; its per-host `Program.cs` anchors, and those the
   Revision (2026-10-28) lists, are left as written and superseded by this item. So are the Revision
   (2026-10-06) statement that every service host declares the factory as a top-level `using var`
   disposed only after `await app.RunAsync()`, and that revision's per-host Serilog and
   bootstrap-factory anchors. The two Gateways
   still make no Serilog call (`AddServiceDefaults` at
   `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:77` and
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:69`).
3. **ADC's auth-failure alert no longer matches Store's.** ADC's `authFailureSpikeAlert`
   (`MMCA.ADC/infra/main.bicep:868`, severity 2 `:875`) adds the failed password sign-ins from the
   `mmca.auth.signin` counter (outcome `invalid_credentials` or `locked_out`) to half the
   `ItemCount`-weighted sum of the other 401 or 429 responses on the `/Auth` routes, with
   `/Auth/login` excluded (query `:884`, rationale `:841`-`:867`), and fires above 25 per 15 minutes
   (`:888`). Store's rule still counts 401 or 429 rows on `/Auth` above 50
   (`MMCA.Store/infra/main.bicep:666`, query `:682`-`:685`). ADC's `forbiddenBurstAlert` now sums
   `ItemCount` so it is sampling-aware (`MMCA.ADC/infra/main.bicep:909`, query `:925`, reasoning
   `:906`-`:908`), while Store's still counts rows (`MMCA.Store/infra/main.bicep:706`, query
   `:722`-`:723`); both keep threshold 20 (ADC `:929`, Store `:725`) at severity 3 (ADC `:916`,
   Store `:713`). The "same auth-failure rule as Store" statement in the Revision (2026-10-28) is left
   as written and superseded by this item.
4. Anchors re-verified against current source: `AddServiceDefaults` declared at
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:35`, calling `ConfigureOpenTelemetry`
   at `:37`; in `Extensions.Telemetry.cs`, the Outbox meter `:307`, the Cqrs meter `:308`, Polly
   `:324`, `ConfigureAspNetCoreMetrics` `:354` (knob `:356`, `View` `:361`-`:364`, add `:368`); in
   `LoggingCommandDecorator.cs`, `Record` `:99` in the `RecordDuration` helper `:98`, outcomes
   `completed` `:55`, `failed` `:50`, `exception` `:77`, the correlation id read `:27` and the
   `BeginCommandScope` scope `:33`; in `OutboxProcessor.cs`, `PollActivityName` `:78`, the activity
   source `:104`, `CountPendingAsync` `:273` (span `:285`), `FetchCandidatesAsync` `:305` (span
   `:311`), the lease-lost skip `:547`-`:551`, the `StartOutboxActivity` call `:553`, the
   `retries_exhausted` guard `:681` and increment `:686`-`:689`, `HandleUnresolvableType` `:1074`
   (first-attempt retry `:1080`-`:1087`, increment `:1094`-`:1097`), `StartOutboxActivity` declared
   `:1136` (null return `:1138`-`:1141`, parent context `:1143`-`:1146`, span start
   `:1148`-`:1151`); `UseAzureMonitor` at
   `MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs:65`; in
   `MMCA.ADC/infra/main.bicep`, the sampling comment `:305`-`:308`, the 0.25 setting `:310`-`:311`,
   the 65% comment `:335`-`:341`, the 73% comment `:351`-`:354`, the `DisableAspNetCoreMetrics`
   setting `:356`-`:357` and the 63% comment `:370`-`:373`; in `MMCA.Store/infra/main.bicep`, the
   sampling comment `:250`-`:253`, the `DisableAspNetCoreMetrics` setting `:301`-`:302` and the 67%
   comment `:315`-`:318`. These held: `LoggingQueryDecorator.cs:46`, `:51`, `:69`, `:91`-`:92`,
   `CqrsMetrics.cs:24`, `:30`, `:36`, and in `Extensions.Telemetry.cs` `:70`, `:74`-`:75`, `:83`-`:85`,
   `:105`-`:108`, `:112`-`:113`, `:123`, `:139`-`:140`, `:147`, `:163`, `:181`, `:184`, `:204`, `:250`,
   `:271`, `:278`, `:290`. The anchors the dated sections keep are left as recorded.

## Revision (2026-12-03)
MMCA.Common v1.331.0. Instrumentation, meters, the metrics knobs, poll-span filtering and the
exporters are unchanged. Two points are corrected in the Decision.

1. **The sample ratio reaches Azure Monitor.** The distro's own sampler replaces the
   `ParentBasedSampler` that `AddServiceDefaults` sets, so `AddAzureMonitorExporter()` now passes a
   configured `Telemetry:TracesSampleRatio` to it as `SamplingRatio` and clears `TracesPerSecond`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs:75`-`:81`),
   reusing the same `TryGetTraceSampleRatio` parser (`Extensions.Telemetry.cs:229`). A deployment that
   sets `Telemetry__TracesSampleRatio` therefore samples at that fixed percentage; without the key the
   distro's rate-limited default applies (`:83`-`:86`).
2. **One exported list of framework trace sources.** `FrameworkActivitySourceNames`
   (`Extensions.Telemetry.cs:87`-`:93`, subscribed at `:132`-`:133`) and
   `FrameworkActivitySourceExportTests` keep the subscribed sources and the Common-created sources
   equal.

## Revision (2026-12-06)
Re-verified against current source. The decision is unchanged: a shared telemetry baseline, CQRS
and outbox instrumentation, fail-safe cost knobs, poll-span filtering and OTLP with vendor
adapters. Six points moved (items 1 to 6) and are corrected in place in the Decision and
Trade-offs; item 7 lists the re-verified anchors.

1. **A fourth CQRS outcome, `cancelled`.** Each logging decorator catches an
   `OperationCanceledException` while the caller's own token reports cancellation and records it as
   `cancelled`, so a client disconnect or host shutdown is not counted as an exception
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingCommandDecorator.cs:60`,
   `:68`; `LoggingQueryDecorator.cs:56`, `:64`; the four values documented at `CqrsMetrics.cs:12`-`:14`).
2. **More instruments on the two framework meters.** `MMCA.Common.Cqrs` also carries
   `cqrs.query.cache.hit`, `cqrs.query.cache.miss`, `cqrs.authorization.denied.count` and
   `cqrs.timeout.count` (`CqrsMetrics.cs:46`, `:52`, `:58`, `:64`), and `MMCA.Common.Outbox` carries
   `outbox.processed.count`, `outbox.dispatch.lag`, `outbox.pending.depth` and
   `outbox.oldest_pending.age`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxMetrics.cs:47`,
   `:57`, `:75`, `:98`) beside the dead-letter counter.
3. **The framework meters are one exported list.** `Extensions.FrameworkMeterNames`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:61`-`:74`, subscribed at
   `:353`, Polly at `:360`) replaces the per-meter literal subscriptions, and
   `FrameworkMeterExportTests`
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Telemetry/FrameworkMeterExportTests.cs:18`,
   `:29`) holds it equal to the meters found in the `MMCA.Common.*` assemblies the Architecture test
   project loads (`FrameworkMeterExportTests.cs:66`-`:70`), which today hold every meter Common
   creates. With `FrameworkActivitySourceExportTests` already pinning the sources and the poll
   filter's constants (`OutboxPollFilterProcessor.cs:28`-`:31`), the Trade-off that a rename
   silently stops export no longer holds for the `MMCA.Common.*` names: the literals are still
   duplicated, but drift fails a test. The Polly literal is not covered.
4. **One `UseAzureMonitor()` call, and logs are not trace-sampled.** `AddAzureMonitorExporter()`
   calls the parameterless `UseAzureMonitor()` once, because only that overload binds the distro's
   `AzureMonitor` configuration section, and applies its settings with
   `PostConfigure<AzureMonitorOptions>`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs:82`-`:97`):
   the sample ratio as before (`:94`-`:95`), and `EnableTraceBasedLogsSampler = false` (`:91`,
   documented at `:41`-`:47`), so a log record written inside a sampled-out trace is still exported.
5. **SignalR access-token redaction.** `AccessTokenQueryRedactionProcessor`, always on and registered
   ahead of the exporters (`Extensions.Telemetry.cs:177`), rewrites a SignalR client's
   `?access_token=` value out of the recorded URL tags.
6. **Outbox spans, and the runtime meter.** There are three `OutboxPoll` spans now, `FetchUnblockedCandidatesAsync` joining
   `FetchCandidatesAsync` and `CountPendingAsync` (`OutboxProcessor.cs:357`, `:337`, `:311`), and the
   `OutboxProcess` parent context carries the stored trace flags and is marked remote
   (`OutboxProcessor.cs:1286`-`:1290`), so the parent-based sampler follows the producer's decision.
   The runtime-metrics enabled branch subscribes the runtime's `System.Runtime` meter
   (`Extensions.Telemetry.cs:346`) rather than adding an instrumentation package.
7. **Anchors re-verified against current source:** in `Extensions.Telemetry.cs`,
   `ConfigureOpenTelemetry` `:120`, logging `:122`, `:124`-`:125`, `ConfigureMetrics` `:129`/`:293`,
   filtered tracing `:153`-`:156`, plain `:160`-`:161`, poll filter `:171`, probe processor `:184`,
   sampler `:193`-`:194`, marker `:201`, `AddOpenTelemetryExporters` `:217` (read `:219`-`:220`,
   wired `:224`), `TryGetTraceSampleRatio` `:235` (key `:238`, fallback `:239`-`:244`),
   `IsInstrumentationDisabled` `:258`-`:259`, `HttpClient` knob `:304` (View `:317`-`:321`, add
   `:325`), runtime knob `:332` (View `:337`-`:340`), `ConfigureAspNetCoreMetrics` `:390` (knob
   `:392`, View `:397`-`:400`, add `:404`); `Extensions.cs:38` (declared `:36`); `CqrsMetrics.cs:29`,
   `:31`, `:34`-`:35`, `:40`-`:41`; `LoggingCommandDecorator.cs:50`, `:55`, `:88`, `:109`-`:110`;
   `LoggingQueryDecorator.cs:46`, `:51`, `:80`, `:102`-`:103`; `AzureMonitorExporterExtensions.cs:55`;
   `OutboxPollFilterProcessor.cs:51`, `:65`-`:66`; `OutboxProcessor.cs:116`, `:795`, `:802`-`:805`,
   `:1196`, `:1202`-`:1209`, `:1215`-`:1218`, `:661`-`:665`, `:667`, `:1279`, `:1281`-`:1284`,
   `:1292`-`:1295`; `AuthenticationServiceBase.cs:1099`-`:1100`; in `MMCA.ADC/infra/main.bicep` the
   sampling comment `:325`-`:328` and setting `:330`-`:331`, the 65% comment `:356`-`:362`, the
   knobs `:364`-`:365`, `:368`-`:369`, `:377`-`:378`, the 73% comment `:372`-`:375` and the 63%
   comment `:391`-`:396`; in `MMCA.Store/infra/main.bicep` the sampling comment `:264`-`:267` and
   setting `:269`-`:270`, the knobs `:302`-`:303`, `:306`-`:307`, `:315`-`:316` and the 67% comment
   `:329`-`:334`. The anchors the dated sections keep are left as recorded.

## Revision (2026-12-08)
Re-verified against current source. The decision is unchanged: a shared telemetry baseline, CQRS
and outbox instrumentation, fail-safe cost knobs, poll-span filtering and OTLP with vendor
adapters. One behavior detail is added (item 1), the outbox processor's anchors move into its
partial files (item 2), and item 3 lists the re-pointed anchors in the Context, Decision and
Trade-offs. The anchors the dated sections keep are left as recorded.

1. **The Google Cloud token fetch no longer holds the host start indefinitely.**
   `GoogleCloudTelemetryAccessToken.StartAsync`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Telemetry/GoogleCloudTelemetryAccessToken.cs:51`-`:68`)
   waits for the first token at most `StartupFetchTimeout`, 10 seconds (`:45`); on timeout it logs
   and the fetch finishes in the background (`:57`-`:62`). The one-minute refresh (`:35`) and the
   30-second failure retry (`:38`) are unchanged.
2. **`OutboxProcessor` is a partial class split by concern.** The dead-letter increments sit in
   `OutboxProcessor.Retry.cs` (`retries_exhausted` guard `:74`, increment `:81`-`:84`;
   `HandleUnresolvableType` `:112`, first-attempt retry `:118`-`:125`, `type_unresolvable`
   increment `:131`-`:134`), the per-message span in `OutboxProcessor.Dispatch.cs` (lease-lost skip
   `:107`-`:111`, `StartOutboxActivity` called `:113` and declared `:220`, no-trace return
   `:222`-`:225`, remote parent context `:227`-`:231`, span start `:233`-`:236`) and the poll spans
   in `OutboxProcessor.Fetch.cs` (`CountPendingAsync` `:47`, span `:59`; `FetchCandidatesAsync`
   `:79`, span `:85`; `FetchUnblockedCandidatesAsync` `:99`, span `:105`). `OutboxProcessor.cs`
   keeps `PollActivityName` (`:71`), `RetriesExhaustedReason` (`:92`), `TypeUnresolvableReason`
   (`:98`) and the activity source (`:109`). The behavior the Decision describes is unchanged.
3. **Anchors re-verified against current source:** `Extensions.cs:47` (declared `:45`);
   `AuthenticationServiceBase.cs:216`-`:218` (the `AuthSignInMetrics` sync note, type at `:221`);
   `GoogleCloudTelemetryAccessToken.cs:35`, `:38`, `:45`, `:51`-`:68`; the `OutboxProcessor` partial
   files as in item 2; in `MMCA.ADC/infra/main.bicep` (every anchor moved by +7, values unchanged)
   the sampling comment `:332`-`:335` and setting `:337`-`:338`, the 65% comment `:363`-`:369`, the
   knobs `:371`-`:372`, `:375`-`:376`, `:384`-`:385`, the 73% comment `:379`-`:382` and the 63%
   comment `:398`-`:403`.

## Revision (2026-12-18)
Re-verified against current source. The decision is unchanged: a shared telemetry baseline, CQRS
and outbox instrumentation, fail-safe cost knobs, poll-span filtering and OTLP with vendor
adapters. Two meters joined the subscribed list (item 1, corrected in place in the Decision and
Trade-offs), items 2 and 3 supersede statements the dated sections keep, items 4 and 5 add facts
those sections do not carry, and item 6 lists the re-pointed anchors. The anchors the dated sections
keep are left as recorded.

1. **Thirteen framework meters, fourteen subscriptions with Polly.** `FrameworkMeterNames`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:59`-`:74`) gained
   `MMCA.Common.Mcp` (`:71`) and `MMCA.Common.OriginSigning` (`:72`) in MMCA.Common v1.343.0. The
   first is owned by `McpToolAudit`
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolAudit.cs:31`) with one counter,
   `mmca.mcp.tool.calls` (`:50`-`:53`), tagged `tool` and `outcome`. The second is owned by
   `OriginSigningMetrics`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningMetrics.cs:12`)
   with one counter, `mmca.origin.verifications` (`:22`-`:25`), tagged `hop`, `outcome` and
   `action`; the signing design is
   [ADR-150](150-authenticated-origin-on-background-hops.md)'s. This supersedes the twelve-subscription
   count of the Revision (2026-11-23).
2. **`MMCA.Common.Auth` carries four counters.** Beside `mmca.auth.signin`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs:256`-`:259`),
   the meter name carries `mmca.auth.refresh_reuse` (`:287`-`:290`), `mmca.auth.lockout`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs:67`-`:70`) and
   `mmca.auth.admin_action`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/AdminActionMetrics.cs:45`-`:48`).
   Each is declared in the assembly that records it, and the one subscription to the name exports
   all four. This supersedes the one-counter description in the Revision (2026-11-23).
3. **An expected database conflict logs at Warning, not Error.** Since MMCA.Common v1.331.0
   `DbUpdateExceptionHandler` writes a Warning row with the exception for a concurrency conflict or a
   unique-key violation the host's detector recognizes
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs:43`-`:46`)
   and an Error row for every other `DbUpdateException` (`:49`). Both answer 409 (`:59`), and only the
   concurrency kind is counted (`:54`-`:57`). The statements that this handler writes the Error row,
   in the Amended (2026-09-11) section on the Polly meter and in the Revision (2026-10-06), are
   superseded for those expected conflicts.
4. **`AddCommonSerilog` also removes the default console provider.** Serilog is still one additional
   provider and never `UseSerilog()`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Logging/SerilogHostExtensions.cs:67`), but since
   MMCA.Common v1.326.0 the helper first drops the `ConsoleLoggerProvider` the host builder registers
   (`:66`, `RemoveDefaultConsoleProvider` at `:88`-`:100`), so each line reaches stdout once instead of
   twice. Every other provider, the OpenTelemetry one included, stays registered (reason at
   `:25`-`:31`). The level and file-sink policy is unchanged (`:108`-`:109`, `:119`-`:120`).
5. **Store can alert on the sign-in counter too.** Beside its 401 or 429 row-count rule
   (`MMCA.Store/infra/main.bicep:755`, query `:771`, threshold `:774`), Store declares
   `signInFailureAlert` (`:932`) on `mmca.auth.signin`, above 25 failures per 15 minutes (`:943`,
   `:948`, `:952`). It is deployed only when `enableSecuritySignalAlerts` is true (default false,
   `:50`), which the deploy workflow sets from the `ENABLE_SECURITY_SIGNAL_ALERTS` repository variable
   (`MMCA.Store/.github/workflows/deploy.yml:1605`, `:1852`-`:1853`).
   [ADR-062](062-slo-alerting-as-code.md) owns the alert rules.
6. **Anchors re-verified against current source:** in `Extensions.Telemetry.cs`, the Outbox meter
   `:61` and the Cqrs meter `:62` (the AI constant `:73`, the list subscription `:353` and Polly
   `:360` held); `MMCA.Common.Architecture.Tests.csproj:101`-`:124`; in `CorrelationIdMiddleware.cs`,
   the class `:21`, `HeaderName` `:24`, `MaxLength` `:27`, the header read `:50`, the fallback chain
   `:51`-`:53`, `SetCorrelationId` `:55`, `OnStarting` `:56`, the echo `:58`, the 64-character cut
   `:73` and the printable-ASCII check `:78`; in `OutboxProcessor.Dispatch.cs`, `StartOutboxActivity`
   `:224`, its no-trace return `:226`-`:229`, the remote parent context `:231`-`:235` and the span
   start `:237`-`:240` (the lease-lost skip `:107`-`:111` and the call `:113` held); in
   `MMCA.ADC/infra/main.bicep` (every anchor moved by +6, values unchanged) the sampling comment
   `:338`-`:341` and setting `:343`-`:344`, the 65% comment `:369`-`:375`, the knobs `:377`-`:378`,
   `:381`-`:382`, `:390`-`:391`, the 73% comment `:385`-`:388` and the 63% comment `:404`-`:409`.

## Revision (2026-12-24)
The CQRS metrics covered only work that a handler does. The inherited REST list, by-id, lookup, cursor and
change-feed reads go straight to `EntityQueryService`, so they had no use-case name in the SQL, no duration
and no profiler step.

1. **Such a read now has a name.** `MeasureAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.Telemetry.cs:28`-`:60`)
   runs it as `read:{Entity}.{Operation}`, where the operation is `List`, `ById`, `Lookup`, `Cursor` or
   `Changes`. The name is the `query` tag of `cqrs.query.duration`, with the four outcomes the decorator
   uses, the name of a MiniProfiler step, and part of the comment on each SQL statement
   (`handler:read:{Entity}.{Operation}`,
   `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Repositories/GenericReadTagTests.cs:77`).
2. **A read inside a handler is not counted twice.** When a `QueryTagScope` is open the read runs as is
   (`EntityQueryService.Telemetry.cs:34`-`:35`): the handler's name and its own measurement cover it.
3. **No log line is added.** The controller logs a failed read and the boundary logs an exception, as before
   (`:20`-`:21`).

A host changes nothing: the meter is the one it already exports. A chart or an alert over every `query` value
now counts more reads, so filter on the `read:` prefix to keep the two kinds apart. The tag stays small,
with five fixed operations per entity. The decorators still do not run on these reads,
which [ADR-034](034-generic-entity-query-layer.md) owns.
