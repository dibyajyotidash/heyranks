// How often a website can be checked for free (lib/limits.js), enforced by the server. Pages and email are stubbed.
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";

mkdirSync(".data", { recursive: true });
process.env.TURSO_DATABASE_URL = `file:${join(mkdtempSync(join(process.cwd(), ".data", "test-limits-")), "f.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const { siteNames } = await import("../lib/limits.js");
const env = { ...process.env, DB: d1(process.env), RESEND_API_KEY: "re_test", ADMIN_EMAILS: "boss@mail.example", ANTHROPIC_API_KEY: "" };
// Accounts are opened without the emailed code here; test/signup.test.js covers it.
const signupEnv = route => (route === "auth/signup" ? { ...env, RESEND_API_KEY: "" } : env);
const db = env.DB, at = days => new Date(Date.now() - days * 864e5).toISOString();
globalThis.fetch = async () => Response.json({ id: "em" });

async function call(route, { body, cookie, method = "POST" } = {}) {
  const jobs = [], headers = { host: "heyranks.test", "user-agent": "Mozilla/5.0", "content-type": "application/json", ...(cookie ? { cookie } : {}) };
  const res = await handleApi(new Request(`https://heyranks.test/api/${route}`, { method, headers, body: body && JSON.stringify(body) }), signupEnv(route), { waitUntil: p => jobs.push(p) }, route.split("?")[0]);
  await Promise.all(jobs);
  return { status: res.status, data: await res.json(), cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
}
let n = 0;
const past = (hostname, days, more = {}) => db.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, contact_email, contact_at, unmetered, created_at) VALUES (?, ?, ?, 4, '{}', ?, ?, ?, ?)")
  .bind(more.id || `past-scan-${++n}`, hostname, more.score ?? 60, more.email || null, more.email ? at(days) : null, more.unmetered || 0, at(days)).run();
// Nothing is reachable here, so a check that gets past the limits ends with 422 "couldn't open"; a refused one never gets that far.
const start = (url, o = {}) => call("scan/start", { ...o, body: { url, contact: o.contact } });
const allowed = r => assert.equal(r.status, 422, JSON.stringify(r.data));

const users = {};
before(async () => {
  for (const [name, website] of [["boss"], ["free", "mine.invalid"], ["fresh", "new.invalid"], ["paid", "paid.invalid"], ["tester", "test.invalid"]]) {
    const r = await call("auth/signup", { body: { name: "Test User", email: `${name}@mail.example`, password: "a long password", website } });
    assert.ok(r.status < 300, JSON.stringify(r.data));
    const { id } = await db.prepare("SELECT id FROM users WHERE email = ?").bind(`${name}@mail.example`).first();
    users[name] = { id, cookie: r.cookie, site: (await db.prepare("SELECT id FROM sites WHERE user_id = ?").bind(id).first())?.id };
    if (name !== "fresh") await db.prepare("UPDATE users SET email_verified_at = ? WHERE id = ?").bind(at(1), id).run();
    await db.prepare("DELETE FROM rate_limits").run();
  }
  await db.prepare("UPDATE users SET plan = '180day', plan_expires_at = ? WHERE id = ?").bind(at(-100), users.paid.id).run();
  await db.prepare("UPDATE users SET is_test = 1 WHERE id = ?").bind(users.tester.id).run();
});
beforeEach(() => Promise.all(["free_scans", "scans", "rate_limits"].map(t => db.prepare(`DELETE FROM ${t}`).run())));
const accountScan = (u, times, when = new Date().toISOString()) => Promise.all(Array.from({ length: times }, () =>
  db.prepare("INSERT INTO scans (id, site_id, user_id, kind, score, created_at) VALUES (?, ?, ?, 'manual', 50, ?)").bind(`s${++n}`, users[u].site, users[u].id, when).run()));
const rescan = u => call(`sites/${users[u].site}/scan`, { cookie: users[u].cookie, body: {} });

test("a website is the same however it's typed", () => {
  assert.deepEqual(siteNames("WWW.Shop.Example"), ["shop.example", "www.shop.example"]);
});

test("visitor: the first check is open, another within 7 days asks for a contact", async () => {
  allowed(await start("shop.invalid"));
  await past("www.shop.invalid", 2);
  for (const url of ["shop.invalid", "https://WWW.Shop.invalid/page?x=1", "http://shop.invalid"]) {
    const r = await start(url);
    assert.deepEqual([r.status, r.data.contact_required, "score" in r.data, "previous" in r.data], [403, true, false, false], url);
  }
  const bad = await start("shop.invalid", { contact: "hello" });
  assert.deepEqual([bad.status, bad.data.contact_required], [403, true]);
  assert.match(bad.data.error, /valid email address, or a WhatsApp number/);
  allowed(await start("shop.invalid", { contact: "me@mail.example" }));
  allowed(await start("shop.invalid", { contact: "98765 43210" }));
  assert.equal((await call("scan", { body: { url: "shop.invalid" } })).status, 403, "the second step can't be called directly instead");
});

test("the 7 days roll, and another website isn't affected", async () => {
  await past("old.invalid", 8); await past("shop.invalid", 1);
  allowed(await start("old.invalid")); allowed(await start("myshop.invalid"));
});

test("a browser that already left a contact for a website isn't asked again, only for that website", async () => {
  await past("shop.invalid", 1, { id: "scan-with-contact", email: "me@mail.example" }); await past("other.invalid", 1);
  await past("shop.invalid", 1, { id: "scan-without" });
  allowed(await start("www.shop.invalid", { cookie: "hr_checked=scan-with-contact" }));
  assert.equal((await start("other.invalid", { cookie: "hr_checked=scan-with-contact" })).status, 403);
  assert.equal((await start("shop.invalid", { cookie: "hr_checked=scan-without" })).status, 403);
  assert.equal((await start("shop.invalid", { cookie: "hr_checked=made-up-id" })).status, 403);
  const lead = await call("lead", { body: { contact: "98765 43210", scan_id: "scan-without" } });
  assert.equal(lead.cookie, "hr_checked=scan-without", "asking for the report counts as leaving a contact");
});

test("3 free checks of a website in 30 days in all, even with a contact or another account", async () => {
  await past("mine.invalid", 20); await past("www.mine.invalid", 10); await past("mine.invalid", 1);
  for (const r of [await start("mine.invalid", { contact: "new@mail.example" }), await start("mine.invalid", { cookie: users.free.cookie }), await rescan("free")]) {
    assert.equal(r.status, 429);
    assert.match(r.data.error, /3 free checks.*next free one is possible on \d+ \w+ \d{4}.*180-Day Pass/);
  }
  allowed(await start("mine.invalid", { cookie: users.paid.cookie })); allowed(await start("mine.invalid", { cookie: users.boss.cookie }));
  await db.prepare("UPDATE free_scans SET created_at = ? WHERE created_at < ?").bind(at(31), at(15)).run();
  allowed(await rescan("free"));
});

test("checks by paid, admin and test accounts don't use up a website's free ones", async () => {
  for (let i = 0; i < 4; i++) await past("shop.invalid", 9, { unmetered: 1 });
  await accountScan("paid", 4); await accountScan("tester", 4);
  allowed(await start("shop.invalid"));
  allowed(await start("paid.invalid")); allowed(await start("test.invalid"));
});

test("free account: 3 checks a month for its website, from the dashboard and the home page together", async () => {
  await db.prepare("UPDATE sites SET hostname = 'elsewhere.invalid' WHERE id = ?").bind(users.free.site).run();
  await accountScan("free", 2);
  allowed(await rescan("free"));
  await db.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, user_id, created_at) VALUES ('home', 'before.invalid', 50, 1, '{}', ?, ?)").bind(users.free.id, new Date().toISOString()).run();
  for (const r of [await rescan("free"), await start("elsewhere.invalid", { cookie: users.free.cookie })]) {
    assert.equal(r.status, 429);
    assert.match(r.data.error, /this month's 3 free checks. You get 3 more on 1 \w+ \d{4}/);
  }
  await db.prepare("UPDATE scans SET created_at = ?").bind(at(40)).run();
  allowed(await rescan("free"));
  await db.prepare("UPDATE sites SET hostname = 'mine.invalid' WHERE id = ?").bind(users.free.site).run();
});

test("free account: another website follows the visitor's rules", async () => {
  await past("shop.invalid", 1);
  assert.equal((await start("shop.invalid", { cookie: users.free.cookie })).data.contact_required, true);
});

test("an account whose email isn't confirmed gets one check, and is a visitor on the home page", async () => {
  allowed(await rescan("fresh"));
  await accountScan("fresh", 1, at(40));
  const r = await rescan("fresh");
  assert.equal(r.status, 429); assert.match(r.data.error, /confirm your email/);
  await past("new.invalid", 1);
  assert.equal((await start("new.invalid", { cookie: users.fresh.cookie })).data.contact_required, true);
});

test("paid keeps 10 a day; admin and test accounts have no limit and are never asked", async () => {
  for (let i = 0; i < 3; i++) await past("paid.invalid", 1);
  for (let i = 0; i < 10; i++) allowed(await rescan("paid"));
  assert.equal((await rescan("paid")).status, 429);
  for (let i = 0; i < 12; i++) allowed(await rescan("tester"));
  for (const u of ["boss", "tester"]) for (let i = 0; i < 12; i++) allowed(await start("paid.invalid", { cookie: users[u].cookie }));
});

test("the admin's list counts a website's checks with and without www", async () => {
  await past("shop.invalid", 1); await past("www.shop.invalid", 2); await past("one.invalid", 1);
  const list = (await call("admin/analytics?days=7", { method: "GET", cookie: users.boss.cookie })).data.free_scans;
  assert.deepEqual(Object.fromEntries(list.map(x => [x.hostname, x.times])), { "shop.invalid": 2, "www.shop.invalid": 2, "one.invalid": 1 });
});
