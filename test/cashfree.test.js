// Cashfree checkout end to end, against a fake Cashfree API (no network, no real keys).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createHmac } from "node:crypto";

// Test databases live in the git-ignored .data folder: some system temp paths contain "#", which libSQL reads as a URL fragment.
mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-cf-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "cf.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
// What every buyer is charged right now: the launch price while the public offer runs, then the full price.
const { publicOffer: runningOffer } = await import("../lib/plans.js");
const todays = (full, currency) => runningOffer(undefined, currency)?.price_paise ?? full;
const NOW_PAISE = todays(84900, "INR");

const env = { ...process.env, DB: d1(process.env), CASHFREE_APP_ID: "TEST_APP", CASHFREE_SECRET_KEY: "TEST_SECRET",
  CASHFREE_ENV: "sandbox", CASHFREE_WEBHOOK_SECRET: "whsec_test", SITE_URL: "https://heyranks.test" };
// Accounts are opened without the emailed code here; test/signup.test.js covers it.
const signupEnv = route => (route === "auth/signup" ? { ...env, RESEND_API_KEY: "" } : env);
const HOST = "heyranks.test";

// ─── fake Cashfree ────────────────────────────────────────────────────────────
const orders = new Map();
let created = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (!u.startsWith("https://sandbox.cashfree.com/pg/")) return realFetch(url, init);
  assert.equal(init.headers["x-client-id"], "TEST_APP");
  assert.equal(init.headers["x-api-version"], "2023-08-01");
  const path = u.slice("https://sandbox.cashfree.com/pg".length);
  if (path === "/orders" && init.method === "POST") {
    const body = JSON.parse(init.body);
    created++;
    const order = { ...body, order_status: "ACTIVE", payment_session_id: `session_${body.order_id}` };
    orders.set(body.order_id, order);
    return Response.json(order);
  }
  const m = path.match(/^\/orders\/(.+)$/);
  if (m && orders.has(decodeURIComponent(m[1]))) return Response.json(orders.get(decodeURIComponent(m[1])));
  return Response.json({ message: "order not found" }, { status: 404 });
};

async function call(method, route, { body, cookie, headers = {} } = {}) {
  const h = { host: HOST, ...headers };
  if (body !== undefined && !h["content-type"]) h["content-type"] = "application/json";
  if (cookie) h.cookie = cookie;
  const req = new Request(`https://${HOST}/api/${route}`, {
    method, headers: h, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const res = await handleApi(req, signupEnv(route), { waitUntil: p => p.catch(() => {}) }, route.split("?")[0]);
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null, cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
}

function signedWebhook(event, secret = env.CASHFREE_WEBHOOK_SECRET) {
  const raw = JSON.stringify(event);
  const ts = String(Date.now());
  const sig = createHmac("sha256", secret).update(ts + raw).digest("base64");
  return call("POST", "webhook/cashfree", { body: raw, headers: { "x-webhook-signature": sig, "x-webhook-timestamp": ts } });
}
const paidEvent = orderId => ({ type: "PAYMENT_SUCCESS_WEBHOOK", data: { order: { order_id: orderId }, payment: { payment_status: "SUCCESS" } } });

let priya, ravi;
before(async () => {
  priya = (await call("POST", "auth/signup", { body: { name: "Priya", email: "priya@example.com", password: "priya password" } })).cookie;
  ravi = (await call("POST", "auth/signup", { body: { name: "Test User", email: "ravi@example.com", password: "ravi password" } })).cookie;
  await call("PATCH", "me", { cookie: priya, body: { name: "Priya", whatsapp: "+91 98765 43210" } });
});

test("config advertises $10 and says Cashfree charges ₹849", async () => {
  const { data } = await call("GET", "config");
  assert.deepEqual(data.cashfree, { mode: "sandbox" });
  assert.equal(data.currency, "USD");
  assert.equal(data.plans["180day"].price, 1000);
  assert.equal(data.plans["180day"].cashfree_price, 84900);
  assert.deepEqual(Object.keys(data.payment_links), ["180day"], "Lifetime isn't sold any more");
});

test("checkout needs a login and a paid plan name", async () => {
  assert.equal((await call("POST", "checkout", { body: { plan: "180day" } })).status, 401);
  assert.equal((await call("POST", "checkout", { cookie: priya, body: { plan: "free" } })).status, 400);
});

let orderId;
test("checkout charges the advertised price without being given the code, and reuses the order on a retry", async () => {
  const r = await call("POST", "checkout", { cookie: priya, body: { plan: "180day" } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.mode, "sandbox");
  orderId = r.data.order_id;
  assert.match(orderId, /^hr_[0-9a-f]{32}$/);
  assert.equal(r.data.payment_session_id, `session_${orderId}`);

  const sent = orders.get(orderId);
  assert.equal(sent.order_amount, NOW_PAISE / 100);
  assert.equal(sent.order_currency, "INR");
  assert.equal(sent.customer_details.customer_email, "priya@example.com");
  assert.equal(sent.customer_details.customer_phone, "9876543210");
  assert.equal(sent.order_meta.return_url, `https://${HOST}/payment?order_id={order_id}`);
  assert.equal(sent.order_meta.notify_url, `https://${HOST}/api/webhook/cashfree`);
  assert.equal(sent.order_tags.plan, "180day");

  const again = await call("POST", "checkout", { cookie: priya, body: { plan: "180day" } });
  assert.equal(again.data.order_id, orderId, "double-click reuses the open order");
  assert.equal(created, 1);
});

test("an unpaid order changes nothing", async () => {
  const r = await call("GET", `checkout/${orderId}`, { cookie: priya });
  assert.equal(r.data.status, "pending");
  assert.equal(r.data.amount, NOW_PAISE);
  assert.equal(r.data.user.plan_active, "free");
  assert.equal((await call("GET", `checkout/${orderId}`, { cookie: ravi })).status, 404, "other users can't see it");
});

test("forged webhooks are rejected", async () => {
  orders.get(orderId).order_status = "PAID";
  assert.equal((await signedWebhook(paidEvent(orderId), "wrong secret")).status, 401);
  const unsigned = await call("POST", "webhook/cashfree", { body: JSON.stringify(paidEvent(orderId)) });
  assert.equal(unsigned.status, 401);
  const me = await call("GET", "me", { cookie: priya });
  assert.equal(me.data.user.plan_active, "free");
});

test("a verified webhook grants the plan once, even when repeated", async () => {
  const r = await signedWebhook(paidEvent(orderId));
  assert.equal(r.status, 200);
  assert.equal(r.data.status, "paid");
  await signedWebhook(paidEvent(orderId));                       // Cashfree retry
  await call("GET", `checkout/${orderId}`, { cookie: priya });   // return page polling at the same time
  const { user } = (await call("GET", "me", { cookie: priya })).data;
  assert.equal(user.plan_active, "180day");
  const days = (new Date(user.plan_expires_at) - Date.now()) / 864e5;
  assert.ok(days > 179 && days < 181, `granted once, not stacked: ${days} days`);
});

test("Lifetime can't be bought any more", async () => {
  const r = await call("POST", "checkout", { cookie: ravi, body: { plan: "lifetime" } });
  assert.equal(r.status, 400);
  assert.equal(created, 1, "no Cashfree order was created");
});

test("a webhook can't be believed over Cashfree's API", async () => {
  const r = await call("POST", "checkout", { cookie: ravi, body: { plan: "180day" } });
  assert.equal(orders.get(r.data.order_id).order_amount, NOW_PAISE / 100);
  // Signed event says paid, but the API still shows the order ACTIVE.
  assert.equal((await signedWebhook(paidEvent(r.data.order_id))).data.status, "pending");
  // Paid, but for the wrong amount.
  Object.assign(orders.get(r.data.order_id), { order_status: "PAID", order_amount: 1 });
  assert.equal((await signedWebhook(paidEvent(r.data.order_id))).data.status, "pending");
  assert.equal((await call("GET", "me", { cookie: ravi })).data.user.plan_active, "free");
  // Correct amount: the pass is granted.
  orders.get(r.data.order_id).order_amount = NOW_PAISE / 100;
  assert.equal((await call("GET", `checkout/${r.data.order_id}`, { cookie: ravi })).data.user.plan_active, "180day");
});

test("a partial refund leaves access alone", async () => {
  await signedWebhook({ type: "REFUND_STATUS_WEBHOOK", data: { refund: { order_id: orderId, refund_status: "SUCCESS", refund_amount: 200 } } });
  assert.equal((await env.DB.prepare("SELECT status FROM payments WHERE provider_ref = ?").bind(orderId).first()).status, "paid");
  assert.equal((await call("GET", "me", { cookie: priya })).data.user.plan_active, "180day");
});

test("a full refund takes the payment out of revenue and the plan away", async () => {
  await signedWebhook({ type: "REFUND_STATUS_WEBHOOK", data: { refund: { order_id: orderId, refund_status: "SUCCESS", refund_amount: NOW_PAISE / 100 } } });
  const row = await env.DB.prepare("SELECT status FROM payments WHERE provider_ref = ?").bind(orderId).first();
  assert.equal(row.status, "refunded");
  const paid = await env.DB.prepare("SELECT SUM(amount) AS n FROM payments WHERE status = 'paid'").first();
  assert.equal(paid.n, NOW_PAISE, "only Ravi's payment counts");
  assert.equal((await call("GET", "me", { cookie: priya })).data.user.plan_active, "free", "the refunded 180 days are gone");
  // Replaying the same refund webhook changes nothing.
  await signedWebhook({ type: "REFUND_STATUS_WEBHOOK", data: { refund: { order_id: orderId, refund_status: "SUCCESS", refund_amount: NOW_PAISE / 100 } } });
  assert.equal((await call("GET", "me", { cookie: priya })).data.user.plan_active, "free");
});

test("an existing Lifetime customer's full refund still returns the account to Free", async () => {
  // Lifetime was sold before; those buyers keep it, and refunds for those orders still work.
  const id = crypto.randomUUID(), now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO users (id, email, plan, email_verified_at, created_at, updated_at) VALUES (?, 'founder@example.com', 'lifetime', ?, ?, ?)`)
    .bind(id, now, now, now).run();
  await env.DB.prepare(`INSERT INTO payments (id, user_id, email, provider, provider_ref, plan, amount, currency, status, created_at)
    VALUES (?, ?, 'founder@example.com', 'cashfree', 'hr_old_lifetime', 'lifetime', 414900, 'INR', 'paid', ?)`).bind(crypto.randomUUID(), id, now).run();
  await signedWebhook({ type: "REFUND_STATUS_WEBHOOK", data: { refund: { order_id: "hr_old_lifetime", refund_status: "SUCCESS", refund_amount: 4149 } } });
  assert.equal((await env.DB.prepare("SELECT plan FROM users WHERE id = ?").bind(id).first()).plan, "free");
});

test("the daily job settles a paid order whose webhook never arrived, once", async () => {
  const { runDaily } = await import("../lib/core.js");
  const late = (await call("POST", "auth/signup", { body: { name: "Test User", email: "late@example.com", password: "late password" } })).cookie;
  const r = await call("POST", "checkout", { cookie: late, body: { plan: "180day" } });
  // The buyer pays and closes the tab: no return page, no webhook.
  orders.get(r.data.order_id).order_status = "PAID";
  assert.equal((await call("GET", "me", { cookie: late })).data.user.plan_active, "free");

  const first = await runDaily(env);
  assert.equal(first.cashfree_settled, 1);
  assert.equal((await call("GET", "me", { cookie: late })).data.user.plan_active, "180day");
  const second = await runDaily(env);
  assert.equal(second.cashfree_settled, 0, "nothing left to settle; the plan isn't extended twice");
});

test("the public launch offer is advertised only until the code expires", async () => {
  const { publicOffer, COUPON_CONFIG } = await import("../lib/plans.js");
  const launch = COUPON_CONFIG.find(c => c.code === "LAUNCH70");
  const before = new Date(Date.parse(launch.expires_at) - 864e5).toISOString();
  const after = new Date(Date.parse(launch.expires_at) + 1000).toISOString();
  assert.deepEqual(publicOffer(before), { code: "LAUNCH70", plan: "180day", discount_pct: 70, base_paise: 84900, price_paise: 25470, ends_at: launch.expires_at, currency: "INR", next_paise: 84900 });
  assert.equal(publicOffer(after), null, "an expired code is never shown");
  const { data } = await call("GET", "config");
  assert.deepEqual(data.offer, publicOffer(), "config sends whatever is valid right now");
});

test("a coupon order charges the discounted price and the return page reports what was paid", async (t) => {
  const { publicOffer } = await import("../lib/plans.js");
  const offer = publicOffer();
  if (!offer) return t.skip("no public offer is running");
  const buyer = (await call("POST", "auth/signup", { body: { name: "Test User", email: "offer@example.com", password: "offer password" } })).cookie;
  const r = await call("POST", "checkout", { cookie: buyer, body: { plan: "180day", coupon_code: offer.code.toLowerCase() } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(orders.get(r.data.order_id).order_amount, offer.price_paise / 100, "₹254.70, not rounded");
  orders.get(r.data.order_id).order_status = "PAID";
  const s = await call("GET", `checkout/${r.data.order_id}`, { cookie: buyer });
  assert.equal(s.data.status, "paid");
  assert.equal(s.data.amount, offer.price_paise, "analytics gets the real amount, not ₹849");
  assert.equal(s.data.currency, "INR");
});

test("visitors outside India are charged in dollars only once CASHFREE_USD=1", async () => {
  const us = { "x-vercel-ip-country": "US" };
  const buyer = (await call("POST", "auth/signup", { body: { name: "Test User", email: "usd@example.com", password: "usd password" } })).cookie;
  // Off (default): rupees for everyone, as before.
  assert.deepEqual((await call("GET", "config", { headers: us })).data.price, { currency: "INR", amount: 84900 });
  // Shown in rupees in India and in dollars elsewhere, the launch price too.
  const shownIn = async country => { const c = (await call("GET", "config", country ? { headers: { "x-vercel-ip-country": country } } : {})).data; return [c.display.currency, c.offer_display?.currency ?? c.display.currency]; };
  assert.deepEqual(await shownIn("US"), ["USD", "USD"]);
  assert.deepEqual(await shownIn("IN"), ["INR", "INR"]);
  const home = (await call("GET", "config", { headers: { "x-vercel-ip-country": "IN" } })).data;
  assert.deepEqual(home.display, home.price, "India sees exactly what it is charged");
  assert.deepEqual(home.dfy_display, home.dfy_price);
  assert.equal((await call("GET", "config", { headers: { "x-vercel-ip-country": "IN" } })).data.price.currency, "INR", "India still pays in rupees");
  assert.deepEqual(await shownIn(null), ["USD", "USD"], "country unknown: dollars");
  env.CASHFREE_USD = "1";
  try {
    assert.deepEqual((await call("GET", "config", { headers: us })).data.price, { currency: "USD", amount: 1000 });
    assert.deepEqual((await call("GET", "config", { headers: { "x-vercel-ip-country": "IN" } })).data.price, { currency: "INR", amount: 84900 }, "India stays in rupees");
    const cfg = (await call("GET", "config", { headers: us })).data;
    if (cfg.offer) assert.equal(cfg.offer.currency, "USD");
    const r = await call("POST", "checkout", { cookie: buyer, body: { plan: "180day" }, headers: us });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.currency, "USD");
    const sent = orders.get(r.data.order_id);
    assert.deepEqual([sent.order_amount, sent.order_currency], [todays(1000, "USD") / 100, "USD"]);
    // Paid in dollars: the plan is granted after Cashfree confirms the amount and currency.
    sent.order_status = "PAID";
    const s = await call("GET", `checkout/${r.data.order_id}`, { cookie: buyer });
    assert.equal(s.data.status, "paid");
    assert.equal(s.data.currency, "USD");
    // A coupon is priced in the visitor's currency too.
    const c = await call("GET", "coupon?code=LAUNCH70&plan=180day", { headers: us });
    if (c.status === 200) assert.deepEqual([c.data.currency, c.data.final_amount_paise], ["USD", 300]);
  } finally { delete env.CASHFREE_USD; }
});

test("prices come from one place and every page token is known", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const { fillPrices, PRICE_TOKENS } = await import("../lib/plans.js");
  assert.equal(PRICE_TOKENS.P180_INR, "₹849");
  assert.equal(PRICE_TOKENS.P180_USD, "$10");
  for (const f of [...readdirSync(".").filter(f => /\.(html|txt)$/.test(f)), "assets/support.js"]) {
    const text = readFileSync(f, "utf8");
    assert.doesNotMatch(fillPrices(text), /\{\{P180/, `${f} has an unknown price token`);
    if (f !== "admin.html") assert.doesNotMatch(text, /₹849/, `${f} hard-codes the price; use {{P180_INR}}`);
  }
});

test("PRICE_DISPLAY=INR shows rupees on the pages again", async () => {
  const { execFileSync } = await import("node:child_process");
  const tokens = at => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e",
    `Date.now = () => ${Date.parse(at)};
     const D = Date; globalThis.Date = class extends D { constructor(...a) { a.length ? super(...a) : super(D.now()); } };
     const m = await import(${JSON.stringify(new URL("../lib/plans.js", import.meta.url).href)}); console.log(JSON.stringify(m.PRICE_TOKENS))`],
    { env: { ...process.env, PRICE_DISPLAY: "INR", PRICE_180DAY_USD: "5", PRICE_180DAY_INR: "475" } }).toString());
  const t = tokens("2026-12-30T00:00:00Z");
  assert.equal(t.P180, "₹475");
  assert.equal(t.P180_CUR, "INR");
  assert.equal(t.P180_NUM, "475");
  assert.equal(t.P180_ALT, "about $1.50 outside India", "the launch price while the offer lasts");
  assert.equal(tokens("2027-01-02T00:00:00Z").P180_ALT, "about $5 outside India", "the full price once it has ended");
  assert.equal(t.P180_FREE, "₹0");
  assert.equal(t.P180_PAISE, "47500", "what Cashfree charges in India");
});

const defaultTokens = async (at, extra = {}) => {
  const { execFileSync } = await import("node:child_process");
  const env = { ...process.env, ...extra };
  delete env.PRICE_180DAY_USD; delete env.PRICE_180DAY_INR; delete env.PRICE_DISPLAY;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e",
    `const D = Date, t = D.parse(${JSON.stringify(at)});
     globalThis.Date = class extends D { constructor(...a) { a.length ? super(...a) : super(t); } static now() { return t; } };
     const m = await import(${JSON.stringify(new URL("../lib/plans.js", import.meta.url).href)});
     console.log(JSON.stringify({ t: m.PRICE_TOKENS, plan: m.PLANS["180day"], inr: m.publicOffer(), usd: m.publicOffer(undefined, "USD"),
       shown: m.planPrice("180day", "USD", "INR"), shownNext: m.publicOffer(undefined, "USD", "INR")?.next_paise }))`],
    { env }).toString();
  return JSON.parse(out);
};

test("while the launch offer runs, pages show dollars and what a buyer pays today", async () => {
  const { t, plan, inr, usd } = await defaultTokens("2026-12-25T00:00:00Z");
  assert.equal(t.P180, "$30");
  assert.equal(t.P180_NOW, "$9");
  assert.equal(t.P180_DAY, "$0.06");
  assert.equal(t.P180_CUR, "USD");
  assert.equal(t.P180_ALT, "charged in Indian rupees at checkout");
  assert.equal(t.P180_TERMS, "$9 until 31 Dec 2026, then $12");
  assert.equal(t.P180_LD, '"price": "9", "priceCurrency": "USD", "priceValidUntil": "2026-12-31"');
  assert.equal(t.P180_DFY, "$59");
  assert.deepEqual([plan.price, plan.cashfree_price], [3000, 254900]);
  assert.deepEqual([inr.price_paise, usd.price_paise], [76470, 900]);
  assert.deepEqual([inr.next_paise, usd.next_paise], [99900, 3000], "pages say what it costs when the offer ends");
});

test("from 1 January the pass is a plain ₹999 ($12) with no offer", async () => {
  const { t, plan, inr } = await defaultTokens("2027-01-01T00:00:00Z");
  assert.equal(t.P180, "$12");
  assert.equal(t.P180_NOW, "$12");
  assert.equal(t.P180_TERMS, "$12");
  assert.equal(t.P180_DAY, "$0.07");
  assert.equal(t.P180_ALT, "charged in Indian rupees at checkout");
  assert.equal(t.P180_LD, '"price": "12", "priceCurrency": "USD"');
  assert.deepEqual([plan.price, plan.cashfree_price, inr], [3000, 99900, null]);
});

test("with dollar payments on, buyers outside India see $30 after the launch and India keeps ₹999 ($12)", async () => {
  const dodo = { DODO_PAYMENTS_API_KEY: "k", DODO_PRODUCT_180DAY: "p" };
  const now = await defaultTokens("2026-12-25T00:00:00Z", dodo);
  assert.equal(now.t.P180_NOW, "$9");
  assert.equal(now.t.P180_TERMS, "$9 until 31 Dec 2026, then $30 (in India ₹764.70, then ₹999)");
  assert.equal(now.shownNext, 1200, "visitors in India are told $12, the rupee price in dollars");
  const later = await defaultTokens("2027-01-01T00:00:00Z", dodo);
  assert.equal(later.t.P180_NOW, "$30");
  assert.equal(later.t.P180_TERMS, "$30 (₹999 in India)");
  assert.equal(later.t.P180_ALT, "₹999 in India");
  assert.equal(later.t.P180_LD, '"price": "30", "priceCurrency": "USD"');
  assert.deepEqual([later.plan.price, later.plan.cashfree_price, later.shown], [3000, 99900, 1200]);
});

test("\"We do it for you\" is ₹4,999 after the work is agreed, includes the pass, and a refund takes it back", async (t) => {
  const mails = [], before = globalThis.fetch;
  globalThis.fetch = async (url, init) => String(url) === "https://api.resend.com/emails"
    ? (mails.push(JSON.parse(init.body)), Response.json({ id: "em_1" })) : before(url, init);
  env.RESEND_API_KEY = "re_test";
  t.after(() => { globalThis.fetch = before; delete env.RESEND_API_KEY; });
  const cookie = (await call("POST", "auth/signup", { body: { name: "Test User", email: "clinic@example.com", password: "clinic password" } })).cookie;
  const buy = body => call("POST", "checkout", { cookie, body: { plan: "dfy", ...body }, headers: { "x-vercel-ip-country": "US" } });
  const me = async () => (await call("GET", "me", { cookie })).data.user;

  assert.deepEqual((await call("GET", "config")).data.dfy_price, { currency: "INR", amount: 499900 });
  assert.equal((await buy()).status, 400, "not before the work is agreed");
  assert.equal((await buy({ agreed: "yes" })).status, 400);
  assert.equal((await buy({ agreed: true, coupon_code: "LAUNCH70" })).status, 400, "the pass's coupon isn't for this");

  // Rupees through Cashfree wherever the client is, even when dollar payments are on for the pass.
  Object.assign(env, { DODO_PAYMENTS_API_KEY: "k", DODO_PRODUCT_180DAY: "p" });
  const r = await buy({ agreed: true });
  delete env.DODO_PAYMENTS_API_KEY; delete env.DODO_PRODUCT_180DAY;
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const order = orders.get(r.data.order_id);
  assert.equal(order.order_amount, 4999, "the launch offer doesn't apply");
  assert.equal(order.order_currency, "INR");
  assert.equal(order.order_note, "HeyRanks We do it for you");
  assert.equal((await me()).plan_active, "free");

  order.order_status = "PAID";
  await signedWebhook(paidEvent(r.data.order_id));
  await signedWebhook(paidEvent(r.data.order_id));
  const user = await me(), days = (new Date(user.plan_expires_at) - Date.now()) / 864e5;
  assert.equal(user.plan_active, "180day");
  assert.ok(days > 179 && days < 181, `granted once: ${days} days`);
  assert.equal((await call("GET", `checkout/${r.data.order_id}`, { cookie })).data.plan, "dfy");
  await new Promise(done => setTimeout(done, 50));
  const receipts = mails.filter(m => /received your payment/.test(m.subject));
  assert.equal(receipts.length, 1, "one receipt");
  assert.match(receipts[0].html, /₹4,999/);
  assert.match(receipts[0].html, /within 7 days/);

  await signedWebhook({ type: "REFUND_STATUS_WEBHOOK", data: { refund: { order_id: r.data.order_id, refund_status: "SUCCESS", refund_amount: 4999 } } });
  assert.equal((await me()).plan_active, "free");
});
