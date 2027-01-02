/**
 * Guards for the static pages: they stay light (no third-party font requests, one self-hosted font that
 * exists) and the homepage keeps its routes to the partner offers.
 */
import test from "node:test";
import { fillPrices } from "../lib/plans.js";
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

test("the home page opens with the search; the full sections are on /how-it-works, and old links still get there", () => {
  const home = read("index.html"), how = read("how-it-works.html");
  assert.equal((home.match(/<main[\s\S]*<\/main>/)[0].match(/<h1/g) || []).length, 1);
  for (const id of ["example", "guarantee", "how", "pricing", "faq", "partners", "contact"]) {
    assert.ok(how.includes(`<section id="${id}"`), `${id} is on /how-it-works`);
    assert.ok(!home.includes(`<section id="${id}"`), `${id} is not on the home page`);
    assert.match(home, new RegExp(`\\^\\([^)]*\\b${id}\\b[^)]*\\)\\$`), `/#${id} is sent on`);
  }
  for (const l of ["/pricing", "/privacy", "/terms", "/refund", "/contact"]) assert.ok(home.includes(`href="${l}"`), l);
});

test("the home page story is marked as an example, promises nothing, and claims no link to the AI companies", () => {
  const story = read("index.html").match(/<section class="story"[\s\S]*?<\/section>/)[0];
  assert.equal((story.match(/class="scene/g) || []).length, 5);
  assert.equal((story.match(/<button type="button"/g) || []).length, 6, "one button per step, and play");
  for (const t of [/Example/, /made up/, /Nobody can guarantee/, /not connected to the companies/]) assert.match(story, t);
  assert.doesNotMatch(story, /<img|<video|https?:/, "nothing to download, no logos");
});

test("every public page has the same top bar links and can be read on the dark background", () => {
  for (const f of pages.filter(f => read(f).includes('class="site-foot"'))) {
    const html = read(f), body = html.slice(html.indexOf("<body"), html.indexOf('<footer class="site-foot"'));
    assert.match(body, /href="\/sample-report" class="nav-sample"/, f);
    assert.doesNotMatch(body.replace(/<script[\s\S]*?<\/script>/g, ""), /[^-]color:\s*#(334155|0f1720|64748b)/, `${f}: dark text belongs to a light page; use the theme's variables`);
  }
});

test("/how-it-works links to the partner offers from the menu, the price and its own section", () => {
  const html = read("how-it-works.html");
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

test("the FAQ and its FAQPage structured data ask the same questions", () => {
  const html = read("how-it-works.html");
  const ld = JSON.parse(fillPrices(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]));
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

test("every public page has the same footer, and every page it links to exists", () => {
  const feet = pages.map(f => [f, read(f).replace(/\r\n/g, "\n").match(/<footer[\s\S]*?<\/footer>/)?.[0]]).filter(([, x]) => x);
  assert.ok(feet.length >= 24);
  for (const [f, x] of feet) assert.equal(x, feet[0][1], f);
  for (const [, h] of feet[0][1].matchAll(/href="\/([\w-]*)/g)) if (h && h !== "sample-report") assert.ok(pages.includes(`${h}.html`), h);
});

test("every public footer shows the social icons, and only for pages that exist", async () => {
  const { SOCIAL, fillSocial } = await import("../lib/social.js");
  for (const f of pages.filter(f => read(f).includes('class="site-foot"'))) assert.match(read(f), /<div class="ft-social">\{\{SOCIAL\}\}<\/div>/, f);
  const html = fillSocial("{{SOCIAL}}");
  for (const s of SOCIAL) assert.equal(html.includes(`aria-label="${s.label || `HeyRanks on ${s.name}`}"`), !!s.url, s.name);
  assert.doesNotMatch(html, /href=""/);
});

test("the sample report's findings are in the page itself, for readers that don't run scripts", async () => {
  const { samplePage } = await import("../scripts/sample-page.mjs");
  const report = JSON.parse(read("assets/sample-report.json"));
  const html = samplePage(read("report.html"), report);
  const text = html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ");
  assert.doesNotMatch(html, /content="noindex"/);
  assert.equal((html.replace(/<script[\s\S]*?<\/script>/g, "").match(/<h1/g) || []).length, 1);
  assert.ok(text.includes(`${report.audit.score} out of 100`));
  assert.ok(text.split(/\s+/).length > 1500, "the report's contents, not just an introduction");
  const shown = report.findings.filter(f => f.severity !== "info").length;
  assert.equal((html.match(/<article>/g) || []).length, shown);
  // A finding's own text can't add markup to the page.
  const odd = { ...report, findings: [{ ...report.findings[0], title: "<img src=x>" }] };
  assert.ok(!samplePage(read("report.html"), odd).includes("<img src=x>"));
});

test("every page with the shared menu has a phone menu button, and its links exist", async () => {
  const { fillMenu } = await import("../lib/menu.js");
  const withMenu = pages.filter(f => read(f).includes('<nav class="top"'));
  assert.ok(withMenu.length >= 25);
  for (const f of withMenu) {
    const nav = read(f).match(/<nav class="top"[\s\S]*?<\/nav>/)[0];
    assert.match(nav, /\{\{MENU_BTN\}\}[\s\S]*\{\{MENU\}\}/, f);
    assert.doesNotMatch(fillMenu(read(f)), /\{\{MENU/, f);
  }
  for (const [, h] of fillMenu("{{MENU}}").matchAll(/href="\/([\w-]+)/g)) if (h !== "sample-report") assert.ok(pages.includes(`${h}.html`), h);
});
