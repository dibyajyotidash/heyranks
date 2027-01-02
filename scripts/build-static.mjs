// Copies the public site files into ./public for Vercel, so source files
// (lib/, schema, README.md, etc.) are never served as static files.
import { mkdirSync, readdirSync, copyFileSync, rmSync, cpSync, writeFileSync, readFileSync } from "node:fs";
import { fillPrices, PRICE_TOKENS } from "../lib/plans.js";
import { fillMenu } from "../lib/menu.js";
import { fillSocial } from "../lib/social.js";
import { samplePage } from "./sample-page.mjs";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";

const PUBLIC_EXT = /\.(html|txt|xml|ico|png|jpg|jpeg|svg|webp|css)$/i;
// Named, not by extension: other root .js files (e.g. _worker.js) are server code and must stay private.
const PUBLIC_FILES = new Set(["sw.js", "manifest.webmanifest"]);
rmSync("public", { recursive: true, force: true });
mkdirSync("public");
const files = readdirSync(".").filter(f => PUBLIC_EXT.test(f) || PUBLIC_FILES.has(f));
for (const f of files) copyFileSync(f, `public/${f}`);
cpSync("assets", "public/assets", { recursive: true }); // shared app CSS/JS for login, dashboard, admin

// Prices live in lib/plans.js (PRICE_180DAY_INR / PRICE_180DAY_USD). Pages say {{P180_INR}} etc.; fill them in here.
const priced = [...files.filter(f => /\.(html|txt)$/i.test(f)), "assets/support.js", "assets/price.js"];
for (const f of priced) {
  const out = `public/${f}`, text = readFileSync(out, "utf8"), filled = fillMenu(fillSocial(fillPrices(text)));
  if (/\{\{P180/.test(filled)) throw new Error(`${f}: unknown price token ${filled.match(/\{\{P180[A-Z_]*\}\}/)[0]}`);
  if (filled !== text) writeFileSync(out, filled);
}
console.log(`Prices: 180-Day Pass ${PRICE_TOKENS.P180_TERMS}`);
// Browsers keep /assets files for a while, so a new page could show up with last week's styles. Each page asks for the
// exact version it was built with (theme.css?v=<hash of its contents>).
const hashes = {};
const versionOf = p => (hashes[p] ??= createHash("sha256").update(readFileSync(`public${p}`)).digest("hex").slice(0, 10));
for (const f of files.filter(f => f.endsWith(".html"))) {
  const out = `public/${f}`, text = readFileSync(out, "utf8");
  writeFileSync(out, text.replace(/(["'])(\/assets\/[\w./-]+\.(?:css|js))\1/g, (m, q, p) => `${q}${p}?v=${versionOf(p)}${q}`));
}
// /sample-report is the report page itself with its own title and introduction (see sample-page.mjs).
copyFileSync("public/report.html", "public/sample-report.html");
writeFileSync("public/sample-report.html", samplePage(readFileSync("public/sample-report.html", "utf8"),
  JSON.parse(readFileSync("assets/sample-report.json", "utf8"))));

// Regenerate sitemap.xml with per-file last-commit dates from git log.
// Falls back to today's date for any file not yet committed.
function gitDate(file) {
  try {
    const d = execSync(`git log -1 --format=%as -- ${file}`, { encoding: "utf8" }).trim();
    return d || new Date().toISOString().slice(0, 10);
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}
const SITEMAP_URLS = [
  { loc: "https://www.heyranks.com/",                              file: "index.html",                      priority: "1.0" },
  { loc: "https://www.heyranks.com/get-recommended-by-chatgpt",   file: "get-recommended-by-chatgpt.html", priority: "0.8" },
  { loc: "https://www.heyranks.com/ai-search-optimization",       file: "ai-search-optimization.html",     priority: "0.8" },
  { loc: "https://www.heyranks.com/aeo-before-and-after",         file: "aeo-before-and-after.html",       priority: "0.7" },
  { loc: "https://www.heyranks.com/pricing",                      file: "pricing.html",                    priority: "0.8" },
  { loc: "https://www.heyranks.com/sample-report",                file: "assets/sample-report.json",       priority: "0.8" },
  { loc: "https://www.heyranks.com/how-it-works",                 file: "how-it-works.html",               priority: "0.8" },
  { loc: "https://www.heyranks.com/blog",                         file: "blog.html",                       priority: "0.7" },
  { loc: "https://www.heyranks.com/open-source-seo-skills",       file: "open-source-seo-skills.html",     priority: "0.7" },
  { loc: "https://www.heyranks.com/ai-seo-skills",               file: "ai-seo-skills.html",              priority: "0.7" },
  { loc: "https://www.heyranks.com/india-ai-search-study",        file: "india-ai-search-study.html",      priority: "0.7" },
  { loc: "https://www.heyranks.com/heyranks-vs-seo-agency",       file: "heyranks-vs-seo-agency.html",     priority: "0.7" },
  { loc: "https://www.heyranks.com/for-clinics",                     file: "for-clinics.html",                    priority: "0.7" },
  { loc: "https://www.heyranks.com/for-coaching-institutes",         file: "for-coaching-institutes.html",        priority: "0.7" },
  { loc: "https://www.heyranks.com/for-online-stores",               file: "for-online-stores.html",              priority: "0.7" },
  { loc: "https://www.heyranks.com/for-real-estate",                 file: "for-real-estate.html",                priority: "0.7" },
  { loc: "https://www.heyranks.com/ai-search-kya-hai",              file: "ai-search-kya-hai.html",          priority: "0.7" },
  { loc: "https://www.heyranks.com/for-dentists",                 file: "for-dentists.html",               priority: "0.7" },
  { loc: "https://www.heyranks.com/for-restaurants",              file: "for-restaurants.html",            priority: "0.7" },
  { loc: "https://www.heyranks.com/llms-txt-generator",           file: "llms-txt-generator.html",         priority: "0.6" },
  { loc: "https://www.heyranks.com/llms-txt",                     file: "llms-txt.html",                   priority: "0.6" },
  { loc: "https://www.heyranks.com/white-label",                  file: "white-label.html",                priority: "0.6" },
  { loc: "https://www.heyranks.com/business",                     file: "business.html",                   priority: "0.6" },
  { loc: "https://www.heyranks.com/contact",                      file: "contact.html",                    priority: "0.5" },
  { loc: "https://www.heyranks.com/about",                        file: "about.html",                      priority: "0.5" },
  { loc: "https://www.heyranks.com/terms",                        file: "terms.html",                      priority: "0.3" },
  { loc: "https://www.heyranks.com/privacy",                      file: "privacy.html",                    priority: "0.3" },
  { loc: "https://www.heyranks.com/refund",                       file: "refund.html",                     priority: "0.3" },
];
const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${SITEMAP_URLS.map(u => `  <url><loc>${u.loc}</loc><lastmod>${gitDate(u.file)}</lastmod><priority>${u.priority}</priority></url>`).join("\n")}
</urlset>
`;
writeFileSync("public/sitemap.xml", sitemapXml);
console.log(`Copied ${files.length} files + assets/ to public/: ${files.join(", ")}`);
console.log("Regenerated sitemap.xml with per-file git dates.");
