/* ============================================================================
   Platform figures that originate OUTSIDE this repo.

   The ADR count is derived by the build from docs-src/adr/, so it is not here.
   These four come from MMCA.Common (FACTS.md is their source of truth) and the
   Website repo cannot read that repo at build time: CI checks out this repo
   alone. So they are mirrored here, in one place, and tools/build-docs.mjs
   stamps them into every page that quotes them.

   Before this file existed, resume.html and platform.html each hand-typed
   these numbers and had already drifted apart: the resume claimed 91 fitness
   tests and 51 ADRs while the platform page said 93 and 55.

   TO UPDATE: refresh these against MMCA.Common/FACTS.md as part of the
   consumer sweep that follows a framework release, then `npm run build`.
   ============================================================================ */
window.PLATFORM_FACTS = {
  /* FACTS.md "Published packages" */
  packages: 30,
  /* The same 30 packages, grouped by the layer they serve, for the stack on
     platform.html. The count above is derived from this list at build time, so a
     package added here cannot leave the headline figure behind (the hand-typed
     pill list this replaced had drifted to 13 while the copy still said fifteen).
     `edge` marks the layers that exist to make extraction possible. */
  packageLayers: [
    { name: "Shared", note: "Result pattern, value objects, error handling, DTOs", items: ["MMCA.Common.Shared"] },
    { name: "Domain", note: "Entities, aggregate roots, domain events, specifications", items: ["MMCA.Common.Domain"] },
    { name: "Application", note: "CQRS handlers, the decorator pipeline, the module system", items: ["MMCA.Common.Application"] },
    { name: "Infrastructure", note: "EF Core multi-engine, repositories, caching, outbox, message bus with native RabbitMQ and PostgreSQL transports, multi-tenancy, audit trail, job scheduler; WebAuthn passkeys as an opt-in package", items: ["MMCA.Common.Infrastructure", "MMCA.Common.Passkeys"] },
    { name: "API &amp; transport", note: "Controllers, middleware, idempotency, JWKS, gRPC contracts, an opt-in MCP endpoint", items: ["MMCA.Common.API", "MMCA.Common.Grpc", "MMCA.Common.Mcp"], edge: true },
    { name: "UI", note: "Blazor shared components, MudBlazor theme, web and MAUI clients", items: ["MMCA.Common.UI", "MMCA.Common.UI.Web", "MMCA.Common.UI.Maui"] },
    { name: "Hosting", note: "Aspire service defaults, OpenTelemetry, health checks, broker wiring, YARP gateway composition, and one composed, cloud-neutral service-host start-up", items: ["MMCA.Common.Aspire", "MMCA.Common.Aspire.Hosting", "MMCA.Common.Gateway", "MMCA.Common.ServiceHost"], edge: true },
    { name: "AI", note: "Governed language-model boundary: prompt contracts, bounds, guardrails, tool policy, usage metering; one adapter package per provider and a replay evaluation harness", items: ["MMCA.Common.AI", "MMCA.Common.AI.Anthropic", "MMCA.Common.AI.OpenAI", "MMCA.Common.AI.Testing"], edge: true },
    { name: "Cloud adapters", note: "The core packages carry no cloud SDK apart from the Cosmos DB engine provider: Azure, AWS and Google Cloud each ship as one adapter package covering storage, secrets, the data protection key ring, native push, passwordless database sign-in and telemetry, plus a native broker transport on Azure Service Bus and Amazon SQS; Azure.Startup carries the start-up pieces (Key Vault, the monitor exporter, the key ring) with no persistence or messaging dependency", items: ["MMCA.Common.Azure", "MMCA.Common.Azure.Startup", "MMCA.Common.Aws", "MMCA.Common.Gcp"], edge: true },
    { name: "Testing", note: "Integration bases, architecture rule library, AppHost tier, Playwright and bUnit harnesses, Service Bus emulator fixture", items: ["MMCA.Common.Testing", "MMCA.Common.Testing.Architecture", "MMCA.Common.Testing.Aspire", "MMCA.Common.Testing.Azure", "MMCA.Common.Testing.E2E", "MMCA.Common.Testing.UI"] },
    { name: "Metapackage", note: "MMCA.Common: one reference that bundles the six core packages (Shared, Domain, Application, Infrastructure, API, Aspire) so a standard app starts from a single PackageReference", items: ["MMCA.Common"] },
  ],
  /* FACTS.md "Architecture fitness functions": test methods, not base classes */
  fitnessTests: 226,
  /* Same section: the abstract base classes, and what MMCA.Common's own build runs.
     Not stamped anywhere; tools/check-figures.mjs holds the printed copies to them. */
  fitnessBases: 90,
  fitnessExecuted: 1140,
  /* Tests executed per framework leg by MMCA.Common CI (16,719 on net11.0 and
     16,714 on net10.0, CI run 51640491030, 2026-12-24). Owned by the test-pyramid article (docs-src/articles/test-pyramid.md),
     which carries the CI run it was measured on; rounded down so it survives small swings. */
  frameworkTests: "15,000+",
  /* Store, ADC, Helpdesk */
  referenceApps: 3,
  /* docs-src/governance/ArchitectureEvaluationCriteria.md */
  rubricCategories: 34,
};
