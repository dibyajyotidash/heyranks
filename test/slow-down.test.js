// Sites that answer "slow down" (HTTP 429) or show a firewall's "are you human?" check: we wait as asked and try
// again, never hammer the site, explain clearly what to do, and a full audit slows down instead of failing.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";

mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-slowdown-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "s.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const { fetchPageRecord, retryAfterMs, botChallenge } = await import("../lib/crawler.js");
const { collectSite, unreachableMessage } = await import("../lib/scan.js");

// Only what these tests need: no AI or data-provider keys, so nothing paid is called.
const env = { TURSO_DATABASE_URL: process.env.TURSO_DATABASE_URL, DB: d1(process.env) };
const jobs = [];
const ctx = { waitUntil: p => jobs.push(p) };
const drain = async () => { while (jobs.length) await jobs.shift(); };

// ─── fake web ─────────────────────────────────────────────────────────────────
const SITE = "93.184.216.60", S = `https://${SITE}`;
const html = (title, body) => new Response(`<!doctype html><html lang="en"><head><title>${title}</title></head><body>${body}</body></html>`, { headers: { "content-type": "text/html" } });
let site = {}; // path -> handler(hitCount) returning a Response; reset per test
const hits = [];
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  if (u.hostname !== SITE) return new Response("unavailable", { status: 503 }); // PageSpeed, DNS-over-HTTPS, etc.
  hits.push(u.protocol === "http:" ? `http:${u.pathname}` : u.pathname);
  if (u.protocol === "http:") return new Response(null, { status: 301, headers: { location: `${S}${u.pathname}` } });
  const handler = site[u.pathname];
  return handler ? handler(hits.filter(h => h === u.pathname).length) : new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
};
const slow = (headers = {}) => new Response("slow down", { status: 429, headers: { "content-type": "text/html", ...headers } });

test("Retry-After is read in seconds or as a date", () => {
  assert.equal(retryAfterMs({ "retry-after": "5" }), 5000);
  assert.equal(retryAfterMs({ "retry-after": new Date(Date.UTC(2026, 0, 1, 0, 2)).toUTCString() }, Date.UTC(2026, 0, 1, 0, 0)), 120_000);
  assert.equal(retryAfterMs({}), null);
  assert.equal(retryAfterMs({ "retry-after": "soon" }), null);
});

test("a firewall's browser check is recognised", () => {
  assert.equal(botChallenge({ "x-vercel-mitigated": "challenge" }), "vercel");
  assert.equal(botChallenge({ "cf-mitigated": "challenge" }), "cloudflare");
  assert.equal(botChallenge({ server: "Vercel" }), null, "being hosted on Vercel alone isn't a challenge");
});

test("the messages say what happened and what to do", () => {
  const vercel = unreachableMessage("www.example.com", { status: 429, challenge: "vercel" });
  assert.match(vercel, /Vercel's firewall/);
  assert.match(vercel, /User Agent contains "HeyRanksBot", then Bypass/, "a narrow exception comes first");
  assert.doesNotMatch(vercel, /turn off/, "never tells an owner to switch their protection off");
  assert.match(vercel, /HeyRanksBot/);
  assert.match(vercel, /Trying again won't change that/);
  assert.match(unreachableMessage("www.example.com", { status: 403, challenge: "cloudflare" }), /Cloudflare.*WAF.*HeyRanksBot/s);
  const waited = unreachableMessage("www.example.com", { status: 429, waited_ms: 8000 });
  assert.match(waited, /still busy after we waited 8 seconds/);
  assert.match(waited, /10–15 minutes/);
  assert.match(unreachableMessage("www.example.com", { status: 429, retry_after_ms: 300_000 }), /come back in about 5 minutes/);
});

test("a page that says 'slow down' is asked again after the wait it gives", async () => {
  hits.length = 0;
  site = { "/p": n => (n === 1 ? slow({ "retry-after": "1" }) : html("OK", "<h1>Fine</h1>")) };
  const started = Date.now();
  const r = await fetchPageRecord(`${S}/p`, { slowDown: { tries: 1, maxWaitMs: 5000 } });
  assert.equal(r.status, 200);
  assert.equal(r.waited_ms, 1000);
  assert.ok(Date.now() - started >= 950, "it really waited");
  assert.deepEqual(hits, ["/p", "/p"]);
});

test("no second try for a firewall check, a wait longer than allowed, or by default", async () => {
  hits.length = 0;
  site = { "/c": () => slow({ "x-vercel-mitigated": "challenge" }) };
  const c = await fetchPageRecord(`${S}/c`, { slowDown: { tries: 2 } });
  assert.equal(c.challenge, "vercel");
  assert.deepEqual(hits, ["/c"]);

  hits.length = 0;
  site = { "/long": () => slow({ "retry-after": "600" }) };
  const long = await fetchPageRecord(`${S}/long`, { slowDown: { tries: 2, maxWaitMs: 5000 } });
  assert.equal(long.retry_after_ms, 600_000);
  assert.equal(long.waited_ms, 0);
  assert.deepEqual(hits, ["/long"]);

  hits.length = 0;
  site = { "/d": () => slow() };
  await fetchPageRecord(`${S}/d`);
  assert.deepEqual(hits, ["/d"], "the crawler paces itself, so a plain fetch doesn't wait");
});

test("the homepage is read first, and nothing else is asked for when the site turns us away", async () => {
  hits.length = 0;
  site = { "/": () => slow({ "x-vercel-mitigated": "challenge" }) };
  const blocked = await collectSite(SITE, env, { psi: false, tls: async () => null });
  assert.equal(blocked.unreachable, true);
  assert.match(blocked.message, /Vercel's firewall/);
  await new Promise(r => setTimeout(r, 600)); // anything wrongly started would have arrived by now
  assert.deepEqual(hits, ["/"], "no robots.txt, llms.txt or retries after a firewall check");

  hits.length = 0;
  site = { "/": n => (n === 1 ? slow({ "retry-after": "1" }) : html("Home", "<h1>Home</h1>")), "/robots.txt": () => new Response("User-agent: *\nAllow: /") };
  const ok = await collectSite(SITE, env, { psi: false, tls: async () => null });
  assert.ok(!ok.unreachable, ok.message);
  assert.deepEqual(hits.slice(0, 2), ["/", "/"], "the homepage (asked twice after the wait) comes before anything else");
  assert.ok(hits.includes("/robots.txt"));
});

// ─── a full audit through the API ────────────────────────────────────────────
async function call(method, route, { body, cookie } = {}) {
  const h = { host: "heyranks.test", "user-agent": "Mozilla/5.0" };
  if (body !== undefined) h["content-type"] = "application/json";
  if (cookie) h.cookie = cookie;
  const res = await handleApi(new Request(`https://heyranks.test/api/${route}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx, route.split("?")[0]);
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null, cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
}

let owner, siteId;
before(async () => {
  owner = (await call("POST", "auth/signup", { body: { email: "busy@example.com", password: "busy password", website: SITE } })).cookie;
  await env.DB.prepare("UPDATE users SET plan = '180day', plan_expires_at = ? WHERE email = 'busy@example.com'").bind(new Date(Date.now() + 90 * 864e5).toISOString()).run();
  siteId = (await call("GET", "sites", { cookie: owner })).data.sites[0].id;
});

test("mid-crawl 'slow down': the audit pauses, asks again, finishes, and says what it's doing", async () => {
  hits.length = 0;
  site = {
    "/": () => html("Home", `<h1>Home</h1><a href="/a">A</a> <a href="/busy">Busy</a> <a href="/b">B</a>`),
    "/a": () => html("A", "<h1>A</h1>"),
    "/b": () => html("B", "<h1>B</h1>"),
    "/busy": n => (n === 1 ? slow({ "retry-after": "0" }) : html("Busy", "<h1>Busy</h1>")),
  };
  const r = await call("POST", `sites/${siteId}/audits`, { cookie: owner, body: {} });
  assert.equal(r.status, 202);
  const first = await call("GET", `audits/${r.data.audit.id}`, { cookie: owner });
  assert.ok("note" in first.data.audit && "now" in first.data.audit && "updated_at" in first.data.audit, "progress fields are returned while it runs");
  await drain();

  const res = await call("GET", `audits/${r.data.audit.id}`, { cookie: owner });
  assert.equal(res.data.audit.status, "complete", res.data.audit.error);
  const busy = res.data.pages.find(p => p.url === `${S}/busy`);
  assert.equal(busy?.status, 200, "the page that said 'slow down' was read after the pause");
  assert.equal(hits.filter(h => h === "/busy").length, 2);
  assert.equal(res.data.audit.pages_crawled, 4);

  const row = await env.DB.prepare("SELECT state, note FROM audits WHERE id = ?").bind(r.data.audit.id).first();
  assert.equal(JSON.parse(row.state).slow_down.times, 1);
  assert.equal(JSON.parse(row.state).slow_down.pause_ms, 2000, "at least 2 s between pages after a 'slow down'");
  assert.ok(row.note, "the last progress note is kept");
});

test("a homepage behind a firewall check fails at once with the fix, not 'try again later'", async () => {
  await env.DB.prepare("DELETE FROM rate_limits").run().catch(() => {});
  site = { "/": () => slow({ "x-vercel-mitigated": "challenge" }) };
  const r = await call("POST", `sites/${siteId}/audits`, { cookie: owner, body: {} });
  await drain();
  const res = await call("GET", `audits/${r.data.audit.id}`, { cookie: owner });
  assert.equal(res.data.audit.status, "failed");
  assert.equal(res.data.audit.stage, "collect");
  assert.match(res.data.audit.error, /Vercel's firewall.*HeyRanksBot/s);
});
