/**
 * Daily check of paying customers' sites, run by the daily cron (lib/core.js runDaily). Per site per day:
 * the homepage, robots.txt and llms.txt (three light requests, through fetchPublic so the same
 * public-address rules apply as for every other request to a customer's site).
 *
 * Up / down: "up" means the web server answered with anything below 500. A 403 from bot protection is
 * up: the site is there for people, it just doesn't want robots. Down is no answer (DNS, TLS, timeout,
 * refused) or a 5xx, confirmed by a second try a few seconds later so one dropped request doesn't send
 * a false alarm.
 *
 * While the site is up we also record what AI assistants need: how fast the homepage loaded, whether
 * robots.txt lets the AI crawlers in, whether llms.txt is live, and whether the homepage carries business
 * details (schema.org JSON-LD). When one of those was working yesterday and isn't today ("a fix went
 * missing"), the owner gets an email. A request that fails counts as "unknown", never as missing.
 */
import { fetchPublic } from "./net.js";
import { parseRobots, robotsAllows } from "./crawler.js";
import { AI_BOTS } from "./analysis.js";

const TIMEOUT_MS = 10_000;
const EXTRA_TIMEOUT_MS = 8_000;
const RETRY_AFTER_MS = 3_000;
/** The crawlers checked before checks recorded their own list (bots_checked). */
const BOTS_BEFORE = ["OAI-SearchBot", "Google-Extended", "PerplexityBot"];

const isDown = r => r.status === 0 || r.status >= 500;
const looksLikeHtml = t => /^\s*(<!doctype|<html|<head|<body)/i.test(t || "");

/** What AI assistants need from the homepage, robots.txt and llms.txt. null = couldn't tell this time. */
async function readiness(origin, home, fetchImpl) {
  const schema = home.ok && home.text ? /<script[^>]+type\s*=\s*["']?application\/ld\+json/i.test(home.text) : null;
  const [robots, llms] = await Promise.all([
    fetchImpl(`${origin}/robots.txt`, EXTRA_TIMEOUT_MS, { method: "GET", readBody: true }).catch(() => ({ status: 0 })),
    fetchImpl(`${origin}/llms.txt`, EXTRA_TIMEOUT_MS, { method: "GET", readBody: true }).catch(() => ({ status: 0 })),
  ]);
  let bots_blocked = null;
  if (robots.status === 200 && !looksLikeHtml(robots.text)) bots_blocked = AI_BOTS.filter(b => !robotsAllows(parseRobots(robots.text || ""), b, "/"));
  else if (robots.status === 404 || robots.status === 410 || (robots.status === 200 && looksLikeHtml(robots.text))) bots_blocked = []; // no robots.txt: everyone may crawl
  const llmsLive = llms.status === 200 ? !!(llms.text || "").trim() && !looksLikeHtml(llms.text)
    : llms.status >= 400 && llms.status < 500 ? false : null;
  return { schema, bots_blocked, bots_checked: AI_BOTS, llms: llmsLive };
}

/** { up, status, ms, error, url, details }. `fetchImpl` and `wait` are swappable for tests. */
export async function checkUp(hostname, { fetchImpl = fetchPublic, wait = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const once = async url => {
    const t = Date.now();
    const r = await fetchImpl(url, TIMEOUT_MS, { method: "GET", readBody: true });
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
  const up = !isDown(res.r);
  let details = null;
  if (up) {
    let origin;
    try { origin = new URL(res.r.finalUrl || res.url).origin; } catch { origin = new URL(res.url).origin; }
    details = { ms: res.ms, ...(await readiness(origin, res.r, fetchImpl)) };
  }
  return { up, status: res.r.status || null, ms: res.ms, error: up ? null : res.r.error || `http-${res.r.status}`, url: res.url, details };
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

/** What worked at the previous check and doesn't now. Unknowns (null) never count. */
export function lostSince(prev, cur) {
  if (!prev || !cur) return [];
  const lost = [];
  if (prev.llms === true && cur.llms === false) lost.push("Your llms.txt file is gone (it was live at the previous check).");
  if (prev.schema === true && cur.schema === false) lost.push("The business details (schema.org JSON-LD) on your homepage are gone.");
  if (Array.isArray(prev.bots_blocked) && Array.isArray(cur.bots_blocked)) {
    const known = prev.bots_checked || BOTS_BEFORE; // a crawler we've only just started checking isn't "newly blocked"
    const newly = cur.bots_blocked.filter(b => known.includes(b) && !prev.bots_blocked.includes(b));
    if (newly.length) lost.push(`robots.txt now blocks ${newly.join(", ")}, so ${newly.length === 1 ? "that AI assistant" : "those AI assistants"} can't read your site.`);
  }
  return lost;
}

/**
 * Checks every active paying site that hasn't been checked today. `notify(site, check, change, lost)` is
 * called when a site goes down ("down"), comes back ("up"), or loses something it had ("lost"), never twice
 * for the same day. Stops starting new checks after `budgetMs`; whatever is left is checked tomorrow.
 */
export async function runUptimeChecks(db, { notify = async () => {}, fetchImpl, wait, now = new Date(), budgetMs = 45_000, concurrency = 6 } = {}) {
  const started = Date.now();
  const nowIso = now.toISOString();
  const today = nowIso.slice(0, 10);
  const { results: sites } = await db.prepare(`
    SELECT s.id, s.hostname, s.user_id, u.email FROM sites s JOIN users u ON u.id = s.user_id
    WHERE s.status = 'active' AND u.status = 'active' AND u.role != 'demo'
      AND (u.plan = 'lifetime' OR (u.plan IN ('180day', 'pro', 'agency') AND u.plan_expires_at > ?))
      AND NOT EXISTS (SELECT 1 FROM uptime_checks c WHERE c.site_id = s.id AND c.day = ?)`).bind(nowIso, today).all();

  let checked = 0, down = 0, next = 0;
  const worker = async () => {
    while (next < sites.length && Date.now() - started < budgetMs) {
      const site = sites[next++];
      try {
        const c = await checkUp(site.hostname, { fetchImpl, wait });
        const prev = await db.prepare("SELECT up, details FROM uptime_checks WHERE site_id = ? AND day < ? ORDER BY day DESC LIMIT 1").bind(site.id, today).first();
        const res = await db.prepare(`INSERT OR IGNORE INTO uptime_checks (site_id, day, up, status, ms, error, details, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(site.id, today, c.up ? 1 : 0, c.status, c.ms, c.error, c.details ? JSON.stringify(c.details) : null, nowIso).run();
        checked++;
        if (!c.up) down++;
        if (!res.meta?.changes) continue; // another run checked it at the same moment and owns the alert
        const wasUp = prev ? !!prev.up : true;
        let change = wasUp !== c.up ? (c.up ? "up" : "down") : null, lost = [];
        if (!change && c.up && prev?.up) {
          try { lost = lostSince(JSON.parse(prev.details || "null"), c.details); } catch { lost = []; }
          if (lost.length) change = "lost";
        }
        if (change) await notify(site, c, change, lost).catch(err => console.error(`[uptime] alert for ${site.hostname} failed`, err));
      } catch (err) {
        console.error(`[uptime] check of ${site.hostname} failed`, err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, sites.length) }, worker));
  return { uptime_checked: checked, uptime_down: down, uptime_left: sites.length - checked };
}
