# Architecture Governance

The governance artifacts behind the MMCA platform: the shared 34-category evaluation rubric, and each repo's evidence-based scorecard plus its remediation backlog. Every score cites real code (path and line), and every backlog item traces to a rubric category.

## The rubric

- [Architecture Evaluation Criteria](ArchitectureEvaluationCriteria.md): the 34-category rubric (Maturity 0-4 and Implementation 0-10 per category) that the framework and the two production apps are scored against.
- Rubric version 2 (2026-09-04) replaced §10 and §16 in place (Messaging & Integration Architecture; AI-Native Application Architecture) and added criteria across eleven categories, keeping 34 categories and stable numbering: [ADR-110](../adr/110-rubric-v2-category-realignment.md).

## Scorecards and backlogs

| Repo | Scorecard | Remediation backlog |
|------|-----------|---------------------|
| MMCA.Common (framework) | [Scorecard](common-ArchitectureScorecard.md) | [Backlog](common-RemediationBacklog.md) |
| MMCA.Store (e-commerce) | [Scorecard](store-ArchitectureScorecard.md) | [Backlog](store-RemediationBacklog.md) |
| MMCA.ADC (conference) | [Scorecard](adc-ArchitectureScorecard.md) | [Backlog](adc-RemediationBacklog.md) |

## Who scores this

**The scores are self-assessed.** The owner of the framework scores them, with AI agents that read the code. No outside party has reviewed them.

- **How a score is set:** each category is scored from the current code, configuration and CI. A second agent pass challenges a score that changed or was flagged; an unchanged score gets one pass.
- **What it rests on:** the files each scorecard cites, the backlog of known gaps, and the rubric above.
- **What you can check yourself:** the citations for [MMCA.Common](https://github.com/ivanball/MMCA.Common), which is public. MMCA.ADC and MMCA.Store are private, so their citations cannot be checked from outside.
- **How to object:** [open an issue in MMCA.Common](https://github.com/ivanball/MMCA.Common/issues) with the category and the evidence that points the other way.

## How these are maintained

Scores are re-verified from source on a cadence: each category is scored by reading the current code, config, and CI (never rolled forward), and any change lands with the evidence that justifies it. The backlogs record what was found, what shipped, and what was consciously accepted as-is. Framework-wide numbers (package count, ADR range, fitness-function totals) are owned by [FACTS.md](https://github.com/ivanball/MMCA.Common/blob/main/FACTS.md) in the MMCA.Common repo.

Related reading: the [Architecture Decision Records](../adr/README.md) document the decisions these scorecards measure.
