// Free llms.txt generator (lib/llmstxt.js) against a fake website. No network: fetch is replaced.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";

mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-llmstxt-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "l.db").replace(/\\/g, "/")}`;
const L = await import("../lib/llmstxt.js");
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");

const SITE = "93.184.216.34", S = `https://${SITE}`;
const page = (title, desc, body = "", head = "") => `<!doctype html><html lang="en"><head><title>${title}</title>${desc ? `<meta name="description" content="${desc}">` : ""}${head}</head><body>${body}</body></html>`;
const HOME = page("Example Dental | Family dentist in Bhubaneswar", "Family dental clinic in Bhubaneswar: check-ups, implants and braces for all ages.",
  `<nav><a href="/about">About us</a> <a href="/services">Treatments</a> <a href="/contact">Contact</a> <a href="/login">Patient login</a> <a href="/privacy">Privacy</a> <a href="/blog/tag/teeth">Teeth</a> <a href="https://elsewhere.example/">Partner</a></nav>`,
  `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Dentist","name":"Example Dental","telephone":"+91 98765 43210","address":{"@type":"PostalAddress","streetAddress":"12 Main Road","addressLocality":"Bhubaneswar","addressCountry":"IN"},"areaServed":"Bhubaneswar"}</script>`);
const PAGES = {
  "/": HOME,
  "/about": page("About us | Example Dental", "Twenty years of family dentistry in Bhubaneswar."),
  "/services": page("Treatments [2026] - Example Dental", "Check-ups, cleaning, implants, braces and root canals."),
  "/contact": page("Contact Example Dental", null, "<h1>Contact</h1>"),
  "/pricing": page("Prices | Example Dental", "What each treatment costs."),
  "/services/implants": page("Dental implants | Example Dental", "Implants in one visit."),
  "/secret": page("Staff only", "x", "", `<meta name="robots" content="noindex">`),
};
let llms = null;
globalThis.fetch = async url => {
  const u = new URL(String(url));
  if (u.hostname !== SITE) throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { cause: { code: "ENOTFOUND" } });
  if (u.pathname === "/robots.txt") return new Response(`User-agent: OAI-SearchBot\nDisallow: /\n\nUser-agent: *\nAllow: /\nSitemap: ${S}/sitemap.xml`);
  if (u.pathname === "/llms.txt") return llms ? new Response(llms) : new Response("<html>Not found</html>", { status: 404, headers: { "content-type": "text/html" } });
  if (u.pathname === "/sitemap.xml") return new Response(`<urlset>${["/", "/pricing", "/services/implants", "/secret", "/privacy", "/terms"].map(p => `<url><loc>${S}${p}</loc></url>`).join("")}</urlset>`, { headers: { "content-type": "application/xml" } });
  const html = PAGES[u.pathname];
  return html ? new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }) : new Response("nf", { status: 404 });
};

test("site name, clean titles and business facts", () => {
  assert.equal(L.siteName({ title: "Example Dental | Family dentist in Bhubaneswar", og: {} }, { name: null }, "x.com"), "Example Dental");
  assert.equal(L.siteName({ title: "Home", og: { site_name: "Acme" } }, {}, "x.com"), "Acme");
  assert.equal(L.siteName({ title: "", og: {} }, { name: null }, "www.acme.in"), "acme.in");
  assert.equal(L.cleanTitle("Treatments [2026] - Example Dental", "Example Dental"), "Treatments (2026)");
  assert.equal(L.cleanTitle("Example Dental", "Example Dental"), "Example Dental");
  const f = L.businessFacts(HOME);
  assert.deepEqual([f.name, f.telephone, f.address, f.area], ["Example Dental", "+91 98765 43210", "12 Main Road, Bhubaneswar, IN", "Bhubaneswar"]);
});

test("page picking: menu and sitemap, useful pages first, logins and archives left out, legal pages optional", () => {
  const p = L.pickPages(`${S}/`, [{ url: `${S}/contact`, text: "Contact" }, { url: `${S}/about`, text: "About us" }, { url: `${S}/login`, text: "Login" }, { url: `${S}/privacy`, text: "Privacy" }],
    [`${S}/pricing`, `${S}/blog/tag/x`, `${S}/cart`, `${S}/terms`, `${S}/files/brochure.pdf`, "https://other.example/x"]);
  assert.deepEqual(p.main.map(x => new URL(x.url).pathname), ["/about", "/contact", "/pricing"]);
  assert.deepEqual(p.optional.map(x => new URL(x.url).pathname), ["/privacy", "/terms"]);
});

test("the draft: name, summary, facts, key pages with their own descriptions, optional links, and honest notes", async () => {
  const r = await L.draftLlmsTxt(SITE);
  const d = r.draft;
  assert.match(d, /^# Example Dental\n\n> Family dental clinic in Bhubaneswar: check-ups, implants and braces for all ages\.\n/);
  assert.match(d, /Serves: Bhubaneswar\nAddress: 12 Main Road, Bhubaneswar, IN\nPhone: \+91 98765 43210\nWebsite: https:\/\/93\.184\.216\.34\//);
  assert.match(d, /## Key pages\n\n- \[About us\]\(https:\/\/93\.184\.216\.34\/about\): Twenty years of family dentistry in Bhubaneswar\./);
  assert.match(d, /- \[Treatments \(2026\)\]\(https:\/\/93\.184\.216\.34\/services\): Check-ups, cleaning, implants, braces and root canals\./);
  assert.match(d, /- \[Contact Example Dental\]\(https:\/\/93\.184\.216\.34\/contact\)\n/, "no description: no colon");
  assert.match(d, /## Optional\n\n- \[Privacy\]\(https:\/\/93\.184\.216\.34\/privacy\)/);
  assert.ok(!/login|tag\/teeth|secret|elsewhere/.test(d), "logins, archives, noindex pages and other sites are left out");
  assert.equal(r.existing, null, "an HTML 404 page isn't an llms.txt");
  assert.ok(r.notes.some(n => /robots\.txt blocks OAI-SearchBot/.test(n)));
  assert.deepEqual(r.sources.pages_read >= 5, true);
});

test("an existing llms.txt is shown, and a missing description becomes a placeholder", async () => {
  llms = "# Example Dental\n\n> Our own summary of the clinic, written by hand.";
  const r = await L.draftLlmsTxt(SITE);
  assert.match(r.existing, /Our own summary/);
  assert.ok(r.notes[0].startsWith("You already have an llms.txt"));
  llms = null;
  const d = L.buildLlmsTxt({ name: "Acme", summary: null, facts: {}, origin: "https://acme.in", pages: [], optional: [] });
  assert.match(d, /> \[Write one or two sentences/);
  assert.match(d, /- \[Page name\]\(https:\/\/example\.com\/page\)/);
});

test("API: drafts for a real site, refuses junk and unreachable sites, and is rate limited", async () => {
  const env = { ...process.env, DB: d1(process.env) };
  const call = (body, ip = "1.2.3.4") => handleApi(new Request("https://heyranks.test/api/tools/llms-txt", {
    method: "POST", headers: { host: "heyranks.test", "content-type": "application/json", "x-forwarded-for": ip, "cf-connecting-ip": ip }, body: JSON.stringify(body),
  }), env, {}, "tools/llms-txt").then(async r => ({ status: r.status, data: await r.json() }));
  const ok = await call({ url: S });
  assert.equal(ok.status, 200);
  assert.match(ok.data.draft, /^# Example Dental/);
  assert.equal((await call({ url: "ftp://example.com" })).status, 400);
  const down = await call({ url: "no-such-site-heyranks.example" });
  assert.equal(down.status, 422);
  assert.match(down.data.error, /couldn't read .* homepage .*template/);
  let last;
  for (let i = 0; i < 10; i++) last = await call({ url: S }, "5.6.7.8");
  assert.equal(last.status, 200);
  assert.equal((await call({ url: S }, "5.6.7.8")).status, 429, "10 drafts an hour per visitor");
});
