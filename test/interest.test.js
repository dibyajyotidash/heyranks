// Free-scan interest tracking and the AI recommendation check (no network: rows are inserted directly).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";

mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-interest-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "interest.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const { namesBusiness, CHECK_VERSION } = await import("../lib/ai.js");
const { visitorAnalytics } = await import("../lib/analytics.js");

const env = { ...process.env, DB: d1(process.env), ANTHROPIC_API_KEY: "" };
const HOST = "heyranks.test";
async function call(method, route, body) {
  const req = new Request(`https://${HOST}/api/${route}`, { method, headers: { host: HOST, "content-type": "application/json" }, body: JSON.stringify(body) });
  const res = await handleApi(req, env, { waitUntil: p => p.catch(() => {}) }, route);
  return { status: res.status, data: await res.json() };
}

test("namesBusiness matches by website or by name, not by a generic word", () => {
  const me = { brand: "Sunrise Dental Clinic", host: "www.sunrisedental.in" };
  assert.equal(namesBusiness({ name: "Something else", website: "https://sunrisedental.in/" }, me), true);
  assert.equal(namesBusiness({ name: "Sunrise Dental Clinic, Patia", website: "" }, me), true);
  assert.equal(namesBusiness({ name: "Smile Dental", website: "smiledental.com" }, me), false);
  assert.equal(namesBusiness({ name: "The Co", website: "" }, { brand: "The Co", host: "x.com" }), false);
});

test("AI check needs a known scan, reuses a cached answer, and is off without a key", async () => {
  // Any API call creates the schema.
  assert.equal((await call("POST", "scan/ai", { scan_id: "nope" })).status, 404);
  const db = env.DB, now = new Date().toISOString();
  await db.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, created_at) VALUES ('s1', 'cafe.example', 61, 7, '{}', ?)").bind(now).run();
  assert.equal((await call("POST", "scan/ai", { scan_id: "s1" })).status, 503); // no ANTHROPIC_API_KEY
  const cached = { status: "ok", version: CHECK_VERSION, country: "India", question: "Best cafe in Pune?", recommendations: [{ name: "Cafe Example", website: "cafe.example", is_you: true }], mentioned: true };
  await db.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, ai, ai_mentioned, created_at) VALUES ('s0', 'cafe.example', 60, 7, '{}', ?, 1, ?)")
    .bind(JSON.stringify(cached), now).run();
  const r = await call("POST", "scan/ai", { scan_id: "s1" });
  assert.equal(r.status, 200);
  assert.equal(r.data.mentioned, true);
  const row = await db.prepare("SELECT ai_mentioned FROM free_scans WHERE id = 's1'").first();
  assert.equal(row.ai_mentioned, 1);
});

test("visitor analytics counts free scans in the funnel and lists scanned sites", async () => {
  const a = await visitorAnalytics(env.DB, 7);
  assert.equal(a.funnel.free_scans, 2);
  assert.equal(a.funnel.scanned_sites, 1);
  assert.equal(a.funnel.ai_checks, 2);
  assert.equal(a.free_scans[0].hostname, "cafe.example");
  assert.equal(a.free_scans[0].times, 2);
});

test("survey answers: only known options are stored, comments are optional, admin counts them", async () => {
  assert.equal((await call("POST", "feedback", { source: "objection", answer: "free money" })).status, 400);
  assert.equal((await call("POST", "feedback", { source: "nope", answer: "too_expensive" })).status, 400);
  assert.equal((await call("POST", "feedback", { source: "objection", answer: "too_expensive" })).status, 200);
  assert.equal((await call("POST", "feedback", { source: "objection", answer: "want_done_for_you", comment: "I have no time", page: "/" })).status, 200);
  const a = await visitorAnalytics(env.DB, 7);
  assert.deepEqual(a.objections.counts.map(r => r.label).sort(), ["too_expensive", "want_done_for_you"]);
  assert.equal(a.objections.comments.length, 1);
  assert.equal(a.objections.comments[0].comment, "I have no time");
});

test("platform detection recognises common website builders", async () => {
  const { detectPlatform } = await import("../lib/crawler.js");
  assert.equal(detectPlatform('<link href="/wp-content/themes/x/style.css">'), "WordPress");
  assert.equal(detectPlatform('<script src="https://cdn.shopify.com/s/x.js"></script>'), "Shopify");
  assert.equal(detectPlatform("<html></html>", { "X-Wix-Request-Id": "1" }), "Wix");
  assert.equal(detectPlatform('<script src="/_next/static/chunks/a.js"></script>'), "Next.js");
  assert.equal(detectPlatform("<html><body>hand made</body></html>"), null);
  // A third-party logo hosted on someone else's WordPress site must not make this site look like WordPress.
  assert.equal(detectPlatform('<img src="https://partner.com/wp-content/uploads/logo.png">', {}, "mysite.com"), null);
  // ...but the site's own same-host WordPress assets still count.
  assert.equal(detectPlatform('<img src="https://mysite.com/wp-content/uploads/logo.png">', {}, "mysite.com"), "WordPress");
  assert.equal(detectPlatform('<meta name="generator" content="WordPress 6.4">', {}, "mysite.com"), "WordPress");
});

test("free AI check asks the question several times and counts how often the business is named", async () => {
  const { aiRecommendationCheck } = await import("../lib/ai.js");
  const replies = [
    { business_name: "Sunrise Dental", business_type: "dental clinic", city: "Bhubaneswar", country: "India", customer_question: "Best dental clinics in Bhubaneswar?" },
    { recommendations: [{ name: "Smile Dental", website: "smiledental.com" }, { name: "Sunrise Dental", website: "sunrisedental.in" }] },
    { recommendations: [{ name: "Smile Dental", website: "https://www.smiledental.com/" }] },
    { recommendations: [{ name: "Care Dental", website: "" }, { name: "Smile Dental", website: "" }] },
  ];
  const realFetch = globalThis.fetch;
  let i = 0;
  globalThis.fetch = async () => new Response(JSON.stringify({
    model: "claude-test", stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 },
    content: [{ type: "text", text: JSON.stringify(replies[i++]) }],
  }), { status: 200, headers: { "content-type": "application/json" } });
  try {
    const r = await aiRecommendationCheck({ ANTHROPIC_API_KEY: "k", FREE_AI_SAMPLES: "3" }, { host: "sunrisedental.in", title: "Sunrise Dental" });
    assert.equal(r.status, "ok");
    assert.equal(r.samples, 3);
    assert.equal(r.mentioned_in, 1);
    assert.equal(r.mentioned, true);
    assert.equal(r.grounded, false);
    assert.equal(r.answers.length, 3);
    // Smile Dental is named in all 3 answers (matched by website, then by name) and listed first.
    assert.equal(r.recommendations[0].name, "Smile Dental");
    assert.equal(r.recommendations[0].count, 3);
    assert.equal(r.recommendations.find(x => x.is_you).count, 1);
  } finally { globalThis.fetch = realFetch; }
});

test("free AI check: other assistants are charged to the check's budget, skipped when it can't cover them, and a failure isn't fatal", async () => {
  const { aiRecommendationCheck, Budget } = await import("../lib/ai.js");
  const claude = [
    { business_name: "Sunrise Dental", business_type: "dental clinic", city: "Bhubaneswar", country: "India", customer_question: "Best dental clinics in Bhubaneswar?" },
    { recommendations: [{ name: "Smile Dental", website: "smiledental.com" }] },
  ];
  const realFetch = globalThis.fetch;
  let i = 0;
  globalThis.fetch = async () => new Response(JSON.stringify({
    model: "claude-test", stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 },
    content: [{ type: "text", text: JSON.stringify(claude[Math.min(i++, 1)]) }],
  }), { status: 200, headers: { "content-type": "application/json" } });
  const asked = [];
  const prov = (id, ask) => ({ id, label: id, grounded: id === "perplexity", configured: () => true, ask: async (env, q) => { asked.push(id); return ask(q); } });
  const extras = [
    prov("openai", () => ({ text: "1. Sunrise Dental (sunrisedental.in) 2. Smile Dental", model: "gpt-test" })),
    prov("perplexity", () => { throw new Error("HTTP 500"); }),
  ];
  try {
    const events = [];
    const r = await aiRecommendationCheck({ ANTHROPIC_API_KEY: "k", FREE_AI_SAMPLES: "1" }, { host: "sunrisedental.in", title: "Sunrise Dental" }, new Budget(1, e => events.push(e)), extras);
    assert.equal(r.status, "ok");
    assert.deepEqual(r.providers.map(p => [p.id, p.mentioned, !!p.error]), [["anthropic", false, false], ["openai", true, false], ["perplexity", false, true]]);
    assert.deepEqual(events.filter(e => e.estimated).map(e => e.provider).sort(), ["openai", "perplexity"], "each call made is recorded");

    i = 0; asked.length = 0;
    const tight = new Budget(1); // room for Claude's calls, none for the other assistants' flat $0.01 estimate
    const allows = tight.allows.bind(tight);
    tight.allows = usd => usd !== 0.01 && allows(usd);
    const r2 = await aiRecommendationCheck({ ANTHROPIC_API_KEY: "k", FREE_AI_SAMPLES: "1" }, { host: "sunrisedental.in", title: "Sunrise Dental" }, tight, extras);
    assert.equal(r2.status, "ok", "Claude still answers");
    assert.deepEqual(asked, [], "the other assistants aren't called");
    assert.deepEqual(r2.providers.map(p => p.id), ["anthropic"]);
  } finally { globalThis.fetch = realFetch; }
});

test("country hint comes from country-code domains only", async () => {
  const { countryFromHost } = await import("../lib/ai.js");
  assert.equal(countryFromHost("rlsassociates.in"), "India");
  assert.equal(countryFromHost("shop.example.co.in"), "India");
  assert.equal(countryFromHost("example.co.uk"), "United Kingdom");
  assert.equal(countryFromHost("bookmyshow.com"), null);
});

test("the certificate-log lookup only runs for a free scan from the last hour", async () => {
  assert.equal((await call("POST", "scan/certs", { scan_id: "nope" })).status, 404);
  assert.equal((await call("POST", "scan/certs", {})).status, 404);
  await env.DB.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, created_at) VALUES ('old', 'cafe.example', 60, 7, '{}', ?)")
    .bind(new Date(Date.now() - 2 * 3600e3).toISOString()).run();
  assert.equal((await call("POST", "scan/certs", { scan_id: "old" })).status, 404);
});

test("a homepage that refuses us (403) is reported straight away, without waiting for the other checks", async () => {
  const { collectSite } = await import("../lib/scan.js");
  const realFetch = globalThis.fetch;
  const started = Date.now();
  globalThis.fetch = async (url) => {
    if (String(url).includes("pagespeedonline") || String(url).includes("rdap")) await new Promise(r => setTimeout(r, 5000));
    return new Response("Forbidden", { status: 403, headers: { "content-type": "text/html" } });
  };
  try {
    const r = await collectSite("93.184.215.14", {}, { tls: async () => null }); // a public IP: no DNS lookup needed
    assert.equal(r?.unreachable, true);
    assert.match(r.message, /HTTP 403/);
    assert.ok(Date.now() - started < 4000, "should not wait for the speed test");
  } finally { globalThis.fetch = realFetch; }
});
