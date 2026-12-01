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
const { namesBusiness } = await import("../lib/ai.js");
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
  const cached = { status: "ok", question: "Best cafe in Pune?", recommendations: [{ name: "Cafe Example", website: "cafe.example", is_you: true }], mentioned: true };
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
});
