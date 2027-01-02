/**
 * Partner referrals. An admin gives a partner a code; the partner shares https://www.heyranks.com/?ref=CODE. The browser
 * remembers the code for 60 days (assets/account.js) and sends it with the order (assets/app.js), which keeps it in
 * payments.ref_code. The partner earns a share of each 180-Day Pass the buyer paid for and didn't get refunded.
 * It's due once the 14-day refund period is over. Paying it is done by hand; "Mark as paid" records it here.
 */
import { HttpError, json, readJson, isEmail } from "./http.js";
import { requireAdmin } from "./auth.js";
import { logAdmin } from "./team.js";
import { REFERRAL_PCT } from "./plans.js";

const DUE_DAYS = 15; // a day more than the refund period, so a request on its last day can still be handled first
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const codeOf = v => clean(v, 40).toUpperCase().replace(/[^A-Z0-9_-]/g, "");

/** The partner's code for an order, or null: unknown, switched off, or the partner buying for themselves. */
export async function referralFor(db, code, buyerEmail) {
  code = codeOf(code);
  if (!code) return null;
  const p = await db.prepare("SELECT code, email FROM referral_partners WHERE code = ? AND active = 1").bind(code).first();
  return p && p.email !== String(buyerEmail).toLowerCase() ? p.code : null;
}

const dueBefore = () => new Date(Date.now() - DUE_DAYS * 864e5).toISOString();
const COUNTS = "p.ref_code IS NOT NULL AND p.status = 'paid' AND p.plan = '180day'";
const PAID_AT = "COALESCE(p.applied_at, p.created_at)";

async function list({ request, db, env }) {
  await requireAdmin(db, request, env);
  const [{ results: partners }, { results: sales }] = await Promise.all([
    db.prepare("SELECT * FROM referral_partners ORDER BY created_at DESC").all(),
    db.prepare(`SELECT p.ref_code, p.currency, p.amount, p.ref_pct, p.ref_paid_at, ${PAID_AT} AS at FROM payments p WHERE ${COUNTS}`).all(),
  ]);
  const before = dueBefore();
  return json({ default_pct: REFERRAL_PCT, partners: partners.map(r => {
    const mine = sales.filter(s => s.ref_code === r.code), sum = {};
    for (const s of mine) {
      const c = (sum[s.currency] ??= { waiting: 0, due: 0, paid: 0 });
      c[s.ref_paid_at ? "paid" : s.at <= before ? "due" : "waiting"] += Math.round(s.amount * s.ref_pct / 100);
    }
    return { ...r, active: !!r.active, sales: mine.length, earned: sum };
  }) });
}

async function create({ request, db, env }) {
  const admin = await requireAdmin(db, request, env), body = await readJson(request);
  const name = clean(body.name, 100), email = clean(body.email, 254).toLowerCase(), code = codeOf(body.code), pct = Number(body.pct ?? REFERRAL_PCT);
  if (name.length < 2) throw new HttpError(400, "Please enter the partner's name.");
  if (!isEmail(email)) throw new HttpError(400, "Please enter a valid email address.");
  if (code.length < 3) throw new HttpError(400, "The code needs at least 3 letters or digits.");
  if (!Number.isInteger(pct) || pct < 1 || pct > 50) throw new HttpError(400, "The share must be a whole number from 1 to 50 percent.");
  const { meta } = await db.prepare("INSERT OR IGNORE INTO referral_partners (code, name, email, pct, active, created_at) VALUES (?, ?, ?, ?, 1, ?)")
    .bind(code, name, email, pct, new Date().toISOString()).run();
  if (!meta.changes) throw new HttpError(409, `The code ${code} is already in use.`);
  await logAdmin(db, admin, "Added referral partner", email, `${code}, ${pct}%`);
  return json({ ok: true, code }, 201);
}

/** {active} switches the link off or on; {paid: true} records that everything due now was paid to the partner. */
async function update({ request, db, env, params }) {
  const admin = await requireAdmin(db, request, env), body = await readJson(request), code = codeOf(decodeURIComponent(params[0]));
  const p = await db.prepare("SELECT * FROM referral_partners WHERE code = ?").bind(code).first();
  if (!p) throw new HttpError(404, "Partner not found.");
  if (typeof body.active === "boolean") {
    await db.prepare("UPDATE referral_partners SET active = ? WHERE code = ?").bind(body.active ? 1 : 0, code).run();
    await logAdmin(db, admin, body.active ? "Switched referral link on" : "Switched referral link off", p.email, code);
  }
  if (body.paid === true) {
    const { meta } = await db.prepare(`UPDATE payments AS p SET ref_paid_at = ? WHERE ${COUNTS} AND p.ref_code = ? AND p.ref_paid_at IS NULL AND ${PAID_AT} <= ?`)
      .bind(new Date().toISOString(), code, dueBefore()).run();
    if (!meta.changes) throw new HttpError(400, "Nothing is due to this partner yet.");
    await logAdmin(db, admin, "Recorded referral payout", p.email, `${code}, ${meta.changes} sales`);
  }
  return json({ ok: true });
}

export const REFERRAL_ROUTES = [
  ["GET", /^admin\/referrals$/, list],
  ["POST", /^admin\/referrals$/, create],
  ["PATCH", /^admin\/referrals\/([\w%-]+)$/, update],
];
