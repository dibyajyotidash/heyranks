// The free check's public-footprint panel: page extraction, Indian registration-number decoding, the domain-owner
// record from RDAP, the hosting network over DNS, which pages get read, and how it all merges into the panel.
// Pure functions only — no live network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractIdentity, pickPages, phoneKey, hostingNetwork, footprintSummary, MAX_PAGES, dnsRecords, dnsSummary, parseArchive, parseCtLog } from "../lib/footprint.js";
import { registrantFromRdap } from "../lib/domain.js";
import { parseRobots } from "../lib/crawler.js";

const HOME = "https://sunrisedental.in/";
const PAGE = `<!DOCTYPE html><html lang="en"><head>
<title>Sunrise Dental Clinic</title>
<meta property="og:site_name" content="Sunrise Dental">
<meta name="generator" content="WordPress 6.4.2">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Dentist",
  "name":"Sunrise Dental Clinic","legalName":"Sunrise Healthcare LLP","telephone":"+91 73258 83395",
  "email":"care@sunrisedental.in","founder":{"@type":"Person","name":"Dr. Asha Rao"},"foundingDate":"2009",
  "priceRange":"₹₹","address":{"@type":"PostalAddress","streetAddress":"Plot 12, MG Road","addressLocality":"Bhubaneswar","addressRegion":"Odisha","postalCode":"751024","addressCountry":"IN"},
  "geo":{"@type":"GeoCoordinates","latitude":20.2961,"longitude":85.8245},
  "aggregateRating":{"@type":"AggregateRating","ratingValue":"4.8","reviewCount":"212"},
  "openingHoursSpecification":[{"@type":"OpeningHoursSpecification","dayOfWeek":["Monday","Tuesday"],"opens":"09:00","closes":"18:00"}],
  "sameAs":["https://www.facebook.com/sunrisedental","https://instagram.com/sunrisedental/","https://www.facebook.com/sharer/sharer.php?u=x"]}</script>
</head><body>
<header><a href="/">Home</a> <a href="/about-us">About</a> <a href="/contact">Contact</a> <a href="/book">Book</a>
  <a href="/wp-admin/">Admin</a> <a href="https://othersite.com/x">Partner</a></header>
<main>
  <p>Call us on <a href="tel:+917325883395">+91 73258 83395</a> or 0674 2345678.</p>
  <p>Email <a href="mailto:care@sunrisedental.in">care@sunrisedental.in</a>, or reception@sunrisedental.in.</p>
  <a href="https://wa.me/917325883395">WhatsApp</a>
  <a href="https://www.linkedin.com/company/sunrise-dental">LinkedIn</a>
  <a href="https://g.page/sunrise-dental">Directions</a>
  <address>Plot 12, MG Road, Bhubaneswar, Odisha 751024</address>
  <p>GSTIN: 21ABCDE1234F1Z5 · UDYAM-OD-19-0169974 · CIN: U85110OR2009PTC011234</p>
</main>
<footer>© 2018 Sunrise Healthcare LLP. All rights reserved. Website by PixelForge Studio.</footer>
</body></html>`;

test("extractIdentity pulls business identity, contact, profiles and registrations from one page", () => {
  const id = extractIdentity(PAGE, HOME);
  assert.deepEqual(id.names, ["Sunrise Dental Clinic"]); // from JSON-LD; og:site_name is kept separately

  assert.deepEqual(id.legal_names, ["Sunrise Healthcare LLP"]);
  assert.deepEqual(id.founders, ["Dr. Asha Rao"]);
  assert.equal(id.founded, "2009");
  assert.equal(id.price_range, "₹₹");
  assert.deepEqual(id.rating, { value: "4.8", count: "212" });
  assert.ok(id.geo && Math.abs(id.geo.lat - 20.2961) < 1e-6);
  assert.ok(id.hours.some(h => /Mon.*09:00.*18:00/.test(h)));
  assert.equal(id.generator, "WordPress 6.4.2");
  assert.equal(id.site_name, "Sunrise Dental");
});

test("extractIdentity: phones dedupe by last 10 digits, structured-data ones are flagged, landline kept", () => {
  const id = extractIdentity(PAGE, HOME);
  const keys = id.phones.map(p => p.key);
  assert.ok(keys.includes("7325883395"), "mobile present once");
  assert.equal(keys.filter(k => k === "7325883395").length, 1, "tel:, text and schema spellings collapse to one");
  assert.ok(id.phones.find(p => p.key === "7325883395").schema, "the number in JSON-LD is marked as structured");
  assert.ok(keys.includes("6742345678"), "the landline with STD code is found");
});

test("extractIdentity: emails validated, placeholders dropped, address and WhatsApp found", () => {
  const id = extractIdentity(PAGE, HOME);
  const emails = id.emails.map(e => e.value);
  assert.ok(emails.includes("care@sunrisedental.in") && emails.includes("reception@sunrisedental.in"));
  assert.ok(id.emails.find(e => e.value === "care@sunrisedental.in").schema);
  assert.deepEqual(id.whatsapp, ["917325883395"]);
  assert.ok(id.addresses.some(a => /MG Road.*751024/.test(a.value)));
});

test("extractIdentity: only real profile links, share/intent URLs and off-site links dropped", () => {
  const id = extractIdentity(PAGE, HOME);
  const nets = id.profiles.map(p => p.network).sort();
  assert.deepEqual(nets, ["Facebook", "Instagram", "LinkedIn"]);
  assert.ok(!id.profiles.some(p => /sharer/.test(p.url)), "the Facebook share link is not a profile");
  assert.ok(id.maps.some(m => /g\.page/.test(m)), "the g.page link is recognised as a map");
});

test("extractIdentity: Indian registration numbers decode to what they reveal", () => {
  const id = extractIdentity(PAGE, HOME);
  const gst = id.registrations.find(r => r.label === "GSTIN");
  assert.ok(gst && /Odisha/.test(gst.detail), "GST state code 21 → Odisha");
  const cin = id.registrations.find(r => r.label === "CIN");
  assert.ok(cin && /2009/.test(cin.detail) && /Odisha/.test(cin.detail) && /Private/.test(cin.detail));
  assert.ok(id.registrations.some(r => r.label === "Udyam"));
});

test("extractIdentity: a stale footer copyright and the web-designer credit are read", () => {
  const id = extractIdentity(PAGE, HOME);
  assert.equal(id.copyright.year, 2018);
  assert.match(id.copyright.holder, /Sunrise Healthcare/);
  assert.equal(id.credit, "PixelForge Studio");
});

test("the word 'copyright' in a sentence is not mistaken for a notice", () => {
  const id = extractIdentity(`<html><body><p>See our copyright policy for details.</p></body></html>`, HOME);
  assert.equal(id.copyright, null);
});

test("links inside <script> template strings are not treated as the page's links", () => {
  const html = `<html><body><a href="/contact">Contact</a>
    <script>const t='<a href="https://facebook.com/ghost">x</a>'</script></body></html>`;
  const id = extractIdentity(html, HOME);
  assert.ok(!id.profiles.some(p => /ghost/.test(p.url)), "a link in a JS string is ignored");
});

test("pickPages prioritises contact/about/legal, respects robots, skips login & cart, same-site only", () => {
  const html = `<a href="/contact">Contact</a><a href="/about-us">About</a><a href="/terms">Terms</a>
    <a href="/blog/a-post">Post</a><a href="/cart">Cart</a><a href="/my-account">Account</a>
    <a href="/private/x">Secret</a><a href="https://elsewhere.com/about">Other</a><a href="/book?id=1">Book</a>`;
  const robots = parseRobots("User-agent: *\nDisallow: /private");
  const pages = pickPages(html, HOME, "sunrisedental.in", robots, 6);
  const paths = pages.map(u => new URL(u).pathname);
  assert.ok(paths.includes("/contact") && paths.includes("/about-us") && paths.includes("/terms"));
  assert.ok(!paths.some(p => /elsewhere\.com|\/cart|\/my-account|\/private/.test(p)), "off-site, cart, account and robots-blocked pages excluded");
  assert.ok(paths.indexOf("/contact") < paths.indexOf("/blog/a-post"), "contact ranks above a blog post");
});

test("pickPages guesses /contact and /about when the homepage links to neither", () => {
  const pages = pickPages(`<a href="/services">Services</a>`, HOME, "sunrisedental.in", null, MAX_PAGES);
  const paths = pages.map(u => new URL(u).pathname);
  assert.ok(paths.includes("/contact") && paths.includes("/about"));
});

test("phoneKey normalises country code and trunk zero to the last ten digits", () => {
  assert.equal(phoneKey("+91 73258 83395"), "7325883395");
  assert.equal(phoneKey("073258-83395"), "7325883395");
  assert.equal(phoneKey("1234"), null);
});

// ─── domain owner (RDAP) ────────────────────────────────────────────────────
const rdapWith = ent => ({ entities: [{ roles: ["registrar"], vcardArray: ["vcard", [["fn", {}, "text", "GoDaddy"]]] }, ent] });
const registrant = card => ({ roles: ["registrant"], vcardArray: ["vcard", card] });

test("registrantFromRdap shows an organisation and place but never a person", () => {
  const r = registrantFromRdap(rdapWith(registrant([
    ["fn", {}, "text", "Jane Doe"], ["org", {}, "text", "Acme Retail Pvt Ltd"],
    ["adr", {}, "text", ["", "", "", "", "Maharashtra", "", "IN"]],
  ])));
  assert.equal(r.status, "shown");
  assert.equal(r.org, "Acme Retail Pvt Ltd");
  assert.equal(r.region, "Maharashtra");
  assert.equal(r.country, "IN");
});

test("registrantFromRdap: a redacted/privacy registrant is reported as hidden, place-only as partial", () => {
  const redacted = registrantFromRdap(rdapWith(registrant([["fn", {}, "text", "REDACTED FOR PRIVACY"], ["org", {}, "text", "Redacted for privacy"]])));
  assert.equal(redacted.status, "hidden");
  const proxy = registrantFromRdap(rdapWith(registrant([["org", {}, "text", "Domains By Proxy, LLC"]])));
  assert.equal(proxy.status, "hidden");
  assert.ok(/Proxy/.test(proxy.privacy));
  const place = registrantFromRdap(rdapWith(registrant([["adr", { cc: "GB" }, "text", ["", "", "", "", "", "", ""]]])));
  assert.equal(place.status, "partial");
  assert.equal(place.country, "GB");
});

test("registrantFromRdap: no registrant entity at all returns null (thin registry)", () => {
  assert.equal(registrantFromRdap({ entities: [{ roles: ["registrar"], vcardArray: ["vcard", []] }] }), null);
});

// ─── hosting network (Team Cymru over DNS) ──────────────────────────────────
test("hostingNetwork maps a server IP to its ASN, network name and country", async () => {
  const zone = {
    "sunrisedental.in A": [{ data: "93.184.216.34" }],
    "34.216.184.93.origin.asn.cymru.com TXT": [{ data: '"15133 | 93.184.216.0/24 | US | arin | 2007-03-19"' }],
    "AS15133.asn.cymru.com TXT": [{ data: '"15133 | US | arin | 2007-03-19 | EDGECAST, US"' }],
  };
  const dns = async (name, type) => ({ ok: true, answers: zone[`${name} ${type}`] || [] });
  const net = await hostingNetwork("sunrisedental.in", dns);
  assert.equal(net.ip, "93.184.216.34");
  assert.equal(net.asn, 15133);
  assert.equal(net.name, "EDGECAST");
  assert.equal(net.country, "US");
});

test("hostingNetwork returns null when the host has no A record", async () => {
  assert.equal(await hostingNetwork("ghost.invalid", async () => ({ ok: true, answers: [] })), null);
});

// ─── DNS records ─────────────────────────────────────────────────────────────
test("dnsRecords reads the public records; dnsSummary names verified services, IPv6, CAA and aliases", async () => {
  const zone = {
    "www.sunrisedental.in CNAME": [{ data: "cname.vercel-dns.com." }, { data: "second.hop.example." }],
    "sunrisedental.in A": [{ data: "76.76.21.21" }],
    "sunrisedental.in NS": [{ data: "ns41.domaincontrol.com." }],
    "sunrisedental.in MX": [{ data: "1 aspmx.l.google.com." }],
    "sunrisedental.in CAA": [{ data: '0 issue "letsencrypt.org"' }, { data: '0 issuewild "pki.goog"' }, { data: '0 iodef "mailto:x@y.z"' }],
    "sunrisedental.in TXT": [{ data: '"google-site-verification=abc"' }, { data: '"facebook-domain-verification=xyz"' }, { data: '"MS=ms12345678"' },
      { data: '"canva-site-verification=q"' }, { data: '"v=spf1 include:_spf.google.com ~all"' }],
  };
  const asked = [];
  const dns = async (name, type) => { asked.push(type); return { ok: true, answers: zone[`${name} ${type}`] || [] }; };
  const d = await dnsRecords("www.sunrisedental.in", dns);
  assert.equal(d.org, "sunrisedental.in");
  assert.ok(!asked.includes("SOA"), "SOA (whose contact can be a person's mailbox) is never asked for");
  assert.equal(d.records.filter(r => r.type === "CNAME").length, 1, "only the first hop of a CNAME chain");
  assert.ok(d.records.some(r => r.type === "MX" && r.value === "1 aspmx.l.google.com"));
  const s = dnsSummary(d);
  assert.deepEqual(s.services, ["Google", "Meta (Facebook) Business", "Microsoft 365", "canva"]);
  assert.equal(s.ipv6, false);
  assert.deepEqual(s.caa, ["letsencrypt.org", "pki.goog"]);
  assert.deepEqual(s.aliases, [{ name: "www.sunrisedental.in", target: "cname.vercel-dns.com" }]);
});

test("dnsRecords: IPv6 unknown when AAAA wasn't answered; null when DNS doesn't answer at all or the host is an IP", async () => {
  const flaky = async (name, type) => (type === "AAAA" ? { ok: false, answers: [] } : { ok: true, answers: [] });
  assert.equal(dnsSummary(await dnsRecords("x.in", flaky)).ipv6, null);
  assert.equal(await dnsRecords("x.in", async () => ({ ok: false, answers: [] })), null);
  assert.equal(await dnsRecords("x.in", async () => { throw new Error("boom"); }), null);
  assert.equal(await dnsRecords("93.184.216.34", flaky), null);
});

// ─── Internet Archive ────────────────────────────────────────────────────────
test("parseArchive: first copy, the years with copies, and the oldest good copy (skipping redirects)", () => {
  const raw = JSON.stringify([["timestamp", "original", "statuscode"], ["20040407014924", "http://sunrisedental.in:80/", "301"],
    ["20050101000000", "http://www.sunrisedental.in:80/", "200"], ["20210312045718", "https://sunrisedental.in/", "200"]]);
  const a = parseArchive(raw, "sunrisedental.in");
  assert.equal(a.status, "ok");
  assert.equal(a.first, "2004-04-07T01:49:24Z");
  assert.deepEqual(a.years, [2004, 2005, 2021]);
  assert.equal(a.oldest.url, "https://web.archive.org/web/20050101000000/http://www.sunrisedental.in:80/");
  assert.equal(a.calendar, "https://web.archive.org/web/*/sunrisedental.in");
  assert.equal(parseArchive('[["timestamp","original","statuscode"]]', "x.in").status, "none");
  assert.equal(parseArchive("<html>error</html>", "x.in"), null);
  // A captured address that isn't a plain http(s) URL never becomes a link.
  assert.equal(parseArchive(JSON.stringify([[], ["20200101000000", "javascript:alert(1)", "200"]]), "x.in").oldest, null);
});

// ─── certificate-transparency log ────────────────────────────────────────────
test("parseCtLog keeps only the domain's own hostnames from shared certificates, dates them and spots test-like names", () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  const raw = JSON.stringify([
    { name_value: "careers.sunrisedental.in\ncareers.kiaindia.net\ncareers.example.com", not_before: "2025-06-01T00:00:00", not_after: "2027-06-01T00:00:00" },
    { name_value: "*.sunrisedental.in\nsunrisedental.in", not_before: "2024-05-01T00:00:00", not_after: "2026-08-01T00:00:00" },
    { name_value: "www.sunrisedental.in\nstaging.sunrisedental.in", not_before: "2019-02-01T00:00:00", not_after: "2019-05-01T00:00:00" },
    { name_value: "staging.sunrisedental.in", not_before: "2020-02-01T00:00:00", not_after: "2020-05-01T00:00:00" },
    { name_value: "evil.sunrisedental.in.attacker.com\n<b>x</b>.sunrisedental.in", not_before: "2020-06-01T00:00:00", not_after: "2030-06-01T00:00:00" },
  ]);
  const c = parseCtLog(raw, "sunrisedental.in", now);
  assert.deepEqual(c.names.map(n => n.name), ["careers.sunrisedental.in", "staging.sunrisedental.in"], "other companies' names, apex, www and junk dropped");
  assert.equal(c.names[0].current, true);
  assert.deepEqual([c.names[1].since, c.names[1].until, c.names[1].current], [2019, 2020, false]);
  assert.equal(c.wildcard, true);
  assert.equal(c.test_like, 1);
  assert.equal(c.truncated, false);
});

test("parseCtLog reads the whole entries of an answer cut short, and rejects an error page", () => {
  const entry = n => ({ name_value: n, not_before: "2024-03-01T00:00:00", not_after: "2099-03-01T00:00:00" });
  const full = JSON.stringify([entry("a.x.in"), entry("b.x.in")]);
  const c = parseCtLog(full.slice(0, full.length - 20), "x.in");
  assert.equal(c.truncated, true);
  assert.deepEqual(c.names.map(n => n.name), ["a.x.in"]);
  assert.equal(parseCtLog("<html>502 Bad Gateway</html>", "x.in"), null);
  assert.deepEqual(parseCtLog("[]", "x.in").names, []);
});

// ─── the merged panel ────────────────────────────────────────────────────────
function fakeData(overrides = {}) {
  const home = extractIdentity(PAGE, HOME);
  const contact = extractIdentity(`<html><body><address>Plot 12, MG Road, Bhubaneswar 751024</address>
    <p>New line: +91 90000 11111</p></body></html>`, "https://sunrisedental.in/contact");
  return {
    host: "sunrisedental.in", org: "sunrisedental.in",
    home: { final_url: HOME, status: 200, headers: { server: "nginx/1.18.0", "cf-ray": "abc" }, page: { platform: "WordPress", analytics: ["Google Analytics / Tag Manager"], third_party_hosts: ["cdn.example.com"] } },
    sitemap: { found: true, urls: new Array(23) },
    rdap: { domain: "sunrisedental.in", registrar: "GoDaddy", created: "2009-05-01", expires: "2027-05-01", age_years: 17, days_left: 500,
      status: ["client transfer prohibited"], nameservers: ["ns41.domaincontrol.com", "ns42.domaincontrol.com"],
      registrant: { status: "shown", org: "PixelForge Studio", region: "Odisha", country: "IN", privacy: null } },
    tls: { issuer: "Let's Encrypt", subject: "sunrisedental.in", subject_org: null, subject_place: null, valid_to: "2026-12-30", days_left: 40, san: ["sunrisedental.in", "www.sunrisedental.in", "mail.sunrisedental.in"] },
    email: { provider: { name: "Google Workspace" }, senders: ["Zoho Mail"], mx: { records: [{ host: "aspmx.l.google.com" }] } },
    footprint: { home, pages: [{ url: "https://sunrisedental.in/contact", status: 200, identity: contact }], owner: { status: "shown", org: "PixelForge Studio", region: "Odisha", country: "IN", privacy: null }, network: { ip: "93.184.216.34", name: "EDGECAST", country: "US" } },
    ...overrides,
  };
}

test("footprintSummary merges pages, dedupes contact details and records where each was seen", () => {
  const s = footprintSummary(fakeData());
  assert.ok(s.business.phones.some(p => phoneKey(p.display) === "7325883395"));
  assert.ok(s.business.phones.some(p => phoneKey(p.display) === "9000011111"), "a number only on the contact page is included");
  assert.equal(s.business.addresses.length, 1, "the same address in two spellings collapses by PIN code");
  assert.equal(s.hosting.network, "EDGECAST");
  assert.deepEqual(s.certificate.other_names, ["mail.sunrisedental.in"], "only extra subdomains, not host/www");
  assert.equal(s.domain.transfer_lock, true);
  assert.deepEqual(s.pages_read.map(p => p.path), ["/", "/contact"]);
  assert.equal(s.pages_in_sitemap, 23);
});

test("footprintSummary flags a stale copyright, exposed versions, and a domain owned by the web designer", () => {
  const s = footprintSummary(fakeData());
  const text = s.flags.map(f => f.text).join(" | ");
  assert.match(text, /© 2018/, "stale copyright year flagged");
  assert.match(text, /1\.18\.0/, "exposed nginx version flagged");
  assert.match(text, /PixelForge/, "domain registered to the web designer, not the business, is flagged");
});

test("footprintSummary: archive copies older than the registration hint at a previous owner; DNS summary passed through", () => {
  const d = fakeData();
  d.footprint.archive = { status: "ok", calendar: "https://web.archive.org/web/*/sunrisedental.in", first: "2004-04-07T01:49:24Z", years: [2004, 2021], oldest: null };
  d.footprint.dns = { org: "sunrisedental.in", checked: ["A", "AAAA"], records: [{ name: "sunrisedental.in", type: "TXT", value: "google-site-verification=abc" }] };
  const s = footprintSummary(d);
  assert.match(s.flags.map(f => f.text).join(" | "), /from 2004, before the domain's current registration in 2009/);
  assert.deepEqual(s.dns.services, ["Google"]);
  assert.equal(s.dns.ipv6, false);
  assert.equal(s.archive.years.length, 2);
  // The oldest copy was a different site: its title is quoted.
  d.footprint.archive.oldest = { date: "2004-04-07T01:49:24Z", url: "https://web.archive.org/web/20040407014924/http://sunrisedental.in/", title: "Cheap Loans Online" };
  assert.match(footprintSummary(d).flags.map(f => f.text).join(" | "), /oldest is titled “Cheap Loans Online”/);
  // The oldest copy carries this business's name: the domain lapsed and came back, it wasn't someone else's. No flag.
  d.footprint.archive.oldest.title = "Sunrise Dental Clinic - Home";
  assert.doesNotMatch(footprintSummary(d).flags.map(f => f.text).join(" | "), /Internet Archive/);
  d.footprint.archive.oldest = null;
  d.footprint.archive.first = "2012-01-01T00:00:00Z"; // registered (2009) before the first copy: nothing to say
  assert.doesNotMatch(footprintSummary(d).flags.map(f => f.text).join(" | "), /Internet Archive/);
});

test("footprintSummary returns null when the footprint wasn't gathered", () => {
  assert.equal(footprintSummary({ host: "x.in" }), null);
  assert.equal(footprintSummary(null), null);
});

test("footprintSummary never exposes a person: a privacy-hidden owner shows no name", () => {
  const d = fakeData();
  d.footprint.owner = { status: "hidden", org: null, region: null, country: null, privacy: "Domains By Proxy, LLC" };
  d.rdap.registrant = d.footprint.owner;
  const s = footprintSummary(d);
  assert.equal(s.domain.owner.status, "hidden");
  assert.equal(s.domain.owner.org, null);
});
