/**
 * The team's own accounts, websites and visits, which the admin's numbers leave out unless asked ("Include my own/test
 * data"). An account is ours when it's an admin, marked as a test in Admin → Manage, or has an email on ADMIN_EMAILS or
 * one of our domains. The websites in an account don't decide it: real people try the product on our websites too, and
 * must never be hidden. No personal addresses here: this repository is public.
 */
export const OWN_DOMAINS = ["heyranks.com", "dexosoftsolutions.com", "futuregain.in", "checkmyplot.com", "pixoverstudios.com"];

const quote = s => `'${String(s).replace(/'/g, "''")}'`;
const ownHost = col => `(${OWN_DOMAINS.map(d => `${col} = ${quote(d)} OR ${col} LIKE ${quote(`%.${d}`)}`).join(" OR ")})`;

/**
 * SQL for those numbers. notUser / notPayment: conditions (with AND) for a user id and a payment.
 * visits, events, scans: the table to read from, without our own rows. With include = true nothing is left out.
 */
export function ownData(env, include = false) {
  if (include) return { include, notUser: () => "", notPayment: () => "", visits: "visits", events: "visit_events", scans: "free_scans" };
  const admins = String(env.ADMIN_EMAILS || "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean);
  const ownEmail = col => `(lower(${col}) IN (${admins.map(quote).join(", ") || "''"}) OR ${OWN_DOMAINS.map(d => `lower(${col}) LIKE ${quote(`%@${d}`)}`).join(" OR ")})`;
  const users = `SELECT id FROM users WHERE role IN ('admin', 'ceo') OR is_test = 1 OR ${ownEmail("email")}`;
  // A visit is ours when the same browser logged in to one of our accounts that day or in that session.
  const visitors = `SELECT visitor FROM visits WHERE user_id IN (${users})`;
  const sessions = `SELECT session_id FROM visits WHERE session_id IS NOT NULL AND (user_id IN (${users}) OR visitor IN (${visitors}))`;
  return {
    include, users,
    notUser: col => `AND ${col} NOT IN (${users})`,
    notPayment: (alias = "") => `AND COALESCE(${alias}user_id, '') NOT IN (${users}) AND NOT COALESCE(${ownEmail(`${alias}email`)}, 0)`,
    visits: `(SELECT * FROM visits WHERE visitor NOT IN (${visitors}) AND COALESCE(session_id, '') NOT IN (${sessions}))`,
    events: `(SELECT * FROM visit_events WHERE COALESCE(session_id, '') NOT IN (${sessions}))`,
    // For the public strip on the home page: also without the websites saved in our own accounts.
    publicScans: `(SELECT * FROM free_scans WHERE NOT ${ownHost("hostname")} AND hostname NOT IN (SELECT hostname FROM sites WHERE user_id IN (${users})))`,
    scans: `(SELECT * FROM free_scans WHERE NOT ${ownHost("hostname")})`,
  };
}
