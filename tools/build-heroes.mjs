/* ============================================================================
   Article hero images: tools/heroes/article-NN.html -> assets/img/articles/article-NN.png

   Each hero is one content file (tools/heroes/article-NN.html) rendered into the
   shared frame (tools/heroes/hero.css: header, footer, grid, fonts, palette) at
   1600x840, the size Medium wants. The frame stamps "Article N of TOTAL", with
   TOTAL counted from assets/data/articles.js, so adding an article only means
   re-rendering, never editing 57 headers by hand.

   A content file is one <hero> element:
     <hero topic="transactional outbox" accent="green" glow="green" [layout="full"]>
       <div class="left"> kicker, h1, lede, stats </div>
       <div class="right"> label, cards, rows, chips, notes </div>
     </hero>
   accent colours the kicker, glow tints the corner; both name a palette colour.
   layout="full" drops the two-column grid (the series index uses it).

   The render FAILS (exit 2) if any element overflows its column or the canvas,
   so a too-long headline is caught here instead of by eye.

   Run: node build-heroes.mjs            (every content file)
        node build-heroes.mjs 1 9 44     (just these)
        node build-heroes.mjs 9 --out <dir>   (preview somewhere else)
   Then: npm run images && npm run build
   ============================================================================ */
import { readFileSync, readdirSync, mkdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import puppeteer from "puppeteer";

const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEBSITE_ROOT = path.resolve(TOOLS_DIR, "..");
const HERO_DIR = path.join(TOOLS_DIR, "heroes");
const FONT_DIR = pathToFileURL(path.join(TOOLS_DIR, "node_modules", "@fontsource", "jetbrains-mono", "files")).href;

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const OUT_DIR = outIdx >= 0 ? path.resolve(args[outIdx + 1]) : path.join(WEBSITE_ROOT, "assets", "img", "articles");
const wanted = args.filter((a, i) => /^\d+$/.test(a) && (outIdx < 0 || i !== outIdx + 1)).map(Number);

const articlesJs = readFileSync(path.join(WEBSITE_ROOT, "assets", "data", "articles.js"), "utf8");
const TOTAL = (articlesJs.match(/\{\s*n:\s*\d+/g) || []).length;
if (!TOTAL) throw new Error("articles.js: no entries found");

const css = readFileSync(path.join(HERO_DIR, "hero.css"), "utf8").replaceAll("FONT_DIR", FONT_DIR);
const files = readdirSync(HERO_DIR)
  .filter((f) => /^article-\d+\.html$/.test(f))
  .map((f) => ({ f, n: Number(f.match(/\d+/)[0]) }))
  .filter(({ n }) => wanted.length === 0 || wanted.includes(n))
  .sort((a, b) => a.n - b.n);
if (files.length === 0) throw new Error(`No hero content files matched in ${HERO_DIR}`);

const PALETTE = new Set(["purple", "green", "teal", "blue", "yellow", "pink", "red", "orange"]);
const attr = (tag, name) => (tag.match(new RegExp(`\\b${name}="([^"]*)"`)) || [])[1];

function page(n, src) {
  const open = src.match(/<hero\b[^>]*>/);
  if (!open) throw new Error(`article-${n}: no <hero> element`);
  const inner = src.slice(src.indexOf(open[0]) + open[0].length, src.lastIndexOf("</hero>"));
  const topic = attr(open[0], "topic");
  if (!topic) throw new Error(`article-${n}: <hero> needs topic="..."`);
  const accent = attr(open[0], "accent") || "purple";
  const glow = attr(open[0], "glow") || accent;
  for (const c of [accent, glow]) if (!PALETTE.has(c)) throw new Error(`article-${n}: unknown colour "${c}"`);
  const full = attr(open[0], "layout") === "full";
  return `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head>
<body style="--accent: var(--${accent}); --glow: var(--${glow})"><div class="frame">
<header class="top"><div class="brand"><i></i>MMCA.COMMON</div>
<div class="where">Article ${n} of ${TOTAL} &middot; ${topic}</div>
<div class="license">Apache 2.0 &middot; .NET 10 + 11</div></header>
<main${full ? ' class="full"' : ""}>${inner}</main>
<footer class="bottom"><span>github.com/ivanball/MMCA.Common</span><span>One pattern at a time</span></footer>
</div></body></html>`;
}

/* Anything that spills out of its column, the content box, or the canvas. */
function findOverflow() {
  const problems = [];
  const main = document.querySelector("main").getBoundingClientRect();
  const describe = (el) => `${el.tagName.toLowerCase()}${el.className ? "." + String(el.className).split(" ")[0] : ""} "${(el.textContent || "").trim().slice(0, 40)}"`;
  for (const el of document.querySelectorAll("main *")) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (r.bottom > main.bottom + 1 || r.top < main.top - 1) problems.push(`vertical overflow: ${describe(el)}`);
    if (r.right > 1600 - 56 + 1 || r.left < 56 - 1) problems.push(`horizontal overflow: ${describe(el)}`);
    if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== "visible") problems.push(`clipped: ${describe(el)}`);
  }
  for (const col of document.querySelectorAll(".left, .right")) {
    const c = col.getBoundingClientRect();
    for (const el of col.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.width && r.right > c.right + 1) { problems.push(`spills out of .${col.className.split(" ")[0]}: ${describe(el)}`); break; }
    }
  }
  const where = document.querySelector(".where").getBoundingClientRect();
  const brand = document.querySelector(".brand").getBoundingClientRect();
  const lic = document.querySelector(".license").getBoundingClientRect();
  if (where.left < brand.right + 24 || where.right > lic.left - 24) problems.push("header topic collides with the brand or license");
  return [...new Set(problems)].slice(0, 8);
}

mkdirSync(OUT_DIR, { recursive: true });
const browser = await puppeteer.launch({ headless: true, args: ["--allow-file-access-from-files"] });
let failed = 0;
try {
  const tab = await browser.newPage();
  await tab.setViewport({ width: 1600, height: 840, deviceScaleFactor: 1 });
  for (const { f, n } of files) {
    const html = page(n, readFileSync(path.join(HERO_DIR, f), "utf8"));
    // A file:// document so the @font-face URLs resolve.
    const tmp = path.join(OUT_DIR, `.hero-${n}-${process.pid}.html`);
    (await import("node:fs")).writeFileSync(tmp, html);
    await tab.goto(pathToFileURL(tmp).href, { waitUntil: "load" });
    await tab.evaluate(() => document.fonts.ready);
    const problems = await tab.evaluate(findOverflow);
    const out = path.join(OUT_DIR, `article-${String(n).padStart(2, "0")}.png`);
    await tab.screenshot({ path: out, clip: { x: 0, y: 0, width: 1600, height: 840 } });
    (await import("node:fs")).rmSync(tmp);
    if (problems.length) { failed++; console.log(`FAIL article-${n}: ${out}\n  - ${problems.join("\n  - ")}`); }
    else console.log(`ok   article-${n}: ${out}`);
  }
} finally {
  await browser.close();
}
console.log(`${files.length - failed} of ${files.length} heroes rendered clean (Article N of ${TOTAL}).`);
process.exit(failed ? 2 : 0);
