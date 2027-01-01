# ADR-041: Observability and Telemetry Strategy

## Status
Accepted (2026-07-10). Amended (2026-07-23) to document the `Telemetry:DisableHttpClientMetrics` and
`Telemetry:DisableRuntimeMetrics` cost knobs and to correct the meter/activity-source literal citations.
Amended (2026-07-25) to describe how the CQRS logging decorators actually record duration (a per-path
`RecordDuration` helper, not a `finally`). Amended (2026-08-07) to record that the outbox meter and
dead-letter counter now live in a dedicated `OutboxMetrics` type rather than in `OutboxProcessor`, to document
the second dead-letter increment on the retries-exhausted path and the `reason` tag that separates the two.
Amended (2026-08-18) to record two new meter families (`MMCA.Common.OutputCache`, `MMCA.Common.BestEffort`),
to correct the meter inventory this record has been under-reporting, and to note that the correlation id now
starts one hop earlier, at the Gateway; see the Revision (2026-08-18) at the end. Amended (2026-08-31) to
record the application logging pipeline (Serilog as one additional provider beside the OpenTelemetry one,
never a replacement `ILoggerFactory`), its level and file-sink policy, the pre-DI bootstrap logger, and which
hosts adopt it; see the Amended (2026-08-31) section at the end. Amended (2026-09-03): `MMCA.Store.UI.Web` now
calls `AddCommonSerilog` instead of hand-rolling the same configuration inline, so the "defaults exist in two
shapes" cost that amendment recorded is gone and eight hosts share one helper. Amended again (2026-09-03) to
record the probe-telemetry cost knob (`Telemetry:FilterProbeTelemetry`, the one knob that is on by default)
and the metric-drop views that make the two metrics knobs authoritative over the Azure Monitor distro (the
outbox processor and its metrics now live under `Persistence/Outbox/Processing/`); see the "Amended
(2026-09-03): probe telemetry" section at the end. Revised 2026-09-07 (the Log Analytics daily cap gained a
cap-reached alert in both apps, SQL auditing and resource diagnostics are deployed in ADC and Store, Store
alerts on a security signal, and Store scrubbed email addresses out of stored reviewer names). Revised
2026-09-11 (the meter subscription block carries eight meters now, the eighth being
`MMCA.Common.InternalCommands`, which also adds a second trace source and a second poll span the poll filter
drops; the `MMCA.Common.AI` meter is defined but not subscribed there. See the Revision (2026-09-11) at the
end). Amended again (2026-09-11) to record a ninth subscribed meter, `Polly`, with the
`Telemetry:EnablePollyDurationMetrics` cost knob that keeps its two duration histograms off by default, and to
record that the CQRS logging decorators now log a thrown exception at Warning without the exception object
while their duration histograms and outcome tags stay exactly as this record describes them. The eight-meter
count in the entry above is superseded, and the metrics configuration moved into its own `ConfigureMetrics`
method. See the "Amended (2026-09-11): the Polly meter" section at the end. Revised 2026-09-19
(`MMCA.Common.AI` is now subscribed in the meter chain and added as a trace source, so the block carries ten
subscribed meters: nine `MMCA.Common.*` plus `Polly`. Both 2026-09-11 entries above are superseded on those
two points, the one that records the AI meter as defined but not subscribed and the one that counts nine. See
the Revision (2026-09-19) at the end). Revised 2026-09-25 (`MMCA.ADC.UI.Web` now calls `AddCommonSerilog` as
well, so nine hosts share the helper and the two Gateways are the only hosts without Serilog. The "eight
hosts" count in the first 2026-09-03 entry above is superseded). Revised 2026-10-01 (ASP.NET Core metrics are
now behind a third cost knob, `Telemetry:DisableAspNetCoreMetrics`, which both production deployments turn on;
see Revision below). Revised 2026-10-06: the correlation middleware also discards a non-printable-ASCII id,
Store's auth alert counts 401 and 429, the bootstrap logger factory lives until the host exits, and
`GlobalExceptionHandler` writes its Error row only on its 500 path (cross-tenant and bad-request rejections
log Warning). Revised 2026-10-07: Context and the rejected-alternative now separate unsampled tracing (the
largest line item) from sampled traces (metrics measured larger in every recorded window), and an outbox
message with no stored trace context gets no `OutboxProcess` span. Revised 2026-10-21: `StartOutboxActivity`
runs once per dispatched message (a message a lease renewal found re-claimed (lost) is skipped before it).
Revised 2026-10-24: OTLP is the only built-in exporter; Azure Monitor moved to the `AddAzureMonitorExporter()`
call in MMCA.Common.Azure ([ADR-134](134-cloud-neutral-core-vendor-adapters.md)), and the Decision's exporter
bullet is corrected in place. See Revision (2026-10-24) at the end. Revised 2026-10-25: a second vendor
exporter, `AddGoogleCloudTelemetryExporter()` in MMCA.Common.Gcp, sends traces and logs to the Google Cloud
Telemetry API; metrics go through the Google-built Collector, and the collector-free metrics path is recorded
as a rejected alternative. See Revision (2026-10-25) at the end. Revised 2026-10-26: the meter chain carries
eleven subscriptions (ten `MMCA.Common.*` plus `Polly`) now that `MMCA.Common.Persistence` and its
`persistence.concurrency.conflict` counter are subscribed, superseding the ten-meter count of the 2026-09-19
entry. See Revision (2026-10-26) at the end. Revised 2026-10-28: records alerting the earlier re-verifications
omitted (ADC has carried the same 401/429 auth-failure alert as Store since 2026-10-19, and both apps carry a
403 forbidden-burst alert at severity 3, Store since 2026-09-07 and ADC since 2026-10-19). See Revision
(2026-10-28) at the end. Revised 2026-11-12: `AddAzureMonitorExporter()` lives in the new
`MMCA.Common.Azure.Startup` package (call name unchanged), a third vendor exporter,
`AddAwsTelemetryExporter()` in MMCA.Common.Aws, sends traces and logs (never metrics) to AWS, and the
`MMCA.Common.InternalCommands` meter carries five `internal_commands.lane.*` instruments for the webhook
delivery lane ([ADR-142](142-outbound-webhooks-and-delivery-lane.md)); the Decision's exporter bullet is
corrected in place. See Revision (2026-11-12) at the end. Revised 2026-11-23: the meter chain carries twelve
subscriptions (eleven `MMCA.Common.*` plus `Polly`) now that `MMCA.Common.Auth` and its `mmca.auth.signin`
counter are subscribed, the service and Blazor hosts reach `AddCommonSerilog` through the composed
`AddMmcaServiceHost` and `AddMmcaBlazorWebHost` calls rather than from their own `Program.cs`, ADC's
auth-failure alert no longer matches Store's (it adds the sign-in counter, threshold 25). See Revision
(2026-11-23) at the end. Revised 2026-12-02 (MMCA.Common v1.329.0, `MMCA.Common/CHANGELOG.md`):
`MMCA.Common.Azure` no longer type-forwards `AzureMonitorExporterExtensions`; the class lives only in
`MMCA.Common.Azure.Startup`, which `MMCA.Common.Azure` references
(`MMCA.Common/Source/Hosting/MMCA.Common.Azure/MMCA.Common.Azure.csproj`), so the call a host writes is
unchanged and only a binary compiled against an older `MMCA.Common.Azure` is rebuilt
(`MMCA.Common/UPGRADING.md`). The Decision's exporter bullet is corrected in place; the Revision (2026-11-12)
item citing `TypeForwards.cs` stays as recorded.

Revised 2026-12-03 (MMCA.Common v1.331.0): `AddAzureMonitorExporter()` hands `Telemetry:TracesSampleRatio` to the Azure Monitor distro, whose own sampler otherwise replaces the host's, and the framework trace sources are one exported list, `Extensions.FrameworkActivitySourceNames`, held equal to the sources Common creates by a fitness test. The Decision's sampling and exporter bullets are corrected in place and a trace-sources bullet is added. See Revision (2026-12-03) at the end.

Revised 2026-12-06: the CQRS `outcome` tag gains a fourth value, `cancelled`, the `MMCA.Common.Cqrs` and `MMCA.Common.Outbox` meters' further instruments are recorded, the framework meters are one exported list (`FrameworkMeterNames`) pinned by a fitness test so a drift in an `MMCA.Common.*` meter name fails a test rather than silently stopping export, `AddAzureMonitorExporter()` makes one `UseAzureMonitor()` call and switches off the distro's trace-based log sampler, the always-on SignalR access-token redaction processor is recorded, the outbox has a third `OutboxPoll` span and its `OutboxProcess` parent carries the stored trace flags and is marked remote, the runtime knob subscribes the `System.Runtime` meter, and the live-section anchors are refreshed. See Revision (2026-12-06) at the end.
Amended 2026-12-07 (MMCA.Common 1.339.0): `AddServiceDefaults()` also turns on log redaction with an erasing fallback, so a `[Pii]` member logged through a source-generated logger reaches every provider erased (source-generated logging only). The decision and its limits are recorded where the `[Pii]` marker is owned, in [ADR-005](005-soft-delete-vs-erasure.md) Amendment (2026-12-07, MMCA.Common 1.339.0).
Amended 2026-12-28 (MMCA.Common v1.359.0): a log line keeps no value a database quoted in its error, so a log search or an alert on a refused duplicate has to name the index; recorded in [ADR-005](005-soft-delete-vs-erasure.md) Amendment (2026-12-28, MMCA.Common v1.359.0).
Revised 2026-12-08: the Google Cloud exporter's token service bounds the host start's wait for its first token at 10 seconds before the fetch carries on in the background, and the live-section anchors are refreshed after `OutboxProcessor` and `AuthenticationServiceBase` were split into partial files and `Extensions.cs` and `MMCA.ADC/infra/main.bicep` moved. See Revision (2026-12-08) at the end.
Revised 2026-12-18: the meter chain carries fourteen subscriptions (thirteen `MMCA.Common.*` plus `Polly`) now that `MMCA.Common.Mcp` and `MMCA.Common.OriginSigning` are subscribed, `MMCA.Common.Auth` carries four counters, `DbUpdateExceptionHandler` logs an expected conflict at Warning, `AddCommonSerilog` removes the default console provider, Store has a sign-in-counter alert behind a switch, and the live-section anchors are refreshed. See Revision (2026-12-18) at the end.
Revised 2026-12-24 (MMCA.Common v1.353.0): a generic read that no handler runs is named and timed too, in the SQL comment, in `cqrs.query.duration` and in the profiler, and the CQRS bullet of the Decision is corrected in place; see Revision (2026-12-24).
Revised 2027-01-01: the live sections now separate the two sampling cases (on a host with the Azure Monitor exporter the distro's sampler replaces the `ParentBased` one, and a missing or invalid ratio leaves its rate-limited default, not sample-all), say which cost knobs fail toward keeping data and which toward dropping it, name the four exporter gates, and state that production drops the ASP.NET Core, `HttpClient` and `System.Runtime` meter families while the distro's own standard metrics and performance counters stay outside the knobs. See Revision (2027-01-01) at the end.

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
tracing is the largest observability line item (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), which is why both deployments sample traces at 25%
(`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). With sampling
on, metrics are the line every recorded measurement puts on top: the `http.client.*` gauges plus the
runtime instruments were about 65% of AppMetrics over 2026-08-03..09
(`MMCA.ADC/infra/main.bicep`, behind the HttpClient and runtime knobs), AppMetrics stayed
about 63% of workspace ingestion in ADC (67% in Store) over 2026-08-01..22 after those two groups
were dropped (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`, behind the 300s export interval), and the ASP.NET Core meter family alone was 73% over
2026-09-22..28 (`MMCA.ADC/infra/main.bicep`, behind the ASP.NET Core knob). The framework needs custom instrumentation
where auto-instrumentation is blind, plus knobs that cut telemetry cost without going dark. This
cross-cutting observability decision was implemented but named by no existing ADR; this record
captures it.

## Decision
Standardize telemetry in the shared Aspire service defaults, add framework-specific instrumentation
for the CQRS and outbox paths, and expose cost knobs whose defaults each fail in a deliberate
direction (see Rationale).

- **One shared telemetry baseline on every host.** `ConfigureOpenTelemetry`
  (`Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`) wires OpenTelemetry logging with formatted
  messages and scopes (`Extensions.Telemetry.cs`, the two flags), metrics through `ConfigureMetrics` from
  ASP.NET Core, `HttpClient` and the runtime (each gated behind a cost knob, see below), and tracing from
  ASP.NET Core and `HttpClient`, added either with the probe-telemetry filters attached
  (`Extensions.Telemetry.cs`) or plain (`Extensions.Telemetry.cs`) depending on the knob the Amended
  (2026-09-03) section records. It is called from `AddServiceDefaults`
  (`Source/Hosting/MMCA.Common.Aspire/Extensions.cs`), so a host opts in once and every project in the Aspire
  model inherits the same pipeline.

- **Custom RED metrics from the CQRS pipeline.** A single meter `MMCA.Common.Cqrs`
  (`Source/Core/MMCA.Common.Application/UseCases/Decorators/CqrsMetrics.cs`, created)
  publishes two duration histograms: `cqrs.command.duration` (`CqrsMetrics.cs`) and
  `cqrs.query.duration` (`CqrsMetrics.cs`), both in milliseconds. Every path is measured
  without a `finally`: each logging decorator records one duration on each of its four exits. The
  command decorator does it through a private helper that calls
  `CqrsMetrics.CommandDuration.Record(...)` tagged by `command` and `outcome`
  (`Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingCommandDecorator.cs`, in the
  `RecordDuration` helper declared), and the query decorator calls
  `CqrsMetrics.RecordQueryDuration`, which tags `query` and `outcome` (`CqrsMetrics.cs`).
  A generic read that no handler runs is recorded in the query histogram as
  `read:{Entity}.{Operation}` (Revision (2026-12-24)).
  The `outcome` tag takes `completed`, `failed` (a `Result` failure), `cancelled` (the caller's own
  token was cancelled, caught as an `OperationCanceledException` while that token reports
  cancellation, so a client disconnect or host shutdown is not counted as an exception) or
  `exception`, one call site per path (`LoggingCommandDecorator.cs`, the
  cancellation catch; the query equivalents at `LoggingQueryDecorator.cs`, catch; the four values documented at `CqrsMetrics.cs`), so count gives
  rate, the tag gives errors, and the histogram gives duration. The same meter also carries four
  counters the other CQRS decorators increment: `cqrs.query.cache.hit` and `cqrs.query.cache.miss`
  (`CqrsMetrics.cs`), `cqrs.authorization.denied.count` and
  `cqrs.timeout.count`. The Aspire host subscribes the meter by name through the
  `FrameworkMeterNames` list (`Extensions.Telemetry.cs`, see the meter-list bullet below).

- **Outbox metrics, led by a dead-letter counter.** The outbox instruments live in their own static type
  (`Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxMetrics.cs`), which
  owns the meter `MMCA.Common.Outbox` (`OutboxMetrics.cs`) and the counter `outbox.dead_letter.count`
  (`OutboxMetrics.cs`-`OutboxMetrics.cs`). `OutboxProcessor`, a partial class split by concern
  across `OutboxProcessor.cs`, `OutboxProcessor.Retry.cs`, `OutboxProcessor.Dispatch.cs` and
  `OutboxProcessor.Fetch.cs` (among others) under
  `Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/`, increments
  it on both dead-letter paths, tagged by `event_type` and by a `reason` that tells them apart:
  `type_unresolvable` when a message's event type cannot be resolved and the row has been attempted before
  (`OutboxProcessor.Retry.cs`, in `HandleUnresolvableType`; on the
  row's first attempt, `RetryCount` 0, it is retried once as transient at
  `OutboxProcessor.Retry.cs`, unless `MaxRetries` is 1 or less), and
  `retries_exhausted` when a failing message reaches `MaxRetries` and drops out of the poll
  (guard at `OutboxProcessor.Retry.cs`, increment; the two reason constants, `RetriesExhaustedReason` and `TypeUnresolvableReason`, at `OutboxProcessor.cs`). The same meter also carries
  `outbox.processed.count` (`OutboxMetrics.cs`), the `outbox.dispatch.lag` histogram and
  two observable gauges, `outbox.pending.depth` and `outbox.oldest_pending.age`.
  The processor's activity source publishes outbox spans under the same name
  (`OutboxProcessor.cs`); both the meter and the trace source are registered by name in the
  Aspire defaults (`Extensions.Telemetry.cs` in `FrameworkMeterNames`, `Extensions.Telemetry.cs`
  in `FrameworkActivitySourceNames`).

- **Framework meters are one exported list.** `Extensions.FrameworkMeterNames`
  (`Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`) names the thirteen
  `MMCA.Common.*` meters (the AI one through its shared name constant), and
  `ConfigureMetrics` subscribes it (`Extensions.Telemetry.cs`) beside Polly's meter,
  fourteen framework and Polly subscriptions (the runtime's `System.Runtime` meter and the
  ASP.NET Core and `HttpClient` instrumentation are added separately, each
  behind its cost knob). The names are literals because the Aspire package references none of
  the defining assemblies, so `FrameworkMeterExportTests`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Telemetry/FrameworkMeterExportTests.cs`) holds the list equal to the meters it finds in the `MMCA.Common.*` assemblies beside the
  test assembly (`FrameworkMeterExportTests.cs`). Those are the packages the Architecture
  test project references (`MMCA.Common.Architecture.Tests.csproj`) and their
  dependencies, which today hold every meter Common creates; a new meter in a package outside that
  set (the cloud adapters, `Passkeys`, `UI.Web`, `Gateway`, the AI provider packages) would not fail
  the test. The two newest entries are `MMCA.Common.Mcp`, whose one counter
  `mmca.mcp.tool.calls` counts MCP tool calls by `tool` and `outcome`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolAudit.cs`, the endpoint of
  [ADR-138](138-mcp-endpoint-over-module-queries.md)), and `MMCA.Common.OriginSigning`, whose
  one counter `mmca.origin.verifications` counts the origins a background hop verified by `hop`,
  `outcome` and `action`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningMetrics.cs`); [ADR-150](150-authenticated-origin-on-background-hops.md) owns the signing itself.

- **Correlation-ID middleware ties the request together.** `CorrelationIdMiddleware`
  (`Source/Presentation/MMCA.Common.API/Middleware/CorrelationIdMiddleware.cs`) uses the
  `X-Correlation-ID` header (`CorrelationIdMiddleware.cs`), reading it from the request
  (`CorrelationIdMiddleware.cs`; a blank header counts as absent, a supplied id is cut to 64
  characters, and a cut id holding any character outside
  printable ASCII is discarded, because Kestrel refuses to echo it in a response header) or
  falling back to the current W3C trace id and then to `HttpContext.TraceIdentifier`
  (`CorrelationIdMiddleware.cs`), sets it on the scoped `ICorrelationContext`
  (`CorrelationIdMiddleware.cs`), and echoes it on the response
  (`CorrelationIdMiddleware.cs`, inside the `OnStarting` callback registered at
  `CorrelationIdMiddleware.cs`). The CQRS logging decorators stamp that same id into every log
  scope (read at `LoggingCommandDecorator.cs`, stamped by `BeginCommandScope`), so logs,
  the correlation id, and the trace id line up for one request.

- **Three high-volume metric families gated behind cost knobs, on by default.** ASP.NET Core metrics
  (`http.server.*`, `kestrel.*`, `aspnetcore.*`, `signalr.server.*`) are added only when
  `Telemetry:DisableAspNetCoreMetrics` is unset or false (`ConfigureAspNetCoreMetrics`, `Extensions.Telemetry.cs`, knob read, adding instrumentation), `HttpClient`
  connection and request metrics only when `Telemetry:DisableHttpClientMetrics` is unset or false
  (`Extensions.Telemetry.cs`, adding instrumentation), and .NET runtime metrics
  (`dotnet.gc.*`, `jit.*`, `thread_pool.*`) only when `Telemetry:DisableRuntimeMetrics` is unset or
  false (`Extensions.Telemetry.cs`; the enabled branch subscribes the runtime's own
  `System.Runtime` meter rather than adding an instrumentation package). Skipping the
  instrumentation is not enough on its own, so each disabled branch also drops the whole meter
  family with a `View`
  (`Extensions.Telemetry.cs` for every meter under the `Microsoft.AspNetCore.` prefix, for `System.Net.Http` plus `System.Net.NameResolution`, for
  `System.Runtime`): the Azure Monitor distro adds those meters itself, and a `View` applies to the
  whole `MeterProvider` regardless of which component added them, which is what makes each knob
  authoritative rather than advisory. All three keys are read by `IsInstrumentationDisabled`
  (`Extensions.Telemetry.cs`), which drops the family only when the value parses as boolean `true`; absent,
  blank, or unparseable falls back to keeping the instrumentation, so a typo cannot silently blind a
  whole metric family. A deployed host sets any of them to `true` to cut ingestion cost; outbound
  dependency latency is still captured as traces when `HttpClient` metrics are dropped, and request
  latency and failures still come from the request traces when ASP.NET Core metrics are dropped. Both
  production deployments set `Telemetry__DisableAspNetCoreMetrics` to `true`
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), so neither
  exports the ASP.NET Core meter family, and both set the `HttpClient` and runtime knobs to `true`
  as well (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`). The two deployment-level
  cuts beside these knobs, Live Metrics off and a longer metric export interval, are recorded in
  [ADR-098](098-aspire-orchestration-not-testing-or-dashboards.md).

- **Head-based sampling as a cost knob, off by default.** `Telemetry:TracesSampleRatio`
  (`Extensions.Telemetry.cs`, parsed by `TryGetTraceSampleRatio` at `Extensions.Telemetry.cs`, which reads the key at `Extensions.Telemetry.cs`) is unset by default, so a host without the Azure Monitor exporter samples every root trace. Such a host sets a ratio in
  the open interval (0,1) to keep that fraction of traces; the value wraps a `TraceIdRatioBasedSampler`
  in a `ParentBasedSampler` (`Extensions.Telemetry.cs`) so a sampled-in request keeps its whole
  trace across service boundaries. On a host without the Azure Monitor exporter, a key that is absent,
  unparseable, or outside (0,1) sets no sampler (`Extensions.Telemetry.cs`), so a typo drops no root
  trace; a span whose remote parent was not sampled still follows that parent.
  Under Azure Monitor the same ratio governs, through a different sampler: the distro installs its own trace sampler, which
  replaces the host's, so `AddAzureMonitorExporter()` makes one parameterless `UseAzureMonitor()`
  call (the overload that binds the distro's own `AzureMonitor` configuration section, `MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs`)
  and applies its own settings afterwards with `PostConfigure<AzureMonitorOptions>`:
  when a ratio parsed it sets `SamplingRatio` and clears `TracesPerSecond`, a
  fixed-percentage sampler in place of the distro's rate-limited default (the ratio reaching the
  resolved sampler is pinned for root traces by
  `MMCA.Common/Tests/Hosting/MMCA.Common.Azure.Startup.Tests/Telemetry/AzureMonitorSamplerPrecedenceTests.cs`);
  with no valid ratio the distro's default stands, which drops traces above its rate limit.
  The same `PostConfigure` switches off the distro's trace-based log sampler
  (`EnableTraceBasedLogsSampler = false`, documented), so a log record is
  exported whether or not the trace it was written in was sampled: sampling stays trace-only and
  log volume is governed by the log-level floor.

- **Framework trace sources are one exported list.** `Extensions.FrameworkActivitySourceNames`
  (`Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`) names every trace source the
  Common packages publish (`MMCA.Common.Outbox`, `MMCA.Common.Messaging`,
  `MMCA.Common.InternalCommands` and the AI package's source), and `ConfigureOpenTelemetry` subscribes
  it beside the host's application-name source (`Extensions.Telemetry.cs`). The names are
  literals because the Aspire package references none of the defining assemblies, so
  `FrameworkActivitySourceExportTests`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Telemetry/FrameworkActivitySourceExportTests.cs`) holds the list equal to the activity sources Common actually creates, and holds
  `OutboxPollFilterProcessor`'s source and operation names to it, so a new source cannot ship
  unexported.

- **Outbox poll spans are filtered out of export.** `OutboxPollFilterProcessor`
  (`Source/Hosting/MMCA.Common.Aspire/Telemetry/OutboxPollFilterProcessor.cs`), registered before
  the exporters (`Extensions.Telemetry.cs`), clears the `Recorded` flag on the recurring `OutboxPoll` span
  and its children (`OutboxPollFilterProcessor.cs`), and on the internal-command queue's
  `InternalCommandPoll` span the same way (`OutboxPollFilterProcessor.cs`). Each poll
  query runs inside a span of that name (named at `OutboxProcessor.cs`): `FetchCandidatesAsync`
  (`OutboxProcessor.Fetch.cs`), `FetchUnblockedCandidatesAsync` and the backlog count in `CountPendingAsync`, so
  steady-state polling does not flood Application Insights. Real
  outbox work is untouched: each per-message `OutboxProcess` span is started by `StartOutboxActivity`
  (called once per dispatched message at `OutboxProcessor.Dispatch.cs`, declared at
  `OutboxProcessor.Dispatch.cs`; a message a lease renewal found re-claimed (lost) is skipped before that call, `OutboxProcessor.Dispatch.cs`) under an
  explicit parent context restored from the message's stored trace id, span id and trace flags and
  marked remote (`OutboxProcessor.Dispatch.cs`), so it is never a child of the poll span and a
  parent-based sampler follows the producer's sampling decision. That sampler is the one a host
  without the Azure Monitor exporter runs (see the sampling bullet above). A
  message that stored no trace or span id gets no `OutboxProcess` span at all
  (`OutboxProcessor.Dispatch.cs`).

- **SignalR access tokens are redacted from trace URLs.** `AccessTokenQueryRedactionProcessor`,
  registered after the poll filter and ahead of the exporters (`Extensions.Telemetry.cs`), always
  on, rewrites the `?access_token=` query value a SignalR WebSocket client sends out of the URL tags
  the ASP.NET Core and `HttpClient` instrumentation record (reason at `Extensions.Telemetry.cs`);
  the hub's query-string authentication is unaffected. The probe filter processor follows it when
  its knob is on (`Extensions.Telemetry.cs`).

- **OTLP built in, vendor exporters by adapter.** `AddOpenTelemetryExporters` (`Extensions.Telemetry.cs`)
  enables OTLP when `OTEL_EXPORTER_OTLP_ENDPOINT` is present (the Aspire dashboard sets it), and OTLP is the
  only exporter the framework wires. A vendor backend is one adapter call made after `AddServiceDefaults()`,
  and each adapter refuses to run before it, because the poll-span and probe filter processors must sit ahead
  of the vendor exporter (the core leaves its `ServiceDefaultsTelemetry` marker at `Extensions.Telemetry.cs`).
  Three adapters exist. Azure Monitor is `AddAzureMonitorExporter()`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs`, one
  `UseAzureMonitor()` call, see the sampling bullet above), in the `MMCA.Common.Azure.Startup` package that
  `MMCA.Common.Azure` references (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/MMCA.Common.Azure.csproj`),
  for a host whose cloud deployment sets `APPLICATIONINSIGHTS_CONNECTION_STRING`. AWS is
  `AddAwsTelemetryExporter()` (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsTelemetryExporterExtensions.cs`,
  order check), gated on `AwsTelemetry:Region` (a no-op when blank), which sends traces to X-Ray and, only
  when a log group and stream are both set, logs to CloudWatch Logs, and no metrics; the Revision (2026-11-12)
  at the end records it. Google Cloud is `AddGoogleCloudTelemetryExporter()`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleCloudTelemetryExporterExtensions.cs`, order check), gated
  on `GoogleCloudTelemetry:ProjectId` (a no-op when blank) with an optional `GoogleCloudTelemetry:Endpoint`
  that defaults to `https://telemetry.googleapis.com/` (validated by `ResolveEndpoint`). It exports traces and
  logs only, each through its own batch processor over OTLP http/protobuf to `v1/traces` and `v1/logs`.
  Each request carries an Application Default Credentials bearer token and the
  `x-goog-user-project` quota-project header
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Telemetry/GoogleCloudTelemetryAuthHandler.cs`). The token is
  held by a hosted service that fetches the first one while the host starts and refreshes it every minute,
  retrying a failure after 30 seconds
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Telemetry/GoogleCloudTelemetryAccessToken.cs`, first fetch in
  `StartAsync`; registered at `GoogleCloudTelemetryExporterExtensions.cs`), because the OTLP HTTP exporter
  sends through the synchronous `HttpClient.Send` while Google credentials hand out tokens asynchronously only
  (`GoogleCloudTelemetryAccessToken.cs`). The host start waits for that first token at most
  `StartupFetchTimeout`, 10 seconds, and then carries on while the fetch finishes in the background, so an
  unresponsive metadata server or token endpoint cannot hold the host's start. Until a token arrives the
  handler refuses each export locally rather than send it unauthenticated
  (`GoogleCloudTelemetryAuthHandler.cs`). The exporter options clear their headers, so an
  `OTEL_EXPORTER_OTLP_HEADERS` value meant for the vendor-neutral exporter never reaches Google
  (`GoogleCloudTelemetryExporterExtensions.cs`, reason). The call stamps `gcp.project_id` on the shared
  OpenTelemetry resource, which every exporter on the host then also carries. Metrics are not exported by this
  call: the Telemetry API takes at most 200 data points per metric request and OpenTelemetry .NET has no
  supported way to split one `Metric` across requests, so a Google host ships metrics by pointing
  `OTEL_EXPORTER_OTLP_ENDPOINT` at the Google-built OpenTelemetry Collector, its batch processor configured to
  cap each request at 200 points. Any of these can be active at once, so local development ships to the Aspire
  dashboard and a deployed host ships to its cloud backend with one adapter call (corrected in place
  2026-10-24 and extended 2026-10-25; see the Revisions (2026-10-24) and (2026-10-25) at the end).

## Rationale
- **Instrument only where auto-instrumentation is blind.** The CQRS RED histograms and the outbox
  dead-letter counter cover the two framework-owned hot paths, and the other meters in
  `FrameworkMeterNames` cover framework mechanisms that auto-instrumentation cannot see either
  (idempotency, the scheduler, the broker, internal commands, sign-in and the rest). HTTP and runtime
  signals need no custom code. Both production deployments drop the ASP.NET Core, `HttpClient` and
  `System.Runtime` meter families, so there HTTP detail comes from sampled traces. The Azure Monitor
  distro's own standard metrics and performance counters are separate, on by default in the distro,
  and no knob here touches them.
- **RED at the decorator, not in every handler.** The CQRS pipeline already wraps every handler in a
  logging decorator (ADR-014), so recording duration and outcome there makes metrics a byproduct of a
  pipeline layer that exists, with no per-handler discipline (the invariant-over-discipline posture, ADR-015).
- **A single correlation id with a W3C fallback.** Whether or not a client supplies
  `X-Correlation-ID`, one id stitches the logs of a request together and matches the trace, which is
  what an operator needs first when a distributed call goes wrong.
- **Each cost knob fails in a deliberate direction.** These are the levers a FinOps owner reaches for
  ([common-COST.md](../guides/common-COST.md)). The ASP.NET Core, `HttpClient` and runtime metric
  toggles fail toward keeping data: a family drops only on an explicit boolean `true`, so a typo keeps
  it on. Streams judged to be noise fail toward dropping: outbox and internal-command poll spans are
  always dropped, probe spans are dropped unless `Telemetry:FilterProbeTelemetry` is an explicit
  `false`, and Polly's two duration histograms are dropped unless
  `Telemetry:EnablePollyDurationMetrics` is an explicit `true`. An absent or invalid sample ratio keeps
  every root trace on a host without the Azure Monitor exporter, and leaves the distro's rate-limited
  default in force on a host with it.
- **`ParentBased` keeps distributed traces coherent.** An extracted-service deployment (ADR-008) needs
  a sampled-in request to stay sampled end to end; a per-hop random sampler would shred cross-service
  traces. This is the sampler of a host without the Azure Monitor exporter. With that exporter the
  distro's sampler replaces it, and the framework's tests cover only its share of root traces, so this
  record makes no claim about how that sampler treats a parent's decision.

## Trade-offs
- **Custom instrumentation carries a maintenance cost.** The Aspire package has no reference to
  Application or Infrastructure by design, so the meter and activity-source names are duplicated as
  literals (the fourteen meter subscriptions, thirteen `MMCA.Common.*` in `FrameworkMeterNames` at
  `Extensions.Telemetry.cs` plus Polly at `Extensions.Telemetry.cs`, the trace sources
  in `FrameworkActivitySourceNames` at `Extensions.Telemetry.cs`, and the sync notes at `CqrsMetrics.cs`, `OutboxMetrics.cs`, `ConcurrencyConflictMetrics.cs`, `AuthenticationServiceBase.cs` (on `AuthSignInMetrics`) and `OutboxPollFilterProcessor.cs`). For the thirteen `MMCA.Common.*` meter names, the trace
  sources and the poll filter's constants (`OutboxPollFilterProcessor.cs`), a rename on
  one side does not silently stop export: `FrameworkMeterExportTests` and
  `FrameworkActivitySourceExportTests` hold them equal to what Common creates, so the drift fails a
  test. The Polly literal has no such check: its test creates its own meter from the constant
  (`MMCA.Common/Tests/Hosting/MMCA.Common.Aspire.Tests/Telemetry/PollyResilienceMetricsTests.cs`),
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
  message; where the `ParentBased` sampler is in force, dropping the originating trace also drops the
  linked span.
- **Exporters are opt-in per host, and a lost sample ratio costs something different on each.** There
  are four exporter gates: `OTEL_EXPORTER_OTLP_ENDPOINT`, `APPLICATIONINSIGHTS_CONNECTION_STRING`,
  `GoogleCloudTelemetry:ProjectId` and `AwsTelemetry:Region`. A host that sets none of them emits to
  nothing, without an error; a vendor gate set without its adapter call fails startup
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`). A missing
  or misconfigured ratio keeps every root trace, a cost surprise, on a host without the Azure Monitor
  exporter. On a host with it the distro's rate-limited default applies, so traces above the limit are
  dropped and a data gap is possible.

## Revision (2026-08-18)
Two meters and one hop.

**Two new failure counters, each on its own meter.** `cache.eviction.failed`, tagged `cache_tag`, on
`MMCA.Common.OutputCache`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheMetrics.cs`, instrument) counts a cross-service output-cache eviction that failed for one tag
([ADR-026](026-caching-strategy.md)'s Revision (2026-08-18)); and `besteffort.dispatch.failed`, tagged
`operation`, on `MMCA.Common.BestEffort`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Services/BestEffort.cs`, instrument)
counts a swallowed fire-and-forget side effect, the helper's whole purpose being that the caller does
not see the failure. Both are subscribed in the Aspire defaults
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`).

**The meter inventory in the Decision above is wrong and has been for a while.** This record names two
meters, and [ADR-087](087-broker-poison-message-handling.md) called `MMCA.Common.Broker` "a third",
which was already an undercount. The authoritative list is the subscription block itself
(`Extensions.cs`-`Extensions.cs`), which carried **seven** at that point:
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
`ConfigureOpenTelemetry` (`Extensions.cs`); what a host actually WRITES its application log lines
through was undocumented.

**Serilog is registered as ONE additional provider, never through `UseSerilog()`.** `AddCommonSerilog`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Logging/SerilogHostExtensions.cs`) builds the
framework's logger configuration, publishes it as the global `Log.Logger`
(`SerilogHostExtensions.cs`), and adds it to the host's existing factory with
`builder.Logging.AddSerilog(Log.Logger, dispose: true)`. The alternative is a silent-failure
trap no code reading surfaces, which is why the rationale lives on the type itself:
`UseSerilog()` replaces the whole `ILoggerFactory` and with it every other provider, including the
OpenTelemetry to Azure Monitor provider `AddServiceDefaults` wires (`Extensions.cs`). A host that calls it publishes no application log line to Application Insights at
all, while its metrics, traces and health endpoints stay green, so the gap reads as a quiet service
rather than as a misconfiguration. Ordering carries the same weight in the other direction: the helper
runs BEFORE `AddServiceDefaults()` in every host that uses it (for example
`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`), so the OpenTelemetry
provider joins the factory Serilog is already in. One fitness test pins the invariant: the built
container must contain exactly one `SerilogLoggerProvider`
(`MMCA.Common/Tests/Hosting/MMCA.Common.Aspire.Tests/Logging/SerilogHostExtensionsTests.cs`).

**Level policy and sinks.** The minimum level is `Debug` in Development and `Information` everywhere
else (`ResolveMinimumLevel`, `SerilogHostExtensions.cs`, applied), with
`Microsoft.EntityFrameworkCore` and `Microsoft.AspNetCore` held at `Warning` and a
console sink always. The rolling daily file sink is environment-conditional: added everywhere
except Production (`ShouldWriteFileSink`, applied), because a production
container writes it to ephemeral disk nothing reads while stdout and the OpenTelemetry provider already
carry the same events, whereas outside Production (local runs and the CI E2E stack) that file is what a
failure gets diagnosed from. A host needing one extra sink or enricher passes the optional `configure`
hook instead of forking the helper.

**A bootstrap logger for the pre-DI window.** Module discovery runs before the DI container exists, so
there is no `ILogger<T>` to resolve yet. `CreateBootstrapLoggerFactory()` returns a
factory writing to the same global `Log.Logger`, which each host disposes once startup wiring is done
(`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`).

**Adoption is asymmetric, but there is only one shape of it.** Nine hosts call `AddCommonSerilog`,
each in its own `Program.cs` and each ahead of its `AddServiceDefaults()` call: the seven ADC/Store
service hosts, ADC Conference, Engagement, Identity, Notification, and
Store Catalog, Identity, Sales, plus both Blazor UI hosts,
`MMCA.ADC.UI.Web` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, `AddServiceDefaults`) and `MMCA.Store.UI.Web` (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`, `AddServiceDefaults`). Each of the seven service hosts pairs it with
`CreateBootstrapLoggerFactory()` in the same file (ADC; Store); the two UI hosts do not, because they discover no modules and so have no pre-DI
window to cover. The asymmetry that remains is the two Gateways, the only hosts with no Serilog at all:
neither references it in its `Program.cs`, and both take the plain OpenTelemetry logging
`AddServiceDefaults` gives them (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs`, `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`).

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
(`Extensions.cs`) is read by `IsProbeTelemetryFilterEnabled`
(`Extensions.cs`-`Extensions.cs`) at `Extensions.cs`. It inverts the fail-safe direction
of the other knobs on purpose: absent, blank or unparseable all mean "filter", and only an explicit
boolean `false` turns filtering off, for a host debugging its own probes. What a probe path is comes
from one place, `HealthEndpointPaths.IsProbePath`
(`Source/Hosting/MMCA.Common.Aspire/HealthEndpointPaths.cs`): `/alive`, `/health`, and
anything below `/health/`, case-insensitively.

**Two instrumentation predicates plus one processor, because probe spans arrive by three routes.** With the
knob on, the tracing setup attaches both filters to the default-named instrumentation options
(`Extensions.cs`; the unfiltered branch there is plain `AddAspNetCoreInstrumentation` and
`AddHttpClientInstrumentation`). `ProbeTelemetryFilter.ShouldCollectRequest`
(`Source/Hosting/MMCA.Common.Aspire/Telemetry/ProbeTelemetryFilter.cs`) refuses the inbound probe request span
and stamps an `mmca.probe` marker tag on it (`ProbeTelemetryFilter.cs`), because a refused request never gets
its `url.path` written and its descendants would otherwise have no way to recognize their own ancestor.
`ProbeTelemetryFilter.ShouldCollectOutgoing` refuses outbound probe calls that are not descendants of any
inbound request, the gateway's `DownstreamServiceHealthCheck` calls and YARP's active checks, both driven by
background timers. The descendants are handled by `ProbeTelemetryFilterProcessor`
(`Source/Hosting/MMCA.Common.Aspire/Telemetry/ProbeTelemetryFilterProcessor.cs`), registered only when the
knob is on and, like the outbox poll filter, before the exporters (`Extensions.cs`): it walks the in-process
parent chain (`ProbeTelemetryFilterProcessor.cs`), matches the marker or a server span whose path, route or
display name is a probe, and clears `Recorded` plus `IsAllDataRequested` at both `OnStart` and `OnEnd`, since
a client span carries no identifying tag yet when it starts. Unlike the two metrics knobs, these filters need
no view: configuring the default-named options also covers the instrumentation the Azure Monitor distro adds.

Metrics are deliberately untouched (`Extensions.cs`-`Extensions.cs`):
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
   (`MMCA.ADC/infra/foundation.bicep`, applied; `MMCA.Store/infra/foundation.bicep`)
   stops ingestion for every table until the next UTC midnight when it is hit, which silently blinds
   every log-based alert rule in the deployment. Both templates now carry a scheduled query rule that
   fires on the ingestion status event: ADC at `MMCA.ADC/infra/main.bicep`,
   Store at `MMCA.Store/infra/main.bicep` (matching both `ApproachingQuota` and `OverQuota` so the warning arrives before the outage). This is a detection outage, not a cost
   event, which is why it is alerted rather than left to the cost report.
2. **Control-plane and data-plane access is logged** (SEC-ADC-46 / SEC-Store-21). ADC deploys SQL
   auditing to the workspace (`MMCA.ADC/infra/main.bicep`, with the master-database diagnostic
   setting that carries the audit category) and diagnostic settings on Service Bus, the avatar and key-ring storage account and Key Vault. Store
   deploys the same pair (`MMCA.Store/infra/main.bicep` and rationale) plus
   diagnostics on the key-ring blob account and Key Vault, and Defender for SQL
   threat protection behind a parameter.
3. **Store alerts on an authentication signal** (SEC-Store-54 / SEC-ADC-51). The failed-request and
   failed-dependency SLO rules deliberately exclude 401 and 499
   (`MMCA.Store/infra/main.bicep`), which meant a credential-stuffing run produced
   nothing but filtered-out rows. A dedicated rule now watches sustained 401s on the `/Auth` route,
   with the reasoning for keeping the two separate written above it.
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
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandMetrics.cs`)
owns the meter `MMCA.Common.InternalCommands` and five instruments: processed, failed and
dead-letter counters plus a duration and a schedule-lag histogram, the same RED-plus-dead-letter shape the outbox and CQRS paths already publish
([ADR-114](114-internal-commands-durable-job-queue.md)). The Aspire defaults subscribe it as the
eighth entry in the meter chain (`Extensions.cs`) and add its activity source beside the outbox
one (`Extensions.cs`). The authoritative list stays the block itself
(`Extensions.cs`-`Extensions.cs`), which now carries **eight**: the seven the Revision
(2026-08-18) names plus `MMCA.Common.InternalCommands`.

**The queue's poll loop is filtered like the outbox one.** `OutboxPollFilterProcessor` clears
`Recorded` on an `InternalCommandPoll` span from the internal-command activity source with the same
pass it applies to `OutboxPoll` (`OutboxPollFilterProcessor.cs`), so a second always-on
poller does not restore the ingestion cost the outbox filter removes. The cost is the same one the
Trade-offs already accept: whether that poller is alive and looping is a metrics question, not a
trace one.

**One meter is defined and not subscribed here.** `MMCA.Common.AI`
(`MMCA.Common/Source/Core/MMCA.Common.AI/Observability/AiUsageMeter.cs`) carries the token-usage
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
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleCloudTelemetryExporterExtensions.cs`), and
  the rejection lands at export time, after the host has started. The
  Google-built Collector can be configured to cap each request at 200 points (`send_batch_max_size: 200`), so metrics take that path and the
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
verification counter these defaults export), and [common-COST.md](../guides/common-COST.md) (the FinOps companion
that records span-filtering and sampling as cost levers).

## Amended (2026-09-11): the Polly meter
A ninth meter, one cost knob, and one log level.

**Polly's meter is subscribed.** `AddServiceDefaults` puts the standard resilience handler on every
`HttpClient` and every gRPC typed client
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`, [ADR-009](009-resilience-and-recovery-objectives.md)), so Polly is the component that decides whether
an inter-service call is retried, timed out, or refused by an open circuit. None of that left the
process: the subscription block carried the eight `MMCA.Common.*` meters and never the one named
`Polly`, so a backend brownout looked, from a dashboard, exactly like latency.
`metrics.AddMeter(PollyMeterName)` (`Extensions.cs`, the literal) makes it the ninth.

**`resilience.polly.strategy.events` is always exported** (`Extensions.cs`). It is a counter tagged
with the pipeline name, the strategy name, the event name (`OnRetry`, `OnCircuitOpened`,
`OnCircuitClosed`, `OnTimeout`), the event severity and the exception type, and it is the only
production signal that a client is retrying or that a circuit opened. It is low volume and low
cardinality, so it sits behind no knob.

**The two duration histograms are dropped unless a host asks for them.**
`resilience.polly.strategy.attempt.duration` (`Extensions.cs`) and `resilience.polly.pipeline.duration` are
removed by a metrics `View` unless `Telemetry:EnablePollyDurationMetrics` parses as boolean `true` (the key is
read through `IsInstrumentationEnabled`). They are per-bucket streams on a pipeline that runs on every
outbound call and they re-measure what `http.client.request.duration` already reports, so they stay off until
someone is actually debugging a retry storm (rubric section 31). This knob is the mirror image of
`Telemetry:DisableHttpClientMetrics`: it is off by default and must be turned on, and anything other than a
parseable `true` leaves the histograms dropped.

**Where the block lives now.** The metrics configuration moved out of the `WithMetrics` lambda into a
dedicated `ConfigureMetrics` method (`Extensions.cs`, called). The `MMCA.Common.*` meter
chain is at `Extensions.cs`, the Polly subscription, and the trace sources. The earlier entries in this record cite the pre-move lines; the Trade-offs bullet above
is corrected to the current ones. The authoritative list is still the block itself, and it now carries
**nine**.

**The CQRS decorators log a thrown exception once.** `LoggingCommandDecorator` and
`LoggingQueryDecorator` still record the duration of a failed execution and still tag it
`outcome=exception`
(`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingCommandDecorator.cs`, `MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingQueryDecorator.cs`),
so the RED signal this record defines is unchanged in shape and in volume. What changed is the level
and the payload of the decorator's own log line: Warning, without the exception object
(`LoggingCommandDecorator.cs`, `LoggingQueryDecorator.cs`), because the single Error row
with the full stack belongs to the boundary that handles the exception
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/GlobalExceptionHandler.cs`, `MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs`). Both
lines carry the same correlation id, so they still join; an alert built on the decorator's Error level
moves to the boundary's ([ADR-014](014-cqrs-decorator-pipeline.md)).

## Revision (2026-09-19): the AI meter is subscribed
A tenth meter, and a fourth trace source.

**`MMCA.Common.AI` is in the chain now.** The subscription block ends with
`.AddMeter(AiTelemetryName)`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`, the literal), and the
same name is added as a trace source beside the application name, the outbox one and the
internal-command one (`Extensions.cs`). The meter carries the token-usage instruments of the
governed chat-client boundary ([ADR-120](120-governed-chat-client-boundary.md)): two token counters
and a call-duration histogram, created by `AiUsageMeter` from an `IMeterFactory`
(`MMCA.Common/Source/Core/MMCA.Common.AI/Observability/AiUsageMeter.cs`) on the
meter name it declares at `AiUsageMeter.cs`. A host that takes the AI package therefore exports
token spend and call duration through `AddServiceDefaults` with no per-host subscription, which is
what the Revision (2026-09-11) said it had to do for itself. That entry and the Related line that
restated it are superseded.

**The count is ten.** Reading the block itself, which stays the authoritative list: nine
`MMCA.Common.*` meters (`Outbox`, `Cqrs`, `Idempotency`, `Scheduler`, `Broker`, `OutputCache`, `BestEffort`, `InternalCommands`, `AI`, at `Extensions.cs`) plus `Polly`
(`Extensions.cs`). The **nine** in the Amended (2026-09-11) section counted eight
`MMCA.Common.*` names plus `Polly` and is superseded by this one.

**Subscribing a package this assembly cannot reference is still deliberate, and still free.** The
Aspire package has no project reference to `MMCA.Common.AI`, which is what keeps the optional
language-model dependency out of every host that never adopts it, so the name is a literal here and
the subscription is inert in a host that never takes the package (`Extensions.cs`). The
cost is the one this record's Trade-offs already name, now spread over ten meter literals rather
than nine: a rename on the publishing side stops export silently until the literal follows.

## Revision (2026-10-01)
A third metrics cost knob, and the citations follow the telemetry code into its own file.

**ASP.NET Core metrics are no longer unconditional.** `ConfigureMetrics` now starts by calling
`ConfigureAspNetCoreMetrics` (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`, which
reads `Telemetry:DisableAspNetCoreMetrics` through the same `IsInstrumentationDisabled` helper as the other
two metrics knobs. When it parses as `true`, a `View` drops every meter named under the
`Microsoft.AspNetCore.` prefix; otherwise `AddAspNetCoreInstrumentation` runs. The reason is recorded on the
method: that family was 73% of both production workspaces' ingestion over 2026-09-22..28, mostly gauges
re-emitted on idle replicas, and no alert reads it, because request latency and failure alerts run off the
request traces. Both deployments turn it on (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). The
Decision's cost-knob bullet now names three families, and two statements in the Amended (2026-09-03) section
are superseded on that point: the probe knob itself still leaves metrics alone (`Extensions.Telemetry.cs`),
but with this knob on, `http.server.request.duration` and the Kestrel and routing instruments are dropped in
production, so probe traffic is not on production dashboards; and there are three metrics toggles, not two,
all failing toward keeping data.

**Two smaller behavior details the Decision now records.** The outbox dead-letters an unresolvable
event type at once only when the row has been attempted before: on the row's first attempt
(`RetryCount` 0) it is retried as transient
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`)
unless `MaxRetries` is 1 or less, and a second `OutboxPoll` span wraps the backlog count in
`CountPendingAsync` (`OutboxProcessor.cs`). `CorrelationIdMiddleware` treats a blank header
as absent and cuts a supplied id to 64 characters
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/CorrelationIdMiddleware.cs`).

**Citations refreshed.** The OpenTelemetry configuration, exporters, knob helpers and meter chain now
live in `Extensions.Telemetry.cs`, so every Decision and Trade-offs citation into it is rebased, as are
the CQRS decorator, outbox processor and correlation middleware citations. The dated amendment and
revision sections keep the anchors they were written against.

## Revision (2026-10-06)
Four statements in earlier sections no longer match the code.

- **The correlation id has a printable-ASCII filter.** After the 64-character cut, `Sanitize`
  discards any supplied id holding a character outside `' '`..`'~'`, so the middleware falls back to
  the trace id and then `TraceIdentifier`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/CorrelationIdMiddleware.cs`, the
  filter), because Kestrel refuses to echo such a value in a response header. The Gateway's
  `GatewayCorrelationMiddleware` applies the same cut and filter
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayCorrelationMiddleware.cs`). The
  Decision bullet now says so.
- **Store's auth alert counts 401 or 429, not only 401.** The Revision (2026-09-07) item 3 describes a
  rule on sustained 401s; `authFailureSpikeAlert` (`MMCA.Store/infra/main.bicep`) queries
  `ResultCode in ("401", "429")` on the `/Auth` path, because ADR-029 account lockout and the
  gateway's auth-tight limiter answer 429, so the rule also sees lockout storms.
- **The bootstrap logger factory is not disposed once startup wiring is done.** Every service host
  declares it as a top-level `using var` (for example
  `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`), so it is disposed only when
  the program ends, after `await app.RunAsync()`. The Amended (2026-08-31) wording is
  superseded on that point.
- **`GlobalExceptionHandler` writes its Error row only on its 500 path.** The Amended (2026-09-11)
  section says the single Error row with the stack belongs to the handling boundary;
  `GlobalExceptionHandler` logs it at
  `MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/GlobalExceptionHandler.cs` before
  answering 500, while a cross-tenant write and a `BadHttpRequestException`
  are logged at Warning. `DbUpdateExceptionHandler` still writes an Error row with the stack
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs`) and
  answers 409 Conflict.
- **Current locations for facts the dated sections still carry.** Serilog adoption (nine hosts, each calling
  `AddCommonSerilog` before `AddServiceDefaults`, the Gateways without Serilog) is unchanged; the calls are
  now in the `Program.cs` of ADC Conference, Engagement, Identity and Notification, `MMCA.ADC.UI.Web`, Store
  Catalog, Identity and Sales, and `MMCA.Store.UI.Web`, with bootstrap factories at ADC and Store; the ADC
  Gateway's `AddServiceDefaults` is at `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs`. The telemetry code
  the Amended (2026-09-03) and (2026-09-11) sections cite in `Extensions.cs` now lives in
  `Extensions.Telemetry.cs`: `FilterProbeTelemetryConfigKey`, `IsProbeTelemetryFilterEnabled`, the
  `ProbeTelemetryFilterProcessor` registration, `ConfigureMetrics`, the `MMCA.Common.*` meter chain, the Polly
  subscription and the trace sources. The Revision (2026-09-07) resources: ADC `logIngestionCapAlert` in
  `MMCA.ADC/infra/main.bicep` (and its query), `sqlServerAuditing`, `sqlAuditDiagnostics`,
  `serviceBusDiagnostics`, `avatarBlobDiagnostics`, `keyVaultDiagnostics`; Store `logIngestionQuotaAlert` in
  `MMCA.Store/infra/main.bicep` (and its query), `sqlAuditDiagnostics`, `sqlAuditingSettings`,
  `sqlThreatProtection`, `dataProtectionBlobDiagnostics`, `keyVaultDiagnostics`, the SLO 401/499 exclusions.
- Every anchor in the Status, Decision, Rationale, Trade-offs and Related sections was re-verified
  against current source; the outbox, correlation-middleware and ADC bicep anchors in the Decision were
  rebased.

## Revision (2026-10-07)
Re-verified against current source. The telemetry baseline, the CQRS and outbox instruments, the correlation
middleware, the metrics knobs, sampling, poll-span filtering and the exporters behave as the Decision
describes. What moved is one cost statement and one outbox detail.

1. **Sampled traces are not the largest measured ingestion line.** The Context said full-fidelity
   tracing is the single largest observability line item, which still matches the deployments'
   own comments on unsampled export (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`); the rejected per-command span alternative went further
   and called sampled trace ingestion the largest cost line. Both deployments have sampled at 25%
   since before any recorded measurement (`MMCA.ADC/infra/main.bicep`), and every recorded
   window puts metrics on top: `http.client.*` plus runtime about 65% of AppMetrics over
   2026-08-03..09 (`MMCA.ADC/infra/main.bicep`), AppMetrics about 63% of workspace
   ingestion in ADC and 67% in Store over 2026-08-01..22 after those two groups were dropped
   (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), and the ASP.NET Core
   meter family alone 73% over 2026-09-22..28 (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), the figure the Revision (2026-10-01) records. The Context
   now separates the two claims and the alternative names sampled traces. The framework comment at
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs` still calls
   trace ingestion the largest observability line item without qualifying it as unsampled. No more
   recent ingestion breakdown is recorded in source, so which line is largest after the ASP.NET
   Core family was dropped is not stated here.
2. **Not every outbox message gets an `OutboxProcess` span.** `StartOutboxActivity` returns null when
   the message stored no trace or span id
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`),
   so such a message is processed with no span. The Decision bullet now says so.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The telemetry baseline, the CQRS and outbox instruments, the three metrics
knobs, sampling, poll-span filtering, the exporters, the ten meter subscriptions and the nine
`AddCommonSerilog` hosts behave as the Decision and the dated sections describe. One outbox detail is
narrowed.

1. **`StartOutboxActivity` runs once per dispatched message, not once per fetched message.** The
   dispatch loop renews the lease when due and skips a message a renewal found re-claimed (lost) before it reaches
   `StartOutboxActivity`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`, the call), so such a message gets no `OutboxProcess` span in that pass. The Decision
   bullet now says so.
2. **The framework sampling comment now agrees with the Context.**
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs` calls trace
   ingestion the largest observability line item "when unsampled" and notes that once sampled,
   metrics can outweigh traces, so the residual the Revision (2026-10-07) item 1 flags is closed.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-24)
[ADR-134](134-cloud-neutral-core-vendor-adapters.md) moves every Azure dependency out of the core
packages. For this record that changes one thing, the exporter: `AddServiceDefaults()` no longer wires
Azure Monitor when `APPLICATIONINSIGHTS_CONNECTION_STRING` is set (`MMCA.Common/CHANGELOG.md`).
Instrumentation, meters, sampling and the cost knobs are unchanged.

1. **OTLP is the only built-in exporter.** `AddOpenTelemetryExporters`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`) reads
   `OTEL_EXPORTER_OTLP_ENDPOINT` and calls `UseOtlpExporter()`, nothing else.
2. **Azure Monitor is an adapter call.** `AddAzureMonitorExporter()`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureMonitorExporterExtensions.cs`) calls
   `UseAzureMonitor()`. It throws when called before `AddServiceDefaults()`,
   because the outbox and probe filter processors must be registered ahead of the exporter
   (`Extensions.Telemetry.cs`).
3. **A missing call fails startup.** A host that receives `APPLICATIONINSIGHTS_CONNECTION_STRING`
   without the call fails `ValidateOnStart`, naming it
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`; the call's marker at `AzureMonitorExporterExtensions.cs`).
4. **Corrected in place:** the Decision bullet "Dual exporters, either or both", which placed
   `UseAzureMonitor` inside `AddServiceDefaults` at `Extensions.Telemetry.cs` with the connection-string read.

## Revision (2026-10-25)
MMCA.Common v1.257.0 adds the Google Cloud adapter, and with it a second vendor exporter
(`MMCA.Common/CHANGELOG.md`). Instrumentation, meters, sampling, the cost knobs and the
built-in OTLP exporter are unchanged.

1. **`AddGoogleCloudTelemetryExporter()` ships traces and logs to Google Cloud.** It is gated on
   `GoogleCloudTelemetry:ProjectId` with an optional `Endpoint`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleCloudTelemetryExporterExtensions.cs`), sends OTLP http/protobuf to `telemetry.googleapis.com` with an Application
   Default Credentials bearer token and the `x-goog-user-project` header
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Telemetry/GoogleCloudTelemetryAuthHandler.cs`; the credential at
   `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Telemetry/ApplicationDefaultTelemetryTokenSource.cs`),
   and holds the token in a hosted service that refreshes it every minute
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Telemetry/GoogleCloudTelemetryAccessToken.cs`). It
   must follow `AddServiceDefaults()` and throws otherwise (`GoogleCloudTelemetryExporterExtensions.cs`),
   the same rule as the Azure Monitor adapter, and it clears the exporter headers so the vendor-neutral
   exporter's `OTEL_EXPORTER_OTLP_HEADERS` never reach Google. The Decision's exporter bullet
   now records both adapters.
2. **Metrics go through the Google-built Collector.** The Telemetry API caps a metric request at 200
   data points and OpenTelemetry .NET has no supported way to split one `Metric`, so the adapter exports
   no metrics (`GoogleCloudTelemetryExporterExtensions.cs`). The direct path is recorded under
   Alternatives rejected with its revisit condition.
3. **`gcp.project_id` is set on the shared resource**, so every exporter on a Google
   host, the vendor-neutral one included, carries the project id Google maps the data to.
4. **A lost call fails startup.** `GoogleCloudTelemetry:ProjectId` set without the call fails
   `ValidateOnStart`, naming it
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`; the call's marker at `GoogleCloudTelemetryExporterExtensions.cs`).

Two costs come with it. **A Google host has two export paths to keep healthy**: the adapter for traces
and logs, and a Collector sidecar for metrics, configured outside this framework. And **a host without
credentials still starts and exports nothing** until a token refresh succeeds; the failure is a Warning
log line (`GoogleCloudTelemetryAccessToken.cs`) and refused exports
(`GoogleCloudTelemetryAuthHandler.cs`), not a startup failure.

## Revision (2026-10-26)
Re-verified against current source. The telemetry baseline, the CQRS and outbox instruments, the three metrics
knobs and their drop views, sampling, poll-span filtering and the exporters behave as the Decision describes.
What moved is the meter count (one new framework meter).

1. **The meter chain carries eleven subscriptions: ten `MMCA.Common.*` plus `Polly`.** The new one
   is `MMCA.Common.Persistence`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`, the chain, Polly), owned by `ConcurrencyConflictMetrics`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Concurrency/ConcurrencyConflictMetrics.cs`)
   with one counter, `persistence.concurrency.conflict`, tagged by entity type. It counts
   a save rejected by an optimistic-concurrency check and answered as a conflict, recorded once per
   conflict at the 409 path in `DbUpdateExceptionHandler`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs`) or
   at the 412 path under an explicit `If-Match`. Like the other framework meters its name is
   duplicated as a literal in the Aspire package, so the Trade-offs maintenance cost now spans eleven
   literals. The Trade-offs bullet is corrected in place, and its sync-note list now includes the
   new meter's note (`ConcurrencyConflictMetrics.cs`). The meter shipped on 2026-10-24 (in
   MMCA.Common v1.254.0), so the "meters ... are unchanged" lines of the Revisions (2026-10-24) and
   (2026-10-25) were already inaccurate on their own dates; they, and the "ten" in the Status entry
   of 2026-09-19, are left as written and superseded by this item.
2. The code references in this ADR were re-checked against the source.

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
   (`MMCA.ADC/infra/main.bicep`, threshold 50 per 15 minutes, severity 2) counts 401 or 429 on the `/Auth` route, matching Store's rule
   (`MMCA.Store/infra/main.bicep`). Both apps also carry a `forbiddenBurstAlert`
   (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`)
   that counts 403 responses with no route predicate, threshold 20 per 15 minutes at severity 3: an investigate signal for a replayed token or a
   permission regression, not a page. The Revision (2026-09-07) statement that Store alerts on a
   security signal stays as written; this item adds the ADC rules and the 403 rule it did not record.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-12)
One exporter moves package, one exporter is new, and one meter gains a family of instruments. The
instrumentation, sampling, cost knobs, poll-span filtering and built-in OTLP exporter the Decision
describes are unchanged.

1. **The Azure Monitor exporter moved package, not name.** `AddAzureMonitorExporter()` now lives in
   `MMCA.Common.Azure.Startup`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs`; the order check,
   the tripwire marker and `UseAzureMonitor` are there), a package whose only project reference is
   MMCA.Common.Aspire
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/MMCA.Common.Azure.Startup.csproj`).
   `MMCA.Common.Azure` references it (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/MMCA.Common.Azure.csproj`)
   and forwards the type (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/TypeForwards.cs`), and the namespace
   stays `MMCA.Common.Azure` (`AzureMonitorExporterExtensions.cs`), so the call a host writes is unchanged.
   [ADR-134](134-cloud-neutral-core-vendor-adapters.md) records the package split. The Decision's exporter
   bullet is corrected in place.
2. **A third vendor exporter, `AddAwsTelemetryExporter()`.** It is the AWS twin of the Azure and Google
   calls (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsTelemetryExporterExtensions.cs`) and
   follows the same rule: it runs after `AddServiceDefaults()` and throws otherwise. Gated on `AwsTelemetry:Region` (a no-op when blank), it exports
   traces to X-Ray through its own batch processor and logs to CloudWatch Logs only when
   `AwsTelemetry:LogGroup` and `AwsTelemetry:LogStream` are both set, over
   OTLP http/protobuf with every request signed by `AwsSigV4ExportHandler`. The exporter
   options clear their headers, so an `OTEL_EXPORTER_OTLP_HEADERS` value meant for the vendor-neutral
   exporter never reaches AWS. The call stamps `cloud.provider` and
   `cloud.region` on the shared resource. Without static keys the default credential
   chain is resolved by a hosted service while the host starts, and a failure there is one Warning, not
   a failed start. **It exports traces and logs only, never metrics**: one
   request is capped at 1,000 data points and the OpenTelemetry .NET SDK has no supported way to split
   one metric's points across requests, so metrics reach AWS through an ADOT collector named by
   `OTEL_EXPORTER_OTLP_ENDPOINT`, the same shape the Google adapter takes. Its tests run
   against the SDK signer and a loopback receiver; it has not been exercised against live X-Ray or
   CloudWatch Logs endpoints. `AwsTelemetry:Region` set without the call fails startup,
   as for the other two adapters ([ADR-134](134-cloud-neutral-core-vendor-adapters.md)).
3. **The internal-command meter carries the webhook delivery lane.** Five instruments on the same
   `MMCA.Common.InternalCommands` meter
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandMetrics.cs`) report the dedicated lane [ADR-142](142-outbound-webhooks-and-delivery-lane.md) runs:

   | Instrument | Kind | Unit | Tags |
   | --- | --- | --- | --- |
   | `internal_commands.lane.short_circuited.count` | counter | commands | `lane` |
   | `internal_commands.lane.released.count` | counter | commands | `lane` |
   | `internal_commands.lane.receiver_cooldowns.count` | counter | receivers | `lane` |
   | `internal_commands.lane.pending.depth` | observable gauge | commands | `lane` |
   | `internal_commands.lane.oldest_due.age` | observable gauge | s | `lane`, `data_source` |

   A short-circuited row is a due row charged a failed attempt without being sent because its receiver
   was cooling down, and a released row is a claimed row returned uncharged because it
   never started before the batch start budget elapsed. Both gauges report what one lane
   instance last observed. Because the meter name is the one the Aspire defaults already subscribe
   (`InternalCommandMetrics.cs`), no new literal is needed to export them. The same type also
   declares two non-lane gauges the Revision (2026-09-11) did not list, `internal_commands.pending.depth` and `internal_commands.oldest_due.age`, tagged `data_source`.

## Revision (2026-11-23)
Re-verified against current source. The telemetry baseline, the CQRS and outbox instruments, the three metrics
knobs and their drop views, sampling, poll-span filtering and the exporters behave as the Decision describes.
What moved is the meter count (one new framework meter), where the hosts make their Serilog call and ADC's
auth-failure alert rule.

1. **The meter chain carries twelve subscriptions: eleven `MMCA.Common.*` plus `Polly`.** The new one
   is `MMCA.Common.Auth`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`, the chain, Polly, its const), owned by `AuthSignInMetrics`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`, meter
   name, meter) with one counter, `mmca.auth.signin`, counted once
   per password sign-in attempt and tagged only by a low-cardinality `outcome`. Its name is duplicated as a literal in the Aspire package like the other framework meters
   (sync note), so the Trade-offs maintenance cost now spans twelve literals; the
   Trade-offs bullet is corrected in place and its sync-note list now includes this one. The
   eleven-subscription count of the Status entry and Revision of 2026-10-26 is left as written and
   superseded by this item.
2. **Hosts reach the Serilog pipeline through a composed host call.** No `Program.cs` in MMCA.ADC or
   MMCA.Store calls `AddCommonSerilog` or `CreateBootstrapLoggerFactory` itself any more. The seven service
   hosts (ADC Conference, Engagement, Identity and Notification; Store Catalog, Identity and Sales) call
   `AddMmcaServiceHost` (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`;
   for example `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`,
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`), which calls `AddCommonSerilog` ahead of
   `AddServiceDefaults` and creates the bootstrap logger factory. The factory rides on the returned host and
   is disposed on `ApplicationStopped` by `UseMmcaServiceHostAsync`
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs`; called at Store
   Catalog `Program.cs` and ADC Conference `Program.cs`). The two Blazor hosts call `AddMmcaBlazorWebHost`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`;
   `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`,
   `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`), which makes the same two calls in the same
   order. The nine hosts, the call order and the policy the Amended (2026-08-31) section records are
   unchanged. Also superseded by this item are the Revision (2026-10-06) statement that every service host
   declares the factory as a top-level `using var` disposed only after `await app.RunAsync()`, and that
   revision's per-host Serilog and bootstrap-factory references. The two Gateways still make no Serilog call
   (`AddServiceDefaults` at `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs` and
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`).
3. **ADC's auth-failure alert no longer matches Store's.** ADC's `authFailureSpikeAlert`
   (`MMCA.ADC/infra/main.bicep`, severity 2) adds the failed password sign-ins from the
   `mmca.auth.signin` counter (outcome `invalid_credentials` or `locked_out`) to half the
   `ItemCount`-weighted sum of the other 401 or 429 responses on the `/Auth` routes, with
   `/Auth/login` excluded, and fires above 25 per 15 minutes. Store's rule still counts 401 or 429 rows on `/Auth` above 50
   (`MMCA.Store/infra/main.bicep`). ADC's `forbiddenBurstAlert` now sums
   `ItemCount` so it is sampling-aware (`MMCA.ADC/infra/main.bicep`), while Store's still counts rows (`MMCA.Store/infra/main.bicep`); both keep threshold 20 at severity 3. The "same auth-failure rule as Store" statement in the Revision (2026-10-28) is left
   as written and superseded by this item.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-03)
MMCA.Common v1.331.0. Instrumentation, meters, the metrics knobs, poll-span filtering and the
exporters are unchanged. Two points are corrected in the Decision.

1. **The sample ratio reaches Azure Monitor.** The distro's own sampler replaces the
   `ParentBasedSampler` that `AddServiceDefaults` sets, so `AddAzureMonitorExporter()` now passes a
   configured `Telemetry:TracesSampleRatio` to it as `SamplingRatio` and clears `TracesPerSecond`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs`),
   reusing the same `TryGetTraceSampleRatio` parser (`Extensions.Telemetry.cs`). A deployment that
   sets `Telemetry__TracesSampleRatio` therefore samples at that fixed percentage; without the key the
   distro's rate-limited default applies.
2. **One exported list of framework trace sources.** `FrameworkActivitySourceNames`
   (`Extensions.Telemetry.cs`, subscribed) and
   `FrameworkActivitySourceExportTests` keep the subscribed sources and the Common-created sources
   equal.

## Revision (2026-12-06)
Re-verified against current source. The decision is unchanged: a shared telemetry baseline, CQRS and outbox
instrumentation, fail-safe cost knobs, poll-span filtering and OTLP with vendor adapters. Six points moved
(items 1 to 6) and are corrected in place in the Decision and Trade-offs.

1. **A fourth CQRS outcome, `cancelled`.** Each logging decorator catches an
   `OperationCanceledException` while the caller's own token reports cancellation and records it as
   `cancelled`, so a client disconnect or host shutdown is not counted as an exception
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingCommandDecorator.cs`; `LoggingQueryDecorator.cs`; the four values documented at `CqrsMetrics.cs`).
2. **More instruments on the two framework meters.** `MMCA.Common.Cqrs` also carries
   `cqrs.query.cache.hit`, `cqrs.query.cache.miss`, `cqrs.authorization.denied.count` and
   `cqrs.timeout.count` (`CqrsMetrics.cs`), and `MMCA.Common.Outbox` carries
   `outbox.processed.count`, `outbox.dispatch.lag`, `outbox.pending.depth` and
   `outbox.oldest_pending.age`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxMetrics.cs`) beside the dead-letter counter.
3. **The framework meters are one exported list.** `Extensions.FrameworkMeterNames`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`, subscribed, Polly) replaces the per-meter literal subscriptions, and
   `FrameworkMeterExportTests`
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Telemetry/FrameworkMeterExportTests.cs`) holds it equal to the meters found in the `MMCA.Common.*` assemblies the Architecture test
   project loads (`FrameworkMeterExportTests.cs`), which today hold every meter Common
   creates. With `FrameworkActivitySourceExportTests` already pinning the sources and the poll
   filter's constants (`OutboxPollFilterProcessor.cs`), the Trade-off that a rename
   silently stops export no longer holds for the `MMCA.Common.*` names: the literals are still
   duplicated, but drift fails a test. The Polly literal is not covered.
4. **One `UseAzureMonitor()` call, and logs are not trace-sampled.** `AddAzureMonitorExporter()`
   calls the parameterless `UseAzureMonitor()` once, because only that overload binds the distro's
   `AzureMonitor` configuration section, and applies its settings with
   `PostConfigure<AzureMonitorOptions>`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs`):
   the sample ratio as before, and `EnableTraceBasedLogsSampler = false`, so a log record written inside a sampled-out trace is still exported.
5. **SignalR access-token redaction.** `AccessTokenQueryRedactionProcessor`, always on and registered
   ahead of the exporters (`Extensions.Telemetry.cs`), rewrites a SignalR client's
   `?access_token=` value out of the recorded URL tags.
6. **Outbox spans, and the runtime meter.** There are three `OutboxPoll` spans now, `FetchUnblockedCandidatesAsync` joining
   `FetchCandidatesAsync` and `CountPendingAsync` (`OutboxProcessor.cs`), and the
   `OutboxProcess` parent context carries the stored trace flags and is marked remote
   (`OutboxProcessor.cs`), so the parent-based sampler follows the producer's decision.
   The runtime-metrics enabled branch subscribes the runtime's `System.Runtime` meter
   (`Extensions.Telemetry.cs`) rather than adding an instrumentation package.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision is unchanged: a shared telemetry baseline, CQRS and outbox
instrumentation, fail-safe cost knobs, poll-span filtering and OTLP with vendor adapters. One behavior detail
is added (item 1), and the outbox processor is split into partial files (item 2).

1. **The Google Cloud token fetch no longer holds the host start indefinitely.**
   `GoogleCloudTelemetryAccessToken.StartAsync`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Telemetry/GoogleCloudTelemetryAccessToken.cs`)
   waits for the first token at most `StartupFetchTimeout`, 10 seconds; on timeout it logs
   and the fetch finishes in the background. The one-minute refresh and the
   30-second failure retry are unchanged.
2. **`OutboxProcessor` is a partial class split by concern.** The dead-letter increments sit in
   `OutboxProcessor.Retry.cs` (`retries_exhausted` guard, increment; `HandleUnresolvableType`, first-attempt retry, `type_unresolvable`
   increment), the per-message span in `OutboxProcessor.Dispatch.cs` (lease-lost skip, the `StartOutboxActivity` call and declaration, no-trace return, remote parent context, span start) and the poll spans
   in `OutboxProcessor.Fetch.cs` (`CountPendingAsync`, `FetchCandidatesAsync`, `FetchUnblockedCandidatesAsync`). `OutboxProcessor.cs`
   keeps `PollActivityName`, `RetriesExhaustedReason`, `TypeUnresolvableReason` and the activity source. The behavior the Decision describes is unchanged.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision is unchanged: a shared telemetry baseline, CQRS and outbox
instrumentation, fail-safe cost knobs, poll-span filtering and OTLP with vendor adapters. Two meters joined
the subscribed list (item 1, corrected in place in the Decision and Trade-offs), items 2 and 3 supersede
statements the dated sections keep, and items 4 and 5 add facts those sections do not carry.

1. **Thirteen framework meters, fourteen subscriptions with Polly.** `FrameworkMeterNames`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`) gained
   `MMCA.Common.Mcp` and `MMCA.Common.OriginSigning` in MMCA.Common v1.343.0. The
   first is owned by `McpToolAudit`
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolAudit.cs`) with one counter,
   `mmca.mcp.tool.calls`, tagged `tool` and `outcome`. The second is owned by
   `OriginSigningMetrics`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningMetrics.cs`)
   with one counter, `mmca.origin.verifications`, tagged `hop`, `outcome` and
   `action`; the signing design is
   [ADR-150](150-authenticated-origin-on-background-hops.md)'s. This supersedes the twelve-subscription
   count of the Revision (2026-11-23).
2. **`MMCA.Common.Auth` carries four counters.** Beside `mmca.auth.signin`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`),
   the meter name carries `mmca.auth.refresh_reuse`, `mmca.auth.lockout`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs`) and
   `mmca.auth.admin_action`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/AdminActionMetrics.cs`).
   Each is declared in the assembly that records it, and the one subscription to the name exports
   all four. This supersedes the one-counter description in the Revision (2026-11-23).
3. **An expected database conflict logs at Warning, not Error.** Since MMCA.Common v1.331.0
   `DbUpdateExceptionHandler` writes a Warning row with the exception for a concurrency conflict or a
   unique-key violation the host's detector recognizes
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs`)
   and an Error row for every other `DbUpdateException`. Both answer 409, and only the
   concurrency kind is counted. The statements that this handler writes the Error row,
   in the Amended (2026-09-11) section on the Polly meter and in the Revision (2026-10-06), are
   superseded for those expected conflicts.
4. **`AddCommonSerilog` also removes the default console provider.** Serilog is still one additional
   provider and never `UseSerilog()`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Logging/SerilogHostExtensions.cs`), but since
   MMCA.Common v1.326.0 the helper first drops the `ConsoleLoggerProvider` the host builder registers
   (`RemoveDefaultConsoleProvider`), so each line reaches stdout once instead of
   twice. Every other provider, the OpenTelemetry one included, stays registered. The level and file-sink policy is unchanged.
5. **Store can alert on the sign-in counter too.** Beside its 401 or 429 row-count rule
   (`MMCA.Store/infra/main.bicep`), Store declares
   `signInFailureAlert` on `mmca.auth.signin`, above 25 failures per 15 minutes. It is deployed only when `enableSecuritySignalAlerts` is true (default false), which the deploy workflow sets from the `ENABLE_SECURITY_SIGNAL_ALERTS` repository variable
   (`MMCA.Store/.github/workflows/deploy.yml`).
   [ADR-062](062-slo-alerting-as-code.md) owns the alert rules.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)
The CQRS metrics covered only work that a handler does. The inherited REST list, by-id, lookup, cursor and
change-feed reads go straight to `EntityQueryService`, so they had no use-case name in the SQL, no duration
and no profiler step.

1. **Such a read now has a name.** `MeasureAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.Telemetry.cs`)
   runs it as `read:{Entity}.{Operation}`, where the operation is `List`, `ById`, `Lookup`, `Cursor` or
   `Changes`. The name is the `query` tag of `cqrs.query.duration`, with the four outcomes the decorator
   uses, the name of a MiniProfiler step, and part of the comment on each SQL statement
   (`handler:read:{Entity}.{Operation}`, `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Repositories/GenericReadTagTests.cs`).
2. **A read inside a handler is not counted twice.** When a `QueryTagScope` is open the read runs as is
   (`EntityQueryService.Telemetry.cs`): the handler's name and its own measurement cover it.
3. **No log line is added.** The controller logs a failed read and the boundary logs an exception, as before.

A host changes nothing: the meter is the one it already exports. A chart or an alert over every `query` value
now counts more reads, so filter on the `read:` prefix to keep the two kinds apart. The tag stays small,
with five fixed operations per entity. The decorators still do not run on these reads,
which [ADR-034](034-generic-entity-query-layer.md) owns.

## Revision (2027-01-01)
Re-verified against current source. The telemetry baseline, the instruments, the cost knobs, poll-span
filtering and the exporters are unchanged. The live sections described sampling and the knob defaults more
broadly than the code supports; they are corrected in place.

1. **`ParentBased` and keeping every root trace describe a host without the Azure Monitor exporter.**
   `AddAzureMonitorExporter()`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs`) brings the
   distro's own sampler, which replaces the `ParentBasedSampler` from `ConfigureOpenTelemetry`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`). It sets `SamplingRatio` only
   when `TryGetTraceSampleRatio` accepts the value, so a missing or invalid ratio leaves the distro's
   rate-limited default and can drop traces. Every deployed (container-app) host of ADC and Store calls
   this exporter, and both deployments set a valid ratio (`traceSampleRatioEnv` in `MMCA.ADC/infra/main.bicep` and
   `MMCA.Store/infra/main.bicep`). The statement in the Revision (2026-12-06) that the parent-based sampler
   follows the producer's decision holds only for a host without that exporter.
2. **Not every knob fails toward keeping data.** The three `Telemetry:Disable*Metrics` toggles do
   (`IsInstrumentationDisabled`). The probe filter (`IsProbeTelemetryFilterEnabled`) and Polly's duration
   histograms (`IsInstrumentationEnabled`) fail toward dropping, and the poll filter
   (`OutboxPollFilterProcessor`) has no knob.
3. **Four exporter gates, not two.** The Trade-offs now name the OTLP, Azure Monitor, Google Cloud and AWS
   gates, and the startup failure `HostIntegrationTripwire` raises when a vendor gate is set without its
   adapter call.
4. **Production drops three meter families.** The Rationale said HTTP and runtime signals ride the free
   auto-instrumentation; both deployments turn all three toggles on, which drops the ASP.NET Core,
   `HttpClient` and `System.Runtime` meters (`ConfigureMetrics`, `ConfigureAspNetCoreMetrics`). The Azure
   Monitor distro's standard metrics and performance counters (`EnableStandardMetrics`,
   `EnablePerformanceCounters`, both on by default) are not among those meters, and neither the adapter nor
   either deployment turns them off. The Rationale also now acknowledges the framework meters beyond CQRS and the
   outbox.
5. **Two pointers.** The cost-knob bullet links
   [ADR-098](098-aspire-orchestration-not-testing-or-dashboards.md) for the Live Metrics and export-interval
   settings, and the FinOps companion is linked at its real location,
   [common-COST.md](../guides/common-COST.md).
