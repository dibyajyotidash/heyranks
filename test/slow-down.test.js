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
const { startAudit, runAudit, enqueueWeeklyAudits } = await import("../lib/audit.js");
const { auditReportInput, reportPdf } = await import("../lib/finalreport.js");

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
  owner = (await call("POST", "auth/signup", { body: { name: "Test User", email: "busy@example.com", password: "busy password", website: SITE } })).cookie;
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

/** Runs one audit of the test site and returns { audit, data }. */
async function auditOnce(opts = {}) {
  await env.DB.prepare("DELETE FROM rate_limits").run().catch(() => {});
  hits.length = 0;
  const { audit } = await startAudit(env.DB, { site: await env.DB.prepare("SELECT * FROM sites WHERE id = ?").bind(siteId).first(), kind: "premium", ...opts });
  return audit.id;
}
const scan = { retryWaitMs: 10, tls: async () => null };
const row = id => env.DB.prepare("SELECT * FROM audits WHERE id = ?").bind(id).first();

test("a site behind a firewall check still gets a report on what doesn't need its pages, with the fix", async () => {
  site = { "/": () => slow({ "x-vercel-mitigated": "challenge", "x-robots-tag": "noindex" }) };
  const id = await auditOnce();
  assert.equal((await runAudit(env.DB, env, id, { scan })).status, "complete");
  assert.deepEqual(hits.filter(h => h !== "/"), [], "nothing else is asked of a site that turned us away");
  const { data } = await call("GET", `audits/${id}`, { cookie: owner });
  assert.match(data.summary.blocked, /Vercel's firewall.*HeyRanksBot/s);
  assert.equal(data.summary.pages.crawled, 0);
  assert.equal(data.summary.diff, null, "never compared with an audit that could read the pages");
  const ids = data.findings.map(f => f.check_id);
  for (const no of ["hsts", "csp", "noindex_home", "title", "desc", "h1", "robots_missing", "sitemap", "broken_links", "schema"]) assert.ok(!ids.includes(no), `${no}: the firewall's page isn't the customer's page`);
  const input = await auditReportInput(env.DB, id);
  assert.match(input.blocked, /HeyRanksBot/);
  assert.equal(input.progress, null);
  assert.ok((await reportPdf(input)).length > 1000, "the PDF is made");
});

test("a site that's down for a moment is asked again; one that stays down says why", async () => {
  site = { "/": n => (n <= 2 ? new Response("oops", { status: 503 }) : html("Home", "<h1>Home</h1>")) };
  const ok = await auditOnce();
  assert.equal((await runAudit(env.DB, env, ok, { scan })).status, "complete");
  assert.equal(JSON.parse((await row(ok)).summary).blocked, null);

  site = { "/": () => new Response("oops", { status: 503 }) };
  const id = await auditOnce();
  assert.equal((await runAudit(env.DB, env, id, { scan })).status, "failed");
  const a = await row(id);
  assert.match(a.error, /server error \(HTTP 503\)/);
  assert.equal(a.error_detail, "homepage: HTTP 503");
  assert.equal((await call("GET", `audits/${id}`, { cookie: owner })).data.audit.error_detail, undefined, "the cause is for the admin only");
});

test("an unexpected error is tried again from the same step, then recorded with its cause", async () => {
  site = { "/": () => html("Home", "<h1>Home</h1>") };
  let calls = 0;
  const once = { ...scan, get tls() { if (++calls === 1) throw new Error("database hiccup"); return async () => null; } };
  const id = await auditOnce();
  assert.equal((await runAudit(env.DB, env, id, { scan: once })).status, "running");
  assert.match((await row(id)).error_detail, /database hiccup/);
  assert.equal((await runAudit(env.DB, env, id, { scan: once })).status, "complete");

  const always = { ...scan, get tls() { throw new Error("broken for good"); } }, bad = await auditOnce(), got = [];
  for (let i = 0; i < 3; i++) got.push((await runAudit(env.DB, env, bad, { scan: always })).status);
  assert.deepEqual(got, ["running", "running", "failed"], "never an endless loop");
  assert.match((await row(bad)).error, /Something went wrong/);
  assert.match((await row(bad)).error_detail, /broken for good/);
});

test("a failed weekly audit is queued again the next day, not the next week", async () => {
  await env.DB.prepare("DELETE FROM audits").run();
  const at = h => new Date(Date.now() - h * 3600_000).toISOString();
  const put = (id, status, h) => env.DB.prepare(`INSERT INTO audits (id, site_id, user_id, kind, status, stage, page_limit, created_at, updated_at) SELECT ?, id, user_id, 'weekly', ?, 'collect', 50, ?, ? FROM sites WHERE id = ?`).bind(id, status, at(h), at(h), siteId).run();
  await env.DB.prepare("UPDATE sites SET last_weekly_at = ? WHERE id = ?").bind(at(0), siteId).run();
  await put("f1", "failed", 3);
  assert.equal((await enqueueWeeklyAudits(env.DB)).audits_queued, 0, "not again the same day");
  await env.DB.prepare("UPDATE audits SET created_at = ? WHERE id = 'f1'").bind(at(24)).run();
  assert.equal((await enqueueWeeklyAudits(env.DB)).audits_queued, 1);
  await env.DB.prepare("DELETE FROM audits WHERE id != 'f1'").run();
  await put("c1", "complete", 24);
  assert.equal((await enqueueWeeklyAudits(env.DB)).audits_queued, 0, "a complete one still counts for the week");
});
