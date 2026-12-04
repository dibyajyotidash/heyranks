/**
 * Plans and granting them. No imports, so both the API (lib/api.js) and the daily job
 * (lib/core.js -> lib/cashfree.js) can use it without circular imports.
 */

/**
 * What each plan includes.
 * `price` is the advertised price in minor units of PRICE_CURRENCY (USD cents: $10 = 1000).
 * `cashfree_price` is what Cashfree actually charges, in INR paise (₹849 = 84900).
 * Currently sold: 180-Day Pass. Pro and Agency are defined but billing not yet wired up.
 * Lifetime is no longer sold; existing Lifetime customers keep it.
 */
export const PLANS = {
  free:     { label: "Free",             sites: 1,  weekly: false, rescansPerDay: 3,  price: 0,    cashfree_price: 0 },
  "180day": { label: "180-Day Pass",     sites: 1,  weekly: true,  rescansPerDay: 10, price: 1000, cashfree_price: 84900, days: 180 },
  pro:      { label: "Pro",              sites: 1,  weekly: true,  rescansPerDay: 10, price: 600,  cashfree_price: 49900, days: 30,
              ai_engines: 4, ai_questions: 15, check_interval_days: 7, wrong_facts: true },
  agency:   { label: "Agency",           sites: 10, weekly: true,  rescansPerDay: 20, price: 3600, cashfree_price: 299900, days: 30,
              extra_site_paise: 19900, white_label: true, ai_engines: 4, ai_questions: 15, check_interval_days: 7, wrong_facts: true },
  lifetime: { label: "Lifetime Founder", sites: 3,  weekly: true,  rescansPerDay: 10 },
};
export const PRICE_CURRENCY = "USD";
export const CASHFREE_CURRENCY = "INR";

/**
 * Config-based coupons (like growth-offers in market_forecast_web). No DB
 * seeding needed — just add an entry here and deploy. The DB coupons table
 * is still checked second for admin-created codes.
 */
export const COUPON_CONFIG = [
  {
    code: "LAUNCH70",
    discount_pct: 70,
    max_uses: 1,       // per user; enforced at checkout by DB payment record
    plan: "180day",
    expires_at: "2026-12-31T23:59:59Z",
    active: true,
    public: true,      // advertised on the site (pricing card, signup, checkout) until it expires
  },
];

/** The coupon the site advertises to everyone, or null once it has expired or been switched off. */
export function publicOffer(now = new Date().toISOString()) {
  const c = COUPON_CONFIG.find(x => x.public && x.active && (!x.expires_at || x.expires_at > now));
  if (!c) return null;
  const base = PLANS[c.plan].cashfree_price;
  return { code: c.code, plan: c.plan, discount_pct: c.discount_pct, base_paise: base,
    price_paise: Math.round(base * (1 - c.discount_pct / 100)), ends_at: c.expires_at };
}

/** The plan a user actually has right now (expired time-boxed plans count as free). */
export function effectivePlan(user, now = new Date().toISOString()) {
  if (user.plan === "lifetime") return "lifetime";
  const timed = ["180day", "pro", "agency"];
  if (timed.includes(user.plan) && user.plan_expires_at && user.plan_expires_at > now) return user.plan;
  return "free";
}

/** Grants a plan. Time-boxed plans stack on an unexpired same-plan; lifetime never downgrades. */
export async function activatePlan(db, userId, plan) {
  const user = await db.prepare("SELECT plan, plan_expires_at FROM users WHERE id = ?").bind(userId).first();
  if (!user) return;
  const now = new Date().toISOString();
  // Coming from Free: reports from the unpaid stretch were never meant to be emailed. Mark them handled so the
  // summary job doesn't send a backlog the moment someone upgrades.
  if (plan !== "free" && effectivePlan(user, now) === "free") {
    await db.prepare("UPDATE reports SET emailed_at = ? WHERE user_id = ? AND emailed_at IS NULL AND period_end <= ?")
      .bind(now, userId, now.slice(0, 10)).run();
  }
  if (plan === "lifetime") {
    await db.prepare("UPDATE users SET plan = 'lifetime', plan_expires_at = NULL, updated_at = ? WHERE id = ?").bind(now, userId).run();
  } else if (PLANS[plan]?.days && user.plan !== "lifetime") {
    const base = user.plan === plan && user.plan_expires_at > now ? new Date(user.plan_expires_at).getTime() : Date.now();
    await db.prepare("UPDATE users SET plan = ?, plan_expires_at = ?, updated_at = ? WHERE id = ?")
      .bind(plan, new Date(base + PLANS[plan].days * 864e5).toISOString(), now, userId).run();
  } else if (plan === "free") {
    await db.prepare("UPDATE users SET plan = 'free', plan_expires_at = NULL, updated_at = ? WHERE id = ?").bind(now, userId).run();
  }
}

/**
 * Takes back what a fully refunded payment granted. Call it after the payment is marked 'refunded'.
 *   180-day pass: its 180 days come off the end date; back to Free if nothing is left.
 *   Lifetime: back to Free, unless another paid Lifetime payment exists. (Days from an older 180-day pass
 *   aren't restored: Lifetime replaced them when it was granted.)
 */
export async function revokePlan(db, userId, plan) {
  const user = await db.prepare("SELECT plan, plan_expires_at FROM users WHERE id = ?").bind(userId).first();
  if (!user) return;
  const now = new Date().toISOString();
  const toFree = () => db.prepare("UPDATE users SET plan = 'free', plan_expires_at = NULL, updated_at = ? WHERE id = ?").bind(now, userId).run();
  if (plan === "lifetime" && user.plan === "lifetime") {
    const other = await db.prepare("SELECT 1 FROM payments WHERE user_id = ? AND plan = 'lifetime' AND status = 'paid' LIMIT 1").bind(userId).first();
    if (!other) await toFree();
  } else if (PLANS[plan]?.days && user.plan === plan && user.plan_expires_at) {
    const end = new Date(user.plan_expires_at).getTime() - PLANS[plan].days * 864e5;
    if (end > Date.now()) {
      await db.prepare("UPDATE users SET plan_expires_at = ?, updated_at = ? WHERE id = ?").bind(new Date(end).toISOString(), now, userId).run();
    } else {
      await toFree();
    }
  }
}
