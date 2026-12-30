/**
 * Visitor analytics (admin → Visitors), modelled on market_forecast_web's /api/analytics.
 * Differences, on purpose:
 *   - No IP address is stored or sent anywhere. "visitor" is a hash of IP + browser + day, so it
 *     counts unique visitors per day and can't be traced back or linked across days.
 *   - Location comes from the host's geo headers (Vercel: x-vercel-ip-*, Cloudflare: request.cf),
 *     not a third-party IP lookup.
 *   - Referrers are kept as host names only (no full URLs with query strings).
 */
import { clientIp } from "./http.js";
import { sha256 } from "./auth.js";
import { ownData } from "./own.js";

// With and without www is the same website.
const bareHost = col => `CASE WHEN ${col} LIKE 'www.%' THEN substr(${col}, 5) ELSE ${col} END`;

const DAY = 864e5;
const EVERYTHING = ownData({}, true);
const SESSION_LIMIT = 100;   // visits listed in the Visitors tab
const EXPORT_LIMIT = 5000;   // visits in the CSV export
const IST_OFFSET_MIN = 330; // traffic-by-hour is shown in India time

/** Bots, crawlers, uptime monitors and headless browsers (from market_forecast_web, plus a few). */
export function isBot(ua) {
  if (!ua) return true;
  return /bot|crawler|spider|crawling|slurp|bingpreview|headless|phantomjs|puppeteer|playwright|selenium|lighthouse|googlebot|adsbot|duckduckbot|baiduspider|yandex|facebookexternalhit|whatsapp|telegrambot|preview|monitor|uptime|pingdom|gtmetrix|httrack|wget|curl|python-requests|axios|node-fetch|java\/|go-http-client/i.test(ua);
}

/** Device / browser / OS from the user agent. Order matters: Edge and Opera also say "Chrome", Chrome also says "Safari". */
export function parseUserAgent(ua = "") {
  const device = /iPad|Tablet/i.test(ua) ? "Tablet" : /Mobile|Android|iPhone/i.test(ua) ? "Mobile" : "Desktop";
  const browser = /Edg\//i.test(ua) ? "Edge" : /OPR\/|Opera/i.test(ua) ? "Opera" : /SamsungBrowser/i.test(ua) ? "Samsung Internet"
    : /Firefox|FxiOS/i.test(ua) ? "Firefox" : /Chrome|CriOS/i.test(ua) ? "Chrome" : /Safari/i.test(ua) ? "Safari" : "Other";
  const os = /Windows/i.test(ua) ? "Windows" : /iPhone|iPad|iOS/i.test(ua) ? "iOS" : /Android/i.test(ua) ? "Android"
    : /Mac OS/i.test(ua) ? "macOS" : /Linux/i.test(ua) ? "Linux" : "Other";
  return { device, browser, os };
}

/** Referring host, or null for direct visits and links from our own site. */
export function referrerHost(referrer, ownHost) {
  try {
    const host = new URL(referrer).hostname.replace(/^www\./, "").toLowerCase();
    const own = String(ownHost || "").replace(/^www\./, "").replace(/:\d+$/, "").toLowerCase();
    return host && host !== own ? host.slice(0, 100) : null;
  } catch {
    return null;
  }
}

/** Approximate location from the hosting platform's headers. Nothing is looked up externally. */
export function geoFromRequest(request) {
  const h = request.headers;
  const dec = v => { try { return v ? decodeURIComponent(v).slice(0, 80) : null; } catch { return null; } };
  const country = h.get("x-vercel-ip-country") || h.get("cf-ipcountry") || request.cf?.country || null;
  return {
    country: country && /^[A-Z]{2}$/.test(country) && country !== "XX" ? country : null,
    region: dec(h.get("x-vercel-ip-country-region")) || request.cf?.region || null,
    city: dec(h.get("x-vercel-ip-city")) || request.cf?.city || null,
  };
}

const clip = (v, n) => (v === undefined || v === null || v === "" ? null : String(v).slice(0, n));

/** Stores one page view. `path` has already been validated by the caller. */
export async function recordVisit(db, request, env, body, path, userId) {
  const ua = request.headers.get("user-agent") || "";
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const visitor = (await sha256(`${day}|${clientIp(request)}|${ua}|${env.ANALYTICS_SALT || "heyranks"}`)).slice(0, 16);
  const { device, browser, os } = parseUserAgent(ua);
  const geo = geoFromRequest(request);
  const sid = /^[A-Za-z0-9_-]{8,40}$/.test(String(body.session_id || "")) ? body.session_id : null;
  const width = Number(body.screen_width);
  await db.prepare(`INSERT INTO visits (at, day, session_id, visitor, path, referrer, utm_source, utm_medium, utm_campaign,
      country, region, city, device, browser, os, screen_width, language, timezone, user_id, pv)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
    now.toISOString(), day, sid, visitor, path, referrerHost(body.referrer, request.headers.get("host")),
    clip(body.utm_source, 100), clip(body.utm_medium, 100), clip(body.utm_campaign, 100),
    geo.country, geo.region, geo.city, device, browser, os,
    Number.isFinite(width) && width > 0 && width < 10000 ? Math.round(width) : null,
    clip(body.language, 20), clip(body.timezone, 60), userId || null, validId(body.pv),
  ).run();
}

const validId = v => (/^[A-Za-z0-9_-]{8,40}$/.test(String(v || "")) ? String(v) : null);
const EVENT_KINDS = new Set(["event", "click", "section", "faq"]);
const MAX_EVENTS_PER_REQUEST = 40;
const MAX_EVENTS_PER_PAGE_VIEW = 200;

/** Strips things that look like contact details out of free text (chat questions), so none are stored. */
export function scrubText(s) {
  return String(s)
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[email]")
    .replace(/\+?\d[\d\s()-]{6,}\d/g, "[number]")
    .replace(/\s+/g, " ").trim();
}

/**
 * Engagement for a page view already recorded by recordVisit: time on screen, scroll depth and what the visitor
 * did there. Sent by assets/track.js as the visitor reads and when they leave. Time and scroll only ever grow.
 */
export async function recordEngagement(db, body, path) {
  const pv = validId(body.pv);
  const sid = validId(body.session_id);
  if (!pv) return;
  const secs = Math.max(0, Math.min(Math.round(Number(body.duration_s) || 0), 3 * 3600));
  const scroll = Math.max(0, Math.min(Math.round(Number(body.scroll_pct) || 0), 100));
  const upd = await db.prepare(`UPDATE visits SET duration_s = MAX(COALESCE(duration_s, 0), ?), scroll_pct = MAX(COALESCE(scroll_pct, 0), ?)
    WHERE pv = ? AND (session_id IS ? OR session_id = ?)`).bind(secs, scroll, pv, sid, sid).run();
  // Activity is only kept for a page view that was really recorded, so nobody can post made-up visits into the admin log.
  if (!upd.meta?.changes) return;

  const now = Date.now();
  const events = (Array.isArray(body.events) ? body.events : []).slice(0, MAX_EVENTS_PER_REQUEST)
    .map(e => ({
      kind: String(e?.k || ""),
      label: scrubText(String(e?.l ?? "")).slice(0, 120),
      // seconds before this request that it happened; clamped so a wrong clock can't move it far
      at: new Date(now - Math.max(0, Math.min(Number(e?.ago) || 0, 3600)) * 1000).toISOString(),
    }))
    .filter(e => EVENT_KINDS.has(e.kind) && e.label);
  if (!events.length) return;
  // The browser sends at most 150 per page view; the cap stops a script from filling the table through one page view.
  const stored = (await db.prepare("SELECT COUNT(*) AS n FROM visit_events WHERE pv = ?").bind(pv).first())?.n || 0;
  const keep = events.slice(0, Math.max(0, MAX_EVENTS_PER_PAGE_VIEW - stored));
  if (!keep.length) return;
  await db.prepare(`INSERT INTO visit_events (at, day, session_id, pv, path, kind, label) VALUES ${keep.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ")}`)
    .bind(...keep.flatMap(e => [e.at, e.at.slice(0, 10), sid, pv, path, e.kind, e.label])).run();
}

// ─── interest scoring ─────────────────────────────────────────────────────────
// Points for what a visit did. Rough on purpose: it sorts visits so the admin reads the promising ones first.
const EVENT_POINTS = {
  purchase: 25, begin_checkout: 10, sign_up: 10, generate_lead: 5, scan_completed: 6, report_download: 6, scan_blocked: 4, ai_check: 5,
  chat_question: 4, chat_open: 2, whatsapp_click: 6, dfy_email_click: 6, support_email_click: 5, dfy_click: 3, partner_cta: 3, survey_answer: 2, tool_llms_txt: 3,
  exit_intent_check: 3, app_install_prompt: 1,
};
const PAGE_POINTS = { "/pricing": 3, "/signup": 4, "/payment": 8, "/business": 2, "/white-label": 2, "/contact": 3, "/login": 1, "/llms-txt-generator": 2 };
const SECTION_POINTS = { pricing: 3, guarantee: 1, compare: 1, faq: 1, contact: 1, partners: 1 };
const TAG_ORDER = ["Paid", "Checkout", "Account", "Free scan", "AI check", "WhatsApp", "Chat", "Agency / business", "Pricing", "Read FAQ", "Survey", "Read 3m+", "Bounced"];

/** The event name of a visit_events 'event' label ("scan_completed · site: x" → "scan_completed"). */
export const eventName = label => String(label).split(" · ")[0];

/**
 * Interest of one visit (browser session) from its pages and events.
 * @returns {{ score: number, level: "hot"|"warm"|"cold", tags: string[], bounced: boolean }}
 */
export function interestOf({ pages = [], events = [], duration_s = 0, email = null }) {
  let score = Math.min(pages.length, 5) + Math.min(Math.floor((duration_s || 0) / 30), 6);
  const tags = new Set();
  const paths = new Set(pages.map(p => p.path));
  for (const p of paths) score += PAGE_POINTS[p] || 0;
  if (pages.some(p => (p.scroll_pct || 0) >= 75)) score += 1;
  let faqs = 0;
  for (const e of events) {
    if (e.kind === "event") {
      const n = eventName(e.label);
      score += EVENT_POINTS[n] || 0;
      if (n === "purchase") tags.add("Paid");
      if (n === "begin_checkout") tags.add("Checkout");
      if (n === "sign_up") tags.add("Account");
      if (n === "scan_completed" || n === "scan_blocked") tags.add("Free scan");
      if (n === "ai_check") tags.add("AI check");
      if (n === "whatsapp_click") tags.add("WhatsApp");
      if (n === "chat_open" || n === "chat_question") tags.add("Chat");
      if (n === "partner_cta") tags.add("Agency / business");
      if (n === "survey_answer") tags.add("Survey");
    } else if (e.kind === "section") {
      score += SECTION_POINTS[e.label] || 0;
      if (e.label === "pricing") tags.add("Pricing");
    } else if (e.kind === "faq") {
      if (faqs++ < 3) score += 1;
      tags.add("Read FAQ");
    } else if (e.kind === "click") score += 0.5;
  }
  if (paths.has("/payment")) tags.add("Checkout");
  if (paths.has("/pricing")) tags.add("Pricing");
  if (paths.has("/business") || paths.has("/white-label")) tags.add("Agency / business");
  if (email) tags.add("Account");
  if ((duration_s || 0) >= 180) tags.add("Read 3m+");
  const bounced = pages.length <= 1 && (duration_s || 0) < 10 && !events.some(e => e.kind === "event" || e.kind === "click");
  if (bounced) tags.add("Bounced");
  score = Math.round(score);
  return { score, level: score >= 15 ? "hot" : score >= 6 ? "warm" : "cold", tags: TAG_ORDER.filter(t => tags.has(t)), bounced };
}

/** The latest visits with their timeline, interest score and tags: what each visitor looked at and did. */
async function sessionList(db, since, limit, own) {
  const all = async (sql, ...a) => (await db.prepare(sql).bind(...a).all()).results;
  const sessions = await all(`SELECT v.session_id, MAX(v.at) AS last_at, MIN(v.at) AS first_at, COUNT(*) AS views,
                group_concat(v.path, ' → ') AS pages, MAX(v.city) AS city, MAX(v.country) AS country,
                MAX(v.device) AS device, MAX(v.browser) AS browser, MAX(v.referrer) AS referrer,
                MAX(v.utm_source) AS utm_source, MAX(u.email) AS email, SUM(v.duration_s) AS duration_s,
                MAX(v.scroll_pct) AS scroll_pct, MAX(v.os) AS os, MAX(v.language) AS language
         FROM (SELECT * FROM ${own.visits} WHERE day >= ? AND session_id IS NOT NULL ORDER BY at) v
         LEFT JOIN users u ON u.id = v.user_id
         GROUP BY v.session_id ORDER BY last_at DESC LIMIT ?`, since, limit);

  // Each recent visit's timeline (pages with time and scroll, and what they did), its interest score and tags.
  const ids = sessions.map(s => s.session_id);
  let pageRows = [], eventRows = [];
  for (let k = 0; k < ids.length; k += 200) {
    const part = ids.slice(k, k + 200), marks = part.map(() => "?").join(", ");
    // Capped per visit, so one abnormal session (a script) can't make this page slow.
    const [pr, er] = await Promise.all([
      all(`SELECT session_id, at, path, duration_s, scroll_pct, pv FROM (
             SELECT session_id, at, path, duration_s, scroll_pct, pv, ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY at) AS rn
             FROM visits WHERE session_id IN (${marks}) AND day >= ?)
           WHERE rn <= 100 ORDER BY at`, ...part, since),
      all(`SELECT session_id, at, path, kind, label, pv FROM (
             SELECT session_id, at, path, kind, label, pv, id, ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY at, id) AS rn
             FROM visit_events WHERE session_id IN (${marks}) AND day >= ?)
           WHERE rn <= 300 ORDER BY at, id`, ...part, since),
    ]);
    pageRows = pageRows.concat(pr); eventRows = eventRows.concat(er);
  }
  const group = rows => rows.reduce((m, r) => (m.get(r.session_id)?.push(r) ?? m.set(r.session_id, [r]), m), new Map());
  const pagesBy = group(pageRows), eventsBy = group(eventRows);
  for (const s of sessions) {
    const pages = pagesBy.get(s.session_id) || [], events = eventsBy.get(s.session_id) || [];
    // An event's time is estimated from the browser ("n seconds ago"), so never place it before its own page view.
    const pageAt = new Map(pages.filter(p => p.pv).map(p => [p.pv, p.at]));
    for (const e of events) { const p = pageAt.get(e.pv); if (p && e.at < p) e.at = p; }
    Object.assign(s, interestOf({ pages, events, duration_s: s.duration_s, email: s.email }));
    s.timeline = [
      ...pages.map(p => ({ at: p.at, kind: "page", path: p.path, duration_s: p.duration_s, scroll_pct: p.scroll_pct })),
      ...events.map(e => ({ at: e.at, kind: e.kind, path: e.path, label: e.label })),
    ].sort((a, b) => a.at.localeCompare(b.at) || (a.kind === "page" ? -1 : b.kind === "page" ? 1 : 0)).slice(0, 120);
    const scan = events.find(e => e.kind === "event" && /^scan_(completed|blocked) · /.test(e.label) && /site: /.test(e.label));
    const host = scan ? (scan.label.match(/site: ([^ ·]+)/) || [])[1] : null;
    s.scanned_site = host && /^(?=.{4,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/i.test(host) ? host.toLowerCase() : null; // admin links to it
  }
  return sessions;
}

/** Every visit of the last `days` days for the CSV export (the Visitors tab itself shows the latest 100). */
export async function exportSessions(db, days, own = EVERYTHING) {
  const since = new Date(Date.now() - (days - 1) * DAY).toISOString().slice(0, 10);
  const sessions = await sessionList(db, since, EXPORT_LIMIT, own);
  // The file only lists what visitors did, so page entries are left out to keep the response small.
  return { days, limit: EXPORT_LIMIT, sessions: sessions.map(s => ({ ...s, timeline: s.timeline.filter(i => i.kind === "event") })) };
}

/** Everything the admin Visitors tab shows, for the last `days` days. own: ownData() (lib/own.js), which rows to leave out. */
export async function visitorAnalytics(db, days, own = EVERYTHING) {
  const now = Date.now();
  const since = new Date(now - (days - 1) * DAY).toISOString().slice(0, 10);
  const today = new Date(now).toISOString().slice(0, 10);
  const yesterday = new Date(now - DAY).toISOString().slice(0, 10);
  const one = (sql, ...a) => db.prepare(sql).bind(...a).first();
  const all = async (sql, ...a) => (await db.prepare(sql).bind(...a).all()).results;
  const breakdown = (col, limit) => all(`SELECT ${col} AS label, COUNT(*) AS visits, COUNT(DISTINCT visitor) AS visitors
    FROM ${own.visits} WHERE day >= ? AND ${col} IS NOT NULL GROUP BY ${col} ORDER BY visitors DESC, visits DESC LIMIT ?`, since, limit);

  const [totals, compare, dailyRows, pages, referrers, direct, utm, devices, browsers, os, countries, cities, hourRows, sessions, funnel, freeScans, objections, comments] = await Promise.all([
    one(`SELECT COUNT(*) AS visits, COUNT(DISTINCT visitor) AS visitors, COUNT(DISTINCT session_id) AS sessions
         FROM ${own.visits} WHERE day >= ?`, since),
    one(`SELECT COUNT(CASE WHEN day = ? THEN 1 END) AS today_visits, COUNT(DISTINCT CASE WHEN day = ? THEN visitor END) AS today_visitors,
                COUNT(CASE WHEN day = ? THEN 1 END) AS yesterday_visits, COUNT(DISTINCT CASE WHEN day = ? THEN visitor END) AS yesterday_visitors
         FROM ${own.visits} WHERE day >= ?`, today, today, yesterday, yesterday, yesterday),
    all(`SELECT day, COUNT(*) AS visits, COUNT(DISTINCT visitor) AS visitors FROM ${own.visits} WHERE day >= ? GROUP BY day`, since),
    all(`SELECT path AS label, COUNT(*) AS visits, COUNT(DISTINCT visitor) AS visitors,
                ROUND(AVG(duration_s)) AS avg_time, ROUND(AVG(scroll_pct)) AS avg_scroll
         FROM ${own.visits} WHERE day >= ? GROUP BY path ORDER BY visits DESC LIMIT 15`, since),
    breakdown("referrer", 10),
    one(`SELECT COUNT(*) AS visits, COUNT(DISTINCT visitor) AS visitors FROM ${own.visits} WHERE day >= ? AND referrer IS NULL`, since),
    all(`SELECT utm_source || COALESCE(' / ' || utm_medium, '') AS label, COUNT(*) AS visits, COUNT(DISTINCT visitor) AS visitors
         FROM ${own.visits} WHERE day >= ? AND utm_source IS NOT NULL GROUP BY label ORDER BY visitors DESC LIMIT 10`, since),
    breakdown("device", 5),
    breakdown("browser", 8),
    breakdown("os", 8),
    breakdown("country", 15),
    all(`SELECT city || COALESCE(', ' || country, '') AS label, COUNT(*) AS visits, COUNT(DISTINCT visitor) AS visitors
         FROM ${own.visits} WHERE day >= ? AND city IS NOT NULL GROUP BY city, country ORDER BY visitors DESC LIMIT 15`, since),
    all(`SELECT CAST(strftime('%H', at, '+${IST_OFFSET_MIN} minutes') AS INTEGER) AS hour, COUNT(*) AS visits
         FROM ${own.visits} WHERE day >= ? GROUP BY hour`, since),
    sessionList(db, since, SESSION_LIMIT, own),
    one(`SELECT
           (SELECT COUNT(DISTINCT visitor) FROM ${own.visits} WHERE day >= ?) AS visitors,
           (SELECT COUNT(*) FROM ${own.scans} WHERE created_at >= ?) AS free_scans,
           (SELECT COUNT(DISTINCT hostname) FROM ${own.scans} WHERE created_at >= ?) AS scanned_sites,
           (SELECT COUNT(*) FROM ${own.scans} WHERE created_at >= ? AND ai IS NOT NULL) AS ai_checks,
           (SELECT COUNT(*) FROM users WHERE created_at >= ? AND role != 'demo' ${own.notUser("id")}) AS signups,
           (SELECT COUNT(DISTINCT user_id) FROM payments WHERE provider != 'demo' AND created_at >= ? AND user_id IS NOT NULL ${own.notPayment()}) AS checkouts,
           (SELECT COUNT(DISTINCT p.user_id) FROM payments p JOIN users u ON u.id = p.user_id
              WHERE p.status = 'paid' AND p.created_at >= ? AND p.provider != 'demo' AND u.role != 'demo' ${own.notPayment("p.")}) AS paid`,
      since, since, since, since, since, since, since),
    // Interest: the websites people scanned (those who left a contact first, then newest), with how they scored and whether an AI named them.
    all(`SELECT hostname, score, issues, ai_mentioned, created_at, contact_email, contact_whatsapp, contact_at,
                (SELECT COUNT(*) FROM ${own.scans} f2 WHERE f2.created_at >= ?
                   AND f2.hostname IN (${bareHost("f.hostname")}, 'www.' || ${bareHost("f.hostname")})) AS times,
                EXISTS (SELECT 1 FROM sites s WHERE s.hostname = f.hostname AND s.status != 'removed') AS has_account
         FROM ${own.scans} f WHERE created_at >= ? ORDER BY contact_at IS NULL, created_at DESC LIMIT 100`, since, since),
    // Why visitors don't buy yet: survey answers by option, and the latest written comments.
    all(`SELECT answer AS label, COUNT(*) AS n FROM feedback WHERE source = 'objection' AND created_at >= ? GROUP BY answer ORDER BY n DESC`, since),
    all(`SELECT answer, comment, created_at FROM feedback WHERE source = 'objection' AND comment IS NOT NULL AND created_at >= ?
         ORDER BY created_at DESC LIMIT 20`, since),
  ]);

  const [engagement, actionRows, sectionRows, homeSessions, chatRows] = await Promise.all([
    // Engagement is measured from when time tracking started (rows with a page-view id), so old rows don't dilute it.
    one(`SELECT COUNT(*) AS sessions, ROUND(AVG(dur)) AS avg_time,
                SUM(CASE WHEN views = 1 AND COALESCE(dur, 0) < 10 THEN 1 ELSE 0 END) AS bounces, ROUND(AVG(scroll)) AS avg_scroll
         FROM (SELECT session_id, COUNT(*) AS views, SUM(duration_s) AS dur, MAX(scroll_pct) AS scroll
               FROM ${own.visits} WHERE day >= ? AND session_id IS NOT NULL AND pv IS NOT NULL GROUP BY session_id)`, since),
    // Top 15 of each kind. Site events are grouped by name ("scan_completed · site: x" → "scan_completed"), so every
    // scan counts towards one row and visits are counted exactly.
    all(`SELECT kind, name AS label, n, sessions FROM (
           SELECT kind, name, COUNT(*) AS n, COUNT(DISTINCT session_id) AS sessions,
                  ROW_NUMBER() OVER (PARTITION BY kind ORDER BY COUNT(DISTINCT session_id) DESC, COUNT(*) DESC) AS rn
           FROM (SELECT kind, session_id,
                        CASE WHEN kind = 'event' AND instr(label, ' · ') > 0 THEN substr(label, 1, instr(label, ' · ') - 1) ELSE label END AS name
                 FROM ${own.events} WHERE day >= ? AND kind IN ('event', 'click', 'faq'))
           GROUP BY kind, name)
         WHERE rn <= 15`, since),
    all(`SELECT label, COUNT(DISTINCT session_id) AS sessions FROM ${own.events} WHERE day >= ? AND kind = 'section' AND path = '/'
         GROUP BY label`, since),
    one(`SELECT COUNT(DISTINCT session_id) AS n FROM ${own.visits} WHERE day >= ? AND path = '/' AND pv IS NOT NULL`, since),
    all(`SELECT label, at, session_id FROM ${own.events} WHERE day >= ? AND kind = 'event' AND label LIKE 'chat_question%'
         ORDER BY at DESC LIMIT 20`, since),
  ]);

  const ranked = kind => actionRows.filter(a => a.kind === kind).sort((a, b) => b.sessions - a.sessions || b.n - a.n);

  const byDay = new Map(dailyRows.map(r => [r.day, r]));
  const daily = Array.from({ length: days }, (_, i) => {
    const day = new Date(now - (days - 1 - i) * DAY).toISOString().slice(0, 10);
    return { day, visits: byDay.get(day)?.visits ?? 0, visitors: byDay.get(day)?.visitors ?? 0 };
  });
  const byHour = new Map(hourRows.map(r => [r.hour, r.visits]));
  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, visits: byHour.get(h) ?? 0 }));

  return {
    days,
    totals: { ...totals, pages_per_session: totals.sessions ? +(totals.visits / totals.sessions).toFixed(1) : 0 },
    compare,
    daily,
    hours,
    pages,
    referrers: direct.visits ? [{ label: null, ...direct }, ...referrers].sort((a, b) => b.visitors - a.visitors).slice(0, 10) : referrers,
    utm,
    devices, browsers, os, countries, cities,
    sessions,
    engagement: { ...engagement, bounce_rate: engagement.sessions ? Math.round((engagement.bounces / engagement.sessions) * 100) : null },
    actions: { events: ranked("event"), clicks: ranked("click"), faq: ranked("faq") },
    sections: { home_sessions: homeSessions.n, reached: sectionRows.sort((a, b) => b.sessions - a.sessions) },
    chat_questions: chatRows.map(r => ({ at: r.at, q: r.label.replace(/^chat_question · (q: )?/, "") })),
    funnel,
    free_scans: freeScans,
    objections: { counts: objections, comments },
  };
}
