# ADR-105: The Published Data-Residency Claim as a Build Gate

## Status
Accepted (2026-09-01). Revised 2026-10-01 (region matching is a whole-token comparison rather than plain containment; see Revision below). Revised 2026-10-06: the gate runs only on a code diff, so a Markdown-only pull request skipped it at the time. Revised 2026-10-07: anchors refreshed after the v1.233.0 release. Revised 2026-10-21: rubric section 30 title corrected and anchors refreshed after the ADC deploy workflow, the ADC and Store privacy policies and the shipped API baseline moved. Revised 2026-10-26: anchors refreshed after the ADC deploy workflow, the ADC architecture-tests project and the shipped API baseline moved. Revised 2026-11-23: both repos now classify `PRIVACY.md` (and in Store `infra/DISASTER-RECOVERY.md`) as code, so an edit to a residency input alone runs the gate; anchors refreshed after both deploy workflows, the ADC privacy policy, `FindRepoRoot` and the shipped API baseline moved. Revised 2026-12-06: ADC's SQL region is a committed `SQL_LOCATION` literal with no repository-variable override, and its extractor asserts the override is absent and the quoted `SQL_LOCATION="` marker appears exactly once; anchors refreshed after both deploy workflows, the Store privacy policy, the Helpdesk tests project and the shipped API baseline moved. Revised 2026-12-08: anchors refreshed after the ADC deploy workflow and the shipped API baseline moved. Revised 2026-12-18: anchors refreshed after the v1.342.0 to v1.345.0 releases moved the shipped API baseline. Revised 2026-12-21: ADC's SQL moved from westus2 to eastus2, the region its apps already ran in, so its literal reads `SQL_LOCATION="eastus2"` and its denylist gains "West US 2"; anchors refreshed after the ADC deploy workflow and the ADC test moved. Revised 2027-01-01: the reason for ADC's "West US 2" denylist entry is corrected, a trade-off records that `PRIVACY.md` is the only policy text the gate reads, not the pages the apps serve, Context and Decision 10 no longer say that Store publishes its residency sentence, and two statements in the 2026-12-21 revision about what the gate did during the region move are withdrawn.

## Context
Both deployed apps keep their privacy policy at their repo root, and each has a section that tells a
user where their personal data is stored (`MMCA.ADC/PRIVACY.md`, `MMCA.Store/PRIVACY.md`).
That sentence is a commitment about a named jurisdiction (a public one in ADC, whose Gateway serves
the policy), and it is one of the few parts of a privacy policy that a reader could in principle
check against reality.

It is also the part most likely to be quietly wrong. The region a policy names is typed once, by a
human, at the moment the policy is written. The region where the databases holding that data are
actually provisioned lives in infrastructure code that moves for reasons having nothing to do with
the policy: ADC pins its SQL server's region to a literal committed inside its deploy workflow, a
setting separate from where its Container Apps run, and until 2026-12 the two differed because the
subscription blocked the SQL resource provider in the resource group's own location
(`MMCA.ADC/.github/workflows/deploy.yml`); Store runs single-region and records that region
as a single sentence in its DR runbook (`MMCA.Store/infra/DISASTER-RECOVERY.md`). Either can move
without anyone opening `PRIVACY.md`, and the failure is silent: nothing breaks, no test goes red, no
alert fires, and the app keeps serving traffic while the published claim is false. This workspace had
exactly that gap, which is why ADC's guard still carries explicit blocks on the stale claims its
policy once made
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/DataResidencyTests.cs`).

The compliance surface around this is already fitness-enforced wherever a compiler can see it.
ADR-005's erasure path is guarded by `PiiConventionTestsBase`, which fails the build when a domain
entity carrying a `[Pii]` property does not implement `IAnonymizable`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/PiiConventionTestsBase.cs`).
Residency is not a property of any type, so that technique does not reach it: the claim lives in
prose and the truth lives in a workflow file or a runbook. It is a doc-to-infrastructure consistency
problem, the same shape ADC already solves for SLO alerts by embedding the Bicep template and the
operations runbook into the architecture test assembly and pairing them
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/MMCA.ADC.Architecture.Tests.csproj`, ADR-062), and the same shape ADR-081 solves for the cost baseline at deploy time.

## Decision
**The published data-residency claim is a build-gated assertion. A shared fitness base parses the
region where a repo actually provisions its PII-bearing storage from that repo's own infrastructure
source of truth, and fails the build unless the repo's `PRIVACY.md` states that region.**

1. **One shared base, one test, authored in the framework.** `DataResidencyTestsBase`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/DataResidencyTestsBase.cs`)
   declares a single `[Fact]`, `PrivacyPolicy_DataStorageRegion_MatchesDeployedRegion`,
   and names the rubric category it serves in its own summary (rubric section 30, Compliance, Privacy & Data Governance). It is one of the abstract bases in that package's
   `Bases/` directory (count in `MMCA.Common/FACTS.md`), so it is subclassed per repo rather than copied.

2. **The repo supplies its own source of truth.** The only abstract behavior is
   `ExtractDeployedRegion(string repoRoot)`, documented to parse the region from whatever the
   repo actually provisions from (a workflow default, an infra runbook, a Bicep parameter) and to
   assert with a clear `because` when its expected marker is missing rather than return an empty
   string. The base makes no assumption about where a repo's truth lives.

3. **Both files are read from the working tree, not embedded.** The test locates the repo root by
   walking up from the test assembly's base directory to the directory holding `{RepoToken}.slnx`
   (via
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/ArchitectureMapBase.cs`), then
   reads `PRIVACY.md` from that root. The repo identity comes from the same `IArchitectureMap`
   every other rule in the package takes.

4. **Absence fails, it does not pass.** The extracted region must be non-null and non-whitespace
   before any comparison happens, with the stated reason that the region must be parseable from the
   repo's infrastructure source of truth. A repo whose marker has been renamed or deleted
   goes red rather than silently comparing nothing.

5. **Matching is whitespace-insensitive and case-insensitive, in both directions.** `Normalize`
   strips every whitespace character and upper-cases the rest (CA1308 rationale), and the protected static `ContainsRegionClaim` applies it to the policy text and to the
   extracted region alike, so a policy written in prose form matches an Azure region token
   written without spaces. The assertion is a whole-token match: an occurrence
   counts only when no digit follows it and the text before it does not end in an Azure
   directional prefix (the five prefixes), so `westus` does not match "West US 2"
   and `centralus` does not match "South Central US" (pinned by
   `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/DataResidencyTestsBaseTests.cs`).

6. **A denylist blocks stale and copied claims from returning.** `ForbiddenResidencyClaims` is a
   virtual, empty-by-default list; every entry is asserted absent from the policy through the
   same whole-token comparison, with a failure message stating that the claim is stale or belongs to another
   deployment. This is what a positive match alone cannot catch: a policy can name the correct region
   and still carry a contradicting sentence beside it.

7. **ADC parses its deploy workflow.** `DataResidencyTests`
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/DataResidencyTests.cs`)
   reads `.github/workflows/deploy.yml`, asserts the workflow carries
   no `SQL_LOCATION_OVERRIDE` at all, finds the `SQL_LOCATION="` marker, asserts
   it is present and that the quoted marker appears exactly once, and takes
   the letters and digits that follow it as the region. Both checks are literal string
   searches: an unquoted or single-quoted second assignment, or an override under another variable
   name, would not trip them. There is deliberately no repository-variable override,
   because a value read from `vars.*` at run time would be invisible to the test. That
   committed literal, `eastus2` since the 2026-12-21 move, is the region ADC's SQL server and
   databases land in (`MMCA.ADC/.github/workflows/deploy.yml`). Its denylist carries two
   entries, the pre-migration "central United States" claim and "West US 2", where SQL ran until the
   move. The second is not redundant: the policy names East US 2 twice, once for the
   databases and once in the sentence about backups and security logs made before the move, so the
   positive match alone would still pass if the database sentence named the old region.

8. **Store parses its DR runbook.** `DataResidencyTests`
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/DataResidencyTests.cs`) reads `infra/DISASTER-RECOVERY.md`, finds the single-region sentence by its `one region (`
   marker and takes the comma-terminated token that follows, asserting both the marker and the
   terminator are present. Its
   denylist carries two entries, the regions belonging to the other deployment, so a policy paragraph
   copied between the two repos fails.

9. **It runs in the ordinary fitness suite, with no credentials and no cloud calls.** The rule lives
   in each repo's `*.Architecture.Tests` project and executes wherever that repo's `CI.slnf` test
   step runs, like every other architecture rule; in CI that step runs only when the diff is
   classified as code (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). The classifier counts the Markdown the
   architecture tier reads as code, among them the residency inputs: `PRIVACY.md` in both repos and, in Store, `infra/DISASTER-RECOVERY.md`
   (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`),
   so an edit to either residency input runs the rule even when nothing else changed. Unlike the deploy-time gates it never authenticates to Azure and
   never reads live resource state: both of its inputs are committed files.

10. **Adoption is exactly the two deployed apps.** ADC and Store subclass the base; MMCA.Helpdesk
    references the same package
    (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/MMCA.Helpdesk.Architecture.Tests.csproj`)
    but declares no `DataResidencyTests` and has no `PRIVACY.md`. MMCA.Common derives from the base only
    through a private probe that pins the comparison helper, deliberately not collected as a test
    (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/DataResidencyTestsBaseTests.cs`),
    so it carries no residency gate of its own. The
    base is available to any consumer; it applies to a repo whose `PRIVACY.md` states a residency
    claim, which today is the two apps with users.

11. **The base is frozen public API.** The type, its constructor, the `[Fact]`, the abstract `Map`
    and `ExtractDeployedRegion`, the static `ContainsRegionClaim`, and the virtual
    `ForbiddenResidencyClaims` are all in the package's
    shipped baseline
    (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/PublicAPI.Shipped.txt`),
    so reshaping the extension point is a reviewable text diff and a breaking change under ADR-015.

## Rationale
- **The statement with the most legal weight had the least enforcement.** Every other compliance
  claim in these repos is backed by code a rule can inspect: erasure by `IAnonymizable`, PII marking
  by `[Pii]`, export by a contract. Residency was backed by a sentence, and a sentence is the one
  artifact nothing in the build was reading.
- **The truth has to be per repo, because the deployments genuinely differ.** ADC's SQL region is set
  independently of its compute region, and for a subscription-level reason the two differed until
  2026-12 (`MMCA.ADC/.github/workflows/deploy.yml`), while Store's whole footprint is one region
  documented in its DR runbook. A single hardcoded extractor would have fit neither; leaving only
  `Map` and `ExtractDeployedRegion` abstract keeps the assertion, the normalization and the
  denylist shared while the parsing stays local.
- **Build time is the right time, because both inputs are committed.** ADR-081's cost baseline has to
  query Azure, because the thing it guards is live resource configuration that drifts by hand. What a
  repo claims and what it declares it will provision are both files in the repo, so the cheapest and
  earliest place to compare them is the test suite that already runs on every code pull request, with no
  OIDC, no subscription access and no deploy pipeline involvement.
- **A denylist is the only defense against the copy-paste failure.** The two policies are
  structurally similar documents in sibling repos, and the realistic drift is a paragraph carried
  across or a pre-migration sentence left behind. A positive match passes both of those; naming them
  explicitly does not.
- **Failing on an unparseable marker beats defaulting.** The base insists on a non-empty region
  (`DataResidencyTestsBase.cs`) and both subclasses assert their marker exists, so renaming the
  workflow variable or reformatting the runbook sentence produces a red build with a message naming
  the expected marker, rather than a gate that quietly stops checking.
- **Shipping the rule as a package base matches how every other fitness rule is shared.** ADR-058's
  posture applies: the rule is authored once, versioned with the framework, and adopted as a short
  subclass, so a fix to the comparison logic reaches every consumer through a version bump instead of
  a copy-edit in each repo.

## Trade-offs
- **It proves the policy agrees with a file, not with Azure.** Both extractors read committed text.
  A database provisioned by hand into another region, a restore into a different geography, or a
  geo-redundant backup target is invisible to this gate. In ADC's case the marker parsed is a
  committed shell literal (`MMCA.ADC/.github/workflows/deploy.yml`) that no repository variable
  overrides, so the file is the deploy's input, but nothing compares it with the server Azure
  actually holds.
- **It reads `PRIVACY.md`, not the page a user opens.** That file is the only policy text the gate
  opens; its other input is the repo's infrastructure file. ADC's Gateway serves a second copy, `wwwroot/privacy.html`, at `/privacy`
  (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs`), and the only test that compares the two
  copies, `PrivacyMarkdownAndPrivacyHtml_StateTheSameEffectiveDate`
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/LegalDocumentConsistencyTests.cs`),
  compares their effective dates, so a stale region in the served page alone passes the build. Store's
  Gateway serves no policy page (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`), and the
  `/privacy` page in its UI is a shorter text that names no storage region
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/Pages/Info/StoreInfo.resx`), so there the
  gate covers the repo document only.
- **A whole-token match is looser than equality.** The assertion is that some whole-token occurrence
  of the region exists in the policy (`DataResidencyTestsBase.cs`, loop), so a policy
  naming several regions passes as long as one of them matches, and a match anywhere in the document counts, including in a sentence
  that is not the residency statement. The denylist is the only counterweight and it is hand
  maintained.
- **The whole-token guard is a heuristic.** Adjacent regions are told apart by a digit check and a
  hardcoded list of five directional prefixes (`DataResidencyTestsBase.cs`), not by a
  catalogue of Azure region names, so a region spelling that neither rule anticipates is not
  separated from its neighbour.
- **The markers are load-bearing strings inside files maintained for other reasons.** Renaming the
  workflow's `SQL_LOCATION` variable or repeating its quoted `SQL_LOCATION="` marker, or reflowing the DR sentence so
  its comma moves, breaks the build in a repo where nobody touched the privacy policy
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/DataResidencyTests.cs`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/DataResidencyTests.cs`). That
  is the intended fail-loud posture, but the cost lands on an unrelated edit.
- **The gate depends on a hand-kept path list.** Both repos classify any other `*.md` path as
  docs-only (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`),
  and the `CI.slnf` test step runs only on a code diff (ADC, Store). The residency
  inputs run the gate only because they are named in the code carve-out just above (ADC, Store); a repo that moved its residency truth into a Markdown file not on that list would see an
  edit to it alone merge without the test, and the drift would surface on the next code pull request.
- **The suite needs the repo working tree.** `FindRepoRoot` walks up for `{RepoToken}.slnx` and throws
  when it is absent (`ArchitectureMapBase.cs`), so this rule cannot run from a copied artifact
  the way an assembly-only rule can.
- **One region per repo, one storage class.** The model is a single string compared against a single
  policy. A second store of personal data in another location (blob storage, a broker's retained
  payloads, log analytics retention) has no representation here.
- **Nothing detects a missing subclass.** A consumer that publishes a `PRIVACY.md` and never derives
  from the base gets no failure and no warning; the gate exists only where someone opted in. The
  framework ships the rule, the repo has to adopt it.

## Revision (2026-10-01)
Region matching moved from plain containment to a whole-token comparison. The protected static
`ContainsRegionClaim` (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/DataResidencyTestsBase.cs`)
normalizes both sides and accepts an occurrence only when no digit follows it and no Azure directional
prefix precedes it; both the positive assertion and the denylist go through it. It narrows the prefix weakness this record previously listed as a trade-off: a
shorter region token no longer matches its numbered sibling or a sibling formed by a preceding
directional word, as pinned by
`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/DataResidencyTestsBaseTests.cs`.
A directional suffix is not checked, so `brazilsouth` still matches "Brazil Southeast" (the
heuristic trade-off above).
The helper is shipped public API (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/PublicAPI.Shipped.txt`).
Decisions 5, 6, 10 and 11, the Rationale wording on abstract members and two Trade-offs are updated
to match; the remaining edits refresh citations (`deploy.yml`, `PRIVACY.md`, `DataResidencyTestsBase.cs`,
`ArchitectureMapBase.cs`) and replace the restated abstract-base count with a link to `MMCA.Common/FACTS.md`.

## Revision (2026-10-06)
- Decision 9 and the Rationale no longer claim the rule runs on every pull request: the `CI.slnf`
  test step is gated on a code diff (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`) and any `*.md` path is classified docs-only
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`).
- A new trade-off records that a Markdown-only pull request (a `PRIVACY.md` edit, or in Store a DR
  runbook edit) skips the gate until the next code pull request.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The decision, the ADC marker and its `westus2` default, and the override
variable are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The decision, both extractors, the ADC `SQL_LOCATION_OVERRIDE:-` marker
and its `westus2` default, the Store `one region (` marker and the published regions (West US 2 for ADC's
Azure SQL databases, Central US for Store) are unchanged; one name was wrong.

1. Decision 1 now gives rubric section 30 its actual title, Compliance, Privacy & Data Governance
   (`Website/docs-src/governance/ArchitectureEvaluationCriteria.md`).
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision, both extractors, the ADC `SQL_LOCATION_OVERRIDE:-` marker
and its `westus2` default, the code-diff gating of the test step, the Store anchors and every shipped API
member are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision, both extractors, the ADC `SQL_LOCATION_OVERRIDE:-` marker
and its `westus2` default, the code-diff gating of the test step and every shipped API member are unchanged;
the change classifier no longer treats the residency inputs as docs-only.

1. Both `changes` classifiers now count the Markdown the architecture tier reads as code, among them
   the residency inputs: `PRIVACY.md` in both repos (`MMCA.ADC/.github/workflows/deploy.yml`, comment) and also
   `infra/DISASTER-RECOVERY.md` in Store (`MMCA.Store/.github/workflows/deploy.yml`, comment), ahead of the generic `*.md` docs-only rule (ADC, Store). A pull request
   that edits only `PRIVACY.md`, or in Store only the DR runbook, therefore runs this test. Decision 9
   now states the carve-out, and the trade-off that a Markdown-only pull request skips the gate is
   replaced by the narrower one that the gate depends on that path list.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision, the shared base, the Store extractor, the code-diff gating
of the test step, the residency carve-out in both change classifiers and every shipped API member are
unchanged; the ADC extractor no longer parses an overridable default.

1. ADC's SQL region is now a committed literal, `SQL_LOCATION="westus2"`
   (`MMCA.ADC/.github/workflows/deploy.yml`, rationale comment), and the workflow carries no
   `SQL_LOCATION_OVERRIDE` and no `AZURE_SQL_LOCATION` mapping. The ADC extractor
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/DataResidencyTests.cs`) asserts the
   override is absent, finds the `SQL_LOCATION="` marker, asserts it is present and that the quoted marker
   appears exactly once, and takes the letters and digits after it; its comment records that there is
   deliberately no repository-variable override. Context and Decision 7 now describe the literal, the first
   trade-off drops the override run that the test could not see (the file-not-Azure limit stands), and the
   marker trade-off names the `SQL_LOCATION` variable and the quoted-marker exactly-once assertion.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision, the shared base, both extractors, the committed ADC
`SQL_LOCATION="westus2"` literal (still the only `SQL_LOCATION` assignment, with no `SQL_LOCATION_OVERRIDE` in
the workflow), the code-diff gating of the test step, the residency carve-out in the change classifier and
every shipped API member are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision, the shared base, both extractors, the committed
ADC `SQL_LOCATION="westus2"` literal, the code-diff gating of the test step, the residency carve-out
in both change classifiers and every shipped API member are unchanged; only the shipped API baseline
lines moved, and they are re-pointed in Decision 11.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-21)
ADC's databases moved from westus2 to eastus2, next to its Container Apps, once Microsoft lifted the
subscription's block on SQL in eastus2. An Azure SQL server cannot change region, so the move made a
new server and copied the four databases into it (`MMCA.ADC/infra/SQL-REGION-MOVE.md`). The gate did
its job during the move: the pull request that changed the literal had to change `PRIVACY.md` and the
Gateway's `privacy.html` with it, and `DataResidencyTests` failed on the old West US 2 text before
they did. The decision, the base class and every shipped API member are unchanged.

1. ADC's literal is `SQL_LOCATION="eastus2"`
   (`MMCA.ADC/.github/workflows/deploy.yml`, its comment), still the only
   `SQL_LOCATION` assignment, with no override.
2. ADC's denylist gains "West US 2" (`DataResidencyTests.cs`, explained). Because the
   policy names East US 2 for the application servers as well, the positive match would pass with a
   stale database region; the denylist entry is what catches that.
3. The published policy now names East US 2 and states that backups and security logs made before
   the move stay in another United States region until they expire.
4. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The decision, the shared base, both extractors, the committed ADC
`SQL_LOCATION="eastus2"` literal and both denylists are unchanged; one stated reason was wrong, one
limit was missing, and two statements in the 2026-12-21 revision do not hold.

1. Decision 7 gives the current reason for ADC's "West US 2" denylist entry. In `MMCA.ADC/PRIVACY.md`
   the sentence about the application servers says "in the same region" and does not name the region;
   the second East US 2 mention is in the sentence about backups and security logs made before the
   move. That second mention is what would satisfy the positive match beside a stale database region. This
   also corrects item 2 of the 2026-12-21 revision.
2. The 2026-12-21 statement that `DataResidencyTests` failed on the old West US 2 text before the
   documents changed is withdrawn as unsupported: no recorded run shows that failure.
3. The 2026-12-21 statement that the gate forced the policy edits is withdrawn too. Before the move
   the denylist held only "central United States" and the policy already named East US 2 for the
   application servers, so changing the literal alone would have satisfied `ContainsRegionClaim`. The
   change that moved the region added the "West US 2" entry by hand, and that entry is what rejects
   the old text. Nothing in this gate reads `privacy.html`. The move exposed the any-occurrence
   weakness that Trade-offs already lists.
4. A new trade-off records that `PRIVACY.md` is the only policy text the gate reads: the region in ADC's served
   `privacy.html` is not checked, and Store's in-app `/privacy` page names no region. Context now
   says the apps keep their policy at the repo root rather than publish it there, and calls the
   residency sentence public for ADC only. Decision 10 applies the base to a repo whose `PRIVACY.md`
   states a residency claim, not to one that publishes it.

## Related
[ADR-009](009-resilience-and-recovery-objectives.md) (the single-region acceptance a consumer must
declare: this record is what keeps the published claim honest about which region that is),
[ADR-005](005-soft-delete-vs-erasure.md) (the erasure path guarded by the sibling section 30 fitness
function, `PiiConventionTestsBase`),
[ADR-076](076-data-subject-export.md) (the export half of the same compliance surface, enforced in
code rather than in prose),
[ADR-015](015-architecture-fitness-functions.md) (the fitness-function posture this rule extends from
code shape to a published document, and the public-API baseline that freezes its extension point),
[ADR-058](058-runtime-conformance-suites-as-a-package.md) (rules authored once in a package and
adopted as thin per-repo subclasses),
[ADR-062](062-slo-alerting-as-code.md) (the other doc-to-infrastructure pairing gate: alert specs
against runbook sections),
[ADR-081](081-cost-baseline-deploy-gate.md) (the deploy-time sibling, which has to query live Azure
state because its subject is live configuration rather than committed text).
