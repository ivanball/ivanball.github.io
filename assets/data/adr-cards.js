/* ============================================================================
   The decisions featured on the Platform page.

   This file IS the list: tools/build-docs.mjs renders exactly these entries, in
   ADR order, and links to the full index for the rest. The build fails if a key
   has no record in docs-src/adr/. Keep it to about a dozen: every summary here is
   hand-written, nothing regenerates it, and a longer list drifted from the code
   (24 rows of 84 were wrong or outdated when it was last checked, 2026-12-24).
   Check each summary against the code when its ADR is revised, or when
   `npm run site-drift` reports that a source listed for it in
   tools/page-sources.json has changed.
   ============================================================================ */

window.ADR_CARDS = {
  "003": { title: "The transactional outbox", summary: "Over a broker, events are saved in the same transaction as the data and delivered at least once. A monolith turns the same outbox on with one setting." },
  "004": { title: "Cross-service sign-in with JWKS", summary: "Extracted services validate the Identity service's RS256 tokens through its published keys, so no token-signing secret is shared." },
  "006": { title: "Database per service", summary: "Each service owns its database: one context class per engine, one instance per database." },
  "008": { title: "Monolith to services behind a gateway", summary: "One service host per module behind a YARP gateway. Transport stays at the edge, which keeps the move reversible." },
  "014": { title: "CQRS decorator pipeline", summary: "Thin handlers behind a decorator chain whose order is load-bearing and pinned by a test." },
  "015": { title: "Architecture fitness functions", summary: "The rules gate the build twice: a compile-time layer guard and a shared library of architecture tests." },
  "017": { title: "Request idempotency", summary: "One attribute replays the stored answer when a client retries with the same Idempotency-Key." },
  "035": { title: "Optimistic concurrency", summary: "The row version is read as an ETag and returned in If-Match. A stale write gets 412, and a write without one gets 428." },
  "073": { title: "Multi-tenancy", summary: "An opt-in tenant filter works alongside soft-delete, a write interceptor refuses cross-tenant writes, and a per-tenant connection string buys full isolation." },
  "080": { title: "Rollout with automatic rollback", summary: "A production deploy ends in a smoke test. If it fails, any app that is not serving returns to its last healthy revision. The database schema is never rolled back." },
  "120": { title: "A governed AI boundary", summary: "Language-model calls go through one boundary that applies prompt contracts, guardrails, and usage metering." },
  "138": { title: "MCP endpoint over module queries", summary: "Opt-in and read-only. Each tool declares who may call it, or the endpoint refuses to start." },
};
