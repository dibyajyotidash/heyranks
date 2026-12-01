// Copies the public site files into ./public for Vercel, so source files
// (lib/, schema, README.md, etc.) are never served as static files.
import { mkdirSync, readdirSync, copyFileSync, rmSync, cpSync } from "node:fs";

const PUBLIC_EXT = /\.(html|txt|xml|ico|png|jpg|jpeg|svg|webp|css)$/i;
// Named, not by extension: other root .js files (e.g. _worker.js) are server code and must stay private.
const PUBLIC_FILES = new Set(["sw.js", "manifest.webmanifest"]);
rmSync("public", { recursive: true, force: true });
mkdirSync("public");
const files = readdirSync(".").filter(f => PUBLIC_EXT.test(f) || PUBLIC_FILES.has(f));
for (const f of files) copyFileSync(f, `public/${f}`);
cpSync("assets", "public/assets", { recursive: true }); // shared app CSS/JS for login, dashboard, admin
console.log(`Copied ${files.length} files + assets/ to public/: ${files.join(", ")}`);
