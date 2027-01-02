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
// The 180-Day Pass price, set in one place. PRICE_180DAY_INR (rupees, e.g. 1999) and PRICE_180DAY_USD (dollars, e.g. 49)
// override the defaults. The build (scripts/build-static.mjs) writes the same numbers into the static pages, so after
// changing either one, redeploy. Payments already made keep the amount that was paid.
const ENV = typeof process !== "undefined" && process.env ? process.env : {};
const minor = (v, fallback) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : fallback; };
// When the launch offer ends the price becomes ₹999 in India (decided 24 Dec 2026) and stays $30 elsewhere (1 Jan 2027). It's worked out on every call, so
// checkout switches by itself; the pages read it from /api/config. Redeploy after the switch to update the text that
// search engines read without running scripts.
export const LAUNCH_ENDS = "2026-12-31T23:59:59Z";
const launched = (now = Date.now()) => now > Date.parse(LAUNCH_ENDS);
const p180Inr = now => minor(ENV.PRICE_180DAY_INR, launched(now) ? 99900 : 254900);
// What a buyer outside India is charged once dollar payments are on.
const p180Usd = () => minor(ENV.PRICE_180DAY_USD, 3000);
// The rupee price in dollars, for the pages: shown to anyone who will be charged in rupees, never charged itself.
const p180InrAsUsd = now => minor(ENV.PRICE_180DAY_USD_INDIA ?? ENV.PRICE_180DAY_USD, launched(now) ? 1200 : 3000);
// Pages are built with dollars and switch to rupees for visitors in India (decided 2 Jan 2027; assets/price.js does it).
// PRICE_DISPLAY=INR builds them with rupees, for where the country isn't known. Checkout always states the exact charge.
export const PRICE_DISPLAY = ENV.PRICE_DISPLAY === "INR" ? "INR" : "USD";
// "We do it for you": the fixes made by us, with the 180-Day Pass included. The list of work is agreed on WhatsApp or email
// first; the client then pays at /checkout?plan=dfy, a page we send them and don't link to. Always charged in rupees,
// through Cashfree. PRICE_DFY_INR and PRICE_DFY_USD override the price; the dollar one is only shown.
const DFY_INR = minor(ENV.PRICE_DFY_INR, 499900);
const DFY_USD = minor(ENV.PRICE_DFY_USD, 5900);

export const PLANS = {
  free:     { label: "Free",             sites: 1,  weekly: false, rescansPerDay: 3, scansPerMonth: 3,  price: 0,    cashfree_price: 0 },
  "180day": { label: "180-Day Pass",     sites: 1,  weekly: true,  rescansPerDay: 10, get price() { return p180Usd(); }, get cashfree_price() { return p180Inr(); }, days: 180 },
  pro:      { label: "Pro",              sites: 1,  weekly: true,  rescansPerDay: 10, price: 600,  cashfree_price: 49900, days: 30,
              ai_engines: 4, ai_questions: 15, check_interval_days: 7, wrong_facts: true },
  agency:   { label: "Agency",           sites: 10, weekly: true,  rescansPerDay: 20, price: 3600, cashfree_price: 299900, days: 30,
              extra_site_paise: 19900, white_label: true, ai_engines: 4, ai_questions: 15, check_interval_days: 7, wrong_facts: true },
  lifetime: { label: "Lifetime Founder", sites: 3,  weekly: true,  rescansPerDay: 10 },
};
/** The plan name on a "we do it for you" payment. It isn't in PLANS: what the account gets is the 180-Day Pass. */
export const DFY_PLAN = "dfy";
export const DFY_LABEL = "We do it for you";
const granted = plan => (plan === DFY_PLAN ? "180day" : plan);

/** The "we do it for you" price in minor units of the given currency. */
export const dfyPrice = currency => (currency === "USD" ? DFY_USD : DFY_INR);
/** What a referral partner earns, as a percentage of what the buyer paid for a 180-Day Pass (lib/referrals.js). */
export const REFERRAL_PCT = 20;
export const PRICE_CURRENCY = "USD";
export const CASHFREE_CURRENCY = "INR";

/** Dodo Payments (lib/dodo.js) takes dollar payments once its key and product id are set. */
export const dodoConfigured = env => !!(env?.DODO_PAYMENTS_API_KEY && env?.DODO_PRODUCT_180DAY);

/**
 * The currency a visitor is charged in. Rupees, unless the visitor is outside India and dollar payments are on: through
 * Dodo Payments, or through Cashfree with CASHFREE_USD=1 (only after it has approved international payments).
 */
export function chargeCurrency(env, country) {
  return (dodoConfigured(env) || env?.CASHFREE_USD === "1") && country && String(country).toUpperCase() !== "IN" ? "USD" : "INR";
}

/**
 * A plan's price in minor units (paise or cents) of the given currency. `charge` is the currency the buyer will pay in:
 * a dollar price shown to someone who pays in rupees is the rupee price in dollars, not the price outside India.
 */
export function planPrice(plan, currency = CASHFREE_CURRENCY, charge = currency) {
  const p = PLANS[plan];
  if (currency === "USD" && charge !== "USD" && plan === "180day") return p180InrAsUsd();
  return currency === "USD" ? p.price : p.cashfree_price;
}

const cents = n => ({ minimumFractionDigits: n % 100 ? 2 : 0, maximumFractionDigits: 2 });
const inrText = paise => `₹${(paise / 100).toLocaleString("en-IN", cents(paise))}`;
const usdText = n => `$${(n / 100).toLocaleString("en-US", cents(n))}`;

/** The price tokens the static pages use ({{P180_INR}} and so on), filled in at build time and by the dev server. */
const SHOW_USD = PRICE_DISPLAY === "USD";
// The next cent up, so "less than $0.06 a day" is true even when the price divides exactly.
const usdDay = n => `$${((Math.floor(n / 180) + 1) / 100).toFixed(2)}`;
const DODO = dodoConfigured(ENV);
// The built pages don't know the visitor's country. They state the price outside India once dollar payments are on, with
// the rupee price beside it where there's room; assets/price.js then fills in the visitor's own price.
const BUILT_CHARGE = chargeCurrency(ENV, "US");
const SHOW_CUR = SHOW_USD ? "USD" : "INR";
const tokenPrice = () => planPrice("180day", SHOW_CUR, BUILT_CHARGE);
const tokenOffer = () => publicOffer(undefined, SHOW_CUR, BUILT_CHARGE);
const inrNow = () => inrText(publicOffer()?.price_paise ?? p180Inr());
const BOTH = SHOW_USD && BUILT_CHARGE === "USD"; // the dollar price is only for buyers outside India: name the rupee price too
const shownText = minorUnits => (SHOW_USD ? usdText : inrText)(minorUnits);
const day = iso => new Date(iso).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
export const PRICE_TOKENS = {
  get P180() { return shownText(tokenPrice()); },          // the full price
  get P180_NUM() { return String(tokenPrice() / 100); },
  P180_CUR: PRICE_DISPLAY,
  get P180_DAY() { const n = tokenOffer()?.price_paise ?? tokenPrice(); return SHOW_USD ? usdDay(n) : `₹${Math.ceil(n / 100 / 180)}`; },
  // What a buyer pays today: the launch price while the offer lasts. Readers without scripts see this one.
  get P180_NOW() { return shownText(tokenOffer()?.price_paise ?? tokenPrice()); },
  // For llms.txt: stays true after the offer ends, even before the next deploy.
  get P180_TERMS() {
    const o = tokenOffer();
    if (!o) return PRICE_TOKENS.P180_BOTH;
    const inr = publicOffer();
    return `${shownText(o.price_paise)} until ${day(o.ends_at)}, then ${shownText(o.next_paise)}${BOTH ? ` (in India ${inrText(inr.price_paise)}, then ${inrText(inr.next_paise)})` : ""}`;
  },
  // For emails and the PDF, which can't tell where the reader is: "$30 (₹999 in India)".
  get P180_BOTH() { return PRICE_TOKENS.P180_NOW + (BOTH ? ` (${inrNow()} in India)` : ""); },
  // JSON-LD: the price today and, while the offer lasts, the day it stops being valid.
  get P180_LD() {
    const o = tokenOffer();
    return `"price": "${(o?.price_paise ?? tokenPrice()) / 100}", "priceCurrency": "${PRICE_DISPLAY}"${o ? `, "priceValidUntil": "${o.ends_at.slice(0, 10)}"` : ""}`;
  },
  // The other currency, said plainly next to the main price.
  get P180_ALT() { return SHOW_USD ? (BOTH ? `${inrNow()} in India` : "charged in Indian rupees at checkout") : `about ${usdText(publicOffer(undefined, "USD")?.price_paise ?? p180Usd())} outside India`; },
  // Who takes the payment and in which currency, for the pricing, terms and privacy pages and the help chat.
  P180_PROVIDER: DODO ? "Cashfree Payments in India and Dodo Payments elsewhere" : "Cashfree Payments",
  P180_PAYTERMS: DODO
    ? "as a one-time payment. In India it's charged in Indian rupees by our payment partner, Cashfree Payments. Elsewhere it's charged in US dollars by Dodo Payments, which sells the pass to you as our authorised reseller and handles any sales tax"
    : "charged in Indian rupees, as a one-time payment processed by our payment partner, Cashfree Payments",
  P180_REF: `${REFERRAL_PCT}%`,
  P180_FREE: SHOW_USD ? "$0" : "₹0",
  P180_DFY: SHOW_USD ? usdText(DFY_USD) : inrText(DFY_INR),  // "we do it for you"
  P180_DFY_INR: inrText(DFY_INR),
  P180_DFY_PAISE: String(DFY_INR),
  get P180_INR() { return inrText(p180Inr()); },
  get P180_USD() { return usdText(p180Usd()); },
  get P180_INR_NUM() { return String(p180Inr() / 100); },
  get P180_PAISE() { return String(p180Inr()); },
};
export const fillPrices = text => String(text).replace(/\{\{(P180(?:_[A-Z_]+)?)\}\}/g, (m, k) => PRICE_TOKENS[k] ?? m);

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
    expires_at: LAUNCH_ENDS,
    active: true,
    public: true,      // advertised on the site (pricing card, signup, checkout) until it expires
  },
];

/** The coupon the site advertises to everyone, or null once it has expired or been switched off. */
// base_paise / price_paise are minor units of `currency` (cents when it's USD); the names predate USD.
export function publicOffer(now = new Date().toISOString(), currency = CASHFREE_CURRENCY, charge = currency) {
  const c = COUPON_CONFIG.find(x => x.public && x.active && (!x.expires_at || x.expires_at > now));
  if (!c) return null;
  const base = planPrice(c.plan, currency, charge), after = Date.parse(c.expires_at) + 1000;
  return { code: c.code, plan: c.plan, discount_pct: c.discount_pct, base_paise: base,
    price_paise: Math.round(base * (1 - c.discount_pct / 100)), ends_at: c.expires_at, currency,
    // What the plan costs the moment the offer ends. Pages say "$9 until 31 Dec, then $30" instead of striking through a
    // full price nobody pays afterwards.
    next_paise: currency !== "USD" ? p180Inr(after) : charge === "USD" ? p180Usd() : p180InrAsUsd(after) };
}

/** The plan a user actually has right now (expired time-boxed plans count as free). */
export function effectivePlan(user, now = new Date().toISOString()) {
  if (user.plan === "lifetime") return "lifetime";
  const timed = ["180day", "pro", "agency"];
  if (timed.includes(user.plan) && user.plan_expires_at && user.plan_expires_at > now) return user.plan;
  return "free";
}

/** How many websites an agency has paid for (users.site_limit, set by an admin) while its plan is active; 1 for everyone else. */
export const paidSites = user => (effectivePlan(user) !== "free" && user.site_limit) || 1;

/** What a user's plan includes. An agency's daily rescans grow with its websites. */
export function planLimits(user) {
  const plan = PLANS[effectivePlan(user)], n = paidSites(user);
  return n > 1 ? { ...plan, sites: n, rescansPerDay: plan.rescansPerDay * n } : plan;
}

/**
 * What's left of the 30-day limit (`cap`, in USD) on paid AI and data calls for this website. Each website an agency paid
 * for adds one `cap` to the account, and no website can use more than one. Other accounts share a single `cap`.
 */
export async function monthlyBudgetLeft(db, site, cap) {
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const [user, spent] = await Promise.all([
    db.prepare("SELECT plan, plan_expires_at, site_limit FROM users WHERE id = ?").bind(site.user_id).first(),
    db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS account, COALESCE(SUM(CASE WHEN site_id = ? THEN cost_usd END), 0) AS site FROM usage_events WHERE user_id = ? AND created_at > ?")
      .bind(site.id, site.user_id, since).first(),
  ]);
  return Math.max(0, Math.min(cap - spent.site, cap * (user ? paidSites(user) : 1) - spent.account));
}

/** Grants a plan. Time-boxed plans stack on an unexpired same-plan; lifetime never downgrades. */
export async function activatePlan(db, userId, plan) {
  plan = granted(plan);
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
  plan = granted(plan);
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
