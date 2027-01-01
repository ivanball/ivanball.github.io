# ADR-120: Governed Language-Model Boundary (MMCA.Common.AI)

## Status
Accepted (2026-09-11). Extends [ADR-111](111-ai-session-scoring-governance.md), which keeps every
scoring-specific rule it states: this record moves the parts that are not about session scoring into
the framework, as one optional package every future model call composes over.

Revised 2026-09-11: ADC's session scoring runs on the package. The Context, Trade-offs and
Consequences describe the adopted state (a constructor-injected `IChatClient` and `PromptContract`,
framework-owned bounds and one framework meter) instead of a pending migration.

Revised 2026-09-15 (MMCA.Common v1.203.0): the pipeline gains an optional guardrail layer and its
telemetry is exported by the framework host. `IChatGuardrail` (`MMCA.Common.AI.Chat`) is an
extension point only: a host registers one or more implementations and `GuardrailChatClient` runs
them, in registration order, on the request and on the buffered response, throwing
`ChatGuardrailException` on the first `GuardrailVerdict.Block(reason)`. Content policy (delimiting,
redaction, injection handling) still lives in the feature per the trade-off below; the framework now
offers the place to plug it in, not the policy. `AiUsageMeter` also publishes a
`mmca.ai.call.duration` histogram (seconds, tagged `outcome` = `success` | `error` | `canceled`
beside the usage tags), and `MMCA.Common.Aspire`'s `ConfigureOpenTelemetry` registers the
`MMCA.Common.AI` trace source and meter, so a consumer no longer has to add either by hand for the
spans and counters to leave the process.

Revised 2026-09-19: the section 16 re-scoring this record left open for ADC has happened. The
Consequences state the outcome of the thirty-second scorecard cycle (2026-09-16, M4/I9, Implementation
8 to 9) instead of a pending cycle.

Revised 2026-09-21 (MMCA.Common v1.207.0): the provider leaves the governed package. `Ai:Provider`
is a string matched against the `IAiProviderFactory` instances a host registered from an adapter
package (`MMCA.Common.AI.Anthropic`, `MMCA.Common.AI.OpenAI`) and validated at startup; the
`provider` tag is read from the inner client's own metadata; `BoundedChatClient` pins `Ai:Model` and
filters tools through `IChatToolPolicy`; a redaction extension point, one shipped PII policy,
per-update inspection on the streamed path and two registration-time refusals (`Ai:RequireGuardrail`
on by default, `Ai:AllowTools` with no policy) turn the guardrail layer from an extension point into
a default; `PromptTaggingChatClient` joins the pipeline inside the OpenTelemetry layer; and the
evaluation harness ships as `MMCA.Common.AI.Testing`, which the framework runs on its own reference
contract. The consumer-visible half of that (the `provider` tag casing, the two new defaults, the
removed `AiProvider` enum) is mapped in `MMCA.Common/UPGRADING.md` under `[1.207.0]`.

Revised 2026-09-21 (MMCA.Common v1.208.0): the framework ships a second content
policy, `ContentPolicyGuardrail`, bound from `Ai:ContentPolicy`: it redacts, blocks or ignores eight
built-in prompt-injection markers in user-role content according to `InjectionMode` (`Redact` by
default) plus any request pattern the host adds, and it refuses an answer matching a configured
blocked-response pattern, both on the buffered response and on each streamed update.
`AddContentPolicyGuardrail(configuration)` validates every configured pattern at startup and
registers one singleton under both `IChatGuardrail` and `IChatRequestRedactor`, so registering it
satisfies `Ai:RequireGuardrail` on its own (released in v1.208.0).

Revised 2026-10-01: the current-state sections match the code (ADC's full adoption, the v1.213.0
hardening, refreshed citations).

Revised 2026-10-06: the Anthropic SDK pin reads 12.53.0, and every live-section anchor is re-verified
against current source.

Revised 2026-10-07: `PiiRedactionGuardrail` also redacts tool results and tool-call arguments that
arrive as `JsonElement` values (since v1.232.0), and its anchors and the CHANGELOG release anchors
are refreshed.

Revised 2026-10-21: `PiiRedactionGuardrail` passes signed reasoning and items with nothing to
redact through unchanged, and a rebuilt item keeps its metadata (still not `RawRepresentation`)
(since v1.247.0), and the package pins and anchors are refreshed.

Revised 2026-10-26: the Anthropic SDK pin is 13.3.0, ADC's section 16 score reads M4/I9 as the
scorecard does, `ContentPolicyGuardrail` keeps item metadata like the PII policy and both guardrails keep
`CreatedAt` (since v1.261.0), the type-level fitness rule's namespace root is stated, and anchors are refreshed.
Revised 2026-10-28: anchors refreshed after MMCA.Common v1.265.1.
Revised 2026-11-23: the two `Microsoft.Extensions.AI` pins follow the framework and the vendor pins
are current, an enabled host's `Ai:Endpoint` must be https outside Development (v1.313.0; absolute
since v1.207.0), the Trade-offs list every startup refusal an enabled host can meet, a disabled host
still gets the bound settings (with the provider and endpoint checks skipped) and only the
`IChatClient` is absent, and anchors are refreshed.
Revised 2026-12-05 (MMCA.Common v1.335.0): the content policy inspects tool results, the input
estimate counts tool calls and results with no pluggable estimator, and `Ai:CacheTtl` bounds a cached
response's lifetime.
Revised 2026-12-06: the Anthropic SDK pin is 13.16.0 (v1.330.0), ADC's Conference host no longer
registers the `MMCA.Common.AI` meter itself because `MMCA.Common.Aspire` exports it,
`PiiRedactionGuardrail`'s JSON rewriting lives in the internal `JsonStringValues` helper both content
policies share, and anchors are refreshed.
Revised 2026-12-08: the streamed path holds back a bounded window a guardrail asks for, and the
content policy uses it while a blocked-response pattern is configured (v1.339.0); the evaluation
harness ships deterministic response scorers and a scored-corpus base (v1.339.0); a response calling
a tool the request did not offer is refused, and the injection markers match across any whitespace
and with invisible characters removed (v1.328.0); the Anthropic SDK pin is 13.18.0 (v1.341.0), and
anchors are refreshed.
Revised 2026-12-18: the pipeline's logging layer exists only on a Development host, because the
logging client writes whole prompts and responses (v1.343.0); the Anthropic SDK pin is 13.21.0 and
`Microsoft.Extensions.AI` is 11.1.0 on net11.0 (v1.346.0), and anchors are refreshed.
Revised 2026-12-22 (MMCA.Common v1.350.0): an enabled host must register a redactor marked `IPiiRedactor`, or opt out with
`Ai:RequirePiiRedaction`; see Revision (2026-12-22).
Revised 2027-01-01: the Context states that the PII policy is the framework's and not the scoring module's, and
the settings list and the startup refusals include `Ai:RequirePiiRedaction` and the value checks they left out.

## Context
Rubric section 16, AI-Native Application Architecture, asks one question of a product feature that
calls a language model: is that dependency governed like any other external system, meaning
isolated, versioned, evaluated, observed and bounded in what it may do
(`Website/docs-src/governance/ArchitectureEvaluationCriteria.md`, intent, the seven
criteria). The category is N/A until a feature calls a model and is scored the moment
one does.

Exactly one feature does. ADC's organizer-facing session scoring takes a constructor-injected
`IChatClient` and `PromptContract`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Sessions/Scoring/SessionScoringService.cs`),
and [ADR-111](111-ai-session-scoring-governance.md) records the governance it grew: a port in
Application, a pinned model, a dated prompt version, a golden-replay evaluation gate that hashes the
rendered prompt per version, delimited and redacted input, a schema-constrained response, and a
budgeted spend alert. What the module owns is what only session scoring knows: the prompt text, the
response schema and the response guardrail that blocks a model refusal, an empty answer or an
incomplete score object (`SessionScoreResponseGuardrail`). The request redaction rules are the
framework's, in `PiiRedactionGuardrail` (contact details) and `ContentPolicyGuardrail`
(prompt-injection markers), which the module only registers.
What the module does not own is the call. The model id is
folded into the prompt contract, the 256-token output ceiling is one named constant set on the request and clamped again by `Ai:MaxOutputTokens` at the framework
boundary, `ModelId` and `PromptVersion` read through the injected contract rather
than standing as independent literals, nothing in the module constructs an `HttpClient` for Anthropic
(`MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs`), and Infrastructure is the only
layer that names the package (`MMCA.ADC.Conference.Infrastructure.csproj`, reason).
Token counters come off the framework meter `MMCA.Common.AI` rather than a meter named for the
feature (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`); the host registers
no meter of its own, because `MMCA.Common.Aspire` exports the `MMCA.Common.AI` meter and trace source
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`). That division is the whole point of this record: ADR-111 names the alternative in
its own trade-offs, where one feature, one provider and one model leave no general model-calling
abstraction, so a second AI feature inherits the conventions by imitation rather than by
construction. ADC scored M2/I5 on section 16 in the 2026-09-04 cycle, before the package existed,
and scores M4/I9 on it now (`Website/docs-src/governance/adc-ArchitectureScorecard.md`); Store
and Helpdesk have no feature that calls a model, so the category is N/A for them.

Imitation is the wrong transport for this particular set of rules. Every one of them is a property
of *calling a model*, not a property of *scoring a session*: an output-token ceiling, a wall-clock
budget, a tool-use gate, a prompt whose identity is hashed, a token counter tagged by model and
prompt version. Written per feature, each is a fresh chance to forget one, and the forgetting is
invisible until a bill or an incident. Written once, they are what a second feature gets for free.

The external landscape had already converged on the shape. Microsoft's October 2024 eShopSupport
sample ("eShop infused with AI") demonstrated the `Microsoft.Extensions.AI` abstractions precisely so
that a provider swap does not touch business logic, and the October 2025 Microsoft Agent Framework
orchestration post made OpenTelemetry instrumentation the default expectation for a production agent
rather than an afterthought. Both point at the same conclusion this workspace reached from its own
rubric: the interesting artifact is not the provider client, it is the governed pipeline around it.

## Decision
**The framework owns the language-model boundary as one optional package, `MMCA.Common.AI`, that
names no vendor. A provider arrives as an adapter package contributing one factory, the governance
half is a pipeline of delegating clients, prompts are versioned contracts the framework hashes,
tools are off until a host turns them on and says which, a host that inspects nothing does not
start, and the evaluation harness ships beside the package.**

1. **One governed package, with no MMCA project reference and no vendor SDK.** `MMCA.Common.AI`
   takes a `FrameworkReference` on `Microsoft.AspNetCore.App`
   (`MMCA.Common/Source/Core/MMCA.Common.AI/MMCA.Common.AI.csproj`) for the hosting environment,
   the distributed cache, the configuration binder and the options validation pipeline, plus exactly
   one runtime package: `Microsoft.Extensions.AI`, pinned per framework through
   `$(MmcaExtensionsVersion)` (`MMCA.Common/Directory.Packages.props`: 10.11.1 on net10.0, 11.1.0 on net11.0). The csproj states the reason in place
   (`MMCA.Common.AI.csproj`): everything the package governs is expressed in
   `Microsoft.Extensions.AI` primitives, so it needs nothing from Domain, Application or
   Infrastructure, must stay installable by a host that has taken none of them, and must not pin a
   vendor for a host that configured a different one.

2. **A provider is an adapter package contributing one factory, selected by name and validated at
   startup.** `IAiProviderFactory` (`MMCA.Common.AI/Providers/IAiProviderFactory.cs`) is the whole
   provider boundary: a `Name` a configuration file selects by and a `Create` that hands back
   an ungoverned `IChatClient`. Two adapters ship, each one factory and one registration
   call: `MMCA.Common.AI.Anthropic` (`AnthropicAiProviderFactory.cs`, name, the SDK's own
   `AsIChatClient`, `AddAnthropicAiProvider()` at `DependencyInjection.cs`) over the
   official Anthropic SDK (`MMCA.Common.AI.Anthropic.csproj`, pinned in `Directory.Packages.props`), and `MMCA.Common.AI.OpenAI` (`OpenAiProviderFactory.cs`, name, `GetChatClient(model).AsIChatClient()`, `AddOpenAiProvider()` at
   `DependencyInjection.cs`) over `Microsoft.Extensions.AI.OpenAI` and the official OpenAI SDK
   (`MMCA.Common.AI.OpenAI.csproj`; `Microsoft.Extensions.AI.OpenAI` on
   `$(MmcaExtensionsVersion)` and `OpenAI` at 2.15.0, `Directory.Packages.props`).
   `Ai:Provider` is a plain string (`AiSettings.cs`) matched case-insensitively against the
   registered factory names (`Providers/AiProviderValidator.cs`), and
   `CreateProviderChatClient` (`DependencyInjection.cs`) matches the factory and asks it to build
   the client. A name with no factory behind it is refused at boot, not on a user's first request:
   `AiProviderValidator` (`AiProviderValidator.cs`) is an `IValidateOptions<AiSettings>` the
   configuration overload registers (`DependencyInjection.cs`) and `ValidateOnStart` runs, with the registered names, or the adapter packages when there are none, in the message
   (`AiProviderValidator.cs`). `Ai:Endpoint` (`AiSettings.cs`) routes either adapter through
   an AI gateway, a regional endpoint or a compatible server (`AnthropicAiProviderFactory.cs`, `OpenAiProviderFactory.cs`). Because every call carries `Ai:ApiKey` in its headers, an
   enabled host's endpoint must be an absolute URI and must be https outside Development, or options
   validation fails at startup (`ValidateEndpoint` at `AiSettings.cs`, called); the
   Development answer comes from the host environment, stamped onto the settings by a
   `PostConfigure` (`DependencyInjection.cs`) and failing closed (`AiSettings.cs`).

3. **The dependency direction is build-gated in both directions.** `EnforceAiLayerBoundary`
   (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets`) runs for `MMCA.Common.AI` and for every
   `MMCA.Common.AI.*` project, so the adapters and the testing package inherit the rule, and fails the build
   if any of them takes a `ProjectReference` on Domain, Application, Infrastructure, API, Grpc or UI. The
   other direction is a runtime fitness function: `AiDependencyIsolationTestsBase`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/AiDependencyIsolationTestsBase.cs`)
   asserts that no layer outside a `*.Infrastructure` assembly or the boundary itself names `Anthropic`,
   `Microsoft.Extensions.AI`, `OpenAI` or `Azure.AI` (`Rules/Layering/ArchitectureRules.Ai.cs`), and that
   nothing outside Infrastructure references the governed package at all. The boundary assembly is classified
   by name with the `MMCA.Common.AI.` prefix, which is what admits the adapter packages and
   `MMCA.Common.AI.Testing` to it; the type-level rule matches the undotted namespace root `MMCA.Common.AI`,
   because the rule engine matches whole namespace segments and an entry ending in a dot would match nothing.
   A prompt or a bound must not become a type Domain or Application depends on.

4. **Governance is a pipeline of delegating clients, ordered outermost first.**
   `AddMmcaChatClient(IConfiguration)` (`DependencyInjection.cs`) builds `BoundedChatClient` -> optional
   `GuardrailChatClient` (present only when the host registers at least one `IChatGuardrail` or one
   `IChatRequestRedactor`) -> `UsageRecordingChatClient` -> optional `DistributedCache` -> `OpenTelemetry` ->
   `PromptTagging` -> `Logging` (on a Development host only) -> the provider client (registration, order
   documented). Bounds are outermost so a call the configuration forbids is refused before it is inspected,
   logged, cached or counted, and a guardrail block is refused before it is counted. `PromptTaggingChatClient`
   (`Chat/PromptTaggingChatClient.cs`) is composed just inside the OpenTelemetry layer
   (`DependencyInjection.cs`) so the activity it decorates is that layer's own `gen_ai` span: it copies
   `mmca.prompt.name`, `mmca.prompt.version` and `mmca.prompt.hash` onto it and only ever onto an activity
   from the framework's own source, so a host with no listener gets no stray tags. Telemetry rides the same
   name as the meter (`DependencyInjection.cs`), and prompt and completion text reach traces only on a host
   positively identified as Development, which fails closed. The same gate decides whether the logging layer
   exists at all: the `Microsoft.Extensions.AI` logging client writes whole prompts and responses at `Trace`,
   so outside Development the pipeline has no `LoggingChatClient` and lowering a log level there cannot record
   user content (since v1.343.0, `MMCA.Common/CHANGELOG.md`; pinned by
   `MMCA.Common/Tests/Core/MMCA.Common.AI.Tests/AiProviderSelectionTests.cs`).

5. **What a call may do is configuration, and the outermost client enforces it.** `BoundedChatClient`
   (`MMCA.Common/Source/Core/MMCA.Common.AI/Chat/BoundedChatClient.cs`) clamps `MaxOutputTokens` down to
   `Ai:MaxOutputTokens` while leaving a smaller caller number alone, sends every request out naming `Ai:Model`
   and refuses one that names a different model, runs every call under a token linked to the caller's own and
   cancelled after `Ai:Timeout` (the streaming path covered for the whole stream), and refuses a request whose
   ESTIMATED input exceeds `Ai:PerCallInputTokenBudget` before it reaches the provider. The estimate is the
   public static `EstimateInputTokens(messages, options)`: four characters to the token over the instructions
   and every message's text, reasoning text, tool results and tool-call arguments, a non-string result or
   argument counted in its compact serialized JSON form. Caller options are cloned, never mutated. Pinning the
   model here is what makes `PromptContract.Model` mean the same thing on an adapter that honors a per-request
   override and one that binds the model at construction (`OpenAiProviderFactory.cs`).

6. **Tools are off by default, and "on" means a policy said yes.** While `Ai:AllowTools` is false,
   tools and the tool mode are stripped from the request (`BoundedChatClient.cs`). While it
   is true, `FilterTools` offers a tool only when EVERY registered `IChatToolPolicy`
   (`Guardrails/IChatToolPolicy.cs`) returns `Allowed` (`BoundedChatClient.cs`), so policies
   compose by intersection and a new concern can only ever remove tools; `Denied` is the enum's zero
   value (`Guardrails/ToolAuthorization.cs`), so a policy that forgets to answer refuses. A tool
   that marks itself consequential (`Guardrails/ChatToolPolicy.cs`) clears one more bar: the
   request has to name it in the confirmed list (read, checked at
   `BoundedChatClient.cs`), per request and never per session. With no policy registered every
   tool is stripped, so the layer fails closed, and that combination is refused at
   registration instead (`DependencyInjection.cs`). The gate holds on the way back too: a
   response, buffered or streamed, that calls a tool the request did not offer (one the filter
   stripped, one no caller declared, or any tool while `Ai:AllowTools` is false) is refused with
   `ChatGuardrailException` (`RefuseUnofferedToolCalls` at `BoundedChatClient.cs`, called), because a function-invocation layer a host wraps around this client resolves
   a returned call against the caller's own tool list, which still holds every withheld tool; refusing the response is what makes "not offered" also mean "not executed" (since
   v1.328.0, `MMCA.Common/CHANGELOG.md`).

7. **A host that inspects nothing does not start.** `GuardrailChatClient` (`Chat/GuardrailChatClient.cs`) runs
   every registered `IChatRequestRedactor` (`Guardrails/IChatRequestRedactor.cs`) over the materialized
   messages first (`Redact`), and the redacted list is what the guardrails inspect and what the provider is
   sent. Then every `IChatGuardrail` (`Chat/IChatGuardrail.cs`) inspects the request, the buffered response
   and, on the streamed path, each update BEFORE it is yielded (`InspectStreamedUpdateAsync`, a default
   interface member that allows so an implementation written earlier keeps compiling; the per-update loop is
   `InspectUpdateAsync` in `GuardrailChatClient.cs`), with the first block throwing `ChatGuardrailException`.
   A guardrail that needs context across updates reports a bounded window instead of buffering the answer:
   `StreamedHoldBackCharacters`, a default interface member returning `0` (`IChatGuardrail.cs`). The client
   keeps the last N characters of the largest window unreleased, hands each windowed guardrail the update
   joined to its tail (`WithTail` at `GuardrailChatClient.cs`), yields an update only once its text has left
   the window and releases the rest when the provider finishes, so the latency cost is N characters rather
   than the whole answer, and with every window at `0` each update is yielded as soon as it is inspected
   (since v1.339.0, `MMCA.Common/CHANGELOG.md`). `Ai:RequireGuardrail` defaults to true (`AiSettings.cs`), and
   an enabled host that registered no prompt-injection defense, an `IChatGuardrail` or `IChatRequestRedactor`
   whose implementation type implements the marker `IPromptInjectionGuardrail`
   (`Guardrails/IPromptInjectionGuardrail.cs`), is refused at registration with the one-line fix in the
   message (the refusals are in `RefuseAnUngovernedHost`, `DependencyInjection.cs`, the descriptor test).
   `Ai:RequirePiiRedaction` (`AiSettings.cs`, default true) is the independent twin: an enabled host with no
   registration whose implementation type is marked `IPiiRedactor` (`Guardrails/IPiiRedactor.cs`) is refused
   the same way, and setting it false is the reviewable statement that the host's prompts carry no personal
   data. The framework ships two content policies. The first, `PiiRedactionGuardrail`
   (`Guardrails/PiiRedactionGuardrail.cs`), removes email addresses and North American phone numbers from
   every outgoing message, including reasoning text, tool results and the arguments of tool calls
   (`RedactText`), whether those arrive as strings or as `JsonElement` values, where only string values are
   rewritten and property names, numbers, booleans and nulls are copied as they are (`RedactArgument`, through
   the internal `JsonStringValues` helper both shipped policies share,
   `Guardrails/Rewriting/JsonStringValues.cs`, `Rewrite`, `WriteRewritten`, the copied values). Two kinds of
   item pass through unchanged: a reasoning block that carries `ProtectedData` (a signed thinking block) is
   never rebuilt, because an edited signed block is rejected when the conversation is sent back, and an item
   with nothing to redact passes through by reference. A rebuilt item keeps `AdditionalProperties`,
   `Annotations` and a tool item's `InformationalOnly` and `Exception`, copied by the internal helper both
   shipped policies share (`Guardrails/Rewriting/ContentMetadata.cs`), but not `RawRepresentation`, the
   provider's original object, which still holds the unredacted text (`ContentMetadata.cs`). It leaves the
   application's own `Instructions` alone, and is registered as one singleton under both contracts by
   `AddPiiRedactionGuardrail()` (`Guardrails/GuardrailServiceCollectionExtensions.cs`). Contact details are
   one of the two judgements the framework is willing to make for every application: they are never evidence
   for anything a model is asked, so the judgement does not change between applications.

   The second is prompt injection. `ContentPolicyGuardrail` (`Guardrails/ContentPolicyGuardrail.cs`)
   is one type under both contracts: as an `IChatRequestRedactor` it rewrites untrusted content, as an
   `IChatGuardrail` it inspects the request, the buffered response and each streamed update. It binds
   `Ai:ContentPolicy` (`Guardrails/ContentPolicySettings.cs`). `InjectionMode`
   (`ContentPolicySettings.cs`) picks one of three answers to a marker in untrusted content, which is
   every user-role and tool-role message (`IsUntrusted`, `ContentPolicyGuardrail.cs`), tool
   results included: a string result is matched as it is and a `JsonElement` result by its string
   values, never its property names (`MatchableText`, the reason on the type):
   `Redact` (the default, `Guardrails/ContentPolicyInjectionMode.cs`) replaces the match with
   `RedactionPlaceholder` (`[redacted-instruction]` unless configured, `ContentPolicySettings.cs`) and lets the call proceed, `Block` (`ContentPolicyInjectionMode.cs`) leaves the text alone and
   refuses the call naming the marker, `Off` does neither. The eight built-in markers are code
   rather than configuration (`ContentPolicyGuardrail.cs`): `ignore-previous-instructions`,
   `disregard-system-prompt`, `role-reassignment`, `new-instructions`, `reveal-system-prompt`,
   `act-as-unrestricted`, `developer-mode` and `do-anything-now`. Each space in a built-in marker
   accepts any run of whitespace, and every marker, the configured ones included, is matched on the
   text with its invisible characters removed (zero-width and other format characters, tag
   characters, smuggling variation selectors), so neither a doubled space nor a zero-width character
   hides one (`InvisibleText.Strip`, since v1.328.0, `MMCA.Common/CHANGELOG.md`). `AdditionalRequestPatterns`
   (`ContentPolicySettings.cs`) merges an application's own regular expressions into that list, and
   `BlockedResponsePatterns` is the other half: inspected on the buffered response
   (`ContentPolicyGuardrail.cs`) and on each streamed update, refusing by pattern index
   and never echoing the text that matched (`InspectAnswerText`). While at least one
   blocked-response pattern is configured the policy asks the client for a hold-back window of
   `StreamedHoldBackCharacters` (`ContentPolicyGuardrail.cs`; `ContentPolicySettings.cs`, default 128, validated 0 to 4096), so a pattern split across two
   updates is caught before any of it reaches the caller; a match longer than the window can still
   straddle released text on the streamed path (`MMCA.Common/CHANGELOG.md`). Only user-role and
   tool-role messages are ever rewritten, never the application's system prompt or a prior assistant
   turn (`Redact` at `ContentPolicyGuardrail.cs`, role filter). Within a rewritten
   message an item with no marker passes through by reference, and a rebuilt text item or tool result
   keeps its metadata, a tool result also its call id (`RedactContent`, `RebuildResult`), and both policies keep
   `ChatMessage.CreatedAt` on the message they rebuild (`PiiRedactionGuardrail.cs`),
   since v1.261.0 (`MMCA.Common/CHANGELOG.md`, L244). A configured pattern that does not compile fails the host at
   startup rather than on a user's request (`Validate` at `ContentPolicySettings.cs`, the error, `ValidateOnStart` at
   `Guardrails/GuardrailServiceCollectionExtensions.cs`), and
   `AddContentPolicyGuardrail(IConfiguration)` (`GuardrailServiceCollectionExtensions.cs`)
   registers one singleton under both interfaces. It is the `IPromptInjectionGuardrail`
   the framework ships (`ContentPolicyGuardrail.cs`), so registering it is what satisfies
   `Ai:RequireGuardrail`; the PII policy alone does not, because it strips contact details and lets
   injected instructions through. Nor does it satisfy `Ai:RequirePiiRedaction`, which the PII policy does. `BlockedResponsePatterns` is empty by default
   (`ContentPolicySettings.cs`) by design: which responses to refuse is a domain judgement, so the
   framework ships the mechanism and each host supplies its patterns or its own response gate (the
   reason is on the type and the property). `PiiRedactionGuardrail` ships from
   MMCA.Common v1.207.0 and `ContentPolicyGuardrail` from v1.208.0 (`MMCA.Common/CHANGELOG.md`), and the tool-result inspection from v1.335.0 (`MMCA.Common/CHANGELOG.md`).

8. **The configuration surface is one section, validated, and the switch is the registration.**
   `AiSettings` (`MMCA.Common/Source/Core/MMCA.Common.AI/AiSettings.cs`) binds `Ai` and
   carries `Enabled`, `Provider`, `Model`, `ApiKey`, `Endpoint`, `MaxOutputTokens` (default 1024), `Timeout` (default 30 seconds), `AllowTools`, `RequireGuardrail`, `RequirePiiRedaction` (both default true), `EnableCache`, `CacheTtl`
   (the lifetime of a cached response, default one hour, applied by the namespaced
   cache wrapper because the caching client writes no expiry of its own, `DependencyInjection.cs`)
   and `PerCallInputTokenBudget` (`AiSettings.cs`). `Provider`, `Model` and `ApiKey` are required, and the
   `Endpoint` rules checked, only once `Enabled` is true (early exit), so
   the section ships in every appsettings file; `CacheTtl` must be positive. When `Ai:Enabled` is false the host still gets the
   bound `AiSettings` (`DependencyInjection.cs`, and the provider validator on the
   configuration overload, which passes a disabled host at once, `Providers/AiProviderValidator.cs`, so only the `[Range]` annotations on `MaxOutputTokens` and `PerCallInputTokenBudget` still apply) but **no `IChatClient` is registered** (`DependencyInjection.cs`): a consumer gates on
   `GetService<IChatClient>()` being present, not on a flag it has to read, so a feature with no key
   in a given environment is off by construction.

9. **A prompt is a versioned contract, and the framework computes its identity.** `PromptContract`
   (`MMCA.Common/Source/Core/MMCA.Common.AI/PromptContract.cs`) is a record of name, version,
   model and system prompt whose `Hash` is the lowercase hex SHA-256 of those four joined,
   each with its line endings normalized to LF first, so the same prompt hashes identically on
   Windows and Linux and `core.autocrlf` cannot trip a CI gate. The hash is computed on each read
   rather than cached, because a record's copy constructor would carry a cached hash through a `with`
   expression and describe the prompt the copy came from. `ToChatOptions` and
   `Apply` stamp `mmca.prompt.name`, `mmca.prompt.version` and `mmca.prompt.hash` onto the
   request, which is how the identity reaches the meter and, through
   `PromptTaggingChatClient`, the trace.

10. **The evaluation harness is framework code, and the framework runs it on itself.**
    `MMCA.Common.AI.Testing` ships `ReplayChatClient`
    (`MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/ReplayChatClient.cs`), an offline `IChatClient` that
    answers from recordings and captures what went out; `RecordedResponses` (`RecordedResponses.cs`), which
    reads and writes a `ChatResponse` through `AIJsonUtilities.DefaultOptions`, the abstraction's own JSON
    shape and never a vendor wire format, so a provider swap cannot invalidate a corpus;
    `GoldenReplayTestsBase` (`GoldenReplayTestsBase.cs`), which replays every case through the subclass's real
    code path with a fresh client per case, collects failures rather than stopping at the first and fails an
    EMPTY corpus, because an evaluation that evaluates nothing passes forever; every `GoldenReplayCase`
    records the hash of the prompt contract it was recorded against (`GoldenReplayCase.cs`), and the base
    fails, naming each stale case, when that hash differs from the `CurrentContract` the subclass supplies
    (`GoldenReplayTestsBase.cs`, the fact), so a prompt change cannot pass against recordings of the old
    prompt; and `PromptContractPinTestsBase` (`PromptContractPinTestsBase.cs`), whose two facts fail a
    contract with no recorded hash and a recorded hash that no longer matches, against a pin file the subclass
    names. It also ships deterministic answer scoring: `IResponseScorer` (`IResponseScorer.cs`, its
    `ResponseScore`), four scorers in `ResponseScorers` (`ResponseScorers.cs`: `MustInclude`,
    `MustNotInclude`, `Length`, `JsonShape`), and `ScoredCorpusTestsBase` (`ScoredCorpusTestsBase.cs`), which
    scores every committed recording of a corpus offline with the scorers each case declares and fails,
    listing every failing case and reason, when the pass rate falls below the subclass's `MinimumPassRate`; a
    model judge stays a consumer's own `IResponseScorer`, outside the per-PR gate (since v1.339.0,
    `MMCA.Common/CHANGELOG.md`). The package takes the governed package and no vendor SDK
    (`MMCA.Common.AI.Testing.csproj`). The framework then subclasses all three bases over a reference contract
    nobody deploys (`MMCA.Common/Tests/Core/MMCA.Common.AI.Tests/Evaluation/ReferencePrompts.cs`), a
    three-case corpus (`ReferenceGoldenReplayTests.cs`, cases), a pin file (`ReferencePromptContractTests.cs`,
    path, the recorded hash at `Evaluation/Golden/prompt-versions.json`) and a scored corpus at a 1.0 pass
    rate (`ReferenceScoredCorpusTests.cs`, threshold), so the gate and the prompt-change protocol run on every
    MMCA.Common pull request rather than only in the repos that consume them.

11. **Spend is metered once, framework-wide.** `AiUsageMeter`
    (`MMCA.Common/Source/Core/MMCA.Common.AI/Observability/AiUsageMeter.cs`) publishes `mmca.ai.input_tokens`,
    `mmca.ai.output_tokens` and the `mmca.ai.call.duration` histogram on the meter `MMCA.Common.AI`, each
    tagged `model`, `prompt_name`, `prompt_version` and `provider`. `UsageRecordingChatClient`
    (`Chat/UsageRecordingChatClient.cs`) records the provider's own reported numbers rather than an estimate,
    on the buffered path and on the streaming path from the `UsageContent` item the provider delivers
    (`RecordUsageIn`). The `provider` tag is read from the inner client itself: `ResolveProviderName` takes
    `ChatClientMetadata.ProviderName` when the adapter reports one, so a foreign client supplied through the
    factory overload is metered as what it is, and falls back to the configured name, lower-cased to match the
    convention the adapters use. A usage the provider did not report records nothing: an absent number must
    not read as a zero on a spend dashboard.

## Rationale
- **These rules belong to the call, not to the feature.** An output ceiling, a timeout, a tool gate
  and a token counter are true of every model call anybody will ever write here. Shipping them as a
  package makes the second feature cheaper than the first, which is the opposite of what imitation
  produces.
- **A package that names a vendor is a package that has chosen for its consumers.** The governed
  half needs nothing from an SDK except an `IChatClient`, so holding one would pin a vendor, a wire
  format and a transitive dependency on every host, including the ones that configured a different
  provider. One factory contract and one adapter package per provider make a swap a package
  reference, a registration call and a configuration value, with nothing else in the host changing
  (`IAiProviderFactory.cs`).
- **A default is a suggestion and a bound is not.** The provider client is handed the model and the
  ceiling as its defaults (`AnthropicAiProviderFactory.cs`), and `BoundedChatClient` still
  pins and clamps per call. A governance layer that can be talked out of its limits by a caller
  argument is documentation.
- **Off by absence beats off by flag.** Registering no client when `Ai:Enabled` is false means a
  feature cannot half-run against a missing key: the dependency is either resolvable or the code path
  does not exist. A boolean everyone has to remember to check is the version of this that fails.
- **A refusal at registration beats a finding at review.** "We shipped a model call and nothing
  inspects it" and "we turned tools on and nothing decides which" are both deployment failures now,
  with the fix in the message (`DependencyInjection.cs`). A bound nobody reaches is not a
  bound, and the tenth user is the wrong person to discover it.
- **Hashing the prompt is what makes a model dependency evaluable at all.** Recorded golden answers
  are valid for one exact combination of name, version, model and text. Deriving the identity from
  all four means an edit without a version bump still moves the hash, so the evaluation cannot be
  skipped by forgetting, which is exactly the property ADR-111's `PromptContractTests` proved worth
  having.
- **A corpus recorded in the abstraction's shape outlives the provider that produced it.** Storing
  the vendor's own envelope would tie every recorded answer to the adapter that made it, so a
  provider swap would mean re-recording the corpus and losing the regression history it exists to
  hold (`RecordedResponses.cs`). The code under test only ever sees a `ChatResponse`, so the
  recording is one too.
- **Least privilege needs a middle position.** "No tools" and "every tool the caller attached" are
  the two positions a boolean has; the rubric asks for explicit, authorized, confirmable tools
  (`ArchitectureEvaluationCriteria.md`). An intersection of policies plus a per-request
  confirmation for consequential tools is that middle position, and reading is recoverable where
  writing is not (`ChatToolPolicy.cs`).
- **One meter name across every app is what makes a dashboard portable.** A per-feature meter means a
  per-feature query, and the spend question is asked across services, not within one. Reading the
  `provider` tag from the client rather than from configuration keeps that dashboard honest when the
  client did not come from the configured adapter.

## Trade-offs
- **Off by absence puts a null on the consumer.** Because no client is registered when `Ai:Enabled`
  is false, a feature resolves the client with `GetService` and holds a nullable dependency: ADC's
  registration does exactly that and its scoring service takes `IChatClient?`
  (`MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs`, `GetService`, `SessionScoringService.cs`). The disabled path is a branch the consumer writes, not a flag the
  framework reads for it.
- **A provider is now two references and a name, not one.** A host has to add the adapter package
  beside the governed one and call its registration method; the governed package cannot fall back to
  a provider it was never handed. The compensation is that the failure is a boot failure naming the
  registered providers (`AiProviderValidator.cs`) rather than a missing type at compile time or
  a surprise at the first call.
- **Spend is queried under framework names, and the `provider` dimension changed value.** ADC's token
  counters report on `MMCA.Common.AI` under the framework's counter names, so the App Insights spend
  alert and any saved query key on those rather than on a per-service meter; the host adds no meter of
  its own, since `MMCA.Common.Aspire` exports `MMCA.Common.AI`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`). Reading the tag
  from the client's metadata also moves the value from `Anthropic` to `anthropic`, which a saved query
  has to follow in the same release (`MMCA.Common/UPGRADING.md`).
- **An enabled host is refused at startup, not on a first request.** Options validation fails a blank
  `Ai:Provider`, `Ai:Model` or `Ai:ApiKey` (`AiSettings.cs`), a `Timeout` at or below zero or above the
  one-hour cap, a `CacheTtl` at or below zero, a `MaxOutputTokens` or `PerCallInputTokenBudget` outside its
  `[Range]`, a provider name no factory matches (`Providers/AiProviderValidator.cs`), and an `Ai:Endpoint`
  that is relative (since v1.207.0) or, outside Development, not https (`AiSettings.cs`; the https rule is a
  breaking change of v1.313.0, `MMCA.Common/CHANGELOG.md`, `MMCA.Common/UPGRADING.md`). Three more are
  registration failures (`RefuseAnUngovernedHost`, `DependencyInjection.cs`): `Ai:RequireGuardrail` true with
  no `IPromptInjectionGuardrail`, `Ai:RequirePiiRedaction` true with no `IPiiRedactor`, and `Ai:AllowTools`
  with no `IChatToolPolicy`. A host that registers the content policy is also refused for a pattern that
  is blank or does not compile, an empty `RedactionPlaceholder` or a `StreamedHoldBackCharacters` outside its range
  (`Guardrails/ContentPolicySettings.cs`). Pinning the model refuses per call
  instead: a `PromptContract` that disagrees with `Ai:Model` becomes a refused call
  (`MMCA.Common/UPGRADING.md`). That is the intended direction, and each default that can refuse was a
  breaking one.
- **The input budget is an estimate, and says so.** It reads the instructions, message and reasoning
  text, tool results and tool-call arguments, so images, tool schemas, provider-side additions and
  non-Latin scripts are under-counted (`BoundedChatClient.cs`). It is a runaway guardrail with headroom, never a billing figure.
  The authoritative numbers arrive after the call.
- **A cache hit still records usage.** `UsageRecordingChatClient` sits inside the optional response
  cache, so a hit counts what the call would have cost rather than what was billed
  (`DependencyInjection.cs`). The provider span is absent on a hit, so the two are
  distinguishable, but a spend graph read without that context over-reports.
- **The framework ships two content policies, and both are narrow.** Contact-detail redaction
  (`PiiRedactionGuardrail.cs`) and the injection and blocked-response policy
  (`ContentPolicyGuardrail.cs`) are shipped because neither judgement varies by application: a
  phone number is never evidence for anything a model is asked, and an imperative aimed at the model
  is never the input's own argument. The built-in marker list stays deliberately small (eight
  phrases, `ContentPolicyGuardrail.cs`) so ordinary prose about instructions or an initial
  prompt survives it (`ContentPolicyGuardrailTests.cs`); a list broad enough to catch every
  phrasing would redact the evidence it was protecting. Everything that depends on what the input IS
  stays where ADR-111 put it, in the feature that knows: delimiting untrusted input, escaping it,
  constraining the response schema, and any domain-specific check (`IChatGuardrail.cs`). A
  second feature still makes those decisions for itself, and an application with a stricter idea of
  its own content adds `Ai:ContentPolicy:AdditionalRequestPatterns` (`ContentPolicySettings.cs`)
  or registers a guardrail of its own.
- **The streamed path inspects a bounded window, not the answer.** Per-update inspection stops a
  stream at the offending update, but the caller has already seen everything released before it.
  A guardrail's hold-back window narrows that: a match of at most N characters split across updates
  is caught before any of it is released, at a latency of N characters (plus at most one update, `ContentPolicySettings.cs`), but a match longer than the window can still straddle released
  text, and a rule that needs the whole answer still belongs on the buffered path
  (`GuardrailChatClient.cs`, `MMCA.Common/CHANGELOG.md`). Buffering a whole streamed answer
  would defeat the reason a caller chose streaming, but the window is each guardrail's own choice:
  the client clamps it at `0` from below and sets no ceiling (`GuardrailChatClient.cs`, `IChatGuardrail.cs`), so a custom guardrail reporting a very large window holds back that much.
  Only the content policy's window is validated, to 4096 characters at most
  (`ContentPolicySettings.cs`).
- **The framework ships the evaluation harness, not the evaluation.** The replay client, the golden
  base, the pin base, the scored-corpus base, four deterministic scorers and the protocol are
  framework code; the corpus, which scorers each case declares, the pass-rate threshold and any
  live-judge tier remain the feature's, because only the feature knows what a good answer is. The
  framework's own reference contract proves the bases work, not that any product prompt is good.
- **Retrieval stays out of scope.** Nothing here addresses vector or hybrid search, embedding
  freshness or retrieved-content injection; the rubric's retrieval criterion
  (`ArchitectureEvaluationCriteria.md`) is answered by the feature that builds one, if one ever
  is.
- **An optional package nobody installs governs nothing.** Store and Helpdesk adopt none of this until
  a feature of theirs calls a model, which is the correct answer and also means the rules are proven
  by exactly one consumer for now.

## Consequences
- **ADC's `SessionScoringService` runs on `IChatClient`** (`SessionScoringService.cs`). The
  port `IAiScoringService` stays, `PromptVersion` stays and keeps being persisted with every score,
  and the two-tier evaluation gate stays. The module holds no hand-written provider request, no
  free-standing model literal and no per-service meter; its output ceiling is one named constant that `Ai:MaxOutputTokens` clamps again.
- **Upgrading across this release is a mapped change, not a silent one.**
  `MMCA.Common/UPGRADING.md` carries the old-to-new table (the removed `AiProvider` enum, the
  `string? configuredProvider` constructor, the factory), the four mechanical steps for a host on the
  Anthropic provider, the `provider` tag casing change and the three new default bounds.
- **ADC runs on the adapter package, the shipped guardrails and the harness.** The Conference module
  references `MMCA.Common.AI` alone (`MMCA.ADC.Conference.Infrastructure.csproj`); the host
  references the adapter (`MMCA.ADC.Conference.Service.csproj`) and calls
  `AddAnthropicAiProvider()` (`MMCA.ADC.Conference.Service/Program.cs`),
  `AddConferenceAiGuardrails(configuration)` and `AddMmcaChatClient`.
  `AddConferenceAiGuardrails` (`MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs`)
  registers `AddPiiRedactionGuardrail()`, `AddContentPolicyGuardrail(configuration)`
  and the module's own `SessionScoreResponseGuardrail`. The golden suite runs on the shipped
  bases (`GoldenReplayTests.cs`, `PromptContractTests.cs`).
- **Store and Helpdesk adopt nothing.** Section 16 remains N/A for both until a product feature of
  theirs calls a model.
- **Section 16 scores M4/I9 for ADC.** Token usage, model id and prompt version reach telemetry
  through one shared source, the per-call ceiling is clamped by configuration at the framework
  boundary, and `GuardrailChatClient` is composed because `AddConferenceAiGuardrails` registers three
  guardrails (`Website/docs-src/governance/adc-ArchitectureScorecard.md`). The framework side of
  that is the shipped `PiiRedactionGuardrail`, `ContentPolicyGuardrail` and the
  `Ai:RequireGuardrail` default; the ADC side is the registration above.

## Revision (2026-10-01)
No decision or rationale changed; the current-state sections now match the code. ADC adopted the package
fully: the host calls `AddAnthropicAiProvider()`
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`) and `AddConferenceAiGuardrails`, which
registers the PII and content policies plus a module response guardrail
(`MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs`), and section 16 reads M4/I10
(`Website/docs-src/governance/adc-ArchitectureScorecard.md`). Both content policies are released, in v1.207.0
and v1.208.0 (`MMCA.Common/CHANGELOG.md`). Three v1.213.0 changes harden the boundary without changing it:
`PiiRedactionGuardrail` also redacts reasoning text, string tool results and string tool-call arguments
(`PiiRedactionGuardrail.cs`, `CHANGELOG.md`), a consequential-tool marker in an unrecognised shape reads as
consequential (`ChatToolPolicy.cs`, `CHANGELOG.md`), and `Ai:Timeout` is capped at one hour (`AiSettings.cs`,
validated). The scorer is now `SessionScoringService`, and its 256-token ceiling is a module constant
(`SessionScoringService.cs`, set on the request) rather than a field of the prompt contract
(`PromptContract.cs`). Refreshed citations: the ADC scorer, registration and host lines, `AiSettings`,
`ChatToolPolicy`, `GuardrailServiceCollectionExtensions`, `ContentPolicyGuardrail`, `ReplayChatClient`, the
`[1.207.0]` block of `MMCA.Common/UPGRADING.md` and the Anthropic SDK pin (12.52.0).

## Revision (2026-10-06)
- The official Anthropic SDK pin is 12.53.0 (`MMCA.Common/Directory.Packages.props`), not 12.52.0;
  decision item 2 now also states the OpenAI adapter's pins (`Microsoft.Extensions.AI.OpenAI` 10.10.1 and `OpenAI` 2.14.0). No decision, rationale or trade-off changed.
- The PII and content-policy release entries now point at the specific CHANGELOG lines
  (`MMCA.Common/CHANGELOG.md`); the v1.213.0 hardening recorded in the 2026-10-01
  revision sits at `CHANGELOG.md`, and the PII content switch at
  `PiiRedactionGuardrail.cs`.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. No decision, rationale or trade-off changed in direction; the PII policy's
scope grew.

1. Decision item 7 now states that `PiiRedactionGuardrail` redacts tool results and tool-call
   arguments that arrive as `JsonElement` values as well as strings, rewriting only string values
   (`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/PiiRedactionGuardrail.cs`, `RedactJson`), released in v1.232.0 (`MMCA.Common/CHANGELOG.md`, M195).
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. No decision, rationale or trade-off changed in direction; the PII policy
gained two pass-through cases and metadata preservation in v1.247.0 and three package pins moved.

1. Decision item 7 now states that `PiiRedactionGuardrail` passes a reasoning block carrying
   `ProtectedData` through unredacted and an item with nothing to redact through by reference, and
   that a rebuilt item keeps `AdditionalProperties`, `Annotations`, `InformationalOnly` and
   `Exception` but not `RawRepresentation`
   (`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/PiiRedactionGuardrail.cs`), released in v1.247.0 (`MMCA.Common/CHANGELOG.md`, M239). A rebuilt
   item carried no `RawRepresentation` before v1.247.0 either; that release added the
   pass-through cases and the metadata copy.
2. Decision items 1 and 2 state the current pins: `Microsoft.Extensions.AI` 10.11.0, the Anthropic
   SDK 12.60.0 and `Microsoft.Extensions.AI.OpenAI` 10.11.0, with `OpenAI` unchanged at 2.14.0
   (`MMCA.Common/Directory.Packages.props`).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. No decision, rationale or trade-off changed in direction; the Anthropic
SDK took a major-version bump, the content policy gained the PII policy's item fidelity in v1.261.0, and the
live sections' section 16 score is corrected.

1. Decision item 2 states the Anthropic SDK pin as 13.3.0
   (`MMCA.Common/Directory.Packages.props`); the adapter's construction is unchanged
   (`MMCA.Common/Source/Core/MMCA.Common.AI.Anthropic/AnthropicAiProviderFactory.cs`).
2. The Context and Consequences state ADC's section 16 score as M4/I9, which is what the scorecard
   row carries (`Website/docs-src/governance/adc-ArchitectureScorecard.md`) and what the
   2026-09-19 Status sentence already said; they read M4/I10.
3. Decision item 7 states that `ContentPolicyGuardrail` passes a user content item with no marker
   through by reference, keeps `AdditionalProperties` and `Annotations` on a rebuilt text item,
   and that both shipped policies keep `ChatMessage.CreatedAt`
   (`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/ContentPolicyGuardrail.cs`, `PiiRedactionGuardrail.cs`), released in v1.261.0 (`MMCA.Common/CHANGELOG.md`, L244). The
   metadata copy now lives in one internal helper both policies call
   (`Guardrails/ContentMetadata.cs`, `RawRepresentation` still not copied).
4. Decision item 3 states that the type-level rule matches the undotted namespace root
   `MMCA.Common.AI` while assembly classification keeps the dotted prefix
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Layering/ArchitectureRules.Ai.cs`, reason).
5. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. No decision, rationale or trade-off changed; the release dating of both
guardrails and of the v1.261.0 metadata fix is unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. No decision changed in direction; the pipeline, the refusals, the
guardrails and ADC's wiring are unchanged. Package pins moved, v1.313.0 added an https endpoint rule the live
sections did not state, and the disabled-path wording overstated what is skipped.

1. Decision items 1 and 2 state the current pins: `Microsoft.Extensions.AI` and
   `Microsoft.Extensions.AI.OpenAI` take `$(MmcaExtensionsVersion)`, 10.11.1 on net10.0 and 11.0.1 on net11.0
   (`MMCA.Common/Directory.Packages.props`), the Anthropic SDK is 13.12.0 and `OpenAI` 2.15.0, the two vendor
   SDKs on one pin for both frameworks. The extensions train and Anthropic 13.12.0 shipped in v1.315.0
   (`MMCA.Common/CHANGELOG.md`), `OpenAI` 2.15.0 in v1.285.0 (`MMCA.Common/CHANGELOG.md`). `MMCA.Common.AI`
   still has exactly one runtime package (`MMCA.Common.AI.csproj`; MinVer is build-only).
2. Decision item 2 and the Trade-offs state that an enabled host's `Ai:Endpoint` must be an absolute
   URI, and https outside Development, or options validation fails at startup
   (`MMCA.Common/Source/Core/MMCA.Common.AI/AiSettings.cs`, called, skipped while
   disabled), with Development read from the host environment stamped by a
   `PostConfigure` (`DependencyInjection.cs`) and failing closed (`AiSettings.cs`).
   The absolute-URI rule dates from v1.207.0; the https rule is a breaking change of v1.313.0
   (`MMCA.Common/CHANGELOG.md`, `MMCA.Common/UPGRADING.md`). The Trade-offs bullet now lists
   every startup refusal an enabled host can meet: the required `Provider`, `Model` and `ApiKey`
   (`AiSettings.cs`), the `Timeout` bounds, an unmatched provider
   (`Providers/AiProviderValidator.cs`), the endpoint rules, the two registration refusals and
   an uncompilable content-policy pattern, with the pinned model kept as a per-call refusal.
3. Decision item 8, the Rationale and the Trade-offs state that a disabled host registers no `IChatClient` but
   does get the bound `AiSettings` and, on the configuration overload, the provider validator
   (`DependencyInjection.cs`); both `AiSettings.Validate` and the provider validator return early for a
   disabled host (`AiSettings.cs`, `Providers/AiProviderValidator.cs`), so only the `[Range]` annotations
   (`AiSettings.cs`) still apply. They read "nothing is registered", as the lead of the code's own remark
   still does (`DependencyInjection.cs`) although its body names the bound settings.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-11-24)

MMCA.Common v1.317.0 narrows `Ai:RequireGuardrail` to a prompt-injection defense: only a guardrail or
redactor whose implementation type implements `IPromptInjectionGuardrail` satisfies it, so a host whose
only guardrail is the PII redactor is refused at startup. `ContentPolicyGuardrail` implements the marker.
The empty default of `BlockedResponsePatterns` is kept and its reason is written on the settings type.
`GoldenReplayCase` gains the prompt-contract hash it was recorded against, and `GoldenReplayTestsBase`
gains the `CurrentContract` member and a fact that fails a recording made against a different contract.
Consumer changes are in `MMCA.Common/UPGRADING.md` under 1.317.0.

## Revision (2026-12-05)

MMCA.Common v1.335.0 removes `IAiTokenEstimator`: `BoundedChatClient.EstimateInputTokens(messages, options)`
is the only estimate, and it counts tool results and tool-call arguments in their serialized form beside the
text (`BoundedChatClient.cs`). `ContentPolicyGuardrail` treats a tool-role message and a tool result as
untrusted input, matched and redacted like user text (`ContentPolicyGuardrail.cs`). `Ai:CacheTtl`
(`AiSettings.cs`, default one hour) is the lifetime the namespaced cache wrapper gives every cached response
(`DependencyInjection.cs`). Consumer changes are in `MMCA.Common/UPGRADING.md` under 1.335.0.

## Revision (2026-12-06)
Re-verified against current source. No decision changed in direction; the pipeline, the refusals, the
guardrails' behavior and ADC's registrations are unchanged. The Anthropic SDK pin moved, ADC's host no longer
registers the framework meter itself, the PII policy's JSON rewriting moved into a shared helper.

1. Decision item 2 states the Anthropic SDK pin as 13.16.0
   (`MMCA.Common/Directory.Packages.props`), shipped in v1.330.0
   (`MMCA.Common/CHANGELOG.md`). The other AI pins are unchanged in value:
   `Microsoft.Extensions.AI` and `Microsoft.Extensions.AI.OpenAI` on `$(MmcaExtensionsVersion)`
   (10.11.1, 11.0.1) and `OpenAI` 2.15.0.
2. The Context and the Trade-offs no longer cite a meter registration in ADC's Conference host: no
   `MMCA.ADC/Source` code file calls `AddMeter` or registers the `MMCA.Common.AI` meter or trace source by
   name, and the meter and trace source are exported by `MMCA.Common.Aspire`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`).
3. Decision item 7 states that `PiiRedactionGuardrail` rewrites `JsonElement` string values through
   the internal `JsonStringValues` helper it shares with `ContentPolicyGuardrail`
   (`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/JsonStringValues.cs`, `Rewrite`, `WriteRewritten`, numbers, booleans and nulls copied; called at
   `PiiRedactionGuardrail.cs` and `ContentPolicyGuardrail.cs`). The PII policy's own
   `RedactJson` and `WriteRedacted` no longer exist.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. No decision changed in direction; the pipeline order, the registration
refusals, ADC's wiring and its section 16 score (M4/I9) are unchanged. Three shipped behaviors the live
sections did not record are added, the streamed-path trade-off is restated because it was partly false, and
the Anthropic SDK pin moved.

1. Decision item 7 and the Trade-offs state the streamed hold-back window: the default interface
   member `IChatGuardrail.StreamedHoldBackCharacters` (`MMCA.Common/Source/Core/MMCA.Common.AI/Chat/IChatGuardrail.cs`, `0` by default), honored by `GuardrailChatClient` for any guardrail (`Chat/GuardrailChatClient.cs`, `WithTail`), and used by `ContentPolicyGuardrail` only while a blocked-response
   pattern is configured (`Guardrails/ContentPolicyGuardrail.cs`; `ContentPolicySettings.StreamedHoldBackCharacters` at `ContentPolicySettings.cs`, default 128, at most 4096), released in v1.339.0 (`MMCA.Common/CHANGELOG.md`). The
   trade-off read that a rule needing the whole text has to accumulate it inside the implementation
   and that the framework does no buffering; the framework now holds back a bounded window, and only
   a match longer than that window still escapes the streamed path.
2. Decision item 10 and the Trade-offs state the deterministic scoring the evaluation harness ships:
   `IResponseScorer` (`MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/IResponseScorer.cs`),
   `ResponseScorers` (`ResponseScorers.cs`, `MustInclude`, `MustNotInclude`, `Length` and `JsonShape`) and `ScoredCorpusTestsBase`
   (`ScoredCorpusTestsBase.cs`, `MinimumPassRate`), which the framework runs on itself
   (`MMCA.Common/Tests/Core/MMCA.Common.AI.Tests/Evaluation/ReferenceScoredCorpusTests.cs`, 1.0), released in v1.339.0 (`MMCA.Common/CHANGELOG.md`). The feature still owns which
   scorers each case declares and the pass-rate threshold.
3. Decision items 6 and 7 state the v1.328.0 prompt-injection hardening
   (`MMCA.Common/CHANGELOG.md`): `BoundedChatClient` refuses a buffered or streamed response
   that calls a tool the request did not offer (`Chat/BoundedChatClient.cs`, called), the built-in markers accept any whitespace between words, and every marker is matched
   with invisible characters removed (`Guardrails/ContentPolicyGuardrail.cs`, `InvisibleText.Strip`).
4. Decision item 2 states the Anthropic SDK pin as 13.18.0
   (`MMCA.Common/Directory.Packages.props`), shipped in v1.341.0 (`MMCA.Common/CHANGELOG.md`).
   The other AI pins are unchanged in value: `Microsoft.Extensions.AI` and
   `Microsoft.Extensions.AI.OpenAI` on `$(MmcaExtensionsVersion)` (10.11.1, 11.0.1) and `OpenAI` 2.15.0.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. No decision changed in direction; the order of the pipeline's layers, the
registration refusals, the guardrails and ADC's registrations are unchanged. The logging layer is now composed
on a Development host only, and two package pins moved.

1. Decision item 4 states that the `Logging` layer is present only on a host positively identified as
   Development (`MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`, the type
   remark), because the logging client writes whole prompts and responses at `Trace`; it
   read as an unconditional layer. Released in v1.343.0 (`MMCA.Common/CHANGELOG.md`) and pinned by
   `MMCA.Common/Tests/Core/MMCA.Common.AI.Tests/AiProviderSelectionTests.cs`. ADC
   takes the package at 1.346.0 (`MMCA.ADC/Directory.Packages.props`), so it runs this behavior.
2. Decision items 1 and 2 state the current pins: the Anthropic SDK at 13.21.0
   (`MMCA.Common/Directory.Packages.props`) and `$(MmcaExtensionsVersion)` at 11.1.0 on net11.0, both shipped in v1.346.0 (`MMCA.Common/CHANGELOG.md`). The net10.0 value stays 10.11.1 and `OpenAI` stays 2.15.0.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-22)
MMCA.Common v1.350.0 makes redaction of prompts the default rather than a choice nobody is asked to
make. A host could enable the client with the content policy alone, and contact details then left the
process with no refusal. `Ai:RequirePiiRedaction` (default true) refuses that at registration.
`PiiRedactionGuardrail` carries the new `IPiiRedactor` marker, and an application's own redactor takes
it to count. ADC registers the redactor already, so its host starts unchanged.

## Revision (2027-01-01)
Re-verified against current source. No decision changed in direction; the pipeline, the refusals, the
guardrails and ADC's registrations are unchanged. The live sections credited the scoring module with redaction
rules it does not hold and listed the settings and the startup refusals incompletely.

1. The Context states that the scoring module owns the prompt text, the response schema and the response
   guardrail, and that the request redaction rules are the framework's `PiiRedactionGuardrail` and
   `ContentPolicyGuardrail`. `SessionScoringService` removes no contact details itself
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Sessions/Scoring/SessionScoringService.cs`);
   `AddConferenceAiGuardrails` registers both framework policies
   (`MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs`). The Context also states what
   `SessionScoreResponseGuardrail` blocks: a model refusal, an empty answer or an incomplete score object.
2. Decision item 8 lists `RequirePiiRedaction` among the settings `AiSettings` carries, and names the two
   `[Range]` properties still validated on a disabled host
   (`MMCA.Common/Source/Core/MMCA.Common.AI/AiSettings.cs`).
3. The Trade-offs name three registration refusals, adding `Ai:RequirePiiRedaction` with no `IPiiRedactor`
   (`RefuseAnUngovernedHost` in `MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`), and add the
   `CacheTtl`, `MaxOutputTokens` and `PerCallInputTokenBudget` checks (`AiSettings.cs`) and the content
   policy's blank-pattern, `RedactionPlaceholder` and `StreamedHoldBackCharacters` checks
   (`Guardrails/ContentPolicySettings.cs`).
4. Decision item 2 no longer restates the Anthropic SDK version, which moves with dependency releases; the pin
   lives in `MMCA.Common/Directory.Packages.props`.

## Related
[ADR-111](111-ai-session-scoring-governance.md) (the record this one extends: every scoring-specific
rule, the prompt-change protocol, the golden and live evaluation tiers, the input and output
guardrails and the budgeted ceiling alert stay there and are not superseded),
[ADR-041](041-observability-and-telemetry.md) (the telemetry posture the meter and the
`ActivitySource` join, and the reason both share one name),
[ADR-110](110-rubric-v2-category-realignment.md) (the rubric revision that created section 16),
[ADR-015](015-architecture-fitness-functions.md) (the shared rule library
`AiDependencyIsolationTestsBase` ships in),
[ADR-101](101-common-metapackage.md) (why an optional package stays out of the metapackage),
[ADR-070](070-fail-fast-configuration-contract.md) (the bind-validate-on-start contract `AiSettings`
follows),
[ADR-061](061-runtime-secret-management.md) (the Key Vault path `Ai:ApiKey` binds from in
production),
[ADR-016](016-lockstep-versioning-masstransit-pin.md) (the lockstep release the package and its
adapters ship in and the consumer bump that carries ADC onto them).
