// The 15 "can a customer or an AI assistant tell what you do, where, when and for how much" checks. Pure; no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runChecks, scoreChecks, diffFindings, SCORE_VERSION } from "../lib/analysis.js";
import { CHECKS } from "../lib/catalog.js";
import { extractPage, fetchPageRecord } from "../lib/crawler.js";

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

test("software with an office address and a phone isn't asked for opening hours, and gets review sites that fit it", () => {
  const page = type => clarity(doc(`<title>Invoicing software</title>${ld({ "@type": type, name: "Bill", telephone: "+91-98765-43210" })}`,
    `<h1>Invoicing software</h1><p>${words(120)}</p><p>Plot No. 7, Station Road, Bhubaneswar 751001</p><a href="tel:+919876543210">Call</a>`));
  const saas = page("SoftwareApplication"), shop = page("Dentist");
  assert.equal(saas.opening_hours, undefined);
  assert.equal(shop.opening_hours.status, "fail", "a local business still is");
  const steps = r => CHECKS.reviews_linked.steps({ f: r.reviews_linked }).join(" ") + CHECKS.reviews_linked.code({ f: r.reviews_linked });
  assert.match(steps(saas), /Trustpilot, G2/);
  assert.doesNotMatch(steps(saas), /Google/);
  assert.match(steps(shop), /Google Business Profile/);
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

test("opening hours and FAQ sections are told apart from look-alike wording", () => {
  const s = t => extractPage(doc("", t), "https://example.com/").signals;
  for (const t of ["Ships in 24 hours", "24/7 customer support", "Free cancellation before 24 hours", "peak hours"]) assert.equal(s(`<p>${t}</p>`).hours, false, t);
  for (const t of ["Mon-Sat: 11AM - 7PM", "Open 24 hours", "24x7 Emergency", "Open daily", "Clinic timings 9 to 5"]) assert.equal(s(`<p>${t}</p>`).hours, true, t);
  assert.equal(s("<p>Frequently Asked Questions</p>").faq, true);
  assert.equal(s("<h2>Our FAQ’s</h2>").faq, true);
  assert.equal(s("<p>Ask us anything</p>").faq, false);
});

test("every real schema.org business type counts, with contact details wherever they're given", () => {
  const ld = o => extractPage(doc(`<script type="application/ld+json">${JSON.stringify(o)}</script>`, "<p>Hi</p>"), "https://example.com/").jsonld;
  for (const t of ["Hospital", "Pharmacy", "Bakery", "BeautySalon", "RealEstateAgent", "TravelAgency", "CollegeOrUniversity", "https://schema.org/Dentist", "DentalClinic"]) {
    assert.equal(ld({ "@type": t, name: "Acme" }).facts.name, "Acme", t);
  }
  for (const t of ["Person", "Service", "MedicalCondition", "MedicalWebPage", "TaxiService"]) assert.equal(ld({ "@type": t, name: "Acme" }).facts.name, undefined, t);
  assert.equal(ld({ "@type": "Hospital", contactPoint: [{ email: "a@b.in" }, { telephone: "+91 97410 00000" }] }).facts.telephone, "+91 97410 00000");
  const f = ld({ "@type": "Organization", location: [{ "@type": "Place", address: { streetAddress: "1 MG Road", addressCountry: { name: "India" } }, telephone: 8040000000 }] }).facts;
  assert.deepEqual([f.address, f.telephone], ["1 MG Road, India", "8040000000"]);
  assert.equal(ld({ "@type": "Store", address: { streetAddress: "", postalCode: null } }).facts.address, undefined);
});

test("a large page is read to its footer, and a broken one can't stall the scanner", async () => {
  const real = globalThis.fetch;
  try {
    const menu = Array.from({ length: 600 }, (_, i) => `<a href="/p${i}">Page ${i}</a>`).join("");
    const html = doc("", `${menu}<div style="${"x".repeat(900_000)}"></div><footer>Timings 9:30 am to 6:30 pm <a href="tel:+919741000000">Call</a> <a href="/privacy">Privacy</a> <a href="/faq/">Help</a></footer>`);
    globalThis.fetch = async () => new Response(html, { headers: { "content-type": "text/html" } });
    const { page } = await fetchPageRecord("https://93.184.216.34/");
    assert.deepEqual([page.conversion.phones, page.conversion.privacy_link, page.signals.hours, page.signals.faq], [1, true, true, true]);
  } finally { globalThis.fetch = real; }
  const started = Date.now();
  for (const bit of ["<a href=x>", "<button>", "<h2>", "<address>", "<!--", "<script>", "<label>", "<a "]) extractPage(`<body>${bit.repeat(Math.floor(2_000_000 / bit.length))}`, "https://example.com/");
  assert.ok(Date.now() - started < 15_000, "each unclosed tag used to restart the search: minutes per page");
  assert.equal(extractPage(doc("", "<!-- Open daily --><p>Hi</p>"), "https://example.com/").signals.hours, false, "commented-out text isn't on the page");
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

test("only crawlers that feed AI answers count; blocking training crawlers is the owner's choice", () => {
  const groups = (...agents) => ({ measured: true, found: true, parsed: { groups: agents.map(a => ({ agents: [a], rules: [{ allow: false, path: "/" }], crawlDelay: null })), sitemaps: [] } });
  const ai = robots => {
    const home = { ...record(COMPLETE), isHome: true, depth: 0 };
    const all = runChecks({ host: "example.com", org: null, home, pages: [home], robots, sitemap: null, llms: { measured: true, found: false }, httpRedirect: null, email: null, rdap: null, dnssec: null, tls: null, psi: null }, "scan");
    return all.find(c => c.id === "ai");
  };
  const training = ai(groups("gptbot", "claudebot"));
  assert.equal(training.status, "pass");
  assert.match(training.evidence.detected, /GPTBot and ClaudeBot are blocked; that only stops AI training/);
  const search = ai(groups("oai-searchbot"));
  assert.equal(search.status, "fail");
  assert.match(search.evidence.detected, /OAI-SearchBot \(ChatGPT search\)/);
});

test("a missing llms.txt costs nothing and isn't listed as an issue", () => {
  assert.equal(CHECKS.llms.weight, 0);
  assert.equal(CHECKS.llms.severity, "info");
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
  assert.equal(SCORE_VERSION, 5);
  const measured = { measured: true, records: [], includes: [] };
  const home = { ...record(COMPLETE.replace("</body>", "<form><input name=a></form></body>")), isHome: true, depth: 0 };
  const n = runChecks({ host: "example.com", org: "example.com", origin: "https://example.com", home, pages: [home],
    robots: { measured: true, found: true, parsed: { groups: [], sitemaps: [] } }, sitemap: { measured: true, found: true, valid: true, files: ["s"], urls: [] },
    llms: { measured: true, found: true }, httpRedirect: { measured: true, toHttps: true, final: "https://example.com/", chain: [] },
    email: { domain: "example.com", host: "example.com", mx: measured, spf: measured, dmarc: measured, dkim: { measured: true, selectors_found: [], selectors_probed: ["google"] }, provider: null },
    rdap: { domain: "example.com", days_left: 300, expires: "2027-10-01" }, dnssec: { signed: true }, tls: null, psi: null }, "scan").length;
  assert.ok(n >= 60, `a full scan runs ${n} checks`);
  for (const f of ["index.html", "pricing.html", "about.html", "llms.txt"]) {
    const text = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    assert.match(text, /\b60\+ checks/, f);
    assert.doesNotMatch(text, /\b(40|55)[ -]check/, f);
  }
});
