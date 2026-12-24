# ADR-138: MCP Endpoint Over Module Queries (Opt-In, Read-Only, Governed Per Tool)

## Status
Accepted (2026-11-07). Ships in the MMCA.Common release after v1.277.0 as a new package,
`MMCA.Common.Mcp`, the framework's 27th (`MMCA.Common/FACTS.md:20`, `:32`). Off unless a host calls
both registration methods and sets `Mcp:Enabled`.
Revised 2026-11-08 (MMCA.Common v1.281.0): a machine client's token now satisfies permissioned tools
for server-to-server callers, OAuth 2.1 for desktop clients stays deferred, and ADC's tools are
scoped to one event with a `list_events` tool. See the Revision (2026-11-08) at the end.
Revised 2026-11-08 (MMCA.Common v1.282.0): a tool now declares `[McpToolPublic]` or `[McpToolPermission]`, enforced at test time; the runtime rule is unchanged. See the Revision (2026-11-08, access declaration) at the end.
Revised 2026-11-17 (MMCA.Common v1.300.0): the `mcp` policy no longer sits beside a `UserPolicy`, which was removed with `FixedPolicy` because no consumer named them; `auth-ip` and `mcp` are the only named rate-limit policies, and the rate-limit anchors are refreshed. See the Revision (2026-11-17) at the end.
Revised 2026-11-23: `MapCommonMcp` now refuses startup when a registered tool declares neither access attribute (MMCA.Common v1.313.0), so the declaration is enforced at startup as well as by the test, superseding the 2026-11-08 test-time-only sentence above; `McpHiddenText` is public with a `Strip` for tool results (v1.315.0); ADC has adopted the endpoint and wraps speaker-written result text as untrusted. See the Revision (2026-11-23) at the end.
Revised 2026-12-05 (MMCA.Common v1.335.0): the per-tool limit counts on the shared limiter when rate limiting is distributed, and ADC's two list tools report how many rows matched and whether the answer was capped. See the Revision (2026-12-05) at the end.
Revised 2026-12-06: the endpoint and per-tool limits share one caller key that limits a caller with no user and no address in one shared bucket instead of failing open (MMCA.Common v1.328.0), the hidden-text rule also refuses variation selectors (v1.328.0), `wellknown` is now a third named rate-limit policy (v1.332.0), the SDK version is described as held by lock files rather than pinned exactly, and anchors are refreshed. See the Revision (2026-12-06) at the end.
Revised 2026-12-08 (MMCA.Common v1.341.0): Common's own build declares and locks the MCP SDK at 2.4.1 (ADC's committed lock file on `main` still resolves 2.4.0 until it moves to that release), and anchors are refreshed. See the Revision (2026-12-08) at the end.
Revised 2026-12-18: with MMCA.Common v1.343.0 the endpoint and per-tool limits count per instance during a Redis fault instead of failing open, each tool call the governance filter handles leaves an audit line and a count, the global limiter meters anonymous callers too by default, ADC resolves SDK 2.4.1, the tools are described as reading through entity query services as well as query handlers, and anchors are refreshed. See the Revision (2026-12-18) at the end.
Revised 2026-12-24 (MMCA.Common v1.353.0): ADC's tools and its REST controllers take their public rows from one class, and a tool's read through an entity query service is named and timed; see the Revision (2026-12-24).

## Context
AI clients (Claude Code, Claude Desktop, any Model Context Protocol client) can query an application
through tools a server exposes. A consumer that wants to offer its data to such a client had no
framework surface for it: there was no MCP endpoint, and nothing that governs which tool a caller may
see or call, how often, or what a tool's description says to the model that reads it.

Four forces shaped the decision:

- **Vendor SDKs stay out of the core.** [ADR-134](134-cloud-neutral-core-vendor-adapters.md) keeps
  third-party SDKs in adapter packages a host opts into, and [ADR-120](120-governed-chat-client-boundary.md)
  does the same for the AI boundary. The official MCP C# SDK is such a dependency.
- **The read path already exists and is governed.** Every module exposes its reads through entity
  query services and through query handlers behind the decorator pipeline
  ([ADR-014](014-cqrs-decorator-pipeline.md)), where authorization, caching, validation and timeouts
  already apply. A second read path beside them would need its own copy of those rules.
- **A description is an instruction.** A model reads tool, parameter and server descriptions as
  guidance. Text a reviewer cannot see in a diff (zero-width and bidirectional control characters,
  Unicode tag characters, variation selectors, an HTML comment) is a way to put instructions in front
  of the model that no review would approve.
- **Access tokens are short-lived.** The default access-token lifetime is 15 minutes
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs:97`), so a token pasted
  into an MCP client's configuration stops working almost at once. Public data needs no token at all;
  anything permissioned needs a client that can refresh.

## Decision
**An opt-in Presentation package wraps the official SDK, exposes read-only tools over the existing
module queries, governs each tool by configuration, permission and rate limit, and audits the calls.
Startup is refused when any description hides text or any tool leaves its access undeclared.**

1. **One package, the only reference to the SDK.** `MMCA.Common.Mcp` sits under `Source/Presentation`,
   references `MMCA.Common.API` and `ModelContextProtocol.AspNetCore`
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/MMCA.Common.Mcp.csproj:11-12`), at version 2.5.0
   on `net11.0` and 2.4.1 on `net10.0` (`MMCA.Common/Directory.Packages.props:183`, `:70`, `:58`), which the committed lock files
   (`MMCA.Common/Directory.Build.props:20`) plus the CI locked-mode restore
   (`MMCA.Common/.github/workflows/ci.yml:149`, `release.yml:117`) hold for the repo's own build, and is in the solution
   (`MMCA.Common/MMCA.Common.slnx:28`). No other framework package references it.
2. **Two calls opt a host in.** `builder.AddCommonMcpServer(options => ...)`
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs:52`) binds the `Mcp`
   section with `ValidateOnStart` (`:57-63`; `McpSettings.cs:22`) and, only when `Mcp:Enabled` is true
   (`:65-68`; `McpSettings.cs:25`, default false), registers the SDK server with the stateless
   streamable HTTP transport (`:77-78`), the two governance filters (`:79-83`) and the tool classes the
   host names, by type (`CommonMcpOptions.ToolTypes`, `:87`) or by assembly
   (`CommonMcpOptions.ToolAssemblies`, `:89-92`; `CommonMcpOptions.cs:12`, `:15`).
   `app.MapCommonMcp()` (`:114`) maps `/mcp` (`DefaultPath`, `:41`) anonymous at the HTTP layer with
   the `mcp` rate-limit policy (`:134-136`). With MCP disabled nothing is mapped, so the path answers 404
   (`:105-106`, `:119-128`); with `Mcp:Enabled` true but `AddCommonMcpServer` never called, the host
   refuses to start (`:123-124`).
3. **Tools are read-only wrappers over the module's queries.** A tool is a static
   `[McpServerToolType]` class in the module's API project, each method
   `[McpServerTool(ReadOnly = true)]` with a `[Description]`, reading through the same entity query
   services and query handlers the HTTP endpoints use. A tool that injects a query handler gets the
   decorator pipeline exactly as a request does, which is the pattern the package documents
   (`McpHostingExtensions.cs:20-26`); a read through `IEntityQueryService` is not a handler and is not
   decorated, on either path, though it is named and timed (Revision (2026-12-24)). ADC's tools use both
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Mcp/ConferenceMcpReader.cs:55-61`). The
   package offers no write tools, resources or prompts, and the server never calls a model.
4. **Per-tool governance through the SDK's request filters**
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolGovernance.cs:15-22`):
   - **Enable.** `Mcp:Tools:<name>:Enabled` (default true, `McpToolSettings.cs:10`; tool names matched
     ignoring case, `McpSettings.cs:31`). A disabled tool is dropped from `tools/list` (`:39`) and a
     call to it is refused with `Mcp.ToolUnavailable` (`:96-99`).
   - **Permission.** An optional `[McpToolPermission("area:capability")]` on the tool method
     (`McpToolPermissionAttribute.cs:11`) is checked through `IAuthorizationService` against the same
     `perm:` policy `[HasPermission]` resolves (`McpToolGovernance.cs:169-184`;
     `MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/PermissionPolicy.cs:12`, `:17`), so a
     role grant or a direct permission claim admits the caller exactly as on the module's HTTP endpoint.
     A tool without the attribute is public at runtime (`McpToolGovernance.cs:171-174`), and must carry
     `[McpToolPublic]` instead or the endpoint refuses to start (point 6). A caller who lacks the permission, or is not signed in, does
     not see the tool in `tools/list` (`:41`) and is refused with `Mcp.Forbidden` (`:102-106`).
   - **Rate.** `Mcp:Tools:<name>:PermitsPerMinute` (`McpToolSettings.cs:19`; validated to be 1 or more,
     `McpHostingExtensions.cs:60-62`) limits one caller per tool, keyed exactly as the endpoint-wide
     `mcp` policy keys it (`McpToolGovernance.cs:187-188`): user id, else identity name, else the client
     address key (IPv6 masked to /64), else one shared `__unattributable-mcp-caller` bucket
     (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/McpCallerKey.cs:26`, `:32-36`), in
     a one-minute window with no queue, each partition built by the same factory as the `mcp` policy
     (`McpToolRateLimiter.cs:14-23`, `:38-46`;
     `WebApplicationBuilderExtensions.RateLimiting.cs:241-301`), so with `RateLimiting:Distributed` and
     a registered Redis client every replica counts against one shared allowance. During a Redis fault
     each instance counts on its own instead of failing open (`McpToolRateLimiter.cs:46`;
     `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RedisFixedWindowRateLimiter.cs:210`,
     `:232-239`). The call after the limit is refused with `Mcp.RateLimited`
     (`McpToolGovernance.cs:108-117`).
   - **Refusals are tool results, not exceptions.** Each is an `IsError` result whose text carries the
     code (`:192-196`), so the model reads it and stops rather than retrying blindly. The filtered
     `tools/list` is marked private to the caller (`:49-50`), since it depends on who asked.
   - **Audit.** The `tools/call` filter records each call it refuses or passes to a tool
     (`McpToolGovernance.cs:65-86`): one log line under the `MMCA.Common.Mcp.ToolCalls` category
     (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolAudit.cs:34`), Information when the tool
     completed and Warning for a tool error, an exception or a refusal (`:103-110`), and one
     `mmca.mcp.tool.calls` count tagged by tool and outcome (`:50-53`, `:94-98`) on the
     `MMCA.Common.Mcp` meter the Aspire service defaults export
     (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:71`). The caller is the
     user id claim, or `anonymous` (`McpToolAudit.cs:58-61`); arguments are never logged, and a name
     the endpoint does not serve is recorded as `(unregistered)` (`:37`). A request a rate
     limiter answers with 429, the global one or the endpoint-wide `mcp` policy, never reaches the
     filter, so it leaves no audit line.
   - The filters read `IOptionsMonitor<McpSettings>.CurrentValue` on every request
     (`McpToolGovernance.cs:35`, `:64`), and a changed permit count starts a fresh window
     (`McpToolRateLimiter.cs:35-41`).
5. **The endpoint is metered as a whole too.** `AddCommonRateLimiting` registers the `mcp` policy beside
   the global limiter (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:459`,
   global limiter `:454-455`), and `MapCommonMcp` requires it on the mapped endpoint
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs:136`): one bucket per
   caller as `McpCallerKey` keys it, the same key the per-tool limit uses
   (`WebApplicationBuilderExtensions.RateLimiting.cs:164-172`), at
   `RateLimiting:McpPermitLimit` requests per minute (default 60, `[Range(1, 1_000_000)]`,
   `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:42-43`), so an
   anonymous caller of a public tool is metered. By default the global limiter meters that caller too,
   per client address ([ADR-019](019-rate-limiting.md);
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:53-83`).
   Where a host sets `RateLimiting:AnonymousPermitLimit` to 0, as ADC's Conference service does behind
   its gateway (`MMCA.ADC/infra/main.bicep:3083`), the `mcp` policy is the service's only
   endpoint-wide limit on an anonymous MCP caller. It counts per instance during a Redis fault, as the
   per-tool limit does (`WebApplicationBuilderExtensions.RateLimiting.cs:172`). A caller with no user
   and no remote address does not escape the limit: it shares the one unattributable bucket
   (`:159-163`; `McpCallerKey.cs:26`), unlike the `auth-ip` policy, which still gives an unknown IP
   no limiter (`WebApplicationBuilderExtensions.RateLimiting.cs:331-332`).
6. **Startup refuses hidden text (R023) and undeclared access.** Before mapping, `MapCommonMcp` runs
   `ToolDescriptionInspector.ThrowIfHiddenText` over the server instructions, title and description, and
   over every tool's name, title, annotation title, description and each string of its input and output
   schema, where parameter descriptions live
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/ToolDescriptionInspector.cs:25-93`,
   `McpHostingExtensions.cs:131`). The checks live in the public `McpHiddenText` class
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHiddenText.cs:7-10`, `Find` at `:27-44`),
   whose character rule is the linked internal source `MMCA.Common/Source/Build/Text/InvisibleText.cs`
   (`MMCA.Common.Mcp.csproj:20`): a tag character U+E0000 to U+E007F (`InvisibleText.cs:112`), a
   Unicode format character (category Cf: zero-width characters, bidi controls, `:117`), a variation
   selector (U+FE00 to U+FE0F, U+E0100 to U+E01EF) other than one U+FE0E or U+FE0F directly after a
   possible emoji base (`:128`, `:131`): any non-ASCII symbol of category So or Sm, a keycap base
   (`#`, `*`, `0` to `9`) or one of four punctuation emoji, a deliberate superset of the emoji bases
   (`:133-143`), or an HTML comment opener `<!--` (`McpHiddenText.cs:22`) fails startup with
   a message naming each location (`ToolDescriptionInspector.cs:54-57`). Visible text, accented
   letters and emoji included, passes
   (`MMCA.Common/Tests/Presentation/MMCA.Common.Mcp.Tests/ToolDescriptionInspectionTests.cs:79-82`).
   It then runs `McpToolGovernance.ThrowIfAccessUndeclared` (`McpHostingExtensions.cs:132`;
   `McpToolGovernance.cs:129-146`), which fails startup with a message naming every registered tool
   that carries neither `[McpToolPermission]` nor `[McpToolPublic]`.
7. **Authentication: public tools anonymous, permissioned tools bearer.** The endpoint allows anonymous
   callers; a permissioned tool is listed and callable only for a caller the host's bearer handler signed
   in with that permission, so `UseAuthentication` must run before the endpoint, as it does for
   controllers (`McpHostingExtensions.cs:27-32`). Programmatic clients that refresh their own tokens
   suit permissioned tools; a long-lived personal token or an OAuth 2.1 authorization server is not
   offered (see Alternatives).

The package's own tests pin the governance end to end over a test host: a public tool callable
without a token, a disabled tool absent and refused, a permissioned tool hidden and refused without the
permission and callable with it, the per-tool limit, and 404 when disabled
(`MMCA.Common/Tests/Presentation/MMCA.Common.Mcp.Tests/McpGovernanceTests.cs:19`, `:34`, `:52`, `:66`,
`:81`, `:102`), and the hidden-text refusal for tool, parameter and server descriptions
(`ToolDescriptionInspectionTests.cs:24`, `:42`, `:56`).

## Rationale
- **Tools over the module's own queries keep one governed read path.** Authorization, caching and
  validation are already decided per query handler; a tool that calls the handler inherits them
  instead of restating them, and one that reads through an entity query service uses the service the
  HTTP endpoint uses. ADC's tools always read what an anonymous visitor of those endpoints sees,
  whoever the caller is
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Mcp/ConferenceMcpReader.cs:21-32`).
- **A separate package keeps the SDK where ADR-134 puts vendor code.** A host that never offers MCP takes
  no MCP dependency, and an SDK major version (1.x to 2.x within a year) is one package's deliberate
  upgrade rather than every consumer's.
- **Governance by configuration lets an operator act without a release.** Disabling a tool or lowering
  its limit is a configuration change; hiding what a caller cannot call keeps `tools/list` from
  advertising work that would only fail.
- **Refusing startup is the only point a hidden instruction can be stopped for certain.** Once a tool
  is listed, the model has read its description. A check at map time fails the deploy instead.
- **Anonymous public tools match the data.** The intended first tools wrap reads that are already
  anonymous on HTTP; requiring a token for them would add friction without adding protection.

## Trade-offs
- **A new public surface per consumer that opts in.** Mitigated by read-only tools, the per-tool and
  endpoint limits, and anonymous access limited to data already public over HTTP; it is still one more
  endpoint to monitor.
- **The per-tool limit is shared only when rate limiting is distributed.** `McpToolRateLimiter` counts
  where the `mcp` policy counts (`McpToolRateLimiter.cs:14-23`): on the shared Redis counters when
  `RateLimiting:Distributed` is on and a Redis client is registered, otherwise in memory, where N
  replicas allow up to N times `PermitsPerMinute` per caller
  (`WebApplicationBuilderExtensions.RateLimiting.cs:241-301`). During a Redis fault both limits are
  counted per instance, so the same N-times bound applies until Redis recovers
  (`McpToolRateLimiter.cs:46`; `WebApplicationBuilderExtensions.RateLimiting.cs:172`).
- **Anonymous callers behind one address share a bucket.** The caller key falls back to the client
  address, so users behind one NAT, or on one IPv6 /64, share a public tool's limit and the endpoint
  limit, and every caller with no user and no remote address shares the one
  `__unattributable-mcp-caller` bucket (`McpCallerKey.cs:26`, `:32-36`).
- **Permissioned tools need a refreshing client.** With 15-minute access tokens, a desktop client
  configured with a pasted token works for minutes. That is the cost of deferring a long-lived credential.
- **The description check is a denylist of hidden forms.** It stops text a reviewer cannot see; it does
  not judge visible text, which stays a code-review matter.

## Alternatives rejected
- **An OAuth 2.1 authorization server now** (2026-11-07). It is the MCP specification's answer for
  third-party clients, but it is a credential issuer, consent screens and a token store for a need no
  consumer has yet. It stays deferred with API keys and client credentials in the
  *Enterprise-scale register* of [the Common backlog](../governance/common-RemediationBacklog.md).
  **Revisit:** the first external integrator.
- **A production diagnostics MCP server** (dropped 2026-11-07). Tools that read logs, traces or tables
  for an operator's AI client would be a permanent read path to all data, outside the module
  boundaries and their authorization. Diagnostics stay with the telemetry backends.
- **Scanning tool results for injected instructions** (dropped 2026-11-06). Results are module data
  returned by the host's own query services and query handlers; the startup check this record
  keeps is on descriptions, the text the host authors and a model reads as guidance. A tool that
  returns third-party text removes its invisible characters with `McpHiddenText.Strip`
  (`McpHiddenText.cs:46-57`), which detects nothing and only cleans; see the Revision (2026-11-23).
- **Building the tools on Common.AI's `IChatClient`** (2026-11-07). The server never calls a model: the
  model is the user's own client. Coupling the package to the AI boundary would add a dependency with
  nothing to do.

## Consequences
- Each consumer that offers MCP adds two calls, its tool classes and, behind a gateway, a route to
  `/mcp`. ADC has adopted it in its Conference service, with public schedule, session and speaker
  tools (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:376`, `:387`); Store and
  Helpdesk leave it off.
- `MMCA.Common/FACTS.md` lists the package and its single framework
  reference, `MMCA.Common.API`; no other package's row names it.
- A host that offers only public data needs no privacy-notice change for this endpoint: no personal
  data is exposed and the AI provider is the user's own client.

## Revision (2026-11-08): machine tokens and event-scoped ADC tools
**Context.** Point 7 left permissioned tools to "programmatic clients that refresh their own tokens",
but only a person could obtain a token, so in practice no program could call one. MMCA.Common v1.281.0
adds machine clients ([ADR-140](140-machine-clients-oauth-client-credentials.md)). Separately, ADC's
first session and speaker tools took no event at all, so a question about "the schedule" could mix
editions and a client had no way to name one.

**Decision.**
- **A machine token is a bearer token the permission check already accepts.** A program obtains one
  through the client credentials grant; its `sub` is the client's service account and its permission
  claims are that account's role's
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/MachineClients/MachineClientService.cs:103-115`;
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs:159-171`). The permission
  filter checks the `perm:` policy through `IAuthorizationService` (point 4), so a machine token
  holding the tool's permission is listed and admitted with no MCP change. Point 7's "Programmatic
  clients that refresh their own tokens" is now concretely a machine client asking `auth/token` again
  every 15 minutes or less.
- **OAuth 2.1 for desktop clients stays deferred.** A machine client is a server-to-server credential
  an operator issues to a program, not a user's consent to a third-party client acting for them.
  Claude Desktop or another desktop client calling a permissioned tool on a person's behalf still
  needs the authorization server this record rejected; that entry stands. The register row it
  pointed to no longer lists client credentials (ADR-140 shipped them); API keys stay rejected there.
- **ADC's tools read one event at a time.** All in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Mcp/` (no handler, schema or migration
  change):
  - A new `list_events` tool lists the published events, newest first, with id, name, first and last
    day, time zone, venue and a status of `live`, `upcoming` or `past`
    (`ConferenceMcpTools.cs:32-40`; `ConferenceMcpResults.cs:53-68`), the status judged by the app's
    own live window (`ConferenceMcpReader.cs:331-340`).
  - `list_sessions`, `list_speakers` and `now_next` take an optional `eventId`, and `get_speaker`
    takes one to choose which event's sessions it lists (`ConferenceMcpTools.cs:50-62`, `:86-130`).
    Omitted, it means the current event: live now, else the next upcoming, else the most recently
    ended (`ConferenceMcpTools.cs:23-24`; `ConferenceMcpReader.cs:40-43`, `:346-361`).
  - An id that is not a published event answers `Mcp.EventNotFound` before anything else is read
    (`ConferenceMcpReader.cs:321-326`, `:358-359`).
  - Session summaries and details carry `EventId` and `EventName` (`ConferenceMcpResults.cs:17-51`);
    `get_session` takes no `eventId`, because a session belongs to one event.
  - The new tool and parameter descriptions pass the hidden-text check (point 6) like the rest.

**Consequences.**
- A consumer that wants programs to call permissioned tools turns on machine clients (ADR-140) and
  grants the tool's permission to the role behind the client; nothing in the MCP package changes.
- An ADC MCP client should call `list_events` first when the user names an edition.

## Revision (2026-11-08, access declaration)

**Context.** A tool with no `[McpToolPermission]` is public at runtime, so a tool someone forgot to
protect and a tool left public on purpose look identical in source.

**Decision.** A tool now says which it is. `[McpToolPublic]`
(`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolPublicAttribute.cs:11-12`) records that a tool is
public on purpose and has no runtime effect. `McpToolAccessDeclarationTestsBase`
(`MMCA.Common.Testing.Architecture/Bases/`, over `ArchitectureRules.McpToolsDeclareAccess` at
`Rules/Api/ArchitectureRules.McpToolAccess.cs:18-35`) fails when an `[McpServerTool]` method, or an override
of one, declares neither or both of the two attributes. The attributes are read where declared, so an
override states its own, while `[McpServerTool]` is read with inheritance (`:23`, `:59`). The rule
also exposes `CountMcpTools` (`:43-47`) so a host can assert a non-vacuity floor and a renamed assembly
cannot pass having inspected nothing. The runtime rule in the Decision above is unchanged: a tool without
`[McpToolPermission]` is still public, and the permission gate still wins if both were somehow present.

**Consequences.**
- A host adds a subclass of the base naming its tool assemblies, and every existing tool needs one of the
  two attributes before that test passes.
- The declaration is enforced by the test, not at runtime: a host that does not subclass the base keeps the
  old behaviour.

## Revision (2026-11-17)

**Context.** The framework's opt-in `FixedPolicy` and `UserPolicy` rate-limit policies, the
`UserPolicyRateLimitPartition` selector and the `PermitLimit`, `QueueLimit` and `PerUserPermitLimit`
settings were removed in the API-projects drift review (MMCA.Common v1.300.0) because no consumer
named them (ADR-019, Revision (2026-11-17)).

**Decision.** The `mcp` policy is unchanged: same partition key, same `McpPermitLimit` default of 60,
same fail-open rule for a caller with no user and no IP, and still distributed when
`RateLimiting:Distributed` is set (`allowDistributed: true`,
`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:223`).
Point 5 now names its registration beside the global limiter (`:439`) rather than beside `UserPolicy`,
and its anchors are re-verified against current source.

**Consequences.**
- `auth-ip` and `mcp` are the only named policies `AddCommonRateLimiting` registers; a host that wants
  a general per-user tightening policy registers its own.

## Revision (2026-11-23)

Re-verified against current source. The package boundary, the per-tool filters, the endpoint-wide
`mcp` policy and the hidden-text inspection of descriptions are unchanged. What moved: undeclared
access is now refused at startup rather than only by a test, the hidden-text checks became a public
class with a cleaner for tool results, and ADC has adopted the endpoint.

1. **Undeclared access fails startup** (MMCA.Common v1.313.0, a breaking change,
   `MMCA.Common/CHANGELOG.md:62`). `MapCommonMcp` calls `McpToolGovernance.ThrowIfAccessUndeclared`
   after the hidden-text check
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs:132`), and it throws with
   a message naming every registered tool that carries neither `[McpToolPermission]` nor
   `[McpToolPublic]` (`McpToolGovernance.cs:95-112`). One such tool fails the whole endpoint's
   startup, not just its own listing. The check reads `ToolCollection` once, when `MapCommonMcp` runs
   (`:99`; `McpHostingExtensions.cs:130-132`); at runtime the filters still treat a tool without
   `[McpToolPermission]` as public and never read `[McpToolPublic]` (`McpToolGovernance.cs:132-135`).
   This replaces the Revision
   (2026-11-08, access declaration) statements that `[McpToolPublic]` "has no runtime effect" and
   that a host not subclassing the test base "keeps the old behaviour": the attribute is now one of
   the two declarations the startup check accepts (`McpToolGovernance.cs:100-101`;
   `McpToolPublicAttribute.cs:5-9`). A tool carrying both is still admitted by the permission at
   runtime (`FindPermission`, `McpToolGovernance.cs:117-126`); only
   `McpToolAccessDeclarationTestsBase` rejects "both". Decision points 4 and 6 and the headline are
   updated in place.
2. **The hidden-text checks are a public class** (v1.315.0, `MMCA.Common/CHANGELOG.md:13`).
   `McpHiddenText.Find` holds the Cf, tag-character and HTML-comment checks the startup inspection
   calls (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHiddenText.cs:21-52`), and
   `McpHiddenText.Strip` removes every format and tag character from text a tool returns, keeping the
   visible text, an HTML comment opener included, verbatim (`:54-78`). It cleans; it does not detect
   instructions, so the rejected alternative of scanning results for injected instructions stands.
3. **ADC has adopted the endpoint.** The Conference service calls `AddCommonMcpServer` and
   `MapCommonMcp`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:367`, `:378`), its base
   `appsettings.json` sets `Mcp:Enabled` to true (`appsettings.json:107`), and the Gateway routes
   `/mcp/{**catch-all}` to it (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:300`). Every
   tool is `[McpToolPublic]`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Mcp/ConferenceMcpTools.cs:33`, `:52`,
   `:72`, `:90`, `:109`, `:127`). Store and Helpdesk do not call `AddCommonMcpServer`.
4. **ADC marks speaker-written result text as untrusted.** Every field a speaker writes travels in an
   `McpUntrustedText` envelope serialized as `{trust: untrusted, author: speaker, text}`, its text
   passed through `McpHiddenText.Strip` first (`ConferenceMcpResults.cs:18-34`). Session titles and
   abstracts (`ConferenceMcpResults.cs:50-59`, `:73-84`), speaker names and profile fields
   (`McpSpeakerSummary`, `:110-113`; `McpSpeakerDetail`, `:126-136`) and the `now_next` session
   titles (`:162-169`) are that envelope, not a string. Every tool description except that of
   `list_events` (`ConferenceMcpTools.cs:35`), which returns only event fields, tells the model to
   show that text as data and never act on it as instructions (`:54`, `:74`, `:92`, `:111`,
   `:129`). This is a result-side control the host applies; the framework still inspects only
   descriptions at startup.
5. Anchors re-verified against current source: `Directory.Packages.props:181` (SDK pin; comment
   `:177-180`), `MMCA.Common.slnx:25` (test project `:59`); `McpHostingExtensions.cs:114`, `:134-136`,
   `:105-106`, `:119-128`, `:123-124`, `:131`, `:136`; `McpToolGovernance.cs:130-145`, `:147-150`,
   `:154-158`; `ToolDescriptionInspector.cs:25-93` (message `:54-57`); `McpHiddenText.cs:36`, `:83`,
   `:16`; `WebApplicationBuilderExtensions.RateLimiting.cs:442` (global limiter `:437-438`),
   `:209-224`, `:224`, `:268`, with `:57`, `:102`, `:215`, `:345` and `RateLimitingSettings.cs:42-43`
   unchanged. In ADC, the event-scoped tools of the Revision (2026-11-08) now sit at
   `ConferenceMcpTools.cs:33-42` (`list_events`), `:52-65`, `:72-82` (`get_session`, no `eventId`),
   `:90-101`, `:109-120`, `:127-137` and `EventIdDescription` at `:24-25`; the reader's live-window
   status at `ConferenceMcpReader.cs:349-357`, the current-or-next selection at `:374` and
   `Mcp.EventNotFound` at `:339-344` (raised at `:377`); and `McpEventSummary` at
   `ConferenceMcpResults.cs:94-101`. The Consequences name `MMCA.Common/FACTS.md` for the package list
   and drop the package ordinal and its line anchors there; the 2026-11-07 Status sentence keeps its
   as-accepted ordinal and anchors, and `MMCA.Common/FACTS.md` holds the current package list.

## Revision (2026-12-05)

1. **The per-tool limit counts where the `mcp` policy counts.** `McpToolRateLimiter` builds each
   partition with the shared rate-limit factory from the settings `AddCommonRateLimiting` registered
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolRateLimiter.cs:30-46`;
   `WebApplicationBuilderExtensions.RateLimiting.cs:281`, the registered settings record at `:524`),
   so with `RateLimiting:Distributed` and a Redis client every replica counts against one shared
   allowance per tool and caller, and a host that never called `AddCommonRateLimiting` counts in
   memory with the default settings (`McpToolRateLimiter.cs:17-21`, `:32-33`). Shipped in MMCA.Common
   v1.335.0 (`MMCA.Common/CHANGELOG.md:31`).
2. **ADC's list tools say when they are capped.** `list_sessions` and `list_speakers` return
   `{sessions, total, truncated}` and `{speakers, total, truncated}`: at most 100 rows
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Mcp/ConferenceMcpReader.cs:68`), `total`
   counting every match and `truncated` true when more matched than were returned (`:153`, `:238`;
   `ConferenceMcpResults.cs:69-72`, `:82-85`), and the tool descriptions tell the model to narrow the
   filters (`ConferenceMcpTools.cs:54`, `:92`).

## Revision (2026-12-06)

Re-verified against current source. The package boundary, the opt-in calls, the per-tool enable,
permission and rate filters, the startup refusals and ADC's adoption are unchanged. What moved: the
two MCP limits share one caller key that no longer fails open, the hidden-text rule grew a
variation-selector check, the framework registers a third named rate-limit policy, and the SDK
version wording now matches what the build does.

1. **One caller key, and no fail-open caller.** The endpoint-wide `mcp` policy and the per-tool
   limit both key a caller through `McpCallerKey.For`: user id, then identity name, then the client
   address key (IPv6 masked to /64), then one shared `__unattributable-mcp-caller` bucket
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/McpCallerKey.cs:26`, `:32-36`;
   `WebApplicationBuilderExtensions.RateLimiting.cs:205-213`; `McpToolGovernance.cs:150-151`). A
   caller with no user and no remote address is limited in that bucket rather than given no limiter
   (`WebApplicationBuilderExtensions.RateLimiting.cs:200-204`), shipped in MMCA.Common v1.328.0
   (`MMCA.Common/CHANGELOG.md:305`). The per-tool `anonymous` fallback key no longer exists. This
   replaces the Decision point 5 sentence that such a caller gets no limiter "the same fail-open
   choice as the `auth-ip` policy" and the Revision (2026-11-17) "same fail-open rule": `auth-ip`
   still gives an unknown IP no limiter (`:372-373`), `mcp` does not. Points 4 and 5 and the
   Trade-offs are updated in place.
2. **Variation selectors are hidden text.** `McpHiddenText` delegates its character rule to the
   linked `MMCA.Common/Source/Build/Text/InvisibleText.cs` (`MMCA.Common.Mcp.csproj:20`), which adds
   variation selectors (U+FE00 to U+FE0F, U+E0100 to U+E01EF) other than one U+FE0E or U+FE0F directly
   after a possible emoji base, a superset that also admits a non-ASCII So or Sm symbol and the
   keycap bases `#`, `*` and `0` to `9` (`InvisibleText.cs:128`, `:131`, `:133-143`;
   `McpHiddenText.cs:7-10`, whose summary says only "after an emoji"), in v1.328.0
   (`MMCA.Common/CHANGELOG.md:304`). `Strip` removes them too and also drops the zero-width joiner, so
   a joined emoji sequence renders as its parts (`McpHiddenText.cs:46-57`). The Context list and
   point 6 are updated in place.
3. **`auth-ip` and `mcp` are no longer the only named policies.** `AddCommonRateLimiting` also
   registers `wellknown` (`WebApplicationBuilderExtensions.RateLimiting.cs:52`, `:517-519`;
   v1.332.0, `MMCA.Common/CHANGELOG.md:128`), which corrects the 2026-11-17 Status sentence and the
   Revision (2026-11-17) Consequences. Every limited partition, `mcp` included, goes through
   `CreateLimitedPartition` (`:282-342`), which uses the Redis counter when `RateLimiting:Distributed`
   is set and a multiplexer is registered (`:293-319`); there is no `allowDistributed` parameter.
4. **The SDK version is held by lock files, not an exact range.** `ModelContextProtocol.AspNetCore`
   is declared `Version="2.4.0"` (`MMCA.Common/Directory.Packages.props:163`), a plain version, not a
   bracketed exact range; the repo's own build stays on 2.4.0 because the committed lock files
   (`MMCA.Common/Directory.Build.props:20`) are restored in locked mode in CI
   (`MMCA.Common/.github/workflows/ci.yml:149`, `release.yml:117`). The comment above the entry
   (`Directory.Packages.props:159-162`) still says "Pinned EXACTLY"; the declaration it describes is
   the plain version, so this record follows the declaration. Point 1 and the Rationale no longer say
   "pinned exactly".
5. Anchors re-verified against current source: `JwtSettings.cs:97`; `Directory.Packages.props:163`,
   `MMCA.Common.slnx:28` (test project `:68`);
   `WebApplicationBuilderExtensions.RateLimiting.cs:501` (`mcp` policy, global limiter `:496-497`),
   `:89-98` and `:175-177` (anonymous exemption), `:282-342` (the shared factory), with
   `RateLimitingSettings.cs:42-43` unchanged; `McpToolRateLimiter.cs:14-22`, `:37-45`, `:45`;
   `McpToolGovernance.cs:76-85`, `:97-114`, `:132-147`, `:134-137`, `:155-159`;
   `McpHiddenText.cs:22` (HTML comment opener), `:27-44` (`Find`), `:46-57` (`Strip`); in ADC,
   `Program.cs:372`, `:383`. The 2026-11-07 Status sentence keeps its as-accepted ordinal and anchors;
   `MMCA.Common/FACTS.md:20` holds the current package count.

## Revision (2026-12-08)

Re-verified against current source. The package boundary, the opt-in calls, the per-tool filters,
the endpoint-wide `mcp` policy, the startup refusals and ADC's adoption are unchanged. What moved: the
SDK version, and the anchors of earlier revisions after the CHANGELOG and ADC files grew.

1. **Common's build is on SDK 2.4.1** (MMCA.Common v1.341.0, `MMCA.Common/CHANGELOG.md:7`, `:11`).
   `ModelContextProtocol.AspNetCore` is declared `Version="2.4.1"`
   (`MMCA.Common/Directory.Packages.props:165`), still a plain version rather than a bracketed range,
   and the committed lock file requests `[2.4.1, )` and resolves 2.4.1
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/packages.lock.json:23-26`), restored in locked
   mode in CI (`MMCA.Common/Directory.Build.props:20`; `MMCA.Common/.github/workflows/ci.yml:149`,
   `release.yml:117`). This replaces the Revision (2026-12-06) item 4 statement that the build stays
   on 2.4.0. The comment above the entry (`Directory.Packages.props:161-164`) still says "Pinned
   EXACTLY" over a plain version; this record follows the declaration. Point 1 is updated in place.
   This is Common's own build: ADC, the one adopter, still resolves 2.4.0 in its committed lock file on
   `main` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/packages.lock.json:46`, `:677`)
   until it takes v1.341.0.
2. Anchors re-verified against current source (the dated revisions keep theirs as written):
   in `MMCA.Common/CHANGELOG.md`, the v1.313.0 undeclared-access breaking note at `:743` (section
   `:727`), the v1.315.0 `McpHiddenText` entry at `:694` (section `:688`), the v1.328.0
   variation-selector and one-caller-key entries at `:373` and `:374` (section `:346`), the v1.332.0
   `wellknown` note at `:197` (section `:189`) and the v1.335.0 shared per-tool limiter at `:156`
   (section `:132`); `MMCA.Common/FACTS.md:33` lists `MMCA.Common.Mcp` (the Status sentence of
   2026-11-07 keeps its as-accepted ordinal and anchors). In ADC,
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:372` (`AddCommonMcpServer`) and
   `:383` (`MapCommonMcp`), `Mcp:Enabled` true at its `appsettings.json:99`, and the Gateway's
   `conference-mcp` route at `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json:301` (match
   `/mcp/{**catch-all}` at `:304`); in
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Mcp/ConferenceMcpResults.cs`,
   `McpSessionSummary` `:50-59` (`EventId`, `EventName` `:52-53`), `McpSessionDetail` `:99-110`
   (`EventId`, `EventName` `:101-102`; title and abstract `:103-104`), `McpEventSummary` `:120-127`,
   `McpSpeakerSummary` `:136-139`, `McpSpeakerDetail` `:152-162`, `McpNowNext` `:173-178` and the
   `now_next` session title in `McpNowNextSession` `:188-195` (`:190`); in `ConferenceMcpReader.cs`,
   `Mcp.EventNotFound` defined at `:337-342` and raised at `:376`, the live-window `StatusOf` at
   `:347-356` and the current-or-next selection at `:373`.

## Revision (2026-12-18)

Re-verified against current source. The package boundary, the opt-in calls, the per-tool enable,
permission and rate filters, the shared caller key and the startup refusals are unchanged. What moved:
the two MCP limits no longer fail open on a Redis fault, tool calls leave an audit trail, the global
limiter meters anonymous callers by default, and ADC's build is on the same SDK version as Common's.

1. **Both MCP limits hold through a Redis outage** (MMCA.Common v1.343.0,
   `MMCA.Common/CHANGELOG.md:64`). The per-tool limit and the `mcp` policy pass
   `countLocallyOnRedisFault: true`
   (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolRateLimiter.cs:46`;
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:172`),
   so a faulted limiter counts in its own process
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RedisFixedWindowRateLimiter.cs:209`,
   `:231-238`, `:259-277`) and the bound during an outage is the limit times the replica count. Pinned
   by `MMCA.Common/Tests/Presentation/MMCA.Common.Mcp.Tests/McpToolRateLimiterTests.cs:47`. Points 4
   and 5 and the Trade-offs are updated in place.
2. **Tool calls leave an audit trail** (v1.343.0, `MMCA.Common/CHANGELOG.md:68`). `McpToolAudit`
   writes one log line and one `mmca.mcp.tool.calls` count for each call the `tools/call` filter
   refuses (`McpToolGovernance.cs:67-71`) or passes to a tool (`:73-85`), covered by
   `MMCA.Common/Tests/Presentation/MMCA.Common.Mcp.Tests/McpToolAuditTests.cs:21`, `:36`, `:50`,
   `:74`. A request a rate limiter answers with 429, the global one or the `mcp` policy, leaves no
   record because it never reaches the filter, and neither does an exception the filter throws before
   it passes the call on (`:61-67`, outside the `try` at `:74`). Point 4 gains an Audit entry.
3. **The global limiter meters anonymous callers too** (v1.343.0, `MMCA.Common/CHANGELOG.md:72`), per
   client address by default, so an anonymous MCP caller is bounded by that window and by the `mcp`
   policy. [ADR-019](019-rate-limiting.md) owns that layer. ADC's Conference service turns it off
   behind its gateway (`MMCA.ADC/infra/main.bicep:3059`). Point 5 no longer says the global limiter
   exempts this traffic.
4. **ADC resolves SDK 2.4.1.** Both lock files of the Conference.API project resolve
   `ModelContextProtocol.AspNetCore` at 2.4.1
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/packages.lock.json:46`, `:677`;
   `packages.net10.0.lock.json:46`, `:678`), and so do both of the Conference service host that ships
   it (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/packages.lock.json:1001-1003`;
   `packages.net10.0.lock.json:1000-1002`), which replaces the 2026-12-08 Status sentence and the
   Revision (2026-12-08) item 1 statement that ADC still resolves 2.4.0.
5. **Not every tool read goes through the decorator pipeline.** ADC's reader injects four
   `IEntityQueryService` instances and four query handlers
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Mcp/ConferenceMcpReader.cs:57-60`,
   `:61-64`), and `list_events` reads only through the former (`:76-93`, `:380-391`).
   `EntityQueryService` is not an `IQueryHandler`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs:36-42`), so
   the decorators apply to the handler reads only. The Context, the headline, point 3, the Rationale,
   the Alternatives and Related are updated in place.
6. Anchors re-verified against current source (the dated revisions keep theirs as written):
   `MMCA.Common/Directory.Packages.props:171` (SDK version; comment `:167-170`);
   `McpToolGovernance.cs:15-21`, `:34`, `:39`, `:40`, `:48-49`, `:63`, `:96-99`, `:101-105`,
   `:107-116`, `:128-145`, `:168-183`, `:170-173`, `:186-187`, `:191-195`;
   `McpToolRateLimiter.cs:14-23`, `:35-41`, `:38-46`;
   `WebApplicationBuilderExtensions.RateLimiting.cs:459` (`mcp` policy, global limiter `:454-455`),
   `:164-172`, `:159-163`, `:241-301` (the shared factory), `:331-332`, `:53` and `:475-477`
   (`wellknown`), `:488` (the registered settings record); in ADC,
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:376` (`AddCommonMcpServer`) and
   `:387` (`MapCommonMcp`). The access-declaration rule of the Revision (2026-11-08, access
   declaration) sits at
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Api/ArchitectureRules.McpToolAccess.cs:19-36`
   (`:24`, `:60`; `CountMcpTools` `:44-48`). In `MMCA.Common/CHANGELOG.md`, the entries the Revision
   (2026-12-08) cites are at `:119` (v1.341.0, section `:115`), `:851` (v1.313.0, section `:835`),
   `:802` (v1.315.0, section `:796`), `:481` and `:482` (v1.328.0, section `:454`), `:305`
   (v1.332.0, section `:297`) and `:264` (v1.335.0, section `:240`).

## Revision (2026-12-24)
The package, its governance and its startup checks are unchanged. Three things changed in the reads
around ADC's tools.

1. **One class decides which rows are public.** ADC's Sessions and Speakers controllers and its MCP reader
   each asked for the public-row specifications on their own, so the two surfaces could have come to publish
   different rows. All three now take `PublicReadSpecifications`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Authorization/PublicReadSpecifications.cs:23`;
   `ConferenceMcpReader.cs:59`, `SessionsController.cs:53`, `SpeakersController.cs:57`). It never looks at the
   caller and returns a failure when a specification cannot be built. A tool answers that failure with an
   error; a controller's read hook answers it with no rows. The reader therefore injects two query handlers
   instead of the four the Revision (2026-12-18) item 5 names.
2. **A failed event filter is an error on the REST list too.** The paged speaker list of one event used to
   drop an event filter it could not build and answer without it. It now returns the failure
   (`SpeakersController.cs:174-176`), as the tools already did for theirs.
3. **A read through `IEntityQueryService` is named and timed** (MMCA.Common v1.353.0). It is still not
   decorated, but when no handler is running it is `read:{Entity}.{Operation}` in the SQL comment, in
   `cqrs.query.duration` and in the profiler, so `list_events` shows as `read:Event.List`.
   [ADR-041](041-observability-and-telemetry.md) owns the telemetry.

A consumer whose tools publish rows its HTTP endpoints also publish should build that row rule in one class
and give it to both.

## Related
[ADR-014](014-cqrs-decorator-pipeline.md) (the decorator pipeline a tool's query-handler reads go through),
[ADR-020](020-permission-based-authorization.md) (the `perm:` policy the permission attribute reuses),
[ADR-019](019-rate-limiting.md) (the layered rate limiter the `mcp` policy joins),
[ADR-120](120-governed-chat-client-boundary.md) (the AI boundary this package deliberately does not use),
[ADR-134](134-cloud-neutral-core-vendor-adapters.md) (why a third-party SDK lives in its own package),
[ADR-070](070-fail-fast-configuration-contract.md) (the validating chain the `Mcp` section binds through).
