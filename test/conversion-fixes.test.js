// Fixes from the Dec 2026 user test of the free check: honest title/description findings, off-topic AI
// "competitors" dropped, and the fast /api/scan/start step. No outside network is needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runChecks } from "../lib/analysis.js";
import { CATEGORIES } from "../lib/catalog.js";
import { extractPage } from "../lib/crawler.js";
import { fitsQuestion, aiRecommendationCheck } from "../lib/ai.js";

mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-conversion-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "conversion.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const env = { ...process.env, DB: d1(process.env), ANTHROPIC_API_KEY: "" };
const HOST = "heyranks.test";
async function call(method, route, body, ip = "1.2.3.4") {
  const req = new Request(`https://${HOST}/api/${route}`, { method, headers: { host: HOST, "content-type": "application/json", "x-real-ip": ip }, body: JSON.stringify(body) });
  const res = await handleApi(req, env, { waitUntil: p => p.catch(() => {}) }, route);
  return { status: res.status, data: await res.json() };
}

const homeWith = head => {
  const url = "https://example.com/";
  const home = { url, final_url: url, status: 200, redirects: 0, chain: [{ url, status: 200 }], headers: {}, isHome: true, depth: 0,
    page: extractPage(`<html lang="en"><head>${head}</head><body><h1>Home</h1><p>${"word ".repeat(300)}</p></body></html>`, url) };
  return { host: "example.com", org: null, origin: "https://example.com", home, pages: [home],
    robots: { measured: true, found: true, parsed: { groups: [], sitemaps: [] } }, sitemap: { measured: true, found: true, valid: true, files: ["s"], urls: [] },
    llms: { measured: true, found: true }, httpRedirect: { measured: true, toHttps: true, final: url, chain: [] },
    email: null, rdap: null, dnssec: null, tls: null, psi: { mobile: null, error: "not run" } };
};
const titleCheck = head => runChecks(homeWith(head), "scan").find(c => c.id === "title");
const descCheck = head => runChecks(homeWith(head), "scan").find(c => c.id === "desc");

test("a 66-character title is fine; a long one is a low finding that says what's wrong; a missing one stays medium", () => {
  const t66 = "Website Design, SEO & Digital Marketing in Jaipur | Today Infotech";
  assert.equal(t66.length, 66);
  assert.equal(titleCheck(`<title>${t66}</title>`).status, "pass", "the title reported as 'badly sized' in the user test");
  const long = titleCheck(`<title>${"Long title words ".repeat(5)}</title>`);
  assert.equal(long.status, "fail");
  assert.equal(long.title, "Page title may be cut off in Google");
  assert.equal(long.severity, "low");
  const missing = titleCheck("");
  assert.equal(missing.title, "Page title missing");
  assert.equal(missing.severity, "medium");
});

test("a long meta description is low severity and titled as such", () => {
  const d = descCheck(`<title>Fine title here</title><meta name="description" content="${"x".repeat(201)}">`);
  assert.equal(d.title, "Meta description may be cut off in Google");
  assert.equal(d.severity, "low");
  assert.equal(descCheck(`<title>Fine title here</title>`).title, "Meta description missing");
});

test("the technical AI category isn't named as if it measured AI recommendations", () => {
  assert.equal(CATEGORIES.ai.label, "AI Technical Readiness");
});

test("fitsQuestion drops names the model marks off-topic or in another city, keeps unknowns and the business itself", () => {
  assert.equal(fitsQuestion({ name: "Digital Vidya", location: "Delhi", fits: true }, "Jaipur"), false);
  assert.equal(fitsQuestion({ name: "Ginni Systems", location: "Jaipur", fits: false }, "Jaipur"), false);
  assert.equal(fitsQuestion({ name: "Webtech", location: "Jaipur, Rajasthan", fits: true }, "Jaipur"), true);
  assert.equal(fitsQuestion({ name: "Old name", location: "Bangalore", fits: true }, "Bengaluru"), true, "city aliases");
  assert.equal(fitsQuestion({ name: "No details" }, "Jaipur"), true, "missing fields are kept");
  assert.equal(fitsQuestion({ name: "National app", location: "Mumbai", fits: true }, ""), true, "no city: no location filter");
  assert.equal(fitsQuestion({ name: "You", location: "Delhi", fits: false, is_you: true }, "Jaipur"), true);
  assert.equal(fitsQuestion({ name: "Local rival", location: "Bhubaneswar", fits: true }, "Bhubaneswar, Odisha"), true, "profile city with a state");
  assert.equal(fitsQuestion({ name: "Rival", location: "Bhubaneswar, Odisha", fits: true }, "Bhubaneswar"), true);
});

test("the AI check leaves out off-topic names before counting", async () => {
  const replies = [
    { business_name: "Today Infotech", business_type: "web agency", city: "Jaipur", country: "India", customer_question: "Best web agencies in Jaipur?" },
    { recommendations: [{ name: "Digital Vidya", website: "digitalvidya.com", location: "Delhi", fits: false }, { name: "Webtech Jaipur", website: "webtech.in", location: "Jaipur", fits: true }] },
  ];
  const realFetch = globalThis.fetch;
  let i = 0, sentModel = null, lastPrompt = "";
  globalThis.fetch = async (url, init) => {
    sentModel = JSON.parse(init.body).model;
    lastPrompt = JSON.stringify(JSON.parse(init.body).messages);
    return new Response(JSON.stringify({ model: "claude-test", stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 },
      content: [{ type: "text", text: JSON.stringify(replies[Math.min(i++, 1)]) }] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const r = await aiRecommendationCheck({ ANTHROPIC_API_KEY: "k", FREE_AI_SAMPLES: "1", FREE_AI_MODEL: "claude-sonnet-5-5" }, { host: "todayinfotech.com", title: "Today Infotech" });
    assert.deepEqual(r.recommendations.map(x => x.name), ["Webtech Jaipur"]);
    assert.equal(r.left_out, 1, "the off-topic name is counted, not silently lost");
    assert.match(lastPrompt, /looking for: web agency/, "the question says what kind of business counts");
    assert.doesNotMatch(lastPrompt, /software tools/, "software isn't excluded: for a software business, rivals are software");
    assert.ok(!("fits" in r.answers[0][0]) && !("location" in r.answers[0][0]), "internal fields aren't returned");
    assert.equal(sentModel, "claude-sonnet-5-5", "FREE_AI_MODEL is used for the free check");
  } finally { globalThis.fetch = realFetch; }
});

test("scan/start validates first, reports a site that doesn't exist in seconds, and shares the scan limit", async () => {
  assert.equal((await call("POST", "scan/start", { url: "not a website" })).status, 400);
  const r = await call("POST", "scan/start", { url: "no-such-site.invalid" }, "5.5.5.5");
  assert.equal(r.status, 422);
  assert.match(r.data.error, /doesn't resolve|couldn't open|didn't respond/);
  // 10 an hour per visitor, counted by start (and by /api/scan only when it wasn't started this way).
  for (let k = 0; k < 9; k++) await call("POST", "scan/start", { url: "no-such-site.invalid" }, "5.5.5.5");
  assert.equal((await call("POST", "scan/start", { url: "no-such-site.invalid" }, "5.5.5.5")).status, 429);
});

test("the homepage shows the AI verdict first and keeps 'AI' in the headline as text", () => {
  const html = readFileSync("index.html", "utf8");
  assert.match(html, /<h1>Be the business <span class="nowrap"><span class="ai-word">AI</);
  assert.ok(html.includes("/api/scan/start"));
  assert.ok(html.indexOf('class="ai-slot"') < html.indexOf('class="health-slot"'), "AI result slot comes before the health scan");
});

test("phones see the check button before the options, and the report leads to a next step", () => {
  assert.match(readFileSync("assets/theme.css", "utf8"), /#scan \.picks, #scan \.rivals \{ order: 1; \}/);
  const html = readFileSync("index.html", "utf8"), at = html.indexOf("hrEvent('report_download')"), next = html.slice(at, html.indexOf("getElementById('full-go')", at));
  for (const want of ["/signup?plan=180day", "/pricing#done-for-you", "wa.me/917325883395", "encodeURIComponent(host)"]) assert.ok(next.includes(want), want);
});
