/**
 * How often a website can be checked for free.
 *   Visitor:       the first check is open; another of the same website within 7 days asks for a contact (lib/api.js).
 *   Free account:  3 checks a calendar month, for its website. Before the email is confirmed: one.
 *   Any website:   3 free checks in 30 days in all, whoever runs them, so a new email address doesn't start again.
 *   Paid plans keep their own daily limit (lib/plans.js). Admins and accounts marked as test have none.
 */
import { effectivePlan, PLANS } from "./plans.js";
import { isAdmin } from "./auth.js";

export const REPEAT_DAYS = 7, SITE_DAYS = 30, SITE_CHECKS = 3;
const DAY = 864e5;
const ago = days => new Date(Date.now() - days * DAY).toISOString();
const day = t => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const PASS = `With the 180-Day Pass you can check your website up to ${PLANS["180day"].rescansPerDay} times a day.`;

export const bareDomain = host => host.toLowerCase().replace(/^www\./, "");
/** A website's two names: with and without www. */
export const siteNames = host => [bareDomain(host), `www.${bareDomain(host)}`];
export const noLimits = (user, env) => isAdmin(user, env) || !!user?.is_test;
export const unmetered = (user, env) => !!user && (noLimits(user, env) || effectivePlan(user) !== "free");

/** Why this website can't be checked free right now, or null. Checks still running count, so they can't be stacked. */
export async function siteLimit(db, host) {
  const now = new Date().toISOString(), names = siteNames(host);
  const { results } = await db.prepare(`SELECT created_at FROM (
      SELECT created_at FROM free_scans WHERE hostname IN (?, ?) AND created_at > ? AND unmetered = 0
        AND (score IS NOT NULL OR ai IS NOT NULL OR created_at > ?)
      UNION ALL
      SELECT c.created_at FROM scans c JOIN sites s ON s.id = c.site_id JOIN users u ON u.id = c.user_id
        WHERE s.hostname IN (?, ?) AND c.created_at > ? AND c.kind IN ('first', 'manual') AND u.role = 'user' AND u.is_test = 0
          AND (u.plan = 'free' OR u.plan_expires_at < ?)
    ) ORDER BY created_at DESC LIMIT ?`)
    .bind(...names, ago(SITE_DAYS), ago(1 / 144), ...names, ago(SITE_DAYS), now, SITE_CHECKS).all();
  if (results.length < SITE_CHECKS) return null;
  const next = Date.parse(results.at(-1).created_at) + SITE_DAYS * DAY;
  return `${bareDomain(host)} has had its ${SITE_CHECKS} free checks for these ${SITE_DAYS} days. The next free one is possible on ${day(next)}. ${PASS}`;
}

/** Why this free account can't run another check right now, or null. */
export async function accountLimit(db, user) {
  const month = new Date(); month.setUTCDate(1); month.setUTCHours(0, 0, 0, 0);
  const since = user.email_verified_at ? month.toISOString() : "";
  const { n } = await db.prepare(`SELECT (SELECT COUNT(*) FROM scans WHERE user_id = ? AND kind IN ('first', 'manual') AND created_at >= ?)
    + (SELECT COUNT(*) FROM free_scans WHERE user_id = ? AND created_at >= ?) AS n`).bind(user.id, since, user.id, since).first();
  if (!user.email_verified_at) return n < 1 ? null : `Please confirm your email first: open the link we sent to ${user.email}. Then you can check your website ${PLANS.free.scansPerMonth} times a month.`;
  if (n < PLANS.free.scansPerMonth) return null;
  return `You've used this month's ${PLANS.free.scansPerMonth} free checks. You get ${PLANS.free.scansPerMonth} more on ${day(new Date(month).setUTCMonth(month.getUTCMonth() + 1))}. ${PASS}`;
}
