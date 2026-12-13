#!/usr/bin/env node
/* Local preview. Builds the site, serves dist/ at http://localhost:4173, and
   rebuilds whenever content.json, art/ or src/ changes. Refresh to see it.
   If content.json has a mistake, the error is printed and the last good
   build stays up.

   npm run dev            (PORT=5000 npm run dev for another port) */
import { watch } from "node:fs";
import { sep } from "node:path";
import { PATHS, build, report } from "./build.mjs";
import { serveDir } from "./static.mjs";

const PORT = Number(process.env.PORT) || 4173;

/* ---- rebuild on change, one build at a time ---- */
let running = false, again = false, timer = null;
async function rebuild(why) {
  if (running) { again = true; return; }
  running = true;
  if (why) console.log(`\n${why} changed, rebuilding...`);
  try { report(await build()); }
  catch (err) { console.error(`  error    ${err.message || err}`); }
  running = false;
  if (again) { again = false; rebuild("more"); }
}
function soon(why) { clearTimeout(timer); timer = setTimeout(() => rebuild(why), 200); }

watch(PATHS.root, (_, name) => { if (name === "content.json") soon("content.json"); });
for (const dir of [PATHS.art, PATHS.src]) {
  try { watch(dir, { recursive: true }, (_, name) => soon(`${dir === PATHS.art ? "art" : "src"}/${String(name || "").split(sep).join("/")}`)); }
  catch (err) { console.warn(`  warning  cannot watch ${dir} (${err.message}); restart to pick up changes there`); }
}

/* ---- serve dist/ ---- */
await rebuild();
serveDir(PATHS.dist, PORT, () => {
  console.log(`\nPataal Yatri preview: http://localhost:${PORT}`);
  console.log("Edit content.json, or drop images into art/, then refresh. Ctrl+C to stop.");
});
