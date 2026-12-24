// The checks added in score version 5: basics Google and Microsoft document themselves. Pure, apart from a fake Google.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runChecks, scoreChecks, diffFindings } from "../lib/analysis.js";
import { CHECKS, presentFinding } from "../lib/catalog.js";
import { extractPage } from "../lib/crawler.js";
import { parsePageSpeed } from "../lib/providers.js";
import { inspectUrls } from "../lib/gsc.js";

const URL0 = "https://example.com/";
const words = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ");
const doc = (body = "", head = "") => `<html lang="en"><head><title>Plumber in Pune</title>${head}</head><body><h1>Plumber</h1><p>${words}</p>${body}</body></html>`;
function check(html, { kind = "scan", headers = {}, page = {}, ...data } = {}) {
  const home = { url: URL0, final_url: URL0, status: 200, redirects: 0, headers, page: { ...extractPage(html, URL0), ...page }, isHome: true, depth: 0 };
  return Object.fromEntries(runChecks({ host: "example.com", org: "example.com", origin: "https://example.com", home, pages: [home], robots: null, sitemap: null, llms: null,
    httpRedirect: null, email: null, rdap: null, dnssec: null, tls: null, psi: null, ...data }, kind).map(c => [c.id, c]));
}
const status = (html, id, x) => check(html, x)[id]?.status;

test("every new check has the text a report needs, and isn't called a new problem the first time", () => {
  const ids = Object.keys(CHECKS).filter(id => CHECKS[id].since === 5);
  assert.deepEqual(ids.sort(), ["bing_copilot", "favicon", "google_index", "page_too_big", "script_links", "sitemap_dates", "slow_server"]);
  for (const id of ids) {
    const f = presentFinding({ check_id: id, category: CHECKS[id].category }, { host: "example.com", org: "example.com", origin: "https://example.com" });
    assert.ok(f.why && f.impact && f.steps.length && f.time && f.expertise && f.verify && f.refs.length && CHECKS[id].pass && CHECKS[id].weight > 0, id);
  }
  assert.deepEqual(diffFindings([{ fingerprint: "favicon", check_id: "favicon", title: "x", severity: "low" }], [], 4).new, []);
});

test("rules that keep the homepage out of Copilot are found, rules for other robots aren't", () => {
  const meta = (name, content) => doc("", `<meta name="${name}" content="${content}">`);
  assert.equal(status(doc(), "bing_copilot"), "pass");
  assert.equal(status(meta("robots", "index, noarchive"), "bing_copilot"), "fail");
  assert.equal(status(meta("bingbot", "nocache"), "bing_copilot"), "warn");
  assert.equal(check(meta("bingbot", "noindex")).bing_copilot.severity, "high");
  assert.equal(status(meta("googlebot", "noarchive"), "bing_copilot"), "pass");
  assert.equal(status(meta("robots", "noindex"), "bing_copilot"), "na", "already reported as hidden from everyone");
  const header = v => status(doc(), "bing_copilot", { headers: { "x-robots-tag": v } });
  assert.equal(header("noarchive"), "fail");
  assert.equal(header("googlebot: noarchive, nosnippet"), "pass");
  assert.equal(header("googlebot: nosnippet, bingbot: noarchive"), "fail");
  assert.equal(header("max-snippet:-1, noarchive"), "fail");
});

test("site icon: named in the code, at /favicon.ico, missing, or unknown", () => {
  assert.equal(status(doc("", '<link rel="shortcut icon" href="/i.png">'), "favicon"), "pass");
  assert.equal(status(doc("", '<link rel="apple-touch-icon" href="/i.png">'), "favicon"), "pass");
  assert.equal(status(doc(), "favicon", { favicon: { measured: true, found: true } }), "pass");
  assert.equal(status(doc(), "favicon", { favicon: { measured: true, found: false } }), "fail");
  assert.equal(status(doc("", '<link rel="icon" href="data:,">'), "favicon", { favicon: { measured: true, found: false } }), "fail");
  assert.equal(status(doc(), "favicon"), "na");
});

test("buttons that open a page only with JavaScript are reported, unless a real link goes there too", () => {
  const btn = `<button onclick="location.href='/services'">Services</button>`;
  const bad = check(doc(btn)).script_links;
  assert.equal(bad.status, "fail");
  assert.match(bad.items[0].actual, /\/services/);
  assert.equal(status(doc(`<a href="javascript:window.location='/team'">Team</a>`), "script_links"), "fail");
  for (const ok of [`${btn}<a href="/services">Services</a>`, `<button onclick="openMenu()">Menu</button>`, `<a href="#" onclick="toggle()">More</a>`,
    `<button onclick="window.open('https://wa.me/123')">WhatsApp</button>`, `<button onclick="location.href='/login'">Log in</button>`, `<button onclick="location.href='/'">Home</button>`]) assert.equal(status(doc(ok), "script_links"), "pass", ok);
});

test("a page over Google's 2 MB reading limit is reported", () => {
  assert.equal(status(doc(), "page_too_big", { page: { bytes: 2_200_000 } }), "fail");
  assert.equal(status(doc(), "page_too_big", { page: { bytes: 900_000 } }), "pass");
});

test("sitemap dates: missing or there", () => {
  const sm = lastmod => ({ sitemap: { measured: true, found: true, valid: true, files: ["s"], urls: [], lastmod } });
  assert.equal(status(doc(), "sitemap_dates", sm({ total: 10, dated: 0 })), "fail");
  assert.equal(status(doc(), "sitemap_dates", sm({ total: 10, dated: 9 })), "pass");
  assert.equal(status(doc(), "sitemap_dates"), undefined);
});

test("server speed uses real visitors first, then the lab test", () => {
  const psi = (field, lab) => ({ psi: { mobile: parsePageSpeed({ loadingExperience: field ? { metrics: { EXPERIMENTAL_TIME_TO_FIRST_BYTE: { percentile: field } } } : undefined,
    lighthouseResult: { categories: { performance: { score: 0.9 } }, audits: lab ? { "server-response-time": { numericValue: lab } } : {} } }, "mobile") } });
  assert.equal(status(doc(), "slow_server", psi(2400, 100)), "fail");
  assert.equal(status(doc(), "slow_server", psi(null, 1200)), "warn");
  assert.equal(status(doc(), "slow_server", psi(null, 200)), "pass");
  assert.equal(status(doc(), "slow_server", psi(null, null)), "na");
});

test("Google index: only with Search Console, and a homepage Google doesn't have is critical", () => {
  const page = (url, verdict, extra) => ({ url, verdict, state: verdict === "PASS" ? "Submitted and indexed" : "Crawled - currently not indexed", ...extra });
  const run = googleIndex => check(doc(), { kind: "audit", googleIndex, homeUrl: URL0 });
  assert.equal(run(undefined).google_index, undefined);
  assert.equal(run([]).google_index, undefined);
  assert.equal(run([page(URL0, "PASS"), page(`${URL0}a`, "PASS")]).google_index.status, "pass");
  const some = run([page(URL0, "PASS"), page(`${URL0}a`, "NEUTRAL")]).google_index;
  assert.equal(some.severity, "medium");
  assert.deepEqual(some.items.map(i => i.url), [`${URL0}a`]);
  const all = run([page(URL0, "NEUTRAL")]);
  assert.equal(all.google_index.severity, "critical");
  assert.ok(scoreChecks(Object.values(all)).overall <= 59);
  assert.equal(run([page(URL0, "NEUTRAL", { google_canonical: "https://www.example.com/" })]).google_index.status, "pass", "indexed under the www spelling");
  assert.equal(check(doc(), { googleIndex: [page(URL0, "NEUTRAL")] }).google_index, undefined, "not in the free check");
});

test("asking Google: answers are read, refusals are left out", async () => {
  const real = globalThis.fetch, asked = [];
  globalThis.fetch = async (u, init) => {
    if (String(u).includes("oauth2")) return Response.json({ access_token: "t" });
    const b = JSON.parse(init.body); asked.push(b);
    return b.inspectionUrl.endsWith("/no") ? Response.json({ error: { message: "forbidden" } }, { status: 403 })
      : Response.json({ inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed", lastCrawlTime: "2026-12-01T00:00:00Z" } } });
  };
  try {
    const rows = await inspectUrls({ GOOGLE_CLIENT_ID: "a", GOOGLE_CLIENT_SECRET: "b" }, "r", "sc-domain:example.com", [URL0, `${URL0}no`]);
    assert.deepEqual(rows.map(r => [r.url, r.verdict]), [[URL0, "PASS"]]);
    assert.equal(asked[0].siteUrl, "sc-domain:example.com");
  } finally { globalThis.fetch = real; }
});
