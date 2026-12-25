# Cost & FinOps Notes (rubric §31)

_As of: 2026-12-25 (framework v1.355.0)._

MMCA.Common is a library, so it cannot *provision* anything: right-sizing, scale rules, budgets,
and per-service cost attribution live in the consumer apps' IaC (e.g. MMCA.ADC's `infra/main.bicep`,
`cost-guard.yml`, and budget alerts). What the framework *can* do is keep its own cost-relevant
defaults sane and document the levers consumers should set. This note consolidates the cost rationale
the code comments carry.

## What the framework does for cost

- **Telemetry ingestion is the real line item, so high-volume / low-value spans are dropped.**
  `OutboxPollFilterProcessor` (`MMCA.Common.Aspire`) suppresses the recurring `OutboxPoll` activity
  and the `InternalCommandProcessor`'s queue poll (and their `SqlClient` children) from OpenTelemetry
  export, so idle polling does not dominate
  Log Analytics / App Insights ingestion. This is on by default in `AddServiceDefaults()`.
- **Head-based trace sampling is a built-in knob.** Set `Telemetry:TracesSampleRatio` to a value in
  `(0,1)` (e.g. `0.1` to keep 10% of traces) and `ConfigureOpenTelemetry` installs a
  `ParentBasedSampler(TraceIdRatioBasedSampler(ratio))`: ParentBased so a sampled-in request keeps
  its whole trace intact across services. Unset (the default) samples everything; an out-of-range or
  unparseable value also falls back to sample-everything, so a typo can never silently blind you. The
  Azure Monitor exporter (`AddAzureMonitorExporter()`) installs its own sampler, so the framework hands it
  the same ratio; with the key unset, that exporter's own rate-limited default applies instead. Its log
  sampler is switched off, so a sampled-out trace keeps its logs. This is the single biggest lever on
  trace-ingestion cost once traffic grows.
- **High-volume metric families are drop-able knobs.** On a low-traffic multi-service deployment the
  `AppMetrics` table dominates ingestion, and two instrumentation families were ~65% of it on MMCA.ADC (the
  measurement recorded beside the settings in its `infra/main.bicep`): HttpClient connection/request metrics (`http.client.open_connections` / `active_requests` /
  `request.duration`: a high-frequency gauge stream from the pooled gRPC / service-discovery channels)
  and the .NET runtime metrics (`dotnet.gc.*` / `jit.*` / `thread_pool.*`: ~17 instruments emitted every
  collection interval regardless of traffic). Neither carries an end-user-visible signal. Set
  `Telemetry:DisableHttpClientMetrics=true` and/or `Telemetry:DisableRuntimeMetrics=true` and
  `ConfigureOpenTelemetry` skips that instrumentation and adds a metrics View that drops the whole meter
  (`System.Net.Http` + `System.Net.NameResolution`, or `System.Runtime`), so the toggle holds even when a
  vendor exporter distro (the Azure Monitor one behind `AddAzureMonitorExporter()`) adds those meters on
  its own. Outbound-dependency latency is still captured as `AppDependencies` traces. A third knob,
  `Telemetry:DisableAspNetCoreMetrics=true`, drops the ASP.NET Core family (`http.server.*` /
  `kestrel.*` / `aspnetcore.*` / `signalr.server.*`, every meter under the `Microsoft.AspNetCore.`
  prefix) the same way; request latency and failures stay observable through `AppRequests` traces.
  Unset (default) keeps each family, so a host that does not opt in sees no change. Anything but
  a boolean `true` keeps the family, so a typo cannot silently blind it. On the MMCA apps this cut total
  Log Analytics ingestion ~70%. MMCA.ADC and MMCA.Store set all three to `true`.
- **Polly's duration histograms are off by default.** The standard resilience handler runs on every
  outbound call, and its two histograms (`resilience.polly.strategy.attempt.duration`,
  `resilience.polly.pipeline.duration`) re-measure what `http.client.request.duration` and the
  dependency traces already report, so a View drops them unless a host sets
  `Telemetry:EnablePollyDurationMetrics=true` (only a boolean `true` turns them on). The
  `resilience.polly.strategy.events` counter (retry, circuit opened/closed, timeout) is never dropped.
- **Health-probe traces are dropped by default.** On a Container Apps deployment the platform's
  liveness / readiness probes, the gateway's downstream `/alive` aggregate, YARP active health checks
  and the availability web test are 100% of the `AppRequests` rows and most of `AppDependencies` (the
  health check's SQL `SELECT 1` and Redis PING under each probe), and `Telemetry:TracesSampleRatio`
  does not reduce them. `Telemetry:FilterProbeTelemetry` (default `true`) makes
  `ConfigureOpenTelemetry` refuse inbound `/alive`, `/health` and `/health/*` requests in the ASP.NET
  Core instrumentation, refuse outbound calls to the same paths in the HttpClient instrumentation, and
  un-record the dependency spans hanging off a probe request through `ProbeTelemetryFilterProcessor`
  (same mechanism as the outbox poll filter). Metrics are untouched, so `http.server.*` / `kestrel.*` /
  `aspnetcore.*` still feed dashboards. Set it to `false` to see your own probe traces; only an explicit
  boolean `false` turns it off. The paths come from `HealthEndpointPaths`, the same constants
  `MapDefaultEndpoints()` maps, so the filter and the endpoints cannot drift apart.
- **Per-message logs are kept off the `Information` channel.** The outbox's per-message
  "dispatched successfully" line is `Debug`; failures stay loud (dead-letter = `Error`, retry =
  `Warning`). So a busy outbox does not
  emit an `Information` line per message. Consumers should keep production at `Information` (or higher
  for noisy categories) rather than `Debug`: log volume is billed. MMCA.ADC and MMCA.Store go further and
  send only `Warning` and above through the OpenTelemetry provider
  (`Logging:OpenTelemetry:LogLevel:Default`).
- **Idle compute is kept cheap.** The shared `SocketsHttpHandler` tuning in `MMCA.Common.Aspire` keeps an
  idle connection pooled for 5 minutes, which avoids a new handshake per call, and sends HTTP/2 keep-alive
  pings only while a request is in flight. An idle connection sends nothing, so on consumption-billed
  compute (e.g. Azure Container Apps) an idle replica can stay in the cheap idle band.
- **The outbox poll interval is tunable and meant to be raised in production.** `OutboxProcessor`
  wakes on a signal (new rows written) and uses a smart wait, so new messages are published at once
  (`Outbox:ProcessingDelaySeconds` defaults to 0) regardless of the fallback poll.
  `Outbox:PollingIntervalSeconds` therefore controls *idle* polling, and how soon a failed message is
  retried when nothing else wakes the processor: set it high in deployed environments (MMCA.ADC and
  MMCA.Store use **300s** vs the 2s default) to cut idle DB chatter and telemetry. The internal-command
  queue and the scheduler have the same knob: `InternalCommands:PollingIntervalSeconds` (default 2, both
  apps use 60) and `Scheduler:PollingIntervalSeconds` (default 30, both apps use 300).
- **Outbox/inbox rows are purged, not kept forever.** `OutboxCleanupService` purges processed rows
  after `Outbox:RetentionDays` (default 7), sweeping every relational data source every
  `Outbox:CleanupIntervalHours` (default 6), and purges inbox rows on their own window,
  `Inbox:RetentionDays` (default 30), when the inbox is enabled, bounding table growth (and the storage/scan cost of an ever-growing audit trail).
  Dead-lettered rows use `Outbox:DeadLetterRetentionDays` (default 0, which falls back to
  `RetentionDays`; both apps set 30). `Outbox:RetentionDays = 0` keeps processed rows indefinitely, and
  dead-lettered rows too unless `Outbox:DeadLetterRetentionDays` is set; the inbox window still applies.

## Recommended consumer defaults (set these downstream)

- **Telemetry retention & sampling.** Tune Log Analytics retention to the minimum the consumer's
  compliance window allows, and set `Telemetry:TracesSampleRatio` (the built-in head-based sampler
  knob above) on high-volume services. The framework emits at sensible levels; the
  volume-times-retention bill is a deployment choice. MMCA.ADC and MMCA.Store run at a ratio of `0.25` with
  30-day workspace retention, export metrics every 5 minutes (`OTEL_METRIC_EXPORT_INTERVAL=300000`), turn
  off Azure Monitor Live Metrics (`AzureMonitor:EnableLiveMetrics=false`) and set a daily ingestion cap on
  the workspace (`dailyQuotaGb` in `infra/foundation.bicep`) with an alert for reaching it.
- **Right-size from measured load, not worst case.** Size compute/database tiers to observed peak
  (outside its conference window MMCA.ADC caps every app at two replicas and runs Basic-tier SQL), and back
  scale rules with real traffic. A k6/load test that establishes the peak is cheaper than guessing high.
- **Make temporary scale-ups reversible.** Any conference-day / launch surge should have an automated
  or scheduled revert. MMCA.ADC declares its surge in bicep (`conferenceMode`) and turns it on with an end
  date in a repository variable: the first deploy after that date returns the footprint to baseline. Its
  `cost-guard.yml` fails when an app allows more than two replicas or a database is off the Basic tier
  outside that window, and runs as a deploy gate as well as on its daily schedule (the gate lets through
  the deploy that reverts an expired window). MMCA.Store runs the same
  guard as a deploy gate and weekly, and also accepts the Standard S0 tier.
- **Attribute spend.** Tag resources per service/environment so the bill is attributable, and add a
  budget + alert (MMCA.ADC and MMCA.Store set a monthly resource-group budget that alerts when actual spend
  reaches 80% of it and when forecasted spend reaches 100%).
- **Use the cheap tier for intermittent/archival workloads** (Basic-tier DBs, serverless/consumption
  compute, archived databases).

## Cost-attribution & guardrail samples (distilled from MMCA.ADC)

These belong in the consumer's IaC, not the library, but the framework documents the shape so every
consumer attributes spend and guards surges the same way. The worked, deployed versions are
`MMCA.ADC/infra/main.bicep` (tags + budget) and `MMCA.ADC/.github/workflows/cost-guard.yml`.

**Cost-attribution tags**: stamp every billable resource with a consistent tag set so Azure Cost
Analysis can group by application / environment / cost-centre:

```bicep
var commonTags = {
  application: 'myapp'          // groups the whole app's spend
  environment: environmentName  // prod / staging / dev
  component: 'my-component'
  managedBy: 'bicep'
  costCenter: 'my-cost-center'
}
// apply to every resource: resource x '...' = { ..., tags: commonTags }
// per-service attribution: tags: union(commonTags, { service: 'identity' })
```

Add a budget with alerts so the bill cannot surprise you:

```bicep
resource budget 'Microsoft.Consumption/budgets@2023-11-01' = if (enableBudget) {
  name: 'myapp-monthly'
  properties: {
    amount: monthlyBudgetAmount       // e.g. 200
    timeGrain: 'Monthly'
    notifications: { /* 80% actual + 100% forecasted → action group */ }
  }
}
```

**Surge-revert guard**: a scheduled, read-only check that fails if a temporary scale-up was left
running (the rubric's "scale-ups left running after the event" red flag). A sketch distilled from
`cost-guard.yml` (the real job signs in with the `azure/login` action and the deploy identity):

```yaml
# .github/workflows/cost-guard.yml: daily + manual + callable as a deploy gate; READ-ONLY, never deploys.
on: { schedule: [{ cron: '0 7 * * *' }], workflow_dispatch: {}, workflow_call: {} }
jobs:
  drift:
    steps:
      - run: az login --service-principal --federated-token ... # OIDC, read-only role
      # Fail the run if any Container App maxReplicas > baseline (e.g. 2)
      # or any SQL DB tier != the agreed cheap tier (e.g. Basic), and print reset steps.
```

## Out of scope for the framework (by design)

Provisioning, scale rules, budgets, per-service cost attribution, and surge/revert automation are
consumer/IaC concerns and are *not* added to the library: see also [ADR-009](../adr/009-resilience-and-recovery-objectives.md) (resilience/recovery
objectives are likewise the deployer's, not the framework's).
