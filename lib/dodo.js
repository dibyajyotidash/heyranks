/**
 * Dodo Payments client: US dollar payments from buyers outside India. Dodo is the merchant of record, so it takes the
 * card payment and handles the buyer's sales tax. Buyers in India pay through Cashfree (lib/cashfree.js).
 *
 * Env: DODO_PAYMENTS_API_KEY, DODO_PRODUCT_180DAY (the product id, pdt_...), DODO_ENV (test | live),
 *      DODO_WEBHOOK_SECRET (whsec_...). Off until both the key and the product id are set.
 *
 * The product must be a one-time "pay what you want" product in USD with tax-inclusive pricing: each checkout sends
 * today's price from lib/plans.js, and a payment for less than that never grants a plan.
 */

import { activatePlan, dodoConfigured, revokePlan } from "./plans.js";

export { dodoConfigured };

export function dodoMode(env) {
  const v = String(env.DODO_ENV || "test").toLowerCase().trim();
  return v === "live" || v === "production" ? "live" : "test";
}

async function request(env, path, init = {}) {
  const res = await fetch(`https://${dodoMode(env)}.dodopayments.com${path}`, {
    ...init,
    headers: { "content-type": "application/json", authorization: `Bearer ${env.DODO_PAYMENTS_API_KEY}` },
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { message: `Dodo answered ${res.status} with a non-JSON body` }; }
  if (!res.ok) {
    console.error("[dodo] API error", res.status, JSON.stringify(data));
    throw Object.assign(new Error(data.message || `Dodo request failed (${res.status})`), { status: res.status });
  }
  return data;
}

/** Opens a hosted checkout for one 180-Day Pass at `amount` cents. Returns { session_id, checkout_url }. */
export function createCheckout(env, { orderId, amount, email, name, returnUrl, cancelUrl }) {
  return request(env, "/checkouts", {
    method: "POST",
    body: JSON.stringify({
      product_cart: [{ product_id: env.DODO_PRODUCT_180DAY, quantity: 1, amount }],
      customer: { email, name },
      metadata: { order_id: orderId },
      return_url: returnUrl,
      cancel_url: cancelUrl,
      // The site promises this exact dollar amount, so no other currency and no codes on Dodo's page.
      billing_currency: "USD",
      // "Purchasing as a business" fails on Dodo's page when the buyer leaves the tax ID empty, and most buyers have none.
      feature_flags: { allow_currency_selection: false, allow_discount_code: false, allow_tax_id: false },
    }),
  });
}

const getCheckout = (env, id) => request(env, `/checkouts/${encodeURIComponent(id)}`);
export const getPayment = (env, id) => request(env, `/payments/${encodeURIComponent(id)}`);

/** Standard Webhooks signature: base64(HMAC-SHA256(id.timestamp.rawBody)), at most 5 minutes old. */
export async function verifyDodoWebhook(env, raw, headers) {
  const secret = String(env.DODO_WEBHOOK_SECRET || "").trim();
  const id = headers.get("webhook-id"), ts = headers.get("webhook-timestamp"), given = headers.get("webhook-signature");
  if (!secret || !id || !ts || !given || !(Math.abs(Date.now() / 1000 - Number(ts)) <= 300)) return false;
  let bytes;
  try { bytes = Uint8Array.from(atob(secret.replace(/^whsec_/, "")), c => c.charCodeAt(0)); } catch { return false; }
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${id}.${ts}.${raw}`)));
  const expected = btoa(String.fromCharCode(...mac));
  return given.split(" ").some(part => {
    const [version, sig = ""] = part.split(",");
    if (version !== "v1" || sig.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
    return diff === 0;
  });
}

// ─── settlement ──────────────────────────────────────────────────────────────

const SESSION_MS = 25 * 3600e3; // Dodo's checkout sessions last 24 hours

/**
 * Asks Dodo what happened to an order and grants the plan once it's paid. Safe to call any number of times: only the
 * call that flips the payment from 'pending' to 'paid' grants the plan and returns granted: true.
 * `payment` is Dodo's own answer for a payment (from getPayment), when the caller already has it.
 */
export async function settleDodoOrder(db, env, orderId, payment = null) {
  const pay = await db.prepare("SELECT * FROM payments WHERE provider = 'dodo' AND provider_ref = ?").bind(orderId).first();
  if (!pay) return { status: "unknown" };
  const base = { order_id: orderId, plan: pay.plan, user_id: pay.user_id, amount: pay.amount, currency: pay.currency, granted: false };
  if (pay.status !== "pending" || !pay.session_id) return { ...base, status: pay.status };

  if (!payment) {
    const session = await getCheckout(env, pay.session_id);
    if (session.payment_id) payment = await getPayment(env, session.payment_id);
  }
  if (payment?.status === "succeeded") {
    // The total includes tax, so it can be more than our price but never less.
    if (payment.checkout_session_id !== pay.session_id || String(payment.currency).toUpperCase() !== pay.currency || !(Number(payment.total_amount) >= pay.amount)) {
      console.error("[dodo] payment doesn't match the order, plan NOT granted", orderId, payment.payment_id, payment.total_amount, payment.currency, pay.amount);
      return { ...base, status: "pending" };
    }
    const won = await db.prepare("UPDATE payments SET status = 'paid', applied_at = ? WHERE id = ? AND status = 'pending' RETURNING id")
      .bind(new Date().toISOString(), pay.id).first();
    if (won && pay.user_id) await activatePlan(db, pay.user_id, pay.plan);
    return { ...base, status: "paid", granted: !!(won && pay.user_id) };
  }
  if (payment?.status === "failed" || payment?.status === "cancelled") {
    // Not saved as failed: the buyer may still pay on the same checkout page with another card.
    return { ...base, status: "failed" };
  }
  if (!payment && Date.now() - Date.parse(pay.created_at) > SESSION_MS) {
    await db.prepare("UPDATE payments SET status = 'failed' WHERE id = ? AND status = 'pending'").bind(pay.id).run();
    return { ...base, status: "failed" };
  }
  return { ...base, status: "pending" };
}

/** A webhook only says which payment to look at; the payment itself is read from Dodo's API. */
export async function handleDodoEvent(db, env, event) {
  const type = String(event?.type || ""), paymentId = event?.data?.payment_id;
  if (!paymentId || !/^(payment|refund)\./.test(type)) return { status: "ignored" };
  const payment = await getPayment(env, String(paymentId));
  const row = payment.checkout_session_id && await db.prepare("SELECT * FROM payments WHERE provider = 'dodo' AND session_id = ?")
    .bind(payment.checkout_session_id).first();
  if (!row) return { status: "unknown" };
  if (type.startsWith("refund.")) {
    // A full refund takes the access away; a partial refund leaves it.
    if (payment.refund_status !== "full") return { status: row.status };
    const flipped = await db.prepare("UPDATE payments SET status = 'refunded' WHERE id = ? AND status = 'paid' RETURNING id").bind(row.id).first();
    if (flipped && row.user_id) await revokePlan(db, row.user_id, row.plan);
    return { status: flipped ? "refunded" : row.status };
  }
  return settleDodoOrder(db, env, row.provider_ref, payment);
}

/** Daily safety net, like Cashfree's: buyers who paid and closed the tab, and whose webhook never reached us. */
export async function settlePendingDodoOrders(db, env, limit = 50) {
  if (!dodoConfigured(env)) return { checked: 0, granted: [] };
  const { results } = await db.prepare(`SELECT provider_ref FROM payments
    WHERE provider = 'dodo' AND status = 'pending' AND session_id IS NOT NULL AND created_at > ?
    ORDER BY created_at LIMIT ?`).bind(new Date(Date.now() - 7 * 864e5).toISOString(), limit).all();
  const granted = [];
  for (const { provider_ref } of results) {
    try {
      const s = await settleDodoOrder(db, env, provider_ref);
      if (s.granted) granted.push(s);
    } catch (err) {
      console.error("[dodo] daily check failed for", provider_ref, err.message);
    }
  }
  return { checked: results.length, granted };
}
