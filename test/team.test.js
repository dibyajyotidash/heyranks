// The CEO and the admins (lib/team.js): who may do what. Emails are caught, not sent.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";
mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-test-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "test.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const db = d1(process.env);

const env = { ...process.env, DB: db, RESEND_API_KEY: "re_test", ADMIN_EMAILS: "settings@example.com" };
const mails = [];
globalThis.fetch = async (url, init) => {
  assert.match(String(url), /^https:\/\/api\.resend\.com\//);
  mails.push(JSON.parse(init.body));
  return Response.json({ id: "m" });
};
const PW = "blue kettle 42", who = {};
const call = async (method, route, { as, cookie = as ? who[as].cookie : "", body, signup } = {}) => {
  const r = await handleApi(new Request(`https://heyranks.test/api/${route}`, { method, headers: { host: "heyranks.test", "content-type": "application/json", cookie }, body: body && JSON.stringify(body) }), signup ? { ...env, RESEND_API_KEY: "" } : env, { waitUntil: p => p.catch(() => {}) }, route.split("?")[0]);
  return { status: r.status, data: await r.json().catch(() => null), cookie: (r.headers.get("set-cookie") || "").split(";")[0] };
};
const row = email => db.prepare("SELECT * FROM users WHERE email = ?").bind(email).first();
const join1 = async (key, verified = true) => {
  const email = `${key}@example.com`;
  const r = await call("POST", "auth/signup", { signup: true, body: { name: key + "x", email, password: PW } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  if (verified) await db.prepare("UPDATE users SET email_verified_at = ? WHERE email = ?").bind(new Date().toISOString(), email).run();
  who[key] = { cookie: r.cookie, id: (await row(email)).id, email };
};
const team = async () => (await call("GET", "admin/team", { as: "chief" })).data;

before(async () => {
  for (const k of ["settings", "chief", "helper", "plain"]) await join1(k);
  await join1("squat", false);
  await db.prepare("UPDATE users SET role = 'admin' WHERE email = 'helper@example.com'").run();
});

test("an admin names the first CEO once, with their own password", async () => {
  assert.equal((await call("POST", "admin/team/ceo", { as: "plain", body: { email: "plain@example.com", password: PW } })).status, 403);
  const name = (body, as = "helper") => call("POST", "admin/team/ceo", { as, body: { password: PW, ...body } });
  assert.equal((await name({ email: "chief@example.com", password: "wrong" })).status, 400);
  assert.equal((await name({ email: "nobody@example.com" })).status, 404);
  assert.equal((await name({ email: "squat@example.com" })).status, 400, "an unconfirmed address can't be the CEO");
  assert.equal((await call("GET", "admin/team", { as: "helper" })).data.has_ceo, false);
  assert.equal((await name({ email: "chief@example.com" })).status, 200);
  assert.equal((await name({ email: "helper@example.com" })).status, 403, "only once");
  assert.equal((await name({ email: "settings@example.com" }, "settings")).status, 403);
  await assert.rejects(db.prepare("UPDATE users SET role = 'ceo' WHERE email = 'plain@example.com'").run(), "the database allows one CEO");
  const me = (await call("GET", "me", { as: "chief" })).data.user;
  assert.equal(me.is_admin, true);
});

test("only the CEO sees and changes the team", async () => {
  const seen = (await call("GET", "admin/team", { as: "helper" })).data;
  assert.equal(seen.me.is_ceo, false);
  assert.equal(seen.members.length, 3, "an admin sees the team, and can't change it");
  assert.equal((await call("GET", "admin/team/users", { as: "helper" })).status, 403);
  assert.equal((await call("GET", "admin/team", { as: "plain" })).status, 403);
  assert.equal((await call("GET", "admin/team")).status, 401);
  for (const as of ["helper", "settings", "plain"]) {
    assert.equal((await call("POST", "admin/team", { as, body: { email: "plain@example.com" } })).status, 403);
    assert.equal((await call("POST", `admin/team/${who.helper.id}`, { as, body: { action: "remove" } })).status, 403);
    if (as !== "plain") for (const target of ["chief", "helper", "settings"]) if (target !== as)
      assert.equal((await call("PATCH", `admin/users/${who[target].id}`, { as, body: { status: "disabled" } })).status, 403);
  }
  assert.equal((await call("PATCH", `admin/users/${who.plain.id}`, { as: "helper", body: { role: "admin" } })).status, 400, "the old way of making admins is gone");
  assert.equal((await row("plain@example.com")).role, "user");
  const d = await team();
  assert.deepEqual(d.members.map(m => [m.email, m.role]), [["chief@example.com", "ceo"], ["settings@example.com", "admin"], ["helper@example.com", "admin"]]);
  assert.ok(!JSON.stringify(d).includes("pbkdf2"));
});

test("a new admin chooses their own password from the emailed link", async () => {
  const add = body => call("POST", "admin/team", { as: "chief", body });
  assert.equal((await add({ email: "nope" })).status, 400);
  assert.equal((await add({ email: "helper@example.com" })).status, 409);
  mails.length = 0;
  assert.equal((await add({ name: "New Person", email: "New@Example.com" })).status, 200);
  assert.equal(mails.length, 1);
  assert.equal((await team()).members.find(m => m.email === "new@example.com").invited, true);
  const token = decodeURIComponent(mails[0].html.match(/reset\?token=([^"&]+)/)[1]);
  const r = await call("POST", "auth/reset", { body: { token, password: "green teapot 77" } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  who.new = { cookie: r.cookie, ...(await row("new@example.com")), cookie: r.cookie };
  assert.equal((await call("GET", "admin/overview", { as: "new" })).status, 200);
  assert.equal((await team()).members.find(m => m.email === "new@example.com").invited, false);
  assert.equal((await call("POST", "auth/reset", { body: { token, password: "green teapot 78" } })).status, 400, "the link works once");
});

test("an account whose email was never confirmed loses its password and logins before it becomes an admin", async () => {
  assert.equal((await call("POST", "admin/team", { as: "chief", body: { email: "squat@example.com" } })).status, 200);
  assert.equal((await call("GET", "me", { as: "squat" })).status, 401);
  assert.notEqual((await call("POST", "auth/login", { body: { email: "squat@example.com", password: PW } })).status, 200);
});

test("a confirmed account keeps its password; removing it ends its admin rights at once", async () => {
  assert.equal((await call("POST", "admin/team", { as: "chief", body: { email: "plain@example.com" } })).status, 200);
  assert.equal((await call("GET", "admin/overview", { as: "plain" })).status, 200);
  assert.equal((await call("POST", `admin/team/${who.plain.id}`, { as: "chief", body: { action: "remove" } })).status, 200);
  assert.equal((await call("GET", "admin/overview", { as: "plain" })).status, 401);
  const again = await call("POST", "auth/login", { body: { email: "plain@example.com", password: PW } });
  assert.equal(again.status, 200, "their own account is kept");
  assert.equal((await call("GET", "admin/overview", { cookie: again.cookie })).status, 403);
  assert.equal((await call("POST", `admin/team/${who.chief.id}`, { as: "chief", body: { action: "remove" } })).status, 400);
});

test("the CEO finds registered users, free or paid, and can make any of them an admin", async () => {
  await db.prepare("UPDATE users SET plan = '180day', plan_expires_at = ? WHERE email = 'plain@example.com'").bind(new Date(Date.now() + 864e5).toISOString()).run();
  await join1("gratis");
  await db.prepare("UPDATE users SET name = '100% Tea' WHERE email = 'gratis@example.com'").run();
  const find = async q => (await call("GET", `admin/team/users?q=${encodeURIComponent(q)}`, { as: "chief" })).data.users;
  const all = await find("");
  assert.deepEqual(all.map(u => [u.email, u.plan]).sort(), [["gratis@example.com", "free"], ["plain@example.com", "180day"]], "nobody who is already on the team");
  assert.deepEqual((await find("PLAIN")).map(u => u.email), ["plain@example.com"]);
  assert.deepEqual((await find("100%")).map(u => u.email), ["gratis@example.com"]);
  assert.deepEqual(await find("%"), await find("100%"), "a percent sign is only a percent sign");
  assert.equal((await call("POST", "admin/team", { as: "chief", body: { email: "plain@example.com" } })).status, 200);
  assert.equal((await row("plain@example.com")).plan, "180day");
  await call("POST", `admin/team/${who.plain.id}`, { as: "chief", body: { action: "remove" } });
});

test("removing an admin counts even when the address is in ADMIN_EMAILS, and they can be added again", async () => {
  const back = async () => { const r = await call("POST", "auth/login", { body: { email: "settings@example.com", password: PW } }); return (await call("GET", "admin/overview", { cookie: r.cookie })).status; };
  assert.equal((await call("POST", `admin/team/${who.settings.id}`, { as: "chief", body: { action: "remove" } })).status, 200);
  assert.equal(await back(), 403);
  assert.equal((await call("POST", "admin/team", { as: "chief", body: { email: "settings@example.com" } })).status, 200);
  assert.equal(await back(), 200);
});

test("at most 10 admins", async () => {
  await db.prepare("DELETE FROM rate_limits").run();
  let last;
  for (let i = 0; i < 9; i++) last = await call("POST", "admin/team", { as: "chief", body: { email: `extra${i}@example.com` } });
  assert.equal(last.status, 400);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").first()).n, 10);
});

test("the CEO can't delete the account or be disabled, hands over to an admin, and the log has it all", async () => {
  assert.equal((await call("DELETE", "me", { as: "chief", body: { confirm: "chief@example.com", email: "chief@example.com", password: PW } })).status, 400);
  assert.ok(await row("chief@example.com"));
  assert.equal((await call("PATCH", `admin/users/${who.chief.id}`, { as: "chief", body: { status: "disabled" } })).status, 400);
  await call("PATCH", `admin/users/${who.plain.id}`, { as: "helper", body: { plan: "lifetime" } });
  const hand = email => call("POST", "admin/team/ceo", { as: "chief", body: { email, password: PW } });
  const log = (await team()).log;
  assert.ok(log.some(l => l.admin_email === "helper@example.com" && l.target === "plain@example.com" && /plan: lifetime/.test(l.detail)));
  assert.ok(log.some(l => l.action === "Removed admin") && log.some(l => l.action === "Named the first CEO"));
  assert.equal((await hand("plain@example.com")).status, 400, "only to an admin");
  assert.equal((await hand("new@example.com")).status, 200);
  assert.equal((await row("chief@example.com")).role, "admin");
  assert.equal((await row("new@example.com")).role, "ceo");
  assert.equal((await call("POST", "admin/team", { as: "chief", body: { email: "x@example.com" } })).status, 403);
});
