/* ============================================================================
   Phone-width gate: no page may scroll sideways at 390 px.

   One long unbroken token (a type name, a file path, a wide table) is enough to
   make a phone zoom the whole page out, and axe does not look for it. All 57
   articles did this until 2026-12-24. Every page type is cheap to load, so this
   covers every root page and article rather than a sample.

   Run: npm run overflow   (expects a server already on PORT, default 8080)
   ============================================================================ */
import puppeteer from "puppeteer";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = `http://127.0.0.1:${process.env.PORT || "8080"}`;
const WIDTH = 390;
const TABS = 4;

const pagesIn = (dir) => readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith(".html")).map((f) => path.posix.join("/", dir, f));
const queue = [...pagesIn(""), ...pagesIn("articles")];
const total = queue.length;
const failures = [];

const browser = await puppeteer.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
try {
  await Promise.all(Array.from({ length: TABS }, async () => {
    const page = await browser.newPage();
    await page.setViewport({ width: WIDTH, height: 844, isMobile: true, hasTouch: true });
    for (let url = queue.shift(); url; url = queue.shift()) {
      const response = await page.goto(BASE + url, { waitUntil: "load" });
      if (!response.ok()) { failures.push(`${url}  answered ${response.status()}`); continue; }
      const found = await page.evaluate(async (width) => {
        await document.fonts.ready;
        const scroll = document.documentElement.scrollWidth;
        if (scroll <= width) return null;
        const wide = [...document.querySelectorAll("body *")]
          .filter((el) => el.getBoundingClientRect().right > width + 1 || (el.clientWidth && el.scrollWidth > width && getComputedStyle(el).overflowX === "visible"))
          .pop();
        return { scroll, culprit: wide ? `<${wide.tagName.toLowerCase()} class="${wide.className}"> ${wide.textContent.trim().slice(0, 60)}` : "unknown" };
      }, WIDTH);
      if (found) failures.push(`${url}  is ${found.scroll}px wide: ${found.culprit}`);
    }
  }));
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(failures.sort().join("\n"));
  console.error(`\n${failures.length} of ${total} pages scroll sideways at ${WIDTH}px.`);
  process.exit(1);
}
console.log(`No sideways scrolling at ${WIDTH}px on ${total} pages.`);
