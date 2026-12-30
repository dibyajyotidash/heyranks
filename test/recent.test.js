// The "Recently checked" strip on the home page: real checks, never whose they are.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { recentChecks } from "../lib/recent.js";

mkdirSync(".data", { recursive: true });
process.env.TURSO_DATABASE_URL = `file:${join(mkdtempSync(join(process.cwd(), ".data", "test-recent-")), "r.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const env = { ...process.env, DB: d1(process.env), ADMIN_EMAILS: "" };

const row = (hostname, business_type, city, brand = "Zyx Brand", score = 80) => ({ hostname, score, ai: JSON.stringify({ business_type, city, brand }) });
const fill = [1, 2, 3, 4, 5].map(i => row(`fill${i}.example`, "dental clinic", "Pune"));
const first = r => recentChecks([r, ...fill])[0].label;

test("a check is shown as a kind of business, a city and a score", () => {
  assert.deepEqual(recentChecks([row("acme.example", "freight and logistics company", "Mumbai", "Acme", 88), ...fill])[0], { label: "A logistics firm in Mumbai", score: 88 });
  assert.equal(first(row("acme.example", "logistics company", "")), "A logistics firm");
});

test("no name or website ever leaks, whatever the AI wrote", () => {
  const out = JSON.stringify(recentChecks([
    row("secretfirm.example", "Secretfirm logistics by Jane Doe", "secretfirm.example", "Secretfirm"),
    row("tuitionbangalore.example", "tuition centre", "Bangalore", "Tuition Point"),
    row("acme2.example", "dental clinic", "Smile House", "Smile House"),
    row("acme3.example", "dental clinic", "<b>Pune</b>"),
    row("acme4.example", "dental clinic", "call 98765 43210"), ...fill]));
  assert.doesNotMatch(out, /secret|jane|example|bangalore|smile|<|98765|zyx/i);
  for (const { label } of recentChecks(fill)) assert.equal(label, "A dental clinic in Pune");
});

test("big brands, universities, unknown kinds, repeats and unscored checks are left out", () => {
  const skipped = ["www.google.com", "instagram.com", "bookmyshow.com", "www.freelancer.com", "www.heygen.com", "www.deathclock.com", "www.kiit.ac.in", "x.vercel.app"].map(h => row(h, "software platform", "Delhi"));
  const out = recentChecks([...skipped, row("odd.example", "satirical art project", "London"), row("none.example", "dental clinic", "Delhi", "N", null),
    { hostname: "noai.example", score: 90, ai: null }, row("www.fill1.example", "dental clinic", "Pune", "Z", 71), ...fill]);
  assert.equal(out.length, 5);
  assert.deepEqual(out.map(x => x.score), [71, 80, 80, 80, 80], "one entry per website, the newest");
  assert.ok(!out.some(x => /Delhi|London/.test(x.label)));
  assert.equal(recentChecks([row("exl.example", "dental clinic", "Delhi"), ...fill]).length, 6, "only whole names are on the skip list");
});

test("hidden below 5, never more than 12", () => {
  assert.deepEqual(recentChecks(fill.slice(0, 4)), []);
  assert.equal(recentChecks(Array.from({ length: 30 }, (_, i) => row(`s${i}.example`, "hotel", "Goa"))).length, 12);
});

test("the page's request leaves out our own websites, our accounts' websites and old checks, and is cached", async () => {
  const get = async () => { const r = await handleApi(new Request("https://heyranks.test/api/recent", { headers: { host: "heyranks.test" } }), env, {}, "recent"); return { cache: r.headers.get("cache-control"), text: await r.text() }; };
  assert.deepEqual(JSON.parse((await get()).text), { checks: [] }); // also creates the schema
  const now = Date.now(), at = d => new Date(now - d * 864e5).toISOString();
  await env.DB.prepare("INSERT INTO users (id, email, role, status, plan, is_test, created_at, updated_at) VALUES ('t', 't@mail.example', 'user', 'active', 'free', 1, ?, ?)").bind(at(1), at(1)).run();
  await env.DB.prepare("INSERT INTO sites (id, user_id, hostname, status, created_at) VALUES ('s', 't', 'testers.example', 'active', ?)").bind(at(1)).run();
  const put = (r, days, i) => env.DB.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, ai, created_at) VALUES (?, ?, ?, 1, '{}', ?, ?)").bind(`f${i}`, r.hostname, r.score, r.ai, at(days)).run();
  const all = [...fill.map(r => [r, 1]), [row("www.checkmyplot.com", "real estate tool", "Cuttack"), 1], [row("testers.example", "hotel", "Goa"), 1], [row("old.example", "hotel", "Shimla"), 40]];
  for (const [i, [r, d]] of all.entries()) await put(r, d, i);
  const { text, cache } = await get();
  assert.equal(JSON.parse(text).checks.length, 5);
  assert.deepEqual(Object.keys(JSON.parse(text).checks[0]).sort(), ["label", "score"], "nothing else is sent to the browser");
  assert.doesNotMatch(text, /example|Goa|Cuttack|Shimla/);
  assert.match(cache, /s-maxage=3600/);
});
