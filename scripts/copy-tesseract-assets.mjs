// Copies the OCR worker, wasm core and language data into public/tesseract/ so
// the browser loads them from our own origin (no CDN). Runs on postinstall.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const out = join(root, "public", "tesseract");
const nm = (...p) => join(root, "node_modules", ...p);

if (!existsSync(nm("tesseract.js"))) process.exit(0); // e.g. production prune

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "lang"), { recursive: true });
cpSync(nm("tesseract.js", "dist", "worker.min.js"), join(out, "worker.min.js"));

mkdirSync(join(out, "core"), { recursive: true });
for (const f of readdirSync(nm("tesseract.js-core"))) {
  if (f.startsWith("tesseract-core")) cpSync(nm("tesseract.js-core", f), join(out, "core", f));
}

for (const lang of ["eng", "por", "spa", "chi_sim"]) {
  const file = `${lang}.traineddata.gz`;
  cpSync(nm("@tesseract.js-data", lang, "4.0.0_best_int", file), join(out, "lang", file));
}
console.log("tesseract assets copied to public/tesseract");
