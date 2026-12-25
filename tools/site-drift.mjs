/* ============================================================================
   Which pages no longer match the code? A local report, not a gate.

   Needs the sibling repos checked out beside this one, which CI does not have.
   Run it in the release sweep, after refreshing platform-facts.js:

     npm run site-drift                 names + sources
     npm run site-drift -- <slug> ...   only these articles

   Two questions, both answered from the committed main of each repo:

   1. NAMES. Every `BacktickedName` and `File.cs` an article prints is
      looked up in the source of all four repos. A name found nowhere was renamed
      or removed, so the sentence around it is probably wrong too.
   2. SOURCES. For each page in page-sources.json, the listed files that changed
      since its `reviewed` date. For articles, the files the text and its *Notes
      cite, since the date the Notes were last updated. A change is a reason to
      re-read, not a finding.

   Exit code: 1 when a name is missing, 0 otherwise. A name that is right but not
   ours (a third-party type, an example) goes in page-sources.json `knownNames`, under
   the article that prints it, so the same name is still caught anywhere else.
   ============================================================================ */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKSPACE = path.dirname(ROOT);
const REPOS = ["MMCA.Common", "MMCA.ADC", "MMCA.Store", "MMCA.Helpdesk"];
const REF = "origin/main";
/* The workspace root is its own private repo; ai.html describes it. */
const HARNESS = "harness";
const refOf = (repo) => (repo === HARNESS ? "HEAD" : REF);
const missingRepos = REPOS.filter((r) => !existsSync(path.join(WORKSPACE, r, ".git")));
if (missingRepos.length) {
  console.error(`Needs ${missingRepos.join(", ")} beside this repo.`);
  process.exit(2);
}
const git = (repo, ...args) => execFileSync("git", ["-C", repo === HARNESS ? WORKSPACE : path.join(WORKSPACE, repo), ...args], { encoding: "utf8", maxBuffer: 1 << 30 });
const only = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const config = JSON.parse(readFileSync(path.join(ROOT, "tools/page-sources.json"), "utf8"));

/* ----- 1. names ----- */
const words = new Set();
const files = new Set();
for (const repo of REPOS) {
  for (const f of git(repo, "ls-tree", "-r", "--name-only", REF).split("\n")) files.add(path.posix.basename(f));
  /* -h -o -w keeps this to identifiers, so the pipe stays small. */
  const found = git(repo, "grep", "-hoIE", "[A-Za-z_][A-Za-z0-9_]{3,}", REF, "--",
    "*.cs", "*.razor", "*.props", "*.targets", "*.csproj", "*.slnx", "*.json", "*.bicep", "*.yml", "*.proto", "*.ps1", "*.js", "*.css", "*.resx", ":!*packages.lock.json");
  for (const w of found.split("\n")) words.add(w);
}

/* Only names that look like ours: PascalCase with a second capital, so prose words,
   keywords and shell commands never reach the lookup. */
const IDENTIFIER = /\b[A-Z][a-z0-9]+(?:[A-Z][A-Za-z0-9]*)+\b/g;
const FILE = /(?<![*\w.-])[\w.-]+\.(?:cs|razor|csproj|props|targets|bicep|proto|ps1)\b/g;

function missingNames(text, known) {
  const missing = new Map();
  let fenced = false;
  text.split("\n").forEach((line, i) => {
    if (/^\s*```/.test(line)) { fenced = !fenced; return; }
    const spans = fenced ? [line.replace(/\/\/.*$/, "").replace(/"[^"]*"/g, "")] : [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    for (const raw of spans) {
      if (/https?:/.test(raw)) continue;
      /* Patterns (`*Create.razor`), partial-file suffixes (`.Login.cs`) and documents are not names. */
      const span = raw.replace(/(?:\*[\w.-]*|(?<![\w)>\]])\.)[\w.-]*\.(?:cs|razor)\b|[\w*./-]+\.md\b/g, " ");
      const fileNames = (span.match(FILE) || []).map((f) => path.posix.basename(f));
      for (const f of fileNames) if (!files.has(f) && !known.has(f) && !missing.has(f)) missing.set(f, i + 1);
      for (const id of span.replace(FILE, " ").match(IDENTIFIER) || []) {
        if (!words.has(id) && !known.has(id) && !missing.has(id)) missing.set(id, i + 1);
      }
    }
  });
  return missing;
}

/* ----- 2. changed sources ----- */
const changedCache = new Map();
function changedSince(repo, date) {
  const key = `${repo} ${date}`;
  if (!changedCache.has(key)) {
    const out = git(repo, "log", refOf(repo), `--since=${date}T23:59:59`, "--name-only", "--format=");
    changedCache.set(key, new Set(out.split("\n").filter(Boolean)));
  }
  return changedCache.get(key);
}
/* These names exist once per host, so a bare mention says nothing about which one. */
const AMBIGUOUS = new Set(["Program.cs", "DependencyInjection.cs", "Extensions.cs", "ci.yml", "deploy.yml", "main.bicep", "Directory.Packages.props"]);
function citedAndChanged(text, date) {
  const cited = [...new Set(text.match(/[\w.-]+(?:\/[\w.-]+)*\.(?:cs|razor|csproj|props|targets|bicep|proto|yml)\b/g) || [])]
    .filter((t) => t.includes("/") || !AMBIGUOUS.has(t));
  const hits = new Set();
  for (const repo of REPOS) {
    for (const file of changedSince(repo, date)) {
      const full = `${repo}/${file}`;
      if (cited.some((c) => full === c || full.endsWith(`/${c}`))) hits.add(full);
    }
  }
  return [...hits];
}

const articleDir = path.join(ROOT, "docs-src/articles");
const slugs = readdirSync(articleDir)
  .filter((f) => f.endsWith(".md") && !f.startsWith("_") && f !== "README.md")
  .map((f) => f.slice(0, -3))
  .filter((s) => !only.length || only.includes(s));

let missingTotal = 0;
const stale = [];
console.log("NAMES printed on the site and found in none of the four repos");
for (const slug of slugs) {
  const source = readFileSync(path.join(articleDir, `${slug}.md`), "utf8").replace(/\r\n/g, "\n");
  const at = source.search(/^\*Notes\b/m);
  const body = at === -1 ? source : source.slice(0, at);
  const missing = missingNames(body, new Set(config.knownNames[slug] || []));
  missingTotal += missing.size;
  if (missing.size) console.log(`  ${slug}: ${[...missing].map(([n, l]) => `${n} (${l})`).join(", ")}`);
  /* The newest entry comes first in a Notes block, so its first date is the last edit. */
  const noted = at === -1 ? "" : (source.slice(at).match(/\b20\d\d-\d\d-\d\d\b/) || [""])[0];
  const reviewed = noted > config.articlesReviewed ? noted : config.articlesReviewed;
  const changed = citedAndChanged(source, reviewed);
  if (changed.length) stale.push([`articles/${slug}`, reviewed, changed]);
}
if (!missingTotal) console.log("  none");

for (const page of only.length ? [] : config.pages) {
  const changed = page.sources.filter((s) => {
    const repo = [...REPOS, HARNESS].find((r) => s.startsWith(`${r}/`));
    if (!repo) throw new Error(`page-sources.json: ${s} does not start with a repo name`);
    const rel = s.slice(repo.length + 1);
    if (!git(repo, "ls-tree", "--name-only", refOf(repo), rel).trim()) return true;
    return [...changedSince(repo, page.reviewed)].some((f) => f === rel || f.startsWith(`${rel}/`));
  });
  if (changed.length) stale.push([page.claim, page.reviewed, changed]);
}
console.log("\nSOURCES changed since the page was last reviewed (most changes first)");
stale.sort((a, b) => b[2].length - a[2].length);
for (const [name, date, changed] of stale) console.log(`  ${name} (${date}): ${changed.length}\n    ${changed.slice(0, 5).join("\n    ")}${changed.length > 5 ? `\n    and ${changed.length - 5} more` : ""}`);
if (!stale.length) console.log("  none");
console.log(`\n${missingTotal} missing name(s), ${stale.length} page(s) to re-read.`);
process.exit(missingTotal ? 1 : 0);
