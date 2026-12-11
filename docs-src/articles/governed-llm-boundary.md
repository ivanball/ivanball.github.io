# The LLM Is a Dependency: A Bounded, Guarded, Metered Boundary for Chat Completions

> Series: MMCA.Common · Article #50 (deep-dive) · Pillar P2/P4 · Group G28 · Rubric §16 · ADR-120, ADR-111 ·
> Status: grounded in `Website/docs-src/adr/120-governed-chat-client-boundary.md`,
> `Website/docs-src/adr/111-ai-session-scoring-governance.md`,
> `MMCA.Common/Source/Core/MMCA.Common.AI/AiSettings.cs`,
> `.../MMCA.Common.AI/PromptContract.cs`, `.../MMCA.Common.AI/DependencyInjection.cs`,
> `.../MMCA.Common.AI/Providers/AiProviderValidator.cs`, `.../Providers/IAiProviderFactory.cs`,
> `.../Chat/BoundedChatClient.cs`, `.../Chat/GuardrailChatClient.cs`,
> `.../Chat/IChatGuardrail.cs`, `.../Chat/GuardrailVerdict.cs`, `.../Chat/ChatGuardrailException.cs`,
> `.../Chat/UsageRecordingChatClient.cs`,
> `.../Guardrails/GuardrailServiceCollectionExtensions.cs`, `.../Guardrails/ContentPolicyGuardrail.cs`,
> `.../Guardrails/IPromptInjectionGuardrail.cs`, `.../Guardrails/ContentPolicySettings.cs`,
> `.../MMCA.Common.AI/Observability/AiUsageMeter.cs`,
> `MMCA.Common/Source/Core/MMCA.Common.AI.Anthropic/AnthropicAiProviderFactory.cs`,
> `MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/GoldenReplayTestsBase.cs`,
> `.../MMCA.Common.AI.Testing/PromptContractPinTestsBase.cs`, `.../MMCA.Common.AI.Testing/ScoredCorpusTestsBase.cs`,
> `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/AiDependencyIsolationTestsBase.cs`,
> `MMCA.Common/FACTS.md`, the §16 criteria of `Website/docs-src/governance/ArchitectureEvaluationCriteria.md`,
> and the §16 rows of `Website/docs-src/governance/common-ArchitectureScorecard.md`. No em dashes.

**Subtitle:** A chat completion is an unbounded, metered, non-deterministic call to somebody else's
server, and most codebases make it by newing up a vendor client in the middle of a feature. Here is the
same call as a governed dependency: a pipeline of delegating clients that caps what it may do, lets the
application refuse it, counts what it cost, and a fitness function that keeps all of it out of your
domain.

---

You add one AI feature. It is a single method, and the vendor SDK makes it three lines: construct the
client, hand it the prompt, read the text back. It ships on a Friday and it works.

Then ask the questions a production dependency has to answer. What is the most this call can spend in one
request? How long can it hold a request thread if the provider stops answering? Can somebody hand it a
tool and let it act? Which version of the prompt produced the answer sitting in your database? What did
last Tuesday cost, and which prompt spent it? Every one of those is a property of *calling a model*, and
none of them is a property of *your feature*. Written per feature, each is a fresh chance to forget one,
and the forgetting is invisible until a bill or an incident.

That is the argument **ADR-120** makes, and its conclusion is unglamorous: the language model is a
dependency, so govern it like one. The provider half is the vendor SDK's own adapter, in a package of its
own. The governance half is a pipeline you compose once and every future feature inherits.

## Why it matters

Rubric §16, AI-Native Application Architecture, asks exactly one question of a product feature that calls
a model: is that dependency governed like any other external system, meaning isolated, versioned,
evaluated, observed and bounded in what it may do
(`ArchitectureEvaluationCriteria.md:469`, intent at `:471`). Its seven criteria are model calls behind a
port, prompt and model versioning, an evaluation suite gating CI, guardrails at the boundary,
least-privilege tool calling, retrieval as data architecture, and LLM observability with cost
attribution (`:476-482`). Its red flags are just as concrete: provider SDK types or prompt strings inside
domain or application code, an agent that can call any tool with the caller's full permissions, and "no
idea what a feature costs per call" (`:485-489`).

The category is deliberately N/A until a product feature calls a model, and scored the moment one does
(`:473`). That applicability rule is the honest part: most systems get to skip §16, right up until the
afternoon they do not.

MMCA.Common scores it. The §16 row sits at Maturity 4 / Implementation 8 at weight 2
(`common-ArchitectureScorecard.md:80`), with §16 in both denominators and a weight total of 82
(`:104`). The row walks the seven criteria as four met, two partial and one unexercised: guardrails and
evaluation are the partial criteria, and retrieval is the unexercised one. Maturity 4 is the
build-breaking part (the prompt-contract pin, the golden-replay gate, the registration-time guardrail
refusal and the startup pattern validation all fail the build), and Implementation 8 rather than 9 is
the two partial criteria, because the 9 band needs every criterion met. You will see both again in the
trade-offs.

## The MMCA answer: four optional packages, and the call is a pipeline

The AI boundary is four of the 30 published framework packages (`MMCA.Common/FACTS.md:20`), all
at framework v1.344.0 (`:14`): `MMCA.Common.AI`, the governed pipeline (`:23`);
`MMCA.Common.AI.Anthropic` and `MMCA.Common.AI.OpenAI`, provider adapters that each register one
`IAiProviderFactory` (`:24`, `:25`); and `MMCA.Common.AI.Testing`, the replay and golden-evaluation
harness (`:37`). All four are optional: nothing in the metapackage drags them in (`:90`), and a host that
never calls a model never installs them. In the onboarding taxonomy the types sit in group **G28, Common
AI Integration**, fifty-six types across levels L0 to L10
(`Website/docs-src/onboarding/00-group-taxonomy.md:82`). That is a small surface for what it governs, and
the smallness is the design.

The composition entry point is `AddMmcaChatClient` (`DependencyInjection.cs:89`), and what it registers is
one `IChatClient` built as a pipeline, outermost first (built at `:151-205`, the same order documented as
a diagram in the type remarks at `:22-31`):

```csharp
// The shape AddMmcaChatClient composes, outermost first.
BoundedChatClient                // what the call is ALLOWED to do: tokens, timeout, tools, input size, model
  GuardrailChatClient            // optional: present when an IChatGuardrail or IChatRequestRedactor is registered
    UsageRecordingChatClient     // what the call cost, and how long it took
      DistributedCaching         // optional: Ai:EnableCache AND a registered IDistributedCache (namespaced, Ai:CacheTtl lifetime)
        OpenTelemetry            // traces under the MMCA.Common.AI source
          PromptTagging          // the prompt identity as attributes on that trace
            Logging              // Development only: it writes whole prompts and responses at Trace
              provider client    // whichever registered IAiProviderFactory matches Ai:Provider
```

The ordering is not decoration. Bounds are outermost, so a call the configuration forbids is refused
before anything downstream logs it, caches it or counts it. Guardrails sit inside the bounds and outside
usage recording, so a blocked request never reaches the provider and therefore has no cost to record.
Prompt tagging sits just inside the OpenTelemetry layer, so the activity it decorates is that layer's own
`gen_ai` span. The comment in the source says all of that in place (`DependencyInjection.cs:33-40`).
The cache layer, when present, wraps the registered store so every key carries the application's
namespace and every entry gets the `Ai:CacheTtl` lifetime, because the caching client writes with no
expiry of its own (`:176-189`).

Two smaller decisions in the same file are worth naming. **The provider is a registered factory, never a
type this package names.** The configuration overload resolves every registered `IAiProviderFactory`
(`IAiProviderFactory.cs:20`, `Name` at `:26`, `Create` at `:43`) and selects the one whose name matches
`Ai:Provider` (`CreateProviderChatClient`, `DependencyInjection.cs:299-308`). The factories live in the
adapter packages, and each is the vendor's own adapter: `AddAnthropicAiProvider`
(`MMCA.Common.AI.Anthropic/DependencyInjection.cs:26`) registers one whose `Create` is
`new AnthropicClient(options).AsIChatClient(...)` (`AnthropicAiProviderFactory.cs:48`), and
`AddOpenAiProvider` (`MMCA.Common.AI.OpenAI/DependencyInjection.cs:26`) does the same over the OpenAI SDK
(`OpenAiProviderFactory.cs:47`). Nothing here hand-rolls a request over `HttpClient`. A provider name the
host never registered fails at boot rather than on a user's first request: `AddMmcaChatClient` registers
`AiProviderValidator` into the options pipeline (`DependencyInjection.cs:95`), which fails with the
registered names in the message (`AiProviderValidator.cs:34`), and `CreateProviderChatClient` keeps a belt
throw for a host that bypassed that pipeline (`DependencyInjection.cs:304-305`). A host with its own
credential story, or a test with no network, supplies the innermost client through the factory overload
(`:114`). And **prompt and completion text reach traces and logs only on a host positively identified as
Development** (`enableSensitiveData` at `:192`, which also gates the logging layer at `:200-205`,
`IsDevelopmentHost` at `:322-326`), a check that fails closed: an environment the package cannot see
reads as not-Development (`:316-321`).

## Off by absence, not off by flag

`AiSettings` (`AiSettings.cs:23`) binds one configuration section, `Ai` (`:26`), and carries the whole
surface: `Enabled` (`:50`), `Provider` (`:59`, the name of a registered provider), `Model` (`:69`),
`ApiKey` (`:81`), `Endpoint` (`:88`), `MaxOutputTokens` (`:95`, defaulting to 1024 at `:29`), `Timeout`
(`:101`, defaulting to 30 seconds at `:32` and capped at one hour at `:39`), `AllowTools` (`:108`),
`RequireGuardrail` (`:125`, defaulting to true), `EnableCache` (`:131`), `CacheTtl` (`:143`, one hour
by default at `:42`) and `PerCallInputTokenBudget` (`:151`). `Provider`, `Model` and `ApiKey` are
required only once `Enabled` is true, alongside a `Timeout` inside its range, a `CacheTtl` above zero,
and an `Endpoint`, when one is set, that is absolute and, outside Development, https, because every
call carries the key in its headers (`Validate`, `:171-226`; `ValidateEndpoint`, `:234-254`, the https
rule at `:243-251`). That conditional shape is what lets the
section ship in every appsettings file rather than only in the ones that use it.

The load-bearing check is five lines long. When `Ai:Enabled` is false, **no `IChatClient` is
registered** (`DependencyInjection.cs:131-135`): the settings still bind and validate (`:124-129`), the
configuration overload still registers the provider validator (`:95`), and the client is the one thing
that never enters the container (remark at `:66-72`).

That pushes a null onto the consumer on purpose. A feature resolves the client with
`GetService<IChatClient>()` and holds a nullable dependency, so the disabled path is a branch the feature
writes rather than a flag the framework reads on its behalf. The payoff is that a feature with no key in
a given environment is off *by construction*: there is no half-running state where the flag says on and
the credential is missing. A boolean everybody has to remember to check is the version of this that
fails.

## Bounds: five of them, on both paths

`BoundedChatClient` (`BoundedChatClient.cs:70`) is a `DelegatingChatClient` and enforces five bounds,
each applied to the buffered and the streaming path (the list is documented on the type at `:16-53`):

1. **Output tokens.** `MaxOutputTokens` is clamped down to the configured ceiling, while a caller asking
   for less keeps its own smaller number (`:246-248`). Output tokens are the expensive half of a chat
   call, so this is a cost bound.
2. **Wall clock.** Every call runs under a token linked to the caller's own and cancelled after
   `Ai:Timeout` (`:352-357`). On the streaming path the timeout covers the whole stream rather than its
   first update (`:146-160`, with the reasoning at `:153-154`): a provider that opens a response and then
   stalls is exactly the failure a per-call budget exists to bound.
3. **Tool use.** While `Ai:AllowTools` is false, tools and the tool mode are stripped from the request
   (`:250-254`). That is the difference between telling a model not to act and being unable to hand it
   the means. While it is true, `FilterTools` (`:290-327`) offers a tool only when every registered
   `IChatToolPolicy` allows it (`:310`), and a tool marked consequential only when the request also
   confirms it by name (`:318`). The confirmation is checked on top of the policies, never instead of
   them (`:315-317`), and with no policy at all every tool is stripped (`:300-303`). When the surviving
   tools cannot honor the requested tool mode (none survive, or a `RequireSpecific` mode names a tool the
   filter stripped), the mode falls back to auto so the model answers plainly (`CanHonorToolMode`,
   `:230-240`, applied at `:258-261`). The bound holds on the way back too: a response that calls a tool
   the request did not offer is refused with a `ChatGuardrailException` (`RefuseUnofferedToolCalls`,
   `:340-350`), on the buffered response (`:125`) and at the streamed update that carries the call
   (`:157`), so a function-invocation layer around this client never runs a tool the governance withheld
   (`:37-40`).
4. **Input size.** When `Ai:PerCallInputTokenBudget` is set, an estimated input above the budget fails
   the call locally instead of paying for it remotely (`:359-374`).
5. **Model.** The request goes out naming `Ai:Model`, and a request that names a different model is
   refused (`:264-279`). Adapters differ in whether a per-request model id overrides the one the client
   was built with, so pinning it here makes `PromptContract.Model` mean the same thing on every provider:
   the model the prompt was evaluated against, and the only one it may be sent to (`:46-52`).

The estimate is one public static method, `EstimateInputTokens` (`:168-187`), and it counts four
characters to the token (`:186`), the usual rough rule for English prose. It counts the instructions and
every message's text, reasoning text, tool results and tool-call arguments, a result or argument that is
not a string in its serialized JSON form (`CountCharacters`, `:194-201`), so a tool returning a large
payload counts against the budget like the same text typed by a user. The type documentation is blunt
about what that still cannot see: images, tool schemas, provider-side additions and non-Latin scripts
are all under-counted (`:54-63`). It is a runaway guardrail with headroom, never a billing figure.

One detail that costs nothing and prevents a real bug: the options a caller passes are never mutated.
Each call works on a clone (`BoundedChatClient.cs:244`), so a caller reusing one `ChatOptions` instance
across requests does not silently inherit this client's clamping.

```csharp
// Illustrative of the documented shape: the bounds BoundedChatClient applies.
private ChatOptions Bound(ChatOptions? options)
{
    var bounded = options?.Clone() ?? new ChatOptions();

    // A caller asking for more gets the ceiling; a caller asking for less keeps its number.
    bounded.MaxOutputTokens = bounded.MaxOutputTokens is { } requested
        ? Math.Min(requested, _settings.MaxOutputTokens)
        : _settings.MaxOutputTokens;

    if (!_settings.AllowTools)
    {
        bounded.Tools = null;
        bounded.ToolMode = null;
    }
    else
    {
        // Only the tools every IChatToolPolicy allows (and the caller confirmed, if consequential).
        bounded.Tools = FilterTools(bounded);

        // No tools left, or a RequireSpecific mode naming a stripped tool: fall back to auto.
        if (!CanHonorToolMode(bounded))
        {
            bounded.ToolMode = null;
        }
    }

    // The model is part of the prompt contract, not negotiated per call.
    if (_settings.Model is { } pinned)
    {
        if (bounded.ModelId is { } requestedModel && !string.Equals(requestedModel, pinned, StringComparison.Ordinal))
        {
            var setting = $"{AiSettings.SectionName}:{nameof(AiSettings.Model)}";
            throw new InvalidOperationException(
                $"The request names model '{requestedModel}' but {setting} pins '{pinned}'.");
        }

        bounded.ModelId = pinned;
    }

    return bounded;
}

private CancellationTokenSource CreateLinkedTimeout(CancellationToken cancellationToken)
{
    // Linked, so a caller cancelling early still wins and neither source masks the other.
    var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
    linked.CancelAfter(_settings.Timeout);
    return linked;
}

private void EnforceInputBudget(IReadOnlyList<ChatMessage> messages, ChatOptions options)
{
    if (_settings.PerCallInputTokenBudget is not { } budget)
    {
        return;
    }

    // Four characters to the token, over instructions, text, reasoning, tool results and arguments.
    var estimated = EstimateInputTokens(messages, options);
    if (estimated <= budget)
    {
        return;
    }

    var setting = $"{AiSettings.SectionName}:{nameof(AiSettings.PerCallInputTokenBudget)}";
    throw new InvalidOperationException(string.Create(CultureInfo.InvariantCulture,
        $"The request's estimated input size ({estimated} tokens) exceeds {setting} ({budget} tokens)."));
}
```

On the streaming path, the bound and the budget check run eagerly, outside the iterator
(`BoundedChatClient.cs:137-141`): a request the configuration forbids is refused when it is made, not when
somebody gets around to reading the stream.

## Guardrails: an extension point, two narrow policies, no domain policy

`IChatGuardrail` (`IChatGuardrail.cs:21`) has four members. Three answer with a `GuardrailVerdict`:
`InspectRequestAsync` (`:28-31`), `InspectResponseAsync` (`:38-41`) and `InspectStreamedUpdateAsync`
(`:57-60`), which allows by default. The fourth, `StreamedHoldBackCharacters` (`:77`), is the streamed
window a guardrail asks for, `0` by default. Beside it sits `IChatRequestRedactor`
(`Guardrails/IChatRequestRedactor.cs:25`). An application registers one implementation per concern, and
`GuardrailChatClient` (`GuardrailChatClient.cs:34`) applies every redactor first, so what the guardrails
inspect and what the provider is sent is the redacted request (`:71`, `:201-210`, remark at `:18-20`).
Then it runs every guardrail in registration order, and the first block throws `ChatGuardrailException`
(`ChatGuardrailException.cs:13`, thrown at `GuardrailChatClient.cs:85`, `:168` and `:225`; the same type
is what `BoundedChatClient` throws for an unoffered tool call, `BoundedChatClient.cs:346`).

The framework ships the extension point, two opt-in domain-neutral guardrails and no domain policy, and
the interface documentation says why (`IChatGuardrail.cs:9-14`). `AddPiiRedactionGuardrail`
(`Guardrails/GuardrailServiceCollectionExtensions.cs:34`) registers contact-detail redaction
(`PiiRedactionGuardrail.cs:41`). `AddContentPolicyGuardrail` (`:64`) registers `ContentPolicyGuardrail`
(`ContentPolicyGuardrail.cs:82`), which matches eight built-in prompt-injection markers (`:95-105`) in
user-role and tool-role content, tool results included (`:12-13`, `:37-50`), and redacts, blocks or
ignores them per `InjectionMode` (`Redact` by default,
`ContentPolicySettings.cs:45`), plus any request pattern the host adds and a response-side refusal on
configured blocked patterns; one singleton serves as both a guardrail and a redactor (`ADR-120:40-47`).
It is also the shipped implementation carrying the `IPromptInjectionGuardrail` marker
(`Guardrails/IPromptInjectionGuardrail.cs:21`, implemented at `ContentPolicyGuardrail.cs:82`), which is
what the startup refusal below looks for.
Those two ship because neither judgement varies by application (`ADR-120:498-502`). What counts as an
off-topic answer or a disallowed topic depends on the data the application holds and the jurisdiction it
operates in, so a rule like that baked into a shared package would be wrong somewhere by construction.
That policy stays with the feature that knows what its input is.

Three details in that layer repay attention:

- **The verdict fails closed.** `GuardrailVerdict` is a `readonly record struct` (`GuardrailVerdict.cs:13`)
  whose `default` value reads as a block carrying `UnspecifiedReason` (`:16`), because `Allow` is an
  explicit static (`:25`) and `Block(reason)` refuses a blank reason (`:39-44`). A half-built verdict
  stops the call rather than silently admitting it.
- **The layer is absent when unused, and an undefended host is a startup failure.** `AddMmcaChatClient`
  checks the service *descriptors*, not a resolved service, and adds `GuardrailChatClient` only when an
  `IChatGuardrail` or an `IChatRequestRedactor` is registered (`DependencyInjection.cs:142-143`,
  `:160-166`, comment at `:137-141`), so an empty-loop client never changes the type the container hands
  back. But `Ai:RequireGuardrail` defaults to true (`AiSettings.cs:125`), and what it asks for is a
  prompt-injection defense specifically: a guardrail or redactor whose implementation type is marked
  `IPromptInjectionGuardrail`, read from the descriptor too (`DependencyInjection.cs:144`, `:270-284`).
  An enabled host without one throws at registration with `AddContentPolicyGuardrail(configuration)`
  named as the fix, and the message says outright that `AddPiiRedactionGuardrail()` alone does not
  satisfy it, because it strips contact details, not injected instructions (`:232-245`). A host that
  deliberately wants none sets the flag false, which is a reviewable line rather than an absence nobody
  can see.
- **The streaming path inspects the request and each update before it is yielded**
  (`GuardrailChatClient.cs:93-143`, the before-the-yield comment at `:114-115`). It does not inspect the
  assembled answer: a block stops the stream at that update, and the caller has already seen everything
  released before it. A guardrail that needs context across updates reports a bounded hold-back window
  instead (`IChatGuardrail.cs:62-77`): the client keeps the last N characters unreleased, hands that
  guardrail each update joined to the held tail, and releases an update only once its text has left the
  largest window (`GuardrailChatClient.cs:102-142`, remark at `:24-33`), so the latency cost is N
  characters rather than the whole answer. The content policy asks for 128 characters by default and
  accepts at most 4096 (`ContentPolicySettings.cs:91`, `:94`, `:117`). A match longer than the window
  can still straddle text already released (`IChatGuardrail.cs:74-75`).

A refusal is an exception rather than an empty response, and the reason is recorded on the exception type
(`ChatGuardrailException.cs:8-12`): an empty response is indistinguishable from the model having nothing
to say, and a caller that wants a graceful fallback catches this type specifically.

## Prompts: a versioned contract the framework hashes and gates

`PromptContract` (`PromptContract.cs:23`) is a record of four things: name, version, model and system
prompt. Its `Hash` (`:46`) is the lowercase hex SHA-256 of those four joined with a pipe, each with its
line endings normalized to LF first (`:90-103`), so the same prompt hashes identically on Windows and
Linux and `core.autocrlf` cannot trip a CI gate.

Deriving the identity from all four components is the point. Recorded golden answers are valid for one
exact combination of name, version, model and text, so an edit without a version bump still moves the
hash and the evaluation cannot be skipped by forgetting. The hash is computed on each read rather than
cached, and the remark explains the trap (`:40-45`): a record's generated copy constructor copies fields
verbatim, so a cached hash would survive a `with` expression and describe the prompt the copy was made
*from*, which is exactly the drift this type exists to prevent.

`ToChatOptions` (`:53`) and `Apply` (`:62`) stamp three properties onto the request: `mmca.prompt.name`
(`:26`), `mmca.prompt.version` (`:29`) and `mmca.prompt.hash` (`:32`). That is how the prompt's identity
reaches telemetry: `PromptContract.ReadName` (`:77`) and `ReadVersion` (`:82`) are how the metering layer
reads it back off the options a call carried, and `PromptTaggingChatClient`
(`Chat/PromptTaggingChatClient.cs:21`) puts it on the `gen_ai` span (`DependencyInjection.cs:198`).

`MMCA.Common.AI.Testing` turns that identity into two gates and adds a third that scores the answers,
and the framework runs all three on its own reference contract (`ADR-120:371-402`). `PromptContractPinTestsBase` (`PromptContractPinTestsBase.cs:25`) pins
every contract's hash in a JSON file, and its two facts fail on a contract with no recorded hash (`:39`)
and on a recorded hash that no longer matches its contract (`:60`). `GoldenReplayTestsBase`
(`GoldenReplayTestsBase.cs:31`) replays every case of a corpus through the real code against the answer
recorded for it, with no model, no credential and no network, so it runs on every CI leg (`:7-9`). It
collects every failing case rather than stopping at the first (`:18-21`, the replay fact at `:81`), and
an empty corpus is a failure too (`:108-113`), because an evaluation that evaluates nothing passes
forever. Its second fact closes the other way a corpus goes quiet: each case carries the hash of the
contract it was recorded against, and `EveryGoldenCase_WasRecordedAgainstTheCurrentContract` (`:56`)
fails, naming the cases, when that hash is not the hash of the `CurrentContract` the code ships
(`:40`). Replaying an old answer against a changed prompt would still pass while proving nothing, so the
gate demands a re-recording instead (`:24-28`). The third base, `ScoredCorpusTestsBase`
(`ScoredCorpusTestsBase.cs:19`), scores every committed recording with the deterministic
`IResponseScorer`s its case declares and fails the corpus when the pass rate falls below
`MinimumPassRate` (`:28`, the fact at `:36`). Where the replay proves the code handles each recorded
answer, this proves the recorded answers are still good answers (`:9-11`). The package ships four such
scorers, and the framework's own scored corpus runs at a pass rate of 1.0 (`ADR-120:386-401`).

## Metering: two counters, one histogram, one name

`AiUsageMeter` (`AiUsageMeter.cs:20`) publishes `mmca.ai.input_tokens` (`:29`) and
`mmca.ai.output_tokens` (`:32`) on the meter `MMCA.Common.AI` (`:26`), plus a
`mmca.ai.call.duration` histogram in seconds (`:45`). Every instrument shares four attribution
dimensions, `model`, `prompt_name`, `prompt_version` and `provider` (`AttributionTags`, `:158-168`), and
the histogram adds an `outcome` of `success`, `error` or `canceled` (`:48`, `:51`, `:57`, applied at
`:149` inside `RecordDuration`, `:140-152`).

Those dimensions are chosen to answer the question an unexplained spend jump actually asks. A model swap
moves the per-token price; a prompt revision moves the token count. Tagging by model and by prompt version
resolves the jump to one or the other without opening a log.

One meter name across every application is what makes a dashboard portable: a per-feature meter means a
per-feature query, and the spend question is asked across services, not within one. The histogram is
deliberately not a replacement for `Microsoft.Extensions.AI`'s own
`gen_ai.client.operation.duration`, which the OpenTelemetry layer already publishes on the same meter.
The standard instrument carries the GenAI semantic-convention dimensions; this one carries the prompt
identity and the outcome, so a latency regression is attributable to the prompt that caused it and a
failure rate reads off the same series as the latency (`:36-43`).

`UsageRecordingChatClient` (`UsageRecordingChatClient.cs:38`) is what feeds it, and it records the
provider's own reported numbers rather than an estimate. The type documentation says why it sits here
rather than beside the input-budget check (`:13-15`): a bound has to be decided *before* the call, and a
cost has to be measured *after* it. The `provider` tag is the name the client reports about itself
through `ChatClientMetadata`, with the configured name lowercased as the fallback
(`ResolveProviderName`, `:68-81`). The buffered path records duration on all three outcomes and then the
usage (`:84-117`); the streaming path drives the enumerator by hand rather than with `await foreach`,
because the duration has to be attributed to an outcome and C# forbids a `yield return` inside a `try`
with a `catch` (`:134-136`), and it harvests usage from the `UsageContent` item the provider delivers on
the stream (`RecordUsageIn`, `:185-196`). A streamed call counts as `canceled` until the stream is seen to
end, so a consumer that stops reading early (a guardrail blocking an update, a caller breaking out of its
loop) is never recorded as a success (`:128-132`).

Two absences are deliberate. A usage the provider did not report records nothing (`AiUsageMeter.cs:95-97`,
enforced in `Record` at `:104-127`): an absent number must not read as a zero on a spend dashboard. And
the `Meter` itself is created through `IMeterFactory` and neither retained nor disposed (`:65-70`),
because disposing a factory-owned meter
kills the instrument for every other holder of the same name.

## The layering rule that keeps all of this at one place

A governed boundary that leaks is not a boundary. There are exactly two ways this one leaks, and
`AiDependencyIsolationTestsBase` (`AiDependencyIsolationTestsBase.cs:19`) is the shared fitness function
that closes both, one `[Fact]` each:

- `LanguageModelSdks_ShouldStayAt_TheModelBoundary` (`:24-25`) asserts that no layer outside an
  Infrastructure assembly or the package itself names a vendor SDK: `Anthropic`, `OpenAI`, `Azure.AI` or
  `Microsoft.Extensions.AI` itself.
- `GovernedAiPackage_ShouldStayBehind_Infrastructure` (`:28-29`) asserts that nothing outside
  Infrastructure references `MMCA.Common.AI` at all.

The second rule is the interesting one, and the class documentation explains the failure it prevents
(`:6-13`): a module can take the framework's governed package as a convenience and start passing a
`PromptContract` around as a domain type. Either leak turns "the app calls a model at one place" into
"the model is spread through the app", and a dependency that is everywhere cannot be versioned,
evaluated, capped or swapped.

It ships the way every shared rule in this framework ships: as an abstract base subclassed in each repo's
architecture tests with that repo's architecture map (`:14-17`), one of 218 fitness test methods across 87
abstract `*TestsBase` classes, of which MMCA.Common's own build executes 1020 (`MMCA.Common/FACTS.md:98`,
`:101`). A prompt or a bound must not become a type your domain depends on, and that sentence is a failing
test rather than a code review comment.

## Trade-offs, honestly

- **Guardrails are one of two partial §16 criteria, and together with evaluation they hold the row at
  Implementation 8.** `Ai:RequireGuardrail` asks for a prompt-injection defense, so a host whose only
  guardrail is the PII redactor is refused at startup (`DependencyInjection.cs:232-245`). Two residuals
  remain: the response half of the content policy is inert until a host configures patterns, and the
  streamed path holds back only a bounded window (128 characters by default for the content policy), so
  a match longer than the window can straddle text already released
  (`common-ArchitectureScorecard.md:80`; `ADR-120:511-522`). The framework makes "no injection defense" a startup failure.
  It does not make the defense sufficient: eight markers catch the common phrasings, and a response
  policy with no patterns checks nothing.
- **Retrieval is unexercised, on purpose.** Nothing in the package addresses vector or hybrid search,
  embedding freshness or retrieved-content injection, and ADR-120 leaves the rubric's retrieval
  criterion to the feature that builds one, if one ever is (`ADR-120:528-531`). The scorecard reads it as
  unexercised rather than unmet because the criterion is worded conditionally on such a store existing
  (`common-ArchitectureScorecard.md:80`).
- **The framework ships the evaluation harness, not the evaluation, and the scorecard counts evaluation
  as partial.** The replay client, the golden base, the pin base, the scored-corpus base, four
  deterministic scorers and the protocol are framework code; the corpus, which scorers each case
  declares, the pass-rate threshold and any live-judge tier remain the feature's, because only the
  feature knows what a good answer is. The framework's own reference contract proves the bases work, not
  that any product prompt is good (`ADR-120:523-527`): the scored corpora are reference ones rather than
  a shipped product's (`common-ArchitectureScorecard.md:80`). The package governs the call. It does not make your feature
  evaluable for you.
- **The package governs the call and only the narrowest part of the content.** Contact-detail redaction
  and a small injection-marker list ship; delimiting untrusted input, escaping it, constraining the
  response schema and any domain-specific check stay in the feature that knows what its input is
  (`ADR-120:498-510`). The marker list is eight phrases on purpose, so ordinary prose about instructions
  survives it, which also means it catches the common phrasings rather than every phrasing.
- **Least-privilege tool calling is framework mechanism, not framework policy.** With `Ai:AllowTools`
  true, a tool reaches the model only when every `IChatToolPolicy` allows it and, if consequential, the
  request confirms it (`BoundedChatClient.cs:290-327`), a response calling a tool that was not offered
  is refused (`:340-350`), and tools-on with no policy refuses to start
  (`DependencyInjection.cs:247-254`). What a policy allows is still the application's to write, and the
  rubric's "authorized per caller" (`ArchitectureEvaluationCriteria.md:480`) is only as good as that
  policy.
- **An enabled host can be refused at startup on several counts.** Options validation fails a blank
  `Ai:Provider`, `Ai:Model` or `Ai:ApiKey`, a `Timeout` out of range, an `Ai:CacheTtl` at or below
  zero, and an `Ai:Endpoint` that is relative or, outside Development, not https
  (`AiSettings.cs:171-254`), and a provider name no factory matches (`AiProviderValidator.cs:34`).
  `Ai:RequireGuardrail` with no injection defense and `Ai:AllowTools` with no policy are
  registration-time failures (`DependencyInjection.cs:232-254`), a content-policy pattern that does not
  compile fails the host too, and the model pin turns a `PromptContract` that disagrees with `Ai:Model`
  into a refused call (`ADR-120:479-489`). That is the
  intended direction, and it means adopting the package is more than one line of registration.
- **Off by absence puts a null on the consumer.** No `IChatClient` is registered when `Ai:Enabled` is
  false, only the bound settings (`DependencyInjection.cs:124-135`), so a feature resolves with
  `GetService` and holds a nullable dependency. That is a branch in your code, written once per feature,
  that the framework will not write for you (`ADR-120:461-466`).
- **A cache hit still records usage.** `UsageRecordingChatClient` sits inside the optional response cache
  (`DependencyInjection.cs:36-39`), so a hit counts what the call would have cost rather than what was
  billed. The provider span is absent on a hit, so the two are distinguishable, but a spend graph read
  without that context over-reports (`ADR-120:494-497`).
- **The input budget is an estimate and says so.** Instructions, message and reasoning text, tool
  results and tool-call arguments, four characters to the token; images, tool schemas, provider-side
  additions and non-Latin scripts are under-counted (`BoundedChatClient.cs:54-63`). Treat it as a runaway
  guardrail with headroom. The authoritative numbers arrive after the call.
- **A provider is two references and a name.** A host adds an adapter package beside the governed one,
  calls its registration method and names it in `Ai:Provider`; the governed package cannot fall back to a
  provider it was never handed (`ADR-120:467-471`). Two adapters ship (`MMCA.Common/FACTS.md:24`, `:25`),
  anything else implements `IAiProviderFactory` or goes through the factory overload
  (`DependencyInjection.cs:114`), and a misnamed provider is a boot failure naming the registered ones
  (`AiProviderValidator.cs:34`).
- **An optional package nobody installs governs nothing, and adoption here is one feature.** MMCA.ADC's
  Conference module takes the package in Infrastructure (`MMCA.ADC.Conference.Infrastructure.csproj:19`)
  and its service host takes it with the Anthropic adapter (`MMCA.ADC.Conference.Service.csproj:30`,
  `:33`). The host calls `AddAnthropicAiProvider` (`MMCA.ADC.Conference.Service/Program.cs:239`),
  `AddConferenceAiGuardrails` (`:252`), which registers the PII redactor, the content policy and the
  module's own response guardrail (`MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs:85`, `:96`,
  `:97`, `:104-105`), and `AddMmcaChatClient` (`Program.cs:254`). It adds no meter or trace source of its
  own: `MMCA.Common.Aspire` exports `MMCA.Common.AI` by its literal name
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:43`; `ADR-120:472-476`). Its
  organizer-facing session scoring (`SessionScoringService.cs:47`) is the one product feature in these
  repos that calls a model. MMCA.Store adopts none of it: §16 is N/A there because no product feature
  calls a model (`store-ArchitectureScorecard.md:57`). The rules are proven by exactly one consumer
  (`ADR-120:532-535`).

## Apply this even without MMCA

The shape ports to any stack with a DI container and a vendor SDK. `Microsoft.Extensions.AI` makes it
cheap in .NET because `IChatClient` and `DelegatingChatClient` already exist, but the pattern is older
than the abstraction.

1. **Wrap the vendor client; do not subclass your feature around it.** A delegating decorator per concern
   composes, and a decorator you did not register is a concern you deliberately skipped. Use the vendor
   SDK's own adapter onto whatever common interface your ecosystem has, keep each adapter in its own
   package behind a factory the host registers by name, validate that name at startup, and write no
   transport code of your own: the day you hand-roll the HTTP request is the day the boundary is in the
   wrong place.
2. **Put the bounds outermost, and make them configuration.** An output-token ceiling, a wall-clock
   budget, a tool switch backed by per-tool policy, an optional input ceiling and a pinned model, read
   from one validated settings section. Clamp rather than default: a governance layer a caller can talk
   out of its limits with an argument is documentation. Link your timeout token to the caller's own so
   early cancellation still wins.
3. **Turn the feature off by absence, not by flag.** Register nothing when the dependency is disabled, so
   the code path cannot half-exist against a missing key. A nullable dependency is a branch somebody
   writes once; a boolean is a check everybody has to remember.
4. **Make the prompt a versioned artifact with a computed identity, and gate it.** Name, version, model
   and text, and a hash over all four with line endings normalized first. Compute it on read, never cache
   it in a field. Stamp the name, version and hash onto the request so telemetry carries them. Pin the
   hash in a file a test checks, and replay recorded answers offline in CI with a gate that fails on an
   empty corpus and on a recording made against a different hash. Without that, "did anybody re-evaluate
   this prompt" is a question about somebody's memory.
5. **Count the provider's numbers, not your own, and count them once.** One meter name and one set of
   counter names across every service, with the model, provider, prompt name and prompt version as
   dimensions. Record nothing when the provider reported nothing: an absent number that reads as zero is
   worse than a gap, because a gap is visible.
6. **Ship the guardrail extension point, and only the policies that never vary by application.** Let
   the application register redactors and inspectors for requests, responses and streamed updates, run
   all of them, fail closed on a default verdict, and stop on the first refusal. Make "no prompt-injection
   defense" a startup failure with an explicit, reviewable opt-out, and do not let a policy that defends
   against something else satisfy it. Domain content policy belongs to the feature that knows what its
   input is and which jurisdiction it answers to.
7. **Write the layering rule as a test.** Assert that no vendor SDK name appears outside your
   infrastructure layer, and that your own governed wrapper does not either. The second assertion is the
   one people skip, and it is the one that stops a prompt type from becoming a domain type.

The rule of thumb: **anything you would demand of a database, a payment provider or a message broker, you
have to demand of a model call too, and a model call needs two more things on top: a versioned prompt and
a per-call ceiling. If you cannot say what one call can spend, you do not have a dependency. You have a
subscription with a code path attached.**

---

**What we covered:** why the properties of a model call belong to the call rather than to the feature
that makes it, how `MMCA.Common.AI` composes `BoundedChatClient`, an optional `GuardrailChatClient`,
`UsageRecordingChatClient` and prompt tagging into one governed `IChatClient` over a provider adapter
selected by name, why registering no client when the dependency is disabled beats a flag, the five bounds
and the honest limits of the estimated input budget, `IChatGuardrail` and `IChatRequestRedactor` as an
extension point with two narrow shipped policies, a fail-closed verdict and a registration-time refusal
of a host with no prompt-injection defense, `PromptContract`'s SHA-256 identity over name, version, model
and text, the pin and golden-replay gates built on it and the scored-corpus gate beside them, the `AiUsageMeter` counters and latency
histogram that make spend attributable to a prompt version, and the `AiDependencyIsolationTestsBase`
fitness function that keeps both the vendor SDK and the governed package behind Infrastructure.

**Next in the series:** Article 51, "Four ways to do work later: channels, cron, the outbox and durable internal
commands."

*MMCA.Common is open source. Star the repo, read the 2-minute ADR-120 behind this pattern, or
`dotnet add package MMCA.Common.API` and build the monolith you can extract later.*
- Repo: `https://github.com/ivanball/MMCA.Common`
- This pattern's decision records: `Website/docs-src/adr/120-governed-chat-client-boundary.md` and
  `Website/docs-src/adr/111-ai-session-scoring-governance.md`
- The full 34-category scorecard, §16 included, lives in
  `Website/docs-src/governance/common-ArchitectureScorecard.md` in the docs site.

*Previous: Article 49, "Undo is a feature: saga compensation and the reconciliation backstop." Next:
Article 51, "Four ways to do work later: channels, cron, the outbox and durable internal commands."*

*Tags: .NET, C Sharp, AI, LLM, Software Architecture*

*Notes: 2026-12-11 refresh, re-verified 2026-12-11 against MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:14`,
as of 2026-12-11 at `:4`), audit verdict Needs-edit (run wf_8bed0277-173, 30 drifted claims). Changed this
run (every anchor read this run unless marked carried): framework v1.319.0 to v1.344.0; fitness 186/74/767
to 218/87/1020 (`FACTS.md:98`, `:101`); G28 46 types L0-L6 to 56 types L0-L10
(`00-group-taxonomy.md:82`); the section 16 row moved to `common-ArchitectureScorecard.md:80` and the
weight-total statement to `:104` (row still M4/I8, four met, two partial, one unexercised);
`IAiTokenEstimator` no longer exists in source, so the header source list, the estimator paragraph and the
second code block now use `EstimateInputTokens(messages, options)` (`BoundedChatClient.cs:168-187`, called
at `:366`, four characters per token at `:186`); the estimate counts instructions, message text, reasoning
text, tool results and tool-call arguments (`:54-63`, `CountCharacters` `:194-201`; `ADR-120:490-492`);
the tool bound and the least-privilege trade-off name the response-side refusal `RefuseUnofferedToolCalls`
(`:340-350`, buffered `:125`, streamed `:157`, documented `:37-40`), and `ChatGuardrailException` is also
thrown by `BoundedChatClient` (`ChatGuardrailException.cs:3-7`, `BoundedChatClient.cs:346`);
`IChatGuardrail` has four members, the fourth `StreamedHoldBackCharacters` (`IChatGuardrail.cs:62-77`); the
streaming bullet and the first trade-off describe the bounded hold-back window
(`GuardrailChatClient.cs:24-33`, `:102-142`; `ContentPolicySettings.cs:91` default 128, `:94` maximum 4096,
`:117`; `ADR-120:511-522`); the Prompts section and the evaluation trade-off add `ScoredCorpusTestsBase`
and the four deterministic scorers and drop the "no judge or rubric scoring and no regression threshold"
residual (`ScoredCorpusTestsBase.cs:19`, `:28`, `:36`; `ADR-120:371-402`, `:523-527`;
`common-ArchitectureScorecard.md:80`); `ContentPolicyGuardrail` matches user-role and tool-role content,
tool results included (`ContentPolicyGuardrail.cs:12-13`, `:37-50`); the pipeline diagram marks Logging
Development-only (`DependencyInjection.cs:29`, `:200-205`) and the cache layer's namespaced store and
`Ai:CacheTtl` lifetime (`:176-189`); the settings paragraph and the startup-refusal trade-off add
`CacheTtl` (`AiSettings.cs:143`, default `:42`, validated `:220-225`); the ADC host adds no meter or trace
source of its own (no `AddMeter` or `AddSource` in `Program.cs`; `MMCA.Common.Aspire/Extensions.Telemetry.cs:43`;
`ADR-120:472-476`); every other drifted anchor re-located (lists below). Source drift noted, not edited:
`BoundedChatClient.cs:13` still says "Four bounds" above a five-item list (`:16-53`), re-confirmed
2026-12-11; `common-ArchitectureScorecard.md:80` still says `ContentPolicyGuardrail` matches "user-role
content only", while source matches user-role and tool-role content (`ContentPolicyGuardrail.cs:12-13`,
`:37-40`), and the article follows source. ADR-120 cites the ADC host at `Program.cs:239`, `:252`, `:254`
(`ADR-120:549-550`), which matches current source.
Earlier entries: 2026-11-25 (v1.319.0; 186/74/767, G28 46 types L0-L6, ADR-120 685 lines, the v1.317.0
injection-defense requirement, the https endpoint rule, ADC host `Program.cs:241`, `:253`, `:255`,
`:274-275`); 2026-10-29 (the release before the v1.3xx line; 26 packages, 160 methods across 64
bases with 479 executed, G28 33 types, ADR-120 597 lines, ADC host `Program.cs:147`, `:158`, `:160`,
`:179-180`); 2026-10-22 (v1.250.0; 159/63/458, ADR-120 538 lines, `AiUsageMeter` and
`UsageRecordingChatClient` anchors re-located, canceled-until-the-stream-ends outcome named); 2026-10-08
(v1.233.0; `CanHonorToolMode` added to the tool-use bound and the second code block, 153/61/410);
2026-10-02 (v1.221.0; scoring framing M3/I6 to M4/I9, one package to four, G28 12 types to 32, four
bounds to five, shipped guardrail policies, the AI.Testing gates).
Both code blocks are illustrative of the documented shape rather than byte-for-byte source. The
first is the pipeline diagram from `MMCA.Common/Source/Core/MMCA.Common.AI/DependencyInjection.cs:22-31`,
re-commented (the cache comment adds `:176-189`); the second condenses `BoundedChatClient.Bound`
(`:242-282`), `CreateLinkedTimeout` (`:352-357`) and `EnforceInputBudget` (`:359-374`) into one block, with
both exception messages shortened (`:269-272`, `:373`) and the comments added (the tool-mode comment
paraphrases the `CanHonorToolMode` documentation `:230-236`).*
- *Package source, paths rooted at `MMCA.Common/Source/Core/MMCA.Common.AI/`:*
  - *`AiSettings.cs` (re-read 2026-12-11): `AiSettings : IValidatableObject` `:23`, `SectionName` `"Ai"` `:26`,
    `DefaultMaxOutputTokens` 1024 `:29`, `DefaultTimeout` 30 seconds `:32`, `MaxTimeout` one hour `:39`,
    `DefaultCacheTtl` one hour `:42`, `Enabled` `:50`, `Provider` (string) `:59`, `Model` `:69`, `ApiKey`
    `:81`, `Endpoint` `:88`, `MaxOutputTokens` `:95`, `Timeout` `:101`, `AllowTools` `:108`,
    `RequireGuardrail` default true `:125` (prompt-injection rationale `:110-124`), `EnableCache` `:131`,
    `CacheTtl` `:143`, `PerCallInputTokenBudget` `:151`, `IsDevelopmentHost` `:158`, conditional `Validate`
    `:171-226` (Provider `:178`, Model `:186`, ApiKey `:193`, endpoint call `:201`, Timeout range `:206`,
    `:213`, CacheTtl `:220-225`), `ValidateEndpoint` `:234-254` (absolute `:236`, https outside
    Development `:243-251`), fails-closed `IsDevelopment` `:261-264`.*
  - *`DependencyInjection.cs` (re-read 2026-12-11): pipeline diagram `:22-31` (Logging Development only
    `:29`), ordering rationale `:33-40` (cache-hit usage `:36-39`, prompt tagging `:39-40`),
    injection-defense remark `:43-50`, disabled-host remark `:66-72`, `AiServiceCollectionExtensions` `:78`,
    `AddMmcaChatClient(IConfiguration)` `:89` registering `AiProviderValidator` `:95`, factory overload
    `:114`, bind + `PostConfigure` + `ValidateDataAnnotations` + `ValidateOnStart` `:124-129`,
    register-no-client-when-disabled gate `:131-135`, descriptor checks `:142-143` plus
    `hasInjectionGuardrail` `:144` (comment `:137-141`), `RefuseAnUngovernedHost` call `:146`, `AddMetrics` /
    `TryAddSingleton<AiUsageMeter>` `:148-149`, pipeline build `:151-205` (`BoundedChatClient` with
    `IChatToolPolicy` `:155-158`, `GuardrailChatClient` with redactors `:160-166`, `UsageRecordingChatClient`
    `:168-172`, both-halves cache opt-in `:174-190` with `NamespacedDistributedCache` and `CacheTtl`
    `:176-189`, `enableSensitiveData` `:192`, `UseOpenTelemetry` `:194-197`, `PromptTaggingChatClient`
    `:198`, `UseLogging` Development only `:200-205`), `RefuseAnUngovernedHost` `:227` (remark `:221-226`),
    injection-guardrail refusal `:232-245`, tools-without-policy refusal `:247-254`,
    `IsPromptInjectionGuardrail` `:270-284`, `CreateProviderChatClient` `:299-308` (belt throw `:304-305`),
    `IsDevelopmentHost` `:322-326` (fails-closed remark `:316-321`).*
  - *`Providers/IAiProviderFactory.cs` (re-read 2026-12-11): interface `:20`, `Name` `:26`, `Create` `:43`.
    `Providers/AiProviderValidator.cs`: class `:16`, `ValidateOptionsResult.Fail` `:34` (carried, confirmed
    by this run's audit). Adapters: `MMCA.Common.AI.Anthropic/DependencyInjection.cs:26`
    (`AddAnthropicAiProvider`), `MMCA.Common.AI.Anthropic/AnthropicAiProviderFactory.cs:14` with
    `new AnthropicClient(options).AsIChatClient(...)` `:48`; `MMCA.Common.AI.OpenAI/DependencyInjection.cs:26`
    (`AddOpenAiProvider`), `MMCA.Common.AI.OpenAI/OpenAiProviderFactory.cs:18` with `.AsIChatClient()` `:47`
    (`:48` and `:47` re-read 2026-12-11; the class and DI anchors carried, confirmed by this run's audit).*
  - *`Chat/BoundedChatClient.cs` (re-read in full 2026-12-11): five-bound list `:16-53` (tool policy
    `:28-41`, unoffered-tool refusal `:37-40`, model pin `:46-52`), estimate caveat `:54-63`, no-mutation
    remark `:64-68`, class `:70`, buffered path `:111-127` (refusal `:125`), eager bound/budget `:137-141`,
    `StreamBoundedAsync` `:146-160` (whole-stream comment `:153-154`, per-update refusal `:157`),
    `EstimateInputTokens` `:168-187` (four characters `(characters + 3) / 4` `:186`, comment `:183-185`),
    `CountCharacters` `:194-201`, `CanHonorToolMode` `:237-240` (documentation `:230-236`), `Bound`
    `:242-282` (clone `:244`, clamp `:246-248`, tool strip `:250-254`, `FilterTools` call `:257`, tool-mode
    fallback `:258-261`, model pin `:264-279`, its exception `:269-272`), `FilterTools` `:290-327` (no
    policy `:300-303`, every-policy check `:310`, confirmation-not-override comment `:315-317`,
    consequential `:318`), `RefuseUnofferedToolCalls` `:340-350` (throw `:346`), `CreateLinkedTimeout`
    `:352-357`, `EnforceInputBudget` `:359-374` (estimate call `:366`, exception `:373`).*
  - *`Chat/IChatGuardrail.cs` (re-read 2026-12-11): extension point plus two shipped guardrails and no
    domain policy `:9-14`, hot-path remark `:17-20`, interface `:21`, `InspectRequestAsync` `:28-31`,
    `InspectResponseAsync` `:38-41`, `InspectStreamedUpdateAsync` default Allow `:57-60` (fragment remark
    `:51-56`), `StreamedHoldBackCharacters` default 0 `:77` (summary and remark `:62-76`, a match longer
    than the window `:74-75`).
    `Chat/GuardrailChatClient.cs` (re-read in full 2026-12-11): redact-then-inspect summary `:8-10`, layer
    placement `:12-16`, redaction-first `:18-20`, streaming remark with the hold-back window `:24-33`, class
    `:34`, ctors `:42`, `:51-61`, buffered path `:64-90` (redact `:71`, throw `:85`), streaming path
    `:93-143` (windows read `:102-104`, inspect-before-yield comment `:114-115`, release loop `:128-135`,
    drain `:138-142`), `InspectUpdateAsync` `:149-171` (throw `:168`), `WithTail` `:177-192`, `Redact`
    `:201-210`, `InspectRequestAsync` `:212-228` (throw `:225`).
    `Guardrails/IChatRequestRedactor.cs:25`, `Guardrails/IChatToolPolicy.cs:23`,
    `Guardrails/IPromptInjectionGuardrail.cs:21`,
    `Guardrails/GuardrailServiceCollectionExtensions.cs` (`AddPiiRedactionGuardrail` `:34`,
    `AddContentPolicyGuardrail` `:64`) carried, confirmed by this run's audit.
    `Guardrails/PiiRedactionGuardrail.cs:41` (implements `IChatRequestRedactor` and `IChatGuardrail`, not
    the injection marker), `Guardrails/ContentPolicyGuardrail.cs` (user-role and tool-role content, tool
    results included, `:12-13`, `:37-50`; class implementing `IPromptInjectionGuardrail` `:82`; eight
    `BuiltInMarkers` `:95-105`), `Guardrails/ContentPolicySettings.cs` (`InjectionMode` default `Redact`
    `:45`, `DefaultStreamedHoldBackCharacters` 128 `:91`, `MaxStreamedHoldBackCharacters` 4096 `:94`,
    `StreamedHoldBackCharacters` `:117` with its range `:116`), all re-read 2026-12-11.
    `Chat/GuardrailVerdict.cs`: readonly record struct `:13`, `UnspecifiedReason` `:16`, `Allow` `:25`,
    `Block` `:39-44` (carried, confirmed by this run's audit). `Chat/ChatGuardrailException.cs` (re-read
    2026-12-11): thrown-by summary naming both clients `:3-7`, rationale `:8-12`, class `:13`.
    `Chat/PromptTaggingChatClient.cs:21`.*
  - *`PromptContract.cs` (record `:23`, carried from 2026-11-25, confirmed by this run's audit): property
    keys `:26`, `:29`, `:32`, `Hash` `:46` with the do-not-cache remark `:40-45`, `ToChatOptions` `:53`,
    `Apply` `:62`, `ReadName` `:77`, `ReadVersion` `:82`, hash and normalization `:90-103`.*
  - *`Observability/AiUsageMeter.cs` (class `:20`, carried from 2026-11-25, confirmed by this run's audit):
    `MeterName` `:26`, counters `:29`, `:32`, histogram `:45` with remark `:36-43`, outcomes `:48`, `:51`,
    `:57` (canceled summary `:53-56`), do-not-dispose remark `:65-70`, absent usage records nothing
    `:95-97` (`Record` `:104-127`, null return `:111-114`), `RecordDuration` `:140-152` (outcome tag
    `:149`), `AttributionTags` `:158-168`.*
  - *`Chat/UsageRecordingChatClient.cs` (class `:38`, carried from 2026-11-25, confirmed by this run's
    audit): bound-before/cost-after rationale `:13-15`, `ResolveProviderName` from `ChatClientMetadata` with
    lowercased config fallback `:68-81`, buffered path `:84-117`, canceled-until-the-stream-ends comment
    `:128-132`, hand-driven-enumerator comment `:134-136`, `RecordUsageIn` over `UsageContent` `:185-196`.*
- *Evaluation harness, `MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/`: `GoldenReplayTestsBase.cs`
  (carried from 2026-11-25, confirmed by this run's audit: offline replay summary `:7-9`, collected
  failures and empty corpus `:18-21`, contract-hash remark `:24-28`, class `:31`, `CurrentContract` `:40`,
  `EveryGoldenCase_WasRecordedAgainstTheCurrentContract` `:56`, `EveryGoldenCase_ReplaysAsRecorded`
  `:81`, empty-corpus throw in `LoadCases` `:108-113`); `PromptContractPinTestsBase.cs` (protocol summary
  `:8-23`, class `:25`, `EveryContract_HasARecordedHash` `:39`,
  `EveryRecordedHash_MatchesTheCurrentContract` `:60`); `ScoredCorpusTestsBase.cs` (re-read 2026-12-11:
  summary `:6-12`, still-good-answers sentence `:9-11`, class `:19`, `MinimumPassRate` `:28`, `ScorersFor`
  `:33`, `Corpus_MeetsItsMinimumPassRate` `:36`).*
- *Fitness function:
  `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/AiDependencyIsolationTestsBase.cs`
  (carried, confirmed by this run's audit): two-ways-it-leaks documentation `:6-13`, subclass-per-repo
  instruction `:14-17`, class `:19`, `LanguageModelSdks_ShouldStayAt_TheModelBoundary` `:24-25`,
  `GovernedAiPackage_ShouldStayBehind_Infrastructure` `:28-29`.*
- *ADR-120 (`Website/docs-src/adr/120-governed-chat-client-boundary.md`, 874 lines, re-read
  2026-12-11): the v1.208.0 `ContentPolicyGuardrail` revision `:40-47`, the 2026-11-23 status line
  `:67-71`; decision 7 (a host that inspects nothing does not start) `:245`, decision 10 (evaluation
  harness is framework code) `:371-402` (scorers and `ScoredCorpusTestsBase` `:386-394`, all three bases
  subclassed with a scored corpus at 1.0 `:396-401`); trade-offs `:460-535`: off-by-absence `:461-466`,
  provider is two references and a name `:467-471`, spend under framework names and no host meter
  `:472-476`, an enabled host is refused at startup `:479-489`, input estimate `:490-493`, cache-hit usage
  `:494-497`, two narrow content policies `:498-510` (neither varies by application `:500-502`), streamed
  bounded window `:511-522`, harness not evaluation `:523-527`, retrieval out of scope `:528-531`, one
  consumer `:532-535`; Consequences `:536` (ADC host anchors `:549-550`); revision 2026-11-23 `:685-730`
  (disabled-host wording item 3 at `:710`); revision 2026-11-24 (v1.317.0 injection-defense requirement
  and contract-hashed golden cases) `:731-740`.*
- *ADR-111 (`Website/docs-src/adr/111-ai-session-scoring-governance.md`), Accepted 2026-09-04 and
  **extended, not superseded**, by ADR-120 `:4`: the scoring-specific rules, the prompt-change protocol,
  the two evaluation tiers, the input and output guardrails and the budgeted ceiling alert stay with the
  feature. Its decision 8 (the framework meters the tokens, a budgeted ceiling alert watches the total)
  is at `:296` (re-read 2026-12-11).*
- *Rubric: section 16 heading (`Website/docs-src/governance/ArchitectureEvaluationCriteria.md:469`), intent
  `:471`, applicability `:473`, the seven criteria `:476-482` (least-privilege tool calling `:480`,
  retrieval `:481`), red flags `:485-489`, default weight 2 `:491` (re-read 2026-10-22; the scorecard row
  read this run cites the same lines).*
- *Scorecards (re-read 2026-12-11): MMCA.Common section 16 at weight 2, Maturity 4 / Implementation 8,
  8/16, four met, two partial (guardrails, with two residuals: the response half inert until a host
  configures patterns, and a streamed match longer than the hold-back window straddling released text;
  evaluation, the scored and golden corpora being reference ones rather than a shipped product's), one
  unexercised (retrieval), held at I8 because the 9 band needs every criterion met
  (`Website/docs-src/governance/common-ArchitectureScorecard.md:80`); no N/A rows, 34 rows, weight total
  82 (`:104`). MMCA.Store section 16 N/A, no product feature calls a model
  (`store-ArchitectureScorecard.md:57`).*
- *Numbers (re-read 2026-12-11): framework v1.344.0 (`MMCA.Common/FACTS.md:14`, dated 2026-12-11 at
  `:4`), 30 published packages (`:20`) with `MMCA.Common.AI` `:23`, `MMCA.Common.AI.Anthropic` `:24`,
  `MMCA.Common.AI.OpenAI` `:25` and `MMCA.Common.AI.Testing` `:37`, the metapackage `MMCA.Common`
  referencing none of them (`:90`); 218 fitness test methods across 87 abstract bases (`:98`),
  MMCA.Common's own build executing 1020 (`:101`). Group G28 Common AI Integration, 56 types, levels
  L0-L10 (`Website/docs-src/onboarding/00-group-taxonomy.md:82`, chapter
  `Website/docs-src/onboarding/group-27-common-ai-integration.md`).*
- *Consumer adoption, re-read 2026-12-11:
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/MMCA.ADC.Conference.Infrastructure.csproj:19`
  takes `MMCA.Common.AI`; `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/MMCA.ADC.Conference.Service.csproj`
  takes `MMCA.Common.AI` `:30` and `MMCA.Common.AI.Anthropic` `:33` (csproj anchors carried, confirmed by
  this run's audit); the host's `Program.cs` section comment `:228`, `AddAnthropicAiProvider` `:239`,
  `AddConferenceAiGuardrails` `:252`, `AddMmcaChatClient` `:254`, and no `AddMeter` or `AddSource` call
  (the `MMCA.Common.AI` name is exported by `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:43`);
  `MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs` `AddConferenceAiGuardrails` `:85` registering
  `AddPiiRedactionGuardrail` `:96`, `AddContentPolicyGuardrail` `:97` and the `SessionScoreResponseGuardrail`
  descriptor `:104-105`; `.../Sessions/Scoring/SessionScoringService.cs:47` is the one feature that calls a
  model (taking `IChatClient?` at `:48`, carried). This run's audit found no `MMCA.Common.AI` or
  `Microsoft.Extensions.AI` reference in `MMCA.Store/Source` `*.cs`, `*.csproj` or `*.props` files.*

- Full series index: https://ivanball.github.io/writing.html
