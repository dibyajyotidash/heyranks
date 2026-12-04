/**
 * Guards for the static pages: they stay light (no third-party font requests, one self-hosted font that
 * exists) and the homepage keeps its routes to the partner offers.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";

const pages = readdirSync(".").filter(f => f.endsWith(".html"));
const read = f => readFileSync(f, "utf8");

test("no page loads Google Fonts (one self-hosted font instead)", () => {
  for (const f of pages) assert.ok(!/fonts\.(googleapis|gstatic)\.com/.test(read(f)), f);
  for (const f of ["assets/app.css", "assets/partners.css", "assets/support.js", "assets/pwa.js"]) {
    assert.ok(!/JetBrains Mono|(^|[\s,:;])Inter[,;\s]/.test(read(f)), `${f} still names a font that is no longer loaded`);
  }
});

test("pages that use Fraunces preload and declare the self-hosted file, which exists and is small", () => {
  const font = "assets/fonts/fraunces-600.woff2";
  assert.ok(statSync(font).size < 40_000, "font file should stay small");
  for (const f of pages) {
    const html = read(f);
    if (!html.includes("fonts/fraunces-600.woff2")) continue;
    assert.match(html, /<link rel="preload" href="\/assets\/fonts\/fraunces-600\.woff2" as="font" type="font\/woff2" crossorigin>/, f);
    assert.match(html, /@font-face\{font-family:Fraunces;src:url\(\/assets\/fonts\/fraunces-600\.woff2\)[^}]*font-display:swap/, f);
  }
});

test("homepage links to the partner offers from the menu, the price and its own section", () => {
  const html = read("index.html");
  assert.match(html, /<a href="#partners">For partners<\/a>/);
  assert.match(html, /<section id="partners"/);
  assert.match(html, /href="\/white-label"/);
  assert.match(html, /href="\/business"/);
  assert.match(html, /Managing several websites\?/);
});

test("no false urgency: nothing says an offer ends today, and the homepage has no timed offer popup", () => {
  for (const f of pages) assert.ok(!/today only|ends today|last chance/i.test(read(f)), f);
  assert.ok(!/setTimeout\(show/.test(read("index.html")), "the offer is shown inline, not as a popup on a timer");
});

test("checkout takes its colours from the theme, so dark mode can't hide the price or the Pay button", () => {
  const css = read("checkout.html").match(/<style>([\s\S]*?)<\/style>\s*<\/head>/)[1];
  assert.ok(!/#fff\b|#ffffff|#0f1720|#e2e8f0|#94a3b8/i.test(css), "no hard-coded light-mode colours");
  assert.match(css, /\.co-card\{background:var\(--surface\)/);
});

test("the homepage FAQ and its FAQPage structured data ask the same questions", () => {
  const html = read("index.html");
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const faq = ld["@graph"].find(n => n["@type"] === "FAQPage").mainEntity.map(q => q.name);
  const section = html.match(/<div class="faq">([\s\S]*?)<\/section>/)[1];
  const visible = [...section.matchAll(/<summary>([^<]+)<\/summary>/g)].map(m => m[1].replace(/&amp;/g, "&"));
  assert.deepEqual(visible, faq);
});

test("vercel.json caches fonts for a year and assets briefly", () => {
  const v = JSON.parse(read("vercel.json"));
  const cc = src => v.headers.find(h => h.source === src)?.headers.find(h => h.key === "Cache-Control")?.value;
  assert.match(cc("/assets/fonts/(.*)"), /max-age=31536000, immutable/);
  assert.match(cc("/assets/(.*)"), /max-age=3600,/);
});
