// The checks added in score version 4: what a careful reviewer notices by reading a site. Pure, apart from two tests with a fake network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runChecks, diffFindings, toFindings } from "../lib/analysis.js";
import { CHECKS, presentFinding } from "../lib/catalog.js";
import { extractPage, TEXT_CUT } from "../lib/crawler.js";
import { checkVariant, checkMissingPage } from "../lib/scan.js";
import { checkReview, REVIEW_POINTS } from "../lib/ai.js";

const YEAR = new Date().getFullYear();
const words = n => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
const doc = (body, head = "<title>Acme plumbing services</title>") => `<html lang="en"><head><meta name="viewport" content="width=device-width">${head}</head><body>${body}</body></html>`;
const ld = o => `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", ...o })}</script>`;
const rec = (html, path = "/") => { const url = `https://example.com${path}`; return { url, final_url: url, status: 200, redirects: 0, headers: {}, page: extractPage(html, url), isHome: path === "/", depth: path === "/" ? 0 : 1 }; };
function check(html, { kind = "scan", other = {}, ...data } = {}) {
  const home = rec(html), pages = [home, ...Object.entries(other).map(([p, h]) => rec(h, p))];
  return Object.fromEntries(runChecks({ host: "example.com", org: "example.com", origin: "https://example.com", home, pages, robots: null, sitemap: null, llms: null,
    httpRedirect: null, email: null, rdap: null, dnssec: null, tls: null, psi: null, ...data }, kind).map(c => [c.id, c]));
}
const status = (html, id, x) => check(html, x)[id]?.status;
const text = `<h1>Plumber in Pune</h1><p>${words(80)}</p>`;

test("every new check has the text a report needs", () => {
  const ids = Object.keys(CHECKS).filter(id => CHECKS[id].since === 4);
  assert.equal(ids.length, 18);
  for (const id of ids) {
    const f = presentFinding({ check_id: id, category: CHECKS[id].category }, { host: "example.com", org: "example.com", origin: "https://example.com" });
    assert.ok(f.why && f.impact && f.steps.length && f.time && f.expertise && f.verify && CHECKS[id].pass, id);
    assert.ok(CHECKS[id].weight > 0, `${id} counts`);
  }
  const f = id => ({ fingerprint: id, check_id: id, title: id, severity: "low" });
  assert.deepEqual(diffFindings([f("link_text")], [], 3).new, [], "not a new problem the first time we look");
});

test("a page that is empty without JavaScript is reported once, not also as thin", () => {
  const r = check(doc('<div id="root"></div><script src="/app.js"></script>'));
  assert.equal(r.readable_without_js.status, "fail");
  assert.equal(r.readable_without_js.severity, "high");
  assert.equal(r.thin_content.status, "na");
  assert.equal(status(doc("<p>Coming soon</p>"), "thin_content"), "fail", "no scripts: simply a thin page");
  assert.equal(status(doc(text), "readable_without_js"), "pass");
});

test("leftover template text is found, code samples and ordinary words aren't", () => {
  for (const t of ["Lorem ipsum dolor", "Just another WordPress site", "Add your heading text here", "Mail info@example.com", "Call 123-456-7890"]) assert.equal(status(doc(`${text}<p>${t}</p>`), "placeholder_text"), "fail", t);
  assert.equal(status(doc(`${text}<a href="/sample-page/">Sample</a>`), "placeholder_text"), "fail");
  for (const t of ["<pre>name@example.com</pre>", "<p>Call 98765 43210</p>", "<p>Mail care@acme.in</p>", '<input placeholder="name@example.com">']) assert.equal(status(doc(text + t), "placeholder_text"), "pass", t);
});

test("phone numbers in the code and on the page are compared whatever their format", () => {
  const page = (code, shown) => doc(`${text}${shown}`, `<title>Plumber in Pune</title>${ld({ "@type": "Plumber", name: "A", telephone: code })}`);
  const bad = check(page("+91 90000 00001", '<a href="tel:+919000000002">Call</a>')).facts_match;
  assert.equal(bad.status, "fail");
  assert.match(bad.evidence.detected, /\+91 90000 00001.*\+919000000002/);
  for (const shown of ['<a href="tel:09000000001">Call</a>', "<p>Call 90000-00001</p>", "<p>Call +91 90000 00001 or 98765 43210</p>"]) assert.equal(status(page("+91-9000000001", shown), "facts_match"), "pass", shown);
  assert.equal(status(page("+91-9000000001", ""), "facts_match"), undefined, "no number shown: nothing to compare");
});

test("social icons that lead nowhere are reported and no longer count as a profile", () => {
  const r = check(doc(`${text}<a href="https://www.facebook.com/"><i class="fa fa-facebook"></i></a><a href="#" aria-label="Instagram"></a>`));
  assert.equal(r.social_empty.status, "fail");
  assert.match(r.social_empty.evidence.detected, /Facebook, Instagram/);
  assert.equal(r.profiles_linked.status, "fail");
  assert.equal(status(doc(`${text}<a href="#">Instagram marketing</a>`), "social_empty"), undefined, "a menu item, not an icon");
  assert.equal(status(doc(`${text}<a href="#" class="instagram"></a><a href="https://instagram.com/acme">Instagram</a>`), "social_empty"), "pass", "a working link is there too");
});

test("structured data: broken blocks, harmless line breaks, ratings nobody can see", () => {
  const good = ld({ "@type": "Plumber", name: "A" }), head = x => `<title>Plumber in Pune</title>${good}${x}`;
  assert.equal(status(doc(text, head('<script type="application/ld+json">{"@type":"WebSite",}</script>')), "schema_errors"), "fail");
  assert.equal(status(doc(text, head('<script type="application/ld+json">{"@type":"WebSite","name":"two\nlines"}</script>')), "schema_errors"), "pass");
  assert.equal(status(doc(text, head('<script type="application/ld+json">//<![CDATA[\n{"@type":"WebSite"}\n//]]></script>')), "schema_errors"), "pass");
  const rated = ld({ "@type": "Plumber", name: "A", aggregateRating: { "@type": "AggregateRating", ratingValue: "4.9", reviewCount: 17 } });
  assert.equal(status(doc(text, rated), "rating_unsupported"), "warn");
  assert.equal(status(doc(`${text}<p>Rated 4.9 from 17 Google reviews</p>`, rated), "rating_unsupported"), "pass");
  assert.equal(status(doc(text), "rating_unsupported"), undefined);
});

test("forms: questions are counted, not buttons, hidden fields or each radio button", () => {
  const form = n => `<form>${Array.from({ length: n }, (_, i) => `<input name="f${i}">`).join("")}<input type="hidden" name="h"><input type="submit"></form>`;
  assert.equal(status(doc(text + form(8)), "form_long"), "fail");
  assert.equal(status(doc(text + form(7)), "form_long"), "pass");
  assert.equal(status(doc(`${text}<form><input name=a><input name=b>${'<input type="radio" name="slot">'.repeat(12)}</form>`), "form_long"), "pass");
  assert.equal(status(doc(text), "form_long"), undefined, "no form");
});

test("shops, experts, zoom, titles, links and the footer year", () => {
  const cart = '<a href="/cart">Cart</a>';
  assert.equal(status(doc(text + cart), "store_policies"), "fail");
  assert.equal(status(doc(`${text}${cart}<a href="/refund-policy">Refunds</a>`), "store_policies"), "pass");
  assert.equal(status(doc(text), "store_policies"), undefined);

  const clinic = x => doc(`<h1>Dental clinic in Pune</h1><p>${words(80)} ${x}</p>`, "<title>Dental clinic in Pune</title>");
  assert.equal(status(clinic(""), "expert_named"), "fail");
  assert.equal(status(clinic("Dr. Asha Rao"), "expert_named"), "warn");
  assert.equal(status(clinic("Dr. Asha Rao, BDS, MDS"), "expert_named"), "pass");
  assert.equal(status(doc(text, "<title>Clinic management software</title>"), "expert_named"), undefined, "sells to clinics, isn't one");
  assert.equal(status(doc(text), "expert_named"), undefined);

  assert.equal(status(doc(text).replace("width=device-width", "width=device-width, maximum-scale=1.0, user-scalable=no"), "zoom_blocked"), "fail");
  assert.equal(status(doc(text).replace("width=device-width", "width=device-width, maximum-scale=10"), "zoom_blocked"), "pass");

  assert.equal(status(doc(text, "<title>Hotels in Malad | Hotels in Goregaon | Hotels in Andheri | Hotels near me</title>"), "title_stuffed"), "fail");
  assert.equal(status(doc(text, "<title>Acme: hand tools, power tools and measuring tools</title>"), "title_stuffed"), "pass");

  const more = n => '<a href="/x">Read more</a>'.repeat(n);
  assert.equal(status(doc(text + more(5)), "link_text"), "fail");
  assert.equal(status(doc(text + more(4)), "link_text"), "pass");
  assert.equal(status(doc(text + more(9).replaceAll("<a ", '<a aria-label="Read more about drains" ')), "link_text"), "pass");

  assert.equal(status(doc(`${text}<p>© 2019 Acme</p>`), "copyright_old"), "fail");
  for (const y of [`© 2015-${YEAR} Acme`, `Copyright ${YEAR - 1} Acme`]) assert.equal(status(doc(`${text}<p>${y}</p>`), "copyright_old"), "pass", y);
  assert.equal(status(doc(`${text}<p>Since 2015</p>`), "copyright_old"), undefined);
});

test("language tags", () => {
  const tags = list => `<title>Plumber in Pune</title>${list.map(([l, u]) => `<link rel="alternate" hreflang="${l}" href="${u}">`).join("")}`;
  assert.equal(status(doc(text, tags([["en-IN", "https://example.com/"], ["hi-IN", "https://example.com/hi/"]])), "hreflang"), "pass");
  assert.equal(status(doc(text, tags([["en-UK", "https://example.com/"]])), "hreflang"), "fail");
  assert.equal(status(doc(text, tags([["hi-IN", "https://example.com/hi/"]])), "hreflang"), "fail");
  assert.equal(status(doc(text), "hreflang"), undefined);
});

test("the full audit also looks at articles and product pages", () => {
  const post = (by, extra = "") => doc(`<h1>How to fix a tap</h1><p>${by}</p><p>${words(80)}</p>`, `<title>How to fix a tap</title>${extra}`);
  const audit = (path, html) => check(doc(text), { kind: "audit", other: { [path]: html } });
  assert.equal(audit("/blog/how-to-fix-a-tap", post("")).article_author.status, "fail");
  assert.equal(audit("/blog/how-to-fix-a-tap", post("By Asha Rao, 3 March 2026")).article_author.status, "pass");
  assert.equal(audit("/blog/how-to-fix-a-tap", post("3 March 2026", ld({ "@type": "BlogPosting", author: { name: "admin" } }))).article_author.status, "fail", "'admin' isn't a name");
  const product = offers => doc(`${text}<a href="/cart">Cart</a>`, `<title>Brass tap</title>${offers ? ld({ "@type": "Product", name: "Tap", offers }) : ""}`);
  assert.equal(audit("/products/brass-tap", product(null)).product_schema.status, "fail");
  assert.equal(audit("/products/brass-tap", product({ price: "499" })).product_schema.status, "fail", "no stock status");
  assert.equal(audit("/products/brass-tap", product({ price: "499", availability: "https://schema.org/InStock" })).product_schema.status, "pass");
  assert.equal(check(doc(text)).article_author, undefined, "not part of the homepage check");
});

async function withNet(handler, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = async u => handler(new URL(String(u)));
  try { return await fn(); } finally { globalThis.fetch = real; }
}
const A = "93.184.216.34", B = "93.184.216.35"; // public IPs, so no DNS lookup is needed
const home = host => ({ status: 200, final_url: `https://${host}/` });
const to = url => new Response(null, { status: 301, headers: { location: url } });

test("with and without www: redirects either way are fine, two copies or a dead address aren't", async () => {
  const state = async (handler, h = home(A)) => (await withNet(handler, () => checkVariant(B, A, h)))?.state;
  assert.equal(await state(u => (u.hostname === B ? to(`https://${A}/`) : new Response("ok"))), "ok");
  assert.equal(await state(() => { throw new Error("not asked"); }, home(B)), "ok", "the scanned address itself redirects to the other one");
  assert.equal(await state(() => new Response("ok")), "both");
  const refused = () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); };
  assert.equal(await state(refused), "down");
  const blocked = await withNet(() => new Response("no", { status: 403 }), () => checkVariant(B, A, home(A)));
  assert.equal(blocked.measured, false, "blocked isn't broken");

  const r = s => check(doc(text), { hostVariant: s }).host_variant;
  assert.deepEqual([r({ host: "www.example.com", measured: true, state: "dns" }).severity, r({ host: "example.com", measured: true, state: "dns" }).severity], ["low", "high"]);
  assert.equal(r({ host: "www.example.com", measured: false }).status, "na");
});

test("a page that doesn't exist should say so", async () => {
  const ask = handler => withNet(handler, () => checkMissingPage(`https://${A}`));
  assert.equal((await ask(() => new Response("nf", { status: 404 }))).ok, true);
  assert.equal((await ask(() => new Response("<html>app</html>", { headers: { "content-type": "text/html" } }))).ok, false);
  assert.equal((await ask(() => new Response('<html><meta name="robots" content="noindex">', { headers: { "content-type": "text/html" } }))).ok, true);
  assert.equal((await ask(u => (u.pathname === "/" ? new Response("home") : to("/")))).redirected, true);
  assert.equal((await ask(() => new Response("busy", { status: 503 }))).measured, false);
});

test("the homepage review keeps only what can be checked", () => {
  const page = "Smile Dental. Best clinic in Pune! Open since 2009. Award winning team. Call us today.";
  const p = (point, verdict, quote, rewrite = "", finding = "A finding.") => ({ point, verdict, quote, finding, rewrite });
  const out = checkReview([
    p("honesty", "weak", "“best clinic in Pune”", "Dental clinic in Pune, open since 2009."),
    p("opening", "good", "Smile Dental", "Not needed."),
    p("proof", "weak", "words that aren't there", "x"),
    p("evidence", "missing", "", "Open since 2009, with 4,000 patients."),
    p("difference", "missing", "", "The leading clinic in Pune."),
    p("worries", "missing", "", "A check-up costs [price]. Our award winning team sees you within [2 days]."),
    p("wording", "missing", "", "Certified dentists."),
    p("opening", "weak", "Smile Dental", "A second go."),
    { ...p("next_step", "weak", "Call us today"), finding: " " },
  ], page);
  assert.deepEqual(out.map(x => x.point), ["opening", "difference", "evidence", "worries", "wording", "honesty"], "page order, one each, quotes that exist");
  const by = Object.fromEntries(out.map(x => [x.point, x]));
  assert.equal(by.opening.rewrite, "", "nothing to rewrite when it's good");
  assert.equal(by.evidence.rewrite, "", "an invented figure");
  assert.equal(by.difference.rewrite, "", "a boast");
  assert.equal(by.wording.rewrite, "", "a claim the page doesn't make");
  assert.match(by.worries.rewrite, /award winning/, "the page says it already; [blanks] may hold figures");
  assert.equal(by.honesty.rewrite, "Dental clinic in Pune, open since 2009.");
  assert.equal(by.honesty.label, REVIEW_POINTS.honesty[0]);
});

test("a very long page is read from both ends", () => {
  const p = extractPage(doc(`<p>START ${words(4000)} END</p>`), "https://example.com/");
  assert.ok(p.text_main.startsWith("START") && p.text_main.endsWith("END") && p.text_main.includes(TEXT_CUT) && p.text_main.length < 20_200);
});

test("our own pages pass the checks we sell", () => {
  for (const f of ["index.html", "about.html", "pricing.html"]) {
    const html = readFileSync(new URL(`../${f}`, import.meta.url), "utf8"), found = toFindings(Object.values(check(html))).filter(x => CHECKS[x.check_id].since === 4);
    assert.deepEqual(found.map(x => `${x.check_id}: ${x.evidence.detected}`), [], f);
  }
});
