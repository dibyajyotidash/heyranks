// Partner referrals: whose link counts, what is due and when, and that refunds and a partner's own purchases earn nothing.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
mkdirSync(".data", { recursive: true });
process.env.TURSO_DATABASE_URL = `file:${join(mkdtempSync(join(process.cwd(), ".data", "test-ref-")), "r.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const { REFERRAL_PCT } = await import("../lib/plans.js");
const env = { ...process.env, DB: d1(process.env), ADMIN_EMAILS: "boss@example.com", CASHFREE_APP_ID: "A", CASHFREE_SECRET_KEY: "S", CASHFREE_ENV: "sandbox", RESEND_API_KEY: "" };
const real = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).startsWith("https://sandbox.cashfree.com/")) return real(url, init);
  const b = JSON.parse(init.body); return Response.json({ ...b, order_status: "ACTIVE", payment_session_id: `s_${b.order_id}` });
};
async function call(method, route, { body, cookie } = {}) {
  const r = await handleApi(new Request(`https://heyranks.test/api/${route}`, { method, headers: { host: "heyranks.test", "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: body && JSON.stringify(body) }), env, { waitUntil: p => p.catch(() => {}) }, route);
  return { status: r.status, data: await r.json(), cookie: (r.headers.get("set-cookie") || "").split(";")[0] };
}
const join_ = async email => (await call("POST", "auth/signup", { body: { name: "Test Person", email, password: "a long password" } })).cookie;
let boss, buyer, partner;
before(async () => {
  [boss, buyer, partner] = [await join_("boss@example.com"), await join_("buyer@example.com"), await join_("asha@example.com")];
  await env.DB.prepare("UPDATE users SET email_verified_at = created_at").run();
});
const buy = async (cookie, ref, plan = "180day") => {
  const r = await call("POST", "checkout", { cookie, body: { plan, ref, agreed: true } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return env.DB.prepare("SELECT * FROM payments WHERE provider_ref = ?").bind(r.data.order_id).first();
};
const paidDaysAgo = (id, days, amount) => env.DB.prepare("UPDATE payments SET status = 'paid', amount = ?, applied_at = ? WHERE id = ?")
  .bind(amount, new Date(Date.now() - days * 864e5).toISOString(), id).run();
const row = async () => (await call("GET", "admin/referrals", { cookie: boss })).data.partners.find(p => p.code === "ASHA");

test("only an admin adds partners, and a code is used once", async () => {
  const body = { name: "Asha", email: "asha@example.com", code: "asha" };
  assert.equal((await call("POST", "admin/referrals", { cookie: buyer, body })).status, 403);
  assert.equal((await call("GET", "admin/referrals", { cookie: buyer })).status, 403);
  assert.equal((await call("POST", "admin/referrals", { cookie: boss, body })).status, 201);
  assert.equal((await call("POST", "admin/referrals", { cookie: boss, body })).status, 409);
  assert.equal((await row()).pct, REFERRAL_PCT);
});

test("an order keeps the partner's code; unknown codes, own purchases and done-for-you don't count", async () => {
  const p = await buy(buyer, "Asha");
  assert.deepEqual([p.ref_code, p.ref_pct], ["ASHA", REFERRAL_PCT]);
  assert.equal((await buy(buyer, "nobody")).ref_code, null);
  assert.equal((await buy(buyer, undefined)).ref_code, null);
  assert.equal((await buy(partner, "ASHA")).ref_code, null);
  assert.equal((await buy(buyer, "ASHA", "dfy")).ref_code, null);
});

test("a share is due after the refund period, is paid once, and a refund earns nothing", async () => {
  await env.DB.prepare("DELETE FROM payments").run();
  const add = async (days, amount) => { const p = await buy(buyer, "ASHA"); await paidDaysAgo(p.id, days, amount); return p; };
  await add(20, 100000); await add(3, 50000);
  const refunded = await add(20, 70000);
  await env.DB.prepare("UPDATE payments SET status = 'refunded' WHERE id = ?").bind(refunded.id).run();
  let r = await row();
  assert.equal(r.sales, 2);
  assert.deepEqual(r.earned.INR, { waiting: 500 * REFERRAL_PCT, due: 1000 * REFERRAL_PCT, paid: 0 });
  assert.equal((await call("PATCH", "admin/referrals/ASHA", { cookie: buyer, body: { paid: true } })).status, 403);
  assert.equal((await call("PATCH", "admin/referrals/ASHA", { cookie: boss, body: { paid: true } })).status, 200);
  r = await row();
  assert.deepEqual(r.earned.INR, { waiting: 500 * REFERRAL_PCT, due: 0, paid: 1000 * REFERRAL_PCT });
  assert.equal((await call("PATCH", "admin/referrals/ASHA", { cookie: boss, body: { paid: true } })).status, 400);
});

test("a link that is switched off no longer counts", async () => {
  await call("PATCH", "admin/referrals/ASHA", { cookie: boss, body: { active: false } });
  assert.equal((await buy(buyer, "ASHA")).ref_code, null);
});

test("the pages state the same share as the code pays", () => {
  for (const f of ["white-label.html", "terms.html", "how-it-works.html"]) assert.match(readFileSync(f, "utf8"), /\{\{P180_REF\}\}/, f);
});
