// The contact a visitor leaves under a free check, the list of businesses AI named, and the admin's numbers
// without our own accounts, websites and visits. Resend is stubbed; no network.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-leads-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "l.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const { cleanup } = await import("../lib/core.js");

const env = { ...process.env, DB: d1(process.env), RESEND_API_KEY: "re_test", SITE_URL: "https://www.heyranks.com", ADMIN_EMAILS: "boss@example.com" };
// Accounts are opened without the emailed code here; test/signup.test.js covers it.
const signupEnv = route => (route === "auth/signup" ? { ...env, RESEND_API_KEY: "" } : env);
const db = env.DB, now = () => new Date().toISOString(), today = now().slice(0, 10);
const sent = [];
let mailWorks = true;
globalThis.fetch = async (url, init = {}) => {
  if (String(url) !== "https://api.resend.com/emails") throw new Error(`unexpected fetch ${url}`);
  if (!mailWorks) return Response.json({ message: "quota" }, { status: 429 });
  sent.push(JSON.parse(init.body));
  return Response.json({ id: `em_${sent.length}` });
};
async function call(method, route, { body, cookie } = {}) {
  const jobs = [], headers = { host: "heyranks.test", "user-agent": "Mozilla/5.0", "content-type": "application/json", ...(cookie ? { cookie } : {}) };
  const res = await handleApi(new Request(`https://heyranks.test/api/${route}`, { method, headers, body: body && JSON.stringify(body) }), signupEnv(route), { waitUntil: p => jobs.push(p) }, route.split("?")[0]);
  await Promise.all(jobs);
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null, cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
}
const scan = (id, hostname) => db.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, created_at) VALUES (?, ?, 50, 4, '{}', ?)").bind(id, hostname, now()).run();
const userId = async email => (await db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first()).id;

let admin;
before(async () => {
  for (const [email, website] of [["boss@example.com"], ["client@clinic.example"], ["staff@dexosoftsolutions.com"], ["tester@mail.example"], ["curious@mail.example", "www.checkmyplot.com"]]) {
    const r = await call("POST", "auth/signup", { body: { name: "Test User", email, password: "a long password", website } });
    assert.ok(r.status < 300, JSON.stringify(r.data));
    await db.prepare("DELETE FROM rate_limits").run();
    if (email.startsWith("boss")) admin = r.cookie;
  }
  await db.prepare("UPDATE users SET role = 'admin' WHERE email = 'boss@example.com'").run();
  await scan("s1", "clinic.example"); await scan("s2", "shop.example"); await scan("own1", "www.checkmyplot.com"); await scan("s3", "notheyranks.com");
  sent.length = 0;
});

test("a WhatsApp number is saved with the scan and nothing is sent to the visitor", async () => {
  const r = await call("POST", "lead", { body: { contact: "98765 43210", scan_id: "s1" } });
  assert.deepEqual([r.status, r.data.via], [200, "whatsapp"]);
  assert.equal((await db.prepare("SELECT contact_whatsapp FROM free_scans WHERE id = 's1'").first()).contact_whatsapp, "+919876543210");
  assert.deepEqual(sent.map(m => m.to).flat(), ["boss@example.com"], "only the team is told");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM leads WHERE hostname = 'clinic.example'").first()).n, 0, "no email series");
});

test("an email is saved with the scan even when the email can't be sent", async () => {
  mailWorks = false;
  const r = await call("POST", "lead", { body: { contact: "Me@Shop.Example", scan_id: "s2" } });
  mailWorks = true;
  assert.deepEqual([r.status, r.data.via], [200, "email"]);
  assert.equal((await db.prepare("SELECT contact_email FROM free_scans WHERE id = 's2'").first()).contact_email, "me@shop.example");
});

test("anything else is refused with what to type", async () => {
  for (const contact of ["hello", "12345", "a@b", "javascript:alert(1)"]) {
    const r = await call("POST", "lead", { body: { contact, scan_id: "s1" } });
    assert.equal(r.status, 400, contact);
    assert.match(r.data.error, /email address, or a WhatsApp number/);
  }
});

test("contacts show in the admin's list first, and are deleted after about 13 months", async () => {
  const list = (await call("GET", "admin/analytics?days=7", { cookie: admin })).data.free_scans;
  assert.deepEqual(new Set(list.slice(0, 2).map(x => x.contact_email || x.contact_whatsapp)), new Set(["+919876543210", "me@shop.example"]));
  await db.prepare("UPDATE free_scans SET contact_at = '2024-01-01T00:00:00.000Z' WHERE id = 's1'").run();
  await cleanup(env);
  assert.equal((await db.prepare("SELECT contact_whatsapp FROM free_scans WHERE id = 's1'").first()).contact_whatsapp, null);
  assert.equal((await db.prepare("SELECT contact_email FROM free_scans WHERE id = 's2'").first()).contact_email, "me@shop.example");
});

test("our own accounts, websites, visits and payments are left out unless asked for", async () => {
  const visit = (visitor, sid, user) => db.prepare("INSERT INTO visits (at, day, session_id, visitor, path, user_id) VALUES (?, ?, ?, ?, '/', ?)").bind(now(), today, sid, visitor, user).run();
  const pay = (id, email, user) => db.prepare(`INSERT INTO payments (id, user_id, email, provider, provider_ref, plan, amount, currency, status, created_at) VALUES (?, ?, ?, 'cashfree', ?, '180day', 84900, 'INR', 'paid', ?)`).bind(id, user, email, id, now()).run();
  const client = await userId("client@clinic.example"), staff = await userId("staff@dexosoftsolutions.com"), tester = await userId("tester@mail.example");
  await visit("real1", "sess_real1", null); await visit("real2", "sess_real2", client);
  await visit("ours1", "sess_ours1", staff);
  await visit("ours1", "sess_ours2", null); // the same browser before it logged in
  await visit("test1", "sess_test1", tester);
  await db.prepare("INSERT INTO visit_events (at, day, session_id, pv, path, kind, label) VALUES (?, ?, 'sess_ours2', 'pv1', '/', 'event', 'ai_check')").bind(now(), today).run();
  await pay("p1", "client@clinic.example", client); await pay("p2", "staff@dexosoftsolutions.com", staff); await pay("p3", "tester@mail.example", tester);

  const patch = await call("PATCH", `admin/users/${tester}`, { cookie: admin, body: { is_test: true } });
  assert.equal(patch.status, 200, JSON.stringify(patch.data));

  const o = (await call("GET", "admin/overview?days=7", { cookie: admin })).data;
  assert.equal(o.kpis.users, 2, "the client, and a real person who tried it on one of our websites");
  assert.equal(o.kpis.visitors, 2);
  assert.equal(o.revenue[0].total, 84900);
  const v = (await call("GET", "admin/analytics?days=7", { cookie: admin })).data;
  assert.deepEqual([v.funnel.visitors, v.funnel.free_scans, v.funnel.signups, v.funnel.checkouts, v.funnel.paid], [2, 3, 2, 1, 1], "notheyranks.com is somebody else's website");
  assert.deepEqual(v.sessions.map(s => s.session_id).sort(), ["sess_real1", "sess_real2"]);
  assert.equal(v.actions.events.length, 0);
  assert.equal((await call("GET", "admin/analytics/sessions?days=7", { cookie: admin })).data.sessions.length, 2);

  const all = (await call("GET", "admin/overview?days=7&own=1", { cookie: admin })).data;
  assert.deepEqual([all.kpis.users, all.kpis.visitors, all.revenue[0].total], [5, 4, 3 * 84900]);
  assert.deepEqual((await call("GET", "admin/analytics?days=7&own=1", { cookie: admin })).data.funnel.free_scans, 4);

  const users = (await call("GET", "admin/users", { cookie: admin })).data.users;
  assert.deepEqual(users.filter(u => !u.is_own).map(u => u.email).sort(), ["client@clinic.example", "curious@mail.example"]);
  assert.equal((await call("PATCH", `admin/users/${tester}`, { cookie: admin, body: { is_test: false } })).status, 200);
  assert.equal((await call("GET", "admin/overview?days=7", { cookie: admin })).data.kpis.users, 3);
});

test("failed audits reach the admin with the real cause", async () => {
  const site = await db.prepare("SELECT id, user_id FROM sites LIMIT 1").first();
  await db.prepare(`INSERT INTO audits (id, site_id, user_id, kind, status, stage, page_limit, error, error_detail, created_at, updated_at) VALUES ('bad', ?, ?, 'weekly', 'failed', 'collect', 50, 'Sorry', 'homepage: HTTP 503', ?, ?)`).bind(site.id, site.user_id, now(), now()).run();
  const p = (await call("GET", "admin/overview?days=7", { cookie: admin })).data.audits.problems;
  assert.deepEqual(p.map(x => [x.status, x.stage, x.reason, x.error_detail]), [["failed", "collect", "Sorry", "homepage: HTTP 503"]]);
});

test("the list of businesses AI named says how often, with your own website in it", () => {
  const html = readFileSync("index.html", "utf8");
  const namedList = new Function("esc", `${html.match(/function namedList[\s\S]*?\n}/)[0]}; return namedList`)(s => String(s).replace(/</g, "&lt;"));
  const text = a => namedList(a, "my.example").replace(/<\/(li|h3|p)>/g, "\n").replace(/<(?!;)[^>]*>/g, "");
  const rec = [{ name: "Smile Care", count: 3 }, { name: "<b>City", count: 1 }];
  const missing = text({ samples: 3, mentioned_in: 0, recommendations: rec });
  assert.match(missing, /Who AI recommends instead of you/);
  assert.match(missing, /Smile Care named in 3 of 3/);
  assert.match(missing, /&lt;b>City named in 1 of 3/, "names are escaped");
  assert.match(missing, /my\.example YOU named in 0 of 3/);
  const there = text({ samples: 3, mentioned_in: 2, recommendations: [...rec, { name: "Mine", count: 2, is_you: true }] });
  assert.doesNotMatch(there, /instead of you/);
  assert.equal(there.match(/YOU/g).length, 1, "you're listed once");
  assert.equal(namedList({ samples: 3, mentioned_in: 0, recommendations: [] }, "my.example"), "");
  // Counted but with no list entry of its own: say how often, never "instead of you".
  assert.match(text({ samples: 3, mentioned_in: 1, recommendations: rec }), /Who AI recommends\n[\s\S]*my\.example YOU named in 1 of 3/);
});
