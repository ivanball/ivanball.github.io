/* ============================================================================
   Figures and wording gate for everything a reader sees outside docs/.

   Numbers from MMCA.Common live once in assets/data/platform-facts.js. The
   generated regions follow that file, but prose, hero images, card summaries and
   search descriptions are typed by hand, and those are what went stale. This
   finds every printed copy and fails when one disagrees.

   It also holds two editorial rules. Published text carries no source line
   numbers, because they go stale with every edit to the source: an article keeps
   them in its *Notes block, which is not rendered, and an ADR, a guide or an
   onboarding page names the file and the member. (The three generated onboarding
   lists and the governance scorecards keep theirs.) Articles also carry no
   conference attendee counts.

   Run: npm run check-figures            (CI, blocking, offline)
        npm run check-figures -- --facts (also compares platform-facts.js with
                                          MMCA.Common's published FACTS.md)
   ============================================================================ */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
const sandbox = { window: {} };
vm.runInNewContext(read("assets/data/platform-facts.js"), sandbox);
const FACTS = sandbox.window.PLATFORM_FACTS;

const scores = ["common", "adc", "store"].map((repo) => {
  const text = read(`docs-src/governance/${repo}-ArchitectureScorecard.md`);
  const index = (name) => {
    const m = text.match(new RegExp(`\\*\\*${name} index\\*\\*[^\\n]*\\*\\*([\\d.]+)%\\*\\*`));
    if (!m) throw new Error(`${repo} scorecard: no ${name} index line`);
    return m[1];
  };
  return { maturity: index("Maturity"), implementation: index("Implementation") };
});

const expected = {
  packages: [FACTS.packages],
  adrs: [readdirSync(path.join(ROOT, "docs-src/adr")).filter((f) => /^\d{3}-.*\.md$/.test(f)).length],
  fitnessMethods: [FACTS.fitnessTests, FACTS.fitnessExecuted],
  fitnessBases: [FACTS.fitnessBases],
  maturity: scores.map((s) => s.maturity),
  implementation: scores.map((s) => s.implementation),
};

/* ----- number reading: digits, or a word from twenty to ninety-nine ----- */
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const ONES = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const NUM = `(\\d[\\d,]*|(?:${Object.keys(TENS).join("|")})(?:-(?:${Object.keys(ONES).join("|")}))?)`;
const toNumber = (s) => {
  if (/^\d/.test(s)) return Number(s.replace(/,/g, ""));
  const [tens, ones] = s.toLowerCase().split("-");
  return TENS[tens] + (ONES[ones] || 0);
};

/* `min` ignores small counts that are about something else ("3 packages to install"). */
const RULES = [
  { key: "packages", min: 20, re: new RegExp(`\\b${NUM}\\+?[ -](?:(?:published|open-source|NuGet|framework|shared)[ -])*packages?\\b`, "gi") },
  { key: "adrs", min: 50, re: new RegExp(`\\b${NUM}\\+? (?:accepted |numbered |published )*(?:ADRs|architecture decision records|decision records)\\b`, "gi") },
  { key: "fitnessMethods", min: 50, re: new RegExp(`\\b${NUM}\\+? (?:architecture[- ])?(?:fitness(?:[- ]test)?|test|fitness-function) methods\\b(?= (?:across|in|shipped|that ship)|, )`, "gi") },
  { key: "fitnessMethods", min: 50, re: new RegExp(`\\b${NUM}\\+? architecture[- ]fitness tests\\b`, "gi") },
  { key: "fitnessBases", min: 50, re: new RegExp(`\\b${NUM}\\+? (?:shared |abstract |reusable )*(?:\\*?TestsBase|base classes|bases)`, "gi") },
];
const PERCENT = [
  { key: "maturity", re: /\b(\d\d\.\d)%? ?(?:\/ )?(?:MAT\b|maturity)|\bmaturity(?: index)?(?: of)? (\d\d\.\d)%/gi },
  { key: "implementation", re: /\b(\d\d\.\d)%? ?(?:IMPL\b|implementation)|\bimplementation(?: index)?(?: of)? (\d\d\.\d)%/gi },
];

const problems = [];
const report = (file, line, text) => problems.push(`${file}:${line}  ${text}`);

/* Collapse markup and line breaks so a figure split by either still reads as one
   phrase, keeping a map back to the source line. */
function flatten(source, { html }) {
  let out = "";
  const lines = [];
  let line = 1;
  let inTag = false;
  const push = (ch) => {
    if (/\s/.test(ch)) { if (out.endsWith(" ")) return; ch = " "; }
    out += ch;
    lines.push(line);
  };
  for (const ch of source) {
    if (html && ch === "<") { inTag = true; push(" "); }
    else if (html && ch === ">" && inTag) inTag = false;
    else if (!inTag && !/[`*]/.test(ch)) push(ch);
    if (ch === "\n") line++;
  }
  return { text: out, lineAt: (i) => lines[i] };
}

function checkFigures(file, source, options = {}) {
  const { text, lineAt } = flatten(source, { html: Boolean(options.html) });
  for (const rule of RULES) {
    for (const m of text.matchAll(rule.re)) {
      const value = toNumber(m[1]);
      if (value < rule.min || expected[rule.key].includes(value)) continue;
      report(file, lineAt(m.index), `"${m[0]}" but ${rule.key} is ${expected[rule.key].join(" or ")}`);
    }
  }
  for (const rule of PERCENT) {
    for (const m of text.matchAll(rule.re)) {
      /* "Maturity 97.3% Implementation 85.2%": the first figure belongs to the name before it. */
      if (m[1] && /(?:maturity|implementation)(?: index)?(?: of)? $/i.test(text.slice(0, m.index))) continue;
      const value = m[1] || m[2];
      if (!expected[rule.key].includes(value)) report(file, lineAt(m.index), `"${m[0]}" but the ${rule.key} indices are ${expected[rule.key].join(", ")}`);
    }
  }
}

/* The <head> matters as much as the body: descriptions are what search and social show. */
const withMeta = (html) => html.replace(/<meta\b[^>]*\bcontent="([^"]*)"[^>]*>/g, (tag, content) => ` ${content} ` + "\n".repeat(tag.split("\n").length - 1));

const rootPages = readdirSync(ROOT).filter((f) => f.endsWith(".html"));
for (const f of rootPages) checkFigures(f, withMeta(read(f)), { html: true });
for (const f of readdirSync(path.join(ROOT, "tools/heroes")).filter((f) => /^article-\d+\.html$/.test(f))) checkFigures(`tools/heroes/${f}`, read(`tools/heroes/${f}`), { html: true });
for (const f of ["articles.js", "adr-cards.js"]) checkFigures(`assets/data/${f}`, read(`assets/data/${f}`));

const LINE_NUMBER = /`:\d+(?:-\d+)?`|\.(?:cs|razor|csproj|props|targets|bicep|yml|yaml|json|md|js|ps1|proto|editorconfig):\d+/g;
const ATTENDEES = /\b\d[\d,]*\+? (?:registered )?attendees\b/gi;
const articles = readdirSync(path.join(ROOT, "docs-src/articles")).filter((f) => f.endsWith(".md") && !f.startsWith("_") && f !== "README.md");
for (const f of articles) {
  const file = `docs-src/articles/${f}`;
  const source = read(file);
  const notes = source.search(/^\*Notes\b/m);
  const body = notes === -1 ? source : source.slice(0, notes);
  checkFigures(file, body);
  /* The header blockquote is stripped at render, so only the text after the first rule counts. */
  const start = body.indexOf("\n---\n");
  body.slice(start).split("\n").forEach((text, i) => {
    const line = body.slice(0, start).split("\n").length + i;
    for (const m of text.matchAll(LINE_NUMBER)) report(file, line, `source line number "${m[0]}": put it in the *Notes block`);
    for (const m of text.matchAll(ATTENDEES)) report(file, line, `attendee count "${m[0]}"`);
  });
}

/* ADRs, guides and onboarding pages: the same line-number rule over the whole page. A bare
   `:8080` is a port, not a line, when the words around it say so, and `:30` beside `:00` is a clock time. */
const GENERATED_LISTS = new Set(["00-inventory.md", "00-dependency-manifest.md", "00-group-taxonomy.md"]);
const PORT_CONTEXT = /\bports?\b|localhost|https?:|listen|h2c|Kestrel/i;
for (const dir of ["adr", "guides", "onboarding"]) {
  for (const f of readdirSync(path.join(ROOT, "docs-src", dir)).filter((f) => f.endsWith(".md") && !GENERATED_LISTS.has(f))) {
    const file = `docs-src/${dir}/${f}`;
    read(file).split("\n").forEach((text, i) => {
      for (const m of text.matchAll(LINE_NUMBER)) {
        const near = text.slice(Math.max(0, m.index - 60), m.index + m[0].length + 40);
        if (m[0].startsWith("`") && (near.includes("`:00`") || PORT_CONTEXT.test(near))) continue;
        report(file, i + 1, `source line number "${m[0]}": name the file and the member instead`);
      }
    });
  }
}

if (process.argv.includes("--facts")) {
  const url = "https://raw.githubusercontent.com/ivanball/MMCA.Common/main/FACTS.md";
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const text = await res.text();
  const pick = (re, what) => {
    const m = text.match(re);
    if (!m) throw new Error(`FACTS.md: cannot find ${what}`);
    return m.slice(1).map(Number);
  };
  const [packages] = pick(/Published packages\D*\*\*(\d+)\*\*/, "the package count");
  const [methods, bases] = pick(/\*\*(\d+) test methods across (\d+) abstract/, "the fitness counts");
  const [executed] = pick(/executes \*\*(\d+)\*\*/, "the executed count");
  const listed = new Set([...text.matchAll(/^\d+\. `(MMCA\.Common[\w.]*)`/gm)].map((m) => m[1]));
  const ours = FACTS.packageLayers.flatMap((l) => l.items);
  const compare = (name, mine, theirs) => { if (mine !== theirs) problems.push(`assets/data/platform-facts.js  ${name} is ${mine}, FACTS.md says ${theirs}`); };
  compare("packages", FACTS.packages, packages);
  compare("fitnessTests", FACTS.fitnessTests, methods);
  compare("fitnessBases", FACTS.fitnessBases, bases);
  compare("fitnessExecuted", FACTS.fitnessExecuted, executed);
  for (const p of listed) if (!ours.includes(p)) problems.push(`assets/data/platform-facts.js  packageLayers is missing ${p}`);
  for (const p of ours) if (!listed.has(p)) problems.push(`assets/data/platform-facts.js  packageLayers lists ${p}, which FACTS.md does not`);
}

if (problems.length) {
  console.error(problems.join("\n"));
  console.error(`\n${problems.length} problem(s). Fix the text, or refresh assets/data/platform-facts.js if the framework moved.`);
  process.exit(1);
}
console.log(`Figures agree across ${rootPages.length} root pages, ${articles.length} articles, the heroes and the cards.`);
