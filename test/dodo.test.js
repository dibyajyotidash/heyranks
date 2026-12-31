// Dodo Payments checkout (dollars outside India) end to end, against a fake Dodo API (no network, no real keys).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createHmac } from "node:crypto";

mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-dodo-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "dodo.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const { publicOffer, PLANS } = await import("../lib/plans.js");
const { runDaily } = await import("../lib/core.js");
const NOW_CENTS = publicOffer(undefined, "USD")?.price_paise ?? PLANS["180day"].price;

const KEY = Buffer.from("a test signing key").toString("base64");
const env = { ...process.env, DB: d1(process.env), CASHFREE_APP_ID: "TEST_APP", CASHFREE_SECRET_KEY: "TEST_SECRET", CASHFREE_ENV: "sandbox",
  DODO_PAYMENTS_API_KEY: "dodo_key", DODO_PRODUCT_180DAY: "pdt_pass", DODO_WEBHOOK_SECRET: `whsec_${KEY}`, SITE_URL: "https://heyranks.test" };
const HOST = "heyranks.test", US = { "x-vercel-ip-country": "US" }, IN = { "x-vercel-ip-country": "IN" };

const sessions = new Map(), payments = new Map();
let down = false;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  if (u.hostname === "sandbox.cashfree.com") return Response.json({ payment_session_id: "session_cf" });
  if (u.hostname !== "test.dodopayments.com") return realFetch(url, init);
  assert.equal(init.headers.authorization, "Bearer dodo_key");
  if (down) return Response.json({ message: "down" }, { status: 500 });
  if (u.pathname === "/checkouts") {
    const id = `cks_${sessions.size + 1}`;
    sessions.set(id, { id, sent: JSON.parse(init.body), payment_id: null, payment_status: null });
    return Response.json({ session_id: id, checkout_url: `https://test.checkout.dodopayments.com/session/${id}` });
  }
  const [, kind, id] = u.pathname.split("/");
  const found = (kind === "checkouts" ? sessions : payments).get(id);
  return found ? Response.json(found) : Response.json({ message: "not found" }, { status: 404 });
};
/** The buyer pays on Dodo's page. */
function pay(sessionId, over = {}) {
  const s = sessions.get(sessionId), id = `pay_${payments.size + 1}`;
  payments.set(id, { payment_id: id, status: "succeeded", total_amount: s.sent.product_cart[0].amount, currency: "USD", checkout_session_id: sessionId, refund_status: null, ...over });
  Object.assign(s, { payment_id: id, payment_status: payments.get(id).status });
  return id;
}

async function call(method, route, { body, cookie, headers = {} } = {}) {
  const h = { host: HOST, "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers };
  const res = await handleApi(new Request(`https://${HOST}/api/${route}`, { method, headers: h, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }),
    env, { waitUntil: p => p.catch(() => {}) }, route.split("?")[0]);
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null, cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
}
const signup = async email => (await call("POST", "auth/signup", { body: { name: "Test User", email, password: "a long password" } })).cookie;
const plan = async cookie => (await call("GET", "me", { cookie })).data.user.plan_active;
const buy = (cookie, headers = US) => call("POST", "checkout", { cookie, body: { plan: "180day" }, headers });
const sessionOf = orderId => [...sessions.values()].find(s => s.sent.metadata.order_id === orderId).id;
function hook(event, { key = Buffer.from(KEY, "base64"), ts = Math.floor(Date.now() / 1000) } = {}) {
  const raw = JSON.stringify(event);
  const sig = createHmac("sha256", key).update(`msg_1.${ts}.${raw}`).digest("base64");
  return call("POST", "webhook/dodo", { body: raw, headers: { "webhook-id": "msg_1", "webhook-timestamp": String(ts), "webhook-signature": `v1,bm90IGl0 v1,${sig}` } });
}

let ana, order, paymentId;
before(async () => { ana = await signup("ana@example.com"); });

test("buyers outside India pay dollars through Dodo, buyers in India rupees through Cashfree", async () => {
  const us = (await call("GET", "config", { headers: US })).data, india = (await call("GET", "config", { headers: IN })).data;
  assert.deepEqual([us.pay_with, us.price.currency], ["dodo", "USD"]);
  assert.deepEqual([india.pay_with, india.price.currency], ["cashfree", "INR"]);
  assert.equal((await call("GET", "config")).data.pay_with, "cashfree", "country unknown: rupees, as before");
  const r = await buy(await signup("asha@example.com"), IN);
  assert.equal(r.data.payment_session_id, "session_cf");
  assert.equal(r.data.checkout_url, undefined);
});

test("TEST_COUNTRY works on preview deployments and never in production", async () => {
  Object.assign(env, { TEST_COUNTRY: "US", VERCEL_ENV: "production" });
  try {
    assert.equal((await call("GET", "config", { headers: IN })).data.pay_with, "cashfree");
    env.VERCEL_ENV = "preview";
    assert.equal((await call("GET", "config", { headers: IN })).data.pay_with, "dodo");
  } finally { delete env.TEST_COUNTRY; delete env.VERCEL_ENV; }
});

test("only an admin can open the checkout of another country", async () => {
  const cookie = await signup("tester@example.com");
  const open = () => call("POST", "checkout", { cookie, body: { plan: "180day", test_country: "US" }, headers: IN });
  assert.equal((await open()).data.payment_session_id, "session_cf", "ignored for everyone else");
  await env.DB.prepare("UPDATE users SET role = 'admin' WHERE email = 'tester@example.com'").run();
  const { data } = await open();
  assert.deepEqual([data.currency, data.amount_paise, !!data.checkout_url], ["USD", NOW_CENTS, true]);
  assert.equal((await buy(cookie, IN)).data.payment_session_id, "session_cf", "an admin's normal checkout doesn't change");
});

test("without the Dodo variables nothing changes", async () => {
  const id = env.DODO_PRODUCT_180DAY;
  delete env.DODO_PRODUCT_180DAY;
  try {
    const { data } = await call("GET", "config", { headers: US });
    assert.deepEqual([data.dodo, data.pay_with, data.price.currency], [null, "cashfree", "INR"]);
    assert.equal((await hook({ type: "payment.succeeded", data: { payment_id: "x" } })).status, 401);
  } finally { env.DODO_PRODUCT_180DAY = id; }
});

test("checkout sends only the pass, at today's price, in dollars", async () => {
  const r = await buy(ana);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  order = r.data.order_id;
  assert.match(r.data.checkout_url, /^https:\/\/test\.checkout\.dodopayments\.com\//);
  assert.deepEqual([r.data.currency, r.data.amount_paise], ["USD", NOW_CENTS]);
  const { sent } = sessions.get(sessionOf(order));
  assert.deepEqual(sent.product_cart, [{ product_id: "pdt_pass", quantity: 1, amount: NOW_CENTS }]);
  assert.equal(sent.billing_currency, "USD");
  assert.equal(sent.feature_flags.allow_discount_code, false);
  assert.equal(sent.feature_flags.allow_tax_id, false);
  assert.equal(sent.return_url, `https://${HOST}/payment?order_id=${order}`);
  assert.equal(sent.customer.email, "ana@example.com");
  assert.equal((await call("GET", `checkout/${order}`, { cookie: ana })).data.status, "pending");
});

test("a declined card can be retried on the same checkout", async () => {
  pay(sessionOf(order), { status: "failed" });
  assert.equal((await call("GET", `checkout/${order}`, { cookie: ana })).data.status, "failed");
  assert.equal(await plan(ana), "free");
  paymentId = pay(sessionOf(order));
});

test("forged and old webhooks are rejected", async () => {
  const event = { type: "payment.succeeded", data: { payment_id: paymentId } };
  assert.equal((await hook(event, { key: "wrong" })).status, 401);
  assert.equal((await hook(event, { ts: Math.floor(Date.now() / 1000) - 3600 })).status, 401);
  assert.equal((await call("POST", "webhook/dodo", { body: event })).status, 401);
  assert.equal(await plan(ana), "free");
});

test("a verified webhook grants the pass once, even when repeated", async () => {
  const event = { type: "payment.succeeded", data: { payment_id: paymentId } };
  assert.equal((await hook(event)).data.status, "paid");
  await hook(event);
  const s = (await call("GET", `checkout/${order}`, { cookie: ana })).data;
  assert.deepEqual([s.status, s.currency, s.amount], ["paid", "USD", NOW_CENTS]);
  const days = (new Date(s.user.plan_expires_at) - Date.now()) / 864e5;
  assert.ok(days > 179 && days < 181, `granted once: ${days} days`);
});

test("too little money, another currency or another order's payment never grants the pass", async () => {
  const ben = await signup("ben@example.com");
  const { data } = await buy(ben);
  for (const wrong of [{ total_amount: NOW_CENTS - 1 }, { currency: "JPY" }, { checkout_session_id: "cks_1" }]) {
    pay(sessionOf(data.order_id), wrong);
    assert.equal((await call("GET", `checkout/${data.order_id}`, { cookie: ben })).data.status, "pending", JSON.stringify(wrong));
  }
  assert.equal(await plan(ben), "free");
  pay(sessionOf(data.order_id), { total_amount: NOW_CENTS + 80 });   // tax on top is fine
  assert.equal((await call("GET", `checkout/${data.order_id}`, { cookie: ben })).data.status, "paid");
  assert.equal((await call("GET", `checkout/${data.order_id}`, { cookie: ana })).status, 404, "other users can't see it");
});

test("a partial refund leaves the pass; a full one takes it away", async () => {
  const event = { type: "refund.succeeded", data: { payment_id: paymentId } };
  payments.get(paymentId).refund_status = "partial";
  await hook(event);
  assert.equal(await plan(ana), "180day");
  payments.get(paymentId).refund_status = "full";
  assert.equal((await hook(event)).data.status, "refunded");
  assert.equal(await plan(ana), "free");
});

test("the daily job settles a payment whose webhook never arrived, and closes expired checkouts", async () => {
  const cy = await signup("cy@example.com"), di = await signup("di@example.com");
  pay(sessionOf((await buy(cy)).data.order_id));
  const expired = (await buy(di)).data.order_id;
  await env.DB.prepare("UPDATE payments SET created_at = ? WHERE provider_ref = ?").bind(new Date(Date.now() - 30 * 3600e3).toISOString(), expired).run();
  assert.equal((await runDaily(env)).dodo_settled, 1);
  assert.equal(await plan(cy), "180day");
  assert.equal((await env.DB.prepare("SELECT status FROM payments WHERE provider_ref = ?").bind(expired).first()).status, "failed");
});

test("if Dodo is down the buyer gets a clear message", async () => {
  down = true;
  try { assert.equal((await buy(await signup("ed@example.com"))).status, 502); } finally { down = false; }
});

test("the pages name Dodo only once it's set up", async () => {
  const { execFileSync } = await import("node:child_process");
  const tokens = extra => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e",
    `const m = await import(${JSON.stringify(new URL("../lib/plans.js", import.meta.url).href)}); console.log(JSON.stringify(m.PRICE_TOKENS))`],
    { env: { ...process.env, ...extra } }).toString());
  assert.doesNotMatch(tokens({}).P180_PAYTERMS, /Dodo/);
  assert.match(tokens({ DODO_PAYMENTS_API_KEY: "k", DODO_PRODUCT_180DAY: "p" }).P180_PAYTERMS, /US dollars by Dodo Payments/);
});
