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
moved them.

## Context
Before this record, both gateways built their route table by hand, in code. ADC made 26
`MapForwarder` calls and Store made 10. Neither host called `AddReverseProxy` or `LoadFromConfig`, and neither `appsettings.json` had
a `ReverseProxy` section at all: YARP was present only as its forwarder primitive. Destinations were
Aspire service-discovery names (`http://identity`, `http://conference`, `http://catalog` and so on)
resolved through `AddHttpForwarderWithServiceDiscovery`, which is the part of the arrangement that was
right and stays, now as `AddServiceDiscoveryDestinationResolver`
(`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:174`,
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:161`).

**The problem was not that the table was duplicated across deployment artifacts. It was that one table
was described three times inside one repository, and the three already disagreed.** ADC was the worked
example:

1. **The code** registered 15 conference forwarders.
2. **The comment above them** said 16.
3. **The test** pinned 23 of the 26 routes, leaving `/Sponsors`, `/CheckIns` and `/Points` unpinned,
   and its own doc comment described the set as "14 REST controllers + SessionSelection". The
   replacement test still names those three routes as the gap it exists to close
   (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs:32-34`).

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
references and waits for (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:364-367`,
`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:312-321`), and the bicep templates hold
`services__<name>__http__0` environment variables on the gateway container app
(`MMCA.ADC/infra/main.bicep:3579-3582`, `MMCA.Store/infra/main.bicep:2979-2981`). Both are **address
books**: service name to URL, with no mapping of paths to services. They answer "where does
`conference` resolve" and never "what reaches conference", so neither is a second route table and
neither should become one.

Per-route behavior was hand-written too, and that is where the two repositories had silently diverged.
ADC set `ForwarderRequestConfig.ActivityTimeout` from `Gateway:ForwarderActivityTimeoutSeconds`,
defaulted to `HttpResilienceDefaults.TotalRequestTimeout` plus 10 seconds, so 100 seconds against the
90-second client budget
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs:21`), plus a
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
Each gateway calls `AddReverseProxy().LoadFromConfig(builder.Configuration.GetSection("ReverseProxy"))`
and `MapReverseProxy()`, and the `MapForwarder` lists are deleted. ADC wires it at
`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:171-174` and maps it at `:236`; Store at
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:158-161` and `:193`. Routes and clusters live
in the gateway's own `appsettings.json`: 45 routes over five clusters for ADC (13 identity, 22
conference, 8 engagement, 2 notification, at
`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:82-351`, clusters from `:352`) and 18
routes over three clusters for Store (4 catalog, 9 identity, 5 sales, at
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:58-169`, clusters from `:170`). Destinations stay
Aspire service-discovery names, so nothing about ADR-008's transport-at-the-edge posture, the AppHost
wiring or the bicep address book changes: what changed is that the path-prefix-to-cluster mapping is
data rather than a sequence of calls.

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
`/hubs` in ADC (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:25`) and `/Payments` in Store
(`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:20`) to exempt them from the edge
limiter, and Store's AppHost gives the Stripe CLI the gateway's `/Payments/webhook` URL as its forward
target (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:109`). None of those settings decides
which service a path reaches. AppHost comments do describe it in prose: Store's says the Gateway routes
`/Payments/*` to Sales (`:230-232`), and ADC's ties `/hubs/notifications` to the Notification service
(`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:124-125`). Those comments route nothing, and like
every comment about the table they are ungated.

### 3. `RouteMapTests` is the drift gate, in both repositories
ADC's `RouteMapTests` is the enumeration of the configured table rather than a hand-typed parallel
list, and it covers every route rather than 23 of 26. A behavioral theory drives each pinned route
through the real proxy pipeline
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs:224-226`) with a recording fake
substituted for `IHttpForwarder` in the factory's test services (`:608`), and two completeness
facts read the host's loaded `IProxyConfig` and compare it against the same pinned table, so a route
or cluster added to `appsettings.json` without a corresponding expectation fails, and an expectation
with no route fails as well (`:258-259`, `:280-281`). That two-way check is what the previous one-way theory could not
do, and it is the reason a configuration table is safe to adopt: configuration is not compile-checked,
so the check has to be a test. `/Sponsors`, `/CheckIns` and `/Points` are pinned by it now.

Store gained the equivalent suite it had none of
(`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/RouteMapTests.cs:46`): all eighteen route prefixes are
pinned to their owning cluster (`:87-109`) and to its destination (`:116-143`, driven by the theory at
`:202-204` through the same recording forwarder, substituted at `:478`), with the forwarder budget
and the per-cluster version settings asserted separately (`:357-359`, `:377-379`, `:398-400`). **Updated
2026-08-27: Store's half is no longer one-way.** ADC's two completeness facts are ported, so the
loaded `IProxyConfig` is compared back against the pinned table in both directions: a route added to
`appsettings.json` with no matching entry fails (`:221-222`, the reasoning stated inline at
`:235-237`) and so does a cluster (`:305-306`). The same comparison now doubles as the drift gate on
the shared `MMCA.Common.Gateway` cluster profile, asserting that no cluster declares an activity
timeout of its own any more (`:326-330`).

### 4. The HTTP version policy is expressed in cluster configuration
Each cluster declares its own `HttpRequest` version and version policy beside the destination it
applies to, which is where [ADR-012](012-grpc-host-transport.md)'s per-host profile actually belongs:
the h2c-only hosts declare HTTP/2 with an exact version policy, and the mixed-endpoint hosts (ADC's
Notification, Store's Sales) state neither, keeping the version-negotiating default their traffic
needs: the SignalR websocket on ADC's Notification hub route, and HTTP/1.1-capable REST plus the
Stripe webhook on Store's Sales, which has no websocket route
(`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:139-143`). ADC's `identity`, `conference` and
`engagement` clusters carry `Version` with
`RequestVersionExact` (`appsettings.json:357-360`, `:366-369`, `:375-378`) and its two Notification
clusters carry no `HttpRequest` block at all (`:380-384`, `:385-389`); Store's `catalog` and `identity`
clusters carry them (`appsettings.json:172-175`, `:181-184`) and its `sales` cluster states neither
(`:189-193`).

Resolving that profile is the framework's job, not each host's. `GatewayClusterProfileConfigFilter` in
the `MMCA.Common.Gateway` package merges three sources per property rather than per block, so a cluster
that states one value keeps inheriting the rest: the cluster's own `HttpRequest`, then
`MmcaGateway:ClusterRequestOverrides[clusterId]`, then `MmcaGateway:ClusterRequestDefaults`
(`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/Configuration/GatewayClusterProfileConfigFilter.cs:59-74`,
precedence stated at `:9-17`). A `GatewayClusterRequestProfile` carries `Version`, `VersionPolicy`,
`ActivityTimeout` and `AllowResponseBuffering` (`.../MMCA.Common.Gateway/GatewaySettings.cs:97`, `:103`,
`:106`, `:109`), declared once in `ClusterRequestDefaults` (`:23`) and narrowed per cluster in
`ClusterRequestOverrides` (`:30`). The version pair is text rather than typed, so a mistyped value
fails at startup with a message naming the cluster instead of binding to a silent default (`:111-150`).
Whatever the merge resolves reaches the forwarder as stated: dropping one cluster to HTTP/1.1 is a
statement in that cluster's own profile, never a switch applied over the loaded table
(`GatewayClusterProfileConfigFilter.cs:18-22`). Both gateways declare their shared profile in that
section, ADC with the one-hour SignalR override its hub route needs
(`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:42-50`,
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:22-25`), so the effective per-cluster
policy is readable without opening `Program.cs` in either.

### 5. Store's timeout parity is fixed in the same move
Store's routes gain the activity timeout ADC already has, tied to the same
`HttpResilienceDefaults.TotalRequestTimeout` budget, expressed as configuration rather than as a
constructor argument. Store declares `"ActivityTimeout": "00:01:40"` exactly once, as
`MmcaGateway:ClusterRequestDefaults`
(`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:22-25`), and the shared cluster profile
of section 4 merges those 100 seconds into all three clusters, none of which states a timeout of its
own. ADC declares the same 100 seconds in the same place, with the one-hour override its hub cluster
needs (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:42-50`). The route-map test pins the
resolved value on every route
(`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/RouteMapTests.cs:57`, asserted at `:357-359`) and
pins the absence of any per-cluster declaration beside it (`:326-330`), so a cluster that reintroduced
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
  still an ungated description of the table, and it is drifting now. ADC's `RouteMapTests` summary
  of its auth-tight set reads "The only two routes that carry a tighter named rate-limiter policy"
  (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs:81`) above an array of three
  patterns, `/Auth/login`, `/Auth/register` and `/Auth/token` (`:94`), matching the three
  auth-tight routes in configuration
  (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:97`, `:104`, `:113`); the test pins the
  three, and nothing pins the word "two". The route-count descriptions agree with their tables.
  Store's `RouteMapTests` summary calls its theory data "The
  eighteen routes the ReverseProxy section declares"
  (`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/RouteMapTests.cs:112`) above a table of 18
  entries (`:116-143`). ADC's `RouteMapTests` label ("17 REST controllers + SessionSelection")
  heads a conference block of 22 entries (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs:178-207`),
  matching the 22 conference routes in configuration
  (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:164-305`, interleaved with identity and
  engagement entries): 18 entries follow the label directly (`:179-196`), and the other four sit
  under the upload comment (`:198-200`), the feature-flag comment that also covers the
  audit-history route (`:202-204`) and the MCP comment (`:206-207`), so the label counts
  controllers rather than routes. Store's gateway comment describing the `ReverseProxy` section as
  "eighteen routes, three clusters" (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:127`)
  agrees with its table of 18 routes
  (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:58-169`), and ADC's "Five clusters"
  comment (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:15`) with its five. Store's comment
  agrees because it was corrected by hand as the table grew; ADC's has read "Five clusters" since
  it was written and agrees because the cluster count has not moved. Neither is held there by
  anything: the gate pins the table, never the prose describing it, so the gap stays open, as the
  auth-tight summary shows.
- **A route table is data, and data belongs in configuration.** Nothing in a forwarder registration is
  a decision the compiler can check anyway: the path is a string, the destination is a string, the
  cluster name is a string. Writing them as C# buys a build step and no verification.
- **Naming the AppHost and bicep as address books prevents the wrong fix.** The instinct on hearing
  "the route table is duplicated" is to unify the AppHost, bicep and the gateway. That would put path
  prefixes into deployment templates, which is the actual multiple-descriptions problem this record is
  trying not to create.
- **Configuration without a test would be worse than code.** A typo in a cluster name was a compile
  error before and is a runtime 502 now. The gate is what makes the trade net-positive, which
  is why it is part of the decision and not a follow-up.
- **Per-destination policy belongs beside the destination.** An HTTP version policy that lives in the
  argument list of one of 26 calls is invisible; the same policy on the cluster is one line under the
  service it describes, and ADR-012's profiles become readable as configuration rather than inferable
  from argument omissions.
- **Folding the Store timeout in keeps the parity fix from being lost.** It is a two-line difference
  that has survived several sweeps precisely because nothing put the two tables side by side.

## Trade-offs
- **The compiler stopped helping.** A misspelled cluster reference, a malformed path pattern or a route
  that shadows another is a runtime failure, discovered as a 404 or a 502, where the previous code would
  not have built. The route-map test is the only thing standing in that gap, so its coverage is now
  load-bearing in a way it never was.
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
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewayReverseProxyExtensions.cs:119-126`). Only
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
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs:146-164`); the example is now Store's
"ten routes, three clusters" comment (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:115`)
over 15 configured routes. Section 4 no longer attributes websocket traffic to Store's Sales cluster,
which keeps the negotiating default for HTTP/1.1-capable REST and the Stripe webhook
(`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:127-131`). Stale citations were re-anchored:
both gateways' `Program.cs` wiring and `MapReverseProxy`, both route and cluster tables and the shared
`MmcaGateway` profile in `appsettings.json`, both AppHost gateway blocks, both bicep gateway address
books, and both `RouteMapTests` suites.

## Revision (2026-10-06)
- No decision and no current-state statement changed: the AppHost blocks still hold only
  `WithReference` and `WaitFor` ordering, and both bicep gateway address books still carry bare
  `http://<app>` destinations with no path prefix.
- Anchors were re-verified against current source and re-anchored where they had moved: ADC gateway
  wiring (`Program.cs:148-151`) and `MapReverseProxy` (`:234`), both AppHost gateway blocks, and both
  bicep gateway address books. Store gateway `Program.cs` citations still hold.

## Revision (2026-10-07)
Re-verified against current source. No decision changed: the AppHost gateway blocks still hold no
route or path data, only `WithReference`, `WaitFor` ordering and endpoint and health wiring
(`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:348-359`,
`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:307-315`), and the bicep gateway address books still carry bare
`http://<app>` destinations with no path prefix. One current-state statement moved: the Rationale's
example of an ungated comment drifting from the table no longer holds for Store.

1. Store's gateway comment now describes the `ReverseProxy` section as "fifteen routes, three
   clusters" (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:115`), which agrees with its 15
   configured routes. The Rationale now records both consumers' labels as agreeing by hand-correction
   rather than by any gate, so the comment half of the drift stays ungated.
2. Anchors re-verified against current source: the ADC AppHost gateway block
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:348-356`) and the ADC bicep gateway address
   book (`MMCA.ADC/infra/main.bicep:2468-2471`) are re-pointed in the Context; the Store AppHost
   (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:307-313`) and Store bicep
   (`MMCA.Store/infra/main.bicep:1943-1945`) anchors still hold.

## Revision (2026-10-21)
Re-verified against current source. No decision and no current-state statement changed: both AppHost
gateway blocks still hold only `WithReference`, `WaitFor` ordering and endpoint and health wiring with
no route or path data, both bicep gateway address books still carry bare `http://<app>` destinations
with no path prefix, ADC's `identity`, `conference` and `engagement` clusters still declare `Version`
2.0 with `RequestVersionExact`, and neither Notification cluster declares an `HttpRequest` block.
Only anchors moved.

1. Anchors re-verified against current source: the ADC AppHost gateway block
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:353-361`, with endpoint and health wiring
   at `:362-364`), the Store AppHost gateway block
   (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:327-333`, the block ending at `:360`),
   the ADC bicep gateway address book (`MMCA.ADC/infra/main.bicep:2624-2627`, inside `gatewayApp`
   at `:2556`), the Store bicep gateway address book (`MMCA.Store/infra/main.bicep:2037-2039`, inside
   `gatewayApp` at `:1966`), the ADC route table
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:80-261`), the ADC h2c cluster
   `HttpRequest` blocks (`:267-270`, `:276-279`, `:285-288`) and the two Notification clusters
   (`:290-294`, `:295-299`). The 2026-10-07 revision's statement that the Store AppHost and Store
   bicep anchors still held is superseded by these.

## Revision (2026-10-26)
Re-verified against current source. No decision and no current-state statement changed: both
gateways still call `AddReverseProxy().LoadFromConfig(...)` with `AddMmcaGateway` and
`AddServiceDiscoveryDestinationResolver`, both AppHost gateway blocks still hold only `WithReference`,
`WaitFor` ordering and endpoint and health wiring with no route or path data, both bicep gateway
address books still carry bare `http://<app>` destinations with no path prefix, Store's gateway
comment still reads "fifteen routes, three clusters", and `HttpResilienceDefaults.TotalRequestTimeout`
is still 90 seconds, so the 100-second `ActivityTimeout` (`00:01:40`) still sits 10 seconds above it
(`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:45`,
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:24`). Only anchors moved.

1. Anchors re-verified against current source: ADC gateway wiring
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:154-157`, resolver at `:157`) and
   `MapReverseProxy` (`:240`); Store gateway wiring
   (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:144-147`, resolver at `:147`) and
   `MapReverseProxy` (`:179`); Store's "fifteen routes, three clusters" comment (`:121`) and its Sales
   mixed-profile explanation (`:133-137`); the ADC AppHost gateway block
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:354-362`, endpoint and health wiring at
   `:363-365`); the Store AppHost gateway block
   (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:329-335`); the ADC bicep gateway address
   book (`MMCA.ADC/infra/main.bicep:2660-2663`, inside `gatewayApp` at `:2592`); the Store bicep
   gateway address book (`MMCA.Store/infra/main.bicep:2043-2045`, inside `gatewayApp` at `:1972`);
   and `TotalRequestTimeout`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs:22`). The
   2026-10-21 revision's AppHost and bicep anchors are superseded by these.

## Revision (2026-10-28)
Re-verified against current source. No decision and no current-state statement changed: Store's
gateway still calls `AddReverseProxy().LoadFromConfig(...)` with `AddMmcaGateway` and
`AddServiceDiscoveryDestinationResolver`, its comment still reads "fifteen routes, three clusters",
its sales cluster still states no version pair, both bicep gateway address books still carry bare
`http://<app>` destinations with no path prefix, and ADC's `RouteMapTests` factory still replaces
`IHttpForwarder` with the recording fake. Only anchors moved.

1. Anchors re-verified against current source: Store gateway wiring
   (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:148-151`, resolver at `:151`) and
   `MapReverseProxy` (`:183`); Store's "fifteen routes, three clusters" comment (`:124`); the Sales
   cluster-profile explanation cited in section 4 (`:136-140`, with the Sales mixed-profile health
   probe explanation at `:112-120`); the ADC bicep gateway address book
   (`MMCA.ADC/infra/main.bicep:2657-2660`); the Store bicep gateway address book
   (`MMCA.Store/infra/main.bicep:2044-2046`); and the ADC `IHttpForwarder` replacement
   (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs:502-503`). The ADC gateway
   wiring (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:154-157`) and `MapReverseProxy`
   (`:240`) anchors still hold. The 2026-10-26 revision's Store `Program.cs` and bicep anchors are
   superseded by these.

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
   conference, 8 engagement, 2 notification;
   `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:80-347`) and Store 18 over its three (4
   catalog, 9 identity, 5 sales; `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:52-162`).
   Section 1, section 3 and the Trade-offs carry the new counts; the earlier Status sentences that
   name 33 and 15 stay as dated record.
2. Store's gateway comment now reads "eighteen routes, three clusters"
   (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:127`) and still agrees with its table,
   but Store's `RouteMapTests` summary still says "fifteen routes" over 18 entries
   (`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/RouteMapTests.cs:112`, `:116-142`). ADC's
   conference label "17 REST controllers + SessionSelection" heads a block of 22 entries, 18
   directly beneath it and four under the upload, feature-flag (covering audit history too) and
   MCP comments (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs:168-197`). The
   Rationale now cites the Store summary as the live example; all three descriptions remain
   ungated.
3. Neither AppHost writes its gateway block as inline `WithReference` and `WaitFor` lines any more:
   each is one `WithMmcaGateway(6001, ...)` call naming the services the gateway references and
   waits for (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:358-361`,
   `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:311-320`). The Context says so; the
   address-book principle is unchanged.
4. Anchors re-verified against current source: ADC gateway wiring
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:166-169`, resolver at `:169`) and
   `MapReverseProxy` (`:231`); Store gateway wiring
   (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:154-157`, resolver at `:157`),
   `MapReverseProxy` (`:189`) and its Sales cluster-profile explanation (`:139-143`, the downstream
   health probe explanation at `:99-123`, its Sales paragraph at `:115-123` and the
   `AddGatewayDownstreamHealthChecks` call at `:124`); the ADC cluster `HttpRequest` blocks (`appsettings.json:353-356`,
   `:362-365`, `:371-374`) and Notification clusters (`:376-380`, `:381-385`) and the ADC
   `MmcaGateway` profile (`:42-50`); the Store cluster blocks (`appsettings.json:165-168`,
   `:174-177`, `:182-186`); `TotalRequestTimeout`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs:21`);
   `GatewayClusterRequestProfile` (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewaySettings.cs:87`,
   `:93`, `:96`, `:99`, parse errors at `:105-140`); ADC `RouteMapTests` (theory `:214-216`,
   completeness facts `:248-249` and `:270-271`, `IHttpForwarder` replacement `:575`); Store
   `RouteMapTests` (pinned tables `:87-108` and `:116-142`, theory `:202-204`, completeness facts
   `:221-222` and `:283-284`, per-cluster timeout absence `:304-307`, timeout, h2c and Sales
   theories `:335-337`, `:355-357`, `:376-378`, `IHttpForwarder` replacement `:456`); and the bicep
   gateway address books (`MMCA.ADC/infra/main.bicep:2967-2970`, inside `gatewayApp` at `:2899`;
   `MMCA.Store/infra/main.bicep:2394-2396`). The 2026-10-26 and 2026-10-28 revisions' anchors are
   superseded by these.

## Revision (2026-12-06)
Re-verified against current source. No decision changed: both gateways still call
`AddReverseProxy().LoadFromConfig(...)` with `AddMmcaGateway` and
`AddServiceDiscoveryDestinationResolver`, the tables still hold 45 ADC routes over five clusters (13
identity, 22 conference, 8 engagement, 2 notification) and 18 Store routes over three (4 catalog, 9
identity, 5 sales), ADC's `identity`, `conference` and `engagement` clusters still declare `Version`
2.0 with `RequestVersionExact` while neither Notification cluster declares an `HttpRequest` block,
Store's `sales` cluster still states no version pair, `HttpResilienceDefaults.TotalRequestTimeout` is
still 90 seconds
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs:21`) under the
shared 100-second `ActivityTimeout`, and the AppHost and bicep still hold address books with no path
data. One current-state statement moved.

1. Store's `RouteMapTests` summary now reads "The eighteen routes the ReverseProxy section declares"
   over its 18 entries (`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/RouteMapTests.cs:112`,
   `:116-143`), so the 2026-11-23 revision's live example no longer holds. The route and cluster
   counts agree: Store's gateway comment says "eighteen routes, three clusters"
   (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:127`), ADC's says "Five clusters"
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:15`), and ADC's conference label still
   counts controllers over a 22-entry block. A different counted comment does disagree: ADC's
   `RouteMapTests` summary calls its auth-tight set "The only two routes"
   (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs:81`) over three patterns (`:94`)
   and three configured auth-tight routes
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:97`, `:104`, `:113`). The Rationale
   now cites it as the live example of the ungated comment half.
2. Anchors re-verified against current source: ADC gateway wiring
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:171-174`, resolver at `:174`) and
   `MapReverseProxy` (`:236`); Store gateway wiring
   (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:158-161`, resolver at `:161`) and
   `MapReverseProxy` (`:193`); the ADC route table
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:82-351`, clusters from `:352`), its
   conference routes (`:164-305`), its h2c cluster `HttpRequest` blocks (`:357-360`, `:366-369`,
   `:375-378`) and Notification clusters (`:380-384`, `:385-389`); the Store route table
   (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:58-169`, clusters from `:170`) and
   its cluster blocks (`:172-175`, `:181-184`, `:189-193`); `GatewayClusterRequestProfile`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewaySettings.cs:88`, `:94`, `:97`, `:100`,
   `ClusterRequestDefaults` `:23`, `ClusterRequestOverrides` `:30`, parse errors at `:102-141`); the
   ADC AppHost gateway block (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:364-367`); the
   bicep gateway address books (`MMCA.ADC/infra/main.bicep:3483-3486`, inside `gatewayApp` at
   `:3415`; `MMCA.Store/infra/main.bicep:2927-2929`, inside `gatewayApp` at `:2856`); ADC
   `RouteMapTests` (conference block `:178-207`, theory `:224-226`, completeness facts `:258-259`
   and `:280-281`, `IHttpForwarder` replacement `:608`); and Store `RouteMapTests` (pinned tables
   `:87-109` and `:116-143`, route completeness reasoning `:235-237`, cluster completeness
   `:305-306`, per-cluster timeout absence `:326-330`, timeout, h2c and Sales theories `:357-359`,
   `:377-379`, `:398-400`, `IHttpForwarder` replacement `:478`). The 2026-11-23 revision's anchors
   are superseded by these.

## Revision (2026-12-08)
Re-verified against current source. No decision and no current-state statement changed: both
gateways still call `AddReverseProxy().LoadFromConfig(...)` with
`AddServiceDiscoveryDestinationResolver` and `MapReverseProxy`, both `ReverseProxy` tables and the
shared `MmcaGateway` profiles sit where the 2026-12-06 revision cites them,
`HttpResilienceDefaults.TotalRequestTimeout` is still 90 seconds under the shared 100-second
`ActivityTimeout`, and both bicep gateway address books still carry bare `http://<app>` destinations
with no path prefix. Only the ADC bicep anchors moved.

1. Anchors re-verified against current source: the ADC bicep gateway address book
   (`MMCA.ADC/infra/main.bicep:3502-3505`, inside `gatewayApp` at `:3434`), re-pointed in the
   Context. The ADC and Store gateway wiring (`Program.cs:171-174`, `:236`; `Program.cs:158-161`,
   `:193`), both AppHost `WithMmcaGateway` calls
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:367`,
   `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:320`), the Store bicep address book
   (`MMCA.Store/infra/main.bicep:2927-2929`), `GatewaySettings` (`:23`, `:30`, `:88`, `:94`, `:97`,
   `:100`) and both `RouteMapTests` anchors still hold. The 2026-12-06 revision's ADC bicep anchors
   are superseded by these.

## Revision (2026-12-18)
Re-verified against current source. No decision changed: both gateways still call
`AddReverseProxy().LoadFromConfig(...)` with `AddMmcaGateway` and
`AddServiceDiscoveryDestinationResolver`, the tables still hold 45 ADC routes over five clusters and
18 Store routes over three, `HttpResilienceDefaults.TotalRequestTimeout` is still 90 seconds under the
shared 100-second `ActivityTimeout`, and both bicep gateway address books still carry bare
`http://<app>` destinations with no path prefix. Two statements moved.

1. The Trade-offs said one framework transform exists. `AddMmcaGateway` installs three by default:
   `GatewayTraceHeaderTransformProvider`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewayReverseProxyExtensions.cs:119`), which
   stamps the route and cluster; `GatewayBypassHeaderTransformProvider` (`:120`), which removes the
   edge limiter's trusted-caller and synthetic-traffic headers; and
   `GatewayTenantHeaderTransformProvider` (`:123-126`), which removes the client's tenant header
   (`Tenancy:HeaderName`, default `X-Tenant-Id`) unless `MmcaGateway:ForwardTenantHeader` is true
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewaySettings.cs:59`, false by default). The
   tenant removal is recorded under 1.342.0 (`MMCA.Common/CHANGELOG.md:108`), both consumers pin
   1.346.0 (`MMCA.ADC/Directory.Packages.props:186`, `MMCA.Store/Directory.Packages.props:45`), and
   neither gateway's `appsettings.json` sets the opt-out. The Trade-offs also no longer say ADR-088
   declines header transforms as such: it declines path rewriting, body rewriting and response
   shaping, and accepts these three header-only transforms.
2. Section 2 said `ReverseProxy` configuration is the only place a path prefix appears. What it
   exclusively owns is the mapping from prefix to cluster, and the section now says so, naming the
   rate-limit bypass prefixes and Store's Stripe CLI forward target as paths that appear elsewhere
   without routing anything, and the AppHost comments that describe a route in prose. The Context's
   description of the AppHost and bicep as holding no path prefix anywhere is narrowed the same way:
   they hold no mapping of paths to services, though bicep alert queries also name gateway paths
   (`MMCA.ADC/infra/main.bicep:495`, `:988`; `MMCA.Store/infra/main.bicep:410`, `:771`).
3. Anchors re-verified against current source: `GatewayClusterRequestProfile`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewaySettings.cs:97`, `:103`, `:106`, `:109`,
   parse errors at `:111-150`); the Store AppHost gateway block
   (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:312-321`); and the bicep gateway address
   books (`MMCA.ADC/infra/main.bicep:3579-3582`, inside `gatewayApp` at `:3511`;
   `MMCA.Store/infra/main.bicep:2979-2981`, inside `gatewayApp` at `:2908`). The 2026-12-06 and
   2026-12-08 revisions' anchors for these are superseded.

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
