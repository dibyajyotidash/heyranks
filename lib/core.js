/**
 * HeyRanks core: email templates and the scheduled jobs. The homepage scan lives in lib/scan.js and the
 * full-site audit in lib/audit.js. HTTP routing lives in lib/api.js; both entry points (_worker.js,
 * api/index.js) call it.
 */
import { json } from "./http.js";
import { periodRange, periodLabel, rebuildReports, rebuildAllReports, scoreVersionOf } from "./reports.js";
import { ensureSchema } from "./schema.js";
import { PLANS, DFY_PLAN, DFY_LABEL, effectivePlan, PRICE_TOKENS } from "./plans.js";
import { settlePendingCashfreeOrders } from "./cashfree.js";
import { settlePendingDodoOrders } from "./dodo.js";
import { runScan } from "./scan.js";
import { auditReportInput, reportAttachment } from "./finalreport.js";
import { scanSummary, Budget, envNumber } from "./ai.js";
import { enqueueWeeklyAudits, advanceDueAudits } from "./audit.js";
import { runUptimeChecks, downReason } from "./uptime.js";
import { attrs } from "./crawler.js";

export { json };
export { PLANS, PRICE_CURRENCY, effectivePlan } from "./plans.js";
export { isPrivateAddress, resolveOverHttps, fetchPublic } from "./net.js";
export { runScan, FOCUS_AREAS, compareFacts, normalize, codeSnippet } from "./scan.js";
export { footprintSummary, certificateLog } from "./footprint.js";

const FROM     = "HeyRanks <info@heyranks.com>";
/** Where replies go, unless an email sets its own reply address. */
const TEAM_REPLY_TO = "info@heyranks.com";
const SITE_URL = "https://www.heyranks.com";
const AUDIT_WAIT_MS = 3 * 864e5; // how long a weekly report waits for its full audit before going out without it
const LOGO_URL = "https://www.heyranks.com/assets/icons/icon-192.png";

// ─── utilities ───────────────────────────────────────────────────────────────

export function escHtml(s) {
  return String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

/** Attributes of every <meta> tag, lower-cased names; handles "double", 'single' and unquoted values in any order. */
export function metaTags(html) {
  return [...String(html).matchAll(/<meta\b([^>]*)>/gi)].map(m => attrs(m[1]));
}

const scoreVersion = scoreVersionOf;

/**
 * Stores a scan, refreshes the five period reports containing it, and stamps the site.
 * Returns the previous scan's score (for "up/down since last time"), or null when there is none or it
 * was measured with an older scoring method (a change would reflect the method, not the site).
 */
export async function saveScan(db, site, scan, kind, at = new Date().toISOString()) {
  const prev = await db.prepare("SELECT score, details FROM scans WHERE site_id = ? AND created_at < ? ORDER BY created_at DESC LIMIT 1")
    .bind(site.id, at).first();
  await db.prepare(`
    INSERT INTO scans (id, site_id, user_id, kind, score, speed, checks_count, issues_count, passed, issues, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
    crypto.randomUUID(), site.id, site.user_id, kind, scan.score, scan.speed,
    scan.passed.length + scan.issues.length, scan.issues.length,
    JSON.stringify(scan.passed), JSON.stringify(scan.issues.map(({ id, label, w, fix, severity, category }) => ({ id, label, w, fix, severity, category }))),
    scan.details ? JSON.stringify(scan.details) : null, at,
  ).run();
  await db.prepare("UPDATE sites SET last_scan_at = ? WHERE id = ?").bind(at, site.id).run();
  await rebuildReports(db, site, at);
  if (!prev) return null;
  return scoreVersion(prev) === (scan.details?.score_version ?? 1) ? prev.score : null;
}

/**
 * Two-sentence AI summary of a scan for paid plans, or null (no ANTHROPIC_API_KEY, failure, or the
 * customer's monthly AI budget is used up). Reuses the last summary when the same issues were already
 * summarised in the past 24 hours, and records the cost in usage_events.
 */
export async function generateAiSummary(db, env, site, scan) {
  if (!env.ANTHROPIC_API_KEY || !scan.issues.length) return null;
  const prev = await db.prepare("SELECT issues, details FROM scans WHERE site_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT 1")
    .bind(site.id, new Date(Date.now() - 864e5).toISOString()).first();
  const ids = list => list.map(i => i.id).sort().join(",");
  if (prev) {
    try {
      const old = JSON.parse(prev.details || "null")?.aiSummary;
      if (old && ids(JSON.parse(prev.issues)) === ids(scan.issues)) return old;
    } catch { /* fall through and write a new one */ }
  }
  const month = await db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM usage_events WHERE user_id = ? AND created_at > ?")
    .bind(site.user_id, new Date(Date.now() - 30 * 864e5).toISOString()).first();
  const events = [];
  const budget = new Budget(Math.max(0, envNumber(env.USER_MONTHLY_COST_CAP_USD, 1) - (month?.usd || 0)), ev => events.push(ev));
  const text = await scanSummary(env, scan, site.hostname, budget).catch(() => null);
  for (const ev of events) {
    await db.prepare(`INSERT INTO usage_events (id, user_id, site_id, provider, operation, units, cost_usd, ok, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`)
      .bind(crypto.randomUUID(), site.user_id, site.id, ev.provider, ev.operation, ev.units || 1, ev.cost_usd || 0, new Date().toISOString()).run();
  }
  return text;
}

// ─── email templates ──────────────────────────────────────────────────────────

const longDate = iso => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const nextMonday = now => new Date(Date.parse(periodRange("weekly", now).end)).toISOString();

/** What's left of a pass: { days, until, last } (last: it ends before next Monday's report), or null for a plan with no end. */
export function passLeft(user, now = new Date().toISOString()) {
  if (user.plan === "lifetime" || !user.plan_expires_at || user.plan_expires_at <= now) return null;
  return { days: Math.ceil((Date.parse(user.plan_expires_at) - Date.parse(now)) / 864e5), until: longDate(user.plan_expires_at), last: user.plan_expires_at <= nextMonday(now) };
}

/**
 * "Your report is ready": the Monday email, and the one after a check the owner started. Short on purpose: the score,
 * what changed, the first three fixes and the days left. The steps and code are in the attached PDF and behind the link.
 * r: { site, weekly, link, score, scope, change, since, ai, progress, fixes: [{ title, time }], total, alerts, attached, note, pass }
 */
export function reportReadyEmail(r) {
  const color = r.score >= 75 ? "#15803d" : r.score >= 45 ? "#a16207" : "#b91c1c";
  const h = (t, c = "#0f1720") => `<div style="font-size:15px;font-weight:700;color:${c};margin:24px 0 6px">${t}</div>`;
  const list = (items, max = 5) => `<ul style="margin:0;padding-left:20px">${items.slice(0, max).map(t => `<li style="margin:3px 0">${escHtml(t)}</li>`).join("")}</ul>${
    items.length > max ? `<div style="color:#64748b;padding-left:20px">and ${items.length - max} more</div>` : ""}`;
  const p = r.progress, since = r.since ? new Date(r.since).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }) : null;
  const change = r.change == null || !since ? "" : r.change > 0 ? `<span style="color:#15803d;font-weight:700">up ${r.change}</span> since ${since}`
    : r.change < 0 ? `<span style="color:#b91c1c;font-weight:700">down ${-r.change}</span> since ${since}` : `the same as on ${since}`;
  const body = `
    ${r.attached ? "The full report is attached as a PDF, with the steps and the code for every fix. You can forward it to whoever looks after your website." : "Open it to see every fix, with the steps and the code."}
    ${r.note ? `<div style="margin-top:12px;color:#64748b">${escHtml(r.note)}</div>` : ""}
    ${(r.alerts || []).map(a => `<div style="margin-top:14px;padding:10px 14px;background:#fee2e2;border-radius:10px;color:#991b1b"><b>${escHtml(a.title)}</b><br>${escHtml(a.detected)}</div>`).join("")}
    <div style="margin-top:20px;padding:16px 18px;background:#f8fafc;border-radius:12px">
      <span style="font-size:30px;font-weight:800;color:${color}">${r.score}/100</span>
      <span style="color:#64748b">&nbsp; ${r.scope} health${change ? `, ${change}` : ""}</span>
      ${r.ai ? `<div style="margin-top:4px;color:#334155">AI mentioned you in ${r.ai.named} of ${count(r.ai.asked, "answer")}.</div>` : ""}
    </div>
    ${p ? `${p.fixed.length ? h(`Fixed since ${since} (${p.fixed.length})`, "#15803d") + list(p.fixed) : h(`Nothing on the list has been fixed since ${since}`) + "Start with the first fix below."}
    ${p.still.length ? h(`You marked these as done, but we still found them (${p.still.length})`, "#a16207") + list(p.still) : ""}
    ${p.added.length ? h(`New problems (${p.added.length})`, "#b91c1c") + list(p.added) : ""}` : ""}
    ${r.fixes.length ? h("Fix these first") + `<ol style="margin:0;padding-left:20px">${r.fixes.map(f => `<li style="margin:3px 0">${escHtml(f.title)}${f.time ? ` <span style="color:#64748b">(${escHtml(f.time)})</span>` : ""}</li>`).join("")}</ol>${
      r.total > r.fixes.length ? `<div style="color:#64748b;padding-left:20px">${count(r.total - r.fixes.length, "more fix", "more fixes")} in the report</div>` : ""}` : h("Nothing to fix right now", "#15803d")}
    ${r.pass ? `<div style="margin-top:24px;padding:12px 16px;border:1px solid #e2e8f0;border-radius:12px"><b>${count(r.pass.days, "day")} left</b> in your 180-Day Pass (until ${r.pass.until}). ${
      r.pass.last ? `${r.weekly ? "This is your last Monday report" : "It ends before the next Monday report"}. <a href="${SITE_URL}/dashboard#account" style="color:#c2410c;font-weight:700">Get another 180 days</a>` : "Your next report comes on Monday."}</div>` : ""}`;
  const title = r.weekly ? "Your weekly report is ready" : "Your report is ready", fixed = p?.fixed.length;
  return {
    subject: `${title}: ${r.site} scores ${r.score}/100${fixed ? `, ${fixed} fixed` : ""}`,
    html: simpleEmail(`${title}: ${r.site}`, body, "Open my report →", r.link,
      `You get this because you have a HeyRanks plan for ${escHtml(r.site)}. <a href="mailto:info@heyranks.com?subject=Unsubscribe" style="color:#94a3b8">Unsubscribe</a>`),
  };
}

/** The email for a finished audit, with its PDF: { subject, html, attachments, input }. */
async function auditEmail(env, { site, user, auditId, weekly, since = null, alerts = [], now }) {
  const input = await auditReportInput(env.DB, auditId, { since });
  if (!input) return null;
  const file = await reportAttachment(input), p = input.progress;
  const m = reportReadyEmail({ site: site.hostname, weekly, link: `${SITE_URL}/report?audit=${encodeURIComponent(auditId)}`, score: input.score, scope: "website",
    change: p?.change, since: p?.since, ai: input.ai, progress: p, fixes: input.findings.slice(0, 3), total: input.findings.length, alerts, note: input.blocked, attached: !!file, pass: passLeft(user, now) });
  return { ...m, input, extra: file ? { attachments: [file] } : {} };
}

function welcomeEmail({ email, website, keywords, paid }, scan) {
  const kw = JSON.parse(keywords || "[]");
  const keywordsLine = kw.length
    ? `<div style="font-size:.88rem;color:#334155;margin-top:6px">Keywords tracked: <b>${kw.map(escHtml).join(", ")}</b></div>`
    : "";

  const topFixes = scan
    ? scan.issues.slice(0, 3).map((iss, i) => `
        <div style="margin-bottom:12px;padding:12px 16px;background:#f8fafc;border-radius:10px;font-size:.88rem">
          <b style="color:#0f1720">${i + 1}. ${escHtml(iss.label)}</b><br>
          <span style="color:#334155">${escHtml(iss.fix)}</span>
        </div>`).join("")
    : "";

  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Welcome to HeyRanks</title></head>
<body style="margin:0;background:#f1f5f9;font-family:Inter,Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0">
<tr><td align="center" style="padding:28px 16px">
<table width="100%" style="max-width:600px;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,.08)">

  <tr><td style="background:#0f1720;padding:28px 32px;text-align:center">
    <div style="color:#d9f99d;font-size:2rem">📈</div>
    <div style="color:#fff;font-size:1.4rem;font-weight:700;margin-top:8px">Welcome to HeyRanks!</div>
    <div style="color:#94a3b8;font-size:.92rem;margin-top:6px">Your weekly website reports are live</div>
  </td></tr>

  <tr><td style="padding:28px 32px">
    <div style="background:#ecfccb;border-radius:12px;padding:16px 20px;margin-bottom:24px">
      <div style="font-weight:700;color:#166534;font-size:.95rem">✅ You're set up</div>
      <div style="color:#166534;font-size:.88rem;margin-top:4px">Site: <b>${escHtml(website)}</b></div>
      ${keywordsLine}
    </div>

    ${paid ? `
    <div style="font-size:1rem;color:#0f1720;font-weight:700;margin-bottom:8px">Your first full report is coming next Monday.</div>
    <div style="font-size:.92rem;color:#334155;line-height:1.6;margin-bottom:24px">
      Every Monday morning we scan your site and send you a plain-English report with the 5 things to fix that week. You can also run a full-site audit from your dashboard at any time.
    </div>` : `
    <div style="font-size:1rem;color:#0f1720;font-weight:700;margin-bottom:8px">Your free account is ready.</div>
    <div style="font-size:.92rem;color:#334155;line-height:1.6;margin-bottom:24px">
      You can rescan your homepage from your dashboard at any time. Upgrade to the 180-Day Pass for full-site audits of up to 50 pages, a 26-week growth plan and a report every Monday.
    </div>`}

    ${topFixes ? `
    <div style="font-size:.8rem;text-transform:uppercase;letter-spacing:.06em;color:#94a3b8;font-weight:700;margin-bottom:12px">While you wait — 3 quick wins we found:</div>
    ${topFixes}` : ""}

  </td></tr>

  <tr><td style="background:#f8fafc;padding:24px 32px;text-align:center;border-top:1px solid #e2e8f0">
    <div style="font-size:.88rem;color:#334155;margin-bottom:16px">Any questions? Just reply to this email.</div>
    <a href="${SITE_URL}/dashboard" style="display:inline-block;background:#0f1720;color:#fff;padding:12px 28px;border-radius:99px;font-weight:700;text-decoration:none;font-size:.92rem">
      Open my dashboard →
    </a>
  </td></tr>

  <tr><td style="padding:16px 32px;text-align:center;border-top:1px solid #f1f5f9">
    <div style="font-size:.78rem;color:#94a3b8">
      HeyRanks by DexoSoft Solutions &nbsp;·&nbsp;
      <a href="mailto:info@heyranks.com" style="color:#94a3b8">info@heyranks.com</a>
    </div>
  </td></tr>

</table>
</td></tr>
</table>
</body></html>`;
}

/** Plain one-card email: login links, password resets, notices. `body` and `footNote` are trusted HTML. */
export function simpleEmail(title, body, ctaText, ctaUrl, footNote = "") {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(title)}</title></head>
<body style="margin:0;background:#f1f5f9;font-family:Inter,Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 16px">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;overflow:hidden">
  <tr><td style="background:#0f1720;padding:20px 28px;color:#fff;font-weight:700"><img src="${LOGO_URL}" width="26" height="26" alt="" style="vertical-align:middle;border-radius:6px;margin-right:8px">HeyRanks</td></tr>
  <tr><td style="padding:28px">
    <div style="font-size:1.2rem;font-weight:700;color:#0f1720;margin-bottom:12px">${escHtml(title)}</div>
    <div style="font-size:.93rem;color:#334155;line-height:1.6">${body}</div>
    ${ctaUrl ? `<div style="margin-top:24px"><a href="${escHtml(ctaUrl)}" style="display:inline-block;background:#ff5a1f;color:#fff;padding:12px 28px;border-radius:99px;font-weight:700;text-decoration:none">${escHtml(ctaText)}</a></div>
    <div style="margin-top:16px;font-size:.78rem;color:#94a3b8;word-break:break-all">Or paste this link into your browser: ${escHtml(ctaUrl)}</div>` : ""}
  </td></tr>
  <tr><td style="padding:16px 28px;border-top:1px solid #f1f5f9;font-size:.78rem;color:#94a3b8">HeyRanks by DexoSoft Solutions · info@heyranks.com${footNote ? `<br>${footNote}` : ""}</td></tr>
</table></td></tr></table></body></html>`;
}

const PERIOD_NAMES = { monthly: "monthly", quarterly: "quarterly", half_yearly: "six-monthly", yearly: "yearly" };

/** Summary email sent once a month / quarter / half-year / year has ended. */
function periodEmail(hostname, report) {
  const s = JSON.parse(report.summary || "{}");
  const change = report.score_end - report.score_start;
  const changeText = s.method_changed ? "measured with our new scoring method (so it isn't compared with earlier scores)"
    : change > 0 ? `up ${change} points` : change < 0 ? `down ${-change} points` : "unchanged";
  const list = (items, empty) => items?.length
    ? `<ul style="margin:6px 0 0;padding-left:18px">${items.slice(0, 6).map(i => `<li>${escHtml(i)}</li>`).join("")}</ul>`
    : `<div style="color:#94a3b8">${empty}</div>`;
  const body = `
    Your score for <b>${escHtml(hostname)}</b> ended the period at <b>${report.score_end}/100</b>, ${changeText}
    (average ${report.score_avg}, best ${report.score_max}, across ${report.scans_count} scan${report.scans_count === 1 ? "" : "s"}).
    <div style="margin-top:16px;font-weight:700;color:#16a34a">Fixed this period (${report.issues_resolved})</div>${list(s.resolved, "Nothing fixed yet.")}
    <div style="margin-top:14px;font-weight:700;color:#dc2626">New problems (${report.issues_new})</div>${list(s.new, "No new problems.")}
    <div style="margin-top:14px;font-weight:700;color:#0f1720">Still open (${report.issues_open})</div>${list((s.open || []).map(i => i.label), "Nothing open. Great work.")}`;
  return simpleEmail(`Your ${PERIOD_NAMES[report.period_type]} report: ${periodLabel(report.period_type, report.period_start)}`,
    body, "See the full report →", `${SITE_URL}/dashboard`);
}

// ─── email sender (Resend) ────────────────────────────────────────────────────

/**
 * Sends through Resend. ok is true only when Resend accepted the message, so callers can mark a
 * report as sent only then (acceptance, not inbox delivery). Never throws.
 */
export async function sendEmail(to, subject, html, env, extra = {}) {
  if (!env.RESEND_API_KEY) {
    // Dev mode: no email provider, so print links (login, reset) to the server log instead.
    // Not "ok": nothing was sent, so reports stay unsent and are retried once a key is set.
    const links = [...html.matchAll(/href="([^"]+(?:magic|token)=[^"]+)"/g)].map(m => m[1].replace(/&amp;/g, "&"));
    console.log(`[email] no RESEND_API_KEY — would send to ${to}: ${subject}${links.length ? `\n[email] link: ${links[0]}` : ""}`);
    return { ok: false, dry: true };
  }
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ reply_to: TEAM_REPLY_TO, ...extra, from: FROM, to: [to], subject, html }),
      signal: AbortSignal.timeout(15000),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) console.error("[email] Resend error", r.status, JSON.stringify(body));
    return { ok: r.ok && !!body.id, id: body.id, status: r.status };
  } catch (err) {
    console.error("[email] Resend request failed", err?.name || err);
    return { ok: false, status: 0 };
  }
}

/**
 * A WhatsApp number in E.164 form (+919876543210), or null. Accepts what people type: spaces, dashes,
 * brackets, a 00 prefix, or a bare 10-digit Indian mobile number (we add +91).
 */
export function whatsappE164(raw) {
  if (!raw) return null;
  let n = String(raw).trim().replace(/^whatsapp:/i, "").replace(/[\s().-]/g, "");
  if (n.startsWith("00")) n = `+${n.slice(2)}`;
  if (/^[6-9]\d{9}$/.test(n)) n = `+91${n}`;
  else if (/^0[6-9]\d{9}$/.test(n)) n = `+91${n.slice(1)}`;
  else if (/^91[6-9]\d{9}$/.test(n)) n = `+${n}`;
  return /^\+[1-9]\d{7,14}$/.test(n) ? n : null;
}

/**
 * Sends a WhatsApp message through Twilio. Never throws; returns { ok, sid?, dry?, error? }.
 *
 * Settings: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and either TWILIO_WHATSAPP_FROM (whatsapp:+1415…) or
 * TWILIO_MESSAGING_SERVICE_SID (MG…).
 *
 * WhatsApp only delivers free text inside 24 hours of the customer's last message to you. A weekly report is
 * business-initiated, so it must use a template WhatsApp has approved: pass { contentSid, variables } (Twilio
 * Content API). Free text (`text`) is used only when there's no template, which works in the Twilio sandbox and
 * inside a 24-hour conversation, and is refused otherwise (Twilio error 63016).
 */
export async function sendWhatsApp(to, message, env) {
  const dest = whatsappE164(to);
  if (!dest) { console.warn(`[whatsapp] not a valid number: ${String(to).slice(0, 4)}…`); return { ok: false, error: "invalid_number" }; }
  const sender = env.TWILIO_MESSAGING_SERVICE_SID ? { MessagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID }
    : env.TWILIO_WHATSAPP_FROM ? { From: env.TWILIO_WHATSAPP_FROM.startsWith("whatsapp:") ? env.TWILIO_WHATSAPP_FROM : `whatsapp:${env.TWILIO_WHATSAPP_FROM}` } : null;
  if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || !sender) {
    console.log(`[whatsapp] Twilio isn't configured; would send to ${dest.slice(0, 5)}…`);
    return { ok: false, dry: true };
  }
  const { text = null, contentSid = null, variables = null } = typeof message === "string" ? { text: message } : message;
  const params = new URLSearchParams({ To: `whatsapp:${dest}`, ...sender });
  if (contentSid) { params.set("ContentSid", contentSid); params.set("ContentVariables", JSON.stringify(variables || {})); }
  else params.set("Body", text || "");
  try {
    const sid = env.TWILIO_ACCOUNT_SID;
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: "POST",
      headers: { Authorization: `Basic ${btoa(`${sid}:${env.TWILIO_AUTH_TOKEN}`)}`, "content-type": "application/x-www-form-urlencoded" },
      body: params.toString(),
      signal: AbortSignal.timeout(15000),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) console.error("[whatsapp] Twilio error", r.status, body?.code, body?.message);
    return { ok: r.ok && !!body.sid, sid: body.sid, error: r.ok ? null : body?.code || r.status };
  } catch (err) {
    console.error("[whatsapp] Twilio request failed", err?.name || err);
    return { ok: false, error: "network" };
  }
}

/** WhatsApp template variables can't hold line breaks, tabs or long runs of spaces, and must not be empty. */
const waVar = (s, max = 120) => String(s ?? "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, max) || "–";

/**
 * This week's WhatsApp summary. With TWILIO_WHATSAPP_WEEKLY_TEMPLATE_SID (an approved template, see README) it
 * fills the template's 5 variables; without it, it's the same 5 lines as free text (sandbox / 24-hour window).
 *   {{1}} site · {{2}} score and change · {{3}} first issue · {{4}} second issue · {{5}} report link
 */
export function whatsappWeeklySummary(site, scan, prevScore, weekLabel, siteUrl, templateSid = null) {
  const change = prevScore !== null && prevScore !== undefined ? scan.score - prevScore : null;
  const arrow = change === null ? "" : change > 0 ? ` (up ${change})` : change < 0 ? ` (down ${Math.abs(change)})` : " (no change)";
  const issues = (scan.issues || []).map(i => i.label || i.title).filter(Boolean);
  const base = (siteUrl || SITE_URL).replace(/\/+$/, "");
  const link = `${base}/report?site=${encodeURIComponent(site.id)}`;
  const v = { 1: waVar(site.hostname, 80), 2: waVar(`${scan.score}/100${arrow}`, 40), 3: waVar(issues[0] || "No open issues this week", 100),
    4: waVar(issues[1] || "Nothing else urgent", 100), 5: link };
  if (templateSid) return { contentSid: templateSid, variables: v };
  return { text: [
    `HeyRanks weekly report · ${weekLabel}`,
    `${v[1]}: ${v[2]}`,
    `Fix first: ${v[3]}`,
    `Then: ${v[4]}`,
    `Full report: ${v[5]}`,
  ].join("\n") };
}

// ─── scheduled jobs ───────────────────────────────────────────────────────────

// opts.budgetMs: stop starting new sites after this long, so the run ends before the
// platform's function timeout. Unfinished sites are picked up by the next run (their
// last_weekly_at is still older than this week's Monday). opts.siteId: only this site.
// The email is about this week's full audit, so a site whose audit is still running waits for it: auditFinished
// sends the report the moment it completes, and the next daily run picks up anything left.
export async function runWeekly(env, opts = {}) {
  if (!env.DB) return { error: "No DB binding" };
  const started = Date.now();
  const budgetMs = opts.budgetMs ?? Infinity;
  const concurrency = opts.concurrency ?? 1;
  const now = new Date().toISOString();
  const week = periodRange("weekly", now).start;
  const weekLabel = longDate(now);

  // Active sites of paying users that haven't had this week's report yet.
  const { results: sites } = await env.DB.prepare(`
    SELECT s.*, u.email, u.plan, u.plan_expires_at, CASE WHEN u.whatsapp_weekly_at IS NOT NULL THEN u.whatsapp END AS whatsapp FROM sites s JOIN users u ON u.id = s.user_id
    WHERE s.status = 'active' AND u.status = 'active' AND u.role != 'demo'
      AND (u.plan = 'lifetime' OR (u.plan IN ('180day', 'pro', 'agency') AND u.plan_expires_at > ?))
      AND (s.last_weekly_at IS NULL OR s.last_weekly_at < ?) AND (? IS NULL OR s.id = ?)
  `).bind(now, week, opts.siteId ?? null, opts.siteId ?? null).all();

  let sent = 0, failed = 0, skipped = 0, waiting = 0, next = 0;
  const release = site => env.DB.prepare("UPDATE sites SET weekly_lease = NULL WHERE id = ?").bind(site.id).run().catch(() => {});
  async function processOne(site) {
    const { results: checks } = await env.DB.prepare("SELECT id, status, created_at FROM audits WHERE site_id = ? AND created_at >= ? ORDER BY created_at DESC").bind(site.id, week).all();
    const audit = checks.find(x => x.status === "complete");
    if (!audit && checks.some(x => ["queued", "running"].includes(x.status) && Date.parse(x.created_at) > Date.now() - AUDIT_WAIT_MS)) { waiting++; return; }
    const mine = await env.DB.prepare(`UPDATE sites SET weekly_lease = ? WHERE id = ? AND (last_weekly_at IS NULL OR last_weekly_at < ?)
      AND (weekly_lease IS NULL OR weekly_lease < ?) RETURNING id`).bind(new Date(Date.now() + 10 * 60_000).toISOString(), site.id, week, new Date().toISOString()).first();
    if (!mine) return;
    try {
      // A retry (the email failed on an earlier run this week) reuses this week's scan instead of scanning again.
      const earlier = await env.DB.prepare(`SELECT * FROM scans WHERE site_id = ? AND kind = 'weekly' AND created_at >= ?
        ORDER BY created_at DESC LIMIT 1`).bind(site.id, week).first();
      let scan, prevScore, prevAt = null;
      if (earlier) {
        scan = { score: earlier.score, speed: earlier.speed, passed: JSON.parse(earlier.passed), issues: JSON.parse(earlier.issues),
          details: earlier.details ? JSON.parse(earlier.details) : null };
        const prev = await env.DB.prepare("SELECT score, details, created_at FROM scans WHERE site_id = ? AND created_at < ? ORDER BY created_at DESC LIMIT 1")
          .bind(site.id, earlier.created_at).first();
        prevAt = prev?.created_at ?? null;
        prevScore = prev && scoreVersion(prev) === scoreVersion(earlier) ? prev.score : null;
      } else {
        scan = await runScan(site.hostname, env, opts.scan);
        if (scan.unreachable) { console.warn(`[weekly] ${site.hostname}: ${scan.message}`); failed++; await release(site); return; }
        const sum = await generateAiSummary(env.DB, env, site, scan).catch(() => null);
        if (sum) scan.details.aiSummary = sum;
        prevAt = (await env.DB.prepare("SELECT created_at FROM scans WHERE site_id = ? ORDER BY created_at DESC LIMIT 1").bind(site.id).first())?.created_at ?? null;
        prevScore = await saveScan(env.DB, site, scan, "weekly", now);
      }

      const alerts = scan.details?.alerts || [];
      const full = audit && await auditEmail(env, { site, user: site, auditId: audit.id, weekly: true, since: site.last_weekly_at, alerts, now });
      const m = full || reportReadyEmail({ site: site.hostname, weekly: true, link: `${SITE_URL}/dashboard`, score: scan.score, scope: "homepage",
        change: prevScore === null ? null : scan.score - prevScore, since: prevAt, fixes: scan.issues.slice(0, 3).map(i => ({ title: i.label })), total: scan.issues.length, alerts,
        note: checks.length ? "We couldn't finish this week's check of your whole website, so this covers your homepage." : null, pass: passLeft(site, now) });
      const mail = await sendEmail(site.email, m.subject, m.html, env, full?.extra);
      // Only an email the provider accepted counts as sent. Otherwise the site stays due and the next run retries.
      if (!mail.ok) { failed++; await release(site); return; }
      if (site.whatsapp) {
        // Best effort: a failed WhatsApp never blocks the email report or makes it resend.
        const same = full ? { score: full.input.score, issues: full.input.findings } : scan, change = full?.input.progress?.change;
        const msg = whatsappWeeklySummary(site, same, full ? (change == null ? null : same.score - change) : prevScore, weekLabel, env.SITE_URL, env.TWILIO_WHATSAPP_WEEKLY_TEMPLATE_SID || null);
        await sendWhatsApp(site.whatsapp, msg, env);
      }

      await env.DB.prepare("UPDATE sites SET last_weekly_at = ?, weekly_lease = NULL WHERE id = ?").bind(new Date().toISOString(), site.id).run();
      await env.DB.prepare(`UPDATE reports SET emailed_at = ? WHERE site_id = ? AND period_type = 'weekly' AND period_start = ?`)
        .bind(now, site.id, week).run();
      sent++;
    } catch (err) {
      console.error(`[weekly] failed for ${site.hostname}:`, err);
      failed++;
      await release(site);
    }
  }

  async function worker() {
    while (next < sites.length) {
      if (Date.now() - started > budgetMs) { skipped = sites.length - next; next = sites.length; return; }
      await processOne(sites[next++]);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));

  return { week, due: sites.length, sent, failed, waiting, deferred: skipped };
}

/** A full audit just finished: sends this week's report if it's due, otherwise tells the owner their report is ready. */
export async function auditFinished(env, auditId, opts = {}) {
  const a = await env.DB.prepare(`SELECT a.kind, s.id AS site_id, s.hostname, u.email, u.plan, u.plan_expires_at FROM audits a JOIN sites s ON s.id = a.site_id JOIN users u ON u.id = a.user_id
    WHERE a.id = ? AND a.status = 'complete' AND s.status = 'active' AND u.status = 'active' AND u.role != 'demo'`).bind(auditId).first();
  if (!a) return;
  if (a.kind === "weekly" && (await runWeekly(env, { ...opts, siteId: a.site_id })).due) return;
  const m = await auditEmail(env, { site: a, user: a, auditId, weekly: false });
  if (m) await sendEmail(a.email, m.subject, m.html, env, m.extra);
}

/**
 * Emails monthly / quarterly / half-yearly / yearly summaries for ended periods that haven't been
 * emailed yet, oldest first, `limit` per run. No short window: if the scheduler was down, the next
 * runs catch up. (Reports from a stretch on the Free plan are marked handled when a paid plan starts,
 * see activatePlan, so upgrading doesn't send a backlog.) Each report is emailed once.
 */
export async function sendPeriodSummaries(env, limit = 50) {
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const oldest = new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10); // sanity bound only
  const { results } = await env.DB.prepare(`
    SELECT r.*, s.hostname, u.email FROM reports r
    JOIN sites s ON s.id = r.site_id JOIN users u ON u.id = r.user_id
    WHERE r.period_type != 'weekly' AND r.emailed_at IS NULL
      AND r.period_end <= ? AND r.period_end > ?
      AND u.status = 'active' AND u.role != 'demo'
      AND (u.plan = 'lifetime' OR (u.plan IN ('180day', 'pro', 'agency') AND u.plan_expires_at > ?))
    ORDER BY r.period_end LIMIT ?`).bind(today, oldest, now, limit).all();

  let sent = 0;
  for (const r of results) {
    const label = periodLabel(r.period_type, r.period_start);
    const res = await sendEmail(r.email, `HeyRanks ${label} summary — ${r.hostname} at ${r.score_end}/100`, periodEmail(r.hostname, r), env);
    if (res.ok) {
      await env.DB.prepare("UPDATE reports SET emailed_at = ? WHERE id = ?").bind(now, r.id).run();
      sent++;
    }
  }
  return { summaries: sent };
}

/**
 * Housekeeping: expired sessions, tokens and rate-limit windows; visits older than ~13 months; and the
 * audit retention policy: crawled page data is kept 45 days (always for each site's latest audit),
 * failed/cancelled crawls 7 days, audits, findings and usage records about 13 months.
 */
export async function cleanup(env) {
  const now = new Date().toISOString();
  const ago = days => new Date(Date.now() - days * 864e5).toISOString();
  const db = env.DB;
  await db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now).run();
  await db.prepare("DELETE FROM auth_tokens WHERE expires_at < ?").bind(now).run();
  await db.prepare("DELETE FROM signup_codes WHERE expires_at < ?").bind(now).run();
  await db.prepare("DELETE FROM admin_log WHERE at < ?").bind(ago(400)).run();
  await db.prepare("DELETE FROM rate_limits WHERE reset_at < ?").bind(now).run();
  await db.prepare("DELETE FROM visits WHERE day < ?").bind(ago(400).slice(0, 10)).run();
  await db.prepare("DELETE FROM visit_events WHERE day < ?").bind(ago(400).slice(0, 10)).run();
  const old = `SELECT a.id FROM audits a WHERE a.finished_at < ? AND a.id != COALESCE((SELECT b.id FROM audits b WHERE b.site_id = a.site_id AND b.status = 'complete' ORDER BY b.finished_at DESC LIMIT 1), '')`;
  await db.prepare(`DELETE FROM audit_pages WHERE audit_id IN (${old})`).bind(ago(45)).run();
  await db.prepare(`UPDATE audits SET state = NULL WHERE id IN (${old})`).bind(ago(45)).run();
  await db.prepare("DELETE FROM audit_pages WHERE audit_id IN (SELECT id FROM audits WHERE status IN ('failed', 'cancelled') AND updated_at < ?)").bind(ago(7)).run();
  await db.prepare("DELETE FROM findings WHERE created_at < ?").bind(ago(400)).run();
  await db.prepare("DELETE FROM audits WHERE created_at < ?").bind(ago(400)).run();
  await db.prepare("DELETE FROM usage_events WHERE created_at < ?").bind(ago(400)).run();
  await db.prepare("DELETE FROM uptime_checks WHERE day < ?").bind(ago(400).slice(0, 10)).run();
  await db.prepare("DELETE FROM partner_requests WHERE updated_at < ?").bind(ago(730)).run();
  await db.prepare("DELETE FROM leads WHERE updated_at < ?").bind(ago(400)).run();
  await db.prepare("UPDATE free_scans SET contact_email = NULL, contact_whatsapp = NULL, contact_at = NULL WHERE contact_at < ?").bind(ago(400)).run();
}

/** Email when the daily check finds a site down, when it's back, and when something that worked stopped. */
export function uptimeEmail(site, check, change, lost = []) {
  const host = escHtml(site.hostname);
  if (change === "lost") return {
    subject: `Something stopped working on ${site.hostname}`,
    html: simpleEmail(`Something stopped working on ${site.hostname}`, `Today's daily check of <b>${host}</b> found a change since the previous check:
      <ul style="margin:10px 0 0;padding-left:18px">${lost.map(l => `<li>${escHtml(l)}</li>`).join("")}</ul><br>
      If you (or your developer) changed this on purpose, you can ignore this email. If not, it's usually a website update or a plugin that
      overwrote it. Your dashboard has the fix and the text to copy.`, "Open my dashboard →", `${SITE_URL}/dashboard`),
  };
  if (change === "up") return {
    subject: `${site.hostname} is back up`,
    html: simpleEmail(`${site.hostname} is back up`, `Good news: today's daily check opened <b>${host}</b> normally${check.status ? ` (HTTP ${check.status})` : ""}.`, "Open my dashboard →", `${SITE_URL}/dashboard`),
  };
  return {
    subject: `${site.hostname} looks down`,
    html: simpleEmail(`${site.hostname} looks down`, `Our daily check couldn't open <b>${host}</b> just now: ${escHtml(downReason(check.error, check.status))}.
      We tried twice, a few seconds apart.<br><br>
      If your site opens normally for you, it may have been a short outage. If not, contact your hosting company or developer and mention this message.
      We'll check again tomorrow and tell you when it's back.`, "Open my dashboard →", `${SITE_URL}/dashboard`),
  };
}

/**
 * Receipt + confirmation once a payment switches a plan on. `s` is what settleCashfreeOrder returns
 * when it grants a plan. Sent from every path (return page, webhook, daily check), because a buyer
 * who closed the payment tab otherwise never hears that it worked.
 */
export async function notifyPlanActivated(env, s) {
  const u = await env.DB.prepare("SELECT email, name, plan, plan_expires_at FROM users WHERE id = ?").bind(s.user_id).first();
  if (!u) return;
  const label = PLANS[s.plan]?.label || s.plan;
  const paid = s.currency === "INR" ? `₹${(s.amount / 100).toLocaleString("en-IN")}` : `${(s.amount / 100).toFixed(2)} ${s.currency}`;
  const until = u.plan === "lifetime" ? "for life"
    : `until ${new Date(u.plan_expires_at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}`;
  if (s.plan === DFY_PLAN) {
    await sendEmail(u.email, "We've received your payment: HeyRanks, We do it for you", simpleEmail("We've received your payment",
      `Thanks${u.name ? ", " + escHtml(u.name) : ""}! We've received your payment of <b>${paid}</b> for <b>${DFY_LABEL}</b>.<br><br>
      <b>What happens next:</b> we'll ask to be added as a manager on your website and Google Business Profile. We never need your password. The agreed work is live within 7 days of you giving us that access, or you can ask for a full refund.<br><br>
      Your 180-Day Pass is included and is active ${until}.<br><br>
      <span style="color:#94a3b8">Order reference: ${escHtml(s.order_id)}</span>`, "Open my dashboard →", `${SITE_URL}/dashboard`), env, { reply_to: TEAM_REPLY_TO });
    return;
  }
  const body = `Thanks${u.name ? ", " + escHtml(u.name) : ""}! We've received your payment of <b>${paid}</b>, and your
    <b>${escHtml(label)}</b> is active ${until}.<br><br>
    Run your first full-site audit from the dashboard. Your report arrives every Monday, with monthly, quarterly and yearly summaries when each period ends.<br><br>
    <span style="color:#94a3b8">Order reference: ${escHtml(s.order_id)}</span>`;
  await sendEmail(u.email, `Your HeyRanks ${label} is active`, simpleEmail(`Your ${label} is active`, body, "Open my dashboard →", `${SITE_URL}/dashboard`), env);
}

/**
 * The daily cron: unpaid-order check, weekly full-site audits (queued and processed for part of the time
 * budget), weekly reports (Mondays + catch-up), period summaries, housekeeping.
 */
// ─── follow-up emails ─────────────────────────────────────────────────────────
// A short series for people who asked for their free check by email (leads.source 'scan') or opened a free
// account ('signup'): FOLLOW_UPS[i] is due FOLLOW_UP_DAYS[i] days after they joined. It ends after the last one,
// on unsubscribe, or once the address belongs to a paying account. Copy states only what the product does today.

const FOLLOW_UP_DAYS = [2, 5, 8, 14];
const publicOrigin = env => String(env.SITE_URL || "https://www.heyranks.com").replace(/\/+$/, "");

/** A link to one of our pages, tagged so the visit is credited to the email in visitor analytics. */
function tracked(env, path, campaign) {
  const u = new URL(path, publicOrigin(env));
  u.searchParams.set("utm_source", "heyranks");
  u.searchParams.set("utm_medium", "email");
  u.searchParams.set("utm_campaign", campaign);
  return u.toString();
}

const unsubscribeUrl = (env, lead) => `${publicOrigin(env)}/api/lead/unsubscribe?id=${encodeURIComponent(lead.id)}`;

/** Resend fields for series emails: replies reach a person, and mail apps can offer one-click unsubscribe (RFC 8058). */
export function followUpFields(env, lead) {
  return {
    reply_to: TEAM_REPLY_TO,
    headers: { "List-Unsubscribe": `<${unsubscribeUrl(env, lead)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}

/** Resend allows about two requests a second: wait() makes successive sends start at least ms apart. */
function pacer(ms) {
  let last = 0;
  return async () => {
    const wait = last + ms - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    last = Date.now();
  };
}

const followUpFoot = (env, lead, why) => `${why} <a href="${escHtml(unsubscribeUrl(env, lead))}" style="color:#94a3b8">Unsubscribe</a>`;

function buyUrl(env, lead, campaign) {
  return lead.has_account ? tracked(env, "/dashboard?plan=180day", campaign)
    : tracked(env, `/signup?plan=180day${lead.hostname ? `&website=${encodeURIComponent(lead.hostname)}` : ""}`, campaign);
}

/** Adds an address to the series. Already there: keeps its place in the series and only records the latest site. */
export async function enrollLead(db, { email, source, hostname = null, scanId = null }) {
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO leads (id, email, source, hostname, scan_id, step, next_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)
    ON CONFLICT (email) DO UPDATE SET hostname = COALESCE(excluded.hostname, leads.hostname),
      scan_id = COALESCE(excluded.scan_id, leads.scan_id), updated_at = excluded.updated_at`)
    .bind(crypto.randomUUID(), email, source, hostname, scanId, new Date(Date.now() + FOLLOW_UP_DAYS[0] * 864e5).toISOString(), now, now).run();
  return db.prepare("SELECT * FROM leads WHERE email = ?").bind(email).first();
}

/** Stops the series for this unsubscribe key. False when the key is unknown. */
export async function unsubscribeLead(db, id) {
  const now = new Date().toISOString();
  const r = await db.prepare("UPDATE leads SET unsubscribed_at = COALESCE(unsubscribed_at, ?), next_at = NULL, updated_at = ? WHERE id = ?")
    .bind(now, now, String(id || "")).run();
  return (r.meta?.changes ?? 0) > 0;
}

/** The free check a visitor asked us to email: score, what the AI said, and the top fixes saved with the scan. */
export function freeCheckEmail(env, lead, scan, attached = false) {
  let ai = null, top = [];
  try { ai = scan.ai ? JSON.parse(scan.ai) : null; } catch { /* shown without the AI part */ }
  try { top = JSON.parse(scan.top_issues || "[]"); } catch { /* shown without fixes */ }
  const h = t => `<div style="margin-top:18px;font-weight:700;color:#0f1720">${t}</div>`;
  const parts = [attached
    ? `Your final report for <b>${escHtml(scan.hostname)}</b> is attached as a PDF. It lists everything we found, in order, with the steps and the code for the top 3 fixes. You can forward it to whoever looks after your website.`
    : `Here are the results of the free check you ran on <b>${escHtml(scan.hostname)}</b>.`];
  if (scan.score != null) parts.push(`<div style="margin-top:14px"><b style="font-size:1.6rem;color:#0f1720">${Number(scan.score)}/100</b> homepage health${scan.issues ? `, with ${Number(scan.issues)} thing${scan.issues === 1 ? "" : "s"} to fix` : ""}.</div>`);
  if (ai?.question) {
    const n = ai.samples || 1, hit = ai.mentioned_in ?? (ai.mentioned ? 1 : 0);
    const others = (ai.recommendations || []).filter(r => !r.is_you).slice(0, 5).map(r => escHtml(r.name));
    const verdict = hit === n ? `It mentioned you in ${n > 1 ? `all ${n} answers` : "its answer"}.`
      : hit > 0 ? `It mentioned you in ${hit} of ${n} answers.` : `It didn't mention you${n > 1 ? ` in any of the ${n} answers` : ""}.`;
    parts.push(`${h("Would an AI assistant recommend you?")}We asked: “${escHtml(ai.question)}” ${verdict}${others.length ? ` ${hit ? "Others it named" : "It named instead"}: ${others.join(", ")}.` : ""}`);
  }
  if (top.length) parts.push(`${h("Fix these first")}<ol style="margin:6px 0 0;padding-left:18px">${top.slice(0, 3)
    .map(t => `<li style="margin-bottom:8px"><b>${escHtml(t.label)}</b><br>${escHtml(t.fix)}</li>`).join("")}</ol>`);
  const inSeries = !lead.unsubscribed_at && lead.step === 0 && !!lead.next_at;
  parts.push(`<div style="margin-top:18px">A free account saves this check and lets you check your website 3 times a month.${inSeries ? " Over the next two weeks we'll also send you four short emails on getting AI assistants to recommend your business." : ""}</div>`);
  const signupUrl = lead.has_account ? tracked(env, "/dashboard", "free_check") : tracked(env, `/signup?website=${encodeURIComponent(scan.hostname)}`, "free_check");
  return {
    subject: scan.score != null ? `Your report: ${scan.hostname} scores ${scan.score}/100` : `Your free AI check for ${scan.hostname}`,
    html: simpleEmail(`Your report for ${scan.hostname}`, parts.join("\n"), "Save my results free →", signupUrl,
      followUpFoot(env, lead, "You asked for this check at heyranks.com.")),
  };
}

// Each returns { subject, title, body (trusted HTML), cta, url }. host is already escaped ("" when unknown).
const FOLLOW_UPS = [
  (env, lead, host) => ({
    subject: "Why AI assistants skip some businesses",
    title: "Why AI assistants skip some businesses",
    body: `When someone asks ChatGPT, Gemini or Claude for the best business like yours, the assistant can only name businesses it understands. Small business websites tend to make that hard in a few predictable ways:
      <ul style="margin:8px 0 0;padding-left:18px">
        <li>The homepage doesn't say plainly what the business is, where it is and who it's for.</li>
        <li>There's no structured data (schema), so the name, address, hours and services aren't machine-readable.</li>
        <li>robots.txt blocks AI search crawlers such as OAI-SearchBot (ChatGPT) or PerplexityBot. This is rare, but it shuts the door completely.</li>
        <li>The business details differ between the website, the Google Business Profile and directories.</li>
      </ul>
      <div style="margin-top:12px">Your free check${host ? ` of <b>${host}</b>` : ""} looked at the website side of this. The guide below explains each point in plain language, with what to change.</div>`,
    cta: "Read the guide (5 minutes) →", url: tracked(env, "/ai-search-optimization", "follow_up_1"),
  }),
  (env, lead, host) => ({
    subject: "A 10-minute job: your Google Business Profile",
    title: "A 10-minute job: your Google Business Profile",
    body: `Google says a Business Profile can help a local business show up in its AI answers as well as in normal search. It's free.
      <ul style="margin:8px 0 0;padding-left:18px">
        <li>Open your profile (search for your business name on Google while signed in) and check the main category is the most exact one.</li>
        <li>Fill in hours, services and website${host ? ` (<b>${host}</b>)` : ""}, and add a few recent photos.</li>
        <li>Make the name, address and phone match your website exactly.</li>
        <li>Reply to your latest reviews, and ask a happy customer for an honest one.</li>
      </ul>`,
    cta: "See all the steps →", url: tracked(env, "/get-recommended-by-chatgpt", "follow_up_2"),
  }),
  (env, lead, host) => ({
    subject: `Want a plan for ${lead.hostname || "your website"} instead of a to-do list?`,
    title: "A plan instead of a to-do list",
    body: `If you'd rather be told exactly what to fix next${host ? ` on <b>${host}</b>` : ""}, that's what the 180-Day Pass does:
      <ul style="margin:8px 0 0;padding-left:18px">
        <li>A full audit of up to 50 pages, with a step-by-step fix and copy-paste code for every issue</li>
        <li>A fresh scan and a short fix email every Monday, so you always know the next thing to do</li>
        <li>A monthly re-check of what AI assistants say about you, so you can see when it starts working</li>
        <li>${PRICE_TOKENS.P180_BOTH} once. No subscription, nothing renews.</li>
      </ul>
      <div style="margin-top:12px"><b>Our guarantee:</b> if it isn't useful to you, reply within 14 days of paying and we refund the full amount you paid.</div>`,
    cta: `Start my 180-Day Pass, ${PRICE_TOKENS.P180_BOTH} →`, url: buyUrl(env, lead, "follow_up_3"),
  }),
  (env, lead, host) => ({
    subject: `Last email about ${lead.hostname || "your free check"}`,
    title: "Our last follow-up",
    body: `This is the last follow-up we'll send about your free check. Two things before we stop:
      <ol style="margin:8px 0 0;padding-left:18px">
        <li>Run the free check again${host ? ` on <b>${host}</b>` : ""}. It takes a minute and shows whether your score or the AI's answer has changed.</li>
        <li>If something stopped you going further (price, time, not sure it works), just reply and tell us. Replies go to our team, not a no-reply inbox.</li>
      </ol>
      <div style="margin-top:12px">If you ever want the full plan, the 180-Day Pass is ${PRICE_TOKENS.P180_BOTH} once, with a 14-day money-back guarantee.</div>`,
    cta: "Run the free check again →", url: tracked(env, "/#scan", "follow_up_4"),
  }),
];

/**
 * Sends the follow-ups that are due, oldest first, for up to budgetMs. A failed send is retried by the next
 * daily run; an address Resend rejects outright (4xx other than 429) leaves the series.
 */
export async function runFollowUps(env, { budgetMs = 40_000, paceMs = 520, limit = 100 } = {}) {
  const db = env.DB, started = Date.now(), now = new Date().toISOString();
  const { results } = await db.prepare(`SELECT l.*, u.id AS user_id, u.plan, u.plan_expires_at FROM leads l
    LEFT JOIN users u ON u.email = l.email
    WHERE l.next_at IS NOT NULL AND l.next_at <= ? AND l.unsubscribed_at IS NULL
    ORDER BY l.next_at LIMIT ?`).bind(now, limit).all();
  const finish = id => db.prepare("UPDATE leads SET next_at = NULL, updated_at = ? WHERE id = ?").bind(now, id).run();
  const pace = pacer(paceMs);
  let sent = 0, stopped = 0;
  for (const lead of results) {
    if (Date.now() - started > budgetMs) break;
    const make = FOLLOW_UPS[lead.step];
    if (!make || (lead.user_id && effectivePlan(lead) !== "free")) { await finish(lead.id); stopped++; continue; }
    await pace();
    const m = make(env, { ...lead, has_account: !!lead.user_id }, lead.hostname ? escHtml(lead.hostname) : "");
    const res = await sendEmail(lead.email, m.subject,
      simpleEmail(m.title, m.body, m.cta, m.url, followUpFoot(env, lead, "You're getting this because you ran a free check or opened a free account at heyranks.com.")),
      env, followUpFields(env, lead));
    if (!res.ok) {
      if (res.dry || res.status === 429) break;
      if (res.status >= 400 && res.status < 500) { await finish(lead.id); stopped++; }
      continue;
    }
    const days = FOLLOW_UP_DAYS[lead.step + 1];
    await db.prepare("UPDATE leads SET step = ?, next_at = ?, updated_at = ? WHERE id = ?")
      .bind(lead.step + 1, days == null ? null : new Date(Date.parse(lead.created_at) + days * 864e5).toISOString(), now, lead.id).run();
    sent++;
  }
  return { follow_ups_sent: sent, follow_ups_stopped: stopped };
}

/**
 * One reminder to people whose checkout wasn't paid, sent 2 hours to 3 days after they tried, at most once
 * every 30 days. Runs after the daily Cashfree settlement, so orders that were really paid are excluded.
 */
export async function sendCheckoutReminders(env, { limit = 30, paceMs = 520 } = {}) {
  const db = env.DB, t = Date.now(), iso = ms => new Date(ms).toISOString();
  const { results } = await db.prepare(`SELECT u.id, u.email, u.plan, u.plan_expires_at,
      (SELECT hostname FROM sites s WHERE s.user_id = u.id AND s.status != 'removed' ORDER BY s.created_at LIMIT 1) AS hostname
    FROM users u
    WHERE u.role != 'demo' AND u.status = 'active'
      AND (u.checkout_reminder_at IS NULL OR u.checkout_reminder_at < ?)
      AND EXISTS (SELECT 1 FROM payments p WHERE p.user_id = u.id AND p.provider IN ('cashfree', 'dodo') AND p.plan != 'dfy' AND p.status IN ('pending', 'failed') AND p.created_at BETWEEN ? AND ?)
      AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.user_id = u.id AND p.status = 'paid' AND p.created_at > ?)
      AND NOT EXISTS (SELECT 1 FROM leads l WHERE l.email = u.email AND l.unsubscribed_at IS NOT NULL)
    LIMIT ?`).bind(iso(t - 30 * 864e5), iso(t - 3 * 864e5), iso(t - 2 * 3600e3), iso(t - 3 * 864e5), limit).all();
  const pace = pacer(paceMs);
  let sent = 0;
  for (const u of results) {
    if (effectivePlan(u) !== "free") continue;
    await pace();
    const res = await sendEmail(u.email, "Your 180-Day Pass payment didn't go through",
      simpleEmail("Your payment didn't go through", `You started buying the 180-Day Pass${u.hostname ? ` for <b>${escHtml(u.hostname)}</b>` : ""}, but we haven't received the payment, so the pass isn't active yet.
        <div style="margin-top:12px">If it was a UPI timeout or a bank decline, you can try again from your dashboard. If money left your account but you don't see the pass, reply with the date and amount and we'll sort it out.</div>
        <div style="margin-top:12px;color:#64748b">This is a one-off reminder about this payment.</div>`,
        "Finish my upgrade →", tracked(env, "/dashboard?plan=180day", "checkout_reminder")),
      env, { reply_to: TEAM_REPLY_TO });
    if (!res.ok) continue;
    await db.prepare("UPDATE users SET checkout_reminder_at = ? WHERE id = ?").bind(iso(t), u.id).run();
    sent++;
  }
  return { checkout_reminders: sent };
}

export async function runDaily(env, opts = {}) {
  if (!env.DB) return { error: "No DB binding" };
  const started = Date.now();
  await ensureSchema(env.DB, rebuildAllReports); // the cron can be an instance's first call
  // First, so a long weekly run can't crowd it out: payments whose webhook never arrived.
  const payments = await settlePendingCashfreeOrders(env.DB, env);
  const dollars = await settlePendingDodoOrders(env.DB, env);
  for (const s of [...payments.granted, ...dollars.granted]) await notifyPlanActivated(env, s).catch(err => console.error("[daily] receipt email failed", err));
  const budget = opts.budgetMs ?? 240_000;
  // Daily up-check: short and best-effort, so it can't hold up the weekly work below.
  let uptime = {};
  try {
    uptime = await runUptimeChecks(env.DB, {
      fetchImpl: opts.uptimeFetch, wait: opts.uptimeWait, budgetMs: Math.min(45_000, budget * 0.2),
      notify: async (site, check, change, lost) => { const m = uptimeEmail(site, check, change, lost); await sendEmail(site.email, m.subject, m.html, env); },
    });
  } catch (err) {
    console.error("[daily] uptime checks failed:", err);
    uptime = { uptime_error: true };
  }
  let followUps = {};
  try {
    followUps = { ...(await sendCheckoutReminders(env)), ...(await runFollowUps(env, { budgetMs: Math.min(40_000, budget * 0.15) })) };
  } catch (err) {
    console.error("[daily] follow-up emails failed:", err);
    followUps = { follow_ups_error: true };
  }
  // Audits are best-effort here: a failure must not stop the weekly emails, reports and cleanup below.
  let queued = {}, audits = {};
  try {
    queued = await enqueueWeeklyAudits(env.DB);
    // With continuations configured, each due audit starts in its own function run; otherwise they run inline.
    audits = await advanceDueAudits(env.DB, env, { budgetMs: Math.min(110_000, budget * 0.45), scan: opts.scan });
  } catch (err) {
    console.error("[daily] audit scheduling failed:", err);
    audits = { audits_error: true };
  }
  const weekly = await runWeekly(env, { ...opts, budgetMs: Math.max(30_000, budget - (Date.now() - started)) });
  const summaries = await sendPeriodSummaries(env);
  await cleanup(env);
  return { ...weekly, ...summaries, ...queued, ...audits, ...uptime, ...followUps, cashfree_checked: payments.checked, cashfree_settled: payments.granted.length, dodo_checked: dollars.checked, dodo_settled: dollars.granted.length };
}

export { welcomeEmail };
