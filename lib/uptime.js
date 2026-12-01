/**
 * Daily "is the site up?" check for paying customers' sites, run by the daily cron (lib/core.js runDaily).
 * One light request per site per day (headers only, no body), through fetchPublic so the same
 * public-address rules apply as for every other request to a customer's site.
 *
 * "Up" means the web server answered with anything below 500. A 403 from bot protection is up:
 * the site is there for people, it just doesn't want robots. Down is no answer (DNS, TLS, timeout,
 * refused) or a 5xx, confirmed by a second try a few seconds later so one dropped request doesn't
 * send a false alarm.
 */
import { fetchPublic } from "./net.js";

const TIMEOUT_MS = 10_000;
const RETRY_AFTER_MS = 3_000;

const isDown = r => r.status === 0 || r.status >= 500;

/** { up, status, ms, error, url }. `fetchImpl` and `wait` are swappable for tests. */
export async function checkUp(hostname, { fetchImpl = fetchPublic, wait = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const once = async url => {
    const t = Date.now();
    const r = await fetchImpl(url, TIMEOUT_MS, { method: "GET", readBody: false });
    return { r, ms: Date.now() - t, url };
  };
  let res = await once(`https://${hostname}/`);
  // A site that only works over plain HTTP is still up (the scan reports the missing HTTPS separately).
  if (isDown(res.r) && ["tls", "refused"].includes(res.r.error)) {
    const plain = await once(`http://${hostname}/`);
    if (!isDown(plain.r)) res = plain;
  }
  if (isDown(res.r)) {
    await wait(RETRY_AFTER_MS);
    res = await once(res.url);
  }
  return { up: !isDown(res.r), status: res.r.status || null, ms: res.ms, error: isDown(res.r) ? res.r.error || `http-${res.r.status}` : null, url: res.url };
}

/** Plain-English reason for a failed check, for the dashboard and the alert email. */
export function downReason(error, status) {
  if (status >= 500) return `the server answered with an error (HTTP ${status})`;
  return {
    dns: "the domain name didn't resolve, so the address points nowhere",
    tls: "the secure connection (HTTPS certificate) failed",
    timeout: "it didn't answer within 10 seconds",
    refused: "the server refused the connection",
    private: "the domain points at a private network address",
    "too-many-redirects": "it redirects in a loop",
  }[error] || "it couldn't be reached";
}

/**
 * Checks every active paying site that hasn't been checked today. `notify(site, check, change)` is called
 * when a site goes down ("down") or comes back ("up") compared with its previous check, never twice for
 * the same state. Stops starting new checks after `budgetMs`; whatever is left is checked tomorrow.
 */
export async function runUptimeChecks(db, { notify = async () => {}, fetchImpl, wait, now = new Date(), budgetMs = 45_000, concurrency = 6 } = {}) {
  const started = Date.now();
  const nowIso = now.toISOString();
  const today = nowIso.slice(0, 10);
  const { results: sites } = await db.prepare(`
    SELECT s.id, s.hostname, s.user_id, u.email FROM sites s JOIN users u ON u.id = s.user_id
    WHERE s.status = 'active' AND u.status = 'active' AND u.role != 'demo'
      AND (u.plan = 'lifetime' OR (u.plan = '180day' AND u.plan_expires_at > ?))
      AND NOT EXISTS (SELECT 1 FROM uptime_checks c WHERE c.site_id = s.id AND c.day = ?)`).bind(nowIso, today).all();

  let checked = 0, down = 0, next = 0;
  const worker = async () => {
    while (next < sites.length && Date.now() - started < budgetMs) {
      const site = sites[next++];
      try {
        const c = await checkUp(site.hostname, { fetchImpl, wait });
        const prev = await db.prepare("SELECT up FROM uptime_checks WHERE site_id = ? AND day < ? ORDER BY day DESC LIMIT 1").bind(site.id, today).first();
        const res = await db.prepare(`INSERT OR IGNORE INTO uptime_checks (site_id, day, up, status, ms, error, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .bind(site.id, today, c.up ? 1 : 0, c.status, c.ms, c.error, nowIso).run();
        checked++;
        if (!c.up) down++;
        if (!res.meta?.changes) continue; // another run checked it at the same moment and owns the alert
        const wasUp = prev ? !!prev.up : true;
        if (wasUp !== c.up) await notify(site, c, c.up ? "up" : "down").catch(err => console.error(`[uptime] alert for ${site.hostname} failed`, err));
      } catch (err) {
        console.error(`[uptime] check of ${site.hostname} failed`, err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, sites.length) }, worker));
  return { uptime_checked: checked, uptime_down: down, uptime_left: sites.length - checked };
}
