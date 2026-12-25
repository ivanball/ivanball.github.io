# Guides & Specifications

_As of: 2026-12-25._

The narrative documentation for the MMCA platform: adoption guides, business specifications, workflow analyses, and per-concern reference notes. Files are prefixed by the repo they describe (common = the framework, store = the e-commerce app, adc = the conference app).

## Framework (MMCA.Common)

- [Capability Catalog](common-CAPABILITIES.md): everything an adopting team gets, section by section (packages, scaffolding, the architectural core, the extraction path, data, messaging, API, identity, caching, UI, hosting, testing, privacy, governance), with the constraints worth reading before sizing a plan.
- [Getting Started](common-GETTING-STARTED.md): stand up a new application from the `MMCA.Templates` scaffold, in six steps.
- [Small Apps](common-SMALL-APPS.md): the `--database sqlite --no-aspire` floor (no Docker, no SQL Server, no orchestrator), what is deliberately off in it, and when to flip each switch.
- [Build MMCA.ECommerce](common-ECOMMERCE-SAMPLE.md): the two-module store sample (Products + Orders) built end to end from the templates, with the minimum hand-written code.
- [Templates](common-TEMPLATES.md): every parameter of the five templates (`mmca-app`, `mmca-module`, `mmca-command`, `mmca-query`, and `mmca-page`) and of the add-module script.
- [Building by Hand](common-BUILD-BY-HAND.md): the same solution phase by phase, for retrofitting an existing solution or understanding what the scaffold generated (MMCA.Helpdesk is the worked companion).
- [Module Dependency Graphs](common-MODULE-GRAPHS.md): how the modules of ADC, Store and Helpdesk depend on one another, compile-time project references and runtime gRPC calls, generated from the committed project files.
- [Versioning & Breaking-Change Policy](common-VERSIONING.md)
- [Accessibility](common-ACCESSIBILITY.md)
- [Resilience & Business Continuity](common-RESILIENCE.md)
- [Responsive Design & Cross-Browser Support](common-RESPONSIVE.md)
- [Cost & FinOps Notes](common-COST.md)

## MMCA.Store (e-commerce)

- [Business Specification](store-Specification.md)
- [Business Workflow Analysis](store-BusinessWorkflows.md)
- [Navigation Flow](store-NavigationFlow.md)
- [Manual Screen-Reader Pass Runbook](store-ACCESSIBILITY-SCREENREADER-PASS.md)

## MMCA.ADC (conference)

- [Business Specifications](adc-specifications.md)
- [Navigation Flow](adc-NavigationFlow.md)
- [Manual Screen-Reader Pass Runbook](adc-ACCESSIBILITY-SCREENREADER-PASS.md)
- [Integration-Test Tier Rework Plan](adc-IntegrationTestReworkPlan.md)

Related reading: the [Architecture Decision Records](../adr/README.md) and the [governance scorecards](../governance/README.md).
