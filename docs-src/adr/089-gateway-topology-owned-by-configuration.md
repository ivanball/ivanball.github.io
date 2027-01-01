# ADR-089: Gateway Topology Owned by Configuration

## Status
Accepted (2026-08-18; revised 2026-08-23: ADC's table gained a 27th route, `/Activities`, on
2026-08-19; revised 2026-08-31: section 5 now states the
activity timeout where it actually lives, declared once in the shared `MmcaGateway`
`ClusterRequestDefaults` profile rather than copied into each cluster; revised 2026-09-19: the route
counts below are recounted from the two `appsettings.json` tables, which now hold 33 routes in ADC and
15 in Store). **Amends
[ADR-008](008-service-extraction-topology.md)**: that record gave the
Gateway the route-to-service map and expressed it as code (a list of `MapForwarder` calls). The map
itself is unchanged; what changed is where it is written. YARP `ReverseProxy` **configuration** is now
the single source of the route table, the per-route HTTP version policy lives in cluster
configuration, and a route-map test is the drift gate in both consumer repositories. This is a
consumer-side decision, and both consumers landed it on 2026-08-18. (Updated 2026-08-27: the
framework does now ship a gateway package, `MMCA.Common.Gateway`, but it deliberately supplies
behavior **around** the route table and never the table itself, leaving `LoadFromConfig` and
`MapReverseProxy` to the host, so the decision below stays consumer-side; see
[ADR-088](088-gateway-edge-responsibilities.md).)
The Context below records the prior state that motivated the change; the Decision describes what each
gateway does today. Revised 2026-10-07: Store's gateway comment now agrees with its 15-route table,
so the Rationale no longer cites it as a live off-by-N example, and the ADC AppHost and bicep anchors
in the Context are refreshed. Revised 2026-10-21: anchors refreshed after the AppHost, bicep and
gateway `appsettings.json` edits that moved the gateway blocks, address books and route and cluster
tables. Revised 2026-10-26: anchors refreshed after the gateway `Program.cs`, AppHost, bicep and
resilience-defaults edits that moved the cited lines. Revised 2026-10-28: anchors refreshed after
the Store gateway `Program.cs`, both bicep templates and ADC `RouteMapTests` edits that moved the
cited lines. Revised 2026-11-23: the route counts are recounted from the two tables, now 45 routes in
ADC and 18 in Store (superseding the 33 and 15 above), Store's gateway comment reads "eighteen
routes" and still agrees with its table, and both AppHost gateway blocks are described as the one
`WithMmcaGateway` call each now is, with anchors refreshed. Revised 2026-12-06: Store's
`RouteMapTests` summary now reads "eighteen routes" and agrees with its table, so the Rationale's
live counted-comment example is now ADC's `RouteMapTests` summary calling its three auth-tight
routes "the only two" (the comment half stays ungated), and anchors are
refreshed after the gateway, AppHost, bicep, `GatewaySettings` and `RouteMapTests` edits that moved
them. Revised 2026-12-08: anchors refreshed after the ADC bicep edits that moved the gateway address
book. Revised 2026-12-18: the Trade-offs now record three framework request transforms rather than
one (a trace-header stamp and two header removals) and align with the header-only transforms ADR-088
accepts, the Context and section 2 limit the single-owner rule to the path-prefix-to-cluster mapping,
and anchors are refreshed after the `GatewaySettings`, Store AppHost and bicep edits that
moved them. Revised 2027-01-01: ADC's auth-tight summary now says three routes and agrees with its
table, so the Rationale's live example of an ungated comment is ADC's conference label, which says
controllers where it counts path prefixes; and the Rationale and Trade-offs now state correctly what
the build checked before (the path syntax and the forwarder settings variable, but not the service
name or a shadowing route) and how each configuration mistake fails (503 for an unknown cluster id, a
failed start for a malformed path).

## Context
Before this record, both gateways built their route table by hand, in code. ADC made 26
`MapForwarder` calls and Store made 10. Neither host called `AddReverseProxy` or `LoadFromConfig`, and neither `appsettings.json` had
a `ReverseProxy` section at all: YARP was present only as its forwarder primitive. Destinations were
Aspire service-discovery names (`http://identity`, `http://conference`, `http://catalog` and so on)
resolved through `AddHttpForwarderWithServiceDiscovery`, which is the part of the arrangement that was
right and stays, now as `AddServiceDiscoveryDestinationResolver`
(`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs`, `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`).

**The problem was not that the table was duplicated across deployment artifacts. It was that one table
was described three times inside one repository, and the three already disagreed.** ADC was the worked
example:

1. **The code** registered 15 conference forwarders.
2. **The comment above them** said 16.
3. **The test** pinned 23 of the 26 routes, leaving `/Sponsors`, `/CheckIns` and `/Points` unpinned,
   and its own doc comment described the set as "14 REST controllers + SessionSelection". The
   replacement test still names those three routes as the gap it exists to close
   (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs`).

Three routes were live and ungated, a comment was off by one, and the test's description matched
neither. None of that was caught, because nothing enumerated the table from a single place: a
hand-written list of calls, a hand-written comment, and a hand-written test theory are three
independent transcriptions of the same fact.

Store had the same shape with less coverage: `MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/`
contained only graceful-shutdown and security-header suites, and a repository-wide search for
`MapForwarder`, `IHttpForwarder` or `RouteMap` in its test tree returned nothing. Store's route table
was pinned by no test at all.

**What is genuinely elsewhere is not the route table, and that distinction is worth recording**,
because it is the duplication a reader assumes exists. The Aspire AppHost holds references and
start-ordering, expressed as one `WithMmcaGateway(6001, ...)` call naming the services the gateway
references and waits for (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`), and the bicep templates hold
`services__<name>__http__0` environment variables on the gateway container app
(`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). Both are **address
books**: service name to URL, with no mapping of paths to services. They answer "where does
`conference` resolve" and never "what reaches conference", so neither is a second route table and
neither should become one.

Per-route behavior was hand-written too, and that is where the two repositories had silently diverged.
ADC set `ForwarderRequestConfig.ActivityTimeout` from `Gateway:ForwarderActivityTimeoutSeconds`,
defaulted to `HttpResilienceDefaults.TotalRequestTimeout` plus 10 seconds, so 100 seconds against the
90-second client budget
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs`), plus a
one-hour `Gateway:HubActivityTimeoutSeconds` for the SignalR route. **Store set no activity timeout
anywhere.** Both of its `ForwarderRequestConfig` constructions omitted it, so every Store route, the
Stripe webhook forward included, ran on YARP's implicit default with no relationship to the resilience
budget the rest of the stack is tuned to. The gap was total rather than partial, and it existed
because a per-route setting written as a constructor argument in one repository is invisible from the
other.

The HTTP version policy had the same shape. ADC sent `HttpVersion.Version20` with
`RequestVersionExact`, h2c prior knowledge, while deliberately leaving both unset on Notification's two
routes because that host runs [ADR-012](012-grpc-host-transport.md)'s mixed-endpoint profile. Store
applied `Version20` plus `RequestVersionExact` to Catalog, Identity and `.well-known`, and left its
Sales routes on YARP's negotiating defaults. The policy was real, per-destination and correct; it was
just expressed as positional arguments at call sites rather than as a property of the destination it
describes.

## Decision
Make configuration the single source of the gateway route table, and pin it with a test.

### 1. `ReverseProxy` configuration is the route table
Each gateway calls `AddReverseProxy().LoadFromConfig(builder.Configuration.GetSection("ReverseProxy"))` and
`MapReverseProxy()`, and the `MapForwarder` lists are deleted. ADC wires and maps it in
`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs`; Store in
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`. Routes and clusters live in the gateway's own
`appsettings.json`: 45 routes over five clusters for ADC (13 identity, 22 conference, 8 engagement, 2
notification, in `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`) and 18 routes over three clusters
for Store (4 catalog, 9 identity, 5 sales, in `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`).
Destinations stay Aspire service-discovery names, so nothing about ADR-008's transport-at-the-edge posture,
the AppHost wiring or the bicep address book changes: what changed is that the path-prefix-to-cluster mapping
is data rather than a sequence of calls.

Adding a controller to a service then means adding a route entry, not editing and rebuilding a separate
deployable.

### 2. What stays where, stated so it stops being rediscovered
- **`ReverseProxy` configuration owns the routes.** It is the only place a path prefix is mapped to a
  cluster.
- **The AppHost owns dev orchestration.** References and `WaitFor` ordering for local F5, no code that
  maps paths to services.
- **bicep owns deployment topology.** The `services__<name>__http__0` variables that make the
  service-discovery names resolve in Azure Container Apps, no setting that maps paths to
  services.

The rule is that the mapping of a path prefix to a cluster belongs to exactly one file per gateway. An
address book is not a route table, and the two must not converge. A path can still be named elsewhere
for another purpose without becoming a second table: `GatewayRateLimiting:BypassPathPrefixes` lists
`/hubs` in ADC (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`) and `/Payments` in Store
(`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`) to exempt them from the edge
limiter, and Store's AppHost gives the Stripe CLI the gateway's `/Payments/webhook` URL as its forward
target (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`). None of those settings decides
which service a path reaches. AppHost comments do describe it in prose: Store's says the Gateway routes
`/Payments/*` to Sales, and ADC's ties `/hubs/notifications` to the Notification service
(`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`). Those comments route nothing, and like
every comment about the table they are ungated.

### 3. `RouteMapTests` is the drift gate, in both repositories
ADC's `RouteMapTests` is the enumeration of the configured table rather than a hand-typed parallel
list, and it covers every route rather than 23 of 26. A behavioral theory drives each pinned route
through the real proxy pipeline
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs`) with a recording fake
substituted for `IHttpForwarder` in the factory's test services, and two completeness
facts read the host's loaded `IProxyConfig` and compare it against the same pinned table, so a route
or cluster added to `appsettings.json` without a corresponding expectation fails, and an expectation
with no route fails as well. That two-way check is what the previous one-way theory could not
do, and it is the reason a configuration table is safe to adopt: configuration is not compile-checked,
so the check has to be a test. `/Sponsors`, `/CheckIns` and `/Points` are pinned by it now.

Store gained the equivalent suite it had none of
(`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/RouteMapTests.cs`): all eighteen route prefixes are
pinned to their owning cluster and to its destination (driven by the theory through the same recording forwarder, substituted), with the forwarder budget
and the per-cluster version settings asserted separately. **Updated
2026-08-27: Store's half is no longer one-way.** ADC's two completeness facts are ported, so the
loaded `IProxyConfig` is compared back against the pinned table in both directions: a route added to
`appsettings.json` with no matching entry fails (the reasoning stated inline) and so does a cluster. The same comparison now doubles as the drift gate on
the shared `MMCA.Common.Gateway` cluster profile, asserting that no cluster declares an activity
timeout of its own any more.

### 4. The HTTP version policy is expressed in cluster configuration
Each cluster declares its own `HttpRequest` version and version policy beside the destination it
applies to, which is where [ADR-012](012-grpc-host-transport.md)'s per-host profile actually belongs:
the h2c-only hosts declare HTTP/2 with an exact version policy, and the mixed-endpoint hosts (ADC's
Notification, Store's Sales) state neither, keeping the version-negotiating default their traffic
needs: the SignalR websocket on ADC's Notification hub route, and HTTP/1.1-capable REST plus the
Stripe webhook on Store's Sales, which has no websocket route
(`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`). ADC's `identity`, `conference` and
`engagement` clusters carry `Version` with
`RequestVersionExact` (`appsettings.json`) and its two Notification
clusters carry no `HttpRequest` block at all; Store's `catalog` and `identity`
clusters carry them (`appsettings.json`) and its `sales` cluster states neither.

Resolving that profile is the framework's job, not each host's. `GatewayClusterProfileConfigFilter` in
the `MMCA.Common.Gateway` package merges three sources per property rather than per block, so a cluster
that states one value keeps inheriting the rest: the cluster's own `HttpRequest`, then
`MmcaGateway:ClusterRequestOverrides[clusterId]`, then `MmcaGateway:ClusterRequestDefaults`
(`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/Configuration/GatewayClusterProfileConfigFilter.cs`, precedence stated). A `GatewayClusterRequestProfile` carries `Version`, `VersionPolicy`,
`ActivityTimeout` and `AllowResponseBuffering` (`.../MMCA.Common.Gateway/GatewaySettings.cs`), declared once in `ClusterRequestDefaults` and narrowed per cluster in
`ClusterRequestOverrides`. The version pair is text rather than typed, so a mistyped value
fails at startup with a message naming the cluster instead of binding to a silent default.
Whatever the merge resolves reaches the forwarder as stated: dropping one cluster to HTTP/1.1 is a
statement in that cluster's own profile, never a switch applied over the loaded table
(`GatewayClusterProfileConfigFilter.cs`). Both gateways declare their shared profile in that
section, ADC with the one-hour SignalR override its hub route needs
(`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`, `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`), so the effective per-cluster
policy is readable without opening `Program.cs` in either.

### 5. Store's timeout parity is fixed in the same move
Store's routes gain the activity timeout ADC already has, tied to the same
`HttpResilienceDefaults.TotalRequestTimeout` budget, expressed as configuration rather than as a
constructor argument. Store declares `"ActivityTimeout": "00:01:40"` exactly once, as
`MmcaGateway:ClusterRequestDefaults`
(`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`), and the shared cluster profile
of section 4 merges those 100 seconds into all three clusters, none of which states a timeout of its
own. ADC declares the same 100 seconds in the same place, with the one-hour override its hub cluster
needs (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`). The route-map test pins the
resolved value on every route
(`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/RouteMapTests.cs`, asserted) and
pins the absence of any per-cluster declaration beside it, so a cluster that reintroduced
its own would fail rather than silently opt out of the shared budget. This is
folded into this record rather than filed separately because the reason
Store never got it is exactly the reason this record exists: a per-route setting buried in a call site
in one repository is not visible as a missing setting in the other. Moving both tables into the same
declarative shape makes the difference a diff instead of an archaeology exercise.

## Rationale
- **The drift already happened, in the repository that has the most gateway tests.** ADC is the careful
  consumer, and it still carried three unpinned routes, an off-by-one comment and a test description
  matching neither. The argument for configuration is not aesthetic: a hand-maintained list of calls
  produces exactly this, and adding discipline has already been tried. The gate that replaced the
  hand-typed list closes the code-versus-test half of that and not the comment half: a comment is
  still an ungated description of the table. ADC's `RouteMapTests` summary of its auth-tight set
  called three patterns (`/Auth/login`, `/Auth/register` and `/Auth/token`) "the only two routes"
  until it was corrected by hand on 2026-12-22. It now reads "The only three routes"
  (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs`) and matches the three auth-tight
  routes in configuration (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`); the test pins
  the three routes, and nothing pins the word. The route-count descriptions agree with their tables.
  Store's `RouteMapTests` summary calls its theory data "The
  eighteen routes the ReverseProxy section declares"
  (`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/RouteMapTests.cs`) above a table of 18
  entries. ADC's `RouteMapTests` label ("17 REST controllers + SessionSelection")
  heads a conference block of 22 entries (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs`),
  matching the 22 conference routes in configuration
  (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`, interleaved with identity and
  engagement entries): 18 entries follow the label directly, and the other four sit
  under the upload comment, the feature-flag comment that also covers the
  audit-history route and the MCP comment. The label's 18 is therefore the number of path
  prefixes listed directly under it, not of routes, and not of controllers as it says:
  `/Events`, `/Rooms`, `/Sessions` and
  `/Speakers` are each served by more than one controller
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers`), so the label is the live
  example of a counted comment that no test corrects. Store's gateway
  comment describing the `ReverseProxy` section as "eighteen routes, three clusters"
  (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`)
  agrees with its table of 18 routes
  (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`), and ADC's "Five clusters"
  comment (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs`) with its five. Store's comment
  agrees because it was corrected by hand as the table grew; ADC's has read "Five clusters" since
  it was written and agrees because the cluster count has not moved. Neither is held there by
  anything: the gate pins the table, never the prose describing it, so the gap stays open, as the
  conference label shows.
- **A route table is data, and data belongs in configuration.** The decision in a forwarder
  registration is which path goes to which service, and no build can check it: the path and the
  destination are both strings. Writing them as C# bought a check of the path's syntax and of the
  settings variable a call passed (see the Trade-offs), never of whether the mapping was right.
- **Naming the AppHost and bicep as address books prevents the wrong fix.** The instinct on hearing
  "the route table is duplicated" is to unify the AppHost, bicep and the gateway. That would put path
  prefixes into deployment templates, which is the actual multiple-descriptions problem this record is
  trying not to create.
- **Configuration without a test would be worse than code.** A misspelled service name was a run-time
  failure before, because every `MapForwarder` destination was a string literal, and it still is.
  Configuration adds a second name to get wrong, the route's cluster id: YARP loads a route whose
  cluster does not exist and answers its requests with a 503. The gate is what makes the trade
  net-positive, which is why it is part of the decision and not a follow-up.
- **Per-destination policy belongs beside the destination.** An HTTP version policy that lives in the
  argument list of one of 26 calls is invisible; the same policy on the cluster is one line under the
  service it describes, and ADR-012's profiles become readable as configuration rather than inferable
  from argument omissions.
- **Folding the Store timeout in keeps the parity fix from being lost.** It is a two-line difference
  that has survived several sweeps precisely because nothing put the two tables side by side.

## Trade-offs
- **The build checks less than it did.** It never checked a destination name or noticed a route
  that shadows another: both were strings in a `MapForwarder` call that compiled either way. It did
  check two things that JSON leaves unchecked. A malformed path pattern failed the build, because
  `MapForwarder` marks its pattern parameter as route syntax, ASP.NET Core's route analyzer reports a
  bad one as ASP0017, and both repositories treat warnings as errors. A call that passed a shared
  `ForwarderRequestConfig` variable had that reference compiled, and a cluster id in JSON has no such
  check. The mistakes now surface at run time in different ways. A route naming an unknown cluster
  answers 503, a malformed path pattern fails YARP's configuration validation so the host does not
  start, and a shadowed route sends its requests to the wrong route, and so possibly to the wrong
  cluster or under the wrong rate-limit or body-size policy. Only the malformed pattern
  announces itself, so the route-map test is what stands in the gap for the other two, and its
  coverage is now load-bearing in a way it never was.
- **Configuration in `appsettings.json` still ships with the image.** Route changes remain a deploy;
  what disappears is the C# edit and the rebuild reasoning, not the release. Calling the table
  "configuration" invites the assumption that it can be changed live, and it cannot unless a future
  change moves it to an external configuration source.
- **Ordering and matching semantics changed.** `MapForwarder` routes were ASP.NET Core endpoints matched
  by the routing table's own precedence; YARP config routes are matched by YARP's rules, with explicit
  `Order` available. Catch-all routes (`/hubs/{**catch-all}`, `/Payments/{**catch-all}`) are the ones
  most likely to behave subtly differently, and they are also the two routes whose failure is least
  visible: a websocket that will not upgrade and a webhook that Stripe silently retries.
- **YARP config exposes transforms the code path never used.** A richer surface is available at the
  moment the table becomes easy to edit. [ADR-088](088-gateway-edge-responsibilities.md) declines path
  rewriting, body rewriting and response shaping at the gateway, and accepts header-only request
  transforms where each has a stated reason. Nothing prevents any other transform from appearing in a
  route entry. The framework itself installs request transforms through `AddMmcaGateway`, three by
  default: one stamps the selected route and cluster onto the forwarded request, one removes the
  edge limiter's bypass headers, and one removes a client-supplied tenant header unless
  `MmcaGateway:ForwardTenantHeader` is true
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewayReverseProxyExtensions.cs`). Only
  the first adds headers, and these three are the ones ADR-088 accepts. The residual stands for
  route-entry transforms, which are still ungated.
- **Two repositories must land the same shape or the divergence simply moves.** The Store timeout gap
  was the proof that a per-gateway habit does not propagate. Both landed the shape, and one smaller
  difference survived it: Store's route-map suite had no `IProxyConfig` completeness check, closed by
  porting ADC's two completeness facts. What made it close is worth recording: the shared
  `MMCA.Common.Gateway` package gave the two hosts one settings shape to converge on, which is a
  stronger convergence force than either repo noticing the other's diff. Configuration still makes
  divergence easier to see rather than impossible, and the route table itself remains consumer-owned
  by design.
- **A JSON table reviews less well than a code diff.** A reviewer reading ADC's 45 routes in
  `appsettings.json`, or Store's 18, has no types, no navigation and no compiler; the gain in editability is partly a
  loss in review signal, offset only by the test.

## Revision (2026-10-01)
No decision changed. Two current-state statements were corrected. The Rationale example of an
ungated comment drifting no longer holds for ADC, whose conference label now reads "17 REST
controllers + SessionSelection" over 18 entries
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs`); the example is now Store's
"ten routes, three clusters" comment (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`)
over 15 configured routes. Section 4 no longer attributes websocket traffic to Store's Sales cluster,
which keeps the negotiating default for HTTP/1.1-capable REST and the Stripe webhook
(`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`).

## Revision (2026-10-06)
- No decision and no current-state statement changed: the AppHost blocks still hold only
  `WithReference` and `WaitFor` ordering, and both bicep gateway address books still carry bare
  `http://<app>` destinations with no path prefix.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. No decision changed: the AppHost gateway blocks still hold no
route or path data, only `WithReference`, `WaitFor` ordering and endpoint and health wiring
(`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`), and the bicep gateway address books still carry bare
`http://<app>` destinations with no path prefix. One current-state statement moved: the Rationale's
example of an ungated comment drifting from the table no longer holds for Store.

1. Store's gateway comment now describes the `ReverseProxy` section as "fifteen routes, three
   clusters" (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`), which agrees with its 15
   configured routes. The Rationale now records both consumers' labels as agreeing by hand-correction
   rather than by any gate, so the comment half of the drift stays ungated.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. No decision and no current-state statement changed: both AppHost
gateway blocks still hold only `WithReference`, `WaitFor` ordering and endpoint and health wiring with
no route or path data, both bicep gateway address books still carry bare `http://<app>` destinations
with no path prefix, ADC's `identity`, `conference` and `engagement` clusters still declare `Version`
2.0 with `RequestVersionExact`, and neither Notification cluster declares an `HttpRequest` block.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. No decision and no current-state statement changed: both
gateways still call `AddReverseProxy().LoadFromConfig(...)` with `AddMmcaGateway` and
`AddServiceDiscoveryDestinationResolver`, both AppHost gateway blocks still hold only `WithReference`,
`WaitFor` ordering and endpoint and health wiring with no route or path data, both bicep gateway
address books still carry bare `http://<app>` destinations with no path prefix, Store's gateway
comment still reads "fifteen routes, three clusters", and `HttpResilienceDefaults.TotalRequestTimeout`
is still 90 seconds, so the 100-second `ActivityTimeout` (`00:01:40`) still sits 10 seconds above it
(`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`,
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`).

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. No decision and no current-state statement changed: Store's
gateway still calls `AddReverseProxy().LoadFromConfig(...)` with `AddMmcaGateway` and
`AddServiceDiscoveryDestinationResolver`, its comment still reads "fifteen routes, three clusters",
its sales cluster still states no version pair, both bicep gateway address books still carry bare
`http://<app>` destinations with no path prefix, and ADC's `RouteMapTests` factory still replaces
`IHttpForwarder` with the recording fake.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. No decision changed: both gateways still call
`AddReverseProxy().LoadFromConfig(...)` with `AddMmcaGateway` and
`AddServiceDiscoveryDestinationResolver`, ADC's `identity`, `conference` and `engagement` clusters
still declare `Version` 2.0 with `RequestVersionExact` while neither Notification cluster declares an
`HttpRequest` block, Store's `sales` cluster still states no version pair,
`HttpResilienceDefaults.TotalRequestTimeout` is still 90 seconds under the shared 100-second
`ActivityTimeout`, and the AppHost and bicep still hold address books with no path data. Three
current-state statements moved.

1. Both route tables grew. ADC now configures 45 routes over its five clusters (13 identity, 22
   conference, 8 engagement, 2 notification; `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`) and Store 18 over its three (4
   catalog, 9 identity, 5 sales; `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`).
   Section 1, section 3 and the Trade-offs carry the new counts; the earlier Status sentences that
   name 33 and 15 stay as dated record.
2. Store's gateway comment now reads "eighteen routes, three clusters"
   (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`) and still agrees with its table,
   but Store's `RouteMapTests` summary still says "fifteen routes" over 18 entries
   (`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/RouteMapTests.cs`). ADC's
   conference label "17 REST controllers + SessionSelection" heads a block of 22 entries, 18
   directly beneath it and four under the upload, feature-flag (covering audit history too) and
   MCP comments (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs`). The
   Rationale now cites the Store summary as the live example; all three descriptions remain
   ungated.
3. Neither AppHost writes its gateway block as inline `WithReference` and `WaitFor` lines any more:
   each is one `WithMmcaGateway(6001, ...)` call naming the services the gateway references and
   waits for (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`). The Context says so; the
   address-book principle is unchanged.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. No decision changed: both gateways still call
`AddReverseProxy().LoadFromConfig(...)` with `AddMmcaGateway` and
`AddServiceDiscoveryDestinationResolver`, the tables still hold 45 ADC routes over five clusters (13
identity, 22 conference, 8 engagement, 2 notification) and 18 Store routes over three (4 catalog, 9
identity, 5 sales), ADC's `identity`, `conference` and `engagement` clusters still declare `Version`
2.0 with `RequestVersionExact` while neither Notification cluster declares an `HttpRequest` block,
Store's `sales` cluster still states no version pair, `HttpResilienceDefaults.TotalRequestTimeout` is
still 90 seconds
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs`) under the
shared 100-second `ActivityTimeout`, and the AppHost and bicep still hold address books with no path
data. One current-state statement moved.

1. Store's `RouteMapTests` summary now reads "The eighteen routes the ReverseProxy section declares"
   over its 18 entries (`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/RouteMapTests.cs`), so the 2026-11-23 revision's live example no longer holds. The route and cluster
   counts agree: Store's gateway comment says "eighteen routes, three clusters"
   (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`), ADC's says "Five clusters"
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs`), and ADC's conference label still
   counts controllers over a 22-entry block. A different counted comment does disagree: ADC's
   `RouteMapTests` summary calls its auth-tight set "The only two routes"
   (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs`) over three patterns
   and three configured auth-tight routes
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`). The Rationale
   now cites it as the live example of the ungated comment half.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. No decision and no current-state statement changed: both
gateways still call `AddReverseProxy().LoadFromConfig(...)` with `AddServiceDiscoveryDestinationResolver` and
`MapReverseProxy`, `HttpResilienceDefaults.TotalRequestTimeout` is still 90 seconds under the shared
100-second `ActivityTimeout`, and both bicep gateway address books still carry bare `http://<app>`
destinations with no path prefix.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. No decision changed: both gateways still call
`AddReverseProxy().LoadFromConfig(...)` with `AddMmcaGateway` and
`AddServiceDiscoveryDestinationResolver`, the tables still hold 45 ADC routes over five clusters and
18 Store routes over three, `HttpResilienceDefaults.TotalRequestTimeout` is still 90 seconds under the
shared 100-second `ActivityTimeout`, and both bicep gateway address books still carry bare
`http://<app>` destinations with no path prefix. Two statements moved.

1. The Trade-offs said one framework transform exists. `AddMmcaGateway` installs three by default:
   `GatewayTraceHeaderTransformProvider`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewayReverseProxyExtensions.cs`), which
   stamps the route and cluster; `GatewayBypassHeaderTransformProvider`, which removes the
   edge limiter's trusted-caller and synthetic-traffic headers; and
   `GatewayTenantHeaderTransformProvider`, which removes the client's tenant header
   (`Tenancy:HeaderName`, default `X-Tenant-Id`) unless `MmcaGateway:ForwardTenantHeader` is true
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewaySettings.cs`, false by default). The
   tenant removal is recorded under 1.342.0 (`MMCA.Common/CHANGELOG.md`), both consumers pin
   1.346.0 (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`), and
   neither gateway's `appsettings.json` sets the opt-out. The Trade-offs also no longer say ADR-088
   declines header transforms as such: it declines path rewriting, body rewriting and response
   shaping, and accepts these three header-only transforms.
2. Section 2 said `ReverseProxy` configuration is the only place a path prefix appears. What it
   exclusively owns is the mapping from prefix to cluster, and the section now says so, naming the
   rate-limit bypass prefixes and Store's Stripe CLI forward target as paths that appear elsewhere
   without routing anything, and the AppHost comments that describe a route in prose. The Context's
   description of the AppHost and bicep as holding no path prefix anywhere is narrowed the same way:
   they hold no mapping of paths to services, though bicep alert queries also name gateway paths
   (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`).
3. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. No decision changed: both gateways still call
`AddReverseProxy().LoadFromConfig(...)` with `AddMmcaGateway` and
`AddServiceDiscoveryDestinationResolver`, the tables still hold 45 ADC routes over five clusters and
18 Store routes over three, and the HTTP version policy is still declared per cluster. Two groups of
statements in the Rationale and Trade-offs were corrected.

1. ADC's `RouteMapTests` summary of its auth-tight set now reads "The only three routes"
   (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs`, `AuthTightRoutePatterns`), so the
   2026-12-06 revision's live example no longer holds. The Rationale keeps it as a past example that
   was corrected by hand. The live example is now the conference label in the same file, "17 REST
   controllers + SessionSelection": its 18 counts the path prefixes listed directly under it,
   while `EventsController`
   and `EventLifecycleController`, for instance, share the `/Events` prefix. Earlier text said the
   label counts controllers.
2. The Rationale said a typo in a cluster name was a compile error before this decision and a 502
   after it, and the Trade-offs said the previous code would not have built with a misspelled
   cluster, a malformed path or a shadowing route. The earlier `MapForwarder` calls took the
   destination as a string literal, so a misspelled service name and a shadowing route both compiled.
   The malformed-path part of the old claim was right: `MapForwarder` declares its pattern parameter
   with `[StringSyntax("Route")]`, so ASP.NET Core's route analyzer reports a bad pattern as ASP0017,
   and `TreatWarningsAsErrors` (`Directory.Build.props` in both repositories) makes that a build
   failure. That check is lost with the move to JSON, and the Trade-offs now record it.
   With YARP 2.3.0, the version both consumers pin (`MMCA.ADC/Directory.Packages.props`,
   `MMCA.Store/Directory.Packages.props`), a route whose cluster id matches no cluster loads and
   answers 503 (`ProxyPipelineInitializerMiddleware`), and a malformed path is rejected by
   `PathValidator`, which fails the initial configuration load and so the host start. Both passages
   are corrected, and the Rationale no longer says that writing routes as C# bought no verification
   at all. The conclusion is unchanged: the route-map test is what makes the configuration table
   safe.
3. The code references in this ADR were re-checked against the source.

## Related
[ADR-008](008-service-extraction-topology.md) (amended: the Gateway keeps the route-to-service map it
was given, now expressed as configuration rather than as forwarder registrations),
[ADR-088](088-gateway-edge-responsibilities.md) (the other half of this wave: what the Gateway does to
a request passing through, as opposed to where it sends it, including the rate-limit bypasses that name
two of the routes this table declares),
[ADR-012](012-grpc-host-transport.md) (the per-host Kestrel profiles whose forwarding counterpart the
cluster version policy now declares beside the destination),
[ADR-009](009-resilience-and-recovery-objectives.md) (the `HttpResilienceDefaults.TotalRequestTimeout`
budget Store's missing activity timeout is being tied back to),
[ADR-084](084-stripe-webhook-ingress.md) and [ADR-039](039-live-channel-push.md) (the two catch-all
routes whose matching semantics deserve the most care in the move),
[ADR-015](015-architecture-fitness-functions.md) (the invariant-over-discipline posture the route-map
gate applies to a table that configuration would otherwise leave unchecked),
[ADR-058](058-runtime-conformance-suites-as-a-package.md) (the booted-host conformance model the
route-map test follows: assert against the running configuration, not against a reflection of the
source).
