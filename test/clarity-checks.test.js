// The 15 "can a customer or an AI assistant tell what you do, where, when and for how much" checks. Pure; no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runChecks, scoreChecks, diffFindings, SCORE_VERSION } from "../lib/analysis.js";
import { CHECKS } from "../lib/catalog.js";
import { extractPage } from "../lib/crawler.js";

const IDS = ["ai_snippets", "schema_contact", "site_name", "profiles_linked", "faq", "headline_clear", "location_named", "subheadings",
  "about_page", "service_pages", "prices_shown", "reviews_linked", "location_shown", "opening_hours", "tap_to_call"];
const words = n => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
const record = (html, url = "https://example.com/", extra = {}) => ({ url, final_url: url, status: 200, redirects: 0, headers: {}, page: extractPage(html, url), ...extra });
const doc = (head, body, lang = "en") => `<html lang="${lang}"><head>${head}</head><body>${body}</body></html>`;
/** Results of the new checks by id; `other` adds crawled pages, `headers` sets homepage headers. */
function clarity(html, { kind = "scan", other = [], headers = {} } = {}) {
  const home = { ...record(html), headers, isHome: true, depth: 0 };
  const all = runChecks({ host: "example.com", org: null, origin: "https://example.com", home, pages: [home, ...other],
    robots: { measured: true, found: true, parsed: { groups: [], sitemaps: [] } }, sitemap: { measured: true, found: true, valid: true, files: ["s"], urls: [] },
    llms: { measured: true, found: true }, httpRedirect: { measured: true, toHttps: true, final: "https://example.com/", chain: [] },
    email: null, rdap: null, dnssec: null, tls: null, psi: { mobile: null, error: "not run" } }, kind);
  return Object.fromEntries(all.filter(c => IDS.includes(c.id)).map(c => [c.id, c]));
}
const status = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.status]));
const ld = o => `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", ...o })}</script>`;
const CLINIC = { "@type": "Dentist", name: "Smile Dental", telephone: "+91-98765-43210", sameAs: ["https://www.facebook.com/smile"],
  address: { "@type": "PostalAddress", streetAddress: "12 Station Road", addressLocality: "Bhubaneswar", postalCode: "751001" }, openingHours: "Mo-Sa 09:00-19:00" };

const COMPLETE = doc(`<title>Family dentist in Bhubaneswar | Smile Dental</title><meta name="description" content="Dentist in Bhubaneswar">${ld(CLINIC)}`,
  `<h1>Family dentist in Bhubaneswar</h1><p>${words(350)}</p><h2>Services</h2><h2>Prices</h2><p>Root canal from ₹3,500</p><h2>Common questions</h2>
   <h3>How much does a root canal cost?</h3><h3>Do you see children too?</h3><h3>Are you open on Sundays?</h3>
   <a href="/root-canal">Root canal</a><a href="/braces">Braces</a><a href="/implants">Implants</a><a href="/about">About us</a>
   <a href="https://www.instagram.com/smile">Instagram</a><a href="https://www.justdial.com/smile">Read our reviews</a><a href="tel:+919876543210">Call</a>`);

test("a complete local business passes all 15", () => {
  const r = clarity(COMPLETE);
  assert.deepEqual(status(r), Object.fromEntries(IDS.map(id => [id, "pass"]).sort((a, b) => Object.keys(r).indexOf(a[0]) - Object.keys(r).indexOf(b[0]))));
  assert.equal(Object.keys(r).length, 15);
});

test("a thin 'Welcome' homepage fails what's missing, and its score drops for it", () => {
  const html = doc("<title>Home | Acme</title>", `<h1>Welcome to Acme</h1><p>${words(320)} Call 98765 43210</p><a href="/contact">Contact</a>`);
  const s = status(clarity(html));
  assert.deepEqual(s, { ai_snippets: "pass", site_name: "fail", headline_clear: "fail", profiles_linked: "fail", faq: "fail", subheadings: "fail",
    about_page: "fail", service_pages: "fail", prices_shown: "fail", reviews_linked: "fail", location_shown: "fail", tap_to_call: "fail" });
  const worse = scoreChecks(Object.values(clarity(html))).overall, better = scoreChecks(Object.values(clarity(COMPLETE))).overall;
  assert.equal(better, 100);
  assert.ok(worse < 25, `scored ${worse}`);
});

test("an online-only business isn't asked for an address, opening hours or a tappable phone number", () => {
  const r = clarity(doc(`<title>Invoicing software for freelancers</title>${ld({ "@type": "OnlineStore", name: "Bill", email: "a@example.com" })}`,
    `<h1>Invoicing software for freelancers</h1><p>${words(120)}</p><a href="/signup">Sign up</a>`));
  for (const id of ["location_shown", "opening_hours", "tap_to_call", "location_named"]) assert.equal(r[id], undefined, id);
  assert.equal(r.schema_contact.status, "pass", "no address needed online");
});

test("a problem another check already reports isn't counted again", () => {
  const noSchema = clarity(doc("<title>Plumber in Pune</title>", `<h1>Plumber in Pune</h1><p>${words(120)}</p>`));
  assert.equal(noSchema.schema_contact, undefined, "no structured data: reported by the schema check");
  const empty = clarity(doc("<title>Acme plumbing services</title>", '<div id="root"></div>'));
  for (const id of IDS.filter(id => CHECKS[id].needs_text)) assert.equal(empty[id].status, "na", `${id}: an empty page is reported by thin_content`);
  assert.equal(empty.site_name.status, "fail", "still judged: it's read from the page code");
});

test("wording checks only run on English pages", () => {
  const r = clarity(doc("<title>Startseite</title>", `<h1>Willkommen</h1><p>${words(120)}</p><a href="tel:+4930123456">Anrufen</a>`, "de"));
  for (const id of ["headline_clear", "about_page", "location_shown", "opening_hours"]) assert.equal(r[id], undefined, id);
  assert.equal(r.tap_to_call.status, "pass");
});

test("only real phone numbers count, not dates, prices or order numbers", () => {
  const phone = t => extractPage(doc("", `<p>${t}</p>`), "https://example.com/").signals.phone_text;
  for (const t of ["Updated +2025-01-25", "Price 1,250,000", "Order 20250125001", "2019-2026", "PIN 751024"]) assert.equal(phone(t), null, t);
  for (const t of ["+91 98765 43210", "9876543210", "0674-2345678", "(415) 555-0132", "+44 20 7946 0958"]) assert.equal(phone(`Call ${t} today`), t);
});

test("share buttons aren't profiles, and other spellings of a town count", () => {
  const s = extractPage(doc("", '<a href="https://www.facebook.com/sharer/sharer.php?u=x">Share</a><a href="https://twitter.com/intent/tweet">Tweet</a><a href="https://in.linkedin.com/company/x">LinkedIn</a>'), "https://example.com/").signals;
  assert.deepEqual(s.profiles, ["linkedin.com"]);
  const town = { ...CLINIC, address: { ...CLINIC.address, addressLocality: "Bengaluru" } };
  const r = t => clarity(doc(`<title>${t}</title>${ld(town)}`, `<h1>Dental care for families</h1><p>${words(120)}</p>`)).location_named.status;
  assert.equal(r("Dentist in Bangalore"), "pass");
  assert.equal(r("Dentist in Mysore"), "fail");
});

test("headlines that do say something pass", () => {
  const h = (title, h1) => clarity(doc(`<title>${title}</title>`, `<h1>${h1}</h1><p>${words(60)}</p>`)).headline_clear.status;
  assert.equal(h("Home loans in Delhi", "Home loans made simple"), "pass", "'Home' as part of real wording");
  assert.equal(h("Welcome | Acme", "Wedding photos in Goa"), "warn");
  assert.equal(h("Home", "Welcome"), "fail");
});

test("a rule against quoting is caught in the meta tag and in the header", () => {
  const body = `<h1>Plumber in Pune</h1><p>${words(60)}</p>`;
  assert.equal(clarity(doc('<meta name="robots" content="index, nosnippet">', body)).ai_snippets.status, "fail");
  assert.equal(clarity(doc('<meta name="robots" content="max-snippet:0">', body)).ai_snippets.status, "fail");
  assert.equal(clarity(doc('<meta name="robots" content="max-snippet:-1">', body)).ai_snippets.status, "pass");
  assert.equal(clarity(doc("", body), { headers: { "x-robots-tag": "nosnippet" } }).ai_snippets.status, "fail");
});

test("in a full audit, something found only on another page earns half and says where", () => {
  const home = doc("<title>Plumber in Pune</title>", `<h1>Plumber in Pune</h1><p>${words(80)}</p><a href="tel:+919876543210">Call</a>`);
  const prices = record(doc("<title>Rates</title>", `<p>${words(60)} Tap repair ₹400</p>`), "https://example.com/rates", { depth: 1 });
  const r = clarity(home, { kind: "audit", other: [prices] }).prices_shown;
  assert.equal(r.status, "warn");
  assert.equal(r.credit, 0.5);
  assert.match(r.evidence.detected, /example\.com\/rates/);
});

test("pages saved by an audit that started before this release are 'not measured', not failed", () => {
  const home = { ...record(COMPLETE), isHome: true, depth: 0 };
  delete home.page.signals;
  const checks = runChecks({ host: "example.com", org: null, home, pages: [home], robots: null, sitemap: null, llms: null, httpRedirect: null, email: null, rdap: null, dnssec: null, tls: null, psi: null }, "audit");
  for (const id of IDS) assert.equal(checks.find(c => c.id === id).status, "na", id);
});

test("the first audit with the new checks doesn't call them new problems; later ones do", () => {
  assert.deepEqual(Object.keys(CHECKS).filter(id => CHECKS[id].since === 3).sort(), [...IDS].sort());
  const f = id => ({ fingerprint: id, check_id: id, title: id, severity: "low" });
  const now = [f("faq"), f("title")], before = [f("llms")];
  const first = diffFindings(now, before, 2);
  assert.deepEqual(first.new.map(x => x.fingerprint), ["title"]);
  assert.deepEqual(first.resolved.map(x => x.fingerprint), ["llms"]);
  assert.deepEqual(diffFindings(now, before, 3).new.map(x => x.fingerprint), ["faq", "title"]);
});

test("the number of checks we advertise is the number a full homepage scan runs", () => {
  assert.equal(SCORE_VERSION, 3);
  const measured = { measured: true, records: [], includes: [] };
  const home = { ...record(COMPLETE.replace("</body>", "<form><input name=a></form></body>")), isHome: true, depth: 0 };
  const n = runChecks({ host: "example.com", org: "example.com", origin: "https://example.com", home, pages: [home],
    robots: { measured: true, found: true, parsed: { groups: [], sitemaps: [] } }, sitemap: { measured: true, found: true, valid: true, files: ["s"], urls: [] },
    llms: { measured: true, found: true }, httpRedirect: { measured: true, toHttps: true, final: "https://example.com/", chain: [] },
    email: { domain: "example.com", host: "example.com", mx: measured, spf: measured, dmarc: measured, dkim: { measured: true, selectors_found: [], selectors_probed: ["google"] }, provider: null },
    rdap: { domain: "example.com", days_left: 300, expires: "2027-10-01" }, dnssec: { signed: true }, tls: null, psi: null }, "scan").length;
  assert.ok(n >= 55, `a full scan runs ${n} checks`);
  for (const f of ["index.html", "pricing.html", "about.html", "llms.txt"]) {
    const text = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    assert.match(text, /\b55 checks/, f);
    assert.doesNotMatch(text, /\b40[ -]check/, f);
  }
});
