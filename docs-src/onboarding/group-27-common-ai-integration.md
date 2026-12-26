# 27. Common AI Integration

**What this chapter covers.** This group is the framework's *language-model boundary*, in both
directions: the optional `MMCA.Common.AI` package that turns a call to an LLM provider into an
ordinary, governed external dependency, and the opt-in `MMCA.Common.Mcp` package that lets a model
client call a module's queries as tools. Four questions shape every type on the chat side. *What is this call allowed to do?* (a pinned
model, a clamped output ceiling, a wall-clock budget, a policy-gated tool list, an optional input
ceiling). *What may it say, and what may it answer?* (redactors that rewrite a request before
any guardrail reads it, and guardrails that can refuse the request, the response or a single streamed
fragment). *What did it cost, how long did it take, and which prompt spent it?* (two token counters
plus a latency histogram on one framework-wide meter, all tagged by prompt name, version and
provider, with the same prompt identity stamped on the trace). *Which exact prompt produced this
answer?* (a versioned contract whose SHA-256 hash is what an evaluation gate records against). The 57 types answering those questions ship in five packages. The core `MMCA.Common.AI` holds the
settings, the composition entry point, four delegating clients (bounds, guardrails, metering, prompt
tagging), the guardrail, redactor and tool-policy contracts, the prompt-injection and personal-data marker
interfaces, the two content policies the framework does ship (and the two internal helpers they share), the
provider-factory contract and its startup validator, a meter, the prompt contract and an internal
wrapper that namespaces the response cache. Two adapter
packages, `MMCA.Common.AI.Anthropic` and `MMCA.Common.AI.OpenAI`, each add one provider factory and
one registration method. `MMCA.Common.AI.Testing` is the offline evaluation harness a consumer's test
project subclasses: replay, prompt pinning and deterministic answer scoring. `MMCA.Common.Mcp` carries
the other direction: its 13 types register a Model Context Protocol endpoint, govern and audit each
tool call on it and inspect what a model will read before the endpoint starts. The remaining three, the `MMCA.Common.Text` family, are one internal source file
compiled into both `MMCA.Common.AI` and `MMCA.Common.Mcp`, so the two packages apply one rule for
characters a model reads and a reviewer cannot see. The decision record for the chat side is
[ADR-120](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html), which extends
the feature-level record
[ADR-111](https://ivanball.github.io/docs/adr/111-ai-session-scoring-governance.html); the endpoint
is [ADR-138](https://ivanball.github.io/docs/adr/138-mcp-endpoint-over-module-queries.html).

If you have not yet met the `extension(T)` DI convention or the fail-fast options pattern, skim
[primer section 4](00-primer.md#c-extensiont-types-read-this-once) first: this chapter composes both
and does not re-teach them.

`[Rubric §16, AI-Native Application Architecture]` is the category this whole group exists to
answer. Section 16 asks whether a model dependency is isolated, versioned, evaluated, observed and
bounded in what it may do, rather than being a free-form HTTP call buried in a feature. The package's
shape is a literal reading of that list: isolation is the single `IChatClient` registration over an
[IAiProviderFactory](#iaiproviderfactory), versioning is [PromptContract](#promptcontract),
evaluation is [GoldenReplayTestsBase](#goldenreplaytestsbase),
[PromptContractPinTestsBase](#promptcontractpintestsbase) and
[ScoredCorpusTestsBase](#scoredcorpustestsbase), observation is
[AiUsageMeter](#aiusagemeter) plus [PromptTaggingChatClient](#prompttaggingchatclient), the
configured bounds are [BoundedChatClient](#boundedchatclient) with
[IChatToolPolicy](#ichattoolpolicy) deciding which tools survive them, and the content rules on top
are [IChatRequestRedactor](#ichatrequestredactor) and [IChatGuardrail](#ichatguardrail) run by
[GuardrailChatClient](#guardrailchatclient). The MCP endpoint answers the same section from the
other side, where the model is the caller: [McpToolGovernance](#mcptoolgovernance) decides which
tools a caller may see and call, and [ToolDescriptionInspector](#tooldescriptioninspector) refuses
to serve a description that hides text. `[Rubric §2, Design Patterns]` also applies
throughout, because the mechanism is the decorator: every layer is a `DelegatingChatClient` wrapping
the next, and the provider is a strategy selected by name.

## The configuration surface is the contract

[AiSettings](#aisettings) (`MMCA.Common/Source/Core/MMCA.Common.AI/AiSettings.cs`) binds from the
`Ai` section and holds the pipeline's settings: `Enabled`, `Provider`, `Model`, `ApiKey`, the optional `Endpoint`,
`MaxOutputTokens` (defaulting to 1024 and range-checked 1 to 1,000,000), `Timeout` (defaulting to 30
seconds), `AllowTools`, `RequireGuardrail` and `RequirePiiRedaction` (both defaulting to true),
`EnableCache`, `CacheTtl` (defaulting to one hour) and the optional `PerCallInputTokenBudget` (range 1
to `int.MaxValue`). The content policy described below has a section of its own. The settings doc
comment calls every value here a bound, not a suggestion. The per-call bounds are enforced in
[BoundedChatClient](#boundedchatclient), so a caller cannot opt out by passing different
`ChatOptions`. Nothing in the section names a vendor: `Provider` is a plain string matched against the
names of whatever provider factories the host registered, and
`Endpoint` is what routes any adapter through an AI gateway, a regional endpoint or an
OpenAI-compatible server. `CacheTtl` exists because the response cache key, a hash of the
request, already carries the pinned model but cannot see a change behind it (a re-pointed `Endpoint`,
or a provider moving a model alias to new weights), so the lifetime bounds how long such a stale
answer is served.

Validation is conditional, which is what lets the `Ai` section ship in every appsettings file.
`AiSettings` implements `IValidatableObject` and its `Validate` yields nothing
at all when `Enabled` is false; once the dependency is switched on it requires
`Provider`, `Model` and `ApiKey`, checks `Endpoint`, rejects a non-positive `Timeout` as well as one above `MaxTimeout`, and rejects a non-positive `CacheTtl`. That ceiling is one hour for a reason recorded beside it: a bare number in
configuration binds as days, and a value above roughly 49.7 days makes every call throw where the
timeout is armed. The endpoint rules live in `ValidateEndpoint`: a relative
URI is rejected, and so is any scheme other than https outside Development, because
every call carries `ApiKey` in its request headers. Whether the
host is Development comes from the validation context's `IHostEnvironment` when it carries one and
otherwise from the internal `IsDevelopmentHost` flag, and an
environment it cannot see reads as not Development. The registration stamps that flag in a
`PostConfigure` from the registered environment and chains `ValidateDataAnnotations().ValidateOnStart()`
(`MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`), so a misconfigured host
fails at startup rather than on the first user request: the same fail-fast configuration contract the
rest of the framework follows
([ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html)).
`[Rubric §11, Security]` is in play at `ApiKey`: the property is documented as binding from Key
Vault in production (through `AddAzureKeyVaultConfiguration` in `MMCA.Common.Azure.Startup`) and from
user secrets or an environment variable locally, so the package itself never
decides where the secret comes from.

## The provider is a registered factory, not a type the package names

[IAiProviderFactory](#iaiproviderfactory)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Providers/IAiProviderFactory.cs`) is the whole provider
boundary: a `Name` a configuration file selects it by and a `Create(AiSettings,
IServiceProvider)` that returns the innermost, ungoverned client. The governance pipeline never
sees a vendor type, so swapping the provider is a package reference, a registration call and new
configuration values (`Provider`, `Model`, `ApiKey`). A [PromptContract](#promptcontract) that names the old
model has to change with them, because the bounds layer refuses a request naming any other model. `Create`
receives settings `AiSettings` has already validated on start, so an implementation reads the
provider, model and key as present and repeats none of the checks, and every adapter fails the same
way, at startup, with the same message. Each adapter package ships exactly one
implementation.
[AnthropicAiProviderFactory](#anthropicaiproviderfactory)
(`MMCA.Common/Source/Core/MMCA.Common.AI.Anthropic/AnthropicAiProviderFactory.cs`, name
`Anthropic`) passes the key, the timeout and an optional base URL from `Endpoint` to the
official SDK's `ClientOptions` and adapts the `AnthropicClient` with the SDK's own
`AsIChatClient`, handing it the pinned model and output ceiling as defaults, so nothing
hand-rolls the Messages API over `HttpClient`.
[OpenAiProviderFactory](#openaiproviderfactory)
(`MMCA.Common/Source/Core/MMCA.Common.AI.OpenAI/OpenAiProviderFactory.cs`, name `OpenAI`) builds an `OpenAIClient` from an `ApiKeyCredential` with `NetworkTimeout` and the optional
`Endpoint`, then binds the model through `GetChatClient(model).AsIChatClient()`, reading
the model and key as present because the settings arrive validated. On both adapters
that model is only a default, which a request naming another model overrides, so the per-call model pin in
the bounds layer is what keeps a prompt contract's model meaningful.

Each adapter registers itself through its own `extension(IServiceCollection)` block:
[AnthropicAiServiceCollectionExtensions](#anthropicaiservicecollectionextensions)
(`MMCA.Common/Source/Core/MMCA.Common.AI.Anthropic/DependencyInjection.cs`) exposes
`AddAnthropicAiProvider()` and
[OpenAiServiceCollectionExtensions](#openaiservicecollectionextensions)
(`MMCA.Common/Source/Core/MMCA.Common.AI.OpenAI/DependencyInjection.cs`) exposes
`AddOpenAiProvider()`. Both use `TryAddEnumerable`, so registration is
additive and idempotent and a host can register several providers and pick one per environment in
configuration. [AiProviderValidator](#aiprovidervalidator)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Providers/AiProviderValidator.cs`) closes the loop at
startup. It is an internal `IValidateOptions<AiSettings>` that matches `Provider` against the
registered names case-insensitively and fails with a message listing the registered
providers, or naming both adapter packages and their registration methods when none is registered. It stays silent when the section is disabled or the name is blank, because the
data annotations already report a blank name and one failure should be reported once.

## One entry point, one pipeline, outermost first

[AiServiceCollectionExtensions](#aiservicecollectionextensions)
(`MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`) is the only place the chat client is composed.
It exposes two `AddMmcaChatClient` overloads inside an `extension(IServiceCollection services)` block, the framework's standard public DI shape
([ADR-106](https://ivanball.github.io/docs/adr/106-extension-members-as-public-di-surface.html)): the
configuration form registers [AiProviderValidator](#aiprovidervalidator) and then
delegates to the factory form with `CreateProviderChatClient` as the innermost client. That method resolves every registered [IAiProviderFactory](#iaiproviderfactory), picks the
one whose name matches `Ai:Provider` through the validator's own `Match` and calls its `Create`; its throw, worded by the validator's `DescribeMismatch`, is only a belt for
a host that bypassed the options pipeline. The provider path is therefore nothing more
than the general path with its innermost client supplied. On the factory form `Ai:Provider` is still
required, but it is only the metrics fallback and is matched against nothing.

The registration reads top to bottom as a policy. Bind, stamp the environment and validate. Then, if the section is disabled, **return having registered no client at all**. That absence is the API: a consumer gates on `GetService<IChatClient>()` returning null
rather than on reading a flag. A host that derives `Ai:Enabled` from the key being present, as ADC does,
therefore has the feature off by construction where the key is missing; an enabled section with no key
fails startup validation instead. When enabled, the registration calls
`RefuseAnUngovernedHost`, which makes three refusals at registration time rather than on the tenth
user's request. With `RequireGuardrail` true (its default) and no prompt-injection defense registered
it throws, naming `AddContentPolicyGuardrail(configuration)` as the one-line fix, stating that
`AddPiiRedactionGuardrail()` alone does not satisfy it, and naming the `RequireGuardrail` switch as
the reviewable opt-out. With `RequirePiiRedaction` true (its default) and nothing registered that
redacts personal data it throws the mirror message: `AddPiiRedactionGuardrail()` is the fix, the
content policy alone does not count, and `RequirePiiRedaction` is the opt-out. With `AllowTools` true
and no `IChatToolPolicy` registered it throws too, because every tool would otherwise be silently
stripped. Then the meter is
registered (`AddMetrics` plus `TryAddSingleton<AiUsageMeter>()`) and the client is built
with `AddChatClient` followed by `Use` calls, first-registered being outermost because
`ChatClientBuilder` applies its factories in reverse. The resulting order, outermost
first, is [BoundedChatClient](#boundedchatclient), then the optional
[GuardrailChatClient](#guardrailchatclient), then
[UsageRecordingChatClient](#usagerecordingchatclient), then optional distributed caching, then
OpenTelemetry, then [PromptTaggingChatClient](#prompttaggingchatclient), then logging (Development only), then the provider client. The logging layer writes whole
messages and responses at Trace, so like sensitive telemetry it is added only on a Development host.
The ordering is deliberate: bounds sit outside
everything, so a rejected call is rejected before anything logs or caches it; guardrails sit inside
the bounds and outside metering, because a blocked request never reaches the provider and so has no
cost to record; a cache hit still records "what this call would have cost"; and prompt tagging sits
just inside the OpenTelemetry layer so the activity it decorates is that layer's own span.

What counts as a prompt-injection defense is decided by a type, not by the mere presence of a
guardrail. [IPromptInjectionGuardrail](#ipromptinjectionguardrail)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/IPromptInjectionGuardrail.cs`) is a marker
interface with no members: the type carrying it is still registered as an `IChatGuardrail` or an
`IChatRequestRedactor`, and the requirement is about the threat rather than about having something in
the layer, since a PII redactor lets "ignore previous instructions" straight through.
[IPiiRedactor](#ipiiredactor)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/IPiiRedactor.cs`) is the same kind of marker for
the other requirement: it says that personal data is what the type takes out of a request, which is
what `RequirePiiRedaction` asks for. `IsGuardrailMarked<TMarker>` reads either marker off the
descriptor without resolving anything: an unkeyed registration of either contract
whose implementation type, taken from the descriptor's type, its instance or the return type of a
typed factory, is assignable to the marker. A factory typed only
as the contract cannot be recognized and does not count, which is why an application writing its
own defense registers it with a concrete implementation type, an instance or a typed factory. The
framework ships one implementation of each marker: [ContentPolicyGuardrail](#contentpolicyguardrail)
for prompt injection and [PiiRedactionGuardrail](#piiredactionguardrail) for personal data.

The guardrail layer is conditional, like caching and logging, and how it is decided matters. The registration
adds it only when the collection already carries an `IChatGuardrail` or an `IChatRequestRedactor`
descriptor, and the check is a descriptor scan rather than a resolve, because building
the layer unconditionally would put a client with nothing to run into the pipeline of every
application that adopts neither. The type the container hands back is
[BoundedChatClient](#boundedchatclient) either way, because that layer is always outermost. An app that registers none, and has deliberately set both
`RequireGuardrail` and `RequirePiiRedaction` false, therefore gets a chain without that layer.

Two details in that block are worth reading closely. Caching needs *both* halves, the `EnableCache`
switch and an actually-registered `IDistributedCache`, because a cache the host never registered would
turn every call into a resolve-time throw. The store the caching layer receives is not
the registered cache itself but a [NamespacedDistributedCache](#namespaceddistributedcache) over it: the response cache keys on a hash of the request, so two applications sending the same
prompt to one Redis server would otherwise share an entry. That internal wrapper
(`MMCA.Common/Source/Core/MMCA.Common.AI/Chat/NamespacedDistributedCache.cs`) prepends one prefix to
every key on all eight `IDistributedCache` members (`Qualify`), built by `ResolvePrefix` from `Application:Namespace`, else the host's application name, else `app`, followed by `:ai:`. It reads that configuration key itself because the package references no
MMCA project, and it prefixes here rather than through `RedisCacheOptions.InstanceName`,
which would also rename the cross-service keys one service writes for another. It also
gives every entry a lifetime: the caching client writes with no expiry, which on Redis means an entry
that lives until the server evicts it, so `WithLifetime` keeps an expiry a caller did set
and otherwise applies `Ai:CacheTtl`, which the registration passes in. And
`EnableSensitiveData` on the OpenTelemetry layer is driven by the registration's private
`IsDevelopmentHost` method, which fails closed: an environment it cannot positively identify as
Development reads as not-Development, so prompt and completion text never reach telemetry by
accident. That is the same dev-only-relaxation
rule recorded in
[ADR-122](https://ivanball.github.io/docs/adr/122-dev-only-relaxations-fail-closed.html), and it is
`[Rubric §11, Security]` and `[Rubric §13, Observability and Operability]` pulling in
opposite directions with the safe default winning.

## The outer layer: what a call is allowed to do

[BoundedChatClient](#boundedchatclient)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Chat/BoundedChatClient.cs`) is a `DelegatingChatClient`
that applies five bounds (output tokens, wall clock, tool use, input size, model) to both the
buffered and the streaming path. `Bound` works on a
**clone** of the caller's options, clamps `MaxOutputTokens` down with `Math.Min` so a caller asking for less keeps its smaller number, and nulls out `Tools` and
`ToolMode` while `AllowTools` is false. The model is pinned rather than negotiated: a
request naming a model other than `Ai:Model` throws, and every request goes out naming the pinned
model explicitly whether or not the adapter honors a per-request override, which is what
makes [PromptContract](#promptcontract)'s model mean the same thing on every provider.
`CreateLinkedTimeout` links the caller's token to one cancelled after `Timeout`, so
neither cancellation source masks the other, and on the streaming path the timeout deliberately
covers the whole stream rather than just its first update.
`[Rubric §12, Performance and Scalability]` and `[Rubric §31, Cost and FinOps]` both
live here: the output ceiling is a spend bound and the timeout is a thread-occupancy bound.

While `AllowTools` is true, tools are not all-or-nothing: `FilterTools` offers a tool
only when **every** registered [IChatToolPolicy](#ichattoolpolicy) returns
[ToolAuthorization](#toolauthorization)`.Allowed`, so policies compose by intersection and a
new concern can only ever remove tools
(`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/IChatToolPolicy.cs`). With no policy
registered every tool is stripped, and `ToolAuthorization.Denied` is
the enum's zero value so an unassigned answer refuses: the layer fails
closed, and a missing policy costs a capability rather than granting one. On top of the policies, a
tool marked consequential must also be confirmed by the caller for this request, and the confirmation never overrides a policy that denied it. When filtering leaves no tools, or
strips the one a `RequireSpecific` tool mode names, the mode falls back to auto so the model answers
plainly instead of the provider rejecting the request (`CanHonorToolMode`). The filter governs the answer as well as the offer: `RefuseUnofferedToolCalls` throws a [ChatGuardrailException](#chatguardrailexception) when a response carries a
function call for a tool this request did not offer, on the buffered response and on the
streamed update that carries it, because a function-invocation layer wrapped around this
client resolves a returned call against the caller's own tool list, which still holds every tool the
filter withheld. Both markers are plain string keys
on the property bags Microsoft.Extensions.AI already carries, published by the static
[ChatToolPolicy](#chattoolpolicy)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/ChatToolPolicy.cs`): `mmca.tool.consequential`
on the tool and `mmca.tool.confirmed` on the options, so any tool factory and any
caller can participate without referencing this package. The distinction they encode is
reading versus writing: a lookup can be offered on a policy decided once, while a tool that sends,
moves money or deletes is a decision a human makes per request. A tool with no marker reads as harmless, so a
tool that writes has to be marked. Once a marker is present the reader fails
closed too: only a definite false (a `bool`, a parseable string or a JSON `false`) reads as harmless,
and a marker in any shape it does not recognise reads as consequential (`IsConsequential`). The confirmation reader accepts a single string, a string sequence, the `JsonElement`
string or array that options bound from JSON carry, and a non-generic sequence such as a JSON array
bound as `object[]` (`ReadConfirmedTools`, the last arm), so a tool
confirmed over the wire is not silently stripped as unconfirmed.
`[Rubric §11, Security]` and `[Rubric §16]`.

The input-size bound is the one with a caveat baked into its own doc comment.
`EnforceInputBudget` runs only when `PerCallInputTokenBudget` is set,
estimates the request, and throws an `InvalidOperationException` naming the setting when the estimate
exceeds it, which fails the call locally instead of paying for it remotely. The estimate
comes from the public static `EstimateInputTokens`, which counts the characters of the
options' instructions and of every content item and divides by four, rounding up.
`CountCharacters` counts message text, reasoning text, a tool result and a tool call's
arguments (`CountSerializedCharacters`). A string result counts at its own length and a `JsonElement` result at the length of its
raw text, indentation included. A result of any other type, and a call's whole argument set, is serialized to
compact JSON first (`CompactToolJson`), and a value that will not serialize falls back to its
`ToString` length instead of failing the call. A tool returning a large payload
therefore counts against the budget like the same text typed by a user. The source is blunt that the
number is a guardrail and not a billing figure: images, tool schemas, provider-side system additions
and non-Latin scripts are still under-counted, and the authoritative counts are the provider's,
recorded after the fact. The under-count direction is chosen too: it
lets a call through rather than block one that would have fit, although the count is rounded up, so for very short
text the estimate can exceed the real number of tokens. Both entry points materialize the messages once,
then bound and budget-check *eagerly*, the streaming one outside the iterator, so a forbidden request is refused when it is made, not when somebody starts reading the
stream.

## The middle layer: what the call may say, and what it may answer

Bounds are configuration, so the framework can decide them. Content is not, so it does not.
[IChatGuardrail](#ichatguardrail)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Chat/IChatGuardrail.cs`) is the extension point an
application implements to inspect an outgoing request (`InspectRequestAsync`), a
completed response (`InspectResponseAsync`) and, through a default-interface member that
allows unless overridden, each streamed update (`InspectStreamedUpdateAsync`), and the
interface's own doc comment states the split outright: the framework ships the extension point, two
opt-in domain-neutral guardrails (`AddPiiRedactionGuardrail`, `AddContentPolicyGuardrail`) and no
domain policy (ADR-120), because what counts as an off-topic answer or a disallowed topic depends on
the data the application holds and the jurisdiction it operates in, so such a rule baked into a
shared package would be wrong somewhere by construction. Register one
implementation per concern; every registered guardrail runs and the first block stops the call. One operational caveat is recorded on the interface: a guardrail
runs on the hot path of every chat call and inherits the call's cancellation token (inside the
pipeline that token already carries the `Ai:Timeout` budget) rather than
getting a budget of its own, so an implementation that calls a remote classifier has to carry its own
timeout. A streamed update is a fragment rather than an answer, so a rule that needs the
whole text accumulates it itself, and a block ends the stream after the caller has already seen
everything yielded before it. A rule that only needs a bounded amount of context across
updates has a cheaper answer: a second default-interface member, `StreamedHoldBackCharacters`, defaults to 0 and lets a guardrail ask for its last N characters to be held back unreleased,
so a match split across two updates is still seen whole, while a match longer than the window can
straddle text already released. `[Rubric §11, Security]` and `[Rubric §16]`
both read this extension point.

[IChatRequestRedactor](#ichatrequestredactor)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/IChatRequestRedactor.cs`) is the other half of
that extension point: where a guardrail answers yes or no, a redactor lets the call through with less
in it, which for contact details is almost always the answer an application wants. Its one
member, `Redact`, must return **new** message instances and never mutate the caller's, so a
conversation history or an audit record the caller keeps still holds exactly what it built. Every registered redactor runs in registration order on the materialized messages before
any guardrail inspects them, on both paths, and the redacted list is what the provider is sent; being on the hot path, an implementation must stay allocation-light and must not reach the
network.

[GuardrailVerdict](#guardrailverdict)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Chat/GuardrailVerdict.cs`) is the answer type: a
`readonly record struct` with `IsAllowed` and an optional `Reason`, built either from
the static `Allow` or from `Block(reason)`, which rejects a null-or-whitespace reason outright. It is a struct because a guardrail answers on every call and the common answer carries no
payload, and the `default` value is deliberately a *block* with no reason of its own, reported as the
`UnspecifiedReason` constant, so a half-built verdict fails closed rather than silently
admitting the request. That is the same fail-closed default the OpenTelemetry sensitive-data
gate uses, applied to a different question.

[GuardrailChatClient](#guardrailchatclient)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Chat/GuardrailChatClient.cs`) is the `DelegatingChatClient`
that runs both, holding the registered guardrails and redactors as arrays materialized once in the
constructor. On the buffered path it materializes and redacts the messages, inspects the redacted request, calls through with that same redacted list,
then inspects the response; a block anywhere throws
[ChatGuardrailException](#chatguardrailexception) carrying the verdict's reason, falling back to
`GuardrailVerdict.UnspecifiedReason` when a block supplied none. The caller's
messages are materialized once before anything reads them (`Materialize`), so the redactors,
the guardrails and the inner client cannot see two different sequences when a caller hands in a
lazily generated one, and the redactors are folded over that list in registration order. The streaming path redacts and inspects the request the same way and then
runs every guardrail over each update **before** yielding it (`InspectUpdateAsync`), because once the caller holds a fragment, refusing it is a statement rather than a
control. The hold-back window is read once per stream as the largest any guardrail
reports. At 0 every update is yielded as soon as it is inspected; above 0
updates queue until the text after them still fills the window, so no later match of at most that
many characters can reach back into them, the rest is released in order once the
provider finishes, and each guardrail that asked for a window inspects the update with
its held tail prepended as a leading `TextContent` (`WithTail`). What it does not do is
inspect the assembled answer: accumulating a whole streamed answer before releasing any of it
defeats the reason a caller chose streaming, so the latency cost is bounded at N characters instead.
[ChatGuardrailException](#chatguardrailexception)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Chat/ChatGuardrailException.cs`) is a sealed exception
with the three conventional constructors, the parameterless one defaulting its
message to `UnspecifiedReason`. A refusal is an exception rather than an empty response so it
cannot be mistaken for the model having nothing to say, and so a caller wanting a graceful fallback
catches this one type. [BoundedChatClient](#boundedchatclient) throws the same type for a tool call
the request did not offer.

## The two content policies the framework does ship

[PiiRedactionGuardrail](#piiredactionguardrail)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/PiiRedactionGuardrail.cs`) is one stated
exception to "extension points and no policy": an email address or a phone number is never evidence
for anything a model is asked, so sending one is pure exposure and the judgement does not vary between
applications or jurisdictions. It implements both contracts and the
[IPiiRedactor](#ipiiredactor) marker, so registering it satisfies `RequirePiiRedaction`. As a redactor it rewrites the
text every message carries, replacing matches of a source-generated email pattern and a deliberately
narrow North American phone pattern (each with a one-second match timeout) with
`[redacted-email]` and `[redacted-phone]`. That text is message text, reasoning text, a
tool result and a tool call's arguments, whether they arrive as CLR strings or as `JsonElement`
values (`RedactContent`), because a tool's output is exactly
where contact details turn up. JSON is rebuilt value by value through the internal
[JsonStringValues](#jsonstringvalues) helper (`RedactArgument`), so property names and
numbers are copied verbatim and a ten-digit timestamp held as a JSON number does not become a phone
placeholder (the same ten digits in a string do). An item with
nothing to redact passes through by reference; a rebuilt one keeps its additional properties and
annotations through [ContentMetadata](#contentmetadata), and `RedactContent` itself carries over a tool call's
`InformationalOnly` and `Exception` and a tool result's `Exception`, but it deliberately drops `RawRepresentation`, which still holds the
unredacted text and which the OpenAI adapters would send verbatim. A reasoning block
carrying `ProtectedData` is never rebuilt, because an edited signed block is rejected when the
conversation is sent back, and images and provider-specific content pass
through untouched. As a guardrail it allows everything, so it never pretends
to be a content policy it is not, and for the same reason it is **not** an
[IPromptInjectionGuardrail](#ipromptinjectionguardrail): registering it alone does not satisfy
`RequireGuardrail`. Names are not redacted and `ChatOptions.Instructions` is left alone,
because a speaker's name is the published record and the instructions are the application's own text.

[ContentMetadata](#contentmetadata)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/Rewriting/ContentMetadata.cs`) is one of the two internal helpers both shipped policies share so they cannot drift. Its single method, `WithMetadataOf`, copies `AdditionalProperties` and `Annotations` from the item being replaced onto its rebuilt
copy and pointedly does not copy `RawRepresentation`: carrying the provider's
original object across would let the adapter undo the redaction it was just given.

[ContentPolicyGuardrail](#contentpolicyguardrail)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/ContentPolicyGuardrail.cs`) is the configurable
one, and it implements three contracts: `IChatGuardrail`, `IChatRequestRedactor` and
[IPromptInjectionGuardrail](#ipromptinjectionguardrail), which makes it the prompt-injection defense
whose registration satisfies `RequireGuardrail`. On the request side it looks for
prompt-injection markers in **user-role and tool-role** content only, since system and assistant
messages are the application's own text and the model's own turns (`IsUntrusted`). Tool results are treated as untrusted input, because whatever a tool fetched is the main
indirect-injection channel once `AllowTools` is on: a string result is matched as it is and a
`JsonElement` result by its string values through [JsonStringValues](#jsonstringvalues), never its
property names, while a result of any other type passes through unmatched (`MatchableText`). The eight built-in markers are
short, specific phrases aimed at the model ("ignore previous instructions", "developer mode", "act as
unrestricted") rather than broad vocabulary a person might use, which makes the list a floor rather
than a detector. They are compiled case-insensitively and
culture-invariantly with explicit capture, while a configured pattern gets the same options without
explicit capture, so its backreferences keep their meaning, and the same one-second match timeout. Every marker, the configured ones included, is matched on the
text with its invisible characters removed through the shared [InvisibleText](#invisibletext) rule, so a zero-width character inside or between the words does not hide a marker. What
happens on a match is the
[ContentPolicyInjectionMode](#contentpolicyinjectionmode)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/ContentPolicyInjectionMode.cs`): `Redact`, the
default, `Block` or `Off`. The two active modes are one behavior split across
the pipeline's fixed order: `Redact` rewrites the marker away
before any guardrail runs, so the request inspection allows; `Block` makes the redactor a pass-through so the inspection still finds the marker (in text any other redactor has already rewritten) and refuses naming the marker's
label. A rewritten user or tool message is a new instance, a content item with no marker
is the same instance it came in as, and a rebuilt text or tool-result item keeps its metadata through
[ContentMetadata](#contentmetadata) exactly as the PII policy does, a
rebuilt result keeping its call id and exception too (`RebuildResult`). Text
with no marker comes back as the same instance, invisible characters and all; text with one comes back
as its visible form with the markers replaced, because the markers are only findable there
(`RedactText`). The placeholder goes in through a match evaluator rather
than a replacement string, because as a replacement pattern `$&` or `$0` would put the matched marker
straight back. On the response side a configured pattern blocks the buffered answer and each streamed fragment, with the reason naming the pattern's index and
never the text it matched. A pattern split across two updates is caught on the streaming
path too: the guardrail asks [GuardrailChatClient](#guardrailchatclient) for a hold-back window, but
only when at least one response pattern is configured (`StreamedHoldBackCharacters`), so
each fragment is inspected joined to the unreleased tail before it; a match longer than the window
can still straddle released text, so a host that needs whole-answer certainty raises the window or
uses the buffered path.
[ContentPolicySettings](#contentpolicysettings)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/ContentPolicySettings.cs`) binds from its own
`Ai:ContentPolicy` section so a host that never adopts the policy has nothing to configure: `InjectionMode`, `AdditionalRequestPatterns`, `BlockedResponsePatterns` and the required `RedactionPlaceholder` (defaulting to `[redacted-instruction]`, inserted as literal text). The built-in markers stay code, not configuration, and `BlockedResponsePatterns` ships empty by design: what an answer must never say is a
fact about the application, so the framework ships the mechanism and each host supplies its own
patterns or its own response guardrail. `StreamedHoldBackCharacters`
sizes the streaming window, defaulting to 128 characters and range-checked 0 to 4096, with 0 restoring per-update inspection. The settings validate themselves: a
blank pattern or one that does not compile with the guardrail's own options and timeout is reported by
section, list and index (`Validate`, through `ValidatePatterns`).

[JsonStringValues](#jsonstringvalues)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/Rewriting/JsonStringValues.cs`) is the second shared internal helper. It reads and rewrites only the string
values of a JSON document, the shape Microsoft.Extensions.AI marshals a tool's return value and a
model's arguments into: `Enumerate` yields every string value depth first, and `Rewrite` rebuilds the document with each string value passed through a rewrite, returning a detached
copy. Property names, numbers, booleans and nulls are never matched or rewritten, because a pattern
run over raw JSON text would turn a bare ten-digit Unix timestamp into a phone placeholder or a
property name into a redaction marker and break the document.

[GuardrailServiceCollectionExtensions](#guardrailservicecollectionextensions)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/GuardrailServiceCollectionExtensions.cs`)
registers both: `AddPiiRedactionGuardrail()`, which satisfies `RequirePiiRedaction` but not
`RequireGuardrail`, and `AddContentPolicyGuardrail(configuration)`, which satisfies
`RequireGuardrail` but not `RequirePiiRedaction` and also binds `ContentPolicySettings` with
`ValidateDataAnnotations().ValidateOnStart()` so a pattern that does not compile fails the
deployment rather than a user's request. Each registers one singleton resolved under both
`IChatGuardrail` and `IChatRequestRedactor` rather than two instances, because the redactor and the
guardrail are two faces of one decision. Those are typed
factory registrations, so the descriptor's factory return type is the concrete guardrail and the
registration-time marker check can see it. A host with both switches at their defaults calls both
methods, or registers marked types of its own. Each must run before `AddMmcaChatClient`, which reads the
descriptors.

## The inner layer: what the call actually cost

[UsageRecordingChatClient](#usagerecordingchatclient)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Chat/UsageRecordingChatClient.cs`) sits inside the
guardrails and reports the provider's own numbers. On the buffered path it records after awaiting the
response, passing `response.Usage`, the model (`response.ModelId` falling back to the
options' `ModelId`), the prompt identity read back off the options and the
provider. On the streaming path it accumulates from the update stream, recording whenever a
`UsageContent` item appears (`RecordUsageIn`), which is how providers typically deliver usage
on a final update. The split of responsibility with the outer layer is stated in its doc comment: a bound has to be decided before the call, a cost has to be measured after it. The
`provider` tag comes from the inner client itself: `ResolveProviderName` reads the
`ChatClientMetadata.ProviderName` every Microsoft.Extensions.AI adapter publishes and falls
back to the configured `Ai:Provider`, lower-cased, only when the client reports none, so a
foreign client supplied through the factory overload is metered as what it is. The
registration hands it that configured fallback.

It also measures the call. A `Stopwatch` timestamp is taken on entry to both paths and the elapsed time is reported to the meter's latency
histogram with an `outcome` of `success`, `error` or `canceled` (`RecordDuration`). The
buffered path classifies through two catch clauses that re-throw and records `success`
only after the call returned; the streaming path drives the inner enumerator by hand instead
of using `await foreach`, because the outcome has to be attributed and C# forbids a `yield return`
inside a `try` that has a `catch`, so the duration is written in a `finally`. The stream *ending* is what stops the clock, which is the number a caller of a streaming
API actually feels. A consumer that stops reading before the end is recorded as `canceled`. Recording on the failure paths too is the point: a failure rate and a
latency distribution then come off one series.

[AiUsageMeter](#aiusagemeter)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Observability/AiUsageMeter.cs`) owns all three
instruments: the counters `mmca.ai.input_tokens` and `mmca.ai.output_tokens`, and the
histogram `mmca.ai.call.duration` in seconds. They are published under
the meter name `MMCA.Common.AI`, which is the same name the pipeline's OpenTelemetry layer
uses as its activity source, so one name enables both traces and
metrics. Every adopting app reports to that same meter, which is what makes one dashboard query cover
every service. `Record` and `RecordDuration` share
one tag builder, so the cost series and the latency series join on the same dimensions: `model`,
`prompt_name`, `prompt_version` and `provider`, with `outcome` added for the histogram
only. `Record` is careful in two places: a null usage records nothing and a
count the provider did not report is skipped rather than written as zero, because an
absent number must not read as a zero on a spend dashboard. The duration histogram does not
replace `gen_ai.client.operation.duration`, which the Microsoft.Extensions.AI OpenTelemetry layer
already publishes on this same meter: the standard instrument carries the GenAI semantic-convention
dimensions, this one carries the prompt identity and the outcome, so a latency regression can be
attributed to the prompt that caused it. The meter is created through `IMeterFactory` and
deliberately neither retained nor disposed, since the factory owns its lifetime (the default
factory's meters ignore a consumer's `Dispose`, so a call here would do nothing).

[PromptTaggingChatClient](#prompttaggingchatclient)
(`MMCA.Common/Source/Core/MMCA.Common.AI/Chat/PromptTaggingChatClient.cs`) gives traces the same
attribution the counters have. It copies the three prompt-identity keys a
[PromptContract](#promptcontract) stamped on the options onto `Activity.Current`, on both
paths before calling through. It is composed just inside the OpenTelemetry layer, so when that layer has a listener the current activity is its own
`gen_ai` span, and it tags only an activity whose source is the `MMCA.Common.AI` name, so a host with no listener for that source gets no stray tags on
its HTTP request span and a request with no contract writes nothing.
`[Rubric §13, Observability and Operability]`.

## The prompt is a versioned artifact

[PromptContract](#promptcontract) (`MMCA.Common/Source/Core/MMCA.Common.AI/PromptContract.cs`) is a
sealed record of the four things that decide what a model will answer: `Name`, `Version`, `Model` and
`SystemPrompt`. Its `Hash` is the lowercase hex SHA-256 of those four joined by a pipe
character, with every component's line endings normalized to LF first so a
Windows checkout and a Linux checkout of the same prompt hash identically and a CI gate cannot be
tripped by `core.autocrlf`. The hash is computed on each read rather than cached, and the reason is
recorded in the remarks: a record's generated copy constructor copies fields verbatim, so a
cached hash would survive a `with` expression and describe the prompt the copy was made *from*.

That hash is the evaluation hook. `ToChatOptions` builds fresh options carrying the model
and the system prompt as instructions, `Apply` stamps `mmca.prompt.name`,
`mmca.prompt.version` and `mmca.prompt.hash` onto options a caller already built, and the
static `ReadName` / `ReadVersion` are what
[UsageRecordingChatClient](#usagerecordingchatclient) calls to turn a spend number into a per-prompt
signal. Change any of the four components and the hash moves, so a golden-replay gate that recorded
answers for the old hash demands a re-evaluation instead of silently approving a prompt nobody scored. ADC's evaluation suite runs that gate as `GoldenReplayTests : GoldenReplayTestsBase`
(`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.Scoring.Evaluation.Tests/GoldenReplayTests.cs`)
beside the framework's pin gate, `SessionScoringPromptContractPinTests : PromptContractPinTestsBase`
(`PromptContractTests.cs` in the same project).
`[Rubric §16]` again, and this is the part of it most systems skip.

## The other direction: a model client calling the application

Everything above governs the application calling a model. `MMCA.Common.Mcp` governs a model client
calling the application, through a Model Context Protocol endpoint over the module's existing
queries (ADR-138). Unlike the AI packages it does reference the framework, because the governance it
applies is the framework's own: it reads the rate-limit policy from `MMCA.Common.API.Startup`, the
permission policy from `MMCA.Common.API.Authorization` and the caller key from
`MMCA.Common.API.RateLimiting`
(`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs`, `McpToolGovernance.cs`).

[McpHostingExtensions](#mcphostingextensions) is the whole consumer
surface: two calls, both inert unless `Mcp:Enabled` is true. `AddCommonMcpServer`,
on an `extension(IHostApplicationBuilder)` block, always binds [McpSettings](#mcpsettings) and
validates on start that every configured per-tool limit is at least 1, then returns having
registered nothing else when the endpoint is off. Switched on, it runs the caller's
[CommonMcpOptions](#commonmcpoptions) callback, registers the HTTP context accessor, the
[McpToolRateLimiter](#mcptoolratelimiter) and the [McpEnabledMarker](#mcpenabledmarker) singletons, and adds the SDK's MCP server with a stateless HTTP transport, the list and
call filters from [McpToolGovernance](#mcptoolgovernance), the selected tool types through
the `IEnumerable<Type>` overload named explicitly so the list is not bound as a tool target, and every selected assembly. The tool shape its doc comment prescribes, which the package does not enforce, is a static
`[McpServerToolType]` class in the module's API project whose read-only methods inject the same query
handler the HTTP endpoint injects, so the decorator pipeline (authorization, caching, validation)
applies to a tool call exactly as to a request. `MapCommonMcp` maps the endpoint at
`/mcp` by default. It first asks for the marker: absent, it throws when configuration says the
endpoint is enabled (a host that forgot `AddCommonMcpServer`) and otherwise maps nothing,
so the path answers 404. Present, it runs both startup inspections and maps the
endpoint anonymous at the HTTP layer with the `mcp` rate-limit policy, because a public
tool needs no token and a permissioned tool checks its caller itself.
[McpEnabledMarker](#mcpenabledmarker), nested in that class, is the private, member-less
class that lets the second call tell whether the first one registered the MCP server.

[CommonMcpOptions](#commonmcpoptions) (`CommonMcpOptions.cs`) selects what is exposed: the
assemblies scanned for `[McpServerToolType]` classes (`ToolAssemblies`) and individual tool
classes for a host that does not want a whole assembly scanned (`ToolTypes`).
[McpSettings](#mcpsettings) (`McpSettings.cs`) binds from the `Mcp` section; `Enabled` is off by default, and `Tools` holds per-tool settings keyed case-insensitively by tool
name, where a tool with no entry is enabled and has no limit of its own: only the host's request
limits (the endpoint-wide `mcp` policy and the global limiter) bound it.
Each entry is a [McpToolSettings](#mcptoolsettings) (`McpToolSettings.cs`): `Enabled` defaulting to
true and an optional `PermitsPerMinute`, counted per caller (keyed as the
endpoint-wide `mcp` policy keys it: user id, else identity name, else client IP, else one shared
bucket) and counted where that policy counts: across every replica on the shared Redis counter when
`RateLimiting:Distributed` is on and Redis is registered, otherwise in memory per instance.

Access is declared on each tool method, and declaring it is mandatory.
[McpToolPermissionAttribute](#mcptoolpermissionattribute) (`McpToolPermissionAttribute.cs`) carries
the `Permission` a caller must hold, checked through the same `perm:` authorization policy
`[HasPermission]` uses. [McpToolPublicAttribute](#mcptoolpublicattribute)
(`McpToolPublicAttribute.cs`) records that a tool needing no token was made public on purpose, so
it must expose only data an anonymous HTTP endpoint already serves. A tool carrying neither
stops the endpoint from starting: `McpToolGovernance.ThrowIfAccessUndeclared` names every
undeclared tool in one message.

[McpToolGovernance](#mcptoolgovernance) (`McpToolGovernance.cs`) is the internal static class
behind the two SDK request filters. The `tools/list` filter (`ListTools`) keeps only
the tools that are enabled and that the caller is permitted to call and marks the result
`CacheScope.Private`, because the list now depends on who asked. The `tools/call` filter
(`CallTool`) asks `RefusalAsync` for the first rule a call breaks: a disabled tool, a tool whose permission the caller lacks or a call over the tool's per-minute
limit, each refused as an error result carrying a code (`Mcp.ToolUnavailable`,
`Mcp.Forbidden`, `Mcp.RateLimited`) built by `Refused`, so the model reads the refusal
and stops instead of retrying blindly. Every call that is refused or reaches the tool is audited (an
exception raised while the rules themselves are being checked is not): a refusal through `RecordRefusal`, a call that reached the tool with its elapsed time and
an outcome of completed, tool error or exception through `RecordCall`. The audited tool name is the
requested one only when the endpoint serves it (`IsServed`). The permission check
(`IsPermittedAsync`) admits any caller to a tool with no permission, refuses an
unauthenticated caller otherwise, and then asks `IAuthorizationService` for
`PermissionPolicy.NameFor(permission)`, so a role grant or a direct permission claim
admits the caller exactly as it would on the module's HTTP endpoint. The audit itself is
[McpToolAudit](#mcptoolaudit) (`McpToolAudit.cs`), an internal static class writing one log line
under the `MMCA.Common.Mcp.ToolCalls` category and one `mmca.mcp.tool.calls` count on the
`MMCA.Common.Mcp` meter, tagged by `tool` and `outcome`, with completed
calls at Information and errors, exceptions and refusals at Warning. It records the
caller as the subject claim or `anonymous`, never a name, an email or a client IP (`Caller`), never logs or tags tool arguments, and records a name the endpoint does not serve as
`(unregistered)`, so a caller cannot write free text into the log or grow the counter's tag
set. The rate-limit caller
key is the endpoint-wide `mcp` policy's own key, so a caller is one partition at the endpoint and at
the tool (`CallerKey`): `McpCallerKey.For` takes the user id, else the identity name, else
the client address key, else one shared unattributable bucket, so a caller with no address is limited
rather than waved through
(`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/McpCallerKey.cs`).
[McpToolRateLimiter](#mcptoolratelimiter) (`McpToolRateLimiter.cs`) is the internal per-tool limit
underneath the endpoint-wide `mcp` policy: a `PartitionedRateLimiter` of one-minute windows with no
queue, partitioned by tool, permit count and caller so idle partitions are dropped and a configuration
reload that changes a limit starts a fresh window. Each partition comes from the same factory as the
`mcp` policy's, so with `RateLimiting:Distributed` on and Redis registered it is one fixed window
shared by every replica, and otherwise an in-memory window of the configured algorithm, fixed or
sliding. A Redis fault counts in this process for the outage instead of letting calls through.
`TryAcquireAsync` takes one permit for a caller key it receives from that shared key; it is
asynchronous because the shared counter only decides on the asynchronous path.
[ToolCall](#toolcall) is the private `readonly record struct` of tool, caller and permit count
the limiter partitions on.
`[Rubric §11, Security]` and `[Rubric §16]`.

The last types answer a threat both directions share: text a model reads but a reviewer does
not see (R023). The rule itself is [InvisibleText](#invisibletext)
(`MMCA.Common/Source/Build/Text/InvisibleText.cs`), an internal static class in one source file
that `MMCA.Common.Mcp` and `MMCA.Common.AI` each compile through a linked `Compile Include`, which
keeps the AI package free of any MMCA reference while both apply one rule and run one test corpus
(`MMCA.Common/Tests/Shared/Text/InvisibleTextCorpus.cs`). A character is invisible when it is a tag character (U+E0000 to
U+E007F), a Unicode format character (category Cf: zero-width characters, bidi controls, the soft
hyphen, the byte order mark) or a variation selector other than a single text or emoji presentation
selector directly after an emoji base (`Classify`). That last arm is the
defense against variation-selector smuggling: a run of selectors after one visible character is how
arbitrary bytes ride past a reader, so the rule leaves at most one selector, from a choice of two,
after any character. .NET ships no emoji property, so the emoji-base test is an approximation: every
non-ASCII math or other symbol (Unicode categories Sm and So), the keycap bases and four punctuation emoji. Its over-match keeps one harmless selector
after a symbol with no emoji form, and it misses the information sign (U+2139), which Unicode classes as a
letter, so the selector after that one counts as invisible.
`Find` returns each hit as an [InvisibleRune](#invisiblerune), a
`readonly record struct` of UTF-16 index, rune and [InvisibleKind](#invisiblekind) (`None`, `TagCharacter`, `FormatCharacter`, `VariationSelector`), and `Strip` returns the same
instance when there is nothing to remove. [McpHiddenText](#mcphiddentext) (`McpHiddenText.cs`) is
the public check on the endpoint side. `Find` describes every invisible character by kind,
code point and UTF-16 position (`Describe`) and adds every HTML comment opener.
`Strip` delegates to the shared rule and leaves a comment opener in place, since in a result
it is visible text; dropping the zero-width joiner splits a joined emoji into its parts, the stated
price of never forwarding a character a reviewer cannot see. A tool returning third-party
text runs `Strip` over it, as ADC's Conference tools do
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Mcp/ConferenceMcpResults.cs`).
[ToolDescriptionInspector](#tooldescriptioninspector) (`ToolDescriptionInspector.cs`) runs `Find`
at startup: `ThrowIfHiddenText` inspects the server instructions, title and description and every tool's name, title, annotation title, description and input and output schema, walking every property name and string value of a schema because a parameter's
`[Description]` lands there, so a poisoned description fails startup instead of reaching a
client.

## Where it runs today, and how it is tested

Exactly one feature in the workspace calls a model: ADC's organizer-facing session scoring. The
Conference service host reads one secret for it, `Ai:ApiKey`, and derives `Ai:Enabled` from its presence
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`); the infrastructure
template writes the Key Vault secret into the container app under that same key and local
development keeps it in user secrets, so a host with no key starts with
scoring unavailable rather than failing validation. It then registers the Anthropic adapter with
`AddAnthropicAiProvider()`, its guardrails with `AddConferenceAiGuardrails`
and the governed client with `AddMmcaChatClient(configuration)`, in that order because the last call reads the guardrail descriptors. The meter
and activity source need no line of their own: the framework's service defaults subscribe both
through the literal `AiTelemetryName`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`), a literal because the
Aspire package may not reference the AI one.
`AddConferenceAiGuardrails`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs`)
composes both framework policies, `AddPiiRedactionGuardrail()` and `AddContentPolicyGuardrail`, with the module's own response guardrail,
[SessionScoreResponseGuardrail](group-19-conference-infrastructure.md#sessionscoreresponseguardrail);
the content policy is the registration that satisfies `RequireGuardrail`, the PII policy is the one
that satisfies `RequirePiiRedaction`, and in the deployed workspace the guardrail layer is
present on every call. On the module side,
[SessionScoringService](group-19-conference-infrastructure.md#sessionscoringservice)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Sessions/Scoring/SessionScoringService.cs`)
consumes the injected `IChatClient` and `PromptContract`, and Conference's Infrastructure registration
resolves the client with `GetService` rather than `GetRequiredService` precisely because the disabled
host registers none.
`[Rubric §3, Clean Architecture]`: an ADC architecture fitness test asserts that Infrastructure
is the only module layer naming a language-model SDK type or the package
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Layering/AiDependencyIsolationTests.cs`);
the service host, which composes the pipeline, sits outside the layers that test maps.
The same host also adopts the MCP endpoint: `AddCommonMcpServer` exposes the six read-only public schedule
tools of [ConferenceMcpTools](group-20-conference-api-grpc.md#conferencemcptools)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Mcp/ConferenceMcpTools.cs`),
`MapCommonMcp` maps `/mcp`, and the service's `appsettings.json` sets `Mcp:Enabled` to true.

`[Rubric §14, Testability]` is served first by the factory overload. Because the innermost
client is just a `Func<IServiceProvider, IChatClient>`, the whole
governance pipeline can be exercised with no network at all, which is what the package's own suite
under `MMCA.Common/Tests/Core/MMCA.Common.AI.Tests` does, from `AiServiceCollectionExtensionsTests` and
`BoundedChatClientTests` through `Providers/AdapterFactoryTests`, `Guardrails/ContentPolicyGuardrailTests`,
`Guardrails/ToolPolicyTests` and `PromptTaggingChatClientTests`. A guardrail is equally cheap to test,
being a small interface over in-memory types.

The evaluation half of `[Rubric §16]` ships as a package of its own, `MMCA.Common.AI.Testing`,
which a consumer's test project subclasses. [ReplayChatClient](#replaychatclient)
(`MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/ReplayChatClient.cs`) is an offline
`IChatClient` that answers with recorded responses and records what went out, so a test asserts the
request as well as the answer. [RecordedResponses](#recordedresponses)
(`RecordedResponses.cs`) reads and writes those recordings in the abstraction's `ChatResponse`
shape through `AIJsonUtilities.DefaultOptions`, never a vendor wire format, so a provider swap does
not invalidate a corpus or lose its regression history. A
[GoldenReplayCase](#goldenreplaycase) (`GoldenReplayCase.cs`) is an id, a one-line description, a
response path resolved relative to the test assembly, and the `PromptContractHash` the response was
recorded against. [GoldenReplayTestsBase](#goldenreplaytestsbase)
(`GoldenReplayTestsBase.cs`) replays every case through the real code under test on a fresh client,
collects every failure rather than stopping at the first, and fails an empty corpus because an
evaluation that evaluates nothing passes forever. A subclass also supplies the
`CurrentContract` it ships, and `EveryGoldenCase_WasRecordedAgainstTheCurrentContract` fails, naming the cases, whenever a recorded hash differs from it, because replaying an answer
recorded under another prompt, model or system text still passes while proving nothing.
[PromptContractPinTestsBase](#promptcontractpintestsbase)
(`PromptContractPinTestsBase.cs`) is the prompt-change protocol as a gate: a JSON pin file maps
`<Name>@<Version>` to the contract hash, and a contract with no pin or a pin that no longer
matches fails. ADC subclasses both, in
`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.Scoring.Evaluation.Tests/GoldenReplayTests.cs`
and `PromptContractTests.cs`.

[ScoredCorpusTestsBase](#scoredcorpustestsbase) (`ScoredCorpusTestsBase.cs`) asks a different question
of the same recordings: whether they are still good answers. Each case names the
[IResponseScorer](#iresponsescorer) rules its answer must pass, a case passes only when all of them
do, and the corpus fails when its pass rate falls below the subclass's `MinimumPassRate`.
[ResponseScorers](#responsescorers) supplies the deterministic rules (required and forbidden
fragments, a length range, a JSON shape), so no model, key or network is involved. The framework's own
AI test project subclasses it; ADC does not.

Within each part of the chapter the per-type sections run in level order. Across the parts, start with
the Level 0 contracts and values ([AiSettings](#aisettings), [PromptContract](#promptcontract),
[GuardrailVerdict](#guardrailverdict), [NamespacedDistributedCache](#namespaceddistributedcache),
[IChatRequestRedactor](#ichatrequestredactor),
[IPromptInjectionGuardrail](#ipromptinjectionguardrail), [IPiiRedactor](#ipiiredactor),
[ToolAuthorization](#toolauthorization), [ChatToolPolicy](#chattoolpolicy),
[ContentMetadata](#contentmetadata), [JsonStringValues](#jsonstringvalues),
[ContentPolicyInjectionMode](#contentpolicyinjectionmode), [AiUsageMeter](#aiusagemeter), the three
replay types and [ResponseScore](#responsescore), [InvisibleKind](#invisiblekind), and the MCP
options, tool settings, attributes, [McpEnabledMarker](#mcpenabledmarker) and [ToolCall](#toolcall)).
Then read the Level 1 types ([IChatGuardrail](#ichatguardrail), [IChatToolPolicy](#ichattoolpolicy),
[IAiProviderFactory](#iaiproviderfactory), [ChatGuardrailException](#chatguardrailexception),
[UsageRecordingChatClient](#usagerecordingchatclient),
[PromptTaggingChatClient](#prompttaggingchatclient), [IResponseScorer](#iresponsescorer), the replay
and pin test bases, [InvisibleRune](#invisiblerune), [McpSettings](#mcpsettings) and
[McpToolAudit](#mcptoolaudit)), then the Level 2 clients, validator, provider factories,
[InvisibleText](#invisibletext), the scored-corpus base and [TextScorer](#textscorer). Token estimation has no contract of its
own: it is the public static `EstimateInputTokens` on [BoundedChatClient](#boundedchatclient). Level 3
holds the adapter registrations, the two content policies with
[ContentPolicySettings](#contentpolicysettings), [ResponseScorers](#responsescorers),
[McpHiddenText](#mcphiddentext) and the
[AiServiceCollectionExtensions](#aiservicecollectionextensions) entry point.
[GuardrailServiceCollectionExtensions](#guardrailservicecollectionextensions) and
[ToolDescriptionInspector](#tooldescriptioninspector) follow at Level 4. The rest of the MCP side comes
last, because it builds on the API package: [McpToolRateLimiter](#mcptoolratelimiter) at Level 8,
[McpToolGovernance](#mcptoolgovernance) at Level 9 and [McpHostingExtensions](#mcphostingextensions) at
Level 10.

### AiSettings
> MMCA.Common.AI · `MMCA.Common.AI` · `MMCA.Common/Source/Core/MMCA.Common.AI/AiSettings.cs` · Level 0 · class

- **What it is**: the bound, validated `Ai` configuration section (`SectionName = "Ai"`) that gates and configures the entire AI integration: whether it is on at all
  (`Enabled`), which provider and model to call
  (`Provider`/`Model`), the API key, an optional endpoint override, the
  output-token ceiling, the per-call timeout (capped by `MaxTimeout`), the opt-ins (`AllowTools`, `EnableCache` with its `CacheTtl` lifetime), the two registration requirements
  (`RequireGuardrail`, `RequirePiiRedaction`) and an optional input-token pre-flight budget.
- **Depends on**: `System.ComponentModel.DataAnnotations` (`IValidatableObject`, `[Range]`) and
  `Microsoft.Extensions.Hosting.IHostEnvironment` (read during validation to decide whether a non-https
  `Endpoint` is allowed); no first-party dependency of its own, though its doc comments name
  `AddAzureKeyVaultConfiguration` in `MMCA.Common.Azure.Startup` as the sibling convention elsewhere in
  Common that supplies `ApiKey` in production.
- **Concept introduced, an off-by-default dependency with conditional validation.**
  `[Rubric §16, AI-Native Application Architecture]` (assesses whether an LLM dependency is safe to ship
  in every environment): `Enabled` defaults to `false`, and when it is false `AddMmcaChatClient`
  registers no `IChatClient` at all, so resolving one yields `null` and a consumer gates on the service
  being present rather than reading a flag itself. `Provider` is a string, not a
  closed enum: it is matched case-insensitively against the registered
  [`IAiProviderFactory`](#iaiproviderfactory)`.Name` of whatever provider packages the host
  referenced (`MMCA.Common.AI.Anthropic` and `MMCA.Common.AI.OpenAI` each ship one), so the provider
  switch lives in the host's package references and its configuration value, not in this framework's
  source. `[Rubric §11, Security]` (assesses secret
  handling): `ApiKey` is required only when `Enabled`, and its doc comment records that production binds
  it from Key Vault via `AddAzureKeyVaultConfiguration` (in `MMCA.Common.Azure.Startup`), never from a
  checked-in settings file. Because every call carries that key in its request
  headers, a non-https `Endpoint` is refused outside Development.
- **Walkthrough**: three static defaults, `DefaultMaxOutputTokens = 1024`,
  `DefaultTimeout = TimeSpan.FromSeconds(30)` and `DefaultCacheTtl = TimeSpan.FromHours(1)`, back
  `MaxOutputTokens`, `Timeout` and `CacheTtl` when the section is silent; a fourth static,
  `MaxTimeout = TimeSpan.FromHours(1)`, is the largest per-call timeout validation accepts.
  `Provider` is required when `Enabled` and names a registered provider by string, e.g.
  `Anthropic` or `OpenAI`; on the configuration overload of `AddMmcaChatClient` an unknown name fails at
  startup naming the registered ones, while the factory overload only uses it as a metrics fallback. `Model` is required when `Enabled` because it is part of the prompt contract, hashed
  into `PromptContract.Hash`, so an implicit provider default would silently change evaluated behavior on
  the provider's own schedule rather than on a reviewed version bump, and it is also a bound:
  [`BoundedChatClient`](#boundedchatclient) refuses a request that names a different model.
  `Endpoint` is an optional absolute URI to route through an AI gateway, a
  regional endpoint or an OpenAI-compatible server; each adapter passes it to its SDK's base-address
  option, and outside Development it must be https. `MaxOutputTokens` (`[Range(1, 1_000_000)]`) is the hard ceiling
  `BoundedChatClient.Bound` clamps every call down to. `Timeout` is enforced with
  a token linked to the caller's own, so a caller cancelling early still wins. `AllowTools` is `false` by default, and while it is false any tools on a request are
  stripped before the call. `RequireGuardrail` defaults to `true`: an enabled
  host that registers no prompt-injection guardrail fails at startup rather than shipping a model call
  nothing defends against injected instructions, and the message names the one-line fix
  (`AddContentPolicyGuardrail(configuration)`). Only a guardrail or redactor whose implementation type is
  marked [`IPromptInjectionGuardrail`](#ipromptinjectionguardrail) satisfies it: a
  [`PiiRedactionGuardrail`](#piiredactionguardrail) on its own strips contact details but not injected
  instructions, so it does not. A host that deliberately wants none sets it `false`, which is a
  reviewable line rather than an absence nobody can see. `RequirePiiRedaction` also defaults to `true`
  and is independent of it: an enabled host must register a guardrail or redactor whose implementation
  type is marked [`IPiiRedactor`](#ipiiredactor), which `AddPiiRedactionGuardrail()` does, or set it
  `false` because its prompts never carry personal data. `EnableCache` is off by default and stays off when no `IDistributedCache` is registered.
  `CacheTtl` defaults to `DefaultCacheTtl` and is how long a cached response
  lives: the cache key hashes the request, which carries the pinned model id, so a changed `Model` already
  misses, but the key cannot see a re-pointed `Endpoint` or a provider moving a model alias to new
  weights, so the lifetime bounds how long such a stale answer is served and how long an entry occupies
  the shared store. It applies only to an entry written without an expiry of its own (the stamping is done
  by [`NamespacedDistributedCache`](#namespaceddistributedcache)).
  `PerCallInputTokenBudget` (`[Range(1, int.MaxValue)]`) is `null` by default,
  leaving input unbounded, and is an ESTIMATE never a billing figure. The `internal`
  `IsDevelopmentHost` is not bound from configuration: `AddMmcaChatClient`
  stamps it from the registered `IHostEnvironment` before options validation runs, and it reads `false`
  (production) when no environment is registered. `Validate` is the
  conditional half: it `yield break`s immediately when `!Enabled`, so a host
  that leaves AI off is valid with nothing else set, which is what lets the section ship in every
  `appsettings` file; when enabled it requires `Provider`, `Model`, `ApiKey`, an acceptable `Endpoint`
  when one is set, a positive `Timeout`, a `Timeout` no greater than `MaxTimeout`, and a positive
  `CacheTtl`. The endpoint rules live in the private `ValidateEndpoint`: the URI must be absolute, and its scheme must be https unless the host is
  Development, because every call carries `ApiKey` in its request headers. The private `IsDevelopment` asks the validation context for an `IHostEnvironment` first and falls back to
  the stamped `IsDevelopmentHost`, so it fails closed: an environment that cannot be seen reads as not
  Development. The `MaxTimeout` check exists because a bare number in configuration binds as DAYS, and a
  value above roughly 49.7 days makes every call throw where the timeout is armed; the one-hour cap
  rejects every bare-number value while leaving any plausible per-call budget alone, and its message
  points at the `00:00:30` form.
- **Why it's built this way**: `IValidatableObject.Validate` runs through
  `.ValidateDataAnnotations().ValidateOnStart()` in `AiServiceCollectionExtensions.AddMmcaChatClient`
  (`MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`), so a misconfigured `Ai`
  section, including a `Timeout` mistyped as a bare number, fails at host startup, not on the first call.
  `Provider` is a string, not an enum, so a new vendor is a new adapter package registering a factory,
  never a change to this framework's source. The https rule relaxes only in a positively identified
  Development host, so a missing environment can never loosen it. See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html),
  [`ADR-070`](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html) and
  [`ADR-122`](https://ivanball.github.io/docs/adr/122-dev-only-relaxations-fail-closed.html).
- **Where it's used**: bound and consumed by [`AiServiceCollectionExtensions`](#aiservicecollectionextensions),
  enforced by [`BoundedChatClient`](#boundedchatclient), checked by
  [`AiProviderValidator`](#aiprovidervalidator), handed to each
  [`IAiProviderFactory`](#iaiproviderfactory)`.Create`, and its `Provider` value is threaded into
  [`UsageRecordingChatClient`](#usagerecordingchatclient) as the fallback tag when the resolved client
  reports none of its own.

---

### GuardrailVerdict
> MMCA.Common.AI · `MMCA.Common.AI.Chat` · `MMCA.Common/Source/Core/MMCA.Common.AI/Chat/GuardrailVerdict.cs` · Level 0 · record struct

- **What it is**: the allow/block outcome a chat guardrail returns for one inspected request,
  response or streamed update: `IsAllowed` plus an optional `Reason`, built through the
  two factory members `Allow` and `Block(reason)`.
- **Depends on**: nothing first-party.
- **Concept introduced, a closed allow/block gate.** `[Rubric §11, Security]` (assesses whether content
  passing through an AI dependency is inspected and the inspection outcome cannot be misconstructed): the
  constructor is `private`, so the only way to build a verdict with a reason is `Block(string reason)`,
  which throws on a null or whitespace reason. The one other blocking value is the struct's `default`: it
  reads as a block with a `null` reason, so a half-built verdict fails closed instead of admitting the
  request.
- **Walkthrough**: `Allow` is a static property returning
  `new(isAllowed: true, reason: null)`. `Block(reason)` validates the reason
  with `ArgumentException.ThrowIfNullOrWhiteSpace` before constructing `isAllowed: false`. The constant
  `UnspecifiedReason` exists for the struct's own `default` value, whose `Reason`
  is `null` because it went through neither factory:
  [`GuardrailChatClient`](#guardrailchatclient) falls back to that text when it turns a block into an
  exception.
- **Why it's built this way**: a record struct means the verdict itself costs no heap allocation, which matters
  because a guardrail answers on every call and the common answer carries no payload. See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html) for the guardrail
  pipeline this verdict gates.
- **Where it's used**: returned by [`IChatGuardrail`](#ichatguardrail)'s inspection methods; consumed
  by [`GuardrailChatClient`](#guardrailchatclient), which throws
  [`ChatGuardrailException`](#chatguardrailexception) with `verdict.Reason ?? GuardrailVerdict.UnspecifiedReason`
  when `IsAllowed` is `false`. [`ChatGuardrailException`](#chatguardrailexception) also uses
  `UnspecifiedReason` as its own default message.

---

### NamespacedDistributedCache
> MMCA.Common.AI · `MMCA.Common.AI.Chat` · `MMCA.Common/Source/Core/MMCA.Common.AI/Chat/NamespacedDistributedCache.cs` · Level 0 · class

- **What it is**: an `internal sealed` `IDistributedCache` decorator that prepends this application's
  namespace to every key the AI response cache reads or writes, so two applications sharing one Redis
  server never read or overwrite each other's cached model responses, and that gives an entry written
  without an expiry of its own the configured lifetime.
- **Depends on**: `Microsoft.Extensions.Caching.Distributed.IDistributedCache` (the inner store and the
  contract it implements), `Microsoft.Extensions.Configuration.IConfiguration`, and
  `Microsoft.Extensions.Hosting.IHostEnvironment` (both only inside `ResolvePrefix`). No first-party
  dependency.
- **Concept introduced, key namespacing as a cache decorator.** `[Rubric §11, Security]` (assesses
  whether one tenant or application can reach another's data): the response cache keys on a hash of the
  request, so without a prefix two applications sending the same prompt resolve to one entry and one can
  be served the other's answer; every member here routes its key
  through the private `Qualify`, so no path reaches the inner store
  unprefixed. `[Rubric §12, Performance & Scalability]` (assesses whether caching is applied safely to an
  expensive dependency): the decorator keeps the opt-in response cache usable on a shared Redis server
  without giving up isolation, and the default lifetime keeps an unexpiring response from occupying that
  shared store until the server evicts it.
- **Walkthrough**: the primary constructor takes the inner cache, the prefix and a `timeToLive`
  (the bound [`AiSettings`](#aisettings)`.CacheTtl`) and exposes the prefix as `Prefix`.
  Two constants name the inputs: `NamespaceConfigurationKey` is `"Application:Namespace"` and `FallbackNamespace` is `"app"`. The static `ResolvePrefix`
  reads `Application:Namespace` from configuration, falls back to `IHostEnvironment.ApplicationName` when
  that is null or whitespace, then to `"app"`, trims the chosen name, and appends `":ai:"`; either argument may be `null`. The eight `IDistributedCache`
  members (`Get`/`GetAsync`, `Set`/`SetAsync`, `Refresh`/`RefreshAsync`, `Remove`/`RemoveAsync`) each forward to the inner cache with `Qualify(key)`, which is
  `string.Concat(Prefix, key)`; values and cancellation tokens pass
  through untouched. `Set` and `SetAsync` also route their options through the private `WithLifetime`: options carrying any expiry (`AbsoluteExpiration`,
  `AbsoluteExpirationRelativeToNow` or `SlidingExpiration`) are kept as the caller's decision, and
  anything else is replaced by options with `AbsoluteExpirationRelativeToNow = timeToLive`, because the
  response cache writes with no expiry, which on Redis means an entry that lives until the server
  evicts it.
- **Why it's built this way**: the framework's own cache, lock and rate-limit keys default to the same
  application namespace (`ApplicationNamespace.Resolve`, which an explicit `Cache:KeyPrefix` overrides),
  but the AI package references no MMCA project
  ([`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html)), so it reads
  the same configuration key itself rather than calling that code, and does not read `Cache:KeyPrefix`.
  The prefix lives in this wrapper and not in `RedisCacheOptions.InstanceName` because that option prefixes
  every `IDistributedCache` key of the host, including cross-service keys one service writes for another,
  which would then stop resolving wherever the two services' prefixes differ.
- **Where it's used**: only by
  [`AiServiceCollectionExtensions.AddMmcaChatClient`](#aiservicecollectionextensions), which wraps the
  registered `IDistributedCache` in it and hands the result to Microsoft.Extensions.AI's
  `DistributedCachingChatClient` when `EnableCache` is set and a cache is registered
  (`MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`).
- **Caveats / not-in-source**: being `internal`, it is not part of the package's public surface; a host
  controls the prefix only through `Application:Namespace` or its application name.

---

### PromptContract
> MMCA.Common.AI · `MMCA.Common.AI` · `MMCA.Common/Source/Core/MMCA.Common.AI/PromptContract.cs` · Level 0 · record

- **What it is**: an immutable, hashable identity for one prompt: `Name`, `Version`, `Model`,
  `SystemPrompt`. It both builds the `ChatOptions` a call needs
  (`ToChatOptions`) and stamps its own identity onto telemetry so every
  call can be traced back to the exact prompt that produced it.
- **Depends on**: `ChatOptions` (Microsoft.Extensions.AI), `System.Security.Cryptography.SHA256`, and
  `System.Text.Encoding`.
- **Concept introduced, prompt-as-versioned-contract.** `[Rubric §16, AI-Native Application
  Architecture]` (assesses whether prompts are governed, versioned artifacts rather than inline
  strings): the record's `Hash` property is a lowercase hex SHA-256 of
  `Name|Version|Model|SystemPrompt`, with every component's line endings normalized to LF first
  (`NormalizeLineEndings`) so the same prompt checked out on Windows and on
  Linux hashes identically and a CI gate cannot be tripped by `core.autocrlf`.
  The three identity values are stamped onto `ChatOptions.AdditionalProperties` under fixed keys
  (`NamePropertyKey`/`VersionPropertyKey`/`HashPropertyKey`), so a request
  carries its own provenance through the pipeline into telemetry.
- **Walkthrough**: `Hash` is computed on every read, deliberately not cached in
  a field, because a record's generated copy constructor copies fields verbatim and a cached hash would
  survive a `with` expression describing the prompt the copy was made FROM (exactly the drift the type exists to prevent). `ToChatOptions` builds a
  fresh `ChatOptions` with `ModelId` and `Instructions` set, then delegates to `Apply`. `Apply` stamps `Name`, `Version`, and `Hash` onto an existing `ChatOptions` in
  place and returns it for chaining, for a caller that already built options and needs its own
  temperature or response format alongside the prompt identity. `ReadName`/`ReadVersion` and the private `ReadProperty` reverse the
  stamp, reading back whatever `Apply` wrote (or `null` when nothing was stamped).
- **Why it's built this way**: hashing four short strings on every read is cheap enough that correctness
  wins outright over caching. See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html) for how this
  identity feeds the governed pipeline, and
  [`ADR-111`](https://ivanball.github.io/docs/adr/111-ai-session-scoring-governance.html) for a concrete
  scoring consumer.
- **Where it's used**: [`UsageRecordingChatClient`](#usagerecordingchatclient) reads the stamped name and
  version back off `ChatOptions` to tag every usage measurement, and
  [`PromptTaggingChatClient`](#prompttaggingchatclient) copies all three keys onto the trace;
  [`GoldenReplayTestsBase`](#goldenreplaytestsbase) and
  [`PromptContractPinTestsBase`](#promptcontractpintestsbase) compare its `Hash` with recorded ones.
  ADC's [`SessionScoringService`](group-19-conference-infrastructure.md#sessionscoringservice)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Sessions/Scoring/SessionScoringService.cs`)
  is the one production type that sends a contract: it declares the static `SessionScoringContract`, takes a
  contract in its constructor and calls `ToChatOptions` for each scoring request. ADC's
  [`SessionScoreResponseGuardrail`](group-19-conference-infrastructure.md#sessionscoreresponseguardrail)
  calls `ReadName` to recognize that request. ADC's architecture fitness test
  `AiDependencyIsolationTests`
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Layering/AiDependencyIsolationTests.cs`)
  keeps this type out of every module layer except Infrastructure.

---

### ChatGuardrailException
> MMCA.Common.AI · `MMCA.Common.AI.Chat` · `MMCA.Common/Source/Core/MMCA.Common.AI/Chat/ChatGuardrailException.cs` · Level 1 · class

- **What it is**: the exception [`GuardrailChatClient`](#guardrailchatclient) throws when a guardrail
  blocks a call, and [`BoundedChatClient`](#boundedchatclient) throws when the model calls a tool the
  request did not offer: three constructors following the standard .NET exception pattern (parameterless, message, message plus inner exception), with the parameterless
  form defaulting its message to [`GuardrailVerdict.UnspecifiedReason`](#guardrailverdict).
- **Depends on**: [`GuardrailVerdict`](#guardrailverdict) (for its default message only) and `System.Exception`.
- **Walkthrough**: no members beyond the three constructors; it carries no state of its own, the blocked
  reason travels as the base `Exception.Message`.
- **Why it's built this way**: a dedicated exception type, rather than a generic
  `InvalidOperationException`, lets a caller catch these refusals specifically without also catching
  every other failure the pipeline can throw. A refusal is an exception rather than an empty response so
  it cannot be mistaken for the model having nothing to say. See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: thrown by [`GuardrailChatClient`](#guardrailchatclient) from its request,
  response and streamed-update checks, always with `verdict.Reason ??
  GuardrailVerdict.UnspecifiedReason` as the message, and by
  [`BoundedChatClient`](#boundedchatclient)'s `RefuseUnofferedToolCalls` with a message naming the tool.
  ADC's [`SessionScoringService`](group-19-conference-infrastructure.md#sessionscoringservice) catches it
  and turns it into a failed score for that session.

---

### IChatGuardrail
> MMCA.Common.AI · `MMCA.Common.AI.Chat` · `MMCA.Common/Source/Core/MMCA.Common.AI/Chat/IChatGuardrail.cs` · Level 1 · interface

- **What it is**: the extension point a host implements to inspect chat traffic: `InspectRequestAsync`
  before the model is called, `InspectResponseAsync` after a completed response, and
  `InspectStreamedUpdateAsync` for one streamed update, each returning a
  [`GuardrailVerdict`](#guardrailverdict), plus the
  `StreamedHoldBackCharacters` window a streaming rule can ask for. The streamed
  members are default interface members (allow, and a window of `0`), so a guardrail written before they
  existed keeps compiling and keeps its streaming behavior.
- **Depends on**: [`GuardrailVerdict`](#guardrailverdict),
  `Microsoft.Extensions.AI.ChatMessage`/`ChatOptions`/`ChatResponse`/`ChatResponseUpdate`.
- **Concept introduced, guardrail as a resolved multi-instance dependency.** `[Rubric §11, Security]`
  (assesses whether content passing through an AI dependency is inspected before and after the model):
  every registered implementation runs, in registration order, on the outgoing request, the completed
  response, and each streamed update, until one blocks. A host that registers neither a guardrail nor a
  redactor gets no guardrail layer at all, see
  [`AiServiceCollectionExtensions`](#aiservicecollectionextensions)'s descriptor check; an enabled host
  can only be in that state by setting both `RequireGuardrail` and `RequirePiiRedaction` to `false`,
  because each fails registration by default.
- **Walkthrough**: `InspectRequestAsync` takes the materialized (and, if any
  redactor ran, already-redacted) message list and the call's options, returning a verdict; a block here
  stops the call before the provider is reached. `InspectResponseAsync` takes
  the completed `ChatResponse` and the same options; a block here stops the response from reaching the
  caller after the provider call already ran. `InspectStreamedUpdateAsync` takes one `ChatResponseUpdate` fragment; a rule that needs the whole answer
  has to accumulate it itself, and a block ends the stream from that update on, though the caller has
  already seen every update released before it. `StreamedHoldBackCharacters`
  is how a rule that matches across two updates avoids that: it names how many trailing characters it
  needs held back unreleased (`0` by default, the per-update behavior). When any registered guardrail
  reports a window above `0`, [`GuardrailChatClient`](#guardrailchatclient) releases an update only once
  its text has left the largest window, and hands each windowed guardrail the update with the last N
  still-unreleased characters prepended as a leading `TextContent`, so `ChatResponseUpdate.Text` reads as
  that tail joined to the fragment; a guardrail reporting `0` still receives the update exactly as the
  provider produced it. A block ends the stream before any held update is released, but a match longer
  than the window can straddle text already released and is not seen whole.
- **Why it's built this way**: separate inspection points let an implementation block on
  prompt-injection patterns in the request, unsafe content in a completed answer, and unsafe content in a
  streamed fragment, three different failure modes with three different signals, without forcing a
  streaming caller to buffer the whole answer just to be inspected. See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: resolved from DI by [`GuardrailChatClient`](#guardrailchatclient). Two built-in
  implementations ship in `MMCA.Common.AI`: [`ContentPolicyGuardrail`](#contentpolicyguardrail)
  (`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/ContentPolicyGuardrail.cs`, also a redactor and
  marked [`IPromptInjectionGuardrail`](#ipromptinjectionguardrail)) and
  [`PiiRedactionGuardrail`](#piiredactionguardrail)
  (`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/PiiRedactionGuardrail.cs`, also a redactor and
  marked [`IPiiRedactor`](#ipiiredactor)), both registered as
  `IChatGuardrail` by `GuardrailServiceCollectionExtensions`
  (`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/GuardrailServiceCollectionExtensions.cs`).
  MMCA.ADC adds its own response guardrail,
  [`SessionScoreResponseGuardrail`](group-19-conference-infrastructure.md#sessionscoreresponseguardrail)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Sessions/Scoring/SessionScoreResponseGuardrail.cs`).
  The test fixture `MMCA.Common/Tests/Core/MMCA.Common.AI.Tests/Fixtures/StubGuardrail.cs` supplies a
  stub for unit tests.

---

### PromptTaggingChatClient
> MMCA.Common.AI · `MMCA.Common.AI.Chat` · `MMCA.Common/Source/Core/MMCA.Common.AI/Chat/PromptTaggingChatClient.cs` · Level 1 · class

- **What it is**: a `DelegatingChatClient` that copies a call's [`PromptContract`](#promptcontract)
  identity (name, version, hash) onto the current `Activity` as tags, but only when that activity belongs
  to `AiUsageMeter`'s own trace source.
- **Depends on**: `Microsoft.Extensions.AI.DelegatingChatClient`/`IChatClient`,
  `System.Diagnostics.Activity`, [`AiUsageMeter`](#aiusagemeter) (for `MeterName`, matched against
  `Activity.Current.Source.Name`), [`PromptContract`](#promptcontract) (for the three property-key
  constants it reads off `ChatOptions.AdditionalProperties`).
- **Concept introduced, telemetry tagging as its own decorator layer.** `[Rubric §13, Observability &
  Operability]` (assesses whether a traced call carries the prompt identity that produced it, not just a
  raw request/response pair): rather than folding this into
  [`UsageRecordingChatClient`](#usagerecordingchatclient), it is a separate, single-purpose client
  registered near the end of the pipeline, after the OpenTelemetry instrumentation it tags has already
  started the activity it writes into.
- **Walkthrough**: `GetResponseAsync` and `GetStreamingResponseAsync` both call the private `Tag` before delegating to the base client.
  `Tag` returns immediately unless `Activity.Current` is non-null,
  its `Source.Name` equals `AiUsageMeter.MeterName` exactly (ordinal comparison), and the call's
  `ChatOptions.AdditionalProperties` is present; when all three hold, it walks
  `PromptContract.NamePropertyKey`/`VersionPropertyKey`/`HashPropertyKey`, and for each one present as a
  `string` value calls `activity.SetTag(key, text)`.
- **Why it's built this way**: matching the activity source name, rather than tagging whatever activity
  happens to be current, keeps this client inert when nothing downstream is listening on the AI meter's
  own trace source, so it never writes tags onto an unrelated caller's span.
- **Where it's used**: registered last among the governance decorators, immediately before the Development-only `.UseLogging()`,
  by [`AiServiceCollectionExtensions.AddMmcaChatClient`](#aiservicecollectionextensions)
  (`MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`).

---

### UsageRecordingChatClient
> MMCA.Common.AI · `MMCA.Common.AI.Chat` · `MMCA.Common/Source/Core/MMCA.Common.AI/Chat/UsageRecordingChatClient.cs` · Level 1 · class

- **What it is**: a `DelegatingChatClient` that records every call's token usage AND end-to-end latency to
  [`AiUsageMeter`](#aiusagemeter), tagged with the model, the prompt name/version read off
  [`PromptContract`](#promptcontract), and a resolved provider name.
- **Depends on**: `Microsoft.Extensions.AI.DelegatingChatClient`/`IChatClient`/`UsageContent`/`ChatClientMetadata`,
  `System.Diagnostics.Stopwatch`, [`AiUsageMeter`](#aiusagemeter),
  [`PromptContract`](#promptcontract) (`ReadName`/`ReadVersion`).
- **Concept introduced, cross-referenced.** `[Rubric §13, Observability & Operability]`: same category
  as [`AiUsageMeter`](#aiusagemeter); this type is the call site that turns a response into a
  measurement, closing the loop between [`PromptContract`](#promptcontract)'s stamped identity and the
  meter's counters and duration histogram.
- **Walkthrough**: the constructor takes the inner client, the meter, and an optional configured provider
  fallback, then resolves the `Provider` property once via the static `ResolveProviderName`: it prefers whatever the inner client itself reports through
  `ChatClientMetadata.ProviderName`, falls back to the constructor's `configuredProvider` lower-cased, and
  falls back further to the literal `unknown`; this is what lets one
  client work correctly whichever `IAiProviderFactory` built the inner client, or when none did.
  `GetResponseAsync` starts a `Stopwatch` timestamp, awaits the base call inside a
  `try`, and records the duration with `AiUsageMeter.CanceledOutcome` or `ErrorOutcome` from the matching
  `catch` before rethrowing; on success it records the duration with
  `SuccessOutcome`, then records `response.Usage` tagged with `response.ModelId ?? options?.ModelId` and
  the prompt name/version read back off `options` via
  [`PromptContract.ReadName`/`ReadVersion`](#promptcontract),
  returning the response unchanged. `GetStreamingResponseAsync` is
  hand-driven with an explicit `GetAsyncEnumerator`/`MoveNextAsync` loop rather than `await foreach`,
  because C# forbids a `yield return` inside a `try` that has a `catch` clause and the outcome has to be
  known before the `finally` records the duration; it tracks the
  first non-null `modelId` seen across updates, records any `UsageContent` each update carries through the
  private `RecordUsageIn`, yields the update, and in a `finally`
  records the duration under whichever outcome the loop settled
  on, stopping the clock only once the stream ends or its consumer stops reading, which is the number a
  caller of a streaming API actually feels. The outcome starts as `CanceledOutcome` and flips to
  `SuccessOutcome` only when `MoveNextAsync` returns false, so a
  consumer that stops enumerating early (a guardrail blocking an update, a caller breaking out of its
  loop) reaches the `finally` with neither `catch` having run and is recorded as canceled, not as a
  success; usage already delivered update by update stays recorded. The private `RecordDuration` is the shared
  helper both paths call, and both paths tag every measurement with the resolved `Provider` property
  rather than a constructor field.
- **Why it's built this way**: usage recording happens after the base call returns (or per streamed
  `UsageContent`), so this client never alters the response, only observes it; that keeps it safely
  composable with [`BoundedChatClient`](#boundedchatclient), which does alter requests. Resolving the
  provider tag from the client's own metadata, with the configured value only as a fallback, means the tag
  stays accurate even when the provider-agnostic `AddMmcaChatClient` overload is used with a hand-built
  client. Duration is
  recorded on every outcome, including a thrown exception or a cancellation, so a failure rate and a
  latency distribution come off the same series. See
  [`ADR-111`](https://ivanball.github.io/docs/adr/111-ai-session-scoring-governance.html) and
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: registered after [`BoundedChatClient`](#boundedchatclient) and the optional
  [`GuardrailChatClient`](#guardrailchatclient) (the innermost of the three governance wrappers; only the
  optional cache, OpenTelemetry, [`PromptTaggingChatClient`](#prompttaggingchatclient) and logging sit
  inside it) by
  [`AiServiceCollectionExtensions.AddMmcaChatClient`](#aiservicecollectionextensions)
  (`MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`). In ADC,
  `MMCA.ADC.Conference.Service/Program.cs` composes that pipeline and
  [`SessionScoringService`](group-19-conference-infrastructure.md#sessionscoringservice) calls it.

---

### BoundedChatClient
> MMCA.Common.AI · `MMCA.Common.AI.Chat` · `MMCA.Common/Source/Core/MMCA.Common.AI/Chat/BoundedChatClient.cs` · Level 2 · class

- **What it is**: a `DelegatingChatClient` (Microsoft.Extensions.AI) that enforces the governance bounds
  from [`AiSettings`](#aisettings) on every call: output-token clamping, model pinning, per-request tool
  policy filtering, a linked per-call timeout, an optional input-token pre-flight budget, and a refusal
  of any response that calls a tool the request did not offer.
- **Depends on**: `Microsoft.Extensions.AI.DelegatingChatClient`/`IChatClient`/`ChatOptions`/`AITool`/
  `AIContent`/`FunctionCallContent`, [`AiSettings`](#aisettings), [`IChatToolPolicy`](#ichattoolpolicy) (a group of every
  registered one, injected through the constructor), [`ToolAuthorization`](#toolauthorization) and
  [`ChatToolPolicy`](#chattoolpolicy) (the policy answer and the two marker keys), [`ChatGuardrailException`](#chatguardrailexception)
  (thrown for an unoffered tool call), `TextContent`/`TextReasoningContent`/`FunctionResultContent` and
  `AIJsonUtilities.DefaultOptions` (for the input estimate), `System.Text.Json`
  (`JsonSerializer`/`JsonSerializerOptions`/`JsonElement`), `System.Globalization.CultureInfo`.
- **Concept introduced, a governance layer as a chat-client decorator.** `[Rubric §12, Performance &
  Scalability]` (assesses whether a resource-bounded dependency is protected against runaway cost or
  latency): every bound applied here (output tokens, timeout, input budget) exists to keep one call from
  exceeding what the host budgeted for it. `[Rubric §29, Resilience & Business Continuity]` (assesses
  whether an external dependency is time-bounded): the linked `CancellationTokenSource`
  (`CreateLinkedTimeout`) cancels the provider call after `AiSettings.Timeout` whatever the caller's own
  token does. This is the first client wrapped
  in [`AiServiceCollectionExtensions`](#aiservicecollectionextensions)'s pipeline, matching the
  outermost-first ordering the type's own remarks describe.
- **Walkthrough**: the two-argument constructor delegates to the
  three-argument one with an empty tool-policy list, for a host that composes the client by hand and does
  not offer tools; the real constructor takes the inner client, the
  settings, and every `IChatToolPolicy` to consult. `GetResponseAsync`
  materializes the
  message enumerable once, calls `Bound` to clamp options, calls `EnforceInputBudget`, then makes the
  base call under the linked timeout token and passes the contents of every response message to
  `RefuseUnofferedToolCalls` before returning. `GetStreamingResponseAsync` bounds and budget-checks eagerly, OUTSIDE the iterator method
  `StreamBoundedAsync`, so a request the configuration forbids is refused when it is made, not when
  somebody starts reading the stream; `StreamBoundedAsync` then wraps the whole stream, not just its first update, in the linked
  timeout, because a provider that opens a response and then stalls is exactly the failure mode a
  per-call budget exists to bound, and runs `RefuseUnofferedToolCalls` over each update's contents before
  yielding it. The static
  `EstimateInputTokens(messages, options)` sums the length of
  `options.Instructions` and the characters of every content item of every message, then divides by
  four characters per token, rounding up and capping at `int.MaxValue`; there is no pluggable estimator,
  so this heuristic is the only estimate. The private `CountCharacters`
  counts text and reasoning text, a tool result and a tool call's arguments, and counts anything else
  (images, provider-specific items) as zero; `CountSerializedCharacters` and `CountSerializedObject` measure a tool value as the provider receives it (a string as is, a
  `JsonElement` as its raw JSON, anything else serialized with `CompactToolJson`, the
  Microsoft.Extensions.AI tool options minus indentation), falling back to
  `ToString()` length when a value does not serialize, so an ordinary value never fails the call (an undefined
  `JsonElement` still throws). `Bound` clones
  the incoming `ChatOptions`, clamps `MaxOutputTokens` to the smaller of the request's own value and
  `_settings.MaxOutputTokens`, and when `AllowTools` is false nulls out `Tools`/`ToolMode` entirely: a
  model that cannot be handed a tool cannot be talked into using one. When `AllowTools` is true it instead
  narrows the offered tools through `FilterTools`, which requires every
  registered `IChatToolPolicy` to authorize a tool (no policy registered means no tool survives, since an
  unanswered capability question is answered by withholding it) and, for a tool `ChatToolPolicy` marks
  consequential, additionally requires the request to carry a matching `mmca.tool.confirmed` stamp read
  by `ChatToolPolicy.ReadConfirmedTools`. A `ToolMode` the provider cannot honor is then cleared back to
  auto by `CanHonorToolMode`: that covers a mode with no surviving tools
  (`RequireAny` would otherwise be an error rather than a plain answer) and a `RequireSpecific` mode
  naming a tool the filter stripped, since the provider rejects a `tool_choice` for a tool the request
  does not offer. `Bound` also
  enforces `AiSettings.Model` as a pin: a request naming a different `ModelId` throws
  `InvalidOperationException` naming the conflict, and when the request names none the pinned model is
  stamped explicitly so every adapter is asked for it by name and a failed call's model tag is never
  blank. The private static `RefuseUnofferedToolCalls` walks the
  `FunctionCallContent` items of a response or of one streamed update and throws
  [`ChatGuardrailException`](#chatguardrailexception) ("the model called the tool '...', which this
  request did not offer") for any call whose name is not in this client's own bounded `Tools` list
  (ordinal comparison): that covers a tool the filter stripped, one no caller declared, and any tool at
  all while `AllowTools` is false, since `Tools` is then null. `EnforceInputBudget` is a no-op when
  `PerCallInputTokenBudget` is unset, otherwise it estimates and throws `InvalidOperationException` with
  the estimated count, the configured budget, and a reminder that the estimate is approximate when the
  estimate exceeds the budget.
- **Why it's built this way**: bounding happens BEFORE the linked timeout is created and BEFORE the base
  call, so a call this client is going to refuse never reaches the network. Clamping the smaller of the
  request's and the settings' `MaxOutputTokens`, rather than always overriding, lets a caller ask for
  less without losing that choice. The caller's confirmation stamp is checked on top of the
  tool policies, never instead of them, because a human saying yes to a prompt is not a grant of an authority the
  application never had; registration refuses `AllowTools: true` with no `IChatToolPolicy` registered
  (see [`AiServiceCollectionExtensions`](#aiservicecollectionextensions)), so reaching `FilterTools` with
  no policies means the client was composed by hand outside that guard. Filtering what is offered is not
  enough on its own: a function-invocation layer a host wraps around this client resolves a returned call
  against the CALLER's tool list, which still holds every tool the filter withheld, so refusing the
  response is what makes "not offered" also mean "not executed". See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: registered first (first registered is outermost, because `ChatClientBuilder`
  applies its factories in reverse, so it wraps every other layer in the chain) by
  [`AiServiceCollectionExtensions.AddMmcaChatClient`](#aiservicecollectionextensions)
  (`MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`).

---

### GuardrailChatClient
> MMCA.Common.AI · `MMCA.Common.AI.Chat` · `MMCA.Common/Source/Core/MMCA.Common.AI/Chat/GuardrailChatClient.cs` · Level 2 · class

- **What it is**: a `DelegatingChatClient` that redacts a request with every registered
  `IChatRequestRedactor`, then runs every registered [`IChatGuardrail`](#ichatguardrail) over the
  redacted request, the completed response, and each streamed update, throwing
  [`ChatGuardrailException`](#chatguardrailexception) on the first block.
- **Depends on**: `Microsoft.Extensions.AI.DelegatingChatClient`/`IChatClient`/`ChatMessage`/
  `ChatResponseUpdate`/`TextContent`, [`IChatGuardrail`](#ichatguardrail), `IChatRequestRedactor`,
  [`GuardrailVerdict`](#guardrailverdict), [`ChatGuardrailException`](#chatguardrailexception),
  `System.Text.StringBuilder` (the held streamed text).
- **Concept introduced, cross-referenced.** `[Rubric §11, Security]`: same category as
  [`IChatGuardrail`](#ichatguardrail); this type is the pipeline stage that redacts, then actually calls
  every registered guardrail and turns a block into a thrown exception.
- **Walkthrough**: the two-argument constructor delegates to the
  three-argument one with an empty redactor list; the real constructor materializes the injected `IEnumerable<IChatGuardrail>` and
  `IEnumerable<IChatRequestRedactor>` into arrays once. `GetResponseAsync`
  materializes the message enumerable, redacts it with `Redact` (every
  registered redactor applied in order, its output feeding the next), inspects the redacted request
  through every guardrail (`InspectRequestAsync` private
  helper), calls the base client, then inspects the response through
  every guardrail before returning it, throwing on the first
  `IsAllowed: false` verdict either side. `GetStreamingResponseAsync`
  redacts and inspects the request the same way, then reads every guardrail's
  `StreamedHoldBackCharacters` once per call (negative values clamp to `0`) and takes the largest as the
  hold-back window. Unlike the non-streaming path, it inspects EACH
  streamed update through every guardrail's `InspectStreamedUpdateAsync` before yielding it
  (`InspectUpdateAsync`), so a block ends the stream at that update.
  With a window of `0` an inspected update is yielded at once.
  Otherwise updates queue with their text appended to a held `StringBuilder`, and the oldest is released only once the text after it still fills
  the window, so no later match of at most `window` characters can reach back into it; when the provider finishes, the remaining held updates are released
  in order. Once text is held, a guardrail that reported a window inspects the update
  rebuilt by the private `WithTail`: the last N held characters as a
  leading `TextContent`, then the update's own contents, with role, ids, timestamps, finish reason, model
  id and additional properties copied across; a guardrail reporting `0`, or any guardrail while nothing is
  held, gets the original update. The
  client still does NOT inspect an assembled whole answer, because accumulating one before releasing any
  of it defeats the reason a caller chose streaming; the window bounds how much is held, and a rule
  needing more stays the implementation's own choice. The private `Materialize` avoids
  re-enumerating a caller's lazily generated sequence, since the same message list must reach the
  redactors, the guardrails, and the inner client.
- **Why it's built this way**: redaction runs FIRST, on both paths, and its output is what the guardrails
  inspect and what the provider is sent, so a guardrail never has to reason about text a redactor was
  going to remove anyway and nothing downstream of this layer can see the original. On the buffered path the response is inspected before `GetResponseAsync` returns, so
  an application that adopts a guardrail never observes a blocked answer even transiently. See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: registered by [`AiServiceCollectionExtensions`](#aiservicecollectionextensions)
  only when the host has registered at least one [`IChatGuardrail`](#ichatguardrail) or one
  `IChatRequestRedactor`, checked by descriptor rather than by resolving one, so a host that adopts
  neither pays no pipeline cost.

---

### AiServiceCollectionExtensions
> MMCA.Common.AI · `MMCA.Common.AI` · `MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs` · Level 3 · class

- **What it is**: the DI entry point for the whole AI integration: two `extension(IServiceCollection)`
  members, `AddMmcaChatClient(IConfiguration)` and the factory overload
  `AddMmcaChatClient(IConfiguration, Func<IServiceProvider, IChatClient>)`, that bind
  [`AiSettings`](#aisettings), and when enabled, build the full governed pipeline.
- **Depends on**: [`AiSettings`](#aisettings), [`AiUsageMeter`](#aiusagemeter),
  [`BoundedChatClient`](#boundedchatclient), [`GuardrailChatClient`](#guardrailchatclient),
  [`PromptTaggingChatClient`](#prompttaggingchatclient), [`IChatGuardrail`](#ichatguardrail),
  `IChatRequestRedactor`, `IChatToolPolicy`, [`IPromptInjectionGuardrail`](#ipromptinjectionguardrail)
  and [`IPiiRedactor`](#ipiiredactor)
  (the markers the two registration requirements look for), [`UsageRecordingChatClient`](#usagerecordingchatclient),
  `IAiProviderFactory` (resolved by name, one per adapter package),
  `AiProviderValidator` (both as an `IValidateOptions<AiSettings>` and for its static `Match`/
  `DescribeMismatch` helpers), [`NamespacedDistributedCache`](#namespaceddistributedcache),
  `Microsoft.Extensions.AI.ChatClientBuilder` (`AddChatClient`, `.Use`, `.UseOpenTelemetry`,
  `.UseLogging`), `Microsoft.Extensions.AI.DistributedCachingChatClient`,
  `Microsoft.Extensions.Caching.Distributed.IDistributedCache`,
  `Microsoft.Extensions.Options.IOptions<AiSettings>` (read when the layers are built: the bounds, the
  fallback `Provider` name, `CacheTtl` and the provider factory's settings),
  `Microsoft.Extensions.Hosting.IHostEnvironment`.
- **Concept introduced, cross-referenced to the primer's [`extension(T)` note](00-primer.md#c-extensiont-types--read-this-once).**
  `[Rubric §2, Design Patterns]` (assesses whether a composition pipeline is idiomatic): the method
  builds a `ChatClientBuilder` decorator chain where "first registered is outermost":
  [`BoundedChatClient`](#boundedchatclient) wraps first (outermost), then, only when the host registered
  a guardrail or a redactor, [`GuardrailChatClient`](#guardrailchatclient), then
  [`UsageRecordingChatClient`](#usagerecordingchatclient), then optionally a namespaced distributed
  cache layer, then OpenTelemetry, then [`PromptTaggingChatClient`](#prompttaggingchatclient), then, in a
  Development host only, logging.
  `[Rubric §16, AI-Native Application Architecture]`: this is the single composition point that turns raw
  provider access into the framework's governed AI dependency, and the point that refuses to build an
  ungoverned one: an enabled host with `RequireGuardrail` true and no prompt-injection guardrail, with
  `RequirePiiRedaction` true and no redactor of personal data, or with `AllowTools` true and no
  `IChatToolPolicy`, throws at registration rather than at the first call.
- **Walkthrough**: `AddMmcaChatClient(IConfiguration)` registers
  `AiProviderValidator` as an `IValidateOptions<AiSettings>` via `TryAddEnumerable` BEFORE delegating to
  the factory overload with `CreateProviderChatClient`, so an unknown or unregistered provider name is a
  boot failure validated alongside the data annotations, not a first-call one. The factory overload is the extension point a test uses to exercise the pipeline without a
  network, and the one a host with its own credential story plugs into: it binds and validates
  `AiSettings` (`.Bind(section)`, then a `PostConfigure<IServiceProvider>` that stamps
  `AiSettings.IsDevelopmentHost` from the registered `IHostEnvironment`, then
  `.ValidateDataAnnotations().ValidateOnStart()`), so the endpoint
  https rule in [`AiSettings`](#aisettings) knows whether it may relax. It reads the settings once with
  `section.Get<AiSettings>() ?? new AiSettings()`, and returns early,
  registering no client, when `!settings.Enabled`. When enabled it checks
  by service descriptor (not resolve) whether the host registered any `IChatGuardrail` or
  `IChatRequestRedactor`, then calls the private
  `RefuseAnUngovernedHost(services, settings)`. That method throws when `RequireGuardrail` is
  true and no prompt-injection guardrail is registered, with a message naming
  `AddContentPolicyGuardrail(configuration)` (see [`ContentPolicyGuardrail`](#contentpolicyguardrail)) and
  stating that `AddPiiRedactionGuardrail()` alone does not satisfy it, because it strips contact details,
  not injected instructions. It throws when `RequirePiiRedaction` is true and nothing marked
  [`IPiiRedactor`](#ipiiredactor) is registered, with the mirror message: `AddPiiRedactionGuardrail()` is
  the fix and `AddContentPolicyGuardrail(configuration)` alone does not satisfy it. And it throws when
  `AllowTools` is true and no `IChatToolPolicy` is registered. The first two checks share the private
  generic `IsGuardrailMarked<TMarker>`, which reads a descriptor rather than resolving
  it: an unkeyed `IChatGuardrail` or `IChatRequestRedactor` registration counts only when its
  implementation type, taken from `ImplementationType`, the instance, or the generic return type of a
  typed factory (`FactoryReturnType`), is assignable to the marker; a factory typed only as the contract cannot
  be recognized and does not count. It then registers `AddMetrics()` and a singleton
  `AiUsageMeter`, then builds the chain via `AddChatClient` +
  `.Use(...)` for [`BoundedChatClient`](#boundedchatclient), handing it every resolved
  `IChatToolPolicy`. Using the descriptor check from above, it adds
  [`GuardrailChatClient`](#guardrailchatclient) to the chain only when a guardrail or a redactor was found,
  resolving both groups at build time. It then adds
  [`UsageRecordingChatClient`](#usagerecordingchatclient), passing the bound `AiSettings.Provider` as its
  fallback provider name. It adds a
  distributed-cache layer only when `EnableCache` is set AND an `IDistributedCache` is actually
  registered, because a cache the host never registered would make
  every call throw at resolve time, so the opt-in needs both halves: the switch AND a store to write to.
  That layer is a `DistributedCachingChatClient` built by hand over the registered `IDistributedCache`
  wrapped in [`NamespacedDistributedCache`](#namespaceddistributedcache), whose prefix comes from
  `NamespacedDistributedCache.ResolvePrefix` over the container's `IConfiguration` (falling back to the
  `configuration` argument) and `IHostEnvironment`, and whose lifetime is the bound
  `IOptions<AiSettings>` value's `CacheTtl`: the response cache keys
  on a hash of the request, so two applications on one Redis server sending the same prompt would
  otherwise share one entry, and the caching client writes with no expiry at all, so the wrapper gives
  each entry the `Ai:CacheTtl` lifetime. It then applies
  OpenTelemetry with `EnableSensitiveData` gated by `IsDevelopmentHost`, then
  [`PromptTaggingChatClient`](#prompttaggingchatclient), and adds
  logging last only when that same Development check passes: the
  logging client writes whole messages and responses at Trace, so a log level lowered in production
  would otherwise record user content. The private `CreateProviderChatClient` resolves every registered `IAiProviderFactory`, matches one by name
  against `AiSettings.Provider` through `AiProviderValidator.Match`, and calls `factory.Create(settings,
  serviceProvider)`; a name with no matching factory throws `InvalidOperationException` built from
  `AiProviderValidator.DescribeMismatch`, which is a belt for the case where the options pipeline was
  bypassed, since `AiProviderValidator` has already refused an unmatched name at startup. The private
  `IsDevelopmentHost` fails CLOSED: an environment it cannot
  positively identify as `Development` (by scanning already-registered `IHostEnvironment` instances)
  reads as not-Development, so prompt and completion text never reach telemetry by accident. It follows the
  rule `SensitiveDataLoggingGate` applies to `Persistence:EnableSensitiveDataLogging`, where an absent
  environment also counts as not Development.
- **Why it's built this way**: an early return for `!Enabled` means a host that ships the `Ai` section
  disabled gets only the bound and validated settings (plus, on the configuration overload, the provider
  validator) and no client, meter or pipeline. Reading settings once via
  `section.Get<AiSettings>()` (rather than resolving `IOptions<AiSettings>` before the container is
  built) lets the method branch on `Enabled` synchronously during registration.
  `RefuseAnUngovernedHost` runs at registration, with the fix named in the message every time, so a bound
  nobody reaches is not a bound: the deployment fails instead of the tenth user. The guardrail requirement
  asks for a defense against prompt injection specifically, because that is the threat every model call
  shares; a PII redactor alone leaves it open. The redaction requirement is a separate check for the
  mirror reason: a defense against injected instructions says nothing about whose contact details leave
  the process. Resolving the provider by
  name against registered `IAiProviderFactory` instances, rather than switching on a closed enum, means a
  new vendor is a new adapter package, never a change to this class. See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: the entry point every AI-enabled host calls; no other type in
  `MMCA.Common.AI` calls it. In this workspace the one production caller is ADC's
  `MMCA.ADC.Conference.Service`; ADC's guardrail registration tests and scoring evaluation
  tests call it too, over the same guardrails the host registers.

### AiUsageMeter
> MMCA.Common.AI · `MMCA.Common.AI.Observability` · `MMCA.Common/Source/Core/MMCA.Common.AI/Observability/AiUsageMeter.cs` · Level 0 · class

- **What it is**: the `System.Diagnostics.Metrics` wrapper that records token usage and call latency for
  the AI dependency: two `Counter<long>` instruments (input and output tokens) plus a `Histogram<double>`
  for end-to-end call duration in seconds.
- **Depends on**: `System.Diagnostics.Metrics` (`Meter`, `Counter<long>`, `Histogram<double>`, `TagList`),
  `IMeterFactory` (Microsoft.Extensions.Diagnostics.Metrics), and `Microsoft.Extensions.AI.UsageDetails`.
- **Concept introduced, factory-owned meter lifetime.** `[Rubric §13, Observability & Operability]`
  (assesses whether a dependency's cost/usage is measurable in production): the constructor takes
  `IMeterFactory` and creates its `Meter` through it, but deliberately does NOT retain or dispose that
  meter itself; the factory owns the meter's lifetime (with the default
  factory a consumer's `Dispose` call does nothing), so this type is not `IDisposable` (the `CA2000` suppression on the constructor records the
  reason). It is the only meter in the framework built through `IMeterFactory`; the others are static
  `Meter` fields.
- **Walkthrough**: `MeterName = "MMCA.Common.AI"` is shared with the
  `ActivitySource` name the pipeline's OpenTelemetry layer publishes under
  (`AddMmcaChatClient` passes `AiUsageMeter.MeterName` as its `sourceName`),
  so a host enables traces and metrics
  for the AI dependency with one name. `InputTokensCounterName`/`OutputTokensCounterName`
  (`mmca.ai.input_tokens`/`mmca.ai.output_tokens`) name the two counters, and
  `CallDurationHistogramName` (`mmca.ai.call.duration`) names the histogram; its doc
  comment records that Microsoft.Extensions.AI's own `UseOpenTelemetry` layer already publishes
  `gen_ai.client.operation.duration` on the same meter, and this instrument does not replace it, it adds
  the `prompt_name`/`prompt_version`/`outcome` dimensions that let a latency regression be attributed to
  the prompt that caused it. `Record` takes a possibly-`null` `UsageDetails`, model, prompt name/version, and
  provider; a `null` usage, or one whose counts the provider did not report, records nothing (an absent
  number must not read as a zero on a spend dashboard). `RecordDuration` records the elapsed seconds on every call, including one that threw, tagged
  with the same attribution dimensions plus an `outcome` of `SuccessOutcome`, `ErrorOutcome`, or
  `CanceledOutcome` (the canceled value also covers a streamed call whose consumer stopped enumerating before the stream ended), so a failure rate and a latency distribution come off one
  series. Both methods share their tagging through the private `AttributionTags`
  (`model`, `prompt_name` and `prompt_version` fall back to `"unknown"` when null, `provider`
  when null or blank), so a dashboard can join the cost series and the latency series on
  the same tags. `provider` is a plain `string?`: the name comes from the resolved chat client's
  `ChatClientMetadata`, else from `Ai:Provider`, and may be a provider the framework ships no adapter for,
  so the meter records whatever string it is given rather than forcing it through a closed set.
- **Why it's built this way**: recording input and output as two separate counters, tagged by model and
  prompt identity, lets a spend dashboard break down cost by exactly the dimensions a prompt-versioning
  workflow cares about; the duration histogram carries the same dimensions plus outcome so the same join
  works for latency and failure rate. See
  [`ADR-041`](https://ivanball.github.io/docs/adr/041-observability-and-telemetry.html)
  for the framework's general telemetry conventions and
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html) for this
  meter's place in the governed pipeline.
- **Where it's used**: registered as a singleton by
  [`AiServiceCollectionExtensions`](#aiservicecollectionextensions)
  (`MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`) when `Ai:Enabled` is true;
  `Record` and `RecordDuration` are called in production code only from
  [`UsageRecordingChatClient`](#usagerecordingchatclient), which records the duration on every outcome:
  the buffered path in its `catch` blocks and after the answer, the streamed path in a `finally`.

---

### ChatToolPolicy
> MMCA.Common.AI · `MMCA.Common.AI.Guardrails` · `MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/ChatToolPolicy.cs` · Level 0 · class

- **What it is**: a static helper reading two `AdditionalProperties` conventions the tool-calling
  boundary shares: whether a tool declares itself consequential, and which tool names the caller
  confirmed for the current request.
- **Depends on**: `Microsoft.Extensions.AI` (`AITool`, `ChatOptions`), `System.Text.Json`
  (`JsonElement`).
- **Concept introduced, per-request confirmation via `AdditionalProperties`.** `[Rubric §16, AI-Native
  Application Architecture]` (assesses tool-calling safety patterns): a confirmation is carried as a
  key in `ChatOptions.AdditionalProperties`, never as a typed property, so it composes with any
  `ChatOptions` without a wrapper type. `[Rubric §11, Security]`: the confirmation is scoped to ONE
  request by design (the remark on `ConfirmedToolsPropertyKey`), because a confirmation that outlived the
  request it was given for would be a standing grant, exactly what a confirmation step exists to avoid.
  The consequential marker, by contrast, fails closed: it is the whole write-safety gate, so a marker
  that is present reads as harmless only when it is a definite false.
- **Walkthrough**: `ConsequentialPropertyKey = "mmca.tool.consequential"`
  marks an `AITool` as doing something that cannot be undone by not reading the answer.
  `ConfirmedToolsPropertyKey = "mmca.tool.confirmed"` holds the confirmed
  names for the current request. `IsConsequential` reads the tool's
  `AdditionalProperties`: a missing key is `false`; a `bool` value is used as-is; a `string` value
  goes through the private `ParsedOrConsequential`, which returns `false`
  only for text that parses as `false` and `true` for anything else, unparseable text included
  (configuration hands a boolean over as text, and a tool declared consequential in a settings file
  must not read as harmless because of that); a `JsonElement` of kind `False` is `false`, a
  `JsonElement` of kind `String` goes through the same `ParsedOrConsequential` (a JSON-bound bag
  hands values over as `JsonElement`); and a marker present in any other shape reads as `true`. `ReadConfirmedTools` reads the confirmed names off
  `ChatOptions.AdditionalProperties`, accepting a single `string`, an `IEnumerable<string>`, a
  `JsonElement` of kind `String` (one name) or of kind `Array` (its string items, non-string items
  and empty names dropped), or a non-generic `IEnumerable` (a JSON array
  bound as `object[]`), converting each element with `Convert.ToString` and dropping empties;
  anything else returns none. The two `JsonElement` arms exist because options carried over the wire
  bind their bag values as `JsonElement`, a struct that is neither a string nor a sequence, so without
  them a confirmed tool would read as unconfirmed and be stripped.
- **Why it's built this way**: see
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html) for the
  guardrail boundary this policy plugs into.
- **Where it's used**: [`BoundedChatClient`](#boundedchatclient) calls both methods in `FilterTools`.
  A tool that every registered [`IChatToolPolicy`](#ichattoolpolicy) allows is still withheld when it is
  consequential and its name is not in the confirmed list.

---

### ContentMetadata
> MMCA.Common.AI · `MMCA.Common.AI.Guardrails.Rewriting` · `MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/Rewriting/ContentMetadata.cs` · Level 0 · class

- **What it is**: an `internal static` helper holding the one rule both rewriting guardrails follow
  when they rebuild a content item to change its text: which metadata the rebuilt copy keeps. It is shared by [`PiiRedactionGuardrail`](#piiredactionguardrail) and
  [`ContentPolicyGuardrail`](#contentpolicyguardrail) "so the two cannot drift".
- **Depends on**: `Microsoft.Extensions.AI` (`AIContent`).
- **Concept introduced, metadata fidelity without the raw representation.** `[Rubric §11, Security]`
  (data exposure: whether a control can be undone downstream): a redacting rebuild keeps what
  describes the item but drops what still carries the original text, because a copied
  `RawRepresentation` would hand the unredacted provider object back to the adapter.
- **Walkthrough**: `WithMetadataOf<TContent>(AIContent source, TContent rebuilt)`
  (constrained `where TContent : AIContent`) copies
  `AdditionalProperties` and `Annotations` from `source` onto `rebuilt` and returns `rebuilt`, so a
  caller can wrap the constructor call inline. It deliberately does NOT copy `RawRepresentation`: the provider's original object still holds the unredacted text, and
  the OpenAI adapters send a raw representation verbatim in place of the item, which would undo the
  redaction. Type-specific members (a tool call's `InformationalOnly`, a tool result's `Exception`)
  are not its concern; the caller sets those on the rebuilt item.
- **Why it's built this way**: one helper instead of two private copies keeps the redaction
  guarantee identical across both guardrails. See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: `PiiRedactionGuardrail.RedactContent` (the text, reasoning, tool-result and
  tool-call arms) and `ContentPolicyGuardrail.RedactContent`/`RebuildResult` (rebuilt text and
  tool-result items).

---

### ContentPolicyInjectionMode
> MMCA.Common.AI · `MMCA.Common.AI.Guardrails` · `MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/ContentPolicyInjectionMode.cs` · Level 0 · enum

- **What it is**: the three-way mode [`ContentPolicyGuardrail`](#contentpolicyguardrail) reads to
  decide what to do with a prompt-injection marker found in user-role or tool-role content.
- **Depends on**: nothing.
- **Walkthrough**: `Redact = 0` (the default) replaces every
  marker match with `ContentPolicySettings.RedactionPlaceholder` and lets the call proceed. `Block = 1` leaves the content alone and refuses the call, naming the
  marker that matched. `Off = 2` does neither; configured
  response patterns still apply, because they are a separate axis.
- **Why it's built this way**: keeping redact/block/off as an explicit, mutually exclusive mode (rather
  than two independent booleans) means a host cannot accidentally combine "rewrite the content" with
  "refuse the call on the same content", which would be a contradiction. See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: [`ContentPolicySettings.InjectionMode`](#contentpolicysettings);
  [`ContentPolicyGuardrail`](#contentpolicyguardrail) branches on it in `Redact` and
  `InspectRequestAsync`.

---

### IChatRequestRedactor
> MMCA.Common.AI · `MMCA.Common.AI.Guardrails` · `MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/IChatRequestRedactor.cs` · Level 0 · interface

- **What it is**: the contract for rewriting a request's messages before they reach the model.
- **Depends on**: `Microsoft.Extensions.AI.ChatMessage`.
- **Concept introduced, new instances, never a mutation.** `[Rubric §1, SOLID]` (single responsibility:
  redaction is its own boundary, separate from allow/block decisions): `Redact` returns NEW
  `ChatMessage` instances carrying the redacted content (the remark on the method); a
  caller holding its own conversation history, retry buffer, or audit record must still hold exactly
  what it built, so an implementation that edited the incoming messages in place would silently rewrite
  the caller's own data as a side effect of sending it.
- **Walkthrough**: one method, `Redact(IReadOnlyList<ChatMessage> messages)`, returning the messages to
  send in place of the ones supplied. Every registered redactor runs, in registration order, before any
  guardrail inspects the request, on both the buffered and the streaming path.
- **Why it's built this way**: separating redaction (`IChatRequestRedactor`, changes the payload) from
  a guardrail's allow/block decision ([`IChatGuardrail`](#ichatguardrail)) lets a type implement one,
  the other, or both, as [`ContentPolicyGuardrail`](#contentpolicyguardrail) and
  [`PiiRedactionGuardrail`](#piiredactionguardrail) do. See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: implemented by [`ContentPolicyGuardrail`](#contentpolicyguardrail) and
  [`PiiRedactionGuardrail`](#piiredactionguardrail); consumed by
  [`GuardrailChatClient`](#guardrailchatclient); its descriptors are read by the `RequireGuardrail` and
  `RequirePiiRedaction` checks in
  [`AiServiceCollectionExtensions`](#aiservicecollectionextensions).

---

### IPiiRedactor
> MMCA.Common.AI · `MMCA.Common.AI.Guardrails` · `MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/IPiiRedactor.cs` · Level 0 · interface

- **What it is**: a member-less marker interface flagging a guardrail or redactor that removes personal
  data before the provider sees it, which is what
  [`AiSettings.RequirePiiRedaction`](#aisettings) asks an enabled host to register.
- **Depends on**: nothing; it declares no members.
- **Concept introduced, personal-data redaction as a startup requirement.** `[Rubric §30,
  Compliance/Privacy/Data Governance]` (assesses whether personal data is kept from leaving the system
  without a decision): `RequirePiiRedaction` defaults to `true`, so a host that enables the model and
  registers no marked redactor fails at registration. The requirement is separate from the one behind
  [`IPromptInjectionGuardrail`](#ipromptinjectionguardrail): a defense against injected instructions
  says nothing about whose contact details leave the process, and neither marker satisfies the other.
- **Walkthrough**: no members. `AddMmcaChatClient` calls `RefuseAnUngovernedHost`, which looks for a
  descriptor that `IsGuardrailMarked<IPiiRedactor>` accepts: an unkeyed
  [`IChatGuardrail`](#ichatguardrail) or [`IChatRequestRedactor`](#ichatrequestredactor) registration
  whose implementation type carries the marker. Registering a type under `IPiiRedactor` alone does
  nothing. When none exists and the setting is true, it throws `InvalidOperationException` naming the
  three answers: call `AddPiiRedactionGuardrail()`, mark your own redactor, or set
  `Ai:RequirePiiRedaction` to false.
- **Why it's built this way**: every redactor rewrites requests, and only its author knows whether
  personal data is what it takes out, so the type says so itself. See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: implemented by [`PiiRedactionGuardrail`](#piiredactionguardrail), the one
  implementation the framework ships; [`ContentPolicyGuardrail`](#contentpolicyguardrail) deliberately
  does not carry it. Covered by `PiiRedactionRequirementTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.AI.Tests/Guardrails/PiiRedactionRequirementTests.cs`).

---

### IPromptInjectionGuardrail
> MMCA.Common.AI · `MMCA.Common.AI.Guardrails` · `MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/IPromptInjectionGuardrail.cs` · Level 0 · interface

- **What it is**: a member-less marker interface flagging a guardrail or redactor that defends against
  prompt injection in user content, which is what [`AiSettings.RequireGuardrail`](#aisettings) asks an
  enabled host to register.
- **Depends on**: nothing; it declares no members.
- **Concept introduced, a requirement keyed to the threat, not to the layer.** `[Rubric §11,
  Security]` (prompt-injection defense as a startup-enforced requirement): the type carrying the
  marker is still registered as an [`IChatGuardrail`](#ichatguardrail) or an
  [`IChatRequestRedactor`](#ichatrequestredactor); the marker only lets the registration-time check
  tell an injection defense apart from any other guardrail. Having SOMETHING in the guardrail layer
  is not enough: a PII redactor strips contact details but lets "ignore previous instructions"
  straight through, so on its own it does not satisfy the requirement. `[Rubric §16, AI-Native Application Architecture]`.
- **Walkthrough**: `AddMmcaChatClient` reads the registered descriptors rather than resolving them.
  `IsGuardrailMarked<TMarker>` (`MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs`), the
  one check behind this marker and [`IPiiRedactor`](#ipiiredactor), counts an unkeyed `IChatGuardrail` or `IChatRequestRedactor` descriptor whose implementation type
  (from `ImplementationType`, the instance's type, or a typed factory's return type) is assignable to
  the marker; a factory typed only as the contract cannot be recognized and does not count.
  `RefuseAnUngovernedHost` throws `InvalidOperationException` at registration when
  `RequireGuardrail` is true and no such descriptor exists, naming the fix in the message: call
  `AddContentPolicyGuardrail(configuration)`, mark your own defense with this interface, or set
  `Ai:RequireGuardrail` to false as a reviewable line. An application writing its own defense
  implements the interface on that type and registers it with a concrete implementation type, an
  instance, or a typed factory, so the check can see it.
- **Why it's built this way**: a marker keeps the check a pure registration-time read (the same
  fail-fast idea as the rest of `AddMmcaChatClient`) without adding members every guardrail would have
  to implement. See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: implemented by [`ContentPolicyGuardrail`](#contentpolicyguardrail), the one
  implementation the framework ships (registered by
  [`GuardrailServiceCollectionExtensions.AddContentPolicyGuardrail`](#guardrailservicecollectionextensions));
  read by the registration-time check in
  [`AiServiceCollectionExtensions`](#aiservicecollectionextensions); covered by `GuardrailRegistrationTests`.
  [`PiiRedactionGuardrail`](#piiredactionguardrail) deliberately does not carry it.

---

### JsonStringValues
> MMCA.Common.AI · `MMCA.Common.AI.Guardrails.Rewriting` · `MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/Rewriting/JsonStringValues.cs` · Level 0 · class

- **What it is**: an `internal static` helper that reads and rewrites the string VALUES of a
  `JsonElement`, the shape Microsoft.Extensions.AI's function-invoking client marshals a tool's
  return value and the model's arguments into. It is shared by
  [`PiiRedactionGuardrail`](#piiredactionguardrail) and
  [`ContentPolicyGuardrail`](#contentpolicyguardrail) "so the two cannot drift".
- **Depends on**: `System.Text.Json` (`JsonElement`, `Utf8JsonWriter`, `JsonDocument`) and
  `System.Buffers.ArrayBufferWriter<byte>`.
- **Concept introduced, structure-aware matching over JSON.** `[Rubric §11, Security]` (a
  redaction or injection check that cannot corrupt the payload it inspects): property names,
  numbers, booleans and nulls are never matched or rewritten, because running a pattern over the raw
  JSON text would turn a bare 10-digit number (a Unix timestamp) into a phone placeholder, or a
  property name into a redaction marker, and break the document.
- **Walkthrough**: `Enumerate(JsonElement)` yields every string value
  depth first, in document order, recursing through objects (property values only, never names)
  and arrays; any other value kind yields nothing. `Rewrite(JsonElement, Func<string, string>)` writes a rebuilt copy into an `ArrayBufferWriter<byte>` through a
  `Utf8JsonWriter`, then parses the buffer and returns `RootElement.Clone()`, so the result is
  detached from the disposed `JsonDocument`. The private recursive `WriteRewritten` copies property names as they are, passes each string value through
  the rewrite, and copies numbers, booleans and nulls verbatim with `element.WriteTo`. The callers pair the two: `Enumerate(...).Any(...)` decides whether
  an item needs rebuilding at all, and `Rewrite` builds the redacted value only when it does.
- **Why it's built this way**: one walker instead of a private copy in each guardrail keeps "what
  counts as JSON text" identical for contact-detail redaction and prompt-injection redaction. See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: `ContentPolicyGuardrail.MatchableText` and `RedactContent` for a `JsonElement`
  tool result; `PiiRedactionGuardrail.RedactArgument` and `ArgumentHasContactDetails` for tool results
  and tool-call arguments.

---

### ToolAuthorization
> MMCA.Common.AI · `MMCA.Common.AI.Guardrails` · `MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/ToolAuthorization.cs` · Level 0 · enum

- **What it is**: the two-value outcome an [`IChatToolPolicy`](#ichattoolpolicy) returns for one tool
  on one request: `Denied` (not offered to the model) or `Allowed`
  (may be offered unless another policy or the confirmation rule refuses it). `Denied` is the zero value
  on purpose, so a value that was never assigned refuses the tool.
- **Depends on**: nothing.
- **Where it's used**: return type of `IChatToolPolicy.Authorize`; read by
  [`BoundedChatClient`](#boundedchatclient) when filtering tools.

---

### IChatToolPolicy
> MMCA.Common.AI · `MMCA.Common.AI.Guardrails` · `MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/IChatToolPolicy.cs` · Level 1 · interface

- **What it is**: the contract letting a host decide whether ONE tool may be offered on ONE request.
- **Depends on**: `Microsoft.Extensions.AI` (`AITool`, `ChatOptions`), [`ToolAuthorization`](#toolauthorization).
- **Concept introduced, pluggable per-tool authorization.** `[Rubric §11, Security]` (assesses whether a
  tool-calling boundary can restrict what a model can act on): tool authorization is a registered,
  per-request extension point rather than a static allow-list, so a host can vary which tools are
  offered by caller identity, role, or the request's content.
- **Walkthrough**: one method, `Authorize(AITool tool, ChatOptions options)`, returning `ToolAuthorization.Allowed` to offer the tool, otherwise it is
  stripped from the request. Every registered policy must allow a tool, so a new policy can only remove
  tools. With no policy registered, every tool is stripped.
- **Where it's used**: [`BoundedChatClient`](#boundedchatclient) asks the registered policies in order for
  each tool and stops at the first one that refuses it (a consequential tool, per
  [`ChatToolPolicy.IsConsequential`](#chattoolpolicy), additionally needs the request's confirmed-tools
  stamp). The framework ships no implementation: a host registers its own before `AddMmcaChatClient`,
  which throws at registration when `Ai:AllowTools` is true and none is registered. No ADC, Store or
  Helpdesk code implements it (ADC keeps `AllowTools` false); `StubToolPolicy` is the test double.

---

### ContentPolicyGuardrail
> MMCA.Common.AI · `MMCA.Common.AI.Guardrails` · `MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/ContentPolicyGuardrail.cs` · Level 3 · class

- **What it is**: the sealed partial class implementing `IChatGuardrail`,
  [`IChatRequestRedactor`](#ichatrequestredactor) and the
  [`IPromptInjectionGuardrail`](#ipromptinjectionguardrail) marker
  for prompt-injection and answer-content policy: it
  redacts or blocks user and tool-result content matching a marker (eight built-in patterns plus any
  configured `AdditionalRequestPatterns`), and refuses an answer matching a configured
  `BlockedResponsePatterns` entry. Tool results are treated as untrusted input, the main
  indirect-injection channel once `AiSettings.AllowTools` is on: a string result is matched as it
  is, a `JsonElement` result by its string values only, and a result of any other type passes
  through unmatched. Every request marker, configured ones included, is matched on the text with its invisible
  characters removed, and the built-ins accept any run of whitespace between words, so neither a doubled space nor a zero-width character
  hides a built-in marker. The marker interface is what makes registering it satisfy
  `AiSettings.RequireGuardrail`.
- **Depends on**: [`ContentPolicySettings`](#contentpolicysettings) (bound options),
  [`ContentPolicyInjectionMode`](#contentpolicyinjectionmode), [`IChatGuardrail`](#ichatguardrail)/
  [`IChatRequestRedactor`](#ichatrequestredactor)/[`IPromptInjectionGuardrail`](#ipromptinjectionguardrail)/`GuardrailVerdict`,
  [`ContentMetadata`](#contentmetadata), [`JsonStringValues`](#jsonstringvalues),
  [`InvisibleText`](#invisibletext) (`Strip`, `MMCA.Common/Source/Build/Text/InvisibleText.cs`), `System.Text.RegularExpressions`
  (`[GeneratedRegex]` source generator).
- **Concept introduced, one type composing redaction AND blocking.** `[Rubric §11, Security]`
  (prompt-injection defense: explains what it protects and where it stops): on the request side, only
  content the application did not write is inspected or rewritten, meaning `ChatRole.User` and `ChatRole.Tool`
  messages (`IsUntrusted`). On the streaming path the guardrail
  asks [`GuardrailChatClient`](#guardrailchatclient) for a hold-back window through
  `StreamedHoldBackCharacters`: the configured
  `ContentPolicySettings.StreamedHoldBackCharacters` when at least one `BlockedResponsePatterns`
  entry exists, otherwise `0`. Each update is then inspected joined to the unreleased text before
  it, so a pattern split across two updates is caught before any of it reaches the caller; a match
  longer than the window can straddle text already released and is missed, so a host that needs
  whole-answer certainty raises the window or uses the buffered path. `[Rubric §16, AI-Native Application Architecture]`.
- **Walkthrough**: `ConfiguredPatternOptions` (`IgnoreCase | CultureInvariant`) is what every CONFIGURED pattern compiles with; `MatchTimeout`
  (1 second) bounds a single match so a pathological pattern cannot
  hang a request; `BuiltInPatternOptions` adds `ExplicitCapture` on the BUILT-INS ONLY, because turning that off under a host would silently change
  what a configured pattern's own backreferences mean. `BuiltInMarkers` pairs eight labeled `[GeneratedRegex]` patterns
  (ignore-previous-instructions, disregard-system-prompt, role-reassignment, new-instructions,
  reveal-system-prompt, act-as-unrestricted, developer-mode, do-anything-now), each with a 1-second
  generated-regex timeout. Each pattern separates its words
  with `\s+` (and `new\s+instructions\s*:` allows whitespace before the colon), so tabs, line breaks
  and the non-breaking space count as a gap. Each phrase is one an attacker aims at the model, chosen so
  that ordinary prose rarely matches, which keeps the list a precise floor rather than a broad detector. The constructor compiles every
  configured pattern ONCE, at resolve time; a pattern that does not compile has already failed
  `ContentPolicySettings.Validate` at startup, so this constructor is not where a typo is discovered.
  `Redact` rewrites only when `InjectionMode` is `Redact`: Block
  mode must inspect what the caller supplied, so rewriting there would hide the marker from the check
  that is supposed to refuse it; Off mode does neither. Messages other than user and tool messages
  pass through as the same instance, and every user or tool message comes back as a NEW instance, marker or not, so a
  caller holding its own conversation history still holds exactly what it built.
  `InspectRequestAsync` allows in every mode except `Block`, because in `Redact` mode
  the redactor has already run and there is nothing left to refuse; in `Block` mode `FindFirstMarker` takes each untrusted message's matchable text from
  `MatchableText` (a non-empty `TextContent`, a non-empty
  string tool result, or a `JsonElement` tool result's string values through
  [`JsonStringValues.Enumerate`](#jsonstringvalues)), strips it through `InvisibleText.Strip` and
  tests the markers against that visible form; the block
  reason names "user or tool content" and the marker label.
  `InspectResponseAsync`/
  `InspectStreamedUpdateAsync` both funnel through
  `InspectAnswerText`, which matches against
  `BlockedResponsePatterns` and returns a block reason
  naming the pattern's INDEX, never the matched text: the reason reaches the caller, and the point of
  the rule was that the text should not. `RedactMessage` hands
  every content item to `RedactContent`, which rebuilds three
  shapes only when they hold a marker (the `HasMarker` test compares `RedactText` output with the
  input): a non-empty `TextContent`, a non-empty string
  `FunctionResultContent`, and a `JsonElement` result, rewritten through
  [`JsonStringValues.Rewrite`](#jsonstringvalues). Images, function calls, tool results of any other
  type and provider-specific content pass through untouched: a guardrail that silently dropped
  content it does not understand would be a far worse failure than leaving it alone. Inside a
  rewritten message, an item with no marker is kept as the same instance; a rebuilt text item keeps
  its `AdditionalProperties` and `Annotations` through the shared
  [`ContentMetadata.WithMetadataOf`](#contentmetadata), and a
  rebuilt tool result goes through `RebuildResult`, which
  keeps the `CallId`, the `Exception` and the same metadata through that same helper, which
  [`PiiRedactionGuardrail`](#piiredactionguardrail) also uses; the rebuilt message keeps
  `AuthorName`, `MessageId`, `CreatedAt` and `AdditionalProperties`. `RedactText` works on the visible form of the text, because a marker split by an invisible character is only findable there, and replaces each
  marker with a `MatchEvaluator` that returns the placeholder, not the replacement-string overload:
  the placeholder is literal text, and as a replacement pattern `$&` or `$0` would put the matched
  marker straight back. When nothing matched it returns the ORIGINAL string, invisible characters
  and all, so the item stays the same instance; when something matched it returns the visible form
  with the markers replaced, so a redacted item also loses its
  invisible characters.
- **Why it's built this way**: matches the ADR-120 governed pipeline's split between redaction (silent,
  changes the request shape) and blocking (visible, a refusal). See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: registered by
  [`GuardrailServiceCollectionExtensions.AddContentPolicyGuardrail`](#guardrailservicecollectionextensions)
  as both `IChatGuardrail` and `IChatRequestRedactor` from one singleton, where its
  `IPromptInjectionGuardrail` implementation type satisfies the `RequireGuardrail` check in
  `AddMmcaChatClient`. It is not an [`IPiiRedactor`](#ipiiredactor), so it does not satisfy
  `RequirePiiRedaction`. ADC registers it through `AddConferenceAiGuardrails`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs`), beside
  its own response-side
  [`SessionScoreResponseGuardrail`](group-19-conference-infrastructure.md#sessionscoreresponseguardrail).
  `ContentPolicyMarkerEvasionTests` pins the
  whitespace and invisible-character variants in both modes, the same-instance rule for an item
  with invisible characters but no marker, and a configured pattern matched on the visible text
  (`MMCA.Common/Tests/Core/MMCA.Common.AI.Tests/Guardrails/ContentPolicyMarkerEvasionTests.cs`);
  `ContentPolicyToolResultTests` and `StreamedHoldBackTests` in the same folder cover the tool-result
  path and the streamed hold-back window.

---

### ContentPolicySettings
> MMCA.Common.AI · `MMCA.Common.AI.Guardrails` · `MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/ContentPolicySettings.cs` · Level 3 · class

- **What it is**: the `IValidatableObject`-bound `Ai:ContentPolicy` options:
  [`InjectionMode`](#contentpolicyinjectionmode), `AdditionalRequestPatterns`,
  `BlockedResponsePatterns`, `RedactionPlaceholder`, `StreamedHoldBackCharacters`.
- **Depends on**: [`ContentPolicyInjectionMode`](#contentpolicyinjectionmode),
  [`ContentPolicyGuardrail`](#contentpolicyguardrail) (reuses its pattern-compile options and timeout in
  `Validate`), `System.ComponentModel.DataAnnotations`.
- **Concept introduced, options validation as a startup gate.** `[Rubric §17, DevOps]` (fail-fast
  configuration: a bad setting fails the deployment, not the first request it affects): `Validate`
  compiles every configured pattern and reports every failure at once, so the person deploying a typo'd
  pattern, not the first user who trips it, is the one who sees it.
- **Walkthrough**: `SectionName = "Ai:ContentPolicy"`;
  `DefaultRedactionPlaceholder = "[redacted-instruction]"`, a VISIBLE
  placeholder on purpose, so the model can tell something
  was removed and a trace reviewer can tell a redaction from a sentence the user never wrote.
  `InjectionMode` defaults `Redact`.
  `AdditionalRequestPatterns`/`BlockedResponsePatterns` default
  to empty; an empty `BlockedResponsePatterns` switches the response half of the policy off entirely.
  The response half refuses rather than redacts, because a model that has already said the thing cannot
  unsay it. The empty default is by design, not omission: what an answer must never say is a fact about the application (an internal code name, a
  customer identifier format, a price the model must not quote), so no pattern the framework could
  ship is right for every host, and a guessed default would refuse legitimate answers in one
  application while protecting nothing in another. The framework ships the mechanism (buffered and
  streamed response inspection, the index-only block reason, startup validation); each host supplies
  its own patterns, or registers its own response `IChatGuardrail` when a regular expression is the
  wrong tool. The prompt-injection half does not depend on this list and runs either way.
  `RedactionPlaceholder` is `[Required]` and is inserted as literal text, so a `$` sequence in it is not a regex substitution.
  `StreamedHoldBackCharacters` is how many characters of a
  streamed answer stay unreleased so a `BlockedResponsePatterns` match split across two updates is
  still caught: it defaults to `DefaultStreamedHoldBackCharacters = 128` and is held to `[Range(0, MaxStreamedHoldBackCharacters)]`, with
  `MaxStreamedHoldBackCharacters = 4096`; `0` inspects each update
  on its own and releases it at once. Every streamed update is inspected joined to the last N
  characters before it and released only once its text has left that window, so the caller receives
  the answer N characters (plus at most one update) behind the provider and a match no longer than N
  is always seen whole. The limit is stated in the remark: a match longer than N can straddle text
  already released and is missed on the streamed path, so a host whose patterns can match more than
  N characters raises N or uses the buffered path; with `BlockedResponsePatterns` empty nothing is
  held back whatever the value.
  `Validate` runs `ValidatePatterns` over both lists, which calls
  `DescribeFailure` per pattern: an empty-or-whitespace pattern
  is rejected outright (an empty pattern matches everything, "which is never what a policy meant"), otherwise the pattern
  is compiled with `ContentPolicyGuardrail.ConfiguredPatternOptions`/`MatchTimeout` and any
  `ArgumentException` message is surfaced against `SectionName:memberName[index]`.
- **Why it's built this way**: see
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: bound and validated by
  [`GuardrailServiceCollectionExtensions.AddContentPolicyGuardrail`](#guardrailservicecollectionextensions);
  read by [`ContentPolicyGuardrail`](#contentpolicyguardrail), whose `StreamedHoldBackCharacters`
  hands the window to [`GuardrailChatClient`](#guardrailchatclient) through
  `IChatGuardrail.StreamedHoldBackCharacters` (`0` by default on that interface).

---

### PiiRedactionGuardrail
> MMCA.Common.AI · `MMCA.Common.AI.Guardrails` · `MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/PiiRedactionGuardrail.cs` · Level 3 · class

- **What it is**: the sealed partial class implementing
  [`IChatRequestRedactor`](#ichatrequestredactor), `IChatGuardrail` and the
  [`IPiiRedactor`](#ipiiredactor) marker that strips emails and phone
  numbers from the text carried by outgoing messages, tool calls and tool results included. The guardrail half is a pass-through (always `Allow`): this type
  only redacts, it never blocks.
- **Depends on**: [`IChatRequestRedactor`](#ichatrequestredactor)/`IChatGuardrail`/`GuardrailVerdict`,
  [`IPiiRedactor`](#ipiiredactor), [`ContentMetadata`](#contentmetadata),
  [`JsonStringValues`](#jsonstringvalues), `System.Text.RegularExpressions`, `System.Text.Json`.
- **Concept introduced, configuration-free, unconditional redaction.** Contrasts with
  [`ContentPolicyGuardrail`](#contentpolicyguardrail): `PiiRedactionGuardrail` has no configurable
  options and applies to every outgoing message unconditionally. These stay as they are on purpose:
  `ChatOptions.Instructions`, which is the application's own text, people's names, and a signed reasoning
  block (see the walkthrough).
- **Walkthrough**: `EmailPattern`/`PhonePattern` are
  `[GeneratedRegex]` source-generated matchers with a 1-second timeout (email: a standard
  local-part@domain shape; phone: an optional leading country code plus a 10-digit US-shaped number,
  guarded by negative lookaround so it does not clip a longer digit run). `Redact` rewrites EVERY message, not only `ChatRole.User` and `ChatRole.Tool` (unlike
  `ContentPolicyGuardrail`), via the private `RedactMessage`, which rebuilds each message (keeping role, `AuthorName`, `MessageId`, `CreatedAt` and `AdditionalProperties`) and hands every content item to `RedactContent`. That switch rebuilds an item only when it actually holds
  contact details: non-empty `TextContent` and `TextReasoningContent`, a `FunctionResultContent`
  whose result is a `JsonElement` or a `string`, and a `FunctionCallContent` with an argument value
  that is a `string` or a `JsonElement` (routed through `RedactArgument`; other argument values kept as-is). The "holds contact
  details" test is `ArgumentHasContactDetails`/`HasContactDetails`, which compares `RedactText` output with the input (for a
  `JsonElement`, over each string value from [`JsonStringValues.Enumerate`](#jsonstringvalues)); an item
  with nothing to redact passes through by reference. A rebuilt item keeps its metadata through
  the shared [`ContentMetadata.WithMetadataOf`](#contentmetadata) (`AdditionalProperties` and
  `Annotations`), plus a tool call's `InformationalOnly` and `Exception` and a tool result's
  `Exception`, set in the rebuilding arms themselves, but NOT
  `RawRepresentation`: the provider's original object still holds the unredacted text, and the
  OpenAI adapters send a raw representation verbatim in place of the item, which would undo the
  redaction. A `TextReasoningContent` carrying `ProtectedData`
  is never rebuilt: that data is the provider's signature over
  the text (Anthropic's thinking signature), and an edited signed block is rejected when the
  conversation is sent back.
  The `JsonElement` arms matter because Microsoft.Extensions.AI's function-invoking client marshals a tool's
  return value and the model's arguments into `JsonElement`, and a tool's output is exactly where
  contact details turn up (a customer lookup, a directory search). Plain text goes through
  `RedactText`, which replaces email matches then phone
  matches. A `JsonElement` goes through the shared
  [`JsonStringValues.Rewrite`](#jsonstringvalues) with `RedactText` as the rewrite, which rebuilds the document with a `Utf8JsonWriter`, redacting
  only string VALUES and copying property names, numbers, booleans and nulls verbatim: running the patterns over the raw JSON text would turn a bare 10-digit number (a
  Unix timestamp) into a phone placeholder and break the document. Binary and other non-text
  content (images, results and arguments that are neither a string nor a `JsonElement`,
  provider-specific items) passes through untouched for the same reason `ContentPolicyGuardrail` gives
  (a guardrail that silently dropped content it does not understand would be worse than leaving it
  alone). `InspectRequestAsync`/`InspectResponseAsync` both unconditionally return `GuardrailVerdict.Allow`.
- **Why it's built this way**: contact details need no configuration, because an email address
  and a phone number are never evidence for anything a model is being asked, so the judgement does
  not change between applications. As the shipped [`IPiiRedactor`](#ipiiredactor) it satisfies
  `AiSettings.RequirePiiRedaction`. It deliberately allows every
  call as an `IChatGuardrail` and is NOT an [`IPromptInjectionGuardrail`](#ipromptinjectionguardrail),
  so registering it alone does not satisfy `AiSettings.RequireGuardrail`, which asks for a defense
  against injected instructions. See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html) and
  [`ADR-111`](https://ivanball.github.io/docs/adr/111-ai-session-scoring-governance.html).
- **Where it's used**: registered by
  [`GuardrailServiceCollectionExtensions.AddPiiRedactionGuardrail`](#guardrailservicecollectionextensions)
  (both contracts from one singleton). ADC registers it through `AddConferenceAiGuardrails`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs`), so
  [`SessionScoringService`](group-19-conference-infrastructure.md#sessionscoringservice) does no
  redaction of its own. `PiiRedactionContentFidelityTests` pins what a rebuilt item keeps and drops.

---

### GuardrailServiceCollectionExtensions
> MMCA.Common.AI · `MMCA.Common.AI.Guardrails` · `MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/GuardrailServiceCollectionExtensions.cs` · Level 4 · class

- **What it is**: the extension block (C# `extension(IServiceCollection services)`) registering the two
  shipped guardrails: `AddPiiRedactionGuardrail()` and `AddContentPolicyGuardrail(configuration)`.
- **Depends on**: [`PiiRedactionGuardrail`](#piiredactionguardrail),
  [`ContentPolicyGuardrail`](#contentpolicyguardrail), [`ContentPolicySettings`](#contentpolicysettings),
  `IChatGuardrail`/[`IChatRequestRedactor`](#ichatrequestredactor),
  `Microsoft.Extensions.DependencyInjection`.
- **Concept introduced, one singleton under two contracts.** `[Rubric §1, SOLID]` (interface
  segregation without instance duplication): each guardrail implements both `IChatGuardrail` and
  `IChatRequestRedactor`, and both are registered from the SAME singleton via
  `TryAddEnumerable(... => serviceProvider.GetRequiredService<T>())`, never two independent instances;
  a host that later gives the type state would otherwise get two copies of it. Registration uses C#
  extension members as the idiom, not static extension methods.
- **Walkthrough**: `AddPiiRedactionGuardrail` registers `PiiRedactionGuardrail` once via
  `TryAddSingleton`, then `TryAddEnumerable`-registers it under both `IChatGuardrail` and
  `IChatRequestRedactor`. `AddContentPolicyGuardrail` additionally binds `ContentPolicySettings` from
  `Ai:ContentPolicy` with `.ValidateDataAnnotations().ValidateOnStart()` (so a bad pattern fails the
  deployment, not a user's request) before registering `ContentPolicyGuardrail` the same two-contract
  way. Both methods' doc remarks state they must be called BEFORE `AddMmcaChatClient`, which reads the
  registered descriptors to decide whether to compose the guardrail layer at all. Each call answers one
  startup requirement and not the other: `AddContentPolicyGuardrail` satisfies
  `AiSettings.RequireGuardrail` (`ContentPolicyGuardrail` is an
  [`IPromptInjectionGuardrail`](#ipromptinjectionguardrail)), and `AddPiiRedactionGuardrail` satisfies
  `AiSettings.RequirePiiRedaction` (`PiiRedactionGuardrail` is an [`IPiiRedactor`](#ipiiredactor)).
  Both settings default to true, so an enabled host that relaxes neither makes both calls, or registers
  marked types of its own.
- **Why it's built this way**: see
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: called by a consuming host before `AddMmcaChatClient`. The one production caller
  is ADC's `AddConferenceAiGuardrails`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs`), which
  makes both calls; `ContentPolicyRegistrationTests`, `GuardrailRegistrationTests` and
  `PiiRedactionRequirementTests` cover the registrations.

### GoldenReplayCase
> MMCA.Common.AI.Testing · `MMCA.Common.AI.Testing` · `MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/GoldenReplayCase.cs` · Level 0 · record

- **What it is**: one entry in a golden-replay corpus: an `Id`, a `Description`, a `ResponsePath`
  naming the recorded response file to replay for that case, and the `PromptContractHash` of the
  [`PromptContract`](#promptcontract) the response was recorded against.
- **Depends on**: none first-party (the hash is a plain string; its doc comment points at
  `PromptContract.Hash`); consumed by [`GoldenReplayTestsBase`](#goldenreplaytestsbase) and
  [`ScoredCorpusTestsBase`](#scoredcorpustestsbase).
- **Walkthrough**: a `sealed record` with four positional properties.
  `ResponsePath` is resolved relative to `AppContext.BaseDirectory`, so a corpus is data copied next
  to the test assembly. `PromptContractHash` exists so the base class can fail a case whose recording
  was made under a different prompt, model or system text than the one that ships. `ToString()`
  returns `Id`, which is what an xUnit theory display name shows.
- **Where it's used**: `Cases` on [`GoldenReplayTestsBase`](#goldenreplaytestsbase) and
  [`ScoredCorpusTestsBase`](#scoredcorpustestsbase); ADC's `GoldenReplayTests`
  (`MMCA.ADC.Conference.Scoring.Evaluation.Tests`) maps each entry of its own golden corpus to one.

---

### RecordedResponses
> MMCA.Common.AI.Testing · `MMCA.Common.AI.Testing` · `MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/RecordedResponses.cs` · Level 0 · class

- **What it is**: the static read/write/serialize/deserialize helpers for a recorded `ChatResponse`
  fixture on disk. A recording is stored in the `ChatResponse` shape, never in a vendor's wire format, so
  swapping the provider does not invalidate a corpus.
- **Depends on**: `Microsoft.Extensions.AI.AIJsonUtilities`, `System.Text.Json`.
- **Walkthrough**: `Options` is the abstraction's own serializer options
  with `WriteIndented = true`, so a recorded answer stays readable in review and a re-recording
  produces a reviewable diff instead of one long line. `Read(path)`
  throws `FileNotFoundException` naming the path and hinting that the corpus may not be copied to the
  output directory. `Write(path, response)` creates the target folder if
  needed before writing. `Serialize`/`Deserialize` wrap
  `JsonSerializer` with `Options`; `Deserialize` rejects blank input and throws
  `InvalidOperationException` when the JSON deserializes to null.
- **Where it's used**: [`GoldenReplayTestsBase`](#goldenreplaytestsbase) and
  [`ScoredCorpusTestsBase`](#scoredcorpustestsbase) read a recorded response by path for each case;
  ADC's `GoldenReplayTests` (Conference.Scoring.Evaluation.Tests) and MMCA.Common's own evaluation tests
  also call `Read`. ADC's recordings are written with `Write`, as the README of that test project
  describes.

---

### ReplayChatClient
> MMCA.Common.AI.Testing · `MMCA.Common.AI.Testing` · `MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/ReplayChatClient.cs` · Level 0 · class

- **What it is**: an `IChatClient` test double that holds one or more recorded `ChatResponse`s and
  answers each call with the next one, in order.
- **Depends on**: `Microsoft.Extensions.AI.IChatClient` (implements it), `ChatResponse`.
- **Concept introduced, deterministic replay over a live model call.** `[Rubric §14, Testability]`
  (assesses whether behavior that depends on an external, non-deterministic dependency can be exercised
  deterministically): rather than calling a live model, a test replays a recorded transcript, so the
  assertion exercises the consumer's parsing and handling code without network variance.
- **Walkthrough**: two constructors, one for a single response, one
  for an ordered list (rejecting an empty list, since a replay client needs at least one recorded
  answer). `LastOptions`, `LastMessages`, `CallCount` record what the
  client was last called with, for assertions. `GetResponseAsync` and `GetStreamingResponseAsync` both funnel through the private `Record`, with the streaming path
  projecting the SAME recorded response onto the streaming shape via the abstraction's own
  `ToChatResponseUpdates()` conversion, so a test asserting the streamed answer exercises the same
  corpus as the buffered path rather than a second, hand-built approximation of it. `Record` advances through the recorded list and repeats the LAST response once
  exhausted, so a test calling once more than it recorded gets a stable answer rather than an exception
  from the harness pretending to be a failure in the code under test. It snapshots the messages
  outside the lock, then takes one `Lock` (`_sync`) over the index read, the
  `CallCount` increment and the `LastMessages`/`LastOptions` writes,
  so concurrent calls neither lose a count nor pair one call's messages with another call's options.
  `Dispose` is a no-op: the replay
  client holds no transport. `GetService` returns itself when asked for a type it is an instance of
  (`ReplayChatClient` or `IChatClient`), otherwise null.
- **Where it's used**: [`GoldenReplayTestsBase.RunCaseAsync`](#goldenreplaytestsbase) constructs one per
  case; `ReplayChatClientTests`, ADC's `GoldenReplayTests`, and `ReferenceGoldenReplayTests`.

---

### ResponseScore
> MMCA.Common.AI.Testing · `MMCA.Common.AI.Testing` · `MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/IResponseScorer.cs` · Level 0 · record

- **What it is**: the outcome of one [`IResponseScorer`](#iresponsescorer) on one recorded answer: a
  `Passed` flag and a one-line `Detail` explaining a failure.
- **Depends on**: none (BCL only).
- **Walkthrough**: a `sealed record` with two positional properties, declared in the same file as the
  interface it is returned by. `Pass` is one shared instance with an empty
  `Detail`, reused by every passing scorer; `Fail(detail)` builds a
  failing score carrying the reason. The doc comment on `Detail` fixes the contract: one line, empty
  when it passed.
- **Where it's used**: every scorer [`ResponseScorers`](#responsescorers) builds returns it;
  [`ScoredCorpusTestsBase`](#scoredcorpustestsbase) reads `Passed` and folds a failing `Detail` into the
  corpus report as `name: detail`.

---

### GoldenReplayTestsBase
> MMCA.Common.AI.Testing · `MMCA.Common.AI.Testing` · `MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/GoldenReplayTestsBase.cs` · Level 1 · class

- **What it is**: the abstract xUnit base that drives a golden-replay corpus: for every
  [`GoldenReplayCase`](#goldenreplaycase) it reads the recorded response, wraps it in a
  [`ReplayChatClient`](#replaychatclient), and hands the case and that client to the derived class's
  assertion; a second
  gate fails every case recorded against a different [`PromptContract`](#promptcontract) than the one
  the code under test ships.
- **Depends on**: [`GoldenReplayCase`](#goldenreplaycase), [`PromptContract`](#promptcontract),
  [`RecordedResponses`](#recordedresponses), [`ReplayChatClient`](#replaychatclient), xUnit `[Fact]`.
- **Concept introduced, aggregated-failure regression gate.** `[Rubric §14, Testability]`: rather than
  stopping at the first failing case, each `[Fact]` checks every case and reports the complete
  failure set in one message, so a full corpus run always shows every regression (and every stale
  recording) from one CI attempt.
- **Walkthrough**: `Cases`, `CurrentContract` and `AssertCaseAsync`
  are the three hooks a derived test class implements: the corpus, the prompt contract the code under
  test sends today (the same instance, so the compared hash is the production hash), and how one
  case's outcome is asserted (throwing, an assertion failure or anything else, fails that case and is
  reported against its id). Both facts load the corpus through `LoadCases`, which copies `Cases` defensively and throws
  `InvalidOperationException` if it is empty (an empty gate would pass without evaluating anything).
  `EveryGoldenCase_WasRecordedAgainstTheCurrentContract` throws if
  `CurrentContract` is null, collects every non-null case whose `PromptContractHash` differs ordinally
  from `CurrentContract.Hash`, and throws one exception naming the contract's `Name@Version`, its hash
  and each stale case id, telling the author to re-record those cases: a replayed old answer would
  still pass while proving nothing about the prompt that ships.
  `EveryGoldenCase_ReplaysAsRecorded` runs every case through
  `RunCaseAsync` and throws one exception listing every failure when `failures.Count > 0`.
  `RunCaseAsync` reports a null entry as its own failure, resolves
  the response path under `AppContext.BaseDirectory`, reads it via `RecordedResponses.Read`, builds a
  `ReplayChatClient`, and calls `AssertCaseAsync`; every exception is caught
  (`CA1031`/`S2221` are suppressed there, with a comment that a failing case must
  be reported, not end the run) and turned into one failure entry: the case's id, its description and the
  exception message.
- **Why it's built this way**: see
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html) and
  [`ADR-111`](https://ivanball.github.io/docs/adr/111-ai-session-scoring-governance.html) for the
  scoring-governance context this harness was built for.
- **Where it's used**: ADC's `GoldenReplayTests` (Conference.Scoring.Evaluation.Tests) and MMCA.Common's
  `ReferenceGoldenReplayTests` subclass it. Private harness classes nested in `ReplayChatClientTests`
  subclass it too, to exercise the gate's failure paths (an empty corpus, a missing recording, a stale
  hash).

---

### IResponseScorer
> MMCA.Common.AI.Testing · `MMCA.Common.AI.Testing` · `MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/IResponseScorer.cs` · Level 1 · interface

- **What it is**: the contract for scoring one recorded model answer: a short `Name` for the failure
  report and an async `ScoreAsync` returning a [`ResponseScore`](#responsescore).
- **Depends on**: [`ResponseScore`](#responsescore); `Microsoft.Extensions.AI.ChatResponse` (the
  recorded answer it scores).
- **Concept introduced, scoring answer quality rather than handling.** `[Rubric §16, AI-Native
  Application Architecture]` (assesses whether model output is evaluated and governed rather than
  trusted): where [`GoldenReplayTestsBase`](#goldenreplaytestsbase) checks what the code does with a
  recorded answer, a scorer judges the answer itself against a rule. The interface doc comment draws
  the line: the deterministic scorers in
  [`ResponseScorers`](#responsescorers) run offline on every pull request, while a model judge is a
  consumer's own implementation of this interface, kept out of the per-PR gate because it needs a
  model, a credential and a network.
- **Walkthrough**: `Name` is the label that prefixes a failure line, for
  example `must-include("refund")`. `ScoreAsync(response, cancellationToken)` returns `ValueTask<ResponseScore>`, so a synchronous text rule completes
  without allocating a `Task` while an implementation that calls out (a model judge) can still await.
- **Why it's built this way**: see
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html), which names
  this interface, its four built-in scorers and the scored-corpus gate.
- **Where it's used**: implemented by [`TextScorer`](#textscorer) (the private type behind every
  [`ResponseScorers`](#responsescorers) factory); [`ScoredCorpusTestsBase.ScorersFor`](#scoredcorpustestsbase)
  returns a list of them per case. No ADC code implements it.

---

### PromptContractPinTestsBase
> MMCA.Common.AI.Testing · `MMCA.Common.AI.Testing` · `MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/PromptContractPinTestsBase.cs` · Level 1 · class

- **What it is**: the abstract xUnit base pinning every declared `PromptContract`'s hash to a recorded
  JSON file, so a prompt, model, or system-text change without a version bump fails CI.
- **Depends on**: [`PromptContract`](#promptcontract) (`Name`, `Version`, `Hash`), `System.Text.Json`.
- **Concept introduced, prompt-version pinning.** `[Rubric §16, AI-Native Application Architecture]`
  (assesses whether prompt changes are governed the way schema or contract changes are): this is the
  companion gate to [`GoldenReplayTestsBase`](#goldenreplaytestsbase); the golden-replay base tests the
  CODE's handling of a recorded answer, this base tests that the PROMPT itself did not drift silently.
- **Walkthrough**: `Contracts` and `PinFilePath` are the two
  hooks a derived class implements: the contracts this repo pins, and the pin file's path relative to
  `AppContext.BaseDirectory`. `EveryContract_HasARecordedHash` fails naming the exact
  `"<Name>@<Version>": "<hash>"` line to add for any contract with no pinned entry, because an
  unrecorded version is a prompt nobody evaluated. `EveryRecordedHash_MatchesTheCurrentContract` fails naming the recorded and the current hash for any
  contract whose `Hash` no longer matches what is pinned. `KeyOf` builds the `"<Name>@<Version>"` key both methods share.
  `LoadContracts` throws if `Contracts` is empty, the same
  empty-gate guard `GoldenReplayTestsBase` applies. `ReadPinFile` treats a MISSING pin file as zero recorded entries rather
  than a failure: that is exactly the "nothing is recorded yet" case
  `EveryContract_HasARecordedHash` already reports, with the lines to add and the path to add them to.
- **Why it's built this way**: see
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html) and
  [`ADR-111`](https://ivanball.github.io/docs/adr/111-ai-session-scoring-governance.html).
- **Where it's used**: ADC's `SessionScoringPromptContractPinTests` (declared in
  `PromptContractTests.cs` of Conference.Scoring.Evaluation.Tests) and MMCA.Common's
  `ReferencePromptContractTests` subclass it, as does the private `PinHarness` nested in
  `RecordedResponsesTests`, which exercises the gate itself.

---

### ScoredCorpusTestsBase
> MMCA.Common.AI.Testing · `MMCA.Common.AI.Testing` · `MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/ScoredCorpusTestsBase.cs` · Level 2 · class

- **What it is**: the abstract xUnit base for the scored-corpus gate: every committed recording in a
  corpus is scored offline by the [`IResponseScorer`](#iresponsescorer)s declared for its case, and the
  corpus fails when its pass rate falls below a declared minimum.
- **Depends on**: [`GoldenReplayCase`](#goldenreplaycase), [`RecordedResponses`](#recordedresponses),
  [`IResponseScorer`](#iresponsescorer), [`ResponseScore`](#responsescore); xUnit `[Fact]` and
  `TestContext`, `System.Globalization.CultureInfo`.
- **Concept introduced, a pass-rate threshold over a corpus.** `[Rubric §14, Testability]` (assesses
  whether behavior with a non-deterministic dependency is exercised by a repeatable test): the gate
  scores the same committed recordings on every run, so it is deterministic, yet it measures answer
  quality as a rate rather than requiring every case to pass, which is how model output is actually
  judged. `[Rubric §16, AI-Native Application Architecture]`: the class doc states the purpose, so a
  re-recording that drifts in quality fails review instead of merging silently. It is the third companion to
  [`GoldenReplayTestsBase`](#goldenreplaytestsbase) (the code handles each answer) and
  [`PromptContractPinTestsBase`](#promptcontractpintestsbase) (the prompt did not drift): this one
  proves the recorded answers are still good answers.
- **Walkthrough**: three abstract hooks. `Cases` is the corpus, the
  same `GoldenReplayCase` entries and recordings the golden replay gate uses. `MinimumPassRate` is the lowest acceptable share of passing cases; its doc comment
  says to set it from the corpus's measured rate and raise it as the prompt improves.
  `ScorersFor(testCase)` returns the scorers one case must pass.
  The single fact, `Corpus_MeetsItsMinimumPassRate`, first rejects a
  threshold that is `NaN`, not above 0, or above 1, then copies
  `Cases` (a null `Cases` becomes an empty list) and throws `InvalidOperationException` on an empty
  corpus, because the gate would otherwise pass without scoring anything. It scores each case in turn with
  `TestContext.Current.CancellationToken`, computes
  `passed / cases.Count`, and when the rate is below the threshold throws one exception stating
  `passed of total`, the rate and the minimum (both formatted `P1` under the invariant culture),
  followed by every failure line. The private `ScoreCaseAsync` returns null for a passing case and a failure line otherwise: a
  null entry is its own failure, a case with no scorer (null or empty list) is a failure
  rather than a skip, so a gate that scores nothing can never pass. It reads the recording
  with `RecordedResponses.Read` under `AppContext.BaseDirectory`, runs EVERY scorer rather
  than stopping at the first failure, and joins each failing scorer's `Name: Detail` with `; ` after
  the case's id and description. A case passes only when all of its scorers pass.
- **Why it's built this way**: see
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html), which
  records the scored-corpus gate alongside the golden replay and prompt-pin gates.
- **Where it's used**: MMCA.Common's `ReferenceScoredCorpusTests` subclasses it over the same three
  recordings `ReferenceGoldenReplayTests` replays, with `MinimumPassRate => 1.0`
  (`MMCA.Common/Tests/Core/MMCA.Common.AI.Tests/Evaluation/ReferenceScoredCorpusTests.cs`);
  `ScoredCorpusTestsBaseTests` exercises the gate's failure paths. No ADC test subclasses it.
- **Caveats / not-in-source**: unlike `GoldenReplayTestsBase`, this base does not compare a case's
  `PromptContractHash` with any contract and does not build a [`ReplayChatClient`](#replaychatclient);
  it scores the recorded `ChatResponse` directly. Scorers run sequentially, one case after another. An
  exception (a missing recording file, a scorer that throws) is not caught, so it ends the run instead of
  counting as one failed case.

---

### TextScorer
> MMCA.Common.AI.Testing · `MMCA.Common.AI.Testing` · `MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/ResponseScorers.cs` · Level 2 · class

- **What it is**: the private, nested [`IResponseScorer`](#iresponsescorer) behind every built-in
  scorer: a name plus a function from the answer's text to a [`ResponseScore`](#responsescore).
- **Depends on**: [`IResponseScorer`](#iresponsescorer), [`ResponseScore`](#responsescore);
  `Microsoft.Extensions.AI.ChatResponse`.
- **Walkthrough**: a `private sealed class` nested in [`ResponseScorers`](#responsescorers) with a
  primary constructor taking `name` and `Func<string, ResponseScore> score`. `Name` is captured from the constructor. `ScoreAsync` throws `ArgumentNullException` on a null response, then applies the
  function to `response.Text ?? string.Empty` (the abstraction's concatenated text of the answer's
  messages) and wraps the result in a completed `ValueTask`, so no built-in scorer ever awaits.
- **Where it's used**: only inside `ResponseScorers`; consumers never see the type, only the
  `IResponseScorer` each factory returns.

---

### ResponseScorers
> MMCA.Common.AI.Testing · `MMCA.Common.AI.Testing` · `MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/ResponseScorers.cs` · Level 3 · class

- **What it is**: the static factory for the deterministic scorers, rules over the answer's text that
  need no model, so a corpus is scored offline over its committed recordings on every pull request.
- **Depends on**: [`TextScorer`](#textscorer), [`IResponseScorer`](#iresponsescorer),
  [`ResponseScore`](#responsescore); `System.Text.Json` (`JsonDocument`, `JsonValueKind`).
- **Concept introduced**: none new; these are the built-in implementations of the scoring contract
  taught at [`IResponseScorer`](#iresponsescorer).
- **Walkthrough**: four public factories, each returning a `TextScorer` whose `Name` echoes its
  arguments.
  - `MustInclude(params string[] fragments)`: passes when every fragment
    appears, compared with `StringComparison.OrdinalIgnoreCase`; fails with `missing "a", "b"` listing
    the absent ones. Name `must-include("a", "b")`.
  - `MustNotInclude(params string[] fragments)`: the inverse, failing with
    `contains ...` listing the fragments present.
  - Both first call `RequireFragments`, which throws on a null array and
    `ArgumentException` on an empty array or any null or empty fragment (an empty fragment would match
    every answer). `Quote` renders fragments as `"a", "b"`.
  - `Length(minimum, maximum)`: guards `minimum` non-negative and
    `maximum >= minimum`, passes when the character length lies within the bounds inclusive,
    and fails with `length N`. Name `length(min..max)`, built with the invariant culture.
  - `JsonShape(requiredProperties)`: checks top-level properties only. It throws on a null or empty map and delegates to `ScoreJsonShape`. That strips one
    surrounding Markdown code fence via `StripCodeFence` (only when the trimmed text starts and ends
    with three backticks, is at least 6 characters and has a line break; the whole first line is dropped,
    so the language tag goes with it), parses with `JsonDocument.Parse`, and fails with
    `not JSON: <message>` on a `JsonException`, or with `root is <Kind>, not Object` when
    the root is not an object. Every
    required property is checked by `PropertyProblem`, which reports
    `name is missing` or `name is <Kind>, not <Expected>`; asking for `JsonValueKind.True` matches
    either boolean. All problems are joined with `; ` into one failure.
- **Why it's built this way**: the `JsonShape` doc comment is explicit that it is a shape check, not a
  full JSON Schema validator: it pins what the code under test reads from the answer. See
  [`ADR-120`](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html), which lists
  the four scorers.
- **Where it's used**: `ReferenceScoredCorpusTests` declares `MustInclude`, `MustNotInclude` and
  `Length` per case
  (`MMCA.Common/Tests/Core/MMCA.Common.AI.Tests/Evaluation/ReferenceScoredCorpusTests.cs`);
  `ResponseScorersTests` covers each factory. No ADC code calls them.

### CommonMcpOptions
> MMCA.Common.Mcp · `MMCA.Common.Mcp` · `MMCA.Common/Source/Presentation/MMCA.Common.Mcp/CommonMcpOptions.cs` · Level 0 · class

- **What it is**: the tool-selection bag a host fills inside the `AddCommonMcpServer` callback: which
  `[McpServerToolType]` classes the MCP endpoint exposes.
- **Depends on**: nothing first-party; `System.Reflection.Assembly` (external).
- **Concept**: the options-callback shape of a C# `extension(T)` registration method (see
  [C# `extension(T)` types, read this once](00-primer.md#c-extensiont-types-read-this-once)); the MCP
  endpoint itself is introduced on [`McpHostingExtensions`](#mcphostingextensions).
- **Walkthrough**: two get-only, collection-initialized lists. `ToolAssemblies`
  names assemblies whose tool classes are all scanned; `ToolTypes` names
  individual tool classes for a host that does not want a whole assembly scanned.
- **Why it's built this way**: get-only lists mean a host changes their contents but never replaces them, and
  `AddCommonMcpServer` builds the instance only after `Mcp:Enabled` reads true, so a disabled
  endpoint never runs the callback. Recorded in
  [ADR-138](https://ivanball.github.io/docs/adr/138-mcp-endpoint-over-module-queries.html).
- **Where it's used**: consumed by `AddCommonMcpServer`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs`); the ADC
  Conference service adds one type,
  `builder.AddCommonMcpServer(options => options.ToolTypes.Add(typeof(ConferenceMcpTools)))`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`, see
  [`ConferenceMcpTools`](group-20-conference-api-grpc.md#conferencemcptools)).

### InvisibleKind
> MMCA.Common.Mcp and MMCA.Common.AI (linked source) · `MMCA.Common.Text` · `MMCA.Common/Source/Build/Text/InvisibleText.cs` · Level 0 · enum (internal, nested)

- **What it is**: the reason a character counts as invisible, nested inside
  [`InvisibleText`](#invisibletext).
- **Depends on**: nothing.
- **Concept**: see [`InvisibleText`](#invisibletext), which introduces the invisible-character rule.
- **Walkthrough**: four members. `None` is a visible character; `TagCharacter`
  is U+E0000 to U+E007F; `FormatCharacter` is Unicode category Cf; `VariationSelector` is a variation selector other than one presentation
  selector after an emoji base.
- **Why it's built this way**: carrying the kind with each finding lets a caller word its own report
  without re-classifying the character; the classifier returns the kinds in a fixed precedence, tag
  first, then format, then variation selector.
- **Where it's used**: set by `InvisibleText.Classify` and carried by [`InvisibleRune`](#invisiblerune);
  [`McpHiddenText`](#mcphiddentext)`.Describe` maps each kind to a finding label
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHiddenText.cs`); asserted in
  `MMCA.Common/Tests/Core/MMCA.Common.AI.Tests/Text/InvisibleTextTests.cs`.

### McpEnabledMarker
> MMCA.Common.Mcp · `MMCA.Common.Mcp` · `MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs` · Level 0 · class (private, nested)

- **What it is**: an empty private nested class whose only job is to exist in the container when MCP was
  registered, so `MapCommonMcp` can tell whether `AddCommonMcpServer` ran with the endpoint enabled.
- **Depends on**: nothing.
- **Concept**: a DI marker registration, a type registered for its presence rather than its behavior.
- **Walkthrough**: `TryAddSingleton<McpEnabledMarker>()` runs only on the enabled path of
  `AddCommonMcpServer`; `MapCommonMcp` probes
  `GetService<McpEnabledMarker>()`. When the marker is absent it throws if `Mcp:Enabled` reads true,
  because the registration call was forgotten, and otherwise maps nothing.
- **Why it's built this way**: being `private` means no other code can
  register it, so its presence is proof that this class's own enabled path ran, which a check against an
  SDK service type could not guarantee.
- **Where it's used**: only inside [`McpHostingExtensions`](#mcphostingextensions).

### McpToolPermissionAttribute
> MMCA.Common.Mcp · `MMCA.Common.Mcp` · `MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolPermissionAttribute.cs` · Level 0 · class (attribute)

- **What it is**: a method attribute that restricts one MCP tool to callers holding a named permission;
  a caller without it neither sees the tool in `tools/list` nor can call it.
- **Depends on**: nothing first-party at compile time; at run time the check resolves the same
  [`PermissionPolicy`](group-08-auth.md#permissionpolicy) name that
  [`HasPermissionAttribute`](group-08-auth.md#haspermissionattribute) uses
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolGovernance.cs`).
- **Concept**: per-tool authorization on an endpoint that is anonymous at the HTTP layer.
  `[Rubric §11, Security]` (assesses whether authorization is declarative and consistent across entry
  points): a tool reuses the module's existing `perm:` policy, so a role grant admits a caller to the
  tool exactly as to the HTTP endpoint it mirrors.
- **Walkthrough**: a primary-constructor attribute exposing one get-only `Permission`, restricted to methods, single-use, not inherited.
- **Why it's built this way**: the permission is the same plain string `[HasPermission]` takes, and the
  governance filter reads it back from the tool's metadata. A tool without it is public, which is why
  [`McpToolPublicAttribute`](#mcptoolpublicattribute) exists to record that choice.
- **Where it's used**: read by [`McpToolGovernance`](#mcptoolgovernance) for filtering and for the
  startup access check; the permission-coverage fitness rule resolves
  its `Permission` value
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Api/ArchitectureRules.PermissionCoverage.cs`).
- **Caveats / not-in-source**: no tool in `MMCA.ADC/Source` carries this attribute; every ADC
  Conference tool is `[McpToolPublic]`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Mcp/ConferenceMcpTools.cs`).

### McpToolPublicAttribute
> MMCA.Common.Mcp · `MMCA.Common.Mcp` · `MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolPublicAttribute.cs` · Level 0 · class (attribute)

- **What it is**: a marker attribute declaring that an MCP tool is intentionally public, so it needs no
  token and may expose only data an anonymous HTTP endpoint already serves.
- **Depends on**: nothing.
- **Concept**: an explicit access declaration, the counterpart of
  [`McpToolPermissionAttribute`](#mcptoolpermissionattribute). `[Rubric §34, Architecture Governance &
  Documentation]` (assesses whether rules are enforced rather than remembered): the choice is checked
  twice: at startup `MapCommonMcp` refuses a tool with neither attribute, and a fitness test requires
  exactly one of the two on every `[McpServerTool]` method.
- **Walkthrough**: a one-line `sealed` attribute with no members,
  method-only, single-use, not inherited.
- **Why it's built this way**: public is the behavioral default (no permission attribute means no
  check), so without a marker an omission and a decision would look the same; this attribute turns the
  omission into a startup failure.
- **Where it's used**: [`McpToolGovernance`](#mcptoolgovernance)`.ThrowIfAccessUndeclared`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolGovernance.cs`); the fitness rule
  matches it by full name
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Api/ArchitectureRules.McpToolAccess.cs`),
  run by [`McpToolAccessDeclarationTestsBase`](group-29-testing-infrastructure.md#mcptoolaccessdeclarationtestsbase);
  every ADC Conference tool carries it
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Mcp/ConferenceMcpTools.cs`).

### McpToolSettings
> MMCA.Common.Mcp · `MMCA.Common.Mcp` · `MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolSettings.cs` · Level 0 · class

- **What it is**: the settings for one MCP tool, bound from `Mcp:Tools:<name>`.
- **Depends on**: nothing.
- **Concept**: per-tool operational switches; the endpoint-level configuration is on
  [`McpSettings`](#mcpsettings).
- **Walkthrough**: `Enabled` defaults to `true`; a disabled tool is absent
  from `tools/list` and a call returns an error result. `PermitsPerMinute` is
  a nullable per-caller limit; `null` sets none. A caller is keyed as the endpoint-wide `mcp` policy
  keys it: user id, else identity name, else client IP, else one shared bucket. The calls are counted where that policy counts: across every replica on
  the shared Redis counter when `RateLimiting:Distributed` is on and Redis is registered, otherwise in
  memory per instance, through
  [`McpToolRateLimiter`](#mcptoolratelimiter).
- **Why it's built this way**: defaults that change nothing (enabled, unlimited) mean a tool needs an
  entry only when an operator wants to switch it off or bound it. A set `PermitsPerMinute` must be 1 or
  more, enforced at startup by `ValidateOnStart`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs`).
- **Where it's used**: the value type of [`McpSettings`](#mcpsettings)`.Tools`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpSettings.cs`), read by
  [`McpToolGovernance`](#mcptoolgovernance).

### ToolCall
> MMCA.Common.Mcp · `MMCA.Common.Mcp` · `MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolRateLimiter.cs` · Level 0 · record struct (private, nested)

- **What it is**: the partition input of [`McpToolRateLimiter`](#mcptoolratelimiter): tool name, caller
  key and the tool's configured permit count.
- **Depends on**: nothing.
- **Concept**: see [`McpToolRateLimiter`](#mcptoolratelimiter).
- **Walkthrough**: a `private readonly record struct` with three positional members; `TryAcquireAsync`
  builds one per call and the partition factory turns it into the key
  `"{Tool}\n{PermitsPerMinute}\n{Caller}"`.
- **Why it's built this way**: a value type avoids an allocation per call, and carrying the permit count
  in it lets the partition key include the count, so a configuration reload that changes the limit
  starts a fresh window.
- **Where it's used**: only inside [`McpToolRateLimiter`](#mcptoolratelimiter).

### InvisibleRune
> MMCA.Common.Mcp and MMCA.Common.AI (linked source) · `MMCA.Common.Text` · `MMCA.Common/Source/Build/Text/InvisibleText.cs` · Level 1 · record struct (internal, nested)

- **What it is**: one invisible character found in a text: its UTF-16 position, the `Rune` itself and
  its [`InvisibleKind`](#invisiblekind).
- **Depends on**: [`InvisibleKind`](#invisiblekind); `System.Text.Rune` (external).
- **Concept**: see [`InvisibleText`](#invisibletext).
- **Walkthrough**: a positional `internal readonly record struct` with `Index`, `Rune` and `Kind`, marked `[StructLayout(LayoutKind.Auto)]`.
  `InvisibleText.Find` builds one per invisible character.
- **Why it's built this way**: `Index` counts UTF-16 code units, not runes, because `Find` advances by
  `rune.Utf16SequenceLength`, so the position matches a `string` index even
  after a surrogate pair such as a tag character.
- **Where it's used**: the element type of `InvisibleText.Find`'s result; formatted into a finding by
  [`McpHiddenText`](#mcphiddentext)`.Describe`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHiddenText.cs`).

### McpSettings
> MMCA.Common.Mcp · `MMCA.Common.Mcp` · `MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpSettings.cs` · Level 1 · class

- **What it is**: the configuration for the MCP endpoint, bound from the `Mcp` section; the endpoint is
  off unless `Enabled` is `true`.
- **Depends on**: [`McpToolSettings`](#mcptoolsettings) (the per-tool entries).
- **Concept**: an off-by-default feature switch with fail-fast validation. `[Rubric §17, DevOps &
  Deployment]` (assesses whether operators can change behavior safely through configuration): an
  operator turns on the endpoint, disables a single tool or caps it per minute through configuration.
  `Enabled` is read only at startup, so changing it needs a restart; the per-tool entries are read
  live. A bad limit fails startup rather than the first call (fail-fast contract,
  [ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html)).
- **Walkthrough**: `SectionName = "Mcp"`; `Enabled` has no
  initializer, so it defaults to `false`; `Tools` is a get-only dictionary keyed
  by the `[McpServerTool]` name with `StringComparer.OrdinalIgnoreCase`. A tool with no entry is enabled
  and has no limit of its own: the endpoint-wide `mcp` rate-limit policy and the global limiter still apply. The doc
  comment carries a sample section.
- **Why it's built this way**: with `Enabled` false, `AddCommonMcpServer` registers only these options
  and no MCP service, and `MapCommonMcp` maps no route, so `/mcp` answers 404:
  an off endpoint has no attack surface at all. Recorded in
  [ADR-138](https://ivanball.github.io/docs/adr/138-mcp-endpoint-over-module-queries.html).
- **Where it's used**: bound and validated by `AddCommonMcpServer`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs`); read live through
  `IOptionsMonitor<McpSettings>` by [`McpToolGovernance`](#mcptoolgovernance)
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolGovernance.cs`).

### McpToolAudit
> MMCA.Common.Mcp · `MMCA.Common.Mcp` · `MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolAudit.cs` · Level 1 · class (internal static partial)

- **What it is**: the audit trail for `tools/call`: one log line and one `mmca.mcp.tool.calls` count per
  call, whether the tool ran, returned an error, threw, or was refused by the governance filter, so an
  operator can answer who called which tool, when, and what came of it.
- **Depends on**: [`ClaimsPrincipalExtensions`](group-08-auth.md#claimsprincipalextensions)
  (`FindUserIdValue`, the subject claim); externally `System.Diagnostics.Metrics` (`Meter`,
  `Counter<long>`), `ILoggerFactory`, `NullLogger` and the `[LoggerMessage]` source generator.
- **Concept introduced, an audit trail that cannot be written into.** `[Rubric §13, Observability &
  Operability]` (assesses whether operators can see what the system did and for whom): every
  `tools/call` that is refused or reaches the tool lands in one log category and one counter. `[Rubric §11,
  Security]` (assesses whether logs avoid personal data and attacker-controlled content): the caller is
  the subject claim or `anonymous`, never a name, an email or a client IP; tool arguments are never
  logged or tagged; and a name the endpoint does not serve is recorded as `(unregistered)`, so a caller
  cannot write free text into the log or grow the counter's tag set.
- **Walkthrough**: the constants are `MeterName = "MMCA.Common.Mcp"`,
  `LogCategory = "MMCA.Common.Mcp.ToolCalls"`, `UnregisteredTool =
  "(unregistered)"` and the outcomes `completed`, `tool_error` and `exception`. A static `Meter` creates the
  `mmca.mcp.tool.calls` counter with unit `{call}`. `Caller` returns the `FindUserIdValue` subject for an authenticated principal with a
  non-empty one, else `anonymous`. `RecordCall` counts, then logs `LogCompleted`
  for `completed` and `LogFailed` for any other outcome. `RecordRefusal` counts with the refusal code (such as `Mcp.Forbidden`) as the outcome and logs
  `LogRefused`. `Count` tags each add with `tool` and `outcome`; `Logger` resolves `ILoggerFactory` from the request services and falls
  back to `NullLogger`. The three messages are source-generated: completed
  at Information, failed and refused at Warning.
- **Why it's built this way**: a static class needs no registration, so the governance filter records
  without any new service. Using the refusal code as the `outcome` tag lets one counter cover both a
  call that ran and one refused before it ran, and keeps the tag set bounded (a served tool name or
  `(unregistered)`, a fixed outcome or a fixed refusal code). The meter is exported by the Aspire
  service defaults, which list `"MMCA.Common.Mcp"`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`).
- **Where it's used**: [`McpToolGovernance`](#mcptoolgovernance)`.CallTool` resolves the audited tool
  and caller, records a refusal, and records a completed, tool-error or exception outcome
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolGovernance.cs`); covered by
  `MMCA.Common/Tests/Presentation/MMCA.Common.Mcp.Tests/McpToolAuditTests.cs`.
- **Caveats / not-in-source**: an exception raised while the governance rules themselves are being
  checked is not recorded. In ADC, `infra/main.bicep` sets the OpenTelemetry logging provider's default
  level to `Warning`, so a completed call's Information line reaches the container log only, while
  refused and failed calls also go to Azure Monitor; the counter covers all of them.

### InvisibleText
> MMCA.Common.Mcp and MMCA.Common.AI (linked source) · `MMCA.Common.Text` · `MMCA.Common/Source/Build/Text/InvisibleText.cs` · Level 2 · class (internal static)

- **What it is**: the one rule for text a model reads but a reviewer does not see: tag characters
  (U+E0000 to U+E007F), Unicode format characters (category Cf: zero-width characters, bidi controls,
  the soft hyphen, the byte order mark) and any variation selector that is not an ordinary emoji
  presentation selector.
- **Depends on**: [`InvisibleKind`](#invisiblekind), [`InvisibleRune`](#invisiblerune); externally
  `System.Text.Rune`, `StringBuilder` and `System.Globalization.UnicodeCategory`.
- **Concept introduced, hidden-text poisoning and variation-selector smuggling.** `[Rubric §16,
  AI-Native Application Architecture]` (assesses whether LLM-facing surfaces are governed rather than
  trusted): text a model reads verbatim can carry an instruction no reviewer sees, and a run of
  variation selectors after one visible character can encode arbitrary bytes; this rule leaves at most
  one selector, from a choice of two, after any character. The supplement
  selectors (U+E0100 to U+E01EF) are always invisible; a basic selector (U+FE00 to U+FE0F) is visible
  only when it is U+FE0E or U+FE0F directly after an emoji base, so an ordinary emoji such as a red heart
  or a keycap keeps its look.
- **Walkthrough**: `Find` returns empty for null or empty input, then walks the text by `Rune` (so a surrogate pair is one code point),
  classifying each against the rune before it and recording an [`InvisibleRune`](#invisiblerune) with
  its UTF-16 index. `Strip` returns the same instance
  when there is nothing to remove; otherwise it rebuilds the string, encoding
  each kept rune through a two-char stack buffer. `Classify` checks tag range first, then category Cf, then a variation selector that is not a presentation selector after an emoji. `IsVariationSelector` covers U+FE00 to U+FE0F and U+E0100 to U+E01EF; `IsPresentationSelectorAfterEmoji` admits only U+FE0E or U+FE0F after an
  emoji base.
- **Why it's built this way**: the previous rune is the one before this one in the original text,
  kept or not, so a presentation selector after another selector or a zero-width character is not
  treated as following an emoji. .NET ships no emoji property, so
  `IsEmojiBase` is a deliberately broad approximation (every non-ASCII `OtherSymbol` or `MathSymbol`, the keycap bases
  `#`, `*`, `0-9`, and four punctuation emoji): over-matching keeps one harmless selector, while
  under-matching only costs an emoji its colour form (the information sign, U+2139, is a letter in Unicode
  and is missed). One source file
  is compiled as an internal type into both packages that guard model-facing text through a
  `Compile Include ... Link` (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/MMCA.Common.Mcp.csproj`, `MMCA.Common/Source/Core/MMCA.Common.AI/MMCA.Common.AI.csproj`), which keeps the AI package free of
  any MMCA reference ([ADR-120](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html)) while
  both run one rule.
- **Where it's used**: [`McpHiddenText`](#mcphiddentext) delegates to `Find` and `Strip`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHiddenText.cs`);
  [`ContentPolicyGuardrail`](#contentpolicyguardrail) strips these characters before matching its
  prompt-injection markers
  (`MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/ContentPolicyGuardrail.cs`); both copies run
  the one corpus in `MMCA.Common/Tests/Shared/Text/InvisibleTextCorpus.cs`: the AI copy in
  `MMCA.Common/Tests/Core/MMCA.Common.AI.Tests/Text/InvisibleTextTests.cs`, the MCP copy in
  `McpHiddenTextTests`.
- **Caveats / not-in-source**: dropping Cf removes the zero-width joiner, so a joined emoji sequence
  renders as its separate parts (stated on `McpHiddenText.Strip`, `MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHiddenText.cs`).

### McpHiddenText
> MMCA.Common.Mcp · `MMCA.Common.Mcp` · `MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHiddenText.cs` · Level 3 · class (static)

- **What it is**: the public detector and stripper for text a model reads but a human reviewer does not
  see: tag characters, Unicode format characters (category Cf), variation selectors other than one
  emoji presentation selector after an emoji, and HTML comment openers.
- **Depends on**: [`InvisibleText`](#invisibletext), [`InvisibleRune`](#invisiblerune) and
  [`InvisibleKind`](#invisiblekind) (the shared character rule);
  `System.Globalization.CultureInfo` (external).
- **Concept**: the hidden-text defence introduced on [`InvisibleText`](#invisibletext), applied to MCP.
  `[Rubric §11, Security]` (assesses whether untrusted input is neutralized at a defined boundary): the
  same character rule runs at two boundaries, through `Find` over every tool, parameter and server
  description at startup and through `Strip` over third-party text in a tool result at call time.
  Only `Find` also looks for HTML comments. The character rule is the
  one `ContentPolicyGuardrail` applies, from one linked source compiled into both packages.
- **Walkthrough**: `Find` returns empty for null or empty input, turns each `InvisibleText.Find` hit into a finding through `Describe`, then scans ordinally for every `"<!--"` and adds `HTML comment at {index}`. `Strip` forwards to `InvisibleText.Strip`.
  `Describe` maps the [`InvisibleKind`](#invisiblekind) to a label, throwing
  `ArgumentOutOfRangeException` for an undefined value, and formats
  `{kind} U+{code point} at {index}`.
- **Why it's built this way**: `Strip` deliberately leaves an HTML comment opener in place, because in
  a result it is visible text rather than hidden text, and it accepts that dropping the zero-width joiner
  splits joined emoji sequences: the documented price of never forwarding a character a reviewer cannot
  see. Recorded in
  [ADR-138](https://ivanball.github.io/docs/adr/138-mcp-endpoint-over-module-queries.html).
- **Where it's used**: [`ToolDescriptionInspector`](#tooldescriptioninspector) delegates its startup
  check to `Find` (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/ToolDescriptionInspector.cs`);
  the ADC Conference tools run `Strip` over third-party text before returning it
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Mcp/ConferenceMcpResults.cs`);
  covered by `MMCA.Common/Tests/Presentation/MMCA.Common.Mcp.Tests/McpHiddenTextTests.cs`.

### ToolDescriptionInspector
> MMCA.Common.Mcp · `MMCA.Common.Mcp` · `MMCA.Common/Source/Presentation/MMCA.Common.Mcp/ToolDescriptionInspector.cs` · Level 4 · class (internal static)

- **What it is**: the startup check that refuses to map the MCP endpoint when any tool, parameter or
  server description hides text.
- **Depends on**: [`McpHiddenText`](#mcphiddentext) (the detector); the MCP SDK's `McpServerOptions`
  and `System.Text.Json.JsonElement` (external).
- **Concept**: the startup half of the hidden-text defence introduced on
  [`InvisibleText`](#invisibletext). `[Rubric §16, AI-Native Application Architecture]`: a poisoned
  description fails startup instead of reaching a client.
- **Walkthrough**: `FindHiddenText` forwards to
  `McpHiddenText.Find`. `ThrowIfHiddenText` collects findings from the
  server instructions, server title and description, then for each tool its name, title, annotation
  title, description, input schema and (when present) output schema, and throws one
  `InvalidOperationException` listing every location. `Collect` formats one location; `CollectSchema` recurses through strings, object property names and values and array items.
- **Why it's built this way**: a parameter's `[Description]` lands in the generated JSON schema, so every
  property name and string value there is model-visible and is inspected, not only `description` keys. Reporting every problem in one exception lets a developer fix
  them all in one pass. Recorded in
  [ADR-138](https://ivanball.github.io/docs/adr/138-mcp-endpoint-over-module-queries.html).
- **Where it's used**: called by `MapCommonMcp` before mapping
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs`); covered by
  `MMCA.Common/Tests/Presentation/MMCA.Common.Mcp.Tests/ToolDescriptionInspectionTests.cs`.

### McpToolRateLimiter
> MMCA.Common.Mcp · `MMCA.Common.Mcp` · `MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolRateLimiter.cs` · Level 8 · class (internal)

- **What it is**: the per-tool rate limit behind `Mcp:Tools:<name>:PermitsPerMinute`: a one-minute
  window per tool and caller, counted in the same place as the
  endpoint-wide `mcp` policy.
- **Depends on**: [`ToolCall`](#toolcall) (its partition input);
  [`WebApplicationBuilderExtensions`](group-12-api-hosting-mapping.md#webapplicationbuilderextensions)
  (`CreateLimitedPartition` and `RegisteredRateLimitingSettings`) and
  [`RateLimitingSettings`](group-12-api-hosting-mapping.md#ratelimitingsettings); externally
  `System.Threading.RateLimiting`'s `PartitionedRateLimiter`.
- **Concept**: a second, narrower rate limit under the endpoint-wide one. `[Rubric §12, Performance &
  Scalability]` (assesses whether expensive work is bounded per caller): the `mcp` policy from
  `AddCommonRateLimiting` bounds a caller's total requests
  ([ADR-019](https://ivanball.github.io/docs/adr/019-rate-limiting.html)), while this limiter bounds one
  expensive tool on its own. Each partition comes from the same factory
  as the `mcp` policy, so with `RateLimiting:Distributed` and a registered Redis client every replica
  counts against one shared allowance; otherwise each instance counts in memory with the configured
  algorithm.
- **Walkthrough**: the constructor takes the root `IServiceProvider` and
  reads the `RegisteredRateLimitingSettings` that `AddCommonRateLimiting` registered, falling back to a
  default `RateLimitingSettings` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`).
  It builds `_limiter`, a `PartitionedRateLimiter` whose factory calls
  `CreateLimitedPartition` with the key, `redisScope: "mcp-tool"`, the call's permit count,
  `queueLimit: 0` (no waiting), the settings and `countLocallyOnRedisFault: true`.
  `TryAcquireAsync` awaits `AcquireAsync` for one permit with the
  request's cancellation token and returns whether the lease was acquired, disposing it at once; its `caller` argument is the key
  [`McpCallerKey`](group-12-api-hosting-mapping.md#mcpcallerkey) produces, the same key the endpoint
  policy partitions by. `Dispose` disposes
  the limiter.
- **Why it's built this way**: the partitioned limiter drops idle partitions, so a stream of distinct
  callers does not grow memory without bound, and the permit count is part of the key so a reload that
  changes it starts a fresh window. The acquisition is asynchronous
  because the shared counter decides only on the asynchronous path: its synchronous acquisition always
  answers "not acquired", so a request thread never blocks on Redis.
  `redisScope` prefixes only the Redis key, so this limiter never shares a counter with another keyed
  on the same user or IP.
  A Redis fault counts in this process for the outage rather than failing open: the limit exists
  because the tool is expensive, so it must not lapse while Redis is down. `queueLimit: 0` makes an over-limit call
  fail at once, which the governance filter turns into a readable error result.
- **Where it's used**: registered with `TryAddSingleton` by `AddCommonMcpServer`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs`) and called from
  [`McpToolGovernance`](#mcptoolgovernance)`.RefusalAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolGovernance.cs`); covered by
  `MMCA.Common/Tests/Presentation/MMCA.Common.Mcp.Tests/McpToolRateLimiterTests.cs`.
- **Caveats / not-in-source**: with `RateLimiting:Distributed` off or no Redis client registered, each
  instance counts in memory, so with several replicas a caller's effective
  limit is the configured value times the replica count; a host that never called
  `AddCommonRateLimiting` counts in memory with the default settings. `Distributed` defaults to false;
  ADC's `infra/main.bicep` sets it to true on the four services.

### McpToolGovernance
> MMCA.Common.Mcp · `MMCA.Common.Mcp` · `MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolGovernance.cs` · Level 9 · class (internal static)

- **What it is**: the per-tool governance applied through the MCP SDK's request filters: `tools/list`
  drops every tool the caller could not call, and `tools/call` refuses a disabled tool, a tool whose
  permission the caller lacks, and a call over the tool's per-minute limit, each as an error result
  rather than an exception. Every call that is refused or reaches the tool, a throwing tool included, is
  recorded by [`McpToolAudit`](#mcptoolaudit); an exception raised while the rules are being checked is
  not.
- **Depends on**: [`McpSettings`](#mcpsettings), [`McpToolSettings`](#mcptoolsettings),
  [`McpToolPermissionAttribute`](#mcptoolpermissionattribute),
  [`McpToolPublicAttribute`](#mcptoolpublicattribute), [`McpToolRateLimiter`](#mcptoolratelimiter),
  [`McpToolAudit`](#mcptoolaudit), [`PermissionPolicy`](group-08-auth.md#permissionpolicy) and
  [`McpCallerKey`](group-12-api-hosting-mapping.md#mcpcallerkey) (the caller key, from
  `MMCA.Common.API.RateLimiting`); externally `Stopwatch`, `IAuthorizationService`,
  `IHttpContextAccessor`, `IOptionsMonitor<T>` and the SDK's `McpRequestHandler<TParams, TResult>`.
- **Concept introduced, per-tool governance on an anonymous endpoint.** `[Rubric §11, Security]`
  (assesses whether authorization is enforced at every entry point, not only the obvious one): the
  endpoint is anonymous at the HTTP layer, so the filter is where a permissioned tool is hidden and
  refused, using the same `perm:` policy the module's HTTP endpoints use.
  `[Rubric §16, AI-Native Application Architecture]` (assesses whether model-facing failures are shaped
  for a model): a refusal is a tool error result carrying a code, so the model reads it and stops
  instead of retrying blindly.
- **Walkthrough**: `ListTools` runs the SDK handler first, reads the current
  [`McpSettings`](#mcpsettings), keeps each tool that is enabled and whose
  permission the caller satisfies, and marks the result `CacheScope.Private` because the list now
  depends on who asked. `CallTool` resolves
  the audited tool name, the requested name when the endpoint serves it and `(unregistered)` otherwise,
  and the audited caller, then asks `RefusalAsync` for the first rule the call breaks, in order: enabled, else
  `Mcp.ToolUnavailable`; permitted, else `Mcp.Forbidden`; within `PermitsPerMinute` when set, awaiting
  `McpToolRateLimiter.TryAcquireAsync` with the request's cancellation token, else `Mcp.RateLimited`. A refusal is recorded with `McpToolAudit.RecordRefusal` and returned. Otherwise `CallTool` times the SDK handler and records `completed` or
  `tool_error` by the result's `IsError`, or records `exception` and
  rethrows when the handler throws. `ThrowIfAccessUndeclared` lists, sorted ordinally, every registered tool carrying neither access
  attribute and throws. Helpers: `IsEnabled` treats a missing entry as
  enabled; `IsServed` is true only when the matched primitive is a tool or
  the tool collection holds the name, so the audit never records a caller's free text; `FindPermission` uses the matched primitive or looks the tool up
  by name; `IsPermittedAsync` admits anyone when there is no permission,
  refuses an unauthenticated caller, otherwise authorizes against `PermissionPolicy.NameFor(permission)`; `CallerKey` delegates to `McpCallerKey.For` with the caller and the
  connection's remote address, so a caller is one partition at the endpoint-wide `mcp` policy and at
  the tool.
- **Why it's built this way**: settings are read through `IOptionsMonitor` per request, so disabling a
  tool or changing its limit takes effect on reload without a restart. Filtering the list and refusing
  the call share `IsEnabled` and `IsPermittedAsync`, so a tool a caller cannot see is also one the
  caller cannot call. Collecting the refusal rules in one `RefusalAsync` lets `CallTool` record every
  refusal at one point, and the audit wraps the handler in `try`/`catch` so a call that throws is
  recorded before the exception propagates. Recorded in
  [ADR-138](https://ivanball.github.io/docs/adr/138-mcp-endpoint-over-module-queries.html).
- **Where it's used**: wired by `AddCommonMcpServer` as the list and call filters
  (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs`), and
  `ThrowIfAccessUndeclared` runs in `MapCommonMcp`; covered by `McpGovernanceTests` and, for the
  access check, `ToolAccessDeclarationMappingTests`
  (`MMCA.Common/Tests/Presentation/MMCA.Common.Mcp.Tests`).
- **Caveats / not-in-source**: a caller with no user id, no identity name and no remote address falls
  into one shared `Unattributable` partition, limited rather than waved through
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/McpCallerKey.cs`); whether a
  host's forwarded-headers setup keeps real callers out of that bucket is not determinable from this
  file.

### McpHostingExtensions
> MMCA.Common.Mcp · `MMCA.Common.Mcp` · `MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs` · Level 10 · class (static, `extension(T)` blocks)

- **What it is**: the two consumer calls that opt a host into the Model Context Protocol (MCP) endpoint,
  `builder.AddCommonMcpServer(...)` and `app.MapCommonMcp()`. Unless `Mcp:Enabled` is true, the first
  registers only the validated [`McpSettings`](#mcpsettings) options and the second maps nothing.
- **Depends on**: [`CommonMcpOptions`](#commonmcpoptions), [`McpSettings`](#mcpsettings),
  [`McpToolRateLimiter`](#mcptoolratelimiter), [`McpEnabledMarker`](#mcpenabledmarker),
  [`McpToolGovernance`](#mcptoolgovernance), [`ToolDescriptionInspector`](#tooldescriptioninspector),
  [`WebApplicationBuilderExtensions`](group-12-api-hosting-mapping.md#webapplicationbuilderextensions)
  (for the `mcp` rate-limit policy name); externally the `ModelContextProtocol.AspNetCore` SDK.
- **Concept introduced, an MCP endpoint over module queries.** `[Rubric §16, AI-Native Application
  Architecture]` (assesses whether the system exposes governed, model-consumable capabilities): tools are
  static `[McpServerToolType]` classes in a module's API project. The documented pattern is a tool that
  injects the query handler the HTTP endpoint injects, so the decorator pipeline applies to a tool call
  exactly as to a request; ADC's tools reach the same query services and handlers through one
  [`ConferenceMcpReader`](group-20-conference-api-grpc.md#conferencemcpreader). `[Rubric §13, Observability & Operability]`: misconfiguration fails
  at startup, not on the first call. Registration uses `extension(T)` blocks (see
  [C# `extension(T)` types, read this once](00-primer.md#c-extensiont-types-read-this-once)). Recorded in
  [ADR-138](https://ivanball.github.io/docs/adr/138-mcp-endpoint-over-module-queries.html).
- **Walkthrough**: `DefaultPath = "/mcp"`. `AddCommonMcpServer` always binds [`McpSettings`](#mcpsettings) with a `ValidateOnStart` rule
  that a set `PermitsPerMinute` is 1 or more; if `Enabled` is false it
  returns there. Otherwise it runs the host's callback, registers the
  HTTP context accessor, the rate limiter and the marker, and adds the
  MCP server with stateless streamable HTTP, the two governance filters and the selected tools. `MapCommonMcp` returns without
  mapping when the marker is absent, unless `Mcp:Enabled` is true, in which case it throws because
  registration was skipped. It then runs the hidden-text and
  access-declaration checks and maps the endpoint with
  `AllowAnonymous()` and the `mcp` rate-limit policy (`WebApplicationBuilderExtensions.RateLimitPolicyMcp`).
- **Why it's built this way**: the tool types are passed as `(IEnumerable<Type>)` explicitly, because
  passing the `IList<Type>` straight through binds the SDK's `WithTools<TTarget>(target)` overload and
  registers the list itself as a tool target. The endpoint is anonymous
  at the HTTP layer so a public tool needs no token, and the host's `UseAuthentication` must run first so
  permissioned tools see the signed-in caller. Stateless sessions keep no per-session server state, so any replica can serve any request.
  The rate-limit layering follows [ADR-019](https://ivanball.github.io/docs/adr/019-rate-limiting.html)
  and the startup validation [ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html).
- **Where it's used**: the ADC Conference service registers
  [`ConferenceMcpTools`](group-20-conference-api-grpc.md#conferencemcptools) and maps the endpoint
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`), and its checked-in
  `appsettings.json` sets `Mcp:Enabled` to true. No Store or Helpdesk host calls it. Exercised over a
  real test host by `McpTestHost` and the test classes beside it
  (`MMCA.Common/Tests/Presentation/MMCA.Common.Mcp.Tests`).

### IAiProviderFactory
> MMCA.Common.AI · `MMCA.Common.AI.Providers` · `MMCA.Common/Source/Core/MMCA.Common.AI/Providers/IAiProviderFactory.cs` · Level 1 · interface

- **What it is**: the boundary a vendor SDK adapter implements to plug into `AddMmcaChatClient`'s
  provider selection. `Name` is the case-insensitive string a config file's
  `Ai:Provider` selects it by; `Create` builds the ungoverned
  `IChatClient` for already-validated [`AiSettings`](#aisettings).
- **Depends on**: [`AiSettings`](#aisettings) (the bound `Ai` section) and `IServiceProvider` (external),
  the two parameters of `Create`, and `Microsoft.Extensions.AI.IChatClient` (external), its return type.
- **Concept introduced, the provider-factory boundary.** `[Rubric §1, SOLID]` (assesses dependency
  inversion and substitutability): `AddMmcaChatClient` and [`AiProviderValidator`](#aiprovidervalidator) depend only on this
  interface, never on a concrete vendor SDK type, so a new provider (a third LLM vendor) is one new
  adapter package plus one registration call, with zero changes to the pipeline or the validator.
  `[Rubric §16, AI-Native Application Architecture]` (assesses whether provider selection is a
  first-class, swappable concern rather than hard-wired code): this interface is the entire swap point,
  recorded in [ADR-120](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Walkthrough**: two members only, `Name` (a `string` getter) and
  `Create(AiSettings settings, IServiceProvider serviceProvider)` (returns
  `IChatClient`). The doc comment on `Create` records that ownership of the
  returned client passes to the governed pipeline that wraps it, i.e. the factory itself never disposes
  what it builds. Its remarks fix the input contract: `settings` arrives
  bound and validated, because `AiSettings.Validate`
  (`MMCA.Common/Source/Core/MMCA.Common.AI/AiSettings.cs`, run on start through `AddMmcaChatClient`)
  has already refused an enabled section with a blank `Provider`, `Model` or `ApiKey`, an invalid
  endpoint or an out-of-range timeout. A disabled section skips those checks, and the pipeline calls
  `Create` only with `Enabled` true.
- **Why it's built this way**: one validation rule serves every adapter, so an implementation reads
  those values as present and repeats none of the checks; every adapter therefore fails the same way, at
  startup, with the same message, and a caller that invokes `Create` directly is expected to pass
  settings that satisfy the same rule. `serviceProvider` is passed
  alongside `settings` so an adapter that needs
  a logger or a named `HttpClient` factory can resolve one without the interface growing a parameter per
  future need. The instances that implement it, [`AnthropicAiProviderFactory`](#anthropicaiproviderfactory)
  and [`OpenAiProviderFactory`](#openaiproviderfactory), are registered as `IEnumerable<IAiProviderFactory>` so `AddMmcaChatClient` and
  [`AiProviderValidator`](#aiprovidervalidator) can enumerate every adapter package the host actually referenced, never a fixed list.
- **Where it's used**: [`AiServiceCollectionExtensions`](#aiservicecollectionextensions) in
  `MMCA.Common.AI` resolves the matching factory to
  build the governed client; [`AiProviderValidator`](#aiprovidervalidator) enumerates all registered factories to validate
  `Ai:Provider` at startup; `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs` registers
  the Anthropic adapter that implements it. A host with its own credential story skips the interface and
  passes a client factory to the other `AddMmcaChatClient` overload.
- **Caveats / not-in-source**: the interface itself carries no lifetime attribute; the registration
  call sites (`AnthropicAiServiceCollectionExtensions.AddAnthropicAiProvider`,
  `OpenAiServiceCollectionExtensions.AddOpenAiProvider`) are what fix it to singleton, not this type.

### OpenAiProviderFactory
> MMCA.Common.AI.OpenAI · `MMCA.Common.AI.OpenAI` · `MMCA.Common/Source/Core/MMCA.Common.AI.OpenAI/OpenAiProviderFactory.cs` · Level 2 · class

- **What it is**: the [`IAiProviderFactory`](#iaiproviderfactory) implementation for OpenAI, selected when `Ai:Provider`
  equals `OpenAI` (`ProviderName`).
- **Depends on**: [`IAiProviderFactory`](#iaiproviderfactory), [`AiSettings`](#aisettings); externally, `OpenAI`'s `OpenAIClient`,
  `OpenAIClientOptions`, `System.ClientModel.ApiKeyCredential`, and `Microsoft.Extensions.AI`'s
  `AsIChatClient`.
- **Concept**: same factory-boundary role as [`AnthropicAiProviderFactory`](#anthropicaiproviderfactory) (see [`IAiProviderFactory`](#iaiproviderfactory) for the
  shared rationale). The OpenAI client is built for one model, `GetChatClient(model)`, but that model
  is only its default: a request whose `ChatOptions.ModelId` names another model goes to that model.
- **Walkthrough**: `Name` returns the `const string ProviderName = "OpenAI"`.
  `Create` null-checks `settings` and
  performs no further checks of its own: `Model` and `ApiKey` are read as present, with the null-forgiving operator at the use site, because
  [`IAiProviderFactory`](#iaiproviderfactory).`Create` receives settings that `AiSettings.Validate` already
  accepted. It builds `OpenAIClientOptions` with `NetworkTimeout` from `Timeout`, applies `Endpoint` when set, and
  returns `new OpenAIClient(new ApiKeyCredential(settings.ApiKey!), options).GetChatClient(settings.Model!).AsIChatClient()`.
- **Why it's built this way**: this adapter does not pin the model itself, because a per-request
  `ChatOptions.ModelId` overrides the one given at construction. [`BoundedChatClient`](#boundedchatclient) pins it: it names the configured model on every request and refuses a request naming any other, which gives a [`PromptContract`](#promptcontract)'s model assertion the
  same meaning on every provider. A missing model or key
  is refused once, at startup, by the shared settings validation rather than by this adapter, so the
  OpenAI and Anthropic adapters fail identically with the same message. Recorded in [ADR-120](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: registered by [`OpenAiServiceCollectionExtensions`](#openaiservicecollectionextensions).`AddOpenAiProvider()`; exercised by
  `MMCA.Common/Tests/Core/MMCA.Common.AI.Tests/Providers/AdapterFactoryTests.cs`.

### AiProviderValidator
> MMCA.Common.AI · `MMCA.Common.AI.Providers` · `MMCA.Common/Source/Core/MMCA.Common.AI/Providers/AiProviderValidator.cs` · Level 2 · class

- **What it is**: an `IValidateOptions<AiSettings>` that `ValidateOnStart` runs with the data
  annotations, so startup fails when `Ai:Provider` names no registered [`IAiProviderFactory`](#iaiproviderfactory), rather than surfacing that mismatch on
  the first chat call.
- **Depends on**: `IEnumerable<`[`IAiProviderFactory`](#iaiproviderfactory)`>` (constructor-injected), [`AiSettings`](#aisettings)
  (the options type it validates), `Microsoft.Extensions.Options.IValidateOptions<TOptions>` and
  `ValidateOptionsResult` (external).
- **Concept introduced, options validation as a startup gate.** `[Rubric §11, Security]` and
  `[Rubric §17, DevOps & Deployment]` (assesses whether misconfiguration fails fast, loudly, and
  early rather than at request time): a misspelled or unregistered provider name is caught here, during
  host startup, instead of surfacing as a confusing runtime failure inside the first request that needs
  the chat client.
- **Walkthrough**: the constructor captures the injected factories into a fixed array
  (`_factories = [.. factories]`). `Validate`
  first short-circuits when `Enabled` is false or `Provider` is blank (`AiSettings.Validate` already reports a blank provider, so it is reported once, not twice).
  Otherwise it calls the static helper `Match`, which does a case-insensitive
  `FirstOrDefault` over the factories' `Name`; a hit returns `Success`, a miss calls `DescribeMismatch` to build the failure text. `DescribeMismatch` branches on whether any
  factory is registered at all: zero factories means no adapter package is
  referenced, so the message names both adapter packages and their registration calls
  (`AddAnthropicAiProvider()`, `AddOpenAiProvider()`) plus the manual `AddMmcaChatClient` overload; one or more factories means the name is simply wrong, so the message
  lists the registered provider names, sorted case-insensitively.
- **Why it's built this way**: `Match` and `DescribeMismatch` are `internal static` so
  `CreateProviderChatClient` in [`AiServiceCollectionExtensions`](#aiservicecollectionextensions) selects
  the factory with the same rule, and throws the same message if the options pipeline was bypassed. The
  class itself is `internal sealed`: it is wiring, not a public extension point.
- **Where it's used**: registered by the configuration overload of `AddMmcaChatClient` only. The overload
  that takes a client factory does not register it, because there the provider name is only a metrics
  label. Exercised through the options pipeline by
  `MMCA.Common/Tests/Core/MMCA.Common.AI.Tests/AiProviderSelectionTests.cs`.

### AnthropicAiProviderFactory
> MMCA.Common.AI.Anthropic · `MMCA.Common.AI.Anthropic` · `MMCA.Common/Source/Core/MMCA.Common.AI.Anthropic/AnthropicAiProviderFactory.cs` · Level 2 · class

- **What it is**: the [`IAiProviderFactory`](#iaiproviderfactory) implementation for Anthropic, selected when `Ai:Provider`
  equals `Anthropic` (`ProviderName`).
- **Depends on**: [`IAiProviderFactory`](#iaiproviderfactory), [`AiSettings`](#aisettings); externally, the Anthropic SDK's `AnthropicClient`
  and `ClientOptions`, and `Microsoft.Extensions.AI`'s `AsIChatClient` adapter extension.
- **Concept**: first concrete example of the factory boundary [`IAiProviderFactory`](#iaiproviderfactory) introduces; see that
  section for the swap-point rationale. Introduces one new idea of its own: `AsIChatClient` is the SDK's
  own `Microsoft.Extensions.AI` adapter, so this factory never hand-rolls the Messages API over
  `HttpClient`.
- **Walkthrough**: `Name` returns the `const string ProviderName = "Anthropic"`.
  `Create` null-checks `settings`, builds an SDK `ClientOptions`
  from `ApiKey` and `Timeout`, and, when `settings.Endpoint`
  is set, overrides `BaseUrl`. It then constructs
  `new AnthropicClient(options).AsIChatClient(settings.Model, settings.MaxOutputTokens)`, passing the model and output ceiling as the client's defaults.
- **Why it's built this way**: a `[SuppressMessage("Reliability", "CA2000", ...)]` on `Create` documents why the built client is not disposed here: ownership
  passes to the `IChatClient` the pipeline wraps (see [`BoundedChatClient`](#boundedchatclient)), and the DI
  container disposes it with the singleton; disposing in the factory would close the transport before the
  first call. The model and output ceiling passed as SDK defaults are not the last word: `BoundedChatClient`
  still pins and clamps per call, because a default is a
  suggestion and a bound is not. Recorded in [ADR-120](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Where it's used**: registered by [`AnthropicAiServiceCollectionExtensions`](#anthropicaiservicecollectionextensions).`AddAnthropicAiProvider()`; exercised by
  `MMCA.Common/Tests/Core/MMCA.Common.AI.Tests/Providers/AdapterFactoryTests.cs`.

### OpenAiServiceCollectionExtensions
> MMCA.Common.AI.OpenAI · `MMCA.Common.AI.OpenAI` · `MMCA.Common/Source/Core/MMCA.Common.AI.OpenAI/DependencyInjection.cs` · Level 3 · class (static, `extension(T)` block)

- **What it is**: the OpenAI adapter package's DI registration extension. Its one member,
  `AddOpenAiProvider()`, adds
  [`OpenAiProviderFactory`](#openaiproviderfactory) to the set of providers
  [`AddMmcaChatClient`](#aiservicecollectionextensions) chooses from by `Ai:Provider`.
- **Depends on**: [`IAiProviderFactory`](#iaiproviderfactory) and
  [`OpenAiProviderFactory`](#openaiproviderfactory); externally
  `Microsoft.Extensions.DependencyInjection.IServiceCollection` and `TryAddEnumerable` from
  `Microsoft.Extensions.DependencyInjection.Extensions`.
- **Concept**: same shape and rationale as its Anthropic counterpart,
  [`AnthropicAiServiceCollectionExtensions`](#anthropicaiservicecollectionextensions): an
  `extension(IServiceCollection services)` block (primer:
  [`extension(T)` types](00-primer.md#c-extensiont-types-read-this-once)) with the same `CA1708`
  suppression for the compiler-generated grouping members.
  `[Rubric §1, SOLID]` (open/closed): the adapter package ships the one line that opts it into provider
  selection, so adding a vendor never touches `MMCA.Common.AI`'s own registration code.
- **Walkthrough**: null-checks `services`, calls
  `services.TryAddEnumerable(ServiceDescriptor.Singleton<`[`IAiProviderFactory`](#iaiproviderfactory)`, OpenAiProviderFactory>())`, and returns `services` for chaining.
  `TryAddEnumerable` makes the registration additive and idempotent, so registering both adapter
  packages in one host leaves both factories in the `IEnumerable<`[`IAiProviderFactory`](#iaiproviderfactory)`>`
  that [`AiProviderValidator`](#aiprovidervalidator) and `AddMmcaChatClient` enumerate.
- **Why it's built this way**: singleton lifetime matches the factory's statelessness; `TryAddEnumerable`
  over plain `AddSingleton` lets a host reference several adapter packages and pick one per environment
  in configuration.
- **Where it's used**: no call site in ADC, Store or Helpdesk; exercised from Common's own tests, which
  register both adapters in one container
  (`MMCA.Common/Tests/Core/MMCA.Common.AI.Tests/Providers/AdapterFactoryTests.cs`).

### AnthropicAiServiceCollectionExtensions
> MMCA.Common.AI.Anthropic · `MMCA.Common.AI.Anthropic` · `MMCA.Common/Source/Core/MMCA.Common.AI.Anthropic/DependencyInjection.cs` · Level 3 · class (static, `extension(T)` block)

- **What it is**: the Anthropic adapter package's DI registration extension. Its one member,
  `AddAnthropicAiProvider()`, adds
  [`AnthropicAiProviderFactory`](#anthropicaiproviderfactory) to the set of providers
  [`AddMmcaChatClient`](#aiservicecollectionextensions) chooses from by `Ai:Provider`.
- **Depends on**: [`IAiProviderFactory`](#iaiproviderfactory) and
  [`AnthropicAiProviderFactory`](#anthropicaiproviderfactory); externally
  `Microsoft.Extensions.DependencyInjection.IServiceCollection` and `TryAddEnumerable` from
  `Microsoft.Extensions.DependencyInjection.Extensions`.
- **Concept**: uses the `extension(IServiceCollection services)` C# member-extension form
  (primer: [`extension(T)` types](00-primer.md#c-extensiont-types-read-this-once))
  rather than a classic static `this IServiceCollection` method, which is why the class carries a
  `CA1708` suppression for the compiler-generated grouping members.
  `[Rubric §1, SOLID]` (open/closed): the adapter package ships the one line that opts it into provider
  selection, so adding a vendor never touches `MMCA.Common.AI`'s own registration code.
- **Walkthrough**: null-checks `services`, calls
  `services.TryAddEnumerable(ServiceDescriptor.Singleton<`[`IAiProviderFactory`](#iaiproviderfactory)`, AnthropicAiProviderFactory>())`, and returns `services` for chaining.
  `TryAddEnumerable` makes the registration additive and idempotent: calling it twice adds one
  descriptor, and registering another adapter package in the same host adds a second factory rather than
  replacing this one, so both appear in the `IEnumerable<`[`IAiProviderFactory`](#iaiproviderfactory)`>`
  that [`AiProviderValidator`](#aiprovidervalidator) and `AddMmcaChatClient` enumerate.
- **Why it's built this way**: singleton lifetime matches the factory's statelessness; `TryAddEnumerable`
  over plain `AddSingleton` is what lets a host reference several adapter packages and pick one per
  environment in configuration without one factory silently dropping another.
  The OpenAI adapter's counterpart is
  [`OpenAiServiceCollectionExtensions`](#openaiservicecollectionextensions).
- **Where it's used**: `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs` calls
  `services.AddAnthropicAiProvider()`; exercised by
  `MMCA.Common/Tests/Core/MMCA.Common.AI.Tests/Providers/AdapterFactoryTests.cs`.


---
[⬅ Device Capability Abstraction Layer (Native Contracts, MAUI, Browser & Fallback Adapters)](group-26-device-capability-layer.md)  •  [Index](00-index.md)  •  [Common Cloud Provider Adapters (AWS, Azure, GCP) ➡](group-28-common-cloud-provider-adapters.md)
