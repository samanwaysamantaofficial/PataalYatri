#!/usr/bin/env node
/* Pre-push check. Builds the site the way GitHub will, checks the result,
   and serves it so you can look before you push.

   npm run preflight                 build your last commit, check it, preview at http://localhost:4174
   npm run preflight -- --working    build your files as they are now, uncommitted changes included
   npm run preflight -- --no-serve   check only; exits with 1 if anything is wrong

   By default only what is committed is built, from a clean copy of the
   repository, with no Spotify cache: the same starting point GitHub has.
   That catches what `npm run build` cannot, such as an image in art/ that
   was never added to git. The finished site is left in preflight/. */
import { spawnSync } from "node:child_process";
import { readFile, readdir, stat, rm, cp, mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname, extname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { serveDir } from "./static.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "preflight");
const SITE = "https://pataalyatri.com/";
const PORT = Number(process.env.PORT) || 4174;
const args = new Set(process.argv.slice(2));
const WORKING = args.has("--working");
const SERVE = !args.has("--no-serve");
const PUBLISHED = ["content.json", "art", "src", "tools", "package.json"];   // what the deploy builds from

const ok = (s) => console.log(`  ok       ${s}`);
const note = (s) => console.log(`  note     ${s}`);
const warn = (s) => console.warn(`  warning  ${s}`);
const fail = (s) => console.error(`  error    ${s}`);

function git(...a) {
  const r = spawnSync("git", a, { cwd: ROOT, encoding: "utf8" });
  if (r.error) throw new Error("git is not available on this machine");
  return { ok: r.status === 0, out: (r.stdout || "").trimEnd(), err: (r.stderr || "").trim() };
}

/* ---------------------------------------------------------- 1. where things stand */
function describe() {
  const head = git("log", "-1", "--format=%h %s");
  const branch = git("rev-parse", "--abbrev-ref", "HEAD").out;
  if (!head.ok) throw new Error("no commits yet: commit something first, or use --working");
  console.log(WORKING
    ? `\nBuilding your working files on ${branch} (uncommitted changes included)`
    : `\nBuilding the last commit on ${branch}: ${head.out}`);

  const dirty = git("status", "--porcelain=v1", "-uall", "--", ...PUBLISHED).out.split("\n").filter(Boolean);
  if (dirty.length) {
    const list = dirty.slice(0, 12).map((l) => `             ${l}`).join("\n") + (dirty.length > 12 ? `\n             ...and ${dirty.length - 12} more` : "");
    if (WORKING) warn(`${dirty.length} uncommitted change${dirty.length === 1 ? " is" : "s are"} included here but will not be published until committed:\n${list}`);
    else warn(`${dirty.length} uncommitted change${dirty.length === 1 ? " is" : "s are"} NOT in this build (commit them, or use --working to include them):\n${list}`);
  }

  if (git("rev-parse", "--verify", "--quiet", "origin/master").ok) {
    const ahead = Number(git("rev-list", "--count", "origin/master..HEAD").out) || 0;
    if (ahead) note(`${ahead} commit${ahead === 1 ? "" : "s"} here ${ahead === 1 ? "is" : "are"} not on origin/master yet (as of your last fetch); the site goes live when ${ahead === 1 ? "it reaches" : "they reach"} master`);
    else note("everything here is already on origin/master");
  }
}

/* ---------------------------------------------------------- 2. build */
function runBuild(cwd) {
  console.log("");
  const r = spawnSync(process.execPath, [join("tools", "build.mjs")], { cwd, stdio: "inherit" });
  return r.status === 0;
}

async function buildCommitted() {
  git("worktree", "prune");
  const tmp = await mkdtemp(join(tmpdir(), "pataal-yatri-preflight-"));
  const copy = join(tmp, "site");
  const add = git("worktree", "add", "--detach", "--quiet", copy, "HEAD");
  if (!add.ok) throw new Error(`could not make a clean copy of the commit: ${add.err}`);
  try {
    /* reuse the installed image tools rather than installing them again */
    const modules = join(ROOT, "node_modules");
    if (await stat(modules).catch(() => null)) await symlink(modules, join(copy, "node_modules"), "junction");
    if (!runBuild(copy)) return false;
    await rm(OUT, { recursive: true, force: true });
    await cp(join(copy, "dist"), OUT, { recursive: true });
    return true;
  } finally {
    git("worktree", "remove", "--force", copy);
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

async function buildWorking() {
  if (!runBuild(ROOT)) return false;
  await rm(OUT, { recursive: true, force: true });
  await cp(join(ROOT, "dist"), OUT, { recursive: true });
  return true;
}

/* ---------------------------------------------------------- 3. check the result */
async function files(dir, out = []) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await files(p, out); else out.push(p);
  }
  return out;
}

/* every address in a page that should be a file of the site itself */
function localRefs(text, kind) {
  const refs = [];
  if (kind === ".html") {
    for (const m of text.matchAll(/\s(?:href|src|poster)\s*=\s*"([^"]*)"/gi)) refs.push(m[1]);
    /* meta tags (og:image and the like): only full addresses on the site's own domain */
    for (const m of text.matchAll(/\scontent\s*=\s*"([^"]*)"/gi)) if (m[1].startsWith(SITE)) refs.push(m[1]);
    for (const m of text.matchAll(/\ssrcset\s*=\s*"([^"]*)"/gi)) for (const part of m[1].split(",")) refs.push(part.trim().split(/\s+/)[0]);
    /* images the page script loads: tunnel art, portrait, covers */
    const data = text.match(/<script id="py-data" type="application\/json">([\s\S]*?)<\/script>/);
    if (data) {
      const walkJson = (v) => {
        if (typeof v === "string") { if (/\.(jpe?g|png|webp|avif|gif|svg)$/i.test(v)) refs.push(v); }
        else if (v && typeof v === "object") Object.values(v).forEach(walkJson);
      };
      try { walkJson(JSON.parse(data[1])); } catch { refs.push("\u0000py-data is not valid JSON"); }
    }
  } else {
    /* a quoted url("...") is read whole, so a url() inside an inline SVG is not mistaken for a file */
    for (const m of text.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^'")\s]+))\s*\)/gi)) refs.push(m[1] ?? m[2] ?? m[3]);
  }
  return refs;
}

async function check(dir) {
  const problems = [];
  const all = await files(dir);
  const have = new Set(all.map((f) => relative(dir, f).split(sep).join("/")));

  for (const need of ["index.html", "404.html", "robots.txt", "sitemap.xml"]) {
    if (!have.has(need)) problems.push(`${need} is missing`);
  }

  let checked = 0;
  for (const file of all) {
    const kind = extname(file).toLowerCase();
    if (kind !== ".html" && kind !== ".css") continue;
    const from = relative(dir, file).split(sep).join("/");
    const base = from.includes("/") ? from.slice(0, from.lastIndexOf("/") + 1) : "";
    for (let ref of localRefs(await readFile(file, "utf8"), kind)) {
      if (ref.startsWith("\u0000")) { problems.push(`${from}: ${ref.slice(1)}`); continue; }
      if (ref.startsWith(SITE)) ref = "/" + ref.slice(SITE.length);
      else if (/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref) || !ref) continue;   // other sites, mailto:, data:, anchors
      const path = ref.split(/[?#]/)[0];
      let target;
      try { target = new URL(decodeURI(path), `http://x/${base}`).pathname.slice(1); } catch { problems.push(`${from}: cannot read the address "${ref}"`); continue; }
      target = decodeURIComponent(target);
      if (target === "" || target.endsWith("/")) target += "index.html";
      checked++;
      if (!have.has(target)) problems.push(`${from} points to ${ref}, which is not in the site`);
    }
  }

  const bytes = (await Promise.all(all.map((f) => stat(f)))).reduce((n, s) => n + s.size, 0);
  return { problems, checked, count: all.length, mb: (bytes / 1024 / 1024).toFixed(1) };
}

/* ---------------------------------------------------------- run */
try {
  describe();
  if (!(await stat(join(ROOT, "node_modules", "sharp")).catch(() => null))) {
    note("image tools are not installed here, so art is not shrunk in this build; GitHub installs them and will shrink it. Run `npm install` once to match");
  }
  const built = WORKING ? await buildWorking() : await buildCommitted();
  if (!built) {
    console.error("\nPreflight FAILED: the build stopped. GitHub would stop at the same place, and the live site would stay as it was.");
    process.exit(1);
  }

  console.log("\nChecking the finished site...");
  const r = await check(OUT);
  for (const p of r.problems) fail(p);
  if (r.problems.length) {
    console.error(`\nPreflight FAILED: ${r.problems.length} problem${r.problems.length === 1 ? "" : "s"} above. The site is in preflight/ if you want to look.`);
    process.exit(1);
  }
  ok(`${r.checked} links to the site's own files all resolve`);
  ok(`${r.count} files, ${r.mb} MB, in preflight/`);
  console.log("\nPreflight passed: this is what GitHub will publish" + (WORKING ? " once these changes are committed." : "."));

  if (SERVE) {
    serveDir(OUT, PORT, () => {
      console.log(`\nLook it over at http://localhost:${PORT}  (no live rebuilding here; Ctrl+C to stop)`);
    });
  }
} catch (err) {
  console.error(`\nPreflight could not run: ${err.message || err}`);
  process.exit(1);
}
