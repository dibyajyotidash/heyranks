// "Feature my site": a website appears on the homepage only after its owner asks and an admin approves. No network.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-feat-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "feat.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const env = { ...process.env, DB: d1(process.env) };
const HOST = "heyranks.test";

async function call(method, route, { body, cookie, ip = "9.9.9.9" } = {}) {
  const h = { host: HOST, "x-real-ip": ip };
  if (body !== undefined) h["content-type"] = "application/json";
  if (cookie) h.cookie = cookie;
  const req = new Request(`https://${HOST}/api/${route}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await handleApi(req, env, { waitUntil: p => p.catch(() => {}) }, route);
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null, cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
}
const scan = async (id, host, { score = 80, ageMs = 0 } = {}) => env.DB.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, created_at) VALUES (?, ?, ?, 5, '{}', ?)")
  .bind(id, host, score, new Date(Date.now() - ageMs).toISOString()).run();

let admin, user;
before(async () => {
  user = (await call("POST", "auth/signup", { body: { name: "Test User", email: "u@example.com", password: "user password" } })).cookie;
  admin = (await call("POST", "auth/signup", { body: { name: "Test User", email: "a@example.com", password: "admin password" } })).cookie;
  await env.DB.prepare("UPDATE users SET role = 'admin' WHERE email = 'a@example.com'").run();
  await scan("s-owner", "www.owner.example");
  await scan("s-old", "old.example", { ageMs: 2 * 86400_000 });
  await scan("s-unscored", "pending.example", { score: null });
  await scan("s-bystander", "www.bystander.example");
});

const SEEDED = ["www.dexosoftsolutions.com", "www.checkmyplot.com", "www.futuregain.in", "pixoverstudios.com"];
const shown = async () => (await call("GET", "featured")).data.sites.map(s => s.host).filter(h => !SEEDED.includes(h));
// No network in tests: icons resolve to "" (none found).
const realFetch = globalThis.fetch;
globalThis.fetch = async () => new Response("", { status: 404 });

test("the strip starts empty: the four preset sites need a real scan, or an admin, before they are called audited", async () => {
  const all = async () => (await call("GET", "featured")).data.sites.map(s => s.host);
  assert.deepEqual(await all(), []);
  assert.equal((await call("POST", "admin/featured", { cookie: admin, body: { website: SEEDED[0] } })).status, 201);
  assert.deepEqual(await all(), [SEEDED[0]]);
});

test("asking needs the owner's confirmation and a fresh, finished scan", async () => {
  assert.equal((await call("POST", "scan/feature", { body: { scan_id: "s-owner" } })).status, 400);
  assert.equal((await call("POST", "scan/feature", { body: { scan_id: "nope", owner: true } })).status, 404);
  assert.equal((await call("POST", "scan/feature", { body: { scan_id: "s-unscored", owner: true } })).status, 404);
  assert.equal((await call("POST", "scan/feature", { body: { scan_id: "s-old", owner: true } })).status, 410);
  const r = await call("POST", "scan/feature", { body: { scan_id: "s-owner", owner: true } });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, "pending");
  assert.deepEqual(await shown(), [], "pending requests aren't shown");
});

test("only an admin can approve, and only approved sites are shown", async () => {
  assert.equal((await call("GET", "admin/featured", { cookie: user })).status, 403);
  assert.equal((await call("PATCH", "admin/featured/www.owner.example", { cookie: user, body: { status: "approved" } })).status, 403);
  const list = await call("GET", "admin/featured", { cookie: admin });
  assert.deepEqual(list.data.sites.filter(s => !SEEDED.includes(s.hostname)).map(s => [s.hostname, s.status, s.score]), [["www.owner.example", "pending", 80]]);
  assert.equal((await call("PATCH", "admin/featured/www.owner.example", { cookie: admin, body: { status: "maybe" } })).status, 400);
  assert.equal((await call("PATCH", "admin/featured/unknown.example", { cookie: admin, body: { status: "approved" } })).status, 404);
  assert.equal((await call("PATCH", "admin/featured/www.owner.example", { cookie: admin, body: { status: "approved" } })).status, 200);
  assert.deepEqual(await shown(), ["www.owner.example"]);
  // Removing it takes it off the page, and asking again doesn't put it back in the queue.
  await call("PATCH", "admin/featured/www.owner.example", { cookie: admin, body: { status: "rejected" } });
  assert.deepEqual(await shown(), []);
  await call("POST", "scan/feature", { body: { scan_id: "s-owner", owner: true }, ip: "8.8.8.8" });
  const again = await env.DB.prepare("SELECT status FROM featured_sites WHERE hostname = 'www.owner.example'").first();
  assert.equal(again.status, "rejected");
});

test("an admin can add a site directly, and remove it", async () => {
  assert.equal((await call("POST", "admin/featured", { cookie: user, body: { website: "agreed.example.org" } })).status, 403);
  assert.equal((await call("POST", "admin/featured", { cookie: admin, body: { website: "not a site" } })).status, 400);
  const r = await call("POST", "admin/featured", { cookie: admin, body: { website: "https://www.Agreed.example.org/about" } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.hostname, "www.agreed.example.org");
  assert.deepEqual(await shown(), ["www.agreed.example.org"]);
  await call("PATCH", "admin/featured/www.agreed.example.org", { cookie: admin, body: { status: "rejected" } });
  assert.deepEqual(await shown(), []);
});

test("the strip of audited sites is labelled honestly and lists no other scanned sites", () => {
  const html = readFileSync("how-it-works.html", "utf8");
  assert.match(html, /Recently checked with HeyRanks/);
  assert.match(html, /\/api\/featured/);
  assert.match(html, /\/api\/recent/, "real checks by kind of business fill the strip");
  assert.ok(!html.includes("while(row.split"), "a short list is never repeated to look longer");
  for (const brand of ["kiit.ac.in", "google.com", "instagram.com", "bookmyshow"]) assert.ok(!html.includes(brand), brand);
  assert.match(html, /<div class="mq featured" id="featured" hidden/, "hidden until an approved site exists");
});


test("admins test without limits: many sites, paid features, 'Admin (no limits)'", async () => {
  const me = (await call("GET", "me", { cookie: admin })).data.user;
  assert.equal(me.plan_label, "Admin (no limits)");
  assert.notEqual(me.plan_active, "free");
  for (const w of ["one.example.org", "two.example.org", "three.example.org"]) {
    const r = await call("POST", "sites", { cookie: admin, body: { website: w } });
    assert.ok(r.status < 300, `${w}: ${r.status} ${JSON.stringify(r.data)}`);
  }
  // An ordinary free user still gets one site.
  assert.ok((await call("POST", "sites", { cookie: user, body: { website: "mine.example.org" } })).status < 300);
  assert.equal((await call("POST", "sites", { cookie: user, body: { website: "more.example.org" } })).status, 403);
  assert.equal((await call("GET", "me", { cookie: user })).data.user.plan_label, "Free");
});

test("a paying customer can change website twice in 30 days, switch back any time, and keeps history", async () => {
  const c = (await call("POST", "auth/signup", { body: { name: "Test User", email: "payer@example.com", password: "payer password" } })).cookie;
  await env.DB.prepare("UPDATE users SET plan = '180day', plan_expires_at = ? WHERE email = 'payer@example.com'")
    .bind(new Date(Date.now() + 100 * 86400_000).toISOString()).run();
  const first = await call("POST", "sites", { cookie: c, body: { website: "first.example.org" } });
  assert.equal(first.status, 201, "a first website is always fine");
  assert.equal((await call("POST", "sites", { cookie: c, body: { website: "extra.example.org" } })).status, 403, "the pass covers one website");

  const ch1 = await call("POST", `sites/${first.data.site.id}/change`, { cookie: c, body: { website: "second.example.org" } });
  assert.equal(ch1.status, 200, JSON.stringify(ch1.data));
  assert.equal(ch1.data.change.left, 1);
  const ch2 = await call("POST", `sites/${ch1.data.site.id}/change`, { cookie: c, body: { website: "third.example.org" } });
  assert.equal(ch2.status, 200);
  assert.equal(ch2.data.change.left, 0);
  const ch3 = await call("POST", `sites/${ch2.data.site.id}/change`, { cookie: c, body: { website: "fourth.example.org" } });
  assert.equal(ch3.status, 403);
  assert.match(ch3.data.error, /2 times in 30 days.*switch back to third\.example\.org/s);

  // Switching back to an earlier website is always allowed and is the same site, history and all.
  const back = await call("POST", `sites/${ch2.data.site.id}/change`, { cookie: c, body: { website: "first.example.org" } });
  assert.equal(back.status, 200, JSON.stringify(back.data));
  assert.equal(back.data.site.id, first.data.site.id);
  assert.equal(back.data.site.restored, true);
  const list = (await call("GET", "sites", { cookie: c })).data;
  assert.deepEqual(list.sites.map(s => s.hostname), ["first.example.org"]);
  assert.deepEqual(list.removed.map(s => s.hostname).sort(), ["second.example.org", "third.example.org"]);

  // Removing and adding a new website counts the same way as "Change website".
  assert.equal((await call("DELETE", `sites/${first.data.site.id}`, { cookie: c })).status, 200);
  assert.equal((await call("POST", "sites", { cookie: c, body: { website: "fifth.example.org" } })).status, 403);
  assert.equal((await call("POST", "sites", { cookie: c, body: { website: "second.example.org" } })).status, 201, "an earlier one is fine");
});

test("an agency gets the websites it paid for, an AI budget for each, and can't renew them all with one pass", async () => {
  const { monthlyBudgetLeft } = await import("../lib/plans.js");
  const c = (await call("POST", "auth/signup", { body: { name: "Agency", email: "agency@example.com", password: "agency password" } })).cookie;
  const id = (await env.DB.prepare("SELECT id FROM users WHERE email = 'agency@example.com'").first()).id;
  const set = body => call("PATCH", `admin/users/${id}`, { cookie: admin, body });
  for (const bad of [0, 2.5, 201, "3", null]) assert.equal((await set({ site_limit: bad })).status, 400, String(bad));
  assert.equal((await call("PATCH", `admin/users/${id}`, { cookie: c, body: { site_limit: 5 } })).status, 403);
  assert.equal((await set({ site_limit: 3 })).status, 200);
  assert.equal((await call("GET", "me", { cookie: c })).data.user.limits.sites, 1, "nothing extra until the plan is active");

  assert.equal((await set({ plan: "180day" })).status, 200);
  const me = (await call("GET", "me", { cookie: c })).data.user;
  assert.deepEqual([me.limits.sites, me.limits.rescansPerDay], [3, 30]);
  const ids = [];
  for (const n of [1, 2, 3]) { const r = await call("POST", "sites", { cookie: c, body: { website: `client${n}.example.org` } }); assert.equal(r.status, 201); ids.push(r.data.site.id); }
  assert.equal((await call("POST", "sites", { cookie: c, body: { website: "client4.example.org" } })).status, 403);
  assert.equal((await set({ site_limit: 2 })).status, 400, "never below the websites it has");

  const spend = (site, usd) => env.DB.prepare("INSERT INTO usage_events (id, user_id, site_id, provider, operation, cost_usd, created_at) VALUES (?, ?, ?, 'anthropic', 'x', ?, ?)")
    .bind(crypto.randomUUID(), id, site, usd, new Date().toISOString()).run();
  const left = async i => Number((await monthlyBudgetLeft(env.DB, { id: ids[i], user_id: id }, 1)).toFixed(2));
  await spend(ids[0], 1.2);
  assert.deepEqual([await left(0), await left(1)], [0, 1], "one website's costs don't stop another's");
  await spend("removed-site", 1.5);
  assert.equal(await left(1), 0.3, "the account as a whole stays within one budget per website");

  const pay = await handleApi(new Request(`https://${HOST}/api/checkout`, { method: "POST", headers: { host: HOST, "content-type": "application/json", cookie: c }, body: JSON.stringify({ plan: "180day" }) }),
    { ...env, CASHFREE_APP_ID: "x", CASHFREE_SECRET_KEY: "x" }, {}, "checkout");
  assert.equal(pay.status, 400);
  assert.match((await pay.json()).error, /covers 3 websites/);
  await env.DB.prepare("UPDATE users SET site_limit = NULL WHERE id = ?").bind(id).run();
  assert.equal(await left(1), 0, "without a number set, the whole account shares one budget");
});
