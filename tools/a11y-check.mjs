/* ============================================================================
   Accessibility gate: axe-core against every page type, in BOTH themes.

   The site claims WCAG 2.1 AA with zero violations, so this keeps that honest.

   Why not pa11y-ci: it bundles axe 4.2 (2021), which cannot evaluate this
   stylesheet's CSS custom properties or its color-mix() header background. It
   reported color-contrast failures on body text measured at 16.4:1 against a
   4.5:1 requirement. Silencing those would have meant an exclusion list broad
   enough to hide a real regression. Driving current axe-core through puppeteer
   costs a few lines and checks what is actually on the page.

   Both themes matter: the palette swaps entirely via [data-theme], so a
   light-only run tests half the site.

   Run: npm run a11y      (expects a server already on PORT, default 8080)
   ============================================================================ */
import puppeteer from "puppeteer";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");

const PORT = process.env.PORT || "8080";
const BASE = `http://127.0.0.1:${PORT}`;

/* One of each page type. The eight root pages are hand-authored; the two docs
   pages cover the generated shell and the sidebar layout; the article page adds
   the byline, hero, standfirst and series pager; the onboarding chapter adds the
   collapsed citation chips and their Citations toggle; the rubric adds a task list; the
   backlog adds tables wider than the column. */
const PATHS = [
  "/index.html",
  "/resume.html",
  "/platform.html",
  "/ai.html",
  "/writing.html",
  "/speaking.html",
  "/contact.html",
  "/privacy.html",
  "/404.html",
  "/docs/index.html",
  "/docs/adr/001-manual-dto-mapping.html",
  "/articles/transactional-outbox-dotnet.html",
  "/docs/onboarding/group-27-common-ai-integration.html",
  "/docs/governance/ArchitectureEvaluationCriteria.html",
  "/docs/governance/common-RemediationBacklog.html",
];

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

/* The search dialog is identical on all 126 pages, so it is exercised once
   rather than on every page in the list. */
const SEARCH_PATH = "/index.html";

const browser = await puppeteer.launch({
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

let violationCount = 0;
const failures = [];

for (const p of PATHS) {
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage();
    /* Set the theme the way the site does, before first paint, so the run sees
       the same computed colors a visitor would. */
    await page.evaluateOnNewDocument((t) => {
      try { localStorage.setItem("mmca-theme", t); } catch { /* first-visit path */ }
      document.documentElement.setAttribute("data-theme", t);
    }, theme);
    await page.goto(BASE + p, { waitUntil: "networkidle0" });
    await page.evaluate(axeSource);
    const result = await page.evaluate(
      (tags) => window.axe.run(document, { runOnly: { type: "tag", values: tags } }),
      TAGS
    );

    /* The search dialog is display:none until opened, so the pass above cannot
       see it: its contrast, its labelling and its result list would go unchecked
       on a site where it is reachable from every page. Open it once, with real
       results on screen, and check that state too. */
    let openResult = { violations: [] };
    if (p === SEARCH_PATH) {
      await page.evaluate(() => document.querySelector("[data-search-open]").click());
      await page.type("#site-search-input", "outbox", { delay: 5 });
      await page.waitForFunction(() => document.querySelectorAll(".search-result").length > 0, { timeout: 10000 });
      openResult = await page.evaluate(
        (tags) => window.axe.run(document, { runOnly: { type: "tag", values: tags } }),
        TAGS
      );
    }
    await page.close();

    for (const v of result.violations) {
      violationCount += v.nodes.length;
      failures.push({ page: p, theme, id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => n.target.join(" ")) });
    }
    for (const v of openResult.violations) {
      violationCount += v.nodes.length;
      failures.push({ page: `${p} (search open)`, theme, id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => n.target.join(" ")) });
    }
  }
}

await browser.close();

if (failures.length === 0) {
  console.log(`axe-core: no WCAG 2.1 AA violations across ${PATHS.length} pages in light and dark, including the search dialog open with results.`);
  process.exit(0);
}

console.error(`axe-core: ${violationCount} violation(s) across ${failures.length} page/theme combination(s).\n`);
for (const f of failures) {
  console.error(`${f.page} [${f.theme}]  ${f.id} (${f.impact}): ${f.help}`);
  for (const t of f.nodes) console.error(`    ${t}`);
}
process.exit(1);
