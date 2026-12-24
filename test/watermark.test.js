// Every public page shows the faint logo watermark: its CSS rule is either in the page or in the stylesheet it links.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const css = f => readFileSync(f, "utf8");
const SHEETS = { "/assets/partners.css": css("assets/partners.css"), "/assets/app.css": css("assets/app.css"), "/assets/home.css": css("assets/home.css") };
const has = s => /body::before\{content:"";[^}]*url\(\/assets\/logo-mark\.svg\)[^}]*pointer-events:none;z-index:-1\}/.test(s)
  && /@media print\{body::before\{display:none\}\}/.test(s);

test("every page has the logo watermark, and it never blocks clicks or prints", () => {
  const pages = readdirSync(".").filter(f => f.endsWith(".html"));
  assert.ok(pages.length > 20);
  for (const p of pages) {
    const html = readFileSync(p, "utf8");
    const linked = [...html.matchAll(/href="(\/assets\/[a-z-]+\.css)"/g)].map(m => SHEETS[m[1]] || "").join("\n");
    assert.ok(has(html) || has(linked), `${p} has no watermark`);
  }
});
